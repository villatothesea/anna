import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import type {
  BotModelConfigDTO,
  ChatAttachmentDTO,
  ChatDeliveryMode,
  ChatQueueItemDTO,
  ChatRoutedFrom,
  CliDriverId,
  ForwardedFromMetaDTO,
  IsolationMode,
  SubAgentDTO,
  TaskCardDTO,
  ThinkingLevel,
} from "@anna/shared";
import {
  AnnaRpcError,
  BUILTIN_ORCHESTRATION_SKILLS,
  collectStartableTodoCards,
  evaluateBotMcpToolAccess,
  FRESH_SESSION_WORKER_STATUSES,
  filterSkillCatalogEntries,
  isBuiltinSkillSource,
  JSON_RPC_ERRORS,
  normalizeOrchestrationSettings,
  resolveAnnaFeatureFlags,
  resolveEffectiveProjectRoles,
} from "@anna/shared";
import { sha256Hex } from "../cli-supply/skill-importer.ts";
import { detectProjectLogo, validateProjectLogoPath } from "../config/logo-detector.ts";
import { buildWorkerRoundDispatchPrompt } from "../harness/prompt-builder.ts";
import { inferActiveMemoryDomain } from "../harness/memory-pack.ts";
import { recordOrchV2Probe } from "../diagnostics/orch-v2-probe.ts";
import type { MemoryCallerIdentity } from "./memory-v2-service.ts";
import { McpToolError } from "../mcp/errors.ts";
import { isPathInsideRoot, validateVisualReviewTargetDir } from "../server/visual-review-service.ts";
import { assertSafeGlobalMemoryContent } from "../db/memory-security.ts";
import type { ProjectRecord } from "../db/repos/project.repo.ts";
import type { McpOrchestratorBridge } from "../mcp/types.ts";
import { createDirectBackup } from "../worktree/direct-backup.ts";
import { getHeadCommit, isProjectGitReady } from "../worktree/manager.ts";
import { normalizeScopePattern } from "../worktree/scope-fence.ts";
import type { ArenaService } from "./arena-service.ts";
import { BookmarkService } from "./bookmark-service.ts";
import { conversationKeyFor, type QueueTarget } from "./chat-queue.ts";
import type { CommandBus, CommandBusDeps, GitInitDecisionOutcome } from "./command-bus.ts";
import { DeliverableService } from "./deliverable-service.ts";
import { isGitInitDecisionCard } from "./git-init-decision.ts";
import { resolveProjectBotCli, type LifecycleService } from "./lifecycle-service.ts";
import {
  buildReleaseApprovalBinding,
  computeReleaseApprovalArgsHash,
  consumeReleaseApprovalToken,
  enforceSpawnWorkerBoundaryGuardrail,
  OrchestrationPolicy,
  resolveCanonicalReleaseApprovalParams,
} from "./orchestration-policy.ts";
import { resolveEffectiveProjectReleaseProfiles } from "./release-service.ts";
import { resolveWorkerSpawnRouting, TEAM_MEMBER_ADD_FINGERPRINT_PREFIX } from "./role-routing.ts";
import {
  listUnifiedAgentProfileViews,
  resolveSubAgentSecurityPolicy,
  resolveUnifiedRoleOrProfile,
} from "./unified-role.ts";
import type { PlanService } from "./plan-service.ts";
import type { SchedulerService } from "./scheduler.ts";
import { ScratchpadService } from "./scratchpad-service.ts";
import {
  archiveAllChecklistItems,
  buildChecklistFromStrings,
  hasActiveUnfinishedChecklist,
} from "./task-checklist.ts";
import {
  MAX_CARD_SUMMARY_LENGTH,
  normalizeCardSummary,
  normalizeTaskIntentTitle,
} from "./task-title.ts";

export interface McpBridgeHost {
  deps: CommandBusDeps;
  planService: PlanService;
  lifecycleService: LifecycleService;
  arenaService: ArenaService;
  schedulerService: SchedulerService;
  lastPostUpdateAt: Map<string, number>;
  gitInitTasksByDecision: Map<string, Promise<GitInitDecisionOutcome>>;
  gitInitTasksByProject: Map<string, Promise<GitInitDecisionOutcome>>;
  gitInitOutcomesByDecision: Map<string, GitInitDecisionOutcome>;
  listModels: CommandBus["listModels"];
  validateModelChoice: CommandBus["validateModelChoice"];
  resolveTargetProject: CommandBus["resolveTargetProject"];
  resolveTargetWorker: CommandBus["resolveTargetWorker"];
  inspectWorker: CommandBus["inspectWorker"];
  assertSubAgentRunnable: (sa: SubAgentDTO) => void;
  hasLiveSubAgentTurn: CommandBus["hasLiveSubAgentTurn"];
  isConversationBusy: (convKey: string) => boolean;
  isTurnReplying: (abortKey: string) => boolean;
  isTurnSettling?: (convKey: string) => boolean;
  enqueueChat: (
    target: QueueTarget,
    input: {
      text: string;
      attachments: ChatAttachmentDTO[];
      mentions?: string[];
      mode: ChatDeliveryMode;
      routedFrom: ChatRoutedFrom | null;
      prioritize?: boolean;
      mergeText?: (existing: string, incoming: string) => string;
    },
  ) => ChatQueueItemDTO;
  steerConversation: (conversationKey: string, opts?: { force?: boolean }) => void;
  runSubAgentTurn: CommandBus["runSubAgentTurn"];
  persistCaptainSubAgentMessage: CommandBus["persistCaptainSubAgentMessage"];
  notifyAnnaOfWorkerEvent: CommandBus["notifyAnnaOfWorkerEvent"];
}

const TERMINAL_STATUSES = new Set<string>(["ok", "discarded", "archived", "pending_gc"]);

const isActiveWorker = (worker: SubAgentDTO): boolean =>
  worker.archivedAt == null && !TERMINAL_STATUSES.has(worker.status);

const firstChecklistTitle = (
  checklist?: Array<string | { title: string; summary?: string }>,
): string | undefined => {
  if (!checklist?.length) return undefined;
  const first = checklist[0];
  return typeof first === "string" ? first : first?.title;
};

// Backward-compatible re-export: unified hard orchestration governance now lives in `orchestration-policy.ts`.
export { enforceSpawnWorkerBoundaryGuardrail };

