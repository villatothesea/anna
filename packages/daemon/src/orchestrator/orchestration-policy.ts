import { createHash } from "node:crypto";
import {
  DEFAULT_ORCHESTRATION_SETTINGS,
  findEffectiveProjectRole,
  lookupModelConcurrencyLimit,
  normalizeOrchestrationSettings,
  resolveEffectiveProjectRoles,
  sanitizeRoleAllowedPaths,
  selectDefaultEnabledProjectRole,
  selectNearestEnabledProjectRole,
  type AgentRole,
  type CliDriverId,
  type DecisionApprovalBindingDTO,
  type DecisionCardDTO,
  type EffectiveProjectRoleDTO,
  type IsolationMode,
  type MergePolicy,
  type ReleaseMode,
  type ReleaseProfileKind,
  type RoleModelTargetDTO,
  type SubAgentDTO,
  type ThinkingLevel,
} from "@anna/shared";
import type { ProjectRecord, Repositories } from "../db/repos/index.ts";
import { McpToolError } from "../mcp/errors.ts";
import { normalizeScopePattern } from "../worktree/scope-fence.ts";

// ============================================================================
// OrchestrationPolicy — Unified Hard Governance Layer (C-189)
//
// Consolidates all code-level orchestration guardrails into a single auditable
// policy module so discipline no longer depends on LLM memory or scattered patches:
//   1. Role Whitelist, Model Override & Directory/Domain Boundary (`spawn` + `send`)
//   2. 4-Level Slot Reuse & Anti-Duplicate State Machine
//   3. Global & Per-Model Concurrency Hard Gate (`spawn` + `send` wake)
//   4. Mode A (`batch_on_release`) Formal Release Confirmation Lock
// ============================================================================

export type OrchestrationPolicyViolationCode =
  | "INVALID_APPROVAL_DECISION"
  | "APPROVAL_DECISION_PENDING"
  | "APPROVAL_DECISION_REJECTED"
  | "ROLE_BOUNDARY_VIOLATION"
  | "ROLE_NOT_FOUND"
  | "MODEL_OVERRIDE_NOT_ALLOWED"
  | "ROLE_DOMAIN_BOUNDARY_VIOLATION"
  | "DUPLICATE_WORKER_SLOT"
  | "IDLE_SLOT_REUSE_REQUIRED"
  | "CONCURRENCY_LIMIT_EXCEEDED"
  | "MERGE_CONFIRMATION_REQUIRED"
  | "RELEASE_CONFIRMATION_REQUIRED"
  | "RELEASE_APPROVAL_TOKEN_REQUIRED"
  | "APPROVAL_TOKEN_EXPIRED"
  | "APPROVAL_TOKEN_ALREADY_CONSUMED"
  | "APPROVAL_TOKEN_HASH_MISMATCH"
  | "APPROVAL_TOKEN_BINDING_REQUIRED";

export type PolicyRepos = Pick<
  Repositories,
  "roleProfiles" | "decisions" | "subAgents" | "settings"
>;

export interface PolicyApprovalInput {
  approvedDecisionId?: string | null;
  userConfirmedOverride?: boolean;
}

export interface PolicyApprovalResult {
  overrideApproved: boolean;
  source: "none" | "decision_card" | "explicit_user_flag";
  decision?: DecisionCardDTO;
}

export type ScopePathDomain = "ui" | "backend" | "shared" | "other";

export type SlotReuseLevel =
  | "level_1_exact_code"
  | "level_2_same_role_idle"
  | "level_3_parallel_isolation"
  | "level_4_cold_pool";

export type SlotReuseAction = "reuse_idle_slot" | "spawn_parallel" | "spawn_new" | "reject";

export interface SlotReuseEvaluation {
  action: SlotReuseAction;
  level: SlotReuseLevel;
  targetWorker?: SubAgentDTO;
  existingActiveWorkers: SubAgentDTO[];
  reusableWorkers: SubAgentDTO[];
  concurrencyHint?: string;
  reason?: string;
  rejectionCode?: "DUPLICATE_WORKER_SLOT" | "IDLE_SLOT_REUSE_REQUIRED";
}

export interface ConcurrencyCheckResult {
  allowed: boolean;
  skippedAlreadyActive?: boolean;
  globalActiveCount: number;
  globalLimit: number | null;
  modelId: string | null;
  modelActiveCount: number;
  modelLimit: number | null;
  violation?: "global_concurrency_limit" | "model_concurrency_limit";
}

export interface ReleaseConfirmationAudit {
  releaseMode: ReleaseMode;
  source: "rpc_owner" | "auto_on_merge" | "decision_card" | "explicit_user_flag";
  approvedDecisionId?: string;
  confirmationNote?: string;
  verifiedAt: number;
}

export interface MergePolicyEvaluation {
  mergePolicy: MergePolicy;
  source: "rpc_owner" | "auto_small_fix" | "decision_card" | "explicit_user_flag";
  approvedDecisionId?: string;
  confirmationNote?: string;
  verifiedAt: number;
}

export interface SpawnRoleAndDomainEvaluation {
  overrideApproved: boolean;
  approvalSource: PolicyApprovalResult["source"];
  matchedRole: EffectiveProjectRoleDTO | null;
  /** True when `roleFallbackTimeoutMinutes === 0` soft-fell back to the nearest enabled project role. */
  softFallbackApplied?: boolean;
  /** Effective role ID resolved after soft-fallback (or null when role-less). */
  effectiveRoleId?: string | null;
  /**
   * Effective `allowedPaths` after applying role-level domain defaults:
   * - If caller omitted `allowedPaths` and the role configures explicit `allowedPaths`, auto-scopes to the role's domain.
   * - Otherwise preserves caller's `allowedPaths` (or `undefined` so downstream defaults to `["**"]`).
   */
  effectiveAllowedPaths?: string[];
  autoScopedFromRole: boolean;
}

const REJECT_DECISION_OPTION_RE = /^(?:reject|deny|cancel|abort|decline|no)(?:[_\-\s]|$)/i;
const TERMINAL_WORKER_STATUSES = new Set<string>(["ok", "discarded", "archived", "pending_gc"]);
const IN_FLIGHT_WORKER_STATUSES = new Set<string>(["running", "provisioning", "queued"]);

const UI_DOMAIN_PREFIX_RE = /^(?:apps\/(?:desktop|mobile|mobile-demo|website)|web\/|frontend\/|ui\/)(?:$|\/)/i;
const UI_DOMAIN_EXT_RE = /\.(?:tsx|jsx|css|scss|less|html|svg)$/i;
const BACKEND_DOMAIN_PREFIX_RE =
  /^(?:packages\/daemon|server\/|backend\/|api\/|services\/|prisma\/|migrations\/)(?:$|\/)/i;
const SHARED_DOMAIN_PREFIX_RE = /^(?:packages\/shared|docs\/|scripts\/)(?:$|\/)/i;

function normalizeModelToken(raw: string | null | undefined): string {
  return (raw ?? "").trim().toLowerCase();
}

function isActiveWorker(worker: SubAgentDTO): boolean {
  return worker.archivedAt == null && !TERMINAL_WORKER_STATUSES.has(worker.status);
}

function matchesRoleModelTarget(
  target: RoleModelTargetDTO | null | undefined,
  explicitCliDriver: CliDriverId | undefined,
  explicitModelId: string | undefined,
  defaultCli: CliDriverId,
): boolean {
  if (!target) return false;
  const trimmedModel = explicitModelId?.trim() ?? "";
  if (explicitCliDriver && trimmedModel) {
    return (
      target.cli === explicitCliDriver &&
      normalizeModelToken(target.modelId) === normalizeModelToken(trimmedModel)
    );
  }
  if (trimmedModel) {
    return (
      target.cli === defaultCli &&
      normalizeModelToken(target.modelId) === normalizeModelToken(trimmedModel)
    );
  }
  if (explicitCliDriver) {
    return target.cli === explicitCliDriver;
  }
  return true;
}

function normalizePathSegments(pattern: string): string[] | null {
  const norm = normalizeScopePattern(pattern);
  if (!norm) return null;
  const segs = norm.split("/").filter((s) => s.length > 0);
  if (segs.some((s) => s === "..")) return null;
  return segs;
}

function segmentCovers(allowSeg: string, reqSeg: string, caseInsensitive: boolean): boolean {
  const a = caseInsensitive ? allowSeg.toLowerCase() : allowSeg;
  const r = caseInsensitive ? reqSeg.toLowerCase() : reqSeg;
  if (a === r) return true;
  if (a === "*" || a === "**") return r !== "**";
  if (r === "*" || r === "**") return false;
  if (!r.includes("*") && !r.includes("?") && !r.includes("[")) {
    return new Bun.Glob(a).match(r);
  }
  // Wildcard-to-wildcard containment: e.g. allow `*.ts` covers req `foo*.ts` or `bar-*.ts`
  if (a.includes("*")) {
    const [prefix = "", ...rest] = a.split("*");
    const suffix = rest.length === 1 ? rest[0]! : "";
    if (rest.length === 1 && r.startsWith(prefix) && r.endsWith(suffix) && r.length >= prefix.length + suffix.length) {
      return true;
    }
  }
  return false;
}

