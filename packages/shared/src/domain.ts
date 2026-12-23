/** Canonical ANNA formal release version reported across daemon, CLI, and protocol surfaces. */
export const ANNA_APP_VERSION = "0.1.01";
export const ANNA_DAEMON_VERSION = ANNA_APP_VERSION;

/** Canonical alphabetical (A–Z) list of all supported local Coding CLI drivers. */
export const CLI_DRIVER_IDS = [
  "antigravity",
  "claude",
  "codex",
  "devin",
  "gemini",
  "grok",
  "kimi",
  "minimax",
  "omp",
  "opencode",
  "pi",
  "qwen",
] as const;

export type CliDriverId = (typeof CLI_DRIVER_IDS)[number];

/** Type guard for any supported {@link CliDriverId}. */
export function isCliDriverId(v: unknown): v is CliDriverId {
  return typeof v === "string" && (CLI_DRIVER_IDS as readonly string[]).includes(v);
}

/** Official websites / CLI documentation URLs for each supported CLI provider. */
export const CLI_OFFICIAL_URLS: Readonly<Record<CliDriverId, string>> = {
  antigravity: "https://antigravity.google/download",
  claude: "https://docs.anthropic.com/en/docs/claude-code",
  codex: "https://github.com/openai/codex",
  devin: "https://cli.devin.ai",
  gemini: "https://geminicli.com",
  grok: "https://docs.x.ai",
  kimi: "https://code.kimi.com",
  minimax: "https://www.minimax.io/code",
  omp: "https://github.com/can1357/oh-my-pi",
  opencode: "https://opencode.ai",
  pi: "https://pi.dev",
  qwen: "https://github.com/QwenLM/qwen-code",
};
import type { AnnaFeatureFlags } from "./feature-flags.ts";
import type {
  ModelCooldownEntryDTO,
  OrchestrationSettingsDTO,
  ProjectRoleOverrideDTO,
  RoleGroupDTO,
  RoleProfileDTO,
} from "./orchestration.ts";
import type {
  ChannelSyncState,
  ChannelWatermarkStatusDTO,
  ComputedChannelVersionResult,
  ProjectReleaseSyncSummaryDTO,
  ReleaseChannelSource,
  ReleaseRecordParamsDTO,
  ReleaseRemoteArtifactDTO,
  ReleaseSettlementKind,
  ReleaseSniffResultDTO,
  ReleaseVersionBump,
  ReleaseVersionPolicyDTO,
  TaskCardChannelReleaseEntryDTO,
} from "./release-channels.ts";
import {
  sanitizePostPublishSteps,
  sanitizeReleaseVersionPolicy,
} from "./release-channels";
export type {
  ChannelSyncState,
  ChannelWatermarkStatusDTO,
  ComputedChannelVersionResult,
  ProjectReleaseSyncSummaryDTO,
  ReleaseChannelSource,
  ReleaseRecordParamsDTO,
  ReleaseRemoteArtifactDTO,
  ReleaseSettlementKind,
  ReleaseSniffResultDTO,
  ReleaseVersionBump,
  ReleaseVersionPolicyDTO,
  TaskCardChannelReleaseEntryDTO,
};
export type PermissionMode = "bypass" | "ask" | "askOnWrite" | "readOnly";
export type BotKind = "dev" | "ops" | "daily";
export type ThinkingLevel = "off" | "low" | "medium" | "high" | "extra";
export type ContextWindow = "200k" | "1m";
import type {
  AccentThemeId,
  CornerStyle,
  SurfaceThemeId,
  ThemeMode,
} from "./theme-tokens.ts";
export type {
  AccentThemeId,
  CornerStyle,
  SurfaceThemeId,
  ThemeMode,
};
import type { DiffStatDisplayMode } from "./diff-stat-display.ts";
export type { DiffStatDisplayMode };
import type { PluginSidechatContext } from "./plugin-protocol.ts";
export type LocaleId = "zh" | "en";
export type FileClickAction = "reveal" | "open";
/** Action taken when the user clicks the main window close button (× / Alt+F4). */
export type CloseWindowAction = "minimize_to_tray" | "close_directly";
/** Horizontal edge where the vertical session tool & message timeline rail sits in CenterStage. */
export type ChatRailPosition = "right" | "left";

export const DEFAULT_CHAT_RAIL_POSITION: ChatRailPosition = "left";

/** Normalizes persisted/external chat rail position values (`"left"` | `"right"`, default `"left"`). */
export function normalizeChatRailPosition(raw: unknown): ChatRailPosition {
  return raw === "right" ? "right" : "left";
}
export type PortableUpgradeMode = "ui_only" | "full_stack";
export type PortableUpgradeApplyMode = "when_idle" | "immediate";
export type PortableUpgradeRequestMode = "immediate" | "idle";

/**
 * Normalizes `system.triggerUpdate` mode inputs (`mode` or legacy `applyMode`) to the
 * canonical apply mode (`"when_idle"` | `"immediate"`). Defaults to `"when_idle"`.
 */
export function resolvePortableUpgradeApplyMode(opts?: {
  mode?: PortableUpgradeRequestMode;
  applyMode?: PortableUpgradeApplyMode;
}): PortableUpgradeApplyMode {
  if (opts?.mode === "immediate") return "immediate";
  if (opts?.mode === "idle") return "when_idle";
  if (opts?.applyMode === "immediate") return "immediate";
  return "when_idle";
}
export type FsOpenPathMode = FileClickAction | "browser";
export type IsolationMode = "worktree" | "direct";

/**
 * Normalizes persisted or external isolation mode values.
 * Legacy `'readonly'` records/parameters are mapped smoothly to `'direct'`.
 */
export function normalizeIsolationMode(
  raw: string | null | undefined,
  fallback: IsolationMode = "worktree",
): IsolationMode {
  if (raw === "direct" || raw === "readonly") return "direct";
  if (raw === "worktree") return "worktree";
  return fallback;
}
export type AutoWakePolicy = "smart_batch" | "silent_only" | "always";

export type TaskChecklistStatus = "pending" | "running" | "review" | "done";

export interface TaskChecklistItem {
  id: string;
  /** 一句话言简意赅描述独立目标/要交付的工作内容（非步骤碎片） */
  title: string;
  /** 卡片展开区展示的人类可读细化说明（基于收起态目标稍作展开，严格 ≤100 字，禁止填原始 prompt） */
  summary?: string;
  /**
   * 「反馈」：Worker 完工 / 受阻时写入的精简结论（直说结果，严格 ≤100 字）。
   * 与 `summary`（需求）分离：写入 `feedback` 永不覆盖 `summary`；历史清单项无此字段时为 `undefined`。
   */
  feedback?: string;
  /** 合入主分支后由 annad 从最终 Git 提交日志自动回填的真实 commit SHA（防 rebase 漂移）。 */
  commitSha?: string;
  status: TaskChecklistStatus;
  updatedAt: number;
  /** True once this checklist item has been archived (e.g. merged into main) and excluded from active views. */
  archived?: boolean;
  /** Epoch ms when this checklist item was archived. */
  archivedAt?: number | null;
}

export type TaskChecklistItemDTO = TaskChecklistItem;

/** Front-end hot-update (秒更) bundle fields; present only when the host has `web-bundle.zip`. */
export interface MobileWebBundleInfoDTO {
  webBundleVersion: string;
  webBundleSha256: string;
  webBundleSize: number;
  /** Always `/api/mobile/web-bundle.zip` (LAN direct); relay clients use `mobile.readWebBundleChunk`. */
  webBundleUrl: string;
  /** Lowest native `versionCode` able to run this bundle; clients must not apply it on older shells. */
  minNativeVersionCode?: number;
  /** Bundle build time (ISO), when recorded in version.json. */
  webBundleBuiltAt?: string;
}

/** `GET /api/mobile/version` and WS RPC `mobile.getVersion` payload (identical JSON). */
export type MobileVersionInfoDTO =
  | ({
      available: true;
      version: string;
      versionCode: number;
      buildTime: string;
      notes: string;
      apkUrl: string;
      sha256: string;
      sizeBytes: number;
    } & Partial<MobileWebBundleInfoDTO>)
  | ({ available: false; error: string } & Partial<MobileWebBundleInfoDTO>);

/** One `mobile.readWebBundleChunk` slice; `sha256` / `version` describe the whole zip. */
export interface MobileWebBundleChunkDTO {
  chunkBase64: string;
  offset: number;
  bytesRead: number;
  totalSize: number;
  sha256: string;
  version: string;
  eof: boolean;
}

export interface HandoffDeliveryCardMeta {
  cardKind: "handoff_delivery";
  subAgentId: string;
  projectId: string;
  projectName: string;
  projectColor: string;
  code: string;
  taskTitle: string;
  isolationMode: IsolationMode;
  branch: string;
  diffStats: { add: number; del: number };
  changedFiles: string[];
  verifyPassed: boolean;
  verifyCommandRan: string | null;
  scopeViolations: string[];
  hasDirectBackup: boolean;
}

export interface DispatchCardMeta {
  dispatchKind:
    | "initial_spawn"
    | "followup_dispatch"
    | "subagent_autowake"
    | "cross_project_dispatch"
    | "project_dispatch_callback";
  correlationId?: string;
  targetCode?: string;
  projectName?: string;
  isolationMode?: IsolationMode;
  branch?: string;
}

export interface SessionCheckpointDTO {
  id: string;
  conversationKey: string;
  uptoSeqId: number;
  triggerTokens: number;
  distilledMd: string;
  previousSid: string | null;
  createdAt: number;
}
export type BotAvatarId =
  | "bot-01"
  | "bot-02"
  | "bot-03"
  | "bot-04"
  | "bot-05"
  | "bot-06"
  | "bot-07"
  | "bot-08"
  | "bot-09"
  | "bot-10"
  | "bot-11"
  | "bot-12"
  | "bot-13"
  | "bot-14"
  | "bot-15"
  | "bot-16"
  | "bot-17";

export interface BotModelConfigDTO {
  provider?: CliDriverId;
  cli?: CliDriverId;
  model?: string;
  modelId?: string;
  thinking?: ThinkingLevel;
  contextWindow?: ContextWindow;
  context?: ContextWindow;
  fastMode?: boolean;
  fast?: boolean;
  /** Optional CLI-specific work mode id (e.g. MiniMax `code`/`work`/`plan`, OpenCode `build`/`plan`, ACP `plan`). */
  workMode?: string | null;
  enableWorktree?: boolean;
  enableHeartbeat?: boolean;
  enableMemoryDocs?: boolean;
  accentIndex?: number;
  logoMode?: "auto" | "monogram";
}

export interface CliProviderExtraConfigDTO {
  enabled?: boolean;
  extraArgs?: string;
  defaultModelId?: string;
  defaultThinking?: ThinkingLevel;
  defaultContext?: ContextWindow;
  defaultFast?: boolean;
  defaultWorkMode?: string | null;
}

/**
 * Single source of truth: returns true when the user has explicitly disabled `cli` in
 * `settings.providerConfigs` (`enabled === false`). Undefined or `true` means enabled.
 */
export function isCliProviderDisabled(
  cli: CliDriverId,
  providerConfigs?: Partial<Record<CliDriverId, CliProviderExtraConfigDTO>> | null,
): boolean {
  return providerConfigs?.[cli]?.enabled === false;
}

export interface CalendarTodoItemDTO {
  id: string;
  text: string;
  done: boolean;
}

export interface CalendarEventDTO {
  id: string;
  /** Start date `YYYY-MM-DD`. */
  date: string;
  /** Start time `HH:mm`. */
  time: string;
  title: string;
  color?: string;
  tag?: string;
  botId?: string | null;
  done: boolean;
  /** Inclusive end date `YYYY-MM-DD` for multi-day events (absent = same day as `date`). */
  endDate?: string;
  /** End time `HH:mm` (absent = open-ended / point-in-time). */
  endTime?: string;
  /** All-day event (times are ignored for display). Always present on daemon payloads. */
  allDay?: boolean;
  /** Markdown rich-text notes attached to this event (optional, max 32KB). */
  notesMd?: string;
  /** Checkable sub-task checklist items under this event (optional). */
  todos?: CalendarTodoItemDTO[];
  createdAt: number;
  updatedAt: number;
}

/** A saved item in the calendar's 「收藏区」 (bookmarks shelf). */
export interface BookmarkItem {
  id: string;
  title: string;
  category: string;
  url?: string;
  author?: string;
  summary: string;
  tags?: string[];
  createdAt: number;
  updatedAt: number;
}

import type { SkillSource } from "./skills.ts";
export type { SkillSource };

export interface SkillItemDTO {
  id: string;
  name: string;
  description: string;
  source: SkillSource;
  path?: string;
  slug?: string;
  groupId?: string | null;
  tags?: string[];
}

export interface ModelPickerItemDTO {
  id: string;
  label: string;
  badge?: string;
  supports1M?: boolean;
  visibleInPicker: boolean;
  favorite: boolean;
}

export interface AnnaBotSettingsDTO {
  cli: CliDriverId;
  modelId: string;
  thinking: ThinkingLevel;
  contextWindow: ContextWindow;
  fastMode: boolean;
  workMode?: string | null;
  systemPrompt: string;
  permissionMode: PermissionMode;
  customAvatarUrl?: string | null;
}

export interface BotGroupDTO {
  id: string;
  name: string;
  kind: BotKind;
  sortOrder: number;
  collapsed: boolean;
  createdAt: number;
}

export type HookEventType =
  | "worktree.setup"
  | "worktree.teardown"
  | "subagent.done"
  | "worktree.merged"
  | "decision.created"
  | "meeting.concluded";

export type HookActionType = "shell" | "powershell" | "webhook" | "notify" | "notification";

export interface HookRuleDTO {
  id: string;
  scope: "global" | "project";
  projectId: string | null;
  name: string;
  event: HookEventType;
  actionType: HookActionType;
  targetValue: string;
  enabled: boolean;
  lastRunAt: number | null;
  lastStatus: "idle" | "ok" | "error";
  lastOutput: string | null;
  createdAt: number;
}

export type ScheduleTargetKind = "anna" | "project";
export type ScheduleTriggerKind = "cron" | "interval";
export type ScheduleExecutionKind = "agent" | "command";
export type ScheduleSessionMode = "fresh" | "reuse";
export type ScheduleResultsTo = "bot" | "debrief" | `group:${string}`;
export type ScheduleStatus = "idle" | "running" | "ok" | "error" | "skipped_precheck";
export type ScheduleRunStatus = "running" | "ok" | "error" | "skipped_precheck";

