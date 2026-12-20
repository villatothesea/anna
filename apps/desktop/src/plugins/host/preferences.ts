/**
 * Host-owned plugin preferences: which plugins are enabled, and each plugin's declared
 * settings values (Settings → 插件). Global (not per workspace), kv-backed, reactive.
 */
import { signal, type Accessor } from "nsh";
import {
  coercePluginSetting,
  DEFAULT_PLUGIN_OPEN_MODE,
  normalizePluginOpenMode,
  normalizePluginSettings,
  normalizePluginShortcut,
  type AnnaPluginManifest,
  type PluginDefaultOpenMode,
  type PluginJsonPrimitive,
  type PluginSettingsValues,
} from "../../../../../packages/shared/src/plugin-protocol";
import type { KvBackend } from "./services";

export const PLUGIN_ENABLED_KEY = "anna.plugin/v1/__host__/enabled";
export const PLUGIN_OPEN_MODE_KEY = "anna.plugin/v1/__host__/openMode";
export const PLUGIN_SHORTCUTS_KEY = "anna.plugin/v1/__host__/shortcuts";
export function pluginSettingsKey(pluginId: string): string {
  return `anna.plugin/v1/__host__/settings/${pluginId}`;
}

export class PluginPreferences {
  private readonly enabledMap = signal<Record<string, boolean>>({});
  private readonly openModeMap = signal<Record<string, PluginDefaultOpenMode>>({});
  private readonly shortcutMap = signal<Record<string, string | null>>({});
  private readonly settingsMap = signal<Record<string, Record<string, unknown>>>({});
  private readonly listeners = new Map<string, Set<(values: PluginSettingsValues, changedKey: string) => void>>();
  private readonly kv: KvBackend;
  private hydrated: Promise<void> | null = null;

  constructor(kv: KvBackend) {
    this.kv = kv;
  }

