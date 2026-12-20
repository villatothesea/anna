import type { PairingPayloadDTO, RemoteHostConfigDTO } from "./types";

export type QrEcLevel = "L" | "M";

export interface QrMatrix {
  version: number;
  size: number;
  modules: boolean[][];
}

export interface QrSvgOptions {
  /** Total pixel width & height of the generated SVG. Default 368 (2x HiDPI crisp). */
  size?: number;
  /** Quiet-zone border in modules (ISO/IEC 18004 recommends 4). Default 4. */
  margin?: number;
  /** Fill color for dark modules. Default "#000000". */
  darkColor?: string;
  /** Background color for light modules / quiet zone. Default "#FFFFFF". */
  lightColor?: string;
}

interface VersionBlockSpec {
  blocks1: number;
  dataPerBlock1: number;
  blocks2: number;
  dataPerBlock2: number;
  ecPerBlock: number;
}

// ISO/IEC 18004 Table 9 — Versions 1..16 for EC Level L and M (up to 586 bytes at V16-L)
const VERSION_SPECS: Record<QrEcLevel, readonly VersionBlockSpec[]> = {
  L: [
    { blocks1: 1, dataPerBlock1: 19, blocks2: 0, dataPerBlock2: 0, ecPerBlock: 7 },    // V1 (21)
    { blocks1: 1, dataPerBlock1: 34, blocks2: 0, dataPerBlock2: 0, ecPerBlock: 10 },   // V2 (25)
    { blocks1: 1, dataPerBlock1: 55, blocks2: 0, dataPerBlock2: 0, ecPerBlock: 15 },   // V3 (29)
    { blocks1: 1, dataPerBlock1: 80, blocks2: 0, dataPerBlock2: 0, ecPerBlock: 20 },   // V4 (33)
    { blocks1: 1, dataPerBlock1: 108, blocks2: 0, dataPerBlock2: 0, ecPerBlock: 26 },  // V5 (37)
    { blocks1: 2, dataPerBlock1: 68, blocks2: 0, dataPerBlock2: 0, ecPerBlock: 18 },   // V6 (41)
    { blocks1: 2, dataPerBlock1: 78, blocks2: 0, dataPerBlock2: 0, ecPerBlock: 20 },   // V7 (45)
    { blocks1: 2, dataPerBlock1: 97, blocks2: 0, dataPerBlock2: 0, ecPerBlock: 24 },   // V8 (49)
    { blocks1: 2, dataPerBlock1: 116, blocks2: 0, dataPerBlock2: 0, ecPerBlock: 30 },  // V9 (53)
    { blocks1: 2, dataPerBlock1: 68, blocks2: 2, dataPerBlock2: 69, ecPerBlock: 18 },  // V10 (57)
    { blocks1: 4, dataPerBlock1: 81, blocks2: 0, dataPerBlock2: 0, ecPerBlock: 20 },   // V11 (61)
    { blocks1: 2, dataPerBlock1: 92, blocks2: 2, dataPerBlock2: 93, ecPerBlock: 24 },  // V12 (65)
    { blocks1: 4, dataPerBlock1: 107, blocks2: 0, dataPerBlock2: 0, ecPerBlock: 26 },  // V13 (69)
    { blocks1: 3, dataPerBlock1: 115, blocks2: 1, dataPerBlock2: 116, ecPerBlock: 30 },// V14 (73)
    { blocks1: 5, dataPerBlock1: 87, blocks2: 1, dataPerBlock2: 88, ecPerBlock: 22 },  // V15 (77)
    { blocks1: 5, dataPerBlock1: 98, blocks2: 1, dataPerBlock2: 99, ecPerBlock: 24 },  // V16 (81)
  ],
  M: [
    { blocks1: 1, dataPerBlock1: 16, blocks2: 0, dataPerBlock2: 0, ecPerBlock: 10 },   // V1
    { blocks1: 1, dataPerBlock1: 28, blocks2: 0, dataPerBlock2: 0, ecPerBlock: 16 },   // V2
    { blocks1: 1, dataPerBlock1: 44, blocks2: 0, dataPerBlock2: 0, ecPerBlock: 26 },   // V3
    { blocks1: 2, dataPerBlock1: 32, blocks2: 0, dataPerBlock2: 0, ecPerBlock: 18 },   // V4
    { blocks1: 2, dataPerBlock1: 43, blocks2: 0, dataPerBlock2: 0, ecPerBlock: 24 },   // V5
    { blocks1: 4, dataPerBlock1: 27, blocks2: 0, dataPerBlock2: 0, ecPerBlock: 16 },   // V6
    { blocks1: 4, dataPerBlock1: 31, blocks2: 0, dataPerBlock2: 0, ecPerBlock: 18 },   // V7
    { blocks1: 2, dataPerBlock1: 38, blocks2: 2, dataPerBlock2: 39, ecPerBlock: 22 },  // V8
    { blocks1: 3, dataPerBlock1: 36, blocks2: 2, dataPerBlock2: 37, ecPerBlock: 22 },  // V9
    { blocks1: 4, dataPerBlock1: 43, blocks2: 1, dataPerBlock2: 44, ecPerBlock: 26 },  // V10
    { blocks1: 1, dataPerBlock1: 50, blocks2: 4, dataPerBlock2: 51, ecPerBlock: 30 },  // V11
    { blocks1: 6, dataPerBlock1: 36, blocks2: 2, dataPerBlock2: 37, ecPerBlock: 22 },  // V12
    { blocks1: 8, dataPerBlock1: 37, blocks2: 1, dataPerBlock2: 38, ecPerBlock: 22 },  // V13
    { blocks1: 4, dataPerBlock1: 40, blocks2: 5, dataPerBlock2: 41, ecPerBlock: 24 },  // V14
    { blocks1: 5, dataPerBlock1: 41, blocks2: 5, dataPerBlock2: 42, ecPerBlock: 24 },  // V15
    { blocks1: 7, dataPerBlock1: 45, blocks2: 3, dataPerBlock2: 46, ecPerBlock: 28 },  // V16
  ],
};

