import { commitsMatch } from "./briefing-state";
import type {
  ReleaseProfileDTO,
  ReleaseProfileKind,
  ReleaseProfileMode,
} from "./domain";

/** Origin of a channel definition / watermark record. */
export type ReleaseChannelSource =
  | "fallback"
  | "declared"
  | "sniffed"
  | "organic"
  | "settings";

/** Five-state synchronization classification for a single release channel. */
export type ChannelSyncState =
  | "packaging"
  | "behind"
  | "synced"
  | "unaffected_behind"
  | "never_released";

/** How a settled R-xxx release was recorded (`build` = confirm/package, `record` = verified external/installed artifact). */
export type ReleaseSettlementKind = "build" | "record";

/** Per-channel settlement receipt attached to a TaskCard (`task_cards.channel_releases_json`). */
export interface TaskCardChannelReleaseEntryDTO {
  releaseId: string;
  releaseCode: string;
  version?: string | null;
  releasedAt: number;
}

/** Remote artifact verification digest (used when building on a remote SSH host such as macOS). */
export interface ReleaseRemoteArtifactDTO {
  path: string;
  sha256: string;
  sizeBytes: number;
  host?: string;
}

/** Input contract for `release.record` RPC & `anna_manage_release(action: "record")`. */
export interface ReleaseRecordParamsDTO {
  projectId: string;
  /** Target release channel ID (e.g. `mac-public`, `local-plugin`, `mobile-ota`; auto-grows when undeclared). */
  channelId: string;
  /** Human-readable name when organically growing an undeclared channel. */
  channelName?: string;
  /** Version label (e.g. `1.4.2`, `0.1.0`); auto-extracted from artifact / versionSource / Git tag if omitted. */
  version?: string;
  /** Git commit anchored to this artifact (defaults to integration branch HEAD). */
  targetCommit?: string;
  /** Local artifact file/directory paths (supports `~/` expansion and glob patterns). */
  artifactPaths?: string[];
  /** Verified remote artifact digests when the binary lives on a remote SSH build host. */
  remoteArtifacts?: ReleaseRemoteArtifactDTO[];
  /** Release notes shown inside R-xxx summary. */
  summaryMd?: string;
  /** Optional: persist newly grown channel into `.anna/releases.json` (default false). */
  persistToManifest?: boolean;
}

/** Per-channel automatic version bump policy (`none` = never consume version; `padded_patch` = zero-padded patch like `0.1.003` -> `0.1.004`). */
export type ReleaseVersionBump = "none" | "patch" | "minor" | "major" | "padded_patch";

/** Declarative per-channel version policy stored in `.anna/releases.json` (`versionPolicy`). */
export interface ReleaseVersionPolicyDTO {
  bump: ReleaseVersionBump;
  /** Optional zero-padding width for `padded_patch` (1..8; defaults to preserving existing patch width or 3). */
  padWidth?: number;
  /** Optional explicit version prefix (e.g. `"v"` or `""`); omitted preserves existing leading `v`/`V`. */
  prefix?: string | null;
}

/** Computed channel version preview/execution plan. */
export interface ComputedChannelVersionResult {
  currentVersion: string | null;
  nextVersion: string | null;
  bump: ReleaseVersionBump;
  willBump: boolean;
}

/** Live per-channel watermark & synchronization status pushed via `ProjectSummaryDTO.releaseSync`. */
export interface ChannelWatermarkStatusDTO {
  id: string;
  name: string;
  description?: string | null;
  mode: ReleaseProfileMode;
  kind?: ReleaseProfileKind | null;
  source: ReleaseChannelSource;
  version: string | null;
  /** Current version read from channel `versionSource` (single source of truth) or watermark fallback. */
  currentVersion?: string | null;
  /** Predicted next version for this channel according to `versionPolicy` (equals `currentVersion` when `bump === "none"`). */
  nextVersion?: string | null;
  /** Effective channel version policy (defaults to `{ bump: "none" }`). */
  versionPolicy?: ReleaseVersionPolicyDTO;
  /** Optional externalized post-publish checklist steps declared on this channel. */
  postPublishSteps?: string[];
  lastReleaseCode: string | null;
  lastReleaseCommit: string | null;
  lastReleasedAt: number | null;
  behindCards: number;
  behindCommits: number | null;
  untrackedAffectingCommits: number;
  state: ChannelSyncState;
}

/** Per-project multi-channel synchronization summary attached to `ProjectSummaryDTO`. */
export interface ProjectReleaseSyncSummaryDTO {
  headCommit: string | null;
  hasManifest: boolean;
  /** True when `!hasManifest` and read-only repo sniffing found a multi-channel or sharper release structure. */
  sniffAvailable: boolean;
  sniffChannelNames?: string[];
  channels: ChannelWatermarkStatusDTO[];
}

/** Result of `release.sniff` / `anna_manage_release(action: "sniff")`. */
export interface ReleaseSniffResultDTO {
  projectId: string;
  hasManifest: boolean;
  manifestPath: string;
  channels: ReleaseProfileDTO[];
  recommended: boolean;
  reason?: string;
}

/** Alias unifying Release V2.5 channel config with backward-compatible `ReleaseProfileDTO`. */
export type ReleaseChannelConfigDTO = ReleaseProfileDTO;

export type ReleaseGlobMatcher = (filePath: string, pattern: string) => boolean;

/** Normalizes a repo-relative path to forward slashes without leading `./` or `/`. */
export function normalizeRepoPath(filePath: string): string {
  return (filePath ?? "")
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "")
    .replace(/^\/+/, "")
    .trim();
}

/** Normalizes a channel identifier to lowercase trimmed form. */
export function normalizeChannelId(id: string | null | undefined): string {
  return (id ?? "").trim().toLowerCase();
}

/** Returns true when a channel participates in settling `merged_unreleased` C-xxx cards. */
export function isFormalSettlingChannel(
  ch: { settlesCards?: boolean; kind?: string | null } | null | undefined,
): boolean {
  if (!ch) return false;
  if (ch.settlesCards === false) return false;
  return ch.kind !== "preview";
}

