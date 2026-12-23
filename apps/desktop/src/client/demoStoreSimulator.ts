import {
  canonicalizeChannelId,
  computeCardChannelCoverage,
  isFormalSettlingChannel,
  normalizeChannelId,
} from "../../../../packages/shared/src/release-channels";
import {
  createInitialDemoMcpServers,
  normalizeExternalMcpBindings,
  RESERVED_MCP_NAMES,
  validateExternalMcpJsonLocal,
} from "./externalMcpHelper";
import {
  DEFAULT_FASTSH_PRESET,
  FASTSH_PRESETS,
  formatCargoToolUpdateLabel,
  formatFastshUpdateLabel,
  inferFastshPreset,
  isCargoToolVersionNewer,
  isFastshVersionNewer,
  type CargoToolInstallResult,
  type CargoToolSetConfigPatch,
  type CargoToolStatus,
  type CargoToolUpdateResult,
  type ExternalMcpCreateInput,
  type ExternalMcpImportJsonInput,
  type ExternalMcpImportJsonResult,
  type ExternalMcpJsonValidationResultDTO,
  type ExternalMcpListFilter,
  type ExternalMcpServerDTO,
  type ExternalMcpUpdateInput,
  type FastshBuiltinPresetId,
  type FastshDoctorResult,
  type FastshInstallResult,
  type FastshReloadIdleWorkersResult,
  type FastshSetConfigPatch,
  type FastshStatus,
  type FastshUpdateResult,
  type PairedDeviceDTO,
  type PairingExchangeResultDTO,
  type PairingPayloadDTO,
  type Project,
  type ReleasePreviewRecord,
  type ReleaseRecord,
  type RemoteAddPeerInput,
  type RemoteHostConfigDTO,
  type RemotePeerDTO,
  type RemotePeerOverviewDTO,
  type RemotePeerPingResultDTO,
  type RemotePeerPromptResultDTO,
  type RemotePeerSendResultDTO,
  type RemotePeerSnapshotDTO,
  type RemoteSendPromptInput,
  type RemoteSendToPeerInput,
  type RemoteUpdateConfigInput,
  type SubAgent,
  type TaskCardRecord,
} from "./types";

interface SignalLike<T> {
  (): T;
  set(value: T): void;
  update(fn: (prev: T) => T): void;
}

export interface DemoStoreSimulatorContext {
  demoEchoRpc: (method: string, params: Record<string, unknown>) => void;
  remoteConfig: SignalLike<RemoteHostConfigDTO>;
  remoteDevices: SignalLike<PairedDeviceDTO[]>;
  remotePeers: SignalLike<RemotePeerDTO[]>;
  remotePeerSnapshots: SignalLike<Record<string, RemotePeerSnapshotDTO>>;
  remotePeerOverviews: SignalLike<Record<string, RemotePeerOverviewDTO>>;
  remoteActivePairing: SignalLike<PairingPayloadDTO | null>;
  remoteError: SignalLike<string | null>;
  fastshStatus: SignalLike<FastshStatus>;
  fastshDoctorResult: SignalLike<FastshDoctorResult | null>;
  fastshLastReloadResult: SignalLike<FastshReloadIdleWorkersResult | null>;
  fastshError: SignalLike<string | null>;
  cargoToolStatus: SignalLike<CargoToolStatus>;
  cargoToolError: SignalLike<string | null>;
  mcpServers: SignalLike<ExternalMcpServerDTO[]>;
  mcpError: SignalLike<string | null>;
  projects: SignalLike<Project[]>;
  taskCards: SignalLike<TaskCardRecord[]>;
  releases: SignalLike<ReleaseRecord[]>;
  upsertMcpServerInStore: (server: ExternalMcpServerDTO) => void;
  upsertReleaseInSignal: (rel: ReleaseRecord) => void;
}

export interface DemoStoreSimulator {
  updateRemoteConfig(patch: RemoteUpdateConfigInput): RemoteHostConfigDTO;
  createRemotePairing(options?: { ttlMs?: number }): PairingPayloadDTO;
  exchangeRemotePairing(input: {
    pairingCode: string;
    deviceName?: string;
    deviceType?: "mobile" | "desktop";
  }): PairingExchangeResultDTO;
  revokeRemoteDevice(deviceId: string): {
    revoked: true;
    deviceId: string;
    devices: PairedDeviceDTO[];
  };
  addRemotePeer(input: RemoteAddPeerInput): {
    peer: RemotePeerDTO;
    peers: RemotePeerDTO[];
  };
  renameRemotePeer(peerId: string, customName: string | null): {
    peer: RemotePeerDTO;
    peers: RemotePeerDTO[];
  };
  removeRemotePeer(peerId: string): {
    removed: true;
    peerId: string;
    peers: RemotePeerDTO[];
  };
  sendToRemotePeer(input: RemoteSendToPeerInput): RemotePeerSendResultDTO;
  getRemotePeerSnapshot(peerId: string): RemotePeerSnapshotDTO;
  pingRemotePeer(peerId: string): RemotePeerPingResultDTO;
  getRemotePeerOverview(peerId: string): RemotePeerOverviewDTO;
  sendRemotePeerPrompt(input: RemoteSendPromptInput): RemotePeerPromptResultDTO;
  setFastshConfig(patch: FastshSetConfigPatch): FastshStatus;
  checkFastshUpdate(): FastshStatus;
  installFastsh(autoEnable: boolean): FastshInstallResult;
  updateFastsh(autoEnable?: boolean): FastshUpdateResult;
  uninstallFastsh(): FastshStatus;
  runFastshDoctor(): FastshDoctorResult;
  reloadFastshIdleWorkers(): FastshReloadIdleWorkersResult;
  setCargoToolEnabled(enabled: boolean): CargoToolStatus;
  setCargoToolConfig(patch: CargoToolSetConfigPatch): CargoToolStatus;
  checkCargoToolUpdate(): CargoToolStatus;
  installCargoTool(autoEnable: boolean): CargoToolInstallResult;
  updateCargoTool(autoEnable?: boolean): CargoToolUpdateResult;
  uninstallCargoTool(): CargoToolStatus;
  listMcpServers(params: ExternalMcpListFilter): ExternalMcpServerDTO[];
  createMcpServer(input: ExternalMcpCreateInput): ExternalMcpServerDTO;
  updateMcpServer(input: ExternalMcpUpdateInput): ExternalMcpServerDTO;
  toggleMcpServer(id: string, enabled: boolean): ExternalMcpServerDTO;
  deleteMcpServer(id: string): { deleted: true; id: string };
  validateMcpJson(json: string): ExternalMcpJsonValidationResultDTO;
  importMcpJson(input: ExternalMcpImportJsonInput): ExternalMcpImportJsonResult;
  archiveExemptTaskCard(cardId: string): TaskCardRecord | null;
  confirmTaskCardDelivery(cardId: string): TaskCardRecord | null;
  createTodoTaskCard(input: {
    projectId: string;
    title: string;
    goalSummary?: string | null;
    specMd?: string | null;
    checklist?: Array<string | { title: string; summary?: string }>;
    roleId?: string | null;
    workerCode?: string | null;
    isolationMode?: "worktree" | "direct" | null;
  }): TaskCardRecord;
  updateTodoTaskCard(input: {
    cardId: string;
    title?: string;
    goalSummary?: string | null;
    specMd?: string | null;
    checklist?: Array<string | { id?: string; title: string; summary?: string }>;
    isolationMode?: "worktree" | "direct" | null;
  }): TaskCardRecord | null;
  discardTodoTaskCard(cardId: string): TaskCardRecord | null;
  startTodoTaskCard(cardId: string): { card: TaskCardRecord; subAgent: SubAgent | null; reusedExistingSlot: boolean } | null;
  startTodoTaskCards(input?: { cardIds?: string[]; projectId?: string }): {
    started: Array<{ card: TaskCardRecord; subAgent: SubAgent | null; reusedExistingSlot: boolean }>;
    failed: Array<{ cardId: string; code: string; error: string }>;
    totalRequested: number;
  };
  previewProjectRelease(projectId: string): ReleasePreviewRecord;
  confirmProjectRelease(input: {
    projectId: string;
    channels?: string[];
    profileId?: string;
    profileIds?: string[];
    summaryMd?: string;
  }): { release: ReleaseRecord; archivedCardIds: string[]; releases?: ReleaseRecord[] };
  archiveProjectRelease(releaseId: string): ReleaseRecord | null;
  detectProjectReleaseProfiles?(projectId: string): {
    created: boolean;
    existed: boolean;
    manifestPath: string;
    profiles: Project["releaseProfiles"];
  };
  skipReleaseChannel(input: {
    projectId: string;
    channelId: string;
    reason?: string;
  }): {
    channelId: string;
    skippedCommit: string | null;
    exemptedCardIds: string[];
  };
}

