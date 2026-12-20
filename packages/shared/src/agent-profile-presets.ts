/**
 * Zero-dependency shared Bot Profile (`AgentProfile`) constants, tool-policy normalization,
 * and built-in specialist presets (safe to import from Desktop QuickJS & Mobile without pulling Zod).
 */
import type {
  AgentProfileDTO,
  AgentProfileInput,
  BotToolPolicy,
} from "./domain.ts";

/** Tools that non-orchestrator Bots are ALWAYS forbidden from calling (protects global redlines/preferences). */
export const GLOBAL_MEMORY_MUTATION_MCP_TOOLS: readonly string[] = [
  "anna_write_global_memory",
  "anna_delete_global_memory",
  "anna_update_project_memory",
  // Legacy aliases retained for backwards compatibility
  "anna_write_memory",
  "anna_delete_memory",
] as const;

export const GLOBAL_MEMORY_MUTATION_RPC_SCOPES: readonly string[] = [
  "memory:write",
  "memory:delete",
  "system:admin",
  "system:shutdown",
] as const;

/** MCP tools that perform code/merge mutations (gated when `allowWriteFiles` or `allowMerge` is false). */
export const MERGE_MCP_TOOLS: readonly string[] = [
  "anna_trigger_merge",
  "anna_manage_release",
] as const;

export const DEFAULT_BOT_TOOL_POLICY: BotToolPolicy = {
  allowScopes: [],
  denyScopes: [],
  allowMcpTools: [],
  denyMcpTools: [],
  allowWriteFiles: true,
  allowMerge: false,
  allowGlobalMemoryWrite: false,
  scopedMemory: false,
};

export type BotToolPolicyInput = Partial<BotToolPolicy> & {
  /** Backwards/alias input for `allowMerge`. */
  allowTriggerMerge?: boolean;
};

export function normalizeBotToolPolicy(input?: BotToolPolicyInput | null): BotToolPolicy {
  const allowWriteFiles = input?.allowWriteFiles ?? true;
  const allowMerge = input?.allowMerge ?? input?.allowTriggerMerge ?? false;
  const allowSpawnSubAgent = input?.allowSpawnSubAgent;
  const denyScopes = new Set<string>(input?.denyScopes ?? []);
  // Always guard global memory mutation and admin/shutdown scopes for non-orchestrator Bots.
  for (const s of GLOBAL_MEMORY_MUTATION_RPC_SCOPES) denyScopes.add(s);
  if (!allowMerge) {
    denyScopes.add("worktree:merge");
    denyScopes.add("release:execute");
    denyScopes.add("release:write");
    denyScopes.add("release:admin");
    denyScopes.add("merge:execute");
  }
  if (!allowWriteFiles) {
    denyScopes.add("worktree:annotate");
    denyScopes.add("worktree:merge");
    denyScopes.add("worktree:write");
    denyScopes.add("worktree:destructive");
    denyScopes.add("fs:write");
    denyScopes.add("terminal:input");
    denyScopes.add("terminal:takeover");
    denyScopes.add("project:write");
    denyScopes.add("schedule:write");
  }
  if (allowSpawnSubAgent === false) {
    denyScopes.add("subagent:spawn");
  }

  const denyMcpTools = new Set<string>(input?.denyMcpTools ?? []);
  for (const t of GLOBAL_MEMORY_MUTATION_MCP_TOOLS) denyMcpTools.add(t);
  if (!allowMerge) {
    for (const t of MERGE_MCP_TOOLS) denyMcpTools.add(t);
  }
  if (allowSpawnSubAgent === false) {
    denyMcpTools.add("anna_spawn_subagent");
  }

  return {
    allowScopes: [...new Set((input?.allowScopes ?? []).filter(Boolean))],
    denyScopes: [...denyScopes],
    allowMcpTools: [...new Set((input?.allowMcpTools ?? []).filter(Boolean))],
    denyMcpTools: [...denyMcpTools],
    allowWriteFiles,
    allowMerge,
    ...(allowSpawnSubAgent !== undefined ? { allowSpawnSubAgent } : {}),
    allowGlobalMemoryWrite: false,
    scopedMemory: input?.scopedMemory === true,
  };
}

/**
 * Legacy ANNA-repo-specific default notes replaced in C-111 with generic professional descriptions.
 * Used only to non-destructively refresh untouched built-in rows in existing SQLite DBs.
 */
export const LEGACY_BUILTIN_AGENT_PROFILE_NOTES: Readonly<Record<string, string>> = {
  prof_frontend_craft:
    "隔离 Worktree 前端与桌面交互工程师：严守 120FPS、零 PushLayer 与 Solar 线性图标规范。",
  prof_backend_engineer:
    "隔离 Worktree 守护进程与协议工程师：严守 SQLite 纯增量迁移、RBAC 穷尽矩阵与零斜率内存基线。",
};

/**
 * Curated built-in specialist AgentProfiles (ZERO hidden systemPrompt; Solar icons only).
 */
