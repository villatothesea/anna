import {
  isCliDriverId,
  type AgentProfileDTO,
  type BotToolPolicy,
  type CliDriverId,
  type ContextWindow,
  type IsolationMode,
  type ThinkingLevel,
} from "./domain";
import { normalizeBotToolPolicy, type BotToolPolicyInput } from "./agent-profile-presets";

// ============================================================================
// Three-Tier Orchestration Configuration:
//   Tier 1: Global Role Profiles (RoleProfileDTO)
//   Tier 2: Project Roster (enabledRoles + roleOverrides)
//   Tier 3: Global Orchestration Settings (OrchestrationSettingsDTO)
// ============================================================================

export interface RoleGroupDTO {
  id: string;
  name: string;
  sortOrder: number;
  builtin?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface DefaultRoleGroupSeed {
  id: string;
  name: string;
  sortOrder: number;
  builtin: boolean;
}

export const ROLE_GROUP_CODING_ID = "rgrp_coding";
export const ROLE_GROUP_UNGROUPED_ID = "rgrp_ungrouped";

export const DEFAULT_ROLE_GROUP_SEEDS: readonly DefaultRoleGroupSeed[] = [
  { id: ROLE_GROUP_CODING_ID, name: "编程", sortOrder: 10, builtin: true },
  { id: ROLE_GROUP_UNGROUPED_ID, name: "未分组", sortOrder: 1000, builtin: true },
];

export function normalizeRoleGroupId(raw: string | null | undefined): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed || trimmed === ROLE_GROUP_UNGROUPED_ID) return ROLE_GROUP_UNGROUPED_ID;
  return trimmed;
}

export function normalizeRoleGroupIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed === ROLE_GROUP_UNGROUPED_ID) continue;
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

export function resolveRoleGroupIds(
  role: Pick<RoleProfileDTO, "groupIds" | "groupId"> | null | undefined,
): string[] {
  if (!role) return [];
  if (Array.isArray(role.groupIds)) {
    return normalizeRoleGroupIds(role.groupIds);
  }
  const legacy = normalizeRoleGroupId(role.groupId);
  return legacy === ROLE_GROUP_UNGROUPED_ID ? [] : [legacy];
}

export function resolveRoleGroupId(
  role: Pick<RoleProfileDTO, "groupIds" | "groupId"> | null | undefined,
): string {
  const ids = resolveRoleGroupIds(role);
  return ids[0] ?? ROLE_GROUP_UNGROUPED_ID;
}

export interface RoleModelTargetDTO {
  cli: CliDriverId;
  modelId: string;
  thinking: ThinkingLevel;
  context?: ContextWindow;
}

