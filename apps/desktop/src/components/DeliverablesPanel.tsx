import { cleanup, computed, signal, Text, View } from "nsh";
import { STATUS_BADGE_PILL_RADIUS, statusBadgeBoxStyle, statusBadgeTextStyle } from "./Badge";
import { LazyCollapsible } from "./MeasuredReveal";
import type { AnnaStore } from "../client/annaClient";
import type { DeliverableItem, DeliverableKind, Project } from "../client/types";
import { t, type Locale } from "../i18n";
import { HOVER_TRANSITION, isAppMotionReduced } from "../theme/motion";
import {
  FONT_MONO,
  FONT_SANS,
  resolveProjectAccent,
  type NordPalette,
  type ThemeMode,
  fs,
  lh,
} from "../theme/nord";
import {
  BRIEFING_ARCHIVE_PAGE_SIZE,
  BRIEFING_LIST_ROW_LAYOUT,
  BRIEFING_TASK_LIST_LAYOUT,
  BriefingCardTitle,
  BriefingHintTooltip,
  BriefingListPager,
  formatCompactRelativeAge,
  resolveCardChrome,
  sliceArchivedGroupItems,
} from "./BriefingBoard";
import { SolarIcon, type SolarIconName } from "./Icons";

export interface DeliverablesPanelProps {
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  projectIdFilter?: () => string | null;
  /** Optional hoisted state signals so top/bottom slot transitions preserve open history drawer & paging. */
  historyOpenState?: { (): boolean; set: (v: boolean) => void };
  historyLimitState?: { (): number; set: (v: number) => void };
}

export interface DeliverableKindVisual {
  icon: SolarIconName;
  color: string;
  bg: string;
  labelKey:
    | "deliverables.kind.image"
    | "deliverables.kind.doc"
    | "deliverables.kind.web"
    | "deliverables.kind.exe"
    | "deliverables.kind.archive"
    | "deliverables.kind.folder"
    | "deliverables.kind.other";
}

/** True when a deliverable points to an external HTTP(S) URL (not a local filesystem path). */
export function isDeliverableWebUrl(targetPath: string): boolean {
  return /^https?:\/\//i.test(targetPath.trim());
}

/** Resolves icon, theme-safe tint/color, and i18n label key for each deliverable kind. */
export function resolveDeliverableKindVisual(
  kind: DeliverableKind,
  palette: NordPalette,
): DeliverableKindVisual {
  const chrome = resolveCardChrome(palette);
  const isLight = palette.mode === "light";
  switch (kind) {
    case "image":
      return {
        icon: "image",
        color: isLight ? "#8B5E83" : "#B48EAD",
        bg: isLight ? "rgba(139, 94, 131, 0.12)" : "rgba(180, 142, 173, 0.16)",
        labelKey: "deliverables.kind.image",
      };
    case "doc":
      return {
        icon: "file-text",
        color: palette.accentText,
        bg: palette.accentTint,
        labelKey: "deliverables.kind.doc",
      };
    case "web":
      return {
        icon: "globe",
        color: palette.greenText,
        bg: palette.greenTint,
        labelKey: "deliverables.kind.web",
      };
    case "exe":
      return {
        icon: "bolt",
        color: palette.amberText,
        bg: palette.amberTint,
        labelKey: "deliverables.kind.exe",
      };
    case "archive":
      return {
        icon: "folder-tree",
        color: palette.textSecondary,
        bg: chrome.chipBg,
        labelKey: "deliverables.kind.archive",
      };
    case "folder":
      return {
        icon: "folder",
        color: palette.amberText,
        bg: palette.amberTint,
        labelKey: "deliverables.kind.folder",
      };
    default:
      return {
        icon: "file-code",
        color: palette.textSecondary,
        bg: chrome.chipBg,
        labelKey: "deliverables.kind.other",
      };
  }
}

