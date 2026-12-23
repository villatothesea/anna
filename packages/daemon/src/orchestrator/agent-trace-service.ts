/**
 * Live agent execution trace (thinking summaries / tool calls) → `agent_traces` audit trail.
 *
 * Per turn: `chat.activity` (start / end) + one `chat.trace` per step update. Both are BROADCAST-ONLY
 * (`seqId: 0`, never journaled — the journal seq does not advance); the durable copy lives in the
 * `agent_traces` / `agent_turns` tables (RPC `audit.list` / `audit.stats`) and, compacted, on the
 * reply message's `meta.trace`. Recording is best-effort: a trace failure never breaks a turn.
 */
import type {
  AgentTraceItemDTO,
  AgentTraceScopeDTO,
  AgentTokenUsageDTO,
  AgentTurnStatus,
  AgentTurnSummaryDTO,
  AnnaServerEvent,
  AuditStatsDTO,
  AuditStatsFilterDTO,
  CliDriverId,
} from "@anna/shared";
import { computeCacheHitPct, isAgentTurnActivelyRunning } from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";
import { hasActiveAuditStatsFilter, type AgentTraceRepo } from "../db/repos/agent-trace.repo.ts";
import type { AgentTraceStep } from "../harness/driver.interface.ts";
import { capTraceStep } from "../harness/trace-extract.ts";

/** Max steps kept in memory per turn (newest kept) for summary counting. */
export const META_TRACE_MAX_STEPS = 100;
/** Batch flush interval for `agent_traces` SQLite upserts (coalesces rapid streaming trace writes). */
export const TRACE_BATCH_FLUSH_MS = 33;

export type TraceStepObserver = (scope: AgentTraceScopeDTO, item: AgentTraceItemDTO) => void;
export type TraceFinishObserver = (scope: AgentTraceScopeDTO) => void;

export class AgentTraceService {
  private readonly journal: EventJournal;
  private readonly repo: AgentTraceRepo;
  private readonly running = new Map<string, AgentTurnTrace>();
  private readonly stepObservers = new Set<TraceStepObserver>();
  private readonly finishObservers = new Set<TraceFinishObserver>();
  private readonly turnEndedListeners = new Set<(summary: AgentTurnSummaryDTO) => void>();
  private readonly pendingItemWrites = new Map<
    string,
    { scope: AgentTraceScopeDTO; item: AgentTraceItemDTO }
  >();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly flushIntervalMs: number;

  constructor(journal: EventJournal, repo: AgentTraceRepo, flushIntervalMs = TRACE_BATCH_FLUSH_MS) {
    this.journal = journal;
    this.repo = repo;
    this.flushIntervalMs = Math.max(0, flushIntervalMs);
  }

  public onStep(observer: TraceStepObserver): () => void {
    this.stepObservers.add(observer);
    return () => this.stepObservers.delete(observer);
  }

  public onTurnFinish(observer: TraceFinishObserver): () => void {
    this.finishObservers.add(observer);
    return () => this.finishObservers.delete(observer);
  }

  public startTurn(input: {
    turnId: string;
    scope: AgentTraceScopeDTO;
    cli: CliDriverId;
    /** Model actually requested for the turn (null/absent = CLI default). */
    modelId?: string | null;
  }): AgentTurnTrace {
    const turn = new AgentTurnTrace(this, input.turnId, input.scope, input.cli, input.modelId ?? null);
    this.running.set(input.turnId, turn);
    this.persistTurn(turn.summary());
    this.broadcastActivity(turn.summary());
    return turn;
  }

  /** Turns started by THIS daemon process that have not ended yet (strictly alive & unterminated). */
  public runningTurns(): AgentTurnSummaryDTO[] {
    return [...this.running.values()]
      .map((t) => t.summary())
      .filter((s) => isAgentTurnActivelyRunning(s));
  }

  /**
   * Force-settles every running turn belonging to `scope` (e.g. when the underlying CLI process
   * or abort controller has already exited, or when queue cancellation detects no live turn).
   * Returns how many dangling running turns were settled.
   */
  public endTurnsForScope(
    scope: Pick<AgentTraceScopeDTO, "kind" | "id">,
    status: Exclude<AgentTurnStatus, "running">,
    meta?: { stopReason?: string | null; exitCode?: number | null },
  ): number {
    let closed = 0;
    for (const turn of [...this.running.values()]) {
      const match =
        turn.scope.kind === scope.kind && (scope.kind === "anna" || turn.scope.id === scope.id);
      if (match) {
        turn.end(status, meta);
        closed += 1;
      }
    }
    return closed;
  }

  /** True if at least one active turn is currently running on `cli`. */
  public hasRunningTurnForCli(cli: CliDriverId): boolean {
    for (const turn of this.running.values()) {
      if (turn.cli === cli) return true;
    }
    return false;
  }

