import type {
  AnimatedNode,
  AnimatedValue,
  CanvasGradient,
  CanvasNumber,
  CanvasRenderingContext2D,
  CanvasSize,
} from "nsh";
import { Path2D } from "nsh";
import { FONT_MONO, FONT_SANS, type NordPalette } from "../../theme/nord";

// ============================================================================
// Pure Native Zero-WebView SVG / Anatomy Parser & Path2D Canvas 2D Renderer
// ============================================================================

export type AffineMatrix = [number, number, number, number, number, number];
export type SvgAnimKind = "pulse" | "spin" | "float";

export interface SvgGradientStop {
  offset: number;
  color: string;
  opacity: number;
}

export interface SvgGradientDef {
  id: string;
  kind: "linear" | "radial";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  cx: number;
  cy: number;
  r: number;
  units: "objectBoundingBox" | "userSpaceOnUse";
  stops: SvgGradientStop[];
}

export interface SvgNode {
  tag: string;
  attrs: Record<string, string>;
  text: string;
  children: SvgNode[];
}

export interface SvgFlowPathSpec {
  id: string;
  points: readonly { x: number; y: number }[];
  fractions: readonly number[];
  xs: readonly number[];
  ys: readonly number[];
  totalLength: number;
  count: number;
  radius: number;
  color?: string;
}

export interface SvgDocument {
  viewBox: { x: number; y: number; width: number; height: number };
  root: SvgNode;
  gradients: ReadonlyMap<string, SvgGradientDef>;
  cssRules: ReadonlyMap<string, Record<string, string>>;
  hasAnimation: boolean;
  flowPaths: readonly SvgFlowPathSpec[];
  elementCount: number;
}

export interface SvgParseResult {
  ok: boolean;
  doc: SvgDocument | null;
  error?: string;
}

export interface SvgRenderOptions {
  zoom?: number;
  panX?: number;
  panY?: number;
  padding?: number;
  /** `"fit"` (default) multiplies viewport fit ratio by `zoom`; `"actual"` treats `zoom` as direct logical 1:1 scale. */
  scaleMode?: "fit" | "actual";
  /** Minimum baseline scale in `"fit"` mode so dense diagrams never shrink into unreadable ant-sized text. */
  minFitScale?: number;
  /** Alignment when scaled content exceeds the viewport (defaults to `"center"`). */
  alignOverflow?: "center" | "top-center" | "top-left";
  /** Native 0..1 looping animated value for GPU-thread flow particles & pulse/spin/float animations. */
  phase?: AnimatedValue | null;
  reducedMotion?: boolean;
  /** Optional custom Path2D constructor override (defaults to nsh's global Path2D). */
  Path2DCtor?: typeof Path2D;
}

interface InheritedStyle {
  color: string;
  fill: string;
  stroke: string;
  strokeWidth: number;
  lineCap: "butt" | "round" | "square";
  lineJoin: "miter" | "round" | "bevel";
  miterLimit: number;
  dash: number[] | null;
  dashOffset: number;
  fillOpacity: number;
  strokeOpacity: number;
  opacity: number;
  fillRule: "nonzero" | "evenodd";
  fontSize: number;
  fontWeight: string;
  fontStyle: string;
  fontFamily: string;
  textAnchor: "start" | "middle" | "end";
  dominantBaseline: "alphabetic" | "middle" | "hanging" | "top" | "bottom";
}

const IDENTITY_MATRIX: AffineMatrix = [1, 0, 0, 1, 0, 0];

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&amp;/g, "&");
}

function parseStyleDeclarations(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const part of raw.split(";")) {
    const colon = part.indexOf(":");
    if (colon <= 0) continue;
    const key = part.slice(0, colon).trim().toLowerCase();
    const val = part.slice(colon + 1).trim();
    if (key && val) out[key] = val;
  }
  return out;
}

function parseCssBlock(cssText: string, out: Map<string, Record<string, string>>): void {
  const cleaned = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = ruleRe.exec(cleaned)) !== null) {
    const selectors = m[1]!
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const decls = parseStyleDeclarations(m[2]!);
    if (Object.keys(decls).length === 0) continue;
    for (const sel of selectors) {
      const existing = out.get(sel);
      out.set(sel, existing ? { ...existing, ...decls } : { ...decls });
    }
  }
}

function parseAttrString(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(raw)) !== null) {
    const key = m[1]!;
    const val = m[2] ?? m[3] ?? m[4] ?? "";
    attrs[key] = decodeXmlEntities(val);
  }
  return attrs;
}

function parseXmlNodes(source: string): SvgNode[] {
  const cleaned = source
    .replace(/<\?xml[\s\S]*?\?>/gi, "")
    .replace(/<!DOCTYPE[\s\S]*?>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");

  const roots: SvgNode[] = [];
  const stack: SvgNode[] = [];
  const tokenRe = /<\/([A-Za-z_][\w:.-]*)\s*>|<([A-Za-z_][\w:.-]*)((?:\s+[^<>]*?)?)\s*(\/?)>|([^<]+)/g;

  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(cleaned)) !== null) {
    if (m[1]) {
      const closeTag = m[1].toLowerCase();
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i]!.tag === closeTag) {
          stack.length = i;
          break;
        }
      }
    } else if (m[2]) {
      const tag = m[2].toLowerCase();
      const attrs = parseAttrString(m[3] ?? "");
      const selfClosing = m[4] === "/";
      const node: SvgNode = { tag, attrs, text: "", children: [] };
      if (stack.length > 0) {
        stack[stack.length - 1]!.children.push(node);
      } else {
        roots.push(node);
      }
      if (!selfClosing) {
        stack.push(node);
      }
    } else if (m[5]) {
      const text = decodeXmlEntities(m[5]);
      if (stack.length > 0 && text.length > 0) {
        const parent = stack[stack.length - 1]!;
        parent.text += text;
      }
    }
  }

  return roots;
}

function parseNumber(raw: string | undefined, fallback = 0): number {
  if (!raw) return fallback;
  const cleaned = raw.trim().replace(/(px|pt|em|rem|%)$/i, "");
  const n = Number.parseFloat(cleaned);
  return Number.isFinite(n) ? n : fallback;
}

