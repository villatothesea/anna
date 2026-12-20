// ============================================================================
// ANNA Shared — Hierarchical Multi-Level Markdown Numbering & Indent Rules
// Single Source of Truth consumed by both Desktop (nsh TextView) and Mobile.
// ============================================================================

/** Horizontal gap (px) between a hierarchical list marker and the start of its body text. */
export const MARKDOWN_MARKER_GAP_PX = 6;

/** Default body font size (px) used when no runtime font size is supplied. */
export const MARKDOWN_DEFAULT_FONT_SIZE_PX = 14;

/** Bullet glyphs cycled by 0-based unordered nesting depth (`•` -> `◦` -> `▪`). */
export const MARKDOWN_UNORDERED_BULLETS = ["•", "◦", "▪"] as const;

/** Returns the unordered bullet glyph for a 0-based nesting depth. */
export function resolveUnorderedBulletForDepth(depth: number): string {
  const safe = Number.isFinite(depth) ? Math.max(0, Math.floor(depth)) : 0;
  return MARKDOWN_UNORDERED_BULLETS[safe % MARKDOWN_UNORDERED_BULLETS.length]!;
}

/**
 * Dynamically estimates the rendered width (px) of a monospace list marker or unordered bullet
 * (`1.`, `1.1.2`, `1.1.2.1`, `•`, `◦`) from its actual character content and font size.
 * Replaces the legacy fixed `22 / 30 / 42 / 54px` table so long/short markers indent accurately.
 */
export function estimateMarkdownMarkerWidthPx(
  marker: string,
  fontSizePx = MARKDOWN_DEFAULT_FONT_SIZE_PX,
): number {
  const size = Number.isFinite(fontSizePx) && fontSizePx > 0 ? fontSizePx : MARKDOWN_DEFAULT_FONT_SIZE_PX;
  const trimmed = marker.trim();
  if (!trimmed) return Math.ceil(size * 0.65);
  if (trimmed.length === 1 && /[•◦▪\-*+]/.test(trimmed)) {
    return Math.max(8, Math.ceil(size * 0.65));
  }
  return Math.max(Math.ceil(size * 0.65), Math.ceil(trimmed.length * size * 0.62));
}

/**
 * Infers virtual ancestor marker strings for a dotted numeric prefix when parent rows are not
 * directly rendered in the same list (e.g. `"1.1.2"` -> `["1.", "1.1"]`, `"2.1"` -> `["2."]`).
 */
export function inferHierarchicalAncestorMarkers(numericPrefix: string): string[] {
  const parts = numericPrefix
    .trim()
    .split(".")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length <= 1) return [];
  const ancestors: string[] = [];
  for (let i = 1; i < parts.length; i += 1) {
    ancestors.push(i === 1 ? `${parts[0]!}.` : parts.slice(0, i).join("."));
  }
  return ancestors;
}

/**
 * Computes dynamic cumulative left indent (px) as the sum of every ancestor marker column's
 * rendered width + gap: `indent(level_k) = sum_{i < k} (width(marker_i) + gap)`.
 */
export function resolveDynamicHierarchicalIndentPx(
  ancestorMarkers: readonly string[],
  fontSizePx = MARKDOWN_DEFAULT_FONT_SIZE_PX,
  gapPx = MARKDOWN_MARKER_GAP_PX,
): number {
  let indentPx = 0;
  for (const m of ancestorMarkers) {
    indentPx += estimateMarkdownMarkerWidthPx(m, fontSizePx) + gapPx;
  }
  return indentPx;
}

/**
 * Representative top-level step (`width("1.") + gap`) retained for backward compatibility.
 */
export const MARKDOWN_LIST_INDENT_STEP_PX =
  estimateMarkdownMarkerWidthPx("1.", MARKDOWN_DEFAULT_FONT_SIZE_PX) + MARKDOWN_MARKER_GAP_PX;