/** Partitions deliverables into pending (newest first) and archived (newest first), optionally scoped by project. */
export function partitionDeliverables(
  items: readonly DeliverableItem[],
  projectIdFilter?: string | null,
): { pending: DeliverableItem[]; archived: DeliverableItem[] } {
  const pid = projectIdFilter?.trim() || null;
  const scoped = pid ? items.filter((item) => item.projectId === pid) : items;
  const pending: DeliverableItem[] = [];
  const archived: DeliverableItem[] = [];
  for (const item of scoped) {
    if (item.status === "archived") {
      archived.push(item);
    } else {
      pending.push(item);
    }
  }
  pending.sort((a, b) => b.createdAt - a.createdAt);
  archived.sort(
    (a, b) =>
      (b.archivedAt ?? b.updatedAt ?? b.createdAt) - (a.archivedAt ?? a.updatedAt ?? a.createdAt),
  );
  return { pending, archived };
}

function DeliverableActionIconButton(props: {
  testID: string;
  palette: () => NordPalette;
  icon: SolarIconName;
  iconColor?: () => string;
  hoverBg?: () => string;
  tooltipText: () => string;
  onAction: () => void;
  onBeforePress: () => void;
}) {
  const hovered = signal(false);
  return (
    <View
      role="button"
      testID={props.testID}
      accessibilityLabel={props.tooltipText()}
      tooltip={<BriefingHintTooltip palette={props.palette} text={props.tooltipText} />}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onPress={(e) => {
        (e as unknown as { stopPropagation?: () => void })?.stopPropagation?.();
        props.onBeforePress();
        props.onAction();
      }}
      hoverStyle={{ backgroundColor: props.hoverBg?.() ?? props.palette().bgActive }}
      style={{
        ...HOVER_TRANSITION,
        width: 22,
        height: 22,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: props.palette().radius.sm,
        backgroundColor: hovered()
          ? (props.hoverBg?.() ?? props.palette().bgActive)
          : "transparent",
        cursor: "pointer",
        flexShrink: 0,
      }}
    >
      <SolarIcon
        name={props.icon}
        size={12}
        color={props.iconColor?.() ?? props.palette().textSecondary}
      />
    </View>
  );
}

