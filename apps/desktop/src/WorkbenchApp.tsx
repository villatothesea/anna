import "./theme/fonts";
import {
  batch,
  cleanup,
  computed,
  createMotion,
  Easing,
  effect,
  keymap,
  PanResponder,
  platform,
  setColorScheme,
  signal,
  Storage,
  Text,
  untracked,
  View,
} from "nsh";
import type { JSX } from "nsh";
import { Application, currentWindow, isAvailable as isDesktopAvailable, Window, windowState } from "nsh/desktop";
import type { CloseReason, TrayModule, WindowRef } from "nsh/desktop";
import proc from "process";
import { isAnnaPluginFileName, parseInstallPluginArg } from "../../../packages/shared/src/plugin-protocol";
import { createAnnaStore, isAnnaDevMode, isAnnaShowcaseMode, type AnnaStore } from "./client/annaClient";
import { setDesktopWindowFocused } from "./client/windowVisibility";
import { addImageToComposer } from "./client/composerBridge";
import { hasAnnaPluginDrop, registerPluginFileDropHandler } from "./client/pluginPackageBridge";
import { createTrayController } from "./client/trayController";
import { BOOT_FADE_DURATION_MS, BootSplash } from "./components/BootSplash";
import { CenterStage } from "./components/CenterStage";
import {
  CloseActiveTasksModal,
  FullQuitConfirmModal,
  resolveMainWindowCloseDecision,
} from "./components/CloseConfirmModals";
import { ContextMenuHost } from "./components/ContextMenu";
import { CommandPaletteModal } from "./components/CommandPaletteModal";
import { SolarIcon } from "./components/Icons";
import { ImageLightbox } from "./components/ImageLightbox";
import { LeftSidebar } from "./components/LeftSidebar";
import { MatteGrainOverlay } from "./components/MatteGrainOverlay";
import { MergeModal, NewAgentModal, NewProjectModal, ProjectSettingsModal } from "./components/Modals";
import { PluginInstallModal } from "./components/PluginInstallModal";
import { RightPane } from "./components/RightPane";
import { SlideSidePane } from "./components/SlideSidePane";
import { TopBar } from "./components/TopBar";
import { t } from "./i18n";
import {
  bindPluginShortcuts,
  createPluginHost,
  createSidechatController,
  deliverScratchpadClearToSketchField,
  deliverScratchpadPushToSketchField,
  findAssociatedPluginForFile,
  routeFileToAssociatedPlugin,
  SKETCHFIELD_PLUGIN_ID,
  type ScratchpadIncomingEvent,
} from "./plugins/host";
import type { PluginWindowBackend } from "./plugins/host/runtime";
import type { AnnaPlugin } from "./plugins/sdk/types";
import { HOVER_TRANSITION, isAppMotionReduced } from "./theme/motion";
import {
  DEFAULT_BOOT_THEME_PREFS,
  isBootThemePrefsHydrated,
  persistBootThemeField,
  preloadBootThemePrefs,
  readCachedBootThemePrefs,
  syncBootThemeField,
  THEME_MODE_STORAGE_KEY,
} from "./theme/bootThemePrefs";
import {
  floatingSurfaceStyle,
  FONT_SANS,
  fontSizeDelta,
  fs,
  getThemePalette,
  hydrateFontSizeDelta,
  LAYOUT_SPACE,
  SHELL_METRICS,
  type NordPalette,
  type ThemeMode,
} from "./theme/nord";

function WorkspaceFadeHost(props: {
  animate: boolean;
  fadeDurationMs: number;
  children: JSX.Element | JSX.Element[];
}) {
  const reduced = isAppMotionReduced();
  const shouldFade = props.animate && !reduced && props.fadeDurationMs > 0;
  const motion = shouldFade
    ? createMotion({
        initial: { opacity: 0 },
        enter: {
          keyframes: { opacity: [0, 1] },
          duration: props.fadeDurationMs,
          easing: Easing.out(Easing.cubic),
        },
      })
    : null;
  if (motion) {
    cleanup(() => motion.stop());
  }
  return (
    <View
      testID="workbench-workspace-layer"
      style={{
        flex: 1,
        flexDirection: "column",
        minHeight: 0,
        ...(motion ? motion.style : {}),
      }}
    >
      {props.children}
    </View>
  );
}

/** Default left sidebar width (4px grid: 280px, resizable within 220..380px). */
export const DEFAULT_LEFT_SIDEBAR_WIDTH = 280;
export const LEFT_SIDEBAR_MIN_WIDTH = 220;
export const LEFT_SIDEBAR_MAX_WIDTH = 380;

/** Default Center:Right ratio = 4:3 (Center 4/7, Right 3/7 of remaining main-row width). */
export const DEFAULT_RIGHT_PANE_RATIO = 3 / 7;
export const RIGHT_PANE_MIN_WIDTH = 320;
export const CENTER_STAGE_MIN_WIDTH = 360;

export function clampLeftSidebarWidth(width: number): number {
  return Math.max(LEFT_SIDEBAR_MIN_WIDTH, Math.min(LEFT_SIDEBAR_MAX_WIDTH, Math.round(width)));
}

export function computeRightPaneMaxWidth(mainRowWidth: number): number {
  return Math.max(
    RIGHT_PANE_MIN_WIDTH,
    Math.floor(mainRowWidth - CENTER_STAGE_MIN_WIDTH),
  );
}

export function computeRightPaneWidth(
  mainRowWidth: number,
  preferredWidth: number | null,
): number {
  const maxWidth = computeRightPaneMaxWidth(mainRowWidth);
  const targetWidth =
    preferredWidth === null
      ? Math.round(mainRowWidth * DEFAULT_RIGHT_PANE_RATIO)
      : Math.round(preferredWidth);
  return Math.max(RIGHT_PANE_MIN_WIDTH, Math.min(targetWidth, maxWidth));
}

