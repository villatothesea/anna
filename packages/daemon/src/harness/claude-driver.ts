/**
 * Claude Code 2.1 CLI stream-json driver (zero API key, uses local `claude` login).
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentTurnDriver, AgentTurnRequest, AgentTurnResult } from "./driver.interface.ts";
import { makeLog } from "./driver.interface.ts";
import { resolveWindowsCliExecutable } from "../cli-supply/registry.ts";
import { prepareMcpConfigForCli } from "../mcp/config-injector.ts";
import { JsonlStore } from "./jsonl-store.ts";
import { thinkingToEffort } from "./acp-config.ts";
import { ClaudeTraceExtractor } from "./trace-extract.ts";
import { composeTurnInput } from "./turn-input.ts";
import { ClaudeUsageAccumulator, resolveTurnCostUsd } from "./usage.ts";
import {
  awaitProcessExitAndDrain,
  DEFAULT_POST_RESULT_DRAIN_GRACE_MS,
} from "./process-exit-drain.ts";

/**
 * `claude -p --resume <unknown id>` fails fast (exit 1, no assistant output) with
 * `No conversation found with session ID: <id>` (string verified in the Claude Code 2.x binary).
 */
export const CLAUDE_STALE_RESUME_RE = /No conversation found with session ID/i;

/** Claude Code accepts full ids (`claude-opus-4-6`, optional `[1m]`) or aliases (`opus`, `fable`, …). */
export function claudeModelArg(modelId: string | undefined): string | null {
  const m = (modelId ?? "").trim();
  if (!m) return null;
  return /^(claude-[a-z0-9.-]+|opus|sonnet|haiku|fable)(\[1m\])?$/i.test(m) ? m : null;
}

/**
 * ANNA's own MCP server (`--mcp-config` names it `anna`): reporting / context tools such as
 * `anna_read_context`, `anna_update_checklist`, `anna_submit_handoff`. They are scoped by the
 * per-session token, so every permission mode must allow them explicitly — headless `-p` runs have
 * nobody to answer a permission prompt, and an unlisted MCP tool is silently denied.
 */
export const CLAUDE_ANNA_MCP_RULE = "mcp__anna";

/**
 * Claude Code permission flags per ANNA permission mode.
 * - `bypass` → skip all prompts.
 * - other (confirm-style) → `acceptEdits` + ANNA MCP allowed.
 * Note: The legacy `readonly` isolation mode tool/Bash allow-list lock has been removed;
 * Workers run in either `worktree` or `direct` mode under the project/global permission policy.
 */
export function buildClaudePermissionArgs(
  permissionMode: string | undefined,
  workMode?: string | null,
): string[] {
  const mode = permissionMode ?? "bypass";
  if (mode === "readOnly") {
    // R2-P0-06: Enforce hard read-only sandbox for `allowWriteFiles: false` Bot profiles (while keeping ANNA MCP reachable).
    return [
      "--permission-mode",
      "plan",
      "--allowedTools",
      CLAUDE_ANNA_MCP_RULE,
      "--disallowedTools",
      "Edit,Write,MultiEdit,NotebookEdit,Bash",
    ];
  }
  if ((workMode ?? "").trim().toLowerCase() === "plan") {
    return ["--permission-mode", "plan", "--allowedTools", CLAUDE_ANNA_MCP_RULE];
  }
  if (mode === "bypass") return ["--dangerously-skip-permissions"];
  return ["--permission-mode", "acceptEdits", "--allowedTools", CLAUDE_ANNA_MCP_RULE];
}

const CLAUDE_EFFORT_REJECTED_RE = /(?:--effort|reasoning\s+effort|thinking\s+effort|effort\s+level)[^\n]{0,80}(?:not\s+supported|invalid|unsupported|unknown)/i;

export class ClaudeCliDriver implements AgentTurnDriver {
  public readonly id = "claude" as const;
  private readonly jsonl = new JsonlStore();

