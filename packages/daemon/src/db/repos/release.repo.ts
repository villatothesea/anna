import type {
  ReleaseArtifactCheckDTO,
  ReleaseDTO,
  ReleaseProfileKind,
  ReleaseProfileMode,
  ReleaseSettlementKind,
  ReleaseStatus,
  ReleaseUntrackedCommitDTO,
} from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { safeJsonParse, uuidv7 } from "../../utils/id.ts";

interface ReleaseRow {
  id: string;
  project_id: string;
  seq: number;
  code: string;
  status: ReleaseStatus;
  profile_id?: string | null;
  profile_name?: string | null;
  profile_mode?: ReleaseProfileMode | null;
  profile_kind?: ReleaseProfileKind | null;
  settles_cards?: number | null;
  release_agent_id?: string | null;
  live_summary?: string | null;
  version?: string | null;
  settlement_kind?: string | null;
  recorded_by?: string | null;
  target_commit: string;
  prev_release_commit: string | null;
  channels_json: string;
  card_ids_json: string;
  untracked_commits_json: string;
  summary_md: string | null;
  artifacts_json: string;
  error_message: string | null;
  created_at: number;
  updated_at: number;
  released_at: number | null;
  archived_at?: number | null;
}

export class ReleaseRepo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  private map(row: ReleaseRow): ReleaseDTO {
    return {
      id: row.id,
      projectId: row.project_id,
      seq: row.seq,
      code: row.code,
      status: row.status,
      profileId: row.profile_id ?? null,
      profileName: row.profile_name ?? null,
      profileMode: row.profile_mode ?? null,
      profileKind: row.profile_kind ?? null,
      settlesCards: row.settles_cards === 0 ? false : true,
      releaseAgentId: row.release_agent_id ?? null,
      liveSummary: row.live_summary ?? null,
      version: row.version ?? null,
      settlementKind: row.settlement_kind === "record" ? "record" : "build",
      recordedBy: row.recorded_by ?? null,
      targetCommit: row.target_commit,
      prevReleaseCommit: row.prev_release_commit ?? null,
      channels: safeJsonParse<string[]>(row.channels_json, []),
      cardIds: safeJsonParse<string[]>(row.card_ids_json, []),
      untrackedCommits: safeJsonParse<ReleaseUntrackedCommitDTO[]>(row.untracked_commits_json, []),
      summaryMd: row.summary_md ?? null,
      artifacts: safeJsonParse<ReleaseArtifactCheckDTO[]>(row.artifacts_json, []),
      errorMessage: row.error_message ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      releasedAt: row.released_at ?? null,
      archivedAt: typeof row.archived_at === "number" ? row.archived_at : null,
    };
  }

  public getById(id: string): ReleaseDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM releases WHERE id = ?")
      .get(id) as ReleaseRow | null;
    return row ? this.map(row) : null;
  }

  public getByCode(projectId: string, code: string): ReleaseDTO | null {
    const clean = code.trim();
    if (!clean) return null;
    const row = this.sqlite.db
      .query("SELECT * FROM releases WHERE project_id = ? AND UPPER(code) = UPPER(?)")
      .get(projectId, clean) as ReleaseRow | null;
    return row ? this.map(row) : null;
  }

  public getLatestReleased(projectId: string, profileId?: string | null): ReleaseDTO | null {
    const cleanProfile = profileId?.trim() ?? "";
    const row = cleanProfile
      ? (this.sqlite.db
          .query(
            `SELECT * FROM releases
              WHERE project_id = ? AND status = 'released' AND LOWER(COALESCE(profile_id, '')) = LOWER(?)
              ORDER BY seq DESC, released_at DESC
              LIMIT 1`,
          )
          .get(projectId, cleanProfile) as ReleaseRow | null)
      : (this.sqlite.db
          .query(
            `SELECT * FROM releases
              WHERE project_id = ? AND status = 'released'
              ORDER BY seq DESC, released_at DESC
              LIMIT 1`,
          )
          .get(projectId) as ReleaseRow | null);
    return row ? this.map(row) : null;
  }

  public listExpiredUnarchived(cutoffMs: number): ReleaseDTO[] {
    const rows = this.sqlite.db
      .query(
        `SELECT * FROM releases
          WHERE status = 'released'
            AND archived_at IS NULL
            AND COALESCE(released_at, updated_at, created_at) > 0
            AND COALESCE(released_at, updated_at, created_at) <= ?
          ORDER BY seq ASC`,
      )
      .all(cutoffMs) as ReleaseRow[];
    return rows.map((r) => this.map(r));
  }

  public list(filter?: { projectId?: string; status?: ReleaseStatus; limit?: number }): ReleaseDTO[] {
    const where: string[] = [];
    const args: Array<string | number> = [];
    if (filter?.projectId) {
      where.push("project_id = ?");
      args.push(filter.projectId);
    }
    if (filter?.status) {
      where.push("status = ?");
      args.push(filter.status);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    // Bound `LIMIT ?` (-1 = unlimited) instead of inlining the number into the SQL text.
    const limit = filter?.limit ? Math.max(1, Math.min(200, Math.floor(filter.limit))) : -1;
    const rows = this.sqlite.db
      .query(`SELECT * FROM releases ${whereSql} ORDER BY seq DESC, created_at DESC LIMIT ?`)
      .all(...args, limit) as ReleaseRow[];
    return rows.map((r) => this.map(r));
  }

  public create(input: {
    projectId: string;
    seq: number;
    code: string;
    status?: ReleaseStatus;
    profileId?: string | null;
    profileName?: string | null;
    profileMode?: ReleaseProfileMode | null;
    profileKind?: ReleaseProfileKind | null;
    settlesCards?: boolean;
    releaseAgentId?: string | null;
    liveSummary?: string | null;
    version?: string | null;
    settlementKind?: ReleaseSettlementKind;
    recordedBy?: string | null;
    targetCommit: string;
    prevReleaseCommit?: string | null;
    channels?: string[];
    cardIds?: string[];
    untrackedCommits?: ReleaseUntrackedCommitDTO[];
    summaryMd?: string | null;
    artifacts?: ReleaseArtifactCheckDTO[];
    errorMessage?: string | null;
    releasedAt?: number | null;
    archivedAt?: number | null;
  }): ReleaseDTO {
    const now = Date.now();
    const id = `rel_${uuidv7()}`;
    this.sqlite.db
      .query(
        `INSERT INTO releases (
           id, project_id, seq, code, status,
           profile_id, profile_name, profile_mode, profile_kind, settles_cards, release_agent_id, live_summary,
           version, settlement_kind, recorded_by,
           target_commit, prev_release_commit,
           channels_json, card_ids_json, untracked_commits_json, summary_md,
           artifacts_json, error_message, created_at, updated_at, released_at, archived_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.projectId,
        input.seq,
        input.code,
        input.status ?? "packaging",
        input.profileId ?? null,
        input.profileName ?? null,
        input.profileMode ?? null,
        input.profileKind ?? null,
        input.settlesCards === false ? 0 : 1,
        input.releaseAgentId ?? null,
        input.liveSummary ?? null,
        input.version ?? null,
        input.settlementKind ?? "build",
        input.recordedBy ?? null,
        input.targetCommit,
        input.prevReleaseCommit ?? null,
        JSON.stringify(input.channels ?? []),
        JSON.stringify(input.cardIds ?? []),
        JSON.stringify(input.untrackedCommits ?? []),
        input.summaryMd ?? null,
        JSON.stringify(input.artifacts ?? []),
        input.errorMessage ?? null,
        now,
        now,
        input.releasedAt ?? null,
        input.archivedAt ?? null,
      );
    return this.getById(id)!;
  }

  public update(
    id: string,
    patch: Partial<{
      status: ReleaseStatus;
      profileId: string | null;
      profileName: string | null;
      profileMode: ReleaseProfileMode | null;
      profileKind: ReleaseProfileKind | null;
      settlesCards: boolean;
      releaseAgentId: string | null;
      liveSummary: string | null;
      version: string | null;
      settlementKind: ReleaseSettlementKind;
      recordedBy: string | null;
      channels: string[];
      cardIds: string[];
      untrackedCommits: ReleaseUntrackedCommitDTO[];
      summaryMd: string | null;
      artifacts: ReleaseArtifactCheckDTO[];
      errorMessage: string | null;
      releasedAt: number | null;
      archivedAt: number | null;
    }>,
  ): ReleaseDTO | null {
    const cur = this.getById(id);
    if (!cur) return null;
    const now = Date.now();
    this.sqlite.db
      .query(
        `UPDATE releases SET
           status = ?,
           profile_id = ?,
           profile_name = ?,
           profile_mode = ?,
           profile_kind = ?,
           settles_cards = ?,
           release_agent_id = ?,
           live_summary = ?,
           version = ?,
           settlement_kind = ?,
           recorded_by = ?,
           channels_json = ?,
           card_ids_json = ?,
           untracked_commits_json = ?,
           summary_md = ?,
           artifacts_json = ?,
           error_message = ?,
           updated_at = ?,
           released_at = ?,
           archived_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.status ?? cur.status,
        patch.profileId !== undefined ? patch.profileId : (cur.profileId ?? null),
        patch.profileName !== undefined ? patch.profileName : (cur.profileName ?? null),
        patch.profileMode !== undefined ? patch.profileMode : (cur.profileMode ?? null),
        patch.profileKind !== undefined ? patch.profileKind : (cur.profileKind ?? null),
        (patch.settlesCards !== undefined ? patch.settlesCards : cur.settlesCards) === false ? 0 : 1,
        patch.releaseAgentId !== undefined ? patch.releaseAgentId : (cur.releaseAgentId ?? null),
        patch.liveSummary !== undefined ? patch.liveSummary : (cur.liveSummary ?? null),
        patch.version !== undefined ? patch.version : (cur.version ?? null),
        patch.settlementKind ?? cur.settlementKind ?? "build",
        patch.recordedBy !== undefined ? patch.recordedBy : (cur.recordedBy ?? null),
        JSON.stringify(patch.channels ?? cur.channels),
        JSON.stringify(patch.cardIds ?? cur.cardIds),
        JSON.stringify(patch.untrackedCommits ?? cur.untrackedCommits),
        patch.summaryMd !== undefined ? patch.summaryMd : cur.summaryMd,
        JSON.stringify(patch.artifacts ?? cur.artifacts),
        patch.errorMessage !== undefined ? patch.errorMessage : cur.errorMessage,
        now,
        patch.releasedAt !== undefined ? patch.releasedAt : cur.releasedAt,
        patch.archivedAt !== undefined ? patch.archivedAt : (cur.archivedAt ?? null),
        id,
      );
    return this.getById(id);
  }
}
