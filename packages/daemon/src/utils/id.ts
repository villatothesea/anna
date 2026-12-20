import { randomBytes } from "node:crypto";

/**
 * Generates a time-ordered UUIDv7 string (optionally prefixed, e.g. 'proj_019...').
 */
export function uuidv7(prefix?: string): string {
  const now = BigInt(Date.now());
  const rand = randomBytes(10);
  const bytes = new Uint8Array(16);

  // 48-bit big-endian Unix timestamp in milliseconds
  bytes[0] = Number((now >> 40n) & 0xffn);
  bytes[1] = Number((now >> 32n) & 0xffn);
  bytes[2] = Number((now >> 24n) & 0xffn);
  bytes[3] = Number((now >> 16n) & 0xffn);
  bytes[4] = Number((now >> 8n) & 0xffn);
  bytes[5] = Number(now & 0xffn);

  // version 7
  bytes[6] = (rand[0]! & 0x0f) | 0x70;
  bytes[7] = rand[1]!;
  // variant 10xx
  bytes[8] = (rand[2]! & 0x3f) | 0x80;
  bytes.set(rand.subarray(3, 10), 9);

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return prefix ? `${prefix}_${uuid}` : uuid;
}

export function slugify(input: string, fallback = "item"): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return cleaned || fallback;
}

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function normalizeWinPath(inputPath: string): string {
  return inputPath.replace(/[\\/]+$/, "").replace(/\//g, process.platform === "win32" ? "\\" : "/");
}
