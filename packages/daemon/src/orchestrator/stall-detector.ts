/**
 * Heartbeat Inactivity Watchdog (liveness-aware, low-intervention).
 *
 * Silence alone is NOT proof of a hang: long builds / test runs / deep thinking / a blocking tool
 * call can legitimately produce no stdout for many minutes. The watchdog therefore classifies each
 * silent `running` Worker by real liveness before acting:
 *
 * - **orphan** — no live turn in CommandBus, or the tracked CLI process tree has fully exited:
 *   the row is a zombie `running` → fail after `orphanTimeoutMs` (default 180s).
 * - **alive, tool in flight** — the CLI is alive and a tool call is still running (build / test):
 *   gentle advisory after `warnAfterMs`, fail only after `toolHardTimeoutMs` (default 3h).
 * - **alive, idle** — the CLI is alive but silent with no running tool:
 *   gentle advisory after `warnAfterMs` (default 10min), fail after `hardTimeoutMs` (default 60min).
 *
 * The `onInactivityTimeout` handler is responsible for terminating the live turn + process tree
 * together with the `failed` transition (never "DB says failed while the CLI keeps running").
 * Never intervenes on normal CLI exits or diff-hash repeats.
 */
import type { EventJournal } from "../db/event-journal.ts";
import type { Repositories } from "../db/repos/index.ts";
import type { JobAccountingSnapshot } from "../harness/win32-job.ts";
import type { DecisionGate } from "./decision-gate.ts";

const DEFAULT_INACTIVITY_TIMEOUT_MS = 180_000;
const DEFAULT_ZERO_ACTIVE_PROCESS_TIMEOUT_MS = 30_000;
const DEFAULT_HANDOFF_GRACE_TIMEOUT_MS = 30_000;
const DEFAULT_TOOL_DEADLOCK_TIMEOUT_MS = 15 * 60_000;
const DEFAULT_ZOMBIE_IDLE_TIMEOUT_MS = 15 * 60_000;
const DEFAULT_WARN_AFTER_MS = 10 * 60_000;
const DEFAULT_HARD_TIMEOUT_MS = 60 * 60_000;
const DEFAULT_TOOL_HARD_TIMEOUT_MS = 3 * 60 * 60_000;
export const DEFAULT_STALL_NUDGE_AFTER_MS = 4 * 60_000;
export const DEFAULT_STALL_NUDGE_MAX_COUNT = 2;
export const DEFAULT_STALL_NUDGE_MAX_CPU_DEFER_MS = 15 * 60_000;
export const DEFAULT_STALL_NUDGE_CPU_DELTA_MS = 50;
const STALL_ADVISORY_THRESHOLD = 3;

/** Snapshot of cumulative process-tree CPU time for active-compute / compilation detection. */
export interface ProcessTreeCpuSample {
  /** Cumulative CPU time (ms) across the Worker process tree (monotonically non-decreasing). */
  totalCpuTimeMs: number;
  /** Live process count in the tree (optional; `0` means exited). */
  activeProcesses?: number | null;
}

/** Real-liveness probe wired by CommandBus (turn registry) + ProcessTreeRegistry (CLI pids + Win32 JobObject). */
export interface WorkerLivenessProbe {
  /** True when CommandBus holds a live (registered, not finished) turn for the Worker. */
  hasLiveTurn(subAgentId: string): boolean;
  /** True when the Worker's conversation has >= 1 tool call still in `running` state. */
  hasInProgressTool(subAgentId: string): boolean;
  /** `true` alive / `false` tracked pids all exited / `null` unknown (nothing tracked). */
  isProcessAlive(subAgentId: string): boolean | null;
  /** Optional Win32 JobObject process-tree accounting (CPU time + ActiveProcesses). */
  queryJobAccounting?(subAgentId: string): JobAccountingSnapshot | null;
  /**
   * Optional injectable process-tree CPU probe used by Stall Auto-Nudge before nudging/steering.
   * When omitted, StallDetector derives samples from `queryJobAccounting()` (`totalCpuTime100ns / 10_000`).
   */
  probeProcessTreeCpu?(
    subAgentId: string,
  ): Promise<ProcessTreeCpuSample | null> | ProcessTreeCpuSample | null;
  /** Optional handoff beacon: true when the active turn already submitted handoff. */
  hasSubmittedHandoff?(subAgentId: string): boolean;
  /** Optional lightweight worktree disk-activity fingerprint (mtime/size hash). */
  getDiskActivityToken?(subAgentId: string): string | null;
  /** Optional probe: true when a `stall_nudge` steer is currently queued/draining for this Worker. */
  hasPendingStallNudge?(subAgentId: string): boolean;
}

export interface InactivityPolicy {
  /** Silence threshold for orphan / dead-process `running` rows (legacy fallback when JobObject accounting unavailable). */
  orphanTimeoutMs: number;
  /** Fast convergence threshold when Win32 JobObject confirms `ActiveProcesses === 0` (default 30s). */
  zeroActiveProcessTimeoutMs: number;
  /** Gentle-close threshold when handoff was submitted but `end_turn` was never received (default 30s). */
  handoffGraceTimeoutMs: number;
  /** Continuous `0 stdout + 0 CPU + 0 disk` threshold for an active tool call to be diagnosed as `tool_deadlock` (default 15m). */
  toolDeadlockTimeoutMs: number;
  /** Continuous `0 stdout + 0 CPU + 0 disk` self-heal threshold for an idle live process with no tool in flight (default 15m). */
  zombieIdleTimeoutMs: number;
  /** Silence threshold for the single gentle advisory on a live-but-silent Worker. */
  warnAfterMs: number;
  /** Hard ceiling for a live Worker with no in-flight tool call. */
  hardTimeoutMs: number;
  /** Hard ceiling for a live Worker blocked inside a running tool call (long build / test). */
  toolHardTimeoutMs: number;
  /** Silence interval before sending each lightweight `steer` stall auto-nudge (default 4 min = 240_000ms). */
  stallNudgeAfterMs: number;
  /** Max consecutive stall nudges before escalating via high-priority Auto-Wake to ANNA (default 2; 0 disables). */
  stallNudgeMaxCount: number;
  /** Max total silence duration (ms) that active child-process CPU growth may defer stall nudges (default 15 min). */
  stallNudgeMaxCpuDeferMs: number;
  /** Minimum cumulative CPU time increase (ms) relative to baseline to classify child tree as actively computing (default 50ms). */
  stallNudgeCpuGrowthThresholdMs: number;
}

