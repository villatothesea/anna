import type {
  GlobalMemoryCategory,
  GlobalMemoryItemDTO,
  GlobalMemorySearchHitDTO,
  ProjectMemoryCategory,
  ProjectMemoryItemDTO,
} from "@anna/shared";
import type { Database } from "bun:sqlite";
import type { AnnaSqlite } from "../sqlite.ts";
import { assertSafeGlobalMemoryContent } from "../memory-security.ts";
import { uuidv7 } from "../../utils/id.ts";

const CJK_RUN_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]+/g;
const MAX_CJK_INDEX_TOKENS = 400;

/**
 * Generates space-separated CJK unigrams + bigrams so SQLite FTS5 `unicode61`
 * natively indexes and BM25-ranks 1-char, 2-char, and multi-char CJK queries
 * alongside standard English/alphanumeric words.
 */
export function buildCjkSearchTokens(text: string): string {
  const tokens: string[] = [];
  const seen = new Set<string>();
  const push = (tok: string) => {
    if (!tok || seen.has(tok) || tokens.length >= MAX_CJK_INDEX_TOKENS) return;
    seen.add(tok);
    tokens.push(tok);
  };
  for (const match of text.matchAll(CJK_RUN_RE)) {
    const run = match[0];
    const chars = Array.from(run);
    for (let i = 0; i < chars.length; i++) {
      push(chars[i]!);
      if (i + 1 < chars.length) {
        push(chars[i]! + chars[i + 1]!);
      }
      if (tokens.length >= MAX_CJK_INDEX_TOKENS) break;
    }
    if (tokens.length >= MAX_CJK_INDEX_TOKENS) break;
  }
  return tokens.join(" ");
}

/**
 * Builds FTS5 MATCH expressions (strict AND first, relaxed OR second) combining
 * English/ASCII terms and CJK bigrams/unigrams.
 * Contiguous CJK phrases require all of their bigrams (AND) so "反向代理" matches precisely.
 */
export function buildGlobalMemoryFtsQueries(rawQuery: string): { strict: string; relaxed: string } | null {
  const cleaned = rawQuery.trim();
  if (!cleaned) return null;

  const groups: string[] = [];
  const flatTerms: string[] = [];
  const seenFlat = new Set<string>();
  const addFlat = (t: string) => {
    if (!seenFlat.has(t) && flatTerms.length < 24) {
      seenFlat.add(t);
      flatTerms.push(t);
    }
  };

  for (const m of cleaned.matchAll(/[A-Za-z0-9_.-]{2,}/g)) {
    const w = m[0].replace(/^[-.]+|[-.]+$/g, "");
    if (!w) continue;
    const norm = w.toLowerCase();
    const expr =
      w.length >= 3 && /^[A-Za-z0-9_]+$/.test(w)
        ? `"${norm}"*`
        : `"${norm.replace(/"/g, '""')}"`;
    groups.push(expr);
    addFlat(expr);
  }

  for (const m of cleaned.matchAll(CJK_RUN_RE)) {
    const chars = Array.from(m[0]);
    if (chars.length === 1) {
      const expr = `"${chars[0]!}"`;
      groups.push(expr);
      addFlat(expr);
    } else {
      const phraseBigrams: string[] = [];
      for (let i = 0; i + 1 < chars.length && phraseBigrams.length < 12; i++) {
        const expr = `"${chars[i]!}${chars[i + 1]!}"`;
        phraseBigrams.push(expr);
        addFlat(expr);
      }
      if (phraseBigrams.length === 1) {
        groups.push(phraseBigrams[0]!);
      } else if (phraseBigrams.length > 1) {
        groups.push(`(${phraseBigrams.join(" AND ")})`);
      }
    }
  }

  if (groups.length === 0) return null;
  const strict = groups.join(" AND ");
  const relaxed = groups.length > 1 ? groups.join(" OR ") : strict;
  return { strict, relaxed };
}

export function buildGlobalMemoryFtsQuery(rawQuery: string): string | null {
  return buildGlobalMemoryFtsQueries(rawQuery)?.strict ?? null;
}

