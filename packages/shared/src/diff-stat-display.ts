/**
 * Single Source of Truth for `diffStatDisplay` setting (`"hidden" | "card" | "branch"`)
 * and cross-platform diff line count resolution across Daemon, Desktop, and Mobile.
 *
 * Pure module (zero Node/Bun/DOM dependencies) so `@anna/shared`, `@anna/daemon`,
 * `apps/desktop` (`nsh`/QuickJS), and `apps/mobile-demo` all share identical semantics.
 */

export type DiffStatDisplayMode = "hidden" | "card" | "branch";

export const DEFAULT_DIFF_STAT_DISPLAY: DiffStatDisplayMode = "hidden";

export const DIFF_STAT_DISPLAY_MODES: readonly DiffStatDisplayMode[] = [
  "hidden",
  "card",
  "branch",
] as const;

export interface DiffLineStats {
  add: number;
  del: number;
}

export interface TaskCardDiffLike {
  projectId?: string;
  subAgentId?: string | null;
  kind?: string | null;
  status?: string | null;
  diffAdd?: number | null;
  diffDel?: number | null;
  cardDiffAdd?: number | null;
  cardDiffDel?: number | null;
  changedFiles?: readonly string[] | null;
  mergedCommit?: string | null;
}

export type TaskCardDiffAction =
  | { kind: "none" }
  | { kind: "icon" }
  | { kind: "stats"; stats: DiffLineStats };

export interface WorkerDiffLike {
  id: string;
  merged?: boolean;
  archivedAt?: number | null;
  status?: string | null;
  stats?: { add?: number | null; del?: number | null } | null;
  diffAdd?: number | null;
  diffDel?: number | null;
  added?: number | null;
  deleted?: number | null;
}

const SETTLED_WORKER_STATUSES = new Set([
  "ok",
  "archived",
  "discarded",
  "pending_gc",
  "merged",
]);

const ACTIVE_UNMERGED_CARD_STATUSES = new Set([
  "running",
  "blocked",
  "waiting",
  "review",
  "failed",
]);

function toNonNegInt(raw: number | null | undefined): number {
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
}

function hasExplicitCardDiff(card: TaskCardDiffLike): boolean {
  return (
    typeof card.cardDiffAdd === "number" &&
    Number.isFinite(card.cardDiffAdd) &&
    typeof card.cardDiffDel === "number" &&
    Number.isFinite(card.cardDiffDel)
  );
}

/** Normalizes any unknown/persisted value into a valid `DiffStatDisplayMode` (default `"hidden"`). */
export function normalizeDiffStatDisplay(raw: unknown): DiffStatDisplayMode {
  if (raw === "card" || raw === "branch" || raw === "hidden") {
    return raw;
  }
  return DEFAULT_DIFF_STAT_DISPLAY;
}

/**
 * Resolves the `+add -del` line counts to display on a `C-xxx` round card.
 * - `"hidden"`: always `null` (never render)
 * - `"card"`: uses net card diff (`cardDiffAdd`/`cardDiffDel`), falling back to `diffAdd`/`diffDel`
 *   only for legacy cards where `cardDiffAdd`/`cardDiffDel` are absent (`null`/`undefined`).
 * - `"branch"`: uses branch-cumulative diff vs `main` (`diffAdd`/`diffDel`).
 */
export function resolveTaskCardDiffStats(
  card: TaskCardDiffLike | null | undefined,
  mode: DiffStatDisplayMode,
): DiffLineStats | null {
  if (!card || mode === "hidden") return null;
  if (mode === "card" && hasExplicitCardDiff(card)) {
    const add = toNonNegInt(card.cardDiffAdd);
    const del = toNonNegInt(card.cardDiffDel);
    return add > 0 || del > 0 ? { add, del } : null;
  }
  const add = toNonNegInt(card.diffAdd);
  const del = toNonNegInt(card.diffDel);
  return add > 0 || del > 0 ? { add, del } : null;
}

/**
 * Returns true when a round card represents a code card that has observable code changes
 * (non-zero diff lines, changed files, or a merged commit). Non-code / zero-diff cards return false.
 */
export function cardHasDiffChanges(card: TaskCardDiffLike | null | undefined): boolean {
  if (!card) return false;
  if (toNonNegInt(card.diffAdd) > 0 || toNonNegInt(card.diffDel) > 0) return true;
  if (toNonNegInt(card.cardDiffAdd) > 0 || toNonNegInt(card.cardDiffDel) > 0) return true;
  if (Array.isArray(card.changedFiles) && card.changedFiles.length > 0) return true;
  if (typeof card.mergedCommit === "string" && card.mergedCommit.trim().length > 0) return true;
  return false;
}

/**
 * Resolves the single merged Diff action slot on a `C-xxx` round card header:
 * - No changes (non-code / zero-diff, or 0 net changes on a fresh card in `"card"` mode) → `{ kind: "none" }` (renders nothing)
 * - `mode === "hidden"` (default) with changes → `{ kind: "icon" }` (lightweight `±` icon button)
 * - `mode === "card" | "branch"` with non-zero line stats → `{ kind: "stats", stats }` (clickable `+add -del`, no separate `±` icon)
 * - `mode === "card" | "branch"` with file/commit changes but 0 text line counts (e.g. binary/rename) → `{ kind: "icon" }`
 */