export type InactivityVerdictKind =
  | "orphan"
  | "process_exited"
  | "hard_timeout"
  | "tool_hard_timeout"
  | "tool_deadlock"
  | "handoff_missed_end_turn"
  | "zombie_idle";

export interface InactivityVerdict {
  kind: InactivityVerdictKind;
  silentMs: number;
  /** Human-readable reason used for `lastErrorMessage` or gentle-close log. */
  message: string;
}

export interface InactivityAdvisory {
  silentMs: number;
  toolInFlight: boolean;
}

export type StallNudgeAction =
  | {
      kind: "nudge" | "escalate";
      silentMs: number;
      /** For `"nudge"`, the 1-based attempt about to be sent (`1..maxNudges`); for `"escalate"`, total nudges already sent. */
      nudgeCount: number;
      maxNudges: number;
      activeProcesses: number | null;
      toolInFlight: boolean;
    }
  | {
      kind: "defer";
      silentMs: number;
      nudgeCount: number;
      maxNudges: number;
      activeProcesses: number | null;
      toolInFlight: boolean;
      /** Timestamp until which the next stall nudge check is deferred. */
      deferUntil: number;
      /** 1-based count of automatic CPU-active window extensions in this silence episode. */
      deferCount: number;
      /** Observed CPU time delta (ms) that triggered this deferral. */
      cpuDeltaMs: number;
    };

export type StallNudgeDeferAction = Extract<StallNudgeAction, { kind: "defer" }>;

export interface WorkerStallNudgeSnapshot {
  nudgeCount: number;
  lastNudgeAt: number;
  lastSubstantiveAt: number;
  escalated: boolean;
  /** Timestamp until which stall nudge is deferred due to active child-process CPU growth. */
  cpuDeferredUntil?: number;
  /** Count of automatic silence-window deferrals granted in this silence episode. */
  cpuDeferCount?: number;
}

function envMs(name: string): number | undefined {
  const raw = process.env[name];
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
}

function envNonNegInt(name: string): number | undefined {
  const raw = process.env[name];
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
}

export function resolveInactivityPolicy(
  orphanTimeoutMs = DEFAULT_INACTIVITY_TIMEOUT_MS,
  overrides?: Partial<InactivityPolicy>,
): InactivityPolicy {
  const warnAfterMs = overrides?.warnAfterMs ?? envMs("ANNA_WORKER_STALL_WARN_MS") ?? DEFAULT_WARN_AFTER_MS;
  const hardTimeoutMs = overrides?.hardTimeoutMs ?? envMs("ANNA_WORKER_STALL_HARD_MS") ?? DEFAULT_HARD_TIMEOUT_MS;
  const toolHardTimeoutMs =
    overrides?.toolHardTimeoutMs ?? envMs("ANNA_WORKER_STALL_TOOL_HARD_MS") ?? DEFAULT_TOOL_HARD_TIMEOUT_MS;
  const zeroActiveProcessTimeoutMs =
    overrides?.zeroActiveProcessTimeoutMs ??
    envMs("ANNA_WORKER_ZERO_ACTIVE_PROC_MS") ??
    DEFAULT_ZERO_ACTIVE_PROCESS_TIMEOUT_MS;
  const handoffGraceTimeoutMs =
    overrides?.handoffGraceTimeoutMs ??
    envMs("ANNA_WORKER_HANDOFF_GRACE_MS") ??
    DEFAULT_HANDOFF_GRACE_TIMEOUT_MS;
  const toolDeadlockTimeoutMs =
    overrides?.toolDeadlockTimeoutMs ??
    envMs("ANNA_WORKER_TOOL_DEADLOCK_MS") ??
    DEFAULT_TOOL_DEADLOCK_TIMEOUT_MS;
  const zombieIdleTimeoutMs =
    overrides?.zombieIdleTimeoutMs ??
    envMs("ANNA_WORKER_ZOMBIE_IDLE_MS") ??
    DEFAULT_ZOMBIE_IDLE_TIMEOUT_MS;
  const stallNudgeAfterMs =
    overrides?.stallNudgeAfterMs ??
    envMs("ANNA_WORKER_STALL_NUDGE_MS") ??
    DEFAULT_STALL_NUDGE_AFTER_MS;
  const stallNudgeMaxCount =
    overrides?.stallNudgeMaxCount !== undefined
      ? Math.max(0, Math.floor(overrides.stallNudgeMaxCount))
      : (envNonNegInt("ANNA_WORKER_STALL_NUDGE_MAX") ?? DEFAULT_STALL_NUDGE_MAX_COUNT);
  const stallNudgeMaxCpuDeferMs =
    overrides?.stallNudgeMaxCpuDeferMs !== undefined
      ? Math.max(stallNudgeAfterMs, Math.floor(overrides.stallNudgeMaxCpuDeferMs))
      : Math.max(
          stallNudgeAfterMs,
          envMs("ANNA_WORKER_STALL_NUDGE_MAX_DEFER_MS") ?? DEFAULT_STALL_NUDGE_MAX_CPU_DEFER_MS,
        );
  const stallNudgeCpuGrowthThresholdMs =
    overrides?.stallNudgeCpuGrowthThresholdMs !== undefined
      ? Math.max(1, Math.floor(overrides.stallNudgeCpuGrowthThresholdMs))
      : (envMs("ANNA_WORKER_STALL_CPU_DELTA_MS") ?? DEFAULT_STALL_NUDGE_CPU_DELTA_MS);
  return {
    orphanTimeoutMs: overrides?.orphanTimeoutMs ?? orphanTimeoutMs,
    zeroActiveProcessTimeoutMs,
    handoffGraceTimeoutMs,
    toolDeadlockTimeoutMs,
    zombieIdleTimeoutMs,
    warnAfterMs,
    hardTimeoutMs: Math.max(hardTimeoutMs, warnAfterMs),
    toolHardTimeoutMs: Math.max(toolHardTimeoutMs, hardTimeoutMs),
    stallNudgeAfterMs,
    stallNudgeMaxCount,
    stallNudgeMaxCpuDeferMs,
    stallNudgeCpuGrowthThresholdMs,
  };
}

