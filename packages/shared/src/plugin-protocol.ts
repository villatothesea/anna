/**
 * ANNA Right-Panel Plugin Protocol — framework-agnostic wire/data contract (protocol v1).
 *
 * Intentionally self-contained (zero imports) so `@anna/shared`, `@anna/daemon` and
 * `apps/desktop` (nsh TSX, imported by relative path) all consume the exact same types.
 * UI-facing contracts (panel props, host API with signals) live in
 * `apps/desktop/src/plugins/sdk/types.ts`; everything here is plain JSON-serialisable data
 * so it can cross the Daemon JSON-RPC / MCP boundary later (Agent → plugin commands,
 * isolated Sidechat context anchors).
 *
 * Spec: docs/PLUGIN_PROTOCOL.md
 */

/** Bump only on breaking changes to any type in this file or the desktop SDK host API. */
export const ANNA_PLUGIN_PROTOCOL_VERSION = 1 as const;

/** Host application identifier required in every `.annaplugin` manifest (`hostApp: "anna"`). */
export const ANNA_PLUGIN_HOST_APP = "anna" as const;

/** Exclusive file extension for ANNA plugin packages (standard ZIP archive). */
export const ANNA_PLUGIN_FILE_EXT = ".annaplugin" as const;

/* ------------------------------------------------------------------------------------------ */
/* JSON                                                                                        */
/* ------------------------------------------------------------------------------------------ */

export type PluginJsonPrimitive = string | number | boolean | null;
export type PluginJsonValue = PluginJsonPrimitive | PluginJsonValue[] | { [key: string]: PluginJsonValue };
export type PluginJsonObject = { [key: string]: PluginJsonValue };

/* ------------------------------------------------------------------------------------------ */
/* Manifest                                                                                    */
/* ------------------------------------------------------------------------------------------ */

/**
 * Host capabilities a plugin asks for. The host only wires the APIs listed here; calling an
 * API whose capability was not declared rejects with `PluginHostError("ERR_CAPABILITY")`.
 */
export type AnnaPluginCapability =
  /** Self-drawn `<Canvas>` content (full-size adaptive panel, pointer / wheel / keys). */
  | "canvas"
  /** Per-plugin + per-workspace persistent kv/json storage (also enables auto serialize/restore). */
  | "storage"
  /** Open / save plugin project files (`<name>.<projectFile.extension>`). */
  | "files.project"
  /** Export PNG / SVG / text to a local file or the clipboard. */
  | "files.export"
  /** Reveal a path in the system file manager or preview it in the ANNA right pane. */
  | "files.locate"
  /** Host event bus: receive Agent/Daemon commands, answer snapshot requests. */
  | "bus"
  /** Isolated Sidechat context anchor (`getSidechatContext` / `applySidechatAction`). */
  | "sidechat"
  /** Native RaTeX formula typesetting (vector paths + metrics) for self-drawn math labels. */
  | "math"
  /** Host 2.0: the panel may be detached into an independent desktop window (`host.window`). */
  | "window"
  /** Host 2.0: isolated, plugin-scoped conversations with ANNA agents (`host.agents`). */
  | "agents"
  /** Host 2.0: read/manage ANNA skills catalog, groups, tags, imports & CLI bindings (`host.skills`). */
  | "skills";

export const ANNA_PLUGIN_CAPABILITIES: readonly AnnaPluginCapability[] = [
  "canvas",
  "storage",
  "files.project",
  "files.export",
  "files.locate",
  "bus",
  "sidechat",
  "math",
  "window",
  "agents",
  "skills",
];

/**
 * TopBar / launcher icon. `builtin` names the host icon set, `svg` points at a bundled /
 * plugin-relative SVG file, `path` is an inline vector (SVG path data in a square viewBox,
 * default 24) drawn by the host so it stays crisp at any DPI and follows the theme color.
 */
export interface AnnaPluginSvgIcon {
  kind: "svg";
  /** Default / light-theme SVG asset path (48dp master when `smSrc` is also provided). */
  src: string;
  /** Optional dark-theme SVG asset (e.g. elevated dark plate `#3B4252` for dark UI). */
  darkSrc?: string;
  /** Optional small-size (<= 32px, 24dp optical master) light-theme SVG asset. */
  smSrc?: string;
  /** Optional small-size (<= 32px, 24dp optical master) dark-theme SVG asset. */
  smDarkSrc?: string;
  /** Whether host applies monochrome `tintColor` (default `true` for legacy single-src SVG; set `false` for full-color brand icons). */
  tintable?: boolean;
}

export type AnnaPluginIcon =
  | { kind: "builtin"; name: string }
  | AnnaPluginSvgIcon
  | AnnaPluginPathIcon;

/** Resolves the theme- and size-appropriate SVG path for an `AnnaPluginSvgIcon`. */
export function resolvePluginSvgIconSrc(
  icon: AnnaPluginSvgIcon,
  themeMode: "light" | "dark",
  sizePx: number,
): string {
  if (sizePx <= 32) {
    if (themeMode === "dark") return icon.smDarkSrc ?? icon.darkSrc ?? icon.smSrc ?? icon.src;
    return icon.smSrc ?? icon.src;
  }
  return themeMode === "dark" ? (icon.darkSrc ?? icon.src) : icon.src;
}

export interface AnnaPluginPathIcon {
  kind: "path";
  /** One or more SVG path `d` strings. */
  paths: readonly string[];
  /** Square viewBox edge length (default 24). */
  viewBox?: number;
  /** `stroke` (default, line icons) or `fill`. */
  mode?: "stroke" | "fill";
  /** Stroke width in viewBox units (default 1.5). */
  strokeWidth?: number;
}

export const PLUGIN_ICON_LIMITS = { maxPaths: 16, maxPathLength: 4096 } as const;

function isValidPluginIcon(icon: unknown): boolean {
  if (!icon || typeof icon !== "object") return false;
  const i = icon as Record<string, unknown>;
  if (i.kind === "builtin") return typeof i.name === "string" && i.name.length > 0;
  if (i.kind === "svg") {
    if (typeof i.src !== "string" || i.src.length === 0) return false;
    for (const optKey of ["darkSrc", "smSrc", "smDarkSrc"] as const) {
      const v = i[optKey];
      if (v !== undefined && (typeof v !== "string" || v.length === 0)) return false;
    }
    if (i.tintable !== undefined && typeof i.tintable !== "boolean") return false;
    return true;
  }
  if (i.kind !== "path") return false;
  if (!Array.isArray(i.paths) || i.paths.length === 0 || i.paths.length > PLUGIN_ICON_LIMITS.maxPaths) return false;
  if (!i.paths.every((d) => typeof d === "string" && d.trim().length > 0 && d.length <= PLUGIN_ICON_LIMITS.maxPathLength)) return false;
  if (i.viewBox !== undefined && !(typeof i.viewBox === "number" && i.viewBox > 0 && Number.isFinite(i.viewBox))) return false;
  if (i.mode !== undefined && i.mode !== "stroke" && i.mode !== "fill") return false;
  if (i.strokeWidth !== undefined && !(typeof i.strokeWidth === "number" && i.strokeWidth > 0)) return false;
  return true;
}

/**
 * Where the plugin's code comes from.
 * - `builtin`: compiled into the desktop bundle and registered via `PluginRegistry.registerBuiltin`.
 * - `directory`: an external plugin folder (`<pluginsDir>/<id>/anna-plugin.json` + `module`);
 *   discovered by manifest, executed only when the host has an external loader installed.
 */
export type AnnaPluginEntry =
  | { kind: "builtin" }
  | { kind: "directory"; module: string };

/* ------------------------------------------------------------------------------------------ */
/* Declarative plugin settings (rendered by Settings → 插件, persisted by the host)            */
/* ------------------------------------------------------------------------------------------ */

interface PluginSettingBase {
  /** `[a-zA-Z][a-zA-Z0-9_]{0,31}` */
  key: string;
  label: string;
  labelI18n?: Partial<Record<"zh" | "en", string>>;
  description?: string;
  descriptionI18n?: Partial<Record<"zh" | "en", string>>;
}

export type AnnaPluginSettingSchema =
  | (PluginSettingBase & { type: "boolean"; default: boolean })
  | (PluginSettingBase & { type: "number"; default: number; min?: number; max?: number; step?: number })
  | (PluginSettingBase & { type: "string"; default: string; maxLength?: number; placeholder?: string })
  | (PluginSettingBase & {
      type: "select";
      default: string;
      options: Array<{ value: string; label: string; labelI18n?: Partial<Record<"zh" | "en", string>> }>;
    });

export type PluginSettingsValues = Record<string, PluginJsonPrimitive>;

const SETTING_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/;

