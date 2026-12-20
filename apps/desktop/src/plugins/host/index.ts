import type { Accessor } from "nsh";
import { BUILTIN_PLUGINS } from "../builtin";
import type { PluginPackageBackend } from "../../client/pluginPackageBridge";
import type { NordPalette } from "../../theme/nord";
import type { AnnaPlugin, AnnaPluginLocale } from "../sdk/types";
import { createNshExternalPluginLoader } from "./externalLoader";
import { PluginManager } from "./manager";
import { PluginPreferences } from "./preferences";
import { PluginRegistry } from "./registry";
import { PluginRuntime, type PluginRuntimeOptions } from "./runtime";
import { createMemoryHostServices, createNshHostServices, type PluginHostServices } from "./services";
import type { PluginAgentBackend } from "./agents";
import type { PluginSkillsBackend } from "./skills";
import { createPluginWindowBackend, type PluginWindowBackendHandle } from "./PluginWindowHost";

export { PluginEventBus, topicMatches } from "./eventBus";
export { createAgentSession, createAgentsApi, type PluginAgentBackend, type PluginAgentBackendEvent } from "./agents";
export { createSkillsApi, type PluginSkillsBackend } from "./skills";
export { buildPluginChunkId, createNshExternalPluginLoader } from "./externalLoader";
export {
  createPluginWindowBackend,
  PLUGIN_WINDOW_TITLEBAR_HEIGHT,
  PLUGIN_WINDOW_TITLEBAR_OPTIONS,
  PluginWindowSurface,
  PluginWindowTitleBar,
  pluginWindowTitle,
  type PluginWindowBackendHandle,
  type PluginWindowControlHandle,
} from "./PluginWindowHost";
export { PluginRegistry, PLUGIN_MANIFEST_FILE, type RegisteredPlugin, type ExternalPluginLoader } from "./registry";
export { PluginRuntime, pluginInstanceKey, pluginStorageKey, PLUGIN_STATE_KEY, type LiveInstance } from "./runtime";
export { createMemoryHostServices, createNshHostServices, type PluginHostServices } from "./services";
export { PluginManager, type PendingPluginInstall, type PluginInstallResult, type PluginShortcutSetResult, type PluginUpdateOutcome } from "./manager";
export { PluginPreferences, PLUGIN_ENABLED_KEY, PLUGIN_OPEN_MODE_KEY, PLUGIN_SHORTCUTS_KEY, pluginSettingsKey } from "./preferences";
export { bindPluginShortcuts, type BindPluginShortcutsOptions } from "./shortcuts";
export {
  coerceIncomingScratchpadPushPayload,
  deliverScratchpadClearToSketchField,
  deliverScratchpadPushToSketchField,
  SKETCHFIELD_PACKAGE_FILENAME,
  SKETCHFIELD_PLUGIN_ID,
  type ScratchpadIncomingEvent,
  type SketchFieldBridgeDeps,
  type SketchFieldPushOutcome,
} from "./scratchpadBridge";
export {
  findAssociatedPluginForFile,
  routeFileToAssociatedPlugin,
  type PluginFileAssociationBridgeDeps,
  type PluginFileRouteOutcome,
} from "./fileAssociationBridge";
export {
  createSidechatController,
  resolveSidechatInstanceKey,
  type ActiveSidechatAnchor,
  type SidechatController,
  type SidechatControllerOptions,
  type SidechatWritebackOutcome,
  type SidechatWritebackRecord,
} from "./sidechatBridge";

export interface PluginHost {
  registry: PluginRegistry;
  runtime: PluginRuntime;
  services: PluginHostServices;
  prefs: PluginPreferences;
  manager: PluginManager;
  /** Detached plugin windows (`null` when disabled). */
  windows: PluginWindowBackendHandle | null;
  /** Unsubscribes daemon package event listeners. */
  dispose(): void;
}

export interface CreatePluginHostOptions {
  /** Demo / tests: in-memory services (no disk, clipboard, dialogs) and no folder discovery. */
  demoMode: boolean;
  palette: Accessor<NordPalette>;
  fontSizeDelta: Accessor<number>;
  locale: Accessor<AnnaPluginLocale>;
  locate?: PluginRuntimeOptions["locate"];
  services?: PluginHostServices;
  /** Defaults to `BUILTIN_PLUGINS` (empty by default). */
  builtins?: readonly AnnaPlugin[];
  /** Host 2.0 agent channel (`store.pluginAgents`); omitted = `host.agents` unavailable. */
  agents?: PluginAgentBackend;
  /** Host 2.0 skills channel (`store.pluginSkills`); omitted = `host.skills` unavailable. */
  skills?: PluginSkillsBackend;
  /** Daemon `.annaplugin` package backend (`store.pluginPackages`). */
  packages?: PluginPackageBackend;
  /** Called when a single-instance double-click install request arrives (to focus main window). */
  onInstallRequested?: (filePath: string) => void;
  /** Host 2.0 independent windows (default on; ignored off the desktop). */
  windows?: boolean;
}

/** Builds the registry (zero builtins by default + `.annaplugin` discovery) and runtime. */
export function createPluginHost(opts: CreatePluginHostOptions): PluginHost {
  const services = opts.services ?? (opts.demoMode ? { ...createMemoryHostServices(), kv: createNshHostServices().kv } : createNshHostServices());
  const registry = new PluginRegistry();
  if (!opts.demoMode) {
    registry.setExternalLoader(createNshExternalPluginLoader());
  }
  for (const plugin of opts.builtins ?? BUILTIN_PLUGINS) {
    try {
      registry.registerBuiltin(plugin);
    } catch (err) {
      console.warn(`[plugins] builtin '${plugin.manifest?.id}' rejected`, err);
    }
  }
  const prefs = new PluginPreferences(services.kv);
  void prefs.hydrate(registry.list().map((e) => e.manifest.id));
  const runtime = new PluginRuntime({
    prefs,
    registry,
    services,
    palette: opts.palette,
    fontSizeDelta: opts.fontSizeDelta,
    locale: opts.locale,
    locate: opts.locate,
    agents: opts.agents,
    skills: opts.skills,
  });
  const windows =
    opts.windows === false ? null : createPluginWindowBackend({ runtime, palette: opts.palette, locale: opts.locale });
  runtime.setWindowBackend(windows);
  const manager = new PluginManager({ registry, runtime, prefs, services, packages: opts.packages });

  const unsubPackages = opts.packages?.subscribe((ev) => {
    if (ev.kind === "packagesChanged") {
      void manager.applyInstalledPackages(ev.plugins).catch(() => {});
    } else if (ev.kind === "installRequested") {
      opts.onInstallRequested?.(ev.filePath);
      void manager.requestInstallInspection({ filePath: ev.filePath }).catch(() => {});
    }
  });

  if (!opts.demoMode) {
    void manager
      .rescan()
      .then((res) => {
        for (const r of res.rejected) console.warn(`[plugins] folder plugin '${r.folder}' rejected: ${r.errors.join("; ")}`);
      })
      .catch(() => {});
  }

  return {
    registry,
    runtime,
    services,
    prefs,
    manager,
    windows,
    dispose: () => {
      unsubPackages?.();
    },
  };
}
