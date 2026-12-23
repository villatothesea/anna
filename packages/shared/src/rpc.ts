import { z } from "zod";
import {
  AgentProfileInputSchema,
  BotToolPolicySchema,
  ProjectTeamTemplateInputSchema,
  type AgentProfileDTO,
  type BotScopedMemoryEntryDTO,
  type ProjectTeamTemplateDTO,
} from "./agent-profile.ts";
import {
  ScratchpadSceneSchema,
  ScratchpadViewportSchema,
  type ScratchpadPushPayload,
  type ScratchpadRecord,
  type ScratchpadSummaryDTO,
} from "./scratchpad.ts";
import {
  SIDE_THREAD_LIMITS,
  type SideMessageDTO,
  type SideThreadDTO,
} from "./side-thread.ts";
import {
  VISUAL_REVIEW_LIMITS,
  VisualPinCommentSchema,
  type VisualReviewDiscoveredTargetDTO,
  type VisualReviewSessionDTO,
  type VisualReviewSubmissionDTO,
} from "./visual-review.ts";
import { CLI_DRIVER_IDS } from "./domain.ts";
import type {
  ActiveStreamSnapshotDTO,
  AgentLogItemDTO,
  AnnaYamlInspectionDTO,
  AuditStatsDTO,
  AgentTurnSummaryDTO,
  AuditListCompactDTO,
  AuditListView,
  AuditTraceEntryDTO,
  ChatQueueDeferReason,
  ChatQueueItemDTO,
  AnnaSettingsDTO,
  ArenaComparisonDTO,
  ArenaRunDTO,
  BotGroupDTO,
  BookmarkItem,
  CalendarEventDTO,
  ChatAttachmentDTO,
  CliAccountDTO,
  CliAccountStatusDTO,
  CliDriverId,
  CliInstallProgressDTO,
  CliSupplyItemDTO,
  CliUpdateInfoDTO,
  CliUsageResultDTO,
  ClientPresenceDTO,
  CollabDeliveryDTO,
  CollabDispatchDTO,
  CollabFederationDTO,
  CollabMailboxPointerDTO,
  CollabQuestionDTO,
  CollabRunDTO,
  DecisionCardDTO,
  DeliverableDTO,
  DeliverablePrecheckResultDTO,
  DiagnosticsBundleResultDTO,
  DiffAnnotationDTO,
  EndpointProbeResultDTO,
  MemoryConsolidateResultDTO,
  MemoryNodeDTO,
  MemoryRecallHitDTO,
  EventLoopLagSampleDTO,
  ExternalCliSessionCandidateDTO,
  ExternalMcpJsonValidationResultDTO,
  ExternalMcpServerDTO,
  ForgeCheckoutPrResultDTO,
  ForgeCiStatusDTO,
  ForgePrResultDTO,
  ForgeSafeArchiveResultDTO,
  FsDirEntryDTO,
  FsDriveDTO,
  FsOpenPathResultDTO,
  FsReadFileResultDTO,
  GlobalMemoryItemDTO,
  GlobalMemorySearchHitDTO,
  HookRuleDTO,
  ListeningPortDTO,
  MeetingDTO,
  MessageDTO,
  PendingCliHandoffDTO,
  ProjectDetailDTO,
  PortableUpgradeMode,
  ProjectMemoryItemDTO,
  ProjectMemoryPanelDTO,
  ProjectSummaryDTO,
  PushTokenRegistrationDTO,
  ReleaseDTO,
  ReleasePreviewDTO,
  ReleaseProfileDTO,
  ScheduleRunDTO,
  ScheduleTaskDTO,
  SkillItemDTO,
  SubdomainProxyRouteDTO,
  SubAgentDTO,
  SystemUpdateStatusDTO,
  TaskCardDTO,
  TerminalHookStateDTO,
  ThemeMode,
  ThinkingLevel,
  WorktreeDiffResultDTO,
  WorktreeMergeResultDTO,
  WorkspaceSnapshotDTO,
  MobileVersionInfoDTO,
  MobileWebBundleChunkDTO,
} from "./domain.ts";
import type {
  PairedDeviceDTO,
  PairingExchangeResultDTO,
  PairingPayloadDTO,
  RemoteHostConfigDTO,
  RemotePeerBriefingResultDTO,
  RemotePeerDTO,
  RemotePeerMainChatDTO,
  RemotePeerOverviewDTO,
  RemotePeerPingResultDTO,
  RemotePeerPromptResultDTO,
  RemotePeerProxyCommandResultDTO,
  RemotePeerSendResultDTO,
  RemotePeerSnapshotDTO,
} from "./remote.ts";
import type {
  FastshDoctorResult,
  FastshInstallResult,
  FastshReloadIdleWorkersResult,
  FastshStatus,
  FastshUpdateResult,
} from "./fastsh.ts";
import type {
  CargoToolInstallResult,
  CargoToolStatus,
  CargoToolUpdateResult,
} from "./cargo-tool.ts";
import {
  CustomToolIdSchema,
  CustomToolManifestSchema,
  type CustomToolDeleteResultDTO,
  type CustomToolDetectResultDTO,
  type CustomToolListResultDTO,
  type CustomToolUpsertResultDTO,
} from "./custom-tools.ts";
import type {
  SkillCatalogEntryDTO,
  SkillCatalogSnapshotDTO,
  SkillDetailDTO,
  SkillGroupDTO,
  SkillImportPreviewResultDTO,
  SkillReloadResultDTO,
  SkillUpdateCheckItemDTO,
} from "./skills.ts";
import type { AnnaServerEvent } from "./events.ts";
import type { JsonRpcErrorObject } from "./errors.ts";
import type {
  InstalledPluginPackageDTO,
  PluginAgentInfo,
  PluginAgentMessage,
  PluginAgentSessionInfo,
  PluginFileAssociationStatusDTO,
  PluginJsonValue,
  PluginPackageCheckUpdatesResult,
  PluginPackageInspectResult,
  PluginPackageInstallResult,
  PluginSidechatContext,
} from "./plugin-protocol.ts";
import type {
  EffectiveProjectRoleDTO,
  ModelCooldownEntryDTO,
  RoleGroupDTO,
  RoleProfileDTO,
} from "./orchestration.ts";
import type {
  ChannelWatermarkStatusDTO,
  ReleaseSniffResultDTO,
} from "./release-channels.ts";
import {
  CORNER_RADIUS_MAX,
  CORNER_RADIUS_MIN,
  THEME_ID_PATTERN,
  type ThemeCatalogSnapshotDTO,
  type ThemeOpenDirResultDTO,
} from "./theme-tokens.ts";

// ============================================================================
// Reusable Zod Primitives
// ============================================================================

export const CliDriverIdSchema = z.enum(CLI_DRIVER_IDS);
/** Right-pane plugin id (`PLUGIN_ID_PATTERN` in plugin-protocol.ts). */
export const PluginIdSchema = z.string().regex(/^[a-z0-9](?:[a-z0-9.-]{1,62})[a-z0-9]$/);
export const TaskChecklistStatusSchema = z.enum(["pending", "running", "review", "done"]);
export const ChatChannelSchema = z.enum(["anna", "project", "sub_agent", "meeting"]);
export const ThemeModeSchema = z.enum(["dark", "light"]);
export const ThemeIdSchema = z.string().regex(THEME_ID_PATTERN);
export const SurfaceThemeSchema = ThemeIdSchema;
export const AccentThemeSchema = ThemeIdSchema;
export const LocaleIdSchema = z.enum(["zh", "en"]);
export const CornerStyleSchema = z.enum(["sharp", "rounded"]);
export const CornerRadiusSchema = z.number().int().min(CORNER_RADIUS_MIN).max(CORNER_RADIUS_MAX);
export const FileClickActionSchema = z.enum(["reveal", "open"]);
export const CloseWindowActionSchema = z.enum(["minimize_to_tray", "close_directly"]);
export const ChatRailPositionSchema = z.enum(["right", "left"]);
export const DiffStatDisplayModeSchema = z.enum(["hidden", "card", "branch"]);
export const FsOpenPathModeSchema = z.enum(["reveal", "open", "browser"]);
export const IsolationModeSchema = z.enum(["worktree", "direct"]);
export const AgentRoleSchema = z.enum(["companion", "worker"]);
export const LegacyCompatibleIsolationModeSchema = z
  .union([IsolationModeSchema, z.literal("readonly")])
  .transform((v): "worktree" | "direct" => (v === "readonly" ? "direct" : v));
export const AutoWakePolicySchema = z.enum(["smart_batch", "silent_only", "always"]);
export const ChatDeliveryModeSchema = z.enum(["queue", "steer"]);
export const ArenaStatusSchema = z.enum(["running", "comparing", "winner_merged", "cancelled"]);
export const BotKindSchema = z.enum(["dev", "ops", "daily"]);
export const PermissionModeSchema = z.enum(["bypass", "ask", "askOnWrite", "readOnly"]);
export const ThinkingLevelSchema = z.enum(["off", "low", "medium", "high", "extra"]);
export const ContextWindowSchema = z.enum(["200k", "1m"]);
export const ReleaseModeSchema = z.enum(["batch_on_release", "auto_on_merge"]);
export const ReleaseProfileModeSchema = z.enum(["agent", "script", "record", "milestone"]);
export const ReleaseProfileKindSchema = z.enum(["preview", "release", "local", "public"]);
export const ReleaseVersionBumpSchema = z.enum([
  "none",
  "patch",
  "minor",
  "major",
  "padded_patch",
]);
export const ReleaseVersionPolicySchema = z.object({
  bump: ReleaseVersionBumpSchema,
  padWidth: z.number().int().min(1).max(8).optional(),
  prefix: z.string().trim().max(16).nullable().optional(),
});
export const ReleaseProfileSchema = z.object({
  id: z.string().trim().min(1).max(60),
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(160).nullable().optional(),
  mode: ReleaseProfileModeSchema,
  aliases: z.array(z.string().trim().min(1).max(60)).max(12).optional(),
  kind: ReleaseProfileKindSchema.optional(),
  settlesCards: z.boolean().optional(),
  paths: z.array(z.string().trim().min(1).max(240)).max(40).optional(),
  excludePaths: z.array(z.string().trim().min(1).max(240)).max(40).optional(),
  strictPaths: z.boolean().optional(),
  versionSource: z.string().trim().max(240).nullable().optional(),
  versionPolicy: z
    .union([
      ReleaseVersionPolicySchema,
      ReleaseVersionBumpSchema.transform((bump) => ({ bump })),
    ])
    .nullable()
    .optional(),
  postPublishSteps: z.array(z.string().trim().min(1).max(400)).max(30).optional(),
  packageCmd: z.string().trim().max(1000).nullable().optional(),
  artifactPaths: z.array(z.string().trim().min(1).max(500)).max(24).optional(),
  releasePrompt: z.string().trim().max(4000).nullable().optional(),
  timeoutMs: z.number().int().min(10_000).max(3_600_000).nullable().optional(),
  lastReleaseCommit: z.string().trim().max(100).nullable().optional(),
  version: z.string().trim().max(80).nullable().optional(),
});
export const ReleaseRemoteArtifactSchema = z.object({
  path: z.string().trim().min(1).max(1000),
  sha256: z.string().trim().min(1).max(128),
  sizeBytes: z.number().int().positive(),
  host: z.string().trim().max(120).optional(),
});
export const MergePolicySchema = z.enum(["on_demand", "auto_small_fix"]);

export const RoleModelTargetSchema = z.object({
  cli: CliDriverIdSchema,
  modelId: z.string().trim().min(1).max(160),
  thinking: ThinkingLevelSchema.default("high"),
  context: ContextWindowSchema.optional(),
});

export const ProjectRoleOverrideSchema = z.object({
  primaryModel: RoleModelTargetSchema.nullable().optional(),
  fallbackModel: RoleModelTargetSchema.nullable().optional(),
  rolePrompt: z.string().max(8000).nullable().optional(),
  allowedPaths: z.array(z.string().trim().min(1).max(240)).max(64).nullable().optional(),
});

export const OrchestrationSettingsPatchSchema = z.object({
  modelConcurrencyLimits: z
    .record(z.string().min(1), z.number().int().min(1).max(64).nullable())
    .optional(),
  maxGlobalConcurrentWorkers: z.number().int().min(1).max(64).nullable().optional(),
  releaseMode: ReleaseModeSchema.optional(),
  mergePolicy: MergePolicySchema.optional(),
  headlessUiTestRedline: z.boolean().optional(),
  roleFallbackTimeoutMinutes: z.number().int().min(0).max(120).optional(),
});

export const BotModelConfigSchema = z.object({
  provider: CliDriverIdSchema.optional(),
  cli: CliDriverIdSchema.optional(),
  model: z.string().optional(),
  modelId: z.string().optional(),
  thinking: ThinkingLevelSchema.optional(),
  contextWindow: ContextWindowSchema.optional(),
  context: ContextWindowSchema.optional(),
  fastMode: z.boolean().optional(),
  fast: z.boolean().optional(),
  workMode: z.string().trim().min(1).max(64).nullable().optional(),
  enableWorktree: z.boolean().optional(),
  enableHeartbeat: z.boolean().optional(),
  enableMemoryDocs: z.boolean().optional(),
  accentIndex: z.number().int().min(0).max(32).optional(),
  logoMode: z.enum(["auto", "monogram"]).optional(),
});

export const ChatAttachmentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: z.enum(["image", "markdown", "code", "file"]),
  path: z.string().optional(),
  mimeType: z.string().optional(),
  dataUrl: z.string().optional(),
  previewUrl: z.string().optional(),
  textPreview: z.string().optional(),
  sizeBytes: z.number().int().nonnegative().optional(),
});

const PluginJsonValueWireSchema = z.custom<PluginJsonValue>((v) => v !== undefined, {
  message: "Invalid JSON value",
});

export const PluginSidechatSelectionItemSchema = z.object({
  id: z.string(),
  kind: z.string(),
  label: z.string(),
  data: PluginJsonValueWireSchema.optional(),
});

export const PluginSidechatContextSchema = z.object({
  pluginId: z.string().trim().min(1).max(128),
  pluginVersion: z.string().default(""),
  instanceKey: z.string().default(""),
  workspaceId: z.string().default(""),
  title: z.string().default(""),
  summary: z.string().default(""),
  selection: z.array(PluginSidechatSelectionItemSchema).default([]),
  state: PluginJsonValueWireSchema.optional(),
  snapshot: z
    .object({
      svg: z.string().optional(),
      pngDataUrl: z.string().optional(),
      width: z.number().finite().nonnegative().optional(),
      height: z.number().finite().nonnegative().optional(),
    })
    .optional(),
  revision: z.number().int().nonnegative().default(0),
  capturedAt: z.number().finite().nonnegative().default(0),
}) satisfies z.ZodType<PluginSidechatContext, z.ZodTypeDef, unknown>;

export const HookEventTypeSchema = z.enum([
  "worktree.setup",
  "worktree.teardown",
  "subagent.done",
  "worktree.merged",
  "decision.created",
  "meeting.concluded",
]);

export const HookActionTypeSchema = z.enum([
  "shell",
  "powershell",
  "webhook",
  "notify",
  "notification",
]);

const HookRuleInputSchema = z.object({
  id: z.string().min(1).optional(),
  scope: z.string().min(1).default("global"),
  projectId: z.string().nullable().optional(),
  name: z.string().min(1),
  event: HookEventTypeSchema,
  actionType: HookActionTypeSchema,
  targetValue: z.string().optional(),
  target: z.string().optional(),
  enabled: z.boolean().optional(),
});

const ScheduleResultsToSchema = z
  .string()
  .refine(
    (v) => v === "bot" || v === "debrief",
    {
      message: "resultsTo must be 'bot' or 'debrief'",
    },
  );

const ScheduleInputSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1),
  targetKind: z.enum(["anna", "project"]).optional(),
  targetBot: z.string().optional(),
  projectId: z.string().nullable().optional(),
  triggerKind: z.enum(["cron", "interval"]).default("interval"),
  cronExpr: z.string().nullable().optional(),
  intervalMinutes: z.number().positive().nullable().optional(),
  expression: z.string().optional(),
  prompt: z.string().min(1),
  enabled: z.boolean().optional(),
  precheckCmd: z.string().nullable().optional(),
  precheckTimeoutSec: z.number().int().min(1).max(600).optional(),
  missedRunGraceMinutes: z.number().int().min(0).max(1440).optional(),
  once: z.boolean().optional(),
  sessionMode: z.enum(["fresh", "reuse"]).optional(),
  resultsTo: ScheduleResultsToSchema.optional(),
  /** Wave 3 N-P1-1: 0-Token command-type Cron (strictly forbidden for Agent/MCP writes). */
  kind: z.enum(["agent", "command"]).optional(),
  commandCmd: z.string().nullable().optional(),
  approveCommand: z.boolean().optional(),
});

const CliAccountRequestSchema = z
  .object({
    driver: CliDriverIdSchema.optional(),
    cli: CliDriverIdSchema.optional(),
  })
  .refine((v) => Boolean(v.driver || v.cli), {
    message: "Either driver or cli is required",
  });

const CliLoginRequestSchema = z
  .object({
    driver: CliDriverIdSchema.optional(),
    cli: CliDriverIdSchema.optional(),
    label: z.string().optional(),
    accountId: z.string().optional(),
    email: z.string().optional(),
  })
  .refine((v) => Boolean(v.driver || v.cli), {
    message: "Either driver or cli is required",
  });

const CliSwitchAccountRequestSchema = z
  .object({
    driver: CliDriverIdSchema.optional(),
    cli: CliDriverIdSchema.optional(),
    accountId: z.string().optional(),
    targetAccountId: z.string().optional(),
  })
  .refine((v) => Boolean((v.driver || v.cli) && (v.accountId || v.targetAccountId)), {
    message: "driver/cli and accountId/targetAccountId are required",
  });

const CliAddAccountRequestSchema = z
  .object({
    driver: CliDriverIdSchema.optional(),
    cli: CliDriverIdSchema.optional(),
    id: z.string().min(1).optional(),
    label: z.string().min(1),
    email: z.string().min(1),
    plan: z.string().optional(),
  })
  .refine((v) => Boolean(v.driver || v.cli), {
    message: "Either driver or cli is required",
  });

/** `YYYY-MM-DD`; the empty string is accepted on optional end fields and means "cleared". */
const CALENDAR_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CALENDAR_OPTIONAL_DATE_RE = /^(?:\d{4}-\d{2}-\d{2})?$/;

/** Max length (chars, 32KB) for rich Markdown notes on a calendar event. */
export const CALENDAR_NOTES_MD_MAX_LENGTH = 32_768;
/** Max sub-todo items allowed on a single calendar event. */
export const CALENDAR_TODOS_MAX_ITEMS = 200;

export const CalendarTodoItemSchema = z.object({
  id: z.string().min(1).max(128),
  text: z.string().max(1000),
  done: z.boolean(),
});
export type CalendarTodoItemInput = z.infer<typeof CalendarTodoItemSchema>;

