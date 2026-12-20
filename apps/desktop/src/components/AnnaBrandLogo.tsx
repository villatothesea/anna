import { cleanup, computed, createMotion, effect, Image, View } from "nsh";
import { isDesktopWindowVisible } from "../client/windowVisibility";
import { isAppMotionReduced } from "../theme/motion";
import type { ThemeMode } from "../theme/nord";
import { resolveAnnaBrandInk } from "./AnnaSpinner";
import {
  BOOT_GLYPH_SPIN_MS,
  BOOT_GLYPH_STAGGER_MS,
  BOOT_LOGO_GLYPHS,
  BOOT_LOOP_CYCLE_MS,
  BOOT_LOOP_PAUSE_MS,
  buildBootLogoGlyphSpecs,
  type BootLogoGlyphSpec,
} from "./BootSplash";

export {
  BOOT_GLYPH_SPIN_MS,
  BOOT_GLYPH_STAGGER_MS,
  BOOT_LOGO_GLYPHS,
  BOOT_LOOP_CYCLE_MS,
  BOOT_LOOP_PAUSE_MS,
};

/** Exact geometry from `anna-wordmark-*.svg` (viewBox 274×48) & `anna-*-spinner.svg` (72×72, ink height 48). */
export const ANNA_WORDMARK_VIEWBOX_W = 274;
export const ANNA_WORDMARK_VIEWBOX_H = 48;
export const ANNA_WORDMARK_GLYPH_CENTERS_X = [28, 99, 175, 246] as const;
export const ANNA_GLYPH_SVG_BOX = 72;

/** Official ANNA 4-stroke vector paths (`viewBox 274×48`). */
export const ANNA_WORDMARK_PATHS = [
  "M 0 48 L 21.4 0 H 34.6 L 56 48 H 42 L 28 16.6 L 14 48 Z",
  "M 72 0 H 85.6 L 113.2 32.8 V 0 H 126 V 48 H 112.4 L 84.8 15.2 V 48 H 72 Z",
  "M 202 0 H 188.4 L 160.8 32.8 V 0 H 148 V 48 H 161.6 L 189.2 15.2 V 48 H 202 Z",
  "M 218 48 L 239.4 0 H 252.6 L 274 48 H 260 L 246 16.6 L 232 48 Z",
] as const;

/** Exact per-glyph vector paths centered in `72×72` (ink height `48`), matching `anna-*-spinner.svg`. */
export const ANNA_GLYPH_SVG_PATHS: Record<"Λ" | "N" | "И", string> = {
  "Λ": "M 8 60 L 29.4 12 H 42.6 L 64 60 H 50 L 36 28.6 L 22 60 Z",
  N: "M 9 12 H 22.6 L 50.2 44.8 V 12 H 63 V 60 H 49.4 L 21.8 27.2 V 60 H 9 Z",
  "И": "M 63 12 H 49.4 L 21.8 44.8 V 12 H 9 V 60 H 22.6 L 50.2 27.2 V 60 H 63 Z",
};

/**
 * Inked Blind Deboss (Letterpress) edge parameters:
 * Preserves the exact original ANNA brand ink (`#2E3440` light / `#ECEFF4` dark) as the core fill
 * and layers subtle 1px top-left inner shadow + bottom-right micro-highlight rims for tactile depth.
 */
export const ANNA_DEBOSS_DEFAULTS = {
  /** Vertical emboss offset in screen CSS pixels (`dy = 1.0px`). */
  offsetPx: 1.0,
  /** Horizontal-to-vertical offset ratio (`dx = 0.45px` at `offsetPx = 1.0`). */
  dxRatio: 0.45,
  /** Top-left inner shadow alpha on dark card surfaces (`rgba(0, 0, 0, 0.50)`). */
  darkShadowAlpha: 0.50,
  /** Top-left inner shadow alpha on light card surfaces (`rgba(0, 0, 0, 0.18)`). */
  lightShadowAlpha: 0.18,
  /** Bottom-right rim highlight alpha on dark card surfaces (`rgba(255, 255, 255, 0.14)`). */
  darkHighlightAlpha: 0.14,
  /** Bottom-right rim highlight alpha on light card surfaces (`rgba(255, 255, 255, 0.72)`). */
  lightHighlightAlpha: 0.72,
} as const;

export interface ParsedRgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function clampByte(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(255, Math.round(n)));
}

