import { parseSvgDocument, type SvgDocument } from "./svgCanvasRenderer";

// ============================================================================
// Pure Native Flowchart / Sequence / Visual-Explainer Grid Diagram Engine
// Compiles Mermaid (`flowchart`, `graph`, `sequenceDiagram`) & `flow` grid DSL
// into orthogonal-routed, theme-aware SvgDocument scenes with GPU flow particles.
// ============================================================================

export type DiagramDialect = "mermaid-flowchart" | "mermaid-sequence" | "flow-grid";
export type FlowDirection = "TD" | "TB" | "LR" | "RL" | "BT";
export type FlowNodeShape = "box" | "pill" | "diamond" | "db" | "circle";

export interface FlowNodeSpec {
  id: string;
  label: string;
  sub?: string;
  shape: FlowNodeShape;
  col?: number;
  row?: number;
  key?: boolean;
  group?: string;
}

export interface FlowEdgeSpec {
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
  key?: boolean;
  flow?: boolean;
  bidirectional?: boolean;
  noArrow?: boolean;
}

export interface FlowGroupSpec {
  id: string;
  label: string;
  nodeIds: string[];
}

export interface SequenceParticipant {
  id: string;
  label: string;
}

export interface SequenceStep {
  kind: "message" | "note";
  from: string;
  to: string;
  label: string;
  dashed?: boolean;
  flow?: boolean;
}

export interface DiagramCompileResult {
  ok: boolean;
  dialect?: DiagramDialect;
  title?: string;
  nodeCount: number;
  edgeCount: number;
  svgSource?: string;
  doc: SvgDocument | null;
  error?: string;
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function unquote(raw: string): string {
  const t = raw.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

function parseNodeToken(rawToken: string): { id: string; label?: string; shape?: FlowNodeShape } | null {
  const token = rawToken.trim();
  if (!token) return null;

  // Match shapes in order of specificity: [()], ([]), (()), {}, (), []
  const patterns: Array<{ re: RegExp; shape: FlowNodeShape }> = [
    { re: /^([A-Za-z0-9_.-]+)\[\((.+?)\)\]$/, shape: "db" },
    { re: /^([A-Za-z0-9_.-]+)\(\[(.+?)\]\)$/, shape: "pill" },
    { re: /^([A-Za-z0-9_.-]+)\(\((.+?)\)\)$/, shape: "circle" },
    { re: /^([A-Za-z0-9_.-]+)\{\{(.+?)\}\}$/, shape: "diamond" },
    { re: /^([A-Za-z0-9_.-]+)\{(.+?)\}$/, shape: "diamond" },
    { re: /^([A-Za-z0-9_.-]+)\((.+?)\)$/, shape: "pill" },
    { re: /^([A-Za-z0-9_.-]+)\[(.+?)\]$/, shape: "box" },
  ];

  for (const { re, shape } of patterns) {
    const m = re.exec(token);
    if (m) {
      return { id: m[1]!, label: unquote(m[2]!), shape };
    }
  }

  const bare = /^([A-Za-z0-9_.-]+)$/.exec(token);
  if (bare) {
    return { id: bare[1]! };
  }
  return null;
}

// ============================================================================
// 1. Mermaid Flowchart Parser (`flowchart TD/LR/RL/BT` | `graph TD/LR/RL/BT`)
// ============================================================================

interface ParsedFlowGraph {
  direction: FlowDirection;
  title?: string;
  nodes: Map<string, FlowNodeSpec>;
  edges: FlowEdgeSpec[];
  groups: FlowGroupSpec[];
}

function ensureNode(
  nodes: Map<string, FlowNodeSpec>,
  parsed: { id: string; label?: string; shape?: FlowNodeShape },
  currentGroup?: string,
): FlowNodeSpec {
  const existing = nodes.get(parsed.id);
  if (existing) {
    if (parsed.label) existing.label = parsed.label;
    if (parsed.shape) existing.shape = parsed.shape;
    if (currentGroup && !existing.group) existing.group = currentGroup;
    return existing;
  }
  const created: FlowNodeSpec = {
    id: parsed.id,
    label: parsed.label ?? parsed.id,
    shape: parsed.shape ?? "box",
    ...(currentGroup ? { group: currentGroup } : {}),
  };
  nodes.set(parsed.id, created);
  return created;
}

function splitMermaidEdgeChain(line: string): Array<
  | { kind: "node"; raw: string }
  | { kind: "op"; dashed: boolean; key: boolean; bidirectional: boolean; noArrow: boolean; label?: string }
> {
  // Matches Mermaid edge operators with optional inline label:
  //   -->|lbl|  -.->|lbl|  ==>|lbl|  <-->|lbl|  ---|lbl|
  //   -- lbl -->   -. lbl .->   == lbl ==>
  const opRe =
    /(<-->|==>|-\.->|-->|---)\s*(?:\|([^|]*)\|)?|--\s+([^-\n]+?)\s+-->|-\.\s+([^.\n]+?)\s+\.->|==\s+([^=\n]+?)\s+==>/g;

  const parts: Array<
    | { kind: "node"; raw: string }
    | { kind: "op"; dashed: boolean; key: boolean; bidirectional: boolean; noArrow: boolean; label?: string }
  > = [];

  let lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = opRe.exec(line)) !== null) {
    const before = line.slice(lastIndex, m.index).trim();
    if (before) parts.push({ kind: "node", raw: before });

    if (m[1]) {
      const op = m[1];
      parts.push({
        kind: "op",
        dashed: op === "-.->",
        key: op === "==>",
        bidirectional: op === "<-->",
        noArrow: op === "---",
        label: m[2]?.trim() || undefined,
      });
    } else if (m[3]) {
      parts.push({
        kind: "op",
        dashed: false,
        key: false,
        bidirectional: false,
        noArrow: false,
        label: m[3].trim(),
      });
    } else if (m[4]) {
      parts.push({
        kind: "op",
        dashed: true,
        key: false,
        bidirectional: false,
        noArrow: false,
        label: m[4].trim(),
      });
    } else if (m[5]) {
      parts.push({
        kind: "op",
        dashed: false,
        key: true,
        bidirectional: false,
        noArrow: false,
        label: m[5].trim(),
      });
    }
    lastIndex = opRe.lastIndex;
  }

