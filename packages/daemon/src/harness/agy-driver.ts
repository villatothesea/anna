/**
 * First-class Antigravity (`agy` / `antigravity`) CLI driver.
 * Default transport: official `agy acp` (see acp-driver.ts) with per-session HTTP MCP + model/thinking config.
 * Legacy `--print` stream-json mode (ANNA_AGY_USE_PRINT=1) is kept as a fallback without MCP tools.
 * Inspired by huacnlee/noop (MIT) src/agy-output.ts.
 *
 * `agy --output-format stream-json` emits one NDJSON object per line:
 *   {"event":"init","conversation_id":"…","init":{…}}
 *   {"event":"step_update","step_update":{"conversation_id":"…","step_type":"agent_response","state":"ACTIVE","text_delta":"…"}}
 *   {"event":"step_update","step_update":{"step_type":"tool","state":"ACTIVE|DONE|ERROR","tool_name":"…","tool_info":{"error":{…}}}}
 *   {"event":"result","result":{"conversation_id":"…","status":"SUCCESS|ERROR","response":"…","error":"…","denied_actions":[…]}}
 * plus occasional plain-text diagnostics (e.g. "jetski: no output produced …") interleaved on stdout.
 */
import type { AgentLogItemDTO } from "@anna/shared";
import type { AgentTurnDriver, AgentTurnRequest, AgentTurnResult } from "./driver.interface.ts";
import { makeLog } from "./driver.interface.ts";
import type { AgentTokenUsageDTO } from "@anna/shared";
import {
  AcpStdioDriver,
  DEFAULT_POST_REPLY_IDLE_TIMEOUT_MS,
  type AcpStdioDriverOptions,
} from "./acp-driver.ts";
import { resolveWindowsCliExecutable } from "../cli-supply/registry.ts";
import { JsonlStore } from "./jsonl-store.ts";
import { composeTurnInput } from "./turn-input.ts";
import { acpUsage, resolveTurnCostUsd } from "./usage.ts";
import { awaitProcessExitAndDrain } from "./process-exit-drain.ts";

export interface AgyParsedChunk {
  /** Assistant-visible streamed text (only `agent_response` deltas / generic deltas). */
  text: string;
  /** Final full response from the `result` envelope (fallback when no deltas streamed). */
  finalResponse?: string;
  sessionId?: string;
  /** Error message from a `result` envelope with `status: "ERROR"` or an `error` event. */
  error?: string;
  /** Structured log lines (tool calls, tool errors, denied actions). */
  logs?: Array<{ tag: AgentLogItemDTO["tag"]; msg: string }>;
  /** Non-JSON stdout line (CLI diagnostics) — never treated as assistant text. */
  diagnostic?: string;
  /** Native `result.usage` (camelCase ACP-style names only; anything else → absent). */
  usage?: AgentTokenUsageDTO | null;
  /** Tool lifecycle signal for `--print` stream-json post-reply idle watchdog. */
  toolState?: { key: string; state: "active" | "done" };
  /** True when chunk represents active thinking/reasoning step. */
  isThought?: boolean;
  /** True when chunk is a terminal `result` envelope. */
  isResult?: boolean;
}