function clampUnit(n: number): number {
  if (!Number.isFinite(n)) return 1;
  return Math.max(0, Math.min(1, n));
}

function parseRgbChannel(token: string): number | null {
  const t = token.trim();
  if (!t) return null;
  if (t.endsWith("%")) {
    const pct = Number(t.slice(0, -1));
    return Number.isFinite(pct) ? clampByte((pct / 100) * 255) : null;
  }
  const num = Number(t);
  return Number.isFinite(num) ? clampByte(num) : null;
}

function parseAlphaToken(token: string): number | null {
  const t = token.trim();
  if (!t) return null;
  if (t.endsWith("%")) {
    const pct = Number(t.slice(0, -1));
    return Number.isFinite(pct) ? clampUnit(pct / 100) : null;
  }
  const num = Number(t);
  return Number.isFinite(num) ? clampUnit(num) : null;
}

function hslToRgb(hDeg: number, s: number, l: number): { r: number; g: number; b: number } {
  const h = ((hDeg % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (h < 60) {
    r1 = c;
    g1 = x;
  } else if (h < 120) {
    r1 = x;
    g1 = c;
  } else if (h < 180) {
    g1 = c;
    b1 = x;
  } else if (h < 240) {
    g1 = x;
    b1 = c;
  } else if (h < 300) {
    r1 = x;
    b1 = c;
  } else {
    r1 = c;
    b1 = x;
  }
  return {
    r: clampByte((r1 + m) * 255),
    g: clampByte((g1 + m) * 255),
    b: clampByte((b1 + m) * 255),
  };
}

/**
 * Parses any CSS color valid in built-in or external `~/.anna/themes/*.json` themes
 * (`#RGB`, `#RGBA`, `#RRGGBB`, `#RRGGBBAA`, `rgb()`, `rgba()`, `hsl()`, `hsla()`, `transparent`).
 */
export function parseCssColorToRgba(raw: string): ParsedRgba | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === "transparent") return { r: 0, g: 0, b: 0, a: 0 };

  if (lower.startsWith("#")) {
    const hex = lower.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0]! + hex[0]!, 16);
      const g = parseInt(hex[1]! + hex[1]!, 16);
      const b = parseInt(hex[2]! + hex[2]!, 16);
      const a = hex.length === 4 ? parseInt(hex[3]! + hex[3]!, 16) / 255 : 1;
      if ([r, g, b, a].some((v) => Number.isNaN(v))) return null;
      return { r, g, b, a };
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if ([r, g, b, a].some((v) => Number.isNaN(v))) return null;
      return { r, g, b, a };
    }
    return null;
  }

  const funcMatch = /^(rgba?|hsla?)\(\s*([^)]+)\s*\)$/i.exec(trimmed);
  if (!funcMatch) return null;
  const fn = funcMatch[1]!.toLowerCase();
  const body = funcMatch[2]!.trim();
  const slashParts = body.split("/");
  const mainPart = slashParts[0]!.trim();
  const alphaFromSlash = slashParts.length > 1 ? slashParts[1]!.trim() : undefined;
  const tokens = mainPart.includes(",")
    ? mainPart.split(",").map((s) => s.trim()).filter(Boolean)
    : mainPart.split(/\s+/).filter(Boolean);

  if (tokens.length < 3) return null;
  const alphaRaw = alphaFromSlash ?? (tokens.length >= 4 ? tokens[3] : undefined);
  const a = alphaRaw !== undefined ? parseAlphaToken(alphaRaw) : 1;
  if (a === null) return null;

  if (fn === "rgb" || fn === "rgba") {
    const r = parseRgbChannel(tokens[0]!);
    const g = parseRgbChannel(tokens[1]!);
    const b = parseRgbChannel(tokens[2]!);
    if (r === null || g === null || b === null) return null;
    return { r, g, b, a };
  }

  // hsl / hsla
  let hueStr = tokens[0]!.toLowerCase();
  let hueScale = 1;
  if (hueStr.endsWith("deg")) {
    hueStr = hueStr.slice(0, -3);
  } else if (hueStr.endsWith("turn")) {
    hueStr = hueStr.slice(0, -4);
    hueScale = 360;
  } else if (hueStr.endsWith("rad")) {
    hueStr = hueStr.slice(0, -3);
    hueScale = 180 / Math.PI;
  } else if (hueStr.endsWith("grad")) {
    hueStr = hueStr.slice(0, -4);
    hueScale = 0.9;
  }
  const hRaw = Number(hueStr);
  const sStr = tokens[1]!;
  const lStr = tokens[2]!;
  if (!Number.isFinite(hRaw) || !sStr.endsWith("%") || !lStr.endsWith("%")) return null;
  const sPct = Number(sStr.slice(0, -1));
  const lPct = Number(lStr.slice(0, -1));
  if (!Number.isFinite(sPct) || !Number.isFinite(lPct)) return null;
  const rgb = hslToRgb(hRaw * hueScale, clampUnit(sPct / 100), clampUnit(lPct / 100));
  return { ...rgb, a };
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (v: number) => clampByte(v).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export interface ResolveAnnaDebossInput {
  /** Visible background color of the ANNA master card (e.g. `palette.bgActive` / `bgElevated`). */
  surfaceColor: string;
  /** Optional opaque backdrop color (e.g. `palette.bgBase`) used to composite translucent card fills. */
  fallbackColor?: string;
  /** Active theme mode fallback when `surfaceColor` cannot be parsed. */
  themeMode: ThemeMode;
  /** Rendered logo height in CSS pixels (used to convert screen offsets to SVG viewBox units). */
  height: number;
  /** Optional explicit brand ink override; defaults to `#ECEFF4` (dark surface) / `#2E3440` (light surface). */
  color?: string;
  /** Optional override for vertical offset in screen px (defaults to `1.0`). */
  offsetPx?: number;
}

