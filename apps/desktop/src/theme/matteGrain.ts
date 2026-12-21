import { Storage } from "nsh";
import type { ThemeMode } from "./nord";

export type MatteGrainDensity = "fine" | "standard" | "film";
export type MatteGrainScope = "sidebar" | "workbench";

export interface MatteGrainConfig {
  enabled: boolean;
  /** Grain intensity percentage in `[0, 35]`. */
  opacity: number;
  density: MatteGrainDensity;
  scope: MatteGrainScope;
}

export const MATTE_GRAIN_OPACITY_MIN = 0;
export const MATTE_GRAIN_OPACITY_MAX = 35;
export const MATTE_GRAIN_STORAGE_KEY = "anna.theme.matteGrain.v1";

export const DEFAULT_MATTE_GRAIN_CONFIG: Readonly<MatteGrainConfig> = Object.freeze({
  enabled: false,
  opacity: 12,
  density: "standard",
  scope: "workbench",
});

export interface MatteGrainTileAsset {
  key: string;
  density: MatteGrainDensity;
  themeMode: ThemeMode;
  tileSize: number;
  blockSize: number;
  pixelated: boolean;
  dataUrl: string;
}

export function clampMatteGrainOpacity(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_MATTE_GRAIN_CONFIG.opacity;
  return Math.max(
    MATTE_GRAIN_OPACITY_MIN,
    Math.min(MATTE_GRAIN_OPACITY_MAX, Math.round(value)),
  );
}

export function formatMatteGrainOpacity(value: number): string {
  return `${clampMatteGrainOpacity(value)}%`;
}

export function parseMatteGrainOpacityInput(raw: string, fallback: number): number {
  const cleaned = raw.trim().replace(/%$/g, "").trim();
  if (!cleaned) return clampMatteGrainOpacity(fallback);
  const parsed = Number.parseInt(cleaned, 10);
  if (!Number.isFinite(parsed)) return clampMatteGrainOpacity(fallback);
  return clampMatteGrainOpacity(parsed);
}

export function normalizeMatteGrainConfig(
  input?: Partial<MatteGrainConfig> | null,
): MatteGrainConfig {
  const density: MatteGrainDensity =
    input?.density === "fine" || input?.density === "standard" || input?.density === "film"
      ? input.density
      : DEFAULT_MATTE_GRAIN_CONFIG.density;
  const scope: MatteGrainScope =
    input?.scope === "sidebar" || input?.scope === "workbench"
      ? input.scope
      : DEFAULT_MATTE_GRAIN_CONFIG.scope;
  return {
    enabled: Boolean(input?.enabled ?? DEFAULT_MATTE_GRAIN_CONFIG.enabled),
    opacity:
      typeof input?.opacity === "number"
        ? clampMatteGrainOpacity(input.opacity)
        : DEFAULT_MATTE_GRAIN_CONFIG.opacity,
    density,
    scope,
  };
}

export function parseMatteGrainConfig(raw: string | null | undefined): MatteGrainConfig {
  if (typeof raw !== "string" || !raw.trim()) {
    return { ...DEFAULT_MATTE_GRAIN_CONFIG };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<MatteGrainConfig> | null;
    if (!parsed || typeof parsed !== "object") {
      return { ...DEFAULT_MATTE_GRAIN_CONFIG };
    }
    return normalizeMatteGrainConfig(parsed);
  } catch {
    return { ...DEFAULT_MATTE_GRAIN_CONFIG };
  }
}

export function serializeMatteGrainConfig(cfg: MatteGrainConfig): string {
  return JSON.stringify(normalizeMatteGrainConfig(cfg));
}

function getLocalStorageSafe(): {
  getItem?: (k: string) => string | null;
  setItem?: (k: string, v: string) => void;
} | null {
  try {
    const ls = (
      globalThis as unknown as {
        localStorage?: {
          getItem?: (k: string) => string | null;
          setItem?: (k: string, v: string) => void;
        };
      }
    ).localStorage;
    return ls ?? null;
  } catch {
    return null;
  }
}

export function readCachedMatteGrainConfig(): MatteGrainConfig {
  try {
    const raw = getLocalStorageSafe()?.getItem?.(MATTE_GRAIN_STORAGE_KEY);
    return parseMatteGrainConfig(raw);
  } catch {
    return { ...DEFAULT_MATTE_GRAIN_CONFIG };
  }
}