export interface RoleProfileDTO {
  id: string;
  /** Short uppercase routing code, e.g. "WORKER", "RELEASE", "UI-DESIGNER", "ARCH-AUDITOR", "REVIEWER", "OPS". */
  code: string;
  /** Human-readable display name. */
  name: string;
  /** Concise description of this role's scope. */
  description: string;
  /** Legacy primary group ID (`rgrp_coding` | `rgrp_ungrouped` | custom `rgrp_*`). Derived from `groupIds[0]` for backwards compatibility. */
  groupId?: string | null;
  /** Multi-group membership IDs (many-to-many; excluding `rgrp_ungrouped`). Empty array means ungrouped. */
  groupIds?: string[];
  isolationMode: IsolationMode;
  primaryModel: RoleModelTargetDTO;
  fallbackModel: RoleModelTargetDTO | null;
  /**
   * Optional role-specific system instructions injected on fresh session first turn.
   * Leave empty for zero hidden systemPrompt (preserves Prefix KV-Cache across hot switches).
   */
  rolePrompt: string;
  /** Reserved fixed skill names/IDs for specialized agents. */
  skills: string[];
  /** Optional role-level directory/domain allowlist (glob patterns; empty/omitted = open domain). */
  allowedPaths?: string[];
  /** Unified hard execution sandbox & MCP/RBAC tool policy (absorbed from Wave 2 AgentProfile). */
  toolPolicy?: BotToolPolicy;
  /** Optional direct-chat companion bypass flag. */
  bypassOrchestrator?: boolean;
  builtin?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectRoleOverrideDTO {
  primaryModel?: RoleModelTargetDTO | null;
  fallbackModel?: RoleModelTargetDTO | null;
  rolePrompt?: string | null;
  /** Optional per-project directory/domain boundary override (`null` clears to unrestricted). */
  allowedPaths?: string[] | null;
}

export interface EffectiveProjectRoleDTO {
  id: string;
  code: string;
  name: string;
  description: string;
  groupId: string;
  groupIds: string[];
  isolationMode: IsolationMode;
  primaryModel: RoleModelTargetDTO;
  fallbackModel: RoleModelTargetDTO | null;
  rolePrompt: string;
  skills: string[];
  /** Effective role-level directory/domain allowlist (`[]` = unrestricted / smooth legacy compatibility). */
  allowedPaths: string[];
  toolPolicy: BotToolPolicy;
  bypassOrchestrator?: boolean;
  overridden: boolean;
}

export type ReleaseMode = "batch_on_release" | "auto_on_merge";
export type MergePolicy = "on_demand" | "auto_small_fix";

export interface OrchestrationSettingsDTO {
  /** Global simultaneous active running limit per modelId (e.g. `{ "gemini-4-carbon": 2 }`). */
  modelConcurrencyLimits: Record<string, number>;
  /** Optional global simultaneous active running Worker limit across all projects (`null`/omitted = unlimited). */
  maxGlobalConcurrentWorkers?: number | null;
  /**
   * Mode A (`"batch_on_release"`, default): merged cards accumulate in pending release queue and package on confirm.
   * Mode B (`"auto_on_merge"`): automatically trigger release packaging right after a merge completes.
   */
  releaseMode: ReleaseMode;
  /** `"on_demand"` (default) | `"auto_small_fix"`. */
  mergePolicy: MergePolicy;
  /** Default true: auto-inject headless UI test redline when dispatching UI / frontend Workers. */
  headlessUiTestRedline: boolean;
  /**
   * Soft-fallback timeout in minutes when a project restricts `enabledRoles` and a task needs
   * an unselected role: ANNA may ask the user via a non-blocking decision card and automatically
   * fall back to the nearest enabled role after this timeout (0 = immediate fallback, default 5).
   */
  roleFallbackTimeoutMinutes: number;
}

export interface OrchestrationSettingsPatchDTO {
  modelConcurrencyLimits?: Record<string, number | null>;
  maxGlobalConcurrentWorkers?: number | null;
  releaseMode?: ReleaseMode;
  mergePolicy?: MergePolicy;
  headlessUiTestRedline?: boolean;
  roleFallbackTimeoutMinutes?: number;
}

export interface RoleRoutingDecisionDTO {
  roleId: string | null;
  roleCode: string | null;
  roleName: string | null;
  overriddenByProject: boolean;
  requestedModel: RoleModelTargetDTO | null;
  resolvedModel: RoleModelTargetDTO;
  fallbackTriggered: boolean;
  fallbackReason: string | null;
  activeCountForPrimaryModel?: number;
  concurrencyLimitForPrimaryModel?: number | null;
  headlessUiRedlineInjected: boolean;
}

/** Active 429 / quota_exceeded runtime cooldown entry shared between daemon & desktop Settings UI. */
export interface ModelCooldownEntryDTO {
  key: string;
  cli: CliDriverId;
  modelId: string;
  reason: string;
  retryAfterHint: string | null;
  startedAt: number;
  expiresAt: number;
  cooldownMs: number;
  hits: number;
}

export const DEFAULT_ORCHESTRATION_SETTINGS: Readonly<OrchestrationSettingsDTO> = {
  modelConcurrencyLimits: {},
  releaseMode: "batch_on_release",
  mergePolicy: "on_demand",
  headlessUiTestRedline: true,
  roleFallbackTimeoutMinutes: 5,
};

export interface DefaultRoleProfileSeed {
  id: string;
  code: string;
  name: string;
  description: string;
  groupId: string;
  groupIds: string[];
  isolationMode: IsolationMode;
  primaryModel: RoleModelTargetDTO;
  fallbackModel: RoleModelTargetDTO | null;
  rolePrompt: string;
  skills: string[];
  allowedPaths?: string[];
  toolPolicy: BotToolPolicy;
  bypassOrchestrator?: boolean;
  builtin: boolean;
}

/**
 * Legacy Wave 2 `agent_profiles` built-in IDs mapped to unified `role_profiles` IDs.
 * Ensures zero-breakage compatibility for existing CLI scripts (`anna --profile`),
 * team templates, Fork PR checkout, and historical SQLite records.
 */
export const LEGACY_AGENT_PROFILE_TO_ROLE_ID: Readonly<Record<string, string>> = {
  prof_arch_auditor: "role_arch_auditor",
  prof_pr_reviewer: "role_reviewer",
  profile_pr_reviewer: "role_reviewer",
  prof_frontend_craft: "role_ui_designer",
  prof_backend_engineer: "role_worker",
  prof_release_gate: "role_release",
};

export const DEFAULT_ROLE_PROFILE_SEEDS: readonly DefaultRoleProfileSeed[] = [
  {
    id: "role_worker",
    code: "WORKER",
    name: "研发工程师",
    description: "隔离 Worktree 功能研发、缺陷修复与关联单测交付",
    groupId: ROLE_GROUP_CODING_ID,
    groupIds: [ROLE_GROUP_CODING_ID],
    isolationMode: "worktree",
    primaryModel: { cli: "antigravity", modelId: "gemini-4-neon", thinking: "high" },
    fallbackModel: { cli: "antigravity", modelId: "gemini-helium", thinking: "high" },
    rolePrompt:
      "你是项目研发 Worker，负责在隔离 Worktree 中完成功能实现、问题修复与单测覆盖。改动完成后必须跑通相关 typecheck 与无头单测，并提交精炼交接摘要。",
    skills: [],
    toolPolicy: normalizeBotToolPolicy({
      allowWriteFiles: true,
      allowMerge: false,
      scopedMemory: false,
    }),
    builtin: true,
  },
  {
    id: "role_release",
    code: "RELEASE",
    name: "发布工程师",
    description: "直连模式构建打包、产物校验与发版核销（不改业务源码）",
    groupId: ROLE_GROUP_CODING_ID,
    groupIds: [ROLE_GROUP_CODING_ID],
    isolationMode: "direct",
    primaryModel: { cli: "antigravity", modelId: "gemini-helium", thinking: "high" },
    fallbackModel: { cli: "antigravity", modelId: "gemini-4-neon", thinking: "high" },
    rolePrompt:
      "你是发布工程师，负责在项目目录执行构建打包、校验预编译产物完整性与发版核销流程。严禁在发版任务中擅自修改业务源码。",
    skills: [],
    toolPolicy: normalizeBotToolPolicy({
      allowWriteFiles: true,
      allowMerge: false,
      scopedMemory: false,
    }),
    builtin: true,
  },
  {
    id: "role_ui_designer",
    code: "UI-DESIGNER",
    name: "UI 设计师",
    description: "桌面端/移动端界面实现、Solar 线性图标与 Nord 视觉规范",
    groupId: ROLE_GROUP_CODING_ID,
    groupIds: [ROLE_GROUP_CODING_ID],
    isolationMode: "worktree",
    primaryModel: { cli: "antigravity", modelId: "gemini-4-neon", thinking: "high" },
    fallbackModel: { cli: "antigravity", modelId: "gemini-helium", thinking: "high" },
    rolePrompt:
      "你是 UI 视觉与前端交互 Worker。全站统一采用 Solar Linear 线性图标（严禁混用系统彩色 Emoji），遵循 Nord 克制配色与卡片规范，并补齐无头组件单测。",
    skills: [],
    toolPolicy: normalizeBotToolPolicy({
      allowWriteFiles: true,
      allowMerge: false,
      scopedMemory: false,
    }),
    builtin: true,
  },
  {
    id: "role_arch_auditor",
    code: "ARCH-AUDITOR",
    name: "架构审计",
    description: "直连只读架构深读、性能/内存量化实测与方案评估",
    groupId: ROLE_GROUP_CODING_ID,
    groupIds: [ROLE_GROUP_CODING_ID],
    isolationMode: "direct",
    primaryModel: { cli: "antigravity", modelId: "gemini-4-carbon", thinking: "high" },
    fallbackModel: { cli: "antigravity", modelId: "gemini-4-neon", thinking: "high" },
    rolePrompt:
      "你是架构审计与性能评估专员。严格遵循只读调研约束不修改源码，所有结论必须基于真实代码事实与量化实测数据，严禁凭空推断。",
    skills: [],
    toolPolicy: normalizeBotToolPolicy({
      allowWriteFiles: false,
      allowMerge: false,
      scopedMemory: true,
    }),
    builtin: true,
  },
  {
    id: "role_reviewer",
    code: "REVIEWER",
    name: "代码评审",
    description: "直连只读代码审查、回归边界核验与规范把关",
    groupId: ROLE_GROUP_CODING_ID,
    groupIds: [ROLE_GROUP_CODING_ID],
    isolationMode: "direct",
    primaryModel: { cli: "antigravity", modelId: "gemini-4-carbon", thinking: "high" },
    fallbackModel: { cli: "antigravity", modelId: "gemini-4-neon", thinking: "high" },
    rolePrompt:
      "你是代码评审专员。聚焦类型安全、SQLite 增量向后兼容、跨端协议一致、状态机边界与零死码红线，输出简洁可执行的评审结论，不擅自修改代码。",
    skills: [],
    toolPolicy: normalizeBotToolPolicy({
      allowWriteFiles: false,
      allowMerge: false,
      scopedMemory: false,
    }),
    builtin: true,
  },
  {
    id: "role_ops",
    code: "OPS",
    name: "运营专员",
    description: "数据取数、增长分析、内容与部署运营协同",
    groupId: ROLE_GROUP_UNGROUPED_ID,
    groupIds: [],
    isolationMode: "worktree",
    primaryModel: { cli: "antigravity", modelId: "gemini-helium", thinking: "high" },
    fallbackModel: { cli: "antigravity", modelId: "gemini-4-neon", thinking: "high" },
    rolePrompt:
      "你是运营专员，负责数据取数、增长分析、内容撰写与部署运营协同。结论必须基于真实数据与可执行建议，涉及脚本或配置修改时遵守隔离工作区与验证规范。",
    skills: [],
    toolPolicy: normalizeBotToolPolicy({
      allowWriteFiles: true,
      allowMerge: false,
      scopedMemory: false,
    }),
    builtin: true,
  },
];

export function resolveRoleIdAlias(ref: string): string {
  const trimmed = ref.trim();
  if (!trimmed) return "";
  return LEGACY_AGENT_PROFILE_TO_ROLE_ID[trimmed.toLowerCase()] ?? trimmed;
}

export function getBuiltinRoleProfileDefault(roleId: string): DefaultRoleProfileSeed | undefined {
  const canonical = resolveRoleIdAlias(roleId).toLowerCase();
  return DEFAULT_ROLE_PROFILE_SEEDS.find(
    (s) => s.id.toLowerCase() === canonical || s.code.toLowerCase() === canonical,
  );
}

/**
 * Resolves the effective normalized `BotToolPolicy` for a `RoleProfileDTO`,
 * falling back to built-in role defaults when `toolPolicy` is omitted (e.g. legacy snapshot).
 */
export function resolveRoleToolPolicy(role: Pick<RoleProfileDTO, "id" | "code" | "toolPolicy">): BotToolPolicy {
  if (role.toolPolicy) {
    return normalizeBotToolPolicy(role.toolPolicy);
  }
  const builtin = getBuiltinRoleProfileDefault(role.id) ?? getBuiltinRoleProfileDefault(role.code);
  return builtin ? normalizeBotToolPolicy(builtin.toolPolicy) : normalizeBotToolPolicy(null);
}

/**
 * Returns true if a built-in unified role has been edited away from its shipped defaults.
 */
export function isBuiltinRoleProfileModified(role: RoleProfileDTO): boolean {
  if (!role.builtin) return false;
  const def = getBuiltinRoleProfileDefault(role.id);
  if (!def) return false;
  const curPolicy = resolveRoleToolPolicy(role);
  const defPolicy = normalizeBotToolPolicy(def.toolPolicy);
  const sameFallback =
    (role.fallbackModel === null && def.fallbackModel === null) ||
    (role.fallbackModel !== null &&
      def.fallbackModel !== null &&
      role.fallbackModel.cli === def.fallbackModel.cli &&
      role.fallbackModel.modelId === def.fallbackModel.modelId &&
      role.fallbackModel.thinking === def.fallbackModel.thinking);
  const curGroups = resolveRoleGroupIds(role);
  const defGroups = resolveRoleGroupIds(def);
  const sameGroups =
    curGroups.length === defGroups.length && curGroups.every((g, i) => g === defGroups[i]);
  const curPaths = sanitizeRoleAllowedPaths(role.allowedPaths);
  const defPaths = sanitizeRoleAllowedPaths(def.allowedPaths);
  const samePaths =
    curPaths.length === defPaths.length && curPaths.every((p, i) => p === defPaths[i]);
  return (
    role.code !== def.code ||
    role.name !== def.name ||
    role.description !== def.description ||
    !sameGroups ||
    !samePaths ||
    role.isolationMode !== def.isolationMode ||
    role.primaryModel.cli !== def.primaryModel.cli ||
    role.primaryModel.modelId !== def.primaryModel.modelId ||
    role.primaryModel.thinking !== def.primaryModel.thinking ||
    !sameFallback ||
    role.rolePrompt !== def.rolePrompt ||
    curPolicy.allowWriteFiles !== defPolicy.allowWriteFiles ||
    curPolicy.scopedMemory !== defPolicy.scopedMemory
  );
}

/**
 * Intersects two BotToolPolicies conservatively (fail-closed):
 * if either side denies file writes or merges, the intersection denies them;
 * denyScopes and denyMcpTools are unioned; global_memory mutation is always false.
 */
export function mergeBotToolPoliciesRestrictive(
  a?: BotToolPolicyInput | null,
  b?: BotToolPolicyInput | null,
): BotToolPolicy {
  if (!a && !b) return normalizeBotToolPolicy(null);
  if (!a) return normalizeBotToolPolicy(b);
  if (!b) return normalizeBotToolPolicy(a);
  const pa = normalizeBotToolPolicy(a);
  const pb = normalizeBotToolPolicy(b);
  const allowMcpTools =
    pa.allowMcpTools.length > 0 && pb.allowMcpTools.length > 0
      ? pa.allowMcpTools.filter((t) => pb.allowMcpTools.includes(t))
      : pa.allowMcpTools.length > 0
        ? pa.allowMcpTools
        : pb.allowMcpTools;
  const allowSpawnSubAgent =
    pa.allowSpawnSubAgent === false || pb.allowSpawnSubAgent === false
      ? false
      : pa.allowSpawnSubAgent ?? pb.allowSpawnSubAgent;
  return normalizeBotToolPolicy({
    allowScopes: [...new Set([...pa.allowScopes, ...pb.allowScopes])],
    denyScopes: [...new Set([...pa.denyScopes, ...pb.denyScopes])],
    allowMcpTools,
    denyMcpTools: [...new Set([...pa.denyMcpTools, ...pb.denyMcpTools])],
    allowWriteFiles: pa.allowWriteFiles && pb.allowWriteFiles,
    allowMerge: pa.allowMerge && pb.allowMerge,
    ...(allowSpawnSubAgent !== undefined ? { allowSpawnSubAgent } : {}),
    allowGlobalMemoryWrite: false,
    scopedMemory: pa.scopedMemory || pb.scopedMemory,
  });
}

/**
 * Projects a unified `RoleProfileDTO` into a backwards-compatible `AgentProfileDTO` view
 * (used by `anna_list_profiles`, `profile.list`, and `anna profile ls --json`).
 */
export function roleProfileToAgentProfileDTO(role: RoleProfileDTO): AgentProfileDTO {
  const policy = resolveRoleToolPolicy(role);
  const icon =
    role.id === "role_arch_auditor"
      ? "shield"
      : role.id === "role_reviewer"
        ? "git-pull-request"
        : role.id === "role_ui_designer"
          ? "layers"
          : role.id === "role_release"
            ? "check-circle"
            : policy.allowWriteFiles
              ? "server"
              : "shield";
  const color =
    role.id === "role_arch_auditor"
      ? "#B48EAD"
      : role.id === "role_reviewer"
        ? "#EBCB8B"
        : role.id === "role_ui_designer"
          ? "#88C0D0"
          : role.id === "role_release"
            ? "#A3BE8C"
            : "#81A1C1";
  return {
    id: role.id,
    name: role.name,
    icon,
    color,
    provider: role.primaryModel.cli,
    model: role.primaryModel.modelId,
    thinking: role.primaryModel.thinking,
    isolationMode: role.isolationMode,
    bypassOrchestrator: role.bypassOrchestrator === true,
    toolPolicy: policy,
    skills: [...role.skills],
    scheduleIds: [],
    notes: role.description,
    isBuiltin: role.builtin === true,
    createdAt: role.createdAt,
    updatedAt: role.updatedAt,
  };
}

export const HEADLESS_UI_TEST_REDLINE_TEXT =
  "所有 UI 测试、组件渲染校验、E2E 与截图验证一律必须在后台/无头（headless）/离屏方式运行，严禁弹出前台 GUI 窗口、抢占窗口焦点或接管鼠标键盘。";

const VALID_THINKING = new Set<string>(["off", "low", "medium", "high", "extra"]);
const VALID_CONTEXT = new Set<string>(["200k", "1m"]);

export function normalizeRoleCode(raw: string): string {
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return cleaned || "WORKER";
}

export function sanitizeRoleModelTarget(raw: unknown): RoleModelTargetDTO | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const cli = isCliDriverId(r.cli) ? r.cli : null;
  const modelId = typeof r.modelId === "string" ? r.modelId.trim() : "";
  const thinking =
    typeof r.thinking === "string" && VALID_THINKING.has(r.thinking)
      ? (r.thinking as ThinkingLevel)
      : "high";
  const rawCtx = typeof r.context === "string" ? r.context.toLowerCase() : "";
  const context = VALID_CONTEXT.has(rawCtx) ? (rawCtx as ContextWindow) : undefined;
  if (!cli || !modelId) return null;
  return { cli, modelId, thinking, ...(context ? { context } : {}) };
}