const ALIGNMENT_CENTERS: readonly (readonly number[])[] = [
  [],                 // V1
  [6, 18],            // V2
  [6, 22],            // V3
  [6, 26],            // V4
  [6, 30],            // V5
  [6, 34],            // V6
  [6, 22, 38],        // V7
  [6, 24, 42],        // V8
  [6, 26, 46],        // V9
  [6, 28, 50],        // V10
  [6, 30, 54],        // V11
  [6, 32, 58],        // V12
  [6, 34, 62],        // V13
  [6, 26, 46, 66],    // V14
  [6, 26, 48, 70],    // V15
  [6, 26, 50, 74],    // V16
];

// GF(256) lookup tables for Reed-Solomon (primitive poly 0x11D)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j]!;
      next[j + 1] ^= gfMul(poly[j]!, factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i]! ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        rem[j] ^= gfMul(gen[j + 1]!, factor);
      }
    }
  }
  return rem;
}

function utf8Bytes(text: string): Uint8Array {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text);
  }
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else {
      out.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(out);
}

function totalDataBytes(spec: VersionBlockSpec): number {
  return spec.blocks1 * spec.dataPerBlock1 + spec.blocks2 * spec.dataPerBlock2;
}

function selectVersion(byteLen: number, ecLevel: QrEcLevel): number {
  const specs = VERSION_SPECS[ecLevel];
  for (let v = 1; v <= specs.length; v += 1) {
    const capacityBits = totalDataBytes(specs[v - 1]!) * 8;
    const countBits = v <= 9 ? 8 : 16;
    const neededBits = 4 + countBits + byteLen * 8;
    if (neededBits <= capacityBits) return v;
  }
  throw new Error(`QR payload too large (${byteLen} bytes for level ${ecLevel})`);
}

