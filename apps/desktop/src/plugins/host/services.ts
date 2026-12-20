/**
 * Side-effect backends behind the plugin host API. `createNshHostServices()` is the real
 * desktop implementation (nsh Storage / fs / Clipboard / Picker / OffscreenCanvas); tests and
 * the demo inject `createMemoryHostServices()` so nothing touches disk, clipboard or dialogs.
 */
import { Clipboard, OffscreenCanvas, Picker, Storage, host } from "nsh";
import type { CanvasRenderingContext2D } from "nsh";
import fs from "fs/promises";
import os from "os";
import proc from "process";
import type { PluginMathLayout } from "../../../../../packages/shared/src/plugin-protocol";

export interface KvBackend {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

export interface FileBackend {
  /** Absolute root under which every plugin gets `<root>/<pluginId>/<workspaceId>/`. */
  pluginsRoot(): Promise<string>;
  /** Folder scanned for directory plugins (`<root>/<folder>/anna-plugin.json`). */
  externalPluginsRoot(): Promise<string>;
  mkdirp(path: string): Promise<void>;
  writeText(path: string, text: string): Promise<void>;
  writeBytes(path: string, bytes: Uint8Array): Promise<void>;
  readText(path: string): Promise<string>;
  list(dir: string): Promise<string[]>;
  /** Recursively deletes a folder (used by uninstall; callers only pass package folders). */
  removeTree(path: string): Promise<void>;
}

export interface PickerBackend {
  /** Returns the chosen file's text, or `null` on cancel. */
  pickTextFile(extensions: string[]): Promise<{ name: string; text: string } | null>;
  /** Several files at once (legacy folder plugin install: manifest + module); `[]` on cancel. */
  pickTextFiles(extensions: string[]): Promise<Array<{ name: string; text: string }>>;
  /** Picks a single `.annaplugin` archive file and reads its raw bytes (`null` on cancel). */
  pickPackageFile(): Promise<{ name: string; bytes: Uint8Array } | null>;
}

export interface ClipboardBackend {
  writeText(text: string): Promise<boolean>;
  writeImageDataUrl(dataUrl: string): Promise<boolean>;
}

export interface RasterBackend {
  /** Renders a drawing off-screen and returns PNG bytes; rejects where unsupported (headless tests). */
  renderPng(width: number, height: number, scale: number, draw: (cx: CanvasRenderingContext2D) => void): Promise<Uint8Array>;
}

export interface MathBackend {
  /** Calls the native RaTeX bridge; rejects when the build has no bridge (dev runtime). */
  typeset(tex: string, display: boolean, fontSize: number): Promise<PluginMathLayout>;
}

export interface PluginHostServices {
  kv: KvBackend;
  files: FileBackend;
  picker: PickerBackend;
  clipboard: ClipboardBackend;
  raster: RasterBackend;
  math: MathBackend;
}

/* ------------------------------------------------------------------------------------------ */

export function joinPath(...parts: string[]): string {
  const sep = parts[0]?.includes("\\") ? "\\" : "/";
  return parts
    .filter((p) => p.length > 0)
    .map((p, i) => (i === 0 ? p.replace(/[\\/]+$/, "") : p.replace(/^[\\/]+|[\\/]+$/g, "")))
    .join(sep);
}

/** Keeps file names portable: no separators, reserved chars or leading dots; max 80 chars. */
export function sanitizeFileName(raw: string, fallback = "untitled"): string {
  const cleaned = raw
    .normalize("NFC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/^\.+/, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || fallback;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += alphabet[(n >> 18) & 63] + alphabet[(n >> 12) & 63] + alphabet[(n >> 6) & 63] + alphabet[n & 63];
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i] << 16;
    out += `${alphabet[(n >> 18) & 63]}${alphabet[(n >> 12) & 63]}==`;
  } else if (rest === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += `${alphabet[(n >> 18) & 63]}${alphabet[(n >> 12) & 63]}${alphabet[(n >> 6) & 63]}=`;
  }
  return out;
}

function isMathLayout(v: unknown): v is PluginMathLayout {
  if (!v || typeof v !== "object") return false;
  const m = v as Record<string, unknown>;
  return (
    typeof m.width === "number" &&
    typeof m.height === "number" &&
    typeof m.depth === "number" &&
    Array.isArray(m.items) &&
    Array.isArray(m.texts) &&
    typeof m.svg === "string"
  );
}

/** Host function the patched desktop runner answers (see scripts/patch-nsh-render.ps1). */
export const NATIVE_MATH_HOST_FN = "anna.math.typeset";

/* ------------------------------------------------------------------------------------------ */

