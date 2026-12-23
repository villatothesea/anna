import {
  AnnaRpcError,
  buildPairingUri,
  JSON_RPC_ERRORS,
  type PairedDeviceDTO,
  type PairingExchangeResultDTO,
  type PairingPayloadDTO,
  type RelayConnectionStatus,
  type RemoteDeviceRole,
  type RemoteDeviceType,
  type RemoteHostConfigDTO,
} from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";
import { uuidv7 } from "../utils/id.ts";
import {
  formatTokenPreview,
  generateDeviceToken,
  generatePairingCode,
  getLanIpv4Addresses,
  hashDeviceToken,
  safeHexEquals,
} from "./remote-auth.ts";
import {
  normalizeRelayUrl,
  normalizeRelayUrlList,
  type RemoteConfigStore,
  type StoredPairedDevice,
} from "./remote-store.ts";

export interface ActivePairingRecord {
  code: string;
  createdAt: number;
  expiresAt: number;
  used: boolean;
  defaultRole: RemoteDeviceRole;
}

export interface PairingOfferRegistration {
  pairingCode: string;
  hostId: string;
  hostName: string;
  hostPubKey: string;
  expiresAt: number;
}

export interface DevicePresenceInfo {
  online: boolean;
  transport: "lan" | "relay" | null;
}

export interface RemoteServiceOptions {
  store: RemoteConfigStore;
  journal: EventJournal;
  getPort: () => number;
  getRelayState?: () => {
    status: RelayConnectionStatus;
    error: string | null;
    activeRelayUrl?: string | null;
  };
  getDevicePresence?: (deviceId: string) => DevicePresenceInfo;
  onConfigChanged?: (patch: {
    hostNameChanged: boolean;
    lanChanged: boolean;
    relayChanged: boolean;
  }) => void;
  onDeviceAdded?: (deviceId: string) => void;
  onDeviceRevoked?: (deviceId: string) => void;
  onPairingCreated?: (offer: PairingOfferRegistration) => void;
  onPairingConsumed?: (pairingCode: string) => void;
  defaultPairingTtlMs?: number;
  now?: () => number;
}

const DEFAULT_PAIRING_TTL_MS = 5 * 60 * 1000; // 5 minutes

export class RemoteService {
  private readonly store: RemoteConfigStore;
  private readonly journal: EventJournal;
  private readonly getPort: () => number;
  private getRelayState: () => {
    status: RelayConnectionStatus;
    error: string | null;
    activeRelayUrl?: string | null;
  };
  private getDevicePresence: (deviceId: string) => DevicePresenceInfo;
  private onConfigChanged?: RemoteServiceOptions["onConfigChanged"];
  private onDeviceAdded?: RemoteServiceOptions["onDeviceAdded"];
  private onDeviceRevoked?: RemoteServiceOptions["onDeviceRevoked"];
  private onPairingCreated?: RemoteServiceOptions["onPairingCreated"];
  private onPairingConsumed?: RemoteServiceOptions["onPairingConsumed"];
  private readonly defaultPairingTtlMs: number;
  private readonly now: () => number;
  private readonly activePairings = new Map<string, ActivePairingRecord>();

