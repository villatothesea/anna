import type { AnnaStatus, MessageDTO, TaskCardLivePhase, TaskCardStatus } from "./domain.ts";
import type { ChannelSyncState } from "./release-channels.ts";

export type RemoteDeviceType = "mobile" | "desktop";

/** N-P0-3: Operation-level RBAC role assigned to a paired remote device. */
export type RemoteDeviceRole = "remote_admin" | "remote_operator" | "remote_viewer";

export type RelayConnectionStatus =
  | "disabled"
  | "disconnected"
  | "connecting"
  | "connected"
  | "error";

export type RemotePeerStatus =
  | "online"
  | "offline"
  | "reconnecting"
  | "disconnected"
  | "connecting"
  | "error";

export type RemotePeerConnectionMode = "auto" | "lan" | "relay";

export type RemotePeerDisplayTarget = "right" | "center";

export interface RemotePeerDisplayPrefs {
  /** When true, only show the remote peer's ANNA main chat and hide project/node status blocks. */
  onlyMainChat: boolean;
  /** When true, aggregate this remote peer's active task cards & pending releases into local Briefing. */
  mergeBriefing: boolean;
  /** Where clicking the remote peer in the left sidebar opens it: right panel ("right") or main center chat ("center"). */
  displayTarget: RemotePeerDisplayTarget;
}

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

export interface PairedDeviceDTO {
  id: string;
  name: string;
  deviceType: RemoteDeviceType;
  role?: RemoteDeviceRole;
  clientId?: string;
  online?: boolean;
  transport?: "lan" | "relay" | null;
  createdAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
  tokenPreview: string;
}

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
  relayUrls: string[];
  preferredRelayUrl?: string | null;
  activeRelayUrl?: string | null;
  relaySecretConfigured: boolean;
  relayStatus: RelayConnectionStatus;
  relayError: string | null;
  pairedDevicesCount: number;
  mobileUrl: string | null;
}

export interface PairingPayloadDTO {
  version: 1 | 2;
  hostId: string;
  hostName: string;
  hostPubKey: string;
  pairingCode: string;
  expiresAt: number;
  relayUrl: string | null;
  relayUrls?: string[];
  /** Temporary one-time QR payload (`anna://pair?v=2&relay=...&code=...`), invalidated on use */
  qrPayload: string | null;
  lanUrl: string | null;
  lanUrls: string[];
  mobileUrl: string | null;
}

export interface PairingExchangeRequest {
  pairingCode: string;
  deviceName?: string;
  deviceType?: RemoteDeviceType;
  clientId?: string;
}

export interface PairingExchangeResultDTO {
  hostId: string;
  hostName: string;
  hostPubKey: string;
  device: PairedDeviceDTO;
  deviceToken: string;
  lanUrl: string | null;
  lanUrls?: string[];
  relayUrl: string | null;
  relayUrls?: string[];
}

export interface RemotePeerDTO {
  id: string;
  hostId: string;
  hostName: string;
  /** Optional user-defined local alias (e.g. "mac"); takes display priority over remote `hostName`. */
  customName?: string | null;
  connectionMode: RemotePeerConnectionMode;
  lanUrl: string | null;
  relayUrl: string | null;
  status: RemotePeerStatus;
  activeTransport: "lan" | "relay" | null;
  lastSeenAt: number | null;
  lastError: string | null;
  createdAt: number;
  projectCount: number;
  activeWorkerCount: number;
  /** Alias of `activeWorkerCount` for live sidebar/status consumers. */
  activeWorkersCount?: number;
  /** Latest measured round-trip probe latency in milliseconds (`null` when offline/unmeasured). */
  latencyMs?: number | null;
  /** Reported remote `annad` version from `/health` or `system.hello`. */
  remoteVersion?: string | null;
  /** Per-peer UI display preferences (optional for backward compatibility; daemon always populates normalized defaults). */
  displayPrefs?: RemotePeerDisplayPrefs;
}

export interface RemotePeerPingResultDTO {
  peer: RemotePeerDTO;
  ok: boolean;
  latencyMs: number | null;
  error?: string | null;
}

export interface RemotePeerHealthDTO {
  ok: boolean;
  version: string | null;
  uptimeMs: number | null;
  latencyMs: number | null;
  pid?: number | null;
}

export interface RemotePeerOverviewDTO {
  peerId: string;
  hostId: string;
  hostName: string;
  customName?: string | null;
  status: RemotePeerStatus;
  activeTransport: "lan" | "relay" | null;
  fetchedAt: number;
  health: RemotePeerHealthDTO;
  projects: RemotePeerProjectSummaryDTO[];
  workers: RemotePeerWorkerSummaryDTO[];
  activeWorkersCount: number;
}

export interface RemotePeerPromptResultDTO {
  ok: boolean;
  peerId: string;
  hostId?: string;
  hostName?: string;
  turnId?: string | null;
  queued?: boolean;
  replyPreview?: string | null;
  error?: string | null;
}

