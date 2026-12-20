import type {
  DeliverableDTO,
  DeliverableKind,
  DeliverablePrecheckResultDTO,
  DeliverablePurpose,
  DeliverableStatus,
} from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { safeJsonParse, uuidv7 } from "../../utils/id.ts";

interface DeliverableRow {
  id: string;
  project_id: string | null;
  project_name: string | null;
  sub_agent_id: string | null;
  worker_code: string | null;
  title: string;
  summary: string | null;
  path: string;
  kind: string;
  purpose?: string | null;
  precheck_json?: string | null;
  status: string;
  viewed_at: number | null;
  archived_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface DeliverableUpsertInput {
  title: string;
  path: string;
  summary?: string | null;
  kind: DeliverableKind;
  purpose?: DeliverablePurpose;
  precheck?: DeliverablePrecheckResultDTO | null;
  projectId?: string | null;
  projectName?: string | null;
  subAgentId?: string | null;
  workerCode?: string | null;
  now?: number;
}

export interface DeliverableListFilter {
  status?: "pending" | "archived" | "all";
  projectId?: string;
}

const VALID_KINDS = new Set<DeliverableKind>([
  "image",
  "doc",
  "web",
  "exe",
  "archive",
  "folder",
  "other",
]);

function normalizeKind(raw: string): DeliverableKind {
  return VALID_KINDS.has(raw as DeliverableKind) ? (raw as DeliverableKind) : "other";
}

function normalizeStatus(raw: string): DeliverableStatus {
  return raw === "archived" ? "archived" : "pending";
}

function emptyToNull(v: string | null | undefined): string | null {
  const t = v?.trim();
  return t ? t : null;
}

/** Normalizes a path for cross-slash / Windows case-insensitive deduplication without mutating display paths. */
export function normalizeDeliverablePathKey(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  const unified = trimmed.replace(/\\/g, "/").replace(/\/+$/, "") || trimmed;
  return process.platform === "win32" ? unified.toLowerCase() : unified;
}

export class DeliverableRepo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  private map(row: DeliverableRow): DeliverableDTO {
    return {
      id: row.id,
      projectId: row.project_id ?? null,
      projectName: row.project_name ?? null,
      subAgentId: row.sub_agent_id ?? null,
      workerCode: row.worker_code ?? null,
      title: row.title,
      summary: row.summary ?? null,
      path: row.path,
      kind: normalizeKind(row.kind),
      purpose: row.purpose === "verification" ? "verification" : "deliverable",
      precheck: row.precheck_json
        ? safeJsonParse<DeliverablePrecheckResultDTO | null>(row.precheck_json, null)
        : null,
      status: normalizeStatus(row.status),
      viewedAt: typeof row.viewed_at === "number" ? row.viewed_at : null,
      archivedAt: typeof row.archived_at === "number" ? row.archived_at : null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public get(id: string): DeliverableDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM deliverables WHERE id = ?")
      .get(id) as DeliverableRow | null;
    return row ? this.map(row) : null;
  }

  public findByPath(targetPath: string): DeliverableDTO | null {
    const trimmed = targetPath.trim();
    if (!trimmed) return null;
    const exact = this.sqlite.db
      .query("SELECT * FROM deliverables WHERE path = ? ORDER BY updated_at DESC, rowid DESC LIMIT 1")
      .get(trimmed) as DeliverableRow | null;
    if (exact) return this.map(exact);

    if (/^https?:\/\//i.test(trimmed)) {
      return null;
    }

    const key = normalizeDeliverablePathKey(trimmed);
    const allRows = this.sqlite.db
      .query("SELECT * FROM deliverables ORDER BY updated_at DESC, rowid DESC")
      .all() as DeliverableRow[];
    for (const row of allRows) {
      if (normalizeDeliverablePathKey(row.path) === key) {
        return this.map(row);
      }
    }
    return null;
  }