export interface AnnaDebossSpec {
  /** Whether the resolved card surface is perceptually dark (`luma < 0.55`). */
  isDarkSurface: boolean;
  /** Resolved opaque card surface color as `#rrggbb`. */
  surfaceHex: string;
  /** Core glyph fill — strictly preserves the original ANNA brand ink (`#ECEFF4` dark / `#2E3440` light or explicit `color`). */
  coreColor: string;
  /** Top-left inner shadow fill (`rgba(0, 0, 0, 0.5)` dark / `rgba(0, 0, 0, 0.18)` light). */
  topShadowColor: string;
  /** Top-left inner shadow opacity (`0.50` dark / `0.18` light). */
  topShadowAlpha: number;
  /** Bottom-right micro-highlight fill (`rgba(255, 255, 255, 0.14)` dark / `rgba(255, 255, 255, 0.72)` light). */
  botHighlightColor: string;
  /** Bottom-right micro-highlight opacity (`0.14` dark / `0.72` light). */
  botHighlightAlpha: number;
  /** Horizontal offset in SVG viewBox units (`dx = offsetPx * 0.45 * (48 / height)`). */
  dxViewBox: number;
  /** Vertical offset in SVG viewBox units (`dy = offsetPx * (48 / height)`). */
  dyViewBox: number;
}

/**
 * Resolves 3-layer Inked Deboss geometry & edge bevel colors while keeping the original ANNA brand
 * ink color completely unchanged (`#2E3440` on light surfaces, `#ECEFF4` on dark surfaces, or explicit `color`).
 * Works seamlessly across all built-in themes and external `~/.anna/themes/*.json` themes.
 */