function segmentsCoveredBy(
  reqSegs: readonly string[],
  allowSegs: readonly string[],
  ri: number,
  ai: number,
  caseInsensitive: boolean,
): boolean {
  if (ai === allowSegs.length) {
    return ri === reqSegs.length;
  }
  const allowSeg = allowSegs[ai]!;
  if (allowSeg === "**") {
    // Trailing `**` covers any remaining segments (0 or more)
    if (ai === allowSegs.length - 1) return true;
    for (let nextRi = ri; nextRi <= reqSegs.length; nextRi += 1) {
      if (segmentsCoveredBy(reqSegs, allowSegs, nextRi, ai + 1, caseInsensitive)) {
        return true;
      }
    }
    return false;
  }
  if (ri === reqSegs.length) {
    // `packages/daemon` (directory) is covered by `packages/daemon/**`
    return allowSeg === "**" && ai === allowSegs.length - 1;
  }
  const reqSeg = reqSegs[ri]!;
  if (reqSeg === "**") {
    return false;
  }
  if (!segmentCovers(allowSeg, reqSeg, caseInsensitive)) {
    return false;
  }
  return segmentsCoveredBy(reqSegs, allowSegs, ri + 1, ai + 1, caseInsensitive);
}

/**
 * Checks whether a single requested `allowedPaths` glob/prefix pattern is strictly contained
 * within at least one pattern in `allowedPatterns`.
 * - Rejects `..` path traversal.
 * - `["**"]` or empty `allowedPatterns` means open domain (always covered).
 * - A requested `"**"` is ONLY covered if `allowedPatterns` itself contains `"**"`.
 */