function parsePercentOrNumber(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (trimmed.endsWith("%")) {
    const n = Number.parseFloat(trimmed.slice(0, -1));
    return Number.isFinite(n) ? n / 100 : fallback;
  }
  const n = Number.parseFloat(trimmed);
  return Number.isFinite(n) ? n : fallback;
}

export function multiplyAffine(a: AffineMatrix, b: AffineMatrix): AffineMatrix {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

export function parseSvgTransform(raw: string | undefined): AffineMatrix | null {
  if (!raw || !raw.trim()) return null;
  let acc: AffineMatrix = [...IDENTITY_MATRIX];
  let matched = false;
  const fnRe = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/gi;
  let m: RegExpExecArray | null;
  while ((m = fnRe.exec(raw)) !== null) {
    matched = true;
    const fn = m[1]!.toLowerCase();
    const nums = (m[2]!.match(/-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi) ?? []).map(Number);
    let next: AffineMatrix = [...IDENTITY_MATRIX];
    if (fn === "translate") {
      next = [1, 0, 0, 1, nums[0] ?? 0, nums[1] ?? 0];
    } else if (fn === "scale") {
      const sx = nums[0] ?? 1;
      const sy = nums.length > 1 ? (nums[1] ?? sx) : sx;
      next = [sx, 0, 0, sy, 0, 0];
    } else if (fn === "rotate") {
      const rad = ((nums[0] ?? 0) * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      if (nums.length >= 3) {
        const cx = nums[1] ?? 0;
        const cy = nums[2] ?? 0;
        next = multiplyAffine(
          multiplyAffine([1, 0, 0, 1, cx, cy], [cos, sin, -sin, cos, 0, 0]),
          [1, 0, 0, 1, -cx, -cy],
        );
      } else {
        next = [cos, sin, -sin, cos, 0, 0];
      }
    } else if (fn === "skewx") {
      const t = Math.tan(((nums[0] ?? 0) * Math.PI) / 180);
      next = [1, 0, t, 1, 0, 0];
    } else if (fn === "skewy") {
      const t = Math.tan(((nums[0] ?? 0) * Math.PI) / 180);
      next = [1, t, 0, 1, 0, 0];
    } else if (fn === "matrix" && nums.length >= 6) {
      next = [nums[0]!, nums[1]!, nums[2]!, nums[3]!, nums[4]!, nums[5]!];
    }
    acc = multiplyAffine(acc, next);
  }
  return matched ? acc : null;
}

function applyAffinePoint(m: AffineMatrix, x: number, y: number): { x: number; y: number } {
  return {
    x: m[0] * x + m[2] * y + m[4],
    y: m[1] * x + m[3] * y + m[5],
  };
}

/**
 * Samples an SVG path `d` string (supports M/m, L/l, H/h, V/v, Q/q, C/c, Z/z) into polyline waypoints
 * for GPU-thread flow particle interpolation and fallback bounding-box estimation.
 */
export function sampleSvgPathPoints(d: string): { x: number; y: number }[] {
  const pts: { x: number; y: number }[] = [];
  const tokenRe = /([MmLlHhVvCcQqZz])|(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/g;
  const tokens: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(d)) !== null) {
    tokens.push(m[0]);
  }
  let i = 0;
  let cmd = "";
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;

  const isCmd = (tok: string | undefined) => Boolean(tok && /^[MmLlHhVvCcQqZz]$/.test(tok));
  const nextNum = () => {
    const n = Number.parseFloat(tokens[i++] ?? "0");
    return Number.isFinite(n) ? n : 0;
  };
  const pushPt = (x: number, y: number) => {
    const last = pts[pts.length - 1];
    if (!last || Math.hypot(x - last.x, y - last.y) > 0.25) {
      pts.push({ x, y });
    }
  };

  while (i < tokens.length) {
    if (isCmd(tokens[i])) {
      cmd = tokens[i++]!;
    } else if (!cmd) {
      break;
    }

    if (cmd === "Z" || cmd === "z") {
      cx = sx;
      cy = sy;
      pushPt(cx, cy);
      cmd = "";
      continue;
    }

    if (cmd === "M" || cmd === "m") {
      const nx = nextNum();
      const ny = nextNum();
      cx = cmd === "m" ? cx + nx : nx;
      cy = cmd === "m" ? cy + ny : ny;
      sx = cx;
      sy = cy;
      pushPt(cx, cy);
      cmd = cmd === "m" ? "l" : "L";
    } else if (cmd === "L" || cmd === "l") {
      const nx = nextNum();
      const ny = nextNum();
      cx = cmd === "l" ? cx + nx : nx;
      cy = cmd === "l" ? cy + ny : ny;
      pushPt(cx, cy);
    } else if (cmd === "H" || cmd === "h") {
      const nx = nextNum();
      cx = cmd === "h" ? cx + nx : nx;
      pushPt(cx, cy);
    } else if (cmd === "V" || cmd === "v") {
      const ny = nextNum();
      cy = cmd === "v" ? cy + ny : ny;
      pushPt(cx, cy);
    } else if (cmd === "Q" || cmd === "q") {
      const x1 = nextNum();
      const y1 = nextNum();
      const x2 = nextNum();
      const y2 = nextNum();
      const cpx = cmd === "q" ? cx + x1 : x1;
      const cpy = cmd === "q" ? cy + y1 : y1;
      const ex = cmd === "q" ? cx + x2 : x2;
      const ey = cmd === "q" ? cy + y2 : y2;
      const x0 = cx;
      const y0 = cy;
      const steps = 10;
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const inv = 1 - t;
        pushPt(
          inv * inv * x0 + 2 * inv * t * cpx + t * t * ex,
          inv * inv * y0 + 2 * inv * t * cpy + t * t * ey,
        );
      }
      cx = ex;
      cy = ey;
    } else if (cmd === "C" || cmd === "c") {
      const x1 = nextNum();
      const y1 = nextNum();
      const x2 = nextNum();
      const y2 = nextNum();
      const x3 = nextNum();
      const y3 = nextNum();
      const cp1x = cmd === "c" ? cx + x1 : x1;
      const cp1y = cmd === "c" ? cy + y1 : y1;
      const cp2x = cmd === "c" ? cx + x2 : x2;
      const cp2y = cmd === "c" ? cy + y2 : y2;
      const ex = cmd === "c" ? cx + x3 : x3;
      const ey = cmd === "c" ? cy + y3 : y3;
      const x0 = cx;
      const y0 = cy;
      const steps = 12;
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const inv = 1 - t;
        pushPt(
          inv * inv * inv * x0 +
            3 * inv * inv * t * cp1x +
            3 * inv * t * t * cp2x +
            t * t * t * ex,
          inv * inv * inv * y0 +
            3 * inv * inv * t * cp1y +
            3 * inv * t * t * cp2y +
            t * t * t * ey,
        );
      }
      cx = ex;
      cy = ey;
    } else {
      break;
    }
  }
  return pts;
}

