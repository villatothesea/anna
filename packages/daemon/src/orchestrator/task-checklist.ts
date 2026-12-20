import { isChecklistItemArchived, type TaskChecklistItem, type TaskChecklistStatus } from "@anna/shared";
import {
  isPureBoilerplateTitle,
  MAX_CARD_SUMMARY_LENGTH,
  normalizeCardSummary,
  normalizeTaskIntentTitle,
} from "./task-title.ts";

export const MAX_CHECKLIST_ITEMS = 30;
export const MAX_ARCHIVED_CHECKLIST_ITEMS = 60;

/**
 * Caps archived checklist history on hot-reused Worker slots so `sub_agents.checklist_json`
 * never grows unbounded across dozens of rounds (complete historical ledgers live in `task_cards`).
 */
export function trimArchivedChecklistItems(
  items: TaskChecklistItem[],
  maxArchived = MAX_ARCHIVED_CHECKLIST_ITEMS,
): TaskChecklistItem[] {
  const active: TaskChecklistItem[] = [];
  const archived: TaskChecklistItem[] = [];
  for (const item of items) {
    if (isChecklistItemArchived(item)) {
      archived.push(item);
    } else {
      active.push(item);
    }
  }
  if (archived.length <= maxArchived) return items;
  archived.sort((a, b) => (a.archivedAt ?? a.updatedAt ?? 0) - (b.archivedAt ?? b.updatedAt ?? 0));
  return [...archived.slice(-maxArchived), ...active];
}

export type ChecklistActorRole = "anna" | "captain" | "sub_agent";

export type ChecklistSeedInput = string | { title: string; summary?: string };

/**
 * Checklist card fields:
 * - `summary`  = 「需求」: what the item is asked to deliver (set at dispatch, ≤100 chars).
 * - `feedback` = 「反馈」: the Worker's concise conclusion when finishing / blocked (≤100 chars).
 * Writing `feedback` never touches `summary`; omitting either keeps its stored value.
 */
export interface ChecklistItemInput {
  id?: string;
  title: string;
  summary?: string;
  feedback?: string;
  status?: TaskChecklistStatus;
}

export interface ChecklistUpdateInput {
  id: string;
  status?: TaskChecklistStatus;
  title?: string;
  summary?: string;
  feedback?: string;
}

export interface ChecklistAddInput {
  title: string;
  summary?: string;
  feedback?: string;
  status?: TaskChecklistStatus;
}

/**
 * Returns true when the checklist contains at least one unarchived item whose status is not `done`.
 * Used by `anna_send_to_worker` to guard against waking an idle / empty-checklist Worker for a new
 * task without registering fresh deliverable checklist cards.
 */
export function hasActiveUnfinishedChecklist(
  items: readonly TaskChecklistItem[] | null | undefined,
): boolean {
  if (!items || items.length === 0) return false;
  return items.some((item) => !isChecklistItemArchived(item) && item.status !== "done");
}

/**
 * Normalizes a single checklist item title and drops empty / pure-boilerplate fragments.
 */
export function normalizeChecklistItemTitle(rawTitle: string): string {
  if (!rawTitle || isPureBoilerplateTitle(rawTitle)) return "";
  return normalizeTaskIntentTitle(rawTitle);
}

/**
 * Enforces role-based status transition bounds:
 * - Tier 3 sub-agents may progress items to `running` or `review`, never directly to `done`
 *   (any `done` sent by a sub-agent is automatically clamped to `review`).
 * - Tier 2 captain / merge pipeline may set any status including `done`.
 */
export function clampChecklistStatus(
  status: TaskChecklistStatus | undefined,
  actor: ChecklistActorRole,
  fallback: TaskChecklistStatus = "pending",
): TaskChecklistStatus {
  const next = status ?? fallback;
  if (actor === "sub_agent" && next === "done") {
    return "review";
  }
  return next;
}

const CHECKLIST_ID_RE = /^chk_(\d+)$/;

/** Largest numeric `chk_N` suffix among `ids` (0 when none match). */
export function maxChecklistSeq(ids: Iterable<string>): number {
  let max = 0;
  for (const id of ids) {
    const m = CHECKLIST_ID_RE.exec(id);
    if (!m) continue;
    const n = Number(m[1]);
    if (Number.isSafeInteger(n) && n > max) max = n;
  }
  return max;
}

/**
 * Allocates fresh checklist ids strictly after the highest `chk_N` ever seen on the slot
 * (archived history included). Never back-fills gaps: a gap-filled id would silently alias an
 * old / dropped item (commit `[C-xxx/chk_N]` backfill, UI keys, ANNA's own references) and make a
 * later `add` look like it overwrote an existing card.
 */