export interface HierarchicalMarkerLayout {
  /** 1-based hierarchy level (`1` = `1.`, `2` = `1.1`, `3` = `1.1.1`). */
  level: number;
  /** Left indent of this item's marker (px), aligning with parent body's first character. */
  indentPx: number;
  /** Dynamic marker column width (px) derived from the marker content & font size. */
  markerWidthPx: number;
  /** Horizontal gap between marker column and body text (px). */
  markerGapPx: number;
  /** Horizontal offset (px) where this item's body text first character starts. */
  bodyStartPx: number;
}

function representativeMarkerForLevel(level: number): string {
  const safe = Number.isFinite(level) ? Math.max(1, Math.floor(level)) : 1;
  if (safe === 1) return "1.";
  return Array.from({ length: safe }, () => "1").join(".");
}

/**
 * Computes dynamic column layout for a 1-based hierarchy level (or explicit marker + ancestors)
 * so every child marker's left edge aligns vertically with its parent item's first body character.
 */
export function resolveHierarchicalMarkerLayout(
  level: number,
  options?: {
    marker?: string;
    ancestorMarkers?: readonly string[];
    fontSizePx?: number;
  },
): HierarchicalMarkerLayout {
  const safeLevel = Number.isFinite(level) ? Math.max(1, Math.floor(level)) : 1;
  const fontSizePx = options?.fontSizePx ?? MARKDOWN_DEFAULT_FONT_SIZE_PX;
  const marker = options?.marker?.trim() || representativeMarkerForLevel(safeLevel);
  const ancestors =
    options?.ancestorMarkers ??
    Array.from({ length: safeLevel - 1 }, (_, i) => representativeMarkerForLevel(i + 1));
  const indentPx = resolveDynamicHierarchicalIndentPx(ancestors, fontSizePx, MARKDOWN_MARKER_GAP_PX);
  const markerWidthPx = estimateMarkdownMarkerWidthPx(marker, fontSizePx);
  return {
    level: safeLevel,
    indentPx,
    markerWidthPx,
    markerGapPx: MARKDOWN_MARKER_GAP_PX,
    bodyStartPx: indentPx + markerWidthPx + MARKDOWN_MARKER_GAP_PX,
  };
}

/**
 * Computes dynamic left indentation in pixels for a given 1-based hierarchy level or explicit ancestors.
 */
export function resolveHierarchicalIndentPx(
  level: number,
  ancestorMarkers?: readonly string[],
  fontSizePx?: number,
): number {
  return resolveHierarchicalMarkerLayout(level, { ancestorMarkers, fontSizePx }).indentPx;
}

/**
 * Strips leading inline Markdown emphasis markers (`**`, `__`, `*`, `_`) so heading/item
 * numbers written inside bold text (e.g. `**2. 架构设计**` or `**1.1 核心**`) are still detected.
 */
function stripLeadingEmphasis(raw: string): string {
  return raw.trimStart().replace(/^(?:\*\*|__|[*_])+/, "").trimStart();
}

/**
 * Extracts a leading hierarchical section number from a Markdown heading's text.
 * Examples:
 * - `"2. 架构设计"` -> `"2"`
 * - `"1、总体方案"` -> `"1"`
 * - `"3) 验收标准"` -> `"3"`
 * - `"2.1 子模块"` -> `"2.1"`
 * - `"普通标题"` -> `null`
 * - `"2026. 年度复盘"` -> `null` (guards against 4-digit years)
 */
export function extractHeadingNumberPrefix(rawHeadingText: string): string | null {
  const cleaned = stripLeadingEmphasis(rawHeadingText);
  if (!cleaned) return null;

  // Multi-level heading number first (e.g. `2.1 标题` or `2.1. 标题`)
  const multi = /^(\d{1,2}(?:\.\d{1,2}){1,3})\.?(?:\s+|$)/.exec(cleaned);
  if (multi) {
    return multi[1]!;
  }

  // Single-level heading number (e.g. `2. 标题`, `1、标题`, `3) 标题`)
  const single = /^(\d{1,2})(?:\.(?:\s+|$)|[、)）]\s*)/.exec(cleaned);
  if (single) {
    const num = Number.parseInt(single[1]!, 10);
    if (Number.isFinite(num) && num >= 1 && num <= 99) {
      return String(num);
    }
  }
  return null;
}

