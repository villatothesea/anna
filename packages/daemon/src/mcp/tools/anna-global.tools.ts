import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  BotKindSchema,
  BotModelConfigSchema,
  CliDriverIdSchema,
  ContextWindowSchema,
  DECISION_ACTION_HINT_MAX_LENGTH,
  IsolationModeSchema,
  PermissionModeSchema,
  ProjectRoleOverrideSchema,
  resolveAnnaFeatureFlags,
  TaskChecklistStatusSchema,
  ThinkingLevelSchema,
  type AnnaFeatureFlags,
  type CliDriverId,
  type ThinkingLevel,
} from "@anna/shared";
import type { McpOrchestratorBridge } from "../types.ts";
import { McpToolError, runMcpToolHandler } from "../errors.ts";
import { registerPushScratchpadTool } from "./scratchpad.tool.ts";
import { registerReadThreadTool } from "./read-thread.tool.ts";
import { registerOpenVisualReviewTool } from "./visual-review.tool.ts";
import { registerMemoryTool } from "./memory.tool.ts";

/** `{ cli?, modelId?, thinking? }` — the subset of BotModelConfig for creating a project's default Worker model. */
const McpBotModelConfigSchema = BotModelConfigSchema.pick({ cli: true, modelId: true, thinking: true });

/** Partial modelConfig schema accepted by `anna_update_project` (supports updating any subset of fields). */
const McpUpdateBotModelConfigSchema = BotModelConfigSchema.pick({
  cli: true,
  modelId: true,
  thinking: true,
  context: true,
  contextWindow: true,
  fast: true,
  fastMode: true,
  enableWorktree: true,
  enableHeartbeat: true,
  enableMemoryDocs: true,
});

const ChecklistSeedSchema = z.union([
  z.string().min(1),
  z.object({
    title: z.string().min(1),
    summary: z
      .string()
      .optional()
      .describe("单条卡片展开区展示的人类可读细化说明（严格 ≤100 字，禁止填原始 prompt）。"),
  }),
]);

/** `anna_list_models`: the real model ids per CLI, so nobody guesses parameters. */
export function registerListModelsTool(server: McpServer, bridge: McpOrchestratorBridge): void {
  server.tool(
    "anna_list_models",
    "Read-only: list the model catalog each local CLI supports (model `id`, label, thinking levels). Use it to map a user's wording such as \"neon high\" or \"opus\" to an exact `modelId` + a separate `thinking` level before creating/updating a project or spawning a worker.",
    {
      cli: CliDriverIdSchema.optional().describe("Only this CLI's catalog (default: all CLIs)."),
    },
    async (args) => runMcpToolHandler(() => bridge.listModels({ cli: args.cli })),
  );
}

/**
 * Registers the complete two-tier ANNA Global Direct-Control MCP toolset (`scope.role === "anna"`).
 * ANNA directly manages projects and project Workers without any Tier 2 Project Captain layer.
 */