export async function hydrateMatteGrainConfig(): Promise<MatteGrainConfig> {
  try {
    const saved = await Storage.getItem(MATTE_GRAIN_STORAGE_KEY);
    if (typeof saved === "string" && saved.trim()) {
      const parsed = parseMatteGrainConfig(saved);
      try {
        getLocalStorageSafe()?.setItem?.(
          MATTE_GRAIN_STORAGE_KEY,
          serializeMatteGrainConfig(parsed),
        );
      } catch {
        // ignore
      }
      return parsed;
    }
  } catch {
    // ignore storage read errors in non-persistent test runtimes
  }
  return readCachedMatteGrainConfig();
}

export function persistMatteGrainConfig(cfg: MatteGrainConfig): void {
  const serialized = serializeMatteGrainConfig(cfg);
  try {
    getLocalStorageSafe()?.setItem?.(MATTE_GRAIN_STORAGE_KEY, serialized);
  } catch {
    // ignore
  }
  try {
    void Storage.setItem(MATTE_GRAIN_STORAGE_KEY, serialized).catch(() => {});
  } catch {
    // ignore
  }
}

// ============================================================================
// Pre-generated Cached Seamless Transparent PNG Noise Texture Generator
// - Zero external dependencies, works in QuickJS / nsh native / Bun / Browser
// - Generated ONCE per `(density, themeMode)` pair and cached forever in RAM
// ============================================================================

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i]!;
    const b1 = i + 1 < len ? bytes[i + 1]! : 0;
    const b2 = i + 2 < len ? bytes[i + 2]! : 0;
    const tri = (b0 << 16) | (b1 << 8) | b2;
    parts.push(
      BASE64_CHARS[(tri >>> 18) & 63]! +
        BASE64_CHARS[(tri >>> 12) & 63]! +
        (i + 1 < len ? BASE64_CHARS[(tri >>> 6) & 63]! : "=") +
        (i + 2 < len ? BASE64_CHARS[tri & 63]! : "="),
    );
  }
  return parts.join("");
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let s1 = 1;
  let s2 = 0;
  for (let i = 0; i < bytes.length; i++) {
    s1 = (s1 + bytes[i]!) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  return ((s2 << 16) | s1) >>> 0;
}

function writeU32BE(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = (val >>> 24) & 0xff;
  buf[offset + 1] = (val >>> 16) & 0xff;
  buf[offset + 2] = (val >>> 8) & 0xff;
  buf[offset + 3] = val & 0xff;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  writeU32BE(chunk, 0, data.length);
  chunk[4] = type.charCodeAt(0);
  chunk[5] = type.charCodeAt(1);
  chunk[6] = type.charCodeAt(2);
  chunk[7] = type.charCodeAt(3);
  chunk.set(data, 8);
  const crc = crc32(chunk, 4, 8 + data.length);
  writeU32BE(chunk, 8 + data.length, crc);
  return chunk;
}