export function resolveAnnaDebossSpec(input: ResolveAnnaDebossInput): AnnaDebossSpec {
  const modeDefault: ParsedRgba =
    input.themeMode === "light"
      ? { r: 236, g: 239, b: 244, a: 1 }
      : { r: 46, g: 52, b: 64, a: 1 };
  const parsedFallback = input.fallbackColor ? parseCssColorToRgba(input.fallbackColor) : null;
  const backdrop =
    parsedFallback && parsedFallback.a > 0 ? parsedFallback : modeDefault;
  const parsedSurface = parseCssColorToRgba(input.surfaceColor);

  let r = backdrop.r;
  let g = backdrop.g;
  let b = backdrop.b;
  if (parsedSurface) {
    if (parsedSurface.a >= 0.999) {
      r = parsedSurface.r;
      g = parsedSurface.g;
      b = parsedSurface.b;
    } else if (parsedSurface.a > 0) {
      const a = parsedSurface.a;
      r = clampByte(parsedSurface.r * a + backdrop.r * (1 - a));
      g = clampByte(parsedSurface.g * a + backdrop.g * (1 - a));
      b = clampByte(parsedSurface.b * a + backdrop.b * (1 - a));
    }
  }

  const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  const isDarkSurface = luma < 0.55;

  const explicitColor = typeof input.color === "string" ? input.color.trim() : "";
  const coreColor = explicitColor || resolveAnnaBrandInk(isDarkSurface ? "dark" : "light");

  const topShadowAlpha = isDarkSurface
    ? ANNA_DEBOSS_DEFAULTS.darkShadowAlpha
    : ANNA_DEBOSS_DEFAULTS.lightShadowAlpha;
  const botHighlightAlpha = isDarkSurface
    ? ANNA_DEBOSS_DEFAULTS.darkHighlightAlpha
    : ANNA_DEBOSS_DEFAULTS.lightHighlightAlpha;

  const safeHeight = Math.max(8, Number.isFinite(input.height) ? input.height : 16);
  const offsetPx =
    typeof input.offsetPx === "number" && Number.isFinite(input.offsetPx) && input.offsetPx >= 0
      ? input.offsetPx
      : ANNA_DEBOSS_DEFAULTS.offsetPx;
  const scale = ANNA_WORDMARK_VIEWBOX_H / safeHeight;
  const dxViewBox = Number((offsetPx * ANNA_DEBOSS_DEFAULTS.dxRatio * scale).toFixed(2));
  const dyViewBox = Number((offsetPx * scale).toFixed(2));

  return {
    isDarkSurface,
    surfaceHex: rgbToHex(r, g, b),
    coreColor,
    topShadowColor: `rgba(0, 0, 0, ${topShadowAlpha})`,
    topShadowAlpha,
    botHighlightColor: `rgba(255, 255, 255, ${botHighlightAlpha})`,
    botHighlightAlpha,
    dxViewBox,
    dyViewBox,
  };
}

/**
 * Builds a pure 3-layer SVG 1.1 Blind Deboss glyph (`72×72` viewBox, `48` ink height):
 * 1. Bottom-right micro-highlight (`+dx, +dy`)
 * 2. Top-left inner shadow (`-dx, -dy`)
 * 3. Recessed core groove fill (`0, 0`)
 * Zero SVG filters — crisp 1:1 HiDPI vector rasterization with negligible cost.
 */
export function buildAnnaDebossGlyphSvg(
  glyph: "Λ" | "N" | "И",
  spec: AnnaDebossSpec,
): string {
  const pathD = ANNA_GLYPH_SVG_PATHS[glyph];
  const dx = spec.dxViewBox.toFixed(2);
  const dy = spec.dyViewBox.toFixed(2);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${ANNA_GLYPH_SVG_BOX}" height="${ANNA_GLYPH_SVG_BOX}" viewBox="0 0 ${ANNA_GLYPH_SVG_BOX} ${ANNA_GLYPH_SVG_BOX}" fill="none">`,
    `<g transform="translate(${dx}, ${dy})" fill="#FFFFFF" fill-opacity="${spec.botHighlightAlpha}"><path d="${pathD}"/></g>`,
    `<g transform="translate(-${dx}, -${dy})" fill="#000000" fill-opacity="${spec.topShadowAlpha}"><path d="${pathD}"/></g>`,
    `<g fill="${spec.coreColor}"><path d="${pathD}"/></g>`,
    `</svg>`,
  ].join("");
}

/**
 * Builds the full 4-stroke `274×48` 3-layer Blind Deboss wordmark SVG (padded viewBox `-4 -4 282 56`
 * so the shifted highlight and shadow lips never clip at the outer stroke edges).
 */
