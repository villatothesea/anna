/**
 * Wave 2 N-P0-1: Restrained Bot Profiles (`AgentProfile`), Bot Tool Policy Gate (`toolPolicy`),
 * Project Team Templates (`ProjectTeamTemplate`), and Built-in Orchestration Skills.
 *
 * Design invariants:
 * - ZERO hidden `systemPrompt` on `AgentProfile` (keeps Prefix KV-Cache 100% stable and hot-switching instant).
 * - Non-orchestrator Bots are NEVER permitted to write/delete `global_memory` (`redline` / `preference`).
 * - Tool policy docks directly into Wave 1 `RPC_PERMISSION_MATRIX` (`evaluateRpcAccess`) plus MCP tool gating.
 * - Icons strictly use Solar Linear icon IDs (zero system Emoji).
 */
import { z } from "zod";
import {
  CLI_DRIVER_IDS,
  type AgentProfileDTO,
  type AgentProfileInput,
  type BotScopedMemoryEntryDTO,
  type BotToolPolicy,
  type CliDriverId,
  type IsolationMode,
  type ProjectTeamMemberDTO,
  type ProjectTeamTemplateDTO,
  type ProjectTeamTemplateInput,
  type ThinkingLevel,
} from "./domain.ts";
export type {
  AgentProfileDTO,
  AgentProfileInput,
  BotScopedMemoryEntryDTO,
  BotToolPolicy,
  ProjectTeamMemberDTO,
  ProjectTeamTemplateDTO,
  ProjectTeamTemplateInput,
};
import {
  BUILTIN_AGENT_PROFILES,
  DEFAULT_BOT_TOOL_POLICY,
  GLOBAL_MEMORY_MUTATION_MCP_TOOLS,
  GLOBAL_MEMORY_MUTATION_RPC_SCOPES,
  LEGACY_BUILTIN_AGENT_PROFILE_NOTES,
  MERGE_MCP_TOOLS,
  buildBuiltinAgentProfileResetInput,
  getBuiltinAgentProfileDefault,
  isBuiltinAgentProfileModified,
  normalizeBotToolPolicy,
  type BotToolPolicyInput,
} from "./agent-profile-presets.ts";
export {
  BUILTIN_AGENT_PROFILES,
  DEFAULT_BOT_TOOL_POLICY,
  GLOBAL_MEMORY_MUTATION_MCP_TOOLS,
  GLOBAL_MEMORY_MUTATION_RPC_SCOPES,
  LEGACY_BUILTIN_AGENT_PROFILE_NOTES,
  MERGE_MCP_TOOLS,
  buildBuiltinAgentProfileResetInput,
  getBuiltinAgentProfileDefault,
  isBuiltinAgentProfileModified,
  normalizeBotToolPolicy,
  type BotToolPolicyInput,
};
import {
  evaluateRpcAccess,
  type RpcAccessDecision,
  type RpcPrincipal,
} from "./rbac.ts";
import type { RpcMethodName } from "./rpc.ts";

const ProfileCliDriverSchema: z.ZodType<CliDriverId> = z.enum(CLI_DRIVER_IDS);
const ProfileIsolationModeSchema: z.ZodType<IsolationMode> = z.enum(["worktree", "direct"]);
const ProfileThinkingLevelSchema: z.ZodType<ThinkingLevel> = z.enum([
  "off",
  "low",
  "medium",
  "high",
  "extra",
]);

export const BotToolPolicySchema = z.object({
  /** Additional RBAC scopes explicitly granted to this Bot principal. */
  allowScopes: z.array(z.string().min(1)).default([]),
  /** Explicit RBAC scope denials (always override role & allowScopes). */
  denyScopes: z.array(z.string().min(1)).default([]),
  /** Optional MCP tool allowlist; empty means allow standard worker MCP tools. */
  allowMcpTools: z.array(z.string().min(1)).default([]),
  /** Explicit MCP tool denylist (always overrides allowMcpTools). */
  denyMcpTools: z.array(z.string().min(1)).default([]),
  /** Whether this Bot is permitted to modify repository files (false = read-only auditor/reviewer). */
  allowWriteFiles: z.boolean().default(true),
  /** Whether this Bot is permitted to execute git merges / releases (default false). */
  allowMerge: z.boolean().default(false),
  /** Optional alias input for `allowMerge`. */
  allowTriggerMerge: z.boolean().optional(),
  /** Optional gate for spawning child sub-agents (false denies spawn MCP/RPC). */
  allowSpawnSubAgent: z.boolean().optional(),
  /** Hard-clamped to false for non-orchestrator Bots (never allowed to mutate global_memory). */
  allowGlobalMemoryWrite: z.literal(false).default(false),
  /** Opt-in isolated private experience notes (`bot_scoped_memory`), completely separate from global/project memory. */
  scopedMemory: z.boolean().default(false),
});