/** Problems in a settings schema (empty = valid). */
export function validatePluginSettingsSchema(schema: unknown): string[] {
  if (!Array.isArray(schema)) return ["settings: expected array"];
  const errors: string[] = [];
  const seen = new Set<string>();
  schema.forEach((raw, i) => {
    const s = raw as Record<string, unknown>;
    const at = `settings[${i}]`;
    if (!s || typeof s !== "object") {
      errors.push(`${at}: expected object`);
      return;
    }
    if (typeof s.key !== "string" || !SETTING_KEY_PATTERN.test(s.key)) errors.push(`${at}.key: invalid`);
    else if (seen.has(s.key)) errors.push(`${at}.key: duplicate '${s.key}'`);
    else seen.add(s.key);
    if (typeof s.label !== "string" || !s.label.trim()) errors.push(`${at}.label: required`);
    switch (s.type) {
      case "boolean":
        if (typeof s.default !== "boolean") errors.push(`${at}.default: expected boolean`);
        break;
      case "number":
        if (typeof s.default !== "number" || !Number.isFinite(s.default)) errors.push(`${at}.default: expected number`);
        if (typeof s.min === "number" && typeof s.max === "number" && s.min > s.max) errors.push(`${at}: min > max`);
        break;
      case "string":
        if (typeof s.default !== "string") errors.push(`${at}.default: expected string`);
        break;
      case "select": {
        const opts = Array.isArray(s.options) ? (s.options as Array<Record<string, unknown>>) : [];
        if (opts.length === 0 || opts.some((o) => !o || typeof o.value !== "string" || typeof o.label !== "string")) {
          errors.push(`${at}.options: expected [{value,label}]`);
        } else if (!opts.some((o) => o.value === s.default)) {
          errors.push(`${at}.default: not one of options`);
        }
        break;
      }
      default:
        errors.push(`${at}.type: expected boolean | number | string | select`);
    }
  });
  return errors;
}

/** Coerces one value against its schema entry (defaults on mismatch, clamps numbers). */
export function coercePluginSetting(schema: AnnaPluginSettingSchema, value: unknown): PluginJsonPrimitive {
  switch (schema.type) {
    case "boolean":
      return typeof value === "boolean" ? value : schema.default;
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) return schema.default;
      let v = value;
      if (typeof schema.min === "number") v = Math.max(schema.min, v);
      if (typeof schema.max === "number") v = Math.min(schema.max, v);
      return v;
    }
    case "string":
      return typeof value === "string" ? value.slice(0, schema.maxLength ?? 2000) : schema.default;
    case "select":
      return typeof value === "string" && schema.options.some((o) => o.value === value) ? value : schema.default;
  }
}

/** Full values object: every schema key present and valid; unknown keys dropped. */
export function normalizePluginSettings(schema: readonly AnnaPluginSettingSchema[] | undefined, raw: unknown): PluginSettingsValues {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: PluginSettingsValues = {};
  for (const s of schema ?? []) out[s.key] = coercePluginSetting(s, src[s.key]);
  return out;
}

export interface AnnaPluginFileAssociation {
  /** Single file extension (with or without leading dot, e.g. `".amf"` or `"amf"`). */
  extension?: string;
  /** Multiple file extensions (with or without leading dot, e.g. `[".amf", ".mathlab"]`). */
  extensions?: readonly string[];
  /** Optional human-readable label for this file type. */
  label?: string;
  labelI18n?: Partial<Record<"zh" | "en", string>>;
  /** Command dispatched via `plugin.command` when opening a matched file (defaults to `"openFile"`). */
  openCommand?: string;
}

export interface MatchedPluginFileAssociation {
  pluginId: string;
  /** Normalized lowercase extension with leading dot (e.g. `".amf"`). */
  extension: string;
  /** Command name to dispatch to the plugin (defaults to `"openFile"`). */
  openCommand: string;
  label?: string;
}

export interface AnnaPluginManifest {
  /**
   * Target host application identifier. Required (`"anna"`) on every `.annaplugin` package to
   * prevent cross-app installation mistakes across NSH desktop apps.
   */
  hostApp?: string;
  /** Stable reverse-dns-ish id: lowercase `[a-z0-9]`, `.`, `-`, 3–64 chars (e.g. `anna.mathlab`). */
  id: string;
  /** Display name (fallback); `nameI18n` overrides per locale. */
  name: string;
  nameI18n?: Partial<Record<"zh" | "en", string>>;
  /** Plugin semver `MAJOR.MINOR.PATCH[-tag]`. */
  version: string;
  /** Protocol version the plugin targets; host refuses `protocol > ANNA_PLUGIN_PROTOCOL_VERSION`. */
  protocol: number;
  icon: AnnaPluginIcon;
  description: string;
  descriptionI18n?: Partial<Record<"zh" | "en", string>>;
  capabilities: readonly AnnaPluginCapability[];
  /** Optional explicit permissions list declared in `.annaplugin` packages (mirrors/supplements capabilities). */
  permissions?: readonly string[];
  entry: AnnaPluginEntry;
  /** Project file format for `files.project` (`extension` without dot, e.g. `mathlab`). */
  projectFile?: { extension: string; label?: string };
  /** File extensions routed to this plugin when clicked in chat or file views (e.g. `.amf` -> `openFile`). */
  fileAssociations?: readonly AnnaPluginFileAssociation[];
  /** Free-form author / homepage metadata. */
  author?: string;
  /**
   * Optional default global-in-app shortcut to open or focus this plugin's window
   * (e.g. `"Ctrl+Shift+M"`, `"Alt+Shift+G"`). Active automatically when unclaimed and not
   * overridden or cleared by the user.
   */
  defaultShortcut?: string;
  /** User-facing options rendered in Settings → 插件; values reach the plugin via `host.settings`. */
  settings?: readonly AnnaPluginSettingSchema[];
}

export const PLUGIN_ID_PATTERN = /^[a-z0-9](?:[a-z0-9.-]{1,62})[a-z0-9]$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const EXT_PATTERN = /^[a-z0-9][a-z0-9-]{0,15}$/;

export interface ValidatePluginManifestOptions {
  /** When true (`.annaplugin` package install), `hostApp === "anna"` is mandatory. */
  requireHostApp?: boolean;
}

export type PluginManifestValidation =
  | { ok: true; manifest: AnnaPluginManifest }
  | { ok: false; errors: string[] };

/** Structural validation for manifests coming from disk (`anna-plugin.json`) or the wire. */
export function validatePluginManifest(
  input: unknown,
  options?: ValidatePluginManifestOptions,
): PluginManifestValidation {
  const errors: string[] = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, errors: ["manifest must be an object"] };
  }
  const m = input as Record<string, unknown>;
  const str = (k: string) => typeof m[k] === "string" && (m[k] as string).trim().length > 0;

  if (m.hostApp !== undefined) {
    if (typeof m.hostApp !== "string" || m.hostApp !== ANNA_PLUGIN_HOST_APP) {
      errors.push(
        `hostApp: expected '${ANNA_PLUGIN_HOST_APP}', got '${typeof m.hostApp === "string" ? m.hostApp : String(m.hostApp)}' (incompatible host application)`,
      );
    }
  } else if (options?.requireHostApp) {
    errors.push(`hostApp: required and must be '${ANNA_PLUGIN_HOST_APP}'`);
  }

  if (!str("id") || !PLUGIN_ID_PATTERN.test(m.id as string)) {
    errors.push("id: expected lowercase [a-z0-9.-], 3-64 chars");
  }
  if (!str("name")) errors.push("name: required");
  if (!str("version") || !SEMVER_PATTERN.test(m.version as string)) errors.push("version: expected semver");
  if (typeof m.protocol !== "number" || !Number.isInteger(m.protocol) || m.protocol < 1) {
    errors.push("protocol: expected integer >= 1");
  } else if (m.protocol > ANNA_PLUGIN_PROTOCOL_VERSION) {
    errors.push(`protocol: ${m.protocol} is newer than host protocol ${ANNA_PLUGIN_PROTOCOL_VERSION}`);
  }
  if (typeof m.description !== "string") errors.push("description: required");

  if (!isValidPluginIcon(m.icon)) {
    errors.push("icon: expected {kind:'builtin',name} | {kind:'svg',src} | {kind:'path',paths[],viewBox?,mode?,strokeWidth?}");
  }

  if (!Array.isArray(m.capabilities)) {
    errors.push("capabilities: expected array");
  } else {
    for (const c of m.capabilities) {
      if (!ANNA_PLUGIN_CAPABILITIES.includes(c as AnnaPluginCapability)) {
        errors.push(`capabilities: unknown '${String(c)}'`);
      }
    }
  }

  if (m.permissions !== undefined) {
    if (
      !Array.isArray(m.permissions) ||
      m.permissions.some((p) => typeof p !== "string" || p.trim().length === 0)
    ) {
      errors.push("permissions: expected array of non-empty strings");
    }
  }

  const entry = m.entry as Record<string, unknown> | undefined;
  if (
    !entry ||
    typeof entry !== "object" ||
    !(
      entry.kind === "builtin" ||
      (entry.kind === "directory" &&
        typeof entry.module === "string" &&
        entry.module.length > 0 &&
        !/(^|[\\/])\.\.([\\/]|$)/.test(entry.module) &&
        !/^([a-zA-Z]:|[\\/])/.test(entry.module))
    )
  ) {
    errors.push("entry: expected {kind:'builtin'} | {kind:'directory',module:<relative path>}");
  }

  if (m.projectFile !== undefined) {
    const pf = m.projectFile as Record<string, unknown>;
    if (!pf || typeof pf !== "object" || typeof pf.extension !== "string" || !EXT_PATTERN.test(pf.extension)) {
      errors.push("projectFile.extension: expected lowercase [a-z0-9-], no dot");
    }
  }

  if (m.fileAssociations !== undefined) {
    if (!Array.isArray(m.fileAssociations)) {
      errors.push("fileAssociations: expected array");
    } else {
      m.fileAssociations.forEach((rawAssoc, i) => {
        const at = `fileAssociations[${i}]`;
        if (!rawAssoc || typeof rawAssoc !== "object" || Array.isArray(rawAssoc)) {
          errors.push(`${at}: expected object`);
          return;
        }
        const a = rawAssoc as Record<string, unknown>;
        const exts: unknown[] = [];
        if (a.extension !== undefined) exts.push(a.extension);
        if (a.extensions !== undefined) {
          if (!Array.isArray(a.extensions)) {
            errors.push(`${at}.extensions: expected array of strings`);
          } else {
            exts.push(...a.extensions);
          }
        }
        if (exts.length === 0) {
          errors.push(`${at}: expected 'extension' or non-empty 'extensions'`);
        } else {
          for (const rawExt of exts) {
            if (typeof rawExt !== "string" || !normalizePluginFileExtension(rawExt)) {
              errors.push(`${at}: invalid file extension '${String(rawExt)}'`);
            }
          }
        }
        if (a.openCommand !== undefined && (typeof a.openCommand !== "string" || !a.openCommand.trim())) {
          errors.push(`${at}.openCommand: expected non-empty string`);
        }
      });
    }
  }

  if (m.settings !== undefined) errors.push(...validatePluginSettingsSchema(m.settings));

  if (m.defaultShortcut !== undefined) {
    if (typeof m.defaultShortcut !== "string" || !normalizePluginShortcut(m.defaultShortcut)) {
      errors.push("defaultShortcut: expected valid non-reserved shortcut such as 'Ctrl+Shift+M'");
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, manifest: input as AnnaPluginManifest };
}