export function buildAnnaDebossWordmarkSvg(
  spec: AnnaDebossSpec,
  width = 91,
  height = 16,
): string {
  const paths = ANNA_WORDMARK_PATHS.map((d) => `<path d="${d}"/>`).join("");
  const dx = spec.dxViewBox.toFixed(2);
  const dy = spec.dyViewBox.toFixed(2);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="-4 -4 282 56" fill="none">`,
    `<g transform="translate(${dx}, ${dy})" fill="#FFFFFF" fill-opacity="${spec.botHighlightAlpha}">${paths}</g>`,
    `<g transform="translate(-${dx}, -${dy})" fill="#000000" fill-opacity="${spec.topShadowAlpha}">${paths}</g>`,
    `<g fill="${spec.coreColor}">${paths}</g>`,
    `</svg>`,
  ].join("");
}

function encodeAsciiSvgBase64(svg: string): string {
  if (typeof btoa === "function") {
    return btoa(svg);
  }
  const bytes = new TextEncoder().encode(svg);
  return Buffer.from(bytes).toString("base64");
}

const DEBOSS_GLYPH_CACHE_MAX = 96;
const debossGlyphDataUrlCache = new Map<string, string>();

/** Returns a bounded-cache `data:image/svg+xml;base64,...` URI for one 3-layer Blind Deboss glyph. */
export function getAnnaDebossGlyphDataUrl(
  glyph: "Λ" | "N" | "И",
  spec: AnnaDebossSpec,
): string {
  const key = `${glyph}|${spec.coreColor}|${spec.topShadowAlpha}|${spec.botHighlightAlpha}|${spec.dxViewBox.toFixed(2)}|${spec.dyViewBox.toFixed(2)}`;
  const cached = debossGlyphDataUrlCache.get(key);
  if (cached) return cached;
  if (debossGlyphDataUrlCache.size >= DEBOSS_GLYPH_CACHE_MAX) {
    const oldest = debossGlyphDataUrlCache.keys().next().value;
    if (oldest !== undefined) debossGlyphDataUrlCache.delete(oldest);
  }
  const url = `data:image/svg+xml;base64,${encodeAsciiSvgBase64(buildAnnaDebossGlyphSvg(glyph, spec))}`;
  debossGlyphDataUrlCache.set(key, url);
  return url;
}

export interface AnnaWordmarkGlyphPlacement {
  index: number;
  glyph: "Λ" | "N" | "И";
  left: number;
  top: number;
  boxSize: number;
}

/**
 * Computes exact per-glyph box placement so the 4 vector spinner glyphs (`72×72` with `48px` ink height)
 * align pixel-for-pixel with the static `274×48` `Λ N И Λ` wordmark while rotating cleanly around each
 * glyph's own geometric center.
 */
export function buildAnnaWordmarkGlyphLayout(
  width: number,
  height: number,
): AnnaWordmarkGlyphPlacement[] {
  const boxSize = (height * ANNA_GLYPH_SVG_BOX) / ANNA_WORDMARK_VIEWBOX_H;
  const top = -(boxSize - height) / 2;
  return BOOT_LOGO_GLYPHS.map((entry, idx) => {
    const rawCx = ANNA_WORDMARK_GLYPH_CENTERS_X[idx]!;
    const cx = (rawCx / ANNA_WORDMARK_VIEWBOX_W) * width;
    return {
      index: idx,
      glyph: entry.glyph,
      left: cx - boxSize / 2,
      top,
      boxSize,
    };
  });
}

/** Reuses BootSplash's exact 4-letter staggered clockwise whip-spin + 1s pause specs. */
export function buildAnnaWordmarkSpinSpecs(): BootLogoGlyphSpec[] {
  return buildBootLogoGlyphSpecs();
}

function isMotionReduced(): boolean {
  return isAppMotionReduced();
}

export interface AnnaBrandLogoProps {
  /** When true (ANNA itself is running/thinking/streaming), plays the 4-letter 1s wave spin. */
  active: () => boolean;
  /** Theme mode used to tint the 4 vector glyphs (`#ECEFF4` dark / `#2E3440` light). */
  themeMode: () => ThemeMode;
  /** Wordmark bounding box width (px); defaults to 79. */
  width?: number;
  /** Wordmark bounding box height (px); defaults to 14. */
  height?: number;
  /** Optional explicit brand ink color override (defaults to `#ECEFF4` dark / `#2E3440` light). */
  color?: () => string;
  /**
   * Visual treatment:
   * - `"flat"` (default): solid brand ink, used by inline chat spinners and trace lines.
   * - `"deboss"`: keeps the exact brand ink fill and adds 1px top-left shadow + bottom-right highlight
   *   deboss edges calibrated to `debossSurfaceColor`, used on the top-left ANNA master card.
   */
  variant?: "flat" | "deboss";
  /** Visible background color of the host card for `"deboss"` light/dark rim calibration. */
  debossSurfaceColor?: () => string;
  /** Optional opaque backdrop color (e.g. `palette.bgBase`) when `debossSurfaceColor` is translucent. */
  debossFallbackColor?: () => string;
  testID?: string;
}

