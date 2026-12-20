/**
 * Host 2.0 · independent plugin windows. `createPluginWindowBackend()` implements the runtime's
 * `PluginWindowBackend` with `Window.open` (nsh/desktop): the SAME live instance's `Panel` renders in a
 * frameless-titlebar desktop window (`titleBar: { style: "hidden", height: 44 }`, id `plugin:<pluginId>`,
 * restored bounds), framed by ANNA's unified 44px custom titlebar shell:
 * - Left (fixed): plugin logo + plugin name
 * - Center (slot): optional plugin custom titlebar content (`TitleBarSlot` or `host.window.setTitleBarSlot`)
 *   + flexible draggable blank spacer (legacy plugins without a slot get a clean draggable bar)
 * - Right (fixed): ANNA main TopBar's exact minimize / maximize-restore / close caption controls
 * The daemon connection stays the main window's (the plugin only talks to `host.*`).
 */
import { effect, ErrorBoundary, platform, Text, untracked, View } from "nsh";
import type { Accessor } from "nsh";
import { TitleBar } from "nsh/base";
import { currentWindow, isAvailable as isDesktopAvailable, Window, windowState, type WindowRef } from "nsh/desktop";
import { pluginWindowId } from "../../../../../packages/shared/src/plugin-protocol";
import { SolarIcon } from "../../components/Icons";
import { t } from "../../i18n";
import type { Locale } from "../../i18n/types";
import { FONT_SANS, fs, LAYOUT_SPACE, SHELL_METRICS, type NordPalette } from "../../theme/nord";
import { PluginIcon, PluginPanelSurface, pluginDisplayName } from "./PluginPanelHost";
import type { LiveInstance, PluginRuntime, PluginWindowBackend } from "./runtime";

export const PLUGIN_WINDOW_DEFAULT_SIZE = { width: 1280, height: 820 } as const;
export const PLUGIN_WINDOW_MIN_SIZE = { width: 560, height: 400 } as const;
/** Unified standalone plugin window custom titlebar height (matches ANNA main TopBar = 44px). */
export const PLUGIN_WINDOW_TITLEBAR_HEIGHT = SHELL_METRICS.topbarHeight;
/** Native Window.open `titleBar` options: hides OS titlebar and aligns with ANNA's 44px custom bar. */
export const PLUGIN_WINDOW_TITLEBAR_OPTIONS = {
  style: "hidden" as const,
  height: PLUGIN_WINDOW_TITLEBAR_HEIGHT,
};

export interface PluginWindowControlHandle {
  minimize(): void;
  setMode(mode: "normal" | "maximized"): void;
  close(): void;
  isMaximized(): boolean;
  titleBarRightInset(): number;
  setTitle?(title: string): void;
}

export interface PluginWindowBackendOptions {
  runtime: PluginRuntime;
  palette: Accessor<NordPalette>;
  locale: Accessor<Locale>;
  /** Overrides platform detection (tests). */
  available?: () => boolean;
}

export interface PluginWindowBackendHandle extends PluginWindowBackend {
  /** Closes every detached plugin window (main window closing / app shutdown). */
  closeAll(): void;
  /** Keys of instances whose window is open. */
  openKeys(): string[];
}

/** `<plugin name> · <panel title>` (the window's title bar / taskbar entry). */
export function pluginWindowTitle(li: LiveInstance, locale: Locale): string {
  const name = pluginDisplayName(li.plugin.manifest, locale);
  const sub = li.title();
  return sub ? `${name} · ${sub}` : name;
}

function resolveWindowControlHandle(override?: PluginWindowControlHandle | null): PluginWindowControlHandle | null {
  if (override) return override;
  let win: WindowRef | null = null;
  try {
    win = isDesktopAvailable ? currentWindow() : null;
  } catch {
    win = null;
  }
  if (!win) return null;
  return {
    minimize: () => win!.minimize(),
    setMode: (mode) => win!.setMode(mode),
    close: () => win!.close(),
    isMaximized: () => win!.state()?.mode === "maximized",
    titleBarRightInset: () => win!.titleBar().right ?? 0,
    setTitle: (title) => {
      try {
        win!.set({ title });
      } catch {
        // window already closed
      }
    },
  };
}

/**
 * Unified 44px host-rendered custom titlebar for standalone plugin windows.
 * Reuses ANNA main `TopBar`'s exact caption icons, 46px button width, hover styling,
 * blank-space dragging, and double-click maximize/restore behavior via `<TitleBar>`.
 */
