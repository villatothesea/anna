/**
 * Native QuickJS ES module loader for installed `.annaplugin` packages (`~/.anna/plugins/<id>/`).
 *
 * Uses nsh's built-in dynamic chunk import hook (`__nsh_import`) backed by ANNA's patched Windows
 * runner (`scripts/patch-nsh-render.ps1`, `Surface::load_chunk` for `anna-plugin--*.js`).
 * Each install/upgrade carries a unique `revision` so QuickJS loads fresh module code cleanly
 * without weakening QuickJS sandbox hardening (`eval` / `Function` stay disabled).
 */
import type { AnnaPluginManifest } from "../../../../../packages/shared/src/plugin-protocol";
import type { AnnaPlugin } from "../sdk/types";
import type { ExternalPluginLoader } from "./registry";

const CHUNK_PREFIX = "anna-plugin--";

function sanitizeChunkToken(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "") || "v1";
}

/**
 * Formats a safe QuickJS chunk name (`anna-plugin--<pluginId>--<rev>.js`) accepted by
 * `nsh-js/src/chunks.rs` `is_chunk_name` and intercepted by ANNA's patched `nsh-platform-windows`.
 */
export function buildPluginChunkId(pluginId: string, revision?: string): string {
  const safeId = sanitizeChunkToken(pluginId);
  const safeRev = sanitizeChunkToken(revision ?? "v1");
  return `${CHUNK_PREFIX}${safeId}--${safeRev}.js`;
}

function isAnnaPluginObject(v: unknown): v is AnnaPlugin {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return typeof o.mount === "function" && Boolean(o.manifest && typeof o.manifest === "object");
}

function extractPluginFromNamespace(ns: Record<string, unknown> | null | undefined): AnnaPlugin | null {
  if (!ns || typeof ns !== "object") return null;
  if (isAnnaPluginObject(ns.default)) return ns.default;
  if (isAnnaPluginObject(ns.plugin)) return ns.plugin;
  for (const val of Object.values(ns)) {
    if (isAnnaPluginObject(val)) return val;
  }
  return null;
}

type NshImportFn = (id: string, needs: string[]) => Promise<Record<string, unknown>>;

/** Creates the production external plugin loader backed by ANNA's native QuickJS chunk loader. */
export function createNshExternalPluginLoader(): ExternalPluginLoader {
  return async (manifest: AnnaPluginManifest, _directory: string, revision?: string): Promise<AnnaPlugin> => {
    const importer = (globalThis as unknown as { __nsh_import?: NshImportFn }).__nsh_import;
    if (typeof importer !== "function") {
      throw new Error(
        `dynamic plugin chunk loader (__nsh_import) is unavailable in this runtime for '${manifest.id}'`,
      );
    }
    const chunkId = buildPluginChunkId(manifest.id, revision ?? manifest.version);
    const ns = await importer(chunkId, []);
    const plugin = extractPluginFromNamespace(ns);
    if (!plugin) {
      throw new Error(`module '${manifest.entry.kind === "directory" ? manifest.entry.module : ""}' did not export an AnnaPlugin (default or named export with { manifest, mount })`);
    }
    return plugin;
  };
}
