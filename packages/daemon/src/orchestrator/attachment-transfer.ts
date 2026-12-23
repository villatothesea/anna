import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { basename, extname, isAbsolute, join, resolve, sep } from "node:path";
import { AnnaRpcError, JSON_RPC_ERRORS } from "@anna/shared";
import type { ChatAttachmentDTO, RpcPrincipal } from "@anna/shared";
import { getLogoMimeType } from "../config/logo-detector.ts";
import { assertSafeLocalPath } from "../worktree/fs-service.ts";
import {
  type AttachmentUrlContext,
  MAX_UPLOAD_ATTACHMENT_BYTES,
  resolveUploadFilePathFromPreviewUrl,
  saveUploadedAttachmentBytes,
} from "./attachment-helpers.ts";

/**
 * Transport-agnostic attachment transfer over JSON-RPC (`attachment.upload` / `attachment.read`).
 *
 * Remote clients (ANNA Mobile) reach the daemon either over a direct LAN WebSocket or through the
 * E2EE relay. Neither path can use `<img src>` against `/assets/uploads` reliably (the relay has no
 * HTTP passthrough, and the daemon `authToken` embedded in previewUrls only works on localhost), so
 * images travel as bounded base64 chunks inside the already-authenticated RPC channel instead.
 */

/** Default raw bytes per `attachment.read` chunk (~683 KiB base64 on the wire). */
export const ATTACHMENT_READ_DEFAULT_CHUNK_BYTES = 512 * 1024;
/** Hard ceiling for a single read chunk, keeps relay/E2EE frames small. */
export const ATTACHMENT_READ_MAX_CHUNK_BYTES = 1024 * 1024;
/** Hard ceiling for a single uploaded chunk (decoded bytes). */
export const ATTACHMENT_UPLOAD_MAX_CHUNK_BYTES = 1024 * 1024;
/** Abandoned staged uploads are discarded after this idle window. */
export const ATTACHMENT_UPLOAD_STAGING_TTL_MS = 10 * 60 * 1000;
const MAX_CONCURRENT_STAGED_UPLOADS = 32;

/** Image files outside `uploadsDir` that remote clients may read (e.g. desktop drag-dropped screenshots & project logos). */
const READABLE_IMAGE_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".avif",
  ".svg",
  ".ico",
]);

export type AttachmentUploadTransport = "lan" | "relay" | "local" | "unknown";

export interface AttachmentUploadLogRecord {
  channel: AttachmentUploadTransport;
  via: "rpc" | "http";
  uploadId: string;
  name: string;
  bytes: number;
  chunks: number;
  durationMs: number;
  speedMBps: number | null;
}

export function resolveUploadTransportFromPrincipal(
  principal?: Pick<RpcPrincipal, "source"> | null,
): AttachmentUploadTransport {
  if (!principal?.source) return "unknown";
  if (principal.source === "relay") return "relay";
  if (principal.source === "lan_ws") return "lan";
  if (principal.source === "local_ws") return "local";
  return "unknown";
}

export function formatAttachmentUploadLogLine(rec: AttachmentUploadLogRecord): string {
  const speed = rec.speedMBps !== null ? rec.speedMBps.toFixed(2) : "n/a";
  return `[annad] [AttachmentUpload] channel=${rec.channel} via=${rec.via} uploadId=${rec.uploadId} name=${JSON.stringify(rec.name)} bytes=${rec.bytes} chunks=${rec.chunks} durationMs=${rec.durationMs} speedMBps=${speed}`;
}

export interface AttachmentUploadChunkParams {
  uploadId: string;
  name: string;
  mimeType?: string;
  attachmentId?: string;
  chunkIndex: number;
  totalChunks: number;
  dataBase64: string;
}

export type AttachmentUploadChunkResult =
  | { done: false; uploadId: string; receivedChunks: number; totalChunks: number }
  | { done: true; uploadId: string; attachment: ChatAttachmentDTO };

export interface AttachmentReadParams {
  path?: string;
  fileName?: string;
  previewUrl?: string;
  offset?: number;
  length?: number;
}

export interface AttachmentReadResult {
  name: string;
  mimeType: string;
  totalBytes: number;
  mtimeMs?: number;
  offset: number;
  bytesRead: number;
  eof: boolean;
  dataBase64: string;
}

interface StagedUpload {
  name: string;
  mimeType?: string;
  attachmentId?: string;
  totalChunks: number;
  chunks: Array<Buffer | undefined>;
  receivedChunks: number;
  receivedBytes: number;
  startedAt: number;
  touchedAt: number;
  transport: AttachmentUploadTransport;
}

function invalidParams(message: string): AnnaRpcError {
  return new AnnaRpcError("INVALID_PARAMS", message, JSON_RPC_ERRORS.INVALID_PARAMS);
}

function notFound(message: string): AnnaRpcError {
  return new AnnaRpcError("NOT_FOUND", message, JSON_RPC_ERRORS.NOT_FOUND);
}

function isInsideDir(rootDir: string, candidate: string): boolean {
  const root = resolve(rootDir).toLowerCase();
  const cand = resolve(candidate).toLowerCase();
  return cand.startsWith(root + sep);
}

