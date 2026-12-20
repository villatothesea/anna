/**
 * Plugin management for Settings → 插件 & global `.annaplugin` install flows:
 * - Enable / disable (persisted via daemon `registry.json` + local prefs)
 * - `.annaplugin` package inspection & confirmation modal state (drag-drop / picker / double-click)
 * - Atomic install / upgrade-in-place / uninstall under `~/.anna/plugins/<pluginId>/`
 * - Windows HKCU `.annaplugin` file association status & repair
 * - Legacy folder-file install kept for protocol unit test compatibility
 */
import { signal, type Accessor } from "nsh";
import {
  findPluginShortcutConflict,
  isAnnaPluginFileName,
  resolveEffectivePluginShortcuts,
  validatePluginManifest,
  validatePluginShortcut,
  type AnnaPluginManifest,
  type InstalledPluginPackageDTO,
  type PluginDefaultOpenMode,
  type PluginFileAssociationStatusDTO,
  type PluginPackageCheckUpdatesResult,
  type PluginPackageInspectResult,
  type PluginPackageInstallResult,
  type PluginPackageUpdateInfoDTO,
  type PluginSettingsValues,
  type PluginShortcutValidationReason,
  type ResolvedPluginShortcut,
} from "../../../../../packages/shared/src/plugin-protocol";
import { stripFileUriPath } from "../../client/localFs";
import type { PluginPackageBackend, PluginPackageSourceInput } from "../../client/pluginPackageBridge";
import { PluginHostError } from "../sdk/types";
import type { PluginPreferences } from "./preferences";
import { PLUGIN_MANIFEST_FILE, type PluginRegistry, type RegisteredPlugin } from "./registry";
import { pluginInstanceKey, type PluginRuntime } from "./runtime";
import { bytesToBase64, joinPath, sanitizeFileName, type PluginHostServices } from "./services";

export type PluginInstallResult = { ok: true; id: string; replaced: boolean } | { ok: false; errors: string[] };

export type PluginUpdateOutcome =
  | {
      status: "updated";
      plugin: InstalledPluginPackageDTO;
      previousVersion?: string;
      reloaded: boolean;
      origin: "auto";
    }
  | { status: "up_to_date"; version: string }
  | { status: "error"; errors: string[] };

export interface PendingPluginInstall {
  source: PluginPackageSourceInput;
  result: PluginPackageInspectResult;
  installing: boolean;
  installError?: string;
}

export type PluginShortcutSetResult =
  | { ok: true; shortcut: string | null }
  | { ok: false; reason: Exclude<PluginShortcutValidationReason, "empty"> | "conflict"; conflictPluginId?: string };

export interface DroppedFilePayload {
  uris?: string[];
  files?: Array<{ file: File | null; name: string; type?: string; size?: number; status?: string }>;
}

export class PluginManager {
  private readonly registry: PluginRegistry;
  private readonly runtime: PluginRuntime;
  private readonly prefs: PluginPreferences;
  private readonly services: PluginHostServices;
  private readonly packages?: PluginPackageBackend;
  private readonly pendingInstallSig = signal<PendingPluginInstall | null>(null);
  private readonly assocStatusSig = signal<PluginFileAssociationStatusDTO | null>(null);
  private readonly pluginUpdatesSig = signal<Record<string, PluginPackageUpdateInfoDTO>>({});
  private readonly checkingUpdatesSig = signal(false);
  private readonly recordingShortcutSig = signal(false);
  private readonly lastInstallNoticeSig = signal<{
    ok: boolean;
    kind?: "install" | "update";
    id?: string;
    name?: string;
    version?: string;
    replaced?: boolean;
    text: string;
    at: number;
  } | null>(null);

  constructor(deps: {
    registry: PluginRegistry;
    runtime: PluginRuntime;
    prefs: PluginPreferences;
    services: PluginHostServices;
    packages?: PluginPackageBackend;
  }) {
    this.registry = deps.registry;
    this.runtime = deps.runtime;
    this.prefs = deps.prefs;
    this.services = deps.services;
    this.packages = deps.packages;
  }

  /** Every registered plugin (Settings list). */
  readonly all: Accessor<RegisteredPlugin[]> = () => this.registry.list();

