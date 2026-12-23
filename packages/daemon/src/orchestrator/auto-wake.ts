import {
  normalizeOrchestrationSettings,
  type ChatQueueItemDTO,
  type CliDriverId,
  type IsolationMode,
  type MergePolicy,
  type SubAgentDTO,
  type WorkerErrorCategory,
} from "@anna/shared";
import type { Repositories } from "../db/repos/index.ts";
import type { AnnaSqlite } from "../db/sqlite.ts";
import { recordOrchV2Probe } from "../diagnostics/orch-v2-probe.ts";
import type { JoinCoordinator } from "./join-coordinator.ts";
import { getWorkerErrorMeta } from "./worker-execution-monitor.ts";

export type WorkerAutoWakeEventKind =
  | "handoff"
  | "review_implicit"
  | "waiting"
  | "failed"
  | "blocked";

export interface WorkerStallEscalationInfo {
  silentMs: number;
  nudgeCount: number;
  maxNudges: number;
  activeProcesses: number | null;
  toolInFlight?: boolean;
}

export interface WorkerLifecycleEvent {
  subAgentId: string;
  kind: WorkerAutoWakeEventKind;
  turnId?: string | null;
  summaryMd?: string | null;
  verifyPassed?: boolean | null;
  diffStats?: { add: number; del: number };
  filesChanged?: number;
  scopeViolations?: string[];
  errorCategory?: WorkerErrorCategory | null;
  errorCode?: string | null;
  errorLabel?: string | null;
  errorMessage?: string | null;
  recoveryHint?: string | null;
  errorRecoverable?: boolean | null;
  cliDriver?: CliDriverId;
  modelId?: string | null;
  unlockedStepIds?: string[];
  /** Present when triggered by StallDetector Tier-2 escalation after exhausting auto-nudges. */
  stallInfo?: WorkerStallEscalationInfo | null;
}

export interface PendingAnnaWakeItem {
  projectId: string;
  projectName: string;
  subAgentId: string;
  cardId: string | null;
  cardCode: string | null;
  code: string;
  isolationMode: IsolationMode;
  status: string;
  branch: string;
  cliDriver: CliDriverId;
  modelId: string | null;
  kind: WorkerAutoWakeEventKind;
  add: number;
  del: number;
  filesChanged: number | null;
  verifyLabel: string;
  verifyPassed: boolean | null;
  checklistSummary: string;
  scopeViolations: string[];
  summaryExcerpt: string;
  errorCategory: WorkerErrorCategory | null;
  errorCode: string | null;
  errorLabel: string | null;
  errExcerpt: string;
  recoveryHint: string | null;
  errorRecoverable: boolean | null;
  capturedMergedCommit: string | null;
  capturedTurnId: string | null;
  capturedAt: number;
  stallInfo?: WorkerStallEscalationInfo | null;
  joinGroupId?: string | null;
  joinExpectedCount?: number | null;
  joinPolicy?: "all_settled" | "fail_fast" | null;
}

export const DEFAULT_AUTO_WAKE_DEBOUNCE_MS = 1_200;
export const DEFAULT_SIBLING_WAIT_MS = 0;
export const DEFAULT_SIBLING_MAX_WAIT_MS = 15_000;

export interface AutoWakeHost {
  sqlite: AnnaSqlite;
  repos: Repositories;
  joinCoordinator?: JoinCoordinator;
  probeEnabled?: boolean;
  isStopping: () => boolean;
  getActiveTurnId: (subAgentId: string) => string | undefined;
  enqueueAutoWakeToAnnaGlobal: (
    text: string,
    opts?: { replaceTrackedRow?: boolean; skipScheduleDrain?: boolean },
  ) => ChatQueueItemDTO;
  journalQueue: (conversationKey: string) => void;
}

/**
 * 3-Tier Worker -> ANNA Auto-Wake Coalescing Pipeline:
 * - Level 1 (Optional Per-Project Sibling Wait; default 0ms = disabled in prod)
 * - Level 2 (Cross-Project Global Micro-Debounce, default 1.2s)
 * - Level 3 (Busy-Safe Queue Atomic Upsert into `anna:global`, strictly `mode: "queue"`)
 */
export class WorkerAutoWakeCoordinator {
  private readonly host: AutoWakeHost;
  private readonly notifiedTurns = new Set<string>();
  private readonly projectSiblingBuffers = new Map<string, Map<string, PendingAnnaWakeItem>>();
  private readonly projectSiblingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly projectSiblingFirstAt = new Map<string, number>();
  private readonly pendingEvents = new Map<string, PendingAnnaWakeItem>();
  private readonly queuedItems = new Map<string, PendingAnnaWakeItem>();
  private queuedRowId: string | null = null;
  private queuedJoinGroupSummary: {
    groupId: string;
    settledCount: number;
    expectedCount: number;
    joinPolicy: "all_settled" | "fail_fast";
    triggeredFailFast: boolean;
  } | null = null;
  private readonly recentFailureFingerprints = new Map<string, number>();
  private globalTimer: ReturnType<typeof setTimeout> | null = null;
  public debounceMs: number;
  public siblingWaitMs: number;
  public siblingMaxWaitMs: number;

