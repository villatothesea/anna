/**
 * Plugin runtime: owns live plugin instances (one per plugin × workspace), builds each
 * instance's `AnnaPluginHostApi`, drives the lifecycle (mount → restore → … → serialize →
 * unmount) and is the single registration point for the isolated Sidechat anchors and the
 * Agent/Daemon event bus. UI-free: `PluginPanelHost.tsx` renders on top of it.
 */
import { computed, signal, type Accessor, type Signal } from "nsh";
import {
  ANNA_PLUGIN_PROTOCOL_VERSION,
  normalizePluginSettings,
  PLUGIN_BUS_TOPICS,
  PLUGIN_PROJECT_FORMAT,
  clampSidechatContext,
  parsePluginProjectFile,
  type AnnaPluginCapability,
  type PluginBusMessage,
  type PluginCommand,
  type PluginJsonValue,
  type PluginMathLayout,
  type PluginProjectFile,
  type PluginSidechatAction,
  type PluginSidechatActionResult,
  type PluginSidechatContext,
  type PluginSnapshot,
  type PluginStateEnvelope,
  type PluginWindowMode,
} from "../../../../../packages/shared/src/plugin-protocol";
import type { NordPalette } from "../../theme/nord";
import { snapToDevicePixels } from "../../theme/fontScale";
import {
  PluginHostError,
  type AnnaPlugin,
  type AnnaPluginExportResult,
  type AnnaPluginHostApi,
  type AnnaPluginInstance,
  type AnnaPluginLocale,
  type AnnaPluginPanelSize,
  type AnnaPluginTheme,
  type AnnaPluginTitleBarSlotRenderer,
  type Unsubscribe,
} from "../sdk/types";
import { createAgentsApi, type PluginAgentBackend } from "./agents";
import { PluginEventBus } from "./eventBus";
import type { PluginPreferences } from "./preferences";
import type { PluginRegistry } from "./registry";
import { bytesToBase64, joinPath, sanitizeFileName, type PluginHostServices } from "./services";
import { createSkillsApi, type PluginSkillsBackend } from "./skills";
import { pluginThemeFromPalette } from "./theme";

export const PLUGIN_STATE_KEY = "__state__";
export const PLUGIN_STORAGE_PREFIX = "anna.plugin/v1";
/**
 * C-050: at most one background (hidden, surface-less) plugin instance stays alive; visible ones,
 * windows and those with live agent sessions are never evicted (each kept instance holds its own
 * QuickJS heap and surfaces).
 */
const MAX_LIVE_INSTANCES = 1;
const DEFAULT_IDLE_EVICT_MS = 120_000;
const LOG_RING = 50;
const MATH_CACHE_MAX = 256;

export type LiveInstanceStatus = "loading" | "ready" | "error";

export interface LiveInstance {
  key: string;
  pluginId: string;
  workspaceId: string;
  plugin: AnnaPlugin;
  host: AnnaPluginHostApi;
  instance: AnnaPluginInstance | null;
  status: Signal<LiveInstanceStatus>;
  error: Signal<string | null>;
  size: Signal<AnnaPluginPanelSize>;
  visible: Signal<boolean>;
  title: Signal<string | null>;
  revision: Signal<number>;
  logs: Array<{ ts: number; level: "info" | "warn" | "error"; message: string }>;
  lastUsedAt: number;
  /** Resolves once mount + restore finished (or failed). */
  ready: Promise<void>;
  dispose: Unsubscribe[];
  resizeListeners: Set<(s: AnnaPluginPanelSize) => void>;
  themeListeners: Set<(t: AnnaPluginTheme) => void>;
  persistTimer: ReturnType<typeof setTimeout> | null;
  /** Idle reclamation timer for hidden non-mounted workspace instances (persists before unmount). */
  idleTimer: ReturnType<typeof setTimeout> | null;
  /** Host 2.0: right pane (`docked`) or an independent desktop window (`window`). */
  windowMode: Signal<PluginWindowMode>;
  windowListeners: Set<(mode: PluginWindowMode) => void>;
  /** Optional imperative center slot renderer for the host's unified 44px standalone window titlebar. */
  titleBarSlot: Signal<AnnaPluginTitleBarSlotRenderer | null>;
  titleBarSlotRev: Signal<number>;
  /** Surfaces currently showing the panel (`dock` = right pane, `window` = detached window). */
  surfaces: Set<PluginSurface>;
  /** Whether this instance's detached desktop window is visible (not minimized/hidden). */
  detachedWindowVisible: boolean;
  /** Open agent sessions handed to this instance (closed on unmount). */
  agentSessions: Set<{ close(): void }>;
}

export type PluginSurface = "dock" | "window";

/**
 * Desktop window backend (installed by the app shell, see `PluginWindowHost.tsx`). The runtime stays
 * UI-free: it owns the `windowMode` state and asks the backend to open/close/focus the real window.
 */
export interface PluginWindowBackend {
  /** `false` off the desktop / without the `windows` app capability. */
  available(): boolean;
  /** Opens (or focuses) the instance's window; throws when the platform refuses. */
  open(li: LiveInstance): void;
  /** Closes the instance's window if open (must not call back into `setWindowMode`). */
  close(key: string): void;
  focus(key: string): void;
}

