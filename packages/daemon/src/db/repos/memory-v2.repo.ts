/**
 * Memory V2 SQLite Repository (`memory_nodes` + CJK Unigram/Bigram FTS5 `memory_nodes_fts`).
 *
 * Design invariants:
 * - Zero external embedding models (preserves `annad` ~200 MiB PrivateUsage budget).
 * - Additive-only SQLite tables, 100% `.prev` rollback compatible.
 * - Stable parameterized SQL queries (hits Bun `db.query()` statement cache without churn).
 * - Runtime URI canonicalization & prefix-based Reach::subtree filtering.
 */
import type { Database } from "bun:sqlite";
import type {
  MemoryDomain,
  MemoryLayer,
  MemoryNodeDTO,
  MemoryRecallHitDTO,
} from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { assertSafeGlobalMemoryContent, stripInvisibleChars } from "../memory-security.ts";
import {
  buildCjkSearchTokens,
  buildGlobalMemoryFtsQueries,
} from "./memory.repo.ts";
import { safeJsonParse, uuidv7 } from "../../utils/id.ts";

export const L0_CONSTITUTION_MAX_ITEMS = 8;

const VALID_DOMAINS = new Set<MemoryDomain>([
  "coding",
  "ui_dev",
  "release",
  "writing",
  "game_design",
  "ops",
  "qa",
  "general",
]);

export function normalizeMemoryDomain(raw: string | null | undefined): MemoryDomain | null {
  const cleaned = (raw ?? "").trim().toLowerCase();
  if (!cleaned) return null;
  if (cleaned === "dev" || cleaned === "code" || cleaned === "engineering") return "coding";
  if (cleaned === "ui" || cleaned === "frontend" || cleaned === "plugin_qa") return "ui_dev";
  if (cleaned === "release_ops" || cleaned === "deploy") return "release";
  if (cleaned === "novel" || cleaned === "creative" || cleaned === "content") return "writing";
  if (cleaned === "game" || cleaned === "gamedesign") return "game_design";
  if (VALID_DOMAINS.has(cleaned as MemoryDomain)) return cleaned as MemoryDomain;
  return null;
}

/**
 * Canonicalizes a Memory V2 URI (`brain://...` or `plugin://...`) and rejects traversal attacks.
 */
export function canonicalizeMemoryUri(raw: string): string {
  const trimmed = raw.trim().replace(/\\/g, "/");
  const schemeMatch = /^(brain|plugin):\/\/(.+)$/i.exec(trimmed);
  if (!schemeMatch) {
    throw new Error(`Invalid memory URI "${raw}": must start with brain:// or plugin://`);
  }
  const scheme = schemeMatch[1]!.toLowerCase();
  const restParts = schemeMatch[2]!
    .split("/")
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && p !== ".");
  if (restParts.length === 0 || restParts.some((p) => p === ".." || /[\u0000-\u001F]/.test(p))) {
    throw new Error(`Invalid memory URI "${raw}": path traversal or empty segments are forbidden`);
  }
  // Lowercase structural prefix segments while preserving safe trailing slug case normalization
  const normalizedParts = restParts.map((seg, idx) =>
    idx < 2 ? seg.toLowerCase() : seg.replace(/\s+/g, "-"),
  );
  return `${scheme}://${normalizedParts.join("/")}`;
}

export function normalizeMemoryScopePrefix(raw: string): string {
  const trimmed = raw.trim().replace(/\\/g, "/");
  if (/^brain:\/\/\*?$/i.test(trimmed)) return "brain://";
  if (/^plugin:\/\/\*?$/i.test(trimmed)) return "plugin://";
  const withoutWildcard = trimmed.replace(/\/\*+$/, "").replace(/\*+$/, "");
  const canonical = canonicalizeMemoryUri(withoutWildcard);
  return canonical.endsWith("/") ? canonical : `${canonical}/`;
}

export function isUriAllowedByPrefixes(uri: string, prefixes: readonly string[]): boolean {
  const normUri = uri.trim();
  for (const rawPrefix of prefixes) {
    const p = rawPrefix.trim();
    if (!p) continue;
    if (p === "brain://" && normUri.startsWith("brain://")) return true;
    if (p === "plugin://" && normUri.startsWith("plugin://")) return true;
    const withSlash = p.endsWith("/") ? p : `${p}/`;
    const withoutSlash = withSlash.slice(0, -1);
    if (normUri === withoutSlash || normUri.startsWith(withSlash)) {
      return true;
    }
  }
  return false;
}

