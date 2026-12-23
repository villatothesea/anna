import {
  isImageFilePath,
  resolveAttachmentImageSrc,
  resolveLocalImageSrc,
  stripFileUriPath,
} from "./localFs";
import type { ChatMessage, ImageLightboxItem } from "./types";

const MD_IMAGE_RE = /!\[([^\]]*)\]\(\s*(?:<([^>\r\n]+)>|([^)\s]+))(?:\s+["'][^"']*["'])?\s*\)/g;
const HTML_IMG_SRC_RE = /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
const MD_IMAGE_LINK_RE = /\[([^\]]+)\]\(\s*(?:<([^>\r\n]+)>|([^)\s]+))\s*\)/g;

function fileBaseName(raw: string): string {
  const clean = raw.split(/[?#]/)[0] ?? raw;
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? "image";
}

function isRemoteOrDataUri(raw: string): boolean {
  return /^(?:data:|https?:\/\/|asset:)/i.test(raw);
}

function resolveMaybeRelativeImagePath(raw: string, basePath?: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (isRemoteOrDataUri(trimmed)) return trimmed;
  if (/^file:\/\//i.test(trimmed) || /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith("/")) {
    return trimmed;
  }
  const base = (basePath ?? "").trim();
  if (!base) return trimmed;
  const sep = base.includes("\\") ? "\\" : "/";
  const cleanBase = base.replace(/[\\/]+$/, "");
  const cleanRel = trimmed.replace(/^\.[\\/]/, "").replace(/[\\/]+/g, sep);
  return `${cleanBase}${sep}${cleanRel}`;
}

/**
 * Canonical deduplication key for comparing lightbox image items across attachments,
 * Markdown inline images, and local file paths.
 */
export function lightboxItemKey(item: ImageLightboxItem): string {
  const p = item.path?.trim();
  if (p) {
    return `path:${stripFileUriPath(p).replace(/\\/g, "/").toLowerCase()}`;
  }
  if (typeof item.src === "string") {
    const s = item.src.trim();
    if (/^file:\/\//i.test(s)) {
      return `path:${stripFileUriPath(s).replace(/\\/g, "/").toLowerCase()}`;
    }
    if (s.startsWith("data:")) {
      return `data:${s}`;
    }
    return `src:${s}`;
  }
  return `name:${item.name.trim().toLowerCase()}`;
}

/** Normalizes an image reference (path or URL) into a canonical `ImageLightboxItem`. */
export function toLightboxItem(rawUrl: string, alt?: string, basePath?: string): ImageLightboxItem | null {
  const resolved = resolveMaybeRelativeImagePath(rawUrl, basePath);
  if (!resolved) return null;
  if (/^(?:javascript|vbscript):/i.test(resolved)) return null;
  const remoteOrData = isRemoteOrDataUri(resolved);
  const localPath = remoteOrData ? undefined : stripFileUriPath(resolved);
  const src = remoteOrData ? resolved : resolveLocalImageSrc(localPath ?? resolved);
  if (!src) return null;
  const name = alt?.trim() || fileBaseName(localPath ?? resolved);
  return {
    src,
    name,
    ...(localPath ? { path: localPath } : {}),
  };
}

/**
 * Collects all previewable images strictly within a SINGLE conversation's message list,
 * preserving chronological message order and in-message appearance order (attachments first,
 * then Markdown `![alt](url)`, `<img src="...">`, and linked image files).
 * Never merges across conversations.
 */
export function collectConversationLightboxImages(
  messages: readonly ChatMessage[],
  basePath?: string,
): ImageLightboxItem[] {
  const out: ImageLightboxItem[] = [];
  const seen = new Set<string>();

  const pushUnique = (item: ImageLightboxItem | null) => {
    if (!item) return;
    const key = lightboxItemKey(item);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(item);
  };

  for (const msg of messages) {
    if (Array.isArray(msg.attachments)) {
      for (const att of msg.attachments) {
        if (att.kind !== "image" && !isImageFilePath(att.path ?? att.name)) continue;
        const src = resolveAttachmentImageSrc(att);
        const diskPath = att.path?.trim() ? stripFileUriPath(att.path.trim()) : undefined;
        if (!src && !diskPath) continue;
        pushUnique({
          src: src || resolveLocalImageSrc(diskPath!),
          name: att.name?.trim() || fileBaseName(diskPath ?? src),
          ...(diskPath ? { path: diskPath } : {}),
        });
      }
    }

    const text = msg.text ?? "";
    if (!text) continue;

    MD_IMAGE_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = MD_IMAGE_RE.exec(text)) !== null) {
      const alt = m[1] ?? "";
      const url = (m[2] ?? m[3] ?? "").trim();
      if (!url) continue;
      pushUnique(toLightboxItem(url, alt, basePath));
    }

    HTML_IMG_SRC_RE.lastIndex = 0;
    while ((m = HTML_IMG_SRC_RE.exec(text)) !== null) {
      const url = (m[1] ?? "").trim();
      if (!url) continue;
      pushUnique(toLightboxItem(url, undefined, basePath));
    }

    MD_IMAGE_LINK_RE.lastIndex = 0;
    while ((m = MD_IMAGE_LINK_RE.exec(text)) !== null) {
      // Skip image embeds `![...](...)` already processed above.
      if (m.index > 0 && text[m.index - 1] === "!") continue;
      const label = m[1] ?? "";
      const url = (m[2] ?? m[3] ?? "").trim();
      if (!url || !isImageFilePath(url)) continue;
      pushUnique(toLightboxItem(url, label, basePath));
    }
  }

  return out;
}

/** Finds the index of `target` inside a gallery list by canonical path/src key. */
export function findLightboxItemIndex(
  gallery: readonly ImageLightboxItem[],
  target: ImageLightboxItem,
): number {
  if (gallery.length === 0) return -1;
  const targetKey = lightboxItemKey(target);
  const exact = gallery.findIndex((item) => lightboxItemKey(item) === targetKey);
  if (exact >= 0) return exact;
  if (typeof target.src === "string" && target.src.trim()) {
    const cleanSrc = target.src.split(/[?#]/)[0]?.toLowerCase();
    const bySrc = gallery.findIndex(
      (item) => typeof item.src === "string" && item.src.split(/[?#]/)[0]?.toLowerCase() === cleanSrc,
    );
    if (bySrc >= 0) return bySrc;
  }
  return -1;
}

/** Non-wrapping gallery index step clamped strictly to `[0, length - 1]`. */
export function stepLightboxIndex(current: number, length: number, delta: -1 | 1): number {
  if (length <= 0) return -1;
  const safeCurrent = current < 0 ? 0 : Math.min(length - 1, current);
  return Math.max(0, Math.min(length - 1, safeCurrent + delta));
}