  const tail = line.slice(lastIndex).trim();
  if (tail) parts.push({ kind: "node", raw: tail });
  return parts;
}

export function parseMermaidFlowchart(source: string): ParsedFlowGraph | null {
  const rawLines = source
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.replace(/%%.*$/, "").trim())
    .filter(Boolean);

  if (rawLines.length === 0) return null;

  let startIdx = 0;
  let title: string | undefined;
  let direction: FlowDirection = "TD";

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]!;
    const headerMatch = /^(?:flowchart|graph)\s+(TD|TB|LR|RL|BT)\b/i.exec(line);
    if (headerMatch) {
      direction = headerMatch[1]!.toUpperCase() as FlowDirection;
      startIdx = i + 1;
      break;
    }
    const titleMatch = /^title\s*:\s*(.+)$/i.exec(line);
    if (titleMatch) {
      title = unquote(titleMatch[1]!);
    }
  }

  if (startIdx === 0 && !/^(?:flowchart|graph)\b/i.test(rawLines[0]!)) {
    return null;
  }

  const nodes = new Map<string, FlowNodeSpec>();
  const edges: FlowEdgeSpec[] = [];
  const groups: FlowGroupSpec[] = [];
  const groupStack: FlowGroupSpec[] = [];

  const statements: string[] = [];
  for (let i = startIdx; i < rawLines.length; i++) {
    for (const seg of rawLines[i]!.split(";")) {
      const s = seg.trim();
      if (s) statements.push(s);
    }
  }

  for (const stmt of statements) {
    if (/^(?:classDef|class|style|linkStyle|click)\b/i.test(stmt)) {
      continue;
    }
    if (/^direction\s+(TD|TB|LR|RL|BT)\b/i.test(stmt)) {
      continue;
    }
    const subMatch = /^subgraph\s+(.+)$/i.exec(stmt);
    if (subMatch) {
      const rest = subMatch[1]!.trim();
      const bracketMatch = /^([A-Za-z0-9_.-]+)\s*\[(.+)\]$/.exec(rest);
      const id = bracketMatch ? bracketMatch[1]! : `grp_${groups.length + 1}`;
      const label = bracketMatch ? unquote(bracketMatch[2]!) : unquote(rest);
      const grp: FlowGroupSpec = { id, label, nodeIds: [] };
      groups.push(grp);
      groupStack.push(grp);
      continue;
    }
    if (/^end$/i.test(stmt)) {
      groupStack.pop();
      continue;
    }

    const activeGroup = groupStack[groupStack.length - 1];
    const chain = splitMermaidEdgeChain(stmt);
    if (chain.length === 1 && chain[0]!.kind === "node") {
      const parsed = parseNodeToken(chain[0]!.raw);
      if (parsed) {
        const node = ensureNode(nodes, parsed, activeGroup?.id);
        if (activeGroup && !activeGroup.nodeIds.includes(node.id)) {
          activeGroup.nodeIds.push(node.id);
        }
      }
      continue;
    }

    // Chained edges: node op node [op node ...]
    for (let i = 0; i + 2 < chain.length; i += 2) {
      const leftItem = chain[i];
      const opItem = chain[i + 1];
      const rightItem = chain[i + 2];
      if (leftItem?.kind !== "node" || opItem?.kind !== "op" || rightItem?.kind !== "node") {
        continue;
      }
      const leftParsed = parseNodeToken(leftItem.raw);
      const rightParsed = parseNodeToken(rightItem.raw);
      if (!leftParsed || !rightParsed) continue;
      const a = ensureNode(nodes, leftParsed, activeGroup?.id);
      const b = ensureNode(nodes, rightParsed, activeGroup?.id);
      if (activeGroup) {
        if (!activeGroup.nodeIds.includes(a.id)) activeGroup.nodeIds.push(a.id);
        if (!activeGroup.nodeIds.includes(b.id)) activeGroup.nodeIds.push(b.id);
      }
      edges.push({
        from: a.id,
        to: b.id,
        label: opItem.label,
        dashed: opItem.dashed,
        key: opItem.key,
        flow: opItem.key,
        bidirectional: opItem.bidirectional,
        noArrow: opItem.noArrow,
      });
    }
  }

  if (nodes.size === 0) return null;
  return { direction, title, nodes, edges, groups };
}

// ============================================================================
// 2. Mermaid Sequence Diagram Parser (`sequenceDiagram`)
// ============================================================================

interface ParsedSequence {
  title?: string;
  participants: SequenceParticipant[];
  steps: SequenceStep[];
}