function buildFlowPathSpec(
  id: string,
  rawPoints: { x: number; y: number }[],
  attrs: Record<string, string>,
): SvgFlowPathSpec | null {
  if (rawPoints.length < 2) return null;
  const dists: number[] = [0];
  let total = 0;
  for (let i = 1; i < rawPoints.length; i++) {
    const seg = Math.hypot(
      rawPoints[i]!.x - rawPoints[i - 1]!.x,
      rawPoints[i]!.y - rawPoints[i - 1]!.y,
    );
    total += seg;
    dists.push(total);
  }
  if (total < 1) return null;

  const fractions: number[] = [];
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < rawPoints.length; i++) {
    const f = dists[i]! / total;
    if (fractions.length > 0 && f <= fractions[fractions.length - 1]! + 1e-5) continue;
    fractions.push(f);
    xs.push(rawPoints[i]!.x);
    ys.push(rawPoints[i]!.y);
  }
  if (fractions.length < 2) return null;
  fractions[fractions.length - 1] = 1;

  const everyMs = parseNumber(attrs["data-every"], 900);
  const derivedCount =
    attrs["data-count"] !== undefined
      ? Math.max(1, Math.min(6, Math.round(parseNumber(attrs["data-count"], 2))))
      : everyMs <= 500
        ? 3
        : everyMs <= 1600
          ? 2
          : 1;
  const radius = Math.max(2, Math.min(8, parseNumber(attrs["data-radius"], 3.5)));
  const color = attrs["data-color"]?.trim() || undefined;

  return {
    id,
    points: rawPoints,
    fractions,
    xs,
    ys,
    totalLength: total,
    count: derivedCount,
    radius,
    color,
  };
}

function estimateNodeBounds(node: SvgNode): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const tag = node.tag;
  if (tag === "rect") {
    const x = parseNumber(node.attrs.x, 0);
    const y = parseNumber(node.attrs.y, 0);
    const w = parseNumber(node.attrs.width, 0);
    const h = parseNumber(node.attrs.height, 0);
    return { minX: x, minY: y, maxX: x + w, maxY: y + h };
  }
  if (tag === "circle") {
    const cx = parseNumber(node.attrs.cx, 0);
    const cy = parseNumber(node.attrs.cy, 0);
    const r = parseNumber(node.attrs.r, 0);
    return { minX: cx - r, minY: cy - r, maxX: cx + r, maxY: cy + r };
  }
  if (tag === "ellipse") {
    const cx = parseNumber(node.attrs.cx, 0);
    const cy = parseNumber(node.attrs.cy, 0);
    const rx = parseNumber(node.attrs.rx, 0);
    const ry = parseNumber(node.attrs.ry, 0);
    return { minX: cx - rx, minY: cy - ry, maxX: cx + rx, maxY: cy + ry };
  }
  if (tag === "line") {
    const x1 = parseNumber(node.attrs.x1, 0);
    const y1 = parseNumber(node.attrs.y1, 0);
    const x2 = parseNumber(node.attrs.x2, 0);
    const y2 = parseNumber(node.attrs.y2, 0);
    return {
      minX: Math.min(x1, x2),
      minY: Math.min(y1, y2),
      maxX: Math.max(x1, x2),
      maxY: Math.max(y1, y2),
    };
  }
  if (tag === "polyline" || tag === "polygon") {
    const nums = (node.attrs.points ?? "")
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter(Number.isFinite);
    if (nums.length < 2) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i + 1 < nums.length; i += 2) {
      minX = Math.min(minX, nums[i]!);
      maxX = Math.max(maxX, nums[i]!);
      minY = Math.min(minY, nums[i + 1]!);
      maxY = Math.max(maxY, nums[i + 1]!);
    }
    return { minX, minY, maxX, maxY };
  }
  if (tag === "path" && node.attrs.d) {
    const pts = sampleSvgPathPoints(node.attrs.d);
    if (pts.length === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const pt of pts) {
      minX = Math.min(minX, pt.x);
      maxX = Math.max(maxX, pt.x);
      minY = Math.min(minY, pt.y);
      maxY = Math.max(maxY, pt.y);
    }
    return { minX, minY, maxX, maxY };
  }
  if (tag === "text") {
    const x = parseNumber(node.attrs.x, 0);
    const y = parseNumber(node.attrs.y, 0);
    const fs = parseNumber(node.attrs["font-size"], 14);
    const tspans = node.children.filter((c) => c.tag === "tspan");
    if (tspans.length > 0) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      let curY = y;
      for (const ts of tspans) {
        const tx = ts.attrs.x !== undefined ? parseNumber(ts.attrs.x, x) : x;
        const dy = ts.attrs.dy ? parseNumber(ts.attrs.dy, 0) : 0;
        curY =
          ts.attrs.y !== undefined
            ? parseNumber(ts.attrs.y, curY)
            : curY + (ts.attrs.dy?.endsWith("em") ? dy * fs : dy);
        const len = Math.max(1, ts.text.trim().length) * fs * 0.65;
        minX = Math.min(minX, tx - len * 0.5);
        maxX = Math.max(maxX, tx + len * 0.5);
        minY = Math.min(minY, curY - fs);
        maxY = Math.max(maxY, curY + fs * 0.35);
      }
      if (Number.isFinite(minX)) {
        return { minX, minY, maxX, maxY };
      }
    }
    const len = Math.max(1, node.text.trim().length) * fs * 0.65;
    return { minX: x - len * 0.5, minY: y - fs, maxX: x + len * 0.5, maxY: y + fs * 0.35 };
  }
  return null;
}

