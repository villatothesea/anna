import type {
  PairedDeviceDTO,
  RemoteHostConfigDTO,
  RemotePeerBriefingUpdatedEventDTO,
  RemotePeerDTO,
  RemotePeerMainChatEventDTO,
} from "./remote.ts";
import type { ScratchpadPushPayload } from "./scratchpad.ts";
import type {
  AgentLogItemDTO,
  AgentTurnSummaryDTO,
  AuditTraceEntryDTO,
  ChatQueueItemDTO,
  AnnaSettingsDTO,
  ArenaRunDTO,
  BotGroupDTO,
  BookmarkItem,
  CalendarEventDTO,
  ChatChannel,
  CliAccountDTO,
  CliDriverId,
  CliInstallProgressDTO,
  CliUpdateInfoDTO,
  DecisionCardDTO,
  DeliverableDTO,
  DiffFileSummaryDTO,
  ExecutionPlanDTO,
  ExternalMcpServerDTO,
  GlobalMemoryItemDTO,
  HookRuleDTO,
  MeetingDTO,
  MemoryNodeDTO,
  MessageDTO,
  PendingCliHandoffDTO,
  PlanStepDTO,
  ProjectMemoryItemDTO,
  ProjectSummaryDTO,
  ReleaseDTO,
  ScheduleRunDTO,
  ScheduleTaskDTO,
  SubAgentDTO,
  SystemUpdateStatusDTO,
  TaskCardDTO,
  ThinkingLevel,
} from "./domain.ts";
import type { InstalledPluginPackageDTO, PluginAgentMessage } from "./plugin-protocol.ts";
import type { SideThreadDTO } from "./side-thread.ts";
import type {
  VisualReviewSessionDTO,
  VisualReviewSubmissionDTO,
} from "./visual-review.ts";
import type { ModelCooldownEntryDTO, RoleGroupDTO, RoleProfileDTO } from "./orchestration.ts";
import type { SkillCatalogSnapshotDTO } from "./skills.ts";
import type { ThemeCatalogSnapshotDTO } from "./theme-tokens.ts";

export interface AnnaServerEventBase<T extends string, P> {
  seqId: number;
  transient?: boolean;
  ts: number;
  type: T;
  projectId?: string;
  subAgentId?: string;
  meetingId?: string;
  payload: P;
}