export function parseMermaidSequence(source: string): ParsedSequence | null {
  const lines = source
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.replace(/%%.*$/, "").trim())
    .filter(Boolean);

  if (lines.length === 0 || !/^sequenceDiagram\b/i.test(lines[0]!)) return null;

  const partMap = new Map<string, SequenceParticipant>();
  const participants: SequenceParticipant[] = [];
  const steps: SequenceStep[] = [];
  let title: string | undefined;

  const ensurePart = (id: string, label?: string) => {
    const cleanId = id.trim();
    if (!cleanId) return;
    const existing = partMap.get(cleanId);
    if (existing) {
      if (label) existing.label = label;
      return;
    }
    const p: SequenceParticipant = { id: cleanId, label: label || cleanId };
    partMap.set(cleanId, p);
    participants.push(p);
  };

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!;
    const titleM = /^title\s*:\s*(.+)$/i.exec(line);
    if (titleM) {
      title = unquote(titleM[1]!);
      continue;
    }
    const partM = /^(?:participant|actor)\s+([A-Za-z0-9_.-]+)(?:\s+as\s+(.+))?$/i.exec(line);
    if (partM) {
      ensurePart(partM[1]!, partM[2] ? unquote(partM[2]) : undefined);
      continue;
    }
    const noteM = /^Note\s+(?:over|left of|right of)\s+([A-Za-z0-9_.-]+)(?:\s*,\s*([A-Za-z0-9_.-]+))?\s*:\s*(.+)$/i.exec(line);
    if (noteM) {
      const from = noteM[1]!;
      const to = noteM[2] ?? from;
      ensurePart(from);
      ensurePart(to);
      steps.push({ kind: "note", from, to, label: noteM[3]!.trim() });
      continue;
    }
    const msgM =
      /^([A-Za-z0-9_]+(?:[.-][A-Za-z0-9_]+)*)\s*(-->>|->>|-->|->|-\)|--\))\s*[+-]?\s*([A-Za-z0-9_]+(?:[.-][A-Za-z0-9_]+)*)\s*:\s*(.*)$/.exec(
        line,
      );
    if (msgM) {
      const from = msgM[1]!;
      const arrow = msgM[2]!;
      const to = msgM[3]!;
      const label = msgM[4]!.trim();
      ensurePart(from);
      ensurePart(to);
      const dashed = arrow.startsWith("--");
      steps.push({
        kind: "message",
        from,
        to,
        label,
        dashed,
        flow: !dashed,
      });
    }
  }

  if (participants.length === 0) return null;
  return { title, participants, steps };
}

// ============================================================================
// 3. Visual-Explainer Grid `flow` DSL Parser (XML `<ve-node>` + line DSL)
// ============================================================================

export function parseVisualExplainerFlow(source: string): ParsedFlowGraph | null {
  const trimmed = source.trim();
  if (!trimmed) return null;

  const nodes = new Map<string, FlowNodeSpec>();
  const edges: FlowEdgeSpec[] = [];
  const groups: FlowGroupSpec[] = [];
  let title: string | undefined;

  // Support XML-style `<ve-flow> / <ve-node> / <ve-edge>`
  if (/<ve-(?:flow|node|edge)\b/i.test(trimmed)) {
    const flowHeader = /<ve-flow\b([^>]*)>/i.exec(trimmed);
    if (flowHeader) {
      const lblM = /\blabel\s*=\s*"([^"]+)"/.exec(flowHeader[1]!);
      if (lblM) title = lblM[1];
    }

    const nodeRe = /<ve-node\b([^>]*)(?:\/>|>([\s\S]*?)<\/ve-node>)/gi;
    let m: RegExpExecArray | null;
    while ((m = nodeRe.exec(trimmed)) !== null) {
      const attrs = m[1]!;
      const body = (m[2] ?? "").replace(/<small[^>]*>([\s\S]*?)<\/small>/gi, "").replace(/<[^>]+>/g, "").trim();
      const subBodyM = /<small[^>]*>([\s\S]*?)<\/small>/i.exec(m[2] ?? "");
      const idM = /\bid\s*=\s*"([^"]+)"/.exec(attrs);
      const atM = /\bat\s*=\s*"(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)"/.exec(attrs);
      if (!idM) continue;
      const shapeM = /\bshape\s*=\s*"([^"]+)"/.exec(attrs);
      const subAttrM = /\bsub\s*=\s*"([^"]+)"/.exec(attrs);
      const rawShape = (shapeM?.[1] ?? "box").toLowerCase();
      const shape: FlowNodeShape =
        rawShape === "db" || rawShape === "diamond" || rawShape === "pill" || rawShape === "circle"
          ? rawShape
          : "box";
      nodes.set(idM[1]!, {
        id: idM[1]!,
        label: body || idM[1]!,
        sub: subAttrM?.[1] ?? subBodyM?.[1]?.trim() ?? undefined,
        shape,
        col: atM ? Number.parseFloat(atM[1]!) : undefined,
        row: atM ? Number.parseFloat(atM[2]!) : undefined,
        key: /\bkey\b/.test(attrs),
      });
    }

    const edgeRe = /<ve-edge\b([^>]*)\/?>/gi;
    while ((m = edgeRe.exec(trimmed)) !== null) {
      const attrs = m[1]!;
      const fromM = /\bfrom\s*=\s*"([^"]+)"/.exec(attrs);
      const toM = /\bto\s*=\s*"([^"]+)"/.exec(attrs);
      if (!fromM || !toM) continue;
      const lblM = /\blabel\s*=\s*"([^"]+)"/.exec(attrs);
      edges.push({
        from: fromM[1]!,
        to: toM[1]!,
        label: lblM?.[1],
        dashed: /\b(?:async|dashed)\b/.test(attrs),
        key: /\bkey\b/.test(attrs),
        flow: /\b(?:flow|key|data-s)\b/.test(attrs),
      });
    }
    return nodes.size > 0 ? { direction: "LR", title, nodes, edges, groups } : null;
  }

  // Concise line-based `flow` DSL:
  //   title: Request Pipeline
  //   node client @1,1 box "Client" | "Desktop"
  //   node db @3,1 db key "SQLite"
  //   edge client -> api "JSON-RPC" flow key
  //   edge api -.-> db "WAL write" async
  //   group "Daemon" api db
  const lines = trimmed
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.replace(/(?:\/\/|#).*$/, "").trim())
    .filter(Boolean);

  for (const line of lines) {
    const titleM = /^title\s*:\s*(.+)$/i.exec(line);
    if (titleM) {
      title = unquote(titleM[1]!);
      continue;
    }

    const groupM = /^group\s+"([^"]+)"\s+(.+)$/i.exec(line);
    if (groupM) {
      const label = groupM[1]!;
      const memberIds = groupM[2]!.trim().split(/[\s,]+/).filter(Boolean);
      groups.push({ id: `grp_${groups.length + 1}`, label, nodeIds: memberIds });
      continue;
    }

    // `node <id> [@col,row] [shape] [key] ["Label"] [| "Sub"]`
    const nodeM = /^node\s+([A-Za-z0-9_.-]+)(.*)$/i.exec(line);
    if (nodeM) {
      const id = nodeM[1]!;
      let rest = nodeM[2]!.trim();
      let col: number | undefined;
      let row: number | undefined;
      const atM = /(?:@|at=)(\d+(?:\.\d+)?)\s*[, ]\s*(\d+(?:\.\d+)?)/.exec(rest);
      if (atM) {
        col = Number.parseFloat(atM[1]!);
        row = Number.parseFloat(atM[2]!);
        rest = rest.replace(atM[0], " ");
      }
      let label = id;
      let sub: string | undefined;
      const quoted = Array.from(rest.matchAll(/"([^"]*)"/g)).map((x) => x[1]!);
      if (quoted.length > 0) {
        label = quoted[0]!;
        if (quoted.length > 1) sub = quoted[1]!;
        rest = rest.replace(/"[^"]*"/g, " ");
      }
      const tokens = rest.toLowerCase().split(/[\s|]+/).filter(Boolean);
      const shape: FlowNodeShape = tokens.includes("db")
        ? "db"
        : tokens.includes("diamond")
          ? "diamond"
          : tokens.includes("pill")
            ? "pill"
            : tokens.includes("circle")
              ? "circle"
              : "box";
      nodes.set(id, {
        id,
        label,
        sub,
        shape,
        col,
        row,
        key: tokens.includes("key"),
      });
      continue;
    }

    // `edge <from> (->|-->|-.->|==>) <to> ["label"] [key] [async] [flow]`
    const edgeM =
      /^(?:edge\s+)?([A-Za-z0-9_.-]+)\s*(<-->|==>|-\.->|-->|->)\s*([A-Za-z0-9_.-]+)(.*)$/i.exec(line);
    if (edgeM) {
      const from = edgeM[1]!;
      const op = edgeM[2]!;
      const to = edgeM[3]!;
      let rest = edgeM[4]!.trim();
      let label: string | undefined;
      const qM = /"([^"]*)"/.exec(rest);
      if (qM) {
        label = qM[1]!;
        rest = rest.replace(qM[0], " ");
      }
      const flags = rest.toLowerCase().split(/\s+/).filter(Boolean);
      const dashed = op === "-.->" || flags.includes("async") || flags.includes("dashed");
      const key = op === "==>" || flags.includes("key");
      const flow = key || flags.includes("flow");
      if (!nodes.has(from)) nodes.set(from, { id: from, label: from, shape: "box" });
      if (!nodes.has(to)) nodes.set(to, { id: to, label: to, shape: "box" });
      edges.push({
        from,
        to,
        label,
        dashed,
        key,
        flow,
        bidirectional: op === "<-->",
      });
    }
  }

  return nodes.size > 0 ? { direction: "LR", title, nodes, edges, groups } : null;
}