export function isScopePatternCoveredBy(
  requestedPattern: string,
  allowedPatterns: readonly string[],
): boolean {
  const normalizedAllowed = allowedPatterns
    .map(normalizeScopePattern)
    .filter((p) => p.length > 0);
  if (normalizedAllowed.length === 0 || normalizedAllowed.includes("**")) {
    return true;
  }
  const reqSegs = normalizePathSegments(requestedPattern);
  if (!reqSegs || reqSegs.length === 0) return false;
  if (reqSegs.length === 1 && reqSegs[0] === "**") {
    return false;
  }

  const caseInsensitive = process.platform === "win32";
  for (const allow of normalizedAllowed) {
    const allowSegs = normalizePathSegments(allow);
    if (!allowSegs || allowSegs.length === 0) continue;
    if (segmentsCoveredBy(reqSegs, allowSegs, 0, 0, caseInsensitive)) {
      return true;
    }
    // Special case: `packages/daemon` (without trailing slash) covered by `packages/daemon/**`
    if (
      allowSegs.length === reqSegs.length + 1 &&
      allowSegs[allowSegs.length - 1] === "**" &&
      segmentsCoveredBy(reqSegs, allowSegs.slice(0, -1), 0, 0, caseInsensitive)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Returns every requested pattern that falls outside `allowedPatterns`.
 */
export function findDisallowedScopePatterns(
  requestedPatterns: readonly string[],
  allowedPatterns: readonly string[],
): string[] {
  const normalizedAllowed = allowedPatterns
    .map(normalizeScopePattern)
    .filter((p) => p.length > 0);
  if (normalizedAllowed.length === 0 || normalizedAllowed.includes("**")) {
    return [];
  }
  const violations: string[] = [];
  for (const raw of requestedPatterns) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (!isScopePatternCoveredBy(trimmed, normalizedAllowed)) {
      violations.push(trimmed);
    }
  }
  return violations;
}

/**
 * Lightweight path domain classifier used ONLY when a project explicitly splits
 * `role_worker` + `role_ui_designer` in `enabledRoles` without custom `allowedPaths`.
 */
export function classifyScopePathDomain(pattern: string): ScopePathDomain {
  const norm = normalizeScopePattern(pattern);
  if (!norm || norm === "**" || norm === "*") return "other";
  if (UI_DOMAIN_PREFIX_RE.test(norm) || UI_DOMAIN_EXT_RE.test(norm)) {
    return "ui";
  }
  if (BACKEND_DOMAIN_PREFIX_RE.test(norm)) {
    return "backend";
  }
  if (SHARED_DOMAIN_PREFIX_RE.test(norm)) {
    return "shared";
  }
  return "other";
}

/**
 * Verifies an explicit `approvedDecisionId` or `userConfirmedOverride` authorization.
 */
export function verifyApprovalDecision(input: {
  decisionsRepo: Pick<Repositories["decisions"], "getById">;
  project: Pick<ProjectRecord, "id" | "name">;
  approvedDecisionId?: string | null;
  userConfirmedOverride?: boolean;
  actionLabel?: string;
}): PolicyApprovalResult {
  const label = input.actionLabel ?? "越界派单";
  const rawDecisionId = input.approvedDecisionId?.trim() ?? "";

  if (rawDecisionId) {
    const decision = input.decisionsRepo.getById(rawDecisionId);
    if (!decision) {
      throw new McpToolError(
        "FORBIDDEN",
        `approvedDecisionId "${rawDecisionId}" 不存在，无法放行${label}。请先调用 anna_ask_decision 获用户同意。`,
        {
          hint: "请先调用 anna_ask_decision 获用户同意，再传入返回的 decisionId。",
          details: {
            code: "INVALID_APPROVAL_DECISION" satisfies OrchestrationPolicyViolationCode,
            approvedDecisionId: rawDecisionId,
            requiredAction: "anna_ask_decision",
          },
        },
      );
    }
    if (decision.projectId !== input.project.id) {
      throw new McpToolError(
        "FORBIDDEN",
        `approvedDecisionId "${rawDecisionId}" 不属于当前项目「${input.project.name}」，无法用于本次${label}放行。`,
        {
          hint: "请使用当前项目的已批准决策卡 ID。",
          details: {
            code: "INVALID_APPROVAL_DECISION" satisfies OrchestrationPolicyViolationCode,
            approvedDecisionId: rawDecisionId,
            requiredAction: "anna_ask_decision",
          },
        },
      );
    }
    if (decision.status !== "resolved" || !decision.chosenOptionId) {
      throw new McpToolError(
        "FORBIDDEN",
        `决策卡 ${rawDecisionId} 尚未获得用户批准（status=${decision.status}），无法放行${label}。`,
        {
          hint: "请等待用户在决策卡上确认后再重试。",
          details: {
            code: "APPROVAL_DECISION_PENDING" satisfies OrchestrationPolicyViolationCode,
            approvedDecisionId: rawDecisionId,
            status: decision.status,
            requiredAction: "wait_user_decision",
          },
        },
      );
    }
    if (REJECT_DECISION_OPTION_RE.test(decision.chosenOptionId.trim())) {
      throw new McpToolError(
        "FORBIDDEN",
        `决策卡 ${rawDecisionId} 已被用户拒绝（chosenOptionId=${decision.chosenOptionId}），禁止${label}。`,
        {
          details: {
            code: "APPROVAL_DECISION_REJECTED" satisfies OrchestrationPolicyViolationCode,
            approvedDecisionId: rawDecisionId,
            chosenOptionId: decision.chosenOptionId,
          },
        },
      );
    }
    return { overrideApproved: true, source: "decision_card", decision };
  }

  if (input.userConfirmedOverride === true) {
    return { overrideApproved: true, source: "explicit_user_flag" };
  }

  return { overrideApproved: false, source: "none" };
}

function hasRestrictedAllowedPaths(paths: readonly string[] | null | undefined): boolean {
  if (!paths || paths.length === 0) return false;
  const norm = paths.map(normalizeScopePattern).filter((p) => p.length > 0);
  return norm.length > 0 && !norm.includes("**");
}

function findSuggestedRolesForPaths(
  enabledRoles: readonly EffectiveProjectRoleDTO[],
  violatingPaths: readonly string[],
  excludeRoleId: string,
): Array<{ id: string; code: string; name: string; allowedPaths: string[] }> {
  const out: Array<{ id: string; code: string; name: string; allowedPaths: string[] }> = [];
  for (const cand of enabledRoles) {
    if (cand.id === excludeRoleId) continue;
    if (!cand.toolPolicy.allowWriteFiles) continue;
    if (hasRestrictedAllowedPaths(cand.allowedPaths)) {
      if (findDisallowedScopePatterns(violatingPaths, cand.allowedPaths).length === 0) {
        out.push({ id: cand.id, code: cand.code, name: cand.name, allowedPaths: cand.allowedPaths });
      }
    }
  }
  return out;
}

function assertRoleDomainPathsAllowed(input: {
  project: ProjectRecord;
  role: EffectiveProjectRoleDTO;
  enabledRoles: readonly EffectiveProjectRoleDTO[];
  hasExplicitEnabledRoles: boolean;
  requestedPaths: readonly string[] | undefined;
  overrideApproved: boolean;
  operation: "spawn" | "send";
}): { effectiveAllowedPaths?: string[]; autoScopedFromRole: boolean } {
  const { project, role, enabledRoles, hasExplicitEnabledRoles, requestedPaths, overrideApproved, operation } = input;
  const roleAllowed = sanitizeRoleAllowedPaths(role.allowedPaths);
  const roleHasExplicitDomain = hasRestrictedAllowedPaths(roleAllowed);

  const cleanedRequested = sanitizeRoleAllowedPaths(requestedPaths ?? []);

  // 1. Role has explicit directory/domain allowlist (`role.allowedPaths` / `project.roleOverrides[role].allowedPaths`)
  if (roleHasExplicitDomain) {
    if (cleanedRequested.length === 0) {
      // On spawn with omitted allowedPaths, auto-scope to the role's configured domain!
      return operation === "spawn"
        ? { effectiveAllowedPaths: [...roleAllowed], autoScopedFromRole: true }
        : { effectiveAllowedPaths: undefined, autoScopedFromRole: false };
    }
    const violations = findDisallowedScopePatterns(cleanedRequested, roleAllowed);
    if (violations.length > 0 && !overrideApproved) {
      const suggestedRoles = findSuggestedRolesForPaths(enabledRoles, violations, role.id);
      const suggestText =
        suggestedRoles.length > 0
          ? `；建议改派匹配角色：${suggestedRoles.map((r) => `${r.code}(${r.id})`).join(", ")}`
          : "";
      throw new McpToolError(
        "FORBIDDEN",
        `角色 ${role.code}（${role.name}）的目录边界为 ${JSON.stringify(roleAllowed)}，禁止${operation === "spawn" ? "派单" : "扩展目录"}至越界路径 ${JSON.stringify(violations)}${suggestText}。如需跨界操作，请改派对应角色或先经用户批准。`,
        {
          hint:
            suggestedRoles.length > 0
              ? `请改派 ${suggestedRoles.map((r) => r.code).join(" / ")}，或先调用 anna_ask_decision 获用户批准后再携带 approvedDecisionId 重试。`
              : "请将 allowedPaths 收敛在角色目录边界内，或先调用 anna_ask_decision 获用户批准后再携带 approvedDecisionId 重试。",
          details: {
            code: "ROLE_DOMAIN_BOUNDARY_VIOLATION" satisfies OrchestrationPolicyViolationCode,
            violation: "path_outside_role_domain",
            operation,
            projectId: project.id,
            roleId: role.id,
            roleCode: role.code,
            roleAllowedPaths: roleAllowed,
            requestedPaths: cleanedRequested,
            violatingPaths: violations,
            suggestedRoles,
            requiredAction: suggestedRoles.length > 0 ? "switch_role_or_ask_decision" : "anna_ask_decision",
          },
        },
      );
    }
    return { effectiveAllowedPaths: cleanedRequested, autoScopedFromRole: false };
  }

  // 2. Smooth implicit cross-domain guard ONLY when the project explicitly configures `enabledRoles`
  //    splitting BOTH `role_worker` and `role_ui_designer` AND caller passes concrete non-`**` paths.
  //    Existing projects without explicit `enabledRoles` or without concrete paths remain 100% unaffected.
  if (
    hasExplicitEnabledRoles &&
    cleanedRequested.length > 0 &&
    !cleanedRequested.some((p) => normalizeScopePattern(p) === "**") &&
    !overrideApproved
  ) {
    const hasUiRole = enabledRoles.some((r) => r.id === "role_ui_designer");
    const hasWorkerRole = enabledRoles.some((r) => r.id === "role_worker");
    if (hasUiRole && hasWorkerRole) {
      const domains = cleanedRequested.map(classifyScopePathDomain);
      if (role.id === "role_worker" && domains.every((d) => d === "ui")) {
        const uiRole = enabledRoles.find((r) => r.id === "role_ui_designer")!;
        throw new McpToolError(
          "FORBIDDEN",
          `角色 ${role.code}（${role.name}）不可跨界修改纯前端/官网 UI 路径 ${JSON.stringify(cleanedRequested)}；项目「${project.name}」已启用专职 UI 角色 ${uiRole.code}（${uiRole.id}），请改派 ${uiRole.code} 或经用户批准后放行。`,
          {
            hint: `请改派 roleId="${uiRole.code}" 处理桌面/移动端/官网 UI 任务，或先调用 anna_ask_decision 获用户批准后携带 approvedDecisionId 重试。`,
            details: {
              code: "ROLE_DOMAIN_BOUNDARY_VIOLATION" satisfies OrchestrationPolicyViolationCode,
              violation: "cross_domain_role_mismatch",
              operation,
              projectId: project.id,
              roleId: role.id,
              roleCode: role.code,
              requestedPaths: cleanedRequested,
              violatingPaths: cleanedRequested,
              suggestedRoles: [{ id: uiRole.id, code: uiRole.code, name: uiRole.name, allowedPaths: uiRole.allowedPaths }],
              requiredAction: "switch_role_or_ask_decision",
            },
          },
        );
      }
      if (role.id === "role_ui_designer" && domains.every((d) => d === "backend")) {
        const beRole = enabledRoles.find((r) => r.id === "role_worker")!;
        throw new McpToolError(
          "FORBIDDEN",
          `角色 ${role.code}（${role.name}）不可跨界修改纯后端/守护进程路径 ${JSON.stringify(cleanedRequested)}；项目「${project.name}」已启用研发角色 ${beRole.code}（${beRole.id}），请改派 ${beRole.code} 或经用户批准后放行。`,
          {
            hint: `请改派 roleId="${beRole.code}" 处理后端/守护进程任务，或先调用 anna_ask_decision 获用户批准后携带 approvedDecisionId 重试。`,
            details: {
              code: "ROLE_DOMAIN_BOUNDARY_VIOLATION" satisfies OrchestrationPolicyViolationCode,
              violation: "cross_domain_role_mismatch",
              operation,
              projectId: project.id,
              roleId: role.id,
              roleCode: role.code,
              requestedPaths: cleanedRequested,
              violatingPaths: cleanedRequested,
              suggestedRoles: [{ id: beRole.id, code: beRole.code, name: beRole.name, allowedPaths: beRole.allowedPaths }],
              requiredAction: "switch_role_or_ask_decision",
            },
          },
        );
      }
    }
  }

  return {
    effectiveAllowedPaths: requestedPaths ? [...requestedPaths] : undefined,
    autoScopedFromRole: false,
  };
}

/**
 * Pillar 1: Unified Role Whitelist, Model Override & Directory/Domain Boundary Guardrail for `spawn`.
 */
export function evaluateSpawnRoleAndDomain(input: {
  repos: Pick<Repositories, "roleProfiles" | "decisions"> & Partial<Pick<Repositories, "settings">>;
  project: ProjectRecord;
  roleId?: string | null;
  explicitCliDriver?: CliDriverId;
  explicitModelId?: string | null;
  explicitIsolationMode?: IsolationMode;
  allowedPaths?: string[];
  approvedDecisionId?: string | null;
  userConfirmedOverride?: boolean;
}): SpawnRoleAndDomainEvaluation {
  const approval = verifyApprovalDecision({
    decisionsRepo: input.repos.decisions,
    project: input.project,
    approvedDecisionId: input.approvedDecisionId,
    userConfirmedOverride: input.userConfirmedOverride,
    actionLabel: "越界派单",
  });

  const overrideApproved = approval.overrideApproved;
  const allRoles = input.repos.roleProfiles.list();
  const hasEnabledRolesFence =
    Array.isArray(input.project.enabledRoles) && input.project.enabledRoles.length > 0;
  const enabledRoles = resolveEffectiveProjectRoles(allRoles, input.project);
  const rawRoleId = input.roleId?.trim() ?? "";
  const roleFallbackTimeoutMinutes = input.repos.settings
    ? normalizeOrchestrationSettings(
        input.repos.settings.getFullSettings().orchestrationSettings,
      ).roleFallbackTimeoutMinutes
    : DEFAULT_ORCHESTRATION_SETTINGS.roleFallbackTimeoutMinutes;
  const immediateSoftFallback = roleFallbackTimeoutMinutes === 0;

  let matchedRole: EffectiveProjectRoleDTO | null = null;
  let softFallbackApplied = false;

  // Rule 1: Non-empty project `enabledRoles` fence (honors `roleFallbackTimeoutMinutes === 0` immediate soft fallback!)
  if (hasEnabledRolesFence) {
    const enabledSummary = enabledRoles.map((r) => ({ id: r.id, code: r.code, name: r.name }));
    const enabledCodesText = enabledRoles.map((r) => `${r.code}(${r.id})`).join(", ");

    if (!rawRoleId) {
      if (!overrideApproved) {
        if (immediateSoftFallback && enabledRoles.length > 0) {
          matchedRole = selectDefaultEnabledProjectRole(enabledRoles);
          softFallbackApplied = matchedRole !== null;
        } else {
          throw new McpToolError(
            "FORBIDDEN",
            `项目「${input.project.name}」已启用角色白名单（${enabledCodesText}），调用 anna_spawn_worker 必须传入允许列表内的 roleId；如需越界直派，请先调用 anna_ask_decision 获用户同意。`,
            {
              hint: `请传入项目已启用角色之一（${enabledCodesText}），或先调用 anna_ask_decision 获用户批准后再携带 approvedDecisionId 重试。`,
              details: {
                code: "ROLE_BOUNDARY_VIOLATION" satisfies OrchestrationPolicyViolationCode,
                violation: "role_required",
                projectId: input.project.id,
                enabledRoles: enabledSummary,
                roleFallbackTimeoutMinutes,
                requiredAction: "anna_ask_decision",
              },
            },
          );
        }
      }
    } else {
      const matched = findEffectiveProjectRole(allRoles, input.project, rawRoleId);
      if (!matched) {
        throw new McpToolError(
          "NOT_FOUND",
          `Role profile "${rawRoleId}" not found. Enabled project roles: ${enabledCodesText || "(none)"}`,
          {
            details: {
              code: "ROLE_NOT_FOUND" satisfies OrchestrationPolicyViolationCode,
              requestedRoleId: rawRoleId,
              enabledRoles: enabledSummary,
            },
          },
        );
      }
      matchedRole = matched.role;
      if (!matched.enabled && !overrideApproved) {
        if (immediateSoftFallback && enabledRoles.length > 0) {
          const nearest = selectNearestEnabledProjectRole(enabledRoles, matched.role);
          if (nearest) {
            matchedRole = nearest;
            softFallbackApplied = true;
          }
        } else {
          throw new McpToolError(
            "FORBIDDEN",
            `角色 ${matched.role.code}（${matched.role.name}）不在项目「${input.project.name}」的已启用角色列表（${enabledCodesText}）中，后端已硬拦截。请先调用 anna_ask_decision 获用户同意后再派单。`,
            {
              hint: `请优先改选项目允许的角色（${enabledCodesText}），或先调用 anna_ask_decision(approveTeamMemberRoleId: "${matched.role.code}") 获用户同意后再携带 approvedDecisionId 重试。`,
              details: {
                code: "ROLE_BOUNDARY_VIOLATION" satisfies OrchestrationPolicyViolationCode,
                violation: "role_not_enabled",
                projectId: input.project.id,
                requestedRoleId: rawRoleId,
                requestedRoleCode: matched.role.code,
                enabledRoles: enabledSummary,
                roleFallbackTimeoutMinutes,
                requiredAction: "anna_ask_decision",
              },
            },
          );
        }
      }
    }
  } else if (rawRoleId) {
    const matched = findEffectiveProjectRole(allRoles, input.project, rawRoleId);
    if (matched) {
      matchedRole = matched.role;
    }
  }

  // Rule 2: Explicit cliDriver / modelId override outside role's primaryModel & fallbackModel
  const hasExplicitModelOverride = Boolean(
    input.explicitCliDriver !== undefined || input.explicitModelId?.trim(),
  );
  if (matchedRole && hasExplicitModelOverride) {
    const primary = matchedRole.primaryModel;
    const fallback = matchedRole.fallbackModel;
    const matchesPrimary = matchesRoleModelTarget(
      primary,
      input.explicitCliDriver,
      input.explicitModelId ?? undefined,
      primary.cli,
    );
    const matchesFallback = matchesRoleModelTarget(
      fallback,
      input.explicitCliDriver,
      input.explicitModelId ?? undefined,
      primary.cli,
    );
    if (!matchesPrimary && !matchesFallback && !overrideApproved) {
      const requestedCli = input.explicitCliDriver ?? primary.cli;
      const requestedModelId = input.explicitModelId?.trim() || null;
      const allowedList = [primary, ...(fallback ? [fallback] : [])];
      const allowedText = allowedList.map((m) => `${m.cli}:${m.modelId}`).join(" / ");
      throw new McpToolError(
        "FORBIDDEN",
        `角色 ${matchedRole.code} 不允许擅自覆写模型为 ${requestedCli}${requestedModelId ? `:${requestedModelId}` : ""}（仅允许首选/备选模型：${allowedText}），后端已硬拦截。请先经用户明确确认或调用 anna_ask_decision 获批后再放行。`,
        {
          hint: "请省略 cliDriver/modelId 按角色配置自动路由，或先调用 anna_ask_decision 获用户明确确认后再携带 approvedDecisionId / userConfirmedOverride 重试。",
          details: {
            code: "MODEL_OVERRIDE_NOT_ALLOWED" satisfies OrchestrationPolicyViolationCode,
            violation: "model_override_not_allowed",
            projectId: input.project.id,
            roleId: matchedRole.id,
            roleCode: matchedRole.code,
            requestedModel: { cli: requestedCli, modelId: requestedModelId },
            allowedModels: allowedList,
            requiredAction: "anna_ask_decision",
          },
        },
      );
    }
  }

  // Rule 3: Read-only role isolation guardrail (cannot escalate read-only direct role into worktree coding slot)
  if (
    matchedRole &&
    matchedRole.toolPolicy.allowWriteFiles === false &&
    input.explicitIsolationMode === "worktree" &&
    !overrideApproved
  ) {
    throw new McpToolError(
      "FORBIDDEN",
      `只读角色 ${matchedRole.code}（${matchedRole.name}，allowWriteFiles=false）禁止提权为 worktree 写入模式；如需代码修改请改派可写研发角色。`,
      {
        hint: `请省略 isolationMode（保持 ${matchedRole.isolationMode} 只读模式）或改派可写角色（如 WORKER）。`,
        details: {
          code: "ROLE_DOMAIN_BOUNDARY_VIOLATION" satisfies OrchestrationPolicyViolationCode,
          violation: "readonly_role_worktree_escalation",
          projectId: input.project.id,
          roleId: matchedRole.id,
          roleCode: matchedRole.code,
          requestedIsolationMode: input.explicitIsolationMode,
          requiredAction: "switch_role_or_ask_decision",
        },
      },
    );
  }

  // Rule 4: Role directory / domain boundary check & auto-scoping
  if (matchedRole) {
    const domainRes = assertRoleDomainPathsAllowed({
      project: input.project,
      role: matchedRole,
      enabledRoles,
      hasExplicitEnabledRoles: hasEnabledRolesFence,
      requestedPaths: input.allowedPaths,
      overrideApproved,
      operation: "spawn",
    });
    return {
      overrideApproved,
      approvalSource: approval.source,
      matchedRole,
      softFallbackApplied,
      effectiveRoleId: matchedRole.id,
      effectiveAllowedPaths: domainRes.effectiveAllowedPaths,
      autoScopedFromRole: domainRes.autoScopedFromRole,
    };
  }

  return {
    overrideApproved,
    approvalSource: approval.source,
    matchedRole: null,
    softFallbackApplied: false,
    effectiveRoleId: null,
    effectiveAllowedPaths: input.allowedPaths,
    autoScopedFromRole: false,
  };
}

/**
 * Pillar 1 (Send Path): Validates `addAllowedPaths` on `anna_send_to_worker` against the Worker's bound role domain.
 */
export function evaluateSendDomainBoundary(input: {
  repos: Pick<Repositories, "roleProfiles" | "decisions">;
  project: ProjectRecord;
  subAgent: Pick<SubAgentDTO, "id" | "code" | "roleId">;
  addAllowedPaths?: string[];
  approvedDecisionId?: string | null;
  userConfirmedOverride?: boolean;
}): PolicyApprovalResult {
  const cleaned = sanitizeRoleAllowedPaths(input.addAllowedPaths ?? []);
  if (cleaned.length === 0 || !input.subAgent.roleId) {
    return { overrideApproved: false, source: "none" };
  }

  const approval = verifyApprovalDecision({
    decisionsRepo: input.repos.decisions,
    project: input.project,
    approvedDecisionId: input.approvedDecisionId,
    userConfirmedOverride: input.userConfirmedOverride,
    actionLabel: "扩展目录边界",
  });

  const allRoles = input.repos.roleProfiles.list();
  const matched = findEffectiveProjectRole(allRoles, input.project, input.subAgent.roleId);
  if (!matched) return approval;

  const hasEnabledRolesFence =
    Array.isArray(input.project.enabledRoles) && input.project.enabledRoles.length > 0;
  const enabledRoles = resolveEffectiveProjectRoles(allRoles, input.project);

  if (matched.role.toolPolicy.allowWriteFiles === false && !approval.overrideApproved) {
    throw new McpToolError(
      "FORBIDDEN",
      `Worker ${input.subAgent.code} 绑定只读角色 ${matched.role.code}（allowWriteFiles=false），禁止通过 addAllowedPaths 扩展写入目录。`,
      {
        hint: "只读审计/评审角色不支持扩展写入目录；如需改码请派发可写研发角色。",
        details: {
          code: "ROLE_DOMAIN_BOUNDARY_VIOLATION" satisfies OrchestrationPolicyViolationCode,
          violation: "readonly_role_write_scope_expansion",
          operation: "send",
          projectId: input.project.id,
          subAgentId: input.subAgent.id,
          roleId: matched.role.id,
          roleCode: matched.role.code,
          requestedPaths: cleaned,
          requiredAction: "switch_role_or_ask_decision",
        },
      },
    );
  }

  assertRoleDomainPathsAllowed({
    project: input.project,
    role: matched.role,
    enabledRoles,
    hasExplicitEnabledRoles: hasEnabledRolesFence,
    requestedPaths: cleaned,
    overrideApproved: approval.overrideApproved,
    operation: "send",
  });

  return approval;
}

/**
 * Pillar 2: 4-Level Slot Reuse & Anti-Duplicate State Machine.
 *
 *  - Level 1 (`level_1_exact_code`): Exact active `code` collision
 *      - busy / dirty / incompatible existing slot -> HARD REJECT (`DUPLICATE_WORKER_SLOT`)
 *      - clean `waiting` slot -> AUTO-REUSE (`reuse_idle_slot`) or REJECT (`IDLE_SLOT_REUSE_REQUIRED`)
 *  - Level 2 (`level_2_same_role_idle`): Same-role clean `waiting` slot exists (and not DAG/arena/forceNewSlot)
 *      - AUTO-REUSE (`reuse_idle_slot`) or REJECT (`IDLE_SLOT_REUSE_REQUIRED`) — never silently spawns a duplicate!
 *  - Level 3 (`level_3_parallel_isolation`): All same-role slots busy/dirty/review or explicit parallel isolation
 *      - SPAWN PARALLEL (`spawn_parallel`) with structured `concurrencyHint`
 *  - Level 4 (`level_4_cold_pool`): No existing active slots
 *      - SPAWN NEW (`spawn_new`)
 */
export function evaluateSlotReuse(input: {
  project: Pick<ProjectRecord, "id" | "name">;
  activeWorkers: readonly SubAgentDTO[];
  resolvedRoleId: string | null;
  requestedCode?: string | null;
  isolationMode: IsolationMode;
  cliDriver: CliDriverId;
  modelId: string | null;
  thinking: ThinkingLevel | null;
  explicitModelOverride?: boolean;
  bypassOrchestrator?: boolean;
  agentRole?: AgentRole;
  dependsOn?: readonly string[];
  handoffFromAgentIds?: readonly string[];
  arenaId?: string | null;
  forceNewSlot?: boolean;
  /** Default `"auto_reuse"`: transparently reuse clean `waiting` slot via freshSession; `"reject"` hard-errors instead. */
  onIdleSlotMatch?: "auto_reuse" | "reject";
  /** When true (default), throws `McpToolError("INVALID_WORKER_STATE")` on `"reject"` decisions. */
  throwOnReject?: boolean;
}): SlotReuseEvaluation {
  const existingActiveWorkers = input.activeWorkers.filter(isActiveWorker);
  const reusableWorkers = existingActiveWorkers.filter(
    (w) => w.status === "waiting" || w.status === "review",
  );
  const onIdleSlotMatch = input.onIdleSlotMatch ?? "auto_reuse";
  const throwOnReject = input.throwOnReject !== false;
  const trimmedCode = input.requestedCode?.trim() ?? "";

  const isCleanIdleCandidate = (w: SubAgentDTO): boolean => {
    if (w.status !== "waiting") return false;
    if (w.archivedAt != null) return false;
    if (w.activeReleaseId) return false;
    if ((w.isolationMode ?? "worktree") !== input.isolationMode) return false;
    if (Boolean(w.bypassOrchestrator) !== Boolean(input.bypassOrchestrator)) return false;
    if (input.agentRole && w.agentRole && w.agentRole !== input.agentRole) return false;
    // Worktree slots must be clean (zero uncommitted/unmerged diff) to be safely fast-forwarded & reused
    if ((w.isolationMode ?? "worktree") === "worktree" && (w.diffAdd > 0 || w.diffDel > 0)) {
      return false;
    }
    return true;
  };

  const handleIdleMatch = (
    candidate: SubAgentDTO,
    level: "level_1_exact_code" | "level_2_same_role_idle",
  ): SlotReuseEvaluation => {
    if (onIdleSlotMatch === "reject") {
      const msg = `项目「${input.project.name}」已有同角色/同代号干净空闲槽位 ${candidate.code}（${candidate.id}，status=waiting），禁止重复拉起第二个相同 Worker。请调用 anna_send_to_worker({ subAgentId: "${candidate.id}", freshSession: true, ... }) 原地复用，或显式传 forceNewSlot: true 申明真并行/独立分支。`;
      if (throwOnReject) {
        throw new McpToolError("INVALID_WORKER_STATE", msg, {
          hint: `请改为调用 anna_send_to_worker({ subAgentId: "${candidate.id}", freshSession: true, taskTitle, checklist, prompt }) 复用该空闲槽位。`,
          details: {
            code: "IDLE_SLOT_REUSE_REQUIRED" satisfies OrchestrationPolicyViolationCode,
            level,
            projectId: input.project.id,
            existingSubAgentId: candidate.id,
            existingCode: candidate.code,
            existingRoleId: candidate.roleId,
            existingStatus: candidate.status,
            recommendedTool: "anna_send_to_worker",
            recommendedArgs: {
              subAgentId: candidate.id,
              freshSession: true,
            },
          },
        });
      }
      return {
        action: "reject",
        level,
        targetWorker: candidate,
        existingActiveWorkers,
        reusableWorkers,
        reason: msg,
        rejectionCode: "IDLE_SLOT_REUSE_REQUIRED",
      };
    }

    const hint = `槽位自动复用：已复用同项目干净空闲槽位 ${candidate.code}（${candidate.id}，freshSession=true 原地清零重开），未重复创建第二个 Worker；后续续派/换题请直接调用 anna_send_to_worker（编排层已启用每角色空闲热槽位上限=1 自动归档硬规则）。`;
    return {
      action: "reuse_idle_slot",
      level,
      targetWorker: candidate,
      existingActiveWorkers,
      reusableWorkers,
      concurrencyHint: hint,
      reason: hint,
    };
  };

  // Level 1: Exact `code` collision check (always runs before spawning a duplicate code!)
  if (trimmedCode) {
    const sameCode = existingActiveWorkers.find(
      (w) => w.code.toLowerCase() === trimmedCode.toLowerCase(),
    );
    if (sameCode) {
      const sameRoleCompatible =
        !input.resolvedRoleId || !sameCode.roleId || sameCode.roleId === input.resolvedRoleId;
      if (
        !input.forceNewSlot &&
        !input.arenaId &&
        !(input.dependsOn && input.dependsOn.length > 0) &&
        !(input.handoffFromAgentIds && input.handoffFromAgentIds.length > 0) &&
        isCleanIdleCandidate(sameCode) &&
        sameRoleCompatible
      ) {
        return handleIdleMatch(sameCode, "level_1_exact_code");
      }

      // Busy / review / dirty / incompatible slot with identical code -> hard reject duplicate code!
      const msg = `项目「${input.project.name}」已存在同名活跃 Worker ${sameCode.code}（${sameCode.id}，status=${sameCode.status}），禁止重复拉起同名槽位。请改用 anna_send_to_worker 跟进/复用，或换用不同 code（真并行时）。`;
      if (throwOnReject) {
        throw new McpToolError("INVALID_WORKER_STATE", msg, {
          hint:
            sameCode.status === "running"
              ? `槽位 ${sameCode.code} 正在执行中：相关指令请调 anna_send_to_worker({ subAgentId: "${sameCode.id}", mode: "auto" })，真并行请换用新 code。`
              : `请调 anna_send_to_worker({ subAgentId: "${sameCode.id}", freshSession: true }) 复用或先完成/归档该槽位。`,
          details: {
            code: "DUPLICATE_WORKER_SLOT" satisfies OrchestrationPolicyViolationCode,
            level: "level_1_exact_code" satisfies SlotReuseLevel,
            projectId: input.project.id,
            existingSubAgentId: sameCode.id,
            existingCode: sameCode.code,
            existingStatus: sameCode.status,
            existingRoleId: sameCode.roleId,
            recommendedTool: "anna_send_to_worker",
            recommendedArgs: {
              subAgentId: sameCode.id,
              freshSession: sameCode.status !== "running",
            },
          },
        });
      }
      return {
        action: "reject",
        level: "level_1_exact_code",
        targetWorker: sameCode,
        existingActiveWorkers,
        reusableWorkers,
        reason: msg,
        rejectionCode: "DUPLICATE_WORKER_SLOT",
      };
    }
  }

  // Level 2: Same-role clean `waiting` slot reuse / duplicate prevention
  const canAutoReuseByRole =
    !input.forceNewSlot &&
    !input.arenaId &&
    !(input.dependsOn && input.dependsOn.length > 0) &&
    !(input.handoffFromAgentIds && input.handoffFromAgentIds.length > 0);

  if (canAutoReuseByRole) {
    const candidates = existingActiveWorkers
      .filter((w) => {
        if (!isCleanIdleCandidate(w)) return false;
        if (input.resolvedRoleId) {
          if (w.roleId !== input.resolvedRoleId) return false;
          if (
            input.explicitModelOverride &&
            (w.cliDriver !== input.cliDriver ||
              normalizeModelToken(w.modelId) !== normalizeModelToken(input.modelId))
          ) {
            return false;
          }
          return true;
        }
        // Role-less legacy spawn: only match an exact same-signature idle slot so distinct CLI/model/thinking spawns never collide
        return (
          w.roleId == null &&
          w.cliDriver === input.cliDriver &&
          normalizeModelToken(w.modelId) === normalizeModelToken(input.modelId) &&
          (w.thinking ?? null) === (input.thinking ?? null)
        );
      })
      .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);

    if (candidates.length > 0) {
      return handleIdleMatch(candidates[0]!, "level_2_same_role_idle");
    }
  }

  // Level 3: Genuine parallel isolation (existing active workers present, none eligible for clean same-role reuse)
  if (existingActiveWorkers.length > 0) {
    const concurrencyHint =
      reusableWorkers.length > 0
        ? `软护栏提示：同项目已有空闲/待验收 Worker（${reusableWorkers.map((w) => `${w.code}[${w.status}]`).join(", ")}），已按并行/隔离条件放行本次创建；按派活优先级应优先通过 anna_send_to_worker 复用同角色空闲槽位（相关任务续聊，不相关任务传 freshSession: true 原地清零重开）。编排层已启用每角色空闲热槽位上限=1 自动归档硬规则：并行槽位逐一合入或验收回到 waiting 后，系统会自动保留最新 1 个热槽位并安全归档其余干净的冗余空闲槽位。`
        : `软护栏提示：同项目当前已有 ${existingActiveWorkers.length} 个活跃 Worker（${existingActiveWorkers.map((w) => `${w.code}[${w.status}]`).join(", ")}），已按真并发放行；相关续派请优先使用 anna_send_to_worker。并行槽位逐一合入或验收回到 waiting 后，后端将按每角色空闲热槽位上限=1 自动归档其余干净的冗余空闲槽位（保留最新 1 个热槽位；脏 worktree 自动跳过不强删）。`;
    return {
      action: "spawn_parallel",
      level: "level_3_parallel_isolation",
      existingActiveWorkers,
      reusableWorkers,
      concurrencyHint,
    };
  }

  // Level 4: Cold pool — first slot in project
  return {
    action: "spawn_new",
    level: "level_4_cold_pool",
    existingActiveWorkers: [],
    reusableWorkers: [],
  };
}

/**
 * Pillar 3 (Inspection Helper): Non-throwing global & per-model concurrency evaluation.
 * Used both by `role-routing.ts` (to decide whether to downgrade to a fallback model) and
 * by `enforceConcurrencyGate` (final hard gate on `spawn` and `send_wake`).
 */
export function evaluateConcurrency(input: {
  repos: Pick<Repositories, "subAgents" | "settings">;
  modelId?: string | null;
  excludeSubAgentId?: string;
  /** Current status of target Worker on `send_wake`; already in-flight workers bypass concurrency gating (steer/queue). */
  targetCurrentStatus?: string | null;
}): ConcurrencyCheckResult {
  const fullSettings = input.repos.settings.getFullSettings();
  const orchestration = normalizeOrchestrationSettings(fullSettings.orchestrationSettings);
  const globalLimit = orchestration.maxGlobalConcurrentWorkers ?? null;
  const trimmedModel = input.modelId?.trim() || null;
  const modelLimit = lookupModelConcurrencyLimit(orchestration.modelConcurrencyLimits, trimmedModel);

  if (input.targetCurrentStatus && IN_FLIGHT_WORKER_STATUSES.has(input.targetCurrentStatus)) {
    return {
      allowed: true,
      skippedAlreadyActive: true,
      globalActiveCount: 0,
      globalLimit,
      modelId: trimmedModel,
      modelActiveCount: 0,
      modelLimit,
    };
  }

  const globalActiveCount =
    globalLimit !== null ? input.repos.subAgents.countActiveGlobal(input.excludeSubAgentId) : 0;
  const modelActiveCount =
    modelLimit !== null && trimmedModel
      ? input.repos.subAgents.countActiveByModel(trimmedModel, input.excludeSubAgentId)
      : 0;

  if (globalLimit !== null && globalActiveCount >= globalLimit) {
    return {
      allowed: false,
      globalActiveCount,
      globalLimit,
      modelId: trimmedModel,
      modelActiveCount,
      modelLimit,
      violation: "global_concurrency_limit",
    };
  }

  if (modelLimit !== null && modelActiveCount >= modelLimit) {
    return {
      allowed: false,
      globalActiveCount,
      globalLimit,
      modelId: trimmedModel,
      modelActiveCount,
      modelLimit,
      violation: "model_concurrency_limit",
    };
  }

  return {
    allowed: true,
    globalActiveCount,
    globalLimit,
    modelId: trimmedModel,
    modelActiveCount,
    modelLimit,
  };
}

/**
 * Pillar 3 (Hard Gate): Enforces global & per-model concurrency limits on BOTH `spawn` and `send` wake paths.
 */
export function enforceConcurrencyGate(input: {
  repos: Pick<Repositories, "subAgents" | "settings">;
  path: "spawn" | "send_wake";
  projectId: string;
  modelId?: string | null;
  subAgentId?: string;
  workerCode?: string;
  roleCode?: string | null;
  targetCurrentStatus?: string | null;
}): ConcurrencyCheckResult {
  const res = evaluateConcurrency({
    repos: input.repos,
    modelId: input.modelId,
    excludeSubAgentId: input.subAgentId,
    targetCurrentStatus: input.targetCurrentStatus,
  });

  if (res.allowed) return res;

  if (res.violation === "global_concurrency_limit") {
    throw new McpToolError(
      "FORBIDDEN",
      `全局并发上限已满（当前活跃 Worker ${res.globalActiveCount}/${res.globalLimit}），后端已拦截本次${input.path === "spawn" ? "新派单" : `唤醒空闲槽位 ${input.workerCode ?? input.subAgentId ?? ""}`}。请等待现有任务完工释放槽位后再派发。`,
      {
        hint: "请等待任意运行中 Worker 完工或暂停后再重试，或在设置中调高 orchestrationSettings.maxGlobalConcurrentWorkers。",
        details: {
          code: "CONCURRENCY_LIMIT_EXCEEDED" satisfies OrchestrationPolicyViolationCode,
          violation: "global_concurrency_limit",
          path: input.path,
          projectId: input.projectId,
          ...(input.subAgentId ? { subAgentId: input.subAgentId } : {}),
          ...(input.workerCode ? { workerCode: input.workerCode } : {}),
          activeCount: res.globalActiveCount,
          limit: res.globalLimit,
        },
      },
    );
  }

  throw new McpToolError(
    "FORBIDDEN",
    `模型 ${res.modelId} 当前并发 ${res.modelActiveCount}/${res.modelLimit} 已达上限${input.path === "spawn" ? "且无可用未满载备选模型" : ""}，后端已拦截本次${input.path === "spawn" ? "派单" : `唤醒空闲槽位 ${input.workerCode ?? input.subAgentId ?? ""}`}。请等待同模型任务完工或改用其他模型/备选角色。`,
    {
      hint:
        input.path === "send_wake"
          ? "当前槽位绑定模型已达全局并发上限：请等待同模型运行中 Worker 完工，或使用其他未满载模型的角色/槽位。"
          : "请为该角色配置未满载的 fallbackModel，或等待同模型运行中 Worker 完工后再派单。",
      details: {
        code: "CONCURRENCY_LIMIT_EXCEEDED" satisfies OrchestrationPolicyViolationCode,
        violation: "model_concurrency_limit",
        path: input.path,
        projectId: input.projectId,
        ...(input.subAgentId ? { subAgentId: input.subAgentId } : {}),
        ...(input.workerCode ? { workerCode: input.workerCode } : {}),
        ...(input.roleCode ? { roleCode: input.roleCode } : {}),
        modelId: res.modelId,
        activeCount: res.modelActiveCount,
        limit: res.modelLimit,
      },
    },
  );
}

/**
 * Computes a deterministic SHA-256 hash over canonical release confirmation parameters so
 * Mode A formal public/release approval tokens cannot be replayed with mutated channels, commits, or versions.
 */
export function normalizeReleaseApprovalChannelId(raw?: string | null): string | null {
  const clean = (raw ?? "").trim().toLowerCase();
  return clean.length > 0 ? clean : null;
}

export function normalizeReleaseApprovalVersion(raw?: string | null): string | null {
  const clean = (raw ?? "").trim();
  return clean.length > 0 ? clean : null;
}

/**
 * Canonicalizes the parameter tuple shared by `preview`, `ask_decision`, and `confirm` so
 * channel aliases (e.g. `portable` -> `desktop`, case differences) and auto-computed versions
 * (`nextVersion` / `currentVersion`) always produce an identical deterministic `argsHash`.
 */
export function resolveCanonicalReleaseApprovalParams(input: {
  projectId: string;
  requestedChannelId?: string | null;
  resolvedProfileId?: string | null;
  targetCommit?: string | null;
  explicitVersion?: string | null;
  previewNextVersion?: string | null;
  previewCurrentVersion?: string | null;
  channels?: readonly string[];
}): {
  projectId: string;
  channelId: string | null;
  targetCommit: string | null;
  version: string | null;
  channels: string[];
} {
  const channelId = normalizeReleaseApprovalChannelId(
    input.resolvedProfileId ?? input.requestedChannelId ?? null,
  );
  const version = normalizeReleaseApprovalVersion(
    input.explicitVersion ?? input.previewNextVersion ?? input.previewCurrentVersion ?? null,
  );
  const channels = Array.from(
    new Set((input.channels ?? []).map((c) => c.trim().toLowerCase()).filter(Boolean)),
  ).sort();
  return {
    projectId: input.projectId.trim(),
    channelId,
    targetCommit: input.targetCommit?.trim() || null,
    version,
    channels,
  };
}

export function computeReleaseApprovalArgsHash(input: {
  action?: string;
  projectId: string;
  channelId?: string | null;
  targetCommit?: string | null;
  version?: string | null;
  channels?: readonly string[];
  profileId?: string | null;
}): string {
  const canonical = {
    action: (input.action ?? "release.confirm").trim(),
    projectId: input.projectId.trim(),
    channelId: normalizeReleaseApprovalChannelId(input.channelId ?? input.profileId ?? null),
    targetCommit: input.targetCommit?.trim() || null,
    version: normalizeReleaseApprovalVersion(input.version ?? null),
    channels: Array.from(
      new Set((input.channels ?? []).map((c) => c.trim().toLowerCase()).filter(Boolean)),
    ).sort(),
  };
  return `sha256:${createHash("sha256").update(JSON.stringify(canonical)).digest("hex")}`;
}

export function isFormalOutboundReleaseChannel(kind?: ReleaseProfileKind | string | null): boolean {
  return kind === "public" || kind === "release";
}

export function buildReleaseApprovalBinding(input: {
  projectId: string;
  channelId?: string | null;
  targetCommit?: string | null;
  version?: string | null;
  channels?: readonly string[];
  profileId?: string | null;
  ttlMs?: number;
  now?: number;
}): DecisionApprovalBindingDTO {
  const now = input.now ?? Date.now();
  const ttlMs =
    typeof input.ttlMs === "number" && Number.isFinite(input.ttlMs) && input.ttlMs > 0
      ? Math.round(input.ttlMs)
      : 30 * 60_000;
  const canonicalChannelId = normalizeReleaseApprovalChannelId(
    input.channelId ?? input.profileId ?? null,
  );
  return {
    action: "release.confirm",
    projectId: input.projectId.trim(),
    channelId: canonicalChannelId,
    targetCommit: input.targetCommit?.trim() || null,
    argsHash: computeReleaseApprovalArgsHash({
      ...input,
      channelId: canonicalChannelId,
    }),
    expiresAt: now + ttlMs,
  };
}

/**
 * Atomically marks a single-use approval decision card as consumed (`approval_consumed_at`),
 * throwing `APPROVAL_TOKEN_ALREADY_CONSUMED` if a concurrent or replay caller already consumed it.
 */
export function consumeReleaseApprovalToken(
  decisionsRepo: Pick<Repositories["decisions"], "consumeApprovalToken">,
  approvedDecisionId: string,
  verifiedAt = Date.now(),
): void {
  const cleanId = approvedDecisionId.trim();
  const consumed = decisionsRepo.consumeApprovalToken(cleanId, verifiedAt);
  if (!consumed) {
    throw new McpToolError(
      "FORBIDDEN",
      `审批凭证 ${cleanId} 已被消费或状态已变更，禁止重放。`,
      {
        details: {
          code: "APPROVAL_TOKEN_ALREADY_CONSUMED" satisfies OrchestrationPolicyViolationCode,
          approvedDecisionId: cleanId,
        },
      },
    );
  }
}

/**
 * Pillar 4: Mode A (`batch_on_release`) Formal Release Confirmation Hard Lock.
 *
 * - Manual UI RPC (`caller: "rpc_owner"`) is inherently user-confirmed.
 * - Mode B (`releaseMode === "auto_on_merge"`) permits automatic release without extra confirmation.
 * - Mode A (`releaseMode === "batch_on_release"`) via MCP (`anna_manage_release(action: "confirm")`):
 *   - Formal outbound channels (`kind === "public" | "release"`): REJECTS `userConfirmed: true`
 *     self-attestation; REQUIRES a resolved & approved `approvedDecisionId` carrying a valid,
 *     non-expired, unconsumed hash-bound approval token `{ action, projectId, channelId, targetCommit, argsHash }`.
 *   - Local / preview / untyped channels: preserves frictionless `approvedDecisionId` or `userConfirmed: true`
 *     (and still enforces binding / expiry / single-use whenever a decision card is supplied).
 */
export function evaluateReleaseConfirm(input: {
  repos: Pick<Repositories, "decisions" | "settings">;
  project: Pick<ProjectRecord, "id" | "name">;
  caller: "mcp" | "rpc_owner" | "auto_merge";
  userConfirmed?: boolean;
  approvedDecisionId?: string | null;
  confirmationNote?: string | null;
  profileId?: string | null;
  channelId?: string | null;
  channelKind?: ReleaseProfileKind | null;
  targetCommit?: string | null;
  argsHash?: string | null;
  channels?: readonly string[];
  /** When false (V1 fallback via feature flag `v2Orchestration=false`), disables formal-channel hash token enforcement. */
  enforceFormalHashLock?: boolean;
  /**
   * When false, validates binding/expiry/unconsumed state WITHOUT consuming the token yet so callers
   * can complete downstream pre-flight checks first and invoke `consumeReleaseApprovalToken(...)`
   * atomically right before committing the release (default: true).
   */
  consumeToken?: boolean;
  now?: number;
}): ReleaseConfirmationAudit {
  const fullSettings = input.repos.settings.getFullSettings();
  const orchestration = normalizeOrchestrationSettings(fullSettings.orchestrationSettings);
  const verifiedAt = input.now ?? Date.now();
  const note = input.confirmationNote?.trim() || undefined;
  const formalChannel =
    input.enforceFormalHashLock !== false && isFormalOutboundReleaseChannel(input.channelKind);
  const effectiveChannelId = normalizeReleaseApprovalChannelId(
    input.channelId ?? input.profileId ?? null,
  );

  if (input.caller === "rpc_owner") {
    return {
      releaseMode: orchestration.releaseMode,
      source: "rpc_owner",
      ...(note ? { confirmationNote: note } : {}),
      verifiedAt,
    };
  }

  if (orchestration.releaseMode === "auto_on_merge" && !formalChannel) {
    return {
      releaseMode: "auto_on_merge",
      source: "auto_on_merge",
      ...(note ? { confirmationNote: note } : {}),
      verifiedAt,
    };
  }

  // Mode A (`batch_on_release`) on MCP / non-owner paths requires explicit auditable confirmation
  const rawDecisionId = input.approvedDecisionId?.trim() ?? "";
  if (rawDecisionId) {
    const approval = verifyApprovalDecision({
      decisionsRepo: input.repos.decisions,
      project: input.project,
      approvedDecisionId: rawDecisionId,
      actionLabel: "Mode A 正式发版确认",
    });
    const decision = approval.decision!;

    if (decision.approvalConsumedAt != null) {
      throw new McpToolError(
        "FORBIDDEN",
        `审批凭证 ${rawDecisionId} 已被单次消费，禁止重放。请重新发起 anna_ask_decision 获取新审批卡。`,
        {
          hint: "正式发版审批凭证严格单次有效，请重新调 preview 并通过 anna_ask_decision 申请新审批。",
          details: {
            code: "APPROVAL_TOKEN_ALREADY_CONSUMED" satisfies OrchestrationPolicyViolationCode,
            approvedDecisionId: rawDecisionId,
            consumedAt: decision.approvalConsumedAt,
          },
        },
      );
    }

    const binding = decision.approvalBinding ?? null;
    if (formalChannel && !binding) {
      throw new McpToolError(
        "FORBIDDEN",
        `正式通道（kind=${input.channelKind}）审批卡 ${rawDecisionId} 缺少参数哈希绑定凭证（approvalBinding），禁止放行。`,
        {
          hint: "请先调 anna_manage_release(action='preview') 获取 approvalBinding，并在 anna_ask_decision 中透传后由用户批准。",
          details: {
            code: "APPROVAL_TOKEN_BINDING_REQUIRED" satisfies OrchestrationPolicyViolationCode,
            approvedDecisionId: rawDecisionId,
            channelId: effectiveChannelId,
            channelKind: input.channelKind,
          },
        },
      );
    }

    if (binding) {
      if (binding.expiresAt <= verifiedAt) {
        throw new McpToolError(
          "FORBIDDEN",
          `审批凭证 ${rawDecisionId} 已过期（expiresAt=${binding.expiresAt}），请重新发起审批。`,
          {
            details: {
              code: "APPROVAL_TOKEN_EXPIRED" satisfies OrchestrationPolicyViolationCode,
              approvedDecisionId: rawDecisionId,
              expiresAt: binding.expiresAt,
            },
          },
        );
      }
      if (binding.action && binding.action !== "release.confirm") {
        throw new McpToolError(
          "FORBIDDEN",
          `审批凭证 ${rawDecisionId} 绑定动作（${binding.action}）与 release.confirm 不匹配。`,
          {
            details: {
              code: "APPROVAL_TOKEN_HASH_MISMATCH" satisfies OrchestrationPolicyViolationCode,
              approvedDecisionId: rawDecisionId,
              expectedAction: "release.confirm",
              actualAction: binding.action,
            },
          },
        );
      }
      if (binding.projectId !== input.project.id) {
        throw new McpToolError(
          "FORBIDDEN",
          `审批凭证 ${rawDecisionId} 绑定项目与当前项目不匹配。`,
          {
            details: {
              code: "APPROVAL_TOKEN_HASH_MISMATCH" satisfies OrchestrationPolicyViolationCode,
              approvedDecisionId: rawDecisionId,
            },
          },
        );
      }
      const boundChannelId = normalizeReleaseApprovalChannelId(binding.channelId);
      if (boundChannelId && effectiveChannelId && boundChannelId !== effectiveChannelId) {
        throw new McpToolError(
          "FORBIDDEN",
          `审批凭证 ${rawDecisionId} 绑定通道（${boundChannelId}）与本次目标通道（${effectiveChannelId}）不匹配。`,
          {
            details: {
              code: "APPROVAL_TOKEN_HASH_MISMATCH" satisfies OrchestrationPolicyViolationCode,
              approvedDecisionId: rawDecisionId,
              boundChannelId,
              requestedChannelId: effectiveChannelId,
            },
          },
        );
      }
      if (binding.targetCommit && input.targetCommit && binding.targetCommit !== input.targetCommit) {
        throw new McpToolError(
          "FORBIDDEN",
          `审批凭证 ${rawDecisionId} 绑定提交（${binding.targetCommit.slice(0, 8)}）与当前 HEAD（${input.targetCommit.slice(0, 8)}）不一致，请重新审批。`,
          {
            details: {
              code: "APPROVAL_TOKEN_HASH_MISMATCH" satisfies OrchestrationPolicyViolationCode,
              approvedDecisionId: rawDecisionId,
              boundCommit: binding.targetCommit,
              requestedCommit: input.targetCommit,
            },
          },
        );
      }
      if (binding.argsHash && input.argsHash && binding.argsHash !== input.argsHash) {
        throw new McpToolError(
          "FORBIDDEN",
          `审批凭证 ${rawDecisionId} 参数哈希校验失败（argsHash 不匹配），禁止篡改发版参数后复用审批卡。`,
          {
            details: {
              code: "APPROVAL_TOKEN_HASH_MISMATCH" satisfies OrchestrationPolicyViolationCode,
              approvedDecisionId: rawDecisionId,
              boundArgsHash: binding.argsHash,
              requestedArgsHash: input.argsHash,
            },
          },
        );
      }
    }

    // Atomic single-use consumption (deferred to commit point when `consumeToken === false`)
    if (input.consumeToken !== false) {
      consumeReleaseApprovalToken(input.repos.decisions, rawDecisionId, verifiedAt);
    }

    return {
      releaseMode: orchestration.releaseMode,
      source: "decision_card",
      approvedDecisionId: rawDecisionId,
      ...(note ? { confirmationNote: note } : {}),
      verifiedAt,
    };
  }

  if (formalChannel) {
    throw new McpToolError(
      "FORBIDDEN",
      `正式外发通道「${effectiveChannelId ?? input.channelKind}」（kind=${input.channelKind}）禁止使用 userConfirmed: true 口头自证放行。必须先经 anna_ask_decision 绑定参数哈希并由用户真人批准后传入 approvedDecisionId。`,
      {
        hint: '请先调 anna_manage_release(action: "preview", projectId, channelId) 获取 approvalBinding，再调 anna_ask_decision 获用户批准，最后携带 approvedDecisionId 调用 confirm。',
        details: {
          code: "RELEASE_APPROVAL_TOKEN_REQUIRED" satisfies OrchestrationPolicyViolationCode,
          violation: "formal_channel_requires_decision_token",
          releaseMode: orchestration.releaseMode,
          projectId: input.project.id,
          projectName: input.project.name,
          channelId: effectiveChannelId,
          channelKind: input.channelKind,
          requiredAction: "anna_ask_decision",
          requiredParams: ["approvedDecisionId"],
        },
      },
    );
  }

  if (input.userConfirmed === true) {
    return {
      releaseMode: "batch_on_release",
      source: "explicit_user_flag",
      ...(note ? { confirmationNote: note } : {}),
      verifiedAt,
    };
  }

  throw new McpToolError(
    "FORBIDDEN",
    `项目「${input.project.name}」处于 Mode A（batch_on_release）集中发版模式，禁止在未获用户明确确认前静默调用 anna_manage_release(action="confirm") 触发打包核销。请先调用 preview 汇报待发版清单并获得用户确认，再传入 approvedDecisionId 或 userConfirmed: true。`,
    {
      hint: '先调 anna_manage_release(action: "preview", projectId) 确认待发版范围，经用户明确同意或通过 anna_ask_decision 批准后，携带 approvedDecisionId 或 userConfirmed: true 重试 confirm。',
      details: {
        code: "RELEASE_CONFIRMATION_REQUIRED" satisfies OrchestrationPolicyViolationCode,
        violation: "mode_a_release_unconfirmed",
        releaseMode: "batch_on_release",
        projectId: input.project.id,
        projectName: input.project.name,
        ...(input.profileId ? { profileId: input.profileId } : {}),
        ...(input.channels?.length ? { channels: [...input.channels] } : {}),
        requiredAction: "anna_ask_decision",
        requiredParams: ["approvedDecisionId", "userConfirmed"],
      },
    },
  );
}

/**
 * Pillar 5: Merge Policy Hard Gate (`mergePolicy = "on_demand"` vs `"auto_small_fix"`).
 *
 * - Manual UI RPC (`caller: "rpc_owner"`) is inherently user-confirmed.
 * - `auto_small_fix` permits autonomous merge after Worker verification passes.
 * - `on_demand` (default) HARD-BLOCKS silent MCP `anna_trigger_merge` until either a resolved
 *   & approved `approvedDecisionId` or explicit `userConfirmed: true` authorization is supplied.
 */
export function evaluateMergePolicy(input: {
  repos: Pick<Repositories, "decisions" | "settings">;
  project: Pick<ProjectRecord, "id" | "name">;
  subAgent: Pick<SubAgentDTO, "id" | "code">;
  caller: "mcp" | "rpc_owner";
  userConfirmed?: boolean;
  approvedDecisionId?: string | null;
  confirmationNote?: string | null;
  now?: number;
}): MergePolicyEvaluation {
  const fullSettings = input.repos.settings.getFullSettings();
  const orchestration = normalizeOrchestrationSettings(fullSettings.orchestrationSettings);
  const verifiedAt = input.now ?? Date.now();
  const note = input.confirmationNote?.trim() || undefined;

  if (input.caller === "rpc_owner") {
    return {
      mergePolicy: orchestration.mergePolicy,
      source: "rpc_owner",
      ...(note ? { confirmationNote: note } : {}),
      verifiedAt,
    };
  }

  if (orchestration.mergePolicy === "auto_small_fix") {
    return {
      mergePolicy: "auto_small_fix",
      source: "auto_small_fix",
      ...(note ? { confirmationNote: note } : {}),
      verifiedAt,
    };
  }

  // `on_demand` (default): require explicit user authorization or approved decision card
  const approval = verifyApprovalDecision({
    decisionsRepo: input.repos.decisions,
    project: input.project,
    approvedDecisionId: input.approvedDecisionId,
    userConfirmedOverride: input.userConfirmed,
    actionLabel: "按需合入 (mergePolicy=on_demand)",
  });

  if (approval.overrideApproved) {
    return {
      mergePolicy: "on_demand",
      source: approval.source === "decision_card" ? "decision_card" : "explicit_user_flag",
      ...(approval.decision ? { approvedDecisionId: approval.decision.id } : {}),
      ...(note ? { confirmationNote: note } : {}),
      verifiedAt,
    };
  }

  throw new McpToolError(
    "FORBIDDEN",
    `全局合入策略为按需合入（mergePolicy="on_demand"），禁止在未获用户确认前静默合入 Worker ${input.subAgent.code}。请先向用户汇报验收与改动摘要，待用户明确拍板或通过 anna_ask_decision 批准后再携带 userConfirmed: true 或 approvedDecisionId 调用 anna_trigger_merge。`,
    {
      hint: "请先调 anna_inspect_worker 核验并向用户汇报结果等待确认；获得用户明确同意后再传 userConfirmed: true（或 approvedDecisionId）调用 anna_trigger_merge，或将编排设置 mergePolicy 切换为 auto_small_fix。",
      details: {
        code: "MERGE_CONFIRMATION_REQUIRED" satisfies OrchestrationPolicyViolationCode,
        violation: "merge_policy_on_demand_unconfirmed",
        mergePolicy: "on_demand",
        projectId: input.project.id,
        projectName: input.project.name,
        subAgentId: input.subAgent.id,
        workerCode: input.subAgent.code,
        requiredAction: "report_review_or_ask_decision",
        requiredParams: ["approvedDecisionId", "userConfirmed"],
      },
    },
  );
}

/**
 * Facade class binding `OrchestrationPolicy` to Daemon repositories for clean injection & testing.
 */
export class OrchestrationPolicy {
  private readonly repos: PolicyRepos;

  constructor(repos: PolicyRepos) {
    this.repos = repos;
  }

  public evaluateSpawnRoleAndDomain(
    input: Omit<Parameters<typeof evaluateSpawnRoleAndDomain>[0], "repos">,
  ): SpawnRoleAndDomainEvaluation {
    return evaluateSpawnRoleAndDomain({ ...input, repos: this.repos });
  }

  public evaluateSendDomainBoundary(
    input: Omit<Parameters<typeof evaluateSendDomainBoundary>[0], "repos">,
  ): PolicyApprovalResult {
    return evaluateSendDomainBoundary({ ...input, repos: this.repos });
  }

  public evaluateSlotReuse(input: Parameters<typeof evaluateSlotReuse>[0]): SlotReuseEvaluation {
    return evaluateSlotReuse(input);
  }

  public evaluateConcurrency(
    input: Omit<Parameters<typeof evaluateConcurrency>[0], "repos">,
  ): ConcurrencyCheckResult {
    return evaluateConcurrency({ ...input, repos: this.repos });
  }

  public enforceConcurrencyGate(
    input: Omit<Parameters<typeof enforceConcurrencyGate>[0], "repos">,
  ): ConcurrencyCheckResult {
    return enforceConcurrencyGate({ ...input, repos: this.repos });
  }

  public evaluateMergePolicy(
    input: Omit<Parameters<typeof evaluateMergePolicy>[0], "repos">,
  ): MergePolicyEvaluation {
    return evaluateMergePolicy({ ...input, repos: this.repos });
  }

  public evaluateReleaseConfirm(
    input: Omit<Parameters<typeof evaluateReleaseConfirm>[0], "repos">,
  ): ReleaseConfirmationAudit {
    return evaluateReleaseConfirm({ ...input, repos: this.repos });
  }
}

/**
 * Backward-compatible wrapper preserving the legacy `enforceSpawnWorkerBoundaryGuardrail` signature
 * (used by existing tests such as `t113`). Delegates directly to `evaluateSpawnRoleAndDomain`.
 */
export function enforceSpawnWorkerBoundaryGuardrail(input: {
  repos: Pick<Repositories, "roleProfiles" | "decisions"> & Partial<Pick<Repositories, "settings">>;
  project: ProjectRecord;
  roleId?: string | null;
  explicitCliDriver?: CliDriverId;
  explicitModelId?: string | null;
  explicitIsolationMode?: IsolationMode;
  allowedPaths?: string[];
  approvedDecisionId?: string | null;
  userConfirmedOverride?: boolean;
}): { overrideApproved: boolean } {
  const res = evaluateSpawnRoleAndDomain(input);
  return { overrideApproved: res.overrideApproved };
}