/**
 * Pure two-tier stall probe evaluator for a live-but-silent `running` Worker:
 * - Tier 1 (`"nudge"`): after each `stallNudgeAfterMs` of silence while `nudgeCount < stallNudgeMaxCount`,
 *   send a lightweight `steer` probe without disturbing the main ANNA session.
 * - Tier 2 (`"escalate"`): once `stallNudgeMaxCount` nudges have been sent and another `stallNudgeAfterMs`
 *   elapses with zero new substantive output, escalate via high-priority Auto-Wake to ANNA (once per episode).
 *
 * Never triggers on dead/orphan processes or post-handoff turns (handled by `classifyWorkerInactivity`).
 */
export function evaluateStallNudge(input: {
  silentMs: number;
  now: number;
  hasLiveTurn: boolean;
  processAlive: boolean | null;
  activeProcesses: number | null;
  handoffSubmitted: boolean;
  toolInFlight: boolean;
  /** True when child process tree CPU time grew meaningfully relative to previous sample (e.g. Cargo/LTO build). */
  cpuActive?: boolean;
  /** Observed CPU delta (ms) for diagnostics when deferring. */
  cpuDeltaMs?: number;
  policy: Pick<InactivityPolicy, "stallNudgeAfterMs" | "stallNudgeMaxCount"> &
    Partial<Pick<InactivityPolicy, "stallNudgeMaxCpuDeferMs">>;
  state: Pick<
    WorkerStallNudgeSnapshot,
    "nudgeCount" | "lastNudgeAt" | "escalated" | "cpuDeferredUntil" | "cpuDeferCount"
  >;
}): StallNudgeAction | null {
  const { policy, state, silentMs, now } = input;
  if (policy.stallNudgeMaxCount <= 0 || policy.stallNudgeAfterMs <= 0) return null;
  if (!input.hasLiveTurn || input.processAlive === false || input.activeProcesses === 0) return null;
  if (input.handoffSubmitted) return null;
  if (state.escalated) return null;

  const maxCpuDeferMs = Math.max(
    policy.stallNudgeAfterMs,
    policy.stallNudgeMaxCpuDeferMs ?? DEFAULT_STALL_NUDGE_MAX_CPU_DEFER_MS,
  );
  if (
    typeof state.cpuDeferredUntil === "number" &&
    state.cpuDeferredUntil > 0 &&
    now < state.cpuDeferredUntil &&
    silentMs < maxCpuDeferMs
  ) {
    return null;
  }

  const elapsedSinceLastAction = state.lastNudgeAt > 0 ? Math.max(0, now - state.lastNudgeAt) : silentMs;
  if (silentMs < policy.stallNudgeAfterMs || elapsedSinceLastAction < policy.stallNudgeAfterMs) {
    return null;
  }

  // Child process tree is actively burning CPU (e.g. rustc / lld-link Fat-LTO) → defer window up to maxCpuDeferMs.
  if (input.cpuActive && silentMs < maxCpuDeferMs) {
    const silenceOriginAt = now - silentMs;
    const deferCeilingAt = silenceOriginAt + maxCpuDeferMs;
    const deferUntil = Math.min(now + policy.stallNudgeAfterMs, deferCeilingAt);
    return {
      kind: "defer",
      silentMs,
      nudgeCount: state.nudgeCount,
      maxNudges: policy.stallNudgeMaxCount,
      activeProcesses: input.activeProcesses,
      toolInFlight: input.toolInFlight,
      deferUntil,
      deferCount: (state.cpuDeferCount ?? 0) + 1,
      cpuDeltaMs: Math.max(0, Math.round(input.cpuDeltaMs ?? 0)),
    };
  }

  if (state.nudgeCount < policy.stallNudgeMaxCount) {
    return {
      kind: "nudge",
      silentMs,
      nudgeCount: state.nudgeCount + 1,
      maxNudges: policy.stallNudgeMaxCount,
      activeProcesses: input.activeProcesses,
      toolInFlight: input.toolInFlight,
    };
  }

  return {
    kind: "escalate",
    silentMs,
    nudgeCount: state.nudgeCount,
    maxNudges: policy.stallNudgeMaxCount,
    activeProcesses: input.activeProcesses,
    toolInFlight: input.toolInFlight,
  };
}

