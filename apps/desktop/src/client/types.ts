import type { ImageAsset } from "nsh";
import type { DiffSide } from "nsh/base";
import type { CornerStyle } from "../theme/nord";
import type {
  AgentTokenUsageDTO as AgentTokenUsage,
  AgentTraceItemDTO as AgentTraceItem,
  AgentTraceKind,
  AgentTraceScopeDTO as AgentTraceScope,
  AgentTraceScopeKind,
  AgentTraceStatus,
  AgentTurnStatus,
  AgentTurnSummaryDTO as AgentTurnSummary,
  AuditModelUsageRowDTO as AuditModelUsageRow,
  AuditProjectUsageRowDTO as AuditProjectUsageRow,
  AuditStatsDTO as AuditStats,
  AuditTimeRange,
  AuditTraceEntryDTO as AuditTraceEntry,
  AuditUsageAggregateDTO as AuditUsageAggregate,
  BotAvatarId,
  BotKind,
  CalendarTodoItemDTO as CalendarTodoItem,
  ChatDeliveryMode,
  ChatQueueDeferReason,
  ChatRailPosition,
  ChatRoutedFrom,
  CliDriverId,
  CliInstallMethod,
  CliInstallProgressDTO as CliInstallProgress,
  CliInstallStatus,
  CliPricingEntryDTO as CliPricingEntry,
  CliPricingTableDTO as CliPricingTable,
  CliUpdateInfoDTO as CliUpdateInfo,
  CliUpdateStatus,
  CliWorkModeOptionDTO as CliWorkModeOption,
  CloseWindowAction,
  ContextWindow,
  DeliverableDTO as DeliverableItem,
  DeliverableKind,
  DeliverableStatus,
  DecisionKind,
  DiffStatDisplayMode,
  ExecutionPlanDTO,
  ExternalMcpBindingsDTO,
  ExternalMcpJsonValidationResultDTO,
  ExternalMcpScope,
  ExternalMcpServerDTO,
  ExternalMcpTransport,
  FileClickAction,
  ForwardedFromMetaDTO as ForwardedFromMeta,
  FsOpenPathMode,
  IsolationMode,
  MemoryConsolidateActionDTO,
  MemoryConsolidateResultDTO,
  MemoryDomain,
  MemoryLayer,
  MemoryNodeDTO,
  MemoryRecallHitDTO,
  ParsedExternalMcpServerInput,
  PendingCliHandoffDTO as PendingCliHandoff,
  PlanStatus,
  PlanStepDTO,
  PlanStepStatus,
  ProjectReleaseSyncSummaryDTO,
  QuotaDisplayConfigDTO,
  ReleaseArtifactCheckDTO as ReleaseArtifactCheck,
  ReleaseDTO as ReleaseRecord,
  ReleaseProfileDTO,
  ReleaseProfileMode,
  ReleaseStatus,
  ReleaseUntrackedCommitDTO as ReleaseUntrackedCommit,
  ScheduleSessionMode,
  ScheduleStatus as ScheduleLastStatus,
  ScheduleTriggerKind,
  SkillItemDTO as SkillItem,
  SkillSource,
  SystemUpdateSource,
  SystemUpdateStatusDTO as SystemUpdateStatus,
  TaskCardDTO as TaskCardRecord,
  TaskCardItemDTO as TaskCardItem,
  TaskCardKind,
  TaskCardLivePhase,
  TaskCardStatus,
  TaskChecklistItem,
  TaskChecklistStatus,
  ThinkingLevel,
} from "../../../../packages/shared/src/domain";
export {
  resolveCliWorkModes,
  resolveDefaultCliWorkMode,
  type CliWorkModeOptionDTO,
} from "../../../../packages/shared/src/domain";
import {
  DEFAULT_FASTSH_PRESET,
  DEFAULT_FASTSH_RUNTIME_OPTIONS,
  FASTSH_PRESETS,
  formatFastshUpdateLabel,
  isFastshVersionNewer,
  type FastshBinarySource,
  type FastshBuiltinPresetId,
  type FastshConfig,
  type FastshDoctorResult,
  type FastshGetStatusParams,
  type FastshInstallStage,
  type FastshPresetId,
  type FastshReloadIdleWorkersResult,
  type FastshRuntimeOptions,
  type FastshWorkerReloadSummary,
} from "../../../../packages/shared/src/fastsh";
import {
  HUACNLEE_CARGO_REPO_URL,
  HUACNLEE_CARGO_RELEASES_URL,
  formatCargoToolUpdateLabel,
  isCargoToolVersionNewer,
  type CargoToolGetStatusParams,
  type CargoToolInstallProgress,
  type CargoToolInstallResult,
  type CargoToolInstallStage,
  type CargoToolSetConfigPatch,
  type CargoToolStatus,
  type CargoToolUpdateResult,
} from "../../../../packages/shared/src/cargo-tool";
import {
  isValidCustomToolId,
  resolveCustomToolEnv,
  validateCustomToolManifest,
  type CustomToolApplyResultDTO,
  type CustomToolDefinitionDTO,
  type CustomToolDeleteResultDTO,
  type CustomToolDetectResultDTO,
  type CustomToolEntryDTO,
  type CustomToolFieldOption,
  type CustomToolFieldSchema,
  type CustomToolFieldType,
  type CustomToolInstallCmdDTO,
  type CustomToolListResultDTO,
  type CustomToolManifestDTO,
  type CustomToolManifestValidationResult,
  type CustomToolStatusDTO,
  type CustomToolUpsertResultDTO,
} from "../../../../packages/shared/src/custom-tools";
import {
  DEFAULT_QUOTA_DISPLAY_CONFIG,
  normalizeQuotaDisplayConfig,
} from "../../../../packages/shared/src/quota";
import {
  DEFAULT_ORCHESTRATION_SETTINGS,
  DEFAULT_ROLE_GROUP_SEEDS,
  DEFAULT_ROLE_PROFILE_SEEDS,
  ROLE_GROUP_CODING_ID,
  ROLE_GROUP_UNGROUPED_ID,
  getBuiltinRoleProfileDefault,
  isBuiltinRoleProfileModified,
  mergeOrchestrationSettings,
  normalizeOrchestrationSettings,
  normalizeRoleGroupId,
  normalizeRoleGroupIds,
  resolveEffectiveProjectRoles,
  resolveRoleGroupId,
  resolveRoleGroupIds,
  resolveRoleIdAlias,
  resolveRoleToolPolicy,
  sanitizeProjectRoleOverrides,
  sanitizeRoleAllowedPaths,
  type EffectiveProjectRoleDTO,
  type MergePolicy,
  type ModelCooldownEntryDTO,
  type OrchestrationSettingsDTO,
  type OrchestrationSettingsPatchDTO,
  type ProjectRoleOverrideDTO,
  type ReleaseMode,
  type RoleGroupDTO,
  type RoleModelTargetDTO,
  type RoleProfileDTO,
} from "../../../../packages/shared/src/orchestration";
import {
  normalizeBotToolPolicy,
  type BotToolPolicyInput,
} from "../../../../packages/shared/src/agent-profile-presets";
import type {
  PairedDeviceDTO,
  PairingExchangeResultDTO,
  PairingPayloadDTO,
  RelayConnectionStatus,
  RemoteDeviceType,
  RemotePeerBriefingCardDTO,
  RemotePeerBriefingCountsDTO,
  RemotePeerBriefingDTO,
  RemotePeerBriefingResultDTO,
  RemotePeerBriefingUpdatedEventDTO,
  RemotePeerConnectionMode,
  RemotePeerDisplayPrefs,
  RemotePeerDisplayTarget,
  RemotePeerDTO,
  RemotePeerHealthDTO,
  RemotePeerMainChatDTO,
  RemotePeerMainChatEventDTO,
  RemotePeerOverviewDTO,
  RemotePeerPendingReleaseChannelDTO,
  RemotePeerPendingReleaseDTO,
  RemotePeerPingResultDTO,
  RemotePeerProjectSummaryDTO,
  RemotePeerPromptResultDTO,
  RemotePeerSendResultDTO,
  RemotePeerSnapshotDTO,
  RemotePeerStatus,
  RemotePeerWorkerSummaryDTO,
} from "../../../../packages/shared/src/remote";