function parseGradients(node: SvgNode, out: Map<string, SvgGradientDef>): void {
  if (node.tag === "lineargradient" || node.tag === "radialgradient") {
    const id = node.attrs.id?.trim();
    if (id) {
      const stops: SvgGradientStop[] = [];
      for (const child of node.children) {
        if (child.tag !== "stop") continue;
        const inlineStyle = parseStyleDeclarations(child.attrs.style ?? "");
        const offset = Math.max(0, Math.min(1, parsePercentOrNumber(child.attrs.offset, 0)));
        const color = inlineStyle["stop-color"] ?? child.attrs["stop-color"] ?? "#000000";
        const opacity = parseNumber(inlineStyle["stop-opacity"] ?? child.attrs["stop-opacity"], 1);
        stops.push({ offset, color, opacity });
      }
      const units =
        node.attrs.gradientUnits === "userSpaceOnUse" ? "userSpaceOnUse" : "objectBoundingBox";
      out.set(id, {
        id,
        kind: node.tag === "radialgradient" ? "radial" : "linear",
        x1: parsePercentOrNumber(node.attrs.x1, 0),
        y1: parsePercentOrNumber(node.attrs.y1, 0),
        x2: parsePercentOrNumber(node.attrs.x2, 1),
        y2: parsePercentOrNumber(node.attrs.y2, 0),
        cx: parsePercentOrNumber(node.attrs.cx, 0.5),
        cy: parsePercentOrNumber(node.attrs.cy, 0.5),
        r: parsePercentOrNumber(node.attrs.r, 0.5),
        units,
        stops,
      });
    }
  }
  for (const child of node.children) {
    parseGradients(child, out);
  }
}

export type SvgColorRole = "fill" | "stroke" | "color";

/**
 * Resolves a CSS custom property (`var(--xxx)` or `var(--xxx, fallback)`) against ANNA's live `NordPalette`.
 * Unknown variables NEVER blindly fall back to `palette.accent`: strokes fall back to `palette.textSecondary`,
 * fills fall back to `null` (transparent) so unknown card/surface vars never paint solid yellow blocks.
 */
export function resolveSvgCssVar(
  varExpr: string,
  palette: NordPalette,
  inheritedColor: string,
  role: SvgColorRole = "color",
): string | null {
  const inner = varExpr.slice(4, -1).trim();
  const commaIdx = inner.indexOf(",");
  const varName = (commaIdx >= 0 ? inner.slice(0, commaIdx) : inner).trim().toLowerCase();
  const fallback = commaIdx >= 0 ? inner.slice(commaIdx + 1).trim() : "";

  const varMap: Record<string, string> = {
    // Accent & focus
    "--accent": palette.accent,
    "--accent-bar": palette.accentBar,
    "--accent-text": palette.accentText,
    "--accent-fg": palette.accentFg,
    "--accent-tint": palette.accentTint,
    "--focus": palette.focusBg,
    "--focus-bg": palette.focusBg,
    "--focus-ink": palette.focusInk,
    // Text & foreground
    "--fg": palette.textPrimary,
    "--text": palette.textPrimary,
    "--text-primary": palette.textPrimary,
    "--text-body": palette.textBody,
    "--text-secondary": palette.textSecondary,
    "--text-muted": palette.textMuted,
    "--text-faint": palette.textFaint,
    "--muted": palette.textMuted,
    // Surfaces & backgrounds
    "--bg": palette.bgBase,
    "--bg-base": palette.bgBase,
    "--bg-card": palette.bgFloatingPane,
    "--bg-floating": palette.bgFloatingPane,
    "--card": palette.bgFloatingPane,
    "--bg-surface": palette.bgSurface,
    "--bg-panel": palette.bgSurface,
    "--surface": palette.bgSurface,
    "--bg-elevated": palette.bgElevated,
    "--elevated": palette.bgElevated,
    "--bg-hover": palette.bgHover,
    "--bg-input": palette.bgInput,
    "--bg-header": palette.bgHeader,
    "--bg-active": palette.bgActive,
    "--bg-modal": palette.bgModal,
    // Borders & hairlines
    "--border": palette.lineDefault,
    "--line": palette.lineDefault,
    "--line-default": palette.lineDefault,
    "--line-subtle": palette.lineSubtle,
    "--line-strong": palette.lineStrong,
    "--line-float": palette.lineFloat,
    // Semantic statuses
    "--ok": palette.green,
    "--green": palette.green,
    "--green-text": palette.greenText,
    "--warn": palette.amber,
    "--amber": palette.amber,
    "--amber-text": palette.amberText,
    "--risk": palette.red,
    "--red": palette.red,
    "--red-text": palette.redText,
  };

  const resolved = varMap[varName];
  if (resolved) return resolved;
  if (fallback) return resolveSvgColor(fallback, palette, inheritedColor, role);
  if (role === "fill") return null;
  return palette.textSecondary;
}

export function resolveSvgColor(
  raw: string | undefined,
  palette: NordPalette,
  inheritedColor: string,
  role: SvgColorRole = "color",
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "none" || trimmed === "transparent") return null;
  if (trimmed.toLowerCase() === "currentcolor") return inheritedColor;

  if (trimmed.startsWith("var(") && trimmed.endsWith(")")) {
    return resolveSvgCssVar(trimmed, palette, inheritedColor, role);
  }

  return trimmed;
}

/**
 * Parses an inline SVG string into a normalized `SvgDocument` ready for native `<Canvas>` rendering.
 */