export interface PluginRuntimeOptions {
  registry: PluginRegistry;
  services: PluginHostServices;
  palette: Accessor<NordPalette>;
  fontSizeDelta: Accessor<number>;
  locale: Accessor<AnnaPluginLocale>;
  /** Navigation hooks into the rest of the app (`files.locate`). */
  locate?: {
    reveal(path: string): Promise<boolean>;
    openInRightPane(path: string, options?: { title?: string }): Promise<boolean>;
  };
  persistDebounceMs?: number;
  /** Idle TTL before a hidden non-mounted workspace instance is persisted & unmounted (default 120s; 0 disables). */
  idleEvictMs?: number;
  /** Enable/disable + declared settings (Settings → 插件); omitted = all enabled, defaults only. */
  prefs?: PluginPreferences;
  /** Host 2.0 agent channel (daemon `plugin.agent.*` or the demo mock); omitted = `host.agents` unavailable. */
  agents?: PluginAgentBackend;
  /** Host 2.0 skills channel (daemon `skills.*` + catalog snapshot); omitted = `host.skills` unavailable. */
  skills?: PluginSkillsBackend;
}

export function pluginInstanceKey(pluginId: string, workspaceId: string): string {
  return `${pluginId}@${workspaceId}`;
}

export function pluginStorageKey(pluginId: string, workspaceId: string, key: string): string {
  return `${PLUGIN_STORAGE_PREFIX}/${pluginId}/${workspaceId}/${key}`;
}