export function ensureGlobalMemoryFtsTable(db: Database): boolean {
  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS global_memory_fts USING fts5(
        memory_id UNINDEXED,
        category UNINDEXED,
        content,
        cjk_tokens,
        tokenize='unicode61'
      );
    `);
    return true;
  } catch {
    return false;
  }
}

export function syncGlobalMemoryFts(db: Database): void {
  if (!ensureGlobalMemoryFtsTable(db)) return;
  try {
    const existingRows = db
      .query("SELECT id, category, content FROM global_memory")
      .all() as Array<{ id: string; category: string; content: string }>;
    const indexedRows = db
      .query("SELECT memory_id FROM global_memory_fts")
      .all() as Array<{ memory_id: string }>;
    const indexedIds = new Set(indexedRows.map((r) => r.memory_id));
    const liveIds = new Set(existingRows.map((r) => r.id));

    const insertStmt = db.query(
      "INSERT INTO global_memory_fts (memory_id, category, content, cjk_tokens) VALUES (?, ?, ?, ?)",
    );
    for (const row of existingRows) {
      if (!indexedIds.has(row.id)) {
        insertStmt.run(row.id, row.category, row.content, buildCjkSearchTokens(row.content));
      }
    }
    const delStmt = db.query("DELETE FROM global_memory_fts WHERE memory_id = ?");
    for (const id of indexedIds) {
      if (!liveIds.has(id)) {
        delStmt.run(id);
      }
    }
  } catch {
    // Non-fatal: searchGlobal falls back to LIKE if FTS5 is unavailable
  }
}

function buildSearchSnippet(content: string, query: string, maxLen = 180): string {
  const clean = content.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const lower = clean.toLowerCase();
  const qLower = query.trim().toLowerCase();
  const idx = qLower ? lower.indexOf(qLower) : -1;
  if (idx < 0) return `${clean.slice(0, maxLen - 1)}…`;
  const start = Math.max(0, idx - 40);
  const end = Math.min(clean.length, start + maxLen);
  return `${start > 0 ? "…" : ""}${clean.slice(start, end)}${end < clean.length ? "…" : ""}`;
}

interface GlobalMemoryRow {
  id: string;
  version_added: number;
  category: GlobalMemoryCategory;
  content: string;
  source: string;
  is_active: number;
  scope_uri?: string | null;
  domain?: string | null;
  created_at: number;
  updated_at: number;
}

interface ProjectMemoryRow {
  id: string;
  project_id: string;
  version_added: number;
  category: ProjectMemoryCategory;
  title: string | null;
  content: string;
  decided_by: string;
  source_decision_id: string | null;
  source_meeting_id: string | null;
  is_active: number;
  created_at: number;
  updated_at: number;
}

export class MemoryRepo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  private mapGlobal(row: GlobalMemoryRow): GlobalMemoryItemDTO {
    return {
      id: row.id,
      versionAdded: row.version_added,
      category: row.category,
      content: row.content,
      source: row.source,
      isActive: row.is_active === 1,
      ...(row.scope_uri ? { scopeUri: row.scope_uri } : {}),
      ...(row.domain ? { domain: row.domain as GlobalMemoryItemDTO["domain"] } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapProject(row: ProjectMemoryRow): ProjectMemoryItemDTO {
    return {
      id: row.id,
      projectId: row.project_id,
      versionAdded: row.version_added,
      category: row.category,
      title: row.title,
      content: row.content,
      decidedBy: row.decided_by,
      sourceDecisionId: row.source_decision_id,
      sourceMeetingId: row.source_meeting_id,
      isActive: row.is_active === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  // ---- Global Memory ----

  private upsertGlobalFtsRow(id: string, category: string, content: string): void {
    try {
      this.sqlite.db.query("DELETE FROM global_memory_fts WHERE memory_id = ?").run(id);
      this.sqlite.db
        .query(
          "INSERT INTO global_memory_fts (memory_id, category, content, cjk_tokens) VALUES (?, ?, ?, ?)",
        )
        .run(id, category, content, buildCjkSearchTokens(content));
    } catch {
      // Non-fatal if FTS5 table is unavailable
    }
  }

  public listGlobalActive(): GlobalMemoryItemDTO[] {
    const rows = this.sqlite.db
      .query(
        `SELECT * FROM global_memory WHERE is_active = 1 ORDER BY created_at ASC`,
      )
      .all() as GlobalMemoryRow[];
    return rows.map((r) => this.mapGlobal(r));
  }

  public addGlobal(input: {
    versionAdded: number;
    category: GlobalMemoryCategory;
    content: string;
    source?: string;
  }): GlobalMemoryItemDTO {
    const now = Date.now();
    const id = uuidv7("gmem");
    this.sqlite.db
      .query(
        `INSERT INTO global_memory (id, version_added, category, content, source, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(id, input.versionAdded, input.category, input.content, input.source ?? "founder", now, now);
    this.upsertGlobalFtsRow(id, input.category, input.content);
    const row = this.sqlite.db
      .query("SELECT * FROM global_memory WHERE id = ?")
      .get(id) as GlobalMemoryRow;
    return this.mapGlobal(row);
  }

  public updateGlobal(input: {
    id: string;
    content: string;
    category?: GlobalMemoryCategory;
  }): GlobalMemoryItemDTO | null {
    const existing = this.sqlite.db
      .query("SELECT * FROM global_memory WHERE id = ? AND is_active = 1")
      .get(input.id) as GlobalMemoryRow | null;
    if (!existing) return null;
    const now = Date.now();
    const nextCategory = input.category ?? existing.category;
    this.sqlite.db
      .query(
        `UPDATE global_memory SET content = ?, category = ?, updated_at = ? WHERE id = ?`,
      )
      .run(input.content, nextCategory, now, input.id);
    this.upsertGlobalFtsRow(input.id, nextCategory, input.content);
    const row = this.sqlite.db
      .query("SELECT * FROM global_memory WHERE id = ?")
      .get(input.id) as GlobalMemoryRow;
    return this.mapGlobal(row);
  }

  public deactivateGlobal(id: string): boolean {
    const res = this.sqlite.db
      .query("UPDATE global_memory SET is_active = 0, updated_at = ? WHERE id = ? AND is_active = 1")
      .run(Date.now(), id);
    return res.changes > 0;
  }

  public searchGlobal(input: {
    query: string;
    category?: GlobalMemoryCategory;
    includeInactive?: boolean;
    limit?: number;
  }): GlobalMemorySearchHitDTO[] {
    const rawQuery = input.query.trim();
    if (!rawQuery) return [];
    const limit = Math.max(1, Math.min(50, Math.floor(input.limit ?? 15)));
    const activeOnly = input.includeInactive === true ? 0 : 1;
    const categoryFilter = input.category ?? null;

    const ftsQueries = buildGlobalMemoryFtsQueries(rawQuery);
    if (ftsQueries) {
      const runFts = (expr: string) =>
        this.sqlite.db
          .query(
            `SELECT gm.*, bm25(global_memory_fts) AS rank_score
             FROM global_memory_fts
             JOIN global_memory gm ON gm.id = global_memory_fts.memory_id
             WHERE global_memory_fts MATCH ?
               AND (? = 0 OR gm.is_active = 1)
               AND (? IS NULL OR gm.category = ?)
             ORDER BY rank_score ASC, gm.updated_at DESC
             LIMIT ?`,
          )
          .all(expr, activeOnly, categoryFilter, categoryFilter, limit) as Array<
          GlobalMemoryRow & { rank_score: number }
        >;
      try {
        let rows = runFts(ftsQueries.strict);
        if (rows.length === 0 && ftsQueries.relaxed !== ftsQueries.strict) {
          rows = runFts(ftsQueries.relaxed);
        }
        if (rows.length > 0) {
          return rows.map((row) => {
            const item = this.mapGlobal(row);
            // bm25() returns negative scores (closer to -inf = better match); invert to positive score
            const positiveScore = Number.isFinite(row.rank_score)
              ? Math.max(0.01, Number((-row.rank_score + 1).toFixed(4)))
              : 1;
            return {
              item,
              score: positiveScore,
              snippet: buildSearchSnippet(item.content, rawQuery),
              matchSource: "fts5" as const,
            };
          });
        }
      } catch {
        // Fall through to LIKE fallback below
      }
    }

    // Fallback: case-insensitive substring match for punctuation/symbol queries or when FTS5 had 0 hits
    const escaped = rawQuery.toLowerCase().replace(/[\\%_]/g, "\\$&");
    const likePattern = `%${escaped}%`;
    const rows = this.sqlite.db
      .query(
        `SELECT * FROM global_memory
         WHERE LOWER(content) LIKE ? ESCAPE '\\'
           AND (? = 0 OR is_active = 1)
           AND (? IS NULL OR category = ?)
         ORDER BY updated_at DESC
         LIMIT ?`,
      )
      .all(likePattern, activeOnly, categoryFilter, categoryFilter, limit) as GlobalMemoryRow[];
    return rows.map((row, idx) => {
      const item = this.mapGlobal(row);
      return {
        item,
        score: Number((1 / (idx + 1)).toFixed(4)),
        snippet: buildSearchSnippet(item.content, rawQuery),
        matchSource: "fallback" as const,
      };
    });
  }

  // ---- Project Memory ----

  public listProjectActive(projectId: string): ProjectMemoryItemDTO[] {
    const rows = this.sqlite.db
      .query(
        `SELECT * FROM project_memory WHERE project_id = ? AND is_active = 1 ORDER BY created_at DESC`,
      )
      .all(projectId) as ProjectMemoryRow[];
    return rows.map((r) => this.mapProject(r));
  }

  public listRecentDecisionsAcrossProjects(limit = 20): ProjectMemoryItemDTO[] {
    const rows = this.sqlite.db
      .query(
        `SELECT * FROM project_memory WHERE is_active = 1 AND category = 'decision'
         ORDER BY created_at DESC LIMIT ?`,
      )
      .all(limit) as ProjectMemoryRow[];
    return rows.map((r) => this.mapProject(r));
  }

  public addProject(input: {
    projectId: string;
    versionAdded: number;
    category: ProjectMemoryCategory;
    title?: string | null;
    content: string;
    decidedBy?: string;
    sourceDecisionId?: string | null;
    sourceMeetingId?: string | null;
  }): ProjectMemoryItemDTO {
    const safeContent = assertSafeGlobalMemoryContent(input.content);
    const now = Date.now();
    const id = uuidv7("pmem");
    this.sqlite.db
      .query(
        `INSERT INTO project_memory (
           id, project_id, version_added, category, title, content, decided_by,
           source_decision_id, source_meeting_id, is_active, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(
        id,
        input.projectId,
        input.versionAdded,
        input.category,
        input.title ?? null,
        safeContent,
        input.decidedBy ?? "Founder",
        input.sourceDecisionId ?? null,
        input.sourceMeetingId ?? null,
        now,
        now,
      );
    const row = this.sqlite.db
      .query("SELECT * FROM project_memory WHERE id = ?")
      .get(id) as ProjectMemoryRow;
    return this.mapProject(row);
  }

  public updateProject(input: {
    projectId: string;
    id: string;
    content: string;
    title?: string | null;
  }): ProjectMemoryItemDTO | null {
    const existing = this.sqlite.db
      .query("SELECT * FROM project_memory WHERE id = ? AND project_id = ? AND is_active = 1")
      .get(input.id, input.projectId) as ProjectMemoryRow | null;
    if (!existing) return null;
    const safeContent = assertSafeGlobalMemoryContent(input.content);
    const now = Date.now();
    this.sqlite.db
      .query(
        `UPDATE project_memory SET content = ?, title = ?, updated_at = ? WHERE id = ?`,
      )
      .run(safeContent, input.title !== undefined ? input.title : existing.title, now, input.id);
    const row = this.sqlite.db
      .query("SELECT * FROM project_memory WHERE id = ?")
      .get(input.id) as ProjectMemoryRow;
    return this.mapProject(row);
  }

  public deactivateProject(projectId: string, id: string): boolean {
    const res = this.sqlite.db
      .query(
        "UPDATE project_memory SET is_active = 0, updated_at = ? WHERE id = ? AND project_id = ? AND is_active = 1",
      )
      .run(Date.now(), id, projectId);
    return res.changes > 0;
  }
}