export function registerAnnaGlobalTools(
  server: McpServer,
  bridge: McpOrchestratorBridge,
  defaultProjectId?: string | (() => string | undefined),
  featureFlags?: AnnaFeatureFlags,
): void {
  const flags = featureFlags ?? resolveAnnaFeatureFlags();
  // ---- 1. Project Overview & Lazy Context Pull ----
  server.tool(
    "anna_list_projects_overview",
    "Read compact metadata and active Worker count matrix across managed projects, plus pending decision cards (O(N), no long history or memory body).",
    {
      includeIdle: z.boolean().optional().describe("Include projects with 0 active workers (default: true)."),
    },
    async (args) => runMcpToolHandler(() => bridge.listProjectsOverview({ includeIdle: args.includeIdle })),
  );

  server.tool(
    "anna_read_project_context",
    "Lazy-pull a specific project's active execution plan DAG, file fence matrix, assembled team/role roster (`roles` with `groupName`, `allowWriteFiles` ro/rw policy, and models), `disabledClis`, worker conventions (`workerSystemPrompt`), and recent Workers by projectId, name, or rootPath. Always inspect `roles` first so `anna_spawn_worker` picks members deterministically via `roleId`. Database memory belongs to ANNA Global Orchestrator; project redlines/decisions/lessons live in repo docs (`AGENTS.md` -> `docs/DECISIONS.md` / `docs/LESSONS.md`), so `includeMemory` defaults to `false` to prevent context bloat.",
    {
      projectId: z.string().min(1).describe("Target project ID, exact name/slug, or local rootPath."),
      includeMemory: z
        .boolean()
        .optional()
        .describe("Legacy opt-in: include active `project_memory` entries (default: false; prefer repo docs AGENTS.md -> docs/DECISIONS.md & docs/LESSONS.md)."),
      includePlan: z.boolean().optional().describe("Include active execution plan & DAG steps (default: true)."),
      includeRecentWorkers: z
        .number()
        .int()
        .min(0)
        .max(20)
        .optional()
        .describe("Number of recent Workers to include (default: 5, max: 20)."),
    },
    async (args) => runMcpToolHandler(() => bridge.readProjectContext(args)),
  );

  // ---- 2. Project Lifecycle & Config ----
  server.tool(
    "anna_create_project",
    "Create a new managed project and return immediately with `projectId` (does NOT spawn a hidden captain turn; spawn Workers explicitly via `anna_spawn_worker`). When the user names a default Worker model / thinking level, pass it in `modelConfig` (exact `modelId` from `anna_list_models` + `thinking`). A populated non-git folder is not initialized silently: `git.status` is `pending_decision` and a decision card is raised.",
    {
      name: z.string().min(1),
      rootPath: z.string().min(1),
      orchestratorCli: CliDriverIdSchema.optional().describe("The project's default Worker CLI (default: modelConfig.cli, else global default CLI)."),
      modelConfig: McpBotModelConfigSchema.optional().describe(
        "The project's default Worker model: { cli?, modelId?, thinking? }. modelId must be an exact id from anna_list_models; thinking is one of " +
          ThinkingLevelSchema.options.join("/") +
          ".",
      ),
    },
    async (args) => runMcpToolHandler(() => bridge.createProjectFromMcp(args)),
  );

  server.tool(
    "anna_update_project",
    "Update an existing managed project's configuration (default Worker model/thinking/context/fast, CLI, name, description, project-level Worker systemPrompt, groupId, permissionPolicy, verifyCmd, logoPath, etc.) and broadcast live to the UI. Accepts projectId, exact name/slug, or rootPath.",
    {
      projectId: z
        .string()
        .min(1)
        .optional()
        .describe("Target project ID, exact project name/slug, or local rootPath."),
      projectIdOrName: z
        .string()
        .min(1)
        .optional()
        .describe("Alias for projectId (project ID, name/slug, or local rootPath)."),
      name: z.string().trim().min(1).max(120).optional().describe("New display name for the project."),
      description: z.string().nullable().optional().describe("Short description for the project (null to clear)."),
      systemPrompt: z
        .string()
        .nullable()
        .optional()
        .describe("Project-level Worker conventions prompt injected into every Worker of this project (null to clear)."),
      groupId: z
        .string()
        .nullable()
        .optional()
        .describe("Target project group ID or exact group name (null or empty string to ungroup)."),
      permissionPolicy: PermissionModeSchema.nullable()
        .optional()
        .describe("Per-project permission policy override: bypass | ask | askOnWrite | readOnly (null to inherit global default)."),
      botKind: BotKindSchema.optional().describe("Project kind: dev | ops | daily."),
      orchestratorCli: CliDriverIdSchema.optional().describe("Switch the project's default Worker CLI driver."),
      modelConfig: McpUpdateBotModelConfigSchema.optional().describe(
        "Partial default Worker model config update: { cli?, modelId?, thinking?, context?, fast? }. Unspecified fields keep their current values.",
      ),
      costBudgetUsd: z
        .number()
        .nonnegative()
        .optional()
        .describe("Deprecated legacy field (per-project budget caps are disabled)."),
      verifyCmd: z.string().nullable().optional().describe("Verification command run before merge (null to clear)."),
      logoPath: z
        .string()
        .nullable()
        .optional()
        .describe("Project logo image path (relative to rootPath or absolute; \"\" to auto-detect; null to clear)."),
      enabledRoles: z
        .array(z.string().trim().min(1).max(80))
        .nullable()
        .optional()
        .describe("Project roster enabled role IDs/codes (null = inherit all global roles)."),
      roleOverrides: z
        .record(z.string().min(1), ProjectRoleOverrideSchema.nullable())
        .nullable()
        .optional()
        .describe("Per-role overrides keyed by roleId (`primaryModel`, `fallbackModel`, `rolePrompt`; value null clears override)."),
    },
    async (args) => runMcpToolHandler(() => bridge.updateProjectFromMcp(args)),
  );

  registerListModelsTool(server, bridge);

  // ---- 3. Worker Direct Dispatch, Follow-up, Control & Discard ----
  const spawnWorkerSchema = {
    projectId: z
      .string()
      .min(1)
      .optional()
      .describe("Target project ID, exact name/slug, or local rootPath."),
    code: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .optional()
      .describe("Optional custom worker code (e.g. 'FE-WORKER', 'BE-WORKER'). Omit for automatic WORKER-N numbering."),
    planStepId: z.string().optional().describe("Optional execution plan step ID."),
    taskTitle: z
      .string()
      .min(1)
      .describe("Briefing V2 轮次卡 `C-xxx` 的一句话总标题（展示在卡片收起态，详细技术要求请放入 specMd）。"),
    taskSummary: z
      .string()
      .optional()
      .describe("Briefing V2 轮次卡目标摘要（人类可读、严格 ≤100 字，禁填原始 prompt）。"),
    specMd: z
      .string()
      .optional()
      .describe(
        "仅随当轮 `<round_task>` 下发给 Worker 的任务目标、验收标准、关键约束与目录边界；由 Worker 自主排查定位具体文件（无需替 Worker 硬编码具体行号改法）。",
      ),
    isolationMode: IsolationModeSchema.optional().describe(
      "Workspace isolation mode: 'worktree' (default for code edits) or 'direct' (in-place collaboration / read-only analysis with pre-edit backup).",
    ),
    cliDriver: CliDriverIdSchema.optional().describe("Worker CLI (default: project's default Worker CLI)."),
    modelId: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("Exact model id on that CLI from anna_list_models (omit to inherit project's default model)."),
    model: z.string().trim().min(1).optional().describe("Alias for modelId."),
    thinking: ThinkingLevelSchema.optional().describe(
      "Thinking / effort level: off | low | medium | high | extra (omit to inherit project default).",
    ),
    dependsOnAgentIds: z.array(z.string()).optional(),
    dependsOn: z.array(z.string()).optional(),
    allowedPaths: z.array(z.string()).optional(),
    handoffFromAgentIds: z
      .array(z.string().min(1))
      .optional()
      .describe("Upstream Worker IDs or codes whose handoff summaries are injected via @-Handoff."),
    checklist: z
      .array(ChecklistSeedSchema)
      .max(30)
      .optional()
      .describe("Initial independent deliverable goals (concise one-sentence items, max 30)."),
    bypassOrchestrator: z
      .boolean()
      .optional()
      .describe("When true, direct-chat mode: bypasses ANNA orchestrator and suppresses Auto-Wake."),
    agentRole: z
      .enum(["companion", "worker"])
      .optional()
      .describe(
        "Agent role. `companion` = standing direct-chat co-creation partner; `worker` = task executor (worktree coding slot / direct ops-release slot). Omit to infer: `bypassOrchestrator: true` → companion, else worker.",
      ),
    roleId: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .optional()
      .describe(
        "DEFAULT-FIRST role profile ID or code from the project's assembled team/roles (e.g. 'WORKER', 'UI-DESIGNER', 'ARCH-AUDITOR', 'REVIEWER', 'RELEASE', 'OPS', or custom roles). Prefer passing `roleId` on every spawn (audit/review MUST select read-only `ARCH-AUDITOR`/`REVIEWER` to enforce the hard `ro` sandbox; ops/analytics select `OPS`; release select `RELEASE`); only override `modelId`/`thinking` on top of `roleId` when the user explicitly names a temporary model. Disabled or uninstalled CLIs are skipped automatically to fallback/enabled default CLI.",
      ),
    profileId: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .optional()
      .describe(
        "Optional declarative AgentProfile ID from `anna_list_profiles` (zero hidden systemPrompt; applies model/thinking/isolationMode/toolPolicy/skills presets).",
      ),
    approvedDecisionId: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .optional()
      .describe(
        "Optional resolved & user-approved decision card ID (from `anna_ask_decision`) required to authorize spawning a role outside `project.enabledRoles` or overriding a role's primary/fallback model.",
      ),
    userConfirmedOverride: z
      .boolean()
      .optional()
      .describe(
        "Set true ONLY after the user explicitly confirmed a temporary role, domain, or model override in the current conversation; otherwise OrchestrationPolicy hard-blocks out-of-policy overrides.",
      ),
    forceNewSlot: z
      .boolean()
      .optional()
      .describe(
        "Default false. When a clean idle `waiting` slot of the same role/code exists, OrchestrationPolicy automatically reuses it in-place (`freshSession: true`) to prevent duplicate Workers. Set true ONLY for an explicit parallel/long-lived preview branch.",
      ),
    joinGroup: z
      .object({
        groupId: z.string().trim().min(1).max(120),
        expectedCount: z.number().int().min(1).max(64),
        joinPolicy: z.enum(["all_settled", "fail_fast"]).optional(),
      })
      .optional()
      .describe(
        "Optional parallel wave joinGroup barrier: buffers N sibling Worker settlements and emits ONLY ONE aggregated Auto-Wake to ANNA once all expectedCount members settle (or immediately on first failure under fail_fast).",
      ),
  };

  const handleSpawnWorker = async (args: {
    projectId?: string;
    code?: string;
    planStepId?: string;
    taskTitle: string;
    taskSummary?: string;
    specMd?: string;
    isolationMode?: "worktree" | "direct";
    cliDriver?: CliDriverId;
    modelId?: string;
    model?: string;
    thinking?: "off" | "low" | "medium" | "high" | "extra";
    dependsOnAgentIds?: string[];
    dependsOn?: string[];
    allowedPaths?: string[];
    handoffFromAgentIds?: string[];
    checklist?: Array<string | { title: string; summary?: string }>;
    bypassOrchestrator?: boolean;
    agentRole?: "companion" | "worker";
    roleId?: string;
    profileId?: string;
    approvedDecisionId?: string;
    userConfirmedOverride?: boolean;
    forceNewSlot?: boolean;
    joinGroup?: {
      groupId: string;
      expectedCount: number;
      joinPolicy?: "all_settled" | "fail_fast";
    };
  }) =>
    runMcpToolHandler(() => {
      const resolvedProjectId =
        args.projectId ?? (typeof defaultProjectId === "function" ? defaultProjectId() : defaultProjectId);
      if (!resolvedProjectId) {
        throw new McpToolError("INVALID_PARAMS", "projectId is required");
      }
      return bridge.spawnSubAgent({
        projectId: resolvedProjectId,
        code: args.code,
        planStepId: args.planStepId,
        taskTitle: args.taskTitle,
        ...(args.taskSummary !== undefined ? { taskSummary: args.taskSummary } : {}),
        specMd: args.specMd,
        isolationMode: args.isolationMode,
        cliDriver: args.cliDriver,
        modelId: args.modelId ?? args.model,
        thinking: args.thinking,
        dependsOn: args.dependsOnAgentIds ?? args.dependsOn,
        allowedPaths: args.allowedPaths,
        handoffFromAgentIds: args.handoffFromAgentIds,
        checklist: args.checklist,
        ...(args.bypassOrchestrator !== undefined ? { bypassOrchestrator: args.bypassOrchestrator } : {}),
        ...(args.agentRole ? { agentRole: args.agentRole } : {}),
        ...(args.roleId ? { roleId: args.roleId } : {}),
        ...(args.profileId ? { profileId: args.profileId } : {}),
        ...(args.approvedDecisionId ? { approvedDecisionId: args.approvedDecisionId } : {}),
        ...(args.userConfirmedOverride === true ? { userConfirmedOverride: true } : {}),
        ...(args.forceNewSlot === true ? { forceNewSlot: true } : {}),
        ...(args.joinGroup ? { joinGroup: args.joinGroup } : {}),
      });
    });

  server.tool(
    "anna_spawn_worker",
    "Dispatch a project Worker asynchronously under `OrchestrationPolicy` hard governance (ROLE-FIRST & REUSE-FIRST): (1) Always pass `roleId` from the project roster (`WORKER`, `UI-DESIGNER`, read-only `ARCH-AUDITOR`/`REVIEWER`, `RELEASE`, `OPS`, or custom; optional slot code e.g. `FE-WORKER`); backend enforces role whitelist, model-override guard, and role directory/domain `allowedPaths` boundaries. (2) Idle slot reuse: prefer `anna_send_to_worker` (supports `addAllowedPaths` / `freshSession: true`) to reuse an idle `waiting` slot; if `anna_spawn_worker` is called while a clean `waiting` slot of the same role/code exists, backend automatically reuses it in-place instead of spawning a duplicate Worker (duplicate busy `code` is rejected; pass `forceNewSlot: true` only for deliberate parallel preview branches). Merge standing slots with `keepWarm: true` by default. (3) Global & per-model concurrency limits are enforced across both spawn and wake. (4) Keep `specMd` focused on goal + acceptance criteria + directory boundary — let the Worker inspect and locate exact files autonomously.",
    spawnWorkerSchema,
    handleSpawnWorker,
  );

  server.tool(
    "anna_spawn_subagent",
    "Backward-compatible alias for `anna_spawn_worker`. Spawns a project Worker directly under the specified `projectId`.",
    spawnWorkerSchema,
    handleSpawnWorker,
  );

  const sendToWorkerSchema = {
    subAgentId: z.string().min(1).describe("Worker ID (`sa_...`) or unique active Worker code."),
    projectId: z
      .string()
      .min(1)
      .optional()
      .describe("Optional project ID / name / rootPath to disambiguate when multiple projects share the same Worker code."),
    prompt: z.string().min(1).optional().describe("Follow-up instruction, steering correction, or rework feedback."),
    instruction: z.string().min(1).optional().describe("Alias for prompt."),
    mode: z
      .enum(["auto", "steer", "rework"])
      .optional()
      .describe("Delivery mode: auto (default), steer (interrupt running worker), or rework (send review worker back to running)."),
    addAllowedPaths: z.array(z.string().min(1)).optional().describe("Optional extra advisory allowedPaths to append."),
    checklist: z
      .array(ChecklistSeedSchema)
      .max(30)
      .optional()
      .describe(
        "New deliverable checklist items (`{ title, summary }`, ≤100-char human-readable requirement). REQUIRED whenever the target Worker has no unarchived unfinished (`status !== 'done'`) active checklist items (e.g. waking a waiting slot for a new task or `freshSession: true`); optional only when at least one active unfinished item already exists (steer / rework / in-round follow-up).",
      ),
    freshSession: z
      .boolean()
      .optional()
      .describe(
        "Default false. When true and the Worker is idle (`waiting` / `review` / `failed`), reuse the SAME Worker id / sidebar card / worktree for an UNRELATED task with zero context: clears its CLI session (no old history), archives prior checklist items, allocates a brand-new Briefing V2 round card `C-xxx+1`, and fast-forwards a clean, behind-main `worktree` to the latest integration HEAD.",
      ),
    cliDriver: CliDriverIdSchema.optional().describe(
      "Optional CLI driver override when waking/reusing an idle Worker (`waiting` / `review` / `failed`). Omit to preserve the slot's existing CLI.",
    ),
    modelId: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .optional()
      .describe(
        "Optional model ID override when waking/reusing an idle Worker (`waiting` / `review` / `failed`). Omit to preserve the slot's existing model.",
      ),
    thinking: ThinkingLevelSchema.optional().describe(
      "Optional thinking effort override when waking/reusing an idle Worker (`waiting` / `review` / `failed`). Omit to preserve the slot's existing thinking level.",
    ),
    taskTitle: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe("Optional new Briefing V2 round card (`C-xxx+1`) title when starting a new round on a warm slot (also refreshes the Worker slot's current task title; omit for same-round rework/steer)."),
    taskSummary: z
      .string()
      .optional()
      .describe("Optional concise goal summary (≤100 chars) for the new V2 round card."),
    specMd: z
      .string()
      .optional()
      .describe(
        "Optional goal, acceptance criteria, constraints & scope for the new round (delivered in `<round_task>`; Worker locates exact files autonomously).",
      ),
    newRound: z
      .boolean()
      .optional()
      .describe("Default false. Explicitly start a brand-new Briefing V2 round card (`C-xxx+1`) and archive previous round checklist items on a warm slot even while keeping conversation context (`freshSession: false`)."),
    approvedDecisionId: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .optional()
      .describe("Optional resolved & approved decision card ID authorizing cross-domain `addAllowedPaths` expansion."),
    userConfirmedOverride: z
      .boolean()
      .optional()
      .describe("Set true ONLY after the user explicitly confirmed a cross-domain `addAllowedPaths` expansion."),
  };

  const handleSendToWorker = async (args: {
    subAgentId: string;
    projectId?: string;
    prompt?: string;
    instruction?: string;
    mode?: "auto" | "steer" | "rework";
    addAllowedPaths?: string[];
    checklist?: Array<string | { title: string; summary?: string }>;
    freshSession?: boolean;
    cliDriver?: CliDriverId;
    modelId?: string;
    thinking?: ThinkingLevel;
    taskTitle?: string;
    taskSummary?: string;
    specMd?: string;
    newRound?: boolean;
    approvedDecisionId?: string;
    userConfirmedOverride?: boolean;
  }) =>
    runMcpToolHandler(async () => {
      const text = (args.prompt ?? args.instruction ?? "").trim();
      if (!text) {
        throw new McpToolError("INVALID_PARAMS", "Either `prompt` or `instruction` must be provided.");
      }
      return bridge.sendToSubAgent({
        subAgentId: args.subAgentId,
        projectId: args.projectId,
        instruction: text,
        mode: args.mode ?? "auto",
        addAllowedPaths: args.addAllowedPaths,
        checklist: args.checklist,
        ...(args.freshSession === true ? { freshSession: true } : {}),
        ...(args.cliDriver ? { cliDriver: args.cliDriver } : {}),
        ...(args.modelId ? { modelId: args.modelId } : {}),
        ...(args.thinking ? { thinking: args.thinking } : {}),
        ...(args.taskTitle ? { taskTitle: args.taskTitle } : {}),
        ...(args.taskSummary !== undefined ? { taskSummary: args.taskSummary } : {}),
        ...(args.specMd !== undefined ? { specMd: args.specMd } : {}),
        ...(args.newRound === true ? { newRound: true } : {}),
        ...(args.approvedDecisionId ? { approvedDecisionId: args.approvedDecisionId } : {}),
        ...(args.userConfirmedOverride === true ? { userConfirmedOverride: true } : {}),
      });
    });

  server.tool(
    "anna_send_to_worker",
    "Send follow-up instructions, steering corrections, or rework feedback to an existing active/warm project Worker — the FIRST choice for dispatching work to an existing slot. Running workers receive queue/steer delivery; review/failed/waiting workers resume in-place in the same worktree. Pass `freshSession: true` to reuse an idle slot (same id / card / worktree) for an unrelated task with a zero-context session. Archived/terminal (`ok`/`archived`/`discarded`) workers cannot be cold-woken — spawn a fresh Worker via `anna_spawn_worker` with `handoffFromAgentIds: [subAgentId]` instead.",
    sendToWorkerSchema,
    handleSendToWorker,
  );

  server.tool(
    "anna_send_to_subagent",
    "Backward-compatible alias for `anna_send_to_worker`.",
    sendToWorkerSchema,
    handleSendToWorker,
  );

  server.tool(
    "anna_control_worker",
    "Control a Worker's lifecycle: pause, resume, kill, retry (reset worktree to base & re-run), fork (clone dirty worktree to experiment), rollback_direct (restore pre-edit direct backup), or archive (cleanly reclaim worktree & mark archived/`ok` while preserving `handoffSummaryMd` and history, distinct from error-discard).",
    {
      subAgentId: z.string().min(1).describe("Worker ID (`sa_...`) or unique Worker code."),
      projectId: z.string().min(1).optional().describe("Optional project ID / name / rootPath for code disambiguation."),
      action: z.enum(["pause", "resume", "kill", "retry", "fork", "rollback_direct", "archive"]),
      reason: z.string().optional().describe("Optional reason or extra hint for retry/fork/archive."),
      targetCliDriver: CliDriverIdSchema.optional().describe("Optional CLI override for retry or fork."),
      directionPrompt: z.string().optional().describe("Optional new direction prompt when action='fork'."),
    },
    async (args) => runMcpToolHandler(() => bridge.controlWorker(args)),
  );

  const discardWorkerSchema = {
    subAgentId: z.string().min(1).describe("Worker ID (`sa_...`) or unique Worker code."),
    projectId: z.string().min(1).optional().describe("Optional project ID / name / rootPath for disambiguation."),
    reason: z.string().optional(),
    deleteBranch: z.boolean().optional(),
  };

  const handleDiscardWorker = async (args: {
    subAgentId: string;
    projectId?: string;
    reason?: string;
    deleteBranch?: boolean;
  }) => runMcpToolHandler(() => bridge.discardSubAgent(args));

  server.tool(
    "anna_discard_worker",
    "Discard an unmerged Worker, terminate its process, and reclaim its worktree and temporary branch.",
    discardWorkerSchema,
    handleDiscardWorker,
  );

  server.tool(
    "anna_discard_subagent",
    "Backward-compatible alias for `anna_discard_worker`.",
    discardWorkerSchema,
    handleDiscardWorker,
  );

  // ---- 4. Anti-Bloat Lazy Inspection, Controlled Merge & Checklist Acceptance ----
  const inspectWorkerSchema = {
    subAgentId: z.string().min(1).describe("Worker ID (`sa_...`) or unique Worker code."),
    projectId: z.string().min(1).optional().describe("Optional project ID / name / rootPath for disambiguation."),
    filePath: z
      .string()
      .min(1)
      .optional()
      .describe("Optional single repo-relative file path to inspect its truncated unified hunk (omit for compact diffStat-only summary)."),
    maxPatchLines: z
      .number()
      .int()
      .min(1)
      .max(400)
      .optional()
      .describe("Max patch lines returned when `filePath` is specified (default: 160, max: 400)."),
    logTail: z
      .number()
      .int()
      .min(0)
      .max(30)
      .optional()
      .describe("Optional number of recent structured log lines to include (default: 0, max: 30)."),
  };

  const handleInspectWorker = async (args: {
    subAgentId: string;
    projectId?: string;
    filePath?: string;
    maxPatchLines?: number;
    logTail?: number;
  }) => runMcpToolHandler(() => bridge.inspectWorker(args));

  server.tool(
    "anna_inspect_worker",
    "Anti-bloat inspection of a Worker's delivery. By default returns ONLY `diffStat` (file counts + per-file add/del), `scopeViolations`, `riskFlags`, `checklist`, and `handoffSummaryMd` — NEVER full multi-file raw patches. Pass `filePath` only when you need a single file's truncated hunk.",
    inspectWorkerSchema,
    handleInspectWorker,
  );

  server.tool(
    "anna_inspect_subagent",
    "Backward-compatible alias for `anna_inspect_worker`.",
    inspectWorkerSchema,
    handleInspectWorker,
  );

  server.tool(
    "anna_trigger_merge",
    "Acquire the per-project merge mutex and execute the 4-step controlled merge pipeline (Finalize -> Rebase -> FF-Merge -> Verify -> Post-Merge) for a Worktree Worker in review/waiting state. Respects global `mergePolicy`: under `'on_demand'` (default), REQUIRES explicit user confirmation (`userConfirmed: true` or a resolved `approvedDecisionId`) before merging — inspect and report summary to the user first instead of silently merging; under `'auto_small_fix'`, autonomous merge is permitted. Defaults to `postMerge: 'keep_warm'` (`keepWarm: true`) — merges to main, archives this round's checklist items, aligns the worktree to latest main HEAD, and returns the Worker to `waiting` standby for reuse. Only pass `postMerge: 'archive'` or `keepWarm: false` to explicitly reclaim the worktree via GC and retire/archive the Worker. On MERGE_CONFLICT or VERIFY_FAILED, instruct the Worker via `anna_send_to_worker` to fix and resubmit.",
    {
      subAgentId: z.string().min(1).describe("Worker ID (`sa_...`) or unique Worker code."),
      projectId: z.string().min(1).optional().describe("Optional project ID / name / rootPath for disambiguation."),
      skipVerify: z.boolean().optional().describe("Skip Step 3 verify command (default: false)."),
      commitMessage: z.string().optional().describe("Optional commit message when finalizing uncommitted edits."),
      keepWarm: z
        .boolean()
        .optional()
        .describe("Keep worktree alive aligned to main, archive this round's checklist, and return Worker to `waiting` standby (default: true). Pass false to archive & GC worktree."),
      postMerge: z
        .enum(["keep_warm", "archive"])
        .optional()
        .describe("Explicit post-merge lifecycle mode: 'keep_warm' (default: retain worktree & return to waiting) or 'archive' (Worktree GC & retire/archive Worker)."),
      approvedDecisionId: z
        .string()
        .min(1)
        .optional()
        .describe("Resolved & approved decision card ID authorizing merge under `mergePolicy = 'on_demand'`."),
      userConfirmed: z
        .boolean()
        .optional()
        .describe("Set true ONLY when the user explicitly approved merging this Worker in chat (required under `mergePolicy = 'on_demand'` if no `approvedDecisionId`)."),
      confirmationNote: z
        .string()
        .max(240)
        .optional()
        .describe("Optional short audit note citing the user's merge approval."),
    },
    async (args) => runMcpToolHandler(() => bridge.triggerMerge(args)),
  );

  server.tool(
    "anna_update_checklist",
    "Update a Worker's task checklist with ANNA's full acceptance authority (can mark items `done`; for `direct` Workers in `review`, marking all items `done` returns the Worker to `waiting` standby). Optionally archive completed wave cards via `archiveWaveProjectId`. Card fields: `summary` = 「需求」, `feedback` = 「反馈」 (≤100-char conclusion); writing one never overwrites the other.",
    {
      subAgentId: z.string().min(1).optional().describe("Worker ID (`sa_...`) or unique Worker code (required unless only using archiveWaveProjectId)."),
      projectId: z.string().min(1).optional().describe("Optional project ID / name / rootPath for disambiguation."),
      items: z
        .array(
          z.object({
            id: z.string().min(1).optional(),
            title: z.string().min(1),
            summary: z.string().optional(),
            feedback: z
              .string()
              .optional()
              .describe("「反馈」精简结论（≤100 字）；与 summary（需求）分离，写入不覆盖 summary，传空串清空。"),
            status: TaskChecklistStatusSchema.optional(),
          }),
        )
        .max(30)
        .optional(),
      updates: z
        .array(
          z.object({
            id: z.string().min(1),
            status: TaskChecklistStatusSchema.optional(),
            title: z.string().min(1).optional(),
            summary: z.string().optional(),
            feedback: z
              .string()
              .optional()
              .describe("「反馈」精简结论（≤100 字）；与 summary（需求）分离，写入不覆盖 summary，传空串清空。"),
          }),
        )
        .optional(),
      add: z
        .array(
          z.union([
            z.string().min(1),
            z.object({
              title: z.string().min(1),
              summary: z.string().optional(),
              status: TaskChecklistStatusSchema.optional(),
            }),
          ]),
        )
        .max(30)
        .optional(),
      archiveWaveProjectId: z
        .string()
        .min(1)
        .optional()
        .describe("Optional project ID/name/path whose completed/terminal Worker wave cards should be archived."),
    },
    async (args) =>
      runMcpToolHandler(() =>
        bridge.updateSubAgentChecklist({
          subAgentId: args.subAgentId,
          projectId: args.projectId,
          actor: "anna",
          items: args.items,
          updates: args.updates,
          add: args.add,
          archiveWaveProjectId: args.archiveWaveProjectId,
        }),
      ),
  );

  // ---- 5. Memory, Plans, Arena, Meetings, Decisions & Schedules ----
  server.tool(
    "anna_write_global_memory",
    "Persist a cross-project global user redline, preference, or fact inherited by all projects (`__global__`).",
    {
      category: z.enum(["redline", "preference", "fact"]),
      content: z.string().min(1),
    },
    async (args) => runMcpToolHandler(() => bridge.writeGlobalMemory(args)),
  );

  server.tool(
    "anna_delete_global_memory",
    "Deactivate/delete a cross-project global memory entry (`__global__`) by memoryId.",
    {
      memoryId: z.string().trim().min(1).describe("Target global memory ID to delete (e.g. `gmem_...`)."),
    },
    async (args) => runMcpToolHandler(() => bridge.deleteGlobalMemory({ memoryId: args.memoryId })),
  );

  server.tool(
    "anna_search_global_memory",
    "Search global memory entries using SQLite FTS5 + CJK full-text ranking (including overflowed or historical entries not inlined in the frozen prefix snapshot).",
    {
      query: z.string().trim().min(1).max(300).describe("Keyword or phrase (supports Chinese/CJK and English)."),
      category: z
        .enum(["redline", "preference", "fact", "decision_digest"])
        .optional()
        .describe("Optional category filter."),
      includeInactive: z.boolean().optional().describe("Include deactivated/historical global memory entries (default: false)."),
      limit: z.number().int().min(1).max(50).optional().describe("Max hits to return (default: 15, max: 50)."),
    },
    async (args) => runMcpToolHandler(() => bridge.searchGlobalMemory(args)),
  );

  server.tool(
    "anna_update_project_memory",
    "Legacy compatibility: upsert or delete an isolated `project_memory` entry scoped to `projectId`. Note: database memory is reserved for ANNA Global Orchestrator (`anna_write_global_memory`); project redlines, architecture decisions, and lessons should be documented in repo docs (`AGENTS.md` -> `docs/DECISIONS.md` / `docs/LESSONS.md`) rather than `project_memory`.",
    {
      projectId: z.string().min(1).describe("Target project ID, exact name/slug, or local rootPath."),
      action: z.enum(["upsert", "delete"]).optional().describe("Action: 'upsert' (default) or 'delete'."),
      memoryId: z.string().min(1).optional().describe("Existing memory ID when updating or deleting."),
      category: z.enum(["redline", "decision", "preference", "verified_fact"]).optional(),
      title: z.string().optional(),
      content: z.string().optional(),
    },
    async (args) => runMcpToolHandler(() => bridge.updateProjectMemory(args)),
  );

  server.tool(
    "anna_upsert_plan",
    "Create or revise a project's orthogonal DAG execution plan with dependency steps and optional arena steps.",
    {
      projectId: z.string().min(1).describe("Target project ID, exact name/slug, or local rootPath."),
      title: z.string().min(1),
      goalPrompt: z.string().optional(),
      steps: z.array(
        z.object({
          stepCode: z.string().min(1),
          title: z.string().min(1).describe("一句话言简意赅说明任务意图与内容（详细要求请放入 specMd）。"),
          specMd: z.string().min(1),
          executionMode: z.enum(["single", "arena"]).optional(),
          preferredCli: CliDriverIdSchema,
          fanoutClis: z.array(CliDriverIdSchema).optional(),
          dependsOnStepCodes: z.array(z.string()).optional(),
          allowedPaths: z.array(z.string()).optional(),
          verifyCmd: z.string().optional(),
          isolationMode: IsolationModeSchema.optional(),
        }),
      ),
    },
    async (args) =>
      runMcpToolHandler(() =>
        bridge.upsertPlan({
          projectId: args.projectId,
          title: args.title,
          goalPrompt: args.goalPrompt ?? args.title,
          steps: args.steps.map((s) => ({
            stepCode: s.stepCode,
            title: s.title,
            specMd: s.specMd,
            executionMode: s.executionMode,
            preferredCli: s.preferredCli,
            fanoutClis: s.fanoutClis,
            dependsOn: s.dependsOnStepCodes,
            allowedPaths: s.allowedPaths,
            verifyCmd: s.verifyCmd,
            isolationMode: s.isolationMode,
          })),
        }),
      ),
  );

  server.tool(
    "anna_manage_arena",
    "Manage multi-CLI Best-of-N Arena races directly from ANNA: `fanout` (spawn candidates), `compare` (diffStat + verify + cost), `pick_winner` (merge winner & discard runners-up), or `cancel`.",
    {
      action: z.enum(["fanout", "compare", "pick_winner", "cancel"]),
      projectId: z.string().min(1).optional().describe("Required for action='fanout' (project ID / name / rootPath)."),
      arenaId: z.string().min(1).optional().describe("Required for compare / pick_winner / cancel."),
      title: z.string().min(1).optional(),
      taskSummary: z.string().optional(),
      specMd: z.string().min(1).optional(),
      cliDrivers: z.array(CliDriverIdSchema).min(2).max(4).optional(),
      thinking: ThinkingLevelSchema.optional(),
      dependsOnAgentIds: z.array(z.string()).optional(),
      allowedPaths: z.array(z.string()).optional(),
      verifyCmd: z.string().optional(),
      winnerSubAgentId: z.string().min(1).optional().describe("Required for action='pick_winner'."),
      mergeImmediately: z.boolean().optional(),
      autoDiscardOthers: z.boolean().optional(),
    },
    async (args) =>
      runMcpToolHandler(() =>
        bridge.manageArena({
          action: args.action,
          projectId: args.projectId,
          arenaId: args.arenaId,
          title: args.title,
          taskSummary: args.taskSummary,
          specMd: args.specMd,
          cliDrivers: args.cliDrivers,
          thinking: args.thinking,
          dependsOn: args.dependsOnAgentIds,
          allowedPaths: args.allowedPaths,
          verifyCmd: args.verifyCmd,
          winnerSubAgentId: args.winnerSubAgentId,
          mergeImmediately: args.mergeImmediately,
          autoDiscardOthers: args.autoDiscardOthers,
        }),
      ),
  );

  server.tool(
    "anna_ask_decision",
    "Raise a One-Tap Decision Card or external human-blocker reminder card to the user: use default `kind: 'decision'` for major architectural choices, high-risk actions (with structured risk preview), or team-member whitelist expansion (`approveTeamMemberRoleId`); use `kind: 'user_action'` with a concise `actionHint` (e.g. '请唤醒 MacBook 后点击继续') whenever blocked by an external step the agent cannot perform itself (sleeping/offline remote machine, CAPTCHA, manual login/OAuth, 2FA, physical/manual approval) — clicking 「我已处理，继续」 resumes via `resolveDecision`. Also supports `actionKind: 'human_action' | 'external_link'`.",
    {
      projectId: z.string().min(1).describe("Associated project ID, exact name/slug, or local rootPath."),
      subAgentId: z.string().min(1).optional(),
      category: z.string().min(1),
      title: z.string().min(1),
      description: z.string().min(1).optional(),
      contextMd: z.string().min(1).optional().describe("Alias for description."),
      severity: z.enum(["low", "medium", "high", "critical"]).optional(),
      commandPreview: z.string().optional(),
      kind: z
        .enum(["decision", "user_action"])
        .optional()
        .describe(
          "Card kind: 'decision' (default, architectural/approval choice) or 'user_action' (human-in-the-loop external blocker such as sleeping remote machine, CAPTCHA, or manual authorization).",
        ),
      actionHint: z
        .string()
        .max(DECISION_ACTION_HINT_MAX_LENGTH)
        .optional()
        .describe(
          "One-line instruction describing what the user needs to do before clicking continue (e.g. '请唤醒 MacBook 后点击继续'). Used with kind='user_action'.",
        ),
      actionKind: z
        .enum(["decision", "human_action", "external_link"])
        .optional()
        .describe("Card handover type: 'decision' (default), 'human_action' (manual step by user), or 'external_link' (open validated http/https URL & confirm)."),
      externalUrl: z
        .string()
        .url()
        .optional()
        .describe("Required for actionKind='external_link'; must use http:// or https://."),
      actionInstructions: z
        .string()
        .optional()
        .describe("Step-by-step instructions shown to the user for human_action / external_link handovers."),
      approveTeamMemberRoleId: z
        .string()
        .trim()
        .min(1)
        .max(80)
        .optional()
        .describe("Optional role ID/code to ask the user whether to add a role into the project's enabledRoles preference list. When approved by the user, the role is automatically added to the project."),
      nonBlocking: z
        .boolean()
        .optional()
        .describe("When true, creates the decision card and returns immediately without blocking the caller (ideal for soft role-addition prompts while proceeding with the nearest enabled role)."),
      timeoutMinutes: z
        .number()
        .min(0)
        .max(120)
        .optional()
        .describe("Optional wait timeout in minutes before returning a soft timeout fallback signal (leaving the card open for later user approval)."),
      riskPreview: z
        .object({
          command: z.string().optional(),
          targetPaths: z.array(z.string()).max(16).optional(),
          blastRadius: z.string().optional(),
          reversible: z.boolean().optional(),
          riskReasons: z.array(z.string()).max(10).optional(),
          dryRunOutput: z.string().max(4000).optional(),
        })
        .optional()
        .describe("Optional structured high-risk operation preview."),
      approvalBinding: z
        .object({
          action: z.string().min(1),
          projectId: z.string().min(1),
          channelId: z.string().nullable().optional(),
          targetCommit: z.string().nullable().optional(),
          argsHash: z.string().min(1),
          expiresAt: z.number().int().positive(),
        })
        .optional()
        .describe("Optional hash-bound single-use approval binding (returned by anna_manage_release preview for formal public/release channels)."),
      options: z
        .array(
          z.object({
            id: z.string().min(1),
            label: z.string().min(1),
            sub: z.string(),
            recommended: z.boolean().optional(),
            grantTrustRule: z.boolean().optional(),
          }),
        )
        .min(1)
        .optional(),
    },
    async (args) =>
      runMcpToolHandler(async () => {
        const desc = (args.description ?? args.contextMd ?? "").trim();
        if (!desc) {
          throw new McpToolError("INVALID_PARAMS", "Either `description` or `contextMd` must be provided.");
        }
        const kind = args.kind ?? "decision";
        const actionHint = args.actionHint?.trim() || undefined;
        const actionKind = args.actionKind ?? (kind === "user_action" ? "human_action" : "decision");
        const resolvedOptions =
          args.options && args.options.length > 0
            ? args.options.map((o) => ({
                id: o.id,
                label: o.label,
                sub: o.sub,
                ...(o.recommended ? { rec: true } : {}),
                ...(o.grantTrustRule ? { grantTrustRule: true } : {}),
              }))
            : args.approveTeamMemberRoleId
              ? [
                  {
                    id: "approve_add_member",
                    label: "同意加入项目角色",
                    sub: `批准将角色「${args.approveTeamMemberRoleId}」加入当前项目的启用角色列表`,
                    rec: true,
                  },
                  {
                    id: "reject",
                    label: "暂不加入",
                    sub: "保持当前项目已选角色不变（必要时由最临近角色软兜底）",
                  },
                ]
              : kind === "user_action"
                ? [
                    {
                      id: "continue",
                      label: "我已处理，继续",
                      sub: actionHint
                        ? `已完成「${actionHint}」，继续执行后续流程`
                        : "已完成人工处理，继续执行后续流程",
                      rec: true,
                    },
                    {
                      id: "cancel",
                      label: "暂不处理 / 跳过",
                      sub: "暂不执行该人工步骤并告知 ANNA",
                    },
                  ]
                : actionKind === "human_action" || actionKind === "external_link"
                  ? [
                      {
                        id: "completed",
                        label: "我已完成操作",
                        sub: "已按指引完成人工操作，继续执行后续步骤",
                        rec: true,
                      },
                      {
                        id: "cancel",
                        label: "取消 / 跳过",
                        sub: "暂不执行该人工步骤并告知 ANNA",
                      },
                    ]
                  : [];
        if (kind === "decision" && actionKind === "decision" && resolvedOptions.length < 2) {
          throw new McpToolError(
            "INVALID_PARAMS",
            "At least 2 options are required for standard decision cards.",
          );
        }
        return bridge.askDecision({
          projectId: args.projectId,
          subAgentId: args.subAgentId,
          category: args.category,
          title: args.title,
          description: desc,
          severity: args.severity,
          commandPreview: args.commandPreview,
          kind,
          ...(actionHint !== undefined ? { actionHint } : {}),
          actionKind,
          externalUrl: args.externalUrl,
          actionInstructions: args.actionInstructions,
          riskPreview: args.riskPreview,
          ...(args.approveTeamMemberRoleId
            ? { approveTeamMemberRoleId: args.approveTeamMemberRoleId }
            : {}),
          ...(args.nonBlocking !== undefined ? { nonBlocking: args.nonBlocking } : {}),
          ...(args.timeoutMinutes !== undefined ? { timeoutMinutes: args.timeoutMinutes } : {}),
          ...(args.approvalBinding ? { approvalBinding: args.approvalBinding } : {}),
          options: resolvedOptions,
        });
      }),
  );

  server.tool(
    "anna_resolve_decision",
    "Resolve a pending One-Tap Decision Card on behalf of the user via natural language.",
    {
      decisionId: z.string().min(1),
      optionId: z.string().min(1),
    },
    async (args) => runMcpToolHandler(() => bridge.resolveDecisionFromMcp(args)),
  );

  server.tool(
    "anna_create_schedule",
    "Create a Cron or interval heartbeat schedule executed by ANNA, optionally scoped to a specific `projectId` (for precheck cwd & project context).",
    {
      name: z.string().min(1),
      targetKind: z.enum(["anna", "project"]).optional().default("anna"),
      projectId: z.string().optional().describe("Optional project ID / name / rootPath to associate with this schedule."),
      triggerKind: z.enum(["cron", "interval"]).default("cron"),
      cronExpr: z.string().optional(),
      intervalMinutes: z.number().positive().optional(),
      prompt: z.string().min(1),
      enabled: z.boolean().optional(),
      precheckCmd: z.string().optional(),
      precheckTimeoutSec: z.number().int().min(1).max(600).optional(),
      missedRunGraceMinutes: z.number().int().min(0).max(1440).optional(),
      once: z.boolean().optional(),
      sessionMode: z.enum(["fresh", "reuse"]).optional(),
      resultsTo: z.string().optional(),
    },
    async (args) =>
      runMcpToolHandler(() =>
        bridge.createSchedule({
          name: args.name,
          targetKind: args.targetKind,
          projectId: args.projectId ?? null,
          triggerKind: args.triggerKind,
          cronExpr: args.cronExpr ?? null,
          intervalMinutes: args.intervalMinutes ?? null,
          prompt: args.prompt,
          enabled: args.enabled,
          precheckCmd: args.precheckCmd ?? null,
          precheckTimeoutSec: args.precheckTimeoutSec,
          missedRunGraceMinutes: args.missedRunGraceMinutes,
          once: args.once,
          sessionMode: args.sessionMode,
          resultsTo: args.resultsTo,
        }),
      ),
  );

  server.tool(
    "anna_list_schedules",
    "List scheduled Cron and heartbeat tasks across ANNA and projects.",
    {
      targetKind: z.enum(["anna", "project"]).optional(),
      projectId: z.string().optional(),
    },
    async (args) => runMcpToolHandler(() => bridge.listSchedules(args)),
  );

  server.tool(
    "anna_delete_schedule",
    "Delete a scheduled Cron or heartbeat task by scheduleId.",
    {
      scheduleId: z.string().min(1).describe("The ID of the schedule to delete."),
    },
    async (args) => runMcpToolHandler(() => bridge.deleteSchedule({ scheduleId: args.scheduleId })),
  );

  server.tool(
    "anna_manage_bookmarks",
    "Read/write the calendar 「收藏区」 (saved articles, links, notes) shown in the user's calendar. " +
      "`list` (optional `category` filter) → `{ bookmarks }`; `add` needs `title` (+ optional category/url/author/summary/tags); " +
      "`update` needs `bookmarkId` + any fields to change (`null` clears url/author/tags); `delete` needs `bookmarkId`. " +
      "Changes broadcast live to every client.",
    {
      action: z.enum(["list", "add", "update", "delete"]),
      bookmarkId: z.string().min(1).optional().describe("Target bookmark id (required for update / delete)."),
      category: z.string().optional().describe("Category name (list filter, or the bookmark's category on add/update; default '未分类')."),
      title: z.string().optional().describe("Bookmark title (required for add)."),
      url: z.string().nullable().optional(),
      author: z.string().nullable().optional(),
      summary: z.string().optional().describe("Short human-readable summary / note."),
      tags: z.array(z.string()).nullable().optional(),
    },
    async (args) => runMcpToolHandler(() => bridge.manageBookmarks(args)),
  );

  server.tool(
    "anna_manage_deliverables",
    "Manage the Briefing 「交付面板」 (deliverables ready for the user to inspect: images, docs, HTML/web pages, exe/installers, archives, folders). " +
      "`publish` needs `title` + `path` (optional `summary`, `kind`, `projectId`, `projectName`, `subAgentId`, `workerCode`; deduplicates by `path` and broadcasts live to the desktop panel); " +
      "`list` (optional `status`: pending|archived|all, `projectId`) → `{ deliverables }`; " +
      "`archive` / `unarchive` / `delete` need `deliverableId` (`delete` removes only the record, never files on disk).",
    {
      action: z.enum(["publish", "list", "archive", "unarchive", "delete"]),
      deliverableId: z.string().min(1).optional().describe("Target deliverable id (required for archive / unarchive / delete)."),
      status: z.enum(["pending", "archived", "all"]).optional().describe("Filter by status when action='list' (default 'all')."),
      title: z.string().optional().describe("Human-readable deliverable title (required for publish)."),
      path: z.string().optional().describe("Local absolute file/folder path or http(s) URL (required for publish)."),
      summary: z.string().nullable().optional().describe("Optional one-sentence description of what this deliverable contains."),
      kind: z
        .enum(["image", "doc", "web", "exe", "archive", "folder", "other"])
        .optional()
        .describe("Deliverable type; auto-inferred from path/extension when omitted."),
      projectId: z.string().nullable().optional().describe("Optional project id (or project filter for list)."),
      projectName: z.string().nullable().optional().describe("Optional project display name (auto-resolved when projectId is set)."),
      subAgentId: z.string().nullable().optional().describe("Optional producer Worker subAgentId."),
      workerCode: z.string().nullable().optional().describe("Optional producer Worker code (e.g. 'FE-WORKER')."),
    },
    async (args) => runMcpToolHandler(() => bridge.manageDeliverables(args)),
  );

  server.tool(
    "anna_manage_task_cards",
    "Manage Briefing V2 Todo `C-xxx` cards without spawning an Agent yet (stack pending tasks & launch later individually or in batch): " +
      "`create_todo` needs `projectId` + `title` (optional `goalSummary`, `specMd`, `checklist`, `roleId`, `workerCode`, `isolationMode`, `cliDriver`, `modelId`, `thinking`, `allowedPaths`) → allocates a real `C-xxx` card in `todo` status with ZERO Worker/worktree spawned; " +
      "`list` (optional `projectId`, `statuses` defaulting to `['todo']`, `limit`) → returns matching cards; " +
      "`update_todo` needs `cardId` (ID or `C-xxx` code) + fields to edit while still in `todo` status; " +
      "`discard_todo` needs `cardId` (+ optional `reason`) → cancels an unstarted Todo card; " +
      "`start_todo` needs `cardId` (+ optional overrides `roleId`/`workerCode`/`subAgentId`/`isolationMode`/`cliDriver`/`modelId`/`thinking`/`allowedPaths`/`forceNewSlot`) → promotes the EXACT `C-xxx` card in-place (`todo` → `running`) by reusing a clean idle slot or spawning a Worker; " +
      "`start_todos` (optional `cardIds` or `projectId`, `forceNewSlot`) → one-click batch-starts stacked Todo cards in FIFO order.",
    {
      action: z.enum(["create_todo", "update_todo", "list", "discard_todo", "start_todo", "start_todos"]),
      projectId: z
        .string()
        .min(1)
        .optional()
        .describe("Target project ID, exact name/slug, or local rootPath (required for create_todo; optional filter for list / start_todos / code lookup)."),
      cardId: z
        .string()
        .min(1)
        .optional()
        .describe("Target TaskCard ID (`tc_...`) or `C-xxx` code (required for update_todo / discard_todo / start_todo)."),
      cardIds: z
        .array(z.string().min(1))
        .min(1)
        .max(30)
        .optional()
        .describe("Optional explicit list of Todo card IDs / `C-xxx` codes to batch-start via action='start_todos' (omit to start all queued Todo cards in scope)."),
      title: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .optional()
        .describe("Concise one-line card title (required for create_todo)."),
      goalSummary: z
        .string()
        .trim()
        .max(400)
        .nullable()
        .optional()
        .describe("Optional concise goal summary (≤100 chars preferred)."),
      specMd: z
        .string()
        .max(40_000)
        .nullable()
        .optional()
        .describe("Optional goal, acceptance criteria, constraints & scope Markdown delivered to the Worker when started."),
      kind: z.enum(["code", "non_code", "research", "ops"]).optional(),
      checklist: z
        .array(
          z.union([
            z.string().trim().min(1).max(200),
            z.object({
              id: z.string().trim().min(1).optional(),
              title: z.string().trim().min(1).max(200),
              summary: z.string().trim().max(200).optional(),
            }),
          ]),
        )
        .max(30)
        .optional()
        .describe("Optional deliverable checklist items preserved onto the Worker when the Todo card starts."),
      roleId: z
        .string()
        .trim()
        .min(1)
        .max(80)
        .nullable()
        .optional()
        .describe("Optional planned RoleProfile ID/code (e.g. 'WORKER', 'UI-DESIGNER', 'ARCH-AUDITOR') applied on start."),
      workerCode: z
        .string()
        .trim()
        .min(1)
        .max(60)
        .nullable()
        .optional()
        .describe("Optional planned Worker slot code (e.g. 'FE-WORKER') applied on start."),
      subAgentId: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe("Optional existing warm Worker ID/code to bind directly on action='start_todo'."),
      isolationMode: IsolationModeSchema.nullable().optional(),
      cliDriver: CliDriverIdSchema.nullable().optional(),
      modelId: z.string().trim().min(1).max(120).nullable().optional(),
      thinking: ThinkingLevelSchema.nullable().optional(),
      allowedPaths: z.array(z.string().trim().min(1).max(260)).max(32).nullable().optional(),
      statuses: z
        .array(
          z.enum([
            "todo",
            "running",
            "blocked",
            "waiting",
            "review",
            "merged_unreleased",
            "releasing",
            "released",
            "archived",
            "failed",
            "discarded",
          ]),
        )
        .optional()
        .describe("Status filter for action='list' (defaults to ['todo'])."),
      reason: z.string().max(240).optional().describe("Optional reason when discarding a Todo card."),
      forceNewSlot: z.boolean().optional().describe("Bypass idle slot reuse when starting Todo card(s)."),
      limit: z.number().int().min(1).max(200).optional().describe("Max cards returned by action='list'."),
    },
    async (args) =>
      runMcpToolHandler(() =>
        bridge.manageTaskCards({
          ...args,
          projectId:
            args.projectId ??
            (args.action === "create_todo"
              ? typeof defaultProjectId === "function"
                ? defaultProjectId()
                : defaultProjectId
              : undefined),
        }),
      ),
  );

  server.tool(
    "anna_manage_release",
    "Manage Briefing V2.5 Releases (per-channel watermarks, 3-tier channel sniffing, objective artifact `record` settlement & `confirm` build/settlement). " +
      "`preview` needs `projectId` (optional `profileId`/`channelId`, `channels`) → lists Git-verified pending C-xxx cards & channel-scoped untracked commits; " +
      "`confirm` needs `projectId` AND Mode A (`batch_on_release`) hard confirmation (`approvedDecisionId` from a resolved decision card OR `userConfirmed: true` after explicit user approval) → builds & settles R-xxx for the target channel(s); " +
      "`record` needs `projectId` + `channelId` (or `profileId`) + verified local `artifactPaths` (supports `~/` and globs, e.g. `~/.anna/plugins/<id>`) or `remoteArtifacts` (64-char SHA-256 + sizeBytes > 0) → verifies commit reachability & streaming SHA-256, advances that channel's watermark (auto-growing undeclared channels), and settles covered cards without re-running build scripts; " +
      "`sniff` needs `projectId` → read-only 6-category repo feature scan returning channel drafts; " +
      "`apply_sniff` needs `projectId` → writes `.anna/releases.json` (V2) and seeds initial watermarks from history / latest Git tag; " +
      "`list` (optional `projectId`, `limit`) → returns recent releases; " +
      "`exempt_card` needs `cardId` (optional `channels` for per-channel exemption, `reason`) → exempts specific channel(s) or full card from release.",
    {
      action: z.enum(["preview", "confirm", "record", "sniff", "apply_sniff", "list", "exempt_card", "archive"]),
      projectId: z.string().min(1).optional().describe("Target project id or name (required for preview / confirm / record / sniff / apply_sniff)."),
      profileId: z.string().trim().min(1).max(60).optional().describe("Target release profile/channel id (alias of channelId)."),
      channelId: z.string().trim().min(1).max(60).optional().describe("Target release channel id (e.g. 'desktop', 'mobile-ota', 'mac-public', 'local-plugin'; auto-grows when undeclared)."),
      channelName: z.string().trim().min(1).max(60).optional().describe("Readable channel display name when organically growing a new channel via record."),
      version: z.string().trim().max(80).optional().describe("Version string (e.g. '0.9.4', '1.3.2 (9)'); auto-extracted from artifact / versionSource when omitted."),
      targetCommit: z.string().trim().min(4).max(100).optional().describe("Git commit SHA anchored to this recorded release (defaults to integration branch HEAD)."),
      releaseId: z.string().min(1).optional().describe("Target Release id (required for archive)."),
      cardId: z.string().min(1).optional().describe("Target TaskCard id (required for exempt_card)."),
      channels: z.array(z.string().trim().min(1).max(60)).optional().describe("Target channels (for preview/confirm or per-channel exempt_card)."),
      summaryMd: z.string().max(4000).optional().describe("Optional release notes summary for R-xxx."),
      packageCmd: z.string().max(1000).optional().describe("Optional headless packaging command to execute before artifact verification."),
      artifactPaths: z.array(z.string().min(1).max(1000)).optional().describe("Local artifact file/dir paths or globs (supports ~/ expansion, e.g. '~/.anna/plugins/<id>' or 'dist/*.dmg')."),
      remoteArtifacts: z
        .array(
          z.object({
            path: z.string().min(1).max(1000),
            sha256: z.string().min(1).max(128),
            sizeBytes: z.number().int().positive(),
            host: z.string().max(120).optional(),
          }),
        )
        .max(24)
        .optional()
        .describe("Verified remote artifact SHA-256 digests when built on a remote SSH host (e.g. macOS .dmg)."),
      persistToManifest: z.boolean().optional().describe("For record: persist organically grown channel into .anna/releases.json (default false)."),
      overwrite: z.boolean().optional().describe("For apply_sniff: overwrite existing .anna/releases.json (default false)."),
      skipPrebuiltCheck: z.boolean().optional().describe("Skip default dist/portable-ready inspection when using custom packaging."),
      reason: z.string().max(240).optional().describe("Optional reason when exempting a card from release."),
      limit: z.number().int().min(1).max(100).optional().describe("Max releases returned by list."),
      userConfirmed: z
        .boolean()
        .optional()
        .describe(
          "Required for action='confirm' in Mode A (`batch_on_release`) unless `approvedDecisionId` is passed. Set true ONLY after the user explicitly confirmed formal release in the conversation.",
        ),
      approvedDecisionId: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .optional()
        .describe(
          "Resolved & user-approved decision card ID authorizing Mode A (`batch_on_release`) formal release confirmation.",
        ),
      confirmationNote: z
        .string()
        .max(240)
        .optional()
        .describe("Optional short audit note recording user confirmation context for action='confirm'."),
      asyncScript: z
        .boolean()
        .optional()
        .describe("For action='confirm' in script mode: run packaging command asynchronously in background without blocking MCP (default auto-async whenever a package command executes)."),
    },
    async (args) => runMcpToolHandler(() => bridge.manageRelease(args)),
  );

  server.tool(
    "anna_manage_skills",
    "Manage local & multi-CLI Skills (Antigravity / Codex / OpenCode / project-scoped) in ~/.anna/skills/ and Settings → Skills. " +
      "Read actions: `list` (compact summary, optional query/projectId/groupId/tag/onlyIssues/includeBuiltins), `inspect` (full SKILL.md & file list), `doctor` (cross-CLI broken links, SHA-256 drift, duplicate copies & legacy .claude candidates), `check_updates`, `group_list`. " +
      "Write actions: `reload` (hot-reload catalog & idle sessions without restarting ANNA), `create` (author new SKILL.md), `update` (toggle enabled, edit bodyMd/description, set cliTargets/scope/bindings/groupId/tags), `import` (pull from local folder/SKILL.md/zip/GitHub/Git — gated by DecisionGate), `adopt` (migrate unmanaged physical skill into ~/.anna/skills & dedupe via NTFS junctions — gated by DecisionGate), `upgrade`, `sync` (repair junctions), `delete` (soft-delete managed skill to .trash), `group_create` / `group_update` / `group_delete`, `tag_set`.",
    {
      action: z.enum([
        "list",
        "inspect",
        "doctor",
        "check_updates",
        "reload",
        "create",
        "update",
        "import",
        "adopt",
        "upgrade",
        "sync",
        "delete",
        "group_list",
        "group_create",
        "group_update",
        "group_delete",
        "tag_set",
      ]),
      skillId: z.string().min(1).optional().describe("Target skill id or slug."),
      query: z.string().max(120).optional().describe("Keyword filter for action='list'."),
      projectId: z.string().min(1).optional().describe("Optional project id/name context."),
      includeBuiltins: z.boolean().optional().describe("Include read-only system/builtin skills in `list` (default false)."),
      onlyIssues: z.boolean().optional().describe("Return only skills with health issues or available updates in `list`."),
      groupId: z.string().min(1).nullable().optional().describe("Custom skill group id (filter for list, target for group_update/group_delete, or assignment for create/update/import/adopt)."),
      groupName: z.string().trim().min(1).max(60).optional().describe("Group name for group_create / group_update."),
      groupColor: z.string().trim().max(32).nullable().optional().describe("Optional hex/theme color for group_create / group_update."),
      tag: z.string().max(40).optional().describe("Single tag filter for action='list'."),
      tags: z.array(z.string().max(40)).max(24).optional().describe("Tag list for create / update / import / adopt / tag_set."),
      slug: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/).optional().describe("Directory slug for `create`."),
      name: z.string().min(1).max(80).optional().describe("Skill frontmatter `name`."),
      description: z.string().min(1).max(1024).optional().describe("Clear third-person trigger description."),
      bodyMd: z.string().max(200_000).optional().describe("Markdown instructions body."),
      references: z.record(z.string(), z.string().max(200_000)).optional().describe("Optional supporting text files under `references/<file>.md`."),
      enabled: z.boolean().optional().describe("Enable or disable the skill."),
      scope: z.enum(["global", "targeted"]).optional().describe("'global' = host CLIs; 'targeted' = specific groups/projects/workers."),
      bindings: z
        .object({
          groupIds: z.array(z.string()).optional(),
          projectIds: z.array(z.string()).optional(),
          subAgentIds: z.array(z.string()).optional(),
        })
        .optional(),
      cliTargets: z
        .array(z.enum(["antigravity", "codex", "opencode"]))
        .min(1)
        .optional()
        .describe("Target CLIs to mount this skill into (Claude is retired and disallowed)."),
      sourceKind: z.enum(["local_path", "github", "git_url", "zip", "skill_md"]).optional().describe("Import source type for action='import'."),
      source: z.string().min(1).max(2000).optional().describe("Local folder/SKILL.md/zip path, 'owner/repo', or Git/GitHub URL."),
      ref: z.string().max(120).optional().describe("Optional Git branch/tag/commit ref."),
      selectedSubpaths: z.array(z.string().min(1).max(260)).max(50).optional().describe("Specific subpaths in a multi-skill repository."),
      dedupeExisting: z.boolean().optional().describe("Replace identical unmanaged physical copies with junctions."),
    },
    async (args) => runMcpToolHandler(() => bridge.manageSkills(args)),
  );

  registerPushScratchpadTool(server, bridge, {
    source: "anna",
    sourceLabel: "ANNA",
  });

  registerReadThreadTool(server, bridge, {
    callerScope: "anna",
  });

  registerOpenVisualReviewTool(server, bridge, {
    callerScope: "anna",
    getProjectId: () =>
      typeof defaultProjectId === "function" ? defaultProjectId() : defaultProjectId,
  });

  // ---- C-266 Universal Four-Layer Memory V2 Engine (`anna_memory`) ----
  if (flags.v2Memory) {
    registerMemoryTool(server, bridge, {
      callerScope: "anna",
      getProjectId: () =>
        typeof defaultProjectId === "function" ? defaultProjectId() : defaultProjectId,
    });
  }

  // ---- C-266 Zero-Copy Worker Message Forwarding ----
  if (flags.v2ForwardCard) {
    server.tool(
      "anna_forward_message",
      "Zero-copy forward a Worker's raw reply directly from SQLite into the main ANNA chat stream as a collapsible forwarded message card (0 extra LLM tokens copied). Always prefer this over manually retyping or paraphrasing long reports, audit tables, or multi-section drafts from a Worker.",
      {
        subAgentId: z.string().min(1).describe("Source Worker ID (`sa_...`) or unique active Worker code."),
        seqId: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Optional specific message seqId in the Worker's chat; omit to forward the Worker's latest assistant reply."),
        note: z
          .string()
          .max(500)
          .optional()
          .describe("Optional short one-line orchestrator note displayed above the forwarded quote card."),
        projectId: z
          .string()
          .min(1)
          .optional()
          .describe("Optional project ID/name disambiguator when `subAgentId` is a Worker code."),
      },
      async (args) =>
        runMcpToolHandler(() =>
          bridge.forwardWorkerMessage({
            subAgentId: args.subAgentId,
            seqId: args.seqId,
            note: args.note,
            projectId:
              args.projectId ??
              (typeof defaultProjectId === "function" ? defaultProjectId() : defaultProjectId),
          }),
        ),
    );
  }

  // ---- Wave 2 N-P0-1: Declarative AgentProfile & ProjectTeamTemplate Discovery ----
  server.tool(
    "anna_list_profiles",
    "Read-only: list declarative specialist AgentProfiles (model/thinking/isolationMode/toolPolicy/skills/notes — zero hidden systemPrompt) and ProjectTeamTemplates so ANNA can select the right profile before spawning or switching a Worker.",
    {
      projectId: z.string().min(1).optional().describe("Optional project ID/name to include project-specific team templates."),
      includeBuiltin: z.boolean().optional().describe("Include curated built-in specialist profiles (default: true)."),
    },
    async (args) =>
      runMcpToolHandler(async () => {
        if (!bridge.listProfiles) {
          throw new McpToolError("INTERNAL_ERROR", "AgentProfile catalog is not available on this daemon.");
        }
        const resolvedProjectId =
          args.projectId ?? (typeof defaultProjectId === "function" ? defaultProjectId() : defaultProjectId);
        return bridge.listProfiles({
          projectId: resolvedProjectId,
          includeBuiltin: args.includeBuiltin,
        });
      }),
  );
}
