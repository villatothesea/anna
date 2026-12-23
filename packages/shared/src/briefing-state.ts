import { compareZhCnBase } from "./zh-pinyin";

/**
 * Minimal checklist item shape accepted by the shared briefing-state helpers.
 * Intentionally lightweight (no runtime/Node/Bun deps) so `@anna/shared` / `@anna/daemon`,
 * `apps/desktop` (`nsh`/QuickJS), and `apps/mobile-demo` can all import it as Single Source of Truth.
 */
export type ChecklistStatusValue = "pending" | "running" | "review" | "done";

export interface ChecklistArchivableItem {
  archived?: boolean;
  archivedAt?: number | null;
}

/**
 * Single Source of Truth for Briefing / Task Checklist status classification,
 * unarchived filtering, overview capsule counts, and click-to-filter semantics.
 *
 * Architectural invariant:
 *   Every overview capsule count (`pending`, `running`, `review`, `needs_attention`, `done`)
 *   and the checklist header progress (`done / total`) MUST be derived from the exact same
 *   unarchived `BriefingChecklistEntry` list rendered below, guaranteeing:
 *     capsuleCount[bucket] === filterBriefingEntriesByBucket(entries, bucket).length
 *
 * LeftSidebar remains responsible solely for Worker-level process/lifecycle indicators;
 * right-side Project Overview & Task Checklist are strictly checklist-entry scoped.
 */

export type BriefingLane = "pending" | "running" | "review" | "done";
export type BriefingStatusFilter = BriefingLane | "needs_attention";

export const BRIEFING_STATUS_BUCKETS: readonly BriefingStatusFilter[] = [
  "pending",
  "running",
  "review",
  "needs_attention",
  "done",
] as const;

export function assertNever(value: never): never {
  throw new Error(`Unhandled briefing state value: ${String(value)}`);
}

/** Worker statuses that are settled / terminal: nothing left to act on or unblock. */
const SETTLED_WORKER_STATUSES = new Set([
  "ok",
  "archived",
  "discarded",
  "pending_gc",
  "merged",
]);

/** Returns true when a checklist item has been archived (e.g. merged into main or manually archived). */
export function isChecklistItemArchived(
  item: ChecklistArchivableItem | null | undefined,
): boolean {
  if (!item) return false;
  return item.archived === true || (typeof item.archivedAt === "number" && item.archivedAt > 0);
}

/** Filters a checklist down to active (unarchived) items only. */
export function filterUnarchivedChecklistItems<
  T extends ChecklistArchivableItem,
>(items: readonly T[] | null | undefined): T[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  return items.filter((item) => !isChecklistItemArchived(item));
}

/** Normalizes any raw checklist status string into a strict `BriefingLane`. */
export function normalizeChecklistLane(rawStatus: string | null | undefined): BriefingLane {
  const s = (rawStatus ?? "").trim().toLowerCase();
  if (s === "running" || s === "in_progress") return "running";
  if (s === "review" || s === "ready_for_review") return "review";
  if (s === "done" || s === "ok" || s === "completed" || s === "merged") return "done";
  return "pending";
}

/**
 * Reconciles a checklist item's raw status against its parent Worker's authoritative status.
 *
 * Guarantees:
 * - A checklist item can NEVER render as `running` (spinner) when its parent Worker is no
 *   longer running (`waiting`, `review`, `failed`, `ok`, `archived`, etc.).
 * - If the parent Worker is settled (`ok` / `archived` / `merged`), any remaining item resolves
 *   to `done`.
 * - Exhaustive `never` check ensures any new `BriefingLane` must be handled explicitly.
 */
export function resolveEffectiveChecklistLane(
  itemStatus: string | null | undefined,
  workerStatus: string | null | undefined,
  options?: { merged?: boolean; archived?: boolean; forkHandedOff?: boolean },
): BriefingLane {
  const normalizedItem = normalizeChecklistLane(itemStatus);
  const ws = (workerStatus ?? "").trim().toLowerCase();
  const parentSettled =
    ws === "ok" ||
    ws === "archived" ||
    ws === "merged" ||
    options?.merged === true ||
    options?.archived === true ||
    options?.forkHandedOff === true;

  switch (normalizedItem) {
    case "done":
      return "done";
    case "review":
      return parentSettled ? "done" : "review";
    case "pending":
      if (parentSettled) return "done";
      // The Worker already handed its round in (`review`): an item it never started is part of
      // that submission awaiting acceptance, not something still queued to execute.
      return ws === "review" ? "review" : "pending";
    case "running": {
      if (parentSettled) return "done";
      if (ws === "running") return "running";
      if (ws === "review") return "review";
      // Worker exited to waiting / failed / queued / provisioning / paused / aborted:
      // never leave a zombie spinning "running" checklist item.
      return "pending";
    }
    default:
      return assertNever(normalizedItem);
  }
}

export interface ForkLineageSubject {
  parentSubAgentId?: string | null;
  discarded?: boolean;
  status?: string | null;
}

/**
 * Collects source Worker IDs that have at least one non-discarded forked child Worker
 * (`child.parentSubAgentId === source.id`).
 */
export function collectForkHandedOffParentIds(
  agents: readonly (ForkLineageSubject | null | undefined)[] | null | undefined,
): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(agents)) return ids;
  for (const agent of agents) {
    if (!agent || agent.discarded === true) continue;
    const st = (agent.status ?? "").trim().toLowerCase();
    if (st === "discarded" || st === "pending_gc") continue;
    const parentId =
      typeof agent.parentSubAgentId === "string" ? agent.parentSubAgentId.trim() : "";
    if (parentId) ids.add(parentId);
  }
  return ids;
}