  constructor(options: RemoteServiceOptions) {
    this.store = options.store;
    this.journal = options.journal;
    this.getPort = options.getPort;
    this.getRelayState =
      options.getRelayState ??
      (() => ({
        status: this.store.get().relayEnabled ? "disconnected" : "disabled",
        error: null,
        activeRelayUrl: null,
      }));
    this.getDevicePresence =
      options.getDevicePresence ?? (() => ({ online: false, transport: null }));
    this.onConfigChanged = options.onConfigChanged;
    this.onDeviceAdded = options.onDeviceAdded;
    this.onDeviceRevoked = options.onDeviceRevoked;
    this.onPairingCreated = options.onPairingCreated;
    this.onPairingConsumed = options.onPairingConsumed;
    this.defaultPairingTtlMs = options.defaultPairingTtlMs ?? DEFAULT_PAIRING_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  public setHooks(hooks: {
    getRelayState?: RemoteServiceOptions["getRelayState"];
    getDevicePresence?: RemoteServiceOptions["getDevicePresence"];
    onConfigChanged?: RemoteServiceOptions["onConfigChanged"];
    onDeviceAdded?: RemoteServiceOptions["onDeviceAdded"];
    onDeviceRevoked?: RemoteServiceOptions["onDeviceRevoked"];
    onPairingCreated?: RemoteServiceOptions["onPairingCreated"];
    onPairingConsumed?: RemoteServiceOptions["onPairingConsumed"];
  }): void {
    if (hooks.getRelayState) this.getRelayState = hooks.getRelayState;
    if (hooks.getDevicePresence) this.getDevicePresence = hooks.getDevicePresence;
    if (hooks.onConfigChanged) this.onConfigChanged = hooks.onConfigChanged;
    if (hooks.onDeviceAdded) this.onDeviceAdded = hooks.onDeviceAdded;
    if (hooks.onDeviceRevoked) this.onDeviceRevoked = hooks.onDeviceRevoked;
    if (hooks.onPairingCreated) this.onPairingCreated = hooks.onPairingCreated;
    if (hooks.onPairingConsumed) this.onPairingConsumed = hooks.onPairingConsumed;
  }

  public notifyDevicePresenceChanged(): void {
    this.journal.append({
      type: "remote.devicesUpdated",
      payload: { devices: this.listDevices() },
    });
  }

  public getHostCredentials(): {
    hostId: string;
    hostName: string;
    hostSecret: string;
    hostPubKey: string;
    hostPrivKey: string;
    relayEnabled: boolean;
    relayUrl: string;
    relayUrls: string[];
    preferredRelayUrl: string | null;
    relaySecret: string;
  } {
    const s = this.store.get();
    const relayUrls = normalizeRelayUrlList([...(s.relayUrls ?? []), s.relayUrl]);
    const preferredRelayUrl =
      s.preferredRelayUrl && relayUrls.includes(s.preferredRelayUrl) ? s.preferredRelayUrl : null;
    return {
      hostId: s.hostId,
      hostName: s.hostName,
      hostSecret: s.hostSecret,
      hostPubKey: s.hostPubKey,
      hostPrivKey: s.hostPrivKey,
      relayEnabled: s.relayEnabled,
      relayUrl: preferredRelayUrl || relayUrls[0] || "",
      relayUrls,
      preferredRelayUrl,
      relaySecret: s.relaySecret,
    };
  }

  public getActivePairingOffers(): PairingOfferRegistration[] {
    this.pruneExpiredPairings();
    const s = this.store.get();
    const now = this.now();
    const offers: PairingOfferRegistration[] = [];
    for (const rec of this.activePairings.values()) {
      if (!rec.used && rec.expiresAt > now) {
        offers.push({
          pairingCode: rec.code,
          hostId: s.hostId,
          hostName: s.hostName,
          hostPubKey: s.hostPubKey,
          expiresAt: rec.expiresAt,
        });
      }
    }
    return offers;
  }

  public getConfig(): RemoteHostConfigDTO {
    const s = this.store.get();
    const port = this.getPort() || s.lanPort;
    // Pure-relay mode: do NOT guess multi-NIC LAN IPs unless LAN mode is explicitly enabled.
    const lanUrls = s.lanEnabled ? getLanIpv4Addresses().map((ip) => `http://${ip}:${port}`) : [];
    const relayUrls = normalizeRelayUrlList([...(s.relayUrls ?? []), s.relayUrl]);
    const preferredRelayUrl =
      s.preferredRelayUrl && relayUrls.includes(s.preferredRelayUrl) ? s.preferredRelayUrl : null;
    const primaryRelayUrl = preferredRelayUrl || relayUrls[0] || "";
    const relayState = s.relayEnabled
      ? this.getRelayState()
      : { status: "disabled" as RelayConnectionStatus, error: null, activeRelayUrl: null };
    const activeDevices = s.pairedDevices.filter((d) => d.revokedAt === null).length;
    const primaryLan = lanUrls[0] ?? null;
    return {
      hostId: s.hostId,
      hostName: s.hostName,
      hostPubKey: s.hostPubKey,
      e2eeEnabled: true,
      lanEnabled: s.lanEnabled,
      lanPort: s.lanPort,
      lanUrls,
      relayEnabled: s.relayEnabled,
      relayUrl: primaryRelayUrl,
      relayUrls,
      preferredRelayUrl,
      activeRelayUrl: s.relayEnabled ? (relayState.activeRelayUrl ?? null) : null,
      relaySecretConfigured: s.relaySecret.length > 0,
      relayStatus: relayState.status,
      relayError: relayState.error,
      pairedDevicesCount: activeDevices,
      mobileUrl: primaryLan ? `${primaryLan}/m` : null,
    };
  }

  public updateConfig(patch: {
    hostName?: string;
    lanEnabled?: boolean;
    lanPort?: number;
    relayEnabled?: boolean;
    relayUrl?: string;
    relayUrls?: string[];
    preferredRelayUrl?: string | null;
    relaySecret?: string;
  }): RemoteHostConfigDTO {
    const prev = this.store.get();
    let hostNameChanged = false;
    let lanChanged = false;
    let relayChanged = false;

    this.store.update((draft) => {
      if (typeof patch.hostName === "string" && patch.hostName.trim()) {
        const nextName = patch.hostName.trim();
        if (nextName !== prev.hostName) {
          draft.hostName = nextName;
          hostNameChanged = true;
        }
      }
      if (typeof patch.lanEnabled === "boolean" && patch.lanEnabled !== prev.lanEnabled) {
        draft.lanEnabled = patch.lanEnabled;
        lanChanged = true;
      }
      if (typeof patch.lanPort === "number" && patch.lanPort !== prev.lanPort) {
        draft.lanPort = patch.lanPort;
        lanChanged = true;
      }
      if (typeof patch.relayEnabled === "boolean" && patch.relayEnabled !== prev.relayEnabled) {
        draft.relayEnabled = patch.relayEnabled;
        relayChanged = true;
      }

      const prevRelayUrls = normalizeRelayUrlList([...(prev.relayUrls ?? []), prev.relayUrl]);
      let nextRelayUrls = prevRelayUrls;
      let nextPreferred: string | null = prev.preferredRelayUrl ?? null;
      let relayListTouched = false;

      if (Array.isArray(patch.relayUrls)) {
        nextRelayUrls = normalizeRelayUrlList(patch.relayUrls);
        if (nextPreferred && !nextRelayUrls.includes(nextPreferred)) {
          nextPreferred = null;
        }
        relayListTouched = true;
      } else if (typeof patch.relayUrl === "string") {
        const nextUrl = normalizeRelayUrl(patch.relayUrl);
        if (!nextUrl) {
          nextRelayUrls = [];
          nextPreferred = null;
        } else {
          // Backward-compatible single relayUrl update: set as highest-priority entry
          nextRelayUrls = normalizeRelayUrlList([nextUrl, ...prevRelayUrls.filter((u) => u !== prev.relayUrl)]);
          if (nextPreferred && !nextRelayUrls.includes(nextPreferred)) {
            nextPreferred = null;
          }
        }
        relayListTouched = true;
      }

      if (patch.preferredRelayUrl !== undefined) {
        const cleaned = normalizeRelayUrl(patch.preferredRelayUrl);
        if (!cleaned) {
          nextPreferred = null;
        } else {
          if (!nextRelayUrls.includes(cleaned)) {
            nextRelayUrls = normalizeRelayUrlList([cleaned, ...nextRelayUrls]);
          }
          nextPreferred = cleaned;
        }
        relayListTouched = true;
      }

      if (relayListTouched) {
        const nextPrimary = nextPreferred || nextRelayUrls[0] || "";
        const listChanged =
          nextRelayUrls.length !== prevRelayUrls.length ||
          nextRelayUrls.some((u, idx) => u !== prevRelayUrls[idx]);
        if (listChanged || nextPreferred !== (prev.preferredRelayUrl ?? null) || nextPrimary !== prev.relayUrl) {
          draft.relayUrls = nextRelayUrls;
          draft.preferredRelayUrl = nextPreferred;
          draft.relayUrl = nextPrimary;
          relayChanged = true;
        }
        // Auto-enable relay when user saves relay URL(s) (and auto-disable when cleared) unless explicitly specified
        if (typeof patch.relayEnabled !== "boolean") {
          const autoEnabled = nextRelayUrls.length > 0;
          if (draft.relayEnabled !== autoEnabled) {
            draft.relayEnabled = autoEnabled;
            relayChanged = true;
          }
        }
      }

      if (typeof patch.relaySecret === "string") {
        const nextSecret = patch.relaySecret.trim();
        if (nextSecret !== prev.relaySecret) {
          draft.relaySecret = nextSecret;
          relayChanged = true;
        }
      }
    });

    this.onConfigChanged?.({ hostNameChanged, lanChanged, relayChanged });
    const config = this.getConfig();
    this.journal.append({ type: "remote.configUpdated", payload: { config } });
    return config;
  }

  public createPairing(options?: { ttlMs?: number; defaultRole?: RemoteDeviceRole }): PairingPayloadDTO {
    this.pruneExpiredPairings();
    const now = this.now();
    const ttlMs = options?.ttlMs ?? this.defaultPairingTtlMs;
    // P0-14: Personal 1-to-1 owner pairing defaults to `remote_admin` so paired mobile controllers
    // retain full non-localOnly remote capabilities; callers may explicitly mint restricted
    // `remote_operator` or `remote_viewer` pairings.
    const defaultRole: RemoteDeviceRole = options?.defaultRole ?? "remote_admin";

    let code = generatePairingCode();
    for (let i = 0; i < 10 && this.activePairings.has(code); i += 1) {
      code = generatePairingCode();
    }

    const record: ActivePairingRecord = {
      code,
      createdAt: now,
      expiresAt: now + ttlMs,
      used: false,
      defaultRole,
    };
    this.activePairings.set(code, record);

    // When no relay is configured, ensure LAN listening is enabled so phones on the same Wi-Fi
    // can immediately reach /api/remote/pair and /ws without requiring a Relay URL.
    if (!this.store.get().lanEnabled && !this.store.get().relayUrl.trim()) {
      this.store.update((draft) => {
        draft.lanEnabled = true;
      });
      this.onConfigChanged?.({ hostNameChanged: false, lanChanged: true, relayChanged: false });
    }

    const cfg = this.getConfig();
    const orderedRelays = normalizeRelayUrlList([
      cfg.activeRelayUrl,
      cfg.preferredRelayUrl,
      ...cfg.relayUrls,
      cfg.relayUrl,
    ]);
    const relayUrl = orderedRelays[0] ?? null;
    const lanUrls = cfg.lanEnabled ? cfg.lanUrls : [];
    const primaryLan = lanUrls[0] ?? null;
    const qrPayload =
      orderedRelays.length > 0 || lanUrls.length > 0
        ? buildPairingUri({
            relayUrl,
            relayUrls: orderedRelays,
            lanUrl: primaryLan,
            lanUrls,
            pairingCode: code,
            hostId: cfg.hostId,
            hostName: cfg.hostName,
            hostPubKey: cfg.hostPubKey,
            expiresAt: record.expiresAt,
          })
        : null;

    this.onPairingCreated?.({
      pairingCode: code,
      hostId: cfg.hostId,
      hostName: cfg.hostName,
      hostPubKey: cfg.hostPubKey,
      expiresAt: record.expiresAt,
    });

    return {
      version: 2,
      hostId: cfg.hostId,
      hostName: cfg.hostName,
      hostPubKey: cfg.hostPubKey,
      pairingCode: code,
      expiresAt: record.expiresAt,
      relayUrl,
      ...(orderedRelays.length > 0 ? { relayUrls: orderedRelays } : {}),
      qrPayload,
      lanUrl: primaryLan,
      lanUrls,
      mobileUrl: primaryLan
        ? `${primaryLan}/m?code=${encodeURIComponent(code)}&hostId=${encodeURIComponent(cfg.hostId)}`
        : null,
    };
  }

  public isPairingCodeValid(code: string | null | undefined): boolean {
    if (!code) return false;
    this.pruneExpiredPairings();
    const rec = this.activePairings.get(code.trim());
    if (!rec) return false;
    return !rec.used && rec.expiresAt > this.now();
  }

  public exchangePairing(input: {
    pairingCode: string;
    deviceName?: string;
    deviceType?: RemoteDeviceType;
    clientId?: string;
  }): PairingExchangeResultDTO {
    this.pruneExpiredPairings();
    const code = input.pairingCode.trim();
    const rec = this.activePairings.get(code);
    const now = this.now();

    if (!rec) {
      throw new AnnaRpcError(
        "UNAUTHORIZED",
        "Invalid or expired pairing code",
        JSON_RPC_ERRORS.UNAUTHORIZED,
      );
    }
    if (rec.used) {
      throw new AnnaRpcError(
        "CONFLICT",
        "Pairing code has already been used",
        JSON_RPC_ERRORS.CONFLICT,
      );
    }
    if (rec.expiresAt <= now) {
      this.activePairings.delete(code);
      throw new AnnaRpcError(
        "UNAUTHORIZED",
        "Pairing code has expired",
        JSON_RPC_ERRORS.UNAUTHORIZED,
      );
    }

    // One-time consumption
    rec.used = true;
    this.activePairings.delete(code);
    this.onPairingConsumed?.(code);

    const deviceToken = generateDeviceToken();
    const tokenHash = hashDeviceToken(deviceToken);
    const tokenPreview = formatTokenPreview(deviceToken);
    const normalizedName = (input.deviceName ?? "").trim() || "Remote Device";
    const normalizedType: RemoteDeviceType = input.deviceType === "desktop" ? "desktop" : "mobile";
    const normalizedClientId =
      typeof input.clientId === "string" && input.clientId.trim().length > 0
        ? input.clientId.trim().slice(0, 128)
        : undefined;

    let stored!: StoredPairedDevice;
    let replacedDeviceId: string | null = null;

    this.store.update((draft) => {
      const existing = normalizedClientId
        ? draft.pairedDevices.find((d) => d.clientId === normalizedClientId)
        : undefined;

      if (existing) {
        existing.name = normalizedName;
        existing.deviceType = normalizedType;
        existing.clientId = normalizedClientId;
        existing.role = rec.defaultRole;
        existing.tokenHash = tokenHash;
        existing.tokenPreview = tokenPreview;
        existing.lastSeenAt = now;
        existing.revokedAt = null;
        stored = existing;
        replacedDeviceId = existing.id;
      } else {
        stored = {
          id: uuidv7("dev"),
          name: normalizedName,
          deviceType: normalizedType,
          role: rec.defaultRole,
          ...(normalizedClientId ? { clientId: normalizedClientId } : {}),
          tokenHash,
          tokenPreview,
          createdAt: now,
          lastSeenAt: now,
          revokedAt: null,
        };
        draft.pairedDevices.push(stored);
      }
    });

    if (replacedDeviceId) {
      this.onDeviceRevoked?.(replacedDeviceId);
    }
    this.onDeviceAdded?.(stored.id);

    const device = this.toDeviceDto(stored);
    const cfg = this.getConfig();
    this.journal.append({
      type: "remote.devicesUpdated",
      payload: { devices: this.listDevices() },
    });
    this.journal.append({
      type: "remote.configUpdated",
      payload: { config: cfg },
    });

    const orderedRelays = normalizeRelayUrlList([
      cfg.activeRelayUrl,
      cfg.preferredRelayUrl,
      ...cfg.relayUrls,
      cfg.relayUrl,
    ]);

    return {
      hostId: cfg.hostId,
      hostName: cfg.hostName,
      hostPubKey: cfg.hostPubKey,
      device,
      deviceToken,
      lanUrl: cfg.lanEnabled ? (cfg.lanUrls[0] ?? null) : null,
      ...(cfg.lanEnabled && cfg.lanUrls.length > 0 ? { lanUrls: cfg.lanUrls } : {}),
      relayUrl: orderedRelays[0] ?? null,
      ...(orderedRelays.length > 0 ? { relayUrls: orderedRelays } : {}),
    };
  }

  public verifyDeviceToken(token: string | null | undefined): PairedDeviceDTO | null {
    if (!token || !token.trim()) return null;
    const candidateHash = hashDeviceToken(token.trim());
    const devices = this.store.get().pairedDevices;
    for (const dev of devices) {
      if (dev.revokedAt !== null) continue;
      if (safeHexEquals(dev.tokenHash, candidateHash)) {
        dev.lastSeenAt = this.now();
        return this.toDeviceDto(dev);
      }
    }
    return null;
  }

  public isDeviceActive(deviceId: string): boolean {
    const dev = this.store.get().pairedDevices.find((d) => d.id === deviceId);
    return Boolean(dev && dev.revokedAt === null);
  }

  public getDeviceRole(deviceId: string | null | undefined): RemoteDeviceRole {
    // P1-08: Fail-closed least privilege for missing/unknown/revoked devices.
    if (!deviceId) return "remote_viewer";
    const dev = this.store.get().pairedDevices.find((d) => d.id === deviceId && d.revokedAt === null);
    if (!dev) return "remote_viewer";
    return dev.role ?? "remote_admin";
  }

  public setDeviceRole(
    deviceId: string,
    role: RemoteDeviceRole,
  ): { device: PairedDeviceDTO; devices: PairedDeviceDTO[] } {
    let updatedStored: StoredPairedDevice | null = null;
    this.store.update((draft) => {
      const target = draft.pairedDevices.find((d) => d.id === deviceId);
      if (!target) {
        throw new AnnaRpcError(
          "NOT_FOUND",
          `Paired device not found: ${deviceId}`,
          JSON_RPC_ERRORS.NOT_FOUND,
        );
      }
      target.role = role;
      updatedStored = target;
    });
    const devices = this.listDevices();
    this.journal.append({
      type: "remote.devicesUpdated",
      payload: { devices },
    });
    return {
      device: this.toDeviceDto(updatedStored!),
      devices,
    };
  }

  public listDevices(includeRevoked = false): PairedDeviceDTO[] {
    const list = this.store.get().pairedDevices;
    const filtered = includeRevoked ? list : list.filter((d) => d.revokedAt === null);
    return filtered.map((d) => this.toDeviceDto(d));
  }

  public revokeDevice(deviceId: string): {
    revoked: true;
    deviceId: string;
    devices: PairedDeviceDTO[];
  } {
    const target = this.store.get().pairedDevices.find((d) => d.id === deviceId);
    if (!target) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Paired device not found: ${deviceId}`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    if (target.revokedAt === null) {
      this.store.update((draft) => {
        const dev = draft.pairedDevices.find((d) => d.id === deviceId);
        if (dev) dev.revokedAt = this.now();
      });
    }

    this.onDeviceRevoked?.(deviceId);
    const devices = this.listDevices();
    this.journal.append({ type: "remote.devicesUpdated", payload: { devices } });
    this.journal.append({
      type: "remote.configUpdated",
      payload: { config: this.getConfig() },
    });
    return { revoked: true, deviceId, devices };
  }

  private pruneExpiredPairings(): void {
    const now = this.now();
    for (const [code, rec] of this.activePairings.entries()) {
      if (rec.used || rec.expiresAt <= now) {
        this.activePairings.delete(code);
      }
    }
  }

  private toDeviceDto(d: StoredPairedDevice): PairedDeviceDTO {
    const presence: DevicePresenceInfo =
      d.revokedAt === null ? this.getDevicePresence(d.id) : { online: false, transport: null };
    return {
      id: d.id,
      name: d.name,
      deviceType: d.deviceType,
      role: d.role ?? "remote_admin",
      ...(d.clientId ? { clientId: d.clientId } : {}),
      online: presence.online,
      transport: presence.online ? presence.transport : null,
      createdAt: d.createdAt,
      lastSeenAt: d.lastSeenAt,
      revokedAt: d.revokedAt,
      tokenPreview: d.tokenPreview,
    };
  }
}