export const DEFAULT_REMOTE_PEER_DISPLAY_PREFS: Readonly<RemotePeerDisplayPrefs> = Object.freeze({
  onlyMainChat: false,
  mergeBriefing: false,
  displayTarget: "right",
});

export function normalizeRemotePeerDisplayPrefs(
  input?: Partial<RemotePeerDisplayPrefs> | null,
): RemotePeerDisplayPrefs {
  return {
    onlyMainChat: Boolean(input?.onlyMainChat ?? DEFAULT_REMOTE_PEER_DISPLAY_PREFS.onlyMainChat),
    mergeBriefing: Boolean(input?.mergeBriefing ?? DEFAULT_REMOTE_PEER_DISPLAY_PREFS.mergeBriefing),
    displayTarget:
      input?.displayTarget === "center" || input?.displayTarget === "right"
        ? input.displayTarget
        : DEFAULT_REMOTE_PEER_DISPLAY_PREFS.displayTarget,
  };
}

export function formatRemotePeerBriefingGroupLabel(displayName: string): string {
  const clean = displayName.trim() || "Remote";
  return `远程节点 · ${clean}`;
}

export {
  DEFAULT_FASTSH_PRESET,
  DEFAULT_FASTSH_RUNTIME_OPTIONS,
  DEFAULT_ORCHESTRATION_SETTINGS,
  DEFAULT_QUOTA_DISPLAY_CONFIG,
  DEFAULT_ROLE_GROUP_SEEDS,
  DEFAULT_ROLE_PROFILE_SEEDS,
  FASTSH_PRESETS,
  ROLE_GROUP_CODING_ID,
  ROLE_GROUP_UNGROUPED_ID,
  formatFastshUpdateLabel,
  getBuiltinRoleProfileDefault,
  isBuiltinRoleProfileModified,
  isFastshVersionNewer,
  mergeOrchestrationSettings,
  normalizeBotToolPolicy,
  normalizeOrchestrationSettings,
  normalizeQuotaDisplayConfig,
  normalizeRoleGroupId,
  normalizeRoleGroupIds,
  resolveEffectiveProjectRoles,
  resolveRoleGroupId,
  resolveRoleGroupIds,
  resolveRoleIdAlias,
  resolveRoleToolPolicy,
  sanitizeProjectRoleOverrides,
  sanitizeRoleAllowedPaths,
};
export type {
  BotToolPolicyInput,
  EffectiveProjectRoleDTO,
  MergePolicy,
  ModelCooldownEntryDTO,
  OrchestrationSettingsDTO,
  OrchestrationSettingsPatchDTO,
  ProjectRoleOverrideDTO,
  QuotaDisplayConfigDTO,
  ReleaseMode,
  RoleGroupDTO,
  RoleModelTargetDTO,
  RoleProfileDTO,
  AgentTokenUsage,
  AgentTraceItem,
  AgentTraceKind,
  AgentTraceScope,
  AgentTraceScopeKind,
  AgentTraceStatus,
  AgentTurnStatus,
  AgentTurnSummary,
  AuditModelUsageRow,
  AuditProjectUsageRow,
  AuditStats,
  AuditTimeRange,
  AuditTraceEntry,
  AuditUsageAggregate,
  BotAvatarId,
  BotKind,
  CalendarTodoItem,
  ChatDeliveryMode,
  ChatRailPosition,
  ChatRoutedFrom,
  CliDriverId,
  CliPricingEntry,
  CliPricingTable,
  CliInstallMethod,
  CliInstallProgress,
  CliInstallStatus,
  CliUpdateInfo,
  CliUpdateStatus,
  CloseWindowAction,
  ContextWindow,
  DeliverableItem,
  DeliverableKind,
  DeliverableStatus,
  DecisionKind,
  ExecutionPlanDTO,
  ExternalMcpBindingsDTO,
  ExternalMcpJsonValidationResultDTO,
  ExternalMcpScope,
  ExternalMcpServerDTO,
  ExternalMcpTransport,
  ForwardedFromMeta,
  FastshBinarySource,
  FastshBuiltinPresetId,
  FastshConfig,
  FastshDoctorResult,
  FastshGetStatusParams,
  FastshInstallStage,
  FastshPresetId,
  FastshReloadIdleWorkersResult,
  FastshRuntimeOptions,
  FastshWorkerReloadSummary,
  FileClickAction,
  DiffStatDisplayMode,
  FsOpenPathMode,
  IsolationMode,
  PairedDeviceDTO,
  PairingExchangeResultDTO,
  PairingPayloadDTO,
  ParsedExternalMcpServerInput,
  PendingCliHandoff,
  PlanStatus,
  PlanStepDTO,
  PlanStepStatus,
  RelayConnectionStatus,
  RemotePeerBriefingCardDTO,
  RemotePeerBriefingCountsDTO,
  RemotePeerBriefingDTO,
  RemotePeerBriefingResultDTO,
  RemotePeerBriefingUpdatedEventDTO,
  RemotePeerDisplayPrefs,
  RemotePeerDisplayTarget,
  RemotePeerHealthDTO,
  RemotePeerMainChatDTO,
  RemotePeerMainChatEventDTO,
  RemotePeerOverviewDTO,
  RemotePeerPendingReleaseChannelDTO,
  RemotePeerPendingReleaseDTO,
  RemotePeerPingResultDTO,
  RemotePeerPromptResultDTO,
  ReleaseArtifactCheck,
  ReleaseProfileDTO,
  ReleaseProfileMode,
  ReleaseRecord,
  ReleaseStatus,
  ReleaseUntrackedCommit,
  RemoteDeviceType,
  RemotePeerConnectionMode,
  RemotePeerDTO,
  RemotePeerProjectSummaryDTO,
  RemotePeerSendResultDTO,
  RemotePeerSnapshotDTO,
  RemotePeerStatus,
  RemotePeerWorkerSummaryDTO,
  ScheduleLastStatus,
  ScheduleSessionMode,
  ScheduleTriggerKind,
  SkillItem,
  SkillSource,
  SystemUpdateSource,
  SystemUpdateStatus,
  TaskCardItem,
  TaskCardKind,
  TaskCardLivePhase,
  TaskCardRecord,
  TaskCardStatus,
  TaskChecklistItem,
  TaskChecklistStatus,
  ThinkingLevel,
};

/** Two-layer architecture: `"global"` (ANNA sole orchestrator) | `"agent"` (project Worker drill-down). */
export type TalkLevel = "global" | "agent";
export type CenterTab = "chat" | "automations" | "hooks" | "memory" | "terminal";

export interface BotGroup {
  id: string;
  name: string;
  kind: BotKind;
  collapsed: boolean;
  sortOrder?: number;
}
export type RightPaneMode = "diff" | "code" | "md" | "img" | "settings";
export type TerminalMode = "structured" | "pty";
export type DaemonConnectionState = "connecting" | "connected" | "mock";

export type BootStageKey =
  | "boot.stage.connecting"
  | "boot.stage.handshake"
  | "boot.stage.history"
  | "boot.stage.providers"
  | "boot.stage.ready"
  | "boot.stage.offline";