/** Returns true when a Worker error category denotes a quota / rate-limit exhaustion. */
export function isQuotaErrorCategory(category: string | null | undefined): boolean {
  const c = (category ?? "").trim().toLowerCase();
  return (
    c === "quota_exceeded" ||
    c === "quota_limit" ||
    c === "rate_limit" ||
    c === "quota" ||
    c === "rate_limited"
  );
}

export interface BriefingWorkerStatusSubject {
  status?: string | null;
  merged?: boolean;
  archived?: boolean;
  lastErrorCategory?: string | null;
  lastError?: { category?: string | null; message?: string | null } | null;
  /** True when a non-discarded child Worker was forked from this Worker (`parentSubAgentId === worker.id`). */
  hasForkHandoff?: boolean;
  checklist?: readonly (ChecklistArchivableItem & { status?: string | null })[] | null;
}

/**
 * Returns true when an active (non-settled, non-fork-handed-off) Worker carries an uncleared
 * execution failure (`status === "failed"` or explicit `lastError` / `lastErrorCategory`).
 */
export function hasUnclearedWorkerError(worker: BriefingWorkerStatusSubject): boolean {
  if (isForkHandoffSettled(worker)) return false;
  const ws = (worker.status ?? "").trim().toLowerCase();
  if (SETTLED_WORKER_STATUSES.has(ws) || worker.merged === true || worker.archived === true) {
    return false;
  }
  if (ws === "failed") return true;
  const cat = (worker.lastError?.category ?? worker.lastErrorCategory ?? "").trim();
  return cat.length > 0;
}

/**
 * Returns true when a `failed` Worker has already completed a fork handoff (`hasForkHandoff === true`)
 * and should be treated as settled/completed rather than a live failure:
 * - Its failure category is quota / rate-limit (`quota_exceeded` / `rate_limit`), OR
 * - Its checklist exists and every active (unarchived) checklist item is already `done`
 *   (backward-compatible handling for historical low-quota handoffs such as `PLUGIN-ARCH`).
 */
export function isForkHandoffSettled(worker: BriefingWorkerStatusSubject): boolean {
  if (worker.hasForkHandoff !== true) return false;
  const ws = (worker.status ?? "").trim().toLowerCase();
  if (ws !== "failed") return false;
  if (isQuotaErrorCategory(worker.lastErrorCategory)) return true;
  const all = Array.isArray(worker.checklist) ? worker.checklist : [];
  if (all.length === 0) return false;
  const active = filterUnarchivedChecklistItems(all);
  if (active.length === 0) return true;
  return active.every((item) => normalizeChecklistLane(item.status) === "done");
}

/**
 * Worker-level status as every briefing surface shows it (left sidebar Worker pill, right-side
 * overview counts, Task Checklist rows), derived from the same checklist lanes so they never split:
 * - A `failed` Worker already settled via fork handoff (`isForkHandoffSettled`) shows as calm
 *   `waiting` standby — never a red failure alert.
 * - `review` Worker whose active checklist is entirely `done` (ANNA accepted every item) shows as
 *   `waiting` standby — nothing is left awaiting review.
 * - `waiting` Worker that still has an active checklist item in `review` shows as `review`
 *   (that item is counted under "提交待审" on the right).
 * - `review` Worker whose checklist items were all archived (accepted, no row left) shows `waiting`.
 * - Workers without any checklist, and every other status, keep their raw status.
 *
 * Invariant: a Worker displays `review` ⇔ it contributes ≥1 `review` checklist entry, or it has
 * no checklist at all and its own status is `review` (its fallback row lands in `review`).
 */
export function resolveWorkerDisplayStatus(worker: BriefingWorkerStatusSubject): string {
  if (isForkHandoffSettled(worker)) return "waiting";
  const ws = (worker.status ?? "").trim().toLowerCase();
  if (ws !== "review" && ws !== "waiting") return worker.status ?? "";
  if (worker.merged === true || worker.archived === true) return worker.status ?? "";
  const all = Array.isArray(worker.checklist) ? worker.checklist : [];
  if (all.length === 0) return worker.status ?? "";
  const active = filterUnarchivedChecklistItems(all);
  // Every item of the round was accepted and archived: the checklist emits no row, so nothing is
  // left awaiting review either.
  if (active.length === 0) return ws === "review" ? "waiting" : (worker.status ?? "");
  const hasReview = active.some(
    (item) => resolveEffectiveChecklistLane(item.status, ws) === "review",
  );
  if (hasReview) return "review";
  return ws === "review" ? "waiting" : (worker.status ?? "");
}

export interface BriefingEntryAttentionSubject {
  lane: BriefingLane;
  rawStatus?: string | null;
  workerStatus?: string | null;
  workerArchived?: boolean;
  /** True when the entry's parent Worker was settled via fork handoff (e.g. low-quota handoff). */
  forkHandedOff?: boolean;
  isolationMode?: string | null;
  verifyPassed?: boolean | null;
  scopeViolationsCount?: number;
  takeover?: boolean;
}

/**
 * Returns true when an active checklist entry genuinely requires human intervention:
 * - Failed worker, verify failure, scope violation, active takeover, or explicitly blocked item.
 * - Normal `waiting` standby, `done` items, and fork-handed-off settled items NEVER count as needing attention.
 */
export function isBriefingEntryNeedsAttention(subject: BriefingEntryAttentionSubject): boolean {
  if (subject.lane === "done") return false;
  if (subject.forkHandedOff === true) return false;
  const ws = (subject.workerStatus ?? "").trim().toLowerCase();
  if (SETTLED_WORKER_STATUSES.has(ws) || subject.workerArchived === true) return false;
  const raw = (subject.rawStatus ?? "").trim().toLowerCase();
  return (
    raw === "blocked" ||
    raw === "failed" ||
    ws === "failed" ||
    (subject.verifyPassed === false && subject.isolationMode !== "direct") ||
    (subject.scopeViolationsCount ?? 0) > 0 ||
    subject.takeover === true
  );
}