export interface WorkbenchShellProps {
  demoMode?: boolean;
  showcaseMode?: boolean;
  /** Optional externally constructed store (primarily for tests). */
  store?: AnnaStore;
  /** Skip auto-calling `store.connectDaemon()` when a test drives the store manually. */
  skipAutoConnect?: boolean;
  /** Optional BootSplash offline fallback threshold override (ms). */
  bootOfflineThresholdMs?: number;
  /** Optional BootSplash cross-fade duration override (ms). */
  bootFadeDurationMs?: number;
  /** Internal bridge so `<Window onClosePress>` routes into the mounted shell handler. */
  registerCloseHandler?: (handler: ((reason: CloseReason) => void) | null) => void;
  /** Internal bridge returning the `<Window id="main">` ref captured during mount (or a test double). */
  getMainWindow?: () => WindowRef | null;
  /** Optional test hook injecting a deterministic Tray module (verifies tray menu actions without OS tray). */
  trayModule?: TrayModule;
  /** Optional test hook overriding `currentWindow().hide()`. */
  onWindowHide?: () => void;
  /** Optional test hook overriding `Application.quit()`. */
  onQuitApp?: () => void;
  /** Optional test hook overriding `store.shutdownAllAndQuit(...)`. */
  onShutdownAll?: (confirmInterruptRunning: boolean) => void | Promise<void>;
  /** Optional test hook injecting built-in plugins into `createPluginHost` (primarily for headless tests). */
  pluginBuiltins?: readonly AnnaPlugin[];
  /** Optional test hook overriding `PluginRuntime.setWindowBackend` (prevents opening OS windows in headless tests). */
  pluginWindowBackend?: PluginWindowBackend;
}

