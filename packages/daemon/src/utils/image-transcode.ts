import { deflateSync } from "node:zlib";

export const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

const MAX_BMP_DIMENSION = 16_384;
const MAX_BMP_PIXELS = 64_000_000;

let crc32Table: Uint32Array | null = null;
function computeCrc32(buf: Uint8Array): number {
  if (!crc32Table) {
    crc32Table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      crc32Table[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = crc32Table[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.allocUnsafe(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, "ascii");
  out.set(data, 8);
  const crc = computeCrc32(out.subarray(4, 8 + data.length));
  out.writeUInt32BE(crc, 8 + data.length);
  return out;
}

/** Encodes raw top-down RGBA pixel bytes into a standard lossless PNG buffer. */
export function encodeRgbaAsPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.allocUnsafe((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * (stride + 1);
    raw[rowOff] = 0; // filter None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowOff + 1);
  }

  const compressed = deflateSync(raw);
  return Buffer.concat([
    Buffer.from(PNG_MAGIC),
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", compressed),
    makePngChunk("IEND", new Uint8Array(0)),
  ]);
}

export function isPngBuffer(buf: Uint8Array): boolean {
  return buf.length >= PNG_MAGIC.length && PNG_MAGIC.every((b, idx) => buf[idx] === b);
}

export function isBmpBuffer(buf: Uint8Array): boolean {
  return buf.length >= 54 && buf[0] === 0x42 && buf[1] === 0x4d;
}

export function isJpegBuffer(buf: Uint8Array): boolean {
  return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

export function isGifBuffer(buf: Uint8Array): boolean {
  return (
    buf.length >= 6 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  );
}

export function isWebpBuffer(buf: Uint8Array): boolean {
  return (
    buf.length >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  );
}

export function isIcoBuffer(buf: Uint8Array): boolean {
  return buf.length >= 6 && buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00;
}

export function detectImageFormatFromBytes(buf: Uint8Array): { ext: string; mimeType: string } | null {
  if (isPngBuffer(buf)) return { ext: ".png", mimeType: "image/png" };
  if (isBmpBuffer(buf)) return { ext: ".bmp", mimeType: "image/bmp" };
  if (isJpegBuffer(buf)) return { ext: ".jpg", mimeType: "image/jpeg" };
  if (isGifBuffer(buf)) return { ext: ".gif", mimeType: "image/gif" };
  if (isWebpBuffer(buf)) return { ext: ".webp", mimeType: "image/webp" };
  if (isIcoBuffer(buf)) return { ext: ".ico", mimeType: "image/x-icon" };
  return null;
}

export function extensionForMimeType(mimeType?: string): string | null {
  const clean = (mimeType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  switch (clean) {
    case "image/png":
      return ".png";
    case "image/jpeg":
    case "image/jpg":
      return ".jpg";
    case "image/gif":
      return ".gif";
    case "image/webp":
      return ".webp";
    case "image/svg+xml":
      return ".svg";
    case "image/x-icon":
    case "image/vnd.microsoft.icon":
      return ".ico";
    case "image/bmp":
    case "image/x-ms-bmp":
      return ".bmp";
    default:
      return null;
  }
}

/**
 * Robustly parses a base64 `data:` URI (supporting optional parameters such as `;charset=utf-8`
 * or `;name=...` before `;base64,`, case-insensitive `base64`, and embedded whitespace/newlines).
 */
export function parseBase64DataUrl(raw: string): { mimeType: string; bytes: Buffer } | null {
  if (!raw || !raw.startsWith("data:")) return null;
  const commaIdx = raw.indexOf(",");
  if (commaIdx <= 5) return null;
  const header = raw.slice(5, commaIdx);
  const parts = header.split(";").map((p) => p.trim()).filter(Boolean);
  const hasBase64 = parts.some((p) => p.toLowerCase() === "base64");
  if (!hasBase64) return null;
  const mimeType =
    parts.find((p) => p.includes("/") && p.toLowerCase() !== "base64") ?? "application/octet-stream";
  const payload = raw.slice(commaIdx + 1).replace(/\s+/g, "");
  if (!payload) return null;
  const bytes = Buffer.from(payload, "base64");
  if (bytes.byteLength === 0) return null;
  return { mimeType, bytes };
}

function maskShiftAndScale(mask: number): { shift: number; max: number } {
  if (mask === 0) return { shift: 0, max: 0 };
  let m = mask >>> 0;
  let shift = 0;
  while ((m & 1) === 0 && shift < 32) {
    m >>>= 1;
    shift++;
  }
  return { shift, max: m };
}

function extractMaskedChannel(pixel: number, mask: number, shift: number, max: number): number {
  if (mask === 0 || max === 0) return 0;
  const val = ((pixel & mask) >>> shift) >>> 0;
  return max === 255 ? val : Math.round((val * 255) / max);
}

/**
 * Pure-TypeScript lossless Windows BMP → PNG transcoder.
 *
 * Supports BITMAPINFOHEADER / BITMAPV4HEADER / BITMAPV5HEADER in:
 * - 24-bpp BI_RGB
 * - 32-bpp BI_RGB & BI_BITFIELDS / BI_ALPHABITFIELDS (automatically treats all-zero Windows XRGB alpha as opaque 255)
 * - 16-bpp BI_RGB (5-5-5) & BI_BITFIELDS (e.g. 5-6-5)
 * - 8-bpp BI_RGB palette-indexed
 * - Both bottom-up (`height > 0`) and top-down (`height < 0`) scanline layouts
 */
export function decodeBmpToPng(buf: Buffer): Buffer | null {
  if (!isBmpBuffer(buf)) return null;
  const pixelOffset = buf.readUInt32LE(10);
  const dibSize = buf.readUInt32LE(14);
  if (dibSize < 40 || 14 + dibSize > buf.length) return null;

  const width = buf.readInt32LE(18);
  const rawHeight = buf.readInt32LE(22);
  const planes = buf.readUInt16LE(26);
  const bpp = buf.readUInt16LE(28);
  const compression = buf.readUInt32LE(30);

  if (planes !== 1 || width <= 0 || rawHeight === 0) return null;
  const height = Math.abs(rawHeight);
  if (
    width > MAX_BMP_DIMENSION ||
    height > MAX_BMP_DIMENSION ||
    width * height > MAX_BMP_PIXELS
  ) {
    return null;
  }

  const topDown = rawHeight < 0;
  const rowStride = Math.floor((bpp * width + 31) / 32) * 4;
  if (pixelOffset < 14 + dibSize || pixelOffset + rowStride * height > buf.length) {
    return null;
  }

  // BI_RGB = 0, BI_BITFIELDS = 3, BI_ALPHABITFIELDS = 6
  const isRgb = compression === 0;
  const isBitfields = compression === 3 || compression === 6;
  if (!isRgb && !isBitfields) return null;

  const rgba = new Uint8Array(width * height * 4);

  if (bpp === 24 && isRgb) {
    for (let y = 0; y < height; y++) {
      const srcY = topDown ? y : height - 1 - y;
      const srcRow = pixelOffset + srcY * rowStride;
      const dstRow = y * width * 4;
      for (let x = 0; x < width; x++) {
        const s = srcRow + x * 3;
        const d = dstRow + x * 4;
        rgba[d] = buf[s + 2]!;
        rgba[d + 1] = buf[s + 1]!;
        rgba[d + 2] = buf[s]!;
        rgba[d + 3] = 255;
      }
    }
    return encodeRgbaAsPng(width, height, rgba);
  }

  if (bpp === 32 && (isRgb || isBitfields)) {
    let rMask = 0x00ff0000;
    let gMask = 0x0000ff00;
    let bMask = 0x000000ff;
    let aMask = 0xff000000;
    if (isBitfields) {
      const maskOff = 14 + 40;
      if (maskOff + 12 > buf.length) return null;
      rMask = buf.readUInt32LE(maskOff);
      gMask = buf.readUInt32LE(maskOff + 4);
      bMask = buf.readUInt32LE(maskOff + 8);
      if (dibSize >= 56 && maskOff + 16 <= buf.length) {
        aMask = buf.readUInt32LE(maskOff + 12);
      } else if (compression === 6 && maskOff + 16 <= buf.length) {
        aMask = buf.readUInt32LE(maskOff + 12);
      } else {
        aMask = (~(rMask | gMask | bMask)) >>> 0;
      }
    }

    const rInfo = maskShiftAndScale(rMask);
    const gInfo = maskShiftAndScale(gMask);
    const bInfo = maskShiftAndScale(bMask);
    const aInfo = maskShiftAndScale(aMask);

    let hasNonZeroAlpha = false;
    if (aMask !== 0) {
      for (let y = 0; y < height && !hasNonZeroAlpha; y++) {
        const srcRow = pixelOffset + y * rowStride;
        for (let x = 0; x < width; x++) {
          const px = buf.readUInt32LE(srcRow + x * 4);
          if ((px & aMask) !== 0) {
            hasNonZeroAlpha = true;
            break;
          }
        }
      }
    }

    for (let y = 0; y < height; y++) {
      const srcY = topDown ? y : height - 1 - y;
      const srcRow = pixelOffset + srcY * rowStride;
      const dstRow = y * width * 4;
      for (let x = 0; x < width; x++) {
        const px = buf.readUInt32LE(srcRow + x * 4);
        const d = dstRow + x * 4;
        rgba[d] = extractMaskedChannel(px, rMask, rInfo.shift, rInfo.max);
        rgba[d + 1] = extractMaskedChannel(px, gMask, gInfo.shift, gInfo.max);
        rgba[d + 2] = extractMaskedChannel(px, bMask, bInfo.shift, bInfo.max);
        rgba[d + 3] =
          aMask !== 0 && hasNonZeroAlpha
            ? extractMaskedChannel(px, aMask, aInfo.shift, aInfo.max)
            : 255;
      }
    }
    return encodeRgbaAsPng(width, height, rgba);
  }

  if (bpp === 16 && (isRgb || isBitfields)) {
    let rMask = 0x7c00;
    let gMask = 0x03e0;
    let bMask = 0x001f;
    if (isBitfields) {
      const maskOff = 14 + 40;
      if (maskOff + 12 > buf.length) return null;
      rMask = buf.readUInt32LE(maskOff);
      gMask = buf.readUInt32LE(maskOff + 4);
      bMask = buf.readUInt32LE(maskOff + 8);
    }
    const rInfo = maskShiftAndScale(rMask);
    const gInfo = maskShiftAndScale(gMask);
    const bInfo = maskShiftAndScale(bMask);

    for (let y = 0; y < height; y++) {
      const srcY = topDown ? y : height - 1 - y;
      const srcRow = pixelOffset + srcY * rowStride;
      const dstRow = y * width * 4;
      for (let x = 0; x < width; x++) {
        const px = buf.readUInt16LE(srcRow + x * 2);
        const d = dstRow + x * 4;
        rgba[d] = extractMaskedChannel(px, rMask, rInfo.shift, rInfo.max);
        rgba[d + 1] = extractMaskedChannel(px, gMask, gInfo.shift, gInfo.max);
        rgba[d + 2] = extractMaskedChannel(px, bMask, bInfo.shift, bInfo.max);
        rgba[d + 3] = 255;
      }
    }
    return encodeRgbaAsPng(width, height, rgba);
  }

  if (bpp === 8 && isRgb) {
    const colorsUsed = buf.readUInt32LE(46) || 256;
    const paletteOffset = 14 + dibSize;
    if (paletteOffset + colorsUsed * 4 > pixelOffset) return null;
    for (let y = 0; y < height; y++) {
      const srcY = topDown ? y : height - 1 - y;
      const srcRow = pixelOffset + srcY * rowStride;
      const dstRow = y * width * 4;
      for (let x = 0; x < width; x++) {
        const idx = buf[srcRow + x]!;
        const pOff = paletteOffset + Math.min(idx, colorsUsed - 1) * 4;
        const d = dstRow + x * 4;
        rgba[d] = buf[pOff + 2]!;
        rgba[d + 1] = buf[pOff + 1]!;
        rgba[d + 2] = buf[pOff]!;
        rgba[d + 3] = 255;
      }
    }
    return encodeRgbaAsPng(width, height, rgba);
  }

  return null;
}