export interface BootProgress {
  ready: boolean;
  percent: number;
  stageKey: BootStageKey;
  detail?: string;
  error?: string | null;
  /** True when the user clicked "Enter Workspace" while offline or a headless test bypassed splash. */
  bypassed?: boolean;
}
export type AgentStatus = "running" | "waiting" | "review" | "ok" | "queued" | "failed" | "discarded";

export type IdeId = "vscode" | "cursor" | "zed" | "rustrover";
export type PermissionPolicy = "bypass" | "askOnWrite" | "readOnly";

export interface HandoffDeliveryCardMeta {
  cardKind: "handoff_delivery";
  subAgentId: string;
  projectId: string;
  projectName: string;
  projectColor?: string;
  code: string;
  taskTitle: string;
  isolationMode?: IsolationMode;
  branch?: string;
  diffStats?: { add: number; del: number };
  changedFiles?: string[];
  verifyPassed?: boolean | null;
  verifyCommandRan?: string | null;
  scopeViolations?: string[];
  hasDirectBackup?: boolean;
}

export interface DispatchCardMeta {
  dispatchKind:
    | "initial_spawn"
    | "followup_dispatch"
    | "subagent_autowake"
    | "cross_project_dispatch";
  correlationId?: string;
  targetCode?: string;
  projectName?: string;
  isolationMode?: IsolationMode;
  branch?: string;
}

export interface ModelSpec {
  id: string;
  label: string;
  badge?: string;
  thinkingLevels?: ThinkingLevel[];
  contextWindows?: ContextWindow[];
  supports1M?: boolean;
  /** Official context window upper limit in tokens reported by CLI catalog (e.g. 200000 / 1000000). */
  contextWindowTokens?: number;
  visibleInPicker?: boolean;
}

export interface CliAccountSlot {
  id: string;
  label: string;
  email: string;
  plan: string;
  active: boolean;
  loggedIn: boolean;
  lastLoginAt?: string;
}

export interface CliProviderConfig {
  id: CliDriverId;
  name: string;
  tier: "primary" | "optional";
  binaryPath: string;
  version: string;
  protocol: "ACP" | "stream-json";
  installed?: boolean;
  healthy: boolean;
  enabled: boolean;
  extraArgs: string;
  defaultModelId: string;
  defaultThinking: ThinkingLevel;
  defaultContext: ContextWindow;
  defaultFast: boolean;
  defaultModeId?: string | null;
  modes?: CliWorkModeOption[];
  models: ModelSpec[];
  accounts: CliAccountSlot[];
  officialUrl?: string;
  installCommand?: string | null;
  installMethod?: CliInstallMethod | null;
  installHint?: string | null;
}

export interface ProjectCodeFile {
  path: string;
  language: string;
  lines: number;
  content: string;
}

export interface ProjectMarkdownDoc {
  id: string;
  title: string;
  path: string;
  updatedAt: string;
  markdown: string;
}

export interface WorkspaceGuardrails {
  preferredIde: IdeId;
  defaultPermissionPolicy: PermissionPolicy;
  /** Legacy field synced with `globalBudgetLimitUsd`. */
  globalBudgetUsd: number;
  /** Manual global budget threshold in USD (any positive finite number). */
  globalBudgetLimitUsd: number;
  defaultProjectBudgetUsd: number;
  /** Master switch for budget circuit-breaker enforcement (default false). */
  budgetControlEnabled: boolean;
  /** CLI drivers subject to budget accounting & circuit-breaking when enabled (default []). */
  budgetCliDrivers: CliDriverId[];
  /** Transparent user-configurable pricing table ($/1M tokens) keyed by CLI or cli:model. */
  cliPricing: CliPricingTable;
  copyUntrackedFiles: string[];
}

export type HookEventType =
  | "worktree.setup"
  | "worktree.teardown"
  | "subagent.done"
  | "worktree.merged"
  | "decision.created";

export type HookActionType = "powershell" | "webhook" | "notification";

export interface HookRule {
  id: string;
  name: string;
  scope: "global" | string;
  event: HookEventType;
  actionType: HookActionType;
  target: string;
  enabled: boolean;
  lastTriggeredAt: string | null;
  lastStatus: "idle" | "ok" | "error";
  lastOutput?: string;
}

export type ScheduleResultsTo = "bot" | "debrief";

export interface ScheduleTask {
  id: string;
  name: string;
  targetBot: "anna" | string;
  triggerKind: ScheduleTriggerKind;
  expression: string;
  prompt: string;
  enabled: boolean;
  precheckCmd?: string | null;
  precheckTimeoutSec?: number;
  missedRunGraceMinutes?: number;
  once?: boolean;
  sessionMode?: ScheduleSessionMode;
  resultsTo?: ScheduleResultsTo;
  lastRunAt: string | null;
  lastStatus: ScheduleLastStatus;
  nextRunAt: string;
  runCount: number;
}

export interface BotTemplatePresetSchedule {
  name: string;
  triggerKind: ScheduleTriggerKind;
  expression: string;
  prompt: string;
  precheckCmd?: string | null;
  precheckTimeoutSec?: number;
  missedRunGraceMinutes?: number;
  once?: boolean;
  sessionMode?: ScheduleSessionMode;
  resultsTo?: ScheduleResultsTo;
}

export interface BotTemplate {
  id: string;
  nameZh: string;
  nameEn: string;
  defaultBotName: string;
  descZh: string;
  descEn: string;
  botKind: BotKind;
  avatarId: BotAvatarId;
  model: ModelSelection;
  systemPrompt: string;
  presetSchedules: BotTemplatePresetSchedule[];
}

export interface ModelSelection {
  cli: CliDriverId;
  modelId: string;
  thinking: ThinkingLevel;
  context: ContextWindow;
  fast: boolean;
  workMode?: string | null;
}

export interface AnnaSettings {
  defaultGlobalCli: CliDriverId;
  annaModel: ModelSelection;
  defaultCaptainModel: ModelSelection;
  favoriteModels: string[]; // "${cli}:${modelId}"
  providers: CliProviderConfig[];
  hooks: HookRule[];
  schedules: ScheduleTask[];
  guardrails: WorkspaceGuardrails;
  antigravityUsageQuotaEnabled: boolean;
  /** User visibility filter for the quota carousel/bar and detail popover. */
  quotaDisplay: QuotaDisplayConfigDTO;
  /** How every agent addresses the user; "" = unset → neutral「你」/"you". */
  userName: string;
  /** Show thinking & tool steps inside the chat stream (default false: clean replies only). */
  showProcessInChat: boolean;
  /** Enable UI transitions & animations globally (default true; false = instant 0ms hard-cuts). */
  uiAnimationsEnabled: boolean;
  /** Horizontal edge where the vertical session tool & message timeline rail sits ("right" default | "left"). */
  chatRailPosition: ChatRailPosition;
  /** Default action when clicking local file links in chat: reveal in folder (default) or open with default app. */
  fileClickAction: FileClickAction;
  /** Default action when closing the main desktop window: minimize to tray (default) or close directly. */
  closeWindowAction: CloseWindowAction;
  /** Default send mode when submitting a message while a turn is already running ("queue" default, or "steer"). */
  defaultBusySendMode: ChatDeliveryMode;
  /** Numeric base corner radius (`0..16px`; `0` = sharp, default `6px`). */
  cornerRadius: number;
  /** Legacy binary corner style derived from `cornerRadius` ("sharp" | "rounded"). */
  cornerStyle: CornerStyle;
  /** Auto-archive window in hours for completed releases (`0` = archive immediately on release, default `1`). */
  releaseAutoArchiveHours: number;
  /** Structured global orchestration preferences (concurrency limits, release/merge policies, headless UI redline). */
  orchestrationSettings: OrchestrationSettingsDTO;
  /** Controls `+add -del` code line count visibility outside diff review panes (`"hidden"` default | `"card"` | `"branch"`). */
  diffStatDisplay: DiffStatDisplayMode;
  /** Per-CLI latestVersion strings explicitly ignored by the user for update notices. */
  ignoredCliUpdateVersions: Partial<Record<CliDriverId, string>>;
  /** Advanced Security Boundary: allow local_owner to probe loopback/LAN private endpoints (metadata 169.254.169.254 stays blocked). */
  allowPrivateEndpointProbe: boolean;
  /** Advanced Security Boundary: enforce strict global memory anti-injection guard (default true). */
  strictMemoryInjectionGuard: boolean;
  /** Advanced Security Boundary: allow HTTP_PROXY/HTTPS_PROXY/NO_PROXY in anna.yaml worktree.env (default false). */
  allowProxyEnvInAnnaYaml: boolean;
}