const CalendarEventInputSchema = z.object({
  id: z.string().min(1).optional(),
  date: z.string().regex(CALENDAR_DATE_RE),
  time: z.string().min(1).default("09:00"),
  title: z.string().min(1),
  color: z.string().nullable().optional(),
  tag: z.string().nullable().optional(),
  botId: z.string().nullable().optional(),
  done: z.boolean().optional(),
  endDate: z.string().regex(CALENDAR_OPTIONAL_DATE_RE).nullable().optional(),
  endTime: z.string().nullable().optional(),
  allDay: z.boolean().optional(),
  notesMd: z.string().max(CALENDAR_NOTES_MD_MAX_LENGTH).nullable().optional(),
  todos: z.array(CalendarTodoItemSchema).max(CALENDAR_TODOS_MAX_ITEMS).nullable().optional(),
});

/** `calendar.updateEvent` patch: every field optional; `null` / `""` clears optional text fields; `null` / `[]` clears `todos`. */
export const CalendarEventPatchSchema = z.object({
  date: z.string().regex(CALENDAR_DATE_RE).optional(),
  time: z.string().min(1).optional(),
  title: z.string().min(1).optional(),
  color: z.string().nullable().optional(),
  tag: z.string().nullable().optional(),
  botId: z.string().nullable().optional(),
  done: z.boolean().optional(),
  endDate: z.string().regex(CALENDAR_OPTIONAL_DATE_RE).nullable().optional(),
  endTime: z.string().nullable().optional(),
  allDay: z.boolean().optional(),
  notesMd: z.string().max(CALENDAR_NOTES_MD_MAX_LENGTH).nullable().optional(),
  todos: z.array(CalendarTodoItemSchema).max(CALENDAR_TODOS_MAX_ITEMS).nullable().optional(),
});
export type CalendarEventPatchInput = z.infer<typeof CalendarEventPatchSchema>;

const CalendarEventFullSchema = CalendarEventPatchSchema.extend({ id: z.string().min(1).optional() });

/**
 * `calendar.updateEvent` accepts (desktop calendar 2.0 sends `{ eventId, patch, event }`):
 * - `{ eventId, event }` (± `patch`): `event` is the full merged event and wins — absent optional fields
 *   (`endDate` / `endTime` / `tag` / `botId`) are CLEARED and absent `allDay` means `false`;
 * - `{ eventId, patch }`: partial edit (absent = unchanged, `null` / `""` = clear);
 * - flat `{ eventId, ...patchFields }`.
 * `id` / `event.id` are accepted as aliases of `eventId`. Output is always `{ eventId, patch }`.
 */
const CalendarEventUpdateParamsSchema = CalendarEventPatchSchema.extend({
  eventId: z.string().min(1).optional(),
  id: z.string().min(1).optional(),
  patch: CalendarEventPatchSchema.optional(),
  event: CalendarEventFullSchema.optional(),
}).transform((v, ctx): { eventId: string; patch: CalendarEventPatchInput } => {
  const eventId = v.eventId ?? v.id ?? v.event?.id;
  if (!eventId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "eventId is required", path: ["eventId"] });
    return z.NEVER;
  }
  if (v.event) {
    const { id: _id, ...ev } = v.event;
    const notesMd = ev.notesMd !== undefined ? ev.notesMd : v.patch?.notesMd;
    const todos = ev.todos !== undefined ? ev.todos : v.patch?.todos;
    return {
      eventId,
      patch: {
        ...ev,
        tag: ev.tag ?? null,
        botId: ev.botId ?? null,
        endDate: ev.endDate ?? null,
        endTime: ev.endTime ?? null,
        allDay: ev.allDay ?? false,
        ...(notesMd !== undefined ? { notesMd } : {}),
        ...(todos !== undefined ? { todos } : {}),
      },
    };
  }
  if (v.patch) return { eventId, patch: v.patch };
  const { eventId: _e, id: _i, patch: _p, event: _ev, ...flat } = v;
  return { eventId, patch: flat };
});

/** Default category for bookmarks without one (matches the desktop calendar's 「未分类」). */
export const DEFAULT_BOOKMARK_CATEGORY = "未分类";

export const BookmarkInputSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1),
  category: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
  author: z.string().nullable().optional(),
  summary: z.string().optional(),
  tags: z.array(z.string()).nullable().optional(),
  /** Preserved when a client uploads bookmarks it created while offline. */
  createdAt: z.number().finite().optional(),
  updatedAt: z.number().finite().optional(),
});
export type BookmarkInputParams = z.infer<typeof BookmarkInputSchema>;

/** `bookmark.update` patch: `null` / `""` clears optional `url` / `author`; `null` / `[]` clears `tags`. */
export const BookmarkPatchSchema = z.object({
  title: z.string().min(1).optional(),
  category: z.string().optional(),
  url: z.string().nullable().optional(),
  author: z.string().nullable().optional(),
  summary: z.string().optional(),
  tags: z.array(z.string()).nullable().optional(),
});
export type BookmarkPatchInput = z.infer<typeof BookmarkPatchSchema>;

const BookmarkWrappedSchema = BookmarkInputSchema.partial();

function bookmarkIdOf(v: { bookmarkId?: string; id?: string; bookmark?: { id?: string } }): string | undefined {
  return v.bookmarkId ?? v.id ?? v.bookmark?.id;
}

/** `bookmark.add`: flat fields, `{ bookmark }`, or both (`{ bookmark, ...bookmark }`; the wrapper wins). */
const BookmarkAddParamsSchema = BookmarkInputSchema.partial()
  .extend({ bookmark: BookmarkWrappedSchema.optional() })
  .transform((v, ctx): BookmarkInputParams => {
    const { bookmark, ...flat } = v;
    const merged = { ...flat, ...(bookmark ?? {}) };
    if (!merged.title?.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "title is required", path: ["title"] });
      return z.NEVER;
    }
    return { ...merged, title: merged.title };
  });

/**
 * `bookmark.update` (desktop sends `{ id, bookmarkId, patch, bookmark }`):
 * - `bookmark` present → full replacement (absent `url` / `author` / `tags` are CLEARED);
 * - else `patch` → partial edit; else flat fields.
 * Id from `bookmarkId` | `id` | `bookmark.id`. Output is always `{ bookmarkId, patch }`.
 */
const BookmarkUpdateParamsSchema = BookmarkPatchSchema.extend({
  bookmarkId: z.string().min(1).optional(),
  id: z.string().min(1).optional(),
  patch: BookmarkPatchSchema.optional(),
  bookmark: BookmarkWrappedSchema.optional(),
}).transform((v, ctx): { bookmarkId: string; patch: BookmarkPatchInput } => {
  const bookmarkId = bookmarkIdOf(v);
  if (!bookmarkId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "bookmarkId is required", path: ["bookmarkId"] });
    return z.NEVER;
  }
  if (v.bookmark) {
    const b = v.bookmark;
    return {
      bookmarkId,
      patch: {
        ...(b.title !== undefined ? { title: b.title } : {}),
        ...(b.category != null ? { category: b.category } : {}),
        ...(b.summary !== undefined ? { summary: b.summary } : {}),
        url: b.url ?? null,
        author: b.author ?? null,
        tags: b.tags ?? null,
      },
    };
  }
  if (v.patch) return { bookmarkId, patch: v.patch };
  const { bookmarkId: _b, id: _i, patch: _p, bookmark: _w, ...flat } = v;
  return { bookmarkId, patch: flat };
});

/** `bookmark.delete`: `{ bookmarkId }` | `{ id }` | `{ bookmark: { id } }`. */
const BookmarkDeleteParamsSchema = z
  .object({
    bookmarkId: z.string().min(1).optional(),
    id: z.string().min(1).optional(),
    bookmark: z.object({ id: z.string().min(1).optional() }).optional(),
  })
  .transform((v, ctx): { bookmarkId: string } => {
    const bookmarkId = bookmarkIdOf(v);
    if (!bookmarkId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "bookmarkId is required", path: ["bookmarkId"] });
      return z.NEVER;
    }
    return { bookmarkId };
  });

// ============================================================================
// All RPC Method Param Schemas
// ============================================================================

