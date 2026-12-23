import type {
  AgentLogItemDTO,
  AgentTokenUsageDTO,
  AgentTraceItemDTO,
  CliDriverId,
  CliPricingTableDTO,
  PermissionMode,
  ThinkingLevel,
} from "@anna/shared";
import type { AnnaPaths } from "../config/paths.ts";
import type { ProcessTreeRegistry } from "./win32-job.ts";

/**
 * One structured execution step (thinking summary / tool call / notice) as produced by a driver.
 * The orchestrator stamps the `turnId`, size-caps, persists (`agent_traces`) and broadcasts it.
 * A running tool step is re-emitted with the same `id` once it finishes.
 */
export type AgentTraceStep = Omit<AgentTraceItemDTO, "turnId">;

export interface AgentPermissionRequest {
  title: string;
  description: string;
  commandPreview?: string;
  rawToolInput?: unknown;
  trustFingerprint?: string;
}

export type AgentTurnEvent =
  | { type: "session_id"; sessionId: string }
  | { type: "delta"; text: string }
  | { type: "log"; log: AgentLogItemDTO }
  | { type: "trace"; item: AgentTraceStep }
  | { type: "cost"; costUsd: number }
  | { type: "activity"; source?: "stdout" | "stderr" | "thought" | "tool" };