/**
 * Pure four-quadrant classification of one silent `running` Worker:
 * 1. Normal tool/compute wait (alive + CPU or disk activity, or below ceilings) → `null` / `"advise"`
 * 2. Completed but missed `end_turn` (`handoffSubmitted && !toolInFlight`) → `"handoff_missed_end_turn"` (gentle close)
 * 3. True tool deadlock (`toolInFlight && zeroActivityMs >= toolDeadlockTimeoutMs` [15m of 0 stdout + 0 CPU + 0 disk]) → `"tool_deadlock"`
 * 4. Orphan / zombie state (`!hasLiveTurn`, `processAlive === false`, `activeProcesses === 0` [30s], or `zombieIdleMs >= 15m`) → converge / self-heal
 */
export function classifyWorkerInactivity(input: {
  silentMs: number;
  hasLiveTurn: boolean;
  processAlive: boolean | null;
  toolInFlight: boolean;
  policy: InactivityPolicy;
  /** Optional Win32 JobObject active process count (`0` confirms entire process tree exited). */
  activeProcesses?: number | null;
  /** Optional handoff beacon: true when `anna_submit_handoff` already succeeded in this turn. */
  handoffSubmitted?: boolean;
  /** Continuous duration (ms) with 0 stdout + 0 CPU delta + 0 disk changes (only set when JobObject accounting is available). */
  zeroActivityMs?: number | null;
}): InactivityVerdict | "advise" | null {
  const { silentMs, policy } = input;
  const sec = Math.round(silentMs / 1000);

  // Quadrant 4a: No live turn in CommandBus
  if (!input.hasLiveTurn) {
    const threshold =
      input.activeProcesses === 0
        ? Math.min(policy.orphanTimeoutMs, policy.zeroActiveProcessTimeoutMs)
        : policy.orphanTimeoutMs;
    if (silentMs <= threshold) return null;
    return {
      kind: "orphan",
      silentMs,
      message: `Worker heartbeat inactivity timeout (no live turn; silent ${sec}s)`,
    };
  }

  // Quadrant 4b: Win32 JobObject confirms 0 active processes in the entire tree → 30s fast convergence
  if (input.activeProcesses === 0) {
    if (silentMs <= policy.zeroActiveProcessTimeoutMs) return null;
    if (input.handoffSubmitted) {
      return {
        kind: "handoff_missed_end_turn",
        silentMs,
        message: `Worker submitted handoff and process tree exited cleanly (ActiveProcesses=0; silent ${sec}s) → gentle close`,
      };
    }
    return {
      kind: "process_exited",
      silentMs,
      message: `Worker process tree exited without finishing the turn (ActiveProcesses=0; silent ${sec}s)`,
    };
  }

  // Quadrant 4c: Tracked PIDs all exited (non-JobObject fallback)
  if (input.processAlive === false) {
    if (silentMs <= policy.orphanTimeoutMs) return null;
    if (input.handoffSubmitted) {
      return {
        kind: "handoff_missed_end_turn",
        silentMs,
        message: `Worker submitted handoff and CLI exited without end_turn (silent ${sec}s) → gentle close`,
      };
    }
    return {
      kind: "process_exited",
      silentMs,
      message: `Worker heartbeat inactivity timeout (CLI process exited without finishing the turn; silent ${sec}s)`,
    };
  }

  // Quadrant 2: Completed (handoff already submitted) & no active tool, missed `end_turn` → gentle close
  if (input.handoffSubmitted && !input.toolInFlight && silentMs > policy.handoffGraceTimeoutMs) {
    return {
      kind: "handoff_missed_end_turn",
      silentMs,
      message: `Worker already submitted handoff and remained silent for ${sec}s without end_turn → gentle close`,
    };
  }

  // Quadrant 3: True tool deadlock (continuous 15min of 0 stdout + 0 CPU + 0 disk changes)
  if (
    input.toolInFlight &&
    typeof input.zeroActivityMs === "number" &&
    input.zeroActivityMs >= policy.toolDeadlockTimeoutMs
  ) {
    const deadMin = Math.round(input.zeroActivityMs / 60_000);
    return {
      kind: "tool_deadlock",
      silentMs,
      message: `tool_deadlock: 连续 ${deadMin} 分钟 0 stdout + 0 CPU + 0 磁盘变动（工具调用疑已死锁）`,
    };
  }

  // Quadrant 4d: Zombie idle process (no tool in flight, continuous 15min 0 stdout + 0 CPU + 0 disk)
  if (
    !input.toolInFlight &&
    typeof input.zeroActivityMs === "number" &&
    input.zeroActivityMs >= policy.zombieIdleTimeoutMs
  ) {
    const idleMin = Math.round(input.zeroActivityMs / 60_000);
    return {
      kind: "zombie_idle",
      silentMs,
      message: `Worker zombie_idle: 连续 ${idleMin} 分钟无工具调用且 0 stdout + 0 CPU + 0 磁盘变动`,
    };
  }

  // Quadrant 1: Normal tool/compute wait — hard ceilings & single gentle advisory
  const hardMs = input.toolInFlight ? policy.toolHardTimeoutMs : policy.hardTimeoutMs;
  if (silentMs > hardMs) {
    return {
      kind: input.toolInFlight ? "tool_hard_timeout" : "hard_timeout",
      silentMs,
      message: input.toolInFlight
        ? `Worker heartbeat inactivity timeout (tool call silent ${sec}s, exceeded ${Math.round(hardMs / 60_000)}min ceiling)`
        : `Worker heartbeat inactivity timeout (CLI alive but silent ${sec}s, exceeded ${Math.round(hardMs / 60_000)}min ceiling)`,
    };
  }
  if (silentMs > policy.warnAfterMs) return "advise";
  return null;
}

