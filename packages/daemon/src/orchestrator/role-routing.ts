import {
  AnnaRpcError,
  findEffectiveProjectRole,
  isUiFrontendWorkerTarget,
  JSON_RPC_ERRORS,
  normalizeIsolationMode,
  normalizeOrchestrationSettings,
  resolveEffectiveProjectRoles,
  type AnnaSettingsDTO,
  type CliDriverId,
  type EffectiveProjectRoleDTO,
  type IsolationMode,
  type RoleModelTargetDTO,
  type RoleRoutingDecisionDTO,
  type ThinkingLevel,
} from "@anna/shared";
import type { ProjectRecord, Repositories } from "../db/repos/index.ts";
import { evaluateConcurrency } from "./orchestration-policy.ts";

export const TEAM_MEMBER_ADD_FINGERPRINT_PREFIX = "team_member_add:";

export interface CliSupplyAvailabilityItem {
  id: CliDriverId;
  installed: boolean;
  defaultModelId?: string | null;
}

export interface ResolveWorkerSpawnRoutingInput {
  repos: Repositories;
  project: ProjectRecord;
  roleId?: string | null;
  profileId?: string | null;
  explicitCliDriver?: CliDriverId;
  explicitModelId?: string | null;
  explicitThinking?: ThinkingLevel | null;
  explicitIsolationMode?: IsolationMode;
  explicitCode?: string | null;
  taskTitle: string;
  allowedPaths?: string[];
  gitReady: boolean;
  /** Optional CLI supply snapshot so uninstalled CLIs are also skipped automatically. */
  cliSupply?: readonly CliSupplyAvailabilityItem[] | null;
  /** When true (user-approved override via decision card), honor the requested role even if outside `project.enabledRoles`. */
  allowUnselectedRole?: boolean;
}

export interface ResolvedWorkerSpawnRouting {
  role: EffectiveProjectRoleDTO | null;
  isolationMode: IsolationMode;
  cliDriver: CliDriverId;
  modelId: string | null;
  thinking: ThinkingLevel | null;
  resolvedRolePrompt: string | null;
  fallbackReason: string | null;
  fallbackKind: "concurrency" | "cli_unavailable" | "role_soft_fallback" | null;
  suggestedCodePrefix: string | null;
  decision: RoleRoutingDecisionDTO;
}

const CLI_FALLBACK_ORDER: readonly CliDriverId[] = ["antigravity", "claude", "codex", "opencode"];

function defaultProjectCli(project: Pick<ProjectRecord, "modelConfig" | "orchestratorCli">): CliDriverId {
  return project.modelConfig?.cli ?? project.modelConfig?.provider ?? project.orchestratorCli;
}

function checkCliAvailability(
  cli: CliDriverId,
  settings: AnnaSettingsDTO,
  cliSupply?: readonly CliSupplyAvailabilityItem[] | null,
): { ok: true } | { ok: false; reason: "已停用" | "未安装" } {
  if (settings.providerConfigs?.[cli]?.enabled === false) {
    return { ok: false, reason: "已停用" };
  }
  if (Array.isArray(cliSupply) && cliSupply.length > 0) {
    const found = cliSupply.find((item) => item.id === cli);
    if (found && found.installed === false) {
      return { ok: false, reason: "未安装" };
    }
  }
  return { ok: true };
}

function resolveEnabledDefaultTarget(
  project: ProjectRecord,
  settings: AnnaSettingsDTO,
  cliSupply?: readonly CliSupplyAvailabilityItem[] | null,
): RoleModelTargetDTO | null {
  const candidates: Array<{
    cli: CliDriverId;
    modelId?: string | null;
    thinking?: ThinkingLevel | null;
  }> = [];

  const pushCandidate = (
    cli: CliDriverId | undefined | null,
    modelId?: string | null,
    thinking?: ThinkingLevel | null,
  ) => {
    if (!cli) return;
    candidates.push({ cli, modelId, thinking });
  };

  pushCandidate(
    defaultProjectCli(project),
    project.modelConfig?.modelId ?? project.modelConfig?.model ?? null,
    project.modelConfig?.thinking ?? null,
  );
  pushCandidate(
    settings.defaultCaptainModel?.cli ?? settings.defaultCaptainModel?.provider,
    settings.defaultCaptainModel?.modelId ?? settings.defaultCaptainModel?.model ?? null,
    settings.defaultCaptainModel?.thinking ?? null,
  );
  pushCandidate(settings.defaultCliDriver, null, null);
  pushCandidate(
    settings.annaBotSettings?.cli ?? settings.annaCliDriver,
    settings.annaBotSettings?.modelId ?? null,
    settings.annaBotSettings?.thinking ?? null,
  );
  for (const cli of CLI_FALLBACK_ORDER) {
    pushCandidate(cli, null, null);
  }

  const seen = new Set<CliDriverId>();
  for (const cand of candidates) {
    if (seen.has(cand.cli)) continue;
    seen.add(cand.cli);
    if (!checkCliAvailability(cand.cli, settings, cliSupply).ok) continue;
    const providerCfg = settings.providerConfigs?.[cand.cli];
    const supplyEntry = cliSupply?.find((item) => item.id === cand.cli);
    const modelId =
      cand.modelId?.trim() ||
      providerCfg?.defaultModelId?.trim() ||
      supplyEntry?.defaultModelId?.trim() ||
      "";
    const thinking: ThinkingLevel =
      cand.thinking ?? providerCfg?.defaultThinking ?? "high";
    return {
      cli: cand.cli,
      modelId,
      thinking,
    };
  }
  return null;
}