  public list(filter?: DeliverableListFilter): DeliverableDTO[] {
    const status = filter?.status ?? "all";
    const projectId = filter?.projectId?.trim() || undefined;
    const clauses: string[] = [];
    const params: string[] = [];

    if (status === "pending" || status === "archived") {
      clauses.push("status = ?");
      params.push(status);
    }
    if (projectId) {
      clauses.push("project_id = ?");
      params.push(projectId);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.sqlite.db
      .query(`SELECT * FROM deliverables ${where} ORDER BY created_at DESC, rowid DESC`)
      .all(...params) as DeliverableRow[];
    return rows.map((r) => this.map(r));
  }

  /**
   * Inserts a new deliverable or updates an existing record matching the same `path` in-place
   * (refreshing title/summary/kind/metadata/timestamps and reactivating `archived` -> `pending`).
   */
  public upsertByPath(input: DeliverableUpsertInput): { deliverable: DeliverableDTO; created: boolean } {
    const now = input.now ?? Date.now();
    const title = input.title.trim();
    const path = input.path.trim();
    const existing = this.findByPath(path);

    if (existing) {
      const nextSummary =
        input.summary !== undefined ? emptyToNull(input.summary) : existing.summary;
      const nextProjectId =
        input.projectId !== undefined ? emptyToNull(input.projectId) : existing.projectId;
      const nextProjectName =
        input.projectName !== undefined ? emptyToNull(input.projectName) : existing.projectName;
      const nextSubAgentId =
        input.subAgentId !== undefined ? emptyToNull(input.subAgentId) : existing.subAgentId;
      const nextWorkerCode =
        input.workerCode !== undefined ? emptyToNull(input.workerCode) : existing.workerCode;
      const nextKind = input.kind;
      const nextPurpose: DeliverablePurpose =
        input.purpose ?? existing.purpose ?? "deliverable";
      const nextPrecheckJson =
        input.precheck !== undefined
          ? input.precheck
            ? JSON.stringify(input.precheck)
            : null
          : existing.precheck
            ? JSON.stringify(existing.precheck)
            : null;

      this.sqlite.db
        .query(
          `UPDATE deliverables
             SET project_id = ?,
                 project_name = ?,
                 sub_agent_id = ?,
                 worker_code = ?,
                 title = ?,
                 summary = ?,
                 path = ?,
                 kind = ?,
                 purpose = ?,
                 precheck_json = ?,
                 status = 'pending',
                 viewed_at = NULL,
                 archived_at = NULL,
                 created_at = ?,
                 updated_at = ?
           WHERE id = ?`,
        )
        .run(
          nextProjectId,
          nextProjectName,
          nextSubAgentId,
          nextWorkerCode,
          title,
          nextSummary,
          path,
          nextKind,
          nextPurpose,
          nextPrecheckJson,
          now,
          now,
          existing.id,
        );
      return { deliverable: this.get(existing.id)!, created: false };
    }

    const id = `deliv_${uuidv7()}`;
    const purpose: DeliverablePurpose = input.purpose ?? "deliverable";
    const precheckJson = input.precheck ? JSON.stringify(input.precheck) : null;
    this.sqlite.db
      .query(
        `INSERT INTO deliverables (
           id, project_id, project_name, sub_agent_id, worker_code,
           title, summary, path, kind, purpose, precheck_json, status,
           viewed_at, archived_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, ?, ?)`,
      )
      .run(
        id,
        emptyToNull(input.projectId),
        emptyToNull(input.projectName),
        emptyToNull(input.subAgentId),
        emptyToNull(input.workerCode),
        title,
        emptyToNull(input.summary),
        path,
        input.kind,
        purpose,
        precheckJson,
        now,
        now,
      );
    return { deliverable: this.get(id)!, created: true };
  }

  public markViewed(id: string, now = Date.now()): DeliverableDTO | null {
    const existing = this.get(id);
    if (!existing) return null;
    this.sqlite.db
      .query("UPDATE deliverables SET viewed_at = ?, updated_at = ? WHERE id = ?")
      .run(now, now, id);
    return this.get(id);
  }

  public archive(id: string, now = Date.now()): DeliverableDTO | null {
    const existing = this.get(id);
    if (!existing) return null;
    this.sqlite.db
      .query(
        "UPDATE deliverables SET status = 'archived', archived_at = ?, updated_at = ? WHERE id = ?",
      )
      .run(now, now, id);
    return this.get(id);
  }

  public unarchive(id: string, now = Date.now()): DeliverableDTO | null {
    const existing = this.get(id);
    if (!existing) return null;
    this.sqlite.db
      .query(
        "UPDATE deliverables SET status = 'pending', archived_at = NULL, updated_at = ? WHERE id = ?",
      )
      .run(now, id);
    return this.get(id);
  }

  public archiveAll(projectId?: string, now = Date.now()): DeliverableDTO[] {
    const pid = projectId?.trim() || undefined;
    const pending = this.list({ status: "pending", projectId: pid });
    if (pending.length === 0) return [];
    if (pid) {
      this.sqlite.db
        .query(
          "UPDATE deliverables SET status = 'archived', archived_at = ?, updated_at = ? WHERE status = 'pending' AND project_id = ?",
        )
        .run(now, now, pid);
    } else {
      this.sqlite.db
        .query(
          "UPDATE deliverables SET status = 'archived', archived_at = ?, updated_at = ? WHERE status = 'pending'",
        )
        .run(now, now);
    }
    return pending
      .map((item) => this.get(item.id))
      .filter((item): item is DeliverableDTO => item !== null);
  }

  /** Deletes only the SQLite metadata record; never touches any file on disk. */
  public delete(id: string): boolean {
    const res = this.sqlite.db.query("DELETE FROM deliverables WHERE id = ?").run(id);
    return res.changes > 0;
  }
}
