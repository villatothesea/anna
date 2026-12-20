/**
 * Shared pure CLI quota & remaining-percentage helpers for Desktop and Mobile.
 */
import type {
  CliDriverId,
  CliUsageBucketDTO,
  CliUsageResultDTO,
  QuotaDisplayConfigDTO,
} from "./domain.ts";

export type QuotaTone = "green" | "amber" | "red";

/** Synthetic bucket IDs for fallback summary-only usage payloads (when `buckets` is empty). */
export const QUOTA_FALLBACK_5H_ID = "__window_5h__";
export const QUOTA_FALLBACK_WEEKLY_ID = "__window_weekly__";

const VALID_QUOTA_DRIVERS = new Set<CliDriverId>(["claude", "antigravity", "codex", "opencode"]);
const MAX_HIDDEN_BUCKETS = 256;

export const DEFAULT_QUOTA_DISPLAY_CONFIG: Readonly<QuotaDisplayConfigDTO> = {
  hiddenProviders: [],
  hiddenBuckets: [],
};

/** Structural usage shape compatible with both daemon `CliUsageResultDTO` and desktop `LocalProviderUsage`. */
export interface QuotaUsageLike {
  available?: boolean;
  fiveHourPct: number | null;
  fiveHourSummary: string;
  fiveHourReset: string;
  weeklyPct: number | null;
  weeklySummary: string;
  weeklyReset: string;
  buckets?: readonly CliUsageBucketDTO[];
}

export type ProviderQuotaSelectionState = "all" | "partial" | "none";

export interface ProviderQuotaSelectionSummary {
  state: ProviderQuotaSelectionState;
  visibleCount: number;
  totalCount: number;
}

export interface FilteredQuotaUsageResult {
  providerHidden: boolean;
  /** True when usage had raw entries/windows and user hid every single one of them. */
  allEntriesHidden: boolean;
  /** Visible real buckets when usage had `buckets.length > 0`, or empty in fallback mode. */
  visibleBuckets: CliUsageBucketDTO[];
  /** Whether fallback 5h window (when `buckets` is empty) is visible. */
  showFallback5h: boolean;
  /** Whether fallback weekly window (when `buckets` is empty) is visible. */
  showFallbackWeekly: boolean;
  /** True if at least one visible bucket or fallback window exists for detail rendering. */
  hasVisibleDetail: boolean;
  /** Derived remaining % (0..100) for visible 5h window (from visible buckets or fallback), or null. */
  fiveHourRemainingPct: number | null;
  /** Derived remaining % (0..100) for visible weekly window (from visible buckets or fallback), or null. */
  weeklyRemainingPct: number | null;
  /** First visible non-disabled bucket when neither 5h nor weekly is present (e.g. `Weekly · Fable`). */
  fallbackPrimaryBucket: CliUsageBucketDTO | null;
  /** True if at least one concrete numeric metric is visible for ticker/carousel rendering. */
  hasVisibleTickerMetric: boolean;
}

function clampPct(pct: number): number {
  if (typeof pct !== "number" || !Number.isFinite(pct)) return 0;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

export function remainingFromUsed(usedPct: number | null | undefined): number | null {
  if (typeof usedPct !== "number" || !Number.isFinite(usedPct)) return null;
  return Math.max(0, Math.min(100, Math.round(100 - usedPct)));
}

export function remainingTone(remainingPct: number | null): QuotaTone {
  if (remainingPct === null) return "green";
  if (remainingPct <= 15) return "red";
  if (remainingPct <= 35) return "amber";
  return "green";
}

export function formatRemainingPct(remainingPct: number | null): string {
  return remainingPct === null ? "—" : `${remainingPct}%`;
}

export function formatQuotaCheckedAt(ts: number | null | undefined): string | null {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return null;
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function quotaBucketKey(driver: CliDriverId, bucketId: string): string {
  return `${driver}:${bucketId.trim()}`;
}

/**
 * Safely normalizes any stored/incoming quota display filter configuration.
 * Legacy/absent values default to empty hide lists (all known & future items shown).
 */
export function normalizeQuotaDisplayConfig(raw: unknown): QuotaDisplayConfigDTO {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { hiddenProviders: [], hiddenBuckets: [] };
  }
  const obj = raw as Record<string, unknown>;

  const hiddenProviders: CliDriverId[] = [];
  const seenProviders = new Set<CliDriverId>();
  if (Array.isArray(obj.hiddenProviders)) {
    for (const item of obj.hiddenProviders) {
      if (typeof item === "string" && VALID_QUOTA_DRIVERS.has(item as CliDriverId)) {
        const drv = item as CliDriverId;
        if (!seenProviders.has(drv)) {
          seenProviders.add(drv);
          hiddenProviders.push(drv);
        }
      }
    }
  }

  const hiddenBuckets: string[] = [];
  const seenBuckets = new Set<string>();
  if (Array.isArray(obj.hiddenBuckets)) {
    for (const item of obj.hiddenBuckets) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim();
      const colonIdx = trimmed.indexOf(":");
      if (colonIdx <= 0 || colonIdx >= trimmed.length - 1) continue;
      const drv = trimmed.slice(0, colonIdx) as CliDriverId;
      const bucketId = trimmed.slice(colonIdx + 1).trim();
      if (!VALID_QUOTA_DRIVERS.has(drv) || !bucketId) continue;
      const canonical = `${drv}:${bucketId}`;
      if (!seenBuckets.has(canonical)) {
        seenBuckets.add(canonical);
        hiddenBuckets.push(canonical);
        if (hiddenBuckets.length >= MAX_HIDDEN_BUCKETS) break;
      }
    }
  }

  return { hiddenProviders, hiddenBuckets };
}