const STALE_CONVERSATION_RE = /conversation\s+"?[^"\s]*"?\s*not\s+found/i;

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function rec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export class AgyCliDriver implements AgentTurnDriver {
  public readonly id = "antigravity" as const;
  private readonly acp: AcpStdioDriver;
  private readonly jsonl = new JsonlStore();
  private readonly postReplyIdleTimeoutMsOverride: number | null;
  private readonly postReplyIdleTimeoutMs: number;

  constructor(opts?: AcpStdioDriverOptions) {
    this.acp = new AcpStdioDriver(opts);
    const envRaw = process.env.ANNA_AGY_POST_REPLY_IDLE_MS ?? process.env.ANNA_ACP_POST_REPLY_IDLE_MS;
    const envMs = envRaw !== undefined && envRaw !== "" ? Number(envRaw) : Number.NaN;
    this.postReplyIdleTimeoutMsOverride =
      opts?.postReplyIdleTimeoutMs !== undefined &&
      Number.isFinite(opts.postReplyIdleTimeoutMs) &&
      opts.postReplyIdleTimeoutMs >= 0
        ? Math.floor(opts.postReplyIdleTimeoutMs)
        : null;
    this.postReplyIdleTimeoutMs =
      this.postReplyIdleTimeoutMsOverride ??
      (Number.isFinite(envMs) && envMs >= 0 ? Math.floor(envMs) : DEFAULT_POST_REPLY_IDLE_TIMEOUT_MS);
  }

  private resolvePostReplyIdleTimeoutMs(req: AgentTurnRequest): number {
    if (this.postReplyIdleTimeoutMsOverride !== null) {
      return this.postReplyIdleTimeoutMsOverride;
    }
    const raw =
      req.env.ANNA_AGY_POST_REPLY_IDLE_MS ??
      req.env.ANNA_ACP_POST_REPLY_IDLE_MS ??
      process.env.ANNA_AGY_POST_REPLY_IDLE_MS ??
      process.env.ANNA_ACP_POST_REPLY_IDLE_MS;
    if (raw !== undefined && raw !== "") {
      const n = Number(raw);
      if (Number.isFinite(n) && n >= 0) return Math.floor(n);
    }
    return this.postReplyIdleTimeoutMs;
  }

  /** Warm `agy acp` session pool (exposed for diagnostics / tests). */
  public get acpPool() {
    return this.acp.pool;
  }

  public async evictWarmSession(scopeKey: string): Promise<void> {
    await this.acp.evictWarmSession(scopeKey);
  }

  public countHealthyWarmSessions(): number {
    return this.acp.pool.countHealthy();
  }

  public async reloadStaleWarmSessions(
    targetFastshHash: string,
    isScopeRunning: (scopeKey: string) => boolean,
    scopePrefix?: string,
  ) {
    return await this.acp.reloadStaleWarmSessions(targetFastshHash, isScopeRunning, scopePrefix);
  }

  public async reconcileSkillsCatalogHash(
    targetSkillsCatalogHash: string,
    isScopeRunning: (scopeKey: string) => boolean,
    opts?: { forceReloadIdle?: boolean },
  ) {
    return await this.acp.reconcileSkillsCatalogHash(targetSkillsCatalogHash, isScopeRunning, opts);
  }

  public async shutdown(): Promise<void> {
    await this.acp.shutdown();
  }

  public async runTurn(req: AgentTurnRequest): Promise<AgentTurnResult> {
    const permissionMode = req.permissionMode ?? "bypass";
    {
      // Default: official `agy acp` (@agentclientprotocol/sdk) with per-session HTTP MCP injection and
      // model / thinking config. `ANNA_AGY_USE_PRINT=1` opts back into legacy `--print` stream-json mode
      // (which cannot receive ANNA MCP tools: agy only reads its global mcp_config.json there).
      if (req.env.ANNA_AGY_USE_PRINT !== "1" && process.env.ANNA_AGY_USE_PRINT !== "1") {
        return await this.acp.runAcpTurn(req, ["acp"]);
      }
      if (req.mcpUrl) {
        req.onEvent({
          type: "log",
          log: makeLog("warn", "agy --print mode: ANNA MCP tools unavailable (use default ACP mode)"),
        });
      }

      const first = await this.spawnOnce(req, permissionMode, req.externalSid ?? null, req.forkFromSid ? false : true);
      // Self-heal: a stale/pruned `--conversation` id makes agy fail immediately with
      // `conversation "<id>" not found`. Without this the persisted sid would poison every later turn.
      if (
        req.externalSid &&
        !first.aborted &&
        first.text === "" &&
        first.error &&
        STALE_CONVERSATION_RE.test(first.error)
      ) {
        req.onEvent({
          type: "log",
          log: makeLog("warn", `antigravity conversation ${req.externalSid} not found; starting a new one`),
        });
        const retry = await this.spawnOnce(req, permissionMode, null, true);
        return this.toResult(retry, req);
      }
      return this.toResult(first, req);
    }
  }

  private toResult(r: SpawnOutcome, req?: Pick<AgentTurnRequest, "modelId" | "cliPricing">): AgentTurnResult {
    const text = r.text || r.error || r.diagnostics.join("\n").trim() || r.stderr;
    const effectiveCostUsd = resolveTurnCostUsd({
      cli: "antigravity",
      modelId: req?.modelId,
      usage: r.usage,
      pricingTable: req?.cliPricing,
    });
    const effectiveExitCode = r.exitCode !== 0 ? r.exitCode : r.error && !r.aborted ? 1 : 0;
    const effectiveStreamError =
      r.error || (effectiveExitCode !== 0 && !r.aborted ? r.stderr : "");
    return {
      text,
      externalSid: r.sessionId,
      costUsd: effectiveCostUsd,
      exitCode: effectiveExitCode,
      aborted: r.aborted,
      stopReason: r.aborted ? "cancelled" : effectiveExitCode === 0 ? "end_turn" : "process_exit",
      startedNewSession: r.startedNewSession,
      usedPreamble: r.usedPreamble,
      usage: r.usage,
      ...(effectiveStreamError ? { streamError: effectiveStreamError } : {}),
    };
  }

  private async spawnOnce(
    req: AgentTurnRequest,
    permissionMode: NonNullable<AgentTurnRequest["permissionMode"]>,
    conversationId: string | null,
    allowPreamble: boolean,
  ): Promise<SpawnOutcome> {
    const newSession = !conversationId;
    const composed = composeTurnInput(req, {
      newSession,
      resumeSessionId: conversationId,
      inlineSystemPrompt: true,
      allowPreamble,
    });
    const combinedPrompt = composed.text;
    if (composed.includedPreamble) {
      req.onEvent({ type: "log", log: makeLog("warn", "new session: injected recent_conversation_handoff") });
    }

    // `--print=<prompt>` (attached form): agy rejects `-p <value>` when the value looks like a flag
    // (e.g. a prompt starting with `--`), so always bind the prompt to the flag explicitly.
    const args = [`--print=${combinedPrompt}`, "--output-format", "stream-json"];
    if (permissionMode === "bypass") {
      args.push("--dangerously-skip-permissions");
    } else if (permissionMode === "askOnWrite") {
      args.push("--mode", "accept-edits");
    } else if (permissionMode === "readOnly") {
      args.push("--mode", "plan");
    }
    if (conversationId) {
      args.push("--conversation", conversationId);
    }

    const env: Record<string, string> = {
      ...req.env,
      ANNA_PERMISSION_MODE: permissionMode,
    };

    const { cmd } = resolveWindowsCliExecutable(req.executablePath, args);
    req.onEvent({
      type: "log",
      log: makeLog("acp", `spawn antigravity (${permissionMode}${conversationId ? ", resume" : ", new"})`),
    });

    const proc = Bun.spawn(cmd, {
      cwd: req.cwd,
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const turnGuardKey = `${req.processGuardKey}::agy-print:${proc.pid}`;
    req.processRegistry.attach(turnGuardKey, proc.pid);
    req.processRegistry.attach(req.processGuardKey, proc.pid);

    let aborted = false;
    let postReplySettled = false;
    let resultReceived = false;
    let hasTextAfterLastTool = false;
    const activeTools = new Set<string>();
    let postReplyIdleTimer: ReturnType<typeof setTimeout> | null = null;
    let stdoutReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let resolveTerminal!: () => void;
    const terminalSignal = new Promise<void>((r) => {
      resolveTerminal = r;
    });
    let resolvePostReplySettled!: () => void;
    const postReplySettledSignal = new Promise<void>((r) => {
      resolvePostReplySettled = r;
    });

    const clearPostReplyIdleTimer = () => {
      if (postReplyIdleTimer) {
        clearTimeout(postReplyIdleTimer);
        postReplyIdleTimer = null;
      }
    };

    const reapProcessTreeNow = () => {
      try {
        proc.kill();
      } catch {
        // ignore
      }
      void req.processRegistry.kill(turnGuardKey).catch(() => {});
      void stdoutReader?.cancel().catch(() => {});
    };

    const postReplyIdleTimeoutMs = this.resolvePostReplyIdleTimeoutMs(req);
    const armPostReplyIdleIfEligible = () => {
      clearPostReplyIdleTimer();
      if (postReplyIdleTimeoutMs <= 0) return;
      if (aborted || postReplySettled || resultReceived) return;
      if (!hasTextAfterLastTool || activeTools.size > 0) return;
      if (streamed.trim().length === 0) return;
      postReplyIdleTimer = setTimeout(() => {
        postReplyIdleTimer = null;
        if (aborted || postReplySettled || resultReceived) return;
        if (!hasTextAfterLastTool || activeTools.size > 0 || streamed.trim().length === 0) return;
        postReplySettled = true;
        req.onEvent({
          type: "log",
          log: makeLog(
            "warn",
            `post-reply silence (${postReplyIdleTimeoutMs}ms, 0 active tools) → reclaiming CLI process tree & completing turn`,
          ),
        });
        reapProcessTreeNow();
        resolvePostReplySettled();
      }, postReplyIdleTimeoutMs);
    };

    const onAbort = () => {
      aborted = true;
      clearPostReplyIdleTimer();
      reapProcessTreeNow();
    };
    req.signal?.addEventListener("abort", onAbort, { once: true });
    if (req.signal?.aborted) onAbort();

    let streamed = "";
    let finalResponse = "";
    let error = "";
    let usage: AgentTokenUsageDTO | null = null;
    const diagnostics: string[] = [];
    let sessionId: string | null = conversationId;

    const handleLine = (line: string) => {
      const parsed = this.parseAgyChunk(line);
      if (parsed.sessionId && parsed.sessionId !== sessionId) {
        sessionId = parsed.sessionId;
        req.onEvent({ type: "session_id", sessionId: parsed.sessionId });
      }
      if (parsed.finalResponse) finalResponse = parsed.finalResponse;
      if (parsed.usage) usage = parsed.usage;
      if (parsed.error) error = parsed.error;
      if (parsed.diagnostic) {
        diagnostics.push(parsed.diagnostic);
        req.onEvent({ type: "log", log: makeLog("warn", parsed.diagnostic.slice(0, 300)) });
      }
      for (const l of parsed.logs ?? []) {
        req.onEvent({ type: "log", log: makeLog(l.tag, l.msg) });
      }
      if (parsed.isThought) {
        hasTextAfterLastTool = false;
        clearPostReplyIdleTimer();
      }
      if (parsed.toolState) {
        hasTextAfterLastTool = false;
        clearPostReplyIdleTimer();
        if (parsed.toolState.state === "active") {
          activeTools.add(parsed.toolState.key);
        } else {
          activeTools.delete(parsed.toolState.key);
        }
      }
      if (parsed.text) {
        streamed += parsed.text;
        req.onEvent({ type: "delta", text: parsed.text });
        if (
          activeTools.size === 0 &&
          streamed.trim().length > 0 &&
          (parsed.text.trim().length > 0 || hasTextAfterLastTool)
        ) {
          hasTextAfterLastTool = true;
          armPostReplyIdleIfEligible();
        }
      }
      if (parsed.isResult) {
        resultReceived = true;
        clearPostReplyIdleTimer();
        resolveTerminal();
      }
    };

    try {
      const decoder = new TextDecoder();
      let lineBuf = "";
      const readStdout = async () => {
        stdoutReader = proc.stdout.getReader();
        try {
          while (true) {
            const { done, value } = await stdoutReader.read();
            if (done) break;
            if (!value) continue;
            const piece = decoder.decode(value, { stream: true });
            this.jsonl.appendRaw(req.rawLogPath, piece);
            lineBuf += piece;
            let nl = lineBuf.indexOf("\n");
            while (nl >= 0) {
              const line = lineBuf.slice(0, nl).trim();
              lineBuf = lineBuf.slice(nl + 1);
              if (line) handleLine(line);
              nl = lineBuf.indexOf("\n");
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
        const tail = (lineBuf + decoder.decode()).trim();
        if (tail) handleLine(tail);
      };

      const drainPromise = awaitProcessExitAndDrain({
        exited: proc.exited,
        stdoutDone: readStdout(),
        stderrStream: proc.stderr,
        terminalSignal,
        onDrainTimeout: () => {
          void stdoutReader?.cancel().catch(() => {});
        },
        onResultDrainTimeout: () => {
          reapProcessTreeNow();
        },
      });

      const outcome = await Promise.race([
        drainPromise.then((res) => ({ kind: "drained" as const, res })),
        postReplySettledSignal.then(async () => {
          await req.processRegistry.kill(turnGuardKey).catch(() => {});
          return {
            kind: "post_reply_settled" as const,
            res: { stderrText: "", exitCode: 0, resultDrainTimedOut: false },
          };
        }),
      ]);

      const { stderrText, exitCode } = outcome.res;
      if (postReplySettled) {
        req.onEvent({
          type: "log",
          log: makeLog("ok", "agy turn completed (reclaimed after post-reply orphan background task silence)"),
        });
      } else if (error) {
        req.onEvent({ type: "log", log: makeLog("err", error.slice(0, 300)) });
      } else if (exitCode !== 0 && stderrText.trim() && !aborted) {
        req.onEvent({ type: "log", log: makeLog("err", stderrText.trim().slice(0, 300)) });
      }

      const text = (streamed || finalResponse).trim();
      const effectiveExitCode = postReplySettled ? 0 : exitCode;
      // A stale `--conversation` id fails before any reply: do not record hashes for it.
      if (!aborted && effectiveExitCode === 0 && !error) composed.commit(sessionId);
      return {
        text,
        error: postReplySettled ? "" : error,
        diagnostics,
        stderr: postReplySettled ? "" : stderrText.trim(),
        sessionId,
        exitCode: effectiveExitCode,
        aborted,
        startedNewSession: newSession,
        usedPreamble: composed.includedPreamble,
        usage,
      };
    } finally {
      clearPostReplyIdleTimer();
      req.signal?.removeEventListener("abort", onAbort);
      req.processRegistry.untrack(req.processGuardKey, proc.pid);
      if (postReplySettled || aborted) {
        await req.processRegistry.kill(turnGuardKey).catch(() => {});
      } else {
        req.processRegistry.untrack(turnGuardKey, proc.pid);
      }
    }
  }

  public parseAgyChunk(chunk: string): AgyParsedChunk {
    const trimmed = chunk.trim();
    if (!trimmed) return { text: "" };

    let obj: Record<string, unknown>;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const r = rec(parsed);
      if (!r) return { text: "", diagnostic: trimmed };
      obj = r;
    } catch {
      // Plain-text CLI diagnostics must never leak into the assistant reply.
      return { text: "", diagnostic: trimmed };
    }

    const event = str(obj.event);
    const stepUpdate = rec(obj.step_update);
    const resultObj = rec(obj.result);

    const sid =
      str(obj.conversation_id) ||
      str(stepUpdate?.conversation_id) ||
      str(resultObj?.conversation_id) ||
      str(obj.session_id) ||
      undefined;
    const withSid = <T extends AgyParsedChunk>(c: T): T => (sid ? { ...c, sessionId: sid } : c);

    // Official `agy --output-format stream-json` events
    if (event === "init") {
      return withSid({ text: "" });
    }
    if (event === "step_update" && stepUpdate) {
      const stepType = str(stepUpdate.step_type);
      const state = str(stepUpdate.state);
      if (stepType === "agent_response") {
        return withSid({ text: str(stepUpdate.text_delta) });
      }
      if (stepType === "thought" || stepType === "thinking") {
        return withSid({ text: "", isThought: true });
      }
      if (stepType === "tool") {
        const toolInfo = rec(stepUpdate.tool_info);
        const name = str(stepUpdate.tool_name) || str(toolInfo?.name) || "tool";
        const toolKey =
          str(stepUpdate.step_id) ||
          str(stepUpdate.tool_call_id) ||
          str(toolInfo?.id) ||
          (typeof stepUpdate.step_index === "number" ? `step:${stepUpdate.step_index}` : name);
        const upperState = state.toUpperCase();
        const isAnna = name.startsWith("mcp__anna") || name.startsWith("anna_");
        if (upperState === "ACTIVE" || upperState === "IN_PROGRESS" || upperState === "RUNNING") {
          return withSid({
            text: "",
            logs: [{ tag: isAnna ? "mcp" : "tool", msg: `call ${name}` }],
            toolState: { key: toolKey, state: "active" },
          });
        }
        if (upperState === "ERROR" || upperState === "FAILED") {
          const errObj = rec(toolInfo?.error);
          const msg = str(errObj?.message) || str(toolInfo?.error) || "failed";
          return withSid({
            text: "",
            logs: [{ tag: "err", msg: `${name}: ${msg.split("\n")[0]!.slice(0, 240)}` }],
            toolState: { key: toolKey, state: "done" },
          });
        }
        if (upperState === "DONE" || upperState === "COMPLETED" || upperState === "CANCELLED" || upperState === "OK") {
          return withSid({ text: "", toolState: { key: toolKey, state: "done" } });
        }
      }
      return withSid({ text: "" });
    }
    if (event === "result" && resultObj) {
      const out: AgyParsedChunk = { text: "", isResult: true };
      const resp = str(resultObj.response);
      if (resp) out.finalResponse = resp;
      const usage = acpUsage(resultObj.usage);
      if (usage) out.usage = usage;
      const status = str(resultObj.status).toUpperCase();
      const err = str(resultObj.error) || str(rec(resultObj.error)?.message);
      if (status === "ERROR" || err) {
        out.error = err || "antigravity turn failed";
      }
      const denied = Array.isArray(resultObj.denied_actions) ? resultObj.denied_actions : [];
      if (denied.length > 0) {
        const names = denied
          .map((d) => str(rec(d)?.action) || str(rec(d)?.display_name))
          .filter(Boolean)
          .join(", ");
        out.logs = [{ tag: "warn", msg: `permission denied: ${names || denied.length}` }];
      }
      return withSid(out);
    }
    if (event === "error") {
      const errObj = rec(obj.error);
      return withSid({ text: "", error: str(obj.error) || str(errObj?.message) || str(obj.message) || "antigravity error" });
    }

    // Single-object `--output-format json` fallback
    if (typeof obj.response === "string" && typeof obj.status === "string") {
      const out: AgyParsedChunk = { text: "", finalResponse: obj.response };
      if (obj.status.toUpperCase() === "ERROR") out.error = str(obj.error) || "antigravity turn failed";
      return withSid(out);
    }

    // Unknown official event types carry no assistant text.
    if (event) return withSid({ text: "" });

    // Generic streaming text delta fallback (legacy / ACP-like shapes)
    const type = str(obj.type);
    let text = "";
    const deltaObj = rec(obj.delta);
    if (typeof obj.delta === "string") {
      text = obj.delta;
    } else if (deltaObj && typeof deltaObj.text === "string") {
      text = deltaObj.text;
    } else if (typeof obj.text === "string" && type !== "thinking") {
      text = obj.text;
    } else if (typeof obj.content === "string" && type !== "thinking") {
      text = obj.content;
    }
    return withSid({ text });
  }
}

interface SpawnOutcome {
  text: string;
  error: string;
  diagnostics: string[];
  stderr: string;
  sessionId: string | null;
  exitCode: number;
  aborted: boolean;
  startedNewSession: boolean;
  usedPreamble: boolean;
  usage: AgentTokenUsageDTO | null;
}
