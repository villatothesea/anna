/**
 * Single source of truth for local chat image & video classification, MIME mapping,
 * HTTP Byte Range (RFC 7233) parsing, and authenticated Daemon media stream URLs.
 *
 * Shared across `packages/daemon`, `apps/desktop`, and `apps/mobile-demo`.
 */

export const IMAGE_MEDIA_MIME_MAP: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
};

export const VIDEO_MEDIA_MIME_MAP: Readonly<Record<string, string>> = {
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".m4v": "video/x-m4v",
};

export const ALLOWED_IMAGE_MEDIA_EXTS: ReadonlySet<string> = new Set(
  Object.keys(IMAGE_MEDIA_MIME_MAP),
);

export const ALLOWED_VIDEO_MEDIA_EXTS: ReadonlySet<string> = new Set(
  Object.keys(VIDEO_MEDIA_MIME_MAP),
);

/** Extracts a lowercase dotted extension (e.g. `.mp4`, `.png`) ignoring `?query` / `#fragment`. */
export function extractMediaExtension(pathOrUrl: string): string {
  const trimmed = pathOrUrl.trim();
  if (!trimmed) return "";
  const clean = trimmed.split(/[?#]/)[0] ?? trimmed;
  const lastSep = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  const base = lastSep >= 0 ? clean.slice(lastSep + 1) : clean;
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot).toLowerCase();
}

export function isImageMediaFilePath(pathOrUrl: string): boolean {
  const ext = extractMediaExtension(pathOrUrl);
  return ext.length > 0 && ALLOWED_IMAGE_MEDIA_EXTS.has(ext);
}

export function isVideoFilePath(pathOrUrl: string): boolean {
  const ext = extractMediaExtension(pathOrUrl);
  return ext.length > 0 && ALLOWED_VIDEO_MEDIA_EXTS.has(ext);
}

export function getMediaMimeType(pathOrExt: string): string | null {
  const ext = pathOrExt.startsWith(".")
    ? pathOrExt.trim().toLowerCase()
    : extractMediaExtension(pathOrExt);
  if (!ext) return null;
  return IMAGE_MEDIA_MIME_MAP[ext] ?? VIDEO_MEDIA_MIME_MAP[ext] ?? null;
}

export function getVideoMimeType(pathOrExt: string): string | null {
  const ext = pathOrExt.startsWith(".")
    ? pathOrExt.trim().toLowerCase()
    : extractMediaExtension(pathOrExt);
  if (!ext) return null;
  return VIDEO_MEDIA_MIME_MAP[ext] ?? null;
}

export function getMediaFormatBadge(pathOrUrl: string): string {
  const ext = extractMediaExtension(pathOrUrl);
  if (!ext) return "FILE";
  return ext.slice(1).toUpperCase();
}

export type ParsedHttpByteRange =
  | { kind: "full" }
  | { kind: "partial"; start: number; end: number; length: number }
  | { kind: "unsatisfiable" };

/**
 * Parses a single HTTP `Range: bytes=...` header according to RFC 7233.
 * Supports `bytes=start-end`, `bytes=start-`, and `bytes=-suffix`.
 * Non-`bytes` units or multi-range headers fall back to `{ kind: "full" }` (HTTP 200).
 */
export function parseHttpByteRange(
  rangeHeader: string | null | undefined,
  totalBytes: number,
): ParsedHttpByteRange {
  if (!rangeHeader || !rangeHeader.trim()) {
    return { kind: "full" };
  }
  const trimmed = rangeHeader.trim();
  const match = /^bytes\s*=\s*(.+)$/i.exec(trimmed);
  if (!match) {
    return { kind: "full" };
  }
  const spec = match[1]!.trim();
  // Multi-range requests (comma-separated) fall back to full 200 response
  if (spec.includes(",")) {
    return { kind: "full" };
  }
  const dashIdx = spec.indexOf("-");
  if (dashIdx < 0) {
    return { kind: "unsatisfiable" };
  }
  const startRaw = spec.slice(0, dashIdx).trim();
  const endRaw = spec.slice(dashIdx + 1).trim();

  if (totalBytes <= 0 || !Number.isFinite(totalBytes)) {
    return { kind: "unsatisfiable" };
  }

  // Suffix-byte-range: `bytes=-500` -> last 500 bytes
  if (!startRaw) {
    if (!/^\d+$/.test(endRaw)) return { kind: "unsatisfiable" };
    const suffix = Number.parseInt(endRaw, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return { kind: "unsatisfiable" };
    const clamped = Math.min(suffix, totalBytes);
    const start = totalBytes - clamped;
    const end = totalBytes - 1;
    return { kind: "partial", start, end, length: end - start + 1 };
  }

  if (!/^\d+$/.test(startRaw)) {
    return { kind: "unsatisfiable" };
  }
  const start = Number.parseInt(startRaw, 10);
  if (!Number.isFinite(start) || start < 0 || start >= totalBytes) {
    return { kind: "unsatisfiable" };
  }

  // Open-ended range: `bytes=1024-`
  if (!endRaw) {
    const end = totalBytes - 1;
    return { kind: "partial", start, end, length: end - start + 1 };
  }

  if (!/^\d+$/.test(endRaw)) {
    return { kind: "unsatisfiable" };
  }
  const parsedEnd = Number.parseInt(endRaw, 10);
  if (!Number.isFinite(parsedEnd) || parsedEnd < start) {
    return { kind: "unsatisfiable" };
  }
  const end = Math.min(parsedEnd, totalBytes - 1);
  return { kind: "partial", start, end, length: end - start + 1 };
}

/**
 * Builds an authenticated Daemon `/api/media/stream` URL for LAN `<img src>` / `<video src>` playback.
 * Optional `versionToken` (e.g. `${mtimeMs}-${sizeBytes}`) busts stale browser caches after in-place edits.
 */
export function buildDaemonMediaUrl(
  httpBase: string,
  filePath: string,
  token: string,
  versionToken?: string | number | null,
): string {
  const cleanBase = httpBase.trim().replace(/\/+$/, "");
  const params = new URLSearchParams();
  params.set("path", filePath.trim());
  params.set("token", token.trim());
  if (versionToken !== undefined && versionToken !== null && String(versionToken).trim()) {
    params.set("v", String(versionToken).trim());
  }
  return `${cleanBase}/api/media/stream?${params.toString()}`;
}
