import type { BotGroup, Project, SubAgent } from "../client/types";
import {
  collectForkHandedOffParentIds,
  isForkHandoffSettled,
  resolveWorkerDisplayStatus,
} from "../../../../packages/shared/src/briefing-state";
import {
  buildRunningStartedAtByAgentId,
  isSubAgentEligibleForRunning,
  resolveProjectRunningSummary,
  sortProjectsForDisplay,
  type RunningTaskCardTimeSource,
  type RunningTurnTimeSource,
} from "../../../../packages/shared/src/project-order";

export {
  buildRunningStartedAtByAgentId,
  resolveProjectRunningSummary,
  sortProjectsForDisplay,
};

/** Sentinel group key for projects that do not belong to any custom group. */
export const UNGROUPED_SECTION_ID = "";

/** Minimum pointer displacement (px) before a project card press transitions into a drag. */
export const DRAG_THRESHOLD_PX = 5;

/** Vertical gap (px) between project cards inside a sidebar section. */
export const SIDEBAR_CARD_GAP = 8;

/** Fallback collapsed project card height (px) when a measurement is unavailable. */
export const COLLAPSED_PROJECT_CARD_FALLBACK_HEIGHT = 38;

/**
 * Native GPU transform transition for smooth sibling sliding displacement during drag.
 * 210ms `cubic-bezier(0.2, 0.8, 0.2, 1)` — crisp start, zero-overshoot settle.
 */
export const DRAG_SHIFT_TRANSITION = {
  transitionProperty: "transform",
  transitionDuration: 210,
  transitionTimingFunction: "cubic-bezier(0.2, 0.8, 0.2, 1)",
} as const;

export interface SidebarProjectSortOpts {
  isBusyOrActive: (p: Project) => boolean;
  runningSubAgentCount: (p: Project) => number;
  pendingCount: (p: Project) => number;
  /** Earliest start timestamp (ms epoch) among the project's running Workers (ascending). */
  runningStartedAt?: (p: Project) => number | null | undefined;
}

export interface DesktopProjectDisplayOrderStoreLike {
  activeProjects: () => Project[];
  isSubAgentActive: (agent: SubAgent) => boolean;
  projectPendingCount: (projectId: string) => number;
  auditStats: () => { runningTurns: readonly RunningTurnTimeSource[] };
  taskCards: () => readonly RunningTaskCardTimeSource[];
}

function hasProjectAttentionWork(
  project: Project,
  isSubAgentActive: (agent: SubAgent) => boolean,
  pendingCount: number,
): boolean {
  if (pendingCount > 0) return true;
  if (!project.agents || project.agents.length === 0) return false;
  const forkHandedOffIds = collectForkHandedOffParentIds(project.agents);
  return project.agents.some((agent) => {
    if (!isSubAgentEligibleForRunning(agent)) return false;
    if (isSubAgentActive(agent)) return true;
    const hasForkHandoff = forkHandedOffIds.has(agent.id);
    const forkSettled = isForkHandoffSettled({ ...agent, hasForkHandoff });
    const hasUnclearedError = Boolean(
      (agent.lastError?.category ?? agent.lastErrorCategory ?? "").trim(),
    );
    if (
      !forkSettled &&
      (agent.status === "failed" ||
        hasUnclearedError ||
        (agent.verifyPassed === false && agent.isolationMode !== "direct"))
    ) {
      return true;
    }
    const displayStatus = resolveWorkerDisplayStatus({ ...agent, hasForkHandoff });
    return displayStatus === "review" || (displayStatus !== "waiting" && !agent.merged && agent.status !== "ok");
  });
}

/**
 * Builds the canonical `SidebarProjectSortOpts` shared by LeftSidebar, BriefingV2Board,
 * and ChatView session slide ordering so every surface displays projects in the exact same order:
 * 1. Running projects pinned to top, sorted ascending by earliest running start timestamp.
 * 2. Non-running projects preserving existing order (manual drag `sortOrder` or pinned/active/idle).
 */