export interface ImageLightboxItem {
  src: string | ImageAsset;
  name: string;
  path?: string;
}

export interface WorkerRouteReceipt {
  id: string;
  projectId: string;
  projectName: string;
  workerCode: string;
  status: "sent" | "failed";
  at: number;
}

export type AuditSubTabId = "audit" | "stats";

export interface AuditStatsFilter {
  range: AuditTimeRange;
  cli: "all" | CliDriverId;
  modelId: "all" | string;
  scope: AuditScopeFilter;
  query: string;
}

/** Settings → Audit object filter: all / ANNA / one project bot (`bot:<projectId>`) / every sub-agent. */
export type AuditScopeFilter = "all" | "anna" | "subagent" | `bot:${string}`;
/** Settings → Audit event-kind filter. */
export type AuditKindFilter = "all" | "thought" | "tool" | "warn";

export interface CalendarEvent {
  id: string;
  date: string; // ISO YYYY-MM-DD
  time: string; // e.g. "09:30" or "全天"
  title: string;
  color?: string;
  tag?: string;
  botId?: "anna" | string;
  done: boolean;
  /** Inclusive last day (YYYY-MM-DD) of a multi-day event; absent = single day. */
  endDate?: string;
  /** End clock time (HH:MM) on `endDate ?? date`; absent = start + 60 min. */
  endTime?: string;
  /** All-day event (co-exists with timed events, never conflicts). */
  allDay?: boolean;
  /** Markdown rich-text notes attached to this event (optional, C-184). */
  notesMd?: string;
  /** Checkable sub-task checklist items under this event (optional, C-184). */
  todos?: CalendarTodoItem[];
}

export type DiffReturnTarget =
  | { kind: "release_timeline"; projectId: string; initialChannel?: string | null }
  | { kind: "release_matrix"; projectId: string; initialChannel?: string | null }
  | { kind: "overview" };

export type RightPaneViewState =
  | { kind: "overview" }
  | { kind: "calendar" }
  | { kind: "audit" }
  | { kind: "files" }
  | { kind: "memory"; projectId?: string | null }
  | { kind: "diff"; returnTo?: DiffReturnTarget | null }
  | {
      kind: "code";
      path: string;
      name: string;
      content: string;
      language: string;
      line?: number;
      endLine?: number;
      error?: string;
      navSeq?: number;
      sourceProjectId?: string;
      sourceAgentId?: string;
    }
  | {
      kind: "md";
      path: string;
      name: string;
      markdown: string;
      line?: number;
      endLine?: number;
      fragment?: string;
      error?: string;
      navSeq?: number;
      sourceProjectId?: string;
      sourceAgentId?: string;
    }
  | {
      kind: "img";
      path: string;
      name: string;
      previewUrl?: string;
      bundledId?: "wordmark-dark" | "wordmark-light" | "logo-dark" | "logo-light" | "icon-png";
      sourceProjectId?: string;
      sourceAgentId?: string;
    }
  | { kind: "settings" }
  /** Cross-machine paired remote host direct inspection & command panel (C-179 / C-186). */
  | { kind: "remote_peer"; peerId: string }
  /** Project Version & Commit Timeline drilldown view pushed horizontally from Briefing V2 (C-192). */
  | { kind: "release_timeline"; projectId: string; initialChannel?: string | null }
  /** Horizontal Version Watermark & Cross-Channel Release Matrix pushed horizontally from Briefing V2 (C-210). */
  | { kind: "release_matrix"; projectId: string; initialChannel?: string | null }
  /** Right-panel plugin host: `pluginId: null` shows the plugin launcher. */
  | { kind: "plugin"; pluginId: string | null }
  /** Ephemeral `/side` pure-chat panel docked in RightPane (C-248: full Composer + cross-page collapse nav + burn-on-close). */
  | { kind: "side_chat" };

export type {
  SkillBindingsDTO,
  SkillCatalogEntryDTO,
  SkillCatalogFilterInput,
  SkillCatalogSnapshotDTO,
  SkillCatalogSummaryDTO,
  SkillCategoryFilter,
  SkillCliSyncStateDTO,
  SkillCliTarget,
  SkillDetailDTO,
  SkillDuplicateLocationDTO,
  SkillFileEntryDTO,
  SkillGroupDTO,
  SkillHealthIssueCode,
  SkillHealthIssueDTO,
  SkillImportCandidateDTO,
  SkillImportPreviewResultDTO,
  SkillImportSourceKind,
  SkillOriginKind,
  SkillReloadResultDTO,
  SkillScope,
  SkillSecurityRiskItemDTO,
  SkillSecurityScanResultDTO,
  SkillUpdateCheckItemDTO,
} from "../../../../packages/shared/src/skills";
export {
  ACTIVE_SKILL_CLI_TARGETS,
  filterSkillCatalogEntries,
  isBuiltinSkillSource,
  isProjectSkillSource,
} from "../../../../packages/shared/src/skills";

/** Settings sub-tabs. Project settings live in the dedicated ProjectSettingsModal. */
export type SettingsTabId =
  | "providers"
  | "orchestration"
  | "guardrails"
  | "mcp"
  | "remote"
  | "fastsh"
  | "plugins"
  | "about";

export interface DecisionOption {
  id: string;
  label: string;
  sub: string;
  rec?: boolean;
}

export interface DecisionCard {
  id: string;
  projectId: string;
  agentId: string;
  kicker: string;
  title: string;
  desc: string;
  command?: string;
  /** C-184: High-level card kind (`decision` = default choice/approval, `user_action` = external human blocker). */
  kind?: DecisionKind;
  /** C-184: Concise one-line prompt telling the user what external action to take before continuing. */
  actionHint?: string | null;
  actionKind?: "decision" | "human_action" | "external_link";
  externalUrl?: string | null;
  actionInstructions?: string | null;
  riskPreview?: {
    command?: string | null;
    targetPaths?: string[];
    blastRadius?: string;
    reversible?: boolean;
    riskReasons?: string[];
    dryRunOutput?: string | null;
  } | null;
  status: "pending" | "resolved";
  chosenId: string | null;
  resolvedAt: string | null;
  options: DecisionOption[];
}

export interface ChatAttachment {
  id: string;
  name: string;
  kind: "image" | "audio" | "markdown" | "code" | "file";
  mimeType: string;
  sizeBytes?: number;
  path?: string;
  dataUrl?: string;
  previewUrl?: string;
  textPreview?: string;
}

export interface ChatMessageQuote {
  id?: string;
  text: string;
  source?: string;
}

export interface CliSwitchDividerMeta {
  fromCli: CliDriverId;
  fromModelId?: string | null;
  fromThinking?: ThinkingLevel | null;
  toCli: CliDriverId;
  toModelId?: string | null;
  toThinking?: ThinkingLevel | null;
  switchedAt: number;
}