/**
 * Returns true when `changedFiles` is non-empty and EVERY modified file is purely
 * documentation (`*.md`, `docs/**`, `AGENTS.md`, `CLAUDE.md`) or tests (`*.test.*`, `*.spec.*`).
 * Pure docs / pure test merges auto-archive on merge settlement instead of entering Pending Release.
 */
export function isDocsOrTestsOnlyChangedFiles(changedFiles: readonly string[]): boolean {
  const normalized = changedFiles.map(normalizeRepoPath).filter(Boolean);
  if (normalized.length === 0) return false;
  return normalized.every(
    (file) =>
      /(^|\/)docs\//i.test(file) ||
      /\.md$/i.test(file) ||
      /(^|\/)(AGENTS|CLAUDE)\.md$/i.test(file) ||
      /\.(test|spec)\.[a-z0-9]+$/i.test(file),
  );
}

/**
 * Returns true when `candidate` matches a channel's canonical `id`, any declared `aliases`,
 * or (case-insensitively) its `name`.
 */
export function channelMatchesIdentifier(
  channel: { id: string; name?: string | null; aliases?: readonly string[] | null },
  candidate: string | null | undefined,
): boolean {
  const needle = normalizeChannelId(candidate);
  if (!needle) return false;
  if (normalizeChannelId(channel.id) === needle) return true;
  if (Array.isArray(channel.aliases)) {
    for (const alias of channel.aliases) {
      if (normalizeChannelId(alias) === needle) return true;
    }
  }
  if (channel.name && normalizeChannelId(channel.name) === needle) return true;
  return false;
}

/** Canonicalizes a raw channel ID against a list of channel definitions (resolving aliases). */
export function canonicalizeChannelId(
  rawId: string,
  channels: readonly { id: string; aliases?: readonly string[] | null }[],
): string {
  const needle = normalizeChannelId(rawId);
  if (!needle) return "";
  for (const ch of channels) {
    if (normalizeChannelId(ch.id) === needle) return normalizeChannelId(ch.id);
    if (Array.isArray(ch.aliases) && ch.aliases.some((a) => normalizeChannelId(a) === needle)) {
      return normalizeChannelId(ch.id);
    }
  }
  return needle;
}

// ============================================================================
// Pure-TS Glob Matcher (QuickJS / Browser / Fallback)
// ============================================================================

const GLOB_REGEX_CACHE = new Map<string, RegExp>();
const MAX_GLOB_CACHE = 256;

function compileGlobToRegExp(rawPattern: string): RegExp {
  const pattern = normalizeRepoPath(rawPattern);
  const cached = GLOB_REGEX_CACHE.get(pattern);
  if (cached) return cached;

  let regex = "^";
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i]!;
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        // `**/` matches zero or more directories; trailing `**` matches anything
        if (pattern[i + 2] === "/") {
          regex += "(?:.*/)?";
          i += 3;
        } else {
          regex += ".*";
          i += 2;
        }
      } else {
        regex += "[^/]*";
        i += 1;
      }
    } else if (ch === "?") {
      regex += "[^/]";
      i += 1;
    } else if (ch === "{") {
      const close = pattern.indexOf("}", i + 1);
      if (close > i) {
        const parts = pattern
          .slice(i + 1, close)
          .split(",")
          .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        regex += `(?:${parts.join("|")})`;
        i = close + 1;
      } else {
        regex += "\\{";
        i += 1;
      }
    } else if (/[.+^$()|[\]\\]/.test(ch)) {
      regex += `\\${ch}`;
      i += 1;
    } else {
      regex += ch;
      i += 1;
    }
  }
  regex += "$";
  const compiled = new RegExp(regex, "i");
  if (GLOB_REGEX_CACHE.size >= MAX_GLOB_CACHE) {
    const firstKey = GLOB_REGEX_CACHE.keys().next().value;
    if (firstKey !== undefined) GLOB_REGEX_CACHE.delete(firstKey);
  }
  GLOB_REGEX_CACHE.set(pattern, compiled);
  return compiled;
}

/** Pure-TS glob matcher supporting `*`, `**`, `?`, `{a,b}` (zero runtime dependencies). */
export function matchesReleaseGlob(filePath: string, pattern: string): boolean {
  const normFile = normalizeRepoPath(filePath);
  const normPattern = normalizeRepoPath(pattern);
  if (!normFile || !normPattern) return false;
  if (normPattern === "**" || normPattern === "**/*") return true;
  return compileGlobToRegExp(normPattern).test(normFile);
}

export interface ChannelPathRuleLike {
  id: string;
  paths?: readonly string[] | null;
  excludePaths?: readonly string[] | null;
  /** When true, strictly triggered only by explicit `paths` matches; never receives unmatched-file fallback fan-out. */
  strictPaths?: boolean;
  settlesCards?: boolean;
  kind?: string | null;
}

const NATIVE_SHELL_CHANNEL_ID_RE = /(^|[-_])(apk|ipa|ios|android-apk|native-shell)($|[-_])/i;
const NATIVE_SHELL_PATH_RE =
  /(^|\/)(android|ios)(\/|$)|capacitor\.config|build\.gradle|podfile|info\.plist|\.(xcodeproj|xcworkspace)(\/|$)/i;

/**
 * Returns true when a channel uses strict path matching and MUST NOT participate in
 * unmatched-file fallback fan-out:
 * 1. Explicit `strictPaths: true` (and `strictPaths: false` explicitly opts out).
 * 2. Implicit guard for native mobile shell channels (`mobile-apk`, `ios`, `mobile-ios`, etc.)
 *    that declare specific native directory/config `paths` (excluding wildcard `**`).
 */
export function isStrictPathsChannel(
  channel: Pick<ChannelPathRuleLike, "id" | "paths" | "strictPaths"> | null | undefined,
): boolean {
  if (!channel) return false;
  if (channel.strictPaths === true) return true;
  if (channel.strictPaths === false) return false;

  const paths = Array.isArray(channel.paths)
    ? channel.paths.map(normalizeRepoPath).filter(Boolean)
    : [];
  if (paths.length === 0) return false;
  if (paths.some((p) => p === "**" || p === "**/*")) return false;

  const id = normalizeChannelId(channel.id);
  if (!NATIVE_SHELL_CHANNEL_ID_RE.test(id)) return false;
  return paths.some((p) => NATIVE_SHELL_PATH_RE.test(p));
}

