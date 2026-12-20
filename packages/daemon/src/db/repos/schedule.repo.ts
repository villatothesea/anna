import type {
  ScheduleExecutionKind,
  ScheduleResultsTo,
  ScheduleRunDTO,
  ScheduleRunStatus,
  ScheduleSessionMode,
  ScheduleStatus,
  ScheduleTargetKind,
  ScheduleTaskDTO,
  ScheduleTriggerKind,
} from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { uuidv7 } from "../../utils/id.ts";

interface ScheduleRow {
  id: string;
  name: string;
  target_kind: ScheduleTargetKind;
  project_id: string | null;
  trigger_kind: ScheduleTriggerKind;
  cron_expr: string | null;
  interval_minutes: number | null;
  prompt: string;
  enabled: number;
  precheck_cmd: string | null;
  precheck_timeout_sec: number;
  missed_run_grace_minutes: number;
  once: number;
  session_mode: ScheduleSessionMode;
  results_to: string;
  next_run_at: number | null;
  last_run_at: number | null;
  last_status: ScheduleStatus;
  run_count: number;
  created_at: number;
  kind?: string | null;
  command_cmd?: string | null;
  approved_command_sha256?: string | null;
  requires_human_confirmation?: number | null;
}

interface ScheduleRunRow {
  id: string;
  schedule_id: string;
  status: ScheduleRunStatus;
  output_summary: string | null;
  started_at: number;
  finished_at: number | null;
}