export const BUILTIN_AGENT_PROFILES: readonly Omit<AgentProfileDTO, "createdAt" | "updatedAt">[] = [
  {
    id: "prof_arch_auditor",
    name: "架构审计",
    icon: "shield",
    color: "#B48EAD",
    provider: "antigravity",
    model: "gemini-4-carbon",
    thinking: "high",
    isolationMode: "direct",
    bypassOrchestrator: false,
    toolPolicy: normalizeBotToolPolicy({
      allowWriteFiles: false,
      allowMerge: false,
      scopedMemory: true,
    }),
    skills: ["anna-advisor"],
    scheduleIds: [],
    notes: "只读架构与性能实测审计专员：负责瓶颈评估、方案评审与边界红线核查，严禁改码与合入。",
    isBuiltin: true,
  },
  {
    id: "prof_pr_reviewer",
    name: "PR 复核",
    icon: "git-pull-request",
    color: "#EBCB8B",
    provider: "antigravity",
    model: "gemini-4-neon",
    thinking: "high",
    isolationMode: "direct",
    bypassOrchestrator: false,
    toolPolicy: normalizeBotToolPolicy({
      allowWriteFiles: false,
      allowMerge: false,
      scopedMemory: false,
    }),
    skills: ["anna-advisor", "anna-handoff"],
    scheduleIds: [],
    notes: "只读代码评审与 PR/Diff 复核专员：聚焦正确性、安全边界、回归风险与可维护性。",
    isBuiltin: true,
  },
  {
    id: "prof_frontend_craft",
    name: "前端打磨",
    icon: "layers",
    color: "#88C0D0",
    provider: "antigravity",
    model: "gemini-4-neon",
    thinking: "high",
    isolationMode: "worktree",
    bypassOrchestrator: false,
    toolPolicy: normalizeBotToolPolicy({
      allowWriteFiles: true,
      allowMerge: false,
      scopedMemory: false,
    }),
    skills: ["anna-handoff"],
    scheduleIds: [],
    notes: "隔离 Worktree 前端与交互工程师：聚焦界面视觉打磨、交互流畅度、组件一致性与无障碍细节。",
    isBuiltin: true,
  },
  {
    id: "prof_backend_engineer",
    name: "后端工程",
    icon: "server",
    color: "#81A1C1",
    provider: "antigravity",
    model: "gemini-4-neon",
    thinking: "high",
    isolationMode: "worktree",
    bypassOrchestrator: false,
    toolPolicy: normalizeBotToolPolicy({
      allowWriteFiles: true,
      allowMerge: false,
      scopedMemory: false,
    }),
    skills: ["anna-handoff"],
    scheduleIds: [],
    notes: "隔离 Worktree 服务端与接口工程师：负责核心业务逻辑、数据结构演进、权限边界与稳定性保障。",
    isBuiltin: true,
  },
  {
    id: "prof_release_gate",
    name: "发布守门",
    icon: "check-circle",
    color: "#A3BE8C",
    provider: "antigravity",
    model: "gemini-4-neon",
    thinking: "medium",
    isolationMode: "direct",
    bypassOrchestrator: false,
    toolPolicy: normalizeBotToolPolicy({
      allowWriteFiles: false,
      allowMerge: false,
      scopedMemory: false,
    }),
    skills: ["anna-committee", "anna-handoff"],
    scheduleIds: [],
    notes: "发布前全量验证与门禁核查专员：汇总测试、诊断指标、交付物预检与核销清单。",
    isBuiltin: true,
  },
] as const;

export function getBuiltinAgentProfileDefault(
  profileId: string,
): Omit<AgentProfileDTO, "createdAt" | "updatedAt"> | undefined {
  return BUILTIN_AGENT_PROFILES.find((p) => p.id === profileId);
}

/**
 * Returns true if a built-in profile has been edited away from its shipped default values.
 */
export function isBuiltinAgentProfileModified(profile: AgentProfileDTO): boolean {
  if (!profile.isBuiltin) return false;
  const def = getBuiltinAgentProfileDefault(profile.id);
  if (!def) return false;
  return (
    profile.name !== def.name ||
    (profile.provider ?? null) !== (def.provider ?? null) ||
    (profile.model ?? null) !== (def.model ?? null) ||
    (profile.thinking ?? null) !== (def.thinking ?? null) ||
    profile.isolationMode !== def.isolationMode ||
    profile.toolPolicy.allowWriteFiles !== def.toolPolicy.allowWriteFiles ||
    profile.toolPolicy.scopedMemory !== def.toolPolicy.scopedMemory ||
    profile.notes !== def.notes
  );
}

/**
 * Builds a strict `AgentProfileInput` payload that restores a built-in profile to its defaults.
 */
export function buildBuiltinAgentProfileResetInput(profileId: string): AgentProfileInput | null {
  const def = getBuiltinAgentProfileDefault(profileId);
  if (!def) return null;
  return {
    id: def.id,
    name: def.name,
    icon: def.icon,
    color: def.color,
    ...(def.provider ? { provider: def.provider } : {}),
    ...(def.model ? { model: def.model } : {}),
    ...(def.thinking ? { thinking: def.thinking } : {}),
    isolationMode: def.isolationMode,
    bypassOrchestrator: def.bypassOrchestrator,
    toolPolicy: {
      allowScopes: [...def.toolPolicy.allowScopes],
      denyScopes: [...def.toolPolicy.denyScopes],
      allowMcpTools: [...def.toolPolicy.allowMcpTools],
      denyMcpTools: [...def.toolPolicy.denyMcpTools],
      allowWriteFiles: def.toolPolicy.allowWriteFiles,
      allowMerge: def.toolPolicy.allowMerge,
      allowGlobalMemoryWrite: false,
      scopedMemory: def.toolPolicy.scopedMemory,
    },
    skills: [...def.skills],
    scheduleIds: [...def.scheduleIds],
    notes: def.notes,
  };
}