  /** Registered and enabled plugins, in registration order (TopBar slots, launcher). */
  readonly enabledPlugins: Accessor<RegisteredPlugin[]> = () => {
    this.prefs.enabled(); // track
    return this.registry.list().filter((e) => this.prefs.isEnabled(e.manifest.id));
  };

  /** Pending `.annaplugin` inspection shown in the Install / Upgrade Confirmation Modal. */
  readonly pendingInstall: Accessor<PendingPluginInstall | null> = () => this.pendingInstallSig();

  /** Current Windows `.annaplugin` HKCU file association status (null until queried). */
  readonly associationStatus: Accessor<PluginFileAssociationStatusDTO | null> = () => this.assocStatusSig();

  /** Latest install / upgrade / uninstall notification for Settings → 插件 banner. */
  readonly lastInstallNotice = () => this.lastInstallNoticeSig();

  /** Reactive map of local `.annaplugin` update detection results keyed by `pluginId`. */
  readonly pluginUpdates: Accessor<Record<string, PluginPackageUpdateInfoDTO>> = () => this.pluginUpdatesSig();

  /** Whether an update check is currently running. */
  readonly checkingUpdates: Accessor<boolean> = () => this.checkingUpdatesSig();

  /** Count of installed plugins with a detected local `.annaplugin` update. */
  readonly availableUpdateCount: Accessor<number> = () =>
    Object.values(this.pluginUpdatesSig()).filter((u) => u.hasUpdate).length;

  updateInfo(id: string): PluginPackageUpdateInfoDTO | undefined {
    return this.pluginUpdatesSig()[id];
  }

  hasUpdate(id: string): boolean {
    return Boolean(this.pluginUpdatesSig()[id]?.hasUpdate);
  }

  isEnabled(id: string): boolean {
    return this.prefs.isEnabled(id);
  }

  /** Disabling persists and unmounts the plugin's live instances (their state is saved first). */
  async setEnabled(id: string, enabled: boolean): Promise<void> {
    const entry = this.registry.get(id);
    if (!entry) throw new PluginHostError("ERR_INVALID", `unknown plugin '${id}'`);
    if (entry.source === "directory" && this.packages?.available()) {
      await this.packages.setEnabled(id, enabled);
    }
    await this.prefs.setEnabled(id, enabled);
    if (!enabled) await this.runtime.closePlugin(id);
  }

  /** Reactive normalized settings values (`{}` for unknown plugins). */
  settingsValues(id: string): PluginSettingsValues {
    const entry = this.registry.get(id);
    return entry ? this.prefs.values(entry.manifest) : {};
  }

  async setSetting(id: string, key: string, value: unknown): Promise<void> {
    const entry = this.registry.get(id);
    if (!entry) throw new PluginHostError("ERR_INVALID", `unknown plugin '${id}'`);
    await this.prefs.setValue(entry.manifest, key, value);
  }

  async resetSettings(id: string): Promise<void> {
    const entry = this.registry.get(id);
    if (entry) await this.prefs.resetValues(entry.manifest);
  }

  /** Reactive default open mode (`docked` = right sidebar, `window` = independent window). */
  defaultOpenMode(id: string): PluginDefaultOpenMode {
    return this.prefs.defaultOpenMode(id);
  }

  async setDefaultOpenMode(id: string, mode: PluginDefaultOpenMode): Promise<void> {
    const entry = this.registry.get(id);
    if (!entry) throw new PluginHostError("ERR_INVALID", `unknown plugin '${id}'`);
    await this.prefs.setDefaultOpenMode(id, mode);
  }

  /** Whether any Settings → 插件 shortcut recorder is currently listening for a keystroke. */
  readonly isRecordingShortcut: Accessor<boolean> = () => this.recordingShortcutSig();

  setRecordingShortcut(recording: boolean): void {
    this.recordingShortcutSig.set(recording);
  }

  /** Reactive map of effective plugin shortcuts (user overrides + non-conflicting manifest defaults). */
  readonly resolvedShortcuts: Accessor<Record<string, ResolvedPluginShortcut>> = () => {
    const list = this.registry.list();
    this.prefs.enabled();
    const overrides = this.prefs.shortcuts();
    return resolveEffectivePluginShortcuts(
      list.map((e) => ({
        id: e.manifest.id,
        enabled: this.prefs.isEnabled(e.manifest.id),
        defaultShortcut: e.manifest.defaultShortcut,
      })),
      overrides,
    );
  };