  constructor(
    host: AutoWakeHost,
    opts?: { debounceMs?: number; siblingWaitMs?: number; siblingMaxWaitMs?: number },
  ) {
    this.host = host;
    this.debounceMs = opts?.debounceMs ?? DEFAULT_AUTO_WAKE_DEBOUNCE_MS;
    this.siblingWaitMs = opts?.siblingWaitMs ?? DEFAULT_SIBLING_WAIT_MS;
    this.siblingMaxWaitMs = opts?.siblingMaxWaitMs ?? DEFAULT_SIBLING_MAX_WAIT_MS;
  }

  public setTimings(opts: {
    debounceMs?: number;
    siblingWaitMs?: number;
    siblingMaxWaitMs?: number;
  }): void {
    if (opts.debounceMs !== undefined) {
      this.debounceMs = Math.max(0, opts.debounceMs);
    }
    if (opts.siblingWaitMs !== undefined) {
      this.siblingWaitMs = Math.max(0, opts.siblingWaitMs);
    }
    if (opts.siblingMaxWaitMs !== undefined) {
      this.siblingMaxWaitMs = Math.max(0, opts.siblingMaxWaitMs);
    }
  }

  public hasNotifiedTurn(key: string): boolean {
    return this.notifiedTurns.has(key);
  }

  public clearTurnDedupe(subAgentId: string, turnId: string): void {
    this.notifiedTurns.delete(`${subAgentId}:${turnId}`);
    this.notifiedTurns.delete(`${subAgentId}:${turnId}:failed`);
  }

  public consumeDrainedRow(rowId: string): {
    matched: boolean;
    freshItems: PendingAnnaWakeItem[];
    renderedText?: string;
  } {
    if (this.queuedRowId === null || rowId !== this.queuedRowId) {
      return { matched: false, freshItems: [] };
    }
    const tracked = Array.from(this.queuedItems.values());
    const joinSummary = this.queuedJoinGroupSummary;
    this.queuedItems.clear();
    this.queuedRowId = null;
    this.queuedJoinGroupSummary = null;
    const freshItems = tracked.filter((entry) => this.isItemValid(entry));
    if (freshItems.length === 0) {
      return { matched: true, freshItems: [] };
    }
    return {
      matched: true,
      freshItems,
      renderedText: renderAutoWakeBatchMarkdown(freshItems, {
        hasOtherActiveWorkers: this.hasOtherActiveWorkersForItems(freshItems),
        ...(joinSummary ? { joinGroupSummary: joinSummary } : {}),
      }),
    };
  }

  /**
   * Re-enqueues still-valid items from an interrupted zero-side-effect Auto-Wake turn back into
   * the Level-3 `anna:global` queue without immediately scheduling a drain (so a pending priority-0
   * user steer runs first, and the Auto-Wake drains automatically once the user turn settles).
   */
  public requeueInterruptedItems(items: readonly PendingAnnaWakeItem[]): boolean {
    if (this.host.isStopping() || items.length === 0) return false;
    const validIncoming = items.filter((entry) => this.isItemValid(entry));
    if (validIncoming.length === 0) return false;

    const hasTrackedRow =
      this.queuedRowId !== null && this.host.repos.chatQueue.getById(this.queuedRowId) !== null;
    if (!hasTrackedRow) {
      this.queuedItems.clear();
      this.queuedRowId = null;
      this.queuedJoinGroupSummary = null;
    }

    const mergedMap = new Map<string, PendingAnnaWakeItem>();
    for (const it of validIncoming) {
      mergedMap.set(it.subAgentId, it);
    }
    for (const [saId, existing] of this.queuedItems.entries()) {
      if (this.isItemValid(existing)) {
        mergedMap.set(saId, existing);
      }
    }

    const mergedItems = Array.from(mergedMap.values());
    if (mergedItems.length === 0) return false;

    this.queuedItems.clear();
    for (const it of mergedItems) {
      this.queuedItems.set(it.subAgentId, it);
    }

    const rendered = renderAutoWakeBatchMarkdown(mergedItems, {
      hasOtherActiveWorkers: this.hasOtherActiveWorkersForItems(mergedItems),
      ...(this.queuedJoinGroupSummary ? { joinGroupSummary: this.queuedJoinGroupSummary } : {}),
    });
    const queuedItem = this.host.enqueueAutoWakeToAnnaGlobal(rendered, {
      replaceTrackedRow: hasTrackedRow,
      skipScheduleDrain: true,
    });
    this.queuedRowId = queuedItem.id;
    return true;
  }

  public clearAll(): void {
    if (this.globalTimer) {
      clearTimeout(this.globalTimer);
      this.globalTimer = null;
    }
    for (const timer of this.projectSiblingTimers.values()) {
      clearTimeout(timer);
    }
    this.projectSiblingTimers.clear();
    this.projectSiblingBuffers.clear();
    this.projectSiblingFirstAt.clear();
    this.pendingEvents.clear();
    this.queuedItems.clear();
    this.queuedRowId = null;
    this.queuedJoinGroupSummary = null;
    this.recentFailureFingerprints.clear();
  }

