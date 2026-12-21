/**
 * Startup Recovery Coordinator.
 *
 * Runs asynchronously right after `AnnaDaemon.start()` finishes HTTP/WS/MCP initialization:
 *  1. Collects interrupted sessions from the persistent `recovery_tasks` ledger plus any legacy
 *     crash-reconciled `running` turns / sub-agents (never resurrecting user-stopped tasks).
 *  2. Enforces safety guards: `autoResumeOnRestart` toggle, CircuitBreaker, stale age threshold
 *     (default 24h), per-task max retry limit (default 3), anti-loop cooldown, and worktree
 *     existence validation (marks missing-worktree sub-agents failed cleanly without ENOENT).
 *  3. Checks connectivity via `NetworkRecoveryManager.probeConnectivity()`:
 *     - Offline → hands interrupted tasks to `NetworkRecoveryManager`'s backoff probe loop.
 *     - Online  → emits a concise system notice and dispatches in-place recovery turns preserving
 *       `externalSid` and `worktreePath` (never resetting code).
 *  4. Drains any remaining persisted `chat_queue` messages so queues never stall after restarts.
 *  5. (C-028, independent of `autoResumeOnRestart`) Auto-resumes Workers interrupted by the restart
 *     (`waiting` + `interruptedAt`, unfinished checklist) in place with a ≤ 2 consecutive-resume valve.
 *  6. (C-237, first-class parity with Workers) Auto-resumes ANNA global orchestrator turns interrupted
 *     by restart (including mid-reply / hot-restart / crash) or drains unconsumed `anna:global` queued
 *     messages, preserving `externalSid`, with a default 1-attempt anti-loop cap, strictly respecting
 *     `settled` (`completed`), `manual_stop` (`cancelled`), and explicit `autoResumeOnRestart: false`.
 */
import { existsSync } from "node:fs";
import type { EventJournal } from "../db/event-journal.ts";
import type { Repositories } from "../db/repos/index.ts";
import {
  DEFAULT_RECOVERY_MAX_RETRIES,
  type RecoveryTaskRecord,
} from "../db/repos/recovery.repo.ts";
import type { AnnaSqlite, CrashReconcileSnapshot } from "../db/sqlite.ts";
import type { DiffService } from "../worktree/diff-service.ts";
import { conversationKeyFor, type QueueTarget } from "./chat-queue.ts";
import type { CircuitBreaker } from "./circuit-breaker.ts";
import type { CommandBus } from "./command-bus.ts";
import type { NetworkRecoveryManager } from "./network-recovery.ts";
import type { TaskCardService } from "./task-card-service.ts";
import { hasActiveUnfinishedChecklist } from "./task-checklist.ts";

export interface StartupRecoveryOptions {
  /** Override `settings.autoResumeOnRestart` (mainly for tests). */
  enabled?: boolean;
  /** Maximum automatic recovery attempts per task before circuit-breaking (default: 3). */
  maxRetries?: number;
  /** Records older than this threshold are skipped with a gentle notice (default: 24h). */
  staleThresholdMs?: number;
  /** Minimum cooldown delay (ms) applied before re-attempting a task with attempts >= 1 (default: 1500ms). */
  cooldownMs?: number;
  /**
   * C-028: auto in-place resume of Workers interrupted by a daemon restart (independent of
   * `autoResumeOnRestart`, which keeps governing the ANNA global channel). Default: true.
   */
  autoResumeWorkers?: boolean;
  /** C-028 safety valve: max consecutive restart auto-resumes per Worker round (default & ceiling: 2). */
  maxConsecutiveWorkerResumes?: number;
  /**
   * C-237: auto in-place recovery of interrupted ANNA global orchestrator turns (and pending
   * `anna:global` queue) on daemon restart, with first-class parity with Workers.
   * Defaults to `true` unless the user explicitly persisted `autoResumeOnRestart: false`.
   */
  autoResumeAnna?: boolean;
  /** C-237 safety valve: max automatic restart recoveries per interrupted ANNA turn (default: 1). */
  maxAnnaAutoResumes?: number;
}

export interface StartupRecoveryReport {
  skippedReason?: "disabled" | "breaker_active" | "stopped";
  /** Sub-agent ids auto-resumed in place by the C-028 interrupted-Worker phase. */
  autoResumedWorkers: string[];
  /** Sub-agent ids whose consecutive restart auto-resume streak hit the safety valve (left `waiting`). */
  workerResumeCapped: string[];
  /** True when the C-237 phase auto-resumed an interrupted ANNA turn or drained pending ANNA queue. */
  autoResumedAnna: boolean;
  /** True when an interrupted ANNA turn hit the max-1 auto-recovery safety valve on this boot. */
  annaResumeCapped: boolean;
  /** True when unconsumed persisted `anna:global` chat_queue items were drained on boot. */
  annaDrainedQueue: boolean;
  resumed: string[];
  deferredToNetwork: string[];
  exhausted: string[];
  skippedStale: string[];
  failedMissingWorktree: string[];
  drainedQueues: number;
  reconciledZombieTurns: number;
  notifiedOrphanReviews: string[];
}

export interface StartupRecoveryDeps {
  sqlite: AnnaSqlite;
  repos: Repositories;
  journal: EventJournal;
  breaker: CircuitBreaker;
  diffService: DiffService;
  networkRecovery: NetworkRecoveryManager;
  commandBus: CommandBus;
  taskCardService?: TaskCardService;
  crashSnapshot: CrashReconcileSnapshot;
  options?: StartupRecoveryOptions;
  /**
   * In-place resume of an interrupted Worker (`LifecycleService.resumeInterruptedWorker` with
   * `restartAutoResume: true`): original CLI session, `C-xxx` round card and worktree, never a new card.
   */
  resumeInterruptedWorker?: (subAgentId: string) => void;
}