  public async runTurn(req: AgentTurnRequest): Promise<AgentTurnResult> {
    const attempt = async (resumeSid: string | null) => {
      const first = await this.runOnce(req, true, resumeSid, true);
      if (first.effortRejected && !first.modelRejected && !first.result.aborted && req.thinkingLevel) {
        req.onEvent({
          type: "log",
          log: makeLog(
            "warn",
            `claude rejected effort "${req.thinkingLevel}" for model "${req.modelId ?? "default"}"; retrying same model without --effort`,
          ),
        });
        return await this.runOnce(req, true, resumeSid, false);
      }
      if (first.modelRejected && !first.result.aborted) {
        // Honest failure: never silently swap an explicitly requested model to the CLI default.
        const errMsg = `model_unavailable: claude rejected requested model "${req.modelId ?? ""}"`;
        req.onEvent({ type: "log", log: makeLog("err", errMsg) });
        return {
          ...first,
          result: {
            ...first.result,
            exitCode: first.result.exitCode !== 0 ? first.result.exitCode : 1,
            stopReason: "error",
            text: first.result.text || errMsg,
            streamError: errMsg,
            effectiveModelId: null,
            effectiveThinkingLevel: null,
          },
        };
      }
      return first;
    };
    const resumeSid = req.forkFromSid ? null : (req.externalSid ?? null);
    const out = await attempt(resumeSid);
    if (resumeSid && out.staleResume && !out.result.aborted) {
      // Self-heal: a pruned / foreign session id must not poison every later turn → new session
      // (with the recent-conversation handoff, so continuity survives).
      req.onEvent({
        type: "log",
        log: makeLog("warn", `claude session ${resumeSid} not found; starting a new session`),
      });
      return (await attempt(null)).result;
    }
    return out.result;
  }