  public notify(evt: WorkerLifecycleEvent): boolean {
    if (this.host.isStopping()) return false;
    const sa = this.host.repos.subAgents.getById(evt.subAgentId);
    if (!sa || sa.takeoverActive || sa.bypassOrchestrator) return false;
    if (
      sa.merged ||
      sa.archivedAt != null ||
      ["archived", "discarded", "pending_gc", "ok"].includes(sa.status)
    ) {
      return false;
    }
    const project = this.host.repos.projects.getById(sa.projectId);
    if (!project) return false;

    const effectiveTurnId = evt.turnId ?? this.host.getActiveTurnId(sa.id) ?? null;
    if (
      effectiveTurnId &&
      (evt.kind === "handoff" ||
        evt.kind === "review_implicit" ||
        evt.kind === "waiting" ||
        evt.kind === "failed")
    ) {
      const dedupeKey =
        evt.kind === "failed"
          ? `${sa.id}:${effectiveTurnId}:failed`
          : `${sa.id}:${effectiveTurnId}`;
      if (this.notifiedTurns.has(dedupeKey)) return false;
      this.notifiedTurns.add(dedupeKey);
    } else if (evt.kind === "failed") {
      const now = Date.now();
      const fp = `${sa.id}:${evt.errorCategory ?? "unknown"}:${(evt.errorMessage ?? "").slice(0, 120)}`;
      const prevAt = this.recentFailureFingerprints.get(fp);
      if (prevAt !== undefined && now - prevAt < 15_000) return false;
      this.recentFailureFingerprints.set(fp, now);
      if (this.recentFailureFingerprints.size > 200) {
        for (const [k, ts] of this.recentFailureFingerprints.entries()) {
          if (now - ts >= 15_000) {
            this.recentFailureFingerprints.delete(k);
          }
        }
      }
    }

    const policy = this.host.repos.settings.getFullSettings().autoWakePolicy ?? "smart_batch";
    const isUrgentKind = evt.kind === "failed" || evt.kind === "blocked";
    if (policy === "silent_only" && !isUrgentKind) return false;

    const add = evt.diffStats?.add ?? sa.diffAdd;
    const del = evt.diffStats?.del ?? sa.diffDel;
    const verify = evt.verifyPassed !== undefined ? evt.verifyPassed : sa.verifyPassed;
    const verifyLabel = verify === true ? "PASS" : verify === false ? "FAIL" : "N/A";
    const rawSummary = (evt.summaryMd ?? sa.handoffSummaryMd ?? "").trim();
    const summaryExcerpt =
      rawSummary.length > 600 ? `${rawSummary.slice(0, 600).trimEnd()}…` : rawSummary;
    const rawErr = (evt.errorMessage ?? "").trim();
    const errExcerpt = rawErr.length > 400 ? `${rawErr.slice(0, 400).trimEnd()}…` : rawErr;

    const chk = sa.checklist ?? [];
    const chkReview = chk.filter((c) => c.status === "review").length;
    const chkDone = chk.filter((c) => c.status === "done").length;
    const checklistSummary =
      chk.length > 0
        ? chkDone === chk.length
          ? `${chkDone}/${chk.length} done`
          : `${chkReview}/${chk.length} review (${chkDone} done)`
        : "";

    const effectiveCategory = evt.errorCategory ?? sa.lastErrorCategory ?? null;
    const errMeta = effectiveCategory ? getWorkerErrorMeta(effectiveCategory) : null;
    const activeCard = this.host.repos.taskCards.findActiveBySubAgent(sa.id);

    const item: PendingAnnaWakeItem = {
      projectId: project.id,
      projectName: project.name,
      subAgentId: sa.id,
      cardId: activeCard?.id ?? null,
      cardCode: activeCard?.code ?? null,
      code: sa.code,
      isolationMode: sa.isolationMode ?? "worktree",
      status: sa.status,
      branch: sa.branch,
      cliDriver: evt.cliDriver ?? sa.cliDriver,
      modelId: evt.modelId !== undefined ? evt.modelId : (sa.modelId ?? null),
      kind: evt.kind,
      add,
      del,
      filesChanged: evt.filesChanged ?? null,
      verifyLabel,
      verifyPassed: verify ?? null,
      checklistSummary,
      scopeViolations: evt.scopeViolations ?? sa.scopeViolations ?? [],
      summaryExcerpt,
      errorCategory: effectiveCategory,
      errorCode:
        evt.errorCode ?? (sa.lastError?.code != null ? String(sa.lastError.code) : null),
      errorLabel: evt.errorLabel ?? errMeta?.label ?? null,
      errExcerpt,
      recoveryHint: evt.recoveryHint ?? sa.lastErrorRecoveryHint ?? errMeta?.recoveryHint ?? null,
      errorRecoverable:
        evt.errorRecoverable ?? sa.lastError?.recoverable ?? errMeta?.recoverable ?? null,
      capturedMergedCommit: sa.mergedCommit ?? null,
      capturedTurnId: effectiveTurnId,
      capturedAt: Date.now(),
      ...(evt.stallInfo ? { stallInfo: evt.stallInfo } : {}),
      ...(sa.joinGroupId || activeCard?.joinGroupId
        ? {
            joinGroupId: sa.joinGroupId ?? activeCard?.joinGroupId ?? null,
            joinExpectedCount: sa.joinExpectedCount ?? activeCard?.joinExpectedCount ?? null,
            joinPolicy: sa.joinPolicy ?? activeCard?.joinPolicy ?? "all_settled",
          }
        : {}),
    };

    // Orchestration V2: JoinCoordinator wave barrier — buffer all members of an explicit joinGroup
    // and emit EXACTLY ONE aggregated Auto-Wake once expectedCount settles (or fail_fast triggers).
    if (item.joinGroupId && this.host.joinCoordinator) {
      const outcome = this.host.joinCoordinator.recordMemberSettled({
        groupId: item.joinGroupId,
        projectId: project.id,
        expectedCount: item.joinExpectedCount ?? 1,
        joinPolicy: item.joinPolicy ?? "all_settled",
        item,
      });
      if (!outcome.released) {
        return false;
      }
      for (const settledItem of outcome.items) {
        this.pendingEvents.set(settledItem.subAgentId, settledItem);
      }
      if (this.globalTimer) {
        clearTimeout(this.globalTimer);
        this.globalTimer = null;
      }
      this.flushGlobalBatch({
        joinGroupCoalesced: true,
        joinGroupSummary: {
          groupId: outcome.groupId,
          settledCount: outcome.settledCount,
          expectedCount: outcome.expectedCount,
          joinPolicy: outcome.joinPolicy,
          triggeredFailFast: outcome.triggeredFailFast,
        },
      });
      return true;
    }

    if (policy === "always" || evt.kind === "failed" || Boolean(evt.stallInfo)) {
      this.promoteProjectSiblingBufferToGlobal(project.id);
      this.pendingEvents.set(item.subAgentId, item);
      if (this.globalTimer) {
        clearTimeout(this.globalTimer);
        this.globalTimer = null;
      }
      this.flushGlobalBatch();
      return true;
    }

    const isUrgent =
      isUrgentKind ||
      verify === false ||
      Boolean(evt.unlockedStepIds && evt.unlockedStepIds.length > 0);
    if (isUrgent) {
      this.promoteProjectSiblingBufferToGlobal(project.id);
      this.pendingEvents.set(item.subAgentId, item);
      this.scheduleGlobalFlush();
      return true;
    }

    const runningSiblings = this.host.repos.subAgents
      .list({ projectId: project.id, includeArchived: false })
      .filter(
        (s) =>
          s.id !== sa.id &&
          !s.merged &&
          s.archivedAt == null &&
          !s.takeoverActive &&
          !s.bypassOrchestrator &&
          (s.status === "running" || s.status === "provisioning"),
      );

    if (runningSiblings.length > 0 && this.siblingWaitMs > 0) {
      let projBuf = this.projectSiblingBuffers.get(project.id);
      if (!projBuf) {
        projBuf = new Map<string, PendingAnnaWakeItem>();
        this.projectSiblingBuffers.set(project.id, projBuf);
      }
      projBuf.set(item.subAgentId, item);
      const now = Date.now();
      const firstAt = this.projectSiblingFirstAt.get(project.id) ?? now;
      this.projectSiblingFirstAt.set(project.id, firstAt);
      const remainingCap = Math.max(0, this.siblingMaxWaitMs - (now - firstAt));
      const waitMs = Math.min(this.siblingWaitMs, remainingCap);
      const prevTimer = this.projectSiblingTimers.get(project.id);
      if (prevTimer) {
        clearTimeout(prevTimer);
      }
      if (waitMs <= 0) {
        this.promoteProjectSiblingBufferToGlobal(project.id);
        this.scheduleGlobalFlush();
        return true;
      }
      const timer = setTimeout(() => {
        this.projectSiblingTimers.delete(project.id);
        this.promoteProjectSiblingBufferToGlobal(project.id);
        this.scheduleGlobalFlush();
      }, waitMs);
      timer.unref?.();
      this.projectSiblingTimers.set(project.id, timer);
      return false;
    }

    this.promoteProjectSiblingBufferToGlobal(project.id);
    this.pendingEvents.set(item.subAgentId, item);
    this.scheduleGlobalFlush();
    return true;
  }

