import {
  AnnaRpcError,
  formatRemotePeerBriefingGroupLabel,
  JSON_RPC_ERRORS,
  normalizeRemotePeerDisplayPrefs,
  REMOTE_PEER_PROXY_ALLOWLIST,
  type AnnaStatus,
  type MessageDTO,
  type PairingExchangeResultDTO,
  type ProjectSummaryDTO,
  type ReleaseDTO,
  type RemotePeerBriefingCardDTO,
  type RemotePeerBriefingCountsDTO,
  type RemotePeerBriefingDTO,
  type RemotePeerBriefingResultDTO,
  type RemotePeerConnectionMode,
  type RemotePeerDisplayPrefs,
  type RemotePeerDTO,
  type RemotePeerMainChatDTO,
  type RemotePeerOverviewDTO,
  type RemotePeerPendingReleaseDTO,
  type RemotePeerPingResultDTO,
  type RemotePeerProjectSummaryDTO,
  type RemotePeerPromptResultDTO,
  type RemotePeerProxyCommandResultDTO,
  type RemotePeerSendResultDTO,
  type RemotePeerSnapshotDTO,
  type RemotePeerStatus,
  type RemotePeerWorkerSummaryDTO,
  type TaskCardDTO,
} from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";
import { uuidv7 } from "../utils/id.ts";
import {
  buildDegradedPeerBriefing,
  buildDegradedPeerMainChat,
  buildLocalRemoteBriefingPayload,
  REMOTE_BRIEFING_FETCH_STATUSES,
} from "./peer-briefing-builder.ts";
import { toHttpBaseUrl, toWsBaseUrl } from "./remote-auth.ts";
import type { RemoteConfigStore, StoredRemotePeer } from "./remote-store.ts";

const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;
const MAX_PROBE_TIMEOUT_MS = 3_000;
const PROXY_ALLOWLIST_SET = new Set<string>(REMOTE_PEER_PROXY_ALLOWLIST);
const ACTIVE_WORKER_STATUSES = new Set(["running", "provisioning", "waiting", "review", "blocked"]);

interface PendingPeerRpc {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PeerRuntime {
  peerId: string;
  ws: WebSocket | null;
  status: RemotePeerStatus;
  activeTransport: "lan" | "relay" | null;
  lastError: string | null;
  latencyMs: number | null;
  remoteVersion: string | null;
  rpcSeq: number;
  pendingRpcs: Map<number, PendingPeerRpc>;
  snapshot: RemotePeerSnapshotDTO | null;
  overview: RemotePeerOverviewDTO | null;
  briefing: RemotePeerBriefingDTO | null;
  annaStatus: AnnaStatus;
  projectCount: number;
  activeWorkerCount: number;
  connectPromise: Promise<void> | null;
  probeInFlight: Promise<RemotePeerPingResultDTO> | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
}

export interface RemotePeerManagerOptions {
  store: RemoteConfigStore;
  journal: EventJournal;
  rpcTimeoutMs?: number;
  /** Periodic background heartbeat interval in ms (default 30_000). Only runs when >=1 peer is paired. */
  heartbeatIntervalMs?: number;
  /** Single probe timeout in ms (clamped to <= 3_000 ms, default 3_000). */
  probeTimeoutMs?: number;
  /** Enable automatic background heartbeat loop when peers exist (default true). */
  enableHeartbeat?: boolean;
}

export class RemotePeerManager {
  private readonly store: RemoteConfigStore;
  private readonly journal: EventJournal;
  private readonly rpcTimeoutMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly probeTimeoutMs: number;
  private readonly enableHeartbeat: boolean;
  private readonly runtimes = new Map<string, PeerRuntime>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(options: RemotePeerManagerOptions) {
    this.store = options.store;
    this.journal = options.journal;
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? 15_000;
    this.heartbeatIntervalMs = Math.max(50, options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS);
    this.probeTimeoutMs = Math.min(
      MAX_PROBE_TIMEOUT_MS,
      Math.max(100, options.probeTimeoutMs ?? MAX_PROBE_TIMEOUT_MS),
    );
    this.enableHeartbeat = options.enableHeartbeat ?? true;
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    for (const peer of this.store.get().peers) {
      this.ensureRuntime(peer);
      void this.connectPeer(peer.id).catch(() => {
        void this.probePeer(peer.id, { explicitPing: false }).catch(() => {});
      });
    }
    this.syncHeartbeatTimer();
  }

  public stop(): void {
    this.running = false;
    this.stopHeartbeatTimer();
    for (const rt of this.runtimes.values()) {
      this.teardownRuntime(rt);
    }
    this.runtimes.clear();
  }

  public isHeartbeatRunning(): boolean {
    return this.heartbeatTimer !== null;
  }

  private syncHeartbeatTimer(): void {
    const hasPeers = this.store.get().peers.length > 0;
    if (!this.running || !this.enableHeartbeat || !hasPeers) {
      this.stopHeartbeatTimer();
      return;
    }
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      if (!this.running) return;
      void this.probeAllPeers().catch(() => {});
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref?.();
  }

