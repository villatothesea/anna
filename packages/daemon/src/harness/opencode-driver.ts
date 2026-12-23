/**
 * OpenCode 1.19 CLI driver supporting both `opencode run --format json` (with --session / --fork)
 * and `opencode acp`.
 */
import type { AgentTurnDriver, AgentTurnRequest, AgentTurnResult } from "./driver.interface.ts";
import { makeLog } from "./driver.interface.ts";
import { resolveWindowsCliExecutable } from "../cli-supply/registry.ts";
import { prepareMcpConfigForCli } from "../mcp/config-injector.ts";
import { JsonlStore } from "./jsonl-store.ts";
import { AnnaRpcError, JSON_RPC_ERRORS, type AgentTokenUsageDTO } from "@anna/shared";
import { composeTurnInput } from "./turn-input.ts";
import { opencodeUsage, resolveTurnCostUsd, sumUsage } from "./usage.ts";
import { awaitProcessExitAndDrain } from "./process-exit-drain.ts";

export function buildOpenCodeRunArgs(req: Pick<AgentTurnRequest, "cwd" | "forkFromSid" | "externalSid" | "workMode">): string[] {
  const args: string[] = ["run", "--format", "json", "--dir", req.cwd];
  const mode = (req.workMode ?? "").trim().toLowerCase();
  if (mode === "build" || mode === "plan") {
    args.push("--agent", mode);
  }
  if (req.forkFromSid) {
    args.push("--session", req.forkFromSid, "--fork");
  } else if (req.externalSid) {
    args.push("--session", req.externalSid);
  }
  return args;
}

export class OpenCodeCliDriver implements AgentTurnDriver {
  public readonly id = "opencode" as const;
  private readonly jsonl = new JsonlStore();