export interface ExtraStdioMcpServer {
  transport?: "stdio";
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export interface ExtraRemoteMcpServer {
  transport: "http" | "sse";
  name: string;
  url: string;
  headers?: Record<string, string>;
}

export type ExtraMcpServerConfig = ExtraStdioMcpServer | ExtraRemoteMcpServer;

export interface AgentTurnRequest {
  cli: CliDriverId;
  executablePath: string;
  cwd: string;
  prompt: string;
  systemPrompt?: string;
  permissionMode?: PermissionMode;
  /** Configured model for this bot / agent (driver maps it safely; unknown ids fall back to the CLI default). */
  modelId?: string;
  /** Configured thinking / effort level for this bot / agent. */
  thinkingLevel?: ThinkingLevel;
  /** Configured CLI work mode (e.g. `code` / `work` / `plan` / `build`), applied natively by the driver when supported. */
  workMode?: string | null;
  /** User-configured transparent per-million-token pricing table (used by drivers & cost accounting). */
  cliPricing?: CliPricingTableDTO;
  externalSid?: string | null;
  forkFromSid?: string | null;
  mcpUrl?: string;
  mcpSessionToken?: string;
  /**
   * Name the ANNA MCP gateway is mounted under in the agent CLI (default `anna`). agy Workers use
   * `anna_worker` so their schema dir never overwrites the global ANNA one (`~/.gemini/antigravity-cli/mcp/anna/`).
   */
  annaMcpServerName?: string;
  /** Optional extra per-session MCP servers (e.g. FastSH scoped to the Worker worktree + bound external MCPs). */
  extraMcpServers?: ExtraMcpServerConfig[];
  /** Stable fingerprint of the active FastSH config for warm-session invalidation / idle reload. */
  fastshConfigHash?: string;
  /** Deterministic Skills catalog index hash used for lazy idle warm-session refresh. */
  skillsCatalogHash?: string;
  /**
   * Issues an MCP session token that stays valid for the life of a POOLED (warm) agent session.
   * The per-turn `mcpSessionToken` is revoked by the orchestrator when the turn ends, but a pooled
   * ACP session binds its MCP server (Bearer header) once at `session/new|load` — so the pool takes
   * one lease per pooled entry and releases (revokes) it on eviction. Absent → the turn is not pooled.
   */
  mcpSessionLease?: () => McpSessionLease;
  /**
   * When true, requires the ACP agent to actually establish an authenticated HTTP MCP connection to
   * `McpGateway` during the session; if the turn completes with zero MCP handshake requests on the
   * session token, the crippled tool-less process is immediately evicted and self-healed.
   */
  requireMcpHandshake?: boolean;
  /** Optional check for unpooled turns to verify whether `mcpSessionToken` connected to `McpGateway`. */
  verifyMcpConnected?: () => boolean;
  /**
   * Volatile state (project numbers, pending decisions, sub-agent matrix, costs). Drivers append it
   * AFTER the user input as `<state_update>` — only on a new session or when it changed since the last
   * state sent into that same session (see `turn-input.ts`). Never part of the system prompt.
   */
  stateUpdate?: string;
  /**
   * O-P0-2: Tail `<memory_delta>` block capturing mid-session global memory changes while the
   * session-start system prompt prefix stays frozen for Prefix KV-Cache stability.
   */
  memoryDelta?: string;
  /**
   * C-266 Memory V2: Tail `<memory_pack>` block carrying domain-routed L1 + focused L2 + L3 recall
   * (<= 2,000 tokens, SHA-256 deduplicated). NEVER enters `systemPrompt`, preserving Prefix KV-Cache.
   */
  memoryPack?: string;
  /**
   * Full un-deduplicated `<memory_pack>` fallback used ONLY if a CLI resume/load fails mid-turn
   * and the driver automatically starts a fresh session (`opts.newSession === true`), preventing
   * memory context loss when a deduplicated resume falls back to a brand-new session.
   */
  freshSessionMemoryPack?: string;
  /**
   * Compact `<recent_conversation_handoff>` built from SQLite. Drivers inject it ONLY when they really
   * start a new session (no usable sid, or resume/load failed and they fell back) — never on a
   * successful resume / warm reuse.
   */
  newSessionPreamble?: string;
  /**
   * Stable conversation scope (e.g. `anna:global`, `project:<id>`, `sub_agent:<id>`). Set by the
   * orchestrators for persistent conversations only (never for `sessionMode: "fresh"`): opts the turn
   * into the warm ACP session pool and keys the per-session state/system-prompt hashes.
   */
  sessionScopeKey?: string;
  env: Record<string, string>;
  rawLogPath: string;
  processGuardKey: string;
  paths: AnnaPaths;
  processRegistry: ProcessTreeRegistry;
  signal?: AbortSignal;
  /**
   * Optional hook allowing the driver to register a force-cancel callback that can bypass
   * soft-steer deferral and settle-timeout waits even after `signal.aborted` is already true
   * (since Web `AbortController.abort()` only dispatches once). Returns an unregister callback.
   */
  registerForceCancel?: (fn: () => void) => () => void;
  /**
   * Read-only beacon supplied by CommandBus for Worker turns: returns `true` once the Worker
   * has called `anna_submit_handoff` during the current turn. Used by ACP gentle-close recovery
   * (only after `usage_update` + 10s silence + zero active ANNA MCP tools).
   */
  hasTurnSubmittedHandoff?: () => boolean;
  onEvent: (event: AgentTurnEvent) => void;
  onPermissionRequest?: (req: AgentPermissionRequest) => Promise<boolean>;
}

export interface AgentTurnResult {
  text: string;
  externalSid: string | null;
  costUsd: number;
  exitCode: number;
  aborted: boolean;
  /** Real CLI/ACP stop reason (e.g. `"end_turn"`, `"cancelled"`, `"process_exit"`, `"max_tokens"`). */
  stopReason?: string | null;
  /** True when the driver started a brand-new agent session (incl. fallback after a failed resume). */
  startedNewSession?: boolean;
  /** True when `newSessionPreamble` was actually injected into this turn. */
  usedPreamble?: boolean;
  /** Native token usage reported by the CLI (null/absent = none reported; never estimated). */
  usage?: AgentTokenUsageDTO | null;
  /** Explicit driver / RPC / stream error captured even when partial text was already emitted. */
  streamError?: string | null;
  /** Effective model ID actually executed by the CLI (reported honestly; never silently swapped). */
  effectiveModelId?: string | null;
  /** Effective thinking/effort level actually executed by the CLI (null if stripped due to unsupported effort). */
  effectiveThinkingLevel?: ThinkingLevel | null;
}

export interface McpSessionLease {
  token: string;
  release: () => void;
  /** True while this lease token is still active in `McpGateway`. */
  isAlive?: () => boolean;
  /**
   * True once the ACP agent completed a real MCP `tools/list` with this token AFTER the latest
   * `markHandshakeStart()` (i.e. after the current `session/new|load`), not merely any earlier request.
   */
  hasConnected?: () => boolean;
  /** Marks the start of a `session/new|load` attach; `hasConnected` only counts traffic after it. */
  markHandshakeStart?: () => void;
}

export interface WarmSessionReloadResult {
  reloadedScopeKeys: string[];
  markedRunningScopeKeys: string[];
}

export interface AgentTurnDriver {
  readonly id: CliDriverId;
  runTurn(req: AgentTurnRequest): Promise<AgentTurnResult>;
  /** Evicts any warm pooled session for the given conversation scope (e.g. after 80k context distillation). */
  evictWarmSession?(scopeKey: string): Promise<void>;
  /** Returns the number of live warm pooled agent sessions (if any) and evicts dead/expired entries. */
  countHealthyWarmSessions?(): number;
  /**
   * Reconciles warm pooled sessions against a new FastSH config hash:
   * - Running scopes are NEVER interrupted; they are marked `pendingMcpReload` for next turn.
   * - Idle scopes with a stale hash are gracefully closed so next wake resumes (`session/load`) with updated MCP.
   */
  reloadStaleWarmSessions?(
    targetFastshHash: string,
    isScopeRunning: (scopeKey: string) => boolean,
    scopePrefix?: string,
  ): Promise<WarmSessionReloadResult>;
  /** Reconciles warm pooled sessions against a new Skills catalog hash without interrupting running turns. */
  reconcileSkillsCatalogHash?(
    targetSkillsCatalogHash: string,
    isScopeRunning: (scopeKey: string) => boolean,
    opts?: { forceReloadIdle?: boolean },
  ): Promise<WarmSessionReloadResult>;
  /** Releases long-lived resources (warm session pools). Called on daemon stop. */
  shutdown?(): Promise<void>;
}

export function formatLogTime(date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function makeLog(
  tag: AgentLogItemDTO["tag"],
  msg: string,
): AgentLogItemDTO {
  return { ts: formatLogTime(), tag, msg };
}
