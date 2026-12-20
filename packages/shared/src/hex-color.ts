// ============================================================================
// Single Source of Truth: Inline #RRGGBB Hex Color Detection & WCAG Styling
// Shared across Desktop (MarkdownMessage.tsx) and Mobile (markdownParser.ts).
// ============================================================================

export interface HexColorSpan {
  start: number;
  end: number;
  /** Original matched substring, e.g. `#F2EFE1` or `#677f70`. */
  raw: string;
  /** Normalized uppercase `#RRGGBB` string, e.g. `#F2EFE1`. */
  hex: string;
}

export interface HexColorChipStyle {
  backgroundColor: string;
  textColor: string;
  borderColor: string;
  isLight: boolean;
}

const STANDALONE_HEX6_RE = /^#([0-9A-Fa-f]{6})$/;
const PROSE_HEX6_RE = /#([0-9A-Fa-f]{6})/g;
const RAW_URL_RE = /(?:https?:\/\/|file:\/\/\/|mailto:)[^\s<>()"'`[\]，。；：！？、（）【】《》]+/gi;

/** Characters that indicate `#...` is part of an identifier, URL path/anchor, or compound token. */
const INVALID_PRECEDING_RE = /[A-Za-z0-9_./?#&%=+\\-]/;
const INVALID_FOLLOWING_RE = /[A-Za-z0-9_-]/;

/**
 * Returns true when a 6-character hex body (`RRGGBB`, without `#`) should be treated as a real color:
 * - Always accepts strings containing at least one hex letter `A-F`/`a-f` (e.g. `F2EFE1`, `677F70`).
 * - For all-digit 6-character strings (e.g. `123456` vs `000000` / `333333` / `181818`),
 *   accepts ONLY canonical monochrome grayscales where `RR === GG && GG === BB` to avoid
 *   false positives on numeric issue/order/ticket IDs like `#123456` or `#202612`.
 */
export function isLikelyHexColorBody(body: string): boolean {
  if (body.length !== 6) return false;
  if (/[A-Fa-f]/.test(body)) return true;
  if (!/^\d{6}$/.test(body)) return false;
  return body.slice(0, 2) === body.slice(2, 4) && body.slice(2, 4) === body.slice(4, 6);
}

/**
 * Matches a standalone inline-code value (after trimming) as a 6-digit `#RRGGBB` color.
 * Returns normalized `{ raw, hex }` or `null` if not a valid standalone hex color.
 */
export function matchExactHexColor(input: string): { raw: string; hex: string } | null {
  const trimmed = input.trim();
  const m = STANDALONE_HEX6_RE.exec(trimmed);
  if (!m) return null;
  const body = m[1]!;
  if (!isLikelyHexColorBody(body)) return null;
  return { raw: trimmed, hex: `#${body.toUpperCase()}` };
}

/**
 * Scans plain Markdown prose text for standard 6-digit `#RRGGBB` color tokens while safely excluding:
 * - URL fragments/anchors (`https://example.com/a#abcdef`, `file:///path/doc.md#abcdef`)
 * - File/path anchors (`README.md#deadbe`, `foo/bar#abcdef`)
 * - Longer hex hashes/identifiers (`#deadbeef`, `#abcdef00`, `#abcdef_1`, `#abcdef-foo`)
 * - Non-grayscale pure-digit IDs (`#123456`, `#202612`)
 */
export function findHexColorSpans(text: string): HexColorSpan[] {
  if (!text || !text.includes("#")) return [];

  // Collect URL ranges first so `#abcdef` anchors inside bare URLs are never misclassified.
  const urlRanges: Array<{ start: number; end: number }> = [];
  if (text.includes("://") || text.includes("mailto:")) {
    RAW_URL_RE.lastIndex = 0;
    let urlMatch: RegExpExecArray | null;
    while ((urlMatch = RAW_URL_RE.exec(text)) !== null) {
      urlRanges.push({ start: urlMatch.index, end: urlMatch.index + urlMatch[0].length });
    }
  }

  const spans: HexColorSpan[] = [];
  PROSE_HEX6_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PROSE_HEX6_RE.exec(text)) !== null) {
    const start = m.index;
    const raw = m[0];
    const body = m[1]!;
    const end = start + raw.length;

    if (!isLikelyHexColorBody(body)) continue;

    // Exclude tokens inside bare URLs (`https://...#abcdef`, `file:///...#abcdef`)
    if (urlRanges.some((r) => start >= r.start && end <= r.end)) continue;

    // Check left boundary: exclude URL/path/identifier anchors (e.g. `page.html#abcdef`, `foo#abcdef`)
    if (start > 0 && INVALID_PRECEDING_RE.test(text[start - 1]!)) continue;

    // Check right boundary: exclude >6-char hashes or compound identifiers (`#abcdef00`, `#abcdef-1`)
    if (end < text.length && INVALID_FOLLOWING_RE.test(text[end]!)) continue;

    spans.push({
      start,
      end,
      raw,
      hex: `#${body.toUpperCase()}`,
    });
  }

  return spans;
}

function srgbChannelToLinear(c8: number): number {
  const s = c8 / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** Computes WCAG 2.1 relative luminance in `[0, 1]` for a `#RRGGBB` color. */
export function hexRelativeLuminance(hex: string): number {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  if (!/^[0-9A-Fa-f]{6}$/.test(clean)) return 0.5;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return (
    0.2126 * srgbChannelToLinear(r) +
    0.7152 * srgbChannelToLinear(g) +
    0.0722 * srgbChannelToLinear(b)
  );
}

/**
 * Picks mathematically maximal WCAG contrast text & hairline border colors for a painted
 * `#RRGGBB` capsule so every color from `#000000` to `#FFFFFF` stays crisp on both
 * dark and light themes.
 */
export function resolveHexColorChipStyle(hex: string): HexColorChipStyle {
  const normalized = hex.startsWith("#") ? `#${hex.slice(1).toUpperCase()}` : `#${hex.toUpperCase()}`;
  const lum = hexRelativeLuminance(normalized);
  // Compare exact WCAG contrast ratio against dark ink (#111418, L≈0.0063) vs pure white (#FFFFFF, L=1.0)
  const darkInkLum = 0.0063;
  const contrastDark = (lum + 0.05) / (darkInkLum + 0.05);
  const contrastWhite = 1.05 / (lum + 0.05);
  const isLight = contrastDark >= contrastWhite;
  return {
    backgroundColor: normalized,
    textColor: isLight ? "#111418" : "#FFFFFF",
    borderColor: isLight ? "rgba(17, 20, 24, 0.22)" : "rgba(255, 255, 255, 0.24)",
    isLight,
  };
}