const DEFAULT_STALE_THRESHOLD_MS = 24 * 60 * 60 * 1000;
const DEFAULT_COOLDOWN_MS = 1_500;
/** C-028 safety valve: max consecutive daemon-restart auto-resumes per Worker round. */
export const DEFAULT_MAX_CONSECUTIVE_WORKER_RESTART_RESUMES = 2;
/** C-237 safety valve: max automatic restart recoveries per interrupted ANNA orchestrator turn. */
export const DEFAULT_MAX_ANNA_STARTUP_RECOVERIES = 1;

export const RESTART_RECOVERY_PREAMBLE = "[ANNA Restart Recovery]";
export const STARTUP_RECOVERY_PREAMBLE = "[ANNA Startup Recovery]";
const MAX_RESUME_INTENT_CHARS = 1200;

/**
 * Unwraps previously injected restart/startup-recovery preambles (`header + note + blank line + intent`)
 * so consecutive restarts never nest recovery wrappers inside the resume prompt.
 */
export function stripRestartRecoveryPreamble(prompt: string): string {
  let text = prompt.trim();
  while (
    text.startsWith(RESTART_RECOVERY_PREAMBLE) ||
    text.startsWith(STARTUP_RECOVERY_PREAMBLE)
  ) {
    const idx = text.indexOf("\n\n");
    if (idx < 0) break;
    text = text.slice(idx + 2).trim();
  }
  return text;
}

function capResumeIntent(text: string): string {
  return text.length > MAX_RESUME_INTENT_CHARS
    ? `${text.slice(0, MAX_RESUME_INTENT_CHARS).trimEnd()}…`
    : text;
}

/**
 * In-place continuation prompt for a Worker interrupted by a daemon restart (hot restart, crash or
 * process exit). Reuses the original CLI session / round card / worktree; never resets code.
 */
export function buildInterruptedWorkerResumePrompt(savedPrompt: string | null | undefined): string {
  const intent = savedPrompt ? stripRestartRecoveryPreamble(savedPrompt) : "";
  if (!intent) return "请从当前状态继续完成剩余开发任务，完成后调用 anna_submit_handoff。";
  return [
    `${RESTART_RECOVERY_PREAMBLE} 上一轮执行因 Daemon 重启（热重启或进程退出）被中断，现服务已就绪。`,
    "你的原会话上下文、当前 C-xxx 轮次卡与 worktree/代码改动均已完整保留（未重置任何代码）。继续前请先核对 git status、工作区文件与当前 checklist 进展，严禁盲目重复执行非幂等的写入、覆盖或提交操作；确认现状后从中断处继续完成剩余任务，完成后调用 anna_submit_handoff：",
    "",
    capResumeIntent(intent),
  ].join("\n");
}

/**
 * Builds the concise in-place continuation prompt sent to the ANNA global orchestrator when
 * recovering an interrupted turn after daemon restart (preserving `externalSid` context).
 */
export function buildAnnaStartupRecoveryPrompt(
  task: Pick<RecoveryTaskRecord, "originalPrompt" | "reason"> & { wasReplying?: boolean },
): string {
  const excerpt = stripRestartRecoveryPreamble(task.originalPrompt);
  const cappedIntent = capResumeIntent(excerpt);
  const causeText =
    task.reason === "network_disconnect"
      ? "上一轮主控回复因网络中断及服务重启未能完成，现服务与网络均已恢复。"
      : task.wasReplying
        ? "上一轮主控正在回复中途因 Daemon 重启被中断，原回复未完成落盘，现服务已自动恢复。"
        : "上一轮主控处理因 Daemon 重启被中断，现服务已自动恢复。";
  const locationNote =
    "你的原会话上下文（externalSid）已完整保留。继续前请先核对当前项目与 Worker 实时状态，严禁重复派发或执行非幂等操作；确认现状后直接接着完成并回复上一轮未完成的请求：";
  return [
    `${STARTUP_RECOVERY_PREAMBLE} ${causeText}`,
    locationNote,
    "",
    cappedIntent,
  ].join("\n");
}

/** Builds the concise in-place continuation prompt sent on daemon restart recovery. */
export function buildRestartResumePrompt(
  task: Pick<RecoveryTaskRecord, "originalPrompt" | "channel" | "reason"> & { wasReplying?: boolean },
): string {
  if (task.channel === "anna") {
    return buildAnnaStartupRecoveryPrompt(task);
  }
  const excerpt = stripRestartRecoveryPreamble(task.originalPrompt);
  const cappedIntent = capResumeIntent(excerpt);
  const causeText =
    task.reason === "network_disconnect"
      ? "上一轮执行因网络中断及服务重启意外中止，现服务与网络均已恢复。"
      : "上一轮执行因服务重启或进程中断未能完成，现服务已自动恢复。";
  const locationNote =
    "你的原会话上下文与当前 worktree/代码改动均已完整保留（未重置任何代码）。继续前请先核对 git status、工作区文件与当前 checklist 进展，严禁盲目重复执行非幂等的写入、覆盖或提交操作；确认现状后从中断处继续完成剩余任务，完成后调用 anna_submit_handoff：";
  return [
    `${RESTART_RECOVERY_PREAMBLE} ${causeText}`,
    locationNote,
    "",
    cappedIntent,
  ].join("\n");
}