export function parseSvgDocument(source: string): SvgParseResult {
  const trimmed = source.trim();
  if (!trimmed) {
    return { ok: false, doc: null, error: "Empty SVG source" };
  }
  const nodes = parseXmlNodes(trimmed);
  const findSvg = (list: SvgNode[]): SvgNode | null => {
    for (const n of list) {
      if (n.tag === "svg") return n;
      const nested = findSvg(n.children);
      if (nested) return nested;
    }
    return null;
  };
  const svgRoot = findSvg(nodes);
  if (!svgRoot) {
    return { ok: false, doc: null, error: "Missing <svg> root element" };
  }

  const gradients = new Map<string, SvgGradientDef>();
  const cssRules = new Map<string, Record<string, string>>();
  const flowPaths: SvgFlowPathSpec[] = [];
  let hasAnimation = false;
  let elementCount = 0;

  let autoMinX = Infinity;
  let autoMinY = Infinity;
  let autoMaxX = -Infinity;
  let autoMaxY = -Infinity;

  const inspect = (node: SvgNode, matrix: AffineMatrix) => {
    elementCount += 1;
    if (node.tag === "style" && node.text.trim()) {
      parseCssBlock(node.text, cssRules);
      return;
    }
    if (node.tag === "defs") {
      parseGradients(node, gradients);
      return;
    }
    if (node.tag === "lineargradient" || node.tag === "radialgradient") {
      parseGradients(node, gradients);
      return;
    }
    const localM = parseSvgTransform(node.attrs.transform);
    const nextM = localM ? multiplyAffine(matrix, localM) : matrix;

    const animAttr = node.attrs["data-anim"]?.trim().toLowerCase();
    if (animAttr === "pulse" || animAttr === "spin" || animAttr === "float") {
      hasAnimation = true;
    }

    if (node.attrs["data-flow"] !== undefined) {
      let rawPts: { x: number; y: number }[] = [];
      if (node.tag === "path" && node.attrs.d) {
        rawPts = sampleSvgPathPoints(node.attrs.d);
      } else if (node.tag === "line") {
        rawPts = [
          { x: parseNumber(node.attrs.x1, 0), y: parseNumber(node.attrs.y1, 0) },
          { x: parseNumber(node.attrs.x2, 0), y: parseNumber(node.attrs.y2, 0) },
        ];
      } else if (node.tag === "polyline" || node.tag === "polygon") {
        const nums = (node.attrs.points ?? "")
          .trim()
          .split(/[\s,]+/)
          .map(Number)
          .filter(Number.isFinite);
        for (let i = 0; i + 1 < nums.length; i += 2) {
          rawPts.push({ x: nums[i]!, y: nums[i + 1]! });
        }
        if (node.tag === "polygon" && rawPts.length >= 2) {
          rawPts.push(rawPts[0]!);
        }
      }
      const transformed = rawPts.map((p) => applyAffinePoint(nextM, p.x, p.y));
      const spec = buildFlowPathSpec(
        node.attrs["data-flow"] || `flow-${flowPaths.length}`,
        transformed,
        node.attrs,
      );
      if (spec) {
        flowPaths.push(spec);
        hasAnimation = true;
      }
    }

    const b = estimateNodeBounds(node);
    if (b) {
      const corners = [
        applyAffinePoint(nextM, b.minX, b.minY),
        applyAffinePoint(nextM, b.maxX, b.minY),
        applyAffinePoint(nextM, b.minX, b.maxY),
        applyAffinePoint(nextM, b.maxX, b.maxY),
      ];
      for (const c of corners) {
        autoMinX = Math.min(autoMinX, c.x);
        autoMaxX = Math.max(autoMaxX, c.x);
        autoMinY = Math.min(autoMinY, c.y);
        autoMaxY = Math.max(autoMaxY, c.y);
      }
    }

    for (const child of node.children) {
      inspect(child, nextM);
    }
  };

  inspect(svgRoot, IDENTITY_MATRIX);

  // Resolve viewBox
  let vbX = 0;
  let vbY = 0;
  let vbW = 0;
  let vbH = 0;
  if (svgRoot.attrs.viewBox) {
    const nums = svgRoot.attrs.viewBox
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter(Number.isFinite);
    if (nums.length >= 4 && nums[2]! > 0 && nums[3]! > 0) {
      vbX = nums[0]!;
      vbY = nums[1]!;
      vbW = nums[2]!;
      vbH = nums[3]!;
    }
  }
  if (vbW <= 0 || vbH <= 0) {
    const attrW = parseNumber(svgRoot.attrs.width, 0);
    const attrH = parseNumber(svgRoot.attrs.height, 0);
    if (attrW > 0 && attrH > 0) {
      vbW = attrW;
      vbH = attrH;
    } else if (Number.isFinite(autoMinX) && autoMaxX > autoMinX && autoMaxY > autoMinY) {
      const pad = 16;
      vbX = autoMinX - pad;
      vbY = autoMinY - pad;
      vbW = autoMaxX - autoMinX + pad * 2;
      vbH = autoMaxY - autoMinY + pad * 2;
    } else {
      vbW = 320;
      vbH = 180;
    }
  }

  return {
    ok: true,
    doc: {
      viewBox: { x: vbX, y: vbY, width: vbW, height: vbH },
      root: svgRoot,
      gradients,
      cssRules,
      hasAnimation,
      flowPaths,
      elementCount,
    },
  };
}

function collectMergedProps(
  node: SvgNode,
  cssRules: ReadonlyMap<string, Record<string, string>>,
): Record<string, string> {
  const merged: Record<string, string> = {};
  const tagRule = cssRules.get(node.tag);
  if (tagRule) Object.assign(merged, tagRule);
  if (node.attrs.class) {
    for (const cls of node.attrs.class.trim().split(/\s+/)) {
      const rule = cssRules.get(`.${cls}`);
      if (rule) Object.assign(merged, rule);
      const qualified = cssRules.get(`${node.tag}.${cls}`);
      if (qualified) Object.assign(merged, qualified);
    }
  }
  if (node.attrs.id) {
    const idRule = cssRules.get(`#${node.attrs.id}`);
    if (idRule) Object.assign(merged, idRule);
  }
  for (const [k, v] of Object.entries(node.attrs)) {
    if (k !== "style") merged[k.toLowerCase()] = v;
  }
  if (node.attrs.style) {
    Object.assign(merged, parseStyleDeclarations(node.attrs.style));
  }
  return merged;
}

