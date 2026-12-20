import { z } from "zod";

export const SCRATCHPAD_GRID_SIZE = 8;

export const ScratchpadNodeShapeSchema = z.enum([
  "rect",
  "diamond",
  "pill",
  "frame",
  "text",
]);
export type ScratchpadNodeShape = z.infer<typeof ScratchpadNodeShapeSchema>;

export const ScratchpadToneSchema = z.enum([
  "neutral",
  "accent",
  "info",
  "success",
  "warning",
  "danger",
  "purple",
]);
export type ScratchpadTone = z.infer<typeof ScratchpadToneSchema>;

export const ScratchpadAnchorSchema = z.enum([
  "auto",
  "top",
  "right",
  "bottom",
  "left",
]);
export type ScratchpadAnchor = z.infer<typeof ScratchpadAnchorSchema>;

export const ScratchpadArrowStyleSchema = z.enum(["end", "both", "none"]);
export type ScratchpadArrowStyle = z.infer<typeof ScratchpadArrowStyleSchema>;

export const ScratchpadLineStyleSchema = z.enum(["solid", "dashed"]);
export type ScratchpadLineStyle = z.infer<typeof ScratchpadLineStyleSchema>;

export const ScratchpadNodeSchema = z.object({
  id: z.string().min(1).max(120),
  shape: ScratchpadNodeShapeSchema.default("rect"),
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().min(24).max(2400).optional(),
  height: z.number().finite().min(20).max(2400).optional(),
  label: z.string().max(400).default(""),
  sublabel: z.string().max(400).optional(),
  tone: ScratchpadToneSchema.optional(),
  fontSize: z.number().finite().min(10).max(32).optional(),
});
export type ScratchpadNodeInput = z.input<typeof ScratchpadNodeSchema>;

export interface ScratchpadNode {
  id: string;
  shape: ScratchpadNodeShape;
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
  sublabel?: string;
  tone: ScratchpadTone;
  fontSize: number;
}

export const ScratchpadEdgeSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  from: z.string().min(1).max(120),
  to: z.string().min(1).max(120),
  fromAnchor: ScratchpadAnchorSchema.optional(),
  toAnchor: ScratchpadAnchorSchema.optional(),
  label: z.string().max(160).optional(),
  arrow: ScratchpadArrowStyleSchema.optional(),
  lineStyle: ScratchpadLineStyleSchema.optional(),
  tone: ScratchpadToneSchema.optional(),
});
export type ScratchpadEdgeInput = z.input<typeof ScratchpadEdgeSchema>;

export interface ScratchpadEdge {
  id: string;
  from: string;
  to: string;
  fromAnchor: ScratchpadAnchor;
  toAnchor: ScratchpadAnchor;
  label?: string;
  arrow: ScratchpadArrowStyle;
  lineStyle: ScratchpadLineStyle;
  tone: ScratchpadTone;
}

export const ScratchpadSceneSchema = z.object({
  title: z.string().max(140).optional(),
  nodes: z.array(ScratchpadNodeSchema).max(200),
  edges: z.array(ScratchpadEdgeSchema).max(400).default([]),
});
export type ScratchpadSceneInput = z.input<typeof ScratchpadSceneSchema>;

export interface ScratchpadScene {
  title?: string;
  nodes: ScratchpadNode[];
  edges: ScratchpadEdge[];
}

export const ScratchpadViewportSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  zoom: z.number().finite().min(0.1).max(10),
});
export type ScratchpadViewport = z.infer<typeof ScratchpadViewportSchema>;