  private stopHeartbeatTimer(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  public async probeAllPeers(): Promise<RemotePeerPingResultDTO[]> {
    const peers = this.store.get().peers;
    if (peers.length === 0) {
      this.stopHeartbeatTimer();
      return [];
    }
    const settled = await Promise.allSettled(
      peers.map((peer) => this.probePeer(peer.id, { explicitPing: false })),
    );
    const results: RemotePeerPingResultDTO[] = [];
    for (const item of settled) {
      if (item.status === "fulfilled") results.push(item.value);
    }
    return results;
  }

  public async pingPeer(peerId: string): Promise<RemotePeerPingResultDTO> {
    const peer = this.store.get().peers.find((p) => p.id === peerId);
    if (!peer) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Remote peer not found: ${peerId}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    return this.probePeer(peerId, { explicitPing: true });
  }

  public listPeers(): RemotePeerDTO[] {
    return this.store.get().peers.map((p) => this.toPeerDto(p));
  }

  /**
   * Wave 2 N-P0-3: Sends a federated dispatch to a paired peer identified by `hostId` or `peer.id`
   * over the existing authenticated LAN/Relay E2EE channel.
   */
  public async sendFederatedDispatch(input: {
    targetHostId: string;
    logicalAddress: string;
    sourceHostId: string;
    projectId: string;
    runId: string;
    dispatchId: string;
    taskTitle: string;
    promptMd: string;
    profileId?: string | null;
  }): Promise<{ accepted: boolean; ackSeq: number; remoteSubAgentId: string | null }> {
    const peer = this.store
      .get()
      .peers.find((p) => p.hostId === input.targetHostId || p.id === input.targetHostId);
    if (!peer) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Target federated peer host not found: ${input.targetHostId}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    // R2-P0-07: RemotePeerManager does not yet run peer-to-peer X25519 E2EE over public Relay/WAN.
    // Strictly refuse plaintext federation over Relay or non-loopback LAN hosts (fail closed!).
    const lanHost = (() => {
      if (!peer.lanUrl) return null;
      try {
        return new URL(peer.lanUrl).hostname.toLowerCase();
      } catch {
        return null;
      }
    })();
    const isLoopbackLan =
      lanHost === "127.0.0.1" || lanHost === "localhost" || lanHost === "::1" || lanHost === "[::1]";
    if (peer.connectionMode === "relay" || !isLoopbackLan) {
      throw new AnnaRpcError(
        "FORBIDDEN",
        "Cross-host federation over public Relay or non-loopback networks is disabled until peer-to-peer E2EE is established (E2EE_REQUIRED_FOR_FEDERATION)",
        JSON_RPC_ERRORS.FORBIDDEN,
        { code: "E2EE_REQUIRED_FOR_FEDERATION" },
      );
    }
    await this.connectPeer(peer.id);
    const rt = this.runtimes.get(peer.id);
    if (rt?.activeTransport === "relay") {
      throw new AnnaRpcError(
        "FORBIDDEN",
        "Refusing plaintext federated dispatch over Relay transport (E2EE_REQUIRED_FOR_FEDERATION)",
        JSON_RPC_ERRORS.FORBIDDEN,
        { code: "E2EE_REQUIRED_FOR_FEDERATION" },
      );
    }
    return this.callPeerRpc<{
      accepted: boolean;
      logicalAddress: string;
      ackSeq: number;
      remoteSubAgentId: string | null;
    }>(peer.id, "bus.federationReceive", {
      logicalAddress: input.logicalAddress,
      sourceHostId: input.sourceHostId,
      projectId: input.projectId,
      runId: input.runId,
      dispatchId: input.dispatchId,
      taskTitle: input.taskTitle,
      promptMd: input.promptMd,
      hopCount: 1,
      ...(input.profileId ? { profileId: input.profileId } : {}),
    });
  }

  public async addPeer(input: {
    hostId?: string;
    hostName?: string;
    customName?: string;
    connectionMode?: RemotePeerConnectionMode;
    lanUrl?: string | null;
    relayUrl?: string | null;
    deviceToken?: string;
    pairingCode?: string;
    autoConnect?: boolean;
    displayPrefs?: Partial<RemotePeerDisplayPrefs>;
  }): Promise<{ peer: RemotePeerDTO; peers: RemotePeerDTO[] }> {
    let hostId = (input.hostId ?? "").trim();
    const explicitCustomName = (input.customName ?? input.hostName ?? "").trim() || null;
    let hostName = (input.hostName ?? input.customName ?? "").trim();
    let lanUrl = input.lanUrl?.trim() || null;
    let relayUrl = input.relayUrl?.trim() || null;
    let deviceToken = (input.deviceToken ?? "").trim();
    const connectionMode: RemotePeerConnectionMode = input.connectionMode ?? "auto";

    if (!deviceToken && input.pairingCode) {
      const exchanged = await this.exchangePairingWithRemote({
        hostId,
        lanUrl,
        relayUrl,
        pairingCode: input.pairingCode.trim(),
        connectionMode,
      });
      deviceToken = exchanged.deviceToken;
      if (!hostId) hostId = exchanged.hostId;
      if (exchanged.hostName) hostName = exchanged.hostName;
      if (!lanUrl && exchanged.lanUrl) lanUrl = exchanged.lanUrl;
      if (!relayUrl && exchanged.relayUrl) relayUrl = exchanged.relayUrl;
    }

    if (!deviceToken) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "Either deviceToken or pairingCode is required to add a remote peer",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    if (!lanUrl && !relayUrl) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "At least one of lanUrl or relayUrl is required",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    if (!hostId) {
      hostId = uuidv7("host");
    }
    if (!hostName) {
      hostName = hostId;
    }

    const now = Date.now();
    const existing = this.store.get().peers.find((p) => p.hostId === hostId);
    let savedPeer: StoredRemotePeer;
    if (existing) {
      this.store.update((draft) => {
        const target = draft.peers.find((p) => p.id === existing.id);
        if (target) {
          target.hostName = hostName;
          if (explicitCustomName) {
            target.customName = explicitCustomName;
          }
          target.connectionMode = connectionMode;
          target.lanUrl = lanUrl;
          target.relayUrl = relayUrl;
          target.deviceToken = deviceToken;
          if (input.displayPrefs) {
            target.displayPrefs = normalizeRemotePeerDisplayPrefs({
              ...normalizeRemotePeerDisplayPrefs(target.displayPrefs),
              ...input.displayPrefs,
            });
          } else if (!target.displayPrefs) {
            target.displayPrefs = normalizeRemotePeerDisplayPrefs();
          }
        }
      });
      savedPeer = this.store.get().peers.find((p) => p.id === existing.id)!;
      const oldRt = this.runtimes.get(savedPeer.id);
      if (oldRt) this.teardownRuntime(oldRt);
    } else {
      savedPeer = {
        id: uuidv7("peer"),
        hostId,
        hostName,
        ...(explicitCustomName ? { customName: explicitCustomName } : {}),
        connectionMode,
        lanUrl,
        relayUrl,
        deviceToken,
        createdAt: now,
        lastSeenAt: null,
        displayPrefs: normalizeRemotePeerDisplayPrefs(input.displayPrefs),
      };
      this.store.update((draft) => {
        draft.peers.push(savedPeer);
      });
    }

    this.ensureRuntime(savedPeer);
    if (input.autoConnect !== false) {
      try {
        await this.connectPeer(savedPeer.id);
      } catch {
        // Fallback to lightweight HTTP /health probe for LAN peers (or mark offline cleanly)
        if (savedPeer.lanUrl && savedPeer.connectionMode !== "relay") {
          try {
            await this.probePeer(savedPeer.id, { explicitPing: false });
          } catch {
            // Keep peer saved in offline state so user can inspect or retry
          }
        }
      }
    }
    this.syncHeartbeatTimer();

    const latestPeer = this.store.get().peers.find((p) => p.id === savedPeer.id) ?? savedPeer;
    const peers = this.listPeers();
    this.journal.append({ type: "remote.peersUpdated", payload: { peers } });
    return {
      peer: this.toPeerDto(latestPeer),
      peers,
    };
  }

  public renamePeer(
    peerId: string,
    customName: string | null,
  ): { peer: RemotePeerDTO; peers: RemotePeerDTO[] } {
    const existing = this.store.get().peers.find((p) => p.id === peerId);
    if (!existing) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Remote peer not found: ${peerId}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    const normalized = typeof customName === "string" && customName.trim() ? customName.trim() : null;
    this.store.update((draft) => {
      const target = draft.peers.find((p) => p.id === peerId);
      if (target) {
        target.customName = normalized;
      }
    });
    const updated = this.store.get().peers.find((p) => p.id === peerId)!;
    const peers = this.listPeers();
    this.journal.append({ type: "remote.peersUpdated", payload: { peers } });
    return {
      peer: this.toPeerDto(updated),
      peers,
    };
  }

  public updatePeerPrefs(input: {
    peerId: string;
    onlyMainChat?: boolean;
    mergeBriefing?: boolean;
    displayTarget?: RemotePeerDisplayPrefs["displayTarget"];
    displayPrefs?: Partial<RemotePeerDisplayPrefs>;
  }): { peer: RemotePeerDTO; peers: RemotePeerDTO[] } {
    const existing = this.store.get().peers.find((p) => p.id === input.peerId);
    if (!existing) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Remote peer not found: ${input.peerId}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    const current = normalizeRemotePeerDisplayPrefs(existing.displayPrefs);
    const merged: RemotePeerDisplayPrefs = normalizeRemotePeerDisplayPrefs({
      ...current,
      ...(input.displayPrefs ?? {}),
      ...(input.onlyMainChat !== undefined ? { onlyMainChat: input.onlyMainChat } : {}),
      ...(input.mergeBriefing !== undefined ? { mergeBriefing: input.mergeBriefing } : {}),
      ...(input.displayTarget !== undefined ? { displayTarget: input.displayTarget } : {}),
    });
    this.store.update((draft) => {
      const target = draft.peers.find((p) => p.id === input.peerId);
      if (target) {
        target.displayPrefs = merged;
      }
    });
    const updated = this.store.get().peers.find((p) => p.id === input.peerId)!;
    const peers = this.listPeers();
    this.journal.append({ type: "remote.peersUpdated", payload: { peers } });
    return {
      peer: this.toPeerDto(updated),
      peers,
    };
  }

  public removePeer(peerId: string): { removed: true; peerId: string; peers: RemotePeerDTO[] } {
    const idx = this.store.get().peers.findIndex((p) => p.id === peerId);
    if (idx === -1) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Remote peer not found: ${peerId}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }

    const rt = this.runtimes.get(peerId);
    if (rt) {
      this.teardownRuntime(rt);
      this.runtimes.delete(peerId);
    }

    this.store.update((draft) => {
      draft.peers = draft.peers.filter((p) => p.id !== peerId);
    });
    this.syncHeartbeatTimer();

    const peers = this.listPeers();
    this.journal.append({ type: "remote.peersUpdated", payload: { peers } });
    return { removed: true, peerId, peers };
  }

  public async connectPeer(peerId: string): Promise<void> {
    const peer = this.store.get().peers.find((p) => p.id === peerId);
    if (!peer) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Remote peer not found: ${peerId}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    const rt = this.ensureRuntime(peer);
    if (rt.ws && rt.ws.readyState === WebSocket.OPEN && rt.status === "online") {
      return;
    }
    if (rt.connectPromise) {
      return rt.connectPromise;
    }

    rt.connectPromise = this.doConnectPeer(peer, rt).finally(() => {
      rt.connectPromise = null;
    });
    return rt.connectPromise;
  }

  public async getPeerSnapshot(
    peerId: string,
    refresh = true,
  ): Promise<RemotePeerSnapshotDTO> {
    const peer = this.store.get().peers.find((p) => p.id === peerId);
    if (!peer) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Remote peer not found: ${peerId}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    const rt = this.ensureRuntime(peer);
    if (!refresh && rt.snapshot) {
      return rt.snapshot;
    }

    await this.connectPeer(peerId);
    const [projRes, saRes] = await Promise.all([
      this.callPeerRpc<{ projects: Array<{ id: string; name: string; status: string; color?: string }> }>(
        peerId,
        "project.list",
        { includeArchived: false },
      ),
      this.callPeerRpc<{
        subAgents: Array<{
          id: string;
          projectId: string;
          code: string;
          role: string;
          status: string;
          taskTitle: string;
        }>;
      }>(peerId, "subagent.list", { includeArchived: false }),
    ]);

    const workers: RemotePeerWorkerSummaryDTO[] = (saRes.subAgents ?? []).map((sa) => ({
      id: sa.id,
      projectId: sa.projectId,
      code: sa.code,
      role: sa.role,
      status: sa.status,
      taskTitle: sa.taskTitle,
    }));

    const activeStatuses = ACTIVE_WORKER_STATUSES;
    const projects: RemotePeerProjectSummaryDTO[] = (projRes.projects ?? []).map((p) => {
      const pWorkers = workers.filter((w) => w.projectId === p.id);
      return {
        id: p.id,
        name: p.name,
        status: p.status,
        color: p.color,
        activeWorkers: pWorkers.filter((w) => activeStatuses.has(w.status)).length,
        totalWorkers: pWorkers.length,
      };
    });

    const snapshot: RemotePeerSnapshotDTO = {
      peerId: peer.id,
      hostId: peer.hostId,
      hostName: peer.hostName,
      status: rt.status,
      fetchedAt: Date.now(),
      projects,
      workers,
    };

    rt.snapshot = snapshot;
    rt.projectCount = projects.length;
    rt.activeWorkerCount = workers.filter((w) => activeStatuses.has(w.status)).length;
    this.touchPeerSeen(peer.id);
    this.emitPeersUpdated();
    return snapshot;
  }