function deriveStyle(
  props: Record<string, string>,
  parent: InheritedStyle,
  palette: NordPalette,
): InheritedStyle | null {
  if (props.display === "none" || props.visibility === "hidden") return null;

  const color = props.color
    ? (resolveSvgColor(props.color, palette, parent.color) ?? parent.color)
    : parent.color;

  const dashRaw = props["stroke-dasharray"];
  let dash = parent.dash;
  if (dashRaw !== undefined) {
    if (dashRaw === "none" || !dashRaw.trim()) {
      dash = null;
    } else {
      const parsed = dashRaw
        .trim()
        .split(/[\s,]+/)
        .map(Number)
        .filter((n) => Number.isFinite(n) && n >= 0);
      dash = parsed.length > 0 ? parsed : null;
    }
  }

  const anchorRaw = props["text-anchor"];
  const textAnchor: InheritedStyle["textAnchor"] =
    anchorRaw === "middle" || anchorRaw === "end" || anchorRaw === "start"
      ? anchorRaw
      : parent.textAnchor;

  const baseRaw = props["dominant-baseline"];
  let dominantBaseline = parent.dominantBaseline;
  if (baseRaw === "middle" || baseRaw === "central") dominantBaseline = "middle";
  else if (baseRaw === "hanging") dominantBaseline = "hanging";
  else if (baseRaw === "text-before-edge" || baseRaw === "top") dominantBaseline = "top";
  else if (baseRaw === "text-after-edge" || baseRaw === "bottom") dominantBaseline = "bottom";
  else if (baseRaw === "alphabetic" || baseRaw === "auto") dominantBaseline = "alphabetic";

  const capRaw = props["stroke-linecap"];
  const lineCap: InheritedStyle["lineCap"] =
    capRaw === "round" || capRaw === "square" || capRaw === "butt" ? capRaw : parent.lineCap;

  const joinRaw = props["stroke-linejoin"];
  const lineJoin: InheritedStyle["lineJoin"] =
    joinRaw === "round" || joinRaw === "bevel" || joinRaw === "miter" ? joinRaw : parent.lineJoin;

  return {
    color,
    fill: props.fill !== undefined ? props.fill : parent.fill,
    stroke: props.stroke !== undefined ? props.stroke : parent.stroke,
    strokeWidth:
      props["stroke-width"] !== undefined
        ? parseNumber(props["stroke-width"], parent.strokeWidth)
        : parent.strokeWidth,
    lineCap,
    lineJoin,
    miterLimit:
      props["stroke-miterlimit"] !== undefined
        ? parseNumber(props["stroke-miterlimit"], parent.miterLimit)
        : parent.miterLimit,
    dash,
    dashOffset:
      props["stroke-dashoffset"] !== undefined
        ? parseNumber(props["stroke-dashoffset"], parent.dashOffset)
        : parent.dashOffset,
    fillOpacity:
      props["fill-opacity"] !== undefined
        ? Math.max(0, Math.min(1, parseNumber(props["fill-opacity"], 1)))
        : parent.fillOpacity,
    strokeOpacity:
      props["stroke-opacity"] !== undefined
        ? Math.max(0, Math.min(1, parseNumber(props["stroke-opacity"], 1)))
        : parent.strokeOpacity,
    opacity:
      props.opacity !== undefined
        ? parent.opacity * Math.max(0, Math.min(1, parseNumber(props.opacity, 1)))
        : parent.opacity,
    fillRule:
      props["fill-rule"] === "evenodd"
        ? "evenodd"
        : props["fill-rule"] === "nonzero"
          ? "nonzero"
          : parent.fillRule,
    fontSize:
      props["font-size"] !== undefined
        ? parseNumber(props["font-size"], parent.fontSize)
        : parent.fontSize,
    fontWeight: props["font-weight"] ?? parent.fontWeight,
    fontStyle: props["font-style"] ?? parent.fontStyle,
    fontFamily: props["font-family"] ?? parent.fontFamily,
    textAnchor,
    dominantBaseline,
  };
}

function buildPaint(
  raw: string,
  cx: CanvasRenderingContext2D,
  doc: SvgDocument,
  palette: NordPalette,
  inheritedColor: string,
  bounds: { minX: number; minY: number; maxX: number; maxY: number } | null,
  role: SvgColorRole = "fill",
): string | CanvasGradient | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "none" || trimmed === "transparent") return null;
  const urlMatch = /^url\(\s*#([^)\s]+)\s*\)$/i.exec(trimmed);
  if (urlMatch) {
    const grad = doc.gradients.get(urlMatch[1]!);
    if (!grad || grad.stops.length === 0) return null;
    const bx = bounds?.minX ?? 0;
    const by = bounds?.minY ?? 0;
    const bw = Math.max(1, (bounds?.maxX ?? doc.viewBox.width) - bx);
    const bh = Math.max(1, (bounds?.maxY ?? doc.viewBox.height) - by);
    let canvasGrad: CanvasGradient;
    if (grad.kind === "radial") {
      const rcx = grad.units === "userSpaceOnUse" ? grad.cx : bx + grad.cx * bw;
      const rcy = grad.units === "userSpaceOnUse" ? grad.cy : by + grad.cy * bh;
      const rr = grad.units === "userSpaceOnUse" ? grad.r : grad.r * Math.max(bw, bh);
      canvasGrad = cx.createRadialGradient(rcx, rcy, 0, rcx, rcy, Math.max(0.5, rr));
    } else {
      const x1 = grad.units === "userSpaceOnUse" ? grad.x1 : bx + grad.x1 * bw;
      const y1 = grad.units === "userSpaceOnUse" ? grad.y1 : by + grad.y1 * bh;
      const x2 = grad.units === "userSpaceOnUse" ? grad.x2 : bx + grad.x2 * bw;
      const y2 = grad.units === "userSpaceOnUse" ? grad.y2 : by + grad.y2 * bh;
      canvasGrad = cx.createLinearGradient(x1, y1, x2, y2);
    }
    for (const stop of grad.stops) {
      const stopColor = resolveSvgColor(stop.color, palette, inheritedColor, "color") ?? palette.textSecondary;
      canvasGrad.addColorStop(stop.offset, stopColor);
    }
    return canvasGrad;
  }
  return resolveSvgColor(trimmed, palette, inheritedColor, role);
}