  /** Subscribe to turn-end events (invoked after the turn is removed from `running`). */
  public onTurnEnded(listener: (summary: AgentTurnSummaryDTO) => void): () => void {
    this.turnEndedListeners.add(listener);
    return () => {
      this.turnEndedListeners.delete(listener);
    };
  }

  public stats(filter?: AuditStatsFilterDTO): AuditStatsDTO {
    this.flushPendingItems();
    const filtered = hasActiveAuditStatsFilter(filter);
    const base = filtered ? null : this.repo.stats();
    let usage: ReturnType<AgentTraceRepo["usageStats"]> | null = null;
    try {
      usage = this.repo.usageStats(filter);
    } catch {
      // best-effort: telemetry never breaks the RPC
    }
    return {
      runningTurns: this.runningTurns(),
      totalTurns: base ? base.totalTurns : (usage?.overall.turns ?? 0),
      totalToolCalls: base ? base.totalToolCalls : (usage?.overall.toolCalls ?? 0),
      lastTurnDurationMs: base ? base.lastTurnDurationMs : (usage?.lastTurnDurationMs ?? null),
      ...(usage
        ? {
            usageTotals: usage.overall.usage,
            cacheHitPct: usage.overall.cacheHitPct,
            lastTurnCacheHitPct: usage.lastTurnCacheHitPct,
            overall: usage.overall,
            byCli: usage.byCli,
            byModel: usage.byModel,
            byScope: usage.byScope,
            byProject: usage.byProject,
            availableModels: usage.availableModels,
            availableClis: usage.availableClis,
          }
        : {}),
    };
  }