export interface ScratchpadRecord {
  id: string;
  title: string;
  nodes: ScratchpadNode[];
  edges: ScratchpadEdge[];
  viewport?: ScratchpadViewport;
  source?: "anna" | "worker" | "user";
  sourceLabel?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ScratchpadSummaryDTO {
  id: string;
  title: string;
  nodeCount: number;
  edgeCount: number;
  source?: "anna" | "worker" | "user";
  sourceLabel?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ScratchpadPushPayload {
  id?: string;
  scene: ScratchpadScene;
  viewport?: ScratchpadViewport;
  source: "anna" | "worker" | "user";
  sourceLabel?: string;
  pushedAt: number;
  createdAt?: number;
  updatedAt?: number;
}

export function snapToGrid(value: number, gridSize = SCRATCHPAD_GRID_SIZE): number {
  if (!Number.isFinite(value)) return 0;
  const snapped = Math.round(value / gridSize) * gridSize;
  return snapped === 0 ? 0 : snapped;
}

/**
 * Estimates visual width of a single Unicode code point in pixels at `fontSize`.
 * CJK / full-width glyphs are treated as double-width (~1.04em) to guarantee zero text clipping.
 */
export function estimateCharWidth(codePoint: number, fontSize: number): number {
  // CJK Unified Ideographs, Hiragana, Katakana, Hangul, Fullwidth forms, CJK punctuation
  if (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    codePoint >= 0x20000
  ) {
    return fontSize * 1.05;
  }
  if (codePoint === 0x20) return fontSize * 0.32;
  // Wide ASCII glyphs (W, M, @, %)
  if (codePoint === 0x57 || codePoint === 0x4d || codePoint === 0x40 || codePoint === 0x25) {
    return fontSize * 0.84;
  }
  // Narrow glyphs (i, l, I, 1, ., :, |, !, ', `, t, r, f, j)
  if (
    codePoint === 0x69 ||
    codePoint === 0x6c ||
    codePoint === 0x49 ||
    codePoint === 0x2e ||
    codePoint === 0x3a ||
    codePoint === 0x7c ||
    codePoint === 0x21 ||
    codePoint === 0x27 ||
    codePoint === 0x60 ||
    codePoint === 0x6a
  ) {
    return fontSize * 0.36;
  }
  // Uppercase Latin
  if (codePoint >= 0x41 && codePoint <= 0x5a) {
    return fontSize * 0.68;
  }
  return fontSize * 0.6;
}

export function estimateTextWidth(text: string, fontSize: number): number {
  let maxLineWidth = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    let w = 0;
    for (const ch of rawLine) {
      w += estimateCharWidth(ch.codePointAt(0) ?? 0x41, fontSize);
    }
    if (w > maxLineWidth) maxLineWidth = w;
  }
  return Math.ceil(maxLineWidth);
}

/**
 * Wraps text into lines that fit comfortably within `maxWidth` px (handles CJK + Latin words).
 */
export function wrapTextLines(text: string, maxWidth: number, fontSize: number): string[] {
  const safeMax = Math.max(fontSize * 2, maxWidth);
  const paragraphs = text.split(/\r?\n/);
  const result: string[] = [];

  for (const para of paragraphs) {
    if (para.length === 0) {
      result.push("");
      continue;
    }
    let current = "";
    let currentW = 0;
    // Tokenize into whitespace-delimited words, CJK single chars, and spaces
    const tokens = para.match(/[\u2E80-\u9FFF\uAC00-\uD7AF\uFF00-\uFFEF]|\s+|[^\s\u2E80-\u9FFF\uAC00-\uD7AF\uFF00-\uFFEF]+/g) ?? [para];

    for (const token of tokens) {
      const tokenW = estimateTextWidth(token, fontSize);
      if (current.length === 0) {
        if (tokenW <= safeMax) {
          current = token.trimStart();
          currentW = estimateTextWidth(current, fontSize);
        } else {
          // Break overlong single word by character
          for (const ch of token) {
            const cw = estimateCharWidth(ch.codePointAt(0) ?? 0x41, fontSize);
            if (currentW + cw > safeMax && current.length > 0) {
              result.push(current.trimEnd());
              current = ch;
              currentW = cw;
            } else {
              current += ch;
              currentW += cw;
            }
          }
        }
      } else if (currentW + tokenW <= safeMax) {
        current += token;
        currentW += tokenW;
      } else {
        result.push(current.trimEnd());
        const nextTok = token.trimStart();
        if (estimateTextWidth(nextTok, fontSize) <= safeMax) {
          current = nextTok;
          currentW = estimateTextWidth(current, fontSize);
        } else {
          current = "";
          currentW = 0;
          for (const ch of nextTok) {
            const cw = estimateCharWidth(ch.codePointAt(0) ?? 0x41, fontSize);
            if (currentW + cw > safeMax && current.length > 0) {
              result.push(current.trimEnd());
              current = ch;
              currentW = cw;
            } else {
              current += ch;
              currentW += cw;
            }
          }
        }
      }
    }
    if (current.length > 0) {
      result.push(current.trimEnd());
    }
  }

  return result.length > 0 ? result : [""];
}

/**
 * Computes the safe minimum width & height so `label` and `sublabel` never clip or overflow the shape.
 */
export function computeMinimumNodeSize(
  shape: ScratchpadNodeShape,
  label: string,
  sublabel?: string,
  fontSize = 13,
): { width: number; height: number } {
  const cleanLabel = label.trim();
  const cleanSub = sublabel?.trim() ?? "";
  const subFontSize = Math.max(10, fontSize - 2);
  const labelW = cleanLabel ? estimateTextWidth(cleanLabel, fontSize) : fontSize * 3;
  const subW = cleanSub ? estimateTextWidth(cleanSub, subFontSize) : 0;

  if (shape === "frame") {
    const headerW = Math.max(labelW + 40, 180);
    return {
      width: snapToGrid(Math.ceil(headerW)),
      height: 120,
    };
  }

  if (shape === "text") {
    const maxLineW = Math.max(labelW, subW);
    const lines = cleanLabel ? cleanLabel.split(/\r?\n/).length : 1;
    const subLines = cleanSub ? cleanSub.split(/\r?\n/).length : 0;
    const h = lines * (fontSize * 1.4) + (subLines > 0 ? subLines * (subFontSize * 1.35) + 4 : 0) + 12;
    return {
      width: snapToGrid(Math.max(48, Math.ceil(maxLineW + 16))),
      height: snapToGrid(Math.max(28, Math.ceil(h))),
    };
  }

  // Wrap cap for comfortable readable pills/rects/diamonds when labels are long
  const preferredMaxTextW = shape === "diamond" ? 180 : 240;
  const labelLines = cleanLabel ? wrapTextLines(cleanLabel, preferredMaxTextW, fontSize) : [""];
  const subLines = cleanSub ? wrapTextLines(cleanSub, preferredMaxTextW, subFontSize) : [];
  const maxContentW = Math.max(
    ...labelLines.map((l) => estimateTextWidth(l, fontSize)),
    ...(subLines.length > 0 ? subLines.map((l) => estimateTextWidth(l, subFontSize)) : [0]),
  );
  const contentH =
    labelLines.length * Math.ceil(fontSize * 1.38) +
    (subLines.length > 0 ? 4 + subLines.length * Math.ceil(subFontSize * 1.35) : 0);

  if (shape === "diamond") {
    // Inscribed box inside a diamond is at most 0.5w x 0.5h (or 0.62w x 0.62h with safe corners).
    const minW = Math.max(128, Math.ceil((maxContentW + 28) * 1.58));
    const minH = Math.max(76, Math.ceil((contentH + 20) * 1.65));
    return {
      width: snapToGrid(minW),
      height: snapToGrid(minH),
    };
  }

  if (shape === "pill") {
    const minH = Math.max(40, Math.ceil(contentH + 20));
    const minW = Math.max(104, Math.ceil(maxContentW + minH * 0.8 + 28));
    return {
      width: snapToGrid(minW),
      height: snapToGrid(minH),
    };
  }

  // Rounded rectangle (default component / service node)
  const minW = Math.max(112, Math.ceil(maxContentW + 32));
  const minH = Math.max(48, Math.ceil(contentH + 22));
  return {
    width: snapToGrid(minW),
    height: snapToGrid(minH),
  };
}

const FRAME_PAD_TOP = 40;
const FRAME_PAD_SIDE = 24;
const FRAME_PAD_BOTTOM = 24;

function snapFloor(value: number, gridSize = SCRATCHPAD_GRID_SIZE): number {
  if (!Number.isFinite(value)) return 0;
  const snapped = Math.floor(value / gridSize) * gridSize;
  return snapped === 0 ? 0 : snapped;
}

function snapCeil(value: number, gridSize = SCRATCHPAD_GRID_SIZE): number {
  if (!Number.isFinite(value)) return 0;
  const snapped = Math.ceil(value / gridSize) * gridSize;
  return snapped === 0 ? 0 : snapped;
}

/**
 * Normalizes an incoming scene (from an Agent or user):
 * 1. First normalizes all non-frame nodes (8px grid snap + zero text overflow expansion).
 * 2. Then expands each `frame` bounding box so every child whose original position sat inside
 *    that frame remains strictly enclosed with generous padding (top >= 40px, sides/bottom >= 24px).
 * 3. Orders frames behind regular nodes (painter's order) and drops dangling/self-loop edges.
 */
export function normalizeScratchpadScene(input: ScratchpadSceneInput): ScratchpadScene {
  const seenNodeIds = new Set<string>();
  const rawRects = new Map<string, { x: number; y: number; width: number; height: number }>();
  const normalizedNodes: ScratchpadNode[] = [];

  for (let i = 0; i < input.nodes.length; i++) {
    const raw = input.nodes[i]!;
    const id = raw.id.trim() || `n_${i + 1}`;
    if (seenNodeIds.has(id)) continue;
    seenNodeIds.add(id);

    const shape: ScratchpadNodeShape = raw.shape ?? "rect";
    const fontSize = raw.fontSize ?? (shape === "frame" ? 12 : 14);
    const label = raw.label ?? "";
    const sublabel = raw.sublabel?.trim() ? raw.sublabel.trim() : undefined;
    const minSize = computeMinimumNodeSize(shape, label, sublabel, fontSize);

    const rawW = typeof raw.width === "number" && Number.isFinite(raw.width) ? raw.width : minSize.width;
    const rawH = typeof raw.height === "number" && Number.isFinite(raw.height) ? raw.height : minSize.height;
    rawRects.set(id, { x: raw.x, y: raw.y, width: rawW, height: rawH });

    const width = Math.max(minSize.width, snapToGrid(rawW));
    const height = Math.max(minSize.height, snapToGrid(rawH));

    // If auto-expansion grew the box around an agent-placed node, keep its center roughly aligned on grid
    const deltaW = width - rawW;
    const deltaH = height - rawH;
    const x = snapToGrid(shape === "frame" ? raw.x : raw.x - (deltaW > 0 ? deltaW / 2 : 0));
    const y = snapToGrid(shape === "frame" ? raw.y : raw.y - (deltaH > 0 ? deltaH / 2 : 0));

    normalizedNodes.push({
      id,
      shape,
      x,
      y,
      width,
      height,
      label,
      ...(sublabel ? { sublabel } : {}),
      tone: raw.tone ?? "neutral",
      fontSize,
    });
  }

  // Phase 2: Auto-expand frames (innermost/smallest first) to strictly enclose all contained children
  const frameNodes = normalizedNodes
    .filter((n) => n.shape === "frame")
    .sort((a, b) => a.width * a.height - b.width * b.height);

  for (const frame of frameNodes) {
    const rawFrame = rawRects.get(frame.id);
    if (!rawFrame) continue;
    const tol = 4;
    let minChildX = Infinity;
    let minChildY = Infinity;
    let maxChildX = -Infinity;
    let maxChildY = -Infinity;

    for (const candidate of normalizedNodes) {
      if (candidate.id === frame.id) continue;
      const rawChild = rawRects.get(candidate.id);
      if (!rawChild) continue;
      // For nested frames, only consider strictly smaller frames
      if (candidate.shape === "frame" && rawChild.width * rawChild.height >= rawFrame.width * rawFrame.height) {
        continue;
      }
      const cx = rawChild.x + rawChild.width / 2;
      const cy = rawChild.y + rawChild.height / 2;
      const insideRawFrame =
        cx >= rawFrame.x - tol &&
        cx <= rawFrame.x + rawFrame.width + tol &&
        cy >= rawFrame.y - tol &&
        cy <= rawFrame.y + rawFrame.height + tol;
      if (!insideRawFrame) continue;

      if (candidate.x < minChildX) minChildX = candidate.x;
      if (candidate.y < minChildY) minChildY = candidate.y;
      if (candidate.x + candidate.width > maxChildX) maxChildX = candidate.x + candidate.width;
      if (candidate.y + candidate.height > maxChildY) maxChildY = candidate.y + candidate.height;
    }

    if (Number.isFinite(minChildX)) {
      const reqLeft = Math.min(frame.x, snapFloor(minChildX - FRAME_PAD_SIDE));
      const reqTop = Math.min(frame.y, snapFloor(minChildY - FRAME_PAD_TOP));
      const reqRight = Math.max(frame.x + frame.width, snapCeil(maxChildX + FRAME_PAD_SIDE));
      const reqBottom = Math.max(frame.y + frame.height, snapCeil(maxChildY + FRAME_PAD_BOTTOM));
      const minSize = computeMinimumNodeSize("frame", frame.label, frame.sublabel, frame.fontSize);
      frame.x = reqLeft;
      frame.y = reqTop;
      frame.width = Math.max(minSize.width, reqRight - reqLeft);
      frame.height = Math.max(minSize.height, reqBottom - reqTop);
    }
  }

  // Painter's order: frames in back (larger frames behind smaller frames), regular nodes in front
  const frames = normalizedNodes
    .filter((n) => n.shape === "frame")
    .sort((a, b) => b.width * b.height - a.width * a.height);
  const foreground = normalizedNodes.filter((n) => n.shape !== "frame");

  const seenEdgeIds = new Set<string>();
  const normalizedEdges: ScratchpadEdge[] = [];
  const rawEdges = input.edges ?? [];
  for (let i = 0; i < rawEdges.length; i++) {
    const raw = rawEdges[i]!;
    if (!seenNodeIds.has(raw.from) || !seenNodeIds.has(raw.to) || raw.from === raw.to) {
      continue;
    }
    let id = raw.id?.trim() || `e_${i + 1}`;
    while (seenEdgeIds.has(id)) {
      id = `${id}_${i + 1}`;
    }
    seenEdgeIds.add(id);

    const label = raw.label?.trim() ? raw.label.trim() : undefined;
    normalizedEdges.push({
      id,
      from: raw.from,
      to: raw.to,
      fromAnchor: raw.fromAnchor ?? "auto",
      toAnchor: raw.toAnchor ?? "auto",
      ...(label ? { label } : {}),
      arrow: raw.arrow ?? "end",
      lineStyle: raw.lineStyle ?? "solid",
      tone: raw.tone ?? "neutral",
    });
  }

  const title = input.title?.trim() ? input.title.trim() : undefined;
  return {
    ...(title ? { title } : {}),
    nodes: [...frames, ...foreground],
    edges: normalizedEdges,
  };
}