/**
 * Single-source-of-truth filter for the 5 status overview capsules (`null` returns all entries).
 * Uses exhaustive `never` checking so no `BriefingStatusFilter` can ever drift.
 */
export function filterBriefingEntriesByBucket<T extends BriefingEntryAttentionSubject>(
  entries: readonly T[],
  filter: BriefingStatusFilter | null,
): T[] {
  if (!filter) return [...entries];
  switch (filter) {
    case "pending":
    case "running":
    case "review":
    case "done":
      return entries.filter((entry) => entry.lane === filter);
    case "needs_attention":
      return entries.filter((entry) => isBriefingEntryNeedsAttention(entry));
    default:
      return assertNever(filter);
  }
}

export interface BriefingChecklistSummary {
  pending: number;
  running: number;
  review: number;
  needsAttention: number;
  done: number;
  total: number;
}

/**
 * Computes all 5 capsule counts and `done / total` in a single pass using the exact same
 * classification predicates as `filterBriefingEntriesByBucket`.
 */
export function computeBriefingChecklistSummary<T extends BriefingEntryAttentionSubject>(
  entries: readonly T[],
): BriefingChecklistSummary {
  let pending = 0;
  let running = 0;
  let review = 0;
  let needsAttention = 0;
  let done = 0;

  for (const entry of entries) {
    switch (entry.lane) {
      case "pending":
        pending += 1;
        break;
      case "running":
        running += 1;
        break;
      case "review":
        review += 1;
        break;
      case "done":
        done += 1;
        break;
      default:
        assertNever(entry.lane);
    }
    if (isBriefingEntryNeedsAttention(entry)) {
      needsAttention += 1;
    }
  }

  return {
    pending,
    running,
    review,
    needsAttention,
    done,
    total: entries.length,
  };
}

/** Helper to read a capsule count by `BriefingStatusFilter` with exhaustive `never` check. */
export function getSummaryCountForBucket(
  summary: BriefingChecklistSummary,
  bucket: BriefingStatusFilter,
): number {
  switch (bucket) {
    case "pending":
      return summary.pending;
    case "running":
      return summary.running;
    case "review":
      return summary.review;
    case "needs_attention":
      return summary.needsAttention;
    case "done":
      return summary.done;
    default:
      return assertNever(bucket);
  }
}

/** Helper to check if a checklist item status is `ChecklistStatusValue` (for daemon consumers). */
export function isValidChecklistStatus(value: unknown): value is ChecklistStatusValue {
  return value === "pending" || value === "running" || value === "review" || value === "done";
}

const V2_ACTIVE_ROUND_STATUSES = new Set(["running", "blocked", "waiting", "review", "failed"]);
const V2_PENDING_RELEASE_STATUSES = new Set(["merged_unreleased", "releasing"]);

/** Default auto-archive window for settled releases (hours): 1 hour (`0` = archive immediately on release). */
export const RELEASE_AUTO_ARCHIVE_HOURS_DEFAULT = 1;
export const RELEASE_AUTO_ARCHIVE_HOURS_MIN = 0;
export const RELEASE_AUTO_ARCHIVE_HOURS_MAX = 720;
/** Standard preset choices (hours) offered in Desktop & Mobile Settings (`0` = immediate). */
export const RELEASE_AUTO_ARCHIVE_PRESET_HOURS = [0, 1, 6, 24] as const;

/** Normalizes any persisted/user `releaseAutoArchiveHours` into a safe integer in `[0, 720]` (default `1`). */
export function normalizeReleaseAutoArchiveHours(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return RELEASE_AUTO_ARCHIVE_HOURS_DEFAULT;
  }
  const rounded = Math.round(value);
  if (rounded < RELEASE_AUTO_ARCHIVE_HOURS_MIN) return RELEASE_AUTO_ARCHIVE_HOURS_MIN;
  if (rounded > RELEASE_AUTO_ARCHIVE_HOURS_MAX) return RELEASE_AUTO_ARCHIVE_HOURS_MAX;
  return rounded;
}

/** Converts `releaseAutoArchiveHours` to milliseconds (`0` => `0`, `1` => `3_600_000`, etc.). */
export function releaseAutoArchiveMs(hours?: number | null): number {
  return normalizeReleaseAutoArchiveHours(hours) * 60 * 60 * 1000;
}

/** Default completed-release auto-archive TTL in milliseconds (1 hour). */
export const RELEASE_AUTO_ARCHIVE_MS = RELEASE_AUTO_ARCHIVE_HOURS_DEFAULT * 60 * 60 * 1000;

/**
 * Partitions settled (`status === "released"`) Release packages per project into:
 * - `settledResidentReleases`: for each project that has NOT yet met any of the 3 archive
 *   conditions, its latest `R-xxx` stays resident in the middle "Pending / Settled Release" section
 *   as a completed card.
 * - `archivedReleases`: moves into the lower "Historical Archive" once ANY of 3 conditions holds:
 *   (1) project starts a next round (new active round card or newly merged pending-release card),
 *   (2) configured `autoArchiveHours` (`0` = immediate, default `1` hour) has elapsed since `releasedAt`, or
 *   (3) user manually archived it (`archivedAt != null`).
 */
export function partitionSettledAndArchivedReleases<
  R extends {
    id: string;
    projectId: string;
    status: string;
    profileId?: string | null;
    releasedAt?: number | null;
    updatedAt?: number | null;
    createdAt?: number | null;
    archivedAt?: number | null;
  },
  C extends {
    projectId: string;
    status: string;
    createdAt?: number | null;
    mergedAt?: number | null;
  },