export interface ExplicitMultilevelMatch {
  /** Normalized dotted marker without trailing dot, e.g. `"1.1"` or `"2.1.3"`. */
  marker: string;
  /** Number of hierarchy segments (`"1.1"` -> 2, `"1.1.1"` -> 3). */
  level: number;
  /** Remaining text after stripping the leading multi-level marker + whitespace. */
  rest: string;
}

/**
 * Detects an explicit multi-level dotted number at the start of a list item or paragraph line.
 * Guards against decimals (`3.14ms`), semver (`v1.2.3`), and IP addresses (`127.0.0.1:8080`).
 */
export function extractExplicitMultilevelNumber(rawText: string): ExplicitMultilevelMatch | null {
  const trimmed = rawText.trimStart();
  if (!trimmed) return null;

  // Case 1: Plain text start: `1.1 xxx` or `2.1.3. xxx`
  const plain = /^(\d{1,2}(?:\.\d{1,2}){1,3})\.?(?:\s+)([\s\S]*)$/.exec(trimmed);
  if (plain) {
    const marker = plain[1]!;
    return {
      marker,
      level: marker.split(".").length,
      rest: plain[2]!,
    };
  }

  // Case 2: Bold-wrapped multi-level prefix in raw Markdown: `**2.1 标题**正文` or `**2.1** 正文`
  const boldWrapped = /^(\*\*|__)(\d{1,2}(?:\.\d{1,2}){1,3})\.?(\s*)([\s\S]*)$/.exec(trimmed);
  if (boldWrapped) {
    const delim = boldWrapped[1]!;
    const marker = boldWrapped[2]!;
    const space = boldWrapped[3]!;
    const after = boldWrapped[4]!;
    if (after.startsWith(delim)) {
      // `**2.1** 正文` -> strip entire `**2.1** `
      const tail = after.slice(delim.length).replace(/^\s+/, "");
      return { marker, level: marker.split(".").length, rest: tail };
    }
    if (space.length > 0) {
      // `**2.1 标题**正文` -> preserve bold on `**标题**正文`
      return { marker, level: marker.split(".").length, rest: `${delim}${after}` };
    }
  }

  return null;
}

export interface ComposedNumberedMarker {
  /** Rendered marker label (`"1."` for level 1, `"2.1"` / `"1.1.1"` for level >= 2). */
  marker: string;
  /** Pure dotted numeric prefix used as parent for nested children (`"1"`, `"2.1"`, `"1.1.1"`). */
  numericPrefix: string;
  /** 1-based hierarchy level (`1` = top, `2` = 1.1/2.1, `3` = 1.1.1). */
  level: number;
  /** Stepped left indent in px (`0`, `28`, `64`, ...), aligned to parent body's first character. */
  indentPx: number;
  /** Deterministic marker column width in px (`22`, `30`, `42`, ...). */
  markerWidthPx: number;
  /** Horizontal gap between marker column and body text (`6px`). */
  markerGapPx: number;
  /** True when an explicit multi-level prefix from the source was preserved instead of double-prefixed. */
  preservedExplicit: boolean;
}

/**
 * Computes the normalized multi-level marker, child prefix, hierarchy level, and stepped indent
 * for an ordered list item:
 * - If the item already starts with an explicit multi-level prefix (`1.1`, `2.1`, `1.1.2`),
 *   preserves it verbatim without prepending `parentPrefix` (prevents `2.2.1` duplication).
 * - Otherwise, joins `parentPrefix + "." + itemIndex` when inside a numbered heading or parent list,
 *   or renders `${itemIndex}.` at top level.
 */
