/**
 * Shared single-source-of-truth project display ordering for LeftSidebar, Briefing V2
 * project slicer, and ChatView horizontal session slide direction.
 *
 * Ordering policy (C-063):
 * 1. Tier 1 — Running projects (projects with at least one active running Worker) are
 *    always pinned at the top, sorted ascending by their earliest running Worker's start
 *    timestamp (first-started first). Missing or equal timestamps fall back deterministically
 *    to the existing order (zero jitter / flicker).
 * 2. Tier 2 — Non-running projects strictly preserve the user's existing order:
 *    explicit manual drag `sortOrder` ascending when present, otherwise classic
 *    `pinned (pinnedAt DESC) -> attention-active (pendingCount DESC) -> idle` order.
 */

export interface ProjectDisplaySortAgentLike {
  id?: string | null;
  status?: string | null;
  discarded?: boolean;
  archived?: boolean;
  archivedAt?: number | null;
  merged?: boolean;
  createdAt?: number | null;
  updatedAt?: number | null;
  /** Optional explicit run-start timestamp (ms epoch) when available. */
  runningStartedAt?: number | null;
  startedAt?: number | null;
}

export interface ProjectDisplaySortItem {
  id: string;
  name?: string | null;
  pinned?: boolean;
  pinnedAt?: number | null;
  sortOrder?: number;
  agents?: readonly ProjectDisplaySortAgentLike[];
}

export interface RunningTurnTimeSource {
  scope?: { kind?: string | null; id?: string | null } | null;
  startedAt?: number | null;
  status?: string | null;
  endedAt?: number | null;
  stopReason?: string | null;
  exitCode?: number | null;
  processAlive?: boolean | null;
}

export interface RunningTaskCardTimeSource {
  subAgentId?: string | null;
  status?: string | null;
  createdAt?: number | null;
}

export interface ProjectRunningSummary {
  isRunning: boolean;
  runningCount: number;
  earliestStartedAt: number | null;
}