/* ------------------------------------------------------------------------------------------ */
/* `.annaplugin` Package Distribution, Installation & CLI Arg Parsing                          */
/* ------------------------------------------------------------------------------------------ */

export type PluginPackageErrorCode =
  | "ERR_INVALID_EXTENSION"
  | "ERR_INVALID_ARCHIVE"
  | "ERR_MISSING_MANIFEST"
  | "ERR_INVALID_MANIFEST"
  | "ERR_HOST_APP_MISMATCH"
  | "ERR_MISSING_ENTRY"
  | "ERR_IO";

/** Persisted record of an installed `.annaplugin` package under `~/.anna/plugins/<id>/`. */
export interface InstalledPluginPackageDTO {
  id: string;
  manifest: AnnaPluginManifest;
  enabled: boolean;
  /** Absolute directory on disk (`~/.anna/plugins/<id>`). */
  installDir: string;
  installedAt: number;
  updatedAt: number;
  /** Unique revision token bumped on every install/upgrade to bust module caches cleanly. */
  revision: string;
  sourceFileName?: string;
  /** Absolute local path of the `.annaplugin` archive this plugin was last installed/updated from. */
  sourcePath?: string;
  /** Lowercase hex SHA-256 digest of the installed `.annaplugin` archive bytes. */
  sourceSha256?: string;
}

/** Result of checking whether a newer local `.annaplugin` package is available for an installed plugin. */
export interface PluginPackageUpdateInfoDTO {
  pluginId: string;
  installedVersion: string;
  installedSha256?: string;
  /** `true` when a readable local `.annaplugin` candidate differs from the installed package. */
  hasUpdate: boolean;
  /** Best local `.annaplugin` path usable for one-click auto-update. */
  candidatePath?: string;
  candidateFileName?: string;
  candidateVersion?: string;
  candidateSha256?: string;
  candidateMtimeMs?: number;
  /** Where the candidate came from (`recorded` = saved `sourcePath`, `discovered` = ANNA project artifact). */
  candidateOrigin?: "recorded" | "discovered";
}

export interface PluginPackageCheckUpdatesResult {
  checkedAt: number;
  updates: PluginPackageUpdateInfoDTO[];
}

export type PluginPackageInspectResult =
  | {
      ok: true;
      manifest: AnnaPluginManifest;
      fileName: string;
      fileSize: number;
      willUpgrade: boolean;
      existingVersion?: string;
    }
  | {
      ok: false;
      code: PluginPackageErrorCode;
      errors: string[];
      fileName?: string;
    };

export type PluginPackageInstallResult =
  | {
      ok: true;
      plugin: InstalledPluginPackageDTO;
      replaced: boolean;
      previousVersion?: string;
    }
  | {
      ok: false;
      code: PluginPackageErrorCode;
      errors: string[];
    };

export interface PluginFileAssociationStatusDTO {
  supported: boolean;
  registered: boolean;
  extension: string;
  progId: string;
  command: string | null;
  exePath: string | null;
  error?: string;
}

/** Normalizes a plugin file extension (`"amf"` / `".AMF"` -> `".amf"`), returning `null` if invalid. */
export function normalizePluginFileExtension(raw: string): string | null {
  const cleaned = raw.trim().toLowerCase().replace(/^\.+/, "");
  if (!cleaned || !EXT_PATTERN.test(cleaned)) return null;
  return `.${cleaned}`;
}

