import type { SubAgent } from "./types";

export interface ArchivableSubAgentLike {
  id: string;
  status: SubAgent["status"];
  merged: boolean;
  discarded?: boolean;
  archived?: boolean;
  archivedAt?: number | null;
  createdAt?: number;
  updatedAt?: number;
}

export interface ArchivableProjectLike {
  id: string;
  archived?: boolean;
  agents: readonly ArchivableSubAgentLike[];
}

export interface ProjectWaveState {
  activeIds: string[];
  doneIds: string[];
  waveStarterIds: string[];
}

export interface WaveSnapshot {
  /** Total unarchived active sub-agents across all active projects. */
  globalActiveCount: number;
  /** All unarchived completed sub-agent IDs across all active projects. */
  globalDoneIds: string[];
  /** Per-project wave summary keyed by project ID. */
  byProject: Record<string, ProjectWaveState>;
}

/**
 * True when a sub-agent has been explicitly archived (via server `archived` status,
 * persisted `archivedAt`, or local `briefingArchivedIds` fallback set).
 */
export function isSubAgentExplicitlyArchived(
  agent: Pick<ArchivableSubAgentLike, "id" | "archived" | "archivedAt"> | null | undefined,
  archivedIdSet?: ReadonlySet<string>,
): boolean {
  if (!agent) return false;
  return Boolean(
    agent.archived ||
      (typeof agent.archivedAt === "number" && agent.archivedAt > 0) ||
      archivedIdSet?.has(agent.id),
  );
}

/**
 * True when a sub-agent is completed (`ok` or `merged`), not discarded,
 * and NOT yet explicitly archived.
 */
export function isUnarchivedCompletedAgent(
  agent: ArchivableSubAgentLike,
  archivedIdSet?: ReadonlySet<string>,
): boolean {
  if (agent.discarded || agent.status === "discarded") return false;
  if (isSubAgentExplicitlyArchived(agent, archivedIdSet)) return false;
  return Boolean(agent.merged || agent.status === "ok");
}

/**
 * True when a sub-agent is still active / in-progress (`running`, `review`, `queued`, `waiting`),
 * not discarded, not completed, and not explicitly archived.
 */
export function isUnarchivedActiveAgent(
  agent: ArchivableSubAgentLike,
  archivedIdSet?: ReadonlySet<string>,
): boolean {
  if (agent.discarded || agent.status === "discarded") return false;
  if (isSubAgentExplicitlyArchived(agent, archivedIdSet)) return false;
  if (agent.merged || agent.status === "ok") return false;
  return true;
}

/**
 * True when a sub-agent represents a new-wave starting state (`running`, `queued`, `waiting`).
 */
export function isWaveStartingAgent(
  agent: ArchivableSubAgentLike,
  archivedIdSet?: ReadonlySet<string>,
): boolean {
  if (!isUnarchivedActiveAgent(agent, archivedIdSet)) return false;
  return agent.status === "running" || agent.status === "queued" || agent.status === "waiting";
}

/**
 * Collects EVERY unarchived completed sub-agent ID across all active projects —
 * including items temporarily hidden from the visible Task Checklist by time-window
 * (`CURRENT_BATCH_WINDOW_MS` / `STALE_DONE_ARCHIVE_MS`), active-plan, or project-collapse filters.
 *
 * Passing this full list to `archiveCompletedSubAgents` guarantees a single click on
 * "归档已完成" clears and persists all unarchived completed tasks at once, eliminating the
 * "peeling onion / whack-a-mole" resurfacing bug.
 */
export function collectAllUnarchivedCompletedAgentIds(
  projects: readonly ArchivableProjectLike[],
  archivedIdSet?: ReadonlySet<string>,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of projects) {
    if (p.archived) continue;
    for (const a of p.agents) {
      if (!a.id || seen.has(a.id)) continue;
      if (isUnarchivedCompletedAgent(a, archivedIdSet)) {
        seen.add(a.id);
        out.push(a.id);
      }
    }
  }
  return out;
}

export interface WaveIntervalItem {
  lane: "pending" | "running" | "review" | "done";
  source: "linked" | "agent" | "plan";
  createdAt?: number;
  updatedAt: number;
}

/**
 * Computes the earliest start timestamp (`createdAt`) of the current active wave,
 * expanding transitively across any `done` items whose execution overlapped the active wave
 * (`done.updatedAt >= waveStart`).
 *
 * Returns `null` when there are no active items or when active items lack `createdAt` metadata
 * (e.g., demo/legacy test fixtures), so caller falls back safely to recency-window partitioning.
 */
export function computeActiveWaveStartMs(
  nonExplicitItems: readonly WaveIntervalItem[],
): number | null {
  const active = nonExplicitItems.filter((it) => it.lane !== "done");
  if (active.length === 0) return null;
  if (!active.every((it) => typeof it.createdAt === "number" && it.createdAt > 0)) {
    return null;
  }

  let waveStart = active.reduce(
    (min, it) => (it.createdAt! < min ? it.createdAt! : min),
    active[0]!.createdAt!,
  );

  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const it of nonExplicitItems) {
      if (it.lane !== "done" || it.source !== "agent") continue;
      if (it.updatedAt > 0 && it.updatedAt >= waveStart) {
        const cAt = it.createdAt ?? 0;
        if (cAt > 0 && cAt < waveStart) {
          waveStart = cAt;
          expanded = true;
        }
      }
    }
  }

  return waveStart;
}

