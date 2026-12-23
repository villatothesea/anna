import {
  cleanup,
  computed,
  createAnimatedValue,
  Easing,
  effect,
  Image,
  Scroll,
  signal,
  Text,
  untracked,
  View,
} from "nsh";
import { Input, Tooltip } from "nsh/base";
import type { AnnaStore } from "../client/annaClient";
import { isDesktopWindowVisible } from "../client/windowVisibility";
import type {
  Project,
  ReleasePreviewRecord,
  ReleaseRecord,
  ReleaseUntrackedCommit,
  TaskCardRecord,
} from "../client/types";
import { t, type Locale } from "../i18n";
import { glideScroll } from "../theme/glideScroll";
import {
  animateNextLayout,
  CHEVRON_TRANSITION,
  HOVER_TRANSITION,
  isAppMotionReduced,
  LAYOUT_FAST_TRANSITION,
} from "../theme/motion";
import {
  floatingSurfaceStyle,
  FONT_MONO,
  FONT_SANS,
  fs,
  hexToRgba,
  lh,
  resolveProjectAccent,
  type NordPalette,
  type ThemeMode,
} from "../theme/nord";
import { AnnaSpinner } from "./AnnaSpinner";
import {
  statusBadgeBoxStyle,
  statusBadgeTextStyle,
  type StatusBadgeTone,
} from "./Badge";
import { resolveCardChrome } from "./BriefingBoard";
import { AnnaButton } from "./Button";
import { resolveProjectAvatarLogoUrl, SolarIcon } from "./Icons";
import { MarkdownMessage } from "./MarkdownMessage";
import { LazyCollapsible } from "./MeasuredReveal";
import { SlidingSlotActiveContext } from "./SlidingTabs";
import {
  formatVersionLabel,
  inferNextSemverVersion,
  isReleaseRelevantCommit,
  resolveCardCommitEntries,
  type ResolvedCommitEntry,
} from "./ReleaseTimelinePane";
import {
  isCreativeDeliveryCard,
  isPreviewReleaseProfile,
  resolveEffectiveUiReleaseProfiles,
} from "../../../../packages/shared/src/briefing-state";
import type {
  ReleaseProfileDTO,
  ReleaseProfileKind,
  ReleaseProfileMode,
} from "../../../../packages/shared/src/domain";
import {
  canonicalizeChannelId,
  channelMatchesIdentifier,
  computeCardChannelCoverage,
  formatCompactChannelShortLabel,
  isChannelReleaseActionDisabled,
  isFormalSettlingChannel,
  normalizeChannelId,
  resolveChannelHumanDescription,
  type ChannelWatermarkStatusDTO,
} from "../../../../packages/shared/src/release-channels";

/* ============================================================================
 * Domain & View-Model Types
 * ============================================================================ */

export type MatrixWatermarkState = "synced" | "behind" | "never" | "packaging" | "failed";
export type MatrixCellState = "included" | "pending" | "packaging" | "na" | "exempt";

/** Returns true for cells that belong to a channel's active pending/packaging scope. */
export function isMatrixCellActionable(state: MatrixCellState | undefined): boolean {
  return state === "pending" || state === "packaging";
}

export interface MatrixChannelSpec {
  id: string;
  name: string;
  shortLabel: string;
  description: string;
  mode: ReleaseProfileMode;
  kind: ReleaseProfileKind | null;
  isPreview: boolean;
  isFormal: boolean;
  isVirtualMilestone: boolean;
  currentVersion: string | null;
  nextVersion: string | null;
  currentCommit: string | null;
  packageCmd: string | null;
  releasePrompt: string | null;
  artifactPaths: string[];
  watermark: MatrixWatermarkState;
  pendingCardCount: number;
  untrackedCount: number;
  selectable: boolean;
  activeReleaseId: string | null;
  activeReleaseAgentId: string | null;
  failedError: string | null;
}

export interface MatrixCardRow {
  card: TaskCardRecord;
  code: string;
  shortCommit: string;
  title: string;
  changedFilesSummary: string;
  cells: Record<string, MatrixCellState>;
}

export interface MatrixUntrackedRow {
  sha: string;
  shortSha: string;
  subject: string;
  cells: Record<string, MatrixCellState>;
}

export interface ProjectReleaseMatrixModel {
  branch: string;
  headShortSha: string | null;
  hasManifest: boolean;
  channels: MatrixChannelSpec[];
  cardRows: MatrixCardRow[];
  untrackedRows: MatrixUntrackedRow[];
  formalChannels: Array<{ id: string; aliases?: readonly string[] | null }>;
}

/* ============================================================================
 * Pure Matrix Builders (Unit-Testable Single Source of Truth)
 * ============================================================================ */

export function resolveMatrixColumnWidth(channelCount: number): number {
  if (channelCount <= 1) return 96;
  if (channelCount === 2) return 84;
  if (channelCount === 3) return 68;
  return 56;
}

/** Switches matrix status cells to compact symbols when 3+ channels share narrow columns. */
export function shouldUseCompactMatrixCell(channelCount: number, columnWidth?: number): boolean {
  const width = columnWidth ?? resolveMatrixColumnWidth(channelCount);
  return channelCount >= 3 || width < 76;
}

export type MatrixCellIndicatorKind = "pulse" | "dot" | "check" | "minus" | "dash";

/**
 * Returns clean label text, semantic indicator kind (rendered via native vector dot / SolarIcon,
 * zero raw Unicode glyphs), and full hover tooltip text for a matrix cell.
 */
export function resolveMatrixCellPresentation(
  state: MatrixCellState,
  compact: boolean,
  locale: Locale,
  channelName?: string,
): { text: string; label: string; indicator: MatrixCellIndicatorKind; tooltip: string } {
  const label =
    state === "packaging"
      ? t(locale, "releaseMatrix.cellPackaging")
      : state === "pending"
        ? t(locale, "releaseMatrix.cellPending")
        : state === "included"
          ? t(locale, "releaseMatrix.cellIncluded")
          : state === "exempt"
            ? t(locale, "releaseMatrix.cellExempt")
            : t(locale, "releaseMatrix.cellNa");
  const indicator: MatrixCellIndicatorKind =
    state === "packaging"
      ? "pulse"
      : state === "pending"
        ? "dot"
        : state === "included"
          ? "check"
          : state === "exempt"
            ? "minus"
            : "dash";
  const text = compact || state === "na" ? "" : label;
  const cleanChannel = channelName?.trim() ?? "";
  const tooltip = cleanChannel ? `${cleanChannel} · ${label}` : label;
  return { text, label, indicator, tooltip };
}

/**
 * Restrained GPUI-thread breathing pulse indicator for active `"packaging"` releases.
 * - Zero JS `requestAnimationFrame` loops (100% `createAnimatedValue` on GPUI thread).
 * - Automatically pauses when `isAppMotionReduced()`, window hidden, or sliding pane hidden/gliding.
 */
function PackagingPulseDot(props: {
  palette: () => NordPalette;
  size?: number;
  testID?: string;
}) {
  const dim = () => props.size ?? 10;
  const coreDim = () => Math.max(5, Math.round(dim() * 0.56));
  const slot = SlidingSlotActiveContext();
  const phase = createAnimatedValue(0);

  const haloOpacity = phase.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: [0.22, 0.72, 0.22],
    easing: Easing.inOut(Easing.sin),
  });
  const haloScale = phase.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: [0.82, 1.24, 0.82],
    easing: Easing.inOut(Easing.sin),
  });

  cleanup(() => {
    void phase.stop();
  });

  const isAnimated = computed(() => {
    const active = isDesktopWindowVisible() && !slot.isSlotHidden() && !slot.isSlotGliding();
    const reduced = isAppMotionReduced();
    untracked(() => {
      if (!active || reduced) {
        void phase.stop();
        phase.set(0.5);
      } else {
        void phase.keyframes([0, 1], {
          duration: 1800,
          easing: "linear",
          iterations: "infinite",
        });
      }
    });
    return active && !reduced;
  });

  return (
    <View
      testID={props.testID}
      accessibilityValue={{ text: isAnimated() ? "pulsing" : "static" }}
      style={{
        width: dim(),
        height: dim(),
        alignItems: "center",
        justifyContent: "center",
        position: "relative",
        flexShrink: 0,
      }}
    >
      <View
        style={{
          position: "absolute",
          width: dim(),
          height: dim(),
          borderRadius: 999,
          backgroundColor: hexToRgba(
            props.palette().accent,
            props.palette().mode === "dark" ? 0.36 : 0.26,
          ),
          opacity: isAnimated() ? haloOpacity : 0.32,
          transform: isAnimated() ? [{ scale: haloScale }] : undefined,
        }}
      />
      <View
        style={{
          width: coreDim(),
          height: coreDim(),
          borderRadius: 999,
          backgroundColor: props.palette().accent,
        }}
      />
    </View>
  );
}

function shortCommitSha(sha: string | null | undefined): string | null {
  const clean = (sha ?? "").trim();
  return clean ? clean.slice(0, 7) : null;
}

function releaseMatchesChannel(
  rel: ReleaseRecord,
  channel: { id: string; name?: string | null; aliases?: readonly string[] | null },
  singleChannel: boolean,
): boolean {
  if (channelMatchesIdentifier(channel, rel.profileId)) return true;
  if (channelMatchesIdentifier(channel, rel.profileName)) return true;
  if (
    Array.isArray(rel.channels) &&
    rel.channels.some((ch) => channelMatchesIdentifier(channel, ch))
  ) {
    return true;
  }
  if (singleChannel && !rel.profileId && (!rel.channels || rel.channels.length === 0)) {
    return true;
  }
  return false;
}

/**
 * Computes the exact 4-state matrix cell for a `merged_unreleased` / `releasing` task card
 * against a specific release channel:
 * - `"included"` (`✓ 已含`): already released on this channel
 * - `"exempt"` (`⊘ 免发`): explicitly exempted on this channel
 * - `"pending"` (`● 待发`): belongs to this channel's required/remaining set and not yet shipped
 * - `"na"` (`— 不涉及`): does not affect this channel
 */
export function resolveMatrixCellState(
  card: Pick<
    TaskCardRecord,
    "status" | "affectedChannels" | "releasedChannels" | "exemptedChannels"
  >,
  channel: Pick<MatrixChannelSpec, "id" | "isPreview" | "isVirtualMilestone"> & {
    aliases?: readonly string[] | null;
  },
  formalChannels: readonly { id: string; aliases?: readonly string[] | null }[],
): MatrixCellState {
  const chCanon =
    canonicalizeChannelId(channel.id, formalChannels) || normalizeChannelId(channel.id);

  const canonList = (list: readonly string[] | null | undefined): Set<string> => {
    const out = new Set<string>();
    if (!Array.isArray(list)) return out;
    for (const raw of list) {
      const c = canonicalizeChannelId(raw, formalChannels) || normalizeChannelId(raw);
      if (c) out.add(c);
    }
    return out;
  };

  const releasedSet = canonList(card.releasedChannels);
  if (chCanon && releasedSet.has(chCanon)) return "included";

  const exemptedSet = canonList(card.exemptedChannels);
  if (chCanon && exemptedSet.has(chCanon)) return "exempt";

  if (channel.isVirtualMilestone || formalChannels.length === 0) {
    return card.status === "merged_unreleased" || card.status === "releasing"
      ? "pending"
      : "na";
  }

  if (channel.isPreview) {
    return card.status === "merged_unreleased" || card.status === "releasing"
      ? "pending"
      : "na";
  }

  const coverage = computeCardChannelCoverage(card, formalChannels);
  if (chCanon && coverage.remaining.includes(chCanon)) {
    return "pending";
  }
  return "na";
}

export function defaultSelectedMatrixChannelIds(
  channels: readonly MatrixChannelSpec[],
): string[] {
  return channels
    .filter(
      (ch) =>
        ch.selectable &&
        !ch.isPreview &&
        (ch.watermark === "behind" ||
          ch.watermark === "failed" ||
          (ch.watermark === "never" && (ch.pendingCardCount > 0 || ch.untrackedCount > 0))),
    )
    .map((ch) => ch.id);
}