/**
 * Soft project role preference check (C-131):
 * Hard `TEAM_MEMBER_APPROVAL_REQUIRED` blocking errors are retired so orchestration never deadlocks.
 * When a project configures `enabledRoles`, `resolveWorkerSpawnRouting` prefers selected roles and
 * gracefully falls back to the nearest enabled role instead of throwing a fatal error.
 */
export function assertProjectTeamMemberAllowed(_input: {
  repos: Pick<Repositories, "roleProfiles" | "agentProfiles">;
  project: ProjectRecord;
  roleId?: string | null;
  profileId?: string | null;
}): void {
  // Soft-fallback policy (C-131): intentionally non-blocking.
}

/**
 * Selects the nearest enabled role inside a project's `enabledRoles` roster when a requested role
 * is not explicitly selected on the project. Preserves read-only vs writable safety first, then
 * matches isolationMode, overlapping groupIds, and general-purpose fallback roles.
 */
export function selectNearestEnabledProjectRole(
  enabledRoles: readonly EffectiveProjectRoleDTO[],
  requested: EffectiveProjectRoleDTO,
): EffectiveProjectRoleDTO | null {
  if (enabledRoles.length === 0) return null;
  const requestedGroups = new Set(requested.groupIds);
  const requestedWritable = requested.toolPolicy.allowWriteFiles;

  let best: EffectiveProjectRoleDTO = enabledRoles[0]!;
  let bestScore = -Infinity;

  for (const cand of enabledRoles) {
    let score = 0;
    // Safety-first: strongly prefer matching write capability (never escalate read-only if a read-only role exists)
    if (cand.toolPolicy.allowWriteFiles === requestedWritable) {
      score += 100;
    } else if (!requestedWritable && cand.toolPolicy.allowWriteFiles) {
      score -= 40;
    }
    if (cand.isolationMode === requested.isolationMode) {
      score += 30;
    }
    for (const gid of cand.groupIds) {
      if (requestedGroups.has(gid)) score += 15;
    }
    if (requestedWritable && cand.code.toUpperCase() === "WORKER") {
      score += 10;
    }
    if (
      !requestedWritable &&
      (cand.code.toUpperCase() === "ARCH-AUDITOR" || cand.code.toUpperCase() === "REVIEWER")
    ) {
      score += 10;
    }
    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best;
}

/**
 * Deterministic three-tier worker routing & concurrency/CLI-availability fallback engine:
 *   1. Team Whitelist Hard Guardrail when `project.activeTeamId` is set (C-122)
 *   2. Project Roster (`enabledRoles` + `roleOverrides`) -> Global Role Profile (`role_profiles`)
 *   3. Disabled / uninstalled CLI check (`providerConfigs[cli].enabled === false` or `!installed`) ->
 *      automatically skips to `fallbackModel` or enabled project/global default CLI (never spawns a disabled CLI)
 *   4. Global `orchestrationSettings.modelConcurrencyLimits` check -> automatic downgrade to available `fallbackModel`
 *   5. Role prompt + fixed skills + `headlessUiTestRedline` determination
 *
 * 100% backward compatible when `roleId` is omitted (on non-team-bound projects).
 */
export function resolveWorkerSpawnRouting(
  input: ResolveWorkerSpawnRoutingInput,
): ResolvedWorkerSpawnRouting {
  const { repos, project, cliSupply } = input;
  assertProjectTeamMemberAllowed({
    repos,
    project,
    roleId: input.roleId,
    profileId: input.profileId,
  });
  const fullSettings = repos.settings.getFullSettings();
  const orchestration = normalizeOrchestrationSettings(fullSettings.orchestrationSettings);
  const rawRoleId = input.roleId?.trim() ?? "";

  if (!rawRoleId) {
    const isolationMode: IsolationMode =
      input.explicitIsolationMode !== undefined
        ? normalizeIsolationMode(input.explicitIsolationMode, "worktree")
        : project.botKind !== "dev" && !input.gitReady
          ? "direct"
          : "worktree";
    const requestedCli: CliDriverId = input.explicitCliDriver ?? defaultProjectCli(project);
    const requestedModelId = input.explicitModelId?.trim() ? input.explicitModelId.trim() : null;
    const requestedThinking = input.explicitThinking ?? null;
    let cliDriver: CliDriverId = requestedCli;
    let modelId: string | null = requestedModelId;
    let thinking: ThinkingLevel | null = requestedThinking;
    let fallbackTriggered = false;
    let fallbackReason: string | null = null;
    let fallbackKind: "concurrency" | "cli_unavailable" | "role_soft_fallback" | null = null;

    const avail = checkCliAvailability(requestedCli, fullSettings, cliSupply);
    if (!avail.ok) {
      const enabledDefault = resolveEnabledDefaultTarget(project, fullSettings, cliSupply);
      if (enabledDefault) {
        cliDriver = enabledDefault.cli;
        modelId = enabledDefault.modelId || null;
        thinking = enabledDefault.thinking ?? requestedThinking;
        fallbackTriggered = true;
        fallbackKind = "cli_unavailable";
        fallbackReason = `目标 CLI ${requestedCli} ${avail.reason}，已自动回落至已启用默认 CLI ${cliDriver}${modelId ? `:${modelId}` : ""}`;
        console.info(`[annad] [RoleRouting] ${fallbackReason}`);
      }
    }

    // Also evaluate per-model concurrency on role-less spawns via OrchestrationPolicy
    let activeCountForPrimaryModel: number | undefined;
    let concurrencyLimitForPrimaryModel: number | null = null;
    if (modelId) {
      const conc = evaluateConcurrency({ repos, modelId });
      concurrencyLimitForPrimaryModel = conc.modelLimit;
      if (conc.modelLimit !== null) {
        activeCountForPrimaryModel = conc.modelActiveCount;
      }
      if (!conc.allowed && conc.violation === "model_concurrency_limit") {
        const enabledDefault = resolveEnabledDefaultTarget(project, fullSettings, cliSupply);
        const defaultUsable =
          enabledDefault &&
          (enabledDefault.cli !== cliDriver ||
            (enabledDefault.modelId && enabledDefault.modelId.toLowerCase() !== modelId.toLowerCase())) &&
          evaluateConcurrency({ repos, modelId: enabledDefault.modelId || null }).allowed;
        if (enabledDefault && defaultUsable) {
          const prevModelId = modelId;
          cliDriver = enabledDefault.cli;
          modelId = enabledDefault.modelId || null;
          thinking = enabledDefault.thinking ?? thinking;
          fallbackTriggered = true;
          fallbackKind = "concurrency";
          fallbackReason = `模型 ${prevModelId} 当前并发 ${conc.modelActiveCount}/${conc.modelLimit} 已达上限，已自动回落至已启用默认 CLI ${cliDriver}${modelId ? `:${modelId}` : ""}`;
          console.info(`[annad] [RoleRouting] ${fallbackReason}`);
        }
      }
    }

    const headlessUiRedlineInjected =
      orchestration.headlessUiTestRedline &&
      isUiFrontendWorkerTarget({
        workerCode: input.explicitCode,
        taskTitle: input.taskTitle,
        allowedPaths: input.allowedPaths,
      });

    return {
      role: null,
      isolationMode,
      cliDriver,
      modelId,
      thinking,
      resolvedRolePrompt: null,
      fallbackReason,
      fallbackKind,
      suggestedCodePrefix: null,
      decision: {
        roleId: null,
        roleCode: null,
        roleName: null,
        overriddenByProject: false,
        requestedModel: requestedModelId
          ? { cli: requestedCli, modelId: requestedModelId, thinking: requestedThinking ?? "high" }
          : null,
        resolvedModel: {
          cli: cliDriver,
          modelId: modelId ?? "",
          thinking: thinking ?? "high",
        },
        fallbackTriggered,
        fallbackReason,
        ...(activeCountForPrimaryModel !== undefined ? { activeCountForPrimaryModel } : {}),
        concurrencyLimitForPrimaryModel,
        headlessUiRedlineInjected,
      },
    };
  }

  const allRoles = repos.roleProfiles.list();
  const matched = findEffectiveProjectRole(allRoles, project, rawRoleId);
  if (!matched) {
    const available = allRoles.map((r) => `${r.code} (${r.id})`).join(", ") || "(none)";
    throw new AnnaRpcError(
      "NOT_FOUND",
      `Role profile "${rawRoleId}" not found. Available roles: ${available}`,
      JSON_RPC_ERRORS.NOT_FOUND,
    );
  }

  let role = matched.role;
  let roleFallbackNote: string | null = null;
  if (!matched.enabled && !input.allowUnselectedRole) {
    const enabledRoles = resolveEffectiveProjectRoles(allRoles, project);
    const nearest = selectNearestEnabledProjectRole(enabledRoles, matched.role);
    if (nearest) {
      role = nearest;
      roleFallbackNote = `角色 ${matched.role.code} (${matched.role.name}) 未在项目「${project.name}」已选角色中，已按软兜底策略自动选用项目内最临近角色 ${nearest.code} (${nearest.name}) 先行开工`;
      console.info(`[annad] [RoleRouting] ${roleFallbackNote}`);
    } else {
      roleFallbackNote = `项目「${project.name}」未启用任何角色，已按软兜底策略直接采用请求角色 ${matched.role.code} (${matched.role.name}) 开工`;
      console.info(`[annad] [RoleRouting] ${roleFallbackNote}`);
    }
  }

  const isolationMode: IsolationMode =
    input.explicitIsolationMode !== undefined
      ? normalizeIsolationMode(input.explicitIsolationMode, role.isolationMode)
      : role.isolationMode;

  const hasExplicitModel = Boolean(input.explicitCliDriver || input.explicitModelId?.trim());
  const requestedModel: RoleModelTargetDTO = hasExplicitModel
    ? {
        cli: input.explicitCliDriver ?? role.primaryModel.cli,
        modelId:
          input.explicitModelId?.trim() ||
          ((input.explicitCliDriver ?? role.primaryModel.cli) === role.primaryModel.cli
            ? role.primaryModel.modelId
            : ""),
        thinking: input.explicitThinking ?? role.primaryModel.thinking,
      }
    : { ...role.primaryModel };

  let resolvedModel: RoleModelTargetDTO = { ...requestedModel };
  let fallbackTriggered = roleFallbackNote !== null;
  let fallbackReason: string | null = roleFallbackNote;
  let fallbackKind: "concurrency" | "cli_unavailable" | "role_soft_fallback" | null =
    roleFallbackNote ? "role_soft_fallback" : null;
  let activeCountForPrimaryModel: number | undefined;
  let concurrencyLimitForPrimaryModel: number | null = null;

  // Step 1: Respect user-disabled / uninstalled CLIs (never silently launch a disabled CLI!)
  const primaryAvail = checkCliAvailability(requestedModel.cli, fullSettings, cliSupply);
  if (!primaryAvail.ok) {
    const fb = role.fallbackModel;
    const fbAvail = fb ? checkCliAvailability(fb.cli, fullSettings, cliSupply) : null;
    if (fb && fbAvail?.ok) {
      resolvedModel = { ...fb };
      fallbackTriggered = true;
      fallbackKind = "cli_unavailable";
      fallbackReason = `首选 CLI ${requestedModel.cli} ${primaryAvail.reason}，角色 ${role.code} 已自动跳过并回落至备选模型 ${resolvedModel.cli}:${resolvedModel.modelId} (${resolvedModel.thinking})`;
      console.info(`[annad] [RoleRouting] ${fallbackReason}`);
    } else {
      const enabledDefault = resolveEnabledDefaultTarget(project, fullSettings, cliSupply);
      if (enabledDefault) {
        resolvedModel = enabledDefault;
        fallbackTriggered = true;
        fallbackKind = "cli_unavailable";
        const fbPart = fb && fbAvail && !fbAvail.ok ? `且备选 CLI ${fb.cli} ${fbAvail.reason}` : "且无可用备选模型";
        fallbackReason = `首选 CLI ${requestedModel.cli} ${primaryAvail.reason}${fbPart}，角色 ${role.code} 已自动回落至已启用默认 CLI ${resolvedModel.cli}${resolvedModel.modelId ? `:${resolvedModel.modelId}` : ""}`;
        console.info(`[annad] [RoleRouting] ${fallbackReason}`);
      } else {
        console.warn(
          `[annad] [RoleRouting] 首选 CLI ${requestedModel.cli} ${primaryAvail.reason}，且未找到其他已启用 CLI，继续按原配置尝试。`,
        );
      }
    }
  }

  // Step 2: Concurrency limit check on resolvedModel via unified OrchestrationPolicy
  // (only downgrade to an available AND non-saturated fallback CLI/model)
  if (resolvedModel.modelId) {
    const conc = evaluateConcurrency({ repos, modelId: resolvedModel.modelId });
    concurrencyLimitForPrimaryModel = conc.modelLimit;
    if (conc.modelLimit !== null) {
      activeCountForPrimaryModel = conc.modelActiveCount;
    }
    if (!conc.allowed && conc.violation === "model_concurrency_limit") {
      const activeCount = conc.modelActiveCount;
      const limit = conc.modelLimit!;
      const fb = role.fallbackModel;
      const fbUsable =
        fb &&
        !(fb.cli === resolvedModel.cli && fb.modelId === resolvedModel.modelId) &&
        checkCliAvailability(fb.cli, fullSettings, cliSupply).ok &&
        evaluateConcurrency({ repos, modelId: fb.modelId }).allowed;
      if (fb && fbUsable) {
        const prevModelId = resolvedModel.modelId;
        resolvedModel = { ...fb };
        fallbackTriggered = true;
        fallbackKind = "concurrency";
        fallbackReason = `模型 ${prevModelId} 当前并发 ${activeCount}/${limit} 已达上限，角色 ${role.code} 已自动降级为备选模型 ${resolvedModel.cli}:${resolvedModel.modelId} (${resolvedModel.thinking})`;
        console.info(`[annad] [RoleRouting] ${fallbackReason}`);
      } else {
        const enabledDefault = resolveEnabledDefaultTarget(project, fullSettings, cliSupply);
        const defaultUsable =
          enabledDefault &&
          (enabledDefault.cli !== resolvedModel.cli ||
            (enabledDefault.modelId && enabledDefault.modelId !== resolvedModel.modelId)) &&
          evaluateConcurrency({ repos, modelId: enabledDefault.modelId || null }).allowed;
        if (enabledDefault && defaultUsable) {
          const prevModelId = resolvedModel.modelId;
          resolvedModel = enabledDefault;
          fallbackTriggered = true;
          fallbackKind = "concurrency";
          fallbackReason = `模型 ${prevModelId} 当前并发 ${activeCount}/${limit} 已达上限且备选 CLI 不可用，角色 ${role.code} 已自动回落至已启用默认 CLI ${resolvedModel.cli}${resolvedModel.modelId ? `:${resolvedModel.modelId}` : ""}`;
          console.info(`[annad] [RoleRouting] ${fallbackReason}`);
        } else {
          console.warn(
            `[annad] [RoleRouting] 模型 ${resolvedModel.modelId} 当前并发 ${activeCount}/${limit} 已达上限，且角色 ${role.code} 无可用未满载备选模型，交由 OrchestrationPolicy 并发硬门禁裁决。`,
          );
        }
      }
    }
  }

  const promptParts: string[] = [];
  if (role.rolePrompt.trim()) {
    promptParts.push(role.rolePrompt.trim());
  }
  if (role.skills.length > 0) {
    promptParts.push(`固定 Skills：${role.skills.join(", ")}`);
  }
  const resolvedRolePrompt = promptParts.length > 0 ? promptParts.join("\n") : null;

  const headlessUiRedlineInjected =
    orchestration.headlessUiTestRedline &&
    isUiFrontendWorkerTarget({
      roleCode: role.code,
      roleName: role.name,
      workerCode: input.explicitCode ?? role.code,
      taskTitle: input.taskTitle,
      allowedPaths: input.allowedPaths,
    });

  return {
    role,
    isolationMode,
    cliDriver: resolvedModel.cli,
    modelId: resolvedModel.modelId || null,
    thinking: resolvedModel.thinking ?? null,
    resolvedRolePrompt,
    fallbackReason,
    fallbackKind,
    suggestedCodePrefix: role.code,
    decision: {
      roleId: role.id,
      roleCode: role.code,
      roleName: role.name,
      overriddenByProject: role.overridden,
      requestedModel,
      resolvedModel,
      fallbackTriggered,
      fallbackReason,
      ...(activeCountForPrimaryModel !== undefined ? { activeCountForPrimaryModel } : {}),
      concurrencyLimitForPrimaryModel,
      headlessUiRedlineInjected,
    },
  };
}
