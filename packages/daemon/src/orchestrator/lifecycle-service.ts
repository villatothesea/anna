/**
 * Sub-Agent Lifecycle Primitives: Spawn, Fork (with dirty state clone),
 * Retry (reset to clean base keeping junctions), Discard, Control, and Line Annotation Rework.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type {
  AgentRole,
  AgentTraceItemDTO,
  ChatChannel,
  CliDriverId,
  DiffAnnotationDTO,
  HandoffDeliveryCardMeta,
  IsolationMode,
  JoinGroupSpecDTO,
  SubAgentDTO,
  TaskChecklistItem,
  ThinkingLevel,
  WorktreeMergeResultDTO,
} from "@anna/shared";
import {
  AnnaRpcError,
  filterUnarchivedChecklistItems,
  FRESH_SESSION_WORKER_STATUSES,
  isCompanionAgentLike,
  isForkHandoffSettled,
  isQuotaErrorCategory,
  JSON_RPC_ERRORS,
  normalizeIsolationMode,
} from "@anna/shared";
import type { AnnaPaths } from "../config/paths.ts";
import type { EventJournal } from "../db/event-journal.ts";
import type { ProjectRecord, Repositories } from "../db/repos/index.ts";
import type { AnnaSqlite } from "../db/sqlite.ts";
import type { ProcessTreeRegistry } from "../harness/win32-job.ts";
import type { PtyHub } from "../harness/pty-hub.ts";
import { buildWorkerRoundDispatchPrompt, userReference } from "../harness/prompt-builder.ts";
import type { DiffService } from "../worktree/diff-service.ts";
import { buildInterruptedWorkerResumePrompt } from "./startup-recovery.ts";
import { execGit } from "../worktree/git.ts";
import {
  probeAvailablePortOffset,
  runWorktreeTeardown,
  runWorktreeWarmup,
} from "../worktree/env-isolator.ts";
import {
  alignCleanWorktreeToBranch,
  captureDirtySnapshotRef,
  createAgentWorktree,
  getHeadCommit,
  isProjectGitReady,
  isSafeManagedWorktreePath,
  materializeSnapshotIntoWorktree,
  removeAgentWorktree,
  resetWorktreeToBase,
  type WorktreeAlignmentOutcome,
} from "../worktree/manager.ts";

type FreshSessionWorktreeAlignment = WorktreeAlignmentOutcome;
const FRESH_SESSION_STATUSES = new Set<string>(FRESH_SESSION_WORKER_STATUSES);
const TERMINAL_SUBAGENT_STATUSES = new Set<string>(["ok", "archived", "discarded", "pending_gc"]);
const QUOTA_HANDOFF_TEXT_RE =
  /低额度|额度(?:不足|用尽|已用完|超限|告警|上限|触顶|受限|交接)?|配额|rate[\s_-]*limit|quota|429|usage\s+limit|5\s*小时/i;

function isQuotaForkHandoff(
  source: Pick<SubAgentDTO, "lastErrorCategory" | "lastErrorMessage">,
  directionPrompt?: string,
): boolean {
  if (isQuotaErrorCategory(source.lastErrorCategory)) return true;
  if (source.lastErrorMessage && QUOTA_HANDOFF_TEXT_RE.test(source.lastErrorMessage)) return true;
  if (directionPrompt && QUOTA_HANDOFF_TEXT_RE.test(directionPrompt)) return true;
  return false;
}
import {
  createDirectBackup,
  inspectDirectBackupChanges,
  removeDirectBackup,
  rollbackDirectBackup,
} from "../worktree/direct-backup.ts";
import { slugify, uuidv7 } from "../utils/id.ts";
import { USER_ABORT_REASON } from "./chat-queue.ts";
import { GIT_NOT_READY_MESSAGE } from "./git-init-decision.ts";
import {
  advanceChecklistOnHandoff,
  applyChecklistMutation,
  archiveDoneChecklistItems,
  buildChecklistFromStrings,
  settleChecklistOnForkHandoff,
  settleRunningChecklistOnWorkerExit,
  type ChecklistActorRole,
  type ChecklistAddInput,
  type ChecklistItemInput,
  type ChecklistSeedInput,
  type ChecklistUpdateInput,
} from "./task-checklist.ts";
import type { ArenaService } from "./arena-service.ts";
import type { PlanService } from "./plan-service.ts";
import type { TaskCardService } from "./task-card-service.ts";
import type { ExecuteMergeOptions, MergePipeline } from "../worktree/merge-pipeline.ts";
import type { SkillsService } from "../cli-supply/skills-service.ts";
import type { CargoCacheManager } from "../cargoCacheManager.ts";
import type { CustomToolsService } from "../tools/custom-tools-service.ts";
import type { DecisionGate } from "./decision-gate.ts";
import type { JoinCoordinator } from "./join-coordinator.ts";
import type { ModelCooldownLedger } from "./model-cooldown-ledger.ts";
import { recordOrchV2Probe } from "../diagnostics/orch-v2-probe.ts";
import { inspectProjectAnnaYaml, listRepoAnnaHookScripts } from "../worktree/anna-yaml.ts";
import { sanitizeSubdomainLabel, type SubdomainProxyRegistry } from "../server/subdomain-proxy.ts";
import { runDeliverablePrecheck } from "./deliverable-precheck.ts";
import {
  assertProjectTeamMemberAllowed,
  resolveWorkerSpawnRouting,
  type CliSupplyAvailabilityItem,
  type ResolvedWorkerSpawnRouting,
} from "./role-routing.ts";
import { enforceConcurrencyGate } from "./orchestration-policy.ts";
import { resolveSubAgentSecurityPolicy, resolveUnifiedRoleOrProfile } from "./unified-role.ts";
import { MAX_CARD_SUMMARY_LENGTH, normalizeCardSummary, normalizeTaskIntentTitle } from "./task-title.ts";

const DIR_CHANGE_CMD_RE = /^(?:cd|chdir|pushd|popd|set-location|sl|pwd|echo|export|set)$/i;
const ENV_ASSIGN_TOKEN_RE = /^[A-Za-z_][A-Za-z0-9_]*=.*/;
const SHELL_NOISE_TOKEN_RE = /^(?:&|call|cmd|\/c|powershell|pwsh|-command|-c|bash|sh)$/i;

/**
 * Extracts normalized verification command signatures from a shell command string by splitting
 * chained clauses (`&&`, `||`, `;`, newlines), unwrapping subshell parens, skipping leading
 * directory-change / env-assignment wrappers (`cd ... &&`, `Set-Location ... ;`, `FOO=bar`),
 * and returning each meaningful command's core tokens (executable + up to 2 non-flag subtokens).
 */