/**
 * Evaluates whether a single repo-relative file affects a specific release channel:
 * - Returns `"excluded"` when any `excludePaths` pattern matches.
 * - Returns `"matched"` when `paths` is non-empty and any `paths` pattern matches,
 *   or when `paths` is omitted/empty (default `["**"]`).
 * - Returns `"unmatched"` otherwise.
 */
export function evaluateFileAgainstChannel(
  filePath: string,
  channel: Pick<ChannelPathRuleLike, "paths" | "excludePaths">,
  matchFn: ReleaseGlobMatcher = matchesReleaseGlob,
): "matched" | "excluded" | "unmatched" {
  const norm = normalizeRepoPath(filePath);
  if (!norm) return "unmatched";
  if (Array.isArray(channel.excludePaths) && channel.excludePaths.length > 0) {
    for (const pat of channel.excludePaths) {
      if (pat && matchFn(norm, pat)) return "excluded";
    }
  }
  if (!Array.isArray(channel.paths) || channel.paths.length === 0) {
    return "matched";
  }
  for (const pat of channel.paths) {
    if (pat && matchFn(norm, pat)) return "matched";
  }
  return "unmatched";
}

/**
 * Returns true if ANY file in `changedFiles` affects the given channel (respecting `excludePaths` & `paths`).
 */
export function doesAnyFileAffectChannel(
  changedFiles: readonly string[],
  channel: Pick<ChannelPathRuleLike, "paths" | "excludePaths">,
  formalChannels?: readonly ChannelPathRuleLike[],
  matchFn: ReleaseGlobMatcher = matchesReleaseGlob,
): boolean {
  const normalized = changedFiles.map(normalizeRepoPath).filter(Boolean);
  if (normalized.length === 0) return false;
  if (formalChannels && formalChannels.length >= 2) {
    const inferred = inferCardAffectedChannels(formalChannels, normalized, matchFn);
    if (inferred.autoExempt) return false;
    const targetId = normalizeChannelId((channel as { id?: string }).id);
    if (targetId) {
      return inferred.affectedChannels.some((id) => normalizeChannelId(id) === targetId);
    }
  }
  return normalized.some((f) => evaluateFileAgainstChannel(f, channel, matchFn) === "matched");
}

/**
 * Single Source of Truth for inferring affected formal release channels from `changedFiles` (`anna-releases-v2` strict matching):
 * 1. Pure docs/tests (`isDocsOrTestsOnlyChangedFiles`) → `{ autoExempt: true, affectedChannels: [] }`.
 * 2. Single formal channel:
 *    - If `isStrictPathsChannel(sole)` is true, requires at least one matched file; otherwise `{ autoExempt: true, affectedChannels: [] }`.
 *    - Otherwise `[soleChannel.id]` unless every changed file is explicitly excluded.
 * 3. Multi formal channels (`>= 2`):
 *    - Rule A (Per-file no-diffusion): once a file matches at least one channel's `paths` (not excluded),
 *      that file belongs ONLY to its matched channel(s).
 *    - Rule B (Card-level no-diffusion): once ANY file in a card directly matches at least one channel,
 *      remaining unmatched misc files in the same card (e.g. `scripts/launch-showcase.ps1`, `README.md`, `apps/website/**`)
 *      DO NOT fan out to other unmatched channels.
 *    - Rule C (Whole-card unmatched fallback): when NO file in the card matches any channel's `paths`,
 *      fallback fan-out ONLY targets non-excluded channels that are NOT `strictPaths`
 *      (skipping explicit `strictPaths: true` as well as native shell `mobile-apk` / `ios` channels with native `paths`).
 *    - If no eligible channel remains after Rules A–C, returns `{ autoExempt: true, affectedChannels: [] }`.
 */
export function inferCardAffectedChannels(
  channels: readonly ChannelPathRuleLike[],
  changedFiles: readonly string[],
  matchFn: ReleaseGlobMatcher = matchesReleaseGlob,
): { autoExempt: boolean; affectedChannels: string[] } {
  const normalizedFiles = changedFiles.map(normalizeRepoPath).filter(Boolean);
  if (normalizedFiles.length > 0 && isDocsOrTestsOnlyChangedFiles(normalizedFiles)) {
    return { autoExempt: true, affectedChannels: [] };
  }

  const formal = channels.filter((ch) => isFormalSettlingChannel(ch));
  if (formal.length === 0) {
    return { autoExempt: false, affectedChannels: [] };
  }

  if (formal.length === 1) {
    const sole = formal[0]!;
    if (normalizedFiles.length === 0) {
      return { autoExempt: false, affectedChannels: [normalizeChannelId(sole.id)] };
    }
    if (isStrictPathsChannel(sole)) {
      const anyMatched = normalizedFiles.some(
        (f) => evaluateFileAgainstChannel(f, sole, matchFn) === "matched",
      );
      if (!anyMatched) {
        return { autoExempt: true, affectedChannels: [] };
      }
      return { autoExempt: false, affectedChannels: [normalizeChannelId(sole.id)] };
    }
    const allExcluded = normalizedFiles.every(
      (f) => evaluateFileAgainstChannel(f, sole, matchFn) === "excluded",
    );
    if (allExcluded) {
      return { autoExempt: true, affectedChannels: [] };
    }
    return { autoExempt: false, affectedChannels: [normalizeChannelId(sole.id)] };
  }

  if (normalizedFiles.length === 0) {
    const nonStrict = formal.filter((c) => !isStrictPathsChannel(c));
    const target = nonStrict.length > 0 ? nonStrict : formal;
    return {
      autoExempt: false,
      affectedChannels: target.map((c) => normalizeChannelId(c.id)),
    };
  }

  const directHit = new Set<string>();
  const fallbackHit = new Set<string>();
  for (const file of normalizedFiles) {
    const matchedForFile: string[] = [];
    const fallbackEligibleForFile: string[] = [];
    for (const ch of formal) {
      const id = normalizeChannelId(ch.id);
      const verdict = evaluateFileAgainstChannel(file, ch, matchFn);
      if (verdict === "matched") {
        matchedForFile.push(id);
      } else if (verdict === "unmatched" && !isStrictPathsChannel(ch)) {
        fallbackEligibleForFile.push(id);
      }
    }
    if (matchedForFile.length > 0) {
      // Rule A: per-file explicit match only assigns matched channel(s)
      for (const id of matchedForFile) directHit.add(id);
    } else if (fallbackEligibleForFile.length > 0) {
      // Rule C candidate: only used if the entire card has zero direct hits
      for (const id of fallbackEligibleForFile) fallbackHit.add(id);
    }
  }

  // Rule B: if any file in the card matched a channel, unmatched misc files do NOT diffuse
  const hit = directHit.size > 0 ? directHit : fallbackHit;

  if (hit.size === 0) {
    // Every changed file was excluded or unmatched with all remaining channels strictPaths
    return { autoExempt: true, affectedChannels: [] };
  }

  const ordered = formal
    .map((c) => normalizeChannelId(c.id))
    .filter((id) => hit.has(id));
  return { autoExempt: false, affectedChannels: ordered };
}