interface WorkerActivitySample {
  lastHeartbeatAt: number;
  lastCpuTime100ns: bigint;
  lastDiskToken: string | null;
  /** Timestamp when continuous `0 stdout + 0 CPU + 0 disk` began. */
  zeroActivitySince: number;
}

interface WorkerCpuProbeSample {
  lastHeartbeatAt: number;
  baselineCpuTimeMs: number;
  lastObservedCpuTimeMs: number;
  lastCpuActiveAt: number;
}

export class StallDetector {
  private readonly repos: Repositories;
  private readonly journal: EventJournal;
  private timer: ReturnType<typeof setInterval> | null = null;
  private onInactivityTimeout?: (subAgentId: string, verdict: InactivityVerdict) => Promise<void>;
  private onInactivityAdvisory?: (subAgentId: string, advisory: InactivityAdvisory) => void;
  private onStallNudge?: (
    subAgentId: string,
    action: Extract<StallNudgeAction, { kind: "nudge" | "escalate" }>,
  ) => Promise<boolean | void> | boolean | void;
  private onStallDefer?: (subAgentId: string, action: StallNudgeDeferAction) => void;
  private onStallEscalation?: (
    subAgentId: string,
    action: Extract<StallNudgeAction, { kind: "nudge" | "escalate" }>,
  ) => Promise<void> | void;
  private probe: WorkerLivenessProbe | null = null;
  private policyOverrides: Partial<InactivityPolicy> | undefined;
  /** Minimum interval between DB writes for a Worker's `last_heartbeat_at` column. */
  public static readonly HEARTBEAT_PERSIST_INTERVAL_MS = 5_000;
  /** subAgentId → `lastHeartbeatAt` already advised (one advisory per silence episode). */
  private readonly advisedEpisodes = new Map<string, number>();
  /** subAgentId → JobObject CPU + disk activity tracker for continuous zero-activity detection. */
  private readonly activitySamples = new Map<string, WorkerActivitySample>();
  /** subAgentId → process-tree CPU growth tracker for Stall Auto-Nudge build protection. */
  private readonly cpuProbeSamples = new Map<string, WorkerCpuProbeSample>();
  /** subAgentId → consecutive stall auto-nudge & escalation state (reset on any substantive output). */
  private readonly nudgeStates = new Map<string, WorkerStallNudgeSnapshot>();
  /** subAgentId → latest in-memory heartbeat timestamp (read directly by 15s patrol; 0 SQL per token). */
  private readonly lastHeartbeatByAgent = new Map<string, number>();
  /** subAgentId → timestamp last flushed to SQLite (throttled to every 5s + turn end). */
  private readonly lastPersistedHeartbeatByAgent = new Map<string, number>();

  constructor(
    repos: Repositories,
    journal: EventJournal,
    _decisionGate?: DecisionGate,
  ) {
    this.repos = repos;
    this.journal = journal;
  }

  public setInactivityHandler(fn: (subAgentId: string, verdict: InactivityVerdict) => Promise<void>): void {
    this.onInactivityTimeout = fn;
  }

  public setInactivityAdvisoryHandler(fn: (subAgentId: string, advisory: InactivityAdvisory) => void): void {
    this.onInactivityAdvisory = fn;
  }

  public setStallNudgeHandler(
    fn: (
      subAgentId: string,
      action: Extract<StallNudgeAction, { kind: "nudge" | "escalate" }>,
    ) => Promise<boolean | void> | boolean | void,
  ): void {
    this.onStallNudge = fn;
  }

  public setStallDeferHandler(fn: (subAgentId: string, action: StallNudgeDeferAction) => void): void {
    this.onStallDefer = fn;
  }

  public setStallEscalationHandler(
    fn: (
      subAgentId: string,
      action: Extract<StallNudgeAction, { kind: "nudge" | "escalate" }>,
    ) => Promise<void> | void,
  ): void {
    this.onStallEscalation = fn;
  }

  public getStallNudgeState(subAgentId: string): WorkerStallNudgeSnapshot | null {
    const st = this.nudgeStates.get(subAgentId);
    return st ? { ...st } : null;
  }

  public resetStallNudge(subAgentId: string): void {
    this.nudgeStates.delete(subAgentId);
    this.advisedEpisodes.delete(subAgentId);
    this.cpuProbeSamples.delete(subAgentId);
  }

  public setLivenessProbe(probe: WorkerLivenessProbe | null): void {
    this.probe = probe;
  }

  public setPolicyOverrides(overrides: Partial<InactivityPolicy> | undefined): void {
    this.policyOverrides = overrides;
  }