export interface SortProjectsForDisplayOptions<T extends ProjectDisplaySortItem> {
  /**
   * Whether a project is currently running (Tier 1).
   * When omitted, derives from `project.agents` using `isSubAgentActive` or default active status.
   */
  isRunning?: (project: T) => boolean;
  /**
   * Earliest start timestamp (ms epoch) among the project's running Workers.
   * Smaller (earlier) timestamps sort first. Null/undefined falls back deterministically.
   */
  runningStartedAt?: (project: T) => number | null | undefined;
  /**
   * Per-agent running predicate used when `isRunning` / `runningStartedAt` are not overridden.
   */
  isSubAgentActive?: (agent: ProjectDisplaySortAgentLike) => boolean;
  /**
   * Optional precomputed map of `subAgentId -> earliest running start timestamp (ms epoch)`.
   */
  runningStartedAtByAgentId?: ReadonlyMap<string, number>;
  /**
   * Optional non-running attention-active predicate (used only when no explicit `sortOrder`).
   */
  isBusyOrActive?: (project: T) => boolean;
  /**
   * Optional pending decision count for non-running tie-break when no explicit `sortOrder`.
   */
  pendingCount?: (project: T) => number;
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * Returns true if a sub-agent record is not discarded, archived, merged, or terminal `"ok"`.
 */
export function isSubAgentEligibleForRunning(agent: ProjectDisplaySortAgentLike): boolean {
  return !(
    agent.discarded ||
    agent.archived ||
    agent.archivedAt != null ||
    agent.merged ||
    agent.status === "ok" ||
    agent.status === "discarded"
  );
}

/**
 * Builds a lookup map `subAgentId -> earliest run-start timestamp (ms epoch)` from live
 * running turns (`auditStats().runningTurns`) and running round cards (`taskCards()`).
 * Running turn `startedAt` takes precedence over card `createdAt` so warm-reused workers
 * reflect the exact start of their current run.
 */
export function buildRunningStartedAtByAgentId(params: {
  runningTurns?: readonly RunningTurnTimeSource[] | null;
  taskCards?: readonly RunningTaskCardTimeSource[] | null;
}): Map<string, number> {
  const map = new Map<string, number>();

  if (Array.isArray(params.runningTurns)) {
    for (const turn of params.runningTurns) {
      if (!turn || turn.scope?.kind !== "subagent") continue;
      const agentId = typeof turn.scope.id === "string" ? turn.scope.id.trim() : "";
      if (!agentId) continue;
      if (turn.status !== "running") continue;
      if (turn.endedAt != null) continue;
      if (typeof turn.stopReason === "string" && turn.stopReason.trim().length > 0) continue;
      if (typeof turn.exitCode === "number") continue;
      if (turn.processAlive === false) continue;
      if (!isPositiveFiniteNumber(turn.startedAt)) continue;
      const prev = map.get(agentId);
      if (prev === undefined || turn.startedAt < prev) {
        map.set(agentId, turn.startedAt);
      }
    }
  }

  if (Array.isArray(params.taskCards)) {
    const cardMap = new Map<string, number>();
    for (const card of params.taskCards) {
      if (!card || card.status !== "running") continue;
      const agentId = typeof card.subAgentId === "string" ? card.subAgentId.trim() : "";
      if (!agentId || map.has(agentId)) continue;
      if (!isPositiveFiniteNumber(card.createdAt)) continue;
      const prev = cardMap.get(agentId);
      if (prev === undefined || card.createdAt < prev) {
        cardMap.set(agentId, card.createdAt);
      }
    }
    for (const [agentId, ts] of cardMap.entries()) {
      map.set(agentId, ts);
    }
  }

  return map;
}

/**
 * Resolves the most stable run-start timestamp (ms epoch) for a single running sub-agent:
 * 1. Live turn / running card lookup (`runningStartedAtByAgentId`)
 * 2. Explicit `runningStartedAt` / `startedAt` on the agent
 * 3. Stable `createdAt` on the agent
 * 4. Last-resort `updatedAt` on the agent (only when all stable timestamps are absent)
 */
export function resolveAgentRunningStartedAt(
  agent: ProjectDisplaySortAgentLike,
  runningStartedAtByAgentId?: ReadonlyMap<string, number>,
): number | null {
  const id = typeof agent.id === "string" ? agent.id : "";
  if (id && runningStartedAtByAgentId) {
    const mapped = runningStartedAtByAgentId.get(id);
    if (isPositiveFiniteNumber(mapped)) return mapped;
  }
  if (isPositiveFiniteNumber(agent.runningStartedAt)) return agent.runningStartedAt;
  if (isPositiveFiniteNumber(agent.startedAt)) return agent.startedAt;
  if (isPositiveFiniteNumber(agent.createdAt)) return agent.createdAt;
  if (isPositiveFiniteNumber(agent.updatedAt)) return agent.updatedAt;
  return null;
}

/**
 * Computes whether a project is actively running, how many running Workers it has,
 * and the earliest run-start timestamp across its running Workers.
 */
export function resolveProjectRunningSummary(
  project: Pick<ProjectDisplaySortItem, "agents">,
  opts?: {
    isSubAgentActive?: (agent: ProjectDisplaySortAgentLike) => boolean;
    runningStartedAtByAgentId?: ReadonlyMap<string, number>;
  },
): ProjectRunningSummary {
  const agents = project.agents;
  if (!Array.isArray(agents) || agents.length === 0) {
    return { isRunning: false, runningCount: 0, earliestStartedAt: null };
  }
  const activePred =
    opts?.isSubAgentActive ??
    ((a: ProjectDisplaySortAgentLike) => a.status === "running" || a.status === "queued");

  let runningCount = 0;
  let earliestStartedAt: number | null = null;
  for (const agent of agents) {
    if (!isSubAgentEligibleForRunning(agent)) continue;
    if (!activePred(agent)) continue;
    runningCount += 1;
    const startedAt = resolveAgentRunningStartedAt(agent, opts?.runningStartedAtByAgentId);
    if (startedAt !== null && (earliestStartedAt === null || startedAt < earliestStartedAt)) {
      earliestStartedAt = startedAt;
    }
  }
  return {
    isRunning: runningCount > 0,
    runningCount,
    earliestStartedAt,
  };
}

/**
 * Unified project display order shared across LeftSidebar, Briefing V2 project filter bar,
 * and session horizontal slide direction. Does not mutate the input array.
 */
export function sortProjectsForDisplay<T extends ProjectDisplaySortItem>(
  projects: readonly T[],
  opts: SortProjectsForDisplayOptions<T> = {},
): T[] {
  if (!Array.isArray(projects) || projects.length <= 1) {
    return Array.isArray(projects) ? [...projects] : [];
  }

  const indexOf = new Map<string, number>();
  projects.forEach((p, idx) => indexOf.set(p.id, idx));

  const hasExplicitOrder = projects.some((p) => isPositiveFiniteNumber(p.sortOrder));

  const summaryCache = new Map<string, ProjectRunningSummary>();
  const getSummary = (p: T): ProjectRunningSummary => {
    let cached = summaryCache.get(p.id);
    if (!cached) {
      cached = resolveProjectRunningSummary(p, {
        isSubAgentActive: opts.isSubAgentActive,
        runningStartedAtByAgentId: opts.runningStartedAtByAgentId,
      });
      summaryCache.set(p.id, cached);
    }
    return cached;
  };

  const isRunningFn = opts.isRunning ?? ((p: T) => getSummary(p).isRunning);
  const runningStartedAtFn =
    opts.runningStartedAt ?? ((p: T) => getSummary(p).earliestStartedAt);

  const compareExistingOrder = (a: T, b: T): number => {
    if (hasExplicitOrder) {
      const aOrder = isPositiveFiniteNumber(a.sortOrder) ? a.sortOrder : Number.MAX_SAFE_INTEGER;
      const bOrder = isPositiveFiniteNumber(b.sortOrder) ? b.sortOrder : Number.MAX_SAFE_INTEGER;
      if (aOrder !== bOrder) return aOrder - bOrder;
      return (indexOf.get(a.id) ?? 0) - (indexOf.get(b.id) ?? 0);
    }

    const tierOf = (p: T): number => {
      if (p.pinned) return 0;
      if (opts.isBusyOrActive?.(p)) return 1;
      return 2;
    };
    const tierA = tierOf(a);
    const tierB = tierOf(b);
    if (tierA !== tierB) return tierA - tierB;

    if (tierA === 0) {
      const aAt = typeof a.pinnedAt === "number" && Number.isFinite(a.pinnedAt) ? a.pinnedAt : 0;
      const bAt = typeof b.pinnedAt === "number" && Number.isFinite(b.pinnedAt) ? b.pinnedAt : 0;
      if (bAt !== aAt) return bAt - aAt;
      return (indexOf.get(a.id) ?? 0) - (indexOf.get(b.id) ?? 0);
    }

    if (tierA === 1) {
      const aPending = opts.pendingCount?.(a) ?? 0;
      const bPending = opts.pendingCount?.(b) ?? 0;
      if (bPending !== aPending) return bPending - aPending;
      return (indexOf.get(a.id) ?? 0) - (indexOf.get(b.id) ?? 0);
    }

    return (indexOf.get(a.id) ?? 0) - (indexOf.get(b.id) ?? 0);
  };

  const running: T[] = [];
  const nonRunning: T[] = [];
  const startOf = new Map<string, number>();

  for (const proj of projects) {
    if (isRunningFn(proj)) {
      running.push(proj);
      const ts = runningStartedAtFn(proj);
      startOf.set(proj.id, isPositiveFiniteNumber(ts) ? ts : Number.POSITIVE_INFINITY);
    } else {
      nonRunning.push(proj);
    }
  }

  running.sort((a, b) => {
    const aStart = startOf.get(a.id) ?? Number.POSITIVE_INFINITY;
    const bStart = startOf.get(b.id) ?? Number.POSITIVE_INFINITY;
    if (aStart !== bStart) return aStart - bStart;
    return compareExistingOrder(a, b);
  });

  nonRunning.sort(compareExistingOrder);

  return [...running, ...nonRunning];
}