export function buildDesktopProjectSortOpts(params: {
  isSubAgentActive: (agent: SubAgent) => boolean;
  pendingCount: (projectId: string) => number;
  runningStartedAtByAgentId?: ReadonlyMap<string, number>;
}): SidebarProjectSortOpts {
  const { isSubAgentActive, pendingCount, runningStartedAtByAgentId } = params;
  return {
    isBusyOrActive: (p) => hasProjectAttentionWork(p, isSubAgentActive, pendingCount(p.id)),
    runningSubAgentCount: (p) =>
      resolveProjectRunningSummary(p, {
        isSubAgentActive: (a) => isSubAgentActive(a as SubAgent),
        runningStartedAtByAgentId,
      }).runningCount,
    runningStartedAt: (p) =>
      resolveProjectRunningSummary(p, {
        isSubAgentActive: (a) => isSubAgentActive(a as SubAgent),
        runningStartedAtByAgentId,
      }).earliestStartedAt,
    pendingCount: (p) => pendingCount(p.id),
  };
}

/**
 * Convenience single-source-of-truth project sorter consuming `AnnaStore`.
 */
export function sortDesktopProjectsFromStore(
  store: DesktopProjectDisplayOrderStoreLike,
  projects: readonly Project[] = store.activeProjects(),
): Project[] {
  const runningStartedAtByAgentId = buildRunningStartedAtByAgentId({
    runningTurns: store.auditStats().runningTurns,
    taskCards: store.taskCards(),
  });
  return sortProjectsInSection(
    projects,
    buildDesktopProjectSortOpts({
      isSubAgentActive: (a) => store.isSubAgentActive(a),
      pendingCount: (pid) => store.projectPendingCount(pid),
      runningStartedAtByAgentId,
    }),
  );
}

export interface GroupSectionPartition {
  groups: Array<{ group: BotGroup; projects: Project[] }>;
  ungrouped: Project[];
}

export interface MeasuredRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MeasuredCardRect extends MeasuredRect {
  groupId: string;
}

export interface MeasuredGroupZone extends MeasuredRect {
  collapsed: boolean;
}

export interface DragDropTarget {
  targetGroupId: string;
  targetIndex: number;
}

export interface DragDisplacementPlan {
  /** Per-project `translateY` offset (px) for smooth sibling sliding. */
  displacements: Record<string, number>;
  /** Extra bottom padding (px) on a non-empty cross-group target so shifted cards never clip. */
  crossGroupTargetPadding: Record<string, number>;
}

export interface ProjectReorderPatchItem {
  projectId: string;
  groupId: string | null;
  sortOrder: number;
}

/**
 * Normalizes a project's `groupId` against the currently existing custom groups.
 * Orphaned or empty group IDs safely map to `UNGROUPED_SECTION_ID` (`""`).
 */
export function normalizeProjectGroupId(
  groupId: string | null | undefined,
  validGroupIds: ReadonlySet<string>,
): string {
  const trimmed = typeof groupId === "string" ? groupId.trim() : "";
  if (!trimmed || !validGroupIds.has(trimmed)) {
    return UNGROUPED_SECTION_ID;
  }
  return trimmed;
}

/**
 * Orders projects within a sidebar section (or flat project list) via the unified
 * `sortProjectsForDisplay` single source of truth:
 * - Tier 1: Running projects (`runningSubAgentCount > 0`) pinned at top, ordered ascending
 *   by earliest running start timestamp (deterministic fallback to existing order on ties).
 * - Tier 2: Non-running projects preserve explicit manual drag `sortOrder` ascending when
 *   present, else classic `pinned (pinnedAt DESC) -> attention-active -> idle` order.
 */
export function sortProjectsInSection(
  list: readonly Project[],
  opts: SidebarProjectSortOpts,
): Project[] {
  return sortProjectsForDisplay(list, {
    isRunning: (p) => opts.runningSubAgentCount(p) > 0,
    runningStartedAt:
      opts.runningStartedAt ?? ((p) => resolveProjectRunningSummary(p).earliestStartedAt),
    isBusyOrActive: opts.isBusyOrActive,
    pendingCount: opts.pendingCount,
  });
}

/**
 * Partitions active projects into user-created custom groups + ungrouped fallback.
 * Never enforces hardcoded `dev / ops / daily` buckets.
 */
