import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type {
  FsDirEntryDTO,
  FsDriveDTO,
  FsOpenPathMode,
  FsOpenPathResultDTO,
  FsReadFileResultDTO,
} from "@anna/shared";
import {
  ALLOWED_IMAGE_MEDIA_EXTS,
  ALLOWED_VIDEO_MEDIA_EXTS,
  AnnaRpcError,
  getMediaMimeType,
  JSON_RPC_ERRORS,
} from "@anna/shared";
import { hasValidLogoImageMagic } from "../config/logo-detector.ts";
import type { Repositories } from "../db/repos/index.ts";
import { decodeBmpToPng, encodeRgbaAsPng, isBmpBuffer, PNG_MAGIC } from "../utils/image-transcode.ts";

const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
};

const CODE_LANG: Record<string, string> = {
  ".ts": "typescript",
  ".tsx": "tsx",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "javascript",
  ".jsx": "jsx",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".json": "json",
  ".jsonc": "json",
  ".json5": "json",
  ".rs": "rust",
  ".go": "go",
  ".py": "python",
  ".rb": "ruby",
  ".php": "php",
  ".ps1": "powershell",
  ".psm1": "powershell",
  ".psd1": "powershell",
  ".sh": "bash",
  ".bash": "bash",
  ".zsh": "bash",
  ".bat": "bat",
  ".cmd": "bat",
  ".sql": "sql",
  ".toml": "toml",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".css": "css",
  ".scss": "scss",
  ".sass": "scss",
  ".less": "less",
  ".html": "html",
  ".htm": "html",
  ".xml": "xml",
  ".vue": "vue",
  ".svelte": "svelte",
  ".c": "c",
  ".h": "c",
  ".cpp": "cpp",
  ".cc": "cpp",
  ".cxx": "cpp",
  ".hpp": "cpp",
  ".hh": "cpp",
  ".cs": "csharp",
  ".java": "java",
  ".kt": "kotlin",
  ".kts": "kotlin",
  ".swift": "swift",
  ".dart": "dart",
  ".scala": "scala",
  ".lua": "lua",
  ".zig": "zig",
  ".graphql": "graphql",
  ".gql": "graphql",
  ".proto": "protobuf",
  ".diff": "diff",
  ".patch": "diff",
  ".ini": "ini",
  ".cfg": "ini",
  ".conf": "ini",
  ".env": "dotenv",
  ".properties": "properties",
  ".txt": "plaintext",
  ".text": "plaintext",
  ".log": "plaintext",
  ".csv": "plaintext",
  ".tsv": "plaintext",
};

const MAX_READ_BYTES = 5 * 1024 * 1024; // 5MB safety limit for right-pane preview
const MAX_BMP_READ_BYTES = 64 * 1024 * 1024; // Allow 4K uncompressed BMPs (transcoded to compact PNG preview)
export const MAX_IMAGE_STREAM_BYTES = 32 * 1024 * 1024; // 32 MiB image streaming ceiling
export const MAX_VIDEO_STREAM_BYTES = 4 * 1024 * 1024 * 1024; // 4 GiB range-streamable video ceiling

const RESERVED_WIN_NAMES = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  "COM1",
  "COM2",
  "COM3",
  "COM4",
  "COM5",
  "COM6",
  "COM7",
  "COM8",
  "COM9",
  "LPT1",
  "LPT2",
  "LPT3",
  "LPT4",
  "LPT5",
  "LPT6",
  "LPT7",
  "LPT8",
  "LPT9",
]);

const BLOCKED_SYSTEM_PREFIXES = [
  "\\windows\\system32",
  "\\windows\\syswow64",
  "\\windows\\winsxs",
  "\\system volume information",
  "\\$recycle.bin",
  "/etc/shadow",
  "/etc/gshadow",
  "/etc/sudoers",
  "/root/.ssh",
];