function encodeDataCodewords(bytes: Uint8Array, version: number, totalBytes: number): Uint8Array {
  const bits: number[] = [];
  const pushBits = (val: number, count: number) => {
    for (let i = count - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };

  // Byte mode indicator (0100)
  pushBits(0b0100, 4);
  // Character count indicator
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  // Payload bytes
  for (let i = 0; i < bytes.length; i += 1) {
    pushBits(bytes[i]!, 8);
  }

  const capacityBits = totalBytes * 8;
  // Terminator (up to 4 zero bits)
  const termBits = Math.min(4, capacityBits - bits.length);
  pushBits(0, termBits);
  // Pad to byte boundary
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const out = new Uint8Array(totalBytes);
  const writtenBytes = bits.length / 8;
  for (let i = 0; i < writtenBytes; i += 1) {
    let b = 0;
    for (let j = 0; j < 8; j += 1) {
      b = (b << 1) | bits[i * 8 + j]!;
    }
    out[i] = b;
  }

  // Pad bytes alternating 0xEC, 0x11
  let padToggle = true;
  for (let i = writtenBytes; i < totalBytes; i += 1) {
    out[i] = padToggle ? 0xec : 0x11;
    padToggle = !padToggle;
  }
  return out;
}

function interleaveCodewords(data: Uint8Array, spec: VersionBlockSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;

  for (let i = 0; i < spec.blocks1; i += 1) {
    const blk = data.slice(offset, offset + spec.dataPerBlock1);
    offset += spec.dataPerBlock1;
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeRemainder(blk, spec.ecPerBlock));
  }
  for (let i = 0; i < spec.blocks2; i += 1) {
    const blk = data.slice(offset, offset + spec.dataPerBlock2);
    offset += spec.dataPerBlock2;
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeRemainder(blk, spec.ecPerBlock));
  }

  const maxDataLen = Math.max(spec.dataPerBlock1, spec.dataPerBlock2);
  const result: number[] = [];
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const blk of dataBlocks) {
      if (i < blk.length) result.push(blk[i]!);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const ec of ecBlocks) {
      result.push(ec[i]!);
    }
  }
  return new Uint8Array(result);
}

function bchFormatBits(ecLevel: QrEcLevel, mask: number): number {
  const ecBits = ecLevel === "L" ? 0b01 : 0b00;
  const data = (ecBits << 3) | (mask & 0b111);
  let rem = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= 0x537 << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function bchVersionBits(version: number): number {
  let rem = version << 12;
  for (let i = 17; i >= 12; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= 0x1f25 << (i - 12);
    }
  }
  return (version << 12) | rem;
}

