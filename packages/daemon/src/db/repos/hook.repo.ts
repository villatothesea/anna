import type { HookActionType, HookEventType, HookRuleDTO } from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { uuidv7 } from "../../utils/id.ts";

interface HookRow {
  id: string;
  scope: "global" | "project";
  project_id: string | null;
  name: string;
  event: HookEventType;
  action_type: HookActionType;
  target_value: string;
  enabled: number;
  last_run_at: number | null;
  last_status: "idle" | "ok" | "error";
  last_output: string | null;
  created_at: number;
}

export class HookRepo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  private map(row: HookRow): HookRuleDTO {
    return {
      id: row.id,
      scope: row.scope,
      projectId: row.project_id,
      name: row.name,
      event: row.event,
      actionType: row.action_type,
      targetValue: row.target_value,
      enabled: row.enabled === 1,
      lastRunAt: row.last_run_at,
      lastStatus: row.last_status,
      lastOutput: row.last_output,
      createdAt: row.created_at,
    };
  }

  public list(filter?: { scope?: string; projectId?: string }): HookRuleDTO[] {
    if (filter?.projectId) {
      const rows = this.sqlite.db
        .query("SELECT * FROM hooks WHERE project_id = ? OR scope = 'global' ORDER BY created_at ASC")
        .all(filter.projectId) as HookRow[];
      return rows.map((r) => this.map(r));
    }
    if (filter?.scope && filter.scope !== "all") {
      if (filter.scope === "global") {
        const rows = this.sqlite.db
          .query("SELECT * FROM hooks WHERE scope = 'global' ORDER BY created_at ASC")
          .all() as HookRow[];
        return rows.map((r) => this.map(r));
      }
      const rows = this.sqlite.db
        .query("SELECT * FROM hooks WHERE project_id = ? ORDER BY created_at ASC")
        .all(filter.scope) as HookRow[];
      return rows.map((r) => this.map(r));
    }
    const rows = this.sqlite.db
      .query("SELECT * FROM hooks ORDER BY created_at ASC")
      .all() as HookRow[];
    return rows.map((r) => this.map(r));
  }

  public getById(id: string): HookRuleDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM hooks WHERE id = ?")
      .get(id) as HookRow | null;
    return row ? this.map(row) : null;
  }

  public listMatchingEnabled(event: HookEventType, projectId?: string): HookRuleDTO[] {
    const rows = projectId
      ? (this.sqlite.db
          .query(
            `SELECT * FROM hooks WHERE enabled = 1 AND event = ?
             AND (scope = 'global' OR project_id = ?) ORDER BY created_at ASC`,
          )
          .all(event, projectId) as HookRow[])
      : (this.sqlite.db
          .query(
            `SELECT * FROM hooks WHERE enabled = 1 AND event = ? AND scope = 'global' ORDER BY created_at ASC`,
          )
          .all(event) as HookRow[]);
    return rows.map((r) => this.map(r));
  }

  public upsert(input: {
    id?: string;
    scope: "global" | "project";
    projectId: string | null;
    name: string;
    event: HookEventType;
    actionType: HookActionType;
    targetValue: string;
    enabled: boolean;
  }): HookRuleDTO {
    const id = input.id ?? uuidv7("hook");
    const existing = this.getById(id);
    if (existing) {
      this.sqlite.db
        .query(
          `UPDATE hooks SET scope = ?, project_id = ?, name = ?, event = ?, action_type = ?, target_value = ?, enabled = ?
           WHERE id = ?`,
        )
        .run(
          input.scope,
          input.projectId,
          input.name,
          input.event,
          input.actionType,
          input.targetValue,
          input.enabled ? 1 : 0,
          id,
        );
    } else {
      this.sqlite.db
        .query(
          `INSERT INTO hooks (
             id, scope, project_id, name, event, action_type, target_value, enabled, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.scope,
          input.projectId,
          input.name,
          input.event,
          input.actionType,
          input.targetValue,
          input.enabled ? 1 : 0,
          Date.now(),
        );
    }
    return this.getById(id)!;
  }

  public toggle(id: string, enabled: boolean): HookRuleDTO | null {
    const res = this.sqlite.db
      .query("UPDATE hooks SET enabled = ? WHERE id = ?")
      .run(enabled ? 1 : 0, id);
    if (res.changes === 0) return null;
    return this.getById(id);
  }

  public recordRun(id: string, status: "ok" | "error", output: string): HookRuleDTO | null {
    this.sqlite.db
      .query("UPDATE hooks SET last_run_at = ?, last_status = ?, last_output = ? WHERE id = ?")
      .run(Date.now(), status, output.slice(0, 2000), id);
    return this.getById(id);
  }

  public delete(id: string): boolean {
    const res = this.sqlite.db.query("DELETE FROM hooks WHERE id = ?").run(id);
    return res.changes > 0;
  }
}