export interface CliErrorMeta {
  errorCategory?: string | null;
  errorCode?: string | null;
  errorMessage: string;
  recoveryHint?: string | null;
  failedPrompt?: string | null;
  cli?: CliDriverId | null;
  canSwitchCli?: boolean;
}

export interface ChatMessage {
  id: string;
  kind: "human" | "anna" | "captain" | "worker" | "system" | "decision";
  sender: string;
  subtag: string;
  time: string;
  text?: string;
  agentId?: string;
  card?: DecisionCard;
  attachments?: ChatAttachment[];
  /** Optional structured quoted snippets attached to a user message. */
  quotes?: ChatMessageQuote[];
  mentions?: string[];
  /** Persisted execution steps of an agent reply (`message.meta.trace`). */
  trace?: AgentTraceItem[];
  /** Associated turn id (`message.meta.traceTurnId`) for on-demand trace loading when `trace` is stripped from `system.hello`. */
  traceTurnId?: string;
  /** Compact step/tool counts preserved when `meta.trace` is stripped from `system.hello`. */
  traceSummary?: { steps: number; tools: number };
  /** Server-assigned monotonic sequence id (`MessageDTO.seqId`), used for pagination and deterministic sort. */
  seqId?: number;
  /** Associated decision card id when `kind === "decision"` (for deduping server history vs hydrated cards). */
  decisionId?: string;
  /** Epoch ms of the message (`MessageDTO.createdAt` for server rows, `Date.now()` for local rows). */
  createdAt?: number;
  /**
   * `meta.interrupted`: the reply was cut short (partial text kept) — by a steer message, or by the
   * user stopping the turn.
   */
  interrupted?: "steer" | "user";
  /** `meta.interruptedAfterMs`: how long the user-stopped turn had run. */
  interruptedAfterMs?: number;
  /** Structured CLI provider id (`meta.cli`) for rendering the ProviderLogo badge in the message header. */
  cliId?: CliDriverId;
  /** Structured model identifier (`meta.modelId`) displayed in the message header. */
  modelId?: string;
  /** Structured thinking intensity (`meta.thinking`) displayed in the message header. */
  thinking?: ThinkingLevel;
  /** V2: Owning project metadata for cross-project cards & attribution. */
  projectId?: string;
  projectName?: string;
  projectColor?: string;
  v2Persona?: "anna";
  /** V2: Collapsible dispatch card payload (initial_spawn / followup / auto-wake / cross-project). */
  dispatchMeta?: DispatchCardMeta;
  /** V2: Native interactive delivery card payload (cardKind === 'handoff_delivery'). */
  handoffCard?: HandoffDeliveryCardMeta;
  /** V2: Cross-channel dedup correlation id. */
  correlationId?: string;
  /** Where a cross-session message originated (`meta.routedFrom`, e.g. `subagent_autowake`). */
  routedFrom?: ChatRoutedFrom;
  /** Background/collapsed/visible Auto-Wake visibility metadata (`meta.visibility` / `meta.backgroundAutoWake` / `meta.silent`). */
  visibility?: "visible" | "collapsed" | "background";
  backgroundAutoWake?: boolean;
  silent?: boolean;
  /** True when an Auto-Wake ANNA reply was explicitly escalated for user visibility (anomaly, decision, release failure, or final delivery). */
  autoWakeEscalated?: boolean;
  /** True when an Auto-Wake ANNA reply is a closed-loop final delivery summary that must expand as a full bubble. */
  autoWakeFinalDelivery?: boolean;
  /** Compact 1-line summary shown in the 28px collapsed Auto-Wake bar (`meta.autoWakeSummary`). */
  autoWakeSummary?: string;
  /** Associated Briefing V2 card codes (`meta.autoWakeCardCodes`, e.g. `["C-001"]`). */
  autoWakeCardCodes?: string[];
  /** Lightweight in-place CLI engine switch divider metadata (`meta.kind === "cli_switch_divider"`). */
  cliSwitchMeta?: CliSwitchDividerMeta;
  /** Structured CLI failure metadata (`meta.kind === "cli_error"`). */
  cliErrorMeta?: CliErrorMeta;
  /** C-266 Zero-copy forwarded Worker message provenance (`meta.forwardedFrom`). */
  forwardedFrom?: ForwardedFromMeta;
}

/** One live tool-call step accumulated during the active streaming turn in ChatView. */
export interface LiveToolStep {
  id: string;
  toolName: string;
  /** Compact single-line display label (tool name + parameter summary when available). */
  label?: string;
  status: "running" | "ok" | "error";
  durationMs?: number;
  detail?: string;
  args?: string;
  result?: string;
  ts: number;
}

/** A message waiting for its conversation's running turn (not yet a message of the history). */
export interface ChatQueueItem {
  id: string;
  /** "anna:global" | "project:<projectId>" | "subagent:<subAgentId>" */
  conversationKey: string;
  channel: string;
  projectId: string | null;
  subAgentId: string | null;
  text: string;
  attachments?: ChatAttachment[];
  mentions?: string[];
  mode: ChatDeliveryMode;
  prioritized?: boolean;
  routedFrom?: ChatRoutedFrom | null;
  createdAt: number;
}

export interface ConversationSteerMode {
  mode: "interrupt_steer" | "priority_next";
  reason: ChatQueueDeferReason | null;
}

export interface QueueActionNotice {
  conversationKey: string;
  reason: ChatQueueDeferReason;
  message: string;
  at: number;
}

/**
 * ANNA console composer bound to a project bot instead of ANNA (local UI state, never persisted):
 * `direct` = `>` / `》` direct mail, `followup` = 追问 from a briefing card (with its context).
 */
export interface AnnaRouteTarget {
  kind: "direct" | "followup" | "subagent";
  projectId: string;
  botName: string;
  /** Present when `kind === "subagent"`: non-switching direct `@C-xxx` Worker dispatch (0 ANNA tokens). */
  subAgentId?: string;
  workerCode?: string;
  cardId?: string;
  cardCode?: string;
  cardTitle?: string;
  mode?: "steer" | "rework";
  context?: { title: string; time: string; summary: string };
}

/** Local-only receipt after a routed send from ANNA's console (never in ANNA's history). */
export interface AnnaRouteReceipt {
  id: string;
  botName: string;
  kind?: "anna" | "subagent";
  cardCode?: string;
  status: "sent" | "failed";
  at: number;
}

export interface MemoryDecisionRecord {
  id: string;
  title: string;
  by: string;
  time: string;
  fresh?: boolean;
}

export type {
  MemoryConsolidateActionDTO,
  MemoryConsolidateResultDTO,
  MemoryDomain,
  MemoryLayer,
  MemoryNodeDTO,
  MemoryRecallHitDTO,
};

export interface MemoryEntryItem {
  id: string;
  category: "preference" | "redline" | "verified_fact" | "fact" | "decision";
  title?: string;
  content: string;
  by?: string;
  time?: string;
  versionAdded?: number;
  fresh?: boolean;
}

export interface ExecutionPlanStep {
  id: string;
  agentId: string;
  code: string;
  role: string;
  title: string;
  branch: string;
  cli: string;
  status: AgentStatus;
  waitingOnCodes: string[];
  arenaId?: string | null;
}

export interface ProjectMemory {
  version: number;
  contextSize: string;
  preferences: string[];
  verifiedFacts: string[];
  decisions: MemoryDecisionRecord[];
  /** Structured records hydrated from daemon `memory.getProject` or added locally (with IDs for deletion). */
  preferenceItems?: MemoryEntryItem[];
  factItems?: MemoryEntryItem[];
  loaded?: boolean;
}

export interface HuddleMessage {
  id: string;
  sender: string;
  role: string;
  time: string;
  text: string;
  isHuman?: boolean;
  attachments?: ChatAttachment[];
  mentions?: string[];
}

