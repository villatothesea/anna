import {
  cleanup,
  computed,
  createAnimatedValue,
  effect,
  Image,
  openUrl,
  Overlay,
  Scroll,
  signal,
  Text,
  untracked,
  View,
  type ContextMenuEvent,
  type ScrollRef,
  type ViewRef,
  type WheelEvent,
} from "nsh";
import { Input } from "nsh/base";
import type { AnnaStore } from "../client/annaClient";
import { focusChatComposer } from "../client/composerBridge";
import {
  findActiveVisualReviewSessionForCard,
  type VisualReviewSessionDTO,
} from "../client/visualReviewStore";
import {
  formatRemotePeerBriefingGroupLabel,
  normalizeRemotePeerDisplayPrefs,
  type Project,
  type ReleaseRecord,
  type RemotePeerBriefingDTO,
  type SubAgent,
  type TaskCardRecord,
} from "../client/types";
import { t, type Locale } from "../i18n";
import {
  easePanel,
  HOVER_TRANSITION,
  isAppMotionReduced,
} from "../theme/motion";
import { glideScroll } from "../theme/glideScroll";
import {
  floatingSurfaceStyle,
  FONT_MONO,
  FONT_SANS,
  fs,
  lh,
  resolveProjectAccent,
  SPACE,
  type NordPalette,
  type ThemeMode,
} from "../theme/nord";
import { AnnaSpinner } from "./AnnaSpinner";
import { BriefingHintTooltip, resolveCardChrome } from "./BriefingBoard";
import { statusBadgeBoxStyle, statusBadgeTextStyle } from "./Badge";
import {
  resolveTaskCardDiffAction,
  type DiffLineStats,
} from "../../../../packages/shared/src/diff-stat-display";
import { structuralActionButtonStyle } from "./Button";
import { openContextMenu, type ContextMenuEntry } from "./ContextMenu";
import { resolveProjectAvatarLogoUrl, SolarIcon } from "./Icons";
import { MarkdownMessage } from "./MarkdownMessage";
import { LazyCollapsible, MeasuredReveal } from "./MeasuredReveal";
import {
  isReleaseRelevantRelease,
} from "./ReleaseTimelinePane";
import {
  resolveRemotePeerDisplayName,
  resolveRemotePeerStatusKind,
} from "./RemotePeerPane";
import {
  resolveWorkerErrorBadgeLabel,
  resolveWorkerErrorSummary,
} from "./WorkerErrorBanner";
import {
  resolveProjectRunningSummary,
  sortDesktopProjectsFromStore,
} from "./sidebarGroupsAndDrag";
import {
  buildChronologicalArchiveEntries,
  canTaskCardMergeToMain,
  canTaskCardStartTodo,
  collectCompletedProfileIdsForCommit,
  collectCreativeCardOutputs,
  collectPackagingProjectIds,
  collectProjectPackagingItems,
  collectStartableTodoCards,
  estimateReleaseMarqueeWidth,
  hasUnclearedWorkerError,
  isBriefingProjectExpanded,
  isCompanionAgentLike,
  isCreativeDeliveryCard,
  isProjectEligibleForReleaseSection,
  isProjectMilestoneReleaseOnly,
  isTaskCardWorktreeCandidate,
  isTodoTaskCard,
  partitionSettledAndArchivedReleases,
  resolveEffectiveUiReleaseProfiles,
  resolveOtherReleaseDropdownProfiles,
  resolveReleaseButtonState,
  shouldShowTaskCardFeedback,
  toggleBriefingProjectExpanded,
  type ActiveReleaseMarqueeItem,
  type ChronologicalArchiveEntry,
} from "../../../../packages/shared/src/briefing-state";

import {
  computeCardChannelCoverage,
  isFormalSettlingChannel,
  normalizeChannelId,
  resolveCardReleasedChannelBadges,
  shouldSuppressIsolatedSettledRelease,
  summarizePendingReleaseCardDetails,
  summarizeProjectReleaseSync,
  type ProjectReleaseSyncSummaryDTO,
} from "../../../../packages/shared/src/release-channels";

export const RELEASE_MARQUEE_INTERVAL_MS = 2600;
export const RELEASE_MARQUEE_DURATION_MS = 260;
/** Horizontal scroll distance (px) per wheel line when mapping vertical mouse wheel onto the single-row project slicer. */
export const BRIEFING_FILTER_WHEEL_LINE_PX = 28;
/** Unified section card horizontal padding (>= 14px so -8px hover capsules stay cleanly inside card borders). */
export const BRIEFING_SECTION_CARD_PAD_X = 14;
/** Negative horizontal margin + matching horizontal padding for hover capsules that keep icon axes stationary. */
export const BRIEFING_HOVER_OUTSET_X = 8;
/** Shared leading icon slot width across section headers, project badges, and child C-xxx / R-xxx rows. */
export const BRIEFING_ICON_SLOT_W = 14;
/** Shared horizontal gap between leading icon slot and title text. */
export const BRIEFING_ICON_GAP = 6;
/** Exact X offset of a project name's first character relative to section content origin (`14px` icon + `6px` gap = `20px`). */
export const BRIEFING_PROJECT_NAME_ALIGN_X = BRIEFING_ICON_SLOT_W + BRIEFING_ICON_GAP;
/** Active round card multi-select checkbox hit target size (px) — keeps >= 22px click/hover area. */
export const BRIEFING_CHECKBOX_HIT_W = 22;
/** Active round card multi-select checkbox glyph size (even integer matching `resolveCrispSolarIconSize`). */
export const BRIEFING_CHECKBOX_ICON_SIZE = 14;
/** Horizontal inset on each side of the centered checkbox glyph inside its 22px hit target (`(22 - 14) / 2 = 4px`). */
export const BRIEFING_CHECKBOX_VISUAL_INSET =
  (BRIEFING_CHECKBOX_HIT_W - BRIEFING_CHECKBOX_ICON_SIZE) / 2;

/**
 * Pure wheel-to-horizontal-scroll target solver for Briefing V2's single-row project slicer.
 * - Maps vertical mouse wheel notches (`deltaY`) smoothly to horizontal scroll offset so Windows
 *   users can scroll sideways with a standard vertical wheel while hovering the slicer bar.
 * - Also maps horizontal wheel/trackpad gestures (`deltaX`) directly when horizontal delta dominates.
 * - Returns `null` when there is no horizontal overflow (`maxScrollX <= 0.5`) or zero delta.
 */
export function computeHorizontalWheelScrollTarget(params: {
  currentX: number;
  maxScrollX: number;
  deltaX: number;
  deltaY: number;
  deltaMode: "points" | "lines";
}): { targetX: number; animated: boolean } | null {
  const { currentX, maxScrollX, deltaX, deltaY, deltaMode } = params;
  if (!Number.isFinite(maxScrollX) || maxScrollX <= 0.5) return null;
  const safeX = Number.isFinite(deltaX) ? deltaX : 0;
  const safeY = Number.isFinite(deltaY) ? deltaY : 0;
  const useHorizontal = Math.abs(safeX) >= Math.abs(safeY);
  const rawDelta = useHorizontal ? safeX : safeY;
  if (rawDelta === 0) return null;
  const pxDelta = deltaMode === "lines" ? rawDelta * BRIEFING_FILTER_WHEEL_LINE_PX : rawDelta;
  const safeCurrent = Number.isFinite(currentX) ? currentX : 0;
  const targetX = Math.max(0, Math.min(maxScrollX, Math.round(safeCurrent + pxDelta)));
  // Smooth glide for discrete wheel lines or vertical->horizontal mapping; 1:1 immediate for precise horizontal trackpad points.
  const animated = deltaMode === "lines" || !useHorizontal;
  return { targetX, animated };
}

const MAX_COMPACT_RELEASE_LABEL_WEIGHT = 12.5;

/**
 * Shortens verbose release profile names for the compact green releasing button:
 * - Strips parenthetical details such as ` (.annaplugin → ~/.anna/plugins)` or `（...）`
 * - Falls back cleanly to `fallbackLabel` (`发版中…` / `Releasing…`) if the remaining name
 *   still exceeds the compact button budget, avoiding awkward mid-word ellipsis truncation.
 */
export function formatCompactReleasingLabel(
  rawLabel: string | null | undefined,
  fallbackLabel: string,
): string {
  const clean = (rawLabel ?? "").trim();
  if (!clean) return fallbackLabel;
  const base = clean.replace(/(?:…|\.\.\.)+$/, "").trim();
  if (!base) return fallbackLabel;
  const stripped = base
    .replace(/\s*(?:\([^)]*\)|（[^）]*）)/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  const candidate = stripped || base;
  let weight = 0;
  for (const ch of candidate) {
    weight += ch.charCodeAt(0) > 0x2e7f ? 1.0 : 0.58;
  }
  if (weight > MAX_COMPACT_RELEASE_LABEL_WEIGHT) {
    return fallbackLabel;
  }
  return `${candidate}…`;
}

export function computeReleaseMarqueeOffsets(
  p: number,
  height: number,
): { outgoingY: number; incomingY: number } {
  if (p <= 0) return { outgoingY: 0, incomingY: height };
  if (p >= 1) return { outgoingY: -height, incomingY: 0 };
  const eased = easePanel(p);
  const moved = Math.round(height * eased);
  return {
    outgoingY: -moved,
    incomingY: height - moved,
  };
}

/**
 * Smooth vertical stock-ticker marquee embedded inside the green Release button while
 * one or more channels are packaging for the same project (reuses bottom quota ticker physics:
 * whole-pixel translateY slide, clipped fixed height, stable width -> zero jitter or wrap).
 */
function ReleaseButtonMarquee(props: {
  items: () => ActiveReleaseMarqueeItem[];
  fallbackLabel: () => string;
  color?: () => string;
  windowVisible?: () => boolean;
  testIDPrefix: string;
}) {
  const RELEASE_MARQUEE_EASING: [number, number, number, number] = [0.22, 1, 0.36, 1];
  const carouselIdx = signal(0);
  const prevItem = signal<ActiveReleaseMarqueeItem | null>(null);
  const sliding = signal(false);
  const outgoingY = createAnimatedValue(0);
  const incomingY = createAnimatedValue(0);

  let slideToken = 0;
  const stopMotion = () => {
    slideToken += 1;
    void outgoingY.stop();
    void incomingY.stop();
  };
  const isMotionReduced = () => isAppMotionReduced();
  const settle = () => {
    stopMotion();
    outgoingY.set(0);
    incomingY.set(0);
    prevItem.set(null);
    sliding.set(false);
  };
  cleanup(stopMotion);

  const clipH = () => Math.max(15, Math.round(lh(15)));

  effect(() => {
    const list = props.items();
    const visible = props.windowVisible ? props.windowVisible() : true;
    if (list.length <= 1 || !visible) {
      untracked(() => {
        if (list.length <= 1 && carouselIdx() !== 0) carouselIdx.set(0);
        settle();
      });
      return;
    }
    const timer = setInterval(() => {
      const latest = untracked(props.items);
      if (latest.length <= 1) {
        settle();
        return;
      }
      const curIdx = untracked(carouselIdx) % latest.length;
      const cur = latest[curIdx]!;
      const nextIdx = (curIdx + 1) % latest.length;
      const next = latest[nextIdx]!;
      if (cur.id === next.id || isMotionReduced()) {
        carouselIdx.set(nextIdx);
        settle();
        return;
      }
      stopMotion();
      const token = ++slideToken;
      const h = untracked(clipH);
      outgoingY.set(0);
      incomingY.set(h);
      prevItem.set(cur);
      sliding.set(true);
      carouselIdx.set(nextIdx);

      const finish = () => {
        if (token !== slideToken) return;
        settle();
      };
      void Promise.all([
        outgoingY.keyframes([0, -h], {
          duration: RELEASE_MARQUEE_DURATION_MS,
          easing: RELEASE_MARQUEE_EASING,
        }),
        incomingY.keyframes([h, 0], {
          duration: RELEASE_MARQUEE_DURATION_MS,
          easing: RELEASE_MARQUEE_EASING,
        }),
      ]).then(finish, finish);
    }, RELEASE_MARQUEE_INTERVAL_MS);
    return () => {
      clearInterval(timer);
      stopMotion();
    };
  });

  const compactItems = () => {
    const fb = props.fallbackLabel();
    return props.items().map((it) => ({
      ...it,
      label: formatCompactReleasingLabel(it.label, fb),
    }));
  };
  const currentItem = () => {
    const list = compactItems();
    if (list.length === 0) return null;
    return list[carouselIdx() % list.length] ?? list[0]!;
  };
  const isMulti = () => props.items().length > 1;
  const stableWidth = () =>
    estimateReleaseMarqueeWidth(
      compactItems().map((i) => i.label),
      { minWidth: 48, maxWidth: 120, fontSize: fs(11) },
    );
  const isSliding = () => sliding() && prevItem() !== null;

  return (
    <If
      when={isMulti()}
      else={
        <Text
          testID={`${props.testIDPrefix}-label`}
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(11),
            lineHeight: clipH(),
            fontWeight: "700",
            color: props.color ? props.color() : "#FFFFFF",
            flexShrink: 0,
            numberOfLines: 1,
          }}
        >
          {currentItem()?.label ?? props.fallbackLabel()}
        </Text>
      }
    >
      <View
        testID={`${props.testIDPrefix}-marquee`}
        style={{
          position: "relative",
          width: stableWidth(),
          height: clipH(),
          overflow: "hidden",
        }}
      >
        <If when={isSliding() ? prevItem() : null}>
          {(outgoing) => (
            <View
              testID={`${props.testIDPrefix}-marquee-outgoing`}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                height: clipH(),
                flexDirection: "row",
                alignItems: "center",
                transform: [{ translateY: outgoingY }],
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  lineHeight: clipH(),
                  fontWeight: "700",
                  color: props.color ? props.color() : "#FFFFFF",
                  numberOfLines: 1,
                }}
              >
                {formatCompactReleasingLabel(outgoing().label, props.fallbackLabel())}
              </Text>
            </View>
          )}
        </If>
        <View
          testID={`${props.testIDPrefix}-marquee-active`}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: clipH(),
            flexDirection: "row",
            alignItems: "center",
            transform: [{ translateY: incomingY }],
          }}
        >
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(11),
              lineHeight: clipH(),
              fontWeight: "700",
              color: props.color ? props.color() : "#FFFFFF",
              numberOfLines: 1,
            }}
          >
            {currentItem()?.label ?? props.fallbackLabel()}
          </Text>
        </View>
      </View>
    </If>
  );
}

export interface BriefingProjectSlicerProps {
  store: AnnaStore;
  palette: () => NordPalette;
  projectIdFilter?: () => string | null;
}

/**
 * Single-row horizontal wheel-scrollable project slicer pinned at the top of Briefing V2.
 * Globally filters Deliverables, Active Round Cards, Releases & Multi-Platform Sync, and Historical Archive.
 */
export function BriefingProjectSlicer(props: BriefingProjectSlicerProps) {
  const { store } = props;
  const activeFilterProjectId = () =>
    props.projectIdFilter ? props.projectIdFilter() : store.briefingProjectFilter();
  const sortedFilterProjects = computed(() =>
    sortDesktopProjectsFromStore(store, store.activeProjects()),
  );
  const isFilterProjectRunning = (p: Project): boolean =>
    resolveProjectRunningSummary(p, {
      isSubAgentActive: (a) => store.isSubAgentActive(a as SubAgent),
    }).isRunning;

  // Non-reactive horizontal wheel-scroll tracking for the single-row project slicer (0 signal commits).
  let filterScrollRef: ScrollRef | null = null;
  let filterViewportW = 0;
  let filterContentW = 0;
  let filterScrollX = 0;
  let filterWheelTargetX = 0;
  let filterWheelTargetAt = 0;

  const handleProjectFilterWheel = (e: WheelEvent) => {
    if (!filterScrollRef) return;
    const maxScrollX = Math.max(0, filterContentW - filterViewportW);
    const now = Date.now();
    const baseX = now - filterWheelTargetAt < 240 ? filterWheelTargetX : filterScrollX;
    const next = computeHorizontalWheelScrollTarget({
      currentX: baseX,
      maxScrollX,
      deltaX: e.delta.x,
      deltaY: e.delta.y,
      deltaMode: e.deltaMode,
    });
    if (!next) return;
    filterWheelTargetX = next.targetX;
    filterWheelTargetAt = now;
    filterScrollX = next.targetX;
    filterScrollRef.scrollTo({
      x: next.targetX,
      animated: next.animated && !isAppMotionReduced(),
    });
  };

  return (
    <If when={sortedFilterProjects().length > 1}>
      <View
        testID="briefing-v2-project-filter-viewport"
        style={{
          flexDirection: "row",
          alignItems: "center",
          alignSelf: "stretch",
          minWidth: 0,
          overflow: "hidden",
          flexShrink: 0,
        }}
      >
        <Scroll
          {...glideScroll()}
          horizontal
          scrollbar={false}
          testID="briefing-v2-project-filter"
          ref={(el) => {
            filterScrollRef = el;
          }}
          scrollEventThrottle={16}
          onLayout={(e) => {
            const w = e?.bounds?.size?.width ?? 0;
            if (w > 0) filterViewportW = w;
          }}
          onScroll={(e) => {
            filterScrollX = e.offset.x;
            if (e.size.width > 0) filterViewportW = e.size.width;
            if (e.contentSize.width > 0) filterContentW = e.contentSize.width;
          }}
          style={{ flex: 1, minWidth: 0, overflow: "hidden" }}
          contentStyle={{
            flexDirection: "row",
            flexWrap: "nowrap",
            alignItems: "center",
            paddingVertical: 2,
          }}
        >
          <View
            testID="briefing-v2-project-filter-row"
            onWheel={handleProjectFilterWheel}
            onLayout={(e) => {
              const w = e?.bounds?.size?.width ?? 0;
              if (w > 0) filterContentW = w;
            }}
            style={{
              flexDirection: "row",
              flexWrap: "nowrap",
              alignItems: "center",
              gap: 5,
            }}
          >
            <View
              role="button"
              testID="briefing-v2-filter-all"
              accessibilityState={{ selected: activeFilterProjectId() === null }}
              onPress={() => store.setBriefingProjectFilter(null)}
              hoverStyle={
                activeFilterProjectId() === null
                  ? undefined
                  : { backgroundColor: props.palette().bgHover }
              }
              style={{
                ...HOVER_TRANSITION,
                flexDirection: "row",
                alignItems: "center",
                flexShrink: 0,
                paddingHorizontal: 10,
                paddingVertical: 4,
                borderRadius: props.palette().radius.pill,
                backgroundColor:
                  activeFilterProjectId() === null
                    ? props.palette().bgFloatingPane
                    : "transparent",
                borderWidth: 1,
                borderColor:
                  activeFilterProjectId() === null
                    ? props.palette().lineDefault
                    : "transparent",
                boxShadow: activeFilterProjectId() === null ? props.palette().shadowCard : undefined,
                cursor: "pointer",
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  fontWeight: activeFilterProjectId() === null ? "700" : "500",
                  color:
                    activeFilterProjectId() === null
                      ? props.palette().textPrimary
                      : props.palette().textSecondary,
                  numberOfLines: 1,
                  flexShrink: 0,
                }}
              >
                {t(store.locale(), "briefingV2.allProjects")}
              </Text>
            </View>
            <Each of={sortedFilterProjects()} key={(p) => p.id}>
              {(projAcc) => {
                const p = () => projAcc();
                const selected = () => activeFilterProjectId() === p().id;
                const running = () => isFilterProjectRunning(p());
                return (
                  <View
                    role="button"
                    testID={`briefing-v2-filter-${p().id}`}
                    accessibilityState={{ selected: selected() }}
                    onPress={() =>
                      store.setBriefingProjectFilter(selected() ? null : p().id)
                    }
                    hoverStyle={
                      selected()
                        ? undefined
                        : { backgroundColor: props.palette().bgHover }
                    }
                    style={{
                      ...HOVER_TRANSITION,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      flexShrink: 0,
                      paddingHorizontal: 10,
                      paddingVertical: 4,
                      borderRadius: props.palette().radius.pill,
                      backgroundColor: selected()
                        ? props.palette().bgFloatingPane
                        : "transparent",
                      borderWidth: 1,
                      borderColor: selected()
                        ? props.palette().lineDefault
                        : "transparent",
                      boxShadow: selected() ? props.palette().shadowCard : undefined,
                      cursor: "pointer",
                    }}
                  >
                    <If when={running()}>
                      <AnnaSpinner
                        size={10}
                        color={
                          selected()
                            ? props.palette().textPrimary
                            : props.palette().mode === "dark"
                              ? "#ECEFF4"
                              : "#2E3440"
                        }
                        testID={`briefing-v2-filter-spinner-${p().id}`}
                      />
                    </If>
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(11),
                        fontWeight: selected() ? "700" : "500",
                        color: selected()
                          ? props.palette().textPrimary
                          : props.palette().textSecondary,
                        numberOfLines: 1,
                        flexShrink: 0,
                      }}
                    >
                      {p().name}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </Scroll>
      </View>
    </If>
  );
}

export interface BriefingV2BoardProps {
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  projectIdFilter?: () => string | null;
  /** When true, omits the inline project slicer (rendered sticky at the top of OverviewPane instead). */
  hideProjectSlicer?: boolean;
}

const ACTIVE_CARD_STATUSES = new Set<TaskCardRecord["status"]>([
  "todo",
  "running",
  "blocked",
  "waiting",
  "review",
  "failed",
]);

function formatProfileModeTag(
  locale: Locale,
  mode: string | null | undefined,
): string {
  if (mode === "agent") return t(locale, "briefingV2.profileModeAgent");
  if (mode === "record") return t(locale, "briefingV2.profileModeRecord");
  if (mode === "milestone") return t(locale, "briefingV2.profileModeMilestone");
  return t(locale, "briefingV2.profileModeScript");
}

/**
 * Formats the ultra-concise 1-line outer count for a pending release project row:
 * e.g. `1/3 端待发 · 9 项` (multi-channel), `9 项` (single-channel), or `发版中…`.
 */
export function formatOuterPendingReleaseSummary(
  locale: Locale,
  cardsCount: number,
  releaseSync: ProjectReleaseSyncSummaryDTO | null,
  isPackaging = false,
): string {
  const channels = releaseSync?.channels ?? [];
  const totalChannels = channels.length;
  let activeChannels = 0;
  let maxChannelItems = 0;
  for (const ch of channels) {
    if (
      ch.state === "behind" ||
      ch.state === "packaging" ||
      (ch.state === "never_released" && ch.behindCards > 0)
    ) {
      activeChannels += 1;
    }
    maxChannelItems = Math.max(maxChannelItems, ch.behindCards, ch.untrackedAffectingCommits);
  }
  const itemCount = cardsCount > 0 ? cardsCount : maxChannelItems;
  if (totalChannels >= 2 && activeChannels > 0 && itemCount > 0) {
    return t(locale, "briefingV2.pendingOuterChannelsAndItems", {
      pending: activeChannels,
      total: totalChannels,
      count: itemCount,
    });
  }
  if (totalChannels >= 2 && activeChannels > 0) {
    return t(locale, "briefingV2.pendingOuterChannelsOnly", {
      pending: activeChannels,
      total: totalChannels,
    });
  }
  if (itemCount > 0) {
    return t(locale, "briefingV2.pendingOuterItemsOnly", { count: itemCount });
  }
  if (isPackaging) {
    return t(locale, "briefingV2.releasing");
  }
  return "";
}

/** Formats the ultra-concise 1-line outer status for a synced project inside `暂无待发 (N)`. */
export function formatOuterSyncedReleaseSummary(
  locale: Locale,
  releaseSync: ProjectReleaseSyncSummaryDTO | null,
): string {
  const count = releaseSync?.channels.length ?? 0;
  if (count >= 2) {
    return t(locale, "briefingV2.syncedOuterMulti", { count });
  }
  const sole = releaseSync?.channels[0];
  if (sole?.state === "never_released") {
    return t(locale, "briefingV2.syncNeverReleased");
  }
  return t(locale, "briefingV2.syncedOuterSingle");
}

function shortSha(sha: string | null | undefined): string {
  const s = (sha ?? "").trim();
  return s ? s.slice(0, 8) : "—";
}

function formatShortAge(ts: number | null | undefined, nowMs = Date.now()): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
}

function cardProgress(card: TaskCardRecord): { done: number; total: number } {
  const total = card.items.length;
  const done = card.items.filter((i) => i.checked).length;
  return { done, total };
}

function statusSortRank(status: TaskCardRecord["status"]): number {
  if (status === "running") return 0;
  if (status === "blocked") return 1;
  if (status === "failed") return 2;
  if (status === "review") return 3;
  if (status === "waiting") return 4;
  if (status === "todo") return 5;
  return 6;
}

function parseTodoChecklistInput(raw: string): string[] {
  return raw
    .split(/[\n;；]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 30);
}

export interface ArchiveProjectGroup {
  projectId: string;
  entries: Array<ChronologicalArchiveEntry<ReleaseRecord, TaskCardRecord>>;
  latestTimestamp: number;
  latestReleaseCode: string | null;
}

/**
 * Groups chronological archive entries (archived `R-xxx` releases + exempt/routine `C-xxx` cards)
 * by project, ordered newest-active-project first while keeping newest-first order inside each group.
 */