export function sanitizeRoleAllowedPaths(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().replace(/\\/g, "/");
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
      if (out.length >= 64) break;
    }
  }
  return out;
}

export function normalizeMaxGlobalConcurrentWorkers(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 1) {
    return Math.min(64, Math.floor(raw));
  }
  return null;
}

export function normalizeModelConcurrencyLimits(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim();
    if (!key) continue;
    if (typeof v === "number" && Number.isFinite(v) && v >= 1) {
      out[key] = Math.min(64, Math.floor(v));
    }
  }
  return out;
}

export function normalizeRoleFallbackTimeoutMinutes(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.max(0, Math.min(120, Math.floor(raw)));
  }
  return DEFAULT_ORCHESTRATION_SETTINGS.roleFallbackTimeoutMinutes;
}

export function normalizeOrchestrationSettings(raw: unknown): OrchestrationSettingsDTO {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      modelConcurrencyLimits: { ...DEFAULT_ORCHESTRATION_SETTINGS.modelConcurrencyLimits },
      releaseMode: DEFAULT_ORCHESTRATION_SETTINGS.releaseMode,
      mergePolicy: DEFAULT_ORCHESTRATION_SETTINGS.mergePolicy,
      headlessUiTestRedline: DEFAULT_ORCHESTRATION_SETTINGS.headlessUiTestRedline,
      roleFallbackTimeoutMinutes: DEFAULT_ORCHESTRATION_SETTINGS.roleFallbackTimeoutMinutes,
    };
  }
  const r = raw as Record<string, unknown>;
  const hasLimits = Object.prototype.hasOwnProperty.call(r, "modelConcurrencyLimits");
  const maxGlobal = normalizeMaxGlobalConcurrentWorkers(r.maxGlobalConcurrentWorkers);
  return {
    modelConcurrencyLimits: hasLimits
      ? normalizeModelConcurrencyLimits(r.modelConcurrencyLimits)
      : { ...DEFAULT_ORCHESTRATION_SETTINGS.modelConcurrencyLimits },
    ...(maxGlobal !== null ? { maxGlobalConcurrentWorkers: maxGlobal } : {}),
    releaseMode: r.releaseMode === "auto_on_merge" ? "auto_on_merge" : "batch_on_release",
    mergePolicy: r.mergePolicy === "auto_small_fix" ? "auto_small_fix" : "on_demand",
    headlessUiTestRedline:
      typeof r.headlessUiTestRedline === "boolean"
        ? r.headlessUiTestRedline
        : DEFAULT_ORCHESTRATION_SETTINGS.headlessUiTestRedline,
    roleFallbackTimeoutMinutes: normalizeRoleFallbackTimeoutMinutes(r.roleFallbackTimeoutMinutes),
  };
}