/** Strict fail-closed allowlist of RPC methods callable via `remote.proxyCommand`. */
export const REMOTE_PEER_PROXY_ALLOWLIST = [
  "system.hello",
  "system.status",
  "project.list",
  "project.get",
  "subagent.list",
  "subagent.get",
  "chat.send",
  "chat.history",
  "taskCard.list",
  "release.list",
  "remote.getConfig",
] as const;

export type RemotePeerProxyMethod = (typeof REMOTE_PEER_PROXY_ALLOWLIST)[number];

export interface RemotePeerProxyCommandResultDTO {
  ok: boolean;
  peerId: string;
  hostId?: string;
  hostName?: string;
  method: string;
  result?: unknown;
  error?: string | null;
}

export interface RemotePeerProjectSummaryDTO {
  id: string;
  name: string;
  status: string;
  color?: string;
  activeWorkers: number;
  totalWorkers: number;
}

export interface RemotePeerWorkerSummaryDTO {
  id: string;
  projectId: string;
  code: string;
  role: string;
  status: string;
  taskTitle: string;
}

export interface RemotePeerSnapshotDTO {
  peerId: string;
  hostId: string;
  hostName: string;
  status: RemotePeerStatus;
  fetchedAt: number;
  projects: RemotePeerProjectSummaryDTO[];
  workers: RemotePeerWorkerSummaryDTO[];
}

export interface RemotePeerSendResultDTO {
  peerId: string;
  hostId: string;
  hostName: string;
  ok: boolean;
  channel: "anna" | "project" | "sub_agent";
  projectId?: string;
  subAgentId?: string;
  remoteResult?: unknown;
}

export interface RemotePeerMainChatDTO {
  peerId: string;
  hostId: string;
  hostName: string;
  customName?: string | null;
  status: RemotePeerStatus;
  activeTransport: "lan" | "relay" | null;
  ok: boolean;
  degraded: boolean;
  error?: string | null;
  fetchedAt: number;
  latencyMs?: number | null;
  annaStatus: AnnaStatus;
  busy: boolean;
  queuedCount: number;
  messages: MessageDTO[];
  hasMore: boolean;
}

export interface RemotePeerMainChatEventDTO {
  peerId: string;
  hostId: string;
  hostName: string;
  kind: "message" | "delta" | "status";
  message?: MessageDTO;
  delta?: {
    turnId: string;
    senderName: string;
    textDelta: string;
  };
  annaStatus?: AnnaStatus;
}

export interface RemotePeerBriefingCardDTO {
  id: string;
  projectId: string;
  projectName: string;
  projectColor?: string | null;
  code: string;
  workerCode: string;
  title: string;
  goalSummary?: string | null;
  status: TaskCardStatus;
  livePhase?: TaskCardLivePhase | null;
  liveSummary?: string | null;
  feedbackMd?: string | null;
  checkedCount: number;
  totalItems: number;
  diffAdd: number;
  diffDel: number;
  verifyPassed: boolean | null;
  createdAt: number;
  updatedAt: number;
}

export interface RemotePeerPendingReleaseChannelDTO {
  id: string;
  name: string;
  state: ChannelSyncState;
  version: string | null;
  currentVersion?: string | null;
  nextVersion?: string | null;
  behindCards: number;
  behindCommits: number | null;
  lastReleaseCode: string | null;
  lastReleasedAt: number | null;
}

export interface RemotePeerPendingReleaseDTO {
  projectId: string;
  projectName: string;
  projectColor?: string | null;
  pendingCardCount: number;
  pendingCards: Array<{
    id: string;
    code: string;
    title: string;
    status: TaskCardStatus;
    affectedChannels: string[];
    updatedAt: number;
  }>;
  releasing: boolean;
  channels: RemotePeerPendingReleaseChannelDTO[];
  latestReleaseCode?: string | null;
  latestReleaseVersion?: string | null;
}

export interface RemotePeerBriefingCountsDTO {
  todo?: number;
  running: number;
  review: number;
  failed: number;
  blocked: number;
  waiting: number;
  pendingReleaseProjects: number;
  pendingReleaseCards: number;
}

export interface RemotePeerBriefingDTO {
  peerId: string;
  hostId: string;
  hostName: string;
  customName?: string | null;
  displayName: string;
  /** Briefing V2 group label (`远程节点 · <displayName>`). */
  groupLabel: string;
  status: RemotePeerStatus;
  activeTransport: "lan" | "relay" | null;
  ok: boolean;
  degraded: boolean;
  error?: string | null;
  fetchedAt: number;
  latencyMs?: number | null;
  activeCards: RemotePeerBriefingCardDTO[];
  pendingReleases: RemotePeerPendingReleaseDTO[];
  counts: RemotePeerBriefingCountsDTO;
}

export interface RemotePeerBriefingResultDTO {
  /** Present when a specific `peerId` was requested (or the first aggregated peer when omitted). */
  briefing: RemotePeerBriefingDTO | null;
  /** Aggregated remote briefing groups (1 item when `peerId` is specified, or all merged peers when omitted). */
  peers: RemotePeerBriefingDTO[];
  fetchedAt: number;
}

export interface RemotePeerBriefingUpdatedEventDTO {
  peerId: string;
  hostId: string;
  hostName: string;
  eventType: string;
}