export interface ScheduleTaskDTO {
  id: string;
  name: string;
  targetKind: ScheduleTargetKind;
  projectId: string | null;
  triggerKind: ScheduleTriggerKind;
  cronExpr: string | null;
  intervalMinutes: number | null;
  prompt: string;
  enabled: boolean;
  precheckCmd: string | null;
  precheckTimeoutSec: number;
  missedRunGraceMinutes: number;
  once: boolean;
  sessionMode: ScheduleSessionMode;
  resultsTo: ScheduleResultsTo;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastStatus: ScheduleStatus;
  runCount: number;
  createdAt: number;
  /** Wave 3 N-P1-1: Execution kind ("agent" LLM prompt vs 0-Token local "command" Cron). */
  kind?: ScheduleExecutionKind;
  /** Wave 3 N-P1-1: Shell command executed with 0 tokens when `kind === "command"`. */
  commandCmd?: string | null;
  /** Wave 3 N-P1-1: SHA-256 digest of the human-approved commandCmd. */
  approvedCommandSha256?: string | null;
  /** Wave 3 N-P1-1: True when unapproved or externally mutated; blocks execution until human confirms. */
  requiresHumanConfirmation?: boolean;
}

export interface ScheduleRunDTO {
  id: string;
  scheduleId: string;
  status: ScheduleRunStatus;
  outputSummary: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface CliAccountDTO {
  id: string;
  cliDriver: CliDriverId;
  label: string;
  accountEmail: string | null;
  planLabel: string | null;
  isActive: boolean;
  lastLoginAt: number | null;
  createdAt: number;
}

export interface CliAccountStatusDTO {
  driver: CliDriverId;
  loggedIn: boolean;
  currentEmail: string | null;
  currentPlan: string | null;
  rawStatus: string;
  accounts: CliAccountDTO[];
}

export interface ChatAttachmentDTO {
  id: string;
  name: string;
  kind: "image" | "markdown" | "code" | "file";
  path?: string;
  mimeType?: string;
  dataUrl?: string;
  previewUrl?: string;
  textPreview?: string;
  sizeBytes?: number;
}

export interface FsDriveDTO {
  path: string;
  label: string;
}

export interface FsDirEntryDTO {
  name: string;
  path: string;
  kind: "dir" | "code" | "md" | "img" | "file";
  ext: string;
  language?: string;
  sizeBytes: number;
  updatedAt: number;
}

export interface FsReadFileResultDTO {
  path: string;
  name: string;
  kind: "code" | "md" | "img" | "file";
  mimeType: string;
  language?: string;
  sizeBytes: number;
  mtimeMs?: number;
  lines?: number;
  content?: string;
  dataBase64?: string;
  dataUrl?: string;
}

export interface FsOpenPathResultDTO {
  ok: true;
  path: string;
  mode: FsOpenPathMode;
  isDirectory: boolean;
}

export interface CliPricingEntryDTO {
  /** USD per 1,000,000 non-cached input tokens */
  inputPerMillion: number;
  /** USD per 1,000,000 output tokens */
  outputPerMillion: number;
  /** USD per 1,000,000 cache-read input tokens */
  cacheReadPerMillion: number;
  /** USD per 1,000,000 cache-write (creation) input tokens */
  cacheWritePerMillion: number;
}

/**
 * Transparent pricing table keyed by CLI driver (`"claude"`, `"codex"`, `"antigravity"`, `"opencode"`)
 * or specific `cli:model` (e.g. `"claude:claude-opus-4-6"`, `"opencode:deepseek-r1"`).
 */
export type CliPricingTableDTO = Record<string, CliPricingEntryDTO>;

/** Reasonable transparent default rates (USD per 1M tokens) per CLI driver. */
export const DEFAULT_CLI_PRICING: Readonly<Record<CliDriverId, CliPricingEntryDTO>> = {
  antigravity: {
    inputPerMillion: 1.25,
    outputPerMillion: 10.0,
    cacheReadPerMillion: 0.3125,
    cacheWritePerMillion: 1.25,
  },
  claude: {
    inputPerMillion: 3.0,
    outputPerMillion: 15.0,
    cacheReadPerMillion: 0.3,
    cacheWritePerMillion: 3.75,
  },
  codex: {
    inputPerMillion: 2.5,
    outputPerMillion: 10.0,
    cacheReadPerMillion: 0.25,
    cacheWritePerMillion: 0,
  },
  devin: {
    inputPerMillion: 3.0,
    outputPerMillion: 15.0,
    cacheReadPerMillion: 0.3,
    cacheWritePerMillion: 3.75,
  },
  gemini: {
    inputPerMillion: 1.25,
    outputPerMillion: 10.0,
    cacheReadPerMillion: 0.3125,
    cacheWritePerMillion: 1.25,
  },
  grok: {
    inputPerMillion: 3.0,
    outputPerMillion: 15.0,
    cacheReadPerMillion: 0.75,
    cacheWritePerMillion: 0,
  },
  kimi: {
    inputPerMillion: 0.6,
    outputPerMillion: 2.5,
    cacheReadPerMillion: 0.15,
    cacheWritePerMillion: 0,
  },
  minimax: {
    inputPerMillion: 0.3,
    outputPerMillion: 1.2,
    cacheReadPerMillion: 0.03,
    cacheWritePerMillion: 0.375,
  },
  omp: {
    inputPerMillion: 3.0,
    outputPerMillion: 15.0,
    cacheReadPerMillion: 0.3,
    cacheWritePerMillion: 3.75,
  },
  opencode: {
    inputPerMillion: 3.0,
    outputPerMillion: 15.0,
    cacheReadPerMillion: 0.3,
    cacheWritePerMillion: 3.75,
  },
  pi: {
    inputPerMillion: 3.0,
    outputPerMillion: 15.0,
    cacheReadPerMillion: 0.3,
    cacheWritePerMillion: 3.75,
  },
  qwen: {
    inputPerMillion: 0.5,
    outputPerMillion: 2.0,
    cacheReadPerMillion: 0.1,
    cacheWritePerMillion: 0,
  },
};

export interface QuotaDisplayConfigDTO {
  /** Providers explicitly hidden as a whole from the quota bar/ticker & popover. */
  hiddenProviders: CliDriverId[];
  /** Specific quota bucket keys hidden from display, formatted as `${driver}:${bucketId}`. */
  hiddenBuckets: string[];
}

export interface AnnaSettingsDTO {
  permissionMode: PermissionMode;
  preferredIde: string;
  theme: ThemeMode;
  surfaceTheme: SurfaceThemeId;
  accentTheme: AccentThemeId;
  /** Numeric base corner radius (`0..16px`; `0` = sharp, default `6px`). */
  cornerRadius?: number;
  /** Legacy binary corner style derived from `cornerRadius` for backward compatibility. */
  cornerStyle?: CornerStyle;
  locale: LocaleId;
  defaultCliDriver: CliDriverId;
  annaCliDriver: CliDriverId;
  annaBotSettings: AnnaBotSettingsDTO;
  defaultCaptainModel?: BotModelConfigDTO;
  providerConfigs?: Partial<Record<CliDriverId, CliProviderExtraConfigDTO>>;
  /** Per-CLI latestVersion strings explicitly ignored by the user for update prompts. */
  ignoredCliUpdateVersions?: Partial<Record<CliDriverId, string>>;
  favoriteModels: string[];
  modelCatalog: Record<string, ModelPickerItemDTO[]>;
  /** Legacy field name kept synced with `globalBudgetLimitUsd` for backward compatibility. */
  globalBudgetUsd: number;
  /** Manual global budget threshold in USD (any positive finite number). */
  globalBudgetLimitUsd: number;
  defaultProjectBudgetUsd: number;
  /** Master switch for budget circuit-breaker enforcement (default false). */
  budgetControlEnabled: boolean;
  /** CLI drivers subject to budget accounting & circuit-breaking when `budgetControlEnabled === true` (default `[]`). */
  budgetCliDrivers: CliDriverId[];
  /** Transparent user-configurable pricing table keyed by CLI or `cli:model`. */
  cliPricing: CliPricingTableDTO;
  copyUntrackedFiles: string[];
  antigravityUsageQuotaEnabled?: boolean;
  /** User visibility filter for the quota carousel/bar and detail popover (absent = show all). */
  quotaDisplay?: QuotaDisplayConfigDTO;
  /** How every agent addresses the user. Absent/empty = neutral 「你」/"you". Trimmed, max 40 chars. */
  userName?: string;
  /** Show thinking / tool-call steps inline in chat (default false: chat stays clean; Settings → Audit always has them). */
  showProcessInChat?: boolean;
  /** Enable UI transitions & animations globally (default true; false = instant 0ms hard-cuts everywhere). */
  uiAnimationsEnabled?: boolean;
  /** Position of the vertical session tool & message timeline rail on the chat canvas edge ("right" default | "left"). */
  chatRailPosition?: ChatRailPosition;
  /** Default action when clicking local file links in chat replies: reveal in folder (default) or open with OS default app. */
  fileClickAction?: FileClickAction;
  /** Default action when closing the main desktop window: minimize to system tray (default) or close directly. */
  closeWindowAction?: CloseWindowAction;
  /** Default send mode when submitting a message while a turn is already running ("queue" default, or "steer"). */
  defaultBusySendMode?: ChatDeliveryMode;
  /** Automatically resume interrupted turns, sub-agents, and pending chat queues on daemon restart (default false). */
  autoResumeOnRestart?: boolean;
  /** V2: Sub-agent Auto-Wake governance policy ("smart_batch" default | "silent_only" | "always"). */
  autoWakePolicy?: AutoWakePolicy;
  /** Auto-archive window in hours for completed releases (`0` = archive immediately on release, default `1`). */
  releaseAutoArchiveHours?: number;
  /** Structured global orchestration preferences (concurrency limits, release/merge policies, headless UI redline). */
  orchestrationSettings?: OrchestrationSettingsDTO;
  /** Controls where/how `+add -del` code line stats are rendered outside dedicated diff views (`"hidden"` default | `"card"` | `"branch"`). */
  diffStatDisplay?: DiffStatDisplayMode;
  /** Advanced Security Boundary: allow local_owner to probe loopback/LAN private endpoints (e.g. local Ollama/vLLM); cloud metadata 169.254.169.254 stays blocked. Default `false`. */
  allowPrivateEndpointProbe?: boolean;
  /** Advanced Security Boundary: enforce strict global memory prompt-injection guard (default `true`). When `false`, relaxes ONLY for local_owner manual writes (Workers/Agents remain strictly guarded). */
  strictMemoryInjectionGuard?: boolean;
  /** Advanced Security Boundary: allow `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY` inside `anna.yaml` `worktree.env` (default `false`); execution-injection env vars (`PATH`, `NODE_OPTIONS`, etc.) remain forbidden. */
  allowProxyEnvInAnnaYaml?: boolean;
}

/** Alias for {@link AnnaSettingsDTO}. */
export type DaemonSettings = AnnaSettingsDTO;

export type AnnaStatus = "idle" | "running" | "paused";
export type ProjectStatus = "active" | "archived";
export type OrchestratorStatus =
  | "idle"
  | "running"
  | "waiting_decision"
  | "in_meeting"
  | "paused";

export type SubAgentStatus =
  | "queued"
  | "provisioning"
  | "running"
  | "waiting"
  | "review"
  | "ok"
  | "discarded"
  | "failed"
  | "pending_gc"
  | "archived";

export type WorkerErrorCategory =
  | "invalid_argument"
  | "quota_exceeded"
  | "network_error"
  | "settle_timeout"
  | "auth_error"
  | "model_unavailable"
  | "empty_turn_abort"
  | "process_error";

export interface WorkerLastErrorDTO {
  category: WorkerErrorCategory;
  code?: string | number | null;
  message: string;
  recoveryHint?: string | null;
  at: number;
  recoverable: boolean;
}

export type TransportMode = "acp" | "stream_json" | "pty";
export type ChatChannel = "anna" | "project" | "sub_agent" | "meeting";
export type MessageSenderKind =
  | "human"
  | "anna"
  | "captain"
  | "worker"
  | "system"
  | "decision";
export type MessageTone = "green" | "amber" | "accent" | "red";

export type GlobalMemoryCategory = "redline" | "preference" | "fact" | "decision_digest";
export type ProjectMemoryCategory = "preference" | "redline" | "verified_fact" | "decision";

export type PlanStatus = "active" | "completed" | "superseded" | "cancelled";
export type PlanStepExecutionMode = "single" | "arena";
export type PlanStepStatus =
  | "queued"
  | "ready"
  | "running"
  | "waiting"
  | "review"
  | "merged"
  | "discarded"
  | "failed";

export type ArenaStatus = "running" | "comparing" | "winner_merged" | "cancelled";

export type DecisionSourceKind =
  | "mcp_ask"
  | "acp_permission"
  | "scope_fence"
  | "merge_conflict"
  | "stall_alert"
  | "budget_fuse";
export type DecisionKind = "decision" | "user_action";
export const DECISION_ACTION_HINT_MAX_LENGTH = 500;
export type DecisionActionKind = "decision" | "human_action" | "external_link";
export type DecisionRiskLevel = "low" | "medium" | "high" | "critical";
export type DecisionStatus = "pending" | "resolved" | "cancelled";

export interface DecisionRiskPreviewDTO {
  command?: string | null;
  targetPaths?: string[];
  blastRadius?: string;
  reversible?: boolean;
  riskReasons?: string[];
  dryRunOutput?: string | null;
}

export type MeetingStatus = "active" | "concluding" | "closed";
export type AnnotationStatus = "fixing" | "fixed";

export interface DaemonDiscoveryInfo {
  pid: number;
  host: string;
  port: number;
  token: string;
  wsUrl: string;
  httpUrl: string;
  version: string;
  startedAt: number;
}

export interface PendingCliHandoffDTO {
  fromCli: CliDriverId;
  fromModelId?: string | null;
  fromThinking?: ThinkingLevel | null;
  toCli: CliDriverId;
  toModelId?: string | null;
  toThinking?: ThinkingLevel | null;
  switchedAt: number;
  /** Latest journal seqId at the time of switch (used for lazy incremental context handoff). */
  switchedAtSeqId: number;
  /** Optional failed user prompt captured right before switching so the user can retry in one click. */
  lastFailedPrompt?: string | null;
}

export interface CliSwitchDividerMetaDTO {
  kind: "cli_switch_divider";
  fromCli: CliDriverId;
  fromModelId?: string | null;
  fromThinking?: ThinkingLevel | null;
  toCli: CliDriverId;
  toModelId?: string | null;
  toThinking?: ThinkingLevel | null;
  switchedAt: number;
}

/**
 * Returns true when an error category strongly recommends switching CLI engines in-place
 * (quota/rate limit, auth/subscription failure, or model unavailable).
 */
export function isCliSwitchRecommendedErrorCategory(
  category: string | null | undefined,
): boolean {
  const norm = (category ?? "").trim().toLowerCase();
  return (
    norm === "quota_exceeded" ||
    norm === "quota_limit" ||
    norm === "rate_limit" ||
    norm === "rate_limited" ||
    norm === "auth_error" ||
    norm === "model_unavailable"
  );
}

/**
 * Returns true when a raw error message indicates quota exhaustion, rate limiting, subscription
 * expiry, auth failure, or model unavailability where switching CLI engines can immediately recover.
 */
export function isCliSwitchRecommendedErrorText(text: string | null | undefined): boolean {
  const raw = (text ?? "").trim();
  if (!raw) return false;
  return /quota|rate.?limit|too many requests|\b429\b|resource_exhausted|usage limit|credit|billing|subscription|expired|unauthenticated|unauthorized|\b401\b|\b403\b|invalid api key|token expired|model.?not.?found|model.?unavailable|额度|限流|配额|订阅|鉴权|认证失败|模型不可用/i.test(
    raw,
  );
}

export interface SystemStateDTO {
  schemaVersion: number;
  annaCliDriver: CliDriverId;
  annaExternalSid: string | null;
  annaStatus: AnnaStatus;
  defaultCliDriver: CliDriverId;
  permissionMode: PermissionMode;
  annaBotSettings: AnnaBotSettingsDTO;
  /** Pending lazy context handoff after an in-place CLI switch on ANNA global session. */
  annaPendingCliHandoff?: PendingCliHandoffDTO | null;
  /** Latest structured CLI failure on ANNA global session (cleared on next healthy turn or CLI switch). */
  annaLastError?: WorkerLastErrorDTO | null;
  /** Last user prompt that failed on ANNA global session (for one-click retry after switching CLI). */
  annaLastFailedPrompt?: string | null;
  /** Official CLI-reported context occupancy in tokens for ANNA global session (null when unreported). */
  annaContextTokens?: number | null;
  /** Official CLI-reported context window size in tokens for ANNA global session (null when unreported). */
  annaContextWindow?: number | null;
  breakerActive: boolean;
  globalMemoryVersion: number;
  preferredIde: string;
  theme: ThemeMode;
  updatedAt: number;
}

export interface CliDetectedModelDTO {
  id: string;
  label: string;
  badge?: string;
  contextWindows?: ContextWindow[];
  /** Official context window upper limit in tokens reported by the CLI model catalog (e.g. 200000 / 1000000). */
  contextWindowTokens?: number;
  thinkingLevels?: ThinkingLevel[];
  supports1M?: boolean;
  supportsFast?: boolean;
}

export interface CliUsageBucketDTO {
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

export interface CliUsageResultDTO {
  driver: CliDriverId;
  available: boolean;
  source: "agy_cli_usage" | "claude_cli_usage" | "claude_local_jsonl" | "disabled" | "unavailable";
  fiveHourPct: number | null;
  fiveHourSummary: string;
  fiveHourReset: string;
  weeklyPct: number | null;
  weeklySummary: string;
  weeklyReset: string;
  buckets: CliUsageBucketDTO[];
  checkedAt: number;
  cached: boolean;
  tierName?: string;
  note?: string;
  error?: string;
}

export type CliInstallMethod =
  | "official_script"
  | "brew"
  | "bun"
  | "npm"
  | "winget"
  | "manual";

export type CliInstallStatus =
  | "idle"
  | "installing"
  | "probing"
  | "installed"
  | "error";

export interface CliInstallPlanDTO {
  cli: CliDriverId;
  officialUrl: string;
  method: CliInstallMethod;
  command: string | null;
  argv: string[];
  platform: string;
}

export interface CliInstallProgressDTO {
  cli: CliDriverId;
  status: CliInstallStatus;
  method: CliInstallMethod;
  command: string | null;
  officialUrl: string;
  message?: string | null;
  outputTail?: string | null;
  error?: string | null;
  updatedAt: number;
}

export interface CliWorkModeOptionDTO {
  id: string;
  label: string;
  labelZh?: string;
  description?: string;
  descriptionZh?: string;
}

/**
 * Verified native work-mode capabilities per CLI driver (SSOT across Daemon, Desktop & Mobile).
 * - CLIs with empty arrays (`codex`, `grok`, `pi`, `kimi` unless ACP-advertised) hide the mode menu cleanly.
 * - ACP CLIs that return live `modes.availableModes` / `configOptions[category="mode"]` dynamically enrich/override this list via {@link resolveCliWorkModes}.
 */
export const CLI_DECLARED_WORK_MODES: Readonly<Record<CliDriverId, readonly CliWorkModeOptionDTO[]>> = {
  antigravity: [
    {
      id: "default",
      label: "Default",
      labelZh: "默认",
      description: "Standard agent workflow",
      descriptionZh: "标准交互与权限流程",
    },
    {
      id: "accept-edits",
      label: "Accept Edits",
      labelZh: "自动改码",
      description: "Approve workspace file edits automatically",
      descriptionZh: "自动批准工作区文件修改",
    },
    {
      id: "auto",
      label: "Auto",
      labelZh: "自动执行",
      description: "Approve edits and safe commands automatically",
      descriptionZh: "自动批准改码与安全命令",
    },
    {
      id: "plan",
      label: "Plan",
      labelZh: "Plan 模式",
      description: "Plan carefully before executing changes",
      descriptionZh: "变更前先严谨规划方案",
    },
  ],
  claude: [
    {
      id: "default",
      label: "Code",
      labelZh: "编码",
      description: "Standard coding execution",
      descriptionZh: "常规编码与工具执行",
    },
    {
      id: "plan",
      label: "Plan",
      labelZh: "Plan 模式",
      description: "Read-only planning mode (--permission-mode plan)",
      descriptionZh: "只读规划模式（--permission-mode plan）",
    },
  ],
  codex: [],
  devin: [
    {
      id: "accept-edits",
      label: "Code",
      labelZh: "编码",
      description: "Write and edit code",
      descriptionZh: "编写并修改代码",
    },
    {
      id: "smart",
      label: "Smart",
      labelZh: "智能",
      description: "Auto-approve safe actions",
      descriptionZh: "自动批准安全操作",
    },
    {
      id: "ask",
      label: "Ask",
      labelZh: "问答",
      description: "Answer questions without code changes",
      descriptionZh: "只问答不改代码",
    },
    {
      id: "plan",
      label: "Plan",
      labelZh: "Plan 模式",
      description: "Plan changes before implementing",
      descriptionZh: "实施前先制定方案",
    },
    {
      id: "bypass",
      label: "Bypass",
      labelZh: "全放行",
      description: "Auto-approve all tool calls",
      descriptionZh: "自动放行所有工具调用",
    },
  ],
  gemini: [
    {
      id: "default",
      label: "Default",
      labelZh: "默认",
      description: "Standard Gemini CLI mode",
      descriptionZh: "标准执行模式",
    },
    {
      id: "plan",
      label: "Plan",
      labelZh: "Plan 模式",
      description: "Draft plan before editing",
      descriptionZh: "修改前先输出计划",
    },
  ],
  grok: [],
  kimi: [],
  minimax: [
    {
      id: "code",
      label: "Coding",
      labelZh: "Coding 模式",
      description: "Software engineering, file edits & terminal verification",
      descriptionZh: "代码开发、文件编辑与终端验证",
    },
    {
      id: "work",
      label: "Work",
      labelZh: "Work 模式",
      description: "Knowledge work, docs, research & deliverables",
      descriptionZh: "文档整理、调研分析与综合事务推进",
    },
    {
      id: "plan",
      label: "Plan",
      labelZh: "Plan 模式",
      description: "Review structured plan before editing files",
      descriptionZh: "先制定结构化方案，确认后再动手",
    },
  ],
  omp: [
    {
      id: "default",
      label: "Default",
      labelZh: "默认",
      description: "Standard ACP headless mode",
      descriptionZh: "标准 ACP 执行模式",
    },
    {
      id: "plan",
      label: "Plan",
      labelZh: "Plan 模式",
      description: "Read-only planning mode before code changes",
      descriptionZh: "只读规划模式，变更前先出计划",
    },
  ],
  opencode: [
    {
      id: "build",
      label: "Build",
      labelZh: "Build 模式",
      description: "Full coding & editing agent",
      descriptionZh: "完整编码与文件修改模式",
    },
    {
      id: "plan",
      label: "Plan",
      labelZh: "Plan 模式",
      description: "Read-only planning before making changes",
      descriptionZh: "只读规划分析，变更前先出方案",
    },
  ],
  pi: [],
  qwen: [
    {
      id: "default",
      label: "Default",
      labelZh: "默认",
      description: "Standard Qwen Code mode",
      descriptionZh: "标准执行模式",
    },
    {
      id: "plan",
      label: "Plan",
      labelZh: "Plan 模式",
      description: "Plan changes before implementing",
      descriptionZh: "实施前先规划方案",
    },
  ],
};

const KNOWN_MODE_ZH: Readonly<Record<string, { labelZh: string; descriptionZh?: string }>> = {
  code: { labelZh: "Coding 模式", descriptionZh: "代码开发、文件编辑与终端验证" },
  coding: { labelZh: "Coding 模式", descriptionZh: "代码开发、文件编辑与终端验证" },
  work: { labelZh: "Work 模式", descriptionZh: "文档整理、调研分析与综合事务推进" },
  plan: { labelZh: "Plan 模式", descriptionZh: "变更前先规划方案，避免盲改" },
  build: { labelZh: "Build 模式", descriptionZh: "完整编码与文件修改模式" },
  default: { labelZh: "默认", descriptionZh: "标准执行模式" },
  "accept-edits": { labelZh: "自动改码", descriptionZh: "自动批准工作区文件修改" },
  auto: { labelZh: "自动执行", descriptionZh: "自动批准改码与安全命令" },
  smart: { labelZh: "智能", descriptionZh: "自动批准安全操作" },
  ask: { labelZh: "问答", descriptionZh: "只问答不改代码" },
  bypass: { labelZh: "全放行", descriptionZh: "自动放行所有工具调用" },
  yolo: { labelZh: "全自动", descriptionZh: "自动执行所有操作" },
};

/**
 * Resolves the effective work modes supported by a CLI driver by combining live ACP-probed modes
 * with the verified static capability catalog.
 * - MiniMax Code always exposes its 3 signature modes (`code` / `work` / `plan`), deduplicating ACP `default` -> `code`.
 * - Other CLIs prefer live-probed modes when available, falling back to `CLI_DECLARED_WORK_MODES[cli]`.
 */
export function resolveCliWorkModes(
  cli: CliDriverId,
  probedModes?: readonly CliWorkModeOptionDTO[] | null,
): CliWorkModeOptionDTO[] {
  const enrich = (opt: CliWorkModeOptionDTO): CliWorkModeOptionDTO => {
    const known = KNOWN_MODE_ZH[opt.id.trim().toLowerCase()];
    return {
      id: opt.id.trim(),
      label: opt.label.trim() || opt.id.trim(),
      ...(opt.labelZh ? { labelZh: opt.labelZh } : known ? { labelZh: known.labelZh } : {}),
      ...(opt.description ? { description: opt.description } : {}),
      ...(opt.descriptionZh
        ? { descriptionZh: opt.descriptionZh }
        : known?.descriptionZh
          ? { descriptionZh: known.descriptionZh }
          : {}),
    };
  };

  if (cli === "minimax") {
    const base = CLI_DECLARED_WORK_MODES.minimax.map((m) => ({ ...m }));
    const seen = new Set<string>(["default", "code", "coding", "work", "plan"]);
    for (const raw of probedModes ?? []) {
      const id = raw.id.trim();
      const lower = id.toLowerCase();
      if (!id || seen.has(lower)) continue;
      seen.add(lower);
      base.push(enrich(raw));
    }
    return base;
  }

  if (probedModes && probedModes.length > 0) {
    const out: CliWorkModeOptionDTO[] = [];
    const seen = new Set<string>();
    for (const raw of probedModes) {
      const id = raw.id.trim();
      const lower = id.toLowerCase();
      if (!id || seen.has(lower)) continue;
      seen.add(lower);
      out.push(enrich(raw));
    }
    return out;
  }

  return CLI_DECLARED_WORK_MODES[cli].map((m) => ({ ...m }));
}

export function resolveDefaultCliWorkMode(
  cli: CliDriverId,
  probedModes?: readonly CliWorkModeOptionDTO[] | null,
  probedDefaultModeId?: string | null,
): string | null {
  const modes = resolveCliWorkModes(cli, probedModes);
  if (modes.length === 0) return null;
  if (cli === "minimax") {
    const norm = (probedDefaultModeId ?? "").trim().toLowerCase();
    if (!norm || norm === "default" || norm === "coding") return "code";
    const hit = modes.find((m) => m.id.toLowerCase() === norm);
    return hit ? hit.id : "code";
  }
  const wanted = (probedDefaultModeId ?? "").trim().toLowerCase();
  if (wanted) {
    const hit = modes.find((m) => m.id.toLowerCase() === wanted);
    if (hit) return hit.id;
  }
  return modes[0]!.id;
}

export interface CliSupplyItemDTO {
  id: CliDriverId;
  displayName: string;
  tier: "primary" | "optional";
  installed: boolean;
  ready: boolean;
  executablePath: string | null;
  version: string | null;
  preferredTransport: TransportMode;
  supportsAcp: boolean;
  supportsStreamJson: boolean;
  supportsNativeFork: boolean;
  defaultModelId?: string | null;
  models: CliDetectedModelDTO[];
  /** Work modes supported by this CLI (dynamically probed from ACP or verified native CLI flags). */
  modes?: CliWorkModeOptionDTO[];
  /** Default work mode id for this CLI (`null` when the CLI has no work mode switcher). */
  defaultModeId?: string | null;
  installHint?: string;
  officialUrl?: string;
  installCommand?: string | null;
  installMethod?: CliInstallMethod | null;
}

export type CliUpdateStatus =
  | "idle"
  | "checking"
  | "queued_idle"
  | "updating"
  | "updated"
  | "error";

export interface CliUpdateInfoDTO {
  cli: CliDriverId;
  installedVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  updateCommand: string;
  status: CliUpdateStatus;
  checkedAt: number | null;
  error?: string | null;
}

export type MemoryLayer = "l0" | "l1" | "l2" | "l3";

export const MEMORY_L0_MAX_ITEMS = 8;

export const MEMORY_DOMAINS = [
  "coding",
  "ui_dev",
  "release",
  "writing",
  "game_design",
  "ops",
  "qa",
  "general",
] as const;

export type MemoryDomain = (typeof MEMORY_DOMAINS)[number];

export interface MemoryNodeDTO {
  id: string;
  uri: string;
  layer: MemoryLayer;
  scopePrefix: string;
  domain: MemoryDomain | null;
  projectId: string | null;
  pluginId: string | null;
  category: string;
  title: string;
  content: string;
  summary: string | null;
  tags: string[];
  source: string;
  sourceRef: string | null;
  confidence: number;
  hitCount: number;
  lastHitAt: number | null;
  supersededBy: string | null;
  expiresAt: number | null;
  isActive: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface MemoryRecallHitDTO {
  node: MemoryNodeDTO;
  score: number;
  snippet: string;
  matchSource: "fts5" | "fallback";
}

export interface MemoryConsolidateActionDTO {
  kind: "expired" | "superseded" | "deduped" | "l0_demoted";
  nodeId: string;
  uri: string;
  targetUri?: string;
  supersededBy?: string;
  similarity?: number;
  reason: string;
}

export interface MemoryConsolidateResultDTO {
  dryRun: boolean;
  expiredCount: number;
  supersededCount: number;
  dedupedCount: number;
  l0DemotedCount: number;
  durationMs: number;
  actions: MemoryConsolidateActionDTO[];
}

export interface GlobalMemoryItemDTO {
  id: string;
  versionAdded: number;
  category: GlobalMemoryCategory;
  content: string;
  source: string;
  isActive: boolean;
  scopeUri?: string | null;
  domain?: MemoryDomain | null;
  createdAt: number;
  updatedAt: number;
}

export interface GlobalMemorySearchHitDTO {
  item: GlobalMemoryItemDTO;
  score: number;
  snippet: string;
  matchSource: "fts5" | "fallback";
}

// ============================================================================
// Wave 1 O-P0-3: anna.yaml, *.localhost Subdomain Proxy & Port Attribution
// ============================================================================

export interface AnnaYamlServiceSpecDTO {
  name: string;
  subdomain?: string;
  portBase: number;
  protocol?: "http" | "ws";
  healthPath?: string;
}

export interface AnnaYamlWorktreeConfigDTO {
  copyUntracked?: string[];
  symlinkDirs?: string[];
  setupCmd?: string;
  teardownCmd?: string;
  env?: Record<string, string>;
}

export interface AnnaYamlConfigDTO {
  version: number;
  verifyCmd?: string;
  worktree?: AnnaYamlWorktreeConfigDTO;
  services?: AnnaYamlServiceSpecDTO[];
}

export interface AnnaYamlInspectionDTO {
  exists: boolean;
  filePath: string | null;
  sha256: string | null;
  approvedSha256: string | null;
  approved: boolean;
  requiresConfirmation: boolean;
  hasExecutableCommands: boolean;
  config: AnnaYamlConfigDTO | null;
  errors: string[];
}

export interface SubdomainProxyRouteDTO {
  subdomain: string;
  host: string;
  url: string;
  targetHost: "127.0.0.1";
  targetPort: number;
  projectId?: string | null;
  subAgentId?: string | null;
  subAgentCode?: string | null;
  serviceName?: string | null;
  createdAt: number;
}

export interface ListeningPortDTO {
  port: number;
  pid: number;
  processName: string;
  commandLine: string | null;
  bindAddress: string;
  ownerKind: "worker" | "project" | "annad" | "external";
  projectId?: string | null;
  projectName?: string | null;
  subAgentId?: string | null;
  subAgentCode?: string | null;
  subdomainUrl?: string | null;
  safeToKill: boolean;
  killBlockedReason?: string | null;
}

export interface ProjectMemoryItemDTO {
  id: string;
  projectId: string;
  versionAdded: number;
  category: ProjectMemoryCategory;
  title: string | null;
  content: string;
  decidedBy: string;
  sourceDecisionId: string | null;
  sourceMeetingId: string | null;
  isActive: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ExecutionPlanDTO {
  id: string;
  projectId: string;
  title: string;
  goalPrompt: string;
  version: number;
  replanCount: number;
  status: PlanStatus;
  createdAt: number;
  updatedAt: number;
}

export interface PlanStepDTO {
  id: string;
  planId: string;
  projectId: string;
  stepCode: string;
  title: string;
  specMd: string;
  executionMode: PlanStepExecutionMode;
  preferredCli: CliDriverId;
  fanoutClis: CliDriverId[] | null;
  dependsOn: string[];
  allowedPaths: string[];
  verifyCmd: string | null;
  /** V2: Workspace isolation mode for this step ("worktree" | "direct"). */
  isolationMode?: IsolationMode;
  subAgentId: string | null;
  arenaId: string | null;
  sortOrder: number;
  status: PlanStepStatus;
  createdAt: number;
  updatedAt: number;
}

export interface ArenaRunDTO {
  id: string;
  projectId: string;
  planStepId: string | null;
  title: string;
  promptSpecMd: string;
  allowedPaths: string[];
  verifyCmd: string | null;
  candidateClis: CliDriverId[];
  status: ArenaStatus;
  winnerSubAgentId: string | null;
  createdAt: number;
  resolvedAt: number | null;
}

/** `companion` = standing direct-chat co-creation partner; `worker` = task-executing slot. */
export type AgentRole = "companion" | "worker";

export const AGENT_ROLES: readonly AgentRole[] = ["companion", "worker"];

/**
 * Resolves a Worker's role: an explicit persisted role wins; otherwise `bypassOrchestrator === true`
 * (direct-chat co-creation agent that never routes through ANNA) infers `companion`, and everything
 * else (worktree coding slots, regular `direct` ops / release slots) infers `worker`.
 */
export function inferAgentRole(input: {
  agentRole?: AgentRole | null;
  bypassOrchestrator?: boolean | null;
}): AgentRole {
  if (input.agentRole === "companion" || input.agentRole === "worker") return input.agentRole;
  return input.bypassOrchestrator === true ? "companion" : "worker";
}

/** Idle dispatchable statuses for which `anna_send_to_worker({ freshSession: true })` may reset a Worker in place. */
export const FRESH_SESSION_WORKER_STATUSES = ["waiting", "review", "failed"] as const;

export interface SubAgentDTO {
  id: string;
  projectId: string;
  color: string;
  planStepId: string | null;
  arenaId: string | null;
  arenaSlot: number | null;
  parentSubAgentId: string | null;
  forkGeneration: number;
  retryCount: number;
  code: string;
  handle: string;
  taskTitle: string;
  /** 任务级卡片展开区展示的人类可读细化说明（严格 ≤100 字，禁止填原始 prompt / specMd） */
  taskSummary?: string | null;
  taskSpecMd: string;
  worktreePath: string;
  branch: string;
  baseCommit: string;
  headCommit: string | null;
  portOffset: number;
  /** V2: Workspace isolation mode ("worktree" default | "direct"). */
  isolationMode?: IsolationMode;
  /** V2: True when a direct-mode pre-edit backup snapshot is available for rollback. */
  hasDirectBackup?: boolean;
  /** V2: Upstream sub-agent IDs/codes relayed via @-Handoff. */
  handoffFromIds?: string[];
  dependsOn: string[];
  allowedPaths: string[];
  cliDriver: CliDriverId;
  /** Model requested for this sub-agent on `cliDriver` (null/absent = inherit the project bot's model on the same CLI, else the CLI default). */
  modelId?: string | null;
  /** Thinking / effort level for this sub-agent (null/absent = inherit the project bot's, else the CLI default). */
  thinking?: ThinkingLevel | null;
  /** Optional CLI-specific work mode id (e.g. `code`/`work`/`plan`/`build`, null = CLI default). */
  workMode?: string | null;
  /** Wave 2 N-P0-1: Optional AgentProfile ID bound to this Worker/Bot slot (hot-switchable, zero hidden systemPrompt). */
  profileId?: string | null;
  /** Wave 3 P0-07: When true (e.g., external Fork PR checkout), ALL repo automation scripts (`anna.yaml` & `.anna/*`) are mandatorily blocked. */
  automationLocked?: boolean;
  transportMode: TransportMode;
  externalSid: string | null;
  pid: number | null;
  status: SubAgentStatus;
  takeoverActive: boolean;
  takeoverBaselineRef: string | null;
  /** When true, user chats directly with this Worker without routing through ANNA or triggering Auto-Wake. */
  bypassOrchestrator?: boolean;
  /**
   * Agent role: `companion` = standing direct-chat co-creation partner; `worker` = task executor
   * (worktree coding slot / direct ops-release slot). Always resolved in DTOs (explicit value, else
   * inferred via {@link inferAgentRole}).
   */
  agentRole?: AgentRole;
  merged: boolean;
  mergedCommit: string | null;
  discardedReason: string | null;
  verifyPassed: boolean | null;
  verifyDurationMs: number | null;
  stallCount: number;
  lastDiffHash: string | null;
  diffAdd: number;
  diffDel: number;
  scopeViolations: string[];
  /** Independent deliverable goal checklist items maintained by captain & sub-agent. */
  checklist?: TaskChecklistItem[];
  handoffSummaryMd: string | null;
  rawLogPath: string;
  costSpentUsd: number;
  lastHeartbeatAt: number;
  /** Timestamp (ms epoch) when the one-time `review` Auto-Wake notification was delivered to ANNA (`null` = not yet delivered). */
  reviewNotifiedAt?: number | null;
  /** Structured category of the latest Worker execution failure (cleared on next healthy turn). */
  lastErrorCategory?: WorkerErrorCategory | null;
  /** Concise human-readable summary of the latest Worker execution failure (truncated). */
  lastErrorMessage?: string | null;
  /** Actionable recovery hint for ANNA / user (e.g. switch CLI/model, re-auth, check network). */
  lastErrorRecoveryHint?: string | null;
  /** Timestamp (ms epoch) when the latest Worker execution failure was recorded. */
  lastErrorAt?: number | null;
  /** Unified structured error payload (cleared automatically on next healthy turn). */
  lastError?: WorkerLastErrorDTO | null;
  /** Pending lazy context handoff after an in-place CLI engine switch on this Worker. */
  pendingCliHandoff?: PendingCliHandoffDTO | null;
  /** Last user prompt that failed on this Worker (for one-click retry after switching CLI). */
  lastFailedPrompt?: string | null;
  /** Timestamp (ms epoch) when this Worker was gracefully interrupted by a Strategy A Daemon hot-restart (null/absent when not interrupted). */
  interruptedAt?: number | null;
  /** Convenience boolean: true when `status === "waiting"` and `interruptedAt != null` (ready for one-click resume). */
  interruptedByRestart?: boolean;
  /** Optional global role profile ID (`role_worker`, `role_ui_designer`, ...) bound at spawn time. */
  roleId?: string | null;
  /** Non-null when concurrency limit triggered automatic fallback to `fallbackModel` at spawn time. */
  fallbackReason?: string | null;
  /** Non-null when this Worker is currently executing an Agent-driven release (`R-xxx`), suppressing duplicate `C-xxx` cards. */
  activeReleaseId?: string | null;
  /** Official CLI-reported context occupancy in tokens for this Worker session (null when unreported). */
  contextTokens?: number | null;
  /** Official CLI-reported context window size in tokens for this Worker session (null when unreported). */
  contextWindow?: number | null;
  /** Optional wave-archive timestamp (ms epoch; null/absent = active wave, non-null = collapsed into history archive). */
  archivedAt?: number | null;
  /** Orchestration V2: Optional joinGroup barrier membership for single aggregated Auto-Wake. */
  joinGroupId?: string | null;
  joinExpectedCount?: number | null;
  joinPolicy?: JoinGroupPolicy | null;
  createdAt: number;
  updatedAt: number;
}

export type JoinGroupPolicy = "all_settled" | "fail_fast";

export interface JoinGroupSpecDTO {
  groupId: string;
  expectedCount: number;
  joinPolicy?: JoinGroupPolicy;
}

export interface ForwardedFromMetaDTO {
  subAgentId: string;
  projectId?: string | null;
  code: string;
  modelLabel: string;
  cardCode?: string | null;
  projectName?: string | null;
  seqId: number;
  charCount: number;
  note?: string | null;
}

export interface DecisionApprovalBindingDTO {
  action: string;
  projectId: string;
  channelId?: string | null;
  targetCommit?: string | null;
  argsHash: string;
  expiresAt: number;
}

export interface ArenaCandidateComparisonDTO {
  subAgentId: string;
  code: string;
  arenaSlot: number | null;
  cliDriver: CliDriverId;
  branch: string;
  portOffset: number;
  status: SubAgentStatus;
  diffAdd: number;
  diffDel: number;
  changedFiles: string[];
  scopeViolations: string[];
  verifyPassed: boolean | null;
  verifyDurationMs: number | null;
  costSpentUsd: number;
  handoffSummaryMd: string | null;
  updatedAt: number;
}

export interface ArenaComparisonDTO {
  arena: ArenaRunDTO;
  candidates: ArenaCandidateComparisonDTO[];
}

export interface MeetingDTO {
  id: string;
  projectId: string;
  topic: string;
  participantAgentIds: string[];
  moderatorCli: CliDriverId;
  status: MeetingStatus;
  roundCount: number;
  maxRounds: number;
  consensusSummaryMd: string | null;
  memoryEntryId: string | null;
  createdAt: number;
  closedAt: number | null;
}

export type {
  ExplicitUserNotificationResult,
  MessageVisibility,
  ResolvedAutoWakeDisplay,
} from "./autowake-visibility";
export {
  extractExplicitUserNotification,
  extractFinalDeliveryMarker,
  isBackgroundAutoWakeMessage,
  isCollapsedAutoWakeMessage,
  resolveAutoWakeMessageDisplay,
  shouldShowMessageInMainChat,
} from "./autowake-visibility";

export interface MessageDTO {
  id: string;
  seqId: number;
  channel: ChatChannel;
  projectId: string | null;
  subAgentId: string | null;
  meetingId: string | null;
  senderKind: MessageSenderKind;
  senderName: string;
  subtag: string | null;
  tone: MessageTone | null;
  contentMd: string;
  reviewLoc: string | null;
  decisionId: string | null;
  attachments?: ChatAttachmentDTO[];
  mentions?: string[];
  meta: Record<string, unknown> | null;
  createdAt: number;
}

export interface DecisionOptionDTO {
  id: string;
  label: string;
  sub: string;
  rec?: boolean;
  grantTrustRule?: boolean;
}

export interface DecisionCardDTO {
  id: string;
  seqId: number;
  projectId: string;
  projectName?: string;
  projectColor?: string;
  subAgentId: string | null;
  sourceKind: DecisionSourceKind;
  category: string;
  riskLevel: DecisionRiskLevel;
  kicker: string;
  title: string;
  description: string;
  commandPreview: string | null;
  /** C-184: High-level card kind (`decision` = default choice/approval, `user_action` = external human blocker). */
  kind?: DecisionKind;
  /** C-184: Concise one-line prompt telling the user what external action to take before continuing. */
  actionHint?: string | null;
  /** O-P0-1: Handover card type (`decision` | `human_action` | `external_link`). */
  actionKind?: DecisionActionKind;
  /** O-P0-1: Validated `http(s)://` target URL when `actionKind === 'external_link'`. */
  externalUrl?: string | null;
  /** O-P0-1: Step-by-step human action guidance for `human_action` / `external_link`. */
  actionInstructions?: string | null;
  /** O-P0-1: Structured high-risk operation preview (blast radius, target paths, reversibility, reasons). */
  riskPreview?: DecisionRiskPreviewDTO | null;
  options: DecisionOptionDTO[];
  recommendedOptionId: string | null;
  status: DecisionStatus;
  chosenOptionId: string | null;
  resolvedFromChannel: "anna" | "project" | "sub_agent" | null;
  trustFingerprint: string | null;
  memoryEntryId: string | null;
  /** Orchestration V2: Optional hash-bound single-use approval payload (e.g. Mode A formal public/release channels). */
  approvalBinding?: DecisionApprovalBindingDTO | null;
  /** Orchestration V2: Epoch ms when single-use approval token was consumed (null = unconsumed). */
  approvalConsumedAt?: number | null;
  createdAt: number;
  resolvedAt: number | null;
}

/** Alias for `DecisionCardDTO` used across decision protocol consumers. */
export type DecisionDTO = DecisionCardDTO;

export interface DiffAnnotationDTO {
  id: string;
  projectId: string;
  subAgentId: string;
  filePath: string;
  hunkHeader: string | null;
  lineIndex: number;
  oldLine: number | null;
  newLine: number | null;
  codeSnippet: string;
  commentText: string;
  status: AnnotationStatus;
  createdAt: number;
  fixedAt: number | null;
}

export interface DiffLineDTO {
  lineIndex: number;
  oldLine: number | null;
  newLine: number | null;
  type: "add" | "del" | "ctx";
  content: string;
  annotations: DiffAnnotationDTO[];
}

export interface DiffHunkDTO {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLineDTO[];
}

export interface DiffFileSummaryDTO {
  filePath: string;
  oldPath?: string;
  flag: "A" | "M" | "D" | "R";
  add: number;
  del: number;
  scopeViolated: boolean;
  fixingAnnotationsCount: number;
}

export interface DiffFileDTO extends DiffFileSummaryDTO {
  hunks: DiffHunkDTO[];
}

export interface WorktreeDiffResultDTO {
  subAgentId: string;
  branch: string;
  baseCommit: string;
  rawPatch: string;
  stats: { add: number; del: number };
  files: DiffFileDTO[];
  scopeViolations: string[];
  annotations: DiffAnnotationDTO[];
}

export interface WorktreeMergeResultDTO {
  merged: boolean;
  mergedCommit?: string;
  /** True when merged with `keepWarm: true` / `postMerge: "keep_warm"` (default: worktree retained & aligned to main, worker returned to `waiting`). */
  keptWarm?: boolean;
  /** Resulting worker status after merge (`waiting` by default when keptWarm, `ok` or `pending_gc` when explicitly archived). */
  workerStatus?: SubAgentStatus;
  failedStep?: 1 | 2 | 3 | 4;
  failedStage?: "preflight" | "rebase" | "merge" | "verify";
  errorDetail?: string;
  outputTail?: string;
  conflictFiles?: string[];
  unlockedStepCodes?: string[];
  decisionCardId?: string;
}

export interface AgentLogItemDTO {
  ts: string;
  tag: "acp" | "mcp" | "tool" | "ok" | "warn" | "err";
  msg: string;
}

export interface ProjectSummaryDTO {
  id: string;
  name: string;
  slug: string;
  handle: string;
  rootPath: string;
  defaultBranch: string;
  integrationBranch: string;
  botKind: BotKind;
  groupId: string | null;
  sortOrder?: number;
  avatarId: string | null;
  description?: string | null;
  systemPrompt: string | null;
  permissionPolicy?: PermissionMode | null;
  modelConfig: BotModelConfigDTO | null;
  color: string;
  logoPath: string | null;
  logoUrl: string | null;
  logoMode?: "auto" | "monogram";
  orchestratorCli: CliDriverId;
  orchestratorStatus: OrchestratorStatus;
  verifyCmd: string | null;
  setupHookCmd: string | null;
  teardownHookCmd: string | null;
  memoryVersion: number;
  stallCount: number;
  costSpentUsd: number;
  costBudgetUsd: number;
  /** Manual per-project budget threshold in USD (synced with `costBudgetUsd`). */
  budgetLimitUsd?: number;
  status: ProjectStatus;
  archived: boolean;
  pinned?: boolean;
  pinnedAt?: number | null;
  pendingDecisionsCount: number;
  subAgents: SubAgentDTO[];
  activeMeetingId: string | null;
  /** Additive V2 Briefing ledger counters & multi-channel release configuration. */
  nextCardSeq?: number;
  nextReleaseSeq?: number;
  releaseChannels?: string[];
  /** Structured per-project release channels/profiles (supports agent-driven, script, record, and milestone flows). */
  releaseProfiles?: ReleaseProfileDTO[];
  /** Live per-channel independent version & Git watermark synchronization summary (Release V2.5). */
  releaseSync?: ProjectReleaseSyncSummaryDTO;
  /** True when the project root contains `scripts/package-portable.ps1` for smooth legacy default portable release support. */
  hasPortablePackager?: boolean;
  /** True when the project root directory is an initialized Git repository (contains `.git`). */
  isGitRepo?: boolean;
  /** Project roster: enabled role profile IDs (null/absent = all global roles enabled by default). */
  enabledRoles?: string[] | null;
  /** Project roster: per-role overrides (`primaryModel`, `fallbackModel`, `rolePrompt`) keyed by role ID. */
  roleOverrides?: Record<string, ProjectRoleOverrideDTO>;
  /** Optional last applied Project Team Template ID (`team_*`). */
  activeTeamId?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectDetailDTO extends ProjectSummaryDTO {
  activePlan: ExecutionPlanDTO | null;
  planSteps: PlanStepDTO[];
  activeMeeting: MeetingDTO | null;
  arenas: ArenaRunDTO[];
  pendingDecisions: DecisionCardDTO[];
}

export interface ProjectMemoryPanelDTO {
  projectId: string;
  version: number;
  estimatedTokens: number;
  stallCount: number;
  activePlan: ExecutionPlanDTO | null;
  planSteps: PlanStepDTO[];
  preferences: ProjectMemoryItemDTO[];
  redlines: ProjectMemoryItemDTO[];
  decisions: ProjectMemoryItemDTO[];
  verifiedFacts: ProjectMemoryItemDTO[];
  fenceMatrix: Array<{
    subAgentId: string;
    code: string;
    allowedPaths: string[];
    scopeViolations: string[];
  }>;
}

/** Max messages per project in `WorkspaceSnapshotDTO.projectRecentMessages`. */
export const PROJECT_RECENT_MESSAGES_LIMIT = 30;

/**
 * In-flight streaming turn snapshot buffered by `annad` so a newly attached UI client
 * (e.g. after `ui_only` hot-swap or "Exit UI Only" relaunch) seamlessly restores the
 * partial markdown already streamed before connect and appends subsequent `chat.delta` frames.
 */
export interface ActiveStreamSnapshotDTO {
  channel: ChatChannel;
  turnId: string;
  senderName: string;
  projectId?: string;
  subAgentId?: string;
  meetingId?: string;
  text: string;
  updatedAt: number;
}

export interface WorkspaceSnapshotDTO {
  /** Pending queued messages per conversationKey (only non-empty queues). */
  chatQueues?: Record<string, ChatQueueItemDTO[]>;
  /** Currently streaming in-flight turn text buffers for seamless UI attach/reconnect. */
  activeStreams?: ActiveStreamSnapshotDTO[];
  systemState: SystemStateDTO;
  settings?: AnnaSettingsDTO;
  /** Runtime V2 feature flags resolved by annad (synced to desktop/mobile clients on hello). */
  featureFlags?: AnnaFeatureFlags;
  /** Active runtime 429 model cooldown entries (synced on hello & live-updated via orchestration.cooldownUpdated). */
  modelCooldowns?: ModelCooldownEntryDTO[];
  cliSupply: CliSupplyItemDTO[];
  cliAccounts?: Partial<Record<CliDriverId, CliAccountDTO[]>>;
  globalMemory: GlobalMemoryItemDTO[];
  botGroups: BotGroupDTO[];
  projects: ProjectSummaryDTO[];
  pendingDecisions: DecisionCardDTO[];
  recentAnnaMessages: MessageDTO[];
  /**
   * Per active (non-archived) project: its newest human / bot messages of the project channel
   * (sender kinds human / anna / captain / worker; decision cards and system notices excluded —
   * pending cards come in `pendingDecisions`), at most `PROJECT_RECENT_MESSAGES_LIMIT` each, oldest
   * first. Projects without such messages are omitted.
   */
  projectRecentMessages?: Record<string, MessageDTO[]>;
  hooks?: HookRuleDTO[];
  schedules?: ScheduleTaskDTO[];
  calendarEvents?: CalendarEventDTO[];
  deliverables?: DeliverableDTO[];
  /** Additive Briefing V2: independent delivery-round task cards ledger. */
  taskCards?: TaskCardDTO[];
  /** Additive Briefing V2: Release reconciliation & R-xxx archive ledger. */
  releases?: ReleaseDTO[];
  skills?: SkillItemDTO[];
  /** Global Role Profile library synced on `system.hello`. */
  roleProfiles?: RoleProfileDTO[];
  /** Global Role Groups synced on `system.hello` (defaults: 编程 + 未分组 + user custom groups). */
  roleGroups?: RoleGroupDTO[];
  /**
   * `mobile` = slim remote-control snapshot (mobile app / relay `system.hello`): archived Workers
   * dropped, `taskSpecMd` / `handoffSummaryMd` blanked (load via `project.get`), `globalMemory` empty,
   * no `projectRecentMessages` / `skills` / `calendarEvents`, no `meta.trace`. Absent = full snapshot.
   */
  snapshotProfile?: "full" | "mobile";
}

// ============================================================================
// Agent execution trace (thinking summaries, tool calls) — live + persisted audit trail
// ============================================================================

export type AgentTraceKind = "thought" | "tool" | "info" | "warn";
export type AgentTraceStatus = "running" | "ok" | "error";
export type AgentTraceScopeKind = "anna" | "bot" | "subagent";

/** Who produced a trace step. */
export interface AgentTraceScopeDTO {
  kind: AgentTraceScopeKind;
  /** "anna" for ANNA; projectId for a project bot (captain); subAgentId; groupChatId. */
  id: string;
  /** Display name (ANNA / bot name / sub-agent name / group chat title). */
  name: string;
  projectId: string | null;
}

/** One step of an agent turn. Size-capped server side (detail/result ≤ 4000 chars, args ≤ 2000). */
export interface AgentTraceItemDTO {
  /** Stable per step: a running tool step is re-sent with the same id once it finishes. */
  id: string;
  turnId: string;
  /** Epoch ms when the step started. */
  ts: number;
  kind: AgentTraceKind;
  /** Short one-liner, e.g. "Thinking", "anna_list_projects_overview", "Shell: ls". */
  title: string;
  /** Thinking summary / notice text. */
  detail?: string;
  toolName?: string;
  /** Tool arguments summary (JSON or text). */
  args?: string;
  /** Tool result summary. */
  result?: string;
  /** Tool steps only. */
  status?: AgentTraceStatus;
  durationMs?: number;
  /**
   * Set on slim `audit.list` rows (`view: "summary" | "compact"`): the step has `detail` / `args` /
   * `result` text that was stripped from the list — load it with `audit.getDetail`.
   */
  hasDetail?: boolean;
}

export type AgentTurnStatus = "running" | "ok" | "error" | "aborted";

/** One agent turn (prompt → reply) for telemetry. */
export interface AgentTurnSummaryDTO {
  turnId: string;
  scope: AgentTraceScopeDTO;
  cli: CliDriverId;
  startedAt: number;
  endedAt: number | null;
  status: AgentTurnStatus;
  stepCount: number;
  toolCallCount: number;
  durationMs: number | null;
  /** Model actually requested for the turn (null = CLI default). */
  modelId?: string | null;
  /** Native token usage reported by the CLI for this turn; null when the CLI reported none (never estimated). */
  usage?: AgentTokenUsageDTO | null;
  /** cacheRead / (input + cacheCreation + cacheRead) × 100; null when total input is 0 or unknown. */
  cacheHitPct?: number | null;
  /** Real CLI/ACP termination reason once ended (e.g. `"end_turn"`, `"cancelled"`, `"process_exit"`, `"error"`). Null/absent while actively running. */
  stopReason?: string | null;
  /** Real CLI process exit code once exited (`0` = normal exit, non-zero = error; null/absent while still live). */
  exitCode?: number | null;
  /** True while the underlying CLI turn/process is still actively executing; false once ended or exited. */
  processAlive?: boolean;
}

/**
 * Single source of truth for whether an agent turn is truly actively executing.
 * Strictly requires:
 * - `status === "running"`
 * - `endedAt === null` (or undefined)
 * - `processAlive !== false`
 * - `exitCode === null || exitCode === undefined` (any numeric exitCode, including `0`, means process exited)
 * - `stopReason` absent/empty (any non-empty stopReason such as `"end_turn"` / `"cancelled"` means turn ended)
 */
export function isAgentTurnActivelyRunning(
  turn:
    | Pick<AgentTurnSummaryDTO, "status" | "endedAt" | "stopReason" | "exitCode" | "processAlive">
    | null
    | undefined,
): boolean {
  if (!turn) return false;
  if (turn.status !== "running") return false;
  if (turn.endedAt !== null && turn.endedAt !== undefined) return false;
  if (turn.processAlive === false) return false;
  if (typeof turn.exitCode === "number") return false;
  if (typeof turn.stopReason === "string" && turn.stopReason.trim().length > 0) return false;
  return true;
}

/**
 * Token usage taken strictly from the CLI's own fields (zero estimation).
 * - claude stream-json: input_tokens / cache_creation_input_tokens / cache_read_input_tokens / output_tokens
 * - codex turn.completed: input_tokens / cached_input_tokens / output_tokens
 *   (codex's input_tokens INCLUDES the cached part → inputTokens = input_tokens − cached_input_tokens)
 * - agy (ACP / print): whatever native usage fields exist; absent → the whole usage is null.
 * `inputTokens` is the NON-cached, non-cache-write input, so total input = input + cacheCreation + cacheRead.
 * A field the CLI does not report is null (not 0).
 */
export interface AgentTokenUsageDTO {
  inputTokens: number | null;
  cacheCreationTokens: number | null;
  cacheReadTokens: number | null;
  outputTokens: number | null;
  /**
   * Reasoning/thinking tokens when the CLI reports them separately (e.g. codex `reasoning_output_tokens`,
   * agy thinking counts). Claude folds thinking into output_tokens and reports no split → null.
   * Whether outputTokens already includes them is CLI-specific; never add them twice.
   */
  thinkingTokens?: number | null;
  /**
   * Actual current context-window occupancy in tokens at the end of the turn (e.g. ACP
   * `session/update` `usage_update.used`), distinct from cumulative multi-step billing sums in
   * `inputTokens + cacheReadTokens`. Used by rolling context distillation to avoid false-positive
   * evictions on multi-tool-call turns.
   */
  contextTokens?: number | null;
  /**
   * Official context window size in tokens reported by the CLI (e.g. ACP `usage_update.size` or
   * Claude `result.modelUsage[model].contextWindow`). Null/absent when unreported.
   */
  contextWindow?: number | null;
}

export interface ContextUsageDisplay {
  usedTokens: number;
  windowTokens: number;
  usedPct: number;
  pctLabel: string;
  compactUsed: string;
  compactWindow: string;
  tooltip: string;
}

/** Formats a token count cleanly for compact UI tooltips (e.g. 180000 -> "180k", 1000000 -> "1M"). */
export function formatCompactTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens < 0) return "0";
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    const rounded = m >= 10 ? Math.round(m) : Number(m.toFixed(1));
    return `${rounded}M`;
  }
  if (tokens >= 1_000) {
    const k = tokens / 1_000;
    const rounded = k >= 10 ? Math.round(k) : Number(k.toFixed(1));
    return `${rounded}k`;
  }
  return String(Math.round(tokens));
}

/**
 * Resolves the effective official context window upper bound in tokens.
 * Priority: CLI-reported official window -> CLI model catalog window -> session configured window ("1m" / "200k").
 */
export function resolveContextWindowTokens(input: {
  officialWindowTokens?: number | null;
  modelWindowTokens?: number | null;
  configuredWindow?: ContextWindow | string | null;
}): number | null {
  if (
    typeof input.officialWindowTokens === "number" &&
    Number.isFinite(input.officialWindowTokens) &&
    input.officialWindowTokens > 0
  ) {
    return Math.floor(input.officialWindowTokens);
  }
  if (
    typeof input.modelWindowTokens === "number" &&
    Number.isFinite(input.modelWindowTokens) &&
    input.modelWindowTokens > 0
  ) {
    return Math.floor(input.modelWindowTokens);
  }
  const cfg = (input.configuredWindow ?? "").trim().toLowerCase();
  if (cfg === "1m") return 1_000_000;
  if (cfg === "200k") return 200_000;
  return null;
}

/**
 * Computes compact composer footer context occupancy percentage strictly from official CLI token data.
 * Returns `null` whenever official `contextTokens` or `contextWindowTokens` is absent/non-positive
 * (never estimates from text length).
 */
export function computeContextUsageDisplay(
  contextTokens: number | null | undefined,
  contextWindowTokens: number | null | undefined,
): ContextUsageDisplay | null {
  if (
    typeof contextTokens !== "number" ||
    !Number.isFinite(contextTokens) ||
    contextTokens <= 0
  ) {
    return null;
  }
  if (
    typeof contextWindowTokens !== "number" ||
    !Number.isFinite(contextWindowTokens) ||
    contextWindowTokens <= 0
  ) {
    return null;
  }
  const usedTokens = Math.round(contextTokens);
  const windowTokens = Math.round(contextWindowTokens);
  const rawPct = (usedTokens / windowTokens) * 100;
  const usedPct = Math.min(100, Math.max(1, Math.round(rawPct)));
  const compactUsed = formatCompactTokenCount(usedTokens);
  const compactWindow = formatCompactTokenCount(windowTokens);
  return {
    usedTokens,
    windowTokens,
    usedPct,
    pctLabel: `${usedPct}%`,
    compactUsed,
    compactWindow,
    tooltip: `${compactUsed} / ${compactWindow} (${usedPct}%)`,
  };
}

/** cacheRead / (input + cacheCreation + cacheRead) × 100, or null when unknown / zero. */
export function computeCacheHitPct(u: AgentTokenUsageDTO | null | undefined): number | null {
  if (!u || u.cacheReadTokens === null) return null;
  const total = (u.inputTokens ?? 0) + (u.cacheCreationTokens ?? 0) + u.cacheReadTokens;
  return total > 0 ? (u.cacheReadTokens / total) * 100 : null;
}

/**
 * Effective context window occupancy in tokens for a turn.
 * Prefers the CLI's native context-window gauge (`contextTokens`, e.g. ACP `usage_update.used`)
 * when reported, falling back to `inputTokens + cacheCreationTokens + cacheReadTokens`.
 * Returns null when none of these fields were reported.
 */
export function computeTurnTotalContextTokens(u?: AgentTokenUsageDTO | null): number | null {
  if (!u) return null;
  if (typeof u.contextTokens === "number" && Number.isFinite(u.contextTokens) && u.contextTokens >= 0) {
    return u.contextTokens;
  }
  if (u.inputTokens === null && u.cacheCreationTokens === null && u.cacheReadTokens === null) {
    return null;
  }
  return (u.inputTokens ?? 0) + (u.cacheCreationTokens ?? 0) + (u.cacheReadTokens ?? 0);
}

export interface AuditTraceEntryDTO {
  scope: AgentTraceScopeDTO;
  item: AgentTraceItemDTO;
}

/**
 * `audit.list` row projection:
 * - `"summary"` (default): `{ scope, item }` rows WITHOUT `detail` / `args` / `result` (title capped to
 *   one line, `hasDetail` flags stripped text) — expand a row with `audit.getDetail`.
 * - `"compact"`: same summary data, columnar (`compact` field, `items` empty) with scopes / turnIds
 *   de-duplicated — smallest wire size; decode with `decodeAuditListCompact`.
 * - `"full"`: legacy rows carrying the complete stored step (args / result / detail).
 */
export type AuditListView = "summary" | "compact" | "full";

/** Max chars of a step title in slim `audit.list` rows (the full title comes with `audit.getDetail`). */
export const AUDIT_SUMMARY_TITLE_MAX = 96;

/**
 * One columnar `audit.list` row: `[scopeIdx, turnIdx, id, ts, kind, title, toolName, status,
 * durationMs, hasDetail]` (indexes into `AuditListCompactDTO.scopes` / `.turnIds`).
 */
export type AuditCompactRowDTO = [
  scopeIdx: number,
  turnIdx: number,
  id: string,
  ts: number,
  kind: AgentTraceKind,
  title: string,
  toolName: string | null,
  status: AgentTraceStatus | null,
  durationMs: number | null,
  hasDetail: 0 | 1,
];

export interface AuditListCompactDTO {
  scopes: AgentTraceScopeDTO[];
  turnIds: string[];
  rows: AuditCompactRowDTO[];
}

/** Expands a columnar `audit.list` (`view: "compact"`) payload back into `{ scope, item }` summary rows. */
export function decodeAuditListCompact(compact: AuditListCompactDTO | null | undefined): AuditTraceEntryDTO[] {
  if (!compact || !Array.isArray(compact.rows)) return [];
  const out: AuditTraceEntryDTO[] = [];
  for (const row of compact.rows) {
    if (!Array.isArray(row)) continue;
    const [scopeIdx, turnIdx, id, ts, kind, title, toolName, status, durationMs, hasDetail] = row;
    const scope = compact.scopes[scopeIdx];
    const turnId = compact.turnIds[turnIdx];
    if (!scope || typeof turnId !== "string" || typeof id !== "string") continue;
    out.push({
      scope,
      item: {
        id,
        turnId,
        ts,
        kind,
        title,
        ...(toolName ? { toolName } : {}),
        ...(status ? { status } : {}),
        ...(typeof durationMs === "number" ? { durationMs } : {}),
        ...(hasDetail ? { hasDetail: true } : {}),
      },
    });
  }
  return out;
}

export type AuditTimeRange = "all" | "today" | "7d" | "30d";

export interface AuditStatsFilterDTO {
  /** Convenience time range preset ("all" | "today" | "7d" | "30d"). */
  range?: AuditTimeRange;
  /** Explicit lower-bound epoch ms on `started_at` (takes precedence over `range` when provided). */
  sinceMs?: number;
  /** Filter by CLI driver. */
  cli?: CliDriverId;
  /** Filter by exact model ID. */
  modelId?: string;
  /** Filter by object scope: "all" | "anna" | "subagent" | "bot:<projectId>" | "groupchat:<id>". */
  scope?: string;
  /** Case-insensitive keyword search matching `model_id`, `cli`, or `scope_name`. */
  query?: string;
}

export type AuditModelUsageRowDTO = AuditUsageAggregateDTO & {
  cli: CliDriverId;
  modelId: string | null;
};

export type AuditProjectUsageRowDTO = AuditUsageAggregateDTO & {
  /** `"anna"` for ANNA global orchestrator, or projectId (fallback to scope key when unowned). */
  id: string;
  kind: "anna" | "project";
  name: string;
  projectId: string | null;
};

export interface AuditStatsDTO {
  runningTurns: AgentTurnSummaryDTO[];
  totalTurns: number;
  totalToolCalls: number;
  lastTurnDurationMs: number | null;
  /** Sums over persisted turns that reported usage (null when no turn reported any). */
  usageTotals?: AgentTokenUsageDTO | null;
  /** Overall cache hit % over those turns (computeCacheHitPct of usageTotals). */
  cacheHitPct?: number | null;
  /** Same, for the most recent turn that reported usage. */
  lastTurnCacheHitPct?: number | null;
  /** Global (or filtered) aggregate (same numbers as above plus averages / throughput). */
  overall?: AuditUsageAggregateDTO;
  /** Per CLI (claude / antigravity / codex / opencode), only CLIs with ≥1 turn. */
  byCli?: Array<AuditUsageAggregateDTO & { cli: CliDriverId }>;
  /** Per model (with owning CLI), only pairs with ≥1 turn matching filters. */
  byModel?: AuditModelUsageRowDTO[];
  /** Per object: ANNA, each project bot, each sub-agent, each group chat (scope.kind anna|bot|subagent|groupchat). */
  byScope?: Array<AuditUsageAggregateDTO & { scope: AgentTraceScopeDTO }>;
  /** Per project: ANNA pinned first + projects sorted by total tokens / turns desc (sub-agents rolled up into owning project). */
  byProject?: AuditProjectUsageRowDTO[];
  /** Distinct non-empty model IDs seen across persisted finished turns (for filter chip options). */
  availableModels?: string[];
  /** Distinct CLIs seen across persisted finished turns (for filter chip options). */
  availableClis?: CliDriverId[];
}

/**
 * Aggregate over finished turns. Sums only include turns whose CLI actually reported that field;
 * a field no turn reported is null (UI shows "—"), never 0-by-assumption.
 */
export interface AuditUsageAggregateDTO {
  turns: number;
  toolCalls: number;
  /** Turns that reported any usage at all. */
  turnsWithUsage: number;
  usage: AgentTokenUsageDTO | null;
  cacheHitPct: number | null;
  avgDurationMs: number | null;
  /** Σ outputTokens / Σ duration(s) over turns that reported outputTokens and a duration > 0. */
  outputTokPerSec: number | null;
}

// ============================================================================
// Running-turn message queue & steer
// ============================================================================

/** queue = wait for the running turn to finish; steer = cancel it gracefully and run this next. */
export type ChatDeliveryMode = "queue" | "steer";

/** Where a message was routed from (ANNA console direct mail / briefing follow-up / sub-agent auto-wake / schedule / decision / network or restart recovery). */
export type ChatRoutedFrom =
  | "anna_console_direct"
  | "anna_briefing_followup"
  | "subagent_autowake"
  | "schedule_trigger"
  | "decision_resolved"
  | "project_dispatch_callback"
  | "network_recovery"
  | "restart_recovery"
  | "stall_nudge";

/** Reason why a user steer / promote request was safely downgraded to priority-head queue instead of aborting. */
export type ChatQueueDeferReason = "replying" | "settling";

/**
 * A message waiting for its conversation's running turn. Not yet a MessageDTO: the user message is
 * created when the item is dequeued and executed, so history order always matches execution order.
 */
export interface ChatQueueItemDTO {
  id: string;
  /** "anna:global" | "project:<projectId>" | "subagent:<subAgentId>" */
  conversationKey: string;
  channel: ChatChannel;
  projectId: string | null;
  subAgentId: string | null;
  text: string;
  attachments?: ChatAttachmentDTO[];
  mentions?: string[];
  /** Optional clamped right-panel plugin SideChat context carried across queueing/steering. */
  sidechatContext?: PluginSidechatContext;
  mode: ChatDeliveryMode;
  /** True when a `mode: "queue"` item was promoted into the high-priority head band (`ord < 0`) to run immediately after the current turn settles naturally. */
  prioritized?: boolean;
  routedFrom?: ChatRoutedFrom | null;
  createdAt: number;
}

// ============================================================================
// Portable Build Metadata & Self-Update Status
// ============================================================================

export interface BuildMetaDTO {
  buildCommit: string;
  builtAt: string;
  sourceRepoPath: string;
  installDir: string;
  /** Deterministic SHA-256 over daemon runtime artifacts (`annad.js`, `annad-*.js`, `bun.exe`). */
  daemonHash?: string;
  /** Deterministic SHA-256 over desktop/mobile UI artifacts (`ANNA.exe`, `bundle.nshc`, assets, etc.). */
  uiHash?: string;
  /** Build release channel (`"local"` for local dev/beta portable vs `"public"` for external release). */
  releaseChannel?: "local" | "public";
}

export type SystemUpdateSource = "local" | "github";

export interface SystemUpdateStatusDTO {
  supported: boolean;
  available: boolean;
  /** Update check channel: `"local"` (staged `dist/portable-ready`) or `"github"` (GitHub Releases fallback). */
  source?: SystemUpdateSource;
  updating?: boolean;
  /** Smart upgrade mode determined by comparing installed vs staged `daemonHash`. */
  upgradeMode?: PortableUpgradeMode;
  /** True when a `full_stack` upgrade is queued waiting for active turns to finish before switching. */
  queuedUntilIdle?: boolean;
  /** Number of currently active turns blocking an idle-drain `full_stack` upgrade. */
  activeTurnCount?: number;
  currentCommit: string | null;
  latestCommit: string | null;
  latestSubject: string | null;
  sourceRepoPath: string | null;
  installDir: string | null;
  /** Currently running app version (e.g. `"0.1.01"`). */
  currentVersion?: string | null;
  /** Latest release version tag when checked via GitHub Releases (e.g. `"v0.1.01"`). */
  latestVersion?: string | null;
  /** GitHub Release HTML page URL when checked via GitHub Releases. */
  releaseUrl?: string | null;
  /** Best matching platform asset download URL from the GitHub Release, when available. */
  downloadUrl?: string | null;
  /** True when the staged prebuilt portable package exists and passes all 6 core artifact checks. */
  prebuiltReady?: boolean;
  /** Resolved prebuilt staging directory (defaults to `<sourceRepoPath>/dist/portable-ready` or `ANNA_PREBUILT_DIR`). */
  prebuiltDir?: string | null;
  /** Short commit hash recorded in the staged prebuilt `nsh/build-meta.json` when valid. */
  prebuiltCommit?: string | null;
  /** Build timestamp recorded in the staged prebuilt `nsh/build-meta.json` when valid. */
  prebuiltAt?: string | null;
  /** Current Git HEAD short commit hash of `sourceRepoPath` (diagnostic; may be ahead of `prebuiltCommit`). */
  repoHeadCommit?: string | null;
}

// ============================================================================
// External MCP Server Registry & Agent Targeting
// ============================================================================

export type ExternalMcpTransport = "stdio" | "http" | "sse";

export type ExternalMcpScope = "global" | "targeted";

export interface ExternalMcpBindingsDTO {
  groupIds: string[];
  projectIds: string[];
  subAgentIds: string[];
}

export interface ExternalMcpServerDTO {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  transport: ExternalMcpTransport;
  command: string | null;
  args: string[];
  env: Record<string, string>;
  url: string | null;
  headers: Record<string, string>;
  scope: ExternalMcpScope;
  bindings: ExternalMcpBindingsDTO;
  createdAt: number;
  updatedAt: number;
}

export interface ParsedExternalMcpServerInput {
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

export interface ExternalMcpJsonValidationResultDTO {
  valid: boolean;
  servers: ParsedExternalMcpServerInput[];
  errors: string[];
  warnings: string[];
}

// ============================================================================
// Briefing Deliverables Panel (「交付面板」 & 「历史交付物」)
// ============================================================================

export type DeliverableKind =
  | "image"
  | "doc"
  | "web"
  | "exe"
  | "archive"
  | "folder"
  | "other";

export type DeliverableStatus = "pending" | "archived";
export type DeliverablePurpose = "deliverable" | "verification";

export interface DeliverablePrecheckIssueDTO {
  code:
    | "file_missing"
    | "empty_file"
    | "invalid_image_header"
    | "broken_markdown_link"
    | "placeholder_marker"
    | "path_outside_workspace";
  severity: "warning" | "error";
  message: string;
  target?: string;
}

export interface DeliverablePrecheckResultDTO {
  passed: boolean;
  checkedAt: number;
  sizeBytes: number | null;
  issues: DeliverablePrecheckIssueDTO[];
}

export interface DeliverableDTO {
  id: string;
  projectId: string | null;
  projectName: string | null;
  subAgentId: string | null;
  workerCode: string | null;
  title: string;
  summary: string | null;
  path: string;
  kind: DeliverableKind;
  /** Wave 3 O-P1-3: Layered deliverable purpose ("deliverable" final artifact vs "verification" screenshot/proof). */
  purpose?: DeliverablePurpose;
  /** Wave 3 O-P1-3: Zero-cost automatic quality precheck result. */
  precheck?: DeliverablePrecheckResultDTO | null;
  status: DeliverableStatus;
  viewedAt: number | null;
  archivedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

const DELIVERABLE_IMAGE_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
  ".bmp",
  ".ico",
  ".avif",
  ".tif",
  ".tiff",
  ".heic",
]);

const DELIVERABLE_WEB_EXTS = new Set([".html", ".htm", ".xhtml", ".mhtml", ".mht"]);

const DELIVERABLE_EXE_EXTS = new Set([
  ".exe",
  ".msi",
  ".msix",
  ".appx",
  ".dmg",
  ".pkg",
  ".appimage",
  ".deb",
  ".rpm",
  ".apk",
  ".ipa",
  ".bat",
  ".cmd",
  ".ps1",
  ".sh",
  ".app",
]);

const DELIVERABLE_ARCHIVE_EXTS = new Set([
  ".zip",
  ".7z",
  ".rar",
  ".tar",
  ".gz",
  ".tgz",
  ".bz2",
  ".xz",
  ".zst",
  ".iso",
]);

const DELIVERABLE_DOC_EXTS = new Set([
  ".md",
  ".markdown",
  ".pdf",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".ppt",
  ".pptx",
  ".txt",
  ".rtf",
  ".csv",
  ".tsv",
  ".json",
  ".yaml",
  ".yml",
  ".xml",
  ".toml",
  ".log",
  ".epub",
]);

/** Infers a `DeliverableKind` from a URL, filesystem path, and optional directory flag. */
export function inferDeliverableKind(targetPath: string, isDirectory = false): DeliverableKind {
  if (isDirectory) return "folder";
  const trimmed = targetPath.trim();
  if (!trimmed) return "other";
  if (/^https?:\/\//i.test(trimmed)) return "web";
  const clean = trimmed.split(/[?#]/)[0] ?? trimmed;
  if (/[\\/]$/.test(clean) && !/^[A-Za-z]:[\\/]?$/.test(clean)) return "folder";
  if (/^[A-Za-z]:[\\/]$/.test(clean)) return "folder";
  const lastSlash = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  const base = lastSlash >= 0 ? clean.slice(lastSlash + 1) : clean;
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === base.length - 1) return "other";
  const ext = base.slice(dotIdx).toLowerCase();
  if (DELIVERABLE_IMAGE_EXTS.has(ext)) return "image";
  if (DELIVERABLE_WEB_EXTS.has(ext)) return "web";
  if (DELIVERABLE_EXE_EXTS.has(ext)) return "exe";
  if (DELIVERABLE_ARCHIVE_EXTS.has(ext)) return "archive";
  if (DELIVERABLE_DOC_EXTS.has(ext)) return "doc";
  return "other";
}

// ============================================================================
// Briefing V2: Independent Delivery-Round Task Cards & Release Ledger
// ============================================================================

export type TaskCardKind = "code" | "non_code" | "research" | "ops";

export type TaskCardStatus =
  | "todo"
  | "running"
  | "blocked"
  | "waiting"
  | "review"
  | "merged_unreleased"
  | "releasing"
  | "released"
  | "archived"
  | "failed"
  | "discarded";

export const ACTIVE_UNSEALED_CARD_STATUSES: readonly TaskCardStatus[] = [
  "todo",
  "running",
  "blocked",
  "waiting",
  "review",
  "failed",
];

export const SEALED_CARD_STATUSES: readonly TaskCardStatus[] = [
  "merged_unreleased",
  "releasing",
  "released",
  "archived",
  "discarded",
];

export type TaskCardLivePhase = "analyzing" | "coding" | "testing" | "blocked";

export interface TaskCardItemDTO {
  id: string;
  title: string;
  /** Optional concise requirement summary (≤100 chars), carried into Worker checklist when a Todo card starts. */
  summary?: string;
  checked: boolean;
  updatedAt: number;
  /** Real post-rebase Git commit SHA auto-backfilled by annad after merge (`[C-xxx/chk_N]`). */
  commitSha?: string;
}

export interface TaskCardCommitEntryDTO {
  sha: string;
  subject: string;
}

export interface TaskCardDTO {
  id: string;
  projectId: string;
  seq: number;
  /** Project-scoped fixed-3 alphanumeric round code (`C-001`..`C-999` → `C-A00`..`C-Z99` → `C-00A`..`C-ZZZ`). */
  code: string;
  subAgentId: string | null;
  workerCode: string;
  fromCardId: string | null;
  releaseId: string | null;
  kind: TaskCardKind;
  title: string;
  goalSummary: string | null;
  /** Detailed task spec Markdown stored on Todo C-cards and injected into Worker `<round_task>` on start. */
  specMd?: string | null;
  items: TaskCardItemDTO[];
  feedbackMd: string | null;
  status: TaskCardStatus;
  /** Additive live progress phase mirrored from `anna_post_update`. */
  livePhase?: TaskCardLivePhase | null;
  /** Additive live single-line progress summary mirrored from `anna_post_update`. */
  liveSummary?: string | null;
  baseCommit: string | null;
  headCommit: string | null;
  /** Worktree HEAD commit captured when this round card (`C-xxx`) was created (net diff baseline). */
  cardBaseCommit?: string | null;
  commits: string[];
  /** Final post-rebase commit SHAs + subjects recorded on merge (for engineering provenance). */
  commitEntries?: TaskCardCommitEntryDTO[];
  mergedCommit: string | null;
  diffAdd: number;
  diffDel: number;
  /** Net lines added within this round card relative to `cardBaseCommit` (`null`/absent on legacy cards → fallback to `diffAdd`). */
  cardDiffAdd?: number | null;
  /** Net lines deleted within this round card relative to `cardBaseCommit` (`null`/absent on legacy cards → fallback to `diffDel`). */
  cardDiffDel?: number | null;
  changedFiles: string[];
  verifyPassed: boolean | null;
  affectedChannels: string[];
  releasedChannels: string[];
  /** Release V2.5: channels explicitly exempted from release for this card (per-channel exemption). */
  exemptedChannels?: string[];
  /** Release V2.5: per-channel settlement receipt keyed by channelId. */
  channelReleases?: Record<string, TaskCardChannelReleaseEntryDTO>;
  /** Optional planning fields for Todo C-cards (no Worker spawned yet; applied when started). */
  plannedRoleId?: string | null;
  plannedWorkerCode?: string | null;
  plannedIsolationMode?: IsolationMode | null;
  plannedAllowedPaths?: string[];
  /** Optional engineering metadata populated from linked Worker for V2 collapsible footer. */
  branch?: string | null;
  isolationMode?: IsolationMode;
  cliDriver?: CliDriverId | null;
  modelId?: string | null;
  thinking?: ThinkingLevel | null;
  allowedPaths?: string[];
  /** Orchestration V2: Optional joinGroup barrier membership. */
  joinGroupId?: string | null;
  joinExpectedCount?: number | null;
  joinPolicy?: JoinGroupPolicy | null;
  createdAt: number;
  updatedAt: number;
  mergedAt: number | null;
  releasedAt: number | null;
  archivedAt: number | null;
}

export type ReleaseStatus = "packaging" | "released" | "failed";

export type ReleaseProfileMode = "agent" | "script" | "record" | "milestone";

export type ReleaseProfileKind = "preview" | "release" | "local" | "public";

export const DEFAULT_RELEASE_SCRIPT_TIMEOUT_MS = 1_200_000;
export const MIN_RELEASE_SCRIPT_TIMEOUT_MS = 10_000;
export const MAX_RELEASE_SCRIPT_TIMEOUT_MS = 3_600_000;

export interface ReleaseProfileDTO {
  id: string;
  name: string;
  /** Optional concise human-readable channel description shown in Release Popover (e.g. "电脑端主程序"). */
  description?: string | null;
  mode: ReleaseProfileMode;
  /** Optional legacy/alias channel IDs mapped to this channel (e.g. `["portable"]` for `desktop`). */
  aliases?: string[];
  /** Channel semantics: `preview` = DEV preview build (non-settling by default); `release` | `local` | `public` = formal release. */
  kind?: ReleaseProfileKind;
  /** When false (default for `kind: "preview"`), builds a preview artifact without settling/clearing pending C-xxx cards. */
  settlesCards?: boolean;
  /** Repo-relative glob patterns selecting files that affect this channel (omitted = `["**"]`). */
  paths?: string[];
  /** Repo-relative glob patterns explicitly excluded from affecting this channel. */
  excludePaths?: string[];
  /** When true, this channel is ONLY triggered by files matching its explicit `paths` and NEVER participates in unmatched-file fallback fan-out. */
  strictPaths?: boolean;
  /** Optional version extraction & atomic rewrite spec, e.g. `apps/desktop/nsh.json#version`, `package.json`, or `Cargo.toml`. */
  versionSource?: string | null;
  /** Optional channel-level automatic version bump policy (defaults to `{ bump: "none" }` when omitted). */
  versionPolicy?: ReleaseVersionPolicyDTO | null;
  /** Optional externalized post-publish verification/distribution checklist (e.g. website/changelog/CDN checks for `public` channels). */
  postPublishSteps?: string[];
  packageCmd?: string | null;
  /** Optional artifact path/glob hints verified during `confirm` or `record`. */
  artifactPaths?: string[];
  releasePrompt?: string | null;
  /** Optional per-profile script timeout in ms (validated within 10s..60m; defaults to 20m / 1_200_000ms). */
  timeoutMs?: number | null;
  /** Per-channel independent Git commit watermark updated on each successful release of this profile. */
  lastReleaseCommit?: string | null;
  /** Latest settled version label for this channel (Release V2.5). */
  version?: string | null;
  /** Definition origin (`fallback` | `declared` | `sniffed` | `organic` | `settings`). */
  source?: ReleaseChannelSource;
}

const VALID_RELEASE_PROFILE_MODES = new Set<string>(["agent", "script", "record", "milestone"]);
const VALID_RELEASE_PROFILE_KINDS = new Set<string>(["preview", "release", "local", "public"]);
const VALID_RELEASE_CHANNEL_SOURCES = new Set<string>([
  "fallback",
  "declared",
  "sniffed",
  "organic",
  "settings",
]);

function sanitizeStringArray(raw: unknown, maxItems = 40, maxLen = 240): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().slice(0, maxLen);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out.length > 0 ? out : undefined;
}

export function sanitizeReleaseProfiles(raw: unknown): ReleaseProfileDTO[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: ReleaseProfileDTO[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const rawName = typeof obj.name === "string" ? obj.name.trim() : "";
    const rawId = typeof obj.id === "string" ? obj.id.trim() : "";
    const slugBase = (rawId || rawName)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
    const id = slugBase || `channel-${out.length + 1}`;
    const name = rawName || rawId || id;
    if (!name || seen.has(id.toLowerCase())) continue;
    seen.add(id.toLowerCase());
    const mode: ReleaseProfileMode =
      typeof obj.mode === "string" && VALID_RELEASE_PROFILE_MODES.has(obj.mode)
        ? (obj.mode as ReleaseProfileMode)
        : "script";
    const kind: ReleaseProfileKind | undefined =
      typeof obj.kind === "string" && VALID_RELEASE_PROFILE_KINDS.has(obj.kind)
        ? (obj.kind as ReleaseProfileKind)
        : undefined;
    const settlesCards: boolean =
      typeof obj.settlesCards === "boolean"
        ? obj.settlesCards
        : kind === "preview"
          ? false
          : true;
    const aliases = sanitizeStringArray(obj.aliases, 12, 60)?.map((a) => a.toLowerCase());
    const paths = sanitizeStringArray(obj.paths, 40, 240);
    const excludePaths = sanitizeStringArray(obj.excludePaths, 40, 240);
    const strictPaths = typeof obj.strictPaths === "boolean" ? obj.strictPaths : undefined;
    const artifactPaths = sanitizeStringArray(obj.artifactPaths, 24, 500);
    const versionSource =
      typeof obj.versionSource === "string" && obj.versionSource.trim()
        ? obj.versionSource.trim().slice(0, 240)
        : null;
    const versionPolicy = sanitizeReleaseVersionPolicy(obj.versionPolicy);
    const postPublishSteps = sanitizePostPublishSteps(obj.postPublishSteps);
    const packageCmd =
      typeof obj.packageCmd === "string" && obj.packageCmd.trim() ? obj.packageCmd.trim() : null;
    const releasePrompt =
      typeof obj.releasePrompt === "string" && obj.releasePrompt.trim()
        ? obj.releasePrompt.trim()
        : null;
    const rawTimeout =
      typeof obj.timeoutMs === "number" && Number.isFinite(obj.timeoutMs)
        ? Math.round(obj.timeoutMs)
        : null;
    const timeoutMs =
      rawTimeout !== null &&
      rawTimeout >= MIN_RELEASE_SCRIPT_TIMEOUT_MS &&
      rawTimeout <= MAX_RELEASE_SCRIPT_TIMEOUT_MS
        ? rawTimeout
        : null;
    const lastReleaseCommit =
      typeof obj.lastReleaseCommit === "string" && obj.lastReleaseCommit.trim()
        ? obj.lastReleaseCommit.trim()
        : null;
    const version =
      typeof obj.version === "string" && obj.version.trim()
        ? obj.version.trim().slice(0, 80)
        : null;
    const description =
      typeof obj.description === "string" && obj.description.trim()
        ? obj.description.trim().slice(0, 160)
        : null;
    const source: ReleaseChannelSource | undefined =
      typeof obj.source === "string" && VALID_RELEASE_CHANNEL_SOURCES.has(obj.source)
        ? (obj.source as ReleaseChannelSource)
        : undefined;
    out.push({
      id,
      name: name.slice(0, 60),
      ...(description ? { description } : {}),
      mode,
      ...(aliases ? { aliases } : {}),
      ...(kind ? { kind } : {}),
      settlesCards,
      ...(paths ? { paths } : {}),
      ...(excludePaths ? { excludePaths } : {}),
      ...(strictPaths !== undefined ? { strictPaths } : {}),
      ...(versionSource ? { versionSource } : {}),
      ...(versionPolicy ? { versionPolicy } : {}),
      ...(postPublishSteps ? { postPublishSteps } : {}),
      packageCmd,
      ...(artifactPaths ? { artifactPaths } : {}),
      releasePrompt,
      ...(timeoutMs !== null ? { timeoutMs } : {}),
      lastReleaseCommit,
      ...(version ? { version } : {}),
      ...(source ? { source } : {}),
    });
  }
  return out;
}

export interface ReleaseArtifactCheckDTO {
  channel: string;
  path: string;
  sha256?: string | null;
  sizeBytes?: number | null;
  verified: boolean;
  reason?: string | null;
}

export interface ReleaseUntrackedCommitDTO {
  sha: string;
  subject: string;
}

export interface ReleaseDTO {
  id: string;
  projectId: string;
  seq: number;
  /** Project-scoped fixed-3 alphanumeric release code (`R-001`..`R-999` → `R-A00`..`R-Z99` → `R-00A`..`R-ZZZ`). */
  code: string;
  status: ReleaseStatus;
  /** Optional release profile/channel ID used to trigger this release. */
  profileId?: string | null;
  /** Human-readable release profile/channel name (e.g. `本地便携版`, `公开版`). */
  profileName?: string | null;
  /** Execution mode of this release (`agent` | `script` | `milestone`). */
  profileMode?: ReleaseProfileMode | null;
  /** Channel kind (`preview` | `release` | `local` | `public`). */
  profileKind?: ReleaseProfileKind | null;
  /** False for DEV/preview builds that leave pending C-xxx cards unsettled. */
  settlesCards?: boolean;
  /** Linked `RELEASE` sub-agent ID when executed in `agent` mode (lets UI jump directly to live logs). */
  releaseAgentId?: string | null;
  /** Live single-line progress status mirrored while `status === "packaging"`. */
  liveSummary?: string | null;
  /** Release V2.5: settled version label (e.g. `0.9.4`, `1.3.2 (9)`). */
  version?: string | null;
  /** Release V2.5: `'build'` (confirm/package) vs `'record'` (verified external/installed artifact). */
  settlementKind?: ReleaseSettlementKind;
  /** Release V2.5: who recorded this release (`'user' | 'anna' | 'script'`). */
  recordedBy?: string | null;
  targetCommit: string;
  prevReleaseCommit: string | null;
  channels: string[];
  cardIds: string[];
  untrackedCommits: ReleaseUntrackedCommitDTO[];
  summaryMd: string | null;
  artifacts: ReleaseArtifactCheckDTO[];
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
  releasedAt: number | null;
  /** Epoch ms when this completed release was archived (manual click, 24h expiry, or next round). */
  archivedAt?: number | null;
}

export interface ReleasePreviewDTO {
  projectId: string;
  projectName: string;
  headCommit: string | null;
  lastReleaseCommit: string | null;
  lastReleaseCode: string | null;
  profileId?: string | null;
  profileName?: string | null;
  profileMode?: ReleaseProfileMode | null;
  /** Current version read from channel `versionSource` (single source of truth) or watermark fallback. */
  currentVersion?: string | null;
  /** Predicted next version for this channel according to `versionPolicy` (equals `currentVersion` when `bump === "none"`). */
  nextVersion?: string | null;
  /** Effective channel version policy (defaults to `{ bump: "none" }`). */
  versionPolicy?: ReleaseVersionPolicyDTO;
  /** Declared `versionSource` spec on the selected channel, if any. */
  versionSource?: string | null;
  /** Externalized post-publish checklist steps declared on the selected channel, if any. */
  postPublishSteps?: string[];
  configuredChannels: string[];
  inferredChannels: string[];
  cards: TaskCardDTO[];
  untrackedCommits: ReleaseUntrackedCommitDTO[];
  canRelease: boolean;
}

// ============================================================================
// Wave 2 N-P0-1: Restrained AgentProfile, BotToolPolicy & ProjectTeamTemplate
// ============================================================================

export interface BotToolPolicy {
  allowScopes: string[];
  denyScopes: string[];
  allowMcpTools: string[];
  denyMcpTools: string[];
  allowWriteFiles: boolean;
  allowMerge: boolean;
  /** Optional explicit gate for spawning sub-agents (false explicitly denies spawn MCP/RPC). */
  allowSpawnSubAgent?: boolean;
  allowGlobalMemoryWrite: false;
  scopedMemory: boolean;
}

export interface AgentProfileInput {
  id?: string;
  name: string;
  icon?: string;
  color?: string;
  provider?: CliDriverId;
  model?: string;
  thinking?: ThinkingLevel;
  isolationMode?: IsolationMode;
  bypassOrchestrator?: boolean;
  toolPolicy?: Partial<BotToolPolicy>;
  skills?: string[];
  scheduleIds?: string[];
  notes?: string;
}

export interface AgentProfileDTO {
  id: string;
  name: string;
  icon: string;
  color: string;
  provider: CliDriverId | null;
  model: string | null;
  thinking: ThinkingLevel | null;
  isolationMode: IsolationMode;
  bypassOrchestrator: boolean;
  toolPolicy: BotToolPolicy;
  skills: string[];
  scheduleIds: string[];
  notes: string;
  isBuiltin: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectTeamMemberDTO {
  profileId: string;
  slotName?: string;
  autoSpawn?: boolean;
  isolationModeOverride?: IsolationMode;
  notesOverride?: string;
}

export interface ProjectTeamTemplateInput {
  id?: string;
  projectId?: string | null;
  name: string;
  description?: string;
  members?: ProjectTeamMemberDTO[];
}

export interface ProjectTeamTemplateDTO {
  id: string;
  projectId: string | null;
  name: string;
  description: string;
  members: ProjectTeamMemberDTO[];
  createdAt: number;
  updatedAt: number;
}

export interface BotScopedMemoryEntryDTO {
  id: string;
  profileId: string;
  projectId: string | null;
  content: string;
  createdAt: number;
  updatedAt: number;
}

// ============================================================================
// Wave 2 N-P0-2 & N-P0-3: Durable Collaboration Bus & Cross-Host Federation
// ============================================================================

export type CollabRunMode = "supervised" | "handoff";
export type CollabRunStatus = "active" | "completed" | "failed" | "cancelled";
export type CollabDispatchStatus =
  | "pending"
  | "dispatched"
  | "running"
  | "waiting_question"
  | "completed"
  | "failed"
  | "cancelled";
export type CollabDeliveryKind =
  | "dispatch_completed"
  | "dispatch_failed"
  | "question_opened"
  | "federation_sync"
  | "mailbox_pointer";
export type CollabQuestionStatus = "pending" | "answered" | "cancelled";

export interface CollabRunDTO {
  id: string;
  projectId: string;
  title: string;
  mode: CollabRunMode;
  status: CollabRunStatus;
  consumerGeneration: number;
  maxNestingDepth: number;
  consecutiveFailures: number;
  createdAt: number;
  updatedAt: number;
}

export interface CollabDispatchEffectsDTO {
  summary?: string;
  changedFiles?: string[];
  verifyPassed?: boolean | null;
  artifacts?: string[];
}

export interface CollabResidualResourceDTO {
  kind: "worktree" | "port" | "process" | "temp_file" | "other";
  ref: string;
  note?: string;
}

export interface CollabDispatchDTO {
  id: string;
  runId: string;
  projectId: string;
  parentDispatchId: string | null;
  originSlotId: string | null;
  nestingDepth: number;
  targetSubAgentId: string | null;
  profileId: string | null;
  targetHostId: string | null;
  dependsOnDispatchIds: string[];
  taskTitle: string;
  promptMd: string;
  status: CollabDispatchStatus;
  effects: CollabDispatchEffectsDTO | null;
  residualResources: CollabResidualResourceDTO[];
  attemptCount: number;
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface CollabDeliveryDTO {
  id: string;
  seqNo: number;
  runId: string;
  dispatchId: string;
  recipientSlotId: string;
  kind: CollabDeliveryKind;
  payloadSummary: string;
  payload: Record<string, unknown>;
  consumerGeneration: number;
  ackedAt: number | null;
  ackedBy: string | null;
  createdAt: number;
}

export interface CollabMailboxPointerDTO {
  runId: string;
  recipientSlotId: string;
  pendingCount: number;
  nextDeliveryId: string;
  nextSeqNo: number;
  summary: string;
}

export interface CollabQuestionDTO {
  id: string;
  runId: string;
  dispatchId: string;
  subAgentId: string | null;
  messageId: string;
  questionMd: string;
  options: string[];
  status: CollabQuestionStatus;
  answerText: string | null;
  answeredBy: string | null;
  answeredAt: number | null;
  resumedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface CollabFederationDTO {
  id: string;
  dispatchId: string;
  runId: string;
  logicalAddress: string;
  sourceHostId: string;
  targetHostId: string;
  remoteSubAgentId: string | null;
  lastAckedSeq: number;
  remoteStatus: string;
  lastSyncAt: number;
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
}

// ============================================================================
// Wave 2 O-P1-1: Multi-Client Presence Routing & Offline Push
// ============================================================================

export type PushPlatform = "webpush" | "fcm" | "apns";
export type AttentionEventKind = "decision_required" | "worker_review" | "worker_failed";

export interface ClientPresenceDTO {
  clientId: string;
  deviceId: string | null;
  deviceType: "desktop" | "mobile" | "web";
  appVisible: boolean;
  focusedScope: string | null;
  lastActivityAtMs: number;
  updatedAt: number;
}

export interface PushTokenRegistrationDTO {
  tokenId: string;
  deviceId: string;
  platform: PushPlatform;
  endpointOrToken: string;
  registeredAt: number;
  lastUsedAt: number | null;
}

export interface AttentionRouteDecisionDTO {
  action: "suppress" | "notify_client" | "offline_push" | "noop";
  reason: string;
  targetClientId?: string;
  targetDeviceId?: string | null;
  pushTargets?: PushTokenRegistrationDTO[];
}

// ============================================================================
// Wave 3 N-P1-1: Lightweight Git Forge (gh / glab) PR, CI, Fork Lock & Safe Archive
// ============================================================================

export type GitForgeProvider = "github" | "gitlab" | "unknown";

export interface ForgePrResultDTO {
  provider: GitForgeProvider;
  prNumber: number | null;
  url: string;
  headBranch: string;
  baseBranch: string;
  draft: boolean;
}

export interface ForgeCiCheckDTO {
  name: string;
  state: "pending" | "success" | "failure" | "skipped" | "unknown";
  url?: string | null;
}

export interface ForgeCiStatusDTO {
  provider: GitForgeProvider;
  prNumber: number | null;
  overallState: "pending" | "success" | "failure" | "unknown";
  checks: ForgeCiCheckDTO[];
  rateLimited: boolean;
  rateLimitResetAt?: number | null;
}

export interface ForgeCheckoutPrResultDTO {
  provider: GitForgeProvider;
  prNumber: number;
  url: string | null;
  headBranch: string;
  isFork: boolean;
  /** Mandatory security lock: external Fork PRs ALWAYS block anna.yaml / setup scripts. */
  automationLocked: boolean;
  lockReason: string | null;
  worktreePath: string | null;
  subAgentId: string | null;
}

export interface ForgeSafeArchiveResultDTO {
  archived: boolean;
  idempotent: boolean;
  prNumber: number;
  prState: string;
  checks: {
    prMerged: boolean;
    workingTreeClean: boolean;
    noUnpushedCommits: boolean;
    ownershipValid: boolean;
    idempotentUrlMatch: boolean;
  };
  blockedReasons: string[];
}

// ============================================================================
// Wave 3 O-P1-2 / O-P1-3: CLI Session Import, Endpoint Probe, Terminal Hooks & Diagnostics
// ============================================================================

export interface ExternalCliSessionCandidateDTO {
  externalSid: string;
  cliDriver: CliDriverId;
  title: string;
  cwd: string | null;
  sourcePath: string;
  updatedAt: number;
  alreadyImported: boolean;
}

export interface EndpointProbeResultDTO {
  capability: "agent" | "chat" | "failed";
  reachable: boolean;
  supportsToolCalling: boolean;
  requestedModel: string;
  respondedModel: string | null;
  /** True when the upstream endpoint silently substituted a different model than requested. */
  modelMismatch: boolean;
  latencyMs: number;
  httpStatus: number | null;
  errorMessage: string | null;
}

export type TerminalHookActivityState = "idle" | "running" | "needs_input";

export interface TerminalHookStateDTO {
  terminalId: string;
  state: TerminalHookActivityState;
  label: string | null;
  subAgentId: string | null;
  projectId: string | null;
  updatedAt: number;
}

export interface EventLoopLagSampleDTO {
  ts: number;
  lagMs: number;
}

export interface DiagnosticsBundleResultDTO {
  bundlePath: string;
  generatedAt: number;
  sizeBytes: number;
  privateUsageBytes: number | null;
  eventLoopLagCount: number;
  maxEventLoopLagMs: number;
  redactedFieldsCount: number;
}