function isBlockedSystemPath(absPath: string): boolean {
  const normalizedSlashes = absPath.replace(/\//g, "\\").toLowerCase();
  const withoutDrive = normalizedSlashes.replace(/^[a-z]:/, "");
  const unixLower = absPath.replace(/\\/g, "/").toLowerCase();
  for (const blocked of BLOCKED_SYSTEM_PREFIXES) {
    if (blocked.startsWith("\\")) {
      if (withoutDrive === blocked || withoutDrive.startsWith(blocked + "\\")) {
        return true;
      }
    } else if (unixLower === blocked || unixLower.startsWith(blocked + "/")) {
      return true;
    }
  }
  return false;
}

function normalizeLocalPathInput(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (/^(?:https?|javascript|data|mailto|vbscript):/i.test(trimmed)) {
    throw new AnnaRpcError(
      "SCOPE_VIOLATION",
      `Non-filesystem URI is forbidden: ${rawPath}`,
      JSON_RPC_ERRORS.SCOPE_VIOLATION,
    );
  }
  if (/^file:\/\//i.test(trimmed)) {
    const withoutFragment = trimmed.split("#")[0] ?? trimmed;
    let body = withoutFragment.replace(/^file:\/\/\/?/i, "");
    try {
      body = decodeURIComponent(body);
    } catch {
      // Keep raw body when percent-encoding is malformed
    }
    if (process.platform === "win32" && /^[A-Za-z]:\//.test(body)) {
      return body.replace(/\//g, "\\");
    }
    if (process.platform !== "win32" && !body.startsWith("/")) {
      return `/${body}`;
    }
    return body;
  }
  return trimmed;
}

const BINARY_SNIFF_BYTES = 8192;

/**
 * Decodes a text buffer with UTF-8 / UTF-16LE / UTF-16BE BOM handling and rejects
 * binary files containing NUL bytes so the right-pane reader never renders garbled bytes.
 */
export function decodeTextBuffer(buf: Buffer): string {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString("utf8");
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString("utf16le");
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const body = Buffer.from(buf.subarray(2));
    if (body.length % 2 === 0) {
      body.swap16();
    } else {
      body.subarray(0, body.length - 1).swap16();
    }
    return body.toString("utf16le");
  }
  const probeLen = Math.min(buf.length, BINARY_SNIFF_BYTES);
  for (let i = 0; i < probeLen; i += 1) {
    if (buf[i] === 0) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "Binary file cannot be previewed as text",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
  }
  return buf.toString("utf8");
}

export function assertSafeLocalPath(rawPath: string): string {
  if (!rawPath || rawPath.includes("\0")) {
    throw new AnnaRpcError(
      "SCOPE_VIOLATION",
      "Invalid path: null byte or empty path rejected",
      JSON_RPC_ERRORS.SCOPE_VIOLATION,
    );
  }
  const trimmed = normalizeLocalPathInput(rawPath);
  // Reject UNC network paths and Windows device namespace paths (\\server\share, \\.\, \\?\)
  if (trimmed.startsWith("\\\\") || trimmed.startsWith("//")) {
    throw new AnnaRpcError(
      "SCOPE_VIOLATION",
      `UNC or device path is forbidden: ${rawPath}`,
      JSON_RPC_ERRORS.SCOPE_VIOLATION,
    );
  }
  // Reject explicit directory traversal segments (e.g. ../../Windows/System32)
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(trimmed)) {
    throw new AnnaRpcError(
      "SCOPE_VIOLATION",
      `Path traversal ('..') is forbidden: ${rawPath}`,
      JSON_RPC_ERRORS.SCOPE_VIOLATION,
    );
  }

  const absPath = resolve(trimmed);
  const baseUpper = basename(absPath).replace(/\.[^.]*$/, "").toUpperCase();
  if (RESERVED_WIN_NAMES.has(baseUpper)) {
    throw new AnnaRpcError(
      "SCOPE_VIOLATION",
      `Reserved OS device path is forbidden: ${rawPath}`,
      JSON_RPC_ERRORS.SCOPE_VIOLATION,
    );
  }

  if (isBlockedSystemPath(absPath)) {
    throw new AnnaRpcError(
      "SCOPE_VIOLATION",
      `Access to protected OS system path is forbidden: ${absPath}`,
      JSON_RPC_ERRORS.SCOPE_VIOLATION,
    );
  }

  if (existsSync(absPath)) {
    try {
      const realAbs = realpathSync(absPath);
      if (isBlockedSystemPath(realAbs)) {
        throw new AnnaRpcError(
          "SCOPE_VIOLATION",
          `Access to protected OS system path is forbidden: ${absPath}`,
          JSON_RPC_ERRORS.SCOPE_VIOLATION,
        );
      }
    } catch (err) {
      if (err instanceof AnnaRpcError) throw err;
    }
  }

  return absPath;
}

export function classifyFile(filePath: string): {
  kind: "code" | "md" | "img" | "file";
  ext: string;
  mimeType: string;
  language?: string;
} {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".md" || ext === ".mdx" || ext === ".markdown") {
    return { kind: "md", ext, mimeType: "text/markdown", language: "markdown" };
  }
  if (ext in IMAGE_MIME) {
    return { kind: "img", ext, mimeType: IMAGE_MIME[ext]! };
  }
  if (ext in CODE_LANG) {
    return { kind: "code", ext, mimeType: "text/plain; charset=utf-8", language: CODE_LANG[ext] };
  }
  return { kind: "file", ext, mimeType: "text/plain; charset=utf-8", language: "plaintext" };
}

function decodeIcoDibToPng(dib: Buffer): Buffer | null {
  if (dib.length < 40) return null;
  const headerSize = dib.readUInt32LE(0);
  if (headerSize < 40 || headerSize > dib.length) return null;
  const width = dib.readInt32LE(4);
  const rawHeight = dib.readInt32LE(8);
  const bpp = dib.readUInt16LE(14);
  const compression = dib.readUInt32LE(16);
  if (width <= 0 || width > 1024 || rawHeight === 0 || compression !== 0) return null;
  // ICO DIB stores XOR + AND mask stacked vertically, so reported height is 2x actual height
  const absHeight = Math.abs(rawHeight);
  const height = absHeight >= 2 ? Math.floor(absHeight / 2) : absHeight;
  if (height <= 0 || height > 1024) return null;
  if (bpp !== 32 && bpp !== 24) return null;

  const topDown = rawHeight < 0;
  const xorRowBytes = Math.ceil((width * bpp) / 32) * 4;
  const xorStart = headerSize;
  const xorSize = xorRowBytes * height;
  if (xorStart + xorSize > dib.length) return null;

  const andRowBytes = Math.ceil(width / 32) * 4;
  const andStart = xorStart + xorSize;
  const hasAndMask = andStart + andRowBytes * height <= dib.length;

  const rgba = new Uint8Array(width * height * 4);
  let hasNonZeroAlpha = false;
  if (bpp === 32) {
    for (let y = 0; y < height && !hasNonZeroAlpha; y++) {
      const srcRow = xorStart + y * xorRowBytes;
      for (let x = 0; x < width; x++) {
        if (dib[srcRow + x * 4 + 3]! !== 0) {
          hasNonZeroAlpha = true;
          break;
        }
      }
    }
  }

  for (let y = 0; y < height; y++) {
    const srcY = topDown ? y : height - 1 - y;
    const srcRow = xorStart + srcY * xorRowBytes;
    const andRow = andStart + srcY * andRowBytes;
    for (let x = 0; x < width; x++) {
      const dst = (y * width + x) * 4;
      const b = dib[srcRow + x * (bpp / 8)]!;
      const g = dib[srcRow + x * (bpp / 8) + 1]!;
      const r = dib[srcRow + x * (bpp / 8) + 2]!;
      let a = 255;
      if (bpp === 32 && hasNonZeroAlpha) {
        a = dib[srcRow + x * 4 + 3]!;
      } else if (hasAndMask) {
        const maskBit = (dib[andRow + (x >> 3)]! >> (7 - (x & 7))) & 1;
        a = maskBit === 1 ? 0 : 255;
      }
      rgba[dst] = r;
      rgba[dst + 1] = g;
      rgba[dst + 2] = b;
      rgba[dst + 3] = a;
    }
  }

  return encodeRgbaAsPng(width, height, rgba);
}

