import type {
  BotKind,
  CliDriverId,
  ContextWindow,
  DecisionActionKind,
  DecisionKind,
  DecisionOptionDTO,
  DecisionRiskPreviewDTO,
  DeliverableKind,
  IsolationMode,
  PermissionMode,
  ProjectRoleOverrideDTO,
  ThinkingLevel,
  ProjectMemoryCategory,
  TaskChecklistItem,
  TaskChecklistStatus,
  GlobalMemoryCategory,
  ScratchpadSceneInput,
  SkillBindingsDTO,
  SkillCliTarget,
  SkillImportSourceKind,
  SkillScope,
} from "@anna/shared";
import type { UpsertPlanStepInput } from "../db/repos/plan.repo.ts";

export type McpRoleScope = "anna" | "captain" | "sub_agent";

export interface McpSessionContext {
  token: string;
  roleScope: McpRoleScope;
  projectId?: string;
  subAgentId?: string;
  createdAt: number;
  requestsCount: number;
  initializedAt: number | null;
  toolsListedAt: number | null;
  /** Number of `tools/list` requests seen on this token (monotonic; used for per-attach handshake checks). */
  toolsListCount: number;
  toolCallsCount: number;
  lastSeenAt: number | null;
  lastError: string | null;
}

export interface McpGatewayHealthSummary {
  healthy: boolean;
  toolsCount: number;
  activeSessions: number;
  handshakedSessions: number;
  totalRequests: number;
  totalToolCalls: number;
  authFailures: number;
  transportErrors: number;
  lastActivityAt: number | null;
  lastError: string | null;
}

/**
 * Orchestrator action bridge invoked by MCP tool handlers.
 */