  /** Effective resolved shortcut metadata for a single plugin. */
  shortcutOf(id: string): ResolvedPluginShortcut {
    return this.resolvedShortcuts()[id] ?? { shortcut: null, source: "none" };
  }

  /**
   * Validates, checks for conflicts against all other registered plugins, and persists a
   * plugin's custom shortcut (`null` clears it cleanly, suppressing `manifest.defaultShortcut`).
   */
  async setShortcut(id: string, rawShortcut: string | null): Promise<PluginShortcutSetResult> {
    const entry = this.registry.get(id);
    if (!entry) throw new PluginHostError("ERR_INVALID", `unknown plugin '${id}'`);
    if (rawShortcut === null || rawShortcut.trim() === "") {
      await this.prefs.setShortcutOverride(id, null);
      return { ok: true, shortcut: null };
    }
    const validated = validatePluginShortcut(rawShortcut);
    if (!validated.ok) {
      return {
        ok: false,
        reason: validated.reason === "empty" ? "invalid_key" : validated.reason,
      };
    }
    const entries = this.registry.list().map((e) => ({
      id: e.manifest.id,
      enabled: this.prefs.isEnabled(e.manifest.id),
      defaultShortcut: e.manifest.defaultShortcut,
    }));
    const conflict = findPluginShortcutConflict(id, validated.canonical, entries, this.prefs.shortcuts());
    if (conflict) {
      return { ok: false, reason: "conflict", conflictPluginId: conflict.conflictPluginId };
    }
    await this.prefs.setShortcutOverride(id, validated.canonical);
    return { ok: true, shortcut: validated.canonical };
  }

  /**
   * Global-in-app shortcut launcher: immediately opens or brings to front the plugin's
   * independent desktop window (reusing/focusing any already open window without duplicates),
   * falling back to the right sidebar only when desktop windows are unavailable.
   */
  async launchPluginFromShortcut(
    id: string,
    opts: {
      workspaceId: string;
      openInSidebar: () => void;
    },
  ): Promise<"window" | "docked" | "ignored"> {
    const entry = this.registry.get(id);
    if (!entry || !this.isEnabled(id)) return "ignored";
    const openWin = this.runtime
      .instances()
      .find((li) => li.pluginId === id && li.windowMode() === "window");
    if (openWin) {
      this.runtime.focusWindow(openWin.key);
      return "window";
    }
    if (this.runtime.windowAvailable()) {
      const opened = await this.runtime.openInWindow(id, opts.workspaceId);
      if (opened) return "window";
    }
    opts.openInSidebar();
    return "docked";
  }

  /** Whether any live instance of `id` is currently open in an independent desktop window. */
  hasOpenWindow(id: string): boolean {
    return this.runtime.instances().some((li) => li.pluginId === id && li.windowMode() === "window");
  }

  /**
   * Unified plugin open router used by every UI entry point (Settings Open button, TopBar slot,
   * right-pane PluginLauncher). Respects the plugin's `defaultOpenMode` preference (`docked` vs
   * `window`), focuses/reuses an existing independent window without spawning duplicates, and
   * falls back to the right sidebar if desktop windows are unavailable or mount fails.
   */
  async launchPlugin(
    id: string,
    opts: {
      workspaceId: string;
      openInSidebar: () => void;
      toggleInSidebar?: () => void;
      isActiveDockedInSidebar?: boolean;
    },
  ): Promise<PluginDefaultOpenMode> {
    const mode = this.defaultOpenMode(id);
    if (mode === "window" && this.runtime.windowAvailable()) {
      if (opts.toggleInSidebar && opts.isActiveDockedInSidebar) {
        const li = this.runtime.getInstance(pluginInstanceKey(id, opts.workspaceId));
        if (li && li.windowMode() !== "window") {
          opts.toggleInSidebar();
          return "docked";
        }
      }
      const opened = await this.runtime.openInWindow(id, opts.workspaceId);
      if (opened) return "window";
    }
    if (opts.toggleInSidebar) opts.toggleInSidebar();
    else opts.openInSidebar();
    return "docked";
  }

