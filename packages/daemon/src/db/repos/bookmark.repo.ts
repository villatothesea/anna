import { DEFAULT_BOOKMARK_CATEGORY, type BookmarkItem } from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { uuidv7 } from "../../utils/id.ts";

interface BookmarkRow {
  id: string;
  title: string;
  category: string;
  url: string | null;
  author: string | null;
  summary: string;
  tags_json: string | null;
  created_at: number;
  updated_at: number;
}

export interface BookmarkInput {
  id?: string;
  title: string;
  category?: string | null;
  url?: string | null;
  author?: string | null;
  summary?: string;
  tags?: string[] | null;
  /** Client-side creation time (kept when uploading bookmarks created offline). */
  createdAt?: number;
  updatedAt?: number;
}

/** Partial edit; `null` clears `url` / `author` / `tags`. */
export interface BookmarkPatch {
  title?: string;
  category?: string;
  url?: string | null;
  author?: string | null;
  summary?: string;
  tags?: string[] | null;
}

function normalizeTags(tags: string[] | null | undefined): string[] | null {
  if (!tags) return null;
  const out: string[] = [];
  for (const raw of tags) {
    const t = raw.trim();
    if (t && !out.includes(t)) out.push(t);
  }
  return out.length > 0 ? out : null;
}

function parseTags(json: string | null): string[] | undefined {
  if (!json) return undefined;
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) return undefined;
    const tags = parsed.filter((t): t is string => typeof t === "string" && t.length > 0);
    return tags.length > 0 ? tags : undefined;
  } catch {
    return undefined;
  }
}

function emptyToNull(v: string | null | undefined): string | null {
  const t = v?.trim();
  return t ? t : null;
}

/** Calendar 「收藏区」 persistence (newest first). */
export class BookmarkRepo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  private map(row: BookmarkRow): BookmarkItem {
    const tags = parseTags(row.tags_json);
    return {
      id: row.id,
      title: row.title,
      category: row.category,
      ...(row.url ? { url: row.url } : {}),
      ...(row.author ? { author: row.author } : {}),
      summary: row.summary,
      ...(tags ? { tags } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public list(category?: string): BookmarkItem[] {
    const rows = category
      ? (this.sqlite.db
          .query("SELECT * FROM bookmarks WHERE category = ? ORDER BY created_at DESC, rowid DESC")
          .all(category) as BookmarkRow[])
      : (this.sqlite.db
          .query("SELECT * FROM bookmarks ORDER BY created_at DESC, rowid DESC")
          .all() as BookmarkRow[]);
    return rows.map((r) => this.map(r));
  }

  public getById(id: string): BookmarkItem | null {
    const row = this.sqlite.db.query("SELECT * FROM bookmarks WHERE id = ?").get(id) as BookmarkRow | null;
    return row ? this.map(row) : null;
  }

  /** Inserts a bookmark; an existing explicit `id` is updated instead (idempotent re-add). */
  public add(input: BookmarkInput): BookmarkItem {
    const id = input.id ?? uuidv7("bm");
    if (this.getById(id)) {
      return this.update(id, {
        title: input.title,
        ...(input.category != null ? { category: input.category } : {}),
        ...(input.url !== undefined ? { url: input.url } : {}),
        ...(input.author !== undefined ? { author: input.author } : {}),
        ...(input.summary !== undefined ? { summary: input.summary } : {}),
        ...(input.tags !== undefined ? { tags: input.tags } : {}),
      })!;
    }
    const now = Date.now();
    const createdAt = input.createdAt !== undefined && Number.isFinite(input.createdAt) ? input.createdAt : now;
    const updatedAt = input.updatedAt !== undefined && Number.isFinite(input.updatedAt) ? input.updatedAt : createdAt;
    const tags = normalizeTags(input.tags);
    this.sqlite.db
      .query(
        `INSERT INTO bookmarks (id, title, category, url, author, summary, tags_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.title.trim(),
        emptyToNull(input.category) ?? DEFAULT_BOOKMARK_CATEGORY,
        emptyToNull(input.url),
        emptyToNull(input.author),
        input.summary ?? "",
        tags ? JSON.stringify(tags) : null,
        createdAt,
        updatedAt,
      );
    return this.getById(id)!;
  }

  public update(id: string, patch: BookmarkPatch): BookmarkItem | null {
    const cur = this.getById(id);
    if (!cur) return null;
    const tags = patch.tags === undefined ? normalizeTags(cur.tags) : normalizeTags(patch.tags);
    this.sqlite.db
      .query(
        `UPDATE bookmarks
         SET title = ?, category = ?, url = ?, author = ?, summary = ?, tags_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.title?.trim() || cur.title,
        emptyToNull(patch.category) ?? cur.category,
        patch.url === undefined ? (cur.url ?? null) : emptyToNull(patch.url),
        patch.author === undefined ? (cur.author ?? null) : emptyToNull(patch.author),
        patch.summary ?? cur.summary,
        tags ? JSON.stringify(tags) : null,
        Date.now(),
        id,
      );
    return this.getById(id);
  }

  public delete(id: string): boolean {
    return this.sqlite.db.query("DELETE FROM bookmarks WHERE id = ?").run(id).changes > 0;
  }
}