function buildShapePath(node: SvgNode, Ctor: typeof Path2D): Path2D | null {
  const tag = node.tag;
  if (tag === "path") {
    const d = node.attrs.d?.trim();
    if (!d) return null;
    try {
      return new Ctor(d);
    } catch {
      // Fallback: trace sampled points if exotic SVG arc syntax rejects
      const pts = sampleSvgPathPoints(d);
      if (pts.length < 2) return null;
      const fallback = new Ctor();
      fallback.moveTo(pts[0]!.x, pts[0]!.y);
      for (let i = 1; i < pts.length; i++) fallback.lineTo(pts[i]!.x, pts[i]!.y);
      return fallback;
    }
  }
  const p = new Ctor();
  if (tag === "rect") {
    const x = parseNumber(node.attrs.x, 0);
    const y = parseNumber(node.attrs.y, 0);
    const w = parseNumber(node.attrs.width, 0);
    const h = parseNumber(node.attrs.height, 0);
    if (w <= 0 || h <= 0) return null;
    const rx = Math.min(w / 2, h / 2, parseNumber(node.attrs.rx, parseNumber(node.attrs.ry, 0)));
    if (rx > 0 && typeof p.roundRect === "function") {
      p.roundRect(x, y, w, h, rx);
    } else {
      p.rect(x, y, w, h);
    }
    return p;
  }
  if (tag === "circle") {
    const cx = parseNumber(node.attrs.cx, 0);
    const cy = parseNumber(node.attrs.cy, 0);
    const r = parseNumber(node.attrs.r, 0);
    if (r <= 0) return null;
    p.arc(cx, cy, r, 0, Math.PI * 2);
    return p;
  }
  if (tag === "ellipse") {
    const cx = parseNumber(node.attrs.cx, 0);
    const cy = parseNumber(node.attrs.cy, 0);
    const rx = parseNumber(node.attrs.rx, 0);
    const ry = parseNumber(node.attrs.ry, 0);
    if (rx <= 0 || ry <= 0) return null;
    p.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    return p;
  }
  if (tag === "line") {
    p.moveTo(parseNumber(node.attrs.x1, 0), parseNumber(node.attrs.y1, 0));
    p.lineTo(parseNumber(node.attrs.x2, 0), parseNumber(node.attrs.y2, 0));
    return p;
  }
  if (tag === "polyline" || tag === "polygon") {
    const nums = (node.attrs.points ?? "")
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter(Number.isFinite);
    if (nums.length < 4) return null;
    p.moveTo(nums[0]!, nums[1]!);
    for (let i = 2; i + 1 < nums.length; i += 2) {
      p.lineTo(nums[i]!, nums[i + 1]!);
    }
    if (tag === "polygon") p.closePath();
    return p;
  }
  return null;
}

function mapFontFamily(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower.includes("mono") || lower.includes("code") || lower.includes("consolas")) {
    return FONT_MONO;
  }
  return FONT_SANS;
}

/**
 * Computes the aspect-fit + zoom + pan viewport transform mapping SVG `viewBox` coordinates
 * into Canvas logical points (platform renders natively at screen DPR).
 */
export function computeSvgViewportFit(
  viewBox: { x: number; y: number; width: number; height: number },
  size: CanvasSize,
  opts?: {
    zoom?: number;
    panX?: number;
    panY?: number;
    padding?: number;
    scaleMode?: "fit" | "actual";
    minFitScale?: number;
    alignOverflow?: "center" | "top-center" | "top-left";
  },
): { scale: number; fitScale: number; tx: number; ty: number } {
  const pad = opts?.padding ?? 12;
  const availW = Math.max(1, size.width - pad * 2);
  const availH = Math.max(1, size.height - pad * 2);
  const fitScale = Math.min(
    availW / Math.max(1, viewBox.width),
    availH / Math.max(1, viewBox.height),
  );
  const zoom = Math.max(0.25, Math.min(4, opts?.zoom ?? 1));
  let scale: number;
  if (opts?.scaleMode === "actual") {
    scale = zoom;
  } else {
    const baseFit =
      opts?.minFitScale !== undefined && fitScale < opts.minFitScale
        ? Math.min(1.15, opts.minFitScale)
        : fitScale;
    scale = baseFit * zoom;
  }
  const scaledW = viewBox.width * scale;
  const scaledH = viewBox.height * scale;
  const align = opts?.alignOverflow ?? "center";

  const baseTx =
    align === "top-left" && scaledW > availW
      ? pad - viewBox.x * scale
      : (size.width - scaledW) / 2 - viewBox.x * scale;
  const baseTy =
    (align === "top-center" || align === "top-left") && scaledH > availH
      ? pad - viewBox.y * scale
      : (size.height - scaledH) / 2 - viewBox.y * scale;

  const tx = baseTx + (opts?.panX ?? 0);
  const ty = baseTy + (opts?.panY ?? 0);
  return { scale, fitScale, tx, ty };
}

/**
 * Draws a parsed `SvgDocument` onto a native `nsh` `CanvasRenderingContext2D` using `Path2D`.
 * Declarative `data-flow` particles and `data-anim="pulse|spin|float"` bind directly to `opts.phase`
 * (`AnimatedValue`), executing 100% natively on GPUI's compositor thread with zero JS frame loops.
 */