  /** Applies an authoritative daemon package snapshot into the registry & enabled preferences. */
  async applyInstalledPackages(packages: readonly InstalledPluginPackageDTO[]): Promise<{ added: string[]; removed: string[] }> {
    // Close any live instances whose installed revision changed externally so stale modules never linger.
    for (const pkg of packages) {
      const prev = this.registry.get(pkg.id);
      if (prev && prev.revision && prev.revision !== pkg.revision) {
        await this.runtime.closePlugin(pkg.id);
      }
    }
    const res = this.registry.syncInstalledPackages(packages);
    for (const removedId of res.removed) {
      await this.runtime.closePlugin(removedId);
    }
    if (res.removed.length > 0) {
      this.pluginUpdatesSig.update((cur) => {
        const next = { ...cur };
        for (const removedId of res.removed) delete next[removedId];
        return next;
      });
    }
    for (const pkg of packages) {
      if (this.prefs.isEnabled(pkg.id) !== pkg.enabled) {
        await this.prefs.setEnabled(pkg.id, pkg.enabled);
        if (!pkg.enabled) await this.runtime.closePlugin(pkg.id);
      }
    }
    await this.prefs.hydrate(packages.map((p) => p.id));
    return res;
  }

  private updatesLastCheckedAt = 0;
  private assocLastFetchedAt = 0;

  /**
   * Checks local `.annaplugin` files (recorded `sourcePath` and ANNA project artifact paths) by
   * SHA-256 to mark installed plugins with available updates. Never mutates user data or disk.
   * Pass `{ staleTimeMs: 30_000 }` on passive mount hooks for SWR deduplication.
   */
  async checkUpdates(
    pluginId?: string,
    options?: { force?: boolean; staleTimeMs?: number },
  ): Promise<PluginPackageCheckUpdatesResult> {
    if (!this.packages?.available()) {
      return { checkedAt: Date.now(), updates: [] };
    }
    const ttl = options?.staleTimeMs ?? 0;
    if (
      !pluginId &&
      !options?.force &&
      ttl > 0 &&
      this.updatesLastCheckedAt > 0 &&
      Date.now() - this.updatesLastCheckedAt < ttl
    ) {
      return {
        checkedAt: this.updatesLastCheckedAt,
        updates: Object.values(this.pluginUpdatesSig()),
      };
    }
    const silentPassiveCheck = !pluginId && !options?.force && ttl > 0;
    if (!silentPassiveCheck) {
      this.checkingUpdatesSig.set(true);
    }
    try {
      const res = await this.packages.checkUpdates(pluginId);
      if (pluginId) {
        this.pluginUpdatesSig.update((cur) => {
          const next = { ...cur };
          const item = res.updates.find((u) => u.pluginId === pluginId);
          if (item) next[pluginId] = item;
          else delete next[pluginId];
          return next;
        });
      } else {
        const next: Record<string, PluginPackageUpdateInfoDTO> = {};
        for (const item of res.updates) next[item.pluginId] = item;
        if (Object.keys(this.pluginUpdatesSig()).length > 0 || Object.keys(next).length > 0) {
          this.pluginUpdatesSig.set(next);
        }
        this.updatesLastCheckedAt = Date.now();
      }
      return res;
    } finally {
      if (!silentPassiveCheck) {
        this.checkingUpdatesSig.set(false);
      }
    }
  }

  async rescan(): Promise<{ added: string[]; rejected: Array<{ folder: string; errors: string[] }> }> {
    if (this.packages?.available()) {
      const listRes = await this.packages.list();
      const synced = await this.applyInstalledPackages(listRes.plugins);
      if (listRes.pendingInstallPaths.length > 0) {
        const firstPending = listRes.pendingInstallPaths[listRes.pendingInstallPaths.length - 1];
        if (firstPending) {
          void this.requestInstallInspection({ filePath: firstPending });
        }
      }
      return { added: synced.added, rejected: [] };
    }
    const res = await this.registry.discoverDirectory(await this.services.files.externalPluginsRoot(), this.services.files);
    await this.prefs.hydrate(res.added);
    return res;
  }

