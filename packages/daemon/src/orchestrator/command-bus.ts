import { existsSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type {
  AnnaFeatureFlags,
  AgentTraceItemDTO,
  AgentTraceScopeDTO,
  AnnaSettingsDTO,
  BotModelConfigDTO,
  ChatAttachmentDTO,
  ChatChannel,
  ChatDeliveryMode,
  ChatQueueDeferReason,
  ChatQueueItemDTO,
  ChatRoutedFrom,
  CliDriverId,
  CliSupplyItemDTO,
  ContextWindow,
  FastshWorkerReloadSummary,
  IsolationMode,
  MessageDTO,
  PendingCliHandoffDTO,
  PermissionMode,
  PluginSidechatContext,
  RpcMethodName,
  RpcPrincipal,
  ScheduleResultsTo,
  ScheduleSessionMode,
  ScheduleTargetKind,
  SubAgentDTO,
  ThinkingLevel,
  WorkerErrorCategory,
  WorkerLastErrorDTO,
} from "@anna/shared";
import {
  AnnaRpcError,
  CLI_DRIVER_IDS,
  CLI_PROVIDER_DISPLAY_NAMES,
  clampSidechatContext,
  computeTurnTotalContextTokens,
  DEFAULT_LOCAL_PRINCIPAL,
  evaluateRpcAccess,
  findEffectiveProjectRole,
  formatSidechatPromptBlock,
  FRESH_SESSION_WORKER_STATUSES,
  isCliSwitchRecommendedErrorCategory,
  isCliSwitchRecommendedErrorText,
  isCompanionAgentLike,
  isUiFrontendWorkerTarget,
  JSON_RPC_ERRORS,
  normalizeOrchestrationSettings,
  resolveContextWindowTokens,
  resolveDefaultCliWorkMode,
} from "@anna/shared";
import {
  hydrateAttachmentsForClient,
  hydrateChatQueuesAttachments,
  materializeSafeAttachments,
  resolveUploadFilePathFromPreviewUrl,
} from "./attachment-helpers.ts";
import { detectProjectLogo } from "../config/logo-detector.ts";
import type { AnnaPaths } from "../config/paths.ts";
import type { VisualReviewService } from "../server/visual-review-service.ts";
import type { EventJournal } from "../db/event-journal.ts";
import type { ProjectRecord, Repositories } from "../db/repos/index.ts";
import {
  filterUserVisibleQueueItems,
  filterUserVisibleQueues,
  isHumanQueuedPriority,
  isUserVisibleQueueItem,
} from "../db/repos/chat-queue.repo.ts";
import type { AnnaSqlite } from "../db/sqlite.ts";
import { assertCliProviderEnabled, type DriverFactory } from "../harness/driver-factory.ts";
import {
  buildSubAgentSystemPrompt,
  buildWorkerRoundDispatchPrompt,
  userReference,
} from "../harness/prompt-builder.ts";
import { globalMemorySnapshotCache } from "../harness/memory-snapshot.ts";
import { parseOobCommand, type ParsedOobCommand } from "./oob-commands.ts";
import type { PtyHub } from "../harness/pty-hub.ts";
import type { ProcessTreeRegistry } from "../harness/win32-job.ts";
import { McpToolError } from "../mcp/errors.ts";
import { buildSingleFileTruncatedPatch, computeDiffRiskFlags } from "../mcp/inspect-helper.ts";
import type { McpGateway } from "../mcp/mcp-gateway.ts";
import { mergeExtraMcpServers } from "../mcp/external-mcp-service.ts";
import { resolveSubAgentSecurityPolicy, resolveUnifiedRoleOrProfile } from "./unified-role.ts";
import type { McpOrchestratorBridge } from "../mcp/types.ts";
import type { FastshManager } from "../fastshManager.ts";
import type { CargoCacheManager } from "../cargoCacheManager.ts";
import type { CustomToolsService } from "../tools/custom-tools-service.ts";
import type { SkillsService } from "../cli-supply/skills-service.ts";
import type { FrameCoalescer } from "../server/frame-coalescer.ts";
import { createDirectBackup } from "../worktree/direct-backup.ts";
import type { DiffService } from "../worktree/diff-service.ts";
import { buildIsolatedWorktreeEnv } from "../worktree/env-isolator.ts";
import { execGit } from "../worktree/git.ts";
import type { MergePipeline } from "../worktree/merge-pipeline.ts";
import { normalizeRepoRelPath, normalizeScopePattern } from "../worktree/scope-fence.ts";
import type { AnnaService } from "./anna-service.ts";
import type { ArenaService } from "./arena-service.ts";
import type { PlanService } from "./plan-service.ts";
import type { CircuitBreaker } from "./circuit-breaker.ts";
import type { DecisionGate } from "./decision-gate.ts";
import type { LifecycleService, SubAgentHandoffHookPayload } from "./lifecycle-service.ts";
import { ScratchpadService } from "./scratchpad-service.ts";
import {
  WorkerAutoWakeCoordinator,
  type PendingAnnaWakeItem,
  type WorkerAutoWakeEventKind,
  type WorkerLifecycleEvent,
} from "./auto-wake.ts";
import type { McpBridgeHost } from "./mcp-bridge.ts";
export type { WorkerAutoWakeEventKind, WorkerLifecycleEvent } from "./auto-wake.ts";
import {
  detectNetworkDisconnectFromError,
  detectNetworkDisconnectFromTurnResult,
  type InterruptedSessionRecord,
  type NetworkRecoveryManager,
  type NetworkSystemNotice,
} from "./network-recovery.ts";
import {
  classifyThrownWorkerError,
  evaluateEmptyTurnAbort,
  evaluateWorkerTurnError,
  getWorkerErrorMeta,
  isSilentCrashAutoRetryEligible,
  type WorkerExecutionDiagnosis,
} from "./worker-execution-monitor.ts";
import type { ProjectService } from "./project-service.ts";
import type { SchedulerService } from "./scheduler.ts";
import type { StallDetector } from "./stall-detector.ts";
import { uuidv7 } from "../utils/id.ts";
import {
  selectSubAgentTurnModel,
  validateModelInCatalog,
  type ModelCatalogChoiceEntry,
} from "../harness/model-selection.ts";
import { resolveTurnCostUsd } from "../harness/usage.ts";
import { splitMergedAcpModelId } from "../cli-supply/registry.ts";
import {
  getHeadCommit,
  isProjectGitReady,
  previewProjectGitInit,
  safeInitProjectGit,
  type GitInitPreview,
  type SafeGitInitResult,
} from "../worktree/manager.ts";
import {
  buildGitInitDecisionInput,
  describeGitInitOutcome,
  GIT_INIT_CONFIRM_OPTION,
  isGitInitDecisionCard,
} from "./git-init-decision.ts";
import { resolveProjectBotCli } from "./lifecycle-service.ts";
import {
  advanceRunningChecklistToReview,
  archiveAllChecklistItems,
  buildChecklistFromStrings,
  hasActiveUnfinishedChecklist,
  settleRunningChecklistOnWorkerExit,
} from "./task-checklist.ts";
import {
  MAX_CARD_SUMMARY_LENGTH,
  normalizeCardSummary,
  normalizeTaskIntentTitle,
} from "./task-title.ts";
import {
  buildCliSwitchHandoffPreamble,
  buildRecentConversationHandoff,
  mcpLeaseFactory,
  resolveResumableSid,
} from "./continuity.ts";
import { ANNA_WORKER_MCP_SERVER_NAME } from "../mcp/server-names.ts";
import { BookmarkService } from "./bookmark-service.ts";
import { DeliverableService } from "./deliverable-service.ts";
import type { TaskCardService } from "./task-card-service.ts";
import type { ReleaseService } from "./release-service.ts";
import type { AgentTraceService } from "./agent-trace-service.ts";
import type { JoinCoordinator } from "./join-coordinator.ts";
import type { MemoryV2Service } from "./memory-v2-service.ts";
import type { ModelCooldownLedger } from "./model-cooldown-ledger.ts";
import { recordOrchV2Probe } from "../diagnostics/orch-v2-probe.ts";
import {
  abortKeyOfConversation,
  buildMergedQueuePrompt,
  conversationKeyFor,
  conversationOfAbortKey,
  DAEMON_SHUTDOWN_ABORT_REASON,
  WATCHDOG_ABORT_REASON,
  parseConversationKey,
  resolveTurnReply,
  STEER_ABORT_REASON,
  STEER_FORCE_ABORT_REASON,
  USER_ABORT_REASON,
  wasDaemonShutdown,
  wasSteered,
  wasUserStopped,
  type QueueTarget,
} from "./chat-queue.ts";

export interface CommandBusDeps {
  paths: AnnaPaths;
  sqlite: AnnaSqlite;
  repos: Repositories;
  journal: EventJournal;
  scratchpadService?: ScratchpadService;
  taskCardService?: TaskCardService;
  releaseService?: ReleaseService;
  skillsService?: SkillsService;
  driverFactory: DriverFactory;
  processRegistry: ProcessTreeRegistry;
  ptyHub: PtyHub;
  mcpGateway: McpGateway;
  coalescer: FrameCoalescer;
  breaker: CircuitBreaker;
  stallDetector: StallDetector;
  decisionGate: DecisionGate;
  diffService: DiffService;
  mergePipeline: MergePipeline;
  projectService: ProjectService;
  getHttpUrl: () => string;
  getAuthToken?: () => string;
  /** Live execution trace / audit trail recorder (optional: absent → no trace). */
  traces?: AgentTraceService;
  /** CLI supply incl. model catalogs (`anna_list_models`, modelId validation). */
  listCliSupply?: () => Promise<CliSupplyItemDTO[]>;
  /** Automatic network-outage recovery manager (#17). */
  networkRecovery?: NetworkRecoveryManager;
  /** V2: Cross-project global Auto-Wake micro-debounce window in ms (default 1200). */
  autoWakeDebounceMs?: number;
  /** Optional Per-project Sibling Wait window in ms (default 0: disabled in production, opt-in for tests). */
  autoWakeSiblingWaitMs?: number;
  /** Per-project Sibling Wait hard cap in ms from first event of wave (default 15000). */
  autoWakeSiblingMaxWaitMs?: number;
  /** Optional Windows FastSH manager for per-Worker stdio MCP injection. */
  fastshManager?: FastshManager;
  /** Optional managed `huacnlee/cargo` manager for zero-intrusion Rust worktree cache adaptation. */
  cargoCacheManager?: CargoCacheManager;
  /** Optional declarative custom CLI tool registry (`~/.anna/tools/*.json`) for Worker env & prompt hints. */
  customToolsService?: CustomToolsService;
  /** Lazy accessor for daemon-hosted VisualReviewService (used by `anna_open_visual_review` MCP tool). */
  getVisualReviewService?: () => VisualReviewService | undefined;
  /** Orchestration V2: Persistent joinGroup wave barrier coordinator. */
  joinCoordinator?: JoinCoordinator;
  /** Orchestration V2: Runtime 429 cooldown ledger for in-place fallback hot-swap. */
  modelCooldownLedger?: ModelCooldownLedger;
  /** C-266 Memory V2: L0 Constitution kernel + 6-primitive hierarchical memory engine. */
  memoryV2Service?: MemoryV2Service;
  /** Feature flags gating V2 orchestration, memory, zero-copy forwarding & dev probes. */
  featureFlags?: AnnaFeatureFlags;
}

function conversationKeyFromTraceScope(scope: AgentTraceScopeDTO): string | null {
  if (scope.kind === "anna") return "anna:global";
  if (scope.kind === "bot") return `project:${scope.id}`;
  if (scope.kind === "subagent") return `subagent:${scope.id}`;
  return null;
}

const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "low", "medium", "high", "extra"];

export type GitInitDecisionOutcome =
  | { action: "project_not_found" }
  | { action: "skipped" }
  | { action: "initialized"; result: Extract<SafeGitInitResult, { ok: true }> }
  | { action: "failed"; result: Extract<SafeGitInitResult, { ok: false }> };

export class CommandBus {
  private readonly deps: CommandBusDeps;
  private readonly activeTurns = new Map<string, AbortController>();
  /**
   * Every turn's controller from register → clear (the turn's `finally`). Unlike `activeTurns`, an
   * aborted turn stays here until it has really settled (partial reply persisted), so "busy" and
   * "turn ended" are exact. Keyed by abort key.
   */
  private readonly liveTurns = new Map<string, Set<AbortController>>();
  /**
   * Active turn controllers that have already emitted at least one non-empty assistant reply text delta.
   * Used by startup recovery / hot-restart telemetry (`wasReplying`) to distinguish mid-reply interruptions.
   * User `steer` / `chat.queue.promote` requests DO interrupt active replying turns (deferring only during
   * post-CLI `settling` teardown); explicit Stop (`USER_ABORT_REASON`) and shutdown also abort immediately.
   */
  private readonly replyingControllers = new WeakSet<AbortController>();
  /**
   * Active turn controllers whose CLI execution (`driver.runTurn`) has already returned and are now
   * persisting their reply / unwinding `finally`. Concurrent steers MUST NOT abort these controllers
   * nor poison `abortOnRegister` for the next turn.
   */
  private readonly settlingControllers = new WeakSet<AbortController>();
  /** Conversations currently in post-`driver.runTurn` / post-`clearAbortController` teardown. */
  private readonly settlingConversations = new Set<string>();
  /** Conversations with a chat-dispatched turn in flight (from dispatch until the turn promise settles). */
  private readonly reservedConversations = new Set<string>();
  /** In-flight `drainConversation` promises keyed by conversationKey (prevents race returning stale `queued`). */
  private readonly activeDrains = new Map<
    string,
    Promise<{ turnId: string; messages: MessageDTO[] } | null>
  >();
  /** Bounded recent-drain lookup (`queueId -> dispatched turn/message`) to reconcile concurrent send/promote RPCs. */
  private readonly recentlyDrainedByQueueId = new Map<
    string,
    { conversationKey: string; turnId: string; message: MessageDTO | null }
  >();
  /** Abort reason (`STEER_ABORT_REASON` or `USER_ABORT_REASON`) that arrived before a reserved turn registered its controller. */
  private readonly abortOnRegister = new Map<string, string>();
  /** Conversations whose queue drain was paused by the breaker (resumed by `resumeQueues`). */
  private readonly pausedByBreaker = new Set<string>();
  /** Daemon stop in progress: never start queued turns (queue rows stay intact). */
  private stopping = false;
  /** Idle-drain barrier for queued `full_stack` upgrade: holds queued turns until upgrade completes. */
  private updateDrainBarrier = false;
  private readonly lastPostUpdateAt = new Map<string, number>();
  /** Currently running turnId per sub-agent (used to dedupe handoff vs turn-end ANNA auto-wake). */
  private readonly activeSubAgentTurnId = new Map<string, string>();
  /** FastSH configHash active for each currently running sub-agent turn (for pending reload stats). */
  private readonly activeSubAgentFastshHash = new Map<string, string>();
  /** `${subAgentId}:${turnId}` keys where `anna_submit_handoff` succeeded during the active turn (covers direct/bypass workers too). */
  private readonly submittedHandoffTurns = new Set<string>();
  /** A-4: Deferred handoff payloads collected mid-turn and flushed atomically when the CLI turn settles. */
  private readonly pendingHandoffPayloads = new Map<string, SubAgentHandoffHookPayload>();
  /** Per-round count of silent in-place auto-retries after sporadic recoverable CLI crashes (max 1 per round). */
  private readonly silentCrashRetryCount = new Map<string, number>();
  /** Last dispatched prompt per sub-agent (used for watchdog ActiveProcesses=0 silent in-place retry). */
  private readonly lastSubAgentPrompt = new Map<string, string>();
  /** Projects whose git-init decision card is being raised right now (idempotency). */
  private readonly gitDecisionInFlight = new Set<string>();
  /** In-flight git-init tasks keyed by decisionId / projectId (eliminates resolve -> spawn race). */
  private readonly gitInitTasksByDecision = new Map<string, Promise<GitInitDecisionOutcome>>();
  private readonly gitInitTasksByProject = new Map<string, Promise<GitInitDecisionOutcome>>();
  private readonly gitInitOutcomesByDecision = new Map<string, GitInitDecisionOutcome>();
  /** Active per-turn force-cancel hooks keyed by abortKey (allows forced steer to penetrate an already-aborted soft steer). */
  private readonly forceCancelHooks = new Map<string, Set<() => void>>();
  /** Currently in-progress tool call IDs per conversationKey (used by StallDetector liveness probe). */
  private readonly activeToolCallsByConv = new Map<string, Set<string>>();
  /** Tracks an actively running `subagent_autowake` turn on `anna:global` so soft user steers wait cleanly instead of killing acceptance mid-flight. */
  private activeAnnaAutoWakeTurn: {
    turnId: string;
    requeueFingerprint: string;
    wasRequeued: boolean;
  } | null = null;
  /** Bounded per-batch re-queue count for force-steered zero-progress Auto-Wake turns. */
  private readonly autoWakeInterruptedRequeueCounts = new Map<string, number>();
  private readonly autoWake: WorkerAutoWakeCoordinator;
  /** Listeners invoked whenever a live turn settles (e.g., idle CLI update scheduler & memory trim). */
  private readonly turnClearedListeners = new Set<(cli?: CliDriverId) => void>();
  /** O-P0-1 / O-P0-3: Optional provider for zero-token `/ports` OOB command summary. */
  private portsSummaryProvider?: () => Promise<string>;

  public setPortsSummaryProvider(provider: () => Promise<string>): void {
    this.portsSummaryProvider = provider;
  }

  private annaService!: AnnaService;
  private planService!: PlanService;
  private lifecycleService!: LifecycleService;
  private arenaService!: ArenaService;
  private schedulerService!: SchedulerService;

  constructor(deps: CommandBusDeps) {
    this.deps = deps;
    this.autoWake = new WorkerAutoWakeCoordinator(
      {
        sqlite: deps.sqlite,
        repos: deps.repos,
        joinCoordinator: deps.joinCoordinator,
        probeEnabled: deps.featureFlags?.v2Probe,
        isStopping: () => this.stopping,
        getActiveTurnId: (id) => this.activeSubAgentTurnId.get(id),
        enqueueAutoWakeToAnnaGlobal: (text, opts) => this.enqueueAutoWakeToAnnaGlobal(text, opts),
        journalQueue: (key) => this.journalQueue(key),
      },
      {
        debounceMs: deps.autoWakeDebounceMs,
        siblingWaitMs: deps.autoWakeSiblingWaitMs,
        siblingMaxWaitMs: deps.autoWakeSiblingMaxWaitMs,
      },
    );
    this.deps.traces?.onStep((scope, item) => this.handleTraceToolBoundary(scope, item));
    this.deps.traces?.onTurnFinish((scope) => this.handleTraceTurnFinish(scope));
  }

  public setAutoWakeDebounceMs(ms: number): void {
    this.autoWake.setTimings({ debounceMs: Math.max(0, Math.floor(ms)) });
  }

  public setAutoWakeTimings(opts: {
    siblingWaitMs?: number;
    siblingMaxWaitMs?: number;
    globalDebounceMs?: number;
  }): void {
    this.autoWake.setTimings({
      ...(opts.globalDebounceMs !== undefined ? { debounceMs: Math.floor(opts.globalDebounceMs) } : {}),
      ...(opts.siblingWaitMs !== undefined ? { siblingWaitMs: Math.floor(opts.siblingWaitMs) } : {}),
      ...(opts.siblingMaxWaitMs !== undefined ? { siblingMaxWaitMs: Math.floor(opts.siblingMaxWaitMs) } : {}),
    });
  }

  /** Alias for {@link setAutoWakeTimings}. */
  public setAutoWakeCoalescingOptions(opts: {
    siblingWaitMs?: number;
    siblingMaxWaitMs?: number;
    globalDebounceMs?: number;
  }): void {
    this.setAutoWakeTimings(opts);
  }

  private clearAllAutoWakeBuffersAndTimers(): void {
    this.autoWake.clearAll();
  }

  /** @deprecated A-10: CommandBus 10s soft-steer layer removed; ACP protocol layer retains 1.5s frame protection. */
  public setSoftSteerTimeoutMs(_ms: number): void {
    // no-op
  }

  /** True when the given conversation currently has >=1 tool call in `running` state. */
  public hasInProgressTool(conversationKey: string): boolean {
    const active = this.activeToolCallsByConv.get(conversationKey);
    return Boolean(active && active.size > 0);
  }

  /** @deprecated A-10: CommandBus soft-steer deferral removed; always returns false. */
  public isSoftSteerPending(_conversationKey: string): boolean {
    return false;
  }

  private handleTraceToolBoundary(scope: AgentTraceScopeDTO, item: AgentTraceItemDTO): void {
    if (item.kind !== "tool") return;
    const conv = conversationKeyFromTraceScope(scope);
    if (!conv) return;
    if (item.status === "running") {
      let set = this.activeToolCallsByConv.get(conv);
      if (!set) {
        set = new Set<string>();
        this.activeToolCallsByConv.set(conv, set);
      }
      set.add(item.id);
      return;
    }
    const set = this.activeToolCallsByConv.get(conv);
    if (set) {
      set.delete(item.id);
      if (set.size === 0) {
        this.activeToolCallsByConv.delete(conv);
      }
    }
  }

  private handleTraceTurnFinish(scope: AgentTraceScopeDTO): void {
    const conv = conversationKeyFromTraceScope(scope);
    if (!conv) return;
    this.activeToolCallsByConv.delete(conv);
  }