export interface McpOrchestratorBridge {
  // Tier 1: ANNA Global & Direct-Control Operations
  listProjectsOverview: (input?: { includeIdle?: boolean }) => Promise<unknown>;
  readProjectContext: (input: {
    projectId: string;
    includeMemory?: boolean;
    includePlan?: boolean;
    includeRecentWorkers?: number;
  }) => Promise<unknown>;
  createProjectFromMcp: (input: {
    name: string;
    rootPath: string;
    orchestratorCli?: CliDriverId;
    /** The project's default Worker model (validated against the CLI's catalog). */
    modelConfig?: { cli?: CliDriverId; modelId?: string; thinking?: ThinkingLevel };
    /** Ignored in two-tier mode (kept optional for backward compatibility). */
    initialGoal?: string;
  }) => Promise<unknown>;
  updateProjectFromMcp: (input: {
    projectId?: string;
    projectIdOrName?: string;
    name?: string;
    description?: string | null;
    systemPrompt?: string | null;
    groupId?: string | null;
    permissionPolicy?: PermissionMode | null;
    botKind?: BotKind;
    orchestratorCli?: CliDriverId;
    modelConfig?: {
      cli?: CliDriverId;
      modelId?: string;
      thinking?: ThinkingLevel;
      context?: ContextWindow;
      contextWindow?: ContextWindow;
      fast?: boolean;
      fastMode?: boolean;
      enableWorktree?: boolean;
      enableHeartbeat?: boolean;
      enableMemoryDocs?: boolean;
    };
    costBudgetUsd?: number;
    verifyCmd?: string | null;
    logoPath?: string | null;
    enabledRoles?: string[] | null;
    roleOverrides?: Record<string, ProjectRoleOverrideDTO | null> | null;
  }) => Promise<unknown>;
  /** Read-only model catalog per CLI (ids / labels / thinking levels). */
  listModels: (input: { cli?: CliDriverId }) => Promise<unknown>;
  /** Wave 2 N-P0-1: List declarative AgentProfiles & project team templates (ZERO hidden systemPrompt). */
  listProfiles?: (input?: { projectId?: string; includeBuiltin?: boolean }) => Promise<unknown>;
  /** Wave 2 N-P0-1: Evaluate Bot toolPolicy before executing a Worker MCP tool. */
  checkBotMcpToolPolicy?: (subAgentId: string, toolName: string) => { allowed: boolean; reason?: string };
  resolveDecisionFromMcp: (input: {
    decisionId: string;
    optionId: string;
  }) => Promise<unknown>;
  writeGlobalMemory: (input: {
    category: Exclude<GlobalMemoryCategory, "decision_digest">;
    content: string;
  }) => Promise<unknown>;
  deleteGlobalMemory: (input: {
    memoryId: string;
  }) => Promise<unknown>;
  searchGlobalMemory: (input: {
    query: string;
    category?: GlobalMemoryCategory;
    includeInactive?: boolean;
    limit?: number;
  }) => Promise<unknown>;
  createSchedule: (input: {
    name: string;
    targetKind?: "anna" | "project";
    projectId?: string | null;
    triggerKind: "cron" | "interval";
    cronExpr?: string | null;
    intervalMinutes?: number | null;
    prompt: string;
    enabled?: boolean;
    precheckCmd?: string | null;
    precheckTimeoutSec?: number;
    missedRunGraceMinutes?: number;
    once?: boolean;
    sessionMode?: "fresh" | "reuse";
    resultsTo?: string;
  }) => Promise<unknown>;
  listSchedules: (input: {
    targetKind?: "anna" | "project";
    projectId?: string;
  }) => Promise<unknown>;
  deleteSchedule: (input: {
    scheduleId: string;
  }) => Promise<unknown>;
  /** Calendar 「收藏区」 CRUD for ANNA global (`anna_manage_bookmarks`). */
  manageBookmarks: (input: {
    action: "list" | "add" | "update" | "delete";
    bookmarkId?: string;
    category?: string;
    title?: string;
    url?: string | null;
    author?: string | null;
    summary?: string;
    tags?: string[] | null;
  }) => Promise<unknown>;
  /** Local & multi-CLI Skills governance for ANNA global (`anna_manage_skills`). */
  manageSkills: (input: {
    action:
      | "list"
      | "inspect"
      | "doctor"
      | "check_updates"
      | "reload"
      | "create"
      | "update"
      | "import"
      | "adopt"
      | "upgrade"
      | "sync"
      | "delete"
      | "group_list"
      | "group_create"
      | "group_update"
      | "group_delete"
      | "tag_set";
    skillId?: string;
    query?: string;
    projectId?: string;
    includeBuiltins?: boolean;
    onlyIssues?: boolean;
    groupId?: string | null;
    groupName?: string;
    groupColor?: string | null;
    tag?: string;
    tags?: string[];
    slug?: string;
    name?: string;
    description?: string;
    bodyMd?: string;
    references?: Record<string, string>;
    enabled?: boolean;
    scope?: SkillScope;
    bindings?: Partial<SkillBindingsDTO>;
    cliTargets?: SkillCliTarget[];
    sourceKind?: SkillImportSourceKind;
    source?: string;
    ref?: string;
    selectedSubpaths?: string[];
    dedupeExisting?: boolean;
  }) => Promise<unknown>;
  /** Briefing 「交付面板」 CRUD for ANNA global (`anna_manage_deliverables`). */
  manageDeliverables: (input: {
    action: "publish" | "list" | "archive" | "unarchive" | "delete";
    deliverableId?: string;
    status?: "pending" | "archived" | "all";
    title?: string;
    path?: string;
    summary?: string | null;
    kind?: DeliverableKind;
    projectId?: string | null;
    projectName?: string | null;
    subAgentId?: string | null;
    workerCode?: string | null;
  }) => Promise<unknown>;
  /** Briefing V2.5 Release reconciliation, channel sniffing & record/confirm settlement (`anna_manage_release`). */
  manageRelease: (input: {
    action: "preview" | "confirm" | "record" | "sniff" | "apply_sniff" | "list" | "exempt_card" | "archive";
    projectId?: string;
    profileId?: string;
    channelId?: string;
    channelName?: string;
    version?: string;
    targetCommit?: string;
    releaseId?: string;
    cardId?: string;
    channels?: string[];
    summaryMd?: string;
    packageCmd?: string;
    artifactPaths?: string[];
    remoteArtifacts?: Array<{
      path: string;
      sha256: string;
      sizeBytes: number;
      host?: string;
    }>;
    persistToManifest?: boolean;
    overwrite?: boolean;
    skipPrebuiltCheck?: boolean;
    reason?: string;
    limit?: number;
    /** Mode A (`batch_on_release`) explicit user confirmation flag for `action="confirm"`. */
    userConfirmed?: boolean;
    /** Resolved & user-approved decision card ID authorizing Mode A `action="confirm"`. */
    approvedDecisionId?: string;
    /** Optional audit note describing how/when the user confirmed the release. */
    confirmationNote?: string;
  }) => Promise<unknown>;