function DeliverableRow(props: {
  item: () => DeliverableItem;
  mode: "pending" | "archived";
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  locale: () => Locale;
  projectById: () => Map<string, Project>;
  onOpen: (item: DeliverableItem) => void;
  onReveal: (item: DeliverableItem) => void;
  onArchive: (id: string) => void;
  onUnarchive: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const chrome = () => resolveCardChrome(props.palette());
  const visual = () => resolveDeliverableKindVisual(props.item().kind, props.palette());
  const isLocal = () => !isDeliverableWebUrl(props.item().path);
  const isViewed = () => props.mode === "pending" && props.item().viewedAt !== null;
  const matchedProject = () => {
    const pid = props.item().projectId;
    return pid ? (props.projectById().get(pid) ?? null) : null;
  };
  const projectColor = () => {
    const proj = matchedProject();
    return proj
      ? resolveProjectAccent(proj.accentIndex, props.themeMode()).color
      : props.palette().accentText;
  };
  const projectLabel = () => props.item().projectName || matchedProject()?.name || null;
  const ageText = () =>
    formatCompactRelativeAge(
      props.mode === "archived"
        ? (props.item().archivedAt ?? props.item().updatedAt ?? props.item().createdAt)
        : props.item().createdAt,
    );

  // Double guard against bubbling: clicking an inline trailing button never also opens the file.
  let suppressRowPress = false;
  const markActionInteraction = () => {
    suppressRowPress = true;
    queueMicrotask(() => {
      suppressRowPress = false;
    });
  };
  const handleRowPress = () => {
    if (suppressRowPress) return;
    props.onOpen(props.item());
  };

  return (
    <View
      role="button"
      testID={`deliverable-row-${props.item().id}`}
      accessibilityLabel={t(props.locale(), "deliverables.openHint", { path: props.item().path })}
      tooltip={
        <BriefingHintTooltip
          palette={props.palette}
          text={() => t(props.locale(), "deliverables.openHint", { path: props.item().path })}
        />
      }
      onPress={handleRowPress}
      hoverStyle={{ backgroundColor: props.palette().bgHover }}
      style={{
        ...HOVER_TRANSITION,
        flexDirection: "row",
        alignItems: "center",
        gap: BRIEFING_LIST_ROW_LAYOUT.rowGap,
        paddingHorizontal: BRIEFING_LIST_ROW_LAYOUT.rowPaddingHorizontal,
        paddingVertical: BRIEFING_LIST_ROW_LAYOUT.rowPaddingVertical,
        borderRadius: props.palette().radius.sm,
        backgroundColor: chrome().surfaceBg,
        cursor: "pointer",
      }}
    >
      {/* Kind icon badge */}
      <View
        testID={`deliverable-kind-icon-${props.item().id}`}
        style={{
          width: 24,
          height: 24,
          borderRadius: props.palette().radius.sm,
          backgroundColor: visual().bg,
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
        }}
      >
        <SolarIcon name={visual().icon} size={13} color={visual().color} />
      </View>

      {/* Center: Title + Badges + Optional Summary + Source Meta */}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5, minWidth: 0 }}>
          <Text
            testID={`deliverable-title-${props.item().id}`}
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(12),
              lineHeight: lh(17),
              fontWeight: props.mode === "pending" && !isViewed() ? "600" : "400",
              color:
                props.mode === "archived" || isViewed()
                  ? props.palette().textSecondary
                  : props.palette().textPrimary,
              numberOfLines: 1,
              flexShrink: 1,
              minWidth: 0,
            }}
          >
            {props.item().title}
          </Text>

          <View
            testID={`deliverable-kind-badge-${props.item().id}`}
            style={{
              ...statusBadgeBoxStyle(props.palette(), "neutral", { compact: true }),
              backgroundColor: visual().bg,
            }}
          >
            <Text
              style={{
                ...statusBadgeTextStyle(props.palette(), "neutral", { compact: true }),
                color: visual().color,
              }}
            >
              {t(props.locale(), visual().labelKey)}
            </Text>
          </View>

          <If when={isViewed()}>
            <View
              testID={`deliverable-viewed-badge-${props.item().id}`}
              style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}
            >
              <Text style={statusBadgeTextStyle(props.palette(), "neutral", { compact: true })}>
                {t(props.locale(), "deliverables.viewedBadge")}
              </Text>
            </View>
          </If>
        </View>

        <If when={Boolean(props.item().summary)}>
          <Text
            testID={`deliverable-summary-${props.item().id}`}
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(11),
              lineHeight: lh(15),
              color: props.palette().textMuted,
              numberOfLines: 1,
            }}
          >
            {props.item().summary!}
          </Text>
        </If>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "nowrap", minWidth: 0 }}>
          <If when={Boolean(projectLabel())}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, minWidth: 0 }}>
              <View
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: props.palette().radius.pill,
                  backgroundColor: projectColor(),
                  flexShrink: 0,
                }}
              />
              <Text
                testID={`deliverable-project-${props.item().id}`}
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(10),
                  lineHeight: lh(14),
                  color: props.palette().textSecondary,
                  numberOfLines: 1,
                  flexShrink: 1,
                }}
              >
                {projectLabel()!}
              </Text>
            </View>
          </If>

          <If when={Boolean(props.item().workerCode)}>
            <Text
              testID={`deliverable-worker-${props.item().id}`}
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(10),
                lineHeight: lh(14),
                fontWeight: "600",
                color: projectColor(),
                flexShrink: 0,
                numberOfLines: 1,
              }}
            >
              {props.item().workerCode!}
            </Text>
          </If>

          <If when={ageText().length > 0}>
            <Text
              testID={`deliverable-age-${props.item().id}`}
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(10),
                lineHeight: lh(14),
                color: props.palette().textFaint,
                fontVariant: ["tabular-nums"],
                flexShrink: 0,
                numberOfLines: 1,
              }}
            >
              {ageText()}
            </Text>
          </If>
        </View>
      </View>

      {/* Trailing lightweight action buttons */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 2,
          flexShrink: 0,
        }}
      >
        <If when={isLocal()}>
          <DeliverableActionIconButton
            testID={`deliverable-reveal-${props.item().id}`}
            palette={props.palette}
            icon="folder"
            tooltipText={() => t(props.locale(), "deliverables.revealAction")}
            onBeforePress={markActionInteraction}
            onAction={() => props.onReveal(props.item())}
          />
        </If>

        <If
          when={props.mode === "pending"}
          else={
            <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
              <DeliverableActionIconButton
                testID={`deliverable-unarchive-${props.item().id}`}
                palette={props.palette}
                icon="restore"
                tooltipText={() => t(props.locale(), "deliverables.unarchiveAction")}
                onBeforePress={markActionInteraction}
                onAction={() => props.onUnarchive(props.item().id)}
              />
              <DeliverableActionIconButton
                testID={`deliverable-delete-${props.item().id}`}
                palette={props.palette}
                icon="trash"
                iconColor={() => props.palette().redText}
                hoverBg={() => props.palette().redTint}
                tooltipText={() => t(props.locale(), "deliverables.deleteAction")}
                onBeforePress={markActionInteraction}
                onAction={() => props.onDelete(props.item().id)}
              />
            </View>
          }
        >
          <DeliverableActionIconButton
            testID={`deliverable-archive-${props.item().id}`}
            palette={props.palette}
            icon="check"
            iconColor={() => props.palette().greenText}
            hoverBg={() => props.palette().greenTint}
            tooltipText={() => t(props.locale(), "deliverables.archiveAction")}
            onBeforePress={markActionInteraction}
            onAction={() => props.onArchive(props.item().id)}
          />
        </If>
      </View>
    </View>
  );
}

