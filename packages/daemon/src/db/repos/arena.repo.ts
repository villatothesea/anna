import type {
  ArenaRunDTO,
  ArenaStatus,
  CliDriverId,
} from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { safeJsonParse, uuidv7 } from "../../utils/id.ts";

interface ArenaRunRow {
  id: string;
  project_id: string;
  plan_step_id: string | null;
  role: string;
  role_label: string;
  title: string;
  prompt_spec_md: string;
  allowed_paths_json: string;
  verify_cmd: string | null;
  candidate_clis_json: string;
  status: ArenaStatus;
  winner_sub_agent_id: string | null;
  created_at: number;
  resolved_at: number | null;
}

export class ArenaRepo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  private map(row: ArenaRunRow): ArenaRunDTO {
    return {
      id: row.id,
      projectId: row.project_id,
      planStepId: row.plan_step_id,
      title: row.title,
      promptSpecMd: row.prompt_spec_md,
      allowedPaths: safeJsonParse<string[]>(row.allowed_paths_json, ["**"]),
      verifyCmd: row.verify_cmd,
      candidateClis: safeJsonParse<CliDriverId[]>(row.candidate_clis_json, []),
      status: row.status,
      winnerSubAgentId: row.winner_sub_agent_id,
      createdAt: row.created_at,
      resolvedAt: row.resolved_at,
    };
  }

  public create(input: {
    projectId: string;
    planStepId?: string | null;
    title: string;
    promptSpecMd: string;
    allowedPaths?: string[];
    verifyCmd?: string | null;
    candidateClis: CliDriverId[];
  }): ArenaRunDTO {
    const id = uuidv7("arena");
    const now = Date.now();
    this.sqlite.db
      .query(
        `INSERT INTO arena_runs (
           id, project_id, plan_step_id, role, role_label, title, prompt_spec_md,
           allowed_paths_json, verify_cmd, candidate_clis_json, status, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?)`,
      )
      .run(
        id,
        input.projectId,
        input.planStepId ?? null,
        "WORKER",
        "",
        input.title,
        input.promptSpecMd,
        JSON.stringify(input.allowedPaths ?? ["**"]),
        input.verifyCmd ?? null,
        JSON.stringify(input.candidateClis),
        now,
      );
    return this.getById(id)!;
  }

  public getById(id: string): ArenaRunDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM arena_runs WHERE id = ?")
      .get(id) as ArenaRunRow | null;
    return row ? this.map(row) : null;
  }

  public listByProject(projectId: string, status?: ArenaStatus): ArenaRunDTO[] {
    const rows = status
      ? (this.sqlite.db
          .query(
            "SELECT * FROM arena_runs WHERE project_id = ? AND status = ? ORDER BY created_at DESC",
          )
          .all(projectId, status) as ArenaRunRow[])
      : (this.sqlite.db
          .query("SELECT * FROM arena_runs WHERE project_id = ? ORDER BY created_at DESC")
          .all(projectId) as ArenaRunRow[]);
    return rows.map((r) => this.map(r));
  }

  public countByProject(projectId: string): number {
    const row = this.sqlite.db
      .query("SELECT COUNT(*) as cnt FROM arena_runs WHERE project_id = ?")
      .get(projectId) as { cnt: number };
    return row.cnt;
  }

  public updateStatus(
    arenaId: string,
    status: ArenaStatus,
    winnerSubAgentId?: string | null,
  ): ArenaRunDTO | null {
    const current = this.getById(arenaId);
    if (!current) return null;
    const resolvedAt =
      status === "winner_merged" || status === "cancelled"
        ? Date.now()
        : current.resolvedAt;
    this.sqlite.db
      .query(
        `UPDATE arena_runs SET status = ?, winner_sub_agent_id = ?, resolved_at = ? WHERE id = ?`,
      )
      .run(
        status,
        winnerSubAgentId !== undefined ? winnerSubAgentId : current.winnerSubAgentId,
        resolvedAt,
        arenaId,
      );
    return this.getById(arenaId);
  }
}