// ============================================================================
// 4. Automatic Layered Grid Layout + Orthogonal Edge Routing -> SvgDocument
// ============================================================================

const BOX_W = 160;
const BOX_H = 62;
const GAP_X = 96;
const GAP_Y = 64;
const PAD = 32;

function estimateTextWidthPx(text: string, fontSize: number): number {
  let units = 0;
  for (const ch of text) {
    units += /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(ch) ? 1.05 : 0.62;
  }
  return Math.ceil(units * fontSize);
}

function assignAutoGridCoords(graph: ParsedFlowGraph): Map<string, { x: number; y: number }> {
  const nodeList = Array.from(graph.nodes.values());
  const allExplicit = nodeList.every((n) => n.col !== undefined && n.row !== undefined);
  const posMap = new Map<string, { x: number; y: number }>();

  if (allExplicit) {
    let minCol = Infinity;
    let minRow = Infinity;
    for (const n of nodeList) {
      minCol = Math.min(minCol, n.col!);
      minRow = Math.min(minRow, n.row!);
    }
    for (const n of nodeList) {
      const c = n.col! - minCol;
      const r = n.row! - minRow;
      posMap.set(n.id, {
        x: PAD + c * (BOX_W + GAP_X),
        y: PAD + r * (BOX_H + GAP_Y),
      });
    }
    return posMap;
  }

  // 1. Build directed adjacency (preserving declaration order) and identify back-edges via DFS
  //    so cyclic graphs (e.g. `WT --> Check` + `Check -.-> WT`) never inflate ranks or create empty columns.
  const rawInDeg = new Map<string, number>();
  const rawAdj = new Map<string, string[]>();
  for (const n of nodeList) {
    rawInDeg.set(n.id, 0);
    rawAdj.set(n.id, []);
  }
  for (const e of graph.edges) {
    if (e.from === e.to || !graph.nodes.has(e.from) || !graph.nodes.has(e.to)) continue;
    rawAdj.get(e.from)!.push(e.to);
    rawInDeg.set(e.to, (rawInDeg.get(e.to) ?? 0) + 1);
  }

  const visitState = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=on-stack, 2=done
  const backEdges = new Set<string>();
  const dfsBreakCycles = (u: string) => {
    visitState.set(u, 1);
    for (const v of rawAdj.get(u) ?? []) {
      const st = visitState.get(v) ?? 0;
      if (st === 1) {
        backEdges.add(`${u}>${v}`);
      } else if (st === 0) {
        dfsBreakCycles(v);
      }
    }
    visitState.set(u, 2);
  };

  // Start DFS from natural entry roots (in-degree 0) first, then any remaining cyclic components
  for (const n of nodeList) {
    if ((rawInDeg.get(n.id) ?? 0) === 0 && (visitState.get(n.id) ?? 0) === 0) {
      dfsBreakCycles(n.id);
    }
  }
  for (const n of nodeList) {
    if ((visitState.get(n.id) ?? 0) === 0) {
      dfsBreakCycles(n.id);
    }
  }

  // 2. Build acyclic DAG adjacency (excluding back-edges) and compute longest-path ranks via Kahn's sort
  const dagInDeg = new Map<string, number>();
  const dagAdj = new Map<string, string[]>();
  for (const n of nodeList) {
    dagInDeg.set(n.id, 0);
    dagAdj.set(n.id, []);
  }
  const seenDagEdge = new Set<string>();
  for (const e of graph.edges) {
    if (e.from === e.to || !graph.nodes.has(e.from) || !graph.nodes.has(e.to)) continue;
    const key = `${e.from}>${e.to}`;
    if (backEdges.has(key) || seenDagEdge.has(key)) continue;
    seenDagEdge.add(key);
    dagAdj.get(e.from)!.push(e.to);
    dagInDeg.set(e.to, (dagInDeg.get(e.to) ?? 0) + 1);
  }

  const rank = new Map<string, number>();
  const queue: string[] = [];
  for (const n of nodeList) {
    if ((dagInDeg.get(n.id) ?? 0) === 0) {
      rank.set(n.id, 0);
      queue.push(n.id);
    }
  }
  while (queue.length > 0) {
    const u = queue.shift()!;
    const uRank = rank.get(u) ?? 0;
    for (const v of dagAdj.get(u) ?? []) {
      const prevR = rank.get(v) ?? 0;
      if (uRank + 1 > prevR) {
        rank.set(v, uRank + 1);
      }
      const rem = (dagInDeg.get(v) ?? 1) - 1;
      dagInDeg.set(v, rem);
      if (rem === 0) {
        queue.push(v);
      }
    }
  }
  for (const n of nodeList) {
    if (!rank.has(n.id)) rank.set(n.id, 0);
  }

  // 3. Compress ranks continuously (`0, 1, 2, ...`) so there are zero empty columns/rows
  const sortedDistinctRanks = Array.from(new Set(rank.values())).sort((a, b) => a - b);
  const rankCompressMap = new Map<number, number>();
  sortedDistinctRanks.forEach((rawR, denseIdx) => rankCompressMap.set(rawR, denseIdx));

  const buckets = new Map<number, FlowNodeSpec[]>();
  let maxRank = 0;
  for (const n of nodeList) {
    const r = rankCompressMap.get(rank.get(n.id) ?? 0) ?? 0;
    maxRank = Math.max(maxRank, r);
    const list = buckets.get(r) ?? [];
    list.push(n);
    buckets.set(r, list);
  }

  let maxCrossCount = 1;
  for (const list of buckets.values()) {
    maxCrossCount = Math.max(maxCrossCount, list.length);
  }

  const isHorizontal = graph.direction === "LR" || graph.direction === "RL";
  const reversed = graph.direction === "RL" || graph.direction === "BT";

  for (let r = 0; r <= maxRank; r++) {
    const list = buckets.get(r) ?? [];
    const mainIdx = reversed ? maxRank - r : r;
    const centerOffset = (maxCrossCount - list.length) / 2;
    list.forEach((n, idx) => {
      const crossIdx = centerOffset + idx;
      const col = isHorizontal ? mainIdx : crossIdx;
      const row = isHorizontal ? crossIdx : mainIdx;
      const finalCol = n.col !== undefined ? n.col - 1 : col;
      const finalRow = n.row !== undefined ? n.row - 1 : row;
      posMap.set(n.id, {
        x: Math.round(PAD + finalCol * (BOX_W + GAP_X)),
        y: Math.round(PAD + finalRow * (BOX_H + GAP_Y)),
      });
    });
  }

  return posMap;
}