export function resolveTaskCardDiffAction(
  card: TaskCardDiffLike | null | undefined,
  mode: DiffStatDisplayMode,
): TaskCardDiffAction {
  if (!cardHasDiffChanges(card)) {
    return { kind: "none" };
  }
  if (mode === "hidden") {
    return { kind: "icon" };
  }
  const stats = resolveTaskCardDiffStats(card, mode);
  if (stats) {
    return { kind: "stats", stats };
  }
  if (mode === "card" && card && hasExplicitCardDiff(card)) {
    return { kind: "none" };
  }
  return { kind: "icon" };
}

function readWorkerBranchStats(worker: WorkerDiffLike | null | undefined): DiffLineStats {
  if (!worker) return { add: 0, del: 0 };
  const add = toNonNegInt(worker.stats?.add ?? worker.diffAdd ?? worker.added);
  const del = toNonNegInt(worker.stats?.del ?? worker.diffDel ?? worker.deleted);
  return { add, del };
}

/**
 * Resolves the `+add -del` line counts to display on a Worker row / delivery card.
 * - `"hidden"`: always `null`
 * - `"card"`: prefers the Worker's active round card net diff (`cardDiffAdd`/`cardDiffDel`),
 *   gracefully falling back to card/branch stats when legacy card lacks net stats.
 * - `"branch"`: uses the Worker branch's cumulative diff relative to `main`.
 */
export function resolveWorkerDiffStats(input: {
  mode: DiffStatDisplayMode;
  worker?: WorkerDiffLike | null;
  activeCard?: TaskCardDiffLike | null;
}): DiffLineStats | null {
  if (input.mode === "hidden") return null;
  const branch = readWorkerBranchStats(input.worker);
  if (input.mode === "card") {
    if (input.activeCard) {
      if (hasExplicitCardDiff(input.activeCard)) {
        const add = toNonNegInt(input.activeCard.cardDiffAdd);
        const del = toNonNegInt(input.activeCard.cardDiffDel);
        return add > 0 || del > 0 ? { add, del } : null;
      }
      const fallbackAdd = toNonNegInt(input.activeCard.diffAdd) || branch.add;
      const fallbackDel = toNonNegInt(input.activeCard.diffDel) || branch.del;
      return fallbackAdd > 0 || fallbackDel > 0 ? { add: fallbackAdd, del: fallbackDel } : null;
    }
    return branch.add > 0 || branch.del > 0 ? branch : null;
  }
  const add = branch.add || toNonNegInt(input.activeCard?.diffAdd);
  const del = branch.del || toNonNegInt(input.activeCard?.diffDel);
  return add > 0 || del > 0 ? { add, del } : null;
}

function isWorkerActiveUnmerged(worker: WorkerDiffLike): boolean {
  if (worker.merged === true) return false;
  if (worker.archivedAt != null) return false;
  const st = (worker.status ?? "").trim().toLowerCase();
  return !SETTLED_WORKER_STATUSES.has(st);
}

/**
 * Resolves the aggregate `+add -del` line counts for a Project row in the sidebar / workspace list.
 * - `"hidden"`: always `null`
 * - `"card"` & `"branch"`: aggregates active/unmerged pending diff changes across the project's
 *   live worktree slots (deduplicated per worker slot so multi-round unmerged branches are never
 *   double-counted).
 */
export function resolveProjectDiffStats(input: {
  mode: DiffStatDisplayMode;
  projectId?: string;
  agents: readonly WorkerDiffLike[];
  taskCards?: readonly TaskCardDiffLike[];
}): DiffLineStats | null {
  if (input.mode === "hidden") return null;

  const activeCardByAgentId = new Map<string, TaskCardDiffLike>();
  const orphanCards: TaskCardDiffLike[] = [];
  if (input.taskCards) {
    for (const card of input.taskCards) {
      if (input.projectId && card.projectId && card.projectId !== input.projectId) continue;
      const st = (card.status ?? "").trim().toLowerCase();
      if (!ACTIVE_UNMERGED_CARD_STATUSES.has(st)) continue;
      if (card.subAgentId) {
        if (!activeCardByAgentId.has(card.subAgentId)) {
          activeCardByAgentId.set(card.subAgentId, card);
        }
      } else {
        orphanCards.push(card);
      }
    }
  }

  let totalAdd = 0;
  let totalDel = 0;
  const seenAgentIds = new Set<string>();

  for (const agent of input.agents) {
    if (!isWorkerActiveUnmerged(agent)) continue;
    seenAgentIds.add(agent.id);
    const branch = readWorkerBranchStats(agent);
    if (branch.add > 0 || branch.del > 0) {
      totalAdd += branch.add;
      totalDel += branch.del;
    } else {
      const card = activeCardByAgentId.get(agent.id);
      if (card) {
        totalAdd += toNonNegInt(card.diffAdd);
        totalDel += toNonNegInt(card.diffDel);
      }
    }
  }

  for (const [agentId, card] of activeCardByAgentId.entries()) {
    if (seenAgentIds.has(agentId)) continue;
    totalAdd += toNonNegInt(card.diffAdd);
    totalDel += toNonNegInt(card.diffDel);
  }

  for (const card of orphanCards) {
    totalAdd += toNonNegInt(card.diffAdd);
    totalDel += toNonNegInt(card.diffDel);
  }

  return totalAdd > 0 || totalDel > 0 ? { add: totalAdd, del: totalDel } : null;
}