  public bindOrchestrators(services: {
    anna: AnnaService;
    plan: PlanService;
    lifecycle: LifecycleService;
    arena: ArenaService;
    scheduler: SchedulerService;
  }): void {
    this.annaService = services.anna;
    this.planService = services.plan;
    this.lifecycleService = services.lifecycle;
    this.arenaService = services.arena;
    this.schedulerService = services.scheduler;

    this.deps.breaker.setAbortAllTurnsHandler(() => this.abortAllTurns());
    this.deps.ptyHub.setInterruptTurnHandler(async (subAgentId) => {
      // HUMAN_TAKEOVER: the user takes the terminal over → a user stop.
      await this.abortSubAgentTurn(subAgentId, USER_ABORT_REASON);
    });
    this.deps.decisionGate.setResumeAfterRestartHandler(async (card, res, opts) => {
      const who = userReference(this.deps.repos.settings.getUserName());
      if (card.subAgentId && (card.sourceKind === "mcp_ask" || card.sourceKind === "acp_permission")) {
        const prompt =
          card.kind === "user_action"
            ? `[ANNA DecisionGate Resumed] 你此前挂起的人工介入提醒卡 #${card.id} 已由${who}确认：【${res.chosenLabel}】，请恢复并继续完成剩余任务。`
            : `[ANNA DecisionGate Resumed] 你此前挂起的决策卡 #${card.id} 已由${who}拍板选定：【${res.chosenLabel}】，请按此决议继续完成剩余开发并调用 anna_submit_handoff。`;
        void this.runSubAgentTurn({ subAgentId: card.subAgentId, prompt });
        return;
      }
      // Two-tier architecture: project-level decision card resolved with no live waiter -> push back to anna:global
      if (!card.subAgentId && card.sourceKind === "mcp_ask" && !isGitInitDecisionCard(card) && !opts?.skipAnnaWake) {
        const proj = this.deps.repos.projects.getById(card.projectId);
        const projName = proj?.name ?? card.projectId;
        const wakeText = [
          `[项目上下文: ${projName} (${card.projectId})]`,
          card.kind === "user_action"
            ? `[人工介入已确认 · #${card.id}] ${who}已对「${card.title}」确认：【${res.chosenLabel}】。请恢复并继续推进后续执行。`
            : `[决策拍板回推 · #${card.id}] ${who}已对「${card.title}」拍板选定：【${res.chosenLabel}】。请据此推进后续执行。`,
        ].join("\n");
        const target: QueueTarget = {
          conversationKey: "anna:global",
          channel: "anna",
          projectId: card.projectId,
          subAgentId: null,
        };
        this.enqueueChat(target, {
          text: wakeText,
          attachments: [],
          mode: "queue",
          routedFrom: "decision_resolved",
        });
        if (!this.isConversationBusy("anna:global")) {
          this.scheduleDrain("anna:global");
        }
      }
    });
    this.deps.decisionGate.setDecisionResolvedHook(async (card, res, opts) => {
      if (isGitInitDecisionCard(card)) {
        const task = this.startGitInitDecisionTask(card.id, card.projectId, res.chosenOptionId);
        if (opts?.awaitSideEffects) {
          await task;
        } else {
          // Never block UI click RPC on `git add` of a big folder; spawn waits via `waitForPendingGitInit`.
          void task;
        }
        return;
      }
      if (card.trustFingerprint?.startsWith("anna_yaml:") && res.chosenOptionId === "approve_trust") {
        const approvedSha = card.trustFingerprint.slice("anna_yaml:".length).trim();
        if (approvedSha) {
          this.deps.repos.projects.setAnnaYamlApprovedSha256(card.projectId, approvedSha);
        }
        return;
      }
      if (card.trustFingerprint?.startsWith("team_member_add:")) {
        const approved =
          res.chosenOptionId === "approve_add_member" ||
          !/(reject|cancel|deny|decline|no)/i.test(res.chosenOptionId);
        if (approved) {
          const requestedRef = card.trustFingerprint.slice("team_member_add:".length).trim();
          const proj = this.deps.repos.projects.getById(card.projectId);
          const role = requestedRef
            ? this.deps.repos.roleProfiles.getByIdOrCode(requestedRef)
            : null;
          if (proj && role) {
            const allRoles = this.deps.repos.roleProfiles.list();
            const baseIds =
              proj.enabledRoles === null
                ? allRoles.map((r) => r.id)
                : [...proj.enabledRoles];
            const nextEnabled = Array.from(new Set([...baseIds, role.id]));
            const updatedProj = this.deps.repos.projects.update(proj.id, {
              enabledRoles: nextEnabled,
            });
            if (updatedProj) {
              const summary = this.deps.projectService.toProjectSummary(updatedProj);
              this.deps.journal.append({
                type: "project.updated",
                projectId: updatedProj.id,
                payload: { project: summary },
              });
            }
          }
        }
        return;
      }
      if (card.sourceKind === "budget_fuse" && res.chosenOptionId === "raise_budget_5") {
        // Legacy per-project budget card: per-project caps are abolished, so resolving is a safe no-op.
      } else if (card.sourceKind === "budget_fuse" && res.chosenOptionId === "raise_global_budget_5") {
        const curSettings = this.deps.repos.settings.getFullSettings();
        const nextLimit = (curSettings.globalBudgetLimitUsd ?? curSettings.globalBudgetUsd) + 5.0;
        const updatedSettings = this.deps.repos.settings.updateFullSettings({
          globalBudgetLimitUsd: nextLimit,
        });
        this.deps.journal.append({
          type: "settings.updated",
          payload: { settings: updatedSettings },
        });
      }
    });

    this.deps.projectService.setGitInitDecisionRequester((projectId, ctx) =>
      this.requestGitInitDecision(projectId, ctx),
    );
    this.lifecycleService.setWorkerHandoffHook((info) => {
      const curTurnId = this.activeSubAgentTurnId.get(info.subAgentId);
      if (curTurnId) {
        this.submittedHandoffTurns.add(`${info.subAgentId}:${curTurnId}`);
      }
      // A-4: When handoff is submitted during a live executing CLI turn, stash the payload and
      // defer the atomic `review` flip + single Auto-Wake until `startSubAgentTurn` settles!
      if (info.deferredToTurnEnd && curTurnId) {
        this.pendingHandoffPayloads.set(`${info.subAgentId}:${curTurnId}`, info);
        return;
      }
      this.notifyAnnaOfWorkerEvent({
        subAgentId: info.subAgentId,
        kind: "handoff",
        summaryMd: info.summaryMd,
        verifyPassed: info.verifyPassed,
        diffStats: info.diffStats,
        scopeViolations: info.scopeViolations,
        unlockedStepIds: info.unlockedStepIds,
      });
    });
    this.lifecycleService.setWorkerAutoWakeInvalidatedHook((subAgentId) => {
      this.invalidatePendingAutoWake(subAgentId);
    });
    this.deps.stallDetector.setLivenessProbe({
      hasLiveTurn: (id) => this.hasLiveSubAgentTurn(id),
      hasInProgressTool: (id) => this.hasInProgressTool(conversationKeyFor("sub_agent", null, id)),
      isProcessAlive: (id) => this.deps.processRegistry.isAlive(id),
      queryJobAccounting: (id) => this.deps.processRegistry.queryAccounting(id),
      probeProcessTreeCpu: (id) => {
        const snap = this.deps.processRegistry.queryAccounting(id);
        if (!snap) return null;
        return {
          totalCpuTimeMs: Number(snap.totalCpuTime100ns) / 10_000,
          activeProcesses: snap.activeProcesses,
        };
      },
      hasSubmittedHandoff: (id) => {
        const curTurnId = this.activeSubAgentTurnId.get(id);
        if (curTurnId && this.submittedHandoffTurns.has(`${id}:${curTurnId}`)) return true;
        const sa = this.deps.repos.subAgents.getById(id);
        return Boolean(sa && sa.status === "review" && sa.handoffSummaryMd);
      },
      hasPendingStallNudge: (id) => {
        const conv = conversationKeyFor("sub_agent", null, id);
        return this.deps.repos.chatQueue.list(conv).some((q) => q.routedFrom === "stall_nudge");
      },
      getDiskActivityToken: (id) => {
        const sa = this.deps.repos.subAgents.getById(id);
        if (!sa) return null;
        const parts: string[] = [];
        const probeStat = (p: string | null | undefined) => {
          if (!p) return;
          try {
            const st = statSync(p);
            parts.push(`${Math.floor(st.mtimeMs)}:${st.size}`);
          } catch {
            // ignore missing path
          }
        };
        probeStat(sa.rawLogPath);
        probeStat(sa.worktreePath);
        if (sa.worktreePath) {
          probeStat(join(sa.worktreePath, ".git"));
          probeStat(join(sa.worktreePath, ".git", "index"));
        }
        return parts.length > 0 ? parts.join("|") : null;
      },
    });
    this.deps.stallDetector.setInactivityAdvisoryHandler((subAgentId, advisory) => {
      const sa = this.deps.repos.subAgents.getById(subAgentId);
      if (!sa) return;
      const min = Math.round(advisory.silentMs / 60_000);
      const log = {
        ts: new Date().toTimeString().slice(0, 8),
        tag: "warn" as const,
        msg: advisory.toolInFlight
          ? `[watchdog] 工具调用已静默 ${min} 分钟（进程存活，可能是长构建/长测试），继续等待，不做干预`
          : `[watchdog] Worker 已静默 ${min} 分钟（进程存活，可能在深度思考/等待），继续等待，不做干预`,
      };
      this.deps.ptyHub.appendStructuredLog(subAgentId, log);
      this.deps.coalescer.pushSubAgentLog(subAgentId, log, sa.projectId);
    });
    this.deps.stallDetector.setStallDeferHandler((subAgentId, action) => {
      const sa = this.deps.repos.subAgents.getById(subAgentId);
      if (!sa || sa.status !== "running" || sa.takeoverActive) return;
      const durationLabel =
        action.silentMs >= 60_000
          ? `${Math.max(1, Math.round(action.silentMs / 60_000))} 分钟`
          : `${Math.max(1, Math.round(action.silentMs / 1000))} 秒`;
      const log = {
        ts: new Date().toTimeString().slice(0, 8),
        tag: "warn" as const,
        msg: `[watchdog][stall_defer] 静默 ${durationLabel} 但子进程树 CPU 仍在活跃增长（+${action.cpuDeltaMs}ms，ActiveProcesses=${action.activeProcesses ?? "unknown"}），自动顺延探活窗口第 ${action.deferCount} 次，不打断当前构建/测试`,
      };
      this.deps.ptyHub.appendStructuredLog(subAgentId, log);
      this.deps.coalescer.pushSubAgentLog(subAgentId, log, sa.projectId);
    });
    this.deps.stallDetector.setStallNudgeHandler((subAgentId, action) => {
      const sa = this.deps.repos.subAgents.getById(subAgentId);
      if (!sa || sa.status !== "running" || sa.takeoverActive) return false;
      if (!this.hasLiveSubAgentTurn(subAgentId)) return false;
      const conv = conversationKeyFor("sub_agent", sa.projectId, sa.id);
      const durationLabel =
        action.silentMs >= 60_000
          ? `${Math.max(1, Math.round(action.silentMs / 60_000))} 分钟`
          : `${Math.max(1, Math.round(action.silentMs / 1000))} 秒`;

      // Non-destructive first nudge when a tool call (e.g. long build/link/test) is in flight:
      // observe & record warning without steer-interrupting the active child command.
      if (action.toolInFlight && action.nudgeCount === 1) {
        const log = {
          ts: new Date().toTimeString().slice(0, 8),
          tag: "warn" as const,
          msg: `[watchdog][stall_nudge] 工具调用进行中且已连续静默 ${durationLabel}（无明显 CPU 增长），第 ${action.nudgeCount}/${action.maxNudges} 次采用非破坏性探活观察，暂不中断运行中的构建/命令（ActiveProcesses=${action.activeProcesses ?? "unknown"}）`,
        };
        this.deps.ptyHub.appendStructuredLog(subAgentId, log);
        this.deps.coalescer.pushSubAgentLog(subAgentId, log, sa.projectId);
        this.deps.journal.append({
          type: "subagent.stallNudge",
          projectId: sa.projectId,
          subAgentId: sa.id,
          payload: {
            subAgentId: sa.id,
            code: sa.code,
            nudgeCount: action.nudgeCount,
            maxNudges: action.maxNudges,
            silentMs: action.silentMs,
            activeProcesses: action.activeProcesses,
            toolInFlight: action.toolInFlight,
          },
        });
        return true;
      }

      // Avoid stacking duplicate stall_nudge items if a previous probe is still waiting to drain.
      if (this.deps.repos.chatQueue.list(conv).some((q) => q.routedFrom === "stall_nudge")) {
        return false;
      }
      const log = {
        ts: new Date().toTimeString().slice(0, 8),
        tag: "warn" as const,
        msg: `[watchdog][stall_nudge] Worker 已连续静默 ${durationLabel}（无明显 CPU 增长），发送第 ${action.nudgeCount}/${action.maxNudges} 次轻量 steer 探活（ActiveProcesses=${action.activeProcesses ?? "unknown"}）`,
      };
      this.deps.ptyHub.appendStructuredLog(subAgentId, log);
      this.deps.coalescer.pushSubAgentLog(subAgentId, log, sa.projectId);
      this.deps.journal.append({
        type: "subagent.stallNudge",
        projectId: sa.projectId,
        subAgentId: sa.id,
        payload: {
          subAgentId: sa.id,
          code: sa.code,
          nudgeCount: action.nudgeCount,
          maxNudges: action.maxNudges,
          silentMs: action.silentMs,
          activeProcesses: action.activeProcesses,
          toolInFlight: action.toolInFlight,
        },
      });
      const probePrompt = [
        `[ANNA Stall Auto-Nudge #${action.nudgeCount}/${action.maxNudges}] 检测到你已连续静默 ${durationLabel} 无任何新输出（子进程树亦无明显 CPU 增长）。`,
        "请立即检查是否卡在挂起的后台命令或等待子进程：若仍在推进请马上回报实时进度（或调用 anna_post_update / anna_update_checklist）；若遇到阻塞请立即说明卡点。",
      ].join("");
      this.enqueueChat(
        {
          conversationKey: conv,
          channel: "sub_agent",
          projectId: sa.projectId,
          subAgentId: sa.id,
        },
        {
          text: probePrompt,
          attachments: [],
          mode: "steer",
          routedFrom: "stall_nudge",
        },
      );
      this.steerConversation(conv, { allowWhileReplying: true });
      return true;
    });
    this.deps.stallDetector.setStallEscalationHandler((subAgentId, action) => {
      const sa = this.deps.repos.subAgents.getById(subAgentId);
      if (!sa || sa.status !== "running" || sa.takeoverActive) return;
      const durationLabel =
        action.silentMs >= 60_000
          ? `${Math.max(1, Math.round(action.silentMs / 60_000))} 分钟`
          : `${Math.max(1, Math.round(action.silentMs / 1000))} 秒`;
      const procLabel = action.activeProcesses !== null ? String(action.activeProcesses) : "unknown";
      const escalateSummary = `[stall/blocked] Worker ${sa.code} 已连续静默 ${durationLabel}，经 ${action.nudgeCount}/${action.maxNudges} 次自动探活仍无任何新输出（ActiveProcesses=${procLabel}${action.toolInFlight ? ", toolInFlight=true" : ""}），疑似假活挂起或后台子进程卡死，请总控立刻介入排查。`;
      const log = {
        ts: new Date().toTimeString().slice(0, 8),
        tag: "err" as const,
        msg: `[watchdog][stall_escalate] ${escalateSummary}`,
      };
      this.deps.ptyHub.appendStructuredLog(subAgentId, log);
      this.deps.coalescer.pushSubAgentLog(subAgentId, log, sa.projectId);
      const proj = this.deps.repos.projects.getById(sa.projectId);
      if (proj) {
        this.deps.taskCardService?.onWorkerProgressUpdate({
          project: proj,
          subAgent: sa,
          phase: "blocked",
          summary: `静默 ${durationLabel}（${action.nudgeCount}/${action.maxNudges} 次探活无响应）`,
        });
      }
      this.notifyAnnaOfWorkerEvent({
        subAgentId: sa.id,
        kind: "blocked",
        errorCategory: "process_error",
        errorCode: "stall_escalated",
        errorLabel: "静默挂起 (stall)",
        errorMessage: escalateSummary,
        summaryMd: escalateSummary,
        stallInfo: {
          silentMs: action.silentMs,
          nudgeCount: action.nudgeCount,
          maxNudges: action.maxNudges,
          activeProcesses: action.activeProcesses,
          toolInFlight: action.toolInFlight,
        },
      });
    });
    this.deps.stallDetector.setInactivityHandler(async (subAgentId, verdict) => {
      const before = this.deps.repos.subAgents.getById(subAgentId);
      if (!before || before.status !== "running" || before.takeoverActive) return;
      const errMsg = verdict?.message ?? "Worker heartbeat inactivity timeout";
      const staleTurnId = this.activeSubAgentTurnId.get(subAgentId);

      // Quadrant 2: Worker already submitted handoff and missed `end_turn` → gentle close without `failed`.
      if (verdict?.kind === "handoff_missed_end_turn") {
        const log = {
          ts: new Date().toTimeString().slice(0, 8),
          tag: "ok" as const,
          msg: `[watchdog] ${errMsg}`,
        };
        this.deps.ptyHub.appendStructuredLog(subAgentId, log);
        this.deps.coalescer.pushSubAgentLog(subAgentId, log, before.projectId);
        await this.terminateSubAgentExecution(subAgentId, WATCHDOG_ABORT_REASON);
        const nextTurnId = this.activeSubAgentTurnId.get(subAgentId);
        if (nextTurnId && nextTurnId !== staleTurnId) return;
        const sa = this.deps.repos.subAgents.getById(subAgentId);
        if (!sa || sa.takeoverActive) return;
        if (sa.status === "running" || sa.status === "waiting") {
          const settled = settleRunningChecklistOnWorkerExit(sa.checklist ?? [], "review");
          const updated = this.deps.repos.subAgents.update(subAgentId, {
            status: "review",
            lastErrorCategory: null,
            lastErrorCode: null,
            lastErrorMessage: null,
            lastErrorRecoveryHint: null,
            lastErrorAt: null,
            lastErrorRecoverable: null,
            ...(settled.changed ? { checklist: settled.items } : {}),
          });
          if (updated) {
            this.deps.journal.append({
              type: "subagent.updated",
              projectId: updated.projectId,
              subAgentId: updated.id,
              payload: { subAgent: updated },
            });
          }
        }
        return;
      }

      // Terminate the live turn + CLI process tree BEFORE converging/retrying, so the DB never says
      // `failed` while a zombie CLI keeps writing to the worktree (→ double-run on re-dispatch).
      await this.terminateSubAgentExecution(subAgentId, WATCHDOG_ABORT_REASON);
      const nextTurnId = this.activeSubAgentTurnId.get(subAgentId);
      if (nextTurnId && nextTurnId !== staleTurnId) return; // a fresh dispatch took over meanwhile
      const sa = this.deps.repos.subAgents.getById(subAgentId);
      if (!sa || sa.status !== "running" || sa.takeoverActive) return;

      // Silent 1x in-place auto-retry for sporadic process crash (`ActiveProcesses=0` / `process_exited`)
      if (verdict?.kind === "process_exited") {
        const retryKey = this.deps.taskCardService?.findActiveCardIdBySubAgent(subAgentId) ?? subAgentId;
        const retriesUsed = this.silentCrashRetryCount.get(retryKey) ?? 0;
        if (retriesUsed < 1) {
          this.silentCrashRetryCount.set(retryKey, retriesUsed + 1);
          const healLog = {
            ts: new Date().toTimeString().slice(0, 8),
            tag: "warn" as const,
            msg: `[self-heal] 检测到可恢复 CLI 闪退（process_exited / ActiveProcesses=0），静默原地续跑第 1/1 次…`,
          };
          this.deps.ptyHub.appendStructuredLog(subAgentId, healLog);
          this.deps.coalescer.pushSubAgentLog(subAgentId, healLog, sa.projectId);
          console.warn(`[annad] [self-heal] ${sa.code}: process_exited (ActiveProcesses=0) → silent in-place retry 1/1`);
          const prevPrompt = this.lastSubAgentPrompt.get(subAgentId) ?? sa.taskSpecMd ?? sa.taskTitle;
          const retryPrompt = [
            "[内部自愈续跑] 检测到上一 CLI 进程意外退出（ActiveProcesses=0），已在原工作区原地自动续跑，请基于当前工作区现状继续完成本轮任务。",
            prevPrompt ? `\n原任务指令：\n${prevPrompt}` : "",
          ].join("");
          void this.runSubAgentTurn({
            subAgentId,
            prompt: retryPrompt,
            isSilentCrashRetry: true,
          }).catch((retryErr) => {
            console.warn(`[annad] [self-heal] ${sa.code} silent retry dispatch error:`, retryErr);
          });
          return;
        }
      }

      const settled = settleRunningChecklistOnWorkerExit(sa.checklist ?? [], "failed");
      const activeReleaseId = sa.activeReleaseId ?? null;
      const updated = this.deps.repos.subAgents.update(subAgentId, {
        status: "failed",
        lastErrorCategory: "process_error",
        lastErrorCode: verdict?.kind === "tool_deadlock" ? "tool_deadlock" : null,
        lastErrorMessage: errMsg,
        lastErrorAt: Date.now(),
        ...(activeReleaseId ? { activeReleaseId: null } : {}),
        ...(settled.changed ? { checklist: settled.items } : {}),
      });
      if (updated) {
        this.deps.journal.append({
          type: "subagent.updated",
          projectId: updated.projectId,
          subAgentId: updated.id,
          payload: { subAgent: updated },
        });
      }
      if (activeReleaseId) {
        this.deps.releaseService?.onReleaseAgentFinished({
          releaseId: activeReleaseId,
          subAgentId,
          succeeded: false,
          errorMessage: errMsg,
        });
      }
      this.notifyAnnaOfWorkerEvent({
        subAgentId,
        kind: "failed",
        errorCategory: "process_error",
        errorMessage: errMsg,
      });
      if (updated) {
        const proj = this.deps.repos.projects.getById(updated.projectId);
        if (proj) {
          this.deps.taskCardService?.onWorkerStatusMirror({
            project: proj,
            subAgent: updated,
            status: "failed",
            feedbackMd: errMsg,
          });
        }
      }
    });
    this.deps.networkRecovery?.setHandlers({
      onNotifySystemMessage: (notice) => this.emitNetworkRecoveryNotice(notice),
      onResumeSession: (record, resumePrompt) => this.resumeInterruptedSession(record, resumePrompt),
      onNetworkRestored: () => {
        this.drainAllIdleQueues();
      },
      onRecoveryExhausted: (record, reason) => this.handleNetworkRecoveryExhausted(record, reason),
    });
    this.deps.mcpGateway.setBridgeLoader(() => this.getMcpBridge());
  }

  private mcpBridgePromise?: Promise<McpOrchestratorBridge>;

  public getMcpBridge(): Promise<McpOrchestratorBridge> {
    if (!this.mcpBridgePromise) {
      this.mcpBridgePromise = this.loadMcpBridge().catch((err) => {
        this.mcpBridgePromise = undefined;
        throw err;
      });
    }
    return this.mcpBridgePromise;
  }

  // ==========================================================================
  // Git init decision (populated non-git folders are never initialized silently)
  // ==========================================================================

  /**
   * Raises the 「此目录不是 Git 仓库」 card for a dev project without git (idempotent: returns the
   * pending card's id when one exists; null when git is ready / not a dev bot).
   */
  public async requestGitInitDecision(
    projectId: string,
    ctx?: { preview?: GitInitPreview | null; note?: string },
  ): Promise<string | null> {
    const project = this.deps.repos.projects.getById(projectId);
    if (!project || project.botKind !== "dev") return null;
    const pendingId = () =>
      this.deps.repos.decisions.listPending(projectId).find((c) => isGitInitDecisionCard(c))?.id ?? null;
    const existing = pendingId();
    if (existing) return existing;
    if (this.gitDecisionInFlight.has(projectId)) return null;
    this.gitDecisionInFlight.add(projectId);
    try {
      if (await isProjectGitReady(project.rootPath)) return null;
      let preview = ctx?.preview;
      if (preview === undefined) {
        preview = await previewProjectGitInit(project.rootPath).catch(() => null);
      }
      const again = pendingId();
      if (again) return again;
      const created = this.deps.decisionGate.createCard(
        buildGitInitDecisionInput({
          projectId,
          rootPath: project.rootPath,
          preview,
          ...(ctx?.note ? { note: ctx.note } : {}),
        }),
      );
      return created.card?.id ?? null;
    } finally {
      this.gitDecisionInFlight.delete(projectId);
    }
  }

  public async waitForPendingGitInit(projectId: string): Promise<void> {
    const task = this.gitInitTasksByProject.get(projectId);
    if (task) {
      await task;
    }
  }

  private startGitInitDecisionTask(
    decisionId: string,
    projectId: string,
    chosenOptionId: string,
  ): Promise<GitInitDecisionOutcome> {
    const existing = this.gitInitTasksByDecision.get(decisionId);
    if (existing) return existing;

    const task = this.handleGitInitDecision(projectId, chosenOptionId)
      .catch((err): GitInitDecisionOutcome => {
        const message = err instanceof Error ? err.message : String(err);
        console.warn(`[annad] git init after decision failed (${projectId}):`, err);
        return {
          action: "failed",
          result: {
            ok: false,
            reason: "git_failed",
            message: `Git 初始化异常：${message}`,
            stagedCount: 0,
            sample: [],
            topLevel: [],
            secretFiles: [],
          },
        };
      })
      .then((outcome) => {
        this.gitInitOutcomesByDecision.set(decisionId, outcome);
        if (this.gitInitOutcomesByDecision.size > 64) {
          const firstKey = this.gitInitOutcomesByDecision.keys().next().value;
          if (firstKey) this.gitInitOutcomesByDecision.delete(firstKey);
        }
        return outcome;
      })
      .finally(() => {
        if (this.gitInitTasksByDecision.get(decisionId) === task) {
          this.gitInitTasksByDecision.delete(decisionId);
        }
        if (this.gitInitTasksByProject.get(projectId) === task) {
          this.gitInitTasksByProject.delete(projectId);
        }
      });

    this.gitInitTasksByDecision.set(decisionId, task);
    this.gitInitTasksByProject.set(projectId, task);
    return task;
  }

  private async handleGitInitDecision(
    projectId: string,
    chosenOptionId: string,
  ): Promise<GitInitDecisionOutcome> {
    const project = this.deps.repos.projects.getById(projectId);
    if (!project) return { action: "project_not_found" };
    if (chosenOptionId !== GIT_INIT_CONFIRM_OPTION) {
      this.postProjectSystemMessage(
        projectId,
        "已选择暂不初始化 Git：目录保持原样，子代理 / 赛马派发不可用（主控仍可只读工作）。之后需要派发子代理时会重新发起此决策。",
        "amber",
      );
      return { action: "skipped" };
    }
    const res = await safeInitProjectGit(project.rootPath);
    if (res.ok && (project.defaultBranch !== res.defaultBranch || project.integrationBranch !== res.defaultBranch)) {
      const updated = this.deps.repos.projects.setBranches(projectId, res.defaultBranch, res.defaultBranch);
      if (updated) {
        this.deps.journal.append({
          type: "project.updated",
          projectId,
          payload: { project: this.deps.projectService.toProjectSummary(updated) },
        });
      }
    }
    if (!res.ok) console.warn(`[annad] git init aborted for ${project.name}: ${res.reason} (${res.stagedCount} files)`);
    const outcome = describeGitInitOutcome(res);
    this.postProjectSystemMessage(projectId, outcome.contentMd, outcome.tone);
    return res.ok ? { action: "initialized", result: res } : { action: "failed", result: res };
  }

  private postProjectSystemMessage(projectId: string, contentMd: string, tone: "green" | "amber" | "red"): void {
    const project = this.deps.repos.projects.getById(projectId);
    const subtag = project ? `${project.name} · Git 初始化` : "Git 初始化";
    this.deps.sqlite.transaction(() => {
      const placeholderSeq = this.deps.journal.getLatestSeqId() + 1;
      const msg = this.deps.repos.messages.create({
        seqId: placeholderSeq,
        channel: "anna",
        projectId,
        senderKind: "system",
        senderName: "SYSTEM",
        subtag,
        tone,
        contentMd,
      });
      const ev = this.deps.journal.append({
        type: "chat.message",
        projectId,
        payload: { message: msg },
      });
      this.deps.sqlite.db.query("UPDATE messages SET seq_id = ? WHERE id = ?").run(ev.seqId, msg.id);
    });
  }

  /**
   * Cleans up any residual legacy Tier-2 `project:<projectId>` recovery/queue state without
   * ever interrupting the global `anna:global` conversation (used by `project.archive`, `bot.archive`, `bot.stop`).
   */
  public cleanupLegacyProjectChannel(projectId: string): void {
    const legacyKey = `project:${projectId}`;
    this.activeToolCallsByConv.delete(legacyKey);
    this.deps.networkRecovery?.cancelSession(legacyKey);
    this.deps.repos.recovery.markCancelled(legacyKey, {
      channel: "project",
      projectId,
      subAgentId: null,
    });
    const ctrl = this.activeTurns.get(legacyKey);
    if (ctrl) {
      ctrl.abort(USER_ABORT_REASON);
      this.activeTurns.delete(legacyKey);
    }
    this.deps.sqlite.transaction(() => {
      if (this.deps.repos.chatQueue.deleteByConversation(legacyKey) > 0) {
        this.journalQueue(legacyKey);
      }
    });
  }

  /**
   * Two-tier Schedule dispatcher (Phase 3B):
   * - Always routes scheduled tasks directly to ANNA (`anna:global`), NEVER `CaptainService` or `channel: 'project'`.
   * - Includes explicit `[项目上下文: <projectName> (<projectId>)]` + `[定时任务 · <scheduleName>]` header when scoped to a project.
   * - Busy-safe & human-priority: if `anna:global` is busy or has queued items, enqueues into `chat_queue`
   *   with `mode: "queue", routedFrom: "schedule_trigger"` (tier-2 priority behind steer & human messages, never interrupts ANNA).
   * - When idle with an empty queue, reserves `anna:global` and executes `annaService.runAnnaTurn` directly
   *   so `sessionMode` (`fresh` | `reuse`) and `resultsTo` (`debrief` | `bot`) work synchronously.
   */
  public async dispatchScheduledTurn(input: {
    targetKind: ScheduleTargetKind;
    projectId: string | null;
    prompt: string;
    scheduleName: string;
    sessionMode: ScheduleSessionMode;
    resultsTo: ScheduleResultsTo;
  }): Promise<string> {
    const project = input.projectId ? this.deps.repos.projects.getById(input.projectId) : null;
    const sourceLabel = project?.name ?? input.projectId ?? "ANNA";
    const header = input.projectId
      ? `[项目上下文: ${sourceLabel} (${input.projectId})]\n[定时任务 · ${input.scheduleName}]`
      : `[定时任务 · ${input.scheduleName}]`;
    const taggedPrompt = `${header}\n${input.prompt}`;
    const convKey = "anna:global";

    // Non-interrupting queue path when ANNA is busy or already has queued messages (human-priority respected!)
    if (this.isConversationBusy(convKey) || this.deps.repos.chatQueue.count(convKey) > 0) {
      const target: QueueTarget = {
        conversationKey: convKey,
        channel: "anna",
        projectId: input.projectId ?? null,
        subAgentId: null,
      };
      this.enqueueChat(target, {
        text: taggedPrompt,
        attachments: [],
        mode: "queue",
        routedFrom: "schedule_trigger",
      });
      if (!this.isConversationBusy(convKey)) {
        this.scheduleDrain(convKey);
      }
      return `(已排队等待 ANNA 当前回合完成后执行：${input.scheduleName})`;
    }

    const turnId = uuidv7("turn");
    this.settlingConversations.delete(convKey);
    this.abortOnRegister.delete(convKey);
    this.reservedConversations.add(convKey);
    let replyText: string;
    try {
      replyText = await this.annaService.runAnnaTurn({
        prompt: taggedPrompt,
        turnId,
        sessionMode: input.sessionMode,
        focusedProjectId: input.projectId ?? null,
      });
    } finally {
      this.settlingConversations.delete(convKey);
      this.reservedConversations.delete(convKey);
      this.abortOnRegister.delete(convKey);
      if (!this.isConversationBusy(convKey)) {
        this.activeToolCallsByConv.delete(convKey);
      }
      this.scheduleDrain(convKey);
    }

    if (input.resultsTo === "debrief" && input.projectId) {
      this.deps.sqlite.transaction(() => {
        const placeholderSeq = this.deps.journal.getLatestSeqId() + 1;
        const msg = this.deps.repos.messages.create({
          seqId: placeholderSeq,
          channel: "anna",
          projectId: input.projectId,
          senderKind: "anna",
          senderName: "ANNA · 定时简报",
          subtag: `${sourceLabel} · ${input.scheduleName}`,
          tone: "accent",
          contentMd: `**[定时自动化简报 · ${sourceLabel} / ${input.scheduleName}]**\n\n${replyText}`,
        });
        const ev = this.deps.journal.append({
          type: "chat.message",
          projectId: input.projectId!,
          payload: { message: msg },
        });
        this.deps.sqlite.db
          .query("UPDATE messages SET seq_id = ? WHERE id = ?")
          .run(ev.seqId, msg.id);
      });
    }

    return replyText;
  }

  // ==========================================================================
  // Model catalog (anna_list_models) & modelId validation
  // ==========================================================================

  private async cliSupply(): Promise<CliSupplyItemDTO[]> {
    return this.deps.listCliSupply ? await this.deps.listCliSupply() : [];
  }

  /** Read-only catalog: per CLI its model ids / labels / thinking levels (what modelId must be). */
  public async listModels(input: { cli?: CliDriverId }): Promise<unknown> {
    const items = (await this.cliSupply()).filter((i) => !input.cli || i.id === input.cli);
    return {
      clis: items.map((i) => ({
        cli: i.id,
        displayName: i.displayName,
        installed: i.installed,
        defaultModelId: i.defaultModelId ?? null,
        models: i.models.map((m) => ({
          id: m.id,
          label: m.label,
          ...(m.thinkingLevels && m.thinkingLevels.length > 0 ? { thinkingLevels: m.thinkingLevels } : {}),
        })),
      })),
      thinkingLevels: THINKING_LEVELS,
      usage:
        "Pass `modelId` = an exact `id` above (on the project's / worker's CLI) and `thinking` separately. " +
        "E.g. \"neon high\" → modelId of the Neon model (such as gemini-4-neon) + thinking \"high\".",
    };
  }

  /**
   * Validates a requested model against the CLI's catalog (same source as `anna_list_models`).
   * Accepts an exact id, a label, or a merged `<id>-<thinking>` id (split into id + thinking).
   * Unknown ids throw, listing the valid ids — never a silent fallback to the CLI default.
   */
  public async validateModelChoice(
    cli: CliDriverId,
    modelId: string | null | undefined,
    thinking: ThinkingLevel | null | undefined,
  ): Promise<{ modelId?: string; thinking?: ThinkingLevel }> {
    const wanted = (modelId ?? "").trim();
    const think = thinking ?? undefined;
    if (!wanted) return think ? { thinking: think } : {};
    const supply = (await this.cliSupply()).find((i) => i.id === cli);
    const models = supply?.models ?? [];
    return validateModelInCatalog(cli, wanted, think, models, {
      requireNonEmptyCatalog: true,
    });
  }

  /**
   * Resolves the known model catalog for `cli` used by `chat.switchCli`:
   * - Prefers explicit `settings.modelCatalog[cli]` when populated (supports isolated tests too);
   * - Otherwise consults `cliSupply` for real CLIs (skipped when a test fixture override is installed
   *   so fixture tests never leak host CLI catalogs).
   */
  private async resolveKnownSwitchModels(cli: CliDriverId): Promise<ModelCatalogChoiceEntry[]> {
    const fullSettings = this.deps.repos.settings.getFullSettings();
    const configured = fullSettings.modelCatalog?.[cli];
    if (Array.isArray(configured) && configured.length > 0) {
      return configured;
    }
    if (this.deps.driverFactory.hasDriverOverride(cli)) {
      return [];
    }
    const supply = (await this.cliSupply()).find((i) => i.id === cli);
    return supply?.models ?? [];
  }

  public registerForceCancel(key: string, fn: () => void): () => void {
    let set = this.forceCancelHooks.get(key);
    if (!set) {
      set = new Set();
      this.forceCancelHooks.set(key, set);
    }
    set.add(fn);
    return () => {
      const cur = this.forceCancelHooks.get(key);
      if (cur?.delete(fn) && cur.size === 0) {
        this.forceCancelHooks.delete(key);
      }
    };
  }

  public registerAbortController(key: string, ctrl: AbortController): void {
    const existing = this.activeTurns.get(key);
    if (existing) {
      existing.abort();
    }
    this.activeTurns.set(key, ctrl);
    let live = this.liveTurns.get(key);
    if (!live) {
      live = new Set();
      this.liveTurns.set(key, live);
    }
    live.add(ctrl);
    const conv = conversationOfAbortKey(key);
    const pendingReason = conv ? this.abortOnRegister.get(conv) : undefined;
    if (conv && pendingReason !== undefined) {
      this.abortOnRegister.delete(conv);
      ctrl.abort(pendingReason);
    }
  }

  /** Marks an active turn (keyed by abortKey, optionally bound to a specific controller) as streaming visible reply text. */
  public markTurnReplying(key: string, ctrl?: AbortController): void {
    if (ctrl) {
      this.replyingControllers.add(ctrl);
      return;
    }
    const active = this.activeTurns.get(key);
    if (active && !active.signal.aborted) {
      this.replyingControllers.add(active);
    }
    const live = this.liveTurns.get(key);
    if (live) {
      for (const c of live) {
        if (!c.signal.aborted) this.replyingControllers.add(c);
      }
    }
  }

  /** Clears replying marker when a turn transitions back into an active tool call after brief narration text. */
  public clearTurnReplying(key: string, ctrl?: AbortController): void {
    if (ctrl) {
      this.replyingControllers.delete(ctrl);
      return;
    }
    const active = this.activeTurns.get(key);
    if (active) this.replyingControllers.delete(active);
    const live = this.liveTurns.get(key);
    if (live) {
      for (const c of live) this.replyingControllers.delete(c);
    }
  }

  /**
   * Determines whether a user steer / queue-promote request MUST be safely downgraded to priority-head
   * queue (`mode: "queue"`, `prioritized: true`) rather than aborting the active turn:
   * - `"settling"`: CLI execution already exited and the daemon is only persisting / unwinding.
   * Active turns that are still executing (including when `isTurnReplying` is true) are NEVER
   * silently downgraded here — explicit Steer / Promote genuinely interrupts them via driver cancel.
   */
  public resolveSteerDeferReason(
    conversationKey: string,
    _hasLiveTurnOverride?: boolean,
  ): ChatQueueDeferReason | null {
    if (this.isTurnSettling(conversationKey)) {
      return "settling";
    }
    return null;
  }

  /** Returns true when the conversation's active live turn has already begun emitting non-empty assistant reply text. */
  public isTurnReplying(key: string): boolean {
    const active = this.activeTurns.get(key);
    if (active && !active.signal.aborted && this.replyingControllers.has(active)) {
      return true;
    }
    const live = this.liveTurns.get(key);
    if (live) {
      for (const c of live) {
        if (!c.signal.aborted && this.replyingControllers.has(c)) {
          return true;
        }
      }
    }
    return false;
  }

  /** Marks an active turn as already past `driver.runTurn` (persisting reply / unwinding); immune to steer abort. */
  public markTurnSettling(key: string, ctrl?: AbortController): void {
    if (ctrl) {
      this.settlingControllers.add(ctrl);
    } else {
      const active = this.activeTurns.get(key);
      if (active) this.settlingControllers.add(active);
      const live = this.liveTurns.get(key);
      if (live) {
        for (const c of live) this.settlingControllers.add(c);
      }
    }
    const conv = conversationOfAbortKey(key);
    if (conv) {
      this.settlingConversations.add(conv);
      const pendingReason = this.abortOnRegister.get(conv);
      if (pendingReason === STEER_ABORT_REASON || pendingReason === STEER_FORCE_ABORT_REASON) {
        this.abortOnRegister.delete(conv);
      }
    }
  }