export function groupArchiveEntriesByProject(
  entries: readonly ChronologicalArchiveEntry<ReleaseRecord, TaskCardRecord>[],
): ArchiveProjectGroup[] {
  const byProj = new Map<
    string,
    ArchiveProjectGroup & { _latestRelTs: number; _latestRelSeq: number }
  >();
  for (const entry of entries) {
    let grp = byProj.get(entry.projectId);
    if (!grp) {
      grp = {
        projectId: entry.projectId,
        entries: [],
        latestTimestamp: entry.timestamp,
        latestReleaseCode: null,
        _latestRelTs: -1,
        _latestRelSeq: -1,
      };
      byProj.set(entry.projectId, grp);
    }
    grp.entries.push(entry);
    if (entry.timestamp > grp.latestTimestamp) {
      grp.latestTimestamp = entry.timestamp;
    }
    if (entry.kind === "release") {
      const relTs = entry.release.releasedAt ?? entry.timestamp;
      const relSeq = entry.release.seq ?? entry.seq;
      if (
        grp.latestReleaseCode === null ||
        relTs > grp._latestRelTs ||
        (relTs === grp._latestRelTs && relSeq > grp._latestRelSeq)
      ) {
        grp.latestReleaseCode = entry.release.code;
        grp._latestRelTs = relTs;
        grp._latestRelSeq = relSeq;
      }
    }
  }
  return Array.from(byProj.values())
    .sort((a, b) => b.latestTimestamp - a.latestTimestamp || a.projectId.localeCompare(b.projectId))
    .map(({ projectId, entries: list, latestTimestamp, latestReleaseCode }) => ({
      projectId,
      entries: list,
      latestTimestamp,
      latestReleaseCode,
    }));
}