  // Direct Worker & Project Orchestration (used by ANNA and legacy captain scope during Phase 2)
  upsertPlan: (input: {
    projectId: string;
    title: string;
    goalPrompt: string;
    steps: UpsertPlanStepInput[];
  }) => Promise<unknown>;
  spawnSubAgent: (input: {
    projectId: string;
    /** Optional custom worker code/name (e.g. "FE-WORKER", "BE-WORKER"). Omit for automatic WORKER-N numbering. */
    code?: string;
    planStepId?: string;
    taskTitle: string;
    taskSummary?: string;
    specMd?: string;
    /** Defaults to the project's default Worker CLI. */
    cliDriver?: CliDriverId;
    /** Model id on that CLI (validated against its catalog; absent = inherit the project's model). */
    modelId?: string;
    thinking?: ThinkingLevel;
    dependsOn?: string[];
    allowedPaths?: string[];
    isolationMode?: IsolationMode;
    handoffFromAgentIds?: string[];
    checklist?: Array<string | { title: string; summary?: string }>;
    bypassOrchestrator?: boolean;
    agentRole?: "companion" | "worker";
    roleId?: string;
    profileId?: string;
    /** Resolved & user-approved decision card ID authorizing an out-of-policy role or model override. */
    approvedDecisionId?: string;
    /** Explicit confirmation flag when the user directly instructed a temporary role/model override. */
    userConfirmedOverride?: boolean;
    /** Explicitly bypass idle waiting slot auto-reuse (e.g., long-lived preview branch or deliberate parallel isolation). */
    forceNewSlot?: boolean;
  }) => Promise<unknown>;
  sendToSubAgent: (input: {
    subAgentId: string;
    projectId?: string;
    instruction: string;
    mode?: "auto" | "steer" | "rework";
    addAllowedPaths?: string[];
    checklist?: Array<string | { title: string; summary?: string }>;
    /** Reuse an idle Worker in place with a zero-context session (see `anna_send_to_worker`). */
    freshSession?: boolean;
    /** Optional new V2 round card (`C-xxx+1`) title when starting a new round on a warm slot. */
    taskTitle?: string;
    /** Optional concise V2 round card goal summary (<=100 chars). */
    taskSummary?: string;
    /** Optional detailed technical spec delivered in `<round_task>` for the new round. */
    specMd?: string;
    /** Explicitly allocate a brand-new V2 round card (`C-xxx+1`) and archive previous round checklist even when `freshSession: false`. */
    newRound?: boolean;
    /** Optional resolved & approved decision card ID authorizing cross-domain `addAllowedPaths` expansion. */
    approvedDecisionId?: string;
    /** Explicit user confirmation flag authorizing cross-domain `addAllowedPaths` expansion. */
    userConfirmedOverride?: boolean;
  }) => Promise<unknown>;
  controlWorker: (input: {
    subAgentId: string;
    projectId?: string;
    action: "pause" | "resume" | "kill" | "retry" | "fork" | "rollback_direct" | "archive";
    reason?: string;
    targetCliDriver?: CliDriverId;
    directionPrompt?: string;
  }) => Promise<unknown>;
  inspectWorker: (input: {
    subAgentId: string;
    projectId?: string;
    filePath?: string;
    maxPatchLines?: number;
    logTail?: number;
  }) => Promise<unknown>;
  discardSubAgent: (input: {
    subAgentId: string;
    projectId?: string;
    reason?: string;
    deleteBranch?: boolean;
  }) => Promise<unknown>;
  triggerMerge: (input: {
    subAgentId: string;
    projectId?: string;
    skipVerify?: boolean;
    commitMessage?: string;
    lockTimeoutMs?: number;
    keepWarm?: boolean;
    postMerge?: "keep_warm" | "archive";
    archive?: boolean;
  }) => Promise<unknown>;
  fanoutArena: (input: {
    projectId: string;
    title: string;
    taskSummary?: string;
    specMd: string;
    cliDrivers: CliDriverId[];
    thinking?: ThinkingLevel;
    dependsOn?: string[];
    allowedPaths?: string[];
    verifyCmd?: string;
  }) => Promise<unknown>;
  manageArena: (input: {
    action: "fanout" | "compare" | "pick_winner" | "cancel";
    projectId?: string;
    arenaId?: string;
    title?: string;
    taskSummary?: string;
    specMd?: string;
    cliDrivers?: CliDriverId[];
    thinking?: ThinkingLevel;
    dependsOn?: string[];
    allowedPaths?: string[];
    verifyCmd?: string;
    winnerSubAgentId?: string;
    mergeImmediately?: boolean;
    autoDiscardOthers?: boolean;
  }) => Promise<unknown>;
  updateProjectMemory: (input: {
    projectId: string;
    action?: "upsert" | "delete";
    memoryId?: string;
    category?: ProjectMemoryCategory;
    title?: string;
    content?: string;
  }) => Promise<unknown>;