>(
  releases: readonly R[],
  cards: readonly C[],
  nowMs?: number,
  autoArchiveHours?: number | null,
): { settledResidentReleases: R[]; archivedReleases: R[] } {
  const released = releases
    .filter((r) => r.status === "released")
    .slice()
    .sort(
      (a, b) =>
        (b.releasedAt ?? b.updatedAt ?? b.createdAt ?? 0) -
        (a.releasedAt ?? a.updatedAt ?? a.createdAt ?? 0),
    );

  const cardsByProj = new Map<string, C[]>();
  for (const c of cards) {
    const list = cardsByProj.get(c.projectId);
    if (list) list.push(c);
    else cardsByProj.set(c.projectId, [c]);
  }

  const effectiveNow = typeof nowMs === "number" ? nowMs : Date.now();
  const ttlMs = releaseAutoArchiveMs(autoArchiveHours);
  const residentSeenProj = new Set<string>();
  const settledResidentReleases: R[] = [];
  const archivedReleases: R[] = [];

  for (const rel of released) {
    // Condition 3: explicitly archived (manual click, immediate-archive on settle, or daemon reaper)
    if (typeof rel.archivedAt === "number" && rel.archivedAt > 0) {
      archivedReleases.push(rel);
      continue;
    }
    if (residentSeenProj.has(rel.projectId)) {
      archivedReleases.push(rel);
      continue;
    }
    const relTs = rel.releasedAt ?? rel.updatedAt ?? rel.createdAt ?? 0;
    // Condition 2: configured TTL elapsed (0 = immediate archive; guards synthetic tiny test timestamps when nowMs omitted)
    const isRealEpoch = relTs >= 1_000_000_000_000;
    const expiredByTtl =
      ttlMs === 0
        ? true
        : (typeof nowMs === "number" || isRealEpoch) &&
          relTs > 0 &&
          effectiveNow - relTs >= ttlMs;
    if (expiredByTtl) {
      archivedReleases.push(rel);
      continue;
    }
    const projCards = cardsByProj.get(rel.projectId) ?? [];
    // Condition 1: project has started a next round (new active round or newly merged pending card)
    const hasPendingRelease = projCards.some((c) => {
      if (!V2_PENDING_RELEASE_STATUSES.has(c.status)) return false;
      if (!rel.profileId) return true;
      // On multi-channel projects, an older card still waiting on a DIFFERENT channel should not
      // immediately hide the channel that just finished; only newly merged cards after relTs do.
      const cardTs = c.mergedAt ?? c.createdAt ?? 0;
      return cardTs > relTs;
    });
    const hasNextRoundActive = projCards.some(
      (c) =>
        V2_ACTIVE_ROUND_STATUSES.has(c.status) &&
        (c.status === "running" || (c.createdAt ?? 0) > relTs),
    );
    if (!hasPendingRelease && !hasNextRoundActive) {
      residentSeenProj.add(rel.projectId);
      settledResidentReleases.push(rel);
    } else {
      archivedReleases.push(rel);
    }
  }

  return { settledResidentReleases, archivedReleases };
}

/**
 * Collects project IDs that currently have an active `packaging` release in flight
 * so both Desktop and Mobile disable the 「确认发版」 button consistently across clients.
 */
export function collectPackagingProjectIds<
  R extends { projectId: string; status: string },
>(releases: readonly R[]): Set<string> {
  const ids = new Set<string>();
  for (const r of releases) {
    if (r.status === "packaging") ids.add(r.projectId);
  }
  return ids;
}

export interface ActiveReleaseMarqueeItem {
  id: string;
  code: string;
  /** Concise version/channel label displayed inside the releasing button (with trailing ellipsis). */
  label: string;
  releaseAgentId: string | null;
}

/**
 * Collects active in-flight (`status === "packaging"`) release labels for a single project,
 * ordered chronologically (earliest seq first so the actively executing channel leads and
 * queued channels follow). Falls back to optimistic `fallbackLabels` while an RPC call is
 * still in flight before the first `release.created` event arrives.
 */
export function collectProjectPackagingItems<
  R extends {
    id: string;
    projectId: string;
    code: string;
    status: string;
    seq?: number;
    createdAt?: number;
    profileName?: string | null;
    profileId?: string | null;
    channels?: readonly string[];
    releaseAgentId?: string | null;
  },
>(
  releases: readonly R[],
  projectId: string,
  fallbackLabels?: readonly string[],
): ActiveReleaseMarqueeItem[] {
  const active = releases
    .filter((r) => r.projectId === projectId && r.status === "packaging")
    .slice()
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0) || (a.createdAt ?? 0) - (b.createdAt ?? 0));

  if (active.length > 0) {
    return active.map((r) => {
      const rawName =
        (r.profileName ?? "").trim() ||
        (r.channels && r.channels.length > 0 ? r.channels.join(" · ").trim() : "") ||
        (r.profileId ?? "").trim() ||
        r.code;
      const label = rawName.endsWith("…") || rawName.endsWith("...") ? rawName : `${rawName}…`;
      return {
        id: r.id,
        code: r.code,
        label,
        releaseAgentId: r.releaseAgentId ?? null,
      };
    });
  }

  if (fallbackLabels && fallbackLabels.length > 0) {
    const out: ActiveReleaseMarqueeItem[] = [];
    for (let idx = 0; idx < fallbackLabels.length; idx += 1) {
      const clean = (fallbackLabels[idx] ?? "").trim();
      if (!clean) continue;
      const label = clean.endsWith("…") || clean.endsWith("...") ? clean : `${clean}…`;
      out.push({
        id: `pending-${idx}`,
        code: "",
        label,
        releaseAgentId: null,
      });
    }
    return out;
  }

  return [];
}

/**
 * Estimates a stable whole-pixel inner text width for the releasing button marquee so cycling
 * between channels of different lengths never causes horizontal button jitter or line wrapping.
 */