function assertUserKey(key: string): void {
  if (!key || key.startsWith("__") || key.includes("/")) {
    throw new PluginHostError("ERR_INVALID", `invalid storage key '${key}' (non-empty, no '/', no '__' prefix)`);
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isEnvelope(v: unknown): v is PluginStateEnvelope {
  return !!v && typeof v === "object" && "data" in (v as object) && typeof (v as PluginStateEnvelope).schemaVersion === "number";
}

export class PluginRuntime {
  readonly bus = new PluginEventBus();
  readonly theme: Accessor<AnnaPluginTheme>;
  private readonly live = signal<LiveInstance[]>([]);
  private readonly pending = new Map<string, Promise<LiveInstance>>();
  private readonly mathCache = new Map<string, PluginMathLayout | null>();
  private readonly mathNative = signal(false);
  private mathUnavailable = false;
  private readonly opts: PluginRuntimeOptions;
  private windowBackend: PluginWindowBackend | null = null;
  private dockWindowVisible = true;

  constructor(opts: PluginRuntimeOptions) {
    this.opts = opts;
    this.theme = computed(() => pluginThemeFromPalette(opts.palette(), opts.fontSizeDelta()));
  }

  /* ------------------------------------ window mode ------------------------------------ */

  /** Installs (or removes) the desktop window backend; without one `host.window.detach()` is a no-op. */
  setWindowBackend(backend: PluginWindowBackend | null): void {
    this.windowBackend = backend;
  }

  /** Installs (or replaces) the agent channel backend after construction. */
  setAgentBackend(backend: PluginAgentBackend | null): void {
    this.opts.agents = backend ?? undefined;
  }

  /** Installs (or replaces) the skills channel backend after construction. */
  setSkillsBackend(backend: PluginSkillsBackend | null): void {
    this.opts.skills = backend ?? undefined;
  }

  windowAvailable(): boolean {
    try {
      return Boolean(this.windowBackend?.available());
    } catch {
      return false;
    }
  }

  /**
   * Moves an instance's panel between the right pane and its own window. One window per plugin id:
   * detaching another workspace's instance of the same plugin docks the previous one first.
   * Returns whether the instance ended up in `mode`.
   */
  setWindowMode(key: string, mode: PluginWindowMode, options?: { byHost?: boolean }): boolean {
    const li = this.getInstance(key);
    if (!li) return false;
    if (li.windowMode() === mode) {
      if (mode === "window") this.windowBackend?.focus(key);
      return true;
    }
    if (mode === "window") {
      if (!options?.byHost && !li.host.hasCapability("window")) {
        this.pushLog(li, "warn", "detach refused: manifest does not declare capability 'window'");
        return false;
      }
      if (!this.windowAvailable() || li.status() !== "ready") {
        this.pushLog(li, "warn", "detach unavailable: no desktop window backend");
        return false;
      }
      for (const other of this.live()) {
        if (other !== li && other.pluginId === li.pluginId && other.windowMode() === "window") {
          this.setWindowMode(other.key, "docked", { byHost: true });
        }
      }
      li.windowMode.set("window");
      try {
        this.windowBackend!.open(li);
      } catch (err) {
        li.windowMode.set("docked");
        this.pushLog(li, "error", `detach failed: ${errorMessage(err)}`);
        return false;
      }
    } else {
      li.windowMode.set("docked");
      try {
        this.windowBackend?.close(key);
      } catch (err) {
        this.pushLog(li, "warn", `window close failed: ${errorMessage(err)}`);
      }
    }
    this.emitWindowMode(li);
    return true;
  }

  /**
   * Opens (or focuses) a plugin instance directly in its independent desktop window.
   * Returns `true` when the independent window is open/focused; `false` when desktop windows are
   * unavailable or the plugin failed to mount so callers can fall back to the right sidebar.
   */
  async openInWindow(pluginId: string, workspaceId: string): Promise<boolean> {
    if (!this.windowAvailable()) return false;
    let li: LiveInstance;
    try {
      li = await this.open(pluginId, workspaceId);
      await li.ready;
    } catch {
      return false;
    }
    if (li.status() !== "ready") return false;
    return this.setWindowMode(li.key, "window", { byHost: true });
  }

  /** Called by the window backend when the user closed the detached window (docks it back). */
  notifyWindowClosed(key: string): void {
    const li = this.getInstance(key);
    if (!li || li.windowMode() !== "window") return;
    li.windowMode.set("docked");
    li.surfaces.delete("window");
    li.detachedWindowVisible = true;
    this.syncVisibility(li);
    this.emitWindowMode(li);
  }

  /** Brings a detached instance's window to the front. */
  focusWindow(key: string): void {
    const li = this.getInstance(key);
    if (li?.windowMode() === "window") this.windowBackend?.focus(key);
  }

  private emitWindowMode(li: LiveInstance): void {
    const mode = li.windowMode();
    for (const l of [...li.windowListeners]) {
      try {
        l(mode);
      } catch (err) {
        console.warn(`[plugin] ${li.key} window listener threw`, err);
      }
    }
    this.bus.publish({ topic: PLUGIN_BUS_TOPICS.windowModeChanged, source: "host", pluginId: li.pluginId, instanceKey: li.key, payload: { mode } });
  }

  get registry(): PluginRegistry {
    return this.opts.registry;
  }

  /** Reactive list of live instances. */
  readonly instances: Accessor<LiveInstance[]> = () => this.live();

  getInstance(key: string): LiveInstance | undefined {
    return this.live().find((i) => i.key === key);
  }

  /** Mounts (or returns) the instance of `pluginId` for `workspaceId`, restoring persisted state. */
  open(pluginId: string, workspaceId: string): Promise<LiveInstance> {
    const key = pluginInstanceKey(pluginId, workspaceId);
    const existing = this.getInstance(key);
    if (existing) {
      this.clearIdleTimer(existing);
      existing.lastUsedAt = Date.now();
      return Promise.resolve(existing);
    }
    const inflight = this.pending.get(key);
    if (inflight) return inflight;
    if (this.opts.prefs && !this.opts.prefs.isEnabled(pluginId)) {
      return Promise.reject(new PluginHostError("ERR_UNAVAILABLE", `plugin '${pluginId}' is disabled`));
    }
    const p = this.mountInstance(pluginId, workspaceId).finally(() => this.pending.delete(key));
    this.pending.set(key, p);
    return p;
  }

  /** Persists and unmounts one instance. */
  async close(key: string): Promise<void> {
    const li = this.getInstance(key);
    if (!li) return;
    await li.ready;
    if (li.windowMode() === "window") {
      li.windowMode.set("docked");
      try {
        this.windowBackend?.close(key);
      } catch {
        // window already gone
      }
    }
    for (const s of [...li.agentSessions]) {
      try {
        s.close();
      } catch {
        // ignore
      }
    }
    li.agentSessions.clear();
    await this.persistNow(li);
    this.publishLifecycle(li, "unmount");
    try {
      li.instance?.unmount?.();
    } catch (err) {
      console.warn(`[plugin] ${key} unmount threw`, err);
    }
    for (const d of li.dispose) d();
    if (li.persistTimer) clearTimeout(li.persistTimer);
    this.clearIdleTimer(li);
    this.live.update((list) => list.filter((i) => i.key !== key));
  }

  /** Closes every live instance of one plugin (disable / uninstall). */
  async closePlugin(pluginId: string): Promise<void> {
    for (const li of this.live().filter((i) => i.pluginId === pluginId)) await this.close(li.key);
  }

  async closeAll(): Promise<void> {
    for (const li of [...this.live()]) await this.close(li.key);
  }

  /** Called by the panel host. */
  setPanelSize(key: string, size: AnnaPluginPanelSize): void {
    const li = this.getInstance(key);
    if (!li) return;
    const prev = li.size();
    const next = { width: Math.max(0, Math.round(size.width)), height: Math.max(0, Math.round(size.height)) };
    if (prev.width === next.width && prev.height === next.height) return;
    li.size.set(next);
    for (const l of [...li.resizeListeners]) {
      try {
        l(next);
      } catch (err) {
        console.warn(`[plugin] ${key} resize listener threw`, err);
      }
    }
    this.bus.publish({ topic: PLUGIN_BUS_TOPICS.panelResized, source: "host", pluginId: li.pluginId, instanceKey: key, payload: { ...next } });
  }

  /**
   * Called by the panel host (`dock`) and the detached window (`window`); the instance is visible while
   * any mounted surface's containing window is visible. Hiding persists immediately and arms idle
   * reclamation when no surface holds the instance.
   */
  setPanelVisible(key: string, visible: boolean, surface: PluginSurface = "dock"): void {
    const li = this.getInstance(key);
    if (!li) return;
    if (visible) li.surfaces.add(surface);
    else li.surfaces.delete(surface);
    this.syncVisibility(li);
  }

  /** Called by the main desktop shell when the main window is minimized / hidden / restored. */
  setHostWindowVisible(visible: boolean): void {
    if (this.dockWindowVisible === visible) return;
    this.dockWindowVisible = visible;
    for (const li of this.live()) {
      if (li.surfaces.has("dock")) this.syncVisibility(li);
    }
  }

  /** Called by a detached plugin window surface when its window is minimized / hidden / restored. */
  setDetachedWindowVisible(key: string, visible: boolean): void {
    const li = this.getInstance(key);
    if (!li || li.detachedWindowVisible === visible) return;
    li.detachedWindowVisible = visible;
    if (li.surfaces.has("window")) this.syncVisibility(li);
  }

  private computeVisible(li: LiveInstance): boolean {
    const dockShown = li.surfaces.has("dock") && this.dockWindowVisible;
    const winShown = li.surfaces.has("window") && li.detachedWindowVisible;
    return dockShown || winShown;
  }

  private clearIdleTimer(li: LiveInstance): void {
    if (li.idleTimer) {
      clearTimeout(li.idleTimer);
      li.idleTimer = null;
    }
  }

  private canReclaim(li: LiveInstance): boolean {
    return (
      !li.visible() &&
      li.surfaces.size === 0 &&
      li.windowMode() !== "window" &&
      li.agentSessions.size === 0 &&
      li.status() === "ready" &&
      li.host.hasCapability("storage") &&
      Boolean(li.instance?.serialize) &&
      Boolean(li.instance?.restore)
    );
  }

  private scheduleIdleEvict(li: LiveInstance): void {
    this.clearIdleTimer(li);
    const ttl = this.opts.idleEvictMs ?? DEFAULT_IDLE_EVICT_MS;
    if (ttl <= 0 || !this.canReclaim(li)) return;
    li.idleTimer = setTimeout(() => {
      li.idleTimer = null;
      if (this.canReclaim(li)) void this.close(li.key);
    }, ttl);
  }

  private syncVisibility(li: LiveInstance): void {
    if (li.surfaces.size > 0) this.clearIdleTimer(li);
    const visible = this.computeVisible(li);
    if (li.visible() !== visible) {
      li.visible.set(visible);
      li.lastUsedAt = Date.now();
      this.publishLifecycle(li, visible ? "show" : "hide");
      if (!visible) void this.persistNow(li);
    }
    if (li.surfaces.size === 0) this.scheduleIdleEvict(li);
  }

  /** Notifies theme listeners + bus (wired to an effect by the app shell). */
  emitThemeChanged(): void {
    const t = this.theme();
    for (const li of this.live()) {
      for (const l of [...li.themeListeners]) {
        try {
          l(t);
        } catch (err) {
          console.warn(`[plugin] ${li.key} theme listener threw`, err);
        }
      }
      this.bus.publish({ topic: PLUGIN_BUS_TOPICS.themeChanged, source: "host", pluginId: li.pluginId, instanceKey: li.key, payload: { mode: t.mode } });
    }
  }

  /** Publishes `host.providers.changed` on the bus when Settings → 服务商 enables/disables CLIs. */
  emitProvidersChanged(): void {
    const snap = this.opts.agents?.getProviderCatalog?.();
    if (!snap) return;
    const payload = {
      sortOrder: snap.sortOrder,
      enabledProviderIds: snap.enabledProviders.map((p) => p.id),
      revision: snap.revision,
    };
    for (const li of this.live()) {
      this.bus.publish({
        topic: PLUGIN_BUS_TOPICS.providersChanged,
        source: "host",
        pluginId: li.pluginId,
        instanceKey: li.key,
        payload,
      });
    }
  }

  /** Publishes `host.skills.changed` on the bus when the skills catalog snapshot updates. */
  emitSkillsCatalogChanged(): void {
    const snap = this.opts.skills?.getCatalog?.();
    if (!snap) return;
    const payload = {
      revision: snap.revision,
      catalogHash: snap.catalogHash,
      total: snap.summary.total,
      enabled: snap.summary.enabled,
      scannedAt: snap.scannedAt,
    };
    for (const li of this.live()) {
      if (!li.host.hasCapability("skills")) continue;
      this.bus.publish({
        topic: PLUGIN_BUS_TOPICS.skillsCatalogChanged,
        source: "host",
        pluginId: li.pluginId,
        instanceKey: li.key,
        payload,
      });
    }
  }

  /* ----------------------------------- Sidechat anchors ----------------------------------- */

  /** Every live instance is a Sidechat anchor (future isolated Sidechat UI lists these). */
  listSidechatAnchors(): Array<{ instanceKey: string; pluginId: string; workspaceId: string; title: string; revision: number; supportsActions: boolean }> {
    return this.live()
      .filter((li) => li.status() === "ready")
      .map((li) => ({
        instanceKey: li.key,
        pluginId: li.pluginId,
        workspaceId: li.workspaceId,
        title: li.title() ?? li.plugin.manifest.name,
        revision: li.revision(),
        supportsActions: Boolean(li.instance?.applySidechatAction) && li.host.hasCapability("sidechat"),
      }));
  }

  async getSidechatContext(key: string): Promise<PluginSidechatContext> {
    const li = this.requireReady(key);
    await li.ready;
    const inst = li.instance!;
    const base = {
      pluginId: li.pluginId,
      pluginVersion: li.plugin.manifest.version,
      instanceKey: li.key,
      workspaceId: li.workspaceId,
      revision: li.revision(),
      capturedAt: Date.now(),
    };
    if (inst.getSidechatContext && li.host.hasCapability("sidechat")) {
      const ctx = await inst.getSidechatContext();
      return clampSidechatContext({ ...ctx, ...base });
    }
    // Default anchor: identity + serialized state, so every instance is addressable.
    let state: PluginJsonValue | undefined;
    try {
      state = inst.serialize?.();
    } catch {
      state = undefined;
    }
    return clampSidechatContext({
      ...base,
      title: li.title() ?? li.plugin.manifest.name,
      summary: `${li.plugin.manifest.name} ${li.plugin.manifest.version}`,
      selection: [],
      ...(state !== undefined ? { state } : {}),
    });
  }

  async applySidechatAction(key: string, action: PluginSidechatAction): Promise<PluginSidechatActionResult> {
    const li = this.requireReady(key);
    await li.ready;
    if (!li.host.hasCapability("sidechat") || !li.instance?.applySidechatAction) {
      return { ok: false, message: "plugin does not accept sidechat actions" };
    }
    try {
      const res = await li.instance.applySidechatAction(action);
      if (res.ok) {
        li.revision.update((r) => r + 1);
        li.host.requestPersist();
      }
      return res;
    } catch (err) {
      return { ok: false, message: errorMessage(err) };
    }
  }

  /** Agent/Daemon-facing helper: sends `plugin.command` through the bus and awaits the reply. */
  async sendCommand(pluginId: string, command: PluginCommand, options?: { instanceKey?: string; source?: "agent" | "daemon" | "host"; timeoutMs?: number }): Promise<PluginJsonValue | undefined> {
    const reply = await this.bus.request(
      {
        topic: PLUGIN_BUS_TOPICS.command,
        source: options?.source ?? "host",
        pluginId,
        instanceKey: options?.instanceKey,
        payload: { name: command.name, ...(command.args !== undefined ? { args: command.args } : {}) },
      },
      options?.timeoutMs ?? 5000,
    );
    if (reply.error) throw new PluginHostError("ERR_NO_HANDLER", reply.error.message);
    return reply.payload;
  }

  async requestSnapshot(pluginId: string, options?: { instanceKey?: string; source?: "agent" | "daemon" | "host"; timeoutMs?: number }): Promise<PluginSnapshot> {
    const reply = await this.bus.request(
      { topic: PLUGIN_BUS_TOPICS.snapshotRequest, source: options?.source ?? "host", pluginId, instanceKey: options?.instanceKey },
      options?.timeoutMs ?? 5000,
    );
    if (reply.error) throw new PluginHostError("ERR_NO_HANDLER", reply.error.message);
    return reply.payload as unknown as PluginSnapshot;
  }

  /** Forces persistence of every live instance (e.g. before app quit). */
  async persistAll(): Promise<void> {
    for (const li of this.live()) await this.persistNow(li);
  }

  /* --------------------------------------- internals -------------------------------------- */

  private resolveInstance(key: string): LiveInstance | undefined {
    const exact = this.getInstance(key);
    if (exact) return exact;
    if (key.includes("@")) return undefined;
    const candidates = this.live().filter((i) => i.pluginId === key && i.status() === "ready");
    if (candidates.length === 0) return undefined;
    candidates.sort((a, b) => b.lastUsedAt - a.lastUsedAt);
    return candidates[0];
  }

  private requireReady(key: string): LiveInstance {
    const li = this.resolveInstance(key);
    if (!li || !li.instance || li.status() === "error") {
      throw new PluginHostError("ERR_UNAVAILABLE", `plugin instance '${key}' is not live`);
    }
    return li;
  }

  private publishLifecycle(li: LiveInstance, phase: "mount" | "show" | "hide" | "unmount"): void {
    this.bus.publish({ topic: PLUGIN_BUS_TOPICS.lifecycle, source: "host", pluginId: li.pluginId, instanceKey: li.key, payload: { phase } });
  }

  private async persistNow(li: LiveInstance): Promise<void> {
    if (li.persistTimer) {
      clearTimeout(li.persistTimer);
      li.persistTimer = null;
    }
    if (!li.instance?.serialize || !li.host.hasCapability("storage") || li.status() !== "ready") return;
    try {
      const envelope: PluginStateEnvelope = {
        pluginId: li.pluginId,
        pluginVersion: li.plugin.manifest.version,
        schemaVersion: li.plugin.stateSchemaVersion ?? 1,
        savedAt: Date.now(),
        data: li.instance.serialize(),
      };
      await this.opts.services.kv.setItem(pluginStorageKey(li.pluginId, li.workspaceId, PLUGIN_STATE_KEY), JSON.stringify(envelope));
    } catch (err) {
      this.pushLog(li, "error", `persist failed: ${errorMessage(err)}`);
    }
  }

  private pushLog(li: LiveInstance, level: "info" | "warn" | "error", message: string): void {
    li.logs.push({ ts: Date.now(), level, message });
    if (li.logs.length > LOG_RING) li.logs.splice(0, li.logs.length - LOG_RING);
    if (level !== "info") console.warn(`[plugin:${li.key}] ${message}`);
  }

  private async evictIfNeeded(justMounted?: string): Promise<void> {
    const list = this.live();
    if (list.length <= MAX_LIVE_INSTANCES) return;
    // The instance that just mounted is about to be shown (panel / window): never its own victim.
    const candidates = list.filter(
      (li) =>
        li.key !== justMounted &&
        !li.visible() &&
        li.surfaces.size === 0 &&
        li.windowMode() !== "window" &&
        li.agentSessions.size === 0,
    );
    const victims = candidates
      .sort((a, b) => Number(this.canReclaim(b)) - Number(this.canReclaim(a)) || a.lastUsedAt - b.lastUsedAt)
      .slice(0, list.length - MAX_LIVE_INSTANCES);
    for (const v of victims) await this.close(v.key);
  }

  private async mountInstance(pluginId: string, workspaceId: string): Promise<LiveInstance> {
    const plugin = await this.opts.registry.resolve(pluginId);
    const key = pluginInstanceKey(pluginId, workspaceId);
    let resolveReady!: () => void;
    const li: LiveInstance = {
      key,
      pluginId,
      workspaceId,
      plugin,
      host: null as unknown as AnnaPluginHostApi,
      instance: null,
      status: signal<LiveInstanceStatus>("loading"),
      error: signal<string | null>(null),
      size: signal<AnnaPluginPanelSize>({ width: 0, height: 0 }),
      visible: signal(false),
      title: signal<string | null>(null),
      revision: signal(0),
      logs: [],
      lastUsedAt: Date.now(),
      ready: new Promise<void>((r) => {
        resolveReady = r;
      }),
      dispose: [],
      resizeListeners: new Set(),
      themeListeners: new Set(),
      persistTimer: null,
      idleTimer: null,
      windowMode: signal<PluginWindowMode>("docked"),
      windowListeners: new Set(),
      titleBarSlot: signal<AnnaPluginTitleBarSlotRenderer | null>(null),
      titleBarSlotRev: signal(0),
      surfaces: new Set(),
      detachedWindowVisible: true,
      agentSessions: new Set(),
    };
    li.host = this.createHostApi(li);
    this.live.update((list) => [...list, li]);

    try {
      li.instance = plugin.mount(li.host);
      if (li.host.hasCapability("storage") && li.instance.restore) {
        const raw = await this.opts.services.kv.getItem(pluginStorageKey(pluginId, workspaceId, PLUGIN_STATE_KEY));
        if (raw) {
          try {
            const env = JSON.parse(raw) as unknown;
            if (isEnvelope(env) && env.pluginId === pluginId) {
              li.instance.restore(env.data, { schemaVersion: env.schemaVersion, source: "storage" });
            }
          } catch (err) {
            this.pushLog(li, "warn", `restore skipped: ${errorMessage(err)}`);
          }
        }
      }
      this.attachBusHandlers(li);
      li.status.set("ready");
      this.publishLifecycle(li, "mount");
    } catch (err) {
      li.error.set(errorMessage(err));
      li.status.set("error");
      this.pushLog(li, "error", `mount failed: ${errorMessage(err)}`);
    } finally {
      resolveReady();
    }
    void this.evictIfNeeded(key);
    return li;
  }

  /** The instance answering un-addressed requests for its plugin: visible first, then most recent. */
  private isPrimary(li: LiveInstance): boolean {
    const peers = this.live().filter((p) => p.pluginId === li.pluginId && p.status() === "ready");
    const visible = peers.find((p) => p.visible());
    if (visible) return visible === li;
    return peers.reduce((a, b) => (b.lastUsedAt > a.lastUsedAt ? b : a), peers[0]) === li;
  }

  private attachBusHandlers(li: LiveInstance): void {
    const handles = (msg: PluginBusMessage) =>
      msg.source !== "plugin" && !msg.replyTo && (msg.instanceKey ? msg.instanceKey === li.key : this.isPrimary(li));

    const answer = (msg: PluginBusMessage, run: () => Promise<PluginJsonValue | undefined>) => {
      run().then(
        (payload) => this.bus.reply(msg, "host", { payload }),
        (err) => this.bus.reply(msg, "host", { error: { code: err instanceof PluginHostError ? err.code : "ERR_PLUGIN", message: errorMessage(err) } }),
      );
    };

    li.dispose.push(
      this.bus.subscribe({
        topic: PLUGIN_BUS_TOPICS.command,
        pluginId: li.pluginId,
        handler: (msg) => {
          if (!handles(msg)) return;
          answer(msg, async () => {
            if (!li.host.hasCapability("bus") || !li.instance?.onCommand) {
              throw new PluginHostError("ERR_NO_HANDLER", `plugin '${li.pluginId}' handles no commands`);
            }
            const cmd = msg.payload as unknown as PluginCommand;
            if (!cmd || typeof cmd.name !== "string") throw new PluginHostError("ERR_INVALID", "command payload needs a name");
            return (await li.instance.onCommand(cmd)) ?? null;
          });
        },
      }),
      this.bus.subscribe({
        topic: PLUGIN_BUS_TOPICS.snapshotRequest,
        pluginId: li.pluginId,
        handler: (msg) => {
          if (!handles(msg)) return;
          answer(msg, async () => {
            if (li.instance?.getSnapshot) {
              const snap = await li.instance.getSnapshot();
              return { ...snap, capturedAt: Date.now() } as unknown as PluginJsonValue;
            }
            const ctx = await this.getSidechatContext(li.key);
            return { text: `${ctx.title}\n\n${ctx.summary}`, capturedAt: Date.now() };
          });
        },
      }),
      this.bus.subscribe({
        topic: PLUGIN_BUS_TOPICS.sidechatContextRequest,
        pluginId: li.pluginId,
        handler: (msg) => {
          if (!handles(msg)) return;
          answer(msg, async () => (await this.getSidechatContext(li.key)) as unknown as PluginJsonValue);
        },
      }),
    );
  }

  private async typesetMath(tex: string, display: boolean, fontSize: number): Promise<PluginMathLayout | null> {
    const cacheKey = `${display ? "D" : "T"}|${fontSize}|${tex}`;
    if (this.mathCache.has(cacheKey)) return this.mathCache.get(cacheKey) ?? null;
    if (this.mathUnavailable) return null;
    let layout: PluginMathLayout | null = null;
    try {
      layout = await this.opts.services.math.typeset(tex, display, fontSize);
      if (!this.mathNative()) this.mathNative.set(true);
    } catch (err) {
      const msg = errorMessage(err);
      const code = (err as { code?: string } | null)?.code ?? "";
      if (/FEATURE_UNAVAILABLE|ACCESS_DENIED|ETIMEDOUT|not present|unknown host/i.test(`${code} ${msg}`)) {
        this.mathUnavailable = true; // dev runtime / unpatched build: stop probing
        return null;
      }
      layout = null; // invalid TeX: cache the miss
    }
    if (this.mathCache.size >= MATH_CACHE_MAX) {
      const first = this.mathCache.keys().next().value;
      if (first !== undefined) this.mathCache.delete(first);
    }
    this.mathCache.set(cacheKey, layout);
    return layout;
  }

  private createHostApi(li: LiveInstance): AnnaPluginHostApi {
    const { services } = this.opts;
    const manifest = li.plugin.manifest;
    const caps = new Set<AnnaPluginCapability>(manifest.capabilities);
    const has = (c: AnnaPluginCapability) => caps.has(c);
    const need = (c: AnnaPluginCapability) => {
      if (!caps.has(c)) throw new PluginHostError("ERR_CAPABILITY", `'${manifest.id}' did not declare capability '${c}'`);
    };
    const kvKey = (k: string) => pluginStorageKey(li.pluginId, li.workspaceId, k);
    const kvPrefix = `${PLUGIN_STORAGE_PREFIX}/${li.pluginId}/${li.workspaceId}/`;
    const projectExt = manifest.projectFile?.extension ?? "annaplugin";

    const dataDir = async () => {
      const root = await services.files.pluginsRoot();
      return joinPath(root, sanitizeFileName(li.pluginId), sanitizeFileName(li.workspaceId, "workspace"));
    };
    const writeExport = async (name: string | undefined, ext: string, body: string | Uint8Array): Promise<string> => {
      const dir = joinPath(await dataDir(), "exports");
      await services.files.mkdirp(dir);
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const path = joinPath(dir, `${sanitizeFileName(name ?? `${manifest.id}-${stamp}`)}.${ext}`);
      if (typeof body === "string") await services.files.writeText(path, body);
      else await services.files.writeBytes(path, body);
      return path;
    };
    const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
      try {
        return await fn();
      } catch (err) {
        if (err instanceof PluginHostError) throw err;
        throw new PluginHostError("ERR_IO", errorMessage(err));
      }
    };

    const runtime = this;
    const hostApi: AnnaPluginHostApi = {
      protocolVersion: ANNA_PLUGIN_PROTOCOL_VERSION,
      manifest,
      instanceKey: li.key,
      workspaceId: li.workspaceId,
      locale: this.opts.locale,
      hasCapability: has,
      theme: {
        tokens: this.theme,
        fontSize: (base: number) => snapToDevicePixels(Math.max(1, Math.round(base + runtime.theme().fontSizeDelta))),
        onChange: (l) => {
          li.themeListeners.add(l);
          return () => li.themeListeners.delete(l);
        },
      },
      panel: {
        size: li.size,
        visible: li.visible,
        onResize: (l) => {
          li.resizeListeners.add(l);
          return () => li.resizeListeners.delete(l);
        },
        setTitle: (t) => li.title.set(t && t.trim() ? t.trim().slice(0, 80) : null),
      },
      storage: {
        get: async <T extends PluginJsonValue = PluginJsonValue>(k: string): Promise<T | null> => {
          need("storage");
          assertUserKey(k);
          const raw = await services.kv.getItem(kvKey(k));
          if (raw === null) return null;
          try {
            return JSON.parse(raw) as T;
          } catch {
            return null;
          }
        },
        set: async (k, v) => {
          need("storage");
          assertUserKey(k);
          await wrap(() => services.kv.setItem(kvKey(k), JSON.stringify(v)));
        },
        remove: async (k) => {
          need("storage");
          assertUserKey(k);
          await services.kv.removeItem(kvKey(k));
        },
        keys: async () => {
          need("storage");
          return (await services.kv.keys())
            .filter((k) => k.startsWith(kvPrefix))
            .map((k) => k.slice(kvPrefix.length))
            .filter((k) => !k.startsWith("__"));
        },
        clear: async () => {
          need("storage");
          for (const k of await services.kv.keys()) {
            if (k.startsWith(kvPrefix) && !k.slice(kvPrefix.length).startsWith("__")) await services.kv.removeItem(k);
          }
        },
      },
      files: {
        dataDir,
        openProject: async (): Promise<PluginProjectFile | null> => {
          need("files.project");
          const picked = await wrap(() => services.picker.pickTextFile([projectExt]));
          if (!picked) return null;
          const file = parsePluginProjectFile(picked.text, li.pluginId);
          if (!file) throw new PluginHostError("ERR_INVALID", `'${picked.name}' is not a ${manifest.name} project`);
          return file;
        },
        saveProject: async (data, options) => {
          need("files.project");
          return wrap(async () => {
            const dir = joinPath(await dataDir(), "projects");
            await services.files.mkdirp(dir);
            const name = sanitizeFileName(options?.name ?? options?.title ?? "untitled");
            const file: PluginProjectFile = {
              format: PLUGIN_PROJECT_FORMAT,
              formatVersion: 1,
              pluginId: li.pluginId,
              pluginVersion: manifest.version,
              schemaVersion: li.plugin.stateSchemaVersion ?? 1,
              savedAt: Date.now(),
              ...(options?.title ? { title: options.title } : {}),
              data,
            };
            const path = joinPath(dir, `${name}.${projectExt}`);
            await services.files.writeText(path, JSON.stringify(file, null, 2));
            return path;
          });
        },
        listProjects: async () => {
          need("files.project");
          const dir = joinPath(await dataDir(), "projects");
          return (await services.files.list(dir))
            .filter((n) => n.endsWith(`.${projectExt}`))
            .sort()
            .reverse()
            .map((n) => ({ name: n.slice(0, -(projectExt.length + 1)), path: joinPath(dir, n) }));
        },
        exportPng: async (req, options): Promise<AnnaPluginExportResult> => {
          need("files.export");
          return wrap(async () => {
            const size = { width: req.width, height: req.height };
            const bytes = await services.raster.renderPng(req.width, req.height, req.scale ?? 2, (cx) => req.draw(cx, size));
            if (options.target === "clipboard") {
              await services.clipboard.writeImageDataUrl(`data:image/png;base64,${bytesToBase64(bytes)}`);
              return { target: "clipboard" };
            }
            return { target: "file", path: await writeExport(options.name, "png", bytes) };
          });
        },
        exportSvg: async (svg, options) => {
          need("files.export");
          return wrap(async () => {
            if (options.target === "clipboard") {
              await services.clipboard.writeText(svg);
              return { target: "clipboard" };
            }
            return { target: "file", path: await writeExport(options.name, "svg", svg) };
          });
        },
        exportText: async (text, options) => {
          need("files.export");
          return wrap(async () => {
            if (options.target === "clipboard") {
              await services.clipboard.writeText(text);
              return { target: "clipboard" };
            }
            const ext = (options.extension ?? "txt").replace(/^\./, "").replace(/[^a-z0-9]/gi, "") || "txt";
            return { target: "file", path: await writeExport(options.name, ext, text) };
          });
        },
        reveal: async (path) => {
          need("files.locate");
          return runtime.opts.locate ? runtime.opts.locate.reveal(path) : false;
        },
        openInRightPane: async (path, options) => {
          need("files.locate");
          return runtime.opts.locate ? runtime.opts.locate.openInRightPane(path, options) : false;
        },
      },
      bus: {
        publish: (topic, payload) => {
          need("bus");
          runtime.bus.publish({ topic, source: "plugin", pluginId: li.pluginId, instanceKey: li.key, ...(payload !== undefined ? { payload } : {}) });
        },
        subscribe: (topic, handler) => {
          need("bus");
          const off = runtime.bus.subscribe({
            topic,
            pluginId: li.pluginId,
            instanceKey: li.key,
            handler: (m) => {
              if (m.source === "plugin" && m.instanceKey === li.key) return; // no self-echo
              handler(m);
            },
          });
          li.dispose.push(off);
          return off;
        },
      },
      sidechat: {
        revision: li.revision,
        notifyContextChanged: () => {
          li.revision.update((r) => r + 1);
          if (has("sidechat")) {
            runtime.bus.publish({
              topic: PLUGIN_BUS_TOPICS.sidechatContextChanged,
              source: "plugin",
              pluginId: li.pluginId,
              instanceKey: li.key,
              payload: { revision: li.revision() },
            });
          }
        },
      },
      math: {
        nativeAvailable: this.mathNative,
        typeset: async (tex, options) => {
          if (!has("math")) return null;
          const fontSize = Math.max(4, Math.min(256, options?.fontSize ?? 16));
          return runtime.typesetMath(tex, options?.display ?? false, fontSize);
        },
      },
      settings: {
        values: () => (runtime.opts.prefs ? runtime.opts.prefs.values(manifest) : normalizePluginSettings(manifest.settings, {})),
        get: <T,>(key: string) => hostApi.settings.values()[key] as T,
        onChange: (l) => {
          if (!runtime.opts.prefs) return () => {};
          const off = runtime.opts.prefs.onChange(manifest.id, l);
          li.dispose.push(off);
          return off;
        },
      },
      window: {
        mode: li.windowMode,
        titleBarHeight: 44,
        available: () => has("window") && runtime.windowAvailable(),
        detach: () => {
          need("window");
          runtime.setWindowMode(li.key, "window");
        },
        dock: () => {
          need("window");
          runtime.setWindowMode(li.key, "docked");
        },
        toggle: () => {
          need("window");
          runtime.setWindowMode(li.key, li.windowMode() === "window" ? "docked" : "window");
        },
        focus: () => {
          need("window");
          runtime.focusWindow(li.key);
        },
        setTitleBarSlot: (renderer) => {
          li.titleBarSlot.set(renderer);
          li.titleBarSlotRev.update((n) => n + 1);
          const off = () => {
            if (li.titleBarSlot() === renderer) {
              li.titleBarSlot.set(null);
              li.titleBarSlotRev.update((n) => n + 1);
            }
          };
          li.dispose.push(off);
          return off;
        },
        onChange: (l) => {
          li.windowListeners.add(l);
          const off = () => {
            li.windowListeners.delete(l);
          };
          li.dispose.push(off);
          return off;
        },
      },
      agents: createAgentsApi({
        pluginId: li.pluginId,
        backend: () => runtime.opts.agents ?? null,
        need: () => need("agents"),
        track: (session) => {
          li.agentSessions.add(session);
          return () => {
            li.agentSessions.delete(session);
          };
        },
        trackCleanup: (off) => {
          li.dispose.push(off);
        },
      }),
      skills: createSkillsApi({
        backend: () => runtime.opts.skills ?? null,
        need: () => need("skills"),
        trackCleanup: (off) => {
          li.dispose.push(off);
        },
      }),
      requestPersist: () => {
        if (!has("storage")) return;
        if (li.persistTimer) clearTimeout(li.persistTimer);
        li.persistTimer = setTimeout(() => {
          li.persistTimer = null;
          void runtime.persistNow(li);
        }, runtime.opts.persistDebounceMs ?? 1200);
      },
      log: (level, message) => runtime.pushLog(li, level, message),
    };
    return hostApi;
  }
}
