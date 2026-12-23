/**
 * Official `@agentclientprotocol/sdk` ACP v1 stdio driver (zero hand-rolled JSON-RPC framing).
 *
 * Verified against real `agy acp` (Antigravity ACP Server 1.5.x):
 * - `initialize` → `agentCapabilities.loadSession`, `mcpCapabilities.http`
 * - per-session MCP via `session/new|load { mcpServers: [{ type: "http", url, headers }] }`
 *   (ANNA gateway token travels in `Authorization: Bearer`, never in the URL, never in global config)
 * - `session/load` replays history as `session/update` notifications and RESETS model / thinking to
 *   defaults → replay is suppressed and config is re-applied after every new/load
 * - unknown session → JSON-RPC error `-32002 Session not found` → transparent fallback to `session/new`
 * - model / thinking via stable `session/set_config_option` (`category: "model" | "thought_level"`)
 * - warm pool (`acp-session-pool.ts`): persistent conversations (`sessionScopeKey`) keep the process,
 *   connection and sessionId alive; the next turn only sends `session/prompt`
 * - cache-safe input (`turn-input.ts`): system prompt inlined only on the first prompt of a NEW session
 */
import { PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import { ANNA_DAEMON_VERSION, type AgentTokenUsageDTO } from "@anna/shared";
import type {
  AgentTurnRequest,
  AgentTurnResult,
  ExtraMcpServerConfig,
  WarmSessionReloadResult,
} from "./driver.interface.ts";
import { makeLog } from "./driver.interface.ts";
import { AcpTraceExtractor, isTerminalToolStatus } from "./trace-extract.ts";
import { ANNA_MCP_SERVER_NAME, RESERVED_ANNA_MCP_SERVER_NAMES } from "../mcp/server-names.ts";
import { AcpAgentProcess, AcpSessionPool, type AcpTurnSink, type PermissionOutcome } from "./acp-session-pool.ts";
import { composeTurnInput, shortHash } from "./turn-input.ts";
import { extractCommandPreviewFromToolCall } from "../orchestrator/risk-preview.ts";
import {
  evaluateAcpReadOnlyPermission,
  type AcpReadOnlyToolCallLike,
} from "./readonly-guard.ts";
import { acpUsage, resolveTurnCostUsd, sumUsage } from "./usage.ts";
import {
  findConfigOption,
  resolveModeOption,
  resolveModelOption,
  resolveThinkingOption,
  type AcpConfigOptionLike,
  type AcpSessionModesLike,
} from "./acp-config.ts";

const CANCEL_GRACE_MS = 1_000;
const DEFAULT_DEFERRED_STEER_TIMEOUT_MS = 1_500;
const DEFAULT_CANCEL_SETTLE_TIMEOUT_MS = 2_500;
const DEFAULT_HANDOFF_GRACE_MS = 10_000;
export const DEFAULT_POST_REPLY_IDLE_TIMEOUT_MS = 30_000;
const DEFAULT_ACP_MAX_RECONNECT_ATTEMPTS = 2;
const DEFAULT_ACP_RECONNECT_BACKOFF_MS: readonly number[] = [300, 1200];

function readPositiveMsEnv(names: readonly string[], fallback: number): number {
  for (const name of names) {
    const raw = process.env[name];
    if (raw === undefined || raw === "") continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return Math.floor(n);
  }
  return fallback;
}

function readNonNegMsEnv(names: readonly string[], fallback: number): number {
  for (const name of names) {
    const raw = process.env[name];
    if (raw === undefined || raw === "") continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return Math.floor(n);
  }
  return fallback;
}

const NON_RECOVERABLE_ACP_ERR_RE =
  /\b(?:unauthorized|forbidden|invalid[_ ]api[_ ]key|authentication\s+failed|quota\s+exceeded|rate\s+limit|permission\s+denied|ENOENT|INVALID_ARGUMENT|invalid_request_error)\b|\bcode\s*[:=]?\s*400\b|\b400\s+bad\s+request\b|\(-32601\)|\(-32602\)|\(-32800\)/i;

const STALE_SESSION_ACP_ERR_RE =
  /\(-32002\)|session\s+(?:not\s+found|expired|closed|invalid)|conversation\s+"?[^"\s]*"?\s*not\s+found/i;

const RECOVERABLE_ACP_DISCONNECT_RE =
  /acp connection closed|connection\s+(?:closed|dropped|reset|terminated|refused)|(?:transport|stream)\s+(?:closed|ended|disconnected)|broken\s+pipe|\bEPIPE\b|\bECONNRESET\b|\bECONNABORTED\b|\bETIMEDOUT\b|\bENOTFOUND\b|\bEAI_AGAIN\b|socket\s+hang\s+up|unexpected\s+eof|\beof\b|fetch\s+failed|network\s+(?:error|issue)|upstream\s+connect\s+error|\bUNAVAILABLE\b|\bDEADLINE_EXCEEDED\b|\b(?:502|503|504)\b/i;

export interface AcpDisconnectClassification {
  recoverable: boolean;
  staleSession: boolean;
  reason: string;
  /** True when the failure was the ANNA MCP server not being attached / reachable inside the session. */
  mcpBroken?: boolean;
}

/**
 * Classifies an ACP turn failure to determine whether spawning a fresh ACP process and
 * reloading/recreating the session in-place can transparently heal the turn.
 */
export function classifyAcpDisconnectError(
  err: unknown,
  agentAlive: boolean,
): AcpDisconnectClassification {
  const reason = errMsg(err).trim() || (!agentAlive ? "ACP process exited unexpectedly" : "ACP error");
  const code =
    err && typeof err === "object" && typeof (err as { code?: unknown }).code === "number"
      ? (err as { code: number }).code
      : null;

  if (code === -32601 || code === -32602 || code === -32800) {
    return { recoverable: false, staleSession: false, reason };
  }
  if (NON_RECOVERABLE_ACP_ERR_RE.test(reason)) {
    return { recoverable: false, staleSession: false, reason };
  }
  if (code === -32002 || STALE_SESSION_ACP_ERR_RE.test(reason)) {
    return { recoverable: true, staleSession: true, reason };
  }
  if (!agentAlive || RECOVERABLE_ACP_DISCONNECT_RE.test(reason)) {
    return { recoverable: true, staleSession: false, reason };
  }
  return { recoverable: false, staleSession: false, reason };
}

/**
 * MCP-attach failures heal first via `session/load` on a fresh process (keeps the conversation);
 * if the ANNA MCP server is still missing after that reload, the persisted session itself is the
 * problem → drop the sid so the next attempt starts a clean `session/new`.
 * `priorMcpFailures` = MCP failures already seen in this turn before this one.
 */
export function shouldDropSidForSelfHeal(d: AcpDisconnectClassification, priorMcpFailures: number): boolean {
  return d.staleSession || (Boolean(d.mcpBroken) && priorMcpFailures > 0);
}

async function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;
  if (ms <= 0) return true;
  return await new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface McpServerHttpParam {
  type: "http";
  name: string;
  url: string;
  headers: Array<{ name: string; value: string }>;
}

export interface McpServerSseParam {
  type: "sse";
  name: string;
  url: string;
  headers: Array<{ name: string; value: string }>;
}

export interface McpServerStdioParam {
  name: string;
  command: string;
  args: string[];
  env: Array<{ name: string; value: string }>;
}

export type AcpMcpServerParam = McpServerHttpParam | McpServerSseParam | McpServerStdioParam;

/** Builds the per-session ANNA MCP server entry (token in a Bearer header, stripped from the URL). */
export function buildAnnaAcpMcpServers(
  mcpUrl: string | undefined,
  sessionToken: string | undefined,
  serverName: string = ANNA_MCP_SERVER_NAME,
): McpServerHttpParam[] {
  if (!mcpUrl || !sessionToken) return [];
  const url = new URL(mcpUrl);
  url.searchParams.delete("st");
  return [
    {
      type: "http",
      name: serverName,
      url: url.toString(),
      headers: [{ name: "Authorization", value: `Bearer ${sessionToken}` }],
    },
  ];
}

/**
 * Builds the full ACP `mcpServers` list combining ANNA HTTP MCP (when supported by agent)
 * and any extra per-session MCP servers (such as FastSH scoped to the Worker worktree
 * and bound external MCP servers). Built-in `anna` / `anna_worker` are always protected from override.
 */
export function buildAcpMcpServers(
  mcpUrl: string | undefined,
  sessionToken: string | undefined,
  extraMcpServers: ExtraMcpServerConfig[] | undefined,
  supportsHttp = true,
  annaServerName: string = ANNA_MCP_SERVER_NAME,
): AcpMcpServerParam[] {
  const servers: AcpMcpServerParam[] = supportsHttp
    ? buildAnnaAcpMcpServers(mcpUrl, sessionToken, annaServerName)
    : [];
  const seen = new Set<string>(RESERVED_ANNA_MCP_SERVER_NAMES);
  for (const srv of extraMcpServers ?? []) {
    const key = srv.name.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (srv.transport === "http" || srv.transport === "sse") {
      if (!supportsHttp) continue;
      servers.push({
        type: srv.transport,
        name: srv.name,
        url: srv.url,
        headers: Object.entries(srv.headers ?? {}).map(([name, value]) => ({ name, value })),
      });
    } else if ("command" in srv) {
      servers.push({
        name: srv.name,
        command: srv.command,
        args: [...srv.args],
        env: Object.entries(srv.env ?? {}).map(([name, value]) => ({ name, value })),
      });
    }
  }
  return servers;
}

/**
 * True only for real ANNA MCP tool calls (scoped by the per-session token) and agy reading its own
 * generated ANNA tool-schema files. Deliberately anchored: a shell command that merely *mentions*
 * `anna_…` must still go through the normal permission policy.
 */
export function isAnnaToolTitle(title: string): boolean {
  const t = title.trim();
  return (
    /^MCP Tool (anna_[a-z_]+|canvas_[a-z_]+|mcp__anna(?:_worker)?__[a-z_]+)$/i.test(t) ||
    /^(anna_[a-z_]+|canvas_[a-z_]+|mcp__anna(?:_worker)?__[a-z_]+)$/i.test(t) ||
    /^File \S*[\\/]antigravity-cli[\\/]mcp[\\/]anna(?:_worker)?[\\/](anna|canvas)_[a-z_]+\.json$/i.test(t)
  );
}