/**
 * Briefing 「交付面板」 mounted directly above 「项目概览」 in `OverviewPane`.
 * - Auto-collapses to a single compact strip (`交付物 · 暂无待看` + `历史交付 (N)`) when pending === 0.
 * - Auto-expands whenever pending deliverables exist.
 * - Provides 10-per-page expandable 「历史交付物」 with open, reveal, unarchive, and delete record actions.
 */
export function DeliverablesPanel(props: DeliverablesPanelProps) {
  const { store } = props;
  const chrome = () => resolveCardChrome(props.palette());
  const locale = () => store.locale();

  const localHistoryOpen = signal(false);
  const localHistoryLimit = signal(BRIEFING_ARCHIVE_PAGE_SIZE);
  const historyOpen = props.historyOpenState ?? localHistoryOpen;
  const historyLimit = props.historyLimitState ?? localHistoryLimit;
  const actionNotice = signal<string | null>(null);
  let actionNoticeTimer: ReturnType<typeof setTimeout> | null = null;
  const clearActionNoticeTimer = () => {
    if (actionNoticeTimer !== null) {
      clearTimeout(actionNoticeTimer);
      actionNoticeTimer = null;
    }
  };
  const dismissActionNotice = () => {
    clearActionNoticeTimer();
    actionNotice.set(null);
  };
  const showActionNotice = (message: string) => {
    clearActionNoticeTimer();
    actionNotice.set(message);
    actionNoticeTimer = setTimeout(() => {
      actionNoticeTimer = null;
      actionNotice.set(null);
    }, 4500);
  };
  cleanup(clearActionNoticeTimer);

  const toggleHistory = () => {
    const next = !historyOpen();
    historyOpen.set(next);
    if (!next) {
      historyLimit.set(BRIEFING_ARCHIVE_PAGE_SIZE);
    }
  };

  const partitioned = computed(() =>
    partitionDeliverables(store.deliverables(), props.projectIdFilter?.() ?? null),
  );
  const pendingItems = () => partitioned().pending;
  const archivedItems = () => partitioned().archived;
  const hasPending = () => pendingItems().length > 0;

  const archivedPage = computed(() =>
    sliceArchivedGroupItems(archivedItems(), historyLimit()),
  );

  const projectById = computed(() => {
    const map = new Map<string, Project>();
    for (const proj of store.projects()) {
      map.set(proj.id, proj);
    }
    return map;
  });

  const handleOpen = (item: DeliverableItem) => {
    void store.openDeliverable(item).then((ok) => {
      if (!ok) {
        const failedPath = store.lastFileOpenError()?.path || item.path;
        showActionNotice(t(locale(), "deliverables.openFailed", { path: failedPath }));
      } else {
        dismissActionNotice();
      }
    });
  };
  const handleReveal = (item: DeliverableItem) => {
    void store.revealDeliverable(item).then((ok) => {
      if (!ok) {
        const failedPath = store.lastFileOpenError()?.path || item.path;
        showActionNotice(t(locale(), "deliverables.revealFailed", { path: failedPath }));
      } else {
        dismissActionNotice();
      }
    });
  };
  const handleArchive = (id: string) => {
    void store.archiveDeliverable(id);
  };
  const handleUnarchive = (id: string) => {
    void store.unarchiveDeliverable(id);
  };
  const handleDelete = (id: string) => {
    void store.deleteDeliverable(id);
  };
  const handleArchiveAll = () => {
    void store.archiveAllDeliverables(props.projectIdFilter?.() ?? undefined);
  };

  return (
    <If when={hasPending() || archivedItems().length > 0}>
    <View
      testID="briefing-deliverables-panel"
      style={{
        backgroundColor: chrome().cardBg,
        borderWidth: 1,
        borderColor: chrome().borderColor,
        borderRadius: chrome().radius,
        boxShadow: chrome().cardShadow,
        paddingHorizontal: 11,
        paddingVertical: hasPending() || historyOpen() ? 10 : 7,
        gap: hasPending() || historyOpen() ? 8 : 0,
        overflow: "hidden",
      }}
    >
      {/* Header Row: compact single line when pending === 0, full card header when pending > 0 */}
      <View
        testID="briefing-deliverables-header"
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <If
          when={hasPending()}
          else={
            <View
              testID="briefing-deliverables-empty-compact"
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: BRIEFING_TASK_LIST_LAYOUT.leadingGap,
                flexShrink: 1,
                minWidth: 0,
              }}
            >
              <View
                style={{
                  width: BRIEFING_TASK_LIST_LAYOUT.leadingSlotSize,
                  height: BRIEFING_TASK_LIST_LAYOUT.leadingSlotSize,
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                <SolarIcon name="paperclip" size={13} color={props.palette().textMuted} />
              </View>
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  fontWeight: "500",
                  color: props.palette().textMuted,
                  numberOfLines: 1,
                }}
              >
                {t(locale(), "deliverables.emptyCompact")}
              </Text>
            </View>
          }
        >
          <BriefingCardTitle
            titleTestID="briefing-deliverables-title"
            countTestID="briefing-deliverables-pending-count"
            palette={props.palette}
            leading={<SolarIcon name="paperclip" size={13} color={props.palette().textPrimary} />}
            title={() => t(locale(), "deliverables.title")}
            count={() =>
              t(locale(), "deliverables.pendingCount", { count: pendingItems().length })
            }
            countColor={() => props.palette().accentText}
          />
        </If>

        {/* Header trailing actions: Archive All (when pending > 0) + History (N) toggle */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <If when={hasPending()}>
            <View
              role="button"
              testID="briefing-deliverables-archive-all"
              onPress={handleArchiveAll}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                flexDirection: "row",
                alignItems: "center",
                gap: 3,
                paddingHorizontal: 7,
                paddingVertical: 2,
                borderRadius: STATUS_BADGE_PILL_RADIUS,
                backgroundColor: chrome().chipBg,
                cursor: "pointer",
              }}
            >
              <SolarIcon name="check" size={10} color={props.palette().textSecondary} />
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  fontWeight: "500",
                  color: props.palette().textSecondary,
                  numberOfLines: 1,
                }}
              >
                {t(locale(), "deliverables.archiveAll")}
              </Text>
            </View>
          </If>

          <View
            role="button"
            testID="briefing-deliverables-history-toggle"
            accessibilityState={{ expanded: historyOpen() }}
            onPress={toggleHistory}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={{
              ...HOVER_TRANSITION,
              flexDirection: "row",
              alignItems: "center",
              gap: 3,
              paddingHorizontal: 6,
              paddingVertical: 2,
              borderRadius: props.palette().radius.sm,
              backgroundColor: historyOpen() ? props.palette().accentTint : "transparent",
              cursor: "pointer",
            }}
          >
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11),
                fontWeight: historyOpen() ? "600" : "500",
                color: historyOpen() ? props.palette().accentText : props.palette().textMuted,
                numberOfLines: 1,
              }}
            >
              {t(locale(), "deliverables.historyToggle", { count: archivedItems().length })}
            </Text>
          </View>
        </View>
      </View>

      {/* Transient error feedback when open/reveal fails (missing or inaccessible path) */}
      <If when={actionNotice()}>
        {(msgAcc) => (
          <View
            testID="briefing-deliverables-action-notice"
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 6,
              paddingHorizontal: 8,
              paddingVertical: 5,
              borderRadius: props.palette().radius.sm,
              backgroundColor: props.palette().redTint,
              borderWidth: 1,
              borderColor: props.palette().red,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flex: 1, minWidth: 0 }}>
              <SolarIcon name="danger-triangle" size={12} color={props.palette().redText} />
              <Text
                testID="briefing-deliverables-action-notice-text"
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  lineHeight: lh(15),
                  color: props.palette().redText,
                  flex: 1,
                  minWidth: 0,
                  numberOfLines: 2,
                }}
              >
                {msgAcc()}
              </Text>
            </View>
            <View
              role="button"
              testID="briefing-deliverables-action-notice-dismiss"
              onPress={dismissActionNotice}
              hoverStyle={{ opacity: 0.7 }}
              style={{
                width: 18,
                height: 18,
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
                cursor: "pointer",
              }}
            >
              <SolarIcon name="close" size={11} color={props.palette().redText} />
            </View>
          </View>
        )}
      </If>

      {/* Pending Deliverables List (auto-expanded whenever pending > 0) */}
      <If when={hasPending()}>
        <View
          testID="briefing-deliverables-pending-list"
          style={{ gap: BRIEFING_LIST_ROW_LAYOUT.rowStackGap }}
        >
          <Each of={pendingItems()} key={(item) => item.id}>
            {(itemAccessor) => (
              <DeliverableRow
                item={() => itemAccessor()}
                mode="pending"
                palette={props.palette}
                themeMode={props.themeMode}
                locale={locale}
                projectById={projectById}
                onOpen={handleOpen}
                onReveal={handleReveal}
                onArchive={handleArchive}
                onUnarchive={handleUnarchive}
                onDelete={handleDelete}
              />
            )}
          </Each>
        </View>
      </If>

      {/* Collapsible Historical Deliverables Drawer (10 per page) */}
      <LazyCollapsible
        open={historyOpen}
        reveal={() => !isAppMotionReduced()}
        content={() => (
          <View
            testID="briefing-deliverables-history-section"
            style={{
              gap: BRIEFING_LIST_ROW_LAYOUT.rowStackGap,
              paddingTop: hasPending() ? 8 : 4,
              borderTopWidth: hasPending() ? 1 : 0,
              borderTopColor: props.palette().lineSubtle,
            }}
          >
            <If
              when={archivedItems().length > 0}
              else={
                <Text
                  testID="briefing-deliverables-history-empty"
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    color: props.palette().textMuted,
                    paddingHorizontal: 4,
                    paddingVertical: 4,
                  }}
                >
                  {t(locale(), "deliverables.historyEmpty")}
                </Text>
              }
            >
              <View style={{ gap: BRIEFING_LIST_ROW_LAYOUT.rowStackGap }}>
                <Each of={archivedPage().visible} key={(item) => item.id}>
                  {(itemAccessor) => (
                    <DeliverableRow
                      item={() => itemAccessor()}
                      mode="archived"
                      palette={props.palette}
                      themeMode={props.themeMode}
                      locale={locale}
                      projectById={projectById}
                      onOpen={handleOpen}
                      onReveal={handleReveal}
                      onArchive={handleArchive}
                      onUnarchive={handleUnarchive}
                      onDelete={handleDelete}
                    />
                  )}
                </Each>

                <BriefingListPager
                  testID="briefing-deliverables-history-pager"
                  testIDPrefix="briefing-deliverables-history"
                  palette={props.palette}
                  locale={locale}
                  page={archivedPage}
                  onShowMore={() =>
                    historyLimit.set(archivedPage().limit + BRIEFING_ARCHIVE_PAGE_SIZE)
                  }
                  onShowAll={() => historyLimit.set(archivedPage().total)}
                  onShowLess={() => historyLimit.set(BRIEFING_ARCHIVE_PAGE_SIZE)}
                />
              </View>
            </If>
          </View>
        )}
      />
    </View>
    </If>
  );
}