export function isQuotaProviderHidden(
  config: QuotaDisplayConfigDTO | null | undefined,
  driver: CliDriverId,
): boolean {
  if (!config || !Array.isArray(config.hiddenProviders)) return false;
  return config.hiddenProviders.includes(driver);
}

export function isQuotaBucketVisible(
  config: QuotaDisplayConfigDTO | null | undefined,
  driver: CliDriverId,
  bucketId: string,
): boolean {
  if (isQuotaProviderHidden(config, driver)) return false;
  if (!config || !Array.isArray(config.hiddenBuckets)) return true;
  const key = quotaBucketKey(driver, bucketId);
  return !config.hiddenBuckets.includes(key);
}

/**
 * Extracts a uniform list of quota entries for a provider (real `buckets` when present,
 * otherwise synthetic 5h / weekly fallback entries so Settings can render checkboxes uniformly).
 */
export function extractQuotaDisplayBuckets(
  usage: QuotaUsageLike | null | undefined,
): CliUsageBucketDTO[] {
  if (!usage || usage.available === false) return [];
  if (Array.isArray(usage.buckets) && usage.buckets.length > 0) {
    return usage.buckets.slice();
  }
  const out: CliUsageBucketDTO[] = [];
  const rem5h = remainingFromUsed(usage.fiveHourPct);
  if (rem5h !== null) {
    out.push({
      id: QUOTA_FALLBACK_5H_ID,
      groupName: "",
      label: "5h",
      window: "5h",
      usedPct: clampPct(usage.fiveHourPct ?? 0),
      remainingPct: rem5h,
      resetTime: null,
      resetLabel: usage.fiveHourReset || "—",
      summary: usage.fiveHourSummary,
    });
  }
  const remWk = remainingFromUsed(usage.weeklyPct);
  if (remWk !== null) {
    out.push({
      id: QUOTA_FALLBACK_WEEKLY_ID,
      groupName: "",
      label: "weekly",
      window: "weekly",
      usedPct: clampPct(usage.weeklyPct ?? 0),
      remainingPct: remWk,
      resetTime: null,
      resetLabel: usage.weeklyReset || "—",
      summary: usage.weeklySummary,
    });
  }
  return out;
}

/**
 * Computes provider-level tri-state visibility (`all` | `partial` | `none`) and counts.
 */
export function getProviderQuotaSelectionState(
  config: QuotaDisplayConfigDTO | null | undefined,
  driver: CliDriverId,
  bucketIds: readonly string[],
): ProviderQuotaSelectionSummary {
  const totalCount = bucketIds.length;
  if (isQuotaProviderHidden(config, driver)) {
    return { state: "none", visibleCount: 0, totalCount };
  }
  if (totalCount === 0) {
    return { state: "all", visibleCount: 0, totalCount: 0 };
  }
  let visibleCount = 0;
  for (const id of bucketIds) {
    if (isQuotaBucketVisible(config, driver, id)) {
      visibleCount += 1;
    }
  }
  const state: ProviderQuotaSelectionState =
    visibleCount === 0 ? "none" : visibleCount === totalCount ? "all" : "partial";
  return { state, visibleCount, totalCount };
}

/**
 * Immutable toggle for a single quota bucket.
 * When turning ON one bucket of a provider that was hidden as a whole, smoothly converts
 * the provider-level hide into per-bucket hides for the remaining unchecked sibling buckets.
 */