  public async getPeerOverview(
    peerId: string,
    refresh = true,
  ): Promise<RemotePeerOverviewDTO> {
    const peer = this.store.get().peers.find((p) => p.id === peerId);
    if (!peer) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Remote peer not found: ${peerId}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    const rt = this.ensureRuntime(peer);
    if (!refresh && rt.overview) {
      return rt.overview;
    }

    // 1. Prefer authenticated LAN HTTP endpoint `/api/remote/overview` when available
    if (peer.lanUrl && peer.connectionMode !== "relay") {
      const t0 = performance.now();
      try {
        const res = await fetch(`${toHttpBaseUrl(peer.lanUrl)}/api/remote/overview`, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${peer.deviceToken}`,
          },
          signal: AbortSignal.timeout(this.rpcTimeoutMs),
        });
        const latencyMs = Math.max(0, Math.round(performance.now() - t0));
        if (res.status === 401 || res.status === 403) {
          this.markPeerOffline(peer, rt, `Unauthorized (HTTP ${res.status})`, true);
          throw new AnnaRpcError(
            "UNAUTHORIZED",
            `Remote peer rejected peerToken (HTTP ${res.status})`,
            JSON_RPC_ERRORS.UNAUTHORIZED,
          );
        }
        if (res.status === 200) {
          const data = (await res.json()) as {
            hostId?: string;
            hostName?: string;
            version?: string | null;
            uptimeMs?: number | null;
            pid?: number | null;
            projects?: RemotePeerProjectSummaryDTO[];
            workers?: RemotePeerWorkerSummaryDTO[];
            activeWorkersCount?: number;
          };
          const projects = Array.isArray(data.projects) ? data.projects : [];
          const workers = Array.isArray(data.workers) ? data.workers : [];
          const activeWorkersCount =
            typeof data.activeWorkersCount === "number"
              ? data.activeWorkersCount
              : workers.filter((w) => ACTIVE_WORKER_STATUSES.has(w.status)).length;
          if (typeof data.hostName === "string" && data.hostName.trim() && data.hostName.trim() !== peer.hostName) {
            this.updateStoredHostName(peer.id, data.hostName.trim());
          }
          const latestPeer = this.store.get().peers.find((p) => p.id === peer.id) ?? peer;
          const prevFp = this.runtimeFingerprint(latestPeer, rt);
          rt.status = "online";
          rt.activeTransport = "lan";
          rt.latencyMs = latencyMs;
          rt.lastError = null;
          if (typeof data.version === "string" && data.version.trim()) {
            rt.remoteVersion = data.version.trim();
          }
          rt.projectCount = projects.length;
          rt.activeWorkerCount = activeWorkersCount;
          this.touchPeerSeen(peer.id);

          const overview: RemotePeerOverviewDTO = {
            peerId: latestPeer.id,
            hostId: data.hostId || latestPeer.hostId,
            hostName: latestPeer.hostName,
            customName: latestPeer.customName?.trim() || null,
            status: rt.status,
            activeTransport: rt.activeTransport,
            fetchedAt: Date.now(),
            health: {
              ok: true,
              version: rt.remoteVersion,
              uptimeMs: typeof data.uptimeMs === "number" ? data.uptimeMs : null,
              latencyMs,
              pid: typeof data.pid === "number" ? data.pid : null,
            },
            projects,
            workers,
            activeWorkersCount,
          };
          rt.overview = overview;
          rt.snapshot = {
            peerId: overview.peerId,
            hostId: overview.hostId,
            hostName: overview.hostName,
            status: overview.status,
            fetchedAt: overview.fetchedAt,
            projects,
            workers,
          };
          if (this.runtimeFingerprint(latestPeer, rt) !== prevFp) {
            this.emitPeersUpdated();
          }
          return overview;
        }
        // Fall through to WS RPC when 404 (older remote annad) or fallback transport exists
        if (res.status !== 404 && !peer.relayUrl) {
          throw new AnnaRpcError(
            "CONFLICT",
            `Remote overview request failed (HTTP ${res.status})`,
            JSON_RPC_ERRORS.CONFLICT,
          );
        }
      } catch (err) {
        if (err instanceof AnnaRpcError && err.annaCode === "UNAUTHORIZED") {
          throw err;
        }
        if (peer.connectionMode === "lan" && !rt.ws) {
          const errMsg = err instanceof Error ? err.message : String(err);
          this.markPeerOffline(peer, rt, errMsg, false);
          throw new AnnaRpcError("CONFLICT", errMsg, JSON_RPC_ERRORS.CONFLICT);
        }
      }
    }

    // 2. Authenticated WS RPC fallback (Relay or older LAN daemon)
    const t0 = performance.now();
    await this.connectPeer(peerId);
    const [statusRes, projRes, saRes] = await Promise.all([
      this.callPeerRpc<{ version?: string; daemonVersion?: string; uptimeMs?: number; pid?: number }>(
        peerId,
        "system.status",
        {},
      ).catch(() => null),
      this.callPeerRpc<{ projects: Array<{ id: string; name: string; status: string; color?: string }> }>(
        peerId,
        "project.list",
        { includeArchived: false },
      ),
      this.callPeerRpc<{
        subAgents: Array<{
          id: string;
          projectId: string;
          code: string;
          role?: string;
          roleId?: string | null;
          agentRole?: string;
          status: string;
          taskTitle: string;
        }>;
      }>(peerId, "subagent.list", { includeArchived: false }),
    ]);
    const latencyMs = Math.max(0, Math.round(performance.now() - t0));

    const workers: RemotePeerWorkerSummaryDTO[] = (saRes.subAgents ?? []).map((sa) => ({
      id: sa.id,
      projectId: sa.projectId,
      code: sa.code,
      role: sa.role ?? sa.roleId ?? sa.agentRole ?? "worker",
      status: sa.status,
      taskTitle: sa.taskTitle,
    }));
    const projects: RemotePeerProjectSummaryDTO[] = (projRes.projects ?? []).map((p) => {
      const pWorkers = workers.filter((w) => w.projectId === p.id);
      return {
        id: p.id,
        name: p.name,
        status: p.status,
        color: p.color,
        activeWorkers: pWorkers.filter((w) => ACTIVE_WORKER_STATUSES.has(w.status)).length,
        totalWorkers: pWorkers.length,
      };
    });
    const activeWorkersCount = workers.filter((w) => ACTIVE_WORKER_STATUSES.has(w.status)).length;
    const latestPeer = this.store.get().peers.find((p) => p.id === peer.id) ?? peer;
    const version = statusRes?.version ?? statusRes?.daemonVersion ?? rt.remoteVersion;
    if (version) rt.remoteVersion = version;
    rt.latencyMs = latencyMs;
    rt.projectCount = projects.length;
    rt.activeWorkerCount = activeWorkersCount;
    this.touchPeerSeen(peer.id);

    const overview: RemotePeerOverviewDTO = {
      peerId: latestPeer.id,
      hostId: latestPeer.hostId,
      hostName: latestPeer.hostName,
      customName: latestPeer.customName?.trim() || null,
      status: rt.status,
      activeTransport: rt.activeTransport,
      fetchedAt: Date.now(),
      health: {
        ok: true,
        version: rt.remoteVersion,
        uptimeMs: typeof statusRes?.uptimeMs === "number" ? statusRes.uptimeMs : null,
        latencyMs,
        pid: typeof statusRes?.pid === "number" ? statusRes.pid : null,
      },
      projects,
      workers,
      activeWorkersCount,
    };
    rt.overview = overview;
    rt.snapshot = {
      peerId: overview.peerId,
      hostId: overview.hostId,
      hostName: overview.hostName,
      status: overview.status,
      fetchedAt: overview.fetchedAt,
      projects,
      workers,
    };
    this.emitPeersUpdated();
    return overview;
  }

  public async getPeerMainChat(input: {
    peerId: string;
    limit?: number;
    beforeSeqId?: number;
    refresh?: boolean;
  }): Promise<RemotePeerMainChatDTO> {
    const peer = this.store.get().peers.find((p) => p.id === input.peerId);
    if (!peer) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Remote peer not found: ${input.peerId}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    const rt = this.ensureRuntime(peer);
    if (!peer.deviceToken?.trim()) {
      return buildDegradedPeerMainChat(peer, rt.status, "Missing paired peerToken");
    }

    const limit = Math.min(200, Math.max(1, Math.floor(input.limit ?? 50)));
    const beforeSeqId =
      typeof input.beforeSeqId === "number" && input.beforeSeqId > 0
        ? Math.floor(input.beforeSeqId)
        : undefined;

    let lastErr = "No reachable transport for remote peer";

    // 1. Prefer authenticated LAN HTTP endpoint `GET /api/remote/main-chat`
    if (peer.lanUrl && peer.connectionMode !== "relay") {
      const t0 = performance.now();
      try {
        const qs = new URLSearchParams({ limit: String(limit) });
        if (beforeSeqId !== undefined) qs.set("beforeSeqId", String(beforeSeqId));
        const res = await fetch(`${toHttpBaseUrl(peer.lanUrl)}/api/remote/main-chat?${qs.toString()}`, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${peer.deviceToken}`,
          },
          signal: AbortSignal.timeout(this.rpcTimeoutMs),
        });
        const latencyMs = Math.max(0, Math.round(performance.now() - t0));
        if (res.status === 401 || res.status === 403) {
          const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
          const errMsg = errBody?.error ?? `Unauthorized (HTTP ${res.status})`;
          if (res.status === 401) {
            this.markPeerOffline(peer, rt, errMsg, true);
          }
          throw new AnnaRpcError(
            "UNAUTHORIZED",
            `Remote peer rejected peerToken (${errMsg})`,
            JSON_RPC_ERRORS.UNAUTHORIZED,
          );
        }
        if (res.status === 200) {
          const data = (await res.json()) as {
            ok?: boolean;
            hostId?: string;
            hostName?: string;
            version?: string | null;
            annaStatus?: AnnaStatus;
            busy?: boolean;
            queuedCount?: number;
            messages?: MessageDTO[];
            hasMore?: boolean;
          };
          if (typeof data.hostName === "string" && data.hostName.trim() && data.hostName.trim() !== peer.hostName) {
            this.updateStoredHostName(peer.id, data.hostName.trim());
          }
          const latestPeer = this.store.get().peers.find((p) => p.id === peer.id) ?? peer;
          const prevFp = this.runtimeFingerprint(latestPeer, rt);
          rt.status = "online";
          rt.activeTransport = "lan";
          rt.latencyMs = latencyMs;
          rt.lastError = null;
          if (typeof data.version === "string" && data.version.trim()) {
            rt.remoteVersion = data.version.trim();
          }
          const annaStatus: AnnaStatus =
            data.annaStatus === "running" || data.annaStatus === "paused" || data.annaStatus === "idle"
              ? data.annaStatus
              : data.busy
                ? "running"
                : "idle";
          rt.annaStatus = annaStatus;
          this.touchPeerSeen(peer.id);
          if (this.runtimeFingerprint(latestPeer, rt) !== prevFp) {
            this.emitPeersUpdated();
          }
          // Best-effort ensure WS stream is open so live `remote.peerMainChatEvent` deltas/messages arrive
          if (this.running && (!rt.ws || rt.ws.readyState !== WebSocket.OPEN) && !rt.connectPromise) {
            void this.connectPeer(peer.id).catch(() => {});
          }
          return {
            peerId: latestPeer.id,
            hostId: data.hostId || latestPeer.hostId,
            hostName: latestPeer.hostName,
            customName: latestPeer.customName?.trim() || null,
            status: rt.status,
            activeTransport: rt.activeTransport,
            ok: true,
            degraded: false,
            error: null,
            fetchedAt: Date.now(),
            latencyMs,
            annaStatus,
            busy: Boolean(data.busy ?? annaStatus === "running"),
            queuedCount: typeof data.queuedCount === "number" ? data.queuedCount : 0,
            messages: Array.isArray(data.messages) ? data.messages : [],
            hasMore: Boolean(data.hasMore),
          };
        }
        if (res.status !== 404) {
          lastErr = `HTTP ${res.status}`;
          if (peer.connectionMode === "lan" && !peer.relayUrl) {
            this.markPeerOffline(peer, rt, lastErr, false);
            return buildDegradedPeerMainChat(peer, "offline", lastErr);
          }
        }
      } catch (err) {
        if (err instanceof AnnaRpcError && err.annaCode === "UNAUTHORIZED") {
          throw err;
        }
        lastErr = err instanceof Error ? err.message : String(err);
        if (peer.connectionMode === "lan" && !peer.relayUrl && (!rt.ws || rt.ws.readyState !== WebSocket.OPEN)) {
          this.markPeerOffline(peer, rt, lastErr, false);
          return buildDegradedPeerMainChat(peer, "offline", lastErr);
        }
      }
    }

