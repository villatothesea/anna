import {
  cleanup,
  Clipboard,
  computed,
  effect,
  Image,
  Scroll,
  signal,
  Text,
  untracked,
  View,
} from "nsh";
import type { AnnaStore } from "../client/annaClient";
import type {
  Project,
  ReleaseArtifactCheck,
  ReleaseRecord,
  ReleaseUntrackedCommit,
  TaskCardRecord,
} from "../client/types";
import { t, type Locale } from "../i18n";
import { glideScroll } from "../theme/glideScroll";
import { HOVER_TRANSITION } from "../theme/motion";
import {
  FONT_MONO,
  FONT_SANS,
  LAYOUT_SPACE,
  resolveProjectAccent,
  type NordPalette,
  type ThemeMode,
  fs,
  lh,
} from "../theme/nord";
import { statusBadgeBoxStyle, statusBadgeTextStyle, type StatusBadgeTone } from "./Badge";
import { resolveCardChrome } from "./BriefingBoard";
import { resolveProjectAvatarLogoUrl, SolarIcon } from "./Icons";
import { MarkdownMessage } from "./MarkdownMessage";
import { LazyCollapsible } from "./MeasuredReveal";
import {
  isCreativeDeliveryCard,
  resolveEffectiveUiReleaseProfiles,
} from "../../../../packages/shared/src/briefing-state";
import {
  channelMatchesIdentifier,
  computeCardChannelCoverage,
  filterPendingCardsForChannel,
  formatCompactChannelShortLabel,
  isDocsOrTestsOnlyChangedFiles,
  isFormalSettlingChannel,
  normalizeChannelId,
  normalizeRepoPath,
  type ChannelPathRuleLike,
  type ChannelSyncState,
  type ChannelWatermarkStatusDTO,
} from "../../../../packages/shared/src/release-channels";

const WEBSITE_OR_NON_RELEASE_PATH_RE =
  /^(?:apps\/)?website(?:\/|$)|(?:^|\/)docs\/|\.md$|(?:^|\/)(?:AGENTS|CLAUDE)\.md$|\.(?:test|spec)\.[a-z0-9]+$/i;
const WEBSITE_CHANNEL_RE = /^(?:website|web-site|landing|docs|marketing|homepage|showcase)$|(?:^|[-_])(?:website|docs)$/i;
const NON_RELEASE_COMMIT_SUBJECT_RE =
  /^(?:(?:feat|fix|style|docs|chore|refactor|perf|ci|build)\s*\(\s*(?:website|docs|landing|homepage|showcase)\s*\)\s*:|docs(?:\([^)]*\))?\s*:)/i;