export class ScheduleRepo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  private mapSchedule(row: ScheduleRow): ScheduleTaskDTO {
    return {
      id: row.id,
      name: row.name,
      targetKind: row.target_kind,
      projectId: row.project_id,
      triggerKind: row.trigger_kind,
      cronExpr: row.cron_expr,
      intervalMinutes: row.interval_minutes,
      prompt: row.prompt,
      enabled: row.enabled === 1,
      precheckCmd: row.precheck_cmd ?? null,
      precheckTimeoutSec: row.precheck_timeout_sec ?? 60,
      missedRunGraceMinutes: row.missed_run_grace_minutes ?? 30,
      once: row.once === 1,
      sessionMode: row.session_mode === "reuse" ? "reuse" : "fresh",
      resultsTo: (row.results_to || "bot") as ScheduleResultsTo,
      nextRunAt: row.next_run_at,
      lastRunAt: row.last_run_at,
      lastStatus: row.last_status,
      runCount: row.run_count,
      createdAt: row.created_at,
      kind: row.kind === "command" ? "command" : "agent",
      commandCmd: row.command_cmd ?? null,
      approvedCommandSha256: row.approved_command_sha256 ?? null,
      requiresHumanConfirmation: row.requires_human_confirmation === 1,
    };
  }

  private mapRun(row: ScheduleRunRow): ScheduleRunDTO {
    return {
      id: row.id,
      scheduleId: row.schedule_id,
      status: row.status,
      outputSummary: row.output_summary,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
    };
  }

  public list(filter?: { targetKind?: ScheduleTargetKind; projectId?: string }): ScheduleTaskDTO[] {
    if (filter?.projectId) {
      const rows = this.sqlite.db
        .query("SELECT * FROM schedules WHERE project_id = ? ORDER BY created_at ASC")
        .all(filter.projectId) as ScheduleRow[];
      return rows.map((r) => this.mapSchedule(r));
    }
    if (filter?.targetKind) {
      const rows = this.sqlite.db
        .query("SELECT * FROM schedules WHERE target_kind = ? ORDER BY created_at ASC")
        .all(filter.targetKind) as ScheduleRow[];
      return rows.map((r) => this.mapSchedule(r));
    }
    const rows = this.sqlite.db
      .query("SELECT * FROM schedules ORDER BY created_at ASC")
      .all() as ScheduleRow[];
    return rows.map((r) => this.mapSchedule(r));
  }

  public listDue(nowMs: number): ScheduleTaskDTO[] {
    const rows = this.sqlite.db
      .query(
        "SELECT * FROM schedules WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at ASC",
      )
      .all(nowMs) as ScheduleRow[];
    return rows.map((r) => this.mapSchedule(r));
  }

  public getById(id: string): ScheduleTaskDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM schedules WHERE id = ?")
      .get(id) as ScheduleRow | null;
    return row ? this.mapSchedule(row) : null;
  }

  public upsert(input: {
    id?: string;
    name: string;
    targetKind: ScheduleTargetKind;
    projectId: string | null;
    triggerKind: ScheduleTriggerKind;
    cronExpr: string | null;
    intervalMinutes: number | null;
    prompt: string;
    enabled: boolean;
    precheckCmd?: string | null;
    precheckTimeoutSec?: number;
    missedRunGraceMinutes?: number;
    once?: boolean;
    sessionMode?: ScheduleSessionMode;
    resultsTo?: ScheduleResultsTo;
    nextRunAt: number | null;
    kind?: ScheduleExecutionKind;
    commandCmd?: string | null;
    approvedCommandSha256?: string | null;
    requiresHumanConfirmation?: boolean;
  }): ScheduleTaskDTO {
    const id = input.id ?? uuidv7("sched");
    const existing = this.getById(id);
    const precheckCmd = input.precheckCmd?.trim() ? input.precheckCmd.trim() : null;
    const precheckTimeoutSec = input.precheckTimeoutSec ?? existing?.precheckTimeoutSec ?? 60;
    const missedRunGraceMinutes =
      input.missedRunGraceMinutes ?? existing?.missedRunGraceMinutes ?? 30;
    const once = input.once ?? existing?.once ?? false;
    const sessionMode: ScheduleSessionMode = input.sessionMode ?? existing?.sessionMode ?? "fresh";
    const resultsTo: ScheduleResultsTo = input.resultsTo ?? existing?.resultsTo ?? "bot";
    const kind: ScheduleExecutionKind = input.kind ?? existing?.kind ?? "agent";
    const commandCmd =
      input.commandCmd !== undefined
        ? input.commandCmd?.trim() || null
        : (existing?.commandCmd ?? null);
    const approvedCommandSha256 =
      input.approvedCommandSha256 !== undefined
        ? input.approvedCommandSha256
        : (existing?.approvedCommandSha256 ?? null);
    const requiresHumanConfirmation =
      input.requiresHumanConfirmation !== undefined
        ? input.requiresHumanConfirmation
        : (existing?.requiresHumanConfirmation ?? false);

    if (existing) {
      this.sqlite.db
        .query(
          `UPDATE schedules SET
             name = ?, target_kind = ?, project_id = ?, trigger_kind = ?,
             cron_expr = ?, interval_minutes = ?, prompt = ?, enabled = ?,
             precheck_cmd = ?, precheck_timeout_sec = ?, missed_run_grace_minutes = ?,
             once = ?, session_mode = ?, results_to = ?, next_run_at = ?,
             kind = ?, command_cmd = ?, approved_command_sha256 = ?, requires_human_confirmation = ?
           WHERE id = ?`,
        )
        .run(
          input.name,
          input.targetKind,
          input.projectId,
          input.triggerKind,
          input.cronExpr,
          input.intervalMinutes,
          input.prompt,
          input.enabled ? 1 : 0,
          precheckCmd,
          precheckTimeoutSec,
          missedRunGraceMinutes,
          once ? 1 : 0,
          sessionMode,
          resultsTo,
          input.nextRunAt,
          kind,
          commandCmd,
          approvedCommandSha256,
          requiresHumanConfirmation ? 1 : 0,
          id,
        );
    } else {
      this.sqlite.db
        .query(
          `INSERT INTO schedules (
             id, name, target_kind, project_id, trigger_kind, cron_expr,
             interval_minutes, prompt, enabled, precheck_cmd, precheck_timeout_sec,
             missed_run_grace_minutes, once, session_mode, results_to, next_run_at,
             kind, command_cmd, approved_command_sha256, requires_human_confirmation, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.name,
          input.targetKind,
          input.projectId,
          input.triggerKind,
          input.cronExpr,
          input.intervalMinutes,
          input.prompt,
          input.enabled ? 1 : 0,
          precheckCmd,
          precheckTimeoutSec,
          missedRunGraceMinutes,
          once ? 1 : 0,
          sessionMode,
          resultsTo,
          input.nextRunAt,
          kind,
          commandCmd,
          approvedCommandSha256,
          requiresHumanConfirmation ? 1 : 0,
          Date.now(),
        );
    }
    return this.getById(id)!;
  }

  public setCommandConfirmation(
    id: string,
    approvedSha256: string | null,
    requiresHumanConfirmation: boolean,
  ): ScheduleTaskDTO | null {
    const res = this.sqlite.db
      .query(
        "UPDATE schedules SET approved_command_sha256 = ?, requires_human_confirmation = ? WHERE id = ?",
      )
      .run(approvedSha256, requiresHumanConfirmation ? 1 : 0, id);
    if (res.changes === 0) return null;
    return this.getById(id);
  }

  public setNextRunAt(id: string, nextRunAt: number | null): ScheduleTaskDTO | null {
    const res = this.sqlite.db
      .query("UPDATE schedules SET next_run_at = ? WHERE id = ?")
      .run(nextRunAt, id);
    if (res.changes === 0) return null;
    return this.getById(id);
  }

  public toggle(id: string, enabled: boolean, nextRunAt: number | null): ScheduleTaskDTO | null {
    const res = this.sqlite.db
      .query("UPDATE schedules SET enabled = ?, next_run_at = ? WHERE id = ?")
      .run(enabled ? 1 : 0, nextRunAt, id);
    if (res.changes === 0) return null;
    return this.getById(id);
  }

  public delete(id: string): boolean {
    const res = this.sqlite.db.query("DELETE FROM schedules WHERE id = ?").run(id);
    return res.changes > 0;
  }

  public startRun(scheduleId: string): ScheduleRunDTO {
    const runId = uuidv7("srun");
    const now = Date.now();
    this.sqlite.db
      .query("UPDATE schedules SET last_status = 'running', last_run_at = ? WHERE id = ?")
      .run(now, scheduleId);
    this.sqlite.db
      .query(
        "INSERT INTO schedule_runs (id, schedule_id, status, started_at) VALUES (?, ?, 'running', ?)",
      )
      .run(runId, scheduleId, now);
    const row = this.sqlite.db
      .query("SELECT * FROM schedule_runs WHERE id = ?")
      .get(runId) as ScheduleRunRow;
    return this.mapRun(row);
  }

  public finishRun(
    scheduleId: string,
    runId: string,
    status: Exclude<ScheduleRunStatus, "running">,
    outputSummary: string,
    nextRunAt: number | null,
    options?: { disableAfterRun?: boolean },
  ): { schedule: ScheduleTaskDTO; run: ScheduleRunDTO } {
    const now = Date.now();
    this.sqlite.db
      .query(
        "UPDATE schedule_runs SET status = ?, output_summary = ?, finished_at = ? WHERE id = ?",
      )
      .run(status, outputSummary.slice(0, 2000), now, runId);
    if (options?.disableAfterRun) {
      this.sqlite.db
        .query(
          "UPDATE schedules SET last_status = ?, run_count = run_count + 1, enabled = 0, next_run_at = NULL WHERE id = ?",
        )
        .run(status, scheduleId);
    } else {
      this.sqlite.db
        .query(
          "UPDATE schedules SET last_status = ?, run_count = run_count + 1, next_run_at = ? WHERE id = ?",
        )
        .run(status, nextRunAt, scheduleId);
    }
    const run = this.sqlite.db
      .query("SELECT * FROM schedule_runs WHERE id = ?")
      .get(runId) as ScheduleRunRow;
    return {
      schedule: this.getById(scheduleId)!,
      run: this.mapRun(run),
    };
  }

  public listRuns(scheduleId: string, limit = 30): ScheduleRunDTO[] {
    const rows = this.sqlite.db
      .query("SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY started_at DESC LIMIT ?")
      .all(scheduleId, limit) as ScheduleRunRow[];
    return rows.map((r) => this.mapRun(r));
  }
}