function isSafeFileName(name: string): boolean {
  return Boolean(name) && !name.includes("/") && !name.includes("\\") && !name.includes("..");
}

function decodeBase64Strict(data: string): Buffer {
  const cleaned = data.replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
  if (!cleaned || !/^[A-Za-z0-9+/_-]*={0,2}$/.test(cleaned)) {
    throw invalidParams("Invalid base64 chunk payload");
  }
  return Buffer.from(cleaned, "base64");
}

export class AttachmentTransferService {
  private readonly staged = new Map<string, StagedUpload>();

  constructor(
    private readonly uploadsDir: string,
    private readonly getUrlCtx: () => AttachmentUrlContext | undefined,
    private readonly now: () => number = () => Date.now(),
    private readonly onUploadLogged?: (record: AttachmentUploadLogRecord) => void,
  ) {}

  /** Number of in-flight staged uploads (diagnostics / tests). */
  public get stagedUploadCount(): number {
    return this.staged.size;
  }

  private pruneStale(): void {
    const cutoff = this.now() - ATTACHMENT_UPLOAD_STAGING_TTL_MS;
    for (const [id, entry] of this.staged) {
      if (entry.touchedAt < cutoff) this.staged.delete(id);
    }
  }

  /**
   * Accepts one base64 chunk; once every chunk has arrived the file is persisted into
   * `~/.anna/uploads/` via the same pipeline as `POST /assets/uploads` (magic-byte detection,
   * BMP → PNG) and a desktop-compatible `ChatAttachmentDTO` (with on-disk `path`) is returned.
   */
  public uploadChunk(
    params: AttachmentUploadChunkParams,
    meta?: { transport?: AttachmentUploadTransport },
  ): AttachmentUploadChunkResult {
    this.pruneStale();
    const uploadId = params.uploadId.trim();
    if (!uploadId || uploadId.length > 128) throw invalidParams("Invalid uploadId");
    const { chunkIndex, totalChunks } = params;
    if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > 1024) {
      throw invalidParams("Invalid totalChunks");
    }
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= totalChunks) {
      throw invalidParams("Invalid chunkIndex");
    }

    const bytes = decodeBase64Strict(params.dataBase64);
    if (bytes.byteLength > ATTACHMENT_UPLOAD_MAX_CHUNK_BYTES) {
      throw invalidParams(
        `Chunk exceeds ${Math.round(ATTACHMENT_UPLOAD_MAX_CHUNK_BYTES / 1024)} KiB limit`,
      );
    }

    const transport: AttachmentUploadTransport = meta?.transport ?? "unknown";
    const nowTs = this.now();
    let entry = this.staged.get(uploadId);
    if (entry && entry.totalChunks !== totalChunks) {
      this.staged.delete(uploadId);
      throw invalidParams("totalChunks changed mid-upload");
    }
    if (!entry) {
      if (this.staged.size >= MAX_CONCURRENT_STAGED_UPLOADS) {
        throw invalidParams("Too many concurrent attachment uploads");
      }
      entry = {
        name: params.name.trim() || "upload.bin",
        mimeType: params.mimeType?.trim() || undefined,
        attachmentId: params.attachmentId?.trim() || undefined,
        totalChunks,
        chunks: new Array<Buffer | undefined>(totalChunks),
        receivedChunks: 0,
        receivedBytes: 0,
        startedAt: nowTs,
        touchedAt: nowTs,
        transport,
      };
      this.staged.set(uploadId, entry);
    } else if (transport !== "unknown") {
      // Update transport when a mid-upload make-before-break upgrade moved later chunks from relay → lan
      entry.transport = transport;
    }

    const prev = entry.chunks[chunkIndex];
    if (prev) {
      entry.receivedBytes -= prev.byteLength;
    } else {
      entry.receivedChunks += 1;
    }
    entry.chunks[chunkIndex] = bytes;
    entry.receivedBytes += bytes.byteLength;
    entry.touchedAt = nowTs;

    if (entry.receivedBytes > MAX_UPLOAD_ATTACHMENT_BYTES) {
      this.staged.delete(uploadId);
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `Attachment exceeds ${Math.round(MAX_UPLOAD_ATTACHMENT_BYTES / (1024 * 1024))} MiB limit`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
        { code: "ATTACHMENT_TOO_LARGE", limitBytes: MAX_UPLOAD_ATTACHMENT_BYTES },
      );
    }

    if (entry.receivedChunks < entry.totalChunks) {
      return {
        done: false,
        uploadId,
        receivedChunks: entry.receivedChunks,
        totalChunks: entry.totalChunks,
      };
    }

    this.staged.delete(uploadId);
    const full = Buffer.concat(entry.chunks as Buffer[]);
    if (full.byteLength === 0) throw invalidParams("Empty attachment payload");

    const attachmentId = entry.attachmentId ?? uploadId;
    const saved = saveUploadedAttachmentBytes(
      this.uploadsDir,
      full,
      { id: attachmentId, name: entry.name, mimeType: entry.mimeType },
      this.getUrlCtx(),
    );
    const durationMs = Math.max(0, this.now() - entry.startedAt);
    const speedMBps =
      durationMs > 0 ? Number(((saved.sizeBytes / (1024 * 1024)) / (durationMs / 1000)).toFixed(2)) : null;
    const logRecord: AttachmentUploadLogRecord = {
      channel: entry.transport,
      via: "rpc",
      uploadId,
      name: saved.name,
      bytes: saved.sizeBytes,
      chunks: entry.totalChunks,
      durationMs,
      speedMBps,
    };
    if (this.onUploadLogged) {
      this.onUploadLogged(logRecord);
    } else {
      console.log(formatAttachmentUploadLogLine(logRecord));
    }
    const kind: ChatAttachmentDTO["kind"] = saved.mimeType.toLowerCase().startsWith("image/")
      ? "image"
      : /\.(md|mdx|markdown)$/i.test(saved.name)
        ? "markdown"
        : /\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|c|cpp|h|hpp|cs|rb|php|sh|ps1|bat|sql|json|yaml|yml|toml|xml|html|css|scss|vue|svelte|swift|dart)$/i.test(
              saved.name,
            )
          ? "code"
          : "file";
    return {
      done: true,
      uploadId,
      attachment: {
        id: attachmentId,
        name: saved.name,
        kind,
        path: saved.path,
        mimeType: saved.mimeType,
        sizeBytes: saved.sizeBytes,
        ...(saved.previewUrl ? { previewUrl: saved.previewUrl } : {}),
      },
    };
  }

  /**
   * Resolves the readable file for `attachment.read`:
   * - `fileName` / `previewUrl` (`/assets/uploads/<name>`) → strictly inside `uploadsDir`;
   * - `path` → any file inside `uploadsDir`, or an existing image file elsewhere (desktop drag-drop).
   */
  public resolveReadablePath(params: Pick<AttachmentReadParams, "path" | "fileName" | "previewUrl">): string {
    const rootDir = resolve(this.uploadsDir);

    const rawPath = params.path?.trim();
    if (rawPath) {
      let candidate = rawPath;
      if (/^file:\/\//i.test(candidate)) {
        try {
          candidate = decodeURIComponent(candidate.replace(/^file:\/\/\/?/i, ""));
          if (process.platform !== "win32" && !candidate.startsWith("/")) candidate = `/${candidate}`;
        } catch {
          throw invalidParams("Invalid attachment path");
        }
      }
      if (!isAbsolute(candidate)) throw invalidParams("Attachment path must be absolute");
      const full = assertSafeLocalPath(candidate);
      const inUploads = isInsideDir(rootDir, full);
      if (!inUploads && !READABLE_IMAGE_EXTS.has(extname(full).toLowerCase())) {
        throw new AnnaRpcError(
          "SCOPE_VIOLATION",
          "Only image attachments or files inside the uploads directory can be read remotely",
          JSON_RPC_ERRORS.SCOPE_VIOLATION,
        );
      }
      if (!existsSync(full) || !statSync(full).isFile()) throw notFound("Attachment file not found");
      return full;
    }

    const fileName = params.fileName?.trim();
    if (fileName) {
      if (!isSafeFileName(fileName)) throw invalidParams("Invalid attachment fileName");
      const full = resolve(join(rootDir, fileName));
      if (!isInsideDir(rootDir, full) || !existsSync(full)) throw notFound("Attachment file not found");
      return full;
    }

    const previewUrl = params.previewUrl?.trim();
    if (previewUrl) {
      const full = resolveUploadFilePathFromPreviewUrl(rootDir, previewUrl);
      if (!full) throw notFound("Attachment file not found");
      return full;
    }

    throw invalidParams("One of path, fileName or previewUrl is required");
  }

  /** Reads one bounded chunk of an attachment as base64 (clients loop until `eof`). */
  public readChunk(params: AttachmentReadParams): AttachmentReadResult {
    const full = this.resolveReadablePath(params);
    const st = statSync(full);
    const totalBytes = st.size;
    const mtimeMs = Math.floor(st.mtimeMs);
    const offset = Math.max(0, Math.floor(params.offset ?? 0));
    const want = Math.min(
      ATTACHMENT_READ_MAX_CHUNK_BYTES,
      Math.max(1, Math.floor(params.length ?? ATTACHMENT_READ_DEFAULT_CHUNK_BYTES)),
    );
    const toRead = Math.max(0, Math.min(want, totalBytes - offset));
    const buf = Buffer.alloc(toRead);
    let bytesRead = 0;
    if (toRead > 0) {
      const fd = openSync(full, "r");
      try {
        while (bytesRead < toRead) {
          const n = readSync(fd, buf, bytesRead, toRead - bytesRead, offset + bytesRead);
          if (n <= 0) break;
          bytesRead += n;
        }
      } finally {
        closeSync(fd);
      }
    }
    return {
      name: basename(full),
      mimeType: getLogoMimeType(full),
      totalBytes,
      mtimeMs,
      offset,
      bytesRead,
      eof: offset + bytesRead >= totalBytes,
      dataBase64: buf.subarray(0, bytesRead).toString("base64"),
    };
  }
}