function maskPredicate(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function computePenalty(grid: boolean[][]): number {
  const n = grid.length;
  let penalty = 0;

  // Rule 1: adjacent modules in row/col with same color
  for (let r = 0; r < n; r += 1) {
    let runColor = grid[r]![0]!;
    let runLen = 1;
    for (let c = 1; c < n; c += 1) {
      if (grid[r]![c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = grid[r]![c]!;
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < n; c += 1) {
    let runColor = grid[0]![c]!;
    let runLen = 1;
    for (let r = 1; r < n; r += 1) {
      if (grid[r]![c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = grid[r]![c]!;
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < n - 1; r += 1) {
    for (let c = 0; c < n - 1; c += 1) {
      const v = grid[r]![c]!;
      if (grid[r]![c + 1] === v && grid[r + 1]![c] === v && grid[r + 1]![c + 1] === v) {
        penalty += 3;
      }
    }
  }

  // Rule 4: dark module ratio deviation from 50%
  let dark = 0;
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (grid[r]![c]) dark += 1;
    }
  }
  const pct = (dark * 100) / (n * n);
  const k = Math.floor(Math.abs(pct - 50) / 5);
  penalty += k * 10;

  return penalty;
}

function drawFormatBits(grid: boolean[][], ecLevel: QrEcLevel, mask: number): void {
  const n = grid.length;
  const bits = bchFormatBits(ecLevel, mask);

  // Bit 14 -> 0 around top-left finder
  const bitAt = (i: number) => ((bits >>> i) & 1) === 1;
  // Horizontal copy 1 (row 8)
  for (let c = 0; c <= 5; c += 1) grid[8]![c] = bitAt(14 - c);
  grid[8]![7] = bitAt(8);
  grid[8]![8] = bitAt(7);
  grid[7]![8] = bitAt(6);
  for (let r = 5; r >= 0; r -= 1) grid[r]![8] = bitAt(r);

  // Copy 2 (bottom-left col 8 & top-right row 8)
  for (let i = 0; i < 7; i += 1) {
    grid[n - 1 - i]![8] = bitAt(14 - i);
  }
  for (let i = 0; i < 8; i += 1) {
    grid[8]![n - 8 + i] = bitAt(7 - i);
  }
}

/**
 * Encodes a UTF-8 string into an ISO/IEC 18004 QR Code matrix (Versions 1–10).
 */
export function encodeQrMatrix(text: string, ecLevel: QrEcLevel = "M"): QrMatrix {
  const bytes = utf8Bytes(text);
  let level: QrEcLevel = ecLevel;
  let version: number;
  try {
    version = selectVersion(bytes.length, level);
  } catch {
    level = "L";
    version = selectVersion(bytes.length, level);
  }

  const spec = VERSION_SPECS[level][version - 1]!;
  const size = version * 4 + 17;
  const dataCodewords = encodeDataCodewords(bytes, version, totalDataBytes(spec));
  const finalCodewords = interleaveCodewords(dataCodewords, spec);

  const modules: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const isFunction: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r]![c] = dark;
    isFunction[r]![c] = true;
  };

  // Finder patterns + 1-module white separator
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFn(r, c, inOuter && (onBorder || inCore));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0;
    if (!isFunction[6]![i]) setFn(6, i, dark);
    if (!isFunction[i]![6]) setFn(i, 6, dark);
  }

  // Alignment patterns (V2+): only skip the 3 corners occupied by finder patterns
  // (NOT timing-line intersections like (6, 22) / (22, 6) on V7+!)
  const centers = ALIGNMENT_CENTERS[version - 1]!;
  for (const rCenter of centers) {
    for (const cCenter of centers) {
      const inTopLeft = rCenter <= 8 && cCenter <= 8;
      const inTopRight = rCenter <= 8 && cCenter >= size - 8;
      const inBottomLeft = rCenter >= size - 8 && cCenter <= 8;
      if (inTopLeft || inTopRight || inBottomLeft) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFn(rCenter + dr, cCenter + dc, dist === 2 || dist === 0);
        }
      }
    }
  }

  // Reserve format info areas + fixed dark module
  for (let i = 0; i <= 8; i += 1) {
    if (!isFunction[8]![i]) setFn(8, i, false);
    if (!isFunction[i]![8]) setFn(i, 8, false);
  }
  for (let i = size - 8; i < size; i += 1) {
    if (!isFunction[8]![i]) setFn(8, i, false);
    if (!isFunction[i]![8]) setFn(i, 8, false);
  }
  setFn(4 * version + 9, 8, true);

  // Version info areas (V7+)
  if (version >= 7) {
    const vBits = bchVersionBits(version);
    for (let i = 0; i < 18; i += 1) {
      const bit = ((vBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFn(a, b, bit);
      setFn(b, a, bit);
    }
  }

  // Place data & EC bits in zigzag columns
  let bitIndex = 0;
  const totalBits = finalCodewords.length * 8;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // skip vertical timing column
    for (let vert = 0; vert < size; vert += 1) {
      const r = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j += 1) {
        const c = right - j;
        if (isFunction[r]![c]) continue;
        let bit = false;
        if (bitIndex < totalBits) {
          bit = ((finalCodewords[bitIndex >>> 3]! >>> (7 - (bitIndex & 7))) & 1) === 1;
          bitIndex += 1;
        }
        modules[r]![c] = bit;
      }
    }
    upward = !upward;
  }

  // Evaluate all 8 masks and pick lowest penalty
  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestGrid = modules;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = modules.map((row, r) =>
      row.map((val, c) => (isFunction[r]![c] ? val : maskPredicate(mask, r, c) ? !val : val)),
    );
    drawFormatBits(candidate, level, mask);
    const p = computePenalty(candidate);
    if (p < bestPenalty) {
      bestPenalty = p;
      bestMask = mask;
      bestGrid = candidate;
    }
  }

  // Ensure format bits match selected bestMask
  drawFormatBits(bestGrid, level, bestMask);
  return { version, size, modules: bestGrid };
}

/**
 * Renders a UTF-8 payload as a compact pure SVG QR code (single merged `<path>`).
 */