export type AnnaEventPayloadMap = {
  "chat.message": { message: MessageDTO };
  "chat.delta": {
    channel: ChatChannel;
    turnId: string;
    senderName: string;
    textDelta: string;
  };
  "decision.created": {
    card: DecisionCardDTO;
    projectName: string;
    projectColor: string;
  };
  "decision.resolved": {
    card: DecisionCardDTO;
    newProjectMemoryVersion: number;
    newGlobalMemoryVersion: number;
  };
  "project.created": { project: ProjectSummaryDTO };
  "project.updated": { project: ProjectSummaryDTO };
  "project.archived": { projectId: string };
  "memory.globalUpdated": {
    version: number;
    item?: GlobalMemoryItemDTO;
    deletedId?: string;
  };
  "memory.projectUpdated": {
    projectId: string;
    version: number;
    item?: ProjectMemoryItemDTO;
    deletedId?: string;
  };
  "memory.v2Updated": {
    action: "store" | "update" | "forget" | "consolidate";
    node?: MemoryNodeDTO;
    deletedId?: string;
    l0Count?: number;
  };
  "plan.updated": {
    plan: ExecutionPlanDTO;
    steps: PlanStepDTO[];
  };
  "subagent.spawned": { subAgent: SubAgentDTO };
  "subagent.forked": { subAgent: SubAgentDTO; sourceSubAgentId: string };
  "subagent.retried": { subAgent: SubAgentDTO };
  "subagent.discarded": { subAgent: SubAgentDTO; reason: string };
  "subagent.updated": { subAgent: SubAgentDTO };
  "subagent.stallNudge": {
    subAgentId: string;
    code: string;
    nudgeCount: number;
    maxNudges: number;
    silentMs: number;
    activeProcesses: number | null;
    toolInFlight: boolean;
  };
  "arena.started": { arena: ArenaRunDTO; candidates: SubAgentDTO[] };
  "arena.updated": { arena: ArenaRunDTO };
  "arena.resolved": {
    arena: ArenaRunDTO;
    winnerSubAgentId?: string;
    discardedAgentIds: string[];
  };
  "subagent.log": {
    subAgentId: string;
    logs: AgentLogItemDTO[];
  };
  "meeting.started": { meeting: MeetingDTO };
  "meeting.concluded": {
    meeting: MeetingDTO;
    memoryEntry: ProjectMemoryItemDTO;
    newMemoryVersion: number;
  };
  "worktree.diffUpdated": {
    subAgentId: string;
    stats: { add: number; del: number };
    scopeViolations: string[];
    filesSummary: DiffFileSummaryDTO[];
    fixedAnnotationIds: string[];
  };
  "worktree.mergeProgress": {
    subAgentId: string;
    step: 1 | 2 | 3 | 4;
    state: "WAIT" | "RUN" | "PASS" | "FAIL";
    detail?: string;
  };
  "system.breakerChanged": { breakerActive: boolean; pausedAgentIds?: string[] };
  "system.updateAvailable": SystemUpdateStatusDTO;
  "system.costUpdated": {
    projectId: string;
    projectCostUsd: number;
    totalCostUsd: number;
  };
  "hook.executed": {
    hook: HookRuleDTO;
    status: "ok" | "error";
    output: string;
  };
  "schedule.triggered": {
    schedule: ScheduleTaskDTO;
    run: ScheduleRunDTO;
    deleted?: boolean;
  };
  "schedule.deleted": {
    scheduleId: string;
    reason?: "manual" | "once_completed";
  };
  "botGroup.updated": {
    groups: BotGroupDTO[];
  };
  "settings.updated": {
    settings: AnnaSettingsDTO;
  };
  /** External theme catalog (`~/.anna/themes/*.json`) reloaded or modified on disk. Broadcast-only (NOT journaled). */
  "theme.catalogUpdated": ThemeCatalogSnapshotDTO;
  "roleProfile.updated": {
    profiles: RoleProfileDTO[];
    groups?: RoleGroupDTO[];
  };
  "orchestration.cooldownUpdated": {
    cooldowns: ModelCooldownEntryDTO[];
  };
  "project.deleted": {
    projectId: string;
  };
  "calendar.updated": {
    events: CalendarEventDTO[];
  };
  "bookmark.updated": {
    bookmarks: BookmarkItem[];
  };
  "deliverable.created": {
    deliverable: DeliverableDTO;
  };
  "deliverable.updated": {
    deliverable?: DeliverableDTO;
    deliverables?: DeliverableDTO[];
  };
  "deliverable.deleted": {
    deliverableId: string;
  };
  "taskCard.created": {
    card: TaskCardDTO;
  };
  "taskCard.updated": {
    card: TaskCardDTO;
  };
  "release.created": {
    release: ReleaseDTO;
  };
  "release.updated": {
    release: ReleaseDTO;
  };
  "release.completed": {
    release: ReleaseDTO;
    archivedCardIds: string[];
  };
  "cli.accountUpdated": {
    driver: CliDriverId;
    accounts: CliAccountDTO[];
  };
  "cli.updatesChanged": {
    updates: CliUpdateInfoDTO[];
  };
  "cli.installStatus": {
    progress: CliInstallProgressDTO;
  };
  /**
   * Live agent step (thinking / tool call / notice). Broadcast-only (NOT journaled, `seqId: 0`):
   * the durable copy lives in the `agent_traces` table (RPC `audit.list`) and on the reply's
   * `meta.trace`. A step with `status: "running"` is re-sent with the same `item.id` when done.
   */
  "chat.trace": AuditTraceEntryDTO;
  /** Turn lifecycle (start / end) for live telemetry. Broadcast-only (NOT journaled, `seqId: 0`). */
  "chat.activity": {
    turn: AgentTurnSummaryDTO;
  };
  /** A conversation's pending queue changed (journaled, so reconnects replay it). */
  "chat.queueUpdated": {
    conversationKey: string;
    items: ChatQueueItemDTO[];
  };
  /** In-place CLI engine switch on global ANNA or a Project Worker session. */
  "chat.cliSwitched": {
    channel: "anna" | "sub_agent";
    subAgentId: string | null;
    projectId: string | null;
    fromCli: CliDriverId;
    fromModelId: string | null;
    fromThinking: ThinkingLevel | null;
    toCli: CliDriverId;
    toModelId: string | null;
    toThinking: ThinkingLevel | null;
    toWorkMode?: string | null;
    cliChanged: boolean;
    pendingHandoff: PendingCliHandoffDTO | null;
    switchedAt: number;
  };
  /** Remote host config, relay connection state, or host name updated. */
  "remote.configUpdated": {
    config: RemoteHostConfigDTO;
  };
  /** Paired remote devices list changed (paired or revoked). */
  "remote.devicesUpdated": {
    devices: PairedDeviceDTO[];
  };
  /** Connected remote desktop peers (REMOTE group) changed. */
  "remote.peersUpdated": {
    peers: RemotePeerDTO[];
  };
  /** Live remote peer `anna:global` chat message / delta / status forwarded transiently (NOT journaled). */
  "remote.peerMainChatEvent": RemotePeerMainChatEventDTO;
  /** Live remote peer briefing invalidation hint forwarded transiently (NOT journaled). */
  "remote.peerBriefingUpdated": RemotePeerBriefingUpdatedEventDTO;
  /** External MCP server registry changed (create / update / delete / toggle / import). */
  "mcp.updated": {
    servers: ExternalMcpServerDTO[];
  };
  /** Local / managed Skills catalog changed or hot-reloaded. Broadcast-only (NOT journaled). */
  "skills.catalogUpdated": SkillCatalogSnapshotDTO;
  /** Ephemeral in-memory scratchpad diagram pushed by ANNA / Worker / client. Broadcast-only (NOT journaled). */
  "scratchpad.pushed": ScratchpadPushPayload;
  /** Ephemeral scratchpad cleared in memory. Broadcast-only (NOT journaled). */
  "scratchpad.cleared": {
    clearedAt: number;
  };
  /**
   * Isolated plugin agent session (right-pane plugins, `plugin.agent.*`). Broadcast-only (NOT journaled):
   * the durable copy is `plugin.agent.session.history`. Never routed into any chat channel.
   */
  "plugin.agent.delta": { sessionId: string; pluginId: string; turnId: string; messageId: string; textDelta: string };
  /** A finished (or failed) message of an isolated plugin agent session. Broadcast-only. */
  "plugin.agent.message": { sessionId: string; pluginId: string; turnId: string; message: PluginAgentMessage };
  /** Turn lifecycle of an isolated plugin agent session. Broadcast-only. */
  "plugin.agent.turn": {
    sessionId: string;
    pluginId: string;
    turnId: string;
    state: "running" | "done" | "error" | "aborted";
    error?: string;
  };
  /** Installed `.annaplugin` package list or enabled states changed under `~/.anna/plugins/`. */
  "plugin.packagesChanged": {
    pluginsDir: string;
    plugins: InstalledPluginPackageDTO[];
  };
  /**
   * Single-instance hot-forward from Windows double-click / `--install-plugin "%1"`:
   * asks the running ANNA desktop window to focus and open the install/upgrade confirmation dialog.
   */
  "plugin.installRequested": {
    filePath: string;
    requestedAt: number;
  };
  /** Wave 2 N-P0-3: Cross-host federation sync / receive status notification. */
  "bus.federationUpdated": {
    logicalAddress: string;
    seq: number;
    remoteStatus: string;
    sourceHostId?: string;
    remoteSubAgentId?: string | null;
  };
  /**
   * Ephemeral `/side` floating drawer pure-chat events (broadcast-only, NOT journaled).
   * Distinct from right-pane plugin `PluginSidechatContext` / `plugin.agent.*`.
   */
  "sideThread.updated": {
    thread: SideThreadDTO;
  };
  /** Streaming text chunk for an in-flight `/side` drawer turn. Broadcast-only (NOT journaled). */
  "sideThread.delta": {
    threadId: string;
    parentConversationKey: string;
    turnId: string;
    messageId: string;
    textDelta: string;
  };
  /** Ephemeral `/side` drawer thread closed and destroyed from daemon memory. Broadcast-only. */
  "sideThread.closed": {
    threadId: string;
    parentConversationKey: string;
    closedAt: number;
  };
  /** Visual Pin Annotator session opened, synced with staged pins, or closed. Broadcast-only (NOT journaled). */
  "visualReview.sessionUpdated": {
    session: VisualReviewSessionDTO;
  };
  /** Visual Pin Annotator feedback submitted (for Composer preview or after auto-send). Broadcast-only (NOT journaled). */
  "visualReview.submitted": {
    session: VisualReviewSessionDTO;
    submission: VisualReviewSubmissionDTO;
  };
};

export type AnnaServerEventType = keyof AnnaEventPayloadMap;

export type AnnaServerEvent<T extends AnnaServerEventType = AnnaServerEventType> = {
  [K in T]: AnnaServerEventBase<K, AnnaEventPayloadMap[K]>;
}[T];

export interface AnnaEventNotification {
  jsonrpc: "2.0";
  method: "anna.event";
  params: AnnaServerEvent;
}
