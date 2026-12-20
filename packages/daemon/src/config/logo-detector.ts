import { closeSync, existsSync, openSync, readdirSync, readSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { allocateNordProjectColor, type NordProjectColor } from "@anna/shared";

export const LOGO_CANDIDATE_RELATIVE_PATHS = [
  // Root high-priority candidates
  "logo.svg",
  "icon.svg",
  "favicon.svg",
  "logo.png",
  "icon.png",
  "favicon.png",
  "logo.ico",
  "favicon.ico",
  // assets/ & assets/logo/ candidates
  "assets/logo.svg",
  "assets/icon.svg",
  "assets/logo.png",
  "assets/icon.png",
  "assets/logo/logo.svg",
  "assets/logo/icon.svg",
  "assets/logo/logo.png",
  "assets/logo/icon.png",
  "assets/logo/icon.ico",
  // public/ candidates
  "public/logo.svg",
  "public/icon.svg",
  "public/favicon.svg",
  "public/logo.png",
  "public/icon.png",
  "public/favicon.png",
  "public/favicon.ico",
  // src/assets/, app/ & common desktop/app icon directories
  "src/assets/logo.svg",
  "src/assets/icon.svg",
  "src/assets/logo.png",
  "src/assets/icon.png",
  "app/icon.svg",
  "app/icon.png",
  "app/logo.svg",
  "app/logo.png",
  "resources/icon.png",
  "resources/logo.png",
  "build/icon.png",
  "build/icon.ico",
] as const;

function findFileCaseInsensitive(rootDir: string, relativePath: string): string | null {
  const direct = join(rootDir, relativePath);
  if (existsSync(direct)) {
    try {
      if (statSync(direct).isFile()) return resolve(direct);
    } catch {
      // fall through
    }
  }
  const parts = relativePath.split("/");
  let currentDir = rootDir;
  for (let i = 0; i < parts.length; i++) {
    const targetLower = parts[i]!.toLowerCase();
    let entries: string[];
    try {
      entries = readdirSync(currentDir);
    } catch {
      return null;
    }
    const matched = entries.find((entry) => entry.toLowerCase() === targetLower);
    if (!matched) return null;
    currentDir = join(currentDir, matched);
  }
  try {
    return statSync(currentDir).isFile() ? resolve(currentDir) : null;
  } catch {
    return null;
  }
}

export function detectProjectLogo(projectRootPath: string): string | null {
  if (!projectRootPath || !existsSync(projectRootPath)) return null;
  try {
    if (!statSync(projectRootPath).isDirectory()) return null;
  } catch {
    return null;
  }
  for (const rel of LOGO_CANDIDATE_RELATIVE_PATHS) {
    const found = findFileCaseInsensitive(projectRootPath, rel);
    if (found) return found;
  }
  return null;
}

export function getLogoMimeType(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".ico":
      return "image/x-icon";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    case ".bmp":
      return "image/bmp";
    case ".avif":
      return "image/avif";
    default:
      return "application/octet-stream";
  }
}

export function buildProjectLogoUrl(
  httpUrl: string,
  projectId: string,
  logoPath: string | null,
  token: string,
  cacheBuster?: number | string,
): string | null {
  if (!logoPath) return null;
  const versionParam =
    cacheBuster !== undefined ? `&v=${encodeURIComponent(String(cacheBuster))}` : "";
  return `${httpUrl}/assets/project-logo/${encodeURIComponent(projectId)}?token=${encodeURIComponent(token)}${versionParam}`;
}

export function pickProjectColor(usedColors: readonly string[], requested?: string): string {
  if (requested && /^#[0-9a-fA-F]{6}$/.test(requested)) {
    return requested.toUpperCase();
  }
  return allocateNordProjectColor(usedColors);
}

export const ALLOWED_LOGO_EXTENSIONS = new Set([
  ".svg",
  ".png",
  ".ico",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".bmp",
  ".avif",
]);

const MAX_LOGO_BYTES = 10 * 1024 * 1024; // 10 MiB

export function hasValidLogoImageMagic(ext: string, bytes: Buffer | Uint8Array): boolean {
  const lowerExt = ext.toLowerCase();
  if (bytes.length === 0) return false;
  if (lowerExt === ".png") {
    return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  }
  if (lowerExt === ".jpg" || lowerExt === ".jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (lowerExt === ".gif") {
    if (bytes.length < 6) return false;
    const hdr = Buffer.from(bytes.subarray(0, 6)).toString("ascii");
    return hdr === "GIF87a" || hdr === "GIF89a";
  }
  if (lowerExt === ".webp") {
    if (bytes.length < 12) return false;
    return (
      Buffer.from(bytes.subarray(0, 4)).toString("ascii") === "RIFF" &&
      Buffer.from(bytes.subarray(8, 12)).toString("ascii") === "WEBP"
    );
  }
  if (lowerExt === ".ico") {
    return bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x00 && (bytes[2] === 0x01 || bytes[2] === 0x02) && bytes[3] === 0x00;
  }
  if (lowerExt === ".bmp") {
    return bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d;
  }
  if (lowerExt === ".avif") {
    return bytes.length >= 12 && Buffer.from(bytes.subarray(4, 8)).toString("ascii") === "ftyp";
  }
  if (lowerExt === ".svg") {
    const head = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 4096)))
      .toString("utf8")
      .replace(/^\uFEFF/, "")
      .trimStart();
    if (!head.startsWith("<")) return false;
    return /<svg[\s>]/i.test(head);
  }
  return false;
}

