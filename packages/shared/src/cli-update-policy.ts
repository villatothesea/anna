/**
 * Single Source of Truth for CLI update ignore versions & actionable update gating
 * shared across `@anna/shared`, `@anna/daemon`, `apps/desktop`, and `apps/mobile-demo`.
 *
 * Pure module (zero Node/Bun/DOM dependencies).
 */
import type { CliDriverId, CliUpdateStatus } from "./domain.ts";

export type IgnoredCliUpdateVersionsMap = Partial<Record<CliDriverId, string>>;

export interface CliUpdateLike {
  cli: CliDriverId;
  latestVersion?: string | null;
  updateAvailable?: boolean;
  status?: CliUpdateStatus | string;
}

const VALID_CLI_IDS = new Set<CliDriverId>(["claude", "antigravity", "codex", "opencode"]);

/**
 * Normalizes a CLI version token for reliable equality comparison & persistence:
 * trims surrounding whitespace, strips a leading `v`/`V`, caps length at 120 chars.
 * Returns `null` when empty or invalid.
 */
export function normalizeCliVersionToken(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/^v/i, "").trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 120);
}

/** Sanitizes a persisted or incoming `ignoredCliUpdateVersions` map. */
export function normalizeIgnoredCliUpdateVersions(raw: unknown): IgnoredCliUpdateVersionsMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: IgnoredCliUpdateVersionsMap = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!VALID_CLI_IDS.has(k as CliDriverId)) continue;
    const norm = normalizeCliVersionToken(v);
    if (norm) {
      out[k as CliDriverId] = norm;
    }
  }
  return out;
}

/**
 * Merges a partial `ignoredCliUpdateVersions` patch onto the current map.
 * Passing `null` or `""` for a CLI clears its ignored version entry.
 */
export function mergeIgnoredCliUpdateVersions(
  current: IgnoredCliUpdateVersionsMap | undefined,
  patch: Record<string, string | null | undefined> | undefined,
): IgnoredCliUpdateVersionsMap {
  const next: IgnoredCliUpdateVersionsMap = { ...normalizeIgnoredCliUpdateVersions(current) };
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    return next;
  }
  for (const [k, v] of Object.entries(patch)) {
    if (!VALID_CLI_IDS.has(k as CliDriverId)) continue;
    const cli = k as CliDriverId;
    if (v === null) {
      delete next[cli];
      continue;
    }
    if (v === undefined) continue;
    const norm = normalizeCliVersionToken(v);
    if (norm) {
      next[cli] = norm;
    } else {
      delete next[cli];
    }
  }
  return next;
}

/**
 * Returns `true` when `latestVersion` matches the version explicitly ignored for `cli`.
 * When upstream publishes a different/newer `latestVersion`, this automatically returns `false`.
 */
export function isCliUpdateVersionIgnored(
  cli: CliDriverId,
  latestVersion: string | null | undefined,
  ignoredMap: IgnoredCliUpdateVersionsMap | null | undefined,
): boolean {
  if (!ignoredMap) return false;
  const ignoredVer = normalizeCliVersionToken(ignoredMap[cli]);
  if (!ignoredVer) return false;
  const targetVer = normalizeCliVersionToken(latestVersion);
  if (!targetVer) return false;
  return ignoredVer === targetVer;
}

/**
 * Determines whether a CLI update entry should count as an actionable update notice
 * (for TopBar settings dot & update indicator gating).
 *
 * Rules:
 * - Disabled providers (`providerEnabled !== true`) NEVER trigger update notices.
 * - Completed (`status === "updated"`) or non-available entries never trigger notices.
 * - Entries whose `latestVersion` matches `ignoredMap[cli]` do not trigger notices
 *   (unless an active `queued_idle` / `updating` operation is already in progress).
 */
export function isCliUpdateActionable(
  update: CliUpdateLike | null | undefined,
  providerEnabled: boolean,
  ignoredMap: IgnoredCliUpdateVersionsMap | null | undefined,
): boolean {
  if (!providerEnabled) return false;
  if (!update || !update.updateAvailable || update.status === "updated") return false;
  if (update.status === "queued_idle" || update.status === "updating") return true;
  if (isCliUpdateVersionIgnored(update.cli, update.latestVersion, ignoredMap)) return false;
  return true;
}
