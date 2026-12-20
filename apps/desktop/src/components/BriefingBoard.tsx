import { Text, View, type BoxShadowLayer, type JSX } from "nsh";
import { Tooltip } from "nsh/base";
import type { PendingDecisionRef } from "../client/annaClient";
import type { DecisionCard, Project } from "../client/types";
import { formatModelSelectionSummary } from "../../../../packages/shared/src/model-display";
import { t, type Locale } from "../i18n";
import { HOVER_TRANSITION } from "../theme/motion";
import {
  FONT_MONO,
  FONT_SANS,
  floatingSurfaceStyle,
  shouldSuppressScrollCardShadow,
  type NordPalette,
  fs,
} from "../theme/nord";

// ---------------------------------------------------------------------------
// Shared Briefing Chrome, Layout Tokens & Utilities (used by V2 Briefing,
// DeliverablesPanel, OverviewPane, AutomationsView, HooksView, Settings, etc.)
// ---------------------------------------------------------------------------

/**
 * Formats a timestamp into a compact, single-token relative age string:
 * - `< 1 min`: `<1m`
 * - `1..59 min`: `1m`, `18m`, `59m`
 * - `1..23 hr`: `1h` (omits `0m`), `1h3m`, `12h45m`
 * - `>= 24 hr`: `1d` (omits `0h`), `1d2h`, `1d4h`
 */
export function formatCompactRelativeAge(
  timestampMs: number | null | undefined,
  nowMs: number = Date.now(),
): string {
  if (typeof timestampMs !== "number" || !Number.isFinite(timestampMs) || timestampMs <= 0) {
    return "";
  }
  const diffMs = Math.max(0, nowMs - timestampMs);
  if (diffMs < 60_000) return "<1m";
  const totalMinutes = Math.floor(diffMs / 60_000);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const totalHours = Math.floor(totalMinutes / 60);
  if (totalHours < 24) {
    const remMinutes = totalMinutes % 60;
    return remMinutes === 0 ? `${totalHours}h` : `${totalHours}h${remMinutes}m`;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours === 0 ? `${days}d` : `${days}d${remHours}h`;
}

export const GLOBAL_ARCHIVE_GROUP_KEY = "__global__";

export interface ResolvedDecisionRef {
  project: Project;
  card: DecisionCard;
  time: string;
  ts: number;
}

export interface BriefingResolvedDecisionProjectGroup {
  groupKey: string;
  project: Project | null;
  items: ResolvedDecisionRef[];
}

export const BRIEFING_TASK_LIST_LAYOUT = {
  leadingSlotSize: 14,
  leadingGap: 6,
  projectHeaderPaddingLeft: 0,
  projectHeaderPaddingRight: 4,
  taskCardIndentLeft: 20,
} as const;

export const BRIEFING_LIST_ROW_LAYOUT = {
  rowGap: 7,
  rowPaddingHorizontal: 9,
  rowPaddingVertical: 6,
  trailingGap: 5,
  rowStackGap: 4,
  groupStackGap: 8,
} as const;

export interface BriefingCardChrome {
  cardBg: string;
  surfaceBg: string;
  elevatedBg: string;
  chipBg: string;
  borderColor: string;
  elevatedBorderColor: string;
  radius: number;
  cardShadow: BoxShadowLayer[] | undefined;
  elevatedShadow: BoxShadowLayer[] | undefined;
}

export function resolveCardChrome(p: NordPalette): BriefingCardChrome {
  const isLight = p.mode === "light";
  const suppressShadow = shouldSuppressScrollCardShadow();
  return {
    cardBg: p.bgElevated,
    surfaceBg: p.bgSurface,
    elevatedBg: isLight ? p.bgInput : p.bgElevated,
    chipBg: p.bgHeader,
    borderColor: suppressShadow ? p.lineDefault : p.lineSubtle,
    elevatedBorderColor: suppressShadow ? p.lineStrong : p.lineDefault,
    radius: p.radius.md,
    cardShadow: suppressShadow
      ? undefined
      : [
          {
            x: 0,
            y: 1,
            blur: isLight ? 3 : 4,
            spread: 0,
            color: isLight ? "rgba(46, 52, 64, 0.06)" : "rgba(15, 19, 26, 0.22)",
          },
        ],
    elevatedShadow: suppressShadow
      ? undefined
      : [
          {
            x: 0,
            y: 2,
            blur: isLight ? 6 : 8,
            spread: 0,
            color: isLight ? "rgba(46, 52, 64, 0.09)" : "rgba(12, 16, 22, 0.32)",
          },
        ],
  };
}

/** Rows each paged drawer group shows at first, and adds per "show more". */
export const BRIEFING_ARCHIVE_PAGE_SIZE = 10;

export interface BriefingListPage<T> {
  visible: T[];
  remaining: number;
  limit: number;
  total: number;
}

export function sliceArchivedGroupItems<T>(
  items: readonly T[],
  limit: number = BRIEFING_ARCHIVE_PAGE_SIZE,
): BriefingListPage<T> {
  const safeLimit = Math.max(
    BRIEFING_ARCHIVE_PAGE_SIZE,
    Number.isFinite(limit) ? Math.floor(limit) : items.length,
  );
  const visible = items.slice(0, safeLimit);
  return {
    visible,
    remaining: Math.max(0, items.length - visible.length),
    limit: safeLimit,
    total: items.length,
  };
}

/**
 * Groups resolved/archived decision cards by project (newest first within each group),
 * with unattributed / global items placed in a dedicated fallback group at the end.
 */
export function groupResolvedDecisionsByProject(
  items: readonly ResolvedDecisionRef[],
): BriefingResolvedDecisionProjectGroup[] {
  const byKey = new Map<string, BriefingResolvedDecisionProjectGroup>();
  for (const item of items) {
    const hasProject = Boolean(item.project && item.project.id);
    const groupKey = hasProject ? item.project.id : GLOBAL_ARCHIVE_GROUP_KEY;
    let group = byKey.get(groupKey);
    if (!group) {
      group = {
        groupKey,
        project: hasProject ? item.project : null,
        items: [],
      };
      byKey.set(groupKey, group);
    }
    group.items.push(item);
  }
  const groups = Array.from(byKey.values());
  for (const group of groups) {
    group.items.sort((a, b) => b.ts - a.ts);
  }
  groups.sort((a, b) => {
    if (a.project === null && b.project !== null) return 1;
    if (b.project === null && a.project !== null) return -1;
    const aNewest = a.items[0]?.ts ?? 0;
    const bNewest = b.items[0]?.ts ?? 0;
    return bNewest - aNewest;
  });
  return groups;
}

/**
 * Formats a sub-agent's model identifier together with its uppercase thinking intensity
 * (`gemini-4-carbon HIGH`), omitting context and omitting thinking cleanly when empty/unset.
 */
export function formatModelWithThinking(
  modelId: string | null | undefined,
  thinking: string | null | undefined,
  modelLabel?: string | null,
): string {
  const model = (modelLabel ?? "").trim() || (modelId ?? "").trim();
  if (!model) return "";
  return formatModelSelectionSummary({
    modelLabel,
    modelId,
    thinking,
    includeContext: false,
  });
}

/**
 * Deduplicates pending decision cards safely on the frontend by:
 * 1. Exact card id, and
 * 2. `(projectId, agentId, trimmedTitle)` — keeping the newest entry (later in list wins).
 */
export function dedupePendingDecisions(
  items: readonly PendingDecisionRef[],
): PendingDecisionRef[] {
  const byId = new Set<string>();
  const byLogicalKey = new Set<string>();
  const keptReversed: PendingDecisionRef[] = [];

  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (!item || item.card.status !== "pending") continue;
    if (byId.has(item.card.id)) continue;
    const logicalKey = `${item.project.id}\u0000${item.card.agentId ?? ""}\u0000${item.card.title.trim()}`;
    if (byLogicalKey.has(logicalKey)) continue;
    byId.add(item.card.id);
    byLogicalKey.add(logicalKey);
    keptReversed.push(item);
  }

  keptReversed.reverse();
  return keptReversed;
}

