import { signal, type Accessor } from "nsh";
import {
  validatePluginManifest,
  type AnnaPluginManifest,
  type InstalledPluginPackageDTO,
} from "../../../../../packages/shared/src/plugin-protocol";
import type { AnnaPlugin } from "../sdk/types";
import { PluginHostError } from "../sdk/types";
import { joinPath, type FileBackend } from "./services";

export const PLUGIN_MANIFEST_FILE = "anna-plugin.json";

export type RegisteredPluginStatus = "ready" | "unloaded" | "error";

export interface RegisteredPlugin {
  manifest: AnnaPluginManifest;
  source: "builtin" | "directory";
  /** Loaded definition (`null` for directory plugins not loaded yet). */
  plugin: AnnaPlugin | null;
  /** Plugin folder for `directory` plugins (`~/.anna/plugins/<id>`). */
  directory?: string;
  /** Package install revision (bumped on upgrade to invalidate QuickJS chunk cache). */
  revision?: string;
  /** Recorded local `.annaplugin` install/update source path (if known). */
  sourcePath?: string;
  /** Recorded SHA-256 digest of the installed `.annaplugin` package. */
  sourceSha256?: string;
  /** File name of the installed `.annaplugin` package. */
  sourceFileName?: string;
  status: RegisteredPluginStatus;
  error?: string;
}

/**
 * Executes an external plugin's `entry.module` and returns its definition. Backed in packaged
 * desktop builds by ANNA's native QuickJS chunk loader (`externalLoader.ts`).
 */
export type ExternalPluginLoader = (
  manifest: AnnaPluginManifest,
  directory: string,
  revision?: string,
) => Promise<AnnaPlugin>;

export class PluginRegistry {
  private readonly entries = signal<RegisteredPlugin[]>([]);
  private loader: ExternalPluginLoader | null = null;

  /** Reactive list in registration order (builtins first). */
  readonly list: Accessor<RegisteredPlugin[]> = () => this.entries();

  get(id: string): RegisteredPlugin | undefined {
    return this.entries().find((e) => e.manifest.id === id);
  }

  has(id: string): boolean {
    return this.get(id) !== undefined;
  }

  /** Registers a plugin compiled into the desktop bundle. Throws on invalid manifest / duplicate id. */
  registerBuiltin(plugin: AnnaPlugin): void {
    const v = validatePluginManifest(plugin.manifest);
    if (!v.ok) {
      throw new PluginHostError("ERR_INVALID", `plugin manifest invalid: ${v.errors.join("; ")}`);
    }
    if (plugin.manifest.entry.kind !== "builtin") {
      throw new PluginHostError("ERR_INVALID", `builtin plugin '${plugin.manifest.id}' must declare entry.kind = 'builtin'`);
    }
    if (this.has(plugin.manifest.id)) {
      throw new PluginHostError("ERR_INVALID", `plugin id '${plugin.manifest.id}' already registered`);
    }
    this.entries.update((list) => [...list, { manifest: plugin.manifest, source: "builtin", plugin, status: "ready" }]);
  }

  /** Removes a plugin (instances must be closed by the runtime first). */
  unregister(id: string): void {
    this.entries.update((list) => list.filter((e) => e.manifest.id !== id));
  }

  setExternalLoader(loader: ExternalPluginLoader | null): void {
    this.loader = loader;
  }

  hasExternalLoader(): boolean {
    return this.loader !== null;
  }