export function composeHierarchicalListMarker(opts: {
  parentPrefix: string | null;
  itemIndex: number;
  explicitMultilevel?: string | null;
  ancestorMarkers?: readonly string[];
  fontSizePx?: number;
}): ComposedNumberedMarker {
  const explicit = opts.explicitMultilevel?.trim();
  if (explicit && /^\d{1,2}(?:\.\d{1,2}){1,3}$/.test(explicit)) {
    const level = explicit.split(".").length;
    const ancestors = opts.ancestorMarkers ?? inferHierarchicalAncestorMarkers(explicit);
    const layout = resolveHierarchicalMarkerLayout(level, {
      marker: explicit,
      ancestorMarkers: ancestors,
      fontSizePx: opts.fontSizePx,
    });
    return {
      marker: explicit,
      numericPrefix: explicit,
      level,
      indentPx: layout.indentPx,
      markerWidthPx: layout.markerWidthPx,
      markerGapPx: layout.markerGapPx,
      preservedExplicit: true,
    };
  }

  const idx = Math.max(1, Math.floor(opts.itemIndex));
  if (opts.parentPrefix && opts.parentPrefix.trim().length > 0) {
    const numericPrefix = `${opts.parentPrefix.trim()}.${idx}`;
    const level = numericPrefix.split(".").length;
    const ancestors = opts.ancestorMarkers ?? inferHierarchicalAncestorMarkers(numericPrefix);
    const layout = resolveHierarchicalMarkerLayout(level, {
      marker: numericPrefix,
      ancestorMarkers: ancestors,
      fontSizePx: opts.fontSizePx,
    });
    return {
      marker: numericPrefix,
      numericPrefix,
      level,
      indentPx: layout.indentPx,
      markerWidthPx: layout.markerWidthPx,
      markerGapPx: layout.markerGapPx,
      preservedExplicit: false,
    };
  }

  const marker = `${idx}.`;
  const layout = resolveHierarchicalMarkerLayout(1, {
    marker,
    ancestorMarkers: opts.ancestorMarkers ?? [],
    fontSizePx: opts.fontSizePx,
  });
  return {
    marker,
    numericPrefix: String(idx),
    level: 1,
    indentPx: layout.indentPx,
    markerWidthPx: layout.markerWidthPx,
    markerGapPx: layout.markerGapPx,
    preservedExplicit: false,
  };
}

/**
 * Determines whether a raw Markdown item text begins with a bold lead-in phrase (e.g. `**核心目标**：...`).
 */
export function rawMarkdownStartsWithBold(rawText: string): boolean {
  const trimmed = rawText.trimStart();
  return /^(?:\*\*|__)[^\s*_]/.test(trimmed);
}

/**
 * Unified marker visual emphasis token shared across Desktop and Mobile:
 * avoids thin faint-gray numbers clashing against bold section lead-ins.
 */
export function resolveNumberedMarkerEmphasis(startsWithBold: boolean): {
  fontWeight: "600" | "700";
  tone: "primary" | "secondary";
} {
  return startsWithBold
    ? { fontWeight: "700", tone: "primary" }
    : { fontWeight: "600", tone: "secondary" };
}