export function mergeOrchestrationSettings(
  current: OrchestrationSettingsDTO | undefined,
  patch: OrchestrationSettingsPatchDTO | undefined,
): OrchestrationSettingsDTO {
  const base = normalizeOrchestrationSettings(current);
  if (!patch) return base;
  let nextLimits = { ...base.modelConcurrencyLimits };
  if (patch.modelConcurrencyLimits !== undefined) {
    // Full-map merge with null meaning delete key (or replace if explicit values)
    const next: Record<string, number> = {};
    for (const [k, v] of Object.entries(patch.modelConcurrencyLimits)) {
      const key = k.trim();
      if (!key || v === null || v === undefined) continue;
      if (typeof v === "number" && Number.isFinite(v) && v >= 1) {
        next[key] = Math.min(64, Math.floor(v));
      }
    }
    nextLimits = next;
  }
  const nextMaxGlobal =
    patch.maxGlobalConcurrentWorkers !== undefined
      ? normalizeMaxGlobalConcurrentWorkers(patch.maxGlobalConcurrentWorkers)
      : (base.maxGlobalConcurrentWorkers ?? null);
  return {
    modelConcurrencyLimits: nextLimits,
    ...(nextMaxGlobal !== null ? { maxGlobalConcurrentWorkers: nextMaxGlobal } : {}),
    releaseMode:
      patch.releaseMode === "auto_on_merge" || patch.releaseMode === "batch_on_release"
        ? patch.releaseMode
        : base.releaseMode,
    mergePolicy:
      patch.mergePolicy === "auto_small_fix" || patch.mergePolicy === "on_demand"
        ? patch.mergePolicy
        : base.mergePolicy,
    headlessUiTestRedline:
      typeof patch.headlessUiTestRedline === "boolean"
        ? patch.headlessUiTestRedline
        : base.headlessUiTestRedline,
    roleFallbackTimeoutMinutes:
      patch.roleFallbackTimeoutMinutes !== undefined
        ? normalizeRoleFallbackTimeoutMinutes(patch.roleFallbackTimeoutMinutes)
        : base.roleFallbackTimeoutMinutes,
  };
}