function isPathWithinDir(parentDir: string, candidatePath: string): boolean {
  const sep = process.platform === "win32" ? "\\" : "/";
  const p = resolve(parentDir).toLowerCase().replace(/[\\/]+$/, "");
  const c = resolve(candidatePath).toLowerCase().replace(/[\\/]+$/, "");
  return c === p || c.startsWith(p + sep);
}

/**
 * R2-P0-01: Strict project logoPath validator enforced at BOTH `project.update` and
 * `GET /assets/project-logo/:projectId`.
 * - Enforces static image extension allowlist + file header magic-byte check.
 * - Strictly isolates `%ANNA_HOME%` via `realpathSync` (except `uploadsDir`), preventing
 *   arbitrary file reads of `daemon.json`, `endpoint.cmd`, `remote-config.json`, or `anna.db`.
 * - For non-`local_owner` callers, restricts `logoPath` to inside `projectRootPath` or `uploadsDir`.
 */
export function validateProjectLogoPath(input: {
  logoPath: string;
  projectRootPath?: string | null;
  annaHome?: string | null;
  uploadsDir?: string | null;
  callerIsLocalOwner?: boolean;
}): { ok: true; realPath: string; ext: string } | { ok: false; reason: string } {
  const raw = input.logoPath.trim();
  if (!raw || raw.includes("\0")) {
    return { ok: false, reason: "Invalid logoPath" };
  }
  const ext = extname(raw).toLowerCase();
  if (!ALLOWED_LOGO_EXTENSIONS.has(ext)) {
    return { ok: false, reason: `Unsupported logo image extension '${ext || "(none)"}'` };
  }
  const abs = resolve(raw);
  if (!existsSync(abs)) {
    return { ok: false, reason: "Logo file does not exist" };
  }
  let realPath: string;
  let size = 0;
  try {
    const st = statSync(abs);
    if (!st.isFile()) return { ok: false, reason: "Logo path is not a regular file" };
    size = st.size;
    realPath = realpathSync(abs);
  } catch {
    return { ok: false, reason: "Unable to stat/resolve logo file" };
  }
  const realExt = extname(realPath).toLowerCase();
  if (!ALLOWED_LOGO_EXTENSIONS.has(realExt)) {
    return { ok: false, reason: `Resolved logo target has forbidden extension '${realExt || "(none)"}'` };
  }
  if (size <= 0 || size > MAX_LOGO_BYTES) {
    return { ok: false, reason: `Logo file size out of range (${size} bytes)` };
  }

  let realUploadsDir: string | null = null;
  if (input.uploadsDir && existsSync(input.uploadsDir)) {
    try {
      realUploadsDir = realpathSync(input.uploadsDir);
    } catch {
      realUploadsDir = resolve(input.uploadsDir);
    }
  }

  if (input.annaHome && existsSync(input.annaHome)) {
    let realAnnaHome: string;
    try {
      realAnnaHome = realpathSync(input.annaHome);
    } catch {
      realAnnaHome = resolve(input.annaHome);
    }
    const inUploads = realUploadsDir ? isPathWithinDir(realUploadsDir, realPath) : false;
    if (isPathWithinDir(realAnnaHome, realPath) && !inUploads) {
      return { ok: false, reason: "Logo path cannot point inside ANNA_HOME internal directory" };
    }
  }

  if (input.callerIsLocalOwner === false) {
    let inProject = false;
    if (input.projectRootPath && existsSync(input.projectRootPath)) {
      try {
        inProject = isPathWithinDir(realpathSync(input.projectRootPath), realPath);
      } catch {
        inProject = isPathWithinDir(input.projectRootPath, realPath);
      }
    }
    const inUploads = realUploadsDir ? isPathWithinDir(realUploadsDir, realPath) : false;
    if (!inProject && !inUploads) {
      return { ok: false, reason: "Non-local callers may only set logoPath inside the project root or uploads directory" };
    }
  }

  // Magic-byte header verification (read at most 4 KiB)
  let fd: number | null = null;
  try {
    fd = openSync(realPath, "r");
    const sampleLen = Math.min(size, 4096);
    const buf = Buffer.allocUnsafe(sampleLen);
    const read = readSync(fd, buf, 0, sampleLen, 0);
    if (!hasValidLogoImageMagic(realExt, buf.subarray(0, read))) {
      return { ok: false, reason: `Logo file header does not match image format '${realExt}'` };
    }
  } catch {
    return { ok: false, reason: "Failed to read logo file header for verification" };
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }

  return { ok: true, realPath, ext: realExt };
}

export function isPathInside(parentDir: string, candidatePath: string): boolean {
  const parent = resolve(parentDir).toLowerCase();
  const child = resolve(dirname(candidatePath)).toLowerCase();
  return child === parent || child.startsWith(parent + (process.platform === "win32" ? "\\" : "/"));
}

export type { NordProjectColor };
