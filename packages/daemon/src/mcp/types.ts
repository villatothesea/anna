import type {
  BotKind,
  CliDriverId,
  ContextWindow,
  DecisionActionKind,
  DecisionApprovalBindingDTO,
  DecisionKind,
  DecisionOptionDTO,
  DecisionRiskPreviewDTO,
  DeliverableKind,
  IsolationMode,
  JoinGroupSpecDTO,
  PermissionMode,
  ProjectRoleOverrideDTO,
  ThinkingLevel,
  ProjectMemoryCategory,
  SubAgentDTO,
  TaskCardDTO,
  TaskCardKind,
  TaskCardStatus,
  TaskChecklistItem,
  TaskChecklistStatus,
  GlobalMemoryCategory,
  MemoryDomain,
  MemoryLayer,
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
    /** Orchestration V2: Force async/sync script release mode (omitted = auto-async whenever a package command runs). */
    asyncScript?: boolean;
  }) => Promise<unknown>;

  /** Briefing V2 Todo C-cards management (`anna_manage_task_cards`: create/update/list/discard/start/batch-start without spawning an Agent until started). */
  manageTaskCards: (input: {
    action: "create_todo" | "update_todo" | "list" | "discard_todo" | "start_todo" | "start_todos";
    projectId?: string;
    cardId?: string;
    cardIds?: string[];
    title?: string;
    goalSummary?: string | null;
    specMd?: string | null;
    kind?: TaskCardKind;
    checklist?: Array<string | { id?: string; title: string; summary?: string }>;
    roleId?: string | null;
    workerCode?: string | null;
    subAgentId?: string;
    isolationMode?: IsolationMode | null;
    cliDriver?: CliDriverId | null;
    modelId?: string | null;
    thinking?: ThinkingLevel | null;
    allowedPaths?: string[] | null;
    statuses?: TaskCardStatus[];
    reason?: string;
    forceNewSlot?: boolean;
    limit?: number;
  }) => Promise<unknown>;
  /** Start a single queued Todo `C-xxx` card (promotes the exact card in place `todo` → `running`). */
  startTodoTaskCard: (input: {
    cardId: string;
    roleId?: string;
    workerCode?: string;
    subAgentId?: string;
    isolationMode?: IsolationMode;
    cliDriver?: CliDriverId;
    modelId?: string;
    thinking?: ThinkingLevel;
    allowedPaths?: string[];
    forceNewSlot?: boolean;
    autoStart?: boolean;
    userConfirmedOverride?: boolean;
  }) => Promise<{ card: TaskCardDTO; subAgent: SubAgentDTO; reusedExistingSlot: boolean }>;
  /** Batch-start queued Todo `C-xxx` cards in FIFO order ("攒着一键开工"). */
  startTodoTaskCards: (input?: {
    cardIds?: string[];
    projectId?: string;
    forceNewSlot?: boolean;
    autoStart?: boolean;
    userConfirmedOverride?: boolean;
  }) => Promise<{
    started: Array<{ card: TaskCardDTO; subAgent: SubAgentDTO; reusedExistingSlot: boolean }>;
    failed: Array<{ cardId: string; code: string; error: string }>;
    totalRequested: number;
  }>;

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
    /** Internal: existing Todo `C-xxx` card ID to promote in place instead of allocating `C-xxx+1`. */
    existingTaskCardId?: string;
    /** Orchestration V2: Optional joinGroup wave barrier for single aggregated Auto-Wake. */
    joinGroup?: JoinGroupSpecDTO;
    /** Internal: whether to immediately launch the first CLI turn (default: true). */
    autoStart?: boolean;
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
    /** Optional CLI driver override when reusing an idle warm slot (`waiting` / `review` / `failed`). */
    cliDriver?: CliDriverId;
    /** Optional model ID override when reusing an idle warm slot (`waiting` / `review` / `failed`). */
    modelId?: string;
    /** Optional thinking effort override when reusing an idle warm slot (`waiting` / `review` / `failed`). */
    thinking?: ThinkingLevel;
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
    /** Internal: existing Todo `C-xxx` card ID to promote in place instead of allocating `C-xxx+1`. */
    existingTaskCardId?: string;
    /** Internal: whether to immediately launch the CLI turn (default: true). */
    autoStart?: boolean;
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
    approvedDecisionId?: string;
    userConfirmed?: boolean;
    confirmationNote?: string;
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
    approvalBinding?: DecisionApprovalBindingDTO;
    options: DecisionOptionDTO[];
  }) => Promise<unknown>;
  submitHandoff: (input: {
    subAgentId: string;
    summaryMd: string;
    changedFiles: string[];
    verifyCommandRan?: string;
    verifyPassed: boolean;
    evidenceRefs?: string[];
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
  /** C-266 Universal four-layer Memory V2 6-primitive engine (`anna_memory`) with runtime Identity + Reach::subtree ACL. */
  memoryV2?: (input: {
    callerScope: McpRoleScope;
    callerProjectId?: string;
    callerSubAgentId?: string;
    action: "recall" | "fetch" | "store" | "forget" | "list" | "consolidate";
    query?: string;
    scope?: string;
    uri?: string;
    uris?: string[];
    id?: string;
    layer?: MemoryLayer;
    domain?: MemoryDomain;
    title?: string;
    content?: string;
    summary?: string;
    category?: string;
    tags?: string[];
    ttlSeconds?: number;
    expiresAt?: number | null;
    confidence?: number;
    supersedesUri?: string;
    topK?: number;
    limit?: number;
    includeInactive?: boolean;
    dryRun?: boolean;
    similarityThreshold?: number;
  }) => Promise<unknown>;
  /** C-266 Zero-copy forward of a Worker reply directly into ANNA main chat (`anna_forward_message`). */
  forwardWorkerMessage: (input: {
    subAgentId: string;
    seqId?: number;
    note?: string;
    projectId?: string;
  }) => Promise<unknown>;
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
  /** C-212 / C-249 automated daemon-hosted Visual Review preview (`anna_open_visual_review`). */
  openVisualReview?: (input: {
    callerScope: McpRoleScope;
    callerProjectId?: string;
    callerSubAgentId?: string;
    projectId?: string;
    taskCardId?: string;
    staticDir?: string;
    targetUrl?: string;
    nshDir?: string;
    nshEntry?: string;
    nshMode?: "native" | "web";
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
    targetKind: "url" | "dir" | "nsh";
    nshMode?: "native" | "web" | null;
    nshPort?: number | null;
    nshRunning?: boolean;
    openWindow: boolean;
    browserAppLaunched: boolean;
    reused: boolean;
  }>;
}