export function toggleQuotaBucketVisibility(
  config: QuotaDisplayConfigDTO | null | undefined,
  driver: CliDriverId,
  bucketId: string,
  allDriverBucketIds: readonly string[],
  visible?: boolean,
): QuotaDisplayConfigDTO {
  const cur = normalizeQuotaDisplayConfig(config);
  const targetId = bucketId.trim();
  if (!targetId) return cur;

  const targetKey = quotaBucketKey(driver, targetId);
  const currentlyVisible = isQuotaBucketVisible(cur, driver, targetId);
  const nextVisible = visible !== undefined ? visible : !currentlyVisible;

  const nextProviders = new Set<CliDriverId>(cur.hiddenProviders);
  const nextBuckets = new Set<string>(cur.hiddenBuckets);

  if (nextVisible) {
    if (nextProviders.has(driver)) {
      nextProviders.delete(driver);
      for (const id of allDriverBucketIds) {
        const cleanId = id.trim();
        if (cleanId && cleanId !== targetId) {
          nextBuckets.add(quotaBucketKey(driver, cleanId));
        }
      }
    }
    nextBuckets.delete(targetKey);
  } else {
    if (!nextProviders.has(driver)) {
      nextBuckets.add(targetKey);
    }
  }

  return normalizeQuotaDisplayConfig({
    hiddenProviders: Array.from(nextProviders),
    hiddenBuckets: Array.from(nextBuckets),
  });
}

/**
 * Immutable provider-level batch visibility update:
 * - `visible = true`: clears whole-provider hide and all per-bucket hides for `driver`.
 * - `visible = false`: marks entire `driver` hidden and cleans redundant per-bucket hides for `driver`.
 */
export function setQuotaProviderVisibility(
  config: QuotaDisplayConfigDTO | null | undefined,
  driver: CliDriverId,
  visible: boolean,
): QuotaDisplayConfigDTO {
  const cur = normalizeQuotaDisplayConfig(config);
  const prefix = `${driver}:`;
  const nextProviders = cur.hiddenProviders.filter((d) => d !== driver);
  const nextBuckets = cur.hiddenBuckets.filter((k) => !k.startsWith(prefix));
  if (!visible) {
    nextProviders.push(driver);
  }
  return normalizeQuotaDisplayConfig({
    hiddenProviders: nextProviders,
    hiddenBuckets: nextBuckets,
  });
}

/**
 * Single source of truth for filtering a provider's quota telemetry by user display config.
 * Used identically by Desktop LeftSidebar ticker/popover and Mobile topbar ticker/detail view.
 */
export function filterQuotaUsage(
  driver: CliDriverId,
  usage: QuotaUsageLike | null | undefined,
  config: QuotaDisplayConfigDTO | null | undefined,
): FilteredQuotaUsageResult {
  if (isQuotaProviderHidden(config, driver)) {
    return {
      providerHidden: true,
      allEntriesHidden: true,
      visibleBuckets: [],
      showFallback5h: false,
      showFallbackWeekly: false,
      hasVisibleDetail: false,
      fiveHourRemainingPct: null,
      weeklyRemainingPct: null,
      fallbackPrimaryBucket: null,
      hasVisibleTickerMetric: false,
    };
  }

  if (!usage || usage.available === false) {
    return {
      providerHidden: false,
      allEntriesHidden: false,
      visibleBuckets: [],
      showFallback5h: false,
      showFallbackWeekly: false,
      hasVisibleDetail: false,
      fiveHourRemainingPct: null,
      weeklyRemainingPct: null,
      fallbackPrimaryBucket: null,
      hasVisibleTickerMetric: false,
    };
  }

  if (Array.isArray(usage.buckets) && usage.buckets.length > 0) {
    const visibleBuckets = usage.buckets.filter((b) => isQuotaBucketVisible(config, driver, b.id));
    const activeBuckets = visibleBuckets.filter((b) => !b.disabled);
    const pickWindow = (win: "5h" | "weekly"): CliUsageBucketDTO | null => {
      if (driver === "antigravity") {
        return (
          activeBuckets.find((b) => b.window === win && /gemini/i.test(b.groupName)) ??
          activeBuckets.find((b) => b.window === win) ??
          null
        );
      }
      return activeBuckets.find((b) => b.window === win) ?? null;
    };
    const b5h = pickWindow("5h");
    const bWk = pickWindow("weekly");
    const fiveHourRemainingPct = b5h ? clampPct(b5h.remainingPct) : null;
    const weeklyRemainingPct = bWk ? clampPct(bWk.remainingPct) : null;
    const fallbackPrimaryBucket =
      fiveHourRemainingPct === null && weeklyRemainingPct === null
        ? (activeBuckets[0] ?? null)
        : null;
    return {
      providerHidden: false,
      allEntriesHidden: visibleBuckets.length === 0,
      visibleBuckets,
      showFallback5h: false,
      showFallbackWeekly: false,
      hasVisibleDetail: visibleBuckets.length > 0,
      fiveHourRemainingPct,
      weeklyRemainingPct,
      fallbackPrimaryBucket,
      hasVisibleTickerMetric:
        fiveHourRemainingPct !== null ||
        weeklyRemainingPct !== null ||
        fallbackPrimaryBucket !== null,
    };
  }

  const raw5h = remainingFromUsed(usage.fiveHourPct);
  const rawWk = remainingFromUsed(usage.weeklyPct);
  const hadAnyRaw = raw5h !== null || rawWk !== null;
  const showFallback5h = raw5h !== null && isQuotaBucketVisible(config, driver, QUOTA_FALLBACK_5H_ID);
  const showFallbackWeekly =
    rawWk !== null && isQuotaBucketVisible(config, driver, QUOTA_FALLBACK_WEEKLY_ID);

  return {
    providerHidden: false,
    allEntriesHidden: hadAnyRaw && !showFallback5h && !showFallbackWeekly,
    visibleBuckets: [],
    showFallback5h,
    showFallbackWeekly,
    hasVisibleDetail: showFallback5h || showFallbackWeekly,
    fiveHourRemainingPct: showFallback5h ? raw5h : null,
    weeklyRemainingPct: showFallbackWeekly ? rawWk : null,
    fallbackPrimaryBucket: null,
    hasVisibleTickerMetric: showFallback5h || showFallbackWeekly,
  };
}