function nextChecklistId(usedIds: Set<string>, floorSeq = 0): string {
  let seq = Math.max(floorSeq, maxChecklistSeq(usedIds)) + 1;
  while (usedIds.has(`chk_${seq}`)) {
    seq += 1;
  }
  const id = `chk_${seq}`;
  usedIds.add(id);
  return id;
}

/**
 * Converts an array of raw title strings or `{ title, summary? }` seeds
 * (e.g. from `anna_spawn_subagent` / `anna_send_to_subagent`)
 * into normalized `TaskChecklistItem[]` initialized to `pending`.
 */
export function buildChecklistFromStrings(
  rawEntries: ChecklistSeedInput[] | undefined,
  options?: { now?: number; existingIds?: Set<string>; maxItems?: number },
): TaskChecklistItem[] {
  if (!rawEntries || rawEntries.length === 0) return [];
  const now = options?.now ?? Date.now();
  const usedIds = new Set<string>(options?.existingIds ?? []);
  const maxItems = options?.maxItems ?? MAX_CHECKLIST_ITEMS;
  const out: TaskChecklistItem[] = [];

  for (const entry of rawEntries) {
    if (out.length >= maxItems) break;
    const rawTitle = typeof entry === "string" ? entry : entry.title;
    const rawSummary = typeof entry === "string" ? undefined : entry.summary;
    const title = normalizeChecklistItemTitle(rawTitle);
    if (!title) continue;
    const summary = normalizeCardSummary(rawSummary, MAX_CARD_SUMMARY_LENGTH);
    out.push({
      id: nextChecklistId(usedIds),
      title,
      ...(summary ? { summary } : {}),
      status: "pending",
      updatedAt: now,
    });
  }
  return out;
}

/**
 * Applies full-list replacement (`items`), targeted updates (`updates`), and/or additions (`add`)
 * to an existing checklist, enforcing title normalization, item count cap, and role guards.
 */