export function extractVerificationCommandTokens(rawCmd: string): string[][] {
  const cleaned = rawCmd.trim();
  if (!cleaned) return [];
  const clauses = cleaned
    .split(/(?:&&|\|\||;|\r?\n)+/)
    .map((c) => c.replace(/^[\s()]+|[\s()]+$/g, "").trim())
    .filter(Boolean);

  const signatures: string[][] = [];
  for (const clause of clauses) {
    const rawTokens = clause
      .split(/\s+/)
      .map((tok) => tok.replace(/^['"`(]+|['"`)]+$/g, "").trim())
      .filter(Boolean);
    let idx = 0;
    while (idx < rawTokens.length) {
      const tok = rawTokens[idx]!;
      if (ENV_ASSIGN_TOKEN_RE.test(tok) || SHELL_NOISE_TOKEN_RE.test(tok)) {
        idx += 1;
        continue;
      }
      break;
    }
    const rest = rawTokens.slice(idx);
    if (rest.length === 0) continue;
    const head = rest[0]!.toLowerCase().replace(/^.*[/\\]/, "").replace(/\.exe$/i, "");
    if (!head || DIR_CHANGE_CMD_RE.test(head)) continue;

    const sig = [head];
    for (let j = 1; j < rest.length && sig.length < 3; j += 1) {
      const tok = rest[j]!.toLowerCase();
      if (!tok || tok.startsWith("-")) continue;
      // Ignore path-like file arguments after we already captured a subcommand (e.g. `bun test foo/bar.ts`)
      if (sig.length >= 2 && (tok.includes("/") || tok.includes("\\") || tok.includes("."))) {
        continue;
      }
      sig.push(tok);
    }
    signatures.push(sig);
  }
  return signatures;
}

/**
 * Returns true when an `agent_traces` tool record matches at least one normalized verification
 * command signature (all tokens of a signature appear in the trace haystack).
 */
export function traceMatchesVerifyCommand(
  traceHaystack: string,
  verifySignatures: readonly (readonly string[])[],
): boolean {
  const hay = traceHaystack.toLowerCase();
  return verifySignatures.some(
    (sig) => sig.length > 0 && sig.every((tok) => hay.includes(tok)),
  );
}

/** Hard cap on idle `waiting` warm slots retained per role (or role-less bucket) within a project. */
export const DEFAULT_MAX_WARM_SLOTS_PER_ROLE = 1;

export interface PruneExcessWarmSlotsResult {
  archivedIds: string[];
  skippedDirtyIds: string[];
  keptIds: string[];
}

export interface SubAgentHandoffHookPayload {
  subAgentId: string;
  projectId: string;
  accepted: boolean;
  status: string;
  summaryMd: string;
  verifyPassed: boolean | null;
  diffStats: { add: number; del: number };
  scopeViolations: string[];
  unlockedStepIds?: string[];
  /** True when the Worker still has a live CLI turn in flight; CommandBus defers `review` flip & Auto-Wake until turn end. */
  deferredToTurnEnd?: boolean;
}

export interface LifecycleServiceDeps {
  paths: AnnaPaths;
  sqlite: AnnaSqlite;
  repos: Repositories;
  journal: EventJournal;
  diffService: DiffService;
  processRegistry: ProcessTreeRegistry;
  ptyHub: PtyHub;
  runSubAgentTurn: (input: {
    subAgentId: string;
    prompt: string;
    forkFromSid?: string | null;
    reason?: string;
  }) => Promise<string>;
  abortSubAgentTurn: (subAgentId: string, reason?: string) => Promise<boolean>;
  /** Lightweight probe reporting whether the Worker currently has a live executing CLI turn. */
  hasLiveTurn?: (subAgentId: string) => boolean;
  /** Returns the active turnId for a Worker (used by ResultEnvelope trace evidence verification). */
  getActiveTurnId?: (subAgentId: string) => string | undefined;
  /** Orchestration V2: Persistent joinGroup wave barrier coordinator. */
  joinCoordinator?: JoinCoordinator;
  /** Orchestration V2: Runtime 429 cooldown ledger checked during spawn routing. */
  modelCooldownLedger?: ModelCooldownLedger;
  /** Feature flag controlling dev probe writes (`orch-v2-probe.jsonl`). */
  probeEnabled?: boolean;
  /** Headless execution plan service (optional for standalone tests; used to unlock downstream steps on handoff). */
  planService?: PlanService;
  /** Controlled merge pipeline (optional; enables `LifecycleService.triggerMerge`). */
  mergePipeline?: MergePipeline;
  /** Optional SkillsService for mounting targeted ANNA-managed skills into Worker worktrees. */
  skillsService?: SkillsService;
  /** Optional managed `huacnlee/cargo` manager for zero-intrusion Rust build cache warmup. */
  cargoCacheManager?: CargoCacheManager;
  /** Optional declarative custom CLI tool registry for worktree warmup env injection. */
  customToolsService?: CustomToolsService;
  /** O-P0-3: Optional subdomain reverse proxy registry (`*.localhost`) for Worktree previews. */
  proxyRegistry?: SubdomainProxyRegistry;
  /** O-P0-3: Optional DecisionGate for first-time / modified `anna.yaml` confirmation cards. */
  decisionGate?: DecisionGate;
  /** Raises (idempotently) the 「此目录不是 Git 仓库」 decision card for a dev project. */
  requestGitInitDecision?: (projectId: string) => void;
  /** Waits for any in-flight git-init side effect triggered by a resolved decision card. */
  waitForPendingGitInit?: (projectId: string) => Promise<void>;
  /** Optional CLI supply resolver for automatic disabled/uninstalled CLI fallback during role routing. */
  resolveCliSupply?: () => Promise<readonly CliSupplyAvailabilityItem[]>;
  onHookEvent?: (
    event: "worktree.setup" | "worktree.teardown",
    projectId: string,
    payload: Record<string, unknown>,
  ) => void;
}

/**
 * The CLI a sub-agent runs on when the caller did not pick one: the owning project bot's own
 * CLI (its model config first, then its orchestrator CLI).
 */
export function resolveProjectBotCli(
  project: Pick<ProjectRecord, "modelConfig" | "orchestratorCli">,
): CliDriverId {
  return project.modelConfig?.cli ?? project.modelConfig?.provider ?? project.orchestratorCli;
}

export class LifecycleService {
  private readonly deps: LifecycleServiceDeps;
  private arena?: ArenaService;
  private planService?: PlanService;
  private mergePipeline?: MergePipeline;
  private taskCards?: TaskCardService;
  private onSubAgentHandoff?: (info: SubAgentHandoffHookPayload) => void;
  private onWorkerAutoWakeInvalidated?: (subAgentId: string) => void;
  /** Per-project serial tail so concurrent merge/checklist completions never race during warm-slot pruning. */
  private readonly warmPruneTailByProject = new Map<string, Promise<void>>();

  constructor(deps: LifecycleServiceDeps) {
    this.deps = deps;
    this.planService = deps.planService;
    this.mergePipeline = deps.mergePipeline;
  }

  public bindArenaService(arena: ArenaService): void {
    this.arena = arena;
  }

  public bindPlanService(planService: PlanService): void {
    this.planService = planService;
  }

  public bindMergePipeline(mergePipeline: MergePipeline): void {
    this.mergePipeline = mergePipeline;
  }

  public bindTaskCardService(taskCards: TaskCardService): void {
    this.taskCards = taskCards;
  }

  public setSubAgentHandoffHook(cb: (info: SubAgentHandoffHookPayload) => void): void {
    this.onSubAgentHandoff = cb;
  }

  public setWorkerHandoffHook(cb: (info: SubAgentHandoffHookPayload) => void): void {
    this.onSubAgentHandoff = cb;
  }

  public setWorkerAutoWakeInvalidatedHook(cb: (subAgentId: string) => void): void {
    this.onWorkerAutoWakeInvalidated = cb;
  }

  /**
   * Triggers a controlled merge through the per-project serialized MergePipeline mutex.
   * Defaults to `postMerge: "keep_warm"` (`keepWarm: true`) so merging into `main` archives
   * this round's checklist, aligns the worktree to latest `main` HEAD, and returns the Worker
   * to `waiting` standby unless `postMerge: "archive"` or `keepWarm: false` is explicitly passed.
   */
  public async triggerMerge(
    subAgentId: string,
    options?: ExecuteMergeOptions,
  ): Promise<WorktreeMergeResultDTO> {
    if (!this.mergePipeline) {
      throw new AnnaRpcError(
        "INTERNAL_ERROR",
        "MergePipeline is not bound on LifecycleService",
        JSON_RPC_ERRORS.INTERNAL_ERROR,
      );
    }
    const effectiveOptions: ExecuteMergeOptions =
      options?.postMerge !== undefined ||
      options?.keepWarm !== undefined ||
      options?.archive !== undefined
        ? options
        : { ...options, postMerge: "keep_warm", keepWarm: true };
    const res = await this.mergePipeline.executeMerge(subAgentId, effectiveOptions);
    if (res.merged) {
      this.onWorkerAutoWakeInvalidated?.(subAgentId);
      if (res.keptWarm) {
        const latest = this.deps.repos.subAgents.getById(subAgentId);
        if (latest && latest.status === "waiting" && latest.archivedAt == null) {
          await this.pruneExcessWarmSlots(latest.projectId, latest.id, latest.roleId ?? null);
        }
      }
    }
    return res;
  }

  private async inspectWorktreePruneSafety(
    worktreePath: string,
    integrationBranch: string,
  ): Promise<{ safe: true } | { safe: false; reason: "dirty" | "unmerged_commits" | "git_error" }> {
    const status = await execGit(worktreePath, ["status", "--porcelain"], { allowFailure: true });
    if (status.exitCode !== 0) {
      return { safe: false, reason: "git_error" };
    }
    if (status.stdout.trim().length > 0) {
      return { safe: false, reason: "dirty" };
    }
    const target = await execGit(worktreePath, ["rev-parse", "--verify", `${integrationBranch}^{commit}`], {
      allowFailure: true,
    });
    if (target.exitCode === 0) {
      const targetHead = target.stdout.trim();
      const head = await getHeadCommit(worktreePath);
      if (head && targetHead && head !== targetHead) {
        const ancestor = await execGit(worktreePath, ["merge-base", "--is-ancestor", head, targetHead], {
          allowFailure: true,
        });
        if (ancestor.exitCode !== 0) {
          return { safe: false, reason: "unmerged_commits" };
        }
      }
    }
    return { safe: true };
  }

  /**
   * Hard convergence rule (C-159): enforces a per-role idle warm-slot ceiling (default `1`) within a project.
   * When a Worker finishes merging (`keep_warm` -> `waiting`) or a `direct`/0-diff Worker has all checklist
   * items accepted `done` (-> `waiting`), keeps `keepSubAgentId` (or the most recently active idle slot)
   * and cleanly archives older redundant idle `waiting` slots in the same role bucket (or role-less bucket).
   *
   * Safety guards:
   * - Never touches `running`, `review`, `failed`, `companion`, `takeoverActive`, or unfinished-checklist slots.
   * - Never force-deletes a worktree with uncommitted dirty changes or unmerged commits (skips & logs).
   * - Serialized per project so concurrent merges converge deterministically.
   */
  public async pruneExcessWarmSlots(
    projectId: string,
    keepSubAgentId: string | null,
    roleId?: string | null,
    options?: { maxWarmPerRole?: number },
  ): Promise<PruneExcessWarmSlotsResult> {
    const maxWarm = Math.max(1, Math.floor(options?.maxWarmPerRole ?? DEFAULT_MAX_WARM_SLOTS_PER_ROLE));
    const prevTail = this.warmPruneTailByProject.get(projectId) ?? Promise.resolve();
    let result: PruneExcessWarmSlotsResult = { archivedIds: [], skippedDirtyIds: [], keptIds: [] };

    const nextTail = prevTail
      .catch(() => {})
      .then(async () => {
        result = await this.runPruneExcessWarmSlots(projectId, keepSubAgentId, roleId ?? null, maxWarm);
      });

    this.warmPruneTailByProject.set(projectId, nextTail);
    try {
      await nextTail;
    } finally {
      if (this.warmPruneTailByProject.get(projectId) === nextTail) {
        this.warmPruneTailByProject.delete(projectId);
      }
    }
    return result;
  }

  private async runPruneExcessWarmSlots(
    projectId: string,
    keepSubAgentId: string | null,
    explicitRoleId: string | null,
    maxWarm: number,
  ): Promise<PruneExcessWarmSlotsResult> {
    const project = this.deps.repos.projects.getById(projectId);
    if (!project) {
      return { archivedIds: [], skippedDirtyIds: [], keptIds: [] };
    }
    const keepSa = keepSubAgentId ? this.deps.repos.subAgents.getById(keepSubAgentId) : null;
    if (keepSa && isCompanionAgentLike(keepSa)) {
      return { archivedIds: [], skippedDirtyIds: [], keptIds: [keepSa.id] };
    }
    const targetRoleId = (explicitRoleId ?? keepSa?.roleId ?? "").trim() || null;

    const allActive = this.deps.repos.subAgents.list({ projectId, includeArchived: false });
    const eligible = allActive.filter((w) => {
      if (w.archivedAt != null) return false;
      if (w.status !== "waiting") return false;
      if (w.takeoverActive) return false;
      if (isCompanionAgentLike(w)) return false;
      const wRoleId = w.roleId?.trim() || null;
      if (wRoleId !== targetRoleId) return false;
      // Never auto-archive a slot that still has unarchived unfinished checklist items
      const hasUnfinishedChecklist = filterUnarchivedChecklistItems(w.checklist ?? []).some(
        (it) => it.status !== "done",
      );
      if (hasUnfinishedChecklist) return false;
      return true;
    });

    if (eligible.length <= maxWarm) {
      return {
        archivedIds: [],
        skippedDirtyIds: [],
        keptIds: eligible.map((w) => w.id),
      };
    }

    const recencyScore = (w: SubAgentDTO): number =>
      Math.max(w.updatedAt ?? 0, w.lastHeartbeatAt ?? 0, w.createdAt ?? 0);

    const sorted = [...eligible].sort((a, b) => {
      if (keepSubAgentId) {
        if (a.id === keepSubAgentId) return -1;
        if (b.id === keepSubAgentId) return 1;
      }
      const diff = recencyScore(b) - recencyScore(a);
      if (diff !== 0) return diff;
      return b.id.localeCompare(a.id);
    });

    const kept = sorted.slice(0, maxWarm);
    const excess = sorted.slice(maxWarm);
    const archivedIds: string[] = [];
    const skippedDirtyIds: string[] = [];

    for (const cand of excess) {
      const iso = normalizeIsolationMode(cand.isolationMode, "worktree");
      if (
        iso === "worktree" &&
        isSafeManagedWorktreePath(project.rootPath, cand.worktreePath) &&
        existsSync(cand.worktreePath)
      ) {
        const safety = await this.inspectWorktreePruneSafety(
          cand.worktreePath,
          project.integrationBranch || project.defaultBranch || "main",
        );
        if (!safety.safe) {
          skippedDirtyIds.push(cand.id);
          console.warn(
            `[annad] [WarmSlotPrune] Skipped auto-archive for ${cand.code} (${cand.id}) in project "${project.name}": worktree not clean (${safety.reason}).`,
          );
          continue;
        }
      }

      try {
        await this.archiveSubAgent(cand.id, { reason: "warm_slot_cap_prune" });
        archivedIds.push(cand.id);
        console.info(
          `[annad] [WarmSlotPrune] Auto-archived redundant idle warm slot ${cand.code} (${cand.id}, role=${targetRoleId ?? "none"}) in project "${project.name}" (cap=${maxWarm}, kept=${kept.map((k) => k.code).join(",")}).`,
        );
      } catch (err) {
        console.warn(
          `[annad] [WarmSlotPrune] Failed to auto-archive redundant warm slot ${cand.code} (${cand.id}):`,
          err,
        );
      }
    }

    return {
      archivedIds,
      skippedDirtyIds,
      keptIds: kept.map((w) => w.id),
    };
  }

  /**
   * Headless worker handoff handler called by MCP `anna_submit_handoff`.
   * Evaluates ScopeFence & diff stats, optionally enforces ResultEnvelope runtime evidence gates
   * (`git diff` file reconciliation + `agent_traces` verification command audit), advances
   * pending/running checklist items to `review`, transitions worker to `review`, persists the
   * `HandoffDeliveryCard`, evaluates Arena if applicable, unlocks downstream dependent steps via
   * `PlanService`, and releases direct-write mutex if applicable.
   * Completely decoupled from any Captain LLM turn execution.
   */
  public async submitWorkerHandoff(input: {
    subAgentId: string;
    summaryMd: string;
    changedFiles: string[];
    verifyCommandRan?: string;
    verifyPassed: boolean | null;
    /** Optional structured evidence references (file:line or assertion outputs). */
    evidenceRefs?: string[];
    /** When true (default on MCP `anna_submit_handoff`), enforces runtime ResultEnvelope evidence checks. */
    enforceEvidenceGate?: boolean;
    /** Phase 1 default stays `'project'` for dual-track compatibility; Phase 2 switches callers to `'anna'`. */
    handoffChannel?: "anna" | "project";
  }): Promise<{
    accepted: boolean;
    rejected?: boolean;
    rejectionCode?: string;
    rejectionReason?: string;
    evidenceViolations?: Array<{ code: string; message: string }>;
    actualDiffFiles?: string[];
    claimedChangedFiles?: string[];
    status: string;
    scopeViolations: string[];
    diffStats: { add: number; del: number };
    unlockedStepIds: string[];
    deliverablePrechecks?: Array<{ path: string; precheck: ReturnType<typeof runDeliverablePrecheck> }>;
  }> {
    const sa = this.deps.repos.subAgents.getById(input.subAgentId);
    if (!sa) {
      throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${input.subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }

    const project = this.deps.repos.projects.getById(sa.projectId);
    const isolationMode = normalizeIsolationMode(sa.isolationMode, "worktree");
    const effectiveVerifyPassed: boolean | null =
      isolationMode === "direct" && !input.verifyCommandRan?.trim() && input.verifyPassed === false
        ? null
        : input.verifyPassed;
    const refreshRes =
      isolationMode === "worktree"
        ? await this.deps.diffService.refreshAndBroadcast(sa.id)
        : null;
    const diff = refreshRes
      ? refreshRes.diff
      : {
          stats: { add: sa.diffAdd, del: sa.diffDel },
          files: [] as Array<{ filePath: string }>,
          scopeViolations: [] as string[],
        };
    const cardNetStats = refreshRes?.cardStats ?? null;
    const hasViolations = diff.scopeViolations.length > 0;

    // Orchestration V2: Runtime ResultEnvelope Evidence Verification Gate (worktree mode)
    const normalizeRelFile = (p: string): string =>
      p.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
    const actualDiffFiles = Array.from(
      new Set((diff.files ?? []).map((f) => normalizeRelFile(f.filePath)).filter(Boolean)),
    ).sort();
    const claimedChangedFiles = Array.from(
      new Set((input.changedFiles ?? []).map(normalizeRelFile).filter(Boolean)),
    ).sort();

    // Direct read-only outcome gate ("guard the outcome, don't kill read-only tools"):
    // For `direct` Workers bound to a read-only role/profile (`allowWriteFiles === false`),
    // verify zero workspace file changes against the pre-turn direct backup snapshot. If any file
    // was modified, created, or deleted, auto-rollback immediately and reject the handoff.
    const isReadOnlyWorker =
      resolveSubAgentSecurityPolicy(this.deps.repos, sa)?.allowWriteFiles === false;
    if (isolationMode === "direct" && isReadOnlyWorker && project && existsSync(project.rootPath)) {
      const backupDir = this.deps.repos.subAgents.getDirectBackupPath(sa.id);
      if (backupDir && existsSync(backupDir)) {
        const directChanges = inspectDirectBackupChanges({
          backupDir,
          projectRoot: project.rootPath,
        });
        if (directChanges.dirty) {
          let currentHeadCommit: string | null = null;
          try {
            currentHeadCommit = await getHeadCommit(project.rootPath);
          } catch {
            currentHeadCommit = null;
          }
          let rollbackNote = "";
          try {
            const rb = rollbackDirectBackup({
              backupDir,
              projectRoot: project.rootPath,
              currentHeadCommit,
            });
            rollbackNote = `已自动回滚工作区（恢复 ${rb.restoredCount} 个文件，清理 ${rb.removedNewCount} 个新建文件）`;
          } catch (err) {
            rollbackNote = `自动回滚失败（${err instanceof Error ? err.message : String(err)}），请人工核查工作区`;
          }
          const dirtyList = directChanges.changedFiles.slice(0, 12).join(", ");
          const moreSuffix =
            directChanges.changedFiles.length > 12
              ? ` 等共 ${directChanges.changedFiles.length} 个文件`
              : "";
          const rejectionReason = `只读角色（allowWriteFiles=false）在 direct 模式下改脏了工作区文件（${dirtyList}${moreSuffix}），${rollbackNote}；已拒收本次交接，请在保持零文件改动的前提下重新提交。`;
          return {
            accepted: false,
            rejected: true,
            rejectionCode: "readonly_workspace_dirty",
            rejectionReason,
            evidenceViolations: [
              {
                code: "readonly_workspace_dirty",
                message: rejectionReason,
              },
            ],
            actualDiffFiles: directChanges.changedFiles,
            claimedChangedFiles,
            status: sa.status,
            scopeViolations: diff.scopeViolations,
            diffStats: diff.stats,
            unlockedStepIds: [],
          };
        }
      }
    }

    if (input.enforceEvidenceGate === true && isolationMode === "worktree") {
      const evidenceViolations: Array<{ code: string; message: string }> = [];
      const actualSet = new Set(actualDiffFiles);
      const claimedSet = new Set(claimedChangedFiles);
      const phantomFiles = claimedChangedFiles.filter((f) => !actualSet.has(f));
      const unlistedFiles = actualDiffFiles.filter((f) => !claimedSet.has(f));

      if (phantomFiles.length > 0 || unlistedFiles.length > 0) {
        const parts: string[] = [];
        if (phantomFiles.length > 0) {
          parts.push(`声明了工作区不存在改动的文件：${phantomFiles.join(", ")}`);
        }
        if (unlistedFiles.length > 0) {
          parts.push(`遗漏了工作区实际改动文件：${unlistedFiles.join(", ")}`);
        }
        evidenceViolations.push({
          code: "diff_mismatch",
          message: `changedFiles 与真实 git diff 对账不一致（${parts.join("；")}）`,
        });
      }

      if (effectiveVerifyPassed === true) {
        const rawVerifyCmd = (input.verifyCommandRan ?? "").trim();
        const extractedVerifyTokens = extractVerificationCommandTokens(rawVerifyCmd);
        if (!rawVerifyCmd || extractedVerifyTokens.length === 0) {
          evidenceViolations.push({
            code: "missing_verify_command",
            message:
              "上报了 verifyPassed=true，但未提供有效的 verifyCommandRan 校验命令（请明确填写实际执行的校验命令，如 bun test / tsc --noEmit）",
          });
        } else {
          const activeTurnId =
            this.deps.getActiveTurnId?.(sa.id) ??
            this.deps.repos.agentTraces.getLatestTurnIdForScope(sa.id);
          const turnTraces: AgentTraceItemDTO[] = activeTurnId
            ? this.deps.repos.agentTraces.listItemsByTurn(activeTurnId, 250)
            : [];
          const CMD_TOOL_RE =
            /\b(?:run_command|run_batch|fastsh|bash|shell|exec|terminal|powershell|cmd|run|test|tsc|typecheck|bun|npm|cargo|pytest|vitest|jest|nsh)\b/i;
          const NON_CMD_TOOL_RE =
            /^(?:read_file|write_file|edit_file|list_dir|grep_search|find_by_name|anna_read_context|anna_post_update|anna_update_checklist|anna_submit_handoff|anna_ask_decision|anna_push_scratchpad|anna_read_thread|anna_memory)$/i;
          const cmdTraces = turnTraces.filter((item) => {
            if (item.kind !== "tool") return false;
            const toolName = (item.toolName ?? "").trim();
            if (toolName && NON_CMD_TOOL_RE.test(toolName)) return false;
            const hay = `${toolName} ${item.title ?? ""} ${item.args ?? ""}`;
            return CMD_TOOL_RE.test(hay);
          });
          const matchingCmdTraces = cmdTraces.filter((t) =>
            traceMatchesVerifyCommand(
              `${t.toolName ?? ""} ${t.title ?? ""} ${t.args ?? ""}`,
              extractedVerifyTokens,
            ),
          );
          if (matchingCmdTraces.length === 0) {
            evidenceViolations.push({
              code: "missing_verify_trace",
              message: `上报了 verifyPassed=true（verifyCommandRan="${rawVerifyCmd}"），但本轮 agent_traces 中未检测到匹配的校验命令执行记录，请先实际运行该校验命令再提交交接`,
            });
          } else {
            const latestMatched = matchingCmdTraces[matchingCmdTraces.length - 1]!;
            const hasPassingMatch = matchingCmdTraces.some((t) => t.status !== "error");
            if (!hasPassingMatch || latestMatched.status === "error") {
              evidenceViolations.push({
                code: "verify_trace_failed",
                message:
                  "本轮 agent_traces 中最近的校验命令执行状态为失败（error），禁止在校验未通过时上报 verifyPassed=true",
              });
            }
          }
        }
      }

      if (evidenceViolations.length > 0) {
        const primaryCode = evidenceViolations[0]!.code;
        recordOrchV2Probe(
          {
            event: "envelope_rejected",
            envelope_reject_count: 1,
            reason_code: primaryCode,
          },
          { enabled: this.deps.probeEnabled },
        );
        return {
          accepted: false,
          rejected: true,
          rejectionCode: primaryCode,
          rejectionReason: evidenceViolations.map((v) => v.message).join("；"),
          evidenceViolations,
          actualDiffFiles,
          claimedChangedFiles,
          status: sa.status,
          scopeViolations: diff.scopeViolations,
          diffStats: diff.stats,
          unlockedStepIds: [],
        };
      }
    }
    const isLiveTurn = this.deps.hasLiveTurn?.(sa.id) === true;
    // A-4: When called mid-turn while the Worker CLI is still finishing its turn, persist the
    // handoff payload & delivery card WITHOUT flipping status to `review` or waking ANNA yet.
    // `CommandBus.runSubAgentTurn` atomically flips both `sub_agents` and `task_cards` to `review`
    // and fires the single Auto-Wake once the CLI turn genuinely settles (`end_turn` / exit).
    // When no live turn is running (e.g. out-of-turn submission or `autoStart: false` unit tests),
    // flip immediately to `review` and notify ANNA synchronously.
    const isCompanion = isCompanionAgentLike(sa);
    const settledHandoffStatus = isCompanion ? ("waiting" as const) : ("review" as const);
    const nextStatus = isLiveTurn ? "running" : settledHandoffStatus;
    // Two-tier architecture (Phase 2): HandoffDeliveryCard writes directly to `channel: "anna"`
    // while retaining `projectId` and `subAgentId` for project-level filtering and color badges.
    const handoffChannel = input.handoffChannel ?? "anna";

    this.deps.sqlite.transaction(() => {
      // Re-read the latest sub-agent row inside the transaction so checklist mutations made
      // concurrently during async diff refresh are never missed or overwritten.
      const latestSa = this.deps.repos.subAgents.getById(sa.id) ?? sa;
      const handoffChecklist = advanceChecklistOnHandoff(latestSa.checklist ?? []);
      const updated = this.deps.repos.subAgents.update(sa.id, {
        ...(isLiveTurn ? {} : { status: settledHandoffStatus }),
        handoffSummaryMd: input.summaryMd,
        verifyPassed: effectiveVerifyPassed,
        diffAdd: diff.stats.add,
        diffDel: diff.stats.del,
        scopeViolations: diff.scopeViolations,
        ...(handoffChecklist.changed ? { checklist: handoffChecklist.items } : {}),
      })!;

      if (sa.planStepId && !isLiveTurn) {
        this.deps.repos.plans.updateStep(sa.planStepId, {
          status: "review",
          subAgentId: sa.id,
        });
      }

      const ev = this.deps.journal.append({
        type: "subagent.updated",
        projectId: sa.projectId,
        subAgentId: sa.id,
        payload: { subAgent: updated },
      });

      const cardMeta: HandoffDeliveryCardMeta = {
        cardKind: "handoff_delivery",
        subAgentId: updated.id,
        projectId: updated.projectId,
        projectName: project?.name ?? updated.projectId,
        projectColor: project?.color ?? updated.color,
        code: updated.code,
        taskTitle: updated.taskTitle,
        isolationMode,
        branch: updated.branch,
        diffStats: diff.stats,
        changedFiles: input.changedFiles ?? [],
        verifyPassed: effectiveVerifyPassed !== false,
        verifyCommandRan: input.verifyCommandRan ?? null,
        scopeViolations: diff.scopeViolations,
        hasDirectBackup: Boolean(updated.hasDirectBackup),
      };

      const msg = this.deps.repos.messages.create({
        seqId: ev.seqId,
        channel: handoffChannel,
        projectId: sa.projectId,
        subAgentId: sa.id,
        senderKind: "system",
        senderName: `${sa.code} · 交接汇报`,
        subtag: "handoff_delivery",
        tone: hasViolations ? "amber" : effectiveVerifyPassed === false ? "red" : "green",
        contentMd: hasViolations
          ? `**${sa.code}** 已提交交接（+${diff.stats.add}/-${diff.stats.del}，围栏软提示：含 ${diff.scopeViolations.length} 个建议路径外文件：${diff.scopeViolations.join(", ")}）：\n${input.summaryMd}`
          : `**${sa.code}** 已提交交接（+${diff.stats.add}/-${diff.stats.del}，0 越界）：\n${input.summaryMd}`,
        meta: cardMeta as unknown as Record<string, unknown>,
      });
      this.deps.journal.append({
        type: "chat.message",
        projectId: sa.projectId,
        subAgentId: sa.id,
        payload: { message: msg },
      });
    });

    if (sa.arenaId && this.arena) {
      await this.arena.evaluateCandidate(sa.id);
    }

    const unlocked = this.planService
      ? await this.planService.unlockReadySteps(sa.projectId)
      : { unlockedStepIds: [] as string[], unlockedAgentIds: [] as string[] };
    if (isolationMode === "direct") {
      this.releaseDirectWriteMutex(sa.projectId);
    }

    if (project && this.taskCards) {
      const latestSa = this.deps.repos.subAgents.getById(sa.id) ?? sa;
      this.taskCards.onWorkerHandoff({
        project,
        subAgent: latestSa,
        summaryMd: input.summaryMd,
        changedFiles: input.changedFiles ?? [],
        verifyPassed: effectiveVerifyPassed,
        diffAdd: diff.stats.add,
        diffDel: diff.stats.del,
        ...(cardNetStats ? { cardDiffAdd: cardNetStats.add, cardDiffDel: cardNetStats.del } : {}),
        headCommit: latestSa.headCommit,
        deferReviewStatus: isLiveTurn,
      });
    }

    this.onSubAgentHandoff?.({
      subAgentId: sa.id,
      projectId: sa.projectId,
      accepted: true,
      status: nextStatus,
      summaryMd: input.summaryMd,
      verifyPassed: effectiveVerifyPassed,
      diffStats: diff.stats,
      scopeViolations: diff.scopeViolations,
      unlockedStepIds: unlocked.unlockedStepIds,
      deferredToTurnEnd: isLiveTurn,
    });

    // Wave 3 O-P1-3: Zero-cost automatic precheck on handoff deliverables/changed docs
    const deliverablePrechecks = (input.changedFiles ?? [])
      .slice(0, 20)
      .filter((f) => /\.(?:md|markdown|png|jpg|jpeg|gif|webp|svg)$/i.test(f))
      .map((filePath) => ({
        path: filePath,
        precheck: runDeliverablePrecheck({
          path: filePath,
          purpose: "deliverable",
          baseDir: sa.worktreePath || project?.rootPath,
        }),
      }));

    return {
      accepted: true,
      status: nextStatus,
      scopeViolations: diff.scopeViolations,
      diffStats: diff.stats,
      unlockedStepIds: unlocked.unlockedStepIds,
      deliverablePrechecks,
    };
  }

  /** Backward-compatible alias for {@link submitWorkerHandoff}. */
  public async submitSubAgentHandoff(input: Parameters<LifecycleService["submitWorkerHandoff"]>[0]) {
    return this.submitWorkerHandoff(input);
  }

  /**
   * Sub-agents run in git worktrees: fail fast (clear message) while the project folder has no git
   * repository with a commit. Dev bots re-raise the git-init decision card if none is pending.
   */
  public async assertProjectGitReady(project: Pick<ProjectRecord, "id" | "rootPath" | "botKind">): Promise<void> {
    await this.deps.waitForPendingGitInit?.(project.id);
    if (await isProjectGitReady(project.rootPath)) return;
    if (project.botKind === "dev") {
      this.deps.requestGitInitDecision?.(project.id);
      throw new AnnaRpcError("CONFLICT", GIT_NOT_READY_MESSAGE, JSON_RPC_ERRORS.CONFLICT);
    }
    throw new AnnaRpcError(
      "CONFLICT",
      "该项目的目录不是 Git 仓库，无法派发 Git Worktree 子代理。",
      JSON_RPC_ERRORS.CONFLICT,
    );
  }

  public areDependenciesSatisfied(projectId: string, dependsOn: string[]): boolean {
    if (dependsOn.length === 0) return true;
    const allAgents = this.deps.repos.subAgents.list({ projectId, includeArchived: true });
    const activePlan = this.deps.repos.plans.getActivePlan(projectId);
    const planSteps = activePlan ? this.deps.repos.plans.getStepsByPlan(activePlan.id) : [];

    for (const dep of dependsOn) {
      const depAgent = allAgents.find((a) => a.id === dep || a.code === dep);
      if (depAgent) {
        if (!["review", "ok"].includes(depAgent.status) && !depAgent.merged) {
          return false;
        }
        continue;
      }
      const depStep = planSteps.find((s) => s.id === dep || s.stepCode === dep);
      if (depStep) {
        if (!["review", "merged"].includes(depStep.status)) {
          return false;
        }
        continue;
      }
    }
    return true;
  }

  public async spawnSubAgent(input: {
    projectId: string;
    taskTitle: string;
    taskSummary?: string | null;
    specMd?: string;
    /** Defaults to the project bot's own CLI. */
    cliDriver?: CliDriverId;
    /** Model id on `cliDriver` (absent = inherit the project bot's model on the same CLI at turn time). */
    modelId?: string | null;
    /** Thinking / effort level (absent = inherit the project bot's at turn time). */
    thinking?: ThinkingLevel | null;
    dependsOn?: string[];
    allowedPaths?: string[];
    isolationMode?: IsolationMode;
    handoffFromAgentIds?: string[];
    checklist?: ChecklistSeedInput[];
    planStepId?: string | null;
    arenaId?: string | null;
    arenaSlot?: number | null;
    code?: string;
    customCode?: string;
    customBranch?: string;
    bypassOrchestrator?: boolean;
    /** Explicit agent role; absent = inferred (`bypassOrchestrator` → `companion`, else `worker`). */
    agentRole?: AgentRole;
    /** Optional global/project role profile ID or code (deterministic routing & fallback). */
    roleId?: string | null;
    /** Wave 2 N-P0-1: Optional AgentProfile ID (zero hidden systemPrompt; resolves model/thinking/isolation/toolPolicy). */
    profileId?: string | null;
    /** Wave 3 P0-07: Mandatory repo automation lock (e.g. external Fork PR checkout). */
    automationLocked?: boolean;
    /** Optional pre-resolved routing decision from caller (avoids double evaluation). */
    preResolvedRouting?: ResolvedWorkerSpawnRouting;
    /** Optional release ID (`R-xxx`) binding this Worker as a Release Agent (suppresses duplicate `C-xxx` cards). */
    activeReleaseId?: string | null;
    /** Optional existing Todo `C-xxx` card ID to promote in place instead of allocating a new `C-xxx+1`. */
    existingTaskCardId?: string | null;
    /** Orchestration V2: Optional joinGroup wave barrier for single aggregated Auto-Wake. */
    joinGroup?: JoinGroupSpecDTO | null;
    autoStart?: boolean;
  }): Promise<SubAgentDTO> {
    const project = this.deps.repos.projects.getById(input.projectId);
    if (!project) {
      throw new AnnaRpcError("NOT_FOUND", `Project not found: ${input.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }

    const resolvedProfile = input.profileId
      ? resolveUnifiedRoleOrProfile(this.deps.repos, input.profileId)
      : null;
    if (input.profileId && !resolvedProfile) {
      throw new AnnaRpcError("NOT_FOUND", `AgentProfile not found: ${input.profileId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }

    // C-122: Enforce hard project team whitelist even when caller supplies preResolvedRouting.
    assertProjectTeamMemberAllowed({
      repos: this.deps.repos,
      project,
      roleId: input.roleId ?? input.preResolvedRouting?.role?.id ?? null,
      profileId: input.profileId ?? null,
    });

    const gitReady = await isProjectGitReady(project.rootPath);
    const cliSupply =
      !input.preResolvedRouting && this.deps.resolveCliSupply
        ? await this.deps.resolveCliSupply().catch(() => undefined)
        : undefined;
    const routing =
      input.preResolvedRouting ??
      resolveWorkerSpawnRouting({
        repos: this.deps.repos,
        project,
        roleId: input.roleId,
        profileId: input.profileId,
        explicitCliDriver: input.cliDriver ?? resolvedProfile?.provider ?? undefined,
        explicitModelId: input.modelId ?? resolvedProfile?.model ?? undefined,
        explicitThinking: input.thinking ?? resolvedProfile?.thinking ?? undefined,
        explicitIsolationMode: input.isolationMode ?? resolvedProfile?.isolationMode ?? undefined,
        explicitCode: input.code ?? input.customCode,
        taskTitle: input.taskTitle,
        allowedPaths: input.allowedPaths,
        gitReady,
        cliSupply,
        modelCooldownLedger: this.deps.modelCooldownLedger,
      });

    const isolationMode: IsolationMode = routing.isolationMode;

    if (isolationMode === "worktree") {
      await this.assertProjectGitReady(project);
    }

    const cliDriver: CliDriverId = routing.cliDriver;
    const effectiveModelId = routing.modelId;
    const effectiveThinking = routing.thinking;
    const normalizedTaskTitle = normalizeTaskIntentTitle(input.taskTitle, "Worker 任务");
    const normalizedTaskSummary = normalizeCardSummary(input.taskSummary, MAX_CARD_SUMMARY_LENGTH) ?? null;
    const rawSpecMd = (input.specMd ?? "").trim();
    const isStandbySpawn =
      input.autoStart === false &&
      rawSpecMd.length === 0 &&
      (input.dependsOn ?? []).length === 0 &&
      !input.existingTaskCardId;
    const taskSpecMd = isStandbySpawn ? "" : (input.specMd ?? input.taskTitle);

    // Unified OrchestrationPolicy concurrency hard gate (skipped only for standby waiting slots)
    if (!isStandbySpawn) {
      enforceConcurrencyGate({
        repos: this.deps.repos,
        path: "spawn",
        projectId: project.id,
        modelId: effectiveModelId,
        roleCode: routing.role?.code ?? null,
      });
    }

    const workerCount = this.deps.repos.subAgents.countInProject(project.id) + 1;
    const requestedCode = (input.code ?? input.customCode ?? "").trim();
    const code =
      requestedCode ||
      (routing.suggestedCodePrefix ? `${routing.suggestedCodePrefix}-${workerCount}` : `WORKER-${workerCount}`);
    const shortUid = Math.random().toString(36).slice(2, 6);
    const branchSlug = slugify(`${code}-${normalizedTaskTitle}`, "task").slice(0, 32);
    const devBranchPrefix = process.env.ANNA_DEV_MODE === "1" ? "wt/dev-" : "wt/";

    const id = uuidv7("sa");
    const rawLogPath = join(this.deps.paths.logsDir, `${id}.jsonl`);
    const allowedPaths = input.allowedPaths ?? ["**"];
    const handoffFromIds = input.handoffFromAgentIds ?? [];
    const initialChecklist = buildChecklistFromStrings(input.checklist);

    let worktreePath = project.rootPath;
    let branch = "(direct)";
    let baseCommit = "";
    let portOffset = 0;
    let directBackupPath: string | null = null;

    const depsSatisfied = this.areDependenciesSatisfied(project.id, input.dependsOn ?? []);
    const directWriteBlocked =
      isolationMode === "direct" &&
      this.deps.repos.subAgents.listRunningDirectByProject(project.id).length > 0;

    if (isolationMode === "worktree") {
      branch = input.customBranch ?? `${devBranchPrefix}${branchSlug}-${shortUid}`;
      const worktreeSlug = branch.replace(/\//g, "-");
      const baseOffset = this.deps.repos.projects.allocatePortOffset(project.id);
      portOffset = await probeAvailablePortOffset(baseOffset);

      const wt = await createAgentWorktree({
        projectRoot: project.rootPath,
        branch,
        worktreeSlug,
        baseRef: project.integrationBranch,
      });
      worktreePath = wt.worktreePath;
      baseCommit = wt.baseCommit;

      const targetedSkills = this.deps.skillsService
        ? this.deps.skillsService.getTargetedSkillsForWorktree({
            projectId: project.id,
            groupId: project.groupId,
          })
        : [];
      const allowProxyEnv = this.deps.repos.settings.getFullSettings().allowProxyEnvInAnnaYaml === true;
      const warmup = await runWorktreeWarmup(project, worktreePath, branch, portOffset, {
        managedSkills: targetedSkills,
        skillsStoreDir: this.deps.skillsService?.getSkillsDir(),
        automationLocked: Boolean(input.automationLocked),
        allowProxyEnv,
        huacnleeCargoBinDir: this.deps.cargoCacheManager?.getActiveEnvConfigSync()?.binDir,
        huacnleeCargoHomeDir: this.deps.cargoCacheManager?.getActiveEnvConfigSync()?.cargoHomeDir,
        customToolsEnv: this.deps.customToolsService?.getInjectedEnv(),
      });
      if (!input.automationLocked && warmup.annaYamlRequiresConfirmation && this.deps.decisionGate) {
        const yamlInsp = inspectProjectAnnaYaml(project.rootPath, project.annaYamlApprovedSha256, {
          allowProxyEnv,
        });
        if (yamlInsp.requiresConfirmation && yamlInsp.sha256) {
          const fingerprint = `anna_yaml:${yamlInsp.sha256}`;
          const alreadyPending = this.deps.repos.decisions
            .listPending(project.id)
            .some((d) => d.trustFingerprint === fingerprint);
          if (!alreadyPending) {
            const repoHooks = listRepoAnnaHookScripts(project.rootPath);
            const envEntries = yamlInsp.config?.worktree?.env
              ? Object.entries(yamlInsp.config.worktree.env).map(([k, v]) => `env.${k}=${v}`)
              : [];
            const copyEntries = yamlInsp.config?.worktree?.copyUntracked ?? [];
            const symlinkEntries = yamlInsp.config?.worktree?.symlinkDirs ?? [];
            const cmdLines = [
              yamlInsp.config?.worktree?.setupCmd ? `setupCmd: ${yamlInsp.config.worktree.setupCmd}` : null,
              yamlInsp.config?.worktree?.teardownCmd ? `teardownCmd: ${yamlInsp.config.worktree.teardownCmd}` : null,
              yamlInsp.config?.verifyCmd ? `verifyCmd: ${yamlInsp.config.verifyCmd}` : null,
              repoHooks.length > 0 ? `repoHooks: ${repoHooks.join(", ")}` : null,
              envEntries.length > 0 ? `env: ${envEntries.join("; ")}` : null,
              copyEntries.length > 0 ? `copyUntracked: ${copyEntries.join(", ")}` : null,
              symlinkEntries.length > 0 ? `symlinkDirs: ${symlinkEntries.join(", ")}` : null,
            ].filter((x): x is string => Boolean(x));
            this.deps.decisionGate.createCard({
              projectId: project.id,
              sourceKind: "mcp_ask",
              category: "anna.yaml 配置确认",
              riskLevel: yamlInsp.hasExecutableCommands ? "high" : "medium",
              title: yamlInsp.approvedSha256
                ? "检测到仓库 anna.yaml / .anna 脚本已变更，需重新确认"
                : "检测到仓库 anna.yaml / .anna 脚本，首次启用需确认",
              description:
                `文件：\`${yamlInsp.filePath ?? "anna.yaml"}\`（SHA-256: \`${yamlInsp.sha256.slice(0, 12)}\`）。` +
                "在本地管理员确认前，本次 Worktree 预热已跳过其中的可执行命令、环境变量注入、.anna 脚本与目录映射。",
              commandPreview: cmdLines.join("\n") || null,
              riskPreview: {
                command: cmdLines.join("\n") || undefined,
                targetPaths: [...copyEntries, ...symlinkEntries, ...repoHooks].slice(0, 16),
                blastRadius: "Worktree 预热/销毁生命周期（仅影响本项目 Worktree）",
                reversible: true,
                riskReasons: [
                  ...(yamlInsp.hasExecutableCommands ? ["包含仓库内可执行命令、环境变量或 .anna/* 钩子脚本"] : []),
                  ...(copyEntries.length > 0 ? [`复制未跟踪文件：${copyEntries.join(", ")}`] : []),
                  ...(symlinkEntries.length > 0 ? [`创建目录链接：${symlinkEntries.join(", ")}`] : []),
                ],
              },
              trustFingerprint: fingerprint,
              options: [
                {
                  id: "approve_trust",
                  label: "批准并信任当前版本",
                  sub: "记录此 SHA-256，后续 Worktree 自动生效（文件变更会再次询问）",
                  rec: true,
                  grantTrustRule: true,
                },
                {
                  id: "reject",
                  label: "暂不启用",
                  sub: "忽略仓内 anna.yaml 与 .anna 脚本，仅使用 ANNA 默认配置",
                },
              ],
            });
          }
        }
      }
      if (this.deps.proxyRegistry) {
        const baseSub = sanitizeSubdomainLabel(`${code}-${project.slug}`);
        if (baseSub) {
          try {
            this.deps.proxyRegistry.register({
              subdomain: baseSub,
              targetPort: 3000 + portOffset,
              projectId: project.id,
              subAgentId: id,
              subAgentCode: code,
              serviceName: "default",
            });
          } catch {
            // non-fatal if port conflicts with daemon port
          }
        }
        const yamlInsp = inspectProjectAnnaYaml(project.rootPath, project.annaYamlApprovedSha256, {
          allowProxyEnv,
        });
        if (yamlInsp.approved && yamlInsp.config?.services?.length) {
          for (const svc of yamlInsp.config.services) {
            const svcLabel = sanitizeSubdomainLabel(
              svc.subdomain ? `${svc.subdomain}-${code}` : `${svc.name}-${code}-${project.slug}`,
            );
            const targetPort = svc.portBase + portOffset;
            if (svcLabel && targetPort >= 1 && targetPort <= 65535) {
              try {
                this.deps.proxyRegistry.register({
                  subdomain: svcLabel,
                  targetPort,
                  projectId: project.id,
                  subAgentId: id,
                  subAgentCode: code,
                  serviceName: svc.name,
                });
              } catch {
                // ignore invalid port
              }
            }
          }
        }
      }
      this.deps.onHookEvent?.("worktree.setup", project.id, {
        worktreePath,
        branch,
        portOffset,
        code,
      });
    } else {
      if (gitReady) {
        try {
          baseCommit = await getHeadCommit(project.rootPath);
        } catch {
          baseCommit = "";
        }
      }
      // Only take the pre-edit direct backup immediately when this sub-agent actually holds the
      // project direct-write mutex; queued or standby direct sub-agents defer backup until their
      // first turn actually starts (avoiding stale snapshots and keeping standby creation instant).
      const isReadOnlySpawn =
        routing.role?.toolPolicy?.allowWriteFiles === false ||
        resolvedProfile?.toolPolicy?.allowWriteFiles === false;
      if (isolationMode === "direct" && !directWriteBlocked && (!isStandbySpawn || isReadOnlySpawn)) {
        const backup = createDirectBackup({
          annaHome: this.deps.paths.annaHome,
          subAgentId: id,
          projectRoot: project.rootPath,
          allowedPaths: isReadOnlySpawn ? ["**"] : allowedPaths,
          headCommit: baseCommit || null,
        });
        directBackupPath = backup.backupDir;
      }
    }

    const subAgent = this.deps.sqlite.transaction(() => {
      // Agents are persistent entities: never auto-archive prior waves on spawn.
      const created = this.deps.repos.subAgents.create({
        id,
        projectId: project.id,
        planStepId: input.planStepId ?? null,
        arenaId: input.arenaId ?? null,
        arenaSlot: input.arenaSlot ?? null,
        code,
        taskTitle: normalizedTaskTitle,
        taskSummary: normalizedTaskSummary,
        taskSpecMd,
        worktreePath,
        branch,
        baseCommit,
        portOffset,
        isolationMode,
        directBackupPath,
        handoffFromIds,
        dependsOn: input.dependsOn ?? [],
        allowedPaths,
        checklist: initialChecklist,
        cliDriver,
        modelId: effectiveModelId,
        thinking: effectiveThinking,
        bypassOrchestrator:
          input.bypassOrchestrator !== undefined
            ? Boolean(input.bypassOrchestrator)
            : Boolean(resolvedProfile?.bypassOrchestrator ?? routing.role?.bypassOrchestrator),
        ...(input.agentRole ? { agentRole: input.agentRole } : {}),
        roleId: routing.role?.id ?? resolvedProfile?.roleId ?? null,
        profileId: input.profileId?.trim() || resolvedProfile?.id || routing.role?.id || null,
        automationLocked: Boolean(input.automationLocked),
        resolvedRolePrompt:
          routing.resolvedRolePrompt ??
          (resolvedProfile?.rolePrompt?.trim() ? resolvedProfile.rolePrompt.trim() : null),
        fallbackReason: routing.fallbackReason,
        activeReleaseId: input.activeReleaseId ?? null,
        ...(input.joinGroup?.groupId?.trim() && this.deps.joinCoordinator
          ? {
              joinGroupId: input.joinGroup.groupId.trim(),
              joinExpectedCount: Math.max(1, Math.floor(input.joinGroup.expectedCount || 1)),
              joinPolicy: input.joinGroup.joinPolicy === "fail_fast" ? "fail_fast" : "all_settled",
            }
          : {}),
        status: isStandbySpawn ? "waiting" : "queued",
        rawLogPath,
      });

      if (input.joinGroup?.groupId?.trim() && this.deps.joinCoordinator) {
        this.deps.joinCoordinator.registerOrEnsureGroup({
          groupId: input.joinGroup.groupId.trim(),
          projectId: project.id,
          expectedCount: input.joinGroup.expectedCount,
          joinPolicy: input.joinGroup.joinPolicy,
          forNewSpawn: true,
        });
      }

      this.deps.journal.append({
        type: "subagent.spawned",
        projectId: project.id,
        subAgentId: created.id,
        payload: { subAgent: created },
      });

      if (routing.fallbackReason) {
        const fbSeq = this.deps.journal.getLatestSeqId() + 1;
        const fbMsg = this.deps.repos.messages.create({
          seqId: fbSeq,
          channel: "sub_agent",
          projectId: project.id,
          subAgentId: created.id,
          senderKind: "system",
          senderName: "SYSTEM",
          subtag:
            routing.fallbackKind === "cli_unavailable"
              ? "CLI 自动回落"
              : routing.fallbackKind === "role_soft_fallback"
                ? "角色软兜底"
                : "并发自动降级",
          tone: "amber",
          contentMd: routing.fallbackReason,
        });
        const fbEv = this.deps.journal.append({
          type: "chat.message",
          projectId: project.id,
          subAgentId: created.id,
          payload: { message: fbMsg },
        });
        this.deps.sqlite.db
          .query("UPDATE messages SET seq_id = ? WHERE id = ?")
          .run(fbEv.seqId, fbMsg.id);
      }

      if (!isStandbySpawn) {
        const dispatchMd =
          created.taskSpecMd && created.taskSpecMd.trim() !== created.taskTitle.trim()
            ? `**${created.taskTitle}**\n\n${created.taskSpecMd}`
            : created.taskSpecMd || created.taskTitle;
        if (dispatchMd.trim()) {
          const placeholderSeq = this.deps.journal.getLatestSeqId() + 1;
          const dispatchMsg = this.deps.repos.messages.create({
            seqId: placeholderSeq,
            channel: "sub_agent",
            projectId: project.id,
            subAgentId: created.id,
            senderKind: "anna",
            senderName: "ANNA",
            subtag: "初次派单",
            contentMd: dispatchMd,
            meta: {
              dispatchKind: "initial_spawn",
              targetCode: created.code,
              projectName: project.name,
              isolationMode,
              branch,
            },
          });
          const msgEv = this.deps.journal.append({
            type: "chat.message",
            projectId: project.id,
            subAgentId: created.id,
            payload: { message: dispatchMsg },
          });
          this.deps.sqlite.db
            .query("UPDATE messages SET seq_id = ? WHERE id = ?")
            .run(msgEv.seqId, dispatchMsg.id);
        }
      }

      return created;
    });

    const createdCard = this.taskCards
      ? this.taskCards.onWorkerSpawned({
          project,
          subAgent,
          standby: !input.autoStart && (subAgent.checklist?.length ?? 0) === 0 && !input.existingTaskCardId,
          cardBaseCommit: subAgent.headCommit ?? subAgent.baseCommit,
          existingTaskCardId: input.existingTaskCardId ?? null,
        })
      : null;

    if (input.autoStart && depsSatisfied && !directWriteBlocked) {
      const upstreamRefs = [...(subAgent.dependsOn ?? []), ...(subAgent.handoffFromIds ?? [])];
      const upstreamHandoffs = this.deps.repos.subAgents
        .resolveManyByIdsOrCodes(project.id, upstreamRefs)
        .filter((a) => Boolean(a.handoffSummaryMd))
        .map((a) => ({ code: a.code, summary: a.handoffSummaryMd! }));
      const dispatchPrompt = buildWorkerRoundDispatchPrompt({
        cardCode: createdCard?.code ?? null,
        taskTitle: subAgent.taskTitle,
        goalSummary: subAgent.taskSummary,
        specMd: subAgent.taskSpecMd,
        checklist: subAgent.checklist ?? [],
        allowedPaths: subAgent.allowedPaths,
        upstreamHandoffs,
      });
      this.launchSubAgentTurnSafely({
        subAgentId: subAgent.id,
        prompt: dispatchPrompt,
      });
    }

    return subAgent;
  }

  /**
   * Fires `runSubAgentTurn` without swallowing pre-flight rejections (e.g. driver resolution
   * failure or tripped circuit breaker) that would otherwise leave the sub-agent stuck in `queued`.
   */
  private launchSubAgentTurnSafely(input: {
    subAgentId: string;
    prompt: string;
    forkFromSid?: string | null;
  }): void {
    void Promise.resolve()
      .then(() => this.deps.runSubAgentTurn(input))
      .catch((err) => {
        const current = this.deps.repos.subAgents.getById(input.subAgentId);
        if (!current) return;
        const errMsg = err instanceof Error ? err.message : String(err);
        if (current.status === "queued" || current.status === "provisioning") {
          const failed = this.deps.repos.subAgents.update(current.id, {
            status: "failed",
            lastErrorCategory: "process_error",
            lastErrorMessage: errMsg,
            lastErrorAt: Date.now(),
          });
          if (failed) {
            this.deps.journal.append({
              type: "subagent.updated",
              projectId: failed.projectId,
              subAgentId: failed.id,
              payload: { subAgent: failed },
            });
          }
          const placeholderSeq = this.deps.journal.getLatestSeqId() + 1;
          const sysMsg = this.deps.repos.messages.create({
            seqId: placeholderSeq,
            channel: "sub_agent",
            projectId: current.projectId,
            subAgentId: current.id,
            senderKind: "system",
            senderName: "SYSTEM",
            subtag: "启动失败",
            tone: "red",
            contentMd: `子代理启动失败：${errMsg}`,
          });
          const ev = this.deps.journal.append({
            type: "chat.message",
            projectId: current.projectId,
            subAgentId: current.id,
            payload: { message: sysMsg },
          });
          this.deps.sqlite.db
            .query("UPDATE messages SET seq_id = ? WHERE id = ?")
            .run(ev.seqId, sysMsg.id);
          if ((current.isolationMode ?? "worktree") === "direct") {
            this.releaseDirectWriteMutex(current.projectId);
          }
        }
      });
  }

  /**
   * Releases the project-level direct-write mutex when a `direct` sub-agent stops running,
   * automatically starting the oldest queued `direct` sub-agent whose dependencies are satisfied.
   */
  public releaseDirectWriteMutex(projectId: string): SubAgentDTO | null {
    const stillRunning = this.deps.repos.subAgents.listRunningDirectByProject(projectId);
    if (stillRunning.length > 0) return null;
    const project = this.deps.repos.projects.getById(projectId);
    const candidates = this.deps.repos.subAgents
      .list({ projectId })
      .filter((a) => (a.isolationMode ?? "worktree") === "direct" && a.status === "queued");
    for (const next of candidates) {
      if (!this.areDependenciesSatisfied(projectId, next.dependsOn)) continue;
      if (project && !this.deps.repos.subAgents.getDirectBackupPath(next.id)) {
        const backup = createDirectBackup({
          annaHome: this.deps.paths.annaHome,
          subAgentId: next.id,
          projectRoot: project.rootPath,
          allowedPaths: next.allowedPaths,
          headCommit: next.baseCommit || null,
        });
        this.deps.repos.subAgents.setDirectBackupPath(next.id, backup.backupDir);
      }
      const updated = this.deps.repos.subAgents.getById(next.id) ?? next;
      this.launchSubAgentTurnSafely({
        subAgentId: updated.id,
        prompt: updated.taskSpecMd || updated.taskTitle,
      });
      return updated;
    }
    return null;
  }

  /**
   * Atomically restores a `direct`-mode sub-agent's pre-edit backup snapshot and removes
   * newly created files within its tracked scope.
   */
  public async rollbackDirectSubAgent(subAgentId: string): Promise<{
    ok: true;
    restoredCount: number;
    removedNewCount: number;
  }> {
    const sa = this.deps.repos.subAgents.getById(subAgentId);
    if (!sa) {
      throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    if ((sa.isolationMode ?? "worktree") !== "direct") {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `Sub-agent ${sa.code} is not in direct isolation mode`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    const project = this.deps.repos.projects.getById(sa.projectId);
    if (!project) {
      throw new AnnaRpcError("NOT_FOUND", `Project not found: ${sa.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    const backupDir = this.deps.repos.subAgents.getDirectBackupPath(sa.id);
    if (!backupDir || !existsSync(backupDir)) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `No direct backup snapshot available for sub-agent ${sa.code}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }

    await this.deps.abortSubAgentTurn(sa.id, USER_ABORT_REASON);
    let currentHeadCommit: string | null = null;
    if (existsSync(project.rootPath)) {
      try {
        currentHeadCommit = await getHeadCommit(project.rootPath);
      } catch {
        currentHeadCommit = null;
      }
    }
    let restoredCount: number;
    let removedNewCount: number;
    try {
      const rollbackRes = rollbackDirectBackup({
        backupDir,
        projectRoot: project.rootPath,
        currentHeadCommit,
      });
      restoredCount = rollbackRes.restoredCount;
      removedNewCount = rollbackRes.removedNewCount;
    } catch (err) {
      throw new AnnaRpcError(
        "CONFLICT",
        err instanceof Error ? err.message : String(err),
        JSON_RPC_ERRORS.CONFLICT,
      );
    }
    removeDirectBackup(backupDir);

    this.deps.sqlite.transaction(() => {
      this.deps.repos.subAgents.setDirectBackupPath(sa.id, null);
      const updated = this.deps.repos.subAgents.update(sa.id, {
        status: "discarded",
        discardedReason: "direct_rollback",
      })!;
      this.deps.journal.append({
        type: "subagent.updated",
        projectId: updated.projectId,
        subAgentId: updated.id,
        payload: { subAgent: updated },
      });
    });

    this.releaseDirectWriteMutex(project.id);
    return { ok: true, restoredCount, removedNewCount };
  }

  /**
   * Fork: clones the source sub-agent's full working tree (committed + uncommitted dirty edits)
   * into a new isolated worktree & branch, supporting both same-CLI native `--fork` and cross-CLI brain-swap.
   */
  public async forkSubAgent(input: {
    sourceSubAgentId: string;
    targetCliDriver?: CliDriverId;
    directionPrompt?: string;
    autoStart?: boolean;
  }): Promise<SubAgentDTO> {
    const source = this.deps.repos.subAgents.getById(input.sourceSubAgentId);
    if (!source) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Source sub-agent not found: ${input.sourceSubAgentId}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    const project = this.deps.repos.projects.getById(source.projectId);
    if (!project) {
      throw new AnnaRpcError("NOT_FOUND", `Project not found: ${source.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }

    // 1. Non-destructive snapshot of source worktree (committed + dirty untracked/modified files)
    const snapshotRef = existsSync(source.worktreePath)
      ? await captureDirtySnapshotRef(source.worktreePath)
      : source.baseCommit;

    // 2. Allocate port offset + create new branch/worktree based on source.baseCommit
    const forkGen = source.forkGeneration + 1;
    const shortUid = Math.random().toString(36).slice(2, 6);
    const code = `${source.code}-F${forkGen}`;
    const branch = `wt/${slugify(source.code, "agent")}-fork-${forkGen}-${shortUid}`;
    const worktreeSlug = branch.replace(/\//g, "-");

    const baseOffset = this.deps.repos.projects.allocatePortOffset(project.id);
    const portOffset = await probeAvailablePortOffset(baseOffset);

    const { worktreePath } = await createAgentWorktree({
      projectRoot: project.rootPath,
      branch,
      worktreeSlug,
      baseRef: source.baseCommit,
    });

    // 3. Materialize exact dirty snapshot into target worktree without altering source worktree
    await materializeSnapshotIntoWorktree(worktreePath, snapshotRef, source.baseCommit);

    // 4. Warm up env (.env copy, cargo shared cache, node_modules junction, setup hook, targeted skills)
    const forkTargetedSkills = this.deps.skillsService
      ? this.deps.skillsService.getTargetedSkillsForWorktree({
          projectId: project.id,
          groupId: project.groupId,
        })
      : [];
    // R2-P0-05 + C-113: Fork MUST strictly inherit source's `automationLocked`, `roleId`, and `profileId`
    // so read-only / Fork-PR workers can NEVER escalate privileges via Fork!
    const inheritedAutomationLocked = Boolean(source.automationLocked);
    const inheritedRoleId = source.roleId ?? null;
    const inheritedProfileId = source.profileId ?? null;
    const inheritedRolePrompt = this.deps.repos.subAgents.getResolvedRolePrompt(source.id);
    await runWorktreeWarmup(project, worktreePath, branch, portOffset, {
      managedSkills: forkTargetedSkills,
      skillsStoreDir: this.deps.skillsService?.getSkillsDir(),
      automationLocked: inheritedAutomationLocked,
      allowProxyEnv: this.deps.repos.settings.getFullSettings().allowProxyEnvInAnnaYaml === true,
      huacnleeCargoBinDir: this.deps.cargoCacheManager?.getActiveEnvConfigSync()?.binDir,
      huacnleeCargoHomeDir: this.deps.cargoCacheManager?.getActiveEnvConfigSync()?.cargoHomeDir,
      customToolsEnv: this.deps.customToolsService?.getInjectedEnv(),
    });
    if (!inheritedAutomationLocked) {
      this.deps.onHookEvent?.("worktree.setup", project.id, {
        worktreePath,
        branch,
        portOffset,
        code,
      });
    }

    const targetCli = input.targetCliDriver ?? source.cliDriver;
    const isSameCliNativeFork = targetCli === source.cliDriver && Boolean(source.externalSid);
    const id = uuidv7("sa");
    const rawLogPath = join(this.deps.paths.logsDir, `${id}.jsonl`);

    const forkedSpec = isSameCliNativeFork
      ? `${source.taskSpecMd}\n\n[Fork Direction]\n${input.directionPrompt ?? "在现有上下文基础上继续探索更优方案"}`
      : [
          `[Forked Experiment from ${source.code} (${source.cliDriver}) -> ${targetCli}]`,
          `原任务：${source.taskTitle}`,
          `源工作区全部已提交与未提交代码现场已 100% 克隆至当前目录。`,
          input.directionPrompt ? `新方向指令：${input.directionPrompt}` : "",
        ]
          .filter(Boolean)
          .join("\n");

    const isQuotaHandoff = isQuotaForkHandoff(source, input.directionPrompt);
    const shouldSettleSource =
      !TERMINAL_SUBAGENT_STATUSES.has(source.status) &&
      (source.status === "failed" || isQuotaHandoff);

    const forked = this.deps.sqlite.transaction(() => {
      const created = this.deps.repos.subAgents.create({
        id,
        projectId: project.id,
        planStepId: source.planStepId,
        parentSubAgentId: source.id,
        forkGeneration: forkGen,
        code,
        taskTitle: `${source.taskTitle} (Fork #${forkGen})`,
        taskSpecMd: forkedSpec,
        worktreePath,
        branch,
        baseCommit: source.baseCommit,
        portOffset,
        dependsOn: [],
        allowedPaths: source.allowedPaths,
        cliDriver: targetCli,
        // A model id belongs to its CLI: only a same-CLI fork keeps it (thinking is CLI-neutral).
        modelId: targetCli === source.cliDriver ? (source.modelId ?? null) : null,
        thinking: source.thinking ?? null,
        roleId: inheritedRoleId,
        profileId: inheritedProfileId,
        resolvedRolePrompt: inheritedRolePrompt,
        automationLocked: inheritedAutomationLocked,
        status: "queued",
        rawLogPath,
      });

      this.deps.journal.append({
        type: "subagent.forked",
        projectId: project.id,
        subAgentId: created.id,
        payload: {
          subAgent: created,
          sourceSubAgentId: source.id,
        },
      });

      if (shouldSettleSource) {
        const now = Date.now();
        const defaultFeedback = isQuotaHandoff
          ? `已低额度交接至 ${code} 继续推进`
          : `已交接至 ${code} 继续推进`;
        const settledChecklist = settleChecklistOnForkHandoff(source.checklist ?? [], {
          forkCode: code,
          feedbackText: defaultFeedback,
          now,
        });
        const shouldTransitionToWaiting =
          source.status === "failed" ||
          source.status === "review" ||
          source.status === "queued";
        const hasErrorFields =
          source.lastErrorCategory != null ||
          source.lastErrorMessage != null ||
          source.lastErrorRecoveryHint != null ||
          source.lastErrorAt != null;
        const shouldClearVerifyFailed = source.verifyPassed === false;

        if (
          settledChecklist.changed ||
          shouldTransitionToWaiting ||
          hasErrorFields ||
          shouldClearVerifyFailed
        ) {
          const settledSource = this.deps.repos.subAgents.update(source.id, {
            ...(shouldTransitionToWaiting ? { status: "waiting", pid: null } : {}),
            ...(hasErrorFields
              ? {
                  lastErrorCategory: null,
                  lastErrorMessage: null,
                  lastErrorRecoveryHint: null,
                  lastErrorAt: null,
                }
              : {}),
            ...(shouldClearVerifyFailed ? { verifyPassed: null } : {}),
            ...(settledChecklist.changed ? { checklist: settledChecklist.items } : {}),
          })!;
          this.deps.journal.append({
            type: "subagent.updated",
            projectId: project.id,
            subAgentId: settledSource.id,
            payload: { subAgent: settledSource },
          });
        }
      }

      return created;
    });

    await this.deps.diffService.computeDiff(forked.id);

    if (input.autoStart) {
      this.launchSubAgentTurnSafely({
        subAgentId: forked.id,
        prompt: forkedSpec,
        forkFromSid: isSameCliNativeFork ? source.externalSid : null,
      });
    }

    return this.deps.repos.subAgents.getById(forked.id)!;
  }

  /**
   * `anna_send_to_worker({ freshSession: true })` primitive — reuses the SAME Worker id / sidebar card /
   * worktree for an unrelated task with a zero-context CLI session:
   * 1. clears `externalSid` (next turn starts a brand-new CLI session, warm pools evict on sid mismatch);
   * 2. archives previously `done` checklist items (pending / running / review items are kept);
   * 3. `worktree` mode + clean worktree + HEAD is an ancestor of the integration branch → fast-forwards
   *    the worktree to the latest integration HEAD (never touches dirty or diverged/unmerged work).
   * Only allowed for idle dispatchable states (`waiting` / `review` / `failed`).
   */
  public async resetWorkerForFreshSession(subAgentId: string): Promise<{
    subAgent: SubAgentDTO;
    archivedChecklistCount: number;
    worktreeAlignment: FreshSessionWorktreeAlignment;
    alignedTo?: string;
  }> {
    const sa = this.deps.repos.subAgents.getById(subAgentId);
    if (!sa) {
      throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    if (!FRESH_SESSION_STATUSES.has(sa.status)) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `freshSession requires an idle Worker (waiting / review / failed); ${sa.code} is "${sa.status}".`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    let worktreeAlignment: FreshSessionWorktreeAlignment = "skipped_not_worktree";
    let alignedTo: string | undefined;
    const project = this.deps.repos.projects.getById(sa.projectId);
    if ((sa.isolationMode ?? "worktree") === "worktree" && project && existsSync(sa.worktreePath)) {
      try {
        const res = await alignCleanWorktreeToBranch(sa.worktreePath, project.integrationBranch);
        worktreeAlignment = res.alignment;
        alignedTo = res.head;
      } catch {
        worktreeAlignment = "skipped_error";
      }
    }

    const archived = archiveDoneChecklistItems(sa.checklist ?? []);
    const updated = this.deps.repos.subAgents.update(sa.id, {
      externalSid: null,
      stallCount: 0,
      lastDiffHash: null,
      reviewNotifiedAt: null,
      ...(archived.changed ? { checklist: archived.items } : {}),
      ...(worktreeAlignment === "aligned" && alignedTo
        ? {
            baseCommit: alignedTo,
            headCommit: alignedTo,
            diffAdd: 0,
            diffDel: 0,
            scopeViolations: [],
          }
        : {}),
    })!;
    this.deps.journal.append({
      type: "subagent.updated",
      projectId: updated.projectId,
      subAgentId: updated.id,
      payload: { subAgent: updated },
    });
    return {
      subAgent: updated,
      archivedChecklistCount: archived.archivedCount,
      worktreeAlignment,
      ...(alignedTo ? { alignedTo } : {}),
    };
  }

  /**
   * Retry: kills active process tree, resets worktree to clean baseCommit
   * (preserving node_modules junction and .env*), increments retryCount, and optionally switches CLI.
   */
  public async retrySubAgent(input: {
    subAgentId: string;
    extraHint?: string;
    switchCliDriver?: CliDriverId;
    autoStart?: boolean;
  }): Promise<SubAgentDTO> {
    const subAgent = this.deps.repos.subAgents.getById(input.subAgentId);
    if (!subAgent) {
      throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${input.subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    if (subAgent.merged) {
      throw new AnnaRpcError("ALREADY_MERGED", "Cannot retry an already merged sub-agent", JSON_RPC_ERRORS.CONFLICT);
    }

    await this.deps.abortSubAgentTurn(subAgent.id);
    await this.deps.processRegistry.kill(subAgent.id);

    const project = this.deps.repos.projects.getById(subAgent.projectId);
    if (
      (subAgent.isolationMode ?? "worktree") === "worktree" &&
      project &&
      isSafeManagedWorktreePath(project.rootPath, subAgent.worktreePath) &&
      existsSync(subAgent.worktreePath)
    ) {
      await resetWorktreeToBase(subAgent.worktreePath, subAgent.baseCommit);
    }

    const updated = this.deps.sqlite.transaction(() => {
      this.deps.repos.annotations.clearBySubAgent(subAgent.id);
      const switchedCli = Boolean(input.switchCliDriver && input.switchCliDriver !== subAgent.cliDriver);
      const next = this.deps.repos.subAgents.update(subAgent.id, {
        cliDriver: input.switchCliDriver ?? subAgent.cliDriver,
        // A model id belongs to its CLI: switching CLI drops it (falls back to the bot's / CLI default).
        ...(switchedCli ? { modelId: null } : {}),
        externalSid: null,
        pid: null,
        retryCount: subAgent.retryCount + 1,
        stallCount: 0,
        lastDiffHash: null,
        diffAdd: 0,
        diffDel: 0,
        scopeViolations: [],
        verifyPassed: null,
        verifyDurationMs: null,
        handoffSummaryMd: null,
        reviewNotifiedAt: null,
        lastErrorCategory: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        lastErrorRecoveryHint: null,
        lastErrorAt: null,
        lastErrorRecoverable: null,
        status: "queued",
      })!;

      this.deps.journal.append({
        type: "subagent.retried",
        projectId: next.projectId,
        subAgentId: next.id,
        payload: { subAgent: next },
      });

      return next;
    });

    // Immediately mirror retry transition onto the active Briefing V2 round card so a failed red card
    // flips back to `running` right away without waiting for the next progress update.
    if (project && this.taskCards) {
      this.taskCards.onWorkerStatusMirror({
        project,
        subAgent: updated,
        status: "running",
        livePhase: null,
        liveSummary: null,
      });
    }

    if (input.autoStart) {
      const prompt = input.extraHint
        ? `${updated.taskSpecMd}\n\n[Retry #${updated.retryCount} Extra Hint]\n${input.extraHint}`
        : updated.taskSpecMd;
      this.launchSubAgentTurnSafely({
        subAgentId: updated.id,
        prompt,
      });
    }

    return updated;
  }

  /**
   * Discard: kills process tree, stops watcher & ConPTY, runs .anna/teardown,
   * unlinks junction, removes worktree (or queues pending_gc if locked), and deletes temp branch.
   */
  public async discardSubAgent(input: {
    subAgentId: string;
    deleteBranch?: boolean;
    reason?: string;
  }): Promise<{ discarded: true; subAgent: SubAgentDTO }> {
    const subAgent = this.deps.repos.subAgents.getById(input.subAgentId);
    if (!subAgent) {
      throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${input.subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    if (subAgent.merged) {
      throw new AnnaRpcError("ALREADY_MERGED", "Cannot discard an already merged sub-agent", JSON_RPC_ERRORS.CONFLICT);
    }
    const project = this.deps.repos.projects.getById(subAgent.projectId);
    if (!project) {
      throw new AnnaRpcError("NOT_FOUND", `Project not found: ${subAgent.projectId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }

    const reason = input.reason ?? "manual_discard";

    await this.deps.abortSubAgentTurn(subAgent.id);
    this.deps.proxyRegistry?.unregisterBySubAgent(subAgent.id);
    this.deps.diffService.stopWatching(subAgent.id);
    this.deps.ptyHub.closeSession(subAgent.id);
    await this.deps.processRegistry.kill(subAgent.id);

    const isWorktreeMode =
      (subAgent.isolationMode ?? "worktree") === "worktree" &&
      isSafeManagedWorktreePath(project.rootPath, subAgent.worktreePath);

    let rmRes: { removed: boolean; lockedError?: string } = { removed: true };
    if (isWorktreeMode) {
      await runWorktreeTeardown(project, subAgent.worktreePath, subAgent.branch, subAgent.portOffset, {
        automationLocked: Boolean(subAgent.automationLocked),
        allowProxyEnv: this.deps.repos.settings.getFullSettings().allowProxyEnvInAnnaYaml === true,
      });
      this.deps.onHookEvent?.("worktree.teardown", project.id, {
        subAgentId: subAgent.id,
        worktreePath: subAgent.worktreePath,
        branch: subAgent.branch,
        reason,
      });

      rmRes = await removeAgentWorktree({
        projectRoot: project.rootPath,
        worktreePath: subAgent.worktreePath,
        branch: subAgent.branch,
        deleteBranch: input.deleteBranch !== false,
      });
    }

    const updated = this.deps.sqlite.transaction(() => {
      const next = this.deps.repos.subAgents.update(subAgent.id, {
        status: rmRes.removed ? "discarded" : "pending_gc",
        discardedReason: reason,
        pid: null,
        takeoverActive: false,
      })!;

      this.deps.journal.append({
        type: "subagent.discarded",
        projectId: next.projectId,
        subAgentId: next.id,
        payload: {
          subAgent: next,
          reason,
        },
      });
      return next;
    });

    if (this.taskCards) {
      this.taskCards.onWorkerStatusMirror({
        project,
        subAgent: updated,
        status: "discarded",
        feedbackMd: reason,
      });
    }

    if ((subAgent.isolationMode ?? "worktree") === "direct") {
      removeDirectBackup(this.deps.repos.subAgents.getDirectBackupPath(subAgent.id));
      this.deps.repos.subAgents.setDirectBackupPath(subAgent.id, null);
      this.releaseDirectWriteMutex(project.id);
    }

    this.onWorkerAutoWakeInvalidated?.(subAgent.id);
    return { discarded: true, subAgent: updated };
  }

  public async controlSubAgent(input: {
    subAgentId: string;
    action: "pause" | "resume" | "kill" | "archive";
  }): Promise<{ subAgent: SubAgentDTO; worktreeRemoved?: boolean }> {
    const subAgent = this.deps.repos.subAgents.getById(input.subAgentId);
    if (!subAgent) {
      throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${input.subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }

    if (input.action === "archive") {
      return this.archiveSubAgent(subAgent.id, { reason: "manual_archive" });
    }

    if (input.action === "pause" || input.action === "kill") {
      // A user pause / kill → the partial reply is persisted as interrupted by the user.
      await this.deps.abortSubAgentTurn(subAgent.id, USER_ABORT_REASON);
      if (input.action === "kill") {
        await this.deps.processRegistry.kill(subAgent.id);
      }
      const updated = this.deps.sqlite.transaction(() => {
        const sa = this.deps.repos.subAgents.update(subAgent.id, {
          status: input.action === "kill" ? "failed" : "waiting",
          pid: null,
        })!;
        this.deps.journal.append({
          type: "subagent.updated",
          projectId: sa.projectId,
          subAgentId: sa.id,
          payload: { subAgent: sa },
        });
        return sa;
      });
      const proj = this.deps.repos.projects.getById(updated.projectId);
      if (proj && this.taskCards) {
        this.taskCards.onWorkerStatusMirror({
          project: proj,
          subAgent: updated,
          status: input.action === "kill" ? "failed" : "waiting",
        });
      }
      return { subAgent: updated };
    }

    return this.resumeSubAgentInPlace(subAgent, { restartAutoResume: false });
  }

  /**
   * In-place resume of a Worker (original CLI session, `C-xxx` round card and worktree; never a new card).
   * - Manual resume (`subagent.control` / 1-click `system.resumeInterruptedWorkers`) resets the
   *   C-028 consecutive restart auto-resume streak (a human explicitly re-armed the Worker).
   * - `restartAutoResume: true` is used by `StartupRecoveryCoordinator`, which owns the streak bookkeeping.
   */
  public resumeInterruptedWorker(
    subAgentId: string,
    opts?: { restartAutoResume?: boolean },
  ): { subAgent: SubAgentDTO } {
    const subAgent = this.deps.repos.subAgents.getById(subAgentId);
    if (!subAgent) {
      throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    return this.resumeSubAgentInPlace(subAgent, { restartAutoResume: opts?.restartAutoResume === true });
  }

  private resumeSubAgentInPlace(
    subAgent: SubAgentDTO,
    opts: { restartAutoResume: boolean },
  ): { subAgent: SubAgentDTO } {
    // resume — guard against cold-waking archived/terminal workers
    if (
      subAgent.merged ||
      subAgent.archivedAt != null ||
      ["ok", "archived", "discarded", "pending_gc"].includes(subAgent.status)
    ) {
      throw new AnnaRpcError(
        "CONFLICT",
        `该子代理（${subAgent.code} / ${subAgent.id}）已合并归档或进入终态（status=${subAgent.status}），禁止直接恢复过期旧对话冷唤醒；请调用 anna_spawn_worker 并传入 handoffFromAgentIds: ["${subAgent.id}"] 派生新 Worker（仅注入精炼 handoffSummaryMd 并读取最新代码）。`,
        JSON_RPC_ERRORS.CONFLICT,
      );
    }
    const savedInterruptedPrompt = this.deps.repos.subAgents.getInterruptedPrompt(subAgent.id);
    const resumePrompt = buildInterruptedWorkerResumePrompt(savedInterruptedPrompt);
    if (!opts.restartAutoResume) {
      this.deps.repos.subAgents.resetRestartResumeStreak(subAgent.id);
    }
    const updated = this.deps.sqlite.transaction(() => {
      const sa = this.deps.repos.subAgents.update(subAgent.id, {
        status: "running",
        interruptedAt: null,
        interruptedPrompt: null,
      })!;
      this.deps.journal.append({
        type: "subagent.updated",
        projectId: sa.projectId,
        subAgentId: sa.id,
        payload: { subAgent: sa },
      });
      return sa;
    });
    const resumeProj = this.deps.repos.projects.getById(updated.projectId);
    if (resumeProj && this.taskCards) {
      this.taskCards.onWorkerStatusMirror({
        project: resumeProj,
        subAgent: updated,
        status: "running",
      });
    }
    void this.deps
      .runSubAgentTurn({
        subAgentId: updated.id,
        prompt: resumePrompt,
      })
      .catch((err) => {
        console.warn(`[annad] resume of ${updated.code} failed to dispatch:`, err);
      });
    return { subAgent: updated };
  }

  /**
   * Clean explicit Archive path (distinct from error-discard):
   * preserves `handoffSummaryMd` and chat/event history, stops active watchers/sessions,
   * reclaims the Git worktree & branch (or queues `pending_gc` if NTFS-locked),
   * and marks the Worker terminal (`ok` if merged, else `archived`) with `archivedAt`.
   */
  public async archiveSubAgent(
    subAgentId: string,
    options?: { reason?: string; deleteBranch?: boolean },
  ): Promise<{ subAgent: SubAgentDTO; worktreeRemoved: boolean }> {
    const sa = this.deps.repos.subAgents.getById(subAgentId);
    if (!sa) {
      throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }

    const project = this.deps.repos.projects.getById(sa.projectId);
    const reason = options?.reason ?? "manual_archive";

    await this.deps.abortSubAgentTurn(sa.id);
    this.deps.diffService.stopWatching(sa.id);
    this.deps.ptyHub.closeSession(sa.id);
    this.deps.proxyRegistry?.unregisterBySubAgent(sa.id);
    await this.deps.processRegistry.kill(sa.id);

    const isWorktreeMode =
      (sa.isolationMode ?? "worktree") === "worktree" &&
      Boolean(project) &&
      isSafeManagedWorktreePath(project!.rootPath, sa.worktreePath);

    let rmRes: { removed: boolean; lockedError?: string } = { removed: true };
    if (isWorktreeMode && project) {
      if (existsSync(sa.worktreePath)) {
        await runWorktreeTeardown(project, sa.worktreePath, sa.branch, sa.portOffset, {
          automationLocked: Boolean(sa.automationLocked),
          allowProxyEnv: this.deps.repos.settings.getFullSettings().allowProxyEnvInAnnaYaml === true,
        });
        this.deps.onHookEvent?.("worktree.teardown", project.id, {
          subAgentId: sa.id,
          worktreePath: sa.worktreePath,
          branch: sa.branch,
          reason,
        });
      }
      rmRes = await removeAgentWorktree({
        projectRoot: project.rootPath,
        worktreePath: sa.worktreePath,
        branch: sa.branch,
        deleteBranch: options?.deleteBranch !== false,
      });
    }

    const hasMergedHistory = sa.merged || Boolean(sa.mergedCommit);
    const nextStatus = rmRes.removed ? (hasMergedHistory ? "ok" : "archived") : "pending_gc";
    const archivedAt = sa.archivedAt ?? Date.now();

    const updated = this.deps.sqlite.transaction(() => {
      const next = this.deps.repos.subAgents.update(sa.id, {
        status: nextStatus,
        ...(hasMergedHistory ? { merged: true } : {}),
        archivedAt,
        pid: null,
        takeoverActive: false,
      })!;
      this.deps.journal.append({
        type: "subagent.updated",
        projectId: next.projectId,
        subAgentId: next.id,
        payload: { subAgent: next },
      });
      return next;
    });

    if (project && this.taskCards) {
      this.taskCards.onWorkerStatusMirror({
        project,
        subAgent: updated,
        status: "archived",
      });
    }

    if ((sa.isolationMode ?? "worktree") === "direct") {
      removeDirectBackup(this.deps.repos.subAgents.getDirectBackupPath(sa.id));
      this.deps.repos.subAgents.setDirectBackupPath(sa.id, null);
      if (project) {
        this.releaseDirectWriteMutex(project.id);
      }
    }

    this.onWorkerAutoWakeInvalidated?.(sa.id);
    return { subAgent: updated, worktreeRemoved: rmRes.removed };
  }

  public restoreSubAgent(subAgentId: string): { subAgent: SubAgentDTO } {
    const sa = this.deps.repos.subAgents.getById(subAgentId);
    if (!sa) {
      throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    const nextStatus = sa.merged ? "ok" : "waiting";
    const updated = this.deps.sqlite.transaction(() => {
      const next = this.deps.repos.subAgents.update(sa.id, {
        status: nextStatus,
        archivedAt: null,
      })!;
      this.deps.journal.append({
        type: "subagent.updated",
        projectId: next.projectId,
        subAgentId: next.id,
        payload: { subAgent: next },
      });
      return next;
    });
    return { subAgent: updated };
  }

  /**
   * Batch-archives completed/terminal (or non-active historical on new session) sub-agents by
   * stamping `archived_at = Date.now()` and broadcasting `subagent.updated` for each changed row.
   */
  public archiveCompletedSubAgents(input?: {
    projectId?: string;
    subAgentIds?: string[];
    includeNonActiveHistory?: boolean;
  }): { archivedIds: string[]; archivedAt: number; subAgents: SubAgentDTO[] } {
    const archivedAt = Date.now();
    const archived = this.deps.sqlite.transaction(() => {
      const rows = this.deps.repos.subAgents.archiveCompleted({
        projectId: input?.projectId,
        subAgentIds: input?.subAgentIds,
        archivedAt,
        includeNonActiveHistory: input?.includeNonActiveHistory,
      });
      const updatedMap = new Map<string, SubAgentDTO>(rows.map((sa) => [sa.id, sa]));

      // Also archive unarchived `done` checklist items on targeted warm/direct/readonly Workers
      // without destroying or hiding the persistent Worker itself.
      const candidateAgents =
        input?.subAgentIds && input.subAgentIds.length > 0
          ? input.subAgentIds
              .map((id) => this.deps.repos.subAgents.getById(id))
              .filter((sa): sa is SubAgentDTO => Boolean(sa))
          : this.deps.repos.subAgents.list({
              projectId: input?.projectId,
              includeArchived: false,
            });
      for (const sa of candidateAgents) {
        if (updatedMap.has(sa.id)) continue;
        if (!sa.checklist || sa.checklist.length === 0) continue;
        const arch = archiveDoneChecklistItems(sa.checklist, archivedAt);
        if (arch.changed) {
          const updated = this.deps.repos.subAgents.updateChecklist(sa.id, arch.items);
          if (updated) {
            updatedMap.set(updated.id, updated);
          }
        }
      }

      const allChanged = Array.from(updatedMap.values());
      for (const sa of allChanged) {
        this.deps.journal.append({
          type: "subagent.updated",
          projectId: sa.projectId,
          subAgentId: sa.id,
          payload: { subAgent: sa },
        });
      }
      return allChanged;
    });
    const archivedIds = archived.filter((s) => s.archivedAt != null).map((s) => s.id);
    for (const id of archivedIds) {
      this.onWorkerAutoWakeInvalidated?.(id);
    }
    return {
      archivedIds,
      archivedAt,
      subAgents: archived,
    };
  }

  /**
   * Startup backfill & state hygiene:
   * 1. Safely archives unarchived `done` checklist items on any Worker that has already been
   *    merged into `main` (`merged === true` or `mergedCommit != null`), without touching
   *    `pending` / `running` / `review` items or destroying warm standby Workers.
   * 2. Reconciles zombie `running` checklist items on any non-running Worker so upgraded local
   *    SQLite databases never retain phantom spinning items after restart.
   * 3. Smoothly archives legacy terminal `ok` / `archived` / `merged` sub-agent records that lack
   *    `archivedAt`, eliminating un-wakeable "已完成" zombie cards from the active left sidebar.
   */
  public backfillArchivedMergedChecklists(now = Date.now()): {
    updatedWorkers: number;
    archivedItems: number;
    settledZombieItems: number;
    archivedLegacyOkWorkers: number;
    settledForkHandoffWorkers: number;
  } {
    const allAgents = this.deps.repos.subAgents.list({ includeArchived: true });
    let updatedWorkers = 0;
    let archivedItems = 0;
    let settledZombieItems = 0;
    let archivedLegacyOkWorkers = 0;
    let settledForkHandoffWorkers = 0;

    const forkChildByParent = new Map<string, SubAgentDTO>();
    for (const candidate of allAgents) {
      if (candidate.status === "discarded" || candidate.status === "pending_gc") continue;
      const parentId = candidate.parentSubAgentId?.trim();
      if (!parentId) continue;
      const prev = forkChildByParent.get(parentId);
      if (!prev || candidate.createdAt >= prev.createdAt) {
        forkChildByParent.set(parentId, candidate);
      }
    }

    this.deps.sqlite.transaction(() => {
      for (const sa of allAgents) {
        const list = sa.checklist ?? [];
        let working = list;
        let checklistChanged = false;

        if (list.length > 0) {
          if (sa.merged || Boolean(sa.mergedCommit) || sa.status === "ok") {
            const arch = archiveDoneChecklistItems(working, now);
            if (arch.changed) {
              working = arch.items;
              archivedItems += arch.archivedCount;
              checklistChanged = true;
            }
          }

          if (sa.status !== "running") {
            const settled = settleRunningChecklistOnWorkerExit(working, sa.status, now);
            if (settled.changed) {
              const beforeRunning = working.filter((c) => c.status === "running" && !c.archived).length;
              const afterRunning = settled.items.filter((c) => c.status === "running" && !c.archived).length;
              settledZombieItems += Math.max(0, beforeRunning - afterRunning);
              working = settled.items;
              checklistChanged = true;
            }
          }
        }

        const forkChild = forkChildByParent.get(sa.id);
        const shouldSettleLegacyForkFailed =
          Boolean(forkChild) &&
          isForkHandoffSettled({
            status: sa.status,
            merged: sa.merged,
            archived: sa.status === "archived",
            lastErrorCategory: sa.lastErrorCategory,
            checklist: working,
            hasForkHandoff: true,
          });

        if (shouldSettleLegacyForkFailed && forkChild) {
          const settledFork = settleChecklistOnForkHandoff(working, {
            forkCode: forkChild.code,
            feedbackText: isQuotaErrorCategory(sa.lastErrorCategory)
              ? `已低额度交接至 ${forkChild.code} 继续推进`
              : `已交接至 ${forkChild.code} 继续推进`,
            now,
          });
          if (settledFork.changed) {
            working = settledFork.items;
            checklistChanged = true;
          }
        }

        const shouldArchiveLegacyTerminal =
          sa.archivedAt == null &&
          (sa.status === "ok" || sa.status === "archived" || sa.merged === true);

        if (shouldSettleLegacyForkFailed) {
          this.deps.repos.subAgents.update(sa.id, {
            status: "waiting",
            pid: null,
            lastErrorCategory: null,
            lastErrorMessage: null,
            lastErrorRecoveryHint: null,
            lastErrorAt: null,
            ...(sa.verifyPassed === false ? { verifyPassed: null } : {}),
            ...(checklistChanged ? { checklist: working } : {}),
            ...(shouldArchiveLegacyTerminal ? { archivedAt: now } : {}),
          });
          settledForkHandoffWorkers += 1;
          if (shouldArchiveLegacyTerminal) archivedLegacyOkWorkers += 1;
          updatedWorkers += 1;
        } else if (checklistChanged && shouldArchiveLegacyTerminal) {
          this.deps.repos.subAgents.update(sa.id, {
            checklist: working,
            archivedAt: now,
          });
          archivedLegacyOkWorkers += 1;
          updatedWorkers += 1;
        } else if (checklistChanged) {
          this.deps.repos.subAgents.updateChecklist(sa.id, working);
          updatedWorkers += 1;
        } else if (shouldArchiveLegacyTerminal) {
          this.deps.repos.subAgents.update(sa.id, { archivedAt: now });
          archivedLegacyOkWorkers += 1;
          updatedWorkers += 1;
        }
      }
    });

    return {
      updatedWorkers,
      archivedItems,
      settledZombieItems,
      archivedLegacyOkWorkers,
      settledForkHandoffWorkers,
    };
  }

  /**
   * When starting a fresh wave of work on a project (no unarchived active/in-progress sub-agents
   * exist), automatically stamps `archived_at` on completed/terminal sub-agents from previous waves
   * so they move cleanly into "历史归档" instead of lingering in the new wave's active task list.
   *
   * - Never runs while another sub-agent in the project is still active (`queued`, `provisioning`,
   *   `running`, `waiting`, `review`, `stalled` and unmerged).
   * - Preserves completed sub-agents belonging to the same active execution plan when spawning
   *   a subsequent step of that plan.
   */
  private autoArchivePriorCompletedWaveInTx(projectId: string, incomingPlanStepId: string | null): void {
    const unarchived = this.deps.repos.subAgents
      .list({ projectId })
      .filter((a) => a.archivedAt == null);
    if (unarchived.length === 0) return;

    const isTerminal = (a: SubAgentDTO): boolean =>
      a.merged || ["ok", "discarded", "failed", "pending_gc", "archived"].includes(a.status);

    // If any sub-agent in the current wave is still active / in review / waiting, keep the wave intact.
    if (unarchived.some((a) => !isTerminal(a))) return;

    let sameActivePlanStepIds: Set<string> | null = null;
    if (incomingPlanStepId) {
      const activePlan = this.deps.repos.plans.getActivePlan(projectId);
      if (activePlan) {
        const stepIds = new Set(
          this.deps.repos.plans.getStepsByPlan(activePlan.id).map((s) => s.id),
        );
        if (stepIds.has(incomingPlanStepId)) {
          sameActivePlanStepIds = stepIds;
        }
      }
    }

    const toArchiveIds = unarchived
      .filter((a) => {
        if (!isTerminal(a)) return false;
        if (sameActivePlanStepIds && a.planStepId && sameActivePlanStepIds.has(a.planStepId)) {
          return false;
        }
        return true;
      })
      .map((a) => a.id);

    if (toArchiveIds.length === 0) return;

    const archivedAt = Date.now();
    const rows = this.deps.repos.subAgents.archiveCompleted({
      projectId,
      subAgentIds: toArchiveIds,
      archivedAt,
    });
    for (const sa of rows) {
      this.deps.journal.append({
        type: "subagent.updated",
        projectId: sa.projectId,
        subAgentId: sa.id,
        payload: { subAgent: sa },
      });
    }
  }

  /**
   * Toggles direct-chat mode (`bypassOrchestrator`) on a sub-agent.
   * When enabled, user chats directly with the Worker without routing through ANNA or triggering Auto-Wake.
   */
  public setBypassOrchestrator(input: {
    subAgentId: string;
    bypassOrchestrator: boolean;
  }): { subAgent: SubAgentDTO } {
    const sa = this.deps.repos.subAgents.getById(input.subAgentId);
    if (!sa) {
      throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${input.subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    const updated = this.deps.sqlite.transaction(() => {
      const next = this.deps.repos.subAgents.update(sa.id, {
        bypassOrchestrator: Boolean(input.bypassOrchestrator),
      })!;
      this.deps.journal.append({
        type: "subagent.updated",
        projectId: next.projectId,
        subAgentId: next.id,
        payload: { subAgent: next },
      });
      return next;
    });
    if (updated.bypassOrchestrator) {
      this.onWorkerAutoWakeInvalidated?.(updated.id);
      this.taskCards?.settleCompanionActiveCards(updated);
    }
    return { subAgent: updated };
  }

  /**
   * Explicitly sets a sub-agent's role (`companion` standing partner / `worker` task executor).
   * `null` clears the explicit value so the role is inferred again from `bypassOrchestrator`.
   */
  public setAgentRole(input: { subAgentId: string; agentRole: AgentRole | null }): { subAgent: SubAgentDTO } {
    const sa = this.deps.repos.subAgents.getById(input.subAgentId);
    if (!sa) {
      throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${input.subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    const updated = this.deps.sqlite.transaction(() => {
      const next = this.deps.repos.subAgents.setAgentRole(sa.id, input.agentRole)!;
      this.deps.journal.append({
        type: "subagent.updated",
        projectId: next.projectId,
        subAgentId: next.id,
        payload: { subAgent: next },
      });
      return next;
    });
    if (isCompanionAgentLike(updated)) {
      this.onWorkerAutoWakeInvalidated?.(updated.id);
      this.taskCards?.settleCompanionActiveCards(updated);
    }
    return { subAgent: updated };
  }

  /**
   * Real-time rename of a sub-agent's code (and handle) and/or taskTitle.
   * Immediately persists to SQLite and pushes `subagent.updated` over the live EventJournal.
   */
  public renameSubAgent(input: {
    subAgentId: string;
    code?: string;
    taskTitle?: string;
  }): { subAgent: SubAgentDTO } {
    const sa = this.deps.repos.subAgents.getById(input.subAgentId);
    if (!sa) {
      throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${input.subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    const nextCode = input.code !== undefined ? input.code.trim() : undefined;
    const nextTaskTitle =
      input.taskTitle !== undefined ? normalizeTaskIntentTitle(input.taskTitle) : undefined;
    if (
      (nextCode === undefined || !nextCode) &&
      (nextTaskTitle === undefined || !nextTaskTitle)
    ) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "At least one non-empty field (code or taskTitle) is required",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    const updated = this.deps.sqlite.transaction(() => {
      const next = this.deps.repos.subAgents.update(sa.id, {
        ...(nextCode ? { code: nextCode } : {}),
        ...(nextTaskTitle ? { taskTitle: nextTaskTitle } : {}),
      })!;
      this.deps.journal.append({
        type: "subagent.updated",
        projectId: next.projectId,
        subAgentId: next.id,
        payload: { subAgent: next },
      });
      return next;
    });
    return { subAgent: updated };
  }

  /**
   * Updates a sub-agent's task checklist (full sync, targeted status/title updates, and/or additions),
   * enforces role bounds (sub-agents cannot self-mark `done`), persists to SQLite, and broadcasts
   * `subagent.updated` over EventJournal.
   */
  public updateSubAgentChecklist(input: {
    subAgentId: string;
    actor: ChecklistActorRole;
    items?: ChecklistItemInput[];
    updates?: ChecklistUpdateInput[];
    add?: ChecklistAddInput[];
    /** When true, caller will await `pruneExcessWarmSlots(...)` directly instead of firing in background. */
    deferWarmSlotPrune?: boolean;
  }): {
    subAgentId: string;
    checklist: TaskChecklistItem[];
    subAgent: SubAgentDTO;
    settledToWaiting: boolean;
  } {
    const sa = this.deps.repos.subAgents.getById(input.subAgentId);
    if (!sa) {
      throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${input.subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    if (
      input.items === undefined &&
      (!input.updates || input.updates.length === 0) &&
      (!input.add || input.add.length === 0)
    ) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "At least one of items, updates, or add must be provided",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    const nextChecklist = applyChecklistMutation(sa.checklist ?? [], {
      actor: input.actor,
      items: input.items,
      updates: input.updates,
      add: input.add,
    });

    const isolationMode = normalizeIsolationMode(sa.isolationMode, "worktree");
    const activeChecklist = filterUnarchivedChecklistItems(nextChecklist);
    const allChecklistDone =
      activeChecklist.length > 0 && activeChecklist.every((item) => item.status === "done");
    const hasPendingDiff = (sa.diffAdd ?? 0) + (sa.diffDel ?? 0) > 0;
    const shouldArchiveSettledChecklist =
      input.actor !== "sub_agent" && allChecklistDone && (isolationMode === "direct" || !hasPendingDiff);

    let settledToWaiting = false;
    let updated = this.deps.sqlite.transaction(() => {
      // Agents are persistent entities: never auto-promote to `ok` or auto-archive when checklists are all done.
      // A `review` Worker whose active checklist ANNA has fully accepted (`done`) returns to calm `waiting`
      // standby when nothing is left to merge: `direct` Workers (edits already live in the project), and
      // `worktree` Workers with no pending diff (pure investigation / `+0 -0` handoffs, which used to settle
      // as the removed `readonly` mode). A `worktree` Worker holding an unmerged diff stays `review` for the
      // merge pipeline; the briefing UI shows it as standby via `resolveWorkerDisplayStatus`.
      const hasForkChild =
        sa.status === "failed" &&
        this.deps.repos.subAgents
          .list({ projectId: sa.projectId, includeArchived: true })
          .some(
            (child) =>
              child.parentSubAgentId === sa.id &&
              child.status !== "discarded" &&
              child.status !== "pending_gc",
          );
      const shouldSettleForkedFailed =
        input.actor !== "sub_agent" &&
        sa.status === "failed" &&
        allChecklistDone &&
        hasForkChild;
      const shouldSettleToWaiting =
        shouldSettleForkedFailed ||
        (input.actor !== "sub_agent" &&
          (isolationMode === "direct" || !hasPendingDiff) &&
          sa.status === "review" &&
          allChecklistDone);
      settledToWaiting = shouldSettleToWaiting;

      const next = shouldSettleToWaiting
        ? this.deps.repos.subAgents.update(sa.id, {
            checklist: nextChecklist,
            status: "waiting",
            ...(shouldSettleForkedFailed
              ? {
                  pid: null,
                  lastErrorCategory: null,
                  lastErrorMessage: null,
                  lastErrorRecoveryHint: null,
                  lastErrorAt: null,
                }
              : {}),
            ...(sa.verifyPassed === false ? { verifyPassed: null } : {}),
          })!
        : this.deps.repos.subAgents.updateChecklist(sa.id, nextChecklist)!;
      this.deps.journal.append({
        type: "subagent.updated",
        projectId: next.projectId,
        subAgentId: next.id,
        payload: { subAgent: next },
      });
      return next;
    });

    const proj = this.deps.repos.projects.getById(updated.projectId);
    if (proj && this.taskCards) {
      this.taskCards.onChecklistUpdated({
        project: proj,
        subAgent: updated,
        callerIsOrchestrator: input.actor !== "sub_agent",
      });
    }

    // Root-fix cross-round checklist contamination for `direct` / 0-diff Workers:
    // once all items are accepted `done` and the V2 card has been sealed (`archived`), mark these
    // completed items `archived: true` on the warm slot (aligned with MergePipeline's keepWarm behavior).
    if (shouldArchiveSettledChecklist) {
      const archived = archiveDoneChecklistItems(updated.checklist ?? []);
      if (archived.changed) {
        const cleaned = this.deps.repos.subAgents.updateChecklist(updated.id, archived.items);
        if (cleaned) {
          updated = cleaned;
          this.deps.journal.append({
            type: "subagent.updated",
            projectId: cleaned.projectId,
            subAgentId: cleaned.id,
            payload: { subAgent: cleaned },
          });
        }
      }
    }

    if (settledToWaiting && !input.deferWarmSlotPrune) {
      void this.pruneExcessWarmSlots(updated.projectId, updated.id, updated.roleId ?? null).catch(
        () => {},
      );
    }

    return {
      subAgentId: updated.id,
      checklist: updated.checklist ?? [],
      subAgent: updated,
      settledToWaiting,
    };
  }

  /**
   * Line-level Diff Annotation Rework Loop:
   * 1. Persist diff_annotation(status='fixing') + chat review message
   * 2. Dispatch targeted fix prompt to the sub-agent
   * 3. When sub-agent turn finishes, re-scan diff to flip fixed annotations to `fixed`
   */
  public async annotateLine(input: {
    subAgentId: string;
    filePath: string;
    lineIndex: number;
    oldLine?: number | null;
    newLine?: number | null;
    hunkHeader?: string;
    codeSnippet: string;
    commentText: string;
    sourceChannel?: ChatChannel;
  }): Promise<{ annotation: DiffAnnotationDTO; dispatchedTurnId: string }> {
    const subAgent = this.deps.repos.subAgents.getById(input.subAgentId);
    if (!subAgent) {
      throw new AnnaRpcError("NOT_FOUND", `Sub-agent not found: ${input.subAgentId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }

    const lineNum = input.newLine ?? input.oldLine ?? input.lineIndex + 1;
    const reviewLoc = `${input.filePath}:${lineNum} → ${subAgent.code}`;
    const channel: ChatChannel = input.sourceChannel ?? "sub_agent";

    const annotation = this.deps.sqlite.transaction(() => {
      const ann = this.deps.repos.annotations.create({
        projectId: subAgent.projectId,
        subAgentId: subAgent.id,
        filePath: input.filePath,
        hunkHeader: input.hunkHeader ?? null,
        lineIndex: input.lineIndex,
        oldLine: input.oldLine ?? null,
        newLine: input.newLine ?? null,
        codeSnippet: input.codeSnippet,
        commentText: input.commentText,
      });

      const placeholderSeq = this.deps.journal.getLatestSeqId() + 1;
      const msg = this.deps.repos.messages.create({
        seqId: placeholderSeq,
        channel,
        projectId: subAgent.projectId,
        subAgentId: subAgent.id,
        senderKind: "human",
        senderName: "YOU",
        subtag: "行级 Diff 批注",
        contentMd: `批注 \`${input.filePath}:${lineNum}\`：\n> \`${input.codeSnippet}\`\n\n${input.commentText}`,
        reviewLoc,
      });

      const ev = this.deps.journal.append({
        type: "chat.message",
        projectId: subAgent.projectId,
        subAgentId: subAgent.id,
        payload: { message: msg },
      });
      this.deps.sqlite.db
        .query("UPDATE messages SET seq_id = ? WHERE id = ?")
        .run(ev.seqId, msg.id);

      const updated = this.deps.repos.subAgents.update(subAgent.id, { status: "running" })!;
      this.deps.journal.append({
        type: "subagent.updated",
        projectId: updated.projectId,
        subAgentId: updated.id,
        payload: { subAgent: updated },
      });

      return ann;
    });

    const fixPrompt = [
      `[ANNA 行级审查批注打回 · 定点修复]`,
      `文件：${input.filePath}`,
      `行号：${lineNum}`,
      `目标代码片段：\n\`\`\`\n${input.codeSnippet}\n\`\`\``,
      `${userReference(this.deps.repos.settings.getUserName())}批注要求：${input.commentText}`,
      `请精准修复上述问题，遵守 allowed_paths 围栏，不要做无关改动。`,
    ].join("\n");

    const dispatchedTurnId = await this.deps.runSubAgentTurn({
      subAgentId: subAgent.id,
      prompt: fixPrompt,
      reason: "annotation_fix",
    });

    return { annotation, dispatchedTurnId };
  }
}