export function resolveMatrixWatermarkBadge(
  ch: Pick<MatrixChannelSpec, "watermark" | "pendingCardCount" | "untrackedCount">,
  locale: Locale,
): { label: string; tone: StatusBadgeTone } {
  switch (ch.watermark) {
    case "synced":
      return { label: t(locale, "releaseMatrix.watermarkSynced"), tone: "success" };
    case "packaging":
      return { label: t(locale, "releaseMatrix.watermarkPackaging"), tone: "accent" };
    case "failed":
      return { label: t(locale, "releaseMatrix.watermarkFailed"), tone: "danger" };
    case "never":
      return { label: t(locale, "releaseMatrix.watermarkNever"), tone: "neutral" };
    case "behind":
    default: {
      const count = Math.max(1, ch.pendingCardCount || ch.untrackedCount);
      return {
        label: t(locale, "releaseMatrix.watermarkBehind", { count }),
        tone: "warn",
      };
    }
  }
}

export function formatMatrixChannelModeLabel(mode: ReleaseProfileMode, locale: Locale): string {
  if (mode === "agent") return t(locale, "releaseMatrix.modeAgent");
  if (mode === "record") return t(locale, "releaseMatrix.modeRecord");
  if (mode === "milestone") return t(locale, "releaseMatrix.modeMilestone");
  return t(locale, "releaseMatrix.modeScript");
}

/**
 * Builds the complete horizontal Release Matrix model for a single project from real
 * `Project` (`releaseProfiles` + `releaseSync`), `TaskCardRecord[]`, `ReleaseRecord[]`,
 * and live `release.preview` snapshots.
 */
export function buildProjectReleaseMatrix(input: {
  project: Project | null;
  cards: readonly TaskCardRecord[];
  releases: readonly ReleaseRecord[];
  projectPreview?: ReleasePreviewRecord | null;
  previewByChannel?: Readonly<Record<string, ReleasePreviewRecord>>;
  locale: Locale;
}): ProjectReleaseMatrixModel {
  const { project, locale } = input;
  const projectId = project?.id ?? "";
  const branch =
    project?.integrationBranch?.trim() || project?.defaultBranch?.trim() || "main";

  const effectiveProfiles = project ? resolveEffectiveUiReleaseProfiles(project) : [];
  const syncChannels = project?.releaseSync?.channels ?? [];
  const syncByNormId = new Map<string, ChannelWatermarkStatusDTO>();
  for (const ch of syncChannels) {
    syncByNormId.set(normalizeChannelId(ch.id), ch);
  }

  // Merge declared/configured profiles + any extra live watermark channels
  type RawChannelDef = {
    id: string;
    name: string;
    aliases?: readonly string[];
    description?: string | null;
    mode: ReleaseProfileMode;
    kind: ReleaseProfileKind | null;
    isPreview: boolean;
    isFormal: boolean;
    isVirtualMilestone: boolean;
    profile: ReleaseProfileDTO | null;
    sync: ChannelWatermarkStatusDTO | null;
  };

  const rawChannels: RawChannelDef[] = [];
  const seenIds = new Set<string>();

  for (const rawProf of effectiveProfiles) {
    const prof = rawProf as ReleaseProfileDTO;
    const norm = normalizeChannelId(prof.id);
    if (!norm || seenIds.has(norm)) continue;
    seenIds.add(norm);
    let matchedSync = syncByNormId.get(norm) ?? null;
    const profAliases = Array.isArray(prof.aliases) ? prof.aliases : undefined;
    if (!matchedSync && profAliases) {
      for (const alias of profAliases) {
        const hit = syncByNormId.get(normalizeChannelId(alias));
        if (hit) {
          matchedSync = hit;
          break;
        }
      }
    }
    const isPrev = isPreviewReleaseProfile(prof);
    const isFormal = isFormalSettlingChannel(prof);
    rawChannels.push({
      id: prof.id,
      name: prof.name,
      aliases: profAliases,
      description: prof.description ?? matchedSync?.description ?? null,
      mode: prof.mode,
      kind: prof.kind ?? matchedSync?.kind ?? null,
      isPreview: isPrev,
      isFormal,
      isVirtualMilestone: false,
      profile: prof,
      sync: matchedSync,
    });
  }

  for (const syncCh of syncChannels) {
    const norm = normalizeChannelId(syncCh.id);
    if (!norm || seenIds.has(norm)) continue;
    const alreadyMatchedByAlias = rawChannels.some((r) =>
      channelMatchesIdentifier(r, syncCh.id),
    );
    if (alreadyMatchedByAlias) continue;
    seenIds.add(norm);
    const isPrev = syncCh.kind === "preview";
    const isFormal = isFormalSettlingChannel({ kind: syncCh.kind });
    rawChannels.push({
      id: syncCh.id,
      name: syncCh.name || syncCh.id,
      description: syncCh.description ?? null,
      mode: syncCh.mode,
      kind: syncCh.kind ?? null,
      isPreview: isPrev,
      isFormal,
      isVirtualMilestone: false,
      profile: null,
      sync: syncCh,
    });
  }

  if (rawChannels.length === 0 && project) {
    rawChannels.push({
      id: "default",
      name: t(locale, "releaseMatrix.milestoneChannel"),
      description: resolveChannelHumanDescription(
        { id: "milestone", mode: "milestone" },
        locale,
      ),
      mode: "milestone",
      kind: "release",
      isPreview: false,
      isFormal: true,
      isVirtualMilestone: true,
      profile: null,
      sync: null,
    });
  }

  const formalChannels = rawChannels
    .filter((ch) => ch.isFormal && !ch.isVirtualMilestone)
    .map((ch) => ({ id: ch.id, aliases: ch.aliases }));

  const projectReleases = input.releases
    .filter((r) => !projectId || r.projectId === projectId)
    .slice()
    .sort((a, b) => b.createdAt - a.createdAt || b.seq - a.seq);

  const projectPendingCards = input.cards
    .filter(
      (c) =>
        (!projectId || c.projectId === projectId) &&
        (c.status === "merged_unreleased" || c.status === "releasing") &&
        c.kind !== "non_code" &&
        !isCreativeDeliveryCard(c),
    )
    .slice()
    .sort((a, b) => b.seq - a.seq || (b.mergedAt ?? b.updatedAt) - (a.mergedAt ?? a.updatedAt));

  // Build matrix card rows first so channel pending counts derive directly from the matrix
  const cardRows: MatrixCardRow[] = projectPendingCards.map((card) => {
    const commits = resolveCardCommitEntries(card);
    const shortCommit =
      shortCommitSha(card.mergedCommit) ??
      commits[0]?.shortSha ??
      shortCommitSha(card.headCommit) ??
      "—";
    const files = Array.isArray(card.changedFiles) ? card.changedFiles.filter(Boolean) : [];
    const changedFilesSummary =
      files.length > 0
        ? files.slice(0, 3).join(", ") + (files.length > 3 ? ` (+${files.length - 3})` : "")
        : "";
    const cells: Record<string, MatrixCellState> = {};
    for (const ch of rawChannels) {
      cells[ch.id] = resolveMatrixCellState(card, ch, formalChannels);
    }
    return {
      card,
      code: card.code,
      shortCommit,
      title: card.title,
      changedFilesSummary,
      cells,
    };
  });

  // Collect & deduplicate untracked commits from live release.preview snapshots
  const trackedShaPrefixes = new Set<string>();
  for (const row of cardRows) {
    for (const c of resolveCardCommitEntries(row.card)) {
      trackedShaPrefixes.add(c.sha.slice(0, 12).toLowerCase());
    }
  }

  const untrackedMap = new Map<
    string,
    { sha: string; shortSha: string; subject: string; affectedChannelIds: Set<string> }
  >();
  const registerUntracked = (
    commits: readonly ReleaseUntrackedCommit[] | undefined,
    channelIds: readonly string[],
  ) => {
    if (!Array.isArray(commits)) return;
    for (const item of commits) {
      if (!isReleaseRelevantCommit(item)) continue;
      const sha = (item.sha ?? "").trim();
      if (!sha) continue;
      const key = sha.slice(0, 12).toLowerCase();
      if (trackedShaPrefixes.has(key)) continue;
      let existing = untrackedMap.get(key);
      if (!existing) {
        existing = {
          sha,
          shortSha: sha.slice(0, 7),
          subject: (item.subject ?? "").trim() || sha.slice(0, 7),
          affectedChannelIds: new Set<string>(),
        };
        untrackedMap.set(key, existing);
      }
      for (const cid of channelIds) existing.affectedChannelIds.add(cid);
    }
  };

  const previewMap = input.previewByChannel ?? {};
  let hasPerChannelUntracked = false;
  for (const ch of rawChannels) {
    const chPrev = previewMap[ch.id];
    if (chPrev && Array.isArray(chPrev.untrackedCommits) && chPrev.untrackedCommits.length > 0) {
      hasPerChannelUntracked = true;
      registerUntracked(chPrev.untrackedCommits, [ch.id]);
    }
  }
  if (!hasPerChannelUntracked && input.projectPreview?.untrackedCommits?.length) {
    const fallbackTargets = rawChannels
      .filter((ch) => !ch.isPreview && (ch.sync?.untrackedAffectingCommits ?? 0) > 0)
      .map((ch) => ch.id);
    registerUntracked(
      input.projectPreview.untrackedCommits,
      fallbackTargets.length > 0 ? fallbackTargets : rawChannels.map((ch) => ch.id),
    );
  }

  const untrackedRows: MatrixUntrackedRow[] = Array.from(untrackedMap.values()).map((u) => {
    const cells: Record<string, MatrixCellState> = {};
    for (const ch of rawChannels) {
      cells[ch.id] = u.affectedChannelIds.has(ch.id) ? "pending" : "na";
    }
    return {
      sha: u.sha,
      shortSha: u.shortSha,
      subject: u.subject,
      cells,
    };
  });

  const singleChannel = rawChannels.length === 1;
  const headCommitRaw =
    project?.releaseSync?.headCommit ??
    input.projectPreview?.headCommit ??
    projectPendingCards[0]?.mergedCommit ??
    projectReleases[0]?.targetCommit ??
    null;

  const channels: MatrixChannelSpec[] = rawChannels.map((ch) => {
    const chPreview = previewMap[ch.id] ?? (singleChannel ? input.projectPreview ?? null : null);
    const matchingReleases = projectReleases.filter((r) =>
      releaseMatchesChannel(r, ch, singleChannel),
    );
    const packagingRel = matchingReleases.find((r) => r.status === "packaging") ?? null;
    const latestRel = matchingReleases[0] ?? null;
    const latestReleasedRel = matchingReleases.find((r) => r.status === "released") ?? null;

    let matrixPendingCount = 0;
    for (const row of cardRows) {
      if (row.cells[ch.id] === "pending") matrixPendingCount += 1;
    }
    let matrixUntrackedCount = 0;
    for (const uRow of untrackedRows) {
      if (uRow.cells[ch.id] === "pending") matrixUntrackedCount += 1;
    }

    const pendingCardCount = Math.max(matrixPendingCount, ch.sync?.behindCards ?? 0);
    const untrackedCount = Math.max(
      matrixUntrackedCount,
      ch.sync?.untrackedAffectingCommits ?? 0,
    );

    const currentCommit =
      shortCommitSha(ch.sync?.lastReleaseCommit) ??
      shortCommitSha(ch.profile?.lastReleaseCommit) ??
      shortCommitSha(latestReleasedRel?.targetCommit);

    const isPackaging = Boolean(packagingRel) || ch.sync?.state === "packaging";
    const isFailed =
      !isPackaging &&
      Boolean(latestRel && latestRel.status === "failed") &&
      (!latestReleasedRel ||
        latestRel!.createdAt >= (latestReleasedRel.releasedAt ?? latestReleasedRel.createdAt));

    let watermark: MatrixWatermarkState;
    if (isPackaging) {
      watermark = "packaging";
      const explicitCardIds = Array.isArray(packagingRel?.cardIds)
        ? packagingRel!.cardIds.filter(Boolean)
        : [];
      const explicitUntrackedShas = Array.isArray(packagingRel?.untrackedCommits)
        ? packagingRel!.untrackedCommits
            .map((u) => (u.sha ?? "").slice(0, 12).toLowerCase())
            .filter(Boolean)
        : [];
      const hasExplicitScope =
        explicitCardIds.length > 0 || explicitUntrackedShas.length > 0;
      const cardIdSet = new Set(explicitCardIds);
      const untrackedShaSet = new Set(explicitUntrackedShas);
      for (const row of cardRows) {
        if (
          row.cells[ch.id] === "pending" &&
          (!hasExplicitScope || cardIdSet.has(row.card.id))
        ) {
          row.cells[ch.id] = "packaging";
        }
      }
      for (const uRow of untrackedRows) {
        if (
          uRow.cells[ch.id] === "pending" &&
          (!hasExplicitScope ||
            untrackedShaSet.has(uRow.sha.slice(0, 12).toLowerCase()))
        ) {
          uRow.cells[ch.id] = "packaging";
        }
      }
    } else if (isFailed) {
      watermark = "failed";
    } else if (
      ch.sync?.state === "behind" ||
      (!ch.isPreview && (pendingCardCount > 0 || untrackedCount > 0))
    ) {
      watermark = "behind";
    } else if (
      ch.sync?.state === "never_released" ||
      (!currentCommit && !latestReleasedRel)
    ) {
      watermark = "never";
    } else {
      watermark = "synced";
    }

    const currentVersionRaw =
      chPreview?.currentVersion ??
      ch.sync?.currentVersion ??
      ch.sync?.version ??
      ch.profile?.version ??
      latestReleasedRel?.version ??
      null;
    const currentVersion = formatVersionLabel(currentVersionRaw) || null;

    const explicitNextRaw = chPreview?.nextVersion ?? ch.sync?.nextVersion ?? null;
    const explicitNext = formatVersionLabel(explicitNextRaw) || null;
    const bumpPolicy = ch.sync?.versionPolicy?.bump ?? ch.profile?.versionPolicy?.bump ?? null;

    let nextVersion: string | null = null;
    if (explicitNext && (!currentVersion || explicitNext !== currentVersion)) {
      nextVersion = explicitNext;
    } else if (
      (watermark === "behind" || watermark === "failed" || watermark === "packaging") &&
      bumpPolicy !== "none" &&
      currentVersion
    ) {
      nextVersion = inferNextSemverVersion(currentVersion);
    }

    const hasPending =
      !ch.isPreview &&
      (watermark === "behind" ||
        watermark === "failed" ||
        (watermark === "never" && (pendingCardCount > 0 || untrackedCount > 0)));
    const isSynced = watermark === "synced";
    const actionDisabled =
      ch.mode === "record" ||
      isChannelReleaseActionDisabled({
        isPreview: ch.isPreview,
        hasPending: hasPending || watermark === "never",
        isSynced,
        isBuilt: false,
        isPackaging,
      });

    return {
      id: ch.id,
      name: ch.name,
      shortLabel: formatCompactChannelShortLabel(
        { id: ch.id, name: ch.name },
        locale,
      ),
      description: resolveChannelHumanDescription(
        {
          id: ch.id,
          description: ch.description,
          kind: ch.kind,
          mode: ch.mode,
        },
        locale,
      ),
      mode: ch.mode,
      kind: ch.kind,
      isPreview: ch.isPreview,
      isFormal: ch.isFormal,
      isVirtualMilestone: ch.isVirtualMilestone,
      currentVersion,
      nextVersion,
      currentCommit,
      packageCmd: ch.profile?.packageCmd ?? null,
      releasePrompt: ch.profile?.releasePrompt ?? null,
      artifactPaths: ch.profile?.artifactPaths ?? [],
      watermark,
      pendingCardCount,
      untrackedCount,
      selectable: !actionDisabled,
      activeReleaseId: packagingRel?.id ?? null,
      activeReleaseAgentId: packagingRel?.releaseAgentId ?? null,
      failedError: isFailed ? latestRel?.errorMessage ?? null : null,
    };
  });

  return {
    branch,
    headShortSha: shortCommitSha(headCommitRaw),
    hasManifest: Boolean(project?.releaseSync?.hasManifest),
    channels,
    cardRows,
    untrackedRows,
    formalChannels,
  };
}