  private promoteProjectSiblingBufferToGlobal(projectId: string): void {
    const timer = this.projectSiblingTimers.get(projectId);
    if (timer) {
      clearTimeout(timer);
      this.projectSiblingTimers.delete(projectId);
    }
    this.projectSiblingFirstAt.delete(projectId);
    const projBuf = this.projectSiblingBuffers.get(projectId);
    if (!projBuf) return;
    this.projectSiblingBuffers.delete(projectId);
    for (const [saId, item] of projBuf.entries()) {
      this.pendingEvents.set(saId, item);
    }
  }

  private scheduleGlobalFlush(): void {
    if (this.globalTimer) {
      clearTimeout(this.globalTimer);
      this.globalTimer = null;
    }
    if (this.debounceMs <= 0) {
      this.flushGlobalBatch();
      return;
    }
    const timer = setTimeout(() => {
      this.globalTimer = null;
      this.flushGlobalBatch();
    }, this.debounceMs);
    timer.unref?.();
    this.globalTimer = timer;
  }

  private isItemValid(item: PendingAnnaWakeItem): boolean {
    const sa = this.host.repos.subAgents.getById(item.subAgentId);
    if (!sa || sa.takeoverActive || sa.bypassOrchestrator) return false;
    if (
      sa.merged ||
      sa.archivedAt != null ||
      ["archived", "discarded", "pending_gc", "ok"].includes(sa.status)
    ) {
      return false;
    }
    if ((sa.mergedCommit ?? null) !== item.capturedMergedCommit) return false;
    if (!this.host.repos.projects.getById(sa.projectId)) return false;
    switch (item.kind) {
      case "handoff":
      case "review_implicit":
        return sa.status === "review";
      case "failed":
        return sa.status === "failed";
      case "blocked":
        return ["running", "waiting", "review", "failed"].includes(sa.status);
      case "waiting":
        return sa.status === "waiting";
      default:
        return sa.status !== "running" && sa.status !== "provisioning";
    }
  }