  // Shared / Tier 2 Worker
  readSubAgentContext: (input: {
    subAgentId: string;
    includeUpstreamDiffSummary?: boolean;
  }) => Promise<unknown>;
  postSubAgentUpdate: (input: {
    subAgentId: string;
    summary: string;
    phase?: "analyzing" | "coding" | "testing" | "blocked";
  }) => Promise<unknown>;
  askDecision: (input: {
    projectId: string;
    subAgentId?: string;
    category: string;
    title: string;
    description: string;
    severity?: "low" | "medium" | "high" | "critical";
    commandPreview?: string;
    kind?: DecisionKind;
    actionHint?: string;
    actionKind?: DecisionActionKind;
    externalUrl?: string;
    actionInstructions?: string;
    riskPreview?: DecisionRiskPreviewDTO;
    approveTeamMemberRoleId?: string;
    nonBlocking?: boolean;
    timeoutMinutes?: number;
    trustFingerprint?: string;
    options: DecisionOptionDTO[];
  }) => Promise<unknown>;
  submitHandoff: (input: {
    subAgentId: string;
    summaryMd: string;
    changedFiles: string[];
    verifyCommandRan?: string;
    verifyPassed: boolean;
  }) => Promise<unknown>;
  updateSubAgentChecklist: (input: {
    subAgentId?: string;
    projectId?: string;
    actor: "anna" | "captain" | "sub_agent";
    items?: Array<{ id?: string; title: string; summary?: string; feedback?: string; status?: TaskChecklistStatus }>;
    updates?: Array<{ id: string; status?: TaskChecklistStatus; title?: string; summary?: string; feedback?: string }>;
    add?: Array<string | { title: string; summary?: string; feedback?: string; status?: TaskChecklistStatus }>;
    archiveWaveProjectId?: string;
  }) => Promise<{ subAgentId?: string; checklist?: TaskChecklistItem[]; archivedSubAgentIds?: string[] }>;
  /** Persisted vector diagram push (`anna_push_scratchpad` — creates a new history board). */
  pushScratchpad: (input: {
    scene: ScratchpadSceneInput;
    source: "anna" | "worker" | "user";
    sourceLabel?: string;
    projectId?: string;
    subAgentId?: string;
  }) => Promise<{ pushed: true; id: string; nodeCount: number; edgeCount: number; pushedAt: number }>;
  /** C-131 read-only cross-session thread history reader (`anna_read_thread`) with strict RBAC & scope isolation. */
  readThread: (input: {
    callerScope: McpRoleScope;
    callerProjectId?: string;
    callerSubAgentId?: string;
    channel?: "anna" | "sub_agent" | "project";
    projectId?: string;
    subAgentId?: string;
    limit?: number;
    beforeSeqId?: number;
    afterSeqId?: number;
    query?: string;
    maxCharsPerMessage?: number;
  }) => Promise<unknown>;
  /** C-212 automated daemon-hosted Visual Review preview (`anna_open_visual_review`). */
  openVisualReview?: (input: {
    callerScope: McpRoleScope;
    callerProjectId?: string;
    callerSubAgentId?: string;
    projectId?: string;
    taskCardId?: string;
    staticDir?: string;
    targetUrl?: string;
    title?: string;
    openWindow?: boolean;
  }) => Promise<{
    sessionId: string;
    proxyUrl: string;
    projectId: string | null;
    projectName: string | null;
    taskCardId: string | null;
    taskCardCode: string | null;
    taskCardTitle: string | null;
    title: string;
    targetKind: "url" | "dir";
    openWindow: boolean;
    browserAppLaunched: boolean;
    reused: boolean;
  }>;
}
