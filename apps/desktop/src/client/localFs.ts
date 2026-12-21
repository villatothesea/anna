import fs from "fs/promises";
import { isVideoFilePath } from "../../../../packages/shared/src/media";
import { parseSkillFrontmatter } from "../../../../packages/shared/src/skills";
import { getDemoFixtures } from "./demoFixtures";

export { isVideoFilePath };

export type LocalFileKind = "dir" | "code" | "md" | "img";

export interface LocalDirEntry {
  name: string;
  fullPath: string;
  kind: LocalFileKind;
  ext: string;
}

export const IMAGE_FILE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "ico"]);
const IMAGE_EXTS = IMAGE_FILE_EXTS;
export const HTML_FILE_EXTS = new Set(["html", "htm"]);
export const MD_FILE_EXTS = new Set(["md", "mdx", "markdown"]);
const MD_EXTS = MD_FILE_EXTS;

/**
 * Code, config, and plain-text extensions eligible for direct right-pane reading
 * when clicked from chat replies. Images use ImageLightbox; HTML/PDF/archives use OS open/reveal.
 */
export const RIGHT_PANE_TEXT_EXTS = new Set([
  "md",
  "mdx",
  "markdown",
  "ts",
  "tsx",
  "mts",
  "cts",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "json",
  "jsonc",
  "json5",
  "toml",
  "yaml",
  "yml",
  "xml",
  "ini",
  "cfg",
  "conf",
  "env",
  "properties",
  "txt",
  "text",
  "log",
  "csv",
  "tsv",
  "css",
  "scss",
  "sass",
  "less",
  "sql",
  "graphql",
  "gql",
  "proto",
  "sh",
  "bash",
  "zsh",
  "fish",
  "ps1",
  "psm1",
  "psd1",
  "bat",
  "cmd",
  "py",
  "rb",
  "php",
  "rs",
  "go",
  "java",
  "kt",
  "kts",
  "swift",
  "dart",
  "scala",
  "lua",
  "zig",
  "c",
  "h",
  "cpp",
  "cc",
  "cxx",
  "hpp",
  "hh",
  "cs",
  "vue",
  "svelte",
  "astro",
  "diff",
  "patch",
  "lock",
  "gitignore",
  "gitattributes",
  "editorconfig",
  "npmrc",
  "prettierrc",
  "eslintrc",
  "dockerfile",
]);

const EXTENSIONLESS_TEXT_BASENAMES = new Set([
  "dockerfile",
  "makefile",
  "procfile",
  "readme",
  "license",
  "changelog",
  "agents",
  "claude",
]);

/**
 * Returns true when `pathOrUrl` points to a code, plain-text, or Markdown file
 * that should open directly in the right-pane reader on click.
 */
export function isRightPanePreviewableFile(pathOrUrl: string): boolean {
  const trimmed = pathOrUrl.trim();
  if (!trimmed) return false;
  const clean = trimmed.split(/[?#]/)[0] ?? trimmed;
  if (isImageFilePath(clean)) return false;
  const ext = extOf(clean);
  if (ext) {
    return RIGHT_PANE_TEXT_EXTS.has(ext);
  }
  const base = (clean.split(/[\\/]/).pop() ?? "").toLowerCase();
  if (!base) return false;
  if (base.startsWith(".") && base.length > 1) {
    return RIGHT_PANE_TEXT_EXTS.has(base.slice(1));
  }
  return EXTENSIONLESS_TEXT_BASENAMES.has(base);
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  ico: "image/x-icon",
};

const MAX_LOCAL_IMAGE_DATA_URL_BYTES = 16 * 1024 * 1024;

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "target",
  ".nsh",
  "dist",
  ".next",
]);

export function extOf(name: string): string {
  const idx = name.lastIndexOf(".");
  if (idx <= 0 || idx === name.length - 1) return "";
  return name.slice(idx + 1).toLowerCase();
}

const SKILL_MD_BASENAME_RE = /^skill\.md$/i;