/**
 * Finds unarchived completed sub-agents that strictly finished before the current active wave
 * started (using server `createdAt` / `updatedAt` overlap intervals).
 *
 * Handles cold boot, reload, reconnect, and background wave starts so prior-wave done tasks are
 * persistently archived and never resurrect once the new wave completes.
 */
export function collectPriorWaveDoneAgentIds(
  projects: readonly ArchivableProjectLike[],
  archivedIdSet?: ReadonlySet<string>,
): string[] {
  const toArchive = new Set<string>();

  const toIntervalItem = (a: ArchivableSubAgentLike): WaveIntervalItem => ({
    lane: isUnarchivedCompletedAgent(a, archivedIdSet)
      ? "done"
      : a.status === "review"
        ? "review"
        : a.status === "running"
          ? "running"
          : "pending",
    source: "agent",
    createdAt: a.createdAt,
    updatedAt: a.updatedAt ?? 0,
  });

  // 1. Per-project prior-wave detection
  const allUnarchivedAgents: ArchivableSubAgentLike[] = [];
  for (const p of projects) {
    if (p.archived) continue;
    const unarchived = p.agents.filter(
      (a) =>
        !a.discarded &&
        a.status !== "discarded" &&
        !isSubAgentExplicitlyArchived(a, archivedIdSet),
    );
    allUnarchivedAgents.push(...unarchived);
    if (unarchived.length === 0) continue;

    const projWaveStart = computeActiveWaveStartMs(unarchived.map(toIntervalItem));
    if (projWaveStart !== null) {
      for (const a of unarchived) {
        if (
          isUnarchivedCompletedAgent(a, archivedIdSet) &&
          typeof a.updatedAt === "number" &&
          a.updatedAt > 0 &&
          a.updatedAt < projWaveStart
        ) {
          toArchive.add(a.id);
        }
      }
    }
  }

  // 2. Global cross-project prior-wave detection (when a settled project's wave finished strictly
  //    before a new active wave started across another project)
  if (allUnarchivedAgents.length > 0) {
    const globalWaveStart = computeActiveWaveStartMs(allUnarchivedAgents.map(toIntervalItem));
    if (globalWaveStart !== null) {
      for (const a of allUnarchivedAgents) {
        if (
          isUnarchivedCompletedAgent(a, archivedIdSet) &&
          typeof a.updatedAt === "number" &&
          a.updatedAt > 0 &&
          a.updatedAt < globalWaveStart
        ) {
          toArchive.add(a.id);
        }
      }
    }
  }

  return Array.from(toArchive);
}

/**
 * Extracts a lightweight snapshot of active vs unarchived-completed sub-agents per project
 * and globally for live wave-transition auto-archive detection.
 */
export function buildWaveSnapshot(
  projects: readonly ArchivableProjectLike[],
  archivedIdSet?: ReadonlySet<string>,
): WaveSnapshot {
  let globalActiveCount = 0;
  const globalDoneIds: string[] = [];
  const byProject: Record<string, ProjectWaveState> = {};

  for (const p of projects) {
    if (p.archived) continue;
    const activeIds: string[] = [];
    const doneIds: string[] = [];
    const waveStarterIds: string[] = [];
    for (const a of p.agents) {
      if (!a.id || a.discarded || a.status === "discarded") continue;
      if (isSubAgentExplicitlyArchived(a, archivedIdSet)) continue;
      if (a.merged || a.status === "ok") {
        doneIds.push(a.id);
        globalDoneIds.push(a.id);
      } else {
        activeIds.push(a.id);
        globalActiveCount += 1;
        if (a.status === "running" || a.status === "queued" || a.status === "waiting") {
          waveStarterIds.push(a.id);
        }
      }
    }
    byProject[p.id] = { activeIds, doneIds, waveStarterIds };
  }

  return { globalActiveCount, globalDoneIds, byProject };
}

/**
 * Detects a settled-wave -> new-wave transition between `prev` and `next` snapshots:
 * - While a wave is active or after all tasks in the current wave complete (no new wave yet),
 *   completed tasks stay visible in the Task Checklist (`[]` returned).
 * - The moment a new wave starts (new `running` / `queued` / `waiting` task arrives after
 *   either the project or the entire board had 0 active tasks and >=1 completed tasks),
 *   returns all prior-round unarchived completed agent IDs so they can be persistently archived.
 */
export function detectNewWaveAutoArchiveIds(
  prev: WaveSnapshot | null,
  next: WaveSnapshot,
): string[] {
  if (!prev) return [];
  const toArchive = new Set<string>();
  const nextDoneSet = new Set(next.globalDoneIds);

  const anyGlobalWaveStarter = Object.values(next.byProject).some(
    (ps) => ps.waveStarterIds.length > 0,
  );

  // 1. Global settled wave -> new wave started in any project
  if (prev.globalActiveCount === 0 && prev.globalDoneIds.length > 0 && anyGlobalWaveStarter) {
    for (const id of prev.globalDoneIds) {
      if (nextDoneSet.has(id)) toArchive.add(id);
    }
  }

  // 2. Per-project settled wave -> new wave started in that project (even if another project is busy)
  for (const [pid, nextProj] of Object.entries(next.byProject)) {
    const prevProj = prev.byProject[pid];
    if (!prevProj) continue;
    if (
      prevProj.activeIds.length === 0 &&
      prevProj.doneIds.length > 0 &&
      nextProj.waveStarterIds.length > 0
    ) {
      const nextProjDoneSet = new Set(nextProj.doneIds);
      for (const id of prevProj.doneIds) {
        if (nextProjDoneSet.has(id)) toArchive.add(id);
      }
    }
  }

  return Array.from(toArchive);
}
