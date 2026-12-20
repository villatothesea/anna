/**
 * Client-side image attachment preprocessing & size-limit helpers.
 *
 * - Converts `image/bmp` (or `.bmp` / `BM` magic-byte bitmaps) to `image/png` via Canvas
 *   (`OffscreenCanvas` or `HTMLCanvasElement`) whenever available, shrinking multi-MB bitmaps
 *   and ensuring downstream LLMs receive PNG/JPEG instead of unsupported BMP.
 * - Compresses oversized images (> 4 MiB) to high-quality `image/jpeg` (with optional downscale)
 *   when Canvas is available so single images stay compact.
 * - Shares upload & WebSocket payload limits aligned with the daemon HTTP upload endpoint.
 */

/** Images larger than 4 MiB are automatically compressed to high-quality JPEG when Canvas is available. */
export const IMAGE_COMPRESS_THRESHOLD_BYTES = 4 * 1024 * 1024;
/** Maximum single attachment upload size (aligned with daemon `MAX_UPLOAD_ATTACHMENT_BYTES`). */
export const MAX_ATTACHMENT_UPLOAD_BYTES = 64 * 1024 * 1024;
/** Safe client-side WebSocket JSON-RPC payload ceiling (below nsh's 8 MiB native WS frame cap). */
export const MAX_WS_RPC_PAYLOAD_BYTES = 7 * 1024 * 1024;

const IMAGE_MAX_DIMENSION = 4096;
const IMAGE_JPEG_QUALITY = 0.9;
const IMAGE_FALLBACK_JPEG_QUALITY = 0.82;

export function isBmpFile(name: string, mimeType: string, bytes?: Uint8Array): boolean {
  const lowerMime = (mimeType || "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (lowerMime === "image/bmp" || lowerMime === "image/x-ms-bmp") return true;
  if (/\.bmp$/i.test(name)) return true;
  if (bytes && bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return true;
  return false;
}

export function replaceImageExtension(name: string, nextExt: ".png" | ".jpg"): string {
  const trimmed = name.trim();
  if (!trimmed) return `image${nextExt}`;
  if (/\.(bmp|png|jpe?g|webp|ico|heic)$/i.test(trimmed)) {
    return trimmed.replace(/\.(bmp|png|jpe?g|webp|ico|heic)$/i, nextExt);
  }
  return `${trimmed}${nextExt}`;
}

export function estimateUtf8Bytes(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).byteLength;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i++;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function decodeBase64DataUrl(
  dataUrl: string,
): { mimeType: string; bytes: Uint8Array } | null {
  if (!dataUrl || !dataUrl.startsWith("data:")) return null;
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx <= 5) return null;
  const header = dataUrl.slice(5, commaIdx);
  const parts = header
    .split(";")
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.some((p) => p.toLowerCase() === "base64")) return null;
  const mimeType =
    parts.find((p) => p.includes("/") && p.toLowerCase() !== "base64") ??
    "application/octet-stream";
  const b64 = dataUrl.slice(commaIdx + 1).replace(/\s+/g, "");
  if (!b64) return null;

  const g = globalThis as unknown as {
    Buffer?: { from: (s: string, enc: string) => Uint8Array };
  };
  if (typeof g.Buffer?.from === "function") {
    const buf = g.Buffer.from(b64, "base64");
    const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    return bytes.byteLength > 0 ? { mimeType, bytes } : null;
  }
  if (typeof atob === "function") {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes.byteLength > 0 ? { mimeType, bytes } : null;
  }
  return null;
}

interface DecodedImageSource {
  source: unknown;
  width: number;
  height: number;
  close: () => void;
}

interface CanvasLike {
  width: number;
  height: number;
  getContext: (id: "2d") => {
    drawImage: (
      img: unknown,
      dx: number,
      dy: number,
      dw?: number,
      dh?: number,
    ) => void;
  } | null;
  convertToBlob?: (opts?: { type?: string; quality?: number }) => Promise<Blob>;
  toBlob?: (cb: (blob: Blob | null) => void, type?: string, quality?: number) => void;
  toDataURL?: (type?: string, quality?: number) => string;
}