export function applyChecklistMutation(
  current: TaskChecklistItem[],
  input: {
    actor: ChecklistActorRole;
    items?: ChecklistItemInput[];
    updates?: ChecklistUpdateInput[];
    add?: ChecklistAddInput[];
    now?: number;
  },
): TaskChecklistItem[] {
  const now = input.now ?? Date.now();
  // High-water mark over the whole slot history (archived + active, including items a full-list
  // replacement is about to drop) so a freshly allocated id never re-labels an older item.
  const historySeq = maxChecklistSeq(current.map((item) => item.id));
  let next: TaskChecklistItem[];

  if (input.items !== undefined) {
    const preservedArchived = current.filter((item) => isChecklistItemArchived(item)).map((item) => ({ ...item }));
    const currentById = new Map(current.map((item) => [item.id, item]));
    const usedIds = new Set<string>(preservedArchived.map((item) => item.id));
    // Reserve every explicitly re-sent id up front so an earlier id-less entry can never grab it.
    const reservedIds = new Set<string>();
    for (const rawItem of input.items) {
      const rid = rawItem.id?.trim();
      if (rid && !usedIds.has(rid)) reservedIds.add(rid);
    }
    const allocIds = new Set<string>([...usedIds, ...reservedIds]);
    const allocate = () => {
      const fresh = nextChecklistId(allocIds, historySeq);
      usedIds.add(fresh);
      return fresh;
    };
    next = [...preservedArchived];
    let activeAdded = 0;
    for (const rawItem of input.items) {
      if (activeAdded >= MAX_CHECKLIST_ITEMS) break;
      const title = normalizeChecklistItemTitle(rawItem.title);
      if (!title) continue;
      const requestedId = rawItem.id?.trim();
      const id =
        requestedId && !usedIds.has(requestedId) ? (usedIds.add(requestedId), requestedId) : allocate();
      // Re-sent items keep their stored 需求 / 反馈 unless the caller explicitly passes a new value.
      const previous = requestedId && id === requestedId ? currentById.get(id) : undefined;
      const summary =
        rawItem.summary !== undefined
          ? normalizeCardSummary(rawItem.summary, MAX_CARD_SUMMARY_LENGTH)
          : previous?.summary;
      const feedback =
        rawItem.feedback !== undefined
          ? normalizeCardSummary(rawItem.feedback, MAX_CARD_SUMMARY_LENGTH)
          : previous?.feedback;
      next.push({
        id,
        title,
        ...(summary ? { summary } : {}),
        ...(feedback ? { feedback } : {}),
        ...(previous?.commitSha ? { commitSha: previous.commitSha } : {}),
        status: clampChecklistStatus(rawItem.status, input.actor, "pending"),
        updatedAt: now,
      });
      activeAdded += 1;
    }
  } else {
    next = current.map((item) => ({ ...item }));
  }

  if (input.updates && input.updates.length > 0) {
    const byId = new Map(next.map((item) => [item.id, item]));
    for (const patch of input.updates) {
      const target = byId.get(patch.id.trim());
      if (!target) continue;
      let mutated = false;
      if (patch.title !== undefined) {
        const cleaned = normalizeChecklistItemTitle(patch.title);
        if (cleaned) {
          target.title = cleaned;
          mutated = true;
        }
      }
      // 「反馈」 is written on its own; a Worker reporting feedback never rewrites the 「需求」 summary.
      const summaryLocked = input.actor === "sub_agent" && patch.feedback !== undefined;
      if (patch.summary !== undefined && !summaryLocked) {
        const cleanedSummary = normalizeCardSummary(patch.summary, MAX_CARD_SUMMARY_LENGTH);
        if (cleanedSummary) {
          target.summary = cleanedSummary;
        } else {
          delete target.summary;
        }
        mutated = true;
      }
      if (patch.feedback !== undefined) {
        const cleanedFeedback = normalizeCardSummary(patch.feedback, MAX_CARD_SUMMARY_LENGTH);
        if (cleanedFeedback) {
          target.feedback = cleanedFeedback;
        } else {
          delete target.feedback;
        }
        mutated = true;
      }
      if (patch.status !== undefined) {
        target.status = clampChecklistStatus(patch.status, input.actor, target.status);
        mutated = true;
      }
      if (mutated) {
        target.updatedAt = now;
      }
    }
  }

  if (input.add && input.add.length > 0) {
    const usedIds = new Set(next.map((item) => item.id));
    let activeCount = next.filter((item) => !isChecklistItemArchived(item)).length;
    const defaultAddStatus: TaskChecklistStatus = input.actor === "sub_agent" ? "running" : "pending";
    for (const addition of input.add) {
      if (activeCount >= MAX_CHECKLIST_ITEMS) break;
      const title = normalizeChecklistItemTitle(addition.title);
      if (!title) continue;
      const summary = normalizeCardSummary(addition.summary, MAX_CARD_SUMMARY_LENGTH);
      const feedback = normalizeCardSummary(addition.feedback, MAX_CARD_SUMMARY_LENGTH);
      next.push({
        id: nextChecklistId(usedIds, historySeq),
        title,
        ...(summary ? { summary } : {}),
        ...(feedback ? { feedback } : {}),
        status: clampChecklistStatus(addition.status, input.actor, defaultAddStatus),
        updatedAt: now,
      });
      activeCount += 1;
    }
  }

  return next;
}

/**
 * On sub-agent handoff (`anna_submit_handoff`), advances any remaining `pending` or `running`
 * items to `review` while leaving `review` and `done` items untouched.
 */
export function advanceChecklistOnHandoff(
  current: TaskChecklistItem[],
  now = Date.now(),
): { items: TaskChecklistItem[]; changed: boolean } {
  if (current.length === 0) return { items: current, changed: false };
  let changed = false;
  const items = current.map((item) => {
    if (isChecklistItemArchived(item)) return item;
    if (item.status === "pending" || item.status === "running") {
      changed = true;
      return { ...item, status: "review" as const, updatedAt: now };
    }
    return item;
  });
  return { items, changed };
}

/**
 * When a sub-agent implicitly transitions to `review` (e.g. turn completion with diff,
 * annotation fix completion, or readonly turn completion), advances any unarchived `running`
 * checklist items to `review` so no item stays stuck in `running` while the worker is awaiting review.
 */
export function advanceRunningChecklistToReview(
  current: TaskChecklistItem[],
  now = Date.now(),
): { items: TaskChecklistItem[]; changed: boolean } {
  return settleRunningChecklistOnWorkerExit(current, "review", now);
}

/**
 * Reconciles zombie `running` checklist items whenever a Worker leaves `running` state
 * (e.g. normal exit to `waiting`, error exit to `failed`, `review`, or terminal `ok`/`archived`).
 * Guarantees no checklist item remains stuck in `running` while no CLI process is executing.
 */