  /** Flushes all buffered trace step writes to SQLite inside a single transaction. */
  public flushPendingItems(): number {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.pendingItemWrites.size === 0) return 0;
    const batch = [...this.pendingItemWrites.values()];
    this.pendingItemWrites.clear();
    try {
      this.repo.upsertItemsBatch(batch);
    } catch {
      // audit persistence is best-effort
    }
    return batch.length;
  }

  private schedulePendingFlush(): void {
    if (this.flushIntervalMs === 0) {
      this.flushPendingItems();
      return;
    }
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushPendingItems();
    }, this.flushIntervalMs);
    this.flushTimer.unref?.();
  }

  /** @internal */
  public recordItem(turn: AgentTurnTrace, item: AgentTraceItemDTO): void {
    this.pendingItemWrites.set(`${item.turnId}:${item.id}`, { scope: turn.scope, item });
    this.schedulePendingFlush();
    for (const obs of this.stepObservers) {
      try {
        obs(turn.scope, item);
      } catch {
        // isolate observer failures
      }
    }
    this.broadcast({
      seqId: 0,
      transient: true,
      ts: Date.now(),
      type: "chat.trace",
      ...(turn.scope.projectId ? { projectId: turn.scope.projectId } : {}),
      ...(turn.scope.kind === "subagent" ? { subAgentId: turn.scope.id } : {}),
      payload: { scope: turn.scope, item },
    });
  }

  /** @internal */
  public finishTurn(turn: AgentTurnTrace): void {
    this.running.delete(turn.turnId);
    this.flushPendingItems();
    for (const obs of this.finishObservers) {
      try {
        obs(turn.scope);
      } catch {
        // isolate
      }
    }
    const summary = turn.summary();
    this.persistTurn(summary);
    this.broadcastActivity(summary);
    for (const listener of this.turnEndedListeners) {
      try {
        listener(summary);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  private persistTurn(summary: AgentTurnSummaryDTO): void {
    try {
      this.repo.upsertTurn(summary);
    } catch {
      // best-effort
    }
  }

  private broadcastActivity(summary: AgentTurnSummaryDTO): void {
    this.broadcast({
      seqId: 0,
      transient: true,
      ts: Date.now(),
      type: "chat.activity",
      ...(summary.scope.projectId ? { projectId: summary.scope.projectId } : {}),
      ...(summary.scope.kind === "subagent" ? { subAgentId: summary.scope.id } : {}),
      payload: { turn: summary },
    });
  }

  private broadcast(event: AnnaServerEvent): void {
    try {
      this.journal.broadcast(event);
    } catch {
      // isolate
    }
  }
}

export class AgentTurnTrace {
  public readonly turnId: string;
  public readonly scope: AgentTraceScopeDTO;
  public readonly cli: CliDriverId;
  public readonly startedAt = Date.now();
  private readonly owner: AgentTraceService;
  /** Insertion-ordered; a re-sent step (same id) replaces its earlier version in place. */
  private readonly steps = new Map<string, AgentTraceItemDTO>();
  private status: AgentTurnStatus = "running";
  private endedAt: number | null = null;
  private stopReason: string | null = null;
  private exitCode: number | null = null;
  public modelId: string | null;
  private usage: AgentTokenUsageDTO | null = null;

  constructor(
    owner: AgentTraceService,
    turnId: string,
    scope: AgentTraceScopeDTO,
    cli: CliDriverId,
    modelId: string | null = null,
  ) {
    this.owner = owner;
    this.turnId = turnId;
    this.scope = scope;
    this.cli = cli;
    this.modelId = modelId;
  }

  /** Updates the turn's effective modelId once reported by the driver (call before `end`). */
  public setModelId(modelId: string | null | undefined): void {
    if (this.ended) return;
    this.modelId = modelId?.trim() || null;
  }

  /** Native token usage reported by the driver (call before `end`). null = none reported. */
  public setUsage(usage: AgentTokenUsageDTO | null | undefined): void {
    if (this.ended) return;
    this.usage = usage ?? null;
  }

  public get ended(): boolean {
    return this.status !== "running";
  }

  /** The turn's steps so far (insertion order, latest version of each step). */
  public stepsSnapshot(): AgentTraceItemDTO[] {
    return [...this.steps.values()];
  }

  /** Records one driver step (size-capped, upserted, broadcast). Never throws. */
  public record(step: AgentTraceStep): void {
    if (this.ended) return;
    try {
      const item: AgentTraceItemDTO = { ...capTraceStep(step), turnId: this.turnId };
      this.steps.set(item.id, item);
      this.owner.recordItem(this, item);
    } catch {
      // best-effort
    }
  }

  public summary(): AgentTurnSummaryDTO {
    let toolCallCount = 0;
    for (const s of this.steps.values()) if (s.kind === "tool") toolCallCount++;
    return {
      turnId: this.turnId,
      scope: this.scope,
      cli: this.cli,
      startedAt: this.startedAt,
      endedAt: this.endedAt,
      status: this.status,
      stepCount: this.steps.size,
      toolCallCount,
      durationMs: this.endedAt === null ? null : Math.max(0, this.endedAt - this.startedAt),
      modelId: this.modelId,
      usage: this.usage,
      cacheHitPct: computeCacheHitPct(this.usage),
      stopReason: this.stopReason,
      exitCode: this.exitCode,
      processAlive: !this.ended,
    };
  }

  /**
   * Lightweight trace summary for the reply message's `meta` (`traceTurnId`, `traceStepCount`,
   * `traceToolCount`, `traceDurationMs`) — omits the heavy `meta.trace` step array so messages
   * stay compact in SQLite and over WebSocket; UI lazy-loads full steps via `audit.list({ turnId })`.
   */
  public metaPatch(): Record<string, unknown> | undefined {
    if (this.steps.size === 0) return undefined;
    let toolCount = 0;
    for (const s of this.steps.values()) {
      if (s.kind === "tool") toolCount += 1;
    }
    const durationMs =
      this.endedAt !== null
        ? Math.max(0, this.endedAt - this.startedAt)
        : Math.max(0, Date.now() - this.startedAt);
    return {
      traceTurnId: this.turnId,
      traceStepCount: this.steps.size,
      traceToolCount: toolCount,
      traceDurationMs: durationMs,
    };
  }

  /**
   * Ends the turn (idempotent): tool steps still `running` are finalized (`ok` for a successful turn,
   * otherwise `error`), real termination metadata (`stopReason`, `exitCode`, `processAlive: false`)
   * is recorded, the turn row is updated and `chat.activity` (end) is broadcast.
   */
  public end(
    status: Exclude<AgentTurnStatus, "running">,
    meta?: { stopReason?: string | null; exitCode?: number | null },
  ): void {
    if (this.ended) return;
    const now = Date.now();
    for (const s of [...this.steps.values()]) {
      if (s.kind === "tool" && s.status === "running") {
        this.record({
          ...s,
          status: status === "ok" ? "ok" : "error",
          durationMs: Math.max(0, now - s.ts),
          ...(s.result === undefined ? { result: status === "ok" ? "(no result reported)" : `(turn ${status})` } : {}),
        });
      }
    }
    this.status = status;
    this.endedAt = now;
    const rawStop = typeof meta?.stopReason === "string" ? meta.stopReason.trim() : "";
    this.stopReason =
      rawStop || (status === "ok" ? "end_turn" : status === "aborted" ? "cancelled" : "error");
    this.exitCode =
      typeof meta?.exitCode === "number" && Number.isFinite(meta.exitCode)
        ? meta.exitCode
        : status === "ok"
          ? 0
          : null;
    this.owner.finishTurn(this);
  }
}
