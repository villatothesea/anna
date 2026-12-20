import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  normalizeScratchpadScene,
  ScratchpadSceneSchema,
  ScratchpadViewportSchema,
  type ScratchpadEdge,
  type ScratchpadNode,
  type ScratchpadPushPayload,
  type ScratchpadRecord,
  type ScratchpadSceneInput,
  type ScratchpadSummaryDTO,
  type ScratchpadViewport,
} from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";

const MAX_EXPORT_BYTES = 12 * 1024 * 1024; // 12 MiB cap for manual PNG/SVG export
export const MAX_PERSISTED_SCRATCHPADS = 30;
const META_FILENAME = "meta.json";

let idSeq = 0;
function generateBoardId(): string {
  idSeq = (idSeq + 1) % 10000;
  return `sp_${Date.now().toString(36)}_${idSeq.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function sanitizeBoardId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 120) return null;
  if (!/^[a-zA-Z0-9_-]+$/.test(trimmed)) return null;
  return trimmed;
}

function sanitizeFilename(raw: string | undefined, format: "svg" | "png"): string {
  const ext = `.${format}`;
  const stamp = new Date().toISOString().replace(/[:.T]/g, "").slice(0, 14);
  const fallback = `anna-sketch-${stamp}${ext}`;
  if (!raw || !raw.trim()) return fallback;

  // Strip directory components & unsafe filesystem characters
  const base = path.basename(raw.trim()).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-");
  const stripped = base.replace(/\.+(svg|png)$/i, "").replace(/^\.+/, "").slice(0, 100);
  return `${stripped || `anna-sketch-${stamp}`}${ext}`;
}

function cloneRecord(rec: ScratchpadRecord): ScratchpadRecord {
  return {
    ...rec,
    nodes: rec.nodes.map((n) => ({ ...n })),
    edges: rec.edges.map((e) => ({ ...e })),
    ...(rec.viewport ? { viewport: { ...rec.viewport } } : {}),
  };
}

function toSummary(rec: ScratchpadRecord): ScratchpadSummaryDTO {
  return {
    id: rec.id,
    title: rec.title,
    nodeCount: rec.nodes.length,
    edgeCount: rec.edges.length,
    ...(rec.source ? { source: rec.source } : {}),
    ...(rec.sourceLabel ? { sourceLabel: rec.sourceLabel } : {}),
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
  };
}

function toPushPayload(rec: ScratchpadRecord): ScratchpadPushPayload {
  return {
    id: rec.id,
    scene: {
      ...(rec.title ? { title: rec.title } : {}),
      nodes: rec.nodes.map((n) => ({ ...n })),
      edges: rec.edges.map((e) => ({ ...e })),
    },
    ...(rec.viewport ? { viewport: { ...rec.viewport } } : {}),
    source: rec.source ?? "user",
    ...(rec.sourceLabel ? { sourceLabel: rec.sourceLabel } : {}),
    pushedAt: rec.updatedAt,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
  };
}

function sanitizeUserSavedScene(input: ScratchpadSceneInput): {
  title?: string;
  nodes: ScratchpadNode[];
  edges: ScratchpadEdge[];
} {
  const parsed = ScratchpadSceneSchema.parse(input);
  const seenNodes = new Set<string>();
  const nodes: ScratchpadNode[] = [];
  for (let i = 0; i < parsed.nodes.length; i++) {
    const raw = parsed.nodes[i]!;
    const id = raw.id.trim() || `n_${i + 1}`;
    if (seenNodes.has(id)) continue;
    seenNodes.add(id);
    const shape = raw.shape ?? "rect";
    nodes.push({
      id,
      shape,
      x: Math.round(raw.x),
      y: Math.round(raw.y),
      width: Math.max(24, Math.round(raw.width ?? (shape === "frame" ? 320 : 152))),
      height: Math.max(20, Math.round(raw.height ?? (shape === "frame" ? 200 : 56))),
      label: raw.label ?? "",
      ...(raw.sublabel?.trim() ? { sublabel: raw.sublabel.trim() } : {}),
      tone: raw.tone ?? "neutral",
      fontSize: raw.fontSize ?? (shape === "frame" ? 12 : 14),
    });
  }
  const seenEdges = new Set<string>();
  const edges: ScratchpadEdge[] = [];
  for (let i = 0; i < (parsed.edges ?? []).length; i++) {
    const raw = parsed.edges![i]!;
    if (!seenNodes.has(raw.from) || !seenNodes.has(raw.to) || raw.from === raw.to) continue;
    let id = raw.id?.trim() || `e_${i + 1}`;
    while (seenEdges.has(id)) id = `${id}_${i + 1}`;
    seenEdges.add(id);
    edges.push({
      id,
      from: raw.from,
      to: raw.to,
      fromAnchor: raw.fromAnchor ?? "auto",
      toAnchor: raw.toAnchor ?? "auto",
      ...(raw.label?.trim() ? { label: raw.label.trim() } : {}),
      arrow: raw.arrow ?? "end",
      lineStyle: raw.lineStyle ?? "solid",
      tone: raw.tone ?? "neutral",
    });
  }
  const title = parsed.title?.trim() ? parsed.title.trim() : undefined;
  return { ...(title ? { title } : {}), nodes, edges };
}

/**
 * Scheme B Persisted Scratchpad Service:
 * - Persists up to 30 recent scratchpad boards as JSON files under `~/.anna/scratchpads/`.
 * - Never writes to SQLite `event_journal` (broadcast events remain transient).
 * - Agent `push()` always creates a brand-new history board without overwriting the user's prior board.
 */
export class ScratchpadService {
  private readonly records = new Map<string, ScratchpadRecord>();
  private activeId: string | null = null;
  private readonly scratchpadsDir: string | null;
  private readonly maxBoards: number;

  constructor(
    private readonly deps: {
      journal: EventJournal;
      scratchpadsDir?: string;
      maxBoards?: number;
    },
  ) {
    this.scratchpadsDir = deps.scratchpadsDir ? path.resolve(deps.scratchpadsDir) : null;
    this.maxBoards = Math.max(1, deps.maxBoards ?? MAX_PERSISTED_SCRATCHPADS);
    this.loadFromDisk();
  }

  private boardPath(id: string): string | null {
    if (!this.scratchpadsDir) return null;
    return path.join(this.scratchpadsDir, `${id}.json`);
  }

  private metaPath(): string | null {
    if (!this.scratchpadsDir) return null;
    return path.join(this.scratchpadsDir, META_FILENAME);
  }

  private loadFromDisk(): void {
    if (!this.scratchpadsDir || !existsSync(this.scratchpadsDir)) return;
    try {
      const files = readdirSync(this.scratchpadsDir);
      for (const file of files) {
        if (!file.endsWith(".json") || file === META_FILENAME) continue;
        const fullPath = path.join(this.scratchpadsDir, file);
        try {
          const raw = JSON.parse(readFileSync(fullPath, "utf8")) as Record<string, unknown>;
          const id = typeof raw.id === "string" ? sanitizeBoardId(raw.id) : null;
          if (!id || !Array.isArray(raw.nodes)) continue;
          const scene = sanitizeUserSavedScene({
            title: typeof raw.title === "string" ? raw.title : undefined,
            nodes: raw.nodes as ScratchpadSceneInput["nodes"],
            edges: Array.isArray(raw.edges) ? (raw.edges as ScratchpadSceneInput["edges"]) : [],
          });
          const vpParsed = raw.viewport ? ScratchpadViewportSchema.safeParse(raw.viewport) : null;
          const createdAt =
            typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt)
              ? raw.createdAt
              : Date.now();
          const updatedAt =
            typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt)
              ? raw.updatedAt
              : createdAt;
          const rec: ScratchpadRecord = {
            id,
            title: typeof raw.title === "string" ? raw.title : (scene.title ?? ""),
            nodes: scene.nodes,
            edges: scene.edges,
            ...(vpParsed?.success ? { viewport: vpParsed.data } : {}),
            ...(raw.source === "anna" || raw.source === "worker" || raw.source === "user"
              ? { source: raw.source }
              : {}),
            ...(typeof raw.sourceLabel === "string" && raw.sourceLabel.trim()
              ? { sourceLabel: raw.sourceLabel.trim() }
              : {}),
            createdAt,
            updatedAt,
          };
          this.records.set(id, rec);
        } catch {
          // Skip malformed files safely
        }
      }

      const metaFile = this.metaPath();
      if (metaFile && existsSync(metaFile)) {
        try {
          const meta = JSON.parse(readFileSync(metaFile, "utf8")) as { activeId?: unknown };
          if (typeof meta.activeId === "string" && this.records.has(meta.activeId)) {
            this.activeId = meta.activeId;
          }
        } catch {
          // ignore malformed meta
        }
      }
      if (!this.activeId && this.records.size > 0) {
        const newest = this.sortedRecords()[0];
        this.activeId = newest?.id ?? null;
      }
    } catch {
      // ignore directory read error
    }
  }

  private persistRecord(rec: ScratchpadRecord): void {
    const target = this.boardPath(rec.id);
    if (!target || !this.scratchpadsDir) return;
    mkdirSync(this.scratchpadsDir, { recursive: true });
    writeFileSync(target, JSON.stringify(rec, null, 2), "utf8");
  }

  private removeRecordFile(id: string): void {
    const target = this.boardPath(id);
    if (!target || !existsSync(target)) return;
    try {
      rmSync(target, { force: true });
    } catch {
      // best-effort
    }
  }

  private persistMeta(): void {
    const target = this.metaPath();
    if (!target || !this.scratchpadsDir) return;
    mkdirSync(this.scratchpadsDir, { recursive: true });
    writeFileSync(target, JSON.stringify({ activeId: this.activeId }, null, 2), "utf8");
  }

  private sortedRecords(): ScratchpadRecord[] {
    return Array.from(this.records.values()).sort(
      (a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || b.id.localeCompare(a.id),
    );
  }

  private pruneExcess(): void {
    if (this.records.size <= this.maxBoards) return;
    const asc = [...this.records.values()].sort(
      (a, b) => a.updatedAt - b.updatedAt || a.createdAt - b.createdAt || a.id.localeCompare(b.id),
    );
    let toRemove = this.records.size - this.maxBoards;
    for (const rec of asc) {
      if (toRemove <= 0) break;
      if (rec.id === this.activeId && this.records.size - 1 >= this.maxBoards) {
        continue;
      }
      this.records.delete(rec.id);
      this.removeRecordFile(rec.id);
      toRemove -= 1;
    }
  }

  public list(): { items: ScratchpadSummaryDTO[]; activeId: string | null } {
    return {
      items: this.sortedRecords().map(toSummary),
      activeId: this.activeId,
    };
  }

  public get(id?: string): {
    current: ScratchpadPushPayload | null;
    record: ScratchpadRecord | null;
    activeId: string | null;
  } {
    let target: ScratchpadRecord | undefined;
    if (id) {
      const cleanId = sanitizeBoardId(id);
      if (cleanId) {
        target = this.records.get(cleanId);
        if (target && this.activeId !== cleanId) {
          this.activeId = cleanId;
          this.persistMeta();
        }
      }
    } else if (this.activeId) {
      target = this.records.get(this.activeId);
    } else {
      target = this.sortedRecords()[0];
      if (target) {
        this.activeId = target.id;
        this.persistMeta();
      }
    }
    if (!target) {
      return { current: null, record: null, activeId: this.activeId };
    }
    const cloned = cloneRecord(target);
    return {
      current: toPushPayload(cloned),
      record: cloned,
      activeId: this.activeId,
    };
  }

  public create(input?: { title?: string }): {
    record: ScratchpadRecord;
    items: ScratchpadSummaryDTO[];
    activeId: string;
  } {
    const now = Date.now();
    const id = generateBoardId();
    const rec: ScratchpadRecord = {
      id,
      title: input?.title?.trim() ?? "",
      nodes: [],
      edges: [],
      source: "user",
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(id, rec);
    this.activeId = id;
    this.persistRecord(rec);
    this.pruneExcess();
    this.persistMeta();
    return {
      record: cloneRecord(rec),
      items: this.sortedRecords().map(toSummary),
      activeId: id,
    };
  }

  public save(input: {
    id?: string;
    title?: string;
    scene: ScratchpadSceneInput;
    viewport?: ScratchpadViewport;
    source?: "anna" | "worker" | "user";
    sourceLabel?: string;
  }): {
    record: ScratchpadRecord;
    items: ScratchpadSummaryDTO[];
    activeId: string;
  } {
    const clean = sanitizeUserSavedScene(input.scene);
    const vp = input.viewport ? ScratchpadViewportSchema.parse(input.viewport) : undefined;
    const now = Date.now();
    const requestedId = input.id ? sanitizeBoardId(input.id) : null;
    const existing = requestedId ? this.records.get(requestedId) : undefined;
    const id = existing ? existing.id : (requestedId ?? generateBoardId());

    const nextTitle =
      input.title !== undefined
        ? input.title.trim()
        : clean.title !== undefined
          ? clean.title
          : (existing?.title ?? "");

    const rec: ScratchpadRecord = {
      id,
      title: nextTitle,
      nodes: clean.nodes,
      edges: clean.edges,
      ...(vp ? { viewport: vp } : existing?.viewport ? { viewport: existing.viewport } : {}),
      source: input.source ?? existing?.source ?? "user",
      ...(input.sourceLabel?.trim()
        ? { sourceLabel: input.sourceLabel.trim() }
        : existing?.sourceLabel
          ? { sourceLabel: existing.sourceLabel }
          : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    this.records.set(id, rec);
    this.activeId = id;
    this.persistRecord(rec);
    this.pruneExcess();
    this.persistMeta();

    return {
      record: cloneRecord(rec),
      items: this.sortedRecords().map(toSummary),
      activeId: id,
    };
  }

  public delete(id: string): {
    deleted: boolean;
    activeId: string | null;
    activeRecord: ScratchpadRecord | null;
    items: ScratchpadSummaryDTO[];
  } {
    const cleanId = sanitizeBoardId(id);
    if (!cleanId || !this.records.has(cleanId)) {
      const cur = this.activeId ? this.records.get(this.activeId) ?? null : null;
      return {
        deleted: false,
        activeId: this.activeId,
        activeRecord: cur ? cloneRecord(cur) : null,
        items: this.sortedRecords().map(toSummary),
      };
    }
    this.records.delete(cleanId);
    this.removeRecordFile(cleanId);
    if (this.activeId === cleanId) {
      const next = this.sortedRecords()[0] ?? null;
      this.activeId = next?.id ?? null;
    }
    this.persistMeta();
    const activeRec = this.activeId ? this.records.get(this.activeId) ?? null : null;
    return {
      deleted: true,
      activeId: this.activeId,
      activeRecord: activeRec ? cloneRecord(activeRec) : null,
      items: this.sortedRecords().map(toSummary),
    };
  }

  /**
   * Agent/client push: normalizes the diagram (8px grid, zero text overflow, auto-enclosed frames),
   * persists it as a BRAND-NEW history board (never clobbering the user's previous board),
   * activates it, prunes oldest beyond 30, and broadcasts transient `scratchpad.pushed`.
   */
  public push(input: {
    scene: ScratchpadSceneInput;
    source?: "anna" | "worker" | "user";
    sourceLabel?: string;
    projectId?: string;
    subAgentId?: string;
  }): {
    pushed: true;
    id: string;
    nodeCount: number;
    edgeCount: number;
    pushedAt: number;
    payload: ScratchpadPushPayload;
  } {
    const parsed = ScratchpadSceneSchema.parse(input.scene);
    const normalized = normalizeScratchpadScene(parsed);
    const pushedAt = Date.now();
    const id = generateBoardId();
    const rec: ScratchpadRecord = {
      id,
      title: normalized.title ?? "",
      nodes: normalized.nodes,
      edges: normalized.edges,
      source: input.source ?? "anna",
      ...(input.sourceLabel?.trim() ? { sourceLabel: input.sourceLabel.trim() } : {}),
      createdAt: pushedAt,
      updatedAt: pushedAt,
    };

    this.records.set(id, rec);
    this.activeId = id;
    this.persistRecord(rec);
    this.pruneExcess();
    this.persistMeta();

    const payload = toPushPayload(rec);

    // Broadcast-only transient event: strictly NEVER persisted to SQLite event_journal
    this.deps.journal.emitTransient({
      type: "scratchpad.pushed",
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.subAgentId ? { subAgentId: input.subAgentId } : {}),
      payload,
    });

    return {
      pushed: true,
      id,
      nodeCount: normalized.nodes.length,
      edgeCount: normalized.edges.length,
      pushedAt,
      payload,
    };
  }

  /**
   * Clears nodes/edges of the specified or active board and broadcasts transient `scratchpad.cleared`.
   */
  public clear(id?: string): {
    cleared: true;
    clearedAt: number;
    activeId: string | null;
    items: ScratchpadSummaryDTO[];
  } {
    const clearedAt = Date.now();
    const targetId = (id ? sanitizeBoardId(id) : null) ?? this.activeId;
    if (targetId && this.records.has(targetId)) {
      const prev = this.records.get(targetId)!;
      const updated: ScratchpadRecord = {
        ...prev,
        nodes: [],
        edges: [],
        updatedAt: clearedAt,
      };
      this.records.set(targetId, updated);
      this.persistRecord(updated);
    }
    this.deps.journal.emitTransient({
      type: "scratchpad.cleared",
      payload: { clearedAt },
    });
    return {
      cleared: true,
      clearedAt,
      activeId: this.activeId,
      items: this.sortedRecords().map(toSummary),
    };
  }

  /**
   * Explicit manual-export-only file writer (SVG / 2x PNG).
   * Writes to user Downloads by default (never inside any git repository).
   */
  public async saveManualExport(input: {
    format: "svg" | "png";
    filename?: string;
    contentBase64: string;
    directory?: string;
  }): Promise<{ path: string; filename: string; bytes: number }> {
    const buf = Buffer.from(input.contentBase64, "base64");
    if (buf.byteLength === 0) {
      throw new Error("Export payload is empty");
    }
    if (buf.byteLength > MAX_EXPORT_BYTES) {
      throw new Error(`Export payload exceeds ${MAX_EXPORT_BYTES} byte limit`);
    }

    const targetDir = input.directory?.trim()
      ? path.resolve(input.directory.trim())
      : path.join(os.homedir(), "Downloads");

    await mkdir(targetDir, { recursive: true });
    const filename = sanitizeFilename(input.filename, input.format);
    const outPath = path.join(targetDir, filename);
    await writeFile(outPath, buf);

    return {
      path: outPath,
      filename,
      bytes: buf.byteLength,
    };
  }
}
