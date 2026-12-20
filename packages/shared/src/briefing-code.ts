/**
 * Fixed 3-character alphanumeric numbering system for ANNA Briefing V2
 * round cards (`C-xxx`) and release packages (`R-xxx`).
 *
 * Uses the 32-character Crockford Base32 alphabet (`0-9` + 22 unambiguous uppercase
 * letters excluding `I`, `L`, `O`, `U`), giving a single-project capacity of
 * `32^3 - 1 = 32,767` strictly 3-character codes:
 *
 * - Tier 1 (`1 .. 999`):        `001` .. `999`  (pure 3-digit zero-padded; 100% compatible with legacy codes)
 * - Tier 2 (`1,000 .. 3,199`):  `A00` .. `Z99`  (1 letter + 2 digits; 22 × 100 = 2,200 codes)
 * - Tier 3 (`3,200 .. 32,767`): `00A` .. `ZZZ`  (remaining 29,568 3-char Crockford Base32 codes in strictly
 *                               ascending Base32 / ASCII order, disjoint from Tiers 1 & 2, ending at `ZZZ`)
 */

export const FIXED3_DIGITS = "0123456789";
export const FIXED3_LETTERS = "ABCDEFGHJKMNPQRSTVWXYZ";
export const FIXED3_ALPHABET = `${FIXED3_DIGITS}${FIXED3_LETTERS}`;

export const FIXED3_MIN_SEQ = 1;
export const FIXED3_NUMERIC_MAX_SEQ = 999;
export const FIXED3_ALPHA_NUMERIC_MAX_SEQ = 3199;
export const FIXED3_MAX_SEQ = 32767;

const TIER2_START_SEQ = 1000;
const TIER3_START_SEQ = 3200;
/** Per first-character capacity in Tier 3: `32 * 32 - 10 * 10 = 924` non-`DD` suffix pairs. */
const TIER3_PER_FIRST_CHAR = 924;
/** Count of `(digit, letter)` suffix pairs per first character in Tier 3: `10 * 22 = 220`. */
const TIER3_DIGIT_MID_COUNT = 220;

export type BriefingCodePrefix = "C" | "R";

export interface ParsedBriefingCode {
  prefix: BriefingCodePrefix;
  body: string;
  seq: number;
  /** Canonical uppercase code, e.g. `C-047`, `C-A00`, `R-B12`. */
  code: string;
}

/** Exact regex source for a 3-character Crockford Base32 code body (excludes `I/L/O/U`). */
export const FIXED3_CODE_BODY_PATTERN = "[0-9A-HJKMNP-TV-Z]{3}";

/** Matches a 3-character Crockford Base32 body (case-insensitive; use `parseFixed3Code` to reject `000`). */
export const FIXED3_CODE_RE = /^[0-9A-HJKMNP-TV-Z]{3}$/i;

/** Matches a Briefing V2 round card code such as `C-047`, `C-A00`, `C-00A` (case-insensitive). */
export const TASK_CARD_CODE_RE = /^C-[0-9A-HJKMNP-TV-Z]{3}$/i;

/** Matches a Briefing V2 release code such as `R-014`, `R-B12`, `R-ZZZ` (case-insensitive). */
export const RELEASE_CODE_RE = /^R-[0-9A-HJKMNP-TV-Z]{3}$/i;

/** Matches either a `C-xxx` or `R-xxx` Briefing V2 code (case-insensitive). */
export const BRIEFING_CODE_RE = /^([CR])-([0-9A-HJKMNP-TV-Z]{3})$/i;

const CHAR_TO_VAL = new Int8Array(128).fill(-1);
for (let i = 0; i < FIXED3_ALPHABET.length; i += 1) {
  const upper = FIXED3_ALPHABET.charCodeAt(i);
  CHAR_TO_VAL[upper] = i;
  if (upper >= 65 && upper <= 90) {
    CHAR_TO_VAL[upper + 32] = i;
  }
}

function charToVal(ch: number): number {
  return ch >= 0 && ch < 128 ? CHAR_TO_VAL[ch]! : -1;
}

/**
 * Encodes a positive integer sequence number (`1 .. 32,767`) into a strict 3-character
 * uppercase Crockford Base32 alphanumeric code (`001..999` → `A00..Z99` → `00A..ZZZ`).
 */