function createCanvas(width: number, height: number): CanvasLike | null {
  const g = globalThis as unknown as {
    OffscreenCanvas?: new (w: number, h: number) => CanvasLike;
    document?: { createElement?: (tag: string) => CanvasLike };
  };
  if (typeof g.OffscreenCanvas === "function") {
    return new g.OffscreenCanvas(width, height);
  }
  if (typeof g.document?.createElement === "function") {
    const el = g.document.createElement("canvas");
    if (el && typeof el.getContext === "function") {
      el.width = width;
      el.height = height;
      return el;
    }
  }
  return null;
}

async function canvasToBlob(
  canvas: CanvasLike,
  type: string,
  quality?: number,
): Promise<{ blob: Blob; bytes: Uint8Array } | null> {
  if (typeof canvas.convertToBlob === "function") {
    const blob = await canvas.convertToBlob(quality !== undefined ? { type, quality } : { type });
    if (!blob || blob.size <= 0) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return bytes.byteLength > 0 ? { blob, bytes } : null;
  }
  if (typeof canvas.toBlob === "function") {
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob!((b) => resolve(b), type, quality);
    });
    if (!blob || blob.size <= 0) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return bytes.byteLength > 0 ? { blob, bytes } : null;
  }
  if (typeof canvas.toDataURL === "function") {
    const dataUrl = canvas.toDataURL(type, quality);
    const decoded = decodeBase64DataUrl(dataUrl);
    if (!decoded) return null;
    const blob = new Blob([decoded.bytes], { type: decoded.mimeType });
    return { blob, bytes: decoded.bytes };
  }
  return null;
}

async function decodeImageForCanvas(file: Blob): Promise<DecodedImageSource | null> {
  const g = globalThis as unknown as {
    createImageBitmap?: (src: Blob) => Promise<{ width: number; height: number; close?: () => void }>;
    Image?: new () => {
      onload: (() => void) | null;
      onerror: (() => void) | null;
      src: string;
      naturalWidth?: number;
      naturalHeight?: number;
      width: number;
      height: number;
    };
    URL?: {
      createObjectURL?: (b: Blob) => string;
      revokeObjectURL?: (u: string) => void;
    };
  };

  if (typeof g.createImageBitmap === "function") {
    const bitmap = await g.createImageBitmap(file);
    if (bitmap && bitmap.width > 0 && bitmap.height > 0) {
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        close: () => {
          try {
            bitmap.close?.();
          } catch {
            // ignore
          }
        },
      };
    }
  }

  if (
    typeof g.Image === "function" &&
    typeof g.URL?.createObjectURL === "function"
  ) {
    const objectUrl = g.URL.createObjectURL(file);
    try {
      const img = await new Promise<{
        width: number;
        height: number;
        naturalWidth?: number;
        naturalHeight?: number;
      }>((resolve, reject) => {
        const el = new g.Image!();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("Image decode failed"));
        el.src = objectUrl;
      });
      const width = img.naturalWidth || img.width;
      const height = img.naturalHeight || img.height;
      if (width > 0 && height > 0) {
        return {
          source: img,
          width,
          height,
          close: () => {
            try {
              g.URL?.revokeObjectURL?.(objectUrl);
            } catch {
              // ignore
            }
          },
        };
      }
    } catch {
      try {
        g.URL?.revokeObjectURL?.(objectUrl);
      } catch {
        // ignore
      }
      return null;
    }
    try {
      g.URL?.revokeObjectURL?.(objectUrl);
    } catch {
      // ignore
    }
  }

  return null;
}

async function encodeScaled(
  decoded: DecodedImageSource,
  targetWidth: number,
  targetHeight: number,
  type: "image/png" | "image/jpeg",
  quality?: number,
): Promise<{ blob: Blob; bytes: Uint8Array } | null> {
  const canvas = createCanvas(targetWidth, targetHeight);
  if (!canvas) return null;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(decoded.source, 0, 0, targetWidth, targetHeight);
  return canvasToBlob(canvas, type, quality);
}