  public async runTurn(req: AgentTurnRequest): Promise<AgentTurnResult> {
    // R2-P0-06: OpenCode CLI has no enforced read-only sandbox flag — fail closed when readOnly is required!
    if (req.permissionMode === "readOnly") {
      throw new AnnaRpcError(
        "FORBIDDEN",
        "opencode driver does not support enforced readOnly sandbox for allowWriteFiles=false Bot profiles; use antigravity, claude, or codex instead",
        JSON_RPC_ERRORS.FORBIDDEN,
      );
    }
    const mcpCfg =
      req.mcpUrl && req.mcpSessionToken
        ? prepareMcpConfigForCli({
            cli: "opencode",
            httpUrl: new URL(req.mcpUrl).origin,
            sessionToken: req.mcpSessionToken,
            paths: req.paths,
            extraMcpServers: req.extraMcpServers,
          })
        : null;

    try {
      // Cache-safe: system prompt / handoff only on a NEW session; state_update only when changed.
      const composed = composeTurnInput(req, {
        newSession: !req.externalSid || Boolean(req.forkFromSid),
        resumeSessionId: req.forkFromSid ? null : (req.externalSid ?? null),
        inlineSystemPrompt: true,
        allowPreamble: !req.forkFromSid,
      });
      const promptText = composed.text;

      const args = buildOpenCodeRunArgs(req);

      const env: Record<string, string> = {
        ...req.env,
        ...(mcpCfg?.configFilePath ? { OPENCODE_CONFIG: mcpCfg.configFilePath } : {}),
      };

      const { cmd } = resolveWindowsCliExecutable(req.executablePath, args);
      req.onEvent({
        type: "log",
        log: makeLog("acp", `spawn opencode (${req.externalSid ? "session" : "run"})`),
      });

      const proc = Bun.spawn(cmd, {
        cwd: req.cwd,
        env,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });

      const turnGuardKey = `${req.processGuardKey}:opencode-turn:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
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

      try {
        void Promise.resolve(proc.stdin.write(promptText)).catch(() => {});
        void Promise.resolve(proc.stdin.end()).catch(() => {});
      } catch {
        // child exited before reading stdin; exitCode & stderr will surface below
      }

      let fullText = "";
      let sessionId: string | null = req.externalSid ?? null;
      let costUsd = 0;
      const stepUsages: AgentTokenUsageDTO[] = [];

      const decoder = new TextDecoder();
      let buf = "";
      const parseCallbacks = {
        onSession: (sid: string) => {
          sessionId = sid;
        },
        onDelta: (txt: string) => {
          fullText += txt;
          req.onEvent({ type: "delta", text: txt });
        },
        onCost: (c: number) => {
          costUsd += c;
        },
        onUsage: (u: AgentTokenUsageDTO | null) => {
          if (u) stepUsages.push(u);
        },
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
              this.parseOpenCodeLine(line, req, parseCallbacks);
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
          this.parseOpenCodeLine(buf, req, parseCallbacks);
        }
      };

      let lastStderrHeartbeatAt = 0;
      const { stderrText, exitCode } = await awaitProcessExitAndDrain({
        exited: proc.exited,
        stdoutDone: readStdout(),
        stderrStream: proc.stderr,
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

      if (exitCode !== 0 && stderrText.trim() && !aborted) {
        req.onEvent({ type: "log", log: makeLog("err", stderrText.trim().slice(0, 300)) });
      }
      if (!aborted && exitCode === 0) composed.commit(sessionId);
      const totalUsage = stepUsages.length > 0 ? sumUsage(stepUsages) : null;
      const effectiveCostUsd = resolveTurnCostUsd({
        cli: "opencode",
        modelId: req.modelId,
        usage: totalUsage,
        reportedCostUsd: costUsd,
        pricingTable: req.cliPricing,
      });
      return {
        text: fullText || stderrText.trim(),
        externalSid: sessionId,
        costUsd: effectiveCostUsd,
        exitCode,
        aborted,
        stopReason: aborted ? "cancelled" : exitCode === 0 ? "end_turn" : "process_exit",
        startedNewSession: !req.externalSid || Boolean(req.forkFromSid),
        usedPreamble: composed.includedPreamble,
        usage: totalUsage,
        ...(exitCode !== 0 && !aborted && stderrText.trim() ? { streamError: stderrText.trim() } : {}),
      };
    } finally {
      mcpCfg?.cleanup();
    }
  }

  public parseOpenCodeLine(
    line: string,
    req: Pick<AgentTurnRequest, "rawLogPath" | "onEvent">,
    cb: {
      onSession: (sid: string) => void;
      onDelta: (txt: string) => void;
      onCost: (c: number) => void;
      onUsage?: (u: AgentTokenUsageDTO | null) => void;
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

    const sid = (obj.sessionID ?? obj.session_id) as string | undefined;
    if (typeof sid === "string" && sid) {
      cb.onSession(sid);
      req.onEvent({ type: "session_id", sessionId: sid });
    }

    if (obj.type === "text" && obj.part && typeof obj.part === "object") {
      const part = obj.part as Record<string, unknown>;
      if (typeof part.text === "string" && part.text) {
        cb.onDelta(part.text);
      }
      return;
    }

    if (obj.type === "tool_use" && obj.part && typeof obj.part === "object") {
      const part = obj.part as Record<string, unknown>;
      const toolName = String(part.tool ?? "tool");
      req.onEvent({
        type: "log",
        log: makeLog(toolName.startsWith("anna_") ? "mcp" : "tool", `call ${toolName}`),
      });
      return;
    }

    if (obj.type === "step_finish" && obj.part && typeof obj.part === "object") {
      const part = obj.part as Record<string, unknown>;
      cb.onUsage?.(opencodeUsage(part.tokens, part.contextWindow ?? part.context_window));
      if (typeof part.cost === "number" && part.cost > 0) {
        cb.onCost(part.cost);
        req.onEvent({ type: "cost", costUsd: part.cost });
      }
      req.onEvent({ type: "log", log: makeLog("ok", "opencode step finished") });
    }
  }
}