  /** Inspects a `.annaplugin` source without installing yet, and opens the confirmation modal. */
  async requestInstallInspection(source: PluginPackageSourceInput): Promise<PluginPackageInspectResult> {
    let result: PluginPackageInspectResult;
    if (this.packages?.available()) {
      result = await this.packages.inspect(source);
    } else {
      result = {
        ok: false,
        code: "ERR_IO",
        errors: ["未连接到 ANNA Daemon，无法解析 .annaplugin 插件包"],
        fileName: source.fileName ?? source.filePath?.split(/[\\/]/).pop(),
      };
    }
    this.pendingInstallSig.set({ source, result, installing: false });
    return result;
  }

  /** Closes the Install / Upgrade Confirmation Modal without installing. */
  dismissPendingInstall(): void {
    this.pendingInstallSig.set(null);
  }

  /** Confirms and executes the currently inspected `.annaplugin` installation / upgrade. */
  async confirmPendingInstall(): Promise<PluginPackageInstallResult | null> {
    const current = this.pendingInstallSig();
    if (!current || !current.result.ok || current.installing) return null;
    this.pendingInstallSig.set({ ...current, installing: true, installError: undefined });
    const res = await this.installPackage(current.source);
    if (res.ok) {
      this.pendingInstallSig.set(null);
      this.lastInstallNoticeSig.set({
        ok: true,
        kind: res.replaced ? "update" : "install",
        id: res.plugin.id,
        name: res.plugin.manifest.name,
        version: res.plugin.manifest.version,
        replaced: res.replaced,
        text: `${res.plugin.manifest.name} (${res.plugin.id}) v${res.plugin.manifest.version}`,
        at: Date.now(),
      });
    } else {
      this.pendingInstallSig.set({
        ...current,
        installing: false,
        installError: res.errors.join("; "),
      });
    }
    return res;
  }

  /** Directly validates & installs (or hot-updates) a `.annaplugin` archive via daemon (`~/.anna/plugins/<id>/`). */
  async installPackage(source: PluginPackageSourceInput): Promise<PluginPackageInstallResult> {
    if (!this.packages?.available()) {
      return {
        ok: false,
        code: "ERR_IO",
        errors: ["未连接到 ANNA Daemon，无法安装 .annaplugin 插件包"],
      };
    }
    // Pre-inspect to validate ID & close any live instance cleanly (persisting state first) before overwriting files
    const preview = await this.packages.inspect(source);
    if (!preview.ok) {
      return { ok: false, code: preview.code, errors: preview.errors };
    }
    if (source.expectedPluginId && preview.manifest.id !== source.expectedPluginId) {
      return {
        ok: false,
        code: "ERR_INVALID_MANIFEST",
        errors: [`插件包 ID（${preview.manifest.id}）与当前插件（${source.expectedPluginId}）不匹配`],
      };
    }
    const existing = this.registry.get(preview.manifest.id);
    if (existing?.source === "builtin") {
      return {
        ok: false,
        code: "ERR_INVALID_MANIFEST",
        errors: [`'${preview.manifest.id}' 与内置插件 ID 冲突`],
      };
    }
    if (existing) {
      await this.runtime.closePlugin(preview.manifest.id);
    }

    const res = await this.packages.install(source);
    if (res.ok) {
      const listRes = await this.packages.list();
      await this.applyInstalledPackages(listRes.plugins);
      // Clear stale update flag immediately for this plugin
      this.pluginUpdatesSig.update((cur) => {
        const next = { ...cur };
        const prevInfo = next[res.plugin.id];
        if (prevInfo) {
          next[res.plugin.id] = {
            ...prevInfo,
            installedVersion: res.plugin.manifest.version,
            ...(res.plugin.sourceSha256 ? { installedSha256: res.plugin.sourceSha256 } : {}),
            hasUpdate: false,
            ...(res.plugin.sourcePath ? { candidatePath: res.plugin.sourcePath } : {}),
            ...(res.plugin.sourceSha256 ? { candidateSha256: res.plugin.sourceSha256 } : {}),
            candidateVersion: res.plugin.manifest.version,
          };
        }
        return next;
      });
      // Hot-reload new revision module immediately when external loader is installed, preserving all prefs & state.
      // Never auto-open or reopen any plugin window after install/update — user clicks "Open" explicitly when needed.
      if (res.plugin.enabled && this.registry.hasExternalLoader()) {
        try {
          await this.registry.resolve(res.plugin.id);
        } catch (err) {
          console.warn(`[plugins] hot-reload for '${res.plugin.id}' deferred:`, err);
        }
      }
    }
    return res;
  }