export interface PreprocessedImageResult {
  bytes: Uint8Array;
  mimeType: string;
  name: string;
  blob: Blob;
}

/**
 * Preprocesses a pasted/picked image file before attachment creation:
 * 1. Any BMP (`image/bmp` or `.bmp`) is converted to lossless `image/png` (renaming `.bmp` -> `.png`).
 * 2. If the resulting PNG (or any non-animated raster image) exceeds 4 MiB, it is downgraded to
 *    high-quality `image/jpeg` (0.9) and scaled down if still > 4 MiB.
 * Returns `null` when no conversion is needed or when Canvas APIs are unavailable (e.g. QuickJS/nsh).
 */
export async function preprocessImageFile(
  file: File,
  name: string,
  mimeType: string,
): Promise<PreprocessedImageResult | null> {
  const lowerMime = (mimeType || "").split(";")[0]?.trim().toLowerCase() ?? "";
  const isBmp = isBmpFile(name, mimeType);
  const isAnimatedOrVector =
    lowerMime === "image/gif" ||
    lowerMime === "image/svg+xml" ||
    /\.(gif|svg)$/i.test(name);
  const needsCompress = !isAnimatedOrVector && file.size > IMAGE_COMPRESS_THRESHOLD_BYTES;

  if (!isBmp && !needsCompress) return null;

  // Quick check: bail before decoding if neither Canvas backend exists in this runtime.
  if (!createCanvas(1, 1)) return null;

  let decoded: DecodedImageSource | null = null;
  try {
    decoded = await decodeImageForCanvas(file);
    if (!decoded) return null;

    let best: PreprocessedImageResult | null = null;

    if (isBmp) {
      const png = await encodeScaled(decoded, decoded.width, decoded.height, "image/png");
      if (png) {
        best = {
          bytes: png.bytes,
          mimeType: "image/png",
          name: replaceImageExtension(name, ".png"),
          blob: png.blob,
        };
      }
    }

    const currentSize = best ? best.bytes.byteLength : file.size;
    if (currentSize > IMAGE_COMPRESS_THRESHOLD_BYTES) {
      // Try high-quality JPEG at original dimensions (clamped to IMAGE_MAX_DIMENSION)
      const clampScale = Math.min(
        1,
        IMAGE_MAX_DIMENSION / Math.max(decoded.width, decoded.height),
      );
      const w1 = Math.max(1, Math.round(decoded.width * clampScale));
      const h1 = Math.max(1, Math.round(decoded.height * clampScale));
      let jpeg = await encodeScaled(decoded, w1, h1, "image/jpeg", IMAGE_JPEG_QUALITY);

      // If still > 4 MiB, downscale proportionally once more with slightly lower JPEG quality
      if (jpeg && jpeg.bytes.byteLength > IMAGE_COMPRESS_THRESHOLD_BYTES) {
        const ratio = Math.sqrt(IMAGE_COMPRESS_THRESHOLD_BYTES / jpeg.bytes.byteLength) * 0.9;
        const w2 = Math.max(1, Math.round(w1 * Math.min(0.85, ratio)));
        const h2 = Math.max(1, Math.round(h1 * Math.min(0.85, ratio)));
        const smaller = await encodeScaled(
          decoded,
          w2,
          h2,
          "image/jpeg",
          IMAGE_FALLBACK_JPEG_QUALITY,
        );
        if (smaller && smaller.bytes.byteLength < jpeg.bytes.byteLength) {
          jpeg = smaller;
        }
      }

      if (jpeg && jpeg.bytes.byteLength < currentSize) {
        best = {
          bytes: jpeg.bytes,
          mimeType: "image/jpeg",
          name: replaceImageExtension(name, ".jpg"),
          blob: jpeg.blob,
        };
      }
    }

    return best;
  } catch {
    return null;
  } finally {
    decoded?.close();
  }
}
