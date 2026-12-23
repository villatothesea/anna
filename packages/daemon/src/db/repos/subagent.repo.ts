import {
  inferAgentRole,
  normalizeIsolationMode,
  type AgentRole,
  type CliDriverId,
  type IsolationMode,
  type JoinGroupPolicy,
  type PendingCliHandoffDTO,
  type SubAgentDTO,
  type SubAgentStatus,
  type TaskChecklistItem,
  type TaskChecklistStatus,
  type ThinkingLevel,
  type TransportMode,
  type WorkerErrorCategory,
  type WorkerLastErrorDTO,
} from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { safeJsonParse, uuidv7 } from "../../utils/id.ts";

interface SubAgentRow {
  id: string;
  project_id: string;
  project_color: string;
  plan_step_id: string | null;
  arena_id: string | null;
  arena_slot: number | null;
  parent_sub_agent_id: string | null;
  fork_generation: number;
  retry_count: number;
  code: string;
  role: string;
  role_label: string;
  task_title: string;
  task_summary?: string | null;
  task_spec_md: string;
  worktree_path: string;
  branch: string;
  base_commit: string;
  head_commit: string | null;
  port_offset: number;
  isolation_mode?: string | null;
  direct_backup_path?: string | null;
  handoff_from_ids_json?: string | null;
  depends_on_json: string;
  allowed_paths_json: string;
  cli_driver: CliDriverId;
  model_id?: string | null;
  thinking?: string | null;
  work_mode?: string | null;
  profile_id?: string | null;
  automation_locked?: number | null;
  transport_mode: TransportMode;
  external_sid: string | null;
  external_sid_cli?: CliDriverId | null;
  pending_cli_handoff_json?: string | null;
  last_failed_prompt?: string | null;
  pid: number | null;
  status: SubAgentStatus;
  takeover_active: number;
  takeover_baseline_ref: string | null;
  bypass_orchestrator?: number | null;
  agent_role?: string | null;
  merged: number;
  merged_commit: string | null;
  discarded_reason: string | null;
  verify_passed: number | null;
  verify_duration_ms: number | null;
  stall_count: number;
  last_diff_hash: string | null;
  diff_add: number;
  diff_del: number;
  scope_violations_json: string;
  checklist_json?: string | null;
  handoff_summary_md: string | null;
  raw_log_path: string;
  cost_spent_usd: number;
  last_heartbeat_at: number;
  review_notified_at?: number | null;
  last_error_category?: string | null;
  last_error_code?: string | null;
  last_error_message?: string | null;
  last_error_recovery_hint?: string | null;
  last_error_at?: number | null;
  last_error_recoverable?: number | null;
  interrupted_at?: number | null;
  interrupted_prompt?: string | null;
  role_profile_id?: string | null;
  resolved_role_prompt?: string | null;
  fallback_reason?: string | null;
  active_release_id?: string | null;
  context_tokens?: number | null;
  context_window?: number | null;
  archived_at?: number | null;
  join_group_id?: string | null;
  join_expected_count?: number | null;
  join_policy?: string | null;
  created_at: number;
  updated_at: number;
}

const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "low", "medium", "high", "extra"];
const CHECKLIST_STATUSES: readonly TaskChecklistStatus[] = ["pending", "running", "review", "done"];
const WORKER_ERROR_CATEGORIES: readonly WorkerErrorCategory[] = [
  "invalid_argument",
  "quota_exceeded",
  "network_error",
  "settle_timeout",
  "auth_error",
  "model_unavailable",
  "empty_turn_abort",
  "process_error",
];

function defaultRecoverableForErrorCategory(category: WorkerErrorCategory): boolean {
  return category !== "auth_error" && category !== "model_unavailable";
}

function toWorkerErrorCategory(raw: string | null | undefined): WorkerErrorCategory | null {
  return raw && (WORKER_ERROR_CATEGORIES as readonly string[]).includes(raw)
    ? (raw as WorkerErrorCategory)
    : null;
}

function parseChecklistJson(raw: string | null | undefined): TaskChecklistItem[] {
  const parsed = safeJsonParse<unknown>(raw ?? "[]", []);
  if (!Array.isArray(parsed)) return [];
  const items: TaskChecklistItem[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    const title = typeof obj.title === "string" ? obj.title.trim() : "";
    const summary = typeof obj.summary === "string" && obj.summary.trim() ? obj.summary.trim() : undefined;
    const feedback = typeof obj.feedback === "string" && obj.feedback.trim() ? obj.feedback.trim() : undefined;
    const commitSha =
      typeof obj.commitSha === "string" && obj.commitSha.trim() ? obj.commitSha.trim() : undefined;
    const status =
      typeof obj.status === "string" && (CHECKLIST_STATUSES as readonly string[]).includes(obj.status)
        ? (obj.status as TaskChecklistStatus)
        : "pending";
    const updatedAt = typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) ? obj.updatedAt : 0;
    const archived = obj.archived === true ? true : undefined;
    const archivedAt =
      typeof obj.archivedAt === "number" && Number.isFinite(obj.archivedAt) && obj.archivedAt > 0
        ? obj.archivedAt
        : undefined;
    if (!id || !title) continue;
    items.push({
      id,
      title,
      ...(summary ? { summary } : {}),
      ...(feedback ? { feedback } : {}),
      ...(commitSha ? { commitSha } : {}),
      status,
      updatedAt,
      ...(archived || archivedAt ? { archived: true, ...(archivedAt ? { archivedAt } : {}) } : {}),
    });
  }
  return items;
}