/* ============================================================================
 * Main Component: RightPane Exclusive Horizontal Version & Release Matrix
 * ============================================================================ */

export interface ReleaseMatrixPaneProps {
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  projectId: () => string;
  initialChannel?: () => string | null;
}

export function ReleaseMatrixPane(props: ReleaseMatrixPaneProps) {
  const { store } = props;
  const chrome = () => resolveCardChrome(props.palette());

  const projectPreview = signal<ReleasePreviewRecord | null>(null);
  const previewByChannel = signal<Record<string, ReleasePreviewRecord>>({});
  const selectedChannelIds = signal<string[]>([]);
  const selectionInitializedForProject = signal<string | null>(null);
  const focusedChannelId = signal<string | null>(
    untracked(() => props.initialChannel?.() ?? null),
  );
  const onlyShowFocusedPending = signal<boolean>(false);
  const expandedCardCode = signal<string | null>(null);
  const confirmSheetOpen = signal<boolean>(false);
  const submittingRelease = signal<boolean>(false);
  const skippingChannelIds = signal<Record<string, boolean>>({});
  const exemptingCardIds = signal<Record<string, boolean>>({});
  const feedback = signal<{ ok: boolean; text: string } | null>(null);
  const sniffEnabling = signal<boolean>(false);
  const sniffDismissed = signal<boolean>(false);

  // Inline external release record state (replaces legacy outer record popover)
  const recordFormOpen = signal<boolean>(false);
  const recordChannelId = signal<string>("");
  const recordVersionInput = signal<string>("");
  const recordArtifactInput = signal<string>("");
  const recording = signal<boolean>(false);

  let previewSeq = 0;
  cleanup(() => {
    previewSeq += 1;
  });

  const project = computed<Project | null>(() => {
    const pid = props.projectId();
    return (
      store.activeProjects().find((p) => p.id === pid) ??
      store.archivedProjects().find((p) => p.id === pid) ??
      null
    );
  });

  const matrix = computed<ProjectReleaseMatrixModel>(() =>
    buildProjectReleaseMatrix({
      project: project(),
      cards: store.taskCards(),
      releases: store.releases(),
      projectPreview: projectPreview(),
      previewByChannel: previewByChannel(),
      locale: store.locale(),
    }),
  );

  // Reset local interactive state when switching to a different project
  let lastPid = untracked(props.projectId);
  effect(() => {
    const pid = props.projectId();
    const initCh = props.initialChannel ? props.initialChannel() : null;
    untracked(() => {
      if (pid !== lastPid) {
        lastPid = pid;
        projectPreview.set(null);
        previewByChannel.set({});
        selectionInitializedForProject.set(null);
        selectedChannelIds.set([]);
        focusedChannelId.set(initCh ?? null);
        onlyShowFocusedPending.set(false);
        expandedCardCode.set(null);
        confirmSheetOpen.set(false);
        feedback.set(null);
        recordFormOpen.set(false);
        sniffDismissed.set(false);
      } else if (initCh) {
        focusedChannelId.set(initCh);
      }
    });
  });

  // Auto-initialize default selected channels once per project & prune non-selectable channels
  effect(() => {
    const pid = props.projectId();
    const chs = matrix().channels;
    untracked(() => {
      if (!pid || chs.length === 0) return;
      const selectableSet = new Set(chs.filter((c) => c.selectable).map((c) => c.id));
      if (selectionInitializedForProject() !== pid) {
        selectionInitializedForProject.set(pid);
        selectedChannelIds.set(defaultSelectedMatrixChannelIds(chs));
      } else {
        const cur = selectedChannelIds();
        const pruned = cur.filter((id) => selectableSet.has(id));
        if (pruned.length !== cur.length) {
          selectedChannelIds.set(pruned);
        }
      }
    });
  });

  // Fetch live `release.preview` snapshots (project-level + per-channel) cleanly
  effect(() => {
    const pid = props.projectId();
    const proj = project();
    // Subscribe to releases & cards count so preview refreshes after release/skip
    const _relLen = store.releases().length;
    const _cardLen = store.taskCards().length;
    void _relLen;
    void _cardLen;

    const seq = ++previewSeq;
    if (!pid || !proj) {
      untracked(() => {
        projectPreview.set(null);
        previewByChannel.set({});
      });
      return;
    }

    const profiles = resolveEffectiveUiReleaseProfiles(proj);
    const formalIds = Array.from(
      new Set([
        ...profiles.filter((p) => isFormalSettlingChannel(p)).map((p) => p.id),
        ...(proj.releaseSync?.channels ?? [])
          .filter((c) => isFormalSettlingChannel({ kind: c.kind }))
          .map((c) => c.id),
      ]),
    );

    void store
      .previewProjectRelease(pid)
      .then((res) => {
        if (seq !== previewSeq) return;
        projectPreview.set(res);
      })
      .catch(() => {
        if (seq !== previewSeq) return;
        projectPreview.set(null);
      });

    if (formalIds.length >= 2) {
      void Promise.allSettled(
        formalIds.map(async (chId) => {
          const res = await store.previewProjectRelease(pid, undefined, chId);
          return [chId, res] as const;
        }),
      ).then((results) => {
        if (seq !== previewSeq) return;
        const nextMap: Record<string, ReleasePreviewRecord> = {};
        for (const r of results) {
          if (r.status === "fulfilled" && r.value[1]) {
            nextMap[r.value[0]] = r.value[1];
          }
        }
        previewByChannel.set(nextMap);
      });
    }
  });

  const selectedChannels = computed<MatrixChannelSpec[]>(() => {
    const chosenSet = new Set(selectedChannelIds());
    return matrix().channels.filter((ch) => chosenSet.has(ch.id) && ch.selectable);
  });

  const visibleCardRows = computed<MatrixCardRow[]>(() => {
    const rows = matrix().cardRows;
    const f = focusedChannelId();
    if (f && onlyShowFocusedPending()) {
      return rows.filter((r) => isMatrixCellActionable(r.cells[f]));
    }
    return rows;
  });

  const visibleUntrackedRows = computed<MatrixUntrackedRow[]>(() => {
    const rows = matrix().untrackedRows;
    const f = focusedChannelId();
    if (f && onlyShowFocusedPending()) {
      return rows.filter((r) => isMatrixCellActionable(r.cells[f]));
    }
    return rows;
  });

  const totalMatrixItems = computed(
    () => matrix().cardRows.length + matrix().untrackedRows.length,
  );
  const visibleMatrixItems = computed(
    () => visibleCardRows().length + visibleUntrackedRows().length,
  );

  const colW = computed(() => resolveMatrixColumnWidth(matrix().channels.length));

  const selectedSummaryText = computed<string>(() => {
    const loc = store.locale();
    const chosen = selectedChannels();
    if (chosen.length === 0) return t(loc, "releaseMatrix.selectedNone");
    const repack = t(loc, "releaseMatrix.repackLabel");
    const parts = chosen.map(
      (c) => `${c.shortLabel} ${c.nextVersion ?? c.currentVersion ?? repack}`,
    );
    return t(loc, "releaseMatrix.selectedSummary", {
      count: chosen.length,
      channels: parts.join(" · "),
    });
  });

  const toggleChannelChecked = (ch: MatrixChannelSpec) => {
    if (!ch.selectable) return;
    selectedChannelIds.update((cur) => {
      if (cur.includes(ch.id)) return cur.filter((id) => id !== ch.id);
      return [...cur, ch.id];
    });
  };

  const selectAllPending = () => {
    selectedChannelIds.set(defaultSelectedMatrixChannelIds(matrix().channels));
  };

  const clearSelection = () => {
    selectedChannelIds.set([]);
    confirmSheetOpen.set(false);
  };

  const toggleFocusChannel = (channelId: string) => {
    if (focusedChannelId() === channelId) {
      focusedChannelId.set(null);
      onlyShowFocusedPending.set(false);
    } else {
      focusedChannelId.set(channelId);
    }
  };

  // Hot-Reuse Slot Snapshot Rule (docs/LESSONS.md §11): always pass sealed commitSha
  const diffReturnTarget = () => ({
    kind: "release_matrix" as const,
    projectId: props.projectId(),
    initialChannel: focusedChannelId() ?? null,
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

  const renderCommitRow = (entry: ResolvedCommitEntry, rowTestID: string) => (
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

  const openReleaseAgentChat = (agentId: string | null) => {
    const pid = props.projectId();
    if (agentId) {
      store.selectSubAgent(pid, agentId);
      store.centerTab.set("chat");
    } else if (pid) {
      store.selectProjectWorkspace(pid);
    }
  };

  const handleConfirmRelease = async () => {
    const pid = props.projectId();
    const chosen = selectedChannels();
    if (!pid || chosen.length === 0 || submittingRelease()) return;

    submittingRelease.set(true);
    feedback.set(null);
    const loc = store.locale();
    const labels = chosen
      .map((c) => `${c.name}${c.nextVersion ? ` ${c.nextVersion}` : ""}`)
      .join(" · ");

    try {
      const realProfileIds = chosen
        .filter((c) => !c.isVirtualMilestone)
        .map((c) => c.id);
      const res = await store.confirmProjectRelease({
        projectId: pid,
        ...(realProfileIds.length > 1
          ? { profileIds: realProfileIds }
          : realProfileIds.length === 1
            ? { profileId: realProfileIds[0] }
            : {}),
      });
      confirmSheetOpen.set(false);
      selectedChannelIds.set([]);
      if (res.release.status === "failed") {
        feedback.set({
          ok: false,
          text:
            res.release.errorMessage ||
            t(loc, "briefingV2.releaseValidationFailed", { code: res.release.code }),
        });
      } else if (res.release.status === "released") {
        feedback.set({
          ok: true,
          text: t(loc, "releaseMatrix.settledSuccess", {
            code: res.release.code,
            count: res.archivedCardIds.length,
          }),
        });
      } else {
        feedback.set({
          ok: true,
          text: t(loc, "releaseMatrix.triggeredSuccess", {
            count: chosen.length,
            labels,
          }),
        });
      }
    } catch (err) {
      feedback.set({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      submittingRelease.set(false);
    }
  };

  const handleSkipChannel = async (channelId: string) => {
    const pid = props.projectId();
    if (!pid || skippingChannelIds()[channelId]) return;
    skippingChannelIds.update((cur) => ({ ...cur, [channelId]: true }));
    feedback.set(null);
    try {
      await store.skipReleaseChannel({ projectId: pid, channelId });
      selectedChannelIds.update((cur) => cur.filter((id) => id !== channelId));
    } catch (err) {
      feedback.set({
        ok: false,
        text: t(store.locale(), "briefingV2.skipChannelFailed", {
          msg: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      skippingChannelIds.update((cur) => ({ ...cur, [channelId]: false }));
    }
  };

  const handleExemptCard = async (card: TaskCardRecord) => {
    if (exemptingCardIds()[card.id]) return;
    exemptingCardIds.update((cur) => ({ ...cur, [card.id]: true }));
    try {
      await store.archiveExemptTaskCard(card.id);
    } catch (err) {
      feedback.set({
        ok: false,
        text: t(store.locale(), "briefingV2.exemptArchiveFailed", {
          code: card.code,
          msg: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      exemptingCardIds.update((cur) => ({ ...cur, [card.id]: false }));
    }
  };

  const openInlineRecordForm = (preferredCh?: MatrixChannelSpec) => {
    const target =
      preferredCh ??
      matrix().channels.find((c) => c.mode === "record" || c.watermark === "behind") ??
      matrix().channels[0];
    recordChannelId.set(target?.id ?? "default");
    recordVersionInput.set(target?.currentVersion?.replace(/^v/i, "") ?? "");
    recordArtifactInput.set(target?.artifactPaths[0] ?? "");
    recordFormOpen.set(true);
  };

  const handleRecordRelease = async () => {
    const pid = props.projectId();
    const chId = recordChannelId().trim();
    if (!pid || !chId || recording()) return;
    recording.set(true);
    try {
      const artifactRaw = recordArtifactInput().trim();
      const res = await store.recordProjectRelease({
        projectId: pid,
        channelId: chId,
        ...(recordVersionInput().trim() ? { version: recordVersionInput().trim() } : {}),
        ...(artifactRaw ? { artifactPaths: [artifactRaw] } : {}),
      });
      recordFormOpen.set(false);
      feedback.set({
        ok: true,
        text: t(store.locale(), "briefingV2.recordSuccess", {
          code: res.release.code,
          count: res.archivedCardIds.length,
        }),
      });
    } catch (err) {
      feedback.set({
        ok: false,
        text: t(store.locale(), "briefingV2.recordFailed", {
          msg: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      recording.set(false);
    }
  };

  const handleApplySniff = async () => {
    const pid = props.projectId();
    if (!pid || sniffEnabling()) return;
    sniffEnabling.set(true);
    try {
      const res = await store.applySniffedReleaseChannels(pid);
      feedback.set({
        ok: true,
        text: t(store.locale(), "briefingV2.sniffEnabledToast", {
          count: res.channels.length,
        }),
      });
    } catch (err) {
      feedback.set({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      sniffEnabling.set(false);
    }
  };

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

  const isCompactCells = computed(() =>
    shouldUseCompactMatrixCell(matrix().channels.length, colW()),
  );

  const cellTooltip = (label: string) => {
    const p = props.palette();
    return (
      <Tooltip
        placement="top"
        offset={6}
        delay={220}
        style={{
          ...floatingSurfaceStyle(p),
          borderRadius: p.radius.sm,
          paddingHorizontal: 8,
          paddingVertical: 4,
        }}
      >
        <Text
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(11),
            color: p.textPrimary,
          }}
        >
          {label}
        </Text>
      </Tooltip>
    );
  };

  const renderCellContent = (
    state: MatrixCellState,
    isFocusedCol: boolean,
    channelName?: string,
  ) => {
    const p = props.palette();
    const isDark = p.mode === "dark";
    const loc = store.locale();
    const compact = isCompactCells();
    const pres = resolveMatrixCellPresentation(state, compact, loc, channelName);

    if (state === "packaging") {
      return (
        <View
          accessibilityLabel={pres.tooltip}
          tooltip={cellTooltip(pres.tooltip)}
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: compact ? 0 : 5,
            minWidth: compact ? 24 : undefined,
            height: 22,
            paddingHorizontal: compact ? 0 : 8,
            borderRadius: 999,
            backgroundColor: p.accentTint,
            borderWidth: 1,
            borderColor: isFocusedCol
              ? p.accentBar
              : hexToRgba(p.accent, isDark ? 0.36 : 0.26),
          }}
        >
          <PackagingPulseDot palette={props.palette} size={compact ? 10 : 9} />
          <If when={!compact}>
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(10.5),
                fontWeight: "600",
                color: p.accentText,
                numberOfLines: 1,
              }}
            >
              {pres.text}
            </Text>
          </If>
        </View>
      );
    }
    if (state === "pending") {
      return (
        <View
          accessibilityLabel={pres.tooltip}
          tooltip={cellTooltip(pres.tooltip)}
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: compact ? 0 : 5,
            minWidth: compact ? 24 : undefined,
            height: 22,
            paddingHorizontal: compact ? 0 : 8,
            borderRadius: 999,
            backgroundColor: p.amberTint,
            borderWidth: 1,
            borderColor: isFocusedCol
              ? p.amber
              : hexToRgba(p.amber, isDark ? 0.36 : 0.26),
          }}
        >
          <View
            style={{
              width: 6,
              height: 6,
              borderRadius: 999,
              backgroundColor: p.amber,
              flexShrink: 0,
            }}
          />
          <If when={!compact}>
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(10.5),
                fontWeight: "600",
                color: p.amberText,
                numberOfLines: 1,
              }}
            >
              {pres.text}
            </Text>
          </If>
        </View>
      );
    }
    if (state === "included") {
      return (
        <View
          accessibilityLabel={pres.tooltip}
          tooltip={cellTooltip(pres.tooltip)}
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: compact ? 0 : 4,
            minWidth: compact ? 24 : undefined,
            height: 22,
            paddingHorizontal: compact ? 0 : 8,
            borderRadius: 999,
            backgroundColor: p.greenTint,
            borderWidth: 1,
            borderColor: hexToRgba(p.green, isDark ? 0.32 : 0.24),
          }}
        >
          <SolarIcon name="check" size={11} color={p.greenText} />
          <If when={!compact}>
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(10.5),
                fontWeight: "600",
                color: p.greenText,
                numberOfLines: 1,
              }}
            >
              {pres.text}
            </Text>
          </If>
        </View>
      );
    }
    if (state === "exempt") {
      return (
        <View
          accessibilityLabel={pres.tooltip}
          tooltip={cellTooltip(pres.tooltip)}
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: compact ? 0 : 4,
            minWidth: compact ? 24 : undefined,
            height: 22,
            paddingHorizontal: compact ? 0 : 8,
            borderRadius: 999,
            backgroundColor: hexToRgba(p.textPrimary, isDark ? 0.08 : 0.055),
            borderWidth: 1,
            borderColor: p.lineSubtle,
          }}
        >
          <SolarIcon name="minimize" size={10} color={p.textMuted} />
          <If when={!compact}>
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(10.5),
                fontWeight: "500",
                color: p.textMuted,
                numberOfLines: 1,
              }}
            >
              {pres.text}
            </Text>
          </If>
        </View>
      );
    }
    return (
      <View
        accessibilityLabel={pres.tooltip}
        tooltip={cellTooltip(pres.tooltip)}
        style={{
          alignItems: "center",
          justifyContent: "center",
          minWidth: compact ? 24 : undefined,
          height: 22,
        }}
      >
        <View
          style={{
            width: 10,
            height: 1.5,
            borderRadius: 1,
            backgroundColor: p.lineStrong,
            opacity: isDark ? 0.65 : 0.55,
          }}
        />
      </View>
    );
  };

  return (
    <View
      testID="release-matrix-pane"
      style={{ flex: 1, minHeight: 0, flexDirection: "column", backgroundColor: "transparent" }}
    >
      <If
        when={Boolean(project())}
        else={
          <View
            testID="release-matrix-not-found"
            style={{
              margin: 12,
              padding: 14,
              backgroundColor: chrome().cardBg,
              borderWidth: 1,
              borderColor: chrome().borderColor,
              borderRadius: chrome().radius,
            }}
          >
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textMuted }}>
              {t(store.locale(), "releaseMatrix.projectNotFound")}
            </Text>
          </View>
        }
      >
        {/* Compact Project Context Strip: Avatar + Project Name + Branch @ HEAD + Timeline Quick Link */}
        <View
          testID="release-matrix-context-bar"
          style={{
            minHeight: 38,
            paddingHorizontal: 12,
            paddingVertical: 6,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            borderBottomWidth: 1,
            borderColor: props.palette().lineSubtle,
            flexShrink: 0,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
            {renderProjectAvatar()}
            <Text
              testID="release-matrix-project-title"
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(12.5),
                fontWeight: "700",
                color: props.palette().textPrimary,
                numberOfLines: 1,
                flexShrink: 1,
              }}
            >
              {project()?.name ?? props.projectId()}
            </Text>
            <View
              testID="release-matrix-branch-commit"
              style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}
            >
              <SolarIcon name="fork" size={10} color={props.palette().textMuted} />
              <Text
                style={statusBadgeTextStyle(props.palette(), "neutral", {
                  mono: true,
                  compact: true,
                })}
              >
                {matrix().headShortSha
                  ? `${matrix().branch} @ ${matrix().headShortSha}`
                  : matrix().branch}
              </Text>
            </View>
          </View>

          <View
            role="button"
            testID="release-matrix-open-timeline-btn"
            accessibilityLabel={t(store.locale(), "releaseMatrix.openTimelineA11y")}
            onPress={() => store.openReleaseTimelineView(props.projectId())}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={{
              ...HOVER_TRANSITION,
              flexDirection: "row",
              alignItems: "center",
              gap: 2,
              height: 24,
              paddingHorizontal: 7,
              borderRadius: props.palette().radius.sm,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(10.5),
                fontWeight: "600",
                color: props.palette().textSecondary,
                numberOfLines: 1,
              }}
            >
              {t(store.locale(), "releaseMatrix.openTimeline")}
            </Text>
            <SolarIcon name="chevron-right" size={10} color={props.palette().textFaint} />
          </View>
        </View>

        {/* Scrollable Content: Feedback + Section 1 (Channel Watermarks) + Section 2 (Diff Matrix) */}
        <Scroll
          {...glideScroll()}
          testID="release-matrix-scroll"
          style={{ flex: 1, minHeight: 0 }}
          contentStyle={{ padding: 12, gap: 12 }}
        >
          {/* Persistent Feedback Banner (rendered independently outside conditional lists per LESSONS §8) */}
          <If when={feedback() !== null}>
            <View
              testID="release-matrix-feedback"
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingHorizontal: 10,
                paddingVertical: 8,
                borderRadius: props.palette().radius.md,
                backgroundColor: feedback()?.ok
                  ? props.palette().greenTint
                  : props.palette().redTint,
                borderWidth: 1,
                borderColor: feedback()?.ok
                  ? hexToRgba(props.palette().green, 0.35)
                  : hexToRgba(props.palette().redText, 0.45),
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                <SolarIcon
                  name={feedback()?.ok ? "check-circle" : "danger-triangle"}
                  size={14}
                  color={feedback()?.ok ? props.palette().greenText : props.palette().redText}
                />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11.5),
                    lineHeight: lh(16),
                    color: feedback()?.ok ? props.palette().greenText : props.palette().redText,
                    flex: 1,
                  }}
                >
                  {feedback()?.text ?? ""}
                </Text>
              </View>
              <View
                role="button"
                testID="release-matrix-feedback-dismiss"
                onPress={() => feedback.set(null)}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  width: 22,
                  height: 22,
                  borderRadius: props.palette().radius.sm,
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                  flexShrink: 0,
                }}
              >
                <SolarIcon name="close" size={11} color={props.palette().textMuted} />
              </View>
            </View>
          </If>

          {/* Optional Sniff Auto-Connect Bar (when repo lacks .anna/releases.json yet sniffing found channels) */}
          <If
            when={Boolean(
              project()?.releaseSync?.sniffAvailable &&
                !project()?.releaseSync?.hasManifest &&
                !sniffDismissed(),
            )}
          >
            <View
              testID="release-matrix-sniff-bar"
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: props.palette().radius.md,
                backgroundColor: props.palette().bgSurface,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                <SolarIcon name="bolt" size={12} color={props.palette().accentText} />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    color: props.palette().textSecondary,
                    numberOfLines: 1,
                    flexShrink: 1,
                  }}
                >
                  {t(store.locale(), "releaseMatrix.sniffHint")}
                </Text>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                <AnnaButton
                  palette={props.palette}
                  variant="subtle"
                  size="xs"
                  testID="release-matrix-sniff-connect-btn"
                  disabled={sniffEnabling}
                  label={() =>
                    sniffEnabling()
                      ? t(store.locale(), "briefingV2.sniffInlineConnecting")
                      : t(store.locale(), "briefingV2.sniffInlineConnect")
                  }
                  onPress={() => void handleApplySniff()}
                />
                <View
                  role="button"
                  testID="release-matrix-sniff-dismiss-btn"
                  onPress={() => sniffDismissed.set(true)}
                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    width: 22,
                    height: 22,
                    borderRadius: props.palette().radius.sm,
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                  }}
                >
                  <SolarIcon name="close" size={11} color={props.palette().textMuted} />
                </View>
              </View>
            </View>
          </If>

          {/* ── SECTION 1: 通道水位一览 ── */}
          <View testID="release-matrix-section-watermarks" style={{ gap: 6 }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingHorizontal: 2,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(12),
                    fontWeight: "700",
                    color: props.palette().textPrimary,
                  }}
                >
                  {t(store.locale(), "releaseMatrix.watermarksTitle")}
                </Text>
                <If when={matrix().hasManifest}>
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(10.5),
                      color: props.palette().textFaint,
                    }}
                  >
                    .anna/releases.json
                  </Text>
                </If>
              </View>
              <View
                role="button"
                testID="release-matrix-record-toggle-btn"
                onPress={() =>
                  recordFormOpen() ? recordFormOpen.set(false) : openInlineRecordForm()
                }
                hoverStyle={{ opacity: 0.78 }}
                style={{ flexDirection: "row", alignItems: "center", gap: 3, cursor: "pointer" }}
              >
                <SolarIcon name="archive" size={11} color={props.palette().textMuted} />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(10.5),
                    fontWeight: "500",
                    color: props.palette().textMuted,
                  }}
                >
                  {t(store.locale(), "releaseMatrix.recordTrigger")}
                </Text>
              </View>
            </View>

            {/* Optional Inline External Release Record Form */}
            <If when={recordFormOpen()}>
              <View
                testID="release-matrix-record-form"
                style={{
                  backgroundColor: chrome().cardBg,
                  borderWidth: 1,
                  borderColor: props.palette().accent,
                  borderRadius: chrome().radius,
                  padding: 10,
                  gap: 8,
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11.5),
                    fontWeight: "700",
                    color: props.palette().textPrimary,
                  }}
                >
                  {t(store.locale(), "briefingV2.recordTitle")}
                </Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                  <Each of={matrix().channels} key={(ch) => `rec-ch:${ch.id}`}>
                    {(chAcc) => (
                      <View
                        role="button"
                        testID={`release-matrix-record-ch-pill-${chAcc().id}`}
                        onPress={() => {
                          recordChannelId.set(chAcc().id);
                          if (chAcc().currentVersion) {
                            recordVersionInput.set(chAcc().currentVersion!.replace(/^v/i, ""));
                          }
                        }}
                        style={{
                          paddingHorizontal: 7,
                          paddingVertical: 3,
                          borderRadius: props.palette().radius.sm,
                          backgroundColor:
                            recordChannelId().toLowerCase() === chAcc().id.toLowerCase()
                              ? props.palette().accentTint
                              : chrome().chipBg,
                          cursor: "pointer",
                        }}
                      >
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(10.5),
                            color:
                              recordChannelId().toLowerCase() === chAcc().id.toLowerCase()
                                ? props.palette().accentText
                                : props.palette().textSecondary,
                          }}
                        >
                          {chAcc().name}
                        </Text>
                      </View>
                    )}
                  </Each>
                </View>
                <View style={{ flexDirection: "row", gap: 6 }}>
                  <View
                    style={{
                      flex: 1,
                      backgroundColor: chrome().surfaceBg,
                      borderWidth: 1,
                      borderColor: props.palette().lineSubtle,
                      borderRadius: props.palette().radius.sm,
                      paddingHorizontal: 7,
                      paddingVertical: 4,
                    }}
                  >
                    <Input
                      testID="release-matrix-record-channel-input"
                      value={recordChannelId()}
                      onChange={(e) => recordChannelId.set(e.value)}
                      placeholder={t(store.locale(), "briefingV2.recordChannelLabel")}
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(11),
                        color: props.palette().textPrimary,
                        placeholderColor: props.palette().textFaint,
                        minHeight: 16,
                        borderWidth: 0,
                      }}
                    />
                  </View>
                  <View
                    style={{
                      flex: 1,
                      backgroundColor: chrome().surfaceBg,
                      borderWidth: 1,
                      borderColor: props.palette().lineSubtle,
                      borderRadius: props.palette().radius.sm,
                      paddingHorizontal: 7,
                      paddingVertical: 4,
                    }}
                  >
                    <Input
                      testID="release-matrix-record-version-input"
                      value={recordVersionInput()}
                      onChange={(e) => recordVersionInput.set(e.value)}
                      placeholder={t(store.locale(), "briefingV2.recordVersionPlaceholder")}
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(11),
                        color: props.palette().textPrimary,
                        placeholderColor: props.palette().textFaint,
                        minHeight: 16,
                        borderWidth: 0,
                      }}
                    />
                  </View>
                </View>
                <View
                  style={{
                    backgroundColor: chrome().surfaceBg,
                    borderWidth: 1,
                    borderColor: props.palette().lineSubtle,
                    borderRadius: props.palette().radius.sm,
                    paddingHorizontal: 7,
                    paddingVertical: 4,
                  }}
                >
                  <Input
                    testID="release-matrix-record-artifact-input"
                    value={recordArtifactInput()}
                    onChange={(e) => recordArtifactInput.set(e.value)}
                    placeholder={t(store.locale(), "briefingV2.recordArtifactPlaceholder")}
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11),
                      color: props.palette().textPrimary,
                      placeholderColor: props.palette().textFaint,
                      minHeight: 16,
                      borderWidth: 0,
                    }}
                  />
                </View>
                <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 6 }}>
                  <AnnaButton
                    palette={props.palette}
                    variant="secondary"
                    size="xs"
                    testID="release-matrix-record-cancel-btn"
                    label={() => t(store.locale(), "briefingV2.clearSelection")}
                    onPress={() => recordFormOpen.set(false)}
                  />
                  <AnnaButton
                    palette={props.palette}
                    variant="primary"
                    size="xs"
                    testID="release-matrix-record-submit-btn"
                    disabled={recording}
                    label={() =>
                      recording()
                        ? t(store.locale(), "briefingV2.recordRecording")
                        : t(store.locale(), "briefingV2.recordSubmit")
                    }
                    onPress={() => void handleRecordRelease()}
                  />
                </View>
              </View>
            </If>

            {/* Channel Watermarks Table Card */}
            <View
              style={{
                backgroundColor: chrome().cardBg,
                borderWidth: 1,
                borderColor: chrome().borderColor,
                borderRadius: chrome().radius,
                boxShadow: chrome().cardShadow,
              }}
            >
              {/* Column Header Strip */}
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  gap: 8,
                  backgroundColor: props.palette().bgHeader,
                  borderTopLeftRadius: Math.max(0, chrome().radius - 1),
                  borderTopRightRadius: Math.max(0, chrome().radius - 1),
                  borderBottomWidth: 1,
                  borderColor: props.palette().lineSubtle,
                }}
              >
                <View style={{ width: 16 }} />
                <Text
                  style={{
                    width: 128,
                    fontFamily: FONT_SANS,
                    fontSize: fs(10.5),
                    fontWeight: "600",
                    color: props.palette().textMuted,
                  }}
                >
                  {t(store.locale(), "releaseMatrix.colChannelMode")}
                </Text>
                <Text
                  style={{
                    flex: 1,
                    fontFamily: FONT_SANS,
                    fontSize: fs(10.5),
                    fontWeight: "600",
                    color: props.palette().textMuted,
                  }}
                >
                  {t(store.locale(), "releaseMatrix.colVersionCommit")}
                </Text>
                <Text
                  style={{
                    width: 90,
                    textAlign: "right",
                    fontFamily: FONT_SANS,
                    fontSize: fs(10.5),
                    fontWeight: "600",
                    color: props.palette().textMuted,
                  }}
                >
                  {t(store.locale(), "releaseMatrix.colWatermark")}
                </Text>
              </View>

              <Each of={matrix().channels} key={(ch) => `${props.projectId()}:${ch.id}`}>
                {(chAcc, idxAcc) => {
                  const isPackaging = () => chAcc().watermark === "packaging";
                  const isChecked = () =>
                    chAcc().selectable && selectedChannelIds().includes(chAcc().id);
                  const badge = () => resolveMatrixWatermarkBadge(chAcc(), store.locale());
                  const isFocused = () => focusedChannelId() === chAcc().id;
                  const isSkipping = () => Boolean(skippingChannelIds()[chAcc().id]);

                  return (
                    <View
                      style={{
                        borderTopWidth: idxAcc() === 0 ? 0 : 1,
                        borderColor: props.palette().lineSubtle,
                      }}
                    >
                      <View
                        role="checkbox"
                        testID={`release-matrix-channel-row-${chAcc().id}`}
                        accessibilityState={{
                          checked: isChecked(),
                          disabled: !chAcc().selectable,
                        }}
                        onPress={() => toggleChannelChecked(chAcc())}
                        hoverStyle={
                          chAcc().selectable
                            ? { backgroundColor: props.palette().bgHover }
                            : undefined
                        }
                        style={{
                          ...HOVER_TRANSITION,
                          flexDirection: "row",
                          alignItems: "center",
                          paddingHorizontal: 10,
                          paddingVertical: 8,
                          gap: 8,
                          backgroundColor: isFocused()
                            ? hexToRgba(
                                props.palette().accent,
                                props.palette().mode === "dark" ? 0.1 : 0.06,
                              )
                            : isChecked()
                              ? hexToRgba(
                                  props.palette().accent,
                                  props.palette().mode === "dark" ? 0.05 : 0.03,
                                )
                              : "transparent",
                          cursor: chAcc().selectable ? "pointer" : "default",
                          opacity: chAcc().selectable || isPackaging() ? 1 : 0.72,
                        }}
                      >
                        {/* Checkbox */}
                        <View
                          style={{
                            width: 16,
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                          }}
                        >
                          <If
                            when={isPackaging()}
                            else={
                              <SolarIcon
                                name={isChecked() ? "check-square" : "square-outline"}
                                size={15}
                                color={
                                  !chAcc().selectable
                                    ? props.palette().lineDefault
                                    : isChecked()
                                      ? props.palette().accent
                                      : props.palette().textMuted
                                }
                              />
                            }
                          >
                            <AnnaSpinner size={12} color={props.palette().accentText} />
                          </If>
                        </View>

                        {/* Channel Name & Execution Mode Pill */}
                        <View style={{ width: 128, gap: 2, flexShrink: 0 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                            <Text
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(12),
                                fontWeight: "600",
                                color: props.palette().textPrimary,
                                numberOfLines: 1,
                                flexShrink: 1,
                              }}
                            >
                              {chAcc().name}
                            </Text>
                            <View
                              style={statusBadgeBoxStyle(
                                props.palette(),
                                chAcc().mode === "agent" ? "accent" : "neutral",
                                { compact: true },
                              )}
                            >
                              <Text
                                style={statusBadgeTextStyle(
                                  props.palette(),
                                  chAcc().mode === "agent" ? "accent" : "neutral",
                                  { compact: true },
                                )}
                              >
                                {formatMatrixChannelModeLabel(chAcc().mode, store.locale())}
                              </Text>
                            </View>
                          </View>
                          <Text
                            style={{
                              fontFamily: FONT_SANS,
                              fontSize: fs(10),
                              color: props.palette().textFaint,
                              numberOfLines: 1,
                            }}
                          >
                            {chAcc().description}
                          </Text>
                        </View>

                        {/* Version Transition + Current Commit */}
                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                            <Text
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(11),
                                color: chAcc().currentVersion
                                  ? props.palette().textSecondary
                                  : props.palette().textFaint,
                                numberOfLines: 1,
                              }}
                            >
                              {chAcc().currentVersion ??
                                t(store.locale(), "releaseMatrix.versionUnreleased")}
                            </Text>
                            <If when={Boolean(chAcc().nextVersion)}>
                              <Text
                                style={{
                                  fontFamily: FONT_MONO,
                                  fontSize: fs(11),
                                  fontWeight: "700",
                                  color: isPackaging()
                                    ? props.palette().accentText
                                    : props.palette().amberText,
                                  numberOfLines: 1,
                                }}
                              >
                                {`→ ${chAcc().nextVersion!}`}
                              </Text>
                            </If>
                          </View>
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(10),
                              color: props.palette().textFaint,
                              numberOfLines: 1,
                            }}
                          >
                            {chAcc().currentCommit ? `@ ${chAcc().currentCommit}` : "@ —"}
                          </Text>
                        </View>

                        {/* Right: Watermark Pill + Contextual Mini Action */}
                        <View
                          style={{
                            width: 90,
                            alignItems: "flex-end",
                            gap: 4,
                            flexShrink: 0,
                          }}
                        >
                          <View
                            testID={`release-matrix-watermark-${chAcc().id}`}
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "center",
                              gap: 5,
                              height: 22,
                              paddingHorizontal: 8,
                              borderRadius: 999,
                              backgroundColor:
                                chAcc().watermark === "synced"
                                  ? props.palette().greenTint
                                  : chAcc().watermark === "packaging"
                                    ? props.palette().accentTint
                                    : chAcc().watermark === "failed"
                                      ? props.palette().redTint
                                      : chAcc().watermark === "behind"
                                        ? props.palette().amberTint
                                        : hexToRgba(
                                            props.palette().textPrimary,
                                            props.palette().mode === "dark" ? 0.08 : 0.055,
                                          ),
                              borderWidth: 1,
                              borderColor:
                                chAcc().watermark === "synced"
                                  ? hexToRgba(
                                      props.palette().green,
                                      props.palette().mode === "dark" ? 0.32 : 0.24,
                                    )
                                  : chAcc().watermark === "packaging"
                                    ? hexToRgba(
                                        props.palette().accent,
                                        props.palette().mode === "dark" ? 0.38 : 0.28,
                                      )
                                    : chAcc().watermark === "failed"
                                      ? hexToRgba(
                                          props.palette().red,
                                          props.palette().mode === "dark" ? 0.38 : 0.28,
                                        )
                                      : chAcc().watermark === "behind"
                                        ? hexToRgba(
                                            props.palette().amber,
                                            props.palette().mode === "dark" ? 0.36 : 0.26,
                                          )
                                        : props.palette().lineSubtle,
                              flexShrink: 0,
                            }}
                          >
                            <If when={chAcc().watermark === "packaging"}>
                              <PackagingPulseDot
                                palette={props.palette}
                                size={9}
                                testID={`release-matrix-watermark-pulse-${chAcc().id}`}
                              />
                            </If>
                            <If when={chAcc().watermark === "synced"}>
                              <SolarIcon name="check" size={11} color={props.palette().greenText} />
                            </If>
                            <If when={chAcc().watermark === "failed"}>
                              <SolarIcon name="danger-triangle" size={11} color={props.palette().redText} />
                            </If>
                            <If when={chAcc().watermark === "behind"}>
                              <View
                                style={{
                                  width: 6,
                                  height: 6,
                                  borderRadius: 999,
                                  backgroundColor: props.palette().amber,
                                  flexShrink: 0,
                                }}
                              />
                            </If>
                            <If when={chAcc().watermark === "never"}>
                              <View
                                style={{
                                  width: 6,
                                  height: 6,
                                  borderRadius: 999,
                                  borderWidth: 1.25,
                                  borderColor: props.palette().textFaint,
                                  flexShrink: 0,
                                }}
                              />
                            </If>
                            <Text
                              style={{
                                ...statusBadgeTextStyle(props.palette(), badge().tone, {
                                  compact: true,
                                }),
                                fontSize: fs(10.5),
                              }}
                            >
                              {badge().label}
                            </Text>
                          </View>

                          <If when={Boolean(chAcc().activeReleaseAgentId)}>
                            <View
                              role="button"
                              testID={`release-matrix-open-log-${chAcc().id}`}
                              onPress={(e) => {
                                (e as unknown as { stopPropagation?: () => void })?.stopPropagation?.();
                                openReleaseAgentChat(chAcc().activeReleaseAgentId);
                              }}
                              hoverStyle={{ opacity: 0.78 }}
                              style={{ flexDirection: "row", alignItems: "center", gap: 2, cursor: "pointer" }}
                            >
                              <SolarIcon name="chat" size={10} color={props.palette().accentText} />
                              <Text
                                style={{
                                  fontFamily: FONT_SANS,
                                  fontSize: fs(9.5),
                                  color: props.palette().accentText,
                                }}
                              >
                                {t(store.locale(), "releaseMatrix.viewReleaseLog")}
                              </Text>
                            </View>
                          </If>

                          <If when={chAcc().mode === "record"}>
                            <View
                              role="button"
                              testID={`release-matrix-record-ch-${chAcc().id}`}
                              onPress={(e) => {
                                (e as unknown as { stopPropagation?: () => void })?.stopPropagation?.();
                                openInlineRecordForm(chAcc());
                              }}
                              hoverStyle={{ opacity: 0.78 }}
                              style={{ cursor: "pointer" }}
                            >
                              <Text
                                style={{
                                  fontFamily: FONT_SANS,
                                  fontSize: fs(9.5),
                                  fontWeight: "600",
                                  color: props.palette().accentText,
                                }}
                              >
                                {t(store.locale(), "briefingV2.recordShort")}
                              </Text>
                            </View>
                          </If>

                          <If
                            when={
                              chAcc().watermark === "behind" &&
                              chAcc().isFormal &&
                              !chAcc().isVirtualMilestone &&
                              chAcc().mode !== "record"
                            }
                          >
                            <View
                              role="button"
                              testID={`release-matrix-skip-ch-${chAcc().id}`}
                              accessibilityState={{ disabled: isSkipping() }}
                              onPress={(e) => {
                                (e as unknown as { stopPropagation?: () => void })?.stopPropagation?.();
                                void handleSkipChannel(chAcc().id);
                              }}
                              hoverStyle={{ opacity: 0.75 }}
                              style={{ cursor: isSkipping() ? "default" : "pointer" }}
                            >
                              <Text
                                style={{
                                  fontFamily: FONT_SANS,
                                  fontSize: fs(9.5),
                                  color: props.palette().textFaint,
                                }}
                              >
                                {isSkipping()
                                  ? t(store.locale(), "briefingV2.skippingChannel")
                                  : t(store.locale(), "releaseMatrix.skipChannel")}
                              </Text>
                            </View>
                          </If>
                        </View>
                      </View>

                      {/* Optional inline failure detail for failed channel */}
                      <If when={Boolean(chAcc().failedError)}>
                        <View
                          testID={`release-matrix-failed-msg-${chAcc().id}`}
                          style={{
                            paddingHorizontal: 10,
                            paddingVertical: 5,
                            backgroundColor: props.palette().redTint,
                            borderTopWidth: 1,
                            borderColor: hexToRgba(props.palette().redText, 0.25),
                          }}
                        >
                          <Text
                            style={{
                              fontFamily: FONT_SANS,
                              fontSize: fs(10.5),
                              color: props.palette().redText,
                              numberOfLines: 2,
                            }}
                          >
                            {chAcc().failedError!}
                          </Text>
                        </View>
                      </If>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>

          {/* ── SECTION 2: 跨端差异矩阵（4-State Matrix Comparison） ── */}
          <View testID="release-matrix-section-diff" style={{ gap: 7 }}>
            {/* Header + Visual Legend (1:1 aligned with cell indicators, zero raw Unicode glyphs) */}
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: 6,
                paddingHorizontal: 2,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(12),
                    fontWeight: "700",
                    color: props.palette().textPrimary,
                  }}
                >
                  {t(store.locale(), "releaseMatrix.diffMatrixTitle")}
                </Text>
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(10.5),
                    color: props.palette().textMuted,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {t(store.locale(), "releaseMatrix.diffCardsRatio", {
                    visible: visibleMatrixItems(),
                    total: totalMatrixItems(),
                  })}
                </Text>
              </View>
              <View
                testID="release-matrix-legend"
                accessibilityLabel={t(store.locale(), "releaseMatrix.legend")}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 10,
                }}
              >
                <If when={matrix().channels.some((c) => c.watermark === "packaging")}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                    <PackagingPulseDot palette={props.palette} size={8} />
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textMuted }}>
                      {t(store.locale(), "releaseMatrix.cellPackaging")}
                    </Text>
                  </View>
                </If>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  <View
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 999,
                      backgroundColor: props.palette().amber,
                    }}
                  />
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textMuted }}>
                    {t(store.locale(), "releaseMatrix.cellPending")}
                  </Text>
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                  <SolarIcon name="check" size={10} color={props.palette().greenText} />
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textMuted }}>
                    {t(store.locale(), "releaseMatrix.cellIncluded")}
                  </Text>
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                  <SolarIcon name="minimize" size={9} color={props.palette().textMuted} />
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textMuted }}>
                    {t(store.locale(), "releaseMatrix.cellExempt")}
                  </Text>
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  <View
                    style={{
                      width: 8,
                      height: 1.5,
                      borderRadius: 1,
                      backgroundColor: props.palette().lineStrong,
                      opacity: 0.65,
                    }}
                  />
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: props.palette().textFaint }}>
                    {t(store.locale(), "releaseMatrix.cellNa")}
                  </Text>
                </View>
              </View>
            </View>

            {/* Filter Capsules (synced with matrix column headers) */}
            <View
              testID="release-matrix-filter-bar"
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 5,
              }}
            >
              <View
                role="button"
                testID="release-matrix-filter-all"
                onPress={() => {
                  focusedChannelId.set(null);
                  onlyShowFocusedPending.set(false);
                }}
                hoverStyle={{ opacity: 0.85 }}
                style={{
                  ...HOVER_TRANSITION,
                  paddingHorizontal: 8,
                  paddingVertical: 3,
                  borderRadius: 999,
                  backgroundColor:
                    focusedChannelId() === null
                      ? props.palette().structuralActionBg
                      : props.palette().bgSurface,
                  borderWidth: 1,
                  borderColor:
                    focusedChannelId() === null
                      ? props.palette().structuralActionBg
                      : props.palette().lineSubtle,
                  cursor: "pointer",
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    fontWeight: "600",
                    color:
                      focusedChannelId() === null
                        ? props.palette().structuralActionFg
                        : props.palette().textSecondary,
                  }}
                >
                  {t(store.locale(), "releaseMatrix.filterAll", {
                    count: totalMatrixItems(),
                  })}
                </Text>
              </View>

              <Each of={matrix().channels} key={(ch) => `filter:${props.projectId()}:${ch.id}`}>
                {(chAcc) => {
                  const active = () => focusedChannelId() === chAcc().id;
                  const count = () => chAcc().pendingCardCount + chAcc().untrackedCount;
                  return (
                    <View
                      role="button"
                      testID={`release-matrix-filter-${chAcc().id}`}
                      accessibilityState={{ selected: active() }}
                      onPress={() => toggleFocusChannel(chAcc().id)}
                      hoverStyle={{ opacity: 0.88 }}
                      style={{
                        ...HOVER_TRANSITION,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                        paddingHorizontal: 8,
                        paddingVertical: 3,
                        borderRadius: 999,
                        backgroundColor: active()
                          ? props.palette().accentTint
                          : props.palette().bgSurface,
                        borderWidth: 1,
                        borderColor: active()
                          ? props.palette().accent
                          : props.palette().lineSubtle,
                        cursor: "pointer",
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(11),
                          fontWeight: active() ? "700" : "500",
                          color: active()
                            ? props.palette().accentText
                            : props.palette().textSecondary,
                        }}
                      >
                        {chAcc().shortLabel}
                      </Text>
                      <If
                        when={chAcc().watermark === "packaging"}
                        else={
                          <If
                            when={count() > 0}
                            else={<SolarIcon name="check" size={10} color={props.palette().greenText} />}
                          >
                            <Text
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(10.5),
                                fontWeight: "600",
                                color: props.palette().amberText,
                              }}
                            >
                              {`+${count()}`}
                            </Text>
                          </If>
                        }
                      >
                        <PackagingPulseDot palette={props.palette} size={8} />
                      </If>
                    </View>
                  );
                }}
              </Each>

              <If when={focusedChannelId() !== null}>
                <View
                  role="button"
                  testID="release-matrix-only-pending-toggle"
                  accessibilityState={{ checked: onlyShowFocusedPending() }}
                  onPress={() => onlyShowFocusedPending.update((v) => !v)}
                  hoverStyle={{ opacity: 0.85 }}
                  style={{
                    ...HOVER_TRANSITION,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 7,
                    paddingVertical: 3,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor: onlyShowFocusedPending()
                      ? props.palette().amberTint
                      : "transparent",
                    borderWidth: 1,
                    borderColor: onlyShowFocusedPending()
                      ? props.palette().amber
                      : props.palette().lineSubtle,
                    cursor: "pointer",
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(10.5),
                      fontWeight: "600",
                      color: onlyShowFocusedPending()
                        ? props.palette().amberText
                        : props.palette().textMuted,
                    }}
                  >
                    {t(store.locale(), "releaseMatrix.onlyFocusedPending")}
                  </Text>
                </View>
              </If>
            </View>

            {/* Matrix Table Card */}
            <View
              testID="release-matrix-table"
              style={{
                backgroundColor: chrome().cardBg,
                borderWidth: 1,
                borderColor: chrome().borderColor,
                borderRadius: chrome().radius,
                boxShadow: chrome().cardShadow,
              }}
            >
              {/* Matrix Column Header Row */}
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "stretch",
                  backgroundColor: props.palette().bgHeader,
                  borderTopLeftRadius: Math.max(0, chrome().radius - 1),
                  borderTopRightRadius: Math.max(0, chrome().radius - 1),
                  borderBottomWidth: 1,
                  borderColor: props.palette().lineSubtle,
                }}
              >
                <View
                  style={{
                    flex: 1,
                    minWidth: 140,
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    justifyContent: "center",
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(10.5),
                      fontWeight: "600",
                      color: props.palette().textMuted,
                    }}
                  >
                    {t(store.locale(), "releaseMatrix.colCardsHeader")}
                  </Text>
                </View>

                <Each of={matrix().channels} key={(ch) => `colhdr:${props.projectId()}:${ch.id}`}>
                  {(chAcc) => {
                    const isColFocused = () => focusedChannelId() === chAcc().id;
                    const count = () => chAcc().pendingCardCount + chAcc().untrackedCount;
                    return (
                      <View
                        role="button"
                        testID={`release-matrix-col-header-${chAcc().id}`}
                        accessibilityState={{ selected: isColFocused() }}
                        onPress={() => toggleFocusChannel(chAcc().id)}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          ...HOVER_TRANSITION,
                          width: colW(),
                          paddingVertical: 6,
                          alignItems: "center",
                          justifyContent: "center",
                          gap: 1,
                          borderLeftWidth: 1,
                          borderColor: props.palette().lineSubtle,
                          borderBottomWidth: isColFocused() ? 2 : 0,
                          borderBottomColor: isColFocused()
                            ? props.palette().accent
                            : "transparent",
                          backgroundColor: isColFocused()
                            ? hexToRgba(
                                props.palette().accent,
                                props.palette().mode === "dark" ? 0.14 : 0.09,
                              )
                            : "transparent",
                          cursor: "pointer",
                          flexShrink: 0,
                        }}
                      >
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(11),
                            fontWeight: "700",
                            color: isColFocused()
                              ? props.palette().accentText
                              : props.palette().textPrimary,
                            numberOfLines: 1,
                          }}
                        >
                          {chAcc().shortLabel}
                        </Text>
                        <If
                          when={chAcc().watermark === "packaging"}
                          else={
                            <If
                              when={count() > 0}
                              else={<SolarIcon name="check" size={10} color={props.palette().greenText} />}
                            >
                              <Text
                                style={{
                                  fontFamily: FONT_MONO,
                                  fontSize: fs(9.5),
                                  fontWeight: "600",
                                  color: props.palette().amberText,
                                  numberOfLines: 1,
                                }}
                              >
                                {`+${count()}`}
                              </Text>
                            </If>
                          }
                        >
                          <PackagingPulseDot palette={props.palette} size={8} />
                        </If>
                      </View>
                    );
                  }}
                </Each>
              </View>

              {/* Empty State */}
              <If when={visibleCardRows().length === 0 && visibleUntrackedRows().length === 0}>
                <View testID="release-matrix-empty" style={{ padding: 18, alignItems: "center", gap: 4 }}>
                  <SolarIcon name="check-circle" size={16} color={props.palette().greenText} />
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(12),
                      color: props.palette().textMuted,
                    }}
                  >
                    {focusedChannelId() !== null
                      ? t(store.locale(), "releaseMatrix.emptyFiltered")
                      : t(store.locale(), "releaseMatrix.emptyAll")}
                  </Text>
                </View>
              </If>

              {/* Task Card Rows (C-xxx) */}
              <Each of={visibleCardRows()} key={(row) => `${props.projectId()}:${row.card.id}`}>
                {(rowAcc, rowIdxAcc) => {
                  const isFocusedPendingRow = () => {
                    const f = focusedChannelId();
                    if (!f) return false;
                    return isMatrixCellActionable(rowAcc().cells[f]);
                  };
                  const isDimmedRow = () => {
                    const f = focusedChannelId();
                    if (!f) return false;
                    return !isMatrixCellActionable(rowAcc().cells[f]);
                  };
                  const isExpanded = () => expandedCardCode() === rowAcc().code;
                  const cardCommits = () => resolveCardCommitEntries(rowAcc().card);
                  const cardGoalSummary = () => rowAcc().card.goalSummary?.trim() ?? "";
                  const cardFeedbackMd = () => rowAcc().card.feedbackMd?.trim() ?? "";
                  const cardChangedFilesCount = () => rowAcc().card.changedFiles.length;

                  return (
                    <View
                      testID={`release-matrix-row-${rowAcc().code}`}
                      style={{
                        borderTopWidth: rowIdxAcc() === 0 ? 0 : 1,
                        borderColor: props.palette().lineSubtle,
                        opacity: isDimmedRow() ? 0.42 : 1,
                        backgroundColor: isFocusedPendingRow()
                          ? hexToRgba(
                              props.palette().amber,
                              props.palette().mode === "dark" ? 0.06 : 0.045,
                            )
                          : "transparent",
                      }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "stretch", minHeight: 44 }}>
                        {/* Left Task Card Identity */}
                        <View
                          role="button"
                          testID={`release-matrix-card-toggle-${rowAcc().code}`}
                          accessibilityState={{ expanded: isExpanded() }}
                          onPress={() => {
                            animateNextLayout(LAYOUT_FAST_TRANSITION);
                            expandedCardCode.update((cur) =>
                              cur === rowAcc().code ? null : rowAcc().code,
                            );
                          }}
                          hoverStyle={{ backgroundColor: props.palette().bgHover }}
                          style={{
                            ...HOVER_TRANSITION,
                            flex: 1,
                            minWidth: 140,
                            paddingLeft: isFocusedPendingRow() ? 8 : 10,
                            paddingRight: 8,
                            paddingVertical: 7,
                            borderLeftWidth: isFocusedPendingRow() ? 2 : 0,
                            borderLeftColor: isFocusedPendingRow()
                              ? props.palette().amber
                              : "transparent",
                            justifyContent: "center",
                            gap: 2,
                            cursor: "pointer",
                          }}
                        >
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                            <View
                              testID={`release-matrix-card-chevron-${rowAcc().code}`}
                              style={{
                                ...CHEVRON_TRANSITION,
                                flexShrink: 0,
                                alignItems: "center",
                                justifyContent: "center",
                                rotate: isExpanded() ? "90deg" : "0deg",
                              }}
                            >
                              <SolarIcon
                                name="chevron-right"
                                size={10}
                                color={
                                  isExpanded()
                                    ? props.palette().textPrimary
                                    : props.palette().textFaint
                                }
                              />
                            </View>
                            <Text
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(11),
                                fontWeight: "700",
                                color: props.palette().textPrimary,
                                numberOfLines: 1,
                              }}
                            >
                              {rowAcc().code}
                            </Text>
                            <Text
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(10),
                                color: props.palette().textFaint,
                                numberOfLines: 1,
                              }}
                            >
                              {rowAcc().shortCommit}
                            </Text>
                          </View>
                          <Text
                            style={{
                              fontFamily: FONT_SANS,
                              fontSize: fs(11.5),
                              color: props.palette().textBody,
                              numberOfLines: 1,
                            }}
                          >
                            {rowAcc().title}
                          </Text>
                        </View>

                        {/* Per-Channel 4-State Cells */}
                        <Each
                          of={matrix().channels}
                          key={(ch) => `cell:${rowAcc().card.id}:${ch.id}`}
                        >
                          {(chAcc) => {
                            const isColFocused = () => focusedChannelId() === chAcc().id;
                            const cellState = (): MatrixCellState =>
                              rowAcc().cells[chAcc().id] ?? "na";
                            return (
                              <View
                                testID={`release-matrix-cell-${rowAcc().code}-${chAcc().id}`}
                                style={{
                                  width: colW(),
                                  borderLeftWidth: 1,
                                  borderColor: props.palette().lineSubtle,
                                  alignItems: "center",
                                  justifyContent: "center",
                                  paddingHorizontal: 3,
                                  backgroundColor: isColFocused()
                                    ? hexToRgba(
                                        props.palette().accent,
                                        props.palette().mode === "dark" ? 0.1 : 0.06,
                                      )
                                    : "transparent",
                                  flexShrink: 0,
                                }}
                              >
                                {renderCellContent(cellState(), isColFocused(), chAcc().name)}
                              </View>
                            );
                          }}
                        </Each>
                      </View>

                      {/* Expanded Card Detail (aligned with ReleaseTimelinePane: LazyCollapsible + animateNextLayout) */}
                      <LazyCollapsible
                        open={isExpanded}
                        reveal={() => !isAppMotionReduced()}
                        content={() => (
                        <View
                          testID={`release-matrix-card-detail-${rowAcc().code}`}
                          style={{
                            paddingHorizontal: 10,
                            paddingVertical: 8,
                            backgroundColor: props.palette().bgSurface,
                            borderTopWidth: 1,
                            borderColor: props.palette().lineSubtle,
                            gap: 6,
                          }}
                        >
                          <If when={Boolean(cardGoalSummary())}>
                            <Text
                              testID={`release-matrix-card-goal-${rowAcc().code}`}
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(11),
                                lineHeight: lh(16, 11),
                                color: props.palette().textSecondary,
                              }}
                            >
                              {cardGoalSummary()}
                            </Text>
                          </If>
                          <If when={Boolean(cardFeedbackMd())}>
                            <View testID={`release-matrix-card-feedback-${rowAcc().code}`}>
                              <MarkdownMessage
                                markdown={cardFeedbackMd}
                                store={store}
                                palette={props.palette}
                                themeMode={props.themeMode}
                                locale={() => store.locale()}
                                surface="compact"
                                basePath={() => project()?.path}
                                sourceProjectId={() => rowAcc().card.projectId}
                              />
                            </View>
                          </If>
                          <If when={cardCommits().length > 0}>
                            <View
                              testID={`release-matrix-card-commits-${rowAcc().code}`}
                              style={{ gap: 1 }}
                            >
                              <Each of={cardCommits()} key={(e) => e.sha}>
                                {(entryAcc) =>
                                  renderCommitRow(
                                    entryAcc(),
                                    `release-matrix-card-commit-${rowAcc().code}-${entryAcc().shortSha}`,
                                  )
                                }
                              </Each>
                            </View>
                          </If>
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 8,
                              paddingTop: 2,
                            }}
                          >
                            <Text
                              testID={`release-matrix-card-files-${rowAcc().code}`}
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(10),
                                color: props.palette().textFaint,
                                flex: 1,
                                minWidth: 0,
                                numberOfLines: 1,
                              }}
                            >
                              {cardChangedFilesCount() > 0
                                ? `${t(store.locale(), "releaseTimeline.changedFilesCount", {
                                    count: cardChangedFilesCount(),
                                  })}${rowAcc().changedFilesSummary ? ` · ${rowAcc().changedFilesSummary}` : ""}`
                                : rowAcc().shortCommit}
                            </Text>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                              <View
                                role="button"
                                testID={`release-matrix-card-diff-${rowAcc().code}`}
                                onPress={() => openCardDiff(rowAcc().card)}
                                hoverStyle={{ opacity: 0.78 }}
                                style={{ flexDirection: "row", alignItems: "center", gap: 3, cursor: "pointer" }}
                              >
                                <SolarIcon name="diff" size={11} color={props.palette().accentText} />
                                <Text
                                  style={{
                                    fontFamily: FONT_SANS,
                                    fontSize: fs(10.5),
                                    fontWeight: "600",
                                    color: props.palette().accentText,
                                  }}
                                >
                                  {t(store.locale(), "releaseTimeline.viewDiff")}
                                </Text>
                              </View>
                              <View
                                role="button"
                                testID={`release-matrix-card-exempt-${rowAcc().code}`}
                                onPress={() => void handleExemptCard(rowAcc().card)}
                                hoverStyle={{ opacity: 0.78 }}
                                style={{ cursor: "pointer" }}
                              >
                                <Text
                                  style={{
                                    fontFamily: FONT_SANS,
                                    fontSize: fs(10.5),
                                    color: props.palette().textMuted,
                                  }}
                                >
                                  {t(store.locale(), "releaseMatrix.cardExemptBtn")}
                                </Text>
                              </View>
                            </View>
                          </View>
                        </View>
                        )}
                      />
                    </View>
                  );
                }}
              </Each>

              {/* Channel-Level Untracked Commits Sub-Group */}
              <If when={visibleUntrackedRows().length > 0}>
                <View
                  testID="release-matrix-untracked-group"
                  style={{
                    borderTopWidth: visibleCardRows().length > 0 ? 1 : 0,
                    borderColor: props.palette().lineDefault,
                  }}
                >
                  <View
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 5,
                      backgroundColor: props.palette().bgSurface,
                      borderBottomWidth: 1,
                      borderColor: props.palette().lineSubtle,
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(10),
                        fontWeight: "600",
                        color: props.palette().textMuted,
                      }}
                    >
                      {t(store.locale(), "releaseMatrix.untrackedGroupHeader", {
                        count: visibleUntrackedRows().length,
                      })}
                    </Text>
                  </View>

                  <Each of={visibleUntrackedRows()} key={(u) => `untracked:${u.sha}`}>
                    {(uAcc, idxAcc) => {
                      const isFocusedPending = () => {
                        const f = focusedChannelId();
                        return Boolean(f && isMatrixCellActionable(uAcc().cells[f]));
                      };
                      const isDimmed = () => {
                        const f = focusedChannelId();
                        return Boolean(f && !isMatrixCellActionable(uAcc().cells[f]));
                      };
                      return (
                        <View
                          testID={`release-matrix-untracked-row-${uAcc().shortSha}`}
                          style={{
                            flexDirection: "row",
                            alignItems: "stretch",
                            minHeight: 38,
                            borderTopWidth: idxAcc() === 0 ? 0 : 1,
                            borderColor: props.palette().lineSubtle,
                            opacity: isDimmed() ? 0.42 : 1,
                          }}
                        >
                          <View
                            role="button"
                            onPress={() => openCommitDiff(uAcc().sha)}
                            hoverStyle={{ backgroundColor: props.palette().bgHover }}
                            style={{
                              ...HOVER_TRANSITION,
                              flex: 1,
                              minWidth: 140,
                              paddingHorizontal: 10,
                              paddingVertical: 6,
                              justifyContent: "center",
                              gap: 1,
                              borderLeftWidth: isFocusedPending() ? 2 : 0,
                              borderLeftColor: isFocusedPending()
                                ? props.palette().amber
                                : "transparent",
                              cursor: "pointer",
                            }}
                          >
                            <Text
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(10.5),
                                fontWeight: "600",
                                color: props.palette().accentText,
                                numberOfLines: 1,
                              }}
                            >
                              {uAcc().shortSha}
                            </Text>
                            <Text
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(11),
                                color: props.palette().textSecondary,
                                numberOfLines: 1,
                              }}
                            >
                              {uAcc().subject}
                            </Text>
                          </View>

                          <Each
                            of={matrix().channels}
                            key={(ch) => `ucell:${uAcc().sha}:${ch.id}`}
                          >
                            {(chAcc) => {
                              const isColFocused = () => focusedChannelId() === chAcc().id;
                              const cellState = (): MatrixCellState =>
                                uAcc().cells[chAcc().id] ?? "na";
                              return (
                                <View
                                  style={{
                                    width: colW(),
                                    borderLeftWidth: 1,
                                    borderColor: props.palette().lineSubtle,
                                    alignItems: "center",
                                    justifyContent: "center",
                                    paddingHorizontal: 3,
                                    backgroundColor: isColFocused()
                                      ? hexToRgba(
                                          props.palette().accent,
                                          props.palette().mode === "dark" ? 0.1 : 0.06,
                                        )
                                      : "transparent",
                                    flexShrink: 0,
                                  }}
                                >
                                  {renderCellContent(cellState(), isColFocused(), chAcc().name)}
                                </View>
                              );
                            }}
                          </Each>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </If>
            </View>
          </View>
        </Scroll>

        {/* Sticky Bottom Action Bar + Mode A Release Preview Confirmation Sheet */}
        <View
          testID="release-matrix-bottom-bar"
          style={{
            borderTopWidth: 1,
            borderColor: props.palette().lineDefault,
            backgroundColor: props.palette().bgHeader,
            paddingHorizontal: 12,
            paddingVertical: 10,
            gap: 8,
            flexShrink: 0,
          }}
        >
          {/* Mode A Inline Confirmation Sheet */}
          <If when={confirmSheetOpen() && selectedChannels().length > 0}>
            <View
              testID="release-matrix-confirm-sheet"
              style={{
                backgroundColor: chrome().cardBg,
                borderWidth: 1,
                borderColor: props.palette().accent,
                borderRadius: props.palette().radius.md,
                padding: 10,
                gap: 8,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <SolarIcon name="shield-check" size={14} color={props.palette().accentText} />
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(12),
                      fontWeight: "700",
                      color: props.palette().textPrimary,
                    }}
                  >
                    {t(store.locale(), "releaseMatrix.confirmSheetTitle")}
                  </Text>
                </View>
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(10.5),
                    color: props.palette().textMuted,
                  }}
                >
                  {matrix().headShortSha
                    ? `${matrix().branch} @ ${matrix().headShortSha}`
                    : matrix().branch}
                </Text>
              </View>

              <View style={{ gap: 5 }}>
                <Each of={selectedChannels()} key={(ch) => `confirm:${ch.id}`}>
                  {(chAcc) => (
                    <View
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 6,
                        borderRadius: props.palette().radius.sm,
                        backgroundColor: props.palette().bgSurface,
                        gap: 2,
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
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(11.5),
                            fontWeight: "600",
                            color: props.palette().textPrimary,
                          }}
                        >
                          {`${chAcc().name}（${formatMatrixChannelModeLabel(chAcc().mode, store.locale())}）`}
                        </Text>
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(11),
                            fontWeight: "700",
                            color: props.palette().amberText,
                          }}
                        >
                          {`${chAcc().currentVersion ?? t(store.locale(), "releaseMatrix.versionUnreleased")} → ${chAcc().nextVersion ?? chAcc().currentVersion ?? t(store.locale(), "releaseMatrix.repackLabel")}`}
                        </Text>
                      </View>
                      <If when={Boolean(chAcc().packageCmd || chAcc().releasePrompt)}>
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(10),
                            color: props.palette().textFaint,
                            numberOfLines: 1,
                          }}
                        >
                          {chAcc().packageCmd || chAcc().releasePrompt!}
                        </Text>
                      </If>
                    </View>
                  )}
                </Each>
              </View>

              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6 }}>
                <AnnaButton
                  palette={props.palette}
                  variant="secondary"
                  size="xs"
                  testID="release-matrix-confirm-cancel-btn"
                  disabled={submittingRelease}
                  label={() => t(store.locale(), "releaseMatrix.confirmBackAdjust")}
                  onPress={() => confirmSheetOpen.set(false)}
                />
                <AnnaButton
                  palette={props.palette}
                  variant="primary"
                  size="xs"
                  testID="release-matrix-confirm-execute-btn"
                  disabled={submittingRelease}
                  icon={() => "play"}
                  label={() =>
                    submittingRelease()
                      ? t(store.locale(), "releaseMatrix.confirmSubmitting")
                      : t(store.locale(), "releaseMatrix.confirmExecute", {
                          count: selectedChannels().length,
                        })
                  }
                  onPress={() => void handleConfirmRelease()}
                />
              </View>
            </View>
          </If>

          {/* Real-time Selected Channels Summary */}
          <Text
            testID="release-matrix-selected-summary"
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(11),
              color:
                selectedChannels().length > 0
                  ? props.palette().textPrimary
                  : props.palette().textMuted,
              numberOfLines: 1,
            }}
          >
            {selectedSummaryText()}
          </Text>

          {/* Bottom Controls */}
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <AnnaButton
                palette={props.palette}
                variant="subtle"
                size="xs"
                testID="release-matrix-select-pending-btn"
                label={() => t(store.locale(), "releaseMatrix.selectAllPending")}
                onPress={selectAllPending}
              />
              <If when={selectedChannels().length > 0}>
                <AnnaButton
                  palette={props.palette}
                  variant="ghost"
                  size="xs"
                  testID="release-matrix-clear-btn"
                  label={() => t(store.locale(), "briefingV2.clearSelection")}
                  onPress={clearSelection}
                />
              </If>
            </View>

            <AnnaButton
              palette={props.palette}
              variant="primary"
              size="sm"
              testID="release-matrix-preview-confirm-btn"
              disabled={() => selectedChannels().length === 0 || submittingRelease()}
              label={() =>
                selectedChannels().length > 0
                  ? t(store.locale(), "releaseMatrix.previewAndConfirmCount", {
                      count: selectedChannels().length,
                    })
                  : t(store.locale(), "releaseMatrix.previewAndConfirm")
              }
              onPress={() => confirmSheetOpen.update((v) => !v)}
            />
          </View>
        </View>
      </If>
    </View>
  );
}