export function inferLayerAndScopeFromUri(uri: string): {
  layer: MemoryLayer;
  scopePrefix: string;
  domain: MemoryDomain | null;
  projectSlug: string | null;
  pluginId: string | null;
} {
  const canonical = canonicalizeMemoryUri(uri);
  if (canonical.startsWith("plugin://")) {
    const rest = canonical.slice("plugin://".length);
    const pluginId = rest.split("/")[0] || "unknown";
    return {
      layer: "l3",
      scopePrefix: `plugin://${pluginId}/`,
      domain: null,
      projectSlug: null,
      pluginId,
    };
  }
  const rest = canonical.slice("brain://".length);
  const parts = rest.split("/");
  const root = parts[0] ?? "";
  if (root === "l0" || root === "constitution") {
    return {
      layer: "l0",
      scopePrefix: "brain://l0/constitution/",
      domain: null,
      projectSlug: null,
      pluginId: null,
    };
  }
  if (root === "domain") {
    const dom = normalizeMemoryDomain(parts[1]) ?? "general";
    return {
      layer: "l1",
      scopePrefix: `brain://domain/${dom}/`,
      domain: dom,
      projectSlug: null,
      pluginId: null,
    };
  }
  if (root === "project") {
    const slug = (parts[1] || "default").toLowerCase();
    return {
      layer: "l2",
      scopePrefix: `brain://project/${slug}/`,
      domain: null,
      projectSlug: slug,
      pluginId: null,
    };
  }
  const poolKind = (parts[1] || "learnings").toLowerCase();
  return {
    layer: "l3",
    scopePrefix: `brain://pool/${poolKind}/`,
    domain: null,
    projectSlug: null,
    pluginId: null,
  };
}

export function ensureMemoryNodesFtsTable(db: Database): boolean {
  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_nodes_fts USING fts5(
        node_id UNINDEXED,
        uri UNINDEXED,
        layer UNINDEXED,
        scope_prefix UNINDEXED,
        title,
        content,
        tags_text,
        cjk_tokens,
        tokenize='unicode61'
      );
    `);
    return true;
  } catch {
    return false;
  }
}

export function syncMemoryNodesFts(db: Database): void {
  if (!ensureMemoryNodesFtsTable(db)) return;
  try {
    const activeRows = db
      .query(
        "SELECT id, uri, layer, scope_prefix, title, content, tags_json FROM memory_nodes WHERE is_active = 1",
      )
      .all() as Array<{
      id: string;
      uri: string;
      layer: string;
      scope_prefix: string;
      title: string;
      content: string;
      tags_json: string;
    }>;
    const indexedRows = db
      .query("SELECT node_id FROM memory_nodes_fts")
      .all() as Array<{ node_id: string }>;
    const indexedIds = new Set(indexedRows.map((r) => r.node_id));
    const liveIds = new Set(activeRows.map((r) => r.id));

    const insertStmt = db.query(
      `INSERT INTO memory_nodes_fts (node_id, uri, layer, scope_prefix, title, content, tags_text, cjk_tokens)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const row of activeRows) {
      if (!indexedIds.has(row.id)) {
        const tags = safeJsonParse<string[]>(row.tags_json, []);
        const tagsText = tags.join(" ");
        const combined = `${row.title} ${row.content} ${tagsText}`;
        insertStmt.run(
          row.id,
          row.uri,
          row.layer,
          row.scope_prefix,
          row.title,
          row.content,
          tagsText,
          buildCjkSearchTokens(combined),
        );
      }
    }
    const delStmt = db.query("DELETE FROM memory_nodes_fts WHERE node_id = ?");
    for (const id of indexedIds) {
      if (!liveIds.has(id)) {
        delStmt.run(id);
      }
    }
  } catch {
    // Non-fatal: recall falls back to LIKE if FTS5 is unavailable
  }
}

interface MemoryNodeRow {
  id: string;
  uri: string;
  layer: MemoryLayer;
  scope_prefix: string;
  domain: string | null;
  project_id: string | null;
  plugin_id: string | null;
  category: string;
  title: string;
  content: string;
  summary: string | null;
  tags_json: string;
  source: string;
  source_ref: string | null;
  confidence: number;
  hit_count: number;
  last_hit_at: number | null;
  superseded_by: string | null;
  expires_at: number | null;
  is_active: number;
  created_at: number;
  updated_at: number;
}