export interface HuddleState {
  active: boolean;
  meetingId?: string | null;
  topic: string;
  memberIds: string[];
  messages: HuddleMessage[];
}

export interface TerminalLogEntry {
  id: string;
  ts: string;
  tag: "acp" | "mcp" | "tool" | "ok" | "warn" | "err" | "user";
  msg: string;
}

export interface InlineReviewComment {
  id: string;
  side: DiffSide;
  line: number;
  author: string;
  time: string;
  body: string;
  status: "sent" | "resolved";
}

export interface DiffFileModel {
  path: string;
  flag: "A" | "M" | "D";
  language: string;
  add: number;
  del: number;
  patch: string;
  comments: InlineReviewComment[];
}

export interface ArenaRun {
  id: string;
  label: string;
  title: string;
  status: "running" | "comparing" | "winner_merged" | "cancelled";
  winnerAgentId: string | null;
  candidateAgentIds: string[];
}

/** Sidebar-facing agent role: direct co-creation partner vs. ANNA-dispatched task Worker. */
export type AgentRole = "companion" | "worker";

export interface WorkerLastError {
  category: string;
  code?: string | number | null;
  message: string;
  recoveryHint?: string | null;
  at: number;
  recoverable: boolean;
}


export interface SubAgent {
  id: string;
  handle: string;
  code: string;
  /** @deprecated Legacy field kept optional for mock/test compatibility; not displayed. */
  role?: string;
  taskTitle: string;
  /** Optional refined <=100-char task-level human-readable summary for card expansion. */
  taskSummary?: string | null;
  taskSpecMd?: string;
  checklist?: TaskChecklistItem[];
  branch: string;
  /** Absolute worktree path on disk when provisioned by daemon (`SubAgentDTO.worktreePath`). */
  worktreePath?: string;
  port: string;
  /** V2: Workspace isolation mode ("worktree" default | "direct"). */
  isolationMode?: IsolationMode;
  /** V2: True when a direct-mode pre-edit backup snapshot exists for rollback. */
  hasDirectBackup?: boolean;
  /** V2: Upstream @-Handoff agent IDs/codes. */
  handoffFromIds?: string[];
  /** Direct-chat mode: user talks directly to this Worker, bypassing the global orchestrator. */
  bypassOrchestrator?: boolean;
  /**
   * Agent role as reported by the daemon: `companion` = long-lived co-creation partner the user
   * chats with directly; `worker` = task-execution slot dispatched by ANNA. Optional while older
   * daemons omit it — see `resolveAgentRole` for the `bypassOrchestrator` fallback.
   */
  agentRole?: AgentRole;
  /** Epoch ms when gracefully interrupted by a Strategy A Daemon hot-restart (null/absent otherwise). */
  interruptedAt?: number | null;
  /** True when `status === "waiting"` and `interruptedAt != null` (ready for one-click resume). */
  interruptedByRestart?: boolean;
  /** Active release ID (`R-xxx`) when this Worker is running as a Release Agent. */
  activeReleaseId?: string | null;
  /** Official CLI-reported context occupancy in tokens for this Worker session (null when unreported). */
  contextTokens?: number | null;
  /** Official CLI-reported context window size in tokens for this Worker session (null when unreported). */
  contextWindow?: number | null;
  cliId: CliDriverId;
  cli: string;
  modelId: string;
  thinking: ThinkingLevel;
  context: ContextWindow;
  fast: boolean;
  workMode?: string | null;
  status: AgentStatus;
  takeover: boolean;
  merged: boolean;
  discarded?: boolean;
  archived?: boolean;
  /** Epoch ms when the sub-agent was archived from the active briefing cycle. */
  archivedAt?: number | null;
  arenaId?: string | null;
  arenaSlot?: number | null;
  parentSubAgentId?: string | null;
  forkGeneration: number;
  retryCount: number;
  /** Structured category of the latest Worker execution failure (`invalid_argument`, `quota_exceeded`, etc.). */
  lastErrorCategory?: string | null;
  /** Concise human-readable summary of the latest Worker execution failure. */
  lastErrorMessage?: string | null;
  /** Actionable recovery hint for the latest Worker execution failure. */
  lastErrorRecoveryHint?: string | null;
  /** Epoch ms when the latest Worker execution failure was recorded. */
  lastErrorAt?: number | null;
  /** Unified structured error payload (null/absent when healthy or cleared). */
  lastError?: WorkerLastError | null;
  /** Pending lazy context handoff after an in-place CLI engine switch. */
  pendingCliHandoff?: PendingCliHandoff | null;
  /** Last failed user prompt on this Worker (for one-click retry after switching CLI). */
  lastFailedPrompt?: string | null;
  verifyPassed?: boolean | null;
  verifyDurationMs?: number | null;
  waitingOn: string[];
  allowedPaths: string[];
  stats: { add: number; del: number };
  logs: TerminalLogEntry[];
  ptyInit: string;
  directMessages: ChatMessage[];
  files: DiffFileModel[];
  /** Epoch ms when the sub-agent was created (`SubAgentDTO.createdAt`); absent in demo data. */
  createdAt?: number;
  /** Epoch ms of the last server-side change (`SubAgentDTO.updatedAt`); absent in demo data. */
  updatedAt?: number;
}

export interface Project {
  id: string;
  handle: string;
  name: string;
  path: string;
  defaultBranch?: string;
  integrationBranch?: string;
  archived?: boolean;
  pinned?: boolean;
  pinnedAt?: number | null;
  botKind: BotKind;
  groupId: string;
  sortOrder?: number;
  systemPrompt: string;
  enableWorktree: boolean;
  enableHeartbeat: boolean;
  enableMemoryDocs: boolean;
  logoMode?: "auto" | "monogram";
  /** Backend-served project logo image URL (used by default when `logoMode !== "monogram"`). */
  logoUrl?: string | null;
  logoPath?: string | null;
  avatarId: BotAvatarId;
  accentIndex: number;
  detectedLogoId?: "anna" | null;
  captainCliId: CliDriverId;
  captainCli: string;
  captainModelId: string;
  captainThinking: ThinkingLevel;
  captainContext: ContextWindow;
  captainFast: boolean;
  costSpent: number;
  costBudget: number;
  selectedAgentId: string;
  selectedFileIdx: number;
  /** Legacy optional huddle state (Group Chat retired in two-layer personal edition). */
  huddle?: HuddleState;
  memory: ProjectMemory;
  arenas: ArenaRun[];
  agents: SubAgent[];
  messages: ChatMessage[];
  /** Multi-channel release list (e.g. `["desktop","mobile"]`); empty for single-channel projects. */
  releaseChannels?: string[];
  /** Structured per-project release channels/profiles (supports agent-driven, script, record, and milestone flows). */
  releaseProfiles?: ReleaseProfileDTO[];
  /** Release V2.5: per-channel independent version & Git commit sync summary. */
  releaseSync?: ProjectReleaseSyncSummaryDTO;
  /** True when the project root contains `scripts/package-portable.ps1` (smooth legacy default portable release). */
  hasPortablePackager?: boolean;
  /** True when the project root directory is an initialized Git repository. */
  isGitRepo?: boolean;
  /** Project roster: enabled global role IDs (null/absent = all global roles enabled). */
  enabledRoles?: string[] | null;
  /** Project roster: per-role overrides (`primaryModel`, `fallbackModel`, `rolePrompt`) keyed by role ID. */
  roleOverrides?: Record<string, ProjectRoleOverrideDTO>;
  /** Optional last applied Project Team Template ID (`team_*`). */
  activeTeamId?: string | null;
}