  public start(intervalMs = 15_000, timeoutMs = DEFAULT_INACTIVITY_TIMEOUT_MS): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick(timeoutMs);
    }, intervalMs);
    this.timer.unref?.();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Returns the latest known heartbeat (max of in-memory hot-path map and persisted DB value). */
  public getEffectiveHeartbeatAt(subAgentId: string, dbLastHeartbeatAt = 0): number {
    return Math.max(dbLastHeartbeatAt, this.lastHeartbeatByAgent.get(subAgentId) ?? 0);
  }

  private persistHeartbeatIfDue(subAgentId: string, now: number, forceFlush = false): void {
    const lastPersisted = this.lastPersistedHeartbeatByAgent.get(subAgentId) ?? 0;
    if (
      forceFlush ||
      lastPersisted === 0 ||
      now - lastPersisted >= StallDetector.HEARTBEAT_PERSIST_INTERVAL_MS
    ) {
      this.repos.subAgents.touchHeartbeat(subAgentId, now);
      this.lastPersistedHeartbeatByAgent.set(subAgentId, now);
    }
  }

  /**
   * Records substantive Worker activity (stdout/stderr delta, tool_call, thought, checklist/progress update),
   * updating in-memory `lastHeartbeatByAgent` and immediately clearing any consecutive stall-nudge count.
   * When `opts.throttled` is true (per-token stream hot path), SQLite persistence is throttled to 5s via
   * single-column UPDATE; otherwise persists immediately via the same 1-column statement.
   */
  public touchHeartbeat(
    subAgentId: string,
    opts?: { now?: number; forceFlush?: boolean; throttled?: boolean },
  ): void {
    const now = opts?.now ?? Date.now();
    const prev = this.lastHeartbeatByAgent.get(subAgentId) ?? 0;
    const effective = Math.max(prev, now);
    this.lastHeartbeatByAgent.set(subAgentId, effective);
    const shouldForce = opts?.forceFlush ?? !opts?.throttled;
    this.persistHeartbeatIfDue(subAgentId, effective, shouldForce);
    this.nudgeStates.delete(subAgentId);
    this.advisedEpisodes.delete(subAgentId);
    this.cpuProbeSamples.delete(subAgentId);
  }

  /**
   * Records passive Worker stream activity (non-substantive events) in memory with 5s throttled
   * single-column SQL persistence, without resetting stall-nudge counters.
   */
  public recordPassiveHeartbeat(
    subAgentId: string,
    opts?: { now?: number; forceFlush?: boolean },
  ): void {
    const now = opts?.now ?? Date.now();
    const prev = this.lastHeartbeatByAgent.get(subAgentId) ?? 0;
    const effective = Math.max(prev, now);
    this.lastHeartbeatByAgent.set(subAgentId, effective);
    this.persistHeartbeatIfDue(subAgentId, effective, Boolean(opts?.forceFlush));
  }

  /**
   * Flushes any unpersisted in-memory heartbeat to SQLite once (e.g. at turn end).
   */
  public flushHeartbeat(subAgentId: string, opts?: { now?: number; clearMemory?: boolean }): void {
    const memTs = this.lastHeartbeatByAgent.get(subAgentId) ?? 0;
    const targetTs = Math.max(memTs, opts?.now ?? 0);
    const lastPersisted = this.lastPersistedHeartbeatByAgent.get(subAgentId) ?? 0;
    if (targetTs > lastPersisted) {
      this.repos.subAgents.touchHeartbeat(subAgentId, targetTs);
      this.lastPersistedHeartbeatByAgent.set(subAgentId, targetTs);
    }
    if (opts?.clearMemory) {
      this.lastHeartbeatByAgent.delete(subAgentId);
      this.lastPersistedHeartbeatByAgent.delete(subAgentId);
    }
  }

  /**
   * Called after each non-network-interrupted turn finishes: compares sha256(git diff)
   * against the previous turn and updates the read-only `stallCount` hint.
   *
   * Never forces `status = "stalled"` and never raises blocking DecisionCards.
   */
  public recordTurnDiffHash(subAgentId: string, newDiffHash: string): {
    stalled: boolean;
    stallCount: number;
    advisory: boolean;
  } {
    const sa = this.repos.subAgents.getById(subAgentId);
    if (!sa) return { stalled: false, stallCount: 0, advisory: false };

    const unchanged = sa.lastDiffHash !== null && sa.lastDiffHash === newDiffHash;
    const nextStallCount = unchanged ? sa.stallCount + 1 : 0;
    const advisory = nextStallCount >= STALL_ADVISORY_THRESHOLD;

    const updated = this.repos.subAgents.update(subAgentId, {
      stallCount: nextStallCount,
      lastDiffHash: newDiffHash,
    });

    if (updated && advisory) {
      this.journal.append({
        type: "subagent.updated",
        projectId: updated.projectId,
        subAgentId: updated.id,
        payload: { subAgent: updated },
      });
    }

    return { stalled: false, stallCount: nextStallCount, advisory };
  }

  /**
   * Updates and returns continuous zero-activity duration (ms) when JobObject accounting is available.
   * Any stdout (`lastHeartbeatAt` advanced), CPU delta (`totalCpuTime100ns` increased), or disk token
   * change resets the continuous zero-activity clock.
   */
  private sampleZeroActivityMs(
    subAgentId: string,
    now: number,
    lastHeartbeatAt: number,
    accounting: JobAccountingSnapshot | null,
    diskToken: string | null,
  ): number | null {
    if (!accounting) {
      this.activitySamples.delete(subAgentId);
      return null;
    }
    const prev = this.activitySamples.get(subAgentId);
    if (!prev) {
      this.activitySamples.set(subAgentId, {
        lastHeartbeatAt,
        lastCpuTime100ns: accounting.totalCpuTime100ns,
        lastDiskToken: diskToken,
        zeroActivitySince: now,
      });
      return 0;
    }
    const stdoutMoved = lastHeartbeatAt !== prev.lastHeartbeatAt;
    const cpuMoved = accounting.totalCpuTime100ns > prev.lastCpuTime100ns;
    const diskMoved = diskToken !== null && prev.lastDiskToken !== null && diskToken !== prev.lastDiskToken;
    if (stdoutMoved || cpuMoved || diskMoved) {
      this.activitySamples.set(subAgentId, {
        lastHeartbeatAt,
        lastCpuTime100ns: accounting.totalCpuTime100ns,
        lastDiskToken: diskToken,
        zeroActivitySince: now,
      });
      return 0;
    }
    prev.lastCpuTime100ns = accounting.totalCpuTime100ns;
    if (diskToken !== null) prev.lastDiskToken = diskToken;
    return Math.max(0, now - prev.zeroActivitySince);
  }

  /**
   * Samples process-tree CPU time and determines whether substantive CPU growth occurred
   * relative to the previous baseline (protecting long compiles / Fat-LTO links from Stall Auto-Nudge).
   */
  private sampleProcessTreeCpuActivity(
    subAgentId: string,
    now: number,
    lastHeartbeatAt: number,
    sample: ProcessTreeCpuSample | null,
    policy: InactivityPolicy,
  ): { cpuActive: boolean; cpuDeltaMs: number; activeProcesses: number | null } {
    if (!sample || !Number.isFinite(sample.totalCpuTimeMs) || sample.totalCpuTimeMs < 0) {
      this.cpuProbeSamples.delete(subAgentId);
      return { cpuActive: false, cpuDeltaMs: 0, activeProcesses: sample?.activeProcesses ?? null };
    }
    const activeProcesses = sample.activeProcesses ?? null;
    if (activeProcesses === 0) {
      this.cpuProbeSamples.delete(subAgentId);
      return { cpuActive: false, cpuDeltaMs: 0, activeProcesses: 0 };
    }
    const prev = this.cpuProbeSamples.get(subAgentId);
    if (!prev || prev.lastHeartbeatAt !== lastHeartbeatAt || sample.totalCpuTimeMs < prev.baselineCpuTimeMs) {
      this.cpuProbeSamples.set(subAgentId, {
        lastHeartbeatAt,
        baselineCpuTimeMs: sample.totalCpuTimeMs,
        lastObservedCpuTimeMs: sample.totalCpuTimeMs,
        lastCpuActiveAt: 0,
      });
      return { cpuActive: false, cpuDeltaMs: 0, activeProcesses };
    }
    const deltaMs = sample.totalCpuTimeMs - prev.baselineCpuTimeMs;
    if (deltaMs >= policy.stallNudgeCpuGrowthThresholdMs) {
      prev.baselineCpuTimeMs = sample.totalCpuTimeMs;
      prev.lastObservedCpuTimeMs = sample.totalCpuTimeMs;
      prev.lastCpuActiveAt = now;
      return { cpuActive: true, cpuDeltaMs: deltaMs, activeProcesses };
    }
    prev.lastObservedCpuTimeMs = sample.totalCpuTimeMs;
    const recentWindowMs = Math.min(Math.floor(policy.stallNudgeAfterMs / 2), 60_000);
    const recentlyActive =
      prev.lastCpuActiveAt > 0 && recentWindowMs > 0 && now - prev.lastCpuActiveAt < recentWindowMs;
    return { cpuActive: recentlyActive, cpuDeltaMs: deltaMs, activeProcesses };
  }

  /**
   * Scans silent `running` Workers, classifies each by real liveness (including Win32 JobObject
   * CPU/ActiveProcesses + disk activity + handoff beacon) and triggers `onInactivityTimeout` only
   * for genuine hangs or gentle post-handoff closes.
   */
  public async checkInactivityNow(
    timeoutMs = DEFAULT_INACTIVITY_TIMEOUT_MS,
    options?: { now?: number },
  ): Promise<string[]> {
    if (!this.onInactivityTimeout && !this.onStallNudge && !this.onStallEscalation) return [];
    const policy = resolveInactivityPolicy(timeoutMs, this.policyOverrides);
    const now = options?.now ?? Date.now();
    const timedOut: string[] = [];
    const running = this.repos.subAgents.listByStatus(["running"]);
    const liveIds = new Set<string>();
    const minInterestingSilence = Math.min(
      policy.orphanTimeoutMs,
      policy.zeroActiveProcessTimeoutMs,
      policy.handoffGraceTimeoutMs,
      policy.warnAfterMs,
      policy.stallNudgeMaxCount > 0 ? policy.stallNudgeAfterMs : Number.POSITIVE_INFINITY,
    );
    for (const sa of running) {
      liveIds.add(sa.id);
      if (sa.takeoverActive) continue;
      const effectiveHeartbeatAt = this.getEffectiveHeartbeatAt(sa.id, sa.lastHeartbeatAt);
      // If substantive heartbeat moved forward (e.g. via output or direct update), clear nudge count immediately.
      const prevNudge = this.nudgeStates.get(sa.id);
      if (prevNudge && effectiveHeartbeatAt > prevNudge.lastSubstantiveAt) {
        this.nudgeStates.delete(sa.id);
      }
      let accounting: JobAccountingSnapshot | null = null;
      let diskToken: string | null = null;
      let cpuProbeRaw: ProcessTreeCpuSample | null = null;
      try {
        accounting = this.probe?.queryJobAccounting?.(sa.id) ?? null;
        diskToken = this.probe?.getDiskActivityToken?.(sa.id) ?? null;
        if (this.probe?.probeProcessTreeCpu) {
          cpuProbeRaw = (await this.probe.probeProcessTreeCpu(sa.id)) ?? null;
        } else if (accounting) {
          cpuProbeRaw = {
            totalCpuTimeMs: Number(accounting.totalCpuTime100ns) / 10_000,
            activeProcesses: accounting.activeProcesses,
          };
        }
      } catch {
        accounting = null;
        cpuProbeRaw = null;
      }
      // Sample on every tick so we have an accurate CPU/disk baseline even before silence thresholds trip.
      const zeroActivityMs = this.sampleZeroActivityMs(sa.id, now, effectiveHeartbeatAt, accounting, diskToken);
      const cpuActivity = this.sampleProcessTreeCpuActivity(
        sa.id,
        now,
        effectiveHeartbeatAt,
        cpuProbeRaw,
        policy,
      );
      const silentMs = Math.max(0, now - effectiveHeartbeatAt);
      if (silentMs < minInterestingSilence) continue;
      let hasLiveTurn = false;
      let processAlive: boolean | null = null;
      let toolInFlight = false;
      let handoffSubmitted = false;
      try {
        hasLiveTurn = this.probe?.hasLiveTurn(sa.id) ?? false;
        processAlive = this.probe?.isProcessAlive(sa.id) ?? null;
        toolInFlight = this.probe?.hasInProgressTool(sa.id) ?? false;
        handoffSubmitted = this.probe?.hasSubmittedHandoff?.(sa.id) ?? false;
      } catch {
        // Probe failure must never escalate into a kill: treat as alive + busy.
        hasLiveTurn = true;
        processAlive = null;
        toolInFlight = true;
      }
      const activeProcesses = accounting ? accounting.activeProcesses : cpuActivity.activeProcesses;
      const verdict = classifyWorkerInactivity({
        silentMs,
        hasLiveTurn,
        processAlive,
        toolInFlight,
        policy,
        activeProcesses,
        handoffSubmitted,
        zeroActivityMs,
      });
      if (verdict === "advise") {
        if (this.advisedEpisodes.get(sa.id) !== effectiveHeartbeatAt) {
          this.advisedEpisodes.set(sa.id, effectiveHeartbeatAt);
          try {
            this.onInactivityAdvisory?.(sa.id, { silentMs, toolInFlight });
          } catch {
            // advisory is best-effort
          }
        }
      }
      if (verdict === null || verdict === "advise") {
        // Alive-but-silent zone: evaluate Stall Auto-Nudge (Tier 1) & Escalation Auto-Wake (Tier 2).
        const curNudge: WorkerStallNudgeSnapshot = this.nudgeStates.get(sa.id) ?? {
          nudgeCount: 0,
          lastNudgeAt: 0,
          lastSubstantiveAt: effectiveHeartbeatAt,
          escalated: false,
        };
        const nudgeAction = evaluateStallNudge({
          silentMs,
          now,
          hasLiveTurn,
          processAlive,
          activeProcesses,
          handoffSubmitted,
          toolInFlight,
          cpuActive: cpuActivity.cpuActive,
          cpuDeltaMs: cpuActivity.cpuDeltaMs,
          policy,
          state: curNudge,
        });
        if (nudgeAction?.kind === "defer") {
          this.nudgeStates.set(sa.id, {
            ...curNudge,
            lastSubstantiveAt: effectiveHeartbeatAt,
            cpuDeferredUntil: nudgeAction.deferUntil,
            cpuDeferCount: nudgeAction.deferCount,
          });
          try {
            this.onStallDefer?.(sa.id, nudgeAction);
          } catch {
            // defer log is best-effort
          }
        } else if (nudgeAction?.kind === "nudge" && this.onStallNudge) {
          try {
            const sent = await this.onStallNudge(sa.id, nudgeAction);
            if (sent !== false) {
              this.nudgeStates.set(sa.id, {
                nudgeCount: nudgeAction.nudgeCount,
                lastNudgeAt: now,
                lastSubstantiveAt: effectiveHeartbeatAt,
                escalated: false,
                ...(curNudge.cpuDeferCount ? { cpuDeferCount: curNudge.cpuDeferCount } : {}),
              });
            }
          } catch {
            // stall nudge is best-effort; never crash watchdog loop
          }
        } else if (nudgeAction?.kind === "escalate" && this.onStallEscalation) {
          this.nudgeStates.set(sa.id, {
            nudgeCount: nudgeAction.nudgeCount,
            lastNudgeAt: curNudge.lastNudgeAt,
            lastSubstantiveAt: effectiveHeartbeatAt,
            escalated: true,
            ...(curNudge.cpuDeferCount ? { cpuDeferCount: curNudge.cpuDeferCount } : {}),
          });
          try {
            await this.onStallEscalation(sa.id, nudgeAction);
          } catch {
            // escalation is best-effort; never crash watchdog loop
          }
        }
        continue;
      }
      if (this.onInactivityTimeout) {
        timedOut.push(sa.id);
        this.nudgeStates.delete(sa.id);
        await this.onInactivityTimeout(sa.id, verdict);
      }
    }
    // Forget trackers of Workers that are no longer running (preserve nudge state briefly across steer-nudge drain).
    for (const id of this.advisedEpisodes.keys()) {
      if (!liveIds.has(id)) this.advisedEpisodes.delete(id);
    }
    for (const id of this.activitySamples.keys()) {
      if (!liveIds.has(id)) this.activitySamples.delete(id);
    }
    for (const id of this.cpuProbeSamples.keys()) {
      if (!liveIds.has(id)) this.cpuProbeSamples.delete(id);
    }
    for (const id of this.lastHeartbeatByAgent.keys()) {
      if (!liveIds.has(id)) {
        this.lastHeartbeatByAgent.delete(id);
        this.lastPersistedHeartbeatByAgent.delete(id);
      }
    }
    for (const [id, st] of this.nudgeStates.entries()) {
      if (!liveIds.has(id)) {
        const pendingNudge = this.probe?.hasPendingStallNudge?.(id) ?? false;
        if (!pendingNudge && now - st.lastNudgeAt >= 30_000) {
          this.nudgeStates.delete(id);
        }
      }
    }
    return timedOut;
  }

  private async tick(timeoutMs: number): Promise<void> {
    await this.checkInactivityNow(timeoutMs);
  }
}
