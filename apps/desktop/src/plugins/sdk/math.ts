/**
 * Math label helpers for self-drawn plugins. `host.math.typeset()` returns a `PluginMathLayout`
 * (RaTeX vector paths from the patched nsh-base, CJK glyph runs for the platform text engine);
 * these helpers put it on a `<Canvas>` / into an SVG export, and degrade to readable plain text
 * when the native bridge is absent (dev runtime) so plugins never need two code paths.
 */
import { Path2D, type CanvasRenderingContext2D } from "nsh";
import type { PluginMathLayout } from "../../../../../packages/shared/src/plugin-protocol";

export const MATH_FALLBACK_TEXT_FONT = "Microsoft YaHei UI, PingFang SC, Noto Sans SC, Microsoft YaHei, sans-serif";

const SYMBOLS: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", theta: "θ", lambda: "λ", mu: "μ",
  pi: "π", rho: "ρ", sigma: "σ", tau: "τ", phi: "φ", omega: "ω", Delta: "Δ", Omega: "Ω",
  cdot: "·", times: "×", div: "÷", pm: "±", le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠",
  approx: "≈", infty: "∞", angle: "∠", triangle: "△", perp: "⊥", parallel: "∥", circ: "°", degree: "°",
  sum: "Σ", int: "∫", to: "→", rightarrow: "→", in: "∈",
};
const SUPERSCRIPTS: Record<string, string> = { "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹", "+": "⁺", "-": "⁻", n: "ⁿ" };
const SUBSCRIPTS: Record<string, string> = { "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄", "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉", "+": "₊", "-": "₋" };

/** Best-effort TeX → readable Unicode text (fallback only; never a TeX renderer). */
export function texToPlainText(tex: string): string {
  let s = tex.trim();
  for (let i = 0; i < 4; i++) {
    s = s
      .replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "($1)/($2)")
      .replace(/\\sqrt\s*\{([^{}]*)\}/g, "√($1)")
      .replace(/\\(?:text|mathrm|mathbf|mathit|operatorname)\s*\{([^{}]*)\}/g, "$1")
      .replace(/\\overline\s*\{([^{}]*)\}/g, "$1̅")
      .replace(/\\left|\\right/g, "");
  }
  s = s
    .replace(/\\([A-Za-z]+) ?/g, (m, name: string) => SYMBOLS[name] ?? (name.length === 1 ? name : ""))
    .replace(/\^\{([^{}]*)\}|\^(.)/g, (m, g1?: string, g2?: string) => {
      const t = g1 ?? g2 ?? "";
      return [...t].every((c) => SUPERSCRIPTS[c]) ? [...t].map((c) => SUPERSCRIPTS[c]).join("") : `^(${t})`;
    })
    .replace(/_\{([^{}]*)\}|_(.)/g, (m, g1?: string, g2?: string) => {
      const t = g1 ?? g2 ?? "";
      return [...t].every((c) => SUBSCRIPTS[c]) ? [...t].map((c) => SUBSCRIPTS[c]).join("") : `_(${t})`;
    })
    .replace(/[{}]/g, "")
    .replace(/\\[,;:! ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s.replace(/\(([A-Za-z0-9.]+)\)\/\(([A-Za-z0-9.]+)\)/g, "$1/$2");
}

/**
 * Draws a typeset formula with its baseline-left corner at (`x`, `baselineY`).
 * `color` paints items whose own color is `null` (currentColor) and CJK runs.
 */
export function drawMathLayout(cx: CanvasRenderingContext2D, layout: PluginMathLayout, x: number, baselineY: number, color: string): void {
  cx.save();
  cx.translate(x, baselineY - layout.height);
  for (const item of layout.items) {
    const path = new Path2D(item.d);
    if ("stroke" in item) {
      cx.strokeStyle = item.stroke ?? color;
      cx.lineWidth = item.lineWidth ?? 1;
      cx.stroke(path);
    } else {
      cx.fillStyle = item.fill ?? color;
      cx.fill(path);
    }
  }
  cx.textAlign = "left";
  cx.textBaseline = "alphabetic";
  for (const run of layout.texts) {
    cx.fillStyle = run.color ?? color;
    cx.font = `${run.fontSize}px ${layout.fontFamily ?? MATH_FALLBACK_TEXT_FONT}`;
    cx.fillText(run.text, run.x, run.y);
  }
  cx.restore();
}

/** Fallback when `host.math.typeset` resolved `null`: draws `texToPlainText(tex)`. Returns its width. */
export function drawMathFallback(cx: CanvasRenderingContext2D, tex: string, x: number, baselineY: number, fontSize: number, color: string, fontFamily?: string): number {
  const text = texToPlainText(tex);
  cx.save();
  cx.fillStyle = color;
  cx.textAlign = "left";
  cx.textBaseline = "alphabetic";
  cx.font = `italic ${fontSize}px ${fontFamily ?? MATH_FALLBACK_TEXT_FONT}`;
  cx.fillText(text, x, baselineY);
  const w = cx.measureText(text).width;
  cx.restore();
  return w;
}

function escapeXml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c] ?? c);
}

/** SVG `<g>` fragment of a formula with its baseline-left corner at (`x`, `baselineY`). */
export function mathLayoutToSvgGroup(layout: PluginMathLayout, x: number, baselineY: number, color: string): string {
  const parts: string[] = [];
  for (const item of layout.items) {
    if ("stroke" in item) {
      parts.push(`<path d="${escapeXml(item.d)}" fill="none" stroke="${escapeXml(item.stroke ?? color)}" stroke-width="${item.lineWidth ?? 1}"/>`);
    } else {
      parts.push(`<path d="${escapeXml(item.d)}" fill="${escapeXml(item.fill ?? color)}"/>`);
    }
  }
  for (const run of layout.texts) {
    parts.push(
      `<text x="${run.x}" y="${run.y}" font-size="${run.fontSize}" font-family="${escapeXml(layout.fontFamily ?? MATH_FALLBACK_TEXT_FONT)}" fill="${escapeXml(run.color ?? color)}">${escapeXml(run.text)}</text>`,
    );
  }
  return `<g transform="translate(${x} ${baselineY - layout.height})">${parts.join("")}</g>`;
}

/** SVG `<text>` fallback for a formula (dev runtime). */
export function mathFallbackToSvg(tex: string, x: number, baselineY: number, fontSize: number, color: string): string {
  return `<text x="${x}" y="${baselineY}" font-size="${fontSize}" font-style="italic" font-family="${escapeXml(MATH_FALLBACK_TEXT_FONT)}" fill="${escapeXml(color)}">${escapeXml(texToPlainText(tex))}</text>`;
}

export { escapeXml };