/**
 * Collects all resolved decision cards across projects (deduplicated by id, newest first)
 * for the bottom collapsible "Archived Decisions" section.
 */
export function collectResolvedDecisions(
  projects: readonly Project[],
): ResolvedDecisionRef[] {
  const seenIds = new Set<string>();
  const out: Array<ResolvedDecisionRef & { order: number }> = [];
  let order = 0;

  for (const project of projects) {
    for (const msg of project.messages) {
      if (msg.kind !== "decision" || !msg.card || msg.card.status !== "resolved") continue;
      if (seenIds.has(msg.card.id)) continue;
      seenIds.add(msg.card.id);
      out.push({
        project,
        card: msg.card,
        time: msg.card.resolvedAt || msg.time || "—",
        ts: msg.createdAt ?? 0,
        order: order++,
      });
    }
  }

  out.sort((a, b) => (b.ts !== a.ts ? b.ts - a.ts : b.order - a.order));
  return out.map(({ project, card, time, ts }) => ({ project, card, time, ts }));
}

/** Compact hover hint bubble shared by briefing icon buttons and list badges. */
export function BriefingHintTooltip(props: { palette: () => NordPalette; text: () => string }) {
  return (
    <Tooltip
      placement="top"
      offset={6}
      delay={180}
      style={{
        ...floatingSurfaceStyle(props.palette()),
        borderRadius: props.palette().radius.sm,
        paddingHorizontal: 8,
        paddingVertical: 4,
      }}
    >
      <Text
        style={{
          fontFamily: FONT_SANS,
          fontSize: fs(11),
          fontWeight: "600",
          color: props.palette().textPrimary,
        }}
      >
        {props.text()}
      </Text>
    </Tooltip>
  );
}