/**
 * Unpacks the highest-resolution frame of a Windows `.ico` file into a standard PNG buffer
 * so GPU/Direct2D `<Image>` views render `.ico` crisply with full alpha transparency.
 * Supports both Vista+ PNG-compressed ICO frames and legacy 24/32-bpp DIB/BMP ICO frames.
 */
export function extractIcoPreviewPng(buf: Buffer): Buffer | null {
  if (buf.length < 22) return null;
  const reserved = buf.readUInt16LE(0);
  const type = buf.readUInt16LE(2);
  const count = buf.readUInt16LE(4);
  if (reserved !== 0 || type !== 1 || count === 0 || 6 + count * 16 > buf.length) {
    return null;
  }

  let bestPng: { area: number; slice: Buffer } | null = null;
  let bestDib: { area: number; slice: Buffer } | null = null;

  for (let i = 0; i < count; i++) {
    const entryOff = 6 + i * 16;
    const w = buf[entryOff] === 0 ? 256 : buf[entryOff]!;
    const h = buf[entryOff + 1] === 0 ? 256 : buf[entryOff + 1]!;
    const bytesInRes = buf.readUInt32LE(entryOff + 8);
    const imageOffset = buf.readUInt32LE(entryOff + 12);
    if (bytesInRes === 0 || imageOffset + bytesInRes > buf.length) continue;

    const slice = buf.subarray(imageOffset, imageOffset + bytesInRes);
    const area = w * h;
    const isPng =
      slice.length >= PNG_MAGIC.length &&
      PNG_MAGIC.every((b, idx) => slice[idx] === b);

    if (isPng) {
      if (!bestPng || area > bestPng.area) {
        bestPng = { area, slice: Buffer.from(slice) };
      }
    } else if (!bestDib || area > bestDib.area) {
      bestDib = { area, slice };
    }
  }

  if (bestPng) return bestPng.slice;
  if (bestDib) return decodeIcoDibToPng(bestDib.slice);
  return null;
}

export type OpenPathExecutor = (argv: string[]) => void;
export type BrowserCommandResolver = (fileUrl: string) => string[] | null;

/**
 * Parses a Windows registry `shell\open\command` template (e.g.
 * `"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --single-argument %1`
 * or `"C:\Program Files\Mozilla Firefox\firefox.exe" -osint -url "%1"`) into a safe
 * argv array targeting `targetUrl` with zero shell interpolation.
 */
export function parseWindowsCommandTemplate(
  commandLine: string,
  targetUrl: string,
): string[] | null {
  const trimmed = commandLine.trim();
  if (!trimmed) return null;

  const tokens: string[] = [];
  let i = 0;
  while (i < trimmed.length) {
    while (i < trimmed.length && /\s/.test(trimmed[i]!)) i += 1;
    if (i >= trimmed.length) break;
    let tok = "";
    let inQuotes = false;
    while (i < trimmed.length) {
      const ch = trimmed[i]!;
      if (ch === '"') {
        inQuotes = !inQuotes;
        i += 1;
        continue;
      }
      if (!inQuotes && /\s/.test(ch)) break;
      tok += ch;
      i += 1;
    }
    if (tok) tokens.push(tok);
  }

  if (tokens.length === 0) return null;
  const exe = tokens[0]!;
  if (!/\.exe$/i.test(exe)) return null;

  const args: string[] = [];
  let replaced = false;
  for (const rawArg of tokens.slice(1)) {
    if (/^%(?:\*|[2-9])$/.test(rawArg)) continue;
    if (/^%[1lL]$/.test(rawArg)) {
      args.push(targetUrl);
      replaced = true;
      continue;
    }
    if (/%[1lL]/.test(rawArg)) {
      args.push(rawArg.replace(/%[1lL]/g, targetUrl));
      replaced = true;
      continue;
    }
    args.push(rawArg);
  }
  if (!replaced) {
    args.push(targetUrl);
  }
  return [exe, ...args];
}