  /**
   * Detection-based one-click update for an installed `.annaplugin` package:
   * 1. Always checks the recorded `sourcePath` / local project artifact SHA-256 first.
   * 2. If a newer package is detected, overwrites & hot-reloads in place (never auto-opening any window).
   * 3. If no update is detected, returns `{ status: "up_to_date" }` directly without opening a file picker
   *    (manual package import stays on the top-bar Install entry).
   * Never touches user settings, persisted plugin KV state, or workspace project files.
   */
  async updatePlugin(pluginId: string): Promise<PluginUpdateOutcome> {
    const entry = this.registry.get(pluginId);
    if (!entry) {
      return { status: "error", errors: [`unknown plugin '${pluginId}'`] };
    }
    if (entry.source === "builtin") {
      return { status: "error", errors: [`内置插件 '${pluginId}' 无法通过 .annaplugin 单独更新`] };
    }
    if (!this.packages?.available()) {
      return { status: "error", errors: ["未连接到 ANNA Daemon，无法更新插件包"] };
    }

    // Always perform a fresh SHA-256 detection check against sourcePath / local artifacts first
    await this.checkUpdates(pluginId);
    const info = this.pluginUpdatesSig()[pluginId];

    if (!info?.hasUpdate || !info.candidatePath) {
      return { status: "up_to_date", version: entry.manifest.version };
    }

    const source: PluginPackageSourceInput = {
      filePath: info.candidatePath,
      fileName: info.candidateFileName ?? info.candidatePath.split(/[\\/]/).pop(),
      expectedPluginId: pluginId,
    };

    const res = await this.installPackage(source);
    if (!res.ok) {
      return { status: "error", errors: res.errors };
    }

    const reloaded = this.registry.get(pluginId)?.status === "ready";
    void this.checkUpdates(pluginId).catch(() => {});
    return {
      status: "updated",
      plugin: res.plugin,
      previousVersion: res.previousVersion,
      reloaded,
      origin: "auto",
    };
  }

  /** Opens the native file picker for `.annaplugin` and triggers the confirmation modal (`null` on cancel). */
  async pickPackageForInstall(): Promise<PluginPackageInspectResult | null> {
    const picked = await this.services.picker.pickPackageFile();
    if (!picked) return null;
    const zipBase64 = bytesToBase64(picked.bytes);
    return this.requestInstallInspection({ fileName: picked.name, zipBase64 });
  }

  /**
   * Inspects OS drag-and-drop payload for `.annaplugin` packages.
   * Returns `true` if a `.annaplugin` file was found and routed to the install confirmation modal.
   */
  async handleDroppedFiles(payload: DroppedFilePayload): Promise<boolean> {
    const uris = payload.uris ?? [];
    for (const uri of uris) {
      const localPath = stripFileUriPath(uri).trim();
      if (localPath && isAnnaPluginFileName(localPath)) {
        await this.requestInstallInspection({
          filePath: localPath,
          fileName: localPath.split(/[\\/]/).pop(),
        });
        return true;
      }
    }
    const files = payload.files ?? [];
    for (const f of files) {
      if (f && isAnnaPluginFileName(f.name) && f.file) {
        const bytes = new Uint8Array(await f.file.arrayBuffer());
        await this.requestInstallInspection({
          fileName: f.name,
          zipBase64: bytesToBase64(bytes),
        });
        return true;
      }
    }
    return false;
  }

  /** Queries Windows `.annaplugin` HKCU file association status (optional SWR via `staleTimeMs`). */
  async refreshAssociationStatus(
    exePath?: string,
    options?: { force?: boolean; staleTimeMs?: number },
  ): Promise<PluginFileAssociationStatusDTO | null> {
    if (!this.packages?.available()) return null;
    const ttl = options?.staleTimeMs ?? 0;
    if (
      !exePath &&
      !options?.force &&
      ttl > 0 &&
      this.assocLastFetchedAt > 0 &&
      Date.now() - this.assocLastFetchedAt < ttl
    ) {
      return this.assocStatusSig();
    }
    const st = await this.packages.getAssociationStatus(exePath);
    this.assocStatusSig.set(st);
    this.assocLastFetchedAt = Date.now();
    return st;
  }