const FENCE_LINE_RE = /^\s*(`{3,}|~{3,})/;
const STD_OL_LINE_RE = /^(\s*)(\d{1,2})\.\s+/;
const HEADING_LINE_RE = /^\s*#{1,6}\s+/;
const HR_LINE_RE = /^\s*(?:[-*_]\s*){3,}$/;

/**
 * Pre-processes Markdown lines outside fenced code blocks so indented or top-level explicit
 * multi-level numbered items (`   1.1 **Title**：...`, `   1.2 ...`, `     1.2.1 ...`) are
 * recognized by standard CommonMark & mobile parsers as distinct hierarchical list items
 * rather than soft-break continuations glued onto the previous list item.
 */
export function preprocessExplicitMultilevelListMarkdown(markdown: string): string {
  if (!markdown || !/\d\.\d/.test(markdown)) return markdown;

  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];

  let inFenceChar: string | null = null;
  let inFenceLen = 0;
  let activeListRootLevel: number | null = null;
  let rootMarkerIndentWidth = 3;
  let prevRelDepth = 0;
  const siblingCountByDepth = new Map<number, number>();

  const resetListState = () => {
    activeListRootLevel = null;
    rootMarkerIndentWidth = 3;
    prevRelDepth = 0;
    siblingCountByDepth.clear();
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;

    // 1. Respect fenced code blocks verbatim
    const fenceM = FENCE_LINE_RE.exec(line);
    if (fenceM) {
      const ch = fenceM[1]![0]!;
      const len = fenceM[1]!.length;
      if (inFenceChar === null) {
        inFenceChar = ch;
        inFenceLen = len;
        resetListState();
      } else if (ch === inFenceChar && len >= inFenceLen && /^\s*[`~]+\s*$/.test(line)) {
        inFenceChar = null;
        inFenceLen = 0;
      }
      out.push(line);
      continue;
    }
    if (inFenceChar !== null) {
      out.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      out.push(line);
      continue;
    }

    if (
      HEADING_LINE_RE.test(line) ||
      HR_LINE_RE.test(line) ||
      trimmed.startsWith("|") ||
      trimmed.startsWith(">")
    ) {
      resetListState();
      out.push(line);
      continue;
    }

    // Standard CommonMark ordered list item (`1. xxx`, `   1. xxx`)
    const stdOl = STD_OL_LINE_RE.exec(line);
    if (stdOl) {
      const indentSpaces = stdOl[1]!.replace(/\t/g, "  ").length;
      const estDepth = Math.floor(indentSpaces / 2);
      if (activeListRootLevel === null) {
        activeListRootLevel = 1;
      }
      if (estDepth === 0) {
        rootMarkerIndentWidth = stdOl[2]!.length + 2; // e.g. `1. ` -> 3, `10. ` -> 4
      }
      prevRelDepth = estDepth;
      siblingCountByDepth.delete(estDepth + 1);
      out.push(line);
      continue;
    }

    // Check explicit multi-level numbered item (allowing leading indentation & optional bold wrap)
    const explicit = extractExplicitMultilevelNumber(line);
    if (explicit) {
      const rawIndent = (/^(\s*)/.exec(line)?.[1] ?? "").replace(/\t/g, "  ").length;
      if (activeListRootLevel === null) {
        activeListRootLevel = explicit.level;
        rootMarkerIndentWidth = 3;
        prevRelDepth = 0;
        siblingCountByDepth.clear();
      }
      // Keep unindented top-level explicit sequences (`2.1` followed by `2.1.1` at col 0) as flat
      // list siblings while still computing stepped indentPx from marker depth; nest whenever the
      // line is indented or sits underneath an active standard `1.` list.
      const shouldNest = activeListRootLevel === 1 || rawIndent > 0;
      const rawRelDepth = shouldNest ? Math.max(0, explicit.level - activeListRootLevel) : 0;
      const relDepth = Math.min(rawRelDepth, prevRelDepth + 1);
      // Clear deeper sibling counters when stepping back out
      for (const k of Array.from(siblingCountByDepth.keys())) {
        if (k > relDepth) siblingCountByDepth.delete(k);
      }
      const seq = (siblingCountByDepth.get(relDepth) ?? 0) + 1;
      siblingCountByDepth.set(relDepth, seq);
      prevRelDepth = relDepth;

      const indent =
        relDepth === 0
          ? ""
          : " ".repeat(rootMarkerIndentWidth + (relDepth - 1) * 3);
      out.push(`${indent}${seq}. ${explicit.marker} ${explicit.rest}`);
      continue;
    }

    // Plain unindented non-list line ends any active list context
    if (!/^\s+/.test(line)) {
      resetListState();
    }
    out.push(line);
  }

  return out.join("\n");
}