export function createMcpOrchestratorBridge(host: McpBridgeHost): McpOrchestratorBridge {
  const policy = new OrchestrationPolicy(host.deps.repos);
  const featureFlags = host.deps.featureFlags ?? resolveAnnaFeatureFlags();
  const startingTodoCardIds = new Set<string>();

  const resolveTodoCardRef = (ref: string, projectId?: string): TaskCardDTO => {
    const clean = ref.trim();
    if (!clean) {
      throw new AnnaRpcError("INVALID_PARAMS", "cardId is required", JSON_RPC_ERRORS.INVALID_PARAMS);
    }
    const byId = host.deps.repos.taskCards.getById(clean);
    if (byId) return byId;
    if (projectId) {
      const proj = host.resolveTargetProject(projectId);
      const byCode = host.deps.repos.taskCards.getByCode(proj.id, clean);
      if (byCode) return byCode;
    } else {
      const matched = host.deps.repos.taskCards
        .list({ limit: 500 })
        .filter((c) => c.code.toUpperCase() === clean.toUpperCase());
      if (matched.length === 1) return matched[0]!;
      if (matched.length > 1) {
        throw new AnnaRpcError(
          "INVALID_PARAMS",
          `TaskCard code "${clean}" matches multiple projects; please specify projectId or cardId.`,
          JSON_RPC_ERRORS.INVALID_PARAMS,
        );
      }
    }
    throw new AnnaRpcError("NOT_FOUND", `TaskCard ${clean} not found`, JSON_RPC_ERRORS.NOT_FOUND);
  };

  const emitSubAgentUpdated = (sa: SubAgentDTO): void => {
    host.deps.journal.append({
      type: "subagent.updated",
      projectId: sa.projectId,
      subAgentId: sa.id,
      payload: { subAgent: sa },
    });
  };

  const requireNonEmpty = (
    val: string | undefined,
    name: string,
    action?: string,
    hint?: string,
  ): string => {
    const trimmed = val?.trim();
    if (!trimmed) {
      throw new McpToolError(
        "INVALID_PARAMS",
        action ? `${name} is required for action '${action}'` : `${name} is required.`,
        hint ? { hint } : undefined,
      );
    }
    return trimmed;
  };

  const bridge: McpOrchestratorBridge = {
    listProjectsOverview: async (input) => {
      const includeIdle = input?.includeIdle !== false;
      const projects = host.deps.projectService
        .listProjects(false)
        .filter((p) => includeIdle || p.subAgents.some(isActiveWorker) || p.pendingDecisionsCount > 0)
        .map((p) => {
          const active = p.subAgents.filter(isActiveWorker);
          return {
            id: p.id,
            name: p.name,
            slug: p.slug,
            rootPath: p.rootPath,
            branch: p.integrationBranch,
            botKind: p.botKind,
            defaultWorkerCli: p.modelConfig?.cli ?? p.modelConfig?.provider ?? p.orchestratorCli,
            defaultWorkerModel: p.modelConfig?.modelId ?? p.modelConfig?.model ?? null,
            pendingDecisionsCount: p.pendingDecisionsCount,
            costSpentUsd: p.costSpentUsd,
            workerCounts: {
              running: active.filter((a) => a.status === "running" || a.status === "provisioning")
                .length,
              review: active.filter((a) => a.status === "review").length,
              failed: active.filter((a) => a.status === "failed").length,
              waiting: active.filter((a) => a.status === "waiting" || a.status === "queued").length,
              totalActive: active.length,
            },
          };
        });
      return {
        ok: true,
        projects,
        pendingDecisions: host.deps.repos.decisions.listPending(),
      };
    },

    readProjectContext: async (input) => {
      const project = host.resolveTargetProject(input.projectId);
      const memories =
        input.includeMemory === true
          ? host.deps.repos.memory.listProjectActive(project.id)
          : undefined;

      let activePlan: Record<string, unknown> | null | undefined;
      if (input.includePlan !== false) {
        const plan = host.deps.repos.plans.getActivePlan(project.id);
        activePlan = plan ? { ...plan, steps: host.deps.repos.plans.getStepsByPlan(plan.id) } : null;
      }

      const allProjectWorkers = host.deps.repos.subAgents.list({
        projectId: project.id,
        includeArchived: false,
      });
      const fenceMatrix = allProjectWorkers.filter(isActiveWorker).map((w) => ({
        subAgentId: w.id,
        code: w.code,
        status: w.status,
        isolationMode: w.isolationMode ?? "worktree",
        branch: w.branch,
        allowedPaths: w.allowedPaths,
        scopeViolations: w.scopeViolations,
      }));

      const recentLimit = Math.max(0, Math.min(20, Math.floor(input.includeRecentWorkers ?? 5)));
      const recentWorkers = [...allProjectWorkers]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, recentLimit)
        .map((w) => ({
          subAgentId: w.id,
          code: w.code,
          status: w.status,
          isolationMode: w.isolationMode ?? "worktree",
          branch: w.branch,
          taskTitle: w.taskTitle,
          diffAdd: w.diffAdd,
          diffDel: w.diffDel,
          verifyPassed: w.verifyPassed,
          merged: w.merged,
          checklistDone: (w.checklist ?? []).filter((c) => c.status === "done").length,
          checklistTotal: (w.checklist ?? []).length,
          updatedAt: w.updatedAt,
        }));

      const activeTaskCards = host.deps.repos.taskCards
        .list({
          projectId: project.id,
          statuses: ["todo", "running", "blocked", "waiting", "review", "failed"],
          limit: 40,
        })
        .map((c) => ({
          id: c.id,
          code: c.code,
          subAgentId: c.subAgentId,
          workerCode: c.workerCode,
          status: c.status,
          kind: c.kind,
          title: c.title,
          goalSummary: c.goalSummary,
          ...(c.status === "todo" && c.plannedRoleId ? { plannedRoleId: c.plannedRoleId } : {}),
          ...(c.status === "todo" && c.plannedIsolationMode
            ? { plannedIsolationMode: c.plannedIsolationMode }
            : {}),
          itemsDone: c.items.filter((i) => i.checked).length,
          itemsTotal: c.items.length,
          ...(c.livePhase ? { livePhase: c.livePhase } : {}),
          ...(c.liveSummary ? { liveSummary: c.liveSummary } : {}),
          diffAdd: c.diffAdd,
          diffDel: c.diffDel,
          verifyPassed: c.verifyPassed,
        }));

      const unreleasedCards = host.deps.repos.taskCards.listMergedUnreleased(project.id);
      const lastRelease = host.deps.repos.releases.getLatestReleased(project.id);
      const allGlobalRoles = host.deps.repos.roleProfiles.list();
      const roleGroupsById = new Map(
        host.deps.repos.roleProfiles.listGroups().map((g) => [g.id, g.name]),
      );
      const effectiveRoles = resolveEffectiveProjectRoles(allGlobalRoles, project).map((r) => ({
        id: r.id,
        code: r.code,
        name: r.name,
        description: r.description,
        groupId: r.groupId,
        groupIds: r.groupIds,
        groupName: roleGroupsById.get(r.groupId) ?? "未分组",
        groupNames:
          r.groupIds.length > 0
            ? r.groupIds.map((gid) => roleGroupsById.get(gid) ?? gid)
            : ["未分组"],
        isolationMode: r.isolationMode,
        allowWriteFiles: r.toolPolicy.allowWriteFiles,
        scopedMemory: r.toolPolicy.scopedMemory,
        ...(r.allowedPaths.length > 0 ? { allowedPaths: r.allowedPaths } : {}),
        primaryModel: `${r.primaryModel.cli}:${r.primaryModel.modelId} (${r.primaryModel.thinking})`,
        fallbackModel: r.fallbackModel
          ? `${r.fallbackModel.cli}:${r.fallbackModel.modelId} (${r.fallbackModel.thinking})`
          : null,
        ...(r.overridden ? { overridden: true } : {}),
      }));
      const fullSettings = host.deps.repos.settings.getFullSettings();
      const orchestrationPolicy = normalizeOrchestrationSettings(
        fullSettings.orchestrationSettings,
      );
      const disabledClis = Object.entries(fullSettings.providerConfigs ?? {})
        .filter(([, cfg]) => cfg?.enabled === false)
        .map(([cli]) => cli);
      const hasExplicitProjectRoles =
        Array.isArray(project.enabledRoles) && project.enabledRoles.length > 0;
      const roleFallbackTimeoutMinutes = orchestrationPolicy.roleFallbackTimeoutMinutes;

      return {
        ok: true,
        project: {
          id: project.id,
          name: project.name,
          slug: project.slug,
          rootPath: project.rootPath,
          gitBranch: project.integrationBranch,
          defaultBranch: project.defaultBranch,
          botKind: project.botKind,
          verifyCmd: project.verifyCmd,
          defaultWorkerCli: resolveProjectBotCli(project),
          defaultWorkerModel: project.modelConfig,
          workerSystemPrompt: project.systemPrompt,
          memoryVersion: project.memoryVersion,
          costSpentUsd: project.costSpentUsd,
          roleSelectionMode: hasExplicitProjectRoles ? "SOFT_PREFERENCE" : "OPEN",
          roleFallbackTimeoutMinutes,
        },
        roles: effectiveRoles,
        ...(hasExplicitProjectRoles
          ? {
              rolePolicyNotice:
                roleFallbackTimeoutMinutes === 0
                  ? "本项目已显式勾选偏好角色（见上方 roles），且全局缺角色策略为「立即软兜底（0 分钟）」：派单优先复用同角色空闲槽位并匹配已选 roles；若任务缺少对应角色，直接传目标角色或省略 roleId 时后端会自动软兜底至项目内最临近已选角色先行开工，不硬报错卡死。"
                  : `本项目已显式勾选偏好角色（见上方 roles）。派单原则：1）始终「复用优先」——同类型空闲槽位必须优先复用；2）优先从已选 roles 中匹配派单；3）若任务需求缺少匹配角色，可调 anna_ask_decision(approveTeamMemberRoleId, nonBlocking: true 或 timeoutMinutes: ${roleFallbackTimeoutMinutes}) 询问用户是否临时放行/新增该角色（超时 ${roleFallbackTimeoutMinutes} 分钟；越界直派需携带 approvedDecisionId，或将全局 roleFallbackTimeoutMinutes 设为 0 开启立即软兜底）。`,
            }
          : {}),
        ...(disabledClis.length > 0 ? { disabledClis } : {}),
        orchestrationPolicy,
        ...(memories !== undefined ? { memories } : {}),
        ...(activePlan !== undefined ? { activePlan } : {}),
        repoDocsGuide:
          "数据库记忆仅属 ANNA 全局总控；项目红线、架构决策与避坑经验统一沉淀在仓库文档（根目录 AGENTS.md -> docs/DECISIONS.md / docs/LESSONS.md），默认不自动注入 project_memory。",
        activeTaskCards,
        pendingReleaseSummary: {
          unreleasedCardsCount: unreleasedCards.length,
          codes: unreleasedCards.map((c) => c.code),
          lastReleaseCode: lastRelease?.code ?? null,
        },
        fenceMatrix,
        recentWorkers,
      };
    },

    createProjectFromMcp: async (input) => {
      const mc = input.modelConfig;
      if (mc?.cli && input.orchestratorCli && mc.cli !== input.orchestratorCli) {
        throw new McpToolError(
          "INVALID_PARAMS",
          `modelConfig.cli (${mc.cli}) 与 orchestratorCli (${input.orchestratorCli}) 不一致：只传其一，或保持相同。`,
        );
      }
      const cli =
        input.orchestratorCli ?? mc?.cli ?? host.deps.repos.settings.get().defaultCliDriver;
      let modelConfig: BotModelConfigDTO | undefined;
      if (mc && (mc.modelId?.trim() || mc.thinking)) {
        const validated = await host.validateModelChoice(cli, mc.modelId, mc.thinking);
        modelConfig = {
          cli,
          ...(validated.modelId ? { modelId: validated.modelId } : {}),
          ...(validated.thinking ? { thinking: validated.thinking } : {}),
        };
      }
      const { project, git } = await host.deps.projectService.createProjectWithGit({
        name: input.name,
        rootPath: input.rootPath,
        orchestratorCli: cli,
        ...(modelConfig ? { modelConfig } : {}),
      });
      return { ok: true, project, git };
    },

    updateProjectFromMcp: async (input) => {
      const rawRef = (input.projectId ?? input.projectIdOrName ?? "").trim();
      if (!rawRef) {
        throw new McpToolError(
          "INVALID_PARAMS",
          "projectId（或 projectIdOrName）为必填项，可传项目 ID、项目名或本地路径。",
        );
      }
      const existing = host.resolveTargetProject(rawRef);
      if (existing.activeTeamId && input.enabledRoles !== undefined) {
        throw new McpToolError(
          "FORBIDDEN",
          `项目「${existing.name}」已指定团队，总控严禁私自修改团队成员白名单 (enabledRoles)。如需新增非成员角色，请调用 anna_ask_decision(approveTeamMemberRoleId: "<roleId>") 征得用户同意，或由用户在项目设置中手动调整。`,
        );
      }
      const updateKeys = [
        "name",
        "description",
        "systemPrompt",
        "groupId",
        "permissionPolicy",
        "botKind",
        "costBudgetUsd",
        "verifyCmd",
        "logoPath",
        "orchestratorCli",
        "modelConfig",
        "enabledRoles",
        "roleOverrides",
      ] as const;
      if (!updateKeys.some((k) => input[k] !== undefined)) {
        throw new McpToolError(
          "INVALID_PARAMS",
          "至少需要提供一个要更新的配置字段（如 modelConfig、name、description、groupId、permissionPolicy、systemPrompt、verifyCmd、logoPath 等）。",
        );
      }

      let resolvedLogoPath: string | null | undefined;
      if (input.logoPath !== undefined) {
        if (input.logoPath === null) {
          resolvedLogoPath = null;
        } else {
          const trimmed = input.logoPath.trim();
          if (!trimmed) {
            resolvedLogoPath = detectProjectLogo(existing.rootPath);
          } else {
            const candidate = isAbsolute(trimmed)
              ? resolve(trimmed)
              : resolve(existing.rootPath, trimmed);
            const logoCheck = validateProjectLogoPath({
              logoPath: candidate,
              projectRootPath: existing.rootPath,
              annaHome: host.deps.paths.annaHome,
              uploadsDir: host.deps.paths.uploadsDir,
              callerIsLocalOwner: false,
            });
            if (!logoCheck.ok) {
              throw new McpToolError(
                "INVALID_PARAMS",
                `logoPath 校验失败（${logoCheck.reason}）："${trimmed}"`,
              );
            }
            resolvedLogoPath = logoCheck.realPath;
          }
        }
      }

      let resolvedGroupId: string | null | undefined;
      if (input.groupId !== undefined) {
        const g = input.groupId?.trim() ?? "";
        if (!g) {
          resolvedGroupId = null;
        } else {
          const byId = host.deps.repos.botGroups.getById(g);
          if (byId) {
            resolvedGroupId = byId.id;
          } else {
            const allGroups = host.deps.repos.botGroups.list();
            const byName = allGroups.find((grp) => grp.name.toLowerCase() === g.toLowerCase());
            if (!byName) {
              throw new McpToolError(
                "INVALID_PARAMS",
                `未找到分组 "${g}"。可用分组：${allGroups.map((grp) => `${grp.name} (${grp.id})`).join("、") || "无"}。`,
              );
            }
            resolvedGroupId = byName.id;
          }
        }
      }

      const mc = input.modelConfig;
      if (mc?.cli && input.orchestratorCli && mc.cli !== input.orchestratorCli) {
        throw new McpToolError(
          "INVALID_PARAMS",
          `modelConfig.cli (${mc.cli}) 与 orchestratorCli (${input.orchestratorCli}) 不一致：只传其一，或保持相同。`,
        );
      }
      const requestedCli = input.orchestratorCli ?? mc?.cli;
      const targetCli = requestedCli ?? existing.orchestratorCli;
      let nextModelConfig: BotModelConfigDTO | undefined;
      if (mc !== undefined || requestedCli !== undefined) {
        const validated = await host.validateModelChoice(targetCli, mc?.modelId, mc?.thinking);
        const base: BotModelConfigDTO = { ...(existing.modelConfig ?? {}) };
        if (targetCli !== existing.orchestratorCli && !validated.modelId) {
          delete base.modelId;
          delete base.model;
        }
        const nextContext = mc?.context ?? mc?.contextWindow;
        const nextFast = mc?.fast ?? mc?.fastMode;
        nextModelConfig = {
          ...base,
          cli: targetCli,
          provider: targetCli,
          ...(validated.modelId ? { modelId: validated.modelId, model: validated.modelId } : {}),
          ...(validated.thinking ? { thinking: validated.thinking } : {}),
          ...(nextContext ? { context: nextContext, contextWindow: nextContext } : {}),
          ...(nextFast !== undefined ? { fast: nextFast, fastMode: nextFast } : {}),
          ...(mc?.enableWorktree !== undefined ? { enableWorktree: mc.enableWorktree } : {}),
          ...(mc?.enableHeartbeat !== undefined ? { enableHeartbeat: mc.enableHeartbeat } : {}),
          ...(mc?.enableMemoryDocs !== undefined ? { enableMemoryDocs: mc.enableMemoryDocs } : {}),
        };
      }

      const project = host.deps.projectService.updateProject({
        projectId: existing.id,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.systemPrompt !== undefined ? { systemPrompt: input.systemPrompt } : {}),
        ...(resolvedGroupId !== undefined ? { groupId: resolvedGroupId } : {}),
        ...(input.permissionPolicy !== undefined ? { permissionPolicy: input.permissionPolicy } : {}),
        ...(input.botKind !== undefined ? { botKind: input.botKind } : {}),
        ...(input.costBudgetUsd !== undefined ? { costBudgetUsd: input.costBudgetUsd } : {}),
        ...(input.verifyCmd !== undefined ? { verifyCmd: input.verifyCmd } : {}),
        ...(resolvedLogoPath !== undefined ? { logoPath: resolvedLogoPath } : {}),
        ...(requestedCli !== undefined ? { orchestratorCli: targetCli } : {}),
        ...(nextModelConfig !== undefined ? { modelConfig: nextModelConfig } : {}),
        ...(input.enabledRoles !== undefined ? { enabledRoles: input.enabledRoles } : {}),
        ...(input.roleOverrides !== undefined ? { roleOverrides: input.roleOverrides } : {}),
      });
      return { ok: true, project };
    },

    listModels: async (input) => host.listModels(input),

    resolveDecisionFromMcp: async (input) => {
      const resolved = await host.deps.decisionGate.resolveDecision({
        decisionId: input.decisionId,
        optionId: input.optionId,
        resolvedFromChannel: "anna",
        skipAnnaWake: true,
        awaitSideEffects: true,
        // R2-P0-02: MCP callers are NEVER local_owner -> blocks approving `anna_yaml:*` confirmation cards via MCP!
        callerRole: "bot_worker",
      });
      if (!isGitInitDecisionCard(resolved.card)) {
        return resolved;
      }
      const pendingTask =
        host.gitInitTasksByDecision.get(resolved.card.id) ??
        host.gitInitTasksByProject.get(resolved.card.projectId);
      const outcome = pendingTask
        ? await pendingTask
        : (host.gitInitOutcomesByDecision.get(resolved.card.id) ?? null);
      if (!outcome) {
        return resolved;
      }
      if (outcome.action === "initialized") {
        return {
          ...resolved,
          gitInit: {
            ok: true,
            action: "initialized" as const,
            defaultBranch: outcome.result.defaultBranch,
            headCommit: outcome.result.headCommit,
            wroteGitignore: outcome.result.wroteGitignore,
            committedCount: outcome.result.committedCount,
            alreadyReady: Boolean(outcome.result.alreadyReady),
          },
        };
      }
      if (outcome.action === "skipped") {
        return {
          ...resolved,
          gitInit: { ok: true, action: "skipped" as const },
        };
      }
      if (outcome.action === "failed") {
        return {
          ...resolved,
          gitInit: {
            ok: false,
            action: "failed" as const,
            reason: outcome.result.reason,
            message: outcome.result.message,
            stagedCount: outcome.result.stagedCount,
            secretFiles: outcome.result.secretFiles,
          },
        };
      }
      return {
        ...resolved,
        gitInit: {
          ok: false,
          action: "project_not_found" as const,
          message: `Project not found: ${resolved.card.projectId}`,
        },
      };
    },

    writeGlobalMemory: async (input) => {
      let safeContent: string;
      try {
        safeContent = assertSafeGlobalMemoryContent(input.content);
      } catch (err) {
        throw new McpToolError(
          "INVALID_PARAMS",
          err instanceof Error ? err.message : String(err),
        );
      }
      return host.deps.sqlite.transaction(() => {
        const version = host.deps.repos.settings.incrementGlobalMemoryVersion();
        const item = host.deps.repos.memory.addGlobal({
          versionAdded: version,
          category: input.category,
          content: safeContent,
          source: "anna",
        });
        host.deps.memoryV2Service?.syncLegacyGlobalMemoryUpsert(item);
        host.deps.journal.append({
          type: "memory.globalUpdated",
          payload: { version, item },
        });
        return { ok: true, version, item };
      });
    },

    deleteGlobalMemory: async (input) => {
      const memoryId = requireNonEmpty(input.memoryId, "memoryId");
      return host.deps.sqlite.transaction(() => {
        if (!host.deps.repos.memory.deactivateGlobal(memoryId)) {
          throw new McpToolError("NOT_FOUND", `Global memory item not found: ${memoryId}`);
        }
        host.deps.memoryV2Service?.syncLegacyGlobalMemoryDeactivate(memoryId);
        const version = host.deps.repos.settings.incrementGlobalMemoryVersion();
        host.deps.journal.append({
          type: "memory.globalUpdated",
          payload: { version, deletedId: memoryId },
        });
        return { ok: true, memoryId, version };
      });
    },

    searchGlobalMemory: async (input) => {
      const query = requireNonEmpty(input.query, "query");
      const items = host.deps.repos.memory.searchGlobal({
        query,
        category: input.category,
        includeInactive: input.includeInactive,
        limit: input.limit,
      });
      return {
        query,
        total: items.length,
        items,
      };
    },

    createSchedule: async (input) => {
      const resolvedProject = input.projectId ? host.resolveTargetProject(input.projectId) : null;
      return host.schedulerService.upsert({
        ...input,
        targetKind: input.targetKind ?? "anna",
        projectId: resolvedProject ? resolvedProject.id : null,
        // Security lock: MCP callers are strictly forbidden from creating/mutating 0-Token command crons
        callerSource: "mcp",
      });
    },

    listSchedules: async (input) => {
      const resolvedProject = input.projectId ? host.resolveTargetProject(input.projectId) : null;
      return {
        schedules: host.schedulerService.list({
          ...(input.targetKind ? { targetKind: input.targetKind } : {}),
          ...(resolvedProject ? { projectId: resolvedProject.id } : {}),
        }),
      };
    },

    deleteSchedule: async (input) => host.schedulerService.delete(input.scheduleId),

    manageBookmarks: async (input) => {
      const svc = new BookmarkService({
        bookmarks: host.deps.repos.bookmarks,
        journal: host.deps.journal,
        memoryV2: host.deps.memoryV2Service,
      });
      const reqId = () =>
        requireNonEmpty(
          input.bookmarkId,
          "bookmarkId",
          input.action,
          "Call anna_manage_bookmarks with action 'list' first to find the bookmark id.",
        );
      if (input.action === "list") {
        return { bookmarks: svc.list(input.category) };
      }
      if (input.action === "add") {
        const title = requireNonEmpty(input.title, "title", "add");
        return {
          bookmark: svc.add({
            title,
            ...(input.category ? { category: input.category } : {}),
            ...(input.url ? { url: input.url } : {}),
            ...(input.author ? { author: input.author } : {}),
            summary: input.summary ?? "",
            ...(input.tags ? { tags: input.tags } : {}),
          }).bookmark,
        };
      }
      if (input.action === "update") {
        const patch = {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.category !== undefined ? { category: input.category } : {}),
          ...(input.url !== undefined ? { url: input.url } : {}),
          ...(input.author !== undefined ? { author: input.author } : {}),
          ...(input.summary !== undefined ? { summary: input.summary } : {}),
          ...(input.tags !== undefined ? { tags: input.tags } : {}),
        };
        return { bookmark: svc.update(reqId(), patch).bookmark };
      }
      const { deleted, bookmarkId } = svc.delete(reqId());
      return { deleted, bookmarkId };
    },

    manageSkills: async (input) => {
      const skillsSvc = host.deps.skillsService;
      if (!skillsSvc) {
        throw new McpToolError("INTERNAL_ERROR", "SkillsService is not initialized");
      }

      const resolveDecisionProjectId = (): string | null => {
        if (input.projectId?.trim()) {
          try {
            return host.resolveTargetProject(input.projectId).id;
          } catch {
            // fall through
          }
        }
        const projects = host.deps.repos.projects.list(false);
        return projects[0]?.id ?? null;
      };

      const requestSkillApproval = async (params: {
        title: string;
        description: string;
        riskLevel: "medium" | "high" | "critical";
        commandPreview: string;
        trustFingerprint: string;
      }): Promise<{ approved: boolean; decisionId: string }> => {
        const decisionProjectId = resolveDecisionProjectId();
        if (!decisionProjectId) {
          throw new McpToolError(
            "INVALID_PARAMS",
            "User approval via DecisionGate is required before importing/adopting/mutating risky skills, but no project exists yet to anchor the decision card. Please perform this action directly in Settings → Skills or create a project first.",
          );
        }
        const res = await host.deps.decisionGate.requestDecision({
          projectId: decisionProjectId,
          sourceKind: "mcp_ask",
          category: "skills_security",
          riskLevel: params.riskLevel,
          title: params.title,
          description: params.description,
          commandPreview: params.commandPreview,
          trustFingerprint: params.trustFingerprint,
          options: [
            { id: "approve", label: "批准执行", sub: "校验通过，允许写入 ~/.anna/skills 并同步 CLI", rec: true },
            { id: "reject", label: "拒绝取消", sub: "保持磁盘零写入并中止本次操作" },
          ],
        });
        return {
          approved: res.chosenOptionId === "approve",
          decisionId: res.decisionId,
        };
      };

      const scanInlineContentRisks = (
        bodyMd?: string,
        references?: Record<string, string>,
      ): { riskLevel: "none" | "medium" | "high" | "critical"; reasons: string[] } => {
        const reasons: string[] = [];
        let riskLevel: "none" | "medium" | "high" | "critical" = "none";
        const bump = (lvl: "medium" | "high" | "critical") => {
          const ord = { none: 0, medium: 1, high: 2, critical: 3 };
          if (ord[lvl] > ord[riskLevel]) riskLevel = lvl;
        };
        const checkText = (label: string, text: string) => {
          if (/[\u202A-\u202E\u2066-\u2069]|\uDB40[\uDC00-\uDC7F]/.test(text)) {
            bump("critical");
            reasons.push(`${label}: invisible Unicode / BiDi prompt-injection characters`);
          }
          if (
            /(?:curl|wget|iwr|invoke-webrequest)\b[^\r\n|]{0,200}\|\s*(?:sh|bash|zsh|iex|powershell|pwsh)\b/i.test(
              text,
            )
          ) {
            bump("high");
            reasons.push(`${label}: suspicious remote download-and-execute pipe`);
          }
          if (/(?:~\/\.ssh|\/\.ssh\/|\.credentials\.json|auth\.json|\b\.env\b)/i.test(text)) {
            bump("high");
            reasons.push(`${label}: references sensitive credential/secret paths`);
          }
        };
        if (bodyMd) checkText("SKILL.md", bodyMd);
        if (references) {
          for (const [fname, content] of Object.entries(references)) {
            if (/\.(ps1|cmd|bat|sh|py|js|ts|exe|dll|vbs)$/i.test(fname)) {
              bump("medium");
              reasons.push(`references/${fname}: executable script attachment`);
            }
            checkText(`references/${fname}`, content);
          }
        }
        return { riskLevel, reasons };
      };

      // ---- Read Actions ----
      if (input.action === "list") {
        const resolvedProjectId = input.projectId?.trim()
          ? host.resolveTargetProject(input.projectId).id
          : undefined;
        const catalog = skillsSvc.getCatalog({ projectId: resolvedProjectId });
        let rows = filterSkillCatalogEntries(catalog.entries, {
          query: input.query,
          groupId: input.groupId ?? undefined,
          tag: input.tag ?? undefined,
          category: input.onlyIssues ? "issues" : "all",
        });
        if (!input.includeBuiltins) {
          rows = rows.filter((e) => !isBuiltinSkillSource(e.source));
        }
        return {
          summary: catalog.summary,
          groups: catalog.groups,
          allTags: catalog.allTags,
          skills: rows.map((e) => ({
            id: e.id,
            slug: e.slug,
            name: e.name,
            description: e.description.slice(0, 160),
            managed: e.managed,
            readOnly: e.readOnly,
            enabled: e.enabled,
            source: e.source,
            scope: e.scope,
            groupId: e.groupId,
            tags: e.tags,
            cliTargets: e.cliTargets,
            hasScripts: e.hasScripts,
            updateAvailable: e.updateAvailable,
            issues: e.healthIssues.map((h) => h.code),
          })),
        };
      }

      if (input.action === "inspect") {
        const skillId = requireNonEmpty(input.skillId, "skillId", "inspect");
        const resolvedProjectId = input.projectId?.trim()
          ? host.resolveTargetProject(input.projectId).id
          : undefined;
        return skillsSvc.inspect(skillId, resolvedProjectId);
      }

      if (input.action === "doctor") {
        const resolvedProjectId = input.projectId?.trim()
          ? host.resolveTargetProject(input.projectId).id
          : undefined;
        return skillsSvc.doctor(resolvedProjectId);
      }

      if (input.action === "check_updates") {
        return await skillsSvc.checkUpdates(input.skillId);
      }

      if (input.action === "group_list") {
        return { groups: skillsSvc.listGroups() };
      }

      // ---- Group & Tag & Reload / Sync Actions ----
      if (input.action === "group_create") {
        const groupName = requireNonEmpty(input.groupName ?? input.name, "groupName", "group_create");
        return skillsSvc.createGroup({ name: groupName, color: input.groupColor ?? null });
      }

      if (input.action === "group_update") {
        const groupId = requireNonEmpty(input.groupId ?? undefined, "groupId", "group_update");
        return skillsSvc.updateGroup({
          groupId,
          ...(input.groupName !== undefined ? { name: input.groupName } : {}),
          ...(input.groupColor !== undefined ? { color: input.groupColor } : {}),
        });
      }

      if (input.action === "group_delete") {
        const groupId = requireNonEmpty(input.groupId ?? undefined, "groupId", "group_delete");
        return skillsSvc.deleteGroup(groupId);
      }

      if (input.action === "tag_set") {
        const skillId = requireNonEmpty(input.skillId, "skillId", "tag_set");
        return await skillsSvc.setSkillTags(skillId, input.tags ?? []);
      }

      if (input.action === "sync") {
        return await skillsSvc.syncAll(input.skillId);
      }

      if (input.action === "reload") {
        return await skillsSvc.reload({ skillId: input.skillId, forceRefresh: true });
      }

      // ---- Write Actions with 4-Layer Security Guardrails & DecisionGate ----
      if (input.action === "create") {
        const name = requireNonEmpty(input.name, "name", "create");
        const description = requireNonEmpty(input.description, "description", "create");
        const bodyMd = input.bodyMd ?? "";
        const scan = scanInlineContentRisks(bodyMd, input.references);
        if (scan.riskLevel !== "none") {
          const approval = await requestSkillApproval({
            title: `批准创建含风险内容的 Skill「${name}」`,
            description: `检测到潜在风险（${scan.riskLevel}）：\n- ${scan.reasons.join("\n- ")}`,
            riskLevel: scan.riskLevel,
            commandPreview: `anna_manage_skills create ${input.slug ?? name}`,
            trustFingerprint: `skill-create:${sha256Hex(`${name}:${bodyMd}`)}`,
          });
          if (!approval.approved) {
            return { approved: false, cancelled: true, decisionId: approval.decisionId };
          }
        }
        return await skillsSvc.createSkill({
          slug: input.slug,
          name,
          description,
          bodyMd,
          references: input.references,
          scope: input.scope,
          bindings: input.bindings,
          groupId: input.groupId,
          tags: input.tags,
          cliTargets: input.cliTargets,
          originKind: "agent_authored",
        });
      }

      if (input.action === "update") {
        const skillId = requireNonEmpty(input.skillId, "skillId", "update");
        if (input.bodyMd !== undefined || input.references !== undefined) {
          const scan = scanInlineContentRisks(input.bodyMd, input.references);
          if (scan.riskLevel !== "none") {
            const approval = await requestSkillApproval({
              title: `批准修改含风险内容的 Skill「${skillId}」`,
              description: `检测到潜在风险（${scan.riskLevel}）：\n- ${scan.reasons.join("\n- ")}`,
              riskLevel: scan.riskLevel,
              commandPreview: `anna_manage_skills update ${skillId}`,
              trustFingerprint: `skill-update:${sha256Hex(`${skillId}:${input.bodyMd ?? ""}`)}`,
            });
            if (!approval.approved) {
              return { approved: false, cancelled: true, decisionId: approval.decisionId };
            }
          }
        }
        return await skillsSvc.updateSkill({
          skillId,
          name: input.name,
          description: input.description,
          bodyMd: input.bodyMd,
          references: input.references,
          enabled: input.enabled,
          scope: input.scope,
          bindings: input.bindings,
          groupId: input.groupId,
          tags: input.tags,
          cliTargets: input.cliTargets,
        });
      }

      if (input.action === "import") {
        const sourceKind = input.sourceKind ?? "local_path";
        const source = requireNonEmpty(input.source, "source", "import");
        // Preview first (zero disk writes to ~/.anna/skills/)
        const preview = await skillsSvc.previewImport({
          sourceKind,
          source,
          ref: input.ref,
          subpaths: input.selectedSubpaths,
        });
        if (preview.candidates.length === 0) {
          throw new McpToolError("NOT_FOUND", `No valid SKILL.md found in ${source}`);
        }
        const riskLevel =
          preview.securityScan.highestRisk === "critical"
            ? "critical"
            : preview.securityScan.highestRisk === "high"
              ? "high"
              : "medium";
        const candLines = preview.candidates
          .map(
            (c) =>
              `- \`${c.slug}\` (${c.name}, ${c.fileCount} files${c.hasScripts ? ", 含脚本" : ""}${c.alreadyInstalled ? ", 将覆盖更新" : ""})`,
          )
          .join("\n");
        const riskLines =
          preview.securityScan.risks.length > 0
            ? `\n\n安全扫描风险 (${preview.securityScan.highestRisk}):\n` +
              preview.securityScan.risks
                .slice(0, 8)
                .map((r) => `- [${r.riskLevel}] ${r.fileRelPath}: ${r.explanation}`)
                .join("\n")
            : "\n\n静态安全扫描：未检出可执行脚本或高危注入特征。";

        const trustFp = `skill-import:${sha256Hex(
          `${preview.resolvedSource}:${preview.commitSha ?? ""}:${preview.candidates.map((c) => c.skillMdSha256).join(",")}`,
        )}`;
        const approval = await requestSkillApproval({
          title: `批准导入 ${preview.candidates.length} 个 Skill（${sourceKind}）`,
          description: `来源：\`${preview.resolvedSource}\`${preview.commitSha ? ` (${preview.commitSha.slice(0, 8)})` : ""}\n拟导入：\n${candLines}${riskLines}`,
          riskLevel,
          commandPreview: `skills.import ${sourceKind} ${source}`,
          trustFingerprint: trustFp,
        });
        if (!approval.approved) {
          return { approved: false, cancelled: true, decisionId: approval.decisionId, preview };
        }
        return await skillsSvc.importSkills({
          sourceKind,
          source,
          ref: input.ref,
          selectedSubpaths: input.selectedSubpaths,
          scope: input.scope,
          bindings: input.bindings,
          groupId: input.groupId,
          tags: input.tags,
          cliTargets: input.cliTargets,
          dedupeExisting: input.dedupeExisting,
          trustFingerprint: trustFp,
        });
      }

      if (input.action === "adopt") {
        const skillId = requireNonEmpty(input.skillId, "skillId", "adopt");
        const detail = skillsSvc.inspect(skillId);
        const trustFp = `skill-adopt:${detail.entry.slug}:${detail.entry.skillMdSha256}`;
        const approval = await requestSkillApproval({
          title: `批准纳管并去重外部 Skill「${detail.entry.slug}」`,
          description: `将非受管目录 \`${detail.entry.canonicalPath}\` 迁入 \`~/.anna/skills/${detail.entry.slug}\` 并把 CLI 目录替换为零占用 NTFS Junction（原目录移至可逆回收站 .trash）。`,
          riskLevel: detail.securityScan.highestRisk === "critical" ? "critical" : "medium",
          commandPreview: `skills.adoptExternal ${detail.entry.slug}`,
          trustFingerprint: trustFp,
        });
        if (!approval.approved) {
          return { approved: false, cancelled: true, decisionId: approval.decisionId };
        }
        return await skillsSvc.adoptExternal({
          skillId,
          dedupeDuplicates: input.dedupeExisting !== false,
          cliTargets: input.cliTargets,
          groupId: input.groupId,
          tags: input.tags,
        });
      }

      if (input.action === "upgrade") {
        const skillId = requireNonEmpty(input.skillId, "skillId", "upgrade");
        const entry = skillsSvc.findEntry(skillId);
        if (!entry || !entry.managed) {
          throw new McpToolError("NOT_FOUND", `Managed skill "${skillId}" not found.`);
        }
        const trustFp = `skill-upgrade:${entry.slug}:${entry.latestUpstreamCommit ?? Date.now()}`;
        const approval = await requestSkillApproval({
          title: `批准升级 Skill「${entry.slug}」`,
          description: `将从上游源 \`${entry.sourceUrl ?? "unknown"}\` 拉取最新版本并原子替换 \`~/.anna/skills/${entry.slug}\`（原版本保留快照）。`,
          riskLevel: "medium",
          commandPreview: `skills.upgrade ${entry.slug}`,
          trustFingerprint: trustFp,
        });
        if (!approval.approved) {
          return { approved: false, cancelled: true, decisionId: approval.decisionId };
        }
        return await skillsSvc.upgradeSkill(skillId);
      }

      // action === "delete"
      const skillId = requireNonEmpty(input.skillId, "skillId", "delete");
      return await skillsSvc.deleteSkill(skillId);
    },

    manageDeliverables: async (input) => {
      const svc = new DeliverableService({
        deliverables: host.deps.repos.deliverables,
        projects: host.deps.repos.projects,
        subAgents: host.deps.repos.subAgents,
        journal: host.deps.journal,
      });
      const reqId = () =>
        requireNonEmpty(
          input.deliverableId,
          "deliverableId",
          input.action,
          "Call anna_manage_deliverables with action 'list' first to find the deliverable id.",
        );
      if (input.action === "list") {
        return {
          deliverables: svc.list({
            status: input.status ?? "all",
            ...(input.projectId?.trim() ? { projectId: input.projectId.trim() } : {}),
          }),
        };
      }
      if (input.action === "publish") {
        return svc.create({
          title: requireNonEmpty(input.title, "title", "publish"),
          path: requireNonEmpty(input.path, "path", "publish"),
          summary: input.summary,
          kind: input.kind,
          projectId: input.projectId,
          projectName: input.projectName,
          subAgentId: input.subAgentId,
          workerCode: input.workerCode,
        });
      }
      if (input.action === "archive") return svc.archive(reqId());
      if (input.action === "unarchive") return svc.unarchive(reqId());
      return svc.delete(reqId());
    },

    manageRelease: async (input) => {
      if (!host.deps.releaseService || !host.deps.taskCardService) {
        throw new McpToolError("INTERNAL_ERROR", "ReleaseService is not initialized");
      }
      if (input.action === "list") {
        return {
          releases: host.deps.releaseService.listReleases({
            projectId: input.projectId ? host.resolveTargetProject(input.projectId).id : undefined,
            limit: input.limit,
          }),
        };
      }
      if (input.action === "sniff") {
        const project = host.resolveTargetProject(
          requireNonEmpty(input.projectId, "projectId", "sniff"),
        );
        return host.deps.releaseService.sniffReleaseChannels(project.id);
      }
      if (input.action === "apply_sniff") {
        const project = host.resolveTargetProject(
          requireNonEmpty(input.projectId, "projectId", "apply_sniff"),
        );
        return host.deps.releaseService.applySniffedChannels({
          projectId: project.id,
          overwrite: input.overwrite,
        });
      }
      if (input.action === "preview") {
        const project = host.resolveTargetProject(
          requireNonEmpty(input.projectId, "projectId", "preview"),
        );
        const targetChannelId = input.channelId ?? input.profileId;
        const preview = await host.deps.releaseService.previewRelease(
          project.id,
          input.channels,
          targetChannelId,
        );
        const canonical = resolveCanonicalReleaseApprovalParams({
          projectId: project.id,
          requestedChannelId: targetChannelId ?? null,
          resolvedProfileId: preview.profileId ?? null,
          targetCommit: preview.headCommit,
          explicitVersion: input.version ?? null,
          previewNextVersion: preview.nextVersion ?? null,
          previewCurrentVersion: preview.currentVersion ?? null,
          channels: input.channels,
        });
        const approvalBinding = buildReleaseApprovalBinding(canonical);
        return {
          ...preview,
          approvalBinding,
        };
      }
      if (input.action === "confirm") {
        const project = host.resolveTargetProject(
          requireNonEmpty(input.projectId, "projectId", "confirm"),
        );
        const requestedProfileId = input.channelId ?? input.profileId ?? null;
        const effectiveProfiles = resolveEffectiveProjectReleaseProfiles(
          project,
          host.deps.repos.releaseChannels,
        );
        const matchedProfile = requestedProfileId
          ? effectiveProfiles.find(
              (p) =>
                p.id.toLowerCase() === requestedProfileId.toLowerCase() ||
                (p.aliases ?? []).some((a) => a.toLowerCase() === requestedProfileId.toLowerCase()),
            ) ?? null
          : effectiveProfiles.length === 1
            ? effectiveProfiles[0]!
            : null;
        const confirmPreview = await host.deps.releaseService.previewRelease(
          project.id,
          input.channels,
          matchedProfile?.id ?? requestedProfileId ?? undefined,
        );
        let headCommit: string | null = confirmPreview.headCommit ?? null;
        if (!headCommit) {
          try {
            headCommit = await getHeadCommit(project.rootPath);
          } catch {
            headCommit = null;
          }
        }
        const canonical = resolveCanonicalReleaseApprovalParams({
          projectId: project.id,
          requestedChannelId: requestedProfileId,
          resolvedProfileId: confirmPreview.profileId ?? matchedProfile?.id ?? null,
          targetCommit: headCommit,
          explicitVersion: input.version ?? null,
          previewNextVersion: confirmPreview.nextVersion ?? null,
          previewCurrentVersion: confirmPreview.currentVersion ?? null,
          channels: input.channels,
        });
        const argsHash = computeReleaseApprovalArgsHash(canonical);
        const releaseConfirmationAudit = policy.evaluateReleaseConfirm({
          project,
          caller: "mcp",
          userConfirmed: input.userConfirmed,
          approvedDecisionId: input.approvedDecisionId,
          confirmationNote: input.confirmationNote,
          profileId: requestedProfileId,
          channelId: canonical.channelId,
          channelKind: matchedProfile?.kind ?? null,
          targetCommit: canonical.targetCommit,
          argsHash,
          channels: canonical.channels,
          enforceFormalHashLock: featureFlags.v2Orchestration,
          consumeToken: false,
        });
        console.info(
          `[annad] [OrchestrationPolicy] Mode ${releaseConfirmationAudit.releaseMode} release confirm authorized via ${releaseConfirmationAudit.source}${releaseConfirmationAudit.approvedDecisionId ? ` (decision=${releaseConfirmationAudit.approvedDecisionId})` : ""} for project "${project.name}".`,
        );
        const confirmed = await host.deps.releaseService.confirmRelease({
          projectId: project.id,
          channels: input.channels,
          profileId: matchedProfile?.id ?? requestedProfileId ?? undefined,
          version: input.version,
          summaryMd: input.summaryMd,
          packageCmd: input.packageCmd,
          artifactPaths: input.artifactPaths,
          skipPrebuiltCheck: input.skipPrebuiltCheck,
          asyncScript: featureFlags.v2Orchestration ? (input.asyncScript ?? "auto") : false,
          onBeforeCommit:
            releaseConfirmationAudit.source === "decision_card" &&
            releaseConfirmationAudit.approvedDecisionId
              ? () =>
                  consumeReleaseApprovalToken(
                    host.deps.repos.decisions,
                    releaseConfirmationAudit.approvedDecisionId!,
                    Date.now(),
                  )
              : undefined,
        });
        return {
          ...confirmed,
          releaseConfirmationAudit,
        };
      }
      if (input.action === "record") {
        const project = host.resolveTargetProject(
          requireNonEmpty(input.projectId, "projectId", "record"),
        );
        const channelId = requireNonEmpty(
          input.channelId ?? input.profileId,
          "channelId",
          "record",
        );
        return host.deps.releaseService.recordRelease({
          projectId: project.id,
          channelId,
          channelName: input.channelName,
          version: input.version,
          targetCommit: input.targetCommit,
          artifactPaths: input.artifactPaths,
          remoteArtifacts: input.remoteArtifacts,
          summaryMd: input.summaryMd,
          persistToManifest: input.persistToManifest,
          recordedBy: "anna",
        });
      }
      if (input.action === "archive") {
        const releaseId = requireNonEmpty(input.releaseId, "releaseId", "archive");
        return {
          release: host.deps.releaseService.archiveRelease(releaseId),
        };
      }
      const cardId = requireNonEmpty(input.cardId, "cardId", "exempt_card");
      return {
        card: host.deps.taskCardService.archiveExemptCard(cardId, input.reason, input.channels),
      };
    },

    startTodoTaskCard: async (input) => {
      if (!host.deps.taskCardService) {
        throw new McpToolError("INTERNAL_ERROR", "TaskCardService is not initialized on this daemon.");
      }
      const card = resolveTodoCardRef(input.cardId);
      if (card.status !== "todo") {
        throw new AnnaRpcError(
          "INVALID_PARAMS",
          `TaskCard ${card.code} is in status "${card.status}", not "todo"`,
          JSON_RPC_ERRORS.INVALID_PARAMS,
        );
      }
      if (startingTodoCardIds.has(card.id)) {
        throw new AnnaRpcError(
          "INVALID_PARAMS",
          `TaskCard ${card.code} is already starting`,
          JSON_RPC_ERRORS.INVALID_PARAMS,
        );
      }
      startingTodoCardIds.add(card.id);
      try {
        const freshCard = host.deps.repos.taskCards.getById(card.id);
        if (!freshCard || freshCard.status !== "todo") {
          throw new AnnaRpcError(
            "INVALID_PARAMS",
            `TaskCard ${card.code} is no longer in "todo" status`,
            JSON_RPC_ERRORS.INVALID_PARAMS,
          );
        }
        const effectiveChecklist =
          freshCard.items.length > 0
            ? freshCard.items.map((it) => ({
                title: it.title,
                ...(it.summary ? { summary: it.summary } : {}),
              }))
            : [
                {
                  title: freshCard.title,
                  ...(freshCard.goalSummary ? { summary: freshCard.goalSummary } : {}),
                },
              ];
        const effectiveSpecMd =
          freshCard.specMd?.trim() || freshCard.goalSummary?.trim() || freshCard.title;
        const effectiveAllowedPaths =
          input.allowedPaths && input.allowedPaths.length > 0
            ? input.allowedPaths
            : freshCard.plannedAllowedPaths && freshCard.plannedAllowedPaths.length > 0
              ? freshCard.plannedAllowedPaths
              : undefined;
        const effectiveRoleId = input.roleId ?? freshCard.plannedRoleId ?? undefined;
        const effectiveWorkerCode = input.workerCode ?? freshCard.plannedWorkerCode ?? undefined;
        const effectiveIsolation = input.isolationMode ?? freshCard.plannedIsolationMode ?? undefined;
        const cliOverriddenAwayFromCard = Boolean(
          input.cliDriver && freshCard.cliDriver && input.cliDriver !== freshCard.cliDriver,
        );
        const effectiveCli = input.cliDriver ?? freshCard.cliDriver ?? undefined;
        const effectiveModel =
          input.modelId ?? (cliOverriddenAwayFromCard ? undefined : (freshCard.modelId ?? undefined));
        const effectiveThinking = input.thinking ?? freshCard.thinking ?? undefined;

        if (input.subAgentId?.trim()) {
          const sendRes = (await bridge.sendToSubAgent({
            subAgentId: input.subAgentId.trim(),
            projectId: freshCard.projectId,
            instruction: effectiveSpecMd,
            mode: "auto",
            freshSession: true,
            newRound: true,
            taskTitle: freshCard.title,
            ...(freshCard.goalSummary !== null ? { taskSummary: freshCard.goalSummary } : {}),
            specMd: effectiveSpecMd,
            checklist: effectiveChecklist,
            ...(effectiveCli ? { cliDriver: effectiveCli } : {}),
            ...(effectiveModel ? { modelId: effectiveModel } : {}),
            ...(effectiveThinking ? { thinking: effectiveThinking } : {}),
            ...(effectiveAllowedPaths ? { addAllowedPaths: effectiveAllowedPaths } : {}),
            ...(input.userConfirmedOverride === true ? { userConfirmedOverride: true } : {}),
            existingTaskCardId: freshCard.id,
            ...(input.autoStart !== undefined ? { autoStart: input.autoStart } : {}),
          })) as { subAgentId?: string };
          const boundSa = sendRes.subAgentId
            ? host.deps.repos.subAgents.getById(sendRes.subAgentId)
            : null;
          const updatedCard = host.deps.taskCardService.getCard(freshCard.id);
          if (!boundSa) {
            throw new AnnaRpcError(
              "INTERNAL_ERROR",
              `Started Todo card ${freshCard.code} but bound Worker was not found`,
              JSON_RPC_ERRORS.INTERNAL_ERROR,
            );
          }
          return { card: updatedCard, subAgent: boundSa, reusedExistingSlot: true };
        }

        const spawnRes = (await bridge.spawnSubAgent({
          projectId: freshCard.projectId,
          taskTitle: freshCard.title,
          ...(freshCard.goalSummary !== null ? { taskSummary: freshCard.goalSummary } : {}),
          specMd: effectiveSpecMd,
          checklist: effectiveChecklist,
          ...(effectiveRoleId ? { roleId: effectiveRoleId } : {}),
          ...(effectiveWorkerCode ? { code: effectiveWorkerCode } : {}),
          ...(effectiveIsolation ? { isolationMode: effectiveIsolation } : {}),
          ...(effectiveCli ? { cliDriver: effectiveCli } : {}),
          ...(effectiveModel ? { modelId: effectiveModel } : {}),
          ...(effectiveThinking ? { thinking: effectiveThinking } : {}),
          ...(effectiveAllowedPaths ? { allowedPaths: effectiveAllowedPaths } : {}),
          ...(input.forceNewSlot === true ? { forceNewSlot: true } : {}),
          ...(input.userConfirmedOverride === true ? { userConfirmedOverride: true } : {}),
          existingTaskCardId: freshCard.id,
          ...(input.autoStart !== undefined ? { autoStart: input.autoStart } : {}),
        })) as { subAgentId?: string; id?: string; reusedExistingSlot?: boolean };

        const saId = spawnRes.subAgentId ?? spawnRes.id ?? "";
        const boundSa = saId ? host.deps.repos.subAgents.getById(saId) : null;
        const updatedCard = host.deps.taskCardService.getCard(freshCard.id);
        if (!boundSa) {
          throw new AnnaRpcError(
            "INTERNAL_ERROR",
            `Started Todo card ${freshCard.code} but spawned Worker was not found`,
            JSON_RPC_ERRORS.INTERNAL_ERROR,
          );
        }
        return {
          card: updatedCard,
          subAgent: boundSa,
          reusedExistingSlot: Boolean(spawnRes.reusedExistingSlot),
        };
      } finally {
        startingTodoCardIds.delete(card.id);
      }
    },

    startTodoTaskCards: async (input) => {
      if (!host.deps.taskCardService) {
        throw new McpToolError("INTERNAL_ERROR", "TaskCardService is not initialized on this daemon.");
      }
      let targets: TaskCardDTO[] = [];
      if (input?.cardIds && input.cardIds.length > 0) {
        const seen = new Set<string>();
        for (const rawId of input.cardIds) {
          const card = resolveTodoCardRef(rawId, input.projectId);
          if (seen.has(card.id)) continue;
          seen.add(card.id);
          targets.push(card);
        }
      } else {
        const resolvedProjectId = input?.projectId
          ? host.resolveTargetProject(input.projectId).id
          : undefined;
        const rawTodos = host.deps.repos.taskCards.list({
          ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
          statuses: ["todo"],
          limit: 100,
        });
        targets = collectStartableTodoCards(rawTodos, resolvedProjectId);
      }

      const started: Array<{ card: TaskCardDTO; subAgent: SubAgentDTO; reusedExistingSlot: boolean }> =
        [];
      const failed: Array<{ cardId: string; code: string; error: string }> = [];

      for (const target of targets) {
        try {
          const res = await bridge.startTodoTaskCard({
            cardId: target.id,
            ...(input?.forceNewSlot === true ? { forceNewSlot: true } : {}),
            ...(input?.autoStart !== undefined ? { autoStart: input.autoStart } : {}),
            ...(input?.userConfirmedOverride === true ? { userConfirmedOverride: true } : {}),
          });
          started.push(res);
        } catch (err) {
          failed.push({
            cardId: target.id,
            code: target.code,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      return {
        started,
        failed,
        totalRequested: targets.length,
      };
    },

    manageTaskCards: async (input) => {
      if (!host.deps.taskCardService) {
        throw new McpToolError("INTERNAL_ERROR", "TaskCardService is not initialized on this daemon.");
      }
      if (input.action === "list") {
        const resolvedProjectId = input.projectId
          ? host.resolveTargetProject(input.projectId).id
          : undefined;
        const cards = host.deps.taskCardService.listCards({
          ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
          statuses: input.statuses && input.statuses.length > 0 ? input.statuses : ["todo"],
          limit: input.limit ?? 50,
        });
        return {
          ok: true,
          count: cards.length,
          cards: cards.map((c) => ({
            id: c.id,
            code: c.code,
            projectId: c.projectId,
            status: c.status,
            kind: c.kind,
            title: c.title,
            goalSummary: c.goalSummary,
            ...(c.specMd ? { specMd: c.specMd } : {}),
            items: c.items,
            ...(c.plannedRoleId ? { plannedRoleId: c.plannedRoleId } : {}),
            ...(c.plannedWorkerCode ? { plannedWorkerCode: c.plannedWorkerCode } : {}),
            ...(c.plannedIsolationMode ? { plannedIsolationMode: c.plannedIsolationMode } : {}),
            ...(c.plannedAllowedPaths?.length ? { plannedAllowedPaths: c.plannedAllowedPaths } : {}),
            ...(c.cliDriver ? { cliDriver: c.cliDriver } : {}),
            ...(c.modelId ? { modelId: c.modelId } : {}),
            ...(c.thinking ? { thinking: c.thinking } : {}),
            subAgentId: c.subAgentId,
            workerCode: c.workerCode,
            createdAt: c.createdAt,
            updatedAt: c.updatedAt,
          })),
        };
      }
      if (input.action === "create_todo") {
        const projectRef = requireNonEmpty(input.projectId, "projectId", "create_todo");
        const title = requireNonEmpty(input.title, "title", "create_todo");
        const project = host.resolveTargetProject(projectRef);
        const card = host.deps.taskCardService.createTodoCard({
          projectId: project.id,
          title,
          goalSummary: input.goalSummary,
          specMd: input.specMd,
          kind: input.kind,
          checklist: input.checklist,
          roleId: input.roleId,
          workerCode: input.workerCode,
          isolationMode: input.isolationMode,
          cliDriver: input.cliDriver,
          modelId: input.modelId,
          thinking: input.thinking,
          allowedPaths: input.allowedPaths ?? undefined,
        });
        return { ok: true, projectName: project.name, card };
      }
      if (input.action === "update_todo") {
        const cardRef = requireNonEmpty(input.cardId, "cardId", "update_todo");
        const resolved = resolveTodoCardRef(cardRef, input.projectId);
        const card = host.deps.taskCardService.updateTodoCard({
          cardId: resolved.id,
          title: input.title,
          goalSummary: input.goalSummary,
          specMd: input.specMd,
          kind: input.kind,
          checklist: input.checklist,
          roleId: input.roleId,
          workerCode: input.workerCode,
          isolationMode: input.isolationMode,
          cliDriver: input.cliDriver,
          modelId: input.modelId,
          thinking: input.thinking,
          allowedPaths: input.allowedPaths,
        });
        return { ok: true, card };
      }
      if (input.action === "discard_todo") {
        const cardRef = requireNonEmpty(input.cardId, "cardId", "discard_todo");
        const resolved = resolveTodoCardRef(cardRef, input.projectId);
        const card = host.deps.taskCardService.discardTodoCard(resolved.id, input.reason);
        return { ok: true, card };
      }
      if (input.action === "start_todo") {
        const cardRef = requireNonEmpty(input.cardId, "cardId", "start_todo");
        const resolved = resolveTodoCardRef(cardRef, input.projectId);
        const res = await bridge.startTodoTaskCard({
          cardId: resolved.id,
          ...(input.roleId ? { roleId: input.roleId } : {}),
          ...(input.workerCode ? { workerCode: input.workerCode } : {}),
          ...(input.subAgentId ? { subAgentId: input.subAgentId } : {}),
          ...(input.isolationMode ? { isolationMode: input.isolationMode } : {}),
          ...(input.cliDriver ? { cliDriver: input.cliDriver } : {}),
          ...(input.modelId ? { modelId: input.modelId } : {}),
          ...(input.thinking ? { thinking: input.thinking } : {}),
          ...(input.allowedPaths?.length ? { allowedPaths: input.allowedPaths } : {}),
          ...(input.forceNewSlot === true ? { forceNewSlot: true } : {}),
        });
        return {
          ok: true,
          card: res.card,
          subAgentId: res.subAgent.id,
          workerCode: res.subAgent.code,
          cliDriver: res.subAgent.cliDriver,
          modelId: res.subAgent.modelId,
          thinking: res.subAgent.thinking,
          reusedExistingSlot: res.reusedExistingSlot,
        };
      }
      // action === "start_todos"
      const batchRes = await bridge.startTodoTaskCards({
        ...(input.cardIds?.length ? { cardIds: input.cardIds } : {}),
        ...(input.projectId ? { projectId: input.projectId } : {}),
        ...(input.forceNewSlot === true ? { forceNewSlot: true } : {}),
      });
      return {
        ok: batchRes.failed.length === 0,
        totalRequested: batchRes.totalRequested,
        startedCount: batchRes.started.length,
        failedCount: batchRes.failed.length,
        started: batchRes.started.map((s) => ({
          cardId: s.card.id,
          code: s.card.code,
          title: s.card.title,
          status: s.card.status,
          subAgentId: s.subAgent.id,
          workerCode: s.subAgent.code,
          reusedExistingSlot: s.reusedExistingSlot,
        })),
        failed: batchRes.failed,
      };
    },

    upsertPlan: async (input) => {
      const project = host.resolveTargetProject(input.projectId);
      const res = host.planService.upsertPlan({ ...input, projectId: project.id });
      return {
        ok: true,
        planId: res.plan.id,
        projectId: project.id,
        version: res.plan.version,
        plan: res.plan,
        steps: res.steps,
        readyStepCodes: res.steps.filter((s) => s.status === "ready").map((s) => s.stepCode),
        scopeOverlapWarnings: res.scopeOverlapWarnings,
      };
    },

    spawnSubAgent: async (input) => {
      const project = host.resolveTargetProject(input.projectId);
      const resolvedProfile = input.profileId
        ? resolveUnifiedRoleOrProfile(host.deps.repos, input.profileId)
        : null;
      if (input.profileId && !resolvedProfile) {
        throw new McpToolError("INVALID_PARAMS", `AgentProfile not found: ${input.profileId}`);
      }

      // Unified OrchestrationPolicy Pillar 1: Role whitelist, model override, read-only isolation & directory/domain boundary
      const boundaryCheck = policy.evaluateSpawnRoleAndDomain({
        project,
        roleId: input.roleId,
        explicitCliDriver: input.cliDriver,
        explicitModelId: input.modelId,
        explicitIsolationMode: input.isolationMode ?? resolvedProfile?.isolationMode ?? undefined,
        allowedPaths: input.allowedPaths,
        approvedDecisionId: input.approvedDecisionId,
        userConfirmedOverride: input.userConfirmedOverride,
      });
      const effectiveAllowedPaths = boundaryCheck.effectiveAllowedPaths;

      const gitReady = await isProjectGitReady(project.rootPath);
      const cliSupplyItems = host.deps.listCliSupply
        ? await host.deps
            .listCliSupply()
            .then((items) =>
              items.map((item) => ({
                id: item.id,
                installed: item.installed || host.deps.driverFactory.hasDriverOverride(item.id),
                defaultModelId: item.defaultModelId,
              })),
            )
            .catch(() => undefined)
        : undefined;
      const routingRoleId =
        boundaryCheck.softFallbackApplied && !input.roleId?.trim()
          ? (boundaryCheck.effectiveRoleId ?? undefined)
          : input.roleId;
      const routing = resolveWorkerSpawnRouting({
        repos: host.deps.repos,
        project,
        roleId: routingRoleId,
        profileId: input.profileId,
        explicitCliDriver: input.cliDriver ?? resolvedProfile?.provider ?? undefined,
        explicitModelId: input.modelId ?? resolvedProfile?.model ?? undefined,
        explicitThinking: input.thinking ?? resolvedProfile?.thinking ?? undefined,
        explicitIsolationMode: input.isolationMode ?? resolvedProfile?.isolationMode ?? undefined,
        explicitCode: input.code,
        taskTitle: input.taskTitle,
        allowedPaths: effectiveAllowedPaths,
        gitReady,
        cliSupply: cliSupplyItems,
        modelCooldownLedger: host.deps.modelCooldownLedger,
        allowUnselectedRole: boundaryCheck.overrideApproved,
      });

      const cliDriver = routing.cliDriver;
      try {
        host.deps.breaker.assertNotTripped(project.id, cliDriver);
      } catch (err) {
        throw new McpToolError(
          "BUDGET_EXCEEDED",
          err instanceof Error ? err.message : "Budget or circuit breaker tripped.",
          {
            hint: "Wait for user to resolve the pending budget decision card or release the breaker.",
          },
        );
      }
      const effectiveIso: IsolationMode = routing.isolationMode;
      if (effectiveIso === "worktree") {
        await host.lifecycleService.assertProjectGitReady(project);
      }

      let validatedModelId = routing.modelId;
      let validatedThinking = routing.thinking;
      if (!routing.role || input.modelId) {
        const model = await host.validateModelChoice(
          cliDriver,
          routing.modelId ?? undefined,
          routing.thinking ?? undefined,
        );
        validatedModelId = model.modelId ?? null;
        validatedThinking = model.thinking ?? null;
      } else if (routing.modelId) {
        try {
          const model = await host.validateModelChoice(
            cliDriver,
            routing.modelId,
            routing.thinking ?? undefined,
          );
          validatedModelId = model.modelId ?? routing.modelId;
          validatedThinking = model.thinking ?? routing.thinking;
        } catch {
          // Keep user-configured RoleProfile model target even if local CLI catalog is mocked/uninstalled
        }
      }

      // Unified OrchestrationPolicy Pillar 2: 4-Level Slot Reuse & Anti-Duplicate State Machine
      const allActiveProjectWorkers = host.deps.repos.subAgents
        .list({ projectId: project.id, includeArchived: false })
        .filter((w) => !w.archivedAt && w.status !== "ok" && w.status !== "discarded");
      const slotEval = policy.evaluateSlotReuse({
        project,
        activeWorkers: allActiveProjectWorkers,
        resolvedRoleId: routing.role?.id ?? resolvedProfile?.roleId ?? null,
        requestedCode: input.code,
        isolationMode: effectiveIso,
        cliDriver,
        modelId: validatedModelId,
        thinking: validatedThinking,
        explicitModelOverride: Boolean(input.cliDriver !== undefined || input.modelId?.trim()),
        bypassOrchestrator:
          input.bypassOrchestrator !== undefined
            ? Boolean(input.bypassOrchestrator)
            : Boolean(resolvedProfile?.bypassOrchestrator ?? routing.role?.bypassOrchestrator),
        agentRole: input.agentRole,
        dependsOn: input.dependsOn,
        handoffFromAgentIds: input.handoffFromAgentIds,
        forceNewSlot: input.forceNewSlot,
        onIdleSlotMatch: "auto_reuse",
        throwOnReject: true,
      });

      if (slotEval.action === "reuse_idle_slot" && slotEval.targetWorker) {
        const target = slotEval.targetWorker;
        const effectiveChecklist =
          input.checklist && input.checklist.length > 0
            ? input.checklist
            : [
                {
                  title: normalizeTaskIntentTitle(input.taskTitle, "Worker 任务"),
                  ...(input.taskSummary !== undefined ? { summary: input.taskSummary } : {}),
                },
              ];
        const explicitReuseCli = input.cliDriver ?? undefined;
        const explicitReuseModel = input.modelId?.trim()
          ? (validatedModelId ?? input.modelId.trim())
          : undefined;
        const explicitReuseThinking =
          input.thinking !== undefined
            ? (validatedThinking ?? input.thinking)
            : input.modelId?.trim() && validatedThinking !== null && validatedThinking !== routing.thinking
              ? validatedThinking
              : undefined;
        const sendRes = (await bridge.sendToSubAgent({
          subAgentId: target.id,
          projectId: project.id,
          instruction: input.specMd?.trim() || input.taskTitle.trim(),
          mode: "auto",
          freshSession: true,
          newRound: true,
          taskTitle: input.taskTitle,
          ...(input.taskSummary !== undefined ? { taskSummary: input.taskSummary } : {}),
          ...(input.specMd !== undefined ? { specMd: input.specMd } : {}),
          checklist: effectiveChecklist,
          ...(explicitReuseCli ? { cliDriver: explicitReuseCli } : {}),
          ...(explicitReuseModel ? { modelId: explicitReuseModel } : {}),
          ...(explicitReuseThinking ? { thinking: explicitReuseThinking } : {}),
          ...(effectiveAllowedPaths?.length ? { addAllowedPaths: effectiveAllowedPaths } : {}),
          ...(input.approvedDecisionId ? { approvedDecisionId: input.approvedDecisionId } : {}),
          ...(input.userConfirmedOverride === true ? { userConfirmedOverride: true } : {}),
          ...(input.existingTaskCardId ? { existingTaskCardId: input.existingTaskCardId } : {}),
          ...(input.autoStart !== undefined ? { autoStart: input.autoStart } : {}),
        })) as Record<string, unknown>;
        const refreshedSa = host.deps.repos.subAgents.getById(target.id) ?? target;
        return {
          ok: true,
          ...refreshedSa,
          subAgentId: refreshedSa.id,
          projectName: project.name,
          model: refreshedSa.modelId,
          reusedExistingSlot: true,
          slotDecision: slotEval.action,
          slotLevel: slotEval.level,
          ...(routing.role ? { routingDecision: routing.decision } : {}),
          taskCard: sendRes.taskCard ?? null,
          ...(slotEval.concurrencyHint
            ? {
                concurrencyHint: slotEval.concurrencyHint,
                existingActiveWorkers: slotEval.existingActiveWorkers.map((w) => ({
                  id: w.id,
                  code: w.code,
                  status: w.status,
                  isolationMode: w.isolationMode,
                  taskTitle: w.taskTitle,
                })),
              }
            : {}),
        };
      }

      // Unified OrchestrationPolicy Pillar 3: Global & Per-Model Concurrency Hard Gate (spawn path)
      policy.enforceConcurrencyGate({
        path: "spawn",
        projectId: project.id,
        modelId: validatedModelId,
        roleCode: routing.role?.code ?? null,
      });

      const finalRouting = {
        ...routing,
        modelId: validatedModelId,
        thinking: validatedThinking,
      };

      const sa = await host.lifecycleService.spawnSubAgent({
        ...input,
        projectId: project.id,
        ...(effectiveAllowedPaths !== undefined ? { allowedPaths: effectiveAllowedPaths } : {}),
        ...(input.code ? { code: input.code } : {}),
        isolationMode: effectiveIso,
        ...(input.handoffFromAgentIds ? { handoffFromAgentIds: input.handoffFromAgentIds } : {}),
        cliDriver,
        modelId: validatedModelId,
        thinking: validatedThinking,
        preResolvedRouting: finalRouting,
        ...(input.existingTaskCardId ? { existingTaskCardId: input.existingTaskCardId } : {}),
        joinGroup: featureFlags.v2Orchestration ? input.joinGroup : undefined,
        autoStart: input.autoStart ?? true,
      });

      const concurrencyHint = slotEval.concurrencyHint;
      const spawnedCard = host.deps.repos.taskCards.findActiveBySubAgent(sa.id);

      return {
        ok: true,
        ...sa,
        subAgentId: sa.id,
        projectName: project.name,
        model: sa.modelId,
        reusedExistingSlot: false,
        slotDecision: slotEval.action,
        slotLevel: slotEval.level,
        ...(boundaryCheck.autoScopedFromRole ? { autoScopedFromRole: true } : {}),
        ...(routing.role ? { routingDecision: routing.decision } : {}),
        taskCard: spawnedCard
          ? {
              id: spawnedCard.id,
              code: spawnedCard.code,
              status: spawnedCard.status,
              kind: spawnedCard.kind,
            }
          : null,
        ...(concurrencyHint
          ? {
              concurrencyHint,
              existingActiveWorkers: slotEval.existingActiveWorkers.map((w) => ({
                id: w.id,
                code: w.code,
                status: w.status,
                isolationMode: w.isolationMode,
                taskTitle: w.taskTitle,
              })),
            }
          : {}),
      };
    },

    fanoutArena: async (input) =>
      host.arenaService.fanout({
        ...input,
        projectId: host.resolveTargetProject(input.projectId).id,
        autoStart: true,
      }),

    manageArena: async (input) => {
      if (input.action === "fanout") {
        if (!input.projectId || !input.title || !input.specMd || !input.cliDrivers?.length) {
          throw new McpToolError(
            "INVALID_PARAMS",
            "action='fanout' requires projectId, title, specMd, and cliDrivers (2~4).",
          );
        }
        const res = await host.arenaService.fanout({
          projectId: host.resolveTargetProject(input.projectId).id,
          title: input.title,
          taskSummary: input.taskSummary,
          specMd: input.specMd,
          cliDrivers: input.cliDrivers,
          thinking: input.thinking,
          dependsOn: input.dependsOn,
          allowedPaths: input.allowedPaths,
          verifyCmd: input.verifyCmd,
          autoStart: true,
        });
        return { ok: true, arenaId: res.arena.id, arena: res.arena, candidates: res.candidates };
      }
      const arenaId = requireNonEmpty(input.arenaId, "arenaId", input.action);
      if (input.action === "compare") {
        return { ok: true, ...(await host.arenaService.compare(arenaId)) };
      }
      if (input.action === "pick_winner") {
        const winner = host.resolveTargetWorker(
          requireNonEmpty(input.winnerSubAgentId, "winnerSubAgentId", "pick_winner"),
          input.projectId,
        ).subAgent;
        const res = await host.arenaService.pickWinner({
          arenaId,
          winnerSubAgentId: winner.id,
          autoDiscardOthers: input.autoDiscardOthers,
        });
        return { ok: res.mergeResult.merged, ...res };
      }
      return { ok: true, ...(await host.arenaService.cancel(arenaId)) };
    },

    sendToSubAgent: async (input) => {
      const { subAgent: sa } = host.resolveTargetWorker(input.subAgentId, input.projectId);
      try {
        host.assertSubAgentRunnable(sa);
      } catch (err) {
        throw new McpToolError(
          "INVALID_WORKER_STATE",
          err instanceof Error ? err.message : `Worker ${sa.code} is not runnable (status=${sa.status}).`,
          {
            hint: `Archived/terminal workers cannot be cold-woken. Call anna_spawn_worker with handoffFromAgentIds: ["${sa.id}"] to spawn a fresh Worker with concise handoffSummaryMd.`,
            details: {
              subAgentId: sa.id,
              code: sa.code,
              status: sa.status,
              recommendedTool: "anna_spawn_worker",
              handoffFromAgentIds: [sa.id],
            },
          },
        );
      }

      const previousStatus = sa.status;
      const freshSession = input.freshSession === true;
      const explicitNewRound = input.newRound === true;
      const isNewRound =
        !host.deps.repos.taskCards.findActiveBySubAgent(sa.id) ||
        freshSession ||
        explicitNewRound;
      const convKey = conversationKeyFor("sub_agent", sa.projectId, sa.id);

      const requestedCli = input.cliDriver ?? undefined;
      const requestedModelId = input.modelId?.trim() || undefined;
      const requestedThinking = input.thinking ?? undefined;
      const targetCli: CliDriverId = requestedCli ?? sa.cliDriver;
      const cliChanged = targetCli !== sa.cliDriver;
      let nextModelId: string | null = cliChanged ? null : (sa.modelId ?? null);
      let nextThinking: ThinkingLevel | null = sa.thinking ?? null;

      if (cliChanged) {
        try {
          host.deps.breaker.assertNotTripped(sa.projectId, targetCli);
        } catch (err) {
          throw new McpToolError(
            "BUDGET_EXCEEDED",
            err instanceof Error ? err.message : "Budget or circuit breaker tripped.",
            {
              hint: "Wait for user to resolve the pending budget decision card or release the breaker.",
            },
          );
        }
        await host.deps.driverFactory.resolveDriver(targetCli);
      }

      if (requestedModelId !== undefined || requestedThinking !== undefined) {
        const validated = await host.validateModelChoice(
          targetCli,
          requestedModelId,
          requestedThinking,
        );
        if (requestedModelId !== undefined) {
          nextModelId = validated.modelId ?? requestedModelId;
        }
        if (validated.thinking !== undefined) {
          nextThinking = validated.thinking;
        }
      }

      const modelConfigChanged =
        cliChanged ||
        nextModelId !== (sa.modelId ?? null) ||
        nextThinking !== (sa.thinking ?? null);

      if (
        modelConfigChanged &&
        (!(FRESH_SESSION_WORKER_STATUSES as readonly string[]).includes(sa.status) ||
          host.isConversationBusy(convKey) ||
          host.hasLiveSubAgentTurn(sa.id))
      ) {
        throw new McpToolError(
          "INVALID_WORKER_STATE",
          `Overriding cliDriver/modelId/thinking requires an idle Worker (waiting / review / failed); ${sa.code} is "${sa.status}".`,
          {
            hint: "Wait for the Worker to finish or pause/stop the active turn before changing its CLI, model, or thinking level.",
            details: {
              subAgentId: sa.id,
              code: sa.code,
              status: sa.status,
              requestedCli: targetCli,
              requestedModelId: nextModelId,
              requestedThinking: nextThinking,
            },
          },
        );
      }

      const projForPolicy = host.deps.repos.projects.getById(sa.projectId);
      if (projForPolicy && input.addAllowedPaths?.length) {
        // Unified OrchestrationPolicy Pillar 1 (send path): validate addAllowedPaths against Worker's role domain
        policy.evaluateSendDomainBoundary({
          project: projForPolicy,
          subAgent: sa,
          addAllowedPaths: input.addAllowedPaths,
          approvedDecisionId: input.approvedDecisionId,
          userConfirmedOverride: input.userConfirmedOverride,
        });
      }

      // Unified OrchestrationPolicy Pillar 3 (send_wake path): enforce global & per-model concurrency limits
      // before waking an idle Worker (running/queued/provisioning workers bypass so steer/queue is never blocked)
      const effectiveWakeModelId =
        (modelConfigChanged ? nextModelId : sa.modelId) ??
        (!cliChanged || projForPolicy?.orchestratorCli === targetCli
          ? (projForPolicy?.modelConfig?.modelId ?? projForPolicy?.modelConfig?.model ?? null)
          : null);
      policy.enforceConcurrencyGate({
        path: "send_wake",
        projectId: sa.projectId,
        subAgentId: sa.id,
        workerCode: sa.code,
        modelId: effectiveWakeModelId,
        targetCurrentStatus: sa.status,
      });

      if (freshSession && !(FRESH_SESSION_WORKER_STATUSES as readonly string[]).includes(sa.status)) {
        throw new McpToolError(
          "INVALID_WORKER_STATE",
          `freshSession requires an idle Worker (waiting / review / failed); ${sa.code} is "${sa.status}".`,
          {
            hint:
              sa.status === "running"
                ? "Worker is busy: queue a related follow-up with freshSession=false, or wait until it is idle. Spawn a parallel slot only for genuine parallelism."
                : "Resume / retry the Worker first, or spawn a new one if the project has no idle slot of this type.",
            details: { subAgentId: sa.id, code: sa.code, status: sa.status },
          },
        );
      }

      const incomingChecklist = buildChecklistFromStrings(input.checklist);
      if ((!hasActiveUnfinishedChecklist(sa.checklist) || explicitNewRound) && incomingChecklist.length === 0) {
        throw new McpToolError(
          "INVALID_PARAMS",
          `Worker ${sa.code} 当前没有任何未归档且未完成的活跃 checklist 条目${freshSession ? "（本次为 freshSession 重置会话）" : explicitNewRound ? "（本次为 newRound 开启新轮次）" : ""}，禁止空清单派单。请传入非空的 \`checklist\` 数组，并为每项写清简洁标题 \`title\` 与人类可读需求说明 \`summary\`（≤100字）。`,
          {
            hint: 'Pass a non-empty `checklist` array with `{ title, summary }` entries (e.g. `checklist: [{ title: "简洁交付标题", summary: "人类可读的需求说明（≤100字）" }]`). Omitting `checklist` is only allowed when the Worker already has at least one unarchived unfinished (status !== "done") checklist item (e.g. steer / rework / in-round follow-up).',
            details: {
              subAgentId: sa.id,
              code: sa.code,
              status: sa.status,
              freshSession,
              activeUnfinishedChecklistCount: 0,
            },
          },
        );
      }

      host.deps.networkRecovery?.cancelSession(convKey);

      let freshSessionResult:
        | Awaited<ReturnType<LifecycleService["resetWorkerForFreshSession"]>>
        | undefined;
      if (freshSession) {
        freshSessionResult = await host.lifecycleService.resetWorkerForFreshSession(sa.id);
        if (freshSessionResult.worktreeAlignment === "aligned") {
          await host.deps.diffService.refreshAndBroadcast(sa.id).catch(() => {});
        }
      }

      if (freshSession || modelConfigChanged) {
        await host.deps.driverFactory.evictWarmSession(`sub_agent:${sa.id}`).catch(() => {});
      }

      if (modelConfigChanged) {
        const nowTs = Date.now();
        const clearFailedOnCliSwitch = cliChanged && sa.status === "failed";
        const patchedRuntime = host.deps.repos.subAgents.update(sa.id, {
          cliDriver: targetCli,
          modelId: nextModelId,
          thinking: nextThinking,
          ...(cliChanged
            ? {
                externalSid: null,
                externalSidCli: null,
                contextTokens: null,
                contextWindow: null,
                pendingCliHandoff: freshSession
                  ? null
                  : {
                      fromCli: sa.cliDriver,
                      fromModelId: sa.modelId ?? null,
                      fromThinking: sa.thinking ?? null,
                      toCli: targetCli,
                      toModelId: nextModelId,
                      toThinking: nextThinking,
                      switchedAt: nowTs,
                      switchedAtSeqId: host.deps.journal.getLatestSeqId(),
                      lastFailedPrompt: sa.lastFailedPrompt ?? sa.pendingCliHandoff?.lastFailedPrompt ?? null,
                    },
              }
            : freshSession
              ? { pendingCliHandoff: null }
              : {}),
          ...(clearFailedOnCliSwitch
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
        });
        if (patchedRuntime) {
          emitSubAgentUpdated(patchedRuntime);
        }
      }

      const firstTitle = firstChecklistTitle(input.checklist);
      if (isNewRound) {
        const curSa = host.deps.repos.subAgents.getById(sa.id) ?? sa;
        if ((curSa.isolationMode ?? "worktree") === "direct") {
          const proj = host.deps.repos.projects.getById(curSa.projectId);
          if (proj && existsSync(proj.rootPath)) {
            let headCommit: string | null = null;
            try {
              headCommit = await getHeadCommit(proj.rootPath);
            } catch {
              headCommit = null;
            }
            const refreshedBackup = createDirectBackup({
              annaHome: host.deps.paths.annaHome,
              subAgentId: curSa.id,
              projectRoot: proj.rootPath,
              allowedPaths: curSa.allowedPaths,
              headCommit,
            });
            host.deps.repos.subAgents.setDirectBackupPath(curSa.id, refreshedBackup.backupDir);
          }
        }
        const archivedPrior =
          freshSession || explicitNewRound
            ? archiveAllChecklistItems(curSa.checklist ?? [])
            : { items: curSa.checklist ?? [], changed: false, archivedCount: 0 };
        const nextTaskTitle = input.taskTitle?.trim()
          ? normalizeTaskIntentTitle(input.taskTitle, curSa.taskTitle)
          : firstTitle?.trim()
            ? normalizeTaskIntentTitle(firstTitle, curSa.taskTitle)
            : curSa.taskTitle;
        const refreshed = host.deps.repos.subAgents.update(sa.id, {
          taskTitle: nextTaskTitle,
          taskSummary:
            input.taskSummary !== undefined
              ? (normalizeCardSummary(input.taskSummary, MAX_CARD_SUMMARY_LENGTH) ?? null)
              : null,
          taskSpecMd: input.specMd?.trim() || input.instruction.trim(),
          handoffSummaryMd: null,
          verifyPassed: null,
          ...(archivedPrior.changed ? { checklist: archivedPrior.items } : {}),
        });
        if (refreshed) {
          emitSubAgentUpdated(refreshed);
        }
      }

      let updatedAllowedPaths: string[] | undefined;
      if (input.addAllowedPaths?.length) {
        const seen = new Set(sa.allowedPaths.map((p) => normalizeScopePattern(p)));
        const merged = [...sa.allowedPaths];
        for (const rawPath of input.addAllowedPaths) {
          const trimmed = rawPath.trim();
          const normalized = trimmed ? normalizeScopePattern(trimmed) : "";
          if (normalized && !seen.has(normalized)) {
            seen.add(normalized);
            merged.push(trimmed);
          }
        }
        const updated = host.deps.repos.subAgents.update(sa.id, { allowedPaths: merged });
        if (updated) {
          updatedAllowedPaths = updated.allowedPaths;
          emitSubAgentUpdated(updated);
          await host.deps.diffService.refreshAndBroadcast(sa.id).catch(() => {});
        }
      }

      const projForCard = host.deps.repos.projects.getById(sa.projectId);
      const latestForNewRound = host.deps.repos.subAgents.getById(sa.id) ?? sa;
      let capturedCardBaseCommit: string | null | undefined;
      if (
        (isNewRound || !host.deps.taskCardService?.findActiveCardIdBySubAgent(sa.id)) &&
        (latestForNewRound.isolationMode ?? "worktree") === "worktree" &&
        latestForNewRound.worktreePath &&
        existsSync(latestForNewRound.worktreePath)
      ) {
        try {
          capturedCardBaseCommit = await getHeadCommit(latestForNewRound.worktreePath);
        } catch {
          capturedCardBaseCommit = latestForNewRound.headCommit ?? latestForNewRound.baseCommit;
        }
      }
      const cardDispatchOpts = (subAgent: SubAgentDTO) => ({
        project: projForCard!,
        subAgent,
        titleHint: input.taskTitle?.trim() || firstTitle,
        goalSummary:
          input.taskSummary !== undefined
            ? (normalizeCardSummary(input.taskSummary, MAX_CARD_SUMMARY_LENGTH) ?? null)
            : undefined,
        freshSession,
        newRound: explicitNewRound,
        ...(capturedCardBaseCommit ? { cardBaseCommit: capturedCardBaseCommit } : {}),
        ...(input.existingTaskCardId ? { existingTaskCardId: input.existingTaskCardId } : {}),
      });

      let dispatchedCard =
        projForCard && host.deps.taskCardService && isNewRound && !latestForNewRound.activeReleaseId
          ? host.deps.taskCardService.onWorkerDispatched(cardDispatchOpts(latestForNewRound))
          : null;

      let updatedChecklist: unknown;
      const latestBeforeChk = host.deps.repos.subAgents.getById(sa.id) ?? sa;
      const reviewIds =
        !isNewRound && (input.mode === "rework" || sa.status === "review")
          ? (latestBeforeChk.checklist ?? [])
              .filter((c) => !c.archived && c.status === "review")
              .map((c) => c.id)
          : [];
      if (reviewIds.length > 0 || input.checklist?.length) {
        updatedChecklist = host.lifecycleService.updateSubAgentChecklist({
          subAgentId: sa.id,
          actor: "anna",
          ...(reviewIds.length > 0
            ? { updates: reviewIds.map((id) => ({ id, status: "running" as const })) }
            : {}),
          ...(input.checklist?.length
            ? {
                add: input.checklist.map((e) =>
                  typeof e === "string"
                    ? { title: e, status: "pending" as const }
                    : {
                        title: e.title,
                        ...(e.summary !== undefined ? { summary: e.summary } : {}),
                        status: "pending" as const,
                      },
                ),
              }
            : {}),
        }).checklist;
      }

      if (input.instruction.trim()) {
        host.persistCaptainSubAgentMessage({
          projectId: sa.projectId,
          subAgentId: sa.id,
          contentMd: input.instruction,
          subtag: freshSession
            ? "新任务（清零上下文）"
            : explicitNewRound
              ? "新轮次派单"
              : input.mode === "rework"
                ? "验收打回返工"
                : "续派指令",
        });
      }

      const latestSaForCard = host.deps.repos.subAgents.getById(sa.id) ?? sa;
      if (projForCard && host.deps.taskCardService && !latestSaForCard.activeReleaseId) {
        dispatchedCard = dispatchedCard
          ? (host.deps.taskCardService.onChecklistUpdated({
              project: projForCard,
              subAgent: latestSaForCard,
              callerIsOrchestrator: false,
            }) ?? dispatchedCard)
          : host.deps.taskCardService.onWorkerDispatched(cardDispatchOpts(latestSaForCard));
      }

      const effectivePrompt = isNewRound
        ? buildWorkerRoundDispatchPrompt({
            cardCode: dispatchedCard?.code ?? null,
            taskTitle: latestSaForCard.taskTitle,
            goalSummary: latestSaForCard.taskSummary,
            specMd: input.specMd ?? null,
            checklist: latestSaForCard.checklist ?? [],
            allowedPaths: latestSaForCard.allowedPaths,
            instruction: input.instruction,
          })
        : input.instruction;
      const taskCardSummary = dispatchedCard
        ? {
            id: dispatchedCard.id,
            code: dispatchedCard.code,
            status: dispatchedCard.status,
            fromCardId: dispatchedCard.fromCardId,
          }
        : null;
      const sharedRes = {
        ok: true,
        subAgentId: sa.id,
        projectId: sa.projectId,
        code: sa.code,
        cliDriver: latestSaForCard.cliDriver,
        modelId: latestSaForCard.modelId,
        thinking: latestSaForCard.thinking,
        previousStatus,
        currentStatus: "running",
        dispatched: true,
        taskCard: taskCardSummary,
        ...(updatedAllowedPaths ? { allowedPaths: updatedAllowedPaths } : {}),
        ...(updatedChecklist ? { checklist: updatedChecklist } : {}),
      };

      // Follow-up / steer / rework on the SAME round: mirror the newest instruction onto the active
      // `C-xxx` card's `liveSummary` (broadcast `taskCard.updated`). Runs after the turn start so the
      // `running` status mirror cannot clear it again.
      const syncInstructionSummary = () => {
        if (isNewRound || !projForCard || !host.deps.taskCardService) return;
        const latest = host.deps.repos.subAgents.getById(sa.id) ?? sa;
        try {
          host.deps.taskCardService.onWorkerInstructionSent({
            project: projForCard,
            subAgent: latest,
            instruction: input.instruction,
            mode: input.mode === "steer" || input.mode === "rework" ? input.mode : "queue",
          });
        } catch {
          // Non-critical UI mirror; never fail the dispatch over it.
        }
      };

      if (sa.status === "running" && host.isConversationBusy(convKey)) {
        const deliveryMode: ChatDeliveryMode = input.mode === "steer" ? "steer" : "queue";
        const workerSettling = host.isTurnSettling?.(convKey) ?? false;
        const effectiveDeliveryMode: ChatDeliveryMode =
          deliveryMode === "steer" && workerSettling ? "queue" : deliveryMode;
        const queued = host.enqueueChat(
          {
            conversationKey: convKey,
            channel: "sub_agent",
            projectId: sa.projectId,
            subAgentId: sa.id,
          },
          {
            text: effectivePrompt,
            attachments: [],
            mode: effectiveDeliveryMode,
            routedFrom: "anna_console_direct",
            ...(deliveryMode === "steer" && workerSettling ? { prioritize: true } : {}),
          },
        );
        if (effectiveDeliveryMode === "steer") {
          host.steerConversation(convKey);
        }
        syncInstructionSummary();
        return {
          ...sharedRes,
          delivery: effectiveDeliveryMode === "steer" ? "steered" : "queued",
          queuedId: queued.id,
        };
      }

      if (input.autoStart === false) {
        const queuedSa = host.deps.repos.subAgents.update(sa.id, { status: "queued" });
        if (queuedSa) emitSubAgentUpdated(queuedSa);
        return {
          ...sharedRes,
          currentStatus: "queued",
          delivery: "deferred",
          ...(freshSessionResult
            ? {
                freshSession: {
                  sessionReset: true,
                  archivedChecklistCount: freshSessionResult.archivedChecklistCount,
                  worktreeAlignment: freshSessionResult.worktreeAlignment,
                  ...(freshSessionResult.alignedTo ? { alignedTo: freshSessionResult.alignedTo } : {}),
                },
              }
            : {}),
        };
      }

      const turnId = await host.runSubAgentTurn({
        subAgentId: sa.id,
        prompt: effectivePrompt,
        ...(freshSession ? { freshSession: true } : {}),
      });
      syncInstructionSummary();
      return {
        ...sharedRes,
        delivery: freshSession ? "fresh_session_turn" : "resumed_turn",
        turnId,
        ...(freshSessionResult
          ? {
              freshSession: {
                sessionReset: true,
                archivedChecklistCount: freshSessionResult.archivedChecklistCount,
                worktreeAlignment: freshSessionResult.worktreeAlignment,
                ...(freshSessionResult.alignedTo ? { alignedTo: freshSessionResult.alignedTo } : {}),
              },
            }
          : {}),
      };
    },

    controlWorker: async (input) => {
      const { subAgent: sa } = host.resolveTargetWorker(input.subAgentId, input.projectId);
      if (input.action === "archive") {
        const res = await host.lifecycleService.archiveSubAgent(sa.id, {
          reason: input.reason ?? "manual_archive",
        });
        return {
          ok: true,
          subAgentId: sa.id,
          code: sa.code,
          action: "archive",
          status: res.subAgent.status,
          worktreeRemoved: res.worktreeRemoved,
          archivedAt: res.subAgent.archivedAt,
          subAgent: res.subAgent,
        };
      }
      if (input.action === "pause" || input.action === "resume" || input.action === "kill") {
        if (sa.merged || sa.archivedAt != null || TERMINAL_STATUSES.has(sa.status)) {
          throw new McpToolError(
            "INVALID_WORKER_STATE",
            input.action === "resume"
              ? `Cannot resume archived/terminal worker ${sa.code} (${sa.id}, status="${sa.status}"). Call anna_spawn_worker with handoffFromAgentIds: ["${sa.id}"] instead.`
              : `Cannot ${input.action} worker ${sa.code} in terminal state "${sa.status}".`,
            input.action === "resume"
              ? {
                  hint: `Call anna_spawn_worker with handoffFromAgentIds: ["${sa.id}"] to continue from its handoffSummaryMd.`,
                  details: {
                    subAgentId: sa.id,
                    code: sa.code,
                    status: sa.status,
                    recommendedTool: "anna_spawn_worker",
                    handoffFromAgentIds: [sa.id],
                  },
                }
              : undefined,
          );
        }
        const res = await host.lifecycleService.controlSubAgent({
          subAgentId: sa.id,
          action: input.action,
        });
        return {
          ok: true,
          subAgentId: sa.id,
          code: sa.code,
          action: input.action,
          status: res.subAgent.status,
        };
      }
      if (input.action === "retry") {
        if (sa.merged) {
          throw new McpToolError(
            "INVALID_WORKER_STATE",
            `Cannot retry already merged worker ${sa.code}.`,
          );
        }
        const res = await host.lifecycleService.retrySubAgent({
          subAgentId: sa.id,
          extraHint: input.reason,
          switchCliDriver: input.targetCliDriver,
          autoStart: true,
        });
        return {
          ok: true,
          subAgentId: sa.id,
          code: sa.code,
          action: "retry",
          status: res.status,
        };
      }
      if (input.action === "fork") {
        const forked = await host.lifecycleService.forkSubAgent({
          sourceSubAgentId: sa.id,
          targetCliDriver: input.targetCliDriver,
          directionPrompt: input.directionPrompt ?? input.reason,
          autoStart: true,
        });
        const updatedSource = host.deps.repos.subAgents.getById(sa.id) ?? sa;
        return {
          ok: true,
          subAgentId: sa.id,
          code: sa.code,
          action: "fork",
          status: updatedSource.status,
          forkedSubAgentId: forked.id,
          forkedCode: forked.code,
          forkedBranch: forked.branch,
        };
      }
      if ((sa.isolationMode ?? "worktree") !== "direct") {
        throw new McpToolError(
          "INVALID_WORKER_STATE",
          `Worker ${sa.code} is in '${sa.isolationMode ?? "worktree"}' mode; rollback_direct is only valid for 'direct' mode.`,
        );
      }
      const rb = await host.lifecycleService.rollbackDirectSubAgent(sa.id);
      return {
        ok: true,
        subAgentId: sa.id,
        code: sa.code,
        action: "rollback_direct",
        status: "discarded",
        restoredCount: rb.restoredCount,
        removedNewCount: rb.removedNewCount,
      };
    },

    inspectWorker: async (input) => host.inspectWorker(input),

    discardSubAgent: async (input) => {
      const { subAgent: sa } = host.resolveTargetWorker(input.subAgentId, input.projectId);
      if (sa.merged || sa.status === "ok") {
        throw new McpToolError(
          "INVALID_WORKER_STATE",
          `Cannot discard already completed/merged worker ${sa.code} (status=${sa.status}).`,
        );
      }
      const res = await host.lifecycleService.discardSubAgent({
        subAgentId: sa.id,
        deleteBranch: input.deleteBranch,
        reason: input.reason,
      });
      return {
        ok: true,
        discarded: true,
        subAgentId: sa.id,
        code: sa.code,
        status: res.subAgent.status,
        worktreeRemoved: res.subAgent.status === "discarded",
        subAgent: res.subAgent,
      };
    },

    updateProjectMemory: async (input) => {
      const project = host.resolveTargetProject(input.projectId);
      if ((input.action ?? "upsert") === "delete") {
        const memoryId = requireNonEmpty(input.memoryId, "memoryId", "delete");
        return {
          ok: true,
          projectId: project.id,
          memoryId,
          deleted: host.deps.repos.memory.deactivateProject(project.id, memoryId),
        };
      }
      const content = requireNonEmpty(input.content, "content", "upsert");
      return host.deps.sqlite.transaction(() => {
        const updated = input.memoryId
          ? host.deps.repos.memory.updateProject({
              projectId: project.id,
              id: input.memoryId,
              title: input.title,
              content,
            })
          : null;
        const version = host.deps.repos.projects.incrementMemoryVersion(project.id);
        const item =
          updated ??
          host.deps.repos.memory.addProject({
            projectId: project.id,
            versionAdded: version,
            category: input.category ?? "verified_fact",
            title: input.title ?? null,
            content,
            decidedBy: "ANNA",
          });
        host.deps.journal.append({
          type: "memory.projectUpdated",
          projectId: project.id,
          payload: { projectId: project.id, version, item },
        });
        return { ok: true, projectId: project.id, memoryId: item.id, version, item };
      });
    },

    triggerMerge: async (input) => {
      const { subAgent: sa } = host.resolveTargetWorker(input.subAgentId, input.projectId);
      const isolationMode = sa.isolationMode ?? "worktree";
      if (isolationMode !== "worktree") {
        throw new McpToolError(
          "WORKTREE_REQUIRED",
          `Worker ${sa.code} runs in '${isolationMode}' mode and has no Git worktree branch to merge.`,
          {
            hint: "Use anna_update_checklist (mark items 'done') to complete, or anna_control_worker(action='rollback_direct') to revert.",
          },
        );
      }
      if (!sa.merged && ["running", "provisioning", "discarded", "archived"].includes(sa.status)) {
        throw new McpToolError(
          "INVALID_WORKER_STATE",
          `Cannot merge worker ${sa.code} while in status "${sa.status}". Wait until it reaches "review" (or "waiting").`,
        );
      }
      const mergeProject = host.deps.repos.projects.getById(sa.projectId);
      const mergeAuth = mergeProject
        ? policy.evaluateMergePolicy({
            project: mergeProject,
            subAgent: sa,
            caller: "mcp",
            userConfirmed: input.userConfirmed,
            approvedDecisionId: input.approvedDecisionId,
            confirmationNote: input.confirmationNote,
          })
        : null;
      const res = await host.lifecycleService.triggerMerge(sa.id, {
        skipVerify: input.skipVerify,
        commitMessage: input.commitMessage,
        lockTimeoutMs: input.lockTimeoutMs,
        keepWarm: input.keepWarm,
        postMerge: input.postMerge,
        archive: input.archive,
      });
      if (!res.merged) {
        const errorCode =
          res.failedStep === 2
            ? "MERGE_CONFLICT"
            : res.failedStep === 3
              ? "VERIFY_FAILED"
              : "INVALID_WORKER_STATE";
        return {
          ok: false,
          errorCode,
          merged: false,
          failedStep: res.failedStep,
          failedStage: res.failedStage,
          ...(res.conflictFiles ? { conflictFiles: res.conflictFiles } : {}),
          ...(res.outputTail ? { outputTail: res.outputTail } : {}),
          ...(res.errorDetail ? { errorDetail: res.errorDetail } : {}),
          hint:
            errorCode === "MERGE_CONFLICT"
              ? "Call anna_send_to_worker to instruct the Worker to rebase onto main, resolve conflicts, and resubmit."
              : errorCode === "VERIFY_FAILED"
                ? "Call anna_send_to_worker with the verification failure output to fix and resubmit."
                : undefined,
        };
      }
      const settledCard = host.deps.repos.taskCards.findLatestBySubAgent(sa.id);
      const orchestration = normalizeOrchestrationSettings(
        host.deps.repos.settings.getFullSettings().orchestrationSettings,
      );
      return {
        ok: true,
        merged: true,
        commitSha: res.mergedCommit,
        mergedCommit: res.mergedCommit,
        keptWarm: Boolean(res.keptWarm),
        releaseMode: orchestration.releaseMode,
        mergePolicy: orchestration.mergePolicy,
        ...(mergeAuth ? { mergeAuthorization: mergeAuth.source } : {}),
        settledTaskCard: settledCard
          ? {
              id: settledCard.id,
              code: settledCard.code,
              status: settledCard.status,
              mergedCommit: settledCard.mergedCommit,
              affectedChannels: settledCard.affectedChannels,
            }
          : null,
        projectUnreleasedCardsCount: host.deps.repos.taskCards.countByProjectAndStatus(
          sa.projectId,
          ["merged_unreleased"],
        ),
        ...(res.workerStatus ? { workerStatus: res.workerStatus } : {}),
        ...(res.unlockedStepCodes ? { unlockedStepCodes: res.unlockedStepCodes } : {}),
      };
    },

    readSubAgentContext: async ({ subAgentId, includeUpstreamDiffSummary }) => {
      const sa = host.deps.repos.subAgents.getById(subAgentId);
      if (!sa) {
        throw new McpToolError("WORKER_NOT_FOUND", `Sub-agent not found: ${subAgentId}`);
      }
      const project = host.deps.repos.projects.getById(sa.projectId)!;
      const upstream = includeUpstreamDiffSummary
        ? host.deps.repos.subAgents
            .resolveManyByIdsOrCodes(project.id, [
              ...(sa.dependsOn ?? []),
              ...(sa.handoffFromIds ?? []),
            ])
            .map((a) => ({
              code: a.code,
              status: a.status,
              handoffSummaryMd: a.handoffSummaryMd,
              diffAdd: a.diffAdd,
              diffDel: a.diffDel,
            }))
        : [];
      const activeCard = host.deps.repos.taskCards.findActiveBySubAgent(sa.id);
      return {
        project: {
          id: project.id,
          name: project.name,
          memoryVersion: project.memoryVersion,
          workerSystemPrompt: project.systemPrompt,
        },
        activeTaskCard: activeCard
          ? {
              id: activeCard.id,
              code: activeCard.code,
              title: activeCard.title,
              goalSummary: activeCard.goalSummary,
              status: activeCard.status,
              items: activeCard.items,
            }
          : null,
        subAgent: {
          id: sa.id,
          code: sa.code,
          branch: sa.branch,
          portOffset: sa.portOffset,
          allowedPaths: sa.allowedPaths,
          taskTitle: sa.taskTitle,
          taskSpecMd: sa.taskSpecMd,
          checklist: sa.checklist ?? [],
        },
        checklist: sa.checklist ?? [],
        globalRedlines: host.deps.repos.memory
          .listGlobalActive()
          .filter((m) => m.category === "redline"),
        projectMemory: [],
        repoDocsGuide:
          "数据库记忆仅属 ANNA 全局总控；项目红线、当前生效架构决策与高频避坑经验请按需查阅仓库根目录 AGENTS.md，以及路由到的 docs/DECISIONS.md、docs/LESSONS.md。",
        upstreamHandoffs: upstream,
      };
    },

    postSubAgentUpdate: async ({ subAgentId, summary, phase }) => {
      const sa = host.deps.repos.subAgents.getById(subAgentId);
      if (!sa) {
        throw new McpToolError("WORKER_NOT_FOUND", `Sub-agent not found: ${subAgentId}`);
      }
      host.deps.stallDetector.touchHeartbeat(sa.id);
      const log = {
        ts: new Date().toTimeString().slice(0, 8),
        tag: "mcp" as const,
        msg: `[${phase ?? "update"}] ${summary}`,
      };
      host.deps.ptyHub.appendStructuredLog(subAgentId, log);
      host.deps.coalescer.pushSubAgentLog(subAgentId, log, sa.projectId);

      const now = Date.now();
      let publishedToFeed = false;
      if (now - (host.lastPostUpdateAt.get(subAgentId) ?? 0) >= 15_000) {
        host.lastPostUpdateAt.set(subAgentId, now);
        publishedToFeed = true;
        host.deps.sqlite.transaction(() => {
          const msg = host.deps.repos.messages.create({
            seqId: host.deps.journal.getLatestSeqId() + 1,
            channel: "sub_agent",
            projectId: sa.projectId,
            subAgentId: sa.id,
            senderKind: "worker",
            senderName: sa.code,
            subtag: phase ?? "进度同步",
            contentMd: summary,
          });
          const ev = host.deps.journal.append({
            type: "chat.message",
            projectId: sa.projectId,
            subAgentId: sa.id,
            payload: { message: msg },
          });
          host.deps.sqlite.db.query("UPDATE messages SET seq_id = ? WHERE id = ?").run(ev.seqId, msg.id);
        });
      }

      const proj = host.deps.repos.projects.getById(sa.projectId);
      if (sa.activeReleaseId && host.deps.releaseService) {
        host.deps.releaseService.onReleaseAgentProgress(sa.activeReleaseId, summary);
      } else if (proj && host.deps.taskCardService) {
        host.deps.taskCardService.onWorkerProgressUpdate({
          project: proj,
          subAgent: sa,
          phase: phase ?? null,
          summary,
        });
      }
      if (phase === "blocked") {
        host.notifyAnnaOfWorkerEvent({ subAgentId: sa.id, kind: "blocked", summaryMd: summary });
      }
      return { ok: true, publishedToProjectFeed: publishedToFeed };
    },

    askDecision: async (input) => {
      const project = host.resolveTargetProject(input.projectId);
      const resolvedSubAgentId = input.subAgentId
        ? host.resolveTargetWorker(input.subAgentId, project.id).subAgent.id
        : null;
      if (resolvedSubAgentId) {
        host.deps.stallDetector.touchHeartbeat(resolvedSubAgentId);
      }
      if (resolvedSubAgentId && host.deps.taskCardService) {
        const sa = host.deps.repos.subAgents.getById(resolvedSubAgentId);
        if (sa) {
          host.deps.taskCardService.onWorkerStatusMirror({
            project,
            subAgent: sa,
            status: "blocked",
            livePhase: "blocked",
            liveSummary: input.title,
          });
        }
      }
      let effectiveTrustFingerprint = input.trustFingerprint ?? null;
      let effectiveOptions = input.options;
      if (input.approveTeamMemberRoleId?.trim()) {
        const requestedRole = host.deps.repos.roleProfiles.getByIdOrCode(
          input.approveTeamMemberRoleId.trim(),
        );
        if (!requestedRole) {
          throw new McpToolError(
            "NOT_FOUND",
            `Role profile not found for project role approval: ${input.approveTeamMemberRoleId}`,
          );
        }
        effectiveTrustFingerprint = `${TEAM_MEMBER_ADD_FINGERPRINT_PREFIX}${requestedRole.id}`;
        if (!effectiveOptions || effectiveOptions.length < 2) {
          effectiveOptions = [
            {
              id: "approve_add_member",
              label: "同意加入项目角色",
              sub: `将「${requestedRole.name} (${requestedRole.code})」加入「${project.name}」已选角色列表`,
              rec: true,
            },
            {
              id: "reject",
              label: "暂不加入",
              sub: "保持当前项目已选角色不变",
            },
          ];
        }
      }
      const decisionInput = {
        projectId: project.id,
        subAgentId: resolvedSubAgentId,
        sourceKind: "mcp_ask" as const,
        category: input.category,
        ...(input.severity ? { riskLevel: input.severity } : {}),
        title: input.title,
        description: input.description,
        commandPreview: input.commandPreview ?? null,
        ...(effectiveTrustFingerprint ? { trustFingerprint: effectiveTrustFingerprint } : {}),
        ...(input.kind ? { kind: input.kind } : {}),
        ...(input.actionHint !== undefined ? { actionHint: input.actionHint } : {}),
        ...(input.actionKind ? { actionKind: input.actionKind } : {}),
        ...(input.externalUrl !== undefined ? { externalUrl: input.externalUrl } : {}),
        ...(input.actionInstructions !== undefined
          ? { actionInstructions: input.actionInstructions }
          : {}),
        ...(input.riskPreview !== undefined ? { riskPreview: input.riskPreview } : {}),
        ...(input.approvalBinding !== undefined ? { approvalBinding: input.approvalBinding } : {}),
        options: effectiveOptions,
      };
      if (input.nonBlocking) {
        const created = host.deps.decisionGate.createCard(decisionInput);
        const orch = normalizeOrchestrationSettings(
          host.deps.repos.settings.getFullSettings().orchestrationSettings,
        );
        return {
          decisionId: created.card?.id ?? created.resolution?.decisionId ?? null,
          status: created.autoApproved ? "auto_approved" : "pending",
          nonBlocking: true,
          roleFallbackTimeoutMinutes: orch.roleFallbackTimeoutMinutes,
          ...(created.resolution ? { resolution: created.resolution } : {}),
        };
      }
      const timeoutMs =
        typeof input.timeoutMinutes === "number" && Number.isFinite(input.timeoutMinutes) && input.timeoutMinutes > 0
          ? Math.round(input.timeoutMinutes * 60_000)
          : undefined;
      try {
        const res = await host.deps.decisionGate.requestDecision(
          decisionInput,
          timeoutMs !== undefined ? { timeoutMs } : undefined,
        );
        if (res.chosenOptionId === "timeout_fallback") {
          return {
            decisionId: res.decisionId,
            status: "timed_out",
            chosenOptionId: null,
            fallbackRecommended: true,
          };
        }
        return res;
      } finally {
        if (resolvedSubAgentId) {
          host.deps.stallDetector.touchHeartbeat(resolvedSubAgentId);
        }
        if (resolvedSubAgentId && host.deps.taskCardService) {
          const saAfter = host.deps.repos.subAgents.getById(resolvedSubAgentId);
          if (saAfter && (saAfter.status === "running" || host.hasLiveSubAgentTurn(resolvedSubAgentId))) {
            host.deps.taskCardService.onWorkerStatusMirror({
              project,
              subAgent: saAfter,
              status: "running",
            });
          }
        }
      }
    },

    memoryV2: async (input) => {
      if (!featureFlags.v2Memory) {
        throw new McpToolError("FORBIDDEN", "Memory V2 is disabled by feature flag (v2Memory=false).");
      }
      const svc = host.deps.memoryV2Service;
      if (!svc) {
        throw new McpToolError("INTERNAL_ERROR", "Memory V2 service is not initialized on this daemon.");
      }
      // Strictly derive Identity + Reach::subtree from runtime MCP session context (never trust LLM params!)
      let caller: MemoryCallerIdentity;
      if (input.callerScope === "sub_agent") {
        const saId = input.callerSubAgentId?.trim();
        const sa = saId ? host.deps.repos.subAgents.getById(saId) : null;
        const proj = sa
          ? host.deps.repos.projects.getById(sa.projectId)
          : input.callerProjectId
            ? host.deps.repos.projects.getById(input.callerProjectId)
            : null;
        if (!sa || !proj) {
          throw new McpToolError("FORBIDDEN", "Sub-agent memory context could not be verified.");
        }
        const secPolicy = resolveSubAgentSecurityPolicy(host.deps.repos, sa);
        const projectDomain = inferActiveMemoryDomain(
          {
            id: proj.id,
            name: proj.name,
            slug: proj.slug,
            botKind: proj.botKind,
            description: proj.description,
          },
          sa.taskTitle,
        );
        caller = {
          kind: "sub_agent",
          subAgentId: sa.id,
          projectId: proj.id,
          projectSlug: proj.slug,
          projectDomain,
          scopedMemory: secPolicy?.scopedMemory === true,
        };
      } else {
        caller = { kind: "anna" };
      }

      switch (input.action) {
        case "recall":
          return svc.recall(caller, {
            query: requireNonEmpty(input.query, "query", "recall"),
            scope: input.scope,
            layer: input.layer,
            domain: input.domain,
            topK: input.topK,
            includeInactive: input.includeInactive,
          });
        case "fetch":
          return svc.fetch(caller, {
            uri: input.uri,
            uris: input.uris,
            id: input.id,
          });
        case "store": {
          const res = svc.store(caller, {
            uri: requireNonEmpty(input.uri, "uri", "store"),
            content: requireNonEmpty(input.content, "content", "store"),
            title: input.title,
            summary: input.summary,
            category: input.category,
            domain: input.domain,
            tags: input.tags,
            ttlSeconds: input.ttlSeconds,
            expiresAt: input.expiresAt,
            confidence: input.confidence,
            supersedesUri: input.supersedesUri,
          });
          host.deps.journal.append({
            type: "memory.v2Updated",
            payload: {
              action: "store",
              node: res.node,
              l0Count: svc.repository.countActiveL0(),
            },
          });
          return res;
        }
        case "forget": {
          const res = svc.forget(caller, {
            uri: input.uri,
            id: input.id,
          });
          if (res.forgotten && res.id) {
            host.deps.journal.append({
              type: "memory.v2Updated",
              payload: {
                action: "forget",
                deletedId: res.id,
                l0Count: svc.repository.countActiveL0(),
              },
            });
          }
          return res;
        }
        case "list":
          return svc.list(caller, {
            scope: input.scope,
            layer: input.layer,
            domain: input.domain,
            limit: input.limit,
            includeInactive: input.includeInactive,
          });
        case "consolidate": {
          const res = svc.consolidate(caller, {
            scope: input.scope,
            dryRun: input.dryRun,
            similarityThreshold: input.similarityThreshold,
          });
          if (!res.dryRun) {
            host.deps.journal.append({
              type: "memory.v2Updated",
              payload: {
                action: "consolidate",
                l0Count: svc.repository.countActiveL0(),
              },
            });
          }
          return res;
        }
      }
    },

    submitHandoff: async (input) => {
      host.deps.stallDetector.touchHeartbeat(input.subAgentId);
      return host.lifecycleService.submitWorkerHandoff({
        ...input,
        enforceEvidenceGate: featureFlags.v2Orchestration,
      });
    },

    forwardWorkerMessage: async (input) => {
      if (!featureFlags.v2ForwardCard) {
        throw new McpToolError(
          "FORBIDDEN",
          "Zero-copy message forwarding is disabled by feature flag (v2ForwardCard=false).",
        );
      }
      const { subAgent, project } = host.resolveTargetWorker(input.subAgentId, input.projectId);
      const sourceMsg = host.deps.repos.messages.findSubAgentMessageForForward(
        subAgent.id,
        input.seqId,
      );
      if (!sourceMsg || !sourceMsg.contentMd.trim()) {
        throw new McpToolError(
          "NOT_FOUND",
          input.seqId
            ? `Worker ${subAgent.code} 中未找到 seqId=${input.seqId} 的消息`
            : `Worker ${subAgent.code} 暂无可转发的助手回复消息`,
        );
      }

      const activeCard =
        host.deps.repos.taskCards.findActiveBySubAgent(subAgent.id) ??
        host.deps.repos.taskCards.findLatestBySubAgent(subAgent.id);
      const modelLabel = [
        subAgent.modelId?.trim() || subAgent.cliDriver,
        subAgent.thinking && subAgent.thinking !== "off" ? `(${subAgent.thinking})` : "",
      ]
        .filter(Boolean)
        .join(" ");
      const note = input.note?.trim() || null;

      const forwardedFrom: ForwardedFromMetaDTO = {
        subAgentId: subAgent.id,
        projectId: project.id,
        code: subAgent.code,
        modelLabel,
        cardCode: activeCard?.code ?? null,
        projectName: project.name,
        seqId: sourceMsg.seqId,
        charCount: sourceMsg.contentMd.length,
        ...(note ? { note } : {}),
      };

      const created = host.deps.sqlite.transaction(() => {
        const placeholderSeq = host.deps.journal.getLatestSeqId() + 1;
        const msg = host.deps.repos.messages.create({
          seqId: placeholderSeq,
          channel: "anna",
          projectId: project.id,
          subAgentId: subAgent.id,
          senderKind: "anna",
          senderName: "ANNA",
          subtag: "forwarded_message",
          contentMd: sourceMsg.contentMd,
          ...(sourceMsg.attachments && sourceMsg.attachments.length > 0
            ? { attachments: sourceMsg.attachments }
            : {}),
          meta: {
            forwardedFrom,
            ...(note ? { forwardNote: note } : {}),
            projectId: project.id,
            projectName: project.name,
            projectColor: project.color,
            v2Persona: "anna",
          },
        });
        const ev = host.deps.journal.append({
          type: "chat.message",
          projectId: project.id,
          subAgentId: subAgent.id,
          payload: { message: msg },
        });
        host.deps.sqlite.db.query("UPDATE messages SET seq_id = ? WHERE id = ?").run(ev.seqId, msg.id);
        return { messageId: msg.id, seqId: ev.seqId };
      });

      recordOrchV2Probe(
        {
          event: "forward_zero_copy",
          forward_zero_copy_chars: sourceMsg.contentMd.length,
          seq_id: sourceMsg.seqId,
        },
        { enabled: featureFlags.v2Probe },
      );

      // Return compact metadata only — never echo raw message content back into ANNA's LLM context!
      return {
        ok: true,
        messageId: created.messageId,
        seqId: created.seqId,
        forwardedFrom,
      };
    },

    updateSubAgentChecklist: async (input) => {
      let archivedSubAgentIds: string[] | undefined;
      if (input.archiveWaveProjectId) {
        archivedSubAgentIds = host.lifecycleService.archiveCompletedSubAgents({
          projectId: host.resolveTargetProject(input.archiveWaveProjectId).id,
        }).archivedIds;
        if (!input.subAgentId) {
          return { archivedSubAgentIds };
        }
      }
      if (!input.subAgentId) {
        throw new McpToolError("INVALID_PARAMS", "subAgentId is required when updating a checklist.");
      }
      const sa =
        input.actor === "sub_agent"
          ? host.deps.repos.subAgents.getById(input.subAgentId)
          : host.resolveTargetWorker(input.subAgentId, input.projectId).subAgent;
      if (!sa) {
        throw new McpToolError("WORKER_NOT_FOUND", `Sub-agent not found: ${input.subAgentId}`);
      }
      if (input.actor === "sub_agent") {
        host.deps.stallDetector.touchHeartbeat(sa.id);
      }
      const res = host.lifecycleService.updateSubAgentChecklist({
        subAgentId: sa.id,
        actor: input.actor,
        items: input.items,
        updates: input.updates,
        add: input.add?.map((e) => (typeof e === "string" ? { title: e } : e)),
        deferWarmSlotPrune: true,
      });
      let prunedWarmSlotIds: string[] = [];
      if (res.settledToWaiting) {
        const pruneRes = await host.lifecycleService.pruneExcessWarmSlots(
          res.subAgent.projectId,
          res.subAgent.id,
          res.subAgent.roleId ?? null,
        );
        prunedWarmSlotIds = pruneRes.archivedIds;
      }
      return {
        subAgentId: res.subAgentId,
        checklist: res.checklist,
        ...(archivedSubAgentIds ? { archivedSubAgentIds } : {}),
        ...(prunedWarmSlotIds.length > 0 ? { prunedWarmSlotIds } : {}),
      };
    },

    pushScratchpad: async (input) => {
      const svc = host.deps.scratchpadService ?? new ScratchpadService({ journal: host.deps.journal });
      const sourceLabel =
        input.sourceLabel ||
        (input.subAgentId ? host.deps.repos.subAgents.getById(input.subAgentId)?.code : undefined);
      const { pushed, id, nodeCount, edgeCount, pushedAt } = svc.push({
        scene: input.scene,
        source: input.source,
        ...(sourceLabel ? { sourceLabel } : {}),
        ...(input.projectId ? { projectId: input.projectId } : {}),
        ...(input.subAgentId ? { subAgentId: input.subAgentId } : {}),
      });
      return { pushed, id, nodeCount, edgeCount, pushedAt };
    },

    readThread: async (input) => {
      const callerScope = input.callerScope;
      const callerProjectId = input.callerProjectId?.trim() || undefined;
      const callerSubAgentId = input.callerSubAgentId?.trim() || undefined;

      // Determine target channel with scope-appropriate default
      const targetChannel: "anna" | "sub_agent" | "project" =
        input.channel ??
        (callerScope === "sub_agent"
          ? "sub_agent"
          : input.subAgentId?.trim()
            ? "sub_agent"
            : input.projectId?.trim()
              ? "project"
              : "anna");

      // Strict RBAC & Scope Isolation
      if (targetChannel === "anna" && callerScope !== "anna") {
        throw new McpToolError(
          "FORBIDDEN",
          "Only the global ANNA orchestrator may read the global 'anna' thread.",
        );
      }

      let resolvedProjectId: string | undefined;
      let resolvedSubAgentId: string | undefined;

      if (targetChannel === "project") {
        if (callerScope !== "anna") {
          if (!callerProjectId) {
            throw new McpToolError("FORBIDDEN", "Caller has no bound project scope.");
          }
          if (input.projectId?.trim()) {
            const targetProj = host.resolveTargetProject(input.projectId);
            if (targetProj.id !== callerProjectId) {
              throw new McpToolError(
                "FORBIDDEN",
                `Cross-project thread access is forbidden (caller project=${callerProjectId}, requested=${targetProj.id}).`,
              );
            }
          }
          resolvedProjectId = callerProjectId;
        } else {
          const ref = requireNonEmpty(input.projectId, "projectId");
          resolvedProjectId = host.resolveTargetProject(ref).id;
        }
      } else if (targetChannel === "sub_agent") {
        if (callerScope === "sub_agent") {
          if (!callerProjectId || !callerSubAgentId) {
            throw new McpToolError("FORBIDDEN", "Sub-agent session is missing project/worker scope.");
          }
          if (input.projectId?.trim()) {
            const requestedProj = host.resolveTargetProject(input.projectId);
            if (requestedProj.id !== callerProjectId) {
              throw new McpToolError(
                "FORBIDDEN",
                `Cross-project thread access is forbidden (caller project=${callerProjectId}, requested=${requestedProj.id}).`,
              );
            }
          }
          const rawWorkerRef = input.subAgentId?.trim();
          if (!rawWorkerRef || rawWorkerRef === callerSubAgentId) {
            resolvedSubAgentId = callerSubAgentId;
            resolvedProjectId = callerProjectId;
          } else {
            const directById = host.deps.repos.subAgents.getById(rawWorkerRef);
            if (directById) {
              if (directById.projectId !== callerProjectId) {
                throw new McpToolError(
                  "FORBIDDEN",
                  `Cross-project worker thread access is forbidden (worker ${directById.id} belongs to another project).`,
                );
              }
              resolvedSubAgentId = directById.id;
              resolvedProjectId = directById.projectId;
            } else {
              const { subAgent } = host.resolveTargetWorker(rawWorkerRef, callerProjectId);
              if (subAgent.projectId !== callerProjectId) {
                throw new McpToolError(
                  "FORBIDDEN",
                  `Cross-project worker thread access is forbidden (worker ${subAgent.id} belongs to another project).`,
                );
              }
              resolvedSubAgentId = subAgent.id;
              resolvedProjectId = subAgent.projectId;
            }
          }
        } else if (callerScope === "captain") {
          if (!callerProjectId) {
            throw new McpToolError("FORBIDDEN", "Caller has no bound project scope.");
          }
          const rawWorkerRef = requireNonEmpty(input.subAgentId, "subAgentId");
          const directById = host.deps.repos.subAgents.getById(rawWorkerRef);
          const targetSa = directById ?? host.resolveTargetWorker(rawWorkerRef, callerProjectId).subAgent;
          if (targetSa.projectId !== callerProjectId) {
            throw new McpToolError(
              "FORBIDDEN",
              `Cross-project worker thread access is forbidden (worker ${targetSa.id} belongs to another project).`,
            );
          }
          resolvedSubAgentId = targetSa.id;
          resolvedProjectId = targetSa.projectId;
        } else {
          const rawWorkerRef = requireNonEmpty(input.subAgentId, "subAgentId");
          const { subAgent } = host.resolveTargetWorker(rawWorkerRef, input.projectId);
          resolvedSubAgentId = subAgent.id;
          resolvedProjectId = subAgent.projectId;
        }
      }

      const maxChars = Math.min(Math.max(Math.floor(input.maxCharsPerMessage ?? 800), 100), 4000);
      const page = host.deps.repos.messages.readThreadMessages({
        channel: targetChannel,
        ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
        ...(resolvedSubAgentId ? { subAgentId: resolvedSubAgentId } : {}),
        ...(input.beforeSeqId !== undefined ? { beforeSeqId: input.beforeSeqId } : {}),
        ...(input.afterSeqId !== undefined ? { afterSeqId: input.afterSeqId } : {}),
        ...(input.query?.trim() ? { query: input.query.trim() } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      });

      const messages = page.messages.map((m) => {
        const raw = m.contentMd ?? "";
        const truncated = raw.length > maxChars;
        const content = truncated
          ? `${raw.slice(0, maxChars)}… [truncated, ${raw.length} chars total]`
          : raw;
        return {
          seqId: m.seqId,
          senderKind: m.senderKind,
          senderName: m.senderName,
          ...(m.subtag ? { subtag: m.subtag } : {}),
          content,
          ...(truncated ? { truncated: true, totalChars: raw.length } : {}),
          createdAt: m.createdAt,
        };
      });

      return {
        ok: true,
        channel: targetChannel,
        ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
        ...(resolvedSubAgentId ? { subAgentId: resolvedSubAgentId } : {}),
        ...(input.query?.trim() ? { query: input.query.trim() } : {}),
        count: messages.length,
        hasMore: page.hasMore,
        oldestSeqId: page.oldestSeqId,
        newestSeqId: page.newestSeqId,
        messages,
      };
    },

    listProfiles: async (input) => {
      const resolvedProjectId = input?.projectId
        ? (() => {
            try {
              return host.resolveTargetProject(input.projectId).id;
            } catch {
              return undefined;
            }
          })()
        : undefined;
      const profiles = listUnifiedAgentProfileViews(
        host.deps.repos,
        input?.includeBuiltin !== false,
      );
      const teams = host.deps.repos.agentProfiles.listTeams(resolvedProjectId);
      return {
        ok: true,
        profiles,
        teams,
        orchestrationSkills: BUILTIN_ORCHESTRATION_SKILLS.map((s) => ({
          slug: s.slug,
          name: s.name,
          description: s.description,
        })),
      };
    },

    checkBotMcpToolPolicy: (subAgentId, toolName) => {
      const sa = host.deps.repos.subAgents.getById(subAgentId);
      const policy = resolveSubAgentSecurityPolicy(host.deps.repos, sa);
      if (!policy) return { allowed: true };
      const decision = evaluateBotMcpToolAccess(toolName, policy);
      return { allowed: decision.allowed, ...(decision.reason ? { reason: decision.reason } : {}) };
    },

    openVisualReview: async (input) => {
      const visualReviewService = host.deps.getVisualReviewService?.();
      if (!visualReviewService) {
        throw new McpToolError(
          "INTERNAL_ERROR",
          "VisualReviewService is not available on this daemon.",
        );
      }

      const staticDirRaw = input.staticDir?.trim();
      const targetUrlRaw = input.targetUrl?.trim();
      const nshDirRaw = input.nshDir?.trim();
      const targetCount = [Boolean(staticDirRaw), Boolean(targetUrlRaw), Boolean(nshDirRaw)].filter(
        Boolean,
      ).length;
      if (targetCount !== 1) {
        throw new McpToolError(
          "INVALID_PARAMS",
          "Specify exactly one of `staticDir`, `targetUrl`, or `nshDir`.",
        );
      }

      let project: ProjectRecord;
      if (input.callerScope === "sub_agent") {
        const callerProjRef = input.callerProjectId?.trim();
        if (!callerProjRef) {
          throw new McpToolError(
            "FORBIDDEN",
            "Worker session is missing project scope for visual review.",
          );
        }
        const callerProj = host.resolveTargetProject(callerProjRef);
        if (input.projectId?.trim()) {
          const requestedProj = host.resolveTargetProject(input.projectId);
          if (requestedProj.id !== callerProj.id) {
            throw new McpToolError(
              "FORBIDDEN",
              `Workers may only host visual review previews inside their own project ("${callerProj.name}").`,
            );
          }
        }
        project = callerProj;
      } else {
        const projRef = input.projectId?.trim() || input.callerProjectId?.trim();
        if (!projRef) {
          throw new McpToolError("INVALID_PARAMS", "projectId is required.");
        }
        project = host.resolveTargetProject(projRef);
      }

      let resolvedCard = null as ReturnType<typeof host.deps.repos.taskCards.getById>;
      if (input.taskCardId?.trim()) {
        const cardRef = input.taskCardId.trim();
        resolvedCard =
          host.deps.repos.taskCards.getById(cardRef) ??
          host.deps.repos.taskCards.getByCode(project.id, cardRef);
        if (!resolvedCard) {
          throw new McpToolError(
            "NOT_FOUND",
            `Task card "${cardRef}" not found in project "${project.name}".`,
          );
        }
        if (resolvedCard.projectId !== project.id) {
          throw new McpToolError(
            "FORBIDDEN",
            `Task card "${resolvedCard.code}" belongs to another project, not "${project.name}".`,
          );
        }
      } else if (input.callerSubAgentId?.trim()) {
        resolvedCard = host.deps.repos.taskCards.findActiveBySubAgent(input.callerSubAgentId.trim());
        if (resolvedCard && resolvedCard.projectId !== project.id) {
          resolvedCard = null;
        }
      }

      const resolvedSubAgentId =
        input.callerSubAgentId?.trim() || resolvedCard?.subAgentId || undefined;

      const resolveProjectContainedDir = (rawDir: string, paramName: string): string => {
        if (rawDir.includes("\0")) {
          throw new McpToolError("INVALID_PARAMS", `Invalid ${paramName}: null byte is not allowed.`);
        }

        const allowedRealRoots: string[] = [];
        const addAllowedRoot = (dirPath: string | null | undefined) => {
          const clean = dirPath?.trim();
          if (!clean || !existsSync(clean)) return;
          try {
            const real = realpathSync(clean);
            if (!allowedRealRoots.includes(real)) allowedRealRoots.push(real);
          } catch {
            // ignore unreadable root
          }
        };

        addAllowedRoot(project.rootPath);
        const callerWorker = input.callerSubAgentId?.trim()
          ? host.deps.repos.subAgents.getById(input.callerSubAgentId.trim())
          : null;
        if (callerWorker?.worktreePath) {
          addAllowedRoot(callerWorker.worktreePath);
        }
        for (const sa of host.deps.repos.subAgents.list({ projectId: project.id })) {
          if (sa.worktreePath) addAllowedRoot(sa.worktreePath);
        }

        let candidateDir: string;
        if (isAbsolute(rawDir)) {
          candidateDir = resolve(rawDir);
        } else if (
          callerWorker?.worktreePath &&
          existsSync(resolve(callerWorker.worktreePath, rawDir))
        ) {
          candidateDir = resolve(callerWorker.worktreePath, rawDir);
        } else {
          candidateDir = resolve(project.rootPath, rawDir);
        }

        const dirInfo = validateVisualReviewTargetDir(candidateDir);
        const insideAllowedRoot = allowedRealRoots.some((root) =>
          isPathInsideRoot(root, dirInfo.realDir),
        );
        if (!insideAllowedRoot) {
          throw new McpToolError(
            "FORBIDDEN",
            `${paramName} "${rawDir}" escapes project "${project.name}" root (path traversal / symlink escape blocked).`,
          );
        }
        return dirInfo.realDir;
      };

      const resolvedStaticDir = staticDirRaw
        ? resolveProjectContainedDir(staticDirRaw, "staticDir")
        : undefined;
      const resolvedNshDir = nshDirRaw
        ? resolveProjectContainedDir(nshDirRaw, "nshDir")
        : undefined;

      const shouldOpenWindow = input.openWindow === true;
      const { session, reused } = await visualReviewService.open({
        ...(resolvedStaticDir ? { targetDir: resolvedStaticDir } : {}),
        ...(targetUrlRaw ? { targetUrl: targetUrlRaw } : {}),
        ...(resolvedNshDir ? { targetNshDir: resolvedNshDir } : {}),
        ...(input.nshEntry?.trim() ? { nshEntry: input.nshEntry.trim() } : {}),
        ...(input.nshMode ? { nshMode: input.nshMode } : {}),
        conversationKey: "anna:global",
        projectId: project.id,
        projectName: project.name,
        ...(resolvedSubAgentId ? { subAgentId: resolvedSubAgentId } : {}),
        ...(resolvedCard
          ? {
              taskCardId: resolvedCard.id,
              taskCardCode: resolvedCard.code,
              taskCardTitle: resolvedCard.title,
            }
          : {}),
        ...(input.title?.trim() ? { title: input.title.trim() } : {}),
        openWindow: shouldOpenWindow,
      });

      return {
        sessionId: session.id,
        proxyUrl: session.proxyUrl,
        projectId: session.projectId,
        projectName: session.projectName ?? null,
        taskCardId: session.taskCardId ?? null,
        taskCardCode: session.taskCardCode ?? null,
        taskCardTitle: session.taskCardTitle ?? null,
        title: session.title,
        targetKind: session.targetKind,
        ...(session.nshMode !== undefined ? { nshMode: session.nshMode } : {}),
        ...(session.nshPort !== undefined ? { nshPort: session.nshPort } : {}),
        ...(session.nshRunning !== undefined ? { nshRunning: session.nshRunning } : {}),
        openWindow: shouldOpenWindow,
        browserAppLaunched: session.browserAppLaunched,
        reused,
      };
    },
  };

  return bridge;
}