export function sanitizeProjectRoleOverrides(
  raw: unknown,
): Record<string, ProjectRoleOverrideDTO> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, ProjectRoleOverrideDTO> = {};
  for (const [rawRoleId, val] of Object.entries(raw as Record<string, unknown>)) {
    const roleId = rawRoleId.trim();
    if (!roleId || !val || typeof val !== "object" || Array.isArray(val)) continue;
    const obj = val as Record<string, unknown>;
    const entry: ProjectRoleOverrideDTO = {};
    if (Object.prototype.hasOwnProperty.call(obj, "primaryModel")) {
      const pm = sanitizeRoleModelTarget(obj.primaryModel);
      if (pm) entry.primaryModel = pm;
    }
    if (Object.prototype.hasOwnProperty.call(obj, "fallbackModel")) {
      if (obj.fallbackModel === null) {
        entry.fallbackModel = null;
      } else {
        const fm = sanitizeRoleModelTarget(obj.fallbackModel);
        if (fm) entry.fallbackModel = fm;
      }
    }
    if (Object.prototype.hasOwnProperty.call(obj, "rolePrompt")) {
      if (typeof obj.rolePrompt === "string") {
        const trimmed = obj.rolePrompt.trim();
        if (trimmed) entry.rolePrompt = trimmed;
      }
    }
    if (Object.prototype.hasOwnProperty.call(obj, "allowedPaths")) {
      if (obj.allowedPaths === null) {
        entry.allowedPaths = null;
      } else if (Array.isArray(obj.allowedPaths)) {
        entry.allowedPaths = sanitizeRoleAllowedPaths(obj.allowedPaths);
      }
    }
    if (
      entry.primaryModel !== undefined ||
      entry.fallbackModel !== undefined ||
      entry.rolePrompt !== undefined ||
      entry.allowedPaths !== undefined
    ) {
      out[roleId] = entry;
    }
  }
  return out;
}