/**
 * agy routes every MCP call through its generic `call_mcp_tool`; when the ANNA server was never
 * (re)attached to the loaded session it fails with `unknown tool: "call_mcp_tool"` (any case,
 * optional colon / quotes). That is a crippled session, not a model mistake → evict + reload.
 */
const AGY_CALL_MCP_TOOL_UNKNOWN_RE = /unknown\s+tool:?\s*\\?['"`]?call_mcp_tool\b/i;

const ANNA_MCP_TRANSPORT_ERR_RE =
  /\b(?:EPIPE|ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT)\b|broken\s+pipe|fetch\s+failed|socket\s+hang\s+up|invalid\s+or\s+expired\s+mcp\s+session\s+token|missing\s+mcp\s+session\s+token|\b401\b.*unauthorized|mcp\s+server\s+['"]?anna(?:_worker)?['"]?\s+(?:not\s+connected|disconnected|unavailable|failed)|transport\s+(?:closed|disconnected)|unknown\s+(?:mcp\s+)?tool:?\s*['"]?(?:mcp__anna(?:_worker)?__|anna_)|unknown\s+tool:?\s*\\?['"`]?call_mcp_tool\b/i;

function collectToolUpdateText(title: string, update: Record<string, unknown>): string {
  const haystacks: string[] = [title];
  for (const key of ["rawOutput", "content", "_meta", "error", "message"]) {
    const val = update[key];
    if (typeof val === "string" && val) {
      haystacks.push(val);
    } else if (val && typeof val === "object") {
      try {
        haystacks.push(JSON.stringify(val));
      } catch {
        // ignore
      }
    }
  }
  return haystacks.join(" | ");
}

export function isBrokenAnnaMcpToolUpdate(
  title: string,
  update: Record<string, unknown>,
): string | null {
  const t = title.trim();
  const isCallMcpTool = /^(?:MCP Tool )?call_mcp_tool$/i.test(t);
  if (!isAnnaToolTitle(t) && !isCallMcpTool) {
    // agy may label the failing call with an arbitrary title; only the explicit `call_mcp_tool`
    // "unknown tool" signature is trusted regardless of title.
    const combined = collectToolUpdateText(title, update);
    return AGY_CALL_MCP_TOOL_UNKNOWN_RE.test(combined) ? combined.slice(0, 240) : null;
  }
  const combined = collectToolUpdateText(title, update);
  return ANNA_MCP_TRANSPORT_ERR_RE.test(combined) ? combined.slice(0, 240) : null;
}

export interface AcpStdioDriverOptions {
  /** Warm-pool idle timeout (default 15 min; env `ANNA_ACP_POOL_IDLE_MS`). */
  idleMs?: number;
  /** Automatic in-turn reconnect attempts when ACP disconnects unexpectedly (default 2; 0 disables). */
  maxReconnectAttempts?: number;
  /** Backoff delays (ms) before each reconnect attempt (default `[300, 1200]`). */
  reconnectBackoffMs?: readonly number[];
  /** Hard timeout (ms) for waiting on an in-flight tool boundary during soft steer (default 1500; env `ANNA_ACP_DEFERRED_STEER_TIMEOUT_MS` / `ANNA_SOFT_STEER_TIMEOUT_MS`). */
  deferredSteerTimeoutMs?: number;
  /** Hard timeout (ms) after `session/cancel` before rejecting hung `session/prompt` as AbortedTurn and evicting (default 2500; env `ANNA_ACP_CANCEL_SETTLE_TIMEOUT_MS`). */
  cancelSettleTimeoutMs?: number;
  /** Grace window (ms) after `session/cancel` before `agent.hardKill()` (default 1000). */
  cancelGraceMs?: number;
  /** Gentle-close grace window (ms) after `usage_update` when `hasTurnSubmittedHandoff()` is true and no ANNA MCP tool is active (default 10000; env `ANNA_ACP_HANDOFF_GRACE_MS`). */
  handoffGraceMs?: number;
  /**
   * Post-reply silence watchdog (ms) for turns where the assistant has already emitted non-empty
   * final reply text AFTER all foreground tool calls finished (`inProgressToolCalls.size === 0`),
   * yet the CLI hangs without settling `session/prompt` (e.g. an orphan background `run_command`
   * child keeping `agy` alive). Reclaims the CLI process tree and settles cleanly as `end_turn` so
   * queued messages unlock immediately. Default 30_000ms; `0` disables; env
   * `ANNA_ACP_POST_REPLY_IDLE_MS` / `ANNA_AGY_POST_REPLY_IDLE_MS`.
   */
  postReplyIdleTimeoutMs?: number;
}

/** Everything that, when changed, makes a warm process unusable for the next turn. */
function acpConfigKey(req: AgentTurnRequest, acpArgs: string[], permissionMode: string): string {
  let mcpOrigin = "";
  try {
    mcpOrigin = req.mcpUrl ? new URL(req.mcpUrl).origin : "";
  } catch {
    mcpOrigin = String(req.mcpUrl);
  }
  const envKeys = Object.keys(req.env).sort();
  const envHash = shortHash(JSON.stringify(envKeys.map((k) => [k, req.env[k]])));
  const extraMcpHash = shortHash(JSON.stringify(req.extraMcpServers ?? []));
  return JSON.stringify([
    req.executablePath,
    acpArgs,
    req.cwd,
    permissionMode,
    req.modelId ?? "",
    req.thinkingLevel ?? "",
    req.workMode ?? "",
    mcpOrigin,
    envHash,
    req.fastshConfigHash ?? "",
    extraMcpHash,
    req.annaMcpServerName ?? ANNA_MCP_SERVER_NAME,
  ]);
}

/**
 * Applies MiniMax Code's Work Mode framing for `mcode acp` sessions (since `mcode acp` exposes
 * `"default"` & `"plan"` via `session/set_mode`, while Coding vs Work prompt mode is distinguished
 * in MiniMax Code's workflow guidance).
 */
export function applyMinimaxWorkModePrompt(
  cli: AgentTurnRequest["cli"],
  workMode: string | null | undefined,
  permissionMode: string | undefined,
  promptText: string,
): string {
  if (cli !== "minimax") return promptText;
  if (permissionMode === "readOnly") return promptText;
  if ((workMode ?? "").trim().toLowerCase() !== "work") return promptText;
  return `<work_mode name="work">\nMiniMax Work Mode active: prioritize knowledge work, research synthesis, structured documents, and clear deliverables; avoid unnecessary code edits unless explicitly requested.\n</work_mode>\n\n${promptText}`;
}

export class AcpStdioDriver {
  public readonly pool: AcpSessionPool;
  private readonly maxReconnectAttempts: number;
  private readonly reconnectBackoffMs: readonly number[];
  private readonly deferredSteerTimeoutMs: number;
  private readonly cancelSettleTimeoutMs: number;
  private readonly cancelGraceMs: number;
  private readonly handoffGraceMs: number;
  private readonly postReplyIdleTimeoutMsOverride: number | null;
  private readonly postReplyIdleTimeoutMs: number;

  constructor(opts?: AcpStdioDriverOptions) {
    this.pool = new AcpSessionPool({ idleMs: opts?.idleMs });
    const envRetries = Number(process.env.ANNA_ACP_MAX_RECONNECT_ATTEMPTS);
    const configured =
      opts?.maxReconnectAttempts ??
      (Number.isFinite(envRetries) && envRetries >= 0 ? Math.floor(envRetries) : DEFAULT_ACP_MAX_RECONNECT_ATTEMPTS);
    this.maxReconnectAttempts = Math.max(0, Math.min(5, configured));
    this.reconnectBackoffMs =
      opts?.reconnectBackoffMs && opts.reconnectBackoffMs.length > 0
        ? opts.reconnectBackoffMs
        : DEFAULT_ACP_RECONNECT_BACKOFF_MS;
    this.deferredSteerTimeoutMs =
      opts?.deferredSteerTimeoutMs !== undefined && opts.deferredSteerTimeoutMs > 0
        ? Math.floor(opts.deferredSteerTimeoutMs)
        : readPositiveMsEnv(
            ["ANNA_ACP_DEFERRED_STEER_TIMEOUT_MS", "ANNA_SOFT_STEER_TIMEOUT_MS"],
            DEFAULT_DEFERRED_STEER_TIMEOUT_MS,
          );
    this.cancelSettleTimeoutMs =
      opts?.cancelSettleTimeoutMs !== undefined && opts.cancelSettleTimeoutMs > 0
        ? Math.floor(opts.cancelSettleTimeoutMs)
        : readPositiveMsEnv(["ANNA_ACP_CANCEL_SETTLE_TIMEOUT_MS"], DEFAULT_CANCEL_SETTLE_TIMEOUT_MS);
    this.cancelGraceMs =
      opts?.cancelGraceMs !== undefined && opts.cancelGraceMs > 0
        ? Math.floor(opts.cancelGraceMs)
        : CANCEL_GRACE_MS;
    this.handoffGraceMs =
      opts?.handoffGraceMs !== undefined && opts.handoffGraceMs > 0
        ? Math.floor(opts.handoffGraceMs)
        : readPositiveMsEnv(["ANNA_ACP_HANDOFF_GRACE_MS"], DEFAULT_HANDOFF_GRACE_MS);
    this.postReplyIdleTimeoutMsOverride =
      opts?.postReplyIdleTimeoutMs !== undefined &&
      Number.isFinite(opts.postReplyIdleTimeoutMs) &&
      opts.postReplyIdleTimeoutMs >= 0
        ? Math.floor(opts.postReplyIdleTimeoutMs)
        : null;
    this.postReplyIdleTimeoutMs =
      this.postReplyIdleTimeoutMsOverride ??
      readNonNegMsEnv(
        ["ANNA_ACP_POST_REPLY_IDLE_MS", "ANNA_AGY_POST_REPLY_IDLE_MS"],
        DEFAULT_POST_REPLY_IDLE_TIMEOUT_MS,
      );
  }

  private resolvePostReplyIdleTimeoutMs(req: AgentTurnRequest): number {
    if (this.postReplyIdleTimeoutMsOverride !== null) {
      return this.postReplyIdleTimeoutMsOverride;
    }
    const raw =
      req.env.ANNA_ACP_POST_REPLY_IDLE_MS ??
      req.env.ANNA_AGY_POST_REPLY_IDLE_MS ??
      process.env.ANNA_ACP_POST_REPLY_IDLE_MS ??
      process.env.ANNA_AGY_POST_REPLY_IDLE_MS;
    if (raw !== undefined && raw !== "") {
      const n = Number(raw);
      if (Number.isFinite(n) && n >= 0) return Math.floor(n);
    }
    return this.postReplyIdleTimeoutMs;
  }

  /** Evicts any warm pooled agent for the given scopeKey (e.g., on 80k rolling context distillation). */
  public async evictWarmSession(scopeKey: string): Promise<void> {
    await this.pool.evictScope(scopeKey);
  }

  /** Gracefully reloads idle warm sessions whose FastSH config hash is stale, without interrupting running turns. */
  public async reloadStaleWarmSessions(
    targetFastshHash: string,
    isScopeRunning: (scopeKey: string) => boolean,
    scopePrefix?: string,
  ): Promise<WarmSessionReloadResult> {
    return await this.pool.reloadStaleSessions(targetFastshHash, isScopeRunning, scopePrefix);
  }

  /** Gracefully reloads idle warm sessions when the Skills catalog index changes, never interrupting running turns. */
  public async reconcileSkillsCatalogHash(
    targetSkillsCatalogHash: string,
    isScopeRunning: (scopeKey: string) => boolean,
    opts?: { forceReloadIdle?: boolean },
  ): Promise<WarmSessionReloadResult> {
    return await this.pool.reconcileSkillsCatalogHash(targetSkillsCatalogHash, isScopeRunning, opts);
  }

  /** Daemon stop: closes every warm agent (zero leftover processes). */
  public async shutdown(): Promise<void> {
    await this.pool.closeAll();
  }

  public async runAcpTurn(req: AgentTurnRequest, acpArgs: string[]): Promise<AgentTurnResult> {
    const permissionMode = req.permissionMode ?? "bypass";
    // Pool only persistent conversations whose MCP auth can outlive the turn (see `mcpSessionLease`).
    const poolable =
      Boolean(req.sessionScopeKey) &&
      !req.forkFromSid &&
      !this.pool.isClosed &&
      (!req.mcpUrl || !req.mcpSessionToken || typeof req.mcpSessionLease === "function");
    if (!poolable) {
      return await this.runCold(req, acpArgs, permissionMode);
    }

    const scopeKey = req.sessionScopeKey!;
    const key = AcpSessionPool.keyOf(scopeKey, req.cli, req.cwd);
    const configKey = acpConfigKey(req, acpArgs, permissionMode);
    const res = await this.pool.withLock(key, req.signal, async () => {
      // Another CLI / cwd for this conversation → kill the old warm process first.
      await this.pool.evictScope(scopeKey, key);
      let entry = this.pool.get(key);
      if (entry && (entry.configKey !== configKey || entry.pendingMcpReload || entry.pendingSkillsReload)) {
        req.onEvent({ type: "log", log: makeLog("acp", "model/thinking/permission/mcp/skills config changed → evict warm session") });
        await this.pool.evict(entry, "config changed");
        entry = null;
      }
      if (
        entry &&
        ((entry.agent.lease?.isAlive && !entry.agent.lease.isAlive()) ||
          (req.requireMcpHandshake &&
            entry.turns > 0 &&
            entry.agent.lease?.hasConnected &&
            !entry.agent.lease.hasConnected()))
      ) {
        req.onEvent({
          type: "log",
          log: makeLog("warn", "warm ACP session lost ANNA MCP lease/handshake → evicting crippled session"),
        });
        await this.pool.evict(entry, "mcp lease dead or unattached");
        entry = null;
      }
      if (entry && (req.externalSid ?? null) !== entry.agent.sessionId) {
        req.onEvent({ type: "log", log: makeLog("acp", "persisted session id changed → evict warm session") });
        await this.pool.evict(entry, "sid mismatch");
        entry = null;
      }
      if (this.pool.isClosed) return await this.runCold(req, acpArgs, permissionMode);

      let lastKnownSid: string | null = req.externalSid ?? null;
      let accumulatedText = "";
      let accumulatedUsage: AgentTokenUsageDTO | null = null;
      let everStartedNewSession = false;
      let everUsedPreamble = false;
      let mcpFailures = 0;

      for (let attempt = 0; attempt <= this.maxReconnectAttempts; attempt++) {
        if (this.pool.isClosed) return await this.runCold(req, acpArgs, permissionMode);
        if (req.signal?.aborted) {
          return {
            text: accumulatedText.trim(),
            externalSid: lastKnownSid,
            costUsd: resolveTurnCostUsd({
              cli: req.cli,
              modelId: req.modelId,
              usage: accumulatedUsage,
              pricingTable: req.cliPricing,
            }),
            exitCode: 0,
            aborted: true,
            stopReason: "cancelled",
            startedNewSession: everStartedNewSession,
            usedPreamble: everUsedPreamble,
            usage: accumulatedUsage,
          };
        }

        const isRetry = attempt > 0;
        let created = false;
        if (!entry) {
          req.onEvent({
            type: "log",
            log: makeLog(
              "acp",
              `spawn ACP ${req.cli} ${acpArgs.join(" ")} (${permissionMode}, pooled${isRetry ? `, reconnect #${attempt}` : ""})`,
            ),
          });
          const agent = await AcpAgentProcess.create(req, acpArgs, permissionMode);
          if (req.mcpUrl && req.mcpSessionToken && req.mcpSessionLease) agent.lease = req.mcpSessionLease();
          entry = {
            key,
            scopeKey,
            configKey,
            fastshConfigHash: req.fastshConfigHash,
            pendingMcpReload: false,
            skillsCatalogHash: req.skillsCatalogHash,
            pendingSkillsReload: false,
            agent,
            lastUsedAt: Date.now(),
            turns: 0,
            idleTimer: null,
          };
          this.pool.add(entry);
          created = true;
        } else {
          this.pool.disarm(entry);
          req.onEvent({ type: "log", log: makeLog("acp", `reuse warm session ${entry.agent.sessionId}`) });
        }

        const agent = entry.agent;
        agent.rawLogPath = req.rawLogPath;
        const stderrStartOffset = agent.stderrTail.length;
        const mcpToken = agent.lease?.token ?? req.mcpSessionToken;
        // Zero-side-effect self-heal resends the original prompt untouched (never rewrites/stitches).
        const attemptReq: AgentTurnRequest = isRetry
          ? {
              ...req,
              externalSid: lastKnownSid,
            }
          : req;
        const out = await this.runOnAgent(agent, attemptReq, mcpToken, permissionMode);
        entry.turns++;

        if (out.result.externalSid) lastKnownSid = out.result.externalSid;
        if (out.result.startedNewSession) everStartedNewSession = true;
        if (out.result.usedPreamble) everUsedPreamble = true;
        accumulatedUsage = sumUsage([accumulatedUsage, out.result.usage]);
        if (out.streamedText) {
          accumulatedText = out.streamedText;
        }

        if (out.evict || !agent.alive) {
          await this.pool.evict(entry, out.evictReason ?? "unusable");
          entry = null;
        } else {
          this.pool.touch(entry);
        }

        // Strict 0-side-effect self-heal gate: only retry handshake/boot disconnects when ZERO
        // assistant text and ZERO tool calls have completed in this turn.
        const zeroSideEffect =
          accumulatedText.length === 0 &&
          out.streamedText.length === 0 &&
          out.completedToolCallsCount === 0;
        const canSelfHeal =
          zeroSideEffect &&
          !out.result.aborted &&
          !req.signal?.aborted &&
          out.result.exitCode !== 0 &&
          Boolean(out.disconnect?.recoverable) &&
          attempt < this.maxReconnectAttempts &&
          !this.pool.isClosed;

        if (canSelfHeal) {
          const reason = out.disconnect!.reason;
          if (shouldDropSidForSelfHeal(out.disconnect!, mcpFailures)) {
            lastKnownSid = null;
          }
          if (out.disconnect!.mcpBroken) mcpFailures++;
          req.onEvent({
            type: "log",
            log: makeLog(
              "warn",
              `ACP disconnected (${reason.slice(0, 160)}); auto-healing attempt ${attempt + 1}/${this.maxReconnectAttempts}`,
            ),
          });
          const backoffMs =
            this.reconnectBackoffMs[Math.min(attempt, this.reconnectBackoffMs.length - 1)] ?? 300;
          const slept = await sleepWithSignal(backoffMs, req.signal);
          if (!slept) {
            return {
              text: accumulatedText.trim(),
              externalSid: lastKnownSid,
              costUsd: resolveTurnCostUsd({
                cli: req.cli,
                modelId: req.modelId,
                usage: accumulatedUsage,
                pricingTable: req.cliPricing,
              }),
              exitCode: 0,
              aborted: true,
              stopReason: "cancelled",
              startedNewSession: everStartedNewSession,
              usedPreamble: everUsedPreamble,
              usage: accumulatedUsage,
            };
          }
          continue;
        }

        if (isRetry && out.result.exitCode === 0 && !out.result.aborted) {
          req.onEvent({
            type: "log",
            log: makeLog("ok", `ACP connection self-healed on retry #${attempt}`),
          });
        }

        // A process that never got a session is not a pool member at all; report like the cold path.
        // Also surface any stderr produced during this turn when the turn failed or returned empty text.
        let finalText = accumulatedText.trim() || out.result.text;
        let finalStreamError = out.result.streamError ?? null;
        if (!out.result.aborted && (out.result.exitCode !== 0 || !finalText)) {
          const fullStderr = await agent.stderrText();
          const turnStderr =
            fullStderr.length > stderrStartOffset
              ? fullStderr.slice(stderrStartOffset).trim()
              : created && !out.result.externalSid
                ? fullStderr
                : "";
          if (turnStderr) {
            req.onEvent({ type: "log", log: makeLog("err", turnStderr.slice(0, 300)) });
            if (!finalStreamError && out.result.exitCode !== 0) {
              finalStreamError = turnStderr;
            }
            if (!finalText && (out.result.exitCode !== 0 || (created && !out.result.externalSid))) {
              finalText = turnStderr;
            }
          }
        }
        const effectiveCostUsd = resolveTurnCostUsd({
          cli: req.cli,
          modelId: req.modelId,
          usage: accumulatedUsage,
          pricingTable: req.cliPricing,
        });
        return {
          ...out.result,
          text: finalText,
          ...(finalStreamError ? { streamError: finalStreamError } : {}),
          externalSid: lastKnownSid ?? out.result.externalSid,
          costUsd: effectiveCostUsd,
          startedNewSession: everStartedNewSession,
          usedPreamble: everUsedPreamble,
          usage: accumulatedUsage,
        };
      }

      return { text: accumulatedText.trim(), externalSid: lastKnownSid, costUsd: 0, exitCode: 1, aborted: false };
    });
    return res ?? { text: "", externalSid: req.externalSid ?? null, costUsd: 0, exitCode: 130, aborted: true };
  }

  /** One-shot: spawn → initialize → session/load|new → prompt → close (fresh / unpooled turns, with bounded self-heal). */
  private async runCold(req: AgentTurnRequest, acpArgs: string[], permissionMode: string): Promise<AgentTurnResult> {
    let lastKnownSid: string | null = req.externalSid ?? null;
    let accumulatedText = "";
    let accumulatedUsage: AgentTokenUsageDTO | null = null;
    let everStartedNewSession = false;
    let everUsedPreamble = false;
    let mcpFailures = 0;

    for (let attempt = 0; attempt <= this.maxReconnectAttempts; attempt++) {
      if (req.signal?.aborted) {
        return {
          text: accumulatedText.trim(),
          externalSid: lastKnownSid,
          costUsd: resolveTurnCostUsd({
            cli: req.cli,
            modelId: req.modelId,
            usage: accumulatedUsage,
            pricingTable: req.cliPricing,
          }),
          exitCode: 0,
          aborted: true,
          stopReason: "cancelled",
          startedNewSession: everStartedNewSession,
          usedPreamble: everUsedPreamble,
          usage: accumulatedUsage,
        };
      }
      const isRetry = attempt > 0;
      req.onEvent({
        type: "log",
        log: makeLog(
          "acp",
          `spawn ACP ${req.cli} ${acpArgs.join(" ")} (${permissionMode}${isRetry ? `, reconnect #${attempt}` : ""})`,
        ),
      });
      const agent = await AcpAgentProcess.create(req, acpArgs, permissionMode);
      const attemptReq: AgentTurnRequest = isRetry
        ? {
            ...req,
            externalSid: lastKnownSid,
          }
        : req;
      let out: RunOnAgentOutcome | null = null;
      try {
        out = await this.runOnAgent(agent, attemptReq, req.mcpSessionToken, permissionMode);
      } finally {
        await agent.close();
      }

      if (out.result.externalSid) lastKnownSid = out.result.externalSid;
      if (out.result.startedNewSession) everStartedNewSession = true;
      if (out.result.usedPreamble) everUsedPreamble = true;
      accumulatedUsage = sumUsage([accumulatedUsage, out.result.usage]);
      if (out.streamedText) {
        accumulatedText = out.streamedText;
      }

      const result = out.result;
      if (agent.exitCode !== null && result.exitCode === 0 && agent.exitCode !== 0 && !result.aborted && !result.text) {
        result.exitCode = agent.exitCode;
      }

      // Strict 0-side-effect self-heal gate: only retry when ZERO text & ZERO tool calls completed.
      const zeroSideEffect =
        accumulatedText.length === 0 &&
        out.streamedText.length === 0 &&
        out.completedToolCallsCount === 0;
      const canSelfHeal =
        zeroSideEffect &&
        !result.aborted &&
        !req.signal?.aborted &&
        result.exitCode !== 0 &&
        Boolean(out.disconnect?.recoverable) &&
        attempt < this.maxReconnectAttempts;

      if (canSelfHeal) {
        const reason = out.disconnect!.reason;
        if (shouldDropSidForSelfHeal(out.disconnect!, mcpFailures)) {
          lastKnownSid = null;
        }
        if (out.disconnect!.mcpBroken) mcpFailures++;
        req.onEvent({
          type: "log",
          log: makeLog(
            "warn",
            `ACP disconnected (${reason.slice(0, 160)}); auto-healing attempt ${attempt + 1}/${this.maxReconnectAttempts}`,
          ),
        });
        const backoffMs =
          this.reconnectBackoffMs[Math.min(attempt, this.reconnectBackoffMs.length - 1)] ?? 300;
        const slept = await sleepWithSignal(backoffMs, req.signal);
        if (!slept) {
          return {
            text: accumulatedText.trim(),
            externalSid: lastKnownSid,
            costUsd: resolveTurnCostUsd({
              cli: req.cli,
              modelId: req.modelId,
              usage: accumulatedUsage,
              pricingTable: req.cliPricing,
            }),
            exitCode: 0,
            aborted: true,
            stopReason: "cancelled",
            startedNewSession: everStartedNewSession,
            usedPreamble: everUsedPreamble,
            usage: accumulatedUsage,
          };
        }
        continue;
      }

      if (isRetry && result.exitCode === 0 && !result.aborted) {
        req.onEvent({
          type: "log",
          log: makeLog("ok", `ACP connection self-healed on retry #${attempt}`),
        });
      }

      const stderrText = await agent.stderrText();
      if (result.exitCode !== 0 && stderrText && !result.aborted) {
        req.onEvent({ type: "log", log: makeLog("err", stderrText.slice(0, 300)) });
      }
      const finalStreamError =
        result.streamError ?? (result.exitCode !== 0 && !result.aborted && stderrText ? stderrText : null);
      const finalText = accumulatedText.trim() || result.text || (result.exitCode !== 0 && !result.aborted ? stderrText : "");
      const effectiveCostUsd = resolveTurnCostUsd({
        cli: req.cli,
        modelId: req.modelId,
        usage: accumulatedUsage,
        pricingTable: req.cliPricing,
      });
      return {
        ...result,
        text: finalText,
        ...(finalStreamError ? { streamError: finalStreamError } : {}),
        externalSid: lastKnownSid ?? result.externalSid,
        costUsd: effectiveCostUsd,
        startedNewSession: everStartedNewSession,
        usedPreamble: everUsedPreamble,
        usage: accumulatedUsage,
      };
    }

    return { text: accumulatedText.trim(), externalSid: lastKnownSid, costUsd: 0, exitCode: 1, aborted: false };
  }

  /**
   * Runs ONE turn on an agent process (fresh or warm). Sets up the session when the process has none
   * yet (initialize → session/load|new → config), then `session/prompt`. Never kills the process itself:
   * it returns `evict: true` when the process must not be reused.
   */
  private async runOnAgent(
    agent: AcpAgentProcess,
    req: AgentTurnRequest,
    mcpToken: string | undefined,
    permissionMode: string,
  ): Promise<RunOnAgentOutcome> {
    let aborted = false;
    let streamed = "";
    let errorText = "";
    let exitCode = 0;
    let stopReason: string | null = null;
    let evict = false;
    let evictReason: string | undefined;
    let disconnect: AcpDisconnectClassification | undefined;
    let startedNewSession = false;
    let usedPreamble = false;
    let usage: AgentTokenUsageDTO | null = null;
    let latestContextTokens: number | null = null;
    let latestContextWindow: number | null = null;
    let promptSettled = false;
    let disposed = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    let cancelSettleTimer: ReturnType<typeof setTimeout> | null = null;
    let deferredSteerTimer: ReturnType<typeof setTimeout> | null = null;
    let handoffGraceTimer: ReturnType<typeof setTimeout> | null = null;
    let postReplyIdleTimer: ReturnType<typeof setTimeout> | null = null;
    let processExitTimer: ReturnType<typeof setTimeout> | null = null;
    let hasAssistantTextAfterTools = false;
    let pendingPermissionCount = 0;
    let composed: ReturnType<typeof composeTurnInput> | null = null;
    let rejectOnCancelGuard: ((err: Error) => void) | null = null;
    const cancelGuardPromise = new Promise<never>((_resolve, reject) => {
      rejectOnCancelGuard = reject;
    });
    // Prevent unhandled rejection if cancelGuardPromise rejects before or after a guarded race.
    cancelGuardPromise.catch(() => {});
    const raceWithCancel = <T>(p: Promise<T>): Promise<T> => {
      p.catch(() => {});
      return Promise.race([p, cancelGuardPromise]);
    };
    // Guard against a dead ACP child process leaving `session/prompt` (or setup RPCs) hanging
    // forever (e.g. Windows inherited pipe handle after clean exitCode=0 or crash). Allow a brief
    // 150ms drain window so any already-buffered JSON-RPC response wins naturally first.
    const scheduleProcessExitGuard = (code: number) => {
      if (disposed || promptSettled || processExitTimer) return;
      processExitTimer = setTimeout(() => {
        processExitTimer = null;
        if (disposed || promptSettled) return;
        rejectOnCancelGuard?.(new ProcessExitedDuringTurn(code));
      }, 150);
    };
    if (agent.exited) {
      scheduleProcessExitGuard(agent.exitCode ?? 0);
    } else {
      void agent.exitedPromise.then((code) => {
        scheduleProcessExitGuard(code);
      });
    }
    const agentApi = agent.conn.agent;

    const loggedToolCalls = new Set<string>();
    const inProgressToolCalls = new Set<string>();
    const inProgressAnnaMcpTools = new Set<string>();
    const toolTitleById = new Map<string, string>();
    const toolCallMetaById = new Map<string, AcpReadOnlyToolCallLike>();
    const mergeToolCallMeta = (
      id: string,
      patch: Record<string, unknown>,
    ): AcpReadOnlyToolCallLike => {
      const prev = id ? toolCallMetaById.get(id) : undefined;
      const merged: AcpReadOnlyToolCallLike = {
        toolCallId: id || prev?.toolCallId || null,
        kind: typeof patch.kind === "string" ? patch.kind : (prev?.kind ?? null),
        name: typeof patch.name === "string" ? patch.name : (prev?.name ?? null),
        title: typeof patch.title === "string" ? patch.title : (prev?.title ?? null),
        rawInput:
          patch.rawInput !== undefined
            ? patch.rawInput
            : patch.args !== undefined
              ? patch.args
              : prev?.rawInput,
        locations: Array.isArray(patch.locations)
          ? (patch.locations as Array<{ path?: string | null }>)
          : (prev?.locations ?? null),
        content: patch.content !== undefined ? patch.content : prev?.content,
      };
      if (id) toolCallMetaById.set(id, merged);
      return merged;
    };
    let completedToolCallsCount = 0;
    let brokenMcpToolReason: string | null = null;
    let annaMcpExpected = false;
    let deferredSteerPending = false;
    const tracer = new AcpTraceExtractor();
    const emitTrace = (steps: ReturnType<AcpTraceExtractor["handle"]>) => {
      for (const item of steps) req.onEvent({ type: "trace", item });
    };

    const clearDeferredSteerTimer = () => {
      if (deferredSteerTimer) {
        clearTimeout(deferredSteerTimer);
        deferredSteerTimer = null;
      }
    };

    const clearHandoffGraceTimer = () => {
      if (handoffGraceTimer) {
        clearTimeout(handoffGraceTimer);
        handoffGraceTimer = null;
      }
    };

    const clearPostReplyIdleTimer = () => {
      if (postReplyIdleTimer) {
        clearTimeout(postReplyIdleTimer);
        postReplyIdleTimer = null;
      }
    };

    const postReplyIdleTimeoutMs = this.resolvePostReplyIdleTimeoutMs(req);
    const armPostReplyIdleIfEligible = () => {
      clearPostReplyIdleTimer();
      if (postReplyIdleTimeoutMs <= 0) return;
      if (disposed || promptSettled || aborted || sink.phase !== "prompt") return;
      if (!hasAssistantTextAfterTools) return;
      if (inProgressToolCalls.size > 0 || pendingPermissionCount > 0) return;
      if (streamed.trim().length === 0) return;
      postReplyIdleTimer = setTimeout(() => {
        postReplyIdleTimer = null;
        if (
          disposed ||
          promptSettled ||
          aborted ||
          sink.phase !== "prompt" ||
          !hasAssistantTextAfterTools ||
          inProgressToolCalls.size > 0 ||
          pendingPermissionCount > 0 ||
          streamed.trim().length === 0
        ) {
          return;
        }
        evict = true;
        evictReason = "post-reply orphan background task silence";
        req.onEvent({
          type: "log",
          log: makeLog(
            "warn",
            `post-reply silence (${postReplyIdleTimeoutMs}ms, 0 active tools) → reclaiming CLI process tree & completing turn`,
          ),
        });
        if (agent.sessionId) {
          void agentApi.notify("session/cancel", { sessionId: agent.sessionId }).catch(() => {});
        }
        agent.hardKill();
        rejectOnCancelGuard?.(new PostReplyIdleSettled());
      }, postReplyIdleTimeoutMs);
    };

    const armHandoffGraceIfEligible = () => {
      clearHandoffGraceTimer();
      if (disposed || promptSettled || aborted || sink.phase !== "prompt") return;
      if (inProgressAnnaMcpTools.size > 0) return;
      if (!req.hasTurnSubmittedHandoff?.()) return;
      handoffGraceTimer = setTimeout(() => {
        handoffGraceTimer = null;
        if (disposed || promptSettled || aborted || sink.phase !== "prompt") return;
        if (inProgressAnnaMcpTools.size > 0) return;
        if (!req.hasTurnSubmittedHandoff?.()) return;
        evict = true;
        evictReason = "post-handoff usage_update silence grace";
        req.onEvent({
          type: "log",
          log: makeLog(
            "ok",
            `post-handoff usage_update silence (${this.handoffGraceMs}ms) → session/cancel & gentle close`,
          ),
        });
        if (agent.sessionId) {
          void agentApi.notify("session/cancel", { sessionId: agent.sessionId }).catch(() => {});
        }
        rejectOnCancelGuard?.(new HandoffGraceSettled());
      }, this.handoffGraceMs);
    };

    const dispatchCancelNow = (reasonLabel: string) => {
      if (aborted) return;
      aborted = true;
      deferredSteerPending = false;
      clearDeferredSteerTimer();
      clearPostReplyIdleTimer();
      req.onEvent({ type: "log", log: makeLog("warn", `${reasonLabel} → session/cancel`) });
      if (sink.phase === "prompt" && agent.sessionId) {
        const sid = agent.sessionId;
        void agentApi.notify("session/cancel", { sessionId: sid }).catch(() => {});
        // Give the agent a moment to wind down cleanly; if the prompt does not settle → hard-kill + evict.
        killTimer = setTimeout(() => {
          if (promptSettled) return;
          evict = true;
          evictReason = "abort did not settle";
          agent.hardKill();
        }, this.cancelGraceMs);
        // Hard settle timeout: if the underlying CLI still refuses to settle `session/prompt`
        // after `session/cancel` + hardKill, actively reject as AbortedTurn and evict the stuck process.
        cancelSettleTimer = setTimeout(() => {
          if (promptSettled) return;
          evict = true;
          evictReason = "cancel settle timeout";
          console.warn(
            `[annad] ACP session/cancel did not settle within ${this.cancelSettleTimeoutMs}ms (sid=${sid}) → forcing AbortedTurn and evicting process`,
          );
          req.onEvent({
            type: "log",
            log: makeLog(
              "warn",
              `session/cancel settle timeout (${this.cancelSettleTimeoutMs}ms) → forcing AbortedTurn and evicting`,
            ),
          });
          agent.hardKill();
          rejectOnCancelGuard?.(new AbortedTurn());
        }, this.cancelSettleTimeoutMs);
      } else {
        // Abort during setup: the session state is unknown → never reuse this process.
        evict = true;
        evictReason = "aborted during setup";
        agent.hardKill();
        rejectOnCancelGuard?.(new AbortedTurn());
      }
    };

    const forceCancelNow = () => {
      if (!aborted) {
        dispatchCancelNow("forced steer abort");
        return;
      }
      // Already aborted (e.g. soft steer escalated to forced steer while waiting for session/cancel):
      // immediately hard-kill, evict, and unblock any hung RPC promise.
      if (!promptSettled) {
        evict = true;
        evictReason = evictReason ?? "forced steer abort";
        agent.hardKill();
        rejectOnCancelGuard?.(new AbortedTurn());
      }
    };
    const unregisterForceCancel = req.registerForceCancel?.(forceCancelNow) ?? null;

    let lastThoughtActivityAt = 0;
    const sink: AcpTurnSink = {
      phase: "setup",
      onActivity: (source) => {
        req.onEvent({ type: "activity", source });
      },
      onPermission: async (params) => {
        pendingPermissionCount += 1;
        clearPostReplyIdleTimer();
        try {
          const allowOpt =
            params.options.find((o) => o.kind === "allow_once") ??
            params.options.find((o) => o.kind === "allow_always") ??
            null;
          const rejectOpt = params.options.find((o) => o.kind === "reject_once") ?? null;
          const title = params.toolCall?.title ?? "ACP permission request";
          const deny = (): PermissionOutcome =>
            rejectOpt
              ? { outcome: { outcome: "selected", optionId: rejectOpt.optionId } }
              : { outcome: { outcome: "cancelled" } };

          if (aborted) return { outcome: { outcome: "cancelled" } };
          // ANNA's own MCP tools are always allowed: they are scoped by the per-session token.
          if (permissionMode === "bypass" || isAnnaToolTitle(title)) {
            return allowOpt ? { outcome: { outcome: "selected", optionId: allowOpt.optionId } } : deny();
          }
          if (permissionMode === "readOnly") {
            const toolCallObj = (params.toolCall ?? {}) as Record<string, unknown>;
            const tcId = typeof toolCallObj.toolCallId === "string" ? toolCallObj.toolCallId : "";
            const mergedToolCall = mergeToolCallMeta(tcId, toolCallObj);
            const decision = evaluateAcpReadOnlyPermission({
              toolCall: mergedToolCall,
              options: params.options,
              cwd: req.cwd,
            });
            if (decision.allowed) {
              req.onEvent({
                type: "log",
                log: makeLog("acp", `read-only: allowed (${decision.reason}) ${title}`.slice(0, 240)),
              });
              return allowOpt ? { outcome: { outcome: "selected", optionId: allowOpt.optionId } } : deny();
            }
            req.onEvent({
              type: "log",
              log: makeLog("warn", `read-only: denied (${decision.reason}) ${title}`.slice(0, 240)),
            });
            return deny();
          }
          let approved = false;
          if (req.onPermissionRequest) {
            const extracted = extractCommandPreviewFromToolCall(
              params.toolCall as Record<string, unknown> | undefined,
            );
            approved = await req.onPermissionRequest({
              title,
              description: JSON.stringify(params.toolCall ?? params).slice(0, 2000),
              ...(extracted.commandPreview ? { commandPreview: extracted.commandPreview } : {}),
              ...(extracted.rawInput !== undefined ? { rawToolInput: extracted.rawInput } : {}),
            });
          }
          return approved && allowOpt ? { outcome: { outcome: "selected", optionId: allowOpt.optionId } } : deny();
        } finally {
          pendingPermissionCount = Math.max(0, pendingPermissionCount - 1);
        }
      },
      onUpdate: (params) => {
        if (sink.phase !== "prompt") return; // suppress `session/load` history replay & setup chatter
        if (agent.sessionId && params.sessionId && params.sessionId !== agent.sessionId) return;
        const update = params.update as Record<string, unknown> & { sessionUpdate?: string };
        // Track in-progress tool calls BEFORE emitting trace events so any synchronous steer triggered
        // by a trace listener sees the live tool immediately.
        if (update.sessionUpdate !== "usage_update") {
          clearHandoffGraceTimer();
        }
        if (update.sessionUpdate === "tool_call") {
          hasAssistantTextAfterTools = false;
          clearPostReplyIdleTimer();
          const id = typeof update.toolCallId === "string" ? update.toolCallId : "";
          const title = typeof update.title === "string" ? update.title : "tool";
          const status = typeof update.status === "string" ? update.status : "in_progress";
          if (id && !isTerminalToolStatus(status)) {
            inProgressToolCalls.add(id);
            if (isAnnaToolTitle(title)) inProgressAnnaMcpTools.add(id);
          }
        }
        emitTrace(tracer.handle(update));
        switch (update.sessionUpdate) {
          case "agent_message_chunk": {
            const content = update.content as Record<string, unknown> | undefined;
            if (content?.type === "text" && typeof content.text === "string" && content.text) {
              streamed += content.text;
              req.onEvent({ type: "delta", text: content.text });
              if (
                inProgressToolCalls.size === 0 &&
                streamed.trim().length > 0 &&
                (content.text.trim().length > 0 || hasAssistantTextAfterTools)
              ) {
                hasAssistantTextAfterTools = true;
                armPostReplyIdleIfEligible();
              }
            }
            return;
          }
          case "agent_thought_chunk": {
            // Active reasoning means the model has not settled on its final reply yet.
            hasAssistantTextAfterTools = false;
            clearPostReplyIdleTimer();
            // Reasoning stays out of the reply body (surfaced as a structured "thought" trace step),
            // but still refreshes the Worker liveness heartbeat (throttled to <= 1/s).
            const now = Date.now();
            if (now - lastThoughtActivityAt >= 1_000) {
              lastThoughtActivityAt = now;
              req.onEvent({ type: "activity", source: "thought" });
            }
            return;
          }
          case "tool_call": {
            hasAssistantTextAfterTools = false;
            clearPostReplyIdleTimer();
            const id = typeof update.toolCallId === "string" ? update.toolCallId : "";
            const title = typeof update.title === "string" ? update.title : "tool";
            const status = typeof update.status === "string" ? update.status : "in_progress";
            if (id) {
              toolTitleById.set(id, title);
              mergeToolCallMeta(id, update);
            }
            if (id && !isTerminalToolStatus(status)) {
              inProgressToolCalls.add(id);
              if (isAnnaToolTitle(title)) inProgressAnnaMcpTools.add(id);
            }
            if (id && loggedToolCalls.has(id)) return;
            if (id) loggedToolCalls.add(id);
            req.onEvent({
              type: "log",
              log: makeLog(isAnnaToolTitle(title) ? "mcp" : "tool", `call ${title}`.slice(0, 240)),
            });
            return;
          }
          case "tool_call_update": {
            // After a tool completes (including async background conversion), keep the post-reply
            // watchdog disarmed until the model actually produces its next assistant text.
            hasAssistantTextAfterTools = false;
            clearPostReplyIdleTimer();
            const id = typeof update.toolCallId === "string" ? update.toolCallId : "";
            const status = typeof update.status === "string" ? update.status : "";
            if (id) mergeToolCallMeta(id, update);
            const title =
              typeof update.title === "string"
                ? update.title
                : (id && toolTitleById.get(id)) || String(update.toolCallId ?? "tool");
            if (status === "completed" || status === "ok") {
              completedToolCallsCount += 1;
            }
            if (status === "failed" || status === "error") {
              req.onEvent({ type: "log", log: makeLog("err", `tool failed: ${title}`.slice(0, 240)) });
              const mcpBroken = isBrokenAnnaMcpToolUpdate(title, update);
              if (mcpBroken) {
                brokenMcpToolReason = mcpBroken;
                evict = true;
                evictReason = "ANNA MCP tool transport error";
              }
            }
            if (id && isTerminalToolStatus(status)) {
              inProgressToolCalls.delete(id);
              inProgressAnnaMcpTools.delete(id);
              if (deferredSteerPending && inProgressToolCalls.size === 0) {
                dispatchCancelNow("tool-safe steer boundary reached");
              }
            }
            req.onEvent({ type: "activity", source: "tool" });
            return;
          }
          case "usage_update": {
            const used = update.used;
            if (typeof used === "number" && Number.isFinite(used) && used >= 0) {
              if (used > 0 || latestContextTokens === null) {
                latestContextTokens = used;
              }
            }
            const size = (update as { size?: unknown }).size;
            if (typeof size === "number" && Number.isFinite(size) && size > 0) {
              latestContextWindow = size;
            }
            armHandoffGraceIfEligible();
            armPostReplyIdleIfEligible();
            return;
          }
          default:
            return;
        }
      },
    };
    agent.sink = sink;

    const onAbort = () => {
      if (aborted) return;
      const isSoftSteer = req.signal?.reason === "steer";
      // Tool-Safe Steer: if a tool call is currently in_progress during a soft steer, defer session/cancel
      // until the active tool finishes (bounded by `deferredSteerTimeoutMs`) so we never sever an in-flight
      // tool mid-execution nor hang forever on a long-running tool.
      // Explicit user stop (reason === "user") or forced steer (reason === "steer_force") cancels immediately.
      if (isSoftSteer && sink.phase === "prompt" && inProgressToolCalls.size > 0) {
        deferredSteerPending = true;
        req.onEvent({
          type: "log",
          log: makeLog(
            "warn",
            `tool-safe steer queued (${inProgressToolCalls.size} tool in progress, timeout ${this.deferredSteerTimeoutMs}ms)`,
          ),
        });
        if (!deferredSteerTimer) {
          deferredSteerTimer = setTimeout(() => {
            deferredSteerTimer = null;
            if (!deferredSteerPending || aborted) return;
            console.warn(
              `[annad] ACP tool-safe steer timed out after ${this.deferredSteerTimeoutMs}ms (${inProgressToolCalls.size} tool in progress) → forcing session/cancel`,
            );
            req.onEvent({
              type: "log",
              log: makeLog(
                "warn",
                `tool-safe steer timeout (${this.deferredSteerTimeoutMs}ms) → forcing session/cancel`,
              ),
            });
            dispatchCancelNow("tool-safe steer timeout");
          }, this.deferredSteerTimeoutMs);
        }
        return;
      }
      dispatchCancelNow(req.signal?.reason === "steer_force" ? "forced steer abort" : "abort requested");
    };
    req.signal?.addEventListener("abort", onAbort, { once: true });
    if (req.signal?.aborted) onAbort();

    try {
      if (aborted) throw new AbortedTurn();
      if (!agent.initialized) {
        const init = (await raceWithCancel(
          agentApi.request("initialize", {
            protocolVersion: PROTOCOL_VERSION,
            clientInfo: { name: "annad", version: ANNA_DAEMON_VERSION },
            clientCapabilities: {},
          }),
        )) as { agentCapabilities?: AcpAgentProcess["caps"] };
        agent.initialized = true;
        agent.caps = init.agentCapabilities ?? {};
      }
      if (aborted) throw new AbortedTurn();

      let resumedId: string | null = null;
      const annaServerName = req.annaMcpServerName ?? ANNA_MCP_SERVER_NAME;
      const expectedAnnaServers = buildAnnaAcpMcpServers(req.mcpUrl, mcpToken, annaServerName);
      if (!agent.sessionId) {
        const supportsHttp = agent.caps.mcpCapabilities?.http === true;
        annaMcpExpected = expectedAnnaServers.length > 0 && supportsHttp;
        if (expectedAnnaServers.length > 0 && !supportsHttp) {
          req.onEvent({ type: "log", log: makeLog("warn", "agent lacks MCP-over-HTTP support; ANNA tools unavailable") });
        }
        const mcpServers = buildAcpMcpServers(
          req.mcpUrl,
          mcpToken,
          req.extraMcpServers,
          supportsHttp,
          annaServerName,
        );
        // Handshake is judged ONLY by MCP traffic after this attach point (a lease token may carry
        // stale counts from an earlier process / preload that never reached this session).
        agent.lease?.markHandshakeStart?.();

        let configOptions: AcpConfigOptionLike[] | null = null;
        let sessionModels: {
          currentModelId?: string | null;
          availableModels?: Array<{ modelId?: string; name?: string }>;
        } | null = null;
        let sessionModes: AcpSessionModesLike | null = null;
        const resumeId = req.forkFromSid ? null : req.externalSid;
        if (req.forkFromSid) {
          req.onEvent({ type: "log", log: makeLog("warn", "ACP fork not supported here; starting a new session") });
        }

        if (resumeId && agent.caps.loadSession) {
          sink.phase = "replay";
          try {
            const loaded = (await raceWithCancel(
              agentApi.request("session/load", {
                sessionId: resumeId,
                cwd: req.cwd,
                mcpServers,
              }),
            )) as {
              configOptions?: AcpConfigOptionLike[] | null;
              models?: {
                currentModelId?: string | null;
                availableModels?: Array<{ modelId?: string; name?: string }>;
              } | null;
              modes?: AcpSessionModesLike | null;
            };
            agent.sessionId = resumeId;
            resumedId = resumeId;
            configOptions = loaded?.configOptions ?? null;
            sessionModels = loaded?.models ?? null;
            sessionModes = loaded?.modes ?? null;
            req.onEvent({ type: "log", log: makeLog("acp", `session/load ${resumeId}`) });
          } catch (err) {
            if (err instanceof AbortedTurn || aborted) throw new AbortedTurn();
            if (!agent.alive) throw err;
            req.onEvent({
              type: "log",
              log: makeLog("warn", `session/load failed (${errMsg(err)}); starting a new session`),
            });
          }
          sink.phase = "setup";
        } else if (resumeId) {
          req.onEvent({ type: "log", log: makeLog("warn", "agent cannot load sessions; starting a new session") });
        }
        if (aborted) throw new AbortedTurn();

        if (!agent.sessionId) {
          const created = (await raceWithCancel(
            agentApi.request("session/new", { cwd: req.cwd, mcpServers }),
          )) as {
            sessionId: string;
            configOptions?: AcpConfigOptionLike[] | null;
            models?: {
              currentModelId?: string | null;
              availableModels?: Array<{ modelId?: string; name?: string }>;
            } | null;
            modes?: AcpSessionModesLike | null;
          };
          agent.sessionId = created.sessionId;
          configOptions = created.configOptions ?? null;
          sessionModels = created.models ?? null;
          sessionModes = created.modes ?? null;
          startedNewSession = true;
        }
        req.onEvent({ type: "session_id", sessionId: agent.sessionId });
        if (aborted) throw new AbortedTurn();

        const appliedModel = await raceWithCancel(
          this.applyModelConfig(
            agentApi,
            req,
            agent.sessionId,
            configOptions,
            sessionModels,
            sessionModes,
            permissionMode,
          ),
        );
        agent.effectiveModelId = appliedModel.effectiveModelId;
        agent.effectiveThinkingLevel = appliedModel.effectiveThinkingLevel;
        if (aborted) throw new AbortedTurn();
      } else {
        annaMcpExpected = expectedAnnaServers.length > 0 && agent.caps.mcpCapabilities?.http === true;
        resumedId = agent.sessionId;
        req.onEvent({ type: "session_id", sessionId: agent.sessionId });
      }

      const sessionId = agent.sessionId;
      composed = composeTurnInput(req, {
        newSession: startedNewSession,
        resumeSessionId: resumedId,
        inlineSystemPrompt: true,
        allowPreamble: !req.forkFromSid,
      });
      usedPreamble = composed.includedPreamble;
      if (usedPreamble) {
        req.onEvent({ type: "log", log: makeLog("warn", "new session: injected recent_conversation_handoff") });
      }
      sink.phase = "prompt";
      let res: { stopReason?: string; usage?: unknown };
      try {
        const promptText = applyMinimaxWorkModePrompt(req.cli, req.workMode, permissionMode, composed.text);
        const promptPromise = agentApi.request("session/prompt", {
          sessionId,
          prompt: [{ type: "text", text: promptText }],
        }) as Promise<{ stopReason?: string; usage?: unknown }>;
        promptPromise.catch(() => {});
        res = await raceWithCancel(promptPromise);
      } finally {
        promptSettled = true;
        rejectOnCancelGuard = null;
        clearDeferredSteerTimer();
        clearPostReplyIdleTimer();
        if (cancelSettleTimer) {
          clearTimeout(cancelSettleTimer);
          cancelSettleTimer = null;
        }
      }
      sink.phase = "done";
      emitTrace(tracer.flush());
      usage = acpUsage(res?.usage);
      if (
        (latestContextTokens !== null && latestContextTokens > 0) ||
        (latestContextWindow !== null && latestContextWindow > 0)
      ) {
        const baseUsage: AgentTokenUsageDTO = usage ?? {
          inputTokens: null,
          cacheCreationTokens: null,
          cacheReadTokens: null,
          outputTokens: null,
          thinkingTokens: null,
        };
        usage = {
          ...baseUsage,
          ...(latestContextTokens !== null && latestContextTokens > 0
            ? { contextTokens: latestContextTokens }
            : {}),
          ...(latestContextWindow !== null && latestContextWindow > 0
            ? { contextWindow: latestContextWindow }
            : {}),
        };
      }
      const rawStopReason = typeof res?.stopReason === "string" ? res.stopReason.trim() : "";
      stopReason = rawStopReason || "end_turn";
      if (stopReason === "cancelled") aborted = true;
      if (rawStopReason && rawStopReason !== "end_turn" && rawStopReason !== "cancelled") {
        req.onEvent({ type: "log", log: makeLog("warn", `stopReason=${rawStopReason}`) });
      }
      if (!aborted) {
        const mcpConnected = agent.lease?.hasConnected
          ? agent.lease.hasConnected()
          : req.verifyMcpConnected
            ? req.verifyMcpConnected()
            : true;
        const missingHandshake = Boolean(req.requireMcpHandshake && annaMcpExpected && !mcpConnected);
        if (missingHandshake || brokenMcpToolReason) {
          const reason = missingHandshake
            ? "ANNA MCP server failed to attach to ACP session (0 handshake requests)"
            : `ANNA MCP tool transport broken (${brokenMcpToolReason})`;
          evict = true;
          evictReason = reason;
          req.onEvent({
            type: "log",
            log: makeLog("warn", `${reason} → evicting crippled ACP session`),
          });
          if (completedToolCallsCount === 0) {
            // Zero tools succeeded on this crippled session: discard its tool-less apology output
            // and let the bounded self-heal loop respawn a fresh ACP process (falling back to a
            // clean session if a resumed externalSid itself failed MCP attachment).
            streamed = "";
            errorText = reason;
            exitCode = 1;
            // First heal reuses the persisted sid (fresh process → `session/load` re-attaches MCP;
            // a failed load falls back to `session/new`). Repeated MCP failure escalates to a clean
            // session inside the self-heal loop (see `escalateRepeatedMcpFailure`).
            disconnect = {
              recoverable: true,
              staleSession: false,
              reason,
              mcpBroken: true,
            };
          } else {
            composed.commit(sessionId);
            req.onEvent({ type: "log", log: makeLog("ok", "acp turn completed (evicting broken MCP warm process)") });
          }
        } else {
          composed.commit(sessionId);
          req.onEvent({ type: "log", log: makeLog("ok", "acp turn completed") });
        }
      }
    } catch (err) {
      if (err instanceof AbortedTurn) {
        stopReason = "cancelled";
      } else if (err instanceof HandoffGraceSettled) {
        exitCode = 0;
        aborted = false;
        stopReason = "end_turn";
        errorText = "";
        evict = true;
        evictReason = evictReason ?? "post-handoff usage_update silence grace";
        if (
          (latestContextTokens !== null && latestContextTokens > 0) ||
          (latestContextWindow !== null && latestContextWindow > 0)
        ) {
          usage = {
            inputTokens: null,
            cacheCreationTokens: null,
            cacheReadTokens: null,
            outputTokens: null,
            thinkingTokens: null,
            ...(latestContextTokens !== null && latestContextTokens > 0
              ? { contextTokens: latestContextTokens }
              : {}),
            ...(latestContextWindow !== null && latestContextWindow > 0
              ? { contextWindow: latestContextWindow }
              : {}),
          };
        }
        req.onEvent({ type: "log", log: makeLog("ok", "acp turn completed (post-handoff gentle close)") });
      } else if (err instanceof PostReplyIdleSettled) {
        exitCode = 0;
        aborted = false;
        stopReason = "end_turn";
        errorText = "";
        evict = true;
        evictReason = evictReason ?? "post-reply orphan background task silence";
        if (
          (latestContextTokens !== null && latestContextTokens > 0) ||
          (latestContextWindow !== null && latestContextWindow > 0)
        ) {
          usage = {
            inputTokens: null,
            cacheCreationTokens: null,
            cacheReadTokens: null,
            outputTokens: null,
            thinkingTokens: null,
            ...(latestContextTokens !== null && latestContextTokens > 0
              ? { contextTokens: latestContextTokens }
              : {}),
            ...(latestContextWindow !== null && latestContextWindow > 0
              ? { contextWindow: latestContextWindow }
              : {}),
          };
        }
        if (agent.sessionId) {
          composed?.commit(agent.sessionId);
        }
        req.onEvent({
          type: "log",
          log: makeLog("ok", "acp turn completed (reclaimed after post-reply orphan background task silence)"),
        });
      } else if (err instanceof ProcessExitedDuringTurn) {
        evict = true;
        evictReason = evictReason ?? "process exited";
        if (aborted) {
          exitCode = 0;
          stopReason = "cancelled";
        } else if (err.code === 0) {
          const hasEffectiveProgress =
            streamed.trim().length > 0 ||
            completedToolCallsCount > 0 ||
            Boolean(req.hasTurnSubmittedHandoff?.());
          exitCode = 0;
          if (hasEffectiveProgress) {
            stopReason = "process_exit_clean";
            req.onEvent({ type: "log", log: makeLog("ok", "acp process exited cleanly (exitCode=0)") });
          } else {
            stopReason = "premature_exit";
            req.onEvent({
              type: "log",
              log: makeLog("warn", "acp process exited prematurely with exitCode=0 (0 text, 0 tool calls)"),
            });
          }
        } else {
          exitCode = err.code;
          stopReason = "process_exit";
          errorText = `ACP process exited with code ${err.code}`;
          disconnect = classifyAcpDisconnectError(new Error(errorText), false);
          req.onEvent({ type: "log", log: makeLog("err", errorText) });
        }
      } else {
        // If the ACP stream closed because the child process exited, give `proc.exited` a brief
        // tick to record its real OS exit code before classifying the error.
        if (!aborted && !agent.exited) {
          await Promise.race([agent.exitedPromise, Bun.sleep(100)]);
        }
        const exitedCleanlyWithOutput =
          !aborted &&
          sink.phase === "prompt" &&
          agent.exited &&
          agent.exitCode === 0 &&
          (streamed.trim().length > 0 ||
            completedToolCallsCount > 0 ||
            Boolean(req.hasTurnSubmittedHandoff?.()));
        if (exitedCleanlyWithOutput) {
          exitCode = 0;
          stopReason = "process_exit_clean";
          errorText = "";
          evict = true;
          evictReason = evictReason ?? "process exited cleanly";
          req.onEvent({ type: "log", log: makeLog("ok", "acp process exited cleanly (exitCode=0)") });
        } else {
          errorText = aborted && !agent.alive ? "" : errMsg(err);
          exitCode = aborted ? 0 : agent.exited && typeof agent.exitCode === "number" && agent.exitCode !== 0 ? agent.exitCode : 1;
          stopReason = aborted ? "cancelled" : agent.exited ? "process_exit" : "error";
          if (!aborted) {
            disconnect = classifyAcpDisconnectError(err, agent.alive);
            req.onEvent({ type: "log", log: makeLog("err", errorText.slice(0, 300)) });
          }
          // Protocol error / dead process: this agent is not reusable.
          evict = true;
          evictReason = evictReason ?? "protocol error";
        }
      }
    } finally {
      disposed = true;
      sink.phase = "done";
      emitTrace(tracer.flush());
      if (agent.sink === sink) agent.sink = null;
      req.signal?.removeEventListener("abort", onAbort);
      unregisterForceCancel?.();
      clearDeferredSteerTimer();
      clearHandoffGraceTimer();
      clearPostReplyIdleTimer();
      if (processExitTimer) {
        clearTimeout(processExitTimer);
        processExitTimer = null;
      }
      rejectOnCancelGuard = null;
      if (cancelSettleTimer) {
        clearTimeout(cancelSettleTimer);
        cancelSettleTimer = null;
      }
      if (killTimer && promptSettled) clearTimeout(killTimer);
      if (killTimer && !promptSettled) {
        clearTimeout(killTimer);
        evict = true;
        evictReason = evictReason ?? "abort did not settle";
      }
    }

    const effectiveCostUsd = resolveTurnCostUsd({
      cli: req.cli,
      modelId: agent.effectiveModelId ?? req.modelId,
      usage,
      pricingTable: req.cliPricing,
    });
    return {
      result: {
        text: streamed.trim() || errorText,
        externalSid: agent.sessionId,
        costUsd: effectiveCostUsd,
        exitCode,
        aborted,
        stopReason: stopReason ?? (aborted ? "cancelled" : exitCode === 0 ? "end_turn" : "error"),
        startedNewSession,
        usedPreamble,
        usage,
        effectiveModelId: agent.effectiveModelId,
        effectiveThinkingLevel: agent.effectiveThinkingLevel,
        ...(errorText ? { streamError: errorText } : {}),
      },
      streamedText: streamed.trim(),
      completedToolCallsCount,
      evict,
      ...(evictReason ? { evictReason } : {}),
      ...(disconnect ? { disconnect } : {}),
    };
  }

  /**
   * Applies ANNA's (workMode/readOnly, modelId, thinkingLevel) via stable `session/set_config_option` /
   * `session/set_mode` / legacy `session/set_model`; never fatal, and returns the HONEST effective
   * model/thinking actually active on the ACP session (never claiming an unoffered or rejected `req.modelId`).
   */
  private async applyModelConfig(
    agent: { request: (method: string, params?: unknown) => Promise<unknown> },
    req: AgentTurnRequest,
    sessionId: string,
    initial: AcpConfigOptionLike[] | null,
    sessionModels?: {
      currentModelId?: string | null;
      availableModels?: Array<{ modelId?: string; name?: string }>;
    } | null,
    sessionModes?: AcpSessionModesLike | null,
    permissionMode?: string,
  ): Promise<{
    effectiveModelId: string | null;
    effectiveThinkingLevel: import("@anna/shared").ThinkingLevel | null;
  }> {
    let configOptions = initial;
    const readOptionString = (opt: AcpConfigOptionLike | null): string | null => {
      if (!opt || opt.currentValue === undefined || opt.currentValue === null) return null;
      const s = String(opt.currentValue).trim();
      return s || null;
    };
    const normalizeThought = (raw: unknown): import("@anna/shared").ThinkingLevel | null => {
      if (raw === undefined || raw === null) return null;
      const v = String(raw).trim().toLowerCase();
      if (!v) return null;
      if (v === "none" || v === "off") return "off";
      if (v === "low" || v === "minimal") return "low";
      if (v === "medium") return "medium";
      if (v === "high") return "high";
      if (v === "xhigh" || v === "extra" || v === "max") return "extra";
      return null;
    };
    const setOption = async (configId: string, value: string): Promise<boolean> => {
      try {
        const res = (await agent.request("session/set_config_option", { sessionId, configId, value })) as {
          configOptions?: AcpConfigOptionLike[] | null;
        };
        if (res?.configOptions) configOptions = res.configOptions;
        return true;
      } catch (err) {
        req.onEvent({ type: "log", log: makeLog("warn", `set ${configId}=${value} failed: ${errMsg(err)}`) });
        return false;
      }
    };

    // Apply requested work mode (readOnly always enforces "plan" mode).
    const desiredMode = permissionMode === "readOnly" ? "plan" : (req.workMode?.trim() || null);
    if (desiredMode) {
      const modeOpt = findConfigOption(configOptions, "mode");
      const modeRes = resolveModeOption(modeOpt, sessionModes, desiredMode, req.cli);
      if (modeRes.transport === "config_option") {
        if (modeRes.currentValue !== modeRes.value) {
          await setOption(modeRes.configId, modeRes.value);
        }
      } else if (modeRes.transport === "set_mode") {
        if (modeRes.currentModeId !== modeRes.modeId) {
          try {
            await agent.request("session/set_mode", { sessionId, modeId: modeRes.modeId });
          } catch (err) {
            req.onEvent({
              type: "log",
              log: makeLog("warn", `session/set_mode=${modeRes.modeId} failed: ${errMsg(err)}`),
            });
          }
        }
      } else if (modeRes.warning && permissionMode !== "readOnly") {
        req.onEvent({ type: "log", log: makeLog("warn", modeRes.warning) });
      }
    }

    const initialModelOpt = findConfigOption(configOptions, "model");
    const initialThoughtOpt = findConfigOption(configOptions, "thought_level");
    let effectiveModelId: string | null =
      readOptionString(initialModelOpt) ?? (sessionModels?.currentModelId?.trim() || null);
    let effectiveThinkingLevel: import("@anna/shared").ThinkingLevel | null = normalizeThought(
      initialThoughtOpt?.currentValue,
    );

    if (!req.modelId && !req.thinkingLevel) {
      return { effectiveModelId, effectiveThinkingLevel };
    }

    const modelOpt = initialModelOpt;
    let impliedThinking: import("@anna/shared").ThinkingLevel | null = null;
    if (modelOpt) {
      const model = resolveModelOption(modelOpt, req.modelId);
      impliedThinking = model.impliedThinking;
      if (model.warning) req.onEvent({ type: "log", log: makeLog("warn", model.warning) });
      if (model.value && modelOpt.currentValue !== model.value) {
        const applied = await setOption(modelOpt.id, model.value);
        const refreshed = readOptionString(findConfigOption(configOptions, "model"));
        effectiveModelId = applied ? (refreshed ?? model.value) : refreshed;
      } else {
        effectiveModelId = readOptionString(modelOpt);
      }
    } else if (req.modelId?.trim() && Array.isArray(sessionModels?.availableModels) && sessionModels.availableModels.length > 0) {
      // Fallback for ACP agents that expose `models.availableModels` + `session/set_model` without a `configOptions` model entry.
      const syntheticOpt: AcpConfigOptionLike = {
        id: "model",
        category: "model",
        currentValue: sessionModels.currentModelId ?? undefined,
        options: sessionModels.availableModels
          .filter((m) => typeof m.modelId === "string" && m.modelId.trim())
          .map((m) => ({ value: m.modelId!.trim(), name: m.name?.trim() || m.modelId!.trim() })),
      };
      const model = resolveModelOption(syntheticOpt, req.modelId);
      impliedThinking = model.impliedThinking;
      if (model.warning) req.onEvent({ type: "log", log: makeLog("warn", model.warning) });
      if (model.value && sessionModels.currentModelId !== model.value) {
        try {
          await agent.request("session/set_model", { sessionId, modelId: model.value });
          effectiveModelId = model.value;
        } catch (err) {
          req.onEvent({ type: "log", log: makeLog("warn", `session/set_model=${model.value} failed: ${errMsg(err)}`) });
          effectiveModelId = sessionModels.currentModelId?.trim() || null;
        }
      } else if (model.value) {
        effectiveModelId = model.value;
      } else {
        effectiveModelId = sessionModels.currentModelId?.trim() || null;
      }
    } else if (req.modelId?.trim()) {
      req.onEvent({
        type: "log",
        log: makeLog("warn", `agent exposes no model option; keeping default (wanted ${req.modelId.trim()})`),
      });
      effectiveModelId = sessionModels?.currentModelId?.trim() || null;
    }

    const level = req.thinkingLevel ?? impliedThinking;
    // Re-read after the model switch: thinking levels are per-model (some models expose none).
    const thoughtOpt = findConfigOption(configOptions, "thought_level");
    const thinking = resolveThinkingOption(thoughtOpt, level);
    if (thinking.warning) req.onEvent({ type: "log", log: makeLog("warn", thinking.warning) });
    if (thinking.value && thoughtOpt && thoughtOpt.currentValue !== thinking.value) {
      const applied = await setOption(thoughtOpt.id, thinking.value);
      const refreshedThought = normalizeThought(findConfigOption(configOptions, "thought_level")?.currentValue);
      effectiveThinkingLevel = applied
        ? (refreshedThought ?? normalizeThought(thinking.value) ?? level ?? null)
        : refreshedThought;
    } else {
      effectiveThinkingLevel = normalizeThought(thoughtOpt?.currentValue);
    }
    const curModelLog = effectiveModelId ?? "-";
    const curThoughtLog = String(findConfigOption(configOptions, "thought_level")?.currentValue ?? "-");
    req.onEvent({ type: "log", log: makeLog("acp", `model=${curModelLog} thinking=${curThoughtLog}`) });
    return { effectiveModelId, effectiveThinkingLevel };
  }
}

interface RunOnAgentOutcome {
  result: AgentTurnResult;
  streamedText: string;
  completedToolCallsCount: number;
  evict: boolean;
  evictReason?: string;
  disconnect?: AcpDisconnectClassification;
}

class AbortedTurn extends Error {
  constructor() {
    super("aborted");
  }
}

class HandoffGraceSettled extends Error {
  constructor() {
    super("post-handoff grace settled");
  }
}

class PostReplyIdleSettled extends Error {
  constructor() {
    super("post-reply orphan background task silence settled");
  }
}

class ProcessExitedDuringTurn extends Error {
  public readonly code: number;
  constructor(code: number) {
    super(`ACP process exited with code ${code}`);
    this.code = code;
  }
}

function errMsg(err: unknown): string {
  if (err && typeof err === "object") {
    const e = err as { message?: unknown; code?: unknown };
    const msg = typeof e.message === "string" ? e.message : JSON.stringify(err);
    return typeof e.code === "number" ? `${msg} (${e.code})` : msg;
  }
  return String(err);
}