export function createDemoRemoteConfig(): RemoteHostConfigDTO {
  return {
    hostId: "host_demo_local_01",
    hostName: "ANNA-WORKSTATION",
    hostPubKey: "demoPubKeyX25519_0123456789abcdef0123456789",
    e2eeEnabled: true,
    lanEnabled: true,
    lanPort: 48219,
    lanUrls: ["http://192.168.1.42:48219"],
    relayEnabled: true,
    relayUrl: "https://relay.anna.demo",
    relayUrls: ["https://relay.anna.demo"],
    preferredRelayUrl: null,
    activeRelayUrl: "https://relay.anna.demo",
    relaySecretConfigured: false,
    relayStatus: "connected",
    relayError: null,
    pairedDevicesCount: 1,
    mobileUrl: null,
  };
}

export function createDemoPairedDevices(): PairedDeviceDTO[] {
  return [
    {
      id: "dev_demo_iphone",
      name: "iPhone 16 Pro",
      deviceType: "mobile",
      clientId: "devid_demo_iphone_01",
      online: true,
      transport: "lan",
      createdAt: Date.now() - 3 * 86_400_000,
      lastSeenAt: Date.now() - 12 * 60_000,
      revokedAt: null,
      tokenPreview: "tok_9f2a…4c1e",
    },
  ];
}

export function createDemoRemotePeers(): RemotePeerDTO[] {
  return [
    {
      id: "peer_demo_studio",
      hostId: "host_demo_mac_studio",
      hostName: "Mac-Studio-Lab",
      connectionMode: "lan",
      lanUrl: "http://192.168.1.88:48219",
      relayUrl: null,
      status: "online",
      activeTransport: "lan",
      lastSeenAt: Date.now() - 25_000,
      lastError: null,
      createdAt: Date.now() - 2 * 86_400_000,
      projectCount: 3,
      activeWorkerCount: 2,
      activeWorkersCount: 2,
      latencyMs: 14,
      remoteVersion: "0.14.2",
    },
  ];
}

export { createInitialDemoMcpServers };

function computeDemoFastshHash(s: {
  enabled: boolean;
  installed: boolean;
  binaryPath: string | null;
  fenceToWorktree: boolean;
  maxOutputBytes: number;
  disableCache: boolean;
  noBuiltin: string;
  fallbackEncoding: string;
  extraArgs: string[];
}): string {
  if (!s.enabled || !s.installed || !s.binaryPath) return "fastsh000000";
  const raw = JSON.stringify([
    s.binaryPath,
    s.fenceToWorktree,
    s.maxOutputBytes,
    s.disableCache,
    s.noBuiltin,
    s.fallbackEncoding,
    s.extraArgs,
  ]);
  let h = 0x811c9dc5;
  for (let i = 0; i < raw.length; i += 1) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `fsh${(h >>> 0).toString(16).padStart(8, "0")}`;
}