export interface CardChannelCoverageResult {
  required: string[];
  covered: string[];
  remaining: string[];
  allCovered: boolean;
  /** True when all required channels were covered solely via exemption (no actual release covered them). */
  allExemptOnly: boolean;
}

/**
 * Evaluates exact per-channel coverage for a `merged_unreleased` TaskCard (§2.4):
 * - `required(c) = (affectedChannels ∩ F) !== ∅ ? (affectedChannels ∩ F) : F`
 * - `covered(c)  = releasedChannels ∪ exemptedChannels ∪ ancestorSatisfiedChannels`
 * - `allCovered  = required(c) ⊆ covered(c)`
 */
export function computeCardChannelCoverage(
  card: {
    affectedChannels?: readonly string[] | null;
    releasedChannels?: readonly string[] | null;
    exemptedChannels?: readonly string[] | null;
  },
  formalChannels: readonly { id: string; aliases?: readonly string[] | null }[],
  ancestorSatisfiedChannelIds?: readonly string[],
): CardChannelCoverageResult {
  const formalIds = Array.from(
    new Set(formalChannels.map((c) => normalizeChannelId(c.id)).filter(Boolean)),
  );
  const formalSet = new Set(formalIds);

  const canon = (list: readonly string[] | null | undefined): string[] => {
    if (!Array.isArray(list)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of list) {
      const id = canonicalizeChannelId(raw, formalChannels);
      if (id && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  };

  const affected = canon(card.affectedChannels).filter((id) =>
    formalSet.size > 0 ? formalSet.has(id) : true,
  );
  const required =
    formalIds.length === 0
      ? affected
      : affected.length > 0
        ? affected
        : formalIds;

  const released = new Set(canon(card.releasedChannels));
  const exempted = new Set(canon(card.exemptedChannels));
  const ancestorSatisfied = new Set(canon(ancestorSatisfiedChannelIds));

  const coveredSet = new Set<string>([...released, ...exempted, ...ancestorSatisfied]);
  const remaining = required.filter((id) => !coveredSet.has(id));
  const allCovered = required.length === 0 ? true : remaining.length === 0;
  const anyReleasedOrAncestor = required.some((id) => released.has(id) || ancestorSatisfied.has(id));
  const allExemptOnly = allCovered && required.length > 0 && !anyReleasedOrAncestor;

  return {
    required,
    covered: Array.from(coveredSet),
    remaining,
    allCovered,
    allExemptOnly,
  };
}

/**
 * Classifies a formal release channel into one of 5 sync states (§2.4 & §5.1).
 */
export function classifyChannelSyncState(input: {
  isPackaging?: boolean;
  lastReleaseCommit: string | null | undefined;
  headCommit: string | null | undefined;
  behindCards: number;
  untrackedAffectingCommits: number;
}): ChannelSyncState {
  if (input.isPackaging) return "packaging";
  const last = (input.lastReleaseCommit ?? "").trim();
  if (!last) return "never_released";
  const head = (input.headCommit ?? "").trim();
  if (head && commitsMatch(last, head)) return "synced";
  if (input.behindCards > 0 || input.untrackedAffectingCommits > 0) return "behind";
  return "unaffected_behind";
}

export interface ProjectReleaseSyncOverview {
  isSingleChannel: boolean;
  hasChannels: boolean;
  hasPackaging: boolean;
  hasBehind: boolean;
  hasNeverReleased: boolean;
  /** True when every channel is synced or unaffected_behind (and none packaging/behind/never_released). */
  allSynced: boolean;
  behindChannelCount: number;
  totalBehindCards: number;
  primaryChannel: ChannelWatermarkStatusDTO | null;
}

/** Aggregates a project's `ProjectReleaseSyncSummaryDTO` for Desktop & Mobile adaptive UI rendering. */
export function summarizeProjectReleaseSync(
  sync: ProjectReleaseSyncSummaryDTO | null | undefined,
): ProjectReleaseSyncOverview {
  const channels = sync?.channels ?? [];
  if (channels.length === 0) {
    return {
      isSingleChannel: true,
      hasChannels: false,
      hasPackaging: false,
      hasBehind: false,
      hasNeverReleased: false,
      allSynced: false,
      behindChannelCount: 0,
      totalBehindCards: 0,
      primaryChannel: null,
    };
  }
  let hasPackaging = false;
  let hasBehind = false;
  let hasNeverReleased = false;
  let behindChannelCount = 0;
  let totalBehindCards = 0;

  for (const ch of channels) {
    if (ch.state === "packaging") hasPackaging = true;
    if (ch.state === "behind") {
      hasBehind = true;
      behindChannelCount += 1;
    }
    if (ch.state === "never_released") {
      hasNeverReleased = true;
      if (ch.behindCards > 0) behindChannelCount += 1;
    }
    totalBehindCards = Math.max(totalBehindCards, ch.behindCards);
  }

  const allSynced = channels.every(
    (ch) => ch.state === "synced" || ch.state === "unaffected_behind",
  );
  return {
    isSingleChannel: channels.length === 1,
    hasChannels: true,
    hasPackaging,
    hasBehind,
    hasNeverReleased,
    allSynced,
    behindChannelCount,
    totalBehindCards,
    primaryChannel: channels[0] ?? null,
  };
}

/** Validates a 64-character hex SHA-256 digest while rejecting trivial all-same fake hashes (e.g. `0000...`). */
export function isValidNonTrivialSha256(sha256: string | null | undefined): boolean {
  const clean = (sha256 ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) return false;
  // Reject trivial fake digests like all zeros or single repeated hex char
  if (/^([0-9a-f])\1{63}$/.test(clean)) return false;
  return true;
}

/**
 * Resolves a concise, non-technical human description for a release channel:
 * 1. Explicit `description` declared in `.anna/releases.json` / settings always wins.
 * 2. Built-in friendly fallback keyed by channel `id` / `kind` / `mode` so non-programmers
 *    immediately know what each channel builds.
 */
export function resolveChannelHumanDescription(
  channel: {
    id?: string | null;
    description?: string | null;
    kind?: string | null;
    mode?: string | null;
  } | null | undefined,
  locale: "zh" | "en" = "zh",
): string {
  const explicit = (channel?.description ?? "").trim();
  if (explicit) return explicit;

  const id = normalizeChannelId(channel?.id);
  const kind = (channel?.kind ?? "").trim().toLowerCase();
  const mode = (channel?.mode ?? "").trim().toLowerCase();
  const isZh = locale !== "en";

  if (id === "desktop" || id === "portable") {
    return isZh ? "电脑端主程序" : "Desktop main app";
  }
  if (id === "mobile-ota" || id.includes("ota")) {
    return isZh ? "手机端免重装热更" : "Mobile OTA hot update";
  }
  if (id === "mobile-apk" || id.includes("apk") || id.includes("android")) {
    return isZh ? "安卓完整安装包（仅改原生底层需打）" : "Android APK (only for native changes)";
  }
  if (id === "local-plugin" || id === "plugin") {
    return isZh ? "本机插件安装" : "Local plugin install";
  }
  if (id === "public-plugin") {
    return isZh ? "公开插件包" : "Public plugin package";
  }
  if (id === "win-local") {
    return isZh ? "Windows 本机运行版" : "Windows local build";
  }
  if (id === "win-public") {
    return isZh ? "Windows 公开安装包" : "Windows public installer";
  }
  if (id === "mac-public" || id.includes("mac")) {
    return isZh ? "macOS 公开安装包" : "macOS public installer";
  }
  if (kind === "preview" || id.includes("preview") || id === "dev") {
    return isZh ? "开发测试预览包（不清零待发）" : "Dev preview build (keeps pending)";
  }
  if (mode === "milestone" || id === "milestone") {
    return isZh ? "里程碑归档记录" : "Milestone archive";
  }
  if (mode === "record") {
    return isZh ? "外部构建登记" : "External build record";
  }
  if (id === "local" || kind === "local") {
    return isZh ? "本机运行安装版" : "Local install build";
  }
  if (id === "public" || kind === "public") {
    return isZh ? "公开发布包" : "Public release package";
  }
  return isZh ? "常规版本发布" : "Standard release";
}

/**
 * Filters a project's `merged_unreleased` TaskCards down to ONLY the cards that genuinely
 * affect and still need to be shipped on `channelId` (Single Source of Truth shared with daemon).
 * Preview channels return all pending cards since a preview build reflects current HEAD.
 */
export function filterPendingCardsForChannel<
  T extends {
    affectedChannels?: readonly string[] | null;
    releasedChannels?: readonly string[] | null;
    exemptedChannels?: readonly string[] | null;
  },
>(
  cards: readonly T[],
  channelId: string,
  formalChannels: readonly { id: string; aliases?: readonly string[] | null }[],
  opts?: { isPreview?: boolean },
): T[] {
  if (!Array.isArray(cards) || cards.length === 0) return [];
  if (opts?.isPreview) return [...cards];
  const targetCanon = canonicalizeChannelId(channelId, formalChannels);
  if (!targetCanon) return [...cards];
  if (formalChannels.length <= 1) {
    return cards.filter((card) => {
      const cov = computeCardChannelCoverage(card, formalChannels);
      return cov.required.length === 0 || cov.remaining.includes(targetCanon);
    });
  }
  return cards.filter((card) => {
    const cov = computeCardChannelCoverage(card, formalChannels);
    return cov.remaining.includes(targetCanon);
  });
}

/**
 * Determines whether a channel's single-release action & batch-select checkbox in the
 * Release Channel picker should be disabled (grayed out) to prevent accidental duplicate builds.
 * - Preview channels (`settlesCards: false` or `kind === "preview"`) remain always clickable.
 * - Channels with pending changes (`hasPending`) remain clickable.
 * - Formal channels already synced (`synced` / `unaffected_behind`) or already built for current HEAD
 *   (or actively `packaging`) with zero pending changes are disabled.
 */
export function isChannelReleaseActionDisabled(input: {
  isPreview: boolean;
  hasPending: boolean;
  isSynced: boolean;
  isBuilt: boolean;
  isPackaging?: boolean;
}): boolean {
  if (input.isPackaging) return true;
  if (input.isPreview) return false;
  if (input.hasPending) return false;
  return input.isSynced || input.isBuilt;
}

/**
 * Formats a concise short channel tag for compact `✓ 桌面` / `✓ 手机` / `✓ 本地` badges on C-xxx cards.
 * Strips parenthetical paths and redundant packaging suffixes while preserving channel identity.
 */
export function formatCompactChannelShortLabel(
  channel: { id: string; name?: string | null },
  locale: "zh" | "en" = "zh",
): string {
  const isZh = locale !== "en";
  const id = normalizeChannelId(channel.id);
  const rawName = (channel.name ?? "").trim();

  const fallbackById = (): string => {
    if (id === "desktop") return isZh ? "桌面" : "Desktop";
    if (id === "portable" || id === "local" || id === "local-plugin") return isZh ? "本地" : "Local";
    if (id === "public" || id === "public-plugin") return isZh ? "公开" : "Public";
    if (id === "mobile-ota") return isZh ? "手机" : "OTA";
    if (id === "mobile-apk") return isZh ? "APK" : "APK";
    if (id === "mobile") return isZh ? "手机" : "Mobile";
    if (id === "win-local" || id === "win-public") return "Win";
    if (id === "mac-public" || id.includes("mac")) return "macOS";
    return channel.id.trim() || id;
  };

  if (!rawName) return fallbackById();

  // 1. Strip parenthetical path/format details like `(.annaplugin → ~/.anna/plugins)` or `（...）`
  let label = rawName
    .replace(/\s*(?:\([^)]*\)|（[^）]*）)/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!label) return fallbackById();

  // 2. Trim verbose Chinese packaging/distribution suffixes when meaningful prefix remains
  const strippedSuffix = label
    .replace(/(?:完整安装包|便携安装包|免重装热更|本机运行版|公开安装包|热更包|发布包|便携包|便携版|安装包|运行版|主程序|热更|安装|构建|公开版|版)$/u, "")
    .trim();
  if (strippedSuffix.length >= 2) {
    label = strippedSuffix;
  } else if (id === "public" || id === "public-plugin") {
    return fallbackById();
  }

  // 3. Tighten `桌面端` -> `桌面`, `手机端` -> `手机`, `手机端 OTA` -> `手机 OTA`
  label = label.replace(/^(桌面|手机|电脑|安卓|网页)端(?=\s|$)/u, "$1").trim();

  // 4. Guard against unexpectedly verbose custom names
  let weight = 0;
  for (const ch of label) {
    weight += ch.charCodeAt(0) > 0x2e7f ? 1.0 : 0.58;
  }
  if (weight > 6.5) {
    const idFb = fallbackById();
    if (idFb && idFb !== channel.id.trim()) return idFb;
    return label.slice(0, 6);
  }
  return label || fallbackById();
}

export interface CardReleasedChannelBadge {
  channelId: string;
  label: string;
  kind: "released" | "exempted";
}

/**
 * Resolves compact released/exempted channel badges to render on the right side of a pending
 * `C-xxx` round card so users immediately see which platforms already shipped this card.
 */
export function resolveCardReleasedChannelBadges(
  card: {
    releasedChannels?: readonly string[] | null;
    exemptedChannels?: readonly string[] | null;
  },
  channels: readonly { id: string; name?: string | null; aliases?: readonly string[] | null }[],
  locale: "zh" | "en" = "zh",
): CardReleasedChannelBadge[] {
  const releasedList = Array.isArray(card.releasedChannels) ? card.releasedChannels : [];
  const exemptedList = Array.isArray(card.exemptedChannels) ? card.exemptedChannels : [];
  if (releasedList.length === 0 && exemptedList.length === 0) return [];

  const byId = new Map<string, { id: string; name?: string | null; order: number }>();
  channels.forEach((ch, idx) => {
    const norm = normalizeChannelId(ch.id);
    if (norm && !byId.has(norm)) {
      byId.set(norm, { id: ch.id, name: ch.name, order: idx });
    }
  });

  const seen = new Set<string>();
  const entries: Array<CardReleasedChannelBadge & { order: number }> = [];

  const pushEntry = (rawId: string, kind: "released" | "exempted") => {
    const canon = canonicalizeChannelId(rawId, channels);
    if (!canon || seen.has(canon)) return;
    seen.add(canon);
    const meta = byId.get(canon);
    entries.push({
      channelId: canon,
      label: formatCompactChannelShortLabel(
        { id: meta?.id ?? rawId, name: meta?.name ?? null },
        locale,
      ),
      kind,
      order: meta?.order ?? Number.MAX_SAFE_INTEGER,
    });
  };

  for (const raw of releasedList) pushEntry(raw, "released");
  for (const raw of exemptedList) pushEntry(raw, "exempted");

  entries.sort((a, b) => a.order - b.order);
  return entries.map(({ channelId, label, kind }) => ({ channelId, label, kind }));
}

/**
 * Returns true when a recently settled `R-xxx` receipt should be folded into Historical Archive
 * instead of rendering as an isolated bottom `✓ R-xxx` row in the Release section:
 * - Any project managed by `releaseSync` (already surfaced either in Pending Release or inside
 *   the unified `Synced projects (N)` drawer), OR
 * - Any project that still has pending `merged_unreleased` / `releasing` cards on display.
 */
export function shouldSuppressIsolatedSettledRelease(input: {
  projectHasReleaseSync: boolean;
  projectHasPendingCards: boolean;
}): boolean {
  return input.projectHasReleaseSync || input.projectHasPendingCards;
}

// ============================================================================
// Channel Version Policy & Post-Publish Steps (Single Source of Truth)
// ============================================================================

const VALID_VERSION_BUMPS = new Set<string>(["none", "patch", "minor", "major", "padded_patch"]);

function normalizeVersionBump(raw: unknown): ReleaseVersionBump | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().toLowerCase();
  if (VALID_VERSION_BUMPS.has(clean)) return clean as ReleaseVersionBump;
  // Friendly alias: `"semver"` normalizes to `"patch"`
  if (clean === "semver") return "patch";
  return null;
}