export class StartupRecoveryCoordinator {
  private readonly deps: StartupRecoveryDeps;
  private readonly maxRetries: number;
  private readonly staleThresholdMs: number;
  private readonly cooldownMs: number;
  private readonly autoResumeWorkers: boolean;
  private readonly maxWorkerResumes: number;
  private readonly maxAnnaAutoResumes: number;
  private stopped = false;
  private activeRun: Promise<StartupRecoveryReport> | null = null;

  constructor(deps: StartupRecoveryDeps) {
    this.deps = deps;
    this.maxRetries = Math.max(1, deps.options?.maxRetries ?? DEFAULT_RECOVERY_MAX_RETRIES);
    this.staleThresholdMs = Math.max(1_000, deps.options?.staleThresholdMs ?? DEFAULT_STALE_THRESHOLD_MS);
    this.cooldownMs = Math.max(0, deps.options?.cooldownMs ?? DEFAULT_COOLDOWN_MS);
    this.autoResumeWorkers = deps.options?.autoResumeWorkers !== false;
    this.maxWorkerResumes = Math.min(
      DEFAULT_MAX_CONSECUTIVE_WORKER_RESTART_RESUMES,
      Math.max(1, Math.floor(deps.options?.maxConsecutiveWorkerResumes ?? DEFAULT_MAX_CONSECUTIVE_WORKER_RESTART_RESUMES)),
    );
    this.maxAnnaAutoResumes = Math.max(
      1,
      Math.floor(deps.options?.maxAnnaAutoResumes ?? DEFAULT_MAX_ANNA_STARTUP_RECOVERIES),
    );
  }

  public stop(): void {
    this.stopped = true;
  }

  public getRunPromise(): Promise<StartupRecoveryReport> | null {
    return this.activeRun;
  }

  public triggerAsync(): Promise<StartupRecoveryReport> {
    if (!this.activeRun) {
      this.activeRun = this.execute();
    }
    return this.activeRun;
  }

