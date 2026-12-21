import type { AnnaSqlite } from "../sqlite.ts";

export type RecoveryChannel = "anna" | "project" | "sub_agent";
export type RecoveryTaskReason = "running" | "network_disconnect" | "restart_pending";
export type RecoveryTaskStatus =
  | "active"
  | "waiting_network"
  | "resuming"
  | "completed"
  | "cancelled"
  | "exhausted"
  | "failed";

export interface RecoveryTaskRecord {
  conversationKey: string;
  channel: RecoveryChannel;
  projectId: string | null;
  subAgentId: string | null;
  turnId: string | null;
  originalPrompt: string;
  externalSid: string | null;
  worktreePath: string | null;
  reason: RecoveryTaskReason;
  status: RecoveryTaskStatus;
  errorReason: string | null;
  wasReplying: boolean;
  attempts: number;
  maxRetries: number;
  createdAt: number;
  updatedAt: number;
  lastAttemptAt: number | null;
}

interface RecoveryTaskRow {
  conversation_key: string;
  channel: RecoveryChannel;
  project_id: string | null;
  sub_agent_id: string | null;
  turn_id: string | null;
  original_prompt: string;
  external_sid: string | null;
  worktree_path: string | null;
  reason: RecoveryTaskReason;
  status: RecoveryTaskStatus;
  error_reason: string | null;
  was_replying?: number;
  attempts: number;
  max_retries: number;
  created_at: number;
  updated_at: number;
  last_attempt_at: number | null;
}

export interface RecordTurnStartInput {
  conversationKey: string;
  channel: RecoveryChannel;
  projectId: string | null;
  subAgentId: string | null;
  turnId: string | null;
  originalPrompt: string;
  externalSid: string | null;
  worktreePath: string | null;
  maxRetries?: number;
  /** When true (or when the row is currently `resuming`), keep the original prompt & attempt count. */
  isRecoveryResume?: boolean;
  /** Whether the turn had already started streaming visible reply text. */
  wasReplying?: boolean;
}

export interface MarkRestartPendingInput {
  conversationKey: string;
  channel: RecoveryChannel;
  projectId: string | null;
  subAgentId: string | null;
  turnId?: string | null;
  originalPrompt: string;
  externalSid: string | null;
  worktreePath?: string | null;
  wasReplying?: boolean;
  maxRetries?: number;
}

export interface MarkWaitingNetworkInput {
  conversationKey: string;
  channel: RecoveryChannel;
  projectId: string | null;
  subAgentId: string | null;
  turnId?: string | null;
  originalPrompt: string;
  externalSid: string | null;
  worktreePath: string | null;
  errorReason: string;
  attempts: number;
  maxRetries: number;
}

export const DEFAULT_RECOVERY_MAX_RETRIES = 3;