export function mergeRoleWithProjectOverride(
  profile: RoleProfileDTO,
  override?: ProjectRoleOverrideDTO | null,
): EffectiveProjectRoleDTO {
  const toolPolicy = resolveRoleToolPolicy(profile);
  const groupIds = resolveRoleGroupIds(profile);
  const groupId = groupIds[0] ?? ROLE_GROUP_UNGROUPED_ID;
  const baseAllowedPaths = sanitizeRoleAllowedPaths(profile.allowedPaths);
  if (!override) {
    return {
      id: profile.id,
      code: profile.code,
      name: profile.name,
      description: profile.description,
      groupId,
      groupIds,
      isolationMode: profile.isolationMode,
      primaryModel: { ...profile.primaryModel },
      fallbackModel: profile.fallbackModel ? { ...profile.fallbackModel } : null,
      rolePrompt: profile.rolePrompt,
      skills: [...profile.skills],
      allowedPaths: baseAllowedPaths,
      toolPolicy,
      ...(profile.bypassOrchestrator !== undefined ? { bypassOrchestrator: profile.bypassOrchestrator } : {}),
      overridden: false,
    };
  }
  const primaryModel = override.primaryModel ? { ...override.primaryModel } : { ...profile.primaryModel };
  const fallbackModel =
    override.fallbackModel === null
      ? null
      : override.fallbackModel
        ? { ...override.fallbackModel }
        : profile.fallbackModel
          ? { ...profile.fallbackModel }
          : null;
  const rolePrompt =
    typeof override.rolePrompt === "string" && override.rolePrompt.trim().length > 0
      ? override.rolePrompt.trim()
      : profile.rolePrompt;
  const allowedPaths =
    override.allowedPaths === null
      ? []
      : Array.isArray(override.allowedPaths)
        ? sanitizeRoleAllowedPaths(override.allowedPaths)
        : baseAllowedPaths;
  const overridden = Boolean(
    override.primaryModel ||
      override.fallbackModel !== undefined ||
      override.allowedPaths !== undefined ||
      (typeof override.rolePrompt === "string" && override.rolePrompt.trim().length > 0),
  );
  return {
    id: profile.id,
    code: profile.code,
    name: profile.name,
    description: profile.description,
    groupId,
    groupIds,
    isolationMode: profile.isolationMode,
    primaryModel,
    fallbackModel,
    rolePrompt,
    skills: [...profile.skills],
    allowedPaths,
    toolPolicy,
    ...(profile.bypassOrchestrator !== undefined ? { bypassOrchestrator: profile.bypassOrchestrator } : {}),
    overridden,
  };
}