/** Returns true when `nameOrPath` points to a `SKILL.md` entrypoint (case-insensitive). */
export function isSkillMdFileName(nameOrPath: string): boolean {
  const clean = stripFileUriPath(nameOrPath).split(/[?#]/)[0] ?? "";
  const base = clean.split(/[\\/]/).pop()?.trim() ?? "";
  return SKILL_MD_BASENAME_RE.test(base);
}

/**
 * Extracts the immediate parent directory segment of a local file path
 * (e.g. `C:\Users\demo\.agents\skills\agent-reach\SKILL.md` -> `agent-reach`).
 * Returns `null` when there is no valid parent directory (drive root or bare filename).
 */
export function extractParentDirName(rawPath: string): string | null {
  const clean =
    stripFileUriPath(rawPath)
      .split(/[?#]/)[0]
      ?.trim()
      .replace(/[\\/]+$/, "") ?? "";
  if (!clean) return null;
  const segments = clean.split(/[\\/]+/).filter(Boolean);
  if (segments.length < 2) return null;
  const parent = segments[segments.length - 2]?.trim() ?? "";
  if (!parent || parent === "." || parent === ".." || /^[a-zA-Z]:$/.test(parent)) {
    return null;
  }
  return parent;
}

/**
 * Resolves the human-readable reader tab/header label for an opened file.
 *
 * When the target file is `SKILL.md` (case-insensitive):
 * 1. Explicit caller-provided title/name (ignoring generic `"SKILL.md"`),
 * 2. YAML frontmatter `name` from loaded Markdown content (if present & non-generic),
 * 3. Immediate parent directory name (`.../agent-reach/SKILL.md` -> `agent-reach`),
 * 4. Basename fallback (`SKILL.md`).
 *
 * Non-`SKILL.md` files preserve explicit title/name -> fallbackName -> basename.
 */
export function resolveFileViewerDisplayName(params: {
  path: string;
  explicitTitle?: string | null;
  fallbackName?: string | null;
  content?: string | null;
}): string {
  const cleanPath = stripFileUriPath(params.path).trim();
  const pathWithoutAnchor = cleanPath.split(/[?#]/)[0] ?? cleanPath;
  const fileBaseName = pathWithoutAnchor.split(/[\\/]/).pop()?.trim() || cleanPath;
  const explicit = params.explicitTitle?.trim() || "";
  const fallback = params.fallbackName?.trim() || "";

  if (!SKILL_MD_BASENAME_RE.test(fileBaseName)) {
    return explicit || fallback || fileBaseName;
  }

  if (explicit && !SKILL_MD_BASENAME_RE.test(explicit)) {
    return explicit;
  }

  if (fallback && !SKILL_MD_BASENAME_RE.test(fallback)) {
    return fallback;
  }

  const rawMd = params.content ?? "";
  if (rawMd.trim()) {
    const parsed = parseSkillFrontmatter(rawMd, "");
    const fmName = parsed.hasFrontmatter && !parsed.invalidFrontmatter ? parsed.name.trim() : "";
    if (fmName && !SKILL_MD_BASENAME_RE.test(fmName)) {
      return fmName;
    }
  }

  const parentDir = extractParentDirName(pathWithoutAnchor);
  if (parentDir) {
    return parentDir;
  }

  return fileBaseName || "SKILL.md";
}

/**
 * Returns true when `pathOrUrl` ends with a supported image extension
 * (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.bmp`, `.svg`, `.ico`).
 * Handles both URLs with `?query`/`#hash` suffixes and local Windows paths containing `#`.
 */
export function isImageFilePath(pathOrUrl: string): boolean {
  const trimmed = pathOrUrl.trim();
  if (!trimmed) return false;
  if (IMAGE_FILE_EXTS.has(extOf(trimmed))) return true;
  const beforeQuery = trimmed.split(/[?#]/)[0] ?? "";
  return IMAGE_FILE_EXTS.has(extOf(beforeQuery));
}

/**
 * Returns true when `pathOrUrl` points to a local HTML document (`.html` / `.htm`).
 * Strips optional `?query`, `#fragment`, and trailing `:line[:col|-end]` suffixes before checking the extension.
 */
export function isHtmlFilePath(pathOrUrl: string): boolean {
  const trimmed = pathOrUrl.trim();
  if (!trimmed) return false;
  const beforeQueryHash = trimmed.split(/[?#]/)[0] ?? trimmed;
  const beforeLineAnchor = beforeQueryHash.replace(/:\d+(?::\d+|-\d+)?$/, "");
  return HTML_FILE_EXTS.has(extOf(beforeLineAnchor));
}

export function kindOfFile(name: string, isDir: boolean): LocalFileKind {
  if (isDir) return "dir";
  const ext = extOf(name);
  if (MD_EXTS.has(ext)) return "md";
  if (IMAGE_EXTS.has(ext)) return "img";
  return "code";
}

export function languageFromPath(filePath: string): string {
  const ext = extOf(filePath);
  const map: Record<string, string> = {
    ts: "typescript",
    tsx: "tsx",
    mts: "typescript",
    cts: "typescript",
    js: "javascript",
    jsx: "jsx",
    mjs: "javascript",
    cjs: "javascript",
    rs: "rust",
    go: "go",
    py: "python",
    rb: "ruby",
    php: "php",
    java: "java",
    kt: "kotlin",
    kts: "kotlin",
    swift: "swift",
    dart: "dart",
    scala: "scala",
    lua: "lua",
    zig: "zig",
    c: "c",
    h: "c",
    cpp: "cpp",
    cc: "cpp",
    cxx: "cpp",
    hpp: "cpp",
    hh: "cpp",
    cs: "csharp",
    json: "json",
    jsonc: "json",
    json5: "json",
    toml: "toml",
    md: "markdown",
    mdx: "markdown",
    markdown: "markdown",
    html: "html",
    htm: "html",
    xml: "xml",
    vue: "vue",
    svelte: "svelte",
    css: "css",
    scss: "scss",
    sass: "scss",
    less: "less",
    ps1: "powershell",
    psm1: "powershell",
    psd1: "powershell",
    sh: "bash",
    bash: "bash",
    zsh: "bash",
    bat: "bat",
    cmd: "bat",
    sql: "sql",
    graphql: "graphql",
    gql: "graphql",
    proto: "protobuf",
    yaml: "yaml",
    yml: "yaml",
    ini: "ini",
    cfg: "ini",
    conf: "ini",
    env: "dotenv",
    diff: "diff",
    patch: "diff",
  };
  return map[ext] ?? "text";
}

export function normalizeWinPath(p: string): string {
  const trimmed = p.trim().replace(/\//g, "\\");
  if (/^[A-Za-z]:$/.test(trimmed)) return `${trimmed}\\`;
  if (/^[A-Za-z]:\\$/.test(trimmed)) return trimmed;
  return trimmed.replace(/\\+$/, "");
}

export function joinWinPath(base: string, name: string): string {
  const cleanBase = normalizeWinPath(base);
  if (cleanBase.endsWith("\\")) return `${cleanBase}${name}`;
  return `${cleanBase}\\${name}`;
}

export function parentWinPath(p: string): string | null {
  const clean = normalizeWinPath(p);
  if (/^[A-Za-z]:\\$/.test(clean)) return null;
  const idx = clean.lastIndexOf("\\");
  if (idx <= 0) return null;
  const up = clean.slice(0, idx);
  return /^[A-Za-z]:$/.test(up) ? `${up}\\` : up;
}

/** Strips `file://` URI prefix (plus any `?query` / `#fragment`) and safely percent-decodes into a native OS path. */
export function stripFileUriPath(raw: string): string {
  const trimmed = raw.trim();
  if (!/^file:\/\//i.test(trimmed)) return trimmed;
  let body = trimmed.replace(/^file:\/\/\/?/i, "");
  const queryOrHashIdx = body.search(/[?#]/);
  if (queryOrHashIdx >= 0) {
    body = body.slice(0, queryOrHashIdx);
  }
  try {
    body = decodeURIComponent(body);
  } catch {
    // Keep raw path when percent-encoding is malformed
  }
  if (/^[A-Za-z]:[\\/]/.test(body)) {
    return body.replace(/\//g, "\\");
  }
  return body.startsWith("/") ? body : `/${body}`;
}

export interface LocalFileSignature {
  mtimeMs: number;
  size: number;
  /** Canonical version token `"${Math.floor(mtimeMs)}-${size}"` used for cache validation and `?v=` busting. */
  token: string;
}

/** Formats a deterministic cache version token from file `mtimeMs` and byte `size`. */
export function formatFileVersionToken(mtimeMs: number, size: number): string {
  const m = Number.isFinite(mtimeMs) ? Math.max(0, Math.floor(mtimeMs)) : 0;
  const s = Number.isFinite(size) ? Math.max(0, Math.floor(size)) : 0;
  return `${m}-${s}`;
}

/**
 * Appends or replaces a cache-busting `?v=<token>` query parameter on a `file:///` or `http(s)://` URL.
 * Leaves `data:` and `asset:` URLs untouched (their payloads already embed immutable bytes).
 */
export function appendCacheBustQuery(
  url: string,
  versionToken: string | null | undefined,
): string {
  const trimmed = url.trim();
  const token = versionToken?.trim();
  if (!trimmed || !token) return trimmed;
  if (/^(?:data:|asset:)/i.test(trimmed)) return trimmed;
  if (!/^(?:file:\/\/|https?:\/\/)/i.test(trimmed)) return trimmed;

  const hashIdx = trimmed.indexOf("#");
  const baseWithQuery = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const hashPart = hashIdx >= 0 ? trimmed.slice(hashIdx) : "";
  const qIdx = baseWithQuery.indexOf("?");
  if (qIdx < 0) {
    return `${baseWithQuery}?v=${encodeURIComponent(token)}${hashPart}`;
  }
  const base = baseWithQuery.slice(0, qIdx);
  const query = baseWithQuery.slice(qIdx + 1);
  const params = query
    .split("&")
    .filter((part) => part.length > 0 && !part.startsWith("v="));
  params.push(`v=${encodeURIComponent(token)}`);
  return `${base}?${params.join("&")}${hashPart}`;
}

/**
 * Converts a local Windows (`E:\...`, `E:/...`) or POSIX (`/Users/...`) path or `file://` URI
 * into a canonical, segment-encoded `file:///` URI compatible with `nsh 0.9.0` `<Image src>`.
 * Non-file URIs (`data:`, `http://`, `https://`, `asset:`) are returned untouched.
 * Preserves any existing `?query` (such as `?v=<mtime>-<size>`) on `file://` inputs.
 */
export function toFileUri(winPath: string): string {
  const trimmed = winPath.trim();
  if (!trimmed) return "";
  if (/^(?:data:|https?:\/\/|asset:)/i.test(trimmed)) {
    return trimmed;
  }
  let preservedQuery = "";
  if (/^file:\/\//i.test(trimmed)) {
    const hashIdx = trimmed.indexOf("#");
    const beforeHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
    const qIdx = beforeHash.indexOf("?");
    if (qIdx >= 0) {
      preservedQuery = beforeHash.slice(qIdx);
    }
  }
  const plain = /^file:\/\//i.test(trimmed) ? stripFileUriPath(trimmed) : trimmed;
  const normalized = plain.replace(/\\/g, "/");
  const isPosixRoot = normalized.startsWith("/");
  const segments = normalized.split("/");
  const encoded = segments
    .map((seg, idx) => {
      if (!seg) return "";
      if (idx === 0 && /^[A-Za-z]:$/.test(seg)) return seg;
      return encodeURIComponent(seg);
    })
    .join("/");
  const baseUri = isPosixRoot ? `file://${encoded}` : `file:///${encoded}`;
  return preservedQuery ? `${baseUri}${preservedQuery}` : baseUri;
}

/**
 * Normalizes any image source (Windows absolute path, `file:///` URI, POSIX path, `data:`,
 * `http(s)://`, `asset:`) into a valid `<Image src>` URL for `nsh 0.9.0` on Windows & POSIX.
 * When `versionToken` is provided, attaches/replaces `?v=<versionToken>` on `file:///` and
 * `http(s)://` URLs so native image bitmap caches bust cleanly when a file is overwritten in place.
 */
export function resolveLocalImageSrc(raw: string, versionToken?: string | null): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  let resolved: string;
  if (/^(?:data:|https?:\/\/|asset:)/i.test(trimmed)) {
    resolved = trimmed;
  } else if (/^file:\/\//i.test(trimmed) || /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith("/")) {
    resolved = toFileUri(trimmed);
  } else {
    resolved = trimmed;
  }
  return versionToken ? appendCacheBustQuery(resolved, versionToken) : resolved;
}

/**
 * Returns true for ephemeral or daemon-session-bound preview URLs (`blob:` or
 * `http://127.0.0.1:<port>/assets/uploads/...`) that become invalid after restart or port rotation.
 */
export function isEphemeralPreviewUrl(url: string | undefined | null): boolean {
  const trimmed = (url ?? "").trim();
  if (!trimmed) return false;
  if (/^blob:/i.test(trimmed)) return true;
  if (/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/assets\/uploads\//i.test(trimmed)) {
    return true;
  }
  return false;
}

/**
 * Strips dead `blob:` URLs from `previewUrl` while preserving valid persistent URLs.
 */
export function sanitizeAttachmentPreviewUrl(url: string | undefined | null): string | undefined {
  const trimmed = (url ?? "").trim();
  if (!trimmed || /^blob:/i.test(trimmed)) return undefined;
  return trimmed;
}

/**
 * Resolves the most reliable `<Image src>` for a `ChatAttachment`, preventing lost images across
 * restarts, daemon port/token rotations, and dead `blob:` URLs:
 * 1. Disk `path` → canonical encoded `file:///` URI (never expires across daemon restarts)
 * 2. In-memory `dataUrl` → instant base64 render for freshly pasted images before disk hydration
 * 3. Non-ephemeral `previewUrl` → normalized via `resolveLocalImageSrc`
 * 4. Fallback to non-blob `previewUrl` (e.g. live daemon `/assets/uploads/` when `path` is absent)
 */
export function resolveAttachmentImageSrc(att: {
  path?: string;
  dataUrl?: string;
  previewUrl?: string;
  kind?: string;
  name?: string;
}): string {
  if (att.kind && att.kind !== "image" && !isImageFilePath(att.path ?? att.name ?? "")) {
    return "";
  }
  const diskPath = att.path?.trim();
  if (diskPath) {
    return resolveLocalImageSrc(diskPath);
  }
  const dataUrl = att.dataUrl?.trim();
  if (dataUrl) {
    return dataUrl;
  }
  const preview = sanitizeAttachmentPreviewUrl(att.previewUrl);
  if (preview) {
    return resolveLocalImageSrc(preview);
  }
  return "";
}

const SYNTHETIC_ATTACHMENT_PLACEHOLDER_RE =
  /^(?:\[已发送\s*\d+\s*个附件\]|\[Sent\s*\d+\s*attachments?\])$/i;

/** Returns true when a message's text is purely the synthetic attachment-only placeholder. */
export function isSyntheticAttachmentPlaceholder(text: string | undefined | null): boolean {
  return SYNTHETIC_ATTACHMENT_PLACEHOLDER_RE.test((text ?? "").trim());
}

export async function localFileExists(filePath: string): Promise<boolean> {
  const plain = stripFileUriPath(filePath);
  if (!plain) return false;
  try {
    return await fs.exists(plain);
  } catch {
    return false;
  }
}

const statSignatureInFlight = new Map<string, Promise<LocalFileSignature | null>>();

/**
 * Lightweight metadata-only disk signature (`mtimeMs` + `size`) via `fs.stat` (no file body read).
 * Coalesces concurrent in-flight stats for the same path without caching across time so in-place
 * overwrites are detected immediately.
 */
export async function statLocalFileSignature(
  filePath: string,
): Promise<LocalFileSignature | null> {
  const plain = stripFileUriPath(filePath);
  if (!plain) return null;
  const dedupKey = plain.toLowerCase();
  const pending = statSignatureInFlight.get(dedupKey);
  if (pending) return pending;

  const task = (async (): Promise<LocalFileSignature | null> => {
    try {
      const st = await fs.stat(plain);
      if (!st.isFile()) return null;
      const mtimeMs = Number.isFinite(st.mtimeMs) ? st.mtimeMs : 0;
      const size = Number.isFinite(st.size) ? st.size : 0;
      return {
        mtimeMs,
        size,
        token: formatFileVersionToken(mtimeMs, size),
      };
    } catch {
      return null;
    } finally {
      statSignatureInFlight.delete(dedupKey);
    }
  })();

  statSignatureInFlight.set(dedupKey, task);
  return task;
}

function bytesToBase64(bytes: Uint8Array): string {
  const g = globalThis as unknown as {
    Buffer?: { from: (u: Uint8Array) => { toString: (enc: string) => string } };
  };
  if (typeof g.Buffer?.from === "function") {
    return g.Buffer.from(bytes).toString("base64");
  }
  const parts: string[] = [];
  const chunk = 3072;
  for (let i = 0; i < bytes.length; i += chunk) {
    const sub = bytes.subarray(i, Math.min(i + chunk, bytes.length));
    let bin = "";
    for (let j = 0; j < sub.length; j += 1) {
      bin += String.fromCharCode(sub[j]!);
    }
    parts.push(btoa(bin));
  }
  return parts.join("");
}

/**
 * Fallback local disk reader via `nsh` `fs/promises` returning a `data:image/...;base64,...` URL
 * when `<Image>` or daemon RPC fails to load a local image file directly.
 */
export async function readLocalImageAsDataUrl(filePath: string): Promise<string | null> {
  const plain = stripFileUriPath(filePath);
  if (!plain || !isImageFilePath(plain)) return null;
  try {
    const st = await fs.stat(plain);
    if (!st.isFile() || st.size <= 0 || st.size > MAX_LOCAL_IMAGE_DATA_URL_BYTES) {
      return null;
    }
    const bytes = await fs.readFile(plain);
    const ext = extOf(plain);
    const mime = IMAGE_MIME_BY_EXT[ext] ?? "application/octet-stream";
    return `data:${mime};base64,${bytesToBase64(bytes)}`;
  } catch {
    return null;
  }
}

const DRIVE_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");

/**
 * Dynamically probes A:\ through Z:\ using nsh fs/promises to discover
 * all real mounted Windows drives on the host machine (NEVER hardcoded!).
 */
export async function detectLocalDrives(
  allowMockFallback = false,
): Promise<{ drives: string[]; live: boolean }> {
  try {
    const checks = await Promise.all(
      DRIVE_LETTERS.map(async (letter) => {
        const root = `${letter}:\\`;
        try {
          await fs.stat(root);
          return root;
        } catch {
          return null;
        }
      }),
    );
    const found = checks.filter((d): d is string => d !== null);
    if (found.length > 0) {
      return { drives: found, live: true };
    }
  } catch {
    // fall through
  }
  return allowMockFallback ? { drives: ["C:\\", "E:\\"], live: false } : { drives: [], live: false };
}

/** Fallback virtual directory tree used when running in headless tests or restricted fs sandboxes */
const FALLBACK_TREE: Record<string, { name: string; isDir: boolean }[]> = {
  "C:\\workspace\\project": [
    { name: "apps", isDir: true },
    { name: "assets", isDir: true },
    { name: "docs", isDir: true },
    { name: "packages", isDir: true },
    { name: "README.md", isDir: false },
  ],
  "C:\\workspace\\project\\docs": [
    { name: "PROJECT_GOALS.md", isDir: false },
    { name: "BACKEND_BLUEPRINT.md", isDir: false },
    { name: "CODEBASE_REUSE_SURVEY.md", isDir: false },
  ],
  "C:\\workspace\\project\\assets": [
    { name: "anna-wordmark-dark.svg", isDir: false },
    { name: "anna-wordmark-light.svg", isDir: false },
    { name: "anna-logo-dark.svg", isDir: false },
    { name: "anna-logo-light.svg", isDir: false },
    { name: "anna-icon.png", isDir: false },
  ],
  "C:\\workspace\\project\\apps": [
    { name: "desktop", isDir: true },
  ],
  "C:\\workspace\\project\\apps\\desktop": [
    { name: "App.tsx", isDir: false },
    { name: "nsh.json", isDir: false },
    { name: "src", isDir: true },
  ],
  "C:\\workspace\\project\\apps\\desktop\\src": [
    { name: "theme", isDir: true },
    { name: "client", isDir: true },
    { name: "components", isDir: true },
  ],
  "C:\\workspace\\project\\apps\\desktop\\src\\theme": [
    { name: "nord.ts", isDir: false },
  ],
  "C:\\workspace\\project\\packages": [
    { name: "daemon", isDir: true },
  ],
  "C:\\workspace\\project\\packages\\daemon": [
    { name: "decision-gate.ts", isDir: false },
    { name: "env-isolator.ts", isDir: false },
  ],
  "C:\\": [
    { name: "workspace", isDir: true },
  ],
  "C:\\workspace": [
    { name: "project", isDir: true },
    { name: "api-service", isDir: true },
  ],
};

export async function listLocalDirectory(
  dirPath: string,
  allowMockFallback = false,
): Promise<{ entries: LocalDirEntry[]; live: boolean }> {
  const cleanDir = normalizeWinPath(dirPath);
  if (!cleanDir) {
    return { live: false, entries: [] };
  }
  try {
    const dirents = await fs.readdir(cleanDir, { withFileTypes: true });
    const entries: LocalDirEntry[] = dirents
      .filter((d) => !(d.isDirectory() && IGNORED_DIRS.has(d.name)))
      .map((d) => ({
        name: d.name,
        fullPath: joinWinPath(cleanDir, d.name),
        kind: kindOfFile(d.name, d.isDirectory()),
        ext: d.isDirectory() ? "" : extOf(d.name),
      }))
      .sort((a, b) => {
        if (a.kind === "dir" && b.kind !== "dir") return -1;
        if (a.kind !== "dir" && b.kind === "dir") return 1;
        return a.name.localeCompare(b.name);
      });
    return { entries, live: true };
  } catch {
    if (!allowMockFallback) {
      return { live: false, entries: [] };
    }
    const fallback = FALLBACK_TREE[cleanDir] ?? FALLBACK_TREE["C:\\workspace\\project"];
    return {
      live: false,
      entries: fallback.map((item) => ({
        name: item.name,
        fullPath: joinWinPath(cleanDir, item.name),
        kind: kindOfFile(item.name, item.isDir),
        ext: item.isDir ? "" : extOf(item.name),
      })),
    };
  }
}

export async function readLocalTextFile(
  filePath: string,
  allowMockFallback = false,
): Promise<{ content: string; live: boolean }> {
  try {
    const content = await fs.readFile(filePath, "utf8");
    return { content, live: true };
  } catch {
    if (allowMockFallback) {
      const fixtures = getDemoFixtures();
      const baseName = filePath.split(/[\\/]/).pop()?.toLowerCase() ?? "";
      const mdMatch = fixtures?.projectMarkdownDocs.find(
        (d) => d.title.toLowerCase() === baseName || d.path.toLowerCase().endsWith(baseName),
      );
      if (mdMatch) return { content: mdMatch.markdown, live: false };

      const codeMatch = fixtures?.readonlyCodeFiles.find((f) =>
        f.path.toLowerCase().endsWith(baseName),
      );
      if (codeMatch) return { content: codeMatch.content, live: false };
    }

    return {
      live: false,
      content: `// Unable to read file (${filePath})\n// 请确认文件存在且已连接本地 annad 守护进程。`,
    };
  }
}

// ---------------------------------------------------------------------------
// Fast Bounded Workspace Basename Index (for bare filename link resolution)
// ---------------------------------------------------------------------------

const INDEX_IGNORED_DIRS = new Set([
  ...IGNORED_DIRS,
  ".worktrees",
  "build",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  ".turbo",
  ".cache",
]);

const WORKSPACE_INDEX_TTL_MS = 30_000;
const WORKSPACE_INDEX_MAX_DEPTH = 7;
const WORKSPACE_INDEX_MAX_DIRS = 450;
const WORKSPACE_INDEX_MAX_FILES = 5000;

interface WorkspaceIndexEntry {
  map: Map<string, string>;
  ts: number;
}

const workspaceIndexCache = new Map<string, WorkspaceIndexEntry>();
const workspaceIndexInFlight = new Map<string, Promise<Map<string, string>>>();

export function clearWorkspaceBasenameCache(): void {
  workspaceIndexCache.clear();
  workspaceIndexInFlight.clear();
}

function normalizeBaseDir(dirPath: string): { normalized: string; useBackslash: boolean } {
  const trimmed = dirPath.trim();
  const useBackslash = /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.includes("\\");
  if (useBackslash) {
    return { normalized: normalizeWinPath(trimmed), useBackslash: true };
  }
  const cleanPosix = trimmed.replace(/\/+$/, "") || "/";
  return { normalized: cleanPosix, useBackslash: false };
}

function joinDirEntry(base: string, name: string, useBackslash: boolean): string {
  if (useBackslash) return joinWinPath(base, name);
  return base === "/" ? `/${name}` : `${base}/${name}`;
}

function indexFallbackTree(rootDir: string): Map<string, string> {
  const map = new Map<string, string>();
  const cleanRoot = normalizeWinPath(rootDir);
  const queue: string[] = [cleanRoot];
  const visited = new Set<string>();
  while (queue.length > 0) {
    const dir = queue.shift()!;
    const key = dir.toLowerCase();
    if (visited.has(key)) continue;
    visited.add(key);
    const entries = FALLBACK_TREE[dir];
    if (!entries) continue;
    for (const item of entries) {
      const full = joinWinPath(dir, item.name);
      if (item.isDir) {
        queue.push(full);
      } else {
        const lower = item.name.toLowerCase();
        if (!map.has(lower)) map.set(lower, full);
      }
    }
  }
  return map;
}

/**
 * Synchronously returns the cached workspace basename index for `basePath` when still within the
 * 30s TTL, or `null` on cache miss. Lets hot UI components (such as `MarkdownMessage`) resolve
 * bare filenames on the first synchronous render without triggering a redundant async re-parse.
 */
export function getCachedWorkspaceBasenames(
  basePath: string,
  allowMockFallback = false,
): Map<string, string> | null {
  const { normalized } = normalizeBaseDir(basePath);
  if (!normalized) return null;
  const cacheKey = `${normalized.toLowerCase()}::${allowMockFallback ? "mock" : "live"}`;
  const cached = workspaceIndexCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < WORKSPACE_INDEX_TTL_MS) {
    return cached.map;
  }
  return null;
}

/**
 * Breadth-first scans `basePath` (skipping `.git`, `node_modules`, `target`, `.nsh`, `.worktrees`, etc.)
 * and returns a `Map<lowercaseBasename, fullPath>` for resolving bare code/script filenames
 * (e.g. `App.test.tsx`, `package-portable.ps1`) to real workspace files.
 * Cached for 30s per root and deduplicates concurrent scans.
 */
export async function indexWorkspaceBasenames(
  basePath: string,
  allowMockFallback = false,
): Promise<Map<string, string>> {
  const { normalized, useBackslash } = normalizeBaseDir(basePath);
  if (!normalized) return new Map();

  const cacheKey = `${normalized.toLowerCase()}::${allowMockFallback ? "mock" : "live"}`;
  const cached = workspaceIndexCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < WORKSPACE_INDEX_TTL_MS) {
    return cached.map;
  }

  const existing = workspaceIndexInFlight.get(cacheKey);
  if (existing) return existing;

  const task = (async (): Promise<Map<string, string>> => {
    const map = new Map<string, string>();
    const queue: Array<{ dir: string; depth: number }> = [{ dir: normalized, depth: 0 }];
    let visitedDirs = 0;
    let indexedFiles = 0;
    let rootReadable = false;

    while (queue.length > 0 && visitedDirs < WORKSPACE_INDEX_MAX_DIRS && indexedFiles < WORKSPACE_INDEX_MAX_FILES) {
      const cur = queue.shift()!;
      visitedDirs += 1;
      let dirents: Array<{ name: string; isDirectory: () => boolean }>;
      try {
        dirents = (await fs.readdir(cur.dir, { withFileTypes: true })) as Array<{
          name: string;
          isDirectory: () => boolean;
        }>;
        if (cur.depth === 0) rootReadable = true;
      } catch {
        continue;
      }
      for (const d of dirents) {
        const name = d.name;
        if (!name) continue;
        const full = joinDirEntry(cur.dir, name, useBackslash);
        if (d.isDirectory()) {
          if (cur.depth < WORKSPACE_INDEX_MAX_DEPTH && !INDEX_IGNORED_DIRS.has(name)) {
            queue.push({ dir: full, depth: cur.depth + 1 });
          }
        } else {
          const lower = name.toLowerCase();
          if (!map.has(lower)) {
            map.set(lower, full);
            indexedFiles += 1;
            if (indexedFiles >= WORKSPACE_INDEX_MAX_FILES) break;
          }
        }
      }
    }

    if (!rootReadable && map.size === 0 && allowMockFallback) {
      const fb = indexFallbackTree(normalized);
      workspaceIndexCache.set(cacheKey, { map: fb, ts: Date.now() });
      return fb;
    }

    workspaceIndexCache.set(cacheKey, { map, ts: Date.now() });
    return map;
  })().finally(() => {
    workspaceIndexInFlight.delete(cacheKey);
  });

  workspaceIndexInFlight.set(cacheKey, task);
  return task;
}
