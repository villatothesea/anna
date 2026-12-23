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
  direction?: FlowDirection;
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

export interface DiagramRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DiagramNodeBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  lines: string[];
  subLines?: string[];
}

export interface DiagramEdgeMeta {
  from: string;
  to: string;
  label?: string;
  labelLines?: string[];
  isBackEdge?: boolean;
  labelRect?: DiagramRect;
}

export interface DiagramGroupBox {
  id: string;
  label: string;
  direction?: FlowDirection;
  lines: string[];
  x: number;
  y: number;
  width: number;
  height: number;
  titleRect: DiagramRect;
}

export interface DiagramLayoutMeta {
  nodes: Record<string, DiagramNodeBox>;
  edges: DiagramEdgeMeta[];
  groups: DiagramGroupBox[];
}

export interface DiagramCompileResult {
  ok: boolean;
  dialect?: DiagramDialect;
  title?: string;
  nodeCount: number;
  edgeCount: number;
  svgSource?: string;
  doc: SvgDocument | null;
  layoutMeta?: DiagramLayoutMeta;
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
  let t = raw.trim();
  if (
    t.length >= 2 &&
    ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))
  ) {
    const quote = t[0]!;
    t = t.slice(1, -1);
    if (quote === '"') t = t.replace(/\\"/g, '"');
    else t = t.replace(/\\'/g, "'");
  }
  return t;
}

/**
 * Splits a diagram label (node text, subgraph title, edge label, sequence message) into real
 * visual lines: strips outer wrapping quotes and normalizes literal `\n`, real newlines, and
 * `<br>` / `<br/>` tags into distinct lines.
 */
export function splitLabelLines(raw: string): string[] {
  const unquoted = unquote(raw);
  const normalized = unquoted
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  const lines = normalized
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.length > 0 ? lines : [unquoted.trim()];
}

function cleanEdgeLabel(raw?: string): string | undefined {
  if (!raw) return undefined;
  const lines = splitLabelLines(raw).filter((l) => l.length > 0);
  if (lines.length === 0) return undefined;
  return lines.join("\n");
}

function parseNodeToken(rawToken: string): { id: string; label?: string; shape?: FlowNodeShape } | null {
  const token = rawToken.trim();
  if (!token) return null;

  // Match shapes in order of specificity: [()], ([]), (()), [[]], {{}}, {}, (), []
  const patterns: Array<{ re: RegExp; shape: FlowNodeShape }> = [
    { re: /^([A-Za-z0-9_.-]+)\[\(([\s\S]+?)\)\]$/, shape: "db" },
    { re: /^([A-Za-z0-9_.-]+)\(\[([\s\S]+?)\]\)$/, shape: "pill" },
    { re: /^([A-Za-z0-9_.-]+)\(\(([\s\S]+?)\)\)$/, shape: "circle" },
    { re: /^([A-Za-z0-9_.-]+)\[\[([\s\S]+?)\]\]$/, shape: "box" },
    { re: /^([A-Za-z0-9_.-]+)\{\{([\s\S]+?)\}\}$/, shape: "diamond" },
    { re: /^([A-Za-z0-9_.-]+)\{([\s\S]+?)\}$/, shape: "diamond" },
    { re: /^([A-Za-z0-9_.-]+)\(([\s\S]+?)\)$/, shape: "pill" },
    { re: /^([A-Za-z0-9_.-]+)\[([\s\S]+?)\]$/, shape: "box" },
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
        label: cleanEdgeLabel(m[2]),
      });
    } else if (m[3]) {
      parts.push({
        kind: "op",
        dashed: false,
        key: false,
        bidirectional: false,
        noArrow: false,
        label: cleanEdgeLabel(m[3]),
      });
    } else if (m[4]) {
      parts.push({
        kind: "op",
        dashed: true,
        key: false,
        bidirectional: false,
        noArrow: false,
        label: cleanEdgeLabel(m[4]),
      });
    } else if (m[5]) {
      parts.push({
        kind: "op",
        dashed: false,
        key: true,
        bidirectional: false,
        noArrow: false,
        label: cleanEdgeLabel(m[5]),
      });
    }
    lastIndex = opRe.lastIndex;
  }

  const tail = line.slice(lastIndex).trim();
  if (tail) parts.push({ kind: "node", raw: tail });
  return parts;
}

function stripMermaidLineComment(line: string): string {
  let inQuote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuote) {
      if (ch === "\\" && i + 1 < line.length) {
        i += 1;
        continue;
      }
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      continue;
    }
    if (ch === "%" && line[i + 1] === "%") {
      return line.slice(0, i);
    }
  }
  return line;
}

function hasUnclosedDoubleQuote(text: string): boolean {
  let open = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\\" && i + 1 < text.length) {
      i += 1;
      continue;
    }
    if (ch === '"') open = !open;
  }
  return open;
}