export class RecoveryRepo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  private map(row: RecoveryTaskRow): RecoveryTaskRecord {
    return {
      conversationKey: row.conversation_key,
      channel: row.channel,
      projectId: row.project_id,
      subAgentId: row.sub_agent_id,
      turnId: row.turn_id,
      originalPrompt: row.original_prompt,
      externalSid: row.external_sid,
      worktreePath: row.worktree_path,
      reason: row.reason,
      status: row.status,
      errorReason: row.error_reason,
      wasReplying: Boolean(row.was_replying),
      attempts: row.attempts,
      maxRetries: row.max_retries,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastAttemptAt: row.last_attempt_at,
    };
  }

  public getByConversationKey(conversationKey: string): RecoveryTaskRecord | null {
    const row = this.sqlite.db
      .query("SELECT * FROM recovery_tasks WHERE conversation_key = ?")
      .get(conversationKey) as RecoveryTaskRow | null;
    return row ? this.map(row) : null;
  }

  public listRecoverable(): RecoveryTaskRecord[] {
    const rows = this.sqlite.db
      .query(
        `SELECT * FROM recovery_tasks
         WHERE status IN ('active', 'waiting_network', 'resuming')
         ORDER BY created_at ASC`,
      )
      .all() as RecoveryTaskRow[];
    return rows.map((r) => this.map(r));
  }

  public listAll(): RecoveryTaskRecord[] {
    const rows = this.sqlite.db
      .query("SELECT * FROM recovery_tasks ORDER BY updated_at DESC")
      .all() as RecoveryTaskRow[];
    return rows.map((r) => this.map(r));
  }

  /**
   * Persists the start of an executable turn for restart/crash recovery.
   * When resuming an interrupted task (`isRecoveryResume` or existing row in `resuming`),
   * preserves `originalPrompt`, `attempts`, `maxRetries`, `createdAt`, and `lastAttemptAt`.
   */
  public recordTurnStart(input: RecordTurnStartInput): RecoveryTaskRecord {
    const now = Date.now();
    const existing = this.getByConversationKey(input.conversationKey);
    const preserve = Boolean(
      existing &&
        (input.isRecoveryResume || existing.status === "resuming"),
    );

    const originalPrompt = preserve ? existing!.originalPrompt : input.originalPrompt;
    const externalSid = input.externalSid ?? (preserve ? existing!.externalSid : null);
    const worktreePath = input.worktreePath ?? (preserve ? existing!.worktreePath : null);
    const attempts = preserve ? existing!.attempts : 0;
    const maxRetries = preserve
      ? existing!.maxRetries
      : Math.max(1, input.maxRetries ?? DEFAULT_RECOVERY_MAX_RETRIES);
    const createdAt = preserve ? existing!.createdAt : now;
    const lastAttemptAt = preserve ? existing!.lastAttemptAt : null;
    const wasReplying = input.wasReplying ? 1 : 0;

    this.sqlite.db
      .query(
        `INSERT INTO recovery_tasks (
           conversation_key, channel, project_id, sub_agent_id, turn_id,
           original_prompt, external_sid, worktree_path,
           reason, status, error_reason, was_replying, attempts, max_retries,
           created_at, updated_at, last_attempt_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', 'active', NULL, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (conversation_key) DO UPDATE SET
           channel = excluded.channel,
           project_id = excluded.project_id,
           sub_agent_id = excluded.sub_agent_id,
           turn_id = excluded.turn_id,
           original_prompt = excluded.original_prompt,
           external_sid = excluded.external_sid,
           worktree_path = excluded.worktree_path,
           reason = 'running',
           status = 'active',
           error_reason = NULL,
           was_replying = excluded.was_replying,
           attempts = excluded.attempts,
           max_retries = excluded.max_retries,
           created_at = excluded.created_at,
           updated_at = excluded.updated_at,
           last_attempt_at = excluded.last_attempt_at`,
      )
      .run(
        input.conversationKey,
        input.channel,
        input.projectId,
        input.subAgentId,
        input.turnId,
        originalPrompt,
        externalSid,
        worktreePath,
        wasReplying,
        attempts,
        maxRetries,
        createdAt,
        now,
        lastAttemptAt,
      );

    return this.getByConversationKey(input.conversationKey)!;
  }

  /** Marks an active/resuming turn as having entered `replying` (streaming visible text) state. */
  public markReplying(conversationKey: string, turnId?: string | null): void {
    const now = Date.now();
    if (turnId) {
      this.sqlite.db
        .query(
          `UPDATE recovery_tasks
           SET was_replying = 1, updated_at = ?
           WHERE conversation_key = ?
             AND status IN ('active', 'resuming')
             AND (turn_id IS NULL OR turn_id = ?)`,
        )
        .run(now, conversationKey, turnId);
    } else {
      this.sqlite.db
        .query(
          `UPDATE recovery_tasks
           SET was_replying = 1, updated_at = ?
           WHERE conversation_key = ?
             AND status IN ('active', 'resuming')`,
        )
        .run(now, conversationKey);
    }
  }

  /**
   * Persists an in-flight turn interrupted by a graceful hot restart so the successor daemon can
   * resume it in place, while strictly preserving prior `attempts` / `createdAt` to prevent loops.
   */
  public markRestartPending(input: MarkRestartPendingInput): RecoveryTaskRecord {
    const now = Date.now();
    const existing = this.getByConversationKey(input.conversationKey);
    const keepActiveMeta = Boolean(
      existing &&
        (existing.status === "active" || existing.status === "resuming"),
    );
    const originalPrompt =
      keepActiveMeta && existing!.originalPrompt.trim().length > 0
        ? existing!.originalPrompt
        : input.originalPrompt;
    const externalSid = input.externalSid ?? (keepActiveMeta ? existing!.externalSid : null);
    const worktreePath = input.worktreePath ?? (keepActiveMeta ? existing!.worktreePath : null);
    const turnId = input.turnId ?? (keepActiveMeta ? existing!.turnId : null);
    const attempts = keepActiveMeta ? existing!.attempts : 0;
    const maxRetries = keepActiveMeta
      ? existing!.maxRetries
      : Math.max(1, input.maxRetries ?? DEFAULT_RECOVERY_MAX_RETRIES);
    const createdAt = keepActiveMeta ? existing!.createdAt : now;
    const lastAttemptAt = keepActiveMeta ? existing!.lastAttemptAt : null;
    const wasReplying = (keepActiveMeta && existing!.wasReplying) || input.wasReplying ? 1 : 0;

    this.sqlite.db
      .query(
        `INSERT INTO recovery_tasks (
           conversation_key, channel, project_id, sub_agent_id, turn_id,
           original_prompt, external_sid, worktree_path,
           reason, status, error_reason, was_replying, attempts, max_retries,
           created_at, updated_at, last_attempt_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'restart_pending', 'active', NULL, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (conversation_key) DO UPDATE SET
           channel = excluded.channel,
           project_id = excluded.project_id,
           sub_agent_id = excluded.sub_agent_id,
           turn_id = excluded.turn_id,
           original_prompt = excluded.original_prompt,
           external_sid = excluded.external_sid,
           worktree_path = excluded.worktree_path,
           reason = 'restart_pending',
           status = 'active',
           error_reason = NULL,
           was_replying = excluded.was_replying,
           attempts = excluded.attempts,
           max_retries = excluded.max_retries,
           created_at = excluded.created_at,
           updated_at = excluded.updated_at,
           last_attempt_at = excluded.last_attempt_at`,
      )
      .run(
        input.conversationKey,
        input.channel,
        input.projectId,
        input.subAgentId,
        turnId,
        originalPrompt,
        externalSid,
        worktreePath,
        wasReplying,
        attempts,
        maxRetries,
        createdAt,
        now,
        lastAttemptAt,
      );

    return this.getByConversationKey(input.conversationKey)!;
  }

  /** Updates the persisted external session ID mid-turn as soon as the CLI emits one. */
  public updateExternalSid(conversationKey: string, externalSid: string): void {
    if (!externalSid) return;
    this.sqlite.db
      .query(
        `UPDATE recovery_tasks
         SET external_sid = ?, updated_at = ?
         WHERE conversation_key = ? AND status IN ('active', 'waiting_network', 'resuming')`,
      )
      .run(externalSid, Date.now(), conversationKey);
  }

  /** Persists a session suspended due to upstream network disconnect. */
  public markWaitingNetwork(input: MarkWaitingNetworkInput): RecoveryTaskRecord {
    const now = Date.now();
    const existing = this.getByConversationKey(input.conversationKey);
    const keepExistingPrompt = Boolean(
      existing &&
        existing.originalPrompt.trim().length > 0 &&
        (existing.status === "active" || existing.status === "waiting_network" || existing.status === "resuming"),
    );
    const originalPrompt = keepExistingPrompt ? existing!.originalPrompt : input.originalPrompt;
    const externalSid = input.externalSid ?? existing?.externalSid ?? null;
    const worktreePath = input.worktreePath ?? existing?.worktreePath ?? null;
    const createdAt = existing && keepExistingPrompt ? existing.createdAt : now;
    const lastAttemptAt = existing?.lastAttemptAt ?? null;

    this.sqlite.db
      .query(
        `INSERT INTO recovery_tasks (
           conversation_key, channel, project_id, sub_agent_id, turn_id,
           original_prompt, external_sid, worktree_path,
           reason, status, error_reason, attempts, max_retries,
           created_at, updated_at, last_attempt_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'network_disconnect', 'waiting_network', ?, ?, ?, ?, ?, ?)
         ON CONFLICT (conversation_key) DO UPDATE SET
           channel = excluded.channel,
           project_id = excluded.project_id,
           sub_agent_id = excluded.sub_agent_id,
           turn_id = COALESCE(excluded.turn_id, recovery_tasks.turn_id),
           original_prompt = excluded.original_prompt,
           external_sid = excluded.external_sid,
           worktree_path = excluded.worktree_path,
           reason = 'network_disconnect',
           status = 'waiting_network',
           error_reason = excluded.error_reason,
           attempts = excluded.attempts,
           max_retries = excluded.max_retries,
           created_at = excluded.created_at,
           updated_at = excluded.updated_at,
           last_attempt_at = excluded.last_attempt_at`,
      )
      .run(
        input.conversationKey,
        input.channel,
        input.projectId,
        input.subAgentId,
        input.turnId ?? null,
        originalPrompt,
        externalSid,
        worktreePath,
        input.errorReason,
        input.attempts,
        Math.max(1, input.maxRetries),
        createdAt,
        now,
        lastAttemptAt,
      );

    return this.getByConversationKey(input.conversationKey)!;
  }

  public markResuming(conversationKey: string, nextAttempts: number, now = Date.now()): void {
    this.sqlite.db
      .query(
        `UPDATE recovery_tasks
         SET status = 'resuming', attempts = ?, last_attempt_at = ?, updated_at = ?
         WHERE conversation_key = ?`,
      )
      .run(nextAttempts, now, now, conversationKey);
  }

  /** Marks a recovery record completed; if `turnId` is passed, only updates if it matches the active turn. */
  public markCompleted(conversationKey: string, turnId?: string | null): void {
    const now = Date.now();
    if (turnId) {
      this.sqlite.db
        .query(
          `UPDATE recovery_tasks
           SET status = 'completed', updated_at = ?
           WHERE conversation_key = ? AND (turn_id IS NULL OR turn_id = ?)`,
        )
        .run(now, conversationKey, turnId);
    } else {
      this.sqlite.db
        .query(
          `UPDATE recovery_tasks
           SET status = 'completed', updated_at = ?
           WHERE conversation_key = ?`,
        )
        .run(now, conversationKey);
    }
  }

  /**
   * Marks a conversation explicitly stopped/cancelled by the user (or archived/discarded).
   * If no row exists yet, inserts a cancelled sentinel so fallback crash recovery never resurrects it.
   */
  public markCancelled(
    conversationKey: string,
    opts?: {
      turnId?: string | null;
      channel?: RecoveryChannel;
      projectId?: string | null;
      subAgentId?: string | null;
    },
  ): void {
    const now = Date.now();
    if (opts?.turnId) {
      this.sqlite.db
        .query(
          `UPDATE recovery_tasks
           SET status = 'cancelled', updated_at = ?
           WHERE conversation_key = ? AND (turn_id IS NULL OR turn_id = ?)`,
        )
        .run(now, conversationKey, opts.turnId);
      return;
    }
    const res = this.sqlite.db
      .query(
        `UPDATE recovery_tasks
         SET status = 'cancelled', updated_at = ?
         WHERE conversation_key = ?`,
      )
      .run(now, conversationKey);
    if (res.changes === 0 && opts?.channel) {
      this.sqlite.db
        .query(
          `INSERT INTO recovery_tasks (
             conversation_key, channel, project_id, sub_agent_id, turn_id,
             original_prompt, external_sid, worktree_path,
             reason, status, error_reason, attempts, max_retries,
             created_at, updated_at, last_attempt_at
           ) VALUES (?, ?, ?, ?, NULL, '', NULL, NULL, 'running', 'cancelled', 'user_stopped', 0, ?, ?, ?, NULL)`,
        )
        .run(
          conversationKey,
          opts.channel,
          opts.projectId ?? null,
          opts.subAgentId ?? null,
          DEFAULT_RECOVERY_MAX_RETRIES,
          now,
          now,
        );
    }
  }

  /** Cancels only suspended network-recovery rows without disturbing an actively running turn. */
  public cancelWaitingNetwork(conversationKey: string): void {
    this.sqlite.db
      .query(
        `UPDATE recovery_tasks
         SET status = 'cancelled', updated_at = ?
         WHERE conversation_key = ? AND status IN ('waiting_network', 'resuming')`,
      )
      .run(Date.now(), conversationKey);
  }

  public markExhausted(conversationKey: string, errorReason?: string | null): void {
    this.sqlite.db
      .query(
        `UPDATE recovery_tasks
         SET status = 'exhausted', error_reason = COALESCE(?, error_reason), updated_at = ?
         WHERE conversation_key = ?`,
      )
      .run(errorReason ?? null, Date.now(), conversationKey);
  }

  public markFailed(conversationKey: string, errorReason?: string | null, turnId?: string | null): void {
    const now = Date.now();
    if (turnId) {
      this.sqlite.db
        .query(
          `UPDATE recovery_tasks
           SET status = 'failed', error_reason = COALESCE(?, error_reason), updated_at = ?
           WHERE conversation_key = ? AND (turn_id IS NULL OR turn_id = ?)`,
        )
        .run(errorReason ?? null, now, conversationKey, turnId);
    } else {
      this.sqlite.db
        .query(
          `UPDATE recovery_tasks
           SET status = 'failed', error_reason = COALESCE(?, error_reason), updated_at = ?
           WHERE conversation_key = ?`,
        )
        .run(errorReason ?? null, now, conversationKey);
    }
  }
}