export function PluginWindowTitleBar(props: {
  li: LiveInstance;
  runtime: PluginRuntime;
  palette: Accessor<NordPalette>;
  locale: Accessor<Locale>;
  /** Optional mock window control handle (headless tests). */
  winControl?: PluginWindowControlHandle | null;
}) {
  const li = props.li;
  const pal = props.palette;
  const loc = props.locale;
  const ctrl = resolveWindowControlHandle(props.winControl);
  const isMaximized = () => Boolean(ctrl?.isMaximized());
  const showCustomWinControls = () =>
    Boolean(ctrl && (props.winControl || (platform.os === "windows" && ctrl.titleBarRightInset() === 0)));
  const activeSlotEntries = () => {
    const rev = li.titleBarSlotRev();
    const imp = li.titleBarSlot();
    const renderer = imp ?? li.instance?.TitleBarSlot ?? null;
    if (!renderer) return [];
    return [{ key: `${li.key}:${rev}:${imp ? "imp" : "decl"}`, renderer }];
  };

  return (
    <TitleBar
      testID={`plugin-window-titlebar-${li.pluginId}`}
      style={{
        height: PLUGIN_WINDOW_TITLEBAR_HEIGHT,
        minHeight: PLUGIN_WINDOW_TITLEBAR_HEIGHT,
        maxHeight: PLUGIN_WINDOW_TITLEBAR_HEIGHT,
        flexShrink: 0,
        flexDirection: "row",
        alignItems: "stretch",
        justifyContent: "space-between",
        backgroundColor: pal().bgBase,
        borderBottomWidth: 1,
        borderBottomColor: pal().lineSubtle,
        paddingLeft: LAYOUT_SPACE.topbarPadX,
      }}
    >
      {/* Left (fixed): Plugin LOGO + Plugin Name */}
      <View
        testID={`plugin-window-titlebar-left-${li.pluginId}`}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          flexShrink: 0,
          paddingRight: 10,
        }}
      >
        <PluginIcon
          icon={li.plugin.manifest.icon}
          size={16}
          color={pal().textPrimary}
          themeMode={pal().mode}
          directory={props.runtime.registry.get(li.pluginId)?.directory}
        />
        <Text
          testID={`plugin-window-titlebar-name-${li.pluginId}`}
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(12.5),
            fontWeight: "700",
            color: pal().textPrimary,
            numberOfLines: 1,
          }}
        >
          {pluginDisplayName(li.plugin.manifest, loc())}
        </Text>
      </View>

      {/* Center (slot + draggable blank spacer): compatible with legacy plugins without a slot */}
      <View
        testID={`plugin-window-titlebar-slot-${li.pluginId}`}
        style={{
          flex: 1,
          minWidth: 0,
          height: "100%",
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 4,
        }}
      >
        <Each of={activeSlotEntries()} key={(s) => s.key}>
          {(slotEntry) => (
            <View
              testID={`plugin-window-titlebar-slot-content-${li.pluginId}`}
              desktop={{ windowDrag: false }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                minWidth: 0,
                flexShrink: 1,
                height: "100%",
              }}
            >
              <ErrorBoundary fallback={() => <View style={{ width: 0, height: 0 }} />}>
                {slotEntry().renderer({ host: li.host, size: li.size, theme: li.host.theme.tokens })}
              </ErrorBoundary>
            </View>
          )}
        </Each>
        {/* Guaranteed blank draggable region for window dragging & double-click maximize/restore */}
        <View
          testID={`plugin-window-titlebar-drag-spacer-${li.pluginId}`}
          style={{ flex: 1, minWidth: 24, height: "100%" }}
        />
      </View>

      {/* Right (fixed): ANNA TopBar identical Minimize / Maximize-Restore / Close controls */}
      <If when={showCustomWinControls()}>
        <View
          testID={`plugin-window-controls-${li.pluginId}`}
          style={{
            flexDirection: "row",
            alignItems: "stretch",
            height: "100%",
            flexShrink: 0,
            marginLeft: 4,
          }}
        >
          <View
            role="button"
            testID={`plugin-window-btn-minimize-${li.pluginId}`}
            accessibilityLabel={t(loc(), "topbar.winMinimize")}
            desktop={{ windowControl: "minimize" }}
            onPress={() => ctrl?.minimize()}
            hoverStyle={{ backgroundColor: pal().bgHover }}
            style={{
              width: 46,
              height: "100%",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <SolarIcon name="minimize" size={14} color={pal().textSecondary} />
          </View>

          <View
            role="button"
            testID={`plugin-window-btn-maximize-${li.pluginId}`}
            accessibilityLabel={
              isMaximized() ? t(loc(), "topbar.winRestore") : t(loc(), "topbar.winMaximize")
            }
            desktop={{ windowControl: "maximize" }}
            onPress={() => ctrl?.setMode(isMaximized() ? "normal" : "maximized")}
            hoverStyle={{ backgroundColor: pal().bgHover }}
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
              color={pal().textSecondary}
            />
          </View>

          <View
            role="button"
            testID={`plugin-window-btn-close-${li.pluginId}`}
            accessibilityLabel={t(loc(), "topbar.winClose")}
            desktop={{ windowControl: "close" }}
            onPress={() => ctrl?.close()}
            hoverStyle={{ backgroundColor: pal().red }}
            style={{
              width: 46,
              height: "100%",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <SolarIcon name="close" size={14} color={pal().textPrimary} />
          </View>
        </View>
      </If>
    </TitleBar>
  );
}

export function PluginWindowSurface(props: {
  li: LiveInstance;
  runtime: PluginRuntime;
  palette: Accessor<NordPalette>;
  locale: Accessor<Locale>;
  /** Optional mock window control handle (headless tests). */
  winControl?: PluginWindowControlHandle | null;
}) {
  const li = props.li;
  const ctrl = resolveWindowControlHandle(props.winControl);
  effect(() => {
    const title = pluginWindowTitle(li, props.locale());
    untracked(() => {
      ctrl?.setTitle?.(title);
    });
  });
  if (isDesktopAvailable && !props.winControl) {
    effect(() => {
      const ws = windowState();
      if (!ws) return;
      const visible = Boolean(ws.visible && !ws.minimized);
      untracked(() => props.runtime.setDetachedWindowVisible(li.key, visible));
    });
  }
  return (
    <View
      testID={`plugin-window-${li.pluginId}`}
      style={{ flex: 1, minHeight: 0, minWidth: 0, flexDirection: "column", backgroundColor: props.palette().bgBase }}
    >
      <PluginWindowTitleBar
        li={li}
        runtime={props.runtime}
        palette={props.palette}
        locale={props.locale}
        winControl={props.winControl}
      />
      <PluginPanelSurface li={li} runtime={props.runtime} locale={props.locale} palette={props.palette} surface="window" />
    </View>
  );
}

export function createPluginWindowBackend(opts: PluginWindowBackendOptions): PluginWindowBackendHandle {
  const open = new Map<string, { ref: WindowRef; off: () => void }>();
  const available = opts.available ?? (() => Boolean(isDesktopAvailable));

  const closeKey = (key: string) => {
    const entry = open.get(key);
    if (!entry) return;
    open.delete(key); // before close(): the close listener must not call back into the runtime
    try {
      entry.off();
    } catch {
      // ignore
    }
    try {
      entry.ref.close();
    } catch {
      // already closed
    }
  };

  const bringToFront = (ref: WindowRef) => {
    try {
      if (ref.state()?.minimized) ref.restore();
    } catch {
      // ignore
    }
    try {
      ref.show();
    } catch {
      // ignore
    }
    try {
      ref.focus();
    } catch {
      // platform may decline
    }
  };

  return {
    available,
    open(li) {
      const existing = open.get(li.key);
      if (existing) {
        bringToFront(existing.ref);
        return;
      }
      const ref = Window.open(
        () => <PluginWindowSurface li={li} runtime={opts.runtime} palette={opts.palette} locale={opts.locale} />,
        {
          id: pluginWindowId(li.pluginId),
          title: untracked(() => pluginWindowTitle(li, opts.locale())),
          titleBar: { ...PLUGIN_WINDOW_TITLEBAR_OPTIONS },
          defaultSize: { ...PLUGIN_WINDOW_DEFAULT_SIZE },
          minSize: { ...PLUGIN_WINDOW_MIN_SIZE },
          defaultPosition: "center",
          restoreBounds: true,
        },
      );
      const off = ref.on("close", () => {
        if (open.get(li.key)?.ref !== ref) return;
        open.delete(li.key);
        opts.runtime.notifyWindowClosed(li.key);
      });
      open.set(li.key, { ref, off });
      bringToFront(ref);
    },
    close: closeKey,
    focus(key) {
      const entry = open.get(key);
      if (entry) bringToFront(entry.ref);
    },
    closeAll() {
      for (const key of [...open.keys()]) {
        closeKey(key);
        opts.runtime.notifyWindowClosed(key);
      }
    },
    openKeys: () => [...open.keys()],
  };
}