export function estimateReleaseMarqueeWidth(
  labels: readonly string[],
  options?: { minWidth?: number; maxWidth?: number; fontSize?: number },
): number {
  const minW = options?.minWidth ?? 64;
  const maxW = options?.maxWidth ?? 152;
  const scale = (options?.fontSize ?? 11) / 11;
  let widest = 0;
  for (const label of labels) {
    let w = 0;
    for (const ch of label) {
      w += ch.charCodeAt(0) > 0x2e7f ? 11.2 : 6.6;
    }
    if (w > widest) widest = w;
  }
  const padded = Math.ceil(widest * scale) + 4;
  return Math.max(minW, Math.min(maxW, padded));
}

export interface ReleaseButtonState {
  busy: boolean;
  disabled: boolean;
  label: "发版中…" | "确认发版" | "发版 ▾" | "归档中…" | "里程碑归档";
}

export interface ProjectReleaseProfileLike {
  id: string;
  name: string;
  mode: string;
  kind?: "preview" | "release" | "local" | "public" | string | null;
  settlesCards?: boolean;
  lastReleaseCommit?: string | null;
}

/** Returns true when a release profile is a DEV/preview build that does NOT settle pending C-xxx cards. */
export function isPreviewReleaseProfile(
  profile: Pick<ProjectReleaseProfileLike, "kind" | "settlesCards"> | null | undefined,
): boolean {
  if (!profile) return false;
  if (profile.settlesCards === false) return true;
  return profile.kind === "preview";
}

/**
 * Resolves the effective release profiles exposed in Briefing V2 UI for a project.
 * - Explicit `releaseProfiles` always win (already merged with `.anna/releases.json` by daemon).
 * - Projects with `hasPortablePackager === true` (e.g. PROJECT ANNA with `scripts/package-portable.ps1`)
 *   automatically receive a default portable profile (`本地便携版`).
 * - Projects with neither configured profiles nor a portable packager return `[]` → milestone archive mode.
 */
export function resolveEffectiveUiReleaseProfiles<T extends ProjectReleaseProfileLike>(
  project:
    | {
        releaseProfiles?: readonly T[] | null;
        hasPortablePackager?: boolean;
      }
    | null
    | undefined,
): Array<T | { id: string; name: string; mode: "script"; kind: "local"; settlesCards: true }> {
  if (project?.releaseProfiles && project.releaseProfiles.length > 0) {
    return [...project.releaseProfiles];
  }
  if (project?.hasPortablePackager) {
    return [{ id: "portable", name: "本地便携版", mode: "script", kind: "local", settlesCards: true }];
  }
  return [];
}

/**
 * Compares two Git commit SHAs (case-insensitive; matches full 40-char vs >=7-char short prefix).
 */
export function commitsMatch(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const ca = (a ?? "").trim().toLowerCase();
  const cb = (b ?? "").trim().toLowerCase();
  if (!ca || !cb) return false;
  if (ca === cb) return true;
  const shorter = ca.length <= cb.length ? ca : cb;
  const longer = ca.length <= cb.length ? cb : ca;
  return shorter.length >= 7 && longer.startsWith(shorter);
}

/**
 * Resolves the latest merged commit SHA for a project's Pending Release card group
 * (picks the newest `mergedCommit` by `mergedAt ?? updatedAt ?? createdAt ?? 0`, then `seq`),
 * falling back to an optional `fallbackHeadCommit` (e.g. `project.headCommit`).
 */
export function resolvePendingProjectHeadCommit<
  C extends {
    mergedCommit?: string | null;
    mergedAt?: number | null;
    updatedAt?: number | null;
    createdAt?: number | null;
    seq?: number;
  },
>(cards: readonly C[], fallbackHeadCommit?: string | null): string | null {
  let bestCommit: string | null = null;
  let bestTs = -1;
  let bestSeq = -1;
  for (const card of cards) {
    const sha = (card.mergedCommit ?? "").trim();
    if (!sha) continue;
    const ts = card.mergedAt ?? card.updatedAt ?? card.createdAt ?? 0;
    const seq = card.seq ?? 0;
    if (ts > bestTs || (ts === bestTs && seq >= bestSeq)) {
      bestTs = ts;
      bestSeq = seq;
      bestCommit = sha;
    }
  }
  if (bestCommit) return bestCommit;
  const fallback = (fallbackHeadCommit ?? "").trim();
  return fallback || null;
}

/**
 * Collects lowercase release profile IDs that already have a successful (`status === "released"`)
 * release (or matching `lastReleaseCommit` watermark) for `targetCommit` on `projectId`.
 * Used to badge dropdown rows as `已构` / `Built` (Pending Release) or `已发` / `Released` (`R-xxx` Publish Other)
 * without ever disabling re-runs; automatically clears as soon as a newer commit lands.
 */
export function collectCompletedProfileIdsForCommit<
  R extends {
    projectId: string;
    status: string;
    profileId?: string | null;
    targetCommit?: string | null;
    channels?: readonly string[];
  },
>(
  releases: readonly R[],
  projectId: string,
  targetCommit: string | null | undefined,
  profiles?: readonly Pick<ProjectReleaseProfileLike, "id" | "lastReleaseCommit">[],
): Set<string> {
  const completed = new Set<string>();
  const target = (targetCommit ?? "").trim();
  if (!target) return completed;

  for (const rel of releases) {
    if (rel.projectId !== projectId || rel.status !== "released") continue;
    if (!commitsMatch(rel.targetCommit, target)) continue;
    const pid = (rel.profileId ?? "").trim().toLowerCase();
    if (pid) completed.add(pid);
    if (Array.isArray(rel.channels)) {
      for (const ch of rel.channels) {
        const clean = (ch ?? "").trim().toLowerCase();
        if (clean) completed.add(clean);
      }
    }
  }

  if (profiles) {
    for (const p of profiles) {
      if (commitsMatch(p.lastReleaseCommit, target)) {
        const pid = p.id.trim().toLowerCase();
        if (pid) completed.add(pid);
      }
    }
  }

  return completed;
}