    // 2. Authenticated WS RPC fallback (Relay or older LAN daemon without /api/remote/main-chat)
    const t0 = performance.now();
    try {
      await this.connectPeer(peer.id);
      const [histRes, sysStatus] = await Promise.all([
        this.callPeerRpc<{ messages?: MessageDTO[]; hasMore?: boolean }>(peer.id, "chat.history", {
          channel: "anna",
          limit,
          ...(beforeSeqId !== undefined ? { beforeSeqId } : {}),
        }),
        this.callPeerRpc<{
          version?: string;
          daemonVersion?: string;
          annaStatus?: AnnaStatus;
          activeTurns?: number;
        }>(peer.id, "system.status", {}).catch(() => null),
      ]);
      const latencyMs = Math.max(0, Math.round(performance.now() - t0));
      const latestPeer = this.store.get().peers.find((p) => p.id === peer.id) ?? peer;
      const ver = sysStatus?.version ?? sysStatus?.daemonVersion;
      if (ver) rt.remoteVersion = ver;
      const annaStatus: AnnaStatus =
        sysStatus?.annaStatus === "running" ||
        sysStatus?.annaStatus === "paused" ||
        sysStatus?.annaStatus === "idle"
          ? sysStatus.annaStatus
          : rt.annaStatus;
      rt.annaStatus = annaStatus;
      rt.latencyMs = latencyMs;
      this.touchPeerSeen(peer.id);
      return {
        peerId: latestPeer.id,
        hostId: latestPeer.hostId,
        hostName: latestPeer.hostName,
        customName: latestPeer.customName?.trim() || null,
        status: rt.status,
        activeTransport: rt.activeTransport,
        ok: true,
        degraded: false,
        error: null,
        fetchedAt: Date.now(),
        latencyMs,
        annaStatus,
        busy: annaStatus === "running",
        queuedCount: 0,
        messages: Array.isArray(histRes?.messages) ? histRes.messages : [],
        hasMore: Boolean(histRes?.hasMore),
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.markPeerOffline(peer, rt, errMsg || lastErr, false);
      return buildDegradedPeerMainChat(peer, "offline", errMsg || lastErr);
    }
  }

  public async getPeerBriefing(input?: {
    peerId?: string;
    refresh?: boolean;
    timeoutMs?: number;
    includeAllPeers?: boolean;
  }): Promise<RemotePeerBriefingResultDTO> {
    const effectiveTimeoutMs = Math.min(
      5_000,
      Math.max(200, Math.floor(input?.timeoutMs ?? Math.min(2_500, this.probeTimeoutMs))),
    );
    const refresh = input?.refresh !== false;

    if (input?.peerId) {
      const peer = this.store.get().peers.find((p) => p.id === input.peerId);
      if (!peer) {
        throw new AnnaRpcError(
          "NOT_FOUND",
          `Remote peer not found: ${input.peerId}`,
          JSON_RPC_ERRORS.NOT_FOUND,
        );
      }
      const briefing = await this.fetchSinglePeerBriefing(peer, {
        refresh,
        timeoutMs: effectiveTimeoutMs,
      });
      return {
        briefing,
        peers: [briefing],
        fetchedAt: Date.now(),
      };
    }

    const allPeers = this.store.get().peers;
    const targetPeers = input?.includeAllPeers
      ? allPeers
      : allPeers.filter((p) => normalizeRemotePeerDisplayPrefs(p.displayPrefs).mergeBriefing);

    if (targetPeers.length === 0) {
      return {
        briefing: null,
        peers: [],
        fetchedAt: Date.now(),
      };
    }

    const results = await Promise.all(
      targetPeers.map((peer) =>
        this.fetchSinglePeerBriefing(peer, {
          refresh,
          timeoutMs: effectiveTimeoutMs,
        }),
      ),
    );
    return {
      briefing: results[0] ?? null,
      peers: results,
      fetchedAt: Date.now(),
    };
  }