/**
 * Resolves the effective enabled roles for a project:
 * - If `enabledRoles` is `null` or `undefined`, all global roles are enabled by default (smooth legacy compatibility).
 * - Otherwise, only global roles whose `id` or `code` (case-insensitive) appears in `enabledRoles` are returned.
 * - Per-project `roleOverrides` keyed by `role.id` (or fallback `role.code`) override `primaryModel` / `fallbackModel` / `rolePrompt`.
 */
export function resolveEffectiveProjectRoles(
  globalRoles: readonly RoleProfileDTO[],
  project?: {
    enabledRoles?: string[] | null;
    roleOverrides?: Record<string, ProjectRoleOverrideDTO> | null;
  } | null,
): EffectiveProjectRoleDTO[] {
  const enabledList = project?.enabledRoles;
  const enabledSet =
    Array.isArray(enabledList)
      ? new Set(enabledList.map((x) => x.trim().toLowerCase()).filter(Boolean))
      : null;
  const overrides = project?.roleOverrides ?? {};
  const result: EffectiveProjectRoleDTO[] = [];
  for (const role of globalRoles) {
    if (
      enabledSet !== null &&
      !enabledSet.has(role.id.toLowerCase()) &&
      !enabledSet.has(role.code.toLowerCase())
    ) {
      continue;
    }
    const override = overrides[role.id] ?? overrides[role.code] ?? null;
    result.push(mergeRoleWithProjectOverride(role, override));
  }
  return result;
}