function queryWindowsRegistryString(key: string, valueName?: string): string | null {
  if (process.platform !== "win32") return null;
  try {
    const argv = ["reg.exe", "query", key, ...(valueName ? ["/v", valueName] : ["/ve"])];
    const res = Bun.spawnSync(argv, {
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    if (res.exitCode !== 0) return null;
    const text = new TextDecoder().decode(res.stdout);
    for (const line of text.split(/\r?\n/)) {
      const m = /\s+REG_(EXPAND_)?SZ\s+(.+)$/i.exec(line);
      if (!m) continue;
      let val = m[2]!.trim();
      if (m[1]) {
        val = val.replace(/%([^%]+)%/g, (_, envKey: string) => process.env[envKey] ?? `%${envKey}%`);
      }
      if (val) return val;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Resolves the Windows OS default HTTP/HTTPS browser command for opening a local `file:///` HTML page,
 * bypassing `.html` file associations that developers frequently bind to code editors/IDEs.
 */
export function resolveWindowsDefaultBrowserCommand(
  fileUrl: string,
  options?: {
    queryReg?: (key: string, valueName?: string) => string | null;
    fileExists?: (exePath: string) => boolean;
  },
): string[] | null {
  const queryReg = options?.queryReg ?? queryWindowsRegistryString;
  const fileExists = options?.fileExists ?? existsSync;

  const progIdSources: Array<[string, string]> = [
    [
      "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoiceLatest\\ProgId",
      "ProgId",
    ],
    [
      "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice",
      "ProgId",
    ],
    [
      "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoiceLatest\\ProgId",
      "ProgId",
    ],
    [
      "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice",
      "ProgId",
    ],
  ];

  const seenProgIds = new Set<string>();
  const tryCommandTemplate = (template: string | null): string[] | null => {
    if (!template) return null;
    const argv = parseWindowsCommandTemplate(template, fileUrl);
    if (!argv || !argv[0]) return null;
    if (!fileExists(argv[0])) return null;
    return argv;
  };

  for (const [key, valName] of progIdSources) {
    const progId = queryReg(key, valName);
    if (!progId || seenProgIds.has(progId)) continue;
    seenProgIds.add(progId);
    const cmdKeys = [
      `HKCR\\${progId}\\shell\\open\\command`,
      `HKCU\\Software\\Classes\\${progId}\\shell\\open\\command`,
      `HKLM\\SOFTWARE\\Classes\\${progId}\\shell\\open\\command`,
    ];
    for (const cmdKey of cmdKeys) {
      const resolved = tryCommandTemplate(queryReg(cmdKey));
      if (resolved) return resolved;
    }
  }

  for (const fallbackKey of [
    "HKCR\\https\\shell\\open\\command",
    "HKCR\\http\\shell\\open\\command",
  ]) {
    const resolved = tryCommandTemplate(queryReg(fallbackKey));
    if (resolved) return resolved;
  }

  return null;
}

function toLocalFileUrl(
  absPath: string,
  platform: NodeJS.Platform,
  fragment?: string,
): string {
  const normalized = absPath.replace(/\\/g, "/");
  let baseUrl: string;
  if (platform === "win32" && /^[A-Za-z]:\//.test(normalized)) {
    const segments = normalized.split("/");
    const encoded = segments
      .map((seg, idx) => (idx === 0 ? seg : encodeURIComponent(seg)))
      .join("/");
    baseUrl = `file:///${encoded}`;
  } else if (platform !== "win32" && normalized.startsWith("/")) {
    const encoded = normalized
      .split("/")
      .map((seg) => (seg ? encodeURIComponent(seg) : ""))
      .join("/");
    baseUrl = `file://${encoded}`;
  } else {
    baseUrl = pathToFileURL(absPath).href;
  }
  const cleanFragment = fragment?.replace(/[\r\n\0]/g, "").trim();
  return cleanFragment ? `${baseUrl}#${cleanFragment}` : baseUrl;
}

export function buildOpenPathCommand(
  absPath: string,
  mode: FsOpenPathMode,
  isDirectory: boolean,
  platform: NodeJS.Platform = process.platform,
  options?: {
    fragment?: string;
    resolveBrowserCommand?: BrowserCommandResolver;
  },
): string[] {
  if (mode === "browser" && !isDirectory) {
    const fileUrl = toLocalFileUrl(absPath, platform, options?.fragment);
    if (platform === "win32") {
      const browserArgv = (options?.resolveBrowserCommand ?? resolveWindowsDefaultBrowserCommand)(
        fileUrl,
      );
      if (browserArgv && browserArgv.length > 0) {
        return browserArgv;
      }
      return ["explorer.exe", absPath.replace(/\//g, "\\")];
    }
    if (platform === "darwin") {
      return ["open", fileUrl];
    }
    return ["xdg-open", fileUrl];
  }
  if (platform === "win32") {
    const winPath = absPath.replace(/\//g, "\\");
    if (mode === "reveal" && !isDirectory) {
      return ["explorer.exe", "/select,", winPath];
    }
    return ["explorer.exe", winPath];
  }
  if (platform === "darwin") {
    if (mode === "reveal" && !isDirectory) {
      return ["open", "-R", absPath];
    }
    return ["open", absPath];
  }
  if (mode === "reveal" && !isDirectory) {
    return ["xdg-open", dirname(absPath)];
  }
  return ["xdg-open", absPath];
}

function defaultOpenPathExecutor(argv: string[]): void {
  const proc = Bun.spawn(argv, {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  proc.unref();
}

const ISOBMFF_BOX_TYPES = new Set(["ftyp", "styp", "moov", "mdat", "wide", "free", "skip", "pnot"]);

/**
 * Verifies container magic-byte headers for streamable video formats (`.mp4`, `.m4v`, `.mov`, `.webm`)
 * so renamed text/config/secret files can never bypass the media endpoint.
 */
export function hasValidVideoMediaMagic(ext: string, bytes: Buffer | Uint8Array): boolean {
  const lower = ext.toLowerCase();
  if (bytes.length < 4) return false;
  if (lower === ".webm") {
    // EBML / Matroska magic header: 0x1A 0x45 0xDF 0xA3
    return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
  }
  if (lower === ".mp4" || lower === ".m4v" || lower === ".mov") {
    if (bytes.length < 8) return false;
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const boxSize = buf.readUInt32BE(0);
    // Valid ISO BMFF / QuickTime top-level box size is 0 (extends to EOF), 1 (64-bit size), or >= 8
    if (boxSize !== 0 && boxSize !== 1 && boxSize < 8) return false;
    const boxType = buf.subarray(4, 8).toString("ascii");
    return ISOBMFF_BOX_TYPES.has(boxType);
  }
  return false;
}

export function assertNotSensitiveAnnaHomePath(
  absPath: string,
  annaHome?: string | null,
  callerRole?: string,
  uploadsDir?: string | null,
): void {
  if (!annaHome || callerRole === "local_owner") return;
  let realHome: string;
  try {
    realHome = existsSync(annaHome) ? realpathSync(annaHome) : resolve(annaHome);
  } catch {
    realHome = resolve(annaHome);
  }
  let realTarget = absPath;
  try {
    if (existsSync(absPath)) realTarget = realpathSync(absPath);
  } catch {
    // keep absPath
  }
  const sep = process.platform === "win32" ? "\\" : "/";
  const normHome = realHome.toLowerCase().replace(/[\\/]+$/, "");
  const normTarget = realTarget.toLowerCase().replace(/[\\/]+$/, "");
  let normUploads = `${normHome}${sep}uploads`;
  if (uploadsDir) {
    try {
      const realUp = existsSync(uploadsDir) ? realpathSync(uploadsDir) : resolve(uploadsDir);
      normUploads = realUp.toLowerCase().replace(/[\\/]+$/, "");
    } catch {
      normUploads = resolve(uploadsDir).toLowerCase().replace(/[\\/]+$/, "");
    }
  }
  if (
    (normTarget === normHome || normTarget.startsWith(normHome + sep)) &&
    normTarget !== normUploads &&
    !normTarget.startsWith(normUploads + sep)
  ) {
    throw new AnnaRpcError(
      "SCOPE_VIOLATION",
      "Access to ANNA_HOME internal state is restricted to local_owner",
      JSON_RPC_ERRORS.SCOPE_VIOLATION,
    );
  }
}

export type StreamableMediaValidationResult =
  | {
      ok: true;
      kind: "image" | "video";
      realPath: string;
      ext: string;
      mimeType: string;
      sizeBytes: number;
      mtimeMs: number;
    }
  | {
      ok: false;
      status: 400 | 403 | 404 | 413;
      code: string;
      reason: string;
    };

/**
 * Validates a local image or video path for authenticated HTTP Range streaming (`/api/media/stream`):
 * - Enforces `assertSafeLocalPath` (rejects traversal, UNC, reserved device names, OS system paths).
 * - Enforces `%ANNA_HOME%` realpath isolation (except `uploadsDir`) for non-`local_owner` callers.
 * - Enforces strict extension allowlists on BOTH requested path and symlink-resolved `realPath`.
 * - Verifies file size bounds and magic-byte file header (reads <= 4 KiB, zero full-file buffering).
 */
export function validateStreamableMediaPath(input: {
  rawPath: string;
  annaHome?: string | null;
  uploadsDir?: string | null;
  callerRole?: string;
}): StreamableMediaValidationResult {
  let absPath: string;
  try {
    absPath = assertSafeLocalPath(input.rawPath);
    assertNotSensitiveAnnaHomePath(absPath, input.annaHome, input.callerRole, input.uploadsDir);
  } catch (err) {
    return {
      ok: false,
      status: 403,
      code: "MEDIA_FORBIDDEN_PATH",
      reason: err instanceof Error ? err.message : "Forbidden path",
    };
  }

  const reqExt = extname(absPath).toLowerCase();
  const reqIsImage = ALLOWED_IMAGE_MEDIA_EXTS.has(reqExt);
  const reqIsVideo = ALLOWED_VIDEO_MEDIA_EXTS.has(reqExt);
  if (!reqIsImage && !reqIsVideo) {
    return {
      ok: false,
      status: 403,
      code: "MEDIA_FORBIDDEN_EXT",
      reason: `Unsupported media extension '${reqExt || "(none)"}'`,
    };
  }

  if (!existsSync(absPath)) {
    return { ok: false, status: 404, code: "MEDIA_NOT_FOUND", reason: "Media file not found" };
  }

  let realPath: string;
  let sizeBytes: number;
  let mtimeMs: number;
  try {
    const st = statSync(absPath);
    if (!st.isFile()) {
      return { ok: false, status: 400, code: "MEDIA_NOT_FILE", reason: "Target path is not a file" };
    }
    sizeBytes = st.size;
    mtimeMs = Math.floor(st.mtimeMs);
    realPath = realpathSync(absPath);
  } catch {
    return { ok: false, status: 404, code: "MEDIA_NOT_FOUND", reason: "Unable to access media file" };
  }

  try {
    if (isBlockedSystemPath(realPath)) {
      return {
        ok: false,
        status: 403,
        code: "MEDIA_FORBIDDEN_PATH",
        reason: "Access to protected OS system path is forbidden",
      };
    }
    assertNotSensitiveAnnaHomePath(realPath, input.annaHome, input.callerRole, input.uploadsDir);
  } catch (err) {
    return {
      ok: false,
      status: 403,
      code: "MEDIA_FORBIDDEN_PATH",
      reason: err instanceof Error ? err.message : "Forbidden resolved path",
    };
  }

  const realExt = extname(realPath).toLowerCase();
  const realIsImage = ALLOWED_IMAGE_MEDIA_EXTS.has(realExt);
  const realIsVideo = ALLOWED_VIDEO_MEDIA_EXTS.has(realExt);
  if (reqIsImage && !realIsImage) {
    return {
      ok: false,
      status: 403,
      code: "MEDIA_FORBIDDEN_EXT",
      reason: `Resolved image target has forbidden extension '${realExt || "(none)"}'`,
    };
  }
  if (reqIsVideo && !realIsVideo) {
    return {
      ok: false,
      status: 403,
      code: "MEDIA_FORBIDDEN_EXT",
      reason: `Resolved video target has forbidden extension '${realExt || "(none)"}'`,
    };
  }

  const kind: "image" | "video" = realIsVideo ? "video" : "image";
  if (sizeBytes <= 0) {
    return { ok: false, status: 400, code: "MEDIA_EMPTY", reason: "Media file is empty" };
  }
  const maxBytes =
    kind === "video"
      ? MAX_VIDEO_STREAM_BYTES
      : realExt === ".bmp"
        ? MAX_BMP_READ_BYTES
        : MAX_IMAGE_STREAM_BYTES;
  if (sizeBytes > maxBytes) {
    return {
      ok: false,
      status: 413,
      code: "MEDIA_TOO_LARGE",
      reason: `Media file exceeds size limit (${sizeBytes} > ${maxBytes} bytes)`,
    };
  }

  // Magic-byte header verification (reads at most 4 KiB)
  let fd: number | null = null;
  try {
    fd = openSync(realPath, "r");
    const sampleLen = Math.min(sizeBytes, 4096);
    const buf = Buffer.allocUnsafe(sampleLen);
    const bytesRead = readSync(fd, buf, 0, sampleLen, 0);
    const sample = buf.subarray(0, bytesRead);
    const magicOk =
      kind === "video"
        ? hasValidVideoMediaMagic(realExt, sample)
        : hasValidLogoImageMagic(realExt, sample);
    if (!magicOk) {
      return {
        ok: false,
        status: 403,
        code: "MEDIA_INVALID_MAGIC",
        reason: `File header does not match ${kind} format '${realExt}'`,
      };
    }
  } catch {
    return {
      ok: false,
      status: 403,
      code: "MEDIA_UNREADABLE",
      reason: "Failed to verify media file header",
    };
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }

  const mimeType = getMediaMimeType(realExt) ?? "application/octet-stream";
  return {
    ok: true,
    kind,
    realPath,
    ext: realExt,
    mimeType,
    sizeBytes,
    mtimeMs,
  };
}

export class LocalFsService {
  private readonly repos: Repositories;
  private openPathExecutor: OpenPathExecutor;
  private browserCommandResolver?: BrowserCommandResolver;
  private readonly annaHome?: string;

  constructor(
    repos: Repositories,
    openPathExecutor: OpenPathExecutor = defaultOpenPathExecutor,
    browserCommandResolver?: BrowserCommandResolver,
    annaHome?: string,
  ) {
    this.repos = repos;
    this.openPathExecutor = openPathExecutor;
    this.browserCommandResolver = browserCommandResolver;
    this.annaHome = annaHome;
  }

  private assertNotSensitiveAnnaHomePath(absPath: string, callerRole?: string): void {
    assertNotSensitiveAnnaHomePath(absPath, this.annaHome, callerRole);
  }

  public setOpenPathExecutor(executor: OpenPathExecutor): void {
    this.openPathExecutor = executor;
  }

  public setBrowserCommandResolver(resolver: BrowserCommandResolver | undefined): void {
    this.browserCommandResolver = resolver;
  }

  /**
   * Dynamically probes existing local disk drives on Windows (`A:\` .. `Z:\`).
   */
  public listDrives(): { drives: FsDriveDTO[] } {
    if (process.platform !== "win32") {
      return { drives: [{ path: "/", label: "/" }] };
    }
    const drives: FsDriveDTO[] = [];
    for (let code = 65; code <= 90; code++) {
      const letter = String.fromCharCode(code);
      const drivePath = `${letter}:\\`;
      try {
        if (existsSync(drivePath)) {
          drives.push({ path: drivePath, label: `${letter}:` });
        }
      } catch {
        // ignore inaccessible removable drives
      }
    }
    return { drives };
  }

  public listDir(targetPath: string): {
    path: string;
    parentPath: string | null;
    entries: FsDirEntryDTO[];
  } {
    const absPath = assertSafeLocalPath(targetPath);
    if (!existsSync(absPath)) {
      throw new AnnaRpcError("NOT_FOUND", `Directory not found: ${absPath}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    const st = statSync(absPath);
    if (!st.isDirectory()) {
      throw new AnnaRpcError("INVALID_PARAMS", `Path is not a directory: ${absPath}`, JSON_RPC_ERRORS.INVALID_PARAMS);
    }

    const rawNames = readdirSync(absPath);
    const entries: FsDirEntryDTO[] = [];

    for (const name of rawNames) {
      const full = join(absPath, name);
      try {
        const entryStat = statSync(full);
        if (entryStat.isDirectory()) {
          entries.push({
            name,
            path: full,
            kind: "dir",
            ext: "",
            sizeBytes: 0,
            updatedAt: entryStat.mtimeMs,
          });
        } else if (entryStat.isFile()) {
          const info = classifyFile(full);
          entries.push({
            name,
            path: full,
            kind: info.kind,
            ext: info.ext,
            ...(info.language ? { language: info.language } : {}),
            sizeBytes: entryStat.size,
            updatedAt: entryStat.mtimeMs,
          });
        }
      } catch {
        // skip unreadable system entries (e.g. System Volume Information)
      }
    }

    entries.sort((a, b) => {
      if (a.kind === "dir" && b.kind !== "dir") return -1;
      if (a.kind !== "dir" && b.kind === "dir") return 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    });

    const parent = dirname(absPath);
    return {
      path: absPath,
      parentPath: parent !== absPath ? parent : null,
      entries,
    };
  }

  public readFile(targetPath: string, opts?: { callerRole?: string }): FsReadFileResultDTO {
    const absPath = assertSafeLocalPath(targetPath);
    this.assertNotSensitiveAnnaHomePath(absPath, opts?.callerRole);
    if (!existsSync(absPath)) {
      throw new AnnaRpcError("NOT_FOUND", `File not found: ${absPath}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    const st = statSync(absPath);
    if (!st.isFile()) {
      throw new AnnaRpcError("INVALID_PARAMS", `Path is not a file: ${absPath}`, JSON_RPC_ERRORS.INVALID_PARAMS);
    }
    const info = classifyFile(absPath);
    const maxBytes = info.ext === ".bmp" ? MAX_BMP_READ_BYTES : MAX_READ_BYTES;
    if (st.size > maxBytes) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `File exceeds preview limit (${st.size} bytes > ${maxBytes} bytes)`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    const buf = readFileSync(absPath);

    if (info.kind === "img") {
      let previewMime = info.mimeType;
      let previewBuf: Buffer = buf;
      if (info.ext === ".ico") {
        const extracted = extractIcoPreviewPng(buf);
        if (extracted) {
          previewMime = "image/png";
          previewBuf = extracted;
        }
      } else if (info.ext === ".bmp" || isBmpBuffer(buf)) {
        const transcoded = decodeBmpToPng(buf);
        if (transcoded) {
          previewMime = "image/png";
          previewBuf = transcoded;
        }
      }
      const dataBase64 = previewBuf.toString("base64");
      return {
        path: absPath,
        name: basename(absPath),
        kind: "img",
        mimeType: info.mimeType,
        sizeBytes: st.size,
        mtimeMs: Math.floor(st.mtimeMs),
        dataBase64,
        dataUrl: `data:${previewMime};base64,${dataBase64}`,
        ...(info.ext === ".svg" ? { content: buf.toString("utf8") } : {}),
      };
    }

    const content = decodeTextBuffer(buf);
    const lines = content.length === 0 ? 0 : content.split(/\r?\n/).length;
    return {
      path: absPath,
      name: basename(absPath),
      kind: info.kind,
      mimeType: info.mimeType,
      ...(info.language ? { language: info.language } : {}),
      sizeBytes: st.size,
      mtimeMs: Math.floor(st.mtimeMs),
      lines,
      content,
    };
  }

  private resolveSafeWorktreePath(subAgentId: string, relPath = ""): string {
    if (relPath.includes("\0") || relPath.startsWith("\\\\") || relPath.startsWith("//")) {
      throw new AnnaRpcError(
        "SCOPE_VIOLATION",
        `Path escapes worktree root: ${relPath}`,
        JSON_RPC_ERRORS.SCOPE_VIOLATION,
      );
    }
    const sa = this.repos.subAgents.getById(subAgentId);
    if (!sa) {
      throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    const wtRoot = resolve(sa.worktreePath);
    const target = resolve(wtRoot, relPath || ".");
    const normRoot = wtRoot.toLowerCase();
    const normTarget = target.toLowerCase();
    const sep = process.platform === "win32" ? "\\" : "/";
    if (normTarget !== normRoot && !normTarget.startsWith(normRoot + sep)) {
      throw new AnnaRpcError(
        "SCOPE_VIOLATION",
        `Path escapes worktree root: ${relPath}`,
        JSON_RPC_ERRORS.SCOPE_VIOLATION,
      );
    }
    // Also guard against symlinks/junctions inside the worktree pointing outside wtRoot
    if (existsSync(wtRoot) && existsSync(target)) {
      try {
        const realRoot = realpathSync(wtRoot).toLowerCase();
        const realTarget = realpathSync(target).toLowerCase();
        if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) {
          throw new AnnaRpcError(
            "SCOPE_VIOLATION",
            `Symlink target escapes worktree root: ${relPath}`,
            JSON_RPC_ERRORS.SCOPE_VIOLATION,
          );
        }
      } catch (err) {
        if (err instanceof AnnaRpcError) throw err;
      }
    }
    return target;
  }

  public listWorktreeFiles(subAgentId: string, relPath?: string): {
    subAgentId: string;
    path: string;
    entries: FsDirEntryDTO[];
  } {
    const target = this.resolveSafeWorktreePath(subAgentId, relPath);
    const listed = this.listDir(target);
    return {
      subAgentId,
      path: listed.path,
      entries: listed.entries.filter((e) => e.name !== ".git"),
    };
  }

  public readWorktreeFile(subAgentId: string, filePath: string): FsReadFileResultDTO {
    const target = this.resolveSafeWorktreePath(subAgentId, filePath);
    return this.readFile(target);
  }

  /**
   * Reveals a local file in Explorer/Finder (default), opens it with the OS default application,
   * or opens a local HTML page directly in the OS default browser (`mode: "browser"`).
   * Supports optional `projectId` / `subAgentId` context so project-relative deliverable paths
   * (e.g. `docs/design/demo.html`) resolve against the owning project/worktree root rather than
   * the daemon's own working directory.
   * Uses argv array execution (`Bun.spawn`) with zero shell interpolation to prevent command injection.
   */
  public openPath(
    targetPath: string,
    mode: FsOpenPathMode = "reveal",
    opts?: { projectId?: string; subAgentId?: string },
  ): FsOpenPathResultDTO {
    const raw = targetPath.trim();
    if (/^(?:https?|javascript|data|mailto|vbscript):/i.test(raw)) {
      throw new AnnaRpcError(
        "SCOPE_VIOLATION",
        `Non-filesystem URI is forbidden in fs.openPath: ${targetPath}`,
        JSON_RPC_ERRORS.SCOPE_VIOLATION,
      );
    }
    let candidate = raw;
    let fragment: string | undefined;
    if (/^file:\/\//i.test(candidate)) {
      const hashIdx = candidate.indexOf("#");
      if (hashIdx >= 0) {
        fragment = candidate.slice(hashIdx + 1).trim() || undefined;
        candidate = candidate.slice(0, hashIdx);
      }
      const qIdx = candidate.indexOf("?");
      if (qIdx >= 0) {
        candidate = candidate.slice(0, qIdx);
      }
      candidate = decodeURIComponent(candidate.replace(/^file:\/\/\/?/i, ""));
      if (process.platform === "win32" && /^[A-Za-z]:\//.test(candidate)) {
        candidate = candidate.replace(/\//g, "\\");
      } else if (process.platform !== "win32" && !candidate.startsWith("/")) {
        candidate = `/${candidate}`;
      }
    } else {
      // Strip optional ?query/#fragment on local HTML paths (e.g. `docs/demo.html#hero`)
      const m = /^([^?#]+)([?#].*)$/.exec(candidate);
      if (m && /\.(?:html?|xhtml)$/i.test(m[1]!)) {
        candidate = m[1]!;
        const hashPos = m[2]!.indexOf("#");
        if (hashPos >= 0) {
          fragment = m[2]!.slice(hashPos + 1).trim() || undefined;
        }
      }
    }

    // Reject explicit traversal before resolving relative paths against project/worktree roots
    if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(candidate)) {
      throw new AnnaRpcError(
        "SCOPE_VIOLATION",
        `Path traversal ('..') is forbidden: ${targetPath}`,
        JSON_RPC_ERRORS.SCOPE_VIOLATION,
      );
    }

    const subAgent = opts?.subAgentId?.trim()
      ? this.repos.subAgents.getById(opts.subAgentId.trim())
      : null;
    const resolvedProjectId = opts?.projectId?.trim() || subAgent?.projectId || null;
    const project = resolvedProjectId
      ? this.repos.projects.getByIdOrName(resolvedProjectId)
      : null;

    const isAbsInput =
      isAbsolute(candidate) ||
      /^[A-Za-z]:[\\/]/.test(candidate) ||
      candidate.startsWith("\\\\") ||
      candidate.startsWith("//");

    if (!isAbsInput) {
      const roots: string[] = [];
      const seenRoots = new Set<string>();
      const pushRoot = (r: string | undefined | null) => {
        const clean = r?.trim();
        if (!clean) return;
        const key = clean.toLowerCase();
        if (seenRoots.has(key)) return;
        seenRoots.add(key);
        roots.push(clean);
      };
      pushRoot(subAgent?.worktreePath);
      pushRoot(project?.rootPath);
      // Fallback for legacy deliverables recorded with relative paths and null/missing projectId:
      // probe registered project roots in order for an existing matching file/folder.
      for (const p of this.repos.projects.list()) {
        pushRoot(p.rootPath);
      }
      const cleanedRel = candidate.replace(/^(?:\.[\\/])+/, "");
      let matched: string | null = null;
      let fallback: string | null = null;
      for (const root of roots) {
        const joined = resolve(root, cleanedRel);
        if (!fallback) fallback = joined;
        if (existsSync(joined)) {
          matched = joined;
          break;
        }
      }
      if (matched) {
        candidate = matched;
      } else if (fallback) {
        candidate = fallback;
      }
    }

    let absPath = assertSafeLocalPath(candidate);
    if (!existsSync(absPath) && subAgent?.worktreePath?.trim() && project?.rootPath?.trim()) {
      // Unmerged worktree fallback: if an absolute path under project.rootPath doesn't exist yet
      // on main, check the owning sub-agent's active worktree for the same relative path.
      const projRoot = resolve(project.rootPath.trim());
      const relFromProj = relative(projRoot, absPath);
      if (relFromProj && !relFromProj.startsWith("..") && !isAbsolute(relFromProj)) {
        const wtCandidate = assertSafeLocalPath(resolve(subAgent.worktreePath.trim(), relFromProj));
        if (existsSync(wtCandidate)) {
          absPath = wtCandidate;
        }
      }
    }

    if (!existsSync(absPath)) {
      throw new AnnaRpcError("NOT_FOUND", `Path not found: ${absPath}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    const st = statSync(absPath);
    const isDirectory = st.isDirectory();
    const argv = buildOpenPathCommand(absPath, mode, isDirectory, process.platform, {
      fragment,
      resolveBrowserCommand: this.browserCommandResolver,
    });
    try {
      this.openPathExecutor(argv);
    } catch (err) {
      // Graceful Windows fallback: if spawning the registry-resolved browser exe fails
      // (e.g. broken ProgId / store alias), fall back to OS ShellExecute via explorer.exe.
      if (mode === "browser" && !isDirectory && process.platform === "win32" && argv[0]?.toLowerCase() !== "explorer.exe") {
        this.openPathExecutor(["explorer.exe", absPath.replace(/\//g, "\\")]);
      } else {
        throw err;
      }
    }
    return {
      ok: true,
      path: absPath,
      mode,
      isDirectory,
    };
  }
}