  public invalidate(subAgentId: string): void {
    // P2-5: If a discarded/archived member belonged to an open joinGroup, shrink/release the barrier
    // immediately so settled siblings never hang forever waiting for a vanished worker.
    if (this.host.joinCoordinator) {
      const sa = this.host.repos.subAgents.getById(subAgentId);
      const isTerminalRemoved =
        sa !== null &&
        (sa.archivedAt != null ||
          sa.status === "discarded" ||
          sa.status === "archived" ||
          sa.status === "pending_gc");
      if (isTerminalRemoved && sa.joinGroupId) {
        const outcome = this.host.joinCoordinator.handleMemberRemoved({
          groupId: sa.joinGroupId,
          subAgentId: sa.id,
        });
        if (outcome?.released && outcome.items.length > 0 && !this.host.isStopping()) {
          for (const settledItem of outcome.items) {
            this.pendingEvents.set(settledItem.subAgentId, settledItem);
          }
          if (this.globalTimer) {
            clearTimeout(this.globalTimer);
            this.globalTimer = null;
          }
          this.flushGlobalBatch({
            joinGroupCoalesced: true,
            joinGroupSummary: {
              groupId: outcome.groupId,
              settledCount: outcome.settledCount,
              expectedCount: outcome.expectedCount,
              joinPolicy: outcome.joinPolicy,
              triggeredFailFast: outcome.triggeredFailFast,
            },
          });
        }
      }
    }

    for (const [projectId, projBuf] of this.projectSiblingBuffers.entries()) {
      if (projBuf.delete(subAgentId) && projBuf.size === 0) {
        this.projectSiblingBuffers.delete(projectId);
        this.projectSiblingFirstAt.delete(projectId);
        const timer = this.projectSiblingTimers.get(projectId);
        if (timer) {
          clearTimeout(timer);
          this.projectSiblingTimers.delete(projectId);
        }
      }
    }
    this.pendingEvents.delete(subAgentId);
    if (this.pendingEvents.size === 0 && this.globalTimer) {
      clearTimeout(this.globalTimer);
      this.globalTimer = null;
    }
    if (this.queuedItems.delete(subAgentId) && this.queuedRowId) {
      const rowId = this.queuedRowId;
      if (!this.host.repos.chatQueue.getById(rowId)) {
        this.queuedItems.clear();
        this.queuedRowId = null;
        return;
      }
      const remaining = Array.from(this.queuedItems.values()).filter((it) => this.isItemValid(it));
      this.queuedItems.clear();
      for (const it of remaining) {
        this.queuedItems.set(it.subAgentId, it);
      }
      if (remaining.length === 0) {
        this.queuedRowId = null;
        this.queuedJoinGroupSummary = null;
        this.host.sqlite.transaction(() => {
          this.host.repos.chatQueue.delete(rowId);
          this.host.journalQueue("anna:global");
        });
      } else {
        const refreshedText = renderAutoWakeBatchMarkdown(remaining, {
          hasOtherActiveWorkers: this.hasOtherActiveWorkersForItems(remaining),
          mergePolicy: this.currentMergePolicy(),
          ...(this.queuedJoinGroupSummary ? { joinGroupSummary: this.queuedJoinGroupSummary } : {}),
        });
        this.host.sqlite.transaction(() => {
          this.host.sqlite.db
            .query("UPDATE chat_queue SET text = ? WHERE id = ?")
            .run(refreshedText, rowId);
          this.host.journalQueue("anna:global");
        });
      }
    }
  }