  /** True when the conversation's active turn has already exited CLI execution and is only persisting / unwinding. */
  public isTurnSettling(conversationKey: string): boolean {
    if (this.settlingConversations.has(conversationKey)) return true;
    const key = abortKeyOfConversation(conversationKey);
    const live = this.liveTurns.get(key);
    if (live && live.size > 0) {
      let allSettling = true;
      for (const c of live) {
        if (!this.settlingControllers.has(c)) {
          allSettling = false;
          break;
        }
      }
      if (allSettling) return true;
    }
    return false;
  }

  private recordDrainedQueueItem(
    queueId: string,
    conversationKey: string,
    turnId: string,
    message: MessageDTO | null,
  ): void {
    this.recentlyDrainedByQueueId.set(queueId, { conversationKey, turnId, message });
    if (this.recentlyDrainedByQueueId.size > 128) {
      const oldest = this.recentlyDrainedByQueueId.keys().next().value;
      if (oldest !== undefined) {
        this.recentlyDrainedByQueueId.delete(oldest);
      }
    }
  }

  public clearAbortController(key: string, ctrl: AbortController): void {
    if (this.activeTurns.get(key) === ctrl) {
      this.activeTurns.delete(key);
    }
    const live = this.liveTurns.get(key);
    if (live?.delete(ctrl) && live.size === 0) {
      this.liveTurns.delete(key);
      // A turn of this conversation really ended (ok / error / aborted) → clear any stale tool-call
      // markers (prevents leaked running tools from delaying future steers), guarantee no lingering
      // running trace turn remains for this scope, and drain its queue.
      const conv = conversationOfAbortKey(key);
      if (conv) {
        // If `reservedConversations` is still held until `runQueuedConversationTurn.finally` microtask,
        // mark `conv` settling and strip any steer `abortOnRegister` so a concurrent steer in this gap
        // cannot poison the next turn.
        if (this.reservedConversations.has(conv)) {
          this.settlingConversations.add(conv);
          const pendingReason = this.abortOnRegister.get(conv);
          if (pendingReason === STEER_ABORT_REASON || pendingReason === STEER_FORCE_ABORT_REASON) {
            this.abortOnRegister.delete(conv);
          }
        }
        this.activeToolCallsByConv.delete(conv);
        this.reconcileEndedTurnScope(conv, {
          stopReason: ctrl.signal.aborted ? "cancelled" : "process_exit",
          exitCode: 0,
        });
        this.scheduleDrain(conv);
      }
      this.notifyTurnCleared(this.resolveCliForAbortKey(key));
    }
  }

  /** Subscribe to live turn completion notifications (used by idle CLI auto-updater & idle-drain upgrades). */
  public onTurnCleared(listener: (cli?: CliDriverId) => void): () => void {
    this.turnClearedListeners.add(listener);
    return () => {
      this.turnClearedListeners.delete(listener);
    };
  }

  /** Number of distinct active turns/reservations currently executing across all channels. */
  public countActiveTurns(): number {
    const keys = new Set<string>([
      ...this.liveTurns.keys(),
      ...this.activeTurns.keys(),
      ...this.reservedConversations.values(),
    ]);
    return keys.size;
  }

  public hasActiveTurns(): boolean {
    return this.countActiveTurns() > 0;
  }

  /**
   * Enables/disables the idle-drain barrier (Multica `claimBarrier` pattern) so queued turns do not
   * start while a `when_idle` full-stack upgrade is waiting for the last active turn to finish.
   */
  public setUpdateDrainBarrier(active: boolean): void {
    const prev = this.updateDrainBarrier;
    this.updateDrainBarrier = active;
    if (prev && !active && !this.stopping) {
      this.resumeQueues();
    }
  }

  /**
   * Returns `true` if any active ANNA / Project Captain / Sub-Agent / Meeting turn
   * is currently executing on `cli`.
   */
  public isCliActive(cli: CliDriverId): boolean {
    const keys = new Set<string>([...this.liveTurns.keys(), ...this.activeTurns.keys()]);
    for (const key of keys) {
      if (this.resolveCliForAbortKey(key) === cli) return true;
    }
    return false;
  }

  private resolveCliForAbortKey(key: string): CliDriverId | undefined {
    try {
      if (key === "anna:global") {
        return this.deps.repos.settings.get().annaCliDriver;
      }
      if (key.startsWith("project:")) {
        const projectId = key.slice("project:".length);
        const proj = this.deps.repos.projects.getById(projectId);
        return proj?.modelConfig?.cli ?? proj?.modelConfig?.provider ?? proj?.orchestratorCli;
      }
      if (key.startsWith("sub_agent:")) {
        const subAgentId = key.slice("sub_agent:".length);
        const sa = this.deps.repos.subAgents.getById(subAgentId);
        return sa?.cliDriver;
      }
    } catch {
      // ignore lookup errors during shutdown
    }
    return undefined;
  }

