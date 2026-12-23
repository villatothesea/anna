/**
 * First-class Pi (`@earendil-works/pi-coding-agent`) CLI driver using native `pi --mode json`.
 *
 * Verified against real `pi` 1.7.0 (`pi --help`, `docs/json.md`, `docs/cli.md`, `docs/mcp.md`):
 * - `pi --mode json` emits strict LF-delimited JSONL:
 *   - `{"type":"session","version":3,"id":"<uuid>",...}`
 *   - `{"type":"message_update","usage":{...},"assistantMessageEvent":{"type":"text_delta"|"thinking_delta",...}}`
 *   - `{"type":"tool_execution_start","toolCallId":"...","toolName":"...","args":{...}}`
 *   - `{"type":"tool_execution_end","toolCallId":"...","toolName":"...","result":{...},"isError":false,"durationMs":...}`
 *   - `{"type":"message_end","message":{"role":"assistant","content":[...],"stopReason":"...","errorMessage":"...","usage":{...}}}`
 *   - `{"type":"agent_settled","aborted":false}`
 * - Model / thinking: `--model <id>` & `--thinking <off|low|medium|high|xhigh>`
 * - Session continuity & native fork: `--session <id>` & `--fork <id>`
 * - Read-only sandbox: `--tools read,grep,find,ls` (disables bash/powershell/edit/write while keeping MCP tools)
 * - Zero-pollution per-session MCP: isolated `--agent-dir <tmp>` + real `--session-dir <real>`
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentTokenUsageDTO, ThinkingLevel } from "@anna/shared";
import { resolveWindowsCliExecutable } from "../cli-supply/registry.ts";
import { ANNA_MCP_SERVER_NAME, RESERVED_ANNA_MCP_SERVER_NAMES } from "../mcp/server-names.ts";
import type {
  AgentTraceStep,
  AgentTurnDriver,
  AgentTurnRequest,
  AgentTurnResult,
  ExtraMcpServerConfig,
} from "./driver.interface.ts";
import { makeLog } from "./driver.interface.ts";
import { JsonlStore } from "./jsonl-store.ts";
import { awaitProcessExitAndDrain } from "./process-exit-drain.ts";
import { composeTurnInput } from "./turn-input.ts";
import { piUsage, resolveTurnCostUsd, sumUsage } from "./usage.ts";

export interface PiParsedEvent {
  sessionId?: string;
  textDelta?: string;
  finalAssistantText?: string;
  isThought?: boolean;
  thoughtDelta?: string;
  usage?: AgentTokenUsageDTO | null;
  reportedCostUsd?: number;
  error?: string;
  abortedByEvent?: boolean;
  isSettled?: boolean;
  toolStart?: { id: string; name: string; args?: string };
  toolEnd?: { id: string; name: string; isError: boolean; result?: string; durationMs?: number };
}

function rec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** Maps ANNA `ThinkingLevel` to `pi --thinking` flag values (`off|minimal|low|medium|high|xhigh|max`). */
export function mapThinkingToPi(level: ThinkingLevel | null | undefined): string | null {
  switch (level) {
    case "off":
      return "off";
    case "low":
      return "low";
    case "medium":
      return "medium";
    case "high":
      return "high";
    case "extra":
      return "xhigh";
    default:
      return null;
  }
}

function extractTextFromPiContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    const r = rec(item);
    if (!r) continue;
    if (r.type === "text" && typeof r.text === "string") {
      parts.push(r.text);
    }
  }
  return parts.join("");
}

function extractCostTotal(rawUsage: unknown): number {
  const u = rec(rawUsage);
  const cost = rec(u?.cost);
  const total = cost?.total;
  return typeof total === "number" && Number.isFinite(total) && total > 0 ? total : 0;
}

/**
 * Pure parser for a single `pi --mode json` JSONL stdout line.
 * Exported for deterministic unit testing.
 */