  private flushGlobalBatch(opts?: {
    joinGroupCoalesced?: boolean;
    joinGroupSummary?: {
      groupId: string;
      settledCount: number;
      expectedCount: number;
      joinPolicy: "all_settled" | "fail_fast";
      triggeredFailFast: boolean;
    };
  }): void {
    if (this.globalTimer) {
      clearTimeout(this.globalTimer);
      this.globalTimer = null;
    }
    if (this.host.isStopping() || this.pendingEvents.size === 0) return;

    const incoming = Array.from(this.pendingEvents.values());
    this.pendingEvents.clear();

    const hasTrackedRow =
      this.queuedRowId !== null && this.host.repos.chatQueue.getById(this.queuedRowId) !== null;
    if (!hasTrackedRow) {
      this.queuedItems.clear();
      this.queuedRowId = null;
      this.queuedJoinGroupSummary = null;
    }

    const mergedMap = new Map<string, PendingAnnaWakeItem>();
    for (const [saId, prev] of this.queuedItems.entries()) {
      if (this.isItemValid(prev)) {
        mergedMap.set(saId, prev);
      }
    }
    const newlyAccepted: PendingAnnaWakeItem[] = [];
    for (const it of incoming) {
      if (this.isItemValid(it)) {
        mergedMap.set(it.subAgentId, it);
        newlyAccepted.push(it);
      }
    }

    const items = Array.from(mergedMap.values());
    this.queuedItems.clear();
    for (const it of items) {
      this.queuedItems.set(it.subAgentId, it);
    }

    if (items.length === 0) {
      if (hasTrackedRow && this.queuedRowId) {
        const staleRowId = this.queuedRowId;
        this.queuedRowId = null;
        this.host.sqlite.transaction(() => {
          this.host.repos.chatQueue.delete(staleRowId);
          this.host.journalQueue("anna:global");
        });
      }
      return;
    }

    const effectiveJoinSummary = opts?.joinGroupSummary ?? this.queuedJoinGroupSummary;
    if (opts?.joinGroupSummary) {
      this.queuedJoinGroupSummary = opts.joinGroupSummary;
    }
    const rendered = renderAutoWakeBatchMarkdown(items, {
      hasOtherActiveWorkers: this.hasOtherActiveWorkersForItems(items),
      mergePolicy: this.currentMergePolicy(),
      ...(effectiveJoinSummary ? { joinGroupSummary: effectiveJoinSummary } : {}),
    });
    const queuedItem = this.host.enqueueAutoWakeToAnnaGlobal(rendered, {
      replaceTrackedRow: hasTrackedRow,
    });
    this.queuedRowId = queuedItem.id;

    recordOrchV2Probe(
      {
        event: "autowake_dispatched",
        autowake_wave_size: items.length,
        join_group_coalesced: opts?.joinGroupCoalesced ? 1 : 0,
        saved_wakes: Math.max(0, items.length - 1),
      },
      { enabled: this.host.probeEnabled },
    );

    const notifiedAt = Date.now();
    for (const it of newlyAccepted) {
      if (it.status === "review" || it.kind === "handoff" || it.kind === "review_implicit") {
        this.host.repos.subAgents.update(it.subAgentId, { reviewNotifiedAt: notifiedAt });
      }
    }
  }

  private currentMergePolicy(): MergePolicy {
    try {
      return normalizeOrchestrationSettings(
        this.host.repos.settings.getFullSettings().orchestrationSettings,
      ).mergePolicy;
    } catch {
      return "on_demand";
    }
  }

  private hasOtherActiveWorkersForItems(items: readonly PendingAnnaWakeItem[]): boolean {
    const batchIds = new Set(items.map((it) => it.subAgentId));
    const projectIds = new Set(items.map((it) => it.projectId));
    for (const projectId of projectIds) {
      const agents = this.host.repos.subAgents.list({ projectId, includeArchived: false });
      const hasOther = agents.some(
        (s) =>
          !batchIds.has(s.id) &&
          !s.merged &&
          s.archivedAt == null &&
          !s.takeoverActive &&
          !s.bypassOrchestrator &&
          (s.status === "running" || s.status === "provisioning" || s.status === "review"),
      );
      if (hasOther) return true;
    }
    return false;
  }