export function formatFixed3Code(seq: number): string {
  if (!Number.isInteger(seq) || seq < FIXED3_MIN_SEQ || seq > FIXED3_MAX_SEQ) {
    throw new RangeError(
      `Fixed-3 briefing sequence out of range: expected integer in [${FIXED3_MIN_SEQ}, ${FIXED3_MAX_SEQ}], got ${String(seq)}`,
    );
  }

  if (seq <= FIXED3_NUMERIC_MAX_SEQ) {
    const d0 = Math.floor(seq / 100);
    const d1 = Math.floor((seq % 100) / 10);
    const d2 = seq % 10;
    return `${FIXED3_ALPHABET[d0]}${FIXED3_ALPHABET[d1]}${FIXED3_ALPHABET[d2]}`;
  }

  if (seq <= FIXED3_ALPHA_NUMERIC_MAX_SEQ) {
    const offset = seq - TIER2_START_SEQ;
    const c0 = 10 + Math.floor(offset / 100);
    const d1 = Math.floor((offset % 100) / 10);
    const d2 = offset % 10;
    return `${FIXED3_ALPHABET[c0]}${FIXED3_ALPHABET[d1]}${FIXED3_ALPHABET[d2]}`;
  }

  const offset = seq - TIER3_START_SEQ;
  const c0 = Math.floor(offset / TIER3_PER_FIRST_CHAR);
  const rem = offset % TIER3_PER_FIRST_CHAR;
  let c1: number;
  let c2: number;
  if (rem < TIER3_DIGIT_MID_COUNT) {
    c1 = Math.floor(rem / 22);
    c2 = 10 + (rem % 22);
  } else {
    const r2 = rem - TIER3_DIGIT_MID_COUNT;
    c1 = 10 + Math.floor(r2 / 32);
    c2 = r2 % 32;
  }
  return `${FIXED3_ALPHABET[c0]}${FIXED3_ALPHABET[c1]}${FIXED3_ALPHABET[c2]}`;
}

/**
 * Decodes a 3-character fixed-width code (`001..999`, `A00..Z99`, `00A..ZZZ`) back to its
 * positive integer sequence number (`1 .. 32,767`). Case-insensitive; returns `null` for
 * `000`, wrong length, or any invalid/confusable character (`I`, `L`, `O`, `U`, etc.).
 */
export function parseFixed3Code(raw: string): number | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length !== 3) return null;

  const v0 = charToVal(trimmed.charCodeAt(0));
  const v1 = charToVal(trimmed.charCodeAt(1));
  const v2 = charToVal(trimmed.charCodeAt(2));
  if (v0 < 0 || v1 < 0 || v2 < 0) return null;

  if (v1 < 10 && v2 < 10) {
    if (v0 < 10) {
      const seq = v0 * 100 + v1 * 10 + v2;
      return seq >= FIXED3_MIN_SEQ ? seq : null;
    }
    return TIER2_START_SEQ + (v0 - 10) * 100 + v1 * 10 + v2;
  }

  const rem = v1 < 10 ? v1 * 22 + (v2 - 10) : TIER3_DIGIT_MID_COUNT + (v1 - 10) * 32 + v2;
  return TIER3_START_SEQ + v0 * TIER3_PER_FIRST_CHAR + rem;
}

/** Formats a prefixed Briefing V2 code (`C-xxx` or `R-xxx`) from `seq`. */
export function formatBriefingCode(prefix: BriefingCodePrefix, seq: number): string {
  return `${prefix}-${formatFixed3Code(seq)}`;
}

/** Formats a Briefing V2 round card code (`C-001` .. `C-999` → `C-A00` .. `C-Z99` → `C-00A` .. `C-ZZZ`). */
export function formatTaskCardCode(seq: number): string {
  return `C-${formatFixed3Code(seq)}`;
}

/** Formats a Briefing V2 release code (`R-001` .. `R-999` → `R-A00` .. `R-Z99` → `R-00A` .. `R-ZZZ`). */
export function formatReleaseCode(seq: number): string {
  return `R-${formatFixed3Code(seq)}`;
}