/**
 * Sanitizes a channel `versionPolicy` from `.anna/releases.json` or RPC payload.
 * Accepts either a full object `{ bump, padWidth?, prefix? }` or a shorthand string (`"none"`, `"patch"`, `"padded_patch"`, etc.).
 * Returns `undefined` when absent or invalid so legacy configs stay 100% untouched.
 */
export function sanitizeReleaseVersionPolicy(raw: unknown): ReleaseVersionPolicyDTO | undefined {
  if (raw == null) return undefined;
  if (typeof raw === "string") {
    const bump = normalizeVersionBump(raw);
    return bump ? { bump } : undefined;
  }
  if (typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const bump = normalizeVersionBump(obj.bump ?? obj.strategy ?? obj.mode);
  if (!bump) return undefined;
  const rawPad =
    typeof obj.padWidth === "number" && Number.isFinite(obj.padWidth)
      ? Math.round(obj.padWidth)
      : undefined;
  const padWidth =
    rawPad !== undefined && rawPad >= 1 && rawPad <= 8 ? rawPad : undefined;
  const prefix =
    typeof obj.prefix === "string"
      ? obj.prefix.trim().slice(0, 16)
      : obj.prefix === null
        ? null
        : undefined;
  return {
    bump,
    ...(padWidth !== undefined ? { padWidth } : {}),
    ...(prefix !== undefined ? { prefix } : {}),
  };
}

/**
 * Sanitizes optional externalized `postPublishSteps` checklist items on a release channel.
 * Accepts plain strings or structured objects (`{ title/step/label, detail?, command? }`).
 */
export function sanitizePostPublishSteps(raw: unknown, maxItems = 30, maxLen = 400): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    let text = "";
    if (typeof item === "string") {
      text = item.trim();
    } else if (item && typeof item === "object" && !Array.isArray(item)) {
      const obj = item as Record<string, unknown>;
      const title =
        (typeof obj.title === "string" && obj.title.trim()) ||
        (typeof obj.step === "string" && obj.step.trim()) ||
        (typeof obj.label === "string" && obj.label.trim()) ||
        (typeof obj.text === "string" && obj.text.trim()) ||
        "";
      const detail =
        (typeof obj.detail === "string" && obj.detail.trim()) ||
        (typeof obj.description === "string" && obj.description.trim()) ||
        "";
      const command =
        (typeof obj.command === "string" && obj.command.trim()) ||
        (typeof obj.cmd === "string" && obj.cmd.trim()) ||
        "";
      if (title) {
        text = title;
        if (detail) text += ` — ${detail}`;
        if (command) text += ` (\`${command}\`)`;
      } else if (command) {
        text = command;
      }
    }
    const clean = text.slice(0, maxLen).trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Resolves the effective `ReleaseVersionPolicyDTO` for a channel:
 * - Preview / non-settling channels (`settlesCards === false` or `kind === "preview"`) ALWAYS default to `bump: "none"`
 *   so preview builds never consume version numbers.
 * - Channels without an explicit `versionPolicy` default to `{ bump: "none" }` for 100% backward compatibility
 *   with legacy `.anna/releases.json` manifests and local channels.
 */
export function resolveEffectiveVersionPolicy(
  channel?: {
    versionPolicy?: ReleaseVersionPolicyDTO | null;
    kind?: string | null;
    settlesCards?: boolean;
  } | null,
): ReleaseVersionPolicyDTO {
  if (!channel) return { bump: "none" };
  if (channel.settlesCards === false || channel.kind === "preview") {
    return { bump: "none" };
  }
  const sanitized = sanitizeReleaseVersionPolicy(channel.versionPolicy);
  return sanitized ?? { bump: "none" };
}

const VERSION_CORE_RE =
  /^([vV]?)(\d+)\.(\d+)(?:\.(\d+))?(?:[-+][0-9A-Za-z.-]+)?(?:\s*\(\d+\))?$/;

/**
 * Computes the next version string from `currentVersion` according to `policy`.
 * - `"none"`: returns `currentVersion` unchanged.
 * - `"patch"`: standard SemVer patch bump (`0.1.0` -> `0.1.1`).
 * - `"minor"`: standard SemVer minor bump (`0.1.5` -> `0.2.0`).
 * - `"major"`: standard SemVer major bump (`0.1.5` -> `1.0.0`).
 * - `"padded_patch"`: zero-padded patch bump (`0.1.003` -> `0.1.004`, width = `policy.padWidth ?? Math.max(3, existingPatchDigits)`).
 * Returns `null` when `currentVersion` is empty or cannot be parsed as a numeric version for a non-`none` bump.
 */
export function bumpVersionString(
  currentVersion: string | null | undefined,
  policy: ReleaseVersionPolicyDTO,
): string | null {
  const clean = (currentVersion ?? "").trim();
  if (!clean) return null;
  if (policy.bump === "none") return clean;

  const match = VERSION_CORE_RE.exec(clean);
  if (!match) return null;

  const existingPrefix = match[1] ?? "";
  const prefix =
    policy.prefix !== undefined && policy.prefix !== null ? policy.prefix : existingPrefix;
  const major = Number.parseInt(match[2]!, 10);
  const minor = Number.parseInt(match[3]!, 10);
  const rawPatch = match[4] ?? "";
  const patch = rawPatch ? Number.parseInt(rawPatch, 10) : 0;
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) {
    return null;
  }

  if (policy.bump === "major") {
    const patchStr = policy.padWidth ? "0".repeat(policy.padWidth) : "0";
    return `${prefix}${major + 1}.0.${patchStr}`;
  }
  if (policy.bump === "minor") {
    const patchStr = policy.padWidth ? "0".repeat(policy.padWidth) : "0";
    return `${prefix}${major}.${minor + 1}.${patchStr}`;
  }
  if (policy.bump === "padded_patch") {
    const width = policy.padWidth ?? Math.max(3, rawPatch.length || 3);
    const nextPatch = String(patch + 1).padStart(width, "0");
    return `${prefix}${major}.${minor}.${nextPatch}`;
  }
  // Standard SemVer `"patch"`
  return `${prefix}${major}.${minor}.${patch + 1}`;
}