  public notifyOrphanReviews(agents: SubAgentDTO[]): boolean {
    if (this.host.isStopping() || agents.length === 0) return false;
    const byProject = new Map<string, { projectName: string; workers: SubAgentDTO[] }>();
    const deliveredIds: string[] = [];
    for (const sa of agents) {
      if (sa.merged || sa.archivedAt != null || sa.takeoverActive || sa.reviewNotifiedAt != null) {
        continue;
      }
      const proj = this.host.repos.projects.getById(sa.projectId);
      const projectName = proj?.name ?? sa.projectId;
      let group = byProject.get(sa.projectId);
      if (!group) {
        group = { projectName, workers: [] };
        byProject.set(sa.projectId, group);
      }
      group.workers.push(sa);
      deliveredIds.push(sa.id);
    }
    if (byProject.size === 0) return false;

    const lines: string[] = [
      `[启动盘点 · 待验收 Worker 汇总] 守护进程启动时发现 ${byProject.size} 个项目共 ${deliveredIds.length} 个尚未送达通知的待验收 (\`review\`) Worker：`,
    ];
    let idx = 0;
    for (const [projectId, group] of byProject.entries()) {
      idx += 1;
      lines.push("", `### ${idx}. ${group.projectName} (\`${projectId}\`)`);
      for (const sa of group.workers) {
        const verifyLabel =
          sa.verifyPassed === true ? "PASS" : sa.verifyPassed === false ? "FAIL" : "N/A";
        const excerpt = (sa.handoffSummaryMd ?? sa.taskTitle ?? "").trim().slice(0, 200);
        lines.push(
          `- **${sa.code}** (\`${sa.id}\`, ${sa.isolationMode ?? "worktree"}, \`review\`, verify=\`${verifyLabel}\`, +${sa.diffAdd}/-${sa.diffDel}) — ${excerpt}`,
        );
      }
    }
    const mergePolicy = this.currentMergePolicy();
    lines.push(
      "",
      mergePolicy === "auto_small_fix"
        ? "请调用 `anna_inspect_worker` 核验上述待验收 Worker，通过则执行 `anna_trigger_merge`（或 `anna_update_checklist` 结项），需修改则调 `anna_send_to_worker` 返工。"
        : "当前合入策略为按需合入（`mergePolicy = on_demand`）：请调用 `anna_inspect_worker` 核验上述待验收 Worker，向用户汇报改动与校验摘要并等待确认后再合入（严禁未经用户拍板静默调用 `anna_trigger_merge`；`direct` 项验收后调 `anna_update_checklist` 标 `done`，需修改则调 `anna_send_to_worker` 返工）。",
    );

    this.host.enqueueAutoWakeToAnnaGlobal(lines.join("\n"));
    const notifiedAt = Date.now();
    for (const id of deliveredIds) {
      this.host.repos.subAgents.update(id, { reviewNotifiedAt: notifiedAt });
    }
    return true;
  }
}