export function settleRunningChecklistOnWorkerExit(
  current: TaskChecklistItem[],
  nextWorkerStatus: string,
  now = Date.now(),
): { items: TaskChecklistItem[]; changed: boolean } {
  if (current.length === 0) return { items: current, changed: false };
  const ws = (nextWorkerStatus ?? "").trim().toLowerCase();
  if (ws === "running") return { items: current, changed: false };
  const targetStatus: TaskChecklistStatus =
    ws === "review" ? "review" : ws === "ok" || ws === "archived" ? "done" : "pending";
  let changed = false;
  const items = current.map((item) => {
    if (isChecklistItemArchived(item)) return item;
    if (item.status === "running") {
      changed = true;
      return { ...item, status: targetStatus, updatedAt: now };
    }
    return item;
  });
  return { items, changed };
}

/**
 * On controlled merge completion (`triggerMerge` -> merged into main), marks every unarchived
 * checklist item for this round as `done` AND `archived: true` so merged history never piles up
 * in the active Task Checklist (while preserving warm standby Worker identity).
 */
export function advanceChecklistOnMerge(
  current: TaskChecklistItem[],
  now = Date.now(),
): { items: TaskChecklistItem[]; changed: boolean } {
  if (current.length === 0) return { items: current, changed: false };
  let changed = false;
  const mapped = current.map((item) => {
    if (item.status !== "done" || !isChecklistItemArchived(item)) {
      changed = true;
      return {
        ...item,
        status: "done" as const,
        archived: true,
        archivedAt: item.archivedAt ?? now,
        updatedAt: now,
      };
    }
    return item;
  });
  const items = trimArchivedChecklistItems(mapped);
  if (items.length !== mapped.length) changed = true;
  return { items, changed };
}

/**
 * Safely archives only `done` checklist items that are not yet archived, leaving
 * `pending` / `running` / `review` items untouched. Used for startup backfill of historically
 * merged Workers and manual archiving of completed items on warm/direct/readonly Workers.
 */
export function archiveDoneChecklistItems(
  current: TaskChecklistItem[],
  now = Date.now(),
): { items: TaskChecklistItem[]; changed: boolean; archivedCount: number } {
  if (current.length === 0) return { items: current, changed: false, archivedCount: 0 };
  let changed = false;
  let archivedCount = 0;
  const mapped = current.map((item) => {
    if (item.status === "done" && !isChecklistItemArchived(item)) {
      changed = true;
      archivedCount += 1;
      return {
        ...item,
        archived: true,
        archivedAt: item.archivedAt ?? now,
      };
    }
    return item;
  });
  const items = trimArchivedChecklistItems(mapped);
  if (items.length !== mapped.length) changed = true;
  return { items, changed, archivedCount };
}

/**
 * Archives ALL unarchived checklist items on a slot (used when explicitly starting a brand-new
 * delivery round via `newRound: true` or `freshSession: true` on an idle slot).
 */
export function archiveAllChecklistItems(
  current: TaskChecklistItem[],
  now = Date.now(),
): { items: TaskChecklistItem[]; changed: boolean; archivedCount: number } {
  if (current.length === 0) return { items: current, changed: false, archivedCount: 0 };
  let changed = false;
  let archivedCount = 0;
  const mapped = current.map((item) => {
    if (!isChecklistItemArchived(item)) {
      changed = true;
      archivedCount += 1;
      return {
        ...item,
        archived: true,
        archivedAt: item.archivedAt ?? now,
        updatedAt: now,
      };
    }
    return item;
  });
  const items = trimArchivedChecklistItems(mapped);
  if (items.length !== mapped.length) changed = true;
  return { items, changed, archivedCount };
}

/**
 * On low-quota / failure fork handoff, settles every unarchived active checklist item
 * (`pending` / `running` / `review`) on the source Worker to `done`:
 * - Preserves existing non-empty `feedback` verbatim (never overwrites recorded progress);
 * - Fills a concise handoff `feedback` (containing the target fork Worker code) only when empty;
 * - Leaves archived items and already-`done` items untouched.
 */
export function settleChecklistOnForkHandoff(
  current: TaskChecklistItem[],
  options: { forkCode: string; feedbackText?: string; now?: number },
): { items: TaskChecklistItem[]; changed: boolean } {
  if (current.length === 0) return { items: current, changed: false };
  const now = options.now ?? Date.now();
  const defaultFeedback = normalizeCardSummary(
    options.feedbackText ?? `已低额度交接至 ${options.forkCode} 继续推进`,
    MAX_CARD_SUMMARY_LENGTH,
  );
  let changed = false;
  const items = current.map((item) => {
    if (isChecklistItemArchived(item)) return item;
    if (item.status !== "done") {
      changed = true;
      const existingFeedback = item.feedback?.trim();
      return {
        ...item,
        status: "done" as const,
        ...(!existingFeedback && defaultFeedback ? { feedback: defaultFeedback } : {}),
        updatedAt: now,
      };
    }
    return item;
  });
  return { items, changed };
}