  private notifyTurnCleared(cli?: CliDriverId): void {
    for (const listener of this.turnClearedListeners) {
      try {
        listener(cli);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  /** Returns IDs of sub-agents currently holding an active or reserved turn in CommandBus. */
  public listActiveSubAgentIds(): string[] {
    const ids = new Set<string>();
    for (const key of this.activeTurns.keys()) {
      if (key.startsWith("sub_agent:")) {
        ids.add(key.slice("sub_agent:".length));
      }
    }
    for (const id of this.activeSubAgentTurnId.keys()) {
      ids.add(id);
    }
    for (const convKey of this.reservedConversations) {
      if (convKey.startsWith("subagent:")) {
        ids.add(convKey.slice("subagent:".length));
      }
    }
    return [...ids];
  }

  /** True when global ANNA currently holds an active or reserved turn. */
  public isAnnaActive(): boolean {
    return (
      this.activeTurns.has("anna:global") ||
      this.reservedConversations.has("anna:global") ||
      this.deps.repos.settings.get().annaStatus === "running"
    );
  }

  /** `reason` = {@link USER_ABORT_REASON} when the user stopped it (reply marked `meta.interrupted: "user"`). */
  public async abortSubAgentTurn(subAgentId: string, reason?: string): Promise<boolean> {
    const convKey = conversationKeyFor("sub_agent", null, subAgentId);
    this.activeToolCallsByConv.delete(convKey);
    if (reason !== DAEMON_SHUTDOWN_ABORT_REASON) {
      this.deps.networkRecovery?.cancelSession(convKey);
      const sa = this.deps.repos.subAgents.getById(subAgentId);
      this.deps.repos.recovery.markCancelled(convKey, {
        channel: "sub_agent",
        projectId: sa?.projectId ?? null,
        subAgentId,
      });
    }
    const key = `sub_agent:${subAgentId}`;
    const ctrl = this.activeTurns.get(key);
    if (ctrl) {
      if (reason === undefined) ctrl.abort();
      else ctrl.abort(reason);
      this.activeTurns.delete(key);
      return true;
    }
    if (this.reservedConversations.has(key)) {
      this.abortOnRegister.set(key, reason ?? USER_ABORT_REASON);
      return true;
    }
    return false;
  }

  /** True when a Worker turn is registered (live) or reserved (driver still resolving). */
  public getActiveSubAgentTurnId(subAgentId: string): string | undefined {
    return this.activeSubAgentTurnId.get(subAgentId);
  }

  public hasLiveSubAgentTurn(subAgentId: string): boolean {
    const key = `sub_agent:${subAgentId}`;
    const live = this.liveTurns.get(key);
    if (live && live.size > 0) return true;
    if (this.activeTurns.has(key) || this.activeSubAgentTurnId.has(subAgentId)) return true;
    return (
      this.reservedConversations.has(key) ||
      this.reservedConversations.has(conversationKeyFor("sub_agent", null, subAgentId))
    );
  }

  /**
   * Hard-terminates a Worker's execution: detaches the current turn (so its late completion can never
   * overwrite the status set by the caller), aborts every live controller, fires force-cancel hooks
   * and kills the whole CLI process tree. Used whenever the daemon declares a running Worker dead.
   */
  public async terminateSubAgentExecution(subAgentId: string, reason: string = WATCHDOG_ABORT_REASON): Promise<void> {
    const key = `sub_agent:${subAgentId}`;
    this.activeSubAgentTurnId.delete(subAgentId);
    this.activeSubAgentFastshHash.delete(subAgentId);
    for (const ctrl of Array.from(this.liveTurns.get(key) ?? [])) {
      if (!ctrl.signal.aborted) ctrl.abort(reason);
    }
    await this.abortSubAgentTurn(subAgentId, reason);
    for (const fn of Array.from(this.forceCancelHooks.get(key) ?? [])) {
      try {
        fn();
      } catch {
        // ignore hook errors
      }
    }
    await this.deps.processRegistry.kill(subAgentId).catch(() => {});
  }

  public async abortAllTurns(options?: { forShutdown?: boolean }): Promise<string[]> {
    const pausedAgentIds: string[] = [];
    this.abortOnRegister.clear();
    this.activeToolCallsByConv.clear();
    this.clearAllAutoWakeBuffersAndTimers();
    for (const [key, ctrl] of Array.from(this.activeTurns.entries())) {
      if (options?.forShutdown) {
        ctrl.abort(DAEMON_SHUTDOWN_ABORT_REASON);
      } else {
        ctrl.abort();
      }
      this.activeTurns.delete(key);
      if (key.startsWith("sub_agent:")) {
        const id = key.slice("sub_agent:".length);
        pausedAgentIds.push(id);
        if (!options?.forShutdown) {
          const cur = this.deps.repos.subAgents.getById(id);
          const settled = settleRunningChecklistOnWorkerExit(cur?.checklist ?? [], "waiting");
          const sa = this.deps.repos.subAgents.update(id, {
            status: "waiting",
            ...(settled.changed ? { checklist: settled.items } : {}),
          });
          if (sa) {
            this.deps.journal.append({
              type: "subagent.updated",
              projectId: sa.projectId,
              subAgentId: sa.id,
              payload: { subAgent: sa },
            });
            const proj = this.deps.repos.projects.getById(sa.projectId);
            if (proj) {
              this.deps.taskCardService?.onWorkerStatusMirror({
                project: proj,
                subAgent: sa,
                status: "waiting",
              });
            }
          }
        }
      }
    }
    return pausedAgentIds;
  }

  public async abortChannel(input: {
    channel: ChatChannel;
    projectId?: string;
    subAgentId?: string;
    meetingId?: string;
  }): Promise<{ aborted: boolean }> {
    const effectiveChannel: ChatChannel =
      input.channel === "project" && !this.activeTurns.has(`project:${input.projectId}`) && !this.reservedConversations.has(`project:${input.projectId}`)
        ? "anna"
        : input.channel;
    const key =
      effectiveChannel === "anna"
        ? "anna:global"
        : effectiveChannel === "project"
          ? `project:${input.projectId}`
          : effectiveChannel === "sub_agent"
            ? `sub_agent:${input.subAgentId}`
            : `meeting:${input.meetingId}`;
    const convForCancel = conversationOfAbortKey(key);
    if (convForCancel) {
      this.activeToolCallsByConv.delete(convForCancel);
      this.deps.networkRecovery?.cancelSession(convForCancel);
      const parsed = parseConversationKey(convForCancel);
      if (parsed) {
        const sa =
          parsed.channel === "sub_agent" && parsed.id
            ? this.deps.repos.subAgents.getById(parsed.id)
            : null;
        this.deps.repos.recovery.markCancelled(convForCancel, {
          channel: parsed.channel,
          projectId:
            parsed.channel === "project"
              ? parsed.id
              : parsed.channel === "sub_agent"
                ? (sa?.projectId ?? input.projectId ?? null)
                : null,
          subAgentId: parsed.channel === "sub_agent" ? parsed.id : null,
        });
      }
    }
    const ctrl = this.activeTurns.get(key);
    if (ctrl) {
      // chat.abort / bot.stop / bot.archive: always a user stop (partial reply kept, marked interrupted).
      ctrl.abort(USER_ABORT_REASON);
      this.activeTurns.delete(key);
      return { aborted: true };
    }
    // Dispatched & reserved, but still in pre-register phase (e.g. git status / driver resolution) → abort on register.
    const conv = conversationOfAbortKey(key);
    if (conv && this.reservedConversations.has(conv)) {
      this.abortOnRegister.set(conv, USER_ABORT_REASON);
      return { aborted: true };
    }
    return { aborted: false };
  }

  private attachmentUrlCtx() {
    const httpUrl = this.deps.getHttpUrl();
    const authToken = this.deps.getAuthToken?.();
    return httpUrl && authToken ? { httpUrl, authToken } : undefined;
  }

  private materializeAttachments(attachments?: ChatAttachmentDTO[]): ChatAttachmentDTO[] {
    return materializeSafeAttachments(
      this.deps.paths.uploadsDir,
      attachments,
      this.attachmentUrlCtx(),
    );
  }

  private formatPromptWithAttachments(
    text: string,
    attachments: ChatAttachmentDTO[],
    mentions?: string[],
  ): string {
    let out = text;
    if (mentions && mentions.length > 0) {
      const normalized = Array.from(
        new Set(mentions.map((m) => (m.startsWith("@") ? m : `@${m}`))),
      );
      out = `[Mentions: ${normalized.join(", ")}]\n${out}`;
    }
    if (attachments.length === 0) return out;
    const lines = attachments.map((a) => {
      const transcodedPng =
        a.kind === "image" && a.path && /\.bmp$/i.test(a.path)
          ? resolveUploadFilePathFromPreviewUrl(this.deps.paths.uploadsDir, a.previewUrl)
          : null;
      const pngHint =
        transcodedPng && transcodedPng.toLowerCase() !== (a.path ?? "").toLowerCase()
          ? `, readable-png: ${transcodedPng}`
          : "";
      return `- [${a.kind}] ${a.name}${a.path ? ` (path: ${a.path}${pngHint})` : ""}${a.mimeType ? ` [${a.mimeType}]` : ""}`;
    });
    return `${out}\n\n[Attached Files]\n${lines.join("\n")}`;
  }

  /**
   * Unified 4-channel `chat.send` router (with optional Composer attachments & @mentions persisted & forwarded to CLI).
   *
   * ANNA / project / sub-agent conversations are serialized with a persistent queue: while a turn runs,
   * `deliveryMode: "queue"` (default) parks the message in `chat_queue` (no human message yet) and
   * `"steer"` parks it at the head and gracefully aborts the running turn. When a turn ends, the queue
   * drains in the same session (see {@link drainConversation}). Meetings / group chats are not queued.
   */
  public async sendChat(input: {
    channel: ChatChannel;
    projectId?: string;
    subAgentId?: string;
    meetingId?: string;
    text: string;
    attachments?: ChatAttachmentDTO[];
    mentions?: string[];
    sidechatContext?: PluginSidechatContext;
    deliveryMode?: ChatDeliveryMode;
    routedFrom?: ChatRoutedFrom;
    newSession?: boolean;
    /** P0-02: Caller principal for enforcing RBAC on OOB control commands. */
    principal?: RpcPrincipal;
    /** Internal guard preventing `/steer` from recursively triggering a second OOB command. */
    suppressOob?: boolean;
  }): Promise<{
    message: MessageDTO | null;
    turnId: string | null;
    queued: ChatQueueItemDTO | null;
    deferredToQueue?: boolean;
    deferReason?: ChatQueueDeferReason;
  }> {
    // Two-tier transparent redirect (Phase 2 P2-4):
    // Any legacy `channel: "project"` or `routedFrom` ("anna_console_direct" | "anna_briefing_followup")
    // request is transparently redirected to `anna:global` with `[项目上下文: <projectName> (<projectId>)]`
    // instead of invoking retired Tier 2 `CaptainService.runCaptainTurn`.
    let channel: ChatChannel = input.channel;
    let resolvedProjectId = input.projectId ?? null;
    let redirectedFromProject: { projectId: string; projectName: string } | null = null;
    const isLegacyProjectRoute =
      input.channel === "project" ||
      input.routedFrom === "anna_console_direct" ||
      input.routedFrom === "anna_briefing_followup";

    if (isLegacyProjectRoute) {
      if (!input.projectId) {
        throw new AnnaRpcError(
          "INVALID_PARAMS",
          "projectId is required when channel='project' or routedFrom targets a project",
          JSON_RPC_ERRORS.INVALID_PARAMS,
        );
      }
      const proj = this.deps.repos.projects.getById(input.projectId);
      if (!proj) {
        throw new AnnaRpcError("NOT_FOUND", `Project not found: ${input.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
      }
      redirectedFromProject = { projectId: proj.id, projectName: proj.name };
      channel = "anna";
      resolvedProjectId = proj.id;
    }
    const hasAttachments = Array.isArray(input.attachments) && input.attachments.length > 0;
    const oob = !hasAttachments && !input.suppressOob ? parseOobCommand(input.text) : null;
    if (!oob && this.deps.breaker.isActive()) {
      this.deps.breaker.assertNotTripped();
    }

    // Validate routing targets
    let resolvedMeetingId = input.meetingId ?? null;
    let resolvedCli: CliDriverId | undefined;
    if (channel === "anna") {
      resolvedCli = this.deps.repos.settings.get().annaCliDriver;
    }
    if (channel === "sub_agent") {
      if (!input.subAgentId) {
        throw new AnnaRpcError("INVALID_PARAMS", "subAgentId is required for channel='sub_agent'", JSON_RPC_ERRORS.INVALID_PARAMS);
      }
      const sa = this.deps.repos.subAgents.getById(input.subAgentId);
      if (!sa) {
        throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${input.subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
      }
      this.assertSubAgentRunnable(sa);
      resolvedProjectId = sa.projectId;
      resolvedCli = sa.cliDriver;
    }
    if (channel === "meeting") {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "Topic huddle meeting channel has been retired in ANNA personal edition",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    // O-P0-1: Zero-token Out-of-Band (OOB) control commands bypass breaker, queue, and LLM turns.
    if (oob) {
      const effectivePrincipal = input.principal ?? DEFAULT_LOCAL_PRINCIPAL;
      if (oob.command === "steer") {
        // P0-02: Enforce chat.abort / chat.send permission and NEVER re-trigger OOB parsing on steered payload!
        const steerAccess = evaluateRpcAccess("chat.abort", effectivePrincipal);
        if (!steerAccess.allowed) {
          throw new AnnaRpcError(
            "FORBIDDEN",
            steerAccess.reason ?? "Forbidden: role lacks permission for /steer",
            JSON_RPC_ERRORS.FORBIDDEN,
          );
        }
        const steerText = oob.argsText.trim();
        if (!steerText) {
          const msg = this.createOobSystemMessage({
            channel,
            projectId: resolvedProjectId,
            subAgentId: channel === "sub_agent" ? (input.subAgentId ?? null) : null,
            command: oob.command,
            ok: false,
            text: "用法：`/steer <新指令>`（立即打断当前运行回合并转向新指令）",
          });
          return { message: msg, turnId: null, queued: null };
        }
        return this.sendChat({
          ...input,
          text: steerText,
          deliveryMode: "steer",
          suppressOob: true,
        });
      }
      return this.executeOobCommand({
        oob,
        channel,
        projectId: resolvedProjectId,
        subAgentId: channel === "sub_agent" ? (input.subAgentId ?? null) : null,
        principal: effectivePrincipal,
      });
    }

    this.deps.breaker.assertNotTripped(resolvedProjectId ?? undefined, resolvedCli);
    if (channel === "anna" && resolvedCli) {
      assertCliProviderEnabled(
        resolvedCli,
        this.deps.repos.settings.getFullSettings().providerConfigs,
      );
    }

    const effectivePrincipal = input.principal ?? DEFAULT_LOCAL_PRINCIPAL;
    if (input.newSession && channel === "anna") {
      // R2-P1-11: Enforce chat.resetSession permission when caller requests `newSession: true`
      const resetAccess = evaluateRpcAccess("chat.resetSession", effectivePrincipal);
      if (!resetAccess.allowed) {
        throw new AnnaRpcError(
          "FORBIDDEN",
          resetAccess.reason ?? "Forbidden: role lacks permission for chat.resetSession",
          JSON_RPC_ERRORS.FORBIDDEN,
        );
      }
      await this.resetSession({
        channel: "anna",
        ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
        archiveCompleted: true,
      });
    }

    if (input.deliveryMode === "steer") {
      // R2-P1-11: Enforce chat.abort permission when caller requests `deliveryMode: "steer"`
      const steerAccess = evaluateRpcAccess("chat.abort", effectivePrincipal);
      if (!steerAccess.allowed) {
        throw new AnnaRpcError(
          "FORBIDDEN",
          steerAccess.reason ?? "Forbidden: role lacks permission for steer/chat.abort",
          JSON_RPC_ERRORS.FORBIDDEN,
        );
      }
    }

    const materializedAttachments = this.materializeAttachments(input.attachments);
    const mentions =
      input.mentions && input.mentions.length > 0
        ? Array.from(new Set(input.mentions.map((m) => m.replace(/^@/, ""))))
        : undefined;
    const clampedSidechatContext = input.sidechatContext
      ? clampSidechatContext(input.sidechatContext)
      : undefined;

    const target: QueueTarget = {
      conversationKey: conversationKeyFor(channel, resolvedProjectId, input.subAgentId),
      channel,
      projectId: resolvedProjectId,
      subAgentId: channel === "sub_agent" ? input.subAgentId! : null,
    };
    const conv = target.conversationKey;
    // User explicitly sent a new message to an idle/suspended conversation -> cancel pending network auto-recovery.
    // Never cancel an actively running turn's recovery ledger when simply queueing a follow-up behind it!
    if (!this.isConversationBusy(conv)) {
      this.deps.networkRecovery?.cancelSession(conv);
    }
    const mode: ChatDeliveryMode =
      input.deliveryMode ?? this.deps.repos.settings.getFullSettings().defaultBusySendMode ?? "steer";
    const enqueue = (override?: { mode?: ChatDeliveryMode; prioritize?: boolean }) =>
      this.enqueueChat(target, {
        text: input.text,
        attachments: materializedAttachments,
        mentions,
        sidechatContext: clampedSidechatContext,
        mode: override?.mode ?? mode,
        routedFrom: input.routedFrom ?? null,
        prioritize: override?.prioritize,
      });

    // 1. A turn is running on this conversation → queue (or steer: head of queue + graceful abort).
    //    Only when the active turn is already settling (post-CLI teardown) do we downgrade cleanly
    //    to high-priority `mode: "queue"` so it runs first without leaving a ghost `steering` bar
    //    or poisoning `abortOnRegister`. Active turns (even while replying) genuinely steer-interrupt.
    if (this.isConversationBusy(conv)) {
      const inflightDrain = this.activeDrains.get(conv);
      if (inflightDrain) {
        const queued = enqueue();
        await inflightDrain;
        const stillQueued = this.deps.repos.chatQueue.getById(queued.id);
        if (!stillQueued) {
          const dispatched = this.recentlyDrainedByQueueId.get(queued.id);
          return {
            message: dispatched?.message ?? null,
            turnId: dispatched?.turnId ?? null,
            queued: null,
          };
        }
        if (this.isConversationBusy(conv)) {
          if (mode === "steer") {
            const deferReason = this.resolveSteerDeferReason(conv);
            if (deferReason) {
              const downgraded = this.deps.sqlite.transaction(() => {
                const it = this.deps.repos.chatQueue.promoteToQueueHead(stillQueued.id);
                if (it) this.journalQueue(conv);
                return it;
              });
              return {
                message: null,
                turnId: null,
                queued: downgraded ?? stillQueued,
                deferredToQueue: true,
                deferReason,
              };
            }
            this.steerConversation(conv);
          }
        } else if (!this.pausedByBreaker.has(conv)) {
          this.scheduleDrain(conv);
        }
        return { message: null, turnId: null, queued: stillQueued };
      }
      const deferReason = mode === "steer" ? this.resolveSteerDeferReason(conv) : null;
      if (mode === "steer" && deferReason) {
        const queued = enqueue({ mode: "queue", prioritize: true });
        console.log(
          `[annad] steer downgraded to priority queue on ${conv}: reason=${deferReason}`,
        );
        if (!this.isConversationBusy(conv) && !this.pausedByBreaker.has(conv)) {
          this.scheduleDrain(conv);
        }
        return { message: null, turnId: null, queued, deferredToQueue: true, deferReason };
      }
      const queued = enqueue();
      if (mode === "steer") this.steerConversation(conv);
      const stillQueued = this.deps.repos.chatQueue.getById(queued.id);
      if (!stillQueued) {
        const dispatched = this.recentlyDrainedByQueueId.get(queued.id);
        return {
          message: dispatched?.message ?? null,
          turnId: dispatched?.turnId ?? null,
          queued: null,
        };
      }
      if (!this.isConversationBusy(conv) && !this.pausedByBreaker.has(conv)) {
        this.scheduleDrain(conv);
      }
      return { message: null, turnId: null, queued: stillQueued };
    }

    // 2. Idle, but items are still pending (paused / persisted across a restart) → keep the order:
    //    append, then drain (may merge this message with the pending ones into one turn).
    if (this.deps.repos.chatQueue.count(conv) > 0) {
      const queued = enqueue();
      const started = await (this.activeDrains.get(conv) ?? this.drainConversation(conv));
      const mine = started?.messages.find((m) => m.meta?.queueId === queued.id) ?? null;
      if (started && mine) return { message: mine, turnId: started.turnId, queued: null };
      // Re-check authoritative DB state: NEVER fall back to `?? queued` if a concurrent drain
      // already dequeued & dispatched `queued` (would resurrect a ghost item in QueueStrip!).
      const stillQueued = this.deps.repos.chatQueue.getById(queued.id);
      if (!stillQueued) {
        const dispatched = this.recentlyDrainedByQueueId.get(queued.id);
        return {
          message: dispatched?.message ?? null,
          turnId: dispatched?.turnId ?? null,
          queued: null,
        };
      }
      if (this.isConversationBusy(conv)) {
        if (mode === "steer") {
          const deferReason = this.resolveSteerDeferReason(conv);
          if (deferReason) {
            const downgraded = this.deps.sqlite.transaction(() => {
              const it = this.deps.repos.chatQueue.promoteToQueueHead(stillQueued.id);
              if (it) this.journalQueue(conv);
              return it;
            });
            return {
              message: null,
              turnId: null,
              queued: downgraded ?? stillQueued,
              deferredToQueue: true,
              deferReason,
            };
          }
          this.steerConversation(conv);
        }
      } else if (!this.pausedByBreaker.has(conv)) {
        this.scheduleDrain(conv);
      }
      return { message: null, turnId: null, queued: stillQueued };
    }

    // 3. Idle → run now
    const rawPrompt = this.formatPromptWithAttachments(input.text, materializedAttachments, mentions);
    const turnPrompt =
      redirectedFromProject && !rawPrompt.startsWith("[项目上下文:")
        ? `[项目上下文: ${redirectedFromProject.projectName} (${redirectedFromProject.projectId})]\n${rawPrompt}`
        : rawPrompt;
    const turnId = uuidv7("turn");
    const extraMeta: Record<string, unknown> = {};
    if (input.routedFrom) extraMeta.routedFrom = input.routedFrom;
    if (redirectedFromProject) {
      extraMeta.redirectedFromChannel = input.channel;
      extraMeta.projectName = redirectedFromProject.projectName;
    }
    const message = this.createHumanMessage({
      channel,
      projectId: resolvedProjectId,
      subAgentId: input.subAgentId ?? null,
      meetingId: null,
      text: input.text,
      attachments: materializedAttachments,
      mentions,
      extraMeta: Object.keys(extraMeta).length > 0 ? extraMeta : undefined,
    });
    this.runQueuedConversationTurn(target, turnPrompt, turnId, {
      focusedProjectId: channel === "anna" ? resolvedProjectId : null,
      ...(clampedSidechatContext ? { sidechatContext: clampedSidechatContext } : {}),
    });
    return { message, turnId, queued: null };
  }

  // ==========================================================================
  // Running-turn queue & steer
  // ==========================================================================

  /**
   * Starts a fresh global ANNA or project session: clears persisted external session ID, evicts
   * any warm ACP process for that scope, cancels stale recovery, and automatically archives
   * non-active historical sub-agents (preserving `running` / `provisioning` / `review`) into
   * historical archive so the new wave starts clean.
   */
  public async resetSession(input?: {
    channel?: "anna" | "project";
    projectId?: string;
    archiveCompleted?: boolean;
  }): Promise<{
    channel: "anna" | "project";
    projectId: string | null;
    archivedSubAgentIds: string[];
    archivedAt: number | null;
  }> {
    const channel: "anna" | "project" = input?.channel === "project" ? "project" : "anna";
    const projectId = channel === "project" ? (input?.projectId ?? null) : null;

    if (channel === "project") {
      if (!projectId) {
        throw new AnnaRpcError(
          "INVALID_PARAMS",
          "projectId is required when resetting a project session",
          JSON_RPC_ERRORS.INVALID_PARAMS,
        );
      }
      const proj = this.deps.repos.projects.getById(projectId);
      if (!proj) {
        throw new AnnaRpcError("NOT_FOUND", `Project not found: ${projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
      }
      const convKey = `project:${projectId}`;
      this.deps.networkRecovery?.cancelSession(convKey);
      this.deps.repos.recovery.markCancelled(convKey);
      this.deps.repos.projects.update(projectId, {
        orchestratorExternalSid: null,
        orchestratorExternalSidCli: null,
      });
      await this.deps.driverFactory.evictWarmSession(`project:${projectId}`);
      await this.deps.driverFactory.evictWarmSession(`captain:${projectId}`);
    } else {
      this.deps.networkRecovery?.cancelSession("anna:global");
      this.deps.repos.recovery.markCancelled("anna:global");
      this.deps.repos.settings.setAnnaExternalSid(null, null);
      this.deps.repos.settings.setAnnaPendingCliHandoff(null);
      this.deps.repos.settings.setAnnaLastError(null, null);
      this.deps.repos.settings.setAnnaContextUsage(null, null);
      for (const drv of CLI_DRIVER_IDS) {
        globalMemorySnapshotCache.invalidateScope(`${drv}:anna:global`);
      }
      await this.deps.driverFactory.evictWarmSession("anna:global");
    }

    if (input?.archiveCompleted === false) {
      return {
        channel,
        projectId,
        archivedSubAgentIds: [],
        archivedAt: null,
      };
    }

    const res = this.lifecycleService.archiveCompletedSubAgents({
      ...(projectId ? { projectId } : {}),
      includeNonActiveHistory: true,
    });
    return {
      channel,
      projectId,
      archivedSubAgentIds: res.archivedIds,
      archivedAt: res.archivedIds.length > 0 ? res.archivedAt : null,
    };
  }

  /**
   * In-place CLI engine hot-switch (Claude Code ↔ Antigravity ↔ Codex ↔ OpenCode) for a single
   * conversation without creating a new session, recreating worktrees, clearing uncommitted files,
   * or losing checklist / message history.
   *
   * - Rejects cleanly if the session is currently `running` / busy (user must stop current turn first).
   * - Evicts any warm pooled ACP process for the old CLI and clears `externalSid` so subsequent turns
   *   (including switching back to the original CLI later) never resume stale pre-switch sessions.
   * - Lazy zero-token handoff: switching itself NEVER invokes the new CLI; it persists a
   *   `PendingCliHandoffDTO` that injects incremental context on the very next turn.
   * - Optionally re-dispatches the last failed prompt (`retryLastFailed: true` or `retryPrompt`) on the new CLI.
   */
  public async switchSessionCli(input: {
    channel: "anna" | "sub_agent";
    subAgentId?: string;
    cli: CliDriverId;
    modelId?: string;
    thinking?: ThinkingLevel;
    context?: ContextWindow;
    contextWindow?: ContextWindow;
    fast?: boolean;
    fastMode?: boolean;
    workMode?: string | null;
    retryLastFailed?: boolean;
    retryPrompt?: string;
    /** R2-P0-02: Caller principal forwarded from `chat.switchCli` so retryPrompt never escalates to local_owner. */
    principal?: RpcPrincipal;
  }): Promise<{
    channel: "anna" | "sub_agent";
    subAgentId: string | null;
    previousCli: CliDriverId;
    previousModelId: string | null;
    previousThinking: ThinkingLevel | null;
    previousWorkMode?: string | null;
    cli: CliDriverId;
    modelId: string | null;
    thinking: ThinkingLevel | null;
    workMode?: string | null;
    cliChanged: boolean;
    pendingHandoff: PendingCliHandoffDTO | null;
    dividerMessage: MessageDTO | null;
    settings?: AnnaSettingsDTO;
    subAgent?: SubAgentDTO;
    retriedTurnId?: string | null;
  }> {
    const cliLabels: Readonly<Record<CliDriverId, string>> = CLI_PROVIDER_DISPLAY_NAMES;
    const thinkLabels: Record<ThinkingLevel, string> = {
      off: "Off",
      low: "Low",
      medium: "Medium",
      high: "High",
      extra: "Extra",
    };
    const formatDividerMd = (
      toCli: CliDriverId,
      toModelId: string | null,
      toThinking: ThinkingLevel | null,
    ): string => {
      const cliName = cliLabels[toCli] ?? toCli;
      const modelPart = toModelId ? ` · ${toModelId}` : "";
      const thinkPart = toThinking ? ` (${thinkLabels[toThinking] ?? toThinking})` : "";
      return `已切换至 ${cliName}${modelPart}${thinkPart}，下次对话将自动接力前序上下文`;
    };

    const nextContext = input.contextWindow ?? input.context;
    const nextFast = input.fastMode ?? input.fast;

    if (input.channel === "anna") {
      const state = this.deps.repos.settings.get();
      if (this.isConversationBusy("anna:global") || state.annaStatus === "running") {
        throw new AnnaRpcError(
          "CONFLICT",
          "当前 ANNA 会话正在运行中，请先停止本轮后再切换 CLI 引擎",
          JSON_RPC_ERRORS.CONFLICT,
        );
      }

      // Reject disabled CLI providers before probing drivers or mutating state
      assertCliProviderEnabled(
        input.cli,
        this.deps.repos.settings.getFullSettings().providerConfigs,
      );

      // Validate target CLI availability before mutating state
      await this.deps.driverFactory.resolveDriver(input.cli);

      // Reject unknown modelId against the target CLI's known model catalog before mutating state
      const validatedAnnaChoice = input.modelId?.trim()
        ? validateModelInCatalog(
            input.cli,
            input.modelId,
            input.thinking,
            await this.resolveKnownSwitchModels(input.cli),
          )
        : {};

      const previousCli = state.annaCliDriver;
      const previousModelId = state.annaBotSettings.modelId ?? null;
      const previousThinking = state.annaBotSettings.thinking ?? null;
      const previousWorkMode = state.annaBotSettings.workMode ?? null;
      const cliChanged = previousCli !== input.cli;
      const resolvedModelId =
        validatedAnnaChoice.modelId ??
        (input.modelId?.trim() || (cliChanged ? null : previousModelId));
      const resolvedThinking =
        validatedAnnaChoice.thinking ?? input.thinking ?? previousThinking;
      const resolvedWorkMode =
        input.workMode !== undefined
          ? (input.workMode?.trim() || null)
          : cliChanged
            ? resolveDefaultCliWorkMode(input.cli)
            : previousWorkMode;
      const workModeChanged = resolvedWorkMode !== previousWorkMode;
      const now = Date.now();
      const existingFailedPrompt =
        state.annaLastFailedPrompt ?? state.annaPendingCliHandoff?.lastFailedPrompt ?? null;

      if (cliChanged) {
        await this.deps.driverFactory.evictWarmSession("anna:global");
        this.deps.repos.settings.setAnnaExternalSid(null, null);
        this.deps.repos.settings.setAnnaContextUsage(null, null);
      } else if (workModeChanged) {
        await this.deps.driverFactory.evictWarmSession("anna:global");
      }

      const annaPatch: Record<string, unknown> = { cli: input.cli };
      if (resolvedModelId !== null) annaPatch.modelId = resolvedModelId;
      else if (cliChanged) annaPatch.modelId = "";
      if (resolvedThinking) annaPatch.thinking = resolvedThinking;
      if (nextContext) annaPatch.contextWindow = nextContext;
      if (nextFast !== undefined) annaPatch.fastMode = nextFast;
      if (input.workMode !== undefined || cliChanged) annaPatch.workMode = resolvedWorkMode;

      this.deps.repos.settings.setAnnaCliDriver(input.cli);
      const updatedSettings = this.deps.repos.settings.updateFullSettings({
        annaCliDriver: input.cli,
        annaBotSettings: annaPatch,
      });

      let pendingHandoff: PendingCliHandoffDTO | null = state.annaPendingCliHandoff ?? null;
      let dividerMessage: MessageDTO | null = null;

      if (cliChanged) {
        const switchedAtSeqId = this.deps.journal.getLatestSeqId();
        pendingHandoff = {
          fromCli: previousCli,
          fromModelId: previousModelId,
          fromThinking: previousThinking,
          toCli: input.cli,
          toModelId: resolvedModelId,
          toThinking: resolvedThinking,
          switchedAt: now,
          switchedAtSeqId,
          lastFailedPrompt: existingFailedPrompt,
        };
        this.deps.repos.settings.setAnnaPendingCliHandoff(pendingHandoff);
        // Clear stale error from the previous CLI while keeping `lastFailedPrompt` on pendingHandoff.
        this.deps.repos.settings.setAnnaLastError(null, existingFailedPrompt);

        dividerMessage = this.deps.sqlite.transaction(() => {
          const placeholderSeq = this.deps.journal.getLatestSeqId() + 1;
          const created = this.deps.repos.messages.create({
            seqId: placeholderSeq,
            channel: "anna",
            senderKind: "system",
            senderName: "SYSTEM",
            subtag: "CLI Switch",
            tone: "accent",
            contentMd: formatDividerMd(input.cli, resolvedModelId, resolvedThinking),
            meta: {
              kind: "cli_switch_divider",
              fromCli: previousCli,
              fromModelId: previousModelId,
              fromThinking: previousThinking,
              toCli: input.cli,
              toModelId: resolvedModelId,
              toThinking: resolvedThinking,
              switchedAt: now,
            },
          });
          const ev = this.deps.journal.append({
            type: "chat.message",
            payload: { message: created },
          });
          this.deps.sqlite.db
            .query("UPDATE messages SET seq_id = ? WHERE id = ?")
            .run(ev.seqId, created.id);
          return { ...created, seqId: ev.seqId };
        });
      }

      this.deps.journal.append({
        type: "settings.updated",
        payload: { settings: updatedSettings },
      });
      this.deps.journal.append({
        type: "chat.cliSwitched",
        payload: {
          channel: "anna",
          subAgentId: null,
          projectId: null,
          fromCli: previousCli,
          fromModelId: previousModelId,
          fromThinking: previousThinking,
          toCli: input.cli,
          toModelId: resolvedModelId,
          toThinking: resolvedThinking,
          toWorkMode: resolvedWorkMode,
          cliChanged,
          pendingHandoff,
          switchedAt: now,
        },
      });

      let retriedTurnId: string | null = null;
      if (input.retryLastFailed || input.retryPrompt) {
        const promptToRetry = input.retryPrompt?.trim() || existingFailedPrompt?.trim() || "";
        if (promptToRetry) {
          const sent = await this.sendChat({
            channel: "anna",
            text: promptToRetry,
            principal: input.principal,
            suppressOob: true,
          });
          retriedTurnId = sent.turnId;
        }
      }

      return {
        channel: "anna",
        subAgentId: null,
        previousCli,
        previousModelId,
        previousThinking,
        previousWorkMode,
        cli: input.cli,
        modelId: resolvedModelId,
        thinking: resolvedThinking,
        workMode: resolvedWorkMode,
        cliChanged,
        pendingHandoff,
        dividerMessage,
        settings: updatedSettings,
        retriedTurnId,
      };
    }

    // channel === "sub_agent"
    if (!input.subAgentId) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "subAgentId is required when channel='sub_agent'",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    const sa = this.deps.repos.subAgents.getById(input.subAgentId);
    if (!sa) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Sub-agent not found: ${input.subAgentId}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    if (
      sa.archivedAt != null ||
      sa.status === "ok" ||
      sa.status === "discarded" ||
      sa.status === "archived" ||
      sa.status === "pending_gc"
    ) {
      throw new AnnaRpcError(
        "CONFLICT",
        `Sub-agent ${sa.code} is in terminal status '${sa.status}' and cannot switch CLI`,
        JSON_RPC_ERRORS.CONFLICT,
      );
    }

    const convKey = conversationKeyFor("sub_agent", sa.projectId, sa.id);
    if (
      this.isConversationBusy(convKey) ||
      this.hasLiveSubAgentTurn(sa.id) ||
      sa.status === "running" ||
      sa.status === "provisioning"
    ) {
      throw new AnnaRpcError(
        "CONFLICT",
        `Worker ${sa.code} 正在运行中，请先停止本轮后再切换 CLI 引擎`,
        JSON_RPC_ERRORS.CONFLICT,
      );
    }

    // Reject disabled CLI providers before probing drivers or mutating state
    assertCliProviderEnabled(
      input.cli,
      this.deps.repos.settings.getFullSettings().providerConfigs,
    );

    // Validate target CLI availability before mutating state
    await this.deps.driverFactory.resolveDriver(input.cli);

    // Reject unknown modelId against the target CLI's known model catalog before mutating state
    const validatedWorkerChoice = input.modelId?.trim()
      ? validateModelInCatalog(
          input.cli,
          input.modelId,
          input.thinking,
          await this.resolveKnownSwitchModels(input.cli),
        )
      : {};

    const previousCli = sa.cliDriver;
    const previousModelId = sa.modelId ?? null;
    const previousThinking = sa.thinking ?? null;
    const previousWorkMode = sa.workMode ?? null;
    const cliChanged = previousCli !== input.cli;
    const resolvedModelId =
      validatedWorkerChoice.modelId ??
      (input.modelId?.trim() || (cliChanged ? null : previousModelId));
    const resolvedThinking =
      validatedWorkerChoice.thinking ?? input.thinking ?? previousThinking;
    const resolvedWorkMode =
      input.workMode !== undefined
        ? (input.workMode?.trim() || null)
        : cliChanged
          ? resolveDefaultCliWorkMode(input.cli)
          : previousWorkMode;
    const workModeChanged = resolvedWorkMode !== previousWorkMode;
    const now = Date.now();
    const existingFailedPrompt =
      sa.lastFailedPrompt ?? sa.pendingCliHandoff?.lastFailedPrompt ?? null;

    if (cliChanged || workModeChanged) {
      await this.deps.driverFactory.evictWarmSession(`sub_agent:${sa.id}`);
    }

    let pendingHandoff: PendingCliHandoffDTO | null = sa.pendingCliHandoff ?? null;
    if (cliChanged) {
      pendingHandoff = {
        fromCli: previousCli,
        fromModelId: previousModelId,
        fromThinking: previousThinking,
        toCli: input.cli,
        toModelId: resolvedModelId,
        toThinking: resolvedThinking,
        switchedAt: now,
        switchedAtSeqId: this.deps.journal.getLatestSeqId(),
        lastFailedPrompt: existingFailedPrompt,
      };
    }

    const clearFailedState = cliChanged && sa.status === "failed";
    const updatedAgent = this.deps.repos.subAgents.update(sa.id, {
      cliDriver: input.cli,
      modelId: resolvedModelId,
      thinking: resolvedThinking,
      workMode: resolvedWorkMode,
      ...(cliChanged ? { contextTokens: null, contextWindow: null } : {}),
      ...(cliChanged
        ? {
            externalSid: null,
            externalSidCli: null,
            pendingCliHandoff: pendingHandoff,
          }
        : {}),
      ...(clearFailedState
        ? {
            status: "waiting",
            lastErrorCategory: null,
            lastErrorCode: null,
            lastErrorMessage: null,
            lastErrorRecoveryHint: null,
            lastErrorAt: null,
            lastErrorRecoverable: null,
          }
        : {}),
    })!;

    let dividerMessage: MessageDTO | null = null;
    if (cliChanged) {
      dividerMessage = this.deps.sqlite.transaction(() => {
        const placeholderSeq = this.deps.journal.getLatestSeqId() + 1;
        const created = this.deps.repos.messages.create({
          seqId: placeholderSeq,
          channel: "sub_agent",
          projectId: sa.projectId,
          subAgentId: sa.id,
          senderKind: "system",
          senderName: "SYSTEM",
          subtag: "CLI Switch",
          tone: "accent",
          contentMd: formatDividerMd(input.cli, resolvedModelId, resolvedThinking),
          meta: {
            kind: "cli_switch_divider",
            fromCli: previousCli,
            fromModelId: previousModelId,
            fromThinking: previousThinking,
            toCli: input.cli,
            toModelId: resolvedModelId,
            toThinking: resolvedThinking,
            switchedAt: now,
          },
        });
        const ev = this.deps.journal.append({
          type: "chat.message",
          projectId: sa.projectId,
          subAgentId: sa.id,
          payload: { message: created },
        });
        this.deps.sqlite.db
          .query("UPDATE messages SET seq_id = ? WHERE id = ?")
          .run(ev.seqId, created.id);
        return { ...created, seqId: ev.seqId };
      });
    }

    this.deps.journal.append({
      type: "subagent.updated",
      projectId: updatedAgent.projectId,
      subAgentId: updatedAgent.id,
      payload: { subAgent: updatedAgent },
    });
    this.deps.journal.append({
      type: "chat.cliSwitched",
      projectId: updatedAgent.projectId,
      subAgentId: updatedAgent.id,
      payload: {
        channel: "sub_agent",
        subAgentId: updatedAgent.id,
        projectId: updatedAgent.projectId,
        fromCli: previousCli,
        fromModelId: previousModelId,
        fromThinking: previousThinking,
        toCli: input.cli,
        toModelId: resolvedModelId,
        toThinking: resolvedThinking,
        toWorkMode: resolvedWorkMode,
        cliChanged,
        pendingHandoff,
        switchedAt: now,
      },
    });

    let retriedTurnId: string | null = null;
    if (input.retryLastFailed || input.retryPrompt) {
      const promptToRetry = input.retryPrompt?.trim() || existingFailedPrompt?.trim() || "";
      if (promptToRetry) {
        const sent = await this.sendChat({
          channel: "sub_agent",
          projectId: updatedAgent.projectId,
          subAgentId: updatedAgent.id,
          text: promptToRetry,
          principal: input.principal,
          suppressOob: true,
        });
        retriedTurnId = sent.turnId;
      }
    }

    return {
      channel: "sub_agent",
      subAgentId: updatedAgent.id,
      previousCli,
      previousModelId,
      previousThinking,
      previousWorkMode,
      cli: input.cli,
      modelId: resolvedModelId,
      thinking: resolvedThinking,
      workMode: resolvedWorkMode,
      cliChanged,
      pendingHandoff,
      dividerMessage,
      subAgent: this.deps.repos.subAgents.getById(updatedAgent.id) ?? updatedAgent,
      retriedTurnId,
    };
  }

  /** Busy = a chat-dispatched turn is in flight OR any turn (scheduler, MCP, …) holds a live controller. */
  public isConversationBusy(conversationKey: string): boolean {
    if (this.reservedConversations.has(conversationKey)) return true;
    const live = this.liveTurns.get(abortKeyOfConversation(conversationKey));
    return Boolean(live && live.size > 0);
  }

  public listChatQueues(): { queues: Record<string, ChatQueueItemDTO[]> } {
    return {
      queues: hydrateChatQueuesAttachments(
        filterUserVisibleQueues(this.deps.repos.chatQueue.listAll()),
        this.deps.paths.uploadsDir,
        this.attachmentUrlCtx(),
      ),
    };
  }

  /**
   * Reconciles any dangling `AgentTraceService` running turn when a conversation has no live
   * executing CLI process left. Never touches conversations that still hold a live turn.
   */
  private reconcileEndedTurnScope(
    conversationKey: string,
    meta?: { stopReason?: string | null; exitCode?: number | null },
  ): number {
    const live = this.liveTurns.get(abortKeyOfConversation(conversationKey));
    if (live && live.size > 0) return 0;
    const parsed = parseConversationKey(conversationKey);
    if (!parsed) return 0;
    const scope =
      parsed.channel === "anna"
        ? { kind: "anna" as const, id: "anna" }
        : parsed.channel === "project" && parsed.id
          ? { kind: "bot" as const, id: parsed.id }
          : parsed.channel === "sub_agent" && parsed.id
            ? { kind: "subagent" as const, id: parsed.id }
            : null;
    if (!scope) return 0;
    return this.deps.traces?.endTurnsForScope(scope, "ok", meta) ?? 0;
  }

  /** Removes a pending user-visible item. No-op (`cancelled: false`) for internal system items or missing ids. */
  public cancelQueued(
    queueId: string,
  ): { conversationKey: string; items: ChatQueueItemDTO[]; cancelled: boolean; hasLiveTurn: boolean } {
    const item = this.deps.repos.chatQueue.getById(queueId);
    if (!item) return { conversationKey: "", items: [], cancelled: false, hasLiveTurn: false };
    const conv = item.conversationKey;
    const hasLiveTurn = this.isConversationBusy(conv);
    if (!isUserVisibleQueueItem(item)) {
      return {
        conversationKey: conv,
        items: filterUserVisibleQueueItems(this.deps.repos.chatQueue.list(conv)),
        cancelled: false,
        hasLiveTurn,
      };
    }
    const cancelled = this.deps.sqlite.transaction(() => {
      const removed = this.deps.repos.chatQueue.delete(queueId);
      if (removed) this.journalQueue(conv);
      return removed;
    });
    const remainingAll = this.deps.repos.chatQueue.list(conv);
    if (cancelled && !remainingAll.some((q) => q.mode === "steer")) {
      if (this.abortOnRegister.get(conv) === STEER_ABORT_REASON || this.abortOnRegister.get(conv) === STEER_FORCE_ABORT_REASON) {
        this.abortOnRegister.delete(conv);
      }
    }
    const liveNow = this.isConversationBusy(conv);
    if (!liveNow) {
      // No live CLI turn is running anymore (e.g. previous process already exited with exitCode=0
      // before the user pulled the queued message back to the composer): immediately settle any
      // lingering running turn or stale running status so the UI never plays a ghost spinner.
      this.activeToolCallsByConv.delete(conv);
      this.reconcileEndedTurnScope(conv, { stopReason: "end_turn", exitCode: 0 });
      if (conv === "anna:global" && this.deps.repos.settings.get().annaStatus === "running") {
        this.deps.repos.settings.setAnnaStatus("idle");
      } else if (conv.startsWith("subagent:")) {
        const sid = conv.slice("subagent:".length);
        const sa = this.deps.repos.subAgents.getById(sid);
        if (sa && sa.status === "running" && !this.hasLiveSubAgentTurn(sid)) {
          const settled = settleRunningChecklistOnWorkerExit(sa.checklist ?? [], "waiting");
          const waiting = this.deps.repos.subAgents.update(sid, {
            status: "waiting",
            ...(settled.changed ? { checklist: settled.items } : {}),
          });
          if (waiting) {
            this.deps.journal.append({
              type: "subagent.updated",
              projectId: waiting.projectId,
              subAgentId: waiting.id,
              payload: { subAgent: waiting },
            });
            const proj = this.deps.repos.projects.getById(waiting.projectId);
            if (proj) {
              this.deps.taskCardService?.onWorkerStatusMirror({
                project: proj,
                subAgent: waiting,
                status: "waiting",
              });
            }
          }
        }
      }
    }
    return {
      conversationKey: conv,
      items: filterUserVisibleQueueItems(remainingAll),
      cancelled,
      hasLiveTurn: liveNow,
    };
  }

  /** Updates the text (and optionally attachments) of a pending user-visible queued item and broadcasts `chat.queueUpdated`. */
  public updateQueued(input: {
    queueId: string;
    text: string;
    attachments?: ChatAttachmentDTO[];
  }): { conversationKey: string; items: ChatQueueItemDTO[]; updated: boolean } {
    const existing = this.deps.repos.chatQueue.getById(input.queueId);
    if (!existing) return { conversationKey: "", items: [], updated: false };
    if (!isUserVisibleQueueItem(existing)) {
      return {
        conversationKey: existing.conversationKey,
        items: filterUserVisibleQueueItems(this.deps.repos.chatQueue.list(existing.conversationKey)),
        updated: false,
      };
    }
    const materialized =
      input.attachments !== undefined ? this.materializeAttachments(input.attachments) : undefined;
    const updatedItem = this.deps.sqlite.transaction(() => {
      const next = this.deps.repos.chatQueue.update(input.queueId, {
        text: input.text,
        ...(materialized !== undefined ? { attachments: materialized } : {}),
      });
      if (next) this.journalQueue(next.conversationKey);
      return next;
    });
    const conv = existing.conversationKey;
    return {
      conversationKey: conv,
      items: filterUserVisibleQueueItems(this.deps.repos.chatQueue.list(conv)),
      updated: Boolean(updatedItem),
    };
  }

  /**
   * Turns a pending user-visible item into a steer (head of the queue) and gracefully aborts the running turn;
   * - Repeated promote on an already-`steer` item or while `pendingSoftSteer` is parked skips soft-wait
   *   and forces an immediate abort.
   * - When the conversation has no active `liveTurns` (and is not reserved), clears stale soft-steer state
   *   and triggers `drainConversation` immediately instead of stranding the item in `steer` mode.
   * No-op when the item already started or is an internal system callback.
   */
  public promoteQueued(queueId: string): {
    conversationKey: string;
    items: ChatQueueItemDTO[];
    promoted: boolean;
    deferredToQueue?: boolean;
    deferReason?: ChatQueueDeferReason;
  } {
    const existing = this.deps.repos.chatQueue.getById(queueId);
    if (!existing) {
      // C-172: If the item was already dequeued & dispatched right before `promoteQueued` arrived,
      // return its authoritative conversationKey + current remaining queue and re-broadcast
      // `chat.queueUpdated` so the client immediately clears any optimistic `正在插话打断…` ghost.
      const drained = this.recentlyDrainedByQueueId.get(queueId);
      if (drained) {
        this.journalQueue(drained.conversationKey);
        return {
          conversationKey: drained.conversationKey,
          items: filterUserVisibleQueueItems(this.deps.repos.chatQueue.list(drained.conversationKey)),
          promoted: false,
        };
      }
      return { conversationKey: "", items: [], promoted: false };
    }
    if (!isUserVisibleQueueItem(existing)) {
      return {
        conversationKey: existing.conversationKey,
        items: filterUserVisibleQueueItems(this.deps.repos.chatQueue.list(existing.conversationKey)),
        promoted: false,
      };
    }
    const convKey = existing.conversationKey;
    const abortKey = abortKeyOfConversation(convKey);
    const hasLiveTurn = Boolean(this.liveTurns.get(abortKey)?.size);
    // C-172 / C-285: Only while the active turn is settling (post-CLI teardown) do we move the item
    // into the high-priority head band (`mode: "queue"`, `prioritized: true`, `ord < 0`) without aborting.
    // While the turn is actively executing (even if `isTurnReplying`), promote genuinely steers & interrupts.
    const deferReason = this.resolveSteerDeferReason(convKey, hasLiveTurn);
    if (deferReason) {
      const promotedHead = this.deps.sqlite.transaction(() => {
        const item = this.deps.repos.chatQueue.promoteToQueueHead(queueId);
        if (item) this.journalQueue(item.conversationKey);
        return item;
      });
      if (!promotedHead) {
        const items = filterUserVisibleQueueItems(this.deps.repos.chatQueue.list(convKey));
        this.journalQueue(convKey);
        return { conversationKey: convKey, items, promoted: false };
      }
      const items = filterUserVisibleQueueItems(this.deps.repos.chatQueue.list(convKey));
      console.log(
        `[annad] promoteQueued(${queueId}) downgraded to priority queue head on ${convKey}: reason=${deferReason}`,
      );
      if (!this.isConversationBusy(convKey) && !this.pausedByBreaker.has(convKey)) {
        this.scheduleDrain(convKey);
      }
      return {
        conversationKey: convKey,
        items,
        promoted: true,
        deferredToQueue: true,
        deferReason,
      };
    }

    const alreadySteer = existing.mode === "steer";
    const promoted = this.deps.sqlite.transaction(() => {
      const item = this.deps.repos.chatQueue.promote(queueId);
      if (item) this.journalQueue(item.conversationKey);
      return item;
    });
    if (!promoted) return { conversationKey: "", items: [], promoted: false };
    const conv = promoted.conversationKey;
    const items = filterUserVisibleQueueItems(this.deps.repos.chatQueue.list(conv));
    const hasLiveAfter = Boolean(this.liveTurns.get(abortKeyOfConversation(conv))?.size);
    if (hasLiveAfter || this.reservedConversations.has(conv)) {
      if (alreadySteer) {
        console.warn(
          `[annad] repeated promoteQueued(${queueId}) on ${conv} (mode=${existing.mode}) → forcing immediate steer abort`,
        );
        this.steerConversation(conv, { force: true });
      } else {
        this.steerConversation(conv);
      }
    } else {
      // Idle / desync self-heal: no live turn is running → clear stale markers and drain immediately.
      this.activeToolCallsByConv.delete(conv);
      this.pausedByBreaker.delete(conv);
      void this.drainConversation(conv).catch((err) => console.warn(`[annad] queue drain failed (${conv}):`, err));
    }
    return { conversationKey: conv, items, promoted: true };
  }

  /** Daemon stop: never start another queued turn (rows stay persisted for the next boot). */
  public beginShutdown(): void {
    this.stopping = true;
    this.clearAllAutoWakeBuffersAndTimers();
  }

  /** Breaker released → drain the conversations whose queue it paused. */
  public resumeQueues(): void {
    const convs = Array.from(this.pausedByBreaker);
    this.pausedByBreaker.clear();
    for (const conv of convs) this.scheduleDrain(conv);
  }

  /** Drains a single conversation's persisted chat queue if it is currently idle and non-empty. */
  public drainIdleQueue(conversationKey: string): boolean {
    if (this.stopping || this.deps.breaker.isActive()) return false;
    if (this.deps.repos.chatQueue.count(conversationKey) === 0) return false;
    if (this.isConversationBusy(conversationKey)) return false;
    this.scheduleDrain(conversationKey);
    return true;
  }

  /** Drains all non-empty persisted chat queues whose conversations are currently idle. */
  public drainAllIdleQueues(): number {
    if (this.stopping || this.deps.breaker.isActive()) return 0;
    const allQueues = this.deps.repos.chatQueue.listAll();
    let scheduled = 0;
    for (const convKey of Object.keys(allQueues)) {
      if (this.drainIdleQueue(convKey)) {
        scheduled += 1;
      }
    }
    return scheduled;
  }

  /**
   * Dispatches an in-place recovery continuation turn ahead of any persisted `chat_queue` items.
   * When the conversation is idle, runs immediately with `isRecoveryResume: true` (so leftover
   * queued messages drain automatically in `finally` right after this resumed turn settles).
   */
  public dispatchRecoveryTurn(
    target: QueueTarget,
    resumePrompt: string,
    routedFrom: "restart_recovery" | "network_recovery" = "restart_recovery",
  ): string | null {
    if (this.stopping || this.deps.breaker.isActive()) return null;
    if (!this.isConversationBusy(target.conversationKey)) {
      const turnId = uuidv7("turn");
      this.runQueuedConversationTurn(target, resumePrompt, turnId, { isRecoveryResume: true });
      return turnId;
    }
    this.enqueueChat(target, {
      text: resumePrompt,
      attachments: [],
      mode: "queue",
      routedFrom,
    });
    return null;
  }

  private enqueueChat(
    target: QueueTarget,
    msg: {
      text: string;
      attachments: ChatAttachmentDTO[];
      mentions?: string[];
      sidechatContext?: PluginSidechatContext;
      mode: ChatDeliveryMode;
      routedFrom: ChatRoutedFrom | null;
      prioritize?: boolean;
      mergeText?: (existingText: string, incomingText: string) => string;
    },
  ): ChatQueueItemDTO {
    return this.deps.sqlite.transaction(() => {
      const item =
        msg.routedFrom === "subagent_autowake" && msg.mode === "queue"
          ? this.deps.repos.chatQueue.enqueueOrMergeAutoWake(target.conversationKey, {
              channel: target.channel,
              projectId: target.projectId,
              subAgentId: target.subAgentId,
              text: msg.text,
              ...(msg.mergeText ? { mergeText: msg.mergeText } : {}),
            }).item
          : this.deps.repos.chatQueue.enqueue({
              conversationKey: target.conversationKey,
              channel: target.channel,
              projectId: target.projectId,
              subAgentId: target.subAgentId,
              text: msg.text,
              attachments: msg.attachments,
              mentions: msg.mentions,
              sidechatContext: msg.sidechatContext,
              mode: msg.mode,
              routedFrom: msg.routedFrom,
              prioritize: msg.prioritize,
            });
      this.journalQueue(target.conversationKey);
      return item;
    });
  }

  /** Journals `chat.queueUpdated` with the conversation's user-visible pending list (internal callbacks excluded). */
  private journalQueue(conversationKey: string): void {
    const items = filterUserVisibleQueueItems(this.deps.repos.chatQueue.list(conversationKey));
    const parsed = parseConversationKey(conversationKey);
    let projectId: string | undefined;
    let subAgentId: string | undefined;
    if (parsed?.channel === "project" && parsed.id) projectId = parsed.id;
    if (parsed?.channel === "sub_agent" && parsed.id) {
      subAgentId = parsed.id;
      projectId = this.deps.repos.subAgents.getById(parsed.id)?.projectId;
    }
    this.deps.journal.append({
      type: "chat.queueUpdated",
      ...(projectId ? { projectId } : {}),
      ...(subAgentId ? { subAgentId } : {}),
      payload: { conversationKey, items },
    });
  }

  /**
   * A-10 / C-285: Single-layer steer abort — immediately signals the active turn controller
   * (`STEER_ABORT_REASON`, or `STEER_FORCE_ABORT_REASON` on repeated promote). Protocol-level
   * frame boundary protection (<=1.5s) lives solely in `AcpStdioDriver`.
   * Only defers abort when the turn is already in post-CLI `settling` teardown (never on `replying`).
   */
  private steerConversation(
    conversationKey: string,
    opts?: { force?: boolean; allowWhileReplying?: boolean },
  ): void {
    const deferReason = this.resolveSteerDeferReason(conversationKey);
    if (deferReason) {
      console.log(
        `[annad] deferring steer abort on ${conversationKey}: reason=${deferReason}`,
      );
      if (!this.isConversationBusy(conversationKey) && !this.pausedByBreaker.has(conversationKey)) {
        this.scheduleDrain(conversationKey);
      }
      return;
    }
    if (
      conversationKey === "anna:global" &&
      this.activeAnnaAutoWakeTurn !== null &&
      !opts?.force
    ) {
      // Protect in-flight background Auto-Wake acceptance from soft user steers:
      // the user's message stays at priority 0 (`mode: "steer"`) in `chat_queue` and drains
      // immediately after the Auto-Wake finishes persisting its acceptance summary.
      // Explicit `/stop` (`chat.abort`) or repeated promote (`force: true`) still aborts immediately.
      console.log(
        `[annad] deferring soft steer on anna:global until active Auto-Wake turn ${this.activeAnnaAutoWakeTurn.turnId} settles`,
      );
      return;
    }
    this.executeSteerAbortNow(
      conversationKey,
      opts?.force ? STEER_FORCE_ABORT_REASON : STEER_ABORT_REASON,
    );
  }

  private executeSteerAbortNow(
    conversationKey: string,
    reason: typeof STEER_ABORT_REASON | typeof STEER_FORCE_ABORT_REASON = STEER_ABORT_REASON,
  ): void {
    const key = abortKeyOfConversation(conversationKey);
    const live = this.liveTurns.get(key);
    if (live && live.size > 0) {
      let abortedAny = false;
      for (const ctrl of live) {
        if (this.settlingControllers.has(ctrl)) continue;
        abortedAny = true;
        if (!ctrl.signal.aborted) ctrl.abort(reason);
      }
      if (!abortedAny) {
        return;
      }
      if (reason === STEER_FORCE_ABORT_REASON) {
        const hooks = this.forceCancelHooks.get(key);
        if (hooks) {
          for (const fn of Array.from(hooks)) {
            try {
              fn();
            } catch {
              // ignore hook errors
            }
          }
        }
      }
      const current = this.activeTurns.get(key);
      if (current?.signal.aborted) this.activeTurns.delete(key);
      return;
    }
    // Never poison `abortOnRegister` while the previous turn is already unwinding teardown
    // or while `drainConversation` is actively about to pop the highest-priority steer item itself!
    if (this.settlingConversations.has(conversationKey) || this.activeDrains.has(conversationKey)) {
      return;
    }
    // Dispatched but its controller is not registered yet (driver resolution) → abort on register.
    if (this.reservedConversations.has(conversationKey)) {
      this.abortOnRegister.set(conversationKey, reason);
    }
  }

  private scheduleDrain(conversationKey: string): void {
    if (this.stopping || this.updateDrainBarrier) return;
    // Macrotask: lets breaker.toggle() / daemon.stop() finish flagging state before we look at it.
    setTimeout(() => {
      void this.drainConversation(conversationKey).catch((err) =>
        console.warn(`[annad] queue drain failed (${conversationKey}):`, err),
      );
    }, 0);
  }

  private resolveQueueTarget(conversationKey: string): QueueTarget | null {
    const parsed = parseConversationKey(conversationKey);
    if (!parsed) return null;
    if (parsed.channel === "anna") {
      return { conversationKey, channel: "anna", projectId: null, subAgentId: null };
    }
    if (parsed.channel === "project") {
      const proj = this.deps.repos.projects.getById(parsed.id!);
      return proj ? { conversationKey, channel: "project", projectId: proj.id, subAgentId: null } : null;
    }
    const sa = this.deps.repos.subAgents.getById(parsed.id!);
    return sa ? { conversationKey, channel: "sub_agent", projectId: sa.projectId, subAgentId: sa.id } : null;
  }

  /**
   * Hard blockers checked BEFORE dequeuing (so items stay intact): breaker / budget / takeover lock /
   * CLI missing. Returns null when the conversation may run.
   */
  private async queueBlocker(target: QueueTarget): Promise<{ breaker: boolean; error: unknown } | null> {
    if (this.deps.breaker.isActive()) return { breaker: true, error: null };
    try {
      let cli: CliDriverId;
      if (target.channel === "anna" || target.channel === "project") {
        cli = this.deps.repos.settings.get().annaCliDriver;
        assertCliProviderEnabled(
          cli,
          this.deps.repos.settings.getFullSettings().providerConfigs,
        );
      } else {
        const sa = this.deps.repos.subAgents.getById(target.subAgentId!)!;
        if (sa.takeoverActive) {
          throw new AnnaRpcError(
            "TAKEOVER_REQUIRED",
            `Sub-agent ${sa.code} is under HUMAN_TAKEOVER lock`,
            JSON_RPC_ERRORS.TAKEOVER_REQUIRED,
          );
        }
        this.assertSubAgentRunnable(sa);
        cli = sa.cliDriver;
      }
      this.deps.breaker.assertNotTripped(target.projectId ?? undefined, cli);
      await this.deps.driverFactory.resolveDriver(cli);
      return null;
    } catch (err) {
      return { breaker: false, error: err };
    }
  }

  /**
   * Dequeue: takes the next batch of the conversation and runs it as ONE turn in the same session
   * (normal resume path: persisted sid / warm ACP session). A steer item runs alone and first; otherwise
   * every pending plain item is merged (one human message per item, in order; one CLI prompt, see
   * {@link buildMergedQueuePrompt}). Human messages are created now, so history order = execution order.
   *
   * Race safety: the conversation is reserved synchronously before the async pre-check, and the batch
   * is read + deleted in one synchronous SQLite transaction — a cancel / promote either lands before
   * (and is honoured) or finds the item gone (no-op). Nothing can run twice.
   */
  private drainConversation(conversationKey: string): Promise<{ turnId: string; messages: MessageDTO[] } | null> {
    if (this.stopping || this.updateDrainBarrier || this.isConversationBusy(conversationKey)) {
      return Promise.resolve(null);
    }
    if (this.deps.repos.chatQueue.count(conversationKey) === 0) {
      return Promise.resolve(null);
    }
    this.reservedConversations.add(conversationKey);
    const drainPromise = this.runDrainConversation(conversationKey);
    this.activeDrains.set(conversationKey, drainPromise);
    void drainPromise.finally(() => {
      if (this.activeDrains.get(conversationKey) === drainPromise) {
        this.activeDrains.delete(conversationKey);
      }
    });
    return drainPromise;
  }

  private async runDrainConversation(
    conversationKey: string,
  ): Promise<{ turnId: string; messages: MessageDTO[] } | null> {
    let handedOff = false;
    let blockedByBlocker = false;
    try {
      const target = this.resolveQueueTarget(conversationKey);
      if (!target) {
        // Target deleted → its queue can never run.
        this.deps.sqlite.transaction(() => {
          if (this.deps.repos.chatQueue.deleteByConversation(conversationKey) > 0) this.journalQueue(conversationKey);
        });
        return null;
      }
      let blocker = await this.queueBlocker(target);
      if (this.stopping) return null;
      // The breaker may have tripped while we awaited the driver check.
      if (!blocker && this.deps.breaker.isActive()) blocker = { breaker: true, error: null };
      if (blocker) {
        blockedByBlocker = true;
        if (blocker.breaker) {
          this.pausedByBreaker.add(conversationKey);
        } else {
          const pending = this.deps.repos.chatQueue.count(conversationKey);
          const errMsg = blocker.error instanceof Error ? blocker.error.message : String(blocker.error);
          this.emitTurnError(new Error(`${errMsg}（${pending} 条排队消息已保留，下次发送或插话时重试）`), target);
        }
        return null;
      }

      const turnId = uuidv7("turn");
      const batch = this.deps.sqlite.transaction(() => {
        const items = this.deps.repos.chatQueue.list(conversationKey);
        if (items.length === 0) return null;
        // A steer that arrived before this point is part of (or queued behind) this batch: it must not
        // abort the turn we are about to start. Steers arriving after this point do (abort on register).
        this.abortOnRegister.delete(conversationKey);
        const head = items[0]!;
        const headPrioritized =
          head.mode === "steer" || this.deps.repos.chatQueue.isPrioritized(head.id);
        const take = headPrioritized
          ? [head]
          : isHumanQueuedPriority(head)
            ? items.filter(
                (i) =>
                  i.mode === "queue" &&
                  isHumanQueuedPriority(i) &&
                  !this.deps.repos.chatQueue.isPrioritized(i.id),
              )
            : items.filter((i) => i.mode === "queue" && !isHumanQueuedPriority(i));
        for (const it of take) this.deps.repos.chatQueue.delete(it.id);
        this.journalQueue(conversationKey);

        // Level 3 Drain-Time Stale Filter: re-validate tracked `subagent_autowake` items against
        // latest DB state right before waking ANNA (workers may have been merged, archived, or
        // re-dispatched while ANNA was busy). Drop stale entries completely; re-render remaining ones.
        const effectiveTake: ChatQueueItemDTO[] = [];
        let drainedAutoWakeItems: PendingAnnaWakeItem[] | null = null;
        for (const it of take) {
          if (conversationKey === "anna:global" && it.routedFrom === "subagent_autowake") {
            const consumed = this.autoWake.consumeDrainedRow(it.id);
            if (consumed.matched) {
              if (consumed.freshItems.length === 0) {
                continue;
              }
              drainedAutoWakeItems = consumed.freshItems;
              effectiveTake.push({
                ...it,
                text: consumed.renderedText ?? it.text,
              });
              continue;
            }
          }
          effectiveTake.push(it);
        }
        if (effectiveTake.length === 0) {
          return null;
        }

        const isAutoWakeBatchAnomaly =
          drainedAutoWakeItems !== null
            ? drainedAutoWakeItems.some(
                (entry) =>
                  entry.kind === "failed" ||
                  entry.kind === "blocked" ||
                  Boolean(entry.stallInfo) ||
                  entry.status === "failed" ||
                  entry.status === "blocked" ||
                  entry.verifyPassed === false,
              )
            : effectiveTake
                .filter((entry) => entry.routedFrom === "subagent_autowake")
                .some((entry) =>
                  /\bevent=`(?:failed|blocked)`|\balert=`(?:error|stall)`|\b`(failed|blocked)`|\bverify=`FAIL`|\berrorCategory=|stall_escalated|执行异常失败\s*\(failed\)/i.test(
                    entry.text,
                  ),
                );
        const drainedAutoWakeCardCodes =
          drainedAutoWakeItems !== null
            ? Array.from(
                new Set(
                  drainedAutoWakeItems
                    .map((entry) => entry.cardCode)
                    .filter((c): c is string => Boolean(c && c.trim())),
                ),
              )
            : [];
        const drainedAutoWakeProjectIds =
          drainedAutoWakeItems !== null
            ? Array.from(new Set(drainedAutoWakeItems.map((entry) => entry.projectId)))
            : Array.from(
                new Set(
                  effectiveTake
                    .map((entry) => entry.projectId)
                    .filter((pid): pid is string => Boolean(pid && pid.trim())),
                ),
              );

        const messages: MessageDTO[] = [];
        for (let idx = 0; idx < effectiveTake.length; idx++) {
          const it = effectiveTake[idx]!;
          if (
            it.routedFrom === "network_recovery" ||
            it.routedFrom === "restart_recovery" ||
            (target.channel === "sub_agent" && it.routedFrom === "anna_console_direct")
          ) {
            // Recovery coordinator / NetworkRecoveryManager / ANNA sendToSubAgent already posted
            // the structured notice/dispatch bubble; avoid creating a duplicate human bubble on drain.
            continue;
          }
          if (
            it.routedFrom === "subagent_autowake" ||
            it.routedFrom === "project_dispatch_callback" ||
            it.routedFrom === "schedule_trigger" ||
            it.routedFrom === "decision_resolved" ||
            it.routedFrom === "stall_nudge"
          ) {
            const subtag =
              it.routedFrom === "project_dispatch_callback"
                ? "跨项目回推"
                : it.routedFrom === "schedule_trigger"
                  ? "定时任务"
                  : it.routedFrom === "decision_resolved"
                    ? "决策已拍板"
                    : it.routedFrom === "stall_nudge"
                      ? "stall_nudge"
                      : "auto-wake";
            const msgChannel = target.channel === "project" ? "anna" : target.channel;
            const msgProjectId = it.projectId ?? target.projectId;
            const placeholderSeq = this.deps.journal.getLatestSeqId() + 1;
            const sysMsg = this.deps.repos.messages.create({
              seqId: placeholderSeq,
              channel: msgChannel,
              projectId: msgProjectId,
              subAgentId: target.subAgentId,
              senderKind: "system",
              senderName: "SYSTEM",
              subtag,
              contentMd: it.text,
              meta: {
                queueId: it.id,
                deliveryMode: it.mode,
                routedFrom: it.routedFrom,
                dispatchKind: it.routedFrom,
                ...(it.routedFrom === "subagent_autowake"
                  ? {
                      visibility: "background",
                      backgroundAutoWake: true,
                      silent: true,
                      ...(isAutoWakeBatchAnomaly ? { autoWakeHasAnomaly: true } : {}),
                    }
                  : {}),
                ...(effectiveTake.length > 1
                  ? { queueBatch: { turnId, index: idx + 1, count: effectiveTake.length } }
                  : {}),
              },
            });
            const ev = this.deps.journal.append({
              type: "chat.message",
              ...(msgProjectId ? { projectId: msgProjectId } : {}),
              ...(target.subAgentId ? { subAgentId: target.subAgentId } : {}),
              payload: { message: sysMsg },
            });
            this.deps.sqlite.db
              .query("UPDATE messages SET seq_id = ? WHERE id = ?")
              .run(ev.seqId, sysMsg.id);
            messages.push(sysMsg);
            continue;
          }
          const hydratedAtts =
            hydrateAttachmentsForClient(
              it.attachments ?? [],
              this.deps.paths.uploadsDir,
              this.attachmentUrlCtx(),
            ) ?? [];
          const createdHuman = this.createHumanMessage({
            channel: target.channel === "project" ? "anna" : target.channel,
            projectId: it.projectId ?? target.projectId,
            subAgentId: target.subAgentId,
            meetingId: null,
            text: it.text,
            attachments: hydratedAtts,
            mentions: it.mentions,
            extraMeta: {
              queueId: it.id,
              deliveryMode: it.mode,
              ...(it.routedFrom ? { routedFrom: it.routedFrom } : {}),
              ...(effectiveTake.length > 1
                ? { queueBatch: { turnId, index: idx + 1, count: effectiveTake.length } }
                : {}),
            },
          });
          messages.push(createdHuman);
          this.recordDrainedQueueItem(it.id, conversationKey, turnId, createdHuman);
        }
        for (const it of effectiveTake) {
          if (!this.recentlyDrainedByQueueId.has(it.id)) {
            const matched = messages.find((m) => m.meta?.queueId === it.id) ?? null;
            this.recordDrainedQueueItem(it.id, conversationKey, turnId, matched);
          }
        }
        return {
          take: effectiveTake,
          messages,
          isAutoWakeBatchAnomaly,
          drainedAutoWakeItems,
          drainedAutoWakeCardCodes,
          drainedAutoWakeProjectIds,
        };
      });
      if (!batch) {
        if (this.deps.repos.chatQueue.count(conversationKey) > 0) {
          queueMicrotask(() => this.scheduleDrain(conversationKey));
        }
        return null;
      }

      const lastFocusedProjectId =
        [...batch.take].reverse().find((it) => Boolean(it.projectId))?.projectId ?? target.projectId ?? null;
      const sidechatAnchorKey = (ctx: PluginSidechatContext): string =>
        ctx.instanceKey.trim() || ctx.pluginId.trim();
      const latestSidechatByAnchor = new Map<string, { idx: number; ctx: PluginSidechatContext }>();
      let primarySidechatAnchor: string | null = null;
      for (let i = 0; i < batch.take.length; i++) {
        const sc = batch.take[i]?.sidechatContext;
        if (!sc) continue;
        const clamped = clampSidechatContext(sc);
        const key = sidechatAnchorKey(clamped);
        latestSidechatByAnchor.set(key, { idx: i, ctx: clamped });
        primarySidechatAnchor = key;
      }
      const primarySidechatContext = primarySidechatAnchor
        ? latestSidechatByAnchor.get(primarySidechatAnchor)?.ctx
        : undefined;
      const inlineSidechatByIndex = new Map<number, PluginSidechatContext>();
      for (const [anchorKey, entry] of latestSidechatByAnchor.entries()) {
        if (anchorKey !== primarySidechatAnchor) {
          inlineSidechatByIndex.set(entry.idx, entry.ctx);
        }
      }
      const prompt = buildMergedQueuePrompt(
        batch.take.map((it, idx) => {
          let base = this.formatPromptWithAttachments(it.text, it.attachments ?? [], it.mentions);
          if (target.channel === "anna" && it.projectId && !base.startsWith("[项目上下文:")) {
            const proj = this.deps.repos.projects.getById(it.projectId);
            if (proj) {
              base = `[项目上下文: ${proj.name} (${proj.id})]\n${base}`;
            }
          }
          const secondarySidechat = inlineSidechatByIndex.get(idx);
          if (secondarySidechat) {
            base = `${base}\n\n${formatSidechatPromptBlock(secondarySidechat)}`;
          }
          return base;
        }),
      );
      const isRecoveryResume = batch.take.every(
        (it) => it.routedFrom === "network_recovery" || it.routedFrom === "restart_recovery",
      );
      const isStallNudge =
        target.channel === "sub_agent" &&
        batch.take.length > 0 &&
        batch.take.every((it) => it.routedFrom === "stall_nudge");
      const isPureAutoWakeTurn =
        target.channel === "anna" &&
        batch.take.length > 0 &&
        batch.take.every((it) => it.routedFrom === "subagent_autowake");
      let autoWakeTracker: {
        turnId: string;
        requeueFingerprint: string;
        wasRequeued: boolean;
      } | null = null;
      if (isPureAutoWakeTurn) {
        const requeueFingerprint =
          batch.drainedAutoWakeItems && batch.drainedAutoWakeItems.length > 0
            ? batch.drainedAutoWakeItems
                .map((entry) => `${entry.subAgentId}:${entry.capturedTurnId ?? entry.kind}`)
                .sort()
                .join("|")
            : prompt.slice(0, 160);
        autoWakeTracker = {
          turnId,
          requeueFingerprint,
          wasRequeued: false,
        };
        this.activeAnnaAutoWakeTurn = autoWakeTracker;
      }
      handedOff = true;
      this.runQueuedConversationTurn(target, prompt, turnId, {
        isRecoveryResume,
        isStallNudge,
        focusedProjectId: target.channel === "anna" ? lastFocusedProjectId : null,
        ...(primarySidechatContext ? { sidechatContext: primarySidechatContext } : {}),
        ...(isPureAutoWakeTurn && autoWakeTracker
          ? {
              autoWakeContext: {
                backgroundAutoWake: true,
                hasAnomaly: batch.isAutoWakeBatchAnomaly,
                ...(batch.drainedAutoWakeCardCodes.length > 0
                  ? { cardCodes: batch.drainedAutoWakeCardCodes }
                  : {}),
                ...(batch.drainedAutoWakeProjectIds.length > 0
                  ? { projectIds: batch.drainedAutoWakeProjectIds }
                  : {}),
                onInterruptedZeroProgress: () => {
                  const prevCount =
                    this.autoWakeInterruptedRequeueCounts.get(autoWakeTracker!.requeueFingerprint) ?? 0;
                  if (prevCount >= 2) return false;
                  this.autoWakeInterruptedRequeueCounts.set(
                    autoWakeTracker!.requeueFingerprint,
                    prevCount + 1,
                  );
                  if (this.autoWakeInterruptedRequeueCounts.size > 100) {
                    const oldest = this.autoWakeInterruptedRequeueCounts.keys().next().value;
                    if (oldest !== undefined) {
                      this.autoWakeInterruptedRequeueCounts.delete(oldest);
                    }
                  }
                  const requeued =
                    batch.drainedAutoWakeItems && batch.drainedAutoWakeItems.length > 0
                      ? this.autoWake.requeueInterruptedItems(batch.drainedAutoWakeItems)
                      : Boolean(
                          this.enqueueAutoWakeToAnnaGlobal(prompt, {
                            skipScheduleDrain: true,
                          }),
                        );
                  if (requeued) {
                    autoWakeTracker!.wasRequeued = true;
                  }
                  return requeued;
                },
              },
            }
          : {}),
      });
      return { turnId, messages: batch.messages };
    } finally {
      if (!handedOff) {
        this.reservedConversations.delete(conversationKey);
        this.abortOnRegister.delete(conversationKey);
        if (
          !blockedByBlocker &&
          !this.stopping &&
          !this.updateDrainBarrier &&
          !this.pausedByBreaker.has(conversationKey) &&
          this.deps.repos.chatQueue.count(conversationKey) > 0
        ) {
          this.scheduleDrain(conversationKey);
        }
      }
    }
  }

  /**
   * Runs one turn on a queueable conversation with the conversation reserved until the turn promise
   * settles; then the queue drains. Uses the normal (resume) session path of each tier.
   */
  private runQueuedConversationTurn(
    target: QueueTarget,
    prompt: string,
    turnId: string,
    opts?: {
      isRecoveryResume?: boolean;
      isStallNudge?: boolean;
      focusedProjectId?: string | null;
      sidechatContext?: PluginSidechatContext;
      autoWakeContext?: {
        backgroundAutoWake: boolean;
        hasAnomaly: boolean;
        cardCodes?: string[];
        projectIds?: string[];
        onInterruptedZeroProgress?: () => boolean;
      };
    },
  ): void {
    const conv = target.conversationKey;
    this.settlingConversations.delete(conv);
    this.abortOnRegister.delete(conv);
    this.reservedConversations.add(conv);
    let run: Promise<unknown>;
    if (target.channel === "anna" || target.channel === "project") {
      let effectivePrompt = prompt;
      if (target.channel === "project" && target.projectId && !prompt.startsWith("[项目上下文:")) {
        const proj = this.deps.repos.projects.getById(target.projectId);
        if (proj) {
          effectivePrompt = `[项目上下文: ${proj.name} (${proj.id})]\n${prompt}`;
        }
      }
      run = this.annaService.runAnnaTurn({
        prompt: effectivePrompt,
        turnId,
        isRecoveryResume: opts?.isRecoveryResume,
        focusedProjectId: opts?.focusedProjectId ?? target.projectId ?? null,
        ...(opts?.sidechatContext ? { sidechatContext: opts.sidechatContext } : {}),
        ...(opts?.autoWakeContext ? { autoWakeContext: opts.autoWakeContext } : {}),
      });
    } else {
      run = this.startSubAgentTurn({
        subAgentId: target.subAgentId!,
        prompt,
        turnId,
        isRecoveryResume: opts?.isRecoveryResume,
        isStallNudge: opts?.isStallNudge,
        ...(opts?.sidechatContext ? { sidechatContext: opts.sidechatContext } : {}),
      }).then((r) => r.done);
    }
    void run
      .catch((err) => this.emitTurnError(err, target))
      .finally(() => {
        if (this.activeAnnaAutoWakeTurn?.turnId === turnId) {
          if (!this.activeAnnaAutoWakeTurn.wasRequeued) {
            this.autoWakeInterruptedRequeueCounts.delete(
              this.activeAnnaAutoWakeTurn.requeueFingerprint,
            );
          }
          this.activeAnnaAutoWakeTurn = null;
        }
        this.settlingConversations.delete(conv);
        this.reservedConversations.delete(conv);
        this.abortOnRegister.delete(conv);
        if (!this.isConversationBusy(conv)) {
          this.activeToolCallsByConv.delete(conv);
        }
        this.scheduleDrain(conv);
      });
  }

  private createOobSystemMessage(input: {
    channel: ChatChannel;
    projectId: string | null;
    subAgentId: string | null;
    command: string;
    ok: boolean;
    text: string;
    extraMeta?: Record<string, unknown>;
  }): MessageDTO {
    return this.deps.sqlite.transaction(() => {
      const placeholderSeq = this.deps.journal.getLatestSeqId() + 1;
      const created = this.deps.repos.messages.create({
        seqId: placeholderSeq,
        channel: input.channel,
        projectId: input.projectId,
        subAgentId: input.subAgentId,
        meetingId: null,
        senderKind: "system",
        senderName: "SYSTEM · 带外指令",
        subtag: `/${input.command}`,
        tone: input.ok ? "green" : "amber",
        contentMd: input.text,
        meta: {
          oobCommand: true,
          command: input.command,
          ok: input.ok,
          ...(input.extraMeta ?? {}),
        },
      });
      const ev = this.deps.journal.append({
        type: "chat.message",
        ...(input.projectId ? { projectId: input.projectId } : {}),
        ...(input.subAgentId ? { subAgentId: input.subAgentId } : {}),
        payload: { message: created },
      });
      this.deps.sqlite.db
        .query("UPDATE messages SET seq_id = ? WHERE id = ?")
        .run(ev.seqId, created.id);
      return { ...created, seqId: ev.seqId };
    });
  }

  private async executeOobCommand(input: {
    oob: ParsedOobCommand;
    channel: "anna" | "project" | "sub_agent";
    projectId: string | null;
    subAgentId: string | null;
    principal: RpcPrincipal;
  }): Promise<{
    message: MessageDTO | null;
    turnId: string | null;
    queued: ChatQueueItemDTO | null;
    deferredToQueue?: boolean;
    deferReason?: ChatQueueDeferReason;
  }> {
    const { oob, channel, projectId, subAgentId, principal } = input;
    const convKey = conversationKeyFor(channel, projectId, subAgentId ?? undefined);

    // P0-02: Enforce operation-level RBAC on EVERY OOB control command (zero privilege escalation via chat.send!)
    const assertOobRpcAllowed = (method: RpcMethodName): void => {
      const access = evaluateRpcAccess(method, principal);
      if (!access.allowed) {
        throw new AnnaRpcError(
          "FORBIDDEN",
          access.reason ?? `Forbidden: role '${principal.role}' cannot execute /${oob.command} (${method})`,
          JSON_RPC_ERRORS.FORBIDDEN,
        );
      }
    };

    if (oob.command === "stop") {
      assertOobRpcAllowed("chat.abort");
      const clearQueue = oob.tokens[0]?.toLowerCase() === "all";
      if (clearQueue) {
        assertOobRpcAllowed("chat.queue.cancel");
      }
      const abortRes = await this.abortChannel({
        channel,
        ...(projectId ? { projectId } : {}),
        ...(subAgentId ? { subAgentId } : {}),
      });
      let clearedCount = 0;
      if (clearQueue) {
        clearedCount = this.deps.repos.chatQueue.deleteByConversation(convKey);
        if (clearedCount > 0) this.journalQueue(convKey);
      }
      const msg = this.createOobSystemMessage({
        channel,
        projectId,
        subAgentId,
        command: "stop",
        ok: true,
        text: abortRes.aborted
          ? `已通过带外指令立即中止当前回合${clearedCount > 0 ? `并清空 ${clearedCount} 条排队消息` : ""}。`
          : clearedCount > 0
            ? `当前无运行中回合，已清空 ${clearedCount} 条排队消息。`
            : "当前无运行中回合。",
        extraMeta: { aborted: abortRes.aborted, clearedCount },
      });
      return { message: msg, turnId: null, queued: null };
    }

    if (oob.command === "pause") {
      if (channel === "sub_agent" && subAgentId) {
        assertOobRpcAllowed("subagent.control");
        await this.lifecycleService.controlSubAgent({ subAgentId, action: "pause" });
        const msg = this.createOobSystemMessage({
          channel,
          projectId,
          subAgentId,
          command: "pause",
          ok: true,
          text: "已暂停当前 Worker 执行。",
        });
        return { message: msg, turnId: null, queued: null };
      }
      assertOobRpcAllowed("system.toggleBreaker");
      await this.deps.breaker.toggle(true);
      const msg = this.createOobSystemMessage({
        channel,
        projectId,
        subAgentId,
        command: "pause",
        ok: true,
        text: "已开启全局安全熔断（所有活跃回合已暂停/中止）。发送 `/resume` 可解除。",
      });
      return { message: msg, turnId: null, queued: null };
    }

    if (oob.command === "resume") {
      if (channel === "sub_agent" && subAgentId) {
        assertOobRpcAllowed("subagent.control");
        await this.lifecycleService.controlSubAgent({ subAgentId, action: "resume" });
        const msg = this.createOobSystemMessage({
          channel,
          projectId,
          subAgentId,
          command: "resume",
          ok: true,
          text: "已恢复当前 Worker 执行。",
        });
        return { message: msg, turnId: null, queued: null };
      }
      assertOobRpcAllowed("system.toggleBreaker");
      if (this.deps.breaker.isActive()) {
        await this.deps.breaker.toggle(false);
        this.resumeQueues();
        const msg = this.createOobSystemMessage({
          channel,
          projectId,
          subAgentId,
          command: "resume",
          ok: true,
          text: "已解除全局安全熔断并恢复排队任务。",
        });
        return { message: msg, turnId: null, queued: null };
      }
      const msg = this.createOobSystemMessage({
        channel,
        projectId,
        subAgentId,
        command: "resume",
        ok: true,
        text: "当前全局未处于暂停/熔断状态。",
      });
      return { message: msg, turnId: null, queued: null };
    }

    if (oob.command === "approve" || oob.command === "reject") {
      assertOobRpcAllowed("decision.resolve");
      // P0-02: Strictly scope pending lookup to current project (never cross-project bypass!)
      const pendingAll = this.deps.repos.decisions.listPending(projectId ?? undefined);
      const scopedPending = subAgentId
        ? pendingAll.filter((d) => d.subAgentId === subAgentId)
        : pendingAll;
      const requestedId = oob.tokens[0]?.trim();
      const targetCard = requestedId
        ? (pendingAll.find((d) => d.id.toLowerCase() === requestedId.toLowerCase()) ?? null)
        : scopedPending.length === 1
          ? scopedPending[0]!
          : null;

      if (!targetCard) {
        const hint =
          scopedPending.length === 0
            ? "当前项目/会话没有待处理的决策卡。"
            : `存在 ${scopedPending.length} 张待拍板决策卡，请指定编号：${scopedPending
                .slice(0, 5)
                .map((c) => `\`${c.id}\` (${c.title})`)
                .join("、")}。`;
        const msg = this.createOobSystemMessage({
          channel,
          projectId,
          subAgentId,
          command: oob.command,
          ok: false,
          text: hint,
        });
        return { message: msg, turnId: null, queued: null };
      }

      // P0-06: `anna_yaml:*` confirmation cards strictly require `local_owner`!
      if (
        targetCard.trustFingerprint?.startsWith("anna_yaml:") &&
        principal.role !== "local_owner"
      ) {
        throw new AnnaRpcError(
          "FORBIDDEN",
          "Approving or rejecting anna.yaml security confirmation cards is restricted to local_owner",
          JSON_RPC_ERRORS.FORBIDDEN,
        );
      }

      // C-122: `team_member_add:*` whitelist approval cards strictly require human admin!
      if (
        targetCard.trustFingerprint?.startsWith("team_member_add:") &&
        principal.role !== "local_owner" &&
        principal.role !== "remote_admin"
      ) {
        throw new AnnaRpcError(
          "FORBIDDEN",
          "Approving or rejecting project team member additions is restricted to human admins",
          JSON_RPC_ERRORS.FORBIDDEN,
        );
      }

      const explicitOptId = oob.tokens[1]?.trim();
      let chosenOpt = explicitOptId
        ? targetCard.options.find((o) => o.id === explicitOptId) ?? null
        : null;
      if (!chosenOpt) {
        if (oob.command === "approve") {
          chosenOpt =
            targetCard.options.find((o) => o.id === targetCard.recommendedOptionId) ??
            targetCard.options.find((o) => o.rec) ??
            targetCard.options.find((o) => !/^(deny|reject|cancel)$/i.test(o.id)) ??
            targetCard.options[0] ??
            null;
        } else {
          chosenOpt =
            targetCard.options.find((o) => /^(deny|reject|cancel)$/i.test(o.id)) ??
            targetCard.options[targetCard.options.length - 1] ??
            null;
        }
      }
      if (!chosenOpt) {
        const msg = this.createOobSystemMessage({
          channel,
          projectId,
          subAgentId,
          command: oob.command,
          ok: false,
          text: `决策卡 ${targetCard.id} 无可用选项。`,
        });
        return { message: msg, turnId: null, queued: null };
      }

      const resolved = await this.deps.decisionGate.resolveDecision({
        decisionId: targetCard.id,
        optionId: chosenOpt.id,
        resolvedFromChannel: channel === "sub_agent" ? "sub_agent" : "anna",
        callerRole: principal.role,
      });
      const msg = this.createOobSystemMessage({
        channel,
        projectId: targetCard.projectId,
        subAgentId: targetCard.subAgentId,
        command: oob.command,
        ok: true,
        text: `已通过 \`/${oob.command}\` 处理决策卡 **#${targetCard.id}**（${targetCard.title}）→ **${chosenOpt.label}**（\`${resolved.status}\`）。`,
        extraMeta: { decisionId: targetCard.id, optionId: chosenOpt.id, status: resolved.status },
      });
      return { message: msg, turnId: null, queued: null };
    }

    if (oob.command === "ports") {
      assertOobRpcAllowed("ports.list");
      const summary = this.portsSummaryProvider
        ? await this.portsSummaryProvider()
        : "当前尚未启用端口归因与 `*.localhost` 反代服务。";
      const msg = this.createOobSystemMessage({
        channel,
        projectId,
        subAgentId,
        command: "ports",
        ok: true,
        text: summary,
      });
      return { message: msg, turnId: null, queued: null };
    }

    // `/status`: instant zero-token channel status snapshot
    assertOobRpcAllowed("system.status");
    const busy = this.isConversationBusy(convKey);
    const queueDepth = this.deps.repos.chatQueue.count(convKey);
    const pendingDecisions = this.deps.repos.decisions.listPending(projectId ?? undefined);
    const runningWorkers = this.deps.repos.subAgents
      .list({ ...(projectId ? { projectId } : {}), includeArchived: false })
      .filter((w) => w.status === "running" || w.status === "review");
    const lines = [
      `**实时状态（零 Token 带外查询）**`,
      `- 当前会话：${busy ? "运行中" : "空闲"} | 排队消息：${queueDepth} | 全局熔断：${this.deps.breaker.isActive() ? "已触发" : "正常"}`,
      `- 活跃 Worker：${runningWorkers.length}（${runningWorkers.slice(0, 6).map((w) => `${w.code}:${w.status}`).join(", ") || "无"}）`,
      `- 待拍板决策：${pendingDecisions.length}${pendingDecisions.length > 0 ? `（${pendingDecisions.slice(0, 4).map((d) => `${d.id}`).join(", ")}）` : ""}`,
    ];
    const msg = this.createOobSystemMessage({
      channel,
      projectId,
      subAgentId,
      command: "status",
      ok: true,
      text: lines.join("\n"),
    });
    return { message: msg, turnId: null, queued: null };
  }

  private createHumanMessage(input: {
    channel: ChatChannel;
    projectId: string | null;
    subAgentId: string | null;
    meetingId: string | null;
    text: string;
    attachments: ChatAttachmentDTO[];
    mentions?: string[];
    extraMeta?: Record<string, unknown>;
  }): MessageDTO {
    const mentions = input.mentions && input.mentions.length > 0 ? input.mentions : undefined;
    const meta = { ...(mentions ? { mentions } : {}), ...(input.extraMeta ?? {}) };
    return this.deps.sqlite.transaction(() => {
      const placeholderSeq = this.deps.journal.getLatestSeqId() + 1;
      const created = this.deps.repos.messages.create({
        seqId: placeholderSeq,
        channel: input.channel,
        projectId: input.projectId,
        subAgentId: input.subAgentId,
        meetingId: input.meetingId,
        senderKind: "human",
        senderName: "YOU",
        contentMd: input.text,
        attachments: input.attachments,
        ...(Object.keys(meta).length > 0 ? { meta } : {}),
      });
      const enriched: MessageDTO = {
        ...created,
        ...(mentions ? { mentions } : {}),
      };
      const ev = this.deps.journal.append({
        type: "chat.message",
        ...(input.projectId ? { projectId: input.projectId } : {}),
        ...(input.subAgentId ? { subAgentId: input.subAgentId } : {}),
        ...(input.meetingId ? { meetingId: input.meetingId } : {}),
        payload: { message: enriched },
      });
      this.deps.sqlite.db
        .query("UPDATE messages SET seq_id = ? WHERE id = ?")
        .run(ev.seqId, created.id);
      return { ...enriched, seqId: ev.seqId };
    });
  }

  private emitTurnError(
    err: unknown,
    target: { channel: ChatChannel; projectId?: string | null; subAgentId?: string | null; meetingId?: string | null },
  ): void {
    if (this.stopping) return;
    const errMsg = err instanceof Error ? err.message : String(err);
    const structured = err as {
      annaLastError?: WorkerLastErrorDTO;
      failedPrompt?: string;
      cli?: CliDriverId;
    } | null;
    const lastErr = structured?.annaLastError ?? null;
    const errorCategory = lastErr?.category ?? null;
    const canSwitchCli =
      isCliSwitchRecommendedErrorCategory(errorCategory) ||
      isCliSwitchRecommendedErrorText(errMsg);
    try {
      const effectiveChannel: ChatChannel = target.channel === "project" ? "anna" : target.channel;
      this.deps.sqlite.transaction(() => {
        const placeholderSeq = this.deps.journal.getLatestSeqId() + 1;
        const createdErr = this.deps.repos.messages.create({
          seqId: placeholderSeq,
          channel: effectiveChannel,
          projectId: target.projectId ?? null,
          subAgentId: target.subAgentId ?? null,
          meetingId: target.meetingId ?? null,
          senderKind: "system",
          senderName: "SYSTEM",
          subtag: "CLI Error",
          tone: "red",
          contentMd: `CLI 调用失败：${errMsg}`,
          meta: {
            kind: "cli_error",
            ...(errorCategory ? { errorCategory } : {}),
            ...(lastErr?.code ? { errorCode: lastErr.code } : {}),
            errorMessage: lastErr?.message ?? errMsg.slice(0, 260),
            ...(lastErr?.recoveryHint ? { recoveryHint: lastErr.recoveryHint } : {}),
            ...(structured?.failedPrompt ? { failedPrompt: structured.failedPrompt } : {}),
            ...(structured?.cli ? { cli: structured.cli } : {}),
            canSwitchCli,
          },
        });
        const ev = this.deps.journal.append({
          type: "chat.message",
          ...(target.projectId ? { projectId: target.projectId } : {}),
          ...(target.subAgentId ? { subAgentId: target.subAgentId } : {}),
          ...(target.meetingId ? { meetingId: target.meetingId } : {}),
          payload: { message: createdErr },
        });
        this.deps.sqlite.db
          .query("UPDATE messages SET seq_id = ? WHERE id = ?")
          .run(ev.seqId, createdErr.id);
      });
    } catch {
      // Ignore late turn errors arriving after daemon shutdown closed SQLite
    }
  }

  // ==========================================================================
  // Network Outage Recovery (#17): gentle notices & in-place chat_queue resume
  // ==========================================================================

  private emitNetworkRecoveryNotice(notice: NetworkSystemNotice): void {
    if (this.stopping) return;
    try {
      const effectiveChannel = notice.channel === "project" ? "anna" : notice.channel;
      this.deps.sqlite.transaction(() => {
        const placeholderSeq = this.deps.journal.getLatestSeqId() + 1;
        const msg = this.deps.repos.messages.create({
          seqId: placeholderSeq,
          channel: effectiveChannel,
          projectId: notice.projectId,
          subAgentId: notice.subAgentId,
          senderKind: "system",
          senderName: "SYSTEM",
          subtag: notice.subtag,
          tone: notice.tone,
          contentMd: notice.contentMd,
        });
        const ev = this.deps.journal.append({
          type: "chat.message",
          ...(notice.projectId ? { projectId: notice.projectId } : {}),
          ...(notice.subAgentId ? { subAgentId: notice.subAgentId } : {}),
          payload: { message: msg },
        });
        this.deps.sqlite.db
          .query("UPDATE messages SET seq_id = ? WHERE id = ?")
          .run(ev.seqId, msg.id);
      });
    } catch {
      // Ignore late notices after shutdown closed SQLite
    }
  }

  /**
   * Re-dispatches an interrupted session in-place once connectivity recovers.
   * Preserves original `externalSid` and `worktreePath` without resetting any code.
   */
  public resumeInterruptedSession(record: InterruptedSessionRecord, resumePrompt: string): void {
    if (this.stopping) return;
    if (record.channel === "project") {
      // Two-tier architecture: retired Tier 2 project channel recovery rows are cancelled cleanly.
      this.deps.repos.recovery.markCancelled(record.conversationKey);
      return;
    } else if (record.channel === "sub_agent" && record.subAgentId) {
      const sa = this.deps.repos.subAgents.getById(record.subAgentId);
      if (
        !sa ||
        sa.takeoverActive ||
        sa.merged ||
        sa.status === "ok" ||
        sa.status === "discarded" ||
        sa.status === "archived" ||
        sa.status === "pending_gc"
      ) {
        return;
      }
      if (!sa.worktreePath || !existsSync(sa.worktreePath)) {
        this.deps.repos.recovery.markFailed(record.conversationKey, "worktree_missing");
        const failed = this.deps.repos.subAgents.update(sa.id, { status: "failed" })!;
        this.deps.journal.append({
          type: "subagent.updated",
          projectId: failed.projectId,
          subAgentId: failed.id,
          payload: { subAgent: failed },
        });
        this.emitNetworkRecoveryNotice({
          channel: "sub_agent",
          projectId: sa.projectId,
          subAgentId: sa.id,
          subtag: "自动恢复",
          tone: "red",
          contentMd: `网络已恢复，但子代理 ${sa.code} 的工作目录已不存在（${sa.worktreePath}），无法自动续跑，已标记为失败。`,
        });
        return;
      }
    }

    const target: QueueTarget = {
      conversationKey: record.conversationKey,
      channel: record.channel,
      projectId: record.projectId,
      subAgentId: record.subAgentId,
    };
    this.dispatchRecoveryTurn(target, resumePrompt, "network_recovery");
  }

  // ==========================================================================
  // ANNA Dispatch Persistence & 3-Tier Worker -> ANNA Auto-Wake Pipeline
  // ==========================================================================

  /** Persists and broadcasts an ANNA-authored dispatch / follow-up instruction into a Worker's chat stream. */
  public persistCaptainSubAgentMessage(input: {
    projectId: string;
    subAgentId: string;
    contentMd: string;
    subtag: string;
  }): MessageDTO {
    const project = this.deps.repos.projects.getById(input.projectId);
    const sa = this.deps.repos.subAgents.getById(input.subAgentId);
    const senderName = "ANNA";
    const dispatchKind = input.subtag === "初次派单" ? "initial_spawn" : "followup_dispatch";
    return this.deps.sqlite.transaction(() => {
      const placeholderSeq = this.deps.journal.getLatestSeqId() + 1;
      const msg = this.deps.repos.messages.create({
        seqId: placeholderSeq,
        channel: "sub_agent",
        projectId: input.projectId,
        subAgentId: input.subAgentId,
        senderKind: "anna",
        senderName,
        subtag: input.subtag,
        contentMd: input.contentMd,
        meta: {
          dispatchKind,
          correlationId: uuidv7("corr"),
          ...(sa ? { targetCode: sa.code, branch: sa.branch, isolationMode: sa.isolationMode ?? "worktree" } : {}),
          ...(project ? { projectName: project.name } : {}),
        },
      });
      const ev = this.deps.journal.append({
        type: "chat.message",
        projectId: input.projectId,
        subAgentId: input.subAgentId,
        payload: { message: msg },
      });
      this.deps.sqlite.db
        .query("UPDATE messages SET seq_id = ? WHERE id = ?")
        .run(ev.seqId, msg.id);
      return msg;
    });
  }

  /**
   * 3-Tier Worker -> ANNA Auto-Wake Coalescing Pipeline (Phase 2 P2-3):
   * - Covers all 5 lifecycle event kinds: `handoff`, `review_implicit`,
   *   `waiting`, `failed`, `blocked`.
   * - Level 1 (Per-Project Sibling Wait): for non-urgent passing events when same-project siblings
   *   are still `running`/`provisioning`, buffers up to 10s (15s hard cap from wave's first event).
   *   `failed`, `blocked`, verify failures, and newly unlocked plan steps skip Level 1.
   * - Level 2 (Cross-Project Global Debounce): 2.5s single global debounce timer across all projects,
   *   deduplicated by `subAgentId` and grouped cleanly by `projectId`.
   * - Level 3 (Busy-Safe Queue Atomic Upsert): always enqueues into `anna:global` via
   *   `ChatQueueRepo.enqueueOrMergeAutoWake` with `mode: "queue", routedFrom: "subagent_autowake"` —
   *   NEVER interrupts ANNA with `steer`!
   */
  public notifyAnnaOfWorkerEvent(evt: WorkerLifecycleEvent): boolean {
    return this.autoWake.notify(evt);
  }

  /**
   * @deprecated Backward-compatible shim delegating to {@link notifyAnnaOfWorkerEvent}.
   */
  public notifyCaptainOfSubAgentEvent(input: {
    subAgentId: string;
    trigger: "handoff" | "review" | "failed";
    turnId?: string | null;
    summaryMd?: string | null;
    verifyPassed?: boolean | null;
    diffStats?: { add: number; del: number };
    scopeViolations?: string[];
    errorMessage?: string | null;
    unlockedStepIds?: string[];
  }): boolean {
    const kind: WorkerAutoWakeEventKind =
      input.trigger === "review" ? "review_implicit" : input.trigger;
    return this.notifyAnnaOfWorkerEvent({
      subAgentId: input.subAgentId,
      kind,
      turnId: input.turnId,
      summaryMd: input.summaryMd,
      verifyPassed: input.verifyPassed,
      diffStats: input.diffStats,
      scopeViolations: input.scopeViolations,
      errorMessage: input.errorMessage,
      unlockedStepIds: input.unlockedStepIds,
    });
  }

  public invalidatePendingAutoWake(subAgentId: string): void {
    this.autoWake.invalidate(subAgentId);
  }

  public notifyAnnaOfOrphanReviews(agents: SubAgentDTO[]): boolean {
    return this.autoWake.notifyOrphanReviews(agents);
  }

  /**
   * Level 3: Busy-Safe atomic queue upsert into `anna:global` (STRICTLY `mode: "queue"`, NEVER `steer`).
   */
  private enqueueAutoWakeToAnnaGlobal(
    text: string,
    opts?: { replaceTrackedRow?: boolean; skipScheduleDrain?: boolean },
  ): ChatQueueItemDTO {
    const convKey = "anna:global";
    const target: QueueTarget = {
      conversationKey: convKey,
      channel: "anna",
      projectId: null,
      subAgentId: null,
    };
    const item = this.enqueueChat(target, {
      text,
      attachments: [],
      mode: "queue",
      routedFrom: "subagent_autowake",
      ...(opts?.replaceTrackedRow ? { mergeText: (_existing, incoming) => incoming } : {}),
    });
    if (!opts?.skipScheduleDrain && !this.isConversationBusy(convKey)) {
      this.scheduleDrain(convKey);
    }
    return item;
  }

  private assertSubAgentRunnable(subAgent: SubAgentDTO): void {
    if (
      subAgent.merged ||
      subAgent.archivedAt != null ||
      subAgent.status === "ok" ||
      subAgent.status === "archived" ||
      subAgent.status === "discarded" ||
      subAgent.status === "pending_gc"
    ) {
      throw new AnnaRpcError(
        "CONFLICT",
        `该子代理（${subAgent.code} / ${subAgent.id}）已合并归档或进入终态（status=${subAgent.status}），禁止直接恢复过期旧对话冷唤醒；请调用 anna_spawn_worker 并传入 handoffFromAgentIds: ["${subAgent.id}"] 派生新 Worker（仅注入精炼 handoffSummaryMd 并读取最新代码）。`,
        JSON_RPC_ERRORS.CONFLICT,
      );
    }
    if (!subAgent.worktreePath || !existsSync(subAgent.worktreePath)) {
      throw new AnnaRpcError(
        "CONFLICT",
        `该子代理（${subAgent.code} / ${subAgent.id}）工作目录已回收或不存在，禁止冷唤醒；请调用 anna_spawn_worker 并传入 handoffFromAgentIds: ["${subAgent.id}"] 派生新 Worker（仅注入精炼 handoffSummaryMd 并读取最新代码）。`,
        JSON_RPC_ERRORS.CONFLICT,
      );
    }
  }

  public async runSubAgentTurn(input: {
    subAgentId: string;
    prompt: string;
    turnId?: string;
    forkFromSid?: string | null;
    reason?: string;
    isRecoveryResume?: boolean;
    /** Zero-context restart: skip the distilled history preamble on the new CLI session. */
    freshSession?: boolean;
    /** Internal flag for 1x silent in-place crash self-heal retry. */
    isSilentCrashRetry?: boolean;
  }): Promise<string> {
    return (await this.startSubAgentTurn(input)).turnId;
  }

  /** Starts a sub-agent turn; `done` settles (never rejects) once the turn has fully ended. */
  private async startSubAgentTurn(input: {
    subAgentId: string;
    prompt: string;
    turnId?: string;
    forkFromSid?: string | null;
    reason?: string;
    isRecoveryResume?: boolean;
    isStallNudge?: boolean;
    freshSession?: boolean;
    isSilentCrashRetry?: boolean;
    sidechatContext?: PluginSidechatContext;
  }): Promise<{ turnId: string; done: Promise<void> }> {
    if (this.stopping) {
      return { turnId: input.turnId ?? uuidv7("turn"), done: Promise.resolve() };
    }
    const subAgent = this.deps.repos.subAgents.getById(input.subAgentId);
    if (!subAgent) {
      throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${input.subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    if (subAgent.takeoverActive) {
      throw new AnnaRpcError(
        "TAKEOVER_REQUIRED",
        `Sub-agent ${subAgent.code} is under HUMAN_TAKEOVER lock`,
        JSON_RPC_ERRORS.TAKEOVER_REQUIRED,
      );
    }
    this.assertSubAgentRunnable(subAgent);
    this.invalidatePendingAutoWake(subAgent.id);
    this.deps.breaker.assertNotTripped(subAgent.projectId, subAgent.cliDriver);

    const project = this.deps.repos.projects.getById(subAgent.projectId)!;
    const turnId = input.turnId ?? uuidv7("turn");
    let activeCli: CliDriverId = subAgent.cliDriver;
    const initialResolved = await this.deps.driverFactory.resolveDriver(activeCli);
    let activeDriver = initialResolved.driver;
    let activeExecutablePath = initialResolved.executablePath;
    if (this.stopping) {
      return { turnId, done: Promise.resolve() };
    }

    const mcpSession = this.deps.mcpGateway.issueSessionToken({
      roleScope: "sub_agent",
      projectId: project.id,
      subAgentId: subAgent.id,
    });
    const mcpUrl = `${this.deps.getHttpUrl()}/mcp?st=${encodeURIComponent(mcpSession.token)}`;

    const globalMemory = this.deps.memoryV2Service
      ? this.deps.memoryV2Service.listL0AsGlobalMemoryItems()
      : this.deps.repos.memory.listGlobalActive();

    // P0-08 + C-113: Resolve unified RoleProfile / AgentProfile toolPolicy (fail-closed intersection).
    // When `allowWriteFiles === false` (read-only auditor/reviewer), enforce `permissionMode = "readOnly"`
    // AND strip `fastsh` + write-capable external MCP servers!
    const effectiveSecurityPolicy = resolveSubAgentSecurityPolicy(this.deps.repos, subAgent);
    const isReadOnlyBot = effectiveSecurityPolicy?.allowWriteFiles === false;

    const fastshMcp = isReadOnlyBot
      ? null
      : (this.deps.fastshManager?.resolveWorkerMcpServer(subAgent.worktreePath) ?? null);
    const fastshConfigHash = isReadOnlyBot ? undefined : this.deps.fastshManager?.getConfigHashSync();
    const matchedExternalMcps = isReadOnlyBot
      ? []
      : (this.deps.repos.externalMcpServers?.listMatchingForTarget({
          groupId: project.groupId ?? null,
          projectId: project.id,
          subAgentId: subAgent.id,
        }) ?? []);
    const extraMcpServers = mergeExtraMcpServers(
      fastshMcp ? [fastshMcp] : [],
      matchedExternalMcps,
    );

    // A-3: Byte-stable static systemPrompt (no per-round taskSpecMd or dynamic upstreamHandoffs).
    const resolvedRolePrompt = this.deps.repos.subAgents.getResolvedRolePrompt(subAgent.id);
    const boundRole = subAgent.roleId
      ? this.deps.repos.roleProfiles.getByIdOrCode(subAgent.roleId)
      : subAgent.profileId
        ? resolveUnifiedRoleOrProfile(this.deps.repos, subAgent.profileId)?.roleProfile ?? null
        : null;
    const orchestration = normalizeOrchestrationSettings(
      this.deps.repos.settings.getFullSettings().orchestrationSettings,
    );
    const injectHeadlessUiRedline =
      orchestration.headlessUiTestRedline &&
      isUiFrontendWorkerTarget({
        roleCode: boundRole?.code,
        roleName: boundRole?.name,
        workerCode: subAgent.code,
        taskTitle: subAgent.taskTitle,
        allowedPaths: subAgent.allowedPaths,
      });

    const systemPrompt = buildSubAgentSystemPrompt({
      project,
      subAgent,
      globalMemory,
      userName: this.deps.repos.settings.getUserName(),
      fastshEnabled: Boolean(fastshMcp),
      customToolsHint: this.deps.customToolsService?.getAgentHints() ?? null,
      roleCode: boundRole?.code ?? null,
      roleName: boundRole?.name ?? null,
      rolePrompt: resolvedRolePrompt,
      injectHeadlessUiRedline,
      isReadOnly: isReadOnlyBot,
    });

    const abortKey = `sub_agent:${subAgent.id}`;
    const subAgentConvKey = conversationKeyFor("sub_agent", project.id, subAgent.id);
    const abortCtrl = new AbortController();
    this.registerAbortController(abortKey, abortCtrl);
    this.activeSubAgentTurnId.set(subAgent.id, turnId);
    if (fastshConfigHash) {
      this.activeSubAgentFastshHash.set(subAgent.id, fastshConfigHash);
    }
    const isCurrentTurn = () => this.activeSubAgentTurnId.get(subAgent.id) === turnId;

    const isolationMode: IsolationMode = subAgent.isolationMode ?? "worktree";
    if (
      isolationMode === "direct" &&
      !this.deps.repos.subAgents.getDirectBackupPath(subAgent.id)
    ) {
      let headCommit: string | null = null;
      if (existsSync(project.rootPath)) {
        try {
          headCommit = await getHeadCommit(project.rootPath);
        } catch {
          headCommit = null;
        }
      }
      const backup = createDirectBackup({
        annaHome: this.deps.paths.annaHome,
        subAgentId: subAgent.id,
        projectRoot: project.rootPath,
        allowedPaths: isReadOnlyBot ? ["**"] : subAgent.allowedPaths,
        headCommit,
      });
      this.deps.repos.subAgents.setDirectBackupPath(subAgent.id, backup.backupDir);
    }
    if (isolationMode === "worktree") {
      this.deps.diffService.startWatching(subAgent.id, subAgent.worktreePath);
    }

    const isStallNudge = input.isStallNudge === true;
    if (!isStallNudge) {
      this.deps.stallDetector.resetStallNudge(subAgent.id);
    }
    const retryKey =
      this.deps.taskCardService?.findActiveCardIdBySubAgent(subAgent.id) ?? subAgent.id;
    if (!input.isSilentCrashRetry) {
      this.lastSubAgentPrompt.set(subAgent.id, input.prompt);
      if (input.freshSession) {
        this.silentCrashRetryCount.delete(retryKey);
      }
    }
    const runningAgent = this.deps.repos.subAgents.update(subAgent.id, {
      status: "running",
      // Preserve lastHeartbeatAt during a stall-nudge turn until the Worker actually emits substantive output.
      ...(isStallNudge ? {} : { lastHeartbeatAt: Date.now() }),
      reviewNotifiedAt: null,
      lastErrorCategory: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      lastErrorRecoveryHint: null,
      lastErrorAt: null,
      lastErrorRecoverable: null,
      interruptedAt: null,
      interruptedPrompt: null,
      ...(input.freshSession ? { contextTokens: null, contextWindow: null } : {}),
    })!;
    this.deps.journal.append({
      type: "subagent.updated",
      projectId: project.id,
      subAgentId: runningAgent.id,
      payload: { subAgent: runningAgent },
    });
    this.deps.taskCardService?.onWorkerStatusMirror({
      project,
      subAgent: runningAgent,
      status: "running",
    });

    this.deps.repos.recovery.recordTurnStart({
      conversationKey: subAgentConvKey,
      channel: "sub_agent",
      projectId: project.id,
      subAgentId: subAgent.id,
      turnId,
      originalPrompt: input.prompt,
      externalSid: subAgent.externalSid,
      worktreePath: subAgent.worktreePath,
      isRecoveryResume: input.isRecoveryResume,
    });

    const senderName = subAgent.code;
    const permissionMode: PermissionMode = isReadOnlyBot
      ? "readOnly"
      : (project.permissionPolicy ?? this.deps.repos.settings.get().permissionMode ?? "bypass");
    // The sub-agent's own model / thinking win; unset fields inherit the project bot's (same CLI only).
    let activeModel = selectSubAgentTurnModel(subAgent, project.modelConfig);
    const model = activeModel;
    // Respect CLI-engine binding & lazy hot-switch handoff:
    // - If `pendingCliHandoff` is set (after an in-place CLI switch), start a fresh session on the new CLI
    //   and lazily inject distilled checkpoint + recent turns + live worktree git status & unfinished checklist.
    // - Otherwise, only resume `externalSid` when it was produced by the same CLI.
    const skipPreamble = Boolean(input.forkFromSid) || input.freshSession === true;
    const pendingHandoff = skipPreamble ? null : (subAgent.pendingCliHandoff ?? null);
    const sidBinding = this.deps.repos.subAgents.getSidBinding(subAgent.id);
    const sidRes = pendingHandoff
      ? { externalSid: null, cliSwitched: true }
      : resolveResumableSid(sidBinding.sid ?? subAgent.externalSid, sidBinding.cli, subAgent.cliDriver);
    const effectiveExternalSid = input.freshSession === true ? null : sidRes.externalSid;

    let gitStatusShort: string | null = null;
    if (pendingHandoff && existsSync(subAgent.worktreePath)) {
      try {
        const gitRes = await execGit(subAgent.worktreePath, ["status", "--short"], {
          timeoutMs: 4_000,
          allowFailure: true,
        });
        if (gitRes.exitCode === 0) {
          gitStatusShort = gitRes.stdout.trim();
        }
      } catch {
        // Non-git or unavailable directory: omit git status safely
      }
    }
    // A-15: Lazy preamble construction — only build when hot-switching CLI or when an existing
    // session ID might need resume-failure fallback. Brand-new / fresh sessions get `undefined`.
    const newSessionPreamble = skipPreamble
      ? undefined
      : pendingHandoff
        ? buildCliSwitchHandoffPreamble({
            handoff: pendingHandoff,
            checkpoint: null,
            messages: this.deps.repos.messages.listHistory({
              channel: "sub_agent",
              subAgentId: subAgent.id,
              limit: 24,
            }).messages,
            currentPrompt: input.prompt,
            assistantKinds: ["worker"],
            workerContext: {
              code: subAgent.code,
              isolationMode,
              worktreePath: subAgent.worktreePath,
              branch: subAgent.branch,
              gitStatusShort,
              checklist: subAgent.checklist ?? [],
            },
          })
        : buildRecentConversationHandoff(
            this.deps.repos.messages.listHistory({ channel: "sub_agent", subAgentId: subAgent.id, limit: 12 }).messages,
            { currentPrompt: input.prompt, assistantKinds: ["worker"] },
          );
    const turnStartedAt = Date.now();
    const checklistBeforeJson = JSON.stringify(subAgent.checklist ?? []);
    const trace = this.deps.traces?.startTurn({
      turnId,
      scope: { kind: "subagent", id: subAgent.id, name: senderName, projectId: project.id },
      cli: subAgent.cliDriver,
      modelId: model.modelId ?? null,
    });

    const execPromise = (async () => {
      let streamedCostUsd = 0;
      let toolCallCount = 0;
      let errorLogs: string[] = [];
      let warnLogs: string[] = [];
      let currentExternalSid = effectiveExternalSid;
      let quotaFallbackAttempts = 0;
      const runSingleAttempt = async (attemptPrompt: string) => {
        streamedCostUsd = 0;
        toolCallCount = 0;
        errorLogs = [];
        warnLogs = [];
        return await activeDriver.runTurn({
          cli: activeCli,
          executablePath: activeExecutablePath,
          cwd: subAgent.worktreePath,
          prompt: attemptPrompt,
          systemPrompt,
          permissionMode,
          ...activeModel,
          cliPricing: this.deps.repos.settings.getFullSettings().cliPricing,
          externalSid: currentExternalSid,
          forkFromSid: input.forkFromSid ?? null,
          mcpUrl,
          mcpSessionToken: mcpSession.token,
          // agy shares one per-user schema dir per MCP server name: Workers must never mount as `anna`
          // or they overwrite the global ANNA session's tool schemas (→ `unknown tool: call_mcp_tool`).
          ...(activeCli === "antigravity" ? { annaMcpServerName: ANNA_WORKER_MCP_SERVER_NAME } : {}),
          requireMcpHandshake:
            activeCli === "antigravity" &&
            process.env.ANNA_AGY_USE_PRINT !== "1" &&
            !activeExecutablePath.startsWith("fixture:"),
          verifyMcpConnected: () =>
            Boolean((this.deps.mcpGateway.getSession(mcpSession.token)?.requestsCount ?? 0) > 0),
          ...(extraMcpServers.length > 0 ? { extraMcpServers } : {}),
          ...(fastshConfigHash ? { fastshConfigHash } : {}),
          ...(newSessionPreamble ? { newSessionPreamble } : {}),
          sessionScopeKey: abortKey,
          mcpSessionLease: mcpLeaseFactory(this.deps.mcpGateway, {
            roleScope: "sub_agent",
            projectId: project.id,
            subAgentId: subAgent.id,
          }),
          env: buildIsolatedWorktreeEnv(
            project,
            subAgent.worktreePath,
            subAgent.branch,
            subAgent.portOffset,
            {
              // R2-P0-06: Strip ANNA_HOME & ANNA_ENDPOINT_SCRIPT (which exposes master authToken in endpoint.cmd/daemon.json)
              // from Worker child processes; Workers authenticate strictly via their scoped MCP `?st=` session token!
              ANNA_BASE_URL: this.deps.getHttpUrl(),
              ANNA_ROLE: "sub_agent",
              ANNA_SUB_AGENT_ID: subAgent.id,
            },
            {
              huacnleeCargoBinDir: this.deps.cargoCacheManager?.getActiveEnvConfigSync()?.binDir,
              huacnleeCargoHomeDir: this.deps.cargoCacheManager?.getActiveEnvConfigSync()?.cargoHomeDir,
              customToolsEnv: this.deps.customToolsService?.getInjectedEnv(),
            },
          ),
          rawLogPath: subAgent.rawLogPath,
          processGuardKey: subAgent.id,
          paths: this.deps.paths,
          processRegistry: this.deps.processRegistry,
          signal: abortCtrl.signal,
          registerForceCancel: (fn) => this.registerForceCancel(abortKey, fn),
          hasTurnSubmittedHandoff: () =>
            this.submittedHandoffTurns.has(`${subAgent.id}:${turnId}`) ||
            this.autoWake.hasNotifiedTurn(`${subAgent.id}:${turnId}`),
          onEvent: (ev) => {
            const isSubstantive =
              ev.type === "delta" ||
              ev.type === "trace" ||
              ev.type === "activity" ||
              (ev.type === "log" &&
                (ev.log.tag === "tool" || ev.log.tag === "mcp" || ev.log.tag === "err"));
            if (isSubstantive) {
              this.deps.stallDetector.touchHeartbeat(subAgent.id, { throttled: true });
            } else if (!isStallNudge) {
              this.deps.stallDetector.recordPassiveHeartbeat(subAgent.id);
            }
            if (ev.type === "session_id") {
              this.deps.repos.subAgents.update(subAgent.id, {
                externalSid: ev.sessionId,
                externalSidCli: activeCli,
              });
              this.deps.repos.recovery.updateExternalSid(subAgentConvKey, ev.sessionId);
            } else if (ev.type === "delta") {
              if (ev.text.trim().length > 0) {
                this.markTurnReplying(abortKey, abortCtrl);
              }
              this.deps.coalescer.pushChatDelta({
                channel: "sub_agent",
                turnId,
                senderName,
                projectId: project.id,
                subAgentId: subAgent.id,
                textDelta: ev.text,
              });
            } else if (ev.type === "log") {
              if (ev.log.tag === "tool" || ev.log.tag === "mcp") {
                toolCallCount += 1;
              } else if (ev.log.tag === "err" && errorLogs.length < 12) {
                errorLogs.push(ev.log.msg);
              } else if (ev.log.tag === "warn" && warnLogs.length < 8) {
                warnLogs.push(ev.log.msg);
              }
              this.deps.ptyHub.appendStructuredLog(subAgent.id, ev.log);
              this.deps.coalescer.pushSubAgentLog(subAgent.id, ev.log, project.id);
            } else if (ev.type === "cost") {
              streamedCostUsd += ev.costUsd;
            } else if (ev.type === "trace") {
              if (ev.item.kind === "tool") {
                toolCallCount += 1;
                if (ev.item.status === "running") {
                  this.clearTurnReplying(abortKey, abortCtrl);
                }
              }
              trace?.record(ev.item);
            }
          },
          onPermissionRequest: async (permReq) => {
            const curSa = this.deps.repos.subAgents.getById(subAgent.id) ?? subAgent;
            this.deps.taskCardService?.onWorkerStatusMirror({
              project,
              subAgent: curSa,
              status: "blocked",
              livePhase: "blocked",
              liveSummary: permReq.title,
            });
            try {
              const res = await this.deps.decisionGate.requestDecision({
                projectId: project.id,
                subAgentId: subAgent.id,
                sourceKind: "acp_permission",
                category: "ACP 权限拦截",
                riskLevel: "high",
                title: permReq.title,
                description: permReq.description,
                commandPreview: permReq.commandPreview ?? null,
                rawToolInput: permReq.rawToolInput,
                trustFingerprint: permReq.trustFingerprint ?? null,
                options: [
                  { id: "allow_once", label: "仅本次放行", sub: "允许执行此操作", rec: true },
                  {
                    id: "allow_trust",
                    label: "放行并信任同类操作",
                    sub: "写入项目信任规则，后续自动放行",
                    grantTrustRule: true,
                  },
                  { id: "deny", label: "拒绝执行", sub: "拦截该操作并告知子代理" },
                ],
              });
              return res.chosenOptionId !== "deny";
            } finally {
              const resumedSa = this.deps.repos.subAgents.getById(subAgent.id);
              if (resumedSa && resumedSa.status === "running" && isCurrentTurn()) {
                this.deps.taskCardService?.onWorkerStatusMirror({
                  project,
                  subAgent: resumedSa,
                  status: "running",
                });
              }
            }
          },
        });
      };

      const tryRuntimeQuotaFallback = async (
        diagnosis: WorkerExecutionDiagnosis,
      ): Promise<boolean> => {
        if (
          diagnosis.category !== "quota_exceeded" ||
          abortCtrl.signal.aborted ||
          !this.deps.modelCooldownLedger ||
          quotaFallbackAttempts >= 2
        ) {
          return false;
        }
        const fromCli = activeCli;
        const fromModelId = activeModel.modelId ?? subAgent.modelId ?? "";
        const cooldown = this.deps.modelCooldownLedger.recordCooldown({
          cli: fromCli,
          modelId: fromModelId,
          retryAfterHint: diagnosis.retryAfterHint,
          reason: diagnosis.message,
        });
        this.deps.journal.broadcast({
          seqId: 0,
          transient: true,
          ts: Date.now(),
          type: "orchestration.cooldownUpdated",
          payload: { cooldowns: this.deps.modelCooldownLedger.listActive() },
        });

        const fullSettings = this.deps.repos.settings.getFullSettings();
        const disabledClis = new Set<CliDriverId>();
        for (const candidateCli of CLI_DRIVER_IDS) {
          if (fullSettings.providerConfigs?.[candidateCli]?.enabled === false) {
            disabledClis.add(candidateCli);
          }
        }
        const effectiveRole = subAgent.roleId
          ? findEffectiveProjectRole(this.deps.repos.roleProfiles.list(), project, subAgent.roleId)?.role ?? boundRole
          : boundRole;
        const nextTarget = this.deps.modelCooldownLedger.selectAvailableFallback({
          current: {
            cli: fromCli,
            modelId: fromModelId,
            thinking: activeModel.thinkingLevel ?? subAgent.thinking ?? "high",
          },
          roleFallback: effectiveRole?.fallbackModel ?? null,
          disabledClis,
        });
        if (!nextTarget) {
          return false;
        }

        let resolvedNext: Awaited<ReturnType<typeof this.deps.driverFactory.resolveDriver>>;
        try {
          resolvedNext = await this.deps.driverFactory.resolveDriver(nextTarget.cli);
        } catch {
          return false;
        }

        quotaFallbackAttempts += 1;
        activeCli = nextTarget.cli;
        activeModel = {
          modelId: nextTarget.modelId,
          thinkingLevel: nextTarget.thinking,
        };
        activeDriver = resolvedNext.driver;
        activeExecutablePath = resolvedNext.executablePath;
        currentExternalSid = null;

        const fallbackNote = `运行期触发 429 限流（${fromCli}/${fromModelId || "default"}，冷却 ${Math.round(cooldown.cooldownMs / 60_000)}m），已原地热切备模 ${nextTarget.cli}/${nextTarget.modelId} (${nextTarget.thinking}) 续跑`;
        const updatedSa = this.deps.repos.subAgents.update(subAgent.id, {
          cliDriver: activeCli,
          modelId: nextTarget.modelId,
          thinking: nextTarget.thinking,
          externalSid: null,
          externalSidCli: null,
          fallbackReason: fallbackNote,
        });
        if (updatedSa) {
          this.deps.journal.append({
            type: "subagent.updated",
            projectId: project.id,
            subAgentId: updatedSa.id,
            payload: { subAgent: updatedSa },
          });
        }
        const log = {
          ts: new Date().toTimeString().slice(0, 8),
          tag: "warn" as const,
          msg: `[self-heal:429] ${fallbackNote}`,
        };
        this.deps.ptyHub.appendStructuredLog(subAgent.id, log);
        this.deps.coalescer.pushSubAgentLog(subAgent.id, log, project.id);
        recordOrchV2Probe(
          {
            event: "model_429_fallback",
            auto_fallback_count: 1,
            cooldown_ms: cooldown.cooldownMs,
            from_cli: fromCli,
            from_model: fromModelId || "default",
            to_cli: nextTarget.cli,
            to_model: nextTarget.modelId,
          },
          { enabled: this.deps.featureFlags?.v2Probe },
        );
        return true;
      };

      const logSilentCrashRetry = (diagnosis: WorkerExecutionDiagnosis) => {
        const log = {
          ts: new Date().toTimeString().slice(0, 8),
          tag: "warn" as const,
          msg: `[self-heal] 检测到可恢复 CLI 闪退（${diagnosis.category}: ${diagnosis.message}），静默原地续跑第 1/1 次…`,
        };
        this.deps.ptyHub.appendStructuredLog(subAgent.id, log);
        this.deps.coalescer.pushSubAgentLog(subAgent.id, log, project.id);
        console.warn(
          `[annad] [self-heal] ${subAgent.code}: ${diagnosis.category} (${diagnosis.message}) → silent in-place retry 1/1`,
        );
      };

      try {
        let result!: Awaited<ReturnType<typeof runSingleAttempt>>;
        let explicitDiagnosis: WorkerExecutionDiagnosis | null = null;
        const sidechatBlock = input.sidechatContext
          ? formatSidechatPromptBlock(clampSidechatContext(input.sidechatContext))
          : "";
        let attemptPrompt = sidechatBlock ? `${input.prompt}\n\n${sidechatBlock}` : input.prompt;
        while (true) {
          let thrownErr: unknown = null;
          try {
            result = await runSingleAttempt(attemptPrompt);
          } catch (err) {
            thrownErr = err;
          }

          if (wasDaemonShutdown(abortCtrl.signal)) {
            return;
          }
          if (!isCurrentTurn()) {
            return;
          }

          if (thrownErr !== null) {
            const thrownDiag = classifyThrownWorkerError(thrownErr);
            if (await tryRuntimeQuotaFallback(thrownDiag)) {
              attemptPrompt = `[内部自愈续跑 · 429 热切备模] 上一模型触发 429 限流，已在原槽位自动切换至备用模型续跑。请先核查当前工作区/远端已完成状态，避免重复执行非幂等操作，直接补完剩余步骤并提交交接。\n\n原任务指令：\n${input.prompt}`;
              continue;
            }
            const retriesUsed = this.silentCrashRetryCount.get(retryKey) ?? 0;
            if (
              !abortCtrl.signal.aborted &&
              isSilentCrashAutoRetryEligible(thrownDiag) &&
              retriesUsed < 1
            ) {
              this.silentCrashRetryCount.set(retryKey, retriesUsed + 1);
              logSilentCrashRetry(thrownDiag);
              const freshSa = this.deps.repos.subAgents.getById(subAgent.id);
              currentExternalSid = freshSa?.externalSid ?? currentExternalSid;
              attemptPrompt = `[内部自愈续跑] 上一 CLI 执行进程偶发闪退，已在原工作区原地自动恢复，请基于当前工作区现状继续完成本轮未完工作。\n\n原任务指令：\n${input.prompt}`;
              continue;
            }
            throw thrownErr;
          }

          if (result.externalSid) {
            currentExternalSid = result.externalSid;
            this.deps.repos.subAgents.update(subAgent.id, {
              externalSid: result.externalSid,
              externalSidCli: activeCli,
            });
            this.deps.repos.recovery.updateExternalSid(subAgentConvKey, result.externalSid);
          }

          const wasAttemptAborted = Boolean(result.aborted || abortCtrl.signal.aborted);
          const curBeforeErrorEval = this.deps.repos.subAgents.getById(subAgent.id);
          const handoffTurnKey = `${subAgent.id}:${turnId}`;
          const handoffSubmittedInTurn =
            this.submittedHandoffTurns.has(handoffTurnKey) ||
            this.autoWake.hasNotifiedTurn(handoffTurnKey) ||
            (curBeforeErrorEval?.status === "review" && Boolean(curBeforeErrorEval.handoffSummaryMd));

          explicitDiagnosis = !wasAttemptAborted
            ? evaluateWorkerTurnError({
                result,
                errorLogs,
                warnLogs,
                hasEffectiveWork: toolCallCount > 0,
                handoffSubmittedInTurn,
              })
            : null;

          if (explicitDiagnosis) {
            if (await tryRuntimeQuotaFallback(explicitDiagnosis)) {
              attemptPrompt = `[内部自愈续跑 · 429 热切备模] 上一模型触发 429 限流，已在原槽位自动切换至备用模型续跑。请先核查当前工作区/远端已完成状态，避免重复执行非幂等操作，直接补完剩余步骤并提交交接。\n\n原任务指令：\n${input.prompt}`;
              continue;
            }
            const retriesUsed = this.silentCrashRetryCount.get(retryKey) ?? 0;
            if (
              !wasAttemptAborted &&
              !abortCtrl.signal.aborted &&
              isSilentCrashAutoRetryEligible(explicitDiagnosis) &&
              retriesUsed < 1
            ) {
              this.silentCrashRetryCount.set(retryKey, retriesUsed + 1);
              logSilentCrashRetry(explicitDiagnosis);
              attemptPrompt = `[内部自愈续跑] 上一 CLI 执行进程偶发闪退，已在原工作区原地自动恢复，请基于当前工作区现状继续完成本轮未完工作。\n\n原任务指令：\n${input.prompt}`;
              continue;
            }
          }
          break;
        }

        this.markTurnSettling(abortKey, abortCtrl);
        this.deps.coalescer.flushNow();
        const ctxTokens = computeTurnTotalContextTokens(result.usage);
        const ctxWindow = resolveContextWindowTokens({
          officialWindowTokens: result.usage?.contextWindow,
          configuredWindow:
            project.modelConfig?.contextWindow ??
            project.modelConfig?.context ??
            null,
        });
        const enrichedUsage =
          result.usage && ctxWindow !== null && !result.usage.contextWindow
            ? { ...result.usage, contextWindow: ctxWindow }
            : result.usage;
        const reportedModelId =
          result.effectiveModelId !== undefined
            ? result.effectiveModelId?.trim() || null
            : (model.modelId ?? null);
        const reportedThinking =
          result.effectiveThinkingLevel !== undefined
            ? (result.effectiveThinkingLevel ?? null)
            : (model.thinkingLevel ?? null);
        if (result.effectiveModelId !== undefined) {
          trace?.setModelId(reportedModelId);
        }
        trace?.setUsage(enrichedUsage);
        if (ctxTokens !== null && ctxTokens > 0) {
          this.deps.repos.subAgents.update(subAgent.id, {
            contextTokens: ctxTokens,
            contextWindow: ctxWindow,
          });
        }
        trace?.end(result.aborted ? "aborted" : result.exitCode !== 0 ? "error" : "ok", {
          stopReason:
            result.stopReason ??
            (result.aborted ? "cancelled" : result.exitCode === 0 ? "end_turn" : "process_exit"),
          exitCode: result.exitCode,
        });
        const turnCostUsd = resolveTurnCostUsd({
          cli: subAgent.cliDriver,
          modelId: reportedModelId ?? model.modelId,
          usage: result.usage,
          reportedCostUsd: result.costUsd > 0 ? result.costUsd : streamedCostUsd,
          pricingTable: this.deps.repos.settings.getFullSettings().cliPricing,
        });
        if (turnCostUsd > 0) {
          this.deps.breaker.recordCost(project.id, turnCostUsd, subAgent.id, subAgent.cliDriver);
        }
        if (result.usedPreamble) {
          console.warn(`[annad] ${subAgent.code}: new ${subAgent.cliDriver} session → recent_conversation_handoff injected`);
        }

        const wasAborted = Boolean(result.aborted || abortCtrl.signal.aborted);

        if (explicitDiagnosis) {
          if (
            explicitDiagnosis.retryableByNetworkRecovery &&
            this.deps.networkRecovery &&
            !abortCtrl.signal.aborted
          ) {
            const recRes = this.deps.networkRecovery.recordInterruption({
              conversationKey: subAgentConvKey,
              channel: "sub_agent",
              projectId: project.id,
              subAgentId: subAgent.id,
              externalSid: result.externalSid ?? subAgent.externalSid ?? null,
              worktreePath: subAgent.worktreePath,
              originalPrompt: input.prompt,
              errorReason: explicitDiagnosis.message,
            });
            if (recRes.scheduled) {
              const cur = this.deps.repos.subAgents.getById(subAgent.id);
              if (cur && cur.status === "running") {
                const settled = settleRunningChecklistOnWorkerExit(cur.checklist ?? [], "waiting");
                const waiting = this.deps.repos.subAgents.update(subAgent.id, {
                  status: "waiting",
                  lastErrorCategory: explicitDiagnosis.category,
                  lastErrorCode: explicitDiagnosis.code ?? null,
                  lastErrorMessage: explicitDiagnosis.message,
                  lastErrorRecoveryHint: explicitDiagnosis.recoveryHint,
                  lastErrorAt: Date.now(),
                  lastErrorRecoverable: explicitDiagnosis.recoverable,
                  ...(settled.changed ? { checklist: settled.items } : {}),
                })!;
                this.deps.journal.append({
                  type: "subagent.updated",
                  projectId: project.id,
                  subAgentId: waiting.id,
                  payload: { subAgent: waiting },
                });
                this.deps.taskCardService?.onWorkerStatusMirror({
                  project,
                  subAgent: waiting,
                  status: "waiting",
                });
              }
              return;
            }
          }

          this.handleWorkerExecutionFailure({
            projectId: project.id,
            subAgentId: subAgent.id,
            senderName,
            convKey: subAgentConvKey,
            turnId,
            cliDriver: subAgent.cliDriver,
            modelId: model.modelId ?? subAgent.modelId ?? null,
            diagnosis: explicitDiagnosis,
            aborted: false,
            failedPrompt: input.prompt,
          });
          return;
        }

        // Refresh diff early when output & tool calls are both empty so we can catch silent
        // ACP/CLI empty-turn aborts BEFORE persisting a fake "(子代理已完成本轮执行)" reply.
        let prefetchedDiff:
          | {
              diff: {
                stats: { add: number; del: number };
                files: Array<{ filePath: string }>;
                diffHash: string;
                scopeViolations: string[];
              };
              fixedAnnotationIds: string[];
            }
          | null = null;
        if (!wasAborted && (result.text ?? "").trim().length === 0 && toolCallCount === 0) {
          prefetchedDiff =
            isolationMode === "worktree"
              ? await this.deps.diffService.refreshAndBroadcast(subAgent.id)
              : {
                  diff: {
                    stats: { add: 0, del: 0 },
                    files: [] as Array<{ filePath: string }>,
                    diffHash: "",
                    scopeViolations: [] as string[],
                  },
                  fixedAnnotationIds: [] as string[],
                };
          if (!isCurrentTurn()) {
            return;
          }
          const curAfterTurn = this.deps.repos.subAgents.getById(subAgent.id);
          const checklistAfterJson = JSON.stringify(curAfterTurn?.checklist ?? []);
          const checklistProgressed = checklistAfterJson !== checklistBeforeJson;
          const handoffSubmittedInTurn =
            this.submittedHandoffTurns.has(`${subAgent.id}:${turnId}`) ||
            this.autoWake.hasNotifiedTurn(`${subAgent.id}:${turnId}`) ||
            (curAfterTurn?.status === "review" && Boolean(curAfterTurn.handoffSummaryMd));

          const emptyDiagnosis = evaluateEmptyTurnAbort({
            result,
            errorLogs,
            warnLogs,
            toolCallCount,
            diffAdd: prefetchedDiff.diff.stats.add,
            diffDel: prefetchedDiff.diff.stats.del,
            checklistProgressed,
            handoffSubmittedInTurn,
            durationMs: Date.now() - turnStartedAt,
            cliDriver: subAgent.cliDriver,
            modelId: model.modelId ?? subAgent.modelId ?? null,
          });
          if (emptyDiagnosis) {
            this.handleWorkerExecutionFailure({
              projectId: project.id,
              subAgentId: subAgent.id,
              senderName,
              convKey: subAgentConvKey,
              turnId,
              cliDriver: subAgent.cliDriver,
              modelId: model.modelId ?? subAgent.modelId ?? null,
              diagnosis: emptyDiagnosis,
              aborted: false,
              failedPrompt: input.prompt,
            });
            return;
          }
        }

        // Handoff succeeded: clear pending CLI handoff & lastFailedPrompt once the turn finishes cleanly.
        if (!wasAborted && (pendingHandoff || subAgent.lastFailedPrompt)) {
          this.deps.repos.subAgents.update(subAgent.id, {
            pendingCliHandoff: null,
            lastFailedPrompt: null,
          });
        }

        if (wasUserStopped(abortCtrl.signal)) {
          this.deps.repos.recovery.markCancelled(subAgentConvKey, { turnId });
        } else if (wasSteered(abortCtrl.signal)) {
          this.deps.repos.recovery.markCompleted(subAgentConvKey, turnId);
          this.deps.repos.subAgents.resetRestartResumeStreak(subAgent.id);
        } else if (!wasAborted) {
          this.deps.networkRecovery?.markSessionHealthy(subAgentConvKey);
          this.deps.repos.recovery.markCompleted(subAgentConvKey, turnId);
          // C-028: a turn that finished cleanly breaks the consecutive restart auto-resume streak.
          this.deps.repos.subAgents.resetRestartResumeStreak(subAgent.id);
        } else {
          this.deps.repos.recovery.markCancelled(subAgentConvKey, { turnId });
        }

        // A steer / user stop cut this turn short: keep the partial reply, marked as interrupted.
        const reply = resolveTurnReply({
          text: result.text,
          signal: abortCtrl.signal,
          meta: trace?.metaPatch() ?? null,
          steps: trace?.stepsSnapshot(),
          doneFallback: "(子代理已完成本轮执行)",
          durationMs: Date.now() - turnStartedAt,
        });
        const replyText = reply.text;
        const thinkLabel =
          reportedThinking === "off"
            ? "Off"
            : reportedThinking === "low"
              ? "Low"
              : reportedThinking === "medium"
                ? "Medium"
                : reportedThinking === "high"
                  ? "High"
                  : reportedThinking === "extra"
                    ? "Extra"
                    : "";
        const conciseSubtag = [reportedModelId ?? "", thinkLabel].filter(Boolean).join(" · ");
        const enrichedMeta: Record<string, unknown> = {
          ...(reply.meta ?? {}),
          traceTurnId: turnId,
          cli: subAgent.cliDriver,
          ...(reportedModelId ? { modelId: reportedModelId } : {}),
          ...(reportedThinking ? { thinking: reportedThinking } : {}),
        };
        this.deps.sqlite.transaction(() => {
          const placeholderSeq = this.deps.journal.getLatestSeqId() + 1;
          const msg = this.deps.repos.messages.create({
            seqId: placeholderSeq,
            channel: "sub_agent",
            projectId: project.id,
            subAgentId: subAgent.id,
            senderKind: "worker",
            senderName,
            subtag: conciseSubtag,
            contentMd: replyText,
            meta: enrichedMeta,
          });
          const ev = this.deps.journal.append({
            type: "chat.message",
            projectId: project.id,
            subAgentId: subAgent.id,
            payload: { message: msg },
          });
          this.deps.sqlite.db
            .query("UPDATE messages SET seq_id = ? WHERE id = ?")
            .run(ev.seqId, msg.id);
        });

        // Refresh diff, resolve any fixed annotations, and check 3-strike stall guard (worktree mode only)
        const { diff, fixedAnnotationIds } =
          prefetchedDiff ??
          (isolationMode === "worktree"
            ? await this.deps.diffService.refreshAndBroadcast(subAgent.id)
            : {
                diff: {
                  stats: { add: 0, del: 0 },
                  files: [] as Array<{ filePath: string }>,
                  diffHash: "",
                  scopeViolations: [] as string[],
                },
                fixedAnnotationIds: [] as string[],
              });
        // Re-check turn ownership AFTER async diff refresh (a newer turn may have started meanwhile!)
        if (!isCurrentTurn()) {
          return;
        }
        const deferredHandoff = this.pendingHandoffPayloads.get(`${subAgent.id}:${turnId}`) ?? null;
        if (deferredHandoff) {
          this.pendingHandoffPayloads.delete(`${subAgent.id}:${turnId}`);
        }
        // Clean completion: reset per-round silent crash retry counter
        if (!wasAborted) {
          this.silentCrashRetryCount.delete(retryKey);
        }

        // Check if this Worker was executing an Agent-driven Release (`R-xxx`)
        const activeReleaseId = this.deps.repos.subAgents.getById(subAgent.id)?.activeReleaseId ?? null;
        if (activeReleaseId) {
          const curRelSa = this.deps.repos.subAgents.getById(subAgent.id);
          if (curRelSa) {
            const settled = settleRunningChecklistOnWorkerExit(curRelSa.checklist ?? [], "waiting");
            const waiting = this.deps.repos.subAgents.update(subAgent.id, {
              status: "waiting",
              activeReleaseId: null,
              lastErrorCategory: null,
              lastErrorCode: null,
              lastErrorMessage: null,
              lastErrorRecoveryHint: null,
              lastErrorAt: null,
              lastErrorRecoverable: null,
              ...(settled.changed ? { checklist: settled.items } : {}),
            })!;
            this.deps.journal.append({
              type: "subagent.updated",
              projectId: project.id,
              subAgentId: waiting.id,
              payload: { subAgent: waiting },
            });
          }
          this.deps.releaseService?.onReleaseAgentFinished({
            releaseId: activeReleaseId,
            subAgentId: subAgent.id,
            succeeded: !wasAborted,
            summaryMd: wasAborted ? null : (deferredHandoff?.summaryMd || replyText.slice(0, 2000)),
            errorMessage: wasAborted ? "用户中止了发版任务" : null,
          });
          return;
        }

        if (wasAborted && !deferredHandoff) {
          const cur = this.deps.repos.subAgents.getById(subAgent.id);
          if (cur && cur.status === "running") {
            const settled = settleRunningChecklistOnWorkerExit(cur.checklist ?? [], "waiting");
            const waiting = this.deps.repos.subAgents.update(subAgent.id, {
              status: "waiting",
              ...(settled.changed ? { checklist: settled.items } : {}),
            })!;
            this.deps.journal.append({
              type: "subagent.updated",
              projectId: project.id,
              subAgentId: waiting.id,
              payload: { subAgent: waiting },
            });
            this.deps.taskCardService?.onWorkerStatusMirror({
              project,
              subAgent: waiting,
              status: "waiting",
            });
          }
        } else if (deferredHandoff) {
          // A-4: Worker called `anna_submit_handoff` during this live turn — now that the CLI turn
          // has truly ended, atomically flip both `sub_agents` and `task_cards` to `review` and
          // emit the single authoritative `handoff` Auto-Wake!
          // Standing direct-chat companions (`bypassOrchestrator: true` / `agentRole === "companion"`)
          // settle directly to `waiting` so they never stay pinned in Active `review` cards.
          const cur = this.deps.repos.subAgents.getById(subAgent.id);
          if (cur && cur.status === "running") {
            const companionSlot = isCompanionAgentLike(cur);
            const settledStatus = companionSlot ? ("waiting" as const) : ("review" as const);
            const reviewChecklist = companionSlot
              ? settleRunningChecklistOnWorkerExit(cur.checklist ?? [], "waiting")
              : advanceRunningChecklistToReview(cur.checklist ?? []);
            const updated = this.deps.repos.subAgents.update(subAgent.id, {
              status: settledStatus,
              lastErrorCategory: null,
              lastErrorCode: null,
              lastErrorMessage: null,
              lastErrorRecoveryHint: null,
              lastErrorAt: null,
              lastErrorRecoverable: null,
              ...(reviewChecklist.changed ? { checklist: reviewChecklist.items } : {}),
            })!;
            if (updated.planStepId && !companionSlot) {
              this.deps.repos.plans.updateStep(updated.planStepId, {
                status: "review",
                subAgentId: updated.id,
              });
            }
            this.deps.journal.append({
              type: "subagent.updated",
              projectId: project.id,
              subAgentId: updated.id,
              payload: { subAgent: updated },
            });
            this.deps.taskCardService?.onWorkerStatusMirror({
              project,
              subAgent: updated,
              status: settledStatus,
              feedbackMd: deferredHandoff.summaryMd || updated.handoffSummaryMd || replyText.slice(0, 1000),
            });
          }
        } else if (isCompanionAgentLike(this.deps.repos.subAgents.getById(subAgent.id))) {
          // Direct-chat mode: silently settle into calm `waiting` standby without waking ANNA.
          const cur = this.deps.repos.subAgents.getById(subAgent.id);
          if (cur && cur.status === "running") {
            const settled = settleRunningChecklistOnWorkerExit(cur.checklist ?? [], "waiting");
            const waiting = this.deps.repos.subAgents.update(subAgent.id, {
              status: "waiting",
              lastErrorCategory: null,
              lastErrorCode: null,
              lastErrorMessage: null,
              lastErrorRecoveryHint: null,
              lastErrorAt: null,
              lastErrorRecoverable: null,
              ...(settled.changed ? { checklist: settled.items } : {}),
            })!;
            this.deps.journal.append({
              type: "subagent.updated",
              projectId: project.id,
              subAgentId: waiting.id,
              payload: { subAgent: waiting },
            });
            this.deps.taskCardService?.onWorkerStatusMirror({
              project,
              subAgent: waiting,
              status: "waiting",
              feedbackMd: waiting.handoffSummaryMd ?? replyText.slice(0, 1000),
            });
          }
        } else if (fixedAnnotationIds.length > 0 || input.reason === "annotation_fix") {
          const cur = this.deps.repos.subAgents.getById(subAgent.id);
          const reviewChecklist = advanceRunningChecklistToReview(cur?.checklist ?? []);
          const updated = this.deps.repos.subAgents.update(subAgent.id, {
            status: "review",
            lastErrorCategory: null,
            lastErrorCode: null,
            lastErrorMessage: null,
            lastErrorRecoveryHint: null,
            lastErrorAt: null,
            lastErrorRecoverable: null,
            ...(reviewChecklist.changed ? { checklist: reviewChecklist.items } : {}),
          })!;
          this.deps.journal.append({
            type: "subagent.updated",
            projectId: project.id,
            subAgentId: updated.id,
            payload: { subAgent: updated },
          });
          this.deps.taskCardService?.onWorkerStatusMirror({
            project,
            subAgent: updated,
            status: "review",
            feedbackMd: updated.handoffSummaryMd ?? replyText.slice(0, 1000),
          });
        } else {
          const cur = this.deps.repos.subAgents.getById(subAgent.id);
          if (cur && cur.status === "running") {
            const nextSt = diff.stats.add + diff.stats.del > 0 ? "review" : "waiting";
            const settledChecklist = settleRunningChecklistOnWorkerExit(cur.checklist ?? [], nextSt);
            const updated = this.deps.repos.subAgents.update(subAgent.id, {
              status: nextSt,
              lastErrorCategory: null,
              lastErrorCode: null,
              lastErrorMessage: null,
              lastErrorRecoveryHint: null,
              lastErrorAt: null,
              lastErrorRecoverable: null,
              ...(settledChecklist.changed ? { checklist: settledChecklist.items } : {}),
            })!;
            this.deps.journal.append({
              type: "subagent.updated",
              projectId: project.id,
              subAgentId: updated.id,
              payload: { subAgent: updated },
            });
            this.deps.taskCardService?.onWorkerStatusMirror({
              project,
              subAgent: updated,
              status: nextSt,
              feedbackMd: updated.handoffSummaryMd ?? replyText.slice(0, 1000),
            });
          }
        }

        // Worker -> ANNA Auto-Wake Hook: if turn completed normally (or settled after handoff),
        // wake anna:global exactly ONCE with the authoritative event kind.
        if ((!wasAborted || Boolean(deferredHandoff)) && isCurrentTurn()) {
          this.deps.stallDetector.resetStallNudge(subAgent.id);
          const latest = this.deps.repos.subAgents.getById(subAgent.id);
          if (latest && !latest.takeoverActive && !isCompanionAgentLike(latest)) {
            if (deferredHandoff) {
              this.notifyAnnaOfWorkerEvent({
                subAgentId: subAgent.id,
                kind: "handoff",
                turnId,
                summaryMd: deferredHandoff.summaryMd,
                verifyPassed: deferredHandoff.verifyPassed,
                diffStats: deferredHandoff.diffStats,
                filesChanged: diff.files.length,
                scopeViolations: deferredHandoff.scopeViolations,
                unlockedStepIds: deferredHandoff.unlockedStepIds,
              });
            } else if (latest.status === "review") {
              this.notifyAnnaOfWorkerEvent({
                subAgentId: subAgent.id,
                kind: "review_implicit",
                turnId,
                summaryMd: latest.handoffSummaryMd ?? replyText,
                verifyPassed: latest.verifyPassed,
                diffStats: diff.stats,
                filesChanged: diff.files.length,
                scopeViolations: diff.scopeViolations,
              });
            } else if (latest.status === "waiting") {
              this.notifyAnnaOfWorkerEvent({
                subAgentId: subAgent.id,
                kind: "waiting",
                turnId,
                summaryMd: latest.handoffSummaryMd ?? replyText,
                verifyPassed: latest.verifyPassed,
                diffStats: diff.stats,
                filesChanged: diff.files.length,
                scopeViolations: diff.scopeViolations,
              });
            }
          }
        }
      } catch (err) {
        if (wasDaemonShutdown(abortCtrl.signal)) {
          return;
        }
        if (!isCurrentTurn()) {
          return;
        }
        const diagnosis = classifyThrownWorkerError(err);
        if (
          diagnosis.retryableByNetworkRecovery &&
          this.deps.networkRecovery &&
          !abortCtrl.signal.aborted
        ) {
          this.deps.coalescer.flushNow();
          const cur = this.deps.repos.subAgents.getById(subAgent.id);
          const recRes = this.deps.networkRecovery.recordInterruption({
            conversationKey: subAgentConvKey,
            channel: "sub_agent",
            projectId: project.id,
            subAgentId: subAgent.id,
            externalSid: cur?.externalSid ?? subAgent.externalSid ?? null,
            worktreePath: subAgent.worktreePath,
            originalPrompt: input.prompt,
            errorReason: diagnosis.message,
          });
          if (recRes.scheduled) {
            if (cur && cur.status === "running") {
              const settled = settleRunningChecklistOnWorkerExit(cur.checklist ?? [], "waiting");
              const waiting = this.deps.repos.subAgents.update(subAgent.id, {
                status: "waiting",
                lastErrorCategory: diagnosis.category,
                lastErrorCode: diagnosis.code ?? null,
                lastErrorMessage: diagnosis.message,
                lastErrorRecoveryHint: diagnosis.recoveryHint,
                lastErrorAt: Date.now(),
                lastErrorRecoverable: diagnosis.recoverable,
                ...(settled.changed ? { checklist: settled.items } : {}),
              })!;
              this.deps.journal.append({
                type: "subagent.updated",
                projectId: project.id,
                subAgentId: waiting.id,
                payload: { subAgent: waiting },
              });
              this.deps.taskCardService?.onWorkerStatusMirror({
                project,
                subAgent: waiting,
                status: "waiting",
              });
            }
            return;
          }
        }

        if (wasUserStopped(abortCtrl.signal)) {
          this.deps.repos.recovery.markCancelled(subAgentConvKey, { turnId });
        }
        this.handleWorkerExecutionFailure({
          projectId: project.id,
          subAgentId: subAgent.id,
          senderName,
          convKey: subAgentConvKey,
          turnId,
          cliDriver: subAgent.cliDriver,
          modelId: model.modelId ?? subAgent.modelId ?? null,
          diagnosis,
          aborted: abortCtrl.signal.aborted,
          skipRecoveryMarkFailed: wasUserStopped(abortCtrl.signal),
          failedPrompt: input.prompt,
        });
      } finally {
        this.deps.stallDetector.flushHeartbeat(subAgent.id);
        this.deps.coalescer.clearTurnStreams(turnId);
        trace?.end(abortCtrl.signal.aborted ? "aborted" : "error", {
          stopReason: abortCtrl.signal.aborted ? "cancelled" : "error",
          exitCode: abortCtrl.signal.aborted ? 0 : 1,
        }); // no-op unless the turn threw
        const ownedTurn = this.activeSubAgentTurnId.get(subAgent.id) === turnId;
        if (ownedTurn && !wasDaemonShutdown(abortCtrl.signal)) {
          const curSa = this.deps.repos.subAgents.getById(subAgent.id);
          if (curSa && curSa.status === "running") {
            const settled = settleRunningChecklistOnWorkerExit(curSa.checklist ?? [], "waiting");
            const waiting = this.deps.repos.subAgents.update(subAgent.id, {
              status: "waiting",
              ...(settled.changed ? { checklist: settled.items } : {}),
            });
            if (waiting) {
              this.deps.journal.append({
                type: "subagent.updated",
                projectId: project.id,
                subAgentId: waiting.id,
                payload: { subAgent: waiting },
              });
              this.deps.taskCardService?.onWorkerStatusMirror({
                project,
                subAgent: waiting,
                status: "waiting",
              });
            }
          }
        }
        this.clearAbortController(abortKey, abortCtrl);
        if (ownedTurn) {
          this.activeSubAgentTurnId.delete(subAgent.id);
          this.activeSubAgentFastshHash.delete(subAgent.id);
          if (isolationMode === "worktree") {
            this.deps.diffService.stopWatching(subAgent.id);
            void this.deps.diffService.refreshAndBroadcast(subAgent.id).catch(() => {});
          }
        }
        this.autoWake.clearTurnDedupe(subAgent.id, turnId);
        this.submittedHandoffTurns.delete(`${subAgent.id}:${turnId}`);
        this.pendingHandoffPayloads.delete(`${subAgent.id}:${turnId}`);
        this.deps.mcpGateway.revokeSessionToken(mcpSession.token);
        if (isolationMode === "direct") {
          this.lifecycleService.releaseDirectWriteMutex(project.id);
        }
      }
    })();

    // If invoked for annotation_fix we kick off asynchronously and return turnId immediately
    const done = execPromise.catch(() => {});
    return { turnId, done };
  }

  /**
   * Transitions a Worker to `failed` with structured failure diagnostics,
   * persists a red system message into the Worker's chat stream, and immediately escalates
   * to ANNA Global via `[ANNA SubAgent Auto-Wake]` (unless the turn was explicitly aborted).
   */
  private handleWorkerExecutionFailure(input: {
    projectId: string;
    subAgentId: string;
    senderName: string;
    convKey: string;
    turnId: string | null;
    cliDriver: CliDriverId;
    modelId: string | null;
    diagnosis: WorkerExecutionDiagnosis;
    aborted: boolean;
    skipRecoveryMarkFailed?: boolean;
    failedPrompt?: string | null;
  }): void {
    const { diagnosis } = input;
    if (!input.skipRecoveryMarkFailed) {
      this.deps.repos.recovery.markFailed(
        input.convKey,
        `[${diagnosis.category}] ${diagnosis.message}`,
        input.turnId ?? undefined,
      );
    }

    const cur = this.deps.repos.subAgents.getById(input.subAgentId);
    if (
      cur &&
      !cur.merged &&
      cur.status !== "ok" &&
      cur.status !== "discarded" &&
      cur.status !== "archived" &&
      cur.status !== "pending_gc"
    ) {
      const settled = settleRunningChecklistOnWorkerExit(cur.checklist ?? [], "failed");
      const nextPendingHandoff = cur.pendingCliHandoff
        ? {
            ...cur.pendingCliHandoff,
            ...(input.failedPrompt?.trim() ? { lastFailedPrompt: input.failedPrompt.trim() } : {}),
          }
        : undefined;
      const activeReleaseId = cur.activeReleaseId ?? null;
      const failed = this.deps.repos.subAgents.update(input.subAgentId, {
        status: "failed",
        lastErrorCategory: diagnosis.category,
        lastErrorCode: diagnosis.code ?? null,
        lastErrorMessage: diagnosis.message,
        lastErrorRecoveryHint: diagnosis.recoveryHint,
        lastErrorAt: Date.now(),
        lastErrorRecoverable: diagnosis.recoverable,
        ...(activeReleaseId ? { activeReleaseId: null } : {}),
        ...(input.failedPrompt?.trim() ? { lastFailedPrompt: input.failedPrompt.trim() } : {}),
        ...(nextPendingHandoff !== undefined ? { pendingCliHandoff: nextPendingHandoff } : {}),
        ...(settled.changed ? { checklist: settled.items } : {}),
      })!;
      this.deps.journal.append({
        type: "subagent.updated",
        projectId: input.projectId,
        subAgentId: failed.id,
        payload: { subAgent: failed },
      });
      if (activeReleaseId) {
        this.deps.releaseService?.onReleaseAgentFinished({
          releaseId: activeReleaseId,
          subAgentId: failed.id,
          succeeded: false,
          errorMessage: diagnosis.message,
        });
      }
      const proj = this.deps.repos.projects.getById(input.projectId);
      if (proj) {
        this.deps.taskCardService?.onWorkerStatusMirror({
          project: proj,
          subAgent: failed,
          status: "failed",
          feedbackMd: diagnosis.message,
        });
      }
    }

    const cliModelTag = input.modelId ? `${input.cliDriver}/${input.modelId}` : input.cliDriver;
    const contentLines = [
      `[子代理执行异常 · ${diagnosis.label} (\`${diagnosis.category}\`)]`,
      `运行环境：\`${cliModelTag}\``,
      `错误摘要：${diagnosis.message}`,
      `恢复建议：${diagnosis.recoveryHint}`,
    ];
    this.deps.sqlite.transaction(() => {
      const placeholderSeq = this.deps.journal.getLatestSeqId() + 1;
      const msg = this.deps.repos.messages.create({
        seqId: placeholderSeq,
        channel: "sub_agent",
        projectId: input.projectId,
        subAgentId: input.subAgentId,
        senderKind: "system",
        senderName: input.senderName,
        subtag: diagnosis.label,
        tone: "red",
        contentMd: contentLines.join("\n"),
        meta: {
          errorCategory: diagnosis.category,
          ...(diagnosis.code ? { errorCode: diagnosis.code } : {}),
          errorLabel: diagnosis.label,
          recoveryHint: diagnosis.recoveryHint,
          recoverable: diagnosis.recoverable,
          cli: input.cliDriver,
          ...(input.modelId ? { modelId: input.modelId } : {}),
        },
      });
      const ev = this.deps.journal.append({
        type: "chat.message",
        projectId: input.projectId,
        subAgentId: input.subAgentId,
        payload: { message: msg },
      });
      this.deps.sqlite.db
        .query("UPDATE messages SET seq_id = ? WHERE id = ?")
        .run(ev.seqId, msg.id);
    });

    if (!input.aborted) {
      const latest = this.deps.repos.subAgents.getById(input.subAgentId);
      if (latest && latest.status === "failed" && !latest.takeoverActive) {
        this.notifyAnnaOfWorkerEvent({
          subAgentId: input.subAgentId,
          kind: "failed",
          turnId: input.turnId,
          errorCategory: diagnosis.category,
          errorCode: diagnosis.code ?? null,
          errorLabel: diagnosis.label,
          errorMessage: diagnosis.message,
          recoveryHint: diagnosis.recoveryHint,
          errorRecoverable: diagnosis.recoverable,
          cliDriver: input.cliDriver,
          modelId: input.modelId,
          verifyPassed: latest.verifyPassed,
          diffStats: { add: latest.diffAdd, del: latest.diffDel },
        });
      }
    }
  }

  private handleNetworkRecoveryExhausted(
    record: InterruptedSessionRecord,
    reason: "retries_exhausted" | "probe_exhausted",
  ): void {
    if (record.channel !== "sub_agent" || !record.subAgentId || !record.projectId) return;
    const sa = this.deps.repos.subAgents.getById(record.subAgentId);
    if (
      !sa ||
      sa.takeoverActive ||
      sa.merged ||
      sa.status === "ok" ||
      sa.status === "discarded" ||
      sa.status === "archived" ||
      sa.status === "pending_gc" ||
      sa.status === "failed"
    ) {
      return;
    }
    // Never leave a zombie CLI running behind a `failed` row (would double-run on re-dispatch).
    if (this.hasLiveSubAgentTurn(sa.id) || this.deps.processRegistry.isAlive(sa.id)) {
      void this.terminateSubAgentExecution(sa.id, WATCHDOG_ABORT_REASON);
    }
    const meta = getWorkerErrorMeta("network_error");
    const suffix =
      reason === "probe_exhausted"
        ? "网络连通性探测已达上限仍未恢复"
        : "网络中断自动续跑次数已用尽";
    this.handleWorkerExecutionFailure({
      projectId: sa.projectId,
      subAgentId: sa.id,
      senderName: sa.code,
      convKey: record.conversationKey,
      turnId: null,
      cliDriver: sa.cliDriver,
      modelId: sa.modelId ?? null,
      diagnosis: {
        category: "network_error",
        label: meta.label,
        message: `${suffix}（${record.errorReason}）`,
        recoveryHint: meta.recoveryHint,
        recoverable: true,
        retryableByNetworkRecovery: false,
      },
      aborted: false,
      skipRecoveryMarkFailed: true,
    });
  }

  /**
   * Reconciles persistent/warm Worker processes against the latest FastSH `configHash`:
   * - Running Workers are NEVER interrupted; they are counted in `pendingRunningWorkers` and
   *   their warm pool entry is flagged `pendingMcpReload` so it reloads after their active turn.
   * - Idle (waiting/review) warm Workers are gracefully closed while preserving their `externalSid`
   *   so their next wake resumes cleanly with the updated FastSH MCP server.
   */
  public async reconcileFastshWorkers(
    targetFastshHash: string,
  ): Promise<FastshWorkerReloadSummary> {
    const isScopeRunning = (scopeKey: string): boolean => {
      if ((this.liveTurns.get(scopeKey)?.size ?? 0) > 0) return true;
      if (scopeKey.startsWith("sub_agent:")) {
        const subAgentId = scopeKey.slice("sub_agent:".length);
        if (this.activeSubAgentTurnId.has(subAgentId)) return true;
      }
      return false;
    };

    const poolRes = await this.deps.driverFactory.reloadStaleWarmSessions(
      targetFastshHash,
      isScopeRunning,
      "sub_agent:",
    );

    const pendingScopes = new Set<string>(poolRes.markedRunningScopeKeys);
    for (const [subAgentId, hash] of this.activeSubAgentFastshHash.entries()) {
      if (hash !== targetFastshHash) {
        pendingScopes.add(`sub_agent:${subAgentId}`);
      }
    }

    return {
      reloadedIdleWorkers: poolRes.reloadedScopeKeys.length,
      pendingRunningWorkers: pendingScopes.size,
    };
  }

  /**
   * Reconciles warm pooled ACP sessions (ANNA global + Workers) when the Skills catalog hash
   * changes or the user triggers hot-reload:
   * - Running scopes are NEVER interrupted (marked `pendingSkillsReload = true` for next turn).
   * - Idle scopes are gracefully evicted so next wake loads the refreshed Skills index.
   */
  public async reconcileSkillsCatalogHash(
    targetSkillsCatalogHash: string,
    opts?: { forceReloadIdle?: boolean },
  ): Promise<{ reloadedScopeKeys: string[]; markedRunningScopeKeys: string[] }> {
    const isScopeRunning = (scopeKey: string): boolean => {
      if ((this.liveTurns.get(scopeKey)?.size ?? 0) > 0) return true;
      if (scopeKey.startsWith("sub_agent:")) {
        const subAgentId = scopeKey.slice("sub_agent:".length);
        if (this.activeSubAgentTurnId.has(subAgentId)) return true;
      }
      return false;
    };

    return await this.deps.driverFactory.reconcileSkillsCatalogHash(
      targetSkillsCatalogHash,
      isScopeRunning,
      opts,
    );
  }

  /** Returns the number of currently running Workers still using an older FastSH `configHash`. */
  public countPendingRunningFastshWorkers(targetFastshHash: string): number {
    let count = 0;
    for (const hash of this.activeSubAgentFastshHash.values()) {
      if (hash !== targetFastshHash) count++;
    }
    return count;
  }

  /**
   * Resolves a project by exact ID, case-insensitive name/slug, or local absolute `rootPath`.
   * Throws structured `McpToolError("PROJECT_NOT_FOUND")` when unmatched.
   */
  public resolveTargetProject(projectIdOrNameOrPath: string): ProjectRecord {
    const rawRef = projectIdOrNameOrPath.trim();
    if (!rawRef) {
      throw new McpToolError("INVALID_PARAMS", "projectId is required.");
    }
    const normalizedRef = rawRef.startsWith("@") ? rawRef.slice(1).trim() : rawRef;
    const direct =
      this.deps.repos.projects.getById(rawRef) ??
      this.deps.repos.projects.getByIdOrName(rawRef) ??
      (normalizedRef !== rawRef ? this.deps.repos.projects.getByIdOrName(normalizedRef) : null);
    if (direct) return direct;

    // Match by local rootPath (normalized slashes, case-insensitive on Windows)
    const normalizeFsPath = (p: string): string =>
      resolve(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    const byExactPath = this.deps.repos.projects.getByRootPath(rawRef);
    if (byExactPath) return byExactPath;

    const targetNormPath = normalizeFsPath(rawRef);
    const allProjects = this.deps.repos.projects.list(true);
    const byNormPath = allProjects.find((p) => normalizeFsPath(p.rootPath) === targetNormPath);
    if (byNormPath) return byNormPath;

    const active = allProjects.filter((p) => p.status === "active");
    const hint =
      active.length > 0
        ? `Available active projects: ${active.map((p) => `${p.name} (id=${p.id}, slug=${p.slug})`).join(", ")}`
        : "No active projects found. Call anna_create_project first.";
    throw new McpToolError("PROJECT_NOT_FOUND", `Project not found: "${rawRef}"`, { hint });
  }

  /**
   * Resolves a Worker by exact `sa_...` ID or Worker code (case-insensitive).
   * When multiple projects share the same Worker code and `projectIdOrNameOrPath` is omitted,
   * throws `McpToolError("AMBIGUOUS_WORKER_CODE")` listing candidates.
   */
  public resolveTargetWorker(
    subAgentIdOrCode: string,
    projectIdOrNameOrPath?: string,
  ): { subAgent: SubAgentDTO; project: ProjectRecord } {
    const rawRef = subAgentIdOrCode.trim();
    if (!rawRef) {
      throw new McpToolError("INVALID_PARAMS", "subAgentId is required.");
    }
    const scopedProject = projectIdOrNameOrPath?.trim()
      ? this.resolveTargetProject(projectIdOrNameOrPath)
      : null;

    // 1. Exact ID lookup
    const byId = this.deps.repos.subAgents.getById(rawRef);
    if (byId) {
      if (scopedProject && byId.projectId !== scopedProject.id) {
        throw new McpToolError(
          "WORKER_NOT_FOUND",
          `Worker "${byId.id}" belongs to project "${byId.projectId}", not "${scopedProject.id}" (${scopedProject.name}).`,
          { hint: "Omit projectId or pass the matching projectId for this Worker." },
        );
      }
      const proj = scopedProject ?? this.deps.repos.projects.getById(byId.projectId);
      if (!proj) {
        throw new McpToolError("PROJECT_NOT_FOUND", `Project not found for worker "${byId.id}": ${byId.projectId}`);
      }
      return { subAgent: byId, project: proj };
    }

    // 2. Code lookup (case-insensitive)
    const codeLower = rawRef.replace(/^@/, "").toLowerCase();
    const isTerminal = (a: SubAgentDTO) =>
      a.archivedAt != null || ["archived", "discarded", "pending_gc", "ok"].includes(a.status);

    if (scopedProject) {
      const candidates = this.deps.repos.subAgents
        .list({ projectId: scopedProject.id, includeArchived: true })
        .filter((a) => a.code.trim().toLowerCase() === codeLower);
      if (candidates.length === 0) {
        throw new McpToolError(
          "WORKER_NOT_FOUND",
          `Worker "${rawRef}" not found in project "${scopedProject.name}" (${scopedProject.id}).`,
        );
      }
      const activeMatches = candidates.filter((a) => !isTerminal(a));
      const chosen = (activeMatches.length > 0 ? activeMatches : candidates).sort(
        (a, b) => b.updatedAt - a.updatedAt,
      )[0]!;
      return { subAgent: chosen, project: scopedProject };
    }

    const allAgents = this.deps.repos.subAgents
      .list({ includeArchived: true })
      .filter((a) => a.code.trim().toLowerCase() === codeLower);
    if (allAgents.length === 0) {
      throw new McpToolError("WORKER_NOT_FOUND", `Worker not found: "${rawRef}".`);
    }

    const activeMatches = allAgents.filter((a) => !isTerminal(a));
    const pool = activeMatches.length > 0 ? activeMatches : allAgents;
    const distinctProjects = new Set(pool.map((a) => a.projectId));

    if (distinctProjects.size > 1) {
      const candidateDetails = pool.map((a) => ({
        subAgentId: a.id,
        code: a.code,
        status: a.status,
        projectId: a.projectId,
        projectName: this.deps.repos.projects.getById(a.projectId)?.name ?? a.projectId,
      }));
      throw new McpToolError(
        "AMBIGUOUS_WORKER_CODE",
        `Worker code "${rawRef}" matches workers across ${distinctProjects.size} projects. Pass \`projectId\` or the exact \`subAgentId\`.`,
        {
          hint: "Pass both `subAgentId` (or code) and `projectId`, or pass the exact `sa_...` ID.",
          details: { candidates: candidateDetails },
        },
      );
    }

    const chosen = [...pool].sort((a, b) => b.updatedAt - a.updatedAt)[0]!;
    const proj = this.deps.repos.projects.getById(chosen.projectId);
    if (!proj) {
      throw new McpToolError("PROJECT_NOT_FOUND", `Project not found for worker "${chosen.id}": ${chosen.projectId}`);
    }
    return { subAgent: chosen, project: proj };
  }

  /**
   * Anti-bloat Worker inspection: by default returns ONLY compact `diffStat` + `riskFlags` +
   * `scopeViolations` + `checklist` + `handoffSummaryMd`. Only returns a single-file truncated
   * hunk when `filePath` is explicitly provided.
   */
  public async inspectWorker(input: {
    subAgentId: string;
    projectId?: string;
    filePath?: string;
    maxPatchLines?: number;
    logTail?: number;
  }): Promise<Record<string, unknown>> {
    const { subAgent: sa, project } = this.resolveTargetWorker(input.subAgentId, input.projectId);
    const isolationMode = sa.isolationMode ?? "worktree";
    const diff =
      isolationMode === "worktree" || sa.mergedCommit
        ? await this.deps.diffService.computeDiff(sa.id)
        : {
            files: [],
            stats: { add: sa.diffAdd, del: sa.diffDel },
            scopeViolations: sa.scopeViolations,
          };

    const riskFlags = computeDiffRiskFlags(diff.files, diff.scopeViolations);
    const diffStat = {
      filesChanged: diff.files.length,
      insertions: diff.stats.add,
      deletions: diff.stats.del,
      riskFlags,
      files: diff.files.map((f) => ({
        path: f.filePath,
        ...(f.oldPath ? { oldPath: f.oldPath } : {}),
        status: f.flag,
        add: f.add,
        del: f.del,
        ...(f.scopeViolated ? { scopeViolated: true } : {}),
      })),
    };

    let filePatch: string | undefined;
    let filePatchTruncated: boolean | undefined;
    if (input.filePath?.trim()) {
      const targetRel = normalizeRepoRelPath(input.filePath.trim());
      const matched = diff.files.find(
        (f) => f.filePath === targetRel || f.filePath.toLowerCase() === targetRel.toLowerCase(),
      );
      if (!matched) {
        filePatch = `(No diff hunks found for file "${targetRel}")`;
        filePatchTruncated = false;
      } else {
        const built = buildSingleFileTruncatedPatch(matched, input.maxPatchLines ?? 160);
        filePatch = built.patch;
        filePatchTruncated = built.truncated;
      }
    }

    const logCount = Math.max(0, Math.min(30, Math.floor(input.logTail ?? 0)));
    const recentLogs =
      logCount > 0 ? this.deps.ptyHub.getStructuredLogs(sa.id).slice(-logCount) : undefined;

    const activeCardRaw = this.deps.repos.taskCards.findActiveBySubAgent(sa.id);
    const activeTaskCard = activeCardRaw
      ? this.deps.taskCardService
        ? this.deps.taskCardService.enrichCard(activeCardRaw)
        : activeCardRaw
      : null;

    return {
      ok: true,
      subAgentId: sa.id,
      projectId: project.id,
      projectName: project.name,
      code: sa.code,
      status: sa.status,
      isolationMode,
      branch: sa.branch,
      worktreePath: sa.worktreePath,
      merged: sa.merged,
      ...(sa.mergedCommit ? { mergedCommit: sa.mergedCommit } : {}),
      activeTaskCard,
      checklist: sa.checklist ?? [],
      handoffSummaryMd: sa.handoffSummaryMd,
      verifyPassed: sa.verifyPassed,
      verifyDurationMs: sa.verifyDurationMs,
      scopeViolations: diff.scopeViolations,
      riskFlags,
      diffStat,
      ...(filePatch !== undefined ? { filePatch, filePatchTruncated } : {}),
      ...(recentLogs !== undefined ? { recentLogs } : {}),
    };
  }

  private async loadMcpBridge(): Promise<McpOrchestratorBridge> {
    const { createMcpOrchestratorBridge } = await import("./mcp-bridge.ts");
    const host: McpBridgeHost = {
      deps: this.deps,
      planService: this.planService,
      lifecycleService: this.lifecycleService,
      arenaService: this.arenaService,
      schedulerService: this.schedulerService,
      lastPostUpdateAt: this.lastPostUpdateAt,
      gitInitTasksByDecision: this.gitInitTasksByDecision,
      gitInitTasksByProject: this.gitInitTasksByProject,
      gitInitOutcomesByDecision: this.gitInitOutcomesByDecision,
      listModels: (input) => this.listModels(input),
      validateModelChoice: (cli, modelId, thinking) =>
        this.validateModelChoice(cli, modelId, thinking),
      resolveTargetProject: (ref) => this.resolveTargetProject(ref),
      resolveTargetWorker: (ref, projectId) => this.resolveTargetWorker(ref, projectId),
      inspectWorker: (input) => this.inspectWorker(input),
      assertSubAgentRunnable: (sa) => this.assertSubAgentRunnable(sa),
      hasLiveSubAgentTurn: (id) => this.hasLiveSubAgentTurn(id),
      isConversationBusy: (convKey) => this.isConversationBusy(convKey),
      isTurnReplying: (abortKey) => this.isTurnReplying(abortKey),
      isTurnSettling: (convKey) => this.isTurnSettling(convKey),
      enqueueChat: (target, input) => this.enqueueChat(target, input),
      steerConversation: (convKey, opts) => this.steerConversation(convKey, opts),
      runSubAgentTurn: (input) => this.runSubAgentTurn(input),
      persistCaptainSubAgentMessage: (input) => this.persistCaptainSubAgentMessage(input),
      notifyAnnaOfWorkerEvent: (evt) => this.notifyAnnaOfWorkerEvent(evt),
    };
    return createMcpOrchestratorBridge(host);
  }
}