export function hasConcreteQuotaData(u: CliUsageResultDTO | null | undefined): boolean {
  if (!u || !u.available) return false;
  if (remainingFromUsed(u.fiveHourPct) !== null) return true;
  if (remainingFromUsed(u.weeklyPct) !== null) return true;
  return Array.isArray(u.buckets) && u.buckets.some((b) => !b.disabled);
}

export interface SharedQuotaBucketGroup {
  groupName: string;
  items: CliUsageBucketDTO[];
}

export function groupQuotaBuckets(buckets: readonly CliUsageBucketDTO[] | undefined): SharedQuotaBucketGroup[] {
  if (!Array.isArray(buckets) || buckets.length === 0) return [];
  const groups = new Map<string, CliUsageBucketDTO[]>();
  for (const b of buckets) {
    if (b.disabled) continue;
    const key = b.groupName?.trim() || "";
    const list = groups.get(key) ?? [];
    list.push(b);
    groups.set(key, list);
  }
  return Array.from(groups.entries()).map(([groupName, items]) => ({ groupName, items }));
}

export const CLI_PROVIDER_DISPLAY_NAMES: Record<CliDriverId, string> = {
  antigravity: "Antigravity",
  claude: "Claude Code",
  codex: "Codex CLI",
  opencode: "OpenCode",
};

/** Canonical alphabetical (A–Z) provider order shared across Settings, Quota, and ModelPicker. */
export const CLI_PROVIDER_ORDER: readonly CliDriverId[] = [
  "antigravity",
  "claude",
  "codex",
  "opencode",
];

/** Canonical alphabetical (A–Z) order for quota-capable providers. */
export const QUOTA_PROVIDER_ORDER: readonly CliDriverId[] = [
  "antigravity",
  "claude",
  "codex",
];

export function compareCliProvidersAlpha(
  a: { id: CliDriverId; name?: string; displayName?: string },
  b: { id: CliDriverId; name?: string; displayName?: string },
): number {
  const labelA = (a.displayName ?? a.name ?? CLI_PROVIDER_DISPLAY_NAMES[a.id] ?? a.id).trim();
  const labelB = (b.displayName ?? b.name ?? CLI_PROVIDER_DISPLAY_NAMES[b.id] ?? b.id).trim();
  const byLabel = labelA.localeCompare(labelB, "en", { sensitivity: "base" });
  if (byLabel !== 0) return byLabel;
  return a.id.localeCompare(b.id, "en", { sensitivity: "base" });
}

export function sortCliProvidersAlpha<
  T extends { id: CliDriverId; name?: string; displayName?: string },
>(providers: readonly T[]): T[] {
  return [...providers].sort(compareCliProvidersAlpha);
}