  private async execute(): Promise<StartupRecoveryReport> {
    const report: StartupRecoveryReport = {
      autoResumedWorkers: [],
      workerResumeCapped: [],
      autoResumedAnna: false,
      annaResumeCapped: false,
      annaDrainedQueue: false,
      resumed: [],
      deferredToNetwork: [],
      exhausted: [],
      skippedStale: [],
      failedMissingWorktree: [],
      drainedQueues: 0,
      reconciledZombieTurns: this.deps.crashSnapshot.reconciledTurns.length,
      notifiedOrphanReviews: [],
    };

    // Yield once so `AnnaDaemon.start()` returns synchronously before recovery starts.
    await Promise.resolve();
    if (this.stopped) {
      report.skippedReason = "stopped";
      return report;
    }

    const enabled =
      this.deps.options?.enabled ??
      (this.deps.repos.settings.getFullSettings().autoResumeOnRestart === true);
    // Snapshot BEFORE any normalization: `running` Workers whose last turn the user explicitly stopped.
    const userStoppedWorkerIds = this.collectUserStoppedRunningWorkerIds();
    if (!enabled) {
      this.cleanZombieRunningSubAgents();
      if (!this.stopped && !this.deps.breaker.isActive()) {
        await this.autoResumeInterruptedAnna(report);
        if (!this.stopped && !this.deps.breaker.isActive()) {
          report.notifiedOrphanReviews = this.catchUpOrphanReviews();
          this.autoResumeInterruptedWorkers(report, userStoppedWorkerIds);
        }
      }
      report.skippedReason = "disabled";
      return report;
    }
    if (this.deps.breaker.isActive()) {
      this.cleanZombieRunningSubAgents();
      report.skippedReason = "breaker_active";
      return report;
    }

    const candidates = this.collectCandidates();
    const validTasks: RecoveryTaskRecord[] = [];
    const now = Date.now();

    for (const task of candidates) {
      if (this.stopped) {
        report.skippedReason = "stopped";
        return report;
      }

      // 1. Stale record guard (> staleThresholdMs, default 24h)
      if (now - task.updatedAt > this.staleThresholdMs) {
        this.deps.repos.recovery.markFailed(task.conversationKey, "stale_expired");
        this.resetSubAgentToWaitingIfRunning(task.subAgentId);
        this.emitSystemNotice(
          task,
          "自动恢复",
          "amber",
          "检测到较早之前因服务重启中断的未完成任务（已超过自动恢复时效），已跳过自动拉起。原会话与代码进度已保留，如需继续请手动发送消息。",
        );
        report.skippedStale.push(task.conversationKey);
        continue;
      }

      // 2. Validate target existence & worktree availability
      if (task.channel === "project") {
        // Two-tier architecture: retired Tier 2 project channel recovery rows are cancelled cleanly.
        this.deps.repos.recovery.markCancelled(task.conversationKey);
        continue;
      } else if (task.channel === "sub_agent") {
        if (!task.subAgentId) {
          this.deps.repos.recovery.markCancelled(task.conversationKey);
          continue;
        }
        const sa = this.deps.repos.subAgents.getById(task.subAgentId);
        if (
          !sa ||
          sa.merged ||
          sa.takeoverActive ||
          ["ok", "archived", "discarded", "pending_gc"].includes(sa.status)
        ) {
          this.deps.repos.recovery.markCancelled(task.conversationKey);
          continue;
        }
        const proj = this.deps.repos.projects.getById(sa.projectId);
        if (!proj || proj.status === "archived") {
          this.deps.repos.recovery.markCancelled(task.conversationKey);
          this.resetSubAgentToWaitingIfRunning(sa.id);
          continue;
        }
        if (!sa.worktreePath || !existsSync(sa.worktreePath)) {
          this.deps.repos.recovery.markFailed(task.conversationKey, "worktree_missing");
          const failed = this.deps.repos.subAgents.update(sa.id, { status: "failed" })!;
          this.deps.journal.append({
            type: "subagent.updated",
            projectId: failed.projectId,
            subAgentId: failed.id,
            payload: { subAgent: failed },
          });
          this.emitSystemNotice(
            task,
            "自动恢复",
            "red",
            `检测到服务重启，但子代理 ${sa.code} 的工作目录已不存在（${sa.worktreePath}），无法自动恢复，已标记为失败。`,
          );
          report.failedMissingWorktree.push(task.conversationKey);
          continue;
        }
      }

      // 3. Anti-restart-loop circuit breaker (max retries per task; Workers capped at the C-028 valve)
      const channelCap =
        task.channel === "sub_agent"
          ? this.maxWorkerResumes
          : task.channel === "anna" && this.deps.options?.maxAnnaAutoResumes !== undefined
            ? this.maxAnnaAutoResumes
            : this.maxRetries;
      const effectiveMax = Math.max(1, Math.min(task.maxRetries, this.maxRetries, channelCap));
      if (task.attempts >= effectiveMax) {
        this.deps.repos.recovery.markExhausted(task.conversationKey, "max_retries_exceeded");
        this.resetSubAgentToWaitingIfRunning(task.subAgentId);
        this.emitSystemNotice(
          task,
          "自动恢复",
          "amber",
          `检测到服务重启，但该任务已达到自动恢复上限（${task.attempts}/${effectiveMax} 次），为防止循环重启已停止自动续跑。原会话与代码进度已完整保留，请手动发送消息继续。`,
        );
        if (task.channel === "anna") {
          report.annaResumeCapped = true;
        }
        report.exhausted.push(task.conversationKey);
        continue;
      }

      validTasks.push({ ...task, maxRetries: effectiveMax });
    }

    // Step 2.5: One-time catch-up for `review` Workers whose Auto-Wake was never delivered before restart.
    // Once delivered (`reviewNotifiedAt` recorded), a Worker is never re-notified on future restarts.
    if (!this.stopped && !this.deps.breaker.isActive()) {
      report.notifiedOrphanReviews = this.catchUpOrphanReviews();
      // Workers settled as interrupted (`waiting` + `interruptedAt`, e.g. by Strategy A hot restart) are
      // not in the ledger; resume them in place. Ledger-handled Workers are excluded to avoid double runs.
      const ledgerHandled = new Set<string>(userStoppedWorkerIds);
      for (const t of candidates) {
        if (t.subAgentId) ledgerHandled.add(t.subAgentId);
      }
      this.autoResumeInterruptedWorkers(report, ledgerHandled);
    }

    const pendingQueueConvs = Object.keys(this.deps.repos.chatQueue.listAll());
    if (validTasks.length === 0 && pendingQueueConvs.length === 0) {
      return report;
    }

    // Only probe connectivity when there are interrupted sessions to recover.
    if (validTasks.length > 0) {
      const online = await this.deps.networkRecovery.probeConnectivity();
      if (this.stopped) {
        report.skippedReason = "stopped";
        return report;
      }

      if (!online) {
        for (const task of validTasks) {
          this.resetSubAgentToWaitingIfRunning(task.subAgentId);
          const hydrated = this.deps.networkRecovery.hydratePendingSession({
            conversationKey: task.conversationKey,
            channel: task.channel,
            projectId: task.projectId,
            subAgentId: task.subAgentId,
            externalSid: task.externalSid,
            worktreePath: task.worktreePath,
            originalPrompt: task.originalPrompt,
            errorReason: task.errorReason ?? "网络未就绪",
            attempts: task.attempts,
            maxRetries: task.maxRetries,
            interruptedAt: task.createdAt,
            notify: task.status !== "waiting_network",
          });
          if (hydrated.scheduled) {
            report.deferredToNetwork.push(task.conversationKey);
          } else if (hydrated.exhausted) {
            report.exhausted.push(task.conversationKey);
          }
        }
        return report;
      }

      // Online: dispatch every valid interrupted session in-place!
      for (const task of validTasks) {
        if (this.stopped || this.deps.breaker.isActive()) break;

        if (task.attempts >= 1 && this.cooldownMs > 0) {
          const elapsed = Date.now() - (task.lastAttemptAt ?? task.updatedAt);
          const waitMs = Math.max(0, this.cooldownMs - elapsed);
          if (waitMs > 0) {
            await Bun.sleep(waitMs);
            if (this.stopped || this.deps.breaker.isActive()) break;
          }
        }

        const nextAttempts = task.attempts + 1;
        this.deps.repos.recovery.markResuming(task.conversationKey, nextAttempts);
        this.deps.networkRecovery.setAttemptCount(task.conversationKey, nextAttempts);

        const isNetTask = task.reason === "network_disconnect";
        const noticeText = isNetTask
          ? `服务已重启且网络已恢复，已自动原地续跑未完成任务（第 ${nextAttempts}/${task.maxRetries} 次，保留原会话与代码进度）。`
          : `检测到服务重启，已自动原地恢复未完成任务（第 ${nextAttempts}/${task.maxRetries} 次，保留原会话与代码进度）。`;
        this.emitSystemNotice(task, isNetTask ? "网络恢复" : "自动恢复", "green", noticeText);

        const target: QueueTarget = {
          conversationKey: task.conversationKey,
          channel: task.channel,
          projectId: task.projectId,
          subAgentId: task.subAgentId,
        };
        const resumePrompt = buildRestartResumePrompt(task);
        this.deps.commandBus.dispatchRecoveryTurn(
          target,
          resumePrompt,
          isNetTask ? "network_recovery" : "restart_recovery",
        );
        if (task.channel === "anna") {
          report.autoResumedAnna = true;
        }
        report.resumed.push(task.conversationKey);
      }
    }

    // Step C: Drain any remaining persisted chat_queue items for idle conversations.
    if (!this.stopped && !this.deps.breaker.isActive()) {
      report.drainedQueues = this.deps.commandBus.drainAllIdleQueues();
    }

    return report;
  }