/**
 * Pure declarative AgentProfile schema — intentionally has NO `systemPrompt` field.
 * Passing `systemPrompt` is explicitly rejected by `.strict()` / `assertNoHiddenSystemPrompt`.
 */
export const AgentProfileInputSchema = z
  .object({
    id: z.string().min(1).max(80).optional(),
    name: z.string().min(1).max(80),
    /** Solar Linear icon identifier (e.g. "shield-check", "code", "layers"). Never a system Emoji. */
    icon: z.string().min(1).max(40).default("cpu"),
    /** Nord accent hex color. */
    color: z.string().min(4).max(16).default("#88C0D0"),
    provider: ProfileCliDriverSchema.optional(),
    model: z.string().min(1).max(120).optional(),
    thinking: ProfileThinkingLevelSchema.optional(),
    isolationMode: ProfileIsolationModeSchema.default("worktree"),
    bypassOrchestrator: z.boolean().default(false),
    toolPolicy: BotToolPolicySchema.partial().optional(),
    skills: z.array(z.string().min(1).max(80)).max(24).default([]),
    scheduleIds: z.array(z.string().min(1).max(80)).max(16).default([]),
    /** Concise routing notes exposed to ANNA via `anna_list_profiles` (NOT a hidden systemPrompt). */
    notes: z.string().max(600).default(""),
  })
  .strict();

export const ProjectTeamMemberSchema = z.object({
  profileId: z.string().min(1).max(80),
  slotName: z.string().min(1).max(40).optional(),
  autoSpawn: z.boolean().default(false),
  isolationModeOverride: ProfileIsolationModeSchema.optional(),
  notesOverride: z.string().max(300).optional(),
});

export const ProjectTeamTemplateInputSchema = z.object({
  id: z.string().min(1).max(80).optional(),
  projectId: z.string().min(1).nullable().optional(),
  name: z.string().min(1).max(80),
  description: z.string().max(400).default(""),
  members: z.array(ProjectTeamMemberSchema).max(16).default([]),
});

export interface BotMcpAccessDecision {
  allowed: boolean;
  toolName: string;
  reason?: string;
}

/**
 * Translates a Bot's `toolPolicy` into an RBAC `RpcPrincipal` for Wave 1 `evaluateRpcAccess`.
 */
export function buildBotRpcPrincipal(
  policy: Partial<BotToolPolicy> | null | undefined,
  profileId?: string,
): RpcPrincipal {
  const normalized = normalizeBotToolPolicy(policy);
  return {
    role: "bot_worker",
    source: "bot",
    ...(profileId ? { deviceId: `profile:${profileId}` } : {}),
    allowScopes: normalized.allowScopes,
    denyScopes: normalized.denyScopes,
  };
}

/**
 * Evaluates whether a Bot with the given `toolPolicy` may invoke an RPC method.
 */
export function evaluateBotRpcAccess(
  method: RpcMethodName,
  policy: Partial<BotToolPolicy> | null | undefined,
  profileId?: string,
): RpcAccessDecision {
  const principal = buildBotRpcPrincipal(policy, profileId);
  return evaluateRpcAccess(method, principal);
}

/**
 * Evaluates whether a Bot with the given `toolPolicy` may invoke an MCP tool.
 */
export function evaluateBotMcpToolAccess(
  toolName: string,
  policy: Partial<BotToolPolicy> | null | undefined,
): BotMcpAccessDecision {
  const normalized = normalizeBotToolPolicy(policy);
  if (GLOBAL_MEMORY_MUTATION_MCP_TOOLS.includes(toolName)) {
    return {
      allowed: false,
      toolName,
      reason: `Bot toolPolicy strictly forbids mutating global_memory via '${toolName}'`,
    };
  }
  if (normalized.denyMcpTools.includes(toolName)) {
    return {
      allowed: false,
      toolName,
      reason: `MCP tool '${toolName}' is denied by Bot toolPolicy`,
    };
  }
  if (normalized.allowMcpTools.length > 0 && !normalized.allowMcpTools.includes(toolName)) {
    return {
      allowed: false,
      toolName,
      reason: `MCP tool '${toolName}' is not in Bot toolPolicy.allowMcpTools`,
    };
  }
  return { allowed: true, toolName };
}

export interface BuiltinOrchestrationSkillDef {
  slug: string;
  name: string;
  description: string;
  stubMd: string;
  fullGuideMd: string;
}