export function WorkbenchShell(props?: WorkbenchShellProps) {
  const store =
    props?.store ??
    createAnnaStore({
      demoMode: Boolean(props?.demoMode),
      ...(props?.showcaseMode !== undefined ? { showcaseMode: props.showcaseMode } : {}),
    });
  const fadeDurationMs = props?.bootFadeDurationMs ?? BOOT_FADE_DURATION_MS;
  const startedWithSplash = !untracked(() => store.bootProgress().ready);
  const splashMounted = signal(startedWithSplash);

  const initialBootTheme =
    props?.demoMode || store.isShowcaseMode ? DEFAULT_BOOT_THEME_PREFS : readCachedBootThemePrefs();
  const themeMode = signal<ThemeMode>(initialBootTheme.themeMode);
  let themeModeTouchedLocally = false;
  const palette = computed(() =>
    getThemePalette(themeMode(), store.surfaceTheme(), store.accentTheme(), store.cornerRadius(), {
      triRolePresetId: store.triRolePreset(),
      sidebarRailStyle: store.sidebarRailStyle(),
      useCustomAccentOverride: store.triRoleAccentOverride(),
    }),
  );

  // Hydrate persisted dark/light appearance mode & global font-size offset
  void hydrateFontSizeDelta();
  if (!props?.demoMode && !store.isShowcaseMode && !isBootThemePrefsHydrated()) {
    void Storage.getItem(THEME_MODE_STORAGE_KEY)
      .then((saved) => {
        if (themeModeTouchedLocally) return;
        if (saved === "dark" || saved === "light") {
          themeMode.set(saved);
          syncBootThemeField(THEME_MODE_STORAGE_KEY, saved);
        }
      })
      .catch(() => {});
  }

  // Capture `WindowRef` during render: `currentWindow()` throws `TypeError` if invoked inside
  // event handlers, tray callbacks, or timers (`nsh/desktop` contract).
  let renderedMainWindow: WindowRef | null = null;
  if (isDesktopAvailable) {
    try {
      renderedMainWindow = currentWindow();
    } catch {
      renderedMainWindow = null;
    }
  }
  const resolveMainWindow = (): WindowRef | null => {
    const injected = props?.getMainWindow?.() ?? null;
    if (injected) return injected;
    if (renderedMainWindow) return renderedMainWindow;
    if (!isDesktopAvailable) return null;
    try {
      return Window.get("main");
    } catch {
      return null;
    }
  };

  const showAndFocusMainWindow = () => {
    const win = resolveMainWindow();
    if (!win) return;
    try {
      win.show();
      win.focus();
    } catch {
      // headless / non-window environment
    }
  };
  const focusMainWindow = showAndFocusMainWindow;

  const closeActiveTasksModalOpen = signal(false);
  const fullQuitConfirmModalOpen = signal(false);
  let lastCloseRequestAt = 0;

  const hideMainWindowToTray = () => {
    closeActiveTasksModalOpen.set(false);
    fullQuitConfirmModalOpen.set(false);
    pluginHost.windows?.closeAll();
    if (props?.onWindowHide) {
      props.onWindowHide();
      return;
    }
    const win = resolveMainWindow();
    if (!win) return;
    try {
      win.hide();
    } catch {
      // headless / non-window environment
    }
  };

  let trayController: ReturnType<typeof createTrayController> | null = null;

  const exitUiOnly = () => {
    closeActiveTasksModalOpen.set(false);
    fullQuitConfirmModalOpen.set(false);
    store.freezeForUiOnlyExit();
    pluginHost.windows?.closeAll();
    trayController?.dispose();
    if (props?.onQuitApp) {
      props.onQuitApp();
      return;
    }
    if (isDesktopAvailable && !store.isDemoMode) {
      try {
        Application.quit();
      } catch {
        // ignore in headless test harness
      }
    }
  };

  const executeFullQuit = () => {
    if (props?.onShutdownAll) {
      closeActiveTasksModalOpen.set(false);
      fullQuitConfirmModalOpen.set(false);
      void props.onShutdownAll(true);
      return;
    }
    void store.shutdownAllAndQuit({
      confirmInterruptRunning: true,
      onBeforeQuit: () => {
        closeActiveTasksModalOpen.set(false);
        fullQuitConfirmModalOpen.set(false);
        pluginHost.windows?.closeAll();
        trayController?.dispose();
      },
      ...(props?.onQuitApp ? { quitApp: props.onQuitApp } : {}),
    });
  };

  const openSettingsFromTray = () => {
    showAndFocusMainWindow();
    store.openSettingsTab(untracked(() => store.settingsTab()));
  };

  const requestFullQuitFromTray = () => {
    if (store.hasAnyRunningTask()) {
      showAndFocusMainWindow();
      closeActiveTasksModalOpen.set(false);
      fullQuitConfirmModalOpen.set(true);
      return;
    }
    executeFullQuit();
  };

  const handleMainWindowCloseRequest = (_reason: CloseReason) => {
    const now = Date.now();
    // 80ms same-frame re-entrancy lock prevents Win32 HTCLOSE WM_NCLBUTTONUP + a11y press double-firing.
    if (now - lastCloseRequestAt < 80) return;
    lastCloseRequestAt = now;

    if (store.isShowcaseMode) {
      exitUiOnly();
      return;
    }

    const action = untracked(() => store.settings().closeWindowAction);
    const activeCount = untracked(() => store.runningTaskLabels().length);
    const decision = resolveMainWindowCloseDecision(action, activeCount);
    if (decision === "hide_to_tray") {
      hideMainWindowToTray();
    } else if (decision === "full_quit_direct") {
      executeFullQuit();
    } else {
      fullQuitConfirmModalOpen.set(false);
      closeActiveTasksModalOpen.set(true);
    }
  };

  props?.registerCloseHandler?.(handleMainWindowCloseRequest);

  // Right-panel plugin host (registry + runtime); demo/showcase/tests use in-memory services.
  const pluginHost = createPluginHost({
    demoMode: Boolean(store.isDemoMode || store.isShowcaseMode),
    palette,
    fontSizeDelta,
    locale: store.locale,
    locate: {
      reveal: (path) => store.openLocalFilePath(path, "reveal"),
      openInRightPane: (path, options) =>
        store.openLocalFilePreview(path, options?.title ? { title: options.title } : undefined),
    },
    agents: store.pluginAgents,
    skills: store.pluginSkills,
    packages: store.pluginPackages,
    onInstallRequested: () => focusMainWindow(),
    ...(props?.pluginBuiltins ? { builtins: props.pluginBuiltins } : {}),
    ...(props?.pluginWindowBackend ? { windows: false } : {}),
  });
  if (props?.pluginWindowBackend) {
    pluginHost.runtime.setWindowBackend(props.pluginWindowBackend);
  }
  const sidechat = createSidechatController({
    store,
    runtime: pluginHost.runtime,
    locale: store.locale,
  });
  const globalPluginDragOver = signal(false);
  const unregPluginDrop = registerPluginFileDropHandler((payload) => pluginHost.manager.handleDroppedFiles(payload));
  const unregPluginFileOpener = store.registerPluginFileOpener({
    canHandle: (filePath) => Boolean(findAssociatedPluginForFile(pluginHost.manager, filePath)),
    open: async (filePath) => {
      const outcome = await routeFileToAssociatedPlugin(
        {
          runtime: pluginHost.runtime,
          manager: pluginHost.manager,
          getWorkspaceId: () => untracked(() => store.activeProjectId()) || "anna",
          openInSidebar: (pluginId) => store.openPluginView(pluginId),
        },
        filePath,
      );
      return outcome.handled;
    },
  });

  // Route Daemon `scratchpad.pushed` / `anna_push_scratchpad` events to the standalone `anna.sketchfield` plugin.
  type SketchFieldNoticeState =
    | { kind: "not_installed"; title?: string }
    | { kind: "disabled"; pendingEvent: Extract<ScratchpadIncomingEvent, { kind: "pushed" }> };
  const sketchfieldNotice = signal<SketchFieldNoticeState | null>(null);
  let sketchfieldNoticeTimer: ReturnType<typeof setTimeout> | null = null;
  const clearSketchFieldNoticeTimer = () => {
    if (sketchfieldNoticeTimer !== null) {
      clearTimeout(sketchfieldNoticeTimer);
      sketchfieldNoticeTimer = null;
    }
  };
  const dismissSketchFieldNotice = () => {
    clearSketchFieldNoticeTimer();
    sketchfieldNotice.set(null);
  };
  const showSketchFieldNotice = (next: SketchFieldNoticeState) => {
    clearSketchFieldNoticeTimer();
    sketchfieldNotice.set(next);
    sketchfieldNoticeTimer = setTimeout(() => {
      sketchfieldNoticeTimer = null;
      sketchfieldNotice.set(null);
    }, 12_000);
  };
  const routeScratchpadPush = async (
    event: Extract<ScratchpadIncomingEvent, { kind: "pushed" }>,
  ) => {
    const outcome = await deliverScratchpadPushToSketchField(
      {
        registry: pluginHost.registry,
        runtime: pluginHost.runtime,
        manager: pluginHost.manager,
        getWorkspaceId: () => untracked(() => store.activeProjectId()) || "anna",
        openInSidebar: (pluginId) => store.openPluginView(pluginId),
        ...(store.isDemoMode
          ? {}
          : {
              refreshInstalled: async () => {
                if (untracked(() => store.connectionState()) === "connected") {
                  await pluginHost.manager.rescan();
                }
              },
            }),
      },
      event,
    );
    if (outcome.status === "delivered") {
      dismissSketchFieldNotice();
    } else if (outcome.status === "not_installed") {
      showSketchFieldNotice({ kind: "not_installed", title: event.payload.scene.title });
    } else if (outcome.status === "disabled") {
      showSketchFieldNotice({ kind: "disabled", pendingEvent: event });
    }
  };
  const unsubScratchpadEvents = store.subscribeScratchpadEvents((ev) => {
    if (ev.kind === "pushed") {
      void routeScratchpadPush(ev);
    } else if (ev.kind === "cleared") {
      deliverScratchpadClearToSketchField(pluginHost.runtime, ev.clearedAt);
    }
  });

  // Queue cold-start `--install-plugin "%1"` path (passed by ANNA.exe) until daemon connects
  let pendingColdStartInstallPath: string | null = null;
  if (!store.isDemoMode && !store.isShowcaseMode) {
    const envPath = (proc.env.ANNA_INSTALL_PLUGIN_PATH ?? "").trim();
    if (envPath && isAnnaPluginFileName(envPath)) {
      pendingColdStartInstallPath = envPath;
    }
  }

  // Listen for OS single-instance, reopen & openFiles events (tray restore / `--install-plugin "%1"`)
  const appListeners: Array<() => void> = [];
  if (isDesktopAvailable && !store.isDemoMode && !store.isShowcaseMode) {
    try {
      Application.setQuitMode("explicit");
      appListeners.push(
        Application.on("reopen", () => {
          showAndFocusMainWindow();
        }),
      );
      appListeners.push(
        Application.on("secondInstance", (launch) => {
          const pkgPath = parseInstallPluginArg(launch.args, launch.cwd);
          showAndFocusMainWindow();
          if (pkgPath) {
            if (store.connectionState() === "connected") {
              void pluginHost.manager.requestInstallInspection({ filePath: pkgPath });
            } else {
              pendingColdStartInstallPath = pkgPath;
            }
          }
        }),
      );
      appListeners.push(
        Application.on("openFiles", (ev) => {
          const pkgPath = ev.paths.find((p) => isAnnaPluginFileName(p));
          if (!pkgPath) return;
          showAndFocusMainWindow();
          if (store.connectionState() === "connected") {
            void pluginHost.manager.requestInstallInspection({ filePath: pkgPath });
          } else {
            pendingColdStartInstallPath = pkgPath;
          }
        }),
      );
    } catch {
      // platform or test harness without Application event support
    }

    if (!props?.skipAutoConnect) {
      trayController = createTrayController({
        isRunning: store.hasAnyRunningTask,
        runningTaskLabels: store.runningTaskLabels,
        locale: store.locale,
        isDevMode: store.isDevMode,
        onShowMainWindow: showAndFocusMainWindow,
        onOpenSettings: openSettingsFromTray,
        onFullQuit: requestFullQuitFromTray,
      });
    }
  }
  if (!trayController && props?.trayModule) {
    trayController = createTrayController({
      isRunning: store.hasAnyRunningTask,
      runningTaskLabels: store.runningTaskLabels,
      locale: store.locale,
      isDevMode: store.isDevMode,
      onShowMainWindow: showAndFocusMainWindow,
      onOpenSettings: openSettingsFromTray,
      onFullQuit: requestFullQuitFromTray,
      tray: props.trayModule,
      enabled: true,
    });
  }

  // Sync installed `.annaplugin` packages + ensure HKCU association + flush cold-start install path on connect
  let associationEnsured = false;
  effect(() => {
    const connected = store.connectionState() === "connected";
    if (!connected || store.isDemoMode || store.isShowcaseMode) return;
    untracked(() => {
      void pluginHost.manager
        .rescan()
        .then(() => pluginHost.manager.checkUpdates(undefined, { staleTimeMs: 30_000 }))
        .catch(() => {});
      if (!associationEnsured) {
        associationEnsured = true;
        void pluginHost.manager.ensureFileAssociation().catch(() => {});
      }
      if (pendingColdStartInstallPath) {
        const filePath = pendingColdStartInstallPath;
        pendingColdStartInstallPath = null;
        focusMainWindow();
        void pluginHost.manager.requestInstallInspection({ filePath }).catch(() => {});
      }
    });
  });
  // Detached plugin windows close (and dock back) with the main window.
  if (renderedMainWindow) {
    try {
      renderedMainWindow.on("close", () => pluginHost.windows?.closeAll());
    } catch {
      // not rendered inside a desktop window (component tests)
    }
  }
  // Theme / font-size changes -> plugin `theme.onChange` listeners + `host.theme.changed` bus topic.
  effect(() => {
    pluginHost.runtime.theme();
    untracked(() => pluginHost.runtime.emitThemeChanged());
  });
  // Settings → 服务商 enable/disable & model catalog changes -> plugin `host.providers.changed` bus topic.
  effect(() => {
    store.pluginAgents.getProviderCatalog?.();
    untracked(() => pluginHost.runtime.emitProvidersChanged());
  });
  // Skills catalog updates (`skills.catalogUpdated` / mutations) -> plugin `host.skills.changed` bus topic.
  effect(() => {
    store.skillsCatalog();
    untracked(() => pluginHost.runtime.emitSkillsCatalogChanged());
  });
  // App-wide quick-launch shortcuts for enabled plugins (opens or focuses standalone window from any view).
  bindPluginShortcuts({
    manager: pluginHost.manager,
    workspaceId: () => store.activeProjectId() || "anna",
    openInSidebar: (pluginId) => store.openPluginView(pluginId),
  });

  const mergeModalOpen = signal(false);
  const newProjectModalOpen = signal(false);
  const newAgentModalProjectId = signal<string | null>(null);
  const commandPaletteOpen = signal(false);

  // Wave 3 O-P1-3 / C-165 P0-1: Global Ctrl+K / Cmd+K Command Palette (lazy-mounted only when open; NEVER steal global Escape!)
  effect(() => {
    try {
      const togglePalette = () => commandPaletteOpen.set(!untracked(commandPaletteOpen));
      return keymap.bind(
        {
          "ctrl+k": togglePalette,
          "cmd+k": togglePalette,
        },
        { when: "always", scope: "app" },
      );
    } catch {
      return undefined;
    }
  });

  // Wave 2 O-P1-1 / R2-P1-01: Report initial presence on connect, and debounce subsequent scope
  // transitions (1500ms trailing) so rapid hot-switches & drags fire ZERO RPCs (preserves GATE-1B..3C).
  let lastReportedPresenceScope: string | null = null;
  effect(() => {
    const conn = store.connectionState();
    const pid = store.activeProjectId();
    const aid = store.activeAgent()?.id ?? null;
    if (conn !== "connected") {
      lastReportedPresenceScope = null;
      return;
    }
    const scope = aid ? `sub_agent:${aid}` : pid && pid !== "anna" ? `project:${pid}` : "anna:global";
    if (scope === lastReportedPresenceScope) return;
    if (lastReportedPresenceScope === null) {
      lastReportedPresenceScope = scope;
      void store.reportClientPresence({ appVisible: true, focusedScope: scope });
      return;
    }
    const timer = setTimeout(() => {
      if (untracked(store.connectionState) !== "connected") return;
      if (untracked(leftSidebarDragging)) return;
      lastReportedPresenceScope = scope;
      void store.reportClientPresence({ appVisible: true, focusedScope: scope });
    }, 1500);
    return () => {
      clearTimeout(timer);
    };
  });

  // Resizable LeftSidebar width (280px default, 220..380px drag, double-click resets to 280px)
  const leftSidebarWidth = signal<number>(DEFAULT_LEFT_SIDEBAR_WIDTH);
  const leftSidebarDragging = signal<boolean>(false);
  let leftDragStartW = DEFAULT_LEFT_SIDEBAR_WIDTH;
  let leftLastEmittedW = DEFAULT_LEFT_SIDEBAR_WIDTH;
  let leftPendingW: number | null = null;
  let leftLastTapAt = 0;
  let leftDragRaf: number | undefined;
  let leftDragTimer: ReturnType<typeof setTimeout> | undefined;

  const cancelLeftDragFrame = () => {
    if (leftDragRaf !== undefined && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(leftDragRaf);
      leftDragRaf = undefined;
    }
    if (leftDragTimer !== undefined) {
      clearTimeout(leftDragTimer);
      leftDragTimer = undefined;
    }
  };
  const nowPerfMs = () =>
    typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();
  const flushPendingLeftWidth = () => {
    cancelLeftDragFrame();
    if (leftPendingW === null) return;
    const next = leftPendingW;
    leftPendingW = null;
    if (next === leftLastEmittedW) return;
    leftLastEmittedW = next;
    batch(() => {
      if (!untracked(leftSidebarDragging)) leftSidebarDragging.set(true);
      leftSidebarWidth.set(next);
    });
  };
  const finishLeftDrag = () => {
    leftLastTapAt = 0;
    batch(() => {
      flushPendingLeftWidth();
      if (untracked(leftSidebarDragging)) leftSidebarDragging.set(false);
    });
  };
  const handleLeftResizePress = () => {
    const now = nowPerfMs();
    if (leftLastTapAt > 0 && now - leftLastTapAt <= 360) {
      leftLastTapAt = 0;
      leftSidebarWidth.set(DEFAULT_LEFT_SIDEBAR_WIDTH);
    } else {
      leftLastTapAt = now;
    }
  };
  const leftResizePan = PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) > 2,
    onPanResponderGrant: () => {
      leftDragStartW = untracked(leftSidebarWidth);
      leftLastEmittedW = leftDragStartW;
      leftPendingW = null;
      leftLastTapAt = 0;
    },
    onPanResponderMove: (_e, g) => {
      const maxForRoot =
        latestRootWidth > 0
          ? Math.max(LEFT_SIDEBAR_MIN_WIDTH, latestRootWidth - CENTER_STAGE_MIN_WIDTH - RIGHT_PANE_MIN_WIDTH)
          : LEFT_SIDEBAR_MAX_WIDTH;
      const next = Math.max(
        LEFT_SIDEBAR_MIN_WIDTH,
        Math.min(Math.min(LEFT_SIDEBAR_MAX_WIDTH, maxForRoot), Math.round(leftDragStartW + g.dx)),
      );
      if (next === leftLastEmittedW && leftPendingW === null) return;
      leftPendingW = next;
      if (leftDragRaf === undefined && leftDragTimer === undefined) {
        if (typeof requestAnimationFrame === "function") {
          leftDragRaf = requestAnimationFrame(flushPendingLeftWidth);
        } else {
          leftDragTimer = setTimeout(flushPendingLeftWidth, 16);
        }
      }
    },
    onPanResponderRelease: finishLeftDrag,
    onPanResponderTerminate: finishLeftDrag,
  }).panHandlers;

  // Pixel-locked RightPane width during left-sidebar drag; rescales to 4:3 on initial mount, OS window resize,
  // or double-click reset on the right resize handle.
  let latestRootWidth = 0;
  let lastSyncedRootWidth = 0;
  let latestMainRowWidth = 1440 - DEFAULT_LEFT_SIDEBAR_WIDTH;
  let userDraggedRightPane = false;
  const rightPaneWidth = signal<number>(computeRightPaneWidth(latestMainRowWidth, null));
  const rightPaneMaxWidth = () => computeRightPaneMaxWidth(latestMainRowWidth);
  const resetRightPaneToDefaultRatio = () => {
    userDraggedRightPane = false;
    const targetW = computeRightPaneWidth(latestMainRowWidth, null);
    if (targetW !== untracked(rightPaneWidth)) {
      rightPaneWidth.set(targetW);
    }
  };

  // Sync native nsh appearance with Nord Dark / Nord Light toggle
  effect(() => {
    setColorScheme(themeMode());
  });

  // Auto-connect to local annad WebSocket daemon (reads ~/.anna/daemon.json)
  if (!props?.skipAutoConnect) {
    store.connectDaemon();
  }

  // Track desktop window visibility & focus for silent stale quota refresh and visible-only polling
  if (isDesktopAvailable) {
    let prevFocused: boolean | null = null;
    let prevVisible: boolean | null = null;
    effect(() => {
      const ws = windowState();
      if (!ws) return;
      const visible = Boolean(ws.visible && !ws.minimized);
      const focused = Boolean(ws.focused);
      untracked(() => {
        store.setWindowVisibility(visible);
        setDesktopWindowFocused(focused);
        pluginHost.runtime.setHostWindowVisible(visible);
        if ((prevFocused === false && focused) || (prevVisible === false && visible)) {
          void store.refreshLocalUsageIfStale();
        }
        prevFocused = focused;
        prevVisible = visible;
      });
    });
  }

  cleanup(() => {
    props?.registerCloseHandler?.(null);
    trayController?.dispose();
    trayController = null;
    cancelLeftDragFrame();
    clearSketchFieldNoticeTimer();
    unsubScratchpadEvents();
    unregPluginDrop();
    unregPluginFileOpener();
    for (const off of appListeners) off();
    pluginHost.dispose();
    pluginHost.windows?.closeAll();
    void pluginHost.runtime.closeAll();
    store.disposeConnection();
  });

  const setThemeModePersisted = (next: ThemeMode) => {
    themeModeTouchedLocally = true;
    themeMode.set(next);
    persistBootThemeField(THEME_MODE_STORAGE_KEY, next);
    store.syncThemeMode(next);
  };

  const toggleTheme = () => {
    setThemeModePersisted(themeMode() === "dark" ? "light" : "dark");
  };

  return (
    <View
      testID="workbench-root"
      onLayout={(e) => {
        const w = Math.round(e.bounds.size.width);
        if (w > 0) latestRootWidth = w;
      }}
      onFileDragEnter={(e) => {
        if (hasAnnaPluginDrop(e)) globalPluginDragOver.set(true);
      }}
      onFileDragLeave={() => globalPluginDragOver.set(false)}
      onFileDrop={(e) => {
        globalPluginDragOver.set(false);
        void pluginHost.manager.handleDroppedFiles(e);
      }}
      style={{
        flex: 1,
        flexDirection: "column",
        backgroundColor: palette().bgBase,
        position: "relative",
      }}
    >
      <If when={store.bootProgress().ready}>
        <WorkspaceFadeHost animate={startedWithSplash} fadeDurationMs={fadeDurationMs}>
          {/* Full-Height 3-Pane Native Workbench:
              - LeftSidebar: 280px default (220..380px), seamless bgBase canvas + hover-fading pill resize handle (double-click resets to 280px)
              - Right column: borderless TopBar over CenterStage + Light-Floating RightPane at 4:3 ratio (double-click right handle resets to 4:3) */}
          <View style={{ flex: 1, minHeight: 0, flexDirection: "row", position: "relative" }}>
            {/* Pane 1: Full-Height Left Sidebar (Top-Pinned 60px ANNA Master Card + Projects + Floating Quota Card) */}
            <View
              testID="left-sidebar-slot"
              style={{
                width: leftSidebarWidth(),
                height: "100%",
                flexShrink: 0,
                position: "relative",
                zIndex: 2,
              }}
            >
              <LeftSidebar
                store={store}
                palette={palette}
                themeMode={themeMode}
                onToggleTheme={toggleTheme}
                onOpenNewProject={() => newProjectModalOpen.set(true)}
                onOpenNewAgent={(projectId) => newAgentModalProjectId.set(projectId)}
              />

              {/* Native Matte Grain Overlay scoped to Left Sidebar only (`pointerEvents: "none"`) */}
              <MatteGrainOverlay
                config={store.matteGrain}
                themeMode={themeMode}
                targetScope="sidebar"
                testID="matte-grain-overlay-sidebar"
                zIndex={1}
              />

              {/* Invisible 8px hit target along Left/Center seam: zero visible highlight line or glow on
                  hover/drag so the inverted corner cutout stays uninterrupted. Double-click resets to 280px. */}
              <View
                role="adjustable"
                testID="left-sidebar-resize-handle"
                {...leftResizePan}
                onPress={handleLeftResizePress}
                style={{
                  position: "absolute",
                  top: platform.os === "macos" ? SHELL_METRICS.macTrafficLightSafeHeight : 0,
                  bottom: 0,
                  right: 0,
                  width: 8,
                  backgroundColor: "transparent",
                  cursor: "ew-resize",
                }}
              />
            </View>

            {/* Pane 2 + 3 Column: Overlay-transparent TopBar + Main Row (RightPane below TopBar) */}
            <View
              style={{
                flex: 1,
                minWidth: 380,
                minHeight: 0,
                flexDirection: "column",
                position: "relative",
                backgroundColor: palette().bgBase,
              }}
            >
                  <View
                    testID="workbench-main-row"
                    onLayout={(e) => {
                      const w = Math.round(e.bounds.size.width);
                      if (w <= 0) return;
                      latestMainRowWidth = w;
                      // On initial mount or OS window resize (before manual right drag), keep 4:3 Center:Right ratio.
                      // During left-sidebar drag, `latestRootWidth` is unchanged so RightPane stays pixel-locked.
                      if (!userDraggedRightPane && latestRootWidth > 0 && latestRootWidth !== lastSyncedRootWidth) {
                        lastSyncedRootWidth = latestRootWidth;
                        const scaledW = computeRightPaneWidth(w, null);
                        if (scaledW !== untracked(rightPaneWidth)) {
                          rightPaneWidth.set(scaledW);
                        }
                        return;
                      }
                      const curRightW = untracked(rightPaneWidth);
                      const maxW = computeRightPaneMaxWidth(w);
                      const clampedW = Math.max(RIGHT_PANE_MIN_WIDTH, Math.min(curRightW, maxW));
                      if (clampedW !== curRightW) {
                        rightPaneWidth.set(clampedW);
                      }
                    }}
                    style={{
                      flex: 1,
                      flexDirection: "row",
                      minWidth: 0,
                      minHeight: 0,
                      overflow: "hidden",
                    }}
                  >
                    {/* Pane 2: Chat keeps its 12px fade inset independent of macOS window controls;
                        non-chat tabs (Memory / Terminal / Automations / Hooks) sit cleanly below 44px TopBar */}
                    <View
                      testID="center-stage-slot"
                      style={{
                        flex: 1,
                        minWidth: 360,
                        minHeight: 0,
                        paddingTop:
                          store.centerTab() === "chat"
                            ? LAYOUT_SPACE.sidebarInset
                            : SHELL_METRICS.topbarHeight,
                        overflow: "hidden",
                      }}
                    >
                      <CenterStage
                        store={store}
                        palette={palette}
                        themeMode={themeMode}
                        sidechat={sidechat}
                      />
                    </View>

                    {/* Pane 3: Light-Floating Push/Pull Right Multi-Purpose Panel (sits below 44px TopBar toolbar) */}
                    <View
                      style={{
                        paddingTop: SHELL_METRICS.topbarHeight,
                        flexDirection: "row",
                        minHeight: 0,
                        flexShrink: 0,
                      }}
                    >
                      <SlideSidePane
                        open={store.rightPaneOpen}
                        width={rightPaneWidth}
                        minWidth={RIGHT_PANE_MIN_WIDTH}
                        maxWidth={rightPaneMaxWidth}
                        onResize={(w) => {
                          userDraggedRightPane = true;
                          rightPaneWidth.set(w);
                        }}
                        onReset={resetRightPaneToDefaultRatio}
                        palette={palette}
                        testID="right-pane-slot"
                        innerTestID="right-pane-inner"
                        handleTestID="right-pane-resize-handle"
                      >
                        <RightPane
                          store={store}
                          palette={palette}
                          themeMode={themeMode}
                          onSetTheme={setThemeModePersisted}
                          onRequestMerge={() => mergeModalOpen.set(true)}
                          pluginHost={pluginHost}
                        />
                      </SlideSidePane>
                    </View>
                  </View>

                  <View
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      right: 0,
                    }}
                  >
                    <TopBar
                      store={store}
                      palette={palette}
                      themeMode={themeMode}
                      onToggleTheme={toggleTheme}
                      onToggleSettings={() => store.toggleSettingsPane()}
                      onRequestClose={(reason) => handleMainWindowCloseRequest(reason)}
                      pluginManager={pluginHost.manager}
                    />
                  </View>
            </View>
            {/* Native Matte Grain Overlay scoped to Full Workbench (`pointerEvents: "none"`, below modals) */}
            <MatteGrainOverlay
              config={store.matteGrain}
              themeMode={themeMode}
              targetScope="workbench"
              testID="matte-grain-overlay-workbench"
              zIndex={55}
            />
          </View>

          {/* Strictly Centered Native Modals */}
          <MergeModal
            open={mergeModalOpen}
            store={store}
            palette={palette}
            onClose={() => mergeModalOpen.set(false)}
          />
          <NewProjectModal
            open={newProjectModalOpen}
            store={store}
            palette={palette}
            onClose={() => newProjectModalOpen.set(false)}
          />
          <NewAgentModal
            projectId={newAgentModalProjectId}
            store={store}
            palette={palette}
            themeMode={themeMode}
            onClose={() => newAgentModalProjectId.set(null)}
          />
          <ProjectSettingsModal
            projectId={store.projectSettingsModalId}
            store={store}
            palette={palette}
            themeMode={themeMode}
            onClose={() => store.closeProjectSettings()}
          />

          {/* Top-Level Borderless Fullscreen Image Lightbox */}
          <ImageLightbox
            image={store.lightboxImage}
            gallery={store.lightboxGallery}
            index={store.lightboxIndex}
            palette={palette}
            locale={store.locale}
            onNavigate={(delta) => store.navigateImageLightbox(delta)}
            onClose={() => store.closeImageLightbox()}
            onResolveFallback={(path) => store.resolveLightboxFallback(path)}
            onSendToChat={(item) => {
              addImageToComposer({
                ...(item.path ? { path: item.path } : {}),
                ...(typeof item.src === "string" ? { src: item.src } : {}),
                name: item.name,
              });
              store.closeImageLightbox();
            }}
          />

          {/* Global `.annaplugin` Drag-and-Drop Overlay */}
          <If when={globalPluginDragOver()}>
            <View
              testID="plugin-global-drop-overlay"
              style={{
                pointerEvents: "none",
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                zIndex: 85,
                backgroundColor: "rgba(36, 41, 51, 0.72)",
                alignItems: "center",
                justifyContent: "center",
                padding: 24,
              }}
            >
              <View
                style={{
                  paddingHorizontal: 28,
                  paddingVertical: 20,
                  borderRadius: palette().radius.md,
                  borderWidth: 2,
                  borderColor: palette().accentBar,
                  backgroundColor: palette().bgElevated,
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <SolarIcon name="widget" size={26} color={palette().accentText} />
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(14), fontWeight: "700", color: palette().textPrimary }}>
                  {t(store.locale(), "pluginInstall.globalDropTitle")}
                </Text>
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: palette().textSecondary }}>
                  {t(store.locale(), "pluginInstall.globalDropHint")}
                </Text>
              </View>
            </View>
          </If>

          {/* `.annaplugin` Install / Upgrade Confirmation Modal */}
          <PluginInstallModal
            manager={pluginHost.manager}
            locale={store.locale}
            palette={palette}
          />

          {/* Main Window Direct-Close Active Tasks 3-Choice Modal & Tray Full-Quit Confirmation Modal */}
          <CloseActiveTasksModal
            open={closeActiveTasksModalOpen}
            taskLabels={store.runningTaskLabels}
            shuttingDown={store.shuttingDownAll}
            locale={store.locale}
            palette={palette}
            onExitUiOnly={exitUiOnly}
            onMinimizeToTray={hideMainWindowToTray}
            onFullQuit={executeFullQuit}
            onCancel={() => closeActiveTasksModalOpen.set(false)}
          />
          <FullQuitConfirmModal
            open={fullQuitConfirmModalOpen}
            taskLabels={store.runningTaskLabels}
            shuttingDown={store.shuttingDownAll}
            locale={store.locale}
            palette={palette}
            onConfirm={executeFullQuit}
            onCancel={() => fullQuitConfirmModalOpen.set(false)}
          />

          {/* Lightweight Floating Notice when anna_push_scratchpad arrives without an active SketchField plugin */}
          <If when={sketchfieldNotice()}>
            {(notice) => (
              <View
                testID="sketchfield-missing-notice"
                style={{
                  position: "absolute",
                  right: 20,
                  bottom: 20,
                  zIndex: 80,
                  maxWidth: 420,
                  ...floatingSurfaceStyle(palette()),
                  borderRadius: palette().radius.md,
                  paddingHorizontal: 14,
                  paddingVertical: 12,
                  flexDirection: "row",
                  alignItems: "flex-start",
                  gap: 10,
                }}
              >
                <View style={{ paddingTop: 2, flexShrink: 0 }}>
                  <SolarIcon name="widget" size={16} color={palette().accentText} />
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(12.5),
                      fontWeight: "700",
                      color: palette().textPrimary,
                    }}
                  >
                    {notice().kind === "disabled"
                      ? t(store.locale(), "sketchfield.disabledTitle")
                      : t(store.locale(), "sketchfield.missingTitle")}
                  </Text>
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11.5),
                      color: palette().textSecondary,
                    }}
                  >
                    {notice().kind === "disabled"
                      ? t(store.locale(), "sketchfield.disabledHint")
                      : t(store.locale(), "sketchfield.missingHint")}
                  </Text>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: 2 }}>
                    <If when={notice().kind === "disabled"}>
                      <View
                        role="button"
                        testID="sketchfield-notice-enable"
                        onPress={() => {
                          const cur = notice();
                          if (cur.kind !== "disabled") return;
                          const pending = cur.pendingEvent;
                          dismissSketchFieldNotice();
                          void pluginHost.manager
                            .setEnabled(SKETCHFIELD_PLUGIN_ID, true)
                            .then(() => routeScratchpadPush(pending))
                            .catch(() => {});
                        }}
                        hoverStyle={{ opacity: 0.9 }}
                        style={{
                          ...HOVER_TRANSITION,
                          paddingHorizontal: 10,
                          paddingVertical: 5,
                          borderRadius: palette().radius.sm,
                          backgroundColor: palette().accent,
                          cursor: "pointer",
                        }}
                      >
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(11.5),
                            fontWeight: "600",
                            color: palette().accentFg,
                          }}
                        >
                          {t(store.locale(), "sketchfield.enableAndOpen")}
                        </Text>
                      </View>
                    </If>
                    <View
                      role="button"
                      testID="sketchfield-notice-open-settings"
                      onPress={() => {
                        dismissSketchFieldNotice();
                        store.openSettingsTab("plugins");
                      }}
                      hoverStyle={{ backgroundColor: palette().bgHover }}
                      style={{
                        ...HOVER_TRANSITION,
                        paddingHorizontal: 10,
                        paddingVertical: 5,
                        borderRadius: palette().radius.sm,
                        backgroundColor:
                          notice().kind === "not_installed" ? palette().accent : palette().bgSurface,
                        borderWidth: notice().kind === "not_installed" ? 0 : 1,
                        borderColor: palette().lineDefault,
                        cursor: "pointer",
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(11.5),
                          fontWeight: "600",
                          color:
                            notice().kind === "not_installed"
                              ? palette().accentFg
                              : palette().textPrimary,
                        }}
                      >
                        {t(store.locale(), "sketchfield.openPluginSettings")}
                      </Text>
                    </View>
                  </View>
                </View>
                <View
                  role="button"
                  testID="sketchfield-notice-dismiss"
                  accessibilityLabel={t(store.locale(), "common.close")}
                  onPress={dismissSketchFieldNotice}
                  hoverStyle={{ backgroundColor: palette().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    width: 22,
                    height: 22,
                    borderRadius: palette().radius.sm,
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                    cursor: "pointer",
                  }}
                >
                  <SolarIcon name="close" size={12} color={palette().textMuted} />
                </View>
              </View>
            )}
          </If>

          {/* Top-Level Self-Drawn Nord ContextMenu Host */}
          <ContextMenuHost palette={palette} />

          {/* Wave 3 O-P1-3: Global Ctrl+K Command Palette (lazy mounted only when open) */}
          <If when={commandPaletteOpen()}>
            <CommandPaletteModal
              store={store}
              palette={palette}
              onClose={() => commandPaletteOpen.set(false)}
              onTriggerAction={(actionId) => {
                if (actionId === "new_project") newProjectModalOpen.set(true);
              }}
            />
          </If>
        </WorkspaceFadeHost>
      </If>

      {/* Fullscreen Vector ΛNИΛ BootSplash with Real Backend Progress, DEV Badge & Smooth Fade-Out */}
      <If when={splashMounted()}>
        <BootSplash
          progress={store.bootProgress}
          palette={palette}
          locale={store.locale}
          devMode={store.isDevMode}
          onRetry={() => store.retryBootConnection()}
          onEnterNow={() => store.dismissBootSplash()}
          onExited={() => splashMounted.set(false)}
          onRequestClose={(reason) => handleMainWindowCloseRequest(reason)}
          offlineThresholdMs={props?.bootOfflineThresholdMs}
          fadeDurationMs={fadeDurationMs}
        />
      </If>
    </View>
  );
}

