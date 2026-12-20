import type {
  ReleaseArtifactCheckDTO,
  ReleaseChannelSource,
  ReleaseProfileKind,
  ReleaseProfileMode,
} from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { safeJsonParse } from "../../utils/id.ts";

export interface ProjectReleaseChannelRecord {
  projectId: string;
  channelId: string;
  displayName: string;
  mode: ReleaseProfileMode;
  kind: ReleaseProfileKind | null;
  source: ReleaseChannelSource;
  version: string | null;
  lastReleaseId: string | null;
  lastReleaseCode: string | null;
  lastReleaseCommit: string | null;
  lastReleasedAt: number | null;
  artifacts: ReleaseArtifactCheckDTO[];
  retiredAt: number | null;
  createdAt: number;
  updatedAt: number;
}

interface ProjectReleaseChannelRow {
  project_id: string;
  channel_id: string;
  display_name: string;
  mode: string;
  kind: string | null;
  source: string;
  version: string | null;
  last_release_id: string | null;
  last_release_code: string | null;
  last_release_commit: string | null;
  last_released_at: number | null;
  artifacts_json: string;
  retired_at: number | null;
  created_at: number;
  updated_at: number;
}

const VALID_MODES = new Set<string>(["agent", "script", "record", "milestone"]);
const VALID_KINDS = new Set<string>(["preview", "release", "local", "public"]);
const VALID_SOURCES = new Set<string>(["fallback", "declared", "sniffed", "organic", "settings"]);

export class ReleaseChannelRepo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  private map(row: ProjectReleaseChannelRow): ProjectReleaseChannelRecord {
    return {
      projectId: row.project_id,
      channelId: row.channel_id,
      displayName: row.display_name || row.channel_id,
      mode: VALID_MODES.has(row.mode) ? (row.mode as ReleaseProfileMode) : "script",
      kind: row.kind && VALID_KINDS.has(row.kind) ? (row.kind as ReleaseProfileKind) : null,
      source: VALID_SOURCES.has(row.source) ? (row.source as ReleaseChannelSource) : "declared",
      version: row.version ?? null,
      lastReleaseId: row.last_release_id ?? null,
      lastReleaseCode: row.last_release_code ?? null,
      lastReleaseCommit: row.last_release_commit ?? null,
      lastReleasedAt: typeof row.last_released_at === "number" ? row.last_released_at : null,
      artifacts: safeJsonParse<ReleaseArtifactCheckDTO[]>(row.artifacts_json, []),
      retiredAt: typeof row.retired_at === "number" ? row.retired_at : null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public get(projectId: string, channelId: string): ProjectReleaseChannelRecord | null {
    const clean = channelId.trim();
    if (!clean) return null;
    const row = this.sqlite.db
      .query(
        `SELECT * FROM project_release_channels
         WHERE project_id = ? AND channel_id = ? COLLATE NOCASE`,
      )
      .get(projectId, clean) as ProjectReleaseChannelRow | null;
    return row ? this.map(row) : null;
  }

  public listByProject(
    projectId: string,
    opts?: { includeRetired?: boolean },
  ): ProjectReleaseChannelRecord[] {
    const sql = opts?.includeRetired
      ? `SELECT * FROM project_release_channels
         WHERE project_id = ?
         ORDER BY created_at ASC, channel_id ASC`
      : `SELECT * FROM project_release_channels
         WHERE project_id = ? AND retired_at IS NULL
         ORDER BY created_at ASC, channel_id ASC`;
    const rows = this.sqlite.db.query(sql).all(projectId) as ProjectReleaseChannelRow[];
    return rows.map((r) => this.map(r));
  }

  public findByIdOrAliases(
    projectId: string,
    channelId: string,
    aliases?: readonly string[],
  ): ProjectReleaseChannelRecord | null {
    const direct = this.get(projectId, channelId);
    if (direct) return direct;
    if (!aliases || aliases.length === 0) return null;
    for (const alias of aliases) {
      const hit = this.get(projectId, alias);
      if (hit) return hit;
    }
    return null;
  }

  public upsert(input: {
    projectId: string;
    channelId: string;
    displayName?: string;
    mode?: ReleaseProfileMode;
    kind?: ReleaseProfileKind | null;
    source?: ReleaseChannelSource;
    version?: string | null;
    lastReleaseId?: string | null;
    lastReleaseCode?: string | null;
    lastReleaseCommit?: string | null;
    lastReleasedAt?: number | null;
    artifacts?: ReleaseArtifactCheckDTO[];
    retiredAt?: number | null;
  }): ProjectReleaseChannelRecord {
    const now = Date.now();
    const cleanId = input.channelId.trim().toLowerCase();
    const existing = this.get(input.projectId, cleanId);
    if (!existing) {
      this.sqlite.db
        .query(
          `INSERT INTO project_release_channels (
             project_id, channel_id, display_name, mode, kind, source,
             version, last_release_id, last_release_code, last_release_commit, last_released_at,
             artifacts_json, retired_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.projectId,
          cleanId,
          (input.displayName ?? cleanId).trim().slice(0, 60),
          input.mode ?? "script",
          input.kind ?? null,
          input.source ?? "declared",
          input.version ?? null,
          input.lastReleaseId ?? null,
          input.lastReleaseCode ?? null,
          input.lastReleaseCommit ?? null,
          input.lastReleasedAt ?? null,
          JSON.stringify(input.artifacts ?? []),
          input.retiredAt ?? null,
          now,
          now,
        );
      return this.get(input.projectId, cleanId)!;
    }

    this.sqlite.db
      .query(
        `UPDATE project_release_channels SET
           display_name = ?,
           mode = ?,
           kind = ?,
           source = ?,
           version = ?,
           last_release_id = ?,
           last_release_code = ?,
           last_release_commit = ?,
           last_released_at = ?,
           artifacts_json = ?,
           retired_at = ?,
           updated_at = ?
         WHERE project_id = ? AND channel_id = ? COLLATE NOCASE`,
      )
      .run(
        input.displayName !== undefined ? input.displayName.trim().slice(0, 60) : existing.displayName,
        input.mode ?? existing.mode,
        input.kind !== undefined ? input.kind : existing.kind,
        input.source ?? existing.source,
        input.version !== undefined ? input.version : existing.version,
        input.lastReleaseId !== undefined ? input.lastReleaseId : existing.lastReleaseId,
        input.lastReleaseCode !== undefined ? input.lastReleaseCode : existing.lastReleaseCode,
        input.lastReleaseCommit !== undefined ? input.lastReleaseCommit : existing.lastReleaseCommit,
        input.lastReleasedAt !== undefined ? input.lastReleasedAt : existing.lastReleasedAt,
        JSON.stringify(input.artifacts !== undefined ? input.artifacts : existing.artifacts),
        input.retiredAt !== undefined ? input.retiredAt : existing.retiredAt,
        now,
        input.projectId,
        existing.channelId,
      );
    return this.get(input.projectId, existing.channelId)!;
  }

  public retire(projectId: string, channelId: string, retiredAt = Date.now()): void {
    const cleanId = channelId.trim();
    if (!cleanId) return;
    this.sqlite.db
      .query(
        `UPDATE project_release_channels
         SET retired_at = COALESCE(retired_at, ?), updated_at = ?
         WHERE project_id = ? AND channel_id = ? COLLATE NOCASE`,
      )
      .run(retiredAt, retiredAt, projectId, cleanId);
  }
}