  /**
   * Merges explicit `recovery_tasks` rows with fallback crash-reconciled running turns/sub-agents
   * (for legacy DBs or crashes before a ledger row was written), strictly honoring user cancellations.
   */
  private collectCandidates(): RecoveryTaskRecord[] {
    const byKey = new Map<string, RecoveryTaskRecord>();
    for (const row of this.deps.repos.recovery.listRecoverable()) {
      byKey.set(row.conversationKey, row);
    }

    const shouldSkipFallback = (convKey: string, sourceTs: number): boolean => {
      const existing = this.deps.repos.recovery.getByConversationKey(convKey);
      if (!existing) return false;
      if (existing.status === "cancelled") return true;
      if (
        ["completed", "exhausted", "failed"].includes(existing.status) &&
        existing.updatedAt >= sourceTs
      ) {
        return true;
      }
      return false;
    };

    // A. Fallback for sub-agents left in `running` state
    const runningSubIds = new Set<string>(this.deps.crashSnapshot.runningSubAgentIds);
    for (const sa of this.deps.repos.subAgents.listByStatus(["running"])) {
      runningSubIds.add(sa.id);
    }
    for (const turn of this.deps.crashSnapshot.reconciledTurns) {
      if (turn.scopeKind === "subagent" && turn.scopeId) {
        runningSubIds.add(turn.scopeId);
      }
    }
    for (const subAgentId of runningSubIds) {
      const sa = this.deps.repos.subAgents.getById(subAgentId);
      if (!sa || sa.merged || ["ok", "archived", "discarded", "pending_gc"].includes(sa.status)) {
        continue;
      }
      const convKey = conversationKeyFor("sub_agent", sa.projectId, sa.id);
      if (byKey.has(convKey)) continue;
      if (shouldSkipFallback(convKey, sa.updatedAt)) {
        this.resetSubAgentToWaitingIfRunning(sa.id);
        continue;
      }
      const rec = this.deps.repos.recovery.recordTurnStart({
        conversationKey: convKey,
        channel: "sub_agent",
        projectId: sa.projectId,
        subAgentId: sa.id,
        turnId: null,
        originalPrompt: sa.taskSpecMd || sa.taskTitle,
        externalSid: sa.externalSid,
        worktreePath: sa.worktreePath,
        maxRetries: this.maxRetries,
      });
      byKey.set(convKey, rec);
    }

    // B1. Retired Tier 2 project captains are no longer recovered in two-tier mode.

    // B2. Fallback for global ANNA left running
    const annaTurn = this.deps.crashSnapshot.reconciledTurns.find((t) => t.scopeKind === "anna");
    if ((this.deps.crashSnapshot.annaWasRunning || annaTurn) && !byKey.has("anna:global")) {
      const state = this.deps.repos.settings.get();
      if (!shouldSkipFallback("anna:global", annaTurn?.startedAt ?? state.updatedAt)) {
        const recent = this.deps.repos.messages.listHistory({
          channel: "anna",
          limit: 12,
        }).messages;
        const lastUserMsg = [...recent]
          .reverse()
          .find((m) => m.senderKind === "human" && m.contentMd.trim());
        const rec = this.deps.repos.recovery.recordTurnStart({
          conversationKey: "anna:global",
          channel: "anna",
          projectId: null,
          subAgentId: null,
          turnId: null,
          originalPrompt: lastUserMsg?.contentMd ?? "继续完成服务重启前未完成的全局总控任务",
          externalSid: state.annaExternalSid,
          worktreePath: null,
          maxRetries: this.maxRetries,
        });
        byKey.set("anna:global", rec);
      }
    }

    return Array.from(byKey.values());
  }

  /**
   * C-237: First-class ANNA orchestrator startup recovery check.
   * Enabled by default (parity with C-028 Workers), unless explicitly disabled via
   * `startupRecoveryOptions.autoResumeAnna === false`, `startupRecoveryOptions.enabled === false`,
   * or persisted user setting `autoResumeOnRestart === false`.
   */
  private shouldAutoResumeAnna(): boolean {
    if (this.deps.options?.autoResumeAnna !== undefined) {
      return this.deps.options.autoResumeAnna;
    }
    if (this.deps.options?.enabled === false) {
      return false;
    }
    if (this.deps.repos.settings.isAutoResumeExplicitlyDisabled()) {
      return false;
    }
    return true;
  }