function splitSemicolonsOutsideQuotes(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuote) {
      cur += ch;
      if (ch === "\\" && i + 1 < line.length) {
        cur += line[++i]!;
        continue;
      }
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      cur += ch;
      continue;
    }
    if (ch === ";") {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export function parseMermaidFlowchart(source: string): ParsedFlowGraph | null {
  const splitLines = source.replace(/\r\n/g, "\n").split("\n");
  const rawLines: string[] = [];
  for (let i = 0; i < splitLines.length; i++) {
    let acc = stripMermaidLineComment(splitLines[i]!).trim();
    if (!acc) continue;
    while (hasUnclosedDoubleQuote(acc) && i + 1 < splitLines.length) {
      i += 1;
      const nextPart = stripMermaidLineComment(splitLines[i]!).trim();
      acc += `\n${nextPart}`;
    }
    rawLines.push(acc);
  }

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
  const definedInGroup = new Map<string, string>();

  const assignNodeToActiveGroup = (
    node: FlowNodeSpec,
    hasExplicitDef: boolean,
    activeGroup?: FlowGroupSpec,
  ) => {
    if (!activeGroup) return;
    const prevGroupId = node.group;
    const canClaim = !prevGroupId || (hasExplicitDef && !definedInGroup.has(node.id));
    if (canClaim) {
      if (prevGroupId && prevGroupId !== activeGroup.id) {
        const oldGrp = groups.find((g) => g.id === prevGroupId);
        if (oldGrp) {
          oldGrp.nodeIds = oldGrp.nodeIds.filter((id) => id !== node.id);
        }
      }
      node.group = activeGroup.id;
      if (!activeGroup.nodeIds.includes(node.id)) {
        activeGroup.nodeIds.push(node.id);
      }
      if (hasExplicitDef) {
        definedInGroup.set(node.id, activeGroup.id);
      }
    }
  };

  const statements: string[] = [];
  for (let i = startIdx; i < rawLines.length; i++) {
    for (const seg of splitSemicolonsOutsideQuotes(rawLines[i]!)) {
      const s = seg.trim();
      if (s) statements.push(s);
    }
  }

  for (const stmt of statements) {
    if (/^(?:classDef|class|style|linkStyle|click)\b/i.test(stmt)) {
      continue;
    }
    const dirMatch = /^direction\s+(TD|TB|LR|RL|BT)\b/i.exec(stmt);
    if (dirMatch) {
      const parsedDir = dirMatch[1]!.toUpperCase() as FlowDirection;
      const topGroup = groupStack[groupStack.length - 1];
      if (topGroup) {
        topGroup.direction = parsedDir;
      } else {
        direction = parsedDir;
      }
      continue;
    }
    const subMatch = /^subgraph\s+([\s\S]+)$/i.exec(stmt);
    if (subMatch) {
      const rest = subMatch[1]!.trim();
      const bracketMatch = /^([A-Za-z0-9_.-]+)\s*\[([\s\S]+)\]$/.exec(rest);
      const idQuotedMatch = !bracketMatch ? /^([A-Za-z0-9_.-]+)\s+"([\s\S]+)"$/.exec(rest) : null;
      const id = bracketMatch
        ? bracketMatch[1]!
        : idQuotedMatch
          ? idQuotedMatch[1]!
          : `grp_${groups.length + 1}`;
      const label = bracketMatch
        ? unquote(bracketMatch[2]!)
        : idQuotedMatch
          ? idQuotedMatch[2]!
          : unquote(rest);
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
        assignNodeToActiveGroup(node, true, activeGroup);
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
      assignNodeToActiveGroup(a, Boolean(leftParsed.label || leftParsed.shape), activeGroup);
      assignNodeToActiveGroup(b, Boolean(rightParsed.label || rightParsed.shape), activeGroup);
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

  // Redirect edges that target a subgraph ID directly (e.g. `O --> S1`) onto its entry/exit node
  const groupById = new Map<string, FlowGroupSpec>();
  for (const g of groups) {
    if (g.nodeIds.length > 0) groupById.set(g.id, g);
  }
  for (const [gid, grp] of groupById.entries()) {
    const shadow = nodes.get(gid);
    if (!shadow || shadow.label !== gid || shadow.shape !== "box" || shadow.group) continue;
    const entryId = grp.nodeIds[0]!;
    const exitId = grp.nodeIds[grp.nodeIds.length - 1]!;
    let redirected = false;
    for (const e of edges) {
      if (e.from === gid) {
        e.from = exitId;
        redirected = true;
      }
      if (e.to === gid) {
        e.to = entryId;
        redirected = true;
      }
    }
    if (redirected) {
      nodes.delete(gid);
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
      steps.push({ kind: "note", from, to, label: cleanEdgeLabel(noteM[3]!) ?? "" });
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
      const label = cleanEdgeLabel(msgM[4]!) ?? "";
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

const MIN_BOX_W = 132;
const MIN_BOX_H = 52;
const BASE_GAP_X = 92;
const BASE_GAP_Y = 58;
const CROSS_GAP_X = 56;
const CROSS_GAP_Y = 42;
const PAD = 32;
const NODE_LABEL_FONT_SIZE = 13.5;
const NODE_LABEL_LINE_H = 19;
const NODE_SUB_FONT_SIZE = 11.5;
const NODE_SUB_LINE_H = 16;
const EDGE_LABEL_FONT_SIZE = 11.5;
const EDGE_LABEL_LINE_H = 15;
const GROUP_LABEL_FONT_SIZE = 11.5;
const GROUP_LABEL_LINE_H = 16;
const MAX_NODE_LINE_PX = 340;
const MAX_EDGE_LINE_PX = 240;

const CJK_WIDE_RE =
  /[\u2E80-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFE10-\uFE6F\uFF00-\uFFEF]/;

/**
 * Estimates visual text width in logical px distinguishing full-width CJK (~1.04-1.08× fontSize)
 * from half-width ASCII (~0.58-0.88× fontSize) so CJK labels never clip or collide in DirectWrite.
 */
export function estimateTextWidthPx(text: string, fontSize: number, bold = false): number {
  let units = 0;
  for (const ch of text) {
    if (CJK_WIDE_RE.test(ch)) {
      units += bold ? 1.08 : 1.04;
    } else if (/[WM@%#&]/.test(ch)) {
      units += bold ? 0.88 : 0.82;
    } else if (/[A-Z]/.test(ch)) {
      units += bold ? 0.72 : 0.68;
    } else if (/[ilI1.,:;'"!| \t]/.test(ch)) {
      units += 0.36;
    } else {
      units += bold ? 0.62 : 0.58;
    }
  }
  return Math.ceil(units * fontSize);
}

function wrapSingleLine(line: string, fontSize: number, bold: boolean, maxWidthPx: number): string[] {
  if (!line || estimateTextWidthPx(line, fontSize, bold) <= maxWidthPx) {
    return [line];
  }
  const out: string[] = [];
  let cur = "";
  for (const ch of line) {
    const candidate = cur + ch;
    if (cur.length > 0 && estimateTextWidthPx(candidate, fontSize, bold) > maxWidthPx) {
      // Prefer breaking on trailing whitespace/delimiter for Latin words
      const lastSpace = cur.lastIndexOf(" ");
      if (lastSpace > cur.length * 0.45 && !CJK_WIDE_RE.test(ch)) {
        out.push(cur.slice(0, lastSpace).trim());
        cur = (cur.slice(lastSpace + 1) + ch).trimStart();
      } else {
        out.push(cur.trim());
        cur = ch.trimStart();
      }
    } else {
      cur = candidate;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out.length > 0 ? out : [line];
}

function wrapLabelLines(
  lines: string[],
  fontSize: number,
  bold: boolean,
  maxWidthPx: number,
): string[] {
  const out: string[] = [];
  for (const line of lines) {
    out.push(...wrapSingleLine(line, fontSize, bold, maxWidthPx));
  }
  return out.length > 0 ? out : [""];
}

function measureLinesMaxWidth(lines: string[], fontSize: number, bold = false): number {
  let maxW = 0;
  for (const line of lines) {
    maxW = Math.max(maxW, estimateTextWidthPx(line, fontSize, bold));
  }
  return maxW;
}

function renderMultilineTextSvg(
  lines: string[],
  opts: {
    x: number;
    centerY: number;
    fontSize: number;
    lineHeight: number;
    fontWeight: string;
    fill: string;
    textAnchor?: "start" | "middle" | "end";
    dominantBaseline?: "middle" | "alphabetic";
  },
): string {
  const anchorAttr = opts.textAnchor ? ` text-anchor="${opts.textAnchor}"` : "";
  const baseAttr = opts.dominantBaseline ? ` dominant-baseline="${opts.dominantBaseline}"` : "";
  if (lines.length <= 1) {
    const txt = lines[0] ?? "";
    return `<text x="${opts.x}" y="${opts.centerY}"${anchorAttr}${baseAttr} font-size="${opts.fontSize}" font-weight="${opts.fontWeight}" fill="${opts.fill}">${escapeXml(txt)}</text>`;
  }
  const firstY = opts.centerY - ((lines.length - 1) * opts.lineHeight) / 2;
  const tspans = lines
    .map(
      (line, idx) =>
        `<tspan x="${opts.x}" y="${Number((firstY + idx * opts.lineHeight).toFixed(2))}">${escapeXml(line)}</tspan>`,
    )
    .join("");
  return `<text x="${opts.x}" y="${Number(firstY.toFixed(2))}"${anchorAttr}${baseAttr} font-size="${opts.fontSize}" font-weight="${opts.fontWeight}" fill="${opts.fill}">${tspans}</text>`;
}

interface NodeLayoutMetric {
  width: number;
  height: number;
  labelLines: string[];
  subLines: string[];
  textWidth: number;
}

function computeNodeMetric(node: FlowNodeSpec): NodeLayoutMetric {
  const labelLines = wrapLabelLines(
    splitLabelLines(node.label),
    NODE_LABEL_FONT_SIZE,
    true,
    MAX_NODE_LINE_PX,
  );
  const subLines = node.sub
    ? wrapLabelLines(splitLabelLines(node.sub), NODE_SUB_FONT_SIZE, false, MAX_NODE_LINE_PX)
    : [];

  const labelMaxW = measureLinesMaxWidth(labelLines, NODE_LABEL_FONT_SIZE, true);
  const subMaxW = subLines.length > 0 ? measureLinesMaxWidth(subLines, NODE_SUB_FONT_SIZE, false) : 0;
  const textWidth = Math.max(labelMaxW, subMaxW);
  const textHeight =
    labelLines.length * NODE_LABEL_LINE_H +
    (subLines.length > 0 ? 5 + subLines.length * NODE_SUB_LINE_H : 0);

  let width: number;
  let height: number;
  if (node.shape === "diamond") {
    width = Math.max(140, Math.ceil(textWidth * 1.48 + 38));
    height = Math.max(72, Math.ceil(textHeight * 1.48 + 30));
  } else if (node.shape === "circle") {
    const d = Math.max(76, Math.ceil(Math.hypot(textWidth + 16, textHeight + 16) + 12));
    width = d;
    height = d;
  } else if (node.shape === "pill") {
    width = Math.max(MIN_BOX_W, Math.ceil(textWidth + 42));
    height = Math.max(MIN_BOX_H, Math.ceil(textHeight + 22));
  } else if (node.shape === "db") {
    width = Math.max(MIN_BOX_W, Math.ceil(textWidth + 32));
    height = Math.max(62, Math.ceil(textHeight + 34));
  } else {
    width = Math.max(MIN_BOX_W, Math.ceil(textWidth + 32));
    height = Math.max(MIN_BOX_H, Math.ceil(textHeight + 22));
  }

  return { width, height, labelLines, subLines, textWidth };
}

function measureEdgeLabelPill(label?: string): { width: number; height: number; lines: string[] } | null {
  if (!label) return null;
  const lines = wrapLabelLines(splitLabelLines(label), EDGE_LABEL_FONT_SIZE, true, MAX_EDGE_LINE_PX)
    .filter((l) => l.length > 0);
  if (lines.length === 0) return null;
  // Use bold CJK metric + generous horizontal padding so DirectWrite never clips pill text
  const maxW = measureLinesMaxWidth(lines, EDGE_LABEL_FONT_SIZE, true);
  const width = Math.max(40, maxW + 22);
  const height = Math.max(22, lines.length * EDGE_LABEL_LINE_H + 8);
  return { width, height, lines };
}

interface PositionedNode {
  x: number;
  y: number;
  width: number;
  height: number;
  metric: NodeLayoutMetric;
}

function computeGroupTitlePadTop(grp: FlowGroupSpec): { lines: string[]; titleWidth: number; padTop: number } {
  const lines = splitLabelLines(grp.label);
  const titleWidth = measureLinesMaxWidth(lines, GROUP_LABEL_FONT_SIZE, true);
  // Generous clearance below subgraph title so internal nodes & intra-group edges never crowd header text
  const padTop = 12 + lines.length * GROUP_LABEL_LINE_H + 14;
  return { lines, titleWidth, padTop };
}

interface LayoutUnit {
  id: string;
  width: number;
  height: number;
}

interface LayoutUnitEdge {
  from: string;
  to: string;
  pillW?: number;
  pillH?: number;
}

interface LayeredUnitsResult {
  pos: Map<string, { x: number; y: number }>;
  width: number;
  height: number;
  backEdges: Set<string>;
}

/**
 * Core DAG layered variable-size grid layout shared by both subgraph-internal layouts
 * (respecting local `direction LR/RL/TB/BT`) and outer macro compound layouts.
 * Returns normalized coordinates starting at `(0, 0)` with exact bounding `{ width, height }`.
 */
function layoutUnitsHorizontalRowWrap(
  units: LayoutUnit[],
  reversed: boolean,
  gapX: number,
  gapY: number,
  maxPerRow = 5,
  maxRowWidth = 1480,
): LayeredUnitsResult {
  const pos = new Map<string, { x: number; y: number }>();
  const ordered = reversed ? [...units].reverse() : units;
  const rows: LayoutUnit[][] = [];
  let curRow: LayoutUnit[] = [];
  let curW = 0;

  for (const u of ordered) {
    const nextW = curRow.length === 0 ? u.width : curW + gapX + u.width;
    if (curRow.length > 0 && (curRow.length >= maxPerRow || nextW > maxRowWidth)) {
      rows.push(curRow);
      curRow = [u];
      curW = u.width;
    } else {
      curRow.push(u);
      curW = nextW;
    }
  }
  if (curRow.length > 0) rows.push(curRow);

  const rowWidths = rows.map((r) =>
    r.reduce((acc, u, idx) => acc + u.width + (idx > 0 ? gapX : 0), 0),
  );
  const rowHeights = rows.map((r) => r.reduce((acc, u) => Math.max(acc, u.height), 0));
  const totalW = rowWidths.reduce((a, b) => Math.max(a, b), 0);

  let curY = 0;
  for (let ri = 0; ri < rows.length; ri++) {
    const row = rows[ri]!;
    const rh = rowHeights[ri]!;
    let curX = Math.round((totalW - rowWidths[ri]!) / 2);
    for (let ci = 0; ci < row.length; ci++) {
      const u = row[ci]!;
      pos.set(u.id, {
        x: curX,
        y: Math.round(curY + (rh - u.height) / 2),
      });
      curX += u.width + gapX;
    }
    curY += rh + (ri < rows.length - 1 ? gapY : 0);
  }

  return { pos, width: totalW, height: curY, backEdges: new Set() };
}

function layoutUnitsLayered(
  units: LayoutUnit[],
  edges: LayoutUnitEdge[],
  direction: FlowDirection,
  opts: {
    baseGapX: number;
    baseGapY: number;
    crossGapX: number;
    crossGapY: number;
    minEdgeLabelPadX?: number;
    minEdgeLabelPadY?: number;
    isComponentPass?: boolean;
  },
): LayeredUnitsResult {
  const pos = new Map<string, { x: number; y: number }>();
  if (units.length === 0) {
    return { pos, width: 0, height: 0, backEdges: new Set() };
  }

  const unitMap = new Map<string, LayoutUnit>();
  const rawInDeg = new Map<string, number>();
  const rawAdj = new Map<string, string[]>();
  const undirAdj = new Map<string, string[]>();
  for (const u of units) {
    unitMap.set(u.id, u);
    rawInDeg.set(u.id, 0);
    rawAdj.set(u.id, []);
    undirAdj.set(u.id, []);
  }
  const validEdges: LayoutUnitEdge[] = [];
  for (const e of edges) {
    if (e.from === e.to || !unitMap.has(e.from) || !unitMap.has(e.to)) continue;
    validEdges.push(e);
    rawAdj.get(e.from)!.push(e.to);
    rawInDeg.set(e.to, (rawInDeg.get(e.to) ?? 0) + 1);
    undirAdj.get(e.from)!.push(e.to);
    undirAdj.get(e.to)!.push(e.from);
  }

  const isHorizontalDir = direction === "LR" || direction === "RL";
  const isReversedDir = direction === "RL" || direction === "BT";

  // In LR/RL subgraphs, isolated nodes (no internal edges) MUST expand horizontally side-by-side
  // rather than stacking vertically into a narrow single column.
  if (isHorizontalDir && validEdges.length === 0 && units.length > 1) {
    return layoutUnitsHorizontalRowWrap(
      units,
      isReversedDir,
      Math.max(40, opts.crossGapX),
      Math.max(36, opts.crossGapY),
    );
  }

  // If LR/RL contains multiple disconnected components (e.g. short pairs + isolated nodes),
  // lay out each component independently and arrange compact components horizontally side-by-side.
  if (isHorizontalDir && !opts.isComponentPass && units.length > 1) {
    const seenComp = new Set<string>();
    const components: LayoutUnit[][] = [];
    for (const u of units) {
      if (seenComp.has(u.id)) continue;
      const compIds = new Set<string>();
      const q = [u.id];
      seenComp.add(u.id);
      while (q.length > 0) {
        const cur = q.shift()!;
        compIds.add(cur);
        for (const nb of undirAdj.get(cur) ?? []) {
          if (!seenComp.has(nb)) {
            seenComp.add(nb);
            q.push(nb);
          }
        }
      }
      components.push(units.filter((x) => compIds.has(x.id)));
    }

    if (components.length > 1) {
      const compResults = components.map((compUnits, idx) => {
        const compSet = new Set(compUnits.map((u) => u.id));
        const compEdges = validEdges.filter((e) => compSet.has(e.from) && compSet.has(e.to));
        const laid = layoutUnitsLayered(compUnits, compEdges, direction, {
          ...opts,
          isComponentPass: true,
        });
        return { id: `comp_${idx}`, units: compUnits, laid };
      });
      const hasIsolated = components.some((c) => c.length === 1);
      const maxCompSize = components.reduce((m, c) => Math.max(m, c.length), 0);
      if (hasIsolated || maxCompSize <= 2) {
        const compBoxes: LayoutUnit[] = compResults.map((c) => ({
          id: c.id,
          width: c.laid.width,
          height: c.laid.height,
        }));
        const arranged = layoutUnitsHorizontalRowWrap(
          compBoxes,
          isReversedDir,
          Math.max(48, opts.crossGapX),
          Math.max(40, opts.crossGapY),
        );
        const mergedPos = new Map<string, { x: number; y: number }>();
        const mergedBack = new Set<string>();
        for (const c of compResults) {
          const cp = arranged.pos.get(c.id) ?? { x: 0, y: 0 };
          for (const bk of c.laid.backEdges) mergedBack.add(bk);
          for (const u of c.units) {
            const up = c.laid.pos.get(u.id) ?? { x: 0, y: 0 };
            mergedPos.set(u.id, { x: cp.x + up.x, y: cp.y + up.y });
          }
        }
        return {
          pos: mergedPos,
          width: arranged.width,
          height: arranged.height,
          backEdges: mergedBack,
        };
      }
    }
  }

  // 1. DFS cycle breaking to identify back-edges without inflating ranks
  const visitState = new Map<string, 0 | 1 | 2>();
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
  for (const u of units) {
    if ((rawInDeg.get(u.id) ?? 0) === 0 && (visitState.get(u.id) ?? 0) === 0) {
      dfsBreakCycles(u.id);
    }
  }
  for (const u of units) {
    if ((visitState.get(u.id) ?? 0) === 0) {
      dfsBreakCycles(u.id);
    }
  }

  // 2. Acyclic DAG longest-path rank assignment via Kahn topological sort
  const dagInDeg = new Map<string, number>();
  const dagAdj = new Map<string, string[]>();
  for (const u of units) {
    dagInDeg.set(u.id, 0);
    dagAdj.set(u.id, []);
  }
  const seenDag = new Set<string>();
  for (const e of edges) {
    if (e.from === e.to || !unitMap.has(e.from) || !unitMap.has(e.to)) continue;
    const key = `${e.from}>${e.to}`;
    if (backEdges.has(key) || seenDag.has(key)) continue;
    seenDag.add(key);
    dagAdj.get(e.from)!.push(e.to);
    dagInDeg.set(e.to, (dagInDeg.get(e.to) ?? 0) + 1);
  }

  const rank = new Map<string, number>();
  const queue: string[] = [];
  for (const u of units) {
    if ((dagInDeg.get(u.id) ?? 0) === 0) {
      rank.set(u.id, 0);
      queue.push(u.id);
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
      if (rem === 0) queue.push(v);
    }
  }
  for (const u of units) {
    if (!rank.has(u.id)) rank.set(u.id, 0);
  }

  // 3. Dense rank compression (`0, 1, 2, ...`)
  const distinctRanks = Array.from(new Set(rank.values())).sort((a, b) => a - b);
  const rankMap = new Map<number, number>();
  distinctRanks.forEach((rawR, idx) => rankMap.set(rawR, idx));

  const isHorizontal = direction === "LR" || direction === "RL";
  const reversed = direction === "RL" || direction === "BT";
  const maxRank = Math.max(0, distinctRanks.length - 1);

  const layers: LayoutUnit[][] = Array.from({ length: maxRank + 1 }, () => []);
  const unitLayer = new Map<string, number>();
  for (const u of units) {
    const denseR = rankMap.get(rank.get(u.id) ?? 0) ?? 0;
    const layer = reversed ? maxRank - denseR : denseR;
    layers[layer]!.push(u);
    unitLayer.set(u.id, layer);
  }

  // Pre-measure adjacent-layer & intra-layer edge label pills
  const interLayerPill = new Map<string, { maxW: number; maxH: number }>();
  const intraPairMaxW = new Map<string, number>();
  for (const e of edges) {
    if (!e.pillW && !e.pillH) continue;
    const la = unitLayer.get(e.from);
    const lb = unitLayer.get(e.to);
    if (la === undefined || lb === undefined) continue;
    if (Math.abs(la - lb) === 1) {
      const k = `${Math.min(la, lb)}-${Math.max(la, lb)}`;
      const prev = interLayerPill.get(k);
      interLayerPill.set(k, {
        maxW: Math.max(prev?.maxW ?? 0, e.pillW ?? 0),
        maxH: Math.max(prev?.maxH ?? 0, e.pillH ?? 0),
      });
    } else if (la === lb) {
      const pairKey = e.from < e.to ? `${e.from}|${e.to}` : `${e.to}|${e.from}`;
      intraPairMaxW.set(pairKey, Math.max(intraPairMaxW.get(pairKey) ?? 0, e.pillW ?? 0));
    }
  }

  const padLabelX = opts.minEdgeLabelPadX ?? 32;
  const padLabelY = opts.minEdgeLabelPadY ?? 36;

  if (isHorizontal) {
    const colW = layers.map((bucket) => bucket.reduce((acc, u) => Math.max(acc, u.width), 0));
    const colGap: number[] = [];
    for (let c = 0; c < layers.length - 1; c++) {
      const span = interLayerPill.get(`${c}-${c + 1}`);
      let gap = opts.baseGapX;
      if (span && span.maxW > 0) gap = Math.max(gap, span.maxW + padLabelX);
      colGap.push(gap);
    }

    const colX: number[] = [];
    let curX = 0;
    for (let c = 0; c < layers.length; c++) {
      colX.push(curX);
      curX += colW[c]! + (colGap[c] ?? 0);
    }
    const totalW = curX;

    const colYs: number[][] = [];
    const colTotalH: number[] = [];
    for (let c = 0; c < layers.length; c++) {
      const bucket = layers[c]!;
      const ys: number[] = [];
      let curY = 0;
      for (let i = 0; i < bucket.length; i++) {
        if (i > 0) curY += opts.crossGapY;
        ys.push(curY);
        curY += bucket[i]!.height;
      }
      colYs.push(ys);
      colTotalH.push(curY);
    }
    const totalH = colTotalH.reduce((a, b) => Math.max(a, b), 0);

    for (let c = 0; c < layers.length; c++) {
      const bucket = layers[c]!;
      const ys = colYs[c]!;
      const yOffset = Math.round((totalH - colTotalH[c]!) / 2);
      for (let i = 0; i < bucket.length; i++) {
        const u = bucket[i]!;
        pos.set(u.id, {
          x: Math.round(colX[c]! + (colW[c]! - u.width) / 2),
          y: Math.round(yOffset + ys[i]!),
        });
      }
    }
    return { pos, width: totalW, height: totalH, backEdges };
  }

  // Vertical (`TD` / `TB` / `BT`)
  const rowH = layers.map((bucket) => bucket.reduce((acc, u) => Math.max(acc, u.height), 0));
  const rowGap: number[] = [];
  for (let r = 0; r < layers.length - 1; r++) {
    const span = interLayerPill.get(`${r}-${r + 1}`);
    let gap = opts.baseGapY;
    if (span && span.maxH > 0) gap = Math.max(gap, span.maxH + padLabelY);
    rowGap.push(gap);
  }

  const rowY: number[] = [];
  let curY = 0;
  for (let r = 0; r < layers.length; r++) {
    rowY.push(curY);
    curY += rowH[r]! + (rowGap[r] ?? 0);
  }
  const totalH = curY;

  const rowXs: number[][] = [];
  const rowTotalW: number[] = [];
  for (let r = 0; r < layers.length; r++) {
    const bucket = layers[r]!;
    const xs: number[] = [];
    let curX = 0;
    for (let i = 0; i < bucket.length; i++) {
      const u = bucket[i]!;
      if (i > 0) {
        const prev = bucket[i - 1]!;
        let gapX = opts.crossGapX;
        const pairKey = prev.id < u.id ? `${prev.id}|${u.id}` : `${u.id}|${prev.id}`;
        const intraW = intraPairMaxW.get(pairKey);
        if (intraW) gapX = Math.max(gapX, intraW + padLabelX);
        curX += gapX;
      }
      xs.push(curX);
      curX += u.width;
    }
    rowXs.push(xs);
    rowTotalW.push(curX);
  }
  const totalW = rowTotalW.reduce((a, b) => Math.max(a, b), 0);

  for (let r = 0; r < layers.length; r++) {
    const bucket = layers[r]!;
    const xs = rowXs[r]!;
    const xOffset = Math.round((totalW - rowTotalW[r]!) / 2);
    for (let i = 0; i < bucket.length; i++) {
      const u = bucket[i]!;
      pos.set(u.id, {
        x: Math.round(xOffset + xs[i]!),
        y: Math.round(rowY[r]! + (rowH[r]! - u.height) / 2),
      });
    }
  }
  return { pos, width: totalW, height: totalH, backEdges };
}

interface CompoundLayoutResult {
  posMap: Map<string, PositionedNode>;
  backEdgeKeys: Set<string>;
  groupInnerBottomExtra: Map<string, number>;
}

function assignAutoGridCoords(
  graph: ParsedFlowGraph,
  metrics: Map<string, NodeLayoutMetric>,
  groupPadX: number,
  groupPadBottom: number,
  groupTitleInfo: Map<string, { lines: string[]; titleWidth: number; padTop: number }>,
): CompoundLayoutResult {
  const nodeList = Array.from(graph.nodes.values());
  const allExplicit = nodeList.every((n) => n.col !== undefined && n.row !== undefined);
  const posMap = new Map<string, PositionedNode>();
  const backEdgeKeys = new Set<string>();
  const groupInnerBottomExtra = new Map<string, number>();

  if (allExplicit) {
    const distinctCols = Array.from(new Set(nodeList.map((n) => n.col!))).sort((a, b) => a - b);
    const distinctRows = Array.from(new Set(nodeList.map((n) => n.row!))).sort((a, b) => a - b);
    const colIndex = new Map<number, number>();
    const rowIndex = new Map<number, number>();
    distinctCols.forEach((v, i) => colIndex.set(v, i));
    distinctRows.forEach((v, i) => rowIndex.set(v, i));

    const colW = new Array<number>(distinctCols.length).fill(MIN_BOX_W);
    const rowH = new Array<number>(distinctRows.length).fill(MIN_BOX_H);
    for (const n of nodeList) {
      const m = metrics.get(n.id)!;
      const ci = colIndex.get(n.col!)!;
      const ri = rowIndex.get(n.row!)!;
      colW[ci] = Math.max(colW[ci]!, m.width);
      rowH[ri] = Math.max(rowH[ri]!, m.height);
    }

    const colGap = new Array<number>(Math.max(0, distinctCols.length - 1)).fill(BASE_GAP_X);
    const rowGap = new Array<number>(Math.max(0, distinctRows.length - 1)).fill(BASE_GAP_Y);
    for (const e of graph.edges) {
      const a = graph.nodes.get(e.from);
      const b = graph.nodes.get(e.to);
      if (!a || !b) continue;
      const pill = measureEdgeLabelPill(e.label);
      if (!pill) continue;
      const ac = colIndex.get(a.col!)!;
      const bc = colIndex.get(b.col!)!;
      const ar = rowIndex.get(a.row!)!;
      const br = rowIndex.get(b.row!)!;
      if (Math.abs(ac - bc) === 1 && ar === br) {
        const idx = Math.min(ac, bc);
        colGap[idx] = Math.max(colGap[idx]!, pill.width + 30);
      } else if (Math.abs(ar - br) === 1 && ac === bc) {
        const idx = Math.min(ar, br);
        rowGap[idx] = Math.max(rowGap[idx]!, pill.height + 32);
      }
    }

    const colX: number[] = [];
    let cx = PAD;
    for (let i = 0; i < distinctCols.length; i++) {
      colX.push(cx);
      cx += colW[i]! + (colGap[i] ?? 0);
    }
    const rowY: number[] = [];
    let cy = PAD;
    for (let i = 0; i < distinctRows.length; i++) {
      rowY.push(cy);
      cy += rowH[i]! + (rowGap[i] ?? 0);
    }

    for (const n of nodeList) {
      const m = metrics.get(n.id)!;
      const ci = colIndex.get(n.col!)!;
      const ri = rowIndex.get(n.row!)!;
      posMap.set(n.id, {
        x: Math.round(colX[ci]! + (colW[ci]! - m.width) / 2),
        y: Math.round(rowY[ri]! + (rowH[ri]! - m.height) / 2),
        width: m.width,
        height: m.height,
        metric: m,
      });
    }
    return { posMap, backEdgeKeys, groupInnerBottomExtra };
  }

  // Identify active non-empty top-level subgraphs (skip groups strictly nested inside another group)
  const nonEmptyGroups = graph.groups.filter((g) => g.nodeIds.some((id) => graph.nodes.has(id)));
  const topLevelGroups: FlowGroupSpec[] = [];
  for (const g of nonEmptyGroups) {
    const memberSet = new Set(g.nodeIds.filter((id) => graph.nodes.has(id)));
    const isNestedInsideOther = nonEmptyGroups.some((other) => {
      if (other.id === g.id) return false;
      const otherSet = new Set(other.nodeIds.filter((id) => graph.nodes.has(id)));
      if (otherSet.size <= memberSet.size) return false;
      for (const id of memberSet) {
        if (!otherSet.has(id)) return false;
      }
      return true;
    });
    if (!isNestedInsideOther) {
      topLevelGroups.push(g);
    }
  }

  // Case 1: Flat graph without subgraphs -> direct single-pass layered grid layout
  if (topLevelGroups.length === 0) {
    const units: LayoutUnit[] = nodeList.map((n) => {
      const m = metrics.get(n.id)!;
      return { id: n.id, width: m.width, height: m.height };
    });
    const unitEdges: LayoutUnitEdge[] = graph.edges.map((e) => {
      const pill = measureEdgeLabelPill(e.label);
      return { from: e.from, to: e.to, pillW: pill?.width, pillH: pill?.height };
    });
    const laid = layoutUnitsLayered(units, unitEdges, graph.direction, {
      baseGapX: BASE_GAP_X,
      baseGapY: BASE_GAP_Y,
      crossGapX: CROSS_GAP_X,
      crossGapY: CROSS_GAP_Y,
    });
    for (const key of laid.backEdges) backEdgeKeys.add(key);
    for (const n of nodeList) {
      const p = laid.pos.get(n.id) ?? { x: 0, y: 0 };
      const m = metrics.get(n.id)!;
      posMap.set(n.id, {
        x: PAD + p.x,
        y: PAD + p.y,
        width: m.width,
        height: m.height,
        metric: m,
      });
    }
    return { posMap, backEdgeKeys, groupInnerBottomExtra };
  }

  // Case 2: Hierarchical compound layout
  // Step A: Lay out every top-level subgraph independently using its own local `direction`
  const nodeToMacro = new Map<string, string>();
  const macroUnits: LayoutUnit[] = [];
  const innerLayouts = new Map<
    string,
    {
      grp: FlowGroupSpec;
      laid: LayeredUnitsResult;
      macroW: number;
      macroH: number;
      padTop: number;
      memberIds: string[];
    }
  >();

  // Assign each node to at most one top-level macro cluster
  for (const grp of topLevelGroups) {
    const memberIds: string[] = [];
    for (const id of grp.nodeIds) {
      if (graph.nodes.has(id) && !nodeToMacro.has(id)) {
        nodeToMacro.set(id, `cluster:${grp.id}`);
        memberIds.push(id);
      }
    }
    if (memberIds.length === 0) continue;

    const memberSet = new Set(memberIds);
    const localDir = grp.direction ?? graph.direction;
    const innerUnits: LayoutUnit[] = memberIds.map((id) => {
      const m = metrics.get(id)!;
      return { id, width: m.width, height: m.height };
    });
    const innerEdges: LayoutUnitEdge[] = [];
    for (const e of graph.edges) {
      if (memberSet.has(e.from) && memberSet.has(e.to)) {
        const pill = measureEdgeLabelPill(e.label);
        innerEdges.push({ from: e.from, to: e.to, pillW: pill?.width, pillH: pill?.height });
      }
    }

    const laid = layoutUnitsLayered(innerUnits, innerEdges, localDir, {
      baseGapX: 84,
      baseGapY: 56,
      crossGapX: 48,
      crossGapY: 40,
      minEdgeLabelPadX: 30,
      minEdgeLabelPadY: 32,
    });

    for (const bk of laid.backEdges) backEdgeKeys.add(bk);

    // Reserve extra bottom clearance inside horizontal subgraphs for intra-group back-edges & reverse labels
    const isLocalHoriz = localDir === "LR" || localDir === "RL";
    let extraBottom = 0;
    if (isLocalHoriz) {
      const innerEdgeSet = new Set(innerEdges.map((ie) => `${ie.from}>${ie.to}`));
      for (const e of graph.edges) {
        if (!memberSet.has(e.from) || !memberSet.has(e.to)) continue;
        const pa = laid.pos.get(e.from);
        const pb = laid.pos.get(e.to);
        if (!pa || !pb) continue;
        const ma = metrics.get(e.from)!;
        const mb = metrics.get(e.to)!;
        if (pb.x + mb.width < pa.x) {
          const minX = Math.min(pa.x, pb.x);
          const maxX = Math.max(pa.x + ma.width, pb.x + mb.width);
          const blocked = memberIds.some((mid) => {
            if (mid === e.from || mid === e.to) return false;
            const pm = laid.pos.get(mid)!;
            const mm = metrics.get(mid)!;
            return pm.x + mm.width > minX + 4 && pm.x < maxX - 4;
          });
          if (blocked) {
            extraBottom = Math.max(extraBottom, 38);
          } else if (innerEdgeSet.has(`${e.to}>${e.from}`)) {
            const pill = measureEdgeLabelPill(e.label);
            if (pill) {
              const lowerEdgeY = Math.max(pa.y + ma.height / 2, pb.y + mb.height / 2) + 15;
              const neededBottom = lowerEdgeY + pill.height + 10;
              const currentBottom = laid.height + groupPadBottom;
              if (neededBottom > currentBottom) {
                extraBottom = Math.max(extraBottom, Math.ceil(neededBottom - currentBottom + 6));
              }
            }
          }
        }
      }
    }
    if (extraBottom > 0) {
      groupInnerBottomExtra.set(grp.id, extraBottom);
    }

    const info = groupTitleInfo.get(grp.id)!;
    const macroW = Math.max(laid.width + groupPadX * 2, info.titleWidth + 36);
    const macroH = laid.height + info.padTop + groupPadBottom + extraBottom;
    const macroId = `cluster:${grp.id}`;
    innerLayouts.set(macroId, {
      grp,
      laid,
      macroW,
      macroH,
      padTop: info.padTop,
      memberIds,
    });
    macroUnits.push({ id: macroId, width: macroW, height: macroH });
  }

  // Add standalone nodes (outside any subgraph) in declaration order interspersed with clusters
  const orderedMacroUnits: LayoutUnit[] = [];
  const emittedMacros = new Set<string>();
  for (const n of nodeList) {
    const macroId = nodeToMacro.get(n.id);
    if (macroId) {
      if (!emittedMacros.has(macroId)) {
        emittedMacros.add(macroId);
        const found = macroUnits.find((u) => u.id === macroId);
        if (found) orderedMacroUnits.push(found);
      }
    } else {
      const m = metrics.get(n.id)!;
      const singleId = `node:${n.id}`;
      nodeToMacro.set(n.id, singleId);
      orderedMacroUnits.push({ id: singleId, width: m.width, height: m.height });
    }
  }

  // Step B: Project cross-unit edges onto macro units and lay out outer graph with rigid box clearances
  const macroEdges: LayoutUnitEdge[] = [];
  const macroPairCounts = new Map<string, number>();
  let maxMacroFan = 1;
  for (const e of graph.edges) {
    const mf = nodeToMacro.get(e.from);
    const mt = nodeToMacro.get(e.to);
    if (!mf || !mt || mf === mt) continue;
    const pill = measureEdgeLabelPill(e.label);
    macroEdges.push({ from: mf, to: mt, pillW: pill?.width, pillH: pill?.height });
    if (pill) {
      const pk = `${mf}>${mt}`;
      const nextCnt = (macroPairCounts.get(pk) ?? 0) + 1;
      macroPairCounts.set(pk, nextCnt);
      maxMacroFan = Math.max(maxMacroFan, nextCnt);
    }
  }

  const macroLaid = layoutUnitsLayered(orderedMacroUnits, macroEdges, graph.direction, {
    baseGapX: maxMacroFan >= 2 ? 108 : 96,
    baseGapY: maxMacroFan >= 2 ? 96 : 74,
    crossGapX: 54,
    crossGapY: 48,
    minEdgeLabelPadX: maxMacroFan >= 2 ? 52 : 40,
    minEdgeLabelPadY: maxMacroFan >= 2 ? 68 : 48,
  });

  // Record original node-level back-edges for any macro back-edge
  for (const e of graph.edges) {
    const mf = nodeToMacro.get(e.from);
    const mt = nodeToMacro.get(e.to);
    if (mf && mt && mf !== mt && macroLaid.backEdges.has(`${mf}>${mt}`)) {
      backEdgeKeys.add(`${e.from}>${e.to}`);
    }
  }

  // Step C: Expand macro coordinates back to every individual node
  for (const unit of orderedMacroUnits) {
    const mp = macroLaid.pos.get(unit.id) ?? { x: 0, y: 0 };
    const cluster = innerLayouts.get(unit.id);
    if (cluster) {
      const innerOffsetX = Math.max(groupPadX, Math.round((cluster.macroW - cluster.laid.width) / 2));
      for (const id of cluster.memberIds) {
        const lp = cluster.laid.pos.get(id) ?? { x: 0, y: 0 };
        const m = metrics.get(id)!;
        posMap.set(id, {
          x: PAD + mp.x + innerOffsetX + lp.x,
          y: PAD + mp.y + cluster.padTop + lp.y,
          width: m.width,
          height: m.height,
          metric: m,
        });
      }
    } else if (unit.id.startsWith("node:")) {
      const nid = unit.id.slice(5);
      const m = metrics.get(nid)!;
      posMap.set(nid, {
        x: PAD + mp.x,
        y: PAD + mp.y,
        width: m.width,
        height: m.height,
        metric: m,
      });
    }
  }

  return { posMap, backEdgeKeys, groupInnerBottomExtra };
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

function rectsOverlap(a: DiagramRect, b: DiagramRect, pad = 0): boolean {
  return (
    a.x < b.x + b.width + pad &&
    b.x < a.x + a.width + pad &&
    a.y < b.y + b.height + pad &&
    b.y < a.y + a.height + pad
  );
}

function renderFlowGraphToSvg(graph: ParsedFlowGraph): { svgSource: string; layoutMeta: DiagramLayoutMeta } {
  const metrics = new Map<string, NodeLayoutMetric>();
  for (const node of graph.nodes.values()) {
    metrics.set(node.id, computeNodeMetric(node));
  }

  const groupPadX = 20;
  const groupPadBottom = 18;
  const groupTitleInfo = new Map<string, { lines: string[]; titleWidth: number; padTop: number }>();
  for (const grp of graph.groups) {
    groupTitleInfo.set(grp.id, computeGroupTitlePadTop(grp));
  }

  const { posMap, backEdgeKeys, groupInnerBottomExtra } = assignAutoGridCoords(
    graph,
    metrics,
    groupPadX,
    groupPadBottom,
    groupTitleInfo,
  );
  const titleOffset = graph.title ? 30 : 0;

  // Helper to compute exact subgraph outer frame from current node coordinates
  const computeGroupFrame = (grp: FlowGroupSpec): {
    rx: number;
    ry: number;
    rw: number;
    rh: number;
    titleRect: DiagramRect;
    info: { lines: string[]; titleWidth: number; padTop: number };
  } | null => {
    let gx1 = Infinity;
    let gy1 = Infinity;
    let gx2 = -Infinity;
    let gy2 = -Infinity;
    for (const id of grp.nodeIds) {
      const p = posMap.get(id);
      if (!p) continue;
      gx1 = Math.min(gx1, p.x);
      gy1 = Math.min(gy1, p.y);
      gx2 = Math.max(gx2, p.x + p.width);
      gy2 = Math.max(gy2, p.y + p.height);
    }
    if (!Number.isFinite(gx1)) return null;
    const info = groupTitleInfo.get(grp.id)!;
    const extraBot = groupInnerBottomExtra.get(grp.id) ?? 0;
    const rx = gx1 - groupPadX;
    const ry = gy1 - info.padTop;
    const rw = Math.max(gx2 - gx1 + groupPadX * 2, info.titleWidth + 36);
    const rh = gy2 - gy1 + info.padTop + groupPadBottom + extraBot;
    const titleH = info.lines.length * GROUP_LABEL_LINE_H;
    const titleRect: DiagramRect = {
      x: rx + 10,
      y: ry + 8,
      width: info.titleWidth + 8,
      height: titleH + 8,
    };
    return { rx, ry, rw, rh, titleRect, info };
  };

  // Pre-classify corridor back-edges so we can reserve exact left-corridor margin in a single shift pass
  const edgePairs = new Set(graph.edges.map((e) => `${e.from}>${e.to}`));
  const isOuterHorizontal = graph.direction === "LR" || graph.direction === "RL";
  const isOuterReversed = graph.direction === "RL" || graph.direction === "BT";

  const hasHorizontalBlocker = (a: PositionedNode, b: PositionedNode): boolean => {
    const minX = Math.min(a.x + a.width, b.x + b.width);
    const maxX = Math.max(a.x, b.x);
    if (maxX <= minX + 4) return false;
    const bandTop = Math.min(a.y, b.y) - 6;
    const bandBot = Math.max(a.y + a.height, b.y + b.height) + 6;
    for (const p of posMap.values()) {
      if (p === a || p === b) continue;
      const overlapX = p.x + p.width > minX + 4 && p.x < maxX - 4;
      const overlapY = p.y + p.height > bandTop && p.y < bandBot;
      if (overlapX && overlapY) return true;
    }
    return false;
  };

  // Compute preliminary horizontal center before shifting
  let preMinX = Infinity;
  let preMaxX = -Infinity;
  let preMinY = Infinity;
  for (const pos of posMap.values()) {
    preMinX = Math.min(preMinX, pos.x);
    preMaxX = Math.max(preMaxX, pos.x + pos.width);
    preMinY = Math.min(preMinY, pos.y);
  }
  for (const grp of graph.groups) {
    const frame = computeGroupFrame(grp);
    if (!frame) continue;
    preMinX = Math.min(preMinX, frame.rx);
    preMaxX = Math.max(preMaxX, frame.rx + frame.rw);
    preMinY = Math.min(preMinY, frame.ry);
  }
  const preMidX = (preMinX + preMaxX) / 2;

  type CorridorSide = "left" | "right" | "bottom";
  const edgeCorridorPlan = new Map<number, { side: CorridorSide; lane: number }>();
  const leftLanes: { idx: number; pillW: number }[] = [];
  const rightLanes: { idx: number; pillW: number }[] = [];
  const bottomLanes: { idx: number; pillH: number; groupId?: string }[] = [];

  graph.edges.forEach((e, idx) => {
    const a = posMap.get(e.from);
    const b = posMap.get(e.to);
    if (!a || !b || e.from === e.to) return;
    const acx = a.x + a.width / 2;
    const acy = a.y + a.height / 2;
    const bcx = b.x + b.width / 2;
    const bcy = b.y + b.height / 2;
    const sameRow = Math.abs(acy - bcy) < 10;
    const hasReverse = edgePairs.has(`${e.to}>${e.from}`);
    const pill = measureEdgeLabelPill(e.label);

    // 1. Vertical upward back-edge in TD/TB (or downward in BT), including inside a vertical subgraph
    const na = graph.nodes.get(e.from);
    const nb = graph.nodes.get(e.to);
    const sharedGrpSpec =
      na?.group && na.group === nb?.group
        ? graph.groups.find((g) => g.id === na.group)
        : undefined;
    const effDir = sharedGrpSpec?.direction ?? graph.direction;
    const effHorizontal = effDir === "LR" || effDir === "RL";
    const effReversed = effDir === "RL" || effDir === "BT";

    const isVerticalBack =
      !effHorizontal &&
      !sameRow &&
      (effReversed ? bcy > acy + 12 : bcy < acy - 12);

    if (isVerticalBack) {
      const avgX = (acx + bcx) / 2;
      let side: "left" | "right" = avgX < preMidX - 24 ? "left" : "right";
      // Balance corridors if one side gets crowded while the other is unused
      if (side === "right" && rightLanes.length >= 2 && leftLanes.length === 0) {
        side = "left";
      } else if (side === "left" && leftLanes.length >= 2 && rightLanes.length === 0) {
        side = "right";
      }
      if (side === "left") {
        edgeCorridorPlan.set(idx, { side: "left", lane: leftLanes.length });
        leftLanes.push({ idx, pillW: pill?.width ?? 0 });
      } else {
        edgeCorridorPlan.set(idx, { side: "right", lane: rightLanes.length });
        rightLanes.push({ idx, pillW: pill?.width ?? 0 });
      }
      return;
    }

    // 2. Horizontal back-edge that crosses an intermediate node (e.g. D3 -.-> D1 over D2, or LR multi-col back-edge)
    const isHorizBack =
      sameRow &&
      (isOuterReversed ? bcx > acx + 12 : bcx < acx - 12) &&
      (hasHorizontalBlocker(a, b) || (!hasReverse && backEdgeKeys.has(`${e.from}>${e.to}`)));

    const isOuterLrBack =
      isOuterHorizontal &&
      !sameRow &&
      (isOuterReversed ? bcx > acx + 12 : bcx < acx - 12) &&
      backEdgeKeys.has(`${e.from}>${e.to}`);

    if (isHorizBack || isOuterLrBack) {
      const na = graph.nodes.get(e.from);
      const nb = graph.nodes.get(e.to);
      const sharedGroup = na?.group && na.group === nb?.group ? na.group : undefined;
      edgeCorridorPlan.set(idx, { side: "bottom", lane: bottomLanes.length });
      bottomLanes.push({ idx, pillH: pill?.height ?? 20, groupId: sharedGroup });
    }
  });

  // Compute exact left-corridor horizontal offsets & reserve margin so all coordinates stay >= PAD
  const leftLaneOffsets: number[] = [];
  let leftCursor = 40;
  let leftOuterReserve = 0;
  for (let i = 0; i < leftLanes.length; i++) {
    const halfPill = Math.ceil((leftLanes[i]!.pillW || 0) / 2);
    const offset = Math.max(leftCursor, 36 + halfPill);
    leftLaneOffsets.push(offset);
    leftOuterReserve = Math.max(leftOuterReserve, offset + halfPill + 14);
    leftCursor = offset + Math.max(40, halfPill + 24);
  }

  const rightLaneOffsets: number[] = [];
  let rightCursor = 40;
  for (let i = 0; i < rightLanes.length; i++) {
    const halfPill = Math.ceil((rightLanes[i]!.pillW || 0) / 2);
    const offset = Math.max(rightCursor, 36 + halfPill);
    rightLaneOffsets.push(offset);
    rightCursor = offset + Math.max(40, halfPill + 24);
  }

  // Single unified shift pass placing all content cleanly inside positive viewport coordinates
  const shiftX = Math.max(0, PAD + leftOuterReserve - preMinX);
  const shiftY = Math.max(0, PAD + titleOffset - preMinY);
  for (const pos of posMap.values()) {
    pos.x += shiftX;
    pos.y += shiftY;
  }

  // Track true visual extents across nodes, groups, corridors & edge labels
  let globalMinX = Infinity;
  let globalMinY = Infinity;
  let maxX = 320;
  let maxY = 180;
  let contentMinX = Infinity;
  let contentMaxX = -Infinity;
  let contentMaxY = -Infinity;
  for (const pos of posMap.values()) {
    globalMinX = Math.min(globalMinX, pos.x);
    globalMinY = Math.min(globalMinY, pos.y);
    contentMinX = Math.min(contentMinX, pos.x);
    contentMaxX = Math.max(contentMaxX, pos.x + pos.width);
    contentMaxY = Math.max(contentMaxY, pos.y + pos.height);
    maxX = Math.max(maxX, pos.x + pos.width + PAD);
    maxY = Math.max(maxY, pos.y + pos.height + PAD);
  }

  // 1. Subgraph dashed boundary frames & exact title rectangles
  const groupSvgs: string[] = [];
  const groupMetas: DiagramGroupBox[] = [];
  const groupFrameMap = new Map<string, DiagramGroupBox>();
  const titleObstacles: DiagramRect[] = [];

  for (const grp of graph.groups) {
    const frame = computeGroupFrame(grp);
    if (!frame) continue;
    const { rx, ry, rw, rh, titleRect, info } = frame;

    globalMinX = Math.min(globalMinX, rx);
    globalMinY = Math.min(globalMinY, ry);
    contentMinX = Math.min(contentMinX, rx);
    contentMaxX = Math.max(contentMaxX, rx + rw);
    contentMaxY = Math.max(contentMaxY, ry + rh);
    maxX = Math.max(maxX, rx + rw + PAD);
    maxY = Math.max(maxY, ry + rh + PAD);

    const headerCenterY = ry + 12 + (info.lines.length * GROUP_LABEL_LINE_H) / 2;
    const titleTextSvg = renderMultilineTextSvg(info.lines, {
      x: rx + 12,
      centerY: headerCenterY,
      fontSize: GROUP_LABEL_FONT_SIZE,
      lineHeight: GROUP_LABEL_LINE_H,
      fontWeight: "600",
      fill: "var(--text-muted)",
      dominantBaseline: "middle",
    });

    groupSvgs.push(
      `<g>` +
        `<rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" rx="10" fill="var(--surface)" fill-opacity="0.45" stroke="var(--border)" stroke-width="1.25" stroke-dasharray="5 4"/>` +
        titleTextSvg +
        `</g>`,
    );

    const gBox: DiagramGroupBox = {
      id: grp.id,
      label: grp.label,
      ...(grp.direction ? { direction: grp.direction } : {}),
      lines: info.lines,
      x: rx,
      y: ry,
      width: rw,
      height: rh,
      titleRect,
    };
    groupMetas.push(gBox);
    groupFrameMap.set(grp.id, gBox);
    titleObstacles.push(titleRect);
  }

  const nodeObstacles: DiagramRect[] = Array.from(posMap.values()).map((p) => ({
    x: p.x,
    y: p.y,
    width: p.width,
    height: p.height,
  }));
  const placedLabelRects: DiagramRect[] = [];

  const placeEdgeLabel = (
    candidates: Array<{ x: number; y: number }>,
    pill: { width: number; height: number },
  ): { x: number; y: number; rect: DiagramRect } => {
    const makeRect = (cx: number, cy: number): DiagramRect => ({
      x: cx - pill.width / 2,
      y: cy - pill.height / 2,
      width: pill.width,
      height: pill.height,
    });

    const isFree = (rect: DiagramRect, titlePad: number, nodePad: number, labelPad: number): boolean => {
      if (titleObstacles.some((t) => rectsOverlap(rect, t, titlePad))) return false;
      if (nodeObstacles.some((n) => rectsOverlap(rect, n, nodePad))) return false;
      if (placedLabelRects.some((l) => rectsOverlap(rect, l, labelPad))) return false;
      return true;
    };

    // Pass 1: primary candidates along the edge with comfortable padding
    for (const c of candidates) {
      const rect = makeRect(c.x, c.y);
      if (isFree(rect, 5, 4, 4)) {
        placedLabelRects.push(rect);
        return { x: c.x, y: c.y, rect };
      }
    }

    // Pass 2: systematic 2D spiral search around primary anchor to guarantee 0-overlap even under heavy fan-in/fan-out
    const anchor = candidates[0] ?? { x: contentMaxX + 40, y: PAD + 40 };
    const stepX = Math.max(36, Math.round(pill.width * 0.45));
    const stepY = Math.max(26, pill.height + 6);
    for (let ring = 1; ring <= 8; ring++) {
      const ringPts: Array<{ x: number; y: number }> = [];
      for (let dy = -ring; dy <= ring; dy++) {
        for (let dx = -ring; dx <= ring; dx++) {
          if (Math.abs(dx) !== ring && Math.abs(dy) !== ring) continue;
          ringPts.push({
            x: Math.round(anchor.x + dx * stepX),
            y: Math.round(anchor.y + dy * stepY),
          });
        }
      }
      // Prefer candidates closest to the edge anchor
      ringPts.sort(
        (p1, p2) =>
          Math.hypot(p1.x - anchor.x, p1.y - anchor.y) - Math.hypot(p2.x - anchor.x, p2.y - anchor.y),
      );
      for (const c of ringPts) {
        const rect = makeRect(c.x, c.y);
        if (isFree(rect, 4, 3, 3)) {
          placedLabelRects.push(rect);
          return { x: c.x, y: c.y, rect };
        }
      }
    }

    // Pass 3: guaranteed exterior fallback on the right safe margin (strictly zero overlap)
    let fallbackY = Math.round(anchor.y);
    const fallbackX = Math.round(maxX + pill.width / 2 + 12);
    for (let k = 0; k < 40; k++) {
      const cy = fallbackY + (k % 2 === 0 ? 1 : -1) * Math.ceil(k / 2) * (pill.height + 8);
      const rect = makeRect(fallbackX, cy);
      if (isFree(rect, 4, 3, 3)) {
        placedLabelRects.push(rect);
        return { x: fallbackX, y: cy, rect };
      }
    }

    const finalRect = makeRect(fallbackX, fallbackY);
    placedLabelRects.push(finalRect);
    return { x: fallbackX, y: fallbackY, rect: finalRect };
  };

  // Pre-compute fanned port offsets for all non-corridor edges sharing a node side so parallel/converging arrows spread cleanly
  type NodeSide = "top" | "bottom" | "left" | "right";
  const sidePortLists = new Map<string, Array<{ edgeIdx: number; sortKey: number }>>();
  const edgeSides = new Map<number, { srcSide: NodeSide; dstSide: NodeSide }>();
  const nonCorridorOutDeg = new Map<string, number>();
  const nonCorridorInDeg = new Map<string, number>();

  graph.edges.forEach((e, idx) => {
    if (edgeCorridorPlan.has(idx)) return;
    const a = posMap.get(e.from);
    const b = posMap.get(e.to);
    if (!a || !b || e.from === e.to) return;
    const acx = a.x + a.width / 2;
    const acy = a.y + a.height / 2;
    const bcx = b.x + b.width / 2;
    const bcy = b.y + b.height / 2;
    const sameRow = Math.abs(acy - bcy) < 10;
    const sameCol = Math.abs(acx - bcx) < 10;

    let srcSide: NodeSide;
    let dstSide: NodeSide;
    if (sameRow || (!sameCol && isOuterHorizontal)) {
      const goingRight = bcx >= acx;
      srcSide = goingRight ? "right" : "left";
      dstSide = goingRight ? "left" : "right";
    } else {
      const goingDown = bcy >= acy;
      srcSide = goingDown ? "bottom" : "top";
      dstSide = goingDown ? "top" : "bottom";
    }
    edgeSides.set(idx, { srcSide, dstSide });
    nonCorridorOutDeg.set(e.from, (nonCorridorOutDeg.get(e.from) ?? 0) + 1);
    nonCorridorInDeg.set(e.to, (nonCorridorInDeg.get(e.to) ?? 0) + 1);

    const srcKey = `${e.from}:${srcSide}`;
    const dstKey = `${e.to}:${dstSide}`;
    const srcSort = srcSide === "top" || srcSide === "bottom" ? bcx : bcy;
    const dstSort = dstSide === "top" || dstSide === "bottom" ? acx : acy;
    const sList = sidePortLists.get(srcKey) ?? [];
    sList.push({ edgeIdx: idx, sortKey: srcSort });
    sidePortLists.set(srcKey, sList);
    const dList = sidePortLists.get(dstKey) ?? [];
    dList.push({ edgeIdx: idx, sortKey: dstSort });
    sidePortLists.set(dstKey, dList);
  });

  const fannedPortOffset = new Map<string, number>();
  for (const [key, list] of sidePortLists.entries()) {
    if (list.length <= 1) continue;
    const [nodeId, side] = key.split(":") as [string, NodeSide];
    const p = posMap.get(nodeId);
    if (!p) continue;
    list.sort((x, y) => x.sortKey - y.sortKey || x.edgeIdx - y.edgeIdx);
    const span = side === "top" || side === "bottom" ? p.width : p.height;
    const usable = Math.min(span * 0.72, (list.length - 1) * 36);
    for (let i = 0; i < list.length; i++) {
      const t = list.length === 1 ? 0 : i / (list.length - 1) - 0.5;
      fannedPortOffset.set(`${list[i]!.edgeIdx}:${key}`, Math.round(t * usable));
    }
  }

  // Port-offset counters so multiple corridor back-edges touching the same node side never collide
  const sidePortUsage = new Map<string, number>();
  const nextSidePortOffset = (nodeId: string, side: "left" | "right", nodeH: number): number => {
    const key = `${nodeId}:${side}`;
    const idx = sidePortUsage.get(key) ?? 0;
    sidePortUsage.set(key, idx + 1);
    if (idx === 0) return 0;
    const mag = Math.ceil(idx / 2) * 11;
    const sign = idx % 2 === 1 ? -1 : 1;
    return Math.max(-nodeH * 0.3, Math.min(nodeH * 0.3, sign * mag));
  };

  // Detect any unrelated node standing directly in the way of a vertical segment
  const findVerticalBlocker = (
    x: number,
    yTop: number,
    yBot: number,
    fromId: string,
    toId: string,
  ): PositionedNode | null => {
    const minY = Math.min(yTop, yBot) + 4;
    const maxY = Math.max(yTop, yBot) - 4;
    if (maxY <= minY) return null;
    for (const [id, p] of posMap.entries()) {
      if (id === fromId || id === toId) continue;
      if (x >= p.x - 4 && x <= p.x + p.width + 4 && p.y < maxY && p.y + p.height > minY) {
        return p;
      }
    }
    return null;
  };

  // Track Z-rail staggering per inter-layer horizontal corridor so parallel Z-edges don't overlap on one line
  const corridorRailUsage = new Map<string, number>();

  // 2. Orthogonal + Rounded Side-Corridor Edge Routing with Fanned Ports & Zero-Overlap Label Solver
  const edgeSvgs: string[] = [];
  const edgeMetas: DiagramEdgeMeta[] = [];
  let globalBottomLaneCursor = 0;

  graph.edges.forEach((e, idx) => {
    const a = posMap.get(e.from);
    const b = posMap.get(e.to);
    if (!a || !b || e.from === e.to) return;

    const hasReverse = edgePairs.has(`${e.to}>${e.from}`);
    const off = hasReverse ? (e.from < e.to ? -15 : 15) : 0;

    const acx = a.x + a.width / 2;
    const acy = a.y + a.height / 2;
    const bcx = b.x + b.width / 2;
    const bcy = b.y + b.height / 2;

    const pill = measureEdgeLabelPill(e.label);
    const corridor = edgeCorridorPlan.get(idx);

    let d: string;
    let endTipX: number;
    let endTipY: number;
    let endDir: "right" | "left" | "down" | "up";
    let startTipX: number;
    let startTipY: number;
    let startDir: "right" | "left" | "down" | "up";
    const labelCandidates: Array<{ x: number; y: number }> = [];
    let isBackEdge = Boolean(corridor) || backEdgeKeys.has(`${e.from}>${e.to}`);

    const sameRow = Math.abs(acy - bcy) < 10;
    const sameCol = Math.abs(acx - bcx) < 10;

    if (corridor && (corridor.side === "left" || corridor.side === "right")) {
      // Rounded outer side-corridor for upward/vertical back-edges
      isBackEdge = true;
      const isRight = corridor.side === "right";
      const laneX = isRight
        ? Math.round(contentMaxX + (rightLaneOffsets[corridor.lane] ?? 40))
        : Math.round(contentMinX - (leftLaneOffsets[corridor.lane] ?? 40));

      const x1 = isRight ? a.x + a.width : a.x;
      const x2 = isRight ? b.x + b.width : b.x;
      const y1 = Math.round(acy + nextSidePortOffset(e.from, corridor.side, a.height));
      const y2 = Math.round(bcy + nextSidePortOffset(e.to, corridor.side, b.height));
      const goingUp = y2 < y1;
      const r = Math.min(12, Math.abs(y2 - y1) / 3, Math.abs(laneX - x1) / 2, Math.abs(laneX - x2) / 2);

      if (isRight) {
        const yTurn1 = goingUp ? y1 - r : y1 + r;
        const yTurn2 = goingUp ? y2 + r : y2 - r;
        d = `M${x1} ${y1} H${laneX - r} Q${laneX} ${y1} ${laneX} ${yTurn1} V${yTurn2} Q${laneX} ${y2} ${laneX - r} ${y2} H${x2}`;
        endDir = "left";
        startDir = "right";
      } else {
        const yTurn1 = goingUp ? y1 - r : y1 + r;
        const yTurn2 = goingUp ? y2 + r : y2 - r;
        d = `M${x1} ${y1} H${laneX + r} Q${laneX} ${y1} ${laneX} ${yTurn1} V${yTurn2} Q${laneX} ${y2} ${laneX + r} ${y2} H${x2}`;
        endDir = "right";
        startDir = "left";
      }
      endTipX = x2;
      endTipY = y2;
      startTipX = x1;
      startTipY = y1;

      const midY = Math.round((y1 + y2) / 2);
      labelCandidates.push(
        { x: laneX, y: midY },
        { x: laneX, y: midY - 30 },
        { x: laneX, y: midY + 30 },
        { x: laneX, y: midY - 60 },
        { x: laneX, y: midY + 60 },
        { x: laneX, y: Math.round(y1 + (y2 - y1) * 0.25) },
        { x: laneX, y: Math.round(y1 + (y2 - y1) * 0.75) },
      );

      globalMinX = Math.min(globalMinX, laneX - (pill ? Math.ceil(pill.width / 2) : 12));
      maxX = Math.max(maxX, laneX + PAD + (pill ? Math.ceil(pill.width / 2) : 12));
    } else if (corridor && corridor.side === "bottom") {
      // Rounded bottom corridor for horizontal back-edges spanning intermediate nodes
      isBackEdge = true;
      const na = graph.nodes.get(e.from);
      const nb = graph.nodes.get(e.to);
      const sharedGrp = na?.group && na.group === nb?.group ? groupFrameMap.get(na.group) : undefined;
      let laneY: number;
      if (sharedGrp) {
        laneY = Math.round(Math.max(a.y + a.height, b.y + b.height) + 22);
      } else {
        laneY = Math.round(contentMaxY + 32 + globalBottomLaneCursor * 34);
        globalBottomLaneCursor += 1;
      }
      const x1 = Math.round(acx);
      const y1 = a.y + a.height;
      const x2 = Math.round(bcx);
      const y2 = b.y + b.height;
      const goingLeft = x2 < x1;
      const r = Math.min(10, Math.abs(x2 - x1) / 3, Math.max(4, laneY - y1), Math.max(4, laneY - y2));
      const xTurn1 = goingLeft ? x1 - r : x1 + r;
      const xTurn2 = goingLeft ? x2 + r : x2 - r;
      d = `M${x1} ${y1} V${laneY - r} Q${x1} ${laneY} ${xTurn1} ${laneY} H${xTurn2} Q${x2} ${laneY} ${x2} ${laneY - r} V${y2}`;
      endTipX = x2;
      endTipY = y2;
      endDir = "up";
      startTipX = x1;
      startTipY = y1;
      startDir = "down";
      const midX = Math.round((x1 + x2) / 2);
      labelCandidates.push(
        { x: midX, y: laneY },
        { x: midX, y: laneY + 14 },
        { x: midX - 40, y: laneY },
        { x: midX + 40, y: laneY },
      );
      maxY = Math.max(maxY, laneY + PAD + (pill ? Math.ceil(pill.height / 2) : 12));
    } else if (sameRow) {
      const goingRight = bcx > acx;
      const sides = edgeSides.get(idx);
      const srcOffY =
        hasReverse
          ? off
          : (sides ? fannedPortOffset.get(`${idx}:${e.from}:${sides.srcSide}`) : 0) ?? 0;
      const dstOffY =
        hasReverse
          ? off
          : (sides ? fannedPortOffset.get(`${idx}:${e.to}:${sides.dstSide}`) : 0) ?? 0;
      const x1 = goingRight ? a.x + a.width : a.x;
      const x2 = goingRight ? b.x : b.x + b.width;
      const y1 = Math.round(acy + srcOffY);
      const y2 = Math.round(bcy + dstOffY);
      if (Math.abs(y1 - y2) <= 2) {
        d = `M${x1} ${y1} H${x2}`;
      } else {
        const midX = Math.round((x1 + x2) / 2);
        d = `M${x1} ${y1} H${midX} V${y2} H${x2}`;
      }
      const lx = (x1 + x2) / 2;
      const midY = (y1 + y2) / 2;
      const pillHalfH = (pill?.height ?? 20) / 2;
      const ly = hasReverse ? (off < 0 ? midY - pillHalfH - 4 : midY + pillHalfH + 5) : midY - pillHalfH - 3;
      labelCandidates.push(
        { x: lx, y: ly },
        { x: lx, y: hasReverse ? ly : midY + pillHalfH + 4 },
        { x: lx - 24, y: ly },
        { x: lx + 24, y: ly },
      );
      endTipX = x2;
      endTipY = y2;
      endDir = goingRight ? "right" : "left";
      startTipX = x1;
      startTipY = y1;
      startDir = goingRight ? "left" : "right";
    } else if (sameCol) {
      const goingDown = bcy > acy;
      const sides = edgeSides.get(idx);
      const srcOffX =
        hasReverse
          ? off
          : (sides ? fannedPortOffset.get(`${idx}:${e.from}:${sides.srcSide}`) : 0) ?? 0;
      const dstOffX =
        hasReverse
          ? off
          : (sides ? fannedPortOffset.get(`${idx}:${e.to}:${sides.dstSide}`) : 0) ?? 0;
      const y1 = goingDown ? a.y + a.height : a.y;
      const y2 = goingDown ? b.y : b.y + b.height;
      const x1 = Math.round(acx + srcOffX);
      const x2 = Math.round(bcx + dstOffX);

      const na = graph.nodes.get(e.from);
      const nb = graph.nodes.get(e.to);
      const gFrom = na?.group ? groupFrameMap.get(na.group) : undefined;
      const gTo = nb?.group ? groupFrameMap.get(nb.group) : undefined;
      const corridorTop = gFrom ? Math.max(y1, gFrom.y + gFrom.height) : y1;
      const corridorBot = goingDown && gTo && gTo !== gFrom ? gTo.y : y2;

      const blocker = findVerticalBlocker(x1, y1, y2, e.from, e.to);
      if (blocker) {
        // Route smoothly around the blocking intermediate node instead of cutting through its body
        const goRightAround = x1 >= blocker.x + blocker.width / 2;
        const detourX = goRightAround ? blocker.x + blocker.width + 18 : blocker.x - 18;
        const turnY1 = Math.min(y1 + 16, Math.round((y1 + blocker.y) / 2));
        const turnY2 = Math.max(y2 - 16, Math.round((blocker.y + blocker.height + y2) / 2));
        d = `M${x1} ${y1} V${turnY1} H${detourX} V${turnY2} H${x2} V${y2}`;
        labelCandidates.push(
          { x: detourX, y: Math.round((turnY1 + turnY2) / 2) },
          { x: detourX, y: turnY1 - 12 },
          { x: detourX, y: turnY2 + 12 },
        );
      } else if (Math.abs(x1 - x2) <= 2) {
        d = `M${x1} ${y1} V${y2}`;
      } else {
        const midY =
          corridorBot - corridorTop >= 20
            ? Math.round((corridorTop + corridorBot) / 2)
            : Math.round((y1 + y2) / 2);
        d = `M${x1} ${y1} V${midY} H${x2} V${y2}`;
      }

      const lx = hasReverse ? (off < 0 ? x1 - 20 : x1 + 20) : Math.round((x1 + x2) / 2);
      const rawMidY = (y1 + y2) / 2 + (hasReverse ? (off < 0 ? -12 : 12) : 0);

      if (goingDown && gTo && gTo !== gFrom && corridorBot - corridorTop >= 18) {
        const safeY = Math.round((corridorTop + corridorBot) / 2);
        labelCandidates.push(
          { x: lx, y: safeY },
          { x: x1, y: safeY },
          { x: x2, y: safeY },
          { x: lx + 46, y: safeY },
          { x: lx - 46, y: safeY },
        );
      }
      labelCandidates.push(
        { x: lx, y: rawMidY },
        { x: x1, y: Math.round(y1 + (y2 - y1) * 0.25) },
        { x: x2, y: Math.round(y1 + (y2 - y1) * 0.75) },
        { x: lx + 52, y: rawMidY },
        { x: lx - 52, y: rawMidY },
      );

      endTipX = x2;
      endTipY = y2;
      endDir = goingDown ? "down" : "up";
      startTipX = x1;
      startTipY = y1;
      startDir = goingDown ? "up" : "down";
    } else if (isOuterHorizontal) {
      const goingRight = bcx >= acx;
      const sides = edgeSides.get(idx);
      const srcOffY = (sides ? fannedPortOffset.get(`${idx}:${e.from}:${sides.srcSide}`) : 0) ?? 0;
      const dstOffY = (sides ? fannedPortOffset.get(`${idx}:${e.to}:${sides.dstSide}`) : 0) ?? 0;
      const x1 = goingRight ? a.x + a.width : a.x;
      const x2 = goingRight ? b.x : b.x + b.width;
      const na = graph.nodes.get(e.from);
      const nb = graph.nodes.get(e.to);
      const gFrom = na?.group ? groupFrameMap.get(na.group) : undefined;
      const gTo = nb?.group ? groupFrameMap.get(nb.group) : undefined;
      let midX = Math.round((x1 + x2) / 2) + off;
      if (goingRight && gTo && gTo !== gFrom) {
        const gapL = gFrom ? Math.max(x1, gFrom.x + gFrom.width) : x1;
        const gapR = gTo.x;
        if (gapR - gapL >= 20) {
          const railKey = `H:${gFrom?.id ?? e.from}->${gTo.id}`;
          const railIdx = corridorRailUsage.get(railKey) ?? 0;
          corridorRailUsage.set(railKey, railIdx + 1);
          const stagger = railIdx === 0 ? 0 : (railIdx % 2 === 1 ? -1 : 1) * Math.ceil(railIdx / 2) * 8;
          midX = Math.max(gapL + 8, Math.min(gapR - 8, Math.round((gapL + gapR) / 2) + stagger + off));
        }
      }
      const y1 = Math.round(acy + srcOffY + off * 0.45);
      const y2 = Math.round(bcy + dstOffY + off * 0.45);
      d = `M${x1} ${y1} H${midX} V${y2} H${x2}`;
      const ly = (y1 + y2) / 2 + (hasReverse ? (off < 0 ? -14 : 14) : 0);
      const fanIn = (nonCorridorInDeg.get(e.to) ?? 0) >= 2;
      const fanOut = (nonCorridorOutDeg.get(e.from) ?? 0) >= 2;
      if (fanIn && !fanOut) {
        labelCandidates.push({ x: Math.round((x1 + midX) / 2), y: y1 - 14 });
      } else if (fanOut && !fanIn) {
        labelCandidates.push({ x: Math.round((midX + x2) / 2), y: y2 - 14 });
      }
      labelCandidates.push(
        { x: midX, y: ly },
        { x: midX, y: y1 - 14 },
        { x: midX, y: y2 + 14 },
        { x: midX, y: ly - 26 },
        { x: midX, y: ly + 26 },
      );
      endTipX = x2;
      endTipY = y2;
      endDir = goingRight ? "right" : "left";
      startTipX = x1;
      startTipY = y1;
      startDir = goingRight ? "left" : "right";
    } else {
      // TD/BT Z-route with fanned ports, staggered inter-subgraph corridor rail & fan-aware label anchors
      const goingDown = bcy >= acy;
      const sides = edgeSides.get(idx);
      const srcOffX = (sides ? fannedPortOffset.get(`${idx}:${e.from}:${sides.srcSide}`) : 0) ?? 0;
      const dstOffX = (sides ? fannedPortOffset.get(`${idx}:${e.to}:${sides.dstSide}`) : 0) ?? 0;
      const y1 = goingDown ? a.y + a.height : a.y;
      const y2 = goingDown ? b.y : b.y + b.height;
      const x1 = Math.round(acx + srcOffX + off * 0.45);
      const x2 = Math.round(bcx + dstOffX + off * 0.45);
      const na = graph.nodes.get(e.from);
      const nb = graph.nodes.get(e.to);
      const gFrom = na?.group ? groupFrameMap.get(na.group) : undefined;
      const gTo = nb?.group ? groupFrameMap.get(nb.group) : undefined;

      let midY = Math.round((y1 + y2) / 2) + off;
      let inCleanCorridor = false;
      let corridorTop = y1;
      let corridorBot = y2;
      if (goingDown && gTo && gTo !== gFrom) {
        corridorTop = gFrom ? Math.max(y1, gFrom.y + gFrom.height) : y1;
        corridorBot = gTo.y;
        if (corridorBot - corridorTop >= 20) {
          const railKey = `V:${gFrom?.id ?? e.from}->${gTo.id}`;
          const railIdx = corridorRailUsage.get(railKey) ?? 0;
          corridorRailUsage.set(railKey, railIdx + 1);
          const stagger = railIdx === 0 ? 0 : (railIdx % 2 === 1 ? -1 : 1) * Math.ceil(railIdx / 2) * 6;
          midY = Math.max(
            corridorTop + 8,
            Math.min(corridorBot - 8, Math.round((corridorTop + corridorBot) / 2) + stagger + off * 0.35),
          );
          inCleanCorridor = true;
        }
      }

      d = `M${x1} ${y1} V${midY} H${x2} V${y2}`;

      const lx = Math.round((x1 + x2) / 2);
      const pillHalfH = (pill?.height ?? 20) / 2;
      const corridorMidY = inCleanCorridor
        ? Math.round((corridorTop + corridorBot) / 2)
        : hasReverse
          ? off < 0
            ? midY - pillHalfH - 3
            : midY + pillHalfH + 4
          : midY - pillHalfH - 2;

      const fanIn = (nonCorridorInDeg.get(e.to) ?? 0) >= 2;
      const fanOut = (nonCorridorOutDeg.get(e.from) ?? 0) >= 2;

      // For fan-in edges (many sources -> 1 target), anchor label near the spread-out source x1 inside the corridor!
      // For fan-out edges (1 source -> many targets), anchor label near the spread-out target x2 inside the corridor!
      if (fanIn && !fanOut) {
        labelCandidates.push(
          { x: x1, y: corridorMidY },
          { x: x1, y: Math.round((corridorTop + midY) / 2) },
          { x: x1, y: Math.round((y1 + midY) / 2) },
        );
      } else if (fanOut && !fanIn) {
        labelCandidates.push(
          { x: x2, y: corridorMidY },
          { x: x2, y: Math.round((midY + corridorBot) / 2) },
          { x: x2, y: Math.round((corridorTop + corridorBot) / 2) },
        );
      }
      labelCandidates.push(
        { x: lx, y: corridorMidY },
        { x: x1, y: corridorMidY },
        { x: x2, y: corridorMidY },
        { x: Math.round(x1 + (x2 - x1) * 0.25), y: corridorMidY },
        { x: Math.round(x1 + (x2 - x1) * 0.75), y: corridorMidY },
        { x: x1, y: Math.round((corridorTop + midY) / 2) },
        { x: x2, y: Math.round((midY + corridorBot) / 2) },
        { x: lx, y: midY - pillHalfH - 6 },
        { x: lx, y: midY + pillHalfH + 6 },
      );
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
    let placedRect: DiagramRect | undefined;
    if (pill) {
      const placed = placeEdgeLabel(labelCandidates, pill);
      placedRect = placed.rect;
      globalMinX = Math.min(globalMinX, placed.rect.x);
      globalMinY = Math.min(globalMinY, placed.rect.y);
      maxX = Math.max(maxX, placed.rect.x + placed.rect.width + PAD);
      maxY = Math.max(maxY, placed.rect.y + placed.rect.height + PAD);
      labelSvg =
        `<rect x="${placed.rect.x}" y="${placed.rect.y}" width="${pill.width}" height="${pill.height}" rx="4" fill="var(--bg-card)" stroke="var(--line-subtle)" stroke-width="0.9"/>` +
        renderMultilineTextSvg(pill.lines, {
          x: placed.x,
          centerY: placed.y,
          fontSize: EDGE_LABEL_FONT_SIZE,
          lineHeight: EDGE_LABEL_LINE_H,
          fontWeight: "500",
          fill: e.key ? "var(--accent-text)" : "var(--text-secondary)",
          textAnchor: "middle",
          dominantBaseline: "middle",
        });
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
    edgeMetas.push({
      from: e.from,
      to: e.to,
      ...(e.label ? { label: e.label } : {}),
      ...(pill ? { labelLines: pill.lines } : {}),
      ...(isBackEdge ? { isBackEdge: true } : {}),
      ...(placedRect ? { labelRect: placedRect } : {}),
    });
  });

  // 3. Semantic node shapes using per-node dynamic width/height & true multi-line <tspan> text
  const nodeSvgs: string[] = [];
  const nodeMetas: Record<string, DiagramNodeBox> = {};
  for (const node of graph.nodes.values()) {
    const pos = posMap.get(node.id);
    if (!pos) continue;
    const { width: w, height: h, metric } = pos;
    const fill = node.key ? "var(--accent-tint)" : "var(--card)";
    const stroke = node.key ? "var(--accent)" : "var(--border)";
    const sw = node.key ? "2" : "1.25";
    const textFill = node.key ? "var(--accent-text)" : "var(--text-primary)";

    let shapeSvg: string;
    if (node.shape === "db") {
      shapeSvg =
        `<path d="M0 9 V${h - 9} A${w / 2} 9 0 0 0 ${w} ${h - 9} V9 Z" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>` +
        `<ellipse cx="${w / 2}" cy="9" rx="${w / 2}" ry="9" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
    } else if (node.shape === "diamond") {
      const mx = w / 2;
      const my = h / 2;
      shapeSvg = `<polygon points="${mx},0 ${w},${my} ${mx},${h} 0,${my}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/>`;
    } else if (node.shape === "pill") {
      shapeSvg = `<rect x="0" y="0" width="${w}" height="${h}" rx="${Math.min(h / 2, 28)}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
    } else if (node.shape === "circle") {
      const r = Math.min(w, h) / 2;
      shapeSvg = `<circle cx="${w / 2}" cy="${h / 2}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
    } else {
      shapeSvg = `<rect x="0" y="0" width="${w}" height="${h}" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
    }

    const labelBlockH = metric.labelLines.length * NODE_LABEL_LINE_H;
    const subBlockH = metric.subLines.length > 0 ? 5 + metric.subLines.length * NODE_SUB_LINE_H : 0;
    const totalTextH = labelBlockH + subBlockH;
    const dbExtraTop = node.shape === "db" ? 6 : 0;
    const blockStartY = (h - dbExtraTop - totalTextH) / 2 + dbExtraTop;
    const labelCenterY = blockStartY + labelBlockH / 2;

    const labelSvg = renderMultilineTextSvg(metric.labelLines, {
      x: w / 2,
      centerY: labelCenterY,
      fontSize: NODE_LABEL_FONT_SIZE,
      lineHeight: NODE_LABEL_LINE_H,
      fontWeight: "600",
      fill: textFill,
      textAnchor: "middle",
      dominantBaseline: "middle",
    });

    const subSvg =
      metric.subLines.length > 0
        ? renderMultilineTextSvg(metric.subLines, {
            x: w / 2,
            centerY: blockStartY + labelBlockH + 5 + (metric.subLines.length * NODE_SUB_LINE_H) / 2,
            fontSize: NODE_SUB_FONT_SIZE,
            lineHeight: NODE_SUB_LINE_H,
            fontWeight: "400",
            fill: "var(--text-muted)",
            textAnchor: "middle",
            dominantBaseline: "middle",
          })
        : "";

    nodeSvgs.push(
      `<g transform="translate(${pos.x} ${pos.y})">` + shapeSvg + labelSvg + subSvg + `</g>`,
    );

    maxX = Math.max(maxX, pos.x + w + PAD);
    maxY = Math.max(maxY, pos.y + h + PAD);

    nodeMetas[node.id] = {
      id: node.id,
      x: pos.x,
      y: pos.y,
      width: w,
      height: h,
      lines: metric.labelLines,
      ...(metric.subLines.length > 0 ? { subLines: metric.subLines } : {}),
    };
  }

  // Compute exact final viewBox encompassing every node, subgraph, side corridor & edge label capsule (zero clipping)
  const vbX = Math.floor(Math.min(0, globalMinX - PAD));
  const vbY = Math.floor(Math.min(0, globalMinY - PAD));
  const vbW = Math.ceil(maxX - vbX);
  const vbH = Math.ceil(maxY - vbY);

  const titleSvg = graph.title
    ? `<text x="${vbX + PAD}" y="${vbY + 22}" font-size="13.5" font-weight="700" fill="var(--text-primary)">${escapeXml(graph.title)}</text>`
    : "";

  const svgSource = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vbX} ${vbY} ${vbW} ${vbH}">${titleSvg}${groupSvgs.join("")}${edgeSvgs.join("")}${nodeSvgs.join("")}</svg>`;
  return {
    svgSource,
    layoutMeta: { nodes: nodeMetas, edges: edgeMetas, groups: groupMetas },
  };
}

function renderSequenceToSvg(seq: ParsedSequence): { svgSource: string; layoutMeta: DiagramLayoutMeta } {
  const partMetrics = seq.participants.map((p) => {
    const lines = wrapLabelLines(splitLabelLines(p.label), 13, true, 240);
    const maxW = measureLinesMaxWidth(lines, 13, true);
    const w = Math.max(118, Math.ceil(maxW + 28));
    const h = Math.max(38, lines.length * 18 + 18);
    return { p, lines, width: w, height: h };
  });

  const headerH = partMetrics.reduce((acc, m) => Math.max(acc, m.height), 38);
  const idxById = new Map<string, number>();
  seq.participants.forEach((p, idx) => idxById.set(p.id, idx));

  // Compute dynamic column gaps so CJK participant headers & message labels never overlap
  const colGaps: number[] = [];
  for (let i = 0; i < partMetrics.length - 1; i++) {
    const minByHeaders = Math.ceil((partMetrics[i]!.width + partMetrics[i + 1]!.width) / 2) + 42;
    colGaps.push(Math.max(160, minByHeaders));
  }
  for (const step of seq.steps) {
    if (step.kind !== "message") continue;
    const i1 = idxById.get(step.from);
    const i2 = idxById.get(step.to);
    if (i1 === undefined || i2 === undefined || i1 === i2) continue;
    const pill = measureEdgeLabelPill(step.label);
    if (!pill) continue;
    if (Math.abs(i1 - i2) === 1) {
      const idx = Math.min(i1, i2);
      colGaps[idx] = Math.max(colGaps[idx]!, pill.width + 44);
    }
  }

  const cxOf = new Map<string, number>();
  let curCx = PAD + (partMetrics[0]?.width ?? 118) / 2;
  partMetrics.forEach((m, idx) => {
    cxOf.set(m.p.id, curCx);
    if (idx < colGaps.length) {
      curCx += colGaps[idx]!;
    }
  });

  const topY = seq.title ? 46 : 24;
  let curStepY = topY + headerH + 30;
  const stepYs: number[] = [];
  const stepPills = seq.steps.map((s) => measureEdgeLabelPill(s.label));
  for (let i = 0; i < seq.steps.length; i++) {
    const pill = stepPills[i];
    const extraH = pill ? Math.max(0, pill.height - 20) : 0;
    stepYs.push(curStepY + Math.round(extraH / 2));
    curStepY += 48 + extraH;
  }

  const totalH = Math.max(topY + headerH + 60, curStepY + 24);
  let totalW = Math.max(
    320,
    curCx + (partMetrics[partMetrics.length - 1]?.width ?? 118) / 2 + PAD,
  );

  const lifelineSvgs: string[] = [];
  const headerSvgs: string[] = [];
  const nodeMetas: Record<string, DiagramNodeBox> = {};
  for (const m of partMetrics) {
    const cx = cxOf.get(m.p.id)!;
    const x = Math.round(cx - m.width / 2);
    lifelineSvgs.push(
      `<line x1="${cx}" y1="${topY + headerH}" x2="${cx}" y2="${totalH - 18}" stroke="var(--border)" stroke-width="1.25" stroke-dasharray="4 4"/>`,
    );
    headerSvgs.push(
      `<g transform="translate(${x} ${topY})">` +
        `<rect x="0" y="0" width="${m.width}" height="${headerH}" rx="7" fill="var(--card)" stroke="var(--border)" stroke-width="1.25"/>` +
        renderMultilineTextSvg(m.lines, {
          x: m.width / 2,
          centerY: headerH / 2,
          fontSize: 13,
          lineHeight: 18,
          fontWeight: "600",
          fill: "var(--text-primary)",
          textAnchor: "middle",
          dominantBaseline: "middle",
        }) +
        `</g>`,
    );
    nodeMetas[m.p.id] = {
      id: m.p.id,
      x,
      y: topY,
      width: m.width,
      height: headerH,
      lines: m.lines,
    };
  }

  const stepSvgs: string[] = [];
  const edgeMetas: DiagramEdgeMeta[] = [];
  seq.steps.forEach((step, idx) => {
    const y = stepYs[idx]!;
    const x1 = cxOf.get(step.from) ?? PAD;
    const x2 = cxOf.get(step.to) ?? x1;
    const pill = stepPills[idx];

    edgeMetas.push({
      from: step.from,
      to: step.to,
      ...(step.label ? { label: step.label } : {}),
      ...(pill ? { labelLines: pill.lines } : {}),
    });

    if (step.kind === "note") {
      const noteLines = pill?.lines ?? splitLabelLines(step.label);
      const noteTextW = measureLinesMaxWidth(noteLines, 11.5, false);
      const w = Math.max(120, Math.abs(x2 - x1) + 112, noteTextW + 24);
      const h = Math.max(26, noteLines.length * 16 + 10);
      const left = Math.round((x1 + x2) / 2 - w / 2);
      totalW = Math.max(totalW, left + w + PAD);
      stepSvgs.push(
        `<g>` +
          `<rect x="${left}" y="${y - h / 2}" width="${w}" height="${h}" rx="5" fill="var(--accent-tint)" stroke="var(--accent)" stroke-width="1"/>` +
          renderMultilineTextSvg(noteLines, {
            x: left + w / 2,
            centerY: y,
            fontSize: 11.5,
            lineHeight: 16,
            fontWeight: "500",
            fill: "var(--accent-text)",
            textAnchor: "middle",
            dominantBaseline: "middle",
          }) +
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
      const d = `M${x1} ${y - 6} H${x1 + 38} V${y + 12} H${x1}`;
      const labelLines = pill?.lines ?? [step.label];
      totalW = Math.max(totalW, x1 + 48 + measureLinesMaxWidth(labelLines, 11.5) + PAD);
      stepSvgs.push(
        `<g>` +
          `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="1.6"${dashAttr}${flowAttr}/>` +
          buildArrowHeadSvg(x1, y + 12, "left", stroke) +
          renderMultilineTextSvg(labelLines, {
            x: x1 + 44,
            centerY: y + 3,
            fontSize: 11.5,
            lineHeight: 15,
            fontWeight: "500",
            fill: "var(--text-secondary)",
            dominantBaseline: "middle",
          }) +
          `</g>`,
      );
    } else {
      const goingRight = x2 > x1;
      const d = `M${x1} ${y} H${x2}`;
      const midX = (x1 + x2) / 2;
      const pillW = pill?.width ?? 40;
      const pillH = pill?.height ?? 19;
      stepSvgs.push(
        `<g>` +
          `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="1.6"${dashAttr}${flowAttr}/>` +
          buildArrowHeadSvg(x2, y, goingRight ? "right" : "left", stroke) +
          (pill
            ? `<rect x="${midX - pillW / 2}" y="${y - pillH - 5}" width="${pillW}" height="${pillH}" rx="4" fill="var(--bg-card)" stroke="var(--line-subtle)" stroke-width="0.8"/>` +
              renderMultilineTextSvg(pill.lines, {
                x: midX,
                centerY: y - pillH / 2 - 5,
                fontSize: EDGE_LABEL_FONT_SIZE,
                lineHeight: EDGE_LABEL_LINE_H,
                fontWeight: "500",
                fill: "var(--text-primary)",
                textAnchor: "middle",
                dominantBaseline: "middle",
              })
            : "") +
          `</g>`,
      );
    }
  });

  const titleSvg = seq.title
    ? `<text x="${PAD}" y="22" font-size="13.5" font-weight="700" fill="var(--text-primary)">${escapeXml(seq.title)}</text>`
    : "";

  const svgSource = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${Math.ceil(totalW)} ${Math.ceil(totalH)}">${titleSvg}${lifelineSvgs.join("")}${headerSvgs.join("")}${stepSvgs.join("")}</svg>`;
  return {
    svgSource,
    layoutMeta: { nodes: nodeMetas, edges: edgeMetas, groups: [] },
  };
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
        const { svgSource, layoutMeta } = renderSequenceToSvg(seq);
        const parsed = parseSvgDocument(svgSource);
        return {
          ok: parsed.ok,
          dialect: "mermaid-sequence",
          title: seq.title,
          nodeCount: seq.participants.length,
          edgeCount: seq.steps.length,
          svgSource,
          doc: parsed.doc,
          layoutMeta,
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
      const { svgSource, layoutMeta } = renderFlowGraphToSvg(flow);
      const parsed = parseSvgDocument(svgSource);
      return {
        ok: parsed.ok,
        dialect: "mermaid-flowchart",
        title: flow.title,
        nodeCount: flow.nodes.size,
        edgeCount: flow.edges.length,
        svgSource,
        doc: parsed.doc,
        layoutMeta,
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
    const { svgSource, layoutMeta } = renderFlowGraphToSvg(veFlow);
    const parsed = parseSvgDocument(svgSource);
    return {
      ok: parsed.ok,
      dialect: "flow-grid",
      title: veFlow.title,
      nodeCount: veFlow.nodes.size,
      edgeCount: veFlow.edges.length,
      svgSource,
      doc: parsed.doc,
      layoutMeta,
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