const SEMVER_THREE_PART_RE = /^(v?)(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/i;
const SEMVER_TWO_PART_RE = /^(v?)(\d+)\.(\d+)$/i;

export interface ResolvedCommitEntry {
  sha: string;
  shortSha: string;
  subject: string;
}

export interface ProjectChannelWatermarkItem {
  id: string;
  label: string;
  version: string;
  state: ChannelSyncState;
  behindCards: number;
  behindCommits: number;
  untrackedCommits: number;
  tone: StatusBadgeTone;
}

export interface ProjectVersionOverview {
  currentVersion: string | null;
  nextVersion: string | null;
  behindCards: number;
  behindCommits: number;
  releasedCount: number;
  channelWatermarks: ProjectChannelWatermarkItem[];
}

export interface TimelineChannelOption {
  id: string;
  label: string;
  watermark: ChannelWatermarkStatusDTO | null;
}

/** Formats a version string consistently with leading `v` (empty string when absent). */
export function formatVersionLabel(version: string | null | undefined): string {
  const clean = (version ?? "").trim();
  if (!clean) return "";
  return /^v/i.test(clean) ? clean : `v${clean}`;
}

/** Infers the next patch semver version from a current formal version (returns null if non-semver). */
export function inferNextSemverVersion(currentVersion: string | null | undefined): string | null {
  const clean = (currentVersion ?? "").trim();
  if (!clean) return null;
  const m3 = SEMVER_THREE_PART_RE.exec(clean);
  if (m3) {
    const major = Number(m3[2]);
    const minor = Number(m3[3]);
    const patch = Number(m3[4]);
    if (Number.isFinite(major) && Number.isFinite(minor) && Number.isFinite(patch)) {
      return `v${major}.${minor}.${patch + 1}`;
    }
  }
  const m2 = SEMVER_TWO_PART_RE.exec(clean);
  if (m2) {
    const major = Number(m2[2]);
    const minor = Number(m2[3]);
    if (Number.isFinite(major) && Number.isFinite(minor)) {
      return `v${major}.${minor}.1`;
    }
  }
  return null;
}

/** Formats a release card title as `vX.Y.Z (R-xxx)` when version exists, else `R-xxx`. */
export function formatReleaseTitle(rel: Pick<ReleaseRecord, "code" | "version">): string {
  const ver = formatVersionLabel(rel.version);
  return ver ? `${ver} (${rel.code})` : rel.code;
}

/** Formats epoch ms into `YYYY-MM-DD` for release timeline dates & changelogs. */
export function formatReleaseDate(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return "—";
  const d = new Date(ts);
  const yyyy = String(d.getFullYear());
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

/** Formats epoch ms into concise `MM-DD HH:mm`. */
export function formatReleaseTimestamp(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return "—";
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${mi}`;
}

/** Formats artifact byte size into human-readable B / KB / MB / GB. */
export function formatArtifactBytes(sizeBytes: number | null | undefined): string {
  if (typeof sizeBytes !== "number" || !Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return "";
  }
  if (sizeBytes < 1024) return `${Math.round(sizeBytes)} B`;
  const kb = sizeBytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

/** Extracts the display file name from a POSIX or Windows artifact path. */
export function resolveArtifactFileName(path: string): string {
  const clean = (path ?? "").trim().replace(/[\\/]+$/, "");
  if (!clean) return "artifact";
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || clean;
}

/** Returns true when a channel identifier represents non-software website/docs content. */
export function isWebsiteOnlyChannelId(raw: string | null | undefined): boolean {
  const norm = normalizeChannelId(raw);
  return norm.length > 0 && WEBSITE_CHANNEL_RE.test(norm);
}

/** Returns true when every changed file in a card belongs only to website / docs / tests. */
export function isWebsiteOrNonReleaseFilesOnly(changedFiles: readonly string[]): boolean {
  const normalized = changedFiles.map(normalizeRepoPath).filter(Boolean);
  if (normalized.length === 0) return false;
  if (isDocsOrTestsOnlyChangedFiles(normalized)) return true;
  return normalized.every((f) => WEBSITE_OR_NON_RELEASE_PATH_RE.test(f));
}

/** Filters out website/docs-only commit subjects from untracked release commit lists. */
export function isReleaseRelevantCommit(commit: Pick<ReleaseUntrackedCommit, "subject">): boolean {
  const subj = (commit.subject ?? "").trim();
  if (!subj) return true;
  return !NON_RELEASE_COMMIT_SUBJECT_RE.test(subj);
}

/**
 * Determines whether a `TaskCardRecord` belongs in a project's software Release Timeline:
 * - Excludes non-code / creative delivery cards
 * - Excludes exempted-only / archived-without-releaseId routine cards
 * - Excludes pure website / docs / test-only cards
 */
export function isReleaseRelevantCard(
  card: TaskCardRecord,
  formalChannels: readonly ChannelPathRuleLike[] = [],
  opts?: { mode?: "unreleased" | "released" },
): boolean {
  const mode = opts?.mode ?? "unreleased";
  if (card.kind === "non_code" || isCreativeDeliveryCard(card)) return false;

  if (mode === "unreleased") {
    if (card.status !== "merged_unreleased" && card.status !== "releasing") return false;
  } else {
    if (card.status === "archived" && !card.releaseId) return false;
  }

  if (Array.isArray(card.changedFiles) && card.changedFiles.length > 0) {
    if (isWebsiteOrNonReleaseFilesOnly(card.changedFiles)) return false;
  }

  if (
    Array.isArray(card.affectedChannels) &&
    card.affectedChannels.length > 0 &&
    card.affectedChannels.every(isWebsiteOnlyChannelId)
  ) {
    return false;
  }

  if (mode === "unreleased") {
    if (formalChannels.length > 0) {
      const cov = computeCardChannelCoverage(card, formalChannels);
      if (cov.allExemptOnly) return false;
    } else if (
      Array.isArray(card.exemptedChannels) &&
      card.exemptedChannels.length > 0 &&
      (!Array.isArray(card.affectedChannels) || card.affectedChannels.length === 0)
    ) {
      return false;
    }
  }

  return true;
}

/** Determines whether a `ReleaseRecord` represents a genuine software release (excluding website-only records). */
export function isReleaseRelevantRelease(rel: ReleaseRecord): boolean {
  if (rel.status !== "released") return false;
  const hasNonWebsiteChannel =
    (Array.isArray(rel.channels) && rel.channels.some((c) => !isWebsiteOnlyChannelId(c))) ||
    (Boolean(rel.profileId?.trim()) && !isWebsiteOnlyChannelId(rel.profileId));
  if (
    !hasNonWebsiteChannel &&
    ((Array.isArray(rel.channels) && rel.channels.length > 0) || Boolean(rel.profileId?.trim()))
  ) {
    return false;
  }
  return true;
}

/** Resolves human-readable channel labels belonging to a ReleaseRecord. */
export function resolveReleaseChannelTags(
  rel: Pick<ReleaseRecord, "profileName" | "profileId" | "channels">,
): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();
  const pushTag = (raw: string | null | undefined) => {
    const clean = raw?.trim();
    if (!clean || isWebsiteOnlyChannelId(clean)) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    tags.push(clean);
  };
  if (rel.profileName?.trim()) {
    pushTag(rel.profileName);
  }
  if (Array.isArray(rel.channels)) {
    for (const ch of rel.channels) pushTag(ch);
  }
  if (tags.length === 0 && rel.profileId?.trim()) {
    pushTag(rel.profileId);
  }
  return tags;
}

/** Resolves per-card commit entries (preferring `commitEntries`, falling back to `commits` / `mergedCommit`). */
export function resolveCardCommitEntries(card: TaskCardRecord): ResolvedCommitEntry[] {
  const out: ResolvedCommitEntry[] = [];
  const seen = new Set<string>();
  const pushEntry = (rawSha: string | null | undefined, rawSubject: string | null | undefined) => {
    const sha = (rawSha ?? "").trim();
    if (!sha) return;
    const key = sha.slice(0, 12).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      sha,
      shortSha: sha.slice(0, 7),
      subject: (rawSubject ?? "").trim() || card.title || sha.slice(0, 7),
    });
  };

  if (Array.isArray(card.commitEntries) && card.commitEntries.length > 0) {
    for (const entry of card.commitEntries) {
      pushEntry(entry.sha, entry.subject);
    }
    return out;
  }

  if (Array.isArray(card.commits) && card.commits.length > 0) {
    for (const sha of card.commits) {
      pushEntry(sha, card.title);
    }
    return out;
  }

  if (card.mergedCommit) {
    pushEntry(card.mergedCommit, card.title);
  }
  return out;
}

function watermarkTone(state: ChannelSyncState): StatusBadgeTone {
  if (state === "synced" || state === "unaffected_behind") return "success";
  if (state === "behind") return "warn";
  if (state === "packaging") return "accent";
  return "neutral";
}

/**
 * Computes Level-1 & Level-2 version overview strictly scoped to a single project:
 * - Current formal release version
 * - Predicted next semver version when unreleased work exists
 * - Per-channel watermark badges (excluding website-only channels)
 * - Behind cards / commit totals
 */
export function resolveProjectVersionOverview(input: {
  project: Project | null;
  releases: readonly ReleaseRecord[];
  pendingCards: readonly TaskCardRecord[];
  locale: Locale;
}): ProjectVersionOverview {
  const { project, locale } = input;
  const projectId = project?.id ?? null;
  const profiles = project ? resolveEffectiveUiReleaseProfiles(project) : [];
  const formalProfiles = profiles.filter((p) => isFormalSettlingChannel(p) && !isWebsiteOnlyChannelId(p.id));

  const projectReleases = input.releases
    .filter((r) => (!projectId || r.projectId === projectId) && isReleaseRelevantRelease(r))
    .slice()
    .sort((a, b) => (b.releasedAt ?? b.createdAt) - (a.releasedAt ?? a.createdAt) || b.seq - a.seq);

  const projectPendingCards = input.pendingCards.filter(
    (c) => (!projectId || c.projectId === projectId) && isReleaseRelevantCard(c, formalProfiles, { mode: "unreleased" }),
  );

  const rawChannels = (project?.releaseSync?.channels ?? []).filter(
    (ch) => !isWebsiteOnlyChannelId(ch.id),
  );

  const channelWatermarks: ProjectChannelWatermarkItem[] = rawChannels.map((ch) => ({
    id: ch.id,
    label: formatCompactChannelShortLabel(ch, locale),
    version: formatVersionLabel(ch.version),
    state: ch.state,
    behindCards: ch.behindCards,
    behindCommits: ch.behindCommits ?? 0,
    untrackedCommits: ch.untrackedAffectingCommits,
    tone: watermarkTone(ch.state),
  }));

  // Resolve current formal version:
  // 1. Latest formal released record with explicit version
  // 2. Latest formal releaseSync channel watermark with version
  // 3. Any release profile with version
  // 4. Any released record with version (fallback)
  let currentRaw: string | null = null;
  const formalReleased = projectReleases.find(
    (r) => r.settlesCards !== false && r.profileKind !== "preview" && Boolean(r.version?.trim()),
  );
  if (formalReleased?.version?.trim()) {
    currentRaw = formalReleased.version.trim();
  }
  if (!currentRaw) {
    const syncedWithVer = rawChannels
      .filter((ch) => ch.kind !== "preview" && Boolean(ch.version?.trim()))
      .slice()
      .sort((a, b) => (b.lastReleasedAt ?? 0) - (a.lastReleasedAt ?? 0));
    if (syncedWithVer[0]?.version?.trim()) {
      currentRaw = syncedWithVer[0].version.trim();
    }
  }
  if (!currentRaw) {
    const profWithVer = formalProfiles.find(
      (p) => "version" in p && typeof p.version === "string" && Boolean(p.version.trim()),
    );
    if (profWithVer && "version" in profWithVer && typeof profWithVer.version === "string" && profWithVer.version.trim()) {
      currentRaw = profWithVer.version.trim();
    }
  }
  if (!currentRaw) {
    const anyRelWithVer = projectReleases.find((r) => Boolean(r.version?.trim()));
    if (anyRelWithVer?.version?.trim()) {
      currentRaw = anyRelWithVer.version.trim();
    }
  }

  const currentVersion = currentRaw ? formatVersionLabel(currentRaw) : null;

  const behindCards = rawChannels.reduce(
    (max, ch) => Math.max(max, ch.behindCards),
    projectPendingCards.length,
  );
  const channelBehindCommits = rawChannels.reduce(
    (max, ch) => Math.max(max, ch.behindCommits ?? 0, ch.untrackedAffectingCommits),
    0,
  );
  const cardCommitCount = projectPendingCards.reduce(
    (sum, card) => sum + resolveCardCommitEntries(card).length,
    0,
  );
  const behindCommits = Math.max(channelBehindCommits, cardCommitCount);

  const hasPendingWork =
    projectPendingCards.length > 0 ||
    behindCards > 0 ||
    behindCommits > 0 ||
    rawChannels.some((ch) => ch.state === "behind");
  const nextVersion = hasPendingWork ? inferNextSemverVersion(currentVersion) : null;

  return {
    currentVersion,
    nextVersion,
    behindCards,
    behindCommits,
    releasedCount: projectReleases.length,
    channelWatermarks,
  };
}

/** Collects distinct release-relevant channels for a single project's Level-2 filter strip. */
export function collectTimelineChannels(
  project: Project | null,
  projectReleases: readonly ReleaseRecord[],
  locale: Locale,
): TimelineChannelOption[] {
  const out: TimelineChannelOption[] = [];
  const seen = new Set<string>();
  const addChannel = (id: string, label: string, watermark: ChannelWatermarkStatusDTO | null) => {
    const norm = normalizeChannelId(id);
    if (!norm || seen.has(norm) || isWebsiteOnlyChannelId(norm)) return;
    seen.add(norm);
    out.push({ id, label, watermark });
  };

  for (const ch of project?.releaseSync?.channels ?? []) {
    addChannel(ch.id, formatCompactChannelShortLabel(ch, locale), ch);
  }
  for (const p of project?.releaseProfiles ?? []) {
    addChannel(p.id, formatCompactChannelShortLabel(p, locale), null);
  }
  for (const rel of projectReleases) {
    if (!isReleaseRelevantRelease(rel)) continue;
    if (rel.profileId?.trim()) {
      addChannel(
        rel.profileId.trim(),
        formatCompactChannelShortLabel({ id: rel.profileId.trim(), name: rel.profileName }, locale),
        null,
      );
    }
    for (const ch of rel.channels ?? []) {
      if (!ch.trim()) continue;
      addChannel(ch.trim(), formatCompactChannelShortLabel({ id: ch.trim(), name: ch.trim() }, locale), null);
    }
  }
  return out;
}

/** Filters a single project's released records newest-first, optionally narrowed to a single channel. */
export function filterTimelineReleases(
  releases: readonly ReleaseRecord[],
  projectId: string,
  channelId: string | null,
  project: Project | null,
): ReleaseRecord[] {
  const targetChannel = channelId?.trim() || null;
  const profiles = project?.releaseProfiles ?? [];
  const targetProfile = targetChannel
    ? profiles.find((p) => channelMatchesIdentifier(p, targetChannel)) ?? null
    : null;
  const targetNorm = normalizeChannelId(targetChannel);

  return releases
    .filter((r) => {
      if (r.projectId !== projectId) return false;
      if (!isReleaseRelevantRelease(r)) return false;
      if (!targetNorm) return true;
      if (targetProfile) {
        if (channelMatchesIdentifier(targetProfile, r.profileId)) return true;
        if (channelMatchesIdentifier(targetProfile, r.profileName)) return true;
        if (Array.isArray(r.channels) && r.channels.some((c) => channelMatchesIdentifier(targetProfile, c))) {
          return true;
        }
      }
      if (normalizeChannelId(r.profileId) === targetNorm) return true;
      if (normalizeChannelId(r.profileName) === targetNorm) return true;
      if (Array.isArray(r.channels) && r.channels.some((c) => normalizeChannelId(c) === targetNorm)) {
        return true;
      }
      return false;
    })
    .slice()
    .sort((a, b) => (b.releasedAt ?? b.createdAt) - (a.releasedAt ?? a.createdAt) || b.seq - a.seq);
}

/** Builds clean external-ready Markdown release notes for one-click "Copy Changelog". */
export function buildReleaseChangelogMarkdown(
  rel: ReleaseRecord,
  includedCards: readonly TaskCardRecord[],
  locale: Locale,
): string {
  const title = formatReleaseTitle(rel);
  const dateStr = formatReleaseDate(rel.releasedAt ?? rel.createdAt);
  const lines: string[] = [`## ${title} — ${dateStr}`];

  const channels = resolveReleaseChannelTags(rel);
  if (channels.length > 0) {
    const chLabel = t(locale, "releaseTimeline.changelogChannels");
    const colon = locale === "zh" ? "：" : ":";
    lines.push("", `**${chLabel}${colon}** ${channels.join(", ")}`);
  }

  const summary = rel.summaryMd?.trim();
  if (summary) {
    lines.push("", summary);
  }

  const relevantUntracked = (rel.untrackedCommits ?? []).filter(isReleaseRelevantCommit);
  if (includedCards.length > 0 || relevantUntracked.length > 0) {
    lines.push("", `### ${t(locale, "releaseTimeline.changelogChanges")}`);
    for (const card of includedCards) {
      lines.push(`- **${card.code}** ${card.title}`);
      const commits = resolveCardCommitEntries(card);
      for (const c of commits) {
        lines.push(`  - \`${c.shortSha}\` ${c.subject}`);
      }
    }
    for (const uc of relevantUntracked) {
      lines.push(`- \`${uc.sha.slice(0, 7)}\` ${uc.subject}`);
    }
  }

  const artifacts = rel.artifacts ?? [];
  if (artifacts.length > 0) {
    lines.push("", `### ${t(locale, "releaseTimeline.changelogArtifacts")}`);
    for (const art of artifacts) {
      const name = resolveArtifactFileName(art.path);
      const size = formatArtifactBytes(art.sizeBytes);
      const sizePart = size ? ` (${size})` : "";
      const shaPart = art.sha256?.trim() ? ` · SHA-256: \`${art.sha256.trim()}\`` : "";
      lines.push(`- \`${name}\`${sizePart}${shaPart}`);
    }
  }

  return lines.join("\n").trim();
}

export interface ReleaseTimelinePaneProps {
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  projectId: () => string;
  initialChannel?: () => string | null;
}

/**
 * Full-page right-pane Level-2 "Project Version & Commit Timeline" pushed horizontally from
 * Briefing V2's Level-1 "Releases & Multi-Platform Sync" section (C-192):
 * - Strictly scoped to a single project (never mixes cross-project items)
 * - Filters out website / docs / exempted non-release cards & commits
 * - Top: `Unreleased` pending cards + commit entries + `release.preview` untracked commits + diff drilldown
 * - Bottom: Chronological `vX.Y.Z (R-xxx)` LazyCollapsible cards with summary, artifacts (SHA-256 copy),
 *   included C-xxx cards + commit history, and one-click Copy Changelog Markdown
 */
export function ReleaseTimelinePane(props: ReleaseTimelinePaneProps) {
  const { store } = props;
  const chrome = () => resolveCardChrome(props.palette());

  const selectedChannel = signal<string | null>(untracked(() => props.initialChannel?.() ?? null));
  const expandedReleaseIds = signal<Record<string, boolean>>({});
  const expandedUnreleasedCardIds = signal<Record<string, boolean>>({});
  const previewUntracked = signal<ReleaseUntrackedCommit[]>([]);
  const copiedKey = signal<string | null>(null);

  let copyResetTimer: ReturnType<typeof setTimeout> | undefined;
  let previewFetchSeq = 0;

  cleanup(() => {
    previewFetchSeq += 1;
    if (copyResetTimer !== undefined) {
      clearTimeout(copyResetTimer);
      copyResetTimer = undefined;
    }
  });

  const copyWithFeedback = (key: string, text: string) => {
    if (!text) return;
    void Clipboard.writeText(text).catch(() => {});
    copiedKey.set(key);
    if (copyResetTimer !== undefined) clearTimeout(copyResetTimer);
    copyResetTimer = setTimeout(() => {
      copyResetTimer = undefined;
      if (untracked(copiedKey) === key) copiedKey.set(null);
    }, 2000);
  };

  // Sync channel selection & reset local expansion state when switching to a different project
  let lastProjectId = untracked(props.projectId);
  effect(() => {
    const pid = props.projectId();
    const initCh = props.initialChannel ? props.initialChannel() : null;
    untracked(() => {
      if (pid !== lastProjectId) {
        lastProjectId = pid;
        expandedReleaseIds.set({});
        expandedUnreleasedCardIds.set({});
        previewUntracked.set([]);
        selectedChannel.set(initCh ?? null);
      } else if (initCh !== undefined && initCh !== null) {
        selectedChannel.set(initCh);
      }
    });
  });

  const project = computed<Project | null>(() => {
    const pid = props.projectId();
    return (
      store.activeProjects().find((p) => p.id === pid) ??
      store.archivedProjects().find((p) => p.id === pid) ??
      null
    );
  });

  const formalChannels = computed(() => {
    const p = project();
    if (!p) return [];
    return resolveEffectiveUiReleaseProfiles(p).filter(
      (ch) => isFormalSettlingChannel(ch) && !isWebsiteOnlyChannelId(ch.id),
    );
  });

  // Strictly scoped to this project only
  const projectTaskCards = computed<TaskCardRecord[]>(() => {
    const pid = props.projectId();
    return store.taskCards().filter((c) => c.projectId === pid);
  });

  const projectAllReleases = computed<ReleaseRecord[]>(() => {
    const pid = props.projectId();
    return store
      .releases()
      .filter((r) => r.projectId === pid && isReleaseRelevantRelease(r))
      .slice()
      .sort((a, b) => (b.releasedAt ?? b.createdAt) - (a.releasedAt ?? a.createdAt) || b.seq - a.seq);
  });

  const allUnreleasedCards = computed<TaskCardRecord[]>(() => {
    const formal = formalChannels();
    return projectTaskCards()
      .filter((c) => isReleaseRelevantCard(c, formal, { mode: "unreleased" }))
      .slice()
      .sort((a, b) => (b.mergedAt ?? b.updatedAt) - (a.mergedAt ?? a.updatedAt) || b.seq - a.seq);
  });

  const versionOverview = computed(() =>
    resolveProjectVersionOverview({
      project: project(),
      releases: projectAllReleases(),
      pendingCards: allUnreleasedCards(),
      locale: store.locale(),
    }),
  );

  const channelOptions = computed<TimelineChannelOption[]>(() =>
    collectTimelineChannels(project(), projectAllReleases(), store.locale()),
  );

  const activeChannel = computed<string | null>(() => {
    const cur = selectedChannel();
    if (!cur) return null;
    const norm = normalizeChannelId(cur);
    const match = channelOptions().find((opt) => normalizeChannelId(opt.id) === norm);
    return match ? match.id : null;
  });

  // Fetch live untracked commits via `release.preview` for this project + channel
  effect(() => {
    const pid = props.projectId();
    const ch = activeChannel();
    const seq = ++previewFetchSeq;
    if (!pid) {
      untracked(() => previewUntracked.set([]));
      return;
    }
    void store
      .previewProjectRelease(pid, undefined, ch ?? undefined)
      .then((res) => {
        if (seq !== previewFetchSeq) return;
        const raw = Array.isArray(res?.untrackedCommits) ? res!.untrackedCommits : [];
        previewUntracked.set(raw.filter(isReleaseRelevantCommit));
      })
      .catch(() => {
        if (seq !== previewFetchSeq) return;
        previewUntracked.set([]);
      });
  });

  const filteredUnreleasedCards = computed<TaskCardRecord[]>(() => {
    const ch = activeChannel();
    const cards = allUnreleasedCards();
    if (!ch) return cards;
    const formal = formalChannels();
    if (formal.length > 0) {
      return filterPendingCardsForChannel(cards, ch, formal);
    }
    const chNorm = normalizeChannelId(ch);
    return cards.filter((c) => {
      if (c.releasedChannels.some((r) => normalizeChannelId(r) === chNorm)) return false;
      if (c.exemptedChannels?.some((e) => normalizeChannelId(e) === chNorm)) return false;
      if (c.affectedChannels.length === 0) return true;
      return c.affectedChannels.some((a) => normalizeChannelId(a) === chNorm);
    });
  });

  const dedupedUntrackedCommits = computed<ReleaseUntrackedCommit[]>(() => {
    const seen = new Set<string>();
    for (const card of filteredUnreleasedCards()) {
      for (const entry of resolveCardCommitEntries(card)) {
        seen.add(entry.sha.slice(0, 12).toLowerCase());
      }
    }
    return previewUntracked().filter((c) => {
      const sha = (c.sha ?? "").trim();
      if (!sha) return false;
      const key = sha.slice(0, 12).toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  });

  const filteredReleases = computed<ReleaseRecord[]>(() =>
    filterTimelineReleases(store.releases(), props.projectId(), activeChannel(), project()),
  );

  const unreleasedCommitTotal = computed(() => {
    let total = dedupedUntrackedCommits().length;
    for (const c of filteredUnreleasedCards()) {
      total += resolveCardCommitEntries(c).length;
    }
    return total;
  });

  const hasUnreleasedItems = computed(
    () => filteredUnreleasedCards().length > 0 || dedupedUntrackedCommits().length > 0,
  );

  const cardsForRelease = (rel: ReleaseRecord): TaskCardRecord[] => {
    const formal = formalChannels();
    return projectTaskCards()
      .filter(
        (c) =>
          (c.releaseId === rel.id || rel.cardIds.includes(c.id)) &&
          isReleaseRelevantCard(c, formal, { mode: "released" }),
      )
      .slice()
      .sort((a, b) => b.seq - a.seq);
  };

  // Hot-Reuse Slot Snapshot Rule (docs/LESSONS.md §11): always pass sealed commitSha when opening diff
  const diffReturnTarget = () => ({
    kind: "release_timeline" as const,
    projectId: props.projectId(),
    initialChannel: selectedChannel() ?? null,
  });

  const openCardDiff = (card: TaskCardRecord) => {
    const sealedCommitSha = card.mergedCommit?.trim() || card.commits[0]?.trim() || null;
    const returnTo = diffReturnTarget();
    if (card.subAgentId) {
      store.selectSubAgent(card.projectId, card.subAgentId);
      store.showDiffView(sealedCommitSha, { returnTo });
    } else if (sealedCommitSha) {
      store.selectProjectWorkspace(card.projectId);
      store.showDiffView(sealedCommitSha, { returnTo });
    } else {
      store.selectProjectWorkspace(card.projectId);
    }
  };

  const openCommitDiff = (sha: string) => {
    const clean = sha.trim();
    if (!clean) return;
    const pid = props.projectId();
    const returnTo = diffReturnTarget();
    if (pid) store.selectProjectWorkspace(pid);
    store.showDiffView(clean, { returnTo });
  };

  const toggleRelease = (relId: string) => {
    expandedReleaseIds.update((cur) => ({ ...cur, [relId]: !cur[relId] }));
  };

  const toggleUnreleasedCard = (cardId: string) => {
    expandedUnreleasedCardIds.update((cur) => ({ ...cur, [cardId]: !cur[cardId] }));
  };

  const sectionCardStyle = () => ({
    backgroundColor: chrome().cardBg,
    borderWidth: 1,
    borderColor: chrome().borderColor,
    borderRadius: chrome().radius,
    boxShadow: chrome().cardShadow,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 8,
  });

  const renderProjectAvatar = () => {
    const p = () => project();
    const logoUrl = () => (p() ? resolveProjectAvatarLogoUrl(p()!) : null);
    const accent = () =>
      p()
        ? resolveProjectAccent(p()!.accentIndex, props.themeMode()).color
        : props.palette().textMuted;
    return (
      <View
        style={{
          width: 18,
          height: 18,
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
        }}
      >
        <If
          when={Boolean(logoUrl())}
          else={
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: props.palette().radius.pill,
                backgroundColor: accent(),
              }}
            />
          }
        >
          <Image
            src={logoUrl()!}
            style={{
              width: 16,
              height: 16,
              borderRadius: props.palette().radius.sm > 0 ? 3 : 0,
              objectFit: "cover",
            }}
          />
        </If>
      </View>
    );
  };

  const renderCommitRow = (
    entry: ResolvedCommitEntry,
    rowTestID: string,
  ) => (
    <View
      role="button"
      testID={rowTestID}
      onPress={() => openCommitDiff(entry.sha)}
      hoverStyle={{ backgroundColor: props.palette().bgHover }}
      style={{
        ...HOVER_TRANSITION,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        paddingHorizontal: 6,
        paddingVertical: 3,
        borderRadius: props.palette().radius.sm,
        cursor: "pointer",
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
        <Text
          style={{
            fontFamily: FONT_MONO,
            fontSize: fs(10.5),
            fontWeight: "600",
            color: props.palette().accentText,
            flexShrink: 0,
            fontVariant: ["tabular-nums"],
          }}
        >
          {entry.shortSha}
        </Text>
        <Text
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(11),
            lineHeight: lh(15, 11),
            color: props.palette().textSecondary,
            numberOfLines: 1,
            flex: 1,
            minWidth: 0,
          }}
        >
          {entry.subject}
        </Text>
      </View>
      <SolarIcon name="diff" size={11} color={props.palette().textFaint} />
    </View>
  );

  return (
    <View
      testID="release-timeline-pane"
      style={{ flex: 1, minHeight: 0, flexDirection: "column", backgroundColor: "transparent" }}
    >
      <Scroll
        {...glideScroll()}
        testID="release-timeline-scroll"
        style={{ flex: 1, minHeight: 0, backgroundColor: "transparent" }}
        contentStyle={{
          paddingHorizontal: LAYOUT_SPACE.paneScrollPad,
          paddingVertical: LAYOUT_SPACE.paneScrollPad,
          gap: 12,
        }}
      >
        <If
          when={Boolean(project())}
          else={
            <View testID="release-timeline-not-found" style={sectionCardStyle()}>
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  color: props.palette().textMuted,
                }}
              >
                {t(store.locale(), "releaseTimeline.projectNotFound")}
              </Text>
            </View>
          }
        >
          {/* 1. Project Version Summary & Channel Filter Strip */}
          <View testID="release-timeline-summary" style={sectionCardStyle()}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1, minWidth: 0 }}>
                {renderProjectAvatar()}
                <Text
                  testID="release-timeline-project-name"
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(13),
                    fontWeight: "700",
                    color: props.palette().textPrimary,
                    numberOfLines: 1,
                    flexShrink: 1,
                  }}
                >
                  {project()?.name ?? props.projectId()}
                </Text>
                <If when={Boolean(versionOverview().currentVersion)}>
                  <View
                    testID="release-timeline-current-version"
                    style={statusBadgeBoxStyle(props.palette(), "success", { compact: true })}
                  >
                    <Text
                      style={statusBadgeTextStyle(props.palette(), "success", {
                        mono: true,
                        compact: true,
                      })}
                    >
                      {versionOverview().currentVersion!}
                    </Text>
                  </View>
                </If>
                <If when={Boolean(versionOverview().nextVersion)}>
                  <View
                    testID="release-timeline-next-version"
                    style={statusBadgeBoxStyle(props.palette(), "warn", { compact: true })}
                  >
                    <Text
                      style={statusBadgeTextStyle(props.palette(), "warn", {
                        mono: true,
                        compact: true,
                      })}
                    >
                      {`→ ${versionOverview().nextVersion!}`}
                    </Text>
                  </View>
                </If>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                <Text
                  testID="release-timeline-release-count"
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(10.5),
                    color: props.palette().textMuted,
                    fontVariant: ["tabular-nums"],
                    flexShrink: 0,
                  }}
                >
                  {t(store.locale(), "releaseTimeline.releaseCount", {
                    count: versionOverview().releasedCount,
                  })}
                </Text>
                <View
                  role="button"
                  testID="right-timeline-open-matrix-btn"
                  onPress={() => store.openReleaseMatrixView(props.projectId(), activeChannel())}
                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 3,
                    height: 22,
                    paddingHorizontal: 8,
                    borderRadius: props.palette().radius.sm,
                    borderWidth: 1,
                    borderColor: props.palette().lineSubtle,
                    backgroundColor: props.palette().bgSurface,
                    cursor: "pointer",
                    flexShrink: 0,
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(10.5),
                      fontWeight: "600",
                      color: props.palette().textPrimary,
                      numberOfLines: 1,
                    }}
                  >
                    {t(store.locale(), "releaseMatrix.openMatrix")}
                  </Text>
                </View>
              </View>
            </View>

            {/* Channel Filter Strip */}
            <If when={channelOptions().length > 0}>
              <View
                testID="release-timeline-channel-filter"
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: 5,
                  paddingTop: 2,
                }}
              >
                <View
                  role="tab"
                  testID="release-timeline-ch-all"
                  accessibilityState={{ selected: activeChannel() === null }}
                  onPress={() => selectedChannel.set(null)}
                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    paddingHorizontal: 8,
                    paddingVertical: 2,
                    borderRadius: props.palette().radius.pill,
                    borderWidth: 1,
                    borderColor:
                      activeChannel() === null
                        ? props.palette().accent
                        : props.palette().lineSubtle,
                    backgroundColor:
                      activeChannel() === null ? props.palette().accentTint : "transparent",
                    cursor: "pointer",
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(10.5),
                      fontWeight: activeChannel() === null ? "600" : "500",
                      color:
                        activeChannel() === null
                          ? props.palette().accentText
                          : props.palette().textSecondary,
                    }}
                  >
                    {t(store.locale(), "releaseTimeline.allChannels")}
                  </Text>
                </View>

                <Each of={channelOptions()} key={(opt) => opt.id}>
                  {(optAcc) => {
                    const isSel = () =>
                      activeChannel() !== null &&
                      normalizeChannelId(activeChannel()) === normalizeChannelId(optAcc().id);
                    const wm = () => optAcc().watermark;
                    const verTag = () => formatVersionLabel(wm()?.version);
                    const behindNum = () => {
                      const w = wm();
                      if (!w) return 0;
                      return w.behindCards > 0
                        ? w.behindCards
                        : (w.behindCommits ?? 0) > 0
                          ? w.behindCommits!
                          : w.untrackedAffectingCommits;
                    };
                    return (
                      <View
                        role="tab"
                        testID={`release-timeline-ch-${optAcc().id}`}
                        accessibilityState={{ selected: isSel() }}
                        onPress={() => selectedChannel.set(optAcc().id)}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          ...HOVER_TRANSITION,
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          paddingHorizontal: 8,
                          paddingVertical: 2,
                          borderRadius: props.palette().radius.pill,
                          borderWidth: 1,
                          borderColor: isSel()
                            ? props.palette().accent
                            : props.palette().lineSubtle,
                          backgroundColor: isSel() ? props.palette().accentTint : "transparent",
                          cursor: "pointer",
                        }}
                      >
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(10.5),
                            fontWeight: isSel() ? "600" : "500",
                            color: isSel()
                              ? props.palette().accentText
                              : props.palette().textSecondary,
                          }}
                        >
                          {optAcc().label}
                        </Text>
                        <If when={Boolean(verTag())}>
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(9.5),
                              color: props.palette().textMuted,
                            }}
                          >
                            {verTag()}
                          </Text>
                        </If>
                        <If when={wm()?.state === "behind" && behindNum() > 0}>
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(9.5),
                              fontWeight: "700",
                              color: props.palette().amberText,
                            }}
                          >
                            {`+${behindNum()}`}
                          </Text>
                        </If>
                        <If when={wm()?.state === "synced" || wm()?.state === "unaffected_behind"}>
                          <SolarIcon name="check" size={9} color={props.palette().greenText} />
                        </If>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </If>
          </View>

          {/* 2. Top Unreleased Pending Area */}
          <View testID="release-timeline-unreleased-section" style={sectionCardStyle()}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                <View
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: props.palette().radius.pill,
                    backgroundColor: hasUnreleasedItems()
                      ? props.palette().amber
                      : props.palette().green,
                    flexShrink: 0,
                  }}
                />
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(12),
                    fontWeight: "700",
                    color: props.palette().textPrimary,
                  }}
                >
                  {t(store.locale(), "releaseTimeline.unreleasedTitle")}
                </Text>
                <If when={hasUnreleasedItems() && Boolean(versionOverview().nextVersion)}>
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(10.5),
                      fontWeight: "600",
                      color: props.palette().amberText,
                    }}
                  >
                    {`→ ${versionOverview().nextVersion!}`}
                  </Text>
                </If>
              </View>
              <If when={hasUnreleasedItems()}>
                <Text
                  testID="release-timeline-unreleased-meta"
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(10.5),
                    color: props.palette().textMuted,
                    fontVariant: ["tabular-nums"],
                    flexShrink: 0,
                  }}
                >
                  {filteredUnreleasedCards().length > 0 && unreleasedCommitTotal() > 0
                    ? t(store.locale(), "releaseTimeline.unreleasedMeta", {
                        cards: filteredUnreleasedCards().length,
                        commits: unreleasedCommitTotal(),
                      })
                    : filteredUnreleasedCards().length > 0
                      ? t(store.locale(), "releaseTimeline.unreleasedCardsOnly", {
                          cards: filteredUnreleasedCards().length,
                        })
                      : t(store.locale(), "releaseTimeline.unreleasedCommitsOnly", {
                          commits: dedupedUntrackedCommits().length,
                        })}
                </Text>
              </If>
            </View>

            <If
              when={hasUnreleasedItems()}
              else={
                <Text
                  testID="release-timeline-unreleased-empty"
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11.5),
                    color: props.palette().textMuted,
                  }}
                >
                  {t(store.locale(), "releaseTimeline.unreleasedClean")}
                </Text>
              }
            >
              <View style={{ gap: 0 }}>
                {/* Unreleased C-xxx cards */}
                <Each of={filteredUnreleasedCards()} key={(c) => c.id}>
                  {(cardAcc) => {
                    const isOpen = () => Boolean(expandedUnreleasedCardIds()[cardAcc().id]);
                    const commits = () => resolveCardCommitEntries(cardAcc());
                    const hasDetail = () =>
                      Boolean(
                        cardAcc().goalSummary?.trim() ||
                          cardAcc().feedbackMd?.trim() ||
                          cardAcc().changedFiles.length > 0,
                      );
                    return (
                      <View
                        testID={`release-timeline-unreleased-card-${cardAcc().id}`}
                        style={{
                          borderTopWidth: 1,
                          borderTopColor: props.palette().lineSubtle,
                          paddingVertical: 7,
                          gap: 4,
                        }}
                      >
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 6,
                          }}
                        >
                          <View
                            role="button"
                            testID={`release-timeline-card-toggle-${cardAcc().id}`}
                            accessibilityState={{ expanded: isOpen() }}
                            onPress={() => toggleUnreleasedCard(cardAcc().id)}
                            hoverStyle={{ backgroundColor: props.palette().bgHover }}
                            style={{
                              ...HOVER_TRANSITION,
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 6,
                              flex: 1,
                              minWidth: 0,
                              paddingHorizontal: 4,
                              paddingVertical: 2,
                              marginLeft: -4,
                              borderRadius: props.palette().radius.sm,
                              cursor: "pointer",
                            }}
                          >
                            <SolarIcon
                              name={isOpen() ? "chevron-down" : "chevron-right"}
                              size={10}
                              color={props.palette().textFaint}
                            />
                            <Text
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(11),
                                fontWeight: "700",
                                color: props.palette().amberText,
                                flexShrink: 0,
                              }}
                            >
                              {cardAcc().code}
                            </Text>
                            <Text
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(11.5),
                                fontWeight: "600",
                                color: props.palette().textPrimary,
                                numberOfLines: 1,
                                flex: 1,
                                minWidth: 0,
                              }}
                            >
                              {cardAcc().title}
                            </Text>
                          </View>

                          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                            <If when={cardAcc().diffAdd > 0 || cardAcc().diffDel > 0}>
                              <View
                                testID={`release-timeline-card-diff-stat-${cardAcc().id}`}
                                style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 0 }}
                              >
                                <Text
                                  testID={`release-timeline-card-diff-add-${cardAcc().id}`}
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(10),
                                    fontWeight: "600",
                                    color: props.palette().greenText,
                                    fontVariant: ["tabular-nums"],
                                  }}
                                >
                                  {`+${cardAcc().diffAdd}`}
                                </Text>
                                <Text
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(10),
                                    color: props.palette().textFaint,
                                  }}
                                >
                                  /
                                </Text>
                                <Text
                                  testID={`release-timeline-card-diff-del-${cardAcc().id}`}
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(10),
                                    fontWeight: "600",
                                    color: props.palette().redText,
                                    fontVariant: ["tabular-nums"],
                                  }}
                                >
                                  {`-${cardAcc().diffDel}`}
                                </Text>
                              </View>
                            </If>
                            <View
                              role="button"
                              testID={`release-timeline-card-diff-${cardAcc().id}`}
                              onPress={() => openCardDiff(cardAcc())}
                              hoverStyle={{ backgroundColor: props.palette().bgHover }}
                              style={{
                                ...HOVER_TRANSITION,
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 3,
                                paddingHorizontal: 6,
                                paddingVertical: 2,
                                borderRadius: props.palette().radius.sm,
                                borderWidth: 1,
                                borderColor: props.palette().lineSubtle,
                                cursor: "pointer",
                              }}
                            >
                              <SolarIcon name="diff" size={10} color={props.palette().textSecondary} />
                              <Text
                                style={{
                                  fontFamily: FONT_SANS,
                                  fontSize: fs(10),
                                  fontWeight: "600",
                                  color: props.palette().textSecondary,
                                }}
                              >
                                {t(store.locale(), "releaseTimeline.viewDiff")}
                              </Text>
                            </View>
                          </View>
                        </View>

                        {/* Commit entries for this unreleased card */}
                        <If when={commits().length > 0}>
                          <View style={{ paddingLeft: 16, gap: 1 }}>
                            <Each of={commits()} key={(e) => e.sha}>
                              {(entryAcc) =>
                                renderCommitRow(
                                  entryAcc(),
                                  `release-timeline-card-commit-${cardAcc().id}-${entryAcc().shortSha}`,
                                )
                              }
                            </Each>
                          </View>
                        </If>

                        {/* Expandable card details (LazyCollapsible + Markdown rendering) */}
                        <If when={hasDetail()}>
                          <LazyCollapsible
                            open={isOpen}
                            content={() => (
                              <View
                                testID={`release-timeline-card-detail-${cardAcc().id}`}
                                style={{
                                  paddingLeft: 16,
                                  paddingTop: 4,
                                  gap: 5,
                                }}
                              >
                                <If when={Boolean(cardAcc().goalSummary?.trim())}>
                                  <Text
                                    style={{
                                      fontFamily: FONT_SANS,
                                      fontSize: fs(11),
                                      lineHeight: lh(16, 11),
                                      color: props.palette().textSecondary,
                                    }}
                                  >
                                    {cardAcc().goalSummary!.trim()}
                                  </Text>
                                </If>
                                <If when={Boolean(cardAcc().feedbackMd?.trim())}>
                                  <MarkdownMessage
                                    markdown={() => cardAcc().feedbackMd!.trim()}
                                    store={store}
                                    palette={props.palette}
                                    themeMode={props.themeMode}
                                    locale={() => store.locale()}
                                    surface="compact"
                                    basePath={() => project()?.path}
                                    sourceProjectId={() => cardAcc().projectId}
                                  />
                                </If>
                                <If when={cardAcc().changedFiles.length > 0}>
                                  <Text
                                    style={{
                                      fontFamily: FONT_MONO,
                                      fontSize: fs(10),
                                      color: props.palette().textFaint,
                                    }}
                                  >
                                    {t(store.locale(), "releaseTimeline.changedFilesCount", {
                                      count: cardAcc().changedFiles.length,
                                    })}
                                  </Text>
                                </If>
                              </View>
                            )}
                          />
                        </If>
                      </View>
                    );
                  }}
                </Each>

                {/* Untracked commits from release.preview */}
                <If when={dedupedUntrackedCommits().length > 0}>
                  <View
                    testID="release-timeline-untracked-list"
                    style={{
                      borderTopWidth: 1,
                      borderTopColor: props.palette().lineSubtle,
                      paddingTop: 7,
                      gap: 3,
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(10.5),
                        fontWeight: "600",
                        color: props.palette().textMuted,
                      }}
                    >
                      {t(store.locale(), "releaseTimeline.untrackedCommitsTitle", {
                        count: dedupedUntrackedCommits().length,
                      })}
                    </Text>
                    <View style={{ gap: 1 }}>
                      <Each of={dedupedUntrackedCommits()} key={(uc) => uc.sha}>
                        {(ucAcc) => {
                          const short = () => ucAcc().sha.slice(0, 7);
                          return renderCommitRow(
                            {
                              sha: ucAcc().sha,
                              shortSha: short(),
                              subject: ucAcc().subject,
                            },
                            `release-timeline-untracked-commit-${short()}`,
                          );
                        }}
                      </Each>
                    </View>
                  </View>
                </If>
              </View>
            </If>
          </View>

          {/* 3. Historical Release Timeline (`vX.Y.Z (R-xxx)` collapsible cards) */}
          <View testID="release-timeline-history-section" style={{ gap: 8 }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingHorizontal: 2,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <SolarIcon name="clock" size={12} color={props.palette().textSecondary} />
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(11.5),
                    fontWeight: "700",
                    color: props.palette().textPrimary,
                  }}
                >
                  {t(store.locale(), "releaseTimeline.historyTitle")}
                </Text>
              </View>
              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(10.5),
                  color: props.palette().textMuted,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {String(filteredReleases().length)}
              </Text>
            </View>

            <If
              when={filteredReleases().length > 0}
              else={
                <View testID="release-timeline-history-empty" style={sectionCardStyle()}>
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11.5),
                      color: props.palette().textMuted,
                    }}
                  >
                    {t(store.locale(), "releaseTimeline.historyEmpty")}
                  </Text>
                </View>
              }
            >
              <View testID="release-timeline-history-list" style={{ gap: 8 }}>
                <Each of={filteredReleases()} key={(r) => r.id}>
                  {(relAcc) => {
                    const isOpen = () => Boolean(expandedReleaseIds()[relAcc().id]);
                    const channelTags = () => resolveReleaseChannelTags(relAcc());
                    const includedCards = () => cardsForRelease(relAcc());
                    const releaseUntracked = () =>
                      (relAcc().untrackedCommits ?? []).filter(isReleaseRelevantCommit);
                    const copyKey = () => `changelog:${relAcc().id}`;
                    const isCopied = () => copiedKey() === copyKey();
                    return (
                      <View
                        testID={`release-timeline-release-${relAcc().id}`}
                        style={{
                          backgroundColor: chrome().cardBg,
                          borderWidth: 1,
                          borderColor: chrome().borderColor,
                          borderRadius: chrome().radius,
                          boxShadow: chrome().cardShadow,
                          paddingHorizontal: 14,
                          paddingVertical: 10,
                          gap: 0,
                        }}
                      >
                        {/* Collapsed Header Row */}
                        <View
                          testID={`release-timeline-release-header-${relAcc().id}`}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                          }}
                        >
                          <View
                            role="button"
                            testID={`release-timeline-release-toggle-${relAcc().id}`}
                            accessibilityState={{ expanded: isOpen() }}
                            onPress={() => toggleRelease(relAcc().id)}
                            hoverStyle={{ backgroundColor: props.palette().bgHover }}
                            style={{
                              ...HOVER_TRANSITION,
                              flex: 1,
                              minWidth: 0,
                              marginLeft: -6,
                              paddingHorizontal: 6,
                              paddingVertical: 3,
                              borderRadius: props.palette().radius.sm,
                              gap: 4,
                              cursor: "pointer",
                            }}
                          >
                            <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                              <SolarIcon
                                name={isOpen() ? "chevron-down" : "chevron-right"}
                                size={11}
                                color={props.palette().textFaint}
                              />
                              <Text
                                testID={`release-timeline-release-title-${relAcc().id}`}
                                style={{
                                  fontFamily: FONT_MONO,
                                  fontSize: fs(12),
                                  fontWeight: "700",
                                  color: props.palette().textPrimary,
                                }}
                              >
                                {formatReleaseTitle(relAcc())}
                              </Text>
                              <Each of={channelTags()} key={(tag) => tag}>
                                {(tagAcc) => (
                                  <View
                                    style={statusBadgeBoxStyle(props.palette(), "accent", { compact: true })}
                                  >
                                    <Text
                                      style={statusBadgeTextStyle(props.palette(), "accent", {
                                        mono: true,
                                        compact: true,
                                      })}
                                    >
                                      {tagAcc()}
                                    </Text>
                                  </View>
                                )}
                              </Each>
                            </View>
                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 8,
                                paddingLeft: 17,
                              }}
                            >
                              <Text
                                style={{
                                  fontFamily: FONT_MONO,
                                  fontSize: fs(10.5),
                                  color: props.palette().textMuted,
                                  fontVariant: ["tabular-nums"],
                                }}
                              >
                                {formatReleaseDate(relAcc().releasedAt ?? relAcc().createdAt)}
                              </Text>
                              <If when={includedCards().length > 0}>
                                <Text
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(10.5),
                                    color: props.palette().textSecondary,
                                    fontVariant: ["tabular-nums"],
                                  }}
                                >
                                  {t(store.locale(), "briefingV2.cardCount", {
                                    count: includedCards().length,
                                  })}
                                </Text>
                              </If>
                              <If when={Boolean(relAcc().targetCommit?.trim())}>
                                <Text
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(10),
                                    color: props.palette().textFaint,
                                  }}
                                >
                                  {relAcc().targetCommit.trim().slice(0, 7)}
                                </Text>
                              </If>
                            </View>
                          </View>

                          {/* One-Click Copy Changelog Button */}
                          <View
                            role="button"
                            testID={`release-timeline-copy-changelog-${relAcc().id}`}
                            onPress={() => {
                              const md = buildReleaseChangelogMarkdown(
                                relAcc(),
                                includedCards(),
                                store.locale(),
                              );
                              copyWithFeedback(copyKey(), md);
                            }}
                            hoverStyle={{ backgroundColor: props.palette().bgHover }}
                            style={{
                              ...HOVER_TRANSITION,
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 4,
                              paddingHorizontal: 8,
                              paddingVertical: 4,
                              borderRadius: props.palette().radius.sm,
                              borderWidth: 1,
                              borderColor: isCopied()
                                ? props.palette().green
                                : props.palette().lineSubtle,
                              backgroundColor: isCopied()
                                ? props.palette().greenTint
                                : "transparent",
                              cursor: "pointer",
                              flexShrink: 0,
                            }}
                          >
                            <SolarIcon
                              name={isCopied() ? "check" : "file-text"}
                              size={11}
                              color={
                                isCopied()
                                  ? props.palette().greenText
                                  : props.palette().textSecondary
                              }
                            />
                            <Text
                              testID={
                                isCopied()
                                  ? `release-timeline-copy-changelog-done-${relAcc().id}`
                                  : undefined
                              }
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(10.5),
                                fontWeight: "600",
                                color: isCopied()
                                  ? props.palette().greenText
                                  : props.palette().textSecondary,
                              }}
                            >
                              {isCopied()
                                ? t(store.locale(), "releaseTimeline.changelogCopied")
                                : t(store.locale(), "releaseTimeline.copyChangelog")}
                            </Text>
                          </View>
                        </View>

                        {/* Expanded Release Details (LazyCollapsible, 1px hairline dividers, zero heavy nested boxes) */}
                        <LazyCollapsible
                          open={isOpen}
                          content={() => (
                            <View
                              testID={`release-timeline-release-body-${relAcc().id}`}
                              style={{
                                marginTop: 10,
                                paddingTop: 10,
                                borderTopWidth: 1,
                                borderTopColor: props.palette().lineSubtle,
                                gap: 10,
                              }}
                            >
                              {/* 1. Release Summary (real Markdown rendering) */}
                              <If when={Boolean(relAcc().summaryMd?.trim())}>
                                <View testID={`release-timeline-release-summary-${relAcc().id}`}>
                                  <MarkdownMessage
                                    markdown={() => relAcc().summaryMd!.trim()}
                                    store={store}
                                    palette={props.palette}
                                    themeMode={props.themeMode}
                                    locale={() => store.locale()}
                                    surface="compact"
                                    basePath={() => project()?.path}
                                    sourceProjectId={() => relAcc().projectId}
                                  />
                                </View>
                              </If>

                              {/* 2. Platform Artifacts (filename, size, short SHA-256 + click to copy full SHA-256) */}
                              <If when={relAcc().artifacts.length > 0}>
                                <View
                                  testID={`release-timeline-release-artifacts-${relAcc().id}`}
                                  style={{ gap: 5 }}
                                >
                                  <Text
                                    style={{
                                      fontFamily: FONT_MONO,
                                      fontSize: fs(10.5),
                                      fontWeight: "700",
                                      color: props.palette().textMuted,
                                    }}
                                  >
                                    {t(store.locale(), "releaseTimeline.artifactsTitle")}
                                  </Text>
                                  <View style={{ gap: 0 }}>
                                    <Each
                                      of={relAcc().artifacts}
                                      key={(art, idx) => `${art.channel}:${art.path}:${idx}`}
                                    >
                                      {(artAcc, idxAcc) => {
                                        const art = () => artAcc() as ReleaseArtifactCheck;
                                        const shaFull = () => art().sha256?.trim() ?? "";
                                        const shaKey = () => `sha:${relAcc().id}:${idxAcc()}`;
                                        const isShaCopied = () => copiedKey() === shaKey();
                                        const sizeText = () => formatArtifactBytes(art().sizeBytes);
                                        return (
                                          <View
                                            testID={`release-timeline-artifact-${relAcc().id}-${idxAcc()}`}
                                            style={{
                                              flexDirection: "row",
                                              alignItems: "center",
                                              justifyContent: "space-between",
                                              gap: 8,
                                              paddingVertical: 5,
                                              borderTopWidth: idxAcc() > 0 ? 1 : 0,
                                              borderTopColor: props.palette().lineSubtle,
                                            }}
                                          >
                                            <View
                                              style={{
                                                flexDirection: "row",
                                                alignItems: "center",
                                                gap: 6,
                                                flex: 1,
                                                minWidth: 0,
                                              }}
                                            >
                                              <SolarIcon
                                                name={art().verified ? "check-circle" : "box"}
                                                size={11}
                                                color={
                                                  art().verified
                                                    ? props.palette().greenText
                                                    : props.palette().textMuted
                                                }
                                              />
                                              <Text
                                                accessibilityLabel={art().path}
                                                style={{
                                                  fontFamily: FONT_MONO,
                                                  fontSize: fs(11),
                                                  color: props.palette().textPrimary,
                                                  numberOfLines: 1,
                                                  flexShrink: 1,
                                                }}
                                              >
                                                {resolveArtifactFileName(art().path)}
                                              </Text>
                                              <If when={Boolean(sizeText())}>
                                                <Text
                                                  style={{
                                                    fontFamily: FONT_MONO,
                                                    fontSize: fs(10),
                                                    color: props.palette().textFaint,
                                                    fontVariant: ["tabular-nums"],
                                                    flexShrink: 0,
                                                  }}
                                                >
                                                  {sizeText()}
                                                </Text>
                                              </If>
                                            </View>
                                            <If when={Boolean(shaFull())}>
                                              <View
                                                role="button"
                                                testID={`release-timeline-artifact-sha-${relAcc().id}-${idxAcc()}`}
                                                accessibilityLabel={t(store.locale(), "releaseTimeline.copySha256")}
                                                onPress={() => copyWithFeedback(shaKey(), shaFull())}
                                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                                style={{
                                                  ...HOVER_TRANSITION,
                                                  flexDirection: "row",
                                                  alignItems: "center",
                                                  gap: 4,
                                                  paddingHorizontal: 6,
                                                  paddingVertical: 2,
                                                  borderRadius: props.palette().radius.sm,
                                                  borderWidth: 1,
                                                  borderColor: isShaCopied()
                                                    ? props.palette().green
                                                    : props.palette().lineSubtle,
                                                  cursor: "pointer",
                                                  flexShrink: 0,
                                                }}
                                              >
                                                <Text
                                                  style={{
                                                    fontFamily: FONT_MONO,
                                                    fontSize: fs(10),
                                                    color: isShaCopied()
                                                      ? props.palette().greenText
                                                      : props.palette().textMuted,
                                                  }}
                                                >
                                                  {isShaCopied()
                                                    ? t(store.locale(), "releaseTimeline.shaCopied")
                                                    : shaFull().slice(0, 12)}
                                                </Text>
                                              </View>
                                            </If>
                                          </View>
                                        );
                                      }}
                                    </Each>
                                  </View>
                                </View>
                              </If>

                              {/* 3. Included C-xxx Cards & Per-Commit History */}
                              <View
                                testID={`release-timeline-release-cards-${relAcc().id}`}
                                style={{ gap: 5 }}
                              >
                                <Text
                                  style={{
                                    fontFamily: FONT_MONO,
                                    fontSize: fs(10.5),
                                    fontWeight: "700",
                                    color: props.palette().textMuted,
                                  }}
                                >
                                  {t(store.locale(), "releaseTimeline.cardsAndCommitsTitle")}
                                </Text>
                                <If
                                  when={includedCards().length > 0}
                                  else={
                                    <If when={releaseUntracked().length === 0}>
                                      <Text
                                        style={{
                                          fontFamily: FONT_SANS,
                                          fontSize: fs(11),
                                          color: props.palette().textFaint,
                                        }}
                                      >
                                        {t(store.locale(), "releaseTimeline.noCardsRecorded")}
                                      </Text>
                                    </If>
                                  }
                                >
                                  <View style={{ gap: 0 }}>
                                    <Each of={includedCards()} key={(c) => c.id}>
                                      {(cardAcc, idxAcc) => {
                                        const commits = () => resolveCardCommitEntries(cardAcc());
                                        return (
                                          <View
                                            testID={`release-timeline-release-card-${relAcc().id}-${cardAcc().id}`}
                                            style={{
                                              paddingVertical: 6,
                                              borderTopWidth: idxAcc() > 0 ? 1 : 0,
                                              borderTopColor: props.palette().lineSubtle,
                                              gap: 3,
                                            }}
                                          >
                                            <View
                                              style={{
                                                flexDirection: "row",
                                                alignItems: "center",
                                                justifyContent: "space-between",
                                                gap: 8,
                                              }}
                                            >
                                              <View
                                                style={{
                                                  flexDirection: "row",
                                                  alignItems: "center",
                                                  gap: 6,
                                                  flex: 1,
                                                  minWidth: 0,
                                                }}
                                              >
                                                <Text
                                                  style={{
                                                    fontFamily: FONT_MONO,
                                                    fontSize: fs(11),
                                                    fontWeight: "700",
                                                    color: props.palette().greenText,
                                                    flexShrink: 0,
                                                  }}
                                                >
                                                  {cardAcc().code}
                                                </Text>
                                                <Text
                                                  style={{
                                                    fontFamily: FONT_SANS,
                                                    fontSize: fs(11.5),
                                                    fontWeight: "600",
                                                    color: props.palette().textPrimary,
                                                    numberOfLines: 1,
                                                    flex: 1,
                                                    minWidth: 0,
                                                  }}
                                                >
                                                  {cardAcc().title}
                                                </Text>
                                              </View>
                                              <If when={Boolean(cardAcc().mergedCommit || cardAcc().commits.length > 0)}>
                                                <View
                                                  role="button"
                                                  testID={`release-timeline-release-card-diff-${cardAcc().id}`}
                                                  onPress={() => openCardDiff(cardAcc())}
                                                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                                  style={{
                                                    ...HOVER_TRANSITION,
                                                    flexDirection: "row",
                                                    alignItems: "center",
                                                    gap: 3,
                                                    paddingHorizontal: 6,
                                                    paddingVertical: 1,
                                                    borderRadius: props.palette().radius.sm,
                                                    borderWidth: 1,
                                                    borderColor: props.palette().lineSubtle,
                                                    cursor: "pointer",
                                                    flexShrink: 0,
                                                  }}
                                                >
                                                  <SolarIcon name="diff" size={10} color={props.palette().textSecondary} />
                                                  <Text
                                                    style={{
                                                      fontFamily: FONT_SANS,
                                                      fontSize: fs(10),
                                                      color: props.palette().textSecondary,
                                                    }}
                                                  >
                                                    {t(store.locale(), "releaseTimeline.viewDiff")}
                                                  </Text>
                                                </View>
                                              </If>
                                            </View>
                                            <If when={commits().length > 0}>
                                              <View style={{ paddingLeft: 12, gap: 1 }}>
                                                <Each of={commits()} key={(e) => e.sha}>
                                                  {(entryAcc) =>
                                                    renderCommitRow(
                                                      entryAcc(),
                                                      `release-timeline-release-commit-${relAcc().id}-${entryAcc().shortSha}`,
                                                    )
                                                  }
                                                </Each>
                                              </View>
                                            </If>
                                          </View>
                                        );
                                      }}
                                    </Each>
                                  </View>
                                </If>
                              </View>

                              {/* 4. Release-level Untracked Commits */}
                              <If when={releaseUntracked().length > 0}>
                                <View
                                  testID={`release-timeline-release-untracked-${relAcc().id}`}
                                  style={{
                                    paddingTop: 6,
                                    borderTopWidth: 1,
                                    borderTopColor: props.palette().lineSubtle,
                                    gap: 3,
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontFamily: FONT_MONO,
                                      fontSize: fs(10.5),
                                      fontWeight: "600",
                                      color: props.palette().textMuted,
                                    }}
                                  >
                                    {t(store.locale(), "releaseTimeline.untrackedCommitsTitle", {
                                      count: releaseUntracked().length,
                                    })}
                                  </Text>
                                  <View style={{ gap: 1 }}>
                                    <Each of={releaseUntracked()} key={(uc) => uc.sha}>
                                      {(ucAcc) => {
                                        const short = () => ucAcc().sha.slice(0, 7);
                                        return renderCommitRow(
                                          {
                                            sha: ucAcc().sha,
                                            shortSha: short(),
                                            subject: ucAcc().subject,
                                          },
                                          `release-timeline-release-untracked-commit-${relAcc().id}-${short()}`,
                                        );
                                      }}
                                    </Each>
                                  </View>
                                </View>
                              </If>
                            </View>
                          )}
                        />
                      </View>
                    );
                  }}
                </Each>
              </View>
            </If>
          </View>
        </If>
      </Scroll>
    </View>
  );
}