function toThinking(raw: string | null | undefined): ThinkingLevel | null {
  return raw && (THINKING_LEVELS as readonly string[]).includes(raw) ? (raw as ThinkingLevel) : null;
}

function toAgentRole(raw: string | null | undefined): AgentRole | null {
  return raw === "companion" || raw === "worker" ? raw : null;
}

function toIsolationMode(raw: string | null | undefined): IsolationMode {
  return normalizeIsolationMode(raw, "worktree");
}

const SELECT_WITH_COLOR = `
  SELECT sa.*, p.color AS project_color
  FROM sub_agents sa
  JOIN projects p ON p.id = sa.project_id
`;

export class SubAgentRepo {
  private readonly sqlite: AnnaSqlite;
  private readonly touchHeartbeatStmt: ReturnType<AnnaSqlite["db"]["query"]>;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
    this.touchHeartbeatStmt = this.sqlite.db.query(
      "UPDATE sub_agents SET last_heartbeat_at = ? WHERE id = ?",
    );
  }

  /**
   * Hot-path single-column heartbeat update (1 precompiled SQL, zero SELECT / 49-column rewrite).
   */
  public touchHeartbeat(id: string, ts = Date.now()): void {
    this.touchHeartbeatStmt.run(ts, id);
  }

  private map(row: SubAgentRow): SubAgentDTO {
    return {
      id: row.id,
      projectId: row.project_id,
      color: row.project_color,
      planStepId: row.plan_step_id,
      arenaId: row.arena_id,
      arenaSlot: row.arena_slot,
      parentSubAgentId: row.parent_sub_agent_id,
      forkGeneration: row.fork_generation,
      retryCount: row.retry_count,
      code: row.code,
      handle: row.code.toLowerCase(),
      taskTitle: row.task_title,
      taskSummary: row.task_summary?.trim() ? row.task_summary.trim() : null,
      taskSpecMd: row.task_spec_md,
      worktreePath: row.worktree_path,
      branch: row.branch,
      baseCommit: row.base_commit,
      headCommit: row.head_commit,
      portOffset: row.port_offset,
      isolationMode: toIsolationMode(row.isolation_mode),
      hasDirectBackup: Boolean(row.direct_backup_path && row.direct_backup_path.trim().length > 0),
      handoffFromIds: safeJsonParse<string[]>(row.handoff_from_ids_json ?? "[]", []),
      dependsOn: safeJsonParse<string[]>(row.depends_on_json, []),
      allowedPaths: safeJsonParse<string[]>(row.allowed_paths_json, ["**"]),
      cliDriver: row.cli_driver,
      modelId: row.model_id?.trim() ? row.model_id.trim() : null,
      thinking: toThinking(row.thinking),
      ...(row.work_mode?.trim() ? { workMode: row.work_mode.trim() } : { workMode: null }),
      profileId: row.profile_id?.trim() ? row.profile_id.trim() : null,
      ...(row.automation_locked === 1 ? { automationLocked: true } : {}),
      transportMode: row.transport_mode,
      externalSid: row.external_sid,
      pid: row.pid,
      status: (row.status as string) === "stalled" ? "waiting" : row.status,
      takeoverActive: row.takeover_active === 1,
      takeoverBaselineRef: row.takeover_baseline_ref,
      bypassOrchestrator: row.bypass_orchestrator === 1,
      agentRole: inferAgentRole({
        agentRole: toAgentRole(row.agent_role),
        bypassOrchestrator: row.bypass_orchestrator === 1,
      }),
      merged: row.merged === 1,
      mergedCommit: row.merged_commit,
      discardedReason: row.discarded_reason,
      verifyPassed: row.verify_passed === null ? null : row.verify_passed === 1,
      verifyDurationMs: row.verify_duration_ms,
      stallCount: row.stall_count,
      lastDiffHash: row.last_diff_hash,
      diffAdd: row.diff_add,
      diffDel: row.diff_del,
      scopeViolations: safeJsonParse<string[]>(row.scope_violations_json, []),
      checklist: parseChecklistJson(row.checklist_json),
      handoffSummaryMd: row.handoff_summary_md,
      rawLogPath: row.raw_log_path,
      costSpentUsd: row.cost_spent_usd,
      lastHeartbeatAt: row.last_heartbeat_at,
      reviewNotifiedAt: typeof row.review_notified_at === "number" ? row.review_notified_at : null,
      lastErrorCategory: toWorkerErrorCategory(row.last_error_category),
      lastErrorMessage: row.last_error_message?.trim() ? row.last_error_message.trim() : null,
      lastErrorRecoveryHint: row.last_error_recovery_hint?.trim() ? row.last_error_recovery_hint.trim() : null,
      lastErrorAt: typeof row.last_error_at === "number" ? row.last_error_at : null,
      lastError: ((): WorkerLastErrorDTO | null => {
        const category = toWorkerErrorCategory(row.last_error_category);
        const message = row.last_error_message?.trim() ? row.last_error_message.trim() : "";
        if (!category && !message) return null;
        const resolvedCat: WorkerErrorCategory = category ?? "process_error";
        const code = row.last_error_code?.trim() ? row.last_error_code.trim() : null;
        const recoveryHint = row.last_error_recovery_hint?.trim() ? row.last_error_recovery_hint.trim() : null;
        const at = typeof row.last_error_at === "number" ? row.last_error_at : row.updated_at;
        const recoverable =
          row.last_error_recoverable === 1
            ? true
            : row.last_error_recoverable === 0
              ? false
              : defaultRecoverableForErrorCategory(resolvedCat);
        return {
          category: resolvedCat,
          ...(code ? { code } : {}),
          message: message || resolvedCat,
          ...(recoveryHint ? { recoveryHint } : {}),
          at,
          recoverable,
        };
      })(),
      pendingCliHandoff: row.pending_cli_handoff_json
        ? safeJsonParse<PendingCliHandoffDTO | null>(row.pending_cli_handoff_json, null)
        : null,
      lastFailedPrompt: row.last_failed_prompt?.trim() ? row.last_failed_prompt.trim() : null,
      interruptedAt: typeof row.interrupted_at === "number" ? row.interrupted_at : null,
      interruptedByRestart:
        typeof row.interrupted_at === "number" &&
        row.interrupted_at > 0 &&
        ((row.status as string) === "stalled" ? "waiting" : row.status) === "waiting",
      roleId: row.role_profile_id?.trim() ? row.role_profile_id.trim() : null,
      fallbackReason: row.fallback_reason?.trim() ? row.fallback_reason.trim() : null,
      activeReleaseId: row.active_release_id?.trim() ? row.active_release_id.trim() : null,
      contextTokens: typeof row.context_tokens === "number" ? row.context_tokens : null,
      contextWindow: typeof row.context_window === "number" ? row.context_window : null,
      archivedAt: typeof row.archived_at === "number" ? row.archived_at : null,
      ...(row.join_group_id?.trim() ? { joinGroupId: row.join_group_id.trim() } : {}),
      ...(typeof row.join_expected_count === "number" && row.join_expected_count > 0
        ? { joinExpectedCount: row.join_expected_count }
        : {}),
      ...(row.join_policy === "fail_fast" || row.join_policy === "all_settled"
        ? { joinPolicy: row.join_policy as JoinGroupPolicy }
        : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public getById(id: string): SubAgentDTO | null {
    const row = this.sqlite.db
      .query(`${SELECT_WITH_COLOR} WHERE sa.id = ?`)
      .get(id) as SubAgentRow | null;
    return row ? this.map(row) : null;
  }

  public list(filter?: {
    projectId?: string;
    includeArchived?: boolean;
    activeOnly?: boolean;
  }): SubAgentDTO[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.projectId) {
      clauses.push("sa.project_id = ?");
      params.push(filter.projectId);
    }
    if (filter?.activeOnly) {
      clauses.push(
        "sa.archived_at IS NULL AND sa.merged = 0 AND sa.status NOT IN ('ok', 'archived', 'discarded', 'pending_gc')",
      );
    } else if (!filter?.includeArchived) {
      clauses.push("sa.status NOT IN ('archived')");
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.sqlite.db
      .query(`${SELECT_WITH_COLOR} ${where} ORDER BY sa.created_at ASC`)
      .all(...(params as [string])) as SubAgentRow[];
    return rows.map((r) => this.map(r));
  }

  public getDirectBackupPath(id: string): string | null {
    const row = this.sqlite.db
      .query("SELECT direct_backup_path FROM sub_agents WHERE id = ?")
      .get(id) as { direct_backup_path?: string | null } | null;
    const p = row?.direct_backup_path?.trim();
    return p ? p : null;
  }

  public getInterruptedPrompt(id: string): string | null {
    const row = this.sqlite.db
      .query("SELECT interrupted_prompt FROM sub_agents WHERE id = ?")
      .get(id) as { interrupted_prompt?: string | null } | null;
    const p = row?.interrupted_prompt?.trim();
    return p ? p : null;
  }

  /**
   * C-028 restart auto-resume safety valve: consecutive daemon-restart auto-resumes for the
   * Worker's current round (`roundKey`, normally the active `C-xxx` task card id).
   */
  public getRestartResumeState(id: string): { streak: number; roundKey: string | null } {
    const row = this.sqlite.db
      .query("SELECT restart_resume_streak, restart_resume_round_key FROM sub_agents WHERE id = ?")
      .get(id) as { restart_resume_streak?: number | null; restart_resume_round_key?: string | null } | null;
    return {
      streak: typeof row?.restart_resume_streak === "number" ? row.restart_resume_streak : 0,
      roundKey: row?.restart_resume_round_key ?? null,
    };
  }

  /** Persists the consecutive restart auto-resume streak for `roundKey` (no `updated_at` bump). */
  public setRestartResumeState(id: string, streak: number, roundKey: string | null): void {
    this.sqlite.db
      .query("UPDATE sub_agents SET restart_resume_streak = ?, restart_resume_round_key = ? WHERE id = ?")
      .run(Math.max(0, Math.floor(streak)), roundKey, id);
  }

  /** Clears the streak once a Worker turn completes (or a human/ANNA drives a fresh turn). Cheap no-op at 0. */
  public resetRestartResumeStreak(id: string): void {
    this.sqlite.db
      .query("UPDATE sub_agents SET restart_resume_streak = 0 WHERE id = ? AND restart_resume_streak <> 0")
      .run(id);
  }

  public getResolvedRolePrompt(id: string): string | null {
    const row = this.sqlite.db
      .query("SELECT resolved_role_prompt FROM sub_agents WHERE id = ?")
      .get(id) as { resolved_role_prompt?: string | null } | null;
    const p = row?.resolved_role_prompt?.trim();
    return p ? p : null;
  }

  /**
   * Counts globally active in-flight Workers (`running` | `provisioning` | `queued`) across ALL projects,
   * excluding archived/terminal slots.
   */
  public countActiveGlobal(excludeSubAgentId?: string): number {
    const row = this.sqlite.db
      .query(
        `SELECT COUNT(*) AS cnt FROM sub_agents
         WHERE status IN ('running', 'provisioning', 'queued')
           AND archived_at IS NULL
           ${excludeSubAgentId ? "AND id <> ?" : ""}`,
      )
      .get(...(excludeSubAgentId ? [excludeSubAgentId] : [])) as { cnt: number };
    return row?.cnt ?? 0;
  }

  /**
   * Counts globally active in-flight Workers (`running` | `provisioning` | `queued`) using `modelId`
   * (case-insensitive match against `sub_agents.model_id`), excluding archived/terminal slots.
   */
  public countActiveByModel(modelId: string, excludeSubAgentId?: string): number {
    const needle = modelId.trim().toLowerCase();
    if (!needle) return 0;
    const row = this.sqlite.db
      .query(
        `SELECT COUNT(*) AS cnt FROM sub_agents
         WHERE status IN ('running', 'provisioning', 'queued')
           AND archived_at IS NULL
           AND LOWER(COALESCE(model_id, '')) = ?
           ${excludeSubAgentId ? "AND id <> ?" : ""}`,
      )
      .get(...(excludeSubAgentId ? [needle, excludeSubAgentId] : [needle])) as { cnt: number };
    return row?.cnt ?? 0;
  }

  public getSidBinding(id: string): { sid: string | null; cli: CliDriverId | null } {
    const row = this.sqlite.db
      .query("SELECT external_sid, external_sid_cli FROM sub_agents WHERE id = ?")
      .get(id) as { external_sid?: string | null; external_sid_cli?: CliDriverId | null } | null;
    return { sid: row?.external_sid ?? null, cli: row?.external_sid_cli ?? null };
  }

  public setExternalSid(id: string, sid: string | null, cli?: CliDriverId | null): void {
    this.sqlite.db
      .query("UPDATE sub_agents SET external_sid = ?, external_sid_cli = ?, updated_at = ? WHERE id = ?")
      .run(sid, sid ? (cli ?? null) : null, Date.now(), id);
  }

  public setPendingCliHandoff(id: string, handoff: PendingCliHandoffDTO | null): SubAgentDTO | null {
    const res = this.sqlite.db
      .query("UPDATE sub_agents SET pending_cli_handoff_json = ?, updated_at = ? WHERE id = ?")
      .run(handoff ? JSON.stringify(handoff) : null, Date.now(), id);
    if (res.changes === 0) return null;
    return this.getById(id);
  }

  public setDirectBackupPath(id: string, backupPath: string | null): void {
    this.sqlite.db
      .query("UPDATE sub_agents SET direct_backup_path = ?, updated_at = ? WHERE id = ?")
      .run(backupPath, Date.now(), id);
  }

  /**
   * Resolves a list of sub-agent references (either `sa_...` IDs or `code` names, case-insensitive)
   * within a project, preserving order and deduplicating by ID.
   */
  public resolveManyByIdsOrCodes(projectId: string, refs: string[]): SubAgentDTO[] {
    if (!refs || refs.length === 0) return [];
    const all = this.list({ projectId, includeArchived: true });
    const byId = new Map<string, SubAgentDTO>();
    const byCode = new Map<string, SubAgentDTO>();
    for (const sa of all) {
      byId.set(sa.id, sa);
      // Prefer the newest agent when codes collide
      byCode.set(sa.code.trim().toLowerCase(), sa);
    }
    const seen = new Set<string>();
    const out: SubAgentDTO[] = [];
    for (const raw of refs) {
      const ref = raw.trim().replace(/^@+(handoff:)?/i, "");
      if (!ref) continue;
      const found = byId.get(ref) ?? byCode.get(ref.toLowerCase()) ?? this.getById(ref);
      if (found && !seen.has(found.id)) {
        seen.add(found.id);
        out.push(found);
      }
    }
    return out;
  }

  public listRunningDirectByProject(projectId: string, excludeId?: string): SubAgentDTO[] {
    const rows = this.sqlite.db
      .query(
        `${SELECT_WITH_COLOR}
         WHERE sa.project_id = ?
           AND sa.isolation_mode IN ('direct', 'readonly')
           AND sa.status IN ('running', 'provisioning')
           ${excludeId ? "AND sa.id <> ?" : ""}
         ORDER BY sa.created_at ASC`,
      )
      .all(...(excludeId ? [projectId, excludeId] : [projectId])) as SubAgentRow[];
    return rows.map((r) => this.map(r));
  }

  public listByArena(arenaId: string): SubAgentDTO[] {
    const rows = this.sqlite.db
      .query(`${SELECT_WITH_COLOR} WHERE sa.arena_id = ? ORDER BY sa.arena_slot ASC, sa.created_at ASC`)
      .all(arenaId) as SubAgentRow[];
    return rows.map((r) => this.map(r));
  }

  public listByStatus(statuses: SubAgentStatus[]): SubAgentDTO[] {
    if (statuses.length === 0) return [];
    const placeholders = statuses.map(() => "?").join(",");
    const rows = this.sqlite.db
      .query(`${SELECT_WITH_COLOR} WHERE sa.status IN (${placeholders}) ORDER BY sa.updated_at ASC`)
      .all(...statuses) as SubAgentRow[];
    return rows.map((r) => this.map(r));
  }

  public countInProject(projectId: string): number {
    const row = this.sqlite.db
      .query("SELECT COUNT(*) as cnt FROM sub_agents WHERE project_id = ?")
      .get(projectId) as { cnt: number };
    return row.cnt;
  }

  public create(input: {
    id?: string;
    projectId: string;
    planStepId?: string | null;
    arenaId?: string | null;
    arenaSlot?: number | null;
    parentSubAgentId?: string | null;
    forkGeneration?: number;
    code: string;
    taskTitle: string;
    taskSummary?: string | null;
    taskSpecMd: string;
    worktreePath: string;
    branch: string;
    baseCommit: string;
    portOffset: number;
    isolationMode?: IsolationMode;
    directBackupPath?: string | null;
    handoffFromIds?: string[];
    dependsOn?: string[];
    allowedPaths?: string[];
    checklist?: TaskChecklistItem[];
    cliDriver: CliDriverId;
    modelId?: string | null;
    thinking?: ThinkingLevel | null;
    workMode?: string | null;
    transportMode?: TransportMode;
    bypassOrchestrator?: boolean;
    /** Explicit role; absent = inferred from `bypassOrchestrator` on read. */
    agentRole?: AgentRole | null;
    roleId?: string | null;
    profileId?: string | null;
    automationLocked?: boolean;
    resolvedRolePrompt?: string | null;
    fallbackReason?: string | null;
    activeReleaseId?: string | null;
    joinGroupId?: string | null;
    joinExpectedCount?: number | null;
    joinPolicy?: JoinGroupPolicy | null;
    status?: SubAgentStatus;
    rawLogPath: string;
  }): SubAgentDTO {
    const id = input.id ?? uuidv7("sa");
    const now = Date.now();
    this.sqlite.db
      .query(
        `INSERT INTO sub_agents (
           id, project_id, plan_step_id, arena_id, arena_slot,
           parent_sub_agent_id, fork_generation, retry_count,
           code, role, role_label, task_title, task_summary, task_spec_md,
           worktree_path, branch, base_commit, port_offset,
           isolation_mode, direct_backup_path, handoff_from_ids_json,
           depends_on_json, allowed_paths_json, checklist_json, cli_driver, model_id, thinking, transport_mode,
           bypass_orchestrator, status, raw_log_path, last_heartbeat_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.projectId,
        input.planStepId ?? null,
        input.arenaId ?? null,
        input.arenaSlot ?? null,
        input.parentSubAgentId ?? null,
        input.forkGeneration ?? 0,
        input.code,
        "WORKER",
        "",
        input.taskTitle,
        input.taskSummary?.trim() ? input.taskSummary.trim() : null,
        input.taskSpecMd,
        input.worktreePath,
        input.branch,
        input.baseCommit,
        input.portOffset,
        normalizeIsolationMode(input.isolationMode, "worktree"),
        input.directBackupPath ?? null,
        JSON.stringify(input.handoffFromIds ?? []),
        JSON.stringify(input.dependsOn ?? []),
        JSON.stringify(input.allowedPaths ?? ["**"]),
        JSON.stringify(input.checklist ?? []),
        input.cliDriver,
        input.modelId?.trim() ? input.modelId.trim() : null,
        input.thinking ?? null,
        input.transportMode ?? "stream_json",
        input.bypassOrchestrator ? 1 : 0,
        input.status ?? "queued",
        input.rawLogPath,
        now,
        now,
        now,
      );
    if (input.workMode?.trim()) {
      this.sqlite.db
        .query("UPDATE sub_agents SET work_mode = ?, updated_at = ? WHERE id = ?")
        .run(input.workMode.trim(), Date.now(), id);
    }
    if (input.agentRole) {
      this.setAgentRole(id, input.agentRole);
    }
    if (
      input.roleId !== undefined ||
      input.resolvedRolePrompt !== undefined ||
      input.fallbackReason !== undefined ||
      input.activeReleaseId !== undefined
    ) {
      this.sqlite.db
        .query(
          `UPDATE sub_agents
           SET role_profile_id = ?, resolved_role_prompt = ?, fallback_reason = ?, active_release_id = ?
           WHERE id = ?`,
        )
        .run(
          input.roleId?.trim() ? input.roleId.trim() : null,
          input.resolvedRolePrompt?.trim() ? input.resolvedRolePrompt.trim() : null,
          input.fallbackReason?.trim() ? input.fallbackReason.trim() : null,
          input.activeReleaseId?.trim() ? input.activeReleaseId.trim() : null,
          id,
        );
    }
    if (input.profileId !== undefined) {
      this.setProfileId(id, input.profileId);
    }
    if (input.automationLocked) {
      this.sqlite.db
        .query("UPDATE sub_agents SET automation_locked = 1, updated_at = ? WHERE id = ?")
        .run(Date.now(), id);
    }
    if (input.joinGroupId?.trim()) {
      this.sqlite.db
        .query(
          "UPDATE sub_agents SET join_group_id = ?, join_expected_count = ?, join_policy = ?, updated_at = ? WHERE id = ?",
        )
        .run(
          input.joinGroupId.trim(),
          typeof input.joinExpectedCount === "number" && input.joinExpectedCount > 0
            ? Math.floor(input.joinExpectedCount)
            : 1,
          input.joinPolicy === "fail_fast" ? "fail_fast" : "all_settled",
          Date.now(),
          id,
        );
    }
    return this.getById(id)!;
  }

  /** Wave 2 N-P0-1: Hot-switch or clear the bound AgentProfile on a Worker/Bot slot. */
  public setProfileId(id: string, profileId: string | null): SubAgentDTO | null {
    const res = this.sqlite.db
      .query("UPDATE sub_agents SET profile_id = ?, updated_at = ? WHERE id = ?")
      .run(profileId?.trim() ? profileId.trim() : null, Date.now(), id);
    if (res.changes === 0) return null;
    return this.getById(id);
  }

  /** C-113: Hot-switch or clear the bound unified RoleProfile ID on a Worker/Bot slot. */
  public setRoleId(id: string, roleId: string | null): SubAgentDTO | null {
    const res = this.sqlite.db
      .query("UPDATE sub_agents SET role_profile_id = ?, updated_at = ? WHERE id = ?")
      .run(roleId?.trim() ? roleId.trim() : null, Date.now(), id);
    if (res.changes === 0) return null;
    return this.getById(id);
  }

  /** Persists an explicit agent role (`null` = back to inference from `bypassOrchestrator`). */
  public setAgentRole(id: string, role: AgentRole | null): SubAgentDTO | null {
    const res = this.sqlite.db
      .query("UPDATE sub_agents SET agent_role = ?, updated_at = ? WHERE id = ?")
      .run(toAgentRole(role), Date.now(), id);
    if (res.changes === 0) return null;
    return this.getById(id);
  }

  public update(
    id: string,
    patch: Partial<{
      code: string;
      taskTitle: string;
      taskSummary: string | null;
      taskSpecMd: string;
      cliDriver: CliDriverId;
      modelId: string | null;
      thinking: ThinkingLevel | null;
      workMode: string | null;
      transportMode: TransportMode;
      externalSid: string | null;
      externalSidCli: CliDriverId | null;
      pendingCliHandoff: PendingCliHandoffDTO | null;
      lastFailedPrompt: string | null;
      pid: number | null;
      status: SubAgentStatus;
      baseCommit: string;
      headCommit: string | null;
      takeoverActive: boolean;
      takeoverBaselineRef: string | null;
      bypassOrchestrator: boolean;
      merged: boolean;
      mergedCommit: string | null;
      discardedReason: string | null;
      verifyPassed: boolean | null;
      verifyDurationMs: number | null;
      stallCount: number;
      retryCount: number;
      lastDiffHash: string | null;
      diffAdd: number;
      diffDel: number;
      allowedPaths: string[];
      scopeViolations: string[];
      checklist: TaskChecklistItem[];
      handoffSummaryMd: string | null;
      costSpentUsd: number;
      lastHeartbeatAt: number;
      reviewNotifiedAt: number | null;
      lastErrorCategory: WorkerErrorCategory | null;
      lastErrorCode: string | null;
      lastErrorMessage: string | null;
      lastErrorRecoveryHint: string | null;
      lastErrorAt: number | null;
      lastErrorRecoverable: boolean | null;
      interruptedAt: number | null;
      interruptedPrompt: string | null;
      activeReleaseId: string | null;
      contextTokens: number | null;
      contextWindow: number | null;
      archivedAt: number | null;
      fallbackReason: string | null;
      joinGroupId: string | null;
      joinExpectedCount: number | null;
      joinPolicy: JoinGroupPolicy | null;
    }>,
  ): SubAgentDTO | null {
    const cur = this.getById(id);
    if (!cur) return null;
    const curInterruptedPrompt =
      patch.interruptedPrompt === undefined ? this.getInterruptedPrompt(id) : null;
    const curSidBinding =
      patch.externalSidCli === undefined ? this.getSidBinding(id) : null;

    const nextExternalSid = patch.externalSid !== undefined ? patch.externalSid : cur.externalSid;
    const nextExternalSidCli =
      nextExternalSid === null
        ? null
        : patch.externalSidCli !== undefined
          ? patch.externalSidCli
          : (curSidBinding?.cli ?? null);

    this.sqlite.db
      .query(
        `UPDATE sub_agents SET
           code = ?,
           task_title = ?,
           task_summary = ?,
           task_spec_md = ?,
           cli_driver = ?,
           model_id = ?,
           thinking = ?,
           work_mode = ?,
           transport_mode = ?,
           external_sid = ?,
           external_sid_cli = ?,
           pending_cli_handoff_json = ?,
           last_failed_prompt = ?,
           pid = ?,
           status = ?,
           base_commit = ?,
           head_commit = ?,
           takeover_active = ?,
           takeover_baseline_ref = ?,
           bypass_orchestrator = ?,
           merged = ?,
           merged_commit = ?,
           discarded_reason = ?,
           verify_passed = ?,
           verify_duration_ms = ?,
           stall_count = ?,
           retry_count = ?,
           last_diff_hash = ?,
           diff_add = ?,
           diff_del = ?,
           allowed_paths_json = ?,
           scope_violations_json = ?,
           checklist_json = ?,
           handoff_summary_md = ?,
           cost_spent_usd = ?,
           last_heartbeat_at = ?,
           review_notified_at = ?,
           last_error_category = ?,
           last_error_code = ?,
           last_error_message = ?,
           last_error_recovery_hint = ?,
           last_error_at = ?,
           last_error_recoverable = ?,
           interrupted_at = ?,
           interrupted_prompt = ?,
           active_release_id = ?,
           context_tokens = ?,
           context_window = ?,
           archived_at = ?,
           fallback_reason = ?,
           join_group_id = ?,
           join_expected_count = ?,
           join_policy = ?,
           updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.code !== undefined ? patch.code : cur.code,
        patch.taskTitle !== undefined ? patch.taskTitle : cur.taskTitle,
        patch.taskSummary !== undefined
          ? patch.taskSummary?.trim()
            ? patch.taskSummary.trim()
            : null
          : (cur.taskSummary ?? null),
        patch.taskSpecMd !== undefined ? patch.taskSpecMd : cur.taskSpecMd,
        patch.cliDriver ?? cur.cliDriver,
        patch.modelId !== undefined ? (patch.modelId?.trim() ? patch.modelId.trim() : null) : (cur.modelId ?? null),
        patch.thinking !== undefined ? patch.thinking : (cur.thinking ?? null),
        patch.workMode !== undefined ? (patch.workMode?.trim() ? patch.workMode.trim() : null) : (cur.workMode ?? null),
        patch.transportMode ?? cur.transportMode,
        nextExternalSid,
        nextExternalSidCli,
        patch.pendingCliHandoff !== undefined
          ? patch.pendingCliHandoff
            ? JSON.stringify(patch.pendingCliHandoff)
            : null
          : cur.pendingCliHandoff
            ? JSON.stringify(cur.pendingCliHandoff)
            : null,
        patch.lastFailedPrompt !== undefined
          ? patch.lastFailedPrompt?.trim()
            ? patch.lastFailedPrompt.trim()
            : null
          : (cur.lastFailedPrompt ?? null),
        patch.pid !== undefined ? patch.pid : cur.pid,
        patch.status ?? cur.status,
        patch.baseCommit !== undefined ? patch.baseCommit : cur.baseCommit,
        patch.headCommit !== undefined ? patch.headCommit : cur.headCommit,
        patch.takeoverActive !== undefined
          ? patch.takeoverActive
            ? 1
            : 0
          : cur.takeoverActive
            ? 1
            : 0,
        patch.takeoverBaselineRef !== undefined
          ? patch.takeoverBaselineRef
          : cur.takeoverBaselineRef,
        patch.bypassOrchestrator !== undefined
          ? patch.bypassOrchestrator
            ? 1
            : 0
          : cur.bypassOrchestrator
            ? 1
            : 0,
        patch.merged !== undefined ? (patch.merged ? 1 : 0) : cur.merged ? 1 : 0,
        patch.mergedCommit !== undefined ? patch.mergedCommit : cur.mergedCommit,
        patch.discardedReason !== undefined
          ? patch.discardedReason
          : cur.discardedReason,
        patch.verifyPassed !== undefined
          ? patch.verifyPassed === null
            ? null
            : patch.verifyPassed
              ? 1
              : 0
          : cur.verifyPassed === null
            ? null
            : cur.verifyPassed
              ? 1
              : 0,
        patch.verifyDurationMs !== undefined
          ? patch.verifyDurationMs
          : cur.verifyDurationMs,
        patch.stallCount ?? cur.stallCount,
        patch.retryCount ?? cur.retryCount,
        patch.lastDiffHash !== undefined ? patch.lastDiffHash : cur.lastDiffHash,
        patch.diffAdd ?? cur.diffAdd,
        patch.diffDel ?? cur.diffDel,
        patch.allowedPaths !== undefined
          ? JSON.stringify(patch.allowedPaths)
          : JSON.stringify(cur.allowedPaths),
        patch.scopeViolations !== undefined
          ? JSON.stringify(patch.scopeViolations)
          : JSON.stringify(cur.scopeViolations),
        patch.checklist !== undefined
          ? JSON.stringify(patch.checklist)
          : JSON.stringify(cur.checklist ?? []),
        patch.handoffSummaryMd !== undefined
          ? patch.handoffSummaryMd
          : cur.handoffSummaryMd,
        patch.costSpentUsd ?? cur.costSpentUsd,
        patch.lastHeartbeatAt ?? cur.lastHeartbeatAt,
        patch.reviewNotifiedAt !== undefined ? patch.reviewNotifiedAt : (cur.reviewNotifiedAt ?? null),
        patch.lastErrorCategory !== undefined ? patch.lastErrorCategory : (cur.lastErrorCategory ?? null),
        patch.lastErrorCode !== undefined
          ? patch.lastErrorCode?.trim()
            ? patch.lastErrorCode.trim()
            : null
          : patch.lastErrorCategory === null
            ? null
            : (cur.lastError?.code != null ? String(cur.lastError.code) : null),
        patch.lastErrorMessage !== undefined
          ? patch.lastErrorMessage?.trim()
            ? patch.lastErrorMessage.trim()
            : null
          : (cur.lastErrorMessage ?? null),
        patch.lastErrorRecoveryHint !== undefined
          ? patch.lastErrorRecoveryHint?.trim()
            ? patch.lastErrorRecoveryHint.trim()
            : null
          : (cur.lastErrorRecoveryHint ?? null),
        patch.lastErrorAt !== undefined ? patch.lastErrorAt : (cur.lastErrorAt ?? null),
        patch.lastErrorRecoverable !== undefined
          ? patch.lastErrorRecoverable === null
            ? null
            : patch.lastErrorRecoverable
              ? 1
              : 0
          : patch.lastErrorCategory === null
            ? null
            : cur.lastError
              ? cur.lastError.recoverable
                ? 1
                : 0
              : null,
        patch.interruptedAt !== undefined ? patch.interruptedAt : (cur.interruptedAt ?? null),
        patch.interruptedPrompt !== undefined
          ? patch.interruptedPrompt?.trim()
            ? patch.interruptedPrompt.trim()
            : null
          : curInterruptedPrompt,
        patch.activeReleaseId !== undefined
          ? patch.activeReleaseId?.trim()
            ? patch.activeReleaseId.trim()
            : null
          : (cur.activeReleaseId ?? null),
        patch.contextTokens !== undefined ? patch.contextTokens : (cur.contextTokens ?? null),
        patch.contextWindow !== undefined ? patch.contextWindow : (cur.contextWindow ?? null),
        patch.archivedAt !== undefined ? patch.archivedAt : (cur.archivedAt ?? null),
        patch.fallbackReason !== undefined
          ? patch.fallbackReason?.trim()
            ? patch.fallbackReason.trim()
            : null
          : (cur.fallbackReason ?? null),
        patch.joinGroupId !== undefined
          ? patch.joinGroupId?.trim()
            ? patch.joinGroupId.trim()
            : null
          : (cur.joinGroupId ?? null),
        patch.joinExpectedCount !== undefined
          ? patch.joinExpectedCount
          : (cur.joinExpectedCount ?? null),
        patch.joinPolicy !== undefined ? patch.joinPolicy : (cur.joinPolicy ?? null),
        Date.now(),
        id,
      );
    return this.getById(id);
  }

  public updateChecklist(subAgentId: string, items: TaskChecklistItem[]): SubAgentDTO | null {
    const res = this.sqlite.db
      .query("UPDATE sub_agents SET checklist_json = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(items), Date.now(), subAgentId);
    if (res.changes === 0) return null;
    return this.getById(subAgentId);
  }

  /**
   * Marks matching unarchived (`archived_at IS NULL`) sub-agents with `archived_at = now`
   * without erasing their terminal status, so active-wave UI lists stay clean while historical
   * entries remain inspectable under "历史归档".
   *
   * - Default (`includeNonActiveHistory = false`): only terminal states
   *   (`ok` / `merged=1` / `discarded` / `failed` / `aborted` / `archived` / `pending_gc`).
   * - New-session auto-archive (`includeNonActiveHistory = true`): all non-active historical
   *   sub-agents (anything other than `running` / `provisioning` / `review`).
   */
  public archiveCompleted(options?: {
    projectId?: string;
    subAgentIds?: string[];
    archivedAt?: number;
    includeNonActiveHistory?: boolean;
  }): SubAgentDTO[] {
    const now = options?.archivedAt ?? Date.now();
    const clauses: string[] = ["sa.archived_at IS NULL"];
    const params: Array<string | number> = [];

    if (options?.projectId) {
      clauses.push("sa.project_id = ?");
      params.push(options.projectId);
    }
    if (options?.subAgentIds && options.subAgentIds.length > 0) {
      const uniqueIds = Array.from(new Set(options.subAgentIds.filter(Boolean)));
      if (uniqueIds.length === 0) return [];
      clauses.push(`sa.id IN (${uniqueIds.map(() => "?").join(", ")})`);
      params.push(...uniqueIds);
    }

    if (options?.includeNonActiveHistory) {
      clauses.push("sa.status NOT IN ('running', 'provisioning', 'review')");
    } else {
      clauses.push(
        "(sa.status IN ('ok', 'discarded', 'failed', 'aborted', 'archived', 'pending_gc') OR sa.merged = 1)",
      );
    }

    const targets = this.sqlite.db
      .query(`${SELECT_WITH_COLOR} WHERE ${clauses.join(" AND ")} ORDER BY sa.created_at ASC`)
      .all(...params) as SubAgentRow[];

    if (targets.length === 0) return [];

    const updateStmt = this.sqlite.db.query(
      "UPDATE sub_agents SET archived_at = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL",
    );
    const updated: SubAgentDTO[] = [];
    for (const row of targets) {
      const res = updateStmt.run(now, now, row.id);
      if (res.changes > 0) {
        const refreshed = this.getById(row.id);
        if (refreshed) updated.push(refreshed);
      }
    }
    return updated;
  }
}