export interface GlobalOrchestratorState {
  handle: string;
  cliId: CliDriverId;
  cli: string;
  modelId: string;
  thinking: ThinkingLevel;
  context: ContextWindow;
  fast: boolean;
  workMode?: string | null;
  systemPrompt: string;
  customAvatarUrl?: string | null;
  memoryVersion: number;
  preferences: string[];
  memoryItems?: MemoryEntryItem[];
  recentDecisions?: MemoryDecisionRecord[];
  memoryLoaded?: boolean;
  /** Pending lazy context handoff after an in-place CLI switch on ANNA global session. */
  pendingCliHandoff?: PendingCliHandoff | null;
  /** Latest structured CLI failure on ANNA global session. */
  lastError?: WorkerLastError | null;
  /** Last user prompt that failed on ANNA global session. */
  lastFailedPrompt?: string | null;
  /** Official CLI-reported context occupancy in tokens for ANNA global session (null when unreported). */
  contextTokens?: number | null;
  /** Official CLI-reported context window size in tokens for ANNA global session (null when unreported). */
  contextWindow?: number | null;
  messages: ChatMessage[];
}

export interface LocalProviderUsageBucket {
  id: string;
  groupName: string;
  label: string;
  window: "5h" | "weekly" | "other";
  usedPct: number;
  remainingPct: number;
  resetTime: string | null;
  resetLabel: string;
  disabled?: boolean;
  summary?: string;
}

export interface LocalProviderUsage {
  available?: boolean;
  source?: "agy_cli_usage" | "claude_cli_usage" | "claude_local_jsonl" | "disabled" | "unavailable";
  /** Used % of the primary 5h window; `null` when not applicable (e.g. pool disabled / no data). */
  fiveHourPct: number | null;
  fiveHourSummary: string;
  fiveHourReset: string;
  /** Used % of the primary weekly window; `null` when not applicable. */
  weeklyPct: number | null;
  weeklySummary: string;
  weeklyReset: string;
  checkedAt: string;
  buckets?: LocalProviderUsageBucket[];
  note?: string;
  error?: string;
}

export interface DaemonRuntimeInfo {
  pid: number;
  port: number;
  wsUrl: string;
  httpUrl?: string;
  version: string;
  seqId: number;
  syncMode?: "full_snapshot" | "delta_replay";
  osPlatform?: string;
  osRelease?: string;
  osArch?: string;
}

export interface DaemonWorkerBrief {
  id: string;
  code: string;
  projectId: string;
  projectName: string;
  taskTitle: string;
  cliDriver: CliDriverId;
  interruptedAt?: number | null;
}

export interface DaemonDiagnosticStatus {
  pid: number;
  port: number;
  uptimeMs: number;
  sqliteWalSeq: number;
  activeProcesses: number;
  mcpToolsCount: number;
  breakerActive: boolean;
  totalCostUsd: number;
  version?: string;
  osPlatform?: string;
  osRelease?: string;
  osArch?: string;
  host?: string;
  httpUrl?: string;
  wsUrl?: string;
  instanceId?: string;
  startedAt?: number;
  annaRunning?: boolean;
  mcpHealthy?: boolean;
  mcpActiveSessions?: number;
  mcpHandshakedSessions?: number;
  mcpTotalRequests?: number;
  mcpTotalToolCalls?: number;
  mcpLastError?: string | null;
  warmAcpSessions?: number;
  runningWorkersCount?: number;
  runningWorkers?: DaemonWorkerBrief[];
  interruptedWorkersCount?: number;
  interruptedWorkers?: DaemonWorkerBrief[];
  lastRefreshedAt?: number;
}

export interface DaemonHotRestartRpcResult {
  status: "restarting" | "confirmation_required";
  previousPid: number;
  port: number;
  runningWorkersCount: number;
  runningWorkers: DaemonWorkerBrief[];
  interruptedWorkersCount: number;
  interruptedWorkerIds: string[];
}

export interface DaemonStatusFeedback {
  kind: "ok" | "error" | "info";
  text: string;
  at: number;
}

export interface AnnaClientConfig {
  wsUrl?: string;
  token?: string;
  connectTimeoutMs?: number;
}

export interface AnnaClient {
  readonly wsUrl: string;
  getRuntimeInfo(): DaemonRuntimeInfo | null;
  getLastConnectError?(): string | null;
  getHttpConnection?(): { httpUrl: string; token: string } | null;
  uploadAttachment?(att: ChatAttachment): Promise<ChatAttachment>;
  connect(
    onStateChange: (state: DaemonConnectionState) => void,
    onServerEvent?: (event: unknown) => void,
  ): Promise<DaemonConnectionState>;
  disconnect(): void;
  sendRpc(method: string, params: Record<string, unknown>): boolean;
  sendBinary?(bytes: Uint8Array): boolean;
  callRpc<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<T>;
  openInIde(ide: IdeId, projectPath: string, relativeFilePath: string, line?: number): Promise<boolean>;

  // Reserved Hook JSON-RPC methods (hook.*)
  hookList(scope?: string): boolean;
  hookUpsert(rule: HookRule): boolean;
  hookDelete(hookId: string): boolean;
  hookToggle(hookId: string, enabled: boolean): boolean;
  hookTest(hookId: string): boolean;

  // Reserved Schedule & Heartbeat JSON-RPC methods (schedule.*)
  scheduleList(): boolean;
  scheduleUpsert(task: ScheduleTask): boolean;
  scheduleDelete(scheduleId: string): boolean;
  scheduleToggle(scheduleId: string, enabled: boolean): boolean;
  scheduleRunNow(scheduleId: string): boolean;

  // Reserved Local CLI Account Auth & Single-Active Switch RPC methods (cli.account.*)
  cliAccountStatus(cli: CliDriverId): boolean;
  cliLogin(cli: CliDriverId, accountId?: string): boolean;
  cliLogout(cli: CliDriverId): boolean;
  cliSwitchAccount(cli: CliDriverId, targetAccountId: string): boolean;
  cliAddAccount(
    cli: CliDriverId,
    slotId: string,
    label: string,
    email: string,
    plan?: string,
  ): boolean;
}

// ---------------------------------------------------------------------------
// Remote Control, Relay & Cross-Machine Peers (desktop-specific extensions)
// ---------------------------------------------------------------------------

export interface RemoteHostConfigDTO {
  hostId: string;
  hostName: string;
  hostPubKey: string;
  e2eeEnabled: boolean;
  lanEnabled: boolean;
  lanPort: number;
  lanUrls: string[];
  relayEnabled: boolean;
  relayUrl: string;
  relayUrls?: string[];
  preferredRelayUrl?: string | null;
  activeRelayUrl?: string | null;
  relaySecretConfigured: boolean;
  relayStatus: RelayConnectionStatus;
  relayError: string | null;
  pairedDevicesCount: number;
  mobileUrl: string | null;
}

export interface RemoteUpdateConfigInput {
  hostName?: string;
  lanEnabled?: boolean;
  lanPort?: number;
  relayEnabled?: boolean;
  relayUrl?: string;
  relayUrls?: string[];
  preferredRelayUrl?: string | null;
  relaySecret?: string;
}

export interface RemoteAddPeerInput {
  hostId?: string;
  hostName?: string;
  customName?: string;
  connectionMode?: RemotePeerConnectionMode;
  lanUrl?: string | null;
  relayUrl?: string | null;
  deviceToken?: string;
  pairingCode?: string;
  autoConnect?: boolean;
}

export interface RemoteSendToPeerInput {
  peerId: string;
  text: string;
  channel?: "anna" | "project" | "sub_agent";
  projectId?: string;
  subAgentId?: string;
  deliveryMode?: ChatDeliveryMode;
}

export interface RemoteSendPromptInput {
  peerId: string;
  prompt: string;
  projectId?: string;
  subAgentId?: string;
  channel?: "anna" | "project" | "sub_agent";
  deliveryMode?: ChatDeliveryMode;
}

