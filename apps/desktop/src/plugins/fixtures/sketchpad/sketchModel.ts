/**
 * Pure model of the Sketch Pad example plugin (no nsh imports → unit-testable):
 * points in world units (y up), a view transform, shoelace area, hit-testing and SVG export.
 */
import type { PluginJsonValue, PluginSidechatSelectionItem } from "../../sdk/types";

export interface SketchPoint {
  id: string;
  label: string;
  x: number;
  y: number;
}

export interface SketchView {
  /** Pan in screen points from the panel center. */
  panX: number;
  panY: number;
  /** Zoom factor (1 = 40 pt per unit). */
  zoom: number;
}

export interface SketchState {
  points: SketchPoint[];
  view: SketchView;
  selectedId: string | null;
  nextSeq: number;
}

export const UNIT_PX = 40;
export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 6;
export const HIT_RADIUS = 9;

export function emptySketch(): SketchState {
  return { points: [], view: { panX: 0, panY: 0, zoom: 1 }, selectedId: null, nextSeq: 0 };
}

export function labelForSeq(seq: number): string {
  const letter = String.fromCharCode(65 + (seq % 26));
  const round = Math.floor(seq / 26);
  return round === 0 ? letter : `${letter}${round}`;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function worldToScreen(view: SketchView, size: { width: number; height: number }, p: { x: number; y: number }) {
  const k = UNIT_PX * view.zoom;
  return { x: size.width / 2 + view.panX + p.x * k, y: size.height / 2 + view.panY - p.y * k };
}

export function screenToWorld(view: SketchView, size: { width: number; height: number }, s: { x: number; y: number }) {
  const k = UNIT_PX * view.zoom;
  return { x: (s.x - size.width / 2 - view.panX) / k, y: -(s.y - size.height / 2 - view.panY) / k };
}

export function hitTest(state: SketchState, size: { width: number; height: number }, s: { x: number; y: number }): SketchPoint | null {
  let best: SketchPoint | null = null;
  let bestD = HIT_RADIUS;
  for (const p of state.points) {
    const sp = worldToScreen(state.view, size, p);
    const d = Math.hypot(sp.x - s.x, sp.y - s.y);
    if (d <= bestD) {
      best = p;
      bestD = d;
    }
  }
  return best;
}

export function addPoint(state: SketchState, x: number, y: number, label?: string): { state: SketchState; point: SketchPoint } {
  const point: SketchPoint = {
    id: `p${state.nextSeq}`,
    label: (label ?? "").trim().slice(0, 8) || labelForSeq(state.nextSeq),
    x: round2(x),
    y: round2(y),
  };
  return { state: { ...state, points: [...state.points, point], selectedId: point.id, nextSeq: state.nextSeq + 1 }, point };
}

export function movePoint(state: SketchState, id: string, x: number, y: number): SketchState {
  return { ...state, points: state.points.map((p) => (p.id === id ? { ...p, x: round2(x), y: round2(y) } : p)) };
}

export function removePoints(state: SketchState, ids: readonly string[]): SketchState {
  const drop = new Set(ids);
  return {
    ...state,
    points: state.points.filter((p) => !drop.has(p.id)),
    selectedId: state.selectedId && drop.has(state.selectedId) ? null : state.selectedId,
  };
}

export function zoomAt(state: SketchState, size: { width: number; height: number }, anchor: { x: number; y: number }, factor: number): SketchState {
  const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, state.view.zoom * factor));
  const world = screenToWorld(state.view, size, anchor);
  const k = UNIT_PX * zoom;
  // keep the world point under the cursor fixed
  const panX = anchor.x - size.width / 2 - world.x * k;
  const panY = anchor.y - size.height / 2 + world.y * k;
  return { ...state, view: { panX, panY, zoom } };
}