/** Parses a prefixed Briefing V2 code (`C-xxx` or `R-xxx`, case-insensitive) into prefix, body, and `seq`. */
export function parseBriefingCode(raw: string): ParsedBriefingCode | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length !== 5 || trimmed[1] !== "-") return null;
  const prefixRaw = trimmed[0]!.toUpperCase();
  if (prefixRaw !== "C" && prefixRaw !== "R") return null;
  const body = trimmed.slice(2).toUpperCase();
  const seq = parseFixed3Code(body);
  if (seq === null) return null;
  return {
    prefix: prefixRaw,
    body,
    seq,
    code: `${prefixRaw}-${body}`,
  };
}

/** Parses a Briefing V2 round card code (`C-xxx`, case-insensitive) back to its integer `seq`, or `null`. */
export function parseTaskCardCode(raw: string): number | null {
  const parsed = parseBriefingCode(raw);
  return parsed?.prefix === "C" ? parsed.seq : null;
}

/** Parses a Briefing V2 release code (`R-xxx`, case-insensitive) back to its integer `seq`, or `null`. */
export function parseReleaseCode(raw: string): number | null {
  const parsed = parseBriefingCode(raw);
  return parsed?.prefix === "R" ? parsed.seq : null;
}

/** Returns `true` when `raw` is a valid fixed-3 code body (`001..ZZZ`, excluding `000` and `I/L/O/U`). */
export function isValidFixed3Code(raw: string): boolean {
  return parseFixed3Code(raw) !== null;
}

/** Returns `true` when `raw` is a valid Briefing V2 code (`C-xxx` / `R-xxx`), optionally constrained by `prefix`. */
export function isValidBriefingCode(raw: string, prefix?: BriefingCodePrefix): boolean {
  const parsed = parseBriefingCode(raw);
  return parsed !== null && (prefix === undefined || parsed.prefix === prefix);
}

/**
 * Compares two fixed-3 code bodies in true numeric sequence order (`001 < 999 < A00 < Z99 < 00A < ZZZ`).
 * Falls back to lexicographical order if either argument is not a valid fixed-3 code.
 */
export function compareFixed3Codes(a: string, b: string): number {
  const seqA = parseFixed3Code(a);
  const seqB = parseFixed3Code(b);
  if (seqA !== null && seqB !== null) return seqA - seqB;
  if (seqA !== null) return -1;
  if (seqB !== null) return 1;
  return a.localeCompare(b);
}

/**
 * Compares two prefixed Briefing V2 codes (`C-xxx` / `R-xxx`) by prefix (`C` before `R`) and then
 * true numeric sequence order (`C-001 < C-999 < C-A00 < C-Z99 < C-00A < C-ZZZ`).
 */
export function compareBriefingCodes(a: string, b: string): number {
  const parsedA = parseBriefingCode(a);
  const parsedB = parseBriefingCode(b);
  if (parsedA && parsedB) {
    if (parsedA.prefix !== parsedB.prefix) {
      return parsedA.prefix < parsedB.prefix ? -1 : 1;
    }
    return parsedA.seq - parsedB.seq;
  }
  if (parsedA) return -1;
  if (parsedB) return 1;
  return a.localeCompare(b);
}

/**
 * Extracts all unique valid Briefing V2 codes (`C-xxx` / `R-xxx`) referenced in freeform text
 * (such as commit subjects `[C-A00/chk_1]`, search queries, or release notes), preserving first-seen order.
 */
export function extractBriefingCodes(
  text: string,
  prefix?: BriefingCodePrefix,
): ParsedBriefingCode[] {
  if (typeof text !== "string" || !text.trim()) return [];
  const re = /(?:^|[^A-Za-z0-9])([CR]-[0-9A-HJKMNP-TV-Z]{3})(?![A-Za-z0-9])/gi;
  const out: ParsedBriefingCode[] = [];
  const seen = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const token = match[1];
    if (!token) continue;
    const parsed = parseBriefingCode(token);
    if (!parsed) continue;
    if (prefix && parsed.prefix !== prefix) continue;
    if (!seen.has(parsed.code)) {
      seen.add(parsed.code);
      out.push(parsed);
    }
  }
  return out;
}
