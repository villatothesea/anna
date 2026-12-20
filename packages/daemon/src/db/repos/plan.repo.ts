import {
  normalizeIsolationMode,
  type CliDriverId,
  type ExecutionPlanDTO,
  type IsolationMode,
  type PlanStatus,
  type PlanStepDTO,
  type PlanStepExecutionMode,
  type PlanStepStatus,
} from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { safeJsonParse, uuidv7 } from "../../utils/id.ts";

interface ExecutionPlanRow {
  id: string;
  project_id: string;
  title: string;
  goal_prompt: string;
  version: number;
  replan_count: number;
  status: PlanStatus;
  created_at: number;
  updated_at: number;
}

interface PlanStepRow {
  id: string;
  plan_id: string;
  project_id: string;
  step_code: string;
  role: string;
  role_label: string;
  title: string;
  spec_md: string;
  execution_mode: PlanStepExecutionMode;
  preferred_cli: CliDriverId;
  fanout_clis_json: string | null;
  depends_on_json: string;
  allowed_paths_json: string;
  verify_cmd: string | null;
  isolation_mode?: string | null;
  sub_agent_id: string | null;
  arena_id: string | null;
  sort_order: number;
  status: PlanStepStatus;
  created_at: number;
  updated_at: number;
}

export interface UpsertPlanStepInput {
  stepCode: string;
  title: string;
  specMd: string;
  executionMode?: PlanStepExecutionMode;
  preferredCli: CliDriverId;
  fanoutClis?: CliDriverId[];
  dependsOn?: string[];
  allowedPaths?: string[];
  verifyCmd?: string | null;
  isolationMode?: IsolationMode;
}

export class PlanRepo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  private mapPlan(row: ExecutionPlanRow): ExecutionPlanDTO {
    return {
      id: row.id,
      projectId: row.project_id,
      title: row.title,
      goalPrompt: row.goal_prompt,
      version: row.version,
      replanCount: row.replan_count,
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapStep(row: PlanStepRow): PlanStepDTO {
    return {
      id: row.id,
      planId: row.plan_id,
      projectId: row.project_id,
      stepCode: row.step_code,
      title: row.title,
      specMd: row.spec_md,
      executionMode: row.execution_mode,
      preferredCli: row.preferred_cli,
      fanoutClis: row.fanout_clis_json
        ? safeJsonParse<CliDriverId[]>(row.fanout_clis_json, [])
        : null,
      dependsOn: safeJsonParse<string[]>(row.depends_on_json, []),
      allowedPaths: safeJsonParse<string[]>(row.allowed_paths_json, ["**"]),
      verifyCmd: row.verify_cmd,
      isolationMode: normalizeIsolationMode(row.isolation_mode, "worktree"),
      subAgentId: row.sub_agent_id,
      arenaId: row.arena_id,
      sortOrder: row.sort_order,
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public getActivePlan(projectId: string): ExecutionPlanDTO | null {
    const row = this.sqlite.db
      .query(
        "SELECT * FROM execution_plans WHERE project_id = ? AND status = 'active' ORDER BY version DESC LIMIT 1",
      )
      .get(projectId) as ExecutionPlanRow | null;
    return row ? this.mapPlan(row) : null;
  }

  public getStepsByPlan(planId: string): PlanStepDTO[] {
    const rows = this.sqlite.db
      .query("SELECT * FROM plan_steps WHERE plan_id = ? ORDER BY sort_order ASC")
      .all(planId) as PlanStepRow[];
    return rows.map((r) => this.mapStep(r));
  }

  public getStepById(stepId: string): PlanStepDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM plan_steps WHERE id = ?")
      .get(stepId) as PlanStepRow | null;
    return row ? this.mapStep(row) : null;
  }

  public upsertPlan(input: {
    projectId: string;
    title: string;
    goalPrompt: string;
    steps: UpsertPlanStepInput[];
  }): { plan: ExecutionPlanDTO; steps: PlanStepDTO[] } {
    const now = Date.now();
    const prev = this.getActivePlan(input.projectId);
    let version = 1;
    let replanCount = 0;
    if (prev) {
      version = prev.version + 1;
      replanCount = prev.replanCount + 1;
      this.sqlite.db
        .query("UPDATE execution_plans SET status = 'superseded', updated_at = ? WHERE id = ?")
        .run(now, prev.id);
    }

    const planId = uuidv7("plan");
    this.sqlite.db
      .query(
        `INSERT INTO execution_plans (id, project_id, title, goal_prompt, version, replan_count, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      )
      .run(planId, input.projectId, input.title, input.goalPrompt, version, replanCount, now, now);

    const codeToId = new Map<string, string>();
    const preparedIds = input.steps.map((s) => {
      const id = uuidv7("step");
      codeToId.set(s.stepCode, id);
      return id;
    });

    const stmt = this.sqlite.db.query(
      `INSERT INTO plan_steps (
         id, plan_id, project_id, step_code, role, role_label, title, spec_md,
         execution_mode, preferred_cli, fanout_clis_json, depends_on_json,
         allowed_paths_json, verify_cmd, isolation_mode, sort_order, status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    input.steps.forEach((step, idx) => {
      const id = preparedIds[idx]!;
      const resolvedDeps = (step.dependsOn ?? []).map((dep) => codeToId.get(dep) ?? dep);
      const initialStatus: PlanStepStatus = resolvedDeps.length === 0 ? "ready" : "queued";
      stmt.run(
        id,
        planId,
        input.projectId,
        step.stepCode,
        "WORKER",
        "",
        step.title,
        step.specMd,
        step.executionMode ?? "single",
        step.preferredCli,
        step.fanoutClis ? JSON.stringify(step.fanoutClis) : null,
        JSON.stringify(resolvedDeps),
        JSON.stringify(step.allowedPaths ?? ["**"]),
        step.verifyCmd ?? null,
        normalizeIsolationMode(step.isolationMode, "worktree"),
        idx,
        initialStatus,
        now,
        now,
      );
    });

    const plan = this.sqlite.db
      .query("SELECT * FROM execution_plans WHERE id = ?")
      .get(planId) as ExecutionPlanRow;
    return {
      plan: this.mapPlan(plan),
      steps: this.getStepsByPlan(planId),
    };
  }

  public updateStep(
    stepId: string,
    patch: {
      status?: PlanStepStatus;
      subAgentId?: string | null;
      arenaId?: string | null;
    },
  ): PlanStepDTO | null {
    const current = this.getStepById(stepId);
    if (!current) return null;
    this.sqlite.db
      .query(
        `UPDATE plan_steps SET status = ?, sub_agent_id = ?, arena_id = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        patch.status ?? current.status,
        patch.subAgentId !== undefined ? patch.subAgentId : current.subAgentId,
        patch.arenaId !== undefined ? patch.arenaId : current.arenaId,
        Date.now(),
        stepId,
      );
    return this.getStepById(stepId);
  }
}
