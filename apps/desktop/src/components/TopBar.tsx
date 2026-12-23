import { cleanup, createMotion, Easing, effect, Image, Overlay, platform, signal, Text, untracked, View } from "nsh";
import type { ViewRef } from "nsh";
import { TitleBar, Tooltip } from "nsh/base";
import { currentWindow, isAvailable as isDesktopAvailable } from "nsh/desktop";
import annaWordmarkDark from "../assets/anna-wordmark-dark.svg";
import annaWordmarkLight from "../assets/anna-wordmark-light.svg";
import type { AnnaStore } from "../client/annaClient";
import type { DaemonWorkerBrief } from "../client/types";
import { t } from "../i18n";
import { HOVER_TRANSITION, isAppMotionReduced } from "../theme/motion";
import {
  elevatedCardStyle,
  FONT_MONO,
  floatingSurfaceStyle,
  FONT_SANS,
  hexToRgba,
  LAYOUT_SPACE,
  resolveProjectAccent,
  SHELL_METRICS,
  SPACE,
  type NordPalette,
  type ThemeMode,
  fs,
  lh,
} from "../theme/nord";
import { statusBadgeBoxStyle, statusBadgeTextStyle } from "./Badge";
import { structuralActionButtonStyle } from "./Button";
import { DevModeBadge } from "./DevModeBadge";
import { AnnaSpinner } from "./AnnaSpinner";
import { SolarIcon } from "./Icons";
import { resolveSideCollapseA11yKey, resolveSidePillSummary } from "./SideChatPane";
import type { PluginManager } from "../plugins/host/manager";
import { PluginIcon, pluginDisplayName } from "../plugins/host/PluginPanelHost";

function formatDaemonUptime(ms: number | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "";
  const totalSec = Math.max(1, Math.floor(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) return `${totalMin}m ${totalSec % 60}s`;
  const hours = Math.floor(totalMin / 60);
  return `${hours}h ${totalMin % 60}m`;
}

/**
 * TopBar elevated plugin dock geometry:
 * - Outer dock adopts the global `palette.radius.md` (matching adjacent 32×32 TopBar controls;
 *   never forced to a 999 pill or oversized `radius.lg` capsule).
 * - Zero interior padding (`pad = 0`) and zero inter-item gap (`gap = 0`) inside the 1px outer border
 *   (`borderWidth = 1`) give every plugin item a full-height flush `30×30` target and strictly concentric
 *   inner corner radius `max(0, outerRadius - 1)` hugging the dock inner walls seamlessly (flush-edge menu parity).
 */
export const TOPBAR_PLUGIN_DOCK_BORDER = 1;
export const TOPBAR_PLUGIN_DOCK_PAD = 0;
export const TOPBAR_PLUGIN_DOCK_GAP = 0;
export const TOPBAR_PLUGIN_DOCK_ITEM_SIZE =
  SHELL_METRICS.iconButtonSize - (TOPBAR_PLUGIN_DOCK_BORDER + TOPBAR_PLUGIN_DOCK_PAD) * 2;

export function resolveTopBarPluginDockGeometry(palette: NordPalette): {
  outerRadius: number;
  innerRadius: number;
  pad: number;
  gap: number;
  borderWidth: number;
  itemSize: number;
} {
  const outerRadius = palette.radius.md;
  const innerRadius = Math.max(0, outerRadius - TOPBAR_PLUGIN_DOCK_BORDER - TOPBAR_PLUGIN_DOCK_PAD);
  return {
    outerRadius,
    innerRadius,
    pad: TOPBAR_PLUGIN_DOCK_PAD,
    gap: TOPBAR_PLUGIN_DOCK_GAP,
    borderWidth: TOPBAR_PLUGIN_DOCK_BORDER,
    itemSize: TOPBAR_PLUGIN_DOCK_ITEM_SIZE,
  };
}

function TopBarUpdateControl(props: {
  store: AnnaStore;
  palette: () => NordPalette;
  menuOpen: () => boolean;
  onToggleMenu: () => void;
  onCloseMenu: () => void;
  onTriggerDirectUpdate: () => void;
  popoverAlign?: "start" | "end";
}) {
  const { store } = props;
  const btnRef = signal<ViewRef | null>(null);
  const pulseMotion = createMotion({ initial: { opacity: 1, scale: 1 } });
  const spinMotion = createMotion({ initial: { rotate: 0 } });

  const isUpdating = () => store.updateTriggering() || Boolean(store.updateStatus()?.updating);
  const isQueued = () => Boolean(store.updateStatus()?.queuedUntilIdle) && !isUpdating();
  const activeTaskCount = () => store.activeUpdateTaskCount();
  const isBusy = () => activeTaskCount() > 0;
  const effectiveActiveCount = () =>
    Math.max(1, activeTaskCount() || (store.updateStatus()?.activeTurnCount ?? 1));
  const loc = () => store.locale();

  effect(() => {
    const updating = isUpdating();
    const queued = isQueued();
    const menuOpen = props.menuOpen();
    const reduced = isAppMotionReduced();

    if (updating) {
      untracked(() => {
        if (menuOpen) props.onCloseMenu();
      });
      pulseMotion.stop();
      void pulseMotion.play({
        keyframes: { opacity: [1, 1], scale: [1, 1] },
        duration: 1,
      });
      spinMotion.stop();
      if (reduced) {
        void spinMotion.play({
          keyframes: { rotate: ["0deg", "0deg"] },
          duration: 1,
        });
      } else {
        void spinMotion.play({
          keyframes: { rotate: ["0deg", "360deg"] },
          duration: 900,
          easing: Easing.linear,
          iterations: Infinity,
        });
      }
      return;
    }

    spinMotion.stop();
    void spinMotion.play({
      keyframes: { rotate: ["0deg", "0deg"] },
      duration: 1,
    });

    pulseMotion.stop();
    if (reduced || menuOpen) {
      void pulseMotion.play({
        keyframes: { opacity: [1, 1], scale: [1, 1] },
        duration: 1,
      });
      return;
    }

    // C-158: Breathe twice when an update is detected/queued, then rest cleanly at static highlight
    // (eliminates continuous Infinity compositor wakeups on idle desktop windows).
    void pulseMotion.play(
      queued
        ? {
            keyframes: {
              opacity: [1, 0.76, 1],
              scale: [1, 1, 1],
            },
            duration: 1800,
            easing: Easing.inOut(Easing.sin),
            iterations: 2,
          }
        : {
            keyframes: {
              opacity: [1, 0.72, 1],
              scale: [1, 1.04, 1],
            },
            duration: 1600,
            easing: Easing.inOut(Easing.sin),
            iterations: 2,
          },
    );
  });

  cleanup(() => {
    pulseMotion.stop();
    spinMotion.stop();
  });

  const tooltipText = () => {
    const st = store.updateStatus();
    if (isUpdating()) return t(loc(), "topbar.updatingBtn");
    if (isQueued()) {
      return t(loc(), "topbar.updateQueuedTooltip", {
        count: effectiveActiveCount(),
      });
    }
    const params = {
      current: st?.currentCommit ?? "?",
      latest: st?.latestCommit ?? "?",
      subject: st?.latestSubject || "HEAD",
    };
    return isBusy()
      ? t(loc(), "topbar.updateTooltip", params)
      : t(loc(), "topbar.updateTooltipImmediate", params);
  };

  const buttonA11yLabel = () => {
    if (isUpdating()) return t(loc(), "topbar.updatingBtn");
    if (isQueued()) {
      return t(loc(), "topbar.updateQueuedTooltip", { count: effectiveActiveCount() });
    }
    return isBusy() ? t(loc(), "topbar.updateA11y") : t(loc(), "topbar.updateImmediateA11y");
  };

  return (
    <View style={{ position: "relative", flexShrink: 0 }}>
      <View
        ref={(el) => btnRef.set(el)}
        role="button"
        testID="topbar-update-btn"
        disabled={isUpdating()}
        accessibilityLabel={buttonA11yLabel()}
        accessibilityValue={{
          text: isUpdating() ? "updating" : isQueued() ? "queued" : "available",
        }}
        tooltip={
          <Tooltip
            placement="bottom"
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
              {tooltipText()}
            </Text>
          </Tooltip>
        }
        onPress={() => {
          if (isUpdating()) return;
          // C-165 P0-3: Always open update notes & confirmation Popover first (never restart on a single accidental click)
          props.onToggleMenu();
        }}
        style={{
          position: "relative",
          width: 26,
          height: 26,
          alignItems: "center",
          justifyContent: "center",
          cursor: isUpdating() ? "default" : "pointer",
          flexShrink: 0,
        }}
      >
        <View
          testID="topbar-update-btn-circle"
          hoverStyle={
            isUpdating()
              ? undefined
              : { backgroundColor: props.palette().structuralActionHoverBg }
          }
          style={{
            ...HOVER_TRANSITION,
            ...pulseMotion.style,
            width: 26,
            height: 26,
            borderRadius: 999,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: props.palette().structuralActionBg,
          }}
        >
          <If
            when={isUpdating()}
            else={
              <SolarIcon
                name="arrow-up"
                size={14}
                color={props.palette().structuralActionFg}
              />
            }
          >
            <View
              testID="topbar-update-spinner"
              style={{
                alignItems: "center",
                justifyContent: "center",
                ...spinMotion.style,
              }}
            >
              <SolarIcon
                name="refresh"
                size={13}
                color={props.palette().structuralActionFg}
              />
            </View>
          </If>
        </View>

        <If when={isQueued()}>
          <View
            testID="topbar-update-queued-dot"
            style={{
              position: "absolute",
              top: -1,
              right: -1,
              width: 7,
              height: 7,
              borderRadius: 999,
              backgroundColor: props.palette().amber,
              borderWidth: 1.5,
              borderColor: props.palette().bgBase,
              pointerEvents: "none",
            }}
          />
        </If>
      </View>

      <If when={props.menuOpen() && !isUpdating()}>
        <Overlay
          anchor={btnRef()}
          placement="bottom"
          align={props.popoverAlign ?? "end"}
          offset={6}
          onPressOutside={props.onCloseMenu}
          onCancel={props.onCloseMenu}
        >
          <View
            testID="topbar-update-menu"
            style={{
              width: 256,
              ...floatingSurfaceStyle(props.palette()),
              backgroundColor: props.palette().bgFloatingPane,
              borderRadius: props.palette().radius.md,
              paddingVertical: 0,
              flexDirection: "column",
            }}
          >
            {/* Compact Version Summary Header */}
            <View
              testID="topbar-update-menu-summary"
              style={{
                paddingHorizontal: 12,
                paddingVertical: 8,
                gap: 2,
                borderBottomWidth: 1,
                borderBottomColor: props.palette().lineSubtle,
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  lineHeight: lh(15),
                  fontWeight: "600",
                  color: props.palette().textSecondary,
                  numberOfLines: 1,
                }}
              >
                {`${store.updateStatus()?.currentCommit ?? "?"} → ${store.updateStatus()?.latestCommit ?? "?"}`}
              </Text>
              <If when={Boolean(store.updateStatus()?.latestSubject)}>
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    lineHeight: lh(15),
                    color: props.palette().textMuted,
                    numberOfLines: 1,
                  }}
                >
                  {store.updateStatus()?.latestSubject ?? ""}
                </Text>
              </If>
            </View>

            {/* Option 1: Explicit Immediate Upgrade CTA (always shown after version summary) */}
            <View
              style={{
                paddingHorizontal: 10,
                paddingVertical: 8,
                gap: 5,
              }}
            >
              <View
                role="button"
                testID="topbar-update-immediate"
                onPress={() => {
                  props.onCloseMenu();
                  props.onTriggerDirectUpdate();
                }}
                hoverStyle={{ backgroundColor: props.palette().structuralActionHoverBg }}
                style={{
                  ...HOVER_TRANSITION,
                  ...structuralActionButtonStyle(props.palette(), { compact: true }),
                  width: "100%",
                  justifyContent: "center",
                  paddingHorizontal: 10,
                  paddingVertical: 7,
                  gap: 6,
                }}
              >
                <SolarIcon name="arrow-up" size={13} color={props.palette().structuralActionFg} />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(12.5),
                    lineHeight: lh(16),
                    fontWeight: "600",
                    color: props.palette().structuralActionFg,
                  }}
                >
                  {t(loc(), "topbar.updateImmediateTitle")}
                </Text>
              </View>
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  lineHeight: lh(15),
                  color: props.palette().textMuted,
                }}
              >
                {t(loc(), "topbar.updateImmediateDesc")}
              </Text>
            </View>

            {/* Option 2: Upgrade When Idle (shown when tasks are active or already queued) */}
            <If when={isBusy() || isQueued()}>
              <View
                role="button"
                testID="topbar-update-idle"
              accessibilityState={{ selected: isQueued() }}
              onPress={() => {
                props.onCloseMenu();
                if (isQueued()) {
                  void store.cancelQueuedAppUpdate();
                } else {
                  void store.triggerAppUpdate("idle");
                }
              }}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                paddingHorizontal: 12,
                paddingVertical: 8,
                gap: 2,
                borderTopWidth: 1,
                borderTopColor: props.palette().lineSubtle,
                borderBottomLeftRadius: Math.max(0, props.palette().radius.md - 1),
                borderBottomRightRadius: Math.max(0, props.palette().radius.md - 1),
                backgroundColor: isQueued() ? props.palette().bgActive : "transparent",
                cursor: "pointer",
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
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <SolarIcon
                    name="clock"
                    size={13}
                    color={isQueued() ? props.palette().textPrimary : props.palette().textSecondary}
                  />
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(13),
                      lineHeight: lh(17),
                      fontWeight: isQueued() ? "600" : "500",
                      color: props.palette().textPrimary,
                    }}
                  >
                    {t(loc(), "topbar.updateIdleTitle")}
                  </Text>
                </View>
                <If when={isQueued()}>
                  <View
                    testID="topbar-update-idle-active"
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      flexShrink: 0,
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(11),
                        fontWeight: "600",
                        color: props.palette().accentText,
                      }}
                    >
                      {t(loc(), "topbar.updateIdleQueuedBadge")}
                    </Text>
                    <View
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: props.palette().radius.pill,
                        backgroundColor: props.palette().accent,
                      }}
                    />
                  </View>
                </If>
              </View>
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  lineHeight: lh(15),
                  color: props.palette().textMuted,
                }}
              >
                {isQueued()
                  ? t(loc(), "topbar.updateIdleQueuedDesc", {
                      count: effectiveActiveCount(),
                    })
                  : t(loc(), "topbar.updateIdleDesc")}
              </Text>
              </View>
            </If>
          </View>
        </Overlay>
      </If>
    </View>
  );
}