function buildArrowHeadSvg(
  tipX: number,
  tipY: number,
  dir: "right" | "left" | "down" | "up",
  color: string,
): string {
  const s = 7;
  let pts: string;
  if (dir === "right") pts = `${tipX},${tipY} ${tipX - s},${tipY - 4.2} ${tipX - s},${tipY + 4.2}`;
  else if (dir === "left") pts = `${tipX},${tipY} ${tipX + s},${tipY - 4.2} ${tipX + s},${tipY + 4.2}`;
  else if (dir === "down") pts = `${tipX},${tipY} ${tipX - 4.2},${tipY - s} ${tipX + 4.2},${tipY - s}`;
  else pts = `${tipX},${tipY} ${tipX - 4.2},${tipY + s} ${tipX + 4.2},${tipY + s}`;
  return `<polygon points="${pts}" fill="${color}"/>`;
}

function renderFlowGraphToSvg(graph: ParsedFlowGraph): string {
  const posMap = assignAutoGridCoords(graph);
  const titleOffset = graph.title ? 30 : 0;
  const groupPadX = 16;
  const groupPadTop = 26;
  const groupPadBottom = 14;

  // Shift down if any group top edge would go negative
  let minY = Infinity;
  let minX = Infinity;
  for (const pos of posMap.values()) {
    minX = Math.min(minX, pos.x);
    minY = Math.min(minY, pos.y);
  }
  const shiftX = Math.max(0, PAD + (graph.groups.length > 0 ? groupPadX : 0) - minX);
  const shiftY = Math.max(0, PAD + titleOffset + (graph.groups.length > 0 ? groupPadTop : 0) - minY);
  for (const [id, pos] of posMap.entries()) {
    posMap.set(id, { x: pos.x + shiftX, y: pos.y + shiftY });
  }

  // 1. Subgraph dashed boundary frames
  const groupSvgs: string[] = [];
  for (const grp of graph.groups) {
    const memberPositions = grp.nodeIds
      .map((id) => posMap.get(id))
      .filter((p): p is { x: number; y: number } => Boolean(p));
    if (memberPositions.length === 0) continue;
    let gx1 = Infinity;
    let gy1 = Infinity;
    let gx2 = -Infinity;
    let gy2 = -Infinity;
    for (const p of memberPositions) {
      gx1 = Math.min(gx1, p.x);
      gy1 = Math.min(gy1, p.y);
      gx2 = Math.max(gx2, p.x + BOX_W);
      gy2 = Math.max(gy2, p.y + BOX_H);
    }
    const rx = gx1 - groupPadX;
    const ry = gy1 - groupPadTop;
    const rw = gx2 - gx1 + groupPadX * 2;
    const rh = gy2 - gy1 + groupPadTop + groupPadBottom;
    groupSvgs.push(
      `<g>` +
        `<rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" rx="10" fill="var(--surface)" fill-opacity="0.45" stroke="var(--border)" stroke-width="1.25" stroke-dasharray="5 4"/>` +
        `<text x="${rx + 10}" y="${ry + 16}" font-size="11" font-weight="600" fill="var(--text-muted)">${escapeXml(grp.label)}</text>` +
        `</g>`,
    );
  }

  // 2. Orthogonal edge routing with bidirectional offset separation
  const edgePairs = new Set(graph.edges.map((e) => `${e.from}>${e.to}`));
  const edgeSvgs: string[] = [];

  for (const e of graph.edges) {
    const a = posMap.get(e.from);
    const b = posMap.get(e.to);
    if (!a || !b || e.from === e.to) continue;

    const hasReverse = edgePairs.has(`${e.to}>${e.from}`);
    const off = hasReverse ? (e.from < e.to ? -14 : 14) : 0;

    const acx = a.x + BOX_W / 2;
    const acy = a.y + BOX_H / 2;
    const bcx = b.x + BOX_W / 2;
    const bcy = b.y + BOX_H / 2;

    let d: string;
    let labelX: number;
    let labelY: number;
    let endTipX: number;
    let endTipY: number;
    let endDir: "right" | "left" | "down" | "up";
    let startTipX: number;
    let startTipY: number;
    let startDir: "right" | "left" | "down" | "up";

    const sameRow = Math.abs(acy - bcy) < 4;
    const sameCol = Math.abs(acx - bcx) < 4;

    if (sameRow) {
      const goingRight = bcx > acx;
      const x1 = goingRight ? a.x + BOX_W : a.x;
      const x2 = goingRight ? b.x : b.x + BOX_W;
      const y = acy + off;
      d = `M${x1} ${y} H${x2}`;
      labelX = (x1 + x2) / 2;
      // Separate bidirectional horizontal edge labels cleanly above upper wire / below lower wire
      labelY = hasReverse ? (off < 0 ? y - 13 : y + 14) : y - 12;
      endTipX = x2;
      endTipY = y;
      endDir = goingRight ? "right" : "left";
      startTipX = x1;
      startTipY = y;
      startDir = goingRight ? "left" : "right";
    } else if (sameCol) {
      const goingDown = bcy > acy;
      const y1 = goingDown ? a.y + BOX_H : a.y;
      const y2 = goingDown ? b.y : b.y + BOX_H;
      const x = acx + off;
      d = `M${x} ${y1} V${y2}`;
      labelX = hasReverse ? (off < 0 ? x - 18 : x + 18) : x;
      labelY = (y1 + y2) / 2 + (hasReverse ? (off < 0 ? -10 : 10) : 0);
      endTipX = x;
      endTipY = y2;
      endDir = goingDown ? "down" : "up";
      startTipX = x;
      startTipY = y1;
      startDir = goingDown ? "up" : "down";
    } else if (graph.direction === "LR" || graph.direction === "RL") {
      // Orthogonal Z-route: exit horizontal side -> vertical mid-rail -> enter target horizontal side
      const goingRight = bcx >= acx;
      const x1 = goingRight ? a.x + BOX_W : a.x;
      const x2 = goingRight ? b.x : b.x + BOX_W;
      const midX = Math.round((x1 + x2) / 2) + off;
      const y1 = acy + off * 0.45;
      const y2 = bcy + off * 0.45;
      d = `M${x1} ${y1} H${midX} V${y2} H${x2}`;
      labelX = midX;
      labelY = (y1 + y2) / 2 + (hasReverse ? (off < 0 ? -13 : 13) : 0);
      endTipX = x2;
      endTipY = y2;
      endDir = goingRight ? "right" : "left";
      startTipX = x1;
      startTipY = y1;
      startDir = goingRight ? "left" : "right";
    } else {
      // Orthogonal Z-route for TD/BT: exit vertical edge -> horizontal mid-rail -> enter target vertical edge
      const goingDown = bcy >= acy;
      const y1 = goingDown ? a.y + BOX_H : a.y;
      const y2 = goingDown ? b.y : b.y + BOX_H;
      const midY = Math.round((y1 + y2) / 2) + off;
      const x1 = acx + off * 0.45;
      const x2 = bcx + off * 0.45;
      d = `M${x1} ${y1} V${midY} H${x2} V${y2}`;
      labelX = (x1 + x2) / 2;
      labelY = hasReverse ? (off < 0 ? midY - 12 : midY + 13) : midY - 11;
      endTipX = x2;
      endTipY = y2;
      endDir = goingDown ? "down" : "up";
      startTipX = x1;
      startTipY = y1;
      startDir = goingDown ? "up" : "down";
    }

    const strokeColor = e.key ? "var(--accent)" : "var(--text-muted)";
    const strokeWidth = e.key ? "2.4" : "1.6";
    const dashAttr = e.dashed ? ' stroke-dasharray="5 4"' : "";
    const flowAttr = e.flow
      ? ` data-flow="edge" data-every="${e.key ? 700 : 1200}" data-color="var(--accent)" data-radius="${e.key ? 3.8 : 3.2}"`
      : "";

    let labelSvg = "";
    if (e.label) {
      const pillW = Math.max(36, estimateTextWidthPx(e.label, 11.5) + 14);
      const pillH = 20;
      labelSvg =
        `<rect x="${labelX - pillW / 2}" y="${labelY - pillH / 2}" width="${pillW}" height="${pillH}" rx="4" fill="var(--bg-card)" stroke="var(--line-subtle)" stroke-width="0.9"/>` +
        `<text x="${labelX}" y="${labelY}" text-anchor="middle" dominant-baseline="middle" font-size="11.5" font-weight="500" fill="${e.key ? "var(--accent-text)" : "var(--text-secondary)"}">${escapeXml(e.label)}</text>`;
    }

    const endArrow = e.noArrow ? "" : buildArrowHeadSvg(endTipX, endTipY, endDir, strokeColor);
    const startArrow = e.bidirectional ? buildArrowHeadSvg(startTipX, startTipY, startDir, strokeColor) : "";

    edgeSvgs.push(
      `<g>` +
        `<path d="${d}" fill="none" stroke="${strokeColor}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"${dashAttr}${flowAttr}/>` +
        endArrow +
        startArrow +
        labelSvg +
        `</g>`,
    );
  }

  // 3. Semantic node shapes (box, pill, diamond, cylinder db, circle)
  const nodeSvgs: string[] = [];
  for (const node of graph.nodes.values()) {
    const pos = posMap.get(node.id);
    if (!pos) continue;
    const fill = node.key ? "var(--accent-tint)" : "var(--card)";
    const stroke = node.key ? "var(--accent)" : "var(--border)";
    const sw = node.key ? "2" : "1.25";
    const textFill = node.key ? "var(--accent-text)" : "var(--text-primary)";

    let shapeSvg: string;
    if (node.shape === "db") {
      shapeSvg =
        `<path d="M0 9 V${BOX_H - 9} A${BOX_W / 2} 9 0 0 0 ${BOX_W} ${BOX_H - 9} V9 Z" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>` +
        `<ellipse cx="${BOX_W / 2}" cy="9" rx="${BOX_W / 2}" ry="9" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
    } else if (node.shape === "diamond") {
      const mx = BOX_W / 2;
      const my = BOX_H / 2;
      shapeSvg = `<polygon points="${mx},0 ${BOX_W},${my} ${mx},${BOX_H} 0,${my}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/>`;
    } else if (node.shape === "pill") {
      shapeSvg = `<rect x="0" y="0" width="${BOX_W}" height="${BOX_H}" rx="${BOX_H / 2}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
    } else if (node.shape === "circle") {
      const r = Math.min(BOX_W, BOX_H) / 2;
      shapeSvg = `<circle cx="${BOX_W / 2}" cy="${BOX_H / 2}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
    } else {
      shapeSvg = `<rect x="0" y="0" width="${BOX_W}" height="${BOX_H}" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
    }

    const titleY = (node.sub ? 23 : BOX_H / 2) + (node.shape === "db" ? 4 : 0);
    const subSvg = node.sub
      ? `<text x="${BOX_W / 2}" y="${titleY + 18}" text-anchor="middle" dominant-baseline="middle" font-size="11.5" font-weight="400" fill="var(--text-muted)">${escapeXml(node.sub)}</text>`
      : "";

    nodeSvgs.push(
      `<g transform="translate(${pos.x} ${pos.y})">` +
        shapeSvg +
        `<text x="${BOX_W / 2}" y="${titleY}" text-anchor="middle" dominant-baseline="middle" font-size="14" font-weight="600" fill="${textFill}">${escapeXml(node.label)}</text>` +
        subSvg +
        `</g>`,
    );
  }

  let maxX = 320;
  let maxY = 180;
  for (const pos of posMap.values()) {
    maxX = Math.max(maxX, pos.x + BOX_W + PAD + (graph.groups.length > 0 ? groupPadX : 0));
    maxY = Math.max(maxY, pos.y + BOX_H + PAD + (graph.groups.length > 0 ? groupPadBottom : 0));
  }

  const titleSvg = graph.title
    ? `<text x="${PAD}" y="22" font-size="13.5" font-weight="700" fill="var(--text-primary)">${escapeXml(graph.title)}</text>`
    : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${Math.ceil(maxX)} ${Math.ceil(maxY)}">${titleSvg}${groupSvgs.join("")}${edgeSvgs.join("")}${nodeSvgs.join("")}</svg>`;
}

function renderSequenceToSvg(seq: ParsedSequence): string {
  const colW = 160;
  const headerW = 118;
  const headerH = 38;
  const stepGap = 48;
  const topY = seq.title ? 46 : 24;
  const startStepY = topY + headerH + 28;
  const totalH = startStepY + Math.max(1, seq.steps.length) * stepGap + 30;
  const totalW = Math.max(320, PAD * 2 + (seq.participants.length - 1) * colW + headerW);

  const cxOf = new Map<string, number>();
  seq.participants.forEach((p, idx) => {
    cxOf.set(p.id, PAD + headerW / 2 + idx * colW);
  });

  const lifelineSvgs: string[] = [];
  const headerSvgs: string[] = [];
  for (const p of seq.participants) {
    const cx = cxOf.get(p.id)!;
    lifelineSvgs.push(
      `<line x1="${cx}" y1="${topY + headerH}" x2="${cx}" y2="${totalH - 18}" stroke="var(--border)" stroke-width="1.25" stroke-dasharray="4 4"/>`,
    );
    headerSvgs.push(
      `<g transform="translate(${cx - headerW / 2} ${topY})">` +
        `<rect x="0" y="0" width="${headerW}" height="${headerH}" rx="7" fill="var(--card)" stroke="var(--border)" stroke-width="1.25"/>` +
        `<text x="${headerW / 2}" y="${headerH / 2}" text-anchor="middle" dominant-baseline="middle" font-size="13.5" font-weight="600" fill="var(--text-primary)">${escapeXml(p.label)}</text>` +
        `</g>`,
    );
  }

  const stepSvgs: string[] = [];
  seq.steps.forEach((step, idx) => {
    const y = startStepY + idx * stepGap;
    const x1 = cxOf.get(step.from) ?? PAD;
    const x2 = cxOf.get(step.to) ?? x1;

    if (step.kind === "note") {
      const left = Math.min(x1, x2) - 56;
      const w = Math.max(112, Math.abs(x2 - x1) + 112);
      stepSvgs.push(
        `<g>` +
          `<rect x="${left}" y="${y - 13}" width="${w}" height="26" rx="5" fill="var(--accent-tint)" stroke="var(--accent)" stroke-width="1"/>` +
          `<text x="${left + w / 2}" y="${y}" text-anchor="middle" dominant-baseline="middle" font-size="11" font-weight="500" fill="var(--accent-text)">${escapeXml(step.label)}</text>` +
          `</g>`,
      );
      return;
    }

    const stroke = step.dashed ? "var(--text-muted)" : "var(--accent)";
    const dashAttr = step.dashed ? ' stroke-dasharray="5 4"' : "";
    const flowAttr = step.flow
      ? ' data-flow="seq" data-every="1100" data-color="var(--accent)" data-radius="3.2"'
      : "";

    if (Math.abs(x1 - x2) < 2) {
      // Self-call loop
      const d = `M${x1} ${y - 6} H${x1 + 38} V${y + 12} H${x1}`;
      stepSvgs.push(
        `<g>` +
          `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="1.6"${dashAttr}${flowAttr}/>` +
          buildArrowHeadSvg(x1, y + 12, "left", stroke) +
          `<text x="${x1 + 44}" y="${y + 3}" dominant-baseline="middle" font-size="11" fill="var(--text-secondary)">${escapeXml(step.label)}</text>` +
          `</g>`,
      );
    } else {
      const goingRight = x2 > x1;
      const d = `M${x1} ${y} H${x2}`;
      const midX = (x1 + x2) / 2;
      const pillW = Math.max(40, estimateTextWidthPx(step.label, 11.5) + 14);
      stepSvgs.push(
        `<g>` +
          `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="1.6"${dashAttr}${flowAttr}/>` +
          buildArrowHeadSvg(x2, y, goingRight ? "right" : "left", stroke) +
          (step.label
            ? `<rect x="${midX - pillW / 2}" y="${y - 24}" width="${pillW}" height="19" rx="4" fill="var(--bg-card)" stroke="var(--line-subtle)" stroke-width="0.8"/>` +
              `<text x="${midX}" y="${y - 14.5}" text-anchor="middle" dominant-baseline="middle" font-size="11.5" font-weight="500" fill="var(--text-primary)">${escapeXml(step.label)}</text>`
            : "") +
          `</g>`,
      );
    }
  });

  const titleSvg = seq.title
    ? `<text x="${PAD}" y="22" font-size="13.5" font-weight="700" fill="var(--text-primary)">${escapeXml(seq.title)}</text>`
    : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${Math.ceil(totalW)} ${Math.ceil(totalH)}">${titleSvg}${lifelineSvgs.join("")}${headerSvgs.join("")}${stepSvgs.join("")}</svg>`;
}

/**
 * Compiles a `mermaid` (`flowchart`, `graph`, `sequenceDiagram`) or `flow` (visual-explainer grid DSL)
 * code block into a renderable `SvgDocument` with orthogonal routing, arrows, and GPU flow particles.
 */
export function compileDiagramToSvg(
  language: "mermaid" | "flow",
  source: string,
): DiagramCompileResult {
  const trimmed = source.trim();
  if (!trimmed) {
    return { ok: false, nodeCount: 0, edgeCount: 0, doc: null, error: "Empty diagram source" };
  }

  try {
    if (language === "mermaid") {
      if (/^sequenceDiagram\b/i.test(trimmed)) {
        const seq = parseMermaidSequence(trimmed);
        if (!seq) {
          return {
            ok: false,
            nodeCount: 0,
            edgeCount: 0,
            doc: null,
            error: "Unable to parse Mermaid sequenceDiagram",
          };
        }
        const svgSource = renderSequenceToSvg(seq);
        const parsed = parseSvgDocument(svgSource);
        return {
          ok: parsed.ok,
          dialect: "mermaid-sequence",
          title: seq.title,
          nodeCount: seq.participants.length,
          edgeCount: seq.steps.length,
          svgSource,
          doc: parsed.doc,
          error: parsed.error,
        };
      }

      const flow = parseMermaidFlowchart(trimmed);
      if (!flow) {
        return {
          ok: false,
          nodeCount: 0,
          edgeCount: 0,
          doc: null,
          error: "Unsupported or incomplete Mermaid diagram syntax",
        };
      }
      const svgSource = renderFlowGraphToSvg(flow);
      const parsed = parseSvgDocument(svgSource);
      return {
        ok: parsed.ok,
        dialect: "mermaid-flowchart",
        title: flow.title,
        nodeCount: flow.nodes.size,
        edgeCount: flow.edges.length,
        svgSource,
        doc: parsed.doc,
        error: parsed.error,
      };
    }

    // `flow` grid DSL (also gracefully accepts Mermaid syntax if author fenced as ```flow)
    const veFlow =
      parseVisualExplainerFlow(trimmed) ??
      (/^(?:flowchart|graph)\b/i.test(trimmed) ? parseMermaidFlowchart(trimmed) : null);
    if (!veFlow) {
      return {
        ok: false,
        nodeCount: 0,
        edgeCount: 0,
        doc: null,
        error: "Unable to parse flow diagram syntax",
      };
    }
    const svgSource = renderFlowGraphToSvg(veFlow);
    const parsed = parseSvgDocument(svgSource);
    return {
      ok: parsed.ok,
      dialect: "flow-grid",
      title: veFlow.title,
      nodeCount: veFlow.nodes.size,
      edgeCount: veFlow.edges.length,
      svgSource,
      doc: parsed.doc,
      error: parsed.error,
    };
  } catch (err) {
    return {
      ok: false,
      nodeCount: 0,
      edgeCount: 0,
      doc: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