export function createDemoStoreSimulator(ctx: DemoStoreSimulatorContext): DemoStoreSimulator {
  return {
    updateRemoteConfig(patch) {
      const prev = ctx.remoteConfig();
      const normList = (arr: Array<string | null | undefined>) => {
        const seen = new Set<string>();
        const out: string[] = [];
        for (const raw of arr) {
          const clean = (raw ?? "").trim().replace(/\/+$/, "");
          if (clean && !seen.has(clean)) {
            seen.add(clean);
            out.push(clean);
          }
        }
        return out;
      };
      const prevList = normList([...(prev.relayUrls ?? []), prev.relayUrl]);
      let nextRelayUrls = prevList;
      let nextPreferred: string | null = prev.preferredRelayUrl ?? null;
      if (Array.isArray(patch.relayUrls)) {
        nextRelayUrls = normList(patch.relayUrls);
        if (nextPreferred && !nextRelayUrls.includes(nextPreferred)) nextPreferred = null;
      } else if (typeof patch.relayUrl === "string") {
        const clean = patch.relayUrl.trim().replace(/\/+$/, "");
        nextRelayUrls = clean
          ? normList([clean, ...prevList.filter((u) => u !== prev.relayUrl)])
          : [];
        if (nextPreferred && !nextRelayUrls.includes(nextPreferred)) nextPreferred = null;
      }
      if (patch.preferredRelayUrl !== undefined) {
        const cleanPref = (patch.preferredRelayUrl ?? "").trim().replace(/\/+$/, "");
        if (!cleanPref) {
          nextPreferred = null;
        } else {
          if (!nextRelayUrls.includes(cleanPref)) {
            nextRelayUrls = normList([cleanPref, ...nextRelayUrls]);
          }
          nextPreferred = cleanPref;
        }
      }
      const nextRelayUrl = nextPreferred || nextRelayUrls[0] || "";
      const nextRelayEnabled =
        typeof patch.relayEnabled === "boolean"
          ? patch.relayEnabled
          : Array.isArray(patch.relayUrls) ||
              typeof patch.relayUrl === "string" ||
              patch.preferredRelayUrl !== undefined
            ? nextRelayUrl.length > 0
            : prev.relayEnabled;
      const nextSecretConfigured =
        typeof patch.relaySecret === "string"
          ? patch.relaySecret.trim().length > 0
          : prev.relaySecretConfigured;
      const next: RemoteHostConfigDTO = {
        ...prev,
        hostName:
          typeof patch.hostName === "string" && patch.hostName.trim()
            ? patch.hostName.trim()
            : prev.hostName,
        lanEnabled: typeof patch.lanEnabled === "boolean" ? patch.lanEnabled : prev.lanEnabled,
        lanPort: typeof patch.lanPort === "number" ? patch.lanPort : prev.lanPort,
        relayEnabled: nextRelayEnabled,
        relayUrl: nextRelayUrl,
        relayUrls: nextRelayUrls,
        preferredRelayUrl: nextPreferred,
        activeRelayUrl: nextRelayEnabled && nextRelayUrl ? nextRelayUrl : null,
        relaySecretConfigured: nextSecretConfigured,
        relayStatus: !nextRelayEnabled
          ? "disabled"
          : nextRelayUrl
            ? "connected"
            : "disconnected",
        relayError: null,
      };
      ctx.remoteConfig.set(next);
      ctx.remoteError.set(null);
      return next;
    },

    createRemotePairing(options) {
      const cfg = ctx.remoteConfig();
      const code = String(Math.floor(100000 + Math.random() * 900000));
      const ttlMs = options?.ttlMs ?? 5 * 60 * 1000;
      const expiresAt = Date.now() + ttlMs;
      const hostId = cfg.hostId || "host_demo_local_01";
      const hostName = cfg.hostName || "ANNA-WORKSTATION";
      const hostPubKey = cfg.hostPubKey || "demoPubKeyX25519_0123456789abcdef0123456789";
      const relayUrl = cfg.relayUrl ? cfg.relayUrl.trim().replace(/\/+$/, "") : null;
      const lanUrls = cfg.lanUrls.length > 0 ? cfg.lanUrls : ["http://192.168.1.42:48219"];
      const primaryLan = lanUrls[0] ?? null;
      const qrParams = new URLSearchParams({ v: "2" });
      if (relayUrl) qrParams.set("relay", relayUrl);
      if (primaryLan) qrParams.set("lan", primaryLan);
      if (lanUrls.length > 1) qrParams.set("lanUrls", lanUrls.join(","));
      qrParams.set("code", code);
      qrParams.set("hostId", hostId);
      qrParams.set("hostName", hostName);
      qrParams.set("pubKey", hostPubKey);
      qrParams.set("exp", String(expiresAt));
      const qrPayload = relayUrl || primaryLan ? `anna://pair?${qrParams.toString()}` : null;
      const pairing: PairingPayloadDTO = {
        version: 2,
        hostId,
        hostName,
        hostPubKey,
        pairingCode: code,
        expiresAt,
        relayUrl,
        qrPayload,
        lanUrl: primaryLan,
        lanUrls,
        mobileUrl: primaryLan
          ? `${primaryLan}/m?code=${encodeURIComponent(code)}&hostId=${encodeURIComponent(hostId)}`
          : null,
      };
      ctx.remoteActivePairing.set(pairing);
      ctx.remoteError.set(null);
      return pairing;
    },

    exchangeRemotePairing(input) {
      const cfg = ctx.remoteConfig();
      const now = Date.now();
      const device: PairedDeviceDTO = {
        id: `dev_demo_${now}`,
        name: (input.deviceName ?? "").trim() || "Remote Device",
        deviceType: input.deviceType ?? "mobile",
        createdAt: now,
        lastSeenAt: now,
        revokedAt: null,
        tokenPreview: "tok_demo…9a1f",
      };
      ctx.remoteDevices.update((list) => [...list, device]);
      ctx.remoteConfig.update((c) => ({ ...c, pairedDevicesCount: ctx.remoteDevices().length }));
      ctx.remoteActivePairing.set(null);
      return {
        hostId: cfg.hostId,
        hostName: cfg.hostName,
        hostPubKey: cfg.hostPubKey,
        device,
        deviceToken: `tok_demo_${now}`,
        lanUrl: null,
        relayUrl: cfg.relayUrl || null,
      };
    },

    revokeRemoteDevice(deviceId) {
      const next = ctx.remoteDevices().filter((d) => d.id !== deviceId);
      ctx.remoteDevices.set(next);
      ctx.remoteConfig.update((c) => ({ ...c, pairedDevicesCount: next.length }));
      ctx.remoteError.set(null);
      return { revoked: true, deviceId, devices: next };
    },

    addRemotePeer(input) {
      const now = Date.now();
      const mode = input.connectionMode ?? "auto";
      const lanUrl = input.lanUrl?.trim() || null;
      const relayUrl = input.relayUrl?.trim() || null;
      if (!input.deviceToken?.trim() && !input.pairingCode?.trim()) {
        throw new Error("Either deviceToken or pairingCode is required");
      }
      if (!lanUrl && !relayUrl) {
        throw new Error("At least one of lanUrl or relayUrl is required");
      }
      const customName = (input.customName ?? input.hostName)?.trim() || null;
      const peer: RemotePeerDTO = {
        id: `peer_demo_${now}`,
        hostId: input.hostId?.trim() || `host_peer_${now}`,
        hostName: input.hostName?.trim() || input.hostId?.trim() || "Remote ANNA",
        customName,
        connectionMode: mode,
        lanUrl,
        relayUrl,
        status: "online",
        activeTransport: mode === "relay" || (!lanUrl && relayUrl) ? "relay" : "lan",
        lastSeenAt: now,
        lastError: null,
        createdAt: now,
        projectCount: 1,
        activeWorkerCount: 0,
      };
      const next = [...ctx.remotePeers(), peer];
      ctx.remotePeers.set(next);
      ctx.remoteError.set(null);
      return { peer, peers: next };
    },

    renameRemotePeer(peerId, customName) {
      const normalized = typeof customName === "string" && customName.trim() ? customName.trim() : null;
      let updatedPeer: RemotePeerDTO | null = null;
      const next = ctx.remotePeers().map((p) => {
        if (p.id !== peerId) return p;
        updatedPeer = { ...p, customName: normalized };
        return updatedPeer;
      });
      if (!updatedPeer) {
        throw new Error(`Remote peer not found: ${peerId}`);
      }
      ctx.remotePeers.set(next);
      ctx.remoteError.set(null);
      return { peer: updatedPeer, peers: next };
    },

    removeRemotePeer(peerId) {
      const next = ctx.remotePeers().filter((p) => p.id !== peerId);
      ctx.remotePeers.set(next);
      ctx.remotePeerSnapshots.update((map) => {
        const copy = { ...map };
        delete copy[peerId];
        return copy;
      });
      ctx.remoteError.set(null);
      return { removed: true, peerId, peers: next };
    },

    sendToRemotePeer(input) {
      const target = ctx.remotePeers().find((p) => p.id === input.peerId);
      const res: RemotePeerSendResultDTO = {
        peerId: input.peerId,
        hostId: target?.hostId ?? "host_unknown",
        hostName: target?.hostName ?? "Remote Host",
        ok: true,
        channel: input.channel ?? "anna",
        ...(input.projectId ? { projectId: input.projectId } : {}),
        ...(input.subAgentId ? { subAgentId: input.subAgentId } : {}),
        remoteResult: { delivered: true, echo: input.text },
      };
      ctx.remoteError.set(null);
      return res;
    },

    getRemotePeerSnapshot(peerId) {
      const target = ctx.remotePeers().find((p) => p.id === peerId);
      const snapshot: RemotePeerSnapshotDTO = {
        peerId,
        hostId: target?.hostId ?? "host_demo_peer",
        hostName: target?.hostName ?? "Remote ANNA",
        status: target?.status ?? "online",
        fetchedAt: Date.now(),
        projects: [
          {
            id: "proj_remote_1",
            name: "ANNA Core",
            status: "active",
            activeWorkers: 1,
            totalWorkers: 2,
          },
          {
            id: "proj_remote_2",
            name: "Relay Gateway",
            status: "active",
            activeWorkers: 1,
            totalWorkers: 1,
          },
        ],
        workers: [
          {
            id: "sa_remote_1",
            projectId: "proj_remote_1",
            code: "BE-WORKER",
            role: "WORKER",
            status: "running",
            taskTitle: "Sync relay heartbeat",
          },
        ],
      };
      ctx.remotePeerSnapshots.update((map) => ({ ...map, [peerId]: snapshot }));
      ctx.remoteError.set(null);
      return snapshot;
    },

    pingRemotePeer(peerId) {
      const now = Date.now();
      let updated: RemotePeerDTO | null = null;
      const next = ctx.remotePeers().map((p) => {
        if (p.id !== peerId) return p;
        updated = {
          ...p,
          status: "online",
          lastSeenAt: now,
          lastError: null,
          latencyMs: 12,
        };
        return updated;
      });
      if (!updated) {
        throw new Error(`Remote peer not found: ${peerId}`);
      }
      ctx.remotePeers.set(next);
      ctx.remoteError.set(null);
      return { peer: updated, ok: true, latencyMs: 12, error: null };
    },

    getRemotePeerOverview(peerId) {
      const target = ctx.remotePeers().find((p) => p.id === peerId);
      const snapshot = this.getRemotePeerSnapshot(peerId);
      const overview: RemotePeerOverviewDTO = {
        peerId,
        hostId: target?.hostId ?? snapshot.hostId,
        hostName: target?.hostName ?? snapshot.hostName,
        customName: target?.customName ?? null,
        status: target?.status ?? snapshot.status,
        activeTransport: target?.activeTransport ?? "lan",
        fetchedAt: Date.now(),
        health: {
          ok: (target?.status ?? "online") === "online",
          version: target?.remoteVersion ?? "0.14.2",
          uptimeMs: 3_600_000,
          latencyMs: target?.latencyMs ?? 14,
        },
        projects: snapshot.projects,
        workers: snapshot.workers,
        activeWorkersCount: snapshot.workers.filter((w) => w.status === "running").length,
      };
      ctx.remotePeerOverviews.update((map) => ({ ...map, [peerId]: overview }));
      ctx.remoteError.set(null);
      return overview;
    },

    sendRemotePeerPrompt(input) {
      const target = ctx.remotePeers().find((p) => p.id === input.peerId);
      ctx.remoteError.set(null);
      return {
        ok: true,
        peerId: input.peerId,
        hostId: target?.hostId ?? "host_demo_peer",
        hostName: target?.hostName ?? "Remote ANNA",
        turnId: `turn_demo_${Date.now().toString(36)}`,
        queued: false,
        replyPreview: `已收到指令：${input.prompt.slice(0, 80)}`,
        error: null,
      };
    },

    setFastshConfig(patch) {
      ctx.demoEchoRpc("fastsh.setConfig", { ...patch });
      const prev = ctx.fastshStatus();
      const next: FastshStatus = {
        ...prev,
        extraArgs: [...prev.extraArgs],
      };
      if (patch.resetDefaults === true) {
        const std = FASTSH_PRESETS[DEFAULT_FASTSH_PRESET];
        next.fenceToWorktree = std.fenceToWorktree;
        next.maxOutputBytes = std.maxOutputBytes;
        next.disableCache = std.disableCache;
        next.noBuiltin = std.noBuiltin;
        next.fallbackEncoding = std.fallbackEncoding;
        next.extraArgs = [...std.extraArgs];
      } else if (
        patch.preset === "standard" ||
        patch.preset === "large-output" ||
        patch.preset === "unlimited"
      ) {
        const chosen = FASTSH_PRESETS[patch.preset as FastshBuiltinPresetId];
        next.fenceToWorktree = chosen.fenceToWorktree;
        next.maxOutputBytes = chosen.maxOutputBytes;
        next.disableCache = chosen.disableCache;
        next.noBuiltin = chosen.noBuiltin;
        next.fallbackEncoding = chosen.fallbackEncoding;
        next.extraArgs = [...chosen.extraArgs];
      }
      if (typeof patch.enabled === "boolean") next.enabled = patch.enabled;
      if (patch.binaryPath !== undefined) {
        const cleaned = typeof patch.binaryPath === "string" ? patch.binaryPath.trim() : "";
        next.customBinaryPath = cleaned.length > 0 ? cleaned : null;
      }
      if (typeof patch.fenceToWorktree === "boolean") next.fenceToWorktree = patch.fenceToWorktree;
      if (typeof patch.maxOutputBytes === "number" && Number.isFinite(patch.maxOutputBytes)) {
        next.maxOutputBytes = Math.max(0, Math.floor(patch.maxOutputBytes));
      }
      if (typeof patch.disableCache === "boolean") next.disableCache = patch.disableCache;
      if (typeof patch.noBuiltin === "string") next.noBuiltin = patch.noBuiltin.trim();
      if (typeof patch.fallbackEncoding === "string") {
        next.fallbackEncoding = patch.fallbackEncoding.trim();
      }
      if (Array.isArray(patch.extraArgs)) {
        next.extraArgs = patch.extraArgs.map((s) => s.trim()).filter((s) => s.length > 0);
      }
      next.preset = inferFastshPreset(next);
      const nextHash = computeDemoFastshHash(next);
      const hashChanged = nextHash !== prev.configHash;
      next.configHash = nextHash;
      if (hashChanged) {
        const runningWorkers = ctx
          .projects()
          .flatMap((p) => p.agents)
          .filter((a) => a.status === "running").length;
        next.pendingRunningWorkers = runningWorkers;
        next.reloadedIdleWorkers = 0;
      }
      next.lastError = null;
      ctx.fastshStatus.set(next);
      ctx.fastshError.set(null);
      return next;
    },

    checkFastshUpdate() {
      const prev = ctx.fastshStatus();
      const latest = prev.latestVersion ?? prev.version ?? null;
      const updateAvailable = prev.installed && isFastshVersionNewer(prev.version, latest);
      const updateLabel = updateAvailable ? formatFastshUpdateLabel(prev.version, latest) : null;
      const next: FastshStatus = {
        ...prev,
        latestVersion: latest,
        updateAvailable,
        updateLabel,
        checkedAt: Date.now(),
        checkError: prev.checkError ?? null,
      };
      ctx.fastshStatus.set(next);
      return next;
    },

    installFastsh(autoEnable) {
      ctx.demoEchoRpc("fastsh.install", { autoEnable });
      const prev = ctx.fastshStatus();
      if (!prev.supported) {
        const msg = "FastSH installation is only supported on Windows.";
        ctx.fastshError.set(msg);
        throw new Error(msg);
      }
      const installedPath = prev.managedPath;
      const next: FastshStatus = {
        ...prev,
        installed: true,
        source: "managed",
        binaryPath: installedPath,
        version: "0.4.2",
        latestVersion: prev.latestVersion ?? "0.4.2",
        updateAvailable: isFastshVersionNewer("0.4.2", prev.latestVersion ?? "0.4.2"),
        updateLabel: formatFastshUpdateLabel("0.4.2", prev.latestVersion ?? "0.4.2"),
        checkedAt: Date.now(),
        checkError: null,
        enabled: autoEnable ? true : prev.enabled,
        lastError: null,
      };
      next.configHash = computeDemoFastshHash(next);
      const runningWorkers = ctx
        .projects()
        .flatMap((p) => p.agents)
        .filter((a) => a.status === "running").length;
      next.pendingRunningWorkers = runningWorkers;
      next.reloadedIdleWorkers = 0;
      ctx.fastshStatus.set(next);
      return {
        ok: true,
        installedPath,
        version: "0.4.2",
        sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        assetName: "fastsh-windows-x86_64.exe",
        releaseTag: "v0.4.2",
        pendingRunningWorkers: next.pendingRunningWorkers,
        reloadedIdleWorkers: 0,
        status: next,
      };
    },

    updateFastsh(autoEnable) {
      ctx.demoEchoRpc("fastsh.update", autoEnable !== undefined ? { autoEnable } : {});
      const prev = ctx.fastshStatus();
      if (!prev.supported) {
        const msg = "FastSH update is only supported on Windows.";
        ctx.fastshError.set(msg);
        throw new Error(msg);
      }
      const previousVersion = prev.version;
      const targetVersion = (prev.latestVersion ?? "1.5.0").trim().replace(/^v/i, "") || "1.5.0";
      const installedPath = prev.managedPath;
      const next: FastshStatus = {
        ...prev,
        installed: true,
        source: "managed",
        binaryPath: installedPath,
        customBinaryPath: null,
        version: targetVersion,
        latestVersion: targetVersion,
        updateAvailable: false,
        updateLabel: null,
        checkedAt: Date.now(),
        checkError: null,
        enabled: autoEnable !== undefined ? autoEnable : prev.enabled,
        lastError: null,
      };
      next.configHash = computeDemoFastshHash(next);
      const runningWorkers = ctx
        .projects()
        .flatMap((p) => p.agents)
        .filter((a) => a.status === "running").length;
      next.pendingRunningWorkers = runningWorkers;
      next.reloadedIdleWorkers = 0;
      ctx.fastshStatus.set(next);
      return {
        ok: true,
        installedPath,
        previousVersion,
        version: targetVersion,
        sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        assetName: "fastsh-windows-x86_64.exe",
        releaseTag: `v${targetVersion}`,
        pendingRunningWorkers: next.pendingRunningWorkers,
        reloadedIdleWorkers: 0,
        status: next,
      };
    },

    uninstallFastsh() {
      ctx.demoEchoRpc("fastsh.uninstall", {});
      const prev = ctx.fastshStatus();
      const removable = prev.source === "managed" || prev.source === "custom";
      const next: FastshStatus = {
        ...prev,
        enabled: false,
        customBinaryPath: null,
        installed: removable ? false : prev.installed,
        source: removable ? "none" : prev.source,
        binaryPath: removable ? null : prev.binaryPath,
        version: removable ? null : prev.version,
        updateAvailable: false,
        updateLabel: null,
        lastError: null,
      };
      next.configHash = computeDemoFastshHash(next);
      ctx.fastshStatus.set(next);
      ctx.fastshDoctorResult.set(null);
      return next;
    },

    setCargoToolEnabled(enabled) {
      ctx.demoEchoRpc("tools.cargo.setEnabled", { enabled });
      const prev = ctx.cargoToolStatus();
      const next: CargoToolStatus = { ...prev, enabled: Boolean(enabled), lastError: null };
      ctx.cargoToolStatus.set(next);
      return next;
    },

    setCargoToolConfig(patch) {
      ctx.demoEchoRpc("tools.cargo.setConfig", { ...patch });
      const prev = ctx.cargoToolStatus();
      const nextHome =
        patch.cargoHomeDir !== undefined
          ? typeof patch.cargoHomeDir === "string" && patch.cargoHomeDir.trim().length > 0
            ? patch.cargoHomeDir.trim()
            : null
          : prev.cargoHomeDir;
      const sep = prev.managedDir.includes("\\") ? "\\" : "/";
      const defaultTargets = prev.managedDir.includes("\\")
        ? "C:\\Users\\demo\\.cargo\\targets"
        : "~/.cargo/targets";
      const nextEffectiveTargets = nextHome
        ? `${nextHome.replace(/[\\/]+$/, "")}${sep}targets`
        : defaultTargets;
      const next: CargoToolStatus = {
        ...prev,
        enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : prev.enabled,
        cargoHomeDir: nextHome,
        effectiveTargetsDir: nextEffectiveTargets,
        resolvedTargetsDir: nextHome ? null : prev.resolvedTargetsDir ?? null,
        lastError: null,
      };
      ctx.cargoToolStatus.set(next);
      return next;
    },

    checkCargoToolUpdate() {
      ctx.demoEchoRpc("tools.cargo.getStatus", { forceRefresh: true });
      const prev = ctx.cargoToolStatus();
      const latest = prev.latestVersion ?? "0.103.0-3";
      const updateAvailable = prev.installed && isCargoToolVersionNewer(prev.version, latest);
      const next: CargoToolStatus = {
        ...prev,
        latestVersion: latest,
        updateAvailable,
        updateLabel: updateAvailable ? formatCargoToolUpdateLabel(prev.version, latest) : null,
        checkedAt: Date.now(),
        checkError: null,
      };
      ctx.cargoToolStatus.set(next);
      return next;
    },

    installCargoTool(autoEnable) {
      ctx.demoEchoRpc("tools.cargo.install", { autoEnable });
      const prev = ctx.cargoToolStatus();
      const version = prev.latestVersion ?? "0.103.0-3";
      const next: CargoToolStatus = {
        ...prev,
        installed: true,
        enabled: autoEnable ? true : prev.enabled,
        binaryPath: prev.managedPath,
        version,
        rawVersionOutput: `cargo ${version} (huacnlee/cargo)`,
        latestVersion: version,
        updateAvailable: false,
        updateLabel: null,
        checkedAt: Date.now(),
        checkError: null,
        lastError: null,
      };
      ctx.cargoToolStatus.set(next);
      return {
        ok: true,
        installedPath: prev.managedPath,
        version,
        sha256: "demo-cargo-sha256",
        assetName: `cargo-${version}-x86_64-pc-windows-msvc.zip`,
        releaseTag: `v${version}`,
        status: next,
      };
    },

    updateCargoTool(autoEnable) {
      ctx.demoEchoRpc("tools.cargo.update", autoEnable !== undefined ? { autoEnable } : {});
      const prev = ctx.cargoToolStatus();
      const previousVersion = prev.version;
      const version = prev.latestVersion ?? "0.103.0-4";
      const next: CargoToolStatus = {
        ...prev,
        installed: true,
        enabled: autoEnable !== undefined ? autoEnable : prev.enabled,
        binaryPath: prev.managedPath,
        version,
        rawVersionOutput: `cargo ${version} (huacnlee/cargo)`,
        latestVersion: version,
        updateAvailable: false,
        updateLabel: null,
        checkedAt: Date.now(),
        checkError: null,
        lastError: null,
      };
      ctx.cargoToolStatus.set(next);
      return {
        ok: true,
        installedPath: prev.managedPath,
        version,
        previousVersion,
        sha256: "demo-cargo-update-sha256",
        assetName: `cargo-${version}-x86_64-pc-windows-msvc.zip`,
        releaseTag: `v${version}`,
        status: next,
      };
    },

    uninstallCargoTool() {
      ctx.demoEchoRpc("tools.cargo.uninstall", {});
      const prev = ctx.cargoToolStatus();
      const next: CargoToolStatus = {
        ...prev,
        enabled: false,
        installed: false,
        binaryPath: null,
        version: null,
        rawVersionOutput: null,
        updateAvailable: false,
        updateLabel: null,
        lastError: null,
      };
      ctx.cargoToolStatus.set(next);
      return next;
    },

    runFastshDoctor() {
      ctx.demoEchoRpc("fastsh.doctor", {});
      const st = ctx.fastshStatus();
      const res: FastshDoctorResult = !st.supported
        ? {
            ok: false,
            exitCode: -1,
            output: "",
            binaryPath: null,
            error: "FastSH is only supported on Windows.",
          }
        : !st.installed || !st.binaryPath
          ? {
              ok: false,
              exitCode: -1,
              output: "",
              binaryPath: null,
              error: "FastSH binary not found.",
            }
          : {
              ok: true,
              exitCode: 0,
              output: `fastsh ${st.version ?? "0.4.2"} doctor\n  shell: builtin (ok)\n  mcp: stdio ready\n  worktree fence: ${st.fenceToWorktree ? "enabled" : "disabled"}`,
              binaryPath: st.binaryPath,
              error: null,
            };
      ctx.fastshDoctorResult.set(res);
      return res;
    },

    reloadFastshIdleWorkers() {
      ctx.demoEchoRpc("fastsh.reloadIdleWorkers", {});
      const st = ctx.fastshStatus();
      const idleCount = ctx
        .projects()
        .flatMap((p) => p.agents)
        .filter((a) => a.status === "waiting" || a.status === "review").length;
      const res: FastshReloadIdleWorkersResult = {
        configHash: st.configHash,
        reloadedIdleWorkers: idleCount,
        pendingRunningWorkers: st.pendingRunningWorkers,
      };
      ctx.fastshLastReloadResult.set(res);
      ctx.fastshStatus.update((prev) => ({
        ...prev,
        reloadedIdleWorkers: res.reloadedIdleWorkers,
        pendingRunningWorkers: res.pendingRunningWorkers,
      }));
      return res;
    },

    listMcpServers(params) {
      ctx.demoEchoRpc("mcp.list", { ...params });
      const list = ctx.mcpServers();
      return list.filter((s) => {
        if (params.scope && params.scope !== "all" && s.scope !== params.scope) return false;
        if (typeof params.enabled === "boolean" && s.enabled !== params.enabled) return false;
        if (params.groupId && !s.bindings.groupIds.includes(params.groupId)) return false;
        if (params.projectId && !s.bindings.projectIds.includes(params.projectId)) return false;
        if (params.subAgentId && !s.bindings.subAgentIds.includes(params.subAgentId)) return false;
        return true;
      });
    },

    createMcpServer(input) {
      ctx.demoEchoRpc("mcp.create", { ...input });
      const name = input.name.trim();
      if (!name) throw new Error("MCP server name cannot be empty.");
      if (RESERVED_MCP_NAMES.has(name.toLowerCase())) {
        throw new Error(`Server name '${name}' is reserved for ANNA's built-in MCP server.`);
      }
      if (ctx.mcpServers().some((s) => s.name.toLowerCase() === name.toLowerCase())) {
        throw new Error(`MCP server '${name}' already exists.`);
      }
      const now = Date.now();
      const created: ExternalMcpServerDTO = {
        id: `mcp_demo_${now}_${Math.random().toString(36).slice(2, 6)}`,
        name,
        description: (input.description ?? "").trim(),
        enabled: input.enabled ?? true,
        transport: input.transport,
        command: input.transport === "stdio" ? (input.command?.trim() || null) : null,
        args: input.transport === "stdio" ? [...(input.args ?? [])] : [],
        env: input.transport === "stdio" ? { ...(input.env ?? {}) } : {},
        url: input.transport !== "stdio" ? (input.url?.trim() || null) : null,
        headers: input.transport !== "stdio" ? { ...(input.headers ?? {}) } : {},
        scope: input.scope ?? "global",
        bindings: normalizeExternalMcpBindings(input.bindings),
        createdAt: now,
        updatedAt: now,
      };
      ctx.upsertMcpServerInStore(created);
      ctx.mcpError.set(null);
      return created;
    },

    updateMcpServer(input) {
      ctx.demoEchoRpc("mcp.update", { ...input });
      const existing = ctx.mcpServers().find((s) => s.id === input.id);
      if (!existing) throw new Error(`MCP server '${input.id}' not found.`);
      const nextName = input.name !== undefined ? input.name.trim() : existing.name;
      if (!nextName) throw new Error("MCP server name cannot be empty.");
      if (RESERVED_MCP_NAMES.has(nextName.toLowerCase())) {
        throw new Error(`Server name '${nextName}' is reserved for ANNA's built-in MCP server.`);
      }
      const nextTransport = input.transport ?? existing.transport;
      const updated: ExternalMcpServerDTO = {
        ...existing,
        name: nextName,
        description:
          input.description !== undefined ? input.description.trim() : existing.description,
        enabled: input.enabled !== undefined ? input.enabled : existing.enabled,
        transport: nextTransport,
        command:
          nextTransport === "stdio"
            ? input.command !== undefined
              ? input.command?.trim() || null
              : existing.command
            : null,
        args:
          nextTransport === "stdio"
            ? input.args !== undefined
              ? [...input.args]
              : existing.args
            : [],
        env:
          nextTransport === "stdio"
            ? input.env !== undefined
              ? { ...input.env }
              : existing.env
            : {},
        url:
          nextTransport !== "stdio"
            ? input.url !== undefined
              ? input.url?.trim() || null
              : existing.url
            : null,
        headers:
          nextTransport !== "stdio"
            ? input.headers !== undefined
              ? { ...input.headers }
              : existing.headers
            : {},
        scope: input.scope ?? existing.scope,
        bindings:
          input.bindings !== undefined
            ? normalizeExternalMcpBindings(input.bindings)
            : existing.bindings,
        updatedAt: Date.now(),
      };
      ctx.upsertMcpServerInStore(updated);
      ctx.mcpError.set(null);
      return updated;
    },

    toggleMcpServer(id, enabled) {
      ctx.demoEchoRpc("mcp.toggle", { id, enabled });
      const existing = ctx.mcpServers().find((s) => s.id === id);
      if (!existing) throw new Error(`MCP server '${id}' not found.`);
      const updated: ExternalMcpServerDTO = { ...existing, enabled, updatedAt: Date.now() };
      ctx.upsertMcpServerInStore(updated);
      ctx.mcpError.set(null);
      return updated;
    },

    deleteMcpServer(id) {
      ctx.demoEchoRpc("mcp.delete", { id });
      ctx.mcpServers.update((prev) => prev.filter((s) => s.id !== id));
      ctx.mcpError.set(null);
      return { deleted: true, id };
    },

    validateMcpJson(json) {
      ctx.demoEchoRpc("mcp.validateJson", { json });
      return validateExternalMcpJsonLocal(json);
    },

    importMcpJson(input) {
      ctx.demoEchoRpc("mcp.importJson", { ...input });
      const validation = validateExternalMcpJsonLocal(input.json);
      if (!validation.valid) {
        return { imported: [], skipped: [], errors: validation.errors };
      }
      const scope = input.scope ?? "global";
      const bindings = normalizeExternalMcpBindings(input.bindings);
      const overwrite = Boolean(input.overwriteExisting);
      const imported: ExternalMcpServerDTO[] = [];
      const skipped: Array<{ name: string; reason: string }> = [];
      const now = Date.now();
      for (const parsed of validation.servers) {
        const existing = ctx
          .mcpServers()
          .find((s) => s.name.toLowerCase() === parsed.name.toLowerCase());
        if (existing && !overwrite) {
          skipped.push({ name: parsed.name, reason: "already_exists" });
          continue;
        }
        const entry: ExternalMcpServerDTO = {
          id: existing?.id ?? `mcp_demo_${now}_${Math.random().toString(36).slice(2, 6)}`,
          name: parsed.name,
          description: parsed.description ?? "",
          enabled: parsed.enabled ?? true,
          transport: parsed.transport,
          command: parsed.transport === "stdio" ? (parsed.command ?? null) : null,
          args: parsed.transport === "stdio" ? [...(parsed.args ?? [])] : [],
          env: parsed.transport === "stdio" ? { ...(parsed.env ?? {}) } : {},
          url: parsed.transport !== "stdio" ? (parsed.url ?? null) : null,
          headers: parsed.transport !== "stdio" ? { ...(parsed.headers ?? {}) } : {},
          scope,
          bindings,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };
        ctx.upsertMcpServerInStore(entry);
        imported.push(entry);
      }
      ctx.mcpError.set(null);
      return { imported, skipped, errors: [] };
    },

    archiveExemptTaskCard(cardId) {
      let updated: TaskCardRecord | null = null;
      ctx.taskCards.update((prev) =>
        prev.map((c) => {
          if (c.id !== cardId) return c;
          updated = { ...c, status: "archived", archivedAt: Date.now(), updatedAt: Date.now() };
          return updated;
        }),
      );
      return updated;
    },

    confirmTaskCardDelivery(cardId) {
      const now = Date.now();
      let updated: TaskCardRecord | null = null;
      let targetSubAgentId: string | null = null;
      ctx.taskCards.update((prev) =>
        prev.map((c) => {
          if (c.id !== cardId) return c;
          targetSubAgentId = c.subAgentId ?? null;
          updated = {
            ...c,
            status: "archived",
            archivedAt: now,
            updatedAt: now,
            releaseId: null,
            livePhase: null,
            liveSummary: null,
            items: c.items.map((it) => ({ ...it, checked: true, updatedAt: now })),
          };
          return updated;
        }),
      );
      if (targetSubAgentId) {
        ctx.projects.update((prev) =>
          prev.map((p) => ({
            ...p,
            agents: p.agents.map((a) => {
              if (a.id !== targetSubAgentId) return a;
              return {
                ...a,
                status: a.status === "running" ? a.status : "waiting",
                checklist: (a.checklist ?? []).map((it) =>
                  it.archived
                    ? it
                    : { ...it, status: "done" as const, archived: true, archivedAt: now, updatedAt: now },
                ),
              };
            }),
          })),
        );
      }
      return updated;
    },

    createTodoTaskCard(input) {
      const now = Date.now();
      const existing = ctx.taskCards().filter((c) => c.projectId === input.projectId);
      const nextSeq = existing.reduce((max, c) => Math.max(max, c.seq ?? 0), 0) + 1;
      const code = `C-${String(nextSeq).padStart(3, "0")}`;
      const items = (input.checklist ?? [])
        .map((raw, idx) => {
          const title = (typeof raw === "string" ? raw : raw.title).trim();
          if (!title) return null;
          const summary = typeof raw === "object" && raw.summary ? raw.summary.trim() : undefined;
          return {
            id: `chk_${idx + 1}`,
            title,
            ...(summary ? { summary } : {}),
            checked: false,
            updatedAt: now,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      const proj = ctx.projects().find((p) => p.id === input.projectId);
      const card: TaskCardRecord = {
        id: `tc_demo_todo_${now}_${nextSeq}`,
        projectId: input.projectId,
        seq: nextSeq,
        code,
        subAgentId: null,
        workerCode: "",
        fromCardId: null,
        releaseId: null,
        kind:
          proj?.botKind && proj.botKind !== "dev"
            ? proj.botKind === "ops"
              ? "ops"
              : "non_code"
            : input.isolationMode === "direct"
              ? "research"
              : "code",
        title: input.title.trim(),
        goalSummary: input.goalSummary?.trim() || null,
        specMd: input.specMd?.trim() || null,
        items,
        feedbackMd: null,
        status: "todo",
        livePhase: null,
        liveSummary: null,
        plannedRoleId: input.roleId ?? null,
        plannedWorkerCode: input.workerCode ?? null,
        plannedIsolationMode: input.isolationMode ?? null,
        isolationMode: input.isolationMode ?? undefined,
        baseCommit: null,
        headCommit: null,
        commits: [],
        mergedCommit: null,
        diffAdd: 0,
        diffDel: 0,
        changedFiles: [],
        verifyPassed: null,
        affectedChannels: [],
        releasedChannels: [],
        createdAt: now,
        updatedAt: now,
        mergedAt: null,
        releasedAt: null,
        archivedAt: null,
      };
      ctx.taskCards.update((prev) => [card, ...prev]);
      return card;
    },

    updateTodoTaskCard(input) {
      const now = Date.now();
      let updated: TaskCardRecord | null = null;
      ctx.taskCards.update((prev) =>
        prev.map((c) => {
          if (c.id !== input.cardId || c.status !== "todo") return c;
          const nextItems =
            input.checklist !== undefined
              ? input.checklist
                  .map((raw, idx) => {
                    const title = (typeof raw === "string" ? raw : raw.title).trim();
                    if (!title) return null;
                    const id =
                      typeof raw === "object" && raw.id ? raw.id : `chk_${idx + 1}`;
                    const summary =
                      typeof raw === "object" && raw.summary ? raw.summary.trim() : undefined;
                    return { id, title, ...(summary ? { summary } : {}), checked: false, updatedAt: now };
                  })
                  .filter((x): x is NonNullable<typeof x> => x !== null)
              : c.items;
          updated = {
            ...c,
            ...(input.title !== undefined ? { title: input.title.trim() } : {}),
            ...(input.goalSummary !== undefined ? { goalSummary: input.goalSummary } : {}),
            ...(input.specMd !== undefined ? { specMd: input.specMd } : {}),
            ...(input.isolationMode !== undefined
              ? {
                  plannedIsolationMode: input.isolationMode,
                  isolationMode: input.isolationMode ?? undefined,
                }
              : {}),
            items: nextItems,
            updatedAt: now,
          };
          return updated;
        }),
      );
      return updated;
    },

    discardTodoTaskCard(cardId) {
      const now = Date.now();
      let updated: TaskCardRecord | null = null;
      ctx.taskCards.update((prev) =>
        prev.map((c) => {
          if (c.id !== cardId || c.status !== "todo") return c;
          updated = { ...c, status: "discarded", archivedAt: now, updatedAt: now };
          return updated;
        }),
      );
      return updated;
    },

    startTodoTaskCard(cardId) {
      const target = ctx.taskCards().find((c) => c.id === cardId && c.status === "todo");
      if (!target) return null;
      const now = Date.now();
      const proj = ctx.projects().find((p) => p.id === target.projectId);
      const existingCount = proj?.agents.length ?? 0;
      const workerCode = target.plannedWorkerCode || `WORKER-${existingCount + 1}`;
      const subAgentId = `sa_demo_${now}_${existingCount + 1}`;
      const cliId = target.cliDriver ?? "antigravity";
      const modelId = target.modelId ?? "gemini-4-neon";
      const thinking = target.thinking ?? "high";
      const isolationMode = target.plannedIsolationMode ?? "worktree";
      const branch =
        isolationMode === "direct" ? "(direct)" : `wt/${workerCode.toLowerCase()}`;
      const newAgent: SubAgent = {
        id: subAgentId,
        handle: workerCode.toLowerCase(),
        code: workerCode,
        taskTitle: target.title,
        taskSummary: target.goalSummary,
        taskSpecMd: target.specMd ?? target.title,
        status: "running",
        cliId,
        cli: cliId,
        modelId,
        thinking,
        context: "200k",
        fast: false,
        port: "0",
        isolationMode,
        branch,
        takeover: false,
        merged: false,
        forkGeneration: 0,
        retryCount: 0,
        waitingOn: [],
        allowedPaths: target.plannedAllowedPaths ?? ["**"],
        stats: { add: 0, del: 0 },
        logs: [],
        ptyInit: "",
        directMessages: [],
        files: [],
        checklist: target.items.map((it) => ({
          id: it.id,
          title: it.title,
          ...(it.summary ? { summary: it.summary } : {}),
          status: "pending" as const,
          updatedAt: now,
        })),
        createdAt: now,
        updatedAt: now,
      };
      ctx.projects.update((prev) =>
        prev.map((p) =>
          p.id === target.projectId ? { ...p, agents: [...p.agents, newAgent] } : p,
        ),
      );
      const promoted: TaskCardRecord = {
        ...target,
        status: "running",
        subAgentId,
        workerCode,
        branch: newAgent.branch,
        isolationMode: newAgent.isolationMode,
        cliDriver: newAgent.cliId,
        modelId: newAgent.modelId,
        thinking: newAgent.thinking,
        updatedAt: now,
      };
      ctx.taskCards.update((prev) =>
        prev.map((c) => (c.id === cardId ? promoted : c)),
      );
      return { card: promoted, subAgent: newAgent, reusedExistingSlot: false };
    },

    startTodoTaskCards(input) {
      const all = ctx.taskCards();
      const targets =
        input?.cardIds && input.cardIds.length > 0
          ? input.cardIds
              .map((id) => all.find((c) => c.id === id && c.status === "todo"))
              .filter((c): c is TaskCardRecord => Boolean(c))
          : all
              .filter(
                (c) =>
                  c.status === "todo" && (!input?.projectId || c.projectId === input.projectId),
              )
              .slice()
              .sort((a, b) => a.seq - b.seq || a.createdAt - b.createdAt);
      const started: Array<{ card: TaskCardRecord; subAgent: SubAgent | null; reusedExistingSlot: boolean }> = [];
      for (const t of targets) {
        const res = this.startTodoTaskCard(t.id);
        if (res) started.push(res);
      }
      return { started, failed: [], totalRequested: targets.length };
    },

    previewProjectRelease(projectId) {
      const proj = ctx.projects().find((p) => p.id === projectId);
      const pending = ctx
        .taskCards()
        .filter((c) => c.projectId === projectId && c.status === "merged_unreleased");
      return {
        projectId,
        projectName: proj?.name ?? projectId,
        headCommit: pending[0]?.mergedCommit ?? "demo0000",
        lastReleaseCommit: null,
        lastReleaseCode: null,
        configuredChannels: proj?.releaseChannels ?? [],
        inferredChannels: proj?.releaseChannels ?? [],
        cards: pending,
        untrackedCommits: [],
        canRelease: pending.length > 0,
      };
    },

    confirmProjectRelease(input) {
      const now = Date.now();
      const pending = ctx
        .taskCards()
        .filter((c) => c.projectId === input.projectId && c.status === "merged_unreleased");
      const baseSeq = ctx.releases().filter((r) => r.projectId === input.projectId).length;
      const proj = ctx.projects().find((p) => p.id === input.projectId);
      const requestedIds = Array.from(
        new Set(
          (input.profileIds && input.profileIds.length > 0
            ? input.profileIds
            : input.profileId
              ? [input.profileId]
              : []
          )
            .map((id) => id.trim())
            .filter(Boolean),
        ),
      );
      const targetProfiles =
        requestedIds.length > 0
          ? requestedIds.map(
              (pid) => proj?.releaseProfiles?.find((p) => p.id === pid) ?? { id: pid, name: pid, mode: "script" as const },
            )
          : [proj?.releaseProfiles?.[0] ?? null];

      const createdReleases: ReleaseRecord[] = [];
      let lastSettlingRel: ReleaseRecord | null = null;
      const targetCommit = pending[0]?.mergedCommit ?? "demo0000";

      for (let i = 0; i < targetProfiles.length; i += 1) {
        const selectedProfile = targetProfiles[i] ?? null;
        const seq = baseSeq + i + 1;
        const isPrev =
          selectedProfile !== null &&
          (selectedProfile.settlesCards === false || selectedProfile.kind === "preview");
        const rel: ReleaseRecord = {
          id: `rel_demo_${now}_${i}`,
          projectId: input.projectId,
          seq,
          code: `R-${String(seq).padStart(3, "0")}`,
          status: "released",
          profileId: selectedProfile?.id ?? null,
          profileName: selectedProfile?.name ?? null,
          profileMode: selectedProfile?.mode ?? (proj?.hasPortablePackager ? "script" : "milestone"),
          profileKind: selectedProfile?.kind ?? (isPrev ? "preview" : null),
          settlesCards: !isPrev,
          targetCommit,
          prevReleaseCommit: null,
          channels:
            input.channels && input.channels.length > 0
              ? input.channels
              : selectedProfile?.id
                ? [selectedProfile.id]
                : [],
          cardIds: pending.map((c) => c.id),
          untrackedCommits: [],
          summaryMd: input.summaryMd ?? null,
          artifacts: [],
          errorMessage: null,
          createdAt: now + i,
          updatedAt: now + i,
          releasedAt: now + i,
          archivedAt: null,
        };
        ctx.upsertReleaseInSignal(rel);
        createdReleases.push(rel);
        if (!isPrev) lastSettlingRel = rel;
      }

      const archivedCardIds = lastSettlingRel ? pending.map((c) => c.id) : [];
      if (lastSettlingRel && archivedCardIds.length > 0) {
        ctx.taskCards.update((prev) =>
          prev.map((c) =>
            archivedCardIds.includes(c.id)
              ? {
                  ...c,
                  status: "released",
                  releaseId: lastSettlingRel!.id,
                  releasedAt: now,
                  archivedAt: now,
                  updatedAt: now,
                }
              : c,
          ),
        );
      }
      const finalRel = createdReleases[createdReleases.length - 1]!;
      return {
        release: finalRel,
        archivedCardIds,
        ...(createdReleases.length > 1 ? { releases: createdReleases } : {}),
      };
    },

    archiveProjectRelease(releaseId) {
      const target = ctx.releases().find((r) => r.id === releaseId);
      if (!target) return null;
      const updated: ReleaseRecord = {
        ...target,
        archivedAt: Date.now(),
        updatedAt: Date.now(),
      };
      ctx.upsertReleaseInSignal(updated);
      return updated;
    },

    detectProjectReleaseProfiles(projectId) {
      const proj = ctx.projects().find((p) => p.id === projectId);
      const existing = proj?.releaseProfiles ?? [];
      return {
        created: false,
        existed: existing.length > 0,
        manifestPath: proj?.path ? `${proj.path}/.anna/releases.json` : ".anna/releases.json",
        profiles: existing,
      };
    },

    skipReleaseChannel(input) {
      const now = Date.now();
      const proj = ctx.projects().find((p) => p.id === input.projectId);
      const formalChannels = (proj?.releaseProfiles ?? []).filter((ch) =>
        isFormalSettlingChannel(ch),
      );
      const canonId =
        canonicalizeChannelId(input.channelId, formalChannels) ||
        normalizeChannelId(input.channelId);
      const exemptedCardIds: string[] = [];

      ctx.taskCards.update((prev) =>
        prev.map((c) => {
          if (c.projectId !== input.projectId || c.status !== "merged_unreleased") return c;
          const preCov = computeCardChannelCoverage(c, formalChannels);
          if (!preCov.remaining.includes(canonId)) return c;
          const mergedExempted = Array.from(
            new Set([
              ...(c.exemptedChannels ?? []).map((ch) => canonicalizeChannelId(ch, formalChannels)),
              canonId,
            ]),
          ).filter(Boolean);
          const postCov = computeCardChannelCoverage(
            {
              affectedChannels: c.affectedChannels,
              releasedChannels: c.releasedChannels,
              exemptedChannels: mergedExempted,
            },
            formalChannels,
          );
          exemptedCardIds.push(c.id);
          return {
            ...c,
            exemptedChannels: mergedExempted,
            ...(postCov.allCovered
              ? {
                  status: postCov.allExemptOnly ? ("archived" as const) : ("released" as const),
                  ...(postCov.allExemptOnly ? {} : { releasedAt: now }),
                  archivedAt: now,
                }
              : {}),
            updatedAt: now,
          };
        }),
      );

      let skippedCommit: string | null = null;
      ctx.projects.update((prev) =>
        prev.map((p) => {
          if (p.id !== input.projectId || !p.releaseSync) return p;
          skippedCommit = p.releaseSync.headCommit ?? null;
          return {
            ...p,
            releaseSync: {
              ...p.releaseSync,
              channels: p.releaseSync.channels.map((ch) =>
                normalizeChannelId(ch.id) === canonId
                  ? {
                      ...ch,
                      lastReleaseCommit: p.releaseSync!.headCommit ?? ch.lastReleaseCommit,
                      behindCards: 0,
                      behindCommits: 0,
                      untrackedAffectingCommits: 0,
                      state: "synced" as const,
                    }
                  : ch,
              ),
            },
          };
        }),
      );

      ctx.demoEchoRpc("release.skipChannel", {
        projectId: input.projectId,
        channelId: canonId,
        ...(input.reason ? { reason: input.reason } : {}),
      });
      return { channelId: canonId, skippedCommit, exemptedCardIds };
    },
  };
}