export interface PendingReleaseCardChannelPill {
  id: string;
  shortLabel: string;
  state: ChannelSyncState;
  statusLabel: string;
  tone: "green" | "amber" | "accent" | "muted";
  hasPending: boolean;
}

export interface PendingReleaseCardSummary {
  currentVersion: string | null;
  nextVersion: string | null;
  versionLabel: string | null;
  diffCommits: number | null;
  untrackedCommits: number;
  channelPills: PendingReleaseCardChannelPill[];
  pendingChannelCount: number;
  totalChannelCount: number;
}

function normalizeDisplayVersionTag(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  return /^[vV]\d/.test(s) ? `v${s.slice(1)}` : /^\d/.test(s) ? `v${s}` : s;
}

/**
 * Pure single-source-of-truth projection for Briefing V2 pending release cards (Desktop & Mobile):
 * exposes current → next version, diff commit count, and compact per-channel pipeline status pills.
 */
export function summarizePendingReleaseCardDetails(
  cardsCount: number,
  releaseSync: ProjectReleaseSyncSummaryDTO | null | undefined,
  locale: "zh" | "en" = "zh",
): PendingReleaseCardSummary {
  const isZh = locale !== "en";
  const channels = releaseSync?.channels ?? [];
  if (channels.length === 0) {
    return {
      currentVersion: null,
      nextVersion: null,
      versionLabel: null,
      diffCommits: null,
      untrackedCommits: 0,
      channelPills: [],
      pendingChannelCount: 0,
      totalChannelCount: 0,
    };
  }

  const isActiveChannel = (ch: ChannelWatermarkStatusDTO): boolean =>
    ch.state === "behind" ||
    ch.state === "packaging" ||
    (ch.state === "never_released" && ch.behindCards > 0);

  let pendingChannelCount = 0;
  let maxBehindCommits: number | null = null;
  let maxUntrackedCommits = 0;

  const channelPills: PendingReleaseCardChannelPill[] = channels.map((ch) => {
    const active = isActiveChannel(ch);
    if (active) pendingChannelCount += 1;

    if (typeof ch.behindCommits === "number" && Number.isFinite(ch.behindCommits)) {
      if (active || maxBehindCommits === null) {
        if (maxBehindCommits === null || ch.behindCommits > maxBehindCommits) {
          maxBehindCommits = ch.behindCommits;
        }
      }
    }
    if (ch.untrackedAffectingCommits > maxUntrackedCommits) {
      maxUntrackedCommits = ch.untrackedAffectingCommits;
    }

    const shortLabel = formatCompactChannelShortLabel({ id: ch.id, name: ch.name }, locale);
    if (ch.state === "packaging") {
      return {
        id: ch.id,
        shortLabel,
        state: ch.state,
        statusLabel: isZh ? "打包中" : "Building",
        tone: "accent",
        hasPending: true,
      };
    }
    if (ch.state === "behind" || (ch.state === "never_released" && ch.behindCards > 0)) {
      return {
        id: ch.id,
        shortLabel,
        state: ch.state,
        statusLabel: isZh ? "待发" : "Pending",
        tone: "amber",
        hasPending: true,
      };
    }
    if (ch.state === "never_released") {
      return {
        id: ch.id,
        shortLabel,
        state: ch.state,
        statusLabel: isZh ? "未发" : "Unrel",
        tone: "muted",
        hasPending: false,
      };
    }
    return {
      id: ch.id,
      shortLabel,
      state: ch.state,
      statusLabel: "✓",
      tone: "green",
      hasPending: false,
    };
  });

  // Prioritize active channels that actually bump version (`nextVersion !== currentVersion`)
  const pickVersionChannel = (): ChannelWatermarkStatusDTO | null => {
    const activeWithBump = channels.find((ch) => {
      if (!isActiveChannel(ch)) return false;
      const cur = normalizeDisplayVersionTag(ch.currentVersion ?? ch.version);
      const nxt = normalizeDisplayVersionTag(ch.nextVersion);
      return Boolean(cur && nxt && nxt !== cur);
    });
    if (activeWithBump) return activeWithBump;

    const anyWithBump = channels.find((ch) => {
      const cur = normalizeDisplayVersionTag(ch.currentVersion ?? ch.version);
      const nxt = normalizeDisplayVersionTag(ch.nextVersion);
      return Boolean(cur && nxt && nxt !== cur);
    });
    if (anyWithBump) return anyWithBump;

    const activeWithVer = channels.find((ch) =>
      isActiveChannel(ch) && Boolean(normalizeDisplayVersionTag(ch.currentVersion ?? ch.version)),
    );
    if (activeWithVer) return activeWithVer;

    return (
      channels.find((ch) => Boolean(normalizeDisplayVersionTag(ch.currentVersion ?? ch.version))) ??
      null
    );
  };

  const verCh = pickVersionChannel();
  const currentVersion = normalizeDisplayVersionTag(verCh?.currentVersion ?? verCh?.version);
  const rawNext = normalizeDisplayVersionTag(verCh?.nextVersion);
  const nextVersion = rawNext && rawNext !== currentVersion ? rawNext : null;
  const versionLabel =
    currentVersion && nextVersion
      ? `${currentVersion} → ${nextVersion}`
      : currentVersion ?? nextVersion ?? null;

  // Prefer actual behind commits across active channels; fall back to untracked commits when positive
  let diffCommits: number | null = maxBehindCommits;
  if (diffCommits === null && maxUntrackedCommits > 0) {
    diffCommits = maxUntrackedCommits;
  } else if (diffCommits === 0 && maxUntrackedCommits > 0) {
    diffCommits = maxUntrackedCommits;
  }

  void cardsCount;
  return {
    currentVersion,
    nextVersion,
    versionLabel,
    diffCommits,
    untrackedCommits: maxUntrackedCommits,
    channelPills,
    pendingChannelCount,
    totalChannelCount: channels.length,
  };
}

/**
 * Computes `{ currentVersion, nextVersion, bump, willBump }` for preview and release execution.
 * Explicit `explicitVersion` overrides the computed `nextVersion` (supporting manual version jumps).
 */
export function resolveChannelVersionPlan(
  currentVersion: string | null | undefined,
  policy?: ReleaseVersionPolicyDTO | null,
  explicitVersion?: string | null,
): ComputedChannelVersionResult {
  const current = (currentVersion ?? "").trim() || null;
  const effectivePolicy = sanitizeReleaseVersionPolicy(policy) ?? { bump: "none" };
  const override = (explicitVersion ?? "").trim();
  if (override) {
    return {
      currentVersion: current,
      nextVersion: override,
      bump: effectivePolicy.bump,
      willBump: override !== current,
    };
  }
  if (effectivePolicy.bump === "none") {
    return {
      currentVersion: current,
      nextVersion: current,
      bump: "none",
      willBump: false,
    };
  }
  const bumped = bumpVersionString(current, effectivePolicy);
  return {
    currentVersion: current,
    nextVersion: bumped,
    bump: effectivePolicy.bump,
    willBump: Boolean(bumped && bumped !== current),
  };
}