  /**
   * Detects an interrupted ANNA global orchestrator turn from the persistent `recovery_tasks` ledger
   * (or fallback crash-reconciled running turn), strictly honoring `settled` (`completed`) and
   * `manual_stop` (`cancelled`) states.
   */
  private collectAnnaInterruptedCandidate(): RecoveryTaskRecord | null {
    const existing = this.deps.repos.recovery.getByConversationKey("anna:global");
    const annaTurn = this.deps.crashSnapshot.reconciledTurns.find((t) => t.scopeKind === "anna");

    if (existing) {
      if (existing.status === "cancelled" || existing.status === "exhausted" || existing.status === "failed") {
        return null;
      }
      if (
        existing.status === "active" ||
        existing.status === "resuming" ||
        existing.status === "waiting_network"
      ) {
        return existing;
      }
      // `completed` (settled): never resurrect unless a strictly newer turn crashed after settlement.
      if (!annaTurn || annaTurn.startedAt <= existing.updatedAt) {
        return null;
      }
    }

    if (!this.deps.crashSnapshot.annaWasRunning && !annaTurn) {
      return null;
    }

    const recent = this.deps.repos.messages.listHistory({
      channel: "anna",
      limit: 12,
    }).messages;
    const latestNonSystem = [...recent]
      .reverse()
      .find((m) => m.senderKind === "human" || m.senderKind === "anna");
    if (
      latestNonSystem &&
      latestNonSystem.senderKind === "anna" &&
      annaTurn &&
      latestNonSystem.createdAt >= annaTurn.startedAt
    ) {
      return null;
    }

    const lastUserMsg = [...recent]
      .reverse()
      .find((m) => m.senderKind === "human" && m.contentMd.trim().length > 0);
    const state = this.deps.repos.settings.get();
    return this.deps.repos.recovery.recordTurnStart({
      conversationKey: "anna:global",
      channel: "anna",
      projectId: null,
      subAgentId: null,
      turnId: annaTurn?.turnId ?? null,
      originalPrompt: lastUserMsg?.contentMd ?? "继续完成服务重启前未完成的全局总控任务",
      externalSid: state.annaExternalSid,
      worktreePath: null,
      maxRetries: this.maxAnnaAutoResumes,
    });
  }

  /**
   * C-237: First-class auto in-place recovery of interrupted ANNA global orchestrator turns (and
   * unconsumed `anna:global` queued user messages) on daemon restart.
   *
   * Safety guards:
   * - Strictly skips `completed` (`settled`) and `cancelled` (`manual_stop`) turns.
   * - Enforces max `maxAnnaAutoResumes` (default 1) automatic recovery attempt per interrupted turn
   *   to prevent restart loops; emits at most one amber warning when capped.
   * - Preserves full `externalSid` session context and attaches concise `[ANNA Startup Recovery]` context.
   */
  private async autoResumeInterruptedAnna(report: StartupRecoveryReport): Promise<void> {
    if (!this.shouldAutoResumeAnna() || this.stopped || this.deps.breaker.isActive()) return;
    if (this.deps.commandBus.isConversationBusy("anna:global")) return;

    const task = this.collectAnnaInterruptedCandidate();
    const now = Date.now();
    if (task) {
      // 1. Stale record guard (> staleThresholdMs, default 24h)
      if (now - task.updatedAt > this.staleThresholdMs) {
        this.deps.repos.recovery.markFailed("anna:global", "stale_expired");
        this.emitSystemNotice(
          task,
          "自动恢复",
          "amber",
          "检测到较早之前因服务重启中断的主控未完成任务（已超过自动恢复时效），已跳过自动拉起。原会话上下文已保留，如需继续请手动发送消息。",
        );
        report.skippedStale.push("anna:global");
        return;
      }

      // 2. Single-recovery anti-loop guard (default max 1 attempt per interrupted turn)
      const effectiveMax = Math.max(1, Math.min(task.maxRetries, this.maxAnnaAutoResumes));
      if (task.attempts >= effectiveMax) {
        this.deps.repos.recovery.markExhausted("anna:global", "max_retries_exceeded");
        this.emitSystemNotice(
          task,
          "自动恢复",
          "amber",
          `检测到服务重启，但主控该中断回合已达到自动恢复上限（${task.attempts}/${effectiveMax} 次），为防止循环重启已停止自动续跑。原会话上下文已完整保留，请手动发送消息继续。`,
        );
        report.annaResumeCapped = true;
        report.exhausted.push("anna:global");
        return;
      }

      // 3. Network-disconnected turns still verify connectivity before dispatching
      const isNetTask = task.reason === "network_disconnect" || task.status === "waiting_network";
      if (isNetTask) {
        const online = await this.deps.networkRecovery.probeConnectivity();
        if (this.stopped || this.deps.breaker.isActive()) return;
        if (!online) {
          const hydrated = this.deps.networkRecovery.hydratePendingSession({
            conversationKey: "anna:global",
            channel: "anna",
            projectId: null,
            subAgentId: null,
            externalSid: task.externalSid,
            worktreePath: null,
            originalPrompt: task.originalPrompt,
            errorReason: task.errorReason ?? "网络未就绪",
            attempts: task.attempts,
            maxRetries: effectiveMax,
            interruptedAt: task.createdAt,
            notify: task.status !== "waiting_network",
          });
          if (hydrated.scheduled) {
            report.deferredToNetwork.push("anna:global");
          } else if (hydrated.exhausted) {
            report.annaResumeCapped = true;
            report.exhausted.push("anna:global");
          }
          return;
        }
      }

      // 4. Cooldown guard when a custom maxAnnaAutoResumes > 1 re-attempts
      if (task.attempts >= 1 && this.cooldownMs > 0) {
        const elapsed = Date.now() - (task.lastAttemptAt ?? task.updatedAt);
        const waitMs = Math.max(0, this.cooldownMs - elapsed);
        if (waitMs > 0) {
          await Bun.sleep(waitMs);
          if (this.stopped || this.deps.breaker.isActive()) return;
        }
      }

      const nextAttempts = task.attempts + 1;
      this.deps.repos.recovery.markResuming("anna:global", nextAttempts);
      this.deps.networkRecovery.setAttemptCount("anna:global", nextAttempts);

      const noticeText = isNetTask
        ? `服务已重启且网络已恢复，已自动原地续跑主控未完成请求（第 ${nextAttempts}/${effectiveMax} 次，保留原会话上下文）。`
        : task.wasReplying
          ? `检测到服务重启，主控回复中途被中断，已自动原地续跑未完成请求（第 ${nextAttempts}/${effectiveMax} 次，保留原会话上下文）。`
          : `检测到服务重启，已自动原地恢复主控未完成请求（第 ${nextAttempts}/${effectiveMax} 次，保留原会话上下文）。`;
      this.emitSystemNotice(task, isNetTask ? "网络恢复" : "自动恢复", "green", noticeText);

      const target: QueueTarget = {
        conversationKey: "anna:global",
        channel: "anna",
        projectId: null,
        subAgentId: null,
      };
      this.deps.commandBus.dispatchRecoveryTurn(
        target,
        buildAnnaStartupRecoveryPrompt(task),
        isNetTask ? "network_recovery" : "restart_recovery",
      );
      report.autoResumedAnna = true;
      report.resumed.push("anna:global");
      return;
    }

    // 5. No in-flight interrupted turn, but persisted unconsumed messages remain in `anna:global` chat_queue
    if (this.deps.repos.chatQueue.count("anna:global") > 0) {
      if (this.deps.commandBus.drainIdleQueue("anna:global")) {
        report.annaDrainedQueue = true;
        report.autoResumedAnna = true;
        report.drainedQueues += 1;
      }
    }
  }