export function renderAutoWakeBatchMarkdown(
  items: PendingAnnaWakeItem[],
  opts?: {
    hasOtherActiveWorkers?: boolean;
    mergePolicy?: MergePolicy;
    joinGroupSummary?: {
      groupId: string;
      settledCount: number;
      expectedCount: number;
      joinPolicy: "all_settled" | "fail_fast";
      triggeredFailFast: boolean;
    };
  },
): string {
  const byProject = new Map<string, { projectName: string; items: PendingAnnaWakeItem[] }>();
  for (const it of items) {
    let group = byProject.get(it.projectId);
    if (!group) {
      group = { projectName: it.projectName, items: [] };
      byProject.set(it.projectId, group);
    }
    group.items.push(it);
  }

  const jg = opts?.joinGroupSummary;
  const headerLine = jg
    ? `[ANNA SubAgent Auto-Wake] [JoinGroup: ${jg.groupId} · ${jg.settledCount}/${jg.expectedCount} · ${jg.joinPolicy}${jg.triggeredFailFast ? " (fail_fast)" : ""}] 收到 ${byProject.size} 个项目共 ${items.length} 个 Worker 聚合状态回报：`
    : `[ANNA SubAgent Auto-Wake] 收到 ${byProject.size} 个项目共 ${items.length} 个 Worker 状态回报：`;

  const lines: string[] = [headerLine];

  let idx = 0;
  for (const [projectId, group] of byProject.entries()) {
    idx += 1;
    lines.push("", `### ${idx}. ${group.projectName} (\`${projectId}\`)`);
    for (const it of group.items) {
      const filesPart = it.filesChanged !== null ? `, ${it.filesChanged} files` : "";
      const diffPart =
        it.isolationMode === "worktree" || it.add > 0 || it.del > 0
          ? `, +${it.add}/-${it.del}${filesPart}`
          : "";
      const cliModelPart = it.modelId
        ? `, cli=\`${it.cliDriver}/${it.modelId}\``
        : `, cli=\`${it.cliDriver}\``;
      const alertPart = it.stallInfo
        ? `, alert=\`stall\``
        : it.kind === "failed"
          ? `, alert=\`error\``
          : "";
      const stallPart = it.stallInfo
        ? `, silent=\`${Math.round(it.stallInfo.silentMs / 1000)}s\`, nudges=\`${it.stallInfo.nudgeCount}/${it.stallInfo.maxNudges}\`, activeProcesses=\`${it.stallInfo.activeProcesses ?? "unknown"}\``
        : "";
      const errCatPart =
        (it.kind === "failed" || Boolean(it.stallInfo)) && it.errorCategory
          ? `, errorCategory=\`${it.errorCategory}\`${it.errorLabel ? `(${it.errorLabel})` : ""}`
          : "";
      const errCodePart =
        (it.kind === "failed" || Boolean(it.stallInfo)) && it.errorCode
          ? `, code=\`${it.errorCode}\``
          : "";
      const recoverablePart =
        it.kind === "failed" && typeof it.errorRecoverable === "boolean"
          ? `, recoverable=\`${it.errorRecoverable}\``
          : "";
      const cardPrefix = it.cardCode ? `[${it.cardCode}] ` : "";
      const cardIdPart = it.cardId ? `, cardId=\`${it.cardId}\`` : "";

      lines.push(
        `- **${cardPrefix}${it.code}** (\`${it.subAgentId}\`${cardIdPart}, ${it.isolationMode}, \`${it.status}\`, event=\`${it.kind}\`${alertPart}${stallPart}${cliModelPart}${errCatPart}${errCodePart}${recoverablePart}, verify=\`${it.verifyLabel}\`${diffPart})`,
      );

      const detailParts: string[] = [];
      if (it.checklistSummary) {
        detailParts.push(`Checklist: ${it.checklistSummary}`);
      }
      if (it.scopeViolations.length > 0) {
        detailParts.push(`越界软提示: ${it.scopeViolations.join(", ")}`);
      }
      if (it.summaryExcerpt) {
        detailParts.push(`摘要：${it.summaryExcerpt}`);
      }
      if (detailParts.length > 0) {
        lines.push(`  - ${detailParts.join(" | ")}`);
      }
      if (it.errExcerpt) {
        lines.push(`  - 错误/告警：${it.errExcerpt}`);
      }
      if (it.kind === "failed" && it.recoveryHint) {
        lines.push(`  - 恢复建议：${it.recoveryHint}`);
      }
    }
  }

  const hasFailedItem = items.some(
    (it) =>
      it.kind === "failed" ||
      it.kind === "blocked" ||
      Boolean(it.stallInfo) ||
      it.status === "failed" ||
      it.status === "blocked" ||
      it.verifyPassed === false,
  );
  const mergePolicy: MergePolicy = opts?.mergePolicy ?? "on_demand";
  const autoMergeAllowed = mergePolicy === "auto_small_fix";
  const closureHint =
    opts?.hasOtherActiveWorkers === false
      ? autoMergeAllowed
        ? "当前项目已无其他 running/review 活跃 Worker：若本轮验收/合入后已停下等待用户（不再继续派发 Worker），Daemon 会自动展开完整气泡（无需手写 `[FINAL_DELIVERY]`，仍向后兼容），请直接面向用户给出清晰精炼的交付摘要。"
        : "当前项目已无其他 running/review 活跃 Worker：核验完成后请直接面向用户汇报验收结论、改动预览与待确认合入项（Daemon 会自动展开完整气泡），等待用户拍板确认后再执行合入。"
      : "仅当本轮属于纯中间过程（打回返工、继续派发下一步或仍有 Worker 在后台运行，且回复不含图片/文件链接/交付物/提问）时才会收折为单行条（此时请 1~2 句精炼作答）；一旦停下等待用户或包含图片/文件/交付物/提问，Daemon 会自动展开完整气泡（无需手写 `[FINAL_DELIVERY]`）。";
  const reviewActionOnFailure = autoMergeAllowed
    ? "对 `review` 项调用 `anna_inspect_worker` 核验后执行 `anna_trigger_merge`（`direct` 项验收后调 `anna_update_checklist` 标 `done`）。"
    : "对 `review` 项调用 `anna_inspect_worker` 核验后向用户汇报摘要并等待确认合入（`mergePolicy = on_demand` 下严禁未获用户确认静默 `anna_trigger_merge`；`direct` 项验收后调 `anna_update_checklist` 标 `done`）。";
  const normalAction = autoMergeAllowed
    ? `请按两层总控规范后台处理（当前 \`mergePolicy = auto_small_fix\`）：对 \`review\` 项调用 \`anna_inspect_worker\` 核验后执行 \`anna_trigger_merge\`（\`direct\` 项验收后调 \`anna_update_checklist\` 标 \`done\`，不合规则 \`anna_send_to_worker\` 打回返工）；对 \`waiting\` 阶段汇报项按需继续追问或验收。代码卡合入后进入 \`merged_unreleased\` 待发版队列（纯文档/测试卡可调 \`anna_manage_release(action: "exempt_card", cardId)\` 免发版归档；正式发版核销 \`confirm\` 须由用户明确确认后触发）。${closureHint}`
    : `请按两层总控规范处理（当前 \`mergePolicy = on_demand\` 按需合入）：对 \`review\` 项先调用 \`anna_inspect_worker\` 核验，不合规则 \`anna_send_to_worker\` 打回返工；验真通过后直接向用户汇报改动预览与验收结论等待拍板确认（**严禁在未获用户明确授权前静默调用 \`anna_trigger_merge\`**，仅待用户拍板或通过 \`anna_ask_decision\` 获批后再携带 \`userConfirmed: true\` / \`approvedDecisionId\` 合入；\`direct\` 项验收后调 \`anna_update_checklist\` 标 \`done\`）；对 \`waiting\` 阶段汇报项按需继续追问或验收。${closureHint}`;
  lines.push(
    "",
    hasFailedItem
      ? `请按两层总控规范立即处理：对 \`failed\`/\`blocked\`/\`stall\` 或 \`verify=FAIL\` 异常项务必立刻介入（\`stall\` 静默挂起请先排查活跃子进程/挂起命令并决定续跑或重启；\`invalid_argument\` 建议带 \`freshSession: true\` 重建干净会话续跑；\`quota_exceeded\` 建议熔断切换兜底 CLI/模型或 fork 交接；若需用户拍板请直接面向用户说明或调 \`anna_ask_decision\`，本回合回复将直接以完整气泡对用户展示）；${reviewActionOnFailure}`
      : normalAction,
  );

  return lines.join("\n");
}