export function createNshHostServices(): PluginHostServices {
  const pluginsRoot = async (): Promise<string> => {
    const dataDir = (proc.dataDir ?? "").trim();
    if (dataDir) return joinPath(dataDir, "plugins");
    return joinPath(os.homedir(), ".anna", "plugins");
  };

  const externalPluginsRoot = async (): Promise<string> => {
    const annaHome = (proc.env.ANNA_HOME ?? "").trim();
    if (annaHome) return joinPath(annaHome, "plugins");
    const home = (proc.env.USERPROFILE ?? proc.env.HOME ?? os.homedir()).trim();
    return joinPath(home, ".anna", "plugins");
  };

  return {
    kv: {
      getItem: (k) => Storage.getItem(k),
      setItem: (k, v) => Storage.setItem(k, v),
      removeItem: (k) => Storage.removeItem(k),
      keys: () => Storage.keys(),
    },
    files: {
      pluginsRoot,
      externalPluginsRoot,
      mkdirp: (p) => fs.mkdir(p, { recursive: true }),
      writeText: (p, t) => fs.writeFile(p, t),
      writeBytes: (p, b) => fs.writeFile(p, b),
      readText: (p) => fs.readFile(p, "utf8"),
      list: async (dir) => {
        try {
          return await fs.readdir(dir);
        } catch {
          return [];
        }
      },
      removeTree: async (path) => {
        const walk = async (p: string): Promise<void> => {
          const entries = await fs.readdir(p, { withFileTypes: true });
          for (const e of entries) {
            const child = joinPath(p, e.name);
            if (e.isDirectory()) await walk(child);
            else await fs.unlink(child);
          }
          await fs.rmdir(p);
        };
        if (await fs.exists(path)) await walk(path);
      },
    },
    picker: {
      pickTextFile: async (extensions) => {
        const files = await Picker.pickFiles({
          multiple: false,
          filters: extensions.length > 0 ? [{ name: extensions.join(", "), extensions }] : undefined,
        });
        const first = files[0];
        if (!first || !first.file) return null;
        return { name: first.name, text: await first.file.text() };
      },
      pickTextFiles: async (extensions) => {
        const files = await Picker.pickFiles({
          multiple: true,
          limit: 20,
          maxSize: 8 * 1024 * 1024,
          filters: extensions.length > 0 ? [{ name: extensions.join(", "), extensions }] : undefined,
        });
        const out: Array<{ name: string; text: string }> = [];
        for (const f of files) if (f.file) out.push({ name: f.name, text: await f.file.text() });
        return out;
      },
      pickPackageFile: async () => {
        const files = await Picker.pickFiles({
          multiple: false,
          maxSize: 64 * 1024 * 1024,
          filters: [{ name: "ANNA Plugin (.annaplugin)", extensions: ["annaplugin"] }],
        });
        const first = files[0];
        if (!first || !first.file) return null;
        return { name: first.name, bytes: new Uint8Array(await first.file.arrayBuffer()) };
      },
    },
    clipboard: {
      writeText: async (text) => (await Clipboard.writeText(text)) !== "failed",
      writeImageDataUrl: async (dataUrl) => {
        await Clipboard.writeImage(dataUrl);
        return true;
      },
    },
    raster: {
      renderPng: async (width, height, scale, draw) => {
        const canvas = new OffscreenCanvas(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)));
        draw(canvas.getContext("2d"));
        const blob = await canvas.convertToBlob({ type: "image/png", scale });
        return new Uint8Array(await blob.arrayBuffer());
      },
    },
    math: {
      typeset: async (tex, display, fontSize) => {
        const out = await host.call(NATIVE_MATH_HOST_FN, { tex, display, fontSize }, { timeout: 4000 });
        if (!isMathLayout(out)) throw new Error("native math bridge returned an unexpected shape");
        return out;
      },
    },
  };
}

/** Pure in-memory services for `nsh test` and demo mode (no disk, clipboard, dialogs). */
export function createMemoryHostServices(seed?: {
  pickFile?: { name: string; text: string } | null;
  pickFiles?: Array<{ name: string; text: string }>;
  pickPackage?: { name: string; bytes: Uint8Array } | null;
}): PluginHostServices & {
  memory: { kv: Map<string, string>; files: Map<string, string | Uint8Array>; clipboard: string[] };
} {
  const kv = new Map<string, string>();
  const files = new Map<string, string | Uint8Array>();
  const clipboard: string[] = [];
  return {
    memory: { kv, files, clipboard },
    kv: {
      getItem: async (k) => kv.get(k) ?? null,
      setItem: async (k, v) => {
        kv.set(k, v);
      },
      removeItem: async (k) => {
        kv.delete(k);
      },
      keys: async () => [...kv.keys()],
    },
    files: {
      pluginsRoot: async () => "/memory/plugins",
      externalPluginsRoot: async () => "/memory/plugins/_packages",
      mkdirp: async () => {},
      writeText: async (p, t) => {
        files.set(p, t);
      },
      writeBytes: async (p, b) => {
        files.set(p, b);
      },
      readText: async (p) => {
        const v = files.get(p);
        if (typeof v !== "string") throw Object.assign(new Error(`ENOENT: ${p}`), { code: "ENOENT" });
        return v;
      },
      list: async (dir) => {
        const prefix = `${dir.replace(/[\\/]+$/, "")}/`;
        const names = new Set<string>();
        for (const k of files.keys()) if (k.startsWith(prefix)) names.add(k.slice(prefix.length).split("/")[0]);
        return [...names].sort();
      },
      removeTree: async (path) => {
        const prefix = `${path.replace(/[\\/]+$/, "")}/`;
        for (const k of [...files.keys()]) if (k.startsWith(prefix)) files.delete(k);
      },
    },
    picker: {
      pickTextFile: async () => seed?.pickFile ?? null,
      pickTextFiles: async () => seed?.pickFiles ?? [],
      pickPackageFile: async () => seed?.pickPackage ?? null,
    },
    clipboard: {
      writeText: async (t) => {
        clipboard.push(t);
        return true;
      },
      writeImageDataUrl: async (d) => {
        clipboard.push(d);
        return true;
      },
    },
    raster: {
      renderPng: async () => {
        throw new Error("ERR_FEATURE_UNAVAILABLE_ON_PLATFORM: no offscreen raster in memory services");
      },
    },
    math: {
      typeset: async () => {
        throw new Error("ERR_FEATURE_UNAVAILABLE_ON_PLATFORM: native math bridge not present");
      },
    },
  };
}