  /**
   * `running` Workers whose ledger row is `cancelled` were explicitly stopped by the user (or their turn
   * was otherwise deliberately cut) right before the daemon went down → never auto-resume them.
   */
  private collectUserStoppedRunningWorkerIds(): Set<string> {
    const ids = new Set<string>();
    for (const sa of this.deps.repos.subAgents.listByStatus(["running"])) {
      const rec = this.deps.repos.recovery.getByConversationKey(
        conversationKeyFor("sub_agent", sa.projectId, sa.id),
      );
      if (rec?.status === "cancelled") ids.add(sa.id);
    }
    return ids;
  }

  /**
   * C-028: auto in-place resume of Workers interrupted by the daemon restart.
   *
   * Eligible = `waiting` + `interruptedAt` (set only by restart interruption: Strategy A hot restart or the
   * boot-time zombie `running` settlement; never by user pause/stop, review, failed or plain idle), not
   * merged/archived/taken-over/release-bound, interrupted within the stale window, with an unfinished
   * unarchived checklist, a live project and an existing worktree.
   *
   * Safety valve: at most `maxWorkerResumes` (≤ 2) consecutive auto-resumes per round (`C-xxx` card id).
   * The streak is reset by a cleanly finished turn or a manual resume; once exceeded, the Worker stays
   * `waiting` (still 1-click resumable) with a single explicit amber warning.
   */
  private autoResumeInterruptedWorkers(report: StartupRecoveryReport, exclude: ReadonlySet<string>): void {
    if (!this.autoResumeWorkers || !this.deps.resumeInterruptedWorker) return;
    const now = Date.now();
    for (const sa of this.deps.repos.subAgents.listByStatus(["waiting"])) {
      if (this.stopped || this.deps.breaker.isActive()) return;
      if (sa.interruptedAt == null || exclude.has(sa.id)) continue;
      if (sa.merged || sa.archivedAt != null || sa.takeoverActive || sa.activeReleaseId) continue;
      if (now - sa.interruptedAt > this.staleThresholdMs) continue;
      if (!hasActiveUnfinishedChecklist(sa.checklist)) continue;
      const proj = this.deps.repos.projects.getById(sa.projectId);
      if (!proj || proj.status === "archived") continue;
      const convKey = conversationKeyFor("sub_agent", sa.projectId, sa.id);
      if (this.deps.commandBus.isConversationBusy(convKey)) continue;
      const target = { channel: "sub_agent" as const, projectId: sa.projectId, subAgentId: sa.id };
      if (sa.worktreePath && !existsSync(sa.worktreePath)) {
        this.emitSystemNotice(
          target,
          "自动恢复",
          "amber",
          `检测到服务重启，但 ${sa.code} 的工作目录已不存在（${sa.worktreePath}），已跳过自动续跑，保持等待状态。`,
        );
        continue;
      }

      const roundKey = this.deps.repos.taskCards.findActiveBySubAgent(sa.id)?.id ?? null;
      const state = this.deps.repos.subAgents.getRestartResumeState(sa.id);
      const priorStreak = state.roundKey === roundKey ? state.streak : 0;
      if (priorStreak >= this.maxWorkerResumes) {
        // Warn exactly once per exhausted streak (`cap + 1` marks "already warned").
        if (priorStreak === this.maxWorkerResumes) {
          this.deps.repos.subAgents.setRestartResumeState(sa.id, this.maxWorkerResumes + 1, roundKey);
          console.warn(
            `[annad] restart auto-resume safety valve tripped for ${sa.code} (${sa.id}): ` +
              `${priorStreak}/${this.maxWorkerResumes} consecutive restart resumes in round ${roundKey ?? "-"}`,
          );
          this.emitSystemNotice(
            target,
            "自动恢复",
            "amber",
            `检测到服务重启，但 ${sa.code} 本轮已连续 ${priorStreak} 次因重启被自动续跑仍未完成（上限 ${this.maxWorkerResumes} 次），为防止重启死循环已停止自动续跑并保持等待状态。原会话、轮次卡与代码进度已完整保留，请检查后手动一键续跑。`,
          );
          report.workerResumeCapped.push(sa.id);
        }
        continue;
      }

      const nextStreak = priorStreak + 1;
      this.deps.repos.subAgents.setRestartResumeState(sa.id, nextStreak, roundKey);
      this.emitSystemNotice(
        target,
        "自动恢复",
        "green",
        `检测到服务重启，已自动原位续跑中断的任务（连续第 ${nextStreak}/${this.maxWorkerResumes} 次，复用原会话、轮次卡与代码进度）。`,
      );
      try {
        this.deps.resumeInterruptedWorker(sa.id);
        report.autoResumedWorkers.push(sa.id);
      } catch (err) {
        console.warn(`[annad] restart auto-resume of ${sa.code} (${sa.id}) failed:`, err);
      }
    }
  }