export interface TopBarGlobalControlsProps {
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  onToggleTheme: () => void;
  /** `"sidebar"` renders compactly inside LeftSidebar's 44px macOS top bar beside the traffic lights. */
  surface?: "topbar" | "sidebar";
}

export function TopBarGlobalControls(props: TopBarGlobalControlsProps) {
  const { store } = props;
  const isSidebar = props.surface === "sidebar";
  const popoverAlign: "start" | "end" = isSidebar ? "start" : "end";
  const btnSize = isSidebar ? 26 : SHELL_METRICS.iconButtonSize;
  const iconSize = isSidebar ? 15 : 18;
  const hoverBg = () => (isSidebar ? props.palette().sidebarHover : props.palette().bgHover);
  const activeBg = () => (isSidebar ? props.palette().sidebarHover : props.palette().bgActive);
  const fgPrimary = () => (isSidebar ? props.palette().sidebarTextPrimary : props.palette().textPrimary);
  const fgSecondary = () => (isSidebar ? props.palette().sidebarTextSecondary : props.palette().textSecondary);

  const daemonPopoverOpen = signal(false);
  const daemonBtnRef = signal<ViewRef | null>(null);
  const pendingConfirmWorkers = signal<DaemonWorkerBrief[] | null>(null);

  const localeMenuOpen = signal(false);
  const localeBtnRef = signal<ViewRef | null>(null);

  const updateMenuOpen = signal(false);
  const showUpdateEntry = () => {
    const st = store.updateStatus();
    if (!st?.supported || st.source === "github") return false;
    return Boolean(st.available || st.queuedUntilIdle || st.updating || store.updateTriggering());
  };

  const iconTooltip = (label: () => string) => (
    <Tooltip
      placement="bottom"
      offset={SPACE[2]}
      delay={280}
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

  const daemonDotColor = () => {
    const p = props.palette();
    if (store.daemonRestarting()) return p.amber;
    if (store.breakerActive()) return p.red;
    if (store.connectionState() === "connected") {
      return store.daemonStatus()?.mcpHealthy === false ? p.amber : p.green;
    }
    if (store.connectionState() === "connecting") return p.amber;
    if (store.isDemoMode) return p.accent;
    return p.textMuted;
  };

  const toggleDaemonPopover = () => {
    const next = !daemonPopoverOpen();
    if (next) {
      localeMenuOpen.set(false);
      updateMenuOpen.set(false);
      pendingConfirmWorkers.set(null);
      if (!store.daemonRefreshing() && !store.daemonRestarting()) {
        if (store.connectionState() === "connected" || store.isDemoMode) {
          if (!store.daemonStatus()) {
            void store.refreshDaemonStatus().then(() => {
              store.clearDaemonFeedback();
            });
          }
        }
      }
    } else {
      pendingConfirmWorkers.set(null);
    }
    daemonPopoverOpen.set(next);
  };

  const closeDaemonPopover = () => {
    pendingConfirmWorkers.set(null);
    daemonPopoverOpen.set(false);
  };

  const handleHotRestartClick = () => {
    if (store.daemonRestarting()) return;
    const running = store.daemonRunningWorkers();
    if (running.length > 0) {
      pendingConfirmWorkers.set(running);
      return;
    }
    pendingConfirmWorkers.set(null);
    void store.requestDaemonHotRestart({ confirmInterruptRunning: false }).then((res) => {
      if (res?.status === "confirmation_required" && res.runningWorkersCount > 0) {
        pendingConfirmWorkers.set(res.runningWorkers);
      }
    });
  };

  const handleConfirmHotRestart = () => {
    if (store.daemonRestarting()) return;
    pendingConfirmWorkers.set(null);
    void store.requestDaemonHotRestart({ confirmInterruptRunning: true });
  };

  return (
    <View
      testID={isSidebar ? "sidebar-mac-global-controls" : "topbar-global-controls"}
      desktop={{ windowDrag: false }}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: isSidebar ? 4 : LAYOUT_SPACE.topbarActionGap,
        flexShrink: 0,
      }}
    >
      {/* Portable Update Circular Breathing Button + Dual-Mode Popover (Immediate / When Idle) */}
      <If when={showUpdateEntry()}>
        <TopBarUpdateControl
          store={store}
          palette={props.palette}
          menuOpen={updateMenuOpen}
          popoverAlign={popoverAlign}
          onToggleMenu={() => {
            closeDaemonPopover();
            localeMenuOpen.set(false);
            updateMenuOpen.update((v) => !v);
          }}
          onCloseMenu={() => updateMenuOpen.set(false)}
          onTriggerDirectUpdate={() => {
            closeDaemonPopover();
            localeMenuOpen.set(false);
            updateMenuOpen.set(false);
            void store.triggerAppUpdate("immediate");
          }}
        />
      </If>

      {/* Daemon LIVE status capsule & anchored control popover (adjacent to Moon theme toggle) */}
      <View
        ref={(el) => daemonBtnRef.set(el)}
        role="button"
        testID="topbar-daemon"
        onPress={toggleDaemonPopover}
        hoverStyle={{ backgroundColor: hoverBg() }}
        style={{
          ...HOVER_TRANSITION,
          flexDirection: "row",
          alignItems: "center",
          gap: LAYOUT_SPACE.inlineTight,
          paddingHorizontal: isSidebar ? 6 : SPACE[2],
          height: btnSize,
          borderRadius: props.palette().radius.sm,
          backgroundColor: daemonPopoverOpen() ? activeBg() : "transparent",
          cursor: "pointer",
        }}
      >
        <View
          style={{
            width: 6,
            height: 6,
            borderRadius: props.palette().radius.pill,
            backgroundColor: daemonDotColor(),
          }}
        />
        <Text
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(isSidebar ? 11 : 12),
            color: store.daemonRestarting()
              ? props.palette().amberText
              : store.breakerActive()
                ? props.palette().redText
                : daemonPopoverOpen()
                  ? fgPrimary()
                  : fgSecondary(),
          }}
        >
          {store.daemonRestarting()
            ? t(store.locale(), "topbar.daemonRestartingShort")
            : store.breakerActive()
              ? t(store.locale(), "topbar.daemonTrippedShort")
              : store.connectionState() === "connected"
                ? t(store.locale(), "topbar.daemonLiveShort")
                : store.connectionState() === "connecting"
                  ? t(store.locale(), "topbar.daemonConnectingShort")
                  : store.isDemoMode
                    ? t(store.locale(), "topbar.daemonDemoShort")
                    : t(store.locale(), "topbar.daemonOfflineShort")}
        </Text>
      </View>

      <If when={daemonPopoverOpen()}>
        <Overlay
          anchor={daemonBtnRef()}
          placement="bottom"
          align={popoverAlign}
          offset={6}
            onPressOutside={() => {
              if (!store.daemonRestarting()) closeDaemonPopover();
            }}
            onCancel={() => {
              if (!store.daemonRestarting()) closeDaemonPopover();
            }}
          >
            <View
              testID="topbar-daemon-popover"
              style={{
                width: 368,
                ...floatingSurfaceStyle(props.palette()),
                borderRadius: props.palette().radius.md,
                overflow: "hidden",
                flexDirection: "column",
              }}
            >
              {/* Popover Header */}
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 14,
                  paddingVertical: 10,
                  borderBottomWidth: 1,
                  borderBottomColor: props.palette().lineDefault,
                  backgroundColor: props.palette().bgHeader,
                  gap: 8,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1, minWidth: 0 }}>
                  <View
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: props.palette().radius.pill,
                      backgroundColor: daemonDotColor(),
                      flexShrink: 0,
                    }}
                  />
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(12),
                      fontWeight: "700",
                      color: props.palette().textPrimary,
                      numberOfLines: 1,
                      flexShrink: 1,
                    }}
                  >
                    {t(store.locale(), "daemon.panelTitle")}
                  </Text>
                </View>

                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 }}>
                  <If when={Boolean(formatDaemonUptime(store.daemonStatus()?.uptimeMs))}>
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(11),
                        color: props.palette().textMuted,
                      }}
                    >
                      {formatDaemonUptime(store.daemonStatus()?.uptimeMs)}
                    </Text>
                  </If>
                  <View
                    role="button"
                    testID="modal-daemon-close"
                    onPress={closeDaemonPopover}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={{
                      padding: 4,
                      borderRadius: props.palette().radius.sm,
                      cursor: "pointer",
                    }}
                  >
                    <SolarIcon name="close" size={13} color={props.palette().textSecondary} />
                  </View>
                </View>
              </View>

              {/* Status Diagnostic Rows */}
              <View style={{ padding: 12, gap: 6 }}>
                {/* Row 1: Connection State + PID + Version/Seq */}
                <View
                  testID="daemon-live-row-state"
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    backgroundColor: props.palette().bgSurface,
                    borderRadius: props.palette().radius.sm,
                    gap: 10,
                    overflow: "hidden",
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(12),
                      color: props.palette().textSecondary,
                      flexShrink: 0,
                    }}
                  >
                    {t(store.locale(), "daemon.rowState")}
                  </Text>
                  <View style={{ flex: 1, minWidth: 0, alignItems: "flex-end", gap: 2 }}>
                    <Text
                      testID="daemon-live-val-state"
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(12),
                        fontWeight: "600",
                        color: store.daemonRestarting()
                          ? props.palette().amberText
                          : store.breakerActive()
                            ? props.palette().redText
                            : store.connectionState() === "connected"
                              ? props.palette().greenText
                              : props.palette().textPrimary,
                        textAlign: "right",
                        numberOfLines: 1,
                      }}
                    >
                      {(() => {
                        const loc = store.locale();
                        const pid = store.daemonStatus()?.pid ?? store.daemonInfo()?.pid;
                        if (store.daemonRestarting()) return t(loc, "daemon.stateRestarting");
                        if (store.breakerActive()) {
                          return `${t(loc, "daemon.stateTripped")}${pid ? ` · PID ${pid}` : ""}`;
                        }
                        if (store.connectionState() === "connected") {
                          return `${t(loc, "daemon.stateLive")}${pid ? ` · PID ${pid}` : ""}`;
                        }
                        if (store.connectionState() === "connecting") {
                          return t(loc, "daemon.stateConnecting");
                        }
                        if (store.isDemoMode) {
                          return `${t(loc, "daemon.stateDemo")}${pid ? ` · PID ${pid}` : ""}`;
                        }
                        return t(loc, "daemon.stateOffline");
                      })()}
                    </Text>
                    <Text
                      testID="daemon-live-sub-state"
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(11),
                        color: props.palette().textMuted,
                        textAlign: "right",
                        numberOfLines: 1,
                      }}
                    >
                      {`v${store.daemonStatus()?.version ?? store.daemonInfo()?.version ?? "1.0.0"} · seq #${store.lastSeqId()}`}
                    </Text>
                  </View>
                </View>

                {/* Row 2: Listening Address / RPC Gateway (preserves modal-daemon-*-rpc-gateway testIDs) */}
                <View
                  testID="modal-daemon-row-rpc-gateway"
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    backgroundColor: props.palette().bgSurface,
                    borderRadius: props.palette().radius.sm,
                    gap: 10,
                    overflow: "hidden",
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(12),
                      color: props.palette().textSecondary,
                      flexShrink: 0,
                    }}
                  >
                    {t(store.locale(), "daemon.rowEndpoint")}
                  </Text>
                  <View style={{ flex: 1, minWidth: 0, alignItems: "flex-end", gap: 2 }}>
                    <Text
                      testID="modal-daemon-val-rpc-gateway"
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(12),
                        color: props.palette().textPrimary,
                        textAlign: "right",
                        numberOfLines: 1,
                      }}
                    >
                      {store.daemonStatus()?.wsUrl ?? store.daemonInfo()?.wsUrl ?? store.client.wsUrl}
                    </Text>
                    <Text
                      testID="modal-daemon-sub-rpc-gateway"
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(11),
                        color: props.palette().textMuted,
                        textAlign: "right",
                        numberOfLines: 1,
                      }}
                    >
                      {(() => {
                        const st = store.daemonStatus();
                        const info = store.daemonInfo();
                        if (st?.httpUrl) return st.httpUrl;
                        if (info?.httpUrl) return info.httpUrl;
                        const port = st?.port ?? info?.port ?? 48219;
                        return `http://127.0.0.1:${port}`;
                      })()}
                    </Text>
                  </View>
                </View>

                {/* Row 3: MCP Health Status */}
                <View
                  testID="daemon-live-row-mcp"
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    backgroundColor: props.palette().bgSurface,
                    borderRadius: props.palette().radius.sm,
                    gap: 10,
                    overflow: "hidden",
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(12),
                      color: props.palette().textSecondary,
                      flexShrink: 0,
                    }}
                  >
                    {t(store.locale(), "daemon.rowMcpHealth")}
                  </Text>
                  <View style={{ flex: 1, minWidth: 0, alignItems: "flex-end", gap: 2 }}>
                    <Text
                      testID="daemon-live-val-mcp"
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(12),
                        color:
                          store.connectionState() !== "connected" && !store.isDemoMode
                            ? props.palette().textMuted
                            : store.daemonStatus()?.mcpHealthy === false
                              ? props.palette().amberText
                              : props.palette().greenText,
                        textAlign: "right",
                        numberOfLines: 1,
                      }}
                    >
                      {(() => {
                        const loc = store.locale();
                        if (store.connectionState() !== "connected" && !store.isDemoMode) {
                          return t(loc, "daemon.mcpOffline");
                        }
                        const st = store.daemonStatus();
                        if (st?.mcpHealthy === false) {
                          return t(loc, "daemon.mcpUnhealthy");
                        }
                        return t(loc, "daemon.mcpHealthySummary", {
                          tools: st?.mcpToolsCount ?? 37,
                        });
                      })()}
                    </Text>
                    <If when={store.connectionState() === "connected" || store.isDemoMode}>
                      <Text
                        testID="daemon-live-sub-mcp"
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(11),
                          color: props.palette().textMuted,
                          textAlign: "right",
                          numberOfLines: 1,
                        }}
                      >
                        {t(store.locale(), "daemon.mcpHealthyDetail", {
                          sessions: store.daemonStatus()?.mcpActiveSessions ?? 0,
                          warm: store.daemonStatus()?.warmAcpSessions ?? 0,
                        })}
                      </Text>
                    </If>
                  </View>
                </View>

                {/* Row 4: Running / Interrupted Workers */}
                <View
                  testID="daemon-live-row-workers"
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    backgroundColor: props.palette().bgSurface,
                    borderRadius: props.palette().radius.sm,
                    gap: 10,
                    overflow: "hidden",
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(12),
                      color: props.palette().textSecondary,
                      flexShrink: 0,
                    }}
                  >
                    {t(store.locale(), "daemon.rowWorkers")}
                  </Text>
                  <View style={{ flex: 1, minWidth: 0, alignItems: "flex-end", gap: 2 }}>
                    <Text
                      testID="daemon-live-val-workers"
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(12),
                        color:
                          store.daemonRunningWorkers().length > 0
                            ? props.palette().accentText
                            : props.palette().textPrimary,
                        textAlign: "right",
                        numberOfLines: 1,
                      }}
                    >
                      {(() => {
                        const running = store.daemonRunningWorkers();
                        if (running.length === 0) {
                          return t(store.locale(), "daemon.workersIdle");
                        }
                        const codes = running
                          .slice(0, 3)
                          .map((w) => w.code)
                          .join(", ");
                        const extra = running.length > 3 ? ` +${running.length - 3}` : "";
                        return `${t(store.locale(), "daemon.workersRunning", { count: running.length })} (${codes}${extra})`;
                      })()}
                    </Text>
                    <If when={store.daemonInterruptedWorkers().length > 0}>
                      <Text
                        testID="daemon-live-sub-workers"
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(11),
                          color: props.palette().amberText,
                          textAlign: "right",
                          numberOfLines: 1,
                        }}
                      >
                        {t(store.locale(), "daemon.workersInterruptedSub", {
                          count: store.daemonInterruptedWorkers().length,
                        })}
                      </Text>
                    </If>
                  </View>
                </View>

                {/* One-Click Resume Banner for Strategy A Interrupted Workers */}
                <If when={store.daemonInterruptedWorkers().length > 0 && !store.daemonRestarting()}>
                  <View
                    testID="daemon-live-resume-box"
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 10,
                      paddingVertical: 8,
                      backgroundColor: props.palette().bgSurface,
                      borderWidth: 1,
                      borderColor: props.palette().amber,
                      borderRadius: props.palette().radius.sm,
                      gap: 8,
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(12),
                        color: props.palette().amberText,
                        flex: 1,
                      }}
                    >
                      {t(store.locale(), "daemon.resumeBanner", {
                        count: store.daemonInterruptedWorkers().length,
                      })}
                    </Text>
                    <View
                      role="button"
                      testID="daemon-live-resume-btn"
                      disabled={store.daemonResumingWorkers()}
                      onPress={() => void store.resumeInterruptedWorkers()}
                      hoverStyle={store.daemonResumingWorkers() ? undefined : { opacity: 0.9 }}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 5,
                        backgroundColor: props.palette().accent,
                        borderRadius: props.palette().radius.sm,
                        cursor: store.daemonResumingWorkers() ? "default" : "pointer",
                        flexShrink: 0,
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(11),
                          fontWeight: "700",
                          color: props.palette().accentFg,
                        }}
                      >
                        {store.daemonResumingWorkers()
                          ? t(store.locale(), "daemon.resumingBtn")
                          : t(store.locale(), "daemon.resumeAllBtn")}
                      </Text>
                    </View>
                  </View>
                </If>

                {/* Strategy A Inline Confirmation Card when N > 0 Running Workers */}
                <If when={pendingConfirmWorkers() !== null && !store.daemonRestarting()}>
                  <View
                    testID="daemon-live-confirm-box"
                    style={{
                      padding: 10,
                      gap: 8,
                      backgroundColor: props.palette().bgSurface,
                      borderWidth: 1,
                      borderColor: props.palette().amber,
                      borderRadius: props.palette().radius.sm,
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(12),
                        fontWeight: "700",
                        color: props.palette().amberText,
                      }}
                    >
                      {t(store.locale(), "daemon.confirmTitle")}
                    </Text>
                    <Text
                      testID="daemon-live-confirm-body"
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(12),
                        lineHeight: lh(17),
                        color: props.palette().textPrimary,
                      }}
                    >
                      {t(store.locale(), "daemon.confirmRunningBody", {
                        count: pendingConfirmWorkers()?.length ?? 0,
                      })}
                    </Text>
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(11),
                        color: props.palette().textSecondary,
                        numberOfLines: 2,
                      }}
                    >
                      {(pendingConfirmWorkers() ?? []).map((w) => w.code).join(" · ")}
                    </Text>
                    <View
                      style={{
                        flexDirection: "row",
                        justifyContent: "flex-end",
                        gap: 8,
                      }}
                    >
                      <View
                        role="button"
                        testID="daemon-live-confirm-cancel"
                        onPress={() => pendingConfirmWorkers.set(null)}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 5,
                          borderRadius: props.palette().radius.sm,
                          cursor: "pointer",
                        }}
                      >
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(11),
                            color: props.palette().textSecondary,
                          }}
                        >
                          {t(store.locale(), "common.cancel")}
                        </Text>
                      </View>
                      <View
                        role="button"
                        testID="daemon-live-confirm-accept"
                        onPress={handleConfirmHotRestart}
                        hoverStyle={{ opacity: 0.9 }}
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 5,
                          backgroundColor: props.palette().amber,
                          borderRadius: props.palette().radius.sm,
                          cursor: "pointer",
                        }}
                      >
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(11),
                            fontWeight: "700",
                            color: "#1B1F27",
                          }}
                        >
                          {t(store.locale(), "daemon.confirmAction")}
                        </Text>
                      </View>
                    </View>
                  </View>
                </If>

                {/* Status Refresh / Hot Restart Feedback Banner */}
                <If when={store.daemonFeedback() !== null}>
                  <View
                    testID="daemon-live-feedback"
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 7,
                      paddingHorizontal: 10,
                      paddingVertical: 6,
                      backgroundColor: props.palette().bgSurface,
                      borderWidth: 1,
                      borderColor:
                        store.daemonFeedback()?.kind === "error"
                          ? props.palette().red
                          : store.daemonFeedback()?.kind === "ok"
                            ? props.palette().green
                            : props.palette().lineStrong,
                      borderRadius: props.palette().radius.sm,
                    }}
                  >
                    <View
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: props.palette().radius.pill,
                        backgroundColor:
                          store.daemonFeedback()?.kind === "error"
                            ? props.palette().red
                            : store.daemonFeedback()?.kind === "ok"
                              ? props.palette().green
                              : props.palette().amber,
                        flexShrink: 0,
                      }}
                    />
                    <Text
                      testID="daemon-live-feedback-text"
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(11),
                        color:
                          store.daemonFeedback()?.kind === "error"
                            ? props.palette().redText
                            : store.daemonFeedback()?.kind === "ok"
                              ? props.palette().greenText
                              : props.palette().textSecondary,
                        flex: 1,
                      }}
                    >
                      {store.daemonFeedback()?.text ?? ""}
                    </Text>
                  </View>
                </If>
              </View>

              {/* Popover Footer Action Bar */}
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  borderTopWidth: 1,
                  borderTopColor: props.palette().lineSubtle,
                  backgroundColor: props.palette().bgHeader,
                  gap: 8,
                }}
              >
                <View
                  role="button"
                  testID="daemon-live-refresh-btn"
                  disabled={store.daemonRefreshing() || store.daemonRestarting()}
                  onPress={() => void store.refreshDaemonStatus()}
                  hoverStyle={
                    store.daemonRefreshing() || store.daemonRestarting()
                      ? undefined
                      : { backgroundColor: props.palette().bgHover }
                  }
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                    borderWidth: 1,
                    borderColor: props.palette().lineDefault,
                    borderRadius: props.palette().radius.sm,
                    opacity: store.daemonRefreshing() || store.daemonRestarting() ? 0.55 : 1,
                    cursor:
                      store.daemonRefreshing() || store.daemonRestarting() ? "default" : "pointer",
                  }}
                >
                  <SolarIcon name="refresh" size={12} color={props.palette().textPrimary} />
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(12),
                      color: props.palette().textPrimary,
                    }}
                  >
                    {store.daemonRefreshing()
                      ? t(store.locale(), "daemon.refreshingBtn")
                      : t(store.locale(), "daemon.refreshBtn")}
                  </Text>
                </View>

                <View
                  role="button"
                  testID="daemon-live-restart-btn"
                  disabled={store.daemonRestarting()}
                  onPress={handleHotRestartClick}
                  hoverStyle={store.daemonRestarting() ? undefined : { opacity: 0.9 }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    backgroundColor: props.palette().structuralActionBg,
                    borderRadius: props.palette().radius.sm,
                    opacity: store.daemonRestarting() ? 0.6 : 1,
                    cursor: store.daemonRestarting() ? "default" : "pointer",
                  }}
                >
                  <SolarIcon name="bolt" size={12} color={props.palette().structuralActionFg} />
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(12),
                      fontWeight: "700",
                      color: props.palette().structuralActionFg,
                    }}
                  >
                    {store.daemonRestarting()
                      ? t(store.locale(), "daemon.hotRestartingBtn")
                      : t(store.locale(), "daemon.hotRestartBtn")}
                  </Text>
                </View>
              </View>
            </View>
          </Overlay>
        </If>

        {/* 1. Theme Toggle (Crisp Solar Moon / Sun) */}
        <View
          role="button"
          testID="topbar-theme-toggle"
          accessibilityLabel={
            props.themeMode() === "dark"
              ? t(store.locale(), "topbar.themeToLightA11y")
              : t(store.locale(), "topbar.themeToDarkA11y")
          }
          tooltip={iconTooltip(() =>
            props.themeMode() === "dark"
              ? t(store.locale(), "topbar.themeToLightA11y")
              : t(store.locale(), "topbar.themeToDarkA11y"),
          )}
          onPress={props.onToggleTheme}
          hoverStyle={{ backgroundColor: hoverBg() }}
          style={{
            ...HOVER_TRANSITION,
            width: btnSize,
            height: btnSize,
            borderRadius: props.palette().radius.md,
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
          }}
        >
          <SolarIcon
            name={props.themeMode() === "dark" ? "moon" : "sun"}
            size={iconSize}
            color={fgSecondary()}
          />
        </View>

        {/* 2. Language Menu (Crisp Solar Globe Icon -> Anchored Overlay Dropdown) */}
        <View
          ref={(el) => localeBtnRef.set(el)}
          role="button"
          testID="topbar-locale-toggle"
          accessibilityLabel={t(store.locale(), "topbar.localeSwitchA11y")}
          tooltip={iconTooltip(() => t(store.locale(), "topbar.localeSwitchA11y"))}
          onPress={() => {
            closeDaemonPopover();
            updateMenuOpen.set(false);
            localeMenuOpen.update((v) => !v);
          }}
          hoverStyle={{ backgroundColor: hoverBg() }}
          style={{
            ...HOVER_TRANSITION,
            width: btnSize,
            height: btnSize,
            borderRadius: props.palette().radius.md,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: localeMenuOpen() ? activeBg() : "transparent",
            cursor: "pointer",
          }}
        >
          <SolarIcon
            name="globe"
            size={iconSize}
            color={localeMenuOpen() ? fgPrimary() : fgSecondary()}
          />
        </View>

        <If when={localeMenuOpen()}>
          <Overlay
            anchor={localeBtnRef()}
            placement="bottom"
            align={popoverAlign}
            offset={4}
            onPressOutside={() => localeMenuOpen.set(false)}
            onCancel={() => localeMenuOpen.set(false)}
          >
            <View
              testID="topbar-locale-menu"
              style={{
                width: 144,
                ...floatingSurfaceStyle(props.palette()),
                borderRadius: props.palette().radius.md,
                overflow: "hidden",
                paddingVertical: 0,
              }}
            >
              <View
                role="button"
                testID="topbar-lang-zh"
                onPress={() => {
                  store.setLocale("zh");
                  localeMenuOpen.set(false);
                }}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 12,
                  paddingVertical: 7,
                  borderTopLeftRadius: Math.max(0, props.palette().radius.md - 1),
                  borderTopRightRadius: Math.max(0, props.palette().radius.md - 1),
                  backgroundColor:
                    store.locale() === "zh" ? props.palette().bgActive : "transparent",
                  cursor: "pointer",
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(13),
                    lineHeight: lh(17),
                    fontWeight: store.locale() === "zh" ? "600" : "400",
                    color:
                      store.locale() === "zh"
                        ? props.palette().textPrimary
                        : props.palette().textSecondary,
                  }}
                >
                  {t(store.locale(), "settings.languageZh")}
                </Text>
                <If when={store.locale() === "zh"}>
                  <View style={{ width: 6, height: 6, borderRadius: props.palette().radius.pill, backgroundColor: props.palette().accent }} />
                </If>
              </View>

              <View
                role="button"
                testID="topbar-lang-en"
                onPress={() => {
                  store.setLocale("en");
                  localeMenuOpen.set(false);
                }}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 12,
                  paddingVertical: 7,
                  borderBottomLeftRadius: Math.max(0, props.palette().radius.md - 1),
                  borderBottomRightRadius: Math.max(0, props.palette().radius.md - 1),
                  backgroundColor:
                    store.locale() === "en" ? props.palette().bgActive : "transparent",
                  cursor: "pointer",
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(13),
                    lineHeight: lh(17),
                    fontWeight: store.locale() === "en" ? "600" : "400",
                    color:
                      store.locale() === "en"
                        ? props.palette().textPrimary
                        : props.palette().textSecondary,
                  }}
                >
                  {t(store.locale(), "settings.languageEn")}
                </Text>
                <If when={store.locale() === "en"}>
                  <View style={{ width: 6, height: 6, borderRadius: props.palette().radius.pill, backgroundColor: props.palette().accent }} />
                </If>
              </View>
            </View>
          </Overlay>
        </If>
    </View>
  );
}