/**
 * Returns remaining release channels on the same project that have NOT yet been synced to
 * `settledRelease.targetCommit` (used to check whether unsynced channels exist).
 */
export function resolveRemainingReleaseProfiles<T extends ProjectReleaseProfileLike>(
  profiles: readonly T[],
  settledRelease: {
    profileId?: string | null;
    targetCommit?: string | null;
  },
): T[] {
  if (profiles.length <= 1) return [];
  const target = (settledRelease.targetCommit ?? "").trim();
  const currentId = (settledRelease.profileId ?? "").trim().toLowerCase();
  return profiles.filter((p) => {
    if (currentId && p.id.toLowerCase() === currentId) return false;
    if (isPreviewReleaseProfile(p)) return false;
    if (commitsMatch(p.lastReleaseCommit, target)) return false;
    return true;
  });
}

/**
 * Returns all other non-preview release channels shown inside a settled `R-xxx` card's
 * 「发布其他版本 ▾」 dropdown (includes channels already published for `settledRelease.targetCommit`
 * so the UI can badge them `已发` / `Released` while still allowing re-publishing).
 */
export function resolveOtherReleaseDropdownProfiles<T extends ProjectReleaseProfileLike>(
  profiles: readonly T[],
  settledRelease: {
    profileId?: string | null;
  },
): T[] {
  if (profiles.length <= 1) return [];
  const currentId = (settledRelease.profileId ?? "").trim().toLowerCase();
  return profiles.filter((p) => {
    if (currentId && p.id.toLowerCase() === currentId) return false;
    if (isPreviewReleaseProfile(p)) return false;
    return true;
  });
}

/**
 * Returns true when the project's Pending Release action is a pure milestone archive
 * (no release profiles configured and no portable packager, or sole profile is `milestone`).
 */
export function isProjectMilestoneReleaseOnly(
  project:
    | {
        releaseProfiles?: readonly ProjectReleaseProfileLike[] | null;
        hasPortablePackager?: boolean;
      }
    | null
    | undefined,
): boolean {
  const effective = resolveEffectiveUiReleaseProfiles(project);
  if (effective.length === 0) return true;
  if (effective.length === 1 && effective[0]?.mode === "milestone") return true;
  return false;
}

/**
 * Single Source of Truth for the 「确认发版」 / 「发版 ▾」 / 「里程碑归档」 button's loading/disabled presentation
 * shared across Desktop (`BriefingV2Board.tsx`) and Mobile (`BriefingTab.tsx`).
 */
export function resolveReleaseButtonState(
  projectId: string,
  localBusyMap: Readonly<Record<string, boolean>>,
  packagingProjectIds: ReadonlySet<string>,
  options?: { milestoneOnly?: boolean; multiProfile?: boolean },
): ReleaseButtonState {
  const busy = Boolean(localBusyMap[projectId]) || packagingProjectIds.has(projectId);
  const milestoneOnly = Boolean(options?.milestoneOnly);
  const multiProfile = Boolean(options?.multiProfile);
  return {
    busy,
    disabled: busy,
    label: milestoneOnly
      ? busy
        ? "归档中…"
        : "里程碑归档"
      : busy
        ? "发版中…"
        : multiProfile
          ? "发版 ▾"
          : "确认发版",
  };
}

/**
 * Parses checklist item IDs (e.g. `chk_26`, `chk_27`) from a Git commit subject following
 * `[C-015/chk_26]`, `[C-A00/chk_26,chk_27]`, or `[chk_26]` conventions (case-insensitive).
 */
export function parseChecklistIdsFromCommitSubject(subject: string): string[] {
  const s = (subject ?? "").trim();
  if (!s) return [];
  const found: string[] = [];
  const seen = new Set<string>();
  const re = /\bchk_(\d+)\b/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(s)) !== null) {
    const id = `chk_${match[1]}`;
    if (!seen.has(id)) {
      seen.add(id);
      found.push(id);
    }
  }
  return found;
}

/**
 * Decides whether a Briefing V2 round card's expanded body should render the 「反馈」 Markdown block:
 * - Normal code round cards (`kind === "code"`) hide 「反馈」 completely (diff & audit carry code details).
 * - Non-code / research / ops cards (`kind !== "code"`) and error/blocked cards (`status === "failed" | "blocked"`)
 *   keep the conclusion / error feedback visible when `feedbackMd` is non-empty.
 */
export function shouldShowTaskCardFeedback(card: {
  kind?: string | null;
  status?: string | null;
  feedbackMd?: string | null;
}): boolean {
  if (!card.feedbackMd || !card.feedbackMd.trim()) return false;
  if (card.kind !== "code") return true;
  return card.status === "failed" || card.status === "blocked";
}

export type BriefingV2SectionKind = "active" | "pending" | "archive";

/** Pending-release project groups auto-collapse by default once they exceed this card count (> 5). */
export const PENDING_RELEASE_AUTO_COLLAPSE_THRESHOLD = 5;

/**
 * Default per-project expansion policy for the 3 Briefing V2 sections:
 * - `active` (活跃轮次卡 / 批次卡): expanded by default (`true`)
 * - `pending` (待发版): expanded when `itemCount <= 5` (or unspecified); auto-collapsed when `> 5`
 * - `archive` (历史归档): collapsed by default (`false`)
 */