export const RpcParamSchemas = {
  // 1-4: system.*
  "system.hello": z.object({
    clientName: z.string().min(1).default("anna-desktop-nsh"),
    clientVersion: z.string().min(1).default("1.0.0"),
    lastSeqId: z.number().int().min(0).default(0),
    /** `instanceId` from the previous hello; delta replay is only valid against the same daemon boot. */
    lastInstanceId: z.string().optional(),
  }),
  "system.status": z.object({}).optional().default({}),
  "system.hotRestart": z
    .object({
      confirmInterruptRunning: z.boolean().optional().default(false),
    })
    .optional()
    .default({ confirmInterruptRunning: false }),
  "system.shutdownAll": z
    .object({
      confirmInterruptRunning: z.boolean().optional().default(false),
    })
    .optional()
    .default({ confirmInterruptRunning: false }),
  "system.resumeInterruptedWorkers": z
    .object({
      subAgentIds: z.array(z.string().min(1)).optional(),
    })
    .optional()
    .default({}),
  "system.toggleBreaker": z.object({
    active: z.boolean(),
  }),
  "system.setTheme": z.object({
    theme: ThemeModeSchema,
  }),
  "system.updateStatus": z
    .object({
      force: z.boolean().optional(),
    })
    .optional()
    .default({}),
  "system.triggerUpdate": z
    .object({
      mode: z.enum(["immediate", "idle"]).optional(),
      applyMode: z.enum(["when_idle", "immediate"]).optional(),
    })
    .optional()
    .default({}),
  "system.cancelQueuedUpdate": z.object({}).optional().default({}),

  // 5-6: cli.*
  "cli.list": z
    .object({
      forceRefresh: z.boolean().optional(),
    })
    .optional()
    .default({}),
  "cli.probe": z
    .object({
      driver: CliDriverIdSchema.optional(),
      force: z.boolean().optional(),
    })
    .optional()
    .default({}),
  "cli.usage": z
    .object({
      driver: CliDriverIdSchema.optional(),
      force: z.boolean().optional(),
    })
    .optional()
    .default({}),
  "cli.checkUpdates": z
    .object({
      cli: CliDriverIdSchema.optional(),
      force: z.boolean().optional(),
    })
    .optional()
    .default({}),
  "cli.update": z.object({
    cli: CliDriverIdSchema,
  }),
  "cli.install": z.object({
    cli: CliDriverIdSchema,
  }),
  "provider.installCli": z.object({
    cli: CliDriverIdSchema,
  }),
  "cli.setDefault": z.object({
    scope: z.enum(["global_default", "anna", "project", "provider"]),
    projectId: z.string().min(1).optional(),
    cli: CliDriverIdSchema,
    modelId: z.string().optional(),
    thinking: ThinkingLevelSchema.optional(),
    context: ContextWindowSchema.optional(),
    contextWindow: ContextWindowSchema.optional(),
    fast: z.boolean().optional(),
    fastMode: z.boolean().optional(),
    patch: z.record(z.unknown()).optional(),
  }),

  // 7-11: project.*
  "project.list": z
    .object({
      includeArchived: z.boolean().optional(),
    })
    .optional()
    .default({}),
  "project.get": z.object({
    projectId: z.string().min(1),
  }),
  "project.create": z.object({
    name: z.string().min(1).max(120),
    rootPath: z.string().optional(),
    botKind: BotKindSchema.optional(),
    groupId: z.string().nullable().optional(),
    avatarId: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    systemPrompt: z.string().nullable().optional(),
    permissionPolicy: PermissionModeSchema.nullable().optional(),
    modelConfig: BotModelConfigSchema.nullable().optional(),
    orchestratorCli: CliDriverIdSchema.optional(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    costBudgetUsd: z.number().finite().nonnegative().optional(),
    budgetLimitUsd: z.number().finite().nonnegative().optional(),
    verifyCmd: z.string().optional(),
    setupHookCmd: z.string().optional(),
    teardownHookCmd: z.string().optional(),
    enabledRoles: z.array(z.string().trim().min(1).max(80)).nullable().optional(),
    roleOverrides: z.record(z.string().min(1), ProjectRoleOverrideSchema.nullable()).nullable().optional(),
    activeTeamId: z.string().trim().min(1).max(80).nullable().optional(),
    releaseProfiles: z.array(ReleaseProfileSchema).max(12).optional(),
  }),
  "project.update": z.object({
    projectId: z.string().min(1),
    name: z.string().min(1).max(120).optional(),
    rootPath: z.string().optional(),
    botKind: BotKindSchema.optional(),
    groupId: z.string().nullable().optional(),
    avatarId: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    systemPrompt: z.string().nullable().optional(),
    permissionPolicy: PermissionModeSchema.nullable().optional(),
    modelConfig: BotModelConfigSchema.nullable().optional(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    logoPath: z.string().nullable().optional(),
    orchestratorCli: CliDriverIdSchema.optional(),
    costBudgetUsd: z.number().finite().nonnegative().optional(),
    budgetLimitUsd: z.number().finite().nonnegative().optional(),
    verifyCmd: z.string().nullable().optional(),
    setupHookCmd: z.string().nullable().optional(),
    teardownHookCmd: z.string().nullable().optional(),
    pinned: z.boolean().optional(),
    pinnedAt: z.number().int().nonnegative().nullable().optional(),
    sortOrder: z.number().int().optional(),
    enabledRoles: z.array(z.string().trim().min(1).max(80)).nullable().optional(),
    roleOverrides: z.record(z.string().min(1), ProjectRoleOverrideSchema.nullable()).nullable().optional(),
    activeTeamId: z.string().trim().min(1).max(80).nullable().optional(),
    releaseProfiles: z.array(ReleaseProfileSchema).max(12).optional(),
  }),
  "project.reorder": z.object({
    items: z
      .array(
        z.object({
          projectId: z.string().min(1),
          groupId: z.string().nullable().optional(),
          sortOrder: z.number().int(),
        }),
      )
      .min(1),
  }),
  "project.archive": z.object({
    projectId: z.string().min(1),
  }),
  "project.restore": z.object({
    projectId: z.string().min(1),
  }),
  "project.delete": z.object({
    projectId: z.string().min(1),
  }),

  // 12-14: chat.*
  "chat.send": z.object({
    channel: ChatChannelSchema,
    projectId: z.string().min(1).optional(),
    subAgentId: z.string().min(1).optional(),
    meetingId: z.string().min(1).optional(),
    text: z.string().min(1),
    attachments: z.array(ChatAttachmentSchema).optional(),
    mentions: z.array(z.string().min(1)).optional(),
    /** Optional right-panel plugin SideChat anchor context (clamped & injected into turnPrompt only). */
    sidechatContext: PluginSidechatContextSchema.optional(),
    /** Only matters when the target conversation is mid-turn. Defaults to settings.defaultBusySendMode ("steer"). */
    deliveryMode: ChatDeliveryModeSchema.optional(),
    /** Set by the ANNA console when mailing a project directly; ANNA itself never receives such a message. */
    routedFrom: z.enum(["anna_console_direct", "anna_briefing_followup"]).optional(),
    /** When true, resets the conversation session & auto-archives completed historical sub-agents before sending. */
    newSession: z.boolean().optional(),
  }),
  "chat.newSession": z
    .object({
      channel: z.enum(["anna", "project"]).default("anna"),
      projectId: z.string().min(1).optional(),
      archiveCompleted: z.boolean().optional().default(true),
    })
    .optional()
    .default({ channel: "anna", archiveCompleted: true }),
  "chat.resetSession": z
    .object({
      channel: z.enum(["anna", "project"]).default("anna"),
      projectId: z.string().min(1).optional(),
      archiveCompleted: z.boolean().optional().default(true),
    })
    .optional()
    .default({ channel: "anna", archiveCompleted: true }),
  "chat.queue.list": z.object({}).optional().default({}),
  "chat.queue.cancel": z.object({ queueId: z.string().min(1) }),
  "chat.queue.promote": z.object({ queueId: z.string().min(1) }),
  "chat.queue.update": z.object({
    queueId: z.string().min(1),
    text: z.string().min(1),
    attachments: z.array(ChatAttachmentSchema).optional(),
  }),
  "chat.history": z.object({
    channel: z.enum(["anna", "project", "sub_agent", "meeting"]),
    projectId: z.string().min(1).optional(),
    subAgentId: z.string().min(1).optional(),
    meetingId: z.string().min(1).optional(),
    beforeSeqId: z.number().int().positive().optional(),
    limit: z.number().int().min(1).max(200).optional(),
  }),
  "chat.abort": z.object({
    channel: ChatChannelSchema,
    projectId: z.string().min(1).optional(),
    subAgentId: z.string().min(1).optional(),
    meetingId: z.string().min(1).optional(),
  }),
  "chat.switchCli": z.object({
    channel: z.enum(["anna", "sub_agent"]),
    subAgentId: z.string().min(1).optional(),
    cli: CliDriverIdSchema,
    modelId: z.string().trim().min(1).optional(),
    thinking: ThinkingLevelSchema.optional(),
    context: ContextWindowSchema.optional(),
    contextWindow: ContextWindowSchema.optional(),
    fast: z.boolean().optional(),
    fastMode: z.boolean().optional(),
    workMode: z.string().trim().min(1).max(64).nullable().optional(),
    /** When true, immediately re-dispatch the last failed prompt (or `retryPrompt`) after switching. */
    retryLastFailed: z.boolean().optional(),
    retryPrompt: z.string().trim().min(1).optional(),
  }),

  // 15-20: subagent.*
  "subagent.list": z
    .object({
      projectId: z.string().min(1).optional(),
      includeArchived: z.boolean().optional(),
    })
    .optional()
    .default({}),
  "subagent.spawn": z.object({
    projectId: z.string().min(1),
    /** Optional custom worker code/name (e.g. "FE-WORKER", "BE-WORKER"). Omit to auto-number as WORKER-N. */
    code: z.string().trim().min(1).max(60).optional(),
    taskTitle: z.string().min(1),
    /** Optional concise human-readable expanded summary for task card body (<=100 chars, never raw prompt). */
    taskSummary: z.string().optional(),
    specMd: z.string().optional(),
    /** Defaults to the project bot's own CLI (modelConfig.cli → orchestratorCli). */
    cliDriver: CliDriverIdSchema.optional(),
    /** Model id for this sub-agent on its CLI (absent = inherit the project bot's model on the same CLI). */
    modelId: z.string().trim().min(1).optional(),
    /** Thinking / effort level for this sub-agent (absent = inherit the project bot's). */
    thinking: ThinkingLevelSchema.optional(),
    dependsOn: z.array(z.string()).optional(),
    allowedPaths: z.array(z.string()).optional(),
    /** V2: Workspace isolation mode ("worktree" | "direct"; legacy "readonly" maps to "direct"). */
    isolationMode: LegacyCompatibleIsolationModeSchema.optional(),
    /** V2: Upstream sub-agent IDs or codes to relay via @-Handoff. */
    handoffFromAgentIds: z.array(z.string().min(1)).optional(),
    /** Optional initial independent deliverable goals for the right-hand task checklist. */
    checklist: z
      .array(
        z.union([
          z.string().min(1),
          z.object({
            title: z.string().min(1),
            summary: z.string().optional(),
          }),
        ]),
      )
      .max(12)
      .optional(),
    /** When true, direct-chat mode: bypasses ANNA orchestrator and suppresses Auto-Wake. */
    bypassOrchestrator: z.boolean().optional(),
    /** Explicit agent role; absent = inferred (`bypassOrchestrator` → `companion`, else `worker`). */
    agentRole: AgentRoleSchema.optional(),
    /** Optional global/project role profile ID or code (e.g. `role_ui_designer` / `UI-DESIGNER`). */
    roleId: z.string().trim().min(1).max(80).optional(),
    /** Wave 2 N-P0-1: Optional AgentProfile ID (no hidden systemPrompt; resolves model/thinking/isolation/toolPolicy/skills). */
    profileId: z.string().trim().min(1).max(80).optional(),
    autoStart: z.boolean().optional(),
  }),
  "subagent.rollbackDirect": z.object({
    subAgentId: z.string().min(1),
  }),
  "subagent.fork": z.object({
    sourceSubAgentId: z.string().min(1),
    targetCliDriver: CliDriverIdSchema.optional(),
    directionPrompt: z.string().optional(),
    autoStart: z.boolean().optional(),
  }),
  "subagent.retry": z.object({
    subAgentId: z.string().min(1),
    extraHint: z.string().optional(),
    switchCliDriver: CliDriverIdSchema.optional(),
    autoStart: z.boolean().optional(),
  }),
  "subagent.discard": z.object({
    subAgentId: z.string().min(1),
    deleteBranch: z.boolean().optional(),
    reason: z.string().optional(),
  }),
  "subagent.control": z.object({
    subAgentId: z.string().min(1),
    action: z.enum(["pause", "resume", "kill", "archive"]),
  }),

  // 21-25: arena.*
  "arena.list": z.object({
    projectId: z.string().min(1),
    status: ArenaStatusSchema.optional(),
  }),
  "arena.fanout": z.object({
    projectId: z.string().min(1),
    planStepId: z.string().min(1).optional(),
    title: z.string().min(1),
    /** Optional concise human-readable expanded summary for task card body (<=100 chars, never raw prompt). */
    taskSummary: z.string().optional(),
    specMd: z.string().optional().default(""),
    cliDrivers: z.array(CliDriverIdSchema).min(2).max(4),
    /** Optional thinking / effort level applied to every candidate (models still per CLI default). */
    thinking: ThinkingLevelSchema.optional(),
    allowedPaths: z.array(z.string()).optional(),
    dependsOn: z.array(z.string()).optional(),
    verifyCmd: z.string().optional(),
    autoStart: z.boolean().optional(),
  }),
  "arena.compare": z.object({
    arenaId: z.string().min(1),
  }),
  "arena.pickWinner": z.object({
    arenaId: z.string().min(1),
    winnerSubAgentId: z.string().min(1),
    autoDiscardOthers: z.boolean().optional(),
  }),
  "arena.cancel": z.object({
    arenaId: z.string().min(1),
  }),

  // 26-27: decision.*
  "decision.listPending": z
    .object({
      projectId: z.string().min(1).optional(),
    })
    .optional()
    .default({}),
  "decision.resolve": z.object({
    decisionId: z.string().min(1),
    optionId: z.string().min(1),
    resolvedFromChannel: z.enum(["anna", "project", "sub_agent"]),
  }),

  // 30-34: worktree.*
  "worktree.diff": z.object({
    subAgentId: z.string().min(1),
    contextLines: z.number().int().min(0).max(20).optional(),
    commitSha: z.string().min(4).max(64).optional(),
    /** Wave 3 O-P1-3: Compare uncommitted workspace vs full diff against base branch. */
    mode: z.enum(["uncommitted", "base"]).optional(),
  }),
  "worktree.annotateLine": z.object({
    subAgentId: z.string().min(1),
    filePath: z.string().min(1),
    lineIndex: z.number().int().min(0),
    side: z.string().optional(),
    oldLine: z.number().int().nullable().optional(),
    newLine: z.number().int().nullable().optional(),
    hunkHeader: z.string().optional(),
    codeSnippet: z.string().optional().default(""),
    commentText: z.string().min(1),
    sourceChannel: z.enum(["anna", "project", "sub_agent", "meeting"]).optional(),
  }),
  "worktree.merge": z.object({
    subAgentId: z.string().min(1),
    keepWarm: z.boolean().optional(),
    postMerge: z.enum(["keep_warm", "archive"]).optional(),
    skipVerify: z.boolean().optional(),
    commitMessage: z.string().optional(),
  }),
  "worktree.openIde": z.object({
    subAgentId: z.string().min(1),
    filePath: z.string().optional(),
    line: z.number().int().positive().optional(),
  }),
  "worktree.inspectFence": z.object({
    projectId: z.string().min(1),
  }),

  // 35-40: terminal.*
  "terminal.attach": z.object({
    subAgentId: z.string().min(1),
    cols: z.number().int().min(20).max(500).default(120),
    rows: z.number().int().min(5).max(200).default(32),
    wireFormat: z.enum(["binary", "json"]).optional(),
  }),
  "terminal.detach": z.object({
    subAgentId: z.string().min(1),
  }),
  "terminal.resize": z.object({
    subAgentId: z.string().min(1),
    cols: z.number().int().min(20).max(500),
    rows: z.number().int().min(5).max(200),
  }),
  "terminal.input": z.object({
    subAgentId: z.string().min(1),
    data: z.string(),
  }),
  "terminal.takeover": z.object({
    subAgentId: z.string().min(1),
    cols: z.number().int().min(20).max(500).optional(),
    rows: z.number().int().min(5).max(200).optional(),
  }),
  "terminal.release": z.object({
    subAgentId: z.string().min(1),
  }),

  // 41-48: memory.*
  "memory.getGlobal": z.object({}).optional().default({}),
  "memory.addGlobal": z.object({
    category: z.enum(["redline", "preference", "fact"]),
    content: z.string().min(1),
  }),
  "memory.updateGlobal": z.object({
    id: z.string().min(1),
    content: z.string().min(1),
    category: z.enum(["redline", "preference", "fact"]).optional(),
  }),
  "memory.deleteGlobal": z.object({
    id: z.string().min(1),
  }),
  "memory.searchGlobal": z.object({
    query: z.string().trim().min(1).max(300),
    category: z.enum(["redline", "preference", "fact", "decision_digest"]).optional(),
    includeInactive: z.boolean().optional().default(false),
    limit: z.number().int().min(1).max(50).optional().default(15),
  }),
  "memory.getProject": z.object({
    projectId: z.string().min(1),
  }),
  "memory.addProject": z.object({
    projectId: z.string().min(1),
    category: z.enum(["preference", "redline", "verified_fact"]),
    content: z.string().min(1),
    title: z.string().optional(),
  }),
  "memory.updateProject": z.object({
    projectId: z.string().min(1),
    id: z.string().min(1),
    content: z.string().min(1),
    title: z.string().optional(),
  }),
  "memory.deleteProject": z.object({
    projectId: z.string().min(1),
    id: z.string().min(1),
  }),

  // ---- Memory V2 (L0–L3 Four-Layer Hierarchical Tree + 0-LLM Consolidate) ----
  "memory.v2List": z
    .object({
      scope: z.string().max(300).optional(),
      layer: z.enum(["l0", "l1", "l2", "l3"]).optional(),
      domain: z
        .enum(["coding", "ui_dev", "release", "writing", "game_design", "ops", "qa", "general"])
        .optional(),
      projectId: z.string().min(1).optional(),
      includeInactive: z.boolean().optional().default(false),
      limit: z.number().int().min(1).max(200).optional().default(200),
    })
    .optional()
    .default({ includeInactive: false, limit: 200 }),
  "memory.v2Recall": z.object({
    query: z.string().trim().min(1).max(300),
    scope: z.string().max(300).optional(),
    layer: z.enum(["l0", "l1", "l2", "l3"]).optional(),
    domain: z
      .enum(["coding", "ui_dev", "release", "writing", "game_design", "ops", "qa", "general"])
      .optional(),
    topK: z.number().int().min(1).max(20).optional().default(12),
    includeInactive: z.boolean().optional().default(false),
  }),
  "memory.v2Store": z.object({
    uri: z.string().min(1).max(300).optional(),
    layer: z.enum(["l0", "l1", "l2", "l3"]).optional(),
    domain: z
      .enum(["coding", "ui_dev", "release", "writing", "game_design", "ops", "qa", "general"])
      .nullable()
      .optional(),
    projectId: z.string().min(1).nullable().optional(),
    poolKind: z.enum(["bookmarks", "learnings"]).optional(),
    title: z.string().max(200).optional(),
    content: z.string().min(1),
    summary: z.string().max(500).optional(),
    category: z.string().max(60).optional(),
    tags: z.array(z.string().min(1).max(40)).max(24).optional(),
    ttlSeconds: z.number().int().positive().optional(),
    expiresAt: z.number().int().positive().nullable().optional(),
    supersedesUri: z.string().max(300).optional(),
  }),
  "memory.v2Update": z.object({
    id: z.string().min(1),
    uri: z.string().min(1).max(300).optional(),
    layer: z.enum(["l0", "l1", "l2", "l3"]).optional(),
    domain: z
      .enum(["coding", "ui_dev", "release", "writing", "game_design", "ops", "qa", "general"])
      .nullable()
      .optional(),
    projectId: z.string().min(1).nullable().optional(),
    poolKind: z.enum(["bookmarks", "learnings"]).optional(),
    title: z.string().max(200).optional(),
    content: z.string().min(1).optional(),
    summary: z.string().max(500).nullable().optional(),
    category: z.string().max(60).optional(),
    tags: z.array(z.string().min(1).max(40)).max(24).optional(),
  }),
  "memory.v2Forget": z
    .object({
      id: z.string().min(1).optional(),
      uri: z.string().min(1).max(300).optional(),
    })
    .refine((v) => Boolean(v.id || v.uri), {
      message: "Either id or uri is required",
    }),
  "memory.v2Consolidate": z
    .object({
      scope: z.string().max(300).optional(),
      dryRun: z.boolean().optional().default(false),
      similarityThreshold: z.number().min(0.25).max(1).optional(),
    })
    .optional()
    .default({ dryRun: false }),

  // ---- Delta Extensions: Worktree & Local FS Read-Only Panel ----
  "worktree.listFiles": z.object({
    subAgentId: z.string().min(1),
    relPath: z.string().optional(),
  }),
  "worktree.readFile": z.object({
    subAgentId: z.string().min(1),
    filePath: z.string().min(1),
  }),
  "fs.listDrives": z.object({}).optional().default({}),
  "fs.listDir": z.object({
    path: z.string().min(1),
  }),
  "fs.readFile": z.object({
    path: z.string().min(1),
  }),
  "fs.openPath": z.object({
    path: z.string().min(1),
    mode: FsOpenPathModeSchema.optional(),
    projectId: z.string().min(1).optional(),
    subAgentId: z.string().min(1).optional(),
  }),
  /** Read-only SSRF-guarded webpage title resolver for collapsing bare long HTTP(S) links. */
  "web.resolveLinkTitle": z.object({
    url: z.string().min(1).max(4096),
  }),
  /** Lists persisted scratchpad boards (latest 30, ordered by updatedAt desc). */
  "scratchpad.list": z.object({}).optional().default({}),
  /** Fetches active or specified persisted scratchpad board. */
  "scratchpad.get": z
    .object({ id: z.string().min(1).max(120).optional() })
    .optional()
    .default({}),
  /** Creates a new blank persisted scratchpad board and activates it. */
  "scratchpad.create": z
    .object({ title: z.string().max(140).optional() })
    .optional()
    .default({}),
  /** Persists edits/viewport to an existing or new scratchpad board. */
  "scratchpad.save": z.object({
    id: z.string().min(1).max(120).optional(),
    title: z.string().max(140).optional(),
    scene: ScratchpadSceneSchema,
    viewport: ScratchpadViewportSchema.optional(),
    source: z.enum(["anna", "worker", "user"]).optional(),
    sourceLabel: z.string().max(80).optional(),
  }),
  /** Deletes a persisted scratchpad board by ID. */
  "scratchpad.delete": z.object({
    id: z.string().min(1).max(120),
  }),
  /** Persists a new scratchpad board from an agent/user push and broadcasts `scratchpad.pushed`. */
  "scratchpad.push": z.object({
    scene: ScratchpadSceneSchema,
    source: z.enum(["anna", "worker", "user"]).optional(),
    sourceLabel: z.string().max(80).optional(),
  }),
  /** Clears nodes/edges of the current scratchpad board. */
  "scratchpad.clear": z
    .object({ id: z.string().min(1).max(120).optional() })
    .optional()
    .default({}),
  /** Explicit manual user export of SVG/PNG to local Downloads (never triggered automatically). */
  "scratchpad.saveExport": z.object({
    format: z.enum(["svg", "png"]),
    filename: z.string().min(1).max(160).optional(),
    contentBase64: z.string().min(1),
    directory: z.string().min(1).max(500).optional(),
  }),
  "clipboard.readImage": z.object({}).optional().default({}),
  /** Chunked attachment upload over JSON-RPC (works over LAN WS and E2EE relay alike). */
  "attachment.upload": z.object({
    uploadId: z.string().min(1).max(128),
    name: z.string().min(1).max(260),
    mimeType: z.string().max(128).optional(),
    attachmentId: z.string().min(1).max(128).optional(),
    chunkIndex: z.number().int().nonnegative(),
    totalChunks: z.number().int().min(1).max(1024),
    dataBase64: z.string(),
  }),
  /** Chunked attachment read over JSON-RPC (clients loop until `eof`). */
  "attachment.read": z
    .object({
      path: z.string().min(1).optional(),
      fileName: z.string().min(1).optional(),
      previewUrl: z.string().min(1).optional(),
      offset: z.number().int().nonnegative().optional(),
      length: z.number().int().positive().optional(),
    })
    .refine((v) => Boolean(v.path || v.fileName || v.previewUrl), {
      message: "One of path, fileName or previewUrl is required",
    }),

  // ---- Mobile update (APK OTA + front-end hot-update bundle), LAN + relay ----
  /** Same JSON as `GET /api/mobile/version`. */
  "mobile.getVersion": z.object({}).optional().default({}),
  /** Chunked `web-bundle.zip` read (default 256 KiB, max 512 KiB raw bytes per chunk). */
  "mobile.readWebBundleChunk": z.object({
    offset: z.number().int().nonnegative(),
    length: z.number().int().positive().optional(),
  }),

  // ---- Delta Extensions: Settings & Character Library ----
  "theme.list": z.object({}).optional().default({}),
  "theme.reload": z.object({}).optional().default({}),
  "theme.openDir": z.object({}).optional().default({}),
  "settings.get": z.object({}).optional().default({}),
  "settings.update": z.object({
    permissionMode: PermissionModeSchema.optional(),
    preferredIde: z.string().optional(),
    theme: ThemeModeSchema.optional(),
    surfaceTheme: SurfaceThemeSchema.optional(),
    accentTheme: AccentThemeSchema.optional(),
    cornerRadius: CornerRadiusSchema.optional(),
    cornerStyle: CornerStyleSchema.optional(),
    locale: LocaleIdSchema.optional(),
    defaultCliDriver: CliDriverIdSchema.optional(),
    annaCliDriver: CliDriverIdSchema.optional(),
    annaBotSettings: z
      .object({
        cli: CliDriverIdSchema.optional(),
        modelId: z.string().optional(),
        thinking: ThinkingLevelSchema.optional(),
        contextWindow: ContextWindowSchema.optional(),
        fastMode: z.boolean().optional(),
        workMode: z.string().trim().min(1).max(64).nullable().optional(),
        systemPrompt: z.string().optional(),
        permissionMode: PermissionModeSchema.optional(),
        customAvatarUrl: z.string().nullable().optional(),
      })
      .optional(),
    defaultCaptainModel: BotModelConfigSchema.optional(),
    providerConfigs: z
      .record(
        z.object({
          enabled: z.boolean().optional(),
          extraArgs: z.string().optional(),
          defaultModelId: z.string().optional(),
          defaultThinking: ThinkingLevelSchema.optional(),
          defaultContext: ContextWindowSchema.optional(),
          defaultFast: z.boolean().optional(),
          defaultWorkMode: z.string().trim().min(1).max(64).nullable().optional(),
        }),
      )
      .optional(),
    ignoredCliUpdateVersions: z
      .record(z.string().max(120).nullable())
      .optional(),
    favoriteModels: z.array(z.string()).optional(),
    modelCatalog: z
      .record(
        z.array(
          z.object({
            id: z.string().min(1),
            label: z.string().min(1),
            badge: z.string().optional(),
            supports1M: z.boolean().optional(),
            visibleInPicker: z.boolean(),
            favorite: z.boolean(),
          }),
        ),
      )
      .optional(),
    globalBudgetUsd: z.number().finite().positive().optional(),
    globalBudgetLimitUsd: z.number().finite().positive().optional(),
    defaultProjectBudgetUsd: z.number().finite().positive().optional(),
    budgetControlEnabled: z.boolean().optional(),
    budgetCliDrivers: z.array(CliDriverIdSchema).optional(),
    cliPricing: z
      .record(
        z
          .object({
            inputPerMillion: z.number().finite().min(0),
            outputPerMillion: z.number().finite().min(0),
            cacheReadPerMillion: z.number().finite().min(0),
            cacheWritePerMillion: z.number().finite().min(0),
          })
          .nullable(),
      )
      .optional(),
    copyUntrackedFiles: z.array(z.string()).optional(),
    antigravityUsageQuotaEnabled: z.boolean().optional(),
    quotaDisplay: z
      .object({
        hiddenProviders: z.array(CliDriverIdSchema).max(16).optional(),
        hiddenBuckets: z.array(z.string().min(1).max(200)).max(256).optional(),
      })
      .optional(),
    /** Display name agents use to address the user; "" clears it (neutral 「你」/"you"). Server trims & caps at 40 chars. */
    userName: z.string().max(200).optional(),
    showProcessInChat: z.boolean().optional(),
    uiAnimationsEnabled: z.boolean().optional(),
    chatRailPosition: ChatRailPositionSchema.optional(),
    fileClickAction: FileClickActionSchema.optional(),
    closeWindowAction: CloseWindowActionSchema.optional(),
    defaultBusySendMode: ChatDeliveryModeSchema.optional(),
    autoResumeOnRestart: z.boolean().optional(),
    autoWakePolicy: AutoWakePolicySchema.optional(),
    releaseAutoArchiveHours: z.number().int().min(0).max(720).optional(),
    orchestrationSettings: OrchestrationSettingsPatchSchema.optional(),
    diffStatDisplay: DiffStatDisplayModeSchema.optional(),
    allowPrivateEndpointProbe: z.boolean().optional(),
    strictMemoryInjectionGuard: z.boolean().optional(),
    allowProxyEnvInAnnaYaml: z.boolean().optional(),
  }),
  "orchestration.listCooldowns": z.object({}).optional().default({}),
  "orchestration.clearCooldowns": z
    .object({
      cli: CliDriverIdSchema.optional(),
      modelId: z.string().trim().min(1).max(160).optional(),
    })
    .optional()
    .default({}),
  "roleProfile.list": z.object({}).optional().default({}),
  "roleProfile.create": z.object({
    id: z.string().trim().min(1).max(80).optional(),
    code: z.string().trim().min(1).max(40),
    name: z.string().trim().min(1).max(80),
    description: z.string().max(400).optional().default(""),
    groupId: z.string().trim().min(1).max(80).nullable().optional(),
    groupIds: z.array(z.string().trim().min(1).max(80)).max(64).optional(),
    isolationMode: LegacyCompatibleIsolationModeSchema.default("worktree"),
    primaryModel: RoleModelTargetSchema,
    fallbackModel: RoleModelTargetSchema.nullable().optional().default(null),
    rolePrompt: z.string().max(8000).optional().default(""),
    skills: z.array(z.string().trim().min(1).max(80)).max(32).optional().default([]),
    allowedPaths: z.array(z.string().trim().min(1).max(240)).max(64).optional(),
    toolPolicy: BotToolPolicySchema.partial().optional(),
    bypassOrchestrator: z.boolean().optional(),
  }),
  "roleProfile.update": z.object({
    id: z.string().trim().min(1).max(80),
    code: z.string().trim().min(1).max(40).optional(),
    name: z.string().trim().min(1).max(80).optional(),
    description: z.string().max(400).optional(),
    groupId: z.string().trim().min(1).max(80).nullable().optional(),
    groupIds: z.array(z.string().trim().min(1).max(80)).max(64).optional(),
    isolationMode: LegacyCompatibleIsolationModeSchema.optional(),
    primaryModel: RoleModelTargetSchema.optional(),
    fallbackModel: RoleModelTargetSchema.nullable().optional(),
    rolePrompt: z.string().max(8000).optional(),
    skills: z.array(z.string().trim().min(1).max(80)).max(32).optional(),
    allowedPaths: z.array(z.string().trim().min(1).max(240)).max(64).nullable().optional(),
    toolPolicy: BotToolPolicySchema.partial().optional(),
    bypassOrchestrator: z.boolean().optional(),
  }),
  "roleProfile.batchUpdateGroups": z.object({
    assignments: z.record(
      z.string().trim().min(1).max(80),
      z.array(z.string().trim().min(1).max(80)).max(64),
    ),
  }),
  "roleProfile.delete": z.object({
    id: z.string().trim().min(1).max(80),
  }),
  "roleGroup.list": z.object({}).optional().default({}),
  "roleGroup.create": z.object({
    name: z.string().trim().min(1).max(48),
  }),
  "roleGroup.update": z.object({
    id: z.string().trim().min(1).max(80),
    name: z.string().trim().min(1).max(48),
  }),
  "roleGroup.reorder": z.object({
    orderedIds: z.array(z.string().trim().min(1).max(80)).min(1).max(200),
  }),
  "roleGroup.delete": z.object({
    id: z.string().trim().min(1).max(80),
  }),
  "global.updateAvatar": z.object({
    avatarUrl: z.string().nullable(),
  }),

  // ---- Delta Extensions: Bot Groups & Bot/SubAgent Archive/Restore ----
  "botGroup.list": z.object({}).optional().default({}),
  "botGroup.create": z.union([
    z.object({
      id: z.string().min(1).optional(),
      name: z.string().min(1),
      kind: BotKindSchema.optional(),
      collapsed: z.boolean().optional(),
    }),
    z.object({
      group: z.object({
        id: z.string().min(1).optional(),
        name: z.string().min(1),
        kind: BotKindSchema.optional(),
        collapsed: z.boolean().optional(),
      }),
    }),
  ]),
  "botGroup.rename": z.object({
    groupId: z.string().min(1),
    name: z.string().min(1),
  }),
  "botGroup.update": z.object({
    groupId: z.string().min(1),
    name: z.string().min(1).optional(),
    collapsed: z.boolean().optional(),
    sortOrder: z.number().int().optional(),
  }),
  "botGroup.delete": z.object({
    groupId: z.string().min(1),
    migrateToGroupId: z.string().nullable().optional(),
  }),
  "bot.update": z.object({
    botId: z.string().min(1),
    systemPrompt: z.string().optional(),
    patch: z.record(z.unknown()).optional(),
  }),
  "bot.archive": z.object({ projectId: z.string().min(1) }),
  "bot.restore": z.object({ projectId: z.string().min(1) }),
  "bot.delete": z.object({ projectId: z.string().min(1) }),
  "bot.stop": z.object({ botId: z.string().min(1) }),
  "subagent.archive": z
    .object({
      subAgentId: z.string().min(1).optional(),
      agentId: z.string().min(1).optional(),
      projectId: z.string().optional(),
    })
    .refine((v) => Boolean(v.subAgentId || v.agentId), {
      message: "subAgentId or agentId is required",
    }),
  "subagent.archiveCompleted": z
    .object({
      projectId: z.string().min(1).optional(),
      subAgentIds: z.array(z.string().min(1)).optional(),
    })
    .optional()
    .default({}),
  "subagent.restore": z
    .object({
      subAgentId: z.string().min(1).optional(),
      agentId: z.string().min(1).optional(),
      projectId: z.string().optional(),
    })
    .refine((v) => Boolean(v.subAgentId || v.agentId), {
      message: "subAgentId or agentId is required",
    }),
  "subagent.stop": z
    .object({
      subAgentId: z.string().min(1).optional(),
      agentId: z.string().min(1).optional(),
      projectId: z.string().optional(),
    })
    .refine((v) => Boolean(v.subAgentId || v.agentId), {
      message: "subAgentId or agentId is required",
    }),
  "subagent.rename": z
    .object({
      subAgentId: z.string().min(1).optional(),
      agentId: z.string().min(1).optional(),
      code: z.string().trim().min(1).max(60).optional(),
      taskTitle: z.string().trim().min(1).max(200).optional(),
    })
    .refine((v) => Boolean(v.subAgentId || v.agentId), {
      message: "subAgentId or agentId is required",
    })
    .refine(
      (v) => Boolean(v.code !== undefined || v.taskTitle !== undefined),
      {
        message: "At least one of code or taskTitle must be provided",
      },
    ),

  "subagent.setBypassOrchestrator": z
    .object({
      subAgentId: z.string().min(1).optional(),
      agentId: z.string().min(1).optional(),
      bypassOrchestrator: z.boolean(),
    })
    .refine((v) => Boolean(v.subAgentId || v.agentId), {
      message: "subAgentId or agentId is required",
    }),

  /** Explicit agent role (`companion` standing partner / `worker` task executor); `null` = back to inference. */
  "subagent.setAgentRole": z
    .object({
      subAgentId: z.string().min(1).optional(),
      agentId: z.string().min(1).optional(),
      agentRole: AgentRoleSchema.nullable(),
    })
    .refine((v) => Boolean(v.subAgentId || v.agentId), {
      message: "subAgentId or agentId is required",
    }),

  // ---- Delta Extensions: Event Hooks ----
  "hook.list": z
    .object({
      scope: z.string().optional(),
      projectId: z.string().optional(),
    })
    .optional()
    .default({}),
  "hook.upsert": z.union([
    HookRuleInputSchema,
    z.object({ rule: HookRuleInputSchema }),
  ]),
  "hook.delete": z
    .object({
      hookId: z.string().min(1).optional(),
      id: z.string().min(1).optional(),
    })
    .refine((v) => Boolean(v.hookId || v.id), { message: "hookId or id is required" }),
  "hook.toggle": z
    .object({
      hookId: z.string().min(1).optional(),
      id: z.string().min(1).optional(),
      enabled: z.boolean(),
    })
    .refine((v) => Boolean(v.hookId || v.id), { message: "hookId or id is required" }),
  "hook.test": z
    .object({
      hookId: z.string().min(1).optional(),
      id: z.string().min(1).optional(),
    })
    .refine((v) => Boolean(v.hookId || v.id), { message: "hookId or id is required" }),

  // ---- Delta Extensions: Schedules / Cron & Heartbeat (croner) ----
  "schedule.list": z
    .object({
      targetKind: z.enum(["anna", "project"]).optional(),
      projectId: z.string().optional(),
    })
    .optional()
    .default({}),
  "schedule.upsert": z.union([
    ScheduleInputSchema,
    z.object({ task: ScheduleInputSchema }),
  ]),
  "schedule.delete": z
    .object({
      scheduleId: z.string().min(1).optional(),
      id: z.string().min(1).optional(),
    })
    .refine((v) => Boolean(v.scheduleId || v.id), { message: "scheduleId or id is required" }),
  "schedule.toggle": z
    .object({
      scheduleId: z.string().min(1).optional(),
      id: z.string().min(1).optional(),
      enabled: z.boolean(),
    })
    .refine((v) => Boolean(v.scheduleId || v.id), { message: "scheduleId or id is required" }),
  "schedule.runNow": z
    .object({
      scheduleId: z.string().min(1).optional(),
      id: z.string().min(1).optional(),
    })
    .refine((v) => Boolean(v.scheduleId || v.id), { message: "scheduleId or id is required" }),
  "schedule.runs": z
    .object({
      scheduleId: z.string().min(1).optional(),
      id: z.string().min(1).optional(),
      limit: z.number().int().min(1).max(200).optional(),
    })
    .refine((v) => Boolean(v.scheduleId || v.id), { message: "scheduleId or id is required" }),

  // ---- Delta Extensions: Local CLI Single-Active Account Auth (Native CLI Only) ----
  "cli.accountStatus": CliAccountRequestSchema,
  "cli.login": CliLoginRequestSchema,
  "cli.logout": CliAccountRequestSchema,
  "cli.switchAccount": CliSwitchAccountRequestSchema,
  "cli.addAccount": CliAddAccountRequestSchema,
  // Frontend annaClient.ts exact aliases
  "cli.account.status": CliAccountRequestSchema,
  "cli.account.login": CliLoginRequestSchema,
  "cli.account.logout": CliAccountRequestSchema,
  "cli.account.switch": CliSwitchAccountRequestSchema,
  "cli.account.add": CliAddAccountRequestSchema,

  // ---- Audit: persisted agent execution traces ----
  "audit.list": z
    .object({
      scopeKind: z.enum(["anna", "bot", "subagent"]).optional(),
      scopeId: z.string().optional(),
      kind: z.enum(["thought", "tool", "info", "warn"]).optional(),
      turnId: z.string().optional(),
      /** Page backwards: only items with ts < beforeTs. */
      beforeTs: z.number().int().optional(),
      limit: z.number().int().min(1).max(1000).default(200),
      /**
       * Row projection (see `AuditListView`): `"summary"` (default) strips args / result / detail,
       * `"compact"` = columnar summary, `"full"` = legacy complete rows.
       */
      view: z.enum(["summary", "compact", "full"]).optional(),
    })
    .optional()
    .default({}),
  /** One complete persisted trace step (args / result / detail) for expanding a slim `audit.list` row. */
  "audit.getDetail": z.object({
    id: z.string().min(1),
    /** Recommended (uses the `(turn_id, item_id)` unique index); omitted → newest row with this id. */
    turnId: z.string().min(1).optional(),
  }),
  "audit.get": z.object({
    id: z.string().min(1),
    turnId: z.string().min(1).optional(),
  }),
  "audit.stats": z
    .object({
      range: z.enum(["all", "today", "7d", "30d"]).optional(),
      sinceMs: z.number().int().nonnegative().optional(),
      cli: CliDriverIdSchema.optional(),
      modelId: z.string().min(1).optional(),
      scope: z.string().min(1).optional(),
      query: z.string().optional(),
    })
    .optional()
    .default({}),
  "audit.usageStats": z
    .object({
      range: z.enum(["all", "today", "7d", "30d"]).optional(),
      sinceMs: z.number().int().nonnegative().optional(),
      cli: CliDriverIdSchema.optional(),
      modelId: z.string().min(1).optional(),
      scope: z.string().min(1).optional(),
      query: z.string().optional(),
    })
    .optional()
    .default({}),

  // ---- Delta Extensions: Calendar & Agenda Persistence ----
  "calendar.list": z
    .object({
      date: z.string().optional(),
    })
    .optional()
    .default({}),
  "calendar.addEvent": z.union([
    CalendarEventInputSchema,
    z.object({ event: CalendarEventInputSchema }),
  ]),
  "calendar.toggleEvent": z.object({
    eventId: z.string().min(1),
  }),
  "calendar.deleteEvent": z.object({
    eventId: z.string().min(1),
  }),
  /** Edit any event field (incl. cross-day `endDate` / `endTime` / `allDay`); flat or `{ eventId, patch }`. */
  "calendar.updateEvent": CalendarEventUpdateParamsSchema,

  // ---- Calendar 「收藏区」 Bookmarks ----
  "bookmark.list": z
    .object({
      category: z.string().optional(),
    })
    .optional()
    .default({}),
  "bookmark.add": BookmarkAddParamsSchema,
  "bookmark.update": BookmarkUpdateParamsSchema,
  "bookmark.delete": BookmarkDeleteParamsSchema,

  // ---- Briefing 「交付面板」 Deliverables ----
  "deliverables.list": z
    .object({
      status: z.enum(["pending", "archived", "all"]).optional().default("all"),
      projectId: z.string().min(1).optional(),
    })
    .optional()
    .default({ status: "all" }),
  "deliverables.create": z.object({
    title: z.string().trim().min(1).max(200),
    path: z.string().trim().min(1).max(2000),
    summary: z.string().trim().max(500).nullable().optional(),
    kind: z.enum(["image", "doc", "web", "exe", "archive", "folder", "other"]).optional(),
    projectId: z.string().trim().min(1).nullable().optional(),
    projectName: z.string().trim().min(1).max(120).nullable().optional(),
    subAgentId: z.string().trim().min(1).nullable().optional(),
    workerCode: z.string().trim().min(1).max(80).nullable().optional(),
  }),
  "deliverables.markViewed": z
    .object({
      id: z.string().min(1).optional(),
      deliverableId: z.string().min(1).optional(),
    })
    .refine((v) => Boolean(v.id || v.deliverableId), { message: "id or deliverableId is required" })
    .transform((v) => ({ id: (v.id ?? v.deliverableId)! })),
  "deliverables.archive": z
    .object({
      id: z.string().min(1).optional(),
      deliverableId: z.string().min(1).optional(),
    })
    .refine((v) => Boolean(v.id || v.deliverableId), { message: "id or deliverableId is required" })
    .transform((v) => ({ id: (v.id ?? v.deliverableId)! })),
  "deliverables.unarchive": z
    .object({
      id: z.string().min(1).optional(),
      deliverableId: z.string().min(1).optional(),
    })
    .refine((v) => Boolean(v.id || v.deliverableId), { message: "id or deliverableId is required" })
    .transform((v) => ({ id: (v.id ?? v.deliverableId)! })),
  "deliverables.archiveAll": z
    .object({
      projectId: z.string().min(1).optional(),
    })
    .optional()
    .default({}),
  // ---- Briefing V2: Task Cards & Release Reconciliation ----
  "taskCard.list": z
    .object({
      projectId: z.string().min(1).optional(),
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
        .optional(),
      limit: z.number().int().min(1).max(500).optional(),
    })
    .optional()
    .default({}),
  "taskCard.get": z.object({
    cardId: z.string().min(1),
  }),
  "taskCard.createTodo": z.object({
    projectId: z.string().min(1),
    title: z.string().trim().min(1).max(200),
    goalSummary: z.string().trim().max(400).nullable().optional(),
    specMd: z.string().max(40_000).nullable().optional(),
    kind: z.enum(["code", "non_code", "research", "ops"]).optional(),
    checklist: z
      .array(
        z.union([
          z.string().trim().min(1).max(200),
          z.object({
            title: z.string().trim().min(1).max(200),
            summary: z.string().trim().max(200).optional(),
          }),
        ]),
      )
      .max(30)
      .optional(),
    roleId: z.string().trim().min(1).max(80).nullable().optional(),
    workerCode: z.string().trim().min(1).max(60).nullable().optional(),
    isolationMode: IsolationModeSchema.nullable().optional(),
    cliDriver: CliDriverIdSchema.nullable().optional(),
    modelId: z.string().trim().min(1).max(120).nullable().optional(),
    thinking: ThinkingLevelSchema.nullable().optional(),
    allowedPaths: z.array(z.string().trim().min(1).max(260)).max(32).optional(),
  }),
  "taskCard.updateTodo": z.object({
    cardId: z.string().min(1),
    title: z.string().trim().min(1).max(200).optional(),
    goalSummary: z.string().trim().max(400).nullable().optional(),
    specMd: z.string().max(40_000).nullable().optional(),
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
      .optional(),
    roleId: z.string().trim().min(1).max(80).nullable().optional(),
    workerCode: z.string().trim().min(1).max(60).nullable().optional(),
    isolationMode: IsolationModeSchema.nullable().optional(),
    cliDriver: CliDriverIdSchema.nullable().optional(),
    modelId: z.string().trim().min(1).max(120).nullable().optional(),
    thinking: ThinkingLevelSchema.nullable().optional(),
    allowedPaths: z.array(z.string().trim().min(1).max(260)).max(32).nullable().optional(),
  }),
  "taskCard.discardTodo": z.object({
    cardId: z.string().min(1),
    reason: z.string().trim().max(240).optional(),
  }),
  "taskCard.startTodo": z.object({
    cardId: z.string().min(1),
    roleId: z.string().trim().min(1).max(80).optional(),
    workerCode: z.string().trim().min(1).max(60).optional(),
    subAgentId: z.string().trim().min(1).optional(),
    isolationMode: IsolationModeSchema.optional(),
    cliDriver: CliDriverIdSchema.optional(),
    modelId: z.string().trim().min(1).max(120).optional(),
    thinking: ThinkingLevelSchema.optional(),
    allowedPaths: z.array(z.string().trim().min(1).max(260)).max(32).optional(),
    forceNewSlot: z.boolean().optional(),
    autoStart: z.boolean().optional(),
  }),
  "taskCard.startTodos": z
    .object({
      cardIds: z.array(z.string().min(1)).min(1).max(30).optional(),
      projectId: z.string().min(1).optional(),
      forceNewSlot: z.boolean().optional(),
      autoStart: z.boolean().optional(),
    })
    .optional()
    .default({}),
  "taskCard.archiveExempt": z.object({
    cardId: z.string().min(1),
    channels: z.array(z.string().trim().min(1).max(60)).max(16).optional(),
    reason: z.string().trim().max(240).optional(),
  }),
  "taskCard.exempt": z.object({
    cardId: z.string().min(1),
    channels: z.array(z.string().trim().min(1).max(60)).max(16).optional(),
    reason: z.string().trim().max(240).optional(),
  }),
  "taskCard.confirmDelivery": z.object({
    cardId: z.string().min(1),
    reason: z.string().trim().max(240).optional(),
  }),
  "release.list": z
    .object({
      projectId: z.string().min(1).optional(),
      limit: z.number().int().min(1).max(200).optional(),
    })
    .optional()
    .default({}),
  "release.preview": z.object({
    projectId: z.string().min(1),
    channels: z.array(z.string().trim().min(1).max(40)).optional(),
    profileId: z.string().trim().min(1).max(60).optional(),
  }),
  "release.confirm": z.object({
    projectId: z.string().min(1),
    channels: z.array(z.string().trim().min(1).max(40)).optional(),
    profileId: z.string().trim().min(1).max(60).optional(),
    profileIds: z.array(z.string().trim().min(1).max(60)).min(1).max(16).optional(),
    version: z.string().trim().max(80).optional(),
    summaryMd: z.string().trim().max(4000).optional(),
    packageCmd: z.string().trim().max(1000).optional(),
    artifactPaths: z.array(z.string().trim().min(1).max(1000)).optional(),
    skipPrebuiltCheck: z.boolean().optional(),
  }),
  "release.record": z
    .object({
      projectId: z.string().min(1),
      channelId: z.string().trim().min(1).max(60).optional(),
      profileId: z.string().trim().min(1).max(60).optional(),
      channelName: z.string().trim().min(1).max(60).optional(),
      version: z.string().trim().max(80).optional(),
      targetCommit: z.string().trim().min(4).max(100).optional(),
      artifactPaths: z.array(z.string().trim().min(1).max(1000)).max(24).optional(),
      remoteArtifacts: z.array(ReleaseRemoteArtifactSchema).max(24).optional(),
      summaryMd: z.string().trim().max(4000).optional(),
      persistToManifest: z.boolean().optional(),
    })
    .refine((v) => Boolean(v.channelId || v.profileId), {
      message: "channelId (or profileId) is required",
    }),
  "release.sniff": z.object({
    projectId: z.string().min(1),
  }),
  "release.applySniff": z.object({
    projectId: z.string().min(1),
    channels: z.array(ReleaseProfileSchema).max(16).optional(),
    overwrite: z.boolean().optional(),
  }),
  "release.archive": z.object({
    releaseId: z.string().min(1),
  }),
  "release.detectProfiles": z.object({
    projectId: z.string().min(1),
  }),
  "release.skipChannel": z.object({
    projectId: z.string().min(1),
    channelId: z.string().trim().min(1).max(60),
    reason: z.string().trim().max(240).optional(),
  }),
  "project.setReleaseChannels": z.object({
    projectId: z.string().min(1),
    channels: z.array(z.string().trim().min(1).max(40)).max(12),
  }),
  "deliverables.delete": z
    .object({
      id: z.string().min(1).optional(),
      deliverableId: z.string().min(1).optional(),
    })
    .refine((v) => Boolean(v.id || v.deliverableId), { message: "id or deliverableId is required" })
    .transform((v) => ({ id: (v.id ?? v.deliverableId)! })),

  // ---- Right-pane plugin agent channel (isolated plugin-scoped conversations) ----
  "plugin.agent.list": z
    .object({
      pluginId: PluginIdSchema.optional(),
    })
    .optional()
    .default({}),
  "plugin.agent.create": z.object({
    pluginId: PluginIdSchema,
    name: z.string().trim().min(1).max(40),
    role: z.string().trim().max(200).optional(),
    instructions: z.string().max(8000).optional(),
    cliDriver: CliDriverIdSchema.optional(),
  }),
  "plugin.agent.session.open": z.object({
    pluginId: PluginIdSchema,
    agentId: z.string().min(1).max(80),
    scopeKey: z.string().trim().min(1).max(200),
    title: z.string().max(120).optional(),
  }),
  "plugin.agent.session.send": z.object({
    sessionId: z.string().min(1),
    text: z.string().trim().min(1).max(20000),
    /** Per-turn plugin context preamble (canvas summary, action schema…); not stored as message text. */
    context: z.string().max(24000).optional(),
    refs: z.array(z.unknown()).max(50).optional(),
  }),
  "plugin.agent.session.history": z.object({
    sessionId: z.string().min(1),
    limit: z.number().int().min(1).max(200).optional(),
  }),
  "plugin.agent.session.abort": z.object({
    sessionId: z.string().min(1),
  }),

  // ---- `.annaplugin` Package Management (`~/.anna/plugins/<id>/`) & Windows File Association ----
  "plugin.package.list": z.object({}).optional().default({}),
  "plugin.package.inspect": z
    .object({
      filePath: z.string().trim().min(1).max(2000).optional(),
      fileName: z.string().trim().min(1).max(300).optional(),
      /** Base64-encoded `.annaplugin` zip bytes (used by Picker / drag-drop fallback). */
      zipBase64: z.string().min(1).max(64 * 1024 * 1024).optional(),
    })
    .refine((v) => Boolean(v.filePath || v.zipBase64), {
      message: "filePath or zipBase64 is required",
    }),
  "plugin.package.install": z
    .object({
      filePath: z.string().trim().min(1).max(2000).optional(),
      fileName: z.string().trim().min(1).max(300).optional(),
      zipBase64: z.string().min(1).max(64 * 1024 * 1024).optional(),
      expectedPluginId: PluginIdSchema.optional(),
    })
    .refine((v) => Boolean(v.filePath || v.zipBase64), {
      message: "filePath or zipBase64 is required",
    }),
  "plugin.package.checkUpdates": z
    .object({
      pluginId: PluginIdSchema.optional(),
    })
    .optional()
    .default({}),
  "plugin.package.setEnabled": z.object({
    pluginId: PluginIdSchema,
    enabled: z.boolean(),
  }),
  "plugin.package.uninstall": z.object({
    pluginId: PluginIdSchema,
  }),
  "plugin.association.status": z
    .object({
      exePath: z.string().trim().min(1).max(2000).optional(),
    })
    .optional()
    .default({}),
  "plugin.association.ensure": z
    .object({
      exePath: z.string().trim().min(1).max(2000).optional(),
    })
    .optional()
    .default({}),

  // ---- Delta Extensions: Local & Project Skills Discovery & Management ----
  "skills.list": z
    .object({
      projectId: z.string().min(1).optional(),
    })
    .optional()
    .default({}),
  "skills.catalog": z
    .object({
      projectId: z.string().min(1).optional(),
      forceRefresh: z.boolean().optional(),
    })
    .optional()
    .default({}),
  "skills.inspect": z.object({
    skillId: z.string().min(1),
    projectId: z.string().min(1).optional(),
  }),
  "skills.previewImport": z.object({
    sourceKind: z.enum(["local_path", "github", "git_url", "zip", "skill_md"]),
    source: z.string().trim().min(1).max(2000),
    ref: z.string().trim().max(120).optional(),
    subpaths: z.array(z.string().trim().min(1).max(260)).max(50).optional(),
  }),
  "skills.import": z.object({
    sourceKind: z.enum(["local_path", "github", "git_url", "zip", "skill_md"]),
    source: z.string().trim().min(1).max(2000),
    ref: z.string().trim().max(120).optional(),
    selectedSubpaths: z.array(z.string().trim().min(1).max(260)).max(50).optional(),
    scope: z.enum(["global", "targeted"]).optional(),
    bindings: z
      .object({
        groupIds: z.array(z.string()).default([]),
        projectIds: z.array(z.string()).default([]),
        subAgentIds: z.array(z.string()).default([]),
      })
      .optional(),
    groupId: z.string().min(1).nullable().optional(),
    tags: z.array(z.string().max(40)).max(24).optional(),
    cliTargets: z.array(z.enum(["antigravity", "codex", "opencode"])).min(1).optional(),
    dedupeExisting: z.boolean().optional(),
  }),
  "skills.create": z.object({
    slug: z.string().trim().min(1).max(64).optional(),
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().min(1).max(1024),
    bodyMd: z.string().max(200_000).default(""),
    references: z.record(z.string(), z.string().max(200_000)).optional(),
    scope: z.enum(["global", "targeted"]).optional(),
    bindings: z
      .object({
        groupIds: z.array(z.string()).default([]),
        projectIds: z.array(z.string()).default([]),
        subAgentIds: z.array(z.string()).default([]),
      })
      .optional(),
    groupId: z.string().min(1).nullable().optional(),
    tags: z.array(z.string().max(40)).max(24).optional(),
    cliTargets: z.array(z.enum(["antigravity", "codex", "opencode"])).min(1).optional(),
  }),
  "skills.update": z.object({
    skillId: z.string().min(1),
    name: z.string().trim().min(1).max(80).optional(),
    description: z.string().trim().min(1).max(1024).optional(),
    bodyMd: z.string().max(200_000).optional(),
    references: z.record(z.string(), z.string().max(200_000)).optional(),
    enabled: z.boolean().optional(),
    scope: z.enum(["global", "targeted"]).optional(),
    bindings: z
      .object({
        groupIds: z.array(z.string()).default([]),
        projectIds: z.array(z.string()).default([]),
        subAgentIds: z.array(z.string()).default([]),
      })
      .optional(),
    groupId: z.string().min(1).nullable().optional(),
    tags: z.array(z.string().max(40)).max(24).optional(),
    cliTargets: z.array(z.enum(["antigravity", "codex", "opencode"])).min(1).optional(),
  }),
  "skills.adoptExternal": z.object({
    skillId: z.string().min(1),
    dedupeDuplicates: z.boolean().optional(),
    cliTargets: z.array(z.enum(["antigravity", "codex", "opencode"])).min(1).optional(),
    groupId: z.string().min(1).nullable().optional(),
    tags: z.array(z.string().max(40)).max(24).optional(),
  }),
  "skills.sync": z
    .object({
      skillId: z.string().min(1).optional(),
    })
    .optional()
    .default({}),
  "skills.reload": z
    .object({
      skillId: z.string().min(1).optional(),
      forceRefresh: z.boolean().optional(),
    })
    .optional()
    .default({}),
  "skills.checkUpdates": z
    .object({
      skillId: z.string().min(1).optional(),
    })
    .optional()
    .default({}),
  "skills.upgrade": z.object({
    skillId: z.string().min(1),
  }),
  "skills.delete": z.object({
    skillId: z.string().min(1),
  }),
  "skills.watchLease": z.object({
    active: z.boolean(),
    leaseMs: z.number().int().min(5_000).max(3_600_000).optional(),
  }),
  "skills.group.list": z.object({}).optional().default({}),
  "skills.group.create": z.object({
    name: z.string().trim().min(1).max(60),
    color: z.string().trim().max(32).nullable().optional(),
  }),
  "skills.group.update": z.object({
    groupId: z.string().min(1),
    name: z.string().trim().min(1).max(60).optional(),
    color: z.string().trim().max(32).nullable().optional(),
    sortOrder: z.number().int().min(0).max(10_000).optional(),
  }),
  "skills.group.delete": z.object({
    groupId: z.string().min(1),
  }),
  "skills.tags.set": z.object({
    skillId: z.string().min(1),
    tags: z.array(z.string().max(40)).max(24),
  }),

  // ---- Remote Control, Relay & Cross-Machine Peers (REMOTE) ----
  "remote.getConfig": z.object({}).optional().default({}),
  "remote.updateConfig": z.object({
    hostName: z.string().trim().min(1).max(80).optional(),
    lanEnabled: z.boolean().optional(),
    lanPort: z.number().int().min(1024).max(65535).optional(),
    relayEnabled: z.boolean().optional(),
    relayUrl: z.string().max(500).optional(),
    relayUrls: z.array(z.string().max(500)).max(20).optional(),
    preferredRelayUrl: z.string().max(500).nullable().optional(),
    relaySecret: z.string().max(256).optional(),
  }),
  "remote.createPairing": z
    .object({
      ttlMs: z.number().int().min(5_000).max(3_600_000).optional(),
      defaultRole: z.enum(["remote_admin", "remote_operator", "remote_viewer"]).optional(),
    })
    .optional()
    .default({}),
  "remote.exchangePairing": z.object({
    pairingCode: z.string().trim().min(4).max(16),
    deviceName: z.string().trim().min(1).max(80).default("Remote Device"),
    deviceType: z.enum(["mobile", "desktop"]).default("mobile"),
    clientId: z.string().trim().min(1).max(128).optional(),
  }),
  "remote.listDevices": z
    .object({
      includeRevoked: z.boolean().optional(),
    })
    .optional()
    .default({}),
  "remote.revokeDevice": z.object({
    deviceId: z.string().min(1),
  }),
  "remote.setDeviceRole": z.object({
    deviceId: z.string().min(1),
    role: z.enum(["remote_admin", "remote_operator", "remote_viewer"]),
  }),
  "remote.listPeers": z.object({}).optional().default({}),
  "remote.addPeer": z.object({
    hostId: z.string().trim().min(1).optional(),
    hostName: z.string().trim().min(1).max(80).optional(),
    customName: z.string().trim().min(1).max(80).optional(),
    connectionMode: z.enum(["auto", "lan", "relay"]).optional(),
    lanUrl: z.string().trim().optional().nullable(),
    relayUrl: z.string().trim().optional().nullable(),
    deviceToken: z.string().trim().min(1).optional(),
    pairingCode: z.string().trim().min(4).max(16).optional(),
    autoConnect: z.boolean().optional(),
    displayPrefs: z
      .object({
        onlyMainChat: z.boolean().optional(),
        mergeBriefing: z.boolean().optional(),
        displayTarget: z.enum(["right", "center"]).optional(),
      })
      .optional(),
  }),
  "remote.renamePeer": z.object({
    peerId: z.string().min(1),
    customName: z.string().trim().max(80).nullable(),
  }),
  "remote.updatePeerPrefs": z.object({
    peerId: z.string().min(1),
    onlyMainChat: z.boolean().optional(),
    mergeBriefing: z.boolean().optional(),
    displayTarget: z.enum(["right", "center"]).optional(),
    displayPrefs: z
      .object({
        onlyMainChat: z.boolean().optional(),
        mergeBriefing: z.boolean().optional(),
        displayTarget: z.enum(["right", "center"]).optional(),
      })
      .optional(),
  }),
  "remote.removePeer": z.object({
    peerId: z.string().min(1),
  }),
  "remote.sendToPeer": z.object({
    peerId: z.string().min(1),
    text: z.string().min(1),
    channel: z.enum(["anna", "project", "sub_agent"]).default("anna"),
    projectId: z.string().min(1).optional(),
    subAgentId: z.string().min(1).optional(),
    deliveryMode: ChatDeliveryModeSchema.optional(),
  }),
  "remote.getPeerSnapshot": z.object({
    peerId: z.string().min(1),
    refresh: z.boolean().optional(),
  }),
  "remote.pingPeer": z.object({
    peerId: z.string().min(1),
  }),
  "remote.getPeerOverview": z.object({
    peerId: z.string().min(1),
    refresh: z.boolean().optional(),
  }),
  "remote.sendPrompt": z.object({
    peerId: z.string().min(1),
    prompt: z.string().trim().min(1),
    projectId: z.string().min(1).optional(),
    subAgentId: z.string().min(1).optional(),
    channel: z.enum(["anna", "project", "sub_agent"]).optional(),
    deliveryMode: ChatDeliveryModeSchema.optional(),
  }),
  "remote.proxyCommand": z.object({
    peerId: z.string().min(1),
    method: z.string().trim().min(1),
    params: z.record(z.string(), z.unknown()).optional(),
  }),
  "remote.getPeerMainChat": z.object({
    peerId: z.string().min(1),
    limit: z.number().int().min(1).max(200).optional(),
    beforeSeqId: z.number().int().positive().optional(),
    refresh: z.boolean().optional(),
  }),
  "remote.getPeerBriefing": z
    .object({
      peerId: z.string().min(1).optional(),
      refresh: z.boolean().optional(),
      timeoutMs: z.number().int().min(200).max(5000).optional(),
      includeAllPeers: z.boolean().optional(),
    })
    .optional()
    .default({}),

  "fastsh.getStatus": z
    .object({
      forceRefresh: z.boolean().optional(),
      checkUpdate: z.boolean().optional(),
    })
    .optional()
    .default({}),
  "fastsh.setConfig": z.object({
    enabled: z.boolean().optional(),
    binaryPath: z.string().nullable().optional(),
    preset: z.enum(["standard", "large-output", "unlimited", "custom"]).optional(),
    fenceToWorktree: z.boolean().optional(),
    maxOutputBytes: z.number().int().min(0).optional(),
    disableCache: z.boolean().optional(),
    noBuiltin: z.string().optional(),
    fallbackEncoding: z.string().optional(),
    extraArgs: z.array(z.string()).optional(),
    resetDefaults: z.boolean().optional(),
  }),
  "fastsh.install": z
    .object({
      autoEnable: z.boolean().optional(),
    })
    .optional()
    .default({}),
  "fastsh.update": z
    .object({
      autoEnable: z.boolean().optional(),
    })
    .optional()
    .default({}),
  "fastsh.uninstall": z.object({}).optional().default({}),
  "fastsh.doctor": z.object({}).optional().default({}),
  "fastsh.reloadIdleWorkers": z.object({}).optional().default({}),

  // ---- tools.cargo.* (huacnlee/cargo managed Rust build cache) ----
  "tools.cargo.getStatus": z
    .object({
      forceRefresh: z.boolean().optional(),
      checkUpdate: z.boolean().optional(),
    })
    .optional()
    .default({}),
  "tools.cargo.install": z
    .object({
      autoEnable: z.boolean().optional(),
    })
    .optional()
    .default({}),
  "tools.cargo.update": z
    .object({
      autoEnable: z.boolean().optional(),
    })
    .optional()
    .default({}),
  "tools.cargo.uninstall": z.object({}).optional().default({}),
  "tools.cargo.setEnabled": z.object({
    enabled: z.boolean(),
  }),
  "tools.cargo.setConfig": z.object({
    enabled: z.boolean().optional(),
    cargoHomeDir: z.string().max(1024).nullable().optional(),
  }),

  // ---- tools.* custom declarative CLI tool registry (~/.anna/tools/*.json) ----
  "tools.listCustom": z
    .object({
      refreshDetect: z.boolean().optional(),
    })
    .optional()
    .default({}),
  "tools.upsertCustom": z.union([
    z.object({
      manifest: CustomToolManifestSchema,
      runApply: z.boolean().optional(),
      detect: z.boolean().optional(),
    }),
    CustomToolManifestSchema.extend({
      runApply: z.boolean().optional(),
      detect: z.boolean().optional(),
    }),
  ]),
  "tools.deleteCustom": z.object({
    id: CustomToolIdSchema,
  }),
  "tools.detectCustom": z
    .object({
      id: CustomToolIdSchema.optional(),
    })
    .optional()
    .default({}),

  // ---- External MCP Server Registry & Agent Targeting ----
  "mcp.list": z
    .object({
      scope: z.enum(["all", "global", "targeted"]).optional(),
      enabled: z.boolean().optional(),
      groupId: z.string().min(1).optional(),
      projectId: z.string().min(1).optional(),
      subAgentId: z.string().min(1).optional(),
    })
    .optional()
    .default({}),
  "mcp.create": z.object({
    name: z.string().trim().min(1).max(80),
    description: z.string().max(500).optional().default(""),
    enabled: z.boolean().optional().default(true),
    transport: z.enum(["stdio", "http", "sse"]),
    command: z.string().trim().min(1).nullable().optional(),
    args: z.array(z.string()).optional().default([]),
    env: z.record(z.string(), z.string()).optional().default({}),
    url: z.string().trim().min(1).nullable().optional(),
    headers: z.record(z.string(), z.string()).optional().default({}),
    scope: z.enum(["global", "targeted"]).optional().default("global"),
    bindings: z
      .object({
        groupIds: z.array(z.string().trim().min(1)).optional().default([]),
        projectIds: z.array(z.string().trim().min(1)).optional().default([]),
        subAgentIds: z.array(z.string().trim().min(1)).optional().default([]),
      })
      .optional(),
    groupIds: z.array(z.string().trim().min(1)).optional(),
    projectIds: z.array(z.string().trim().min(1)).optional(),
    subAgentIds: z.array(z.string().trim().min(1)).optional(),
  }),
  "mcp.update": z
    .object({
      id: z.string().min(1).optional(),
      serverId: z.string().min(1).optional(),
      name: z.string().trim().min(1).max(80).optional(),
      description: z.string().max(500).optional(),
      enabled: z.boolean().optional(),
      transport: z.enum(["stdio", "http", "sse"]).optional(),
      command: z.string().trim().min(1).nullable().optional(),
      args: z.array(z.string()).optional(),
      env: z.record(z.string(), z.string()).optional(),
      url: z.string().trim().min(1).nullable().optional(),
      headers: z.record(z.string(), z.string()).optional(),
      scope: z.enum(["global", "targeted"]).optional(),
      bindings: z
        .object({
          groupIds: z.array(z.string().trim().min(1)).optional(),
          projectIds: z.array(z.string().trim().min(1)).optional(),
          subAgentIds: z.array(z.string().trim().min(1)).optional(),
        })
        .optional(),
      groupIds: z.array(z.string().trim().min(1)).optional(),
      projectIds: z.array(z.string().trim().min(1)).optional(),
      subAgentIds: z.array(z.string().trim().min(1)).optional(),
    })
    .refine((v) => Boolean(v.id || v.serverId), { message: "id or serverId is required" }),
  "mcp.delete": z
    .object({
      id: z.string().min(1).optional(),
      serverId: z.string().min(1).optional(),
    })
    .refine((v) => Boolean(v.id || v.serverId), { message: "id or serverId is required" }),
  "mcp.toggle": z
    .object({
      id: z.string().min(1).optional(),
      serverId: z.string().min(1).optional(),
      enabled: z.boolean(),
    })
    .refine((v) => Boolean(v.id || v.serverId), { message: "id or serverId is required" }),
  "mcp.validateJson": z.object({
    json: z.string().min(1),
  }),
  "mcp.importJson": z.object({
    json: z.string().min(1),
    scope: z.enum(["global", "targeted"]).optional().default("global"),
    bindings: z
      .object({
        groupIds: z.array(z.string().trim().min(1)).optional().default([]),
        projectIds: z.array(z.string().trim().min(1)).optional().default([]),
        subAgentIds: z.array(z.string().trim().min(1)).optional().default([]),
      })
      .optional(),
    overwriteExisting: z.boolean().optional().default(false),
  }),

  // ---- Wave 1 O-P0-3: anna.yaml, *.localhost Subdomain Proxy & Port Attribution ----
  "project.getAnnaYaml": z.object({
    projectId: z.string().min(1),
  }),
  "project.approveAnnaYaml": z.object({
    projectId: z.string().min(1),
    sha256: z.string().min(1).optional(),
    revoke: z.boolean().optional().default(false),
  }),
  "proxy.listRoutes": z
    .object({
      projectId: z.string().min(1).optional(),
      subAgentId: z.string().min(1).optional(),
    })
    .optional()
    .default({}),
  "proxy.registerRoute": z.object({
    subdomain: z.string().trim().min(1).max(120),
    targetPort: z.number().int().min(1).max(65535),
    projectId: z.string().min(1).optional(),
    subAgentId: z.string().min(1).optional(),
    serviceName: z.string().trim().min(1).max(80).optional(),
  }),
  "proxy.unregisterRoute": z.object({
    subdomain: z.string().trim().min(1).max(120),
  }),
  "ports.list": z
    .object({
      projectId: z.string().min(1).optional(),
      subAgentId: z.string().min(1).optional(),
      onlyAnnaOwned: z.boolean().optional().default(false),
    })
    .optional()
    .default({ onlyAnnaOwned: false }),
  "ports.kill": z
    .object({
      port: z.number().int().min(1).max(65535).optional(),
      pid: z.number().int().positive().optional(),
      expectedPid: z.number().int().positive().optional(),
      forceExternal: z.boolean().optional().default(false),
    })
    .refine((v) => v.port !== undefined || v.pid !== undefined, {
      message: "Either port or pid must be provided",
    }),

  // ---- Wave 1 N-P0-3: Operation-Level RBAC Introspection ----
  "rbac.getMatrix": z.object({}).optional().default({}),

  // ---- Wave 2 N-P0-1: AgentProfile, Bot ToolPolicy & ProjectTeamTemplate ----
  "profile.list": z
    .object({
      includeBuiltin: z.boolean().optional().default(true),
    })
    .optional()
    .default({ includeBuiltin: true }),
  "profile.get": z.object({
    profileId: z.string().min(1),
  }),
  "profile.upsert": AgentProfileInputSchema,
  "profile.delete": z.object({
    profileId: z.string().min(1),
  }),
  "profile.listScopedMemory": z.object({
    profileId: z.string().min(1),
    projectId: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(100).optional().default(30),
  }),
  "profile.writeScopedMemory": z.object({
    profileId: z.string().min(1),
    projectId: z.string().min(1).optional(),
    content: z.string().trim().min(1).max(2000),
  }),
  "team.list": z
    .object({
      projectId: z.string().min(1).optional(),
    })
    .optional()
    .default({}),
  "team.upsert": ProjectTeamTemplateInputSchema,
  "team.delete": z.object({
    teamId: z.string().min(1),
  }),
  "team.applyToProject": z.object({
    teamId: z.string().min(1),
    projectId: z.string().min(1),
    autoStart: z.boolean().optional().default(false),
  }),
  "project.addTeamMember": z.object({
    projectId: z.string().min(1),
    roleId: z.string().trim().min(1).max(80),
    spawnStandbySlot: z.boolean().optional().default(false),
  }),
  "project.removeTeamMember": z.object({
    projectId: z.string().min(1),
    roleId: z.string().trim().min(1).max(80),
  }),
  "subagent.setProfile": z.object({
    subAgentId: z.string().min(1),
    profileId: z.string().min(1).nullable(),
  }),

  // ---- Wave 2 N-P0-2 & N-P0-3: Durable Collaboration Bus & Cross-Host Federation ----
  "bus.createRun": z.object({
    projectId: z.string().min(1),
    title: z.string().trim().min(1).max(160),
    mode: z.enum(["supervised", "handoff"]).optional().default("supervised"),
    maxNestingDepth: z.number().int().min(1).max(4).optional().default(1),
  }),
  "bus.listRuns": z
    .object({
      projectId: z.string().min(1).optional(),
      status: z.enum(["active", "completed", "failed", "cancelled"]).optional(),
    })
    .optional()
    .default({}),
  "bus.claimGeneration": z.object({
    runId: z.string().min(1),
  }),
  "bus.dispatch": z.object({
    runId: z.string().min(1),
    taskTitle: z.string().trim().min(1).max(160),
    promptMd: z.string().min(1).max(60_000),
    parentDispatchId: z.string().min(1).optional(),
    originSlotId: z.string().min(1).optional(),
    targetSubAgentId: z.string().min(1).optional(),
    profileId: z.string().min(1).optional(),
    targetHostId: z.string().min(1).optional(),
    dependsOnDispatchIds: z.array(z.string().min(1)).max(16).optional().default([]),
  }),
  "bus.listDispatches": z.object({
    runId: z.string().min(1),
  }),
  "bus.completeDispatch": z.object({
    dispatchId: z.string().min(1),
    summary: z.string().max(4000).optional(),
    changedFiles: z.array(z.string()).max(200).optional(),
    verifyPassed: z.boolean().nullable().optional(),
    artifacts: z.array(z.string()).max(50).optional(),
    expectedConsumerGeneration: z.number().int().positive().optional(),
    residualResources: z
      .array(
        z.object({
          kind: z.enum(["worktree", "port", "process", "temp_file", "other"]),
          ref: z.string().min(1),
          note: z.string().optional(),
        }),
      )
      .max(32)
      .optional()
      .default([]),
  }),
  "bus.failDispatch": z.object({
    dispatchId: z.string().min(1),
    errorMessage: z.string().min(1).max(2000),
    expectedConsumerGeneration: z.number().int().positive().optional(),
  }),
  "bus.checkDeliveries": z
    .object({
      runId: z.string().min(1).optional(),
      recipientSlotId: z.string().min(1).optional(),
      includeAcked: z.boolean().optional().default(false),
      limit: z.number().int().min(1).max(100).optional().default(50),
    })
    .optional()
    .default({ includeAcked: false, limit: 50 }),
  "bus.ackDelivery": z.object({
    deliveryId: z.string().min(1),
    consumerGeneration: z.number().int().positive(),
    ackedBy: z.string().min(1).optional().default("anna:global"),
  }),
  "bus.drainIdleEdge": z.object({
    recipientSlotId: z.string().min(1).optional().default("anna:global"),
    isRecipientIdle: z.boolean(),
  }),
  "bus.askQuestion": z.object({
    runId: z.string().min(1),
    dispatchId: z.string().min(1),
    subAgentId: z.string().min(1).optional(),
    questionMd: z.string().min(1).max(8000),
    options: z.array(z.string().min(1).max(200)).max(8).optional().default([]),
  }),
  "bus.answerQuestion": z.object({
    questionIdOrMessageId: z.string().min(1),
    answerText: z.string().min(1).max(8000),
    answeredBy: z.string().min(1).optional().default("user"),
  }),
  "bus.resumeQuestion": z.object({
    messageId: z.string().min(1),
  }),
  "bus.federationReceive": z.object({
    logicalAddress: z.string().min(1),
    sourceHostId: z.string().min(1),
    projectId: z.string().min(1),
    runId: z.string().min(1),
    dispatchId: z.string().min(1),
    taskTitle: z.string().min(1),
    promptMd: z.string().min(1),
    profileId: z.string().min(1).optional(),
    hopCount: z.number().int().min(0).max(8).optional().default(0),
  }),
  "bus.federationSyncAck": z.object({
    logicalAddress: z.string().min(1),
    seq: z.number().int().positive(),
    remoteStatus: z.string().min(1),
    remoteSubAgentId: z.string().min(1).optional(),
    summary: z.string().max(4000).optional(),
    errorMessage: z.string().max(2000).optional(),
  }),
  "bus.listFederations": z
    .object({
      runId: z.string().min(1).optional(),
    })
    .optional()
    .default({}),

  // ---- Wave 2 O-P1-1: Multi-Client Presence Routing & Offline Push ----
  "client.presence": z.object({
    appVisible: z.boolean(),
    focusedScope: z.string().max(160).nullable().optional(),
    deviceType: z.enum(["desktop", "mobile", "web"]).optional().default("desktop"),
    lastActivityAtMs: z.number().finite().optional(),
  }),
  "client.registerPushToken": z.object({
    deviceId: z.string().min(1).max(120),
    platform: z.enum(["webpush", "fcm", "apns"]),
    endpointOrToken: z.string().min(8).max(4096),
  }),
  "client.unregisterPushToken": z.object({
    endpointOrToken: z.string().min(1).max(4096),
  }),
  "client.presenceStatus": z.object({}).optional().default({}),

  // ---- Wave 3 N-P1-1: Lightweight Git Forge & Command Cron Confirmation Lock ----
  "schedule.confirmCommand": z.object({
    scheduleId: z.string().min(1),
  }),
  "forge.createPr": z.object({
    projectId: z.string().min(1),
    subAgentId: z.string().min(1).optional(),
    title: z.string().trim().min(1).max(200),
    body: z.string().max(32_000).optional().default(""),
    baseBranch: z.string().trim().min(1).max(120).optional(),
    headBranch: z.string().trim().min(1).max(120).optional(),
    draft: z.boolean().optional().default(false),
  }),
  "forge.getCiStatus": z.object({
    projectId: z.string().min(1),
    prNumber: z.number().int().positive().optional(),
    branch: z.string().trim().min(1).max(120).optional(),
  }),
  "forge.checkoutPr": z.object({
    projectId: z.string().min(1),
    prNumber: z.number().int().positive(),
    profileId: z.string().min(1).optional(),
  }),
  "forge.safeArchiveMergedPr": z.object({
    projectId: z.string().min(1),
    subAgentId: z.string().min(1),
    prNumber: z.number().int().positive(),
    prUrl: z.string().optional(),
  }),

  // ---- Wave 3 N-P1-2: Live version-matched skill guide for Headless anna CLI ----
  "skill.getGuide": z.object({
    slug: z.string().trim().min(1).max(80),
    stub: z.boolean().optional().default(false),
  }),

  // ---- Wave 3 O-P1-2 / O-P1-3: CLI Session Import, Endpoint Probe, Terminal Hooks, Precheck & Diagnostics ----
  "cli.scanExternalSessions": z
    .object({
      cliDriver: CliDriverIdSchema.optional(),
      limit: z.number().int().min(1).max(100).optional().default(30),
    })
    .optional()
    .default({ limit: 30 }),
  "cli.importExternalSession": z.object({
    projectId: z.string().min(1),
    cliDriver: CliDriverIdSchema,
    externalSid: z.string().trim().min(1).max(200),
    title: z.string().trim().min(1).max(160).optional(),
    code: z.string().trim().min(1).max(60).optional(),
  }),
  "cli.probeEndpoint": z.object({
    baseUrl: z.string().url(),
    apiKey: z.string().optional(),
    model: z.string().trim().min(1).max(160),
    timeoutMs: z.number().int().min(1000).max(30_000).optional().default(10_000),
  }),
  "terminal.reportHookState": z.object({
    terminalId: z.string().trim().min(1).max(120),
    state: z.enum(["idle", "running", "needs_input"]),
    label: z.string().max(120).nullable().optional(),
    subAgentId: z.string().min(1).nullable().optional(),
    projectId: z.string().min(1).nullable().optional(),
  }),
  "terminal.listHookStates": z.object({}).optional().default({}),
  "deliverable.precheck": z.object({
    path: z.string().min(1),
    purpose: z.enum(["deliverable", "verification"]).optional().default("deliverable"),
    baseDir: z.string().optional(),
  }),
  "diagnostics.exportBundle": z
    .object({
      includeRecentLogs: z.boolean().optional().default(true),
    })
    .optional()
    .default({ includeRecentLogs: true }),
  "diagnostics.eventLoopLag": z.object({}).optional().default({}),

  // ---- Wave 3 N-P1-3: Plugin Protocol 2.0 (consentFingerprint, Closed Event Bus, @plugin Tools) ----
  "plugin.v2.register": z.object({
    canonicalId: z.string().trim().min(3).max(120),
    version: z.string().trim().min(1).max(40),
    permissions: z.array(z.string().min(1)).max(32).default([]),
    subscribedEvents: z.array(z.string().min(1)).max(16).default([]),
    tools: z
      .array(
        z.object({
          name: z.string().trim().min(1).max(80),
          description: z.string().max(400),
          readOnly: z.boolean().optional().default(true),
          inputSchema: z.record(z.string(), z.unknown()).optional(),
        }),
      )
      .max(32)
      .default([]),
  }),
  "plugin.v2.approveConsent": z.object({
    canonicalId: z.string().trim().min(3).max(120),
    fingerprint: z.string().trim().min(8).max(120),
  }),
  "plugin.v2.listTools": z.object({}).optional().default({}),
  "plugin.v2.invokeTool": z.object({
    canonicalId: z.string().trim().min(3).max(120),
    toolName: z.string().trim().min(1).max(80),
    args: z.record(z.string(), z.unknown()).optional().default({}),
  }),
  "plugin.v2.listEvents": z.object({
    canonicalId: z.string().trim().min(3).max(120),
    limit: z.number().int().min(1).max(100).optional().default(30),
  }),

  // ---- Ephemeral `/side` floating drawer pure-chat (independent of main chat_queue & plugin sidechat) ----
  "sideThread.list": z
    .object({
      parentConversationKey: z
        .string()
        .trim()
        .min(1)
        .max(SIDE_THREAD_LIMITS.maxConversationKeyChars)
        .optional(),
    })
    .optional()
    .default({}),
  "sideThread.create": z.object({
    parentConversationKey: z
      .string()
      .trim()
      .min(1)
      .max(SIDE_THREAD_LIMITS.maxConversationKeyChars),
    title: z.string().trim().min(1).max(SIDE_THREAD_LIMITS.maxTitleChars).optional(),
    cliDriver: CliDriverIdSchema.optional(),
    modelId: z.string().trim().min(1).max(160).optional(),
  }),
  "sideThread.send": z.object({
    threadId: z.string().trim().min(1).max(120),
    text: z.string().trim().min(1).max(SIDE_THREAD_LIMITS.maxPromptChars),
    quoteText: z.string().max(SIDE_THREAD_LIMITS.maxQuoteChars).optional(),
    includeParentContext: z.boolean().optional().default(false),
    parentContextLimit: z
      .number()
      .int()
      .min(1)
      .max(SIDE_THREAD_LIMITS.maxParentContextMessages)
      .optional(),
  }),
  "sideThread.cancel": z.object({
    threadId: z.string().trim().min(1).max(120),
  }),
  "sideThread.close": z.object({
    threadId: z.string().trim().min(1).max(120),
  }),

  // ---- Web / `nsh` Independent Visual Pin Annotator (`visualReview.*`) ----
  "visualReview.open": z
    .object({
      targetUrl: z.string().trim().min(1).max(VISUAL_REVIEW_LIMITS.maxTargetChars).optional(),
      targetDir: z.string().trim().min(1).max(VISUAL_REVIEW_LIMITS.maxTargetChars).optional(),
      targetNshDir: z.string().trim().min(1).max(VISUAL_REVIEW_LIMITS.maxTargetChars).optional(),
      nshEntry: z.string().trim().min(1).max(240).optional(),
      nshMode: z.enum(["native", "web"]).optional(),
      browserMode: z.enum(["default", "app"]).optional(),
      conversationKey: z
        .string()
        .trim()
        .min(1)
        .max(VISUAL_REVIEW_LIMITS.maxConversationKeyChars)
        .optional()
        .default("anna:global"),
      projectId: z.string().trim().min(1).max(120).optional(),
      projectName: z.string().trim().min(1).max(120).optional(),
      subAgentId: z.string().trim().min(1).max(120).optional(),
      taskCardId: z.string().trim().min(1).max(120).optional(),
      taskCardCode: z.string().trim().min(1).max(40).optional(),
      taskCardTitle: z.string().trim().min(1).max(160).optional(),
      title: z.string().trim().min(1).max(VISUAL_REVIEW_LIMITS.maxTitleChars).optional(),
      openWindow: z.boolean().optional(),
      openBrowserApp: z.boolean().optional(),
      autoSendToConversation: z.boolean().optional().default(false),
    })
    .refine(
      (v) =>
        [Boolean(v.targetUrl), Boolean(v.targetDir), Boolean(v.targetNshDir)].filter(Boolean)
          .length === 1,
      {
        message: "Specify exactly one of targetUrl, targetDir, or targetNshDir",
      },
    ),
  "visualReview.list": z
    .object({
      conversationKey: z
        .string()
        .trim()
        .min(1)
        .max(VISUAL_REVIEW_LIMITS.maxConversationKeyChars)
        .optional(),
      projectId: z.string().trim().min(1).max(120).optional(),
      taskCardId: z.string().trim().min(1).max(120).optional(),
      includeClosed: z.boolean().optional().default(false),
    })
    .optional()
    .default({ includeClosed: false }),
  "visualReview.discoverTargets": z.object({
    projectId: z.string().trim().min(1).max(200),
  }),
  "visualReview.submit": z.object({
    sessionId: z.string().trim().min(1).max(120),
    pins: z
      .array(VisualPinCommentSchema)
      .min(1)
      .max(VISUAL_REVIEW_LIMITS.maxPinsPerSubmission)
      .optional(),
    note: z.string().max(VISUAL_REVIEW_LIMITS.maxNoteChars).optional(),
    pageUrl: z.string().trim().max(VISUAL_REVIEW_LIMITS.maxPageUrlChars).optional(),
    autoSend: z.boolean().optional(),
    deliveryMode: z.enum(["queue", "steer"]).optional(),
  }),
  "visualReview.close": z.object({
    sessionId: z.string().trim().min(1).max(120),
  }),
} as const;

export type RpcMethodName = keyof typeof RpcParamSchemas;

export type RpcParamsMap = {
  [K in RpcMethodName]: z.infer<(typeof RpcParamSchemas)[K]>;
};

export type RpcInputParamsMap = {
  [K in RpcMethodName]: z.input<(typeof RpcParamSchemas)[K]>;
};

// ============================================================================
// Strongly Typed Result Definitions for all 48 RPC Methods
// ============================================================================

export interface SystemHelloResult {
  daemonVersion: string;
  pid: number;
  port: number;
  /** Random id of this daemon boot. A restarted daemon always answers with a full snapshot. */
  instanceId: string;
  /** Host OS platform reported by `annad` (`os.platform()`, e.g. `"win32"`, `"darwin"`, `"linux"`). */
  osPlatform?: string;
  /** Host OS kernel release reported by `annad` (`os.release()`, e.g. `"10.0.26100"` on Windows 11). */
  osRelease?: string;
  /** Host CPU architecture reported by `annad` (`os.arch()`, e.g. `"x64"`, `"arm64"`). */
  osArch?: string;
  currentSeqId: number;
  syncMode: "full_snapshot" | "delta_replay";
  snapshot?: WorkspaceSnapshotDTO;
  missedEvents?: AnnaServerEvent[];
  /** In-flight streaming turn text snapshots (also supplied on `delta_replay` since `chat.delta` is transient). */
  activeStreams?: ActiveStreamSnapshotDTO[];
}

export interface DaemonWorkerBriefDTO {
  id: string;
  code: string;
  projectId: string;
  projectName: string;
  taskTitle: string;
  cliDriver: CliDriverId;
  interruptedAt?: number | null;
}

export interface SystemStatusResult {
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
  runningWorkers?: DaemonWorkerBriefDTO[];
  interruptedWorkersCount?: number;
  interruptedWorkers?: DaemonWorkerBriefDTO[];
}

export interface SystemHotRestartResult {
  status: "restarting" | "confirmation_required";
  previousPid: number;
  port: number;
  runningWorkersCount: number;
  runningWorkers: DaemonWorkerBriefDTO[];
  interruptedWorkersCount: number;
  interruptedWorkerIds: string[];
}

export interface SystemShutdownAllResult {
  ok: boolean;
  status: "shutting_down" | "confirmation_required";
  stoppedCliCount: number;
  settledWorkerIds: string[];
  runningWorkersCount: number;
  runningWorkers: DaemonWorkerBriefDTO[];
}

export interface SystemResumeInterruptedWorkersResult {
  resumedCount: number;
  resumedWorkerIds: string[];
  subAgents: SubAgentDTO[];
}

export interface RpcResultMap {
  "system.hello": SystemHelloResult;
  "system.status": SystemStatusResult;
  "system.hotRestart": SystemHotRestartResult;
  "system.shutdownAll": SystemShutdownAllResult;
  "system.resumeInterruptedWorkers": SystemResumeInterruptedWorkersResult;
  "system.toggleBreaker": { breakerActive: boolean; pausedAgentIds: string[] };
  "system.setTheme": { theme: ThemeMode };
  "system.updateStatus": SystemUpdateStatusDTO;
  "system.triggerUpdate": {
    started: boolean;
    queuedUntilIdle?: boolean;
    activeTurnCount?: number;
    upgradeMode?: PortableUpgradeMode;
    scriptPath?: string;
    prebuiltDir?: string;
    reason?: string;
  };
  "system.cancelQueuedUpdate": {
    cancelled: boolean;
    queuedUntilIdle: boolean;
  };

  "cli.list": {
    defaultCli: CliDriverId;
    annaCli: CliDriverId;
    drivers: CliSupplyItemDTO[];
  };
  "cli.probe": {
    defaultCli: CliDriverId;
    annaCli: CliDriverId;
    drivers: CliSupplyItemDTO[];
  };
  "cli.usage": {
    antigravityUsageQuotaEnabled: boolean;
    usage: Partial<Record<CliDriverId, CliUsageResultDTO>>;
  };
  "cli.checkUpdates": {
    updates: CliUpdateInfoDTO[];
  };
  "cli.update": {
    update: CliUpdateInfoDTO;
    queuedUntilIdle: boolean;
  };
  "cli.install": {
    progress: CliInstallProgressDTO;
    driver: CliSupplyItemDTO | null;
    drivers: CliSupplyItemDTO[];
  };
  "provider.installCli": {
    progress: CliInstallProgressDTO;
    driver: CliSupplyItemDTO | null;
    drivers: CliSupplyItemDTO[];
  };
  "cli.setDefault": {
    updated: true;
    scope: "global_default" | "anna" | "project" | "provider";
    cli: CliDriverId;
  };

  "project.list": { projects: ProjectSummaryDTO[] };
  "project.get": { project: ProjectDetailDTO };
  "project.create": { project: ProjectDetailDTO };
  "project.update": { project: ProjectDetailDTO };
  "project.reorder": { projects: ProjectSummaryDTO[] };
  "project.archive": { archived: true };
  "project.restore": { restored: true; project: ProjectDetailDTO };
  "project.delete": { deleted: true; projectId: string };

  /**
   * Idle target → runs now: `message` + `turnId` set, `queued` null.
   * Busy target → `message`/`turnId` null and `queued` holds the queue item (mode queue or steer).
   */
  "chat.send": {
    message: MessageDTO | null;
    turnId: string | null;
    queued: ChatQueueItemDTO | null;
    /** True when a steer request was safely downgraded to priority queue without aborting the active turn. */
    deferredToQueue?: boolean;
    /** Structured reason when `deferredToQueue` is true (`replying` | `settling` | `driver_no_mid_turn_steer`). */
    deferReason?: ChatQueueDeferReason;
  };
  "chat.newSession": {
    channel: "anna" | "project";
    projectId: string | null;
    archivedSubAgentIds: string[];
    archivedAt: number | null;
  };
  "chat.resetSession": {
    channel: "anna" | "project";
    projectId: string | null;
    archivedSubAgentIds: string[];
    archivedAt: number | null;
  };
  "chat.queue.list": { queues: Record<string, ChatQueueItemDTO[]> };
  "chat.queue.cancel": {
    conversationKey: string;
    items: ChatQueueItemDTO[];
    cancelled: boolean;
    /** Whether the conversation still has a live executing turn after cancelling this queued item. */
    hasLiveTurn?: boolean;
  };
  "chat.queue.promote": {
    conversationKey: string;
    items: ChatQueueItemDTO[];
    promoted: boolean;
    /** True when promoting safely moved the item to priority queue head without aborting the active turn. */
    deferredToQueue?: boolean;
    /** Structured reason when `deferredToQueue` is true (`replying` | `settling` | `driver_no_mid_turn_steer`). */
    deferReason?: ChatQueueDeferReason;
  };
  "chat.queue.update": { conversationKey: string; items: ChatQueueItemDTO[]; updated: boolean };
  "chat.history": { messages: MessageDTO[]; hasMore: boolean };
  "chat.abort": { aborted: boolean };
  "chat.switchCli": {
    channel: "anna" | "sub_agent";
    subAgentId: string | null;
    previousCli: CliDriverId;
    previousModelId: string | null;
    previousThinking: ThinkingLevel | null;
    previousWorkMode?: string | null;
    cli: CliDriverId;
    modelId: string | null;
    thinking: ThinkingLevel | null;
    workMode?: string | null;
    cliChanged: boolean;
    pendingHandoff: PendingCliHandoffDTO | null;
    dividerMessage: MessageDTO | null;
    settings?: AnnaSettingsDTO;
    subAgent?: SubAgentDTO;
    retriedTurnId?: string | null;
  };

  "subagent.list": { subAgents: SubAgentDTO[] };
  "subagent.spawn": { subAgent: SubAgentDTO };
  "subagent.rollbackDirect": { ok: true; restoredCount: number; removedNewCount: number };
  "subagent.fork": { subAgent: SubAgentDTO };
  "subagent.retry": { subAgent: SubAgentDTO };
  "subagent.discard": { discarded: true; subAgent: SubAgentDTO };
  "subagent.control": { subAgent: SubAgentDTO };

  "arena.list": { arenas: ArenaRunDTO[] };
  "arena.fanout": { arena: ArenaRunDTO; candidates: SubAgentDTO[] };
  "arena.compare": ArenaComparisonDTO;
  "arena.pickWinner": {
    arena: ArenaRunDTO;
    mergeResult: WorktreeMergeResultDTO;
    discardedAgentIds: string[];
  };
  "arena.cancel": { cancelled: true; discardedAgentIds: string[] };

  "decision.listPending": { cards: DecisionCardDTO[] };
  "decision.resolve": {
    status: "resolved" | "already_resolved";
    card: DecisionCardDTO;
    projectMemoryVersion: number;
  };

  "worktree.diff": WorktreeDiffResultDTO;
  "worktree.annotateLine": {
    annotation: DiffAnnotationDTO;
    dispatchedTurnId: string;
  };
  "worktree.merge": WorktreeMergeResultDTO;
  "worktree.openIde": { launched: true; command: string };
  "worktree.inspectFence": {
    violationsCount: number;
    details: Array<{ subAgentId: string; code: string; violations: string[] }>;
  };

  "terminal.attach": {
    attached: true;
    takeoverActive: boolean;
    structuredLogs: AgentLogItemDTO[];
  };
  "terminal.detach": { detached: true };
  "terminal.resize": { resized: true };
  "terminal.input": { ok: true };
  "terminal.takeover": { subAgent: SubAgentDTO };
  "terminal.release": {
    subAgent: SubAgentDTO;
    humanDiffSummary: string;
    newMemoryVersion: number;
  };

  "memory.getGlobal": {
    version: number;
    items: GlobalMemoryItemDTO[];
    recentProjectDecisions: ProjectMemoryItemDTO[];
  };
  "memory.addGlobal": { version: number; item: GlobalMemoryItemDTO };
  "memory.updateGlobal": { version: number; item: GlobalMemoryItemDTO };
  "memory.deleteGlobal": { version: number };
  "memory.searchGlobal": {
    query: string;
    total: number;
    items: GlobalMemorySearchHitDTO[];
  };
  "memory.getProject": ProjectMemoryPanelDTO;
  "memory.addProject": { version: number; item: ProjectMemoryItemDTO };
  "memory.updateProject": { version: number; item: ProjectMemoryItemDTO };
  "memory.deleteProject": { version: number };
  "memory.v2List": {
    nodes: MemoryNodeDTO[];
    total: number;
    l0Count: number;
    l0Max: number;
    v2Enabled: boolean;
  };
  "memory.v2Recall": {
    hits: MemoryRecallHitDTO[];
    query: string;
    total: number;
  };
  "memory.v2Store": {
    node: MemoryNodeDTO;
    demotedFromL0: boolean;
    supersededId?: string | null;
    l0Count: number;
    l0Max: number;
  };
  "memory.v2Update": {
    node: MemoryNodeDTO;
    demotedFromL0: boolean;
    moved: boolean;
    l0Count: number;
    l0Max: number;
  };
  "memory.v2Forget": {
    forgotten: boolean;
    uri?: string;
    id?: string;
    l0Count: number;
    l0Max: number;
  };
  "memory.v2Consolidate": MemoryConsolidateResultDTO & {
    l0Count: number;
    l0Max: number;
  };

  // Delta Results
  "worktree.listFiles": {
    subAgentId: string;
    path: string;
    entries: FsDirEntryDTO[];
  };
  "worktree.readFile": FsReadFileResultDTO;
  "fs.listDrives": { drives: FsDriveDTO[] };
  "fs.listDir": {
    path: string;
    parentPath: string | null;
    entries: FsDirEntryDTO[];
  };
  "fs.readFile": FsReadFileResultDTO;
  "fs.openPath": FsOpenPathResultDTO;
  "web.resolveLinkTitle": {
    url: string;
    title: string | null;
  };
  "clipboard.readImage": {
    found: boolean;
    path?: string;
    name?: string;
    mimeType?: "image/png";
    sizeBytes?: number;
    previewUrl?: string;
    reason?: string;
  };
  "attachment.upload":
    | { done: false; uploadId: string; receivedChunks: number; totalChunks: number }
    | { done: true; uploadId: string; attachment: ChatAttachmentDTO };
  "attachment.read": {
    name: string;
    mimeType: string;
    totalBytes: number;
    mtimeMs?: number;
    offset: number;
    bytesRead: number;
    eof: boolean;
    dataBase64: string;
  };
  "mobile.getVersion": MobileVersionInfoDTO;
  "mobile.readWebBundleChunk": MobileWebBundleChunkDTO;
  "scratchpad.list": { items: ScratchpadSummaryDTO[]; activeId: string | null };
  "scratchpad.get": {
    current: ScratchpadPushPayload | null;
    record: ScratchpadRecord | null;
    activeId: string | null;
  };
  "scratchpad.create": {
    record: ScratchpadRecord;
    items: ScratchpadSummaryDTO[];
    activeId: string;
  };
  "scratchpad.save": {
    record: ScratchpadRecord;
    items: ScratchpadSummaryDTO[];
    activeId: string;
  };
  "scratchpad.delete": {
    deleted: boolean;
    activeId: string | null;
    activeRecord: ScratchpadRecord | null;
    items: ScratchpadSummaryDTO[];
  };
  "scratchpad.push": { pushed: true; id: string; nodeCount: number; edgeCount: number; pushedAt: number };
  "scratchpad.clear": {
    cleared: true;
    clearedAt: number;
    activeId: string | null;
    items: ScratchpadSummaryDTO[];
  };
  "scratchpad.saveExport": { path: string; filename: string; bytes: number };

  "theme.list": ThemeCatalogSnapshotDTO;
  "theme.reload": ThemeCatalogSnapshotDTO;
  "theme.openDir": ThemeOpenDirResultDTO;
  "settings.get": { settings: AnnaSettingsDTO };
  "settings.update": { settings: AnnaSettingsDTO };
  "orchestration.listCooldowns": { cooldowns: ModelCooldownEntryDTO[] };
  "orchestration.clearCooldowns": { cleared: number; cooldowns: ModelCooldownEntryDTO[] };
  "roleProfile.list": { profiles: RoleProfileDTO[]; groups: RoleGroupDTO[] };
  "roleProfile.create": { profile: RoleProfileDTO; profiles: RoleProfileDTO[]; groups: RoleGroupDTO[] };
  "roleProfile.update": { profile: RoleProfileDTO; profiles: RoleProfileDTO[]; groups: RoleGroupDTO[] };
  "roleProfile.batchUpdateGroups": { profiles: RoleProfileDTO[]; groups: RoleGroupDTO[] };
  "roleProfile.delete": { deleted: true; id: string; profiles: RoleProfileDTO[]; groups: RoleGroupDTO[] };
  "roleGroup.list": { groups: RoleGroupDTO[] };
  "roleGroup.create": { group: RoleGroupDTO; groups: RoleGroupDTO[] };
  "roleGroup.update": { group: RoleGroupDTO; groups: RoleGroupDTO[] };
  "roleGroup.reorder": { groups: RoleGroupDTO[] };
  "roleGroup.delete": { deleted: true; id: string; groups: RoleGroupDTO[]; profiles: RoleProfileDTO[] };
  "global.updateAvatar": { avatarUrl: string | null };

  "botGroup.list": { groups: BotGroupDTO[] };
  "botGroup.create": { group: BotGroupDTO; groups: BotGroupDTO[] };
  "botGroup.rename": { group: BotGroupDTO; groups: BotGroupDTO[] };
  "botGroup.update": { group: BotGroupDTO; groups: BotGroupDTO[] };
  "botGroup.delete": { deleted: true; groups: BotGroupDTO[] };
  "bot.update": { updated: true };
  "bot.archive": { archived: true };
  "bot.restore": { restored: true; project: ProjectDetailDTO };
  "bot.delete": { deleted: true; projectId: string };
  "bot.stop": { stopped: true };
  "subagent.archive": { subAgent: SubAgentDTO };
  "subagent.archiveCompleted": {
    archivedIds: string[];
    archivedAt: number;
    subAgents: SubAgentDTO[];
  };
  "subagent.restore": { subAgent: SubAgentDTO };
  "subagent.stop": { subAgent: SubAgentDTO };
  "subagent.rename": { subAgent: SubAgentDTO };
  "subagent.setBypassOrchestrator": { subAgent: SubAgentDTO };
  "subagent.setAgentRole": { subAgent: SubAgentDTO };

  "hook.list": { hooks: HookRuleDTO[] };
  "hook.upsert": { hook: HookRuleDTO };
  "hook.delete": { deleted: true; hookId: string };
  "hook.toggle": { hook: HookRuleDTO };
  "hook.test": { hook: HookRuleDTO; status: "ok" | "error"; output: string };

  "schedule.list": { schedules: ScheduleTaskDTO[] };
  "schedule.upsert": { schedule: ScheduleTaskDTO };
  "schedule.delete": { deleted: true; scheduleId: string };
  "schedule.toggle": { schedule: ScheduleTaskDTO };
  "schedule.runNow": { schedule: ScheduleTaskDTO; run: ScheduleRunDTO; deleted?: boolean };
  "schedule.runs": { runs: ScheduleRunDTO[] };

  "cli.accountStatus": CliAccountStatusDTO;
  "cli.login": {
    driver: CliDriverId;
    started: boolean;
    account: CliAccountDTO;
    command: string;
    authUrl?: string;
    message: string;
  };
  "cli.logout": { driver: CliDriverId; loggedOut: true; message: string };
  "cli.switchAccount": {
    driver: CliDriverId;
    switched: boolean;
    loggedOutPrevious: boolean;
    account: CliAccountDTO;
    command: string;
    authUrl?: string;
    message: string;
  };
  "cli.addAccount": {
    account: CliAccountDTO;
    accounts: CliAccountDTO[];
  };
  "cli.account.status": CliAccountStatusDTO;
  "cli.account.login": {
    driver: CliDriverId;
    started: boolean;
    account: CliAccountDTO;
    command: string;
    authUrl?: string;
    message: string;
  };
  "cli.account.logout": { driver: CliDriverId; loggedOut: true; message: string };
  "cli.account.switch": {
    driver: CliDriverId;
    switched: boolean;
    loggedOutPrevious: boolean;
    account: CliAccountDTO;
    command: string;
    authUrl?: string;
    message: string;
  };
  "cli.account.add": {
    account: CliAccountDTO;
    accounts: CliAccountDTO[];
  };

  /**
   * Newest first. `turns`: the persisted turn summaries (model, usage, cache hit %, duration) of the
   * turns the returned items reference, keyed by turnId (turns no longer stored are absent).
   */
  "audit.list": {
    /** `{ scope, item }` rows (empty when `view: "compact"` — rows then live in `compact`). */
    items: AuditTraceEntryDTO[];
    hasMore: boolean;
    turns?: Record<string, AgentTurnSummaryDTO>;
    /** Applied row projection (absent on daemons predating slim lists = `"full"`). */
    view?: AuditListView;
    /** Columnar rows for `view: "compact"` (decode with `decodeAuditListCompact`). */
    compact?: AuditListCompactDTO;
  };
  /** `entry` is null when the step is unknown or already trimmed by retention. */
  "audit.getDetail": { entry: AuditTraceEntryDTO | null };
  /** Alias of `audit.getDetail`. */
  "audit.get": { entry: AuditTraceEntryDTO | null };
  "audit.stats": AuditStatsDTO;
  "audit.usageStats": AuditStatsDTO;
  "calendar.list": { events: CalendarEventDTO[] };
  "calendar.addEvent": { event: CalendarEventDTO; events: CalendarEventDTO[] };
  "calendar.toggleEvent": { event: CalendarEventDTO; events: CalendarEventDTO[] };
  "calendar.deleteEvent": { deleted: true; eventId: string; events: CalendarEventDTO[] };
  "calendar.updateEvent": { event: CalendarEventDTO; events: CalendarEventDTO[] };
  "bookmark.list": { bookmarks: BookmarkItem[] };
  "bookmark.add": { bookmark: BookmarkItem; bookmarks: BookmarkItem[] };
  "bookmark.update": { bookmark: BookmarkItem; bookmarks: BookmarkItem[] };
  "bookmark.delete": { deleted: true; bookmarkId: string; bookmarks: BookmarkItem[] };

  "deliverables.list": { deliverables: DeliverableDTO[] };
  "deliverables.create": { deliverable: DeliverableDTO; created: boolean };
  "deliverables.markViewed": { deliverable: DeliverableDTO };
  "deliverables.archive": { deliverable: DeliverableDTO };
  "deliverables.unarchive": { deliverable: DeliverableDTO };
  "deliverables.archiveAll": { archivedCount: number; deliverables: DeliverableDTO[] };
  "deliverables.delete": { deleted: true; deliverableId: string };

  "taskCard.list": { cards: TaskCardDTO[] };
  "taskCard.get": { card: TaskCardDTO };
  "taskCard.createTodo": { card: TaskCardDTO };
  "taskCard.updateTodo": { card: TaskCardDTO };
  "taskCard.discardTodo": { card: TaskCardDTO };
  "taskCard.startTodo": { card: TaskCardDTO; subAgent: SubAgentDTO; reusedExistingSlot: boolean };
  "taskCard.startTodos": {
    started: Array<{ card: TaskCardDTO; subAgent: SubAgentDTO; reusedExistingSlot: boolean }>;
    failed: Array<{ cardId: string; code: string; error: string }>;
    totalRequested: number;
  };
  "taskCard.archiveExempt": { card: TaskCardDTO };
  "taskCard.exempt": { card: TaskCardDTO };
  "taskCard.confirmDelivery": { card: TaskCardDTO; subAgent: SubAgentDTO | null };
  "release.list": { releases: ReleaseDTO[] };
  "release.preview": ReleasePreviewDTO;
  "release.confirm": { release: ReleaseDTO; archivedCardIds: string[]; releases?: ReleaseDTO[] };
  "release.record": {
    release: ReleaseDTO;
    archivedCardIds: string[];
    channel: ChannelWatermarkStatusDTO | null;
    project: ProjectSummaryDTO | null;
  };
  "release.sniff": ReleaseSniffResultDTO;
  "release.applySniff": {
    created: boolean;
    existed: boolean;
    manifestPath: string;
    channels: ReleaseProfileDTO[];
    seededWatermarks: number;
    project: ProjectSummaryDTO;
  };
  "release.archive": { release: ReleaseDTO };
  "release.detectProfiles": {
    created: boolean;
    existed: boolean;
    manifestPath: string;
    profiles: ReleaseProfileDTO[];
    project: ProjectSummaryDTO;
  };
  "release.skipChannel": {
    channelId: string;
    skippedCommit: string | null;
    exemptedCardIds: string[];
    channel: ChannelWatermarkStatusDTO | null;
    project: ProjectSummaryDTO | null;
  };
  "project.setReleaseChannels": { project: ProjectSummaryDTO };

  "plugin.agent.list": { agents: PluginAgentInfo[]; canCreate: boolean };
  "plugin.agent.create": { agent: PluginAgentInfo; created: boolean };
  "plugin.agent.session.open": { session: PluginAgentSessionInfo; messages: PluginAgentMessage[] };
  "plugin.agent.session.send": { message: PluginAgentMessage; turnId: string };
  "plugin.agent.session.history": { session: PluginAgentSessionInfo; messages: PluginAgentMessage[]; running: boolean };
  "plugin.agent.session.abort": { aborted: boolean };

  "plugin.package.list": {
    pluginsDir: string;
    plugins: InstalledPluginPackageDTO[];
    pendingInstallPaths: string[];
  };
  "plugin.package.inspect": PluginPackageInspectResult;
  "plugin.package.install": PluginPackageInstallResult;
  "plugin.package.checkUpdates": PluginPackageCheckUpdatesResult;
  "plugin.package.setEnabled": { plugin: InstalledPluginPackageDTO; plugins: InstalledPluginPackageDTO[] };
  "plugin.package.uninstall": { uninstalled: boolean; pluginId: string; plugins: InstalledPluginPackageDTO[] };
  "plugin.association.status": PluginFileAssociationStatusDTO;
  "plugin.association.ensure": PluginFileAssociationStatusDTO;

  "skills.list": { skills: SkillItemDTO[] };
  "skills.catalog": SkillCatalogSnapshotDTO;
  "skills.inspect": SkillDetailDTO;
  "skills.previewImport": SkillImportPreviewResultDTO;
  "skills.import": { imported: SkillCatalogEntryDTO[]; catalog: SkillCatalogSnapshotDTO };
  "skills.create": { created: SkillCatalogEntryDTO; catalog: SkillCatalogSnapshotDTO };
  "skills.update": { updated: SkillCatalogEntryDTO; catalog: SkillCatalogSnapshotDTO };
  "skills.adoptExternal": {
    adopted: SkillCatalogEntryDTO;
    reclaimedBytes: number;
    catalog: SkillCatalogSnapshotDTO;
  };
  "skills.sync": {
    repairedLinks: number;
    removedDangling: number;
    catalog: SkillCatalogSnapshotDTO;
  };
  "skills.reload": SkillReloadResultDTO;
  "skills.checkUpdates": { checked: number; updates: SkillUpdateCheckItemDTO[] };
  "skills.upgrade": {
    upgraded: SkillCatalogEntryDTO;
    previousSha256: string;
    catalog: SkillCatalogSnapshotDTO;
  };
  "skills.delete": {
    deletedId: string;
    trashPath: string;
    catalog: SkillCatalogSnapshotDTO;
  };
  "skills.watchLease": { watching: boolean; expiresAt: number | null; activeWatcherCount: number };
  "skills.group.list": { groups: SkillGroupDTO[] };
  "skills.group.create": { group: SkillGroupDTO; catalog: SkillCatalogSnapshotDTO };
  "skills.group.update": { group: SkillGroupDTO; catalog: SkillCatalogSnapshotDTO };
  "skills.group.delete": { deletedId: string; catalog: SkillCatalogSnapshotDTO };
  "skills.tags.set": { updated: SkillCatalogEntryDTO; catalog: SkillCatalogSnapshotDTO };

  "remote.getConfig": { config: RemoteHostConfigDTO };
  "remote.updateConfig": { config: RemoteHostConfigDTO };
  "remote.createPairing": { pairing: PairingPayloadDTO };
  "remote.exchangePairing": PairingExchangeResultDTO;
  "remote.listDevices": { devices: PairedDeviceDTO[] };
  "remote.revokeDevice": { revoked: true; deviceId: string; devices: PairedDeviceDTO[] };
  "remote.setDeviceRole": { device: PairedDeviceDTO; devices: PairedDeviceDTO[] };
  "remote.listPeers": { peers: RemotePeerDTO[] };
  "remote.addPeer": { peer: RemotePeerDTO; peers: RemotePeerDTO[] };
  "remote.renamePeer": { peer: RemotePeerDTO; peers: RemotePeerDTO[] };
  "remote.updatePeerPrefs": { peer: RemotePeerDTO; peers: RemotePeerDTO[] };
  "remote.removePeer": { removed: true; peerId: string; peers: RemotePeerDTO[] };
  "remote.sendToPeer": RemotePeerSendResultDTO;
  "remote.getPeerSnapshot": { snapshot: RemotePeerSnapshotDTO };
  "remote.pingPeer": RemotePeerPingResultDTO;
  "remote.getPeerOverview": { overview: RemotePeerOverviewDTO };
  "remote.sendPrompt": RemotePeerPromptResultDTO;
  "remote.proxyCommand": RemotePeerProxyCommandResultDTO;
  "remote.getPeerMainChat": { chat: RemotePeerMainChatDTO };
  "remote.getPeerBriefing": RemotePeerBriefingResultDTO;

  "fastsh.getStatus": FastshStatus;
  "fastsh.setConfig": FastshStatus;
  "fastsh.install": FastshInstallResult;
  "fastsh.update": FastshUpdateResult;
  "fastsh.uninstall": FastshStatus;
  "fastsh.doctor": FastshDoctorResult;
  "fastsh.reloadIdleWorkers": FastshReloadIdleWorkersResult;
  "tools.cargo.getStatus": CargoToolStatus;
  "tools.cargo.install": CargoToolInstallResult;
  "tools.cargo.update": CargoToolUpdateResult;
  "tools.cargo.uninstall": CargoToolStatus;
  "tools.cargo.setEnabled": CargoToolStatus;
  "tools.cargo.setConfig": CargoToolStatus;
  "tools.listCustom": CustomToolListResultDTO;
  "tools.upsertCustom": CustomToolUpsertResultDTO;
  "tools.deleteCustom": CustomToolDeleteResultDTO;
  "tools.detectCustom": CustomToolDetectResultDTO;

  "mcp.list": { servers: ExternalMcpServerDTO[] };
  "mcp.create": { server: ExternalMcpServerDTO };
  "mcp.update": { server: ExternalMcpServerDTO };
  "mcp.delete": { deleted: true; id: string };
  "mcp.toggle": { server: ExternalMcpServerDTO };
  "mcp.validateJson": ExternalMcpJsonValidationResultDTO;
  "mcp.importJson": {
    imported: ExternalMcpServerDTO[];
    skipped: Array<{ name: string; reason: string }>;
    errors: string[];
  };

  // Wave 1 O-P0-3 results
  "project.getAnnaYaml": { inspection: AnnaYamlInspectionDTO };
  "project.approveAnnaYaml": {
    approved: boolean;
    approvedSha256: string | null;
    inspection: AnnaYamlInspectionDTO;
  };
  "proxy.listRoutes": { routes: SubdomainProxyRouteDTO[] };
  "proxy.registerRoute": { route: SubdomainProxyRouteDTO };
  "proxy.unregisterRoute": { removed: boolean; subdomain: string };
  "ports.list": { ports: ListeningPortDTO[]; scannedAt: number };
  "ports.kill": {
    killed: boolean;
    pid: number;
    port?: number;
    processName?: string;
    released: boolean;
  };
  "rbac.getMatrix": {
    roles: string[];
    matrix: Record<
      string,
      {
        tier: string;
        scope: string;
        allowRoles: string[];
        localOnly?: boolean;
      }
    >;
  };

  // Wave 2 N-P0-1 results
  "profile.list": { profiles: AgentProfileDTO[] };
  "profile.get": { profile: AgentProfileDTO | null };
  "profile.upsert": { profile: AgentProfileDTO; profiles: AgentProfileDTO[] };
  "profile.delete": { deleted: boolean; profileId: string; profiles: AgentProfileDTO[] };
  "profile.listScopedMemory": { items: BotScopedMemoryEntryDTO[] };
  "profile.writeScopedMemory": { item: BotScopedMemoryEntryDTO };
  "team.list": { teams: ProjectTeamTemplateDTO[] };
  "team.upsert": { team: ProjectTeamTemplateDTO; teams: ProjectTeamTemplateDTO[] };
  "team.delete": { deleted: boolean; teamId: string; teams: ProjectTeamTemplateDTO[] };
  "team.applyToProject": {
    team: ProjectTeamTemplateDTO;
    projectId: string;
    project?: ProjectSummaryDTO;
    enabledRoles?: string[];
    spawned: SubAgentDTO[];
    skipped: Array<{ profileId: string; reason: string }>;
  };
  "project.addTeamMember": {
    project: ProjectSummaryDTO;
    enabledRoles: string[];
    roles: EffectiveProjectRoleDTO[];
    spawned?: SubAgentDTO | null;
  };
  "project.removeTeamMember": {
    project: ProjectSummaryDTO;
    enabledRoles: string[];
    roles: EffectiveProjectRoleDTO[];
  };
  "subagent.setProfile": { subAgent: SubAgentDTO; profile: AgentProfileDTO | null };

  // Wave 2 N-P0-2 & N-P0-3 results
  "bus.createRun": { run: CollabRunDTO };
  "bus.listRuns": { runs: CollabRunDTO[] };
  "bus.claimGeneration": { run: CollabRunDTO; consumerGeneration: number };
  "bus.dispatch": {
    dispatch: CollabDispatchDTO;
    federation: CollabFederationDTO | null;
    blockedByDependencies: boolean;
  };
  "bus.listDispatches": { dispatches: CollabDispatchDTO[] };
  "bus.completeDispatch": {
    dispatch: CollabDispatchDTO;
    delivery: CollabDeliveryDTO;
    unlockedDispatchIds: string[];
  };
  "bus.failDispatch": {
    dispatch: CollabDispatchDTO;
    delivery: CollabDeliveryDTO;
    runCircuitBroken: boolean;
  };
  "bus.checkDeliveries": { deliveries: CollabDeliveryDTO[] };
  "bus.ackDelivery": { delivery: CollabDeliveryDTO };
  "bus.drainIdleEdge": { delivered: boolean; pointers: CollabMailboxPointerDTO[] };
  "bus.askQuestion": { question: CollabQuestionDTO; delivery: CollabDeliveryDTO };
  "bus.answerQuestion": { question: CollabQuestionDTO };
  "bus.resumeQuestion": {
    resumed: boolean;
    question: CollabQuestionDTO;
    dispatch: CollabDispatchDTO | null;
  };
  "bus.federationReceive": {
    accepted: boolean;
    logicalAddress: string;
    ackSeq: number;
    remoteSubAgentId: string | null;
  };
  "bus.federationSyncAck": {
    applied: boolean;
    federation: CollabFederationDTO;
    delivery: CollabDeliveryDTO | null;
  };
  "bus.listFederations": { federations: CollabFederationDTO[] };

  // Wave 2 O-P1-1 results
  "client.presence": { presence: ClientPresenceDTO };
  "client.registerPushToken": { registration: PushTokenRegistrationDTO };
  "client.unregisterPushToken": { removed: boolean };
  "client.presenceStatus": {
    clients: ClientPresenceDTO[];
    pushTokens: PushTokenRegistrationDTO[];
  };

  // Wave 3 N-P1-1 & N-P1-2 results
  "schedule.confirmCommand": { schedule: ScheduleTaskDTO };
  "forge.createPr": ForgePrResultDTO;
  "forge.getCiStatus": ForgeCiStatusDTO;
  "forge.checkoutPr": ForgeCheckoutPrResultDTO;
  "forge.safeArchiveMergedPr": ForgeSafeArchiveResultDTO;
  "skill.getGuide": {
    slug: string;
    name: string;
    daemonVersion: string;
    stub: boolean;
    contentMd: string;
  };

  // Wave 3 O-P1-2, O-P1-3 & N-P1-3 results
  "cli.scanExternalSessions": { sessions: ExternalCliSessionCandidateDTO[] };
  "cli.importExternalSession": { subAgent: SubAgentDTO; imported: boolean };
  "cli.probeEndpoint": EndpointProbeResultDTO;
  "terminal.reportHookState": { hookState: TerminalHookStateDTO };
  "terminal.listHookStates": { states: TerminalHookStateDTO[] };
  "deliverable.precheck": { precheck: DeliverablePrecheckResultDTO };
  "diagnostics.exportBundle": DiagnosticsBundleResultDTO;
  "diagnostics.eventLoopLag": {
    thresholdMs: number;
    capacity: number;
    samples: EventLoopLagSampleDTO[];
    maxLagMs: number;
  };
  "plugin.v2.register": {
    canonicalId: string;
    currentFingerprint: string;
    approved: boolean;
    requiresReconsent: boolean;
    acceptedEvents: string[];
    rejectedEvents: string[];
  };
  "plugin.v2.approveConsent": {
    canonicalId: string;
    approvedFingerprint: string;
    approved: boolean;
  };
  "plugin.v2.listTools": {
    tools: Array<{
      canonicalId: string;
      handle: string;
      toolName: string;
      description: string;
      readOnly: boolean;
    }>;
  };
  "plugin.v2.invokeTool": {
    ok: boolean;
    canonicalId: string;
    toolName: string;
    result: unknown;
  };
  "plugin.v2.listEvents": {
    canonicalId: string;
    events: Array<{
      id: string;
      topic: string;
      payload: Record<string, unknown>;
      ts: number;
    }>;
  };

  // Ephemeral `/side` floating drawer pure-chat results
  "sideThread.list": {
    threads: SideThreadDTO[];
  };
  "sideThread.create": {
    thread: SideThreadDTO;
  };
  "sideThread.send": {
    thread: SideThreadDTO;
    message: SideMessageDTO;
    turnId: string;
  };
  "sideThread.cancel": {
    cancelled: boolean;
    thread: SideThreadDTO;
  };
  "sideThread.close": {
    closed: boolean;
    threadId: string;
    parentConversationKey: string | null;
  };

  // Web / `nsh` Independent Visual Pin Annotator results
  "visualReview.open": {
    session: VisualReviewSessionDTO;
    reused?: boolean;
  };
  "visualReview.list": {
    sessions: VisualReviewSessionDTO[];
  };
  "visualReview.discoverTargets": {
    projectId: string;
    projectName: string | null;
    rootPath: string;
    targets: VisualReviewDiscoveredTargetDTO[];
  };
  "visualReview.submit": {
    session: VisualReviewSessionDTO;
    submission: VisualReviewSubmissionDTO;
  };
  "visualReview.close": {
    closed: boolean;
    sessionId: string;
  };
}

// ============================================================================
// JSON-RPC 2.0 Envelope Types
// ============================================================================

export type JsonRpcId = string | number;

export interface JsonRpcRequest<M extends RpcMethodName = RpcMethodName> {
  jsonrpc: "2.0";
  id: JsonRpcId;
  method: M;
  params?: RpcInputParamsMap[M];
}

export interface JsonRpcSuccessResponse<M extends RpcMethodName = RpcMethodName> {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result: RpcResultMap[M];
}

export interface JsonRpcErrorResponse {
  jsonrpc: "2.0";
  id: JsonRpcId | null;
  error: JsonRpcErrorObject;
}

export type JsonRpcResponse<M extends RpcMethodName = RpcMethodName> =
  | JsonRpcSuccessResponse<M>
  | JsonRpcErrorResponse;

export const JsonRpcEnvelopeSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]),
  method: z.string().min(1),
  params: z.unknown().optional(),
});

export const ALL_RPC_METHODS = Object.keys(RpcParamSchemas) as RpcMethodName[];