/** Signed shoelace area (absolute value returned) in square units; 0 for < 3 points. */
export function polygonArea(points: readonly SketchPoint[]): number {
  if (points.length < 3) return 0;
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

export function perimeter(points: readonly SketchPoint[]): number {
  if (points.length < 2) return 0;
  let s = 0;
  const closed = points.length >= 3;
  for (let i = 0; i < points.length - (closed ? 0 : 1); i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    s += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return s;
}

/** TeX of the live area label (exercises the RaTeX bridge incl. CJK fallback via `\text{面积}`). */
export function areaTex(points: readonly SketchPoint[]): string | null {
  if (points.length < 3) return null;
  const name = points.map((p) => p.label).join("");
  const sym = points.length === 3 ? `S_{\\triangle ${name}}` : `S_{${name}}`;
  return `\\text{面积 } ${sym} = ${polygonArea(points).toFixed(2)}`;
}

export function summarize(state: SketchState): string {
  const pts = state.points;
  if (pts.length === 0) return "Empty sketch (no points).";
  const lines = [
    `${pts.length} point(s): ${pts.map((p) => `${p.label}(${p.x}, ${p.y})`).join(", ")}.`,
  ];
  if (pts.length >= 3) {
    lines.push(`Closed polygon ${pts.map((p) => p.label).join("")}: area ${polygonArea(pts).toFixed(2)}, perimeter ${perimeter(pts).toFixed(2)}.`);
  } else if (pts.length === 2) {
    lines.push(`Segment ${pts[0].label}${pts[1].label}: length ${perimeter(pts).toFixed(2)}.`);
  }
  const sel = pts.find((p) => p.id === state.selectedId);
  if (sel) lines.push(`Selected: ${sel.label}.`);
  return lines.join("\n");
}

export function selectionItems(state: SketchState): PluginSidechatSelectionItem[] {
  const sel = state.points.find((p) => p.id === state.selectedId);
  return sel ? [{ id: sel.id, kind: "point", label: `${sel.label} (${sel.x}, ${sel.y})`, data: { x: sel.x, y: sel.y } }] : [];
}

export function serializeSketch(state: SketchState): PluginJsonValue {
  return {
    points: state.points.map((p) => ({ id: p.id, label: p.label, x: p.x, y: p.y })),
    view: { panX: round2(state.view.panX), panY: round2(state.view.panY), zoom: round2(state.view.zoom) },
    selectedId: state.selectedId,
    nextSeq: state.nextSeq,
  };
}

function num(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

/** Tolerant restore (unknown / corrupt fields fall back to defaults). */
export function deserializeSketch(raw: unknown): SketchState {
  const base = emptySketch();
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Record<string, unknown>;
  const points: SketchPoint[] = Array.isArray(r.points)
    ? r.points
        .filter((p): p is Record<string, unknown> => !!p && typeof p === "object")
        .map((p, i) => ({
          id: typeof p.id === "string" ? p.id : `p${i}`,
          label: typeof p.label === "string" ? p.label.slice(0, 8) : labelForSeq(i),
          x: num(p.x, 0),
          y: num(p.y, 0),
        }))
    : [];
  const v = (r.view && typeof r.view === "object" ? r.view : {}) as Record<string, unknown>;
  const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, num(v.zoom, 1)));
  const maxSeq = points.reduce((m, p) => Math.max(m, Number.parseInt(p.id.replace(/^p/, ""), 10) + 1 || 0), 0);
  return {
    points,
    view: { panX: num(v.panX, 0), panY: num(v.panY, 0), zoom },
    selectedId: typeof r.selectedId === "string" && points.some((p) => p.id === r.selectedId) ? r.selectedId : null,
    nextSeq: Math.max(num(r.nextSeq, 0), maxSeq, points.length),
  };
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);
}

export interface SketchSvgColors {
  background: string;
  grid: string;
  stroke: string;
  fill: string;
  point: string;
  selected: string;
  text: string;
}

/** Standalone SVG of the current view (`extra` = pre-rendered `<g>` fragments, e.g. math labels). */
export function sketchToSvg(state: SketchState, size: { width: number; height: number }, colors: SketchSvgColors, extra = ""): string {
  const w = Math.max(1, Math.round(size.width));
  const h = Math.max(1, Math.round(size.height));
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
    `<rect width="${w}" height="${h}" fill="${esc(colors.background)}"/>`,
  ];
  const sp = state.points.map((p) => ({ p, s: worldToScreen(state.view, size, p) }));
  if (sp.length >= 2) {
    const d = sp.map((q, i) => `${i === 0 ? "M" : "L"}${q.s.x.toFixed(2)} ${q.s.y.toFixed(2)}`).join(" ") + (sp.length >= 3 ? " Z" : "");
    out.push(`<path d="${d}" fill="${sp.length >= 3 ? esc(colors.fill) : "none"}" stroke="${esc(colors.stroke)}" stroke-width="2" stroke-linejoin="round"/>`);
  }
  for (const q of sp) {
    const sel = q.p.id === state.selectedId;
    out.push(`<circle cx="${q.s.x.toFixed(2)}" cy="${q.s.y.toFixed(2)}" r="${sel ? 6 : 4.5}" fill="${esc(sel ? colors.selected : colors.point)}"/>`);
    out.push(`<text x="${(q.s.x + 8).toFixed(2)}" y="${(q.s.y - 8).toFixed(2)}" font-size="13" font-family="sans-serif" fill="${esc(colors.text)}">${esc(q.p.label)}</text>`);
  }
  if (extra) out.push(extra);
  out.push("</svg>");
  return out.join("");
}