/**
 * Reusable 4-glyph `Λ N И Λ` ANNA wordmark:
 * - Idle: renders crisp stationary `Λ N И Λ` aligned pixel-for-pixel with the official wordmark.
 * - Active (ANNA self-running): plays the exact BootSplash 4-letter staggered clockwise whip-spin
 *   with a synchronized 1s upright resting pause (`BOOT_LOOP_PAUSE_MS = 1000ms`), and stops/resets
 *   cleanly back to 0deg as soon as ANNA becomes idle.
 * - `variant="deboss"`: renders 3-layer pure-vector Blind Deboss SVG glyphs auto-adapted to any built-in
 *   or external theme's card background while preserving the full 4-letter spin animation.
 */
export function AnnaBrandLogo(props: AnnaBrandLogoProps) {
  const width = props.width ?? 79;
  const height = props.height ?? 14;
  const baseTestId = props.testID ?? "sidebar-anna-wordmark";
  const isDeboss = props.variant === "deboss";
  const placements = buildAnnaWordmarkGlyphLayout(width, height);
  const glyphSpecs = buildAnnaWordmarkSpinSpecs();
  const glyphSpinMotions = glyphSpecs.map(() =>
    createMotion({ initial: { rotate: 0 } }),
  );

  const isSpinning = () => Boolean(props.active()) && isDesktopWindowVisible() && !isMotionReduced();
  let wasSpinning = false;

  effect(() => {
    const spinning = isSpinning();
    if (spinning === wasSpinning) return;
    wasSpinning = spinning;

    if (spinning) {
      for (let i = 0; i < glyphSpecs.length; i += 1) {
        glyphSpinMotions[i]!.stop();
        void glyphSpinMotions[i]!.play(glyphSpecs[i]!.loop);
      }
      return;
    }

    for (let i = 0; i < glyphSpinMotions.length; i += 1) {
      glyphSpinMotions[i]!.stop();
      void glyphSpinMotions[i]!.play({
        keyframes: { rotate: ["0deg", "0deg"] },
        duration: 1,
      });
    }
  });

  cleanup(() => {
    for (const m of glyphSpinMotions) {
      m.stop();
    }
  });

  const inkColor = () => props.color?.() ?? resolveAnnaBrandInk(props.themeMode());
  const debossSpec = isDeboss
    ? computed<AnnaDebossSpec>((prev) => {
        const next = resolveAnnaDebossSpec({
          surfaceColor: props.debossSurfaceColor?.() ?? "",
          fallbackColor: props.debossFallbackColor?.(),
          themeMode: props.themeMode(),
          height,
          color: props.color?.(),
        });
        if (
          prev &&
          prev.coreColor === next.coreColor &&
          prev.topShadowColor === next.topShadowColor &&
          prev.topShadowAlpha === next.topShadowAlpha &&
          prev.botHighlightColor === next.botHighlightColor &&
          prev.botHighlightAlpha === next.botHighlightAlpha &&
          prev.dxViewBox === next.dxViewBox &&
          prev.dyViewBox === next.dyViewBox
        ) {
          return prev;
        }
        return next;
      })
    : null;

  return (
    <View
      testID={baseTestId}
      accessibilityLabel="ANNA"
      accessibilityValue={{ text: isSpinning() ? "spinning" : "idle" }}
      style={{
        position: "relative",
        width,
        height,
        flexShrink: 0,
      }}
    >
      {BOOT_LOGO_GLYPHS.map((entry, idx) => {
        const place = placements[idx]!;
        return (
          <View
            testID={`${baseTestId}-glyph-${idx}`}
            accessibilityLabel={`ANNA ${entry.glyph}`}
            accessibilityValue={{
              text: isSpinning() ? `spinning:${entry.glyph}` : `idle:${entry.glyph}`,
            }}
            style={{
              position: "absolute",
              left: place.left,
              top: place.top,
              width: place.boxSize,
              height: place.boxSize,
              alignItems: "center",
              justifyContent: "center",
              ...glyphSpinMotions[idx]!.style,
            }}
          >
            {isDeboss ? (
              <Image
                src={getAnnaDebossGlyphDataUrl(entry.glyph, debossSpec!())}
                style={{
                  width: place.boxSize,
                  height: place.boxSize,
                  objectFit: "contain",
                }}
              />
            ) : (
              <Image
                src={entry.src}
                style={{
                  width: place.boxSize,
                  height: place.boxSize,
                  objectFit: "contain",
                  tintColor: inkColor(),
                }}
              />
            )}
          </View>
        );
      })}
    </View>
  );
}