  private catchUpOrphanReviews(): string[] {
    const unnotifiedReviewWorkers = this.deps.repos.subAgents
      .listByStatus(["review"])
      .filter(
        (sa) =>
          !sa.merged &&
          sa.archivedAt == null &&
          !sa.takeoverActive &&
          sa.reviewNotifiedAt == null,
      );
    if (unnotifiedReviewWorkers.length === 0) return [];
    const notified = this.deps.commandBus.notifyAnnaOfOrphanReviews(unnotifiedReviewWorkers);
    return notified ? unnotifiedReviewWorkers.map((sa) => sa.id) : [];
  }

  private cleanZombieRunningSubAgents(): void {
    const now = Date.now();
    for (const sa of this.deps.repos.subAgents.listByStatus(["running"])) {
      const convKey = conversationKeyFor("sub_agent", sa.projectId, sa.id);
      if (this.deps.commandBus.isConversationBusy(convKey)) {
        continue;
      }
      this.resetSubAgentToWaitingIfRunning(sa.id, { preserveInterrupted: true, now });
    }
    // Also reconcile any stale `running` Briefing V2 task cards left behind by a crash/restart.
    for (const card of this.deps.repos.taskCards.list({ statuses: ["running"] })) {
      if (card.subAgentId) {
        const sa = this.deps.repos.subAgents.getById(card.subAgentId);
        const convKey = sa ? conversationKeyFor("sub_agent", sa.projectId, sa.id) : null;
        if (convKey && this.deps.commandBus.isConversationBusy(convKey)) {
          continue;
        }
      }
      const updated = this.deps.repos.taskCards.update(card.id, {
        status: "waiting",
        livePhase: null,
        liveSummary: null,
      });
      if (updated) {
        const enriched = this.deps.taskCardService ? this.deps.taskCardService.enrichCard(updated) : updated;
        this.deps.journal.append({
          type: "taskCard.updated",
          projectId: updated.projectId,
          ...(updated.subAgentId ? { subAgentId: updated.subAgentId } : {}),
          payload: { card: enriched },
        });
      }
    }
    this.deps.taskCardService?.reconcileZombieCardsOnBoot();
  }

  private resetSubAgentToWaitingIfRunning(
    subAgentId: string | null,
    opts?: { preserveInterrupted?: boolean; now?: number },
  ): void {
    if (!subAgentId) return;
    const sa = this.deps.repos.subAgents.getById(subAgentId);
    if (!sa || sa.status !== "running") return;
    const convKey = conversationKeyFor("sub_agent", sa.projectId, sa.id);
    const rec = opts?.preserveInterrupted ? this.deps.repos.recovery.getByConversationKey(convKey) : null;
    const existingPrompt = opts?.preserveInterrupted
      ? this.deps.repos.subAgents.getInterruptedPrompt(sa.id)
      : null;
    const waiting = this.deps.repos.subAgents.update(sa.id, {
      status: "waiting",
      pid: null,
      ...(opts?.preserveInterrupted
        ? {
            interruptedAt: sa.interruptedAt ?? opts.now ?? Date.now(),
            interruptedPrompt:
              existingPrompt ??
              (rec?.originalPrompt?.trim() || sa.taskSpecMd?.trim() || sa.taskTitle),
          }
        : {}),
    })!;
    this.deps.journal.append({
      type: "subagent.updated",
      projectId: waiting.projectId,
      subAgentId: waiting.id,
      payload: { subAgent: waiting },
    });
    const proj = this.deps.repos.projects.getById(waiting.projectId);
    if (proj && this.deps.taskCardService) {
      this.deps.taskCardService.onWorkerStatusMirror({
        project: proj,
        subAgent: waiting,
        status: "waiting",
      });
    }
  }

  private emitSystemNotice(
    task: Pick<RecoveryTaskRecord, "channel" | "projectId" | "subAgentId">,
    subtag: string,
    tone: "amber" | "green" | "red",
    contentMd: string,
  ): void {
    if (this.stopped) return;
    try {
      this.deps.sqlite.transaction(() => {
        const placeholderSeq = this.deps.journal.getLatestSeqId() + 1;
        const msg = this.deps.repos.messages.create({
          seqId: placeholderSeq,
          channel: task.channel,
          projectId: task.projectId,
          subAgentId: task.subAgentId,
          senderKind: "system",
          senderName: "SYSTEM",
          subtag,
          tone,
          contentMd,
        });
        const ev = this.deps.journal.append({
          type: "chat.message",
          ...(task.projectId ? { projectId: task.projectId } : {}),
          ...(task.subAgentId ? { subAgentId: task.subAgentId } : {}),
          payload: { message: msg },
        });
        this.deps.sqlite.db
          .query("UPDATE messages SET seq_id = ? WHERE id = ?")
          .run(ev.seqId, msg.id);
      });
    } catch {
      // Ignore late notices if SQLite closed during shutdown
    }
  }
}