/** Encodes raw RGBA pixels (`width * height * 4`) into a valid stored-DEFLATE PNG byte array. */
function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const rowBytes = width * 4;
  const rawLen = height * (1 + rowBytes);
  const raw = new Uint8Array(rawLen);
  for (let y = 0; y < height; y++) {
    const dst = y * (1 + rowBytes);
    raw[dst] = 0; // filter type 0 (None)
    raw.set(rgba.subarray(y * rowBytes, (y + 1) * rowBytes), dst + 1);
  }

  // Wrap raw scanlines in stored-DEFLATE zlib stream (max 65535 bytes per block)
  const MAX_BLOCK = 65535;
  const blockCount = Math.max(1, Math.ceil(raw.length / MAX_BLOCK));
  const zlibLen = 2 + raw.length + blockCount * 5 + 4;
  const zlib = new Uint8Array(zlibLen);
  zlib[0] = 0x78; // CMF: deflate, 32K window
  zlib[1] = 0x01; // FLG: no dict, check bits valid (0x7801 % 31 === 0)
  let zPos = 2;
  let srcPos = 0;
  for (let b = 0; b < blockCount; b++) {
    const remaining = raw.length - srcPos;
    const len = Math.min(MAX_BLOCK, remaining);
    const isFinal = b === blockCount - 1 ? 1 : 0;
    zlib[zPos++] = isFinal; // BFINAL | BTYPE=00 (stored)
    zlib[zPos++] = len & 0xff;
    zlib[zPos++] = (len >>> 8) & 0xff;
    const nlen = (~len) & 0xffff;
    zlib[zPos++] = nlen & 0xff;
    zlib[zPos++] = (nlen >>> 8) & 0xff;
    zlib.set(raw.subarray(srcPos, srcPos + len), zPos);
    zPos += len;
    srcPos += len;
  }
  writeU32BE(zlib, zPos, adler32(raw));

  const ihdr = new Uint8Array(13);
  writeU32BE(ihdr, 0, width);
  writeU32BE(ihdr, 4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrChunk = makePngChunk("IHDR", ihdr);
  const idatChunk = makePngChunk("IDAT", zlib);
  const iendChunk = makePngChunk("IEND", new Uint8Array(0));

  const out = new Uint8Array(sig.length + ihdrChunk.length + idatChunk.length + iendChunk.length);
  let p = 0;
  out.set(sig, p);
  p += sig.length;
  out.set(ihdrChunk, p);
  p += ihdrChunk.length;
  out.set(idatChunk, p);
  p += idatChunk.length;
  out.set(iendChunk, p);
  return out;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface DensitySpec {
  tileSize: number;
  blockSize: number;
  seedOffset: number;
  pixelated: boolean;
  alphaBoost: number;
  /** Toroidal smoothing center weight (`< 1` softly damps Nyquist aliasing & wraps seamlessly across tile edges). */
  smoothCenterWeight: number;
  /** Subtle diagonal weight for 3×3 isotropic micro-smoothing on 1px fine grain. */
  smoothDiagWeight: number;
  /** Skip subtle center noise band to keep the surface airy and crisp. */
  deadzone: number;
}

const DENSITY_SPECS: Record<MatteGrainDensity, DensitySpec> = {
  fine: {
    tileSize: 256,
    blockSize: 1,
    seedOffset: 0x19a3,
    pixelated: false,
    alphaBoost: 1.12,
    smoothCenterWeight: 0.68,
    smoothDiagWeight: 0.016,
    deadzone: 0.1,
  },
  standard: {
    tileSize: 256,
    blockSize: 2,
    seedOffset: 0x4b71,
    pixelated: false,
    alphaBoost: 1.08,
    smoothCenterWeight: 0.86,
    smoothDiagWeight: 0,
    deadzone: 0.13,
  },
  film: {
    tileSize: 288,
    blockSize: 3,
    seedOffset: 0x8e2d,
    pixelated: false,
    alphaBoost: 1.18,
    smoothCenterWeight: 0.9,
    smoothDiagWeight: 0,
    deadzone: 0.13,
  },
};

const TILE_CACHE = new Map<string, MatteGrainTileAsset>();

/**
 * Returns a pre-generated, cached seamless transparent PNG noise tile for `(density, themeMode)`.
 * Each pair is synthesized at most once per process lifetime (0 CPU cost per rendered frame).
 *
 * Anti-Moiré & seamless tiling guarantees:
 * - All densities use smooth filtering (`pixelated: false` -> `imageRendering: "auto"`) to prevent
 *   nearest-neighbor grid striping under fractional DPI scaling (125% / 150% / 175%).
 * - Tile dimensions (`256` / `288`) are exact multiples of both `blockSize` and `32`, so edges never
 *   clip partial grain blocks and land on exact physical pixels at all standard display scales.
 * - Noise is zero-mean Irwin-Hall bell-distributed and toroidally filtered modulo `cells`, keeping
 *   statistical density and local correlation continuous across every tile boundary.
 */
export function getMatteGrainTile(
  density: MatteGrainDensity,
  themeMode: ThemeMode,
): MatteGrainTileAsset {
  const key = `${density}:${themeMode}`;
  const cached = TILE_CACHE.get(key);
  if (cached) return cached;

  const spec = DENSITY_SPECS[density];
  const size = spec.tileSize;
  const block = spec.blockSize;
  const cells = Math.ceil(size / block);
  const totalCells = cells * cells;
  const rand = mulberry32(0x2026c198 ^ spec.seedOffset ^ (themeMode === "dark" ? 0x55aa : 0xaa55));
  const rawField = new Float32Array(totalCells);
  let sum = 0;
  for (let i = 0; i < totalCells; i++) {
    // 3-uniform Irwin-Hall bell distribution in [-1, 1] for smooth, organic low-contrast matte grain
    const v = (rand() + rand() + rand()) / 1.5 - 1;
    rawField[i] = v;
    sum += v;
  }
  const mean = sum / totalCells;
  for (let i = 0; i < totalCells; i++) {
    rawField[i] = rawField[i]! - mean;
  }

  const field = new Float32Array(totalCells);
  const wCenter = spec.smoothCenterWeight;
  const wDiag = spec.smoothDiagWeight;
  const wCard = Math.max(0, (1 - wCenter - 4 * wDiag) / 4);
  for (let cy = 0; cy < cells; cy++) {
    const ym = (cy - 1 + cells) % cells;
    const yp = (cy + 1) % cells;
    const rowC = cy * cells;
    const rowM = ym * cells;
    const rowP = yp * cells;
    for (let cx = 0; cx < cells; cx++) {
      const xm = (cx - 1 + cells) % cells;
      const xp = (cx + 1) % cells;
      let val =
        wCenter * rawField[rowC + cx]! +
        wCard *
          (rawField[rowC + xm]! +
            rawField[rowC + xp]! +
            rawField[rowM + cx]! +
            rawField[rowP + cx]!);
      if (wDiag > 0) {
        val +=
          wDiag *
          (rawField[rowM + xm]! +
            rawField[rowM + xp]! +
            rawField[rowP + xm]! +
            rawField[rowP + xp]!);
      }
      field[rowC + cx] = Math.max(-1, Math.min(1, val));
    }
  }

  const rgba = new Uint8Array(size * size * 4);
  const isDark = themeMode === "dark";

  for (let cy = 0; cy < cells; cy++) {
    for (let cx = 0; cx < cells; cx++) {
      const n = field[cy * cells + cx]!;
      const mag = Math.abs(n);
      // Skip subtle center band so the tile stays crisp, airy and transparent
      if (mag < spec.deadzone) continue;

      let r: number;
      let g: number;
      let b: number;
      let a: number;

      if (isDark) {
        if (n >= 0) {
          // Frosted silver-ice micro highlight
          r = 232;
          g = 238;
          b = 248;
          a = Math.min(255, Math.round(mag * 165 * spec.alphaBoost));
        } else {
          // Subtle deep matte shadow pit
          r = 12;
          g = 16;
          b = 24;
          a = Math.min(255, Math.round(mag * 135 * spec.alphaBoost));
        }
      } else {
        if (n >= 0) {
          // Fine slate-paper mineral speckle
          r = 42;
          g = 50;
          b = 64;
          a = Math.min(255, Math.round(mag * 155 * spec.alphaBoost));
        } else {
          // Crisp warm-white paper highlight
          r = 255;
          g = 255;
          b = 255;
          a = Math.min(255, Math.round(mag * 125 * spec.alphaBoost));
        }
      }

      const startY = cy * block;
      const startX = cx * block;
      const endY = Math.min(size, startY + block);
      const endX = Math.min(size, startX + block);

      for (let py = startY; py < endY; py++) {
        for (let px = startX; px < endX; px++) {
          const idx = (py * size + px) * 4;
          rgba[idx] = r;
          rgba[idx + 1] = g;
          rgba[idx + 2] = b;
          rgba[idx + 3] = a;
        }
      }
    }
  }

  const png = encodeRgbaPng(size, size, rgba);
  const asset: MatteGrainTileAsset = {
    key,
    density,
    themeMode,
    tileSize: size,
    blockSize: block,
    pixelated: spec.pixelated,
    dataUrl: `data:image/png;base64,${bytesToBase64(png)}`,
  };
  TILE_CACHE.set(key, asset);
  return asset;
}

/** Exposes current cached texture count for verification & unit tests. */
export function getMatteGrainTileCacheSize(): number {
  return TILE_CACHE.size;
}

/** Clears cached grain textures (intended for unit tests only). */
export function clearMatteGrainTileCache(): void {
  TILE_CACHE.clear();
}