export function partitionProjectsByGroups(
  projects: readonly Project[],
  groups: readonly BotGroup[],
  sortOpts: SidebarProjectSortOpts,
): GroupSectionPartition {
  const orderedGroups = [...groups].sort((a, b) => {
    const aOrd = typeof a.sortOrder === "number" ? a.sortOrder : Number.MAX_SAFE_INTEGER;
    const bOrd = typeof b.sortOrder === "number" ? b.sortOrder : Number.MAX_SAFE_INTEGER;
    if (aOrd !== bOrd) return aOrd - bOrd;
    return 0;
  });

  const validGroupIds = new Set(orderedGroups.map((g) => g.id));
  const buckets = new Map<string, Project[]>();
  for (const g of orderedGroups) {
    buckets.set(g.id, []);
  }
  const ungroupedRaw: Project[] = [];

  for (const proj of projects) {
    const gid = normalizeProjectGroupId(proj.groupId, validGroupIds);
    if (gid === UNGROUPED_SECTION_ID) {
      ungroupedRaw.push(proj);
    } else {
      buckets.get(gid)?.push(proj);
    }
  }

  return {
    groups: orderedGroups.map((group) => ({
      group,
      projects: sortProjectsInSection(buckets.get(group.id) ?? [], sortOpts),
    })),
    ungrouped: sortProjectsInSection(ungroupedRaw, sortOpts),
  };
}

/**
 * Returns true once pointer movement exceeds the drag activation threshold (5px).
 */
export function exceedsDragThreshold(dx: number, dy: number, threshold = DRAG_THRESHOLD_PX): boolean {
  return Math.hypot(dx, dy) >= threshold;
}

/**
 * Resolves the target group and insertion index (among non-dragged siblings in that group)
 * from the floating ghost's vertical midpoint `cursorY`.
 */
export function computeDragDropTarget(params: {
  draggingProjectId: string;
  sourceGroupId: string;
  cursorY: number;
  groupOrder: readonly string[];
  groupZones: Readonly<Record<string, MeasuredGroupZone>>;
  cardRects: Readonly<Record<string, MeasuredCardRect>>;
  sectionProjectIds: Readonly<Record<string, readonly string[]>>;
}): DragDropTarget {
  const {
    draggingProjectId,
    sourceGroupId,
    cursorY,
    groupOrder,
    groupZones,
    cardRects,
    sectionProjectIds,
  } = params;

  const measuredGroups = groupOrder
    .map((id) => ({ id, zone: groupZones[id] }))
    .filter((entry): entry is { id: string; zone: MeasuredGroupZone } => Boolean(entry.zone));

  let targetGroupId = sourceGroupId;
  if (measuredGroups.length > 0) {
    // 1. Direct containment hit
    const directHit = measuredGroups.find(
      ({ zone }) => cursorY >= zone.y && cursorY <= zone.y + zone.height,
    );
    if (directHit) {
      targetGroupId = directHit.id;
    } else {
      // 2. Nearest group zone vertically (handles inter-group gaps and edges smoothly)
      let bestId = measuredGroups[0].id;
      let bestDist = Infinity;
      for (const { id, zone } of measuredGroups) {
        const dist =
          cursorY < zone.y
            ? zone.y - cursorY
            : cursorY > zone.y + zone.height
              ? cursorY - (zone.y + zone.height)
              : 0;
        if (dist < bestDist) {
          bestDist = dist;
          bestId = id;
        }
      }
      targetGroupId = bestId;
    }
  }

  const targetZone = groupZones[targetGroupId];
  const siblings = (sectionProjectIds[targetGroupId] ?? []).filter(
    (id) => id !== draggingProjectId,
  );

  if (targetZone?.collapsed || siblings.length === 0) {
    return { targetGroupId, targetIndex: 0 };
  }

  let targetIndex = 0;
  for (const siblingId of siblings) {
    const rect = cardRects[siblingId];
    if (!rect) continue;
    const midY = rect.y + rect.height / 2;
    if (cursorY > midY) {
      targetIndex += 1;
    }
  }

  return { targetGroupId, targetIndex };
}

/**
 * Computes per-card `translateY` displacements so sibling project cards smoothly slide
 * out of the way to reveal the exact landing slot during both intra-group and cross-group drags.
 */