  /** Loads persisted preferences once (safe to call repeatedly). */
  hydrate(pluginIds: readonly string[] = []): Promise<void> {
    if (!this.hydrated) {
      this.hydrated = (async () => {
        try {
          const raw = await this.kv.getItem(PLUGIN_ENABLED_KEY);
          const parsed = raw ? (JSON.parse(raw) as unknown) : null;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            const clean: Record<string, boolean> = {};
            for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) if (typeof v === "boolean") clean[k] = v;
            this.enabledMap.update((cur) => ({ ...clean, ...cur }));
          }
        } catch {
          // corrupt -> defaults
        }
        try {
          const raw = await this.kv.getItem(PLUGIN_OPEN_MODE_KEY);
          const parsed = raw ? (JSON.parse(raw) as unknown) : null;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            const clean: Record<string, PluginDefaultOpenMode> = {};
            for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
              if (v === "docked" || v === "window") clean[k] = v;
            }
            this.openModeMap.update((cur) => ({ ...clean, ...cur }));
          }
        } catch {
          // corrupt -> defaults
        }
        try {
          const raw = await this.kv.getItem(PLUGIN_SHORTCUTS_KEY);
          const parsed = raw ? (JSON.parse(raw) as unknown) : null;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            const clean: Record<string, string | null> = {};
            for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
              if (v === null || v === "") {
                clean[k] = null;
              } else if (typeof v === "string") {
                const canonical = normalizePluginShortcut(v);
                if (canonical) clean[k] = canonical;
              }
            }
            this.shortcutMap.update((cur) => ({ ...clean, ...cur }));
          }
        } catch {
          // corrupt -> defaults
        }
      })();
    }
    return this.hydrated.then(() => Promise.all(pluginIds.map((id) => this.loadSettings(id)))).then(() => {});
  }

  /** Enabled unless the user turned it off (new plugins start enabled). */
  isEnabled(pluginId: string): boolean {
    return this.enabledMap()[pluginId] !== false;
  }

  readonly enabled: Accessor<Record<string, boolean>> = () => this.enabledMap();

  async setEnabled(pluginId: string, enabled: boolean): Promise<void> {
    this.enabledMap.update((cur) => ({ ...cur, [pluginId]: enabled }));
    await this.kv.setItem(PLUGIN_ENABLED_KEY, JSON.stringify(this.enabledMap()));
  }

  /** Default open mode for a plugin (`docked` = right sidebar by default). */
  defaultOpenMode(pluginId: string): PluginDefaultOpenMode {
    return this.openModeMap()[pluginId] ?? DEFAULT_PLUGIN_OPEN_MODE;
  }

  readonly openModes: Accessor<Record<string, PluginDefaultOpenMode>> = () => this.openModeMap();

  async setDefaultOpenMode(pluginId: string, mode: PluginDefaultOpenMode): Promise<PluginDefaultOpenMode> {
    const normalized = normalizePluginOpenMode(mode);
    this.openModeMap.update((cur) => ({ ...cur, [pluginId]: normalized }));
    await this.kv.setItem(PLUGIN_OPEN_MODE_KEY, JSON.stringify(this.openModeMap()));
    return normalized;
  }

  /** Reactive map of user shortcut overrides (`null` = explicitly cleared; absent = inherit manifest default). */
  readonly shortcuts: Accessor<Record<string, string | null>> = () => this.shortcutMap();

  shortcutOverride(pluginId: string): string | null | undefined {
    const map = this.shortcutMap();
    return Object.prototype.hasOwnProperty.call(map, pluginId) ? map[pluginId] : undefined;
  }

  /**
   * Persists a shortcut override:
   * - `string`: custom canonical shortcut
   * - `null`: explicitly cleared (suppresses `manifest.defaultShortcut`)
   * - `undefined`: removes override so `manifest.defaultShortcut` applies again
   */
  async setShortcutOverride(pluginId: string, shortcut: string | null | undefined): Promise<void> {
    if (shortcut === undefined) {
      if (pluginId in this.shortcutMap()) {
        this.shortcutMap.update((cur) => {
          const next = { ...cur };
          delete next[pluginId];
          return next;
        });
        await this.kv.setItem(PLUGIN_SHORTCUTS_KEY, JSON.stringify(this.shortcutMap()));
      }
      return;
    }
    const nextVal = shortcut === null ? null : normalizePluginShortcut(shortcut);
    if (shortcut !== null && !nextVal) {
      throw new Error(`invalid plugin shortcut '${shortcut}'`);
    }
    this.shortcutMap.update((cur) => ({ ...cur, [pluginId]: nextVal }));
    await this.kv.setItem(PLUGIN_SHORTCUTS_KEY, JSON.stringify(this.shortcutMap()));
  }

  /** Reactive, normalized settings values of a plugin (defaults filled in). */
  values(manifest: AnnaPluginManifest): PluginSettingsValues {
    return normalizePluginSettings(manifest.settings, this.settingsMap()[manifest.id]);
  }

  async setValue(manifest: AnnaPluginManifest, key: string, value: unknown): Promise<PluginJsonPrimitive> {
    const schema = manifest.settings?.find((s) => s.key === key);
    if (!schema) throw new Error(`plugin '${manifest.id}' declares no setting '${key}'`);
    const coerced = coercePluginSetting(schema, value);
    this.settingsMap.update((cur) => ({ ...cur, [manifest.id]: { ...(cur[manifest.id] ?? {}), [key]: coerced } }));
    await this.kv.setItem(pluginSettingsKey(manifest.id), JSON.stringify(this.settingsMap()[manifest.id]));
    const values = this.values(manifest);
    for (const l of [...(this.listeners.get(manifest.id) ?? [])]) {
      try {
        l(values, key);
      } catch (err) {
        console.warn(`[plugin:${manifest.id}] settings listener threw`, err);
      }
    }
    return coerced;
  }

  async resetValues(manifest: AnnaPluginManifest): Promise<void> {
    this.settingsMap.update((cur) => {
      const next = { ...cur };
      delete next[manifest.id];
      return next;
    });
    if (manifest.id in this.openModeMap()) {
      this.openModeMap.update((cur) => {
        const next = { ...cur };
        delete next[manifest.id];
        return next;
      });
      await this.kv.setItem(PLUGIN_OPEN_MODE_KEY, JSON.stringify(this.openModeMap()));
    }
    if (manifest.id in this.shortcutMap()) {
      this.shortcutMap.update((cur) => {
        const next = { ...cur };
        delete next[manifest.id];
        return next;
      });
      await this.kv.setItem(PLUGIN_SHORTCUTS_KEY, JSON.stringify(this.shortcutMap()));
    }
    await this.kv.removeItem(pluginSettingsKey(manifest.id));
    const values = this.values(manifest);
    for (const l of [...(this.listeners.get(manifest.id) ?? [])]) l(values, "*");
  }

  onChange(pluginId: string, listener: (values: PluginSettingsValues, changedKey: string) => void): () => void {
    let set = this.listeners.get(pluginId);
    if (!set) {
      set = new Set();
      this.listeners.set(pluginId, set);
    }
    set.add(listener);
    return () => set!.delete(listener);
  }

  /** Drops a plugin's preferences (uninstall). */
  async forget(pluginId: string): Promise<void> {
    this.enabledMap.update((cur) => {
      const next = { ...cur };
      delete next[pluginId];
      return next;
    });
    this.openModeMap.update((cur) => {
      const next = { ...cur };
      delete next[pluginId];
      return next;
    });
    this.shortcutMap.update((cur) => {
      const next = { ...cur };
      delete next[pluginId];
      return next;
    });
    this.settingsMap.update((cur) => {
      const next = { ...cur };
      delete next[pluginId];
      return next;
    });
    await this.kv.setItem(PLUGIN_ENABLED_KEY, JSON.stringify(this.enabledMap()));
    await this.kv.setItem(PLUGIN_OPEN_MODE_KEY, JSON.stringify(this.openModeMap()));
    await this.kv.setItem(PLUGIN_SHORTCUTS_KEY, JSON.stringify(this.shortcutMap()));
    await this.kv.removeItem(pluginSettingsKey(pluginId));
  }

  private async loadSettings(pluginId: string): Promise<void> {
    if (this.settingsMap()[pluginId]) return;
    try {
      const raw = await this.kv.getItem(pluginSettingsKey(pluginId));
      if (!raw) return;
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        this.settingsMap.update((cur) => (cur[pluginId] ? cur : { ...cur, [pluginId]: parsed as Record<string, unknown> }));
      }
    } catch {
      // corrupt -> defaults
    }
  }
}