export function getDefaultBriefingProjectExpanded(
  section: BriefingV2SectionKind,
  itemCount?: number,
): boolean {
  if (section === "archive") return false;
  if (
    section === "pending" &&
    typeof itemCount === "number" &&
    itemCount > PENDING_RELEASE_AUTO_COLLAPSE_THRESHOLD
  ) {
    return false;
  }
  return true;
}

/** Resolves whether a project group inside a Briefing V2 section is currently expanded. */
export function isBriefingProjectExpanded(
  section: BriefingV2SectionKind,
  overrides: Readonly<Record<string, boolean>>,
  projectId: string,
  itemCount?: number,
): boolean {
  if (Object.prototype.hasOwnProperty.call(overrides, projectId)) {
    return Boolean(overrides[projectId]);
  }
  return getDefaultBriefingProjectExpanded(section, itemCount);
}

/** Toggles a project group's expanded state relative to its section default. */
export function toggleBriefingProjectExpanded(
  section: BriefingV2SectionKind,
  overrides: Readonly<Record<string, boolean>>,
  projectId: string,
  itemCount?: number,
): Record<string, boolean> {
  const current = isBriefingProjectExpanded(section, overrides, projectId, itemCount);
  return { ...overrides, [projectId]: !current };
}

export type ChronologicalArchiveEntry<R, C> =
  | { kind: "release"; id: string; projectId: string; timestamp: number; seq: number; release: R }
  | { kind: "routine"; id: string; projectId: string; timestamp: number; seq: number; card: C };

/**
 * Merges archived `R-xxx` release packages and routine/exempt archived `C-xxx` cards into
 * a single flat chronological timeline sorted newest-first (shared across Desktop & Mobile).
 */
export function buildChronologicalArchiveEntries<
  R extends {
    id: string;
    projectId: string;
    seq?: number;
    archivedAt?: number | null;
    releasedAt?: number | null;
    updatedAt?: number;
    createdAt?: number;
  },
  C extends {
    id: string;
    projectId: string;
    seq?: number;
    archivedAt?: number | null;
    updatedAt?: number;
    createdAt?: number;
  },
>(
  archivedReleases: readonly R[],
  routineArchivedCards: readonly C[],
): Array<ChronologicalArchiveEntry<R, C>> {
  const entries: Array<ChronologicalArchiveEntry<R, C>> = [];
  for (const rel of archivedReleases) {
    const ts = rel.archivedAt ?? rel.releasedAt ?? rel.updatedAt ?? rel.createdAt ?? 0;
    entries.push({
      kind: "release",
      id: `rel:${rel.id}`,
      projectId: rel.projectId,
      timestamp: Number.isFinite(ts) ? ts : 0,
      seq: rel.seq ?? 0,
      release: rel,
    });
  }
  for (const card of routineArchivedCards) {
    const ts = card.archivedAt ?? card.updatedAt ?? card.createdAt ?? 0;
    entries.push({
      kind: "routine",
      id: `card:${card.id}`,
      projectId: card.projectId,
      timestamp: Number.isFinite(ts) ? ts : 0,
      seq: card.seq ?? 0,
      card,
    });
  }
  entries.sort(
    (a, b) =>
      b.timestamp - a.timestamp ||
      b.seq - a.seq ||
      a.id.localeCompare(b.id),
  );
  return entries;
}

export interface BriefingFilterProjectLike {
  id: string;
  name?: string | null;
}

/**
 * Sorts Briefing V2 project filter items alphabetically (A–Z, case-insensitive for Latin,
 * pinyin order for Simplified Chinese via `zh-CN` base sensitivity) with deterministic
 * tie-breaking by `id`. Does not mutate the input array.
 */
export function sortBriefingFilterProjects<T extends BriefingFilterProjectLike>(
  projects: readonly T[],
): T[] {
  if (!Array.isArray(projects) || projects.length <= 1) {
    return Array.isArray(projects) ? [...projects] : [];
  }
  return [...projects].sort((a, b) => {
    const nameA = (a.name ?? "").trim();
    const nameB = (b.name ?? "").trim();
    const byName = compareZhCnBase(nameA, nameB);
    if (byName !== 0) return byName;
    return compareZhCnBase(a.id ?? "", b.id ?? "");
  });
}

const MERGEABLE_ACTIVE_CARD_STATUSES = new Set(["review", "waiting", "blocked", "failed"]);
const WORKTREE_ACTIVE_CARD_STATUSES = new Set(["running", "review", "waiting", "blocked", "failed"]);

/**
 * Returns true when an active Briefing V2 round card (`C-xxx`) belongs to an unmerged Git worktree
 * slot (including `running`, used to decide whether to show a disabled 「合入到主干」 menu item).
 */
export function isTaskCardWorktreeCandidate(
  card: {
    status: string;
    subAgentId?: string | null;
    isolationMode?: string | null;
    mergedCommit?: string | null;
  },
  project?: { botKind?: string | null; isGitRepo?: boolean | null } | null,
): boolean {
  if (!WORKTREE_ACTIVE_CARD_STATUSES.has(card.status)) return false;
  if (!card.subAgentId || !card.subAgentId.trim()) return false;
  if (card.isolationMode === "direct" || card.isolationMode === "readonly") return false;
  if (card.mergedCommit && card.mergedCommit.trim()) return false;
  if (project) {
    if (project.botKind && project.botKind !== "dev") return false;
    if (project.isGitRepo === false) return false;
  }
  return true;
}

/**
 * Single Source of Truth: returns true when an active `C-xxx` round card can be merged to main
 * right now (single right-click merge or multi-select batch merge).
 */
export function canTaskCardMergeToMain(
  card: {
    status: string;
    subAgentId?: string | null;
    isolationMode?: string | null;
    mergedCommit?: string | null;
  },
  project?: { botKind?: string | null; isGitRepo?: boolean | null } | null,
): boolean {
  if (!MERGEABLE_ACTIVE_CARD_STATUSES.has(card.status)) return false;
  return isTaskCardWorktreeCandidate(card, project);
}