/** Extracts the lowercase extension (with leading dot, e.g. `".amf"`) from a local path or file URI. */
export function extractFileExtensionFromPath(filePath: string): string | null {
  const cleaned = filePath
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .split(/[?#]/)[0]
    ?.replace(/:(\d+)(?::\d+|-\d+)?$/, "") ?? "";
  const base = cleaned.split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return null;
  return normalizePluginFileExtension(base.slice(dot));
}

/**
 * Matches a local file path against installed & enabled plugins' declared `fileAssociations`
 * (with fallback to `projectFile.extension`).
 */
export function matchPluginFileAssociation(
  filePath: string,
  plugins: readonly { manifest: AnnaPluginManifest; enabled?: boolean }[],
): MatchedPluginFileAssociation | null {
  const ext = extractFileExtensionFromPath(filePath);
  if (!ext) return null;

  // 1. Explicit `fileAssociations` take top priority
  for (const entry of plugins) {
    if (entry.enabled === false) continue;
    const assocs = entry.manifest.fileAssociations;
    if (!Array.isArray(assocs)) continue;
    for (const assoc of assocs) {
      const candidates: string[] = [];
      if (typeof assoc.extension === "string") candidates.push(assoc.extension);
      if (Array.isArray(assoc.extensions)) candidates.push(...assoc.extensions);
      for (const rawExt of candidates) {
        if (normalizePluginFileExtension(rawExt) === ext) {
          return {
            pluginId: entry.manifest.id,
            extension: ext,
            openCommand: assoc.openCommand?.trim() || "openFile",
            label: assoc.label,
          };
        }
      }
    }
  }

  // 2. Fallback to `projectFile.extension`
  for (const entry of plugins) {
    if (entry.enabled === false) continue;
    const pfExt = entry.manifest.projectFile?.extension;
    if (typeof pfExt === "string" && normalizePluginFileExtension(pfExt) === ext) {
      return {
        pluginId: entry.manifest.id,
        extension: ext,
        openCommand: "openFile",
        label: entry.manifest.projectFile?.label,
      };
    }
  }

  return null;
}

/** Returns true if a file name, path, or `file://` URI ends with `.annaplugin` (case-insensitive). */
export function isAnnaPluginFileName(raw: string): boolean {
  const cleaned = raw.trim().replace(/^["']+|["']+$/g, "").split(/[?#]/)[0] ?? "";
  return cleaned.toLowerCase().endsWith(ANNA_PLUGIN_FILE_EXT);
}

function normalizeArgPath(raw: string, cwd?: string): string {
  const unquoted = raw.trim().replace(/^["']+|["']+$/g, "").trim();
  if (!unquoted) return "";
  if (/^file:\/\//i.test(unquoted)) {
    try {
      const stripped = decodeURIComponent(unquoted.replace(/^file:\/\/\/?/i, ""));
      return /^[a-zA-Z]:/.test(stripped) ? stripped.replace(/\//g, "\\") : `/${stripped}`;
    } catch {
      return unquoted;
    }
  }
  const isAbs = /^([a-zA-Z]:[\\/]|\\\\|\/)/.test(unquoted);
  if (isAbs || !cwd) return unquoted;
  const sep = cwd.includes("\\") ? "\\" : "/";
  const base = cwd.replace(/[\\/]+$/, "");
  const rel = unquoted.replace(/^\.[\\/]/, "");
  return `${base}${sep}${rel}`;
}

/**
 * Extracts a `.annaplugin` file path from desktop CLI arguments:
 * - `--install-plugin <path>`
 * - `--install-plugin=<path>`
 * - bare positional `<path>.annaplugin` (Windows double-click / Explorer "Open with")
 */
export function parseInstallPluginArg(args: readonly string[], cwd?: string): string | null {
  for (let i = 0; i < args.length; i++) {
    const token = (args[i] ?? "").trim();
    if (!token) continue;
    if (token === "--install-plugin") {
      const next = (args[i + 1] ?? "").trim();
      if (!next || next.startsWith("-")) return null;
      const resolved = normalizeArgPath(next, cwd);
      return resolved || null;
    }
    if (token.startsWith("--install-plugin=")) {
      const val = token.slice("--install-plugin=".length).trim();
      if (!val) return null;
      const resolved = normalizeArgPath(val, cwd);
      return resolved || null;
    }
  }
  for (const raw of args) {
    const token = (raw ?? "").trim();
    if (!token || token.startsWith("-")) continue;
    if (isAnnaPluginFileName(token)) {
      const resolved = normalizeArgPath(token, cwd);
      if (resolved) return resolved;
    }
  }
  return null;
}

/* ------------------------------------------------------------------------------------------ */
/* Lifecycle state / project files                                                             */
/* ------------------------------------------------------------------------------------------ */

/** What `serialize()` output is wrapped in when the host persists it (storage or project file). */
export interface PluginStateEnvelope<T extends PluginJsonValue = PluginJsonValue> {
  pluginId: string;
  pluginVersion: string;
  /** Plugin-owned state schema version (`AnnaPlugin.stateSchemaVersion`), passed back to `restore`. */
  schemaVersion: number;
  savedAt: number;
  data: T;
}

export const PLUGIN_PROJECT_FORMAT = "anna-plugin-project" as const;

/** On-disk plugin project file (`<name>.<manifest.projectFile.extension>`, UTF-8 JSON). */
export interface PluginProjectFile<T extends PluginJsonValue = PluginJsonValue> extends PluginStateEnvelope<T> {
  format: typeof PLUGIN_PROJECT_FORMAT;
  formatVersion: 1;
  /** Human title stored with the project (defaults to the file name). */
  title?: string;
}

export function parsePluginProjectFile(raw: string, expectedPluginId: string): PluginProjectFile | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const p = parsed as Record<string, unknown>;
  if (p.format !== PLUGIN_PROJECT_FORMAT || p.formatVersion !== 1) return null;
  if (p.pluginId !== expectedPluginId) return null;
  if (typeof p.schemaVersion !== "number" || !("data" in p)) return null;
  return parsed as PluginProjectFile;
}

/* ------------------------------------------------------------------------------------------ */
/* Event bus (host <-> plugin, later Agent / Daemon <-> plugin)                                */
/* ------------------------------------------------------------------------------------------ */

export type PluginBusSource = "host" | "plugin" | "agent" | "daemon";

/** Well-known topics. Plugin-private topics must be prefixed with `<pluginId>/`. */
export const PLUGIN_BUS_TOPICS = {
  /** → plugin: run a named command (`PluginCommand`); reply carries the command's result. */
  command: "plugin.command",
  /** → plugin: request a `PluginSnapshot` (canvas/document capture); reply carries the snapshot. */
  snapshotRequest: "plugin.snapshot.request",
  /** → plugin: request the instance's `PluginSidechatContext`. */
  sidechatContextRequest: "plugin.sidechat.context.request",
  /** plugin →: its Sidechat context changed (selection / document); payload `{ revision }`. */
  sidechatContextChanged: "plugin.sidechat.context.changed",
  /** host → plugin: theme tokens changed (payload `{ mode }`). */
  themeChanged: "host.theme.changed",
  /** host → plugin: panel resized (payload `{ width, height }`). */
  panelResized: "host.panel.resized",
  /** host → plugin: the instance is about to be unmounted / persisted. */
  lifecycle: "host.lifecycle",
  /** host → plugin: the panel moved between the right pane and its own window (payload `{ mode }`). */
  windowModeChanged: "host.window.mode",
  /** host → plugin: enabled CLI providers / model catalog changed in Settings → 服务商. */
  providersChanged: "host.providers.changed",
  /** host → plugin: skills catalog snapshot changed (`skills.catalogUpdated` / mutations). */
  skillsCatalogChanged: "host.skills.changed",
} as const;

export interface PluginBusMessage<P extends PluginJsonValue | undefined = PluginJsonValue | undefined> {
  /** Unique message id (used by `replyTo`). */
  id: string;
  topic: string;
  source: PluginBusSource;
  /** Addressed plugin (`"*"` = broadcast). */
  pluginId: string | "*";
  /** Addressed instance key (`<pluginId>@<workspaceId>`); omitted = every instance of `pluginId`. */
  instanceKey?: string;
  payload?: P;
  /** Present on replies: id of the request message. */
  replyTo?: string;
  /** Present on failed replies. */
  error?: { code: string; message: string };
  ts: number;
}

export interface PluginCommand {
  name: string;
  args?: PluginJsonValue;
}

export interface PluginSnapshot {
  /** Plain-text/markdown description of what is on the canvas / document. */
  text: string;
  svg?: string;
  /** `data:image/png;base64,...` */
  pngDataUrl?: string;
  width?: number;
  height?: number;
  capturedAt: number;
}

/* ------------------------------------------------------------------------------------------ */
/* Isolated Sidechat context anchor (reserved; no Sidechat UI yet)                             */
/* ------------------------------------------------------------------------------------------ */

/** One selected object inside the plugin (a point, a segment, a paragraph, a cell...). */
export interface PluginSidechatSelectionItem {
  /** Stable id inside the plugin document (what `PluginSidechatAction.targetIds` refers to). */
  id: string;
  /** Plugin-defined kind (`point`, `segment`, `circle`, `text`...). */
  kind: string;
  /** Short human label (`点 A (2, 3)`). */
  label: string;
  data?: PluginJsonValue;
}

/**
 * What an isolated Sidechat anchored on a plugin instance sees. Must be cheap to compute and
 * bounded (host truncates `summary` to 4 000 chars and drops `state` over 64 KB of JSON).
 */
export interface PluginSidechatContext {
  pluginId: string;
  pluginVersion: string;
  instanceKey: string;
  workspaceId: string;
  /** Short anchor title (document / canvas name). */
  title: string;
  /** LLM-readable summary of the whole canvas / document. */
  summary: string;
  selection: PluginSidechatSelectionItem[];
  /** Structured plugin state (same data `serialize()` returns, or a reduced view of it). */
  state?: PluginJsonValue;
  /** Optional visual capture. */
  snapshot?: { svg?: string; pngDataUrl?: string; width?: number; height?: number };
  /** Increases whenever the context changes (selection / document edit). */
  revision: number;
  capturedAt: number;
}

/** A structured edit proposed by a Sidechat (applied only through the plugin's own hook). */
export interface PluginSidechatAction {
  id: string;
  /** Plugin-defined action kind (`add-point`, `set-label`, `delete`...). */
  kind: string;
  label?: string;
  targetIds?: string[];
  payload?: PluginJsonValue;
}

export interface PluginSidechatActionResult {
  ok: boolean;
  message?: string;
  changedIds?: string[];
}

/** Bounds applied by the host before a Sidechat context leaves the plugin. */
export const PLUGIN_SIDECHAT_LIMITS = {
  summaryChars: 4000,
  stateJsonBytes: 64 * 1024,
  selectionItems: 200,
  titleChars: 200,
  idChars: 128,
  instanceKeyChars: 256,
  snapshotChars: 512 * 1024,
} as const;

/** Prompt-rendering bounds applied by `formatSidechatPromptBlock` to keep turn prompts compact. */
export const PLUGIN_SIDECHAT_PROMPT_LIMITS = {
  statePromptChars: 8_000,
  selectionPromptItems: 40,
  selectionItemDataChars: 400,
} as const;

/** Fenced code-block language tag for model → plugin SideChat writeback directives. */
export const SIDECHAT_ACTION_FENCE_LANG = "anna-sidechat-action" as const;

/** One parsed writeback directive extracted from an `anna-sidechat-action` fenced block. */
export interface SidechatActionDirective {
  pluginId: string;
  action: string;
  payload?: unknown;
  targetIds?: string[];
  label?: string;
}

function clampSidechatText(raw: unknown, max: number): string {
  const text = typeof raw === "string" ? raw : "";
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Applies `PLUGIN_SIDECHAT_LIMITS` (pure; never throws). */
export function clampSidechatContext(ctx: PluginSidechatContext): PluginSidechatContext {
  const out: PluginSidechatContext = {
    ...ctx,
    pluginId: clampSidechatText(ctx.pluginId, PLUGIN_SIDECHAT_LIMITS.idChars).trim(),
    pluginVersion: clampSidechatText(ctx.pluginVersion, 64),
    instanceKey: clampSidechatText(ctx.instanceKey, PLUGIN_SIDECHAT_LIMITS.instanceKeyChars),
    workspaceId: clampSidechatText(ctx.workspaceId, PLUGIN_SIDECHAT_LIMITS.idChars),
    title: clampSidechatText(ctx.title, PLUGIN_SIDECHAT_LIMITS.titleChars),
    summary: clampSidechatText(ctx.summary, PLUGIN_SIDECHAT_LIMITS.summaryChars),
    selection: Array.isArray(ctx.selection)
      ? ctx.selection.slice(0, PLUGIN_SIDECHAT_LIMITS.selectionItems)
      : [],
    revision:
      typeof ctx.revision === "number" && Number.isFinite(ctx.revision) && ctx.revision >= 0
        ? Math.floor(ctx.revision)
        : 0,
    capturedAt:
      typeof ctx.capturedAt === "number" && Number.isFinite(ctx.capturedAt) && ctx.capturedAt >= 0
        ? ctx.capturedAt
        : 0,
  };
  if (out.state !== undefined) {
    let size = Number.POSITIVE_INFINITY;
    try {
      size = JSON.stringify(out.state).length;
    } catch {
      // non-serialisable -> drop
    }
    if (size > PLUGIN_SIDECHAT_LIMITS.stateJsonBytes) delete out.state;
  }
  if (out.snapshot !== undefined) {
    const snap = out.snapshot;
    if (!snap || typeof snap !== "object") {
      delete out.snapshot;
    } else {
      const nextSnap: NonNullable<PluginSidechatContext["snapshot"]> = {};
      if (typeof snap.svg === "string" && snap.svg.length <= PLUGIN_SIDECHAT_LIMITS.snapshotChars) {
        nextSnap.svg = snap.svg;
      }
      if (
        typeof snap.pngDataUrl === "string" &&
        snap.pngDataUrl.length <= PLUGIN_SIDECHAT_LIMITS.snapshotChars
      ) {
        nextSnap.pngDataUrl = snap.pngDataUrl;
      }
      if (typeof snap.width === "number" && Number.isFinite(snap.width) && snap.width >= 0) {
        nextSnap.width = snap.width;
      }
      if (typeof snap.height === "number" && Number.isFinite(snap.height) && snap.height >= 0) {
        nextSnap.height = snap.height;
      }
      if (Object.keys(nextSnap).length > 0) {
        out.snapshot = nextSnap;
      } else {
        delete out.snapshot;
      }
    }
  }
  return out;
}

function escapeSidechatXmlAttr(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/[\r\n]+/g, " ")
    .trim();
}

function sanitizeSidechatTagBody(raw: string): string {
  return raw.replace(/<\/plugin_sidechat_context\b/gi, "&lt;/plugin_sidechat_context");
}

/**
 * Formats a clamped, injection-safe `<plugin_sidechat_context ...>` prompt block for LLM turns
 * and concisely documents the `anna-sidechat-action` fenced writeback protocol.
 */
export function formatSidechatPromptBlock(ctx: PluginSidechatContext): string {
  const safe = clampSidechatContext(ctx);
  const attrs: string[] = [`pluginId="${escapeSidechatXmlAttr(safe.pluginId)}"`];
  if (safe.pluginVersion) attrs.push(`version="${escapeSidechatXmlAttr(safe.pluginVersion)}"`);
  if (safe.instanceKey) attrs.push(`instanceKey="${escapeSidechatXmlAttr(safe.instanceKey)}"`);
  if (safe.title) attrs.push(`title="${escapeSidechatXmlAttr(safe.title)}"`);
  attrs.push(`revision="${safe.revision}"`);

  const sections: string[] = [];

  const summary = safe.summary.trim();
  if (summary) {
    sections.push(`Summary:\n${sanitizeSidechatTagBody(summary)}`);
  }

  if (safe.selection.length > 0) {
    const shown = safe.selection.slice(0, PLUGIN_SIDECHAT_PROMPT_LIMITS.selectionPromptItems);
    const lines = shown.map((item) => {
      let dataSuffix = "";
      if (item.data !== undefined) {
        try {
          const rawJson = JSON.stringify(item.data);
          if (rawJson) {
            const clipped =
              rawJson.length > PLUGIN_SIDECHAT_PROMPT_LIMITS.selectionItemDataChars
                ? `${rawJson.slice(0, PLUGIN_SIDECHAT_PROMPT_LIMITS.selectionItemDataChars - 1)}…`
                : rawJson;
            dataSuffix = ` ${clipped}`;
          }
        } catch {
          dataSuffix = "";
        }
      }
      return `- [${item.kind}] ${item.label} (id=${item.id})${dataSuffix}`;
    });
    if (safe.selection.length > shown.length) {
      lines.push(`- … (+${safe.selection.length - shown.length} more selected items)`);
    }
    sections.push(`Selection (${safe.selection.length}):\n${sanitizeSidechatTagBody(lines.join("\n"))}`);
  }

  if (safe.state !== undefined) {
    try {
      const stateJson = JSON.stringify(safe.state);
      if (stateJson) {
        const clippedState =
          stateJson.length > PLUGIN_SIDECHAT_PROMPT_LIMITS.statePromptChars
            ? `${stateJson.slice(0, PLUGIN_SIDECHAT_PROMPT_LIMITS.statePromptChars - 1)}…`
            : stateJson;
        sections.push(`State:\n${sanitizeSidechatTagBody(clippedState)}`);
      }
    } catch {
      // ignore non-serializable state
    }
  }

  sections.push(
    [
      "Writeback Protocol:",
      "To mutate or drive the anchored right-panel plugin, emit one or more fenced JSON blocks in your reply:",
      `\`\`\`${SIDECHAT_ACTION_FENCE_LANG}`,
      `{"pluginId":${JSON.stringify(safe.pluginId)},"action":"<action_name>","payload":{}}`,
      "```",
    ].join("\n"),
  );

  return `<plugin_sidechat_context ${attrs.join(" ")}>\n${sections.join("\n\n")}\n</plugin_sidechat_context>`;
}

const SIDECHAT_ACTION_FENCE_RE =
  /^[ \t]*(`{3,})[ \t]*anna-sidechat-action[ \t]*\r?\n([\s\S]*?)(?:\r?\n)?^[ \t]*\1[ \t]*\r?$/gim;

function normalizeParsedSidechatAction(raw: unknown): SidechatActionDirective | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const pluginId = typeof obj.pluginId === "string" ? obj.pluginId.trim() : "";
  const action = typeof obj.action === "string" ? obj.action.trim() : "";
  if (!pluginId || !action) return null;

  const directive: SidechatActionDirective = { pluginId, action };
  if ("payload" in obj && obj.payload !== undefined) {
    directive.payload = obj.payload;
  }
  if (Array.isArray(obj.targetIds)) {
    const ids = obj.targetIds
      .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      .map((id) => id.trim());
    if (ids.length > 0) directive.targetIds = ids;
  }
  if (typeof obj.label === "string" && obj.label.trim().length > 0) {
    directive.label = obj.label.trim();
  }
  return directive;
}

/**
 * Safely extracts valid `anna-sidechat-action` writeback directives from a model reply.
 * Tolerates malformed JSON and invalid entries without throwing; a single failure never blocks other blocks.
 */
export function extractSidechatActions(text: string): SidechatActionDirective[] {
  if (typeof text !== "string" || !text || !/anna-sidechat-action/i.test(text)) {
    return [];
  }
  const actions: SidechatActionDirective[] = [];
  SIDECHAT_ACTION_FENCE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SIDECHAT_ACTION_FENCE_RE.exec(text)) !== null) {
    const body = (match[2] ?? "").trim();
    if (!body) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      continue;
    }
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        const normalized = normalizeParsedSidechatAction(entry);
        if (normalized) actions.push(normalized);
      }
    } else {
      const normalized = normalizeParsedSidechatAction(parsed);
      if (normalized) actions.push(normalized);
    }
  }
  return actions;
}

/**
 * Strips `anna-sidechat-action` fenced blocks from an assistant reply for clean UI display,
 * preserving ordinary prose and all other code blocks verbatim.
 */
export function stripSidechatActionBlocks(text: string): string {
  if (typeof text !== "string" || !text || !/anna-sidechat-action/i.test(text)) {
    return typeof text === "string" ? text : "";
  }
  SIDECHAT_ACTION_FENCE_RE.lastIndex = 0;
  let stripped = false;
  const replaced = text.replace(SIDECHAT_ACTION_FENCE_RE, () => {
    stripped = true;
    return "";
  });
  if (!stripped) return text;
  return replaced.replace(/(?:\r?\n){3,}/g, "\n\n").trim();
}

/* ------------------------------------------------------------------------------------------ */
/* Host 2.0 · independent window mode (`window` capability)                                    */
/* ------------------------------------------------------------------------------------------ */

/** Where the plugin's single live panel is shown: the right pane, or its own desktop window. */
export type PluginWindowMode = "docked" | "window";

/** User-configured default open target for a plugin (`docked` = right sidebar, `window` = independent window). */
export type PluginDefaultOpenMode = PluginWindowMode;

export const DEFAULT_PLUGIN_OPEN_MODE: PluginDefaultOpenMode = "docked";

export function normalizePluginOpenMode(raw: unknown): PluginDefaultOpenMode {
  return raw === "window" ? "window" : DEFAULT_PLUGIN_OPEN_MODE;
}

/** Desktop window id of a detached plugin panel (one window per plugin id). */
export function pluginWindowId(pluginId: string): string {
  return `plugin:${pluginId}`;
}

/* ------------------------------------------------------------------------------------------ */
/* Host 2.0 · plugin agent channel (`agents` capability; daemon RPC `plugin.agent.*`)          */
/* ------------------------------------------------------------------------------------------ */

/**
 * Who a plugin can talk to. Every plugin session is an ISOLATED conversation (own SQLite rows, own CLI
 * session) keyed by `(pluginId, agentId, scopeKey)`: it never reads from or writes to the ANNA global
 * orchestrator's main conversation, a Worker's task transcript or its CLI session.
 * - `orchestrator`: ANNA 总控's CLI / model / persona.
 * - `worker` / `companion`: a project agent's CLI / model / persona (role + task title).
 * - `assistant`: a plugin-scoped assistant profile created via `host.agents.create` (name/role/instructions).
 */
export type PluginAgentKind = "orchestrator" | "worker" | "companion" | "assistant";

export const PLUGIN_AGENT_ORCHESTRATOR_ID = "anna" as const;

export interface PluginAgentInfo {
  /** `anna` | a project agent id (`sa_…`) | an assistant profile id (`pa_…`). */
  id: string;
  name: string;
  kind: PluginAgentKind;
  role?: string;
  description?: string;
  projectId?: string;
  projectName?: string;
  cliDriver?: string;
  modelId?: string;
  /** `false`: listed for context but cannot open a session now. */
  available: boolean;
  /** Plugin that created this assistant profile (`assistant` only). */
  createdByPlugin?: string;
}

export interface PluginAgentCreateSpec {
  name: string;
  role?: string;
  /** Persona / standing instructions (becomes the session's system prompt). */
  instructions?: string;
}

/** A "引用标签" attached to a message: a plugin object the user pinned into the conversation. */
export interface PluginAgentRef {
  id: string;
  /** Plugin-defined kind (`point`, `circle`, `function`, `slide`, …). */
  kind: string;
  /** Short chip label (`点 A`, `圆 c`). */
  label: string;
  data?: PluginJsonValue;
}

export type PluginAgentMessageRole = "user" | "assistant" | "system";

export interface PluginAgentMessage {
  id: string;
  role: PluginAgentMessageRole;
  text: string;
  /** `true` while an assistant reply is still streaming (text grows, same `id`). */
  streaming?: boolean;
  /** ms epoch */
  at: number;
  refs?: PluginAgentRef[];
  /** Assistant turn failed (`text` holds the error summary). */
  error?: boolean;
}

export interface PluginAgentSessionInfo {
  id: string;
  pluginId: string;
  agentId: string;
  scopeKey: string;
  title?: string;
  createdAt: number;
  updatedAt: number;
}

/** Canonical provider list sort order shared between ANNA Settings / ModelPicker and plugins. */
export type PluginProviderSortOrder = "alpha-asc";

/** One model entry exposed to plugin ModelPickers, mirrored from ANNA's live CLI catalog. */
export interface PluginProviderModelInfo {
  id: string;
  label: string;
  providerId: string;
  badge?: string;
  thinkingLevels?: readonly string[];
  supports1M?: boolean;
  contextWindowTokens?: number;
  visibleInPicker: boolean;
  favorite: boolean;
}

/** One enabled & healthy CLI provider exposed to plugins in A–Z display-name order. */
export interface PluginProviderInfo {
  id: string;
  name: string;
  tier: "primary" | "optional";
  version?: string;
  protocol?: "ACP" | "stream-json";
  enabled: boolean;
  healthy: boolean;
  defaultModelId: string;
  defaultThinking: string;
  defaultContext: string;
  defaultFast: boolean;
  models: PluginProviderModelInfo[];
}

/** Live snapshot of enabled CLI providers & visible models, synced with Settings → 服务商. */
export interface PluginProviderCatalogSnapshot {
  sortOrder: PluginProviderSortOrder;
  enabledProviders: PluginProviderInfo[];
  models: PluginProviderModelInfo[];
  revision: number;
}

/** Deterministic A–Z display-name sort matching ANNA Settings → 服务商 & ModelPicker. */
export function sortPluginProvidersAlpha<T extends { id: string; name?: string }>(
  providers: readonly T[],
): T[] {
  return [...providers].sort((a, b) => {
    const labelA = (a.name ?? a.id).trim();
    const labelB = (b.name ?? b.id).trim();
    const byLabel = labelA.localeCompare(labelB, "en", { sensitivity: "base" });
    if (byLabel !== 0) return byLabel;
    return a.id.localeCompare(b.id, "en", { sensitivity: "base" });
  });
}

export const PLUGIN_AGENT_LIMITS = {
  scopeKeyChars: 200,
  textChars: 20_000,
  contextChars: 24_000,
  refs: 50,
  refJsonChars: 4_000,
  historyMessages: 200,
  nameChars: 40,
  instructionsChars: 8_000,
} as const;

function clampText(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * The prompt a plugin turn sends to the agent CLI: plugin context preamble + attached refs + the user's
 * text. Only `text` (and the refs) are stored as the visible user message; the preamble is per-turn.
 */
export function buildPluginAgentTurnPrompt(input: { text: string; context?: string | null; refs?: readonly PluginAgentRef[] | null }): string {
  const parts: string[] = [];
  const context = (input.context ?? "").trim();
  if (context) parts.push(`<plugin_context>\n${clampText(context, PLUGIN_AGENT_LIMITS.contextChars)}\n</plugin_context>`);
  const refs = (input.refs ?? []).slice(0, PLUGIN_AGENT_LIMITS.refs);
  if (refs.length > 0) {
    const lines = refs.map((r) => {
      let data = "";
      if (r.data !== undefined) {
        try {
          data = ` ${clampText(JSON.stringify(r.data), PLUGIN_AGENT_LIMITS.refJsonChars)}`;
        } catch {
          data = "";
        }
      }
      return `- [${r.kind}] ${r.label} (id=${r.id})${data}`;
    });
    parts.push(`<attached_refs>\n${lines.join("\n")}\n</attached_refs>`);
  }
  parts.push(clampText(input.text.trim(), PLUGIN_AGENT_LIMITS.textChars));
  return parts.join("\n\n");
}

/** Bounds + shape check for refs coming from a plugin (drops malformed entries). */
export function sanitizePluginAgentRefs(raw: unknown): PluginAgentRef[] {
  if (!Array.isArray(raw)) return [];
  const out: PluginAgentRef[] = [];
  for (const r of raw) {
    if (out.length >= PLUGIN_AGENT_LIMITS.refs) break;
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    if (typeof o.id !== "string" || typeof o.kind !== "string" || typeof o.label !== "string") continue;
    const ref: PluginAgentRef = { id: o.id.slice(0, 200), kind: o.kind.slice(0, 40), label: o.label.slice(0, 120) };
    if (o.data !== undefined) {
      try {
        if (JSON.stringify(o.data).length <= PLUGIN_AGENT_LIMITS.refJsonChars) ref.data = o.data as PluginJsonValue;
      } catch {
        // non-serialisable -> drop data
      }
    }
    out.push(ref);
  }
  return out;
}

/* ------------------------------------------------------------------------------------------ */
/* Native math typesetting (RaTeX via patched nsh-base; see scripts/patch-nsh-render.ps1)      */
/* ------------------------------------------------------------------------------------------ */

/**
 * A typeset formula in points, y-down, origin at the top-left of its box; the baseline sits at
 * `y = height`, the box spans `height + depth`. `fill`/`stroke` `null` = current color.
 */
export interface PluginMathLayout {
  width: number;
  /** Ascent above the baseline. */
  height: number;
  /** Descent below the baseline. */
  depth: number;
  /** Fill items carry `fill`, stroke items carry `stroke` + `lineWidth`. */
  items: Array<{ d: string; fill?: string | null; stroke?: string | null; lineWidth?: number }>;
  /** Glyphs the KaTeX fonts lack (CJK...): draw with the platform text engine at the baseline `y`. */
  texts: Array<{ text: string; x: number; y: number; fontSize: number; color?: string | null }>;
  /** Standalone SVG (`width` × `height + depth + 2*pad`, viewBox starting at `-pad`). */
  svg: string;
  /** Overshoot padding (0.05em) included in `svg` only. */
  pad?: number;
  fontSize?: number;
  /** Family list the native side used for `texts` runs (CJK fallback). */
  fontFamily?: string;
}

/* ------------------------------------------------------------------------------------------ */
/* Plugin Launch Shortcuts (manifest.defaultShortcut, normalization, conflicts & resolution)   */
/* ------------------------------------------------------------------------------------------ */

export type PluginShortcutValidationReason = "empty" | "modifier_required" | "invalid_key" | "reserved";

export type PluginShortcutValidationResult =
  | { ok: true; canonical: string }
  | { ok: false; reason: PluginShortcutValidationReason };

const SHORTCUT_MOD_ALIASES: Readonly<Record<string, "ctrl" | "alt" | "shift" | "meta">> = {
  ctrl: "ctrl",
  control: "ctrl",
  mod: "ctrl",
  cmdorctrl: "ctrl",
  alt: "alt",
  option: "alt",
  opt: "alt",
  shift: "shift",
  meta: "meta",
  cmd: "meta",
  command: "meta",
  super: "meta",
  win: "meta",
};

const SHORTCUT_MOD_ORDER = ["ctrl", "alt", "shift", "meta"] as const;

const SHORTCUT_KEY_ALIASES: Readonly<Record<string, string>> = {
  " ": "space",
  spacebar: "space",
  space: "space",
  return: "enter",
  enter: "enter",
  tab: "tab",
  arrowup: "up",
  up: "up",
  arrowdown: "down",
  down: "down",
  arrowleft: "left",
  left: "left",
  arrowright: "right",
  right: "right",
  home: "home",
  end: "end",
  pageup: "pageup",
  pagedown: "pagedown",
  insert: "insert",
  delete: "delete",
  del: "delete",
  backspace: "backspace",
  "=": "plus",
  plus: "plus",
  "-": "minus",
  minus: "minus",
  "`": "`",
  "[": "[",
  "]": "]",
  "\\": "\\",
  ";": ";",
  "'": "'",
  ",": ",",
  ".": ".",
  "/": "/",
};

const SHORTCUT_CODE_TO_KEY: Readonly<Record<string, string>> = {
  Space: "space",
  Enter: "enter",
  Tab: "tab",
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  Home: "home",
  End: "end",
  PageUp: "pageup",
  PageDown: "pagedown",
  Insert: "insert",
  Delete: "delete",
  Backspace: "backspace",
  Backquote: "`",
  Minus: "minus",
  Equal: "plus",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
};

const MODIFIER_ONLY_KEYS = new Set([
  "control",
  "ctrl",
  "shift",
  "alt",
  "option",
  "meta",
  "command",
  "cmd",
  "os",
  "super",
  "win",
  "controlleft",
  "controlright",
  "shiftleft",
  "shiftright",
  "altleft",
  "altright",
  "metaleft",
  "metaright",
]);

/** Platform/OS & core text-editing shortcuts that plugins may never hijack. */
export const RESERVED_PLUGIN_SHORTCUTS: ReadonlySet<string> = new Set([
  "ctrl+q",
  "alt+f4",
  "f11",
  "meta+q",
  "meta+h",
  "meta+m",
  "ctrl+meta+f",
  "ctrl+c",
  "ctrl+v",
  "ctrl+x",
  "ctrl+a",
  "ctrl+z",
  "ctrl+y",
  "ctrl+shift+z",
]);

function normalizeShortcutMainKey(rawToken: string): string | null {
  const lower = rawToken.trim().toLowerCase();
  if (!lower || MODIFIER_ONLY_KEYS.has(lower)) return null;
  if (/^[a-z0-9]$/.test(lower)) return lower;
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) return lower;
  return SHORTCUT_KEY_ALIASES[lower] ?? null;
}

function isFunctionKeyToken(key: string): boolean {
  return /^f([1-9]|1[0-9]|2[0-4])$/.test(key);
}

/**
 * Validates and canonicalizes a shortcut string into `nsh/keymap` format
 * (`"ctrl+shift+m"`, `"alt+shift+g"`, `"ctrl+alt+1"`, `"f8"`).
 * Requires at least one non-Shift modifier (`ctrl` / `alt` / `meta`) unless the key is a
 * function key (`F1`–`F24`), and rejects reserved OS / core editing shortcuts.
 */
export function validatePluginShortcut(raw: string | null | undefined): PluginShortcutValidationResult {
  const text = (raw ?? "").trim();
  if (!text) return { ok: false, reason: "empty" };
  const parts = text
    .split("+")
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (parts.length === 0) return { ok: false, reason: "empty" };

  const mods = new Set<"ctrl" | "alt" | "shift" | "meta">();
  let mainKey: string | null = null;
  for (const part of parts) {
    const mod = SHORTCUT_MOD_ALIASES[part.toLowerCase()];
    if (mod) {
      mods.add(mod);
      continue;
    }
    if (mainKey !== null) return { ok: false, reason: "invalid_key" };
    const key = normalizeShortcutMainKey(part);
    if (!key) return { ok: false, reason: "invalid_key" };
    mainKey = key;
  }

  if (!mainKey) return { ok: false, reason: "invalid_key" };
  const hasPrimaryMod = mods.has("ctrl") || mods.has("alt") || mods.has("meta");
  if (!hasPrimaryMod && !isFunctionKeyToken(mainKey)) {
    return { ok: false, reason: "modifier_required" };
  }

  const orderedMods = SHORTCUT_MOD_ORDER.filter((m) => mods.has(m));
  const canonical = [...orderedMods, mainKey].join("+");
  if (RESERVED_PLUGIN_SHORTCUTS.has(canonical)) {
    return { ok: false, reason: "reserved" };
  }
  return { ok: true, canonical };
}

/** Returns canonical `nsh/keymap` string (`"ctrl+shift+m"`) or `null` if invalid/reserved. */
export function normalizePluginShortcut(raw: string | null | undefined): string | null {
  const res = validatePluginShortcut(raw);
  return res.ok ? res.canonical : null;
}

const DISPLAY_KEY_LABELS: Readonly<Record<string, string>> = {
  ctrl: "Ctrl",
  alt: "Alt",
  shift: "Shift",
  meta: "Meta",
  space: "Space",
  enter: "Enter",
  tab: "Tab",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  home: "Home",
  end: "End",
  pageup: "PgUp",
  pagedown: "PgDn",
  insert: "Ins",
  delete: "Del",
  backspace: "Backspace",
  plus: "+",
  minus: "-",
};

/** Formats a canonical or raw shortcut into crisp human-readable keycaps (`"Ctrl+Shift+M"`). */
export function formatPluginShortcutDisplay(raw: string | null | undefined): string {
  const canonical = normalizePluginShortcut(raw);
  if (!canonical) return "";
  return canonical
    .split("+")
    .map((part) => {
      if (DISPLAY_KEY_LABELS[part]) return DISPLAY_KEY_LABELS[part];
      if (/^f\d+$/.test(part)) return part.toUpperCase();
      if (part.length === 1) return part.toUpperCase();
      return part;
    })
    .join("+");
}

export interface PluginShortcutKeyEventInput {
  key: string;
  code?: string;
  modifiers?: {
    ctrl?: boolean;
    alt?: boolean;
    shift?: boolean;
    meta?: boolean;
  };
}

export type PluginShortcutRecordOutcome =
  | { kind: "cancel" }
  | { kind: "clear" }
  | { kind: "modifier_only" }
  | { kind: "invalid"; reason: Exclude<PluginShortcutValidationReason, "empty"> }
  | { kind: "shortcut"; shortcut: string };

function mainKeyFromKeyEvent(e: PluginShortcutKeyEventInput): string | null {
  const code = (e.code ?? "").trim();
  if (code) {
    if (/^Key([A-Z])$/.test(code)) return code.slice(3).toLowerCase();
    if (/^Digit([0-9])$/.test(code)) return code.slice(5);
    if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code.toLowerCase();
    if (SHORTCUT_CODE_TO_KEY[code]) return SHORTCUT_CODE_TO_KEY[code];
    if (MODIFIER_ONLY_KEYS.has(code.toLowerCase())) return null;
  }
  return normalizeShortcutMainKey(e.key ?? "");
}

/** Converts a hardware or synthetic `KeyEvent` during shortcut recording into a structured action. */
export function pluginShortcutFromKeyEvent(e: PluginShortcutKeyEventInput): PluginShortcutRecordOutcome {
  const rawKey = (e.key ?? "").trim();
  const lowerKey = rawKey.toLowerCase();
  const lowerCode = (e.code ?? "").trim().toLowerCase();
  const mods = e.modifiers ?? {};
  const hasAnyMod = Boolean(mods.ctrl || mods.alt || mods.shift || mods.meta);

  if ((lowerKey === "escape" || lowerCode === "escape") && !hasAnyMod) {
    return { kind: "cancel" };
  }
  if (
    (lowerKey === "backspace" || lowerKey === "delete" || lowerCode === "backspace" || lowerCode === "delete") &&
    !hasAnyMod
  ) {
    return { kind: "clear" };
  }
  if (MODIFIER_ONLY_KEYS.has(lowerKey) || (lowerCode && MODIFIER_ONLY_KEYS.has(lowerCode))) {
    return { kind: "modifier_only" };
  }

  const mainKey = mainKeyFromKeyEvent(e);
  if (!mainKey) return { kind: "invalid", reason: "invalid_key" };

  const tokens: string[] = [];
  if (mods.ctrl) tokens.push("ctrl");
  if (mods.alt) tokens.push("alt");
  if (mods.shift) tokens.push("shift");
  if (mods.meta) tokens.push("meta");
  tokens.push(mainKey);

  const validated = validatePluginShortcut(tokens.join("+"));
  if (!validated.ok) {
    return {
      kind: "invalid",
      reason: validated.reason === "empty" ? "invalid_key" : validated.reason,
    };
  }
  return { kind: "shortcut", shortcut: validated.canonical };
}

export interface PluginShortcutEntryInput {
  id: string;
  enabled?: boolean;
  defaultShortcut?: string;
}

export type PluginShortcutSource = "custom" | "default" | "cleared" | "conflict_default" | "none";

export interface ResolvedPluginShortcut {
  shortcut: string | null;
  source: PluginShortcutSource;
  /** Plugin ID holding the conflicting shortcut when `source === "conflict_default"`. */
  conflictWith?: string;
}

/**
 * Resolves effective shortcuts across all registered plugins with deterministic conflict handling:
 * 1. User custom overrides (`overrides[id]` = canonical string) always win.
 * 2. User explicit clears (`overrides[id] === null` or `""`) suppress `manifest.defaultShortcut`.
 * 3. Remaining `manifest.defaultShortcut` entries apply only when unclaimed by any other plugin.
 */
export function resolveEffectivePluginShortcuts(
  entries: readonly PluginShortcutEntryInput[],
  overrides: Readonly<Record<string, string | null | undefined>>,
): Record<string, ResolvedPluginShortcut> {
  const out: Record<string, ResolvedPluginShortcut> = {};
  const claimedBy = new Map<string, string>();

  // Pass 1: user custom overrides & explicit clears take absolute precedence.
  for (const entry of entries) {
    if (!Object.prototype.hasOwnProperty.call(overrides, entry.id)) continue;
    const raw = overrides[entry.id];
    if (raw === null || raw === "") {
      out[entry.id] = { shortcut: null, source: "cleared" };
      continue;
    }
    const canonical = normalizePluginShortcut(raw);
    if (!canonical) {
      out[entry.id] = { shortcut: null, source: "none" };
      continue;
    }
    const existingOwner = claimedBy.get(canonical);
    if (existingOwner && existingOwner !== entry.id) {
      out[entry.id] = { shortcut: null, source: "conflict_default", conflictWith: existingOwner };
      continue;
    }
    claimedBy.set(canonical, entry.id);
    out[entry.id] = { shortcut: canonical, source: "custom" };
  }

  // Pass 2: fallback to manifest.defaultShortcut when unclaimed and not explicitly overridden/cleared.
  for (const entry of entries) {
    if (out[entry.id]) continue;
    const canonical = normalizePluginShortcut(entry.defaultShortcut);
    if (!canonical) {
      out[entry.id] = { shortcut: null, source: "none" };
      continue;
    }
    const existingOwner = claimedBy.get(canonical);
    if (existingOwner && existingOwner !== entry.id) {
      out[entry.id] = { shortcut: null, source: "conflict_default", conflictWith: existingOwner };
      continue;
    }
    claimedBy.set(canonical, entry.id);
    out[entry.id] = { shortcut: canonical, source: "default" };
  }

  return out;
}

/** Checks whether `candidateRaw` conflicts with another plugin's effective shortcut. */
export function findPluginShortcutConflict(
  pluginId: string,
  candidateRaw: string,
  entries: readonly PluginShortcutEntryInput[],
  overrides: Readonly<Record<string, string | null | undefined>>,
): { conflictPluginId: string } | null {
  const canonical = normalizePluginShortcut(candidateRaw);
  if (!canonical) return null;
  const resolved = resolveEffectivePluginShortcuts(entries, overrides);
  for (const [otherId, info] of Object.entries(resolved)) {
    if (otherId !== pluginId && info.shortcut === canonical) {
      return { conflictPluginId: otherId };
    }
  }
  return null;
}

// ============================================================================
// Wave 3 N-P1-3: Plugin Protocol 2.0
// (consentFingerprint re-consent, Closed-Set Event Bus, `@plugin` Toolization)
// ============================================================================

export const PLUGIN_PROTOCOL_V2_VERSION = 2 as const;

/** Strict server-side closed set of plugin-subscribable events (no firehose or wildcard subscriptions). */
export const PLUGIN_CLOSED_EVENT_TOPICS = [
  "worker.statusChanged",
  "taskCard.updated",
  "merge.completed",
  "decision.opened",
] as const;

export type PluginClosedEventTopic = (typeof PLUGIN_CLOSED_EVENT_TOPICS)[number];

export const PLUGIN_CLOSED_EVENT_TOPIC_SET: ReadonlySet<string> = new Set<string>(
  PLUGIN_CLOSED_EVENT_TOPICS,
);

export interface PluginDeclaredToolDTO {
  /** Tool identifier exposed to ANNA / authorized Bots as `@<plugin>.<name>`. */
  name: string;
  description: string;
  readOnly?: boolean;
  inputSchema?: Record<string, unknown>;
}

export interface PluginV2CapabilityManifest {
  /** Canonical `<publisher>.<id>` plugin identifier. */
  canonicalId: string;
  version: string;
  permissions: string[];
  subscribedEvents: PluginClosedEventTopic[];
  tools: PluginDeclaredToolDTO[];
}

export interface PluginConsentStateDTO {
  canonicalId: string;
  currentFingerprint: string;
  approvedFingerprint: string | null;
  approved: boolean;
  requiresReconsent: boolean;
}

/**
 * Validates that every requested event topic belongs to `PLUGIN_CLOSED_EVENT_TOPICS`.
 * Rejects wildcard (`*`) or arbitrary internal firehose events.
 */
export function validatePluginEventSubscriptions(topics: readonly string[]): {
  valid: boolean;
  accepted: PluginClosedEventTopic[];
  rejected: string[];
} {
  const accepted: PluginClosedEventTopic[] = [];
  const rejected: string[] = [];
  const seen = new Set<string>();
  for (const raw of topics) {
    const t = raw.trim();
    if (!t) continue;
    if (PLUGIN_CLOSED_EVENT_TOPIC_SET.has(t)) {
      if (!seen.has(t)) {
        seen.add(t);
        accepted.push(t as PluginClosedEventTopic);
      }
    } else {
      rejected.push(t);
    }
  }
  return { valid: rejected.length === 0, accepted, rejected };
}

/**
 * Deterministic canonical capability fingerprint (works synchronously in Bun, QuickJS, and Browser).
 * Any upgrade adding/changing permissions, subscribed events, or declared `@plugin` tools produces
 * a new `consentFingerprint`, automatically revoking old consent until the user re-signs!
 */
function canonicalizeJsonValue(val: unknown): unknown {
  if (Array.isArray(val)) return val.map(canonicalizeJsonValue);
  if (val && typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(val as Record<string, unknown>).sort()) {
      out[k] = canonicalizeJsonValue((val as Record<string, unknown>)[k]);
    }
    return out;
  }
  return val;
}

/** Pure-TS RFC 6234 SHA-256 (synchronous, zero Node/WebCrypto deps — identical across Bun, QuickJS, and Browser). */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function utf8Bytes(str: string): Uint8Array {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(str);
  }
  const out: number[] = [];
  for (let i = 0; i < str.length; i += 1) {
    let cp = str.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
      const lo = str.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
        i += 1;
      }
    }
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  }
  return new Uint8Array(out);
}

function sha256HexSync(input: string): string {
  const bytes = utf8Bytes(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = ((w[i - 15]! >>> 7) | (w[i - 15]! << 25)) ^ ((w[i - 15]! >>> 18) | (w[i - 15]! << 14)) ^ (w[i - 15]! >>> 3);
      const s1 = ((w[i - 2]! >>> 17) | (w[i - 2]! << 15)) ^ ((w[i - 2]! >>> 19) | (w[i - 2]! << 13)) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((x) => x.toString(16).padStart(8, "0")).join("");
}

export function computePluginConsentFingerprint(input: {
  canonicalId: string;
  permissions: readonly string[];
  subscribedEvents: readonly string[];
  tools: readonly Pick<PluginDeclaredToolDTO, "name" | "readOnly" | "description" | "inputSchema">[];
}): string {
  const canonicalPayload = JSON.stringify({
    v: PLUGIN_PROTOCOL_V2_VERSION,
    id: input.canonicalId.trim().toLowerCase(),
    permissions: [...new Set(input.permissions.map((p) => p.trim()).filter(Boolean))].sort(),
    events: [...new Set(input.subscribedEvents.map((e) => e.trim()).filter(Boolean))].sort(),
    // P0-13 / R2-P0-09: Cover full tool `description`, canonical `inputSchema`, and strictly match
    // runtime default `readOnly: t.readOnly !== false` (so omitting `readOnly` hashes as `true`, never `false`!)
    tools: [...input.tools]
      .map((t) => ({
        name: t.name.trim(),
        readOnly: t.readOnly !== false,
        description: (t.description ?? "").trim(),
        inputSchema: t.inputSchema ? canonicalizeJsonValue(t.inputSchema) : null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  });
  return `cfp2_${sha256HexSync(canonicalPayload)}`;
}

export function evaluatePluginConsentState(
  manifest: Pick<PluginV2CapabilityManifest, "canonicalId" | "permissions" | "subscribedEvents" | "tools">,
  approvedFingerprint: string | null | undefined,
): PluginConsentStateDTO {
  const currentFingerprint = computePluginConsentFingerprint(manifest);
  const approved = Boolean(approvedFingerprint && approvedFingerprint === currentFingerprint);
  return {
    canonicalId: manifest.canonicalId,
    currentFingerprint,
    approvedFingerprint: approvedFingerprint ?? null,
    approved,
    requiresReconsent: !approved,
  };
}
