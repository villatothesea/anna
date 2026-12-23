import fs from "fs/promises";
import os from "os";
import { batch, computed, host, openUrl, signal, Storage, untracked } from "nsh";
import type { ImageAsset } from "nsh";
import type { DiffSide } from "nsh/base";
import { Application, isAvailable as isDesktopAvailable } from "nsh/desktop";
import annaIconPng from "../assets/anna-icon.png";
import annaLogoDark from "../assets/anna-logo-dark.svg";
import annaLogoLight from "../assets/anna-logo-light.svg";
import annaWordmarkDark from "../assets/anna-wordmark-dark.svg";
import annaWordmarkLight from "../assets/anna-wordmark-light.svg";
import { DEFAULT_LOCALE, setLocale as setGlobalI18nLocale, t, type Locale } from "../i18n";
import {
  isCliUpdateActionable,
  mergeIgnoredCliUpdateVersions,
  normalizeCliVersionToken,
  normalizeIgnoredCliUpdateVersions,
} from "../../../../packages/shared/src/cli-update-policy";
import {
  isAbsoluteDeliverablePath,
  resolveDeliverableLocalPath,
} from "../../../../packages/shared/src/deliverables";
import {
  resolveAnnaFeatureFlags,
  type AnnaFeatureFlags,
} from "../../../../packages/shared/src/feature-flags";
import {
  CLI_DRIVER_IDS,
  isCliDriverId,
  MEMORY_L0_MAX_ITEMS,
  resolveCliWorkModes,
  resolveDefaultCliWorkMode,
  type ChatQueueDeferReason,
  type CliWorkModeOptionDTO,
} from "../../../../packages/shared/src/domain";
import {
  buildMemoryNodeUri,
  extractMemoryNodeSlug,
  matchesMemorySearchQuery,
} from "../../../../packages/shared/src/memory-tree";
import type { PluginSidechatContext } from "../../../../packages/shared/src/plugin-protocol";
import {
  normalizeQuotaDisplayConfig,
  setQuotaProviderVisibility,
  sortCliProvidersAlpha,
  toggleQuotaBucketVisibility,
} from "../../../../packages/shared/src/quota";
import {
  decodePtyFrame,
  decodeUtf8,
  encodePtyFrame,
  PTY_FRAME_TYPE,
} from "../../../../packages/shared/src/terminal-frame";
import {
  decodeBase64DataUrl,
  estimateUtf8Bytes,
  MAX_ATTACHMENT_UPLOAD_BYTES,
  MAX_WS_RPC_PAYLOAD_BYTES,
} from "./imageAttachment";
import {
  createDaemonPluginAgentBridge,
  createDemoPluginAgentBridge,
  createPluginProviderCatalogSource,
  type PluginAgentBridge,
} from "./pluginAgentBridge";
import {
  createDaemonPluginPackageBridge,
  createMockPluginPackageBridge,
  type PluginPackageBridge,
} from "./pluginPackageBridge";
import {
  createStorePluginSkillsBridge,
  type PluginSkillsBridge,
} from "./pluginSkillsBridge";
import { createSideThreadController } from "./sideThreadStore";
import { createVisualReviewController } from "./visualReviewStore";
import {
  DEFAULT_MATTE_GRAIN_CONFIG,
  hydrateMatteGrainConfig,
  normalizeMatteGrainConfig,
  persistMatteGrainConfig,
  readCachedMatteGrainConfig,
  type MatteGrainConfig,
} from "../theme/matteGrain";
import {
  DEFAULT_SCENE_BACKDROP_CONFIG,
  hydrateSceneBackdropConfig,
  normalizeSceneBackdropConfig,
  persistSceneBackdropConfig,
  readCachedSceneBackdropConfig,
  type SceneBackdropConfig,
} from "../theme/sceneBackdrop";
import {
  findLightboxItemIndex,
  lightboxItemKey,
  stepLightboxIndex,
} from "./lightboxGallery";
import {
  createDaemonRespawnWatchdog,
  DAEMON_RESPAWN_COOLDOWN_MS,
  DAEMON_RESPAWN_FAILURE_THRESHOLD,
  hasActiveLocalDaemonLock,
  probeLocalDaemonHealth,
  probeLocalDaemonHealthDetailed,
  readLocalDaemonDiscovery,
  runOfflineShutdownAllFallback,
  spawnLocalDaemonProcess,
} from "./daemonLauncher";
import { setGlobalUiAnimationsEnabled } from "../theme/motion";
import {
  DEFAULT_BOOT_THEME_PREFS,
  hasUnsyncedLegacyTriRolePreset,
  isBootThemePrefsHydrated,
  markBootThemePresetSynced,
  persistBootLocale,
  persistBootThemeCatalog,
  persistBootThemeField,
  readCachedBootLocale,
  readCachedBootThemePrefs,
  syncBootLocale,
  syncBootThemeField,
  THEME_ACCENT_STORAGE_KEY,
  THEME_CORNER_RADIUS_STORAGE_KEY,
  THEME_CORNER_STYLE_STORAGE_KEY,
  THEME_MODE_STORAGE_KEY,
  THEME_SIDEBAR_RAIL_STORAGE_KEY,
  THEME_SURFACE_STORAGE_KEY,
  THEME_TRI_ROLE_ACCENT_OVERRIDE_STORAGE_KEY,
  THEME_TRI_ROLE_PRESET_STORAGE_KEY,
} from "../theme/bootThemePrefs";
import {
  CORNER_RADIUS_DEFAULT,
  DEFAULT_ACCENT_THEME_ID,
  DEFAULT_SIDEBAR_RAIL_STYLE,
  DEFAULT_SURFACE_THEME_ID,
  DEFAULT_TRI_ROLE_PRESET_ID,
  LEGACY_ACCENT_ID_MAP,
  THEME_ID_PATTERN,
  accentThemes,
  applyThemeCatalog,
  clampCornerRadius,
  cornerStyleFromRadius,
  isLegacyThemeId,
  isTriRolePresetId,
  migrateTriRolePresetId,
  parseCornerRadiusInput,
  resetThemeCatalog,
  resolveCornerRadius,
  setActiveCornerRadius,
  surfaceThemes,
  themeLoadErrors,
  themesDir,
  type AccentThemeId,
  type CornerStyle,
  type SidebarRailStyle,
  type SurfaceThemeId,
  type ThemeCatalogSnapshotDTO,
  type ThemeMode,
  type ThemeOpenDirResultDTO,
  type TriRoleThemePresetId,
} from "../theme/nord";
import {
  coerceIncomingScratchpadPushPayload,
  type ScratchpadIncomingEvent,
} from "../plugins/host/scratchpadBridge";
import {
  buildAuditStatsFromTurns,
  DEFAULT_AUDIT_STATS_FILTER,
  isAuditStatsFilterDefault,
  parseTokenUsage,
  parseUsageStats,
  usageStatsOfTurns,
} from "./auditUsage";
import {
  buildWaveSnapshot,
  collectPriorWaveDoneAgentIds,
  detectNewWaveAutoArchiveIds,
} from "./briefingArchive";
import {
  formatFileVersionToken,
  isEphemeralPreviewUrl,
  isImageFilePath,
  isSyntheticAttachmentPlaceholder,
  kindOfFile,
  languageFromPath,
  normalizeWinPath,
  readLocalImageAsDataUrl,
  readLocalTextFile,
  resolveFileViewerDisplayName,
  resolveLocalImageSrc,
  sanitizeAttachmentPreviewUrl,
  statLocalFileSignature,
  stripFileUriPath,
  toFileUri,
  type LocalDirEntry,
} from "./localFs";
import { createCalendarExtensions } from "./calendarStore";
import { preloadComposerDrafts } from "./composerBridge";
import { setDesktopWindowVisible } from "./windowVisibility";
import {
  formatDocumentQuoteForChat,
  resolveDocumentTargetAgent,
  type DocumentSourceDescriptor,
  type DocumentTargetResolution,
} from "./documentTarget";
import {
  BOT_KIND_DEFAULTS,
  CLI_DISPLAY_NAME,
  createCleanGlobalState,
  createCleanProviderStub,
  createCleanSettings,
  createDefaultCliPricing,
  createEmptySentinelProject,
  createInitialBotGroups,
  todayIsoDate,
} from "./defaults";
import { getDemoFixtures } from "./demoFixtures";
import { createShowcaseMockTransport } from "./showcaseMock";
import {
  DEFAULT_ROLE_GROUP_SEEDS,
  DEFAULT_ROLE_PROFILE_SEEDS,
  ROLE_GROUP_CODING_ID,
  ROLE_GROUP_UNGROUPED_ID,
  resolveCustomToolEnv,
  validateCustomToolManifest,
  mergeOrchestrationSettings,
  normalizeOrchestrationSettings,
  normalizeRemotePeerDisplayPrefs,
  normalizeRoleGroupId,
  normalizeRoleGroupIds,
  resolveRoleGroupIds,
  resolveRoleIdAlias,
  sanitizeProjectRoleOverrides,
  sanitizeRoleAllowedPaths,
  type ModelCooldownEntryDTO,
  type OrchestrationSettingsDTO,
  type OrchestrationSettingsPatchDTO,
  type ProjectRoleOverrideDTO,
  type BotToolPolicyInput,
  type DiagnosticsBundleResultDTO,
  type EndpointProbeResultDTO,
  type ExternalCliSessionCandidateDTO,
  type ProjectTeamTemplateDTO,
  type ProjectTeamTemplateInput,
  type RoleGroupDTO,
  type RoleModelTargetDTO,
  type TerminalHookStateDTO,
  type RoleProfileDTO,
} from "./types";
import type {
  AgentTraceItem,
  AgentTraceScope,
  AgentTurnSummary,
  AnnaClient,
  AnnaRouteReceipt,
  AnnaRouteTarget,
  ChatQueueItem,
  ConversationSteerMode,
  QueueActionNotice,
  ChatRoutedFrom,
  AnnaClientConfig,
  AnnaSettings,
  ArenaRun,
  CliErrorMeta,
  CliSwitchDividerMeta,
  PendingCliHandoff,
  AuditKindFilter,
  AuditScopeFilter,
  AuditStats,
  AuditStatsFilter,
  AuditTraceEntry,
  BotAvatarId,
  BootProgress,
  BootStageKey,
  BotGroup,
  BotKind,
  BotTemplatePresetSchedule,
  DispatchCardMeta,
  ForwardedFromMeta,
  HandoffDeliveryCardMeta,
  IsolationMode,
  MemoryConsolidateActionDTO,
  MemoryConsolidateResultDTO,
  MemoryDomain,
  MemoryLayer,
  MemoryNodeDTO,
  MemoryRecallHitDTO,
  CalendarEvent,
  CenterTab,
  ChatAttachment,
  ChatDeliveryMode,
  ChatMessage,
  CliDriverId,
  CliPricingEntry,
  CliPricingTable,
  CliProviderConfig,
  CliInstallMethod,
  CliInstallProgress,
  CliUpdateInfo,
  CliUpdateStatus,
  ContextWindow,
  CustomToolApplyResultDTO,
  CustomToolDeleteResultDTO,
  CustomToolDetectResultDTO,
  CustomToolEntryDTO,
  CustomToolListResultDTO,
  CustomToolManifestDTO,
  CustomToolUpsertResultDTO,
  DaemonConnectionState,
  DaemonDiagnosticStatus,
  DaemonHotRestartRpcResult,
  DaemonRuntimeInfo,
  DaemonStatusFeedback,
  DaemonWorkerBrief,
  DecisionCard,
  DecisionOption,
  CreateDeliverableInput,
  DeliverableItem,
  DeliverableKind,
  TaskCardRecord,
  ReleaseRecord,
  ReleasePreviewRecord,
  ExecutionPlanDTO,
  ExecutionPlanStep,
  PlanStepDTO,
  ProjectPlanState,
  LiveToolStep,
  FileClickAction,
  CloseWindowAction,
  ChatRailPosition,
  FsOpenPathMode,
  GlobalOrchestratorState,
  HookRule,
  IdeId,
  ImageLightboxItem,
  LocalProviderUsage,
  MemoryDecisionRecord,
  MemoryEntryItem,
  ModelSelection,
  PairedDeviceDTO,
  PairingExchangeResultDTO,
  PairingPayloadDTO,
  Project,
  RemoteAddPeerInput,
  RemoteHostConfigDTO,
  RemotePeerBriefingDTO,
  RemotePeerBriefingResultDTO,
  RemotePeerBriefingUpdatedEventDTO,
  RemotePeerDisplayPrefs,
  RemotePeerDisplayTarget,
  RemotePeerDTO,
  RemotePeerMainChatDTO,
  RemotePeerMainChatEventDTO,
  RemotePeerOverviewDTO,
  RemotePeerPingResultDTO,
  RemotePeerPromptResultDTO,
  RemotePeerSendResultDTO,
  RemotePeerSnapshotDTO,
  RemoteSendPromptInput,
  RemoteSendToPeerInput,
  RemoteUpdateConfigInput,
  SystemUpdateStatus,
  RightPaneViewState,
  ScheduleResultsTo,
  ScheduleSessionMode,
  ScheduleTask,
  SettingsTabId,
  SkillBindingsDTO,
  SkillCatalogEntryDTO,
  SkillCatalogSnapshotDTO,
  SkillCliTarget,
  SkillDetailDTO,
  SkillGroupDTO,
  SkillImportPreviewResultDTO,
  SkillImportSourceKind,
  SkillItem,
  SkillReloadResultDTO,
  SkillScope,
  SkillUpdateCheckItemDTO,
  SubAgent,
  TalkLevel,
  TaskChecklistItem,
  TaskChecklistStatus,
  TerminalMode,
  ThinkingLevel,
  WorkerRouteReceipt,
  WorkspaceGuardrails,
  FastshDoctorResult,
  FastshGetStatusParams,
  FastshInstallResult,
  FastshReloadIdleWorkersResult,
  FastshSetConfigPatch,
  FastshStatus,
  FastshUpdateResult,
  CargoToolGetStatusParams,
  CargoToolInstallResult,
  CargoToolSetConfigPatch,
  CargoToolStatus,
  CargoToolUpdateResult,
  DiffReturnTarget,
  ExternalMcpCreateInput,
  ExternalMcpImportJsonInput,
  ExternalMcpImportJsonResult,
  ExternalMcpJsonValidationResultDTO,
  ExternalMcpListFilter,
  ExternalMcpServerDTO,
  ExternalMcpUpdateInput,
  WorkerLastError,
} from "./types";
import {
  collectForkHandedOffParentIds,
  isForkHandoffSettled,
  normalizeReleaseAutoArchiveHours,
} from "../../../../packages/shared/src/briefing-state";
import {
  normalizeDiffStatDisplay,
  type DiffStatDisplayMode,
} from "../../../../packages/shared/src/diff-stat-display";
import {
  computeTurnTotalContextTokens,
  decodeAuditListCompact,
  isAgentTurnActivelyRunning,
  normalizeChatRailPosition,
  sanitizeReleaseProfiles,
} from "../../../../packages/shared/src/domain";
import {
  normalizeBotToolPolicy,
} from "../../../../packages/shared/src/agent-profile-presets";
import {
  extractExplicitUserNotification,
  extractFinalDeliveryMarker,
  resolveAutoWakeMessageDisplay,
} from "../../../../packages/shared/src/autowake-visibility";
export { extractExplicitUserNotification, extractFinalDeliveryMarker };
import {
  normalizeExternalMcpBindings,
  normalizeExternalMcpServer,
  normalizeExternalMcpServerList,
} from "./externalMcpHelper";
import {
  DEFAULT_FASTSH_PRESET,
  FASTSH_PRESETS,
  HUACNLEE_CARGO_REPO_URL,
  isCargoToolVersionNewer,
  isFastshVersionNewer,
} from "./types";

const DEFAULT_WS_URL = "ws://127.0.0.1:48219/ws";
/** Mirrors daemon `USER_NAME_MAX_LENGTH` (settings.repo.ts). */
export const USER_NAME_MAX_LENGTH = 40;
/** Duration (ms) before BootSplash shows the gentle offline fallback with Retry / Enter Now actions. */
export const BOOT_OFFLINE_THRESHOLD_MS = 9000;
/**
 * Stage 4 CLI provider & quota sync is non-blocking on cold boot (0ms hard gate):
 * `cli.usage` refreshes asynchronously in the background so slow/expired CLIs (e.g. `claude /usage`)
 * never hold back workspace first paint.
 */
export const BOOT_PROVIDERS_MAX_WAIT_MS = 0;
/** Per-driver RPC timeout (ms) for `cli.usage` (exceeds daemon's 40s agy / 25s claude probe limits). */
export const LOCAL_USAGE_RPC_TIMEOUT_MS = 45_000;
/** Lightweight one-shot delayed retry (ms) when initial `cli.usage` fails or returns a degraded empty shell. */
export const LOCAL_USAGE_RETRY_DELAY_MS = 30_000;
/** Default CLI drivers queried in parallel when refreshing all local usage. */
export const LOCAL_USAGE_PROBE_DRIVERS: readonly CliDriverId[] = ["claude", "antigravity"];

/**
 * Returns true when a WebSocket failure comes from nsh's headless test network sandbox
 * (default `open(...)` without `network: "live"`), rather than a real local daemon being offline.
 */
export function isHeadlessTestNetworkRefused(errMsg: string | null | undefined): boolean {
  if (!errMsg) return false;
  const lower = errMsg.toLowerCase();
  return (
    lower.includes("a test's app reaches the network only with") ||
    lower.includes("network: \"live\"") ||
    lower.includes("err_access_denied") ||
    lower.includes("not stubbed") ||
    lower.includes("unstubbed") ||
    lower.includes("test network") ||
    lower.includes("blocked by test")
  );
}

const SYSTEM_INTERNAL_QUEUE_ROUTED_FROM = new Set<ChatRoutedFrom>([
  "subagent_autowake",
  "schedule_trigger",
  "decision_resolved",
  "project_dispatch_callback",
  "network_recovery",
  "restart_recovery",
  "stall_nudge",
]);

const SYSTEM_INTERNAL_QUEUE_TEXT_RE =
  /^\s*\[(?:ANNA SubAgent Auto-Wake|ANNA DecisionGate Resumed|ANNA Stall Auto-Nudge|定时任务触发|决策拍板回推)\b/i;

/**
 * Returns true when a `chat_queue` item is an internal system callback (e.g. Worker Auto-Wake,
 * schedule trigger, decision callback, or recovery resume) that must NEVER appear in the
 * user-facing Composer queue strip or be edited/cancelled by the user.
 */
export function isSystemInternalQueueItem(
  item: Pick<ChatQueueItem, "routedFrom" | "text"> | null | undefined,
): boolean {
  if (!item) return false;
  if (item.routedFrom && SYSTEM_INTERNAL_QUEUE_ROUTED_FROM.has(item.routedFrom)) {
    return true;
  }
  if (typeof item.text === "string" && SYSTEM_INTERNAL_QUEUE_TEXT_RE.test(item.text)) {
    return true;
  }
  return false;
}

export interface ConversationStreamState {
  isStreaming: boolean;
  text: string;
  sender: string;
  turnId: string;
  /** Timestamp when an optimistic (pre-turnId) stream started, used to prune stale ghosts on reconcile. */
  optimisticStartedAt?: number;
}

/**
 * Strictly determines whether a conversation's running / thinking animation should play.
 * Grounded in real execution signals:
 * - A server `runningTurn` counts ONLY if `isAgentTurnActivelyRunning(turn)` is true (no `stopReason`
 *   like `"end_turn"`, no numeric `exitCode` including `0`, `processAlive !== false`, `endedAt === null`,
 *   `status === "running"`) and its `turnId` has not already ended.
 * - Local `streamState.isStreaming` counts ONLY if its bound `turnId` (if any) has NOT ended and
 *   has no terminated turn summary.
 */
export function shouldPlayConversationRunningAnimation(params: {
  streamState: Pick<ConversationStreamState, "isStreaming" | "turnId"> | null | undefined;
  runningTurn: AgentTurnSummary | null | undefined;
  endedTurnIds?: ReadonlySet<string>;
  turnSummaries?: Readonly<Record<string, AgentTurnSummary>>;
}): boolean {
  const { streamState, runningTurn, endedTurnIds, turnSummaries } = params;
  if (
    runningTurn &&
    isAgentTurnActivelyRunning(runningTurn) &&
    !endedTurnIds?.has(runningTurn.turnId)
  ) {
    return true;
  }
  if (!streamState?.isStreaming) return false;
  const tid = streamState.turnId;
  if (tid) {
    if (endedTurnIds?.has(tid)) return false;
    const summary = turnSummaries?.[tid];
    if (summary && !isAgentTurnActivelyRunning(summary)) return false;
  }
  return true;
}

const EMPTY_STREAM_STATE: ConversationStreamState = {
  isStreaming: false,
  text: "",
  sender: "",
  turnId: "",
};

/**
 * Canonical conversation key used to isolate streaming state across concurrent sessions:
 * - ANNA global console: `"anna"` (including Phase 2 `anna`-channel events tagged with `projectId`)
 * - Sub-agent (Worker): `"subagent:${subAgentId}"`
 * - Legacy read-only fallback: `"project:${projectId}"` only when `channel === "project"`
 */
export function resolveEventConversationKey(
  ev: { projectId?: string; subAgentId?: string; meetingId?: string },
  payload?: Record<string, unknown>,
): string | null {
  const channel = typeof payload?.channel === "string" ? payload.channel : "";
  const subAgentId =
    (typeof payload?.subAgentId === "string" && payload.subAgentId) ||
    (typeof ev.subAgentId === "string" && ev.subAgentId) ||
    "";
  if (channel === "sub_agent" || subAgentId) {
    return subAgentId ? `subagent:${subAgentId}` : null;
  }
  // Phase 2 two-layer architecture: `channel: "anna"` events frequently carry `projectId`
  // for project-attributed Worker updates / Handoff cards — they MUST route to `"anna"`.
  if (channel === "anna") {
    return "anna";
  }
  const projectId =
    (typeof payload?.projectId === "string" && payload.projectId) ||
    (typeof ev.projectId === "string" && ev.projectId) ||
    "";
  // Read-only legacy compatibility for older daemon events explicitly marked `channel: "project"`.
  if (channel === "project") {
    return projectId ? `project:${projectId}` : null;
  }
  return "anna";
}

/**
 * Resilient parser for `HandoffDeliveryCardMeta` supporting both Phase 1 payloads and
 * incoming Phase 2 `anna`-channel Worker handoff events (where optional fields may be omitted
 * or carried at the top-level message object).
 */
export function normalizeHandoffDeliveryCard(
  meta: Record<string, unknown> | null | undefined,
  msg: Record<string, unknown> | null | undefined,
  knownProjects: readonly Pick<Project, "id" | "name" | "agents">[] = [],
): HandoffDeliveryCardMeta | undefined {
  if (!meta) return undefined;
  const isHandoff =
    meta.cardKind === "handoff_delivery" || meta.type === "handoff_delivery";
  if (!isHandoff) return undefined;

  const subAgentId =
    (typeof meta.subAgentId === "string" && meta.subAgentId.trim()) ||
    (typeof msg?.subAgentId === "string" && msg.subAgentId.trim()) ||
    "";
  if (!subAgentId) return undefined;

  let projectId =
    (typeof meta.projectId === "string" && meta.projectId.trim()) ||
    (typeof msg?.projectId === "string" && msg.projectId.trim()) ||
    "";
  let matchedProject = projectId
    ? knownProjects.find((p) => p.id === projectId)
    : undefined;
  if (!matchedProject) {
    matchedProject = knownProjects.find((p) =>
      p.agents.some((a) => a.id === subAgentId),
    );
    if (matchedProject && !projectId) {
      projectId = matchedProject.id;
    }
  }
  const matchedAgent = matchedProject?.agents.find((a) => a.id === subAgentId);

  const rawDiff =
    meta.diffStats && typeof meta.diffStats === "object"
      ? (meta.diffStats as Record<string, unknown>)
      : null;
  const add =
    typeof rawDiff?.add === "number" && Number.isFinite(rawDiff.add)
      ? rawDiff.add
      : typeof meta.diffAdd === "number" && Number.isFinite(meta.diffAdd)
        ? meta.diffAdd
        : (matchedAgent?.stats.add ?? 0);
  const del =
    typeof rawDiff?.del === "number" && Number.isFinite(rawDiff.del)
      ? rawDiff.del
      : typeof meta.diffDel === "number" && Number.isFinite(meta.diffDel)
        ? meta.diffDel
        : (matchedAgent?.stats.del ?? 0);

  const isoRaw = meta.isolationMode;
  const isolationMode: IsolationMode =
    isoRaw === "direct" || isoRaw === "readonly"
      ? "direct"
      : isoRaw === "worktree"
        ? "worktree"
        : (matchedAgent?.isolationMode ?? "worktree");

  const changedFiles = Array.isArray(meta.changedFiles)
    ? meta.changedFiles.filter((f): f is string => typeof f === "string")
    : [];
  const scopeViolations = Array.isArray(meta.scopeViolations)
    ? meta.scopeViolations.filter((v): v is string => typeof v === "string")
    : [];

  return {
    cardKind: "handoff_delivery",
    subAgentId,
    projectId,
    projectName:
      (typeof meta.projectName === "string" && meta.projectName.trim()) ||
      matchedProject?.name ||
      projectId ||
      "Project",
    projectColor:
      typeof meta.projectColor === "string" ? meta.projectColor : undefined,
    code:
      (typeof meta.code === "string" && meta.code.trim()) ||
      matchedAgent?.code ||
      "WORKER",
    taskTitle:
      (typeof meta.taskTitle === "string" && meta.taskTitle.trim()) ||
      matchedAgent?.taskTitle ||
      "",
    isolationMode,
    branch:
      typeof meta.branch === "string"
        ? meta.branch
        : (matchedAgent?.branch ?? ""),
    diffStats: { add, del },
    changedFiles,
    verifyPassed:
      typeof meta.verifyPassed === "boolean"
        ? meta.verifyPassed
        : (matchedAgent?.verifyPassed ?? true),
    verifyCommandRan:
      typeof meta.verifyCommandRan === "string" ? meta.verifyCommandRan : null,
    scopeViolations,
    hasDirectBackup: Boolean(
      meta.hasDirectBackup ?? matchedAgent?.hasDirectBackup,
    ),
  };
}

export function resolveScopeConversationKey(
  scope: Pick<AgentTraceScope, "kind" | "id">,
): string | null {
  if (scope.kind === "anna") return "anna";
  if (scope.kind === "bot") return scope.id ? `project:${scope.id}` : null;
  if (scope.kind === "subagent") return scope.id ? `subagent:${scope.id}` : null;
  return null;
}

/**
 * Only genuine assistant reply messages (`anna`, `worker`, or `captain` on non-sub_agent channels)
 * should clear an active streaming / thinking indicator. System notices, decision cards, human
 * prompts, and captain dispatches into a sub-agent channel must never wipe the thinking state.
 */
export function shouldClearStreamingOnMessage(
  kind: ChatMessage["kind"],
  channel: unknown,
): boolean {
  if (kind === "anna" || kind === "worker") return true;
  if (kind === "captain") return channel !== "sub_agent";
  return false;
}

export interface ChatHistoryPageState {
  loaded: boolean;
  loading: boolean;
  hasMore: boolean;
  oldestSeqId: number | null;
}

export const EMPTY_CHAT_HISTORY_STATE: ChatHistoryPageState = {
  loaded: false,
  loading: false,
  hasMore: false,
  oldestSeqId: null,
};

export interface ClipboardImageResult {
  found: boolean;
  path?: string;
  name?: string;
  mimeType?: string;
  sizeBytes?: number;
  previewUrl?: string;
  reason?: string;
}

/**
 * Stable chronological order: `createdAt` ascending, tie-broken by server `seqId`, then original index.
 * Any message lacking `createdAt` is anchored to its nearest preceding dated message (or nearest
 * following dated message if it appears before all dated rows) so local-only rows never drift to the
 * bottom when newer messages arrive.
 */
export function sortChatMessages(list: ChatMessage[]): ChatMessage[] {
  const n = list.length;
  if (n <= 1) return list.slice();

  // Compute nearest preceding and nearest following defined `createdAt` for undated rows.
  const nextCreatedAt = new Array<number | undefined>(n);
  let upcoming: number | undefined;
  for (let i = n - 1; i >= 0; i--) {
    const c = list[i]!.createdAt;
    if (c !== undefined) upcoming = c;
    nextCreatedAt[i] = upcoming;
  }

  let prevCreatedAt: number | undefined;
  const keyed = list.map((m, idx) => {
    const c = m.createdAt;
    if (c !== undefined) {
      prevCreatedAt = c;
      return { m, idx, effectiveCreatedAt: c, anchorBias: 0 };
    }
    if (prevCreatedAt !== undefined) {
      return { m, idx, effectiveCreatedAt: prevCreatedAt, anchorBias: 1 };
    }
    if (nextCreatedAt[idx] !== undefined) {
      return { m, idx, effectiveCreatedAt: nextCreatedAt[idx]!, anchorBias: -1 };
    }
    return { m, idx, effectiveCreatedAt: 0, anchorBias: 0 };
  });

  keyed.sort((x, y) => {
    if (x.effectiveCreatedAt !== y.effectiveCreatedAt) {
      return x.effectiveCreatedAt - y.effectiveCreatedAt;
    }
    if (x.anchorBias !== y.anchorBias) {
      return x.anchorBias - y.anchorBias;
    }
    const sa = x.m.seqId;
    const sb = y.m.seqId;
    if (sa !== undefined && sb !== undefined && sa !== sb) return sa - sb;
    if (sa === undefined && sb !== undefined) return 1;
    if (sa !== undefined && sb === undefined) return -1;
    return x.idx - y.idx;
  });

  return keyed.map((e) => e.m);
}

/**
 * Merges incoming server history messages into existing local messages:
 * - Deduplicates strictly by `id` (enriching existing entries with missing `seqId`/`createdAt`).
 * - Replaces matching `opt-human-*` optimistic echoes.
 * - Skips server `kind: "decision"` text rows whose `decisionId` is already rendered as a `DecisionCard`.
 * - Returns a deterministically sorted array by `createdAt` / `seqId`.
 */
export function mergeChatHistoryMessages(
  existing: ChatMessage[],
  incoming: ChatMessage[],
): ChatMessage[] {
  if (incoming.length === 0) return existing;
  const result = existing.slice();
  const idIndex = new Map<string, number>();
  const decisionCardIds = new Set<string>();
  let mutated = false;
  for (let i = 0; i < result.length; i++) {
    const m = result[i]!;
    idIndex.set(m.id, i);
    if (m.kind === "decision" && m.card?.id) {
      decisionCardIds.add(m.card.id);
    }
  }

  for (const msg of incoming) {
    if (msg.kind === "decision" && !msg.card && msg.decisionId && decisionCardIds.has(msg.decisionId)) {
      continue;
    }
    const existingIdx = idIndex.get(msg.id);
    if (existingIdx !== undefined) {
      const prev = result[existingIdx]!;
      const needSeq = prev.seqId === undefined && msg.seqId !== undefined;
      const needCreated = prev.createdAt === undefined && msg.createdAt !== undefined;
      if (!prev.card && (needSeq || needCreated)) {
        result[existingIdx] = {
          ...prev,
          ...(needSeq ? { seqId: msg.seqId } : {}),
          ...(needCreated ? { createdAt: msg.createdAt } : {}),
        };
        mutated = true;
      }
      continue;
    }
    if (msg.kind === "human") {
      let optIdx = -1;
      for (let i = result.length - 1; i >= 0; i--) {
        const x = result[i]!;
        if (x.id.startsWith("opt-human-") && x.text === msg.text) {
          optIdx = i;
          break;
        }
      }
      if (optIdx >= 0) {
        const oldId = result[optIdx]!.id;
        idIndex.delete(oldId);
        result[optIdx] = msg;
        idIndex.set(msg.id, optIdx);
        mutated = true;
        continue;
      }
    }
    idIndex.set(msg.id, result.length);
    result.push(msg);
    mutated = true;
  }

  if (!mutated) return existing;
  return sortChatMessages(result);
}

export function minSeqIdOfMessages(list: ChatMessage[]): number | null {
  let min: number | null = null;
  for (const m of list) {
    if (typeof m.seqId === "number" && m.seqId > 0) {
      if (min === null || m.seqId < min) min = m.seqId;
    }
  }
  return min;
}

interface DaemonJsonRecord {
  pid?: number;
  host?: string;
  port?: number;
  token?: string;
  wsUrl?: string;
  httpUrl?: string;
  version?: string;
}

/**
 * True when running in pure-frontend zero-daemon Showcase mode (`ANNA_SHOWCASE=1` or
 * `process.dataDir` containing `anna-showcase` / `io.anna.desktop.showcase`).
 * Showcase mode never spawns Bun/`annad`, never opens sockets/HTTP, and never touches `~/.anna`.
 */
export function isAnnaShowcaseMode(opts?: {
  dataDir?: string;
  env?: Record<string, string | undefined>;
}): boolean {
  try {
    const envObj = opts?.env ?? process.env;
    const raw = envObj?.ANNA_SHOWCASE?.trim().toLowerCase() ?? "";
    if (raw === "1" || raw === "true") {
      return true;
    }
    const dataDirRaw =
      opts?.dataDir?.trim() ??
      ((process as unknown as { dataDir?: string }).dataDir?.trim() ?? "");
    const dataDirLower = dataDirRaw.toLowerCase();
    if (
      dataDirLower &&
      (dataDirLower.includes("anna-showcase") || dataDirLower.includes("io.anna.desktop.showcase"))
    ) {
      return true;
    }
  } catch {
    // ignore in restricted sandbox
  }
  return false;
}

/**
 * True when running in isolated ANNA DEV sandbox mode (`ANNA_DEV_MODE=1`, `ANNA_HOME` pointing at
 * `.anna-dev`, or `process.dataDir` containing `.anna-dev` / `io.anna.desktop.dev` when launched
 * directly from a taskbar pin / Explorer without parent env vars).
 */
export function isAnnaDevMode(opts?: {
  dataDir?: string;
  env?: Record<string, string | undefined>;
}): boolean {
  if (isAnnaShowcaseMode(opts)) {
    return false;
  }
  try {
    const envObj = opts?.env ?? process.env;
    if (envObj?.ANNA_DEV_MODE === "1" || envObj?.ANNA_DEV_MODE === "true") {
      return true;
    }
    const envHome = envObj?.ANNA_HOME?.trim().toLowerCase() ?? "";
    if (envHome && envHome.includes(".anna-dev")) {
      return true;
    }
    const dataDirRaw =
      opts?.dataDir?.trim() ??
      ((process as unknown as { dataDir?: string }).dataDir?.trim() ?? "");
    const dataDirLower = dataDirRaw.toLowerCase();
    if (
      dataDirLower &&
      (dataDirLower.includes(".anna-dev") || dataDirLower.includes("io.anna.desktop.dev"))
    ) {
      return true;
    }
  } catch {
    // ignore in restricted sandbox
  }
  return false;
}

export async function discoverLocalDaemon(opts?: {
  envHome?: string;
  devMode?: boolean;
  dataDir?: string;
}): Promise<{
  authWsUrl: string;
  displayWsUrl: string;
  authToken?: string;
  info: DaemonRuntimeInfo | null;
} | null> {
  const candidates: string[] = [];
  const pushUnique = (p: string) => {
    if (p && !candidates.includes(p)) candidates.push(p);
  };

  let explicitEnvHome = opts?.envHome?.trim() ?? "";
  let devMode = opts?.devMode ?? false;
  try {
    if (!explicitEnvHome) {
      explicitEnvHome = process.env?.ANNA_HOME?.trim() ?? "";
    }
    const dataDir =
      opts?.dataDir?.trim() ??
      ((process as unknown as { dataDir?: string }).dataDir?.trim() ?? "");
    if (!explicitEnvHome && dataDir && /[\\/]\.anna-dev[\\/]ui-data[\\/]?$/i.test(dataDir)) {
      explicitEnvHome = dataDir.replace(/[\\/]ui-data[\\/]?$/i, "");
      devMode = true;
    }
    if (opts?.devMode === undefined && !devMode) {
      devMode = isAnnaDevMode({ dataDir });
    }
    if (explicitEnvHome) {
      const clean = explicitEnvHome.replace(/[\\/]+$/, "");
      pushUnique(`${clean}/daemon.json`);
      pushUnique(`${clean}\\daemon.json`);
    }
  } catch {
    // process.env may be restricted in headless sandbox
  }

  // SECURITY / DEV ISOLATION GUARD:
  // When `ANNA_HOME` is explicitly set OR `ANNA_DEV_MODE=1`, STRICTLY refuse to fall back to
  // production `${homeDir}/.anna/daemon.json` or production port 48219!
  if (!explicitEnvHome && !devMode) {
    // NSH native `${homeDir}` placeholder (resolved directly in Rust runtime under capabilities.fs.read)
    pushUnique("${homeDir}/.anna/daemon.json");

    try {
      const home = os.homedir();
      if (home && home.trim()) {
        const clean = home.trim().replace(/[\\/]+$/, "");
        pushUnique(`${clean}/.anna/daemon.json`);
        pushUnique(`${clean}\\.anna\\daemon.json`);
      }
    } catch {
      // os.homedir requires capabilities.homeDir
    }
    try {
      const up = process.env?.USERPROFILE ?? process.env?.HOME;
      if (up && up.trim()) {
        const clean = up.trim().replace(/[\\/]+$/, "");
        pushUnique(`${clean}/.anna/daemon.json`);
        pushUnique(`${clean}\\.anna\\daemon.json`);
      }
    } catch {
      // ignore
    }
  }

  for (const filePath of candidates) {
    try {
      const raw = await fs.readFile(filePath, "utf8");
      const parsed = JSON.parse(raw) as DaemonJsonRecord;
      if (typeof parsed.port === "number" && parsed.port > 0 && typeof parsed.token === "string" && parsed.token.length > 0) {
        // Hard guard: DEV mode must NEVER attach to production daemon port 48219
        if (devMode && parsed.port === 48219) {
          continue;
        }
        const host = parsed.host || "127.0.0.1";
        const displayWsUrl = parsed.wsUrl || `ws://${host}:${parsed.port}/ws`;
        const sepChar = displayWsUrl.includes("?") ? "&" : "?";
        const authWsUrl = `${displayWsUrl}${sepChar}token=${encodeURIComponent(parsed.token)}`;
        return {
          authWsUrl,
          displayWsUrl,
          authToken: parsed.token,
          info: {
            pid: typeof parsed.pid === "number" ? parsed.pid : 0,
            port: parsed.port,
            wsUrl: displayWsUrl,
            httpUrl: parsed.httpUrl || `http://${host}:${parsed.port}`,
            version: parsed.version || "1.0.0",
            seqId: 0,
          },
        };
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

function normalizeRpcRole(tag: string): "WORKER" | "DESIGNER" | "REVIEWER" | "TESTER" {
  const upper = tag.trim().toUpperCase();
  if (upper === "WORKER" || upper === "DESIGNER" || upper === "REVIEWER" || upper === "TESTER") {
    return upper;
  }
  return "WORKER";
}

function isThinkingLevel(v: unknown): v is ThinkingLevel {
  return v === "off" || v === "low" || v === "medium" || v === "high" || v === "extra";
}

function isContextWindow(v: unknown): v is ContextWindow {
  return v === "200k" || v === "1m";
}

interface ParsedAnnaBotSettings {
  cliId?: CliDriverId;
  modelId?: string;
  thinking?: ThinkingLevel;
  context?: ContextWindow;
  fast?: boolean;
  hasWorkMode: boolean;
  workMode?: string | null;
  systemPrompt?: string;
  hasCustomAvatarUrl: boolean;
  customAvatarUrl?: string | null;
}

function parseAnnaBotSettings(
  annaCfg: Record<string, unknown> | undefined,
  fallbackCliDriver?: unknown,
): ParsedAnnaBotSettings {
  const cliId = isCliDriverId(annaCfg?.cli)
    ? annaCfg.cli
    : isCliDriverId(fallbackCliDriver)
      ? fallbackCliDriver
      : undefined;
  const modelId =
    typeof annaCfg?.modelId === "string" && annaCfg.modelId.trim().length > 0
      ? annaCfg.modelId.trim()
      : undefined;
  const thinking = isThinkingLevel(annaCfg?.thinking) ? annaCfg.thinking : undefined;
  const rawContextWindow = annaCfg?.contextWindow;
  const rawContext = annaCfg?.context;
  const context = isContextWindow(rawContextWindow)
    ? rawContextWindow
    : isContextWindow(rawContext)
      ? rawContext
      : undefined;
  const fast =
    typeof annaCfg?.fastMode === "boolean"
      ? annaCfg.fastMode
      : typeof annaCfg?.fast === "boolean"
        ? annaCfg.fast
        : undefined;
  const hasWorkMode = Boolean(annaCfg && "workMode" in annaCfg);
  const workMode = hasWorkMode
    ? typeof annaCfg?.workMode === "string" && annaCfg.workMode.trim().length > 0
      ? annaCfg.workMode.trim()
      : null
    : undefined;
  const systemPrompt =
    typeof annaCfg?.systemPrompt === "string" ? annaCfg.systemPrompt : undefined;
  const hasCustomAvatarUrl = Boolean(annaCfg && "customAvatarUrl" in annaCfg);
  const customAvatarUrl = hasCustomAvatarUrl
    ? ((annaCfg?.customAvatarUrl as string | null) ?? null)
    : undefined;
  return {
    ...(cliId ? { cliId } : {}),
    ...(modelId ? { modelId } : {}),
    ...(thinking ? { thinking } : {}),
    ...(context ? { context } : {}),
    ...(fast !== undefined ? { fast } : {}),
    hasWorkMode,
    ...(hasWorkMode ? { workMode } : {}),
    ...(systemPrompt !== undefined ? { systemPrompt } : {}),
    hasCustomAvatarUrl,
    ...(hasCustomAvatarUrl ? { customAvatarUrl } : {}),
  };
}

interface ParsedDefaultCaptainModel {
  cli?: CliDriverId;
  modelId?: string;
  thinking?: ThinkingLevel;
  context?: ContextWindow;
  fast?: boolean;
}

function parseDefaultCaptainModel(raw: unknown): ParsedDefaultCaptainModel {
  if (!raw || typeof raw !== "object") return {};
  const rec = raw as Record<string, unknown>;
  const cli = isCliDriverId(rec.cli)
    ? rec.cli
    : isCliDriverId(rec.provider)
      ? rec.provider
      : undefined;
  const rawModel =
    typeof rec.modelId === "string" && rec.modelId.trim().length > 0
      ? rec.modelId.trim()
      : typeof rec.model === "string" && rec.model.trim().length > 0
        ? rec.model.trim()
        : undefined;
  const thinking = isThinkingLevel(rec.thinking) ? rec.thinking : undefined;
  const context = isContextWindow(rec.context)
    ? rec.context
    : isContextWindow(rec.contextWindow)
      ? rec.contextWindow
      : undefined;
  const fast =
    typeof rec.fast === "boolean"
      ? rec.fast
      : typeof rec.fastMode === "boolean"
        ? rec.fastMode
        : undefined;
  return {
    ...(cli ? { cli } : {}),
    ...(rawModel ? { modelId: rawModel } : {}),
    ...(thinking ? { thinking } : {}),
    ...(context ? { context } : {}),
    ...(fast !== undefined ? { fast } : {}),
  };
}

function isBotAvatarId(v: unknown): v is BotAvatarId {
  return typeof v === "string" && /^bot-(0[1-9]|1[0-7])$/.test(v);
}

function toHandle(raw: string, fallback = "bot"): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || fallback;
}

function extractMentionsFromText(text: string): string[] {
  const found = new Set<string>();
  const re = /(?:^|\s)@([a-zA-Z0-9][a-zA-Z0-9_-]{0,48})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[1]) found.add(m[1].toLowerCase());
  }
  return Array.from(found);
}

export interface MentionTargetItem {
  handle: string;
  label: string;
  sublabel: string;
  kind: "anna" | "bot" | "agent";
  avatarId?: BotAvatarId;
  logoUrl?: string | null;
  accentIndex?: number;
  projectId?: string;
  agentId?: string;
  projectPath?: string;
}

/**
 * Normalizes persisted or live server attachments so stale `blob:` URLs or expired localhost
 * `/assets/uploads/` preview URLs never shadow a valid disk `path` or `dataUrl`.
 */
export function normalizeIncomingAttachments(raw: unknown): ChatAttachment[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  return (raw as ChatAttachment[]).map((att) => {
    const cleanPreview = sanitizeAttachmentPreviewUrl(att.previewUrl);
    const dropStalePreview = Boolean(att.path?.trim() && isEphemeralPreviewUrl(cleanPreview));
    return {
      ...att,
      previewUrl: dropStalePreview ? undefined : cleanPreview,
    };
  });
}

/**
 * Merges optimistic human attachments with server-echoed attachments so images are never dropped
 * when a live `chat.message` replaces an `opt-human-*` placeholder.
 */
export function mergeOptimisticHumanAttachments(
  opt: ChatAttachment[] | undefined,
  server: ChatAttachment[] | undefined,
): ChatAttachment[] | undefined {
  const safeOpt = normalizeIncomingAttachments(opt);
  const safeSrv = normalizeIncomingAttachments(server);
  if (!safeSrv || safeSrv.length === 0) return safeOpt;
  if (!safeOpt || safeOpt.length === 0) return safeSrv;
  return safeSrv.map((sAtt, idx) => {
    const matched =
      safeOpt.find((o) => o.id === sAtt.id) ??
      safeOpt.find((o) => o.name === sAtt.name) ??
      safeOpt[idx];
    if (!matched) return sAtt;
    return {
      ...matched,
      ...sAtt,
      path: sAtt.path?.trim() || matched.path?.trim() || undefined,
      dataUrl: sAtt.dataUrl?.trim() || matched.dataUrl?.trim() || undefined,
      previewUrl:
        sAtt.path?.trim() || matched.path?.trim()
          ? sanitizeAttachmentPreviewUrl(
              isEphemeralPreviewUrl(sAtt.previewUrl) ? undefined : sAtt.previewUrl,
            )
          : sanitizeAttachmentPreviewUrl(sAtt.previewUrl ?? matched.previewUrl),
    };
  });
}

function formatTsHHMM(ms?: number | null): string {
  if (!ms) return nowHHMM();
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function formatTsHHMMSS(ms?: number | null): string {
  if (!ms) return nowHHMMSS();
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

function nowHHMM(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function nowHHMMSS(): string {
  const d = new Date();
  return `${nowHHMM()}:${String(d.getSeconds()).padStart(2, "0")}`;
}

function uid(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

/** In-memory cap of live `chat.trace` steps (Settings → Audit ledger + chat live line). */
export const AUDIT_LIVE_CAP = 500;
/** In-memory cap of `audit.list` history pages. */
const AUDIT_HISTORY_CAP = 2000;
const AUDIT_PAGE_SIZE = 100;

function parseTraceScope(raw: unknown): AgentTraceScope | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Record<string, unknown>;
  const kind =
    s.kind === "anna" || s.kind === "bot" || s.kind === "subagent"
      ? s.kind
      : null;
  if (!kind || typeof s.id !== "string" || !s.id) return null;
  return {
    kind,
    id: s.id,
    name: typeof s.name === "string" && s.name ? s.name : s.id,
    projectId: typeof s.projectId === "string" ? s.projectId : null,
  };
}

function parseTraceItem(raw: unknown): AgentTraceItem | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Record<string, unknown>;
  const kind =
    t.kind === "thought" || t.kind === "tool" || t.kind === "info" || t.kind === "warn"
      ? t.kind
      : null;
  if (!kind || typeof t.id !== "string" || !t.id) return null;
  return {
    id: t.id,
    turnId: typeof t.turnId === "string" ? t.turnId : "",
    ts: typeof t.ts === "number" ? t.ts : Date.now(),
    kind,
    title: typeof t.title === "string" ? t.title : "",
    ...(typeof t.detail === "string" && t.detail ? { detail: t.detail } : {}),
    ...(typeof t.toolName === "string" && t.toolName ? { toolName: t.toolName } : {}),
    ...(typeof t.args === "string" && t.args ? { args: t.args } : {}),
    ...(typeof t.result === "string" && t.result ? { result: t.result } : {}),
    ...(t.status === "running" || t.status === "in_progress"
      ? { status: "running" as const }
      : t.status === "ok" || t.status === "error"
        ? { status: t.status }
        : {}),
    ...(typeof t.durationMs === "number" ? { durationMs: t.durationMs } : {}),
    ...(typeof t.hasDetail === "boolean" ? { hasDetail: t.hasDetail } : {}),
  };
}

function parseAuditEntry(raw: unknown): AuditTraceEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const e = raw as Record<string, unknown>;
  const scope = parseTraceScope(e.scope);
  const item = parseTraceItem(e.item);
  return scope && item ? { scope, item } : null;
}

function parseTurnSummary(raw: unknown): AgentTurnSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Record<string, unknown>;
  const scope = parseTraceScope(t.scope);
  if (!scope || typeof t.turnId !== "string" || !t.turnId) return null;
  const status =
    t.status === "running" || t.status === "ok" || t.status === "error" || t.status === "aborted"
      ? t.status
      : "running";
  const stopReason =
    typeof t.stopReason === "string" && t.stopReason.trim() ? t.stopReason.trim() : null;
  const exitCode =
    typeof t.exitCode === "number" && Number.isFinite(t.exitCode) ? t.exitCode : null;
  const processAlive = typeof t.processAlive === "boolean" ? t.processAlive : undefined;
  return {
    turnId: t.turnId,
    scope,
    cli: isCliDriverId(t.cli) ? t.cli : "claude",
    startedAt: typeof t.startedAt === "number" ? t.startedAt : Date.now(),
    endedAt: typeof t.endedAt === "number" ? t.endedAt : null,
    status,
    stepCount: typeof t.stepCount === "number" ? t.stepCount : 0,
    toolCallCount: typeof t.toolCallCount === "number" ? t.toolCallCount : 0,
    durationMs: typeof t.durationMs === "number" ? t.durationMs : null,
    modelId: typeof t.modelId === "string" && t.modelId ? t.modelId : null,
    usage: parseTokenUsage(t.usage),
    cacheHitPct: typeof t.cacheHitPct === "number" ? t.cacheHitPct : null,
    ...(stopReason !== null ? { stopReason } : {}),
    ...(exitCode !== null ? { exitCode } : {}),
    ...(processAlive !== undefined ? { processAlive } : {}),
  };
}

/** Newest-first insert-or-replace by `item.id`, capped to `cap` entries. */
function upsertAuditEntry(list: AuditTraceEntry[], entry: AuditTraceEntry, cap: number): AuditTraceEntry[] {
  const idx = list.findIndex((e) => e.item.id === entry.item.id);
  if (idx >= 0) {
    const next = list.slice();
    next[idx] = entry;
    return next;
  }
  const next = [entry, ...list];
  if (next.length > 1 && next[1]!.item.ts > entry.item.ts) {
    next.sort((a, b) => b.item.ts - a.item.ts);
  }
  return next.length > cap ? next.slice(0, cap) : next;
}

function matchesTraceScope(
  scope: AgentTraceScope,
  target: Pick<AgentTraceScope, "kind" | "id">,
): boolean {
  return scope.kind === target.kind && (scope.kind === "anna" || scope.id === target.id);
}

/**
 * Resolves the active live step (`toolName` of a running tool, else `null` for thinking) strictly
 * scoped to the current turn (`turnId`).
 * - While optimistic streaming (`isStreaming && !turnId`), NEVER fall back to historical `auditLive`
 *   entries from previous turns.
 * - When `turnId` is known, ONLY match entries whose `item.turnId === turnId` (never untagged entries).
 * - For sub-agents with no `runningTurn` / `isStreaming` yet, only surface an active `running` trace
 *   whose `turnId` is present and not already marked ended.
 */
export function selectLiveStepForTurn(params: {
  entries: readonly AuditTraceEntry[];
  target: Pick<AgentTraceScope, "kind" | "id"> | null;
  turnId: string;
  isStreaming: boolean;
  hasRunningTurn: boolean;
  endedTurnIds?: ReadonlySet<string>;
  turnSummaries?: Readonly<Record<string, AgentTurnSummary>>;
}): { toolName: string | null } | null {
  const { entries, target, turnId, isStreaming, hasRunningTurn, endedTurnIds, turnSummaries } = params;
  if (!target) return null;
  const isTurnTerminated = (tid: string): boolean => {
    if (!tid) return false;
    if (endedTurnIds?.has(tid)) return true;
    const summary = turnSummaries?.[tid];
    return Boolean(summary && !isAgentTurnActivelyRunning(summary));
  };
  if (!hasRunningTurn && !isStreaming) {
    if (target.kind === "subagent") {
      const isLiveEntry = (e: AuditTraceEntry) =>
        matchesTraceScope(e.scope, target) &&
        e.item.status === "running" &&
        Boolean(e.item.turnId) &&
        !isTurnTerminated(e.item.turnId);
      const liveTool = entries.find((e) => e.item.kind === "tool" && isLiveEntry(e));
      if (liveTool) {
        return { toolName: liveTool.item.toolName || liveTool.item.title };
      }
      const liveAny = entries.find(isLiveEntry);
      if (liveAny) {
        return { toolName: null };
      }
    }
    return null;
  }
  if (!turnId) {
    return { toolName: null };
  }
  if (isTurnTerminated(turnId)) {
    return null;
  }
  const tool = entries.find(
    (e) =>
      e.item.turnId === turnId &&
      matchesTraceScope(e.scope, target) &&
      e.item.kind === "tool" &&
      e.item.status === "running",
  );
  return { toolName: tool ? tool.item.toolName || tool.item.title : null };
}

const LIVE_TOOL_LABEL_MAX_CHARS = 96;

function truncateSingleLine(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/**
 * Formats a compact single-line label for the inline streaming tool ticker, preserving
 * parameter summaries from `title` (e.g. `Read: ChatView.tsx`, `Shell: bun test`) or `args`
 * when available, while falling back cleanly to `toolName`.
 */
export function formatLiveToolLabel(toolName: string, title?: string, args?: string): string {
  const cleanTool = (toolName || "").replace(/\s+/g, " ").trim();
  const cleanTitle = (title || "").replace(/\s+/g, " ").trim();
  if (cleanTitle && cleanTitle !== cleanTool && cleanTitle.toLowerCase() !== "tool") {
    return truncateSingleLine(cleanTitle, LIVE_TOOL_LABEL_MAX_CHARS);
  }
  const base = cleanTool || cleanTitle || "tool";
  const cleanArgs = (args || "").replace(/\s+/g, " ").trim();
  if (cleanArgs && cleanArgs !== "{}" && cleanArgs !== "[]") {
    return truncateSingleLine(`${base} · ${cleanArgs}`, LIVE_TOOL_LABEL_MAX_CHARS);
  }
  return truncateSingleLine(base, LIVE_TOOL_LABEL_MAX_CHARS);
}

/**
 * Resolves the live tool-call list rendered beside/under the chat streaming spinner, strictly
 * isolated to the current turn (`turnId`).
 * - While optimistic streaming (`isStreaming && !turnId`), returns `[]` so prior turns' tool calls
 *   NEVER leak under a newly started spinner.
 * - When `turnId` is known, ONLY includes tool entries with `e.item.turnId === turnId`.
 */
export function selectLiveToolsForTurn(params: {
  entries: readonly AuditTraceEntry[];
  target: Pick<AgentTraceScope, "kind" | "id"> | null;
  turnId: string;
  isStreaming: boolean;
  hasRunningTurn: boolean;
  endedTurnIds?: ReadonlySet<string>;
  turnSummaries?: Readonly<Record<string, AgentTurnSummary>>;
}): LiveToolStep[] {
  const { entries, target, turnId, isStreaming, hasRunningTurn, endedTurnIds, turnSummaries } = params;
  if (!target) return [];
  const isTurnTerminated = (tid: string): boolean => {
    if (!tid) return false;
    if (endedTurnIds?.has(tid)) return true;
    const summary = turnSummaries?.[tid];
    return Boolean(summary && !isAgentTurnActivelyRunning(summary));
  };
  let matched: AuditTraceEntry[];
  if (!hasRunningTurn && !isStreaming) {
    if (target.kind !== "subagent") return [];
    const runningSteps = entries.filter(
      (e) =>
        matchesTraceScope(e.scope, target) &&
        e.item.kind === "tool" &&
        e.item.status === "running" &&
        Boolean(e.item.turnId) &&
        !isTurnTerminated(e.item.turnId),
    );
    if (runningSteps.length === 0) return [];
    const fallbackTurnId = runningSteps[0]!.item.turnId;
    matched = entries.filter(
      (e) =>
        e.item.turnId === fallbackTurnId &&
        matchesTraceScope(e.scope, target) &&
        e.item.kind === "tool",
    );
  } else {
    if (!turnId || isTurnTerminated(turnId)) return [];
    matched = entries.filter(
      (e) =>
        e.item.turnId === turnId &&
        matchesTraceScope(e.scope, target) &&
        e.item.kind === "tool",
    );
  }
  const byId = new Map<string, LiveToolStep>();
  for (let i = matched.length - 1; i >= 0; i -= 1) {
    const e = matched[i]!;
    const toolName = (e.item.toolName || e.item.title || "tool").trim();
    byId.set(e.item.id, {
      id: e.item.id,
      toolName,
      label: formatLiveToolLabel(toolName, e.item.title, e.item.args),
      status: e.item.status === "error" ? "error" : e.item.status === "ok" ? "ok" : "running",
      durationMs: e.item.durationMs,
      detail: e.item.detail,
      args: e.item.args,
      result: e.item.result,
      ts: e.item.ts,
    });
  }
  return Array.from(byId.values()).sort((a, b) => a.ts - b.ts);
}

/**
 * Transitions stale `running` entries in `auditLive` to a terminal status (`ok` | `error`) when a
 * turn ends, on reconnect/snapshot hydrate, or when reconciling against authoritative `runningTurns`.
 */
export function finalizeRunningAuditTraces(
  list: AuditTraceEntry[],
  shouldFinalize: (entry: AuditTraceEntry) => boolean,
  finalStatus: "ok" | "error" = "ok",
): AuditTraceEntry[] {
  let changed = false;
  const next = list.map((e) => {
    if (e.item.status !== "running" || !shouldFinalize(e)) return e;
    changed = true;
    return { ...e, item: { ...e.item, status: finalStatus } };
  });
  return changed ? next : list;
}

const IDE_SCHEMES: Record<IdeId, string> = {
  vscode: "vscode",
  cursor: "cursor",
  zed: "zed",
  rustrover: "rustrover",
};

export const USAGE_STALE_AFTER_MS = 5 * 60_000;
export const USAGE_POLL_INTERVAL_MS = 15 * 60_000;
export const USAGE_RETRY_BASE_MS = 30_000;
export const USAGE_RETRY_MAX_MS = 15 * 60_000;

/** Returns true when a CLI usage snapshot carries concrete quota bars or percentage metrics. */
export function hasConcreteLocalUsage(u: LocalProviderUsage | undefined): boolean {
  if (!u || u.available === false || u.source === "disabled") return false;
  return (u.buckets?.length ?? 0) > 0 || u.fiveHourPct !== null || u.weeklyPct !== null;
}

/** Exponential backoff for failed local CLI quota probes: 30s, 60s, 2m, 4m, 8m, capped at 15m. */
export function computeUsageRetryDelayMs(consecutiveFailures: number): number {
  if (!Number.isFinite(consecutiveFailures) || consecutiveFailures <= 0) return 0;
  return Math.min(USAGE_RETRY_MAX_MS, USAGE_RETRY_BASE_MS * 2 ** (Math.floor(consecutiveFailures) - 1));
}

/** Returns true when no concrete local usage is cached or the last successful fetch is stale (>= 5m). */
export function isLocalUsageStaleOrMissing(params: {
  usage: Partial<Record<CliDriverId, LocalProviderUsage>>;
  lastSuccessAt: number | null;
  now?: number;
  staleAfterMs?: number;
}): boolean {
  const { usage, lastSuccessAt, now = Date.now(), staleAfterMs = USAGE_STALE_AFTER_MS } = params;
  const hasAnyConcrete = Object.values(usage).some((entry) => hasConcreteLocalUsage(entry));
  if (!hasAnyConcrete || lastSuccessAt === null) return true;
  return now - lastSuccessAt >= staleAfterMs;
}

const BOOT_STAGE_RANK: Record<BootStageKey, number> = {
  "boot.stage.connecting": 1,
  "boot.stage.offline": 2,
  "boot.stage.handshake": 3,
  "boot.stage.history": 4,
  "boot.stage.providers": 5,
  "boot.stage.ready": 6,
};

export interface BootProgressUpdate {
  percent: number;
  stageKey: BootStageKey;
  detail?: string;
  error?: string | null;
  ready?: boolean;
  bypassed?: boolean;
  /** Explicit user-initiated Retry may transition `offline` -> `connecting` without regressing percent. */
  allowStageReset?: boolean;
}

/**
 * Pure monotonic state transition for cold-start BootSplash progress.
 * Guarantees `percent` never moves backward within a boot session and prevents background
 * auto-reconnect loops from flickering `14% offline` back to `12% connecting` (Step 1 double-run).
 * Returns `null` when the transition is regressive or an exact no-op.
 */
export function resolveMonotonicBootProgress(
  prev: BootProgress,
  next: BootProgressUpdate,
): BootProgress | null {
  if (prev.ready) return null;
  const clampedPct = Math.max(0, Math.min(100, Math.round(next.percent)));
  if (next.ready) {
    return {
      ready: true,
      percent: 100,
      stageKey: "boot.stage.ready",
      ...(next.detail !== undefined ? { detail: next.detail } : {}),
      error: next.error ?? null,
      ...(next.bypassed ? { bypassed: true } : {}),
    };
  }
  const prevRank = BOOT_STAGE_RANK[prev.stageKey] ?? 0;
  const nextRank = BOOT_STAGE_RANK[next.stageKey] ?? 0;
  const monotonicPct = Math.max(prev.percent, clampedPct);

  if (!next.allowStageReset && next.stageKey !== "boot.stage.offline" && nextRank < prevRank) {
    return null;
  }

  const nextDetail = next.detail;
  const nextError = next.error ?? null;
  if (
    prev.stageKey === next.stageKey &&
    prev.percent === monotonicPct &&
    prev.detail === nextDetail &&
    prev.error === nextError &&
    Boolean(prev.bypassed) === Boolean(next.bypassed)
  ) {
    return null;
  }

  return {
    ready: false,
    percent: monotonicPct,
    stageKey: next.stageKey,
    ...(nextDetail !== undefined ? { detail: nextDetail } : {}),
    error: nextError,
    ...(next.bypassed ? { bypassed: true } : {}),
  };
}

/** Background periodic quota polling only runs while connected in live mode with a visible window. */
/** Number of recent messages retained in memory for non-active project/worker sessions. */
export const INACTIVE_WORKER_MESSAGE_RETAIN = 25;
/** Number of recent messages retained in memory for archived/merged worker sessions. */
export const ARCHIVED_WORKER_MESSAGE_RETAIN = 0;
/**
 * C-050 · Resident window of ANNA's own conversation (`globalState.messages`): once the user is
 * away from it (a Worker session in front) or it outgrows twice the window, the oldest persisted
 * messages beyond the latest 120 leave memory; scrolling up pages them back in via `chat.history`
 * (the `anna` cursor), exactly as inactive Worker sessions do.
 */
export const ANNA_RESIDENT_MESSAGE_WINDOW = 120;

/**
 * Safely trims the oldest persisted messages (those backed by a daemon `seqId`) from an inactive
 * conversation while preserving the latest `retainCount` messages and any unsynced optimistic items.
 * When `retainCount` is 0, all persisted messages are evicted so archived sessions keep zero JS heap.
 * Switching back seamlessly fetches older history via `chat.history` using `oldestKeptSeqId`.
 */
export function trimPersistedMessageList(
  messages: ChatMessage[],
  retainCount: number,
): { messages: ChatMessage[]; trimmedCount: number; oldestKeptSeqId: number | null } {
  const safeRetain = Math.max(0, Math.floor(retainCount));
  if (messages.length <= safeRetain) {
    return {
      messages,
      trimmedCount: 0,
      oldestKeptSeqId: minSeqIdOfMessages(messages),
    };
  }
  const splitIdx = messages.length - safeRetain;
  const preservedHead: ChatMessage[] = [];
  let trimmedCount = 0;
  for (let i = 0; i < splitIdx; i += 1) {
    const m = messages[i]!;
    if (typeof m.seqId === "number" && Number.isFinite(m.seqId) && m.seqId > 0) {
      trimmedCount += 1;
    } else {
      preservedHead.push(m);
    }
  }
  if (trimmedCount === 0) {
    return {
      messages,
      trimmedCount: 0,
      oldestKeptSeqId: minSeqIdOfMessages(messages),
    };
  }
  const kept =
    safeRetain === 0
      ? preservedHead
      : preservedHead.length > 0
        ? [...preservedHead, ...messages.slice(splitIdx)]
        : messages.slice(splitIdx);
  return {
    messages: kept,
    trimmedCount,
    oldestKeptSeqId: minSeqIdOfMessages(kept),
  };
}

export function shouldRunBackgroundUsagePoll(params: {
  connected: boolean;
  demoMode: boolean;
  windowVisible: boolean;
}): boolean {
  return !params.demoMode && params.connected && params.windowVisible;
}

/**
 * Merges a freshly fetched CLI usage entry onto the cached entry:
 * - Explicit `disabled` status updates immediately.
 * - Transient unavailable / partial-empty responses NEVER wipe out previously cached quota bars.
 */
export function mergeLocalUsageEntry(
  prev: LocalProviderUsage | undefined,
  incoming: LocalProviderUsage,
): LocalProviderUsage | undefined {
  if (incoming.source === "disabled") return incoming;
  if (incoming.available !== false) {
    if (hasConcreteLocalUsage(incoming) || !hasConcreteLocalUsage(prev)) {
      return incoming;
    }
    // Preserve previous concrete bars if a refresh returned an empty shell.
    return prev;
  }
  // Transient failure / unavailable: preserve last successful cached usage instead of deleting it.
  if (prev && prev.available !== false && prev.source !== "disabled") {
    return prev;
  }
  return prev;
}

export function buildRpcAttachments(attachments?: ChatAttachment[]) {
  if (!attachments || attachments.length === 0) return undefined;
  return attachments.map((a) => {
    const cleanPreview = sanitizeAttachmentPreviewUrl(a.previewUrl);
    // Never duplicate an inline `data:` URL in both `dataUrl` and `previewUrl` (doubles WS payload!),
    // and drop inline `data:` previewUrl once the attachment has a disk `path`.
    const previewUrl =
      cleanPreview && cleanPreview.startsWith("data:") && (a.dataUrl || a.path)
        ? undefined
        : cleanPreview;
    return {
      id: a.id,
      name: a.name,
      kind: a.kind,
      mimeType: a.mimeType,
      sizeBytes: a.sizeBytes,
      path: a.path,
      dataUrl: a.path ? undefined : a.dataUrl,
      previewUrl,
      textPreview: a.textPreview,
    };
  });
}

export function formatWsSendError(err: unknown, locale: Locale = "zh"): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (
    /WS_PAYLOAD_TOO_LARGE/i.test(raw) ||
    /WebSocket message exceeds/i.test(raw)
  ) {
    return t(locale, "composer.attachWsTooLarge", { limit: "7 MB" });
  }
  return raw;
}

function deriveHttpUrlFromWsUrl(wsUrl: string): string | null {
  try {
    const trimmed = wsUrl.trim();
    if (!trimmed) return null;
    const httpLike = trimmed.replace(/^wss:/i, "https:").replace(/^ws:/i, "http:");
    const parsed = new URL(httpLike);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

export function createAnnaClient(config: AnnaClientConfig = {}): AnnaClient {
  let currentDisplayWsUrl = config.wsUrl ?? DEFAULT_WS_URL;
  let currentHttpUrl: string | null = config.wsUrl ? deriveHttpUrlFromWsUrl(config.wsUrl) : null;
  let currentAuthToken: string | null = config.token ?? null;
  let runtimeInfo: DaemonRuntimeInfo | null = null;
  let lastConnectError: string | null = null;
  const connectTimeoutMs = config.connectTimeoutMs ?? 4000;
  let socket: WebSocket | null = null;
  let connectGen = 0;
  let seq = 1;
  const pendingRpc = new Map<
    number,
    {
      resolve: (val: unknown) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  function rejectAllPending(reason: string) {
    for (const [id, entry] of pendingRpc) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      pendingRpc.delete(id);
    }
  }

  function retireSocket(ws: WebSocket) {
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    try {
      ws.close();
    } catch {
      // ignore
    }
  }

  function sendRpcImpl(method: string, params: Record<string, unknown>): boolean {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      socket.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: seq++,
          method,
          params,
        }),
      );
      return true;
    } catch {
      return false;
    }
  }

  function sendBinaryImpl(bytes: Uint8Array): boolean {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      socket.send(bytes);
      return true;
    } catch {
      return false;
    }
  }

  function callRpcImpl<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 8000,
  ): Promise<T> {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`Daemon not connected for RPC: ${method}`));
    }
    const id = seq++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRpc.delete(id);
        reject(new Error(`RPC timeout (${timeoutMs}ms): ${method}`));
      }, timeoutMs);
      pendingRpc.set(id, {
        resolve: (v) => resolve(v as T),
        reject,
        timer,
      });
      try {
        const serialized = JSON.stringify({
          jsonrpc: "2.0",
          id,
          method,
          params,
        });
        if (estimateUtf8Bytes(serialized) > MAX_WS_RPC_PAYLOAD_BYTES) {
          throw new Error(
            `WS_PAYLOAD_TOO_LARGE: WebSocket payload exceeds ${Math.round(MAX_WS_RPC_PAYLOAD_BYTES / (1024 * 1024))} MiB`,
          );
        }
        socket!.send(serialized);
      } catch (err) {
        clearTimeout(timer);
        pendingRpc.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  return {
    get wsUrl() {
      return currentDisplayWsUrl;
    },

    getRuntimeInfo() {
      return runtimeInfo;
    },

    getLastConnectError() {
      return lastConnectError;
    },

    getHttpConnection() {
      const httpUrl = runtimeInfo?.httpUrl || currentHttpUrl;
      const token = currentAuthToken;
      if (!httpUrl || !token) return null;
      return { httpUrl: httpUrl.replace(/\/+$/, ""), token };
    },

    async uploadAttachment(att: ChatAttachment): Promise<ChatAttachment> {
      if (!att.dataUrl || att.path) return att;
      const httpUrl = (runtimeInfo?.httpUrl || currentHttpUrl)?.replace(/\/+$/, "");
      const token = currentAuthToken;
      if (!httpUrl || !token || typeof fetch !== "function") return att;

      const decoded = decodeBase64DataUrl(att.dataUrl);
      if (!decoded) return att;
      if (decoded.bytes.byteLength > MAX_ATTACHMENT_UPLOAD_BYTES) {
        throw new Error(
          `Attachment "${att.name}" exceeds ${Math.round(MAX_ATTACHMENT_UPLOAD_BYTES / (1024 * 1024))} MiB limit`,
        );
      }

      const query = new URLSearchParams({
        name: att.name || "upload.bin",
        id: att.id || `att-${Date.now()}`,
        mimeType: att.mimeType || decoded.mimeType || "application/octet-stream",
      });
      const uploadUrl = `${httpUrl}/assets/uploads?${query.toString()}`;
      const authHeaders = { Authorization: `Bearer ${token}` };

      let res: Response;
      try {
        res = await fetch(uploadUrl, {
          method: "POST",
          headers: {
            ...authHeaders,
            "Content-Type": "application/octet-stream",
          },
          body: decoded.bytes,
        });
      } catch {
        // Fallback to JSON dataUrl body if runtime fetch rejects binary Uint8Array body.
        res = await fetch(`${httpUrl}/assets/uploads`, {
          method: "POST",
          headers: {
            ...authHeaders,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            id: att.id,
            name: att.name,
            mimeType: att.mimeType || decoded.mimeType,
            dataUrl: att.dataUrl,
          }),
        });
      }

      if (!res.ok) {
        let errText = `Upload failed (HTTP ${res.status})`;
        try {
          const payload = (await res.json()) as { error?: string };
          if (payload?.error) errText = payload.error;
        } catch {
          // ignore
        }
        throw new Error(errText);
      }

      const data = (await res.json()) as {
        ok?: boolean;
        attachment?: {
          name?: string;
          path?: string;
          mimeType?: string;
          sizeBytes?: number;
          previewUrl?: string;
        };
      };
      const saved = data?.attachment;
      if (!saved?.path) return att;
      return {
        ...att,
        name: saved.name || att.name,
        path: saved.path,
        mimeType: saved.mimeType || att.mimeType,
        sizeBytes: typeof saved.sizeBytes === "number" ? saved.sizeBytes : att.sizeBytes,
        previewUrl: saved.previewUrl || att.previewUrl,
        dataUrl: undefined,
      };
    },

    async connect(onStateChange, onServerEvent) {
      // Generation guard: a newer connect()/disconnect() supersedes this attempt, after which it
      // must resolve silently and never emit state for (or mutate) the newer connection.
      const gen = ++connectGen;
      const isCurrent = () => gen === connectGen;
      lastConnectError = null;
      onStateChange("connecting");

      // Retire any previous socket before reconnecting. Its handlers are detached first so its
      // late `onclose` can never null out / reject / flip the state of the *new* connection.
      if (socket) {
        retireSocket(socket);
        socket = null;
        rejectAllPending("Reconnecting");
      }

      let targetAuthUrl = config.wsUrl ?? DEFAULT_WS_URL;
      if (config.wsUrl && config.token) {
        const sep = config.wsUrl.includes("?") ? "&" : "?";
        targetAuthUrl = `${config.wsUrl}${sep}token=${encodeURIComponent(config.token)}`;
        currentDisplayWsUrl = config.wsUrl;
        currentHttpUrl = deriveHttpUrlFromWsUrl(config.wsUrl);
        currentAuthToken = config.token;
      } else if (!config.wsUrl) {
        const discovered = await discoverLocalDaemon();
        if (discovered) {
          targetAuthUrl = discovered.authWsUrl;
          currentDisplayWsUrl = discovered.displayWsUrl;
          runtimeInfo = discovered.info;
          currentHttpUrl = discovered.info?.httpUrl ?? deriveHttpUrlFromWsUrl(discovered.displayWsUrl);
          currentAuthToken = discovered.authToken ?? null;
        } else {
          // DEV / explicit ANNA_HOME strict isolation: NEVER fall back to prod DEFAULT_WS_URL (48219)!
          let strictIsolated = isAnnaDevMode();
          if (!strictIsolated) {
            try {
              strictIsolated = Boolean(process.env?.ANNA_HOME?.trim());
            } catch {
              strictIsolated = false;
            }
          }
          if (strictIsolated) {
            lastConnectError = "daemon.json not found (isolated ANNA_HOME offline)";
            currentDisplayWsUrl = "";
            runtimeInfo = null;
            if (isCurrent()) onStateChange("mock");
            return "mock";
          }
          if (isDesktopAvailable) {
            // Real desktop runtime without daemon.json: dialling bare ws://127.0.0.1:48219/ws without
            // ?token= is guaranteed to fail with HTTP 401. Report offline cleanly so watchdog respawns.
            lastConnectError = "daemon.json not found (annad offline)";
            currentDisplayWsUrl = DEFAULT_WS_URL;
            runtimeInfo = null;
            if (isCurrent()) onStateChange("mock");
            return "mock";
          }
          currentDisplayWsUrl = DEFAULT_WS_URL;
          runtimeInfo = null;
        }
      }
      // Superseded while reading daemon.json (e.g. disposed or manual reconnect): bail out quietly.
      if (!isCurrent()) return "mock";

      return new Promise<DaemonConnectionState>((resolve) => {
        let settled = false;
        const finish = (state: DaemonConnectionState) => {
          if (settled) return;
          settled = true;
          if (isCurrent()) onStateChange(state);
          resolve(state);
        };

        let ws: WebSocket | null = null;
        const timer = setTimeout(() => {
          lastConnectError = "Connection timeout";
          if (ws && socket === ws) {
            socket = null;
            retireSocket(ws);
          }
          finish("mock");
        }, connectTimeoutMs);

        // Single teardown path per socket (onerror is usually followed by onclose).
        let dead = false;
        const markDead = (self: WebSocket, reason: string) => {
          if (dead) return;
          dead = true;
          clearTimeout(timer);
          // Superseded by a newer connect()/disconnect(): never touch the current connection.
          if (socket !== self || !isCurrent()) {
            finish("mock");
            return;
          }
          socket = null;
          rejectAllPending(reason);
          if (!settled) {
            finish("mock");
          } else {
            // Mid-session drop: notify so the store schedules an auto-reconnect.
            onStateChange("mock");
          }
        };

        try {
          const self = new WebSocket(targetAuthUrl);
          self.binaryType = "arraybuffer";
          ws = self;
          socket = self;
          const dispatchBinaryPty = (raw: ArrayBuffer | Uint8Array) => {
            if (socket !== self || !onServerEvent) return;
            try {
              const frame = decodePtyFrame(raw);
              if (
                frame.frameType !== PTY_FRAME_TYPE.STDOUT &&
                frame.frameType !== PTY_FRAME_TYPE.REPLAY
              ) {
                return;
              }
              const text = decodeUtf8(frame.payload);
              onServerEvent({
                type:
                  frame.frameType === PTY_FRAME_TYPE.REPLAY
                    ? "terminal.replay"
                    : "terminal.stdout",
                subAgentId: frame.subAgentId,
                payload: {
                  subAgentId: frame.subAgentId,
                  text,
                },
              });
            } catch {
              // ignore malformed binary PTY frame
            }
          };
          self.onopen = () => {
            if (socket !== self) {
              retireSocket(self);
              return;
            }
            lastConnectError = null;
            clearTimeout(timer);
            finish("connected");
          };
          self.onmessage = (evt) => {
            if (socket !== self) return;
            if (typeof evt.data !== "string") {
              if (evt.data instanceof ArrayBuffer || evt.data instanceof Uint8Array) {
                dispatchBinaryPty(evt.data);
              } else if (ArrayBuffer.isView(evt.data)) {
                dispatchBinaryPty(
                  new Uint8Array(evt.data.buffer, evt.data.byteOffset, evt.data.byteLength),
                );
              } else if (
                evt.data &&
                typeof (evt.data as { arrayBuffer?: () => Promise<ArrayBuffer> }).arrayBuffer ===
                  "function"
              ) {
                void (evt.data as { arrayBuffer: () => Promise<ArrayBuffer> })
                  .arrayBuffer()
                  .then((buf) => dispatchBinaryPty(buf))
                  .catch(() => {});
              }
              return;
            }
            try {
              const msg = JSON.parse(evt.data) as Record<string, unknown>;
              if (typeof msg.id === "number" && pendingRpc.has(msg.id)) {
                const entry = pendingRpc.get(msg.id)!;
                pendingRpc.delete(msg.id);
                clearTimeout(entry.timer);
                if (msg.error && typeof msg.error === "object") {
                  const eObj = msg.error as { message?: string };
                  entry.reject(new Error(eObj.message ?? "JSON-RPC error"));
                } else {
                  entry.resolve(msg.result);
                }
                return;
              }
              if (msg.method === "anna.event" && msg.params && onServerEvent) {
                onServerEvent(msg.params);
                return;
              }
              if (onServerEvent) {
                onServerEvent(msg);
              }
            } catch {
              // ignore malformed JSON
            }
          };
          self.onerror = (evt?: { message?: string }) => {
            const msg =
              evt && typeof evt.message === "string" && evt.message.trim().length > 0
                ? evt.message.trim()
                : "WebSocket error";
            lastConnectError = msg;
            markDead(self, msg);
          };
          self.onclose = (evt?: { reason?: string }) => {
            const msg =
              evt && typeof evt.reason === "string" && evt.reason.trim().length > 0
                ? evt.reason.trim()
                : "WebSocket closed";
            if (!lastConnectError) lastConnectError = msg;
            markDead(self, msg);
          };
        } catch (err) {
          lastConnectError = err instanceof Error ? err.message : String(err);
          clearTimeout(timer);
          socket = null;
          finish("mock");
        }
      });
    },

    disconnect() {
      // Intentional teardown: detach handlers so no "mock" state change (and thus no
      // auto-reconnect) is emitted for a socket we closed on purpose.
      connectGen++;
      const current = socket;
      socket = null;
      rejectAllPending("Disconnected");
      if (current) retireSocket(current);
    },

    sendRpc(method, params) {
      return sendRpcImpl(method, params);
    },

    sendBinary(bytes) {
      return sendBinaryImpl(bytes);
    },

    callRpc(method, params, timeoutMs) {
      return callRpcImpl(method, params, timeoutMs);
    },

    hookList(scope) {
      return sendRpcImpl("hook.list", scope ? { scope } : {});
    },

    hookUpsert(rule) {
      return sendRpcImpl("hook.upsert", { rule });
    },

    hookDelete(hookId) {
      return sendRpcImpl("hook.delete", { hookId });
    },

    hookToggle(hookId, enabled) {
      return sendRpcImpl("hook.toggle", { hookId, enabled });
    },

    hookTest(hookId) {
      return sendRpcImpl("hook.test", { hookId });
    },

    scheduleList() {
      return sendRpcImpl("schedule.list", {});
    },

    scheduleUpsert(task) {
      return sendRpcImpl("schedule.upsert", { task });
    },

    scheduleDelete(scheduleId) {
      return sendRpcImpl("schedule.delete", { scheduleId });
    },

    scheduleToggle(scheduleId, enabled) {
      return sendRpcImpl("schedule.toggle", { scheduleId, enabled });
    },

    scheduleRunNow(scheduleId) {
      return sendRpcImpl("schedule.runNow", { scheduleId });
    },

    cliAccountStatus(cli) {
      return sendRpcImpl("cli.account.status", { cli });
    },

    cliLogin(cli, accountId) {
      return sendRpcImpl("cli.account.login", accountId ? { cli, accountId } : { cli });
    },

    cliLogout(cli) {
      return sendRpcImpl("cli.account.logout", { cli });
    },

    cliSwitchAccount(cli, targetAccountId) {
      return sendRpcImpl("cli.account.switch", { cli, targetAccountId });
    },

    cliAddAccount(cli, slotId, label, email, plan = "Pro") {
      return sendRpcImpl("cli.account.add", { cli, id: slotId, label, email, plan });
    },

    async openInIde(ide, projectPath, relativeFilePath, line) {
      const normalizedRoot = projectPath.replace(/\\/g, "/").replace(/\/+$/, "");
      const normalizedRel = relativeFilePath.replace(/\\/g, "/").replace(/^\/+/, "");
      const suffix = line && line > 0 ? `:${line}` : "";
      const scheme = IDE_SCHEMES[ide] ?? "vscode";
      const isAbsolute = /^[A-Za-z]:\//.test(normalizedRel) || normalizedRel.startsWith("/");
      const full = isAbsolute ? normalizedRel : `${normalizedRoot}/${normalizedRel}`;
      const uri = `${scheme}://file/${full}${suffix}`;
      try {
        const res = await openUrl(uri);
        return res.opened;
      } catch {
        return false;
      }
    },
  };
}

export interface PendingDecisionRef {
  project: Project;
  card: DecisionCard;
}

export interface SpawnAgentParams {
  projectId: string;
  taskTitle: string;
  specText: string;
  allowedPaths: string;
  mode: "single" | "arena";
  /** CLI & model picked at spawn time; omitted → the project bot's own CLI & model. */
  singleModel?: ModelSelection;
  arenaClis: CliDriverId[];
}

export interface CreateProjectAgentParams {
  projectId: string;
  /** Optional custom Agent name/code (omitted or empty = auto-numbered WORKER-N). */
  code?: string;
  /** Optional initial instruction / task description (empty = standby direct-chat Agent). */
  instruction?: string;
  /** Explicit model selection; omitted = inherit project's default CLI & model. */
  modelSelection?: ModelSelection;
  /** Workspace isolation mode ("worktree" | "direct"). */
  isolationMode?: IsolationMode;
  /** Direct-chat mode: bypass ANNA orchestrator and suppress Auto-Wake (defaults to true). */
  bypassOrchestrator?: boolean;
}

/** The project bot's own CLI & model — the default selection for every sub-agent it spawns. */
export function projectBotModelSelection(
  p: Pick<Project, "captainCliId" | "captainModelId" | "captainThinking" | "captainContext" | "captainFast">,
): ModelSelection {
  return {
    cli: p.captainCliId,
    modelId: p.captainModelId,
    thinking: p.captainThinking,
    context: p.captainContext,
    fast: p.captainFast,
  };
}

function bundledImageIdForName(
  name: string,
): "wordmark-dark" | "wordmark-light" | "logo-dark" | "logo-light" | "icon-png" | undefined {
  const base = name.split(/[\\/]/).pop() ?? name;
  const lower = base.toLowerCase();
  if (lower === "anna-wordmark-dark.svg") return "wordmark-dark";
  if (lower === "anna-wordmark-light.svg") return "wordmark-light";
  if (lower === "anna-logo-dark.svg" || lower === "anna-logo.svg") return "logo-dark";
  if (lower === "anna-logo-light.svg") return "logo-light";
  if (lower === "anna-icon.png" || lower === "anna-icon.ico" || lower === "icon.ico") return "icon-png";
  return undefined;
}

function bundledImageAssetForName(name: string): ImageAsset | null {
  const id = bundledImageIdForName(name);
  if (id === "wordmark-dark") return annaWordmarkDark;
  if (id === "wordmark-light") return annaWordmarkLight;
  if (id === "logo-dark") return annaLogoDark;
  if (id === "logo-light") return annaLogoLight;
  if (id === "icon-png") return annaIconPng;
  return null;
}

function tintSvgCurrentColorToDataUrl(svgXml: string, fgColor: string): string {
  const normalized = svgXml.includes("currentColor")
    ? svgXml.replace(/currentColor/g, fgColor)
    : svgXml;
  const bytes = new TextEncoder().encode(normalized);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:image/svg+xml;base64,${btoa(bin)}`;
}

export interface LiveAssistantMessageEvent {
  message: ChatMessage;
  channel: "anna" | "sub_agent";
  projectId?: string;
  subAgentId?: string;
}

export interface CreateAnnaStoreOptions {
  client?: AnnaClient;
  demoMode?: boolean;
  /** Pure-frontend zero-daemon Showcase mode (`ANNA_SHOWCASE=1`); uses in-memory `ShowcaseMockTransport`. */
  showcaseMode?: boolean;
  /** Optional cap (ms) for Stage 4 CLI provider & quota sync during initial boot (default BOOT_PROVIDERS_MAX_WAIT_MS). */
  bootProvidersMaxWaitMs?: number;
  /** Optional daemon respawn callback override (primarily for deterministic unit tests). */
  ensureDaemonRunning?: () => Promise<boolean> | boolean;
  /** Optional override for `annad.lock` active check (tests); defaults to reading local `annad.lock`. */
  hasActiveDaemonLock?: () => Promise<boolean> | boolean;
  /** Optional daemon health probe override (returns true if daemon is alive). */
  probeDaemonHealth?: () => Promise<boolean>;
  /** Minimum cooldown (ms) between respawn attempts (default DAEMON_RESPAWN_COOLDOWN_MS = 5000). */
  respawnCooldownMs?: number;
  /** Consecutive failed reconnects before auto-respawn triggers (default DAEMON_RESPAWN_FAILURE_THRESHOLD = 2). */
  respawnFailureThreshold?: number;
  /** Optional reconnect base delay (ms) for deterministic testing (default 1500). */
  reconnectBaseDelayMs?: number;
  /** Optional delayed retry interval (ms) after an initial `cli.usage` failure (default LOCAL_USAGE_RETRY_DELAY_MS = 30000). */
  usageRetryDelayMs?: number;
  /** Optional clock override (ms) for deterministic cooldown testing. */
  now?: () => number;
  /** Optional max wait (ms) for hot-restarted daemon readiness (default 15000). */
  hotRestartWaitMs?: number;
  /** Optional poll interval (ms) during hot-restart handoff (default 200). */
  hotRestartPollMs?: number;
  /** Optional deterministic hook awaiting the hot-restarted daemon instance in unit tests. */
  waitForHotRestartReady?: (previousPid: number) => Promise<boolean>;
}

export interface ProjectPinState {
  pinned: boolean;
  pinnedAt: number | null;
}

/**
 * Resolves effective `{ pinned, pinnedAt }` for a server `ProjectDTO`:
 * - When the backend explicitly supplies `pinned` or `pinnedAt`, the backend is authoritative.
 * - When an older daemon DTO omits both fields, falls back to locally persisted `fallbackPinnedAt`
 *   or previous in-memory state so pins survive reloads cleanly.
 */
export function resolveProjectPinFields(
  raw: Record<string, unknown>,
  fallbackPinnedAt?: number | null,
  prev?: Pick<Project, "pinned" | "pinnedAt">,
): ProjectPinState {
  const hasPinnedProp = Object.prototype.hasOwnProperty.call(raw, "pinned") && raw.pinned !== undefined;
  const hasPinnedAtProp = Object.prototype.hasOwnProperty.call(raw, "pinnedAt") && raw.pinnedAt !== undefined;
  if (hasPinnedProp || hasPinnedAtProp) {
    const rawAt =
      typeof raw.pinnedAt === "number" && Number.isFinite(raw.pinnedAt) && raw.pinnedAt > 0
        ? raw.pinnedAt
        : null;
    const pinned = hasPinnedProp ? Boolean(raw.pinned) : rawAt !== null;
    if (!pinned) {
      return { pinned: false, pinnedAt: null };
    }
    const fallbackAt =
      typeof fallbackPinnedAt === "number" && Number.isFinite(fallbackPinnedAt) && fallbackPinnedAt > 0
        ? fallbackPinnedAt
        : typeof prev?.pinnedAt === "number" && Number.isFinite(prev.pinnedAt) && prev.pinnedAt > 0
          ? prev.pinnedAt
          : Date.now();
    return {
      pinned: true,
      pinnedAt: rawAt ?? fallbackAt,
    };
  }
  if (typeof fallbackPinnedAt === "number" && Number.isFinite(fallbackPinnedAt) && fallbackPinnedAt > 0) {
    return { pinned: true, pinnedAt: fallbackPinnedAt };
  }
  if (prev?.pinned) {
    return { pinned: true, pinnedAt: prev.pinnedAt ?? null };
  }
  return { pinned: false, pinnedAt: null };
}

export const CARD_SUMMARY_MAX_CHARS = 100;

/**
 * Normalizes a human-readable card summary string: removes Markdown syntax & extra newlines,
 * collapses whitespace, and strictly caps length at `maxChars` (default 100, using 99 + `…`).
 */
export function sanitizeConciseSummary(
  raw: unknown,
  maxChars = CARD_SUMMARY_MAX_CHARS,
): string | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, " ")
    .split(/\r?\n/)
    .map((line) =>
      line
        .trim()
        .replace(/^(?:[-*+]\s+\[[ xX✓]\]\s+|#{1,6}\s+|[-*+>]\s+|\d+[.)]\s+)+/, "")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/__([^_]+)__/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .trim(),
    )
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return undefined;
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxChars - 1))}…`;
}

/**
 * Sanitizes an untrusted server `SubAgentDTO.checklist` array into valid `TaskChecklistItem[]`.
 * Tolerates missing/malformed entries and legacy daemons that omit `checklist` altogether.
 */
export function sanitizeTaskChecklist(raw: unknown): TaskChecklistItem[] {
  if (!Array.isArray(raw)) return [];
  const out: TaskChecklistItem[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const rawTitle = typeof obj.title === "string" ? obj.title.trim() : "";
    if (!rawTitle) continue;
    const rawId = typeof obj.id === "string" && obj.id.trim().length > 0 ? obj.id.trim() : `chk-${i + 1}`;
    if (seenIds.has(rawId)) continue;
    seenIds.add(rawId);
    const rawStatus = typeof obj.status === "string" ? obj.status.trim().toLowerCase() : "pending";
    const status: TaskChecklistStatus =
      rawStatus === "running" || rawStatus === "in_progress"
        ? "running"
        : rawStatus === "review" || rawStatus === "ready_for_review"
          ? "review"
          : rawStatus === "done" || rawStatus === "ok" || rawStatus === "completed" || rawStatus === "merged"
            ? "done"
            : "pending";
    const updatedAt =
      typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) && obj.updatedAt >= 0
        ? obj.updatedAt
        : 0;
    const summary = sanitizeConciseSummary(obj.summary, CARD_SUMMARY_MAX_CHARS);
    const feedback = sanitizeConciseSummary(obj.feedback, CARD_SUMMARY_MAX_CHARS);
    const archived = obj.archived === true ? true : undefined;
    const archivedAt =
      typeof obj.archivedAt === "number" && Number.isFinite(obj.archivedAt) && obj.archivedAt > 0
        ? obj.archivedAt
        : undefined;
    out.push({
      id: rawId,
      title: rawTitle,
      ...(summary ? { summary } : {}),
      ...(feedback ? { feedback } : {}),
      status,
      updatedAt,
      ...(archived || archivedAt ? { archived: true, ...(archivedAt ? { archivedAt } : {}) } : {}),
    });
  }
  return out;
}

export function createAnnaStore(
  clientOrOptions?: AnnaClient | CreateAnnaStoreOptions,
) {
  const isClientArg =
    clientOrOptions && typeof (clientOrOptions as AnnaClient).connect === "function";
  const storeOpts = isClientArg ? undefined : (clientOrOptions as CreateAnnaStoreOptions | undefined);
  const isDemoMode = isClientArg ? false : Boolean(storeOpts?.demoMode);
  const isShowcaseMode = isClientArg
    ? false
    : Boolean(storeOpts?.showcaseMode ?? (!isDemoMode && isAnnaShowcaseMode()));
  const client: AnnaClient = isClientArg
    ? (clientOrOptions as AnnaClient)
    : (storeOpts?.client ?? (isShowcaseMode ? createShowcaseMockTransport() : createAnnaClient()));
  const bootProvidersMaxWaitMs = isClientArg
    ? BOOT_PROVIDERS_MAX_WAIT_MS
    : (storeOpts?.bootProvidersMaxWaitMs ?? BOOT_PROVIDERS_MAX_WAIT_MS);
  const baseReconnectDelayMs = Math.max(10, storeOpts?.reconnectBaseDelayMs ?? 1500);
  const usageRetryDelayMs = Math.max(
    0,
    storeOpts?.usageRetryDelayMs ?? LOCAL_USAGE_RETRY_DELAY_MS,
  );
  const respawnFailureThreshold = Math.max(
    1,
    storeOpts?.respawnFailureThreshold ?? DAEMON_RESPAWN_FAILURE_THRESHOLD,
  );
  const hasCustomRespawn = Boolean(storeOpts?.ensureDaemonRunning);

  const connectionState = signal<DaemonConnectionState>("connecting");
  // `.annaplugin` package management bridge (`~/.anna/plugins/<id>/`, inspect/install/uninstall/association).
  const pluginPackages: PluginPackageBridge = isDemoMode || isShowcaseMode
    ? createMockPluginPackageBridge()
    : createDaemonPluginPackageBridge({
        callRpc: (method, params, timeoutMs) => client.callRpc(method, params, timeoutMs),
        connected: () => connectionState() === "connected",
      });
  const daemonInfo = signal<DaemonRuntimeInfo | null>(null);
  const daemonStatus = signal<DaemonDiagnosticStatus | null>(null);
  const daemonRefreshing = signal(false);
  const daemonRestarting = signal(false);
  const daemonResumingWorkers = signal(false);
  const daemonFeedback = signal<DaemonStatusFeedback | null>(null);
  const lastSeqId = signal<number>(0);
  /** `instanceId` of the daemon boot we last synced with; a restarted daemon must send a full snapshot. */
  let lastDaemonInstanceId: string | undefined;
  const breakerActive = signal(false);
  const featureFlags = signal<AnnaFeatureFlags>(resolveAnnaFeatureFlags());
  const modelCooldowns = signal<ModelCooldownEntryDTO[]>([]);
  const memoryV2Nodes = signal<MemoryNodeDTO[]>(
    isDemoMode ? (getDemoFixtures()?.createInitialDemoMemoryV2Nodes?.() ?? []) : [],
  );
  const memoryV2Loaded = signal<boolean>(isDemoMode);
  const memoryV2Loading = signal<boolean>(false);
  const memoryV2LastConsolidate = signal<MemoryConsolidateResultDTO | null>(null);
  let lastMemoryV2FetchAt = 0;
  const preloadedLocale = isDemoMode || isShowcaseMode ? null : readCachedBootLocale();
  const initialLocale: Locale = isDemoMode ? "zh" : (preloadedLocale ?? DEFAULT_LOCALE);
  const locale = signal<Locale>(initialLocale);
  let localeTouchedLocally = false;
  setGlobalI18nLocale(initialLocale);

  // Real startup progress state machine (immediately ready in demoMode; real 5-stage async pipeline otherwise)
  let bootCompleted = isDemoMode;
  const bootProgress = signal<BootProgress>(
    isDemoMode
      ? { ready: true, percent: 100, stageKey: "boot.stage.ready", error: null }
      : { ready: false, percent: 8, stageKey: "boot.stage.connecting", error: null },
  );

  function updateBootProgress(next: BootProgressUpdate) {
    if (bootCompleted) return;
    const resolved = resolveMonotonicBootProgress(untracked(bootProgress), next);
    if (!resolved) return;
    if (resolved.ready) {
      bootCompleted = true;
    }
    bootProgress.set(resolved);
  }

  function dismissBootSplash() {
    if (bootCompleted) return;
    updateBootProgress({
      ready: true,
      percent: 100,
      stageKey: "boot.stage.ready",
      detail: undefined,
      error: null,
      bypassed: true,
    });
  }

  if (!isShowcaseMode && !isDemoMode && !isBootThemePrefsHydrated()) {
    void Storage.getItem("anna.locale")
      .then((saved) => {
        if (localeTouchedLocally) return;
        if (saved === "zh" || saved === "en") {
          locale.set(saved);
          setGlobalI18nLocale(saved);
          syncBootLocale(saved);
        }
      })
      .catch(() => {});
  }

  const CLOSE_WINDOW_ACTION_STORAGE_KEY = "anna.window.closeAction";
  if (!isShowcaseMode) {
    void Storage.getItem(CLOSE_WINDOW_ACTION_STORAGE_KEY)
      .then((saved) => {
        if (saved === "minimize_to_tray" || saved === "close_directly") {
          if (settings().closeWindowAction !== saved) {
            settings.update((s) => ({ ...s, closeWindowAction: saved }));
          }
        }
      })
      .catch(() => {});
  }

  const CHAT_RAIL_POSITION_STORAGE_KEY = "anna.layout.chatRailPosition";
  if (!isShowcaseMode) {
    void Storage.getItem(CHAT_RAIL_POSITION_STORAGE_KEY)
      .then((saved) => {
        if (saved === "left" || saved === "right") {
          if (settings().chatRailPosition !== saved) {
            settings.update((s) => ({ ...s, chatRailPosition: saved }));
          }
        }
      })
      .catch(() => {});
  }

  // Native tunable Matte Grain texture overlay preferences (local persistence)
  const matteGrain = signal<MatteGrainConfig>(
    isDemoMode || isShowcaseMode
      ? { ...DEFAULT_MATTE_GRAIN_CONFIG }
      : readCachedMatteGrainConfig(),
  );
  let matteGrainTouchedLocally = false;
  if (!isDemoMode && !isShowcaseMode) {
    void hydrateMatteGrainConfig()
      .then((hydrated) => {
        if (matteGrainTouchedLocally) return;
        matteGrain.set(hydrated);
      })
      .catch(() => {});
  }

  function setMatteGrain(patch: Partial<MatteGrainConfig>) {
    matteGrainTouchedLocally = true;
    const next = normalizeMatteGrainConfig({
      ...untracked(matteGrain),
      ...patch,
    });
    matteGrain.set(next);
    if (!isDemoMode && !isShowcaseMode) {
      persistMatteGrainConfig(next);
    }
  }

  // Optional Scene Backdrop layer (default strictly OFF; Home/Chat independent image + adaptive scrim)
  const sceneBackdrop = signal<SceneBackdropConfig>(
    isDemoMode || isShowcaseMode
      ? { ...DEFAULT_SCENE_BACKDROP_CONFIG }
      : readCachedSceneBackdropConfig(),
  );
  let sceneBackdropTouchedLocally = false;
  if (!isDemoMode && !isShowcaseMode) {
    void hydrateSceneBackdropConfig()
      .then((hydrated) => {
        if (sceneBackdropTouchedLocally) return;
        sceneBackdrop.set(hydrated);
      })
      .catch(() => {});
  }

  function setSceneBackdrop(patch: Partial<SceneBackdropConfig>) {
    sceneBackdropTouchedLocally = true;
    const next = normalizeSceneBackdropConfig({
      ...untracked(sceneBackdrop),
      ...patch,
    });
    sceneBackdrop.set(next);
    if (!isDemoMode && !isShowcaseMode) {
      persistSceneBackdropConfig(next);
    }
  }

  function setLocale(next: Locale) {
    if (next !== "zh" && next !== "en") return;
    localeTouchedLocally = true;
    locale.set(next);
    setGlobalI18nLocale(next);
    persistBootLocale(next);
    client.sendRpc("settings.update", { locale: next });
  }

  let themeModeTouchedLocally = false;
  function syncThemeMode(next: ThemeMode) {
    themeModeTouchedLocally = true;
    client.sendRpc("system.setTheme", { theme: next });
  }

  function toggleLocale(): Locale {
    const next: Locale = locale() === "zh" ? "en" : "zh";
    setLocale(next);
    return next;
  }

  const talkLevel = signal<TalkLevel>("global");
  const activeProjectId = signal<string>(isDemoMode ? "proj-app-core" : "");
  /** Optional `projectId` filter for RightPane Worker Board / Briefing (`null` = all projects). */
  const briefingProjectFilter = signal<string | null>(null);
  const centerTab = signal<CenterTab>("chat");
  const terminalMode = signal<TerminalMode>("structured");
  // Per-conversation streaming state, keyed by canonical conversationKey ("anna" | "project:<id>"
  // | "subagent:<id>" | "group:<id>" | "meeting:<id>"). Prevents cross-window bleed & premature clear.
  const streamingByConv = signal<Record<string, ConversationStreamState>>({});

  function setConvStreaming(key: string | null, next: ConversationStreamState | null) {
    if (!key) return;
    streamingByConv.update((cur) => {
      if (!next || (!next.isStreaming && !next.text && !next.sender && !next.turnId)) {
        if (!(key in cur)) return cur;
        const copy = { ...cur };
        delete copy[key];
        return copy;
      }
      return { ...cur, [key]: next };
    });
  }

  function updateConvStreaming(
    key: string | null,
    updater: (prev: ConversationStreamState) => ConversationStreamState,
  ) {
    if (!key) return;
    streamingByConv.update((cur) => {
      const prev = cur[key] ?? EMPTY_STREAM_STATE;
      const next = updater(prev);
      if (!next.isStreaming && !next.text && !next.sender && !next.turnId) {
        if (!(key in cur)) return cur;
        const copy = { ...cur };
        delete copy[key];
        return copy;
      }
      return { ...cur, [key]: next };
    });
  }

  function clearConvStreaming(key: string | null) {
    setConvStreaming(key, null);
  }

  function normalizeConvKey(key: string | null): string | null {
    if (!key) return null;
    if (key === "anna:global") return "anna";
    if (key.startsWith("sub_agent:")) return `subagent:${key.slice("sub_agent:".length)}`;
    return key;
  }

  function isConversationStreaming(key: string | null): boolean {
    const normalized = normalizeConvKey(key);
    if (!normalized) return false;
    const runningTurn =
      auditStats().runningTurns.find(
        (t) =>
          resolveScopeConversationKey(t.scope) === normalized &&
          isAgentTurnActivelyRunning(t) &&
          !countedTurnEnds.has(t.turnId),
      ) ?? null;
    return shouldPlayConversationRunningAnimation({
      streamState: streamingByConv()[normalized],
      runningTurn,
      endedTurnIds: countedTurnEnds,
      turnSummaries: auditTurnSummaries(),
    });
  }

  function isSubAgentActive(
    agent: Pick<SubAgent, "id" | "status" | "discarded" | "archived" | "merged" | "archivedAt">,
  ): boolean {
    if (
      agent.discarded ||
      agent.archived ||
      agent.archivedAt != null ||
      agent.merged ||
      agent.status === "ok" ||
      agent.status === "discarded"
    ) {
      return false;
    }
    return agent.status === "running" || isConversationStreaming(`subagent:${agent.id}`);
  }

  // Running-turn message queue (snapshot `chatQueues` + journaled `chat.queueUpdated`), keyed by
  // conversationKey ("anna:global" | "project:<id>" | "subagent:<id>"); empty queues are dropped.
  const chatQueues = signal<Record<string, ChatQueueItem[]>>({});
  // ANNA console composer bound to a project bot (`>` direct mail / briefing 追问) and the
  // local-only receipt of the last routed send. UI state only: never persisted, never in ANNA's history.
  const annaRouteTarget = signal<AnnaRouteTarget | null>(null);
  const annaRouteReceipt = signal<AnnaRouteReceipt | null>(null);
  // Local-only receipt when a message sent from a Worker window is routed to its Project Captain (S4).
  const workerRouteReceipt = signal<WorkerRouteReceipt | null>(null);
  // Borderless fullscreen image lightbox state.
  const lightboxImage = signal<ImageLightboxItem | null>(null);
  const lightboxGallery = signal<ImageLightboxItem[]>([]);
  const lightboxIndex = signal<number>(-1);
  // Turn summaries (`chat.activity`) by turnId, for the audit ledger's per-turn cache detail.
  const auditTurnSummaries = signal<Record<string, AgentTurnSummary>>({});

  // Agent execution trace (thinking / tool steps) + Settings → Audit telemetry.
  // Live steps arrive as `chat.trace` (upsert by item.id), turn lifecycle as `chat.activity`;
  // history pages come from `audit.list`. Demo mode seeds samples from mockData only.
  const demoFixtures = isDemoMode ? getDemoFixtures() : null;
  const auditLive = signal<AuditTraceEntry[]>(
    isDemoMode && demoFixtures ? demoFixtures.createInitialAuditEntries() : [],
  );
  /** P1 #4: O(1) `turnId -> AuditTraceEntry[]` index derived from `auditLive` (avoids O(N) scans). */
  const auditLiveByTurnId = computed<Map<string, AuditTraceEntry[]>>(() => {
    const map = new Map<string, AuditTraceEntry[]>();
    for (const entry of auditLive()) {
      const tid = entry.item.turnId;
      if (!tid) continue;
      let bucket = map.get(tid);
      if (!bucket) {
        bucket = [];
        map.set(tid, bucket);
      }
      bucket.push(entry);
    }
    return map;
  });
  const auditHistory = signal<AuditTraceEntry[]>([]);
  const auditHasMore = signal(false);
  const auditLoading = signal(false);
  // Demo only: the finished turns the demo token / cache stats are aggregated from (a demo turn
  // ending appends to it). The real app takes every usage number from the daemon's `audit.stats`.
  const demoFinishedTurns: AgentTurnSummary[] =
    isDemoMode && demoFixtures
      ? demoFixtures.createDemoFinishedTurns().map((t, idx) => {
          if (t.modelId) return t;
          const modelId =
            t.cli === "claude"
              ? idx % 2 === 0
                ? "claude-opus-4-6"
                : "claude-sonnet-4-6"
              : t.cli === "codex"
                ? "gpt-5.4"
                : t.cli === "antigravity"
                  ? "gemini-4-neon"
                  : "opencode-default";
          return { ...t, modelId };
        })
      : [];
  const auditStats = signal<AuditStats>(
    isDemoMode && demoFixtures
      ? demoFixtures.createInitialAuditStats(demoFinishedTurns)
      : { runningTurns: [], totalTurns: 0, totalToolCalls: 0, lastTurnDurationMs: null },
  );
  const auditStatsFilter = signal<AuditStatsFilter>({ ...DEFAULT_AUDIT_STATS_FILTER });
  const filteredAuditStats = signal<AuditStats>(
    isDemoMode
      ? buildAuditStatsFromTurns(demoFinishedTurns, DEFAULT_AUDIT_STATS_FILTER)
      : { runningTurns: [], totalTurns: 0, totalToolCalls: 0, lastTurnDurationMs: null },
  );
  const auditStatsLoading = signal(false);
  let filteredAuditStatsSeq = 0;
  const auditScopeFilter = signal<AuditScopeFilter>("all");
  const auditKindFilter = signal<AuditKindFilter>("all");
  // The daemon persists a turn row at its start (counted in `totalTurns`) and its tool calls at
  // its end: count each live start / end exactly once on top of the last `audit.stats` snapshot.
  const seenTurnStarts = new Set<string>();
  const countedTurnEnds = new Set<string>();

  // Collapsible Right Pane (OPEN on launch on ANNA的简报 / Overview — never dumps code!).
  // The TopBar briefing button toggles / collapses it with directional slide motion.
  const rightPaneOpen = signal(true);
  const rightView = signal<RightPaneViewState>({ kind: "overview" });
  /** Optional historical commit SHA when inspecting a sealed Briefing V2 card's merged diff (BUG-4). */
  const diffCommitSha = signal<string | null>(null);
  const fileTreeOpen = computed(() => rightPaneOpen() && rightView().kind === "files");
  const calendarOpen = computed(() => rightPaneOpen() && rightView().kind === "calendar");
  const auditOpen = computed(() => rightPaneOpen() && rightView().kind === "audit");
  const sideChatOpen = computed(() => rightPaneOpen() && rightView().kind === "side_chat");
  const sideChatFocusSeq = signal(0);
  let lastNonSideRightView: RightPaneViewState = { kind: "overview" };
  let lastNonSideRightPaneOpen = true;
  const scratchpadEventListeners = new Set<(event: ScratchpadIncomingEvent) => void>();
  const liveAssistantMessageListeners = new Set<(event: LiveAssistantMessageEvent) => void>();
  // Single source of truth for Settings routing: which sub-tab is shown.
  const settingsTab = signal<SettingsTabId>("providers");
  const projectSettingsModalId = signal<string | null>(null);

  // Remote Control, Relay & Cross-Machine Peers (REMOTE) state
  const createDefaultRemoteConfig = (): RemoteHostConfigDTO =>
    isDemoMode && demoFixtures?.createDemoRemoteConfig
      ? demoFixtures.createDemoRemoteConfig()
      : {
          hostId: "",
          hostName: "ANNA Host",
          hostPubKey: "",
          e2eeEnabled: true,
          lanEnabled: true,
          lanPort: 48219,
          lanUrls: [],
          relayEnabled: false,
          relayUrl: "",
          relayUrls: [],
          preferredRelayUrl: null,
          activeRelayUrl: null,
          relaySecretConfigured: false,
          relayStatus: "disabled",
          relayError: null,
          pairedDevicesCount: 0,
          mobileUrl: null,
        };

  const remoteConfig = signal<RemoteHostConfigDTO>(createDefaultRemoteConfig());
  const remoteDevices = signal<PairedDeviceDTO[]>(
    isDemoMode && demoFixtures?.createDemoPairedDevices
      ? demoFixtures.createDemoPairedDevices()
      : [],
  );
  const remotePeers = signal<RemotePeerDTO[]>(
    isDemoMode && demoFixtures?.createDemoRemotePeers
      ? demoFixtures.createDemoRemotePeers()
      : [],
  );
  const remotePeerSnapshots = signal<Record<string, RemotePeerSnapshotDTO>>({});
  const remotePeerOverviews = signal<Record<string, RemotePeerOverviewDTO>>({});
  const remotePeerMainChats = signal<Record<string, RemotePeerMainChatDTO>>({});
  const remotePeerMainChatStreams = signal<
    Record<string, { turnId: string; senderName: string; text: string }>
  >({});
  const remotePeerBriefings = signal<RemotePeerBriefingDTO[]>([]);
  const remotePeerBriefingLoading = signal(false);
  const remotePeerBriefingError = signal<string | null>(null);
  const activeRemotePeerCenterId = signal<string | null>(null);
  let remoteBriefingRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  const projectPlans = signal<Record<string, ProjectPlanState>>({});
  const remoteActivePairing = signal<PairingPayloadDTO | null>(null);
  const remoteLoading = signal(false);
  const remoteError = signal<string | null>(null);

  // ---- FastSH Windows Worker MCP state ----
  const detectIsWindows = (): boolean => {
    try {
      const p = os.platform();
      return p === "windows" || p === "win32";
    } catch {
      return true;
    }
  };

  const createDefaultFastshStatus = (): FastshStatus => {
    const supported = detectIsWindows();
    const defaults = FASTSH_PRESETS[DEFAULT_FASTSH_PRESET];
    return {
      supported,
      enabled: false,
      installed: false,
      source: "none",
      binaryPath: null,
      version: null,
      latestVersion: null,
      updateAvailable: false,
      updateLabel: null,
      checkedAt: null,
      checkError: null,
      managedPath: "C:\\Users\\demo\\.anna\\bin\\fastsh.exe",
      customBinaryPath: null,
      preset: DEFAULT_FASTSH_PRESET,
      fenceToWorktree: defaults.fenceToWorktree,
      maxOutputBytes: defaults.maxOutputBytes,
      disableCache: defaults.disableCache,
      noBuiltin: defaults.noBuiltin,
      fallbackEncoding: defaults.fallbackEncoding,
      extraArgs: [...defaults.extraArgs],
      configHash: "fastsh000000",
      pendingRunningWorkers: 0,
      reloadedIdleWorkers: 0,
      lastError: null,
    };
  };

  const fastshStatus = signal<FastshStatus>(createDefaultFastshStatus());
  const fastshLoading = signal(false);
  const fastshCheckingUpdate = signal(false);
  const fastshInstalling = signal(false);
  const fastshUpdating = signal(false);
  const fastshDoctorLoading = signal(false);
  const fastshDoctorResult = signal<FastshDoctorResult | null>(null);
  const fastshReloading = signal(false);
  const fastshLastReloadResult = signal<FastshReloadIdleWorkersResult | null>(null);
  const fastshError = signal<string | null>(null);

  const createDefaultCargoToolStatus = (): CargoToolStatus => {
    const isWin = detectIsWindows();
    const managedDir = isWin
      ? "C:\\Users\\demo\\.anna\\tools\\huacnlee-cargo"
      : "~/.anna/tools/huacnlee-cargo";
    return {
      supported: true,
      enabled: false,
      installed: false,
      cargoHomeDir: null,
      effectiveTargetsDir: isWin ? "C:\\Users\\demo\\.cargo\\targets" : "~/.cargo/targets",
      resolvedTargetsDir: null,
      binaryPath: null,
      managedDir,
      managedPath: isWin ? `${managedDir}\\cargo.exe` : `${managedDir}/cargo`,
      version: null,
      rawVersionOutput: null,
      latestVersion: null,
      releaseUrl: null,
      repoUrl: HUACNLEE_CARGO_REPO_URL,
      updateAvailable: false,
      updateLabel: null,
      checkedAt: null,
      checkError: null,
      installing: false,
      installProgress: null,
      lastError: null,
    };
  };

  const cargoToolStatus = signal<CargoToolStatus>(createDefaultCargoToolStatus());
  const cargoToolLoading = signal(false);
  const cargoToolCheckingUpdate = signal(false);
  const cargoToolInstalling = signal(false);
  const cargoToolUpdating = signal(false);
  const cargoToolError = signal<string | null>(null);

  const createDemoCustomTools = (): CustomToolEntryDTO[] => {
    const manifest: CustomToolManifestDTO = {
      id: "uv-python",
      name: "uv",
      description: "Fast Python package & virtualenv manager with mirror presets",
      homepage: "https://docs.astral.sh/uv/",
      enabled: true,
      detectCmd: "uv --version",
      versionRegex: "uv\\s+([0-9]+\\.[0-9]+\\.[0-9]+)",
      fields: [
        {
          key: "mirror",
          label: "PyPI Mirror",
          type: "select",
          defaultValue: "official",
          options: [
            {
              value: "official",
              label: "Official PyPI",
              description: "Use default pypi.org index",
              env: { UV_INDEX_URL: "" },
            },
            {
              value: "tuna",
              label: "TUNA Mirror",
              description: "Tsinghua PyPI mirror for faster downloads in CN",
              env: { UV_INDEX_URL: "https://pypi.tuna.tsinghua.edu.cn/simple" },
            },
          ],
        },
        {
          key: "offline",
          label: "Offline Cache Mode",
          type: "toggle",
          defaultValue: false,
        },
        {
          key: "cacheDir",
          label: "Cache Directory",
          type: "text",
          defaultValue: "",
          placeholder: "Optional UV_CACHE_DIR path",
        },
      ],
      values: {
        mirror: "official",
        offline: false,
        cacheDir: "",
      },
      env: {
        UV_OFFLINE: "{{offline}}",
        UV_CACHE_DIR: "{{cacheDir}}",
      },
      applyCmd: "uv --version",
      agentHint: "Prefer `uv run` and `uv pip` for Python dependency management",
    };
    return [
      {
        manifest,
        status: {
          id: manifest.id,
          installed: true,
          version: "0.6.14",
          resolvedEnv: resolveCustomToolEnv(manifest),
          lastCheckedAt: Date.now(),
        },
      },
    ];
  };

  const customTools = signal<CustomToolEntryDTO[]>(isDemoMode ? createDemoCustomTools() : []);
  const customToolsDir = signal<string>(
    isDemoMode
      ? detectIsWindows()
        ? "C:\\Users\\demo\\.anna\\tools"
        : "~/.anna/tools"
      : "",
  );
  const customToolsLoading = signal(false);
  const customToolsDetectingId = signal<string | null>(null);
  const customToolsError = signal<string | null>(null);

  const hasFastshUpdateAvailable = computed(() => {
    const st = fastshStatus();
    return (
      st.supported &&
      st.installed &&
      (Boolean(st.updateAvailable) || isFastshVersionNewer(st.version, st.latestVersion))
    );
  });

  const hasCargoToolUpdateAvailable = computed(() => {
    const st = cargoToolStatus();
    return (
      st.supported &&
      st.installed &&
      (Boolean(st.updateAvailable) || isCargoToolVersionNewer(st.version, st.latestVersion))
    );
  });

  const hasToolsUpdateAvailable = computed(
    () => hasFastshUpdateAvailable() || hasCargoToolUpdateAvailable(),
  );

  // External MCP Server Registry
  const mcpServers = signal<ExternalMcpServerDTO[]>(
    isDemoMode && demoFixtures?.createInitialDemoMcpServers
      ? demoFixtures.createInitialDemoMcpServers()
      : [],
  );
  const mcpLoading = signal(false);
  const mcpError = signal<string | null>(null);

  // Skills Manager Catalog (30s SWR + transient `skills.catalogUpdated`)
  const skillsCatalog = signal<SkillCatalogSnapshotDTO | null>(null);
  const skillsCatalogLoading = signal(false);
  const skillsCatalogError = signal<string | null>(null);
  const skillsReloading = signal(false);

  // Global Role Profiles & Groups (Unified Tier 1 orchestration & execution sandbox templates)
  const initialDefaultRoleGroups = (): RoleGroupDTO[] => {
    const now = Date.now();
    return DEFAULT_ROLE_GROUP_SEEDS.map((g) => ({
      id: g.id,
      name: g.name,
      sortOrder: g.sortOrder,
      builtin: g.builtin,
      createdAt: now,
      updatedAt: now,
    }));
  };
  const initialDefaultRoleProfiles = (): RoleProfileDTO[] => {
    const now = Date.now();
    return DEFAULT_ROLE_PROFILE_SEEDS.map((s) => ({
      id: s.id,
      code: s.code,
      name: s.name,
      description: s.description,
      groupId: s.groupId,
      groupIds: [...s.groupIds],
      isolationMode: s.isolationMode,
      primaryModel: { ...s.primaryModel },
      fallbackModel: s.fallbackModel ? { ...s.fallbackModel } : null,
      rolePrompt: s.rolePrompt,
      skills: [...s.skills],
      toolPolicy: normalizeBotToolPolicy(s.toolPolicy),
      bypassOrchestrator: s.bypassOrchestrator === true,
      builtin: s.builtin,
      createdAt: now,
      updatedAt: now,
    }));
  };
  const roleGroups = signal<RoleGroupDTO[]>(initialDefaultRoleGroups());
  const roleProfiles = signal<RoleProfileDTO[]>(initialDefaultRoleProfiles());
  const roleProfilesLoading = signal(false);
  const roleProfilesError = signal<string | null>(null);

  // Persisted local project pin map fallback (server `pinned` / `pinnedAt` takes precedence when present)
  const PROJECT_PINS_KEY = "anna.projects.pinnedMap.v1";
  const pinnedProjectsFallback = new Map<string, number>();
  const serverAuthoritativePinIds = new Set<string>();

  const readLocalStoragePinMap = (): Record<string, number> => {
    try {
      const ls = (globalThis as unknown as { localStorage?: { getItem?: (k: string) => string | null } }).localStorage;
      const raw = ls?.getItem?.(PROJECT_PINS_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const out: Record<string, number> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === "number" && Number.isFinite(v) && v > 0) out[k] = v;
      }
      return out;
    } catch {
      return {};
    }
  };

  const persistProjectPinMap = () => {
    const obj: Record<string, number> = {};
    for (const [k, v] of pinnedProjectsFallback.entries()) {
      obj[k] = v;
    }
    const serialized = JSON.stringify(obj);
    void Storage.setItem(PROJECT_PINS_KEY, serialized).catch(() => {});
    try {
      const ls = (globalThis as unknown as { localStorage?: { setItem?: (k: string, v: string) => void } }).localStorage;
      ls?.setItem?.(PROJECT_PINS_KEY, serialized);
    } catch {
      // ignore storage errors in non-DOM runtimes
    }
  };

  for (const [pid, ts] of Object.entries(readLocalStoragePinMap())) {
    pinnedProjectsFallback.set(pid, ts);
  }

  void Storage.getItem(PROJECT_PINS_KEY)
    .then((raw) => {
      if (!raw) return;
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      let changed = false;
      for (const [pid, ts] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof ts === "number" && Number.isFinite(ts) && ts > 0 && !serverAuthoritativePinIds.has(pid)) {
          if (!pinnedProjectsFallback.has(pid)) {
            pinnedProjectsFallback.set(pid, ts);
            changed = true;
          }
        }
      }
      if (changed) {
        projects.update((list) =>
          list.map((p) => {
            if (serverAuthoritativePinIds.has(p.id) || p.pinned) return p;
            const fbAt = pinnedProjectsFallback.get(p.id);
            return fbAt ? { ...p, pinned: true, pinnedAt: fbAt } : p;
          }),
        );
      }
    })
    .catch(() => {});

  // Persisted local briefing archive set (works across restarts & complements backend `archivedAt`)
  const BRIEFING_ARCHIVED_KEY = "anna.briefing.archivedIds.v1";
  const briefingArchivedIds = signal<string[]>([]);
  void Storage.getItem(BRIEFING_ARCHIVED_KEY)
    .then((raw) => {
      if (!raw) return;
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        const clean = parsed.filter((x): x is string => typeof x === "string" && x.length > 0);
        if (clean.length > 0) {
          briefingArchivedIds.update((prev) => Array.from(new Set([...prev, ...clean])));
        }
      }
    })
    .catch(() => {});

  const pendingChatJump = signal<{ messageId: string; seq: number } | null>(null);
  let chatJumpSeq = 0;
  function jumpToGlobalMessage(messageId: string) {
    const id = messageId.trim();
    if (!id) return;
    selectGlobalAnna();
    centerTab.set("chat");
    chatJumpSeq += 1;
    pendingChatJump.set({ messageId: id, seq: chatJumpSeq });
  }
  function clearPendingChatJump(seq?: number) {
    const cur = pendingChatJump();
    if (!cur) return;
    if (seq === undefined || cur.seq === seq) {
      pendingChatJump.set(null);
    }
  }

  // Persisted sub-agent send mode preference ("direct" vs "routed" to ANNA).
  // Reads synchronously from localStorage when available (SSR/test-safe) and mirrors to nsh Storage.
  const DIRECT_TO_WORKER_KEY = "anna.directToWorker";
  const readLocalStorageDirectToWorker = (): boolean | null => {
    try {
      const ls = (
        globalThis as unknown as {
          localStorage?: { getItem?: (k: string) => string | null };
        }
      ).localStorage;
      const raw = ls?.getItem?.(DIRECT_TO_WORKER_KEY);
      if (raw === "true" || raw === "1") return true;
      if (raw === "false" || raw === "0") return false;
      return null;
    } catch {
      return null;
    }
  };
  const initialDirectToWorker = readLocalStorageDirectToWorker();
  const directToWorkerState = signal<boolean>(initialDirectToWorker ?? false);
  let directToWorkerTouchedLocally = initialDirectToWorker !== null;

  function setDirectToWorker(enabled: boolean) {
    const next = Boolean(enabled);
    directToWorkerTouchedLocally = true;
    directToWorkerState.set(next);
    const serialized = next ? "true" : "false";
    void Storage.setItem(DIRECT_TO_WORKER_KEY, serialized).catch(() => {});
    try {
      const ls = (
        globalThis as unknown as {
          localStorage?: { setItem?: (k: string, v: string) => void };
        }
      ).localStorage;
      ls?.setItem?.(DIRECT_TO_WORKER_KEY, serialized);
    } catch {
      // ignore storage errors in non-DOM runtimes
    }
    if (talkLevel() === "agent") {
      const ag = activeAgent();
      if (ag && ag.id) {
        setSubAgentBypassOrchestrator(ag.id, next);
      }
    }
  }

  void Storage.getItem(DIRECT_TO_WORKER_KEY)
    .then((raw) => {
      if (directToWorkerTouchedLocally) return;
      if (raw === "true" || raw === "1") {
        directToWorkerState.set(true);
      } else if (raw === "false" || raw === "0") {
        directToWorkerState.set(false);
      }
    })
    .catch(() => {});

  // Decoupled Multi-Theme Preferences (Tri-Role Natural Presets × Surface × Accent × Sidebar Rail × Corner Radius)
  const ANNA_AVATAR_KEY = "anna.global.avatarUrl";

  if (isDemoMode || isShowcaseMode) {
    resetThemeCatalog();
  }

  const initialThemePrefs =
    isDemoMode || isShowcaseMode ? DEFAULT_BOOT_THEME_PREFS : readCachedBootThemePrefs();
  const surfaceTheme = signal<SurfaceThemeId>(initialThemePrefs.surfaceTheme);
  const accentTheme = signal<AccentThemeId>(initialThemePrefs.accentTheme);
  const triRolePreset = signal<TriRoleThemePresetId | null>(initialThemePrefs.triRolePreset);
  const triRoleAccentOverride = signal<boolean>(initialThemePrefs.triRoleAccentOverride);
  const sidebarRailStyle = signal<SidebarRailStyle>(initialThemePrefs.sidebarRailStyle);
  const cornerRadius = signal<number>(initialThemePrefs.cornerRadius);
  const cornerStyle = computed<CornerStyle>(() => cornerStyleFromRadius(cornerRadius()));
  const themesReloading = signal<boolean>(false);
  const themeNotice = signal<{ tone: "ok" | "warn"; text: string } | null>(null);
  let themeNoticeTimer: ReturnType<typeof setTimeout> | null = null;
  let triRoleTouchedLocally = false;
  let sidebarRailTouchedLocally = false;
  let surfaceTouchedLocally = false;
  let accentTouchedLocally = false;
  let cornerTouchedLocally = false;
  let daemonThemeHydrated = false;
  setActiveCornerRadius(initialThemePrefs.cornerRadius);

  function showThemeNotice(tone: "ok" | "warn", text: string) {
    if (themeNoticeTimer !== null) {
      clearTimeout(themeNoticeTimer);
      themeNoticeTimer = null;
    }
    themeNotice.set({ tone, text });
    themeNoticeTimer = setTimeout(() => {
      themeNoticeTimer = null;
      themeNotice.set(null);
    }, 3200);
  }

  function applyCornerRadiusLocal(next: number) {
    const clamped = clampCornerRadius(next);
    const derivedStyle = cornerStyleFromRadius(clamped);
    if (cornerRadius() !== clamped) {
      cornerRadius.set(clamped);
    }
    setActiveCornerRadius(clamped);
    settings.update((s) =>
      s.cornerRadius === clamped && s.cornerStyle === derivedStyle
        ? s
        : { ...s, cornerRadius: clamped, cornerStyle: derivedStyle },
    );
    return { clamped, derivedStyle };
  }

  function setTriRolePreset(next: TriRoleThemePresetId | null) {
    const resolved = next === null ? null : isTriRolePresetId(next) ? next : migrateTriRolePresetId(next);
    triRoleTouchedLocally = true;
    markBootThemePresetSynced();
    triRolePreset.set(resolved);
    triRoleAccentOverride.set(false);
    persistBootThemeField(THEME_TRI_ROLE_PRESET_STORAGE_KEY, resolved ?? "none");
    persistBootThemeField(THEME_TRI_ROLE_ACCENT_OVERRIDE_STORAGE_KEY, "false");
    if (resolved !== null) {
      surfaceTouchedLocally = true;
      surfaceTheme.set(resolved);
      persistBootThemeField(THEME_SURFACE_STORAGE_KEY, resolved);
      demoEchoRpc("settings.update", { surfaceTheme: resolved });
      client.sendRpc("settings.update", { surfaceTheme: resolved });
    }
  }

  function clearTriRoleAccentOverride() {
    if (triRolePreset() === null) return;
    triRoleTouchedLocally = true;
    triRoleAccentOverride.set(false);
    persistBootThemeField(THEME_TRI_ROLE_ACCENT_OVERRIDE_STORAGE_KEY, "false");
  }

  function setSidebarRailStyle(next: SidebarRailStyle) {
    if (next !== "dark" && next !== "light") return;
    sidebarRailTouchedLocally = true;
    sidebarRailStyle.set(next);
    persistBootThemeField(THEME_SIDEBAR_RAIL_STORAGE_KEY, next);
  }

  function setSurfaceTheme(next: SurfaceThemeId) {
    const clean = typeof next === "string" ? next.trim().toLowerCase() : "";
    if (!THEME_ID_PATTERN.test(clean)) return;
    if (isTriRolePresetId(clean) || isLegacyThemeId(clean)) {
      setTriRolePreset(migrateTriRolePresetId(clean));
      return;
    }
    triRoleTouchedLocally = true;
    surfaceTouchedLocally = true;
    markBootThemePresetSynced();
    triRolePreset.set(null);
    triRoleAccentOverride.set(false);
    surfaceTheme.set(clean);
    persistBootThemeField(THEME_TRI_ROLE_PRESET_STORAGE_KEY, "none");
    persistBootThemeField(THEME_TRI_ROLE_ACCENT_OVERRIDE_STORAGE_KEY, "false");
    persistBootThemeField(THEME_SURFACE_STORAGE_KEY, clean);
    demoEchoRpc("settings.update", { surfaceTheme: clean });
    client.sendRpc("settings.update", { surfaceTheme: clean });
  }

  function setAccentTheme(next: AccentThemeId) {
    const rawClean = typeof next === "string" ? next.trim().toLowerCase() : "";
    if (!THEME_ID_PATTERN.test(rawClean)) return;
    const clean = LEGACY_ACCENT_ID_MAP[rawClean] ?? rawClean;
    accentTouchedLocally = true;
    accentTheme.set(clean);
    if (triRolePreset() !== null) {
      triRoleTouchedLocally = true;
      triRoleAccentOverride.set(true);
      persistBootThemeField(THEME_TRI_ROLE_ACCENT_OVERRIDE_STORAGE_KEY, "true");
    }
    persistBootThemeField(THEME_ACCENT_STORAGE_KEY, clean);
    demoEchoRpc("settings.update", { accentTheme: clean });
    client.sendRpc("settings.update", { accentTheme: clean });
  }

  function setCornerRadius(next: number) {
    cornerTouchedLocally = true;
    const { clamped, derivedStyle } = applyCornerRadiusLocal(next);
    persistBootThemeField(THEME_CORNER_RADIUS_STORAGE_KEY, String(clamped));
    persistBootThemeField(THEME_CORNER_STYLE_STORAGE_KEY, derivedStyle);
    demoEchoRpc("settings.update", { cornerRadius: clamped, cornerStyle: derivedStyle });
    client.sendRpc("settings.update", { cornerRadius: clamped, cornerStyle: derivedStyle });
  }

  function setCornerStyle(next: CornerStyle) {
    setCornerRadius(next === "rounded" ? CORNER_RADIUS_DEFAULT : 0);
  }

  function applyDaemonThemeCatalog(snap: ThemeCatalogSnapshotDTO) {
    applyThemeCatalog(snap);
    if (!isDemoMode && !isShowcaseMode) {
      persistBootThemeCatalog(snap);
    }
    // Safe fallback when a previously selected external custom theme/accent file was deleted
    // or failed validation on disk: smoothly reconcile active selection back to built-in defaults.
    if (triRolePreset() === null) {
      const currentSurface = surfaceTheme();
      const customStillAvailable = snap.surfaces.some(
        (s) => s.id === currentSurface && s.source === "custom",
      );
      if (!customStillAvailable) {
        triRolePreset.set(DEFAULT_TRI_ROLE_PRESET_ID);
        surfaceTheme.set(DEFAULT_SURFACE_THEME_ID);
        triRoleAccentOverride.set(false);
        if (!isDemoMode && !isShowcaseMode) {
          syncBootThemeField(THEME_TRI_ROLE_PRESET_STORAGE_KEY, DEFAULT_TRI_ROLE_PRESET_ID);
          syncBootThemeField(THEME_SURFACE_STORAGE_KEY, DEFAULT_SURFACE_THEME_ID);
          syncBootThemeField(THEME_TRI_ROLE_ACCENT_OVERRIDE_STORAGE_KEY, "false");
        }
      }
    }
    const currentAccent = accentTheme();
    if (snap.accents.length > 0 && !snap.accents.some((a) => a.id === currentAccent)) {
      accentTheme.set(DEFAULT_ACCENT_THEME_ID);
      if (!isDemoMode && !isShowcaseMode) {
        syncBootThemeField(THEME_ACCENT_STORAGE_KEY, DEFAULT_ACCENT_THEME_ID);
      }
    }
  }

  async function refreshThemeCatalog(): Promise<ThemeCatalogSnapshotDTO | null> {
    if (isDemoMode || connectionState() !== "connected") return null;
    try {
      const snap = await client.callRpc<ThemeCatalogSnapshotDTO>("theme.list", {}, 10_000);
      if (snap && Array.isArray(snap.surfaces)) {
        applyDaemonThemeCatalog(snap);
        return snap;
      }
    } catch {
      // keep built-in defaults if daemon does not yet support theme.list
    }
    return null;
  }

  async function reloadThemes(): Promise<ThemeCatalogSnapshotDTO | null> {
    if (themesReloading()) return null;
    themesReloading.set(true);
    try {
      demoEchoRpc("theme.reload", {});
      if (isDemoMode || connectionState() !== "connected") {
        showThemeNotice("ok", t(locale(), "settings.themesReloadedOk"));
        return null;
      }
      const snap = await client.callRpc<ThemeCatalogSnapshotDTO>("theme.reload", {}, 10_000);
      if (snap && Array.isArray(snap.surfaces)) {
        applyDaemonThemeCatalog(snap);
        if (snap.errors.length > 0) {
          showThemeNotice("warn", t(locale(), "settings.themesReloadedWithErrors", { count: snap.errors.length }));
        } else {
          showThemeNotice("ok", t(locale(), "settings.themesReloadedOk"));
        }
        return snap;
      }
    } catch (err) {
      showThemeNotice("warn", err instanceof Error ? err.message : String(err));
    } finally {
      themesReloading.set(false);
    }
    return null;
  }

  async function openThemesDir(): Promise<ThemeOpenDirResultDTO | null> {
    demoEchoRpc("theme.openDir", {});
    if (isDemoMode || connectionState() !== "connected") {
      return { opened: true, path: themesDir() || "~/.anna/themes" };
    }
    try {
      const res = await client.callRpc<ThemeOpenDirResultDTO>("theme.openDir", {}, 10_000);
      return res ?? null;
    } catch (err) {
      showThemeNotice("warn", err instanceof Error ? err.message : String(err));
      return null;
    }
  }

  // Hydrate persisted theme presets + corner radius (fallback when store mounts without pre-mount preload) + custom ANNA avatar
  if (!isDemoMode && !isShowcaseMode && !isBootThemePrefsHydrated()) {
    void Promise.all([
      Storage.getItem(THEME_TRI_ROLE_PRESET_STORAGE_KEY),
      Storage.getItem(THEME_TRI_ROLE_ACCENT_OVERRIDE_STORAGE_KEY),
      Storage.getItem(THEME_SURFACE_STORAGE_KEY),
    ])
      .then(([savedPreset, savedOverride, savedSurface]) => {
        if (triRoleTouchedLocally || surfaceTouchedLocally || daemonThemeHydrated) return;
        const cleanSurface = typeof savedSurface === "string" ? savedSurface.trim().toLowerCase() : "";
        const isCustomSurf =
          THEME_ID_PATTERN.test(cleanSurface) &&
          !isTriRolePresetId(cleanSurface) &&
          !isLegacyThemeId(cleanSurface);
        const cleanPreset = typeof savedPreset === "string" ? savedPreset.trim().toLowerCase() : "";
        if (cleanPreset === "none") {
          if (isCustomSurf) {
            triRolePreset.set(null);
            surfaceTheme.set(cleanSurface);
            triRoleAccentOverride.set(false);
          } else {
            const migrated = migrateTriRolePresetId(cleanSurface);
            triRolePreset.set(migrated);
            surfaceTheme.set(migrated);
            triRoleAccentOverride.set(false);
          }
        } else if (cleanPreset.length > 0) {
          const migrated = migrateTriRolePresetId(cleanPreset);
          triRolePreset.set(migrated);
          surfaceTheme.set(migrated);
          triRoleAccentOverride.set(savedOverride === "true" || savedOverride === "1");
        } else if (isCustomSurf) {
          triRolePreset.set(null);
          surfaceTheme.set(cleanSurface);
        } else if (cleanSurface.length > 0) {
          const migrated = migrateTriRolePresetId(cleanSurface);
          triRolePreset.set(migrated);
          surfaceTheme.set(migrated);
        }
      })
      .catch(() => {});
    void Storage.getItem(THEME_SIDEBAR_RAIL_STORAGE_KEY)
      .then((saved) => {
        if (sidebarRailTouchedLocally) return;
        if (saved === "dark" || saved === "light") {
          sidebarRailStyle.set(saved);
        }
      })
      .catch(() => {});
    void Storage.getItem(THEME_ACCENT_STORAGE_KEY)
      .then((saved) => {
        if (accentTouchedLocally || daemonThemeHydrated) return;
        const clean = typeof saved === "string" ? saved.trim().toLowerCase() : "";
        if (THEME_ID_PATTERN.test(clean)) {
          accentTheme.set(LEGACY_ACCENT_ID_MAP[clean] ?? clean);
        }
      })
      .catch(() => {});
    void Promise.all([
      Storage.getItem(THEME_CORNER_RADIUS_STORAGE_KEY),
      Storage.getItem(THEME_CORNER_STYLE_STORAGE_KEY),
    ])
      .then(([savedRadius, savedStyle]) => {
        if (cornerTouchedLocally || daemonThemeHydrated) return;
        if (typeof savedRadius === "string" && savedRadius.trim().length > 0) {
          const parsed = parseCornerRadiusInput(savedRadius, CORNER_RADIUS_DEFAULT);
          applyCornerRadiusLocal(parsed);
        } else if (savedStyle === "sharp" || savedStyle === "rounded") {
          const migrated = resolveCornerRadius(undefined, savedStyle);
          applyCornerRadiusLocal(migrated);
        }
      })
      .catch(() => {});
  }
  void Storage.getItem(ANNA_AVATAR_KEY)
    .then((saved) => {
      if (saved && saved.trim().length > 0) {
        globalState.update((g) => ({ ...g, customAvatarUrl: saved }));
      }
    })
    .catch(() => {});

  // Calendar & Agenda state
  const selectedCalendarDate = signal<string>(todayIsoDate());
  const calendarEvents = signal<CalendarEvent[]>(
    isDemoMode && demoFixtures ? demoFixtures.createInitialCalendarEvents() : [],
  );
  const calendarExt = createCalendarExtensions({
    client,
    demo: isDemoMode,
    calendarEvents,
    uid,
  });
  const skills = signal<SkillItem[]>(
    isDemoMode && demoFixtures ? demoFixtures.createInitialSkills() : [],
  );
  const deliverables = signal<DeliverableItem[]>([]);
  const taskCards = signal<TaskCardRecord[]>([]);
  const releases = signal<ReleaseRecord[]>([]);

  function upsertTaskCardInSignal(card: TaskCardRecord) {
    taskCards.update((prev) => {
      const map = new Map<string, TaskCardRecord>();
      for (const c of prev) map.set(c.id, c);
      map.set(card.id, card);
      return Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt || b.seq - a.seq);
    });
  }

  function upsertReleaseInSignal(rel: ReleaseRecord) {
    releases.update((prev) => {
      const map = new Map<string, ReleaseRecord>();
      for (const r of prev) map.set(r.id, r);
      map.set(rel.id, rel);
      return Array.from(map.values()).sort((a, b) => b.seq - a.seq || b.createdAt - a.createdAt);
    });
  }

  async function refreshTaskCards(projectId?: string): Promise<TaskCardRecord[]> {
    if (isDemoMode) return taskCards();
    try {
      const res = await client.callRpc<{ cards?: TaskCardRecord[] }>(
        "taskCard.list",
        projectId ? { projectId } : {},
      );
      if (Array.isArray(res?.cards)) {
        if (projectId) {
          for (const c of res.cards) upsertTaskCardInSignal(c);
        } else {
          taskCards.set(res.cards);
        }
      }
    } catch {
      // ignore offline
    }
    return taskCards();
  }

  async function refreshReleases(projectId?: string): Promise<ReleaseRecord[]> {
    if (isDemoMode) return releases();
    try {
      const res = await client.callRpc<{ releases?: ReleaseRecord[] }>(
        "release.list",
        projectId ? { projectId } : {},
      );
      if (Array.isArray(res?.releases)) {
        if (projectId) {
          for (const r of res.releases) upsertReleaseInSignal(r);
        } else {
          releases.set(res.releases);
        }
      }
    } catch {
      // ignore offline
    }
    return releases();
  }

  async function archiveExemptTaskCard(
    cardId: string,
    reason?: string,
    channels?: string[],
  ): Promise<TaskCardRecord | null> {
    const trimmed = cardId.trim();
    if (!trimmed) return null;
    if (isDemoMode) {
      return getDemoSimulator()?.archiveExemptTaskCard(trimmed) ?? null;
    }
    const res = await client.callRpc<{ card: TaskCardRecord }>("taskCard.archiveExempt", {
      cardId: trimmed,
      ...(reason ? { reason } : {}),
      ...(channels && channels.length > 0 ? { channels } : {}),
    });
    if (res?.card) upsertTaskCardInSignal(res.card);
    return res?.card ?? null;
  }

  async function confirmTaskCardDelivery(
    cardId: string,
    reason?: string,
  ): Promise<TaskCardRecord | null> {
    const trimmed = cardId.trim();
    if (!trimmed) return null;
    if (isDemoMode) {
      return getDemoSimulator()?.confirmTaskCardDelivery(trimmed) ?? null;
    }
    const res = await client.callRpc<{ card: TaskCardRecord; subAgent?: unknown }>(
      "taskCard.confirmDelivery",
      {
        cardId: trimmed,
        ...(reason ? { reason } : {}),
      },
    );
    if (res?.card) upsertTaskCardInSignal(res.card);
    return res?.card ?? null;
  }

  async function createTodoTaskCard(input: {
    projectId: string;
    title: string;
    goalSummary?: string | null;
    specMd?: string | null;
    kind?: TaskCardRecord["kind"];
    checklist?: Array<string | { title: string; summary?: string }>;
    roleId?: string | null;
    workerCode?: string | null;
    isolationMode?: "worktree" | "direct" | null;
    cliDriver?: TaskCardRecord["cliDriver"];
    modelId?: string | null;
    thinking?: TaskCardRecord["thinking"];
    allowedPaths?: string[];
  }): Promise<TaskCardRecord | null> {
    const projectId = input.projectId.trim();
    const title = input.title.trim();
    if (!projectId || !title) return null;
    if (isDemoMode) {
      return getDemoSimulator()?.createTodoTaskCard({ ...input, projectId, title }) ?? null;
    }
    const res = await client.callRpc<{ card: TaskCardRecord }>("taskCard.createTodo", {
      projectId,
      title,
      ...(input.goalSummary !== undefined ? { goalSummary: input.goalSummary } : {}),
      ...(input.specMd !== undefined ? { specMd: input.specMd } : {}),
      ...(input.kind ? { kind: input.kind } : {}),
      ...(input.checklist && input.checklist.length > 0 ? { checklist: input.checklist } : {}),
      ...(input.roleId !== undefined ? { roleId: input.roleId } : {}),
      ...(input.workerCode !== undefined ? { workerCode: input.workerCode } : {}),
      ...(input.isolationMode !== undefined ? { isolationMode: input.isolationMode } : {}),
      ...(input.cliDriver !== undefined ? { cliDriver: input.cliDriver } : {}),
      ...(input.modelId !== undefined ? { modelId: input.modelId } : {}),
      ...(input.thinking !== undefined ? { thinking: input.thinking } : {}),
      ...(input.allowedPaths && input.allowedPaths.length > 0
        ? { allowedPaths: input.allowedPaths }
        : {}),
    });
    if (res?.card) upsertTaskCardInSignal(res.card);
    return res?.card ?? null;
  }

  async function updateTodoTaskCard(input: {
    cardId: string;
    title?: string;
    goalSummary?: string | null;
    specMd?: string | null;
    checklist?: Array<string | { id?: string; title: string; summary?: string }>;
    roleId?: string | null;
    workerCode?: string | null;
    isolationMode?: "worktree" | "direct" | null;
    allowedPaths?: string[] | null;
  }): Promise<TaskCardRecord | null> {
    const cardId = input.cardId.trim();
    if (!cardId) return null;
    if (isDemoMode) {
      return getDemoSimulator()?.updateTodoTaskCard({ ...input, cardId }) ?? null;
    }
    const res = await client.callRpc<{ card: TaskCardRecord }>("taskCard.updateTodo", {
      cardId,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.goalSummary !== undefined ? { goalSummary: input.goalSummary } : {}),
      ...(input.specMd !== undefined ? { specMd: input.specMd } : {}),
      ...(input.checklist !== undefined ? { checklist: input.checklist } : {}),
      ...(input.roleId !== undefined ? { roleId: input.roleId } : {}),
      ...(input.workerCode !== undefined ? { workerCode: input.workerCode } : {}),
      ...(input.isolationMode !== undefined ? { isolationMode: input.isolationMode } : {}),
      ...(input.allowedPaths !== undefined ? { allowedPaths: input.allowedPaths } : {}),
    });
    if (res?.card) upsertTaskCardInSignal(res.card);
    return res?.card ?? null;
  }

  async function discardTodoTaskCard(
    cardId: string,
    reason?: string,
  ): Promise<TaskCardRecord | null> {
    const trimmed = cardId.trim();
    if (!trimmed) return null;
    if (isDemoMode) {
      return getDemoSimulator()?.discardTodoTaskCard(trimmed) ?? null;
    }
    const res = await client.callRpc<{ card: TaskCardRecord }>("taskCard.discardTodo", {
      cardId: trimmed,
      ...(reason ? { reason } : {}),
    });
    if (res?.card) upsertTaskCardInSignal(res.card);
    return res?.card ?? null;
  }

  async function startTodoTaskCard(input: {
    cardId: string;
    roleId?: string;
    workerCode?: string;
    subAgentId?: string;
    isolationMode?: "worktree" | "direct";
    forceNewSlot?: boolean;
  }): Promise<{ card: TaskCardRecord; reusedExistingSlot: boolean } | null> {
    const cardId = input.cardId.trim();
    if (!cardId) return null;
    if (isDemoMode) {
      const res = getDemoSimulator()?.startTodoTaskCard(cardId) ?? null;
      return res ? { card: res.card, reusedExistingSlot: res.reusedExistingSlot } : null;
    }
    const res = await client.callRpc<{
      card: TaskCardRecord;
      subAgent?: unknown;
      reusedExistingSlot: boolean;
    }>("taskCard.startTodo", {
      cardId,
      ...(input.roleId ? { roleId: input.roleId } : {}),
      ...(input.workerCode ? { workerCode: input.workerCode } : {}),
      ...(input.subAgentId ? { subAgentId: input.subAgentId } : {}),
      ...(input.isolationMode ? { isolationMode: input.isolationMode } : {}),
      ...(input.forceNewSlot === true ? { forceNewSlot: true } : {}),
    });
    if (res?.card) upsertTaskCardInSignal(res.card);
    return res ? { card: res.card, reusedExistingSlot: Boolean(res.reusedExistingSlot) } : null;
  }

  async function startTodoTaskCards(input?: {
    cardIds?: string[];
    projectId?: string;
    forceNewSlot?: boolean;
  }): Promise<{
    started: Array<{ card: TaskCardRecord; reusedExistingSlot: boolean }>;
    failed: Array<{ cardId: string; code: string; error: string }>;
    totalRequested: number;
  }> {
    if (isDemoMode) {
      const res = getDemoSimulator()?.startTodoTaskCards(input) ?? {
        started: [],
        failed: [],
        totalRequested: 0,
      };
      return {
        started: res.started.map((s) => ({
          card: s.card,
          reusedExistingSlot: s.reusedExistingSlot,
        })),
        failed: res.failed,
        totalRequested: res.totalRequested,
      };
    }
    const res = await client.callRpc<{
      started: Array<{ card: TaskCardRecord; subAgent?: unknown; reusedExistingSlot: boolean }>;
      failed: Array<{ cardId: string; code: string; error: string }>;
      totalRequested: number;
    }>("taskCard.startTodos", {
      ...(input?.cardIds && input.cardIds.length > 0 ? { cardIds: input.cardIds } : {}),
      ...(input?.projectId ? { projectId: input.projectId } : {}),
      ...(input?.forceNewSlot === true ? { forceNewSlot: true } : {}),
    });
    for (const s of res?.started ?? []) {
      if (s.card) upsertTaskCardInSignal(s.card);
    }
    return {
      started: (res?.started ?? []).map((s) => ({
        card: s.card,
        reusedExistingSlot: Boolean(s.reusedExistingSlot),
      })),
      failed: res?.failed ?? [],
      totalRequested: res?.totalRequested ?? 0,
    };
  }

  async function previewProjectRelease(
    projectId: string,
    channels?: string[],
    profileId?: string,
  ): Promise<ReleasePreviewRecord | null> {
    if (isDemoMode) {
      return getDemoSimulator()?.previewProjectRelease(projectId) ?? null;
    }
    return await client.callRpc<ReleasePreviewRecord>("release.preview", {
      projectId,
      ...(channels && channels.length > 0 ? { channels } : {}),
      ...(profileId ? { profileId } : {}),
    });
  }

  async function confirmProjectRelease(input: {
    projectId: string;
    channels?: string[];
    profileId?: string;
    profileIds?: string[];
    summaryMd?: string;
    packageCmd?: string;
    artifactPaths?: string[];
    skipPrebuiltCheck?: boolean;
  }): Promise<{ release: ReleaseRecord; archivedCardIds: string[]; releases?: ReleaseRecord[] }> {
    if (isDemoMode) {
      const sim = getDemoSimulator();
      if (sim) return sim.confirmProjectRelease(input);
      throw new Error("Demo simulator not registered");
    }
    const res = await client.callRpc<{
      release: ReleaseRecord;
      archivedCardIds: string[];
      releases?: ReleaseRecord[];
    }>(
      "release.confirm",
      input,
      25 * 60_000,
    );
    if (Array.isArray(res?.releases)) {
      for (const rel of res.releases) {
        if (rel) upsertReleaseInSignal(rel);
      }
    }
    if (res?.release) upsertReleaseInSignal(res.release);
    if (res?.release?.status === "released" && Array.isArray(res.archivedCardIds) && res.archivedCardIds.length > 0) {
      const idSet = new Set(res.archivedCardIds);
      const now = res.release.releasedAt ?? Date.now();
      taskCards.update((prev) =>
        prev.map((c) =>
          idSet.has(c.id)
            ? { ...c, status: "released", releaseId: res.release.id, releasedAt: now, archivedAt: now, updatedAt: now }
            : c,
        ),
      );
    }
    return res;
  }

  async function recordProjectRelease(input: {
    projectId: string;
    channelId: string;
    channelName?: string;
    version?: string;
    targetCommit?: string;
    artifactPaths?: string[];
    remoteArtifacts?: Array<{ path: string; sha256: string; sizeBytes: number; host?: string }>;
    summaryMd?: string;
    persistToManifest?: boolean;
  }): Promise<{
    release: ReleaseRecord;
    archivedCardIds: string[];
    channel: unknown;
    project?: Record<string, unknown> | null;
  }> {
    if (isDemoMode) {
      throw new Error("Record release is only available when connected to host daemon");
    }
    const res = await client.callRpc<{
      release: ReleaseRecord;
      archivedCardIds: string[];
      channel: unknown;
      project?: Record<string, unknown> | null;
    }>("release.record", input, 60_000);
    if (res?.release) upsertReleaseInSignal(res.release);
    if (res?.project) {
      projects.update((prev) =>
        prev.map((p, idx) =>
          p.id === input.projectId ? mapServerProject(res.project!, idx, p) : p,
        ),
      );
    }
    if (res?.release?.status === "released" && Array.isArray(res.archivedCardIds) && res.archivedCardIds.length > 0) {
      const idSet = new Set(res.archivedCardIds);
      const now = res.release.releasedAt ?? Date.now();
      taskCards.update((prev) =>
        prev.map((c) =>
          idSet.has(c.id)
            ? { ...c, status: "released", releaseId: res.release.id, releasedAt: now, archivedAt: now, updatedAt: now }
            : c,
        ),
      );
    }
    return res;
  }

  async function applySniffedReleaseChannels(projectId: string): Promise<{
    created: boolean;
    existed: boolean;
    manifestPath: string;
    channels: NonNullable<Project["releaseProfiles"]>;
    seededWatermarks: number;
  }> {
    if (isDemoMode) {
      return { created: false, existed: false, manifestPath: "", channels: [], seededWatermarks: 0 };
    }
    const res = await client.callRpc<{
      created: boolean;
      existed: boolean;
      manifestPath: string;
      channels: NonNullable<Project["releaseProfiles"]>;
      seededWatermarks: number;
      project?: Record<string, unknown>;
    }>("release.applySniff", { projectId }, 15_000);
    if (res?.project) {
      projects.update((prev) =>
        prev.map((p, idx) =>
          p.id === projectId ? mapServerProject(res.project!, idx, p) : p,
        ),
      );
    }
    return {
      created: Boolean(res?.created),
      existed: Boolean(res?.existed),
      manifestPath: res?.manifestPath ?? "",
      channels: Array.isArray(res?.channels) ? sanitizeReleaseProfiles(res.channels) : [],
      seededWatermarks: typeof res?.seededWatermarks === "number" ? res.seededWatermarks : 0,
    };
  }

  async function detectProjectReleaseProfiles(projectId: string): Promise<{
    created: boolean;
    existed: boolean;
    manifestPath: string;
    profiles: NonNullable<Project["releaseProfiles"]>;
  }> {
    if (isDemoMode) {
      const sim = getDemoSimulator();
      const simRes = sim?.detectProjectReleaseProfiles?.(projectId);
      return {
        created: Boolean(simRes?.created),
        existed: Boolean(simRes?.existed),
        manifestPath: simRes?.manifestPath ?? ".anna/releases.json",
        profiles: simRes?.profiles ?? [],
      };
    }
    const res = await client.callRpc<{
      created: boolean;
      existed: boolean;
      manifestPath: string;
      profiles: NonNullable<Project["releaseProfiles"]>;
      project?: Record<string, unknown>;
    }>("release.detectProfiles", { projectId }, 15_000);
    if (res?.project) {
      projects.update((prev) =>
        prev.map((p, idx) =>
          p.id === projectId ? mapServerProject(res.project!, idx, p) : p,
        ),
      );
    }
    return {
      created: Boolean(res?.created),
      existed: Boolean(res?.existed),
      manifestPath: res?.manifestPath ?? "",
      profiles: Array.isArray(res?.profiles) ? sanitizeReleaseProfiles(res.profiles) : [],
    };
  }

  async function archiveProjectRelease(releaseId: string): Promise<ReleaseRecord | null> {
    if (isDemoMode) {
      return getDemoSimulator()?.archiveProjectRelease(releaseId) ?? null;
    }
    const res = await client.callRpc<{ release: ReleaseRecord }>("release.archive", { releaseId });
    if (res?.release) {
      upsertReleaseInSignal(res.release);
      return res.release;
    }
    return null;
  }

  async function skipReleaseChannel(input: {
    projectId: string;
    channelId: string;
    reason?: string;
  }): Promise<{
    channelId: string;
    skippedCommit: string | null;
    exemptedCardIds: string[];
  }> {
    if (isDemoMode) {
      const sim = getDemoSimulator();
      if (sim) return sim.skipReleaseChannel(input);
      return { channelId: input.channelId, skippedCommit: null, exemptedCardIds: [] };
    }
    const res = await client.callRpc<{
      channelId: string;
      skippedCommit: string | null;
      exemptedCardIds: string[];
      channel: unknown;
      project?: Record<string, unknown> | null;
    }>("release.skipChannel", input, 15_000);
    if (res?.project) {
      projects.update((prev) =>
        prev.map((p, idx) =>
          p.id === input.projectId ? mapServerProject(res.project!, idx, p) : p,
        ),
      );
    }
    return {
      channelId: res?.channelId ?? input.channelId,
      skippedCommit: res?.skippedCommit ?? null,
      exemptedCardIds: Array.isArray(res?.exemptedCardIds) ? res.exemptedCardIds : [],
    };
  }

  const rawSettings = signal<AnnaSettings>(
    isDemoMode && demoFixtures ? demoFixtures.createInitialSettings() : createCleanSettings(),
  );
  const pluginProviderCatalog = createPluginProviderCatalogSource({
    providers: () => rawSettings().providers,
    favoriteModels: () => rawSettings().favoriteModels,
  });
  let lastProvidersRef = rawSettings().providers;
  let lastFavoritesRef = rawSettings().favoriteModels;
  const syncPluginProvidersIfChanged = () => {
    const cur = rawSettings();
    if (cur.providers !== lastProvidersRef || cur.favoriteModels !== lastFavoritesRef) {
      lastProvidersRef = cur.providers;
      lastFavoritesRef = cur.favoriteModels;
      pluginProviderCatalog.notifyIfChanged();
    }
  };
  const settings = Object.assign(() => rawSettings(), {
    set(next: AnnaSettings) {
      rawSettings.set(next);
      syncPluginProvidersIfChanged();
    },
    update(fn: (prev: AnnaSettings) => AnnaSettings) {
      rawSettings.update(fn);
      syncPluginProvidersIfChanged();
    },
  }) as typeof rawSettings;
  // Right-pane plugin agent channel (isolated `plugin.agent.*` sessions + live enabled CLI provider catalog).
  const pluginAgents: PluginAgentBridge = isDemoMode || isShowcaseMode
    ? createDemoPluginAgentBridge({ providerCatalog: pluginProviderCatalog })
    : createDaemonPluginAgentBridge({
        callRpc: (method, params, timeoutMs) => client.callRpc(method, params, timeoutMs),
        connected: () => connectionState() === "connected",
        providerCatalog: pluginProviderCatalog,
      });
  setGlobalUiAnimationsEnabled(settings().uiAnimationsEnabled !== false);
  const botGroups = signal<BotGroup[]>(createInitialBotGroups());
  const globalState = signal<GlobalOrchestratorState>(
    isDemoMode && demoFixtures
      ? demoFixtures.createInitialGlobalState()
      : createCleanGlobalState(),
  );
  const projects = signal<Project[]>(
    isDemoMode && demoFixtures ? demoFixtures.createInitialProjects() : [],
  );

  // Safe local offline usage snapshots (populated in demoMode; empty in clean real mode until real local stats arrive)
  const localUsage = signal<Partial<Record<CliDriverId, LocalProviderUsage>>>(
    isDemoMode
      ? {
          claude: {
            fiveHourPct: 28,
            fiveHourSummary: "142k tokens",
            fiveHourReset: "2h 18m",
            weeklyPct: 41,
            weeklySummary: "1.84M tokens · 19 sessions",
            weeklyReset: "Mon 00:00",
            checkedAt: "17:42",
          },
          codex: {
            fiveHourPct: 12,
            fiveHourSummary: "46k tokens",
            fiveHourReset: "3h 45m",
            weeklyPct: 19,
            weeklySummary: "510k tokens · 7 sessions",
            weeklyReset: "Mon 00:00",
            checkedAt: "17:38",
          },
        }
      : {},
  );

  function mapServerUsageItem(raw: Record<string, unknown>): LocalProviderUsage {
    const checkedMs = typeof raw.checkedAt === "number" ? raw.checkedAt : Date.now();
    const rawBuckets = Array.isArray(raw.buckets)
      ? (raw.buckets as Array<Record<string, unknown>>).map((b) => ({
          id: String(b.id ?? ""),
          groupName: String(b.groupName ?? ""),
          label: String(b.label ?? ""),
          window: (b.window === "5h" || b.window === "weekly" ? b.window : "other") as
            | "5h"
            | "weekly"
            | "other",
          usedPct: typeof b.usedPct === "number" ? b.usedPct : 0,
          remainingPct: typeof b.remainingPct === "number" ? b.remainingPct : 100,
          resetTime: typeof b.resetTime === "string" ? b.resetTime : null,
          resetLabel: String(b.resetLabel ?? "—"),
          ...(b.disabled ? { disabled: true } : {}),
          ...(typeof b.summary === "string" ? { summary: b.summary } : {}),
        }))
      : undefined;
    return {
      available: Boolean(raw.available),
      source:
        raw.source === "agy_cli_usage" ||
        raw.source === "claude_cli_usage" ||
        raw.source === "claude_local_jsonl" ||
        raw.source === "disabled" ||
        raw.source === "unavailable"
          ? raw.source
          : "unavailable",
      fiveHourPct: typeof raw.fiveHourPct === "number" ? raw.fiveHourPct : null,
      fiveHourSummary: String(raw.fiveHourSummary ?? "—"),
      fiveHourReset: String(raw.fiveHourReset ?? "—"),
      weeklyPct: typeof raw.weeklyPct === "number" ? raw.weeklyPct : null,
      weeklySummary: String(raw.weeklySummary ?? "—"),
      weeklyReset: String(raw.weeklyReset ?? "—"),
      checkedAt: formatTsHHMMSS(checkedMs),
      ...(rawBuckets ? { buckets: rawBuckets } : {}),
      ...(typeof raw.note === "string" ? { note: raw.note } : {}),
      ...(typeof raw.error === "string" ? { error: raw.error } : {}),
    };
  }

  const usageRefreshing = signal(false);
  let activeUsageRefreshCount = 0;
  const usageRetryTimers = new Map<CliDriverId, ReturnType<typeof setTimeout>>();
  const usageRetryAttempted = new Set<CliDriverId>();
  let lastUsageSuccessAt: number | null = null;
  let lastUsageAttemptAt: number | null = null;
  let consecutiveUsageFailures = 0;
  let usageBackoffTimer: ReturnType<typeof setTimeout> | null = null;
  let usagePollTimer: ReturnType<typeof setInterval> | null = null;
  let windowVisible = true;
  const windowVisibleSig = signal<boolean>(true);
  /** Shared visibility-aware 30s clock tick for relative timestamps (BUG-7). */
  const COARSE_NOW_TICK_INTERVAL_MS = 30_000;
  const coarseNowTick = signal<number>(Date.now());
  let coarseNowTimer: ReturnType<typeof setInterval> | null = null;
  let coarseNowDisposed = false;
  let usageRetryDeferred = false;

  function stopCoarseNowTick() {
    if (coarseNowTimer !== null) {
      clearInterval(coarseNowTimer);
      coarseNowTimer = null;
    }
  }

  function startCoarseNowTick() {
    if (coarseNowDisposed || !windowVisible || coarseNowTimer !== null) return;
    coarseNowTimer = setInterval(() => {
      if (!windowVisible || coarseNowDisposed) {
        stopCoarseNowTick();
        return;
      }
      coarseNowTick.set(Date.now());
    }, COARSE_NOW_TICK_INTERVAL_MS);
    (coarseNowTimer as { unref?: () => void }).unref?.();
  }

  startCoarseNowTick();

  function clearUsageRetryTimer(driver?: CliDriverId) {
    if (driver) {
      const timer = usageRetryTimers.get(driver);
      if (timer !== undefined) {
        clearTimeout(timer);
        usageRetryTimers.delete(driver);
      }
      return;
    }
    for (const timer of usageRetryTimers.values()) {
      clearTimeout(timer);
    }
    usageRetryTimers.clear();
  }

  function clearUsageBackoffTimer() {
    if (usageBackoffTimer !== null) {
      clearTimeout(usageBackoffTimer);
      usageBackoffTimer = null;
    }
  }

  function stopUsagePolling() {
    clearUsageRetryTimer();
    clearUsageBackoffTimer();
    usageRetryDeferred = false;
    if (usagePollTimer !== null) {
      clearInterval(usagePollTimer);
      usagePollTimer = null;
    }
  }

  function startUsagePolling() {
    if (isDemoMode || isShowcaseMode || connectionDisposed || usagePollTimer !== null) return;
    usagePollTimer = setInterval(() => {
      if (
        activeUsageRefreshCount === 0 &&
        shouldRunBackgroundUsagePoll({
          connected: connectionState() === "connected",
          demoMode: isDemoMode,
          windowVisible,
        })
      ) {
        void refreshLocalUsage(undefined, false);
      }
    }, USAGE_POLL_INTERVAL_MS);
    (usagePollTimer as { unref?: () => void }).unref?.();
  }

  function scheduleUsageRetryOnce(driver: CliDriverId) {
    if (connectionDisposed || usageRetryDelayMs <= 0) return;
    if (usageRetryAttempted.has(driver) || usageRetryTimers.has(driver)) return;
    if (hasConcreteLocalUsage(localUsage()[driver])) return;
    usageRetryAttempted.add(driver);
    const timer = setTimeout(() => {
      usageRetryTimers.delete(driver);
      if (connectionDisposed || connectionState() !== "connected") return;
      if (hasConcreteLocalUsage(localUsage()[driver])) return;
      void refreshLocalUsageInternal(driver, false, true);
    }, usageRetryDelayMs);
    (timer as { unref?: () => void }).unref?.();
    usageRetryTimers.set(driver, timer);
  }

  function scheduleUsageBackoffRetry() {
    if (isDemoMode || connectionDisposed || connectionState() !== "connected") return;
    clearUsageBackoffTimer();
    consecutiveUsageFailures += 1;
    const delayMs = computeUsageRetryDelayMs(consecutiveUsageFailures);
    usageBackoffTimer = setTimeout(() => {
      usageBackoffTimer = null;
      if (isDemoMode || connectionDisposed || connectionState() !== "connected") return;
      if (!windowVisible) {
        usageRetryDeferred = true;
        return;
      }
      void refreshLocalUsage(undefined, false);
    }, delayMs);
    (usageBackoffTimer as { unref?: () => void }).unref?.();
  }

  function applyUsageRpcResponse(res?: {
    antigravityUsageQuotaEnabled?: boolean;
    usage?: Partial<Record<CliDriverId, Record<string, unknown>>>;
  }): boolean {
    let gotConcrete = false;
    if (typeof res?.antigravityUsageQuotaEnabled === "boolean") {
      settings.update((s) => ({
        ...s,
        antigravityUsageQuotaEnabled: res.antigravityUsageQuotaEnabled!,
      }));
    }
    if (res?.usage && typeof res.usage === "object") {
      localUsage.update((cur) => {
        const next = { ...cur };
        for (const [k, v] of Object.entries(res.usage!)) {
          if (v && typeof v === "object") {
            const id = k as CliDriverId;
            const mapped = mapServerUsageItem(v);
            if (hasConcreteLocalUsage(mapped)) {
              gotConcrete = true;
            }
            const merged = mergeLocalUsageEntry(cur[id], mapped);
            if (merged) {
              next[id] = merged;
            }
          }
        }
        return next;
      });
    }
    return gotConcrete;
  }

  function refreshLocalUsageInternal(
    cli?: CliDriverId,
    force = false,
    isRetry = false,
  ): Promise<void> {
    if (!isDemoMode && connectionState() === "connected") {
      activeUsageRefreshCount++;
      usageRefreshing.set(true);
      let hadError = false;
      let gotConcrete = false;
      const daemonCachedDrivers = new Set<CliDriverId>();

      const targets: readonly CliDriverId[] = cli ? [cli] : LOCAL_USAGE_PROBE_DRIVERS;
      if (force) {
        for (const d of targets) {
          clearUsageRetryTimer(d);
          usageRetryAttempted.delete(d);
        }
      }

      const fetchOne = (driver: CliDriverId) =>
        client
          .callRpc<{
            antigravityUsageQuotaEnabled?: boolean;
            usage?: Partial<Record<CliDriverId, Record<string, unknown>>>;
          }>(
            "cli.usage",
            {
              driver,
              ...(force ? { force: true } : {}),
            },
            LOCAL_USAGE_RPC_TIMEOUT_MS,
          )
          .then((res) => {
            if (applyUsageRpcResponse(res)) {
              gotConcrete = true;
            }
            const rawEntry = res?.usage?.[driver];
            const mapped =
              rawEntry && typeof rawEntry === "object"
                ? mapServerUsageItem(rawEntry)
                : undefined;
            const isDisabled = mapped?.source === "disabled";
            const isDaemonCached = rawEntry?.cached === true;
            if (isDaemonCached) {
              daemonCachedDrivers.add(driver);
            }
            const hasConcrete = hasConcreteLocalUsage(mapped);
            if (isDisabled || hasConcrete || isDaemonCached) {
              clearUsageRetryTimer(driver);
            } else if (!isRetry) {
              // Probe timed out / unavailable or returned a degraded empty shell (e.g. claude_local_jsonl):
              // keep any previously cached bars via mergeLocalUsageEntry and schedule one lightweight retry.
              scheduleUsageRetryOnce(driver);
            }
          })
          .catch((err) => {
            hadError = true;
            const msg = err instanceof Error ? err.message : String(err);
            console.warn(`[AnnaClient] cli.usage(${driver}) failed: ${msg}`);
            if (!isRetry) {
              scheduleUsageRetryOnce(driver);
            }
          });

      // Always query each driver in parallel (both startup & manual force-refresh) so fast CLIs
      // (e.g. Claude) update immediately without being blocked or timed out by slower CLIs.
      const task = Promise.all(targets.map((d) => fetchOne(d))).then(() => {});

      return task.finally(() => {
        activeUsageRefreshCount = Math.max(0, activeUsageRefreshCount - 1);
        if (activeUsageRefreshCount === 0) {
          usageRefreshing.set(false);
        }
        lastUsageAttemptAt = Date.now();
        if (gotConcrete) {
          lastUsageSuccessAt = Date.now();
          consecutiveUsageFailures = 0;
          usageRetryDeferred = false;
          clearUsageBackoffTimer();
        } else if (usageRetryTimers.size === 0) {
          const allDaemonCachedOrDisabled = targets.every((d) => {
            const entry = localUsage()[d];
            return daemonCachedDrivers.has(d) || entry?.source === "disabled";
          });
          if (allDaemonCachedOrDisabled) {
            return;
          }
          const agyEnabled = settings().antigravityUsageQuotaEnabled !== false;
          const hasQuotaCapableProvider = settings().providers.some(
            (p) =>
              p.enabled &&
              (p.id === "claude" || (p.id === "antigravity" && agyEnabled)),
          );
          const hasAnyCached = Object.values(localUsage()).some((u) => hasConcreteLocalUsage(u));
          if (!hasAnyCached && (hadError || hasQuotaCapableProvider)) {
            scheduleUsageBackoffRetry();
          }
        }
      });
    }

    const ts = nowHHMMSS();
    const targets: CliDriverId[] =
      cli === "claude" || cli === "codex" || cli === "antigravity"
        ? [cli]
        : ["claude", "codex"];
    localUsage.update((cur) => {
      const next = { ...cur };
      for (const id of targets) {
        const prev = next[id];
        if (prev) {
          next[id] = { ...prev, checkedAt: ts };
        }
      }
      return next;
    });
    return Promise.resolve();
  }

  function refreshLocalUsage(cli?: CliDriverId, force = false): Promise<void> {
    return refreshLocalUsageInternal(cli, force, false);
  }

  function refreshLocalUsageIfStale(now = Date.now()): Promise<void> {
    if (isDemoMode || connectionState() !== "connected" || activeUsageRefreshCount > 0) {
      return Promise.resolve();
    }
    const usage = localUsage();
    const hasAnyConcrete = Object.values(usage).some((entry) => hasConcreteLocalUsage(entry));
    if (
      !usageRetryDeferred &&
      !hasAnyConcrete &&
      lastUsageAttemptAt !== null &&
      now - lastUsageAttemptAt < USAGE_STALE_AFTER_MS
    ) {
      return Promise.resolve();
    }
    if (
      usageRetryDeferred ||
      isLocalUsageStaleOrMissing({
        usage,
        lastSuccessAt: lastUsageSuccessAt,
        now,
      })
    ) {
      usageRetryDeferred = false;
      return refreshLocalUsage(undefined, false);
    }
    return Promise.resolve();
  }

  function setWindowVisibility(visible: boolean) {
    const wasVisible = windowVisible;
    windowVisible = visible;
    if (windowVisibleSig() !== visible) {
      windowVisibleSig.set(visible);
    }
    setDesktopWindowVisible(visible);
    if (!visible) {
      stopCoarseNowTick();
    } else {
      if (!wasVisible) {
        coarseNowTick.set(Date.now());
      }
      startCoarseNowTick();
    }
  }

  function setAntigravityUsageQuotaEnabled(enabled: boolean) {
    settings.update((s) => ({ ...s, antigravityUsageQuotaEnabled: enabled }));
    if (!enabled) {
      localUsage.update((cur) => {
        const next = { ...cur };
        delete next.antigravity;
        return next;
      });
    }
    if (!isDemoMode && connectionState() === "connected") {
      void client
        .callRpc("settings.update", { antigravityUsageQuotaEnabled: enabled })
        .then(() => {
          if (enabled) {
            refreshLocalUsage("antigravity", true);
          }
        })
        .catch(() => {});
    }
  }

  function setQuotaDisplay(nextRaw: Partial<AnnaSettings["quotaDisplay"]>) {
    const next = normalizeQuotaDisplayConfig(nextRaw);
    settings.update((s) => ({ ...s, quotaDisplay: next }));
    if (!isDemoMode && connectionState() === "connected") {
      void client
        .callRpc<{ settings?: { quotaDisplay?: unknown } }>("settings.update", {
          quotaDisplay: next,
        })
        .then((res) => {
          if (res?.settings?.quotaDisplay && typeof res.settings.quotaDisplay === "object") {
            const serverCfg = normalizeQuotaDisplayConfig(res.settings.quotaDisplay);
            settings.update((s) => ({ ...s, quotaDisplay: serverCfg }));
          }
        })
        .catch(() => {});
    }
  }

  function toggleQuotaBucketDisplay(
    driver: CliDriverId,
    bucketId: string,
    allDriverBucketIds: readonly string[],
  ) {
    const next = toggleQuotaBucketVisibility(
      settings().quotaDisplay,
      driver,
      bucketId,
      allDriverBucketIds,
    );
    setQuotaDisplay(next);
  }

  function setQuotaProviderDisplay(driver: CliDriverId, visible: boolean) {
    const next = setQuotaProviderVisibility(settings().quotaDisplay, driver, visible);
    setQuotaDisplay(next);
  }

  /** Display name all agents use to address the user ("" = unset → neutral「你」/"you"). */
  function setUserName(raw: string) {
    const next = Array.from(raw.replace(/[\r\n\t]+/g, " ").trim())
      .slice(0, USER_NAME_MAX_LENGTH)
      .join("")
      .trim();
    if (next === settings().userName) return;
    settings.update((s) => ({ ...s, userName: next }));
    if (!isDemoMode && connectionState() === "connected") {
      void client
        .callRpc<{ settings?: { userName?: string } }>("settings.update", { userName: next })
        .then((res) => {
          const serverName = typeof res?.settings?.userName === "string" ? res.settings.userName : "";
          if (serverName !== settings().userName) {
            settings.update((s) => ({ ...s, userName: serverName }));
          }
        })
        .catch(() => {});
    }
  }

  /** Settings → Orchestration → Advanced Security Boundary: toggle persisted host security boundary options. */
  function updateAdvancedSecuritySettings(patch: {
    allowPrivateEndpointProbe?: boolean;
    strictMemoryInjectionGuard?: boolean;
    allowProxyEnvInAnnaYaml?: boolean;
  }) {
    const cur = settings();
    const nextPatch: Record<string, boolean> = {};
    if (
      patch.allowPrivateEndpointProbe !== undefined &&
      patch.allowPrivateEndpointProbe !== cur.allowPrivateEndpointProbe
    ) {
      nextPatch.allowPrivateEndpointProbe = patch.allowPrivateEndpointProbe;
    }
    if (
      patch.strictMemoryInjectionGuard !== undefined &&
      patch.strictMemoryInjectionGuard !== cur.strictMemoryInjectionGuard
    ) {
      nextPatch.strictMemoryInjectionGuard = patch.strictMemoryInjectionGuard;
    }
    if (
      patch.allowProxyEnvInAnnaYaml !== undefined &&
      patch.allowProxyEnvInAnnaYaml !== cur.allowProxyEnvInAnnaYaml
    ) {
      nextPatch.allowProxyEnvInAnnaYaml = patch.allowProxyEnvInAnnaYaml;
    }
    if (Object.keys(nextPatch).length === 0) return;
    settings.update((s) => ({ ...s, ...nextPatch }));
    demoEchoRpc("settings.update", nextPatch);
    if (!isDemoMode && connectionState() === "connected") {
      void client
        .callRpc<{
          settings?: {
            allowPrivateEndpointProbe?: boolean;
            strictMemoryInjectionGuard?: boolean;
            allowProxyEnvInAnnaYaml?: boolean;
          };
        }>("settings.update", nextPatch)
        .then((res) => {
          const srv = res?.settings;
          if (!srv) return;
          settings.update((s) => ({
            ...s,
            ...(typeof srv.allowPrivateEndpointProbe === "boolean"
              ? { allowPrivateEndpointProbe: srv.allowPrivateEndpointProbe }
              : {}),
            ...(typeof srv.strictMemoryInjectionGuard === "boolean"
              ? { strictMemoryInjectionGuard: srv.strictMemoryInjectionGuard }
              : {}),
            ...(typeof srv.allowProxyEnvInAnnaYaml === "boolean"
              ? { allowProxyEnvInAnnaYaml: srv.allowProxyEnvInAnnaYaml }
              : {}),
          }));
        })
        .catch(() => {
          // Revert optimistic update on rejection
          settings.update((s) => ({
            ...s,
            allowPrivateEndpointProbe: cur.allowPrivateEndpointProbe,
            strictMemoryInjectionGuard: cur.strictMemoryInjectionGuard,
            allowProxyEnvInAnnaYaml: cur.allowProxyEnvInAnnaYaml,
          }));
        });
    }
  }

  /** Settings → Orchestration: configurable auto-archive window (hours) for settled releases (`0` = immediate, default `1`). */
  function setReleaseAutoArchiveHours(hours: number) {
    const normalized = normalizeReleaseAutoArchiveHours(hours);
    if (normalized === settings().releaseAutoArchiveHours) return;
    settings.update((s) => ({ ...s, releaseAutoArchiveHours: normalized }));
    demoEchoRpc("settings.update", { releaseAutoArchiveHours: normalized });
    if (!isDemoMode && connectionState() === "connected") {
      void client
        .callRpc<{ settings?: { releaseAutoArchiveHours?: number } }>("settings.update", {
          releaseAutoArchiveHours: normalized,
        })
        .then((res) => {
          const server = res?.settings?.releaseAutoArchiveHours;
          if (typeof server === "number" && Number.isFinite(server)) {
            const clamped = normalizeReleaseAutoArchiveHours(server);
            if (clamped !== settings().releaseAutoArchiveHours) {
              settings.update((s) => ({ ...s, releaseAutoArchiveHours: clamped }));
            }
          }
        })
        .catch(() => {});
    }
  }

  /** Settings → Workspace: show thinking & tool steps inside the chat stream (persisted, default off). */
  function setShowProcessInChat(enabled: boolean) {
    if (enabled === settings().showProcessInChat) return;
    settings.update((s) => ({ ...s, showProcessInChat: enabled }));
    demoEchoRpc("settings.update", { showProcessInChat: enabled });
    if (!isDemoMode && connectionState() === "connected") {
      void client
        .callRpc<{ settings?: { showProcessInChat?: boolean } }>("settings.update", {
          showProcessInChat: enabled,
        })
        .then((res) => {
          const server = res?.settings?.showProcessInChat;
          if (typeof server === "boolean" && server !== settings().showProcessInChat) {
            settings.update((s) => ({ ...s, showProcessInChat: server }));
          }
        })
        .catch(() => {});
    }
  }

  function setUiAnimationsEnabled(enabled: boolean) {
    const next = Boolean(enabled);
    setGlobalUiAnimationsEnabled(next);
    if (next === settings().uiAnimationsEnabled) return;
    settings.update((s) => ({ ...s, uiAnimationsEnabled: next }));
    demoEchoRpc("settings.update", { uiAnimationsEnabled: next });
    if (!isDemoMode && connectionState() === "connected") {
      void client
        .callRpc<{ settings?: { uiAnimationsEnabled?: boolean } }>("settings.update", {
          uiAnimationsEnabled: next,
        })
        .then((res) => {
          const server = res?.settings?.uiAnimationsEnabled;
          if (typeof server === "boolean") {
            setGlobalUiAnimationsEnabled(server);
            if (server !== settings().uiAnimationsEnabled) {
              settings.update((s) => ({ ...s, uiAnimationsEnabled: server }));
            }
          }
        })
        .catch(() => {});
    }
  }

  /** Settings → Workspace: vertical session tool & message timeline rail position ("right" default | "left"). */
  function setChatRailPosition(pos: ChatRailPosition) {
    const normalized = normalizeChatRailPosition(pos);
    void Storage.setItem(CHAT_RAIL_POSITION_STORAGE_KEY, normalized).catch(() => {});
    if (normalized === settings().chatRailPosition) return;
    settings.update((s) => ({ ...s, chatRailPosition: normalized }));
    demoEchoRpc("settings.update", { chatRailPosition: normalized });
    if (!isDemoMode && connectionState() === "connected") {
      void client
        .callRpc<{ settings?: { chatRailPosition?: ChatRailPosition } }>("settings.update", {
          chatRailPosition: normalized,
        })
        .then((res) => {
          const server = res?.settings?.chatRailPosition;
          if (server !== undefined) {
            const normServer = normalizeChatRailPosition(server);
            if (normServer !== settings().chatRailPosition) {
              settings.update((s) => ({ ...s, chatRailPosition: normServer }));
            }
            void Storage.setItem(CHAT_RAIL_POSITION_STORAGE_KEY, normServer).catch(() => {});
          }
        })
        .catch(() => {});
    }
  }

  const lastFileOpenAction = signal<{ path: string; mode: FsOpenPathMode; ts: number } | null>(null);
  const lastFileOpenError = signal<{
    path: string;
    mode: FsOpenPathMode;
    message: string;
    ts: number;
  } | null>(null);
  const updateStatus = signal<SystemUpdateStatus | null>(null);
  const updateTriggering = signal(false);
  const cliUpdates = signal<Partial<Record<CliDriverId, CliUpdateInfo>>>({});
  const cliUpdatesChecking = signal(false);
  const cliInstallProgress = signal<Partial<Record<CliDriverId, CliInstallProgress>>>({});
  const hasAnyCliUpdateAvailable = computed(() => {
    const curSettings = settings();
    const updates = cliUpdates();
    return curSettings.providers.some((prov) =>
      isCliUpdateActionable(updates[prov.id], prov.enabled, curSettings.ignoredCliUpdateVersions),
    );
  });

  function ignoreCliUpdateVersion(cli: CliDriverId, version: string): void {
    const clean = normalizeCliVersionToken(version);
    if (!clean) return;
    settings.update((s) => ({
      ...s,
      ignoredCliUpdateVersions: mergeIgnoredCliUpdateVersions(s.ignoredCliUpdateVersions, {
        [cli]: clean,
      }),
    }));
    const payload = { ignoredCliUpdateVersions: { [cli]: clean } };
    demoEchoRpc("settings.update", payload);
    if (isDemoMode) return;
    if (connectionState() === "connected") {
      void client
        .callRpc<{ settings?: { ignoredCliUpdateVersions?: Record<string, string> } }>(
          "settings.update",
          payload,
        )
        .then((res) => {
          if (res?.settings?.ignoredCliUpdateVersions !== undefined) {
            const norm = normalizeIgnoredCliUpdateVersions(res.settings.ignoredCliUpdateVersions);
            settings.update((s) => ({ ...s, ignoredCliUpdateVersions: norm }));
          }
        })
        .catch(() => {});
    } else {
      client.sendRpc("settings.update", payload);
    }
  }

  function unignoreCliUpdateVersion(cli: CliDriverId): void {
    settings.update((s) => ({
      ...s,
      ignoredCliUpdateVersions: mergeIgnoredCliUpdateVersions(s.ignoredCliUpdateVersions, {
        [cli]: null,
      }),
    }));
    const payload = { ignoredCliUpdateVersions: { [cli]: null } };
    demoEchoRpc("settings.update", payload);
    if (isDemoMode) return;
    if (connectionState() === "connected") {
      void client
        .callRpc<{ settings?: { ignoredCliUpdateVersions?: Record<string, string> } }>(
          "settings.update",
          payload,
        )
        .then((res) => {
          if (res?.settings?.ignoredCliUpdateVersions !== undefined) {
            const norm = normalizeIgnoredCliUpdateVersions(res.settings.ignoredCliUpdateVersions);
            settings.update((s) => ({ ...s, ignoredCliUpdateVersions: norm }));
          }
        })
        .catch(() => {});
    } else {
      client.sendRpc("settings.update", payload);
    }
  }

  function parseCliUpdateInfo(raw: unknown): CliUpdateInfo | null {
    if (!raw || typeof raw !== "object") return null;
    const rec = raw as Record<string, unknown>;
    const cli = rec.cli;
    if (!isCliDriverId(cli)) {
      return null;
    }
    const rawStatus = rec.status;
    const status: CliUpdateStatus =
      rawStatus === "idle" ||
      rawStatus === "checking" ||
      rawStatus === "queued_idle" ||
      rawStatus === "updating" ||
      rawStatus === "updated" ||
      rawStatus === "error"
        ? rawStatus
        : "idle";
    return {
      cli,
      installedVersion: typeof rec.installedVersion === "string" && rec.installedVersion.trim() ? rec.installedVersion.trim() : null,
      latestVersion: typeof rec.latestVersion === "string" && rec.latestVersion.trim() ? rec.latestVersion.trim() : null,
      updateAvailable: Boolean(rec.updateAvailable),
      updateCommand: typeof rec.updateCommand === "string" ? rec.updateCommand : "",
      status,
      checkedAt: typeof rec.checkedAt === "number" && Number.isFinite(rec.checkedAt) ? rec.checkedAt : null,
      error: typeof rec.error === "string" && rec.error.trim() ? rec.error.trim() : null,
    };
  }

  function applyCliUpdates(rawList: unknown[]): CliUpdateInfo[] {
    const parsed: CliUpdateInfo[] = [];
    for (const item of rawList) {
      const info = parseCliUpdateInfo(item);
      if (info) parsed.push(info);
    }
    if (parsed.length === 0) return parsed;
    cliUpdates.update((cur) => {
      const next = { ...cur };
      for (const info of parsed) {
        next[info.cli] = info;
      }
      return next;
    });
    // Sync provider card displayed version when a CLI finishes updating
    const updatedVersions = new Map<CliDriverId, string>();
    for (const info of parsed) {
      if (info.status === "updated" && info.installedVersion) {
        const cleanVer = info.installedVersion.replace(/^v/i, "");
        if (cleanVer) updatedVersions.set(info.cli, cleanVer);
      }
    }
    if (updatedVersions.size > 0) {
      settings.update((s) => ({
        ...s,
        providers: s.providers.map((p) => {
          const nextVer = updatedVersions.get(p.id);
          return nextVer && nextVer !== p.version ? { ...p, version: nextVer } : p;
        }),
      }));
    }
    return parsed;
  }

  async function checkCliUpdates(opts?: {
    cli?: CliDriverId;
    force?: boolean;
  }): Promise<CliUpdateInfo[]> {
    const params: Record<string, unknown> = {};
    if (opts?.cli) params.cli = opts.cli;
    if (opts?.force !== undefined) params.force = opts.force;
    demoEchoRpc("cli.checkUpdates", params);
    if (isDemoMode || connectionState() !== "connected") {
      return Object.values(cliUpdates()).filter((u): u is CliUpdateInfo => Boolean(u));
    }
    cliUpdatesChecking.set(true);
    try {
      const res = await client.callRpc<{ updates?: unknown[] }>("cli.checkUpdates", params, 25_000);
      if (Array.isArray(res?.updates)) {
        return applyCliUpdates(res.updates);
      }
    } catch {
      // silent fallback: never disrupt UI or boot on transient registry/network failures
    } finally {
      cliUpdatesChecking.set(false);
    }
    return Object.values(cliUpdates()).filter((u): u is CliUpdateInfo => Boolean(u));
  }

  async function updateCli(
    cli: CliDriverId,
  ): Promise<{ update: CliUpdateInfo | null; queuedUntilIdle: boolean }> {
    demoEchoRpc("cli.update", { cli });
    if (isDemoMode || connectionState() !== "connected") {
      return { update: cliUpdates()[cli] ?? null, queuedUntilIdle: false };
    }
    try {
      const res = await client.callRpc<{ update?: unknown; queuedUntilIdle?: boolean }>(
        "cli.update",
        { cli },
        15_000,
      );
      const parsed = res?.update ? parseCliUpdateInfo(res.update) : null;
      if (parsed) {
        applyCliUpdates([parsed]);
      }
      return { update: parsed, queuedUntilIdle: Boolean(res?.queuedUntilIdle) };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      cliUpdates.update((cur) => {
        const prev = cur[cli];
        if (!prev) return cur;
        return {
          ...cur,
          [cli]: {
            ...prev,
            status: "error",
            error: msg,
          },
        };
      });
      return { update: cliUpdates()[cli] ?? null, queuedUntilIdle: false };
    }
  }

  async function installCli(
    cli: CliDriverId,
  ): Promise<{ progress: CliInstallProgress | null }> {
    demoEchoRpc("provider.installCli", { cli });
    if (isDemoMode || connectionState() !== "connected") {
      return { progress: cliInstallProgress()[cli] ?? null };
    }
    const prov = settings().providers.find((p) => p.id === cli);
    cliInstallProgress.update((cur) => ({
      ...cur,
      [cli]: {
        cli,
        status: "installing",
        method: prov?.installMethod ?? "official_script",
        command: prov?.installCommand ?? null,
        officialUrl: prov?.officialUrl ?? "",
        message: null,
        outputTail: null,
        error: null,
        updatedAt: Date.now(),
      },
    }));
    try {
      const res = await client.callRpc<{
        progress?: CliInstallProgress;
        drivers?: Array<Record<string, unknown>>;
      }>("provider.installCli", { cli }, 330_000);
      if (res?.progress) {
        cliInstallProgress.update((cur) => ({ ...cur, [cli]: res.progress! }));
      }
      if (Array.isArray(res?.drivers) && res.drivers.length > 0) {
        settings.update((cur) => ({
          ...cur,
          providers: mergeRealCliSupply(
            cur.providers,
            res.drivers!,
            {},
            persistedProviderConfigs,
          ),
        }));
      }
      if (res?.progress?.status === "installed") {
        refreshCliProviders();
      }
      return { progress: res?.progress ?? cliInstallProgress()[cli] ?? null };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const errProg: CliInstallProgress = {
        cli,
        status: "error",
        method: prov?.installMethod ?? "official_script",
        command: prov?.installCommand ?? null,
        officialUrl: prov?.officialUrl ?? "",
        message: "Installation failed",
        error: msg,
        updatedAt: Date.now(),
      };
      cliInstallProgress.update((cur) => ({ ...cur, [cli]: errProg }));
      return { progress: errProg };
    }
  }

  async function refreshUpdateStatus(options?: { force?: boolean }): Promise<SystemUpdateStatus | null> {
    const force = Boolean(options?.force);
    if (isDemoMode) {
      demoEchoRpc("system.updateStatus", force ? { force: true } : {});
      return updateStatus();
    }
    if (connectionState() !== "connected") return updateStatus();
    try {
      const res = await client.callRpc<SystemUpdateStatus>(
        "system.updateStatus",
        force ? { force: true } : {},
      );
      if (res && typeof res === "object" && typeof res.supported === "boolean") {
        updateStatus.set(res);
        updateTriggering.set(Boolean(res.updating));
        return res;
      }
    } catch {
      // ignore in dev or older daemons
    }
    return null;
  }

  async function triggerAppUpdate(mode?: "immediate" | "idle"): Promise<boolean> {
    if (updateTriggering()) return true;
    const rpcParams =
      mode === "immediate"
        ? { mode: "immediate" as const, applyMode: "immediate" as const }
        : mode === "idle"
          ? { mode: "idle" as const, applyMode: "when_idle" as const }
          : { applyMode: "when_idle" as const };
    demoEchoRpc("system.triggerUpdate", rpcParams);
    if (isDemoMode) {
      if (mode === "idle") {
        const activeCount = Math.max(updateStatus()?.activeTurnCount ?? 0, activeUpdateTaskCount());
        if (activeCount > 0) {
          updateTriggering.set(false);
          updateStatus.update((prev) =>
            prev
              ? {
                  ...prev,
                  queuedUntilIdle: true,
                  updating: false,
                  activeTurnCount: activeCount,
                }
              : prev,
          );
          return true;
        }
      }
      updateTriggering.set(true);
      updateStatus.update((prev) =>
        prev
          ? {
              ...prev,
              queuedUntilIdle: false,
              updating: true,
            }
          : prev,
      );
      return true;
    }
    updateTriggering.set(true);
    if (connectionState() !== "connected") {
      updateTriggering.set(false);
      return false;
    }
    try {
      const res = await client.callRpc<{
        started?: boolean;
        queuedUntilIdle?: boolean;
        activeTurnCount?: number;
        upgradeMode?: "ui_only" | "full_stack";
      }>("system.triggerUpdate", rpcParams);
      if (res?.started) {
        if (res.queuedUntilIdle) {
          updateTriggering.set(false);
          updateStatus.update((prev) =>
            prev
              ? {
                  ...prev,
                  queuedUntilIdle: true,
                  updating: false,
                  ...(typeof res.activeTurnCount === "number"
                    ? { activeTurnCount: res.activeTurnCount }
                    : {}),
                  ...(res.upgradeMode ? { upgradeMode: res.upgradeMode } : {}),
                }
              : prev,
          );
        } else {
          updateStatus.update((prev) =>
            prev
              ? {
                  ...prev,
                  queuedUntilIdle: false,
                  updating: true,
                  ...(typeof res.activeTurnCount === "number"
                    ? { activeTurnCount: res.activeTurnCount }
                    : {}),
                  ...(res.upgradeMode ? { upgradeMode: res.upgradeMode } : {}),
                }
              : prev,
          );
        }
        return true;
      }
      updateTriggering.set(false);
      return false;
    } catch {
      updateTriggering.set(false);
      return false;
    }
  }

  async function cancelQueuedAppUpdate(): Promise<boolean> {
    if (updateTriggering()) return false;
    if (!updateStatus()?.queuedUntilIdle) return true;
    demoEchoRpc("system.cancelQueuedUpdate", {});
    if (isDemoMode) {
      updateStatus.update((prev) =>
        prev
          ? {
              ...prev,
              queuedUntilIdle: false,
            }
          : prev,
      );
      return true;
    }
    if (connectionState() !== "connected") return false;
    try {
      const res = await client.callRpc<{
        cancelled?: boolean;
        queuedUntilIdle?: boolean;
      }>("system.cancelQueuedUpdate", {});
      updateStatus.update((prev) =>
        prev
          ? {
              ...prev,
              queuedUntilIdle: Boolean(res?.queuedUntilIdle),
            }
          : prev,
      );
      return Boolean(res?.cancelled ?? !res?.queuedUntilIdle);
    } catch {
      return false;
    }
  }

  /** Settings → Workspace: default action when closing the main window ("minimize_to_tray" | "close_directly"). */
  function setCloseWindowAction(action: CloseWindowAction) {
    const normalized: CloseWindowAction =
      action === "close_directly" ? "close_directly" : "minimize_to_tray";
    void Storage.setItem(CLOSE_WINDOW_ACTION_STORAGE_KEY, normalized).catch(() => {});
    if (normalized === settings().closeWindowAction) return;
    settings.update((s) => ({ ...s, closeWindowAction: normalized }));
    demoEchoRpc("settings.update", { closeWindowAction: normalized });
    if (!isDemoMode && connectionState() === "connected") {
      void client
        .callRpc<{ settings?: { closeWindowAction?: CloseWindowAction } }>("settings.update", {
          closeWindowAction: normalized,
        })
        .then((res) => {
          const server = res?.settings?.closeWindowAction;
          if (
            (server === "minimize_to_tray" || server === "close_directly") &&
            server !== settings().closeWindowAction
          ) {
            settings.update((s) => ({ ...s, closeWindowAction: server }));
            void Storage.setItem(CLOSE_WINDOW_ACTION_STORAGE_KEY, server).catch(() => {});
          }
        })
        .catch(() => {});
    }
  }

  /** Settings → Workspace: default action when clicking local file links in chat replies. */
  function setFileClickAction(action: FileClickAction) {
    if (action === settings().fileClickAction) return;
    settings.update((s) => ({ ...s, fileClickAction: action }));
    demoEchoRpc("settings.update", { fileClickAction: action });
    if (!isDemoMode && connectionState() === "connected") {
      void client
        .callRpc<{ settings?: { fileClickAction?: FileClickAction } }>("settings.update", {
          fileClickAction: action,
        })
        .then((res) => {
          const server = res?.settings?.fileClickAction;
          if ((server === "reveal" || server === "open") && server !== settings().fileClickAction) {
            settings.update((s) => ({ ...s, fileClickAction: server }));
          }
        })
        .catch(() => {});
    }
  }

  /** Settings → Workspace: controls `+add -del` code diff line stats visibility (`"hidden"` default | `"card"` | `"branch"`). */
  function setDiffStatDisplay(mode: DiffStatDisplayMode) {
    const normalized = normalizeDiffStatDisplay(mode);
    if (normalized === settings().diffStatDisplay) return;
    settings.update((s) => ({ ...s, diffStatDisplay: normalized }));
    demoEchoRpc("settings.update", { diffStatDisplay: normalized });
    if (!isDemoMode && connectionState() === "connected") {
      void client
        .callRpc<{ settings?: { diffStatDisplay?: DiffStatDisplayMode } }>("settings.update", {
          diffStatDisplay: normalized,
        })
        .then((res) => {
          const server = res?.settings?.diffStatDisplay;
          if (server !== undefined) {
            const normServer = normalizeDiffStatDisplay(server);
            if (normServer !== settings().diffStatDisplay) {
              settings.update((s) => ({ ...s, diffStatDisplay: normServer }));
            }
          }
        })
        .catch(() => {});
    }
  }

  /** Settings → Workspace: default send mode when submitting while a turn is running ("queue" | "steer"). */
  function setDefaultBusySendMode(mode: ChatDeliveryMode) {
    if (mode === settings().defaultBusySendMode) return;
    settings.update((s) => ({ ...s, defaultBusySendMode: mode }));
    demoEchoRpc("settings.update", { defaultBusySendMode: mode });
    if (!isDemoMode && connectionState() === "connected") {
      void client
        .callRpc<{ settings?: { defaultBusySendMode?: ChatDeliveryMode } }>("settings.update", {
          defaultBusySendMode: mode,
        })
        .then((res) => {
          const server = res?.settings?.defaultBusySendMode;
          if (
            (server === "queue" || server === "steer") &&
            server !== settings().defaultBusySendMode
          ) {
            settings.update((s) => ({ ...s, defaultBusySendMode: server }));
          }
        })
        .catch(() => {});
    }
  }

  /** Opens a local file path via daemon `fs.openPath` using explicit override (`reveal` | `open` | `browser`) or configured `fileClickAction`. */
  async function openLocalFilePath(
    filePath: string,
    overrideMode?: FsOpenPathMode,
    opts?: {
      projectId?: string | null;
      subAgentId?: string | null;
      rawPath?: string;
    },
  ): Promise<boolean> {
    const trimmed = filePath.trim();
    if (!trimmed) return false;
    const mode: FsOpenPathMode = overrideMode ?? settings().fileClickAction ?? "reveal";
    const projectId = opts?.projectId?.trim() || undefined;
    const subAgentId = opts?.subAgentId?.trim() || undefined;
    const includeContext = !isAbsoluteDeliverablePath(trimmed);
    const baseParams: {
      path: string;
      mode: FsOpenPathMode;
      projectId?: string;
      subAgentId?: string;
    } = {
      path: trimmed,
      mode,
      ...(includeContext && projectId ? { projectId } : {}),
      ...(includeContext && subAgentId ? { subAgentId } : {}),
    };

    lastFileOpenAction.set({ path: trimmed, mode, ts: Date.now() });
    lastFileOpenError.set(null);
    demoEchoRpc("fs.openPath", baseParams);
    if (!isDemoMode) {
      if (connectionState() !== "connected") {
        lastFileOpenError.set({
          path: trimmed,
          mode,
          message: "Daemon not connected",
          ts: Date.now(),
        });
        return false;
      }
      try {
        await client.callRpc<{ ok: true; path: string; mode: FsOpenPathMode; isDirectory: boolean }>(
          "fs.openPath",
          baseParams,
        );
        return true;
      } catch (err) {
        // Unmerged worktree / project-root fallback: if the resolved path wasn't found on main yet
        // and we have subAgentId/projectId context, let annad check the owning worktree/project root.
        if (!includeContext && (subAgentId || projectId)) {
          try {
            await client.callRpc<{ ok: true; path: string; mode: FsOpenPathMode; isDirectory: boolean }>(
              "fs.openPath",
              {
                path: opts?.rawPath?.trim() || trimmed,
                mode,
                ...(projectId ? { projectId } : {}),
                ...(subAgentId ? { subAgentId } : {}),
              },
            );
            return true;
          } catch {
            // Fall through to mode fallback / error reporting below
          }
        }
        // Backward-compatible fallback when connected to an older daemon that only accepts "reveal" | "open"
        if (mode === "browser") {
          try {
            await client.callRpc<{ ok: true; path: string; mode: FsOpenPathMode; isDirectory: boolean }>(
              "fs.openPath",
              { ...baseParams, mode: "open" },
            );
            return true;
          } catch (fallbackErr) {
            lastFileOpenError.set({
              path: trimmed,
              mode,
              message: fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr),
              ts: Date.now(),
            });
            return false;
          }
        }
        lastFileOpenError.set({
          path: trimmed,
          mode,
          message: err instanceof Error ? err.message : String(err),
          ts: Date.now(),
        });
        return false;
      }
    }
    return true;
  }

  // ---- Bare Web Link Title Resolver (client LRU + in-flight dedup -> `web.resolveLinkTitle` RPC) ----
  const WEB_LINK_TITLE_CACHE_MAX = 256;
  const WEB_LINK_TITLE_CACHE_TTL_MS = 30 * 60 * 1000;
  const webLinkTitleCache = new Map<string, { title: string | null; expiresAt: number }>();
  const webLinkTitleInFlight = new Map<string, Promise<string | null>>();

  function getCachedWebLinkTitle(url: string): string | null | undefined {
    const key = url.trim();
    if (!key) return undefined;
    const hit = webLinkTitleCache.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= Date.now()) {
      webLinkTitleCache.delete(key);
      return undefined;
    }
    return hit.title;
  }

  async function resolveWebLinkTitle(url: string): Promise<string | null> {
    const key = url.trim();
    if (!key) return null;
    const cached = getCachedWebLinkTitle(key);
    if (cached !== undefined) return cached;

    const existing = webLinkTitleInFlight.get(key);
    if (existing) return existing;

    demoEchoRpc("web.resolveLinkTitle", { url: key });
    if (isDemoMode || connectionState() !== "connected") {
      return null;
    }

    const task = client
      .callRpc<{ url: string; title: string | null }>("web.resolveLinkTitle", { url: key })
      .then((res) => {
        const title = typeof res?.title === "string" && res.title.trim() ? res.title.trim() : null;
        webLinkTitleCache.delete(key);
        webLinkTitleCache.set(key, {
          title,
          expiresAt: Date.now() + WEB_LINK_TITLE_CACHE_TTL_MS,
        });
        while (webLinkTitleCache.size > WEB_LINK_TITLE_CACHE_MAX) {
          const oldest = webLinkTitleCache.keys().next().value;
          if (oldest === undefined) break;
          webLinkTitleCache.delete(oldest);
        }
        return title;
      })
      .catch(() => null)
      .finally(() => {
        webLinkTitleInFlight.delete(key);
      });

    webLinkTitleInFlight.set(key, task);
    return task;
  }

  /**
   * Builds an authenticated Daemon HTTP Range 206 streaming URL (`/api/media/stream`) for a local
   * media file when connected to `annad`; returns `null` in demo/offline mode so callers can
   * cleanly fall back to local `file:///` playback.
   */
  function resolveLocalMediaStreamUrl(filePath: string): string | null {
    const trimmed = filePath.trim();
    if (!trimmed) return null;
    if (isDemoMode || connectionState() !== "connected") return null;
    const conn = client.getHttpConnection?.();
    if (!conn) return null;
    return `${conn.httpUrl}/api/media/stream?path=${encodeURIComponent(trimmed)}&token=${encodeURIComponent(conn.token)}`;
  }

  // ---- Briefing 「交付面板」 Deliverables ----
  const VALID_DELIVERABLE_KINDS = new Set<DeliverableKind>([
    "image",
    "doc",
    "web",
    "exe",
    "archive",
    "folder",
    "other",
  ]);

  function parseDeliverable(raw: unknown): DeliverableItem | null {
    if (!raw || typeof raw !== "object") return null;
    const obj = raw as Record<string, unknown>;
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    const title = typeof obj.title === "string" ? obj.title.trim() : "";
    const targetPath = typeof obj.path === "string" ? obj.path.trim() : "";
    if (!id || !title || !targetPath) return null;
    const rawKind = typeof obj.kind === "string" ? obj.kind : "other";
    const kind: DeliverableKind = VALID_DELIVERABLE_KINDS.has(rawKind as DeliverableKind)
      ? (rawKind as DeliverableKind)
      : "other";
    const status = obj.status === "archived" ? "archived" : "pending";
    const now = Date.now();
    return {
      id,
      projectId: typeof obj.projectId === "string" && obj.projectId.trim() ? obj.projectId : null,
      projectName: typeof obj.projectName === "string" && obj.projectName.trim() ? obj.projectName : null,
      subAgentId: typeof obj.subAgentId === "string" && obj.subAgentId.trim() ? obj.subAgentId : null,
      workerCode: typeof obj.workerCode === "string" && obj.workerCode.trim() ? obj.workerCode : null,
      title,
      summary: typeof obj.summary === "string" && obj.summary.trim() ? obj.summary.trim() : null,
      path: targetPath,
      kind,
      status,
      viewedAt: typeof obj.viewedAt === "number" && Number.isFinite(obj.viewedAt) ? obj.viewedAt : null,
      archivedAt:
        typeof obj.archivedAt === "number" && Number.isFinite(obj.archivedAt) ? obj.archivedAt : null,
      createdAt:
        typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt) ? obj.createdAt : now,
      updatedAt:
        typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) ? obj.updatedAt : now,
    };
  }

  function upsertDeliverablesInSignal(incoming: DeliverableItem[]): void {
    if (incoming.length === 0) return;
    deliverables.update((prev) => {
      const map = new Map<string, DeliverableItem>();
      for (const item of prev) map.set(item.id, item);
      for (const item of incoming) map.set(item.id, item);
      return Array.from(map.values()).sort((a, b) => b.createdAt - a.createdAt);
    });
  }

  async function refreshDeliverables(filter?: {
    status?: "pending" | "archived" | "all";
    projectId?: string;
  }): Promise<DeliverableItem[]> {
    if (isDemoMode || connectionState() !== "connected") {
      return deliverables();
    }
    try {
      const res = await client.callRpc<{ deliverables?: unknown }>("deliverables.list", {
        status: filter?.status ?? "all",
        ...(filter?.projectId ? { projectId: filter.projectId } : {}),
      });
      const mapped = Array.isArray(res?.deliverables)
        ? res.deliverables
            .map(parseDeliverable)
            .filter((x): x is DeliverableItem => x !== null)
            .sort((a, b) => b.createdAt - a.createdAt)
        : [];
      if (!filter?.projectId && (filter?.status ?? "all") === "all") {
        deliverables.set(mapped);
      } else if (mapped.length > 0) {
        upsertDeliverablesInSignal(mapped);
      }
      return mapped;
    } catch {
      return deliverables();
    }
  }

  async function createDeliverable(input: CreateDeliverableInput): Promise<DeliverableItem | null> {
    demoEchoRpc("deliverables.create", input as unknown as Record<string, unknown>);
    if (!isDemoMode && connectionState() === "connected") {
      try {
        const res = await client.callRpc<{ deliverable?: unknown }>(
          "deliverables.create",
          input as unknown as Record<string, unknown>,
        );
        const parsed = parseDeliverable(res?.deliverable);
        if (parsed) upsertDeliverablesInSignal([parsed]);
        return parsed;
      } catch {
        return null;
      }
    }
    const now = Date.now();
    const existing = deliverables().find((d) => d.path === input.path.trim());
    const local: DeliverableItem = {
      id: existing?.id ?? uid("deliv"),
      projectId: input.projectId ?? existing?.projectId ?? null,
      projectName: input.projectName ?? existing?.projectName ?? null,
      subAgentId: input.subAgentId ?? existing?.subAgentId ?? null,
      workerCode: input.workerCode ?? existing?.workerCode ?? null,
      title: input.title.trim(),
      summary: input.summary !== undefined ? (input.summary?.trim() || null) : (existing?.summary ?? null),
      path: input.path.trim(),
      kind: input.kind ?? existing?.kind ?? "other",
      status: "pending",
      viewedAt: null,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    upsertDeliverablesInSignal([local]);
    return local;
  }

  async function markDeliverableViewed(id: string): Promise<DeliverableItem | null> {
    const trimmed = id.trim();
    if (!trimmed) return null;
    const now = Date.now();
    let optimistic: DeliverableItem | null = null;
    deliverables.update((list) =>
      list.map((d) => {
        if (d.id !== trimmed) return d;
        optimistic = { ...d, viewedAt: now, updatedAt: now };
        return optimistic;
      }),
    );
    demoEchoRpc("deliverables.markViewed", { id: trimmed });
    if (!isDemoMode && connectionState() === "connected") {
      try {
        const res = await client.callRpc<{ deliverable?: unknown }>("deliverables.markViewed", {
          id: trimmed,
        });
        const parsed = parseDeliverable(res?.deliverable);
        if (parsed) {
          upsertDeliverablesInSignal([parsed]);
          return parsed;
        }
      } catch {
        // Keep optimistic state if RPC fails transiently
      }
    }
    return optimistic;
  }

  function resolveDeliverableBaseRoot(item: DeliverableItem): string | null {
    const list = projects();
    if (item.projectId) {
      const byId = list.find((p) => p.id === item.projectId);
      if (byId?.path?.trim()) return byId.path.trim();
    }
    if (item.projectName) {
      const targetName = item.projectName.trim().toLowerCase();
      const byName = list.find((p) => p.name.trim().toLowerCase() === targetName);
      if (byName?.path?.trim()) return byName.path.trim();
    }
    if (!item.projectId && !item.projectName && list.length === 1 && list[0]?.path?.trim()) {
      return list[0].path.trim();
    }
    return null;
  }

  async function openDeliverable(
    item: DeliverableItem,
    urlOpener: (url: string) => Promise<{ opened: boolean }> = openUrl,
  ): Promise<boolean> {
    const trimmed = item.path.trim();
    if (!trimmed) return false;
    let opened = false;
    if (/^https?:\/\//i.test(trimmed)) {
      try {
        const res = await urlOpener(trimmed);
        opened = Boolean(res?.opened);
      } catch {
        opened = false;
      }
    } else if (isShowcaseMode) {
      opened = await openLocalFilePreview(trimmed, {
        name: item.title,
        ...(item.projectId ? { sourceProjectId: item.projectId } : {}),
        ...(item.subAgentId ? { sourceAgentId: item.subAgentId } : {}),
      });
    } else {
      const resolvedPath = resolveDeliverableLocalPath(trimmed, resolveDeliverableBaseRoot(item));
      const openMode: FsOpenPathMode =
        item.kind === "web" || /\.(?:html?|xhtml)(?:[?#].*)?$/i.test(resolvedPath)
          ? "browser"
          : "open";
      opened = await openLocalFilePath(resolvedPath, openMode, {
        projectId: item.projectId,
        subAgentId: item.subAgentId,
        rawPath: trimmed,
      });
    }
    if (opened) {
      void markDeliverableViewed(item.id);
    }
    return opened;
  }

  async function revealDeliverable(item: DeliverableItem): Promise<boolean> {
    const trimmed = item.path.trim();
    if (!trimmed || /^https?:\/\//i.test(trimmed)) return false;
    const resolvedPath = resolveDeliverableLocalPath(trimmed, resolveDeliverableBaseRoot(item));
    return openLocalFilePath(resolvedPath, "reveal", {
      projectId: item.projectId,
      subAgentId: item.subAgentId,
      rawPath: trimmed,
    });
  }

  async function archiveDeliverable(id: string): Promise<DeliverableItem | null> {
    const trimmed = id.trim();
    if (!trimmed) return null;
    const now = Date.now();
    let optimistic: DeliverableItem | null = null;
    deliverables.update((list) =>
      list.map((d) => {
        if (d.id !== trimmed) return d;
        optimistic = { ...d, status: "archived", archivedAt: now, updatedAt: now };
        return optimistic;
      }),
    );
    demoEchoRpc("deliverables.archive", { id: trimmed });
    if (!isDemoMode && connectionState() === "connected") {
      try {
        const res = await client.callRpc<{ deliverable?: unknown }>("deliverables.archive", {
          id: trimmed,
        });
        const parsed = parseDeliverable(res?.deliverable);
        if (parsed) {
          upsertDeliverablesInSignal([parsed]);
          return parsed;
        }
      } catch {
        // Keep optimistic state
      }
    }
    return optimistic;
  }

  async function unarchiveDeliverable(id: string): Promise<DeliverableItem | null> {
    const trimmed = id.trim();
    if (!trimmed) return null;
    const now = Date.now();
    let optimistic: DeliverableItem | null = null;
    deliverables.update((list) =>
      list.map((d) => {
        if (d.id !== trimmed) return d;
        optimistic = { ...d, status: "pending", archivedAt: null, updatedAt: now };
        return optimistic;
      }),
    );
    demoEchoRpc("deliverables.unarchive", { id: trimmed });
    if (!isDemoMode && connectionState() === "connected") {
      try {
        const res = await client.callRpc<{ deliverable?: unknown }>("deliverables.unarchive", {
          id: trimmed,
        });
        const parsed = parseDeliverable(res?.deliverable);
        if (parsed) {
          upsertDeliverablesInSignal([parsed]);
          return parsed;
        }
      } catch {
        // Keep optimistic state
      }
    }
    return optimistic;
  }

  async function archiveAllDeliverables(projectId?: string): Promise<number> {
    const pid = projectId?.trim() || undefined;
    const now = Date.now();
    let count = 0;
    deliverables.update((list) =>
      list.map((d) => {
        if (d.status !== "pending") return d;
        if (pid && d.projectId !== pid) return d;
        count += 1;
        return { ...d, status: "archived", archivedAt: now, updatedAt: now };
      }),
    );
    demoEchoRpc("deliverables.archiveAll", pid ? { projectId: pid } : {});
    if (!isDemoMode && connectionState() === "connected") {
      try {
        const res = await client.callRpc<{ archivedCount?: number; deliverables?: unknown }>(
          "deliverables.archiveAll",
          pid ? { projectId: pid } : {},
        );
        if (Array.isArray(res?.deliverables)) {
          const parsed = res.deliverables
            .map(parseDeliverable)
            .filter((x): x is DeliverableItem => x !== null);
          if (parsed.length > 0) upsertDeliverablesInSignal(parsed);
        }
        return typeof res?.archivedCount === "number" ? res.archivedCount : count;
      } catch {
        // Keep optimistic state
      }
    }
    return count;
  }

  async function deleteDeliverable(id: string): Promise<boolean> {
    const trimmed = id.trim();
    if (!trimmed) return false;
    deliverables.update((list) => list.filter((d) => d.id !== trimmed));
    demoEchoRpc("deliverables.delete", { id: trimmed });
    if (!isDemoMode && connectionState() === "connected") {
      try {
        await client.callRpc<{ deleted: true; deliverableId: string }>("deliverables.delete", {
          id: trimmed,
        });
        return true;
      } catch {
        return false;
      }
    }
    return true;
  }

  /** Fetches a local image preview (PNG/JPG/WEBP/GIF/BMP/SVG/ICO) via daemon `fs.readFile` RPC. */
  async function readLocalImagePreview(
    filePath: string,
  ): Promise<{
    dataUrl?: string;
    content?: string;
    mimeType?: string;
    mtimeMs?: number;
    sizeBytes?: number;
  } | null> {
    if (isDemoMode || connectionState() !== "connected") return null;
    try {
      const res = await client.callRpc<{
        kind: "code" | "md" | "img" | "file";
        mimeType?: string;
        content?: string;
        dataUrl?: string;
        mtimeMs?: number;
        sizeBytes?: number;
      }>("fs.readFile", { path: filePath });
      if (res.kind !== "img") return null;
      return {
        dataUrl: res.dataUrl,
        content: res.content,
        mimeType: res.mimeType,
        ...(typeof res.mtimeMs === "number" && Number.isFinite(res.mtimeMs)
          ? { mtimeMs: res.mtimeMs }
          : {}),
        ...(typeof res.sizeBytes === "number" && Number.isFinite(res.sizeBytes)
          ? { sizeBytes: res.sizeBytes }
          : {}),
      };
    } catch {
      return null;
    }
  }

  /** Reads an image directly from the OS clipboard via daemon `clipboard.readImage` RPC (bypasses nsh PasteEvent size cap). */
  async function readClipboardImage(): Promise<ClipboardImageResult | null> {
    if (isDemoMode || connectionState() !== "connected") return null;
    try {
      return await client.callRpc<ClipboardImageResult>("clipboard.readImage", {}, 15_000);
    } catch {
      return null;
    }
  }

  /** Uploads an inline base64 attachment to daemon HTTP `/assets/uploads` (auto-transcodes BMP → PNG & bypasses WS 8 MiB cap). */
  async function uploadAttachment(att: ChatAttachment): Promise<ChatAttachment> {
    if (isDemoMode || connectionState() !== "connected") return att;
    if (!att.dataUrl || att.path || typeof client.uploadAttachment !== "function") return att;
    return await client.uploadAttachment(att);
  }

  let lightboxSeq = 0;

  function normalizeLightboxItem(item: ImageLightboxItem): ImageLightboxItem {
    const normalizedSrc =
      typeof item.src === "string" ? resolveLocalImageSrc(item.src) : item.src;
    const normalizedPath = item.path ? stripFileUriPath(item.path) : undefined;
    return {
      ...item,
      src: normalizedSrc,
      ...(normalizedPath ? { path: normalizedPath } : {}),
    };
  }

  function applyLightboxGallery(
    currentItem: ImageLightboxItem,
    rawGallery?: readonly ImageLightboxItem[],
  ) {
    if (!rawGallery || rawGallery.length === 0) {
      lightboxGallery.set([]);
      lightboxIndex.set(-1);
      return;
    }
    const deduped: ImageLightboxItem[] = [];
    const seen = new Set<string>();
    for (const entry of rawGallery) {
      const normalized = normalizeLightboxItem(entry);
      const key = lightboxItemKey(normalized);
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(normalized);
    }
    const idx = findLightboxItemIndex(deduped, currentItem);
    if (deduped.length <= 1 || idx < 0) {
      lightboxGallery.set([]);
      lightboxIndex.set(-1);
      return;
    }
    lightboxGallery.set(deduped);
    lightboxIndex.set(idx);
  }

  function openImageLightbox(item: ImageLightboxItem, gallery?: readonly ImageLightboxItem[]) {
    lightboxSeq += 1;
    const normalized = normalizeLightboxItem(item);
    applyLightboxGallery(normalized, gallery);
    lightboxImage.set(normalized);
  }

  function closeImageLightbox() {
    lightboxSeq += 1;
    lightboxImage.set(null);
    lightboxGallery.set([]);
    lightboxIndex.set(-1);
  }

  /** Fallback resolver when `<Image>` fails to load a local image path directly. */
  async function resolveLightboxFallback(filePath: string): Promise<string | null> {
    const plain = stripFileUriPath(filePath);
    if (!plain) return null;
    const rpcPreview = await readLocalImagePreview(plain);
    if (rpcPreview) {
      if (rpcPreview.content && (/\.svg$/i.test(plain) || rpcPreview.mimeType === "image/svg+xml")) {
        return tintSvgCurrentColorToDataUrl(rpcPreview.content, "#ECEFF4");
      }
      if (rpcPreview.dataUrl) {
        return rpcPreview.dataUrl;
      }
    }
    return readLocalImageAsDataUrl(plain);
  }

  /**
   * Unified site-wide entry for opening any local path, `file:///` URI, `data:image/`,
   * local HTTP URL, or bundled `ImageAsset` inside the borderless fullscreen `ImageLightbox`.
   * Opens immediately with a native `nsh 0.9.0` `<Image>`-compatible URL and asynchronously
   * validates disk `mtimeMs + size` (cache-busting `?v=` on `file:///` or refreshing `.ico`/`.svg`/`.bmp`
   * via daemon RPC / local disk) so overwritten same-name images always show the latest version.
   */
  async function openLocalImageLightbox(
    pathOrUrl: string,
    name?: string,
    preferredSrc?: string | ImageAsset,
    opts?: { signature?: string | null; gallery?: readonly ImageLightboxItem[] },
  ): Promise<void> {
    const trimmed = pathOrUrl.trim();
    if (!trimmed && !preferredSrc) return;

    const isRemoteOrData = /^(?:data:|https?:\/\/|asset:)/i.test(trimmed);
    const localPath = trimmed && !isRemoteOrData ? stripFileUriPath(trimmed) : undefined;
    const displayName =
      name?.trim() ||
      (localPath
        ? localPath.split(/[\\/]/).filter(Boolean).pop()
        : trimmed.split(/[?#]/)[0]?.split(/[\\/]/).filter(Boolean).pop()) ||
      "image";

    let initialSrc: string | ImageAsset;
    if (preferredSrc !== undefined) {
      initialSrc =
        typeof preferredSrc === "string" ? resolveLocalImageSrc(preferredSrc) : preferredSrc;
    } else if (isRemoteOrData) {
      initialSrc = trimmed;
    } else if (isDemoMode) {
      initialSrc = bundledImageAssetForName(displayName) ?? resolveLocalImageSrc(localPath ?? trimmed);
    } else {
      initialSrc = resolveLocalImageSrc(localPath ?? trimmed);
    }

    const item: ImageLightboxItem = {
      src: initialSrc,
      name: displayName,
      ...(localPath ? { path: localPath } : {}),
    };
    const seq = ++lightboxSeq;
    applyLightboxGallery(item, opts?.gallery);
    lightboxImage.set(item);

    if (!localPath || isDemoMode || typeof initialSrc !== "string") {
      return;
    }

    await refreshLightboxLocalImage(seq, localPath, displayName, initialSrc, opts?.signature);
  }

  async function refreshLightboxLocalImage(
    seq: number,
    localPath: string,
    displayName: string,
    initialSrc: string,
    signature?: string | null,
  ): Promise<void> {
    const diskSig = await statLocalFileSignature(localPath);
    if (seq !== lightboxSeq || !lightboxImage()) return;

    const isSpecialRpcFormat = /\.(?:ico|svg|bmp)$/i.test(localPath);
    const isInitialDataUrl = initialSrc.startsWith("data:");
    const isInitialFileUri = initialSrc.startsWith("file://");
    const signatureMatches = Boolean(diskSig && signature && signature === diskSig.token);

    if (isSpecialRpcFormat) {
      // Fresh data URL already matching current disk mtime+size -> zero redundant RPC.
      if (isInitialDataUrl && signatureMatches) {
        return;
      }
      if (connectionState() === "connected") {
        const preview = await readLocalImagePreview(localPath);
        if (seq !== lightboxSeq || !lightboxImage()) return;
        if (preview) {
          let upgraded: string | null = null;
          if (/\.(?:ico|bmp)$/i.test(localPath) && preview.dataUrl) {
            upgraded = preview.dataUrl;
          } else if (/\.svg$/i.test(localPath)) {
            if (preview.content && preview.content.includes("currentColor")) {
              upgraded = tintSvgCurrentColorToDataUrl(preview.content, "#ECEFF4");
            } else if (preview.dataUrl) {
              upgraded = preview.dataUrl;
            }
          }
          if (upgraded && upgraded !== initialSrc) {
            lightboxImage.set({
              src: upgraded,
              name: displayName,
              path: localPath,
            });
            return;
          }
        }
      }
      if (diskSig) {
        if (isInitialDataUrl && !signatureMatches) {
          const freshDataUrl = await readLocalImageAsDataUrl(localPath);
          if (seq !== lightboxSeq || !lightboxImage()) return;
          if (freshDataUrl && freshDataUrl !== initialSrc) {
            lightboxImage.set({
              src: freshDataUrl,
              name: displayName,
              path: localPath,
            });
            return;
          }
        }
        const versionedUri = resolveLocalImageSrc(localPath, diskSig.token);
        if (isInitialFileUri && versionedUri !== initialSrc) {
          lightboxImage.set({
            src: versionedUri,
            name: displayName,
            path: localPath,
          });
        }
      }
      return;
    }

    if (diskSig) {
      const versionedUri = resolveLocalImageSrc(localPath, diskSig.token);
      if (
        (isInitialFileUri && versionedUri !== initialSrc) ||
        (isInitialDataUrl && !signatureMatches)
      ) {
        lightboxImage.set({
          src: versionedUri,
          name: displayName,
          path: localPath,
        });
      }
    }
  }

  function navigateImageLightbox(delta: -1 | 1) {
    const list = untracked(lightboxGallery);
    const cur = untracked(lightboxIndex);
    if (list.length <= 1 || cur < 0) return;
    const nextIdx = stepLightboxIndex(cur, list.length, delta);
    if (nextIdx === cur) return;
    const nextItem = list[nextIdx];
    if (!nextItem) return;
    const seq = ++lightboxSeq;
    lightboxIndex.set(nextIdx);
    lightboxImage.set(nextItem);
    const localPath = nextItem.path?.trim();
    if (localPath && !isDemoMode && typeof nextItem.src === "string") {
      void refreshLightboxLocalImage(seq, localPath, nextItem.name, nextItem.src);
    }
  }

  /** Unified redirect: all image previews open in the borderless fullscreen `ImageLightbox`. */
  function openImagePreview(path: string, name: string, previewUrl?: string) {
    void openLocalImageLightbox(path, name, previewUrl);
  }

  /** Neutral-or-named sub-label for the user's own messages ("" when unset → no extra sub-label). */
  function userSubLabel(): string {
    return settings().userName;
  }

  /** Greeting prefix used by simulated agent replies (named when set, neutral「你好，」otherwise). */
  function userGreeting(): string {
    const name = settings().userName;
    return name ? `${name}，你好，` : "你好，";
  }

  /** How simulated agents refer to the user in-line: configured name, else neutral「你」. */
  function userRef(): string {
    return settings().userName || "你";
  }

  // 16ms Frame Coalescer for high-frequency PTY chunks (prevents per-char QuickJS/UI churn)
  // Retains buffered output until a Terminal listener mounts so initial ConPTY prompts are never dropped.
  const MAX_PTY_PENDING_CHARS = 64 * 1024;
  const ptyListeners = new Map<string, (chunk: string, opts?: { reset?: boolean }) => void>();
  const ptyPendingBuffers = new Map<string, { text: string; reset: boolean }>();
  const fallbackTakeoverByAgentId = signal<Record<string, boolean>>({});
  const ptyErrorByAgentId = signal<Record<string, string | null>>({});
  const ptyTakeoverPendingByAgentId = signal<Record<string, boolean>>({});
  const ptyTakeoverOpSeq = new Map<string, number>();
  let ptyFlushTimer: ReturnType<typeof setTimeout> | null = null;

  function flushPtyBuffers() {
    ptyFlushTimer = null;
    if (ptyPendingBuffers.size === 0) return;
    for (const [agentKey, pending] of Array.from(ptyPendingBuffers.entries())) {
      const listener = ptyListeners.get(agentKey);
      if (listener) {
        ptyPendingBuffers.delete(agentKey);
        if (pending.text.length > 0 || pending.reset) {
          listener(pending.text, pending.reset ? { reset: true } : undefined);
        }
      }
    }
  }

  function emitPtyChunk(agentKey: string, chunk: string, reset = false) {
    if (!chunk && !reset) return;
    const prev = ptyPendingBuffers.get(agentKey);
    let nextText = reset ? chunk : (prev?.text ?? "") + chunk;
    if (nextText.length > MAX_PTY_PENDING_CHARS) {
      nextText = nextText.slice(nextText.length - MAX_PTY_PENDING_CHARS);
    }
    ptyPendingBuffers.set(agentKey, {
      text: nextText,
      reset: reset || Boolean(prev?.reset),
    });
    if (!ptyFlushTimer) {
      ptyFlushTimer = setTimeout(flushPtyBuffers, 16);
    }
  }

  function resolvePtyAgentKey(subAgentId: string): string {
    const suffix = `:${subAgentId}`;
    for (const key of ptyListeners.keys()) {
      if (key.endsWith(suffix)) return key;
    }
    for (const proj of projects()) {
      if (proj.agents.some((a) => a.id === subAgentId) || `${proj.id}-main` === subAgentId) {
        return `${proj.id}:${subAgentId}`;
      }
    }
    return `${activeProjectId()}:${subAgentId}`;
  }

  // O(1) memoized provider lookup map (eliminates repeated .find() scans on every render)
  const providerMap = computed<Map<CliDriverId, CliProviderConfig>>(() => {
    const m = new Map<CliDriverId, CliProviderConfig>();
    for (const p of settings().providers) {
      m.set(p.id, p);
    }
    return m;
  });

  const enabledProviders = computed<CliProviderConfig[]>(() =>
    settings().providers.filter((p) => p.enabled && p.healthy),
  );

  function providerById(id: CliDriverId): CliProviderConfig {
    return providerMap().get(id) ?? settings().providers[0];
  }

  const activeProjects = computed<Project[]>(() =>
    projects().filter((p) => !p.archived),
  );

  const archivedProjects = computed<Project[]>(() =>
    projects().filter((p) => Boolean(p.archived)),
  );

  const EMPTY_FALLBACK_PROJECT: Project = createEmptySentinelProject();

  const hasProjects = computed<boolean>(() => projects().length > 0);

  const activeProject = computed<Project>(() => {
    const id = activeProjectId();
    const list = projects();
    return list.find((p) => p.id === id) ?? activeProjects()[0] ?? list[0] ?? EMPTY_FALLBACK_PROJECT;
  });

  // =========================================================================
  // V2 Single-Orchestrator State: Composer Injection & DEV Mode
  // =========================================================================
  const composerInjectedText = signal<string | null>(null);
  let composerDraftSetSeq = 0;
  const composerDraftSetRequest = signal<{ text: string; seq: number } | null>(null);
  let composerPendingQuoteSeq = 0;
  const composerPendingQuote = signal<{ text: string; sender?: string; seq: number } | null>(null);

  function injectComposerText(text: string) {
    composerInjectedText.set(text);
  }

  function clearComposerInjectedText() {
    composerInjectedText.set(null);
  }

  /** Idempotently replaces the active Composer draft (never appends). */
  function setComposerDraft(text: string) {
    composerDraftSetSeq += 1;
    composerDraftSetRequest.set({ text, seq: composerDraftSetSeq });
  }

  function clearComposerDraftRequest() {
    composerDraftSetRequest.set(null);
  }

  function queueComposerQuote(text: string, sender?: string) {
    const cleaned = text.trim();
    if (!cleaned) return;
    composerPendingQuoteSeq += 1;
    composerPendingQuote.set({ text: cleaned, sender, seq: composerPendingQuoteSeq });
  }

  function clearComposerPendingQuote() {
    composerPendingQuote.set(null);
  }

  function resolveDocumentTarget(doc: DocumentSourceDescriptor): DocumentTargetResolution {
    return resolveDocumentTargetAgent(doc, {
      projects: projects(),
      activeProjectId: activeProjectId(),
      talkLevel: talkLevel(),
      activeAgentId: activeAgent().id,
      globalMessages: globalState().messages,
    });
  }

  function sendDocumentToSession(input: {
    path: string;
    name?: string;
    line?: number;
    endLine?: number;
    selectedText?: string;
    sourceProjectId?: string;
    sourceAgentId?: string;
  }): DocumentTargetResolution {
    const target = resolveDocumentTarget({
      path: input.path,
      name: input.name,
      sourceProjectId: input.sourceProjectId,
      sourceAgentId: input.sourceAgentId,
    });
    const quoteText = formatDocumentQuoteForChat({
      path: input.path,
      name: input.name,
      line: input.line,
      endLine: input.endLine,
      selectedText: input.selectedText,
    });

    if (target.talkLevel === "agent" && target.projectId && target.agentId) {
      const alreadyOnTarget =
        talkLevel() === "agent" &&
        activeProjectId() === target.projectId &&
        activeAgent().id === target.agentId;
      if (!alreadyOnTarget) {
        selectSubAgent(target.projectId, target.agentId);
      }
      if (centerTab() !== "chat") {
        centerTab.set("chat");
      }
    } else {
      if (talkLevel() !== "global") {
        selectGlobalAnna();
      } else if (centerTab() !== "chat") {
        centerTab.set("chat");
      }
    }

    queueComposerQuote(quoteText, input.name);
    return target;
  }

  const isDevMode = computed<boolean>(() => {
    if (isShowcaseMode) return false;
    if (isAnnaDevMode()) return true;
    const info = daemonInfo();
    if (info && info.port !== 48219) {
      try {
        const home = process.env?.ANNA_HOME?.trim().toLowerCase() ?? "";
        if (home.includes(".anna-dev")) return true;
      } catch {
        // ignore
      }
    }
    return false;
  });

  // Active plugin agent sessions (tracked via `plugin.agent.turn` broadcast events for tray animation & close guard).
  const runningPluginSessions = signal<Record<string, string>>({});

  const runningTaskLabels = computed<string[]>(() => {
    const labels: string[] = [];
    const seen = new Set<string>();
    const pushLabel = (raw: string) => {
      const clean = raw.trim();
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      labels.push(clean);
    };
    if (isConversationStreaming("anna")) {
      pushLabel("ANNA");
    }
    for (const p of activeProjects()) {
      for (const a of p.agents) {
        if (
          !a.archived &&
          a.archivedAt == null &&
          !a.discarded &&
          !a.merged &&
          a.status !== "ok" &&
          isSubAgentActive(a)
        ) {
          pushLabel(a.code || a.taskTitle || a.id);
        }
      }
    }
    for (const label of Object.values(runningPluginSessions())) {
      pushLabel(label);
    }
    return labels;
  });

  const hasAnyRunningTask = computed<boolean>(() => runningTaskLabels().length > 0);

  const globalRunningCount = computed<number>(() => runningTaskLabels().length);

  /**
   * Authoritative count of live tasks that make an immediate self-update disruptive:
   * - Main orchestrator ANNA currently streaming / running
   * - Any non-archived/non-merged/non-discarded Worker in active projects with status
   *   `running` or `queued` (or actively streaming)
   * - Any running plugin agent session
   * - Any in-progress release packaging (`status === "packaging"`)
   * - Any daemon-reported live `runningTurns` or queued chat messages
   * - Fallback to `daemonStatus()` before project snapshot hydration completes
   */
  const activeUpdateTaskCount = computed<number>(() => {
    let count = 0;
    if (isConversationStreaming("anna")) {
      count += 1;
    }
    let hasRealProjects = false;
    for (const p of activeProjects()) {
      if (p.id === "__empty__") continue;
      hasRealProjects = true;
      for (const a of p.agents) {
        if (a.archived || a.archivedAt != null || a.discarded || a.merged) continue;
        if (
          a.status === "running" ||
          a.status === "queued" ||
          (a.status !== "ok" && isSubAgentActive(a))
        ) {
          count += 1;
        }
      }
    }
    count += Object.keys(runningPluginSessions()).length;
    for (const rel of releases()) {
      if (rel.status === "packaging") {
        count += 1;
      }
    }
    let queuedChatCount = 0;
    for (const items of Object.values(chatQueues())) {
      if (items.length > 0) queuedChatCount += 1;
    }
    const liveRunningTurns = auditStats().runningTurns.length;
    count = Math.max(count, liveRunningTurns);
    if (count === 0 && queuedChatCount > 0) {
      count = queuedChatCount;
    }
    if (count === 0 && !hasRealProjects) {
      const ds = daemonStatus();
      if (ds) {
        const dsCount = (ds.annaRunning ? 1 : 0) + (ds.runningWorkers?.length ?? 0);
        if (dsCount > 0) count = dsCount;
      }
    }
    return count;
  });

  const hasActiveUpdateTasks = computed<boolean>(() => activeUpdateTaskCount() > 0);

  // Memory management is unified inside ANNA CenterStage's "Memory" tab (no duplicate right sidebar).
  function showMemoryPane(projectId?: string | null) {
    batch(() => {
      talkLevel.set("global");
      if (projectId) {
        activeProjectId.set(projectId);
      }
      centerTab.set("memory");
    });
    if (projectId) {
      void loadProjectMemory(projectId);
    } else {
      void loadGlobalMemory();
    }
  }

  function toggleMemoryPane(projectId?: string | null) {
    if (centerTab() === "memory") {
      centerTab.set("chat");
      return;
    }
    showMemoryPane(projectId);
  }

  async function rollbackDirectSubAgent(
    subAgentId: string,
  ): Promise<{ ok: boolean; restoredCount?: number; removedNewCount?: number }> {
    if (isDemoMode) {
      projects.update((list) =>
        list.map((p) => ({
          ...p,
          agents: p.agents.map((a) =>
            a.id === subAgentId ? { ...a, hasDirectBackup: false, status: "discarded" as const } : a,
          ),
        })),
      );
      return { ok: true, restoredCount: 1, removedNewCount: 0 };
    }
    if (connectionState() !== "connected") return { ok: false };
    try {
      const res = await client.callRpc<{ ok: true; restoredCount: number; removedNewCount: number }>(
        "subagent.rollbackDirect",
        { subAgentId },
      );
      return { ok: true, restoredCount: res.restoredCount, removedNewCount: res.removedNewCount };
    } catch {
      return { ok: false };
    }
  }

  const mentionTargets = computed<MentionTargetItem[]>(() => {
    const projectItems: MentionTargetItem[] = [];
    const agentItems: MentionTargetItem[] = [];
    const used = new Set<string>(["anna"]);
    for (const p of activeProjects()) {
      const pHandle = p.handle || toHandle(p.name, p.id);
      const activeCount = p.agents.filter((a) => !a.discarded && !a.archived && !a.merged && a.status !== "ok").length;
      const shortPath = p.path ? p.path.replace(/\\/g, "/").split("/").filter(Boolean).slice(-2).join("/") : "";
      const projSub = [
        shortPath || p.path || "",
        activeCount > 0 ? `${activeCount} active` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      if (!used.has(pHandle)) {
        used.add(pHandle);
        projectItems.push({
          handle: pHandle,
          label: p.name,
          sublabel: projSub || p.handle || p.id,
          kind: "bot",
          avatarId: p.avatarId,
          logoUrl: p.logoMode === "monogram" ? null : (p.logoUrl ?? null),
          accentIndex: p.accentIndex,
          projectId: p.id,
          projectPath: p.path,
        });
      }
      for (const a of p.agents) {
        if (a.discarded || a.archived) continue;
        let aHandle = a.handle || toHandle(a.code, a.id);
        if (used.has(aHandle)) {
          aHandle = `${pHandle}-${aHandle}`;
        }
        used.add(aHandle);
        agentItems.push({
          handle: aHandle,
          label: `${a.code} · ${a.role}`,
          sublabel: `${p.name} · ${a.branch}`,
          kind: "agent",
          avatarId: p.avatarId,
          logoUrl: p.logoMode === "monogram" ? null : (p.logoUrl ?? null),
          accentIndex: p.accentIndex,
          projectId: p.id,
          agentId: a.id,
        });
      }
    }
    const annaItem: MentionTargetItem = {
      handle: globalState().handle || "anna",
      label: "ANNA",
      sublabel: "Global Orchestrator",
      kind: "anna",
    };
    return [...projectItems, ...agentItems, annaItem];
  });

  async function refreshSkills(projectId?: string) {
    if (connectionState() !== "connected") return;
    try {
      const res = await client.callRpc<{ skills?: SkillItem[] }>("skills.list", {
        ...(projectId ? { projectId } : {}),
      });
      if (Array.isArray(res?.skills)) {
        skills.set(res.skills);
      }
    } catch {
      // ignore transient offline errors
    }
  }

  const activeVisibleAgents = computed<SubAgent[]>(() =>
    activeProject().agents.filter((a) => !a.discarded && !a.archived),
  );

  const activeArchivedAgents = computed<SubAgent[]>(() =>
    activeProject().agents.filter((a) => !a.discarded && Boolean(a.archived)),
  );

  function createFallbackAgent(proj: Project): SubAgent {
    const code = proj.botKind === "ops" ? "OPS-MAIN" : "BOT-MAIN";
    return {
      id: `${proj.id}-main`,
      handle: toHandle(code, "bot-main"),
      code,
      taskTitle: proj.name,
      branch: "main",
      port: "+0",
      cliId: proj.captainCliId,
      cli: proj.captainCli,
      modelId: proj.captainModelId,
      thinking: proj.captainThinking,
      context: proj.captainContext,
      fast: proj.captainFast,
      status: "ok",
      takeover: Boolean(fallbackTakeoverByAgentId()[`${proj.id}-main`]),
      merged: false,
      arenaId: null,
      arenaSlot: null,
      parentSubAgentId: null,
      forkGeneration: 0,
      retryCount: 0,
      verifyPassed: null,
      verifyDurationMs: null,
      waitingOn: [],
      allowedPaths: [],
      stats: { add: 0, del: 0 },
      logs: [
        {
          id: `${proj.id}-log-0`,
          ts: nowHHMMSS(),
          tag: "acp",
          msg: `${proj.name} (${proj.captainCli}) 就绪`,
        },
      ],
      ptyInit: `\x1b[36mPS ${proj.path}>\x1b[0m # ${proj.name} ready\r\n`,
      directMessages: [],
      files: [],
    };
  }

  const activeAgent = computed<SubAgent>(() => {
    const proj = activeProject();
    const visible = proj.agents.filter((a) => !a.discarded && !a.archived);
    return (
      visible.find((a) => a.id === proj.selectedAgentId) ??
      visible[0] ??
      proj.agents[0] ??
      createFallbackAgent(proj)
    );
  });

  const activeArena = computed<ArenaRun | null>(() => {
    const proj = activeProject();
    const ag = activeAgent();
    if (!ag?.arenaId) return null;
    return proj.arenas.find((ar) => ar.id === ag.arenaId) ?? null;
  });

  const activeArenaCandidates = computed<SubAgent[]>(() => {
    const ar = activeArena();
    if (!ar) return [];
    const proj = activeProject();
    return proj.agents.filter((a) => a.arenaId === ar.id && !a.discarded);
  });

  const allPendingDecisions = computed<PendingDecisionRef[]>((prev) => {
    const raw: PendingDecisionRef[] = [];
    for (const proj of projects()) {
      for (const msg of proj.messages) {
        if (msg.kind === "decision" && msg.card && msg.card.status === "pending") {
          raw.push({ project: proj, card: msg.card });
        }
      }
    }
    const seenIds = new Set<string>();
    const seenLogical = new Set<string>();
    const dedupedReversed: PendingDecisionRef[] = [];
    for (let i = raw.length - 1; i >= 0; i -= 1) {
      const item = raw[i]!;
      if (seenIds.has(item.card.id)) continue;
      const logicalKey = `${item.project.id}\u0000${item.card.agentId ?? ""}\u0000${item.card.title.trim()}`;
      if (seenLogical.has(logicalKey)) continue;
      seenIds.add(item.card.id);
      seenLogical.add(logicalKey);
      dedupedReversed.push(item);
    }
    dedupedReversed.reverse();
    if (
      prev &&
      prev.length === dedupedReversed.length &&
      prev.every(
        (item, idx) =>
          item.card === dedupedReversed[idx]!.card &&
          item.project.id === dedupedReversed[idx]!.project.id &&
          item.project.name === dedupedReversed[idx]!.project.name,
      )
    ) {
      return prev;
    }
    return dedupedReversed;
  });

  const totalCostSpent = computed(() =>
    projects().reduce((sum, p) => sum + p.costSpent, 0),
  );

  function parseBudgetCliDrivers(raw: unknown): CliDriverId[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<CliDriverId>();
    const out: CliDriverId[] = [];
    for (const item of raw) {
      if (isCliDriverId(item)) {
        const id = item;
        if (!seen.has(id)) {
          seen.add(id);
          out.push(id);
        }
      }
    }
    return out;
  }

  function parseCliPricingTable(raw: unknown, base: CliPricingTable): CliPricingTable {
    const defaults = createDefaultCliPricing();
    const merged: CliPricingTable = { ...defaults, ...base };
    if (!raw || typeof raw !== "object") return merged;
    for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
      if (!val || typeof val !== "object") continue;
      const rec = val as Record<string, unknown>;
      const fallback: CliPricingEntry = merged[key] ?? defaults.claude!;
      const numOr = (v: unknown, fb: number) =>
        typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : fb;
      merged[key] = {
        inputPerMillion: numOr(rec.inputPerMillion, fallback.inputPerMillion),
        outputPerMillion: numOr(rec.outputPerMillion, fallback.outputPerMillion),
        cacheReadPerMillion: numOr(rec.cacheReadPerMillion, fallback.cacheReadPerMillion),
        cacheWritePerMillion: numOr(rec.cacheWritePerMillion, fallback.cacheWritePerMillion),
      };
    }
    return merged;
  }

  const totalCostBudget = computed(
    () => settings().guardrails.globalBudgetLimitUsd ?? settings().guardrails.globalBudgetUsd,
  );

  const activeExecutionPlan = computed<ExecutionPlanStep[]>(() => {
    const proj = activeProject();
    return proj.agents
      .filter((a) => !a.discarded)
      .map((a) => ({
        id: a.id,
        agentId: a.id,
        code: a.code,
        role: "",
        title: a.taskTitle,
        branch: a.branch,
        cli: `${a.cli} · ${a.modelId}`,
        status: a.merged ? "ok" : a.status,
        waitingOnCodes: a.waitingOn,
        arenaId: a.arenaId,
      }));
  });

  const activeModelSelection = computed<ModelSelection>(() => {
    const level = talkLevel();
    if (level === "global") {
      const g = globalState();
      return { cli: g.cliId, modelId: g.modelId, thinking: g.thinking, context: g.context, fast: g.fast };
    }
    const a = activeAgent();
    return { cli: a.cliId, modelId: a.modelId, thinking: a.thinking, context: a.context, fast: a.fast };
  });

  // O(1) memoized pending decision count map per project (matches deduped allPendingDecisions)
  const pendingCountByProject = computed<Map<string, number>>(() => {
    const m = new Map<string, number>();
    for (const item of allPendingDecisions()) {
      m.set(item.project.id, (m.get(item.project.id) ?? 0) + 1);
    }
    return m;
  });

  function projectPendingCount(projectId: string): number {
    return pendingCountByProject().get(projectId) ?? 0;
  }

  function updateProject(projectId: string, updater: (p: Project) => Project) {
    projects.update((list) => {
      let changed = false;
      const next = list.map((p) => {
        if (p.id !== projectId) return p;
        const updated = updater(p);
        if (updated !== p) changed = true;
        return updated;
      });
      return changed ? next : list;
    });
  }

  const chatHistoryState = signal<Record<string, ChatHistoryPageState>>({});

  const activeHistoryKey = computed<string | null>(() => {
    const level = talkLevel();
    if (level === "global") return "anna";
    if (level === "agent") {
      const aid = activeAgent().id;
      return aid ? `subagent:${aid}` : null;
    }
    return null;
  });

  const activeChatHistoryState = computed<ChatHistoryPageState>(() => {
    const key = activeHistoryKey();
    if (!key) return EMPTY_CHAT_HISTORY_STATE;
    return chatHistoryState()[key] ?? EMPTY_CHAT_HISTORY_STATE;
  });

  function chatHistoryStateFor(level: TalkLevel): ChatHistoryPageState {
    const key =
      level === "global" ? "anna" : activeAgent().id ? `subagent:${activeAgent().id}` : null;
    if (!key) return EMPTY_CHAT_HISTORY_STATE;
    return chatHistoryState()[key] ?? EMPTY_CHAT_HISTORY_STATE;
  }

  async function loadChatHistory(opts: {
    channel: "anna" | "sub_agent";
    projectId?: string;
    subAgentId?: string;
    loadOlder?: boolean;
    limit?: number;
  }): Promise<boolean> {
    if (isDemoMode || connectionState() !== "connected") return false;
    const { channel, projectId, subAgentId } = opts;
    if ((channel as string) === "project") {
      return false;
    }
    if (channel === "sub_agent" && (!projectId || !subAgentId)) {
      return false;
    }
    const key = channel === "anna" ? "anna" : `subagent:${subAgentId}`;
    const prev = chatHistoryState()[key] ?? EMPTY_CHAT_HISTORY_STATE;
    if (prev.loading) return false;

    const loadOlder = Boolean(opts.loadOlder);
    let beforeSeqId: number | undefined;
    if (loadOlder) {
      let existingList: ChatMessage[] = [];
      if (channel === "anna") {
        existingList = globalState().messages;
      } else {
        existingList =
          projects()
            .find((p) => p.id === projectId)
            ?.agents.find((a) => a.id === subAgentId)?.directMessages ?? [];
      }
      const cursor = prev.oldestSeqId ?? minSeqIdOfMessages(existingList);
      if (!cursor || cursor <= 1) {
        chatHistoryState.update((m) => ({
          ...m,
          [key]: { ...prev, loaded: true, loading: false, hasMore: false },
        }));
        return false;
      }
      beforeSeqId = cursor;
    }

    const limit = Math.min(Math.max(opts.limit ?? 200, 1), 200);
    chatHistoryState.update((m) => ({
      ...m,
      [key]: { ...prev, loading: true },
    }));

    try {
      const rpcParams: Record<string, unknown> = {
        channel,
        limit,
        ...(projectId ? { projectId } : {}),
        ...(subAgentId ? { subAgentId } : {}),
        ...(beforeSeqId !== undefined ? { beforeSeqId } : {}),
      };
      const res = await client.callRpc<{
        messages?: Array<Record<string, unknown>>;
        hasMore?: boolean;
      }>("chat.history", rpcParams, 15_000);
      const rawMessages = Array.isArray(res?.messages) ? res.messages : [];
      const mapped = rawMessages.map((m) => mapServerMessage(m));
      const batchMinSeq = minSeqIdOfMessages(mapped);
      const rpcHasMore = Boolean(res?.hasMore);

      batch(() => {
        if (mapped.length > 0) {
          if (channel === "anna") {
            globalState.update((g) => {
              const merged = mergeChatHistoryMessages(g.messages, mapped);
              return merged === g.messages ? g : { ...g, messages: merged };
            });
          } else if (channel === "sub_agent" && projectId && subAgentId) {
            updateProject(projectId, (p) => {
              let agentChanged = false;
              const nextAgents = p.agents.map((a) => {
                if (a.id !== subAgentId) return a;
                const merged = mergeChatHistoryMessages(a.directMessages, mapped);
                if (merged === a.directMessages) return a;
                agentChanged = true;
                return { ...a, directMessages: merged };
              });
              return agentChanged ? { ...p, agents: nextAgents } : p;
            });
          }
        }

        chatHistoryState.update((m) => {
          const cur = m[key] ?? EMPTY_CHAT_HISTORY_STATE;
          let nextOldest = cur.oldestSeqId;
          let nextHasMore = cur.hasMore;
          if (loadOlder) {
            nextOldest =
              batchMinSeq !== null
                ? cur.oldestSeqId === null
                  ? batchMinSeq
                  : Math.min(cur.oldestSeqId, batchMinSeq)
                : cur.oldestSeqId;
            nextHasMore = mapped.length > 0 ? rpcHasMore : false;
          } else if (
            cur.loaded &&
            cur.oldestSeqId !== null &&
            batchMinSeq !== null &&
            cur.oldestSeqId < batchMinSeq
          ) {
            // Preserve earlier pagination cursor if the user already paged further back.
            nextOldest = cur.oldestSeqId;
            nextHasMore = cur.hasMore;
          } else {
            nextOldest = batchMinSeq ?? cur.oldestSeqId;
            nextHasMore = rpcHasMore;
          }
          return {
            ...m,
            [key]: {
              loaded: true,
              loading: false,
              hasMore: nextHasMore,
              oldestSeqId: nextOldest,
            },
          };
        });
      });
      return true;
    } catch {
      chatHistoryState.update((m) => {
        const cur = m[key] ?? EMPTY_CHAT_HISTORY_STATE;
        return {
          ...m,
          [key]: { ...cur, loading: false },
        };
      });
      return false;
    }
  }

  function loadAnnaHistory(opts?: { loadOlder?: boolean; limit?: number }): Promise<boolean> {
    return loadChatHistory({
      channel: "anna",
      loadOlder: opts?.loadOlder,
      limit: opts?.limit ?? 200,
    });
  }

  function loadSubAgentHistory(
    projectId: string,
    subAgentId: string,
    opts?: { loadOlder?: boolean; limit?: number },
  ): Promise<boolean> {
    return loadChatHistory({
      channel: "sub_agent",
      projectId,
      subAgentId,
      loadOlder: opts?.loadOlder,
      limit: opts?.limit ?? 200,
    });
  }

  function loadActiveConversationHistory(opts?: { loadOlder?: boolean; limit?: number }): Promise<boolean> {
    const level = talkLevel();
    if (level === "global") return loadAnnaHistory(opts);
    if (level === "agent") {
      const pid = activeProjectId();
      const aid = activeAgent().id;
      if (!pid || !aid) return Promise.resolve(false);
      return loadSubAgentHistory(pid, aid, opts);
    }
    return Promise.resolve(false);
  }

  function loadActiveChatOlderHistory(): Promise<boolean> {
    return loadActiveConversationHistory({ loadOlder: true, limit: 200 });
  }

  function loadChatOlderHistoryFor(level: TalkLevel): Promise<boolean> {
    if (level === "global") return loadAnnaHistory({ loadOlder: true, limit: 200 });
    const proj = activeProject();
    const ag = activeAgent();
    if (!proj.id || !ag.id) return Promise.resolve(false);
    return loadSubAgentHistory(proj.id, ag.id, { loadOlder: true, limit: 200 });
  }

  /**
   * C-050 · No inline Base64 resident in chat history: once an attachment lives on disk (`path`,
   * after the HTTP upload), every message copy holding it drops its `data:` payload and points at
   * the local file instead, so a pasted screenshot is not kept as a multi-MB string per message.
   */
  function releaseInlineAttachmentCopies(atts: ChatAttachment[]): void {
    const slim = new Map<string, ChatAttachment>();
    for (const att of atts) {
      if (!att.path || !att.id) continue;
      const inlinePreview = typeof att.previewUrl === "string" && att.previewUrl.startsWith("data:");
      if (!att.dataUrl && !inlinePreview) {
        slim.set(att.id, att);
        continue;
      }
      const { dataUrl: _inline, ...rest } = att;
      slim.set(att.id, { ...rest, previewUrl: inlinePreview ? toFileUri(att.path) : att.previewUrl });
    }
    if (slim.size === 0) return;
    const swap = (list: ChatMessage[]): ChatMessage[] | null => {
      let touched = false;
      const next = list.map((m) => {
        if (!m.attachments?.some((a) => slim.has(a.id))) return m;
        touched = true;
        return { ...m, attachments: m.attachments.map((a) => slim.get(a.id) ?? a) };
      });
      return touched ? next : null;
    };
    batch(() => {
      const g = swap(globalState().messages);
      if (g) globalState.update((cur) => ({ ...cur, messages: swap(cur.messages) ?? cur.messages }));
      const list = projects();
      let changed = false;
      const nextProjects = list.map((p) => {
        let pChanged = false;
        const agents = p.agents.map((a) => {
          const d = swap(a.directMessages);
          if (!d) return a;
          pChanged = true;
          return { ...a, directMessages: d };
        });
        if (!pChanged) return p;
        changed = true;
        return { ...p, agents };
      });
      if (changed) projects.set(nextProjects);
    });
  }

  function pruneInactiveConversationMessages() {
    if (isDemoMode || connectionState() !== "connected") return;
    const level = talkLevel();
    const curProjId = activeProjectId();
    const curAgentId = level === "agent" ? activeAgent().id : "";
    const list = projects();
    let changed = false;
    const cursorUpdates: Record<string, number | null> = {};

    const nextProjects = list.map((p) => {
      let projChanged = false;
      const nextAgents = p.agents.map((a) => {
        if (level === "agent" && p.id === curProjId && a.id === curAgentId) {
          return a;
        }
        const isArchived = Boolean(
          a.archived || a.archivedAt || a.merged || a.status === "discarded",
        );
        const retain = isArchived
          ? ARCHIVED_WORKER_MESSAGE_RETAIN
          : INACTIVE_WORKER_MESSAGE_RETAIN;
        if (a.directMessages.length <= retain) return a;
        const trimmed = trimPersistedMessageList(a.directMessages, retain);
        if (trimmed.trimmedCount <= 0) return a;
        projChanged = true;
        changed = true;
        cursorUpdates[`subagent:${a.id}`] = trimmed.oldestKeptSeqId;
        return { ...a, directMessages: trimmed.messages };
      });
      return projChanged ? { ...p, agents: nextAgents } : p;
    });

    // ANNA's own conversation: trimmed to its resident window while a Worker session is in front,
    // or when it outgrew twice the window (a very long live session), never mid-reading-history.
    let nextGlobalMessages: ChatMessage[] | null = null;
    const annaMessages = globalState().messages;
    const annaHistory = chatHistoryState()["anna"] ?? EMPTY_CHAT_HISTORY_STATE;
    if (
      !annaHistory.loading &&
      annaMessages.length > ANNA_RESIDENT_MESSAGE_WINDOW &&
      (level !== "global" || annaMessages.length > ANNA_RESIDENT_MESSAGE_WINDOW * 2)
    ) {
      const trimmed = trimPersistedMessageList(annaMessages, ANNA_RESIDENT_MESSAGE_WINDOW);
      if (trimmed.trimmedCount > 0) {
        nextGlobalMessages = trimmed.messages;
        cursorUpdates["anna"] = trimmed.oldestKeptSeqId;
        changed = true;
      }
    }

    if (!changed) return;
    batch(() => {
      if (nextGlobalMessages) {
        const kept = nextGlobalMessages;
        globalState.update((g) => ({ ...g, messages: kept }));
      }
      if (nextProjects.some((p, i) => p !== list[i])) projects.set(nextProjects);
      chatHistoryState.update((m) => {
        const next = { ...m };
        for (const [key, oldestSeqId] of Object.entries(cursorUpdates)) {
          const prev = next[key] ?? EMPTY_CHAT_HISTORY_STATE;
          next[key] = {
            loaded: oldestSeqId !== null ? prev.loaded : false,
            loading: prev.loading,
            hasMore: true,
            oldestSeqId: oldestSeqId !== null ? oldestSeqId : null,
          };
        }
        return next;
      });
    });
  }

  function setBriefingProjectFilter(projectId: string | null) {
    briefingProjectFilter.set(projectId && projectId.trim() ? projectId : null);
  }

  function selectGlobalAnna() {
    batch(() => {
      if (activeRemotePeerCenterId() !== null) {
        activeRemotePeerCenterId.set(null);
      }
      if (diffCommitSha() !== null) {
        diffCommitSha.set(null);
      }
      if (talkLevel() !== "global") {
        talkLevel.set("global");
      }
      if (centerTab() !== "chat") {
        centerTab.set("chat");
      }
      pruneInactiveConversationMessages();
    });
    // ANNA's main timeline stays live-synced via WS `chat.message` events and resets
    // `chatHistoryState` on reconnect, so skip redundant 200-message RPCs when already hydrated.
    if (!chatHistoryState()["anna"]?.loaded) {
      void loadAnnaHistory({ limit: 200 });
    }
  }

  /**
   * Two-layer architecture: entering/focusing a project opens its Worker Board & progress in
   * RightPane while keeping all user chat strictly consolidated in ANNA's global session
   * (never opens a separate Project Orchestrator chat or fetches `channel: "project"`).
   */
  function selectProjectWorkspace(projectId: string) {
    batch(() => {
      if (activeRemotePeerCenterId() !== null) {
        activeRemotePeerCenterId.set(null);
      }
      if (diffCommitSha() !== null) {
        diffCommitSha.set(null);
      }
      if (activeProjectId() !== projectId) {
        activeProjectId.set(projectId);
      }
      if (talkLevel() !== "global") {
        talkLevel.set("global");
      }
      briefingProjectFilter.set(projectId);
      rightView.set({ kind: "overview" });
      setRightPaneOpenAnimated(true);
      pruneInactiveConversationMessages();
    });
    void refreshSkills(projectId);
  }

  function selectSubAgent(projectId: string, agentId: string) {
    batch(() => {
      if (activeRemotePeerCenterId() !== null) {
        activeRemotePeerCenterId.set(null);
      }
      if (diffCommitSha() !== null) {
        diffCommitSha.set(null);
      }
      if (activeProjectId() !== projectId) {
        activeProjectId.set(projectId);
      }
      updateProject(projectId, (p) =>
        p.selectedAgentId === agentId && p.selectedFileIdx === 0
          ? p
          : {
              ...p,
              selectedAgentId: agentId,
              selectedFileIdx: 0,
            },
      );
      if (talkLevel() !== "agent") {
        talkLevel.set("agent");
      }
      pruneInactiveConversationMessages();
    });
    // Hydrate persisted sub-agent chat history on first visit (or after reconnect clears
    // `chatHistoryState`); warm revisits render local live-synced messages immediately without
    // refetching & re-pruning 200 historical messages on every round-trip.
    if (!chatHistoryState()[`subagent:${agentId}`]?.loaded) {
      void loadSubAgentHistory(projectId, agentId, { limit: 200 });
    }
  }

  function selectDiffFile(projectId: string, index: number) {
    updateProject(projectId, (p) => ({ ...p, selectedFileIdx: index }));
  }

  function setRightPaneOpenAnimated(nextOpen: boolean) {
    // Driven directly by SlideSidePane's 60fps edge-flush push/pull glide (avoid competing LayoutAnimation)
    rightPaneOpen.set(nextOpen);
  }

  function toggleRightPane() {
    setRightPaneOpenAnimated(!rightPaneOpen());
  }

  function collapseRightPane() {
    setRightPaneOpenAnimated(false);
  }

  function showOverviewView() {
    batch(() => {
      rightView.set({ kind: "overview" });
      setRightPaneOpenAnimated(true);
    });
  }

  function openRemotePeerView(
    peerId: string,
    opts?: { target?: RemotePeerDisplayTarget },
  ) {
    const pid = peerId.trim();
    if (!pid) return;
    const peer = untracked(remotePeers).find((p) => p.id === pid);
    const prefs = normalizeRemotePeerDisplayPrefs(peer?.displayPrefs);
    const target: RemotePeerDisplayTarget = opts?.target ?? prefs.displayTarget;
    batch(() => {
      if (target === "center") {
        activeRemotePeerCenterId.set(pid);
        if (centerTab() !== "chat") {
          centerTab.set("chat");
        }
        const rv = rightView();
        if (rv.kind === "remote_peer" && rv.peerId === pid) {
          rightView.set({ kind: "overview" });
        }
      } else {
        if (activeRemotePeerCenterId() === pid) {
          activeRemotePeerCenterId.set(null);
        }
        rightView.set({ kind: "remote_peer", peerId: pid });
        setRightPaneOpenAnimated(true);
      }
    });
  }

  function closeRemotePeerCenter() {
    if (activeRemotePeerCenterId() !== null) {
      activeRemotePeerCenterId.set(null);
    }
  }

  function openReleaseTimelineView(projectId: string, initialChannel?: string | null) {
    const pid = projectId.trim();
    if (!pid) return;
    batch(() => {
      rightView.set({
        kind: "release_timeline",
        projectId: pid,
        initialChannel: initialChannel?.trim() || null,
      });
      setRightPaneOpenAnimated(true);
    });
  }

  function openReleaseMatrixView(projectId: string, initialChannel?: string | null) {
    const pid = projectId.trim();
    if (!pid) return;
    batch(() => {
      rightView.set({
        kind: "release_matrix",
        projectId: pid,
        initialChannel: initialChannel?.trim() || null,
      });
      setRightPaneOpenAnimated(true);
    });
  }

  function toggleOverviewPane() {
    batch(() => {
      if (rightPaneOpen()) {
        setRightPaneOpenAnimated(false);
      } else {
        rightView.set({ kind: "overview" });
        setRightPaneOpenAnimated(true);
      }
    });
  }

  function toggleCalendarPane() {
    batch(() => {
      if (rightPaneOpen() && rightView().kind === "calendar") {
        rightView.set({ kind: "overview" });
      } else {
        rightView.set({ kind: "calendar" });
        setRightPaneOpenAnimated(true);
      }
    });
  }

  function toggleAuditPane() {
    batch(() => {
      if (rightPaneOpen() && rightView().kind === "audit") {
        rightView.set({ kind: "overview" });
      } else {
        rightView.set({ kind: "audit" });
        setRightPaneOpenAnimated(true);
      }
    });
  }

  function subscribeScratchpadEvents(listener: (event: ScratchpadIncomingEvent) => void): () => void {
    scratchpadEventListeners.add(listener);
    return () => {
      scratchpadEventListeners.delete(listener);
    };
  }

  function dispatchScratchpadEvent(event: ScratchpadIncomingEvent): void {
    for (const listener of [...scratchpadEventListeners]) {
      try {
        listener(event);
      } catch (err) {
        console.warn("[anna] scratchpad event listener threw:", err);
      }
    }
  }

  function subscribeLiveAssistantMessages(
    listener: (event: LiveAssistantMessageEvent) => void,
  ): () => void {
    liveAssistantMessageListeners.add(listener);
    return () => {
      liveAssistantMessageListeners.delete(listener);
    };
  }

  function dispatchLiveAssistantMessage(event: LiveAssistantMessageEvent): void {
    for (const listener of [...liveAssistantMessageListeners]) {
      try {
        listener(event);
      } catch (err) {
        console.warn("[anna] live assistant message listener threw:", err);
      }
    }
  }

  const pluginsOpen = computed(() => rightPaneOpen() && rightView().kind === "plugin");
  /** Id of the plugin the right pane shows now (`null`: none / launcher / other view). */
  const activePluginId = computed(() => {
    const v = rightView();
    return rightPaneOpen() && v.kind === "plugin" ? v.pluginId : null;
  });

  /** TopBar plugin slot: 1st press opens that plugin, 2nd press returns to Briefing (pane stays open). */
  function togglePluginView(pluginId: string) {
    batch(() => {
      if (activePluginId() === pluginId) {
        rightView.set({ kind: "overview" });
      } else {
        rightView.set({ kind: "plugin", pluginId });
        setRightPaneOpenAnimated(true);
      }
    });
  }

  /** Shows a plugin (or the launcher for `null`) in the right pane. */
  function openPluginView(pluginId: string | null) {
    batch(() => {
      rightView.set({ kind: "plugin", pluginId });
      setRightPaneOpenAnimated(true);
    });
  }

  let pluginFileOpener: {
    canHandle: (filePath: string) => boolean;
    open: (filePath: string) => Promise<boolean>;
  } | null = null;

  function registerPluginFileOpener(
    handler: {
      canHandle: (filePath: string) => boolean;
      open: (filePath: string) => Promise<boolean>;
    } | null,
  ): () => void {
    pluginFileOpener = handler;
    return () => {
      if (pluginFileOpener === handler) {
        pluginFileOpener = null;
      }
    };
  }

  function hasPluginFileAssociation(filePath: string): boolean {
    if (!pluginFileOpener) return false;
    try {
      return pluginFileOpener.canHandle(filePath);
    } catch {
      return false;
    }
  }

  async function tryOpenFileWithPlugin(filePath: string): Promise<boolean> {
    if (!pluginFileOpener) return false;
    try {
      return await pluginFileOpener.open(filePath);
    } catch {
      return false;
    }
  }
  function addCalendarEvent(params: Parameters<typeof calendarExt.addCalendarEvent>[0]) {
    calendarExt.addCalendarEvent(params);
  }

  function toggleCalendarEvent(eventId: string) {
    calendarEvents.update((list) =>
      list.map((ev) => (ev.id === eventId ? { ...ev, done: !ev.done } : ev)),
    );
    client.sendRpc("calendar.toggleEvent", { eventId });
  }

  function deleteCalendarEvent(eventId: string) {
    calendarEvents.update((list) => list.filter((ev) => ev.id !== eventId));
    calendarExt.forgetCalendarEvent(eventId);
    client.sendRpc("calendar.deleteEvent", { eventId });
  }

  function updateGlobalAvatar(avatarUrl: string | null) {
    globalState.update((g) => ({ ...g, customAvatarUrl: avatarUrl }));
    if (avatarUrl) {
      void Storage.setItem(ANNA_AVATAR_KEY, avatarUrl).catch(() => {});
    } else {
      void Storage.removeItem(ANNA_AVATAR_KEY).catch(() => {});
    }
    client.sendRpc("global.updateAvatar", { avatarUrl });
  }

  function showDiffView(
    commitSha?: string | null,
    opts?: { returnTo?: DiffReturnTarget | null },
  ) {
    const cleanSha = typeof commitSha === "string" && commitSha.trim() ? commitSha.trim() : null;
    const cur = untracked(rightView);
    let returnTo: DiffReturnTarget | null = opts?.returnTo ?? null;
    if (returnTo === null && opts?.returnTo === undefined) {
      if (cur.kind === "release_timeline") {
        returnTo = {
          kind: "release_timeline",
          projectId: cur.projectId,
          initialChannel: cur.initialChannel ?? null,
        };
      } else if (cur.kind === "release_matrix") {
        returnTo = {
          kind: "release_matrix",
          projectId: cur.projectId,
          initialChannel: cur.initialChannel ?? null,
        };
      }
    }
    batch(() => {
      diffCommitSha.set(cleanSha);
      rightView.set(returnTo ? { kind: "diff", returnTo } : { kind: "diff" });
      setRightPaneOpenAnimated(true);
    });
  }

  function returnFromDiffView() {
    const rv = untracked(rightView);
    if (rv.kind === "side_chat") {
      collapseSideChatPane();
      return;
    }
    if (rv.kind === "diff" && rv.returnTo) {
      if (rv.returnTo.kind === "release_timeline") {
        openReleaseTimelineView(rv.returnTo.projectId, rv.returnTo.initialChannel ?? null);
        return;
      }
      if (rv.returnTo.kind === "release_matrix") {
        openReleaseMatrixView(rv.returnTo.projectId, rv.returnTo.initialChannel ?? null);
        return;
      }
    }
    showOverviewView();
  }

  function rememberNonSideRightView() {
    const cur = untracked(rightView);
    if (cur.kind !== "side_chat") {
      lastNonSideRightView = cur;
      lastNonSideRightPaneOpen = untracked(rightPaneOpen);
    }
  }

  function requestSideChatFocus() {
    sideChatFocusSeq.update((n) => n + 1);
  }

  /**
   * Opens RightPane into the full `side_chat` view (creating `#1` when `ensureThread` is set and
   * zero threads exist). Never destroys threads.
   */
  async function openSideChatPane(opts?: {
    ensureThread?: boolean;
    parentConversationKey?: string;
    selectThreadId?: string;
  }) {
    rememberNonSideRightView();
    batch(() => {
      if (opts?.selectThreadId) {
        sideThreads.selectSideThread(opts.selectThreadId, opts.parentConversationKey);
      }
      rightView.set({ kind: "side_chat" });
      setRightPaneOpenAnimated(true);
    });
    if (opts?.ensureThread && untracked(sideThreads.allSideThreads).length === 0) {
      const parentKey =
        opts.parentConversationKey?.trim() || untracked(activeQueueKey) || "anna:global";
      const created = await sideThreads.createSideThread({ parentConversationKey: parentKey });
      if (!created && untracked(sideThreads.allSideThreads).length === 0) {
        collapseSideChatPane();
        return null;
      }
      requestSideChatFocus();
      return created;
    }
    requestSideChatFocus();
    return untracked(sideThreads.focusedSideThread);
  }

  /**
   * Shrinks/collapses SideChat out of RightPane without destroying any threads (keeps them alive
   * and accessible via the cross-page collapsed nav pill in TopBar).
   */
  function collapseSideChatPane() {
    batch(() => {
      if (untracked(rightView).kind === "side_chat") {
        rightView.set(
          lastNonSideRightView.kind === "side_chat" ? { kind: "overview" } : lastNonSideRightView,
        );
      }
      if (!lastNonSideRightPaneOpen) {
        setRightPaneOpenAnimated(false);
      }
    });
  }

  /** Toggles RightPane `side_chat` open/collapsed (never destroys live threads). */
  async function toggleSideChatPane() {
    if (untracked(sideChatOpen)) {
      collapseSideChatPane();
      return;
    }
    await openSideChatPane({ ensureThread: true });
  }

  /** Closes and immediately destroys a single side thread; exits `side_chat` when the last one is gone. */
  async function closeSideChatThread(threadId: string) {
    await sideThreads.closeSideThread(threadId);
    if (untracked(sideThreads.allSideThreads).length === 0 && untracked(rightView).kind === "side_chat") {
      collapseSideChatPane();
    }
  }

  /** Closes and immediately destroys ALL live side threads and exits RightPane `side_chat`. */
  async function closeAndDestroySideChat() {
    await sideThreads.closeAllSideThreads();
    if (untracked(rightView).kind === "side_chat") {
      collapseSideChatPane();
    }
  }

  /**
   * Handles `/side` or `/side <question>` invoked from the main ChatView Composer:
   * opens RightPane `side_chat`, reuses an empty idle thread for this conversation or creates a
   * new parallel thread, forwards any pending quotes/attachments, and never touches `chat.send`.
   */
  async function openSideChatFromSlash(
    query: string,
    quotes?: readonly { id?: string; text: string; sender?: string }[],
    attachments?: readonly ChatAttachment[],
  ) {
    const parentKey = untracked(activeQueueKey) || "anna:global";
    rememberNonSideRightView();
    batch(() => {
      rightView.set({ kind: "side_chat" });
      setRightPaneOpenAnimated(true);
    });

    const existingActive = untracked(sideThreads.activeSideThread);
    let target =
      existingActive && existingActive.messages.length === 0 && existingActive.status === "idle"
        ? existingActive
        : null;
    if (!target) {
      target = await sideThreads.createSideThread({ parentConversationKey: parentKey });
    } else {
      sideThreads.selectSideThread(target.id, parentKey);
    }
    if (!target) {
      if (untracked(sideThreads.allSideThreads).length === 0) {
        collapseSideChatPane();
      }
      return;
    }

    const normalizedQuotes = (quotes ?? [])
      .map((q, idx) => ({
        id: q.id || `sq-${Date.now()}-${idx}`,
        text: q.text.trim(),
        ...(q.sender ? { sender: q.sender } : {}),
      }))
      .filter((q) => q.text.length > 0);
    const normalizedAttachments = attachments ? [...attachments] : [];

    if (query.trim().length > 0) {
      await sideThreads.sendSideThreadMessage({
        threadId: target.id,
        text: query,
        quotes: normalizedQuotes,
        attachments: normalizedAttachments,
        includeParentContext: false,
      });
    } else if (normalizedQuotes.length > 0 || normalizedAttachments.length > 0) {
      sideThreads.stageSideThreadPayload(target.id, {
        quotes: normalizedQuotes,
        attachments: normalizedAttachments,
      });
    }
    requestSideChatFocus();
  }

  function showFilesView() {
    batch(() => {
      rightView.set({ kind: "files" });
      setRightPaneOpenAnimated(true);
    });
  }

  function toggleSettingsPane() {
    batch(() => {
      if (rightPaneOpen() && rightView().kind === "settings") {
        rightView.set({ kind: "overview" });
      } else {
        rightView.set({ kind: "settings" });
        setRightPaneOpenAnimated(true);
      }
    });
  }

  /** Opens the right pane on Settings at `tab` (no toggling). */
  function openSettingsTab(tab: SettingsTabId) {
    batch(() => {
      settingsTab.set(tab);
      rightView.set({ kind: "settings" });
      setRightPaneOpenAnimated(true);
    });
  }

  function openProjectSettings(projectId: string) {
    if (!projectId || projectId === "anna") return;
    projectSettingsModalId.set(projectId);
  }

  function closeProjectSettings() {
    projectSettingsModalId.set(null);
  }

  function archiveCompletedSubAgents(subAgentIds: string[]) {
    const clean = Array.from(new Set(subAgentIds.filter((id) => typeof id === "string" && id.trim().length > 0)));
    if (clean.length === 0) return;
    const now = Date.now();
    const idSet = new Set(clean);
    const terminalAgentIds: string[] = [];
    for (const p of projects()) {
      for (const a of p.agents) {
        if (!idSet.has(a.id)) continue;
        const isTerminal =
          a.merged ||
          a.archived === true ||
          a.status === "ok" ||
          a.status === "discarded" ||
          a.status === "failed";
        if (isTerminal) {
          terminalAgentIds.push(a.id);
        }
      }
    }
    const terminalIdSet = new Set(terminalAgentIds);
    const nextArchived = Array.from(new Set([...briefingArchivedIds(), ...terminalAgentIds]));
    batch(() => {
      if (terminalAgentIds.length > 0) {
        briefingArchivedIds.set(nextArchived);
      }
      projects.update((list) =>
        list.map((p) => ({
          ...p,
          agents: p.agents.map((a) => {
            if (!idSet.has(a.id)) return a;
            const nextChecklist = Array.isArray(a.checklist)
              ? a.checklist.map((c) =>
                  c.status === "done" && !c.archived
                    ? { ...c, archived: true, archivedAt: c.archivedAt ?? now }
                    : c,
                )
              : a.checklist;
            if (terminalIdSet.has(a.id)) {
              return { ...a, archivedAt: a.archivedAt ?? now, checklist: nextChecklist };
            }
            // Persistent warm/direct Worker: archive only its `done` checklist items,
            // never hide or destroy the Worker itself from LeftSidebar.
            return { ...a, checklist: nextChecklist };
          }),
        })),
      );
    });
    if (terminalAgentIds.length > 0) {
      void Storage.setItem(BRIEFING_ARCHIVED_KEY, JSON.stringify(nextArchived)).catch(() => {});
    }
    pruneInactiveConversationMessages();
    if (!isDemoMode && connectionState() === "connected") {
      void client
        .callRpc("subagent.archiveCompleted", { subAgentIds: clean })
        .catch(() => {
          // Graceful fallback if daemon hasn't rolled out `subagent.archiveCompleted` yet
        });
    }
  }

  /**
   * Opens project settings modal for a project id, or general Settings when targeting ANNA.
   */
  function openBotSettings(botId: "anna" | string) {
    if (botId === "anna") {
      if (rightPaneOpen() && rightView().kind === "settings") {
        showOverviewView();
      } else {
        openSettingsTab("providers");
      }
      return;
    }
    openProjectSettings(botId);
  }

  function openCurrentBotSettings() {
    if (talkLevel() === "global") {
      if (rightPaneOpen() && rightView().kind === "settings") {
        showOverviewView();
      } else {
        openSettingsTab("providers");
      }
      return;
    }
    openProjectSettings(activeProject().id);
  }

  function toggleBotGroup(groupId: string) {
    let nextCollapsed: boolean | null = null;
    botGroups.update((list) =>
      list.map((g) => {
        if (g.id !== groupId) return g;
        nextCollapsed = !g.collapsed;
        return { ...g, collapsed: nextCollapsed };
      }),
    );
    if (nextCollapsed !== null) {
      demoEchoRpc("botGroup.update", { groupId, collapsed: nextCollapsed });
      client.sendRpc("botGroup.update", { groupId, collapsed: nextCollapsed });
    }
  }

  function setBotGroupCollapsed(groupId: string, collapsed: boolean) {
    let changed = false;
    botGroups.update((list) =>
      list.map((g) => {
        if (g.id !== groupId || g.collapsed === collapsed) return g;
        changed = true;
        return { ...g, collapsed };
      }),
    );
    if (changed) {
      demoEchoRpc("botGroup.update", { groupId, collapsed });
      client.sendRpc("botGroup.update", { groupId, collapsed });
    }
  }

  function reorderProjects(
    items: Array<{ projectId: string; groupId: string | null; sortOrder: number }>,
  ) {
    if (items.length === 0) return;
    const patchMap = new Map(
      items.map((item) => [
        item.projectId,
        {
          groupId: item.groupId && item.groupId.trim() ? item.groupId.trim() : "",
          sortOrder: item.sortOrder,
        },
      ]),
    );
    projects.update((list) =>
      list.map((p) => {
        const patch = patchMap.get(p.id);
        if (!patch) return p;
        return {
          ...p,
          groupId: patch.groupId,
          sortOrder: patch.sortOrder,
        };
      }),
    );
    const rpcItems = items.map((item) => ({
      projectId: item.projectId,
      groupId: item.groupId && item.groupId.trim() ? item.groupId.trim() : null,
      sortOrder: item.sortOrder,
    }));
    demoEchoRpc("project.reorder", { items: rpcItems });
    client.sendRpc("project.reorder", { items: rpcItems });
  }

  function createBotGroup(nameRaw: string, kind: BotKind = "dev"): BotGroup | null {
    const name = nameRaw.trim();
    if (!name) return null;
    const grp: BotGroup = {
      id: uid("grp"),
      name,
      kind,
      collapsed: false,
    };
    botGroups.update((list) => [...list, grp]);
    client.sendRpc("botGroup.create", { group: grp });
    return grp;
  }

  function renameBotGroup(groupId: string, newNameRaw: string): boolean {
    const name = newNameRaw.trim();
    if (!name) return false;
    botGroups.update((list) =>
      list.map((g) => (g.id === groupId ? { ...g, name } : g)),
    );
    client.sendRpc("botGroup.rename", { groupId, name });
    return true;
  }

  function deleteBotGroup(groupId: string): boolean {
    const current = botGroups();
    if (current.length === 0) return false;
    const remaining = current.filter((g) => g.id !== groupId);
    if (remaining.length === current.length) return false;
    batch(() => {
      projects.update((list) =>
        list.map((p) => (p.groupId === groupId ? { ...p, groupId: "" } : p)),
      );
      botGroups.set(remaining);
    });
    client.sendRpc("botGroup.delete", { groupId, migrateToGroupId: null });
    return true;
  }

  function updateGlobalPrompt(systemPrompt: string) {
    globalState.update((g) => ({ ...g, systemPrompt }));
    client.sendRpc("bot.update", { botId: "anna", systemPrompt });
  }

  async function updateBotProfile(
    projectId: string,
    patch: Partial<
      Pick<
        Project,
        | "name"
        | "path"
        | "botKind"
        | "avatarId"
        | "accentIndex"
        | "logoMode"
        | "systemPrompt"
        | "enableWorktree"
        | "enableHeartbeat"
        | "enableMemoryDocs"
        | "enabledRoles"
        | "roleOverrides"
        | "activeTeamId"
        | "releaseProfiles"
      >
    > & { groupId?: string | null; model?: ModelSelection },
  ): Promise<{ ok: boolean; error?: string }> {
    const prevSnapshot = projects().find((p) => p.id === projectId) ?? null;
    const normalizedPath =
      patch.path !== undefined
        ? patch.path.trim()
          ? normalizeWinPath(patch.path)
          : ""
        : undefined;
    const normalizedGroupId =
      patch.groupId !== undefined
        ? patch.groupId && patch.groupId.trim()
          ? patch.groupId.trim()
          : ""
        : undefined;
    updateProject(projectId, (p) => {
      const next: Project = { ...p };
      if (patch.name !== undefined) next.name = patch.name;
      if (normalizedPath !== undefined && normalizedPath.length > 0) next.path = normalizedPath;
      if (normalizedGroupId !== undefined) next.groupId = normalizedGroupId;
      if (patch.botKind !== undefined) next.botKind = patch.botKind;
      if (patch.avatarId !== undefined) next.avatarId = patch.avatarId;
      if (patch.accentIndex !== undefined) next.accentIndex = patch.accentIndex;
      if (patch.logoMode !== undefined) next.logoMode = patch.logoMode;
      if (patch.systemPrompt !== undefined) next.systemPrompt = patch.systemPrompt;
      if (patch.enableWorktree !== undefined) next.enableWorktree = patch.enableWorktree;
      if (patch.enableHeartbeat !== undefined) next.enableHeartbeat = patch.enableHeartbeat;
      if (patch.enableMemoryDocs !== undefined) next.enableMemoryDocs = patch.enableMemoryDocs;
      if (patch.enabledRoles !== undefined) next.enabledRoles = patch.enabledRoles;
      if (patch.activeTeamId !== undefined) {
        next.activeTeamId = patch.activeTeamId;
        if (patch.activeTeamId === null && patch.enabledRoles === undefined) {
          next.enabledRoles = null;
        } else if (patch.activeTeamId && patch.enabledRoles === undefined) {
          const team = projectTeams().find((t) => t.id === patch.activeTeamId);
          if (team) {
            next.enabledRoles = Array.from(
              new Set(
                team.members
                  .map((m) => {
                    const aliased = resolveRoleIdAlias(m.profileId).toLowerCase();
                    const found = roleProfiles().find(
                      (r) =>
                        r.id.toLowerCase() === m.profileId.toLowerCase() ||
                        r.code.toLowerCase() === m.profileId.toLowerCase() ||
                        r.id.toLowerCase() === aliased,
                    );
                    return found ? found.id : m.profileId;
                  })
                  .filter(Boolean),
              ),
            );
          }
        }
      }
      if (patch.roleOverrides !== undefined) {
        next.roleOverrides = sanitizeProjectRoleOverrides(patch.roleOverrides);
      }
      if (patch.releaseProfiles !== undefined) {
        next.releaseProfiles = sanitizeReleaseProfiles(patch.releaseProfiles);
      }
      if (patch.model) {
        next.captainCliId = patch.model.cli;
        next.captainCli = CLI_DISPLAY_NAME[patch.model.cli];
        next.captainModelId = patch.model.modelId;
        next.captainThinking = patch.model.thinking;
        next.captainContext = patch.model.context;
        next.captainFast = patch.model.fast;
      }
      return next;
    });
    const rpcPatch: Record<string, unknown> = { ...patch };
    if (normalizedPath !== undefined) {
      if (normalizedPath.length > 0) {
        rpcPatch.path = normalizedPath;
        rpcPatch.rootPath = normalizedPath;
      } else {
        delete rpcPatch.path;
      }
    }
    if ("groupId" in patch) {
      rpcPatch.groupId = normalizedGroupId ? normalizedGroupId : null;
    }
    if (!isDemoMode && connectionState() === "connected") {
      try {
        await client.callRpc("bot.update", { botId: projectId, patch: rpcPatch });
        return { ok: true };
      } catch (err) {
        if (prevSnapshot) {
          updateProject(projectId, () => prevSnapshot);
        }
        const error = err instanceof Error ? err.message : String(err);
        return { ok: false, error };
      }
    }
    client.sendRpc("bot.update", { botId: projectId, patch: rpcPatch });
    return { ok: true };
  }

  function toggleFileTree() {
    batch(() => {
      if (rightPaneOpen() && rightView().kind === "files") {
        rightView.set({ kind: "overview" });
      } else {
        rightView.set({ kind: "files" });
        setRightPaneOpenAnimated(true);
      }
    });
  }

  let rightFilePreviewSeq = 0;

  async function openLocalFilePreview(
    rawPath: string,
    options?: {
      name?: string;
      title?: string;
      line?: number;
      endLine?: number;
      fragment?: string;
      sourceProjectId?: string;
      sourceAgentId?: string;
    },
  ): Promise<boolean> {
    const cleanPath = stripFileUriPath(rawPath).trim();
    if (!cleanPath) return false;
    const fileBaseName = cleanPath.split(/[\\/]/).pop() ?? cleanPath;
    const explicitTitle = options?.title?.trim() || options?.name?.trim() || undefined;
    const baseName = resolveFileViewerDisplayName({
      path: cleanPath,
      explicitTitle,
    });
    const inferredKind = kindOfFile(fileBaseName, false);
    const line =
      typeof options?.line === "number" && Number.isFinite(options.line) && options.line > 0
        ? Math.floor(options.line)
        : undefined;
    const endLine =
      typeof options?.endLine === "number" && Number.isFinite(options.endLine) && options.endLine > 0
        ? Math.max(line ?? 1, Math.floor(options.endLine))
        : undefined;
    const fragment = options?.fragment?.trim() || undefined;
    const sourceProjectId = options?.sourceProjectId?.trim() || undefined;
    const sourceAgentId = options?.sourceAgentId?.trim() || undefined;
    const sourceMeta = {
      ...(sourceProjectId ? { sourceProjectId } : {}),
      ...(sourceAgentId ? { sourceAgentId } : {}),
    };

    if (inferredKind === "img" || isImageFilePath(cleanPath)) {
      await openLocalImageLightbox(cleanPath, baseName);
      return true;
    }

    if (hasPluginFileAssociation(cleanPath)) {
      const openedByPlugin = await tryOpenFileWithPlugin(cleanPath);
      if (openedByPlugin) return true;
    }

    const seq = ++rightFilePreviewSeq;
    demoEchoRpc("fs.readFile", {
      path: cleanPath,
      ...(line ? { line } : {}),
      ...(endLine ? { endLine } : {}),
    });

    if (!isDemoMode && connectionState() === "connected") {
      try {
        const res = await client.callRpc<{
          path?: string;
          name?: string;
          kind: "code" | "md" | "img" | "file";
          content?: string;
          dataUrl?: string;
          language?: string;
          mtimeMs?: number;
          sizeBytes?: number;
        }>("fs.readFile", { path: cleanPath });
        if (seq !== rightFilePreviewSeq) return false;
        const resolvedPath = res.path || cleanPath;
        const resolvedName = resolveFileViewerDisplayName({
          path: resolvedPath,
          explicitTitle,
          fallbackName: res.name,
          content: res.kind === "md" || inferredKind === "md" ? res.content : undefined,
        });
        if (res.kind === "img") {
          const freshSig =
            typeof res.mtimeMs === "number" && typeof res.sizeBytes === "number"
              ? formatFileVersionToken(res.mtimeMs, res.sizeBytes)
              : undefined;
          await openLocalImageLightbox(resolvedPath, resolvedName, res.dataUrl, {
            signature: freshSig,
          });
          return true;
        }
        if (res.kind === "md" || inferredKind === "md") {
          batch(() => {
            rightView.set({
              kind: "md",
              path: resolvedPath,
              name: resolvedName,
              markdown: res.content ?? "",
              ...(line ? { line } : {}),
              ...(endLine ? { endLine } : {}),
              ...(fragment ? { fragment } : {}),
              ...sourceMeta,
              navSeq: seq,
            });
            setRightPaneOpenAnimated(true);
          });
          return true;
        }
        batch(() => {
          rightView.set({
            kind: "code",
            path: resolvedPath,
            name: resolvedName,
            content: res.content ?? "",
            language: res.language ?? languageFromPath(resolvedPath),
            ...(line ? { line } : {}),
            ...(endLine ? { endLine } : {}),
            ...sourceMeta,
            navSeq: seq,
          });
          setRightPaneOpenAnimated(true);
        });
        return true;
      } catch (err) {
        if (seq !== rightFilePreviewSeq) return false;
        const errMsg = err instanceof Error ? err.message : String(err ?? "");
        const isStructuredFsError =
          /not found|forbidden|exceeds preview limit|binary file|not a file|scope_violation|invalid/i.test(
            errMsg,
          );
        if (isStructuredFsError) {
          batch(() => {
            if (inferredKind === "md") {
              rightView.set({
                kind: "md",
                path: cleanPath,
                name: baseName,
                markdown: "",
                ...(line ? { line } : {}),
                ...(endLine ? { endLine } : {}),
                ...(fragment ? { fragment } : {}),
                ...sourceMeta,
                error: errMsg,
                navSeq: seq,
              });
            } else {
              rightView.set({
                kind: "code",
                path: cleanPath,
                name: baseName,
                content: "",
                language: languageFromPath(cleanPath),
                ...(line ? { line } : {}),
                ...(endLine ? { endLine } : {}),
                ...sourceMeta,
                error: errMsg,
                navSeq: seq,
              });
            }
            setRightPaneOpenAnimated(true);
          });
          return false;
        }
        // Transport / transient RPC failure: fall through to local fs fallback
      }
    }

    const { content } = await readLocalTextFile(cleanPath, isDemoMode);
    if (seq !== rightFilePreviewSeq) return false;
    const fallbackResolvedName = resolveFileViewerDisplayName({
      path: cleanPath,
      explicitTitle,
      content: inferredKind === "md" ? content : undefined,
    });
    if (inferredKind === "md") {
      batch(() => {
        rightView.set({
          kind: "md",
          path: cleanPath,
          name: fallbackResolvedName,
          markdown: content,
          ...(line ? { line } : {}),
          ...(endLine ? { endLine } : {}),
          ...(fragment ? { fragment } : {}),
          ...sourceMeta,
          navSeq: seq,
        });
        setRightPaneOpenAnimated(true);
      });
      return true;
    }
    batch(() => {
      rightView.set({
        kind: "code",
        path: cleanPath,
        name: fallbackResolvedName,
        content,
        language: languageFromPath(cleanPath),
        ...(line ? { line } : {}),
        ...(endLine ? { endLine } : {}),
        ...sourceMeta,
        navSeq: seq,
      });
      setRightPaneOpenAnimated(true);
    });
    return true;
  }

  async function openLocalFileEntry(entry: LocalDirEntry) {
    if (entry.kind === "dir") return;
    await openLocalFilePreview(entry.fullPath, { name: entry.name });
  }

  // ---------------------------------------------------------------------------
  // Active conversation key & per-conversation streaming accessors
  // ---------------------------------------------------------------------------

  const activeConversationKey = computed<string | null>(() => {
    const level = talkLevel();
    if (level === "global") return "anna";
    const proj = activeProject();
    if (!proj.id) return null;
    const ag = activeAgent();
    return ag.id ? `subagent:${ag.id}` : null;
  });

  // ---------------------------------------------------------------------------
  // Agent execution trace: chat live line + Settings → Audit ledger / telemetry
  // ---------------------------------------------------------------------------

  /** Trace scope of the conversation the chat shows (ANNA / sub-agent). */
  const activeChatScope = computed<Pick<AgentTraceScope, "kind" | "id"> | null>(() => {
    const level = talkLevel();
    if (level === "global") return { kind: "anna", id: "anna" };
    const proj = activeProject();
    if (!proj.id) return null;
    const ag = activeAgent();
    return ag.id ? { kind: "subagent", id: ag.id } : null;
  });

  function scopeMatches(scope: AgentTraceScope, target: Pick<AgentTraceScope, "kind" | "id">): boolean {
    return scope.kind === target.kind && (scope.kind === "anna" || scope.id === target.id);
  }

  /** Running turn (`chat.activity`) of the conversation the chat shows, if any (strictly alive & unterminated). */
  const activeChatRunningTurn = computed<AgentTurnSummary | null>(() => {
    const target = activeChatScope();
    if (!target) return null;
    return (
      auditStats().runningTurns.find(
        (t) =>
          scopeMatches(t.scope, target) &&
          isAgentTurnActivelyRunning(t) &&
          !countedTurnEnds.has(t.turnId),
      ) ?? null
    );
  });

  const activeStreamState = computed<ConversationStreamState>(() => {
    const key = activeConversationKey();
    return (key && streamingByConv()[key]) || EMPTY_STREAM_STATE;
  });
  const isStreaming = computed<boolean>(() =>
    shouldPlayConversationRunningAnimation({
      streamState: activeStreamState(),
      runningTurn: activeChatRunningTurn(),
      endedTurnIds: countedTurnEnds,
      turnSummaries: auditTurnSummaries(),
    }),
  );
  const streamingText = computed<string>(() => activeStreamState().text);
  const streamingSender = computed<string>(
    () => activeStreamState().sender || activeChatRunningTurn()?.scope.name || "",
  );
  /** `turnId` of the reply currently streaming in the active conversation (`chat.delta`), "" when none. */
  const streamingTurnId = computed<string>(
    () => activeStreamState().turnId || activeChatRunningTurn()?.turnId || "",
  );

  /**
   * Live state of the reply in progress in the shown conversation, for the chat's compact live line:
   * `toolName` of a tool step still running, else `null` (thinking). `null` overall = no live turn.
   */
  const activeChatLiveStep = computed<{ toolName: string | null } | null>(() => {
    const running = activeChatRunningTurn();
    return selectLiveStepForTurn({
      entries: auditLive(),
      target: activeChatScope(),
      turnId: running?.turnId || streamingTurnId(),
      isStreaming: isStreaming(),
      hasRunningTurn: running !== null,
      endedTurnIds: countedTurnEnds,
      turnSummaries: auditTurnSummaries(),
    });
  });

  function chatConvKeyFor(level: TalkLevel): string | null {
    if (level === "global") return "anna";
    const proj = activeProject();
    if (!proj.id) return null;
    const ag = activeAgent();
    return ag.id ? `subagent:${ag.id}` : null;
  }

  function chatScopeFor(level: TalkLevel): Pick<AgentTraceScope, "kind" | "id"> | null {
    if (level === "global") return { kind: "anna", id: "anna" };
    const proj = activeProject();
    if (!proj.id) return null;
    const ag = activeAgent();
    return ag.id ? { kind: "subagent", id: ag.id } : null;
  }

  function chatRunningTurnFor(level: TalkLevel): AgentTurnSummary | null {
    const target = chatScopeFor(level);
    if (!target) return null;
    return (
      auditStats().runningTurns.find(
        (t) =>
          scopeMatches(t.scope, target) &&
          isAgentTurnActivelyRunning(t) &&
          !countedTurnEnds.has(t.turnId),
      ) ?? null
    );
  }

  function chatStreamStateFor(level: TalkLevel): ConversationStreamState {
    const key = chatConvKeyFor(level);
    return (key && streamingByConv()[key]) || EMPTY_STREAM_STATE;
  }

  function chatLiveStepFor(level: TalkLevel): { toolName: string | null } | null {
    const running = chatRunningTurnFor(level);
    const st = chatStreamStateFor(level);
    const streaming = shouldPlayConversationRunningAnimation({
      streamState: st,
      runningTurn: running,
      endedTurnIds: countedTurnEnds,
      turnSummaries: auditTurnSummaries(),
    });
    return selectLiveStepForTurn({
      entries: auditLive(),
      target: chatScopeFor(level),
      turnId: running?.turnId || st.turnId || "",
      isStreaming: streaming,
      hasRunningTurn: running !== null,
      endedTurnIds: countedTurnEnds,
      turnSummaries: auditTurnSummaries(),
    });
  }

  function chatLiveToolsFor(level: TalkLevel): LiveToolStep[] {
    const running = chatRunningTurnFor(level);
    const st = chatStreamStateFor(level);
    const streaming = shouldPlayConversationRunningAnimation({
      streamState: st,
      runningTurn: running,
      endedTurnIds: countedTurnEnds,
      turnSummaries: auditTurnSummaries(),
    });
    return selectLiveToolsForTurn({
      entries: auditLive(),
      target: chatScopeFor(level),
      turnId: running?.turnId || st.turnId || "",
      isStreaming: streaming,
      hasRunningTurn: running !== null,
      endedTurnIds: countedTurnEnds,
      turnSummaries: auditTurnSummaries(),
    });
  }

  const activeChatLiveTools = computed<LiveToolStep[]>(() => {
    const running = activeChatRunningTurn();
    return selectLiveToolsForTurn({
      entries: auditLive(),
      target: activeChatScope(),
      turnId: running?.turnId || streamingTurnId(),
      isStreaming: isStreaming(),
      hasRunningTurn: running !== null,
      endedTurnIds: countedTurnEnds,
      turnSummaries: auditTurnSummaries(),
    });
  });

  /** Ledger: live steps merged over loaded history (live wins on the same id), newest first. */
  const auditEntries = computed<AuditTraceEntry[]>(() => {
    const byId = new Map<string, AuditTraceEntry>();
    for (const e of auditHistory()) byId.set(e.item.id, e);
    for (const e of auditLive()) byId.set(e.item.id, e);
    return Array.from(byId.values()).sort((a, b) => b.item.ts - a.item.ts);
  });

  function auditEntryMatches(
    e: AuditTraceEntry,
    scopeFilter: AuditScopeFilter,
    kindFilter: AuditKindFilter,
  ): boolean {
    if (kindFilter !== "all" && e.item.kind !== kindFilter) return false;
    if (scopeFilter === "all") return true;
    if (scopeFilter === "anna") return e.scope.kind === "anna";
    if (scopeFilter === "subagent") return e.scope.kind === "subagent";
    return e.scope.kind === "bot" && e.scope.id === scopeFilter.slice(4);
  }

  const filteredAuditEntries = computed<AuditTraceEntry[]>(() => {
    const sf = auditScopeFilter();
    const kf = auditKindFilter();
    return auditEntries().filter((e) => auditEntryMatches(e, sf, kf));
  });

  function ingestTraceEvent(payload: unknown) {
    const entry = parseAuditEntry(payload);
    if (!entry) return;
    auditLive.update((list) => upsertAuditEntry(list, entry, AUDIT_LIVE_CAP));
  }

  function markTurnEnded(turnId: string) {
    if (!turnId) return;
    countedTurnEnds.add(turnId);
    if (countedTurnEnds.size > 600) {
      const oldest = countedTurnEnds.values().next().value;
      if (oldest) countedTurnEnds.delete(oldest);
    }
  }

  function ingestActivityEvent(payload: Record<string, unknown>) {
    const turn = parseTurnSummary(payload.turn);
    if (!turn) return;
    const activelyRunning = isAgentTurnActivelyRunning(turn);
    // Never resurrect a turn that already received an explicit end_turn / exitCode / terminal status.
    if (activelyRunning && countedTurnEnds.has(turn.turnId)) {
      return;
    }
    rememberTurnSummary(turn);
    const isNewStart = !seenTurnStarts.has(turn.turnId);
    seenTurnStarts.add(turn.turnId);
    if (activelyRunning) {
      const runningConvKey = resolveScopeConversationKey(turn.scope);
      if (runningConvKey) {
        updateConvStreaming(runningConvKey, (prev) => {
          const isNewTurn = Boolean(prev.turnId && prev.turnId !== turn.turnId);
          return {
            isStreaming: true,
            sender: turn.scope.name || (isNewTurn ? "" : prev.sender),
            turnId: turn.turnId,
            text: isNewTurn ? "" : prev.text,
          };
        });
      }
      auditStats.update((s) => ({
        ...s,
        totalTurns: s.totalTurns + (isNewStart ? 1 : 0),
        runningTurns: [
          ...s.runningTurns.filter(
            (t) => t.turnId !== turn.turnId && isAgentTurnActivelyRunning(t),
          ),
          turn,
        ],
      }));
      return;
    }
    const isNewEnd = !countedTurnEnds.has(turn.turnId);
    markTurnEnded(turn.turnId);
    // Finalize any lingering `running` trace entries for this turn so missed terminal `chat.trace`
    // packets can never leak into a subsequent turn or sub-agent live fallback.
    const terminalTraceStatus =
      turn.status === "error" || (typeof turn.exitCode === "number" && turn.exitCode !== 0)
        ? "error"
        : "ok";
    auditLive.update((list) =>
      finalizeRunningAuditTraces(list, (e) => e.item.turnId === turn.turnId, terminalTraceStatus),
    );
    // Clean up per-conversation streaming state immediately once end_turn / exitCode / process exit arrives.
    const endedConvKey = resolveScopeConversationKey(turn.scope);
    if (endedConvKey) {
      const curStream = streamingByConv()[endedConvKey];
      if (curStream && (!curStream.turnId || curStream.turnId === turn.turnId)) {
        clearConvStreaming(endedConvKey);
      }
    }
    // Live sync of official CLI-reported context occupancy & window into active session state
    const liveCtxTokens = computeTurnTotalContextTokens(turn.usage);
    const liveCtxWindow =
      typeof turn.usage?.contextWindow === "number" && turn.usage.contextWindow > 0
        ? turn.usage.contextWindow
        : null;
    if (liveCtxTokens !== null && liveCtxTokens > 0) {
      if (turn.scope.kind === "anna") {
        globalState.update((g) => ({
          ...g,
          contextTokens: liveCtxTokens,
          ...(liveCtxWindow !== null ? { contextWindow: liveCtxWindow } : {}),
        }));
      } else if (turn.scope.kind === "subagent" && turn.scope.id) {
        const targetSaId = turn.scope.id;
        projects.update((list) =>
          list.map((p) => {
            if (!p.agents.some((a) => a.id === targetSaId)) return p;
            return {
              ...p,
              agents: p.agents.map((a) =>
                a.id === targetSaId
                  ? {
                      ...a,
                      contextTokens: liveCtxTokens,
                      ...(liveCtxWindow !== null ? { contextWindow: liveCtxWindow } : {}),
                    }
                  : a,
              ),
            };
          }),
        );
      }
    }
    const duration =
      turn.durationMs ?? (turn.endedAt !== null ? Math.max(0, turn.endedAt - turn.startedAt) : null);
    if (isNewEnd && isDemoMode) {
      demoFinishedTurns.push(turn);
      filteredAuditStats.set(
        buildAuditStatsFromTurns(
          demoFinishedTurns,
          auditStatsFilter(),
          auditStats().runningTurns.filter((t) => t.turnId !== turn.turnId),
        ),
      );
    }
    auditStats.update((s) => ({
      ...s,
      runningTurns: s.runningTurns.filter((t) => {
        if (t.turnId === turn.turnId) return false;
        if (!isAgentTurnActivelyRunning(t)) return false;
        // Also prune any older unclosed running turn on the exact same scope.
        if (
          endedConvKey &&
          resolveScopeConversationKey(t.scope) === endedConvKey &&
          t.startedAt <= turn.startedAt
        ) {
          markTurnEnded(t.turnId);
          return false;
        }
        return true;
      }),
      totalTurns: s.totalTurns + (isNewStart ? 1 : 0),
      totalToolCalls: s.totalToolCalls + (isNewEnd ? turn.toolCallCount : 0),
      lastTurnDurationMs: isNewEnd && duration !== null ? duration : s.lastTurnDurationMs,
      // Demo: re-aggregate the demo turns locally. Live: the throttled `audit.stats` refetch below.
      ...(isNewEnd && isDemoMode ? usageStatsOfTurns(demoFinishedTurns) : {}),
    }));
    if (isNewEnd && !isDemoMode) scheduleAuditStatsRefresh();
  }

  // Turn ends refetch `audit.stats` (token / cache aggregates are the daemon's), at most once per
  // AUDIT_STATS_REFRESH_MS: the first end refetches at once, ends during the window once at its end.
  const AUDIT_STATS_REFRESH_MS = 2000;
  let auditStatsTimer: ReturnType<typeof setTimeout> | null = null;
  let auditStatsPending = false;
  function scheduleAuditStatsRefresh() {
    if (auditStatsTimer !== null) {
      auditStatsPending = true;
      return;
    }
    refreshAuditStats();
    const tick = () => {
      if (auditStatsPending) {
        auditStatsPending = false;
        refreshAuditStats();
        auditStatsTimer = setTimeout(tick, AUDIT_STATS_REFRESH_MS);
      } else {
        auditStatsTimer = null;
      }
    };
    auditStatsTimer = setTimeout(tick, AUDIT_STATS_REFRESH_MS);
  }

  function parseAuditStatsPayload(res: Record<string, unknown>): AuditStats {
    const running = Array.isArray(res.runningTurns)
      ? res.runningTurns
          .map(parseTurnSummary)
          .filter((x): x is AgentTurnSummary => x !== null && isAgentTurnActivelyRunning(x))
      : [];
    return {
      runningTurns: running,
      totalTurns: typeof res.totalTurns === "number" ? res.totalTurns : 0,
      totalToolCalls: typeof res.totalToolCalls === "number" ? res.totalToolCalls : 0,
      lastTurnDurationMs:
        typeof res.lastTurnDurationMs === "number" ? res.lastTurnDurationMs : null,
      ...parseUsageStats(res, parseTraceScope),
    };
  }

  /** Settings → Audit open: fresh telemetry totals from `audit.stats` (live updates via `chat.activity`). */
  function refreshAuditStats() {
    if (isDemoMode || connectionState() !== "connected") return;
    void client
      .callRpc<Record<string, unknown>>("audit.stats", {})
      .then((res) => {
        if (!res || typeof res !== "object") return;
        const parsed = parseAuditStatsPayload(res);
        seenTurnStarts.clear();
        const liveTurnIds = new Set(parsed.runningTurns.map((t) => t.turnId));
        const liveConvKeys = new Set(
          parsed.runningTurns
            .map((t) => resolveScopeConversationKey(t.scope))
            .filter((k): k is string => Boolean(k)),
        );
        for (const t of parsed.runningTurns) {
          seenTurnStarts.add(t.turnId);
          countedTurnEnds.delete(t.turnId);
        }
        auditStats.set(parsed);
        // Reconcile stale per-conversation streaming entries against daemon's authoritative runningTurns.
        // Prunes any entry whose turnId is no longer live AND any stale optimistic entry (>1.5s old)
        // whose conversation has no live running turn on the daemon.
        auditLive.update((list) =>
          finalizeRunningAuditTraces(
            list,
            (e) => !e.item.turnId || !liveTurnIds.has(e.item.turnId),
            "ok",
          ),
        );
        const now = Date.now();
        streamingByConv.update((cur) => {
          let changed = false;
          const next: Record<string, ConversationStreamState> = {};
          for (const [key, state] of Object.entries(cur)) {
            if (state.isStreaming && state.turnId && !liveTurnIds.has(state.turnId)) {
              markTurnEnded(state.turnId);
              changed = true;
              continue;
            }
            if (
              state.isStreaming &&
              !state.turnId &&
              !liveConvKeys.has(key) &&
              (!state.optimisticStartedAt || now - state.optimisticStartedAt > 1500)
            ) {
              changed = true;
              continue;
            }
            next[key] = state;
          }
          return changed ? next : cur;
        });
        if (isAuditStatsFilterDefault(auditStatsFilter())) {
          filteredAuditStats.set(parsed);
        } else {
          refreshFilteredAuditStats();
        }
      })
      .catch(() => {});
  }

  const SETTINGS_RPC_SWR_MS = 30_000;
  let auditStatsLastFetchedAt = 0;
  let auditStatsLastFilterKey = "";

  /**
   * Stats sub-tab multi-dimensional usage query (`audit.usageStats` in live mode,
   * pure local aggregation via `buildAuditStatsFromTurns` in demo / offline mode).
   * Supports 30s SWR when filter is unchanged unless `{ force: true }` is passed.
   */
  function refreshFilteredAuditStats(options?: { force?: boolean }) {
    const f = auditStatsFilter();
    if (isDemoMode) {
      filteredAuditStats.set(buildAuditStatsFromTurns(demoFinishedTurns, f, auditStats().runningTurns));
      return;
    }
    if (connectionState() !== "connected") {
      // Offline / disconnected fallback: keep empty zeroed state (never leak demo numbers).
      if (isAuditStatsFilterDefault(f)) {
        filteredAuditStats.set(auditStats());
      } else {
        const localTurns = Object.values(auditTurnSummaries()).filter((t) => t.status !== "running");
        if (localTurns.length > 0) {
          filteredAuditStats.set(buildAuditStatsFromTurns(localTurns, f, auditStats().runningTurns));
        }
      }
      return;
    }
    const filterKey = JSON.stringify(f);
    if (
      !options?.force &&
      auditStatsLastFetchedAt > 0 &&
      filterKey === auditStatsLastFilterKey &&
      Date.now() - auditStatsLastFetchedAt < SETTINGS_RPC_SWR_MS
    ) {
      return;
    }
    const seq = ++filteredAuditStatsSeq;
    const params: Record<string, unknown> = {};
    if (f.range !== "all") params.range = f.range;
    if (f.cli !== "all") params.cli = f.cli;
    if (f.modelId !== "all" && f.modelId.trim()) params.modelId = f.modelId.trim();
    if (f.scope !== "all") params.scope = f.scope;
    if (f.query.trim()) params.query = f.query.trim();

    auditStatsLoading.set(true);
    void client
      .callRpc<Record<string, unknown>>("audit.usageStats", params)
      .then((res) => {
        if (seq !== filteredAuditStatsSeq || !res || typeof res !== "object") return;
        filteredAuditStats.set(parseAuditStatsPayload(res));
        auditStatsLastFetchedAt = Date.now();
        auditStatsLastFilterKey = filterKey;
      })
      .catch(() => {})
      .finally(() => {
        if (seq === filteredAuditStatsSeq) auditStatsLoading.set(false);
      });
  }

  function setAuditStatsFilter(patch: Partial<AuditStatsFilter>) {
    const prev = auditStatsFilter();
    const next: AuditStatsFilter = { ...prev, ...patch };
    if (
      next.range === prev.range &&
      next.cli === prev.cli &&
      next.modelId === prev.modelId &&
      next.scope === prev.scope &&
      next.query === prev.query
    ) {
      return;
    }
    auditStatsFilter.set(next);
    refreshFilteredAuditStats();
  }

  function resetAuditStatsFilter() {
    if (isAuditStatsFilterDefault(auditStatsFilter())) return;
    auditStatsFilter.set({ ...DEFAULT_AUDIT_STATS_FILTER });
    refreshFilteredAuditStats();
  }

  /**
   * Settings → Audit history from `audit.list` (newest first) for the current filters:
   * `older` pages backwards from the oldest entry shown (`beforeTs`).
   */
  function loadAuditHistory(older = false) {
    if (isDemoMode || connectionState() !== "connected" || auditLoading()) return;
    const sf = auditScopeFilter();
    const kf = auditKindFilter();
    const shown = filteredAuditEntries();
    const oldest = shown.length > 0 ? shown[shown.length - 1]!.item.ts : undefined;
    // C-050 × C-051: columnar summary rows (≈94% smaller on the wire); a row's args / result
    // are fetched by id (`audit.getDetail`) only when it is expanded.
    const params: Record<string, unknown> = { limit: AUDIT_PAGE_SIZE, view: "compact" };
    if (sf === "anna" || sf === "subagent") params.scopeKind = sf;
    else if (sf !== "all") {
      params.scopeKind = "bot";
      params.scopeId = sf.slice(4);
    }
    if (kf !== "all") params.kind = kf;
    if (older && oldest !== undefined) params.beforeTs = oldest;
    auditLoading.set(true);
    void client
      .callRpc<Record<string, unknown>>("audit.list", params)
      .then((res) => applyAuditListResult(res))
      .catch(() => {})
      .finally(() => auditLoading.set(false));
  }

  /** On-demand trace loader for a single turn whose `meta.trace` was stripped from `system.hello` / `chat.history`. */
  async function loadMessageTurnTrace(turnId: string): Promise<AgentTraceItem[]> {
    const cleanId = turnId.trim();
    if (!cleanId || isDemoMode || connectionState() !== "connected") return [];
    const liveEntries = auditLiveByTurnId().get(cleanId);
    if (liveEntries && liveEntries.length > 0) {
      return liveEntries.map((e) => e.item).sort((a, b) => a.ts - b.ts);
    }
    try {
      const res = await client.callRpc<Record<string, unknown>>("audit.list", {
        turnId: cleanId,
        limit: 100,
        view: "full",
      });
      const rawItems = Array.isArray(res?.items) ? res.items : [];
      return rawItems
        .map((entry) => {
          const obj = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : null;
          return parseTraceItem(obj?.item ?? obj);
        })
        .filter((x): x is AgentTraceItem => x !== null)
        .sort((a, b) => a.ts - b.ts);
    } catch {
      return [];
    }
  }

  /**
   * One `audit.list` page → the ledger history, plus `turns` (the summaries of the turns its items
   * reference) → the per-turn block of steps whose turn this client never saw live. A finished
   * summary already held (from `chat.activity`) is never replaced by an older running one.
   */
  function applyAuditListResult(res: unknown) {
    if (!res || typeof res !== "object") return;
    const r = res as Record<string, unknown>;
    // `view: "compact"` → columnar rows; older daemons ignore `view` and send full `items`.
    const rawItems: unknown[] =
      r.compact && typeof r.compact === "object"
        ? decodeAuditListCompact(r.compact as Parameters<typeof decodeAuditListCompact>[0])
        : Array.isArray(r.items)
          ? r.items
          : [];
    // Slim rows flag stripped text with `hasDetail: true`; absent there means nothing to fetch.
    const slim = r.view === "summary" || r.view === "compact";
    const items = rawItems
      .map(parseAuditEntry)
      .filter((x): x is AuditTraceEntry => x !== null)
      .map((e) => (slim && e.item.hasDetail !== true ? { ...e, item: { ...e.item, hasDetail: false } } : e));
    batch(() => {
      if (r.turns && typeof r.turns === "object") {
        const held = auditTurnSummaries();
        for (const raw of Object.values(r.turns as Record<string, unknown>)) {
          const turn = parseTurnSummary(raw);
          if (!turn) continue;
          const prev = held[turn.turnId];
          if (prev && prev.status !== "running" && turn.status === "running") continue;
          rememberTurnSummary(turn);
        }
      }
      auditHistory.update((cur) => {
        const byId = new Map<string, AuditTraceEntry>();
        for (const e of cur) byId.set(e.item.id, e);
        for (const e of items) {
          // A summary row never replaces the full step already held (seen live via chat.trace).
          const held = byId.get(e.item.id);
          if (held && e.item.hasDetail !== undefined && (held.item.args || held.item.result || held.item.detail)) continue;
          byId.set(e.item.id, e);
        }
        const merged = Array.from(byId.values()).sort((a, b) => b.item.ts - a.item.ts);
        return merged.length > AUDIT_HISTORY_CAP ? merged.slice(0, AUDIT_HISTORY_CAP) : merged;
      });
      auditHasMore.set(Boolean(r.hasMore));
    });
  }

  function setAuditScopeFilter(next: AuditScopeFilter) {
    if (next === auditScopeFilter()) return;
    auditScopeFilter.set(next);
    loadAuditHistory(false);
  }

  function setAuditKindFilter(next: AuditKindFilter) {
    if (next === auditKindFilter()) return;
    auditKindFilter.set(next);
    loadAuditHistory(false);
  }

  /** Settings → Audit tab opened: telemetry snapshot + newest history page. */
  function openAuditView() {
    refreshAuditStats();
    refreshFilteredAuditStats();
    loadAuditHistory(false);
  }

  function stopStreaming() {
    clearConvStreaming(activeConversationKey());
    const scope = activeChatScope();
    if (scope) {
      auditStats.update((s) => {
        const filtered = s.runningTurns.filter((t) => !scopeMatches(t.scope, scope));
        return filtered.length === s.runningTurns.length ? s : { ...s, runningTurns: filtered };
      });
    }
    const level = talkLevel();
    const pid = activeProject().id;
    client.sendRpc("chat.abort", {
      channel: level === "global" ? "anna" : "sub_agent",
      ...(level !== "global" && pid ? { projectId: pid } : {}),
      ...(level === "agent" && activeAgent().id ? { subAgentId: activeAgent().id } : {}),
    });
  }

  const AUDIT_TURN_SUMMARY_CAP = 400;
  function rememberTurnSummary(turn: AgentTurnSummary) {
    auditTurnSummaries.update((cur) => {
      const next = { ...cur, [turn.turnId]: turn };
      const keys = Object.keys(next);
      if (keys.length > AUDIT_TURN_SUMMARY_CAP) {
        // Drop the oldest-started turns first.
        keys
          .sort((a, b) => next[a]!.startedAt - next[b]!.startedAt)
          .slice(0, keys.length - AUDIT_TURN_SUMMARY_CAP)
          .forEach((k) => delete next[k]);
      }
      return next;
    });
  }

  /** Turn summary (`chat.activity`) of a ledger step's turn, if this client saw it. */
  function auditTurnSummary(turnId: string): AgentTurnSummary | null {
    return auditTurnSummaries()[turnId] ?? null;
  }

  // ---------------------------------------------------------------------------
  // Running-turn queue & steer, ANNA console routing (direct mail / briefing 追问)
  // ---------------------------------------------------------------------------

  /**
   * Demo only: hands every chat RPC the demo would send to the embedding host (`host.post`), so
   * `nsh test` can read them from `app.host.posts()`. The real app never posts anything.
   */
  function demoEchoRpc(method: string, params: Record<string, unknown>) {
    if (!isDemoMode) return;
    try {
      host.post("anna.rpc", { method, params });
    } catch {
      // no embedding host on this platform
    }
  }

  function parseQueueItem(raw: unknown): ChatQueueItem | null {
    if (!raw || typeof raw !== "object") return null;
    const q = raw as Record<string, unknown>;
    if (typeof q.id !== "string" || !q.id || typeof q.conversationKey !== "string") return null;
    const routedFrom: ChatRoutedFrom | null =
      q.routedFrom === "anna_console_direct" ||
      q.routedFrom === "anna_briefing_followup" ||
      q.routedFrom === "subagent_autowake" ||
      q.routedFrom === "schedule_trigger" ||
      q.routedFrom === "decision_resolved" ||
      q.routedFrom === "project_dispatch_callback" ||
      q.routedFrom === "network_recovery" ||
      q.routedFrom === "restart_recovery"
        ? q.routedFrom
        : null;
    return {
      id: q.id,
      conversationKey: q.conversationKey,
      channel: typeof q.channel === "string" ? q.channel : "",
      projectId: typeof q.projectId === "string" ? q.projectId : null,
      subAgentId: typeof q.subAgentId === "string" ? q.subAgentId : null,
      text: typeof q.text === "string" ? q.text : "",
      ...(Array.isArray(q.attachments) ? { attachments: q.attachments as ChatAttachment[] } : {}),
      ...(Array.isArray(q.mentions) ? { mentions: q.mentions as string[] } : {}),
      mode: q.mode === "steer" ? "steer" : "queue",
      ...(q.prioritized === true ? { prioritized: true } : {}),
      routedFrom,
      createdAt: typeof q.createdAt === "number" ? q.createdAt : Date.now(),
    };
  }

  const queueActionNotice = signal<QueueActionNotice | null>(null);
  let queueActionNoticeTimer: ReturnType<typeof setTimeout> | null = null;

  function clearQueueActionNotice(conversationKey?: string) {
    if (conversationKey) {
      const cur = queueActionNotice();
      if (!cur || cur.conversationKey !== conversationKey) return;
    }
    if (queueActionNoticeTimer) {
      clearTimeout(queueActionNoticeTimer);
      queueActionNoticeTimer = null;
    }
    queueActionNotice.set(null);
  }

  function formatQueueDeferNotice(reason: ChatQueueDeferReason): string {
    const loc = locale();
    if (reason === "settling") {
      return t(loc, "queue.noticeDeferredSettling");
    }
    return t(loc, "queue.noticeDeferredReplying");
  }

  function showQueueActionNotice(conversationKey: string, reason: ChatQueueDeferReason) {
    if (!conversationKey) return;
    if (queueActionNoticeTimer) {
      clearTimeout(queueActionNoticeTimer);
      queueActionNoticeTimer = null;
    }
    queueActionNotice.set({
      conversationKey,
      reason,
      message: formatQueueDeferNotice(reason),
      at: Date.now(),
    });
    queueActionNoticeTimer = setTimeout(() => {
      queueActionNoticeTimer = null;
      const cur = queueActionNotice();
      if (cur && cur.conversationKey === conversationKey) {
        queueActionNotice.set(null);
      }
    }, 6_500);
  }

  function hasRunningToolForConversation(conversationKey: string | null): boolean {
    if (!conversationKey) return false;
    const streamKey = normalizeConvKey(conversationKey);
    if (!streamKey) return false;
    const liveStep =
      conversationKey === activeQueueKey()
        ? activeChatLiveStep()
        : null;
    if (liveStep?.toolName) return true;
    return auditLive().some(
      (e) =>
        resolveScopeConversationKey(e.scope) === streamKey &&
        e.item.kind === "tool" &&
        e.item.status === "running",
    );
  }

  function resolveSteerModeForConversation(conversationKey: string | null): ConversationSteerMode {
    const streamKey = conversationKey ? normalizeConvKey(conversationKey) : null;
    const stream = streamKey ? streamingByConv()[streamKey] : undefined;
    if (
      stream &&
      stream.isStreaming &&
      stream.text.trim().length > 0 &&
      !hasRunningToolForConversation(conversationKey)
    ) {
      return { mode: "priority_next", reason: "replying" };
    }
    return { mode: "interrupt_steer", reason: null };
  }

  /** Authoritative items of one conversation's queue (system callbacks filtered out; empty → key dropped). */
  function applyQueueItems(conversationKey: string, rawItems: unknown) {
    const items = Array.isArray(rawItems)
      ? rawItems
          .map(parseQueueItem)
          .filter((x): x is ChatQueueItem => x !== null && !isSystemInternalQueueItem(x))
      : [];
    chatQueues.update((cur) => {
      const next = { ...cur };
      if (items.length > 0) next[conversationKey] = items;
      else delete next[conversationKey];
      return next;
    });
    if (items.length === 0) {
      clearQueueActionNotice(conversationKey);
    }
  }

  /** Queue key of the conversation the chat shows (`anna:global` or `subagent:<id>`). */
  const activeQueueKey = computed<string | null>(() => {
    const level = talkLevel();
    if (level === "global") return "anna:global";
    const proj = activeProject();
    if (!proj.id) return null;
    const ag = activeAgent();
    return ag.id ? `subagent:${ag.id}` : null;
  });

  const activeChatQueue = computed<ChatQueueItem[]>(() => {
    const key = activeQueueKey();
    const raw = key ? (chatQueues()[key] ?? []) : [];
    return raw.filter((it) => !isSystemInternalQueueItem(it));
  });

  const activeConversationSteerMode = computed<ConversationSteerMode>(() =>
    resolveSteerModeForConversation(activeQueueKey()),
  );

  // Ephemeral `/side` floating drawer pure-chat store (`sideThread.*`), strictly isolated
  // from right-pane `PluginSidechatContext`, `plugin.agent.*`, and main `chat_queue`.
  const sideThreads = createSideThreadController({
    callRpc: (method, params, timeoutMs) => client.callRpc(method, params, timeoutMs),
    isDemoMode: () => isDemoMode || isShowcaseMode,
    activeParentKey: () => activeQueueKey(),
    defaultCliDriver: () => settings().annaModel?.cli ?? "antigravity",
    defaultModelId: () => settings().annaModel?.modelId ?? null,
  });

  // Web / `nsh` Independent Visual Pin Annotator store (`visualReview.*`).
  const resolveVisualReviewProjectId = (): string | null => {
    if (talkLevel() === "agent") {
      const pid = activeProject().id.trim();
      return pid || null;
    }
    const filtered = briefingProjectFilter()?.trim();
    if (filtered) return filtered;
    const pid = activeProject().id.trim();
    return pid || null;
  };
  const visualReview = createVisualReviewController({
    callRpc: (method, params, timeoutMs) => client.callRpc(method, params, timeoutMs),
    isDemoMode: () => isDemoMode || isShowcaseMode,
    activeConversationKey: () => activeQueueKey() ?? "anna:global",
    activeProjectId: resolveVisualReviewProjectId,
    activeSubAgentId: () => (talkLevel() === "agent" ? activeAgent().id.trim() || null : null),
    resolveProjectMeta: (pid) => {
      const hit =
        untracked(projects).find((p) => p.id === pid) ??
        untracked(archivedProjects).find((p) => p.id === pid);
      return hit ? { id: hit.id, name: hit.name, path: hit.path } : null;
    },
    onDemoRpc: (method, params) => demoEchoRpc(method, params),
  });
  const visualReviewModalOpen = signal(false);
  function setVisualReviewModalOpen(open: boolean) {
    visualReviewModalOpen.set(open);
  }
  function toggleVisualReviewModal() {
    visualReviewModalOpen.update((v) => !v);
  }

  function findQueueItem(queueId: string): ChatQueueItem | null {
    for (const items of Object.values(chatQueues())) {
      const hit = items.find((it) => it.id === queueId);
      if (hit) return hit;
    }
    return null;
  }

  function updateQueueLocally(
    conversationKey: string,
    updater: (items: ChatQueueItem[]) => ChatQueueItem[],
  ) {
    chatQueues.update((cur) => {
      const nextItems = updater(cur[conversationKey] ?? []);
      const next = { ...cur };
      if (nextItems.length > 0) next[conversationKey] = nextItems;
      else delete next[conversationKey];
      return next;
    });
  }

  /** Placeholder queue items acted on before their `chat.send` result named the real item. */
  const pendingOptQueueActions = new Map<string, "cancel" | "promote">();

  function pruneQueueItemMatchingHumanMessage(conversationKey: string, mapped: ChatMessage) {
    const existing = chatQueues()[conversationKey];
    if (!existing || existing.length === 0) return;
    const mText = (mapped.text ?? "").trim();
    const mCreatedAt = typeof mapped.createdAt === "number" ? mapped.createdAt : null;
    const matchIdx = existing.findIndex((it) => {
      if (it.id === mapped.id) return true;
      if (mapped.correlationId && it.id === mapped.correlationId) return true;
      if ((it.text ?? "").trim() !== mText) return false;
      const qAttLen = it.attachments?.length ?? 0;
      const mAttLen = mapped.attachments?.length ?? 0;
      if (qAttLen > 0 && qAttLen !== mAttLen) return false;
      if (mCreatedAt !== null && typeof it.createdAt === "number" && it.createdAt > 0) {
        return mCreatedAt >= it.createdAt - 1500;
      }
      return true;
    });
    if (matchIdx < 0) return;
    updateQueueLocally(conversationKey, (items) => items.filter((_, idx) => idx !== matchIdx));
  }

  /** 「× 取消」: drop a queued message (optimistic; `chat.queueUpdated` / the result reconcile). */
  function cancelQueueItem(queueId: string) {
    const item = findQueueItem(queueId);
    if (item) updateQueueLocally(item.conversationKey, (items) => items.filter((it) => it.id !== queueId));
    demoEchoRpc("chat.queue.cancel", { queueId });
    if (isDemoMode) return;
    if (queueId.startsWith("opt-queue-")) {
      pendingOptQueueActions.set(queueId, "cancel");
      return;
    }
    void client
      .callRpc<{ conversationKey?: string; items?: unknown[]; hasLiveTurn?: boolean }>(
        "chat.queue.cancel",
        { queueId },
      )
      .then((res) => {
        if (res && typeof res.conversationKey === "string") {
          applyQueueItems(res.conversationKey, res.items);
          if (res.hasLiveTurn === false) {
            const streamKey = normalizeConvKey(res.conversationKey);
            if (streamKey) {
              clearConvStreaming(streamKey);
              auditStats.update((s) => {
                const filtered = s.runningTurns.filter((t) => {
                  if (resolveScopeConversationKey(t.scope) === streamKey) {
                    markTurnEnded(t.turnId);
                    return false;
                  }
                  return true;
                });
                return filtered.length === s.runningTurns.length
                  ? s
                  : { ...s, runningTurns: filtered };
              });
              auditLive.update((list) =>
                finalizeRunningAuditTraces(
                  list,
                  (e) => resolveScopeConversationKey(e.scope) === streamKey,
                  "ok",
                ),
              );
            }
          } else if (res.hasLiveTurn === undefined) {
            // Legacy daemon without `hasLiveTurn`: reconcile authoritative running turns.
            refreshAuditStats();
          }
        }
      })
      .catch(() => {
        if (item) refreshChatQueues();
      });
  }

  /**
   * 「立即插话 / 优先下一轮」:
   * - In pre-reply or active-tool phase, gracefully aborts the running turn (`mode: "steer"`) and runs
   *   this message next.
   * - While the active turn is already streaming reply text or settling, safely promotes the item to
   *   the priority queue head (`mode: "queue"`, `prioritized: true`) without cutting off the reply,
   *   and surfaces immediate inline feedback via `queueActionNotice`.
   * Rolls back immediately & reconciles via `refreshChatQueues()` if the RPC fails or returns `promoted: false`.
   */
  function promoteQueueItem(queueId: string) {
    const item = findQueueItem(queueId);
    const convKey = item?.conversationKey ?? activeQueueKey() ?? "anna:global";
    const steerMode = resolveSteerModeForConversation(convKey);
    const prioritizeOnly = steerMode.mode === "priority_next" || item?.prioritized === true;
    const prevSnapshot = item
      ? (chatQueues()[item.conversationKey] ?? []).map((it) => ({ ...it }))
      : null;
    const rollbackOptimistic = () => {
      if (!item || !prevSnapshot) return;
      updateQueueLocally(item.conversationKey, (cur) => {
        const prevItem = prevSnapshot.find((it) => it.id === queueId);
        if (!prevItem) return cur;
        return cur.map((it) =>
          it.id === queueId
            ? {
                ...it,
                mode: prevItem.mode,
                ...(prevItem.prioritized ? { prioritized: true } : { prioritized: undefined }),
              }
            : it,
        );
      });
    };
    if (item) {
      updateQueueLocally(item.conversationKey, (items) => {
        const hit = items.find((it) => it.id === queueId);
        if (!hit) return items;
        if (prioritizeOnly) {
          const steers = items.filter((it) => it.id !== queueId && it.mode === "steer");
          const prioritizedRest = items.filter(
            (it) => it.id !== queueId && it.mode !== "steer" && it.prioritized === true,
          );
          const plainRest = items.filter(
            (it) => it.id !== queueId && it.mode !== "steer" && it.prioritized !== true,
          );
          const updatedHit: ChatQueueItem = { ...hit, mode: "queue", prioritized: true };
          return hit.prioritized
            ? items.map((it) => (it.id === queueId ? updatedHit : it))
            : [...steers, ...prioritizedRest, updatedHit, ...plainRest];
        }
        return [{ ...hit, mode: "steer" as const }, ...items.filter((it) => it.id !== queueId)];
      });
    }
    demoEchoRpc("chat.queue.promote", { queueId });
    if (isDemoMode) {
      if (prioritizeOnly) {
        showQueueActionNotice(convKey, steerMode.reason ?? "replying");
      }
      return;
    }
    if (queueId.startsWith("opt-queue-")) {
      pendingOptQueueActions.set(queueId, "promote");
      return;
    }
    void client
      .callRpc<{
        promoted?: boolean;
        deferredToQueue?: boolean;
        deferReason?: ChatQueueDeferReason;
        conversationKey?: string;
        items?: unknown[];
      }>("chat.queue.promote", { queueId })
      .then((res) => {
        if (res?.promoted === false) {
          if (typeof res.conversationKey === "string" && Array.isArray(res.items)) {
            applyQueueItems(res.conversationKey, res.items);
          } else {
            rollbackOptimistic();
          }
          refreshChatQueues();
          return;
        }
        const resolvedConv =
          typeof res?.conversationKey === "string" && res.conversationKey
            ? res.conversationKey
            : convKey;
        if (res && typeof res.conversationKey === "string") applyQueueItems(res.conversationKey, res.items);
        if (res?.deferredToQueue) {
          showQueueActionNotice(resolvedConv, res.deferReason ?? steerMode.reason ?? "replying");
        } else {
          clearQueueActionNotice(resolvedConv);
        }
      })
      .catch(() => {
        rollbackOptimistic();
        refreshChatQueues();
      });
  }

  /** Re-reads every queue (`chat.queue.list`) after a failed queue RPC. */
  function refreshChatQueues() {
    if (isDemoMode || connectionState() !== "connected") return;
    void client
      .callRpc<{ queues?: Record<string, unknown[]> }>("chat.queue.list", {})
      .then((res) => {
        if (!res || !res.queues || typeof res.queues !== "object") return;
        const next: Record<string, ChatQueueItem[]> = {};
        for (const [key, raw] of Object.entries(res.queues)) {
          const items = Array.isArray(raw)
            ? raw
                .map(parseQueueItem)
                .filter((x): x is ChatQueueItem => x !== null && !isSystemInternalQueueItem(x))
            : [];
          if (items.length > 0) next[key] = items;
        }
        chatQueues.set(next);
      })
      .catch(() => {});
  }

  /** Binds (or with `null` unbinds) ANNA's composer to a project bot. */
  function setAnnaRouteTarget(target: AnnaRouteTarget | null) {
    annaRouteTarget.set(target);
  }

  const ROUTE_CONTEXT_CAP = 400;

  /** Compact quoted context of a briefing card (title / time / summary), capped at ~400 chars. */
  function followupContextBlock(ctx: NonNullable<AnnaRouteTarget["context"]>): string {
    const head = `> [${ctx.time}] ${ctx.title}`.replace(/\s+/g, " ").trim();
    const summary = ctx.summary.replace(/\s+/g, " ").trim();
    let block = summary && summary !== ctx.title ? `${head}\n> ${summary}` : head;
    if (block.length > ROUTE_CONTEXT_CAP) block = `${block.slice(0, ROUTE_CONTEXT_CAP - 1)}…`;
    return block;
  }

  /**
   * Two-layer architecture: project-scoped shortcut (`>` picker / briefing follow-up) routes
   * directly to ANNA's main channel (`channel: "anna"`) with `projectId` context — NEVER sends
   * to the retired `channel: "project"` layer.
   */
  function sendRoutedMessage(
    rawText: string,
    attachments?: ChatAttachment[],
    options?: { sidechatContext?: PluginSidechatContext },
  ): boolean {
    const target = annaRouteTarget();
    const text = rawText.trim();
    if (!target || !text) return false;
    const proj = projects().find((p) => p.id === target.projectId);
    if (!proj) {
      annaRouteTarget.set(null);
      return false;
    }
    const safeAttachments =
      attachments && attachments.length > 0
        ? attachments.map((a) => ({
            ...a,
            previewUrl: sanitizeAttachmentPreviewUrl(a.previewUrl),
          }))
        : undefined;
    const sidechatContext = options?.sidechatContext;
    const receiptId = uid("route");
    const sentAt = Date.now();
    const time = formatTsHHMM(sentAt);

    // Non-switching `@C-xxx` direct Worker dispatch (0 ANNA global orchestrator tokens!)
    if (target.kind === "subagent" && target.subAgentId) {
      const targetSubAgentId = target.subAgentId;
      const targetAgent = proj.agents.find((a) => a.id === targetSubAgentId) ?? null;
      const workerLabel = target.workerCode || targetAgent?.code || target.botName;
      const deliveryMode: ChatDeliveryMode = target.mode === "steer" ? "steer" : "queue";
      const subParams: Record<string, unknown> = {
        channel: "sub_agent",
        projectId: proj.id,
        subAgentId: targetSubAgentId,
        text,
        deliveryMode,
        ...(target.cardId ? { cardId: target.cardId } : {}),
        ...(safeAttachments ? { attachments: safeAttachments } : {}),
        ...(sidechatContext ? { sidechatContext } : {}),
      };
      annaRouteTarget.set(null);
      annaRouteReceipt.set({
        id: receiptId,
        botName: workerLabel,
        kind: "subagent",
        cardCode: target.cardCode,
        status: "sent",
        at: sentAt,
      });
      const markSubFailed = () =>
        annaRouteReceipt.update((r) => (r && r.id === receiptId ? { ...r, status: "failed" } : r));

      if (isDemoMode) {
        demoEchoRpc("chat.send", subParams);
        updateProject(proj.id, (p) => ({
          ...p,
          agents: p.agents.map((a) =>
            a.id === targetSubAgentId
              ? {
                  ...a,
                  status: "running",
                  directMessages: [
                    ...a.directMessages,
                    {
                      id: uid("dm"),
                      kind: "human",
                      sender: "YOU",
                      subtag: userSubLabel(),
                      time,
                      text,
                      attachments: safeAttachments,
                      createdAt: sentAt,
                    },
                  ],
                }
              : a,
          ),
        }));
        if (target.cardId) {
          taskCards.update((list) =>
            list.map((c) =>
              c.id === target.cardId && (c.status === "review" || c.status === "waiting")
                ? { ...c, status: "running" as const, updatedAt: sentAt }
                : c,
            ),
          );
        }
        return true;
      }
      if (connectionState() !== "connected") {
        markSubFailed();
        return true;
      }
      const subStreamKey = `subagent:${targetSubAgentId}`;
      const subMidTurn = isConversationStreaming(subStreamKey);
      if (!subMidTurn) {
        updateProject(proj.id, (p) => ({
          ...p,
          agents: p.agents.map((a) =>
            a.id === targetSubAgentId
              ? {
                  ...a,
                  status: "running",
                  directMessages: [
                    ...a.directMessages,
                    {
                      id: uid("opt-human"),
                      kind: "human",
                      sender: "YOU",
                      subtag: userSubLabel(),
                      time,
                      text,
                      attachments: safeAttachments,
                      createdAt: sentAt,
                    },
                  ],
                }
              : a,
          ),
        }));
      }
      void client.callRpc("chat.send", subParams).catch(() => {
        markSubFailed();
      });
      return true;
    }

    const routedFrom: ChatRoutedFrom =
      target.kind === "followup" ? "anna_briefing_followup" : "anna_console_direct";
    const fullText =
      target.kind === "followup" && target.context
        ? `${followupContextBlock(target.context)}\n\n${text}`
        : text;
    const deliveryMode: ChatDeliveryMode = settings().defaultBusySendMode ?? "queue";
    const mentions = proj.handle ? [proj.handle] : undefined;
    const params: Record<string, unknown> = {
      channel: "anna",
      projectId: proj.id,
      text: fullText,
      routedFrom,
      deliveryMode,
      ...(mentions ? { mentions } : {}),
      ...(safeAttachments ? { attachments: safeAttachments } : {}),
      ...(sidechatContext ? { sidechatContext } : {}),
    };
    annaRouteTarget.set(null);
    annaRouteReceipt.set({ id: receiptId, botName: proj.name, kind: "anna", status: "sent", at: sentAt });
    const markFailed = () =>
      annaRouteReceipt.update((r) => (r && r.id === receiptId ? { ...r, status: "failed" } : r));

    if (isDemoMode) {
      demoEchoRpc("chat.send", params);
      if (isConversationStreaming("anna")) {
        updateQueueLocally("anna:global", (items) => [
          ...items,
          {
            id: uid("opt-queue"),
            conversationKey: "anna:global",
            channel: "anna",
            projectId: proj.id,
            subAgentId: null,
            text: fullText,
            ...(safeAttachments ? { attachments: safeAttachments } : {}),
            ...(mentions ? { mentions } : {}),
            mode: deliveryMode,
            routedFrom,
            createdAt: sentAt,
          },
        ]);
      } else {
        const g = globalState();
        globalState.update((cur) => ({
          ...cur,
          messages: [
            ...cur.messages,
            {
              id: uid("gm"),
              kind: "human",
              sender: "YOU",
              subtag: userSubLabel(),
              time,
              text: fullText,
              projectId: proj.id,
              projectName: proj.name,
              attachments: safeAttachments,
              mentions,
              routedFrom,
              createdAt: sentAt,
            },
            {
              id: uid("gm-r"),
              kind: "anna",
              sender: "ANNA",
              subtag: "",
              cliId: g.cliId,
              modelId: g.modelId,
              thinking: g.thinking,
              time,
              projectId: proj.id,
              projectName: proj.name,
              text: `已收到关于项目 ${proj.name} 的指令：「${text}」，将直接统筹该项目 Worker 推进。`,
              createdAt: sentAt,
            },
          ],
        }));
      }
      return true;
    }
    if (connectionState() !== "connected") {
      markFailed();
      return true;
    }
    const annaMidTurn = isConversationStreaming("anna");
    if (!annaMidTurn) {
      globalState.update((cur) => ({
        ...cur,
        messages: [
          ...cur.messages,
          {
            id: uid("opt-human"),
            kind: "human",
            sender: "YOU",
            subtag: userSubLabel(),
            time,
            text: fullText,
            projectId: proj.id,
            projectName: proj.name,
            attachments: safeAttachments,
            mentions,
            routedFrom,
            createdAt: sentAt,
          },
        ],
      }));
      setConvStreaming("anna", {
        isStreaming: true,
        text: "",
        sender: "ANNA",
        turnId: "",
      });
    }
    void client.callRpc("chat.send", params).catch(() => {
      markFailed();
      if (!annaMidTurn) {
        clearConvStreaming("anna");
      }
    });
    return true;
  }

  function clearAnnaRouteReceipt() {
    if (annaRouteReceipt() !== null) annaRouteReceipt.set(null);
  }

  function clearWorkerRouteReceipt() {
    if (workerRouteReceipt() !== null) workerRouteReceipt.set(null);
  }

  function mapServerMessage(m: Record<string, unknown>): ChatMessage {
    const kind =
      m.senderKind === "human" ||
      m.senderKind === "anna" ||
      m.senderKind === "captain" ||
      m.senderKind === "worker" ||
      m.senderKind === "system" ||
      m.senderKind === "decision"
        ? m.senderKind
        : "system";
    const trace = traceFromMessageMeta(m.meta);
    const meta = m.meta && typeof m.meta === "object" ? (m.meta as Record<string, unknown>) : null;
    const cliRaw = typeof meta?.cli === "string" ? meta.cli : undefined;
    const cliId: CliDriverId | undefined = isCliDriverId(cliRaw) ? cliRaw : undefined;
    const modelId =
      typeof meta?.modelId === "string" && meta.modelId.trim() ? meta.modelId.trim() : undefined;
    const thinkRaw = typeof meta?.thinking === "string" ? meta.thinking : undefined;
    const thinking: ThinkingLevel | undefined =
      thinkRaw === "off" ||
      thinkRaw === "low" ||
      thinkRaw === "medium" ||
      thinkRaw === "high" ||
      thinkRaw === "extra"
        ? thinkRaw
        : undefined;
    const dispatchKindRaw = typeof meta?.dispatchKind === "string" ? meta.dispatchKind : undefined;
    const dispatchMeta: DispatchCardMeta | undefined =
      dispatchKindRaw === "initial_spawn" ||
      dispatchKindRaw === "followup_dispatch" ||
      dispatchKindRaw === "subagent_autowake" ||
      dispatchKindRaw === "cross_project_dispatch"
        ? {
            dispatchKind: dispatchKindRaw,
            ...(typeof meta?.correlationId === "string" ? { correlationId: meta.correlationId } : {}),
            ...(typeof meta?.targetCode === "string" ? { targetCode: meta.targetCode } : {}),
            ...(typeof meta?.projectName === "string" ? { projectName: meta.projectName } : {}),
            ...(meta?.isolationMode === "worktree"
              ? { isolationMode: "worktree" as const }
              : meta?.isolationMode === "direct" || meta?.isolationMode === "readonly"
                ? { isolationMode: "direct" as const }
                : {}),
            ...(typeof meta?.branch === "string" ? { branch: meta.branch } : {}),
          }
        : undefined;
    const handoffCard = normalizeHandoffDeliveryCard(meta, m, projects());
    const resolvedProjectId =
      (typeof m.projectId === "string" && m.projectId) ||
      (typeof meta?.projectId === "string" && meta.projectId) ||
      handoffCard?.projectId ||
      "";
    const routedRaw = meta?.routedFrom;
    const routedFrom: ChatRoutedFrom | undefined =
      routedRaw === "anna_console_direct" ||
      routedRaw === "anna_briefing_followup" ||
      routedRaw === "subagent_autowake" ||
      routedRaw === "network_recovery"
        ? routedRaw
        : undefined;
    const rawContentText = typeof m.contentMd === "string" ? m.contentMd : "";
    const autoWakeDisplay = resolveAutoWakeMessageDisplay({
      kind,
      rawText: rawContentText,
      meta: meta ?? null,
    });
    const resolvedVisibility = autoWakeDisplay.visibility;
    const autoWakeSummary =
      typeof meta?.autoWakeSummary === "string" && meta.autoWakeSummary.trim()
        ? meta.autoWakeSummary.trim()
        : undefined;
    const autoWakeCardCodes = Array.isArray(meta?.autoWakeCardCodes)
      ? meta.autoWakeCardCodes.filter(
          (code): code is string => typeof code === "string" && code.trim().length > 0,
        )
      : undefined;
    const rawForwarded =
      meta?.forwardedFrom && typeof meta.forwardedFrom === "object"
        ? (meta.forwardedFrom as Record<string, unknown>)
        : null;
    const forwardedFrom: ForwardedFromMeta | undefined =
      rawForwarded &&
      typeof rawForwarded.subAgentId === "string" &&
      rawForwarded.subAgentId.trim() &&
      typeof rawForwarded.code === "string" &&
      rawForwarded.code.trim()
        ? {
            subAgentId: rawForwarded.subAgentId.trim(),
            ...(typeof rawForwarded.projectId === "string" && rawForwarded.projectId.trim()
              ? { projectId: rawForwarded.projectId.trim() }
              : {}),
            code: rawForwarded.code.trim(),
            modelLabel:
              typeof rawForwarded.modelLabel === "string" && rawForwarded.modelLabel.trim()
                ? rawForwarded.modelLabel.trim()
                : "",
            ...(typeof rawForwarded.cardCode === "string" && rawForwarded.cardCode.trim()
              ? { cardCode: rawForwarded.cardCode.trim() }
              : { cardCode: null }),
            ...(typeof rawForwarded.projectName === "string" && rawForwarded.projectName.trim()
              ? { projectName: rawForwarded.projectName.trim() }
              : { projectName: null }),
            seqId: typeof rawForwarded.seqId === "number" ? rawForwarded.seqId : 0,
            charCount:
              typeof rawForwarded.charCount === "number"
                ? rawForwarded.charCount
                : rawContentText.length,
            ...(typeof rawForwarded.note === "string" && rawForwarded.note.trim()
              ? { note: rawForwarded.note.trim() }
              : typeof meta?.forwardNote === "string" && meta.forwardNote.trim()
                ? { note: meta.forwardNote.trim() }
                : {}),
          }
        : undefined;
    const cliSwitchMeta: CliSwitchDividerMeta | undefined =
      meta?.kind === "cli_switch_divider" &&
      typeof meta.fromCli === "string" &&
      typeof meta.toCli === "string"
        ? {
            fromCli: meta.fromCli as CliDriverId,
            fromModelId: typeof meta.fromModelId === "string" ? meta.fromModelId : null,
            fromThinking:
              meta.fromThinking === "off" ||
              meta.fromThinking === "low" ||
              meta.fromThinking === "medium" ||
              meta.fromThinking === "high" ||
              meta.fromThinking === "extra"
                ? meta.fromThinking
                : null,
            toCli: meta.toCli as CliDriverId,
            toModelId: typeof meta.toModelId === "string" ? meta.toModelId : null,
            toThinking:
              meta.toThinking === "off" ||
              meta.toThinking === "low" ||
              meta.toThinking === "medium" ||
              meta.toThinking === "high" ||
              meta.toThinking === "extra"
                ? meta.toThinking
                : null,
            switchedAt: typeof meta.switchedAt === "number" ? meta.switchedAt : Date.now(),
          }
        : undefined;
    const cliErrorMeta: CliErrorMeta | undefined =
      meta?.kind === "cli_error"
        ? {
            errorCategory: typeof meta.errorCategory === "string" ? meta.errorCategory : null,
            errorCode:
              typeof meta.errorCode === "string" || typeof meta.errorCode === "number"
                ? String(meta.errorCode)
                : null,
            errorMessage:
              typeof meta.errorMessage === "string" && meta.errorMessage.trim()
                ? meta.errorMessage.trim()
                : rawContentText,
            recoveryHint: typeof meta.recoveryHint === "string" ? meta.recoveryHint : null,
            failedPrompt: typeof meta.failedPrompt === "string" ? meta.failedPrompt : null,
            cli: typeof meta.cli === "string" ? (meta.cli as CliDriverId) : null,
            canSwitchCli: meta.canSwitchCli === true,
          }
        : undefined;
    const traceTurnId =
      typeof meta?.traceTurnId === "string" && meta.traceTurnId.trim()
        ? meta.traceTurnId.trim()
        : typeof meta?.turnId === "string" && meta.turnId.trim()
          ? meta.turnId.trim()
          : undefined;
    const traceSummary =
      typeof meta?.traceStepCount === "number" && meta.traceStepCount > 0
        ? {
            steps: Math.floor(meta.traceStepCount),
            tools:
              typeof meta?.traceToolCount === "number" && meta.traceToolCount >= 0
                ? Math.floor(meta.traceToolCount)
                : 0,
          }
        : undefined;
    return {
      id: String(m.id ?? uid("msg")),
      kind,
      sender: String(m.senderName ?? "ANNA"),
      subtag: String(m.subtag ?? ""),
      time: formatTsHHMM(typeof m.createdAt === "number" ? m.createdAt : undefined),
      text: autoWakeDisplay.text,
      agentId: typeof m.subAgentId === "string" ? m.subAgentId : handoffCard?.subAgentId,
      attachments: normalizeIncomingAttachments(m.attachments),
      ...(trace.length > 0 ? { trace } : {}),
      ...(traceTurnId ? { traceTurnId } : {}),
      ...(traceSummary ? { traceSummary } : {}),
      ...(typeof m.seqId === "number" && m.seqId > 0 ? { seqId: m.seqId } : {}),
      ...(typeof m.decisionId === "string" && m.decisionId ? { decisionId: m.decisionId } : {}),
      ...(typeof m.createdAt === "number" ? { createdAt: m.createdAt } : {}),
      ...(meta?.interrupted === "steer" ? { interrupted: "steer" as const } : {}),
      ...(meta?.interrupted === "user" ? { interrupted: "user" as const } : {}),
      ...(meta?.interrupted === "user" && typeof meta.interruptedAfterMs === "number"
        ? { interruptedAfterMs: meta.interruptedAfterMs }
        : {}),
      ...(cliId ? { cliId } : {}),
      ...(modelId ? { modelId } : {}),
      ...(thinking ? { thinking } : {}),
      ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
      ...(typeof meta?.projectName === "string"
        ? { projectName: meta.projectName }
        : handoffCard?.projectName
          ? { projectName: handoffCard.projectName }
          : {}),
      ...(typeof meta?.projectColor === "string"
        ? { projectColor: meta.projectColor }
        : handoffCard?.projectColor
          ? { projectColor: handoffCard.projectColor }
          : {}),
      ...(meta?.v2Persona === "anna" ? { v2Persona: "anna" as const } : {}),
      ...(dispatchMeta ? { dispatchMeta } : {}),
      ...(handoffCard ? { handoffCard } : {}),
      ...(typeof meta?.correlationId === "string" ? { correlationId: meta.correlationId } : {}),
      ...(routedFrom ? { routedFrom } : {}),
      ...(resolvedVisibility ? { visibility: resolvedVisibility } : {}),
      ...(autoWakeDisplay.backgroundAutoWake ? { backgroundAutoWake: true } : {}),
      ...(autoWakeDisplay.silent ? { silent: true } : {}),
      ...(autoWakeDisplay.autoWakeEscalated ? { autoWakeEscalated: true } : {}),
      ...(autoWakeDisplay.autoWakeFinalDelivery ? { autoWakeFinalDelivery: true } : {}),
      ...(autoWakeSummary ? { autoWakeSummary } : {}),
      ...(autoWakeCardCodes && autoWakeCardCodes.length > 0 ? { autoWakeCardCodes } : {}),
      ...(cliSwitchMeta ? { cliSwitchMeta } : {}),
      ...(cliErrorMeta ? { cliErrorMeta } : {}),
      ...(forwardedFrom ? { forwardedFrom } : {}),
    };
  }

  /**
   * Adds a server message to a conversation unless it is already there (same id): a persisted human
   * message replaces its optimistic echo. Shared by `chat.message` and snapshot hydration, so a
   * message hydrated from the snapshot is never added again when the live event replays it.
   */
  function mergeServerMessage(existing: ChatMessage[], mapped: ChatMessage): ChatMessage[] {
    if (existing.some((x) => x.id === mapped.id)) return existing;
    if (mapped.kind === "human") {
      let optIdx = -1;
      for (let i = existing.length - 1; i >= 0; i--) {
        const x = existing[i]!;
        if (!x.id.startsWith("opt-human-")) continue;
        if (
          x.text === mapped.text ||
          (isSyntheticAttachmentPlaceholder(x.text) &&
            isSyntheticAttachmentPlaceholder(mapped.text) &&
            (x.attachments?.length ?? 0) > 0)
        ) {
          optIdx = i;
          break;
        }
      }
      if (optIdx >= 0) {
        const opt = existing[optIdx]!;
        const mergedAttachments = mergeOptimisticHumanAttachments(opt.attachments, mapped.attachments);
        const reconciled: ChatMessage = {
          ...mapped,
          ...(mergedAttachments && mergedAttachments.length > 0
            ? { attachments: mergedAttachments }
            : {}),
        };
        return existing.map((x, idx) => (idx === optIdx ? reconciled : x));
      }
    }
    const next = [...existing, mapped];
    const last = existing[existing.length - 1];
    if (
      last?.createdAt !== undefined &&
      mapped.createdAt !== undefined &&
      mapped.createdAt < last.createdAt
    ) {
      return sortChatMessages(next);
    }
    return next;
  }

  /** Stable order by server `createdAt` / `seqId`; local-only rows keep their place after dated ones. */
  function sortMessagesByCreatedAt(list: ChatMessage[]): ChatMessage[] {
    return sortChatMessages(list);
  }

  /** `DecisionCardDTO` → the desktop's DecisionCard (`cancelled` counts as no longer pending). */
  function mapServerDecisionCard(raw: unknown): DecisionCard | null {
    if (!raw || typeof raw !== "object") return null;
    const c = raw as Record<string, unknown>;
    if (typeof c.id !== "string" || !c.id || typeof c.projectId !== "string" || !c.projectId) {
      return null;
    }
    const options: DecisionOption[] = Array.isArray(c.options)
      ? (c.options as Array<Record<string, unknown>>)
          .filter((o) => o && typeof o.id === "string" && o.id)
          .map((o) => ({
            id: String(o.id),
            label: typeof o.label === "string" ? o.label : String(o.id),
            sub: typeof o.sub === "string" ? o.sub : "",
            ...(o.rec === true ? { rec: true } : {}),
          }))
      : [];
    return {
      id: c.id,
      projectId: c.projectId,
      agentId: typeof c.subAgentId === "string" ? c.subAgentId : "",
      kicker: typeof c.kicker === "string" ? c.kicker : "",
      title: typeof c.title === "string" ? c.title : "",
      desc: typeof c.description === "string" ? c.description : "",
      ...(typeof c.commandPreview === "string" && c.commandPreview
        ? { command: c.commandPreview }
        : {}),
      ...(c.kind === "user_action" || c.kind === "decision" ? { kind: c.kind } : {}),
      ...(typeof c.actionHint === "string" && c.actionHint.trim()
        ? { actionHint: c.actionHint.trim() }
        : {}),
      ...(c.actionKind === "human_action" || c.actionKind === "external_link" || c.actionKind === "decision"
        ? { actionKind: c.actionKind }
        : {}),
      ...(typeof c.externalUrl === "string" && c.externalUrl ? { externalUrl: c.externalUrl } : {}),
      ...(typeof c.actionInstructions === "string" && c.actionInstructions
        ? { actionInstructions: c.actionInstructions }
        : {}),
      ...(c.riskPreview && typeof c.riskPreview === "object"
        ? { riskPreview: c.riskPreview as DecisionCard["riskPreview"] }
        : {}),
      status: c.status === "pending" ? "pending" : "resolved",
      chosenId: typeof c.chosenOptionId === "string" ? c.chosenOptionId : null,
      resolvedAt:
        c.status === "pending"
          ? null
          : formatTsHHMM(typeof c.resolvedAt === "number" ? c.resolvedAt : undefined),
      options,
    };
  }

  /**
   * Inserts or updates the decision card (one `kind: "decision"` message per card in its project's
   * messages — what 「01 / 等你拍板」, the digest, the chats and the sidebar counts read).
   */
  function upsertDecisionCard(raw: unknown) {
    const card = mapServerDecisionCard(raw);
    if (!card) return;
    const c = raw as Record<string, unknown>;
    const createdAt = typeof c.createdAt === "number" ? c.createdAt : undefined;
    updateProject(card.projectId, (p) => ({ ...p, messages: withDecisionCard(p.messages, card, createdAt) }));
  }

  function withDecisionCard(list: ChatMessage[], card: DecisionCard, createdAt?: number): ChatMessage[] {
    const idx = list.findIndex((m) => m.kind === "decision" && m.card?.id === card.id);
    if (idx >= 0) {
      const prev = list[idx]!.card!;
      // A card resolved locally first keeps its resolved state (events may replay older states).
      if (prev.status === "resolved" && card.status === "pending") return list;
      const next = list.slice();
      next[idx] = { ...list[idx]!, card };
      return next;
    }
    const msg: ChatMessage = {
      id: `decision-${card.id}`,
      kind: "decision",
      sender: card.kicker || card.title,
      subtag: "",
      time: formatTsHHMM(createdAt),
      text: card.title,
      ...(card.agentId ? { agentId: card.agentId } : {}),
      card,
      ...(createdAt !== undefined ? { createdAt } : {}),
    };
    return [...list, msg];
  }

  /** `message.meta.trace` (persisted steps); falls back to live steps of `meta.turnId` when absent. */
  function traceFromMessageMeta(meta: unknown): AgentTraceItem[] {
    if (!meta || typeof meta !== "object") return [];
    const mm = meta as Record<string, unknown>;
    if (Array.isArray(mm.trace)) {
      return mm.trace
        .map(parseTraceItem)
        .filter((x): x is AgentTraceItem => x !== null)
        .sort((a, b) => a.ts - b.ts);
    }
    const metaTurnId =
      typeof mm.traceTurnId === "string" ? mm.traceTurnId : typeof mm.turnId === "string" ? mm.turnId : "";
    if (metaTurnId) {
      const liveEntries = auditLiveByTurnId().get(metaTurnId);
      if (!liveEntries || liveEntries.length === 0) return [];
      return liveEntries.map((e) => e.item).sort((a, b) => a.ts - b.ts);
    }
    return [];
  }

  function mapServerSubAgent(sa: Record<string, unknown>, prev?: SubAgent): SubAgent {
    const cliId = isCliDriverId(sa.cliDriver) ? sa.cliDriver : (prev?.cliId ?? "claude");
    const prov = providerById(cliId);
    const hasRawStatus = typeof sa.status === "string" && sa.status.length > 0;
    const rawStatus = hasRawStatus ? String(sa.status) : "";
    const status: SubAgent["status"] = !hasRawStatus
      ? (prev?.status ?? "queued")
      : rawStatus === "running" || rawStatus === "provisioning"
        ? "running"
        : rawStatus === "failed"
          ? "failed"
          : rawStatus === "waiting" || rawStatus === "stalled"
            ? "waiting"
            : rawStatus === "review"
              ? "review"
              : rawStatus === "ok"
                ? "ok"
                : rawStatus === "discarded" || rawStatus === "pending_gc"
                  ? "discarded"
                  : "queued";
    const nextCode =
      typeof sa.code === "string" && sa.code.trim().length > 0
        ? sa.code.trim()
        : (prev?.code ?? "WORKER-1");
    const nextTaskTitle =
      typeof sa.taskTitle === "string"
        ? sa.taskTitle
        : (prev?.taskTitle ?? "");
    const nextHandle =
      typeof sa.handle === "string" && sa.handle.trim().length > 0
        ? sa.handle.trim()
        : toHandle(nextCode, "worker");
    return {
      id: String(sa.id ?? prev?.id ?? ""),
      handle: nextHandle,
      code: nextCode,
      taskTitle: nextTaskTitle,
      taskSummary:
        typeof sa.taskSummary === "string"
          ? (sanitizeConciseSummary(sa.taskSummary, CARD_SUMMARY_MAX_CHARS) ?? null)
          : sa.taskSummary === null
            ? null
            : (prev?.taskSummary ?? null),
      taskSpecMd:
        typeof sa.taskSpecMd === "string"
          ? sa.taskSpecMd
          : (prev?.taskSpecMd ?? ""),
      checklist: Array.isArray(sa.checklist)
        ? sanitizeTaskChecklist(sa.checklist)
        : sa.checklist === null
          ? []
          : (prev?.checklist ?? []),
      branch:
        typeof sa.branch === "string" && sa.branch.length > 0
          ? sa.branch
          : (prev?.branch ?? "main"),
      worktreePath:
        typeof sa.worktreePath === "string" && sa.worktreePath.trim().length > 0
          ? sa.worktreePath.trim()
          : prev?.worktreePath,
      port:
        typeof sa.portOffset === "number"
          ? `+${sa.portOffset}`
          : (prev?.port ?? "+100"),
      isolationMode:
        sa.isolationMode === "worktree"
          ? "worktree"
          : sa.isolationMode === "direct" || sa.isolationMode === "readonly"
            ? "direct"
            : (prev?.isolationMode ?? "worktree"),
      hasDirectBackup:
        typeof sa.hasDirectBackup === "boolean"
          ? sa.hasDirectBackup
          : (prev?.hasDirectBackup ?? false),
      handoffFromIds: Array.isArray(sa.handoffFromIds)
        ? sa.handoffFromIds.filter((x): x is string => typeof x === "string")
        : (prev?.handoffFromIds ?? []),
      bypassOrchestrator:
        typeof sa.bypassOrchestrator === "boolean"
          ? sa.bypassOrchestrator
          : (prev?.bypassOrchestrator ?? false),
      agentRole:
        sa.agentRole === "companion" || sa.agentRole === "worker"
          ? sa.agentRole
          : prev?.agentRole,
      interruptedAt:
        sa.interruptedAt === null
          ? null
          : typeof sa.interruptedAt === "number" && Number.isFinite(sa.interruptedAt)
            ? sa.interruptedAt
            : status === "running"
              ? null
              : (prev?.interruptedAt ?? null),
      interruptedByRestart:
        status === "waiting" &&
        (sa.interruptedByRestart === true ||
          (sa.interruptedAt !== null &&
            typeof (sa.interruptedAt ?? prev?.interruptedAt) === "number" &&
            Number(sa.interruptedAt ?? prev?.interruptedAt) > 0)),
      activeReleaseId:
        sa.activeReleaseId === null
          ? null
          : typeof sa.activeReleaseId === "string" && sa.activeReleaseId.trim()
            ? sa.activeReleaseId.trim()
            : (prev?.activeReleaseId ?? null),
      contextTokens:
        sa.contextTokens === null
          ? null
          : typeof sa.contextTokens === "number" && Number.isFinite(sa.contextTokens)
            ? sa.contextTokens
            : (prev?.contextTokens ?? null),
      contextWindow:
        sa.contextWindow === null
          ? null
          : typeof sa.contextWindow === "number" && Number.isFinite(sa.contextWindow)
            ? sa.contextWindow
            : (prev?.contextWindow ?? null),
      cliId,
      cli: CLI_DISPLAY_NAME[cliId] ?? prov.name,
      // Server-side per-agent model / thinking (`SubAgentDTO.modelId` / `.thinking`) wins when set.
      modelId:
        typeof sa.modelId === "string" && sa.modelId.trim()
          ? sa.modelId.trim()
          : (prev?.modelId ?? prov.defaultModelId),
      thinking: isThinkingLevel(sa.thinking)
        ? sa.thinking
        : isThinkingLevel(sa.thinkingLevel)
          ? sa.thinkingLevel
          : (prev?.thinking ?? prov.defaultThinking),
      context: isContextWindow(sa.contextWindow)
        ? sa.contextWindow
        : isContextWindow(sa.context)
          ? sa.context
          : (prev?.context ?? prov.defaultContext),
      fast:
        typeof sa.fastMode === "boolean"
          ? sa.fastMode
          : typeof sa.fast === "boolean"
            ? sa.fast
            : (prev?.fast ?? prov.defaultFast),
      workMode:
        sa.workMode === null
          ? null
          : typeof sa.workMode === "string" && sa.workMode.trim()
            ? sa.workMode.trim()
            : prev?.workMode !== undefined
              ? prev.workMode
              : (prov.defaultModeId ?? null),
      status,
      takeover: ptyTakeoverPendingByAgentId()[String(sa.id ?? "")]
        ? (prev?.takeover ?? false)
        : typeof sa.takeoverActive === "boolean"
          ? sa.takeoverActive
          : (prev?.takeover ?? false),
      merged: typeof sa.merged === "boolean" ? sa.merged : (prev?.merged ?? false),
      discarded: hasRawStatus
        ? rawStatus === "discarded" || rawStatus === "pending_gc"
        : (prev?.discarded ?? false),
      archived: hasRawStatus ? rawStatus === "archived" : (prev?.archived ?? false),
      archivedAt:
        typeof sa.archivedAt === "number"
          ? sa.archivedAt
          : sa.archivedAt === null
            ? briefingArchivedIds().includes(String(sa.id ?? ""))
              ? (prev?.archivedAt ?? null)
              : null
            : (prev?.archivedAt ?? null),
      arenaId:
        sa.arenaId !== undefined
          ? typeof sa.arenaId === "string"
            ? sa.arenaId
            : null
          : (prev?.arenaId ?? null),
      arenaSlot:
        sa.arenaSlot !== undefined
          ? typeof sa.arenaSlot === "number"
            ? sa.arenaSlot
            : null
          : (prev?.arenaSlot ?? null),
      parentSubAgentId:
        sa.parentSubAgentId !== undefined
          ? typeof sa.parentSubAgentId === "string"
            ? sa.parentSubAgentId
            : null
          : (prev?.parentSubAgentId ?? null),
      forkGeneration:
        typeof sa.forkGeneration === "number" ? sa.forkGeneration : (prev?.forkGeneration ?? 0),
      retryCount: typeof sa.retryCount === "number" ? sa.retryCount : (prev?.retryCount ?? 0),
      lastErrorCategory:
        sa.lastErrorCategory !== undefined
          ? typeof sa.lastErrorCategory === "string" && sa.lastErrorCategory.trim().length > 0
            ? sa.lastErrorCategory.trim()
            : null
          : sa.lastError === null
            ? null
            : sa.lastError &&
                typeof sa.lastError === "object" &&
                typeof (sa.lastError as Record<string, unknown>).category === "string"
              ? String((sa.lastError as Record<string, unknown>).category).trim() || null
              : (prev?.lastErrorCategory ?? null),
      lastErrorMessage:
        sa.lastErrorMessage !== undefined
          ? typeof sa.lastErrorMessage === "string" && sa.lastErrorMessage.trim().length > 0
            ? sa.lastErrorMessage.trim()
            : null
          : sa.lastError === null
            ? null
            : sa.lastError &&
                typeof sa.lastError === "object" &&
                typeof (sa.lastError as Record<string, unknown>).message === "string"
              ? String((sa.lastError as Record<string, unknown>).message).trim() || null
              : (prev?.lastErrorMessage ?? null),
      lastErrorRecoveryHint:
        sa.lastErrorRecoveryHint !== undefined
          ? typeof sa.lastErrorRecoveryHint === "string" &&
            sa.lastErrorRecoveryHint.trim().length > 0
            ? sa.lastErrorRecoveryHint.trim()
            : null
          : sa.lastError === null
            ? null
            : sa.lastError &&
                typeof sa.lastError === "object" &&
                typeof (sa.lastError as Record<string, unknown>).recoveryHint === "string"
              ? String((sa.lastError as Record<string, unknown>).recoveryHint).trim() || null
              : (prev?.lastErrorRecoveryHint ?? null),
      lastErrorAt:
        sa.lastErrorAt !== undefined
          ? typeof sa.lastErrorAt === "number" && Number.isFinite(sa.lastErrorAt)
            ? sa.lastErrorAt
            : null
          : sa.lastError === null
            ? null
            : sa.lastError &&
                typeof sa.lastError === "object" &&
                typeof (sa.lastError as Record<string, unknown>).at === "number"
              ? ((sa.lastError as Record<string, unknown>).at as number)
              : (prev?.lastErrorAt ?? null),
      lastError: ((): WorkerLastError | null => {
        if (sa.lastError === null) return null;
        if (sa.lastError && typeof sa.lastError === "object") {
          const obj = sa.lastError as Record<string, unknown>;
          const category = typeof obj.category === "string" ? obj.category.trim() : "";
          const message = typeof obj.message === "string" ? obj.message.trim() : "";
          if (!category && !message) return null;
          const code =
            typeof obj.code === "string" || typeof obj.code === "number" ? obj.code : null;
          const recoveryHint =
            typeof obj.recoveryHint === "string" && obj.recoveryHint.trim()
              ? obj.recoveryHint.trim()
              : null;
          const at = typeof obj.at === "number" && Number.isFinite(obj.at) ? obj.at : Date.now();
          const recoverable = typeof obj.recoverable === "boolean" ? obj.recoverable : true;
          return {
            category: category || "process_error",
            ...(code != null ? { code } : {}),
            message: message || category || "Worker execution error",
            ...(recoveryHint ? { recoveryHint } : {}),
            at,
            recoverable,
          };
        }
        if (sa.lastErrorCategory === null && sa.lastErrorMessage === null) return null;
        if (sa.lastErrorCategory !== undefined || sa.lastErrorMessage !== undefined) {
          const cat =
            typeof sa.lastErrorCategory === "string" ? sa.lastErrorCategory.trim() : "";
          const msg =
            typeof sa.lastErrorMessage === "string" ? sa.lastErrorMessage.trim() : "";
          if (!cat && !msg) return null;
          return {
            category: cat || "process_error",
            message: msg || cat,
            ...(typeof sa.lastErrorRecoveryHint === "string" && sa.lastErrorRecoveryHint.trim()
              ? { recoveryHint: sa.lastErrorRecoveryHint.trim() }
              : {}),
            at: typeof sa.lastErrorAt === "number" ? sa.lastErrorAt : Date.now(),
            recoverable: cat !== "auth_error" && cat !== "model_unavailable",
          };
        }
        return prev?.lastError ?? null;
      })(),
      pendingCliHandoff: ((): PendingCliHandoff | null => {
        if (sa.pendingCliHandoff === null) return null;
        if (sa.pendingCliHandoff && typeof sa.pendingCliHandoff === "object") {
          const h = sa.pendingCliHandoff as Record<string, unknown>;
          if (typeof h.fromCli === "string" && typeof h.toCli === "string") {
            return {
              fromCli: h.fromCli as CliDriverId,
              fromModelId: typeof h.fromModelId === "string" ? h.fromModelId : null,
              fromThinking:
                h.fromThinking === "off" ||
                h.fromThinking === "low" ||
                h.fromThinking === "medium" ||
                h.fromThinking === "high" ||
                h.fromThinking === "extra"
                  ? h.fromThinking
                  : null,
              toCli: h.toCli as CliDriverId,
              toModelId: typeof h.toModelId === "string" ? h.toModelId : null,
              toThinking:
                h.toThinking === "off" ||
                h.toThinking === "low" ||
                h.toThinking === "medium" ||
                h.toThinking === "high" ||
                h.toThinking === "extra"
                  ? h.toThinking
                  : null,
              switchedAt: typeof h.switchedAt === "number" ? h.switchedAt : Date.now(),
              switchedAtSeqId: typeof h.switchedAtSeqId === "number" ? h.switchedAtSeqId : 0,
              lastFailedPrompt: typeof h.lastFailedPrompt === "string" ? h.lastFailedPrompt : null,
            };
          }
        }
        return prev?.pendingCliHandoff ?? null;
      })(),
      lastFailedPrompt:
        sa.lastFailedPrompt !== undefined
          ? typeof sa.lastFailedPrompt === "string" && sa.lastFailedPrompt.trim()
            ? sa.lastFailedPrompt.trim()
            : null
          : (prev?.lastFailedPrompt ?? null),
      verifyPassed:
        typeof sa.verifyPassed === "boolean"
          ? sa.verifyPassed
          : sa.verifyPassed === null
            ? null
            : (prev?.verifyPassed ?? null),
      verifyDurationMs:
        typeof sa.verifyDurationMs === "number"
          ? sa.verifyDurationMs
          : sa.verifyDurationMs === null
            ? null
            : (prev?.verifyDurationMs ?? null),
      waitingOn: Array.isArray(sa.dependsOn) ? (sa.dependsOn as string[]) : (prev?.waitingOn ?? []),
      allowedPaths: Array.isArray(sa.allowedPaths)
        ? (sa.allowedPaths as string[])
        : (prev?.allowedPaths ?? ["**"]),
      stats: {
        add: typeof sa.diffAdd === "number" ? sa.diffAdd : (prev?.stats.add ?? 0),
        del: typeof sa.diffDel === "number" ? sa.diffDel : (prev?.stats.del ?? 0),
      },
      logs: prev?.logs ?? [],
      ptyInit: prev?.ptyInit ?? `\x1b[36mPS ${String(sa.branch ?? prev?.branch ?? "main")}>\x1b[0m\r\n`,
      directMessages: prev?.directMessages ?? [],
      files: prev?.files ?? [],
      ...(typeof sa.createdAt === "number"
        ? { createdAt: sa.createdAt }
        : prev?.createdAt !== undefined
          ? { createdAt: prev.createdAt }
          : {}),
      ...(typeof sa.updatedAt === "number"
        ? { updatedAt: sa.updatedAt }
        : prev?.updatedAt !== undefined
          ? { updatedAt: prev.updatedAt }
          : {}),
    };
  }

  function mapServerProject(p: Record<string, unknown>, idx: number, prev?: Project): Project {
    const botKind: BotKind =
      p.botKind === "ops" || p.botKind === "daily" ? p.botKind : "dev";
    const defaults = BOT_KIND_DEFAULTS[botKind];
    const cliId: CliDriverId = isCliDriverId(p.orchestratorCli) ? p.orchestratorCli : "claude";
    const prov = providerById(cliId);
    const mc = (p.modelConfig && typeof p.modelConfig === "object"
      ? (p.modelConfig as Record<string, unknown>)
      : {}) as Record<string, unknown>;
    const rawAgents = Array.isArray(p.subAgents)
      ? (p.subAgents as Array<Record<string, unknown>>)
      : [];
    const mappedAgents = rawAgents.map((sa) =>
      mapServerSubAgent(
        sa,
        prev?.agents.find((a) => a.id === String(sa.id)),
      ),
    );
    const avatarId: BotAvatarId = isBotAvatarId(p.avatarId)
      ? p.avatarId
      : (prev?.avatarId ?? (`bot-${String((idx % 16) + 1).padStart(2, "0")}` as BotAvatarId));
    const pid = String(p.id);
    const hasServerPin =
      (Object.prototype.hasOwnProperty.call(p, "pinned") && p.pinned !== undefined) ||
      (Object.prototype.hasOwnProperty.call(p, "pinnedAt") && p.pinnedAt !== undefined);
    const pinState = resolveProjectPinFields(p, pinnedProjectsFallback.get(pid), prev);
    if (hasServerPin) {
      serverAuthoritativePinIds.add(pid);
      if (pinState.pinned && pinState.pinnedAt) {
        if (pinnedProjectsFallback.get(pid) !== pinState.pinnedAt) {
          pinnedProjectsFallback.set(pid, pinState.pinnedAt);
          persistProjectPinMap();
        }
      } else if (pinnedProjectsFallback.delete(pid)) {
        persistProjectPinMap();
      }
    }
    return {
      id: pid,
      handle:
        typeof p.handle === "string" && p.handle.length > 0
          ? p.handle
          : typeof p.slug === "string" && p.slug.length > 0
            ? p.slug
            : toHandle(String(p.name ?? "bot"), pid),
      name: String(p.name ?? "Project"),
      path: String(p.rootPath ?? ""),
      archived: Boolean(p.archived || p.status === "archived"),
      pinned: pinState.pinned,
      pinnedAt: pinState.pinnedAt,
      botKind,
      groupId: typeof p.groupId === "string" && p.groupId.trim() ? p.groupId.trim() : "",
      sortOrder:
        typeof p.sortOrder === "number" && Number.isFinite(p.sortOrder)
          ? p.sortOrder
          : prev?.sortOrder,
      systemPrompt:
        typeof p.systemPrompt === "string" && p.systemPrompt.length > 0
          ? p.systemPrompt
          : (prev?.systemPrompt ?? defaults.systemPrompt),
      enableWorktree:
        typeof mc.enableWorktree === "boolean"
          ? mc.enableWorktree
          : (prev?.enableWorktree ?? defaults.enableWorktree),
      enableHeartbeat:
        typeof mc.enableHeartbeat === "boolean"
          ? mc.enableHeartbeat
          : (prev?.enableHeartbeat ?? defaults.enableHeartbeat),
      enableMemoryDocs:
        typeof mc.enableMemoryDocs === "boolean"
          ? mc.enableMemoryDocs
          : (prev?.enableMemoryDocs ?? defaults.enableMemoryDocs),
      logoMode: mc.logoMode === "auto" || mc.logoMode === "monogram" ? mc.logoMode : (prev?.logoMode ?? "auto"),
      logoUrl:
        typeof p.logoUrl === "string" && p.logoUrl.trim()
          ? p.logoUrl.trim()
          : p.logoUrl === null
            ? null
            : (prev?.logoUrl ?? null),
      logoPath:
        typeof p.logoPath === "string" && p.logoPath.trim()
          ? p.logoPath.trim()
          : p.logoPath === null
            ? null
            : (prev?.logoPath ?? null),
      avatarId,
      accentIndex: typeof mc.accentIndex === "number" ? mc.accentIndex : (prev?.accentIndex ?? idx),
      detectedLogoId: prev?.detectedLogoId ?? null,
      captainCliId: cliId,
      captainCli: CLI_DISPLAY_NAME[cliId] ?? prov.name,
      captainModelId:
        typeof mc.modelId === "string"
          ? mc.modelId
          : typeof mc.model === "string"
            ? mc.model
            : (prev?.captainModelId ?? prov.defaultModelId),
      captainThinking:
        mc.thinking === "off" ||
        mc.thinking === "low" ||
        mc.thinking === "medium" ||
        mc.thinking === "high" ||
        mc.thinking === "extra"
          ? mc.thinking
          : (prev?.captainThinking ?? prov.defaultThinking),
      captainContext:
        mc.context === "200k" || mc.context === "1m"
          ? mc.context
          : mc.contextWindow === "200k" || mc.contextWindow === "1m"
            ? mc.contextWindow
            : (prev?.captainContext ?? prov.defaultContext),
      captainFast:
        typeof mc.fast === "boolean"
          ? mc.fast
          : typeof mc.fastMode === "boolean"
            ? mc.fastMode
            : (prev?.captainFast ?? prov.defaultFast),
      costSpent: typeof p.costSpentUsd === "number" ? p.costSpentUsd : (prev?.costSpent ?? 0),
      costBudget: typeof p.costBudgetUsd === "number" ? p.costBudgetUsd : (prev?.costBudget ?? 5),
      selectedAgentId: prev?.selectedAgentId || mappedAgents[0]?.id || "",
      selectedFileIdx: prev?.selectedFileIdx ?? 0,
      huddle: prev?.huddle ?? {
        active: Boolean(p.activeMeetingId),
        meetingId: typeof p.activeMeetingId === "string" ? p.activeMeetingId : null,
        topic: "",
        memberIds: [],
        messages: [],
      },
      memory: prev?.memory ?? {
        version: typeof p.memoryVersion === "number" ? p.memoryVersion : 1,
        contextSize: "0.4k",
        preferences: [],
        verifiedFacts: [],
        decisions: [],
      },
      arenas: prev?.arenas ?? [],
      agents: mappedAgents,
      messages: prev?.messages ?? [],
      releaseChannels: Array.isArray(p.releaseChannels)
        ? (p.releaseChannels as unknown[]).filter((c): c is string => typeof c === "string")
        : prev?.releaseChannels ?? [],
      releaseProfiles: Array.isArray(p.releaseProfiles)
        ? sanitizeReleaseProfiles(p.releaseProfiles)
        : prev?.releaseProfiles ?? [],
      releaseSync:
        p.releaseSync && typeof p.releaseSync === "object"
          ? (p.releaseSync as Project["releaseSync"])
          : prev?.releaseSync,
      hasPortablePackager:
        typeof p.hasPortablePackager === "boolean"
          ? p.hasPortablePackager
          : (prev?.hasPortablePackager ?? false),
      isGitRepo:
        typeof p.isGitRepo === "boolean"
          ? p.isGitRepo
          : prev?.isGitRepo,
      defaultBranch:
        typeof p.defaultBranch === "string" && p.defaultBranch.trim()
          ? p.defaultBranch.trim()
          : prev?.defaultBranch,
      integrationBranch:
        typeof p.integrationBranch === "string" && p.integrationBranch.trim()
          ? p.integrationBranch.trim()
          : prev?.integrationBranch,
      enabledRoles:
        p.enabledRoles === null
          ? null
          : Array.isArray(p.enabledRoles)
            ? (p.enabledRoles as unknown[]).filter((x): x is string => typeof x === "string" && x.trim().length > 0)
            : prev?.enabledRoles,
      roleOverrides:
        p.roleOverrides && typeof p.roleOverrides === "object"
          ? sanitizeProjectRoleOverrides(p.roleOverrides)
          : prev?.roleOverrides ?? {},
      activeTeamId:
        p.activeTeamId === null
          ? null
          : typeof p.activeTeamId === "string" && p.activeTeamId.trim()
            ? p.activeTeamId.trim()
            : prev?.activeTeamId,
    };
  }

  type PersistedProviderConfig = {
    enabled?: boolean;
    extraArgs?: string;
    defaultModelId?: string;
    defaultThinking?: ThinkingLevel;
    defaultContext?: ContextWindow;
    defaultFast?: boolean;
  };
  let persistedProviderConfigs: Partial<Record<CliDriverId, PersistedProviderConfig>> = {};

  function parseProviderConfigs(
    raw: unknown,
  ): Partial<Record<CliDriverId, PersistedProviderConfig>> {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: Partial<Record<CliDriverId, PersistedProviderConfig>> = {};
    const rec = raw as Record<string, unknown>;
    for (const cli of CLI_DRIVER_IDS) {
      const entry = rec[cli];
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const e = entry as Record<string, unknown>;
      const parsed: PersistedProviderConfig = {};
      if (typeof e.enabled === "boolean") parsed.enabled = e.enabled;
      if (typeof e.extraArgs === "string") parsed.extraArgs = e.extraArgs;
      if (typeof e.defaultModelId === "string" && e.defaultModelId.trim()) {
        parsed.defaultModelId = e.defaultModelId.trim();
      }
      if (
        e.defaultThinking === "off" ||
        e.defaultThinking === "low" ||
        e.defaultThinking === "medium" ||
        e.defaultThinking === "high" ||
        e.defaultThinking === "extra"
      ) {
        parsed.defaultThinking = e.defaultThinking;
      }
      if (e.defaultContext === "200k" || e.defaultContext === "1m") {
        parsed.defaultContext = e.defaultContext;
      }
      if (typeof e.defaultFast === "boolean") parsed.defaultFast = e.defaultFast;
      if (Object.keys(parsed).length > 0) {
        out[cli] = parsed;
      }
    }
    return out;
  }

  function applyProviderConfigOverride(
    p: CliProviderConfig,
    cfg: PersistedProviderConfig | undefined,
    installed?: boolean,
  ): CliProviderConfig {
    const nextEnabled =
      installed !== undefined
        ? installed
          ? typeof cfg?.enabled === "boolean"
            ? cfg.enabled
            : true
          : false
        : typeof cfg?.enabled === "boolean"
          ? cfg.enabled
            ? !p.healthy && p.version === "not installed"
              ? false
              : true
            : false
          : p.enabled;
    const nextExtraArgs = typeof cfg?.extraArgs === "string" ? cfg.extraArgs : p.extraArgs;
    const nextDefaultModelId =
      cfg?.defaultModelId &&
      (p.models.length === 0 || p.models.some((m) => m.id === cfg.defaultModelId))
        ? cfg.defaultModelId
        : p.defaultModelId;
    const nextDefaultThinking = cfg?.defaultThinking ?? p.defaultThinking;
    const nextDefaultContext = cfg?.defaultContext ?? p.defaultContext;
    const nextDefaultFast = typeof cfg?.defaultFast === "boolean" ? cfg.defaultFast : p.defaultFast;
    if (
      nextEnabled === p.enabled &&
      nextExtraArgs === p.extraArgs &&
      nextDefaultModelId === p.defaultModelId &&
      nextDefaultThinking === p.defaultThinking &&
      nextDefaultContext === p.defaultContext &&
      nextDefaultFast === p.defaultFast
    ) {
      return p;
    }
    return {
      ...p,
      enabled: nextEnabled,
      extraArgs: nextExtraArgs,
      defaultModelId: nextDefaultModelId,
      defaultThinking: nextDefaultThinking,
      defaultContext: nextDefaultContext,
      defaultFast: nextDefaultFast,
    };
  }

  function applyProviderConfigsToProviders(
    curProviders: CliProviderConfig[],
    providerConfigs: Partial<Record<CliDriverId, PersistedProviderConfig>>,
  ): CliProviderConfig[] {
    if (Object.keys(providerConfigs).length === 0) return curProviders;
    return curProviders.map((p) => applyProviderConfigOverride(p, providerConfigs[p.id]));
  }

  function mergeRealCliSupply(
    curProviders: CliProviderConfig[],
    supplyList: Array<Record<string, unknown>>,
    acctMap?: Record<string, Array<Record<string, unknown>>>,
    providerConfigs?: Partial<Record<CliDriverId, PersistedProviderConfig>>,
  ): CliProviderConfig[] {
    const cfgMap = providerConfigs ?? persistedProviderConfigs;
    // Ensure any dynamically reported CLI driver from daemon `cliSupply` is included even if absent from initial list.
    const existingIds = new Set<CliDriverId>(curProviders.map((p) => p.id));
    const baseProviders: CliProviderConfig[] = [...curProviders];
    for (const raw of supplyList) {
      if (isCliDriverId(raw.id) && !existingIds.has(raw.id)) {
        existingIds.add(raw.id);
        baseProviders.push(createCleanProviderStub(raw.id));
      }
    }
    const merged = baseProviders.map((p) => {
      const detected = supplyList.find((d) => d.id === p.id);
      const cfg = cfgMap[p.id];
      const hasAcctMap = Boolean(acctMap && p.id in acctMap);
      const dbAccts = acctMap?.[p.id];
      const mappedAccounts = hasAcctMap
        ? Array.isArray(dbAccts)
          ? dbAccts.map((a) => ({
              id: String(a.id),
              label: String(a.label ?? ""),
              email: String(a.accountEmail ?? ""),
              plan: typeof a.planLabel === "string" ? a.planLabel : "",
              active: Boolean(a.isActive),
              loggedIn: Boolean(a.isActive),
              lastLoginAt:
                typeof a.lastLoginAt === "number" ? formatTsHHMM(a.lastLoginAt) : undefined,
            }))
          : []
        : p.accounts;

      if (!detected) {
        return applyProviderConfigOverride({ ...p, accounts: mappedAccounts }, cfg);
      }

      const installed = Boolean(detected.installed);
      const ready = Boolean(detected.ready || detected.installed);
      const rawModels = Array.isArray(detected.models)
        ? (detected.models as Array<Record<string, unknown>>)
        : [];
      const mappedModels = installed
        ? rawModels
            .filter((m) => typeof m.id === "string" && m.id.trim().length > 0)
            .map((m) => ({
              id: String(m.id),
              label: typeof m.label === "string" && m.label.trim() ? m.label : String(m.id),
              ...(typeof m.badge === "string" && m.badge.trim() ? { badge: m.badge } : {}),
              ...(Array.isArray(m.thinkingLevels)
                ? { thinkingLevels: m.thinkingLevels as CliProviderConfig["defaultThinking"][] }
                : {}),
              ...(Array.isArray(m.contextWindows) && m.contextWindows.length > 0
                ? {
                    contextWindows: m.contextWindows.filter(
                      (cw): cw is ContextWindow => cw === "200k" || cw === "1m",
                    ),
                  }
                : {}),
              supports1M:
                typeof m.supports1M === "boolean"
                  ? m.supports1M
                  : Array.isArray(m.contextWindows) && m.contextWindows.includes("1m"),
              ...(typeof m.contextWindowTokens === "number" && m.contextWindowTokens > 0
                ? { contextWindowTokens: m.contextWindowTokens }
                : {}),
              visibleInPicker: true,
            }))
        : [];

      const detectedDefaultModel =
        installed && typeof detected.defaultModelId === "string" && detected.defaultModelId.trim()
          ? detected.defaultModelId.trim()
          : (mappedModels[0]?.id ?? "");

      const protocol: "ACP" | "stream-json" =
        detected.preferredTransport === "acp" || detected.supportsAcp === true
          ? "ACP"
          : p.protocol;

      const rawModes = Array.isArray(detected.modes)
        ? (detected.modes as Array<Record<string, unknown>>)
            .filter((m) => m && typeof m.id === "string" && m.id.trim().length > 0)
            .map(
              (m): CliWorkModeOptionDTO => ({
                id: String(m.id).trim(),
                label: typeof m.label === "string" && m.label.trim() ? m.label.trim() : String(m.id).trim(),
                ...(typeof m.labelZh === "string" && m.labelZh.trim() ? { labelZh: m.labelZh.trim() } : {}),
                ...(typeof m.description === "string" && m.description.trim()
                  ? { description: m.description.trim() }
                  : {}),
                ...(typeof m.descriptionZh === "string" && m.descriptionZh.trim()
                  ? { descriptionZh: m.descriptionZh.trim() }
                  : {}),
              }),
            )
        : undefined;
      const rawDefaultModeId =
        typeof detected.defaultModeId === "string" && detected.defaultModeId.trim()
          ? detected.defaultModeId.trim()
          : detected.defaultModeId === null
            ? null
            : undefined;
      const resolvedModes = resolveCliWorkModes(p.id, rawModes);
      const resolvedDefaultModeId = resolveDefaultCliWorkMode(p.id, rawModes, rawDefaultModeId);

      return applyProviderConfigOverride(
        {
          ...p,
          protocol,
          binaryPath:
            typeof detected.executablePath === "string" ? detected.executablePath : "",
          version:
            typeof detected.version === "string"
              ? detected.version
              : installed
                ? "installed"
                : "not installed",
          installed,
          healthy: installed && ready,
          enabled: installed,
          defaultModelId: detectedDefaultModel,
          defaultModeId: resolvedDefaultModeId,
          modes: resolvedModes,
          models: mappedModels,
          accounts: mappedAccounts,
          ...(typeof detected.officialUrl === "string" && detected.officialUrl.trim()
            ? { officialUrl: detected.officialUrl.trim() }
            : {}),
          ...(detected.installCommand === null || typeof detected.installCommand === "string"
            ? { installCommand: detected.installCommand }
            : {}),
          ...(detected.installMethod === null || typeof detected.installMethod === "string"
            ? { installMethod: detected.installMethod as CliInstallMethod | null }
            : {}),
          ...(typeof detected.installHint === "string" && detected.installHint.trim()
            ? { installHint: detected.installHint.trim() }
            : {}),
        },
        cfg,
        installed,
      );
    });
    return sortCliProvidersAlpha(merged);
  }

  /**
   * Snapshot → each project's newest human / bot messages (`projectRecentMessages`) and its pending
   * decision cards (`pendingDecisions`). Merged by id into what the store already holds (a later
   * `chat.message` of the same id is skipped); the snapshot is authoritative for what is pending:
   * a card held as pending that the daemon no longer lists was settled while away and is dropped.
   */
  function hydrateProjectMessagesAndDecisions(snap: Record<string, unknown>) {
    const recent =
      snap.projectRecentMessages && typeof snap.projectRecentMessages === "object"
        ? (snap.projectRecentMessages as Record<string, unknown>)
        : {};
    const hasPendingList = Array.isArray(snap.pendingDecisions);
    const pendingRaw = hasPendingList ? (snap.pendingDecisions as unknown[]) : [];
    const pendingByProject = new Map<string, Array<{ card: DecisionCard; createdAt?: number }>>();
    for (const raw of pendingRaw) {
      const card = mapServerDecisionCard(raw);
      if (!card || card.status !== "pending") continue;
      const createdAt = (raw as Record<string, unknown>).createdAt;
      const list = pendingByProject.get(card.projectId) ?? [];
      list.push({ card, ...(typeof createdAt === "number" ? { createdAt } : {}) });
      pendingByProject.set(card.projectId, list);
    }
    const pendingIds = new Set(pendingRaw.map((c) => String((c as Record<string, unknown>)?.id ?? "")));

    projects.update((list) =>
      list.map((p) => {
        let msgs = p.messages;
        if (hasPendingList) {
          const kept = msgs.filter(
            (m) => !(m.kind === "decision" && m.card?.status === "pending" && !pendingIds.has(m.card.id)),
          );
          if (kept.length !== msgs.length) msgs = kept;
        }
        const incoming = Array.isArray(recent[p.id])
          ? (recent[p.id] as Array<Record<string, unknown>>).map(mapServerMessage)
          : [];
        let added = false;
        for (const m of incoming) {
          const next = mergeServerMessage(msgs, m);
          if (next !== msgs) {
            msgs = next;
            added = true;
          }
        }
        for (const { card, createdAt } of pendingByProject.get(p.id) ?? []) {
          const next = withDecisionCard(msgs, card, createdAt);
          if (next !== msgs) {
            msgs = next;
            added = true;
          }
        }
        if (added) msgs = sortMessagesByCreatedAt(msgs);
        return msgs === p.messages ? p : { ...p, messages: msgs };
      }),
    );
  }

  function hydrateActiveStreams(rawStreams: unknown, opts?: { replaceAll?: boolean }) {
    const list = Array.isArray(rawStreams) ? rawStreams : [];
    const hydrated: Record<string, ConversationStreamState> = {};
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const turnId = typeof rec.turnId === "string" ? rec.turnId : "";
      const text = typeof rec.text === "string" ? rec.text : "";
      const sender = typeof rec.senderName === "string" ? rec.senderName : "";
      if (!turnId || countedTurnEnds.has(turnId)) continue;
      const convKey = resolveEventConversationKey(
        {
          projectId: typeof rec.projectId === "string" ? rec.projectId : undefined,
          subAgentId: typeof rec.subAgentId === "string" ? rec.subAgentId : undefined,
          meetingId: typeof rec.meetingId === "string" ? rec.meetingId : undefined,
        },
        rec,
      );
      if (!convKey) continue;
      hydrated[convKey] = {
        isStreaming: true,
        sender,
        turnId,
        text,
      };
    }
    if (opts?.replaceAll) {
      streamingByConv.set(hydrated);
      return;
    }
    if (Object.keys(hydrated).length === 0) return;
    streamingByConv.update((cur) => {
      let changed = false;
      const next = { ...cur };
      for (const [convKey, st] of Object.entries(hydrated)) {
        const existing = next[convKey];
        if (!existing || existing.turnId !== st.turnId || st.text.length >= existing.text.length) {
          next[convKey] = st;
          changed = true;
        }
      }
      return changed ? next : cur;
    });
  }

  function hydrateFromWorkspaceSnapshot(snap: Record<string, unknown>) {
    const hadProjectsBefore = projects().length > 0;
    const prevWaveSnapshot =
      hadProjectsBefore && Array.isArray(snap.projects)
        ? buildWaveSnapshot(activeProjects(), new Set(briefingArchivedIds()))
        : null;
    batch(() => {
      // Clear stale in-flight streaming flags, running turns, and unclosed running traces from any
      // previous socket session before hydrating snapshot, then immediately restore any daemon-buffered
      // activeStreams so newly attached UIs seamlessly resume mid-turn output without losing prefix text.
      hydrateActiveStreams(snap.activeStreams, { replaceAll: true });
      auditStats.update((s) => (s.runningTurns.length > 0 ? { ...s, runningTurns: [] } : s));
      auditLive.update((list) => finalizeRunningAuditTraces(list, () => true, "ok"));
      const sys = snap.systemState as Record<string, unknown> | undefined;
      const snapFullSettings =
        snap.settings && typeof snap.settings === "object"
          ? (snap.settings as Record<string, unknown>)
          : null;
      const rawAnnaCfg =
        (sys?.annaBotSettings && typeof sys.annaBotSettings === "object"
          ? (sys.annaBotSettings as Record<string, unknown>)
          : undefined) ??
        (snapFullSettings?.annaBotSettings && typeof snapFullSettings.annaBotSettings === "object"
          ? (snapFullSettings.annaBotSettings as Record<string, unknown>)
          : undefined);
      const parsedAnna = parseAnnaBotSettings(
        rawAnnaCfg,
        sys?.annaCliDriver ?? snapFullSettings?.annaCliDriver,
      );
      if (sys && typeof sys.breakerActive === "boolean") {
        breakerActive.set(sys.breakerActive);
      }
      if (snap.featureFlags && typeof snap.featureFlags === "object") {
        const rawFlags = snap.featureFlags as Partial<AnnaFeatureFlags>;
        featureFlags.update((prev) => ({
          v2Orchestration:
            typeof rawFlags.v2Orchestration === "boolean"
              ? rawFlags.v2Orchestration
              : prev.v2Orchestration,
          v2Memory:
            typeof rawFlags.v2Memory === "boolean" ? rawFlags.v2Memory : prev.v2Memory,
          v2ForwardCard:
            typeof rawFlags.v2ForwardCard === "boolean"
              ? rawFlags.v2ForwardCard
              : prev.v2ForwardCard,
          v2Probe:
            typeof rawFlags.v2Probe === "boolean" ? rawFlags.v2Probe : prev.v2Probe,
        }));
      }
      if (Array.isArray(snap.modelCooldowns)) {
        modelCooldowns.set(snap.modelCooldowns as ModelCooldownEntryDTO[]);
      }
      if (sys || rawAnnaCfg || parsedAnna.cliId) {
        const rawAnnaHandoff =
          sys?.annaPendingCliHandoff && typeof sys.annaPendingCliHandoff === "object"
            ? (sys.annaPendingCliHandoff as Record<string, unknown>)
            : null;
        const parsedAnnaHandoff: PendingCliHandoff | null | undefined =
          sys?.annaPendingCliHandoff === null
            ? null
            : rawAnnaHandoff &&
                typeof rawAnnaHandoff.fromCli === "string" &&
                typeof rawAnnaHandoff.toCli === "string"
              ? {
                  fromCli: rawAnnaHandoff.fromCli as CliDriverId,
                  fromModelId:
                    typeof rawAnnaHandoff.fromModelId === "string"
                      ? rawAnnaHandoff.fromModelId
                      : null,
                  fromThinking:
                    rawAnnaHandoff.fromThinking === "off" ||
                    rawAnnaHandoff.fromThinking === "low" ||
                    rawAnnaHandoff.fromThinking === "medium" ||
                    rawAnnaHandoff.fromThinking === "high" ||
                    rawAnnaHandoff.fromThinking === "extra"
                      ? rawAnnaHandoff.fromThinking
                      : null,
                  toCli: rawAnnaHandoff.toCli as CliDriverId,
                  toModelId:
                    typeof rawAnnaHandoff.toModelId === "string" ? rawAnnaHandoff.toModelId : null,
                  toThinking:
                    rawAnnaHandoff.toThinking === "off" ||
                    rawAnnaHandoff.toThinking === "low" ||
                    rawAnnaHandoff.toThinking === "medium" ||
                    rawAnnaHandoff.toThinking === "high" ||
                    rawAnnaHandoff.toThinking === "extra"
                      ? rawAnnaHandoff.toThinking
                      : null,
                  switchedAt:
                    typeof rawAnnaHandoff.switchedAt === "number"
                      ? rawAnnaHandoff.switchedAt
                      : Date.now(),
                  switchedAtSeqId:
                    typeof rawAnnaHandoff.switchedAtSeqId === "number"
                      ? rawAnnaHandoff.switchedAtSeqId
                      : 0,
                  lastFailedPrompt:
                    typeof rawAnnaHandoff.lastFailedPrompt === "string"
                      ? rawAnnaHandoff.lastFailedPrompt
                      : null,
                }
              : undefined;
        const rawAnnaErr =
          sys?.annaLastError && typeof sys.annaLastError === "object"
            ? (sys.annaLastError as Record<string, unknown>)
            : null;
        const parsedAnnaErr: WorkerLastError | null | undefined =
          sys?.annaLastError === null
            ? null
            : rawAnnaErr && typeof rawAnnaErr.message === "string"
              ? {
                  category:
                    typeof rawAnnaErr.category === "string" ? rawAnnaErr.category : "process_error",
                  ...(typeof rawAnnaErr.code === "string" || typeof rawAnnaErr.code === "number"
                    ? { code: rawAnnaErr.code }
                    : {}),
                  message: rawAnnaErr.message,
                  ...(typeof rawAnnaErr.recoveryHint === "string"
                    ? { recoveryHint: rawAnnaErr.recoveryHint }
                    : {}),
                  at: typeof rawAnnaErr.at === "number" ? rawAnnaErr.at : Date.now(),
                  recoverable: typeof rawAnnaErr.recoverable === "boolean" ? rawAnnaErr.recoverable : true,
                }
              : undefined;
        const parsedAnnaFailedPrompt =
          sys?.annaLastFailedPrompt === null
            ? null
            : typeof sys?.annaLastFailedPrompt === "string" && sys.annaLastFailedPrompt.trim()
              ? sys.annaLastFailedPrompt.trim()
              : undefined;
        globalState.update((g) => ({
          ...g,
          ...(parsedAnna.cliId
            ? { cliId: parsedAnna.cliId, cli: CLI_DISPLAY_NAME[parsedAnna.cliId] }
            : {}),
          ...(parsedAnna.modelId ? { modelId: parsedAnna.modelId } : {}),
          ...(parsedAnna.thinking ? { thinking: parsedAnna.thinking } : {}),
          ...(parsedAnna.context ? { context: parsedAnna.context } : {}),
          ...(parsedAnna.fast !== undefined ? { fast: parsedAnna.fast } : {}),
          ...(parsedAnna.hasWorkMode ? { workMode: parsedAnna.workMode ?? null } : {}),
          ...(parsedAnna.systemPrompt !== undefined ? { systemPrompt: parsedAnna.systemPrompt } : {}),
          ...(parsedAnna.hasCustomAvatarUrl
            ? { customAvatarUrl: parsedAnna.customAvatarUrl ?? null }
            : {}),
          ...(typeof sys?.globalMemoryVersion === "number"
            ? { memoryVersion: sys.globalMemoryVersion }
            : {}),
          ...(parsedAnnaHandoff !== undefined ? { pendingCliHandoff: parsedAnnaHandoff } : {}),
          ...(parsedAnnaErr !== undefined ? { lastError: parsedAnnaErr } : {}),
          ...(parsedAnnaFailedPrompt !== undefined
            ? { lastFailedPrompt: parsedAnnaFailedPrompt }
            : {}),
          ...(sys?.annaContextTokens === null
            ? { contextTokens: null }
            : typeof sys?.annaContextTokens === "number"
              ? { contextTokens: sys.annaContextTokens }
              : {}),
          ...(sys?.annaContextWindow === null
            ? { contextWindow: null }
            : typeof sys?.annaContextWindow === "number"
              ? { contextWindow: sys.annaContextWindow }
              : {}),
        }));
      }

      // Sync recent ANNA messages from daemon while protecting already-loaded real history
      // against late/empty snapshots (e.g. reconnect race with `loadAnnaHistory`).
      if (Array.isArray(snap.recentAnnaMessages)) {
        const mappedRecent = (snap.recentAnnaMessages as Array<Record<string, unknown>>).map(
          mapServerMessage,
        );
        globalState.update((g) => {
          if (!(isDemoMode || isShowcaseMode) && mappedRecent.length === 0 && g.messages.length > 0) {
            return g;
          }
          if (!(isDemoMode || isShowcaseMode) && mappedRecent.length > 0 && g.messages.length > 0) {
            return {
              ...g,
              messages: mergeChatHistoryMessages(g.messages, mappedRecent),
            };
          }
          return {
            ...g,
            messages: mappedRecent,
          };
        });
      }

      if (Array.isArray(snap.globalMemory)) {
        const mappedGlobalItems: MemoryEntryItem[] = (
          snap.globalMemory as Array<Record<string, unknown>>
        )
          .map((item) => mapGlobalMemoryItem(item))
          .filter((it): it is MemoryEntryItem => it !== null);
        globalState.update((g) => ({
          ...g,
          memoryItems: mappedGlobalItems,
          preferences: mappedGlobalItems
            .filter((it) => it.category === "preference" || it.category === "redline")
            .map((it) => it.content),
        }));
      }

      // Sync real CLI supply detection + real models + accounts + full settings
      const supplyList = Array.isArray(snap.cliSupply)
        ? (snap.cliSupply as Array<Record<string, unknown>>)
        : [];
      const acctMap =
        snap.cliAccounts && typeof snap.cliAccounts === "object"
          ? (snap.cliAccounts as Record<string, Array<Record<string, unknown>>>)
          : {};
      const fullSettings =
        snap.settings && typeof snap.settings === "object"
          ? (snap.settings as Record<string, unknown>)
          : null;

      if (fullSettings) {
        daemonThemeHydrated = true;
        if (
          !themeModeTouchedLocally &&
          (fullSettings.theme === "dark" || fullSettings.theme === "light")
        ) {
          syncBootThemeField(THEME_MODE_STORAGE_KEY, fullSettings.theme);
        }
        if (
          !triRoleTouchedLocally &&
          !surfaceTouchedLocally &&
          typeof fullSettings.surfaceTheme === "string" &&
          THEME_ID_PATTERN.test(fullSettings.surfaceTheme.trim().toLowerCase())
        ) {
          const clean = fullSettings.surfaceTheme.trim().toLowerCase();
          if (isTriRolePresetId(clean) || isLegacyThemeId(clean)) {
            const migrated = migrateTriRolePresetId(clean);
            const activePreset = triRolePreset();
            const keepLocalUpgradePreset =
              hasUnsyncedLegacyTriRolePreset() &&
              activePreset !== null &&
              activePreset !== migrated &&
              (isLegacyThemeId(clean) || clean === DEFAULT_TRI_ROLE_PRESET_ID);
            markBootThemePresetSynced();
            if (keepLocalUpgradePreset) {
              if (surfaceTheme() !== activePreset) surfaceTheme.set(activePreset);
              syncBootThemeField(THEME_TRI_ROLE_PRESET_STORAGE_KEY, activePreset);
              syncBootThemeField(THEME_SURFACE_STORAGE_KEY, activePreset);
              client.sendRpc("settings.update", { surfaceTheme: activePreset });
            } else {
              const presetChanged = activePreset !== migrated;
              if (surfaceTheme() !== migrated) surfaceTheme.set(migrated);
              if (presetChanged) {
                triRolePreset.set(migrated);
                if (triRoleAccentOverride()) {
                  triRoleAccentOverride.set(false);
                }
                syncBootThemeField(THEME_TRI_ROLE_ACCENT_OVERRIDE_STORAGE_KEY, "false");
              }
              syncBootThemeField(THEME_TRI_ROLE_PRESET_STORAGE_KEY, migrated);
              syncBootThemeField(THEME_SURFACE_STORAGE_KEY, migrated);
            }
          } else {
            markBootThemePresetSynced();
            if (surfaceTheme() !== clean) surfaceTheme.set(clean);
            if (triRolePreset() !== null) triRolePreset.set(null);
            if (triRoleAccentOverride()) triRoleAccentOverride.set(false);
            syncBootThemeField(THEME_TRI_ROLE_PRESET_STORAGE_KEY, "none");
            syncBootThemeField(THEME_TRI_ROLE_ACCENT_OVERRIDE_STORAGE_KEY, "false");
            syncBootThemeField(THEME_SURFACE_STORAGE_KEY, clean);
          }
        }
        if (
          !accentTouchedLocally &&
          typeof fullSettings.accentTheme === "string" &&
          THEME_ID_PATTERN.test(fullSettings.accentTheme.trim().toLowerCase())
        ) {
          const clean = fullSettings.accentTheme.trim().toLowerCase();
          const migrated = LEGACY_ACCENT_ID_MAP[clean] ?? clean;
          if (accentTheme() !== migrated) accentTheme.set(migrated);
          syncBootThemeField(THEME_ACCENT_STORAGE_KEY, migrated);
        }
        const rawRadius =
          typeof fullSettings.cornerRadius === "number" && Number.isFinite(fullSettings.cornerRadius)
            ? fullSettings.cornerRadius
            : undefined;
        const rawStyle =
          fullSettings.cornerStyle === "sharp" || fullSettings.cornerStyle === "rounded"
            ? fullSettings.cornerStyle
            : undefined;
        if (!cornerTouchedLocally && (rawRadius !== undefined || rawStyle !== undefined)) {
          const resolved = resolveCornerRadius(rawRadius, rawStyle);
          const derivedStyle = cornerStyleFromRadius(resolved);
          if (cornerRadius() !== resolved) cornerRadius.set(resolved);
          setActiveCornerRadius(resolved);
          syncBootThemeField(THEME_CORNER_RADIUS_STORAGE_KEY, String(resolved));
          syncBootThemeField(THEME_CORNER_STYLE_STORAGE_KEY, derivedStyle);
        }
        if (fullSettings.locale === "zh" || fullSettings.locale === "en") {
          locale.set(fullSettings.locale);
          setGlobalI18nLocale(fullSettings.locale);
          syncBootLocale(fullSettings.locale);
        }
      }

      if (fullSettings) {
        persistedProviderConfigs = parseProviderConfigs(fullSettings.providerConfigs);
      }

      const hydratedAnna = globalState();
      settings.update((cur) => {
        const nextProviders =
          supplyList.length > 0
            ? mergeRealCliSupply(cur.providers, supplyList, acctMap, persistedProviderConfigs)
            : applyProviderConfigsToProviders(cur.providers, persistedProviderConfigs);

        const hasReadyProviders = nextProviders.some((p) => p.enabled && p.models.length > 0);
        const firstReadyProv = nextProviders.find((p) => p.enabled && p.models.length > 0);
        const desiredAnnaCli = parsedAnna.cliId ?? hydratedAnna.cliId ?? cur.annaModel.cli;
        const desiredAnnaModelId = parsedAnna.modelId ?? hydratedAnna.modelId ?? cur.annaModel.modelId;
        const desiredAnnaThinking = parsedAnna.thinking ?? hydratedAnna.thinking ?? cur.annaModel.thinking;
        const desiredAnnaContext = parsedAnna.context ?? hydratedAnna.context ?? cur.annaModel.context;
        const desiredAnnaFast = parsedAnna.fast ?? hydratedAnna.fast ?? cur.annaModel.fast;
        const curAnnaProv = hasReadyProviders
          ? (nextProviders.find(
              (p) => p.id === desiredAnnaCli && p.enabled && p.models.length > 0,
            ) ?? firstReadyProv)
          : undefined;
        const resolvedAnnaCli = curAnnaProv?.id ?? desiredAnnaCli;
        const resolvedAnnaModelId = curAnnaProv
          ? curAnnaProv.models.some((m) => m.id === desiredAnnaModelId)
            ? desiredAnnaModelId
            : (curAnnaProv.defaultModelId || curAnnaProv.models[0]?.id || desiredAnnaModelId || "")
          : desiredAnnaModelId;

        const parsedCap = parseDefaultCaptainModel(fullSettings?.defaultCaptainModel);
        const hasPersistedCap = Boolean(parsedCap.cli || parsedCap.modelId);
        const desiredCapCli = parsedCap.cli ?? cur.defaultCaptainModel.cli;
        const desiredCapModelId = parsedCap.modelId ?? cur.defaultCaptainModel.modelId;
        const desiredCapThinking = parsedCap.thinking ?? cur.defaultCaptainModel.thinking;
        const desiredCapContext = parsedCap.context ?? cur.defaultCaptainModel.context;
        const desiredCapFast = parsedCap.fast ?? cur.defaultCaptainModel.fast;

        const exactCapProv = nextProviders.find(
          (p) => p.id === desiredCapCli && p.enabled && p.models.length > 0,
        );
        // Never overwrite an explicitly persisted defaultCaptainModel (e.g. Antigravity · Gemini 4 Neon)
        // with another provider (e.g. Claude Opus 5.5) when providers finish probing asynchronously.
        const curCapProv = hasReadyProviders
          ? (exactCapProv ?? (hasPersistedCap ? undefined : firstReadyProv))
          : undefined;
        const resolvedCapCli = curCapProv?.id ?? desiredCapCli;
        const resolvedCapModelId = curCapProv
          ? desiredCapModelId &&
            (curCapProv.models.some((m) => m.id === desiredCapModelId) || hasPersistedCap)
            ? desiredCapModelId
            : (curCapProv.defaultModelId || curCapProv.models[0]?.id || desiredCapModelId || "")
          : desiredCapModelId;

        const nextHooks = Array.isArray(snap.hooks)
          ? (snap.hooks as Array<Record<string, unknown>>).map((h) => ({
              id: String(h.id),
              name: String(h.name),
              scope: h.scope === "global" ? "global" : String(h.projectId ?? "global"),
              event: (h.event as HookRule["event"]) ?? "subagent.done",
              actionType:
                h.actionType === "webhook"
                  ? ("webhook" as const)
                  : h.actionType === "notify" || h.actionType === "notification"
                    ? ("notification" as const)
                    : ("powershell" as const),
              target: String(h.targetValue ?? ""),
              enabled: Boolean(h.enabled),
              lastTriggeredAt:
                typeof h.lastRunAt === "number" ? formatTsHHMMSS(h.lastRunAt) : null,
              lastStatus: (h.lastStatus as HookRule["lastStatus"]) ?? "idle",
              lastOutput: typeof h.lastOutput === "string" ? h.lastOutput : undefined,
            }))
          : cur.hooks;

        const nextSchedules = Array.isArray(snap.schedules)
          ? (snap.schedules as Array<Record<string, unknown>>).map((sc) => ({
              id: String(sc.id),
              name: String(sc.name),
              targetBot: sc.targetKind === "project" && sc.projectId ? String(sc.projectId) : "anna",
              triggerKind: (sc.triggerKind as ScheduleTask["triggerKind"]) ?? "interval",
              expression:
                sc.triggerKind === "cron"
                  ? String(sc.cronExpr ?? "0 9 * * *")
                  : `${typeof sc.intervalMinutes === "number" ? sc.intervalMinutes : 30}m`,
              prompt: String(sc.prompt ?? ""),
              enabled: Boolean(sc.enabled),
              precheckCmd: typeof sc.precheckCmd === "string" ? sc.precheckCmd : null,
              precheckTimeoutSec:
                typeof sc.precheckTimeoutSec === "number" ? sc.precheckTimeoutSec : 60,
              missedRunGraceMinutes:
                typeof sc.missedRunGraceMinutes === "number" ? sc.missedRunGraceMinutes : 30,
              once: Boolean(sc.once),
              sessionMode:
                sc.sessionMode === "reuse"
                  ? ("reuse" as ScheduleSessionMode)
                  : ("fresh" as ScheduleSessionMode),
              resultsTo: (typeof sc.resultsTo === "string" ? sc.resultsTo : "bot") as ScheduleResultsTo,
              lastRunAt:
                typeof sc.lastRunAt === "number" ? formatTsHHMMSS(sc.lastRunAt) : null,
              lastStatus: (sc.lastStatus as ScheduleTask["lastStatus"]) ?? "idle",
              nextRunAt:
                typeof sc.nextRunAt === "number" ? formatTsHHMM(sc.nextRunAt) : "已暂停",
              runCount: typeof sc.runCount === "number" ? sc.runCount : 0,
            }))
          : cur.schedules;

        return {
          ...cur,
          defaultGlobalCli: resolvedAnnaCli,
          annaModel: {
            ...cur.annaModel,
            cli: resolvedAnnaCli,
            modelId: resolvedAnnaModelId,
            thinking: desiredAnnaThinking,
            context: desiredAnnaContext,
            fast: desiredAnnaFast,
            workMode: parsedAnna.hasWorkMode
              ? (parsedAnna.workMode ?? null)
              : (hydratedAnna.workMode ?? cur.annaModel.workMode ?? null),
          },
          defaultCaptainModel: {
            ...cur.defaultCaptainModel,
            cli: resolvedCapCli,
            modelId: resolvedCapModelId,
            thinking: desiredCapThinking,
            context: desiredCapContext,
            fast: desiredCapFast,
          },
          ...(fullSettings && Array.isArray(fullSettings.favoriteModels)
            ? { favoriteModels: fullSettings.favoriteModels as string[] }
            : {}),
          ...(fullSettings
            ? {
                guardrails: {
                  ...cur.guardrails,
                  ...(typeof fullSettings.preferredIde === "string"
                    ? { preferredIde: fullSettings.preferredIde as IdeId }
                    : {}),
                  ...(typeof fullSettings.globalBudgetLimitUsd === "number" &&
                  Number.isFinite(fullSettings.globalBudgetLimitUsd) &&
                  fullSettings.globalBudgetLimitUsd > 0
                    ? {
                        globalBudgetLimitUsd: fullSettings.globalBudgetLimitUsd,
                        globalBudgetUsd: fullSettings.globalBudgetLimitUsd,
                      }
                    : typeof fullSettings.globalBudgetUsd === "number" &&
                        Number.isFinite(fullSettings.globalBudgetUsd) &&
                        fullSettings.globalBudgetUsd > 0
                      ? {
                          globalBudgetLimitUsd: fullSettings.globalBudgetUsd,
                          globalBudgetUsd: fullSettings.globalBudgetUsd,
                        }
                      : {}),
                  ...(typeof fullSettings.defaultProjectBudgetUsd === "number"
                    ? { defaultProjectBudgetUsd: fullSettings.defaultProjectBudgetUsd }
                    : {}),
                  budgetControlEnabled: fullSettings.budgetControlEnabled === true,
                  ...(Array.isArray(fullSettings.budgetCliDrivers)
                    ? { budgetCliDrivers: parseBudgetCliDrivers(fullSettings.budgetCliDrivers) }
                    : {}),
                  cliPricing: parseCliPricingTable(fullSettings.cliPricing, cur.guardrails.cliPricing),
                  ...(Array.isArray(fullSettings.copyUntrackedFiles)
                    ? { copyUntrackedFiles: fullSettings.copyUntrackedFiles as string[] }
                    : {}),
                },
                ...(typeof fullSettings.antigravityUsageQuotaEnabled === "boolean"
                  ? { antigravityUsageQuotaEnabled: fullSettings.antigravityUsageQuotaEnabled }
                  : {}),
                ...(fullSettings.quotaDisplay && typeof fullSettings.quotaDisplay === "object"
                  ? { quotaDisplay: normalizeQuotaDisplayConfig(fullSettings.quotaDisplay) }
                  : {}),
                // Absent on the server = unset → neutral「你」/"you"
                userName:
                  typeof fullSettings.userName === "string" ? fullSettings.userName.trim() : "",
                // Absent on the server = default off (clean replies only)
                showProcessInChat: fullSettings.showProcessInChat === true,
                // Absent on the server = default on (smooth UI motion)
                uiAnimationsEnabled: fullSettings.uiAnimationsEnabled !== false,
                // Absent on the server = default left edge of CenterStage
                chatRailPosition: normalizeChatRailPosition(fullSettings.chatRailPosition),
                fileClickAction: fullSettings.fileClickAction === "open" ? "open" : "reveal",
                closeWindowAction:
                  fullSettings.closeWindowAction === "close_directly"
                    ? "close_directly"
                    : "minimize_to_tray",
                defaultBusySendMode:
                  fullSettings.defaultBusySendMode === "queue" ? "queue" : "steer",
                cornerRadius: resolveCornerRadius(
                  typeof fullSettings.cornerRadius === "number" ? fullSettings.cornerRadius : undefined,
                  fullSettings.cornerStyle === "sharp" || fullSettings.cornerStyle === "rounded"
                    ? fullSettings.cornerStyle
                    : undefined,
                ),
                cornerStyle: cornerStyleFromRadius(
                  resolveCornerRadius(
                    typeof fullSettings.cornerRadius === "number" ? fullSettings.cornerRadius : undefined,
                    fullSettings.cornerStyle === "sharp" || fullSettings.cornerStyle === "rounded"
                      ? fullSettings.cornerStyle
                      : undefined,
                  ),
                ),
                releaseAutoArchiveHours: normalizeReleaseAutoArchiveHours(
                  fullSettings.releaseAutoArchiveHours,
                ),
                orchestrationSettings: normalizeOrchestrationSettings(
                  fullSettings.orchestrationSettings,
                ),
                diffStatDisplay: normalizeDiffStatDisplay(fullSettings.diffStatDisplay),
                ignoredCliUpdateVersions: normalizeIgnoredCliUpdateVersions(
                  fullSettings.ignoredCliUpdateVersions,
                ),
                allowPrivateEndpointProbe: fullSettings.allowPrivateEndpointProbe === true,
                strictMemoryInjectionGuard: fullSettings.strictMemoryInjectionGuard !== false,
                allowProxyEnvInAnnaYaml: fullSettings.allowProxyEnvInAnnaYaml === true,
              }
            : {}),
          providers: sortCliProvidersAlpha(nextProviders),
          hooks: nextHooks,
          schedules: nextSchedules,
        };
      });

      // Align ANNA globalState active model with real detected CLI models
      setGlobalUiAnimationsEnabled(settings().uiAnimationsEnabled !== false);
      void Storage.setItem(CLOSE_WINDOW_ACTION_STORAGE_KEY, settings().closeWindowAction).catch(() => {});
      void Storage.setItem(CHAT_RAIL_POSITION_STORAGE_KEY, settings().chatRailPosition).catch(() => {});
      const syncedProviders = settings().providers;
      const annaCur = globalState();
      const matchedAnnaProv =
        syncedProviders.find((p) => p.id === annaCur.cliId && p.enabled && p.models.length > 0) ??
        syncedProviders.find((p) => p.enabled && p.models.length > 0);
      if (matchedAnnaProv) {
        const validModel =
          matchedAnnaProv.models.some((m) => m.id === annaCur.modelId)
            ? annaCur.modelId
            : (matchedAnnaProv.defaultModelId || matchedAnnaProv.models[0]?.id || "");
        globalState.update((g) => ({
          ...g,
          cliId: matchedAnnaProv.id,
          cli: CLI_DISPLAY_NAME[matchedAnnaProv.id],
          modelId: validModel,
        }));
      }

      if (Array.isArray(snap.roleProfiles)) {
        roleProfiles.set(snap.roleProfiles as RoleProfileDTO[]);
      }
      if (Array.isArray(snap.roleGroups)) {
        roleGroups.set(snap.roleGroups as RoleGroupDTO[]);
      }

      if (Array.isArray(snap.botGroups)) {
        botGroups.set(
          (snap.botGroups as Array<Record<string, unknown>>).map((g) => ({
            id: String(g.id),
            name: String(g.name),
            kind: g.kind === "ops" || g.kind === "daily" ? g.kind : "dev",
            collapsed: Boolean(g.collapsed),
            sortOrder: typeof g.sortOrder === "number" ? g.sortOrder : undefined,
          })),
        );
      }

      // Unconditional projects sync (even when empty `[]` — clears any placeholder/stale projects!)
      if (Array.isArray(snap.projects)) {
        const curProjects = projects();
        const mapped = (snap.projects as Array<Record<string, unknown>>).map((p, idx) =>
          mapServerProject(
            p,
            idx,
            curProjects.find((x) => x.id === String(p.id)),
          ),
        );
        projects.set(mapped);
        if (mapped.length === 0) {
          activeProjectId.set("");
          if (talkLevel() === "agent") {
            talkLevel.set("global");
          }
          briefingProjectFilter.set(null);
        } else if (!mapped.some((p) => p.id === activeProjectId())) {
          activeProjectId.set(mapped[0]!.id);
        }
        const curFilter = briefingProjectFilter();
        if (curFilter && !mapped.some((p) => p.id === curFilter && !p.archived)) {
          briefingProjectFilter.set(null);
        }
      }

      hydrateProjectMessagesAndDecisions(snap);

      if (Array.isArray(snap.calendarEvents)) {
        calendarExt.hydrateCalendarEvents(snap.calendarEvents);
      }

      if (Array.isArray(snap.deliverables)) {
        deliverables.set(
          snap.deliverables
            .map(parseDeliverable)
            .filter((x): x is DeliverableItem => x !== null)
            .sort((a, b) => b.createdAt - a.createdAt),
        );
      }

      if (Array.isArray((snap as { taskCards?: unknown }).taskCards)) {
        taskCards.set(
          ((snap as { taskCards: TaskCardRecord[] }).taskCards ?? []).slice().sort(
            (a, b) => b.updatedAt - a.updatedAt || b.seq - a.seq,
          ),
        );
      }

      if (Array.isArray((snap as { releases?: unknown }).releases)) {
        releases.set(
          ((snap as { releases: ReleaseRecord[] }).releases ?? []).slice().sort(
            (a, b) => b.seq - a.seq || b.createdAt - a.createdAt,
          ),
        );
      }

      if (Array.isArray(snap.skills)) {
        skills.set(snap.skills as SkillItem[]);
      }

      // Pending queued messages (only non-empty queues are sent; absent = none pending).
      const nextQueues: Record<string, ChatQueueItem[]> = {};
      if (snap.chatQueues && typeof snap.chatQueues === "object") {
        for (const [key, raw] of Object.entries(snap.chatQueues as Record<string, unknown>)) {
          const items = Array.isArray(raw)
            ? raw.map(parseQueueItem).filter((x): x is ChatQueueItem => x !== null)
            : [];
          if (items.length > 0) nextQueues[key] = items;
        }
      }
      chatQueues.set(nextQueues);
    });
    if (Array.isArray(snap.projects)) {
      const archivedSet = new Set(briefingArchivedIds());
      const nextActiveProjects = activeProjects();
      const fromTransition = prevWaveSnapshot
        ? detectNewWaveAutoArchiveIds(
            prevWaveSnapshot,
            buildWaveSnapshot(nextActiveProjects, archivedSet),
          )
        : [];
      const fromOverlap = collectPriorWaveDoneAgentIds(nextActiveProjects, archivedSet);
      const autoArchiveIds = Array.from(new Set([...fromTransition, ...fromOverlap]));
      if (autoArchiveIds.length > 0) {
        archiveCompletedSubAgents(autoArchiveIds);
      }
    }
  }

  function handleServerEvent(raw: unknown) {
    if (!raw || typeof raw !== "object") return;
    const ev = raw as Record<string, unknown>;
    // Broadcast-only trace / activity events (`seqId: 0`, never journaled): they must never move
    // `lastSeqId`, so they are handled before the journal cursor bookkeeping below.
    if (ev.type === "chat.trace") {
      ingestTraceEvent(ev.payload);
      return;
    }
    if (ev.type === "chat.activity") {
      if (ev.payload && typeof ev.payload === "object") {
        ingestActivityEvent(ev.payload as Record<string, unknown>);
      }
      return;
    }
    // Isolated plugin agent sessions & `.annaplugin` package events: broadcast-only, never routed into chat.
    if (typeof ev.type === "string" && pluginAgents.ingestServerEvent(ev.type, ev.payload)) {
      if (ev.type === "plugin.agent.turn" && ev.payload && typeof ev.payload === "object") {
        const p = ev.payload as Record<string, unknown>;
        const sid = typeof p.sessionId === "string" ? p.sessionId : "";
        const st = typeof p.state === "string" ? p.state : "";
        if (sid) {
          if (st === "running") {
            const label =
              (typeof p.agentName === "string" && p.agentName.trim()) ||
              (typeof p.pluginId === "string" && p.pluginId.trim()) ||
              "Plugin";
            runningPluginSessions.update((cur) =>
              cur[sid] === label ? cur : { ...cur, [sid]: label },
            );
          } else if (st === "done" || st === "error" || st === "aborted") {
            if (sid in runningPluginSessions()) {
              runningPluginSessions.update((cur) => {
                const next = { ...cur };
                delete next[sid];
                return next;
              });
            }
          }
        }
      }
      return;
    }
    if (typeof ev.type === "string" && pluginPackages.ingestServerEvent(ev.type, ev.payload)) {
      return;
    }
    // Ephemeral `/side` pure-chat transient events (`seqId: 0`, broadcast-only, never touch main queue/history).
    if (typeof ev.type === "string" && sideThreads.ingestServerEvent(ev.type, ev.payload)) {
      return;
    }
    // Web / `nsh` Visual Pin Annotator transient events (`visualReview.sessionUpdated` / `visualReview.submitted`).
    if (typeof ev.type === "string" && visualReview.ingestServerEvent(ev.type, ev.payload)) {
      return;
    }
    if (typeof ev.seqId === "number" && ev.seqId > lastSeqId()) {
      lastSeqId.set(ev.seqId);
      daemonInfo.update((cur) => (cur ? { ...cur, seqId: ev.seqId as number } : cur));
    }
    const type = typeof ev.type === "string" ? ev.type : "";
    const payload =
      ev.payload && typeof ev.payload === "object"
        ? (ev.payload as Record<string, unknown>)
        : {};

    if (type === "system.breakerChanged" && typeof payload.breakerActive === "boolean") {
      breakerActive.set(payload.breakerActive);
      return;
    }

    if (type === "system.updateAvailable" && typeof payload.supported === "boolean") {
      const nextUpdating = Boolean(payload.updating);
      updateStatus.set({
        supported: Boolean(payload.supported),
        available: Boolean(payload.available),
        ...(payload.source === "local" || payload.source === "github"
          ? { source: payload.source }
          : {}),
        updating: nextUpdating,
        ...(payload.upgradeMode === "ui_only" || payload.upgradeMode === "full_stack"
          ? { upgradeMode: payload.upgradeMode }
          : {}),
        ...(typeof payload.queuedUntilIdle === "boolean"
          ? { queuedUntilIdle: payload.queuedUntilIdle }
          : {}),
        ...(typeof payload.activeTurnCount === "number"
          ? { activeTurnCount: payload.activeTurnCount }
          : {}),
        currentCommit: typeof payload.currentCommit === "string" ? payload.currentCommit : null,
        latestCommit: typeof payload.latestCommit === "string" ? payload.latestCommit : null,
        latestSubject: typeof payload.latestSubject === "string" ? payload.latestSubject : null,
        sourceRepoPath: typeof payload.sourceRepoPath === "string" ? payload.sourceRepoPath : null,
        installDir: typeof payload.installDir === "string" ? payload.installDir : null,
        ...(typeof payload.currentVersion === "string" || payload.currentVersion === null
          ? { currentVersion: payload.currentVersion }
          : {}),
        ...(typeof payload.latestVersion === "string" || payload.latestVersion === null
          ? { latestVersion: payload.latestVersion }
          : {}),
        ...(typeof payload.releaseUrl === "string" || payload.releaseUrl === null
          ? { releaseUrl: payload.releaseUrl }
          : {}),
        ...(typeof payload.downloadUrl === "string" || payload.downloadUrl === null
          ? { downloadUrl: payload.downloadUrl }
          : {}),
      });
      updateTriggering.set(nextUpdating);
      return;
    }

    if (type === "botGroup.updated" && Array.isArray(payload.groups)) {
      botGroups.set(
        (payload.groups as Array<Record<string, unknown>>).map((g) => ({
          id: String(g.id),
          name: String(g.name),
          kind: g.kind === "ops" || g.kind === "daily" ? g.kind : "dev",
          collapsed: Boolean(g.collapsed),
          sortOrder: typeof g.sortOrder === "number" ? g.sortOrder : undefined,
        })),
      );
      return;
    }

    if (type === "calendar.updated" && Array.isArray(payload.events)) {
      calendarExt.hydrateCalendarEvents(payload.events);
      return;
    }

    if (type === "bookmark.updated" && calendarExt.handleBookmarkEvent(payload)) {
      return;
    }

    if (type === "deliverable.created" && payload.deliverable && typeof payload.deliverable === "object") {
      const parsed = parseDeliverable(payload.deliverable);
      if (parsed) upsertDeliverablesInSignal([parsed]);
      return;
    }

    if (type === "deliverable.updated") {
      const incoming: DeliverableItem[] = [];
      if (payload.deliverable && typeof payload.deliverable === "object") {
        const parsed = parseDeliverable(payload.deliverable);
        if (parsed) incoming.push(parsed);
      }
      if (Array.isArray(payload.deliverables)) {
        for (const raw of payload.deliverables) {
          const parsed = parseDeliverable(raw);
          if (parsed) incoming.push(parsed);
        }
      }
      if (incoming.length > 0) upsertDeliverablesInSignal(incoming);
      return;
    }

    if (type === "deliverable.deleted" && typeof payload.deliverableId === "string") {
      const targetId = payload.deliverableId;
      deliverables.update((list) => list.filter((d) => d.id !== targetId));
      return;
    }

    if ((type === "taskCard.created" || type === "taskCard.updated") && payload.card && typeof payload.card === "object") {
      upsertTaskCardInSignal(payload.card as TaskCardRecord);
      return;
    }

    if ((type === "release.created" || type === "release.updated") && payload.release && typeof payload.release === "object") {
      upsertReleaseInSignal(payload.release as ReleaseRecord);
      return;
    }

    if (type === "release.completed" && payload.release && typeof payload.release === "object") {
      const rel = payload.release as ReleaseRecord;
      upsertReleaseInSignal(rel);
      const ids = Array.isArray(payload.archivedCardIds)
        ? (payload.archivedCardIds as string[])
        : [];
      if (ids.length > 0) {
        const idSet = new Set(ids);
        const now = rel.releasedAt ?? Date.now();
        taskCards.update((prev) =>
          prev.map((c) =>
            idSet.has(c.id)
              ? { ...c, status: "released", releaseId: rel.id, releasedAt: now, archivedAt: now, updatedAt: now }
              : c,
          ),
        );
      }
      return;
    }

    if (type === "scratchpad.pushed" || type === "anna_push_scratchpad") {
      const pushed = coerceIncomingScratchpadPushPayload(payload);
      if (pushed) {
        const projectId =
          typeof ev.projectId === "string" && ev.projectId.trim() ? ev.projectId.trim() : undefined;
        dispatchScratchpadEvent({ kind: "pushed", payload: pushed, ...(projectId ? { projectId } : {}) });
      }
      return;
    }

    if (type === "scratchpad.cleared") {
      dispatchScratchpadEvent({
        kind: "cleared",
        clearedAt: typeof payload.clearedAt === "number" ? payload.clearedAt : Date.now(),
      });
      return;
    }

    if (type === "project.created" && payload.project && typeof payload.project === "object") {
      const pObj = payload.project as Record<string, unknown>;
      const pid = String(pObj.id);
      projects.update((list) => {
        if (list.some((x) => x.id === pid)) return list;
        return [...list, mapServerProject(pObj, list.length)];
      });
      return;
    }

    if (type === "project.updated" && payload.project && typeof payload.project === "object") {
      const pObj = payload.project as Record<string, unknown>;
      const pid = String(pObj.id);
      projects.update((list) =>
        list.map((x, idx) => (x.id === pid ? mapServerProject(pObj, idx, x) : x)),
      );
      return;
    }

    if (type === "project.archived" && typeof payload.projectId === "string") {
      updateProject(payload.projectId, (p) => ({ ...p, archived: true }));
      return;
    }

    if (type === "project.deleted" && typeof payload.projectId === "string") {
      projects.update((list) => list.filter((p) => p.id !== payload.projectId));
      return;
    }

    if (type === "remote.configUpdated" && payload.config && typeof payload.config === "object") {
      remoteConfig.set(payload.config as RemoteHostConfigDTO);
      return;
    }

    if (type === "remote.devicesUpdated" && Array.isArray(payload.devices)) {
      const nextDevices = payload.devices as PairedDeviceDTO[];
      const prevActiveIds = new Set(
        remoteDevices()
          .filter((d) => d.revokedAt === null)
          .map((d) => d.id),
      );
      const hasNewActiveDevice = nextDevices.some(
        (d) => d.revokedAt === null && !prevActiveIds.has(d.id),
      );
      remoteDevices.set(nextDevices);
      if (hasNewActiveDevice && remoteActivePairing() !== null) {
        remoteActivePairing.set(null);
      }
      return;
    }

    if (type === "remote.peersUpdated" && Array.isArray(payload.peers)) {
      const nextPeers = payload.peers as RemotePeerDTO[];
      const prevMergedKey = untracked(remotePeers)
        .filter((p) => normalizeRemotePeerDisplayPrefs(p.displayPrefs).mergeBriefing)
        .map((p) => p.id)
        .sort()
        .join(",");
      remotePeers.set(nextPeers);
      const validIds = new Set(nextPeers.map((p) => p.id));
      remotePeerOverviews.update((map) => {
        let changed = false;
        const next: Record<string, RemotePeerOverviewDTO> = {};
        for (const [k, v] of Object.entries(map)) {
          if (validIds.has(k)) next[k] = v;
          else changed = true;
        }
        return changed ? next : map;
      });
      remotePeerMainChats.update((map) => {
        let changed = false;
        const next: Record<string, RemotePeerMainChatDTO> = {};
        for (const [k, v] of Object.entries(map)) {
          if (validIds.has(k)) next[k] = v;
          else changed = true;
        }
        return changed ? next : map;
      });
      remotePeerMainChatStreams.update((map) => {
        let changed = false;
        const next: Record<string, { turnId: string; senderName: string; text: string }> = {};
        for (const [k, v] of Object.entries(map)) {
          if (validIds.has(k)) next[k] = v;
          else changed = true;
        }
        return changed ? next : map;
      });
      const curCenterPeer = untracked(activeRemotePeerCenterId);
      if (curCenterPeer && !validIds.has(curCenterPeer)) {
        activeRemotePeerCenterId.set(null);
      }
      const nextMergedKey = nextPeers
        .filter((p) => normalizeRemotePeerDisplayPrefs(p.displayPrefs).mergeBriefing)
        .map((p) => p.id)
        .sort()
        .join(",");
      if (nextMergedKey !== prevMergedKey) {
        if (!nextMergedKey) {
          remotePeerBriefings.set([]);
        } else {
          void fetchRemotePeerBriefings({ refresh: true });
        }
      }
      return;
    }

    if (type === "remote.peerMainChatEvent" && payload && typeof payload === "object") {
      const ev = payload as unknown as RemotePeerMainChatEventDTO;
      const pid = typeof ev.peerId === "string" ? ev.peerId.trim() : "";
      if (!pid) return;
      if (ev.kind === "delta" && ev.delta && typeof ev.delta.textDelta === "string") {
        const delta = ev.delta;
        remotePeerMainChatStreams.update((cur) => {
          const prev = cur[pid];
          const sameTurn = prev && (!delta.turnId || !prev.turnId || prev.turnId === delta.turnId);
          return {
            ...cur,
            [pid]: {
              turnId: delta.turnId || prev?.turnId || "",
              senderName: delta.senderName || prev?.senderName || "ANNA",
              text: sameTurn ? prev.text + delta.textDelta : delta.textDelta,
            },
          };
        });
        remotePeerMainChats.update((cur) => {
          const existing = cur[pid];
          if (!existing || existing.annaStatus === "running") return cur;
          return {
            ...cur,
            [pid]: { ...existing, annaStatus: "running", busy: true },
          };
        });
      } else if (ev.kind === "message" && ev.message) {
        const incoming = ev.message;
        remotePeerMainChats.update((cur) => {
          const existing = cur[pid];
          if (!existing) {
            const peer = untracked(remotePeers).find((p) => p.id === pid);
            return {
              ...cur,
              [pid]: {
                peerId: pid,
                hostId: ev.hostId || peer?.hostId || "",
                hostName: ev.hostName || peer?.hostName || "Remote Host",
                customName: peer?.customName ?? null,
                status: peer?.status ?? "online",
                activeTransport: peer?.activeTransport ?? null,
                ok: true,
                degraded: false,
                error: null,
                fetchedAt: Date.now(),
                latencyMs: peer?.latencyMs ?? null,
                annaStatus: incoming.senderKind === "human" ? "running" : "idle",
                busy: incoming.senderKind === "human",
                queuedCount: 0,
                messages: [incoming],
                hasMore: false,
              },
            };
          }
          const filtered = existing.messages.filter((m) => m.id !== incoming.id);
          const merged = [...filtered, incoming].sort((a, b) => {
            if (typeof a.seqId === "number" && typeof b.seqId === "number" && a.seqId !== b.seqId) {
              return a.seqId - b.seqId;
            }
            return a.createdAt - b.createdAt;
          });
          return {
            ...cur,
            [pid]: {
              ...existing,
              ok: true,
              degraded: false,
              fetchedAt: Date.now(),
              messages: merged,
            },
          };
        });
        if (incoming.senderKind !== "human") {
          remotePeerMainChatStreams.update((cur) => {
            if (!(pid in cur)) return cur;
            const next = { ...cur };
            delete next[pid];
            return next;
          });
        }
      } else if (ev.kind === "status" && ev.annaStatus) {
        const nextStatus = ev.annaStatus;
        remotePeerMainChats.update((cur) => {
          const existing = cur[pid];
          if (!existing) return cur;
          return {
            ...cur,
            [pid]: {
              ...existing,
              annaStatus: nextStatus,
              busy: nextStatus === "running",
            },
          };
        });
        if (nextStatus !== "running") {
          remotePeerMainChatStreams.update((cur) => {
            if (!(pid in cur)) return cur;
            const next = { ...cur };
            delete next[pid];
            return next;
          });
        }
      }
      return;
    }

    if (type === "remote.peerBriefingUpdated" && payload && typeof payload === "object") {
      const ev = payload as unknown as RemotePeerBriefingUpdatedEventDTO;
      const pid = typeof ev.peerId === "string" ? ev.peerId.trim() : "";
      if (!pid) return;
      const matched = untracked(remotePeers).find((p) => p.id === pid);
      if (!matched || !normalizeRemotePeerDisplayPrefs(matched.displayPrefs).mergeBriefing) {
        return;
      }
      if (remoteBriefingRefreshTimer) {
        clearTimeout(remoteBriefingRefreshTimer);
      }
      remoteBriefingRefreshTimer = setTimeout(() => {
        remoteBriefingRefreshTimer = null;
        void fetchRemotePeerBriefings({ refresh: true });
      }, 350);
      return;
    }

    if (type === "plan.updated" && payload.plan && typeof payload.plan === "object") {
      const plan = payload.plan as ExecutionPlanDTO;
      const steps = Array.isArray(payload.steps) ? (payload.steps as PlanStepDTO[]) : [];
      if (typeof plan.projectId === "string" && plan.projectId) {
        if (plan.status === "active") {
          projectPlans.update((map) => ({
            ...map,
            [plan.projectId]: { plan, steps },
          }));
        } else {
          projectPlans.update((map) => {
            if (!map[plan.projectId]) return map;
            const copy = { ...map };
            delete copy[plan.projectId];
            return copy;
          });
        }
      }
      return;
    }

    if (type === "roleProfile.updated" && Array.isArray(payload.profiles)) {
      roleProfiles.set(payload.profiles as RoleProfileDTO[]);
      if (Array.isArray(payload.groups)) {
        roleGroups.set(payload.groups as RoleGroupDTO[]);
      }
      return;
    }

    if (type === "orchestration.cooldownUpdated" && Array.isArray(payload.cooldowns)) {
      modelCooldowns.set(payload.cooldowns as ModelCooldownEntryDTO[]);
      return;
    }

    if (type === "theme.catalogUpdated") {
      applyDaemonThemeCatalog(payload as unknown as ThemeCatalogSnapshotDTO);
      return;
    }

    if (type === "settings.updated" && payload.settings && typeof payload.settings === "object") {
      const rec = payload.settings as Record<string, unknown>;
      const nextProc = rec.showProcessInChat;
      if (typeof nextProc === "boolean" && nextProc !== settings().showProcessInChat) {
        settings.update((s) => ({ ...s, showProcessInChat: nextProc }));
      }
      const nextUiAnim = rec.uiAnimationsEnabled;
      if (typeof nextUiAnim === "boolean") {
        setGlobalUiAnimationsEnabled(nextUiAnim);
        if (nextUiAnim !== settings().uiAnimationsEnabled) {
          settings.update((s) => ({ ...s, uiAnimationsEnabled: nextUiAnim }));
        }
      }
      if (rec.chatRailPosition !== undefined) {
        const nextChatRailPos = normalizeChatRailPosition(rec.chatRailPosition);
        if (nextChatRailPos !== settings().chatRailPosition) {
          settings.update((s) => ({ ...s, chatRailPosition: nextChatRailPos }));
        }
        void Storage.setItem(CHAT_RAIL_POSITION_STORAGE_KEY, nextChatRailPos).catch(() => {});
      }
      const nextFileClick = rec.fileClickAction;
      if (
        (nextFileClick === "reveal" || nextFileClick === "open") &&
        nextFileClick !== settings().fileClickAction
      ) {
        settings.update((s) => ({ ...s, fileClickAction: nextFileClick }));
      }
      const nextCloseAction = rec.closeWindowAction;
      if (
        (nextCloseAction === "minimize_to_tray" || nextCloseAction === "close_directly") &&
        nextCloseAction !== settings().closeWindowAction
      ) {
        settings.update((s) => ({ ...s, closeWindowAction: nextCloseAction }));
        void Storage.setItem(CLOSE_WINDOW_ACTION_STORAGE_KEY, nextCloseAction).catch(() => {});
      }
      const nextBusySend = rec.defaultBusySendMode;
      if (
        (nextBusySend === "queue" || nextBusySend === "steer") &&
        nextBusySend !== settings().defaultBusySendMode
      ) {
        settings.update((s) => ({ ...s, defaultBusySendMode: nextBusySend }));
      }
      if (rec.diffStatDisplay !== undefined) {
        const nextDiffStatDisplay = normalizeDiffStatDisplay(rec.diffStatDisplay);
        if (nextDiffStatDisplay !== settings().diffStatDisplay) {
          settings.update((s) => ({ ...s, diffStatDisplay: nextDiffStatDisplay }));
        }
      }
      if (rec.providerConfigs && typeof rec.providerConfigs === "object") {
        persistedProviderConfigs = parseProviderConfigs(rec.providerConfigs);
        settings.update((s) => ({
          ...s,
          providers: applyProviderConfigsToProviders(s.providers, persistedProviderConfigs),
        }));
      }
      if (rec.ignoredCliUpdateVersions !== undefined) {
        const nextIgnored = normalizeIgnoredCliUpdateVersions(rec.ignoredCliUpdateVersions);
        settings.update((s) => ({ ...s, ignoredCliUpdateVersions: nextIgnored }));
      }
      const nextSurface = rec.surfaceTheme;
      if (
        typeof nextSurface === "string" &&
        THEME_ID_PATTERN.test(nextSurface.trim().toLowerCase())
      ) {
        const clean = nextSurface.trim().toLowerCase();
        markBootThemePresetSynced();
        if (isTriRolePresetId(clean) || isLegacyThemeId(clean)) {
          const migrated = migrateTriRolePresetId(clean);
          const presetChanged = migrated !== triRolePreset();
          if (migrated !== surfaceTheme()) surfaceTheme.set(migrated);
          if (presetChanged) {
            triRolePreset.set(migrated);
            if (triRoleAccentOverride()) {
              triRoleAccentOverride.set(false);
            }
            syncBootThemeField(THEME_TRI_ROLE_ACCENT_OVERRIDE_STORAGE_KEY, "false");
          }
          syncBootThemeField(THEME_TRI_ROLE_PRESET_STORAGE_KEY, migrated);
          syncBootThemeField(THEME_SURFACE_STORAGE_KEY, migrated);
        } else {
          if (clean !== surfaceTheme()) surfaceTheme.set(clean);
          if (triRolePreset() !== null) triRolePreset.set(null);
          if (triRoleAccentOverride()) triRoleAccentOverride.set(false);
          syncBootThemeField(THEME_TRI_ROLE_PRESET_STORAGE_KEY, "none");
          syncBootThemeField(THEME_TRI_ROLE_ACCENT_OVERRIDE_STORAGE_KEY, "false");
          syncBootThemeField(THEME_SURFACE_STORAGE_KEY, clean);
        }
      }
      const nextAccent = rec.accentTheme;
      if (
        typeof nextAccent === "string" &&
        THEME_ID_PATTERN.test(nextAccent.trim().toLowerCase())
      ) {
        const clean = nextAccent.trim().toLowerCase();
        const migrated = LEGACY_ACCENT_ID_MAP[clean] ?? clean;
        if (migrated !== accentTheme()) {
          accentTheme.set(migrated);
        }
        syncBootThemeField(THEME_ACCENT_STORAGE_KEY, migrated);
      }
      const nextCornerRadiusRaw =
        typeof rec.cornerRadius === "number" && Number.isFinite(rec.cornerRadius)
          ? rec.cornerRadius
          : undefined;
      const nextCornerStyleRaw =
        rec.cornerStyle === "sharp" || rec.cornerStyle === "rounded" ? rec.cornerStyle : undefined;
      if (nextCornerRadiusRaw !== undefined || nextCornerStyleRaw !== undefined) {
        const resolved = resolveCornerRadius(nextCornerRadiusRaw, nextCornerStyleRaw);
        const derivedStyle = cornerStyleFromRadius(resolved);
        if (
          resolved !== cornerRadius() ||
          resolved !== settings().cornerRadius ||
          derivedStyle !== settings().cornerStyle
        ) {
          applyCornerRadiusLocal(resolved);
        }
        syncBootThemeField(THEME_CORNER_RADIUS_STORAGE_KEY, String(resolved));
        syncBootThemeField(THEME_CORNER_STYLE_STORAGE_KEY, derivedStyle);
      }
      if (typeof rec.releaseAutoArchiveHours === "number" && Number.isFinite(rec.releaseAutoArchiveHours)) {
        const nextHours = normalizeReleaseAutoArchiveHours(rec.releaseAutoArchiveHours);
        if (nextHours !== settings().releaseAutoArchiveHours) {
          settings.update((s) => ({ ...s, releaseAutoArchiveHours: nextHours }));
        }
      }
      if (rec.orchestrationSettings && typeof rec.orchestrationSettings === "object") {
        const nextOrch = normalizeOrchestrationSettings(rec.orchestrationSettings);
        settings.update((s) => ({ ...s, orchestrationSettings: nextOrch }));
      }
      if (
        typeof rec.allowPrivateEndpointProbe === "boolean" ||
        typeof rec.strictMemoryInjectionGuard === "boolean" ||
        typeof rec.allowProxyEnvInAnnaYaml === "boolean"
      ) {
        settings.update((s) => ({
          ...s,
          ...(typeof rec.allowPrivateEndpointProbe === "boolean"
            ? { allowPrivateEndpointProbe: rec.allowPrivateEndpointProbe }
            : {}),
          ...(typeof rec.strictMemoryInjectionGuard === "boolean"
            ? { strictMemoryInjectionGuard: rec.strictMemoryInjectionGuard }
            : {}),
          ...(typeof rec.allowProxyEnvInAnnaYaml === "boolean"
            ? { allowProxyEnvInAnnaYaml: rec.allowProxyEnvInAnnaYaml }
            : {}),
        }));
      }
      if (typeof rec.antigravityUsageQuotaEnabled === "boolean") {
        const nextAgy = rec.antigravityUsageQuotaEnabled;
        if (nextAgy !== settings().antigravityUsageQuotaEnabled) {
          settings.update((s) => ({ ...s, antigravityUsageQuotaEnabled: nextAgy }));
        }
      }
      if (rec.quotaDisplay && typeof rec.quotaDisplay === "object") {
        const nextQuotaDisplay = normalizeQuotaDisplayConfig(rec.quotaDisplay);
        settings.update((s) => ({ ...s, quotaDisplay: nextQuotaDisplay }));
      }
      const parsedCap = parseDefaultCaptainModel(rec.defaultCaptainModel);
      if (
        parsedCap.cli !== undefined ||
        parsedCap.modelId !== undefined ||
        parsedCap.thinking !== undefined ||
        parsedCap.context !== undefined ||
        parsedCap.fast !== undefined
      ) {
        settings.update((s) => ({
          ...s,
          defaultCaptainModel: {
            ...s.defaultCaptainModel,
            ...(parsedCap.cli ? { cli: parsedCap.cli } : {}),
            ...(parsedCap.modelId ? { modelId: parsedCap.modelId } : {}),
            ...(parsedCap.thinking ? { thinking: parsedCap.thinking } : {}),
            ...(parsedCap.context ? { context: parsedCap.context } : {}),
            ...(parsedCap.fast !== undefined ? { fast: parsedCap.fast } : {}),
          },
        }));
      }
      const nextBudgetEnabled = rec.budgetControlEnabled;
      const nextBudgetLimit =
        typeof rec.globalBudgetLimitUsd === "number" &&
        Number.isFinite(rec.globalBudgetLimitUsd) &&
        rec.globalBudgetLimitUsd > 0
          ? rec.globalBudgetLimitUsd
          : typeof rec.globalBudgetUsd === "number" &&
              Number.isFinite(rec.globalBudgetUsd) &&
              rec.globalBudgetUsd > 0
            ? rec.globalBudgetUsd
            : null;
      const hasBudgetDrivers = Array.isArray(rec.budgetCliDrivers);
      const hasCliPricing = Boolean(rec.cliPricing && typeof rec.cliPricing === "object");
      if (
        typeof nextBudgetEnabled === "boolean" ||
        nextBudgetLimit !== null ||
        hasBudgetDrivers ||
        hasCliPricing
      ) {
        settings.update((s) => ({
          ...s,
          guardrails: {
            ...s.guardrails,
            ...(typeof nextBudgetEnabled === "boolean"
              ? { budgetControlEnabled: nextBudgetEnabled }
              : {}),
            ...(nextBudgetLimit !== null
              ? { globalBudgetLimitUsd: nextBudgetLimit, globalBudgetUsd: nextBudgetLimit }
              : {}),
            ...(hasBudgetDrivers
              ? { budgetCliDrivers: parseBudgetCliDrivers(rec.budgetCliDrivers) }
              : {}),
            ...(hasCliPricing
              ? { cliPricing: parseCliPricingTable(rec.cliPricing, s.guardrails.cliPricing) }
              : {}),
          },
        }));
      }
      const rawAnnaCfg =
        rec.annaBotSettings && typeof rec.annaBotSettings === "object"
          ? (rec.annaBotSettings as Record<string, unknown>)
          : undefined;
      const parsedAnna = parseAnnaBotSettings(rawAnnaCfg, rec.annaCliDriver);
      if (
        parsedAnna.cliId !== undefined ||
        parsedAnna.modelId !== undefined ||
        parsedAnna.thinking !== undefined ||
        parsedAnna.context !== undefined ||
        parsedAnna.fast !== undefined ||
        parsedAnna.hasWorkMode ||
        parsedAnna.systemPrompt !== undefined ||
        parsedAnna.hasCustomAvatarUrl
      ) {
        globalState.update((g) => ({
          ...g,
          ...(parsedAnna.cliId
            ? { cliId: parsedAnna.cliId, cli: CLI_DISPLAY_NAME[parsedAnna.cliId] }
            : {}),
          ...(parsedAnna.modelId ? { modelId: parsedAnna.modelId } : {}),
          ...(parsedAnna.thinking ? { thinking: parsedAnna.thinking } : {}),
          ...(parsedAnna.context ? { context: parsedAnna.context } : {}),
          ...(parsedAnna.fast !== undefined ? { fast: parsedAnna.fast } : {}),
          ...(parsedAnna.hasWorkMode ? { workMode: parsedAnna.workMode ?? null } : {}),
          ...(parsedAnna.systemPrompt !== undefined
            ? { systemPrompt: parsedAnna.systemPrompt }
            : {}),
          ...(parsedAnna.hasCustomAvatarUrl
            ? { customAvatarUrl: parsedAnna.customAvatarUrl ?? null }
            : {}),
        }));
        if (
          parsedAnna.cliId !== undefined ||
          parsedAnna.modelId !== undefined ||
          parsedAnna.thinking !== undefined ||
          parsedAnna.context !== undefined ||
          parsedAnna.fast !== undefined ||
          parsedAnna.hasWorkMode
        ) {
          settings.update((s) => ({
            ...s,
            annaModel: {
              ...s.annaModel,
              ...(parsedAnna.cliId ? { cli: parsedAnna.cliId } : {}),
              ...(parsedAnna.modelId ? { modelId: parsedAnna.modelId } : {}),
              ...(parsedAnna.thinking ? { thinking: parsedAnna.thinking } : {}),
              ...(parsedAnna.context ? { context: parsedAnna.context } : {}),
              ...(parsedAnna.fast !== undefined ? { fast: parsedAnna.fast } : {}),
              ...(parsedAnna.hasWorkMode ? { workMode: parsedAnna.workMode ?? null } : {}),
            },
          }));
        }
      }
      return;
    }

    if (type === "chat.queueUpdated" && typeof payload.conversationKey === "string") {
      applyQueueItems(payload.conversationKey, payload.items);
      return;
    }

    if (type === "chat.delta" && typeof payload.textDelta === "string") {
      const convKey = resolveEventConversationKey(ev, payload);
      const nextTurnId = typeof payload.turnId === "string" ? payload.turnId : "";
      // Ignore late / out-of-order delta chunks for turns that already ended (`end_turn` / `exitCode`).
      if (nextTurnId) {
        if (countedTurnEnds.has(nextTurnId)) return;
        const summary = auditTurnSummaries()[nextTurnId];
        if (summary && !isAgentTurnActivelyRunning(summary)) return;
      }
      const nextSender = typeof payload.senderName === "string" ? payload.senderName : "";
      const delta = String(payload.textDelta);
      updateConvStreaming(convKey, (prev) => {
        const isNewTurn = Boolean(nextTurnId && prev.turnId && prev.turnId !== nextTurnId);
        return {
          isStreaming: true,
          sender: nextSender || (isNewTurn ? "" : prev.sender),
          turnId: nextTurnId || prev.turnId,
          text: isNewTurn ? delta : prev.text + delta,
        };
      });
      return;
    }

    // Decision cards: created → a pending card in its project (「01 / 等你拍板」, digest, chats,
    // sidebar count); resolved → the same card flips to resolved and leaves every pending list.
    if (
      (type === "decision.created" || type === "decision.resolved") &&
      payload.card &&
      typeof payload.card === "object"
    ) {
      upsertDecisionCard(payload.card);
      return;
    }

    if (type === "memory.globalUpdated") {
      const nextVersion = typeof payload.version === "number" ? payload.version : undefined;
      const deletedId = typeof payload.deletedId === "string" ? payload.deletedId : undefined;
      const addedItem =
        payload.item && typeof payload.item === "object"
          ? mapGlobalMemoryItem(payload.item as Record<string, unknown>)
          : null;
      globalState.update((g) => {
        let items = [...(g.memoryItems ?? [])];
        if (deletedId) {
          items = items.filter((it) => it.id !== deletedId);
        }
        if (addedItem) {
          items = [addedItem, ...items.filter((it) => it.id !== addedItem.id)];
        }
        return {
          ...g,
          memoryVersion: nextVersion ?? g.memoryVersion,
          memoryItems: items,
          preferences: items
            .filter((it) => it.category === "preference" || it.category === "redline")
            .map((it) => it.content),
        };
      });
      return;
    }

    if (type === "memory.projectUpdated") {
      const projId =
        typeof payload.projectId === "string"
          ? payload.projectId
          : typeof ev.projectId === "string"
            ? ev.projectId
            : "";
      if (projId) {
        const nextVersion = typeof payload.version === "number" ? payload.version : undefined;
        const deletedId = typeof payload.deletedId === "string" ? payload.deletedId : undefined;
        const rawItem =
          payload.item && typeof payload.item === "object"
            ? (payload.item as Record<string, unknown>)
            : null;
        const mapped = rawItem ? mapProjectMemoryItem(rawItem) : null;
        updateProject(projId, (p) => {
          let prefItems = [...(p.memory.preferenceItems ?? [])];
          let factItems = [...(p.memory.factItems ?? [])];
          let decisions = [...p.memory.decisions];
          if (deletedId) {
            prefItems = prefItems.filter((it) => it.id !== deletedId);
            factItems = factItems.filter((it) => it.id !== deletedId);
            decisions = decisions.filter((d) => d.id !== deletedId);
          }
          if (mapped) {
            if (mapped.category === "preference" || mapped.category === "redline") {
              prefItems = [mapped, ...prefItems.filter((it) => it.id !== mapped.id)];
            } else if (mapped.category === "verified_fact") {
              factItems = [mapped, ...factItems.filter((it) => it.id !== mapped.id)];
            } else if (mapped.category === "decision") {
              const dec: MemoryDecisionRecord = {
                id: mapped.id,
                title: mapped.title ? `${mapped.title}：${mapped.content}` : mapped.content,
                by: mapped.by || "ANNA",
                time: mapped.time || formatTsHHMM(Date.now()),
                fresh: true,
              };
              decisions = [dec, ...decisions.filter((d) => d.id !== dec.id)];
            }
          }
          return {
            ...p,
            memory: {
              ...p.memory,
              version: nextVersion ?? p.memory.version,
              preferenceItems: prefItems,
              preferences: prefItems.map((it) => it.content),
              factItems,
              verifiedFacts: factItems.map((it) => it.content),
              decisions,
            },
          };
        });
      }
      return;
    }

    if (type === "memory.v2Updated") {
      const action = typeof payload.action === "string" ? payload.action : "";
      const deletedId = typeof payload.deletedId === "string" ? payload.deletedId : undefined;
      const incomingNode =
        payload.node && typeof payload.node === "object"
          ? (payload.node as MemoryNodeDTO)
          : undefined;
      if (deletedId) {
        memoryV2Nodes.update((list) => list.filter((n) => n.id !== deletedId));
      } else if (incomingNode && typeof incomingNode.id === "string") {
        memoryV2Nodes.update((list) => {
          const exists = list.some((n) => n.id === incomingNode.id);
          if (!exists) return [incomingNode, ...list];
          return list.map((n) => (n.id === incomingNode.id ? incomingNode : n));
        });
      } else if (action === "consolidate") {
        void loadMemoryV2({ force: true });
      }
      return;
    }

    if (type === "chat.message" && payload.message && typeof payload.message === "object") {
      const m = payload.message as Record<string, unknown>;
      const mapped = mapServerMessage(m);
      const mergeMessage = (existing: ChatMessage[]): ChatMessage[] =>
        mergeServerMessage(existing, mapped);

      // The DecisionGate's own post of a card (`senderKind: "decision"`): the card already shows as
      // its decision message (from `decision.created` / the snapshot) — never a second copy.
      if (
        m.senderKind === "decision" &&
        typeof m.decisionId === "string" &&
        typeof m.projectId === "string" &&
        projects()
          .find((p) => p.id === m.projectId)
          ?.messages.some((x) => x.kind === "decision" && x.card?.id === m.decisionId)
      ) {
        return;
      }

      if (shouldClearStreamingOnMessage(mapped.kind, m.channel)) {
        const convKey = resolveEventConversationKey(ev, m);
        if (convKey) {
          const metaObj =
            m.meta && typeof m.meta === "object"
              ? (m.meta as Record<string, unknown>)
              : null;
          const msgTurnId =
            typeof metaObj?.traceTurnId === "string"
              ? metaObj.traceTurnId
              : typeof metaObj?.turnId === "string"
                ? metaObj.turnId
                : "";
          const curStream = streamingByConv()[convKey];
          const isStaleTurn = Boolean(
            msgTurnId && curStream?.turnId && curStream.turnId !== msgTurnId,
          );
          if (!isStaleTurn) {
            clearConvStreaming(convKey);
            const settledTurnId = msgTurnId || curStream?.turnId || "";
            if (settledTurnId) {
              markTurnEnded(settledTurnId);
              auditLive.update((list) =>
                finalizeRunningAuditTraces(list, (e) => e.item.turnId === settledTurnId, "ok"),
              );
              auditStats.update((s) =>
                s.runningTurns.some((t) => t.turnId === settledTurnId)
                  ? { ...s, runningTurns: s.runningTurns.filter((t) => t.turnId !== settledTurnId) }
                  : s,
              );
            } else {
              // Final assistant reply without traceTurnId (e.g. 0-step reply on legacy daemon):
              // clear any runningTurn for this scope that started at or before this message.
              const msgAt = mapped.createdAt ?? Date.now();
              auditStats.update((s) => {
                const filtered = s.runningTurns.filter((t) => {
                  if (resolveScopeConversationKey(t.scope) === convKey && t.startedAt <= msgAt) {
                    markTurnEnded(t.turnId);
                    return false;
                  }
                  return true;
                });
                return filtered.length === s.runningTurns.length
                  ? s
                  : { ...s, runningTurns: filtered };
              });
              auditLive.update((list) =>
                finalizeRunningAuditTraces(
                  list,
                  (e) => resolveScopeConversationKey(e.scope) === convKey && e.item.ts <= msgAt,
                  "ok",
                ),
              );
            }
          }
        }
      }

      const isLiveAssistantReply =
        (mapped.kind === "anna" || mapped.kind === "worker" || mapped.kind === "captain") &&
        !mapped.interrupted &&
        !mapped.cliErrorMeta;

      if (m.channel === "anna") {
        if (mapped.kind === "human") {
          pruneQueueItemMatchingHumanMessage("anna:global", mapped);
        }
        const alreadyPresent = globalState().messages.some((existing) => existing.id === mapped.id);
        globalState.update((g) => {
          const nextMsgs = mergeMessage(g.messages);
          if (mapped.cliErrorMeta) {
            return {
              ...g,
              messages: nextMsgs,
              lastError: {
                category: mapped.cliErrorMeta.errorCategory || "process_error",
                ...(mapped.cliErrorMeta.errorCode ? { code: mapped.cliErrorMeta.errorCode } : {}),
                message: mapped.cliErrorMeta.errorMessage,
                ...(mapped.cliErrorMeta.recoveryHint
                  ? { recoveryHint: mapped.cliErrorMeta.recoveryHint }
                  : {}),
                at: mapped.createdAt ?? Date.now(),
                recoverable: true,
              },
              ...(mapped.cliErrorMeta.failedPrompt
                ? { lastFailedPrompt: mapped.cliErrorMeta.failedPrompt }
                : {}),
            };
          }
          if (mapped.kind === "anna") {
            return {
              ...g,
              messages: nextMsgs,
              lastError: null,
              lastFailedPrompt: null,
              pendingCliHandoff: null,
            };
          }
          return { ...g, messages: nextMsgs };
        });
        if (isLiveAssistantReply && !alreadyPresent) {
          dispatchLiveAssistantMessage({
            message: mapped,
            channel: "anna",
            ...(typeof m.projectId === "string" ? { projectId: m.projectId } : {}),
          });
        }
      } else if (m.channel === "project" && typeof m.projectId === "string") {
        // Read-only legacy compatibility: retain archived project messages passively and
        // mirror any HandoffDeliveryCard onto ANNA's main channel so deliveries stay visible.
        updateProject(m.projectId, (p) => ({ ...p, messages: mergeMessage(p.messages) }));
        if (mapped.handoffCard) {
          globalState.update((g) => ({ ...g, messages: mergeMessage(g.messages) }));
        }
      } else if (
        m.channel === "sub_agent" &&
        typeof m.projectId === "string" &&
        typeof m.subAgentId === "string"
      ) {
        if (mapped.kind === "human") {
          pruneQueueItemMatchingHumanMessage(`subagent:${m.subAgentId}`, mapped);
        }
        const alreadyPresent = Boolean(
          projects()
            .find((p) => p.id === m.projectId)
            ?.agents.find((a) => a.id === m.subAgentId)
            ?.directMessages.some((existing) => existing.id === mapped.id),
        );
        updateProject(m.projectId, (p) => ({
          ...p,
          agents: p.agents.map((a) =>
            a.id === m.subAgentId
              ? { ...a, directMessages: mergeMessage(a.directMessages) }
              : a,
          ),
        }));
        if (isLiveAssistantReply && !alreadyPresent) {
          dispatchLiveAssistantMessage({
            message: mapped,
            channel: "sub_agent",
            projectId: m.projectId,
            subAgentId: m.subAgentId,
          });
        }
      }
      return;
    }

    if (type === "chat.cliSwitched") {
      const ch = payload.channel === "sub_agent" ? "sub_agent" : "anna";
      const toCli = typeof payload.toCli === "string" ? (payload.toCli as CliDriverId) : null;
      if (!toCli) return;
      const toModelId = typeof payload.toModelId === "string" ? payload.toModelId : "";
      const toThinking =
        payload.toThinking === "off" ||
        payload.toThinking === "low" ||
        payload.toThinking === "medium" ||
        payload.toThinking === "high" ||
        payload.toThinking === "extra"
          ? payload.toThinking
          : undefined;
      const hasToWorkMode = "toWorkMode" in payload;
      const toWorkMode = hasToWorkMode
        ? typeof payload.toWorkMode === "string" && payload.toWorkMode.trim()
          ? payload.toWorkMode.trim()
          : null
        : undefined;
      const pendingHandoff =
        payload.pendingHandoff && typeof payload.pendingHandoff === "object"
          ? (payload.pendingHandoff as PendingCliHandoff)
          : null;
      const cliChanged = payload.cliChanged === true;

      if (ch === "anna") {
        const prov = providerById(toCli);
        const resolvedModel = toModelId || prov.defaultModelId || globalState().modelId;
        const resolvedWorkMode = hasToWorkMode
          ? toWorkMode
          : cliChanged
            ? (prov.defaultModeId ?? resolveDefaultCliWorkMode(toCli))
            : undefined;
        globalState.update((g) => ({
          ...g,
          cliId: toCli,
          cli: CLI_DISPLAY_NAME[toCli],
          modelId: resolvedModel,
          ...(toThinking ? { thinking: toThinking } : {}),
          ...(resolvedWorkMode !== undefined ? { workMode: resolvedWorkMode } : {}),
          pendingCliHandoff: pendingHandoff,
          ...(cliChanged ? { lastError: null, contextTokens: null, contextWindow: null } : {}),
        }));
        settings.update((s) => ({
          ...s,
          annaModel: {
            ...s.annaModel,
            cli: toCli,
            modelId: resolvedModel,
            ...(toThinking ? { thinking: toThinking } : {}),
            ...(resolvedWorkMode !== undefined ? { workMode: resolvedWorkMode } : {}),
          },
        }));
      } else if (typeof payload.subAgentId === "string" && typeof payload.projectId === "string") {
        const sid = payload.subAgentId;
        const pid = payload.projectId;
        const prov = providerById(toCli);
        const resolvedWorkMode = hasToWorkMode
          ? toWorkMode
          : cliChanged
            ? (prov.defaultModeId ?? resolveDefaultCliWorkMode(toCli))
            : undefined;
        updateProject(pid, (p) => ({
          ...p,
          agents: p.agents.map((a) =>
            a.id === sid
              ? {
                  ...a,
                  cliId: toCli,
                  cli: CLI_DISPLAY_NAME[toCli],
                  modelId: toModelId || prov.defaultModelId || a.modelId,
                  ...(toThinking ? { thinking: toThinking } : {}),
                  ...(resolvedWorkMode !== undefined ? { workMode: resolvedWorkMode } : {}),
                  pendingCliHandoff: pendingHandoff,
                  ...(cliChanged ? { contextTokens: null, contextWindow: null } : {}),
                  ...(cliChanged && a.status === "failed"
                    ? {
                        status: "waiting" as const,
                        lastError: null,
                        lastErrorCategory: null,
                        lastErrorMessage: null,
                        lastErrorRecoveryHint: null,
                        lastErrorAt: null,
                      }
                    : {}),
                }
              : a,
          ),
        }));
      }
      return;
    }

    if (type === "terminal.stdout" || type === "terminal.replay") {
      const targetSubAgentId = String(
        payload.subAgentId ?? (raw as Record<string, unknown>).subAgentId ?? "",
      ).trim();
      const text = typeof payload.text === "string" ? payload.text : "";
      if (targetSubAgentId && text.length > 0) {
        emitPtyChunk(resolvePtyAgentKey(targetSubAgentId), text, type === "terminal.replay");
      }
      return;
    }

    if (
      type === "subagent.spawned" ||
      type === "subagent.updated" ||
      type === "subagent.forked" ||
      type === "subagent.retried" ||
      type === "subagent.discarded" ||
      type === "subagent.statusChanged" ||
      type === "subagent.checklistUpdated" ||
      type === "subagent.handoff"
    ) {
      const saObj: Record<string, unknown> | null =
        payload.subAgent && typeof payload.subAgent === "object"
          ? (payload.subAgent as Record<string, unknown>)
          : typeof payload.subAgentId === "string" && payload.subAgentId
            ? { ...payload, id: payload.subAgentId }
            : typeof payload.id === "string" && payload.id
              ? payload
              : null;
      if (saObj) {
        const sid = String(saObj.id ?? "");
        const rawPid = String(saObj.projectId ?? ev.projectId ?? "");
        const pid =
          rawPid ||
          (sid ? (projects().find((p) => p.agents.some((a) => a.id === sid))?.id ?? "") : "");
        if (pid && sid) {
          const archivedSetBefore = new Set(briefingArchivedIds());
          const prevWaveSnapshot = buildWaveSnapshot(activeProjects(), archivedSetBefore);
          let prevSaBeforeUpdate: SubAgent | undefined;
          let latestMappedSa: SubAgent | null = null;
          let projNameForAlert = "";
          let projAgentsAfter: SubAgent[] = [];
          updateProject(pid, (p) => {
            projNameForAlert = p.name;
            const prevSa = p.agents.find((a) => a.id === sid);
            prevSaBeforeUpdate = prevSa;
            const mappedSa = mapServerSubAgent(saObj, prevSa);
            latestMappedSa = mappedSa;
            const nextAgents = prevSa
              ? p.agents.map((a) => (a.id === sid ? mappedSa : a))
              : [mappedSa, ...p.agents];
            projAgentsAfter = nextAgents;
            return {
              ...p,
              agents: nextAgents,
              selectedAgentId: p.selectedAgentId || sid,
            };
          });
          const nextActiveProjects = activeProjects();
          const nextWaveSnapshot = buildWaveSnapshot(nextActiveProjects, archivedSetBefore);
          const autoArchiveIds = Array.from(
            new Set([
              ...detectNewWaveAutoArchiveIds(prevWaveSnapshot, nextWaveSnapshot),
              ...collectPriorWaveDoneAgentIds(nextActiveProjects, archivedSetBefore),
            ]),
          );
          if (autoArchiveIds.length > 0) {
            archiveCompletedSubAgents(autoArchiveIds);
          }
          // Phase 2 compatibility: if a `subagent.handoff` event embeds a handoffCard or message,
          // surface it directly onto ANNA's main channel so HandoffDeliveryCard renders immediately.
          if (type === "subagent.handoff") {
            const rawCard =
              payload.handoffCard && typeof payload.handoffCard === "object"
                ? (payload.handoffCard as Record<string, unknown>)
                : payload.meta && typeof payload.meta === "object"
                  ? (payload.meta as Record<string, unknown>)
                  : ({
                      cardKind: "handoff_delivery",
                      subAgentId: sid,
                      projectId: pid,
                      ...payload,
                    } as Record<string, unknown>);
            const card = normalizeHandoffDeliveryCard(
              { cardKind: "handoff_delivery", ...rawCard },
              { projectId: pid, subAgentId: sid },
              projects(),
            );
            if (card) {
              const summaryMd =
                typeof payload.summaryMd === "string"
                  ? payload.summaryMd
                  : typeof saObj.handoffSummaryMd === "string"
                    ? saObj.handoffSummaryMd
                    : "";
              const handoffMsg: ChatMessage = {
                id:
                  typeof payload.messageId === "string" && payload.messageId
                    ? payload.messageId
                    : `handoff-${sid}-${typeof ev.seqId === "number" && ev.seqId > 0 ? ev.seqId : Date.now()}`,
                kind: "system",
                sender: card.code,
                subtag: "Handoff",
                time: formatTsHHMM(typeof ev.ts === "number" ? ev.ts : Date.now()),
                text: summaryMd,
                agentId: sid,
                projectId: card.projectId || pid,
                projectName: card.projectName,
                projectColor: card.projectColor,
                handoffCard: card,
                createdAt: typeof ev.ts === "number" ? ev.ts : Date.now(),
              };
              globalState.update((g) => ({
                ...g,
                messages: mergeServerMessage(g.messages, handoffMsg),
              }));
            }
          }
          const resolvedSa = latestMappedSa as SubAgent | null;
          if (resolvedSa) {
            const isTerminal =
              resolvedSa.merged ||
              resolvedSa.archived ||
              resolvedSa.archivedAt != null ||
              resolvedSa.discarded ||
              resolvedSa.status === "ok" ||
              resolvedSa.status === "discarded";
            if (isTerminal) {
              // Terminal sub-agent states always clear any lingering streaming flag or runningTurn.
              clearConvStreaming(`subagent:${sid}`);
              auditStats.update((s) => {
                const filtered = s.runningTurns.filter(
                  (t) => !(t.scope.kind === "subagent" && t.scope.id === sid),
                );
                return filtered.length === s.runningTurns.length ? s : { ...s, runningTurns: filtered };
              });
            } else if (resolvedSa.status !== "running") {
              // Non-terminal transitions (e.g. review / waiting / failed): only keep streaming
              // while there is a truly alive running turn in `auditStats().runningTurns`.
              const hasActiveTurn = auditStats().runningTurns.some(
                (t) =>
                  t.scope.kind === "subagent" &&
                  t.scope.id === sid &&
                  isAgentTurnActivelyRunning(t) &&
                  !countedTurnEnds.has(t.turnId),
              );
              if (!hasActiveTurn || resolvedSa.status === "failed") {
                clearConvStreaming(`subagent:${sid}`);
                if (resolvedSa.status === "failed") {
                  auditStats.update((s) => {
                    const filtered = s.runningTurns.filter((t) => {
                      if (t.scope.kind === "subagent" && t.scope.id === sid) {
                        markTurnEnded(t.turnId);
                        return false;
                      }
                      return true;
                    });
                    return filtered.length === s.runningTurns.length
                      ? s
                      : { ...s, runningTurns: filtered };
                  });
                }
              }
            }
          }
        }
        return;
      }
    }

    if (type === "subagent.log" && typeof payload.subAgentId === "string" && Array.isArray(payload.logs)) {
      const pid = typeof ev.projectId === "string" ? ev.projectId : "";
      const sid = payload.subAgentId;
      const incoming = (payload.logs as Array<Record<string, unknown>>).map((l) => ({
        id: uid("slog"),
        ts: typeof l.ts === "string" ? l.ts : nowHHMMSS(),
        tag: (l.tag === "ok" || l.tag === "warn" || l.tag === "user" || l.tag === "acp" ? l.tag : "acp") as
          | "acp"
          | "ok"
          | "warn"
          | "user",
        msg: String(l.msg ?? ""),
      }));
      projects.update((list) =>
        list.map((p) => {
          if (pid && p.id !== pid) return p;
          if (!p.agents.some((a) => a.id === sid)) return p;
          return {
            ...p,
            agents: p.agents.map((a) =>
              a.id === sid ? { ...a, logs: [...a.logs, ...incoming].slice(-300) } : a,
            ),
          };
        }),
      );
      return;
    }

    if (type === "hook.executed" && payload.hook && typeof payload.hook === "object") {
      const hk = payload.hook as Record<string, unknown>;
      const hid = String(hk.id ?? "");
      if (hid) {
        settings.update((s) => ({
          ...s,
          hooks: s.hooks.map((h) =>
            h.id === hid
              ? {
                  ...h,
                  lastStatus: payload.status === "error" ? "error" : "ok",
                  lastOutput: typeof payload.output === "string" ? payload.output : h.lastOutput,
                  lastTriggeredAt: nowHHMMSS(),
                }
              : h,
          ),
        }));
      }
      return;
    }

    if (type === "cli.accountUpdated" && typeof payload.driver === "string" && Array.isArray(payload.accounts)) {
      const driver = payload.driver as CliDriverId;
      const mapped = (payload.accounts as Array<Record<string, unknown>>).map((a) => ({
        id: String(a.id),
        label: String(a.label ?? ""),
        email: String(a.accountEmail ?? ""),
        plan: typeof a.planLabel === "string" ? a.planLabel : "",
        active: Boolean(a.isActive),
        loggedIn: Boolean(a.isActive),
        lastLoginAt: typeof a.lastLoginAt === "number" ? formatTsHHMM(a.lastLoginAt) : undefined,
      }));
      settings.update((s) => ({
        ...s,
        providers: s.providers.map((p) => (p.id === driver ? { ...p, accounts: mapped } : p)),
      }));
      return;
    }

    if (type === "cli.updatesChanged" && Array.isArray(payload.updates)) {
      applyCliUpdates(payload.updates);
      return;
    }

    if (type === "cli.installStatus" && payload.progress && typeof payload.progress === "object") {
      const prog = payload.progress as CliInstallProgress;
      if (prog.cli) {
        cliInstallProgress.update((cur) => ({ ...cur, [prog.cli]: prog }));
        if (prog.status === "installed") {
          refreshCliProviders();
        }
      }
      return;
    }

    if (type === "schedule.triggered" && payload.schedule && typeof payload.schedule === "object") {
      const sc = payload.schedule as Record<string, unknown>;
      const schedId = String(sc.id);
      if (payload.deleted === true) {
        settings.update((s) => ({
          ...s,
          schedules: s.schedules.filter((x) => x.id !== schedId),
        }));
        return;
      }
      const mapped: ScheduleTask = {
        id: schedId,
        name: String(sc.name),
        targetBot: sc.targetKind === "project" && sc.projectId ? String(sc.projectId) : "anna",
        triggerKind: (sc.triggerKind as ScheduleTask["triggerKind"]) ?? "interval",
        expression:
          sc.triggerKind === "cron"
            ? String(sc.cronExpr ?? "0 9 * * *")
            : `${typeof sc.intervalMinutes === "number" ? sc.intervalMinutes : 30}m`,
        prompt: String(sc.prompt ?? ""),
        enabled: Boolean(sc.enabled),
        precheckCmd: typeof sc.precheckCmd === "string" ? sc.precheckCmd : null,
        precheckTimeoutSec:
          typeof sc.precheckTimeoutSec === "number" ? sc.precheckTimeoutSec : 60,
        missedRunGraceMinutes:
          typeof sc.missedRunGraceMinutes === "number" ? sc.missedRunGraceMinutes : 30,
        once: Boolean(sc.once),
        sessionMode: sc.sessionMode === "reuse" ? "reuse" : "fresh",
        resultsTo: (typeof sc.resultsTo === "string" ? sc.resultsTo : "bot") as ScheduleResultsTo,
        lastRunAt: typeof sc.lastRunAt === "number" ? formatTsHHMMSS(sc.lastRunAt) : null,
        lastStatus: (sc.lastStatus as ScheduleTask["lastStatus"]) ?? "idle",
        nextRunAt: typeof sc.nextRunAt === "number" ? formatTsHHMM(sc.nextRunAt) : "已暂停",
        runCount: typeof sc.runCount === "number" ? sc.runCount : 0,
      };
      settings.update((s) => ({
        ...s,
        schedules: s.schedules.some((x) => x.id === mapped.id)
          ? s.schedules.map((x) => (x.id === mapped.id ? mapped : x))
          : [mapped, ...s.schedules],
      }));
      return;
    }

    if (type === "schedule.deleted" && typeof payload.scheduleId === "string") {
      const deletedId = payload.scheduleId;
      settings.update((s) => ({
        ...s,
        schedules: s.schedules.filter((x) => x.id !== deletedId),
      }));
      return;
    }

    if (type === "mcp.updated" && Array.isArray(payload.servers)) {
      mcpServers.set(normalizeExternalMcpServerList(payload.servers));
      mcpError.set(null);
      return;
    }

    if (type === "skills.catalogUpdated" && Array.isArray(payload.entries)) {
      applySkillsCatalogSnapshot(payload as unknown as SkillCatalogSnapshotDTO);
      return;
    }

    if (type === "system.costUpdated" && typeof payload.projectId === "string") {
      if (typeof payload.projectCostUsd === "number") {
        updateProject(payload.projectId, (p) => ({
          ...p,
          costSpent: Number((payload.projectCostUsd as number).toFixed(2)),
        }));
      }
    }
  }

  // Demo mode only: an embedding host (e.g. `nsh test`'s `app.host.send("anna.event", ev)`) can feed
  // server events through the very same handler the daemon socket uses. Never wired in real mode.
  // Likewise `anna.snapshot` (a `system.hello` full snapshot → hydrateFromWorkspaceSnapshot) and
  // `anna.auditList` (an `audit.list` result → applyAuditListResult): the real code paths, test-fed.
  if (isDemoMode) {
    try {
      host.on("anna.event", (data) => handleServerEvent(data));
      host.on("anna.snapshot", (data) => {
        if (data && typeof data === "object") {
          hydrateFromWorkspaceSnapshot(data as Record<string, unknown>);
        }
      });
      host.on("anna.auditList", (data) => applyAuditListResult(data));
      host.on("anna.fastshStatus", (data) => {
        if (data && typeof data === "object") {
          fastshStatus.update((prev) => ({
            ...prev,
            ...(data as Partial<FastshStatus>),
          }));
        }
      });
      host.on("anna.cargoToolStatus", (data) => {
        if (data && typeof data === "object") {
          cargoToolStatus.update((prev) => ({
            ...prev,
            ...(data as Partial<CargoToolStatus>),
          }));
        }
      });
    } catch {
      // no embedding host on this platform
    }
  }

  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let bootProvidersCapTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectDelayMs = baseReconnectDelayMs;
  let connectingNow = false;
  let consecutiveConnectFailures = 0;
  // Bumped by every connectDaemon()/disposeConnection(); stale async continuations compare against it.
  let connectAttempt = 0;
  let connectionDisposed = false;
  let suppressAutoReconnectForHotRestart = false;
  let activeConnectPromise: Promise<boolean> | null = null;
  let refreshStatusInFlight: Promise<boolean> | null = null;

  const daemonWatchdog = createDaemonRespawnWatchdog({
    cooldownMs: storeOpts?.respawnCooldownMs ?? DAEMON_RESPAWN_COOLDOWN_MS,
    now: storeOpts?.now,
    isEligible: () =>
      !isDemoMode && !isShowcaseMode && !connectionDisposed && (hasCustomRespawn || isDesktopAvailable),
    hasActiveLock:
      storeOpts?.hasActiveDaemonLock ??
      (storeOpts?.probeDaemonHealth ? () => false : () => hasActiveLocalDaemonLock()),
    probeHealth: storeOpts?.probeDaemonHealth ?? (() => probeLocalDaemonHealth()),
    spawnDaemon: storeOpts?.ensureDaemonRunning ?? (() => spawnLocalDaemonProcess()),
  });

  function ensureDaemonRunning(): Promise<boolean> {
    if (isDemoMode || isShowcaseMode || connectionDisposed || connectionState() === "connected") {
      return Promise.resolve(false);
    }
    return daemonWatchdog.ensureDaemonRunning();
  }

  function maybeRespawnOfflineDaemon(connectErr: string | null) {
    if (
      isDemoMode ||
      isShowcaseMode ||
      isAnnaDevMode() ||
      connectionDisposed ||
      suppressAutoReconnectForHotRestart ||
      isHeadlessTestNetworkRefused(connectErr)
    ) {
      return;
    }
    consecutiveConnectFailures += 1;
    if (consecutiveConnectFailures < respawnFailureThreshold) return;
    void ensureDaemonRunning().then((spawned) => {
      if (spawned && !connectionDisposed && !connectingNow && connectionState() !== "connected") {
        reconnectDelayMs = baseReconnectDelayMs;
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        connectDaemon();
      }
    });
  }

  function scheduleAutoReconnect() {
    if (
      isDemoMode ||
      connectionDisposed ||
      suppressAutoReconnectForHotRestart ||
      reconnectTimer
    ) {
      return;
    }
    const delay = reconnectDelayMs;
    reconnectDelayMs = Math.min(5000, Math.round(reconnectDelayMs * 1.4));
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (connectionState() !== "connected" && !suppressAutoReconnectForHotRestart) {
        connectDaemon();
      }
    }, delay);
  }

  function applyServerDaemonStatus(raw: Partial<DaemonDiagnosticStatus> | null | undefined): boolean {
    if (!raw || typeof raw !== "object" || typeof raw.pid !== "number" || raw.pid <= 0) {
      return false;
    }
    const curInfo = daemonInfo();
    const port = typeof raw.port === "number" && raw.port > 0 ? raw.port : (curInfo?.port ?? 48219);
    const wsUrl =
      typeof raw.wsUrl === "string" && raw.wsUrl.trim()
        ? raw.wsUrl.trim()
        : (curInfo?.wsUrl || client.wsUrl);
    const httpUrl =
      typeof raw.httpUrl === "string" && raw.httpUrl.trim()
        ? raw.httpUrl.trim()
        : (curInfo?.httpUrl || `http://127.0.0.1:${port}`);
    const version =
      typeof raw.version === "string" && raw.version.trim()
        ? raw.version.trim()
        : (curInfo?.version ?? "1.0.0");
    const seqId =
      typeof raw.sqliteWalSeq === "number" && Number.isFinite(raw.sqliteWalSeq)
        ? raw.sqliteWalSeq
        : lastSeqId();

    const osPlatform =
      typeof raw.osPlatform === "string" && raw.osPlatform.trim()
        ? raw.osPlatform.trim()
        : curInfo?.osPlatform;
    const osRelease =
      typeof raw.osRelease === "string" && raw.osRelease.trim()
        ? raw.osRelease.trim()
        : curInfo?.osRelease;
    const osArch =
      typeof raw.osArch === "string" && raw.osArch.trim()
        ? raw.osArch.trim()
        : curInfo?.osArch;

    daemonInfo.set({
      pid: raw.pid,
      port,
      wsUrl,
      httpUrl,
      version,
      seqId,
      ...(curInfo?.syncMode ? { syncMode: curInfo.syncMode } : {}),
      ...(osPlatform ? { osPlatform } : {}),
      ...(osRelease ? { osRelease } : {}),
      ...(osArch ? { osArch } : {}),
    });
    if (typeof raw.sqliteWalSeq === "number" && raw.sqliteWalSeq > lastSeqId()) {
      lastSeqId.set(raw.sqliteWalSeq);
    }
    if (typeof raw.breakerActive === "boolean") {
      breakerActive.set(raw.breakerActive);
    }
    daemonStatus.set({
      pid: raw.pid,
      port,
      uptimeMs: typeof raw.uptimeMs === "number" ? raw.uptimeMs : 0,
      sqliteWalSeq: seqId,
      activeProcesses: typeof raw.activeProcesses === "number" ? raw.activeProcesses : 0,
      mcpToolsCount: typeof raw.mcpToolsCount === "number" ? raw.mcpToolsCount : 31,
      breakerActive: Boolean(raw.breakerActive),
      totalCostUsd: typeof raw.totalCostUsd === "number" ? raw.totalCostUsd : 0,
      version,
      ...(osPlatform ? { osPlatform } : {}),
      ...(osRelease ? { osRelease } : {}),
      ...(osArch ? { osArch } : {}),
      host: typeof raw.host === "string" ? raw.host : "127.0.0.1",
      httpUrl,
      wsUrl,
      ...(typeof raw.instanceId === "string" ? { instanceId: raw.instanceId } : {}),
      ...(typeof raw.startedAt === "number" ? { startedAt: raw.startedAt } : {}),
      annaRunning: Boolean(raw.annaRunning),
      mcpHealthy: typeof raw.mcpHealthy === "boolean" ? raw.mcpHealthy : true,
      mcpActiveSessions: typeof raw.mcpActiveSessions === "number" ? raw.mcpActiveSessions : 0,
      mcpHandshakedSessions:
        typeof raw.mcpHandshakedSessions === "number" ? raw.mcpHandshakedSessions : 0,
      mcpTotalRequests: typeof raw.mcpTotalRequests === "number" ? raw.mcpTotalRequests : 0,
      mcpTotalToolCalls: typeof raw.mcpTotalToolCalls === "number" ? raw.mcpTotalToolCalls : 0,
      mcpLastError: typeof raw.mcpLastError === "string" ? raw.mcpLastError : null,
      warmAcpSessions: typeof raw.warmAcpSessions === "number" ? raw.warmAcpSessions : 0,
      ...(typeof raw.runningWorkersCount === "number"
        ? { runningWorkersCount: raw.runningWorkersCount }
        : {}),
      ...(Array.isArray(raw.runningWorkers) ? { runningWorkers: raw.runningWorkers } : {}),
      ...(typeof raw.interruptedWorkersCount === "number"
        ? { interruptedWorkersCount: raw.interruptedWorkersCount }
        : {}),
      ...(Array.isArray(raw.interruptedWorkers)
        ? { interruptedWorkers: raw.interruptedWorkers }
        : {}),
      lastRefreshedAt: Date.now(),
    });
    return true;
  }

  async function syncDaemonStatusQuietly(): Promise<boolean> {
    if (isDemoMode || connectionDisposed || connectionState() !== "connected") {
      return false;
    }
    try {
      const st = await client.callRpc<Partial<DaemonDiagnosticStatus>>("system.status", {}, 5_000);
      return applyServerDaemonStatus(st);
    } catch {
      return false;
    }
  }

  function connectDaemon(): Promise<boolean> {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (connectionDisposed) return Promise.resolve(false);
    if (connectingNow && activeConnectPromise) return activeConnectPromise;
    connectingNow = true;
    const attempt = ++connectAttempt;
    const isStale = () => connectionDisposed || attempt !== connectAttempt;
    if (!bootCompleted) {
      updateBootProgress({
        percent: 12,
        stageKey: "boot.stage.connecting",
        detail: client.wsUrl,
        error: null,
      });
    }
    let connectSettled = false;
    let runPromise: Promise<boolean> | null = null;
    runPromise = client
      .connect(
        (state) => {
          if (connectionDisposed) return;
          connectionState.set(state);
          if (state !== "connected") {
            if (!daemonRestarting()) {
              daemonInfo.set(null);
            }
            stopUsagePolling();
            if (state === "mock") {
              scheduleAutoReconnect();
            }
          } else {
            reconnectDelayMs = baseReconnectDelayMs;
            consecutiveConnectFailures = 0;
            // Connected again: clear the respawn backoff so a later real outage heals promptly.
            daemonWatchdog.reset();
          }
        },
        (evt) => {
          handleServerEvent(evt);
        },
      )
      .then(async (state) => {
        if (attempt === connectAttempt) connectingNow = false;
        if (isStale()) return false;
        if (state !== "connected") {
          const connectErr = client.getLastConnectError?.() ?? null;
          if (!bootCompleted) {
            if (isHeadlessTestNetworkRefused(connectErr)) {
              // Headless nsh test sandbox without live networking: never lock interactive tests.
              dismissBootSplash();
            } else {
              updateBootProgress({
                percent: 14,
                stageKey: "boot.stage.offline",
                detail: client.wsUrl,
                error: connectErr || "annad offline",
              });
            }
          }
          maybeRespawnOfflineDaemon(connectErr);
          scheduleAutoReconnect();
          return false;
        }
        reconnectDelayMs = baseReconnectDelayMs;
        consecutiveConnectFailures = 0;
        if (!bootCompleted) {
          updateBootProgress({
            percent: 34,
            stageKey: "boot.stage.handshake",
            detail: client.wsUrl,
            error: null,
          });
        }
        try {
          const hello = await client.callRpc<{
            daemonVersion: string;
            pid: number;
            port: number;
            instanceId?: string;
            osPlatform?: string;
            osRelease?: string;
            osArch?: string;
            currentSeqId: number;
            syncMode: "full_snapshot" | "delta_replay";
            snapshot?: Record<string, unknown>;
            missedEvents?: unknown[];
            activeStreams?: unknown[];
          }>(
            "system.hello",
            {
              clientName: "anna-desktop-nsh",
              clientVersion: "0.1.01",
              lastSeqId: lastSeqId(),
              ...(lastDaemonInstanceId ? { lastInstanceId: lastDaemonInstanceId } : {}),
            },
            20_000,
          );
          if (isStale()) return false;
          lastSeqId.set(hello.currentSeqId ?? 0);
          lastDaemonInstanceId = typeof hello.instanceId === "string" ? hello.instanceId : undefined;
          daemonInfo.set({
            pid: hello.pid,
            port: hello.port,
            wsUrl: client.wsUrl,
            version: hello.daemonVersion,
            seqId: hello.currentSeqId ?? 0,
            syncMode: hello.syncMode,
            ...(typeof hello.osPlatform === "string" && hello.osPlatform.trim()
              ? { osPlatform: hello.osPlatform.trim() }
              : {}),
            ...(typeof hello.osRelease === "string" && hello.osRelease.trim()
              ? { osRelease: hello.osRelease.trim() }
              : {}),
            ...(typeof hello.osArch === "string" && hello.osArch.trim()
              ? { osArch: hello.osArch.trim() }
              : {}),
          });
          void syncDaemonStatusQuietly();
          void refreshThemeCatalog();
          void sideThreads.listSideThreads();
          void visualReview.listSessions();
          if (hello.syncMode === "full_snapshot" && hello.snapshot) {
            chatHistoryState.set({});
            hydrateFromWorkspaceSnapshot(hello.snapshot);
            if (!isDemoMode) {
              const projList = projects();
              const agentTotal = projList.reduce((acc, p) => acc + p.agents.length, 0);
              const snapDetail = `${projList.length}:${agentTotal}`;
              if (!bootCompleted) {
                updateBootProgress({
                  percent: 62,
                  stageKey: "boot.stage.history",
                  detail: snapDetail,
                  error: null,
                });
              }
              // Stage 3: Hydrate full history for the currently active conversation + restore unsent drafts
              await Promise.allSettled([
                loadActiveConversationHistory({ limit: 200 }),
                preloadComposerDrafts(),
              ]);
              if (isStale()) return false;

              // Stage 4: Sync local CLI providers & quota status (lightweight parallel, bounded wait)
              const readyProviders = settings().providers.filter((p) => p.enabled && p.healthy).length;
              if (!bootCompleted) {
                updateBootProgress({
                  percent: 86,
                  stageKey: "boot.stage.providers",
                  detail: readyProviders > 0 ? String(readyProviders) : undefined,
                  error: null,
                });
              }
              const usagePromise = refreshLocalUsage(undefined, false);
              startUsagePolling();
              void refreshUpdateStatus();
              void checkCliUpdates({ force: false });
              void refreshRemoteState();
              void refreshProjectPlans();
              void getFastshStatus();
              void getCargoToolStatus();
              refreshAuditStats();
              if (!bootCompleted && bootProvidersMaxWaitMs > 0) {
                if (bootProvidersCapTimer !== null) {
                  clearTimeout(bootProvidersCapTimer);
                  bootProvidersCapTimer = null;
                }
                await Promise.race([
                  usagePromise.catch(() => {}),
                  new Promise<void>((resolve) => {
                    bootProvidersCapTimer = setTimeout(() => {
                      bootProvidersCapTimer = null;
                      resolve();
                    }, bootProvidersMaxWaitMs);
                  }),
                ]);
                if (bootProvidersCapTimer !== null) {
                  clearTimeout(bootProvidersCapTimer);
                  bootProvidersCapTimer = null;
                }
              }
              if (isStale()) return false;
              // Stage 5: 100% ready
              if (!bootCompleted) {
                updateBootProgress({
                  ready: true,
                  percent: 100,
                  stageKey: "boot.stage.ready",
                  detail: undefined,
                  error: null,
                });
              }
            }
          } else if (hello.syncMode === "delta_replay") {
            if (Array.isArray(hello.missedEvents)) {
              for (const missed of hello.missedEvents) {
                handleServerEvent(missed);
              }
            }
            if (Array.isArray(hello.activeStreams) && hello.activeStreams.length > 0) {
              hydrateActiveStreams(hello.activeStreams, { replaceAll: false });
            }
            if (!isDemoMode) {
              const level = talkLevel();
              const activeEmpty =
                (level === "global" && globalState().messages.length === 0) ||
                (level === "agent" && activeAgent().directMessages.length === 0);
              if (activeEmpty) {
                await loadActiveConversationHistory({ limit: 200 });
                if (isStale()) return false;
              }
              void checkCliUpdates({ force: false });
              startUsagePolling();
              void refreshLocalUsageIfStale();
            }
            if (!bootCompleted) {
              updateBootProgress({
                ready: true,
                percent: 100,
                stageKey: "boot.stage.ready",
                detail: undefined,
                error: null,
              });
            }
          } else if (!bootCompleted) {
            updateBootProgress({
              ready: true,
              percent: 100,
              stageKey: "boot.stage.ready",
              detail: undefined,
              error: null,
            });
          }
          return true;
        } catch (err) {
          if (isStale()) return false;
          if (!bootCompleted) {
            const msg = err instanceof Error ? err.message : "Handshake failed";
            updateBootProgress({
              percent: 14,
              stageKey: "boot.stage.offline",
              detail: client.wsUrl,
              error: msg,
            });
          }
          // Handshake failed on an otherwise-open socket: the retry timer skips while the state is
          // "connected", so drop the half-initialised connection explicitly before rescheduling.
          if (connectionState() === "connected") {
            client.disconnect();
            connectionState.set("mock");
            daemonInfo.set(null);
          }
          maybeRespawnOfflineDaemon(err instanceof Error ? err.message : "Handshake failed");
          scheduleAutoReconnect();
          return false;
        }
      })
      .catch((err) => {
        if (attempt === connectAttempt) connectingNow = false;
        if (isStale()) return false;
        const msg = err instanceof Error ? err.message : "Connection failed";
        if (!bootCompleted) {
          if (isHeadlessTestNetworkRefused(msg)) {
            dismissBootSplash();
          } else {
            updateBootProgress({
              percent: 14,
              stageKey: "boot.stage.offline",
              detail: client.wsUrl,
              error: msg,
            });
          }
        }
        maybeRespawnOfflineDaemon(msg);
        scheduleAutoReconnect();
        return false;
      })
      .finally(() => {
        connectSettled = true;
        if (activeConnectPromise === runPromise) {
          activeConnectPromise = null;
        }
      });
    if (!connectSettled) {
      activeConnectPromise = runPromise;
    }
    return runPromise;
  }

  /** Immediately retry connecting to local annad (and try to respawn it if offline). */
  function retryBootConnection() {
    if (connectionDisposed) return;
    reconnectDelayMs = baseReconnectDelayMs;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    connectingNow = false;
    activeConnectPromise = null;
    if (!bootCompleted) {
      updateBootProgress({
        percent: 12,
        stageKey: "boot.stage.connecting",
        detail: client.wsUrl,
        error: null,
        allowStageReset: true,
      });
    }
    if (!isDemoMode && connectionState() !== "connected") {
      void ensureDaemonRunning().then((spawned) => {
        if (spawned && !connectionDisposed && !connectingNow && connectionState() !== "connected") {
          connectDaemon();
        }
      });
    }
    connectDaemon();
  }

  function collectStoreWorkerBriefs(): {
    running: DaemonWorkerBrief[];
    interrupted: DaemonWorkerBrief[];
  } {
    const running: DaemonWorkerBrief[] = [];
    const interrupted: DaemonWorkerBrief[] = [];
    for (const p of projects()) {
      if (p.id === "__empty__" || p.archived) continue;
      for (const a of p.agents) {
        if (a.merged || a.archived || a.discarded || a.archivedAt != null) continue;
        if (a.status === "running") {
          running.push({
            id: a.id,
            code: a.code,
            projectId: p.id,
            projectName: p.name,
            taskTitle: a.taskTitle,
            cliDriver: a.cliId,
          });
        } else if (
          a.status === "waiting" &&
          (a.interruptedByRestart === true || (typeof a.interruptedAt === "number" && a.interruptedAt > 0))
        ) {
          interrupted.push({
            id: a.id,
            code: a.code,
            projectId: p.id,
            projectName: p.name,
            taskTitle: a.taskTitle,
            cliDriver: a.cliId,
            interruptedAt: a.interruptedAt ?? null,
          });
        }
      }
    }
    return { running, interrupted };
  }

  function daemonRunningWorkers(): DaemonWorkerBrief[] {
    const fromStore = collectStoreWorkerBriefs().running;
    if (fromStore.length > 0) return fromStore;
    const realProjects = projects().filter((p) => p.id !== "__empty__" && !p.archived);
    if (realProjects.length > 0) return fromStore;
    return daemonStatus()?.runningWorkers ?? [];
  }

  function daemonInterruptedWorkers(): DaemonWorkerBrief[] {
    const fromStore = collectStoreWorkerBriefs().interrupted;
    if (fromStore.length > 0) return fromStore;
    const realProjects = projects().filter((p) => p.id !== "__empty__" && !p.archived);
    if (realProjects.length > 0) return fromStore;
    return daemonStatus()?.interruptedWorkers ?? [];
  }

  function clearDaemonFeedback() {
    daemonFeedback.set(null);
  }

  /**
   * Reliable, single-flight Daemon status refresh for the Topbar LIVE capsule:
   * - When already connected: verifies `daemon.json` PID/port alignment and queries `system.status`
   *   in-place over the active WebSocket WITHOUT tearing down the socket or flashing Offline!
   * - When offline or holding a dead socket: resets watchdog cooldown, proactively ensures `annad`
   *   is running, performs a single-flight handshake, and surfaces crisp success/failure feedback.
   */
  async function refreshDaemonStatus(): Promise<boolean> {
    if (connectionDisposed) return false;
    if (refreshStatusInFlight) return refreshStatusInFlight;

    let taskSettled = false;
    let task: Promise<boolean> | null = null;
    task = (async (): Promise<boolean> => {
      daemonRefreshing.set(true);
      try {
        if (isDemoMode) {
          const { running, interrupted } = collectStoreWorkerBriefs();
          daemonStatus.set({
            pid: 48210,
            port: 48219,
            uptimeMs: 3_600_000,
            sqliteWalSeq: lastSeqId(),
            activeProcesses: running.length,
            mcpToolsCount: 31,
            breakerActive: breakerActive(),
            totalCostUsd: 0,
            version: "1.0.0-demo",
            host: "127.0.0.1",
            httpUrl: "http://127.0.0.1:48219",
            wsUrl: client.wsUrl,
            annaRunning: false,
            mcpHealthy: true,
            mcpActiveSessions: running.length + 1,
            mcpHandshakedSessions: running.length + 1,
            mcpTotalRequests: 12,
            mcpTotalToolCalls: 4,
            mcpLastError: null,
            warmAcpSessions: 1,
            runningWorkersCount: running.length,
            runningWorkers: running,
            interruptedWorkersCount: interrupted.length,
            interruptedWorkers: interrupted,
            lastRefreshedAt: Date.now(),
          });
          daemonFeedback.set({
            kind: "ok",
            text: t(locale(), "daemon.feedbackRefreshed"),
            at: Date.now(),
          });
          return true;
        }

        // 1. Live WebSocket path: check if local daemon.json rotated to a newer PID/port, else query system.status in-place.
        if (connectionState() === "connected") {
          if (isDesktopAvailable && !isShowcaseMode) {
            const discovered = await readLocalDaemonDiscovery();
            const cur = daemonInfo();
            if (
              discovered &&
              cur &&
              ((discovered.pid > 0 && cur.pid > 0 && discovered.pid !== cur.pid) ||
                discovered.port !== cur.port)
            ) {
              const probe = await probeLocalDaemonHealthDetailed(1200);
              if (probe.authenticated) {
                client.disconnect();
                connectionState.set("connecting");
                lastDaemonInstanceId = undefined;
                await connectDaemon();
              }
            }
          }

          if (connectionState() === "connected") {
            try {
              const st = await client.callRpc<Partial<DaemonDiagnosticStatus>>("system.status", {}, 5_000);
              if (applyServerDaemonStatus(st)) {
                daemonFeedback.set({
                  kind: "ok",
                  text: t(locale(), "daemon.feedbackRefreshedPid", { pid: st.pid ?? daemonInfo()?.pid ?? "?" }),
                  at: Date.now(),
                });
                return true;
              }
            } catch {
              // Half-open / dead WebSocket: tear down cleanly and fall through to single-flight reconnect below.
              client.disconnect();
              connectionState.set("mock");
              daemonInfo.set(null);
            }
          }
        }

        // 2. Offline / dead-socket recovery path: reset watchdog cooldown so manual click always tries cleanly.
        daemonWatchdog.reset();
        reconnectDelayMs = baseReconnectDelayMs;
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        await ensureDaemonRunning();
        const connected = await connectDaemon();
        if (connected && connectionState() === "connected") {
          const st = await client
            .callRpc<Partial<DaemonDiagnosticStatus>>("system.status", {}, 5_000)
            .catch(() => null);
          if (st) applyServerDaemonStatus(st);
          daemonFeedback.set({
            kind: "ok",
            text: t(locale(), "daemon.feedbackRefreshedPid", {
              pid: st?.pid ?? daemonInfo()?.pid ?? "?",
            }),
            at: Date.now(),
          });
          return true;
        }

        let errReason = client.getLastConnectError?.() ?? "";
        if (isDesktopAvailable) {
          const detail = await probeLocalDaemonHealthDetailed(1200);
          if (detail.error) errReason = detail.error;
        }
        daemonFeedback.set({
          kind: "error",
          text: t(locale(), "daemon.feedbackRefreshFailed", {
            reason: errReason || t(locale(), "daemon.stateOffline"),
          }),
          at: Date.now(),
        });
        return false;
      } finally {
        taskSettled = true;
        daemonRefreshing.set(false);
        if (refreshStatusInFlight === task) {
          refreshStatusInFlight = null;
        }
      }
    })();

    if (!taskSettled) {
      refreshStatusInFlight = task;
    }
    return task;
  }

  /**
   * Strategy A graceful Daemon hot-restart without exiting the Desktop application:
   * - If `N > 0` Workers are running and `confirmInterruptRunning` is false, returns `confirmation_required`
   *   with the live list of running Workers so the LIVE popover displays the Strategy A confirmation card.
   * - Once confirmed (or when `N === 0`), gracefully stops running Workers into `waiting` (`interrupted`),
   *   enters smooth `daemonRestarting` transition state, waits for the new `annad` (or spawns fallback via
   *   host launcher), auto-reconnects WebSocket, and refreshes global workspace snapshot & status.
   */
  async function requestDaemonHotRestart(opts?: {
    confirmInterruptRunning?: boolean;
  }): Promise<DaemonHotRestartRpcResult | null> {
    if (connectionDisposed || daemonRestarting()) return null;
    const confirmInterrupt = Boolean(opts?.confirmInterruptRunning);

    if (isDemoMode) {
      const running = daemonRunningWorkers();
      if (running.length > 0 && !confirmInterrupt) {
        return {
          status: "confirmation_required",
          previousPid: daemonStatus()?.pid ?? 48210,
          port: daemonStatus()?.port ?? 48219,
          runningWorkersCount: running.length,
          runningWorkers: running,
          interruptedWorkersCount: 0,
          interruptedWorkerIds: [],
        };
      }
      daemonRestarting.set(true);
      daemonFeedback.set({
        kind: "info",
        text: t(locale(), "daemon.feedbackRestarting"),
        at: Date.now(),
      });
      const now = Date.now();
      const interruptedIds = running.map((w) => w.id);
      if (interruptedIds.length > 0) {
        projects.update((list) =>
          list.map((p) => ({
            ...p,
            agents: p.agents.map((a) =>
              interruptedIds.includes(a.id)
                ? {
                    ...a,
                    status: "waiting" as const,
                    interruptedAt: now,
                    interruptedByRestart: true,
                    updatedAt: now,
                  }
                : a,
            ),
          })),
        );
      }
      await new Promise<void>((r) => setTimeout(r, 120));
      const nextPid = (daemonStatus()?.pid ?? 48210) + 1;
      daemonStatus.update((prev) =>
        prev
          ? {
              ...prev,
              pid: nextPid,
              uptimeMs: 100,
              runningWorkersCount: 0,
              runningWorkers: [],
              interruptedWorkersCount: collectStoreWorkerBriefs().interrupted.length,
              interruptedWorkers: collectStoreWorkerBriefs().interrupted,
              lastRefreshedAt: Date.now(),
            }
          : prev,
      );
      daemonRestarting.set(false);
      daemonFeedback.set({
        kind: "ok",
        text: t(locale(), "daemon.feedbackRestartSuccess", { pid: nextPid }),
        at: Date.now(),
      });
      return {
        status: "restarting",
        previousPid: nextPid - 1,
        port: 48219,
        runningWorkersCount: running.length,
        runningWorkers: running,
        interruptedWorkersCount: interruptedIds.length,
        interruptedWorkerIds: interruptedIds,
      };
    }

    if (connectionState() !== "connected") {
      // Offline daemon: directly launch fresh annad and reconnect without exiting desktop!
      daemonRestarting.set(true);
      daemonFeedback.set({
        kind: "info",
        text: t(locale(), "daemon.feedbackRestarting"),
        at: Date.now(),
      });
      try {
        daemonWatchdog.reset();
        await ensureDaemonRunning();
        const ok = await connectDaemon();
        if (ok && connectionState() === "connected") {
          await syncDaemonStatusQuietly();
          const newPid = daemonInfo()?.pid ?? daemonStatus()?.pid ?? 0;
          daemonFeedback.set({
            kind: "ok",
            text: t(locale(), "daemon.feedbackRestartSuccess", { pid: newPid || "?" }),
            at: Date.now(),
          });
          return {
            status: "restarting",
            previousPid: 0,
            port: daemonInfo()?.port ?? 48219,
            runningWorkersCount: 0,
            runningWorkers: [],
            interruptedWorkersCount: 0,
            interruptedWorkerIds: [],
          };
        }
        throw new Error(client.getLastConnectError?.() || "annad failed to start");
      } catch (err) {
        daemonFeedback.set({
          kind: "error",
          text: t(locale(), "daemon.feedbackRestartFailed", {
            reason: err instanceof Error ? err.message : String(err),
          }),
          at: Date.now(),
        });
        return null;
      } finally {
        daemonRestarting.set(false);
      }
    }

    let res: DaemonHotRestartRpcResult;
    try {
      res = await client.callRpc<DaemonHotRestartRpcResult>(
        "system.hotRestart",
        { confirmInterruptRunning: confirmInterrupt },
        10_000,
      );
    } catch (err) {
      daemonFeedback.set({
        kind: "error",
        text: t(locale(), "daemon.feedbackRestartFailed", {
          reason: err instanceof Error ? err.message : String(err),
        }),
        at: Date.now(),
      });
      return null;
    }

    if (res.status === "confirmation_required") {
      // Keep local status in sync with the exact server running-worker list.
      daemonStatus.update((prev) =>
        prev
          ? {
              ...prev,
              runningWorkersCount: res.runningWorkersCount,
              runningWorkers: res.runningWorkers,
            }
          : prev,
      );
      return res;
    }

    // Confirmed Strategy A hot restart is now executing on the server.
    daemonRestarting.set(true);
    suppressAutoReconnectForHotRestart = true;
    daemonFeedback.set({
      kind: "info",
      text: t(locale(), "daemon.feedbackRestarting"),
      at: Date.now(),
    });
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    // Optimistically reflect interrupted Workers as `waiting` + `interruptedByRestart` during transition.
    if (res.interruptedWorkerIds.length > 0) {
      const idSet = new Set(res.interruptedWorkerIds);
      const now = Date.now();
      projects.update((list) =>
        list.map((p) => ({
          ...p,
          agents: p.agents.map((a) =>
            idSet.has(a.id)
              ? {
                  ...a,
                  status: "waiting" as const,
                  interruptedAt: now,
                  interruptedByRestart: true,
                  updatedAt: now,
                }
              : a,
          ),
        })),
      );
    }

    // Close the old WS cleanly before old annad tears down its gateway (no unexpected-drop flicker).
    client.disconnect();
    connectingNow = false;
    activeConnectPromise = null;
    connectionState.set("connecting");

    const maxWaitMs = Math.max(500, storeOpts?.hotRestartWaitMs ?? 15_000);
    const pollMs = Math.max(20, storeOpts?.hotRestartPollMs ?? 200);

    try {
      let ready = false;
      if (storeOpts?.waitForHotRestartReady) {
        ready = await storeOpts.waitForHotRestartReady(res.previousPid);
      } else if (isDesktopAvailable) {
        const started = Date.now();
        let hostFallbackTriggered = false;
        while (!connectionDisposed && Date.now() - started < maxWaitMs) {
          await new Promise<void>((r) => setTimeout(r, pollMs));
          const detail = await probeLocalDaemonHealthDetailed(700);
          if (detail.authenticated && detail.pid !== null && detail.pid !== res.previousPid) {
            ready = true;
            break;
          }
          // If old daemon already exited / released discovery and successor hasn't come up after ~1.8s,
          // trigger host-side detached spawn as a resilient fallback (instance-lock deduplicates safely).
          if (!hostFallbackTriggered && Date.now() - started >= 1_800 && !detail.alive && !detail.stopping) {
            hostFallbackTriggered = true;
            daemonWatchdog.reset();
            void spawnLocalDaemonProcess().catch(() => false);
          }
        }
      } else {
        // Non-desktop mock/injected client environment: wait brief settle tick and reconnect.
        await new Promise<void>((r) => setTimeout(r, pollMs));
        ready = true;
      }

      suppressAutoReconnectForHotRestart = false;
      daemonWatchdog.reset();
      lastDaemonInstanceId = undefined;

      if (!ready && isDesktopAvailable) {
        throw new Error("Timed out waiting for new annad instance");
      }

      const connected = await connectDaemon();
      if (!connected || connectionState() !== "connected") {
        throw new Error(client.getLastConnectError?.() || "Failed to reconnect to restarted annad");
      }

      const st = await client
        .callRpc<Partial<DaemonDiagnosticStatus>>("system.status", {}, 5_000)
        .catch(() => null);
      if (st) applyServerDaemonStatus(st);

      const newPid = st?.pid ?? daemonInfo()?.pid ?? "?";
      daemonFeedback.set({
        kind: "ok",
        text: t(locale(), "daemon.feedbackRestartSuccess", { pid: newPid }),
        at: Date.now(),
      });
      return res;
    } catch (err) {
      suppressAutoReconnectForHotRestart = false;
      scheduleAutoReconnect();
      daemonFeedback.set({
        kind: "error",
        text: t(locale(), "daemon.feedbackRestartFailed", {
          reason: err instanceof Error ? err.message : String(err),
        }),
        at: Date.now(),
      });
      return res;
    } finally {
      suppressAutoReconnectForHotRestart = false;
      daemonRestarting.set(false);
    }
  }

  /** One-click resume for Workers interrupted by Strategy A Daemon hot-restart. */
  async function resumeInterruptedWorkers(subAgentIds?: string[]): Promise<number> {
    if (connectionDisposed || daemonResumingWorkers()) return 0;
    daemonResumingWorkers.set(true);
    try {
      if (isDemoMode) {
        const targets = daemonInterruptedWorkers().filter(
          (w) => !subAgentIds || subAgentIds.includes(w.id),
        );
        const idSet = new Set(targets.map((w) => w.id));
        const now = Date.now();
        projects.update((list) =>
          list.map((p) => ({
            ...p,
            agents: p.agents.map((a) =>
              idSet.has(a.id)
                ? {
                    ...a,
                    status: "running" as const,
                    interruptedAt: null,
                    interruptedByRestart: false,
                    updatedAt: now,
                  }
                : a,
            ),
          })),
        );
        daemonFeedback.set({
          kind: "ok",
          text: t(locale(), "daemon.feedbackResumedWorkers", { count: idSet.size }),
          at: now,
        });
        return idSet.size;
      }

      const res = await client.callRpc<{
        resumedCount?: number;
        resumedWorkerIds?: string[];
      }>(
        "system.resumeInterruptedWorkers",
        subAgentIds && subAgentIds.length > 0 ? { subAgentIds } : {},
        8_000,
      );
      const count = typeof res?.resumedCount === "number" ? res.resumedCount : 0;
      await syncDaemonStatusQuietly();
      daemonFeedback.set({
        kind: "ok",
        text: t(locale(), "daemon.feedbackResumedWorkers", { count }),
        at: Date.now(),
      });
      return count;
    } catch (err) {
      daemonFeedback.set({
        kind: "error",
        text: t(locale(), "daemon.feedbackRefreshFailed", {
          reason: err instanceof Error ? err.message : String(err),
        }),
        at: Date.now(),
      });
      return 0;
    } finally {
      daemonResumingWorkers.set(false);
    }
  }

  const shuttingDownAll = signal<boolean>(false);

  /**
   * Freezes daemon respawn watchdog & WS auto-reconnect and closes the UI socket cleanly
   * without stopping `annad` or any running background CLI tasks.
   */
  function freezeForUiOnlyExit() {
    suppressAutoReconnectForHotRestart = true;
    disposeConnection();
  }

  /**
   * Ordered 2-tier full shutdown (`bound CLI -> annad -> ANNA.exe`):
   * invokes `system.shutdownAll`, falls back to headless `--shutdown-all` if `annad` is offline,
   * tears down tray/UI listeners via `onBeforeQuit`, and exits the desktop app.
   */
  async function shutdownAllAndQuit(opts?: {
    confirmInterruptRunning?: boolean;
    onBeforeQuit?: () => void;
    quitApp?: () => void;
    offlineFallback?: () => Promise<boolean>;
  }): Promise<{ ok: boolean; stoppedCliCount: number; settledWorkerIds: string[] }> {
    shuttingDownAll.set(true);
    suppressAutoReconnectForHotRestart = true;
    const confirmInterruptRunning = opts?.confirmInterruptRunning ?? true;
    let ok = false;
    let stoppedCliCount = 0;
    let settledWorkerIds: string[] = [];

    try {
      demoEchoRpc("system.shutdownAll", { confirmInterruptRunning });
      if (!isDemoMode && !isShowcaseMode) {
        let rpcSucceeded = false;
        if (connectionState() === "connected") {
          try {
            const res = await Promise.race([
              client.callRpc<{
                ok?: boolean;
                stoppedCliCount?: number;
                settledWorkerIds?: string[];
              }>("system.shutdownAll", { confirmInterruptRunning }),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000)),
            ]);
            if (res && res.ok) {
              rpcSucceeded = true;
              ok = true;
              stoppedCliCount = typeof res.stoppedCliCount === "number" ? res.stoppedCliCount : 0;
              settledWorkerIds = Array.isArray(res.settledWorkerIds) ? res.settledWorkerIds : [];
            }
          } catch {
            // Fall through to offline cleanup fallback
          }
        }
        if (!rpcSucceeded) {
          const fallback = opts?.offlineFallback ?? runOfflineShutdownAllFallback;
          ok = await fallback().catch(() => false);
        }
      } else {
        ok = true;
      }
    } finally {
      freezeForUiOnlyExit();
      try {
        opts?.onBeforeQuit?.();
      } catch {
        // ignore cleanup errors before quitting
      }
      if (opts?.quitApp) {
        opts.quitApp();
      } else if (!isDemoMode) {
        try {
          Application.quit();
        } catch {
          // ignore in headless test harness
        }
      }
    }

    return { ok, stoppedCliCount, settledWorkerIds };
  }

  /** Tear down the daemon link for good (window unmount / HMR): no timers, no auto-reconnect. */
  function disposeConnection() {
    connectionDisposed = true;
    coarseNowDisposed = true;
    connectAttempt++;
    connectingNow = false;
    stopUsagePolling();
    stopCoarseNowTick();
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (bootProvidersCapTimer !== null) {
      clearTimeout(bootProvidersCapTimer);
      bootProvidersCapTimer = null;
    }
    client.disconnect();
  }

  // =========================================================================
  // Settings & Two-Column Model / Character Pickers (Zero Toasts!)
  // =========================================================================

  function updateProvider(id: CliDriverId, patch: Partial<CliProviderConfig>) {
    const nextCfg: PersistedProviderConfig = { ...(persistedProviderConfigs[id] ?? {}) };
    if (typeof patch.enabled === "boolean") nextCfg.enabled = patch.enabled;
    if (typeof patch.extraArgs === "string") nextCfg.extraArgs = patch.extraArgs;
    if (typeof patch.defaultModelId === "string" && patch.defaultModelId.trim()) {
      nextCfg.defaultModelId = patch.defaultModelId.trim();
    }
    if (patch.defaultThinking !== undefined) nextCfg.defaultThinking = patch.defaultThinking;
    if (patch.defaultContext !== undefined) nextCfg.defaultContext = patch.defaultContext;
    if (typeof patch.defaultFast === "boolean") nextCfg.defaultFast = patch.defaultFast;
    if (Object.keys(nextCfg).length > 0) {
      persistedProviderConfigs = { ...persistedProviderConfigs, [id]: nextCfg };
    }
    settings.update((s) => ({
      ...s,
      providers: s.providers.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    }));
    const rpcPayload = { scope: "provider" as const, cli: id, patch };
    demoEchoRpc("cli.setDefault", rpcPayload);
    client.sendRpc("cli.setDefault", rpcPayload);
  }

  function buildModelCatalogPayload(curSettings: AnnaSettings) {
    const out: Record<
      string,
      Array<{
        id: string;
        label: string;
        badge?: string;
        supports1M?: boolean;
        visibleInPicker: boolean;
        favorite: boolean;
      }>
    > = {};
    for (const p of curSettings.providers) {
      out[p.id] = p.models.map((m) => ({
        id: m.id,
        label: m.label,
        ...(m.badge ? { badge: m.badge } : {}),
        ...(m.supports1M !== undefined ? { supports1M: m.supports1M } : {}),
        visibleInPicker: m.visibleInPicker !== false,
        favorite: curSettings.favoriteModels.includes(`${p.id}:${m.id}`),
      }));
    }
    return out;
  }

  function toggleModelVisibility(cli: CliDriverId, modelId: string) {
    settings.update((s) => ({
      ...s,
      providers: s.providers.map((p) =>
        p.id === cli
          ? {
              ...p,
              models: p.models.map((m) =>
                m.id === modelId
                  ? { ...m, visibleInPicker: m.visibleInPicker === false ? true : false }
                  : m,
              ),
            }
          : p,
      ),
    }));
    client.sendRpc("settings.update", {
      modelCatalog: buildModelCatalogPayload(settings()),
    });
  }

  function toggleFavoriteModel(cli: CliDriverId, modelId: string) {
    const key = `${cli}:${modelId}`;
    settings.update((s) => {
      const exists = s.favoriteModels.includes(key);
      return {
        ...s,
        favoriteModels: exists
          ? s.favoriteModels.filter((k) => k !== key)
          : [key, ...s.favoriteModels],
      };
    });
    const cur = settings();
    client.sendRpc("settings.update", {
      favoriteModels: cur.favoriteModels,
      modelCatalog: buildModelCatalogPayload(cur),
    });
  }

  function setDefaultGlobalCli(id: CliDriverId) {
    const prov = providerById(id);
    settings.update((s) => ({
      ...s,
      defaultGlobalCli: id,
      annaModel: {
        cli: id,
        modelId: prov.defaultModelId,
        thinking: prov.defaultThinking,
        context: prov.defaultContext,
        fast: prov.defaultFast,
      },
    }));
    globalState.update((g) => ({
      ...g,
      cliId: id,
      cli: CLI_DISPLAY_NAME[id],
      modelId: prov.defaultModelId,
      thinking: prov.defaultThinking,
      context: prov.defaultContext,
      fast: prov.defaultFast,
    }));
    client.sendRpc("cli.setDefault", { scope: "global_default", cli: id });
  }

  async function probeProviders(forceRefresh = true) {
    if (connectionState() !== "connected") {
      client.sendRpc("cli.list", { forceRefresh });
      return;
    }
    try {
      const res = await client.callRpc<{ drivers?: Array<Record<string, unknown>> }>(
        "cli.list",
        { forceRefresh },
        20_000,
      );
      if (Array.isArray(res?.drivers)) {
        settings.update((cur) => ({
          ...cur,
          providers: mergeRealCliSupply(cur.providers, res.drivers!, undefined, persistedProviderConfigs),
        }));
      }
    } catch {
      // ignore transient probe errors
    }
  }

  function refreshCliProviders() {
    void probeProviders(true);
  }

  function updateAnnaDefaultModel(sel: ModelSelection) {
    settings.update((s) => ({ ...s, annaModel: sel }));
    globalState.update((g) => ({
      ...g,
      cliId: sel.cli,
      cli: CLI_DISPLAY_NAME[sel.cli],
      modelId: sel.modelId,
      thinking: sel.thinking,
      context: sel.context,
      fast: sel.fast,
    }));
    const rpcPayload = { scope: "anna" as const, ...sel };
    demoEchoRpc("cli.setDefault", rpcPayload);
    client.sendRpc("cli.setDefault", rpcPayload);
  }

  function updateDefaultCaptainModel(sel: ModelSelection) {
    settings.update((s) => ({ ...s, defaultCaptainModel: sel }));
    const rpcPayload = {
      defaultCaptainModel: {
        cli: sel.cli,
        modelId: sel.modelId,
        thinking: sel.thinking,
        context: sel.context,
        contextWindow: sel.context,
        fast: sel.fast,
        fastMode: sel.fast,
      },
    };
    demoEchoRpc("settings.update", rpcPayload);
    if (connectionState() === "connected") {
      void client
        .callRpc<{ settings?: { defaultCaptainModel?: Record<string, unknown> } }>(
          "settings.update",
          rpcPayload,
        )
        .then((res) => {
          const parsed = parseDefaultCaptainModel(res?.settings?.defaultCaptainModel);
          if (
            parsed.cli !== undefined ||
            parsed.modelId !== undefined ||
            parsed.thinking !== undefined ||
            parsed.context !== undefined ||
            parsed.fast !== undefined
          ) {
            settings.update((s) => ({
              ...s,
              defaultCaptainModel: {
                ...s.defaultCaptainModel,
                ...(parsed.cli ? { cli: parsed.cli } : {}),
                ...(parsed.modelId ? { modelId: parsed.modelId } : {}),
                ...(parsed.thinking ? { thinking: parsed.thinking } : {}),
                ...(parsed.context ? { context: parsed.context } : {}),
                ...(parsed.fast !== undefined ? { fast: parsed.fast } : {}),
              },
            }));
          }
        })
        .catch(() => {
          // Keep optimistic local state if RPC fails transiently
        });
    } else {
      client.sendRpc("settings.update", rpcPayload);
    }
  }

  const cliSwitchNotice = signal<{ kind: "warn" | "error" | "info"; message: string; at: number } | null>(null);
  let cliSwitchNoticeTimer: ReturnType<typeof setTimeout> | null = null;

  function showCliSwitchNotice(kind: "warn" | "error" | "info", message: string) {
    if (cliSwitchNoticeTimer) clearTimeout(cliSwitchNoticeTimer);
    cliSwitchNotice.set({ kind, message, at: Date.now() });
    cliSwitchNoticeTimer = setTimeout(() => {
      cliSwitchNotice.set(null);
      cliSwitchNoticeTimer = null;
    }, 5000);
  }

  function clearCliSwitchNotice() {
    if (cliSwitchNoticeTimer) {
      clearTimeout(cliSwitchNoticeTimer);
      cliSwitchNoticeTimer = null;
    }
    cliSwitchNotice.set(null);
  }

  const isCurrentSessionRunning = computed<boolean>(() => {
    if (talkLevel() === "global") {
      return isStreaming();
    }
    const ag = activeAgent();
    return isStreaming() || ag.status === "running";
  });

  async function switchSessionCli(
    sel: ModelSelection,
    opts?: { retryLastFailed?: boolean; retryPrompt?: string },
  ): Promise<{ ok: boolean; error?: string }> {
    const level = talkLevel();
    if (isCurrentSessionRunning()) {
      const msg = t(locale(), "cliSwitch.runningLocked");
      showCliSwitchNotice("warn", msg);
      return { ok: false, error: msg };
    }
    clearCliSwitchNotice();

    const cliName = CLI_DISPLAY_NAME[sel.cli];
    const now = Date.now();

    if (level === "global") {
      const prevGlobal = globalState();
      const prevAnnaModel = settings().annaModel;
      const cliChanged = prevGlobal.cliId !== sel.cli;
      const targetProv = providerById(sel.cli);
      const nextWorkMode =
        sel.workMode !== undefined
          ? (sel.workMode?.trim() || null)
          : cliChanged
            ? (targetProv.defaultModeId ?? resolveDefaultCliWorkMode(sel.cli))
            : (prevGlobal.workMode ?? prevAnnaModel.workMode ?? null);
      const preservedFailedPrompt =
        opts?.retryPrompt?.trim() ||
        prevGlobal.lastFailedPrompt ||
        prevGlobal.pendingCliHandoff?.lastFailedPrompt ||
        null;

      const rpcPayload = {
        channel: "anna" as const,
        cli: sel.cli,
        modelId: sel.modelId,
        thinking: sel.thinking,
        context: sel.context,
        fast: sel.fast,
        ...(sel.workMode !== undefined ? { workMode: nextWorkMode } : {}),
        ...(opts?.retryLastFailed ? { retryLastFailed: true } : {}),
        ...(opts?.retryPrompt ? { retryPrompt: opts.retryPrompt } : {}),
      };

      const optimisticHandoff: PendingCliHandoff | null = cliChanged
        ? {
            fromCli: prevGlobal.cliId,
            fromModelId: prevGlobal.modelId,
            fromThinking: prevGlobal.thinking,
            toCli: sel.cli,
            toModelId: sel.modelId,
            toThinking: sel.thinking,
            switchedAt: now,
            switchedAtSeqId: lastSeqId(),
            lastFailedPrompt: preservedFailedPrompt,
          }
        : (prevGlobal.pendingCliHandoff ?? null);

      settings.update((s) => ({ ...s, annaModel: { ...sel, workMode: nextWorkMode } }));
      globalState.update((g) => ({
        ...g,
        cliId: sel.cli,
        cli: cliName,
        modelId: sel.modelId,
        thinking: sel.thinking,
        context: sel.context,
        fast: sel.fast,
        workMode: nextWorkMode,
        ...(cliChanged ? { pendingCliHandoff: optimisticHandoff, lastError: null } : {}),
      }));

      if (isDemoMode || connectionState() !== "connected") {
        demoEchoRpc("chat.switchCli", rpcPayload);
        if (cliChanged) {
          const divider: ChatMessage = {
            id: uid("cli-sw"),
            kind: "system",
            sender: "SYSTEM",
            subtag: "CLI Switch",
            time: formatTsHHMM(now),
            text: `已切换至 ${cliName} · ${sel.modelId} (${sel.thinking.toUpperCase()})，下次对话将自动接力前序上下文`,
            createdAt: now,
            cliSwitchMeta: {
              fromCli: prevGlobal.cliId,
              fromModelId: prevGlobal.modelId,
              fromThinking: prevGlobal.thinking,
              toCli: sel.cli,
              toModelId: sel.modelId,
              toThinking: sel.thinking,
              switchedAt: now,
            },
          };
          globalState.update((g) => ({ ...g, messages: [...g.messages, divider] }));
        }
        if ((opts?.retryLastFailed || opts?.retryPrompt) && preservedFailedPrompt) {
          sendChatMessage(preservedFailedPrompt);
        }
        return { ok: true };
      }

      try {
        const res = await client.callRpc<{
          pendingHandoff?: PendingCliHandoff | null;
          dividerMessage?: Record<string, unknown> | null;
        }>("chat.switchCli", rpcPayload);
        if (res && typeof res === "object") {
          if (res.dividerMessage && typeof res.dividerMessage === "object") {
            const mapped = mapServerMessage(res.dividerMessage);
            globalState.update((g) => ({ ...g, messages: mergeServerMessage(g.messages, mapped) }));
          }
          if (res.pendingHandoff !== undefined) {
            globalState.update((g) => ({ ...g, pendingCliHandoff: res.pendingHandoff ?? null }));
          }
        }
        return { ok: true };
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        settings.update((s) => ({ ...s, annaModel: prevAnnaModel }));
        globalState.set(prevGlobal);
        showCliSwitchNotice("error", t(locale(), "cliSwitch.switchFailed", { reason }));
        return { ok: false, error: reason };
      }
    }

    // Sub-Agent (Worker) in-place switch
    const proj = activeProject();
    const ag = activeAgent();
    if (!proj.id || !ag.id) return { ok: false, error: "No active worker" };

    const cliChanged = ag.cliId !== sel.cli;
    const targetProv = providerById(sel.cli);
    const nextWorkMode =
      sel.workMode !== undefined
        ? (sel.workMode?.trim() || null)
        : cliChanged
          ? (targetProv.defaultModeId ?? resolveDefaultCliWorkMode(sel.cli))
          : (ag.workMode ?? null);
    const preservedFailedPrompt =
      opts?.retryPrompt?.trim() ||
      ag.lastFailedPrompt ||
      ag.pendingCliHandoff?.lastFailedPrompt ||
      null;

    const rpcPayload = {
      channel: "sub_agent" as const,
      subAgentId: ag.id,
      cli: sel.cli,
      modelId: sel.modelId,
      thinking: sel.thinking,
      context: sel.context,
      fast: sel.fast,
      ...(sel.workMode !== undefined ? { workMode: nextWorkMode } : {}),
      ...(opts?.retryLastFailed ? { retryLastFailed: true } : {}),
      ...(opts?.retryPrompt ? { retryPrompt: opts.retryPrompt } : {}),
    };

    const prevAgentSnapshot = { ...ag };
    const optimisticHandoff: PendingCliHandoff | null = cliChanged
      ? {
          fromCli: ag.cliId,
          fromModelId: ag.modelId,
          fromThinking: ag.thinking,
          toCli: sel.cli,
          toModelId: sel.modelId,
          toThinking: sel.thinking,
          switchedAt: now,
          switchedAtSeqId: lastSeqId(),
          lastFailedPrompt: preservedFailedPrompt,
        }
      : (ag.pendingCliHandoff ?? null);

    updateProject(proj.id, (p) => ({
      ...p,
      agents: p.agents.map((a) =>
        a.id === ag.id
          ? {
              ...a,
              cliId: sel.cli,
              cli: cliName,
              modelId: sel.modelId,
              thinking: sel.thinking,
              context: sel.context,
              fast: sel.fast,
              workMode: nextWorkMode,
              ...(cliChanged
                ? {
                    pendingCliHandoff: optimisticHandoff,
                    ...(a.status === "failed"
                      ? {
                          status: "waiting" as const,
                          lastError: null,
                          lastErrorCategory: null,
                          lastErrorMessage: null,
                          lastErrorRecoveryHint: null,
                          lastErrorAt: null,
                        }
                      : {}),
                  }
                : {}),
            }
          : a,
      ),
    }));

    if (isDemoMode || connectionState() !== "connected") {
      demoEchoRpc("chat.switchCli", rpcPayload);
      if (cliChanged) {
        const divider: ChatMessage = {
          id: uid("cli-sw"),
          kind: "system",
          sender: "SYSTEM",
          subtag: "CLI Switch",
          time: formatTsHHMM(now),
          text: `已切换至 ${cliName} · ${sel.modelId} (${sel.thinking.toUpperCase()})，下次对话将自动接力前序上下文`,
          agentId: ag.id,
          createdAt: now,
          cliSwitchMeta: {
            fromCli: ag.cliId,
            fromModelId: ag.modelId,
            fromThinking: ag.thinking,
            toCli: sel.cli,
            toModelId: sel.modelId,
            toThinking: sel.thinking,
            switchedAt: now,
          },
        };
        updateProject(proj.id, (p) => ({
          ...p,
          agents: p.agents.map((a) =>
            a.id === ag.id ? { ...a, directMessages: [...a.directMessages, divider] } : a,
          ),
        }));
      }
      if ((opts?.retryLastFailed || opts?.retryPrompt) && preservedFailedPrompt) {
        sendChatMessage(preservedFailedPrompt);
      }
      return { ok: true };
    }

    try {
      const res = await client.callRpc<{
        pendingHandoff?: PendingCliHandoff | null;
        dividerMessage?: Record<string, unknown> | null;
      }>("chat.switchCli", rpcPayload);
      if (res && typeof res === "object") {
        if (res.dividerMessage && typeof res.dividerMessage === "object") {
          const mapped = mapServerMessage(res.dividerMessage);
          updateProject(proj.id, (p) => ({
            ...p,
            agents: p.agents.map((a) =>
              a.id === ag.id
                ? { ...a, directMessages: mergeServerMessage(a.directMessages, mapped) }
                : a,
            ),
          }));
        }
        if (res.pendingHandoff !== undefined) {
          updateProject(proj.id, (p) => ({
            ...p,
            agents: p.agents.map((a) =>
              a.id === ag.id ? { ...a, pendingCliHandoff: res.pendingHandoff ?? null } : a,
            ),
          }));
        }
      }
      return { ok: true };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      updateProject(proj.id, (p) => ({
        ...p,
        agents: p.agents.map((a) => (a.id === ag.id ? prevAgentSnapshot : a)),
      }));
      showCliSwitchNotice("error", t(locale(), "cliSwitch.switchFailed", { reason }));
      return { ok: false, error: reason };
    }
  }

  function retryLastFailedMessage(): boolean {
    if (isCurrentSessionRunning()) return false;
    const level = talkLevel();
    if (level === "global") {
      const g = globalState();
      const prompt = g.pendingCliHandoff?.lastFailedPrompt || g.lastFailedPrompt;
      if (!prompt) return false;
      globalState.update((cur) => ({ ...cur, lastError: null, lastFailedPrompt: null }));
      sendChatMessage(prompt);
      return true;
    }
    const proj = activeProject();
    const ag = activeAgent();
    const prompt = ag.pendingCliHandoff?.lastFailedPrompt || ag.lastFailedPrompt;
    if (!prompt || !proj.id || !ag.id) return false;
    updateProject(proj.id, (p) => ({
      ...p,
      agents: p.agents.map((a) =>
        a.id === ag.id
          ? {
              ...a,
              lastFailedPrompt: null,
              pendingCliHandoff: a.pendingCliHandoff
                ? { ...a.pendingCliHandoff, lastFailedPrompt: null }
                : null,
            }
          : a,
      ),
    }));
    // Direct dispatch to this Worker regardless of captain-route mode so the Worker retries in place
    if (isDemoMode || connectionState() !== "connected") {
      demoEchoRpc("chat.send", { channel: "sub_agent", projectId: proj.id, subAgentId: ag.id, text: prompt });
      const msg: ChatMessage = {
        id: uid("opt-human"),
        kind: "human",
        sender: settings().userName || "You",
        subtag: "",
        time: formatTsHHMM(Date.now()),
        text: prompt,
        createdAt: Date.now(),
      };
      updateProject(proj.id, (p) => ({
        ...p,
        agents: p.agents.map((a) =>
          a.id === ag.id ? { ...a, directMessages: [...a.directMessages, msg] } : a,
        ),
      }));
      return true;
    }
    client.sendRpc("chat.send", {
      channel: "sub_agent",
      projectId: proj.id,
      subAgentId: ag.id,
      text: prompt,
    });
    return true;
  }

  function dismissSessionErrorBanner() {
    if (talkLevel() === "global") {
      globalState.update((g) => ({ ...g, lastError: null }));
      return;
    }
    const proj = activeProject();
    const ag = activeAgent();
    if (!proj.id || !ag.id) return;
    updateProject(proj.id, (p) => ({
      ...p,
      agents: p.agents.map((a) =>
        a.id === ag.id
          ? { ...a, lastError: null, lastErrorCategory: null, lastErrorMessage: null }
          : a,
      ),
    }));
  }

  function dismissPendingHandoffBanner() {
    if (talkLevel() === "global") {
      globalState.update((g) => ({
        ...g,
        lastFailedPrompt: null,
        pendingCliHandoff: g.pendingCliHandoff
          ? { ...g.pendingCliHandoff, lastFailedPrompt: null }
          : null,
      }));
      return;
    }
    const proj = activeProject();
    const ag = activeAgent();
    if (!proj.id || !ag.id) return;
    updateProject(proj.id, (p) => ({
      ...p,
      agents: p.agents.map((a) =>
        a.id === ag.id
          ? {
              ...a,
              lastFailedPrompt: null,
              pendingCliHandoff: a.pendingCliHandoff
                ? { ...a.pendingCliHandoff, lastFailedPrompt: null }
                : null,
            }
          : a,
      ),
    }));
  }

  function applyQuickModelToCurrentTarget(sel: ModelSelection) {
    void switchSessionCli(sel);
  }

  const activeSessionWorkModes = computed<CliWorkModeOptionDTO[]>(() => {
    const cli = talkLevel() === "global" ? globalState().cliId : activeAgent().cliId;
    const prov = providerById(cli);
    return prov.modes && prov.modes.length > 0 ? prov.modes : resolveCliWorkModes(cli);
  });

  const activeSessionWorkMode = computed<string | null>(() => {
    const modes = activeSessionWorkModes();
    if (modes.length === 0) return null;
    const cli = talkLevel() === "global" ? globalState().cliId : activeAgent().cliId;
    const raw =
      talkLevel() === "global"
        ? (globalState().workMode ?? settings().annaModel.workMode ?? null)
        : (activeAgent().workMode ?? null);
    if (raw && modes.some((m) => m.id === raw)) return raw;
    const prov = providerById(cli);
    if (prov.defaultModeId && modes.some((m) => m.id === prov.defaultModeId)) {
      return prov.defaultModeId;
    }
    return modes[0]?.id ?? null;
  });

  function setSessionWorkMode(modeId: string): Promise<{ ok: boolean; error?: string }> {
    const trimmed = modeId.trim();
    if (!trimmed) return Promise.resolve({ ok: false, error: "Empty workMode" });
    if (talkLevel() === "global") {
      const g = globalState();
      return switchSessionCli({
        cli: g.cliId,
        modelId: g.modelId,
        thinking: g.thinking,
        context: g.context,
        fast: g.fast,
        workMode: trimmed,
      });
    }
    const ag = activeAgent();
    return switchSessionCli({
      cli: ag.cliId,
      modelId: ag.modelId,
      thinking: ag.thinking,
      context: ag.context,
      fast: ag.fast,
      workMode: trimmed,
    });
  }

  function updateGuardrails(patch: Partial<WorkspaceGuardrails>) {
    const resolvedBudgetLimit =
      typeof patch.globalBudgetLimitUsd === "number" &&
      Number.isFinite(patch.globalBudgetLimitUsd) &&
      patch.globalBudgetLimitUsd > 0
        ? patch.globalBudgetLimitUsd
        : typeof patch.globalBudgetUsd === "number" &&
            Number.isFinite(patch.globalBudgetUsd) &&
            patch.globalBudgetUsd > 0
          ? patch.globalBudgetUsd
          : undefined;
    const normalizedPatch: Partial<WorkspaceGuardrails> = {
      ...patch,
      ...(resolvedBudgetLimit !== undefined
        ? { globalBudgetLimitUsd: resolvedBudgetLimit, globalBudgetUsd: resolvedBudgetLimit }
        : {}),
    };
    settings.update((s) => ({
      ...s,
      guardrails: { ...s.guardrails, ...normalizedPatch },
    }));
    const rpcPatch: Record<string, unknown> = {};
    if (patch.preferredIde !== undefined) rpcPatch.preferredIde = patch.preferredIde;
    if (patch.defaultPermissionPolicy !== undefined) {
      rpcPatch.permissionMode = patch.defaultPermissionPolicy;
    }
    if (resolvedBudgetLimit !== undefined) {
      rpcPatch.globalBudgetUsd = resolvedBudgetLimit;
      rpcPatch.globalBudgetLimitUsd = resolvedBudgetLimit;
    }
    if (patch.defaultProjectBudgetUsd !== undefined) {
      rpcPatch.defaultProjectBudgetUsd = patch.defaultProjectBudgetUsd;
    }
    if (patch.budgetControlEnabled !== undefined) {
      rpcPatch.budgetControlEnabled = patch.budgetControlEnabled;
    }
    if (patch.budgetCliDrivers !== undefined) {
      rpcPatch.budgetCliDrivers = patch.budgetCliDrivers;
    }
    if (patch.cliPricing !== undefined) {
      rpcPatch.cliPricing = patch.cliPricing;
    }
    if (patch.copyUntrackedFiles !== undefined) {
      rpcPatch.copyUntrackedFiles = patch.copyUntrackedFiles;
    }
    if (Object.keys(rpcPatch).length > 0) {
      client.sendRpc("settings.update", rpcPatch);
      demoEchoRpc("settings.update", rpcPatch);
    }
  }

  // =========================================================================
  // Event Hooks (hook.*) & Schedules / Heartbeats (schedule.*)
  // =========================================================================

  function upsertHook(rule: HookRule) {
    client.hookUpsert(rule);
    settings.update((s) => {
      const exists = s.hooks.some((h) => h.id === rule.id);
      return {
        ...s,
        hooks: exists
          ? s.hooks.map((h) => (h.id === rule.id ? rule : h))
          : [rule, ...s.hooks],
      };
    });
  }

  function deleteHook(hookId: string) {
    client.hookDelete(hookId);
    settings.update((s) => ({
      ...s,
      hooks: s.hooks.filter((h) => h.id !== hookId),
    }));
  }

  function toggleHook(hookId: string) {
    const target = settings().hooks.find((h) => h.id === hookId);
    if (!target) return;
    const nextEnabled = !target.enabled;
    client.hookToggle(hookId, nextEnabled);
    settings.update((s) => ({
      ...s,
      hooks: s.hooks.map((h) => (h.id === hookId ? { ...h, enabled: nextEnabled } : h)),
    }));
  }

  function testHook(hookId: string) {
    const target = settings().hooks.find((h) => h.id === hookId);
    if (!target) return;
    if (!isDemoMode) {
      if (connectionState() !== "connected") return;
      void client
        .callRpc<{ status?: "ok" | "error"; output?: string }>("hook.test", { hookId })
        .then((res) => {
          const ts = nowHHMMSS();
          settings.update((s) => ({
            ...s,
            hooks: s.hooks.map((h) =>
              h.id === hookId
                ? {
                    ...h,
                    lastTriggeredAt: ts,
                    lastStatus: res?.status === "error" ? "error" : "ok",
                    lastOutput: typeof res?.output === "string" ? res.output : "OK",
                  }
                : h,
            ),
          }));
        })
        .catch((err) => {
          const ts = nowHHMMSS();
          settings.update((s) => ({
            ...s,
            hooks: s.hooks.map((h) =>
              h.id === hookId
                ? {
                    ...h,
                    lastTriggeredAt: ts,
                    lastStatus: "error",
                    lastOutput: err instanceof Error ? err.message : String(err),
                  }
                : h,
            ),
          }));
        });
      return;
    }
    client.hookTest(hookId);
    const ts = nowHHMMSS();
    const out =
      target.actionType === "powershell"
        ? `TEST PASS (${ts}) · PowerShell Exit 0`
        : target.actionType === "webhook"
          ? `TEST PASS (${ts}) · HTTP 200 OK`
          : `TEST PASS (${ts}) · Windows 桌面通知已派发`;
    settings.update((s) => ({
      ...s,
      hooks: s.hooks.map((h) =>
        h.id === hookId
          ? { ...h, lastTriggeredAt: ts, lastStatus: "ok", lastOutput: out }
          : h,
      ),
    }));
  }

  function upsertSchedule(task: ScheduleTask) {
    client.scheduleUpsert(task);
    settings.update((s) => {
      const exists = s.schedules.some((sc) => sc.id === task.id);
      return {
        ...s,
        schedules: exists
          ? s.schedules.map((sc) => (sc.id === task.id ? task : sc))
          : [task, ...s.schedules],
      };
    });
  }

  function deleteSchedule(scheduleId: string) {
    client.scheduleDelete(scheduleId);
    settings.update((s) => ({
      ...s,
      schedules: s.schedules.filter((sc) => sc.id !== scheduleId),
    }));
  }

  function toggleSchedule(scheduleId: string) {
    const target = settings().schedules.find((sc) => sc.id === scheduleId);
    if (!target) return;
    const nextEnabled = !target.enabled;
    client.scheduleToggle(scheduleId, nextEnabled);
    settings.update((s) => ({
      ...s,
      schedules: s.schedules.map((sc) =>
        sc.id === scheduleId
          ? {
              ...sc,
              enabled: nextEnabled,
              nextRunAt: nextEnabled
                ? sc.triggerKind === "interval"
                  ? `约 ${sc.expression} 后`
                  : "按 Cron 计划"
                : "已暂停",
            }
          : sc,
      ),
    }));
  }

  function runScheduleNow(scheduleId: string) {
    const target = settings().schedules.find((sc) => sc.id === scheduleId);
    if (!target) return;
    client.scheduleRunNow(scheduleId);

    if (connectionState() === "connected") {
      settings.update((s) => ({
        ...s,
        schedules: s.schedules.map((sc) =>
          sc.id === scheduleId ? { ...sc, lastStatus: "running" } : sc,
        ),
      }));
      return;
    }

    const ts = nowHHMM();
    const tsFull = nowHHMMSS();

    settings.update((s) => ({
      ...s,
      schedules: target.once
        ? s.schedules.filter((sc) => sc.id !== scheduleId)
        : s.schedules.map((sc) =>
            sc.id === scheduleId
              ? {
                  ...sc,
                  lastRunAt: tsFull,
                  lastStatus: "ok",
                  runCount: sc.runCount + 1,
                }
              : sc,
          ),
    }));

    // Materialize the triggered run into the target Bot's conversation stream (zero Toasts!)
    const schedCreatedAt = Date.now();
    if (target.targetBot === "anna") {
      const g = globalState();
      globalState.update((cur) => ({
        ...cur,
        messages: [
          ...cur.messages,
          {
            id: uid("sched-gm"),
            kind: "anna",
            sender: "ANNA · 定时任务回执",
            subtag: `${target.name} · ${g.cli} · ${target.expression}`,
            time: ts,
            text: `已立即执行定时任务「${target.name}」：共巡检 ${projects().length} 个项目，当前待拍板架构决策 ${allPendingDecisions().length} 项，预算消耗 $${totalCostSpent().toFixed(2)} / $${totalCostBudget().toFixed(2)}。`,
            createdAt: schedCreatedAt,
          },
        ],
      }));
    } else {
      const proj = projects().find((p) => p.id === target.targetBot);
      if (proj) {
        const g = globalState();
        globalState.update((cur) => ({
          ...cur,
          messages: [
            ...cur.messages,
            {
              id: uid("sched-pm"),
              kind: "anna",
              sender: `ANNA · ${proj.name} 定时巡检`,
              subtag: `${target.name} · ${g.cli} · ${target.expression}`,
              time: ts,
              projectId: proj.id,
              projectName: proj.name,
              text: `已立即执行项目 ${proj.name} 巡检「${target.name}」：共检查 ${proj.agents.filter((a) => !a.discarded).length} 个活跃子代理，全部心跳正常且无越界写入。`,
              createdAt: schedCreatedAt,
            },
          ],
        }));
      }
    }
  }

  // =========================================================================
  // Worker Spawn, Arena Fan-out, Pick Winner, Fork, Retry, Discard
  // =========================================================================

  function spawnAgents(params: SpawnAgentParams) {
    const proj = projects().find((p) => p.id === params.projectId);
    if (!proj) return;
    const title = params.taskTitle.trim();
    if (!title) return;
    const singleModel = params.singleModel ?? projectBotModelSelection(proj);

    const allowed = params.allowedPaths
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const allowedPaths = allowed.length > 0 ? allowed : ["src/**"];
    const slug =
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 18) || "task";
    const time = nowHHMM();

    if (!isDemoMode) {
      if (connectionState() !== "connected") return;
      if (params.mode === "arena") {
        const clis: CliDriverId[] =
          params.arenaClis.length >= 2 ? params.arenaClis : ["claude", "antigravity"];
        void client
          .callRpc<{ arena?: Record<string, unknown>; candidates?: Array<Record<string, unknown>> }>(
            "arena.fanout",
            {
              projectId: proj.id,
              title,
              specMd: params.specText.trim() || title,
              cliDrivers: clis,
              allowedPaths,
            },
            30_000,
          )
          .then((res) => {
            const cands = Array.isArray(res?.candidates)
              ? res.candidates.map((sa) => mapServerSubAgent(sa))
              : [];
            if (cands.length > 0) {
              const arObj = res?.arena;
              const mappedArena: ArenaRun | null = arObj
                ? {
                    id: String(arObj.id),
                    label: `ARENA #${proj.arenas.length + 1}`,
                    title: String(arObj.title ?? title),
                    status: "comparing",
                    winnerAgentId: null,
                    candidateAgentIds: cands.map((c) => c.id),
                  }
                : null;
              batch(() => {
                updateProject(proj.id, (p) => ({
                  ...p,
                  arenas: mappedArena ? [mappedArena, ...p.arenas] : p.arenas,
                  agents: [
                    ...cands.filter((c) => !p.agents.some((e) => e.id === c.id)),
                    ...p.agents,
                  ],
                  selectedAgentId: cands[0]!.id,
                  selectedFileIdx: 0,
                }));
                activeProjectId.set(proj.id);
                talkLevel.set("agent");
              });
            }
          })
          .catch(() => {});
        return;
      }

      void client
        .callRpc<{ subAgent?: Record<string, unknown> }>(
          "subagent.spawn",
          {
            projectId: proj.id,
            taskTitle: title,
            specMd: params.specText.trim() || title,
            cliDriver: singleModel.cli,
            // An explicit pick is persisted on the sub-agent; otherwise it inherits the bot's model.
            ...(params.singleModel
              ? { modelId: params.singleModel.modelId, thinking: params.singleModel.thinking }
              : {}),
            allowedPaths,
          },
          30_000,
        )
        .then((res) => {
          if (!res?.subAgent) return;
          const mapped = mapServerSubAgent(res.subAgent);
          batch(() => {
            updateProject(proj.id, (p) => ({
              ...p,
              agents: p.agents.some((a) => a.id === mapped.id)
                ? p.agents.map((a) => (a.id === mapped.id ? mapped : a))
                : [mapped, ...p.agents],
              selectedAgentId: mapped.id,
              selectedFileIdx: 0,
            }));
            activeProjectId.set(proj.id);
            talkLevel.set("agent");
          });
        })
        .catch(() => {});
      return;
    }

    if (params.mode === "arena") {
      const clis: CliDriverId[] =
        params.arenaClis.length >= 2 ? params.arenaClis : ["claude", "antigravity"];
      const arenaNum = proj.arenas.length + 1;
      const arenaId = uid("arena");
      const slotLetters = ["A", "B", "C", "D"];

      const candidates: SubAgent[] = clis.map((cliId, idx) => {
        const prov = providerById(cliId);
        const portNum = (proj.agents.length + idx + 1) * 100;
        const slot = idx + 1;
        const code = `ARENA-${arenaNum}${slotLetters[idx] ?? slot}`;
        const branch = `wt/arena${arenaNum}-${cliId}-${slug}`;
        return {
          id: uid("ag"),
          handle: toHandle(code, "arena"),
          code,
          taskTitle: title,
          taskSpecMd: params.specText.trim() || title,
          branch,
          port: `+${portNum}`,
          cliId,
          cli: prov.name,
          modelId: prov.defaultModelId,
          thinking: prov.defaultThinking,
          context: prov.defaultContext,
          fast: prov.defaultFast,
          status: "review",
          takeover: false,
          merged: false,
          arenaId,
          arenaSlot: slot,
          parentSubAgentId: null,
          forkGeneration: 0,
          retryCount: 0,
          verifyPassed: true,
          verifyDurationMs: 650 + idx * 190,
          waitingOn: [],
          allowedPaths,
          stats: { add: 42 + idx * 14, del: 4 + idx * 3 },
          logs: [
            {
              id: uid("l"),
              ts: nowHHMMSS(),
              tag: "acp",
              msg: `Arena #${arenaNum} 候选 ${slotLetters[idx]} (${prov.name} · Bypass) 启动于 ${branch}`,
            },
          ],
          ptyInit: `\x1b[36mPS ${branch}>\x1b[0m # Arena #${arenaNum} (${prov.name})\r\n\x1b[32mPASS\x1b[0m ready for Diff comparison\r\n`,
          directMessages: [
            {
              id: uid("dm"),
              kind: "worker",
              sender: `${code} · ${prov.name}`,
              subtag: `ARENA #${arenaNum} · ${prov.defaultModelId} · Bypass`,
              time,
              text: `${userGreeting()}我是 ARENA #${arenaNum} 候选 ${slotLetters[idx]}（${prov.name}），已在独立目录 ${branch} 完成「${title}」实现。`,
            },
          ],
          files: [
            {
              path: `src/${slug}_${cliId}.ts`,
              flag: "A",
              language: "typescript",
              add: 42 + idx * 14,
              del: 4 + idx * 3,
              patch: [
                "--- /dev/null",
                `+++ b/src/${slug}_${cliId}.ts`,
                "@@ -0,0 +1,8 @@",
                `+// Arena #${arenaNum} candidate by ${prov.name} (${prov.defaultModelId})`,
                `+export function run${slotLetters[idx] ?? slot}(): string {`,
                `+  // ${title}`,
                `+  const strategy = "${cliId}";`,
                "+  return `ok:${strategy}`;",
                "+}",
                "+// Verified with 0 scope violations",
                "+export const READY = true;",
              ].join("\n"),
              comments: [],
            },
          ],
        };
      });

      const newArena: ArenaRun = {
        id: arenaId,
        label: `ARENA #${arenaNum}`,
        title,
        status: "comparing",
        winnerAgentId: null,
        candidateAgentIds: candidates.map((c) => c.id),
      };

      client.sendRpc("arena.fanout", {
        projectId: proj.id,
        title,
        specMd: params.specText.trim() || title,
        cliDrivers: clis,
        allowedPaths,
      });

      batch(() => {
        updateProject(proj.id, (p) => ({
          ...p,
          arenas: [newArena, ...p.arenas],
          agents: [...candidates, ...p.agents],
          selectedAgentId: candidates[0].id,
          selectedFileIdx: 0,
        }));
        activeProjectId.set(proj.id);
        talkLevel.set("agent");
        rightView.set({ kind: "diff" });
      });
      return;
    }

    const nextIdx = proj.agents.length + 1;
    const code = `WORKER-${nextIdx}`;
    const portNum = (proj.agents.length + 1) * 100;
    const branch = `wt/worker${nextIdx}-${slug}`;
    const cliName = CLI_DISPLAY_NAME[singleModel.cli];

    const newAgent: SubAgent = {
      id: uid("ag"),
      handle: toHandle(code, "agent"),
      code,
      taskTitle: title,
      taskSpecMd: params.specText.trim() || title,
      branch,
      port: `+${portNum}`,
      cliId: singleModel.cli,
      cli: cliName,
      modelId: singleModel.modelId,
      thinking: singleModel.thinking,
      context: singleModel.context,
      fast: singleModel.fast,
      status: "running",
      takeover: false,
      merged: false,
      arenaId: null,
      arenaSlot: null,
      parentSubAgentId: null,
      forkGeneration: 0,
      retryCount: 0,
      verifyPassed: null,
      verifyDurationMs: null,
      waitingOn: [],
      allowedPaths,
      stats: { add: 18, del: 0 },
      logs: [
        {
          id: uid("l"),
          ts: nowHHMMSS(),
          tag: "acp",
          msg: `${cliName} (${singleModel.modelId} · Bypass) 挂载 ${branch} (PORT +${portNum})`,
        },
      ],
      ptyInit: `\x1b[36mPS ${branch}>\x1b[0m # ${code} (${cliName} · Bypass) started\r\n`,
      directMessages: [
        {
          id: uid("dm"),
          kind: "worker",
          sender: code,
          subtag: `${cliName} · ${singleModel.modelId} · Bypass`,
          time,
          text: `${userGreeting()}我是新派发的 ${code}，已在独立 Worktree ${branch} 全自动推进「${title}」。`,
        },
      ],
      files: [
        {
          path: `src/${slug}.ts`,
          flag: "A",
          language: "typescript",
          add: 18,
          del: 0,
          patch: [
            "--- /dev/null",
            `+++ b/src/${slug}.ts`,
            "@@ -0,0 +1,5 @@",
            `+// ${code} · ${title}`,
            "+export function executeTask() {",
            "+  return { ok: true };",
            "+}",
            `+// Allowed fence: ${allowedPaths.join(", ")}`,
          ].join("\n"),
          comments: [],
        },
      ],
    };

    client.sendRpc("subagent.spawn", {
      projectId: proj.id,
      taskTitle: title,
      specMd: params.specText.trim() || title,
      cliDriver: singleModel.cli,
      ...(params.singleModel
        ? { modelId: params.singleModel.modelId, thinking: params.singleModel.thinking }
        : {}),
      allowedPaths,
    });

    batch(() => {
      updateProject(proj.id, (p) => ({
        ...p,
        agents: [newAgent, ...p.agents],
        selectedAgentId: newAgent.id,
        selectedFileIdx: 0,
      }));
      activeProjectId.set(proj.id);
      talkLevel.set("agent");
      rightView.set({ kind: "diff" });
    });
  }

  async function createProjectAgent(
    params: CreateProjectAgentParams,
  ): Promise<{ ok: true; agentId: string } | { ok: false; error: string }> {
    const proj = projects().find((p) => p.id === params.projectId);
    if (!proj) {
      return { ok: false, error: "Project not found" };
    }

    const customCode = (params.code ?? "").trim();
    const instruction = (params.instruction ?? "").trim();
    const hasInstruction = instruction.length > 0;
    const firstLine = instruction.split(/\r?\n/)[0]?.trim() ?? "";
    const bypassOrchestrator = params.bypassOrchestrator ?? true;
    const fallbackTitle =
      customCode ||
      (locale() === "zh"
        ? bypassOrchestrator
          ? "直连待命"
          : "待命 Agent"
        : bypassOrchestrator
          ? "Direct Chat"
          : "Standby Agent");
    const taskTitle = hasInstruction
      ? (firstLine.slice(0, 60) || fallbackTitle)
      : fallbackTitle;
    const isolationMode: IsolationMode =
      params.isolationMode ?? (proj.botKind === "dev" ? "worktree" : "direct");
    const pickedModel = params.modelSelection;
    const effectiveModel = pickedModel ?? projectBotModelSelection(proj);

    const rpcPayload: Record<string, unknown> = {
      projectId: proj.id,
      ...(customCode ? { code: customCode } : {}),
      taskTitle,
      specMd: hasInstruction ? instruction : "",
      ...(pickedModel
        ? {
            cliDriver: pickedModel.cli,
            modelId: pickedModel.modelId,
            thinking: pickedModel.thinking,
          }
        : {}),
      isolationMode,
      bypassOrchestrator,
      autoStart: hasInstruction,
    };

    if (!isDemoMode) {
      if (connectionState() !== "connected") {
        return {
          ok: false,
          error:
            locale() === "zh"
              ? "守护进程未连接，无法创建 Agent"
              : "Daemon is disconnected",
        };
      }
      try {
        const res = await client.callRpc<{ subAgent?: Record<string, unknown> }>(
          "subagent.spawn",
          rpcPayload,
          30_000,
        );
        if (!res?.subAgent) {
          return {
            ok: false,
            error:
              locale() === "zh"
                ? "创建失败：未返回 Agent 数据"
                : "Failed to create Agent",
          };
        }
        const mapped = mapServerSubAgent(res.subAgent);
        batch(() => {
          updateProject(proj.id, (p) => ({
            ...p,
            agents: p.agents.some((a) => a.id === mapped.id)
              ? p.agents.map((a) => (a.id === mapped.id ? mapped : a))
              : [mapped, ...p.agents],
            selectedAgentId: mapped.id,
            selectedFileIdx: 0,
          }));
          if (proj.groupId) {
            botGroups.update((gs) =>
              gs.map((g) => (g.id === proj.groupId && g.collapsed ? { ...g, collapsed: false } : g)),
            );
          }
          if (diffCommitSha() !== null) {
            diffCommitSha.set(null);
          }
          activeProjectId.set(proj.id);
          talkLevel.set("agent");
          centerTab.set("chat");
        });
        void loadSubAgentHistory(proj.id, mapped.id, { limit: 200 });
        return { ok: true, agentId: mapped.id };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    // Demo mode fallback
    const nextIdx = proj.agents.length + 1;
    const code = customCode || `WORKER-${nextIdx}`;
    const portNum = nextIdx * 100;
    const slug =
      code
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 18) || `worker${nextIdx}`;
    const branch = isolationMode === "worktree" ? `wt/${slug}` : "(direct)";
    const cliName = CLI_DISPLAY_NAME[effectiveModel.cli];
    const time = nowHHMM();

    const newAgent: SubAgent = {
      id: uid("ag"),
      handle: toHandle(code, "agent"),
      code,
      taskTitle,
      taskSpecMd: hasInstruction ? instruction : "",
      branch,
      port: isolationMode === "worktree" ? `+${portNum}` : "",
      isolationMode,
      bypassOrchestrator,
      cliId: effectiveModel.cli,
      cli: cliName,
      modelId: effectiveModel.modelId,
      thinking: effectiveModel.thinking,
      context: effectiveModel.context,
      fast: effectiveModel.fast,
      status: hasInstruction ? "running" : "waiting",
      takeover: false,
      merged: false,
      arenaId: null,
      arenaSlot: null,
      parentSubAgentId: null,
      forkGeneration: 0,
      retryCount: 0,
      verifyPassed: null,
      verifyDurationMs: null,
      waitingOn: [],
      allowedPaths: ["**"],
      stats: { add: 0, del: 0 },
      logs: [
        {
          id: uid("l"),
          ts: nowHHMMSS(),
          tag: "acp",
          msg: `${code} (${cliName} · ${effectiveModel.modelId}) 已创建 [${isolationMode}]`,
        },
      ],
      ptyInit: `\x1b[36mPS ${branch}>\x1b[0m # ${code} (${cliName}) ready\r\n`,
      directMessages: hasInstruction
        ? [
            {
              id: uid("dm"),
              kind: "worker",
              sender: code,
              subtag: `${cliName} · ${effectiveModel.modelId}`,
              time,
              text: `${userGreeting()}我是 ${code}，已收到指令，正在推进「${taskTitle}」。`,
            },
          ]
        : [],
      files: [],
    };

    demoEchoRpc("subagent.spawn", rpcPayload);

    batch(() => {
      updateProject(proj.id, (p) => ({
        ...p,
        agents: [newAgent, ...p.agents],
        selectedAgentId: newAgent.id,
        selectedFileIdx: 0,
      }));
      if (proj.groupId) {
        botGroups.update((gs) =>
          gs.map((g) => (g.id === proj.groupId && g.collapsed ? { ...g, collapsed: false } : g)),
        );
      }
      if (diffCommitSha() !== null) {
        diffCommitSha.set(null);
      }
      activeProjectId.set(proj.id);
      talkLevel.set("agent");
      centerTab.set("chat");
    });
    return { ok: true, agentId: newAgent.id };
  }

  function pickArenaWinner(projectId: string, arenaId: string, winnerAgentId: string) {
    const proj = projects().find((p) => p.id === projectId);
    const arena = proj?.arenas.find((a) => a.id === arenaId);
    const winner = proj?.agents.find((a) => a.id === winnerAgentId);
    if (!proj || !arena || !winner) return;

    const losers = proj.agents.filter(
      (a) => a.arenaId === arenaId && a.id !== winnerAgentId && !a.discarded,
    );

    client.sendRpc("arena.pickWinner", {
      arenaId,
      winnerSubAgentId: winnerAgentId,
      autoDiscardOthers: true,
    });

    const time = nowHHMM();

    updateProject(projectId, (p) => ({
      ...p,
      selectedAgentId: winnerAgentId,
      arenas: p.arenas.map((ar) =>
        ar.id === arenaId ? { ...ar, status: "winner_merged", winnerAgentId } : ar,
      ),
      agents: p.agents.map((a) => {
        if (a.id === winnerAgentId) {
          return {
            ...a,
            merged: true,
            status: "ok",
            updatedAt: Date.now(),
            logs: [
              ...a.logs,
              {
                id: uid("l"),
                ts: nowHHMMSS(),
                tag: "ok",
                msg: `${arena.label} 胜出并合入主干；已自动 Discard ${losers.length} 个落选分支`,
              },
            ],
          };
        }
        if (a.arenaId === arenaId) {
          return { ...a, discarded: true, status: "discarded" };
        }
        return a;
      }),
      memory: {
        ...p.memory,
        version: p.memory.version + 1,
        decisions: [
          {
            id: uid("ar-win"),
            title: `${arena.label} 赛马选胜：采纳 ${winner.code} (${winner.cli}) 合并「${arena.title}」，自动清理 ${losers.length} 个落选分支`,
            by: "Founder 赛马选胜",
            time,
            fresh: true,
          },
          ...p.memory.decisions,
        ],
      },
    }));
  }

  function forkSubAgent(projectId: string, sourceAgentId: string, targetCli?: CliDriverId) {
    const proj = projects().find((p) => p.id === projectId);
    const src = proj?.agents.find((a) => a.id === sourceAgentId);
    if (!proj || !src) return;

    const cliId = targetCli ?? src.cliId;
    const prov = providerById(cliId);
    const nextGen = src.forkGeneration + 1;
    const code = `${src.code}-F${nextGen}`;
    const portNum = (proj.agents.length + 1) * 100;
    const branch = `${src.branch}-f${nextGen}`;
    const time = nowHHMM();

    const forked: SubAgent = {
      ...src,
      id: uid("ag"),
      handle: toHandle(code, "fork"),
      code,
      branch,
      port: `+${portNum}`,
      cliId,
      cli: prov.name,
      modelId: targetCli ? prov.defaultModelId : src.modelId,
      status: "running",
      merged: false,
      discarded: false,
      arenaId: null,
      arenaSlot: null,
      parentSubAgentId: src.id,
      forkGeneration: nextGen,
      retryCount: 0,
      files: src.files.map((f) => ({ ...f, comments: [] })),
      logs: [
        {
          id: uid("l"),
          ts: nowHHMMSS(),
          tag: "acp",
          msg: `Fork 自 ${src.code}（含脏改动快照）-> ${branch} (${prov.name})`,
        },
      ],
      ptyInit: `\x1b[36mPS ${branch}>\x1b[0m # Forked from ${src.code} (${src.branch}) with dirty changes\r\n`,
      directMessages: [
        {
          id: uid("dm"),
          kind: "worker",
          sender: `${code} · ${src.role}`,
          subtag: `Forked from ${src.code} · ${prov.name} · Bypass`,
          time,
          text: `已从 ${src.code} 当前代码现场（含未提交脏改动）派生平行实验分支 ${branch}。`,
        },
      ],
    };

    client.sendRpc("subagent.fork", { sourceSubAgentId: src.id, targetCliDriver: cliId });

    batch(() => {
      updateProject(proj.id, (p) => ({
        ...p,
        agents: [forked, ...p.agents],
        selectedAgentId: forked.id,
        selectedFileIdx: 0,
      }));
      talkLevel.set("agent");
      rightView.set({ kind: "diff" });
    });
  }

  function retrySubAgent(projectId: string, agentId: string) {
    const proj = projects().find((p) => p.id === projectId);
    const ag = proj?.agents.find((a) => a.id === agentId);
    if (!proj || !ag) return;

    client.sendRpc("subagent.retry", { subAgentId: agentId });

    // Optimistically mirror retry onto any active failed round card so red card flips to running immediately
    taskCards.update((prev) =>
      prev.map((c) =>
        c.subAgentId === agentId && c.status === "failed"
          ? { ...c, status: "running", livePhase: null, liveSummary: null, feedbackMd: null, updatedAt: Date.now() }
          : c,
      ),
    );

    updateProject(projectId, (p) => ({
      ...p,
      agents: p.agents.map((a) =>
        a.id === agentId
          ? {
              ...a,
              status: "running",
              merged: false,
              takeover: false,
              retryCount: a.retryCount + 1,
              logs: [
                ...a.logs,
                {
                  id: uid("l"),
                  ts: nowHHMMSS(),
                  tag: "warn",
                  msg: `Retry #${a.retryCount + 1}：已重置 ${a.branch} 至干净基线并重新执行`,
                },
              ],
            }
          : a,
      ),
    }));

    emitPtyChunk(
      `${projectId}:${agentId}`,
      `\r\n\x1b[33m[orca-retry]\x1b[0m Resetting ${ag.branch} to clean base_commit & restarting...\r\n\x1b[36mPS>\x1b[0m `,
    );
  }

  function setSubAgentBypassOrchestrator(subAgentId: string, bypassOrchestrator: boolean) {
    const next = Boolean(bypassOrchestrator);
    const targetProject = projects().find((p) => p.agents.some((a) => a.id === subAgentId));
    if (targetProject) {
      updateProject(targetProject.id, (p) => ({
        ...p,
        agents: p.agents.map((a) =>
          a.id === subAgentId ? { ...a, bypassOrchestrator: next, updatedAt: Date.now() } : a,
        ),
      }));
    }
    demoEchoRpc("subagent.setBypassOrchestrator", {
      subAgentId,
      bypassOrchestrator: next,
    });
    if (!isDemoMode && connectionState() === "connected") {
      client.sendRpc("subagent.setBypassOrchestrator", {
        subAgentId,
        bypassOrchestrator: next,
      });
    }
  }

  function toggleSubAgentBypassOrchestrator(projectId: string, agentId: string): boolean {
    const proj = projects().find((p) => p.id === projectId);
    const current = proj?.agents.find((a) => a.id === agentId);
    const nextValue = !Boolean(current?.bypassOrchestrator);
    setSubAgentBypassOrchestrator(agentId, nextValue);
    return nextValue;
  }

  async function renameSubAgent(
    subAgentId: string,
    patch: { code?: string; taskTitle?: string },
  ): Promise<{ ok: boolean; error?: string }> {
    const cleanCode = typeof patch.code === "string" ? patch.code.trim() : "";
    const cleanTaskTitle = typeof patch.taskTitle === "string" ? patch.taskTitle.trim() : "";
    const rpcPatch: Record<string, unknown> = {};
    if (cleanCode) rpcPatch.code = cleanCode;
    if (cleanTaskTitle) rpcPatch.taskTitle = cleanTaskTitle;
    if (Object.keys(rpcPatch).length === 0) {
      return { ok: false, error: "empty" };
    }

    const targetProject = projects().find((p) => p.agents.some((a) => a.id === subAgentId));
    const prevAgent = targetProject?.agents.find((a) => a.id === subAgentId);

    if (targetProject && prevAgent) {
      updateProject(targetProject.id, (p) => ({
        ...p,
        agents: p.agents.map((a) =>
          a.id === subAgentId
            ? {
                ...a,
                ...(cleanCode ? { code: cleanCode, handle: toHandle(cleanCode, "worker") } : {}),
                ...(cleanTaskTitle ? { taskTitle: cleanTaskTitle } : {}),
                updatedAt: Date.now(),
              }
            : a,
        ),
      }));
    }

    if (!isDemoMode && connectionState() === "connected") {
      try {
        const res = await client.callRpc<{ subAgent?: Record<string, unknown> }>(
          "subagent.rename",
          {
            subAgentId,
            ...rpcPatch,
          },
        );
        if (targetProject && res?.subAgent && typeof res.subAgent === "object") {
          updateProject(targetProject.id, (p) => {
            const cur = p.agents.find((a) => a.id === subAgentId);
            const mapped = mapServerSubAgent(res.subAgent!, cur ?? prevAgent);
            return {
              ...p,
              agents: p.agents.map((a) => (a.id === subAgentId ? mapped : a)),
            };
          });
        }
        return { ok: true };
      } catch (err) {
        if (targetProject && prevAgent) {
          updateProject(targetProject.id, (p) => ({
            ...p,
            agents: p.agents.map((a) => (a.id === subAgentId ? prevAgent : a)),
          }));
        }
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    return { ok: true };
  }

  function discardSubAgent(projectId: string, agentId: string) {
    const proj = projects().find((p) => p.id === projectId);
    const ag = proj?.agents.find((a) => a.id === agentId);
    if (!proj || !ag) return;

    client.sendRpc("subagent.discard", { subAgentId: agentId, deleteBranch: true });

    updateProject(projectId, (p) => {
      const nextAgents = p.agents.map((a) =>
        a.id === agentId ? { ...a, discarded: true, status: "discarded" as const } : a,
      );
      const nextVisible = nextAgents.filter((a) => !a.discarded);
      const nextSelected =
        p.selectedAgentId === agentId
          ? (nextVisible[0]?.id ?? p.selectedAgentId)
          : p.selectedAgentId;
      return {
        ...p,
        agents: nextAgents,
        selectedAgentId: nextSelected,
        selectedFileIdx: 0,
      };
    });
  }

  // =========================================================================
  // Chat, Decisions, Huddle, Memory, Diff Comments, PTY, Merge, Create Project
  // =========================================================================

  async function previewAttachment(
    att: ChatAttachment,
    source?: {
      sourceProjectId?: string;
      sourceAgentId?: string;
      gallery?: readonly ImageLightboxItem[];
    },
  ) {
    if (att.kind === "image" || isImageFilePath(att.path ?? att.name)) {
      const diskPath = att.path?.trim();
      const safePreview = sanitizeAttachmentPreviewUrl(att.previewUrl);
      const preferred = diskPath
        ? (!isEphemeralPreviewUrl(safePreview) ? safePreview : undefined)
        : att.dataUrl || safePreview;
      await openLocalImageLightbox(
        diskPath || att.name,
        att.name,
        preferred,
        source?.gallery ? { gallery: source.gallery } : undefined,
      );
      return;
    }

    if (
      att.kind === "audio" ||
      (att.mimeType ?? "").toLowerCase().startsWith("audio/") ||
      /\.(mp3|wav|m4a|ogg|flac|aac|opus|wma|aiff?)$/i.test(att.path ?? att.name ?? "")
    ) {
      if (att.path?.trim()) {
        await openLocalFilePath(att.path.trim(), "open");
      }
      return;
    }

    let text = att.textPreview;
    if (!text && att.path) {
      const read = await readLocalTextFile(att.path);
      if (read?.content) text = read.content;
    }

    const sourceMeta = {
      ...(source?.sourceProjectId ? { sourceProjectId: source.sourceProjectId } : {}),
      ...(source?.sourceAgentId ? { sourceAgentId: source.sourceAgentId } : {}),
    };

    if (att.kind === "markdown") {
      batch(() => {
        rightView.set({
          kind: "md",
          path: att.path ?? att.name,
          name: att.name,
          markdown: text ?? `# ${att.name}\n\n> Attached Markdown file (${att.mimeType})`,
          ...sourceMeta,
        });
        rightPaneOpen.set(true);
      });
      return;
    }

    batch(() => {
      rightView.set({
        kind: "code",
        path: att.path ?? att.name,
        name: att.name,
        language: languageFromPath(att.name),
        content: text ?? `// Attached file: ${att.name} (${att.mimeType})\n`,
        ...sourceMeta,
      });
      rightPaneOpen.set(true);
    });
  }

  function sendChatMessage(
    rawText: string,
    attachments?: ChatAttachment[],
    explicitMentions?: string[],
    overrideDeliveryMode?: ChatDeliveryMode,
    options?: { directToSubAgent?: boolean; sidechatContext?: PluginSidechatContext },
  ) {
    const text = rawText.trim();
    const safeAttachments = attachments && attachments.length > 0 ? attachments : undefined;
    const sidechatContext = options?.sidechatContext;
    if (!text && !safeAttachments) return;
    const deliveryMode: ChatDeliveryMode =
      overrideDeliveryMode ?? settings().defaultBusySendMode ?? "queue";

    const mergedMentions = Array.from(
      new Set([
        ...extractMentionsFromText(text),
        ...(explicitMentions ?? []).map((m) => m.replace(/^@/, "").toLowerCase()),
      ]),
    );
    const safeMentions = mergedMentions.length > 0 ? mergedMentions : undefined;

    const level = talkLevel();
    const proj = activeProject();
    const agent = activeAgent();
    const sentAt = Date.now();
    const time = formatTsHHMM(sentAt);
    const attNames = safeAttachments?.map((a) => a.name).join("、") ?? "";
    const attSummary = safeAttachments
      ? `（附带 ${safeAttachments.length} 个附件：${attNames}）`
      : "";
    const displayText = text || `[已发送 ${safeAttachments?.length ?? 0} 个附件]`;
    const rpcAttachments = buildRpcAttachments(safeAttachments);

    const prepareRealModeRpcAttachments = async (atts?: ChatAttachment[]) => {
      if (!atts || atts.length === 0) return undefined;
      const needsUpload =
        typeof client.uploadAttachment === "function" &&
        atts.some((a) => Boolean(a.dataUrl) && !a.path);
      if (!needsUpload) {
        releaseInlineAttachmentCopies(atts);
        return buildRpcAttachments(atts);
      }
      const uploaded = await Promise.all(
        atts.map(async (att) => {
          if (!att.dataUrl || att.path) return att;
          try {
            return await client.uploadAttachment!(att);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (/exceeds\s+\d+\s*MiB|ATTACHMENT_TOO_LARGE/i.test(msg)) {
              throw err;
            }
            // Transient upload error: fall back to inline payload (guarded by WS payload limit).
            return att;
          }
        }),
      );
      releaseInlineAttachmentCopies(uploaded);
      return buildRpcAttachments(uploaded);
    };

    // Two-layer architecture: when staying in a Worker (sub-agent) window, default sends route
    // safely to ANNA global orchestrator (`channel: "anna"` + `projectId`). Only explicit
    // `directToSubAgent: true` sends straight to `channel: "sub_agent"`.
    const routeWorkerToAnna = level === "agent" && !options?.directToSubAgent && Boolean(proj.id);
    if (routeWorkerToAnna) {
      const receiptId = uid("wroute");
      const annaStreamKey = "anna";
      const annaQueueKey = "anna:global";
      const params: Record<string, unknown> = {
        channel: "anna",
        projectId: proj.id,
        text: displayText,
        ...(rpcAttachments ? { attachments: rpcAttachments } : {}),
        ...(safeMentions ? { mentions: safeMentions } : {}),
        ...(sidechatContext ? { sidechatContext } : {}),
        deliveryMode,
      };
      workerRouteReceipt.set({
        id: receiptId,
        projectId: proj.id,
        projectName: proj.name,
        workerCode: agent.code || "WORKER",
        status: "sent",
        at: Date.now(),
      });
      const markFailed = () =>
        workerRouteReceipt.update((r) => (r && r.id === receiptId ? { ...r, status: "failed" } : r));

      if (isDemoMode) {
        client.sendRpc("chat.send", params);
        demoEchoRpc("chat.send", params);
        if (isConversationStreaming(annaStreamKey)) {
          updateQueueLocally(annaQueueKey, (items) => [
            ...items,
            {
              id: uid("opt-queue"),
              conversationKey: annaQueueKey,
              channel: "anna",
              projectId: proj.id,
              subAgentId: null,
              text: displayText,
              ...(safeAttachments ? { attachments: safeAttachments } : {}),
              mode: deliveryMode,
              routedFrom: null,
              createdAt: Date.now(),
            },
          ]);
        } else {
          globalState.update((g) => ({
            ...g,
            messages: [
              ...g.messages,
              {
                id: uid("gm"),
                kind: "human",
                sender: "YOU",
                subtag: userSubLabel(),
                time,
                text: displayText,
                projectId: proj.id,
                projectName: proj.name,
                attachments: safeAttachments,
                createdAt: sentAt,
              },
            ],
          }));
        }
        return;
      }

      if (connectionState() !== "connected") {
        markFailed();
        return;
      }
      const annaMidTurn = isConversationStreaming(annaStreamKey);
      if (!annaMidTurn) {
        globalState.update((g) => ({
          ...g,
          messages: [
            ...g.messages,
            {
              id: uid("opt-human"),
              kind: "human",
              sender: "YOU",
              subtag: userSubLabel(),
              time,
              text: displayText,
              projectId: proj.id,
              projectName: proj.name,
              attachments: safeAttachments,
              createdAt: sentAt,
            },
          ],
        }));
        setConvStreaming(annaStreamKey, {
          isStreaming: true,
          text: "",
          sender: "ANNA",
          turnId: "",
          optimisticStartedAt: Date.now(),
        });
      }
      const dispatchRoutedSend = async () => {
        const prepared = await prepareRealModeRpcAttachments(safeAttachments);
        const sendParams: Record<string, unknown> = {
          channel: "anna",
          projectId: proj.id,
          text: displayText,
          ...(prepared ? { attachments: prepared } : {}),
          ...(safeMentions ? { mentions: safeMentions } : {}),
          ...(sidechatContext ? { sidechatContext } : {}),
          deliveryMode,
        };
        await client.callRpc("chat.send", sendParams);
      };
      void dispatchRoutedSend().catch(() => {
        markFailed();
        if (!annaMidTurn) {
          clearConvStreaming(annaStreamKey);
        }
      });
      return;
    }

    clearWorkerRouteReceipt();

    if (!isDemoMode) {
      // REAL MODE: Strictly dispatch to live annad RPC — NEVER fabricate fake local replies!
      const isOnline = connectionState() === "connected";

      const optHuman: ChatMessage = {
        id: uid("opt-human"),
        kind: "human",
        sender: "YOU",
        subtag: level === "global" ? userSubLabel() : "Direct Override",
        time,
        text: displayText,
        attachments: safeAttachments,
        createdAt: sentAt,
      };
      const pushRealChannelMsg = (msg: ChatMessage) => {
        if (level === "global") {
          globalState.update((cur) => ({ ...cur, messages: [...cur.messages, msg] }));
        } else {
          updateProject(proj.id, (p) => ({
            ...p,
            agents: p.agents.map((a) =>
              a.id === agent.id
                ? { ...a, directMessages: [...a.directMessages, msg] }
                : a,
            ),
          }));
        }
      };

      // A turn is running in this conversation: the message waits in the daemon's queue and its
      // history row is created only when it actually runs (`chat.message`), so no optimistic human
      // echo and the live streaming reply is left alone; a placeholder queue item shows at once
      // and is reconciled by the RPC result / `chat.queueUpdated`.
      const queueKey = activeQueueKey();
      const targetStreamKey = level === "global" ? "anna" : `subagent:${agent.id}`;
      const midTurn =
        queueKey !== null &&
        (isConversationStreaming(targetStreamKey) || activeChatRunningTurn() !== null);
      const optQueueId = midTurn && isOnline ? uid("opt-queue") : "";

      if (optQueueId && queueKey) {
        const optSteerMode = resolveSteerModeForConversation(queueKey);
        const optDeferredPriority =
          deliveryMode === "steer" && optSteerMode.mode === "priority_next";
        const optItem: ChatQueueItem = {
          id: optQueueId,
          conversationKey: queueKey,
          channel: level === "global" ? "anna" : "sub_agent",
          projectId: level !== "global" && proj.id ? proj.id : null,
          subAgentId: level === "agent" && agent.id ? agent.id : null,
          text: displayText,
          ...(safeAttachments ? { attachments: safeAttachments } : {}),
          mode: optDeferredPriority ? "queue" : deliveryMode,
          ...(optDeferredPriority ? { prioritized: true } : {}),
          routedFrom: null,
          createdAt: Date.now(),
        };
        updateQueueLocally(queueKey, (items) => {
          if (deliveryMode === "steer" && !optDeferredPriority) {
            const steers = items.filter((it) => it.mode === "steer");
            const queued = items.filter((it) => it.mode !== "steer");
            return [...steers, optItem, ...queued];
          }
          if (optDeferredPriority) {
            const steers = items.filter((it) => it.mode === "steer");
            const prioritized = items.filter((it) => it.mode !== "steer" && it.prioritized === true);
            const plain = items.filter((it) => it.mode !== "steer" && it.prioritized !== true);
            return [...steers, ...prioritized, optItem, ...plain];
          }
          return [...items, optItem];
        });
      } else {
        pushRealChannelMsg(optHuman);
      }

      if (!isOnline) {
        const offlineAt = Math.max(Date.now(), sentAt);
        pushRealChannelMsg({
          id: uid("sys-offline"),
          kind: "system",
          sender: "SYSTEM",
          subtag: "离线",
          time: formatTsHHMM(offlineAt),
          text: "未连接到本地 annad 守护进程，无法调用真实 CLI。请确认 annad 正在运行并重连。",
          createdAt: offlineAt,
        });
        return;
      }

      if (!optQueueId) {
        setConvStreaming(targetStreamKey, {
          isStreaming: true,
          text: "",
          sender: level === "global" ? "ANNA" : `${agent.code} · ${agent.role}`,
          turnId: "",
          optimisticStartedAt: Date.now(),
        });
      }

      const channel = level === "global" ? "anna" : "sub_agent";

      const dropOptQueueItem = () => {
        if (optQueueId && queueKey) {
          updateQueueLocally(queueKey, (items) => items.filter((it) => it.id !== optQueueId));
        }
      };

      const dispatchRealSend = async () => {
        const prepared = await prepareRealModeRpcAttachments(safeAttachments);
        return await client.callRpc<{
          message?: unknown;
          turnId?: string | null;
          queued?: unknown;
          deferredToQueue?: boolean;
          deferReason?: ChatQueueDeferReason;
        }>("chat.send", {
          channel,
          ...(level !== "global" && proj.id ? { projectId: proj.id } : {}),
          ...(level === "agent" && agent.id ? { subAgentId: agent.id } : {}),
          text: displayText,
          ...(prepared ? { attachments: prepared } : {}),
          ...(safeMentions ? { mentions: safeMentions } : {}),
          ...(sidechatContext ? { sidechatContext } : {}),
          deliveryMode,
        });
      };

      void dispatchRealSend()
        .then((res) => {
          if (res?.deferredToQueue && queueKey) {
            showQueueActionNotice(queueKey, res.deferReason ?? "replying");
          }
          if (!optQueueId) {
            const resTurnId = typeof res?.turnId === "string" ? res.turnId : "";
            const resQueued = parseQueueItem(res?.queued);
            const cur = streamingByConv()[targetStreamKey];
            if (resQueued && queueKey) {
              // Daemon queued this message instead of running it immediately: remove our
              // optimistic human bubble so the message does not appear both above and in QueueStrip.
              if (level === "global") {
                globalState.update((g) => ({
                  ...g,
                  messages: g.messages.filter((msg) => msg.id !== optHuman.id),
                }));
              } else {
                updateProject(proj.id, (p) => ({
                  ...p,
                  agents: p.agents.map((a) =>
                    a.id === agent.id
                      ? { ...a, directMessages: a.directMessages.filter((msg) => msg.id !== optHuman.id) }
                      : a,
                  ),
                }));
              }
              updateQueueLocally(queueKey, (items) =>
                items.some((it) => it.id === resQueued.id) ? items : [...items, resQueued],
              );
              // Daemon queued this message instead of starting a new turn on our optimistic slot:
              // drop the unbound optimistic streaming flag if no live turn exists.
              if (cur && !cur.turnId && !cur.text) {
                const hasLive = auditStats().runningTurns.some(
                  (t) =>
                    resolveScopeConversationKey(t.scope) === targetStreamKey &&
                    isAgentTurnActivelyRunning(t) &&
                    !countedTurnEnds.has(t.turnId),
                );
                if (!hasLive) clearConvStreaming(targetStreamKey);
              }
              return;
            }
            if (resTurnId) {
              const summary = auditTurnSummaries()[resTurnId];
              if (countedTurnEnds.has(resTurnId) || (summary && !isAgentTurnActivelyRunning(summary))) {
                if (cur && (!cur.turnId || cur.turnId === resTurnId)) {
                  clearConvStreaming(targetStreamKey);
                }
              } else if (cur && cur.isStreaming && !cur.turnId) {
                updateConvStreaming(targetStreamKey, (prev) =>
                  prev.turnId ? prev : { ...prev, turnId: resTurnId },
                );
              }
            } else if (cur && !cur.turnId && !cur.text) {
              const hasLive = auditStats().runningTurns.some(
                (t) =>
                  resolveScopeConversationKey(t.scope) === targetStreamKey &&
                  isAgentTurnActivelyRunning(t) &&
                  !countedTurnEnds.has(t.turnId),
              );
              if (!hasLive) clearConvStreaming(targetStreamKey);
            }
            return;
          }
          if (!queueKey) return;
          const queued = parseQueueItem(res?.queued);
          // Cancelled / steered while its placeholder was still waiting for this result.
          const pendingAction = pendingOptQueueActions.get(optQueueId);
          pendingOptQueueActions.delete(optQueueId);
          if (queued && pendingAction === "cancel") {
            updateQueueLocally(queueKey, (items) => items.filter((it) => it.id !== optQueueId));
            cancelQueueItem(queued.id);
            return;
          }
          updateQueueLocally(queueKey, (items) => {
            const rest = items.filter((it) => it.id !== optQueueId);
            // Queued: the real item replaces the placeholder (unless `chat.queueUpdated` already
            // delivered it). Ran at once (the turn had just ended): the history row arrives as
            // `chat.message`.
            if (!queued || rest.some((it) => it.id === queued.id)) return rest;
            return [...rest, queued];
          });
          if (queued && pendingAction === "promote") promoteQueueItem(queued.id);
        })
        .catch((err) => {
          dropOptQueueItem();
          if (!optQueueId) {
            clearConvStreaming(targetStreamKey);
          }
          const errMsg = formatWsSendError(err, locale());
          const errAt = Math.max(Date.now(), sentAt);
          pushRealChannelMsg({
            id: uid("sys-err"),
            kind: "system",
            sender: "SYSTEM",
            subtag: "RPC Error",
            time: formatTsHHMM(errAt),
            text: `发送失败：${errMsg}`,
            createdAt: errAt,
          });
        });
      return;
    }

    {
      const demoParams: Record<string, unknown> = {
        channel: level === "global" ? "anna" : "sub_agent",
        ...(level !== "global" && proj.id ? { projectId: proj.id } : {}),
        subAgentId: level === "agent" ? agent.id : undefined,
        text: displayText,
        attachments: rpcAttachments,
        mentions: safeMentions,
        ...(sidechatContext ? { sidechatContext } : {}),
        deliveryMode,
      };
      client.sendRpc("chat.send", demoParams);
      demoEchoRpc("chat.send", demoParams);
      // Demo, mid-turn: the message waits in a (local) queue instead of a fabricated reply.
      const demoQueueKey = activeQueueKey();
      if (demoQueueKey && (isStreaming() || activeChatRunningTurn() !== null)) {
        updateQueueLocally(demoQueueKey, (items) => [
          ...items,
          {
            id: uid("opt-queue"),
            conversationKey: demoQueueKey,
            channel: String(demoParams.channel),
            projectId: level !== "global" && proj.id ? proj.id : null,
            subAgentId: level === "agent" && agent.id ? agent.id : null,
            text: displayText,
            ...(safeAttachments ? { attachments: safeAttachments } : {}),
            mode: deliveryMode,
            routedFrom: null,
            createdAt: Date.now(),
          },
        ]);
        return;
      }
    }

    if (level === "global") {
      const g = globalState();
      const userMsg: ChatMessage = {
        id: uid("gm"),
        kind: "human",
        sender: "YOU",
        subtag: userSubLabel(),
        time,
        text: displayText,
        attachments: safeAttachments,
        createdAt: sentAt,
      };
      const pending = allPendingDecisions().length;
      const replyMsg: ChatMessage = {
        id: uid("gm-r"),
        kind: "anna",
        sender: "ANNA",
        subtag: "",
        cliId: g.cliId,
        modelId: g.modelId,
        thinking: g.thinking,
        time,
        text: `已收到全局指令：「${displayText}」${attSummary}。将直接统筹 ${activeProjects().length} 个项目的 Worker 执行；当前全盘共有 ${pending} 项架构决策待拍板。`,
        createdAt: sentAt,
      };
      globalState.update((cur) => ({ ...cur, messages: [...cur.messages, userMsg, replyMsg] }));
      return;
    }

    const userMsg: ChatMessage = {
      id: uid("dm"),
      kind: "human",
      sender: "YOU",
      subtag: "Direct Override",
      time,
      text: displayText,
      attachments: safeAttachments,
      createdAt: sentAt,
    };
    const replyMsg: ChatMessage = {
      id: uid("dm-r"),
      kind: "worker",
      sender: `${agent.code} · ${agent.role}`,
      subtag: "",
      cliId: agent.cliId,
      modelId: agent.modelId,
      thinking: agent.thinking,
      time,
      text: `收到${userRef()}的直连指令：「${displayText}」${attSummary}。我已在独立目录 ${agent.branch} 更新实现并自动重跑校验。`,
      createdAt: sentAt,
    };
    const logEntry = {
      id: uid("log"),
      ts: nowHHMMSS(),
      tag: "user" as const,
      msg: `${settings().userName || "用户"}直连指令 -> ${displayText}${attSummary}`,
    };
    updateProject(proj.id, (p) => ({
      ...p,
      costSpent: Number((p.costSpent + 0.01).toFixed(2)),
      agents: p.agents.map((a) =>
        a.id === agent.id
          ? {
              ...a,
              status: a.status === "queued" ? "running" : a.status,
              directMessages: [...a.directMessages, userMsg, replyMsg],
              logs: [...a.logs, logEntry],
            }
          : a,
      ),
    }));
    emitPtyChunk(
      `${proj.id}:${agent.id}`,
      `\r\n\x1b[36m[direct]\x1b[0m ${text}\r\n\x1b[32m[agent]\x1b[0m Applying update in ${agent.branch}...\r\n`,
    );
  }

  function resolveDecision(projectId: string, cardId: string, optionId: string) {
    const params = {
      decisionId: cardId,
      optionId,
      resolvedFromChannel: talkLevel() === "global" ? "anna" : "sub_agent",
    };

    if (!isDemoMode) {
      // Real app: the daemon decides. The card flips on the `decision.resolved` event it broadcasts
      // (sub-agent status / memory follow as their own events); the RPC's card covers an
      // `already_resolved` answer that broadcasts nothing. Nothing is changed optimistically.
      void client
        .callRpc<{ status?: string; card?: unknown }>("decision.resolve", params)
        .then((res) => {
          if (res?.card && typeof res.card === "object") upsertDecisionCard(res.card);
        })
        .catch(() => {});
      return;
    }

    client.sendRpc("decision.resolve", params);
    demoEchoRpc("decision.resolve", params);

    const proj = projects().find((p) => p.id === projectId);
    if (!proj) return;
    const msg = proj.messages.find((m) => m.kind === "decision" && m.card?.id === cardId);
    if (!msg?.card || msg.card.status === "resolved") return;

    const option = msg.card.options.find((o) => o.id === optionId);
    if (!option) return;

    const time = nowHHMM();
    const targetAgentId = msg.card.agentId;

    updateProject(projectId, (p) => {
      const nextMessages = p.messages.map((m) => {
        if (m.kind === "decision" && m.card?.id === cardId) {
          return {
            ...m,
            card: {
              ...m.card,
              status: "resolved" as const,
              chosenId: optionId,
              resolvedAt: time,
            },
          };
        }
        return m;
      });

      const stillHasPendingForAgent = nextMessages.some(
        (m) => m.kind === "decision" && m.card?.agentId === targetAgentId && m.card.status === "pending",
      );

      const nextAgents = p.agents.map((a) => {
        if (a.id !== targetAgentId) return a;
        return {
          ...a,
          status: stillHasPendingForAgent ? ("waiting" as const) : ("running" as const),
          logs: [
            ...a.logs,
            {
              id: uid("log"),
              ts: nowHHMMSS(),
              tag: "ok" as const,
              msg: `架构决策 #${cardId} 已拍板：「${option.label}」，已写入项目记忆并解除挂起`,
            },
          ],
        };
      });

      return {
        ...p,
        messages: nextMessages,
        agents: nextAgents,
        memory: {
          ...p.memory,
          version: p.memory.version + 1,
          decisions: [
            {
              id: uid("mem-d"),
              title: `[#${cardId}] ${option.label}`,
              by: "Founder 一键拍板",
              time,
              fresh: true,
            },
            ...p.memory.decisions,
          ],
        },
      };
    });

    emitPtyChunk(
      `${projectId}:${targetAgentId}`,
      `\r\n\x1b[32m[decision #${cardId}]\x1b[0m Approved: ${option.label}\r\n\x1b[36mPS>\x1b[0m `,
    );
  }

  function mapGlobalMemoryItem(raw: Record<string, unknown>): MemoryEntryItem | null {
    const content = String(raw.content ?? "").trim();
    if (!content) return null;
    const rawCat = String(raw.category ?? "preference");
    const category: MemoryEntryItem["category"] =
      rawCat === "redline" || rawCat === "fact" ? rawCat : "preference";
    return {
      id: String(raw.id ?? uid("gmem")),
      category,
      content,
      by: typeof raw.source === "string" ? raw.source : undefined,
      time: typeof raw.createdAt === "number" ? formatTsHHMM(raw.createdAt) : undefined,
      versionAdded: typeof raw.versionAdded === "number" ? raw.versionAdded : undefined,
    };
  }

  function mapProjectMemoryItem(raw: Record<string, unknown>): MemoryEntryItem | null {
    const content = String(raw.content ?? "").trim();
    const title = typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : undefined;
    if (!content && !title) return null;
    const rawCat = String(raw.category ?? "preference");
    const category: MemoryEntryItem["category"] =
      rawCat === "redline" || rawCat === "verified_fact" || rawCat === "decision"
        ? rawCat
        : "preference";
    return {
      id: String(raw.id ?? uid("pmem")),
      category,
      title,
      content: content || title || "",
      by: typeof raw.decidedBy === "string" ? raw.decidedBy : undefined,
      time: typeof raw.createdAt === "number" ? formatTsHHMM(raw.createdAt) : undefined,
      versionAdded: typeof raw.versionAdded === "number" ? raw.versionAdded : undefined,
    };
  }

  async function loadGlobalMemory(): Promise<void> {
    if (isDemoMode || connectionState() !== "connected") return;
    try {
      const res = await client.callRpc<{
        version?: number;
        items?: Array<Record<string, unknown>>;
        recentProjectDecisions?: Array<Record<string, unknown>>;
      }>("memory.getGlobal", {});
      if (!res) return;
      const items = Array.isArray(res.items)
        ? res.items
            .map((it) => mapGlobalMemoryItem(it))
            .filter((it): it is MemoryEntryItem => it !== null)
        : [];
      const recentDecisions: MemoryDecisionRecord[] = Array.isArray(res.recentProjectDecisions)
        ? res.recentProjectDecisions
            .map((raw) => {
              const title = typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : "";
              const content = String(raw.content ?? "").trim();
              const label = title && content && title !== content ? `${title}：${content}` : title || content;
              if (!label) return null;
              return {
                id: String(raw.id ?? uid("gdec")),
                title: label,
                by: typeof raw.decidedBy === "string" && raw.decidedBy ? raw.decidedBy : "ANNA",
                time: typeof raw.createdAt === "number" ? formatTsHHMM(raw.createdAt) : "—",
              } satisfies MemoryDecisionRecord;
            })
            .filter((d): d is MemoryDecisionRecord => d !== null)
        : [];
      globalState.update((g) => ({
        ...g,
        memoryVersion: typeof res.version === "number" ? res.version : g.memoryVersion,
        memoryItems: items,
        preferences: items
          .filter((it) => it.category === "preference" || it.category === "redline")
          .map((it) => it.content),
        recentDecisions,
        memoryLoaded: true,
      }));
    } catch {
      // keep existing state when offline
    }
  }

  async function loadProjectMemory(projectId: string): Promise<void> {
    if (!projectId || isDemoMode || connectionState() !== "connected") return;
    try {
      const res = await client.callRpc<{
        projectId?: string;
        version?: number;
        estimatedTokens?: number;
        activePlan?: ExecutionPlanDTO | null;
        planSteps?: PlanStepDTO[];
        preferences?: Array<Record<string, unknown>>;
        redlines?: Array<Record<string, unknown>>;
        decisions?: Array<Record<string, unknown>>;
        verifiedFacts?: Array<Record<string, unknown>>;
      }>("memory.getProject", { projectId });
      if (!res) return;
      if (res.activePlan && res.activePlan.status === "active") {
        projectPlans.update((map) => ({
          ...map,
          [projectId]: {
            plan: res.activePlan!,
            steps: Array.isArray(res.planSteps) ? res.planSteps : [],
          },
        }));
      } else if (res.activePlan === null) {
        projectPlans.update((map) => {
          if (!map[projectId]) return map;
          const copy = { ...map };
          delete copy[projectId];
          return copy;
        });
      }
      const redlineItems = Array.isArray(res.redlines)
        ? res.redlines
            .map((r) => mapProjectMemoryItem({ ...r, category: "redline" }))
            .filter((it): it is MemoryEntryItem => it !== null)
        : [];
      const prefOnlyItems = Array.isArray(res.preferences)
        ? res.preferences
            .map((r) => mapProjectMemoryItem({ ...r, category: "preference" }))
            .filter((it): it is MemoryEntryItem => it !== null)
        : [];
      const preferenceItems = [...redlineItems, ...prefOnlyItems];
      const factItems = Array.isArray(res.verifiedFacts)
        ? res.verifiedFacts
            .map((r) => mapProjectMemoryItem({ ...r, category: "verified_fact" }))
            .filter((it): it is MemoryEntryItem => it !== null)
        : [];
      const decisions: MemoryDecisionRecord[] = Array.isArray(res.decisions)
        ? res.decisions
            .map((r) => {
              const title = typeof r.title === "string" && r.title.trim() ? r.title.trim() : "";
              const content = String(r.content ?? "").trim();
              const label = title && content && title !== content ? `${title}：${content}` : title || content;
              if (!label) return null;
              return {
                id: String(r.id ?? uid("pdec")),
                title: label,
                by: typeof r.decidedBy === "string" && r.decidedBy ? r.decidedBy : "ANNA",
                time: typeof r.createdAt === "number" ? formatTsHHMM(r.createdAt) : "—",
              } satisfies MemoryDecisionRecord;
            })
            .filter((d): d is MemoryDecisionRecord => d !== null)
        : [];
      const estTokens = typeof res.estimatedTokens === "number" ? res.estimatedTokens : 0;
      const contextSize =
        estTokens >= 1000
          ? `${(estTokens / 1000).toFixed(1)}k`
          : String(Math.max(0, Math.round(estTokens)));
      updateProject(projectId, (p) => ({
        ...p,
        memory: {
          version: typeof res.version === "number" ? res.version : p.memory.version,
          contextSize,
          preferences: preferenceItems.map((it) => it.content),
          preferenceItems,
          verifiedFacts: factItems.map((it) => it.content),
          factItems,
          decisions,
          loaded: true,
        },
      }));
    } catch {
      // keep existing state when offline
    }
  }

  async function loadActiveMemory(): Promise<void> {
    if (talkLevel() === "global") {
      await loadGlobalMemory();
    } else {
      const proj = activeProject();
      if (proj.id) await loadProjectMemory(proj.id);
    }
  }

  function addGlobalMemoryItem(
    category: "preference" | "redline" | "fact",
    contentRaw: string,
  ) {
    const content = contentRaw.trim();
    if (!content) return;
    const optimisticId = uid("gmem");
    const optimistic: MemoryEntryItem = {
      id: optimisticId,
      category,
      content,
      by: "user",
      time: formatTsHHMM(Date.now()),
    };
    globalState.update((g) => {
      const items = [optimistic, ...(g.memoryItems ?? [])];
      return {
        ...g,
        memoryVersion: g.memoryVersion + 1,
        memoryItems: items,
        preferences: items
          .filter((it) => it.category === "preference" || it.category === "redline")
          .map((it) => it.content),
      };
    });
    if (!isDemoMode && connectionState() === "connected") {
      void client
        .callRpc<{ version?: number; item?: Record<string, unknown> }>("memory.addGlobal", {
          category,
          content,
        })
        .then((res) => {
          const saved = res?.item ? mapGlobalMemoryItem(res.item) : null;
          if (!saved) return;
          globalState.update((g) => {
            const items = [
              saved,
              ...(g.memoryItems ?? []).filter((it) => it.id !== optimisticId && it.id !== saved.id),
            ];
            return {
              ...g,
              memoryVersion: typeof res.version === "number" ? res.version : g.memoryVersion,
              memoryItems: items,
              preferences: items
                .filter((it) => it.category === "preference" || it.category === "redline")
                .map((it) => it.content),
            };
          });
        })
        .catch(() => {});
    }
  }

  function deleteGlobalMemoryItem(id: string) {
    if (!id) return;
    globalState.update((g) => {
      const items = (g.memoryItems ?? []).filter((it) => it.id !== id);
      return {
        ...g,
        memoryItems: items,
        preferences: items
          .filter((it) => it.category === "preference" || it.category === "redline")
          .map((it) => it.content),
      };
    });
    if (!isDemoMode && connectionState() === "connected") {
      client.sendRpc("memory.deleteGlobal", { id });
    }
  }

  function addProjectMemoryItem(
    projectId: string,
    category: "preference" | "redline" | "verified_fact",
    contentRaw: string,
  ) {
    const content = contentRaw.trim();
    if (!content || !projectId) return;
    const optimisticId = uid("pmem");
    const optimistic: MemoryEntryItem = {
      id: optimisticId,
      category,
      content,
      by: "user",
      time: formatTsHHMM(Date.now()),
    };
    updateProject(projectId, (p) => {
      const basePrefItems: MemoryEntryItem[] =
        p.memory.preferenceItems ??
        p.memory.preferences.map((text, idx) => ({
          id: `legacy-pref-${idx}`,
          category: "preference",
          content: text,
        }));
      const baseFactItems: MemoryEntryItem[] =
        p.memory.factItems ??
        p.memory.verifiedFacts.map((text, idx) => ({
          id: `legacy-fact-${idx}`,
          category: "verified_fact",
          content: text,
        }));
      const nextPrefItems =
        category === "verified_fact" ? basePrefItems : [optimistic, ...basePrefItems];
      const nextFactItems =
        category === "verified_fact" ? [optimistic, ...baseFactItems] : baseFactItems;
      return {
        ...p,
        memory: {
          ...p.memory,
          version: p.memory.version + 1,
          preferenceItems: nextPrefItems,
          preferences: nextPrefItems.map((it) => it.content),
          factItems: nextFactItems,
          verifiedFacts: nextFactItems.map((it) => it.content),
        },
      };
    });
    if (!isDemoMode && connectionState() === "connected") {
      void client
        .callRpc<{ version?: number; item?: Record<string, unknown> }>("memory.addProject", {
          projectId,
          category,
          content,
        })
        .then((res) => {
          const saved = res?.item ? mapProjectMemoryItem(res.item) : null;
          if (!saved) return;
          updateProject(projectId, (p) => {
            const prefItems =
              saved.category === "verified_fact"
                ? (p.memory.preferenceItems ?? [])
                : [
                    saved,
                    ...(p.memory.preferenceItems ?? []).filter(
                      (it) => it.id !== optimisticId && it.id !== saved.id,
                    ),
                  ];
            const factItems =
              saved.category === "verified_fact"
                ? [
                    saved,
                    ...(p.memory.factItems ?? []).filter(
                      (it) => it.id !== optimisticId && it.id !== saved.id,
                    ),
                  ]
                : (p.memory.factItems ?? []);
            return {
              ...p,
              memory: {
                ...p.memory,
                version: typeof res.version === "number" ? res.version : p.memory.version,
                preferenceItems: prefItems,
                preferences: prefItems.map((it) => it.content),
                factItems,
                verifiedFacts: factItems.map((it) => it.content),
              },
            };
          });
        })
        .catch(() => {});
    } else {
      client.sendRpc("memory.addProject", { projectId, category, content });
    }
  }

  function deleteProjectMemoryItem(projectId: string, id: string) {
    if (!projectId || !id) return;
    updateProject(projectId, (p) => {
      const basePrefItems: MemoryEntryItem[] =
        p.memory.preferenceItems ??
        p.memory.preferences.map((text, idx) => ({
          id: `legacy-pref-${idx}`,
          category: "preference",
          content: text,
        }));
      const baseFactItems: MemoryEntryItem[] =
        p.memory.factItems ??
        p.memory.verifiedFacts.map((text, idx) => ({
          id: `legacy-fact-${idx}`,
          category: "verified_fact",
          content: text,
        }));
      const nextPrefItems = basePrefItems.filter((it) => it.id !== id);
      const nextFactItems = baseFactItems.filter((it) => it.id !== id);
      const nextDecisions = p.memory.decisions.filter((d) => d.id !== id);
      return {
        ...p,
        memory: {
          ...p.memory,
          preferenceItems: nextPrefItems,
          preferences: nextPrefItems.map((it) => it.content),
          factItems: nextFactItems,
          verifiedFacts: nextFactItems.map((it) => it.content),
          decisions: nextDecisions,
        },
      };
    });
    if (!isDemoMode && connectionState() === "connected" && !id.startsWith("legacy-")) {
      client.sendRpc("memory.deleteProject", { projectId, id });
    }
  }

  function extractLocalShingles(text: string): Set<string> {
    const out = new Set<string>();
    const cleaned = text.trim().toLowerCase();
    if (!cleaned) return out;
    for (const m of cleaned.matchAll(/[a-z0-9_]{2,}/g)) {
      out.add(m[0]);
    }
    for (const m of cleaned.matchAll(/[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]+/g)) {
      const chars = Array.from(m[0]);
      if (chars.length === 1) {
        out.add(chars[0]!);
      } else {
        for (let i = 0; i + 1 < chars.length; i++) {
          out.add(chars[i]! + chars[i + 1]!);
        }
      }
    }
    return out;
  }

  function localJaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
    if (a.size === 0 || b.size === 0) return 0;
    let inter = 0;
    const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
    for (const tok of smaller) {
      if (larger.has(tok)) inter += 1;
    }
    const union = a.size + b.size - inter;
    return union === 0 ? 0 : inter / union;
  }

  async function loadMemoryV2(opts?: { force?: boolean }): Promise<void> {
    if (isDemoMode) {
      if (!untracked(memoryV2Loaded)) {
        memoryV2Nodes.set(getDemoFixtures()?.createInitialDemoMemoryV2Nodes?.() ?? []);
        memoryV2Loaded.set(true);
      }
      return;
    }
    if (connectionState() !== "connected") return;
    if (!opts?.force && untracked(memoryV2Loaded) && Date.now() - lastMemoryV2FetchAt < 15_000) {
      return;
    }
    memoryV2Loading.set(true);
    try {
      const res = await client.callRpc<{
        nodes?: MemoryNodeDTO[];
        v2Enabled?: boolean;
      }>("memory.v2List", { limit: 200 });
      if (res && Array.isArray(res.nodes)) {
        memoryV2Nodes.set(res.nodes);
        memoryV2Loaded.set(true);
        lastMemoryV2FetchAt = Date.now();
      }
    } catch {
      // keep existing nodes when offline
    } finally {
      memoryV2Loading.set(false);
    }
  }

  async function recallMemoryV2(
    queryRaw: string,
    opts?: { scope?: string; layer?: MemoryLayer; domain?: MemoryDomain; topK?: number },
  ): Promise<MemoryRecallHitDTO[]> {
    const query = queryRaw.trim();
    if (!query) return [];
    if (!isDemoMode && connectionState() === "connected") {
      try {
        const res = await client.callRpc<{ hits?: MemoryRecallHitDTO[] }>("memory.v2Recall", {
          query,
          ...(opts?.scope ? { scope: opts.scope } : {}),
          ...(opts?.layer ? { layer: opts.layer } : {}),
          ...(opts?.domain ? { domain: opts.domain } : {}),
          topK: opts?.topK ?? 12,
        });
        return Array.isArray(res?.hits) ? res.hits : [];
      } catch {
        // fall back to local match
      }
    }
    const matched = untracked(memoryV2Nodes)
      .filter((n) => n.isActive && !n.supersededBy)
      .filter((n) => (!opts?.layer || n.layer === opts.layer) && (!opts?.domain || n.domain === opts.domain))
      .filter((n) => matchesMemorySearchQuery(n, query))
      .slice(0, opts?.topK ?? 12);
    return matched.map((node, idx) => ({
      node,
      score: Number((1 / (idx + 1)).toFixed(4)),
      snippet: node.content.slice(0, 180),
      matchSource: "fallback" as const,
    }));
  }

  async function storeMemoryV2Node(input: {
    layer: MemoryLayer;
    domain?: MemoryDomain | null;
    projectId?: string | null;
    poolKind?: "bookmarks" | "learnings";
    title: string;
    content: string;
    category?: string;
    tags?: string[];
    uri?: string;
  }): Promise<{ node: MemoryNodeDTO; demotedFromL0: boolean } | null> {
    const content = input.content.trim();
    if (!content) return null;
    const title = input.title.trim();
    const tags = (input.tags ?? []).map((t) => t.trim()).filter(Boolean);
    const defaultCategory =
      input.category ||
      (input.layer === "l0"
        ? "redline"
        : input.layer === "l3"
          ? input.poolKind === "bookmarks"
            ? "bookmark"
            : "learning"
          : "fact");

    if (!isDemoMode && connectionState() === "connected") {
      try {
        const res = await client.callRpc<{
          node?: MemoryNodeDTO;
          demotedFromL0?: boolean;
        }>("memory.v2Store", {
          ...(input.uri ? { uri: input.uri } : {}),
          layer: input.layer,
          ...(input.domain !== undefined ? { domain: input.domain } : {}),
          ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
          ...(input.poolKind ? { poolKind: input.poolKind } : {}),
          title,
          content,
          category: defaultCategory,
          tags,
        });
        if (res?.node) {
          const saved = res.node;
          memoryV2Nodes.update((list) => [saved, ...list.filter((n) => n.id !== saved.id)]);
          return { node: saved, demotedFromL0: Boolean(res.demotedFromL0) };
        }
      } catch {
        return null;
      }
      return null;
    }

    // Demo / local fallback store
    const now = Date.now();
    const activeL0Count = untracked(memoryV2Nodes).filter(
      (n) => n.isActive && !n.supersededBy && n.layer === "l0",
    ).length;
    let effectiveLayer: MemoryLayer = input.layer;
    let effectiveDomain: MemoryDomain | null = input.layer === "l1" ? (input.domain ?? "general") : null;
    let demotedFromL0 = false;
    if (effectiveLayer === "l0" && activeL0Count >= MEMORY_L0_MAX_ITEMS) {
      effectiveLayer = "l1";
      effectiveDomain = input.domain ?? "general";
      demotedFromL0 = true;
    }
    const proj = input.projectId ? projects().find((p) => p.id === input.projectId) : null;
    const uri =
      input.uri?.trim() ||
      buildMemoryNodeUri({
        layer: effectiveLayer,
        domain: effectiveDomain,
        projectSlug: proj?.handle ?? proj?.name ?? input.projectId ?? "default",
        poolKind: input.poolKind ?? "learnings",
        slug: title || `mem-${now.toString(36)}`,
      });
    const scopePrefix = uri.slice(0, uri.lastIndexOf("/") + 1);
    const created: MemoryNodeDTO = {
      id: uid("mv2"),
      uri,
      layer: effectiveLayer,
      scopePrefix,
      domain: effectiveDomain,
      projectId: effectiveLayer === "l2" ? (input.projectId ?? null) : null,
      pluginId: null,
      category: defaultCategory,
      title,
      content,
      summary: null,
      tags,
      source: "founder",
      sourceRef: null,
      confidence: 1,
      hitCount: 0,
      lastHitAt: null,
      supersededBy: null,
      expiresAt: null,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    };
    memoryV2Nodes.update((list) => [created, ...list]);
    return { node: created, demotedFromL0 };
  }

  async function updateMemoryV2Node(input: {
    id: string;
    layer?: MemoryLayer;
    domain?: MemoryDomain | null;
    projectId?: string | null;
    poolKind?: "bookmarks" | "learnings";
    title?: string;
    content?: string;
    category?: string;
    tags?: string[];
  }): Promise<{ node: MemoryNodeDTO; demotedFromL0: boolean; moved: boolean } | null> {
    if (!input.id) return null;
    if (!isDemoMode && connectionState() === "connected") {
      try {
        const res = await client.callRpc<{
          node?: MemoryNodeDTO;
          demotedFromL0?: boolean;
          moved?: boolean;
        }>("memory.v2Update", {
          id: input.id,
          ...(input.layer !== undefined ? { layer: input.layer } : {}),
          ...(input.domain !== undefined ? { domain: input.domain } : {}),
          ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
          ...(input.poolKind !== undefined ? { poolKind: input.poolKind } : {}),
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.content !== undefined ? { content: input.content } : {}),
          ...(input.category !== undefined ? { category: input.category } : {}),
          ...(input.tags !== undefined ? { tags: input.tags } : {}),
        });
        if (res?.node) {
          const updated = res.node;
          memoryV2Nodes.update((list) => list.map((n) => (n.id === updated.id ? updated : n)));
          return {
            node: updated,
            demotedFromL0: Boolean(res.demotedFromL0),
            moved: Boolean(res.moved),
          };
        }
      } catch {
        return null;
      }
      return null;
    }

    const existing = untracked(memoryV2Nodes).find((n) => n.id === input.id);
    if (!existing) return null;
    const now = Date.now();
    let targetLayer: MemoryLayer = input.layer ?? existing.layer;
    let targetDomain: MemoryDomain | null =
      targetLayer === "l1" ? (input.domain ?? existing.domain ?? "general") : null;
    let demotedFromL0 = false;
    const activeL0Count = untracked(memoryV2Nodes).filter(
      (n) => n.isActive && !n.supersededBy && n.layer === "l0",
    ).length;
    if (targetLayer === "l0" && existing.layer !== "l0" && activeL0Count >= MEMORY_L0_MAX_ITEMS) {
      targetLayer = "l1";
      targetDomain = input.domain ?? existing.domain ?? "general";
      demotedFromL0 = true;
    }
    const targetProjectId =
      targetLayer === "l2"
        ? input.projectId !== undefined
          ? input.projectId
          : existing.projectId
        : null;
    const proj = targetProjectId ? projects().find((p) => p.id === targetProjectId) : null;
    const nextUri = buildMemoryNodeUri({
      layer: targetLayer,
      domain: targetDomain,
      projectSlug: proj?.handle ?? proj?.name ?? targetProjectId ?? "default",
      poolKind:
        input.poolKind ??
        (existing.uri.startsWith("brain://pool/bookmarks/") ? "bookmarks" : "learnings"),
      slug: extractMemoryNodeSlug(existing.uri) || existing.id,
      fallbackId: existing.id,
    });
    const nextScope = nextUri.slice(0, nextUri.lastIndexOf("/") + 1);
    const updated: MemoryNodeDTO = {
      ...existing,
      uri: nextUri,
      layer: targetLayer,
      scopePrefix: nextScope,
      domain: targetDomain,
      projectId: targetProjectId,
      title: input.title !== undefined ? input.title.trim() : existing.title,
      content: input.content !== undefined ? input.content.trim() : existing.content,
      category: input.category ?? existing.category,
      tags: input.tags !== undefined ? input.tags.map((t) => t.trim()).filter(Boolean) : existing.tags,
      updatedAt: now,
    };
    memoryV2Nodes.update((list) => list.map((n) => (n.id === updated.id ? updated : n)));
    return {
      node: updated,
      demotedFromL0,
      moved: updated.uri !== existing.uri || updated.layer !== existing.layer,
    };
  }

  async function forgetMemoryV2Node(id: string): Promise<boolean> {
    if (!id) return false;
    memoryV2Nodes.update((list) => list.filter((n) => n.id !== id));
    if (!isDemoMode && connectionState() === "connected") {
      try {
        await client.callRpc("memory.v2Forget", { id });
      } catch {
        return false;
      }
    }
    return true;
  }

  async function consolidateMemoryV2(opts?: {
    scope?: string;
    dryRun?: boolean;
    similarityThreshold?: number;
  }): Promise<MemoryConsolidateResultDTO | null> {
    const dryRun = opts?.dryRun === true;
    if (!isDemoMode && connectionState() === "connected") {
      try {
        const res = await client.callRpc<MemoryConsolidateResultDTO>("memory.v2Consolidate", {
          ...(opts?.scope ? { scope: opts.scope } : {}),
          dryRun,
          ...(typeof opts?.similarityThreshold === "number"
            ? { similarityThreshold: opts.similarityThreshold }
            : {}),
        });
        if (res) {
          memoryV2LastConsolidate.set(res);
          if (!dryRun) {
            await loadMemoryV2({ force: true });
          }
          return res;
        }
      } catch {
        return null;
      }
      return null;
    }

    // Deterministic 0-LLM local consolidate for Demo / offline mode
    const startMs = Date.now();
    const now = Date.now();
    const threshold = opts?.similarityThreshold ?? 0.65;
    const active = untracked(memoryV2Nodes).filter((n) => n.isActive && !n.supersededBy);
    const actions: MemoryConsolidateActionDTO[] = [];
    const deactivatedIds = new Set<string>();
    const demotedMap = new Map<string, MemoryNodeDTO>();

    // 1. TTL expiry
    for (const n of active) {
      if (n.expiresAt !== null && n.expiresAt <= now) {
        deactivatedIds.add(n.id);
        actions.push({
          kind: "expired",
          nodeId: n.id,
          uri: n.uri,
          reason: "TTL expired",
        });
      }
    }

    // 2. Jaccard dedup within same (layer, scopePrefix)
    const live = active.filter((n) => !deactivatedIds.has(n.id));
    const buckets = new Map<string, MemoryNodeDTO[]>();
    for (const n of live) {
      if (n.source === "bookmark") continue;
      const key = `${n.layer}\u0000${n.scopePrefix}`;
      const list = buckets.get(key) ?? [];
      list.push(n);
      buckets.set(key, list);
    }
    for (const bucket of buckets.values()) {
      if (bucket.length < 2) continue;
      const ordered = [...bucket].sort(
        (a, b) => b.hitCount - a.hitCount || b.updatedAt - a.updatedAt || b.content.length - a.content.length,
      );
      const shingles = new Map(ordered.map((n) => [n.id, extractLocalShingles(n.content)]));
      for (let i = 0; i < ordered.length; i++) {
        const winner = ordered[i]!;
        if (deactivatedIds.has(winner.id)) continue;
        const winS = shingles.get(winner.id)!;
        for (let j = i + 1; j < ordered.length; j++) {
          const cand = ordered[j]!;
          if (deactivatedIds.has(cand.id)) continue;
          const sim = localJaccard(winS, shingles.get(cand.id)!);
          if (sim >= threshold) {
            deactivatedIds.add(cand.id);
            actions.push({
              kind: "deduped",
              nodeId: cand.id,
              uri: cand.uri,
              supersededBy: winner.id,
              targetUri: winner.uri,
              similarity: Number(sim.toFixed(3)),
              reason: `Jaccard similarity ${sim.toFixed(2)} >= ${threshold}`,
            });
          }
        }
      }
    }

    // 3. L0 > 8 overflow demotion
    const liveL0 = live
      .filter((n) => n.layer === "l0" && !deactivatedIds.has(n.id))
      .sort((a, b) => b.hitCount - a.hitCount || a.createdAt - b.createdAt);
    if (liveL0.length > MEMORY_L0_MAX_ITEMS) {
      for (let i = MEMORY_L0_MAX_ITEMS; i < liveL0.length; i++) {
        const overflow = liveL0[i]!;
        const targetUri = buildMemoryNodeUri({
          layer: "l1",
          domain: "general",
          slug: extractMemoryNodeSlug(overflow.uri) || overflow.id,
        });
        demotedMap.set(overflow.id, {
          ...overflow,
          layer: "l1",
          domain: "general",
          uri: targetUri,
          scopePrefix: "brain://domain/general/",
          updatedAt: now,
        });
        actions.push({
          kind: "l0_demoted",
          nodeId: overflow.id,
          uri: overflow.uri,
          targetUri,
          reason: `L0 capacity exceeded (${liveL0.length} > ${MEMORY_L0_MAX_ITEMS})`,
        });
      }
    }

    if (!dryRun && (deactivatedIds.size > 0 || demotedMap.size > 0)) {
      memoryV2Nodes.update((list) =>
        list
          .filter((n) => !deactivatedIds.has(n.id))
          .map((n) => demotedMap.get(n.id) ?? n),
      );
    }

    const result: MemoryConsolidateResultDTO = {
      dryRun,
      expiredCount: actions.filter((a) => a.kind === "expired").length,
      supersededCount: actions.filter((a) => a.kind === "superseded").length,
      dedupedCount: actions.filter((a) => a.kind === "deduped").length,
      l0DemotedCount: actions.filter((a) => a.kind === "l0_demoted").length,
      durationMs: Math.max(0.1, Date.now() - startMs),
      actions,
    };
    memoryV2LastConsolidate.set(result);
    return result;
  }

  function addDiffComment(
    projectId: string,
    agentId: string,
    filePath: string,
    side: DiffSide,
    line: number,
    bodyRaw: string,
  ) {
    const body = bodyRaw.trim();
    if (!body) return;
    const time = nowHHMM();
    const commentId = uid("anno");

    const targetFile = projects()
      .find((p) => p.id === projectId)
      ?.agents.find((a) => a.id === agentId)
      ?.files.find((f) => f.path === filePath);
    const patchLines = targetFile?.patch ? targetFile.patch.split(/\r?\n/) : [];
    const codeSnippet = patchLines[line] ?? patchLines[Math.max(0, line - 1)] ?? "";

    client.sendRpc("worktree.annotateLine", {
      subAgentId: agentId,
      filePath,
      lineIndex: line,
      side,
      ...(side === "old" ? { oldLine: line + 1 } : { newLine: line + 1 }),
      codeSnippet,
      commentText: body,
    });

    if (!isDemoMode) {
      updateProject(projectId, (p) => ({
        ...p,
        agents: p.agents.map((a) =>
          a.id === agentId
            ? {
                ...a,
                status: "running",
                files: a.files.map((f) =>
                  f.path === filePath
                    ? {
                        ...f,
                        comments: [
                          ...f.comments,
                          { id: commentId, side, line, author: "YOU", time, body, status: "sent" },
                        ],
                      }
                    : f,
                ),
              }
            : a,
        ),
      }));
      return;
    }

    updateProject(projectId, (p) => ({
      ...p,
      agents: p.agents.map((a) => {
        if (a.id !== agentId) return a;
        return {
          ...a,
          status: "running",
          files: a.files.map((f) =>
            f.path === filePath
              ? {
                  ...f,
                  comments: [
                    ...f.comments,
                    { id: commentId, side, line, author: "YOU", time, body, status: "sent" },
                  ],
                }
              : f,
          ),
          directMessages: [
            ...a.directMessages,
            {
              id: uid("dm-c"),
              kind: "human",
              sender: "YOU · 行级批注打回",
              subtag: `${filePath}:${line + 1}`,
              time,
              text: body,
              createdAt: Date.now(),
            },
            {
              id: uid("dm-cr"),
              kind: "worker",
              sender: `${a.code} · ${a.role}`,
              subtag: `${a.cli} · ${a.branch}`,
              time,
              text: `已收到 ${filePath} 第 ${line + 1} 行批注，正在按你的要求定点修正并重新生成 Diff。`,
              createdAt: Date.now(),
            },
          ],
          logs: [
            ...a.logs,
            {
              id: uid("log"),
              ts: nowHHMMSS(),
              tag: "warn",
              msg: `收到行级批注打回 (${filePath}:${line + 1}) -> ${body}`,
            },
          ],
        };
      }),
    }));
  }

  function setAgentTakeoverState(projectId: string, agentId: string, next: boolean) {
    const proj = projects().find((p) => p.id === projectId);
    if (proj?.agents.some((a) => a.id === agentId)) {
      updateProject(projectId, (p) => ({
        ...p,
        agents: p.agents.map((a) => (a.id === agentId ? { ...a, takeover: next } : a)),
      }));
    } else {
      fallbackTakeoverByAgentId.update((m) => ({ ...m, [agentId]: next }));
    }
  }

  function setAgentPtyError(agentId: string, msg: string | null) {
    ptyErrorByAgentId.update((m) => {
      if ((m[agentId] ?? null) === msg) return m;
      return { ...m, [agentId]: msg };
    });
  }

  function setAgentPtyPending(agentId: string, pending: boolean) {
    ptyTakeoverPendingByAgentId.update((m) => {
      if (Boolean(m[agentId]) === pending) return m;
      return { ...m, [agentId]: pending };
    });
  }

  function ptyErrorForAgent(agentId: string): string | null {
    return ptyErrorByAgentId()[agentId] ?? null;
  }

  function isPtyTakeoverPending(agentId: string): boolean {
    return Boolean(ptyTakeoverPendingByAgentId()[agentId]);
  }

  function clearPtyError(agentId: string): void {
    setAgentPtyError(agentId, null);
  }

  function appendAgentPtyErrorLog(projectId: string, agentId: string, msg: string) {
    const proj = projects().find((p) => p.id === projectId);
    if (!proj?.agents.some((a) => a.id === agentId)) return;
    updateProject(projectId, (p) => ({
      ...p,
      agents: p.agents.map((a) =>
        a.id === agentId
          ? {
              ...a,
              logs: [
                ...a.logs,
                {
                  id: uid("log"),
                  ts: nowHHMMSS(),
                  tag: "err",
                  msg,
                },
              ],
            }
          : a,
      ),
    }));
  }

  function attachTerminal(projectId: string, agentId: string, cols = 120, rows = 32) {
    if (!agentId) return;
    const safeCols = Math.max(20, Math.round(cols));
    const safeRows = Math.max(6, Math.round(rows));
    const opSeqAtStart = ptyTakeoverOpSeq.get(agentId) ?? 0;
    void client
      .callRpc<{ attached?: boolean; takeoverActive?: boolean }>("terminal.attach", {
        subAgentId: agentId,
        cols: safeCols,
        rows: safeRows,
      })
      .then((res) => {
        // Never let a stale terminal.attach response clobber an in-flight or newer takeover/release!
        if (
          (ptyTakeoverOpSeq.get(agentId) ?? 0) !== opSeqAtStart ||
          isPtyTakeoverPending(agentId)
        ) {
          return;
        }
        if (typeof res?.takeoverActive === "boolean") {
          setAgentTakeoverState(projectId, agentId, res.takeoverActive);
        }
      })
      .catch((err) => {
        if (
          (ptyTakeoverOpSeq.get(agentId) ?? 0) !== opSeqAtStart ||
          isPtyTakeoverPending(agentId)
        ) {
          return;
        }
        if (!isDemoMode && connectionState() === "connected") {
          const reason = err instanceof Error ? err.message : String(err);
          const formatted = t(locale(), "terminal.ptyErrorFailed", { reason });
          setAgentPtyError(agentId, formatted);
          return;
        }
        // Fallback for non-promise test hosts or offline demo mode
        client.sendRpc("terminal.attach", {
          subAgentId: agentId,
          cols: safeCols,
          rows: safeRows,
        });
      });
  }

  function detachTerminal(agentId: string) {
    if (!agentId) return;
    client.sendRpc("terminal.detach", { subAgentId: agentId });
  }

  function resizeTerminal(agentId: string, cols: number, rows: number) {
    if (!agentId) return;
    const safeCols = Math.max(20, Math.round(cols));
    const safeRows = Math.max(6, Math.round(rows));
    client.sendRpc("terminal.resize", {
      subAgentId: agentId,
      cols: safeCols,
      rows: safeRows,
    });
  }

  function toggleTakeover(projectId: string, agentId: string, cols = 120, rows = 32) {
    if (!agentId) return;
    if (isPtyTakeoverPending(agentId)) return;

    const safeCols = Math.max(20, Math.round(cols));
    const safeRows = Math.max(6, Math.round(rows));
    const proj = projects().find((p) => p.id === projectId);
    const existing = proj?.agents.find((a) => a.id === agentId);
    const nextTakeover = existing ? !existing.takeover : !Boolean(fallbackTakeoverByAgentId()[agentId]);

    setAgentPtyError(agentId, null);

    // Non-demo mode with disconnected daemon must surface an explicit readable error (never fail silently).
    if (!isDemoMode && connectionState() !== "connected") {
      if (nextTakeover) {
        const msg = t(locale(), "terminal.ptyErrorDisconnected");
        setAgentTakeoverState(projectId, agentId, false);
        setAgentPtyError(agentId, msg);
        appendAgentPtyErrorLog(projectId, agentId, msg);
      } else {
        setAgentTakeoverState(projectId, agentId, false);
      }
      return;
    }

    const opSeq = (ptyTakeoverOpSeq.get(agentId) ?? 0) + 1;
    ptyTakeoverOpSeq.set(agentId, opSeq);
    const key = `${projectId}:${agentId}`;

    if (nextTakeover) {
      if (isDemoMode) {
        setAgentTakeoverState(projectId, agentId, true);
        terminalMode.set("pty");
        return;
      }

      setAgentPtyPending(agentId, true);
      setAgentTakeoverState(projectId, agentId, true);
      terminalMode.set("pty");

      void client
        .callRpc<{ subAgent?: { takeoverActive?: boolean } }>(
          "terminal.takeover",
          {
            subAgentId: agentId,
            cols: safeCols,
            rows: safeRows,
          },
          15_000,
        )
        .then((res) => {
          if ((ptyTakeoverOpSeq.get(agentId) ?? 0) !== opSeq) return;
          setAgentPtyPending(agentId, false);
          if (res?.subAgent && res.subAgent.takeoverActive === false) {
            const msg = t(locale(), "terminal.ptyErrorFailed", {
              reason: "takeoverActive=false",
            });
            setAgentTakeoverState(projectId, agentId, false);
            setAgentPtyError(agentId, msg);
            appendAgentPtyErrorLog(projectId, agentId, msg);
            return;
          }
          setAgentTakeoverState(projectId, agentId, true);
          setAgentPtyError(agentId, null);
        })
        .catch((err) => {
          if ((ptyTakeoverOpSeq.get(agentId) ?? 0) !== opSeq) return;
          setAgentPtyPending(agentId, false);
          setAgentTakeoverState(projectId, agentId, false);
          const reason = err instanceof Error ? err.message : String(err);
          const msg = t(locale(), "terminal.ptyErrorFailed", { reason });
          setAgentPtyError(agentId, msg);
          appendAgentPtyErrorLog(projectId, agentId, msg);
        });
    } else {
      ptyPendingBuffers.delete(key);
      setAgentTakeoverState(projectId, agentId, false);
      if (isDemoMode) return;

      setAgentPtyPending(agentId, true);
      void client
        .callRpc("terminal.release", { subAgentId: agentId }, 15_000)
        .then(() => {
          if ((ptyTakeoverOpSeq.get(agentId) ?? 0) !== opSeq) return;
          setAgentPtyPending(agentId, false);
          client.sendRpc("terminal.detach", { subAgentId: agentId });
        })
        .catch((err) => {
          if ((ptyTakeoverOpSeq.get(agentId) ?? 0) !== opSeq) return;
          setAgentPtyPending(agentId, false);
          const reason = err instanceof Error ? err.message : String(err);
          const msg = t(locale(), "terminal.ptyErrorReleaseFailed", { reason });
          setAgentPtyError(agentId, msg);
          appendAgentPtyErrorLog(projectId, agentId, msg);
          client.sendRpc("terminal.detach", { subAgentId: agentId });
        });
    }
  }

  function sendTerminalInput(projectId: string, agentId: string, data: string) {
    if (!data) return;
    const key = `${projectId}:${agentId}`;
    let sent = false;
    if (typeof client.sendBinary === "function") {
      try {
        sent = client.sendBinary(encodePtyFrame(PTY_FRAME_TYPE.STDIN, agentId, data));
      } catch {
        sent = false;
      }
    }
    if (!sent) {
      sent = client.sendRpc("terminal.input", { subAgentId: agentId, data });
    }
    if (sent || !isDemoMode) return;

    if (data === "\r" || data === "\n") {
      emitPtyChunk(
        key,
        `\r\n\x1b[32m[demo-pty]\x1b[0m command received (connect annad for live Windows ConPTY)\r\n\x1b[36mPS>\x1b[0m `,
      );
    } else if (data === "\x7f" || data === "\b") {
      emitPtyChunk(key, "\b \b");
    } else if (data === "\x03") {
      emitPtyChunk(key, "^C\r\n\x1b[36mPS>\x1b[0m ");
    } else {
      emitPtyChunk(key, data);
    }
  }

  function registerPtyListener(
    projectId: string,
    agentId: string,
    listener: (chunk: string, opts?: { reset?: boolean }) => void,
  ): () => void {
    const key = `${projectId}:${agentId}`;
    ptyListeners.set(key, listener);
    const pending = ptyPendingBuffers.get(key);
    if (pending) {
      ptyPendingBuffers.delete(key);
      if (pending.text.length > 0 || pending.reset) {
        queueMicrotask(() => {
          if (ptyListeners.get(key) === listener) {
            listener(pending.text, pending.reset ? { reset: true } : undefined);
          }
        });
      }
    }
    return () => {
      if (ptyListeners.get(key) === listener) {
        ptyListeners.delete(key);
      }
    };
  }

  async function mergeSubAgentWorktree(
    projectId: string,
    agentId: string,
    options?: { keepWarm?: boolean; cardId?: string },
  ): Promise<{ merged: boolean; mergedCommit?: string; errorDetail?: string; failedStep?: number }> {
    const keepWarm = options?.keepWarm !== false;
    if (isDemoMode) {
      const proj = projects().find((p) => p.id === projectId);
      const ag = proj?.agents.find((a) => a.id === agentId);
      if (proj && ag) {
        completeMerge(projectId, agentId, { keepWarm });
      } else {
        const mergePayload = {
          subAgentId: agentId,
          keepWarm,
          postMerge: keepWarm ? "keep_warm" : "archive",
        };
        demoEchoRpc("worktree.merge", mergePayload);
        client.sendRpc("worktree.merge", mergePayload);
      }
      const now = Date.now();
      let mergedCommit = "merged00";
      taskCards.update((list) =>
        list.map((c) => {
          const isMatch =
            (options?.cardId && c.id === options.cardId) ||
            (!options?.cardId &&
              c.subAgentId === agentId &&
              c.projectId === projectId &&
              (c.status === "running" ||
                c.status === "blocked" ||
                c.status === "waiting" ||
                c.status === "review" ||
                c.status === "failed"));
          if (!isMatch) return c;
          mergedCommit = c.headCommit || c.baseCommit || "merged00";
          return {
            ...c,
            status: "merged_unreleased" as const,
            mergedCommit,
            mergedAt: c.mergedAt ?? now,
            updatedAt: now,
          };
        }),
      );
      return { merged: true, mergedCommit };
    }

    const res = await client.callRpc<{
      merged: boolean;
      mergedCommit?: string;
      errorDetail?: string;
      failedStep?: number;
    }>(
      "worktree.merge",
      {
        subAgentId: agentId,
        keepWarm,
        postMerge: keepWarm ? "keep_warm" : "archive",
      },
      120_000,
    );
    if (res?.merged) {
      const now = Date.now();
      updateProject(projectId, (p) => ({
        ...p,
        agents: p.agents.map((a) =>
          a.id === agentId
            ? {
                ...a,
                merged: keepWarm ? false : true,
                status: keepWarm ? "waiting" : "ok",
                ...(keepWarm ? {} : { archived: true, archivedAt: a.archivedAt ?? now }),
                ...(Array.isArray(a.checklist) && a.checklist.length > 0
                  ? {
                      checklist: a.checklist.map((item) => ({
                        ...item,
                        status: "done" as const,
                        archived: true,
                        archivedAt: item.archivedAt ?? now,
                      })),
                    }
                  : {}),
              }
            : a,
        ),
      }));
    }
    return res ?? { merged: false, errorDetail: "Empty merge response" };
  }

  function completeMerge(
    projectId: string,
    agentId: string,
    options?: { keepWarm?: boolean },
  ) {
    const proj = projects().find((p) => p.id === projectId);
    const ag = proj?.agents.find((a) => a.id === agentId);
    if (!proj || !ag) return;

    if (ag.arenaId) {
      pickArenaWinner(projectId, ag.arenaId, agentId);
      return;
    }

    const keepWarm = options?.keepWarm !== false;
    const mergePayload = {
      subAgentId: agentId,
      keepWarm,
      postMerge: keepWarm ? "keep_warm" : "archive",
    };
    demoEchoRpc("worktree.merge", mergePayload);
    client.sendRpc("worktree.merge", mergePayload);
    const time = nowHHMM();
    const now = Date.now();

    updateProject(projectId, (p) => ({
      ...p,
      agents: p.agents.map((a) =>
        a.id === agentId
          ? {
              ...a,
              merged: keepWarm ? false : true,
              status: keepWarm ? "waiting" : "ok",
              ...(keepWarm ? {} : { archived: true, archivedAt: a.archivedAt ?? now }),
              ...(Array.isArray(a.checklist) && a.checklist.length > 0
                ? {
                    checklist: a.checklist.map((item) => ({
                      ...item,
                      status: "done" as const,
                      archived: true,
                      archivedAt: item.archivedAt ?? now,
                    })),
                  }
                : {}),
              logs: [
                ...a.logs,
                {
                  id: uid("log"),
                  ts: nowHHMMSS(),
                  tag: "ok",
                  msg: keepWarm
                    ? `已通过 4 步校验并合入 ${a.branch} 至集成分支（保留 Worktree 热待命）`
                    : `已通过 4 步校验并合并 ${a.branch} 至集成分支（已归档）`,
                },
              ],
            }
          : a,
      ),
      memory: {
        ...p.memory,
        version: p.memory.version + 1,
        decisions: [
          {
            id: uid("mrg"),
            title: `已合并 ${ag.code} (${ag.branch})：${ag.taskTitle}`,
            by: "Founder 一键合并",
            time,
            fresh: true,
          },
          ...p.memory.decisions,
        ],
      },
    }));
  }

  function toggleCircuitBreaker() {
    const next = !breakerActive();
    breakerActive.set(next);
    client.sendRpc("system.toggleBreaker", { active: next });
  }

  async function openFileInPreferredIde(projectPath: string, filePath: string, line?: number) {
    const ide = settings().guardrails.preferredIde;
    client.sendRpc("worktree.openIde", { subAgentId: activeAgent().id, filePath, line });
    await client.openInIde(ide, projectPath, filePath, line);
  }

  function createProject(
    nameRaw: string,
    pathRaw: string,
    modelOrCli: CliDriverId | ModelSelection,
    options?: {
      botKind?: BotKind;
      groupId?: string | null;
      systemPrompt?: string;
      avatarId?: BotAvatarId;
      activeTeamId?: string | null;
      enabledRoles?: string[] | null;
      presetSchedules?: readonly BotTemplatePresetSchedule[];
    },
  ) {
    const name = nameRaw.trim();
    if (!name) return;
    const explicitEnabledRoles: string[] | null | undefined =
      options?.enabledRoles === undefined
        ? undefined
        : options.enabledRoles === null
          ? null
          : (() => {
              const dedup = Array.from(
                new Set(options.enabledRoles.map((x) => x.trim()).filter(Boolean)),
              );
              return dedup.length > 0 ? dedup : null;
            })();
    const botKind: BotKind = options?.botKind ?? "dev";
    const kindDefaults = BOT_KIND_DEFAULTS[botKind];
    const rawGroupId = options?.groupId ?? kindDefaults.defaultGroupId;
    const groupId =
      rawGroupId && botGroups().some((g) => g.id === rawGroupId) ? rawGroupId : "";
    const systemPrompt = options?.systemPrompt?.trim() || kindDefaults.systemPrompt;
    const path =
      pathRaw.trim() ||
      (botKind === "ops"
        ? `C:\\Ops\\${name}`
        : botKind === "daily"
          ? `C:\\Notes\\${name}`
          : `C:\\Projects\\${name}`);
    const id = uid("proj");
    const accentIndex = projects().length;
    const cliId: CliDriverId = typeof modelOrCli === "string" ? modelOrCli : modelOrCli.cli;
    const prov = providerById(cliId);
    const chosenModelId = typeof modelOrCli === "string" ? prov.defaultModelId : modelOrCli.modelId;
    const chosenThinking = typeof modelOrCli === "string" ? prov.defaultThinking : modelOrCli.thinking;
    const chosenContext = typeof modelOrCli === "string" ? prov.defaultContext : modelOrCli.context;
    const chosenFast = typeof modelOrCli === "string" ? prov.defaultFast : modelOrCli.fast;
    const time = nowHHMM();

    if (!isDemoMode) {
      if (connectionState() !== "connected") return;
      const chosenAvatarId: BotAvatarId =
        options?.avatarId ??
        (`bot-${String((projects().length % 16) + 1).padStart(2, "0")}` as BotAvatarId);
      const rpcRootPath = pathRaw.trim() || (botKind === "dev" ? path : undefined);
      void client
        .callRpc<{ project?: Record<string, unknown> }>("project.create", {
          name,
          ...(rpcRootPath ? { rootPath: rpcRootPath } : {}),
          orchestratorCli: cliId,
          botKind,
          groupId: groupId || null,
          avatarId: chosenAvatarId,
          systemPrompt,
          ...(options?.activeTeamId ? { activeTeamId: options.activeTeamId } : {}),
          ...(explicitEnabledRoles !== undefined ? { enabledRoles: explicitEnabledRoles } : {}),
          modelConfig: {
            cli: cliId,
            modelId: chosenModelId,
            thinking: chosenThinking,
            context: chosenContext,
            fast: chosenFast,
            enableWorktree: kindDefaults.enableWorktree,
            enableHeartbeat: kindDefaults.enableHeartbeat,
            enableMemoryDocs: kindDefaults.enableMemoryDocs,
            accentIndex,
            logoMode: options?.avatarId ? "monogram" : "auto",
          },
        })
        .then((res) => {
          if (!res?.project) return;
          const mapped = mapServerProject(res.project, projects().length);
          batch(() => {
            projects.update((list) =>
              list.some((p) => p.id === mapped.id)
                ? list.map((p) => (p.id === mapped.id ? mapped : p))
                : [...list, mapped],
            );
            botGroups.update((list) =>
              list.map((g) => (g.id === groupId ? { ...g, collapsed: false } : g)),
            );
            activeProjectId.set(mapped.id);
            talkLevel.set("global");
            centerTab.set("chat");
          });
          void refreshSkills(mapped.id);

          // Register template preset schedules against the REAL server project.id (disabled by default)
          if (options?.presetSchedules && options.presetSchedules.length > 0) {
            for (const preset of options.presetSchedules) {
              upsertSchedule({
                id: uid("sched"),
                name: `${mapped.name} · ${preset.name}`,
                targetBot: mapped.id,
                triggerKind: preset.triggerKind,
                expression: preset.expression,
                prompt: preset.prompt,
                enabled: false,
                precheckCmd: preset.precheckCmd ?? null,
                precheckTimeoutSec: preset.precheckTimeoutSec ?? 60,
                missedRunGraceMinutes: preset.missedRunGraceMinutes ?? 30,
                once: preset.once ?? false,
                sessionMode: preset.sessionMode ?? "fresh",
                resultsTo: preset.resultsTo ?? "bot",
                lastRunAt: null,
                lastStatus: "idle",
                nextRunAt: "已暂停",
                runCount: 0,
              });
            }
          }
        })
        .catch(() => {});
      return;
    }

    const initialAgents: SubAgent[] = kindDefaults.enableWorktree
      ? [
          {
            id: `${id}-w1`,
            handle: "worker-1",
            code: "WORKER-1",
            taskTitle: "初始化项目骨架与基线校验",
            branch: "wt/t1-bootstrap",
            port: "+100",
            cliId,
            cli: prov.name,
            modelId: chosenModelId,
            thinking: chosenThinking,
            context: chosenContext,
            fast: chosenFast,
            status: "running",
            takeover: false,
            merged: false,
            arenaId: null,
            arenaSlot: null,
            parentSubAgentId: null,
            forkGeneration: 0,
            retryCount: 0,
            verifyPassed: null,
            verifyDurationMs: null,
            waitingOn: [],
            allowedPaths: ["src/**"],
            stats: { add: 12, del: 0 },
            logs: [
              { id: uid("l"), ts: nowHHMMSS(), tag: "acp", msg: `${prov.name} (Bypass) 已就绪于 wt/t1-bootstrap` },
            ],
            ptyInit: `\x1b[36mPS ${path}>\x1b[0m # Ready\r\n`,
            directMessages: [
              {
                id: uid("dm"),
                kind: "worker",
                sender: "WORKER-1 · 全栈实现",
                subtag: "",
                cliId,
                modelId: chosenModelId,
                thinking: chosenThinking,
                time,
                text: `${userGreeting()}我是 ${name} 新派生的 WORKER-1（Bypass 全自动模式），已就绪待命。`,
              },
            ],
            files: [
              {
                path: "README.md",
                flag: "A",
                language: "markdown",
                add: 12,
                del: 0,
                patch: [
                  "--- /dev/null",
                  "+++ b/README.md",
                  "@@ -0,0 +1,4 @@",
                  `+# ${name}`,
                  "+",
                  `+Managed by ANNA Native ADE (${prov.name}).`,
                  "+Worktree isolation enabled.",
                ].join("\n"),
                comments: [],
              },
            ],
          },
        ]
      : [];

    const resolvedTeam = options?.activeTeamId
      ? projectTeams().find((t) => t.id === options.activeTeamId) ?? null
      : null;
    const initialEnabledRoles = resolvedTeam
      ? Array.from(
          new Set(
            resolvedTeam.members
              .map((m) => {
                const aliased = resolveRoleIdAlias(m.profileId).toLowerCase();
                const found = roleProfiles().find(
                  (r) =>
                    r.id.toLowerCase() === m.profileId.toLowerCase() ||
                    r.code.toLowerCase() === m.profileId.toLowerCase() ||
                    r.id.toLowerCase() === aliased,
                );
                return found ? found.id : m.profileId;
              })
              .filter(Boolean),
          ),
        )
      : null;

    const demoEnabledRoles: string[] | null =
      explicitEnabledRoles !== undefined ? explicitEnabledRoles : initialEnabledRoles;

    const newProject: Project = {
      id,
      handle: toHandle(name, id),
      name,
      path,
      botKind,
      groupId,
      systemPrompt,
      enableWorktree: kindDefaults.enableWorktree,
      enableHeartbeat: kindDefaults.enableHeartbeat,
      enableMemoryDocs: kindDefaults.enableMemoryDocs,
      ...(resolvedTeam ? { activeTeamId: resolvedTeam.id } : {}),
      enabledRoles: demoEnabledRoles,
      logoMode: options?.avatarId ? "monogram" : "auto",
      avatarId:
        options?.avatarId ??
        (`bot-${String((projects().length % 16) + 1).padStart(2, "0")}` as BotAvatarId),
      accentIndex,
      detectedLogoId: null,
      captainCliId: cliId,
      captainCli: prov.name,
      captainModelId: chosenModelId,
      captainThinking: chosenThinking,
      captainContext: chosenContext,
      captainFast: chosenFast,
      costSpent: 0.0,
      costBudget: settings().guardrails.defaultProjectBudgetUsd,
      selectedAgentId: initialAgents[0]?.id ?? "",
      selectedFileIdx: 0,
      huddle: { active: false, topic: "", memberIds: [], messages: [] },
      memory: {
        version: 1,
        contextSize: "0.4k",
        preferences: [
          botKind === "dev"
            ? "全员默认 Bypass 权限，严格隔离在独立 Git Worktree 开发。"
            : botKind === "ops"
              ? "运维巡检优先只读探测，变更前给出回滚命令。"
              : "日常记录与简报以结构化 Markdown 沉淀至长期记忆。",
        ],
        verifiedFacts: [`本地工作目录已登记：${path}`],
        decisions: [
          {
            id: uid("init-d"),
            title: `初始化 ${name} (${prov.name} · ${chosenModelId})`,
            by: "ANNA 自动派生",
            time,
            fresh: true,
          },
        ],
      },
      arenas: [],
      agents: initialAgents,
      messages: [
        {
          id: uid("pm"),
          kind: "captain",
          sender: `${name}`,
          subtag: "",
          cliId,
          modelId: chosenModelId,
          thinking: chosenThinking,
          time,
          agentId: initialAgents[0]?.id,
          text:
            botKind === "dev"
              ? `${name}（编程项目）已初始化完成，已开启 Git Worktree 隔离与只读 Diff 审查。`
              : botKind === "ops"
                ? `${name}（运维项目）已就绪，已开启 PowerShell 终端与定时心跳巡检模式。`
                : `${name}（日常项目）已就绪，已开启长期记忆与 Markdown 简报模式。`,
          createdAt: Date.now(),
        },
      ],
    };

    client.sendRpc("project.create", {
      name,
      rootPath: path,
      orchestratorCli: cliId,
      botKind,
      groupId: groupId || null,
      avatarId: newProject.avatarId,
      systemPrompt,
      ...(explicitEnabledRoles !== undefined ? { enabledRoles: explicitEnabledRoles } : {}),
      modelConfig: {
        cli: cliId,
        modelId: chosenModelId,
        thinking: chosenThinking,
        context: chosenContext,
        fast: chosenFast,
        enableWorktree: kindDefaults.enableWorktree,
        enableHeartbeat: kindDefaults.enableHeartbeat,
        enableMemoryDocs: kindDefaults.enableMemoryDocs,
        accentIndex,
        logoMode: options?.avatarId ? "monogram" : "auto",
      },
    });
    batch(() => {
      projects.update((list) => [...list, newProject]);
      botGroups.update((list) =>
        list.map((g) => (g.id === groupId ? { ...g, collapsed: false } : g)),
      );
      activeProjectId.set(id);
      talkLevel.set("global");
      centerTab.set("chat");
    });

    // Register template preset schedules (strictly DISABLED by default so new Bots never run unprompted)
    if (options?.presetSchedules && options.presetSchedules.length > 0) {
      for (const preset of options.presetSchedules) {
        upsertSchedule({
          id: uid("sched"),
          name: `${name} · ${preset.name}`,
          targetBot: id,
          triggerKind: preset.triggerKind,
          expression: preset.expression,
          prompt: preset.prompt,
          enabled: false,
          precheckCmd: preset.precheckCmd ?? null,
          precheckTimeoutSec: preset.precheckTimeoutSec ?? 60,
          missedRunGraceMinutes: preset.missedRunGraceMinutes ?? 30,
          once: preset.once ?? false,
          sessionMode: preset.sessionMode ?? "fresh",
          resultsTo: preset.resultsTo ?? "bot",
          lastRunAt: null,
          lastStatus: "idle",
          nextRunAt: "已暂停",
          runCount: 0,
        });
      }
    }
  }

  // -------------------------------------------------------------------------
  // Local CLI Single-Active Mutex Account Auth (Login / Logout / Switch / Add)
  // -------------------------------------------------------------------------
  function loginCliAccount(cli: CliDriverId, accountId?: string) {
    const ts = `今天 ${nowHHMM()}`;
    settings.update((s) => ({
      ...s,
      providers: s.providers.map((p) => {
        if (p.id !== cli) return p;
        const targetId = accountId ?? p.accounts[0]?.id;
        if (!targetId) return p;
        // Strictly single-active mutex: deactivate all other slots first
        return {
          ...p,
          accounts: p.accounts.map((acc) =>
            acc.id === targetId
              ? { ...acc, active: true, loggedIn: true, lastLoginAt: ts }
              : { ...acc, active: false, loggedIn: false },
          ),
        };
      }),
    }));
    client.cliLogin(cli, accountId);
  }

  function logoutCliAccount(cli: CliDriverId) {
    settings.update((s) => ({
      ...s,
      providers: s.providers.map((p) => {
        if (p.id !== cli) return p;
        return {
          ...p,
          accounts: p.accounts.map((acc) => ({
            ...acc,
            active: false,
            loggedIn: false,
          })),
        };
      }),
    }));
    client.cliLogout(cli);
  }

  function switchCliAccount(cli: CliDriverId, targetAccountId: string) {
    const ts = `今天 ${nowHHMM()}`;
    // Strict single-active mutual exclusion: backend `cli.account.switch` atomically executes logout -> login
    settings.update((s) => ({
      ...s,
      providers: s.providers.map((p) => {
        if (p.id !== cli) return p;
        return {
          ...p,
          accounts: p.accounts.map((acc) =>
            acc.id === targetAccountId
              ? { ...acc, active: true, loggedIn: true, lastLoginAt: ts }
              : { ...acc, active: false, loggedIn: false },
          ),
        };
      }),
    }));
    client.cliSwitchAccount(cli, targetAccountId);
  }

  function addCliAccountSlot(cli: CliDriverId, label: string, email: string, plan = "Pro") {
    const cleanEmail = email.trim();
    if (!cleanEmail) return;
    const cleanLabel = label.trim() || cleanEmail.split("@")[0] || "Account";
    const cleanPlan = plan.trim() || "Pro";
    const slotId = uid(`${cli}-acct`);
    settings.update((s) => ({
      ...s,
      providers: s.providers.map((p) =>
        p.id === cli
          ? {
              ...p,
              accounts: [
                ...p.accounts,
                {
                  id: slotId,
                  label: cleanLabel,
                  email: cleanEmail,
                  plan: cleanPlan,
                  active: false,
                  loggedIn: false,
                },
              ],
            }
          : p,
      ),
    }));
    client.cliAddAccount(cli, slotId, cleanLabel, cleanEmail, cleanPlan);
  }

  // -------------------------------------------------------------------------
  // Targeted Single-Point Pause & Force Stop (NEVER kills unrelated Bots!)
  // -------------------------------------------------------------------------
  function pauseSubAgent(projectId: string, agentId: string) {
    const now = Date.now();
    clearConvStreaming(`subagent:${agentId}`);
    batch(() => {
      projects.update((list) =>
        list.map((p) => {
          if (p.id !== projectId) return p;
          return {
            ...p,
            agents: p.agents.map((a) =>
              a.id === agentId && a.status === "running"
                ? { ...a, status: "waiting" }
                : a,
            ),
          };
        }),
      );
      taskCards.update((list) =>
        list.map((c) =>
          c.projectId === projectId && c.subAgentId === agentId && c.status === "running"
            ? { ...c, status: "waiting" as const, updatedAt: now }
            : c,
        ),
      );
    });
    const payload = { subAgentId: agentId, action: "pause" };
    demoEchoRpc("subagent.control", payload);
    client.sendRpc("subagent.control", payload);
  }

  function stopSubAgent(projectId: string, agentId: string) {
    const time = nowHHMM();
    const ts = nowHHMMSS();
    const now = Date.now();
    clearConvStreaming(`subagent:${agentId}`);
    batch(() => {
      projects.update((list) =>
        list.map((p) => {
          if (p.id !== projectId) return p;
          return {
            ...p,
            agents: p.agents.map((a) => {
              if (a.id !== agentId) return a;
              return {
                ...a,
                status: a.status === "running" ? "waiting" : a.status,
                logs: [
                  ...a.logs,
                  {
                    id: uid("log"),
                    ts,
                    tag: "warn",
                    msg: `[STOP] 已单点强制停止 ${a.code}（其余项目与子代理不受影响）`,
                  },
                ],
                directMessages: [
                  ...a.directMessages,
                  {
                    id: uid("msg"),
                    kind: "system",
                    sender: "SYSTEM",
                    subtag: "targeted-stop",
                    time,
                    text: `已单点强制停止 ${a.code} 当前进程；随时可发送新指令恢复或 Retry 重跑。`,
                    createdAt: now,
                  },
                ],
              };
            }),
          };
        }),
      );
      taskCards.update((list) =>
        list.map((c) =>
          c.projectId === projectId && c.subAgentId === agentId && c.status === "running"
            ? { ...c, status: "waiting" as const, updatedAt: now }
            : c,
        ),
      );
    });
    const payload = { projectId, agentId };
    demoEchoRpc("subagent.stop", payload);
    client.sendRpc("subagent.stop", payload);
  }

  function stopBot(botId: "anna" | string) {
    const time = nowHHMM();
    const ts = nowHHMMSS();
    if (botId === "anna") {
      clearConvStreaming("anna");
      globalState.update((g) => ({
        ...g,
        messages: [
          ...g.messages,
          {
            id: uid("msg"),
            kind: "system",
            sender: "SYSTEM",
            subtag: "targeted-stop",
            time,
            text: "已单点强制停止 ANNA 全局主控当前流式推理（各项目与子代理保持正常运行）。",
            createdAt: Date.now(),
          },
        ],
      }));
      client.sendRpc("bot.stop", { botId: "anna" });
      return;
    }

    clearConvStreaming(`project:${botId}`);
    const stoppedProj = projects().find((p) => p.id === botId);
    if (stoppedProj) {
      if (stoppedProj.huddle?.meetingId) {
        clearConvStreaming(`meeting:${stoppedProj.huddle.meetingId}`);
      }
      for (const a of stoppedProj.agents) {
        if (a.status === "running") clearConvStreaming(`subagent:${a.id}`);
      }
    }
    projects.update((list) =>
      list.map((p) => {
        if (p.id !== botId) return p;
        return {
          ...p,
          messages: [
            ...p.messages,
            {
              id: uid("msg"),
              kind: "system",
              sender: "SYSTEM",
              subtag: "targeted-stop",
              time,
              text: `已单点强制停止 ${p.name} 及其运行中任务（其余项目不受影响）。`,
              createdAt: Date.now(),
            },
          ],
          agents: p.agents.map((a) =>
            a.status === "running"
              ? {
                  ...a,
                  status: "waiting",
                  logs: [
                    ...a.logs,
                    {
                      id: uid("log"),
                      ts,
                      tag: "warn",
                      msg: `[STOP] 所属项目 (${p.name}) 已触发单点强制停止`,
                    },
                  ],
                }
              : a,
          ),
        };
      }),
    );
    client.sendRpc("bot.stop", { botId });
  }

  // -------------------------------------------------------------------------
  // Archive / Restore / Delete for Regular Bots & Sub-Agents
  // (ANNA Global Orchestrator is NEVER archivable or deletable!)
  // -------------------------------------------------------------------------
  function togglePinProject(projectId: string, explicitPinned?: boolean): boolean {
    if (!projectId || projectId === "anna") return false;
    const target = projects().find((p) => p.id === projectId);
    if (!target) return false;
    const nextPinned =
      typeof explicitPinned === "boolean" ? explicitPinned : !Boolean(target.pinned);
    const nextPinnedAt = nextPinned ? Date.now() : null;
    serverAuthoritativePinIds.add(projectId);
    if (nextPinned && nextPinnedAt !== null) {
      pinnedProjectsFallback.set(projectId, nextPinnedAt);
    } else {
      pinnedProjectsFallback.delete(projectId);
    }
    persistProjectPinMap();
    projects.update((list) =>
      list.map((p) =>
        p.id === projectId ? { ...p, pinned: nextPinned, pinnedAt: nextPinnedAt } : p,
      ),
    );
    const rpcPayload = {
      projectId,
      pinned: nextPinned,
      pinnedAt: nextPinnedAt,
    };
    demoEchoRpc("project.update", rpcPayload);
    client.sendRpc("project.update", rpcPayload);
    return nextPinned;
  }

  function archiveProjectBot(projectId: string) {
    if (!projectId || projectId === "anna") return;
    batch(() => {
      projects.update((list) =>
        list.map((p) => (p.id === projectId ? { ...p, archived: true } : p)),
      );
      if (briefingProjectFilter() === projectId) {
        briefingProjectFilter.set(null);
      }
      if (activeProjectId() === projectId) {
        const nextActive = projects().find((p) => p.id !== projectId && !p.archived);
        if (nextActive) {
          activeProjectId.set(nextActive.id);
        }
        talkLevel.set("global");
      }
    });
    client.sendRpc("bot.archive", { projectId });
  }

  function restoreProjectBot(projectId: string) {
    if (!projectId || projectId === "anna") return;
    batch(() => {
      projects.update((list) =>
        list.map((p) => (p.id === projectId ? { ...p, archived: false } : p)),
      );
      activeProjectId.set(projectId);
      talkLevel.set("global");
      briefingProjectFilter.set(projectId);
      rightView.set({ kind: "overview" });
      setRightPaneOpenAnimated(true);
    });
    client.sendRpc("bot.restore", { projectId });
  }

  function deleteProjectBot(projectId: string): boolean {
    if (!projectId || projectId === "anna") return false;
    const current = projects();
    if (current.length <= 1) return false;
    const remaining = current.filter((p) => p.id !== projectId);
    if (remaining.length === current.length) return false;
    batch(() => {
      projects.set(remaining);
      if (briefingProjectFilter() === projectId) {
        briefingProjectFilter.set(null);
      }
      if (activeProjectId() === projectId) {
        const nextActive = remaining.find((p) => !p.archived) ?? remaining[0];
        if (nextActive) {
          activeProjectId.set(nextActive.id);
        }
        talkLevel.set("global");
      }
    });
    client.sendRpc("bot.delete", { projectId });
    return true;
  }

  function archiveSubAgent(projectId: string, agentId: string) {
    batch(() => {
      updateProject(projectId, (p) => {
        const nextAgents = p.agents.map((a) =>
          a.id === agentId ? { ...a, archived: true } : a,
        );
        const remainingVisible = nextAgents.filter((a) => !a.discarded && !a.archived);
        const nextSelected =
          p.selectedAgentId === agentId
            ? (remainingVisible[0]?.id ?? "")
            : p.selectedAgentId;
        return {
          ...p,
          selectedAgentId: nextSelected,
          agents: nextAgents,
        };
      });
      if (
        talkLevel() === "agent" &&
        activeProjectId() === projectId &&
        activeVisibleAgents().length === 0
      ) {
        talkLevel.set("global");
      }
    });
    const payload = { projectId, agentId };
    demoEchoRpc("subagent.archive", payload);
    client.sendRpc("subagent.archive", payload);
  }

  function restoreSubAgent(projectId: string, agentId: string) {
    batch(() => {
      updateProject(projectId, (p) => ({
        ...p,
        selectedAgentId: agentId,
        selectedFileIdx: 0,
        agents: p.agents.map((a) =>
          a.id === agentId ? { ...a, archived: false } : a,
        ),
      }));
      activeProjectId.set(projectId);
      talkLevel.set("agent");
      centerTab.set("chat");
    });
    client.sendRpc("subagent.restore", { projectId, agentId });
  }

  // ---- Lazy offline/demo simulator (registered only in App.demo.tsx, never bundled in production App.tsx) ----
  let cachedDemoSimulator: ReturnType<
    NonNullable<NonNullable<typeof demoFixtures>["createDemoStoreSimulator"]>
  > | null = null;

  function getDemoSimulator() {
    if (cachedDemoSimulator) return cachedDemoSimulator;
    const factory = demoFixtures?.createDemoStoreSimulator;
    if (!factory) return null;
    cachedDemoSimulator = factory({
      demoEchoRpc,
      remoteConfig,
      remoteDevices,
      remotePeers,
      remotePeerSnapshots,
      remotePeerOverviews,
      remoteActivePairing,
      remoteError,
      fastshStatus,
      fastshDoctorResult,
      fastshLastReloadResult,
      fastshError,
      cargoToolStatus,
      cargoToolError,
      mcpServers,
      mcpError,
      projects,
      taskCards,
      releases,
      upsertMcpServerInStore,
      upsertReleaseInSignal,
    });
    return cachedDemoSimulator;
  }

  // ---- Remote Control, Relay & Cross-Machine Peers (11 remote.* RPCs) ----
  const isRemoteLive = () => !isDemoMode && connectionState() === "connected";

  async function getRemoteConfig(): Promise<RemoteHostConfigDTO> {
    if (!isRemoteLive()) return remoteConfig();
    try {
      const res = await client.callRpc<{ config: RemoteHostConfigDTO }>("remote.getConfig", {});
      if (res?.config) {
        remoteConfig.set(res.config);
        remoteError.set(null);
        return res.config;
      }
      return remoteConfig();
    } catch (err) {
      remoteError.set(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  async function updateRemoteConfig(patch: RemoteUpdateConfigInput): Promise<RemoteHostConfigDTO> {
    const cleanPatch: Record<string, unknown> = {};
    if (patch.hostName !== undefined) cleanPatch.hostName = patch.hostName;
    if (patch.lanEnabled !== undefined) cleanPatch.lanEnabled = patch.lanEnabled;
    if (patch.lanPort !== undefined) cleanPatch.lanPort = patch.lanPort;
    if (patch.relayEnabled !== undefined) cleanPatch.relayEnabled = patch.relayEnabled;
    if (patch.relayUrl !== undefined) cleanPatch.relayUrl = patch.relayUrl;
    if (patch.relayUrls !== undefined) cleanPatch.relayUrls = patch.relayUrls;
    if (patch.preferredRelayUrl !== undefined) cleanPatch.preferredRelayUrl = patch.preferredRelayUrl;
    if (patch.relaySecret !== undefined) cleanPatch.relaySecret = patch.relaySecret;

    if (!isRemoteLive()) {
      return getDemoSimulator()?.updateRemoteConfig(patch) ?? remoteConfig();
    }

    try {
      const res = await client.callRpc<{ config: RemoteHostConfigDTO }>(
        "remote.updateConfig",
        cleanPatch,
      );
      if (res?.config) {
        remoteConfig.set(res.config);
        remoteError.set(null);
        return res.config;
      }
      return remoteConfig();
    } catch (err) {
      remoteError.set(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  async function createRemotePairing(options?: { ttlMs?: number }): Promise<PairingPayloadDTO> {
    if (!isRemoteLive()) {
      const sim = getDemoSimulator();
      if (sim) return sim.createRemotePairing(options);
      throw new Error("Remote pairing unavailable offline");
    }

    try {
      const params: Record<string, unknown> = {};
      if (typeof options?.ttlMs === "number") params.ttlMs = options.ttlMs;
      const res = await client.callRpc<{ pairing: PairingPayloadDTO }>(
        "remote.createPairing",
        params,
      );
      remoteActivePairing.set(res.pairing);
      remoteError.set(null);
      return res.pairing;
    } catch (err) {
      remoteError.set(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  async function exchangeRemotePairing(input: {
    pairingCode: string;
    deviceName?: string;
    deviceType?: "mobile" | "desktop";
  }): Promise<PairingExchangeResultDTO> {
    if (!isRemoteLive()) {
      const sim = getDemoSimulator();
      if (sim) return sim.exchangeRemotePairing(input);
      throw new Error("Remote pairing exchange unavailable offline");
    }

    const res = await client.callRpc<PairingExchangeResultDTO>("remote.exchangePairing", {
      pairingCode: input.pairingCode,
      ...(input.deviceName ? { deviceName: input.deviceName } : {}),
      ...(input.deviceType ? { deviceType: input.deviceType } : {}),
    });
    return res;
  }

  async function listRemoteDevices(options?: { includeRevoked?: boolean }): Promise<PairedDeviceDTO[]> {
    if (!isRemoteLive()) return remoteDevices();
    try {
      const params: Record<string, unknown> = {};
      if (options?.includeRevoked !== undefined) params.includeRevoked = options.includeRevoked;
      const res = await client.callRpc<{ devices: PairedDeviceDTO[] }>(
        "remote.listDevices",
        params,
      );
      const list = Array.isArray(res?.devices) ? res.devices : [];
      remoteDevices.set(list);
      remoteError.set(null);
      return list;
    } catch (err) {
      remoteError.set(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  async function revokeRemoteDevice(deviceId: string): Promise<{
    revoked: true;
    deviceId: string;
    devices: PairedDeviceDTO[];
  }> {
    if (!isRemoteLive()) {
      const sim = getDemoSimulator();
      if (sim) return sim.revokeRemoteDevice(deviceId);
      return { revoked: true, deviceId, devices: remoteDevices() };
    }

    try {
      const res = await client.callRpc<{
        revoked: true;
        deviceId: string;
        devices: PairedDeviceDTO[];
      }>("remote.revokeDevice", { deviceId });
      if (Array.isArray(res?.devices)) {
        remoteDevices.set(res.devices);
        remoteConfig.update((c) => ({
          ...c,
          pairedDevicesCount: res.devices.filter((d) => d.revokedAt === null).length,
        }));
      }
      remoteError.set(null);
      return res;
    } catch (err) {
      remoteError.set(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  async function listRemotePeers(): Promise<RemotePeerDTO[]> {
    if (!isRemoteLive()) return remotePeers();
    try {
      const res = await client.callRpc<{ peers: RemotePeerDTO[] }>("remote.listPeers", {});
      const list = Array.isArray(res?.peers) ? res.peers : [];
      remotePeers.set(list);
      remoteError.set(null);
      if (list.some((p) => normalizeRemotePeerDisplayPrefs(p.displayPrefs).mergeBriefing)) {
        void fetchRemotePeerBriefings({ refresh: false });
      } else if (untracked(remotePeerBriefings).length > 0) {
        remotePeerBriefings.set([]);
      }
      return list;
    } catch (err) {
      remoteError.set(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  async function addRemotePeer(input: RemoteAddPeerInput): Promise<{
    peer: RemotePeerDTO;
    peers: RemotePeerDTO[];
  }> {
    if (!isRemoteLive()) {
      const sim = getDemoSimulator();
      if (sim) return sim.addRemotePeer(input);
      throw new Error("Adding remote peer unavailable offline");
    }

    try {
      const params: Record<string, unknown> = {};
      if (input.hostId?.trim()) params.hostId = input.hostId.trim();
      if (input.hostName?.trim()) params.hostName = input.hostName.trim();
      if (input.customName?.trim()) params.customName = input.customName.trim();
      if (input.connectionMode) params.connectionMode = input.connectionMode;
      if (input.lanUrl !== undefined) params.lanUrl = input.lanUrl?.trim() || null;
      if (input.relayUrl !== undefined) params.relayUrl = input.relayUrl?.trim() || null;
      if (input.deviceToken?.trim()) params.deviceToken = input.deviceToken.trim();
      if (input.pairingCode?.trim()) params.pairingCode = input.pairingCode.trim();
      if (input.autoConnect !== undefined) params.autoConnect = input.autoConnect;

      const res = await client.callRpc<{ peer: RemotePeerDTO; peers: RemotePeerDTO[] }>(
        "remote.addPeer",
        params,
        20_000,
      );
      if (Array.isArray(res?.peers)) {
        remotePeers.set(res.peers);
      }
      remoteError.set(null);
      return res;
    } catch (err) {
      remoteError.set(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  async function renameRemotePeer(
    peerId: string,
    customName: string | null,
  ): Promise<{ peer: RemotePeerDTO; peers: RemotePeerDTO[] }> {
    if (!isRemoteLive()) {
      const sim = getDemoSimulator();
      if (sim) return sim.renameRemotePeer(peerId, customName);
      throw new Error("Renaming remote peer unavailable offline");
    }

    try {
      const normalized = typeof customName === "string" && customName.trim() ? customName.trim() : null;
      const res = await client.callRpc<{ peer: RemotePeerDTO; peers: RemotePeerDTO[] }>(
        "remote.renamePeer",
        { peerId, customName: normalized },
      );
      if (Array.isArray(res?.peers)) {
        remotePeers.set(res.peers);
      }
      remoteError.set(null);
      return res;
    } catch (err) {
      remoteError.set(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  async function removeRemotePeer(peerId: string): Promise<{
    removed: true;
    peerId: string;
    peers: RemotePeerDTO[];
  }> {
    if (!isRemoteLive()) {
      const sim = getDemoSimulator();
      if (sim) return sim.removeRemotePeer(peerId);
      return { removed: true, peerId, peers: remotePeers() };
    }

    try {
      const res = await client.callRpc<{
        removed: true;
        peerId: string;
        peers: RemotePeerDTO[];
      }>("remote.removePeer", { peerId });
      if (Array.isArray(res?.peers)) {
        remotePeers.set(res.peers);
      }
      remotePeerSnapshots.update((map) => {
        const copy = { ...map };
        delete copy[peerId];
        return copy;
      });
      remotePeerOverviews.update((map) => {
        if (!map[peerId]) return map;
        const copy = { ...map };
        delete copy[peerId];
        return copy;
      });
      remotePeerMainChats.update((map) => {
        if (!map[peerId]) return map;
        const copy = { ...map };
        delete copy[peerId];
        return copy;
      });
      remotePeerMainChatStreams.update((map) => {
        if (!map[peerId]) return map;
        const copy = { ...map };
        delete copy[peerId];
        return copy;
      });
      if (untracked(activeRemotePeerCenterId) === peerId) {
        activeRemotePeerCenterId.set(null);
      }
      remotePeerBriefings.update((list) => list.filter((b) => b.peerId !== peerId));
      remoteError.set(null);
      return res;
    } catch (err) {
      remoteError.set(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  async function sendToRemotePeer(input: RemoteSendToPeerInput): Promise<RemotePeerSendResultDTO> {
    if (!isRemoteLive()) {
      const sim = getDemoSimulator();
      if (sim) return sim.sendToRemotePeer(input);
      throw new Error("Sending to remote peer unavailable offline");
    }

    try {
      const params: Record<string, unknown> = {
        peerId: input.peerId,
        text: input.text,
        channel: input.channel ?? "anna",
      };
      if (input.projectId) params.projectId = input.projectId;
      if (input.subAgentId) params.subAgentId = input.subAgentId;
      if (input.deliveryMode) params.deliveryMode = input.deliveryMode;

      const res = await client.callRpc<RemotePeerSendResultDTO>(
        "remote.sendToPeer",
        params,
        20_000,
      );
      remoteError.set(null);
      return res;
    } catch (err) {
      remoteError.set(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  async function getRemotePeerSnapshot(
    peerId: string,
    refresh = true,
  ): Promise<RemotePeerSnapshotDTO> {
    if (!isRemoteLive()) {
      const sim = getDemoSimulator();
      if (sim) return sim.getRemotePeerSnapshot(peerId);
      throw new Error("Remote peer snapshot unavailable offline");
    }

    try {
      const res = await client.callRpc<{ snapshot: RemotePeerSnapshotDTO }>(
        "remote.getPeerSnapshot",
        { peerId, refresh },
        20_000,
      );
      if (res?.snapshot) {
        remotePeerSnapshots.update((map) => ({ ...map, [peerId]: res.snapshot }));
      }
      remoteError.set(null);
      return res.snapshot;
    } catch (err) {
      remoteError.set(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  async function pingRemotePeer(peerId: string): Promise<RemotePeerPingResultDTO> {
    if (!isRemoteLive()) {
      const sim = getDemoSimulator();
      if (sim) return sim.pingRemotePeer(peerId);
      const existing = remotePeers().find((p) => p.id === peerId);
      if (!existing) throw new Error(`Remote peer not found: ${peerId}`);
      return { peer: existing, ok: false, latencyMs: null, error: "Daemon offline" };
    }

    try {
      const res = await client.callRpc<RemotePeerPingResultDTO>(
        "remote.pingPeer",
        { peerId },
        15_000,
      );
      if (res?.peer) {
        remotePeers.update((list) => list.map((p) => (p.id === peerId ? res.peer : p)));
      }
      remoteError.set(null);
      return res;
    } catch (err) {
      remoteError.set(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  async function getRemotePeerOverview(
    peerId: string,
    refresh = true,
  ): Promise<RemotePeerOverviewDTO> {
    if (!isRemoteLive()) {
      const sim = getDemoSimulator();
      if (sim) return sim.getRemotePeerOverview(peerId);
      throw new Error("Remote peer overview unavailable offline");
    }

    try {
      const res = await client.callRpc<{ overview: RemotePeerOverviewDTO }>(
        "remote.getPeerOverview",
        { peerId, refresh },
        20_000,
      );
      if (res?.overview) {
        const ov = res.overview;
        remotePeerOverviews.update((map) => ({ ...map, [peerId]: ov }));
        remotePeers.update((list) =>
          list.map((p) =>
            p.id === peerId
              ? {
                  ...p,
                  status: ov.status,
                  activeTransport: ov.activeTransport ?? p.activeTransport,
                  latencyMs: ov.health.latencyMs ?? p.latencyMs,
                  remoteVersion: ov.health.version ?? p.remoteVersion,
                  projectCount: ov.projects.length,
                  activeWorkerCount: ov.activeWorkersCount,
                  activeWorkersCount: ov.activeWorkersCount,
                }
              : p,
          ),
        );
      }
      remoteError.set(null);
      return res.overview;
    } catch (err) {
      remoteError.set(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  async function sendRemotePeerPrompt(
    input: RemoteSendPromptInput,
  ): Promise<RemotePeerPromptResultDTO> {
    const prompt = input.prompt.trim();
    if (!prompt) {
      return { ok: false, peerId: input.peerId, error: "Prompt is empty" };
    }
    if (!isRemoteLive()) {
      const sim = getDemoSimulator();
      if (sim) return sim.sendRemotePeerPrompt({ ...input, prompt });
      throw new Error("Sending prompt to remote peer unavailable offline");
    }

    try {
      const params: Record<string, unknown> = {
        peerId: input.peerId,
        prompt,
      };
      if (input.projectId) params.projectId = input.projectId;
      if (input.subAgentId) params.subAgentId = input.subAgentId;
      if (input.channel) params.channel = input.channel;
      if (input.deliveryMode) params.deliveryMode = input.deliveryMode;

      const res = await client.callRpc<RemotePeerPromptResultDTO>(
        "remote.sendPrompt",
        params,
        20_000,
      );
      remoteError.set(null);
      return res;
    } catch (err) {
      remoteError.set(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  async function updateRemotePeerPrefs(
    peerId: string,
    patch: Partial<RemotePeerDisplayPrefs>,
  ): Promise<{ peer: RemotePeerDTO; peers: RemotePeerDTO[] }> {
    const pid = peerId.trim();
    if (!pid) {
      throw new Error("peerId is required");
    }
    const applyLocalPrefRouting = (updatedPeer: RemotePeerDTO) => {
      const nextPrefs = normalizeRemotePeerDisplayPrefs(updatedPeer.displayPrefs);
      if (patch.displayTarget === "center") {
        const rv = untracked(rightView);
        if (rv.kind === "remote_peer" && rv.peerId === pid) {
          batch(() => {
            activeRemotePeerCenterId.set(pid);
            centerTab.set("chat");
            rightView.set({ kind: "overview" });
          });
        }
      } else if (patch.displayTarget === "right") {
        if (untracked(activeRemotePeerCenterId) === pid) {
          batch(() => {
            activeRemotePeerCenterId.set(null);
            rightView.set({ kind: "remote_peer", peerId: pid });
            setRightPaneOpenAnimated(true);
          });
        }
      }
      if (patch.mergeBriefing !== undefined) {
        const anyMerged = untracked(remotePeers).some(
          (p) => normalizeRemotePeerDisplayPrefs(p.displayPrefs).mergeBriefing,
        );
        if (!anyMerged) {
          remotePeerBriefings.set([]);
        } else if (nextPrefs.mergeBriefing || isRemoteLive()) {
          void fetchRemotePeerBriefings({ refresh: true });
        } else {
          remotePeerBriefings.update((list) => list.filter((b) => b.peerId !== pid));
        }
      }
    };

    if (!isRemoteLive()) {
      let updatedPeer: RemotePeerDTO | null = null;
      const nextPeers = untracked(remotePeers).map((p) => {
        if (p.id !== pid) return p;
        const merged = normalizeRemotePeerDisplayPrefs({
          ...normalizeRemotePeerDisplayPrefs(p.displayPrefs),
          ...patch,
        });
        updatedPeer = { ...p, displayPrefs: merged };
        return updatedPeer;
      });
      if (!updatedPeer) {
        throw new Error(`Remote peer not found: ${pid}`);
      }
      remotePeers.set(nextPeers);
      applyLocalPrefRouting(updatedPeer);
      return { peer: updatedPeer, peers: nextPeers };
    }

    try {
      const params: Record<string, unknown> = { peerId: pid };
      if (patch.onlyMainChat !== undefined) params.onlyMainChat = patch.onlyMainChat;
      if (patch.mergeBriefing !== undefined) params.mergeBriefing = patch.mergeBriefing;
      if (patch.displayTarget !== undefined) params.displayTarget = patch.displayTarget;
      const res = await client.callRpc<{ peer: RemotePeerDTO; peers: RemotePeerDTO[] }>(
        "remote.updatePeerPrefs",
        params,
        15_000,
      );
      if (Array.isArray(res?.peers)) {
        remotePeers.set(res.peers);
      } else if (res?.peer) {
        remotePeers.update((list) => list.map((p) => (p.id === pid ? res.peer : p)));
      }
      if (res?.peer) {
        applyLocalPrefRouting(res.peer);
      }
      remoteError.set(null);
      return res;
    } catch (err) {
      remoteError.set(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  async function getRemotePeerMainChat(
    peerId: string,
    opts?: { limit?: number; beforeSeqId?: number; refresh?: boolean },
  ): Promise<RemotePeerMainChatDTO> {
    const pid = peerId.trim();
    if (!isRemoteLive()) {
      const existing = untracked(remotePeerMainChats)[pid];
      if (existing) return existing;
      const peer = untracked(remotePeers).find((p) => p.id === pid);
      const fallback: RemotePeerMainChatDTO = {
        peerId: pid,
        hostId: peer?.hostId ?? "",
        hostName: peer?.hostName ?? "Remote Host",
        customName: peer?.customName ?? null,
        status: peer?.status ?? "offline",
        activeTransport: peer?.activeTransport ?? null,
        ok: peer?.status === "online",
        degraded: peer?.status !== "online",
        error: peer?.status === "online" ? null : "Daemon offline",
        fetchedAt: Date.now(),
        latencyMs: peer?.latencyMs ?? null,
        annaStatus: "idle",
        busy: false,
        queuedCount: 0,
        messages: [],
        hasMore: false,
      };
      remotePeerMainChats.update((map) => ({ ...map, [pid]: fallback }));
      return fallback;
    }

    try {
      const params: Record<string, unknown> = { peerId: pid };
      if (opts?.limit !== undefined) params.limit = opts.limit;
      if (opts?.beforeSeqId !== undefined) params.beforeSeqId = opts.beforeSeqId;
      if (opts?.refresh !== undefined) params.refresh = opts.refresh;
      const res = await client.callRpc<{ chat: RemotePeerMainChatDTO }>(
        "remote.getPeerMainChat",
        params,
        20_000,
      );
      if (res?.chat) {
        remotePeerMainChats.update((map) => ({ ...map, [pid]: res.chat }));
      }
      remoteError.set(null);
      return res.chat;
    } catch (err) {
      remoteError.set(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  async function fetchRemotePeerBriefings(opts?: {
    peerId?: string;
    refresh?: boolean;
    timeoutMs?: number;
  }): Promise<RemotePeerBriefingResultDTO> {
    const targetPeerId = opts?.peerId?.trim() || undefined;
    const mergedPeers = untracked(remotePeers).filter(
      (p) => normalizeRemotePeerDisplayPrefs(p.displayPrefs).mergeBriefing,
    );
    if (!targetPeerId && mergedPeers.length === 0) {
      if (untracked(remotePeerBriefings).length > 0) {
        remotePeerBriefings.set([]);
      }
      remotePeerBriefingError.set(null);
      return { briefing: null, peers: [], fetchedAt: Date.now() };
    }
    if (!isRemoteLive()) {
      const existing = untracked(remotePeerBriefings);
      const filtered = targetPeerId
        ? existing.filter((b) => b.peerId === targetPeerId)
        : existing.filter((b) => mergedPeers.some((p) => p.id === b.peerId));
      return {
        briefing: filtered[0] ?? null,
        peers: filtered,
        fetchedAt: Date.now(),
      };
    }

    remotePeerBriefingLoading.set(true);
    remotePeerBriefingError.set(null);
    try {
      const params: Record<string, unknown> = {
        refresh: opts?.refresh ?? true,
      };
      if (targetPeerId) params.peerId = targetPeerId;
      if (opts?.timeoutMs !== undefined) params.timeoutMs = opts.timeoutMs;
      const res = await client.callRpc<RemotePeerBriefingResultDTO>(
        "remote.getPeerBriefing",
        params,
        15_000,
      );
      const list = Array.isArray(res?.peers) ? res.peers : [];
      if (targetPeerId) {
        remotePeerBriefings.update((cur) => {
          const next = cur.filter((b) => b.peerId !== targetPeerId);
          return [...next, ...list];
        });
      } else {
        remotePeerBriefings.set(list);
      }
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      remotePeerBriefingError.set(msg);
      return { briefing: null, peers: untracked(remotePeerBriefings), fetchedAt: Date.now() };
    } finally {
      remotePeerBriefingLoading.set(false);
    }
  }

  function setProjectPlan(
    projectId: string,
    plan: ExecutionPlanDTO | null,
    steps: PlanStepDTO[] = [],
  ) {
    if (!projectId) return;
    if (plan && plan.status === "active") {
      projectPlans.update((map) => ({ ...map, [projectId]: { plan, steps } }));
    } else {
      projectPlans.update((map) => {
        if (!map[projectId]) return map;
        const copy = { ...map };
        delete copy[projectId];
        return copy;
      });
    }
  }

  async function refreshProjectPlans(projectIds?: string[]): Promise<void> {
    if (!isRemoteLive()) return;
    const targets = (
      projectIds && projectIds.length > 0
        ? projectIds
        : activeProjects()
            .slice(0, 12)
            .map((p) => p.id)
    ).filter(Boolean);
    if (targets.length === 0) return;
    await Promise.allSettled(
      targets.map(async (projectId) => {
        try {
          const res = await client.callRpc<{
            project?: { activePlan?: ExecutionPlanDTO | null; planSteps?: PlanStepDTO[] };
          }>("project.get", { projectId });
          if (res?.project) {
            setProjectPlan(
              projectId,
              res.project.activePlan ?? null,
              Array.isArray(res.project.planSteps) ? res.project.planSteps : [],
            );
          }
        } catch {
          // Non-fatal: plans also stream live via `plan.updated`
        }
      }),
    );
  }

  let remoteLastFetchedAt = 0;

  async function refreshRemoteState(options?: { force?: boolean; staleTimeMs?: number }): Promise<void> {
    if (!isRemoteLive()) return;
    const ttl = options?.staleTimeMs ?? SETTINGS_RPC_SWR_MS;
    if (!options?.force && ttl > 0 && remoteLastFetchedAt > 0 && Date.now() - remoteLastFetchedAt < ttl) {
      return;
    }
    remoteLoading.set(true);
    try {
      await Promise.allSettled([
        getRemoteConfig(),
        listRemoteDevices(),
        listRemotePeers(),
      ]);
      remoteLastFetchedAt = Date.now();
    } finally {
      remoteLoading.set(false);
    }
  }

  // ---- FastSH Windows Worker MCP (7 fastsh.* RPCs) ----
  const isFastshLive = () => !isDemoMode && connectionState() === "connected";
  let fastshLastFetchedAt = 0;

  async function getFastshStatus(options?: {
    silent?: boolean;
    force?: boolean;
    forceRefresh?: boolean;
    checkUpdate?: boolean;
    staleTimeMs?: number;
  }): Promise<FastshStatus> {
    const rpcParams: FastshGetStatusParams = {};
    if (options?.forceRefresh) rpcParams.forceRefresh = true;
    if (options?.checkUpdate !== undefined) rpcParams.checkUpdate = options.checkUpdate;

    if (!isFastshLive()) {
      demoEchoRpc("fastsh.getStatus", rpcParams as Record<string, unknown>);
      if (options?.forceRefresh) {
        return getDemoSimulator()?.checkFastshUpdate() ?? fastshStatus();
      }
      return fastshStatus();
    }
    const silent = Boolean(options?.silent);
    const force = Boolean(options?.force || options?.forceRefresh);
    const ttl = options?.staleTimeMs ?? SETTINGS_RPC_SWR_MS;
    if (!force && !silent && ttl > 0 && fastshLastFetchedAt > 0 && Date.now() - fastshLastFetchedAt < ttl) {
      return fastshStatus();
    }
    if (!silent) fastshLoading.set(true);
    if (options?.forceRefresh) fastshCheckingUpdate.set(true);
    try {
      const res = await client.callRpc<FastshStatus>("fastsh.getStatus", { ...rpcParams });
      if (res) {
        fastshStatus.set(res);
        fastshError.set(res.lastError ?? null);
        fastshLastFetchedAt = Date.now();
        return res;
      }
      return fastshStatus();
    } catch (err) {
      if (!silent) {
        fastshError.set(err instanceof Error ? err.message : String(err));
        throw err;
      }
      return fastshStatus();
    } finally {
      if (!silent) fastshLoading.set(false);
      if (options?.forceRefresh) fastshCheckingUpdate.set(false);
    }
  }

  async function setFastshConfig(patch: FastshSetConfigPatch): Promise<FastshStatus> {
    if (!isFastshLive()) {
      return getDemoSimulator()?.setFastshConfig(patch) ?? fastshStatus();
    }

    fastshLoading.set(true);
    try {
      const res = await client.callRpc<FastshStatus>("fastsh.setConfig", { ...patch });
      if (res) {
        fastshStatus.set(res);
        fastshError.set(res.lastError ?? null);
        return res;
      }
      return fastshStatus();
    } catch (err) {
      fastshError.set(err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      fastshLoading.set(false);
    }
  }

  async function installFastsh(options?: { autoEnable?: boolean }): Promise<FastshInstallResult> {
    const autoEnable = options?.autoEnable ?? true;
    fastshInstalling.set(true);
    fastshError.set(null);
    try {
      if (!isFastshLive()) {
        const sim = getDemoSimulator();
        if (sim) return sim.installFastsh(autoEnable);
        throw new Error("FastSH installation unavailable offline");
      }

      const res = await client.callRpc<FastshInstallResult>(
        "fastsh.install",
        { autoEnable },
        120_000,
      );
      if (res?.status) {
        fastshStatus.set(res.status);
        fastshError.set(res.status.lastError ?? null);
      }
      return res;
    } catch (err) {
      fastshError.set(err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      fastshInstalling.set(false);
    }
  }

  async function updateFastsh(options?: { autoEnable?: boolean }): Promise<FastshUpdateResult> {
    fastshUpdating.set(true);
    fastshError.set(null);
    try {
      if (!isFastshLive()) {
        const sim = getDemoSimulator();
        if (sim) return sim.updateFastsh(options?.autoEnable);
        throw new Error("FastSH update unavailable offline");
      }

      const params =
        options?.autoEnable !== undefined ? { autoEnable: options.autoEnable } : {};
      const res = await client.callRpc<FastshUpdateResult>("fastsh.update", params, 120_000);
      if (res?.status) {
        fastshStatus.set(res.status);
        fastshError.set(res.status.lastError ?? null);
        fastshLastFetchedAt = Date.now();
      }
      return res;
    } catch (err) {
      fastshError.set(err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      fastshUpdating.set(false);
    }
  }

  async function uninstallFastsh(): Promise<FastshStatus> {
    fastshLoading.set(true);
    fastshError.set(null);
    try {
      if (!isFastshLive()) {
        return getDemoSimulator()?.uninstallFastsh() ?? fastshStatus();
      }

      const res = await client.callRpc<FastshStatus>("fastsh.uninstall", {});
      if (res) {
        fastshStatus.set(res);
        fastshError.set(res.lastError ?? null);
        fastshDoctorResult.set(null);
        return res;
      }
      return fastshStatus();
    } catch (err) {
      fastshError.set(err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      fastshLoading.set(false);
    }
  }

  async function runFastshDoctor(): Promise<FastshDoctorResult> {
    fastshDoctorLoading.set(true);
    fastshError.set(null);
    try {
      if (!isFastshLive()) {
        const sim = getDemoSimulator();
        if (sim) return sim.runFastshDoctor();
        return {
          ok: false,
          exitCode: -1,
          output: "",
          binaryPath: fastshStatus().binaryPath,
          error: "FastSH doctor unavailable offline.",
        };
      }

      const res = await client.callRpc<FastshDoctorResult>("fastsh.doctor", {}, 15_000);
      fastshDoctorResult.set(res);
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      fastshError.set(msg);
      const fallback: FastshDoctorResult = {
        ok: false,
        exitCode: -1,
        output: "",
        binaryPath: fastshStatus().binaryPath,
        error: msg,
      };
      fastshDoctorResult.set(fallback);
      return fallback;
    } finally {
      fastshDoctorLoading.set(false);
    }
  }

  async function reloadFastshIdleWorkers(): Promise<FastshReloadIdleWorkersResult> {
    fastshReloading.set(true);
    fastshError.set(null);
    try {
      if (!isFastshLive()) {
        const sim = getDemoSimulator();
        if (sim) return sim.reloadFastshIdleWorkers();
        return {
          configHash: fastshStatus().configHash,
          reloadedIdleWorkers: 0,
          pendingRunningWorkers: fastshStatus().pendingRunningWorkers,
        };
      }

      const res = await client.callRpc<FastshReloadIdleWorkersResult>("fastsh.reloadIdleWorkers", {});
      fastshLastReloadResult.set(res);
      fastshStatus.update((prev) => ({
        ...prev,
        configHash: res.configHash,
        reloadedIdleWorkers: res.reloadedIdleWorkers,
        pendingRunningWorkers: res.pendingRunningWorkers,
      }));
      return res;
    } catch (err) {
      fastshError.set(err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      fastshReloading.set(false);
    }
  }

  // ---- huacnlee/cargo Managed Rust Build Cache (5 tools.cargo.* RPCs) ----
  const isCargoToolLive = () => !isDemoMode && connectionState() === "connected";
  let cargoToolLastFetchedAt = 0;

  async function getCargoToolStatus(options?: {
    silent?: boolean;
    force?: boolean;
    forceRefresh?: boolean;
    checkUpdate?: boolean;
    staleTimeMs?: number;
  }): Promise<CargoToolStatus> {
    const rpcParams: CargoToolGetStatusParams = {};
    if (options?.forceRefresh) rpcParams.forceRefresh = true;
    if (options?.checkUpdate !== undefined) rpcParams.checkUpdate = options.checkUpdate;

    if (!isCargoToolLive()) {
      demoEchoRpc("tools.cargo.getStatus", rpcParams as Record<string, unknown>);
      if (options?.forceRefresh) {
        return getDemoSimulator()?.checkCargoToolUpdate() ?? cargoToolStatus();
      }
      return cargoToolStatus();
    }
    const silent = Boolean(options?.silent);
    const force = Boolean(options?.force || options?.forceRefresh);
    const ttl = options?.staleTimeMs ?? SETTINGS_RPC_SWR_MS;
    if (!force && !silent && ttl > 0 && cargoToolLastFetchedAt > 0 && Date.now() - cargoToolLastFetchedAt < ttl) {
      return cargoToolStatus();
    }
    if (!silent) cargoToolLoading.set(true);
    if (options?.forceRefresh) cargoToolCheckingUpdate.set(true);
    try {
      const res = await client.callRpc<CargoToolStatus>("tools.cargo.getStatus", { ...rpcParams });
      if (res) {
        cargoToolStatus.set(res);
        cargoToolError.set(res.lastError ?? null);
        cargoToolLastFetchedAt = Date.now();
        return res;
      }
      return cargoToolStatus();
    } catch (err) {
      if (!silent) {
        cargoToolError.set(err instanceof Error ? err.message : String(err));
        throw err;
      }
      return cargoToolStatus();
    } finally {
      if (!silent) cargoToolLoading.set(false);
      if (options?.forceRefresh) cargoToolCheckingUpdate.set(false);
    }
  }

  async function setCargoToolEnabled(enabled: boolean): Promise<CargoToolStatus> {
    if (!isCargoToolLive()) {
      return getDemoSimulator()?.setCargoToolEnabled(enabled) ?? cargoToolStatus();
    }
    cargoToolLoading.set(true);
    try {
      const res = await client.callRpc<CargoToolStatus>("tools.cargo.setEnabled", { enabled });
      if (res) {
        cargoToolStatus.set(res);
        cargoToolError.set(res.lastError ?? null);
        return res;
      }
      return cargoToolStatus();
    } catch (err) {
      cargoToolError.set(err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      cargoToolLoading.set(false);
    }
  }

  async function setCargoToolConfig(patch: CargoToolSetConfigPatch): Promise<CargoToolStatus> {
    if (!isCargoToolLive()) {
      return getDemoSimulator()?.setCargoToolConfig(patch) ?? cargoToolStatus();
    }
    cargoToolLoading.set(true);
    try {
      const res = await client.callRpc<CargoToolStatus>("tools.cargo.setConfig", { ...patch });
      if (res) {
        cargoToolStatus.set(res);
        cargoToolError.set(res.lastError ?? null);
        return res;
      }
      return cargoToolStatus();
    } catch (err) {
      cargoToolError.set(err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      cargoToolLoading.set(false);
    }
  }

  async function installCargoTool(options?: { autoEnable?: boolean }): Promise<CargoToolInstallResult> {
    const autoEnable = options?.autoEnable ?? false;
    cargoToolInstalling.set(true);
    cargoToolError.set(null);
    try {
      if (!isCargoToolLive()) {
        const sim = getDemoSimulator();
        if (sim) return sim.installCargoTool(autoEnable);
        throw new Error("huacnlee/cargo installation unavailable offline");
      }
      const res = await client.callRpc<CargoToolInstallResult>(
        "tools.cargo.install",
        { autoEnable },
        150_000,
      );
      if (res?.status) {
        cargoToolStatus.set(res.status);
        cargoToolError.set(res.status.lastError ?? null);
        cargoToolLastFetchedAt = Date.now();
      }
      return res;
    } catch (err) {
      cargoToolError.set(err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      cargoToolInstalling.set(false);
    }
  }

  async function updateCargoTool(options?: { autoEnable?: boolean }): Promise<CargoToolUpdateResult> {
    cargoToolUpdating.set(true);
    cargoToolError.set(null);
    try {
      if (!isCargoToolLive()) {
        const sim = getDemoSimulator();
        if (sim) return sim.updateCargoTool(options?.autoEnable);
        throw new Error("huacnlee/cargo update unavailable offline");
      }
      const params = options?.autoEnable !== undefined ? { autoEnable: options.autoEnable } : {};
      const res = await client.callRpc<CargoToolUpdateResult>("tools.cargo.update", params, 150_000);
      if (res?.status) {
        cargoToolStatus.set(res.status);
        cargoToolError.set(res.status.lastError ?? null);
        cargoToolLastFetchedAt = Date.now();
      }
      return res;
    } catch (err) {
      cargoToolError.set(err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      cargoToolUpdating.set(false);
    }
  }

  async function uninstallCargoTool(): Promise<CargoToolStatus> {
    cargoToolLoading.set(true);
    cargoToolError.set(null);
    try {
      if (!isCargoToolLive()) {
        return getDemoSimulator()?.uninstallCargoTool() ?? cargoToolStatus();
      }
      const res = await client.callRpc<CargoToolStatus>("tools.cargo.uninstall", {});
      if (res) {
        cargoToolStatus.set(res);
        cargoToolError.set(res.lastError ?? null);
        return res;
      }
      return cargoToolStatus();
    } catch (err) {
      cargoToolError.set(err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      cargoToolLoading.set(false);
    }
  }

  // ---- Declarative Custom CLI Tools Registry (4 tools.*Custom RPCs) ----
  const isCustomToolsLive = () => !isDemoMode && connectionState() === "connected";
  let customToolsLastFetchedAt = 0;

  const sortCustomToolEntries = (list: readonly CustomToolEntryDTO[]): CustomToolEntryDTO[] =>
    [...list].sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));

  const upsertCustomToolInStore = (entry: CustomToolEntryDTO) => {
    customTools.update((prev) => {
      const idx = prev.findIndex((item) => item.manifest.id === entry.manifest.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = entry;
        return sortCustomToolEntries(next);
      }
      return sortCustomToolEntries([...prev, entry]);
    });
  };

  async function listCustomTools(options?: {
    refreshDetect?: boolean;
    force?: boolean;
    silent?: boolean;
    staleTimeMs?: number;
  }): Promise<CustomToolListResultDTO> {
    const refreshDetect = Boolean(options?.refreshDetect);
    const force = Boolean(options?.force || refreshDetect);
    const silent = Boolean(options?.silent);
    const ttl = options?.staleTimeMs ?? SETTINGS_RPC_SWR_MS;
    if (!force && ttl > 0 && customToolsLastFetchedAt > 0 && Date.now() - customToolsLastFetchedAt < ttl) {
      return { tools: customTools(), toolsDir: customToolsDir() };
    }

    if (!isCustomToolsLive()) {
      customToolsLastFetchedAt = Date.now();
      if (force) {
        demoEchoRpc("tools.listCustom", { refreshDetect });
      }
      return { tools: customTools(), toolsDir: customToolsDir() };
    }

    if (!silent) customToolsLoading.set(true);
    customToolsError.set(null);
    try {
      const res = await client.callRpc<CustomToolListResultDTO>("tools.listCustom", {
        refreshDetect,
      });
      if (res && Array.isArray(res.tools)) {
        customTools.set(sortCustomToolEntries(res.tools));
        if (typeof res.toolsDir === "string") customToolsDir.set(res.toolsDir);
        customToolsLastFetchedAt = Date.now();
        return res;
      }
      return { tools: customTools(), toolsDir: customToolsDir() };
    } catch (err) {
      customToolsError.set(err instanceof Error ? err.message : String(err));
      return { tools: customTools(), toolsDir: customToolsDir() };
    } finally {
      if (!silent) customToolsLoading.set(false);
    }
  }

  async function upsertCustomTool(params: {
    manifest: CustomToolManifestDTO;
    runApply?: boolean;
    detect?: boolean;
  }): Promise<CustomToolUpsertResultDTO> {
    const runApply = params.runApply ?? true;
    const detect = params.detect ?? true;
    customToolsError.set(null);

    if (!isCustomToolsLive()) {
      const validated = validateCustomToolManifest(params.manifest);
      if (!validated.ok) {
        const msg = validated.errors.join("; ");
        customToolsError.set(msg);
        throw new Error(msg);
      }
      const manifest = validated.manifest;
      const existing = customTools().find((e) => e.manifest.id === manifest.id);
      const entry: CustomToolEntryDTO = {
        manifest,
        status: {
          id: manifest.id,
          installed: detect ? Boolean(manifest.detectCmd?.trim()) : (existing?.status.installed ?? true),
          version: existing?.status.version ?? (manifest.detectCmd?.trim() ? "1.0.0" : undefined),
          resolvedEnv: resolveCustomToolEnv(manifest),
          lastCheckedAt: Date.now(),
        },
      };
      upsertCustomToolInStore(entry);
      customToolsLastFetchedAt = Date.now();
      const applyResult: CustomToolApplyResultDTO | undefined =
        runApply && manifest.applyCmd?.trim()
          ? { ran: true, ok: true, exitCode: 0, stdout: "ok" }
          : undefined;
      demoEchoRpc("tools.upsertCustom", { manifest, runApply, detect });
      return {
        tool: entry,
        filePath: `${customToolsDir() || "~/.anna/tools"}/${manifest.id}.json`,
        ...(applyResult ? { applyResult } : {}),
      };
    }

    customToolsLoading.set(true);
    try {
      const res = await client.callRpc<CustomToolUpsertResultDTO>(
        "tools.upsertCustom",
        {
          manifest: params.manifest,
          runApply,
          detect,
        },
        30_000,
      );
      if (res?.tool) {
        upsertCustomToolInStore(res.tool);
        customToolsLastFetchedAt = Date.now();
      }
      return res;
    } catch (err) {
      customToolsError.set(err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      customToolsLoading.set(false);
    }
  }

  async function deleteCustomTool(id: string): Promise<CustomToolDeleteResultDTO> {
    customToolsError.set(null);
    if (!isCustomToolsLive()) {
      const existed = customTools().some((e) => e.manifest.id === id);
      customTools.update((prev) => prev.filter((e) => e.manifest.id !== id));
      demoEchoRpc("tools.deleteCustom", { id });
      return { deleted: existed, id };
    }

    customToolsLoading.set(true);
    try {
      const res = await client.callRpc<CustomToolDeleteResultDTO>("tools.deleteCustom", { id });
      if (res?.deleted) {
        customTools.update((prev) => prev.filter((e) => e.manifest.id !== id));
        customToolsLastFetchedAt = Date.now();
      }
      return res;
    } catch (err) {
      customToolsError.set(err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      customToolsLoading.set(false);
    }
  }

  async function detectCustomTools(id?: string): Promise<CustomToolDetectResultDTO> {
    customToolsError.set(null);
    customToolsDetectingId.set(id ?? "__all__");
    try {
      if (!isCustomToolsLive()) {
        const now = Date.now();
        customTools.update((prev) =>
          prev.map((entry) => {
            if (id && entry.manifest.id !== id) return entry;
            return {
              ...entry,
              status: {
                ...entry.status,
                installed: Boolean(entry.manifest.detectCmd?.trim() || entry.status.installed),
                resolvedEnv: resolveCustomToolEnv(entry.manifest),
                lastCheckedAt: now,
                error: undefined,
              },
            };
          }),
        );
        customToolsLastFetchedAt = now;
        demoEchoRpc("tools.detectCustom", id ? { id } : {});
        const tools = customTools();
        return { tools, statuses: tools.map((e) => e.status) };
      }

      const res = await client.callRpc<CustomToolDetectResultDTO>(
        "tools.detectCustom",
        id ? { id } : {},
        30_000,
      );
      if (res && Array.isArray(res.tools)) {
        customTools.set(sortCustomToolEntries(res.tools));
        customToolsLastFetchedAt = Date.now();
        return res;
      }
      const tools = customTools();
      return { tools, statuses: tools.map((e) => e.status) };
    } catch (err) {
      customToolsError.set(err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      customToolsDetectingId.set(null);
    }
  }

  // ---- External MCP Server Registry (7 mcp.* RPCs + mcp.updated event) ----
  const isMcpLive = () => !isDemoMode && connectionState() === "connected";

  const upsertMcpServerInStore = (server: ExternalMcpServerDTO) => {
    mcpServers.update((prev) => {
      const idx = prev.findIndex((s) => s.id === server.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = server;
        return next;
      }
      return [server, ...prev];
    });
  };

  let mcpLastFetchedAt = 0;

  async function listMcpServers(
    filter?: ExternalMcpListFilter,
    options?: { force?: boolean; staleTimeMs?: number },
  ): Promise<ExternalMcpServerDTO[]> {
    const params = filter ?? {};
    if (!isMcpLive()) {
      return getDemoSimulator()?.listMcpServers(params) ?? mcpServers();
    }
    const isUnfiltered =
      (!params.scope || params.scope === "all") &&
      params.enabled === undefined &&
      !params.groupId &&
      !params.projectId &&
      !params.subAgentId;
    const ttl = options?.staleTimeMs ?? SETTINGS_RPC_SWR_MS;
    if (
      isUnfiltered &&
      !options?.force &&
      ttl > 0 &&
      mcpLastFetchedAt > 0 &&
      Date.now() - mcpLastFetchedAt < ttl
    ) {
      return mcpServers();
    }
    mcpLoading.set(true);
    try {
      const res = await client.callRpc<{ servers?: ExternalMcpServerDTO[] }>("mcp.list", { ...params });
      const list = normalizeExternalMcpServerList(res?.servers ?? []);
      if (isUnfiltered) {
        mcpServers.set(list);
        mcpLastFetchedAt = Date.now();
      }
      mcpError.set(null);
      return list;
    } catch (err) {
      mcpError.set(err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      mcpLoading.set(false);
    }
  }

  async function createMcpServer(input: ExternalMcpCreateInput): Promise<ExternalMcpServerDTO> {
    if (!isMcpLive()) {
      const sim = getDemoSimulator();
      if (sim) return sim.createMcpServer(input);
      throw new Error("MCP server creation unavailable offline");
    }
    mcpLoading.set(true);
    try {
      const res = await client.callRpc<{ server?: ExternalMcpServerDTO }>("mcp.create", {
        ...input,
        bindings: normalizeExternalMcpBindings(input.bindings),
      });
      const server = normalizeExternalMcpServer(res?.server);
      if (!server) throw new Error("Invalid mcp.create response");
      upsertMcpServerInStore(server);
      mcpError.set(null);
      return server;
    } catch (err) {
      mcpError.set(err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      mcpLoading.set(false);
    }
  }

  async function updateMcpServer(input: ExternalMcpUpdateInput): Promise<ExternalMcpServerDTO> {
    if (!isMcpLive()) {
      const sim = getDemoSimulator();
      if (sim) return sim.updateMcpServer(input);
      throw new Error("MCP server update unavailable offline");
    }
    mcpLoading.set(true);
    try {
      const payload: Record<string, unknown> = { ...input };
      if (input.bindings !== undefined) {
        payload.bindings = normalizeExternalMcpBindings(input.bindings);
      }
      const res = await client.callRpc<{ server?: ExternalMcpServerDTO }>("mcp.update", payload);
      const server = normalizeExternalMcpServer(res?.server);
      if (!server) throw new Error("Invalid mcp.update response");
      upsertMcpServerInStore(server);
      mcpError.set(null);
      return server;
    } catch (err) {
      mcpError.set(err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      mcpLoading.set(false);
    }
  }

  async function toggleMcpServer(id: string, enabled: boolean): Promise<ExternalMcpServerDTO> {
    if (!isMcpLive()) {
      const sim = getDemoSimulator();
      if (sim) return sim.toggleMcpServer(id, enabled);
      throw new Error("MCP server toggle unavailable offline");
    }
    try {
      const res = await client.callRpc<{ server?: ExternalMcpServerDTO }>("mcp.toggle", { id, enabled });
      const server = normalizeExternalMcpServer(res?.server);
      if (!server) throw new Error("Invalid mcp.toggle response");
      upsertMcpServerInStore(server);
      mcpError.set(null);
      return server;
    } catch (err) {
      mcpError.set(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  async function deleteMcpServer(id: string): Promise<{ deleted: true; id: string }> {
    if (!isMcpLive()) {
      return getDemoSimulator()?.deleteMcpServer(id) ?? { deleted: true, id };
    }
    try {
      const res = await client.callRpc<{ deleted: true; id: string }>("mcp.delete", { id });
      mcpServers.update((prev) => prev.filter((s) => s.id !== id));
      mcpError.set(null);
      return res ?? { deleted: true, id };
    } catch (err) {
      mcpError.set(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  async function validateMcpJson(json: string): Promise<ExternalMcpJsonValidationResultDTO> {
    if (!isMcpLive()) {
      return (
        getDemoSimulator()?.validateMcpJson(json) ?? {
          valid: false,
          servers: [],
          errors: ["MCP JSON validation unavailable offline"],
          warnings: [],
        }
      );
    }
    try {
      const res = await client.callRpc<ExternalMcpJsonValidationResultDTO>("mcp.validateJson", { json });
      mcpError.set(null);
      return (
        res ?? {
          valid: false,
          servers: [],
          errors: ["Empty validation response"],
          warnings: [],
        }
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      mcpError.set(msg);
      return { valid: false, servers: [], errors: [msg], warnings: [] };
    }
  }

  async function importMcpJson(input: ExternalMcpImportJsonInput): Promise<ExternalMcpImportJsonResult> {
    if (!isMcpLive()) {
      return (
        getDemoSimulator()?.importMcpJson(input) ?? {
          imported: [],
          skipped: [],
          errors: ["MCP JSON import unavailable offline"],
        }
      );
    }
    mcpLoading.set(true);
    try {
      const res = await client.callRpc<ExternalMcpImportJsonResult>("mcp.importJson", {
        json: input.json,
        scope: input.scope ?? "global",
        bindings: normalizeExternalMcpBindings(input.bindings),
        overwriteExisting: Boolean(input.overwriteExisting),
      });
      if (Array.isArray(res?.imported)) {
        for (const item of res.imported) {
          const normalized = normalizeExternalMcpServer(item);
          if (normalized) upsertMcpServerInStore(normalized);
        }
      }
      mcpError.set(null);
      return (
        res ?? {
          imported: [],
          skipped: [],
          errors: [],
        }
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      mcpError.set(msg);
      throw err;
    } finally {
      mcpLoading.set(false);
    }
  }

  // ---- Local & Multi-CLI Skills Manager (30s SWR + Hot-Reload + Groups/Tags) ----
  let skillsCatalogLastFetchedAt = 0;
  let skillsCatalogLastProjectId: string | undefined;

  const applySkillsCatalogSnapshot = (snap: SkillCatalogSnapshotDTO | null | undefined) => {
    if (!snap || !Array.isArray(snap.entries)) return;
    skillsCatalog.set(snap);
    skillsCatalogError.set(null);
    skillsCatalogLastFetchedAt = Date.now();
    skills.set(
      snap.entries
        .filter((e) => e.enabled && !e.healthIssues.some((h) => h.code === "broken_junction"))
        .map((e) => ({
          id: `${e.source}:${e.name}`,
          name: e.name,
          description: e.description,
          source: e.source,
          path: e.skillMdPath,
          slug: e.slug,
          groupId: e.groupId,
          tags: e.tags,
        })),
    );
    pluginSkills?.notifyCatalogChanged(snap);
  };

  async function refreshSkillsCatalog(options?: {
    projectId?: string;
    force?: boolean;
    staleTimeMs?: number;
  }): Promise<SkillCatalogSnapshotDTO | null> {
    if (isDemoMode || connectionState() !== "connected") {
      return skillsCatalog();
    }
    const targetPid = options?.projectId;
    const ttl = options?.staleTimeMs ?? SETTINGS_RPC_SWR_MS;
    if (
      !options?.force &&
      ttl > 0 &&
      skillsCatalogLastFetchedAt > 0 &&
      skillsCatalogLastProjectId === targetPid &&
      Date.now() - skillsCatalogLastFetchedAt < ttl
    ) {
      return skillsCatalog();
    }
    skillsCatalogLoading.set(true);
    try {
      const snap = await client.callRpc<SkillCatalogSnapshotDTO>("skills.catalog", {
        ...(targetPid ? { projectId: targetPid } : {}),
        ...(options?.force ? { forceRefresh: true } : {}),
      });
      skillsCatalogLastProjectId = targetPid;
      applySkillsCatalogSnapshot(snap);
      return snap ?? skillsCatalog();
    } catch (err) {
      skillsCatalogError.set(err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      skillsCatalogLoading.set(false);
    }
  }

  async function inspectSkill(skillId: string, projectId?: string): Promise<SkillDetailDTO> {
    return await client.callRpc<SkillDetailDTO>("skills.inspect", {
      skillId,
      ...(projectId ? { projectId } : {}),
    });
  }

  async function previewSkillImport(input: {
    sourceKind: SkillImportSourceKind;
    source: string;
    ref?: string;
    subpaths?: string[];
  }): Promise<SkillImportPreviewResultDTO> {
    return await client.callRpc<SkillImportPreviewResultDTO>("skills.previewImport", input);
  }

  async function importSkills(input: {
    sourceKind: SkillImportSourceKind;
    source: string;
    ref?: string;
    selectedSubpaths?: string[];
    scope?: SkillScope;
    bindings?: SkillBindingsDTO;
    groupId?: string | null;
    tags?: string[];
    cliTargets?: SkillCliTarget[];
    dedupeExisting?: boolean;
  }): Promise<{ imported: SkillCatalogEntryDTO[]; catalog: SkillCatalogSnapshotDTO }> {
    const res = await client.callRpc<{
      imported: SkillCatalogEntryDTO[];
      catalog: SkillCatalogSnapshotDTO;
    }>("skills.import", input);
    applySkillsCatalogSnapshot(res?.catalog);
    return res;
  }

  async function createSkill(input: {
    slug?: string;
    name: string;
    description: string;
    bodyMd: string;
    references?: Record<string, string>;
    scope?: SkillScope;
    bindings?: SkillBindingsDTO;
    groupId?: string | null;
    tags?: string[];
    cliTargets?: SkillCliTarget[];
  }): Promise<{ created: SkillCatalogEntryDTO; catalog: SkillCatalogSnapshotDTO }> {
    const res = await client.callRpc<{
      created: SkillCatalogEntryDTO;
      catalog: SkillCatalogSnapshotDTO;
    }>("skills.create", input);
    applySkillsCatalogSnapshot(res?.catalog);
    return res;
  }

  async function updateSkill(input: {
    skillId: string;
    name?: string;
    description?: string;
    bodyMd?: string;
    references?: Record<string, string>;
    enabled?: boolean;
    scope?: SkillScope;
    bindings?: SkillBindingsDTO;
    groupId?: string | null;
    tags?: string[];
    cliTargets?: SkillCliTarget[];
  }): Promise<{ updated: SkillCatalogEntryDTO; catalog: SkillCatalogSnapshotDTO }> {
    const res = await client.callRpc<{
      updated: SkillCatalogEntryDTO;
      catalog: SkillCatalogSnapshotDTO;
    }>("skills.update", input);
    applySkillsCatalogSnapshot(res?.catalog);
    return res;
  }

  async function adoptExternalSkill(input: {
    skillId: string;
    dedupeDuplicates?: boolean;
    cliTargets?: SkillCliTarget[];
    groupId?: string | null;
    tags?: string[];
  }): Promise<{
    adopted: SkillCatalogEntryDTO;
    reclaimedBytes: number;
    catalog: SkillCatalogSnapshotDTO;
  }> {
    const res = await client.callRpc<{
      adopted: SkillCatalogEntryDTO;
      reclaimedBytes: number;
      catalog: SkillCatalogSnapshotDTO;
    }>("skills.adoptExternal", input);
    applySkillsCatalogSnapshot(res?.catalog);
    return res;
  }

  async function syncSkills(skillId?: string): Promise<{
    repairedLinks: number;
    removedDangling: number;
    catalog: SkillCatalogSnapshotDTO;
  }> {
    const res = await client.callRpc<{
      repairedLinks: number;
      removedDangling: number;
      catalog: SkillCatalogSnapshotDTO;
    }>("skills.sync", skillId ? { skillId } : {});
    applySkillsCatalogSnapshot(res?.catalog);
    return res;
  }

  async function reloadSkills(opts?: {
    skillId?: string;
    forceRefresh?: boolean;
  }): Promise<SkillReloadResultDTO> {
    skillsReloading.set(true);
    try {
      const res = await client.callRpc<SkillReloadResultDTO>("skills.reload", opts ?? { forceRefresh: true });
      applySkillsCatalogSnapshot(res?.catalog);
      return res;
    } finally {
      skillsReloading.set(false);
    }
  }

  async function checkSkillUpdates(
    skillId?: string,
  ): Promise<{ checked: number; updates: SkillUpdateCheckItemDTO[] }> {
    return await client.callRpc<{ checked: number; updates: SkillUpdateCheckItemDTO[] }>(
      "skills.checkUpdates",
      skillId ? { skillId } : {},
    );
  }

  async function upgradeSkill(skillId: string): Promise<{
    upgraded: SkillCatalogEntryDTO;
    previousSha256: string;
    catalog: SkillCatalogSnapshotDTO;
  }> {
    const res = await client.callRpc<{
      upgraded: SkillCatalogEntryDTO;
      previousSha256: string;
      catalog: SkillCatalogSnapshotDTO;
    }>("skills.upgrade", { skillId });
    applySkillsCatalogSnapshot(res?.catalog);
    return res;
  }

  async function deleteSkill(skillId: string): Promise<{
    deletedId: string;
    trashPath: string;
    catalog: SkillCatalogSnapshotDTO;
  }> {
    const res = await client.callRpc<{
      deletedId: string;
      trashPath: string;
      catalog: SkillCatalogSnapshotDTO;
    }>("skills.delete", { skillId });
    applySkillsCatalogSnapshot(res?.catalog);
    return res;
  }

  async function setSkillsWatchLease(active: boolean, leaseMs?: number): Promise<void> {
    if (isDemoMode || connectionState() !== "connected") return;
    await client.callRpc("skills.watchLease", { active, ...(leaseMs ? { leaseMs } : {}) }).catch(() => {});
  }

  async function listSkillGroups(): Promise<SkillGroupDTO[]> {
    if (isDemoMode || connectionState() !== "connected") {
      return skillsCatalog()?.groups ?? [];
    }
    const res = await client.callRpc<{ groups: SkillGroupDTO[] }>("skills.group.list", {});
    return Array.isArray(res?.groups) ? res.groups : (skillsCatalog()?.groups ?? []);
  }

  async function createSkillGroup(input: {
    name: string;
    color?: string | null;
  }): Promise<{ group: SkillGroupDTO; catalog: SkillCatalogSnapshotDTO }> {
    const res = await client.callRpc<{
      group: SkillGroupDTO;
      catalog: SkillCatalogSnapshotDTO;
    }>("skills.group.create", input);
    applySkillsCatalogSnapshot(res?.catalog);
    return res;
  }

  async function updateSkillGroup(input: {
    groupId: string;
    name?: string;
    color?: string | null;
    sortOrder?: number;
  }): Promise<{ group: SkillGroupDTO; catalog: SkillCatalogSnapshotDTO }> {
    const res = await client.callRpc<{
      group: SkillGroupDTO;
      catalog: SkillCatalogSnapshotDTO;
    }>("skills.group.update", input);
    applySkillsCatalogSnapshot(res?.catalog);
    return res;
  }

  async function deleteSkillGroup(
    groupId: string,
  ): Promise<{ deletedId: string; catalog: SkillCatalogSnapshotDTO }> {
    const res = await client.callRpc<{
      deletedId: string;
      catalog: SkillCatalogSnapshotDTO;
    }>("skills.group.delete", { groupId });
    applySkillsCatalogSnapshot(res?.catalog);
    return res;
  }

  async function setSkillTags(
    skillId: string,
    tags: string[],
  ): Promise<{ updated: SkillCatalogEntryDTO; catalog: SkillCatalogSnapshotDTO }> {
    const res = await client.callRpc<{
      updated: SkillCatalogEntryDTO;
      catalog: SkillCatalogSnapshotDTO;
    }>("skills.tags.set", { skillId, tags });
    applySkillsCatalogSnapshot(res?.catalog);
    return res;
  }

  async function openSkillInIde(canonicalPath: string): Promise<void> {
    if (isDemoMode || connectionState() !== "connected") return;
    // Renew 15-min watch lease so IDE saves hot-reload immediately
    void setSkillsWatchLease(true, 15 * 60_000);
    await client.openInIde(settings().guardrails.preferredIde, canonicalPath, "SKILL.md").catch(() => {});
  }

  async function revealSkillFolder(canonicalPath: string): Promise<void> {
    if (isDemoMode || connectionState() !== "connected") return;
    await client.callRpc("fs.openPath", { path: canonicalPath, mode: "reveal" }).catch(() => {});
  }

  const pluginSkills: PluginSkillsBridge = createStorePluginSkillsBridge({
    available: () => !isDemoMode && connectionState() === "connected",
    getCatalog: () => skillsCatalog(),
    refreshCatalog: refreshSkillsCatalog,
    inspect: inspectSkill,
    create: createSkill,
    update: updateSkill,
    delete: deleteSkill,
    previewImport: previewSkillImport,
    import: importSkills,
    adoptExternal: adoptExternalSkill,
    sync: syncSkills,
    reload: reloadSkills,
    checkUpdates: checkSkillUpdates,
    upgrade: upgradeSkill,
    setWatchLease: setSkillsWatchLease,
    listGroups: listSkillGroups,
    createGroup: createSkillGroup,
    updateGroup: updateSkillGroup,
    deleteGroup: deleteSkillGroup,
    setTags: setSkillTags,
    openSkillMd: (path, title) =>
      openLocalFilePreview(path, title ? { title } : undefined),
    openInIde: openSkillInIde,
    revealFolder: revealSkillFolder,
  });

  async function refreshRoleProfiles(): Promise<RoleProfileDTO[]> {
    if (isDemoMode || connectionState() !== "connected") return roleProfiles();
    roleProfilesLoading.set(true);
    roleProfilesError.set(null);
    try {
      const res = await client.callRpc<{ profiles: RoleProfileDTO[]; groups?: RoleGroupDTO[] }>(
        "roleProfile.list",
        {},
      );
      if (Array.isArray(res?.profiles)) {
        roleProfiles.set(res.profiles);
      }
      if (Array.isArray(res?.groups)) {
        roleGroups.set(res.groups);
      }
      return roleProfiles();
    } catch (err) {
      roleProfilesError.set(err instanceof Error ? err.message : String(err));
      return roleProfiles();
    } finally {
      roleProfilesLoading.set(false);
    }
  }

  async function createRoleProfile(input: {
    code: string;
    name: string;
    description?: string;
    groupId?: string | null;
    groupIds?: string[];
    isolationMode: IsolationMode;
    primaryModel: RoleModelTargetDTO;
    fallbackModel?: RoleModelTargetDTO | null;
    rolePrompt?: string;
    skills?: string[];
    allowedPaths?: string[];
    toolPolicy?: BotToolPolicyInput;
    bypassOrchestrator?: boolean;
  }): Promise<{ ok: boolean; profile?: RoleProfileDTO; error?: string }> {
    roleProfilesError.set(null);
    if (!isDemoMode && connectionState() === "connected") {
      try {
        const res = await client.callRpc<{
          profile: RoleProfileDTO;
          profiles: RoleProfileDTO[];
          groups?: RoleGroupDTO[];
        }>("roleProfile.create", input);
        if (Array.isArray(res?.profiles)) roleProfiles.set(res.profiles);
        if (Array.isArray(res?.groups)) roleGroups.set(res.groups);
        return { ok: true, profile: res.profile };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        roleProfilesError.set(error);
        return { ok: false, error };
      }
    }
    const now = Date.now();
    const resolvedGroupIds =
      input.groupIds !== undefined
        ? normalizeRoleGroupIds(input.groupIds)
        : (() => {
            const g = normalizeRoleGroupId(input.groupId);
            return g === ROLE_GROUP_UNGROUPED_ID ? [] : [g];
          })();
    const cleanAllowedPaths = sanitizeRoleAllowedPaths(input.allowedPaths ?? []);
    const local: RoleProfileDTO = {
      id: `role_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      code: input.code.trim().toUpperCase(),
      name: input.name.trim(),
      description: (input.description ?? "").trim(),
      groupId: resolvedGroupIds[0] ?? ROLE_GROUP_UNGROUPED_ID,
      groupIds: resolvedGroupIds,
      isolationMode: input.isolationMode,
      primaryModel: { ...input.primaryModel },
      fallbackModel: input.fallbackModel ? { ...input.fallbackModel } : null,
      rolePrompt: (input.rolePrompt ?? "").trim(),
      skills: input.skills ?? [],
      ...(cleanAllowedPaths.length > 0 ? { allowedPaths: cleanAllowedPaths } : {}),
      toolPolicy: normalizeBotToolPolicy(input.toolPolicy ?? null),
      bypassOrchestrator: input.bypassOrchestrator === true,
      builtin: false,
      createdAt: now,
      updatedAt: now,
    };
    roleProfiles.update((list) => [...list, local]);
    return { ok: true, profile: local };
  }

  async function updateRoleProfile(
    id: string,
    patch: {
      code?: string;
      name?: string;
      description?: string;
      groupId?: string | null;
      groupIds?: string[];
      isolationMode?: IsolationMode;
      primaryModel?: RoleModelTargetDTO;
      fallbackModel?: RoleModelTargetDTO | null;
      rolePrompt?: string;
      skills?: string[];
      allowedPaths?: string[] | null;
      toolPolicy?: BotToolPolicyInput;
      bypassOrchestrator?: boolean;
    },
  ): Promise<{ ok: boolean; profile?: RoleProfileDTO; error?: string }> {
    roleProfilesError.set(null);
    if (!isDemoMode && connectionState() === "connected") {
      try {
        const res = await client.callRpc<{
          profile: RoleProfileDTO;
          profiles: RoleProfileDTO[];
          groups?: RoleGroupDTO[];
        }>("roleProfile.update", { id, ...patch });
        if (Array.isArray(res?.profiles)) roleProfiles.set(res.profiles);
        if (Array.isArray(res?.groups)) roleGroups.set(res.groups);
        return { ok: true, profile: res.profile };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        roleProfilesError.set(error);
        return { ok: false, error };
      }
    }
    let updated: RoleProfileDTO | undefined;
    roleProfiles.update((list) =>
      list.map((r) => {
        if (r.id !== id) return r;
        const nextGroupIds =
          patch.groupIds !== undefined
            ? normalizeRoleGroupIds(patch.groupIds)
            : patch.groupId !== undefined
              ? (() => {
                  const g = normalizeRoleGroupId(patch.groupId);
                  return g === ROLE_GROUP_UNGROUPED_ID ? [] : [g];
                })()
              : resolveRoleGroupIds(r);
        updated = {
          ...r,
          ...(patch.code !== undefined ? { code: patch.code.trim().toUpperCase() } : {}),
          ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
          ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
          ...(patch.groupIds !== undefined || patch.groupId !== undefined
            ? {
                groupIds: nextGroupIds,
                groupId: nextGroupIds[0] ?? ROLE_GROUP_UNGROUPED_ID,
              }
            : {}),
          ...(patch.isolationMode !== undefined ? { isolationMode: patch.isolationMode } : {}),
          ...(patch.primaryModel !== undefined ? { primaryModel: { ...patch.primaryModel } } : {}),
          ...(patch.fallbackModel !== undefined
            ? { fallbackModel: patch.fallbackModel ? { ...patch.fallbackModel } : null }
            : {}),
          ...(patch.rolePrompt !== undefined ? { rolePrompt: patch.rolePrompt.trim() } : {}),
          ...(patch.skills !== undefined ? { skills: [...patch.skills] } : {}),
          ...(patch.allowedPaths !== undefined
            ? {
                allowedPaths:
                  patch.allowedPaths === null
                    ? undefined
                    : (() => {
                        const clean = sanitizeRoleAllowedPaths(patch.allowedPaths);
                        return clean.length > 0 ? clean : undefined;
                      })(),
              }
            : {}),
          ...(patch.toolPolicy !== undefined
            ? { toolPolicy: normalizeBotToolPolicy({ ...(r.toolPolicy ?? {}), ...patch.toolPolicy }) }
            : {}),
          ...(patch.bypassOrchestrator !== undefined
            ? { bypassOrchestrator: patch.bypassOrchestrator }
            : {}),
          updatedAt: Date.now(),
        };
        return updated;
      }),
    );
    return updated ? { ok: true, profile: updated } : { ok: false, error: "Role profile not found" };
  }

  async function batchUpdateRoleProfileGroups(
    assignments: Record<string, string[]>,
  ): Promise<{ ok: boolean; error?: string }> {
    roleProfilesError.set(null);
    if (!isDemoMode && connectionState() === "connected") {
      try {
        const res = await client.callRpc<{
          profiles: RoleProfileDTO[];
          groups?: RoleGroupDTO[];
        }>("roleProfile.batchUpdateGroups", { assignments });
        if (Array.isArray(res?.profiles)) roleProfiles.set(res.profiles);
        if (Array.isArray(res?.groups)) roleGroups.set(res.groups);
        return { ok: true };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        roleProfilesError.set(error);
        return { ok: false, error };
      }
    }
    const validIds = new Set(
      roleGroups()
        .filter((g) => g.id !== ROLE_GROUP_UNGROUPED_ID)
        .map((g) => g.id),
    );
    const now = Date.now();
    roleProfiles.update((list) =>
      list.map((r) => {
        if (!Object.prototype.hasOwnProperty.call(assignments, r.id)) return r;
        const nextIds = normalizeRoleGroupIds(assignments[r.id]).filter((gid) => validIds.has(gid));
        return {
          ...r,
          groupIds: nextIds,
          groupId: nextIds[0] ?? ROLE_GROUP_UNGROUPED_ID,
          updatedAt: now,
        };
      }),
    );
    return { ok: true };
  }

  async function deleteRoleProfile(id: string): Promise<{ ok: boolean; error?: string }> {
    roleProfilesError.set(null);
    if (!isDemoMode && connectionState() === "connected") {
      try {
        const res = await client.callRpc<{
          deleted: true;
          id: string;
          profiles: RoleProfileDTO[];
          groups?: RoleGroupDTO[];
        }>("roleProfile.delete", { id });
        if (Array.isArray(res?.profiles)) roleProfiles.set(res.profiles);
        if (Array.isArray(res?.groups)) roleGroups.set(res.groups);
        return { ok: true };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        roleProfilesError.set(error);
        return { ok: false, error };
      }
    }
    roleProfiles.update((list) => list.filter((r) => r.id !== id));
    return { ok: true };
  }

  async function createRoleGroup(name: string): Promise<{ ok: boolean; group?: RoleGroupDTO; error?: string }> {
    const trimmed = name.trim();
    if (!trimmed) return { ok: false, error: "请输入分组名称" };
    if (!isDemoMode && connectionState() === "connected") {
      try {
        const res = await client.callRpc<{ group: RoleGroupDTO; groups: RoleGroupDTO[] }>(
          "roleGroup.create",
          { name: trimmed },
        );
        if (Array.isArray(res?.groups)) roleGroups.set(res.groups);
        return { ok: true, group: res.group };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
    if (roleGroups().some((g) => g.name.toLowerCase() === trimmed.toLowerCase())) {
      return { ok: false, error: `分组「${trimmed}」已存在` };
    }
    const now = Date.now();
    const maxOrder = roleGroups()
      .filter((g) => g.id !== ROLE_GROUP_UNGROUPED_ID)
      .reduce((acc, g) => Math.max(acc, g.sortOrder), 20);
    const local: RoleGroupDTO = {
      id: `rgrp_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      name: trimmed,
      sortOrder: Math.min(990, maxOrder + 10),
      builtin: false,
      createdAt: now,
      updatedAt: now,
    };
    roleGroups.update((list) =>
      [...list, local].sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt),
    );
    return { ok: true, group: local };
  }

  async function updateRoleGroup(
    id: string,
    name: string,
  ): Promise<{ ok: boolean; group?: RoleGroupDTO; error?: string }> {
    const trimmed = name.trim();
    if (!trimmed) return { ok: false, error: "请输入分组名称" };
    if (!isDemoMode && connectionState() === "connected") {
      try {
        const res = await client.callRpc<{ group: RoleGroupDTO; groups: RoleGroupDTO[] }>(
          "roleGroup.update",
          { id, name: trimmed },
        );
        if (Array.isArray(res?.groups)) roleGroups.set(res.groups);
        return { ok: true, group: res.group };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
    if (id === ROLE_GROUP_CODING_ID || id === ROLE_GROUP_UNGROUPED_ID) {
      return { ok: false, error: "默认分组不可重命名" };
    }
    if (roleGroups().some((g) => g.id !== id && g.name.toLowerCase() === trimmed.toLowerCase())) {
      return { ok: false, error: `分组「${trimmed}」已存在` };
    }
    let updated: RoleGroupDTO | undefined;
    roleGroups.update((list) =>
      list.map((g) => {
        if (g.id !== id) return g;
        updated = { ...g, name: trimmed, updatedAt: Date.now() };
        return updated;
      }),
    );
    return updated ? { ok: true, group: updated } : { ok: false, error: "分组不存在" };
  }

  async function reorderRoleGroups(orderedIds: string[]): Promise<{ ok: boolean; error?: string }> {
    const clean = orderedIds.filter((id) => id && id !== ROLE_GROUP_UNGROUPED_ID);
    if (clean.length === 0) return { ok: true };
    const now = Date.now();
    // Optimistically update order locally for zero-flicker drag drop
    roleGroups.update((list) => {
      const byId = new Map(list.map((g) => [g.id, g]));
      const next: RoleGroupDTO[] = [];
      const seen = new Set<string>();
      for (const id of clean) {
        const g = byId.get(id);
        if (g && !seen.has(id)) {
          seen.add(id);
          next.push({ ...g, sortOrder: (next.length + 1) * 10, updatedAt: now });
        }
      }
      for (const g of list) {
        if (!seen.has(g.id) && g.id !== ROLE_GROUP_UNGROUPED_ID) {
          seen.add(g.id);
          next.push({ ...g, sortOrder: (next.length + 1) * 10, updatedAt: now });
        }
      }
      const ungrouped = byId.get(ROLE_GROUP_UNGROUPED_ID);
      if (ungrouped) {
        next.push({ ...ungrouped, sortOrder: Math.max(1000, (next.length + 1) * 10 + 100), updatedAt: now });
      }
      return next;
    });
    if (!isDemoMode && connectionState() === "connected") {
      try {
        const res = await client.callRpc<{ groups: RoleGroupDTO[] }>("roleGroup.reorder", {
          orderedIds: clean,
        });
        if (Array.isArray(res?.groups)) roleGroups.set(res.groups);
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
    return { ok: true };
  }

  async function deleteRoleGroup(id: string): Promise<{ ok: boolean; error?: string }> {
    if (!isDemoMode && connectionState() === "connected") {
      try {
        const res = await client.callRpc<{
          deleted: true;
          id: string;
          groups: RoleGroupDTO[];
          profiles: RoleProfileDTO[];
        }>("roleGroup.delete", { id });
        if (Array.isArray(res?.groups)) roleGroups.set(res.groups);
        if (Array.isArray(res?.profiles)) roleProfiles.set(res.profiles);
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
    if (id === ROLE_GROUP_CODING_ID || id === ROLE_GROUP_UNGROUPED_ID) {
      return { ok: false, error: "默认分组不可删除" };
    }
    roleProfiles.update((list) =>
      list.map((r) => {
        const curIds = resolveRoleGroupIds(r);
        if (!curIds.includes(id) && normalizeRoleGroupId(r.groupId) !== id) return r;
        const nextIds = curIds.filter((gid) => gid !== id);
        return {
          ...r,
          groupIds: nextIds,
          groupId: nextIds[0] ?? ROLE_GROUP_UNGROUPED_ID,
          updatedAt: Date.now(),
        };
      }),
    );
    roleGroups.update((list) => list.filter((g) => g.id !== id));
    return { ok: true };
  }

  // Unified Project Team Templates (members reference unified `roleProfiles`)
  const projectTeams = signal<ProjectTeamTemplateDTO[]>([]);
  const projectTeamsLoading = signal(false);

  async function refreshProjectTeams(projectId?: string): Promise<void> {
    if (isDemoMode || connectionState() !== "connected") return;
    projectTeamsLoading.set(true);
    try {
      const teamRes = await client.callRpc<{ teams: ProjectTeamTemplateDTO[] }>(
        "team.list",
        projectId ? { projectId } : {},
      );
      if (Array.isArray(teamRes?.teams)) projectTeams.set(teamRes.teams);
    } catch {
      // ignore offline or unsupported daemon
    } finally {
      projectTeamsLoading.set(false);
    }
  }

  async function upsertProjectTeam(
    input: ProjectTeamTemplateInput,
  ): Promise<{ ok: boolean; team?: ProjectTeamTemplateDTO; error?: string }> {
    if (isDemoMode) {
      const now = Date.now();
      const id = input.id?.trim() || `team_demo_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const existing = projectTeams().find((tm) => tm.id === id);
      const next: ProjectTeamTemplateDTO = {
        id,
        projectId: input.projectId ?? null,
        name: input.name.trim(),
        description: input.description ?? "",
        members: [...(input.members ?? [])],
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      projectTeams.update((list) =>
        existing ? list.map((tm) => (tm.id === id ? next : tm)) : [next, ...list],
      );
      return { ok: true, team: next };
    }
    if (connectionState() !== "connected") {
      return { ok: false, error: "Daemon not connected" };
    }
    try {
      const res = await client.callRpc<{ team: ProjectTeamTemplateDTO; teams: ProjectTeamTemplateDTO[] }>(
        "team.upsert",
        input as unknown as Record<string, unknown>,
      );
      if (Array.isArray(res?.teams)) projectTeams.set(res.teams);
      return { ok: true, team: res.team };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async function deleteProjectTeam(teamId: string): Promise<{ ok: boolean; error?: string }> {
    if (isDemoMode) {
      projectTeams.update((list) => list.filter((tm) => tm.id !== teamId));
      return { ok: true };
    }
    if (connectionState() !== "connected") {
      return { ok: false, error: "Daemon not connected" };
    }
    try {
      const res = await client.callRpc<{ deleted: boolean; teams: ProjectTeamTemplateDTO[] }>(
        "team.delete",
        { teamId },
      );
      if (Array.isArray(res?.teams)) projectTeams.set(res.teams);
      return { ok: res.deleted };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async function applyProjectTeam(
    teamId: string,
    projectId: string,
  ): Promise<{ ok: boolean; spawnedCount?: number; enabledRoles?: string[]; error?: string }> {
    if (isDemoMode) {
      const team = projectTeams().find((t) => t.id === teamId);
      if (!team) return { ok: false, error: "团队模板不存在" };
      const roleIds = Array.from(
        new Set(
          team.members
            .map((m) => {
              const aliased = resolveRoleIdAlias(m.profileId).toLowerCase();
              const found = roleProfiles().find(
                (r) =>
                  r.id.toLowerCase() === m.profileId.toLowerCase() ||
                  r.code.toLowerCase() === m.profileId.toLowerCase() ||
                  r.id.toLowerCase() === aliased,
              );
              return found ? found.id : m.profileId;
            })
            .filter(Boolean),
        ),
      );
      projects.update((list) =>
        list.map((p) =>
          p.id === projectId
            ? { ...p, activeTeamId: teamId, enabledRoles: roleIds }
            : p,
        ),
      );
      return { ok: true, spawnedCount: roleIds.length, enabledRoles: roleIds };
    }
    if (connectionState() !== "connected") {
      return { ok: false, error: "Daemon not connected" };
    }
    try {
      const res = await client.callRpc<{
        spawned: unknown[];
        enabledRoles?: string[];
      }>("team.applyToProject", {
        teamId,
        projectId,
        autoStart: false,
      });
      if (Array.isArray(res?.enabledRoles)) {
        projects.update((list) =>
          list.map((p) =>
            p.id === projectId
              ? { ...p, activeTeamId: teamId, enabledRoles: res.enabledRoles }
              : p,
          ),
        );
      }
      return {
        ok: true,
        spawnedCount: res.spawned.length,
        enabledRoles: res.enabledRoles,
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async function addProjectTeamMember(
    projectId: string,
    roleId: string,
    opts?: { spawnStandbySlot?: boolean },
  ): Promise<{ ok: boolean; enabledRoles?: string[]; error?: string }> {
    const targetRole = roleProfiles().find(
      (r) => r.id.toLowerCase() === roleId.toLowerCase() || r.code.toLowerCase() === roleId.toLowerCase(),
    );
    const canonicalRoleId = targetRole?.id ?? roleId;
    if (isDemoMode) {
      let nextEnabled: string[] = [];
      projects.update((list) =>
        list.map((p) => {
          if (p.id !== projectId) return p;
          const base =
            p.enabledRoles === null || p.enabledRoles === undefined
              ? roleProfiles().map((r) => r.id)
              : [...p.enabledRoles];
          nextEnabled = Array.from(new Set([...base, canonicalRoleId]));
          return { ...p, enabledRoles: nextEnabled };
        }),
      );
      return { ok: true, enabledRoles: nextEnabled };
    }
    if (connectionState() !== "connected") {
      return { ok: false, error: "Daemon not connected" };
    }
    try {
      const res = await client.callRpc<{ enabledRoles: string[] }>("project.addTeamMember", {
        projectId,
        roleId: canonicalRoleId,
        spawnStandbySlot: opts?.spawnStandbySlot === true,
      });
      if (Array.isArray(res?.enabledRoles)) {
        projects.update((list) =>
          list.map((p) => (p.id === projectId ? { ...p, enabledRoles: res.enabledRoles } : p)),
        );
      }
      return { ok: true, enabledRoles: res.enabledRoles };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async function removeProjectTeamMember(
    projectId: string,
    roleId: string,
  ): Promise<{ ok: boolean; enabledRoles?: string[]; error?: string }> {
    const targetRole = roleProfiles().find(
      (r) => r.id.toLowerCase() === roleId.toLowerCase() || r.code.toLowerCase() === roleId.toLowerCase(),
    );
    const needleId = (targetRole?.id ?? roleId).toLowerCase();
    const needleCode = targetRole?.code.toLowerCase() ?? needleId;
    if (isDemoMode) {
      let nextEnabled: string[] = [];
      projects.update((list) =>
        list.map((p) => {
          if (p.id !== projectId) return p;
          const base =
            p.enabledRoles === null || p.enabledRoles === undefined
              ? roleProfiles().map((r) => r.id)
              : [...p.enabledRoles];
          nextEnabled = base.filter(
            (ref) => ref.toLowerCase() !== needleId && ref.toLowerCase() !== needleCode,
          );
          return { ...p, enabledRoles: nextEnabled };
        }),
      );
      return { ok: true, enabledRoles: nextEnabled };
    }
    if (connectionState() !== "connected") {
      return { ok: false, error: "Daemon not connected" };
    }
    try {
      const res = await client.callRpc<{ enabledRoles: string[] }>("project.removeTeamMember", {
        projectId,
        roleId: targetRole?.id ?? roleId,
      });
      if (Array.isArray(res?.enabledRoles)) {
        projects.update((list) =>
          list.map((p) => (p.id === projectId ? { ...p, enabledRoles: res.enabledRoles } : p)),
        );
      }
      return { ok: true, enabledRoles: res.enabledRoles };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  // Wave 2 O-P1-1: Lightweight presence reporting (fires ONLY on focus/visibility transition; zero background timer)
  let lastReportedPresenceKey = "";
  async function reportClientPresence(input: {
    appVisible: boolean;
    focusedScope?: string | null;
  }): Promise<void> {
    if (isDemoMode || connectionState() !== "connected") return;
    const scope = input.appVisible ? (input.focusedScope ?? null) : null;
    const key = `${input.appVisible ? "1" : "0"}|${scope ?? ""}`;
    if (key === lastReportedPresenceKey) return;
    lastReportedPresenceKey = key;
    try {
      await client.callRpc("client.presence", {
        appVisible: input.appVisible,
        focusedScope: scope,
        deviceType: "desktop",
        lastActivityAtMs: Date.now(),
      });
    } catch {
      // non-fatal
    }
  }

  // Wave 3 O-P1-2 & O-P1-3: Diagnostics Bundle, Endpoint Probe, External CLI Session Import & Terminal Hook States
  const terminalHookStates = signal<TerminalHookStateDTO[]>([]);

  async function refreshTerminalHookStates(): Promise<TerminalHookStateDTO[]> {
    if (isDemoMode || connectionState() !== "connected") return terminalHookStates();
    try {
      const res = await client.callRpc<{ states: TerminalHookStateDTO[] }>("terminal.listHookStates", {});
      if (Array.isArray(res?.states)) terminalHookStates.set(res.states);
      return terminalHookStates();
    } catch {
      return terminalHookStates();
    }
  }

  async function exportDiagnosticsBundle(): Promise<{
    ok: boolean;
    result?: DiagnosticsBundleResultDTO;
    error?: string;
  }> {
    if (isDemoMode || connectionState() !== "connected") {
      return { ok: false, error: "Daemon not connected" };
    }
    try {
      const result = await client.callRpc<DiagnosticsBundleResultDTO>("diagnostics.exportBundle", {
        includeRecentLogs: true,
      });
      return { ok: true, result };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async function probeCustomEndpointRpc(input: {
    baseUrl: string;
    apiKey?: string;
    model: string;
    timeoutMs?: number;
  }): Promise<{ ok: boolean; result?: EndpointProbeResultDTO; error?: string }> {
    if (isDemoMode || connectionState() !== "connected") {
      return { ok: false, error: "Daemon not connected" };
    }
    try {
      const result = await client.callRpc<EndpointProbeResultDTO>("cli.probeEndpoint", input);
      return { ok: true, result };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async function scanExternalCliSessionsRpc(cliDriver?: CliDriverId): Promise<ExternalCliSessionCandidateDTO[]> {
    if (isDemoMode || connectionState() !== "connected") return [];
    try {
      const res = await client.callRpc<{ sessions: ExternalCliSessionCandidateDTO[] }>(
        "cli.scanExternalSessions",
        cliDriver ? { cliDriver } : {},
      );
      return Array.isArray(res?.sessions) ? res.sessions : [];
    } catch {
      return [];
    }
  }

  async function importExternalCliSessionRpc(input: {
    projectId: string;
    cliDriver: CliDriverId;
    externalSid: string;
    title?: string;
  }): Promise<{ ok: boolean; error?: string }> {
    if (isDemoMode || connectionState() !== "connected") {
      return { ok: false, error: "Daemon not connected" };
    }
    try {
      await client.callRpc("cli.importExternalSession", input);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async function refreshModelCooldowns(): Promise<ModelCooldownEntryDTO[]> {
    if (!isDemoMode && connectionState() === "connected") {
      try {
        const res = await client.callRpc<{ cooldowns?: ModelCooldownEntryDTO[] }>(
          "orchestration.listCooldowns",
          {},
        );
        const list = Array.isArray(res?.cooldowns) ? res.cooldowns : [];
        modelCooldowns.set(list);
        return list;
      } catch {
        return modelCooldowns();
      }
    }
    return modelCooldowns();
  }

  async function clearModelCooldowns(target?: {
    cli?: CliDriverId;
    modelId?: string;
  }): Promise<{ ok: boolean; cleared: number; cooldowns: ModelCooldownEntryDTO[] }> {
    if (!isDemoMode && connectionState() === "connected") {
      try {
        const res = await client.callRpc<{
          cleared?: number;
          cooldowns?: ModelCooldownEntryDTO[];
        }>("orchestration.clearCooldowns", target ?? {});
        const next = Array.isArray(res?.cooldowns) ? res.cooldowns : [];
        modelCooldowns.set(next);
        return { ok: true, cleared: typeof res?.cleared === "number" ? res.cleared : 0, cooldowns: next };
      } catch {
        return { ok: false, cleared: 0, cooldowns: modelCooldowns() };
      }
    }
    const prev = modelCooldowns();
    const next = target?.cli
      ? prev.filter((item) => {
          if (item.cli !== target.cli) return true;
          if (target.modelId !== undefined) {
            return item.modelId.toLowerCase() !== target.modelId.trim().toLowerCase();
          }
          return false;
        })
      : [];
    modelCooldowns.set(next);
    return { ok: true, cleared: Math.max(0, prev.length - next.length), cooldowns: next };
  }

  async function updateOrchestrationSettings(
    patch: OrchestrationSettingsPatchDTO,
  ): Promise<OrchestrationSettingsDTO> {
    const nextLocal = mergeOrchestrationSettings(settings().orchestrationSettings, patch);
    settings.update((s) => ({ ...s, orchestrationSettings: nextLocal }));
    if (!isDemoMode && connectionState() === "connected") {
      try {
        const res = await client.callRpc<{ settings?: { orchestrationSettings?: OrchestrationSettingsDTO } }>(
          "settings.update",
          { orchestrationSettings: patch },
        );
        if (res?.settings?.orchestrationSettings) {
          const authoritative = normalizeOrchestrationSettings(res.settings.orchestrationSettings);
          settings.update((s) => ({ ...s, orchestrationSettings: authoritative }));
          return authoritative;
        }
      } catch {
        // keep optimistic local state
      }
    } else {
      demoEchoRpc("settings.update", { orchestrationSettings: patch });
    }
    return nextLocal;
  }

  function resetShowcaseSnapshot(snap: Record<string, unknown>) {
    if (!isShowcaseMode) return;
    batch(() => {
      globalState.update((g) => ({
        ...g,
        messages: [],
        lastError: null,
        lastFailedPrompt: null,
        pendingCliHandoff: null,
      }));
      projects.update((list) =>
        list.map((p) => ({
          ...p,
          messages: [],
          agents: p.agents.map((a) => ({ ...a, directMessages: [] })),
        })),
      );
      chatHistoryState.set({});
      hydrateFromWorkspaceSnapshot(snap);
      composerInjectedText.set(null);
      setComposerDraft("");
    });
  }

  return {
    client,
    isDemoMode,
    pluginAgents,
    pluginSkills,
    pluginPackages,
    hasProjects,
    connectionState,
    bootProgress,
    ensureDaemonRunning,
    retryBootConnection,
    dismissBootSplash,
    daemonInfo,
    daemonStatus,
    daemonRefreshing,
    daemonRestarting,
    daemonResumingWorkers,
    daemonFeedback,
    daemonRunningWorkers,
    daemonInterruptedWorkers,
    clearDaemonFeedback,
    refreshDaemonStatus,
    requestDaemonHotRestart,
    resumeInterruptedWorkers,
    lastSeqId,
    breakerActive,
    featureFlags,
    locale,
    setLocale,
    toggleLocale,
    syncThemeMode,
    talkLevel,
    activeProjectId,
    centerTab,
    rightPaneOpen,
    rightView,
    diffCommitSha,
    settingsTab,
    projectSettingsModalId,
    openProjectSettings,
    closeProjectSettings,
    briefingArchivedIds,
    pendingChatJump,
    jumpToGlobalMessage,
    clearPendingChatJump,
    archiveCompletedSubAgents,
    fileTreeOpen,
    calendarOpen,
    auditOpen,
    surfaceTheme,
    accentTheme,
    triRolePreset,
    triRoleAccentOverride,
    sidebarRailStyle,
    cornerRadius,
    cornerStyle,
    setTriRolePreset,
    clearTriRoleAccentOverride,
    setSidebarRailStyle,
    setSurfaceTheme,
    setAccentTheme,
    setCornerRadius,
    setCornerStyle,
    surfaceThemes,
    accentThemes,
    themeLoadErrors,
    themesDir,
    themesReloading,
    themeNotice,
    refreshThemeCatalog,
    reloadThemes,
    openThemesDir,
    selectedCalendarDate,
    calendarEvents,
    skills,
    mentionTargets,
    refreshSkills,
    toggleCalendarPane,
    toggleAuditPane,
    subscribeScratchpadEvents,
    dispatchScratchpadEvent,
    subscribeLiveAssistantMessages,
    togglePluginView,
    openPluginView,
    registerPluginFileOpener,
    hasPluginFileAssociation,
    tryOpenFileWithPlugin,
    pluginsOpen,
    activePluginId,
    addCalendarEvent,
    updateCalendarEvent: calendarExt.updateCalendarEvent,
    toggleCalendarEventTodo: calendarExt.toggleCalendarEventTodo,
    toggleCalendarEvent,
    deleteCalendarEvent,
    calendarNotice: calendarExt.calendarNotice,
    holidayRegions: calendarExt.holidayRegions,
    setHolidayRegions: calendarExt.setHolidayRegions,
    toggleHolidayRegion: calendarExt.toggleHolidayRegion,
    bookmarks: calendarExt.bookmarks,
    bookmarkBackend: calendarExt.bookmarkBackend,
    bookmarksLoading: calendarExt.bookmarksLoading,
    loadBookmarks: calendarExt.loadBookmarks,
    addBookmark: calendarExt.addBookmark,
    updateBookmark: calendarExt.updateBookmark,
    deleteBookmark: calendarExt.deleteBookmark,
    updateGlobalAvatar,
    terminalMode,
    activeConversationKey,
    isConversationStreaming,
    isSubAgentActive,
    isStreaming,
    streamingText,
    streamingSender,
    streamingTurnId,
    chatQueues,
    activeQueueKey,
    activeChatQueue,
    activeConversationSteerMode,
    queueActionNotice,
    clearQueueActionNotice,
    cancelQueueItem,
    promoteQueueItem,
    refreshChatQueues,
    annaRouteTarget,
    annaRouteReceipt,
    setAnnaRouteTarget,
    sendRoutedMessage,
    clearAnnaRouteReceipt,
    workerRouteReceipt,
    clearWorkerRouteReceipt,
    directToWorker: () => {
      if (talkLevel() === "agent") {
        const ag = activeAgent();
        if (ag && typeof ag.bypassOrchestrator === "boolean") {
          return ag.bypassOrchestrator;
        }
      }
      return directToWorkerState();
    },
    setDirectToWorker,
    setSubAgentBypassOrchestrator,
    lightboxImage,
    lightboxGallery,
    lightboxIndex,
    openImageLightbox,
    openLocalImageLightbox,
    navigateImageLightbox,
    resolveLightboxFallback,
    closeImageLightbox,
    auditTurnSummary,
    activeChatScope,
    activeChatRunningTurn,
    activeChatLiveStep,
    activeChatLiveTools,
    chatRunningTurnFor,
    chatStreamStateFor,
    chatLiveStepFor,
    chatLiveToolsFor,
    auditStats,
    filteredAuditStats,
    auditStatsFilter,
    auditStatsLoading,
    setAuditStatsFilter,
    resetAuditStatsFilter,
    refreshFilteredAuditStats,
    auditEntries,
    filteredAuditEntries,
    auditHasMore,
    auditLoading,
    auditScopeFilter,
    auditKindFilter,
    setAuditScopeFilter,
    setAuditKindFilter,
    loadAuditHistory,
    refreshAuditStats,
    openAuditView,
    setShowProcessInChat,
    setUiAnimationsEnabled,
    setChatRailPosition,
    setReleaseAutoArchiveHours,
    updateAdvancedSecuritySettings,
    setFileClickAction,
    setDiffStatDisplay,
    setCloseWindowAction,
    setDefaultBusySendMode,
    openLocalFilePath,
    openLocalFilePreview,
    resolveWebLinkTitle,
    getCachedWebLinkTitle,
    resolveLocalMediaStreamUrl,
    lastFileOpenAction,
    lastFileOpenError,
    readLocalImagePreview,
    readClipboardImage,
    uploadAttachment,
    openImagePreview,
    chatHistoryState,
    activeChatHistoryState,
    chatHistoryStateFor,
    loadAnnaHistory,
    loadSubAgentHistory,
    loadActiveChatOlderHistory,
    loadChatOlderHistoryFor,
    updateStatus,
    updateTriggering,
    refreshUpdateStatus,
    triggerAppUpdate,
    cancelQueuedAppUpdate,
    cliUpdates,
    cliUpdatesChecking,
    cliInstallProgress,
    hasAnyCliUpdateAvailable,
    checkCliUpdates,
    updateCli,
    installCli,
    ignoreCliUpdateVersion,
    unignoreCliUpdateVersion,
    settings,
    botGroups,
    localUsage,
    usageRefreshing,
    refreshLocalUsage,
    refreshLocalUsageIfStale,
    windowVisible: windowVisibleSig,
    coarseNowTick,
    setWindowVisibility,
    pruneInactiveConversationMessages,
    setAntigravityUsageQuotaEnabled,
    setQuotaDisplay,
    toggleQuotaBucketDisplay,
    setQuotaProviderDisplay,
    setUserName,
    globalState,
    projects,
    activeProjects,
    archivedProjects,
    activeProject,
    activeVisibleAgents,
    activeArchivedAgents,
    activeAgent,
    activeArena,
    activeArenaCandidates,
    allPendingDecisions,
    totalCostSpent,
    totalCostBudget,
    activeExecutionPlan,
    activeModelSelection,
    enabledProviders,
    providerById,
    projectPendingCount,
    briefingProjectFilter,
    setBriefingProjectFilter,
    selectGlobalAnna,
    selectProjectWorkspace,
    selectSubAgent,
    selectDiffFile,
    toggleRightPane,
    collapseRightPane,
    showOverviewView,
    openRemotePeerView,
    closeRemotePeerCenter,
    activeRemotePeerCenterId,
    openReleaseTimelineView,
    openReleaseMatrixView,
    toggleOverviewPane,
    showDiffView,
    returnFromDiffView,
    showFilesView,
    toggleSettingsPane,
    openSettingsTab,
    openBotSettings,
    openCurrentBotSettings,
    toggleBotGroup,
    setBotGroupCollapsed,
    createBotGroup,
    renameBotGroup,
    deleteBotGroup,
    reorderProjects,
    updateGlobalPrompt,
    updateBotProfile,
    toggleFileTree,
    openLocalFileEntry,
    stopStreaming,
    connectDaemon,
    disposeConnection,
    freezeForUiOnlyExit,
    shutdownAllAndQuit,
    shuttingDownAll,
    updateProvider,
    toggleModelVisibility,
    toggleFavoriteModel,
    setDefaultGlobalCli,
    probeProviders,
    refreshCliProviders,
    updateAnnaDefaultModel,
    updateDefaultCaptainModel,
    applyQuickModelToCurrentTarget,
    switchSessionCli,
    activeSessionWorkModes,
    activeSessionWorkMode,
    setSessionWorkMode,
    retryLastFailedMessage,
    dismissSessionErrorBanner,
    dismissPendingHandoffBanner,
    cliSwitchNotice,
    clearCliSwitchNotice,
    isCurrentSessionRunning,
    updateGuardrails,
    upsertHook,
    deleteHook,
    toggleHook,
    testHook,
    upsertSchedule,
    deleteSchedule,
    toggleSchedule,
    runScheduleNow,
    spawnAgents,
    createProjectAgent,
    forkSubAgent,
    retrySubAgent,
    renameSubAgent,
    toggleSubAgentBypassOrchestrator,
    discardSubAgent,
    previewAttachment,
    sendChatMessage,
    resolveDecision,
    loadGlobalMemory,
    loadProjectMemory,
    loadActiveMemory,
    addGlobalMemoryItem,
    deleteGlobalMemoryItem,
    addProjectMemoryItem,
    deleteProjectMemoryItem,
    memoryV2Nodes,
    memoryV2Loaded,
    memoryV2Loading,
    memoryV2LastConsolidate,
    loadMemoryV2,
    recallMemoryV2,
    storeMemoryV2Node,
    updateMemoryV2Node,
    forgetMemoryV2Node,
    consolidateMemoryV2,
    addDiffComment,
    attachTerminal,
    detachTerminal,
    resizeTerminal,
    toggleTakeover,
    ptyErrorForAgent,
    isPtyTakeoverPending,
    clearPtyError,
    sendTerminalInput,
    registerPtyListener,
    completeMerge,
    mergeSubAgentWorktree,
    toggleCircuitBreaker,
    openFileInPreferredIde,
    createProject,
    loginCliAccount,
    logoutCliAccount,
    switchCliAccount,
    addCliAccountSlot,
    pauseSubAgent,
    stopSubAgent,
    stopBot,
    togglePinProject,
    archiveProjectBot,
    restoreProjectBot,
    deleteProjectBot,
    archiveSubAgent,
    restoreSubAgent,
    // V2 Single-Orchestrator Workbench & DEV Mode exports
    isDevMode,
    isShowcaseMode,
    globalRunningCount,
    runningTaskLabels,
    hasAnyRunningTask,
    activeUpdateTaskCount,
    hasActiveUpdateTasks,
    showMemoryPane,
    toggleMemoryPane,
    rollbackDirectSubAgent,
    composerInjectedText,
    injectComposerText,
    clearComposerInjectedText,
    composerDraftSetRequest,
    setComposerDraft,
    clearComposerDraftRequest,
    resetShowcaseSnapshot,
    composerPendingQuote,
    queueComposerQuote,
    clearComposerPendingQuote,
    resolveDocumentTarget,
    sendDocumentToSession,
    // Remote Control, Relay & Cross-Machine Peers (REMOTE)
    remoteConfig,
    remoteDevices,
    remotePeers,
    remotePeerSnapshots,
    remotePeerOverviews,
    remotePeerMainChats,
    remotePeerMainChatStreams,
    remotePeerBriefings,
    remotePeerBriefingLoading,
    remotePeerBriefingError,
    projectPlans,
    setProjectPlan,
    refreshProjectPlans,
    remoteActivePairing,
    remoteLoading,
    remoteError,
    refreshRemoteState,
    getRemoteConfig,
    updateRemoteConfig,
    createRemotePairing,
    exchangeRemotePairing,
    listRemoteDevices,
    revokeRemoteDevice,
    listRemotePeers,
    addRemotePeer,
    renameRemotePeer,
    removeRemotePeer,
    sendToRemotePeer,
    getRemotePeerSnapshot,
    pingRemotePeer,
    getRemotePeerOverview,
    sendRemotePeerPrompt,
    updateRemotePeerPrefs,
    getRemotePeerMainChat,
    fetchRemotePeerBriefings,
    // FastSH Windows Worker MCP
    fastshStatus,
    fastshLoading,
    fastshCheckingUpdate,
    fastshInstalling,
    fastshUpdating,
    fastshDoctorLoading,
    fastshDoctorResult,
    fastshReloading,
    fastshLastReloadResult,
    fastshError,
    getFastshStatus,
    setFastshConfig,
    installFastsh,
    updateFastsh,
    uninstallFastsh,
    runFastshDoctor,
    reloadFastshIdleWorkers,
    // Managed huacnlee/cargo Rust Build Cache Tool
    cargoToolStatus,
    cargoToolLoading,
    cargoToolCheckingUpdate,
    cargoToolInstalling,
    cargoToolUpdating,
    cargoToolError,
    hasFastshUpdateAvailable,
    hasCargoToolUpdateAvailable,
    hasToolsUpdateAvailable,
    getCargoToolStatus,
    setCargoToolEnabled,
    setCargoToolConfig,
    installCargoTool,
    updateCargoTool,
    uninstallCargoTool,
    // Global Role Profiles, Groups & Orchestration Preferences
    roleGroups,
    roleProfiles,
    roleProfilesLoading,
    roleProfilesError,
    refreshRoleProfiles,
    createRoleProfile,
    updateRoleProfile,
    batchUpdateRoleProfileGroups,
    deleteRoleProfile,
    createRoleGroup,
    updateRoleGroup,
    reorderRoleGroups,
    deleteRoleGroup,
    updateOrchestrationSettings,
    modelCooldowns,
    refreshModelCooldowns,
    clearModelCooldowns,
    // Unified Project Team Templates & Live Project Members
    projectTeams,
    projectTeamsLoading,
    refreshProjectTeams,
    upsertProjectTeam,
    deleteProjectTeam,
    applyProjectTeam,
    addProjectTeamMember,
    removeProjectTeamMember,
    reportClientPresence,
    // Wave 3 O-P1-2 / O-P1-3 helpers
    terminalHookStates,
    refreshTerminalHookStates,
    exportDiagnosticsBundle,
    probeCustomEndpoint: probeCustomEndpointRpc,
    scanExternalCliSessions: scanExternalCliSessionsRpc,
    importExternalCliSession: importExternalCliSessionRpc,
    // External MCP Server Registry
    mcpServers,
    // Declarative Custom CLI Tools Registry
    customTools,
    customToolsDir,
    customToolsLoading,
    customToolsDetectingId,
    customToolsError,
    listCustomTools,
    upsertCustomTool,
    deleteCustomTool,
    detectCustomTools,
    mcpLoading,
    mcpError,
    listMcpServers,
    createMcpServer,
    updateMcpServer,
    toggleMcpServer,
    deleteMcpServer,
    validateMcpJson,
    importMcpJson,
    // Skills Manager
    skillsCatalog,
    skillsCatalogLoading,
    skillsCatalogError,
    skillsReloading,
    refreshSkillsCatalog,
    inspectSkill,
    previewSkillImport,
    importSkills,
    createSkill,
    updateSkill,
    adoptExternalSkill,
    syncSkills,
    reloadSkills,
    checkSkillUpdates,
    upgradeSkill,
    deleteSkill,
    setSkillsWatchLease,
    listSkillGroups,
    createSkillGroup,
    updateSkillGroup,
    deleteSkillGroup,
    setSkillTags,
    openSkillInIde,
    revealSkillFolder,
    // Briefing 「交付面板」 Deliverables
    deliverables,
    refreshDeliverables,
    createDeliverable,
    openDeliverable,
    revealDeliverable,
    markDeliverableViewed,
    archiveDeliverable,
    unarchiveDeliverable,
    archiveAllDeliverables,
    deleteDeliverable,
    // Briefing V2: independent task_cards & Release ledger
    taskCards,
    releases,
    refreshTaskCards,
    refreshReleases,
    archiveExemptTaskCard,
    confirmTaskCardDelivery,
    createTodoTaskCard,
    updateTodoTaskCard,
    discardTodoTaskCard,
    startTodoTaskCard,
    startTodoTaskCards,
    previewProjectRelease,
    confirmProjectRelease,
    recordProjectRelease,
    applySniffedReleaseChannels,
    detectProjectReleaseProfiles,
    archiveProjectRelease,
    skipReleaseChannel,
    loadMessageTurnTrace,
    // Ephemeral `/side` RightPane pure-chat (`sideThread.*`, C-248)
    activeSideThreadParentKey: activeQueueKey,
    matteGrain,
    setMatteGrain,
    sceneBackdrop,
    setSceneBackdrop,
    sideChatOpen,
    sideChatFocusSeq,
    openSideChatPane,
    collapseSideChatPane,
    toggleSideChatPane,
    closeSideChatThread,
    closeAndDestroySideChat,
    openSideChatFromSlash,
    sideThreadsByParent: sideThreads.sideThreadsByParent,
    sideThreadStreams: sideThreads.sideThreadStreams,
    sideThreadDrafts: sideThreads.sideThreadDrafts,
    sideThreadMessageAttachments: sideThreads.sideThreadMessageAttachments,
    allSideThreads: sideThreads.allSideThreads,
    activeSideThreads: sideThreads.activeSideThreads,
    activeSideThreadId: sideThreads.activeSideThreadId,
    activeSideThread: sideThreads.activeSideThread,
    activeSideThreadStream: sideThreads.activeSideThreadStream,
    activeSideThreadError: sideThreads.activeSideThreadError,
    sideThreadModelOverrides: sideThreads.sideThreadModelOverrides,
    activeSideThreadModelOverride: sideThreads.activeSideThreadModelOverride,
    focusedSideThreadId: sideThreads.focusedSideThreadId,
    focusedSideThread: sideThreads.focusedSideThread,
    focusedSideThreadStream: sideThreads.focusedSideThreadStream,
    focusedSideThreadError: sideThreads.focusedSideThreadError,
    focusedSideThreadModelOverride: sideThreads.focusedSideThreadModelOverride,
    getSideThreadDraft: sideThreads.getSideThreadDraft,
    updateSideThreadDraft: sideThreads.updateSideThreadDraft,
    stageSideThreadPayload: sideThreads.stageSideThreadPayload,
    listSideThreads: sideThreads.listSideThreads,
    createSideThread: sideThreads.createSideThread,
    sendSideThreadMessage: sideThreads.sendSideThreadMessage,
    setSideThreadModelOverride: sideThreads.setSideThreadModelOverride,
    cancelSideThread: sideThreads.cancelSideThread,
    closeSideThread: sideThreads.closeSideThread,
    closeAllSideThreads: sideThreads.closeAllSideThreads,
    selectSideThread: sideThreads.selectSideThread,
    clearSideThreadError: sideThreads.clearSideThreadError,
    // Web / `nsh` Independent Visual Pin Annotator (`visualReview.*`)
    visualReviewModalOpen,
    setVisualReviewModalOpen,
    toggleVisualReviewModal,
    visualReviewSessions: visualReview.sessions,
    activeVisualReviewSessions: visualReview.activeConversationSessions,
    visualReviewPendingByConv: visualReview.pendingSubmissionsByConv,
    visualReviewDiscoveredByProject: visualReview.discoveredByProject,
    visualReviewDiscoverLoading: visualReview.discoverLoading,
    visualReviewLoading: visualReview.loading,
    visualReviewError: visualReview.error,
    listVisualReviewSessions: visualReview.listSessions,
    discoverVisualReviewTargets: visualReview.discoverTargets,
    openVisualReview: visualReview.openSession,
    submitVisualReview: visualReview.submitSession,
    closeVisualReview: visualReview.closeSession,
    consumeVisualReviewSubmissions: visualReview.consumePendingSubmissions,
    clearVisualReviewError: visualReview.clearError,
  };
}

export type AnnaStore = ReturnType<typeof createAnnaStore>;