export function parsePiJsonLine(line: string): PiParsedEvent | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  let obj: Record<string, unknown>;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    const r = rec(parsed);
    if (!r) return null;
    obj = r;
  } catch {
    return null;
  }

  const type = str(obj.type);
  if (type === "session") {
    const id = str(obj.id).trim();
    return id ? { sessionId: id } : {};
  }

  if (type === "message_update") {
    const out: PiParsedEvent = {};
    const u = piUsage(obj.usage);
    if (u) out.usage = u;
    const cost = extractCostTotal(obj.usage);
    if (cost > 0) out.reportedCostUsd = cost;

    const ev = rec(obj.assistantMessageEvent);
    if (ev) {
      const evType = str(ev.type);
      if (evType === "text_delta" && typeof ev.delta === "string" && ev.delta) {
        out.textDelta = ev.delta;
      } else if (evType === "thinking_delta") {
        out.isThought = true;
        if (typeof ev.delta === "string" && ev.delta) {
          out.thoughtDelta = ev.delta;
        }
      } else if (evType === "thinking_start") {
        out.isThought = true;
      } else if (evType === "error") {
        const errObj = rec(ev.error);
        const errText =
          str(ev.error) || str(errObj?.errorMessage) || str(errObj?.message) || str(ev.reason);
        if (errText) out.error = errText;
      }
    }
    return out;
  }

  if (type === "message_end") {
    const msg = rec(obj.message);
    if (!msg || str(msg.role) !== "assistant") return {};
    const out: PiParsedEvent = {};
    const u = piUsage(msg.usage);
    if (u) out.usage = u;
    const cost = extractCostTotal(msg.usage);
    if (cost > 0) out.reportedCostUsd = cost;

    const finalTxt = extractTextFromPiContent(msg.content);
    if (finalTxt) out.finalAssistantText = finalTxt;

    const stopReason = str(msg.stopReason).toLowerCase();
    const errMsg = str(msg.errorMessage).trim();
    if (stopReason === "aborted") {
      out.abortedByEvent = true;
    } else if (stopReason === "error" || errMsg) {
      out.error = errMsg || `pi assistant stopped with reason=${stopReason || "error"}`;
    }
    return out;
  }

  if (type === "tool_execution_start") {
    const id = str(obj.toolCallId) || `pi-tool-${Date.now()}`;
    const name = str(obj.toolName) || "tool";
    let argsText: string | undefined;
    if (obj.args !== undefined) {
      try {
        argsText = typeof obj.args === "string" ? obj.args : JSON.stringify(obj.args);
      } catch {
        // ignore
      }
    }
    return { toolStart: { id, name, ...(argsText ? { args: argsText } : {}) } };
  }

  if (type === "tool_execution_end") {
    const id = str(obj.toolCallId) || "";
    const name = str(obj.toolName) || "tool";
    const isError = obj.isError === true;
    const durationMs =
      typeof obj.durationMs === "number" && Number.isFinite(obj.durationMs)
        ? Math.max(0, Math.round(obj.durationMs))
        : undefined;
    let resultText: string | undefined;
    const resRec = rec(obj.result);
    if (resRec && Array.isArray(resRec.content)) {
      resultText = extractTextFromPiContent(resRec.content);
    } else if (typeof obj.result === "string") {
      resultText = obj.result;
    } else if (obj.result !== undefined) {
      try {
        resultText = JSON.stringify(obj.result);
      } catch {
        // ignore
      }
    }
    return {
      toolEnd: {
        id,
        name,
        isError,
        ...(resultText ? { result: resultText } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
      },
    };
  }

  if (type === "agent_settled") {
    return {
      isSettled: true,
      abortedByEvent: obj.aborted === true,
    };
  }

  if (type === "auto_retry_end" && obj.success === false) {
    const finalError = str(obj.finalError).trim();
    if (finalError) return { error: finalError };
  }

  return {};
}

interface PreparedPiAgentDir {
  agentDir: string;
  sessionDir: string;
  cleanup: () => void;
}

const PI_COPY_CONFIG_FILES = [
  "auth.json",
  "models.json",
  "models-store.json",
  "settings.json",
] as const;

/**
 * Prepares a zero-pollution isolated `--agent-dir` for Pi so ANNA's per-session HTTP MCP server
 * and any extra MCP servers are injected cleanly without mutating `~/.pi/agent/mcp.json`,
 * while keeping session persistence pointed at the real Pi sessions directory via `--session-dir`.
 */
