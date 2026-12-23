/**
 * OpenAI Codex CLI 0.163 JSONL driver.
 */
import type { AgentTurnDriver, AgentTurnRequest, AgentTurnResult } from "./driver.interface.ts";
import { makeLog } from "./driver.interface.ts";
import { resolveWindowsCliExecutable } from "../cli-supply/registry.ts";
import { prepareMcpConfigForCli } from "../mcp/config-injector.ts";
import { JsonlStore } from "./jsonl-store.ts";
import { thinkingToEffort } from "./acp-config.ts";
import { CodexTraceExtractor } from "./trace-extract.ts";
import { composeTurnInput } from "./turn-input.ts";
import { codexUsage, estimateUsageCostUsd } from "./usage.ts";
import {
  awaitProcessExitAndDrain,
  DEFAULT_POST_RESULT_DRAIN_GRACE_MS,
} from "./process-exit-drain.ts";
import type { AgentTokenUsageDTO } from "@anna/shared";

/**
 * `codex exec resume <unknown id>` (codex 0.16x, app-server thread store) fails with
 * `no rollout found for thread id <id>` / `thread not found: <id>`; older builds print
 * `No saved session found with ID <id>` (strings verified in the installed codex binary).
 */
export const CODEX_STALE_RESUME_RE =
  /no rollout found for (?:thread|conversation) id|thread not found|No saved session found with ID/i;

const CODEX_MODEL_REJECTED_RE = /model\s+\S+\s+is not (?:available|supported)|model[_\s-]*not[_\s-]*found/i;
const CODEX_EFFORT_REJECTED_RE = /reasoning effort\s+\S+\s+is not supported/i;

/** Codex model ids look like `gpt-5.4`, `gpt-5.3-codex`, `o4-mini`; anything else is ignored. */
export function codexModelArg(modelId: string | undefined): string | null {
  const m = (modelId ?? "").trim();
  if (!m) return null;
  return /^(gpt-[a-z0-9.-]+|o\d[a-z0-9.-]*|codex-[a-z0-9.-]+)$/i.test(m) ? m : null;
}

export function buildCodexExecArgs(input: {
  permissionMode: string | undefined;
  cwd: string;
  forkFromSid?: string | null;
  resumeSid?: string | null;
}): string[] {
  const permissionMode = input.permissionMode ?? "bypass";
  const args: string[] = ["exec"];
  if (permissionMode === "readOnly") {
    // R2-P0-06: Enforce `-s read-only` unconditionally across new, resume, and fork executions!
    args.push("-s", "read-only");
  }
  // Allow Codex exec/resume/fork to run in non-Git or untrusted workspaces (verified on codex-cli 0.179.0).
  args.push("--skip-git-repo-check");
  if (input.forkFromSid) {
    args.push("-C", input.cwd, "fork", input.forkFromSid, "--json");
  } else if (input.resumeSid) {
    args.push("resume", input.resumeSid, "--json");
  } else {
    args.push("--json", "--color", "never", "-C", input.cwd);
    if (permissionMode === "bypass") {
      args.push("--dangerously-bypass-approvals-and-sandbox");
    } else if (permissionMode !== "readOnly") {
      args.push("-s", "workspace-write");
    }
  }
  return args;
}

export class CodexCliDriver implements AgentTurnDriver {
  public readonly id = "codex" as const;
  private readonly jsonl = new JsonlStore();