export interface ProjectPlanState {
  plan: ExecutionPlanDTO;
  steps: PlanStepDTO[];
}

// ---------------------------------------------------------------------------
// FastSH Windows Worker MCP (desktop-specific extensions & compat status)
// ---------------------------------------------------------------------------

export interface FastshInstallProgress {
  stage?: FastshInstallStage;
  phase?: string;
  message?: string | null;
  downloadedBytes?: number | null;
  totalBytes?: number | null;
  percent?: number | null;
  startedAt?: number;
}

export {
  HUACNLEE_CARGO_REPO_URL,
  HUACNLEE_CARGO_RELEASES_URL,
  formatCargoToolUpdateLabel,
  isCargoToolVersionNewer,
  isValidCustomToolId,
  resolveCustomToolEnv,
  validateCustomToolManifest,
  type CargoToolGetStatusParams,
  type CargoToolInstallProgress,
  type CargoToolInstallResult,
  type CargoToolInstallStage,
  type CargoToolSetConfigPatch,
  type CargoToolStatus,
  type CargoToolUpdateResult,
  type CustomToolApplyResultDTO,
  type CustomToolDefinitionDTO,
  type CustomToolDeleteResultDTO,
  type CustomToolDetectResultDTO,
  type CustomToolEntryDTO,
  type CustomToolFieldOption,
  type CustomToolFieldSchema,
  type CustomToolFieldType,
  type CustomToolInstallCmdDTO,
  type CustomToolListResultDTO,
  type CustomToolManifestDTO,
  type CustomToolManifestValidationResult,
  type CustomToolStatusDTO,
  type CustomToolUpsertResultDTO,
};

export interface FastshStatus extends FastshRuntimeOptions {
  supported: boolean;
  enabled: boolean;
  installed: boolean;
  source: FastshBinarySource;
  binaryPath: string | null;
  version: string | null;
  /** Latest official FastSH release version (normalized SemVer, e.g. `"1.5.0"`), or `null` when unknown. */
  latestVersion?: string | null;
  /** True iff FastSH is installed and official `latestVersion` is strictly newer than local `version`. */
  updateAvailable?: boolean;
  /** Human-readable upgrade label when `updateAvailable` is true (e.g. `"v1.0.0 → v1.5.0"`), else `null`. */
  updateLabel?: string | null;
  /** Epoch ms timestamp of the most recent official release check attempt, or `null` if unchecked. */
  checkedAt?: number | null;
  /** Non-fatal error from the most recent official release check, or `null` when healthy / unchecked. */
  checkError?: string | null;
  managedPath: string;
  customBinaryPath: string | null;
  preset: FastshPresetId;
  /** Stable short fingerprint of the effective FastSH MCP config (fixed hash when inactive/uninstalled). */
  configHash: string;
  pendingRunningWorkers: number;
  reloadedIdleWorkers?: number;
  lastError?: string | null;
  /** Optional server-reported install state (gracefully absent on older daemons). */
  installing?: boolean;
  installProgress?: FastshInstallProgress | null;
}

export interface FastshInstallResult extends FastshWorkerReloadSummary {
  ok: boolean;
  installedPath: string;
  version: string | null;
  sha256: string;
  assetName: string;
  releaseTag: string;
  status: FastshStatus;
}

export interface FastshUpdateResult extends FastshInstallResult {
  /** Local FastSH version detected prior to the update, or `null` if uninstalled/unknown. */
  previousVersion: string | null;
}

export interface FastshSetConfigPatch {
  enabled?: boolean;
  binaryPath?: string | null;
  preset?: FastshPresetId;
  fenceToWorktree?: boolean;
  maxOutputBytes?: number;
  disableCache?: boolean;
  noBuiltin?: string;
  fallbackEncoding?: string;
  extraArgs?: string[];
  resetDefaults?: boolean;
}

export function inferFastshPreset(opts: FastshRuntimeOptions): FastshPresetId {
  const builtinIds: readonly FastshBuiltinPresetId[] = ["standard", "large-output", "unlimited"];
  for (const id of builtinIds) {
    const p = FASTSH_PRESETS[id];
    if (
      opts.fenceToWorktree === p.fenceToWorktree &&
      opts.maxOutputBytes === p.maxOutputBytes &&
      opts.disableCache === p.disableCache &&
      opts.noBuiltin.trim() === p.noBuiltin &&
      opts.fallbackEncoding.trim() === p.fallbackEncoding &&
      opts.extraArgs.length === p.extraArgs.length &&
      opts.extraArgs.every((arg, i) => arg === p.extraArgs[i])
    ) {
      return id;
    }
  }
  return "custom";
}

// ============================================================================
// External MCP Server Registry & Agent Targeting (desktop inputs)
// ============================================================================

export interface ExternalMcpListFilter {
  scope?: "all" | "global" | "targeted";
  enabled?: boolean;
  groupId?: string;
  projectId?: string;
  subAgentId?: string;
}

export interface ExternalMcpCreateInput {
  name: string;
  description?: string;
  enabled?: boolean;
  transport: ExternalMcpTransport;
  command?: string | null;
  args?: string[];
  env?: Record<string, string>;
  url?: string | null;
  headers?: Record<string, string>;
  scope?: ExternalMcpScope;
  bindings?: Partial<ExternalMcpBindingsDTO>;
}

export interface ExternalMcpUpdateInput {
  id: string;
  name?: string;
  description?: string;
  enabled?: boolean;
  transport?: ExternalMcpTransport;
  command?: string | null;
  args?: string[];
  env?: Record<string, string>;
  url?: string | null;
  headers?: Record<string, string>;
  scope?: ExternalMcpScope;
  bindings?: Partial<ExternalMcpBindingsDTO>;
}

export interface ExternalMcpImportJsonInput {
  json: string;
  scope?: ExternalMcpScope;
  bindings?: Partial<ExternalMcpBindingsDTO>;
  overwriteExisting?: boolean;
}

export interface ExternalMcpImportJsonResult {
  imported: ExternalMcpServerDTO[];
  skipped: Array<{ name: string; reason: string }>;
  errors: string[];
}

export interface CreateDeliverableInput {
  title: string;
  path: string;
  summary?: string | null;
  kind?: DeliverableKind;
  projectId?: string | null;
  projectName?: string | null;
  subAgentId?: string | null;
  workerCode?: string | null;
}

export interface ReleasePreviewRecord {
  projectId: string;
  projectName: string;
  headCommit: string | null;
  lastReleaseCommit: string | null;
  lastReleaseCode: string | null;
  profileId?: string | null;
  profileName?: string | null;
  profileMode?: ReleaseProfileDTO["mode"] | null;
  currentVersion?: string | null;
  nextVersion?: string | null;
  versionSource?: string | null;
  postPublishSteps?: string[];
  configuredChannels: string[];
  inferredChannels: string[];
  cards: TaskCardRecord[];
  untrackedCommits: ReleaseUntrackedCommit[];
  canRelease: boolean;
}

export type {
  AgentProfileDTO,
  AgentProfileInput,
  BotToolPolicy,
  DiagnosticsBundleResultDTO,
  EndpointProbeResultDTO,
  ExternalCliSessionCandidateDTO,
  ProjectTeamMemberDTO,
  ProjectTeamTemplateDTO,
  ProjectTeamTemplateInput,
  TerminalHookStateDTO,
} from "../../../../packages/shared/src/domain";

export type {
  VisualPinCommentDTO,
  VisualPinCommentInput,
  VisualReviewDiscoveredTargetDTO,
  VisualReviewDiscoveredTargetKind,
  VisualReviewSessionDTO,
  VisualReviewSubmissionDTO,
  VisualReviewTargetKind,
} from "../../../../packages/shared/src/visual-review";