/**
 * Looks up a single role by `id` or case-insensitive `code`, merging any project override and reporting
 * whether it is enabled in the project's roster.
 */
export function findEffectiveProjectRole(
  globalRoles: readonly RoleProfileDTO[],
  project: {
    enabledRoles?: string[] | null;
    roleOverrides?: Record<string, ProjectRoleOverrideDTO> | null;
  } | null | undefined,
  roleRef: string,
): { role: EffectiveProjectRoleDTO; enabled: boolean } | null {
  const needle = roleRef.trim().toLowerCase();
  if (!needle) return null;
  const aliased = resolveRoleIdAlias(roleRef).toLowerCase();
  const found = globalRoles.find(
    (r) =>
      r.id.toLowerCase() === needle ||
      r.code.toLowerCase() === needle ||
      r.id.toLowerCase() === aliased ||
      r.code.toLowerCase() === aliased,
  );
  if (!found) return null;
  const enabledList = project?.enabledRoles;
  const enabled =
    !Array.isArray(enabledList) ||
    enabledList.some(
      (x) =>
        x.trim().toLowerCase() === found.id.toLowerCase() ||
        x.trim().toLowerCase() === found.code.toLowerCase(),
    );
  const overrides = project?.roleOverrides ?? {};
  const override = overrides[found.id] ?? overrides[found.code] ?? null;
  return {
    role: mergeRoleWithProjectOverride(found, override),
    enabled,
  };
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
 * Selects a default enabled role when `roleId` was omitted under `roleFallbackTimeoutMinutes === 0`.
 * Prefers a writable `WORKER` role (or first writable role) before falling back to the first enabled role.
 */
export function selectDefaultEnabledProjectRole(
  enabledRoles: readonly EffectiveProjectRoleDTO[],
): EffectiveProjectRoleDTO | null {
  if (enabledRoles.length === 0) return null;
  return (
    enabledRoles.find((r) => r.code.toUpperCase() === "WORKER" && r.toolPolicy.allowWriteFiles) ??
    enabledRoles.find((r) => r.toolPolicy.allowWriteFiles) ??
    enabledRoles[0]!
  );
}

/**
 * Matches a model concurrency limit entry case-insensitively. Returns the positive integer limit or null if unlimited.
 */
export function lookupModelConcurrencyLimit(
  limits: Record<string, number> | null | undefined,
  modelId: string | null | undefined,
): number | null {
  const target = (modelId ?? "").trim().toLowerCase();
  if (!target || !limits) return null;
  for (const [k, v] of Object.entries(limits)) {
    if (k.trim().toLowerCase() === target && typeof v === "number" && Number.isFinite(v) && v >= 1) {
      return Math.floor(v);
    }
  }
  return null;
}

const UI_ROLE_OR_CODE_RE = /(?:^|[-_\s])(ui|fe|frontend|design|designer|desktop|mobile|web)(?:$|[-_\s])/i;
const UI_PATH_RE = /(?:apps\/(?:desktop|mobile|website)|components\/|\.tsx\b|\.jsx\b|\.css\b|\.scss\b|\.html\b)/i;
const UI_TASK_RE = /\b(ui|ux|frontend|desktop|mobile|component|modal|settings|css|tailwind|react|nsh|界面|前端|桌面端|手机端|组件|弹窗|样式|图标)\b/i;

/**
 * Determines whether a spawned Worker touches UI/frontend work and should receive the headless UI test redline.
 */
export function isUiFrontendWorkerTarget(input: {
  roleCode?: string | null;
  roleName?: string | null;
  workerCode?: string | null;
  taskTitle?: string | null;
  allowedPaths?: readonly string[] | null;
}): boolean {
  if (input.roleCode && UI_ROLE_OR_CODE_RE.test(input.roleCode)) return true;
  if (input.roleName && /UI|前端|设计|界面/i.test(input.roleName)) return true;
  if (input.workerCode && UI_ROLE_OR_CODE_RE.test(input.workerCode)) return true;
  if (input.allowedPaths?.some((p) => UI_PATH_RE.test(p))) return true;
  if (input.taskTitle && UI_TASK_RE.test(input.taskTitle)) return true;
  return false;
}