export function renderQrSvg(text: string, options?: QrSvgOptions): string {
  let matrix: QrMatrix;
  try {
    matrix = encodeQrMatrix(text, "M");
  } catch {
    matrix = encodeQrMatrix(text, "L");
  }
  const { size, modules } = matrix;
  const margin = Math.max(0, Math.floor(options?.margin ?? 4));
  const pixelSize = Math.max(64, Math.floor(options?.size ?? 368));
  const darkColor = options?.darkColor ?? "#000000";
  const lightColor = options?.lightColor ?? "#FFFFFF";
  const viewBoxSize = size + margin * 2;

  const pathParts: string[] = [];
  for (let r = 0; r < size; r += 1) {
    const row = modules[r]!;
    let c = 0;
    while (c < size) {
      if (!row[c]) {
        c += 1;
        continue;
      }
      const start = c;
      while (c < size && row[c]) c += 1;
      const runWidth = c - start;
      pathParts.push(`M${start + margin} ${r + margin}h${runWidth}v1h-${runWidth}z`);
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${pixelSize}" height="${pixelSize}" viewBox="0 0 ${viewBoxSize} ${viewBoxSize}" shape-rendering="crispEdges">`,
    `<rect width="100%" height="100%" fill="${lightColor}"/>`,
    `<path fill="${darkColor}" d="${pathParts.join("")}"/>`,
    `</svg>`,
  ].join("");
}

/**
 * Renders a pure SVG QR code encoded as a `data:image/svg+xml;base64,...` URI for `nsh` `<Image>`.
 */
export function renderQrSvgDataUrl(text: string, options?: QrSvgOptions): string {
  const svg = renderQrSvg(text, options);
  const bytes = utf8Bytes(svg);
  let encoded: string;
  if (typeof btoa === "function") {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 1) {
      bin += String.fromCharCode(bytes[i]!);
    }
    encoded = btoa(bin);
  } else {
    encoded = Buffer.from(bytes).toString("base64");
  }
  return `data:image/svg+xml;base64,${encoded}`;
}

/**
 * Resolves the temporary one-time QR pairing URI (`anna://pair?v=2&...`).
 * - Prefers the daemon-supplied `pairing.qrPayload`.
 * - Falls back to assembling `anna://pair?v=2&...` carrying LAN direct URL(s) (`lan` / `lanUrls`)
 *   and optional `relay` URL (mobile prefers LAN over same Wi-Fi and falls back to Relay over internet).
 * - Returns `""` only when neither LAN URL nor Relay URL is available.
 */
export function resolvePairingQrPayload(
  pairing: PairingPayloadDTO,
  config?: RemoteHostConfigDTO | null,
): string {
  const direct = (pairing.qrPayload ?? "").trim();
  if (direct) return direct;

  const relayUrl = (pairing.relayUrl || config?.relayUrl || "").trim().replace(/\/+$/, "");
  const lanSet = new Set<string>();
  const addLan = (raw: string | null | undefined) => {
    const clean = (raw ?? "").trim().replace(/\/+$/, "");
    if (clean) lanSet.add(clean);
  };
  addLan(pairing.lanUrl);
  if (Array.isArray(pairing.lanUrls)) {
    for (const u of pairing.lanUrls) addLan(u);
  }
  if (Array.isArray(config?.lanUrls)) {
    for (const u of config.lanUrls) addLan(u);
  }
  const lanUrls = Array.from(lanSet).slice(0, 3);

  if (!relayUrl && lanUrls.length === 0) return "";

  const params = new URLSearchParams({
    v: "2",
  });
  if (relayUrl) {
    params.set("relay", relayUrl);
  }
  if (lanUrls.length > 0) {
    params.set("lan", lanUrls[0]!);
    if (lanUrls.length > 1) {
      params.set("lanUrls", lanUrls.join(","));
    }
  }
  params.set("code", pairing.pairingCode.trim());
  params.set("hostId", (pairing.hostId || config?.hostId || "").trim());
  params.set("hostName", (pairing.hostName || config?.hostName || "").trim());
  params.set("pubKey", (pairing.hostPubKey || config?.hostPubKey || "").trim());
  params.set("exp", String(pairing.expiresAt));
  return `anna://pair?${params.toString()}`;
}