  private async runOnce(
    req: AgentTurnRequest,
    useModel: boolean,
    resumeSid: string | null,
    useEffort = true,
  ): Promise<{ result: AgentTurnResult; modelRejected: boolean; effortRejected?: boolean; staleResume: boolean }> {
    let promptFile: string | null = null;
    let modelRejected = false;
    const mcpCfg =
      req.mcpUrl && req.mcpSessionToken
        ? prepareMcpConfigForCli({
            cli: "claude",
            httpUrl: new URL(req.mcpUrl).origin,
            sessionToken: req.mcpSessionToken,
            paths: req.paths,
            extraMcpServers: req.extraMcpServers,
          })
        : null;

    try {
      const permissionMode = req.permissionMode ?? "bypass";
      const args: string[] = [
        "-p",
        "--verbose",
        "--output-format",
        "stream-json",
        "--include-partial-messages",
      ];

      args.push(...buildClaudePermissionArgs(permissionMode, req.workMode));

      const modelArg = useModel ? claudeModelArg(req.modelId) : null;
      const effortArg = useModel && useEffort ? thinkingToEffort(req.thinkingLevel) : null;
      if (useModel && req.modelId && !modelArg) {
        req.onEvent({ type: "log", log: makeLog("warn", `ignoring non-Claude model id "${req.modelId}"`) });
      }
      if (modelArg) args.push("--model", modelArg);
      if (effortArg) args.push("--effort", effortArg);

      if (req.systemPrompt) {
        mkdirSync(req.paths.runtimeDir, { recursive: true });
        promptFile = join(
          req.paths.runtimeDir,
          `claude-sys-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.md`,
        );
        writeFileSync(promptFile, req.systemPrompt, "utf8");
        args.push("--append-system-prompt-file", promptFile);
      }

      if (mcpCfg) {
        args.push(...mcpCfg.extraCliArgs);
      }

      if (req.forkFromSid) {
        args.push("--resume", req.forkFromSid, "--fork-session");
      } else if (resumeSid) {
        args.push("--resume", resumeSid);
      }
      const newSession = !req.forkFromSid && !resumeSid;
      // The system prompt travels byte-stable via --append-system-prompt-file (never inlined).
      const composed = composeTurnInput(req, {
        newSession,
        resumeSessionId: req.forkFromSid ? null : resumeSid,
        inlineSystemPrompt: false,
        allowPreamble: !req.forkFromSid,
      });
      if (composed.includedPreamble) {
        req.onEvent({ type: "log", log: makeLog("warn", "new session: injected recent_conversation_handoff") });
      }

      const { cmd } = resolveWindowsCliExecutable(req.executablePath, args);
      req.onEvent({ type: "log", log: makeLog("acp", `spawn claude (${resumeSid ? "resume" : "new"})`) });

      const childEnv = { ...req.env };
      delete childEnv.CLAUDECODE;
      delete childEnv.CLAUDE_CODE_ENTRYPOINT;

      const proc = Bun.spawn(cmd, {
        cwd: req.cwd,
        env: childEnv,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });

      const turnGuardKey = `${req.processGuardKey}:claude-turn:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      req.processRegistry.attach(req.processGuardKey, proc.pid);
      req.processRegistry.attach(turnGuardKey, proc.pid);

      let aborted = false;
      let stdoutReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      const onAbort = () => {
        aborted = true;
        try {
          proc.kill();
        } catch {
          // ignore
        }
        void req.processRegistry.kill(turnGuardKey).catch(() => {});
        void stdoutReader?.cancel().catch(() => {});
      };
      req.signal?.addEventListener("abort", onAbort, { once: true });
      if (req.signal?.aborted) onAbort();

      // Feed prompt via UTF-8 stdin to avoid Windows 8191 char cmdline limits (guard against async EPIPE)
      try {
        void Promise.resolve(proc.stdin.write(composed.text)).catch(() => {});
        void Promise.resolve(proc.stdin.end()).catch(() => {});
      } catch {
        // child exited before reading stdin; exitCode & stderr will surface below
      }

      let fullText = "";
      let streamedText = "";
      let streamError = "";
      let stopReason: string | null = null;
      let sessionId: string | null = resumeSid;
      let costUsd = 0;
      let stdoutTail = "";
      const usageAcc = new ClaudeUsageAccumulator();
      let resolveTerminalResult: (() => void) | null = null;
      const terminalResultSignal = new Promise<void>((resolve) => {
        resolveTerminalResult = resolve;
      });

      const decoder = new TextDecoder();
      let buf = "";
      const tracer = new ClaudeTraceExtractor();

      const handleLineCallbacks = {
        onSession: (sid: string) => {
          sessionId = sid;
        },
        onDelta: (delta: string) => {
          streamedText += delta;
          req.onEvent({ type: "delta", text: delta });
        },
        onFinalText: (txt: string) => {
          fullText = txt;
        },
        onCost: (c: number) => {
          costUsd = c;
        },
        onModelRejected: () => {
          modelRejected = true;
        },
        onStreamError: (msg: string) => {
          streamError = msg;
        },
        onStopReason: (reason: string) => {
          stopReason = reason;
        },
        onTerminalResult: () => {
          resolveTerminalResult?.();
          resolveTerminalResult = null;
        },
        tracer,
        usage: usageAcc,
      };

      const readStdout = async () => {
        stdoutReader = proc.stdout.getReader();
        try {
          while (true) {
            const { done, value } = await stdoutReader.read();
            if (done) break;
            if (!value) continue;
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split(/\r?\n/);
            buf = lines.pop() ?? "";
            for (const line of lines) {
              stdoutTail = (stdoutTail + line + "\n").slice(-8192);
              this.handleLine(line, req, handleLineCallbacks);
            }
          }
        } catch {
          // ignore stream cancellation after post-exit drain timeout
        } finally {
          try {
            stdoutReader.releaseLock();
          } catch {
            // ignore
          }
          stdoutReader = null;
        }
        buf += decoder.decode();
        if (buf.trim()) {
          stdoutTail = (stdoutTail + buf).slice(-8192);
          this.handleLine(buf, req, handleLineCallbacks);
        }
      };

      const postResultGraceEnv = Number(process.env.ANNA_STREAM_RESULT_DRAIN_MS);
      const postResultDrainGraceMs =
        Number.isFinite(postResultGraceEnv) && postResultGraceEnv >= 20
          ? Math.floor(postResultGraceEnv)
          : DEFAULT_POST_RESULT_DRAIN_GRACE_MS;

      let lastStderrHeartbeatAt = 0;
      const { stderrText, exitCode, resultDrainTimedOut } = await awaitProcessExitAndDrain({
        exited: proc.exited,
        stdoutDone: readStdout(),
        stderrStream: proc.stderr,
        terminalSignal: terminalResultSignal,
        postResultDrainGraceMs,
        onStderrChunk: () => {
          const now = Date.now();
          if (now - lastStderrHeartbeatAt >= 1_000) {
            lastStderrHeartbeatAt = now;
            req.onEvent({ type: "activity", source: "stderr" });
          }
        },
        onDrainTimeout: () => {
          void stdoutReader?.cancel().catch(() => {});
        },
        onResultDrainTimeout: async () => {
          req.onEvent({
            type: "log",
            log: makeLog(
              "warn",
              `claude result received but pipe stayed open (${postResultDrainGraceMs}ms) → cleaning up lingering grandchildren`,
            ),
          });
          try {
            proc.kill();
          } catch {
            // ignore
          }
          await req.processRegistry.kill(turnGuardKey).catch(() => {});
        },
      });
      req.processRegistry.untrack(req.processGuardKey, proc.pid);
      if (aborted) {
        await req.processRegistry.kill(turnGuardKey).catch(() => {});
      } else if (!resultDrainTimedOut) {
        req.processRegistry.untrack(turnGuardKey, proc.pid);
      }
      req.signal?.removeEventListener("abort", onAbort);

      if (exitCode !== 0 && stderrText.trim()) {
        req.onEvent({ type: "log", log: makeLog("err", stderrText.trim().slice(0, 300)) });
      }

      const effectiveExitCode = exitCode !== 0 ? exitCode : streamError && !aborted ? 1 : 0;
      const effectiveStreamError =
        streamError || (effectiveExitCode !== 0 && !aborted ? stderrText.trim() : "");
      const effectiveStopReason =
        aborted
          ? "cancelled"
          : stopReason || (effectiveExitCode === 0 ? "end_turn" : "process_exit");

      const staleResume =
        Boolean(resumeSid) &&
        effectiveExitCode !== 0 &&
        !streamedText &&
        CLAUDE_STALE_RESUME_RE.test(`${stderrText}\n${stdoutTail}`);
      if (!aborted && effectiveExitCode === 0) composed.commit(sessionId);
      const finalText = streamedText || fullText || effectiveStreamError || stderrText.trim();
      const totalUsage = usageAcc.total();
      const effectiveCostUsd = resolveTurnCostUsd({
        cli: "claude",
        modelId: req.modelId,
        usage: totalUsage,
        reportedCostUsd: costUsd,
        pricingTable: req.cliPricing,
      });
      const effortRejected =
        useEffort &&
        Boolean(effortArg) &&
        !modelRejected &&
        !streamedText &&
        effectiveExitCode !== 0 &&
        CLAUDE_EFFORT_REJECTED_RE.test(`${stderrText}\n${effectiveStreamError}\n${stdoutTail}`);

      return {
        result: {
          text: finalText,
          externalSid: staleResume ? null : sessionId,
          costUsd: effectiveCostUsd,
          exitCode: effectiveExitCode,
          aborted,
          stopReason: effectiveStopReason,
          startedNewSession: newSession,
          usedPreamble: composed.includedPreamble,
          usage: totalUsage,
          effectiveModelId: modelArg ?? null,
          effectiveThinkingLevel: effortArg ? (req.thinkingLevel ?? null) : null,
          ...(effectiveStreamError ? { streamError: effectiveStreamError } : {}),
        },
        modelRejected: modelRejected && !streamedText,
        effortRejected,
        staleResume,
      };
    } finally {
      mcpCfg?.cleanup();
      if (promptFile) {
        try {
          rmSync(promptFile, { force: true });
        } catch {
          // ignore
        }
      }
    }
  }

  private handleLine(
    line: string,
    req: AgentTurnRequest,
    cb: {
      onSession: (sid: string) => void;
      onDelta: (delta: string) => void;
      onFinalText: (txt: string) => void;
      onCost: (cost: number) => void;
      onModelRejected?: () => void;
      onStreamError?: (msg: string) => void;
      onStopReason?: (reason: string) => void;
      onTerminalResult?: () => void;
      /** Per-run structured trace extractor (thinking / tool_use / tool_result). */
      tracer?: ClaudeTraceExtractor;
      /** Per-run native token usage accumulator. */
      usage?: ClaudeUsageAccumulator;
    },
  ): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    this.jsonl.appendRaw(req.rawLogPath, trimmed);

    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return;
    }

    if (typeof obj.session_id === "string" && obj.session_id) {
      cb.onSession(obj.session_id);
      req.onEvent({ type: "session_id", sessionId: obj.session_id });
    }

    if (cb.tracer && (obj.type === "assistant" || obj.type === "user") && obj.error !== "model_not_found") {
      for (const item of cb.tracer.handle(obj)) req.onEvent({ type: "trace", item });
    }

    // Stream partial delta events
    if (obj.type === "stream_event" && obj.event && typeof obj.event === "object") {
      const ev = obj.event as Record<string, unknown>;
      if (
        ev.type === "message_delta" &&
        ev.delta &&
        typeof ev.delta === "object"
      ) {
        const delta = ev.delta as Record<string, unknown>;
        if (typeof delta.stop_reason === "string" && delta.stop_reason.trim()) {
          cb.onStopReason?.(delta.stop_reason.trim());
        }
      }
      if (
        ev.type === "content_block_delta" &&
        ev.delta &&
        typeof ev.delta === "object"
      ) {
        const delta = ev.delta as Record<string, unknown>;
        if (delta.type === "text_delta" && typeof delta.text === "string") {
          cb.onDelta(delta.text);
        }
      }
      return;
    }

    // Synthetic error turn for an unknown / inaccessible `--model` (zero cost, exit 1)
    if (obj.type === "assistant" && obj.error === "model_not_found") {
      cb.onModelRejected?.();
      return;
    }

    // Assistant message blocks (text + tool_use logs)
    if (obj.type === "assistant" && obj.message && typeof obj.message === "object") {
      const msg = obj.message as Record<string, unknown>;
      cb.usage?.onAssistant(msg);
      if (Array.isArray(msg.content)) {
        const texts: string[] = [];
        for (const block of msg.content) {
          if (!block || typeof block !== "object") continue;
          const b = block as Record<string, unknown>;
          if (b.type === "text" && typeof b.text === "string") {
            texts.push(b.text);
          } else if (b.type === "tool_use" && typeof b.name === "string") {
            const tag = b.name.startsWith("mcp__anna") || b.name.startsWith("anna_") ? "mcp" : "tool";
            req.onEvent({ type: "log", log: makeLog(tag, `call ${b.name}`) });
          }
        }
        if (texts.length > 0) {
          cb.onFinalText(texts.join(""));
        }
      }
      return;
    }

    // Final result envelope
    if (obj.type === "result") {
      cb.usage?.onResult(obj.usage, obj.modelUsage);
      if (typeof obj.stop_reason === "string" && obj.stop_reason.trim()) {
        cb.onStopReason?.(obj.stop_reason.trim());
      } else if (obj.is_error !== true) {
        cb.onStopReason?.("end_turn");
      }
      if (obj.is_error === true) {
        const errMsg =
          typeof obj.result === "string" && obj.result.trim()
            ? obj.result.trim()
            : typeof obj.error === "string" && obj.error.trim()
              ? obj.error.trim()
              : "Claude CLI returned is_error=true";
        cb.onStreamError?.(errMsg);
        req.onEvent({ type: "log", log: makeLog("err", errMsg.slice(0, 300)) });
      }
      if (typeof obj.result === "string" && obj.result) {
        cb.onFinalText(obj.result);
      }
      if (typeof obj.total_cost_usd === "number" && obj.total_cost_usd > 0) {
        cb.onCost(obj.total_cost_usd);
        req.onEvent({ type: "cost", costUsd: obj.total_cost_usd });
      }
      req.onEvent({ type: "log", log: makeLog("ok", "claude turn completed") });
      cb.onTerminalResult?.();
    }
  }
}