  public async runTurn(req: AgentTurnRequest): Promise<AgentTurnResult> {
    const attempt = async (resumeSid: string | null) => {
      const first = await this.runOnce(req, true, resumeSid, true);
      if (first.effortRejected && !first.modelRejected && !first.result.aborted && req.thinkingLevel) {
        req.onEvent({
          type: "log",
          log: makeLog(
            "warn",
            `codex rejected reasoning effort "${req.thinkingLevel}" for model "${req.modelId ?? "default"}"; retrying same model without reasoning effort`,
          ),
        });
        return await this.runOnce(req, true, resumeSid, false);
      }
      if (first.modelRejected && !first.result.aborted) {
        // Honest failure: never silently drop an explicitly requested model and substitute default.
        const errMsg = `model_unavailable: codex rejected requested model "${req.modelId ?? ""}"`;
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
      req.onEvent({
        type: "log",
        log: makeLog("warn", `codex thread ${resumeSid} not found; starting a new session`),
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
    let modelRejected = false;
    let effortRejected = false;
    const mcpCfg =
      req.mcpUrl && req.mcpSessionToken
        ? prepareMcpConfigForCli({
            cli: "codex",
            httpUrl: new URL(req.mcpUrl).origin,
            sessionToken: req.mcpSessionToken,
            paths: req.paths,
            extraMcpServers: req.extraMcpServers,
          })
        : null;

    try {
      const args = buildCodexExecArgs({
        permissionMode: req.permissionMode,
        cwd: req.cwd,
        forkFromSid: req.forkFromSid,
        resumeSid,
      });

      if (mcpCfg) {
        args.push(...mcpCfg.extraCliArgs);
      }
      const modelArg = useModel ? codexModelArg(req.modelId) : null;
      const effortArg = useModel && useEffort ? thinkingToEffort(req.thinkingLevel) : null;
      if (modelArg) args.push("-m", modelArg);
      if (effortArg) args.push("-c", `model_reasoning_effort="${effortArg}"`);
      args.push("-");

      // A fork is a new agent identity (inline its system prompt) but keeps the source history (no handoff).
      const newSession = !resumeSid;
      const composed = composeTurnInput(req, {
        newSession,
        resumeSessionId: resumeSid,
        inlineSystemPrompt: true,
        allowPreamble: !req.forkFromSid,
      });
      const combinedPrompt = composed.text;
      if (composed.includedPreamble) {
        req.onEvent({ type: "log", log: makeLog("warn", "new session: injected recent_conversation_handoff") });
      }

      const { cmd } = resolveWindowsCliExecutable(req.executablePath, args);
      req.onEvent({ type: "log", log: makeLog("acp", `spawn codex (${resumeSid ? "resume" : "exec"})`) });

      const proc = Bun.spawn(cmd, {
        cwd: req.cwd,
        env: req.env,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });

      const turnGuardKey = `${req.processGuardKey}:codex-turn:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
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
      const onModelRejected = (kind: "model" | "effort") => {
        if (kind === "effort") {
          if (effortRejected) return;
          effortRejected = true;
        } else {
          if (modelRejected) return;
          modelRejected = true;
        }
        // codex would otherwise retry the 404/400 five times (~30s) before failing the turn.
        try {
          proc.kill();
        } catch {
          // ignore
        }
      };

      try {
        void Promise.resolve(proc.stdin.write(combinedPrompt)).catch(() => {});
        void Promise.resolve(proc.stdin.end()).catch(() => {});
      } catch {
        // child exited before reading stdin; exitCode & stderr will surface below
      }

      let fullText = "";
      let sessionId: string | null = resumeSid;
      let costUsd = 0;
      let failureText = "";
      let usage: AgentTokenUsageDTO | null = null;
      let stdoutTail = "";
      let sawTurnCompleted = false;
      let resolveTurnCompleted: (() => void) | null = null;
      const turnCompletedSignal = new Promise<void>((resolve) => {
        resolveTurnCompleted = resolve;
      });

      const decoder = new TextDecoder();
      let buf = "";
      const tracer = new CodexTraceExtractor();
      const parseCallbacks = {
        onSession: (sid: string) => {
          sessionId = sid;
        },
        onText: (txt: string) => {
          fullText += txt;
          req.onEvent({ type: "delta", text: txt });
        },
        onCost: (c: number) => {
          costUsd += c;
        },
        onModelRejected: useModel ? onModelRejected : undefined,
        onFailure: (msg: string) => {
          failureText = msg;
        },
        onCompleted: () => {
          sawTurnCompleted = true;
          failureText = "";
          resolveTurnCompleted?.();
          resolveTurnCompleted = null;
        },
        onUsage: (u: AgentTokenUsageDTO | null) => {
          usage = u;
        },
        tracer,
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
              this.parseCodexLine(line, req, parseCallbacks);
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
          this.parseCodexLine(buf, req, parseCallbacks);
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
        terminalSignal: turnCompletedSignal,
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
              `codex turn.completed received but pipe stayed open (${postResultDrainGraceMs}ms) → cleaning up lingering grandchildren`,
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

      const staleResume =
        Boolean(resumeSid) &&
        !fullText &&
        (exitCode !== 0 || Boolean(failureText)) &&
        CODEX_STALE_RESUME_RE.test(`${stderrText}\n${failureText}\n${stdoutTail}`);
      // Some builds silently open a NEW thread for an unknown id: surface it (no handoff possible here).
      const silentlyNew = Boolean(resumeSid) && sessionId !== null && sessionId !== resumeSid;
      if (silentlyNew) {
        req.onEvent({ type: "log", log: makeLog("warn", `codex resumed ${resumeSid} as a NEW thread ${sessionId}`) });
      }
      const effectiveExitCode = exitCode !== 0 ? exitCode : failureText && !aborted ? 1 : 0;
      const effectiveStreamError =
        failureText || (effectiveExitCode !== 0 && !aborted ? stderrText.trim() : "");
      if (!aborted && effectiveExitCode === 0) composed.commit(sessionId);
      return {
        result: {
          text: fullText || failureText || stderrText.trim(),
          externalSid: staleResume ? null : sessionId,
          costUsd,
          exitCode: effectiveExitCode,
          aborted,
          stopReason: aborted
            ? "cancelled"
            : effectiveExitCode === 0 || sawTurnCompleted
              ? "end_turn"
              : "process_exit",
          startedNewSession: newSession || silentlyNew,
          usedPreamble: composed.includedPreamble,
          usage,
          effectiveModelId: modelArg ?? null,
          effectiveThinkingLevel: effortArg ? (req.thinkingLevel ?? null) : null,
          ...(effectiveStreamError ? { streamError: effectiveStreamError } : {}),
        },
        modelRejected: modelRejected && !fullText,
        effortRejected: effortRejected && !fullText,
        staleResume,
      };
    } finally {
      mcpCfg?.cleanup();
    }
  }

  public parseCodexLine(
    line: string,
    req: Pick<AgentTurnRequest, "rawLogPath" | "onEvent" | "modelId" | "cliPricing">,
    cb: {
      onSession: (sid: string) => void;
      onText: (txt: string) => void;
      onCost: (c: number) => void;
      onModelRejected?: (kind: "model" | "effort") => void;
      onFailure?: (message: string) => void;
      onCompleted?: () => void;
      /** Native `turn.completed.usage` (normalized: cached part split out of input_tokens). */
      onUsage?: (usage: AgentTokenUsageDTO | null) => void;
      /** Per-run structured trace extractor (reasoning / command / MCP / file change items). */
      tracer?: CodexTraceExtractor;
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

    if (obj.type === "thread.started" && typeof obj.thread_id === "string") {
      cb.onSession(obj.thread_id);
      req.onEvent({ type: "session_id", sessionId: obj.thread_id });
      return;
    }

    if (cb.tracer) {
      for (const item of cb.tracer.handle(obj)) req.onEvent({ type: "trace", item });
    }

    if (obj.type === "item.completed" && obj.item && typeof obj.item === "object") {
      const item = obj.item as Record<string, unknown>;
      if (item.type === "agent_message" && typeof item.text === "string") {
        cb.onText(item.text);
      } else if (item.type === "command_execution" && typeof item.command === "string") {
        req.onEvent({ type: "log", log: makeLog("tool", `exec: ${item.command.slice(0, 120)}`) });
      } else if (item.type === "mcp_tool_call" && typeof item.tool === "string") {
        req.onEvent({ type: "log", log: makeLog("mcp", `call ${item.tool}`) });
      }
      return;
    }

    // Unknown model / unsupported reasoning effort → API 404/400 surfaced as `error` / `turn.failed`
    if (obj.type === "error" || obj.type === "turn.failed") {
      const errObj = obj.error && typeof obj.error === "object" ? (obj.error as Record<string, unknown>) : null;
      const msg = typeof obj.message === "string" ? obj.message : typeof errObj?.message === "string" ? errObj.message : "";
      if (cb.onModelRejected && CODEX_EFFORT_REJECTED_RE.test(msg)) {
        cb.onModelRejected("effort");
      } else if (cb.onModelRejected && CODEX_MODEL_REJECTED_RE.test(msg)) {
        cb.onModelRejected("model");
      } else if (msg) {
        // Surface the real failure (e.g. 400 INVALID_ARGUMENT, 403 plan/billing, 429 quota) instead of an empty reply.
        const short = msg.replace(/,\s*url:.*$/s, "").slice(0, 300);
        cb.onFailure?.(short);
        req.onEvent({ type: "log", log: makeLog("err", short) });
      }
      return;
    }

    if (obj.type === "turn.completed") {
      cb.onCompleted?.();
      const normalized = codexUsage(
        obj.usage,
        obj.model_context_window ?? obj.context_window ?? obj.contextWindow,
      );
      cb.onUsage?.(normalized);
      const est = estimateUsageCostUsd(normalized, {
        cli: "codex",
        modelId: req.modelId,
        pricingTable: req.cliPricing,
      });
      if (est && est.costUsd > 0) {
        cb.onCost(est.costUsd);
        req.onEvent({ type: "cost", costUsd: est.costUsd });
      }
      req.onEvent({ type: "log", log: makeLog("ok", "codex turn completed") });
    }
  }
}
