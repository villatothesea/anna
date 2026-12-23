import { computed, signal, Text, untracked, View, type ContextMenuEvent } from "nsh";
import { Tooltip } from "nsh/base";
import type { AnnaStore } from "../client/annaClient";
import type { CenterTab, ChatRailPosition, TalkLevel } from "../client/types";
import { t, type NoParamTranslationKey } from "../i18n";
import {
  floatingSurfaceStyle,
  FONT_SANS,
  fs,
  LAYOUT_SPACE,
  resolveProjectAccent,
  SHELL_METRICS,
  SPACE,
  type NordPalette,
  type ThemeMode,
} from "../theme/nord";
import { HOVER_TRANSITION } from "../theme/motion";
import type { SidechatController } from "../plugins/host/sidechatBridge";
import { AutomationsView } from "./AutomationsView";
import {
  ChatView,
  MessageTickRail,
  type ChatMinimapHost,
  type ChatMinimapSource,
} from "./ChatView";
import { openContextMenu } from "./ContextMenu";
import { HooksView } from "./HooksView";
import { SolarIcon, type SolarIconName } from "./Icons";
import { MemoryView } from "./MemoryView";
import { RemotePeerPane } from "./RemotePeerPane";
import {
  createSlidingTabs,
  SlidingTabContent,
  SlidingTabStrip,
  type SlidingTabsController,
} from "./SlidingTabs";
import { TerminalView } from "./TerminalView";
import { VisualReviewModal } from "./VisualReviewModal";

export interface CenterStageTabDef {
  id: CenterTab;
  labelKey: NoParamTranslationKey;
  icon: SolarIconName;
  testID: string;
}

export const CENTER_STAGE_TABS: readonly CenterStageTabDef[] = [
  { id: "chat", labelKey: "stage.tabChat", icon: "chat", testID: "stage-tab-chat" },
  { id: "automations", labelKey: "stage.tabAutomations", icon: "clock", testID: "stage-tab-automations" },
  { id: "hooks", labelKey: "stage.tabHooks", icon: "bolt", testID: "stage-tab-hooks" },
  { id: "memory", labelKey: "stage.tabMemory", icon: "memory", testID: "stage-tab-memory" },
  { id: "terminal", labelKey: "stage.tabTerminal", icon: "terminal", testID: "stage-tab-terminal" },
];

/**
 * Slender right vertical rail metrics (strict 4px grid):
 * - Rail width = 40px (4px left + 32px icon/tick column + 4px right; combined with SlideSidePane's 8px left inset = 12px gap to floating RightPane).
 * - 7 vertical 32px icon buttons (5 stage tabs + SideChat below Chat + Annotation Preview above Terminal) + 6 × 4px gaps = 248px.
 * - Gestalt section gap between Terminal icon and first message tick = 20px (+ 4px tick inset = 24px optical gap).
 * - Canonical full cluster height (248px buttons + 20px gap + 288px max ticks) = 556px, used to vertically center
 *   the rail without shifting the 7 buttons when new messages arrive or when switching tabs.
 */
const RIGHT_RAIL_WIDTH = SHELL_METRICS.iconButtonSize + SPACE[1] * 2;
const RIGHT_RAIL_ACTION_COUNT = 2;
const RIGHT_RAIL_TOTAL_BUTTONS = CENTER_STAGE_TABS.length + RIGHT_RAIL_ACTION_COUNT;
const RIGHT_RAIL_TABS_HEIGHT =
  RIGHT_RAIL_TOTAL_BUTTONS * SHELL_METRICS.iconButtonSize +
  (RIGHT_RAIL_TOTAL_BUTTONS - 1) * LAYOUT_SPACE.topbarActionGap;
const RIGHT_RAIL_TICKS_GAP = SPACE[5];
const RIGHT_RAIL_CANONICAL_CLUSTER_HEIGHT = RIGHT_RAIL_TABS_HEIGHT + RIGHT_RAIL_TICKS_GAP + 288;

export interface CenterStageProps {
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  /** Optional shared sliding tab controller. */
  stageTabs?: SlidingTabsController<CenterStageTabDef>;
  /** Optional SideChat controller bridging RightPane plugins and ChatView. */
  sidechat?: SidechatController;
}

/**
 * Borderless Center Stage — clean full-height content canvas paired with a slender right vertical rail
 * directly beside the floating RightPane card, stacking the 5 pure Solar-icon mode buttons above
 * the chat progress tick rail on one aligned vertical axis.
 */