  /** Ensures Windows `.annaplugin` HKCU file association points to `ANNA.exe --install-plugin "%1"`. */
  async ensureFileAssociation(exePath?: string): Promise<PluginFileAssociationStatusDTO | null> {
    if (!this.packages?.available()) return null;
    const st = await this.packages.ensureFileAssociation(exePath);
    this.assocStatusSig.set(st);
    this.assocLastFetchedAt = Date.now();
    return st;
  }

  /**
   * Legacy folder-file install (kept for in-memory protocol tests): picks `anna-plugin.json` + module
   * files and writes them to `<externalPluginsRoot>/<id>/`.
   */
  async installFromFiles(files: Array<{ name: string; text: string }>): Promise<PluginInstallResult> {
    const manifests = files.filter((f) => f.name.toLowerCase() === PLUGIN_MANIFEST_FILE);
    if (manifests.length !== 1) return { ok: false, errors: [`pick exactly one ${PLUGIN_MANIFEST_FILE} (with its module files)`] };
    let parsed: unknown;
    try {
      parsed = JSON.parse(manifests[0].text);
    } catch {
      return { ok: false, errors: [`${PLUGIN_MANIFEST_FILE} is not valid JSON`] };
    }
    const v = validatePluginManifest(parsed, { requireHostApp: true });
    if (!v.ok) return { ok: false, errors: v.errors };
    const manifest: AnnaPluginManifest = v.manifest;
    if (manifest.entry.kind !== "directory") return { ok: false, errors: ["entry.kind must be 'directory' for installed plugins"] };
    const existing = this.registry.get(manifest.id);
    if (existing?.source === "builtin") return { ok: false, errors: [`'${manifest.id}' is a builtin plugin id`] };
    const moduleName = manifest.entry.module.split(/[\\/]/).pop() ?? "";
    if (!files.some((f) => f.name === moduleName)) {
      return { ok: false, errors: [`entry module '${manifest.entry.module}' was not among the picked files`] };
    }

    const root = await this.services.files.externalPluginsRoot();
    const dir = joinPath(root, sanitizeFileName(manifest.id));
    if (existing) await this.uninstall(manifest.id, { keepPreferences: true });
    await this.services.files.mkdirp(dir);
    for (const f of files) {
      const target = f === manifests[0] ? PLUGIN_MANIFEST_FILE : f.name === moduleName ? manifest.entry.module : sanitizeFileName(f.name);
      const path = joinPath(dir, ...target.split(/[\\/]/).map((seg) => sanitizeFileName(seg)));
      const parent = path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")));
      if (parent && parent !== dir) await this.services.files.mkdirp(parent);
      await this.services.files.writeText(path, f.text);
    }
    const res = await this.rescan();
    if (!res.added.includes(manifest.id)) {
      const why = res.rejected.find((r) => r.folder === sanitizeFileName(manifest.id));
      return { ok: false, errors: why?.errors ?? ["installed folder was not picked up by discovery"] };
    }
    return { ok: true, id: manifest.id, replaced: Boolean(existing) };
  }

  /** Legacy picker-driven install (kept for backwards compatibility). */
  async installFromPicker(): Promise<PluginInstallResult | null> {
    const files = await this.services.picker.pickTextFiles(["json", "js", "mjs", "svg"]);
    if (files.length === 0) return null;
    return this.installFromFiles(files);
  }

  /** Removes an installed plugin package (its saved workspace projects/exports stay intact). */
  async uninstall(id: string, options?: { keepPreferences?: boolean }): Promise<void> {
    const entry = this.registry.get(id);
    if (!entry) return;
    if (entry.source === "builtin") throw new PluginHostError("ERR_INVALID", `builtin plugin '${id}' cannot be uninstalled (disable it instead)`);
    await this.runtime.closePlugin(id);
    if (this.packages?.available()) {
      await this.packages.uninstall(id);
    } else if (entry.directory) {
      await this.services.files.removeTree(entry.directory);
    }
    this.registry.unregister(id);
    if (!options?.keepPreferences) await this.prefs.forget(id);
  }
}