export function BriefingV2Board(props: BriefingV2BoardProps) {
  const { store } = props;
  const chrome = () => resolveCardChrome(props.palette());

  const activeFilterProjectId = () =>
    props.projectIdFilter ? props.projectIdFilter() : store.briefingProjectFilter();

  const projectById = computed(() => {
    const map = new Map<string, Project>();
    for (const p of store.archivedProjects()) map.set(p.id, p);
    for (const p of store.activeProjects()) map.set(p.id, p);
    return map;
  });

  const sortedFilterProjects = computed(() =>
    sortDesktopProjectsFromStore(store, store.activeProjects()),
  );

  const subAgentById = computed(() => {
    const map = new Map<string, SubAgent>();
    for (const p of store.projects()) {
      for (const a of p.agents) map.set(a.id, a);
    }
    return map;
  });

  const allCards = computed<TaskCardRecord[]>(() => {
    const pid = activeFilterProjectId();
    const list = store.taskCards();
    return pid ? list.filter((c) => c.projectId === pid) : list;
  });

  const cardById = computed(() => {
    const map = new Map<string, TaskCardRecord>();
    for (const c of store.taskCards()) map.set(c.id, c);
    return map;
  });

  const scopedReleases = computed<ReleaseRecord[]>(() => {
    const pid = activeFilterProjectId();
    const list = store.releases();
    return pid ? list.filter((r) => r.projectId === pid) : list;
  });

  const allReleasedOnly = computed<ReleaseRecord[]>(() =>
    scopedReleases().filter((r) => r.status === "released"),
  );

  const openCardVisualReview = async (card: TaskCardRecord, session: VisualReviewSessionDTO) => {
    const hasTarget = Boolean(
      (session.targetKind === "nsh" && session.targetNshDir) ||
        (session.targetKind === "dir" && session.targetDir) ||
        (session.targetKind === "url" && session.targetUrl) ||
        session.targetUrl ||
        session.targetDir ||
        session.targetNshDir,
    );
    if (!hasTarget) {
      void openUrl(session.proxyUrl);
      return;
    }
    const projName = session.projectName ?? projectById().get(card.projectId)?.name ?? null;
    const reopened = await store.openVisualReview({
      ...(session.targetKind === "nsh" && session.targetNshDir
        ? {
            targetNshDir: session.targetNshDir,
            ...(session.nshEntry ? { nshEntry: session.nshEntry } : {}),
            ...(session.nshMode ? { nshMode: session.nshMode } : {}),
          }
        : session.targetKind === "dir" && session.targetDir
          ? { targetDir: session.targetDir }
          : session.targetUrl
            ? { targetUrl: session.targetUrl }
            : {}),
      conversationKey: session.conversationKey,
      projectId: session.projectId ?? card.projectId,
      ...(projName ? { projectName: projName } : {}),
      ...(session.subAgentId || card.subAgentId
        ? { subAgentId: session.subAgentId ?? card.subAgentId }
        : {}),
      taskCardId: card.id,
      taskCardCode: card.code,
      taskCardTitle: card.title,
      title: session.title,
      openWindow: true,
      openBrowserApp: true,
      autoSendToConversation: session.autoSendToConversation,
    });
    if (
      session.targetKind !== "nsh" &&
      (!reopened || !reopened.browserAppLaunched)
    ) {
      void openUrl(reopened?.proxyUrl ?? session.proxyUrl);
    }
  };

  const isReleaseEligibleProjectId = (projectId: string): boolean =>
    isProjectEligibleForReleaseSection(projectById().get(projectId) ?? null);

  // Active in-flight packaging releases (Agent-driven or Script-driven `R-xxx 发版中…`, dev + git projects only)
  const packagingReleases = computed(() =>
    scopedReleases()
      .filter((r) => r.status === "packaging" && isReleaseEligibleProjectId(r.projectId))
      .slice()
      .sort((a, b) => b.seq - a.seq || b.createdAt - a.createdAt)
      .map((rel) => ({
        release: rel,
        project: projectById().get(rel.projectId) ?? null,
      })),
  );

  // 1. Active round cards (running | blocked | waiting | review | failed), grouped by project.
  // Free direct-chat standing companions (`bypassOrchestrator: true` / `agentRole === "companion"`)
  // never remain pinned in Active `review` cards blocking user attention.
  const activeCards = computed<TaskCardRecord[]>(() =>
    allCards()
      .filter((c) => {
        if (!ACTIVE_CARD_STATUSES.has(c.status)) return false;
        if (c.status === "review" && c.subAgentId) {
          const sa = subAgentById().get(c.subAgentId);
          const proj = projectById().get(c.projectId) ?? null;
          if (isCompanionAgentLike(sa) && !canTaskCardMergeToMain(c, proj)) {
            return false;
          }
        }
        return true;
      })
      .slice()
      .sort((a, b) => {
        const rankDiff = statusSortRank(a.status) - statusSortRank(b.status);
        if (rankDiff !== 0) return rankDiff;
        // Keep stacked Todo C-cards in FIFO creation order (`C-001`, `C-002`, ...)
        if (a.status === "todo" && b.status === "todo") {
          return a.seq - b.seq || a.createdAt - b.createdAt;
        }
        return b.updatedAt - a.updatedAt || b.seq - a.seq;
      }),
  );

  const activeGroups = computed(() => {
    const byProj = new Map<string, TaskCardRecord[]>();
    for (const c of activeCards()) {
      const list = byProj.get(c.projectId) ?? [];
      list.push(c);
      byProj.set(c.projectId, list);
    }
    return Array.from(byProj.entries()).map(([projectId, cards]) => ({
      projectId,
      project: projectById().get(projectId) ?? null,
      cards,
    }));
  });

  // 2. Pending Release cards (merged_unreleased | releasing), dev + git projects only
  const pendingReleaseCards = computed<TaskCardRecord[]>(() =>
    allCards()
      .filter(
        (c) =>
          (c.status === "merged_unreleased" || c.status === "releasing") &&
          isReleaseEligibleProjectId(c.projectId),
      )
      .slice()
      .sort((a, b) => a.seq - b.seq),
  );

  const releasePartition = computed(() => {
    const raw = partitionSettledAndArchivedReleases(
      allReleasedOnly(),
      allCards(),
      store.coarseNowTick(),
      store.settings().releaseAutoArchiveHours,
    );
    const pendingCardProjIds = new Set(pendingReleaseCards().map((c) => c.projectId));
    const settledResidentReleases: ReleaseRecord[] = [];
    const archivedReleases: ReleaseRecord[] = [...raw.archivedReleases];
    for (const rel of raw.settledResidentReleases) {
      const proj = projectById().get(rel.projectId) ?? null;
      if (!isProjectEligibleForReleaseSection(proj)) {
        archivedReleases.push(rel);
        continue;
      }
      const projectHasReleaseSync = Boolean(
        proj?.releaseSync && proj.releaseSync.channels.length > 0,
      );
      if (
        shouldSuppressIsolatedSettledRelease({
          projectHasReleaseSync,
          projectHasPendingCards: pendingCardProjIds.has(rel.projectId),
        })
      ) {
        archivedReleases.push(rel);
      } else {
        settledResidentReleases.push(rel);
      }
    }
    return { settledResidentReleases, archivedReleases };
  });

  // 2b. Latest completed R-xxx per project residing in middle section until next round / 24h / manual archive
  const settledResidentReleases = computed(() =>
    releasePartition().settledResidentReleases.map((rel) => ({
      release: rel,
      project: projectById().get(rel.projectId) ?? null,
      cards: allCards()
        .filter((c) => c.releaseId === rel.id || rel.cardIds.includes(c.id))
        .sort((a, b) => a.seq - b.seq),
    })),
  );

  const scopedActiveProjects = computed<Project[]>(() => {
    const pid = activeFilterProjectId();
    const list = sortedFilterProjects();
    return pid ? list.filter((p) => p.id === pid) : list;
  });

  const pendingReleaseGroups = computed(() => {
    const byProj = new Map<string, TaskCardRecord[]>();
    for (const c of pendingReleaseCards()) {
      const list = byProj.get(c.projectId) ?? [];
      list.push(c);
      byProj.set(c.projectId, list);
    }
    const settledProjIds = new Set(settledResidentReleases().map((it) => it.release.projectId));
    for (const pkg of packagingReleases()) {
      if (!byProj.has(pkg.release.projectId) && !settledProjIds.has(pkg.release.projectId)) {
        byProj.set(pkg.release.projectId, []);
      }
    }
    // Also surface dev + git projects with any channel in `behind` / `packaging` state even when 0 pending cards (e.g. untracked commits)
    for (const proj of scopedActiveProjects()) {
      if (!isProjectEligibleForReleaseSection(proj)) continue;
      const overview = summarizeProjectReleaseSync(proj.releaseSync);
      if ((overview.hasBehind || overview.hasPackaging || overview.behindChannelCount > 0) && !byProj.has(proj.id)) {
        byProj.set(proj.id, []);
      }
    }
    return Array.from(byProj.entries()).map(([projectId, cards]) => {
      const proj = projectById().get(projectId) ?? null;
      const configuredChannels = proj?.releaseChannels ?? [];
      const effectiveProfiles = resolveEffectiveUiReleaseProfiles(proj);
      const milestoneOnly = isProjectMilestoneReleaseOnly(proj);
      const releaseSync = proj?.releaseSync ?? null;
      const syncOverview = summarizeProjectReleaseSync(releaseSync);
      const inferredSet = new Set<string>();
      for (const c of cards) {
        for (const ch of c.affectedChannels) {
          if (!c.releasedChannels.includes(ch)) inferredSet.add(ch);
        }
      }
      return {
        projectId,
        project: proj,
        cards,
        configuredChannels,
        inferredChannels: Array.from(inferredSet),
        effectiveProfiles,
        milestoneOnly,
        releaseSync,
        syncOverview,
      };
    });
  });

  const syncedReleaseProjects = computed(() => {
    const pendingIds = new Set(pendingReleaseGroups().map((g) => g.projectId));
    const settledIds = new Set(settledResidentReleases().map((s) => s.release.projectId));
    const out: Array<{
      projectId: string;
      project: Project;
      releaseSync: ProjectReleaseSyncSummaryDTO;
      effectiveProfiles: ReturnType<typeof resolveEffectiveUiReleaseProfiles>;
      milestoneOnly: boolean;
      syncOverview: ReturnType<typeof summarizeProjectReleaseSync>;
    }> = [];
    for (const proj of scopedActiveProjects()) {
      if (!isProjectEligibleForReleaseSection(proj)) continue;
      if (pendingIds.has(proj.id) || settledIds.has(proj.id)) continue;
      if (!proj.releaseSync || proj.releaseSync.channels.length === 0) continue;
      out.push({
        projectId: proj.id,
        project: proj,
        releaseSync: proj.releaseSync,
        effectiveProfiles: resolveEffectiveUiReleaseProfiles(proj),
        milestoneOnly: isProjectMilestoneReleaseOnly(proj),
        syncOverview: summarizeProjectReleaseSync(proj.releaseSync),
      });
    }
    return out;
  });

  const hasAnyReleaseSync = computed(
    () =>
      pendingReleaseGroups().some((g) => Boolean(g.releaseSync && g.releaseSync.channels.length > 0)) ||
      syncedReleaseProjects().length > 0,
  );

  const totalBehindChannels = computed(() => {
    let total = 0;
    for (const g of pendingReleaseGroups()) {
      total += g.syncOverview.behindChannelCount;
    }
    return total;
  });

  const archivedReleasesOnly = computed(() => releasePartition().archivedReleases);

  // 3. Historical Archive: unified chronological timeline (newest first) of archived R-xxx + routine/exempt C-xxx
  const routineArchivedCards = computed<TaskCardRecord[]>(() =>
    allCards()
      .filter((c) => c.status === "archived" && !c.releaseId)
      .slice()
      .sort((a, b) => (b.archivedAt ?? b.updatedAt) - (a.archivedAt ?? a.updatedAt)),
  );

  const chronologicalArchiveEntries = computed(() =>
    buildChronologicalArchiveEntries(archivedReleasesOnly(), routineArchivedCards()),
  );

  const archiveProjectGroups = computed(() =>
    groupArchiveEntriesByProject(chronologicalArchiveEntries()),
  );

  // Per-project historical-only release entries (shown inside Level-1 overview when no active pending/sync rows exist)
  const historicalOnlyReleaseProjects = computed(() => {
    const seen = new Set<string>();
    const out: Array<{
      projectId: string;
      project: Project | null;
      releasedCount: number;
    }> = [];
    for (const rel of allReleasedOnly()) {
      if (!isReleaseRelevantRelease(rel)) continue;
      if (seen.has(rel.projectId)) continue;
      const proj = projectById().get(rel.projectId) ?? null;
      if (!isProjectEligibleForReleaseSection(proj)) continue;
      seen.add(rel.projectId);
      const releasedCount = allReleasedOnly().filter(
        (r) => r.projectId === rel.projectId && isReleaseRelevantRelease(r),
      ).length;
      out.push({
        projectId: rel.projectId,
        project: proj,
        releasedCount,
      });
    }
    return out;
  });

  const isArchiveGroupedByProject = computed(() => !activeFilterProjectId());

  const totalArchiveCount = computed(() => chronologicalArchiveEntries().length);

  // Local UI expansion, batch-merge selection, Todo composer/batch-start & release states
  const expandedCardId = signal<string | null>(null);
  const expandedEngCardIds = signal<Record<string, boolean>>({});
  const selectedMergeCardIds = signal<string[]>([]);
  const mergingCardIds = signal<Record<string, boolean>>({});
  const batchMergeProgress = signal<{ done: number; total: number } | null>(null);
  const mergeErrorMsg = signal<string | null>(null);
  const selectedTodoCardIds = signal<string[]>([]);
  const startingTodoCardIds = signal<Record<string, boolean>>({});
  const batchStartProgress = signal<{ done: number; total: number } | null>(null);
  const todoComposerOpen = signal(false);
  const todoMoreOpen = signal(false);
  const todoDraftProjectId = signal<string | null>(null);
  const todoDraftTitle = signal("");
  const todoDraftSpec = signal("");
  const todoDraftChecklist = signal("");
  const todoDraftIsolation = signal<"auto" | "worktree" | "direct">("auto");
  const creatingTodo = signal(false);
  const editingTodoCardId = signal<string | null>(null);
  const editTodoTitle = signal("");
  const editTodoSpec = signal("");
  const editTodoChecklist = signal("");
  const savingTodoCardId = signal<string | null>(null);
  const activeProjectExpanded = signal<Record<string, boolean>>({});
  const archiveProjectExpanded = signal<Record<string, boolean>>({});
  const archiveOpen = signal(false);
  const expandedReleaseIds = signal<Record<string, boolean>>({});
  const releasingProjectIds = signal<Record<string, boolean>>({});
  const releasingLabelsByProj = signal<Record<string, string[]>>({});
  const selectedProfilesByPicker = signal<Record<string, string[]>>({});
  const archivingReleaseIds = signal<Record<string, boolean>>({});
  const packagingProjectIds = computed(() => collectPackagingProjectIds(store.releases()));
  const exemptingCardIds = signal<Record<string, boolean>>({});
  const releaseFeedbackByProj = signal<Record<string, { ok: boolean; msg: string }>>({});
  const otherReleasePickerId = signal<string | null>(null);
  const otherReleaseTriggerRefs = new Map<string, ViewRef>();
  const syncedDrawerOpen = signal(false);

  const packagingItemsForProject = (projectId: string): ActiveReleaseMarqueeItem[] =>
    collectProjectPackagingItems(
      scopedReleases(),
      projectId,
      releasingLabelsByProj()[projectId],
    );

  const activeReleaseAgentForProject = (projectId: string): ReleaseRecord | null => {
    const match = scopedReleases()
      .filter((r) => r.projectId === projectId && r.status === "packaging" && Boolean(r.releaseAgentId))
      .sort((a, b) => a.seq - b.seq)[0];
    return match ?? null;
  };

  const togglePickerProfileSelection = (pickerKey: string, profileId: string) => {
    selectedProfilesByPicker.update((cur) => {
      const prev = cur[pickerKey] ?? [];
      const exists = prev.includes(profileId);
      const next = exists ? prev.filter((id) => id !== profileId) : [...prev, profileId];
      return { ...cur, [pickerKey]: next };
    });
  };

  const clearPickerSelection = (pickerKey: string) => {
    selectedProfilesByPicker.update((cur) => {
      if (!(pickerKey in cur)) return cur;
      const next = { ...cur };
      delete next[pickerKey];
      return next;
    });
  };

  const visibleReleaseFeedbackEntries = computed(() => {
    const pidFilter = activeFilterProjectId();
    return Object.entries(releaseFeedbackByProj())
      .filter(([projectId]) => !pidFilter || projectId === pidFilter)
      .map(([projectId, fb]) => ({ projectId, ...fb }));
  });

  const toggleCard = (id: string) =>
    expandedCardId.update((cur) => (cur === id ? null : id));
  const toggleEng = (id: string) =>
    expandedEngCardIds.update((cur) => ({ ...cur, [id]: !cur[id] }));
  const toggleReleasePkg = (id: string) => {
    expandedReleaseIds.update((cur) => ({ ...cur, [id]: !cur[id] }));
  };

  const selectedActiveMergeCards = computed(() => {
    const selectedSet = new Set(selectedMergeCardIds());
    if (selectedSet.size === 0) return [];
    const projMap = projectById();
    return activeCards().filter(
      (c) => selectedSet.has(c.id) && canTaskCardMergeToMain(c, projMap.get(c.projectId) ?? null),
    );
  });

  const startableTodoCards = computed(() => collectStartableTodoCards(activeCards()));

  const selectedStartableTodoCards = computed(() => {
    const selectedSet = new Set(selectedTodoCardIds());
    if (selectedSet.size === 0) return [];
    return startableTodoCards().filter((c) => selectedSet.has(c.id));
  });

  const resolvedTodoComposerProjectId = computed<string | null>(() => {
    const filtered = activeFilterProjectId();
    if (filtered) return filtered;
    const explicit = todoDraftProjectId();
    const list = sortedFilterProjects();
    if (explicit && list.some((p) => p.id === explicit)) return explicit;
    const activeSel = store.activeProjectId();
    if (activeSel && list.some((p) => p.id === activeSel)) return activeSel;
    return list[0]?.id ?? null;
  });

  const toggleCardMergeSelect = (cardId: string) => {
    selectedTodoCardIds.set([]);
    selectedMergeCardIds.update((cur) =>
      cur.includes(cardId) ? cur.filter((id) => id !== cardId) : [...cur, cardId],
    );
  };

  const clearMergeSelection = () => {
    selectedMergeCardIds.set([]);
  };

  const toggleTodoCardSelect = (cardId: string) => {
    selectedMergeCardIds.set([]);
    selectedTodoCardIds.update((cur) =>
      cur.includes(cardId) ? cur.filter((id) => id !== cardId) : [...cur, cardId],
    );
  };

  const clearTodoSelection = () => {
    selectedTodoCardIds.set([]);
  };

  const openTodoComposer = (projectId?: string | null) => {
    if (projectId) todoDraftProjectId.set(projectId);
    mergeErrorMsg.set(null);
    todoMoreOpen.set(false);
    todoComposerOpen.set(true);
  };

  const closeTodoComposer = () => {
    todoComposerOpen.set(false);
    todoMoreOpen.set(false);
    todoDraftTitle.set("");
    todoDraftSpec.set("");
    todoDraftChecklist.set("");
    todoDraftIsolation.set("auto");
  };

  const handleCreateTodo = async () => {
    if (creatingTodo()) return;
    const projectId = resolvedTodoComposerProjectId();
    const title = todoDraftTitle().trim();
    if (!projectId || !title) return;
    creatingTodo.set(true);
    mergeErrorMsg.set(null);
    try {
      const spec = todoDraftSpec().trim();
      const checklist = parseTodoChecklistInput(todoDraftChecklist());
      const iso = todoDraftIsolation();
      await store.createTodoTaskCard({
        projectId,
        title,
        ...(spec ? { goalSummary: spec.split(/\r?\n/)[0]?.slice(0, 120) ?? null, specMd: spec } : {}),
        ...(checklist.length > 0 ? { checklist } : {}),
        ...(iso !== "auto" ? { isolationMode: iso } : {}),
      });
      closeTodoComposer();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      mergeErrorMsg.set(t(store.locale(), "briefingV2.todoCreateFailed", { msg }));
    } finally {
      creatingTodo.set(false);
    }
  };

  const beginEditTodoCard = (card: TaskCardRecord) => {
    expandedCardId.set(card.id);
    editingTodoCardId.set(card.id);
    editTodoTitle.set(card.title);
    editTodoSpec.set(card.specMd ?? card.goalSummary ?? "");
    editTodoChecklist.set(card.items.map((it) => it.title).join("; "));
  };

  const cancelEditTodoCard = () => {
    editingTodoCardId.set(null);
  };

  const handleSaveEditTodoCard = async (card: TaskCardRecord) => {
    if (savingTodoCardId()) return;
    const title = editTodoTitle().trim();
    if (!title) return;
    savingTodoCardId.set(card.id);
    mergeErrorMsg.set(null);
    try {
      const spec = editTodoSpec().trim();
      const checklist = parseTodoChecklistInput(editTodoChecklist());
      await store.updateTodoTaskCard({
        cardId: card.id,
        title,
        goalSummary: spec ? (spec.split(/\r?\n/)[0]?.slice(0, 120) ?? null) : null,
        specMd: spec || null,
        checklist,
      });
      editingTodoCardId.set(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      mergeErrorMsg.set(msg);
    } finally {
      savingTodoCardId.set(null);
    }
  };

  const handleDiscardTodoCard = async (card: TaskCardRecord) => {
    if (startingTodoCardIds()[card.id]) return;
    mergeErrorMsg.set(null);
    try {
      await store.discardTodoTaskCard(card.id);
      selectedTodoCardIds.update((cur) => cur.filter((id) => id !== card.id));
      if (editingTodoCardId() === card.id) editingTodoCardId.set(null);
      if (expandedCardId() === card.id) expandedCardId.set(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      mergeErrorMsg.set(msg);
    }
  };

  const handleStartSingleTodo = async (card: TaskCardRecord) => {
    if (!canTaskCardStartTodo(card)) return;
    if (startingTodoCardIds()[card.id] || batchStartProgress() !== null) return;
    mergeErrorMsg.set(null);
    startingTodoCardIds.update((cur) => ({ ...cur, [card.id]: true }));
    try {
      await store.startTodoTaskCard({ cardId: card.id });
      selectedTodoCardIds.update((cur) => cur.filter((id) => id !== card.id));
      if (editingTodoCardId() === card.id) editingTodoCardId.set(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      mergeErrorMsg.set(
        t(store.locale(), "briefingV2.todoStartFailed", { code: card.code, msg }),
      );
    } finally {
      startingTodoCardIds.update((cur) => ({ ...cur, [card.id]: false }));
    }
  };

  const handleStartTodoCards = async (rawCards: TaskCardRecord[]) => {
    if (batchStartProgress() !== null) return;
    const targets = collectStartableTodoCards(rawCards);
    if (targets.length === 0) return;
    if (targets.length === 1) {
      await handleStartSingleTodo(targets[0]!);
      return;
    }
    mergeErrorMsg.set(null);
    batchStartProgress.set({ done: 0, total: targets.length });
    for (const c of targets) {
      startingTodoCardIds.update((cur) => ({ ...cur, [c.id]: true }));
    }
    try {
      const res = await store.startTodoTaskCards({
        cardIds: targets.map((c) => c.id),
      });
      const startedSet = new Set(res.started.map((s) => s.card.id));
      selectedTodoCardIds.update((cur) => cur.filter((id) => !startedSet.has(id)));
      batchStartProgress.set({ done: res.started.length, total: targets.length });
      if (res.failed.length > 0) {
        mergeErrorMsg.set(
          res.failed
            .map((f) =>
              t(store.locale(), "briefingV2.todoStartFailed", { code: f.code, msg: f.error }),
            )
            .join(" · "),
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      mergeErrorMsg.set(msg);
    } finally {
      for (const c of targets) {
        startingTodoCardIds.update((cur) => ({ ...cur, [c.id]: false }));
      }
      batchStartProgress.set(null);
    }
  };

  const handleMergeCards = async (
    rawCards: TaskCardRecord[],
    options?: { keepWarm?: boolean },
  ) => {
    if (batchMergeProgress() !== null) return;
    const projMap = projectById();
    const seenAgents = new Set<string>();
    const targets: TaskCardRecord[] = [];
    for (const c of rawCards) {
      if (!canTaskCardMergeToMain(c, projMap.get(c.projectId) ?? null)) continue;
      if (!c.subAgentId || seenAgents.has(c.subAgentId)) continue;
      seenAgents.add(c.subAgentId);
      targets.push(c);
    }
    if (targets.length === 0) return;

    mergeErrorMsg.set(null);
    batchMergeProgress.set({ done: 0, total: targets.length });
    const failures: string[] = [];
    let completed = 0;

    try {
      for (const card of targets) {
        mergingCardIds.update((cur) => ({ ...cur, [card.id]: true }));
        try {
          const res = await store.mergeSubAgentWorktree(card.projectId, card.subAgentId!, {
            cardId: card.id,
            ...(options?.keepWarm !== undefined ? { keepWarm: options.keepWarm } : {}),
          });
          if (res.merged) {
            selectedMergeCardIds.update((cur) => cur.filter((id) => id !== card.id));
          } else {
            failures.push(
              t(store.locale(), "briefingV2.mergeFailed", {
                code: card.code,
                msg: res.errorDetail || "Merge failed",
              }),
            );
          }
        } catch (err) {
          failures.push(
            t(store.locale(), "briefingV2.mergeFailed", {
              code: card.code,
              msg: err instanceof Error ? err.message : String(err),
            }),
          );
        } finally {
          mergingCardIds.update((cur) => ({ ...cur, [card.id]: false }));
          completed += 1;
          batchMergeProgress.set({ done: completed, total: targets.length });
        }
      }
      if (failures.length > 0) {
        mergeErrorMsg.set(failures.join(" · "));
      }
    } finally {
      batchMergeProgress.set(null);
    }
  };

  const openCardDiff = (card: TaskCardRecord) => {
    const sealedCommitSha =
      !ACTIVE_CARD_STATUSES.has(card.status) && card.mergedCommit
        ? card.mergedCommit
        : null;
    if (card.subAgentId) {
      store.selectSubAgent(card.projectId, card.subAgentId);
      store.showDiffView(sealedCommitSha);
    } else if (sealedCommitSha) {
      store.showDiffView(sealedCommitSha);
    } else {
      store.selectProjectWorkspace(card.projectId);
    }
  };

  const openCardChat = (card: TaskCardRecord) => {
    if (card.subAgentId) {
      store.selectSubAgent(card.projectId, card.subAgentId);
      store.centerTab.set("chat");
    } else {
      store.selectProjectWorkspace(card.projectId);
    }
  };

  /**
   * Non-switching `@C-xxx` direct Worker dispatch: keeps the center pane on ANNA's console
   * and binds a temporary routing capsule above the main composer (0 ANNA orchestrator tokens).
   */
  const bindDirectCardRoute = (card: TaskCardRecord, mode: "steer" | "rework") => {
    if (!card.subAgentId) return;
    const proj = projectById().get(card.projectId) ?? null;
    const ag = proj?.agents.find((a) => a.id === card.subAgentId) ?? null;
    store.setAnnaRouteTarget({
      kind: "subagent",
      projectId: card.projectId,
      botName: proj?.name || card.projectId,
      subAgentId: card.subAgentId,
      workerCode: card.workerCode || ag?.code || "WORKER",
      cardId: card.id,
      cardCode: card.code,
      cardTitle: card.title,
      mode,
    });
    focusChatComposer();
  };

  const isCardSlotRecyclable = (card: TaskCardRecord, proj: Project | null): boolean => {
    if (!card.subAgentId || !proj) return false;
    const ag = proj.agents.find((a) => a.id === card.subAgentId);
    if (!ag || ag.archived || ag.discarded || ag.status === "running") return false;
    return (
      card.status === "waiting" ||
      card.status === "merged_unreleased" ||
      card.status === "released" ||
      card.status === "archived"
    );
  };

  const openReleaseAgentChat = (rel: ReleaseRecord) => {
    if (rel.releaseAgentId) {
      store.selectSubAgent(rel.projectId, rel.releaseAgentId);
      store.centerTab.set("chat");
    } else {
      store.selectProjectWorkspace(rel.projectId);
    }
  };

  const handleExemptCard = async (card: TaskCardRecord, channels?: string[]) => {
    if (exemptingCardIds()[card.id]) return;
    exemptingCardIds.update((cur) => ({ ...cur, [card.id]: true }));
    try {
      await store.archiveExemptTaskCard(card.id, undefined, channels);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      releaseFeedbackByProj.update((cur) => ({
        ...cur,
        [card.projectId]: {
          ok: false,
          msg: t(store.locale(), "briefingV2.exemptArchiveFailed", { code: card.code, msg }),
        },
      }));
    } finally {
      exemptingCardIds.update((cur) => ({ ...cur, [card.id]: false }));
    }
  };

  const handleConfirmCreativeCard = async (card: TaskCardRecord) => {
    if (exemptingCardIds()[card.id]) return;
    exemptingCardIds.update((cur) => ({ ...cur, [card.id]: true }));
    try {
      await store.confirmTaskCardDelivery(card.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      mergeErrorMsg.set(
        t(store.locale(), "briefingV2.creativeConfirmFailed", { code: card.code, msg }),
      );
    } finally {
      exemptingCardIds.update((cur) => ({ ...cur, [card.id]: false }));
    }
  };

  const handleArchiveRelease = async (rel: ReleaseRecord) => {
    if (archivingReleaseIds()[rel.id]) return;
    archivingReleaseIds.update((cur) => ({ ...cur, [rel.id]: true }));
    try {
      await store.archiveProjectRelease(rel.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      releaseFeedbackByProj.update((cur) => ({
        ...cur,
        [rel.projectId]: {
          ok: false,
          msg: t(store.locale(), "briefingV2.archiveFailed", { code: rel.code, msg }),
        },
      }));
    } finally {
      archivingReleaseIds.update((cur) => ({ ...cur, [rel.id]: false }));
    }
  };

  const handleConfirmRelease = async (
    projectId: string,
    channels?: string[],
    profileId?: string,
    profileIds?: string[],
  ) => {
    otherReleasePickerId.set(null);
    if (resolveReleaseButtonState(projectId, releasingProjectIds(), packagingProjectIds()).busy) {
      return;
    }
    const cleanProfileIds = Array.from(
      new Set((profileIds ?? (profileId ? [profileId] : [])).map((id) => id.trim()).filter(Boolean)),
    );
    const proj = projectById().get(projectId) ?? null;
    const effective = resolveEffectiveUiReleaseProfiles(proj);
    const optimisticLabels = cleanProfileIds
      .map((pid) => effective.find((p) => p.id === pid)?.name ?? pid)
      .filter(Boolean);
    releasingProjectIds.update((cur) => ({ ...cur, [projectId]: true }));
    if (optimisticLabels.length > 0) {
      releasingLabelsByProj.update((cur) => ({ ...cur, [projectId]: optimisticLabels }));
    }
    releaseFeedbackByProj.update((cur) => {
      const next = { ...cur };
      delete next[projectId];
      return next;
    });
    try {
      const res = await store.confirmProjectRelease({
        projectId,
        ...(channels && channels.length > 0 ? { channels } : {}),
        ...(cleanProfileIds.length > 1
          ? { profileIds: cleanProfileIds }
          : cleanProfileIds.length === 1
            ? { profileId: cleanProfileIds[0] }
            : {}),
      });
      if (res.release.status === "failed") {
        releaseFeedbackByProj.update((cur) => ({
          ...cur,
          [projectId]: {
            ok: false,
            msg:
              res.release.errorMessage ||
              t(store.locale(), "briefingV2.releaseValidationFailed", { code: res.release.code }),
          },
        }));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      releaseFeedbackByProj.update((cur) => ({
        ...cur,
        [projectId]: { ok: false, msg },
      }));
    } finally {
      releasingProjectIds.update((cur) => ({ ...cur, [projectId]: false }));
      releasingLabelsByProj.update((cur) => {
        if (!(projectId in cur)) return cur;
        const next = { ...cur };
        delete next[projectId];
        return next;
      });
    }
  };

  const sectionCardStyle = () => ({
    backgroundColor: chrome().cardBg,
    borderWidth: 1,
    borderColor: chrome().borderColor,
    borderRadius: chrome().radius,
    boxShadow: chrome().cardShadow,
    paddingHorizontal: BRIEFING_SECTION_CARD_PAD_X,
    paddingVertical: 10,
    gap: 8,
  });

  const renderProjectBadge = (
    projAcc: () => Project | null,
    fallbackIdAcc: () => string,
    opts?: { inline?: boolean; muted?: boolean },
  ) => {
    const logoUrl = () => {
      const p = projAcc();
      return p ? resolveProjectAvatarLogoUrl(p) : null;
    };
    const accent = () => {
      const p = projAcc();
      return p
        ? resolveProjectAccent(p.accentIndex, props.themeMode()).color
        : props.palette().textMuted;
    };
    return (
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: BRIEFING_ICON_GAP,
          ...(opts?.inline ? { flexShrink: 1, minWidth: 0 } : { flex: 1, minWidth: 0 }),
        }}
      >
        <View
          testID={`briefing-v2-proj-icon-${fallbackIdAcc()}`}
          style={{
            width: BRIEFING_ICON_SLOT_W,
            height: BRIEFING_ICON_SLOT_W,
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
                  width: 7,
                  height: 7,
                  borderRadius: props.palette().radius.pill,
                  backgroundColor: accent(),
                }}
              />
            }
          >
            <Image
              src={logoUrl()!}
              style={{
                width: BRIEFING_ICON_SLOT_W,
                height: BRIEFING_ICON_SLOT_W,
                borderRadius: props.palette().radius.sm > 0 ? 2 : 0,
                objectFit: "cover",
                flexShrink: 0,
              }}
            />
          </If>
        </View>
        <Text
          testID={`briefing-v2-proj-name-${fallbackIdAcc()}`}
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(12),
            fontWeight: opts?.muted ? "500" : "600",
            color: opts?.muted ? props.palette().textSecondary : props.palette().textPrimary,
            numberOfLines: 1,
            flexShrink: 1,
          }}
        >
          {projAcc()?.name || fallbackIdAcc()}
        </Text>
      </View>
    );
  };

  const resolveCardErrorInfo = (card: TaskCardRecord) => {
    const linked = card.subAgentId ? subAgentById().get(card.subAgentId) ?? null : null;
    const isCardFailed = card.status === "failed";
    const hasLinkedErr = Boolean(
      linked &&
        ACTIVE_CARD_STATUSES.has(card.status) &&
        card.status !== "running" &&
        hasUnclearedWorkerError(linked),
    );
    if (!isCardFailed && !hasLinkedErr) return null;
    const category = linked?.lastError?.category ?? linked?.lastErrorCategory ?? "process_error";
    const code = linked?.lastError?.code ?? null;
    const badge = resolveWorkerErrorBadgeLabel(category, code, store.locale());
    const summary =
      (linked ? resolveWorkerErrorSummary(linked) : "") ||
      (card.feedbackMd ?? "").replace(/\s+/g, " ").trim().slice(0, 140) ||
      badge;
    const recoveryHint =
      linked?.lastError?.recoveryHint ?? linked?.lastErrorRecoveryHint ?? null;
    return {
      badge,
      summary,
      recoveryHint,
      tooltip:
        summary && summary !== badge
          ? t(store.locale(), "briefingV2.errorTooltip", { badge, summary })
          : badge,
    };
  };

  const renderCardStatusIcon = (cardAcc: () => TaskCardRecord) => {
    const status = () => cardAcc().status;
    const errInfo = () => resolveCardErrorInfo(cardAcc());
    return (
      <View
        testID={`briefing-v2-card-status-slot-${cardAcc().id}`}
        style={{ width: BRIEFING_ICON_SLOT_W, alignItems: "center", justifyContent: "center", flexShrink: 0 }}
      >
        <If when={status() === "running"}>
          <AnnaSpinner
            size={11}
            color={props.palette().mode === "dark" ? "#ECEFF4" : "#2E3440"}
            testID={`briefing-v2-spinner-${cardAcc().id}`}
          />
        </If>
        <If when={status() !== "running" && Boolean(errInfo())}>
          <View
            testID={`briefing-v2-status-failed-${cardAcc().id}`}
            style={{ width: 13, height: 13, alignItems: "center", justifyContent: "center" }}
          >
            <SolarIcon name="danger-triangle" size={12} color={props.palette().redText} />
            <BriefingHintTooltip
              palette={props.palette}
              text={() => errInfo()?.tooltip ?? t(store.locale(), "briefingV2.executionError")}
            />
          </View>
        </If>
        <If when={status() === "blocked" && !errInfo()}>
          <View testID={`briefing-v2-status-blocked-${cardAcc().id}`}>
            <SolarIcon name="clock" size={12} color={props.palette().amberText} />
          </View>
        </If>
        <If when={status() === "review" && !errInfo()}>
          <View
            testID={`briefing-v2-status-review-${cardAcc().id}`}
            style={{
              width: 8,
              height: 8,
              borderRadius: props.palette().radius.pill,
              backgroundColor: props.palette().amber,
            }}
          />
        </If>
        <If when={status() === "waiting" && !errInfo()}>
          <View testID={`briefing-v2-status-waiting-${cardAcc().id}`}>
            <SolarIcon name="circle-outline" size={11} color={props.palette().textFaint} />
          </View>
        </If>
        <If when={status() === "todo" && !errInfo()}>
          <View testID={`briefing-v2-status-todo-${cardAcc().id}`}>
            <SolarIcon name="square-outline" size={11} color={props.palette().accentText} />
          </View>
        </If>
        <If
          when={
            status() !== "running" &&
            !errInfo() &&
            status() !== "blocked" &&
            status() !== "review" &&
            status() !== "waiting" &&
            status() !== "todo"
          }
        >
          <SolarIcon name="check-circle" size={12} color={props.palette().greenText} />
        </If>
      </View>
    );
  };

  const renderRoundCard = (
    cardAcc: () => TaskCardRecord,
    opts?: { compactArchive?: boolean; pendingRelease?: boolean; cardTestID?: string; showProjectTag?: boolean },
  ) => {
    const card = () => cardAcc();
    const isExpanded = () => expandedCardId() === card().id;
    const isEngExpanded = () => Boolean(expandedEngCardIds()[card().id]);
    const prog = () => cardProgress(card());
    const fromCard = () => {
      const fid = card().fromCardId;
      return fid ? cardById().get(fid) ?? null : null;
    };
    const errInfo = () => resolveCardErrorInfo(card());
    const diffAction = () => resolveTaskCardDiffAction(card(), store.settings().diffStatDisplay);
    const diffActionStats = (): DiffLineStats | null => {
      const act = diffAction();
      return act.kind === "stats" ? act.stats : null;
    };
    const releasedBadges = () => {
      if (!opts?.pendingRelease) return [];
      const proj = projectById().get(card().projectId) ?? null;
      const mergedChannels: Array<{ id: string; name?: string | null; aliases?: readonly string[] | null }> = [];
      const seen = new Set<string>();
      for (const ch of proj?.releaseSync?.channels ?? []) {
        const key = normalizeChannelId(ch.id);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const prof = proj?.releaseProfiles?.find((p) => normalizeChannelId(p.id) === key);
        mergedChannels.push({
          id: ch.id,
          name: ch.name || prof?.name || null,
          aliases: prof?.aliases ?? null,
        });
      }
      for (const prof of resolveEffectiveUiReleaseProfiles(proj)) {
        const key = normalizeChannelId(prof.id);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        mergedChannels.push({
          id: prof.id,
          name: prof.name,
          aliases: "aliases" in prof ? prof.aliases ?? null : null,
        });
      }
      return resolveCardReleasedChannelBadges(card(), mergedChannels, store.locale());
    };

    const isActiveRoundCard = !opts?.pendingRelease && !opts?.compactArchive;
    const isTodo = () => isTodoTaskCard(card());
    const isCreative = () =>
      !isTodo() &&
      isCreativeDeliveryCard(card(), projectById().get(card().projectId) ?? null);
    const creativeOutputs = () =>
      isCreative() ? collectCreativeCardOutputs(card(), store.deliverables()) : [];
    const isDiffStatsMode = () => store.settings().diffStatDisplay !== "hidden";
    const canSelectMerge = () =>
      isActiveRoundCard &&
      !isTodo() &&
      !isCreative() &&
      canTaskCardMergeToMain(card(), projectById().get(card().projectId) ?? null);
    const isMergeSelected = () => selectedMergeCardIds().includes(card().id);
    const isCardMerging = () => Boolean(mergingCardIds()[card().id]);
    const isSelectChecked = () => canSelectMerge() && isMergeSelected();
    const isSelectDisabled = () =>
      !canSelectMerge() || isCardMerging() || batchMergeProgress() !== null;
    const isTodoStarting = () => Boolean(startingTodoCardIds()[card().id]);
    const isTodoSelected = () => selectedTodoCardIds().includes(card().id);
    const isTodoSelectDisabled = () =>
      !canTaskCardStartTodo(card()) || isTodoStarting() || batchStartProgress() !== null;

    const handleCardContextMenu = (e: ContextMenuEvent) => {
      const target = card();
      if (isTodoTaskCard(target)) {
        const todoItems: ContextMenuEntry[] = [
          {
            testID: `ctx-briefing-v2-start-todo-${target.id}`,
            label: startingTodoCardIds()[target.id]
              ? t(store.locale(), "briefingV2.startingTodo")
              : t(store.locale(), "briefingV2.startTodoNow"),
            icon: "play" as const,
            disabled: Boolean(startingTodoCardIds()[target.id]) || batchStartProgress() !== null,
            onSelect: () => {
              void handleStartSingleTodo(target);
            },
          },
          {
            testID: `ctx-briefing-v2-edit-todo-${target.id}`,
            label: t(store.locale(), "briefingV2.todoEdit"),
            icon: "edit" as const,
            disabled: Boolean(startingTodoCardIds()[target.id]),
            onSelect: () => beginEditTodoCard(target),
          },
          { type: "separator", id: `sep-todo-${target.id}` },
          {
            testID: `ctx-briefing-v2-discard-todo-${target.id}`,
            label: t(store.locale(), "briefingV2.todoDiscard"),
            icon: "trash" as const,
            disabled: Boolean(startingTodoCardIds()[target.id]),
            onSelect: () => {
              void handleDiscardTodoCard(target);
            },
          },
        ];
        openContextMenu(todoItems, { x: e.pagePosition.x, y: e.pagePosition.y });
        return;
      }
      const proj = projectById().get(target.projectId) ?? null;
      const creativeTarget = isCreativeDeliveryCard(target, proj);
      const items: ContextMenuEntry[] = [];

      if (creativeTarget) {
        if (!opts?.pendingRelease && !opts?.compactArchive) {
          if (target.subAgentId && target.status === "running") {
            items.push(
              {
                testID: `ctx-briefing-v2-steer-${target.id}`,
                label: t(store.locale(), "briefingV2.steerWorker"),
                icon: "forward" as const,
                onSelect: () => bindDirectCardRoute(target, "steer"),
              },
              {
                testID: `ctx-briefing-v2-pause-${target.id}`,
                label: t(store.locale(), "briefingV2.pauseWorker"),
                icon: "clock" as const,
                onSelect: () => store.pauseSubAgent(target.projectId, target.subAgentId!),
              },
              {
                testID: `ctx-briefing-v2-stop-${target.id}`,
                label: t(store.locale(), "briefingV2.stopWorker"),
                icon: "stop" as const,
                onSelect: () => store.stopSubAgent(target.projectId, target.subAgentId!),
              },
            );
          }
          if (target.subAgentId && target.status === "review") {
            items.push({
              testID: `ctx-briefing-v2-rework-${target.id}`,
              label: t(store.locale(), "briefingV2.reworkCard"),
              icon: "refresh" as const,
              onSelect: () => bindDirectCardRoute(target, "rework"),
            });
          }
          items.push({
            testID: `ctx-briefing-v2-creative-confirm-${target.id}`,
            label: exemptingCardIds()[target.id]
              ? t(store.locale(), "briefingV2.archiving")
              : t(store.locale(), "briefingV2.creativeConfirmArchive"),
            icon: "check-circle" as const,
            disabled: target.status === "running" || Boolean(exemptingCardIds()[target.id]),
            onSelect: () => {
              void handleConfirmCreativeCard(target);
            },
          });
        }
        if (target.subAgentId) {
          items.push({
            testID: `ctx-briefing-v2-chat-${target.id}`,
            label: !opts?.compactArchive
              ? t(store.locale(), "briefingV2.creativeContinueAdjust")
              : t(store.locale(), "briefingV2.viewSession"),
            icon: "chat" as const,
            onSelect: () => openCardChat(target),
          });
        }
        if (isCardSlotRecyclable(target, proj)) {
          items.push({
            testID: `ctx-briefing-v2-recycle-slot-${target.id}`,
            label: t(store.locale(), "briefingV2.recycleSlot"),
            icon: "archive" as const,
            onSelect: () => store.archiveSubAgent(target.projectId, target.subAgentId!),
          });
        }
        if (items.length > 0) {
          openContextMenu(items, { x: e.pagePosition.x, y: e.pagePosition.y });
        }
        return;
      }

      const linkedReview = findActiveVisualReviewSessionForCard(
        store.visualReviewSessions(),
        target,
      );
      if (linkedReview) {
        items.push({
          testID: `ctx-briefing-v2-visual-review-${target.id}`,
          label: t(store.locale(), "briefingV2.openVisualReview"),
          icon: "pin" as const,
          onSelect: () => {
            void openCardVisualReview(target, linkedReview);
          },
        });
      }

      if (!opts?.pendingRelease && !opts?.compactArchive && target.subAgentId) {
        if (target.status === "running") {
          items.push(
            {
              testID: `ctx-briefing-v2-steer-${target.id}`,
              label: t(store.locale(), "briefingV2.steerWorker"),
              icon: "forward" as const,
              onSelect: () => bindDirectCardRoute(target, "steer"),
            },
            {
              testID: `ctx-briefing-v2-pause-${target.id}`,
              label: t(store.locale(), "briefingV2.pauseWorker"),
              icon: "clock" as const,
              onSelect: () => store.pauseSubAgent(target.projectId, target.subAgentId!),
            },
            {
              testID: `ctx-briefing-v2-stop-${target.id}`,
              label: t(store.locale(), "briefingV2.stopWorker"),
              icon: "stop" as const,
              onSelect: () => store.stopSubAgent(target.projectId, target.subAgentId!),
            },
          );
        } else if (target.status === "review") {
          items.push({
            testID: `ctx-briefing-v2-rework-${target.id}`,
            label: t(store.locale(), "briefingV2.reworkCard"),
            icon: "refresh" as const,
            onSelect: () => bindDirectCardRoute(target, "rework"),
          });
        } else if (target.status === "waiting") {
          items.push({
            testID: `ctx-briefing-v2-steer-${target.id}`,
            label: t(store.locale(), "briefingV2.steerWorker"),
            icon: "forward" as const,
            onSelect: () => bindDirectCardRoute(target, "steer"),
          });
        }
      }

      if (!opts?.pendingRelease && !opts?.compactArchive && isTaskCardWorktreeCandidate(target, proj)) {
        const mergeReady =
          canTaskCardMergeToMain(target, proj) &&
          !mergingCardIds()[target.id] &&
          batchMergeProgress() === null;
        items.push(
          {
            testID: `ctx-briefing-v2-merge-${target.id}`,
            label: t(store.locale(), "briefingV2.mergeToMain"),
            icon: "fork" as const,
            disabled: !mergeReady,
            onSelect: () => {
              void handleMergeCards([target]);
            },
          },
          {
            testID: `ctx-briefing-v2-merge-recycle-${target.id}`,
            label: t(store.locale(), "briefingV2.mergeAndRecycle"),
            icon: "archive" as const,
            disabled: !mergeReady,
            onSelect: () => {
              void handleMergeCards([target], { keepWarm: false });
            },
          },
        );
      }

      if (isCardSlotRecyclable(target, proj)) {
        items.push({
          testID: `ctx-briefing-v2-recycle-slot-${target.id}`,
          label: t(store.locale(), "briefingV2.recycleSlot"),
          icon: "archive" as const,
          onSelect: () => store.archiveSubAgent(target.projectId, target.subAgentId!),
        });
      }

      items.push(
        {
          testID: `ctx-briefing-v2-diff-${target.id}`,
          label: t(store.locale(), "briefingV2.viewCodeChanges"),
          icon: "diff" as const,
          onSelect: () => openCardDiff(target),
        },
        {
          testID: `ctx-briefing-v2-chat-${target.id}`,
          label: t(store.locale(), "briefingV2.viewSession"),
          icon: "chat" as const,
          onSelect: () => openCardChat(target),
        },
      );

      if (opts?.pendingRelease) {
        const syncChannels = proj?.releaseSync?.channels ?? [];
        const formalForCov =
          syncChannels.length > 0
            ? syncChannels.map((c) => ({ id: c.id }))
            : target.affectedChannels.map((id) => ({ id }));
        const cov = computeCardChannelCoverage(target, formalForCov);
        const hasMultiPartial =
          formalForCov.length > 1 && cov.remaining.length > 0 && target.affectedChannels.length > 0;
        const remainingLabels = cov.remaining.map(
          (id) => syncChannels.find((c) => c.id.toLowerCase() === id)?.name ?? id,
        );
        items.push({ type: "separator", id: `sep-exempt-${target.id}` });
        if (hasMultiPartial) {
          items.push({
            testID: `ctx-briefing-v2-exempt-remaining-${target.id}`,
            label: t(store.locale(), "briefingV2.exemptRemainingChannels", {
              channels: remainingLabels.join(", "),
            }),
            icon: "archive" as const,
            disabled: Boolean(exemptingCardIds()[target.id]),
            onSelect: () => {
              void handleExemptCard(target, cov.remaining);
            },
          });
        }
        items.push({
          testID: `ctx-briefing-v2-exempt-${target.id}`,
          label: exemptingCardIds()[target.id]
            ? t(store.locale(), "briefingV2.archiving")
            : hasMultiPartial
              ? t(store.locale(), "briefingV2.exemptAllChannels")
              : t(store.locale(), "briefingV2.exemptArchive"),
          icon: "folder" as const,
          disabled: Boolean(exemptingCardIds()[target.id]),
          onSelect: () => {
            void handleExemptCard(target);
          },
        });
      }

      openContextMenu(items, { x: e.pagePosition.x, y: e.pagePosition.y });
    };

    return (
      <View
        testID={opts?.cardTestID ?? `briefing-v2-card-${card().id}`}
        onContextMenu={handleCardContextMenu}
        style={{
          marginHorizontal: -BRIEFING_HOVER_OUTSET_X,
          borderRadius: isExpanded() ? 0 : props.palette().radius.sm,
          backgroundColor: "transparent",
          borderTopWidth: 1,
          borderBottomWidth: 1,
          borderTopColor: isExpanded() ? props.palette().lineSubtle : "transparent",
          borderBottomColor: isExpanded() ? props.palette().lineSubtle : "transparent",
        }}
      >
        {/* Single-Line Header Row: [状态图标] [C-xxx] 标题 ── [m/n] [WORKER] [diff图标] [chat图标] [chevron] */}
        <View
          hoverStyle={{ backgroundColor: isExpanded() ? "transparent" : props.palette().bgHover }}
          style={{
            ...HOVER_TRANSITION,
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            paddingLeft: BRIEFING_HOVER_OUTSET_X,
            paddingRight: isActiveRoundCard && (!isCreative() || isTodo())
              ? BRIEFING_HOVER_OUTSET_X - BRIEFING_CHECKBOX_VISUAL_INSET
              : BRIEFING_HOVER_OUTSET_X,
            paddingVertical: 3,
            borderRadius: Math.max(0, props.palette().radius.sm - 1),
          }}
        >
          <View
            role="button"
            testID={`briefing-v2-card-row-${card().id}`}
            accessibilityState={{ expanded: isExpanded() }}
            onPress={() => toggleCard(card().id)}
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 6,
              flex: 1,
              minWidth: 0,
              paddingVertical: 2,
              cursor: "pointer",
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
              {renderCardStatusIcon(card)}
              <If when={Boolean(opts?.showProjectTag && projectById().get(card().projectId)?.name)}>
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(10.5),
                    fontWeight: "600",
                    color: props.palette().textMuted,
                    flexShrink: 0,
                  }}
                >
                  {projectById().get(card().projectId)!.name}
                </Text>
              </If>
              <Text
                testID={`briefing-v2-card-code-${card().id}`}
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(10.5),
                  fontWeight: "700",
                  color: props.palette().accentText,
                  flexShrink: 0,
                  numberOfLines: 1,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {card().code}
              </Text>
              <Text
                testID={`briefing-v2-card-title-${card().id}`}
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  fontWeight:
                    card().status === "running" ||
                    card().status === "blocked" ||
                    Boolean(errInfo())
                      ? "600"
                      : "500",
                  color: errInfo()
                    ? props.palette().redText
                    : card().status === "waiting"
                      ? props.palette().textSecondary
                      : opts?.compactArchive
                        ? props.palette().textSecondary
                        : props.palette().textPrimary,
                  numberOfLines: 1,
                  flex: 1,
                  minWidth: 0,
                }}
              >
                {card().title}
              </Text>
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 0 }}>
              <If when={releasedBadges().length > 0}>
                <View
                  testID={`briefing-v2-card-released-badges-${card().id}`}
                  style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}
                >
                  <Each of={releasedBadges()} key={(b) => b.channelId}>
                    {(badgeAcc) => {
                      const badge = () => badgeAcc();
                      const isRel = () => badge().kind === "released";
                      return (
                        <View
                          testID={`briefing-v2-card-released-ch-${card().id}-${badge().channelId}`}
                          style={{
                            ...statusBadgeBoxStyle(
                              props.palette(),
                              isRel() ? "success" : "neutral",
                              { compact: true },
                            ),
                            gap: 2,
                          }}
                        >
                          <If when={isRel()}>
                            <SolarIcon
                              name="check"
                              size={9}
                              color={props.palette().greenText}
                            />
                          </If>
                          <Text
                            style={statusBadgeTextStyle(
                              props.palette(),
                              isRel() ? "success" : "neutral",
                              { compact: true },
                            )}
                          >
                            {isRel()
                              ? badge().label
                              : t(store.locale(), "briefingV2.cardChannelSkipped", {
                                  channel: badge().label,
                                })}
                          </Text>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </If>
              <If when={prog().total > 0}>
                <View
                  testID={`briefing-v2-card-progress-${card().id}`}
                  style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 0 }}
                >
                  <SolarIcon
                    name="check-square"
                    size={12}
                    color={
                      prog().done === prog().total && prog().total > 0
                        ? props.palette().greenText
                        : props.palette().textMuted
                    }
                  />
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(10.5),
                      color:
                        prog().done === prog().total && prog().total > 0
                          ? props.palette().greenText
                          : props.palette().textMuted,
                      fontVariant: ["tabular-nums"],
                    }}
                  >
                    {`${prog().done}/${prog().total}`}
                  </Text>
                </View>
              </If>
              <If when={isTodo()}>
                <View
                  testID={`briefing-v2-card-todo-badge-${card().id}`}
                  style={statusBadgeBoxStyle(props.palette(), "accent", { compact: true })}
                >
                  <Text
                    style={statusBadgeTextStyle(props.palette(), "accent", { compact: true })}
                  >
                    {card().plannedRoleId || t(store.locale(), "briefingV2.todoBadge")}
                  </Text>
                </View>
              </If>
              <If when={!isTodo() && Boolean(card().workerCode)}>
                <Text
                  testID={`briefing-v2-card-worker-${card().id}`}
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(10.5),
                    fontWeight: "600",
                    color: props.palette().accentText,
                    flexShrink: 0,
                  }}
                >
                  {card().workerCode}
                </Text>
              </If>
            </View>
          </View>

          {/* C-214: Direct one-click Visual Review launcher when this C-xxx card has an active linked preview proxy */}
          <If
            when={
              !opts?.compactArchive
                ? findActiveVisualReviewSessionForCard(store.visualReviewSessions(), card())
                : null
            }
          >
            {(vrAcc) => (
              <View
                role="button"
                testID={`briefing-v2-card-visual-review-${card().id}`}
                accessibilityLabel={t(store.locale(), "briefingV2.openVisualReview")}
                onPress={() => void openCardVisualReview(card(), vrAcc())}
                hoverStyle={{ backgroundColor: props.palette().bgActive }}
                style={{
                  ...HOVER_TRANSITION,
                  height: 20,
                  paddingHorizontal: 6,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 3,
                  borderRadius: props.palette().radius.sm,
                  borderWidth: 1,
                  borderColor: props.palette().accentBar,
                  backgroundColor: props.palette().accentTint,
                  cursor: "pointer",
                  flexShrink: 0,
                }}
              >
                <SolarIcon name="pin" size={10} color={props.palette().accentText} />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(10),
                    fontWeight: "600",
                    color: props.palette().accentText,
                    numberOfLines: 1,
                  }}
                >
                  {t(store.locale(), "briefingV2.openVisualReview")}
                </Text>
                <BriefingHintTooltip
                  palette={props.palette}
                  text={() =>
                    t(store.locale(), "briefingV2.openVisualReviewTooltip", {
                      title: vrAcc().title,
                    })
                  }
                />
              </View>
            )}
          </If>

          {/* Todo C-card top bar actions: single-card one-click Start + right-aligned multi-select checkbox */}
          <If when={isActiveRoundCard && isTodo()}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 0 }}>
              <View
                role="button"
                testID={`briefing-v2-card-start-todo-${card().id}`}
                accessibilityState={{
                  disabled: isTodoStarting() || batchStartProgress() !== null,
                  busy: isTodoStarting(),
                }}
                onPress={() => {
                  if (isTodoStarting() || batchStartProgress() !== null) return;
                  void handleStartSingleTodo(card());
                }}
                hoverStyle={
                  isTodoStarting() || batchStartProgress() !== null
                    ? undefined
                    : { backgroundColor: props.palette().structuralActionHoverBg }
                }
                style={{
                  ...HOVER_TRANSITION,
                  ...structuralActionButtonStyle(props.palette(), {
                    compact: true,
                    disabled: isTodoStarting() || batchStartProgress() !== null,
                    paddingHorizontal: 7,
                    paddingVertical: 0,
                  }),
                  height: 20,
                  gap: 3,
                  flexShrink: 0,
                }}
              >
                <If
                  when={isTodoStarting()}
                  else={
                    <SolarIcon
                      name="play"
                      size={9}
                      color={props.palette().structuralActionFg}
                    />
                  }
                >
                  <AnnaSpinner size={9} color={props.palette().structuralActionFg} />
                </If>
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(10),
                    fontWeight: "700",
                    color: props.palette().structuralActionFg,
                    numberOfLines: 1,
                  }}
                >
                  {isTodoStarting()
                    ? t(store.locale(), "briefingV2.startingTodo")
                    : t(store.locale(), "briefingV2.startTodo")}
                </Text>
              </View>
              <View
                role="checkbox"
                testID={`briefing-v2-card-select-todo-${card().id}`}
                accessibilityLabel={t(store.locale(), "briefingV2.selectForBatchStart")}
                accessibilityState={{
                  checked: isTodoSelected(),
                  disabled: isTodoSelectDisabled(),
                }}
                onPress={() => {
                  if (isTodoSelectDisabled()) return;
                  toggleTodoCardSelect(card().id);
                }}
                hoverStyle={
                  isTodoSelectDisabled()
                    ? undefined
                    : { backgroundColor: props.palette().bgHover }
                }
                style={{
                  ...HOVER_TRANSITION,
                  width: BRIEFING_CHECKBOX_HIT_W,
                  height: BRIEFING_CHECKBOX_HIT_W,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: props.palette().radius.sm,
                  backgroundColor: isTodoSelected() ? props.palette().bgHover : "transparent",
                  opacity: isTodoSelectDisabled() ? 0.35 : 1,
                  cursor: isTodoSelectDisabled() ? "default" : "pointer",
                  flexShrink: 0,
                }}
              >
                <SolarIcon
                  name={isTodoSelected() ? "check-square" : "square-outline"}
                  size={BRIEFING_CHECKBOX_ICON_SIZE}
                  color={
                    isTodoSelected()
                      ? props.palette().accentText
                      : props.palette().textFaint
                  }
                />
                <BriefingHintTooltip
                  palette={props.palette}
                  text={() => t(store.locale(), "briefingV2.selectForBatchStart")}
                />
              </View>
            </View>
          </If>

          {/* C-131: Card top bar keeps only status dot, card title, checklist progress, Worker code, and right-side multi-select checkbox □ (engineering track only; Diff ± moved down to ⚙ 工程信息 bar) */}
          <If when={isActiveRoundCard && !isTodo() && !isCreative()}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 0 }}>
              <View
                role="checkbox"
                testID={`briefing-v2-card-select-${card().id}`}
                accessibilityLabel={t(store.locale(), "briefingV2.selectForBatchMerge")}
                accessibilityState={{
                  checked: isSelectChecked(),
                  disabled: isSelectDisabled(),
                }}
                onPress={() => {
                  if (isSelectDisabled()) return;
                  toggleCardMergeSelect(card().id);
                }}
                hoverStyle={
                  isSelectDisabled()
                    ? undefined
                    : { backgroundColor: props.palette().bgHover }
                }
                style={{
                  ...HOVER_TRANSITION,
                  width: BRIEFING_CHECKBOX_HIT_W,
                  height: BRIEFING_CHECKBOX_HIT_W,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: props.palette().radius.sm,
                  backgroundColor: isSelectChecked() ? props.palette().bgHover : "transparent",
                  opacity: canSelectMerge() || isCardMerging() ? 1 : 0.32,
                  cursor: isSelectDisabled() ? "default" : "pointer",
                  flexShrink: 0,
                }}
              >
                <If
                  when={isCardMerging()}
                  else={
                    <SolarIcon
                      name={isSelectChecked() ? "check-square" : "square-outline"}
                      size={BRIEFING_CHECKBOX_ICON_SIZE}
                      color={
                        isSelectChecked()
                          ? props.palette().textSecondary
                          : props.palette().textFaint
                      }
                    />
                  }
                >
                  <AnnaSpinner
                    size={10}
                    color={props.palette().textMuted}
                  />
                </If>
                <If when={canSelectMerge()}>
                  <BriefingHintTooltip
                    palette={props.palette}
                    text={() => t(store.locale(), "briefingV2.selectForBatchMerge")}
                  />
                </If>
              </View>
            </View>
          </If>
        </View>

        {/* Expanded Area with first-expand pre-measured smooth height glide (zero first-frame hard-cut!) */}
        <MeasuredReveal
          open={isExpanded}
          testID={`briefing-v2-card-reveal-${card().id}`}
        >
          <View
            testID={`briefing-v2-card-detail-${card().id}`}
            style={{
              paddingLeft: BRIEFING_HOVER_OUTSET_X + BRIEFING_PROJECT_NAME_ALIGN_X,
              paddingRight: BRIEFING_HOVER_OUTSET_X,
              paddingTop: 4,
              paddingBottom: 8,
              gap: 7,
            }}
          >
            {/* Weak lineage badge: ← C-xxx */}
            <If when={Boolean(fromCard())}>
              <Text
                testID={`briefing-v2-card-lineage-${card().id}`}
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(10.5),
                  color: props.palette().textFaint,
                }}
              >
                {`← ${fromCard()!.code} ${fromCard()!.title}`}
              </Text>
            </If>

            {/* Structured Error Detail Callout (replaces top-right popup; never shown while running) */}
            <If when={card().status !== "running" && Boolean(errInfo())}>
              <View
                testID={`briefing-v2-card-error-detail-${card().id}`}
                style={{
                  borderRadius: props.palette().radius.sm,
                  borderWidth: 1,
                  borderColor: props.palette().redText,
                  backgroundColor: props.palette().redTint,
                  paddingHorizontal: 8,
                  paddingVertical: 6,
                  gap: 3,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                  <SolarIcon name="danger-triangle" size={12} color={props.palette().redText} />
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(10.5),
                      fontWeight: "700",
                      color: props.palette().redText,
                    }}
                  >
                    {errInfo()?.badge ?? t(store.locale(), "briefingV2.executionError")}
                  </Text>
                </View>
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    lineHeight: lh(15),
                    color: props.palette().textPrimary,
                  }}
                >
                  {errInfo()?.summary ?? ""}
                </Text>
                <If when={Boolean(errInfo()?.recoveryHint)}>
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(10.5),
                      color: props.palette().textSecondary,
                    }}
                  >
                    {errInfo()?.recoveryHint ?? ""}
                  </Text>
                </If>
              </View>
            </If>

            {/* Todo C-card expanded spec Markdown, inline editor & quick actions */}
            <If when={isTodo()}>
              <If
                when={editingTodoCardId() === card().id}
                else={
                  <View style={{ gap: 7 }}>
                    <If when={Boolean((card().specMd ?? card().goalSummary ?? "").trim())}>
                      <View
                        testID={`briefing-v2-card-todo-spec-${card().id}`}
                        style={{
                          backgroundColor: chrome().chipBg,
                          borderRadius: props.palette().radius.sm,
                          paddingHorizontal: 8,
                          paddingVertical: 6,
                          gap: 4,
                        }}
                      >
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(10),
                            fontWeight: "700",
                            color: props.palette().textMuted,
                          }}
                        >
                          {t(store.locale(), "briefingV2.todoSpecLabel")}
                        </Text>
                        <MarkdownMessage
                          markdown={() => (card().specMd ?? card().goalSummary ?? "").trim()}
                          store={store}
                          palette={props.palette}
                          themeMode={props.themeMode}
                          locale={() => store.locale()}
                          surface="compact"
                          basePath={() => projectById().get(card().projectId)?.path}
                          sourceProjectId={() => card().projectId}
                        />
                      </View>
                    </If>
                  </View>
                }
              >
                <View
                  testID={`briefing-v2-todo-edit-form-${card().id}`}
                  style={{
                    backgroundColor: chrome().chipBg,
                    borderWidth: 1,
                    borderColor: props.palette().lineDefault,
                    borderRadius: props.palette().radius.sm,
                    padding: 8,
                    gap: 6,
                  }}
                >
                  <View
                    style={{
                      backgroundColor: props.palette().bgInput,
                      borderWidth: 1,
                      borderColor: props.palette().lineSubtle,
                      borderRadius: props.palette().radius.sm,
                      paddingHorizontal: 7,
                      paddingVertical: 4,
                    }}
                  >
                    <Input
                      testID={`briefing-v2-todo-edit-title-${card().id}`}
                      value={editTodoTitle()}
                      placeholder={t(store.locale(), "briefingV2.todoTitlePlaceholder")}
                      onChange={(e) => editTodoTitle.set(e.value)}
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(11.5),
                        color: props.palette().textPrimary,
                      }}
                    />
                  </View>
                  <View
                    style={{
                      backgroundColor: props.palette().bgInput,
                      borderWidth: 1,
                      borderColor: props.palette().lineSubtle,
                      borderRadius: props.palette().radius.sm,
                      paddingHorizontal: 7,
                      paddingVertical: 4,
                    }}
                  >
                    <Input
                      testID={`briefing-v2-todo-edit-spec-${card().id}`}
                      value={editTodoSpec()}
                      placeholder={t(store.locale(), "briefingV2.todoSpecPlaceholder")}
                      onChange={(e) => editTodoSpec.set(e.value)}
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(11),
                        color: props.palette().textPrimary,
                      }}
                    />
                  </View>
                  <View
                    style={{
                      backgroundColor: props.palette().bgInput,
                      borderWidth: 1,
                      borderColor: props.palette().lineSubtle,
                      borderRadius: props.palette().radius.sm,
                      paddingHorizontal: 7,
                      paddingVertical: 4,
                    }}
                  >
                    <Input
                      testID={`briefing-v2-todo-edit-checklist-${card().id}`}
                      value={editTodoChecklist()}
                      placeholder={t(store.locale(), "briefingV2.todoChecklistPlaceholder")}
                      onChange={(e) => editTodoChecklist.set(e.value)}
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(11),
                        color: props.palette().textPrimary,
                      }}
                    />
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6 }}>
                    <View
                      role="button"
                      testID={`briefing-v2-todo-edit-cancel-${card().id}`}
                      onPress={cancelEditTodoCard}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={{
                        ...HOVER_TRANSITION,
                        height: 24,
                        paddingHorizontal: 8,
                        alignItems: "center",
                        justifyContent: "center",
                        borderRadius: props.palette().radius.sm,
                        borderWidth: 1,
                        borderColor: props.palette().lineSubtle,
                        cursor: "pointer",
                      }}
                    >
                      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().textSecondary }}>
                        {t(store.locale(), "briefingV2.todoCancel")}
                      </Text>
                    </View>
                    <View
                      role="button"
                      testID={`briefing-v2-todo-edit-save-${card().id}`}
                      accessibilityState={{
                        disabled: !editTodoTitle().trim() || savingTodoCardId() === card().id,
                      }}
                      onPress={() => {
                        if (!editTodoTitle().trim() || savingTodoCardId() === card().id) return;
                        void handleSaveEditTodoCard(card());
                      }}
                      style={{
                        ...HOVER_TRANSITION,
                        ...structuralActionButtonStyle(props.palette(), {
                          compact: true,
                          disabled: !editTodoTitle().trim() || savingTodoCardId() === card().id,
                        }),
                        height: 24,
                        paddingHorizontal: 10,
                      }}
                    >
                      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), fontWeight: "700", color: props.palette().structuralActionFg }}>
                        {t(store.locale(), "briefingV2.todoSave")}
                      </Text>
                    </View>
                  </View>
                </View>
              </If>
            </If>

            {/* Structured Checkbox list (flat display with trailing short commit SHA) */}
            <If when={card().items.length > 0}>
              <View testID={`briefing-v2-card-items-${card().id}`} style={{ gap: 4 }}>
                <Each of={card().items} key={(it) => it.id}>
                  {(itemAccessor) => {
                    const it = () => itemAccessor();
                    return (
                      <View
                        testID={`briefing-v2-chk-row-${card().id}-${it().id}`}
                        style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}
                      >
                        <View
                          testID={`briefing-v2-chk-icon-${card().id}-${it().id}`}
                          style={{
                            width: 14,
                            height: lh(16),
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                          }}
                        >
                          <SolarIcon
                            name={it().checked ? "check-square" : "square-outline"}
                            size={14}
                            color={
                              it().checked
                                ? props.palette().greenText
                                : props.palette().textMuted
                            }
                          />
                        </View>
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(11.5),
                            color: it().checked
                              ? props.palette().textSecondary
                              : props.palette().textPrimary,
                            lineHeight: lh(16),
                            flex: 1,
                            minWidth: 0,
                          }}
                        >
                          {it().title}
                        </Text>
                        <If when={Boolean(it().commitSha && it().commitSha!.trim())}>
                          <View
                            testID={`briefing-v2-chk-sha-${card().id}-${it().id}`}
                            style={{
                              ...statusBadgeBoxStyle(props.palette(), "neutral", { compact: true }),
                              marginTop: 1,
                            }}
                          >
                            <Text
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(9.5),
                                color: props.palette().textMuted,
                              }}
                            >
                              {it().commitSha!.slice(0, 7)}
                            </Text>
                          </View>
                        </If>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </If>

            {/* Unified round-end feedback (hidden while running or on normal code cards; kept for non-code/research & failed/blocked) */}
            <If when={card().status !== "running" && shouldShowTaskCardFeedback(card())}>
              <View
                testID={`briefing-v2-card-feedback-${card().id}`}
                style={{
                  backgroundColor: chrome().chipBg,
                  borderRadius: props.palette().radius.sm,
                  paddingHorizontal: 8,
                  paddingVertical: 6,
                  gap: 4,
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(10),
                    fontWeight: "700",
                    color: props.palette().textMuted,
                  }}
                >
                  {t(store.locale(), "briefingV2.feedback")}
                </Text>
                <View testID={`briefing-v2-card-feedback-md-${card().id}`}>
                  <MarkdownMessage
                    markdown={() => card().feedbackMd!.trim()}
                    store={store}
                    palette={props.palette}
                    themeMode={props.themeMode}
                    locale={() => store.locale()}
                    surface="compact"
                    basePath={() => projectById().get(card().projectId)?.path}
                    sourceProjectId={() => card().projectId}
                    sourceAgentId={() => card().subAgentId ?? undefined}
                  />
                </View>
              </View>
            </If>

            {/* Todo C-card action bar (Start Now / Edit / Discard) */}
            <If when={isTodo() && editingTodoCardId() !== card().id}>
              <View
                testID={`briefing-v2-card-todo-actions-${card().id}`}
                style={{
                  borderTopWidth: 1,
                  borderTopColor: props.palette().lineSubtle,
                  paddingTop: 6,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 6,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <View
                    role="button"
                    testID={`briefing-v2-card-detail-start-${card().id}`}
                    accessibilityState={{ disabled: isTodoStarting() || batchStartProgress() !== null }}
                    onPress={() => {
                      if (isTodoStarting() || batchStartProgress() !== null) return;
                      void handleStartSingleTodo(card());
                    }}
                    hoverStyle={
                      isTodoStarting() || batchStartProgress() !== null
                        ? undefined
                        : { backgroundColor: props.palette().structuralActionHoverBg }
                    }
                    style={{
                      ...HOVER_TRANSITION,
                      ...structuralActionButtonStyle(props.palette(), {
                        compact: true,
                        disabled: isTodoStarting() || batchStartProgress() !== null,
                      }),
                      height: 24,
                      paddingHorizontal: 9,
                      gap: 4,
                    }}
                  >
                    <SolarIcon name="play" size={10} color={props.palette().structuralActionFg} />
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(10.5),
                        fontWeight: "600",
                        color: props.palette().structuralActionFg,
                      }}
                    >
                      {isTodoStarting()
                        ? t(store.locale(), "briefingV2.startingTodo")
                        : t(store.locale(), "briefingV2.startTodoNow")}
                    </Text>
                  </View>
                  <View
                    role="button"
                    testID={`briefing-v2-card-todo-edit-${card().id}`}
                    onPress={() => beginEditTodoCard(card())}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={{
                      ...HOVER_TRANSITION,
                      height: 24,
                      paddingHorizontal: 8,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      borderRadius: props.palette().radius.sm,
                      borderWidth: 1,
                      borderColor: props.palette().lineDefault,
                      cursor: "pointer",
                    }}
                  >
                    <SolarIcon name="edit" size={11} color={props.palette().textSecondary} />
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(10.5),
                        fontWeight: "500",
                        color: props.palette().textSecondary,
                      }}
                    >
                      {t(store.locale(), "briefingV2.todoEdit")}
                    </Text>
                  </View>
                </View>
                <View
                  role="button"
                  testID={`briefing-v2-card-todo-discard-${card().id}`}
                  onPress={() => void handleDiscardTodoCard(card())}
                  hoverStyle={{ backgroundColor: props.palette().redTint }}
                  style={{
                    ...HOVER_TRANSITION,
                    height: 24,
                    paddingHorizontal: 7,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    borderRadius: props.palette().radius.sm,
                    cursor: "pointer",
                  }}
                >
                  <SolarIcon name="trash" size={11} color={props.palette().redText} />
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(10.5),
                      color: props.palette().redText,
                    }}
                  >
                    {t(store.locale(), "briefingV2.todoDiscard")}
                  </Text>
                </View>
              </View>
            </If>

            {/* Lower Area: Engineering Track keeps default-collapsed ⚙ 工程信息 + Diff ±; Creative/General Track & Todo cards hide engineering chrome */}
            <If when={!isCreative() && !isTodo()}>
              <View
                testID={`briefing-v2-card-eng-bar-${card().id}`}
                style={{
                  borderTopWidth: 1,
                  borderTopColor: props.palette().lineSubtle,
                  paddingTop: 5,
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
                  testID={`briefing-v2-card-eng-toggle-${card().id}`}
                  accessibilityState={{ expanded: isEngExpanded() }}
                  onPress={() => toggleEng(card().id)}
                  hoverStyle={{ opacity: 0.85 }}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 6,
                    cursor: "pointer",
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 0 }}>
                    <SolarIcon name="settings" size={12} color={props.palette().textFaint} />
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(10.5),
                        color: props.palette().textFaint,
                      }}
                    >
                      {t(store.locale(), "briefingV2.engineeringInfo")}
                    </Text>
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
                    <If when={card().affectedChannels.length > 0}>
                      <Each of={card().affectedChannels} key={(ch) => ch}>
                        {(chAcc) => (
                          <View
                            style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}
                          >
                            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(9.5), color: props.palette().textMuted }}>
                              {chAcc()}
                            </Text>
                          </View>
                        )}
                      </Each>
                    </If>
                  </View>
                </View>

                <If when={diffAction().kind !== "none"}>
                  <View
                    testID={`briefing-v2-diff-slot-${card().id}`}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "flex-end",
                      height: 22,
                      flexShrink: 0,
                    }}
                  >
                    <If
                      when={diffActionStats()}
                      else={
                        <View
                          role="button"
                          testID={`briefing-v2-open-diff-${card().id}`}
                          accessibilityLabel={t(store.locale(), "briefingV2.viewDiff")}
                          onPress={() => openCardDiff(card())}
                          hoverStyle={{ backgroundColor: props.palette().bgActive }}
                          style={{
                            ...HOVER_TRANSITION,
                            width: 22,
                            height: 22,
                            alignItems: "center",
                            justifyContent: "center",
                            borderRadius: props.palette().radius.sm,
                            cursor: "pointer",
                          }}
                        >
                          <View testID={`briefing-v2-open-diff-icon-${card().id}`}>
                            <SolarIcon name="diff" size={12} color={props.palette().textMuted} />
                          </View>
                          <BriefingHintTooltip
                            palette={props.palette}
                            text={() => t(store.locale(), "briefingV2.viewDiff")}
                          />
                        </View>
                      }
                    >
                      {(statsAcc) => (
                        <View
                          role="button"
                          testID={`briefing-v2-open-diff-${card().id}`}
                          accessibilityLabel={t(store.locale(), "briefingV2.viewDiff")}
                          onPress={() => openCardDiff(card())}
                          hoverStyle={{ backgroundColor: props.palette().bgActive }}
                          style={{
                            ...HOVER_TRANSITION,
                            height: 22,
                            paddingHorizontal: 5,
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "center",
                            borderRadius: props.palette().radius.sm,
                            cursor: "pointer",
                          }}
                        >
                          <View
                            testID={`briefing-v2-card-diff-stat-${card().id}`}
                            style={{ flexDirection: "row", alignItems: "center", gap: 3 }}
                          >
                            <Text
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(10),
                                color: props.palette().greenText,
                                fontVariant: ["tabular-nums"],
                              }}
                            >
                              {`+${statsAcc().add}`}
                            </Text>
                            <Text
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(10),
                                color: props.palette().redText,
                                fontVariant: ["tabular-nums"],
                              }}
                            >
                              {`-${statsAcc().del}`}
                            </Text>
                          </View>
                          <BriefingHintTooltip
                            palette={props.palette}
                            text={() => t(store.locale(), "briefingV2.viewDiff")}
                          />
                        </View>
                      )}
                    </If>
                  </View>
                </If>
              </View>

              {/* C-269: In-flight running card controls: Steer (0-token direct capsule) + Pause + Stop */}
                <If
                  when={
                    !opts?.pendingRelease &&
                    !opts?.compactArchive &&
                    card().status === "running" &&
                    Boolean(card().subAgentId)
                  }
                >
                  <View
                    testID={`briefing-v2-card-running-actions-${card().id}`}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 5,
                      paddingTop: 6,
                    }}
                  >
                    <View
                      role="button"
                      testID={`briefing-v2-card-steer-${card().id}`}
                      onPress={() => bindDirectCardRoute(card(), "steer")}
                      hoverStyle={{ backgroundColor: props.palette().accentTint }}
                      style={{
                        ...HOVER_TRANSITION,
                        height: 24,
                        paddingHorizontal: 8,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                        borderRadius: props.palette().radius.sm,
                        borderWidth: 1,
                        borderColor: props.palette().accentBar,
                        backgroundColor: props.palette().bgSurface,
                        cursor: "pointer",
                      }}
                    >
                      <SolarIcon name="forward" size={11} color={props.palette().accentText} />
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(10.5),
                          fontWeight: "600",
                          color: props.palette().accentText,
                        }}
                      >
                        {t(store.locale(), "briefingV2.steerWorker")}
                      </Text>
                    </View>
                    <View
                      role="button"
                      testID={`briefing-v2-card-pause-${card().id}`}
                      onPress={() => store.pauseSubAgent(card().projectId, card().subAgentId!)}
                      hoverStyle={{ backgroundColor: props.palette().bgActive }}
                      style={{
                        ...HOVER_TRANSITION,
                        height: 24,
                        paddingHorizontal: 8,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                        borderRadius: props.palette().radius.sm,
                        borderWidth: 1,
                        borderColor: props.palette().lineDefault,
                        backgroundColor: props.palette().bgSurface,
                        cursor: "pointer",
                      }}
                    >
                      <SolarIcon name="clock" size={11} color={props.palette().textSecondary} />
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(10.5),
                          fontWeight: "600",
                          color: props.palette().textPrimary,
                        }}
                      >
                        {t(store.locale(), "briefingV2.pauseWorker")}
                      </Text>
                    </View>
                    <View
                      role="button"
                      testID={`briefing-v2-card-stop-${card().id}`}
                      onPress={() => store.stopSubAgent(card().projectId, card().subAgentId!)}
                      hoverStyle={{ backgroundColor: props.palette().redTint }}
                      style={{
                        ...HOVER_TRANSITION,
                        height: 24,
                        paddingHorizontal: 8,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                        borderRadius: props.palette().radius.sm,
                        borderWidth: 1,
                        borderColor: props.palette().lineDefault,
                        backgroundColor: props.palette().bgSurface,
                        cursor: "pointer",
                      }}
                    >
                      <SolarIcon name="stop" size={11} color={props.palette().redText} />
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(10.5),
                          fontWeight: "600",
                          color: props.palette().redText,
                        }}
                      >
                        {t(store.locale(), "briefingV2.stopWorker")}
                      </Text>
                    </View>
                  </View>
                </If>

                {/* C-165 + C-269: Prominent single-card review CTAs ("Jump to Session", "Rework", "Merge to Main", "Merge & Recycle") */}
                <If
                  when={
                    !opts?.pendingRelease &&
                    !opts?.compactArchive &&
                    card().status === "review" &&
                    (isTaskCardWorktreeCandidate(card(), projectById().get(card().projectId)) ||
                      Boolean(card().subAgentId))
                  }
                >
                  {() => {
                    const isWorktreeReview = () =>
                      isTaskCardWorktreeCandidate(card(), projectById().get(card().projectId));
                    const cardMergeReady = () =>
                      canTaskCardMergeToMain(card(), projectById().get(card().projectId)) &&
                      !mergingCardIds()[card().id] &&
                      batchMergeProgress() === null;
                    const cardMerging = () => Boolean(mergingCardIds()[card().id]);
                    return (
                      <View
                        testID={`briefing-v2-card-review-actions-${card().id}`}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          flexWrap: "wrap",
                          gap: 5,
                          paddingTop: 6,
                        }}
                      >
                        <If when={Boolean(card().subAgentId)}>
                          <View
                            role="button"
                            testID={`briefing-v2-card-rework-${card().id}`}
                            onPress={() => bindDirectCardRoute(card(), "rework")}
                            hoverStyle={{ backgroundColor: props.palette().accentTint }}
                            style={{
                              ...HOVER_TRANSITION,
                              height: 24,
                              paddingHorizontal: 8,
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 4,
                              borderRadius: props.palette().radius.sm,
                              borderWidth: 1,
                              borderColor: props.palette().accentBar,
                              backgroundColor: props.palette().bgSurface,
                              cursor: "pointer",
                            }}
                          >
                            <SolarIcon name="refresh" size={11} color={props.palette().accentText} />
                            <Text
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(10.5),
                                fontWeight: "600",
                                color: props.palette().accentText,
                              }}
                            >
                              {t(store.locale(), "briefingV2.reworkCard")}
                            </Text>
                          </View>
                        </If>
                        <View
                          role="button"
                          testID={`briefing-v2-card-jump-chat-${card().id}`}
                          onPress={() => openCardChat(card())}
                          hoverStyle={{ backgroundColor: props.palette().bgActive }}
                          style={{
                            ...HOVER_TRANSITION,
                            height: 24,
                            paddingHorizontal: 8,
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 4,
                            borderRadius: props.palette().radius.sm,
                            borderWidth: 1,
                            borderColor: props.palette().lineDefault,
                            backgroundColor: props.palette().bgSurface,
                            cursor: "pointer",
                          }}
                        >
                          <SolarIcon name="chat" size={11} color={props.palette().textSecondary} />
                          <Text
                            style={{
                              fontFamily: FONT_SANS,
                              fontSize: fs(10.5),
                              fontWeight: "600",
                              color: props.palette().textPrimary,
                            }}
                          >
                            {t(store.locale(), "briefingV2.jumpToSession")}
                          </Text>
                        </View>
                        <If when={isWorktreeReview()}>
                          <View
                            role="button"
                            testID={`briefing-v2-card-merge-cta-${card().id}`}
                            accessibilityState={{ disabled: !cardMergeReady() }}
                            onPress={() => {
                              if (!cardMergeReady()) return;
                              void handleMergeCards([card()]);
                            }}
                            hoverStyle={
                              cardMergeReady()
                                ? { backgroundColor: props.palette().structuralActionHoverBg }
                                : undefined
                            }
                            style={{
                              ...HOVER_TRANSITION,
                              ...structuralActionButtonStyle(props.palette(), {
                                compact: true,
                                disabled: !cardMergeReady(),
                              }),
                              height: 24,
                              paddingHorizontal: 9,
                              gap: 4,
                            }}
                          >
                            <SolarIcon name="fork" size={11} color={props.palette().structuralActionFg} />
                            <Text
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(10.5),
                                fontWeight: "600",
                                color: props.palette().structuralActionFg,
                              }}
                            >
                              {cardMerging()
                                ? t(store.locale(), "briefingV2.merging")
                                : t(store.locale(), "briefingV2.mergeToMain")}
                            </Text>
                          </View>
                          <View
                            role="button"
                            testID={`briefing-v2-card-merge-recycle-${card().id}`}
                            accessibilityState={{ disabled: !cardMergeReady() }}
                            onPress={() => {
                              if (!cardMergeReady()) return;
                              void handleMergeCards([card()], { keepWarm: false });
                            }}
                            hoverStyle={
                              cardMergeReady()
                                ? { backgroundColor: props.palette().bgActive }
                                : undefined
                            }
                            style={{
                              ...HOVER_TRANSITION,
                              height: 24,
                              paddingHorizontal: 8,
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 4,
                              borderRadius: props.palette().radius.sm,
                              borderWidth: 1,
                              borderColor: props.palette().lineDefault,
                              backgroundColor: props.palette().bgSurface,
                              opacity: cardMergeReady() ? 1 : 0.45,
                              cursor: cardMergeReady() ? "pointer" : "default",
                            }}
                          >
                            <SolarIcon name="archive" size={11} color={props.palette().textSecondary} />
                            <Text
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(10.5),
                                fontWeight: "600",
                                color: props.palette().textPrimary,
                              }}
                            >
                              {t(store.locale(), "briefingV2.mergeAndRecycle")}
                            </Text>
                          </View>
                        </If>
                      </View>
                    );
                  }}
                </If>

                {/* C-269: Idle / waiting or merged warm slot one-click recycle (calls subagent.archive) */}
                <If when={isCardSlotRecyclable(card(), projectById().get(card().projectId) ?? null)}>
                  <View
                    testID={`briefing-v2-card-slot-actions-${card().id}`}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 5,
                      paddingTop: 6,
                    }}
                  >
                    <If when={!opts?.pendingRelease && !opts?.compactArchive && card().status === "waiting"}>
                      <View
                        role="button"
                        testID={`briefing-v2-card-steer-${card().id}`}
                        onPress={() => bindDirectCardRoute(card(), "steer")}
                        hoverStyle={{ backgroundColor: props.palette().accentTint }}
                        style={{
                          ...HOVER_TRANSITION,
                          height: 24,
                          paddingHorizontal: 8,
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          borderRadius: props.palette().radius.sm,
                          borderWidth: 1,
                          borderColor: props.palette().accentBar,
                          backgroundColor: props.palette().bgSurface,
                          cursor: "pointer",
                        }}
                      >
                        <SolarIcon name="forward" size={11} color={props.palette().accentText} />
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(10.5),
                            fontWeight: "600",
                            color: props.palette().accentText,
                          }}
                        >
                          {t(store.locale(), "briefingV2.steerWorker")}
                        </Text>
                      </View>
                    </If>
                    <View
                      role="button"
                      testID={`briefing-v2-card-recycle-slot-${card().id}`}
                      onPress={() => store.archiveSubAgent(card().projectId, card().subAgentId!)}
                      hoverStyle={{ backgroundColor: props.palette().bgActive }}
                      style={{
                        ...HOVER_TRANSITION,
                        height: 24,
                        paddingHorizontal: 8,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                        borderRadius: props.palette().radius.sm,
                        borderWidth: 1,
                        borderColor: props.palette().lineDefault,
                        backgroundColor: props.palette().bgSurface,
                        cursor: "pointer",
                      }}
                    >
                      <SolarIcon name="archive" size={11} color={props.palette().textSecondary} />
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(10.5),
                          fontWeight: "600",
                          color: props.palette().textPrimary,
                        }}
                      >
                        {t(store.locale(), "briefingV2.recycleSlot")}
                      </Text>
                    </View>
                  </View>
                </If>

              <MeasuredReveal open={isEngExpanded}>
                <View
                  testID={`briefing-v2-card-eng-panel-${card().id}`}
                  style={{ paddingTop: 5, gap: 2 }}
                >
                  <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().textMuted }}>
                    {t(store.locale(), "briefingV2.branchLine", {
                      branch:
                        card().branch ||
                        (card().isolationMode === "direct"
                          ? t(store.locale(), "briefingV2.projectRoot")
                          : "—"),
                    })}
                  </Text>
                  <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().textMuted }}>
                    {`SHA: base=${shortSha(card().baseCommit)} · head=${shortSha(card().headCommit)}${card().mergedCommit ? ` · merged=${shortSha(card().mergedCommit)}` : ""}`}
                  </Text>
                  <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().textMuted }}>
                    {t(store.locale(), "briefingV2.modelLine", {
                      model: `${card().cliDriver || "—"}${card().modelId ? ` / ${card().modelId}` : ""}${card().thinking ? ` (${card().thinking})` : ""}`,
                    })}
                  </Text>
                  <If when={Boolean(card().allowedPaths && card().allowedPaths!.length > 0)}>
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(10.5),
                        color: props.palette().textMuted,
                        numberOfLines: 2,
                      }}
                    >
                      {t(store.locale(), "briefingV2.fenceLine", {
                        paths: card().allowedPaths!.join(", "),
                      })}
                    </Text>
                  </If>
                  <If when={Boolean((card().commitEntries && card().commitEntries!.length > 0) || card().commits.length > 0)}>
                    <View
                      testID={`briefing-v2-card-eng-commits-${card().id}`}
                      style={{ gap: 2, paddingTop: 2 }}
                    >
                      <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: props.palette().textFaint }}>
                        {t(store.locale(), "briefingV2.commitTrace")}
                      </Text>
                      <Each
                        of={
                          card().commitEntries && card().commitEntries!.length > 0
                            ? card().commitEntries!
                            : card().commits.map((sha) => ({ sha, subject: "" }))
                        }
                        key={(c) => c.sha}
                      >
                        {(commitAcc) => {
                          const cm = () => commitAcc();
                          return (
                            <Text
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(10),
                                color: props.palette().textMuted,
                                numberOfLines: 1,
                              }}
                            >
                              {cm().subject
                                ? `${cm().sha.slice(0, 7)}  ${cm().subject}`
                                : cm().sha.slice(0, 7)}
                            </Text>
                          );
                        }}
                      </Each>
                    </View>
                  </If>
                </View>
              </MeasuredReveal>
            </View>
            </If>

            {/* Archived Creative Track cards keep clickable deliverable output paths inside expanded detail */}
            <If when={isCreative() && Boolean(opts?.compactArchive) && creativeOutputs().length > 0}>
              <View
                testID={`briefing-v2-creative-outputs-${card().id}`}
                style={{
                  borderTopWidth: 1,
                  borderTopColor: props.palette().lineSubtle,
                  paddingTop: 6,
                  gap: 4,
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(10),
                    color: props.palette().textFaint,
                  }}
                >
                  {t(store.locale(), "briefingV2.creativeOutputs")}
                </Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                  <Each of={creativeOutputs()} key={(o) => o.path}>
                    {(outAcc) => {
                      const entry = () => outAcc();
                      return (
                        <View
                          role="button"
                          testID={`briefing-v2-creative-output-item-${card().id}`}
                          accessibilityLabel={t(store.locale(), "briefingV2.creativeOpenOutput")}
                          onPress={() =>
                            void store.openLocalFilePath(entry().path, undefined, {
                              projectId: card().projectId,
                              subAgentId: card().subAgentId,
                            })
                          }
                          hoverStyle={{ backgroundColor: props.palette().bgActive }}
                          style={{
                            ...HOVER_TRANSITION,
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 4,
                            paddingHorizontal: 7,
                            paddingVertical: 3,
                            borderRadius: props.palette().radius.sm,
                            backgroundColor: chrome().chipBg,
                            borderWidth: 1,
                            borderColor: props.palette().lineSubtle,
                            cursor: "pointer",
                          }}
                        >
                          <SolarIcon name="file-text" size={11} color={props.palette().accentText} />
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(10.5),
                              color: props.palette().textSecondary,
                              numberOfLines: 1,
                            }}
                          >
                            {entry().label}
                          </Text>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </View>
            </If>
          </View>
        </MeasuredReveal>

        {/* Active Creative/General Delivery Track Footer: clickable output paths + direct one-click Accept & Archive / Continue Refining */}
        <If when={isActiveRoundCard && isCreative()}>
          <View
            testID={`briefing-v2-creative-footer-${card().id}`}
            style={{
              paddingHorizontal: 10,
              paddingTop: 2,
              paddingBottom: 7,
              gap: 6,
            }}
          >
            <If when={creativeOutputs().length > 0}>
              <View
                testID={`briefing-v2-creative-outputs-${card().id}`}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 5,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                  <SolarIcon name="folder" size={11} color={props.palette().textFaint} />
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(10),
                      color: props.palette().textFaint,
                    }}
                  >
                    {t(store.locale(), "briefingV2.creativeOutputs")}
                  </Text>
                </View>
                <Each of={creativeOutputs()} key={(o) => o.path}>
                  {(outAcc) => {
                    const entry = () => outAcc();
                    return (
                      <View
                        role="button"
                        testID={`briefing-v2-creative-output-item-${card().id}`}
                        accessibilityLabel={t(store.locale(), "briefingV2.creativeOpenOutput")}
                        onPress={() =>
                          void store.openLocalFilePath(entry().path, undefined, {
                            projectId: card().projectId,
                            subAgentId: card().subAgentId,
                          })
                        }
                        hoverStyle={{ backgroundColor: props.palette().bgActive }}
                        style={{
                          ...HOVER_TRANSITION,
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          paddingHorizontal: 7,
                          paddingVertical: 2,
                          borderRadius: props.palette().radius.sm,
                          backgroundColor: chrome().chipBg,
                          borderWidth: 1,
                          borderColor: props.palette().lineSubtle,
                          cursor: "pointer",
                        }}
                      >
                        <SolarIcon name="file-text" size={11} color={props.palette().accentText} />
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(10.5),
                            color: props.palette().textSecondary,
                            numberOfLines: 1,
                          }}
                        >
                          {entry().label}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </If>

            <View
              testID={`briefing-v2-creative-actions-${card().id}`}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                flexWrap: "wrap",
              }}
            >
              <View
                role="button"
                testID={`briefing-v2-creative-confirm-${card().id}`}
                accessibilityState={{
                  disabled: card().status === "running" || Boolean(exemptingCardIds()[card().id]),
                }}
                onPress={() => {
                  if (card().status === "running" || Boolean(exemptingCardIds()[card().id])) return;
                  void handleConfirmCreativeCard(card());
                }}
                hoverStyle={
                  card().status === "running" || Boolean(exemptingCardIds()[card().id])
                    ? undefined
                    : { opacity: 0.9 }
                }
                style={{
                  ...HOVER_TRANSITION,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 9,
                  paddingVertical: 4,
                  borderRadius: props.palette().radius.sm,
                  backgroundColor: props.palette().greenTint,
                  borderWidth: 1,
                  borderColor: props.palette().greenText,
                  opacity:
                    card().status === "running" || Boolean(exemptingCardIds()[card().id]) ? 0.45 : 1,
                  cursor:
                    card().status === "running" || Boolean(exemptingCardIds()[card().id])
                      ? "default"
                      : "pointer",
                }}
              >
                <SolarIcon name="check-circle" size={12} color={props.palette().greenText} />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    fontWeight: "600",
                    color: props.palette().greenText,
                  }}
                >
                  {exemptingCardIds()[card().id]
                    ? t(store.locale(), "briefingV2.archiving")
                    : t(store.locale(), "briefingV2.creativeConfirmArchive")}
                </Text>
              </View>

              <If when={Boolean(card().subAgentId)}>
                <View
                  role="button"
                  testID={`briefing-v2-creative-continue-${card().id}`}
                  onPress={() => openCardChat(card())}
                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor: "transparent",
                    borderWidth: 1,
                    borderColor: props.palette().lineDefault,
                    cursor: "pointer",
                  }}
                >
                  <SolarIcon name="chat" size={12} color={props.palette().textSecondary} />
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11),
                      fontWeight: "500",
                      color: props.palette().textSecondary,
                    }}
                  >
                    {t(store.locale(), "briefingV2.creativeContinueAdjust")}
                  </Text>
                </View>
              </If>
            </View>
          </View>
        </If>
      </View>
    );
  };

  /** Exact X offset of project name's first character inside section cards (`14px` icon + `6px` gap = `20px`). */
  const PROJECT_NAME_ALIGN_X = BRIEFING_PROJECT_NAME_ALIGN_X;

  const hasMiddleReleaseContent = () =>
    packagingReleases().length > 0 ||
    pendingReleaseGroups().length > 0 ||
    settledResidentReleases().length > 0 ||
    syncedReleaseProjects().length > 0;

  const renderTimelineEntryButton = (
    projectIdAcc: () => string,
    projectNameAcc: () => string,
    opts?: { iconOnly?: boolean },
  ) =>
    opts?.iconOnly ? (
      <View
        role="button"
        testID={`briefing-v2-version-timeline-btn-${projectIdAcc()}`}
        accessibilityLabel={t(store.locale(), "briefingV2.timelineEntryA11y", {
          name: projectNameAcc(),
        })}
        tooltip={
          <BriefingHintTooltip
            palette={props.palette}
            text={() => t(store.locale(), "briefingV2.timelineEntry")}
          />
        }
        onPress={(e) => {
          (e as unknown as { stopPropagation?: () => void })?.stopPropagation?.();
          store.openReleaseTimelineView(projectIdAcc());
        }}
        hoverStyle={{ backgroundColor: props.palette().bgActive }}
        style={{
          ...HOVER_TRANSITION,
          width: 24,
          height: 24,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: props.palette().radius.sm,
          backgroundColor: "transparent",
          cursor: "pointer",
          flexShrink: 0,
        }}
      >
        <SolarIcon name="clock" size={13} color={props.palette().textMuted} />
      </View>
    ) : (
      <View
        role="button"
        testID={`briefing-v2-version-timeline-btn-${projectIdAcc()}`}
        accessibilityLabel={t(store.locale(), "briefingV2.timelineEntryA11y", {
          name: projectNameAcc(),
        })}
        onPress={(e) => {
          (e as unknown as { stopPropagation?: () => void })?.stopPropagation?.();
          store.openReleaseTimelineView(projectIdAcc());
        }}
        hoverStyle={{ backgroundColor: props.palette().bgHover }}
        style={{
          ...HOVER_TRANSITION,
          flexDirection: "row",
          alignItems: "center",
          gap: 2,
          paddingHorizontal: 6,
          paddingVertical: 2,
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
            fontSize: fs(10),
            fontWeight: "600",
            color: props.palette().textSecondary,
            numberOfLines: 1,
          }}
        >
          {t(store.locale(), "briefingV2.timelineEntry")}
        </Text>
        <SolarIcon name="chevron-right" size={9} color={props.palette().textFaint} />
      </View>
    );


  return (
    <View testID="briefing-v2-board" style={{ alignSelf: "stretch", minWidth: 0, gap: 10 }}>
      {/* Optional inline Project Slicer (OverviewPane mounts BriefingProjectSlicer sticky above Scroll instead). */}
      <If when={!props.hideProjectSlicer}>
        <BriefingProjectSlicer
          store={store}
          palette={props.palette}
          projectIdFilter={activeFilterProjectId}
        />
      </If>

      {/* Section A: Active Round Cards */}
      <View testID="briefing-v2-active-section" style={sectionCardStyle()}>
        <View
          testID="briefing-v2-active-header"
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            minHeight: lh(22),
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: BRIEFING_ICON_GAP, flexShrink: 0 }}>
            <View
              testID="briefing-v2-active-header-icon"
              style={{ width: BRIEFING_ICON_SLOT_W, height: 16, alignItems: "center", justifyContent: "center", flexShrink: 0 }}
            >
              <If
                when={activeCards().some((c) => c.status === "running")}
                else={<SolarIcon name="briefing" size={12} color={props.palette().textSecondary} />}
              >
                <AnnaSpinner
                  size={11}
                  color={props.palette().mode === "dark" ? "#ECEFF4" : "#2E3440"}
                />
              </If>
            </View>
            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), lineHeight: lh(16, 12), fontWeight: "700", color: props.palette().textPrimary }}>
              {t(store.locale(), "briefingV2.activeRounds")}
            </Text>
          </View>
          {/* Inline multi-select batch merge / batch start controls replace right count badge with zero height jump */}
          <If
            when={selectedActiveMergeCards().length > 0 || batchMergeProgress() !== null}
            else={
              <If
                when={selectedStartableTodoCards().length > 0 || batchStartProgress() !== null}
                else={
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                    <If when={startableTodoCards().length > 0}>
                      <View
                        role="button"
                        testID="briefing-v2-start-all-todos"
                        onPress={(e) => {
                          (e as unknown as { stopPropagation?: () => void })?.stopPropagation?.();
                          void handleStartTodoCards(startableTodoCards());
                        }}
                        hoverStyle={{ backgroundColor: props.palette().structuralActionHoverBg }}
                        style={{
                          ...HOVER_TRANSITION,
                          ...structuralActionButtonStyle(props.palette(), {
                            compact: true,
                            paddingHorizontal: 8,
                            paddingVertical: 0,
                          }),
                          height: lh(20),
                          gap: 3,
                          flexShrink: 0,
                        }}
                      >
                        <SolarIcon name="play" size={9} color={props.palette().structuralActionFg} />
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(10.5),
                            lineHeight: lh(14, 10.5),
                            fontWeight: "700",
                            color: props.palette().structuralActionFg,
                            numberOfLines: 1,
                          }}
                        >
                          {t(store.locale(), "briefingV2.startAllTodos", {
                            count: startableTodoCards().length,
                          })}
                        </Text>
                      </View>
                    </If>
                    <If when={store.activeProjects().length > 0}>
                      <View
                        role="button"
                        testID="briefing-v2-add-todo-btn"
                        accessibilityLabel={t(store.locale(), "briefingV2.addTodoTooltip")}
                        onPress={(e) => {
                          (e as unknown as { stopPropagation?: () => void })?.stopPropagation?.();
                          if (todoComposerOpen()) closeTodoComposer();
                          else openTodoComposer(activeFilterProjectId());
                        }}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          ...HOVER_TRANSITION,
                          height: lh(20),
                          paddingHorizontal: 6,
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 3,
                          borderRadius: props.palette().radius.sm,
                          borderWidth: 1,
                          borderColor: todoComposerOpen()
                            ? props.palette().accentBar
                            : props.palette().lineSubtle,
                          backgroundColor: todoComposerOpen()
                            ? props.palette().accentTint
                            : "transparent",
                          cursor: "pointer",
                          flexShrink: 0,
                        }}
                      >
                        <SolarIcon
                          name="plus"
                          size={10}
                          color={
                            todoComposerOpen()
                              ? props.palette().accentText
                              : props.palette().textSecondary
                          }
                        />
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(10.5),
                            lineHeight: lh(14, 10.5),
                            fontWeight: "600",
                            color: todoComposerOpen()
                              ? props.palette().accentText
                              : props.palette().textSecondary,
                            numberOfLines: 1,
                          }}
                        >
                          {t(store.locale(), "briefingV2.addTodo")}
                        </Text>
                        <BriefingHintTooltip
                          palette={props.palette}
                          text={() => t(store.locale(), "briefingV2.addTodoTooltip")}
                        />
                      </View>
                    </If>
                    <Text
                      testID="briefing-v2-active-count"
                      style={{ fontFamily: FONT_MONO, fontSize: fs(11), lineHeight: lh(16, 11), color: props.palette().textMuted, fontVariant: ["tabular-nums"] }}
                    >
                      {String(activeCards().length)}
                    </Text>
                  </View>
                }
              >
                <View
                  testID="briefing-v2-batch-start-bar"
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    minWidth: 0,
                    flexShrink: 1,
                  }}
                >
                  <If when={batchStartProgress() === null}>
                    <Text
                      testID="briefing-v2-batch-start-count"
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(10.5),
                        lineHeight: lh(14, 10.5),
                        color: props.palette().textMuted,
                        fontVariant: ["tabular-nums"],
                        numberOfLines: 1,
                      }}
                    >
                      {t(store.locale(), "briefingV2.batchMergeSelected", {
                        count: selectedStartableTodoCards().length,
                      })}
                    </Text>
                    <View
                      role="button"
                      testID="briefing-v2-batch-start-clear"
                      onPress={(e) => {
                        (e as unknown as { stopPropagation?: () => void })?.stopPropagation?.();
                        clearTodoSelection();
                      }}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={{
                        ...HOVER_TRANSITION,
                        height: lh(20),
                        paddingHorizontal: 5,
                        alignItems: "center",
                        justifyContent: "center",
                        borderRadius: props.palette().radius.sm,
                        cursor: "pointer",
                        flexShrink: 0,
                      }}
                    >
                      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), lineHeight: lh(14, 10.5), color: props.palette().textMuted }}>
                        {t(store.locale(), "briefingV2.clearSelection")}
                      </Text>
                    </View>
                  </If>
                  <View
                    role="button"
                    testID="briefing-v2-batch-start-confirm"
                    accessibilityState={{
                      disabled: batchStartProgress() !== null || selectedStartableTodoCards().length === 0,
                      busy: batchStartProgress() !== null,
                    }}
                    onPress={(e) => {
                      (e as unknown as { stopPropagation?: () => void })?.stopPropagation?.();
                      if (batchStartProgress() !== null) return;
                      void handleStartTodoCards(selectedStartableTodoCards());
                    }}
                    hoverStyle={
                      batchStartProgress() !== null
                        ? undefined
                        : { backgroundColor: props.palette().structuralActionHoverBg }
                    }
                    style={{
                      ...structuralActionButtonStyle(props.palette(), {
                        disabled: batchStartProgress() !== null || selectedStartableTodoCards().length === 0,
                        compact: true,
                        paddingHorizontal: 8,
                        paddingVertical: 0,
                      }),
                      height: lh(20),
                      gap: 4,
                    }}
                  >
                    <If
                      when={batchStartProgress() !== null}
                      else={<SolarIcon name="play" size={9} color={props.palette().structuralActionFg} />}
                    >
                      <AnnaSpinner size={9} color={props.palette().structuralActionFg} />
                    </If>
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(10.5),
                        lineHeight: lh(14, 10.5),
                        fontWeight: "700",
                        color: props.palette().structuralActionFg,
                        numberOfLines: 1,
                      }}
                    >
                      {batchStartProgress() !== null
                        ? t(store.locale(), "briefingV2.batchStartRunning", {
                            done: batchStartProgress()!.done,
                            total: batchStartProgress()!.total,
                          })
                        : t(store.locale(), "briefingV2.batchStartConfirm", {
                            count: selectedStartableTodoCards().length,
                          })}
                    </Text>
                  </View>
                </View>
              </If>
            }
          >
            <View
              testID="briefing-v2-batch-merge-bar"
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                minWidth: 0,
                flexShrink: 1,
              }}
            >
              <If when={batchMergeProgress() === null}>
                <Text
                  testID="briefing-v2-batch-merge-count"
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(10.5),
                    lineHeight: lh(14, 10.5),
                    color: props.palette().textMuted,
                    fontVariant: ["tabular-nums"],
                    numberOfLines: 1,
                  }}
                >
                  {t(store.locale(), "briefingV2.batchMergeSelected", {
                    count: selectedActiveMergeCards().length,
                  })}
                </Text>
                <View
                  role="button"
                  testID="briefing-v2-batch-merge-clear"
                  onPress={(e) => {
                    (e as unknown as { stopPropagation?: () => void })?.stopPropagation?.();
                    clearMergeSelection();
                  }}
                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    height: lh(20),
                    paddingHorizontal: 5,
                    alignItems: "center",
                    justifyContent: "center",
                    borderRadius: props.palette().radius.sm,
                    cursor: "pointer",
                    flexShrink: 0,
                  }}
                >
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), lineHeight: lh(14, 10.5), color: props.palette().textMuted }}>
                    {t(store.locale(), "briefingV2.clearSelection")}
                  </Text>
                </View>
              </If>
              <View
                role="button"
                testID="briefing-v2-batch-merge-confirm"
                accessibilityState={{
                  disabled: batchMergeProgress() !== null || selectedActiveMergeCards().length === 0,
                  busy: batchMergeProgress() !== null,
                }}
                onPress={(e) => {
                  (e as unknown as { stopPropagation?: () => void })?.stopPropagation?.();
                  if (batchMergeProgress() !== null) return;
                  void handleMergeCards(selectedActiveMergeCards());
                }}
                hoverStyle={
                  batchMergeProgress() !== null
                    ? undefined
                    : { backgroundColor: props.palette().structuralActionHoverBg }
                }
                style={{
                  ...structuralActionButtonStyle(props.palette(), {
                    disabled: batchMergeProgress() !== null || selectedActiveMergeCards().length === 0,
                    compact: true,
                    paddingHorizontal: 8,
                    paddingVertical: 0,
                  }),
                  height: lh(20),
                }}
              >
                <If when={batchMergeProgress() !== null}>
                  <AnnaSpinner
                    size={9}
                    color={props.palette().structuralActionFg}
                  />
                </If>
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(10.5),
                    lineHeight: lh(14, 10.5),
                    fontWeight: "700",
                    color: props.palette().structuralActionFg,
                    numberOfLines: 1,
                  }}
                >
                  {batchMergeProgress() !== null
                    ? t(store.locale(), "briefingV2.batchMergeRunning", {
                        done: batchMergeProgress()!.done,
                        total: batchMergeProgress()!.total,
                      })
                    : t(store.locale(), "briefingV2.batchMergeConfirm", {
                        count: selectedActiveMergeCards().length,
                      })}
                </Text>
              </View>
            </View>
          </If>
        </View>

        {/* Inline Quick-Add Todo C-card Composer: single-line title + Enter instant save; project/spec/checklist/isolation folded under "⋯ More" */}
        <If when={todoComposerOpen()}>
          <View
            testID="briefing-v2-todo-composer"
            style={{
              backgroundColor: chrome().chipBg,
              borderWidth: 1,
              borderColor: props.palette().lineDefault,
              borderRadius: props.palette().radius.sm,
              padding: 7,
              gap: 6,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <View
                style={{
                  flex: 1,
                  minWidth: 0,
                  backgroundColor: props.palette().bgInput,
                  borderWidth: 1,
                  borderColor: props.palette().lineSubtle,
                  borderRadius: props.palette().radius.sm,
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                }}
              >
                <Input
                  testID="briefing-v2-todo-title-input"
                  value={todoDraftTitle()}
                  placeholder={t(store.locale(), "briefingV2.todoTitlePlaceholder")}
                  submitBehavior="submit"
                  onChange={(e) => todoDraftTitle.set(e.value)}
                  onSubmit={() => {
                    if (creatingTodo() || !todoDraftTitle().trim() || !resolvedTodoComposerProjectId()) return;
                    void handleCreateTodo();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") closeTodoComposer();
                  }}
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11.5),
                    color: props.palette().textPrimary,
                  }}
                />
              </View>
              <View
                role="button"
                testID="briefing-v2-todo-more-toggle"
                accessibilityLabel={t(store.locale(), "briefingV2.todoMoreA11y")}
                accessibilityState={{ expanded: todoMoreOpen() }}
                onPress={() => todoMoreOpen.update((v) => !v)}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  height: 24,
                  paddingHorizontal: 6,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 3,
                  borderRadius: props.palette().radius.sm,
                  borderWidth: 1,
                  borderColor: todoMoreOpen()
                    ? props.palette().lineDefault
                    : props.palette().lineSubtle,
                  backgroundColor: todoMoreOpen()
                    ? props.palette().bgSurface
                    : "transparent",
                  cursor: "pointer",
                  flexShrink: 0,
                }}
              >
                <SolarIcon
                  name="more-horizontal"
                  size={12}
                  color={todoMoreOpen() ? props.palette().textPrimary : props.palette().textMuted}
                />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(10.5),
                    color: todoMoreOpen() ? props.palette().textPrimary : props.palette().textMuted,
                  }}
                >
                  {t(store.locale(), "briefingV2.todoMore")}
                </Text>
              </View>
              <View
                role="button"
                testID="briefing-v2-todo-submit"
                accessibilityState={{
                  disabled: creatingTodo() || !todoDraftTitle().trim() || !resolvedTodoComposerProjectId(),
                }}
                onPress={() => {
                  if (creatingTodo() || !todoDraftTitle().trim() || !resolvedTodoComposerProjectId()) return;
                  void handleCreateTodo();
                }}
                hoverStyle={
                  creatingTodo() || !todoDraftTitle().trim()
                    ? undefined
                    : { backgroundColor: props.palette().structuralActionHoverBg }
                }
                style={{
                  ...HOVER_TRANSITION,
                  ...structuralActionButtonStyle(props.palette(), {
                    compact: true,
                    disabled: creatingTodo() || !todoDraftTitle().trim() || !resolvedTodoComposerProjectId(),
                  }),
                  height: 24,
                  paddingHorizontal: 9,
                  flexShrink: 0,
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(10.5),
                    fontWeight: "700",
                    color: props.palette().structuralActionFg,
                  }}
                >
                  {creatingTodo()
                    ? t(store.locale(), "briefingV2.todoCreating")
                    : t(store.locale(), "briefingV2.todoCreateSubmit")}
                </Text>
              </View>
              <View
                role="button"
                testID="briefing-v2-todo-cancel"
                accessibilityLabel={t(store.locale(), "briefingV2.todoCancel")}
                onPress={closeTodoComposer}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  width: 24,
                  height: 24,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: props.palette().radius.sm,
                  cursor: "pointer",
                  flexShrink: 0,
                }}
              >
                <SolarIcon name="close" size={11} color={props.palette().textMuted} />
              </View>
            </View>
            <If when={todoMoreOpen()}>
              <View testID="briefing-v2-todo-more-panel" style={{ gap: 6 }}>
                <If when={!activeFilterProjectId() && sortedFilterProjects().length > 1}>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
                    <Each of={sortedFilterProjects()} key={(p) => p.id}>
                      {(projAcc) => {
                        const p = () => projAcc();
                        const isPicked = () => resolvedTodoComposerProjectId() === p().id;
                        return (
                          <View
                            role="button"
                            testID={`briefing-v2-todo-proj-${p().id}`}
                            onPress={() => todoDraftProjectId.set(p().id)}
                            hoverStyle={isPicked() ? undefined : { backgroundColor: props.palette().bgHover }}
                            style={{
                              ...HOVER_TRANSITION,
                              paddingHorizontal: 7,
                              paddingVertical: 2,
                              borderRadius: props.palette().radius.pill,
                              borderWidth: 1,
                              borderColor: isPicked() ? props.palette().accentBar : props.palette().lineSubtle,
                              backgroundColor: isPicked() ? props.palette().accentTint : "transparent",
                              cursor: "pointer",
                            }}
                          >
                            <Text
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(10.5),
                                fontWeight: isPicked() ? "600" : "500",
                                color: isPicked() ? props.palette().accentText : props.palette().textSecondary,
                                numberOfLines: 1,
                              }}
                            >
                              {p().name}
                            </Text>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </If>
                <View
                  style={{
                    backgroundColor: props.palette().bgInput,
                    borderWidth: 1,
                    borderColor: props.palette().lineSubtle,
                    borderRadius: props.palette().radius.sm,
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                  }}
                >
                  <Input
                    testID="briefing-v2-todo-spec-input"
                    value={todoDraftSpec()}
                    placeholder={t(store.locale(), "briefingV2.todoSpecPlaceholder")}
                    onChange={(e) => todoDraftSpec.set(e.value)}
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11),
                      color: props.palette().textPrimary,
                    }}
                  />
                </View>
                <View
                  style={{
                    backgroundColor: props.palette().bgInput,
                    borderWidth: 1,
                    borderColor: props.palette().lineSubtle,
                    borderRadius: props.palette().radius.sm,
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                  }}
                >
                  <Input
                    testID="briefing-v2-todo-checklist-input"
                    value={todoDraftChecklist()}
                    placeholder={t(store.locale(), "briefingV2.todoChecklistPlaceholder")}
                    onChange={(e) => todoDraftChecklist.set(e.value)}
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11),
                      color: props.palette().textPrimary,
                    }}
                  />
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  {(["auto", "worktree", "direct"] as const).map((mode) => {
                    const active = () => todoDraftIsolation() === mode;
                    const labelKey =
                      mode === "auto"
                        ? "briefingV2.todoAutoMode"
                        : mode === "worktree"
                          ? "briefingV2.todoWorktreeMode"
                          : "briefingV2.todoDirectMode";
                    return (
                      <View
                        role="button"
                        testID={`briefing-v2-todo-iso-${mode}`}
                        onPress={() => todoDraftIsolation.set(mode)}
                        hoverStyle={active() ? undefined : { backgroundColor: props.palette().bgHover }}
                        style={{
                          ...HOVER_TRANSITION,
                          paddingHorizontal: 6,
                          paddingVertical: 2,
                          borderRadius: props.palette().radius.sm,
                          borderWidth: 1,
                          borderColor: active() ? props.palette().lineDefault : "transparent",
                          backgroundColor: active() ? props.palette().bgSurface : "transparent",
                          cursor: "pointer",
                        }}
                      >
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(10),
                            color: active() ? props.palette().textPrimary : props.palette().textMuted,
                          }}
                        >
                          {t(store.locale(), labelKey)}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              </View>
            </If>
          </View>
        </If>

        <If when={Boolean(mergeErrorMsg())}>
          <View
            testID="briefing-v2-merge-error"
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 6,
              paddingHorizontal: 8,
              paddingVertical: 5,
              borderRadius: props.palette().radius.sm,
              borderWidth: 1,
              borderColor: props.palette().redText,
              backgroundColor: props.palette().redTint,
            }}
          >
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().redText, flex: 1 }}>
              {mergeErrorMsg()!}
            </Text>
            <View
              role="button"
              onPress={() => mergeErrorMsg.set(null)}
              hoverStyle={{ opacity: 0.7 }}
              style={{ cursor: "pointer", paddingHorizontal: 4 }}
            >
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>×</Text>
            </View>
          </View>
        </If>

        <If
          when={activeGroups().length > 0}
          else={
            <Text
              testID="briefing-v2-active-empty"
              style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textMuted }}
            >
              {t(store.locale(), "briefingV2.activeEmpty")}
            </Text>
          }
        >
          <View style={{ gap: 8 }}>
            <Each of={activeGroups()} key={(g) => g.projectId}>
              {(groupAcc) => {
                const grp = () => groupAcc();
                const expanded = () =>
                  isBriefingProjectExpanded("active", activeProjectExpanded(), grp().projectId);
                return (
                  <View testID={`briefing-v2-active-group-${grp().projectId}`} style={{ gap: 0 }}>
                    <View
                      role="button"
                      testID={`briefing-v2-active-proj-toggle-${grp().projectId}`}
                      accessibilityState={{ expanded: expanded() }}
                      onPress={() =>
                        activeProjectExpanded.update((cur) =>
                          toggleBriefingProjectExpanded("active", cur, grp().projectId),
                        )
                      }
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={{
                        ...HOVER_TRANSITION,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        marginHorizontal: -BRIEFING_HOVER_OUTSET_X,
                        paddingHorizontal: BRIEFING_HOVER_OUTSET_X,
                        paddingVertical: 3,
                        borderRadius: props.palette().radius.sm,
                        cursor: "pointer",
                      }}
                    >
                      {renderProjectBadge(() => grp().project, () => grp().projectId)}
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                        <Text
                          testID={`briefing-v2-active-proj-count-${grp().projectId}`}
                          style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textFaint, fontVariant: ["tabular-nums"] }}
                        >
                          {String(grp().cards.length)}
                        </Text>
                      </View>
                    </View>
                    <MeasuredReveal
                      open={expanded}
                      horizontalBleed={BRIEFING_HOVER_OUTSET_X}
                      testID={`briefing-v2-active-proj-body-${grp().projectId}`}
                    >
                      <View style={{ gap: 2, paddingLeft: PROJECT_NAME_ALIGN_X, paddingTop: 4 }}>
                        <Each of={grp().cards} key={(c) => c.id}>
                          {(cardAcc) => renderRoundCard(cardAcc)}
                        </Each>
                      </View>
                    </MeasuredReveal>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </View>

      {/* Section B: Pending / In-Progress / Settled Release Straight-Line Section */}
      <If
        when={hasMiddleReleaseContent()}
        else={
          <View
            testID="briefing-v2-pending-release-empty"
            style={{
              flexDirection: "column",
              gap: historicalOnlyReleaseProjects().length > 0 ? 6 : 0,
              paddingHorizontal: BRIEFING_SECTION_CARD_PAD_X,
              paddingVertical: 8,
              borderRadius: chrome().radius,
              borderWidth: 1,
              borderColor: chrome().borderColor,
              backgroundColor: chrome().cardBg,
              boxShadow: chrome().cardShadow,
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
              <View style={{ flexDirection: "row", alignItems: "center", gap: BRIEFING_ICON_GAP }}>
                <View
                  testID="briefing-v2-pending-empty-icon"
                  style={{ width: BRIEFING_ICON_SLOT_W, height: 16, alignItems: "center", justifyContent: "center", flexShrink: 0 }}
                >
                  <SolarIcon name="box" size={12} color={props.palette().textFaint} />
                </View>
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textFaint }}>
                  {t(store.locale(), "briefingV2.pendingReleaseEmpty")}
                </Text>
              </View>
            </View>
            <If when={historicalOnlyReleaseProjects().length > 0}>
              <View
                testID="briefing-v2-historical-release-projects"
                style={{
                  borderTopWidth: 1,
                  borderTopColor: props.palette().lineSubtle,
                  paddingTop: 5,
                  gap: 3,
                }}
              >
                <Each of={historicalOnlyReleaseProjects()} key={(item) => item.projectId}>
                  {(itemAcc) => (
                    <View
                      role="button"
                      testID={`briefing-v2-historical-proj-${itemAcc().projectId}`}
                      onPress={() => store.openReleaseTimelineView(itemAcc().projectId)}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={{
                        ...HOVER_TRANSITION,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 6,
                        minHeight: 26,
                        marginHorizontal: -BRIEFING_HOVER_OUTSET_X,
                        paddingHorizontal: BRIEFING_HOVER_OUTSET_X,
                        paddingVertical: 2,
                        borderRadius: props.palette().radius.sm,
                        cursor: "pointer",
                      }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: BRIEFING_ICON_GAP, flex: 1, minWidth: 0 }}>
                        {renderProjectBadge(() => itemAcc().project, () => itemAcc().projectId, { inline: true })}
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(10),
                            color: props.palette().textFaint,
                            fontVariant: ["tabular-nums"],
                            numberOfLines: 1,
                            flexShrink: 0,
                          }}
                        >
                          {t(store.locale(), "releaseTimeline.releaseCount", {
                            count: itemAcc().releasedCount,
                          })}
                        </Text>
                      </View>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 0 }}>
                        {renderTimelineEntryButton(
                          () => itemAcc().projectId,
                          () => itemAcc().project?.name || itemAcc().projectId,
                        )}
                        <View
                          role="button"
                          testID={`briefing-v2-historical-release-btn-${itemAcc().projectId}`}
                          onPress={(e) => {
                            (e as unknown as { stopPropagation?: () => void })?.stopPropagation?.();
                            store.openReleaseMatrixView(itemAcc().projectId);
                          }}
                          hoverStyle={{ backgroundColor: props.palette().bgActive }}
                          style={{
                            ...HOVER_TRANSITION,
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "center",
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
                            {t(store.locale(), "briefingV2.goRelease")}
                          </Text>
                        </View>
                      </View>
                    </View>
                  )}
                </Each>
              </View>
            </If>
          </View>
        }
      >
        <View
          testID="briefing-v2-pending-release-bar"
          style={sectionCardStyle()}
        >
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: BRIEFING_ICON_GAP }}>
              <View
                testID="briefing-v2-pending-header-icon"
                style={{ width: BRIEFING_ICON_SLOT_W, height: 16, alignItems: "center", justifyContent: "center", flexShrink: 0 }}
              >
                <If
                  when={packagingReleases().length > 0}
                  else={
                    <SolarIcon
                      name="box"
                      size={12}
                      color={
                        pendingReleaseCards().length > 0
                          ? props.palette().textSecondary
                          : props.palette().greenText
                      }
                    />
                  }
                >
                  <AnnaSpinner
                    size={11}
                    color={props.palette().mode === "dark" ? "#ECEFF4" : "#2E3440"}
                  />
                </If>
              </View>
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), fontWeight: "700", color: props.palette().textPrimary }}>
                {packagingReleases().length > 0
                  ? t(store.locale(), "briefingV2.statusReleasing")
                  : hasAnyReleaseSync()
                    ? t(store.locale(), "briefingV2.releasesAndSync")
                    : pendingReleaseCards().length > 0
                      ? t(store.locale(), "briefingV2.statusPendingRelease")
                      : t(store.locale(), "briefingV2.statusCurrentRelease")}
              </Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  color:
                    packagingReleases().length > 0
                      ? props.palette().accentText
                      : totalBehindChannels() > 0
                        ? props.palette().amberText
                        : pendingReleaseCards().length > 0
                          ? props.palette().textMuted
                          : props.palette().greenText,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {packagingReleases().length > 0
                  ? t(store.locale(), "briefingV2.countInProgress", { count: packagingReleases().length })
                  : totalBehindChannels() > 0
                    ? t(store.locale(), "briefingV2.syncBehindCount", { count: totalBehindChannels() })
                    : pendingReleaseCards().length > 0
                      ? t(store.locale(), "briefingV2.countPendingRelease", { count: pendingReleaseCards().length })
                      : settledResidentReleases().length > 0
                        ? t(store.locale(), "briefingV2.countCompleted", { count: settledResidentReleases().length })
                        : t(store.locale(), "briefingV2.syncAllSynced")}
              </Text>
            </View>
          </View>

          {/* B2: Pending Release Projects — clickable row opening Release Matrix; exposes version transition, diff commits & channel pills; right side keeps only timeline icon */}
          <If when={pendingReleaseGroups().length > 0}>
            <View testID="briefing-v2-pending-rows" style={{ gap: 4 }}>
              <Each of={pendingReleaseGroups()} key={(g) => g.projectId}>
                {(groupAcc) => {
                  const grp = () => groupAcc();
                  const btnState = () =>
                    resolveReleaseButtonState(
                      grp().projectId,
                      releasingProjectIds(),
                      packagingProjectIds(),
                      { milestoneOnly: grp().milestoneOnly, multiProfile: true },
                    );
                  const details = () =>
                    summarizePendingReleaseCardDetails(
                      grp().cards.length,
                      grp().releaseSync,
                      store.locale(),
                    );
                  const diffCommitsText = () => {
                    const n = details().diffCommits;
                    if (n !== null && n > 0) {
                      return t(
                        store.locale(),
                        n === 1 ? "briefingV2.pendingDiffCommits" : "briefingV2.pendingDiffCommitsPlural",
                        { count: n },
                      );
                    }
                    return "";
                  };
                  const fallbackSummaryText = () =>
                    !details().versionLabel && !diffCommitsText()
                      ? formatOuterPendingReleaseSummary(
                          store.locale(),
                          grp().cards.length,
                          grp().releaseSync,
                          btnState().busy,
                        )
                      : "";
                  const pillColors = (tone: "green" | "amber" | "accent" | "muted") => {
                    const p = props.palette();
                    if (tone === "green") return { fg: p.greenText, bg: p.greenTint };
                    if (tone === "amber") return { fg: p.amberText, bg: p.amberTint };
                    if (tone === "accent") return { fg: p.accentText, bg: p.accentTint };
                    return { fg: p.textMuted, bg: p.bgHover };
                  };
                  return (
                    <View
                      role="button"
                      testID={`briefing-v2-pending-release-project-${grp().projectId}`}
                      accessibilityLabel={t(store.locale(), "briefingV2.pendingOpenMatrixA11y", {
                        name: grp().project?.name || grp().projectId,
                      })}
                      onPress={() => store.openReleaseMatrixView(grp().projectId)}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={{
                        ...HOVER_TRANSITION,
                        flexDirection: "column",
                        gap: 6,
                        marginHorizontal: -BRIEFING_HOVER_OUTSET_X,
                        paddingHorizontal: BRIEFING_HOVER_OUTSET_X,
                        paddingVertical: 7,
                        borderRadius: props.palette().radius.sm,
                        cursor: "pointer",
                      }}
                    >
                      {/* Row 1: Project badge + version transition + diff commits (+ live packaging indicator) | Right: timeline icon only */}
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          minHeight: 24,
                        }}
                      >
                        <View
                          testID={`briefing-v2-pending-proj-open-${grp().projectId}`}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            flexWrap: "wrap",
                            gap: 6,
                            flex: 1,
                            minWidth: 0,
                          }}
                        >
                          {renderProjectBadge(() => grp().project, () => grp().projectId, {
                            inline: true,
                          })}
                          <If when={Boolean(details().versionLabel)}>
                            <Text
                              testID={`briefing-v2-pending-version-${grp().projectId}`}
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(10.5),
                                fontWeight: "600",
                                color: details().nextVersion
                                  ? props.palette().textPrimary
                                  : props.palette().textMuted,
                                fontVariant: ["tabular-nums"],
                                numberOfLines: 1,
                                flexShrink: 0,
                              }}
                            >
                              {details().versionLabel}
                            </Text>
                          </If>
                          <If when={Boolean(diffCommitsText())}>
                            <Text
                              testID={`briefing-v2-pending-commits-${grp().projectId}`}
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(10.5),
                                fontWeight: "600",
                                color: props.palette().amberText,
                                fontVariant: ["tabular-nums"],
                                numberOfLines: 1,
                                flexShrink: 0,
                              }}
                            >
                              {diffCommitsText()}
                            </Text>
                          </If>
                          <If when={Boolean(fallbackSummaryText())}>
                            <Text
                              testID={`briefing-v2-pending-summary-${grp().projectId}`}
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(10.5),
                                color: props.palette().textMuted,
                                fontVariant: ["tabular-nums"],
                                numberOfLines: 1,
                                flexShrink: 0,
                              }}
                            >
                              {fallbackSummaryText()}
                            </Text>
                          </If>
                          <If when={btnState().busy}>
                            <View
                              testID={`briefing-v2-packaging-pill-${grp().projectId}`}
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 4,
                                paddingHorizontal: 6,
                                paddingVertical: 1,
                                borderRadius: props.palette().radius.sm,
                                backgroundColor: props.palette().accentTint,
                                flexShrink: 0,
                              }}
                            >
                              <AnnaSpinner
                                size={9}
                                color={props.palette().accentText}
                                testID={`briefing-v2-confirm-release-spinner-${grp().projectId}`}
                              />
                              <ReleaseButtonMarquee
                                items={() => packagingItemsForProject(grp().projectId)}
                                color={() => props.palette().accentText}
                                fallbackLabel={() => t(store.locale(), "briefingV2.releasing")}
                                windowVisible={
                                  typeof store.windowVisible === "function"
                                    ? store.windowVisible
                                    : undefined
                                }
                                testIDPrefix={`briefing-v2-release-btn-${grp().projectId}`}
                              />
                            </View>
                          </If>
                        </View>

                        {/* Right: restrained icon-only Timeline entry (tooltip + stopPropagation) */}
                        <View
                          testID={`briefing-v2-pending-header-actions-${grp().projectId}`}
                          style={{ flexDirection: "row", alignItems: "center", flexShrink: 0 }}
                        >
                          {renderTimelineEntryButton(
                            () => grp().projectId,
                            () => grp().project?.name || grp().projectId,
                            { iconOnly: true },
                          )}
                        </View>
                      </View>

                      {/* Row 2: Compact per-channel pipeline status pills */}
                      <If when={details().channelPills.length > 0}>
                        <View
                          testID={`briefing-v2-pending-channels-${grp().projectId}`}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            flexWrap: "wrap",
                            gap: 5,
                            paddingLeft: 1,
                          }}
                        >
                          <Each of={details().channelPills} key={(ch) => ch.id}>
                            {(pillAcc) => {
                              const pill = () => pillAcc();
                              const colors = () => pillColors(pill().tone);
                              return (
                                <View
                                  testID={`briefing-v2-pending-ch-${grp().projectId}-${pill().id}`}
                                  style={{
                                    flexDirection: "row",
                                    alignItems: "center",
                                    gap: 3,
                                    paddingHorizontal: 6,
                                    paddingVertical: 1.5,
                                    borderRadius: props.palette().radius.sm,
                                    backgroundColor: colors().bg,
                                    flexShrink: 0,
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontFamily: FONT_MONO,
                                      fontSize: fs(10),
                                      lineHeight: lh(13),
                                      fontWeight: pill().hasPending ? "600" : "500",
                                      color: colors().fg,
                                      numberOfLines: 1,
                                    }}
                                  >
                                    {`${pill().shortLabel} ${pill().statusLabel}`}
                                  </Text>
                                </View>
                              );
                            }}
                          </Each>
                        </View>
                      </If>
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>

          {/* B2b: All-Synced Projects tucked cleanly below a restrained 1px hairline divider (`暂无待发 (N)`) */}
          <If when={syncedReleaseProjects().length > 0}>
            <View testID="briefing-v2-synced-projects" style={{ gap: 2 }}>
              <View
                role="button"
                testID="briefing-v2-synced-drawer-toggle"
                accessibilityState={{ expanded: syncedDrawerOpen() }}
                onPress={() => syncedDrawerOpen.update((v) => !v)}
                hoverStyle={{ opacity: 0.78 }}
                style={{
                  ...HOVER_TRANSITION,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  paddingVertical: 3,
                  backgroundColor: "transparent",
                  cursor: "pointer",
                }}
              >
                <View
                  testID="briefing-v2-synced-divider-line-left"
                  style={{ flex: 1, height: 1, backgroundColor: props.palette().lineSubtle }}
                />
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(10.5),
                      color: props.palette().textMuted,
                    }}
                  >
                    {t(store.locale(), "briefingV2.syncFoldedProjects", {
                      count: syncedReleaseProjects().length,
                    })}
                  </Text>
                  <SolarIcon
                    name={syncedDrawerOpen() ? "chevron-down" : "chevron-right"}
                    size={10}
                    color={props.palette().textFaint}
                  />
                </View>
                <View
                  testID="briefing-v2-synced-divider-line-right"
                  style={{ flex: 1, height: 1, backgroundColor: props.palette().lineSubtle }}
                />
              </View>
              <LazyCollapsible
                open={syncedDrawerOpen}
                horizontalBleed={BRIEFING_HOVER_OUTSET_X}
                testID="briefing-v2-synced-drawer-body"
                content={() => (
                  <View style={{ gap: 2, paddingTop: 2 }}>
                    <Each of={syncedReleaseProjects()} key={(s) => s.projectId}>
                      {(syncProjAcc) => {
                        const sp = () => syncProjAcc();
                        const syncedSummary = () =>
                          formatOuterSyncedReleaseSummary(store.locale(), sp().releaseSync);
                        return (
                          <View
                            testID={`briefing-v2-synced-proj-${sp().projectId}`}
                            hoverStyle={{ backgroundColor: props.palette().bgHover }}
                            style={{
                              ...HOVER_TRANSITION,
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 8,
                              height: 32,
                              marginHorizontal: -BRIEFING_HOVER_OUTSET_X,
                              paddingHorizontal: BRIEFING_HOVER_OUTSET_X,
                              borderRadius: props.palette().radius.sm,
                            }}
                          >
                            <View
                              role="button"
                              testID={`briefing-v2-synced-proj-open-${sp().projectId}`}
                              onPress={() => store.openReleaseMatrixView(sp().projectId)}
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 6,
                                flex: 1,
                                minWidth: 0,
                                height: 32,
                                cursor: "pointer",
                              }}
                            >
                              {renderProjectBadge(() => sp().project, () => sp().projectId, {
                                inline: true,
                                muted: true,
                              })}
                              <Text
                                style={{
                                  fontFamily: FONT_MONO,
                                  fontSize: fs(10.5),
                                  color: sp().syncOverview.allSynced
                                    ? props.palette().greenText
                                    : props.palette().textFaint,
                                  numberOfLines: 1,
                                  flexShrink: 0,
                                }}
                              >
                                {syncedSummary()}
                              </Text>
                            </View>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 0 }}>
                              {renderTimelineEntryButton(
                                () => sp().projectId,
                                () => sp().project.name,
                              )}
                              <View
                                role="button"
                                testID={`briefing-v2-synced-release-btn-${sp().projectId}`}
                                onPress={() => store.openReleaseMatrixView(sp().projectId)}
                                hoverStyle={{ backgroundColor: props.palette().bgActive }}
                                style={{
                                  ...HOVER_TRANSITION,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  justifyContent: "center",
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
                                  {t(store.locale(), "briefingV2.goRelease")}
                                </Text>
                              </View>
                            </View>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                )}
              />
            </View>
          </If>

          {/* B3: Settled Resident Release Cards (`R-xxx 已发版` with manual Solar archive icon button) */}
          <If when={settledResidentReleases().length > 0}>
            <View testID="briefing-v2-settled-releases" style={{ gap: 6 }}>
              <Each of={settledResidentReleases()} key={(it) => it.release.id}>
                {(relAcc) => {
                  const item = () => relAcc();
                  const rel = () => item().release;
                  const isOpen = () => Boolean(expandedReleaseIds()[rel().id]);
                  const channelLabel = () =>
                    rel().profileName || (rel().channels.length > 0 ? rel().channels.join(" · ") : "");
                  const isPreviewRelease = () =>
                    rel().settlesCards === false || rel().profileKind === "preview";
                  const effectiveProfilesForRel = () =>
                    resolveEffectiveUiReleaseProfiles(item().project);
                  const remainingProfiles = () =>
                    resolveOtherReleaseDropdownProfiles(effectiveProfilesForRel(), rel());
                  const releasedIdsForTarget = () =>
                    collectCompletedProfileIdsForCommit(
                      allReleasedOnly(),
                      rel().projectId,
                      rel().targetCommit,
                      effectiveProfilesForRel(),
                    );
                  const isProjBusy = () =>
                    Boolean(releasingProjectIds()[rel().projectId]) ||
                    packagingProjectIds().has(rel().projectId);
                  return (
                    <View
                      testID={`briefing-v2-settled-release-${rel().id}`}
                      style={{ gap: 0 }}
                    >
                      <View
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          ...HOVER_TRANSITION,
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 4,
                          marginHorizontal: -BRIEFING_HOVER_OUTSET_X,
                          paddingHorizontal: BRIEFING_HOVER_OUTSET_X,
                          paddingVertical: 4,
                          borderRadius: props.palette().radius.sm,
                        }}
                      >
                        <View
                          role="button"
                          testID={`briefing-v2-settled-release-toggle-${rel().id}`}
                          accessibilityState={{ expanded: isOpen() }}
                          onPress={() => toggleReleasePkg(rel().id)}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 6,
                            flex: 1,
                            minWidth: 0,
                            cursor: "pointer",
                          }}
                        >
                          <View style={{ flexDirection: "row", alignItems: "center", gap: BRIEFING_ICON_GAP, flex: 1, minWidth: 0 }}>
                            <View
                              testID={`briefing-v2-settled-release-icon-${rel().id}`}
                              style={{ width: BRIEFING_ICON_SLOT_W, alignItems: "center", justifyContent: "center", flexShrink: 0 }}
                            >
                              <SolarIcon
                                name={isPreviewRelease() ? "box" : "check-circle"}
                                size={12}
                                color={isPreviewRelease() ? props.palette().amberText : props.palette().greenText}
                              />
                            </View>
                            <Text
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(11.5),
                                fontWeight: "700",
                                color: isPreviewRelease() ? props.palette().amberText : props.palette().greenText,
                              }}
                            >
                              {rel().code}
                            </Text>
                            <If when={Boolean(item().project?.name)}>
                              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().textPrimary, numberOfLines: 1, flexShrink: 1 }}>
                                {item().project!.name}
                              </Text>
                            </If>
                            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().textMuted }}>
                              {shortSha(rel().targetCommit)}
                            </Text>
                            <If when={Boolean(channelLabel())}>
                              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: props.palette().accentText }}>
                                {channelLabel()}
                              </Text>
                            </If>
                          </View>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                            <Text
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(10.5),
                                color: isPreviewRelease() ? props.palette().amberText : props.palette().greenText,
                              }}
                            >
                              {isPreviewRelease()
                                ? t(store.locale(), "briefingV2.previewReady")
                                : rel().profileMode === "milestone"
                                  ? t(store.locale(), "briefingV2.archived")
                                  : t(store.locale(), "briefingV2.released")}
                            </Text>
                            <If when={!isPreviewRelease() && item().cards.length > 0}>
                              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().textMuted, fontVariant: ["tabular-nums"] }}>
                                {t(store.locale(), "briefingV2.cardCount", { count: item().cards.length })}
                              </Text>
                            </If>
                            <If when={Boolean(rel().releasedAt)}>
                              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().textFaint }}>
                                {formatShortAge(rel().releasedAt, store.coarseNowTick())}
                              </Text>
                            </If>
                          </View>
                        </View>

                        {/* Publish Other Unsynced Channels / Inline Releasing Marquee + Timeline + Compact Solar manual archive button */}
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                          {renderTimelineEntryButton(
                            () => rel().projectId,
                            () => item().project?.name || rel().projectId,
                          )}
                          <If when={isProjBusy() && !pendingReleaseGroups().some((g) => g.projectId === rel().projectId)}>
                            <View
                              testID={`briefing-v2-settled-releasing-${rel().id}`}
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 4,
                                flexShrink: 0,
                                paddingHorizontal: 8,
                                paddingVertical: 3,
                                borderRadius: props.palette().radius.sm,
                                backgroundColor: props.palette().accentBar,
                                opacity: 0.9,
                              }}
                            >
                              <AnnaSpinner
                                size={10}
                                color={props.palette().accentFg}
                                testID={`briefing-v2-settled-releasing-spinner-${rel().id}`}
                              />
                              <ReleaseButtonMarquee
                                items={() => packagingItemsForProject(rel().projectId)}
                                color={() => props.palette().accentFg}
                                fallbackLabel={() => t(store.locale(), "briefingV2.releasing")}
                                windowVisible={
                                  typeof store.windowVisible === "function"
                                    ? store.windowVisible
                                    : undefined
                                }
                                testIDPrefix={`briefing-v2-settled-rel-btn-${rel().projectId}`}
                              />
                            </View>
                            <If when={Boolean(activeReleaseAgentForProject(rel().projectId))}>
                              {() => {
                                const activeRel = () => activeReleaseAgentForProject(rel().projectId)!;
                                return (
                                  <View
                                    role="button"
                                    testID={`briefing-v2-release-open-chat-${activeRel().id}`}
                                    accessibilityLabel={t(store.locale(), "briefingV2.openReleaseSession")}
                                    onPress={() => openReleaseAgentChat(activeRel())}
                                    hoverStyle={{ backgroundColor: props.palette().bgActive }}
                                    style={{
                                      ...HOVER_TRANSITION,
                                      width: 22,
                                      height: 22,
                                      alignItems: "center",
                                      justifyContent: "center",
                                      borderRadius: props.palette().radius.sm,
                                      cursor: "pointer",
                                    }}
                                  >
                                    <SolarIcon name="chat" size={12} color={props.palette().textSecondary} />
                                    <BriefingHintTooltip
                                      palette={props.palette}
                                      text={() => t(store.locale(), "briefingV2.viewReleaseLog")}
                                    />
                                  </View>
                                );
                              }}
                            </If>
                          </If>
                          <If when={remainingProfiles().length > 0 && !isProjBusy()}>
                            <View
                              ref={(el) => {
                                if (el) otherReleaseTriggerRefs.set(rel().id, el);
                                else otherReleaseTriggerRefs.delete(rel().id);
                              }}
                              role="button"
                              testID={`briefing-v2-publish-other-${rel().id}`}
                              onPress={() => {
                                const key = `other:${rel().id}`;
                                clearPickerSelection(key);
                                otherReleasePickerId.update((cur) =>
                                  cur === rel().id ? null : rel().id,
                                );
                              }}
                              hoverStyle={{ backgroundColor: props.palette().bgHover }}
                              style={{
                                ...HOVER_TRANSITION,
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 3,
                                paddingHorizontal: 8,
                                paddingVertical: 2,
                                borderRadius: props.palette().radius.pill,
                                backgroundColor: props.palette().bgFloatingPane,
                                borderWidth: 1,
                                borderColor: props.palette().lineDefault,
                                cursor: "pointer",
                              }}
                            >
                              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), fontWeight: "600", color: props.palette().textPrimary }}>
                                {t(store.locale(), "briefingV2.publishOther")}
                              </Text>
                              <SolarIcon name="chevron-down" size={9} color={props.palette().textSecondary} />
                            </View>
                          </If>
                          <If when={otherReleasePickerId() === rel().id}>
                            <Overlay
                              anchor={otherReleaseTriggerRefs.get(rel().id) ?? null}
                              placement="bottom"
                              align="end"
                              offset={4}
                              onPressOutside={() => {
                                clearPickerSelection(`other:${rel().id}`);
                                otherReleasePickerId.set(null);
                              }}
                              onCancel={() => {
                                clearPickerSelection(`other:${rel().id}`);
                                otherReleasePickerId.set(null);
                              }}
                            >
                              {() => {
                                const pickerKey = `other:${rel().id}`;
                                const selectedIds = () => selectedProfilesByPicker()[pickerKey] ?? [];
                                const canMulti = () => remainingProfiles().length > 1;
                                return (
                                  <View
                                    testID={`briefing-v2-publish-other-picker-${rel().id}`}
                                    style={{
                                      minWidth: 248,
                                      maxWidth: 460,
                                      ...floatingSurfaceStyle(props.palette(), "popover"),
                                      borderRadius: props.palette().radius.md,
                                      paddingVertical: 0,
                                      paddingHorizontal: 0,
                                      gap: 0,
                                    }}
                                  >
                                    <Text
                                      style={{
                                        fontFamily: FONT_SANS,
                                        fontSize: fs(10),
                                        lineHeight: lh(14),
                                        fontWeight: "500",
                                        color: props.palette().textMuted,
                                        paddingHorizontal: 10,
                                        paddingVertical: 6,
                                      }}
                                    >
                                      {t(store.locale(), "briefingV2.pushOtherChannels")}
                                    </Text>
                                    <Each of={remainingProfiles()} key={(p) => p.id}>
                                      {(profAcc, idxAccessor) => {
                                        const p = () => profAcc();
                                        const isChecked = () => selectedIds().includes(p().id);
                                        const isAlreadyReleased = () =>
                                          releasedIdsForTarget().has(p().id.toLowerCase());
                                        const isBottomEdge = () =>
                                          selectedIds().length === 0 &&
                                          idxAccessor() === remainingProfiles().length - 1;
                                        const innerR = () => Math.max(0, props.palette().radius.md - 1);
                                        return (
                                          <View
                                            style={{
                                              flexDirection: "row",
                                              alignItems: "center",
                                              gap: SPACE[1],
                                              paddingLeft: canMulti() ? 4 : 0,
                                              borderBottomLeftRadius: isBottomEdge() ? innerR() : 0,
                                              borderBottomRightRadius: isBottomEdge() ? innerR() : 0,
                                              backgroundColor: isChecked()
                                                ? props.palette().accentTint
                                                : "transparent",
                                            }}
                                          >
                                            <If when={canMulti()}>
                                              <View
                                                role="checkbox"
                                                testID={`briefing-v2-publish-other-check-${rel().id}-${p().id}`}
                                                accessibilityState={{ checked: isChecked() }}
                                                onPress={() => togglePickerProfileSelection(pickerKey, p().id)}
                                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                                style={{
                                                  ...HOVER_TRANSITION,
                                                  width: 24,
                                                  height: 28,
                                                  alignItems: "center",
                                                  justifyContent: "center",
                                                  borderRadius: props.palette().radius.sm,
                                                  cursor: "pointer",
                                                  flexShrink: 0,
                                                }}
                                              >
                                                <SolarIcon
                                                  name={isChecked() ? "check-square" : "square-outline"}
                                                  size={13}
                                                  color={
                                                    isChecked()
                                                      ? props.palette().accentText
                                                      : props.palette().textMuted
                                                  }
                                                />
                                              </View>
                                            </If>
                                            <View
                                              role="button"
                                              testID={`briefing-v2-publish-other-opt-${rel().id}-${p().id}`}
                                              onPress={() => {
                                                if (selectedIds().length > 0) {
                                                  togglePickerProfileSelection(pickerKey, p().id);
                                                } else {
                                                  clearPickerSelection(pickerKey);
                                                  otherReleasePickerId.set(null);
                                                  void handleConfirmRelease(rel().projectId, undefined, p().id);
                                                }
                                              }}
                                              hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                              style={{
                                                ...HOVER_TRANSITION,
                                                flex: 1,
                                                minWidth: 0,
                                                flexDirection: "row",
                                                alignItems: "center",
                                                justifyContent: "space-between",
                                                gap: SPACE[3],
                                                minHeight: 28,
                                                paddingHorizontal: 10,
                                                paddingVertical: SPACE[1],
                                                borderBottomLeftRadius: !canMulti() && isBottomEdge() ? innerR() : 0,
                                                borderBottomRightRadius: isBottomEdge() ? innerR() : 0,
                                                cursor: "pointer",
                                              }}
                                            >
                                              <Text
                                                style={{
                                                  fontFamily: FONT_SANS,
                                                  fontSize: fs(11),
                                                  lineHeight: lh(16),
                                                  fontWeight: isChecked() ? "600" : "400",
                                                  color: props.palette().textPrimary,
                                                  flexShrink: 1,
                                                  minWidth: 0,
                                                  numberOfLines: 1,
                                                }}
                                              >
                                                {p().name}
                                              </Text>
                                              <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[1], flexShrink: 0 }}>
                                                <If when={isAlreadyReleased()}>
                                                  <View
                                                    testID={`briefing-v2-publish-other-released-${rel().id}-${p().id}`}
                                                    style={{
                                                      ...statusBadgeBoxStyle(props.palette(), "success", { compact: true }),
                                                      gap: 2,
                                                    }}
                                                  >
                                                    <SolarIcon name="check" size={9} color={props.palette().greenText} />
                                                    <Text style={statusBadgeTextStyle(props.palette(), "success", { compact: true })}>
                                                      {t(store.locale(), "briefingV2.channelReleased")}
                                                    </Text>
                                                  </View>
                                                </If>
                                                <View
                                                  style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}
                                                >
                                                  <Text style={statusBadgeTextStyle(props.palette(), "neutral", { compact: true })}>
                                                    {formatProfileModeTag(store.locale(), p().mode)}
                                                  </Text>
                                                </View>
                                              </View>
                                            </View>
                                          </View>
                                        );
                                      }}
                                    </Each>
                                    <If when={selectedIds().length > 0}>
                                      <View
                                        style={{
                                          borderTopWidth: 1,
                                          borderTopColor: props.palette().lineSubtle,
                                          paddingVertical: 6,
                                          paddingHorizontal: 10,
                                          flexDirection: "row",
                                          alignItems: "center",
                                          justifyContent: "space-between",
                                          gap: SPACE[2],
                                        }}
                                      >
                                        <View
                                          role="button"
                                          onPress={() => clearPickerSelection(pickerKey)}
                                          hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                          style={{
                                            ...HOVER_TRANSITION,
                                            paddingHorizontal: 6,
                                            paddingVertical: 3,
                                            borderRadius: props.palette().radius.sm,
                                            cursor: "pointer",
                                          }}
                                        >
                                          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().textMuted }}>
                                            {t(store.locale(), "briefingV2.clearSelection")}
                                          </Text>
                                        </View>
                                        <View
                                          role="button"
                                          testID={`briefing-v2-publish-other-batch-confirm-${rel().id}`}
                                          onPress={() => {
                                            const orderedIds = remainingProfiles()
                                              .map((p) => p.id)
                                              .filter((id) => selectedIds().includes(id));
                                            if (orderedIds.length === 0) return;
                                            clearPickerSelection(pickerKey);
                                            void handleConfirmRelease(
                                              rel().projectId,
                                              undefined,
                                              undefined,
                                              orderedIds,
                                            );
                                          }}
                                          hoverStyle={{ opacity: 0.9 }}
                                          style={{
                                            ...HOVER_TRANSITION,
                                            paddingHorizontal: 9,
                                            paddingVertical: 4,
                                            borderRadius: props.palette().radius.sm,
                                            backgroundColor: props.palette().accentBar,
                                            cursor: "pointer",
                                          }}
                                        >
                                          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), fontWeight: "700", color: "#FFFFFF" }}>
                                            {selectedIds().length === 1
                                              ? t(store.locale(), "briefingV2.releaseSelectedOne")
                                              : t(store.locale(), "briefingV2.batchReleaseConfirm", {
                                                  count: selectedIds().length,
                                                })}
                                          </Text>
                                        </View>
                                      </View>
                                    </If>
                                  </View>
                                );
                              }}
                            </Overlay>
                          </If>
                          <View
                            role="button"
                            testID={`briefing-v2-archive-release-${rel().id}`}
                            accessibilityLabel={t(store.locale(), "briefingV2.moveToHistoryArchive")}
                            onPress={() => void handleArchiveRelease(rel())}
                            hoverStyle={{ backgroundColor: props.palette().bgActive }}
                            style={{
                              ...HOVER_TRANSITION,
                              width: 22,
                              height: 22,
                              alignItems: "center",
                              justifyContent: "center",
                              borderRadius: props.palette().radius.sm,
                              opacity: archivingReleaseIds()[rel().id] ? 0.5 : 1,
                              cursor: "pointer",
                            }}
                          >
                            <SolarIcon name="archive" size={12} color={props.palette().textMuted} />
                            <BriefingHintTooltip
                              palette={props.palette}
                              text={() => t(store.locale(), "briefingV2.moveToHistoryArchive")}
                            />
                          </View>
                        </View>
                      </View>
                      <MeasuredReveal open={isOpen} horizontalBleed={BRIEFING_HOVER_OUTSET_X}>
                        <View
                          testID={`briefing-v2-settled-release-cards-${rel().id}`}
                          style={{ paddingLeft: PROJECT_NAME_ALIGN_X, paddingTop: 4, gap: 3 }}
                        >
                          <If when={Boolean(rel().summaryMd && rel().summaryMd!.trim())}>
                            <Text
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(11),
                                color: props.palette().textSecondary,
                                paddingHorizontal: 0,
                                paddingBottom: 2,
                                numberOfLines: 3,
                              }}
                            >
                              {rel().summaryMd!.trim()}
                            </Text>
                          </If>
                          <Each of={item().cards} key={(c) => c.id}>
                            {(cardAcc) => renderRoundCard(cardAcc, { compactArchive: true })}
                          </Each>
                          <If when={rel().untrackedCommits.length > 0}>
                            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().textFaint, paddingHorizontal: 0, paddingVertical: 2 }}>
                              {t(store.locale(), "briefingV2.untrackedCommits", {
                                count: rel().untrackedCommits.length,
                              })}
                            </Text>
                          </If>
                        </View>
                      </MeasuredReveal>
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>
        </View>
      </If>

      {/* Error-only release / watermark feedback banners */}
      <If when={visibleReleaseFeedbackEntries().some((it) => !it.ok)}>
        <View style={{ gap: 4 }}>
          <Each of={visibleReleaseFeedbackEntries().filter((it) => !it.ok)} key={(it) => it.projectId}>
            {(fbAcc) => {
              const item = () => fbAcc();
              return (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                    borderRadius: chrome().radius,
                    borderWidth: 1,
                    borderColor: props.palette().redText,
                    backgroundColor: chrome().cardBg,
                  }}
                >
                  <Text
                    testID={`briefing-v2-release-feedback-${item().projectId}`}
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11),
                      color: props.palette().redText,
                      flex: 1,
                      minWidth: 0,
                    }}
                  >
                    {item().msg}
                  </Text>
                  <View
                    role="button"
                    onPress={() =>
                      releaseFeedbackByProj.update((cur) => {
                        const next = { ...cur };
                        delete next[item().projectId];
                        return next;
                      })
                    }
                    hoverStyle={{ opacity: 0.7 }}
                    style={{ cursor: "pointer", paddingHorizontal: 4 }}
                  >
                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textFaint }}>
                      ×
                    </Text>
                  </View>
                </View>
              );
            }}
          </Each>
        </View>
      </If>

      {/* Section R: Merged Remote Peer Briefings — strictly grouped under 「远程节点 · <PeerName>」 */}
      {(() => {
        const mergedRemoteBriefings = computed<RemotePeerBriefingDTO[]>(() => {
          const mergedPeers = store
            .remotePeers()
            .filter((p) => normalizeRemotePeerDisplayPrefs(p.displayPrefs).mergeBriefing);
          if (mergedPeers.length === 0) return [];
          const byId = new Map<string, RemotePeerBriefingDTO>();
          for (const b of store.remotePeerBriefings()) {
            byId.set(b.peerId, b);
          }
          return mergedPeers.map((peer) => {
            const existing = byId.get(peer.id);
            const displayName = resolveRemotePeerDisplayName(peer);
            const groupLabel = formatRemotePeerBriefingGroupLabel(displayName);
            if (existing) {
              return {
                ...existing,
                displayName,
                groupLabel: existing.groupLabel || groupLabel,
              };
            }
            return {
              peerId: peer.id,
              hostId: peer.hostId,
              hostName: peer.hostName,
              customName: peer.customName ?? null,
              displayName,
              groupLabel,
              status: peer.status,
              activeTransport: peer.activeTransport,
              ok: peer.status === "online",
              degraded: peer.status !== "online",
              error: peer.lastError ?? null,
              fetchedAt: 0,
              latencyMs: peer.latencyMs ?? null,
              activeCards: [],
              pendingReleases: [],
              counts: {
                running: 0,
                review: 0,
                failed: 0,
                blocked: 0,
                waiting: 0,
                pendingReleaseProjects: 0,
                pendingReleaseCards: 0,
              },
            };
          });
        });

        return (
          <If when={mergedRemoteBriefings().length > 0}>
            <View testID="briefing-v2-remote-peers-section" style={{ gap: 10 }}>
              <Each of={mergedRemoteBriefings()} key={(b) => b.peerId}>
                {(peerBriefAcc) => {
                  const statusKind = () => resolveRemotePeerStatusKind(peerBriefAcc().status);
                  const dotColor = () => {
                    const k = statusKind();
                    if (k === "online") return props.palette().green;
                    if (k === "reconnecting") return props.palette().amber;
                    return props.palette().textFaint;
                  };
                  return (
                    <View
                      testID={`briefing-v2-remote-peer-group-${peerBriefAcc().peerId}`}
                      style={sectionCardStyle()}
                    >
                      {/* Group Header: 「远程节点 · <PeerName>」 + Refresh + Open Node */}
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                          <SolarIcon name="globe" size={13} color={props.palette().accentText} />
                          <View
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: 3.5,
                              backgroundColor: dotColor(),
                              flexShrink: 0,
                            }}
                          />
                          <Text
                            testID={`briefing-v2-remote-peer-label-${peerBriefAcc().peerId}`}
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(12),
                              fontWeight: "700",
                              color: props.palette().textPrimary,
                              numberOfLines: 1,
                              flexShrink: 1,
                            }}
                          >
                            {peerBriefAcc().groupLabel}
                          </Text>
                        </View>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 0 }}>
                          <View
                            role="button"
                            testID={`briefing-v2-remote-peer-refresh-${peerBriefAcc().peerId}`}
                            accessibilityLabel={t(store.locale(), "remoteNodes.briefingGroupRefreshA11y")}
                            onPress={() =>
                              void store.fetchRemotePeerBriefings({
                                peerId: peerBriefAcc().peerId,
                                refresh: true,
                              })
                            }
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
                            <SolarIcon name="refresh" size={11} color={props.palette().textMuted} />
                          </View>
                          <View
                            role="button"
                            testID={`briefing-v2-remote-peer-open-${peerBriefAcc().peerId}`}
                            onPress={() => store.openRemotePeerView(peerBriefAcc().peerId)}
                            hoverStyle={{ backgroundColor: props.palette().bgHover }}
                            style={{
                              ...HOVER_TRANSITION,
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 4,
                              paddingHorizontal: 8,
                              paddingVertical: 3,
                              borderRadius: props.palette().radius.pill,
                              borderWidth: 1,
                              borderColor: props.palette().lineDefault,
                              backgroundColor: props.palette().bgSurface,
                              cursor: "pointer",
                            }}
                          >
                            <Text
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(10.5),
                                fontWeight: "600",
                                color: props.palette().textPrimary,
                              }}
                            >
                              {t(store.locale(), "remoteNodes.briefingGroupOpenBtn")}
                            </Text>
                          </View>
                        </View>
                      </View>

                      {/* Degraded / Offline notice */}
                      <If when={peerBriefAcc().degraded || !peerBriefAcc().ok}>
                        <View
                          testID={`briefing-v2-remote-peer-degraded-${peerBriefAcc().peerId}`}
                          style={{
                            paddingHorizontal: 8,
                            paddingVertical: 5,
                            borderRadius: props.palette().radius.sm,
                            borderWidth: 1,
                            borderColor: props.palette().amber,
                            backgroundColor: props.palette().amberTint,
                          }}
                        >
                          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().amberText }}>
                            {t(store.locale(), "remoteNodes.briefingGroupDegraded", {
                              msg: peerBriefAcc().error || "offline",
                            })}
                          </Text>
                        </View>
                      </If>

                      {/* Remote Active Round Cards */}
                      <If when={peerBriefAcc().activeCards.length > 0}>
                        <View style={{ gap: 4 }}>
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(10.5),
                              fontWeight: "600",
                              color: props.palette().textMuted,
                            }}
                          >
                            {`${t(store.locale(), "remoteNodes.briefingGroupActiveTitle")} (${peerBriefAcc().activeCards.length})`}
                          </Text>
                          <Each of={peerBriefAcc().activeCards} key={(c) => c.id}>
                            {(cardAcc) => (
                              <View
                                testID={`briefing-v2-remote-card-${peerBriefAcc().peerId}-${cardAcc().id}`}
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 8,
                                  paddingVertical: 4,
                                  borderTopWidth: 1,
                                  borderTopColor: props.palette().lineSubtle,
                                }}
                              >
                                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                                  <Text
                                    style={{
                                      fontFamily: FONT_MONO,
                                      fontSize: fs(10.5),
                                      fontWeight: "700",
                                      color: props.palette().accentText,
                                      flexShrink: 0,
                                    }}
                                  >
                                    {cardAcc().code}
                                  </Text>
                                  <View style={{ ...statusBadgeBoxStyle(props.palette(), "neutral", { compact: true }), flexShrink: 0 }}>
                                    <Text style={statusBadgeTextStyle(props.palette(), "neutral", { mono: true, compact: true })}>
                                      {cardAcc().projectName}
                                    </Text>
                                  </View>
                                  <Text
                                    style={{
                                      fontFamily: FONT_SANS,
                                      fontSize: fs(11.5),
                                      color: props.palette().textPrimary,
                                      numberOfLines: 1,
                                      flex: 1,
                                      minWidth: 0,
                                    }}
                                  >
                                    {cardAcc().title}
                                  </Text>
                                </View>
                                <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 0 }}>
                                  <If when={cardAcc().totalItems > 0}>
                                    <Text
                                      style={{
                                        fontFamily: FONT_MONO,
                                        fontSize: fs(10),
                                        color: props.palette().textMuted,
                                        fontVariant: ["tabular-nums"],
                                      }}
                                    >
                                      {`${cardAcc().checkedCount}/${cardAcc().totalItems}`}
                                    </Text>
                                  </If>
                                  <View
                                    style={statusBadgeBoxStyle(
                                      props.palette(),
                                      cardAcc().status === "running"
                                        ? "accent"
                                        : cardAcc().status === "review"
                                          ? "success"
                                          : cardAcc().status === "failed"
                                            ? "danger"
                                            : "warn",
                                      { compact: true },
                                    )}
                                  >
                                    <Text
                                      style={statusBadgeTextStyle(
                                        props.palette(),
                                        cardAcc().status === "running"
                                          ? "accent"
                                          : cardAcc().status === "review"
                                            ? "success"
                                            : cardAcc().status === "failed"
                                              ? "danger"
                                              : "warn",
                                        { mono: true, compact: true },
                                      )}
                                    >
                                      {cardAcc().status}
                                    </Text>
                                  </View>
                                </View>
                              </View>
                            )}
                          </Each>
                        </View>
                      </If>

                      {/* Remote Pending Releases */}
                      <If when={peerBriefAcc().pendingReleases.length > 0}>
                        <View style={{ gap: 4 }}>
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(10.5),
                              fontWeight: "600",
                              color: props.palette().textMuted,
                            }}
                          >
                            {`${t(store.locale(), "remoteNodes.briefingGroupReleaseTitle")} (${peerBriefAcc().pendingReleases.length})`}
                          </Text>
                          <Each of={peerBriefAcc().pendingReleases} key={(r) => r.projectId}>
                            {(relAcc) => (
                              <View
                                testID={`briefing-v2-remote-release-${peerBriefAcc().peerId}-${relAcc().projectId}`}
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 8,
                                  paddingVertical: 4,
                                  borderTopWidth: 1,
                                  borderTopColor: props.palette().lineSubtle,
                                }}
                              >
                                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                                  <View
                                    style={{
                                      width: 7,
                                      height: 7,
                                      borderRadius: 3.5,
                                      backgroundColor: relAcc().projectColor || props.palette().accentBar,
                                      flexShrink: 0,
                                    }}
                                  />
                                  <Text
                                    style={{
                                      fontFamily: FONT_SANS,
                                      fontSize: fs(11.5),
                                      fontWeight: "600",
                                      color: props.palette().textPrimary,
                                      numberOfLines: 1,
                                      flexShrink: 1,
                                    }}
                                  >
                                    {relAcc().projectName}
                                  </Text>
                                  <If when={Boolean(relAcc().latestReleaseVersion)}>
                                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().textMuted }}>
                                      {relAcc().latestReleaseVersion}
                                    </Text>
                                  </If>
                                </View>
                                <View style={statusBadgeBoxStyle(props.palette(), "warn", { compact: true })}>
                                  <Text style={statusBadgeTextStyle(props.palette(), "warn", { mono: true, compact: true })}>
                                    {t(store.locale(), "remoteNodes.briefingGroupPendingCards", {
                                      count: relAcc().pendingCardCount,
                                    })}
                                  </Text>
                                </View>
                              </View>
                            )}
                          </Each>
                        </View>
                      </If>

                      {/* Clean empty state when peer is healthy but has no active/pending work */}
                      <If
                        when={
                          peerBriefAcc().ok &&
                          !peerBriefAcc().degraded &&
                          peerBriefAcc().activeCards.length === 0 &&
                          peerBriefAcc().pendingReleases.length === 0
                        }
                      >
                        <Text
                          testID={`briefing-v2-remote-peer-empty-${peerBriefAcc().peerId}`}
                          style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textMuted }}
                        >
                          {t(store.locale(), "remoteNodes.briefingGroupEmpty")}
                        </Text>
                      </If>
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>
        );
      })()}

      {/* Section C: V2 Historical Archive (R-xxx release packages + 日常/调研归档) */}
      <If when={totalArchiveCount() > 0}>
        <View
          testID="briefing-v2-archive-section"
          style={{
            ...sectionCardStyle(),
            paddingVertical: archiveOpen() ? 10 : 8,
            gap: 0,
          }}
        >
          <View
            role="button"
            testID="briefing-v2-archive-toggle"
            accessibilityState={{ expanded: archiveOpen() }}
            onPress={() => archiveOpen.update((v) => !v)}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={{
              ...HOVER_TRANSITION,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              marginHorizontal: -BRIEFING_HOVER_OUTSET_X,
              marginVertical: -3,
              paddingHorizontal: BRIEFING_HOVER_OUTSET_X,
              paddingVertical: 3,
              borderRadius: props.palette().radius.sm,
              minHeight: 18,
              cursor: "pointer",
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: BRIEFING_ICON_GAP }}>
              <View
                testID="briefing-v2-archive-header-icon"
                style={{ width: BRIEFING_ICON_SLOT_W, height: 16, alignItems: "center", justifyContent: "center", flexShrink: 0 }}
              >
                <SolarIcon name="folder" size={12} color={props.palette().textSecondary} />
              </View>
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), lineHeight: lh(16), fontWeight: "700", color: props.palette().textPrimary }}>
                {t(store.locale(), "briefingV2.historyArchive")}
              </Text>
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), lineHeight: lh(16), color: props.palette().textMuted, fontVariant: ["tabular-nums"] }}>
                {String(totalArchiveCount())}
              </Text>
            </View>
          </View>

          <MeasuredReveal open={archiveOpen} horizontalBleed={BRIEFING_HOVER_OUTSET_X}>
            <View testID="briefing-v2-archive-list" style={{ gap: 4, paddingTop: 8 }}>
              {(() => {
                const renderArchiveEntry = (
                  entryAcc: () => ChronologicalArchiveEntry<ReleaseRecord, TaskCardRecord>,
                  opts?: { showProjectTag?: boolean },
                ) => {
                  const entry = () => entryAcc();
                  const proj = () => projectById().get(entry().projectId) ?? null;
                  const showProjectTag = Boolean(opts?.showProjectTag);
                  return (
                    <If
                      when={entry().kind === "release"}
                      else={renderRoundCard(
                        () => (entry() as { kind: "routine"; card: TaskCardRecord }).card,
                        { compactArchive: true, showProjectTag },
                      )}
                    >
                      {() => {
                        const rel = () => (entry() as { kind: "release"; release: ReleaseRecord }).release;
                        const relCards = () =>
                          allCards()
                            .filter((c) => c.releaseId === rel().id || rel().cardIds.includes(c.id))
                            .sort((a, b) => a.seq - b.seq);
                        const isOpen = () => Boolean(expandedReleaseIds()[rel().id]);
                        const channelLabel = () =>
                          rel().profileName || (rel().channels.length > 0 ? rel().channels.join(" · ") : "");
                        return (
                          <View
                            testID={`briefing-v2-release-pkg-${rel().id}`}
                            style={{ gap: 0 }}
                          >
                            <View
                              role="button"
                              testID={`briefing-v2-release-pkg-toggle-${rel().id}`}
                              accessibilityState={{ expanded: isOpen() }}
                              onPress={() => toggleReleasePkg(rel().id)}
                              hoverStyle={{ backgroundColor: props.palette().bgHover }}
                              style={{
                                ...HOVER_TRANSITION,
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 6,
                                marginHorizontal: -BRIEFING_HOVER_OUTSET_X,
                                paddingHorizontal: BRIEFING_HOVER_OUTSET_X,
                                paddingVertical: 5,
                                borderRadius: props.palette().radius.sm,
                                cursor: "pointer",
                              }}
                            >
                              <View style={{ flexDirection: "row", alignItems: "center", gap: BRIEFING_ICON_GAP, flex: 1, minWidth: 0 }}>
                                <View
                                  testID={`briefing-v2-release-pkg-icon-${rel().id}`}
                                  style={{ width: BRIEFING_ICON_SLOT_W, alignItems: "center", justifyContent: "center", flexShrink: 0 }}
                                >
                                  <SolarIcon name="box" size={12} color={props.palette().greenText} />
                                </View>
                                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11.5), fontWeight: "700", color: props.palette().greenText }}>
                                  {rel().code}
                                </Text>
                                <If when={showProjectTag && Boolean(proj()?.name)}>
                                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: props.palette().textPrimary, numberOfLines: 1, flexShrink: 1 }}>
                                    {proj()!.name}
                                  </Text>
                                </If>
                                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().textMuted }}>
                                  {shortSha(rel().targetCommit)}
                                </Text>
                                <If when={Boolean(channelLabel())}>
                                  <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: props.palette().accentText }}>
                                    {channelLabel()}
                                  </Text>
                                </If>
                              </View>
                              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                                <If when={relCards().length > 0}>
                                  <Text
                                    testID={`briefing-v2-release-pkg-count-${rel().id}`}
                                    style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().textMuted, fontVariant: ["tabular-nums"] }}
                                  >
                                    {t(store.locale(), "briefingV2.cardCount", { count: relCards().length })}
                                  </Text>
                                </If>
                                <If when={Boolean(rel().releasedAt)}>
                                  <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().textFaint }}>
                                    {formatShortAge(rel().releasedAt, store.coarseNowTick())}
                                  </Text>
                                </If>
                              </View>
                            </View>

                            <MeasuredReveal open={isOpen} horizontalBleed={BRIEFING_HOVER_OUTSET_X}>
                              <View
                                testID={`briefing-v2-release-pkg-cards-${rel().id}`}
                                style={{ paddingLeft: PROJECT_NAME_ALIGN_X, paddingTop: 2, gap: 2 }}
                              >
                                <Each of={relCards()} key={(c) => c.id}>
                                  {(cardAcc) => renderRoundCard(cardAcc, { compactArchive: true })}
                                </Each>
                                <If when={rel().untrackedCommits.length > 0}>
                                  <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().textFaint, paddingHorizontal: 0, paddingVertical: 2 }}>
                                    {t(store.locale(), "briefingV2.untrackedCommits", {
                                      count: rel().untrackedCommits.length,
                                    })}
                                  </Text>
                                </If>
                              </View>
                            </MeasuredReveal>
                          </View>
                        );
                      }}
                    </If>
                  );
                };

                return (
                  <If
                    when={isArchiveGroupedByProject()}
                    else={
                      <View testID="briefing-v2-archive-flat-list" style={{ gap: 2 }}>
                        <Each of={chronologicalArchiveEntries()} key={(e) => e.id}>
                          {(entryAcc) => renderArchiveEntry(entryAcc, { showProjectTag: false })}
                        </Each>
                      </View>
                    }
                  >
                    <View testID="briefing-v2-archive-groups" style={{ gap: 4 }}>
                      <Each of={archiveProjectGroups()} key={(g) => g.projectId}>
                        {(groupAcc) => {
                          const grp = () => groupAcc();
                          const expanded = () =>
                            isBriefingProjectExpanded("archive", archiveProjectExpanded(), grp().projectId);
                          return (
                            <View testID={`briefing-v2-archive-group-${grp().projectId}`} style={{ gap: 0 }}>
                              <View
                                role="button"
                                testID={`briefing-v2-archive-proj-toggle-${grp().projectId}`}
                                accessibilityState={{ expanded: expanded() }}
                                onPress={() =>
                                  archiveProjectExpanded.update((cur) =>
                                    toggleBriefingProjectExpanded("archive", cur, grp().projectId),
                                  )
                                }
                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                style={{
                                  ...HOVER_TRANSITION,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 6,
                                  marginHorizontal: -BRIEFING_HOVER_OUTSET_X,
                                  paddingHorizontal: BRIEFING_HOVER_OUTSET_X,
                                  paddingVertical: 4,
                                  borderRadius: props.palette().radius.sm,
                                  cursor: "pointer",
                                }}
                              >
                                {renderProjectBadge(
                                  () => projectById().get(grp().projectId) ?? null,
                                  () => grp().projectId,
                                )}
                                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                                  <If when={Boolean(grp().latestReleaseCode)}>
                                    <View
                                      testID={`briefing-v2-archive-proj-latest-rel-${grp().projectId}`}
                                      style={{
                                        flexDirection: "row",
                                        alignItems: "center",
                                        gap: 3,
                                        paddingHorizontal: 5,
                                        paddingVertical: 1,
                                        borderRadius: props.palette().radius.sm,
                                        backgroundColor: props.palette().greenTint,
                                      }}
                                    >
                                      <SolarIcon name="box" size={10} color={props.palette().greenText} />
                                      <Text
                                        style={{
                                          fontFamily: FONT_MONO,
                                          fontSize: fs(10),
                                          fontWeight: "600",
                                          color: props.palette().greenText,
                                        }}
                                      >
                                        {grp().latestReleaseCode!}
                                      </Text>
                                    </View>
                                  </If>
                                  <Text
                                    testID={`briefing-v2-archive-proj-count-${grp().projectId}`}
                                    style={{
                                      fontFamily: FONT_MONO,
                                      fontSize: fs(11),
                                      color: props.palette().textFaint,
                                      fontVariant: ["tabular-nums"],
                                    }}
                                  >
                                    {String(grp().entries.length)}
                                  </Text>
                                </View>
                              </View>
                              <LazyCollapsible
                                open={expanded}
                                horizontalBleed={BRIEFING_HOVER_OUTSET_X}
                                content={() => (
                                  <View
                                    testID={`briefing-v2-archive-proj-body-${grp().projectId}`}
                                    style={{ gap: 2, paddingLeft: PROJECT_NAME_ALIGN_X, paddingTop: 4 }}
                                  >
                                    <Each of={grp().entries} key={(e) => e.id}>
                                      {(entryAcc) => renderArchiveEntry(entryAcc, { showProjectTag: false })}
                                    </Each>
                                  </View>
                                )}
                              />
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </If>
                );
              })()}
            </View>
          </MeasuredReveal>
        </View>
      </If>
    </View>
  );
}
