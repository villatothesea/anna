import {
  collectForkHandedOffParentIds,
  isForkHandoffSettled,
  resolveWorkerDisplayStatus,
} from "./briefing-state";
import type { AgentRole } from "./domain";

/**
 * Classifies an agent as a long-lived co-creation `companion` or an ANNA-dispatched `worker`.
 * The daemon-provided `agentRole` wins; older daemons that omit it fall back to
 * `bypassOrchestrator === true` ⇒ companion, everything else ⇒ worker.
 */
export function resolveAgentRole(agent: {
  agentRole?: AgentRole | null;
  bypassOrchestrator?: boolean;
}): AgentRole {
  if (agent.agentRole === "companion" || agent.agentRole === "worker") return agent.agentRole;
  return agent.bypassOrchestrator === true ? "companion" : "worker";
}

export type SidebarTierAgent = {
  agentRole?: AgentRole | null;
  bypassOrchestrator?: boolean;
  status?: string | null;
  verifyPassed?: boolean | null;
  isolationMode?: string | null;
  merged?: boolean;
  id?: string | null;
  checklist?: readonly { status?: string | null; archived?: boolean; archivedAt?: number | null }[] | null;
  archived?: boolean;
  parentSubAgentId?: string | null;
  lastErrorCategory?: string | null;
  lastError?: { category?: string | null } | null;
  discarded?: boolean;
};

/**
 * Whether a worker is idle on standby: not running, not failed (unless already settled via fork
 * handoff), and its checklist-derived display status (`resolveWorkerDisplayStatus`, shared with
 * the briefing board) is `waiting`. Review / queued / failed workers stay in the prominent tier.
 */
export function isStandbyWorker<T extends SidebarTierAgent>(
  agent: T,
  isActive: (a: T) => boolean,
  options?: { hasForkHandoff?: boolean },
): boolean {
  if (isActive(agent)) return false;
  const forkSettled = isForkHandoffSettled({
    ...agent,
    hasForkHandoff: options?.hasForkHandoff,
  });
  if (
    !forkSettled &&
    (agent.status === "failed" ||
      Boolean((agent.lastError?.category ?? agent.lastErrorCategory ?? "").trim()) ||
      (agent.verifyPassed === false && agent.isolationMode !== "direct"))
  ) {
    return false;
  }
  return resolveWorkerDisplayStatus({ ...agent, hasForkHandoff: options?.hasForkHandoff }) === "waiting";
}

export interface SidebarAgentTiers<T> {
  /** Companions — always pinned on top of the project, regardless of idle state. */
  companions: T[];
  /** Running / review / failed / queued workers — prominent tier. */
  activeWorkers: T[];
  /** Workers idle on standby — compact tier, foldable when the project has other rows. */
  standbyWorkers: T[];
}

/**
 * Splits an already priority-sorted sidebar agent list into companion / active-worker /
 * standby-worker tiers, preserving the incoming order inside each tier.
 */
export function partitionSidebarAgentTiers<T extends SidebarTierAgent>(
  agents: readonly T[],
  isActive: (a: T) => boolean,
  options?: { forkHandedOffIds?: ReadonlySet<string> },
): SidebarAgentTiers<T> {
  const forkHandedOffIds = options?.forkHandedOffIds ?? collectForkHandedOffParentIds(agents);
  const tiers: SidebarAgentTiers<T> = { companions: [], activeWorkers: [], standbyWorkers: [] };
  for (const a of agents) {
    if (resolveAgentRole(a) === "companion") tiers.companions.push(a);
    else if (
      isStandbyWorker(a, isActive, {
        hasForkHandoff: Boolean(a.id && forkHandedOffIds.has(a.id)),
      })
    ) {
      tiers.standbyWorkers.push(a);
    } else tiers.activeWorkers.push(a);
  }
  return tiers;
}

/** Flattened sidebar order: companions → active workers → standby workers. */
export function orderSidebarAgentsByTier<T>(tiers: SidebarAgentTiers<T>): T[] {
  return [...tiers.companions, ...tiers.activeWorkers, ...tiers.standbyWorkers];
}

/** Default minimum number of standby workers before folding them behind a one-click toggle (desktop & mobile unified). */
export const STANDBY_WORKER_FOLD_THRESHOLD = 1;

/**
 * Standby workers are foldable whenever at least `minStandbyCount` (default `1`) standby worker(s)
 * share the project with at least one companion or active worker — otherwise folding inside the
 * body would leave the expanded project body empty (all-standby projects fold at the project-card level instead).
 */
export function canFoldStandbyWorkers<T>(
  tiers: SidebarAgentTiers<T>,
  minStandbyCount: number = STANDBY_WORKER_FOLD_THRESHOLD,
): boolean {
  return (
    tiers.standbyWorkers.length >= Math.max(1, minStandbyCount) &&
    tiers.companions.length + tiers.activeWorkers.length > 0
  );
}

/**
 * Resolves whether the standby tier is currently folded. Defaults to folded when foldable;
 * an explicit user override wins, and a selected standby worker always forces it open so the
 * active conversation never disappears from the sidebar.
 */
export function isStandbyTierFolded<T extends { id: string }>(
  tiers: SidebarAgentTiers<T>,
  opts: { override?: boolean; selectedAgentId?: string | null; minStandbyCount?: number },
): boolean {
  if (!canFoldStandbyWorkers(tiers, opts.minStandbyCount)) return false;
  if (opts.selectedAgentId && tiers.standbyWorkers.some((a) => a.id === opts.selectedAgentId)) {
    return false;
  }
  return opts.override === undefined ? true : !opts.override;
}

/**
 * Resolves whether a project card in the workspace/sidebar tree should currently be expanded:
 * - Explicit user manual toggle (`override`) always takes immediate precedence.
 * - Otherwise expands automatically when the project has attention-requiring active work or
 *   when the user is currently viewing one of its visible agents, and collapses when all visible
 *   agents are idle/standby.
 */
export function resolveProjectExpandedState(params: {
  override: boolean | undefined;
  isAttentionActive: boolean;
  isViewingProjectAgent: boolean;
}): boolean {
  if (params.override !== undefined) return params.override;
  return params.isAttentionActive || params.isViewingProjectAgent;
}

/**
 * Reconciles manual project collapse overrides when a project transitions from all-standby (`false`)
 * to attention-active (`true`): clears any stale manual `false` collapse so newly active work
 * auto-expands, while preserving explicit manual `true` locks.
 */
export function reconcileProjectOpenOverrides(params: {
  overrides: Record<string, boolean>;
  prevActiveById: ReadonlyMap<string, boolean>;
  nextActiveById: ReadonlyMap<string, boolean>;
}): Record<string, boolean> {
  let next: Record<string, boolean> | null = null;
  for (const [projectId, isNowActive] of params.nextActiveById.entries()) {
    const wasActive = params.prevActiveById.get(projectId);
    if (wasActive === false && isNowActive && params.overrides[projectId] === false) {
      if (!next) next = { ...params.overrides };
      delete next[projectId];
    }
  }
  return next ?? params.overrides;
}