export function drawSvgDocument(
  cx: CanvasRenderingContext2D,
  size: CanvasSize,
  doc: SvgDocument,
  palette: NordPalette,
  opts?: SvgRenderOptions,
): void {
  if (size.width <= 0 || size.height <= 0) return;
  const Ctor = opts?.Path2DCtor ?? Path2D;
  const phase = opts?.reducedMotion ? null : (opts?.phase ?? null);

  cx.clearRect(0, 0, size.width, size.height);
  cx.save();

  const { scale, tx, ty } = computeSvgViewportFit(doc.viewBox, size, opts);
  cx.translate(tx, ty);
  cx.scale(scale, scale);

  const rootStyle: InheritedStyle = {
    color: palette.textPrimary,
    fill: palette.textPrimary,
    stroke: "none",
    strokeWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    miterLimit: 4,
    dash: null,
    dashOffset: 0,
    fillOpacity: 1,
    strokeOpacity: 1,
    opacity: 1,
    fillRule: "nonzero",
    fontSize: 13,
    fontWeight: "500",
    fontStyle: "normal",
    fontFamily: FONT_SANS,
    textAnchor: "start",
    dominantBaseline: "alphabetic",
  };

  const drawNode = (node: SvgNode, parentStyle: InheritedStyle) => {
    if (
      node.tag === "defs" ||
      node.tag === "style" ||
      node.tag === "title" ||
      node.tag === "desc" ||
      node.tag === "metadata"
    ) {
      return;
    }

    const merged = collectMergedProps(node, doc.cssRules);
    const st = deriveStyle(merged, parentStyle, palette);
    if (!st) return;

    const matrix = parseSvgTransform(merged.transform);
    const animKind = (merged["data-anim"] ?? "").trim().toLowerCase() as SvgAnimKind | "";
    const bounds = estimateNodeBounds(node);

    cx.save();
    if (matrix) {
      cx.transform(matrix[0], matrix[1], matrix[2], matrix[3], matrix[4], matrix[5]);
    }

    let animAlpha: CanvasNumber = st.opacity;
    if (phase && animKind) {
      if (animKind === "pulse") {
        const pulse = phase.interpolate({
          inputRange: [0, 0.5, 1],
          outputRange: [0.42 * st.opacity, st.opacity, 0.42 * st.opacity],
        });
        animAlpha = pulse;
      } else if (animKind === "float") {
        const amp = parseNumber(merged["data-anim-amp"], 4);
        const dy = phase.interpolate({
          inputRange: [0, 0.25, 0.5, 0.75, 1],
          outputRange: [0, -amp, 0, amp, 0],
        });
        cx.translate(0, dy);
      } else if (animKind === "spin") {
        const ox = bounds ? (bounds.minX + bounds.maxX) / 2 : 0;
        const oy = bounds ? (bounds.minY + bounds.maxY) / 2 : 0;
        const angle = phase.interpolate({
          inputRange: [0, 1],
          outputRange: [0, Math.PI * 2],
        });
        cx.translate(ox, oy);
        cx.rotate(angle);
        cx.translate(-ox, -oy);
      }
    }

    if (node.tag === "svg" || node.tag === "g" || node.tag === "a") {
      if (typeof animAlpha !== "number" || animAlpha < 1) {
        cx.globalAlpha = animAlpha;
      }
      for (const child of node.children) {
        drawNode(child, st);
      }
      cx.restore();
      return;
    }

    if (node.tag === "text") {
      const fillPaint = buildPaint(st.fill, cx, doc, palette, st.color, bounds, "color");
      if (fillPaint) {
        const weight = st.fontWeight || "500";
        const italic = st.fontStyle === "italic" ? "italic " : "";
        cx.font = `${italic}${weight} ${st.fontSize}px ${mapFontFamily(st.fontFamily)}`;
        cx.textAlign =
          st.textAnchor === "middle" ? "center" : st.textAnchor === "end" ? "right" : "left";
        cx.textBaseline = st.dominantBaseline;
        cx.fillStyle = fillPaint;
        const alpha: CanvasNumber =
          typeof animAlpha === "number" ? animAlpha * st.fillOpacity : animAlpha;
        cx.globalAlpha = alpha;

        const baseX = parseNumber(merged.x, 0);
        const baseY = parseNumber(merged.y, 0);
        const tspans = node.children.filter((c) => c.tag === "tspan");
        if (tspans.length > 0) {
          let curY = baseY;
          for (const ts of tspans) {
            const txPos = ts.attrs.x !== undefined ? parseNumber(ts.attrs.x, baseX) : baseX;
            const dy = ts.attrs.dy ? parseNumber(ts.attrs.dy, 0) : 0;
            curY =
              ts.attrs.y !== undefined
                ? parseNumber(ts.attrs.y, curY)
                : curY + (ts.attrs.dy?.endsWith("em") ? dy * st.fontSize : dy);
            const content = ts.text.trim();
            if (content) cx.fillText(content, txPos, curY);
          }
        } else {
          const rawContent = node.text.trim();
          if (rawContent) {
            if (rawContent.includes("\n")) {
              const lines = rawContent.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
              const lineH = st.fontSize * 1.35;
              const startY =
                st.dominantBaseline === "middle"
                  ? baseY - ((lines.length - 1) * lineH) / 2
                  : baseY;
              for (let idx = 0; idx < lines.length; idx++) {
                cx.fillText(lines[idx]!, baseX, startY + idx * lineH);
              }
            } else {
              cx.fillText(rawContent, baseX, baseY);
            }
          }
        }
      }
      cx.restore();
      return;
    }

    // Invisible flow-only path (`data-flow` with `stroke="none"` and `fill="none"`) skips static stroke
    const path = buildShapePath(node, Ctor);
    if (path) {
      const fillPaint = buildPaint(st.fill, cx, doc, palette, st.color, bounds, "fill");
      if (fillPaint) {
        cx.fillStyle = fillPaint;
        cx.globalAlpha = typeof animAlpha === "number" ? animAlpha * st.fillOpacity : animAlpha;
        cx.fill(path, st.fillRule);
      }

      const strokePaint = buildPaint(st.stroke, cx, doc, palette, st.color, bounds, "stroke");
      if (strokePaint && st.strokeWidth > 0) {
        cx.strokeStyle = strokePaint;
        cx.lineWidth = st.strokeWidth;
        cx.lineCap = st.lineCap;
        cx.lineJoin = st.lineJoin;
        cx.miterLimit = st.miterLimit;
        cx.setLineDash(st.dash ?? []);
        cx.lineDashOffset = st.dashOffset;
        cx.globalAlpha = typeof animAlpha === "number" ? animAlpha * st.strokeOpacity : animAlpha;
        cx.stroke(path);
      }
    }

    cx.restore();
  };

  drawNode(doc.root, rootStyle);

  // Render GPU-thread flow particles along all `data-flow` routes
  if (doc.flowPaths.length > 0) {
    for (const fp of doc.flowPaths) {
      const dotColor =
        resolveSvgColor(fp.color, palette, palette.accent) ?? palette.accent;
      for (let k = 0; k < fp.count; k++) {
        const offset = k / fp.count;
        let px: CanvasNumber;
        let py: CanvasNumber;
        if (phase) {
          const tNode: AnimatedNode = phase.add(offset).mod(1);
          px = tNode.interpolate({
            inputRange: [...fp.fractions],
            outputRange: [...fp.xs],
          });
          py = tNode.interpolate({
            inputRange: [...fp.fractions],
            outputRange: [...fp.ys],
          });
        } else {
          // Static deterministic preview when reducedMotion is active
          const idx = Math.min(
            fp.points.length - 1,
            Math.max(0, Math.floor(((offset + 0.35) % 1) * (fp.points.length - 1))),
          );
          px = fp.points[idx]!.x;
          py = fp.points[idx]!.y;
        }
        // Soft outer halo
        cx.save();
        cx.fillStyle = dotColor;
        cx.globalAlpha = 0.24;
        cx.beginPath();
        cx.arc(px, py, fp.radius * 2.0, 0, Math.PI * 2);
        cx.fill();
        // Crisp glowing core
        cx.globalAlpha = 0.96;
        cx.beginPath();
        cx.arc(px, py, fp.radius, 0, Math.PI * 2);
        cx.fill();
        cx.restore();
      }
    }
  }

  cx.restore();
}