export function CenterStage(props: CenterStageProps) {
  const { store } = props;

  // One controller drives the vertical rail's gliding active pill and this body slide in the exact same frame.
  // Keep the heavy ChatView slot mounted (hidden) across tab switches to avoid full unmount/remount jank.
  const stageTabs =
    props.stageTabs ??
    createSlidingTabs({
      tabs: () => CENTER_STAGE_TABS,
      active: () => store.centerTab(),
      onChange: (id) => store.centerTab.set(id),
      keepAliveIds: ["chat"],
    });

  const stageAccentColor = () =>
    store.talkLevel() === "global"
      ? props.palette().accentBar
      : resolveProjectAccent(store.activeProject().accentIndex, props.themeMode()).color;

  const enabledAutomationsCount = () =>
    store.settings().schedules.filter((s) => s.enabled).length;
  const enabledHooksCount = () =>
    store.settings().hooks.filter((h) => h.enabled).length;
  const tabBadgeCount = (id: CenterTab): number => {
    if (id === "automations") return enabledAutomationsCount();
    if (id === "hooks") return enabledHooksCount();
    return 0;
  };

  const railPosition = (): ChatRailPosition => store.settings().chatRailPosition;
  const isLeftRail = () => railPosition() === "left";

  // Vertically centered top inset (4px-grid snapped) + locked integer height for the tick rail beneath the 5 mode buttons.
  // Keeping topOffset anchored to the canonical cluster height prevents the 5 buttons from jumping when messages arrive
  // and causes zero reflows during horizontal sidebar drags. On short chat windows, keep clear of the 44px TopBar overlay.
  const railTotalHeight = signal(0);
  const railTopOffset = computed(() => {
    const minTop =
      store.centerTab() === "chat"
        ? Math.max(SPACE[4], SHELL_METRICS.topbarHeight - LAYOUT_SPACE.sidebarInset + SPACE[1])
        : SPACE[4];
    const total = railTotalHeight();
    if (total <= 0) return Math.max(LAYOUT_SPACE.floatingPaneInsetTop, minTop);
    const raw = Math.max(minTop, Math.floor((total - RIGHT_RAIL_CANONICAL_CLUSTER_HEIGHT) / 2));
    return Math.round(raw / SPACE[1]) * SPACE[1];
  });
  const minimapRailHeight = computed(() =>
    Math.max(
      0,
      railTotalHeight() -
        railTopOffset() -
        RIGHT_RAIL_TABS_HEIGHT -
        RIGHT_RAIL_TICKS_GAP -
        LAYOUT_SPACE.floatingPaneInsetBottom,
    ),
  );
  const minimapSources = signal<Partial<Record<TalkLevel, ChatMinimapSource>>>({});

  const minimapHost: ChatMinimapHost = {
    railHeight: minimapRailHeight,
    register: (level, source) => {
      untracked(() => {
        const cur = minimapSources();
        if (source) {
          if (cur[level] === source) return;
          minimapSources.set({ ...cur, [level]: source });
        } else if (cur[level] !== undefined) {
          const next = { ...cur };
          delete next[level];
          minimapSources.set(next);
        }
      });
    },
  };

  const activeMinimapSource = computed<ChatMinimapSource | null>(
    () => minimapSources()[store.talkLevel()] ?? null,
  );
  const activeMinimapTicks = () => activeMinimapSource()?.ticks() ?? [];
  const activeMinimapPitch = () => activeMinimapSource()?.pitch() ?? 12;
  const activeMinimapActiveIds = () => activeMinimapSource()?.activeIds() ?? new Set<string>();

  const railTooltip = (label: () => string) => (
    <Tooltip
      placement={isLeftRail() ? "right" : "left"}
      offset={SPACE[2]}
      delay={260}
      style={{
        ...floatingSurfaceStyle(props.palette()),
        borderRadius: props.palette().radius.sm,
        paddingHorizontal: SPACE[2],
        paddingVertical: SPACE[1],
      }}
    >
      <Text
        style={{
          fontFamily: FONT_SANS,
          fontSize: fs(12),
          color: props.palette().textPrimary,
        }}
      >
        {label()}
      </Text>
    </Tooltip>
  );

  const handleRailContextMenu = (e: ContextMenuEvent) => {
    const target: ChatRailPosition = untracked(isLeftRail) ? "right" : "left";
    openContextMenu(
      [
        {
          testID: target === "left" ? "ctx-chat-rail-move-left" : "ctx-chat-rail-move-right",
          label: t(
            store.locale(),
            target === "left" ? "stage.railMoveLeft" : "stage.railMoveRight",
          ),
          icon: target === "left" ? "arrow-left" : "arrow-right",
          onSelect: () => store.setChatRailPosition(target),
        },
      ],
      { x: e.pagePosition.x, y: e.pagePosition.y },
    );
  };

  return (
    <View
      testID="center-stage-body"
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        flexDirection: isLeftRail() ? "row-reverse" : "row",
        backgroundColor: props.palette().bgBase,
      }}
    >
      {/* Main Content Area — slides in lockstep with the right rail's gliding pill (zero horizontal lines).
          When a remote peer with `displayTarget === "center"` is opened, mounts RemotePeerPane over the
          stage without unmounting the warm ChatView slot. */}
      <View style={{ flex: 1, minWidth: 0, minHeight: 0, position: "relative" }}>
        <SlidingTabContent
          controller={stageTabs}
          slotBackgroundColor={() => props.palette().bgBase}
          testID="stage-tab-body"
          slotTestID={(id) => `stage-tab-slot-${id}`}
          renderContent={(id) =>
            id === "chat" ? (
              <ChatView
                store={store}
                palette={props.palette}
                themeMode={props.themeMode}
                isVisible={() => store.centerTab() === "chat" && store.activeRemotePeerCenterId() === null}
                minimapHost={minimapHost}
                sidechat={props.sidechat}
              />
            ) : id === "automations" ? (
              <AutomationsView store={store} palette={props.palette} themeMode={props.themeMode} />
            ) : id === "hooks" ? (
              <HooksView store={store} palette={props.palette} themeMode={props.themeMode} />
            ) : id === "memory" ? (
              <MemoryView store={store} palette={props.palette} themeMode={props.themeMode} />
            ) : (
              <TerminalView store={store} palette={props.palette} themeMode={props.themeMode} />
            )
          }
        />
        <If when={store.activeRemotePeerCenterId() !== null}>
          <View
            testID="center-remote-peer-stage-host"
            style={{
              position: "absolute",
              top: 0,
              right: 0,
              bottom: 0,
              left: 0,
              zIndex: 20,
              backgroundColor: props.palette().bgBase,
            }}
          >
            <RemotePeerPane
              store={store}
              palette={props.palette}
              themeMode={props.themeMode}
              peerId={() => store.activeRemotePeerCenterId() ?? ""}
              placement="center"
              onCloseCenter={() => store.closeRemotePeerCenter()}
            />
          </View>
        </If>
      </View>

      {/* Slender Vertical Rail (right edge by default, mirrors to left edge via `chatRailPosition`):
          5 pure Solar-icon mode buttons stacked directly above the chat progress tick rail.
          Right-clicking blank rail space opens a quick move-left / move-right context menu. */}
      <View
        testID="center-stage-right-rail"
        onContextMenu={handleRailContextMenu}
        onLayout={(e) => {
          const rounded = Math.round(e.bounds.size.height);
          if (rounded > 0 && rounded !== untracked(railTotalHeight)) {
            railTotalHeight.set(rounded);
          }
        }}
        style={{
          width: RIGHT_RAIL_WIDTH,
          flexShrink: 0,
          flexDirection: "column",
          alignItems: "center",
          paddingTop: railTopOffset(),
          paddingBottom: LAYOUT_SPACE.floatingPaneInsetBottom,
          paddingHorizontal: SPACE[1],
        }}
      >
        <SlidingTabStrip
          controller={stageTabs}
          axis="vertical"
          variant="pill"
          testID="stage-tabs-strip"
          indicatorTestID="stage-tabs-indicator"
          indicatorColor={stageAccentColor}
          indicatorStyle={{
            backgroundColor: props.palette().bgActive,
            borderRadius: props.palette().radius.sm,
          }}
          style={{
            alignItems: "center",
            width: SHELL_METRICS.iconButtonSize,
            gap: LAYOUT_SPACE.topbarActionGap,
            flexShrink: 0,
          }}
          itemHoverStyle={{ backgroundColor: props.palette().bgHover }}
          itemStyle={(_tab, isActive) => ({
            position: "relative",
            width: SHELL_METRICS.iconButtonSize,
            height: SHELL_METRICS.iconButtonSize,
            borderRadius: props.palette().radius.sm,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor:
              isActive && stageTabs.indicator() === null
                ? props.palette().bgActive
                : "transparent",
          })}
          tabAccessibilityLabel={(tab) => t(store.locale(), tab().labelKey)}
          tabTooltip={(tab) => railTooltip(() => t(store.locale(), tab().labelKey))}
          extraItems={[
            {
              id: "sidechat",
              afterTabId: "chat",
              render: () => {
                const isOpen = () => store.sideChatOpen();
                const hasThreads = () => store.allSideThreads().length > 0;
                return (
                  <View
                    role="button"
                    testID="rail-sidechat-btn"
                    accessibilityLabel={t(store.locale(), "sideThread.entryA11y")}
                    accessibilityState={{ selected: isOpen() }}
                    tooltip={railTooltip(() => t(store.locale(), "sideThread.entryTooltip"))}
                    onPress={() => void store.toggleSideChatPane()}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={{
                      ...HOVER_TRANSITION,
                      position: "relative",
                      width: SHELL_METRICS.iconButtonSize,
                      height: SHELL_METRICS.iconButtonSize,
                      borderRadius: props.palette().radius.sm,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: isOpen() ? props.palette().bgActive : "transparent",
                      cursor: "pointer",
                    }}
                  >
                    <SolarIcon
                      name="side-chat"
                      size={16}
                      color={
                        isOpen() || hasThreads()
                          ? props.palette().textPrimary
                          : props.palette().textMuted
                      }
                    />
                    <If when={hasThreads()}>
                      <View
                        testID="rail-sidechat-badge"
                        style={{
                          position: "absolute",
                          top: 5,
                          right: 5,
                          width: 5,
                          height: 5,
                          borderRadius: props.palette().radius.pill,
                          backgroundColor: isOpen()
                            ? props.palette().accentBar
                            : props.palette().textFaint,
                          pointerEvents: "none",
                        }}
                      />
                    </If>
                  </View>
                );
              },
            },
            {
              id: "visual-review",
              beforeTabId: "terminal",
              render: () => {
                const isOpen = () => store.visualReviewModalOpen();
                const hasSessions = () => store.activeVisualReviewSessions().length > 0;
                return (
                  <View
                    role="button"
                    testID="rail-visual-review-btn"
                    accessibilityLabel={t(store.locale(), "visualReview.entryA11y")}
                    accessibilityState={{ selected: isOpen() }}
                    tooltip={railTooltip(() => t(store.locale(), "visualReview.entryTooltip"))}
                    onPress={() => store.toggleVisualReviewModal()}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={{
                      ...HOVER_TRANSITION,
                      position: "relative",
                      width: SHELL_METRICS.iconButtonSize,
                      height: SHELL_METRICS.iconButtonSize,
                      borderRadius: props.palette().radius.sm,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: isOpen() ? props.palette().bgActive : "transparent",
                      cursor: "pointer",
                    }}
                  >
                    <SolarIcon
                      name="annotation-preview"
                      size={16}
                      color={
                        isOpen() || hasSessions()
                          ? props.palette().textPrimary
                          : props.palette().textMuted
                      }
                    />
                    <If when={hasSessions()}>
                      <View
                        testID="rail-visual-review-badge"
                        style={{
                          position: "absolute",
                          top: 5,
                          right: 5,
                          width: 5,
                          height: 5,
                          borderRadius: props.palette().radius.pill,
                          backgroundColor: isOpen()
                            ? props.palette().accentBar
                            : props.palette().textFaint,
                          pointerEvents: "none",
                        }}
                      />
                    </If>
                  </View>
                );
              },
            },
          ]}
          renderTab={(tab, isActive) => {
            const badgeCount = () => tabBadgeCount(tab().id);
            return (
              <>
                <SolarIcon
                  name={tab().icon}
                  size={16}
                  color={
                    isActive()
                      ? props.palette().textPrimary
                      : props.palette().textMuted
                  }
                />
                <If when={badgeCount() > 0}>
                  <View
                    testID={`stage-tab-${tab().id}-badge`}
                    style={{
                      position: "absolute",
                      top: 5,
                      right: 5,
                      width: 5,
                      height: 5,
                      borderRadius: props.palette().radius.pill,
                      backgroundColor: isActive()
                        ? props.palette().accentBar
                        : props.palette().textFaint,
                      pointerEvents: "none",
                    }}
                  />
                </If>
              </>
            );
          }}
        />

        {/* Chat Message Progress Tick Rail — directly beneath the 5 vertical mode buttons with clear 20px Gestalt gap */}
        <If
          when={
            store.centerTab() === "chat" &&
            activeMinimapSource() !== null &&
            activeMinimapTicks().length > 0 &&
            minimapRailHeight() > 0
          }
        >
          <View style={{ marginTop: RIGHT_RAIL_TICKS_GAP, flexShrink: 0 }}>
            <MessageTickRail
              inline
              position={railPosition}
              railWidth={SHELL_METRICS.iconButtonSize}
              ticks={activeMinimapTicks}
              pitch={activeMinimapPitch}
              activeIds={activeMinimapActiveIds}
              railHeight={minimapRailHeight}
              palette={props.palette}
              locale={store.locale}
              onJump={(id) => activeMinimapSource()?.onJump(id)}
            />
          </View>
        </If>
      </View>

      {/* Lazy-mounted Visual Review Annotator launcher modal (0 hidden nodes when closed) */}
      <If when={store.visualReviewModalOpen()}>
        <VisualReviewModal
          store={store}
          palette={props.palette}
          locale={store.locale}
          onClose={() => store.setVisualReviewModalOpen(false)}
        />
      </If>
    </View>
  );
}