function buildRecallSnippet(title: string, content: string, query: string, maxLen = 200): string {
  const clean = `${title ? `${title}: ` : ""}${content}`.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const qLower = query.trim().toLowerCase();
  const idx = qLower ? clean.toLowerCase().indexOf(qLower) : -1;
  if (idx < 0) return `${clean.slice(0, maxLen - 1)}…`;
  const start = Math.max(0, idx - 40);
  const end = Math.min(clean.length, start + maxLen);
  return `${start > 0 ? "…" : ""}${clean.slice(start, end)}${end < clean.length ? "…" : ""}`;
}

export class MemoryV2Repo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
    ensureMemoryNodesFtsTable(this.sqlite.db);
  }

  private mapRow(row: MemoryNodeRow): MemoryNodeDTO {
    return {
      id: row.id,
      uri: row.uri,
      layer: row.layer,
      scopePrefix: row.scope_prefix,
      domain: normalizeMemoryDomain(row.domain),
      projectId: row.project_id,
      pluginId: row.plugin_id,
      category: row.category,
      title: row.title,
      content: row.content,
      summary: row.summary,
      tags: safeJsonParse<string[]>(row.tags_json, []),
      source: row.source,
      sourceRef: row.source_ref,
      confidence: typeof row.confidence === "number" ? row.confidence : 1.0,
      hitCount: typeof row.hit_count === "number" ? row.hit_count : 0,
      lastHitAt: row.last_hit_at,
      supersededBy: row.superseded_by,
      expiresAt: row.expires_at,
      isActive: row.is_active === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private upsertFtsRow(node: MemoryNodeDTO): void {
    try {
      this.sqlite.db.query("DELETE FROM memory_nodes_fts WHERE node_id = ?").run(node.id);
      if (!node.isActive) return;
      const tagsText = node.tags.join(" ");
      const combined = `${node.title} ${node.content} ${tagsText}`;
      this.sqlite.db
        .query(
          `INSERT INTO memory_nodes_fts (node_id, uri, layer, scope_prefix, title, content, tags_text, cjk_tokens)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          node.id,
          node.uri,
          node.layer,
          node.scopePrefix,
          node.title,
          node.content,
          tagsText,
          buildCjkSearchTokens(combined),
        );
    } catch {
      // Non-fatal
    }
  }

  private deleteFtsRow(nodeId: string): void {
    try {
      this.sqlite.db.query("DELETE FROM memory_nodes_fts WHERE node_id = ?").run(nodeId);
    } catch {
      // Non-fatal
    }
  }

  public getById(id: string): MemoryNodeDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM memory_nodes WHERE id = ?")
      .get(id) as MemoryNodeRow | null;
    return row ? this.mapRow(row) : null;
  }

  public getByUri(uri: string): MemoryNodeDTO | null {
    const canonical = canonicalizeMemoryUri(uri);
    const row = this.sqlite.db
      .query("SELECT * FROM memory_nodes WHERE uri = ?")
      .get(canonical) as MemoryNodeRow | null;
    return row ? this.mapRow(row) : null;
  }

  public getBySourceRef(sourceRef: string): MemoryNodeDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM memory_nodes WHERE source_ref = ? LIMIT 1")
      .get(sourceRef) as MemoryNodeRow | null;
    return row ? this.mapRow(row) : null;
  }

  public countActiveL0(now = Date.now()): number {
    const row = this.sqlite.db
      .query(
        `SELECT COUNT(*) AS cnt FROM memory_nodes
         WHERE is_active = 1 AND layer = 'l0' AND superseded_by IS NULL
           AND (expires_at IS NULL OR expires_at > ?)`,
      )
      .get(now) as { cnt: number };
    return row.cnt;
  }

  public listActiveL0(limit = L0_CONSTITUTION_MAX_ITEMS, now = Date.now()): MemoryNodeDTO[] {
    const rows = this.sqlite.db
      .query(
        `SELECT * FROM memory_nodes
         WHERE is_active = 1 AND layer = 'l0' AND superseded_by IS NULL
           AND (expires_at IS NULL OR expires_at > ?)
         ORDER BY created_at ASC, id ASC
         LIMIT ?`,
      )
      .all(now, Math.max(1, Math.min(L0_CONSTITUTION_MAX_ITEMS, limit))) as MemoryNodeRow[];
    return rows.map((r) => this.mapRow(r));
  }

  public upsertNode(input: {
    uri: string;
    content: string;
    title?: string | null;
    summary?: string | null;
    category?: string;
    domain?: MemoryDomain | null;
    projectId?: string | null;
    pluginId?: string | null;
    tags?: string[];
    source?: string;
    sourceRef?: string | null;
    confidence?: number;
    expiresAt?: number | null;
    skipSecurityScan?: boolean;
    now?: number;
  }): MemoryNodeDTO {
    const canonical = canonicalizeMemoryUri(input.uri);
    const safeContent = input.skipSecurityScan
      ? stripInvisibleChars(input.content)
      : assertSafeGlobalMemoryContent(input.content);
    const rawTitle = (input.title ?? "").trim();
    const safeTitle = (
      rawTitle
        ? input.skipSecurityScan
          ? stripInvisibleChars(rawTitle)
          : assertSafeGlobalMemoryContent(rawTitle)
        : ""
    ).slice(0, 200);
    const rawSummary = input.summary?.trim() ?? "";
    const safeSummary = rawSummary
      ? (input.skipSecurityScan
          ? stripInvisibleChars(rawSummary)
          : assertSafeGlobalMemoryContent(rawSummary)
        ).slice(0, 500)
      : null;
    const inferred = inferLayerAndScopeFromUri(canonical);
    const domain = input.domain !== undefined ? input.domain : inferred.domain;
    const pluginId = input.pluginId !== undefined ? input.pluginId : inferred.pluginId;
    const tags = Array.from(
      new Set((input.tags ?? []).map((t) => t.trim()).filter((t) => t.length > 0)),
    ).slice(0, 24);
    const now = input.now ?? Date.now();
    const confidence =
      typeof input.confidence === "number" && Number.isFinite(input.confidence)
        ? Math.max(0, Math.min(1, input.confidence))
        : 1.0;

    const existing = this.getByUri(canonical);
    if (existing) {
      this.sqlite.db
        .query(
          `UPDATE memory_nodes
           SET layer = ?, scope_prefix = ?, domain = ?, project_id = ?, plugin_id = ?,
               category = ?, title = ?, content = ?, summary = ?, tags_json = ?,
               source = ?, source_ref = ?, confidence = ?, expires_at = ?,
               is_active = 1, superseded_by = NULL, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          inferred.layer,
          inferred.scopePrefix,
          domain,
          input.projectId !== undefined ? input.projectId : existing.projectId,
          pluginId,
          input.category ?? existing.category,
          safeTitle || existing.title,
          safeContent,
          safeSummary ?? existing.summary,
          JSON.stringify(tags.length > 0 ? tags : existing.tags),
          input.source ?? existing.source,
          input.sourceRef !== undefined ? input.sourceRef : existing.sourceRef,
          confidence,
          input.expiresAt !== undefined ? input.expiresAt : existing.expiresAt,
          now,
          existing.id,
        );
      const updated = this.getById(existing.id)!;
      this.upsertFtsRow(updated);
      return updated;
    }

    const id = uuidv7("mnode");
    this.sqlite.db
      .query(
        `INSERT INTO memory_nodes (
           id, uri, layer, scope_prefix, domain, project_id, plugin_id,
           category, title, content, summary, tags_json, source, source_ref,
           confidence, hit_count, last_hit_at, superseded_by, expires_at,
           is_active, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, 1, ?, ?)`,
      )
      .run(
        id,
        canonical,
        inferred.layer,
        inferred.scopePrefix,
        domain,
        input.projectId ?? null,
        pluginId,
        input.category ?? "fact",
        safeTitle,
        safeContent,
        safeSummary,
        JSON.stringify(tags),
        input.source ?? "anna",
        input.sourceRef ?? null,
        confidence,
        input.expiresAt ?? null,
        now,
        now,
      );
    const created = this.getById(id)!;
    this.upsertFtsRow(created);
    return created;
  }

  public deactivateById(id: string, opts?: { supersededBy?: string | null; now?: number }): boolean {
    const now = opts?.now ?? Date.now();
    const res = this.sqlite.db
      .query(
        `UPDATE memory_nodes
         SET is_active = 0,
             superseded_by = COALESCE(?, superseded_by),
             updated_at = ?
         WHERE id = ? AND is_active = 1`,
      )
      .run(opts?.supersededBy ?? null, now, id);
    if (res.changes > 0) {
      this.deleteFtsRow(id);
      return true;
    }
    return false;
  }

  public deactivateByUri(uri: string, opts?: { supersededBy?: string | null; now?: number }): boolean {
    const node = this.getByUri(uri);
    if (!node) return false;
    return this.deactivateById(node.id, opts);
  }

  public mergeDuplicateIntoCanonical(input: {
    canonicalId: string;
    duplicateId: string;
    mergedTags: string[];
    addedHits: number;
    now?: number;
  }): void {
    const now = input.now ?? Date.now();
    this.sqlite.transaction(() => {
      this.sqlite.db
        .query(
          `UPDATE memory_nodes
           SET tags_json = ?, hit_count = hit_count + ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(JSON.stringify(input.mergedTags.slice(0, 24)), Math.max(0, input.addedHits), now, input.canonicalId);
      this.sqlite.db
        .query(
          `UPDATE memory_nodes
           SET is_active = 0, superseded_by = ?, updated_at = ?
           WHERE id = ? AND is_active = 1`,
        )
        .run(input.canonicalId, now, input.duplicateId);
      this.deleteFtsRow(input.duplicateId);
      const updatedWinner = this.getById(input.canonicalId);
      if (updatedWinner) {
        this.upsertFtsRow(updatedWinner);
      }
    });
  }

  public demoteL0NodeToL1(node: MemoryNodeDTO, targetDomain: MemoryDomain, now = Date.now()): MemoryNodeDTO {
    const slugPart = node.uri.split("/").pop() || node.id;
    let nextUri = `brain://domain/${targetDomain}/${slugPart}`;
    if (this.getByUri(nextUri) && this.getByUri(nextUri)?.id !== node.id) {
      nextUri = `brain://domain/${targetDomain}/${slugPart}-${node.id.slice(-6)}`;
    }
    const nextScope = `brain://domain/${targetDomain}/`;
    this.sqlite.db
      .query(
        `UPDATE memory_nodes
         SET uri = ?, layer = 'l1', scope_prefix = ?, domain = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(nextUri, nextScope, targetDomain, now, node.id);
    const updated = this.getById(node.id)!;
    this.upsertFtsRow(updated);
    return updated;
  }

  public updateNodeById(
    id: string,
    input: {
      uri?: string;
      title?: string;
      content?: string;
      summary?: string | null;
      category?: string;
      domain?: MemoryDomain | null;
      projectId?: string | null;
      tags?: string[];
      skipSecurityScan?: boolean;
      now?: number;
    },
  ): MemoryNodeDTO | null {
    const existing = this.getById(id);
    if (!existing) return null;

    let nextUri = existing.uri;
    if (input.uri?.trim()) {
      const candidate = canonicalizeMemoryUri(input.uri);
      const conflict = this.getByUri(candidate);
      if (conflict && conflict.id !== existing.id) {
        nextUri = `${candidate}-${existing.id.slice(-6)}`;
      } else {
        nextUri = candidate;
      }
    }

    const inferred = inferLayerAndScopeFromUri(nextUri);
    const safeContent =
      input.content !== undefined
        ? input.skipSecurityScan
          ? stripInvisibleChars(input.content)
          : assertSafeGlobalMemoryContent(input.content)
        : existing.content;
    const safeTitle =
      input.title !== undefined
        ? (input.title.trim()
            ? input.skipSecurityScan
              ? stripInvisibleChars(input.title)
              : assertSafeGlobalMemoryContent(input.title)
            : ""
          ).slice(0, 200)
        : existing.title;
    const safeSummary =
      input.summary !== undefined
        ? input.summary?.trim()
          ? (input.skipSecurityScan
              ? stripInvisibleChars(input.summary)
              : assertSafeGlobalMemoryContent(input.summary)
            ).slice(0, 500)
          : null
        : existing.summary;
    const nextCategory = input.category?.trim() ? input.category.trim().slice(0, 60) : existing.category;
    const nextDomain =
      inferred.layer === "l1"
        ? (input.domain ?? inferred.domain ?? "general")
        : input.domain !== undefined
          ? input.domain
          : inferred.domain;
    const nextProjectId =
      inferred.layer === "l2"
        ? input.projectId !== undefined
          ? input.projectId
          : existing.projectId
        : null;
    const nextTags =
      input.tags !== undefined
        ? Array.from(new Set(input.tags.map((t) => t.trim()).filter((t) => t.length > 0))).slice(0, 24)
        : existing.tags;
    const now = input.now ?? Date.now();

    this.sqlite.db
      .query(
        `UPDATE memory_nodes
         SET uri = ?, layer = ?, scope_prefix = ?, domain = ?, project_id = ?, plugin_id = ?,
             category = ?, title = ?, content = ?, summary = ?, tags_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        nextUri,
        inferred.layer,
        inferred.scopePrefix,
        nextDomain,
        nextProjectId,
        inferred.pluginId,
        nextCategory,
        safeTitle,
        safeContent,
        safeSummary,
        JSON.stringify(nextTags),
        now,
        existing.id,
      );

    const updated = this.getById(existing.id)!;
    this.upsertFtsRow(updated);
    return updated;
  }

  public listNodes(input: {
    readPrefixes: readonly string[];
    scope?: string | null;
    layer?: MemoryLayer | null;
    domain?: MemoryDomain | null;
    projectId?: string | null;
    includeInactive?: boolean;
    limit?: number;
    now?: number;
  }): MemoryNodeDTO[] {
    const now = input.now ?? Date.now();
    const limit = Math.max(1, Math.min(200, Math.floor(input.limit ?? 50)));
    const activeOnly = input.includeInactive === true ? 0 : 1;
    const layer = input.layer ?? null;
    const domain = input.domain ?? null;
    const projectId = input.projectId ?? null;
    const scopePrefix = input.scope?.trim() ? normalizeMemoryScopePrefix(input.scope) : null;

    // Fetch bounded candidate window via stable SQL, then apply strict runtime Reach::subtree filter
    const rows = this.sqlite.db
      .query(
        `SELECT * FROM memory_nodes
         WHERE (? = 0 OR (is_active = 1 AND superseded_by IS NULL AND (expires_at IS NULL OR expires_at > ?)))
           AND (? IS NULL OR layer = ?)
           AND (? IS NULL OR domain = ?)
           AND (? IS NULL OR project_id = ?)
         ORDER BY layer ASC, hit_count DESC, updated_at DESC
         LIMIT ?`,
      )
      .all(
        activeOnly,
        now,
        layer,
        layer,
        domain,
        domain,
        projectId,
        projectId,
        Math.min(500, limit * 4),
      ) as MemoryNodeRow[];

    const out: MemoryNodeDTO[] = [];
    for (const row of rows) {
      if (!isUriAllowedByPrefixes(row.uri, input.readPrefixes)) continue;
      if (scopePrefix && !isUriAllowedByPrefixes(row.uri, [scopePrefix])) continue;
      out.push(this.mapRow(row));
      if (out.length >= limit) break;
    }
    return out;
  }

  public recall(input: {
    query: string;
    readPrefixes: readonly string[];
    scope?: string | null;
    layer?: MemoryLayer | null;
    domain?: MemoryDomain | null;
    topK?: number;
    includeInactive?: boolean;
    now?: number;
  }): MemoryRecallHitDTO[] {
    const rawQuery = input.query.trim();
    if (!rawQuery) return [];
    const now = input.now ?? Date.now();
    const topK = Math.max(1, Math.min(20, Math.floor(input.topK ?? 5)));
    const fetchCap = Math.min(200, topK * 8);
    const activeOnly = input.includeInactive === true ? 0 : 1;
    const layer = input.layer ?? null;
    const domain = input.domain ?? null;
    const scopePrefix = input.scope?.trim() ? normalizeMemoryScopePrefix(input.scope) : null;

    const filterRow = (row: MemoryNodeRow): boolean => {
      if (!isUriAllowedByPrefixes(row.uri, input.readPrefixes)) return false;
      if (scopePrefix && !isUriAllowedByPrefixes(row.uri, [scopePrefix])) return false;
      return true;
    };

    const recordHits = (ids: string[]) => {
      if (ids.length === 0) return;
      try {
        this.sqlite.db
          .query(
            `UPDATE memory_nodes
             SET hit_count = hit_count + 1, last_hit_at = ?
             WHERE id IN (SELECT value FROM json_each(?))`,
          )
          .run(now, JSON.stringify(ids));
      } catch {
        // non-fatal
      }
    };

    const ftsQueries = buildGlobalMemoryFtsQueries(rawQuery);
    if (ftsQueries) {
      const runFts = (expr: string) =>
        this.sqlite.db
          .query(
            `SELECT mn.*, bm25(memory_nodes_fts) AS rank_score
             FROM memory_nodes_fts
             JOIN memory_nodes mn ON mn.id = memory_nodes_fts.node_id
             WHERE memory_nodes_fts MATCH ?
               AND (? = 0 OR (mn.is_active = 1 AND mn.superseded_by IS NULL AND (mn.expires_at IS NULL OR mn.expires_at > ?)))
               AND (? IS NULL OR mn.layer = ?)
               AND (? IS NULL OR mn.domain = ?)
             ORDER BY rank_score ASC, mn.hit_count DESC, mn.updated_at DESC
             LIMIT ?`,
          )
          .all(expr, activeOnly, now, layer, layer, domain, domain, fetchCap) as Array<
          MemoryNodeRow & { rank_score: number }
        >;
      try {
        let rows = runFts(ftsQueries.strict).filter(filterRow);
        if (rows.length === 0 && ftsQueries.relaxed !== ftsQueries.strict) {
          rows = runFts(ftsQueries.relaxed).filter(filterRow);
        }
        if (rows.length > 0) {
          const sliced = rows.slice(0, topK);
          recordHits(sliced.map((r) => r.id));
          return sliced.map((row) => {
            const node = this.mapRow({ ...row, hit_count: row.hit_count + 1, last_hit_at: now });
            const positiveScore = Number.isFinite(row.rank_score)
              ? Math.max(0.01, Number((-row.rank_score + 1).toFixed(4)))
              : 1;
            return {
              node,
              score: positiveScore,
              snippet: buildRecallSnippet(node.title, node.content, rawQuery),
              matchSource: "fts5" as const,
            };
          });
        }
      } catch {
        // fall through to LIKE fallback
      }
    }

    const escaped = rawQuery.toLowerCase().replace(/[\\%_]/g, "\\$&");
    const likePattern = `%${escaped}%`;
    const rows = (
      this.sqlite.db
        .query(
          `SELECT * FROM memory_nodes
           WHERE (LOWER(content) LIKE ? ESCAPE '\\' OR LOWER(title) LIKE ? ESCAPE '\\' OR LOWER(tags_json) LIKE ? ESCAPE '\\')
             AND (? = 0 OR (is_active = 1 AND superseded_by IS NULL AND (expires_at IS NULL OR expires_at > ?)))
             AND (? IS NULL OR layer = ?)
             AND (? IS NULL OR domain = ?)
           ORDER BY hit_count DESC, updated_at DESC
           LIMIT ?`,
        )
        .all(
          likePattern,
          likePattern,
          likePattern,
          activeOnly,
          now,
          layer,
          layer,
          domain,
          domain,
          fetchCap,
        ) as MemoryNodeRow[]
    ).filter(filterRow);

    const sliced = rows.slice(0, topK);
    recordHits(sliced.map((r) => r.id));
    return sliced.map((row, idx) => {
      const node = this.mapRow({ ...row, hit_count: row.hit_count + 1, last_hit_at: now });
      return {
        node,
        score: Number((1 / (idx + 1)).toFixed(4)),
        snippet: buildRecallSnippet(node.title, node.content, rawQuery),
        matchSource: "fallback" as const,
      };
    });
  }

  public listAllActiveForConsolidation(scopePrefix?: string | null): MemoryNodeDTO[] {
    const rows = this.sqlite.db
      .query(
        `SELECT * FROM memory_nodes
         WHERE is_active = 1 AND superseded_by IS NULL
         ORDER BY layer ASC, created_at ASC, id ASC`,
      )
      .all() as MemoryNodeRow[];
    const mapped = rows.map((r) => this.mapRow(r));
    if (!scopePrefix?.trim()) return mapped;
    const norm = normalizeMemoryScopePrefix(scopePrefix);
    return mapped.filter((n) => isUriAllowedByPrefixes(n.uri, [norm]));
  }
}