export function computeCardDisplacements(params: {
  draggingProjectId: string;
  sourceGroupId: string;
  targetGroupId: string;
  targetIndex: number;
  slotPitch: number;
  sectionProjectIds: Readonly<Record<string, readonly string[]>>;
}): DragDisplacementPlan {
  const {
    draggingProjectId,
    sourceGroupId,
    targetGroupId,
    targetIndex,
    slotPitch,
    sectionProjectIds,
  } = params;

  const displacements: Record<string, number> = {};
  const crossGroupTargetPadding: Record<string, number> = {};
  const pitch = Math.max(0, Math.round(slotPitch));
  if (pitch === 0) {
    return { displacements, crossGroupTargetPadding };
  }

  const sourceList = sectionProjectIds[sourceGroupId] ?? [];
  const sourceIndex = sourceList.indexOf(draggingProjectId);

  if (targetGroupId === sourceGroupId) {
    if (sourceIndex < 0) {
      return { displacements, crossGroupTargetPadding };
    }
    const siblings = sourceList.filter((id) => id !== draggingProjectId);
    const clampedTarget = Math.max(0, Math.min(siblings.length, targetIndex));

    if (clampedTarget > sourceIndex) {
      for (let i = sourceIndex; i < clampedTarget; i++) {
        displacements[siblings[i]] = -pitch;
      }
    } else if (clampedTarget < sourceIndex) {
      for (let i = clampedTarget; i < sourceIndex; i++) {
        displacements[siblings[i]] = pitch;
      }
    }
    if (clampedTarget !== sourceIndex) {
      displacements[draggingProjectId] = (clampedTarget - sourceIndex) * pitch;
    }
    return { displacements, crossGroupTargetPadding };
  }

  // Cross-group drag:
  // 1. Close the vacated gap in the source group.
  if (sourceIndex >= 0) {
    for (let i = sourceIndex + 1; i < sourceList.length; i++) {
      displacements[sourceList[i]] = -pitch;
    }
  }

  // 2. Open a clear landing gap in the target group.
  const targetSiblings = (sectionProjectIds[targetGroupId] ?? []).filter(
    (id) => id !== draggingProjectId,
  );
  if (targetSiblings.length > 0) {
    const clampedTarget = Math.max(0, Math.min(targetSiblings.length, targetIndex));
    for (let i = clampedTarget; i < targetSiblings.length; i++) {
      displacements[targetSiblings[i]] = pitch;
    }
    crossGroupTargetPadding[targetGroupId] = pitch;
  }

  return { displacements, crossGroupTargetPadding };
}

/**
 * Builds the minimal atomic reorder patch (`groupId` + 1-based monotonic `sortOrder`)
 * to commit on drop. Returns an empty array when dropped back onto its original position.
 */
export function buildProjectReorderPatch(params: {
  draggingProjectId: string;
  sourceGroupId: string;
  targetGroupId: string;
  targetIndex: number;
  sectionProjectIds: Readonly<Record<string, readonly string[]>>;
}): ProjectReorderPatchItem[] {
  const {
    draggingProjectId,
    sourceGroupId,
    targetGroupId,
    targetIndex,
    sectionProjectIds,
  } = params;

  const sourceList = [...(sectionProjectIds[sourceGroupId] ?? [])];
  const sourceIndex = sourceList.indexOf(draggingProjectId);
  if (sourceIndex < 0) return [];

  if (sourceGroupId === targetGroupId) {
    const withoutDragged = sourceList.filter((id) => id !== draggingProjectId);
    const clampedTarget = Math.max(0, Math.min(withoutDragged.length, targetIndex));
    if (clampedTarget === sourceIndex) {
      return [];
    }
    withoutDragged.splice(clampedTarget, 0, draggingProjectId);
    const normalizedGroupId = targetGroupId === UNGROUPED_SECTION_ID ? null : targetGroupId;
    return withoutDragged.map((projectId, idx) => ({
      projectId,
      groupId: normalizedGroupId,
      sortOrder: idx + 1,
    }));
  }

  const nextSource = sourceList.filter((id) => id !== draggingProjectId);
  const nextTarget = (sectionProjectIds[targetGroupId] ?? []).filter(
    (id) => id !== draggingProjectId,
  );
  const clampedTarget = Math.max(0, Math.min(nextTarget.length, targetIndex));
  nextTarget.splice(clampedTarget, 0, draggingProjectId);

  const normalizedSourceGroupId = sourceGroupId === UNGROUPED_SECTION_ID ? null : sourceGroupId;
  const normalizedTargetGroupId = targetGroupId === UNGROUPED_SECTION_ID ? null : targetGroupId;

  const patch: ProjectReorderPatchItem[] = [];
  nextSource.forEach((projectId, idx) => {
    patch.push({
      projectId,
      groupId: normalizedSourceGroupId,
      sortOrder: idx + 1,
    });
  });
  nextTarget.forEach((projectId, idx) => {
    patch.push({
      projectId,
      groupId: normalizedTargetGroupId,
      sortOrder: idx + 1,
    });
  });
  return patch;
}