export function prepareIsolatedPiAgentDir(input: {
  mcpUrl: string;
  sessionToken: string;
  mcpConfigsDir: string;
  extraMcpServers?: ExtraMcpServerConfig[];
  annaServerName?: string;
  env?: Record<string, string | undefined>;
}): PreparedPiAgentDir {
  const home = input.env?.USERPROFILE || input.env?.HOME || process.env.USERPROFILE || process.env.HOME || homedir();
  const realAgentDir = input.env?.PI_CODING_AGENT_DIR || process.env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent");
  const sessionDir =
    input.env?.PI_CODING_AGENT_SESSION_DIR ||
    process.env.PI_CODING_AGENT_SESSION_DIR ||
    join(realAgentDir, "sessions");

  mkdirSync(input.mcpConfigsDir, { recursive: true });
  const suffix = `${input.sessionToken.slice(0, 12)}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const agentDir = join(input.mcpConfigsDir, `pi-agent-${suffix}`);
  mkdirSync(agentDir, { recursive: true });

  for (const filename of PI_COPY_CONFIG_FILES) {
    const src = join(realAgentDir, filename);
    if (existsSync(src)) {
      try {
        copyFileSync(src, join(agentDir, filename));
      } catch {
        // non-fatal copy failure
      }
    }
  }

  // Merge user-level mcp.json (read-only) with per-session ANNA HTTP MCP + extra servers.
  const mcpServers: Record<string, unknown> = {};
  const existingMcpPath = join(realAgentDir, "mcp.json");
  if (existsSync(existingMcpPath)) {
    try {
      const parsed = JSON.parse(readFileSync(existingMcpPath, "utf8")) as {
        mcpServers?: Record<string, unknown>;
      };
      if (parsed.mcpServers && typeof parsed.mcpServers === "object") {
        for (const [k, v] of Object.entries(parsed.mcpServers)) {
          if (!RESERVED_ANNA_MCP_SERVER_NAMES.has(k.trim().toLowerCase())) {
            mcpServers[k] = v;
          }
        }
      }
    } catch {
      // ignore malformed user mcp.json
    }
  }

  const cleanUrl = new URL(input.mcpUrl);
  cleanUrl.searchParams.delete("st");
  const annaName = input.annaServerName ?? ANNA_MCP_SERVER_NAME;
  mcpServers[annaName] = {
    type: "http",
    url: cleanUrl.toString(),
    headers: {
      Authorization: `Bearer ${input.sessionToken}`,
    },
    exposure: "direct",
  };

  const seen = new Set<string>(RESERVED_ANNA_MCP_SERVER_NAMES);
  for (const srv of input.extraMcpServers ?? []) {
    const key = srv.name.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (srv.transport === "http") {
      mcpServers[srv.name] = {
        type: "http",
        url: srv.url,
        ...(srv.headers && Object.keys(srv.headers).length > 0 ? { headers: { ...srv.headers } } : {}),
        exposure: "direct",
      };
    } else if (srv.transport === "sse") {
      // Per official Pi `docs/mcp.md`: legacy SSE transport is rejected by Pi.
      continue;
    } else if ("command" in srv) {
      mcpServers[srv.name] = {
        type: "stdio",
        command: srv.command,
        args: [...srv.args],
        ...(srv.env && Object.keys(srv.env).length > 0 ? { env: { ...srv.env } } : {}),
        exposure: "direct",
      };
    }
  }

  writeFileSync(join(agentDir, "mcp.json"), JSON.stringify({ mcpServers }, null, 2), "utf8");

  return {
    agentDir,
    sessionDir,
    cleanup: () => {
      try {
        rmSync(agentDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup failure
      }
    },
  };
}

export class PiCliDriver implements AgentTurnDriver {
  public readonly id = "pi" as const;
  private readonly jsonl = new JsonlStore();

  public async runTurn(req: AgentTurnRequest): Promise<AgentTurnResult> {
    const permissionMode = req.permissionMode ?? "bypass";
    const newSession = !req.externalSid || Boolean(req.forkFromSid);
    const composed = composeTurnInput(req, {
      newSession,
      resumeSessionId: req.forkFromSid ? null : (req.externalSid ?? null),
      inlineSystemPrompt: true,
      allowPreamble: !req.forkFromSid,
    });
    if (composed.includedPreamble) {
      req.onEvent({ type: "log", log: makeLog("warn", "new session: injected recent_conversation_handoff") });
    }

    const isolatedMcp =
      req.mcpUrl && req.mcpSessionToken
        ? prepareIsolatedPiAgentDir({
            mcpUrl: req.mcpUrl,
            sessionToken: req.mcpSessionToken,
            mcpConfigsDir: req.paths.mcpConfigsDir,
            extraMcpServers: req.extraMcpServers,
            annaServerName: req.annaMcpServerName,
            env: req.env,
          })
        : null;

    try {
      const args: string[] = ["--mode", "json"];
      if (isolatedMcp) {
        args.push("--agent-dir", isolatedMcp.agentDir, "--session-dir", isolatedMcp.sessionDir);
      }
      if (req.modelId?.trim()) {
        args.push("--model", req.modelId.trim());
      }
      const piThinking = mapThinkingToPi(req.thinkingLevel);
      if (piThinking) {
        args.push("--thinking", piThinking);
      }
      if (req.forkFromSid) {
        args.push("--fork", req.forkFromSid);
      } else if (req.externalSid) {
        args.push("--session", req.externalSid);
      }
      if (permissionMode === "readOnly") {
        // Native read-only built-in tool allowlist (keeps MCP tools callable, blocks bash/powershell/edit/write).
        args.push("--tools", "read,grep,find,ls");
      }

      const env: Record<string, string> = {
        ...req.env,
        ANNA_PERMISSION_MODE: permissionMode,
      };
      const { cmd } = resolveWindowsCliExecutable(req.executablePath, args);
      req.onEvent({
        type: "log",
        log: makeLog(
          "acp",
          `spawn pi --mode json (${permissionMode}${req.forkFromSid ? ", fork" : req.externalSid ? ", session" : ", new"})`,
        ),
      });

      const proc = Bun.spawn(cmd, {
        cwd: req.cwd,
        env,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });

      const turnGuardKey = `${req.processGuardKey}:pi-turn:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      req.processRegistry.attach(req.processGuardKey, proc.pid);
      req.processRegistry.attach(turnGuardKey, proc.pid);

      let aborted = false;
      let stdoutReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      let resolveTerminal!: () => void;
      const terminalSignal = new Promise<void>((r) => {
        resolveTerminal = r;
      });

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

      try {
        void Promise.resolve(proc.stdin.write(composed.text)).catch(() => {});
        void Promise.resolve(proc.stdin.end()).catch(() => {});
      } catch {
        // child exited before reading stdin; exitCode & stderr will surface below
      }

      let streamedText = "";
      let fallbackFinalText = "";
      let sessionId: string | null = req.externalSid ?? null;
      let eventError = "";
      let abortedByEvent = false;
      let reportedCostUsd = 0;
      const stepUsages: AgentTokenUsageDTO[] = [];
      let latestTurnUsage: AgentTokenUsageDTO | null = null;
      let lastThoughtActivityAt = 0;

      const handleLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        this.jsonl.appendRaw(req.rawLogPath, trimmed);

        const ev = parsePiJsonLine(trimmed);
        if (!ev) return;

        if (ev.sessionId && ev.sessionId !== sessionId) {
          sessionId = ev.sessionId;
          req.onEvent({ type: "session_id", sessionId: ev.sessionId });
        }
        if (ev.textDelta) {
          streamedText += ev.textDelta;
          req.onEvent({ type: "delta", text: ev.textDelta });
        }
        if (ev.isThought) {
          const now = Date.now();
          if (now - lastThoughtActivityAt >= 1_000) {
            lastThoughtActivityAt = now;
            req.onEvent({ type: "activity", source: "thought" });
          }
        }
        if (ev.finalAssistantText) {
          fallbackFinalText = ev.finalAssistantText;
        }
        if (ev.usage) {
          latestTurnUsage = ev.usage;
        }
        if (ev.reportedCostUsd && ev.reportedCostUsd > 0) {
          reportedCostUsd = Math.max(reportedCostUsd, ev.reportedCostUsd);
        }
        if (ev.toolStart) {
          const isAnna =
            ev.toolStart.name.startsWith("mcp__anna") || ev.toolStart.name.startsWith("anna_");
          req.onEvent({
            type: "log",
            log: makeLog(isAnna ? "mcp" : "tool", `call ${ev.toolStart.name}`),
          });
          const step: AgentTraceStep = {
            id: ev.toolStart.id,
            ts: Date.now(),
            kind: "tool",
            title: ev.toolStart.name,
            toolName: ev.toolStart.name,
            ...(ev.toolStart.args ? { args: ev.toolStart.args } : {}),
            status: "running",
          };
          req.onEvent({ type: "trace", item: step });
          req.onEvent({ type: "activity", source: "tool" });
        }
        if (ev.toolEnd) {
          const step: AgentTraceStep = {
            id: ev.toolEnd.id || `pi-tool-end-${Date.now()}`,
            ts: Date.now(),
            kind: "tool",
            title: ev.toolEnd.name,
            toolName: ev.toolEnd.name,
            status: ev.toolEnd.isError ? "error" : "ok",
            ...(ev.toolEnd.result ? { result: ev.toolEnd.result.slice(0, 4000) } : {}),
            ...(ev.toolEnd.durationMs !== undefined ? { durationMs: ev.toolEnd.durationMs } : {}),
          };
          req.onEvent({ type: "trace", item: step });
          req.onEvent({ type: "activity", source: "tool" });
        }
        if (ev.error) {
          eventError = ev.error;
          req.onEvent({ type: "log", log: makeLog("err", ev.error.slice(0, 300)) });
        }
        if (ev.abortedByEvent) {
          abortedByEvent = true;
        }
        if (ev.isSettled) {
          if (latestTurnUsage) {
            stepUsages.push(latestTurnUsage);
            latestTurnUsage = null;
          }
          resolveTerminal();
        }
      };

      const decoder = new TextDecoder();
      let buf = "";
      const readStdout = async () => {
        stdoutReader = proc.stdout.getReader();
        try {
          while (true) {
            const { done, value } = await stdoutReader.read();
            if (done) break;
            if (!value) continue;
            buf += decoder.decode(value, { stream: true });
            let nl = buf.indexOf("\n");
            while (nl >= 0) {
              const rawLine = buf.slice(0, nl);
              buf = buf.slice(nl + 1);
              handleLine(rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine);
              nl = buf.indexOf("\n");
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
          handleLine(buf);
        }
      };

      let lastStderrHeartbeatAt = 0;
      const { stderrText, exitCode: rawExitCode } = await awaitProcessExitAndDrain({
        exited: proc.exited,
        stdoutDone: readStdout(),
        stderrStream: proc.stderr,
        terminalSignal,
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
      });

      req.signal?.removeEventListener("abort", onAbort);
      req.processRegistry.untrack(req.processGuardKey, proc.pid);
      if (aborted) {
        await req.processRegistry.kill(turnGuardKey).catch(() => {});
      } else {
        req.processRegistry.untrack(turnGuardKey, proc.pid);
      }

      if (latestTurnUsage) {
        stepUsages.push(latestTurnUsage);
      }
      const totalUsage = stepUsages.length > 0 ? sumUsage(stepUsages) : null;
      const effectiveAborted = aborted || abortedByEvent;
      // Per Pi `docs/cli-integration.md`: JSON mode may exit 0 even when the assistant response ended with stopReason="error".
      const effectiveExitCode = effectiveAborted
        ? 0
        : rawExitCode !== 0
          ? rawExitCode
          : eventError
            ? 1
            : 0;

      if (effectiveExitCode !== 0 && !effectiveAborted && !eventError && stderrText.trim()) {
        req.onEvent({ type: "log", log: makeLog("err", stderrText.trim().slice(0, 300)) });
      }
      if (!effectiveAborted && effectiveExitCode === 0) {
        composed.commit(sessionId);
        req.onEvent({ type: "log", log: makeLog("ok", "pi turn completed") });
      }

      const effectiveCostUsd = resolveTurnCostUsd({
        cli: "pi",
        modelId: req.modelId,
        usage: totalUsage,
        reportedCostUsd,
        pricingTable: req.cliPricing,
      });
      if (effectiveCostUsd > 0) {
        req.onEvent({ type: "cost", costUsd: effectiveCostUsd });
      }

      const finalText =
        streamedText.trim() ||
        fallbackFinalText.trim() ||
        (effectiveExitCode !== 0 && !effectiveAborted ? eventError || stderrText.trim() : "");
      const streamError =
        !effectiveAborted && effectiveExitCode !== 0
          ? eventError || stderrText.trim() || `pi exited with code ${effectiveExitCode}`
          : "";

      return {
        text: finalText,
        externalSid: sessionId,
        costUsd: effectiveCostUsd,
        exitCode: effectiveExitCode,
        aborted: effectiveAborted,
        stopReason: effectiveAborted
          ? "cancelled"
          : effectiveExitCode === 0
            ? "end_turn"
            : "process_exit",
        startedNewSession: newSession,
        usedPreamble: composed.includedPreamble,
        usage: totalUsage,
        ...(streamError ? { streamError } : {}),
      };
    } finally {
      isolatedMcp?.cleanup();
    }
  }
}