export interface TopBarProps {
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  onToggleTheme: () => void;
  onOpenDaemonInfo?: () => void;
  onToggleSettings: () => void;
  /** Intercepts the top-right close button so all close paths follow `closeWindowAction`. */
  onRequestClose?: (reason: "closeButton") => void;
  /** Right-panel plugins: enabled plugins get an icon slot (omitted in isolated tests -> no slots). */
  pluginManager?: PluginManager;
}

export function TopBar(props: TopBarProps) {
  const { store } = props;
  const win = isDesktopAvailable ? currentWindow() : null;

  const isMaximized = () => win?.state()?.mode === "maximized";
  const isCalendarActive = () =>
    store.rightPaneOpen() && store.rightView().kind === "calendar";
  const isAuditActive = () =>
    store.rightPaneOpen() && store.rightView().kind === "audit";
  const isSettingsActive = () =>
    store.rightPaneOpen() && store.rightView().kind === "settings";

  const titleBarHeight = () => win?.titleBar().height || SHELL_METRICS.topbarHeight;
  const titleBarRightInset = () => win?.titleBar().right ?? 0;

  const showCustomWinControls = () =>
    Boolean(win && platform.os === "windows" && titleBarRightInset() === 0);

  const proj = () => store.activeProject();
  const agent = () => store.activeAgent();
  const isAgentBreadcrumb = () => store.talkLevel() === "agent" && Boolean(agent().id);

  // R-3: Native GPUI compositor opacity + transform transition for the Sub-Agent breadcrumb
  // (zero 16ms JS rAF loop competing with ChatView's levelSlider, and zero remount churn on warm switches).
  interface BreadcrumbSnapshot {
    projectId: string;
    projectName: string;
    accentIndex: number;
    agentCode: string;
    isolationMode: string | undefined;
  }
  const initialBreadcrumbActive = untracked(() => isAgentBreadcrumb());
  const breadcrumbVisible = signal(initialBreadcrumbActive);
  const lastBreadcrumb = signal<BreadcrumbSnapshot | null>(
    initialBreadcrumbActive
      ? untracked(() => ({
          projectId: proj().id,
          projectName: proj().name,
          accentIndex: proj().accentIndex,
          agentCode: agent().code,
          isolationMode: agent().isolationMode,
        }))
      : null,
  );
  let lastBreadcrumbOpen = initialBreadcrumbActive;
  let breadcrumbHideTimer: ReturnType<typeof setTimeout> | undefined;
  const cancelBreadcrumbHide = () => {
    if (breadcrumbHideTimer !== undefined) {
      clearTimeout(breadcrumbHideTimer);
      breadcrumbHideTimer = undefined;
    }
  };
  cleanup(cancelBreadcrumbHide);

  effect(() => {
    const activeNow = isAgentBreadcrumb();
    if (activeNow) {
      const p = proj();
      const a = agent();
      untracked(() => {
        const prev = lastBreadcrumb();
        if (
          !prev ||
          prev.projectId !== p.id ||
          prev.projectName !== p.name ||
          prev.accentIndex !== p.accentIndex ||
          prev.agentCode !== a.code ||
          prev.isolationMode !== a.isolationMode
        ) {
          lastBreadcrumb.set({
            projectId: p.id,
            projectName: p.name,
            accentIndex: p.accentIndex,
            agentCode: a.code,
            isolationMode: a.isolationMode,
          });
        }
      });
    }
    if (activeNow === lastBreadcrumbOpen) return;
    lastBreadcrumbOpen = activeNow;
    untracked(() => {
      cancelBreadcrumbHide();
      if (activeNow) {
        breadcrumbVisible.set(true);
        return;
      }
      if (isAppMotionReduced()) {
        breadcrumbVisible.set(false);
        return;
      }
      // Let native 180ms opacity/transform exit glide finish, then flip visibility: "hidden".
      breadcrumbHideTimer = setTimeout(() => {
        breadcrumbHideTimer = undefined;
        if (!untracked(isAgentBreadcrumb)) {
          breadcrumbVisible.set(false);
        }
      }, 185);
    });
  });

  const sidePillSummary = () =>
    resolveSidePillSummary(
      store.allSideThreads(),
      store.focusedSideThread(),
      store.locale(),
    );

  const stageAnchorTooltip = () => (
    <Tooltip
      placement="bottom"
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
        {isAgentBreadcrumb()
          ? t(store.locale(), "v2.breadcrumbBackAnnaTooltip")
          : t(store.locale(), "stage.avatarSettingsTooltip")}
      </Text>
    </Tooltip>
  );

  const iconTooltip = (label: () => string) => (
    <Tooltip
      placement="bottom"
      offset={SPACE[2]}
      delay={280}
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

  return (
    <TitleBar
      testID="custom-titlebar"
      style={{
        height: titleBarHeight(),
        minHeight: SHELL_METRICS.topbarHeight,
        flexDirection: "row",
        alignItems: "stretch",
        justifyContent: "space-between",
        backgroundColor: "transparent",
        paddingLeft: LAYOUT_SPACE.topbarPadX,
      }}
    >
      {/* CenterStage Top Zone:
          - Left: Smoothly sliding Project/Agent Breadcrumb (hidden in Global ANNA view to keep top uncluttered)
          - Middle: Full draggable window titlebar spacer (5 mode tabs live vertically on CenterStage's right rail) */}
      <View
        testID="stage-header-bar"
        style={{
          flex: 1,
          minWidth: 0,
          height: "100%",
          flexDirection: "row",
          alignItems: "center",
          gap: LAYOUT_SPACE.inlineGroup,
        }}
      >
        <If when={lastBreadcrumb()}>
          {(crumb) => {
            const active = () => isAgentBreadcrumb();
            const visible = () => breadcrumbVisible();
            const reduced = () => isAppMotionReduced();
            const crumbAccent = () => resolveProjectAccent(crumb().accentIndex, props.themeMode()).color;
            return (
              <View
                testID="stage-breadcrumb-slide-host"
                desktop={{ windowDrag: false }}
                accessibilityElementsHidden={!visible()}
                importantForAccessibility={visible() ? "auto" : "no-hide-descendants"}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: LAYOUT_SPACE.inlineGroup,
                  flexShrink: 1,
                  minWidth: 0,
                  paddingHorizontal: 8,
                  paddingVertical: 3,
                  borderRadius: props.palette().radius.pill,
                  backgroundColor: props.palette().bgBase,
                  visibility: visible() ? "visible" : "hidden",
                  opacity: active() ? 1 : 0,
                  transform: [{ translateX: active() ? 0 : -16 }],
                  transitionProperty: reduced() ? undefined : "opacity, transform",
                  transitionDuration: reduced() ? 0 : 180,
                  transitionTimingFunction: "ease-out",
                  pointerEvents: active() ? "auto" : "none",
                }}
              >
                <View
                  role="button"
                  testID="stage-breadcrumb-back-anna"
                  accessibilityLabel={t(store.locale(), "v2.breadcrumbBackAnnaTooltip")}
                  tooltip={stageAnchorTooltip()}
                  onPress={() => store.selectGlobalAnna()}
                  hoverStyle={{ opacity: 0.72 }}
                  style={{
                    ...HOVER_TRANSITION,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: "transparent",
                    cursor: "pointer",
                    flexShrink: 0,
                  }}
                >
                  <If
                    when={store.globalState().customAvatarUrl}
                    else={
                      <Image
                        testID="stage-anna-wordmark"
                        accessibilityLabel="ANNA"
                        src={props.themeMode() === "dark" ? annaWordmarkDark : annaWordmarkLight}
                        style={{ width: 60, height: 15, objectFit: "contain" }}
                      />
                    }
                  >
                    {(customUrl) => (
                      <Image
                        testID="stage-anna-custom-avatar"
                        src={customUrl()}
                        style={{ width: 24, height: 24, objectFit: "cover" }}
                      />
                    )}
                  </If>
                </View>

                {/* V2 Sub-Agent Drill-Down Path: / ● {Project} / {Agent.code} */}
                <View
                  testID="stage-v2-breadcrumb"
                  style={{ flexDirection: "row", alignItems: "center", gap: LAYOUT_SPACE.inlineTight, flexShrink: 1, minWidth: 0 }}
                >
                  <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textFaint }}>/</Text>

                  <View
                    role="button"
                    testID="stage-breadcrumb-project"
                    onPress={() => store.selectProjectWorkspace(crumb().projectId)}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={{
                      ...HOVER_TRANSITION,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: LAYOUT_SPACE.inlineTight,
                      paddingHorizontal: SPACE[2],
                      paddingVertical: SPACE[1],
                      borderRadius: props.palette().radius.sm,
                      cursor: "pointer",
                      flexShrink: 1,
                      minWidth: 0,
                    }}
                  >
                    <View
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: props.palette().radius.pill,
                        backgroundColor: crumbAccent(),
                        flexShrink: 0,
                      }}
                    />
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(12),
                        fontWeight: "600",
                        color: props.palette().textSecondary,
                        numberOfLines: 1,
                      }}
                    >
                      {crumb().projectName}
                    </Text>
                  </View>

                  <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textFaint }}>/</Text>

                  <Text
                    testID="stage-heading-title"
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(13),
                      fontWeight: "700",
                      color: props.palette().textPrimary,
                      numberOfLines: 1,
                      flexShrink: 1,
                    }}
                  >
                    {crumb().agentCode}
                  </Text>

                  <If when={crumb().isolationMode && crumb().isolationMode !== "worktree"}>
                    <View
                      testID="stage-breadcrumb-dir-badge"
                      style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}
                    >
                      <Text style={statusBadgeTextStyle(props.palette(), "neutral", { mono: true, compact: true })}>
                        DIR
                      </Text>
                    </View>
                  </If>

                  <If when={(crumb().isolationMode ?? "worktree") === "worktree"}>
                    <View
                      role="button"
                      testID="stage-agent-diff-btn"
                      onPress={() => store.showDiffView()}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={{
                        ...HOVER_TRANSITION,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: LAYOUT_SPACE.inlineTight,
                        height: SHELL_METRICS.microButtonSize,
                        marginLeft: SPACE[1],
                        paddingHorizontal: SPACE[2],
                        backgroundColor: props.palette().bgSurface,
                        borderWidth: 1,
                        borderColor: props.palette().lineDefault,
                        borderRadius: props.palette().radius.sm,
                        cursor: "pointer",
                        flexShrink: 0,
                      }}
                    >
                      <SolarIcon name="diff" size={12} color={props.palette().textPrimary} />
                      <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), lineHeight: lh(14), fontWeight: "600", color: props.palette().textPrimary, numberOfLines: 1 }}>
                        {t(store.locale(), "v2.handoffBtnDiff")}
                      </Text>
                    </View>
                  </If>
                </View>
              </View>
            );
          }}
        </If>

        {/* Draggable Window TitleBar Spacer over CenterStage */}
        <View
          desktop={{ windowDrag: true }}
          style={{
            flex: 1,
            minWidth: 0,
            height: "100%",
          }}
        />
      </View>

      {/* Right Toolbar Zone */}
      <View
        desktop={{ windowDrag: false }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: LAYOUT_SPACE.topbarActionGap,
          paddingRight: showCustomWinControls() ? 0 : SPACE[2],
          height: "100%",
          flexShrink: 0,
        }}
      >
        {/* Prominent DEV Sandbox Banner in Topbar Header */}
        <DevModeBadge
          store={store}
          palette={props.palette}
          variant="banner"
          testID="topbar-dev-banner"
        />

        {/* On macOS, Update / LIVE / Theme / Language move to LeftSidebar's 44px bar beside the traffic lights.
            On Windows, they remain here in their original positions with zero regression. */}
        <If when={platform.os !== "macos"}>
          <TopBarGlobalControls
            store={store}
            palette={props.palette}
            themeMode={props.themeMode}
            onToggleTheme={props.onToggleTheme}
            surface="topbar"
          />
        </If>

        {/* 2b. Light-floating elevated plugin dock (global `radius.md` outer frame + zero-gap flush interior
            + concentric inner `max(0, outerRadius - 1)` edge highlights, zero vertical dividers).
            Hidden when no plugin is enabled; 1st press opens the plugin in the right pane, 2nd press exits it. */}
        <If when={(props.pluginManager?.enabledPlugins().length ?? 0) > 0}>
          <View
            testID="topbar-plugin-dock"
            style={{
              ...elevatedCardStyle(props.palette()),
              borderRadius: resolveTopBarPluginDockGeometry(props.palette()).outerRadius,
              overflow: "visible",
              flexDirection: "row",
              alignItems: "center",
              height: SHELL_METRICS.iconButtonSize,
              padding: TOPBAR_PLUGIN_DOCK_PAD,
              gap: TOPBAR_PLUGIN_DOCK_GAP,
              marginHorizontal: SPACE[1],
              flexShrink: 0,
            }}
          >
            <Each of={props.pluginManager?.enabledPlugins() ?? []} key={(e) => e.manifest.id}>
              {(entry, idxAccessor) => {
                const id = () => entry().manifest.id;
                const active = () => store.activePluginId() === id() || Boolean(props.pluginManager?.hasOpenWindow(id()));
                const label = () => pluginDisplayName(entry().manifest, store.locale());
                const pluginHasUpdate = () => Boolean(props.pluginManager?.hasUpdate(id()));
                const isFirst = () => idxAccessor() === 0;
                const isLast = () =>
                  idxAccessor() === (props.pluginManager?.enabledPlugins().length ?? 0) - 1;
                const innerR = () => resolveTopBarPluginDockGeometry(props.palette()).innerRadius;
                return (
                  <View
                    role="button"
                    testID={`topbar-plugin-${id()}`}
                    accessibilityLabel={label()}
                    accessibilityState={{ selected: active() }}
                    tooltip={iconTooltip(() =>
                      pluginHasUpdate()
                        ? t(store.locale(), "topbar.pluginUpdateTooltip", { name: label() })
                        : label(),
                    )}
                    onPress={() => {
                      const pid = id();
                      if (props.pluginManager) {
                        void props.pluginManager.launchPlugin(pid, {
                          workspaceId: store.activeProjectId() || "anna",
                          openInSidebar: () => store.openPluginView(pid),
                          toggleInSidebar: () => store.togglePluginView(pid),
                          isActiveDockedInSidebar: store.activePluginId() === pid,
                        });
                      } else {
                        store.togglePluginView(pid);
                      }
                    }}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={{
                      ...HOVER_TRANSITION,
                      position: "relative",
                      width: TOPBAR_PLUGIN_DOCK_ITEM_SIZE,
                      height: TOPBAR_PLUGIN_DOCK_ITEM_SIZE,
                      borderTopLeftRadius: isFirst() ? innerR() : 0,
                      borderBottomLeftRadius: isFirst() ? innerR() : 0,
                      borderTopRightRadius: isLast() ? innerR() : 0,
                      borderBottomRightRadius: isLast() ? innerR() : 0,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: active() ? props.palette().bgActive : "transparent",
                      cursor: "pointer",
                    }}
                  >
                    <PluginIcon
                      icon={entry().manifest.icon}
                      size={entry().manifest.icon.kind === "svg" ? 18 : 16}
                      color={active() ? props.palette().textPrimary : props.palette().textSecondary}
                      themeMode={props.palette().mode}
                      directory={entry().directory}
                    />
                    <If when={pluginHasUpdate()}>
                      <View
                        testID={`topbar-plugin-update-dot-${id()}`}
                        style={{
                          position: "absolute",
                          top: 4,
                          right: 4,
                          width: 6,
                          height: 6,
                          borderRadius: props.palette().radius.pill,
                          backgroundColor: props.palette().accent,
                        }}
                      />
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>

        {/* 2c. Cross-Page Collapsed SideChat Navigation Pill (mounted strictly when >=1 live `/side` thread exists;
            click pill body to expand/collapse RightPane SideChat from any page without destroying; click `×` to burn-destroy). */}
        <If when={sidePillSummary()}>
          {(pillAcc) => (
            <View
              testID="topbar-sidechat-nav-wrap"
              style={{
                flexDirection: "row",
                alignItems: "center",
                height: 30,
                borderRadius: props.palette().radius.md,
                backgroundColor: store.sideChatOpen()
                  ? props.palette().bgFloatingPane
                  : pillAcc().tone === "error"
                    ? props.palette().redTint
                    : props.palette().bgSurface,
                borderWidth: 1,
                borderColor: store.sideChatOpen()
                  ? props.palette().lineStrong
                  : pillAcc().tone === "error"
                    ? hexToRgba(props.palette().red, 0.35)
                    : pillAcc().tone === "streaming"
                      ? props.palette().lineStrong
                      : props.palette().lineDefault,
                boxShadow: store.sideChatOpen()
                  ? props.palette().shadowCard
                  : undefined,
                flexShrink: 0,
              }}
            >
              <View
                role="button"
                testID="topbar-sidechat-nav-pill"
                accessibilityLabel={
                  store.sideChatOpen()
                    ? t(store.locale(), resolveSideCollapseA11yKey(store.allSideThreads()))
                    : t(store.locale(), "sideThread.pillExpandA11y")
                }
                accessibilityState={{ selected: store.sideChatOpen() }}
                tooltip={iconTooltip(() =>
                  store.sideChatOpen()
                    ? t(store.locale(), resolveSideCollapseA11yKey(store.allSideThreads()))
                    : t(store.locale(), "sideThread.pillExpandA11y"),
                )}
                onPress={() => void store.toggleSideChatPane()}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  height: "100%",
                  paddingLeft: 9,
                  paddingRight: 7,
                  borderRadius: Math.max(0, props.palette().radius.md - 1),
                  cursor: "pointer",
                }}
              >
                <If
                  when={pillAcc().tone === "streaming"}
                  else={
                    <View
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: props.palette().radius.pill,
                        backgroundColor:
                          pillAcc().tone === "error"
                            ? props.palette().red
                            : pillAcc().tone === "replied"
                              ? props.palette().green
                              : props.palette().textFaint,
                        flexShrink: 0,
                      }}
                    />
                  }
                >
                  <AnnaSpinner size={11} active={() => Boolean(sidePillSummary())} />
                </If>
                <Text
                  testID="topbar-sidechat-nav-label"
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11.5),
                    fontWeight: store.sideChatOpen() ? "600" : "500",
                    color:
                      pillAcc().tone === "error"
                        ? props.palette().redText
                        : store.sideChatOpen()
                          ? props.palette().textPrimary
                          : props.palette().textSecondary,
                    maxWidth: 168,
                    numberOfLines: 1,
                  }}
                >
                  {pillAcc().label}
                </Text>
                <If when={pillAcc().count > 1}>
                  <View
                    style={{
                      paddingHorizontal: 5,
                      paddingVertical: 1,
                      borderRadius: props.palette().radius.pill,
                      backgroundColor: hexToRgba(
                        props.palette().textPrimary,
                        props.palette().mode === "dark" ? 0.1 : 0.065,
                      ),
                    }}
                  >
                    <Text
                      testID="topbar-sidechat-nav-count"
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(10),
                        fontWeight: "600",
                        color: props.palette().textSecondary,
                        fontVariant: ["tabular-nums"],
                      }}
                    >
                      ×{pillAcc().count}
                    </Text>
                  </View>
                </If>
              </View>

              <View
                style={{
                  width: 1,
                  height: 14,
                  backgroundColor: props.palette().lineSubtle,
                  flexShrink: 0,
                }}
              />

              <View
                role="button"
                testID="topbar-sidechat-nav-close"
                accessibilityLabel={t(store.locale(), "sideThread.closeAndDestroyA11y")}
                tooltip={iconTooltip(() => t(store.locale(), "sideThread.closeAndDestroyA11y"))}
                onPress={() => void store.closeAndDestroySideChat()}
                hoverStyle={{ backgroundColor: props.palette().redTint }}
                style={{
                  ...HOVER_TRANSITION,
                  width: 24,
                  height: 24,
                  marginHorizontal: 2,
                  borderRadius: props.palette().radius.sm,
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                }}
              >
                <SolarIcon name="close" size={11} color={props.palette().textMuted} />
              </View>
            </View>
          )}
        </If>

        {/* 3. Local Disk File Tree Toggle (Crisp 18px Solar File-Tree Icon) */}
        <View
          role="button"
          testID="topbar-filetree-btn"
          accessibilityLabel={t(store.locale(), "topbar.fileTreeA11y")}
          tooltip={iconTooltip(() => t(store.locale(), "topbar.fileTreeA11y"))}
          onPress={() => store.toggleFileTree()}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{
            ...HOVER_TRANSITION,
            width: 32,
            height: 32,
            borderRadius: props.palette().radius.md,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: store.fileTreeOpen() ? props.palette().bgFloatingPane : "transparent",
            boxShadow: store.fileTreeOpen() ? props.palette().shadowCard : undefined,
            cursor: "pointer",
          }}
        >
          <SolarIcon
            name="folder-tree"
            size={18}
            color={store.fileTreeOpen() ? props.palette().textPrimary : props.palette().textSecondary}
          />
        </View>

        {/* 4. Calendar & Agenda Toggle (Crisp 18px Solar Calendar Icon -> left of Audit) */}
        <View
          role="button"
          testID="topbar-calendar-btn"
          accessibilityLabel={t(store.locale(), "topbar.calendarA11y")}
          tooltip={iconTooltip(() => t(store.locale(), "topbar.calendarA11y"))}
          onPress={() => store.toggleCalendarPane()}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{
            ...HOVER_TRANSITION,
            width: 32,
            height: 32,
            borderRadius: props.palette().radius.md,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: isCalendarActive() ? props.palette().bgFloatingPane : "transparent",
            boxShadow: isCalendarActive() ? props.palette().shadowCard : undefined,
            cursor: "pointer",
          }}
        >
          <SolarIcon
            name="calendar"
            size={18}
            color={isCalendarActive() ? props.palette().textPrimary : props.palette().textSecondary}
          />
        </View>

        {/* 5. Execution Audit & Usage Toggle (right of Calendar, left of Settings) */}
        <View
          role="button"
          testID="topbar-audit-btn"
          accessibilityLabel={t(store.locale(), "topbar.auditA11y")}
          tooltip={iconTooltip(() => t(store.locale(), "topbar.auditA11y"))}
          onPress={() => store.toggleAuditPane()}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{
            ...HOVER_TRANSITION,
            width: 32,
            height: 32,
            borderRadius: props.palette().radius.md,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: isAuditActive() ? props.palette().bgFloatingPane : "transparent",
            boxShadow: isAuditActive() ? props.palette().shadowCard : undefined,
            cursor: "pointer",
          }}
        >
          <SolarIcon
            name="audit"
            size={18}
            color={isAuditActive() ? props.palette().textPrimary : props.palette().textSecondary}
          />
        </View>

        {/* 6. Global Settings Toggle (Crisp 18px Solar Settings Gear Icon; update dots live on the 4 Settings sub-tabs) */}
        <View
          role="button"
          testID="topbar-settings-btn"
          accessibilityLabel={t(store.locale(), "topbar.settings")}
          tooltip={iconTooltip(() => t(store.locale(), "topbar.settings"))}
          onPress={props.onToggleSettings}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{
            ...HOVER_TRANSITION,
            position: "relative",
            width: 32,
            height: 32,
            borderRadius: props.palette().radius.md,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: isSettingsActive() ? props.palette().bgFloatingPane : "transparent",
            boxShadow: isSettingsActive() ? props.palette().shadowCard : undefined,
            cursor: "pointer",
          }}
        >
          <SolarIcon
            name="settings"
            size={18}
            color={isSettingsActive() ? props.palette().textPrimary : props.palette().textSecondary}
          />
        </View>

        {/* Native Windows Caption Buttons (Scaled to 44px height & crisp integer icons) */}
        <If when={showCustomWinControls()}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "stretch",
              height: "100%",
              marginLeft: 4,
            }}
          >
            <View
              role="button"
              accessibilityLabel={t(store.locale(), "topbar.winMinimize")}
              desktop={{ windowControl: "minimize" }}
              onPress={() => win?.minimize()}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                width: 46,
                height: "100%",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <SolarIcon name="minimize" size={14} color={props.palette().textSecondary} />
            </View>

            <View
              role="button"
              accessibilityLabel={
                isMaximized()
                  ? t(store.locale(), "topbar.winRestore")
                  : t(store.locale(), "topbar.winMaximize")
              }
              desktop={{ windowControl: "maximize" }}
              onPress={() => win?.setMode(isMaximized() ? "normal" : "maximized")}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                width: 46,
                height: "100%",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <SolarIcon
                name={isMaximized() ? "restore" : "maximize"}
                size={14}
                color={props.palette().textSecondary}
              />
            </View>

            <View
              role="button"
              testID="topbar-win-close-btn"
              accessibilityLabel={t(store.locale(), "topbar.winClose")}
              desktop={{ windowControl: "close" }}
              onPress={() => {
                if (props.onRequestClose) {
                  props.onRequestClose("closeButton");
                } else {
                  win?.close();
                }
              }}
              hoverStyle={{ backgroundColor: props.palette().red }}
              style={{
                width: 46,
                height: "100%",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <SolarIcon name="close" size={14} color={props.palette().textPrimary} />
            </View>
          </View>
        </If>
      </View>
    </TitleBar>
  );
}