  /**
   * Scans `<root>/<folder>/anna-plugin.json` and registers valid directory plugins as
   * `unloaded`. Invalid manifests are reported, never registered. Builtins win on id clashes.
   */
  async discoverDirectory(root: string, files: Pick<FileBackend, "list" | "readText">): Promise<{ added: string[]; rejected: Array<{ folder: string; errors: string[] }> }> {
    const added: string[] = [];
    const rejected: Array<{ folder: string; errors: string[] }> = [];
    for (const folder of await files.list(root)) {
      const dir = joinPath(root, folder);
      let raw: string;
      try {
        raw = await files.readText(joinPath(dir, PLUGIN_MANIFEST_FILE));
      } catch {
        continue; // not a plugin folder
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        rejected.push({ folder, errors: ["anna-plugin.json is not valid JSON"] });
        continue;
      }
      const v = validatePluginManifest(parsed, { requireHostApp: true });
      if (!v.ok) {
        rejected.push({ folder, errors: v.errors });
        continue;
      }
      if (v.manifest.entry.kind !== "directory") {
        rejected.push({ folder, errors: ["entry.kind must be 'directory' for folder plugins"] });
        continue;
      }
      const existing = this.get(v.manifest.id);
      if (existing) {
        if (existing.source === "builtin") {
          rejected.push({ folder, errors: [`id '${v.manifest.id}' clashes with a builtin plugin`] });
          continue;
        }
        this.unregister(v.manifest.id); // refresh a previously discovered folder plugin
      }
      this.entries.update((list) => [
        ...list,
        {
          manifest: v.manifest,
          source: "directory",
          plugin: null,
          directory: dir,
          revision: `${v.manifest.version}-disk`,
          status: "unloaded",
        },
      ]);
      added.push(v.manifest.id);
    }
    return { added, rejected };
  }

  /**
   * Synchronizes all directory-installed `.annaplugin` packages reported by the daemon
   * (`~/.anna/plugins/<id>/`). Preserves builtins and keeps already-loaded plugin modules when
   * their `revision` is unchanged; bumped revisions drop the cached module so upgrades load fresh.
   */
  syncInstalledPackages(packages: readonly InstalledPluginPackageDTO[]): { added: string[]; removed: string[] } {
    const current = this.entries();
    const builtins = current.filter((e) => e.source === "builtin");
    const prevById = new Map(current.filter((e) => e.source === "directory").map((e) => [e.manifest.id, e]));
    const builtinIds = new Set(builtins.map((b) => b.manifest.id));

    const nextDirs: RegisteredPlugin[] = [];
    const added: string[] = [];
    const seenIds = new Set<string>();

    for (const pkg of packages) {
      if (builtinIds.has(pkg.id)) continue;
      seenIds.add(pkg.id);
      const prev = prevById.get(pkg.id);
      const keepLoaded = Boolean(prev && prev.plugin && prev.revision === pkg.revision && prev.directory === pkg.installDir);
      if (!prev) added.push(pkg.id);
      nextDirs.push({
        manifest: pkg.manifest,
        source: "directory",
        plugin: keepLoaded ? prev!.plugin : null,
        directory: pkg.installDir,
        revision: pkg.revision,
        ...(pkg.sourcePath ? { sourcePath: pkg.sourcePath } : {}),
        ...(pkg.sourceSha256 ? { sourceSha256: pkg.sourceSha256 } : {}),
        ...(pkg.sourceFileName ? { sourceFileName: pkg.sourceFileName } : {}),
        status: keepLoaded ? "ready" : "unloaded",
      });
    }

    const removed = [...prevById.keys()].filter((id) => !seenIds.has(id));
    this.entries.set([...builtins, ...nextDirs]);
    return { added, removed };
  }

  /** Resolves a runnable definition, loading directory plugins through the external loader. */
  async resolve(id: string): Promise<AnnaPlugin> {
    const entry = this.get(id);
    if (!entry) throw new PluginHostError("ERR_INVALID", `unknown plugin '${id}'`);
    if (entry.plugin) return entry.plugin;
    if (!this.loader || !entry.directory) {
      throw new PluginHostError("ERR_UNAVAILABLE", `plugin '${id}' needs an external plugin loader (not installed in this build)`);
    }
    try {
      const plugin = await this.loader(entry.manifest, entry.directory, entry.revision);
      if (plugin.manifest.id !== id) throw new Error(`loaded module declares id '${plugin.manifest.id}'`);
      this.patch(id, { plugin, status: "ready", error: undefined });
      return plugin;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.patch(id, { status: "error", error: message });
      throw new PluginHostError("ERR_UNAVAILABLE", `plugin '${id}' failed to load: ${message}`);
    }
  }

  private patch(id: string, changes: Partial<RegisteredPlugin>): void {
    this.entries.update((list) => list.map((e) => (e.manifest.id === id ? { ...e, ...changes } : e)));
  }
}