  private async fetchSinglePeerBriefing(
    peer: StoredRemotePeer,
    opts: { refresh: boolean; timeoutMs: number },
  ): Promise<RemotePeerBriefingDTO> {
    const rt = this.ensureRuntime(peer);
    if (!opts.refresh && rt.briefing) {
      return rt.briefing;
    }
    if (!peer.deviceToken?.trim()) {
      return buildDegradedPeerBriefing(peer, rt.status, "Missing paired peerToken");
    }

    const deadline = Date.now() + opts.timeoutMs;
    let lastErr = "No reachable transport for remote peer";

    // 1. Prefer authenticated LAN HTTP endpoint `GET /api/remote/briefing` with strict timeout
    if (peer.lanUrl && peer.connectionMode !== "relay") {
      const t0 = performance.now();
      try {
        const res = await fetch(`${toHttpBaseUrl(peer.lanUrl)}/api/remote/briefing`, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${peer.deviceToken}`,
          },
          signal: AbortSignal.timeout(opts.timeoutMs),
        });
        const latencyMs = Math.max(0, Math.round(performance.now() - t0));
        if (res.status === 401 || res.status === 403) {
          const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
          const errMsg = errBody?.error ?? `Unauthorized (HTTP ${res.status})`;
          if (res.status === 401) {
            this.markPeerOffline(peer, rt, errMsg, true);
          }
          rt.briefing = null;
          return buildDegradedPeerBriefing(peer, res.status === 401 ? "offline" : rt.status, errMsg);
        }
        if (res.status === 200) {
          const data = (await res.json()) as {
            hostId?: string;
            hostName?: string;
            version?: string | null;
            activeCards?: RemotePeerBriefingCardDTO[];
            pendingReleases?: RemotePeerPendingReleaseDTO[];
            counts?: RemotePeerBriefingCountsDTO;
          };
          if (typeof data.hostName === "string" && data.hostName.trim() && data.hostName.trim() !== peer.hostName) {
            this.updateStoredHostName(peer.id, data.hostName.trim());
          }
          const latestPeer = this.store.get().peers.find((p) => p.id === peer.id) ?? peer;
          const prevFp = this.runtimeFingerprint(latestPeer, rt);
          rt.status = "online";
          rt.activeTransport = "lan";
          rt.latencyMs = latencyMs;
          rt.lastError = null;
          if (typeof data.version === "string" && data.version.trim()) {
            rt.remoteVersion = data.version.trim();
          }
          this.touchPeerSeen(peer.id);

          const activeCards = Array.isArray(data.activeCards) ? data.activeCards : [];
          const pendingReleases = Array.isArray(data.pendingReleases) ? data.pendingReleases : [];
          const counts: RemotePeerBriefingCountsDTO = data.counts ?? {
            running: activeCards.filter((c) => c.status === "running").length,
            review: activeCards.filter((c) => c.status === "review").length,
            failed: activeCards.filter((c) => c.status === "failed").length,
            blocked: activeCards.filter((c) => c.status === "blocked").length,
            waiting: activeCards.filter((c) => c.status === "waiting").length,
            pendingReleaseProjects: pendingReleases.length,
            pendingReleaseCards: pendingReleases.reduce((sum, p) => sum + p.pendingCardCount, 0),
          };
          const customName = latestPeer.customName?.trim() || null;
          const displayName = customName || latestPeer.hostName;
          const briefing: RemotePeerBriefingDTO = {
            peerId: latestPeer.id,
            hostId: data.hostId || latestPeer.hostId,
            hostName: latestPeer.hostName,
            customName,
            displayName,
            groupLabel: formatRemotePeerBriefingGroupLabel(displayName),
            status: rt.status,
            activeTransport: rt.activeTransport,
            ok: true,
            degraded: false,
            error: null,
            fetchedAt: Date.now(),
            latencyMs,
            activeCards,
            pendingReleases,
            counts,
          };
          rt.briefing = briefing;
          if (this.runtimeFingerprint(latestPeer, rt) !== prevFp) {
            this.emitPeersUpdated();
          }
          return briefing;
        }
        if (res.status !== 404) {
          lastErr = `HTTP ${res.status}`;
          if (peer.connectionMode === "lan" && !peer.relayUrl) {
            rt.briefing = null;
            return buildDegradedPeerBriefing(peer, "offline", lastErr);
          }
        }
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
        if (peer.connectionMode === "lan" && !peer.relayUrl) {
          this.markPeerOffline(peer, rt, lastErr, false);
          rt.briefing = null;
          return buildDegradedPeerBriefing(peer, "offline", lastErr);
        }
      }
    }

    // 2. Bounded WS RPC fallback (Relay or older LAN daemon without /api/remote/briefing)
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 50) {
      this.markPeerOffline(peer, rt, lastErr, false);
      rt.briefing = null;
      return buildDegradedPeerBriefing(peer, "offline", lastErr);
    }

    const t0 = performance.now();
    try {
      const wsBudget = Math.max(100, remainingMs);
      if (!rt.ws || rt.ws.readyState !== WebSocket.OPEN) {
        await Promise.race([
          this.connectPeer(peer.id),
          new Promise<never>((_, reject) => {
            const t = setTimeout(() => reject(new Error(`Remote briefing timeout (${opts.timeoutMs}ms)`)), wsBudget);
            t.unref?.();
          }),
        ]);
      }
      const rpcBudget = Math.max(100, deadline - Date.now());
      const [projRes, cardsRes, relRes] = await Promise.all([
        this.callPeerRpc<{ projects?: ProjectSummaryDTO[] }>(
          peer.id,
          "project.list",
          { includeArchived: false },
          rpcBudget,
        ),
        this.callPeerRpc<{ cards?: TaskCardDTO[] }>(
          peer.id,
          "taskCard.list",
          { statuses: [...REMOTE_BRIEFING_FETCH_STATUSES], limit: 200 },
          rpcBudget,
        ),
        this.callPeerRpc<{ releases?: ReleaseDTO[] }>(
          peer.id,
          "release.list",
          { limit: 50 },
          rpcBudget,
        ).catch(() => ({ releases: [] as ReleaseDTO[] })),
      ]);
      const latencyMs = Math.max(0, Math.round(performance.now() - t0));
      const payload = buildLocalRemoteBriefingPayload({
        projects: Array.isArray(projRes?.projects) ? projRes.projects : [],
        cards: Array.isArray(cardsRes?.cards) ? cardsRes.cards : [],
        releases: Array.isArray(relRes?.releases) ? relRes.releases : [],
      });
      const latestPeer = this.store.get().peers.find((p) => p.id === peer.id) ?? peer;
      rt.latencyMs = latencyMs;
      this.touchPeerSeen(peer.id);
      const customName = latestPeer.customName?.trim() || null;
      const displayName = customName || latestPeer.hostName;
      const briefing: RemotePeerBriefingDTO = {
        peerId: latestPeer.id,
        hostId: latestPeer.hostId,
        hostName: latestPeer.hostName,
        customName,
        displayName,
        groupLabel: formatRemotePeerBriefingGroupLabel(displayName),
        status: rt.status,
        activeTransport: rt.activeTransport,
        ok: true,
        degraded: false,
        error: null,
        fetchedAt: Date.now(),
        latencyMs,
        ...payload,
      };
      rt.briefing = briefing;
      return briefing;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.markPeerOffline(peer, rt, errMsg || lastErr, false);
      rt.briefing = null;
      return buildDegradedPeerBriefing(peer, "offline", errMsg || lastErr);
    }
  }

  public async sendPrompt(input: {
    peerId: string;
    prompt: string;
    projectId?: string;
    subAgentId?: string;
    channel?: "anna" | "project" | "sub_agent";
    deliveryMode?: "queue" | "steer";
  }): Promise<RemotePeerPromptResultDTO> {
    const peer = this.store.get().peers.find((p) => p.id === input.peerId);
    if (!peer) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Remote peer not found: ${input.peerId}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    const rt = this.ensureRuntime(peer);
    if (!peer.deviceToken?.trim()) {
      return {
        ok: false,
        peerId: peer.id,
        hostId: peer.hostId,
        hostName: peer.hostName,
        error: "Missing paired peerToken",
      };
    }

    const channel =
      input.channel ?? (input.subAgentId ? "sub_agent" : input.projectId ? "project" : "anna");

    // 1. Prefer authenticated HTTP POST /api/remote/prompt when LAN URL is enabled
    if (peer.lanUrl && peer.connectionMode !== "relay") {
      try {
        const res = await fetch(`${toHttpBaseUrl(peer.lanUrl)}/api/remote/prompt`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${peer.deviceToken}`,
          },
          body: JSON.stringify({
            prompt: input.prompt,
            ...(input.projectId ? { projectId: input.projectId } : {}),
            ...(input.subAgentId ? { subAgentId: input.subAgentId } : {}),
            channel,
            ...(input.deliveryMode ? { deliveryMode: input.deliveryMode } : {}),
          }),
          signal: AbortSignal.timeout(this.rpcTimeoutMs),
        });
        if (res.status === 401 || res.status === 403) {
          const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
          const errMsg = errBody?.error ?? `Unauthorized (HTTP ${res.status})`;
          this.markPeerOffline(peer, rt, errMsg, true);
          return {
            ok: false,
            peerId: peer.id,
            hostId: peer.hostId,
            hostName: peer.hostName,
            error: errMsg,
          };
        }
        if (res.ok) {
          const body = (await res.json().catch(() => ({}))) as {
            ok?: boolean;
            turnId?: string | null;
            queued?: boolean;
            replyPreview?: string | null;
            error?: string | null;
          };
          if (body.ok === false) {
            return {
              ok: false,
              peerId: peer.id,
              hostId: peer.hostId,
              hostName: peer.hostName,
              error: body.error ?? "Remote prompt rejected",
            };
          }
          this.touchPeerSeen(peer.id);
          return {
            ok: true,
            peerId: peer.id,
            hostId: peer.hostId,
            hostName: peer.hostName,
            turnId: body.turnId ?? null,
            queued: Boolean(body.queued),
            replyPreview: body.replyPreview ?? null,
            error: null,
          };
        }
        if (res.status !== 404) {
          const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
          return {
            ok: false,
            peerId: peer.id,
            hostId: peer.hostId,
            hostName: peer.hostName,
            error: errBody?.error ?? `HTTP ${res.status}`,
          };
        }
      } catch (err) {
        if (peer.connectionMode === "lan" && !peer.relayUrl) {
          const errMsg = err instanceof Error ? err.message : String(err);
          this.markPeerOffline(peer, rt, errMsg, false);
          return {
            ok: false,
            peerId: peer.id,
            hostId: peer.hostId,
            hostName: peer.hostName,
            error: errMsg,
          };
        }
      }
    }

    // 2. Fallback to authenticated WS `chat.send` (Relay or legacy LAN daemon)
    try {
      await this.connectPeer(peer.id);
      const remoteResult = await this.callPeerRpc<{
        turnId?: string | null;
        queued?: unknown;
        message?: { contentMd?: string } | null;
      }>(peer.id, "chat.send", {
        channel,
        projectId: input.projectId,
        subAgentId: input.subAgentId,
        text: input.prompt,
        deliveryMode: input.deliveryMode,
      });
      this.touchPeerSeen(peer.id);
      const replyPreview =
        typeof remoteResult?.message?.contentMd === "string"
          ? remoteResult.message.contentMd.slice(0, 240)
          : null;
      return {
        ok: true,
        peerId: peer.id,
        hostId: peer.hostId,
        hostName: peer.hostName,
        turnId: remoteResult?.turnId ?? null,
        queued: Boolean(remoteResult?.queued),
        replyPreview,
        error: null,
      };
    } catch (err) {
      return {
        ok: false,
        peerId: peer.id,
        hostId: peer.hostId,
        hostName: peer.hostName,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public async proxyCommand(input: {
    peerId: string;
    method: string;
    params?: Record<string, unknown>;
  }): Promise<RemotePeerProxyCommandResultDTO> {
    const peer = this.store.get().peers.find((p) => p.id === input.peerId);
    if (!peer) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Remote peer not found: ${input.peerId}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    if (!PROXY_ALLOWLIST_SET.has(input.method)) {
      throw new AnnaRpcError(
        "FORBIDDEN",
        `RPC method is not permitted for cross-host proxy: ${input.method}`,
        JSON_RPC_ERRORS.FORBIDDEN,
      );
    }
    const rt = this.ensureRuntime(peer);

    if (peer.lanUrl && peer.connectionMode !== "relay") {
      try {
        const res = await fetch(`${toHttpBaseUrl(peer.lanUrl)}/api/remote/rpc`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${peer.deviceToken}`,
          },
          body: JSON.stringify({
            method: input.method,
            params: input.params ?? {},
          }),
          signal: AbortSignal.timeout(this.rpcTimeoutMs),
        });
        if (res.status === 401 || res.status === 403) {
          const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
          const errMsg = errBody?.error ?? `Unauthorized (HTTP ${res.status})`;
          if (res.status === 401) {
            this.markPeerOffline(peer, rt, errMsg, true);
          }
          return {
            ok: false,
            peerId: peer.id,
            hostId: peer.hostId,
            hostName: peer.hostName,
            method: input.method,
            error: errMsg,
          };
        }
        if (res.ok) {
          const body = (await res.json().catch(() => ({}))) as {
            ok?: boolean;
            result?: unknown;
            error?: string | null;
          };
          this.touchPeerSeen(peer.id);
          return {
            ok: body.ok !== false,
            peerId: peer.id,
            hostId: peer.hostId,
            hostName: peer.hostName,
            method: input.method,
            result: body.result,
            error: body.error ?? null,
          };
        }
        if (res.status !== 404) {
          const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
          return {
            ok: false,
            peerId: peer.id,
            hostId: peer.hostId,
            hostName: peer.hostName,
            method: input.method,
            error: errBody?.error ?? `HTTP ${res.status}`,
          };
        }
      } catch (err) {
        if (peer.connectionMode === "lan" && !peer.relayUrl) {
          return {
            ok: false,
            peerId: peer.id,
            hostId: peer.hostId,
            hostName: peer.hostName,
            method: input.method,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }
    }

    try {
      await this.connectPeer(peer.id);
      const result = await this.callPeerRpc(peer.id, input.method, input.params ?? {});
      this.touchPeerSeen(peer.id);
      return {
        ok: true,
        peerId: peer.id,
        hostId: peer.hostId,
        hostName: peer.hostName,
        method: input.method,
        result,
        error: null,
      };
    } catch (err) {
      return {
        ok: false,
        peerId: peer.id,
        hostId: peer.hostId,
        hostName: peer.hostName,
        method: input.method,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public async sendToPeer(input: {
    peerId: string;
    text: string;
    channel?: "anna" | "project" | "sub_agent";
    projectId?: string;
    subAgentId?: string;
    deliveryMode?: "queue" | "steer";
  }): Promise<RemotePeerSendResultDTO> {
    const peer = this.store.get().peers.find((p) => p.id === input.peerId);
    if (!peer) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Remote peer not found: ${input.peerId}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }

    await this.connectPeer(peer.id);
    const channel = input.channel ?? "anna";
    const remoteResult = await this.callPeerRpc(peer.id, "chat.send", {
      channel,
      projectId: input.projectId,
      subAgentId: input.subAgentId,
      text: input.text,
      deliveryMode: input.deliveryMode,
    });
    this.touchPeerSeen(peer.id);

    return {
      peerId: peer.id,
      hostId: peer.hostId,
      hostName: peer.hostName,
      ok: true,
      channel,
      projectId: input.projectId,
      subAgentId: input.subAgentId,
      remoteResult,
    };
  }

  public async callPeerRpc<T = unknown>(
    peerId: string,
    method: string,
    params: unknown = {},
    timeoutOverrideMs?: number,
  ): Promise<T> {
    const rt = this.runtimes.get(peerId);
    if (!rt || !rt.ws || rt.ws.readyState !== WebSocket.OPEN) {
      throw new AnnaRpcError(
        "CONFLICT",
        `Remote peer ${peerId} is not connected`,
        JSON_RPC_ERRORS.CONFLICT,
      );
    }

    const id = ++rt.rpcSeq;
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params,
    });
    const effectiveTimeoutMs = timeoutOverrideMs ?? this.rpcTimeoutMs;

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        rt.pendingRpcs.delete(id);
        reject(
          new AnnaRpcError(
            "INTERNAL_ERROR",
            `Remote RPC timeout (${method}) on peer ${peerId}`,
            JSON_RPC_ERRORS.INTERNAL_ERROR,
          ),
        );
      }, effectiveTimeoutMs);
      timer.unref?.();

      rt.pendingRpcs.set(id, {
        resolve: resolve as (val: unknown) => void,
        reject,
        timer,
      });

      try {
        rt.ws!.send(payload);
      } catch (err) {
        clearTimeout(timer);
        rt.pendingRpcs.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private async exchangePairingWithRemote(input: {
    hostId: string;
    lanUrl: string | null;
    relayUrl: string | null;
    pairingCode: string;
    connectionMode: RemotePeerConnectionMode;
  }): Promise<PairingExchangeResultDTO> {
    const localCfg = this.store.get();
    const localHostName = localCfg.hostName;
    const localClientId = `devid_desktop_${localCfg.hostId}`;
    const attempts: Array<{ url: string; body: Record<string, unknown> }> = [];

    if (input.lanUrl && input.connectionMode !== "relay") {
      attempts.push({
        url: `${toHttpBaseUrl(input.lanUrl)}/api/remote/pair`,
        body: {
          pairingCode: input.pairingCode,
          deviceName: localHostName,
          deviceType: "desktop",
          clientId: localClientId,
        },
      });
    }
    if (input.relayUrl && input.connectionMode !== "lan" && input.hostId) {
      attempts.push({
        url: `${toHttpBaseUrl(input.relayUrl)}/pair`,
        body: {
          hostId: input.hostId,
          pairingCode: input.pairingCode,
          deviceName: localHostName,
          deviceType: "desktop",
          clientId: localClientId,
        },
      });
    }

    if (attempts.length === 0) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        "Pairing exchange requires lanUrl, or both relayUrl and hostId",
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }

    let lastErr = "Pairing exchange failed";
    for (const attempt of attempts) {
      try {
        const res = await fetch(attempt.url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(attempt.body),
        });
        if (res.ok) {
          return (await res.json()) as PairingExchangeResultDTO;
        }
        const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
        lastErr = errBody?.error ?? `HTTP ${res.status}`;
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }

    throw new AnnaRpcError("UNAUTHORIZED", lastErr, JSON_RPC_ERRORS.UNAUTHORIZED);
  }

  private async doConnectPeer(peer: StoredRemotePeer, rt: PeerRuntime): Promise<void> {
    rt.status = "connecting";
    rt.lastError = null;
    this.emitPeersUpdated();

    const localHostName = this.store.get().hostName;
    const transports: Array<{ kind: "lan" | "relay"; url: string }> = [];

    if (peer.lanUrl && peer.connectionMode !== "relay") {
      const baseWs = toWsBaseUrl(peer.lanUrl);
      const wsEndpoint = baseWs.endsWith("/ws") ? baseWs : `${baseWs}/ws`;
      transports.push({
        kind: "lan",
        url: `${wsEndpoint}?token=${encodeURIComponent(peer.deviceToken)}`,
      });
    }
    if (peer.relayUrl && peer.connectionMode !== "lan") {
      const baseWs = toWsBaseUrl(peer.relayUrl);
      const params = new URLSearchParams({
        hostId: peer.hostId,
        deviceToken: peer.deviceToken,
        clientType: "desktop",
        deviceName: localHostName,
      });
      transports.push({
        kind: "relay",
        url: `${baseWs}/client?${params.toString()}`,
      });
    }

    let lastErr = "No reachable transport for remote peer";
    for (const transport of transports) {
      try {
        const t0 = performance.now();
        const ws = await this.openPeerSocket(transport.url, Math.min(6000, this.rpcTimeoutMs));
        rt.ws = ws;
        rt.activeTransport = transport.kind;
        rt.status = "online";
        rt.latencyMs = Math.max(0, Math.round(performance.now() - t0));
        rt.lastError = null;

        ws.onmessage = (ev) => {
          const raw =
            typeof ev.data === "string"
              ? ev.data
              : Buffer.from(ev.data as ArrayBuffer).toString("utf8");
          this.handlePeerMessage(peer.id, rt, raw);
        };

        ws.onclose = (ev) => {
          if (rt.ws !== ws) return;
          rt.ws = null;
          rt.status = "offline";
          rt.activeTransport = null;
          rt.latencyMs = null;
          rt.lastError = ev.reason || null;
          for (const pending of rt.pendingRpcs.values()) {
            clearTimeout(pending.timer);
            pending.reject(new Error(`Peer ${peer.id} disconnected`));
          }
          rt.pendingRpcs.clear();
          this.emitPeersUpdated();
        };

        // Hydrate remote host name & daemon version via lightweight remote.getConfig + system.status
        try {
          const [cfg, sysStatus] = await Promise.all([
            this.callPeerRpc<{ config?: { hostName?: string; hostId?: string } }>(
              peer.id,
              "remote.getConfig",
              {},
              Math.min(this.probeTimeoutMs, this.rpcTimeoutMs),
            ).catch(() => null),
            this.callPeerRpc<{ version?: string; runningWorkers?: unknown[] }>(
              peer.id,
              "system.status",
              {},
              Math.min(this.probeTimeoutMs, this.rpcTimeoutMs),
            ).catch(() => null),
          ]);
          if (cfg?.config?.hostName && cfg.config.hostName !== peer.hostName) {
            this.updateStoredHostName(peer.id, cfg.config.hostName);
          }
          if (typeof sysStatus?.version === "string" && sysStatus.version.trim()) {
            rt.remoteVersion = sysStatus.version.trim();
          }
          if (Array.isArray(sysStatus?.runningWorkers)) {
            rt.activeWorkerCount = sysStatus.runningWorkers.length;
          }
        } catch {
          // non-fatal
        }

        this.touchPeerSeen(peer.id);
        this.emitPeersUpdated();
        return;
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }

    rt.status = "offline";
    rt.activeTransport = null;
    rt.latencyMs = null;
    rt.lastError = lastErr;
    this.emitPeersUpdated();
    throw new AnnaRpcError("CONFLICT", lastErr, JSON_RPC_ERRORS.CONFLICT);
  }

  private probePeer(
    peerId: string,
    options: { explicitPing: boolean },
  ): Promise<RemotePeerPingResultDTO> {
    const peer = this.store.get().peers.find((p) => p.id === peerId);
    if (!peer) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Remote peer not found: ${peerId}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    const rt = this.ensureRuntime(peer);
    if (rt.probeInFlight) {
      return rt.probeInFlight;
    }
    rt.probeInFlight = this.doProbePeer(peer, rt, options).finally(() => {
      rt.probeInFlight = null;
    });
    return rt.probeInFlight;
  }

  private async doProbePeer(
    peer: StoredRemotePeer,
    rt: PeerRuntime,
    options: { explicitPing: boolean },
  ): Promise<RemotePeerPingResultDTO> {
    const prevFp = this.runtimeFingerprint(peer, rt);
    const wasOffline =
      rt.status === "offline" || rt.status === "disconnected" || rt.status === "error";

    if (options.explicitPing && wasOffline) {
      rt.status = "reconnecting";
      rt.lastError = null;
      this.emitPeersUpdated();
    }

    let lastErr = "No reachable transport for remote peer";

    // Strategy A: Lightweight authenticated HTTP /health probe for LAN peers (timeout <= 3s)
    if (peer.lanUrl && peer.connectionMode !== "relay") {
      const t0 = performance.now();
      try {
        const res = await fetch(`${toHttpBaseUrl(peer.lanUrl)}/health`, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${peer.deviceToken}`,
          },
          signal: AbortSignal.timeout(this.probeTimeoutMs),
        });
        const latencyMs = Math.max(0, Math.round(performance.now() - t0));

        if (res.status === 401 || res.status === 403) {
          lastErr = `Unauthorized (HTTP ${res.status})`;
          this.markPeerOffline(peer, rt, lastErr, true);
          const latestPeer = this.store.get().peers.find((p) => p.id === peer.id) ?? peer;
          return {
            peer: this.toPeerDto(latestPeer),
            ok: false,
            latencyMs: null,
            error: lastErr,
          };
        }

        if (res.status === 200) {
          const body = (await res.json().catch(() => null)) as {
            ok?: boolean;
            version?: string;
            activeWorkersCount?: number;
            activeWorkerCount?: number;
            projectCount?: number;
            hostName?: string;
          } | null;

          if (body && body.ok === false) {
            lastErr = "Remote daemon is stopping";
          } else {
            if (wasOffline && !options.explicitPing) {
              rt.status = "reconnecting";
              rt.lastError = null;
              this.emitPeersUpdated();
            }

            if (
              typeof body?.hostName === "string" &&
              body.hostName.trim() &&
              body.hostName.trim() !== peer.hostName
            ) {
              this.updateStoredHostName(peer.id, body.hostName.trim());
            }

            rt.status = "online";
            rt.activeTransport = "lan";
            rt.latencyMs = latencyMs;
            rt.lastError = null;
            if (typeof body?.version === "string" && body.version.trim()) {
              rt.remoteVersion = body.version.trim();
            }
            if (typeof body?.activeWorkersCount === "number") {
              rt.activeWorkerCount = body.activeWorkersCount;
            } else if (typeof body?.activeWorkerCount === "number") {
              rt.activeWorkerCount = body.activeWorkerCount;
            }
            if (typeof body?.projectCount === "number") {
              rt.projectCount = body.projectCount;
            }
            this.touchPeerSeen(peer.id);

            const latestPeer = this.store.get().peers.find((p) => p.id === peer.id) ?? peer;
            const nextFp = this.runtimeFingerprint(latestPeer, rt);
            if (options.explicitPing || wasOffline || nextFp !== prevFp) {
              this.emitPeersUpdated();
            }
            return {
              peer: this.toPeerDto(latestPeer),
              ok: true,
              latencyMs,
              error: null,
            };
          }
        } else {
          lastErr = `HTTP ${res.status}`;
        }
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }

    // Strategy B: Authenticated WS probe (Relay mode or LAN->Relay fallback)
    if (peer.relayUrl && peer.connectionMode !== "lan") {
      const t0 = performance.now();
      try {
        if (!rt.ws || rt.ws.readyState !== WebSocket.OPEN) {
          if (wasOffline && !options.explicitPing) {
            rt.status = "reconnecting";
            rt.lastError = null;
            this.emitPeersUpdated();
          }
          await this.connectPeer(peer.id);
        }
        const sysStatus = await this.callPeerRpc<{
          version?: string;
          daemonVersion?: string;
          runningWorkers?: unknown[];
        }>(peer.id, "system.status", {}, this.probeTimeoutMs);
        const latencyMs = Math.max(0, Math.round(performance.now() - t0));

        rt.status = "online";
        rt.latencyMs = latencyMs;
        rt.lastError = null;
        const ver = sysStatus?.version ?? sysStatus?.daemonVersion;
        if (typeof ver === "string" && ver.trim()) {
          rt.remoteVersion = ver.trim();
        }
        if (Array.isArray(sysStatus?.runningWorkers)) {
          rt.activeWorkerCount = sysStatus.runningWorkers.length;
        }
        this.touchPeerSeen(peer.id);

        const latestPeer = this.store.get().peers.find((p) => p.id === peer.id) ?? peer;
        const nextFp = this.runtimeFingerprint(latestPeer, rt);
        if (options.explicitPing || wasOffline || nextFp !== prevFp) {
          this.emitPeersUpdated();
        }
        return {
          peer: this.toPeerDto(latestPeer),
          ok: true,
          latencyMs,
          error: null,
        };
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }

    // All probes failed -> mark offline (emit broadcast only if state changed or explicit ping)
    this.markPeerOffline(peer, rt, lastErr, true, options.explicitPing, prevFp);
    const latestPeer = this.store.get().peers.find((p) => p.id === peer.id) ?? peer;
    return {
      peer: this.toPeerDto(latestPeer),
      ok: false,
      latencyMs: null,
      error: lastErr,
    };
  }

  private markPeerOffline(
    peer: StoredRemotePeer,
    rt: PeerRuntime,
    errorMsg: string,
    closeSocket: boolean,
    forceEmit = false,
    prevFpOverride?: string,
  ): void {
    const prevFp = prevFpOverride ?? this.runtimeFingerprint(peer, rt);
    if (closeSocket && rt.ws) {
      const sock = rt.ws;
      rt.ws = null;
      for (const pending of rt.pendingRpcs.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error(errorMsg));
      }
      rt.pendingRpcs.clear();
      try {
        sock.close(1000, "Peer offline");
      } catch {
        // ignore
      }
    }
    rt.status = "offline";
    rt.activeTransport = null;
    rt.latencyMs = null;
    rt.lastError = errorMsg;
    const nextFp = this.runtimeFingerprint(peer, rt);
    if (forceEmit || nextFp !== prevFp) {
      this.emitPeersUpdated();
    }
  }

  private updateStoredHostName(peerId: string, hostName: string): void {
    this.store.update((draft) => {
      const target = draft.peers.find((p) => p.id === peerId);
      if (target) target.hostName = hostName;
    });
  }

  private runtimeFingerprint(peer: StoredRemotePeer, rt: PeerRuntime): string {
    const prefs = normalizeRemotePeerDisplayPrefs(peer.displayPrefs);
    return JSON.stringify([
      peer.hostName,
      peer.customName ?? null,
      prefs.onlyMainChat,
      prefs.mergeBriefing,
      prefs.displayTarget,
      rt.status,
      rt.activeTransport,
      rt.remoteVersion,
      rt.projectCount,
      rt.activeWorkerCount,
      rt.lastError,
      rt.latencyMs !== null,
    ]);
  }

  private openPeerSocket(url: string, timeoutMs: number): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(url);
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error(`Timed out connecting to ${url}`));
      }, timeoutMs);
      timer.unref?.();

      ws.onopen = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ws);
      };
      ws.onerror = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Failed to connect to ${url}`));
      };
      ws.onclose = (ev) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(ev.reason || `Connection closed (${ev.code})`));
      };
    });
  }

  private handlePeerMessage(peerId: string, rt: PeerRuntime, raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    // JSON-RPC response
    if (typeof msg.id === "number" && rt.pendingRpcs.has(msg.id)) {
      const pending = rt.pendingRpcs.get(msg.id)!;
      rt.pendingRpcs.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error && typeof msg.error === "object") {
        const errObj = msg.error as { message?: string; code?: number };
        pending.reject(
          new AnnaRpcError(
            "INTERNAL_ERROR",
            errObj.message ?? "Remote RPC error",
            errObj.code ?? JSON_RPC_ERRORS.INTERNAL_ERROR,
          ),
        );
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    // Remote anna.event notification: keep peer lastSeen fresh & forward live main chat / briefing hints
    if (msg.method === "anna.event") {
      this.touchPeerSeen(peerId);
      const evt = msg.params as { type?: string; payload?: Record<string, unknown> } | undefined;
      if (evt && typeof evt.type === "string" && evt.payload && typeof evt.payload === "object") {
        this.forwardRemotePeerEvent(peerId, rt, evt.type, evt.payload);
      }
    }
  }

  private forwardRemotePeerEvent(
    peerId: string,
    rt: PeerRuntime,
    eventType: string,
    payload: Record<string, unknown>,
  ): void {
    const peer = this.store.get().peers.find((p) => p.id === peerId);
    if (!peer) return;

    if (eventType === "chat.message") {
      const message = payload.message as MessageDTO | undefined;
      if (message && message.channel === "anna") {
        this.journal.emitTransient({
          type: "remote.peerMainChatEvent",
          payload: {
            peerId: peer.id,
            hostId: peer.hostId,
            hostName: peer.hostName,
            kind: "message",
            message,
          },
        });
      }
      return;
    }

    if (eventType === "chat.delta") {
      if (payload.channel === "anna" && typeof payload.textDelta === "string") {
        this.journal.emitTransient({
          type: "remote.peerMainChatEvent",
          payload: {
            peerId: peer.id,
            hostId: peer.hostId,
            hostName: peer.hostName,
            kind: "delta",
            delta: {
              turnId: typeof payload.turnId === "string" ? payload.turnId : "",
              senderName: typeof payload.senderName === "string" ? payload.senderName : "ANNA",
              textDelta: payload.textDelta,
            },
          },
        });
      }
      return;
    }

    if (eventType === "settings.updated") {
      const settings = payload.settings as { annaStatus?: AnnaStatus } | undefined;
      const nextStatus = settings?.annaStatus;
      if (nextStatus === "idle" || nextStatus === "running" || nextStatus === "paused") {
        rt.annaStatus = nextStatus;
        this.journal.emitTransient({
          type: "remote.peerMainChatEvent",
          payload: {
            peerId: peer.id,
            hostId: peer.hostId,
            hostName: peer.hostName,
            kind: "status",
            annaStatus: nextStatus,
          },
        });
      }
      return;
    }

    if (
      eventType === "taskCard.created" ||
      eventType === "taskCard.updated" ||
      eventType === "release.created" ||
      eventType === "release.updated" ||
      eventType === "release.completed"
    ) {
      rt.briefing = null;
      this.journal.emitTransient({
        type: "remote.peerBriefingUpdated",
        payload: {
          peerId: peer.id,
          hostId: peer.hostId,
          hostName: peer.hostName,
          eventType,
        },
      });
    }
  }

  private ensureRuntime(peer: StoredRemotePeer): PeerRuntime {
    let rt = this.runtimes.get(peer.id);
    if (!rt) {
      rt = {
        peerId: peer.id,
        ws: null,
        status: "offline",
        activeTransport: null,
        lastError: null,
        latencyMs: null,
        remoteVersion: null,
        rpcSeq: 0,
        pendingRpcs: new Map(),
        snapshot: null,
        overview: null,
        briefing: null,
        annaStatus: "idle",
        projectCount: 0,
        activeWorkerCount: 0,
        connectPromise: null,
        probeInFlight: null,
        reconnectTimer: null,
      };
      this.runtimes.set(peer.id, rt);
    }
    return rt;
  }

  private teardownRuntime(rt: PeerRuntime): void {
    if (rt.reconnectTimer) {
      clearTimeout(rt.reconnectTimer);
      rt.reconnectTimer = null;
    }
    for (const pending of rt.pendingRpcs.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Remote peer manager shutting down"));
    }
    rt.pendingRpcs.clear();
    if (rt.ws) {
      const socket = rt.ws;
      rt.ws = null;
      try {
        socket.close(1000, "Closing peer connection");
      } catch {
        // ignore
      }
    }
    rt.status = "offline";
    rt.activeTransport = null;
    rt.latencyMs = null;
  }

  private touchPeerSeen(peerId: string): void {
    const peer = this.store.get().peers.find((p) => p.id === peerId);
    if (peer) peer.lastSeenAt = Date.now();
  }

  private emitPeersUpdated(): void {
    this.journal.append({
      type: "remote.peersUpdated",
      payload: { peers: this.listPeers() },
    });
  }

  private toPeerDto(peer: StoredRemotePeer): RemotePeerDTO {
    const rt = this.runtimes.get(peer.id);
    const customName = peer.customName?.trim() || null;
    const activeCount = rt?.activeWorkerCount ?? 0;
    return {
      id: peer.id,
      hostId: peer.hostId,
      hostName: peer.hostName,
      customName,
      connectionMode: peer.connectionMode,
      lanUrl: peer.lanUrl,
      relayUrl: peer.relayUrl,
      status: rt?.status ?? "offline",
      activeTransport: rt?.activeTransport ?? null,
      lastSeenAt: peer.lastSeenAt,
      lastError: rt?.lastError ?? null,
      createdAt: peer.createdAt,
      projectCount: rt?.projectCount ?? 0,
      activeWorkerCount: activeCount,
      activeWorkersCount: activeCount,
      latencyMs: rt?.latencyMs ?? null,
      remoteVersion: rt?.remoteVersion ?? null,
      displayPrefs: normalizeRemotePeerDisplayPrefs(peer.displayPrefs),
    };
  }
}