/**
 * Built-in orchestration skills shared between `SkillsService` (Wave 2 N-P0-1)
 * and `anna skill get <slug>` live documentation generator (Wave 3 N-P1-2).
 */
export const BUILTIN_ORCHESTRATION_SKILLS: readonly BuiltinOrchestrationSkillDef[] = [
  {
    slug: "anna-advisor",
    name: "ANNA Advisor (Second-Opinion Audit)",
    description:
      "Dispatch an independent read-only specialist (via AgentProfile) for architecture, risk, or diff review without polluting the active coding session.",
    stubMd: [
      "---",
      "name: anna-advisor",
      "description: Independent read-only second-opinion review via AgentProfile.",
      "---",
      "",
      "# anna-advisor",
      "",
      "Run `anna skill get anna-advisor` for the live version-matched guide.",
    ].join("\n"),
    fullGuideMd: [
      "# ANNA Advisor — Independent Second-Opinion Workflow",
      "",
      "## When to use",
      "- Before high-risk refactors, schema changes, or performance claims.",
      "- To review a Worker's diff or design proposal from a fresh read-only context.",
      "",
      "## Protocol",
      "1. Call `anna_list_profiles` (or `anna profile ls --json`) to select a read-only profile such as `prof_arch_auditor` or `prof_pr_reviewer`.",
      "2. Spawn or dispatch with `isolationMode: \"direct\"` and pass only the concrete diff/files/questions in `<round_task>`.",
      "3. The advisor MUST NOT mutate repository files or `global_memory`; it returns prioritized findings (P0/P1/P2) with file:line citations.",
      "4. Synthesize findings in ANNA Global Orchestrator and dispatch follow-up fixes to the owning worktree Worker.",
    ].join("\n"),
  },
  {
    slug: "anna-committee",
    name: "ANNA Committee (Cross-Model Review)",
    description:
      "Coordinate 2-3 independent specialist profiles in parallel via the durable collaboration bus (NO free-form group chat), then synthesize a single decision.",
    stubMd: [
      "---",
      "name: anna-committee",
      "description: Structured multi-profile review via durable collaboration bus (zero group chat).",
      "---",
      "",
      "# anna-committee",
      "",
      "Run `anna skill get anna-committee` for the live version-matched guide.",
    ].join("\n"),
    fullGuideMd: [
      "# ANNA Committee — Structured Multi-Perspective Synthesis",
      "",
      "## Strict Redlines",
      "- NEVER create a free-form multi-bot chat room.",
      "- NEVER allow nested bot-to-bot spawning (`maxNestingDepth = 1`).",
      "",
      "## Protocol",
      "1. Start a durable collaboration Run (`bus.createRun` / `anna bus run-create --project <id> --title <title>`).",
      "2. Create 2-3 independent read-only Dispatches with distinct profiles (e.g. `prof_arch_auditor` + `prof_pr_reviewer` + `prof_release_gate`).",
      "3. Collect each FIFO Delivery (`anna bus check` -> `anna bus ack --delivery <deliveryId> --gen <consumerGeneration>`).",
      "4. ANNA Global Orchestrator compares trade-offs and either decides or raises a single `anna_ask_decision` card for the user.",
    ].join("\n"),
  },
  {
    slug: "anna-handoff",
    name: "ANNA Handoff (Zero-Polling Ownership Transfer)",
    description:
      "Cleanly distinguish supervised orchestration from full ownership handoff so completed work transfers with concise artifacts and zero polling overhead.",
    stubMd: [
      "---",
      "name: anna-handoff",
      "description: Supervised orchestration vs. clean ownership handoff without polling loops.",
      "---",
      "",
      "# anna-handoff",
      "",
      "Run `anna skill get anna-handoff` for the live version-matched guide.",
    ].join("\n"),
    fullGuideMd: [
      "# ANNA Handoff — Supervised vs. Full Handoff",
      "",
      "## Two Modes",
      "1. **Supervised Orchestration**: ANNA dispatches bounded worktree tasks, tracks `C-xxx` checklist items, acknowledges FIFO deliveries, and merges via `MergePipeline`.",
      "2. **Full Handoff**: Transfer task ownership via `handoffFromAgentIds` (or `anna_submit_handoff`) with a 2-5 line high-signal `summaryMd`, verified command result, and categorized deliverables (`deliverable` vs `verification`). No polling loop is attached.",
      "",
      "## Checklist",
      "- Update each checklist item immediately upon completion (`anna_update_checklist`).",
      "- Run deliverable precheck automatically on `anna_submit_handoff`.",
      "- End the turn cleanly once handoff is recorded; let the CLI exit naturally.",
    ].join("\n"),
  },
] as const;