/**
 * Compact pager under a paged standard list group: `展开更多（剩余 N 条） · 展开全部 · 收起`.
 * Renders nothing while the group fits in one page.
 */
export function BriefingListPager(props: {
  testID: string;
  testIDPrefix: string;
  palette: () => NordPalette;
  locale: () => Locale;
  page: () => BriefingListPage<unknown>;
  onShowMore: () => void;
  onShowAll: () => void;
  onShowLess: () => void;
}) {
  const canShowMore = () => props.page().remaining > 0;
  const canShowAll = () => props.page().remaining > BRIEFING_ARCHIVE_PAGE_SIZE;
  const canShowLess = () =>
    props.page().limit > BRIEFING_ARCHIVE_PAGE_SIZE && props.page().total > BRIEFING_ARCHIVE_PAGE_SIZE;
  const PAGER_BUTTON_PADDING = 6;
  const pagerButton = (
    testID: string,
    label: () => string,
    onPress: () => void,
    emphasized: boolean,
  ) => (
    <View
      role="button"
      testID={testID}
      onPress={onPress}
      hoverStyle={{ backgroundColor: props.palette().bgHover }}
      style={{
        ...HOVER_TRANSITION,
        paddingHorizontal: PAGER_BUTTON_PADDING,
        paddingVertical: 3,
        borderRadius: props.palette().radius.sm,
        cursor: "pointer",
      }}
    >
      <Text
        style={{
          fontFamily: FONT_SANS,
          fontSize: fs(11),
          fontWeight: emphasized ? "600" : "400",
          color: emphasized ? props.palette().textSecondary : props.palette().textMuted,
          numberOfLines: 1,
        }}
      >
        {label()}
      </Text>
    </View>
  );
  return (
    <If when={canShowMore() || canShowLess()}>
      <View
        testID={props.testID}
        style={{
          flexDirection: "row",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 2,
          paddingLeft:
            BRIEFING_LIST_ROW_LAYOUT.rowPaddingHorizontal +
            BRIEFING_TASK_LIST_LAYOUT.leadingSlotSize +
            BRIEFING_LIST_ROW_LAYOUT.rowGap -
            PAGER_BUTTON_PADDING,
        }}
      >
        <If when={canShowMore()}>
          {pagerButton(
            `${props.testIDPrefix}-show-more`,
            () =>
              t(props.locale(), "briefingBoard.archiveShowMore", {
                count: props.page().remaining,
              }),
            props.onShowMore,
            true,
          )}
        </If>
        <If when={canShowAll()}>
          {pagerButton(
            `${props.testIDPrefix}-show-all`,
            () => t(props.locale(), "briefingBoard.archiveShowAll"),
            props.onShowAll,
            false,
          )}
        </If>
        <If when={canShowLess()}>
          {pagerButton(
            `${props.testIDPrefix}-show-less`,
            () => t(props.locale(), "briefingBoard.archiveShowLess"),
            props.onShowLess,
            false,
          )}
        </If>
      </View>
    </If>
  );
}

/**
 * Standard briefing card title row: `[leading icon slot] [MONO title] [count]`.
 */
export function BriefingCardTitle(props: {
  titleTestID?: string;
  countTestID?: string;
  leadingTestID?: string;
  palette: () => NordPalette;
  leading: JSX.Element;
  title: () => string;
  count: () => string;
  countColor?: () => string;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: BRIEFING_TASK_LIST_LAYOUT.leadingGap,
        flexShrink: 1,
        minWidth: 0,
      }}
    >
      <View
        testID={props.leadingTestID}
        style={{
          width: BRIEFING_TASK_LIST_LAYOUT.leadingSlotSize,
          height: BRIEFING_TASK_LIST_LAYOUT.leadingSlotSize,
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
        }}
      >
        {props.leading}
      </View>
      <Text
        testID={props.titleTestID}
        style={{
          fontFamily: FONT_MONO,
          fontSize: fs(12),
          fontWeight: "700",
          color: props.palette().textPrimary,
          numberOfLines: 1,
        }}
      >
        {props.title()}
      </Text>
      <Text
        testID={props.countTestID}
        style={{
          fontFamily: FONT_MONO,
          fontSize: fs(11),
          fontWeight: "500",
          fontVariant: ["tabular-nums"],
          color: props.countColor?.() ?? props.palette().textMuted,
        }}
      >
        {props.count()}
      </Text>
    </View>
  );
}