export function WorkbenchApp(props?: { demoMode?: boolean; showcaseMode?: boolean }) {
  const isShowcase = Boolean(props?.showcaseMode ?? (!props?.demoMode && isAnnaShowcaseMode()));
  let activeCloseHandler: ((reason: CloseReason) => void) | null = null;
  let mainWindowRef: WindowRef | null = null;
  if (isDesktopAvailable && !props?.demoMode) {
    try {
      Application.setQuitMode("explicit");
    } catch {
      // ignore in headless harness
    }
  }
  const skipPreload = Boolean(props?.demoMode) || isShowcase || isBootThemePrefsHydrated();
  const themeReady = signal<boolean>(skipPreload);
  if (!skipPreload) {
    void preloadBootThemePrefs().finally(() => {
      themeReady.set(true);
    });
  }
  const windowTitle = isShowcase ? "ANNA Showcase" : isAnnaDevMode() ? "[DEV] ANNA" : "ANNA";
  return (
    <Window
      id="main"
      ref={(w) => {
        mainWindowRef = w;
      }}
      open={themeReady()}
      title={windowTitle}
      titleBar={{ style: "hidden", height: 44 }}
      defaultSize={{ width: 1440, height: 900 }}
      minSize={{ width: 960, height: 600 }}
      closeOnPress={false}
      onClosePress={(e) => activeCloseHandler?.(e.reason)}
      restoreBounds
    >
      <If when={themeReady()}>
        <WorkbenchShell
          demoMode={props?.demoMode}
          showcaseMode={isShowcase}
          getMainWindow={() => mainWindowRef}
          registerCloseHandler={(h) => {
            activeCloseHandler = h;
          }}
        />
      </If>
    </Window>
  );
}