/** Single Source of Truth: returns true when a Briefing V2 `C-xxx` card is a queued Todo card (no Agent spawned yet). */
export function isTodoTaskCard(card: { status?: string | null } | null | undefined): boolean {
  return card?.status === "todo";
}

/** Single Source of Truth: returns true when a Todo `C-xxx` card is ready to be started (one-click launch). */
export function canTaskCardStartTodo(
  card: { status?: string | null; subAgentId?: string | null } | null | undefined,
): boolean {
  if (!card || card.status !== "todo") return false;
  return !card.subAgentId || !card.subAgentId.trim();
}

/**
 * Collects startable Todo `C-xxx` cards in FIFO creation order (`seq ASC`, `createdAt ASC`),
 * optionally filtered by `projectId`.
 */
export function collectStartableTodoCards<
  C extends {
    id: string;
    projectId: string;
    status: string;
    subAgentId?: string | null;
    seq?: number;
    createdAt?: number;
  },
>(cards: readonly C[], projectId?: string | null): C[] {
  const pid = (projectId ?? "").trim();
  return cards
    .filter((c) => canTaskCardStartTodo(c) && (!pid || c.projectId === pid))
    .slice()
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0) || (a.createdAt ?? 0) - (b.createdAt ?? 0));
}

/**
 * Single Source of Truth: only `botKind === "dev"` projects backed by a real `.git` repository
 * (`isGitRepo === true`) belong in the Briefing V2 Release & Multi-Platform Sync section.
 * Non-dev (`ops` / `daily`) and non-Git folders are excluded.
 */
export function isProjectEligibleForReleaseSection(
  project: { botKind?: string | null; isGitRepo?: boolean | null } | null | undefined,
): boolean {
  if (!project) return false;
  if (project.botKind !== "dev") return false;
  return project.isGitRepo === true;
}

/**
 * Dual-track delivery classification for Briefing V2 round cards:
 * - `"engineering"`: Code/worktree delivery with `±` Diff inside `⚙ 工程信息`, merge-to-main,
 *   and multi-channel release lifecycle.
 * - `"creative"`: Non-code / creative / general delivery (music, writing, research, ops, non-git)
 *   that hides engineering chrome (`±` Diff & `⚙ 工程信息`), highlights output files/deliverables,
 *   and closes cleanly via one-click accept-archive without entering Pending Release.
 */
export type TaskCardDeliveryTrack = "engineering" | "creative";

export function resolveTaskCardDeliveryTrack(
  card: {
    kind?: string | null;
    isolationMode?: string | null;
    mergedCommit?: string | null;
  },
  project?: { botKind?: string | null; isGitRepo?: boolean | null } | null,
): TaskCardDeliveryTrack {
  const isNonDevProject = Boolean(project?.botKind && project.botKind !== "dev");
  if (isNonDevProject) return "creative";
  if (project?.isGitRepo === false && card.isolationMode !== "worktree") return "creative";
  if (card.isolationMode === "worktree") return "engineering";
  if (card.kind === "code") return "engineering";
  if (card.mergedCommit && card.mergedCommit.trim()) return "engineering";
  return "creative";
}

export function isCreativeDeliveryCard(
  card: {
    kind?: string | null;
    isolationMode?: string | null;
    mergedCommit?: string | null;
  },
  project?: { botKind?: string | null; isGitRepo?: boolean | null } | null,
): boolean {
  return resolveTaskCardDeliveryTrack(card, project) === "creative";
}

/**
 * Returns true when an agent is a free direct-chat standing companion
 * (`bypassOrchestrator === true` or `agentRole === "companion"`), which should never remain
 * pinned in Active `review` cards blocking user attention.
 */
export function isCompanionAgentLike(
  agent: { bypassOrchestrator?: boolean | null; agentRole?: string | null } | null | undefined,
): boolean {
  if (!agent) return false;
  return agent.bypassOrchestrator === true || agent.agentRole === "companion";
}

export interface CreativeCardOutputEntry {
  path: string;
  label: string;
  kind?: string;
  deliverableId?: string;
}

function basenameFromPath(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return rawPath.trim();
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

/**
 * Collects deduplicated output file/directory entries for a creative/general delivery card from
 * matching unarchived deliverables (same `subAgentId`) and the card's `changedFiles`.
 */
export function collectCreativeCardOutputs(
  card: {
    projectId: string;
    subAgentId?: string | null;
    changedFiles?: readonly string[] | null;
  },
  deliverables?: readonly {
    id: string;
    projectId?: string | null;
    subAgentId?: string | null;
    title?: string | null;
    path: string;
    kind?: string;
    status?: string;
  }[] | null,
): CreativeCardOutputEntry[] {
  const out: CreativeCardOutputEntry[] = [];
  const seen = new Set<string>();
  const normKey = (p: string) => p.trim().replace(/\\/g, "/").toLowerCase();

  if (Array.isArray(deliverables) && card.subAgentId) {
    for (const d of deliverables) {
      if (!d || d.status === "archived") continue;
      if (d.subAgentId !== card.subAgentId) continue;
      if (d.projectId && d.projectId !== card.projectId) continue;
      const p = (d.path ?? "").trim();
      if (!p) continue;
      const key = normKey(p);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        path: p,
        label: (d.title ?? "").trim() || basenameFromPath(p),
        kind: d.kind,
        deliverableId: d.id,
      });
    }
  }

  for (const raw of card.changedFiles ?? []) {
    const p = (raw ?? "").trim();
    if (!p) continue;
    const key = normKey(p);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      path: p,
      label: basenameFromPath(p),
    });
  }

  return out;
}
