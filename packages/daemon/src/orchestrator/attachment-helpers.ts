import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve, sep } from "node:path";
import type { ChatAttachmentDTO, ChatQueueItemDTO, MessageDTO } from "@anna/shared";
import { AnnaRpcError, JSON_RPC_ERRORS } from "@anna/shared";
import {
  decodeBmpToPng,
  detectImageFormatFromBytes,
  extensionForMimeType,
  isBmpBuffer,
  parseBase64DataUrl,
} from "../utils/image-transcode.ts";

export interface AttachmentUrlContext {
  httpUrl: string;
  authToken: string;
}

export const MAX_UPLOAD_ATTACHMENT_BYTES = 64 * 1024 * 1024;
const MAX_EXTERNAL_BMP_TRANSCODE_BYTES = 64 * 1024 * 1024;
const MAX_PERSISTED_DATA_URL_CHARS = 64 * 1024;

export function sanitizeUploadSegment(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "");
  return cleaned.length > 0 ? cleaned.slice(0, 80) : fallback;
}

function normalizeLocalAttachmentPath(rawPath?: string): string | undefined {
  const trimmed = rawPath?.trim();
  if (!trimmed) return undefined;
  if (/^file:\/\//i.test(trimmed)) {
    try {
      let decoded = decodeURIComponent(trimmed.replace(/^file:\/\/\/?/i, ""));
      if (process.platform === "win32" && /^[A-Za-z]:\//.test(decoded)) {
        decoded = decoded.replace(/\//g, "\\");
      } else if (process.platform !== "win32" && !decoded.startsWith("/")) {
        decoded = `/${decoded}`;
      }
      return decoded;
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function isPathInsideDir(rootDir: string, candidatePath: string): boolean {
  const normRoot = resolve(rootDir).toLowerCase();
  const normCand = resolve(candidatePath).toLowerCase();
  return normCand.startsWith(normRoot + sep);
}

function buildUploadPreviewUrl(fileName: string, urlCtx?: AttachmentUrlContext): string | undefined {
  if (!urlCtx?.httpUrl || !urlCtx?.authToken) return undefined;
  return `${urlCtx.httpUrl}/assets/uploads/${encodeURIComponent(fileName)}?token=${encodeURIComponent(urlCtx.authToken)}`;
}

/**
 * Extracts the upload filename from an `/assets/uploads/<name>` previewUrl and resolves it
 * safely inside `uploadsDir` (returns `null` if not an upload URL or file does not exist).
 */
export function resolveUploadFilePathFromPreviewUrl(
  uploadsDir: string,
  previewUrl?: string,
): string | null {
  if (!previewUrl) return null;
  const match = previewUrl.match(/\/assets\/uploads\/([^?#]+)/i);
  if (!match?.[1]) return null;
  let fileName: string;
  try {
    fileName = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  if (!fileName || fileName.includes("/") || fileName.includes("\\") || fileName.includes("..")) {
    return null;
  }
  const rootDir = resolve(uploadsDir);
  const full = resolve(join(rootDir, fileName));
  if (!isPathInsideDir(rootDir, full) || !existsSync(full)) return null;
  return full;
}

function ensureMatchingExtension(fileName: string, targetExt: string | null): string {
  if (!targetExt) return fileName;
  const currentExt = extname(fileName).toLowerCase();
  if (currentExt === targetExt) return fileName;
  if (targetExt === ".png" && currentExt === ".bmp") {
    return fileName.slice(0, -4) + ".png";
  }
  if (currentExt === ".jpg" && targetExt === ".jpeg") return fileName;
  if (currentExt === ".jpeg" && targetExt === ".jpg") return fileName;
  if (!currentExt) return `${fileName}${targetExt}`;
  // Replace mismatched image extension (e.g. BMP bytes named .png or PNG bytes named .bmp)
  if (/^\.(png|jpe?g|gif|webp|bmp|ico|svg|bin)$/i.test(currentExt)) {
    return fileName.slice(0, -currentExt.length) + targetExt;
  }
  return `${fileName}${targetExt}`;
}

function allocateSafeUploadPath(rootDir: string, safeId: string, safeName: string, idx: number): string {
  const baseFileName = `${safeId}-${safeName}`;
  let candidate = resolve(join(rootDir, baseFileName));
  if (existsSync(candidate)) {
    const ext = extname(safeName);
    const stem = ext ? safeName.slice(0, -ext.length) : safeName;
    candidate = resolve(join(rootDir, `${safeId}-${stem}-${idx}-${Date.now()}${ext}`));
  }
  if (!isPathInsideDir(rootDir, candidate)) {
    throw new AnnaRpcError(
      "SCOPE_VIOLATION",
      "Attachment path escapes uploads directory",
      JSON_RPC_ERRORS.SCOPE_VIOLATION,
    );
  }
  return candidate;
}

/**
 * Refreshes ephemeral or stale attachment `previewUrl`s (e.g. dead `blob:` URLs or old-boot
 * `/assets/uploads/...?token=<oldToken>` URLs) against the current daemon HTTP endpoint & token,
 * and trims redundant/oversized inline `dataUrl` blobs once the file exists on disk.
 */
export function hydrateAttachmentsForClient(
  attachments: ChatAttachmentDTO[] | undefined,
  uploadsDir: string,
  urlCtx?: AttachmentUrlContext,
): ChatAttachmentDTO[] | undefined {
  if (!attachments || attachments.length === 0) return attachments;
  const rootDir = resolve(uploadsDir);
  return attachments.map((att) => {
    const next: ChatAttachmentDTO = { ...att };
    const normPath = normalizeLocalAttachmentPath(att.path);
    if (normPath && normPath !== att.path) next.path = normPath;

    const pathExists = Boolean(normPath && existsSync(normPath));
    // Dead browser/nsh `blob:` URLs never survive across sessions or clients.
    if (next.previewUrl?.startsWith("blob:")) {
      delete next.previewUrl;
    }

    let hasLiveUploadPreviewUrl = false;
    if (urlCtx?.httpUrl && urlCtx?.authToken) {
      if (normPath && pathExists && isPathInsideDir(rootDir, normPath)) {
        next.previewUrl = buildUploadPreviewUrl(basename(normPath), urlCtx);
        hasLiveUploadPreviewUrl = Boolean(next.previewUrl);
      } else if (next.previewUrl) {
        const uploadPath = resolveUploadFilePathFromPreviewUrl(rootDir, next.previewUrl);
        if (uploadPath) {
          next.previewUrl = buildUploadPreviewUrl(basename(uploadPath), urlCtx);
          hasLiveUploadPreviewUrl = Boolean(next.previewUrl);
        }
      }
    }

    // Drop redundant inline base64 payloads when a live HTTP upload preview URL is available,
    // or drop oversized inline base64 payloads (>64KB) whenever the file is safely on disk.
    if (next.dataUrl && (hasLiveUploadPreviewUrl || (pathExists && next.dataUrl.length > MAX_PERSISTED_DATA_URL_CHARS))) {
      delete next.dataUrl;
    }
    return next;
  });
}

export function hydrateMessageAttachments(
  message: MessageDTO,
  uploadsDir: string,
  urlCtx?: AttachmentUrlContext,
): MessageDTO {
  if (!message.attachments || message.attachments.length === 0) return message;
  return {
    ...message,
    attachments: hydrateAttachmentsForClient(message.attachments, uploadsDir, urlCtx),
  };
}

export function hydrateChatQueuesAttachments(
  queues: Record<string, ChatQueueItemDTO[]>,
  uploadsDir: string,
  urlCtx?: AttachmentUrlContext,
): Record<string, ChatQueueItemDTO[]> {
  const out: Record<string, ChatQueueItemDTO[]> = {};
  for (const [k, items] of Object.entries(queues)) {
    out[k] = items.map((it) =>
      it.attachments && it.attachments.length > 0
        ? { ...it, attachments: hydrateAttachmentsForClient(it.attachments, uploadsDir, urlCtx) }
        : it,
    );
  }
  return out;
}

export interface SavedUploadedAttachment {
  name: string;
  path: string;
  mimeType: string;
  sizeBytes: number;
  previewUrl?: string;
}

/**
 * Persists raw attachment bytes into `uploadsDir` with magic-byte detection and automatic
 * lossless BMP → PNG transcoding so both the UI and downstream vision models receive compact PNG.
 */
export function saveUploadedAttachmentBytes(
  uploadsDir: string,
  rawBytes: Uint8Array,
  meta: {
    id?: string;
    name?: string;
    mimeType?: string;
    index?: number;
  },
  urlCtx?: AttachmentUrlContext,
): SavedUploadedAttachment {
  const rootDir = resolve(uploadsDir);
  mkdirSync(rootDir, { recursive: true });

  let outBytes = Buffer.isBuffer(rawBytes)
    ? rawBytes
    : Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  const detected = detectImageFormatFromBytes(outBytes);
  let effectiveMime = detected?.mimeType ?? meta.mimeType ?? "application/octet-stream";
  let displayName = (meta.name ?? "").trim() || "upload.bin";

  const isBmp =
    isBmpBuffer(outBytes) ||
    effectiveMime.toLowerCase() === "image/bmp" ||
    effectiveMime.toLowerCase() === "image/x-ms-bmp" ||
    /\.bmp$/i.test(displayName);
  if (isBmp) {
    const pngBytes = decodeBmpToPng(outBytes);
    if (pngBytes) {
      outBytes = pngBytes;
      effectiveMime = "image/png";
      displayName = ensureMatchingExtension(displayName, ".png");
    }
  }

  const targetExt =
    detectImageFormatFromBytes(outBytes)?.ext ?? extensionForMimeType(effectiveMime);
  const idx = meta.index ?? 0;
  const safeId = sanitizeUploadSegment(meta.id ?? `upload-${Date.now()}`, `att-${idx}`);
  const safeName = ensureMatchingExtension(
    sanitizeUploadSegment(displayName, "upload.bin"),
    targetExt,
  );
  const savedPath = allocateSafeUploadPath(rootDir, safeId, safeName, idx);
  writeFileSync(savedPath, outBytes);

  const previewUrl = buildUploadPreviewUrl(basename(savedPath), urlCtx);
  return {
    name: displayName,
    path: savedPath,
    mimeType: effectiveMime,
    sizeBytes: outBytes.byteLength,
    ...(previewUrl ? { previewUrl } : {}),
  };
}

export function materializeSafeAttachments(
  uploadsDir: string,
  attachments?: ChatAttachmentDTO[],
  urlCtx?: AttachmentUrlContext,
): ChatAttachmentDTO[] {
  if (!attachments || attachments.length === 0) return [];
  const rootDir = resolve(uploadsDir);
  mkdirSync(rootDir, { recursive: true });

  return attachments.map((att, idx) => {
    const normalizedPath = normalizeLocalAttachmentPath(att.path);
    const hasExistingPath = Boolean(normalizedPath && existsSync(normalizedPath));
    const inlineSource =
      att.dataUrl || (att.previewUrl && att.previewUrl.startsWith("data:") ? att.previewUrl : undefined);

    // 1. Materialize inline base64 dataUrl (with magic-byte detection + lossless BMP → PNG transcoding).
    if (inlineSource && !hasExistingPath) {
      const parsed = parseBase64DataUrl(inlineSource);
      if (parsed) {
        let outBytes = parsed.bytes;
        const detected = detectImageFormatFromBytes(outBytes);
        let effectiveMime = detected?.mimeType ?? att.mimeType ?? parsed.mimeType;
        let displayName = att.name;

        const isBmp =
          isBmpBuffer(outBytes) ||
          effectiveMime.toLowerCase() === "image/bmp" ||
          effectiveMime.toLowerCase() === "image/x-ms-bmp" ||
          /\.bmp$/i.test(displayName);
        if (isBmp) {
          const pngBytes = decodeBmpToPng(outBytes);
          if (pngBytes) {
            outBytes = pngBytes;
            effectiveMime = "image/png";
            displayName = ensureMatchingExtension(displayName, ".png");
          }
        }

        const targetExt =
          detectImageFormatFromBytes(outBytes)?.ext ?? extensionForMimeType(effectiveMime);
        const safeId = sanitizeUploadSegment(att.id, `att-${idx}`);
        const safeName = ensureMatchingExtension(
          sanitizeUploadSegment(displayName, "upload.bin"),
          targetExt,
        );
        const savedPath = allocateSafeUploadPath(rootDir, safeId, safeName, idx);
        writeFileSync(savedPath, outBytes);

        const freshPreviewUrl = buildUploadPreviewUrl(basename(savedPath), urlCtx);
        const next: ChatAttachmentDTO = {
          ...att,
          name: displayName,
          path: savedPath,
          mimeType: effectiveMime,
          sizeBytes: outBytes.byteLength,
        };
        // Strip raw base64 dataUrl & ephemeral blob: previewUrl once persisted on disk.
        delete next.dataUrl;
        if (freshPreviewUrl) {
          next.previewUrl = freshPreviewUrl;
        } else if (next.previewUrl?.startsWith("blob:") || next.previewUrl?.startsWith("data:")) {
          delete next.previewUrl;
        }
        return next;
      }
    }

    // 2. Existing local file: transcode `.bmp` (or misnamed BMP bytes) to PNG so UI & CLI vision models can read it.
    if (hasExistingPath && normalizedPath) {
      const next: ChatAttachmentDTO = { ...att, path: normalizedPath };
      try {
        const st = statSync(normalizedPath);
        const looksLikeBmp =
          /\.bmp$/i.test(normalizedPath) ||
          att.mimeType?.toLowerCase() === "image/bmp" ||
          att.mimeType?.toLowerCase() === "image/x-ms-bmp" ||
          (att.kind === "image" && st.isFile() && st.size >= 54 && st.size <= MAX_EXTERNAL_BMP_TRANSCODE_BYTES);

        if (looksLikeBmp && st.isFile() && st.size <= MAX_EXTERNAL_BMP_TRANSCODE_BYTES) {
          const rawBuf = readFileSync(normalizedPath);
          if (isBmpBuffer(rawBuf)) {
            const pngBytes = decodeBmpToPng(rawBuf);
            if (pngBytes) {
              const safeId = sanitizeUploadSegment(att.id, `att-${idx}`);
              const pngDisplayName = ensureMatchingExtension(att.name, ".png");
              const safePngName = ensureMatchingExtension(
                sanitizeUploadSegment(pngDisplayName, "image.png"),
                ".png",
              );
              const savedPngPath = allocateSafeUploadPath(rootDir, safeId, safePngName, idx);
              writeFileSync(savedPngPath, pngBytes);

              const inUploads = isPathInsideDir(rootDir, normalizedPath);
              if (inUploads) {
                // Uploaded/clipboard BMP inside uploadsDir → replace path directly with compact PNG.
                next.name = pngDisplayName;
                next.path = savedPngPath;
                next.mimeType = "image/png";
                next.sizeBytes = pngBytes.byteLength;
              }
              const freshPreviewUrl = buildUploadPreviewUrl(basename(savedPngPath), urlCtx);
              if (freshPreviewUrl) {
                next.previewUrl = freshPreviewUrl;
              }
            }
          }
        }
      } catch {
        // Keep original attachment metadata on read/stat error
      }
      return hydrateAttachmentsForClient([next], rootDir, urlCtx)![0]!;
    }

    return hydrateAttachmentsForClient([att], rootDir, urlCtx)![0]!;
  });
}
