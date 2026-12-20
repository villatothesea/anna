import {
  AnnaRpcError,
  decryptE2eeBinaryFrame,
  decryptE2eePayload,
  deriveE2eeSessionKey,
  E2EE_ALGORITHM,
  encryptE2eeBinaryFrame,
  encryptE2eePayload,
  isE2eeBinaryFrame,
  isE2eeClientHello,
  isE2eeEnvelope,
  JSON_RPC_ERRORS,
  negotiateE2eeBinaryMode,
  type AnnaEventNotification,
  type AnnaServerEvent,
  type RelayConnectionStatus,
} from "@anna/shared";
import type { EventJournal } from "../db/event-journal.ts";
import type { RpcRouter } from "../server/rpc-router.ts";
import { stripHostAuthTokenFromJson } from "../server/http-ws.ts";
import { toWsBaseUrl } from "./remote-auth.ts";
import type { PairingOfferRegistration, RemoteService } from "./remote-service.ts";

interface E2eeSessionState {
  key: CryptoKey;
  lastClientSeq: number;
  nextServerSeq: number;
  binaryCiphertext: boolean;
}

interface ActiveRelayClientSession {
  sessionId: string;
  authenticated: boolean;
  connectedAt: number;
  deviceId?: string;
  pairingCode?: string;
  e2ee?: E2eeSessionState;
}

export interface RelayBridgeOptions {
  remoteService: RemoteService;
  rpcRouter: RpcRouter;
  journal: EventJournal;
  /** P0-04: Host master authToken to scrub from ALL relay RPC responses & events. */
  hostAuthToken?: string;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  connectTimeoutMs?: number;
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  maxFailuresPerRelay?: number;
  onDevicePresenceChanged?: () => void;
  /** P0-12: Evicts PresenceRouter state when a relay client disconnects or is kicked. */
  onClientDisconnected?: (clientId: string) => void;
}

export class RelayBridge {
  private readonly remoteService: RemoteService;
  private readonly rpcRouter: RpcRouter;
  private readonly journal: EventJournal;
  private readonly hostAuthToken: string;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private readonly connectTimeoutMs: number;
  private readonly pingIntervalMs: number;
  private readonly pongTimeoutMs: number;
  private readonly maxFailuresPerRelay: number;
  private readonly onDevicePresenceChanged?: () => void;
  private readonly onClientDisconnected?: (clientId: string) => void;

  private ws: WebSocket | null = null;
  private status: RelayConnectionStatus = "disabled";
  private lastError: string | null = null;
  private activeRelayUrl: string | null = null;
  private connectingRelayUrl: string | null = null;
  private currentRelayIndex = 0;
  private consecutiveFailuresOnCurrent = 0;
  private running = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private stabilityTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPongAt = 0;
  private reconnectAttempts = 0;
  private unsubscribeJournal: (() => void) | null = null;
  private readonly sessions = new Map<string, ActiveRelayClientSession>();

  constructor(options: RelayBridgeOptions) {
    this.remoteService = options.remoteService;
    this.rpcRouter = options.rpcRouter;
    this.journal = options.journal;
    this.hostAuthToken = options.hostAuthToken ?? "";
    this.reconnectBaseMs = options.reconnectBaseMs ?? 1500;
    this.reconnectMaxMs = options.reconnectMaxMs ?? 30_000;
    this.connectTimeoutMs = options.connectTimeoutMs ?? 15_000;
    this.pingIntervalMs = options.pingIntervalMs ?? 25_000;
    this.pongTimeoutMs = options.pongTimeoutMs ?? 60_000;
    this.maxFailuresPerRelay = Math.max(1, options.maxFailuresPerRelay ?? 3);
    this.onDevicePresenceChanged = options.onDevicePresenceChanged;
    this.onClientDisconnected = options.onClientDisconnected;
  }

  private sanitizeRelayJson(serialized: string): string {
    return this.hostAuthToken
      ? stripHostAuthTokenFromJson(serialized, this.hostAuthToken)
      : serialized;
  }

  public getActiveDeviceConnectedAt(deviceId: string): number | null {
    let latest: number | null = null;
    for (const s of this.sessions.values()) {
      if (s.authenticated && s.deviceId === deviceId) {
        if (latest === null || s.connectedAt > latest) {
          latest = s.connectedAt;
        }
      }
    }
    return latest;
  }

  private clearSessionsAndNotify(): void {
    let hadAuthenticatedDevice = false;
    for (const s of this.sessions.values()) {
      this.onClientDisconnected?.(`relay:${s.sessionId}`);
      if (s.authenticated && s.deviceId) {
        hadAuthenticatedDevice = true;
      }
    }
    this.sessions.clear();
    if (hadAuthenticatedDevice && this.running) {
      this.onDevicePresenceChanged?.();
    }
  }

  public getState(): {
    status: RelayConnectionStatus;
    error: string | null;
    activeRelayUrl: string | null;
  } {
    return { status: this.status, error: this.lastError, activeRelayUrl: this.activeRelayUrl };
  }

  /**
   * Wave 2 O-P1-1: Encodes an E2EE payload for a session — returns a compact raw binary
   * `AE2B` frame when `binaryCiphertext` was negotiated during handshake, or falls back to
   * legacy JSON `E2eeEnvelope` for older clients.
   */
  public async encodeE2eeFrame(
    sessionId: string,
    plaintext: string,
  ): Promise<{ mode: "binary"; frame: Uint8Array } | { mode: "json"; envelope: Awaited<ReturnType<typeof encryptE2eePayload>> }> {
    const session = this.sessions.get(sessionId);
    if (!session?.e2ee) {
      throw new Error(`No active E2EE session: ${sessionId}`);
    }
    const seq = session.e2ee.nextServerSeq++;
    if (session.e2ee.binaryCiphertext) {
      return {
        mode: "binary",
        // R2-P0-08: Always bind server-to-client direction ("s2c") in AES-GCM AAD to prevent reflection attacks
        frame: await encryptE2eeBinaryFrame(session.e2ee.key, plaintext, seq, "s2c"),
      };
    }
    return {
      mode: "json",
      envelope: await encryptE2eePayload(session.e2ee.key, plaintext, seq, "s2c"),
    };
  }

  /**
   * Wave 2 O-P1-1 / R2-P0-08: Decodes an incoming E2EE binary frame (`AE2B`) while enforcing
   * frame size cap (4 MiB), pre-decrypt sequence check, and client-to-server ("c2s") AAD direction!
   */
  public async decodeE2eeBinaryFrame(
    sessionId: string,
    frame: Uint8Array | ArrayBuffer,
  ): Promise<string> {
    const session = this.sessions.get(sessionId);
    if (!session?.e2ee) {
      throw new Error(`No active E2EE session: ${sessionId}`);
    }
    const bytes = frame instanceof Uint8Array ? frame : new Uint8Array(frame);
    const MAX_AE2B_FRAME_BYTES = 4 * 1024 * 1024;
    if (bytes.byteLength > MAX_AE2B_FRAME_BYTES) {
      throw new Error(`E2EE binary frame exceeds ${MAX_AE2B_FRAME_BYTES} byte limit`);
    }
    if (!isE2eeBinaryFrame(bytes)) {
      throw new Error("Malformed E2EE binary frame");
    }
    // Check uint32 big-endian seq at offset 5 BEFORE invoking AES-GCM decryption (prevents replay CPU DoS)
    const headerView = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const peekedSeq = headerView.getUint32(5, false);
    if (peekedSeq <= session.e2ee.lastClientSeq) {
      throw new Error("Replayed or out-of-order E2EE binary frame sequence");
    }
    const { plaintext, seq } = await decryptE2eeBinaryFrame(session.e2ee.key, bytes, "c2s");
    session.e2ee.lastClientSeq = seq;
    return plaintext;
  }

  private getEffectiveRelayList(): string[] {
    const creds = this.remoteService.getHostCredentials();
    if (!creds.relayEnabled) return [];
    if (creds.preferredRelayUrl) {
      return [creds.preferredRelayUrl];
    }
    if (creds.relayUrls.length > 0) {
      return creds.relayUrls;
    }
    return creds.relayUrl ? [creds.relayUrl] : [];
  }

  private recordRelayFailure(failedUrl: string | null): void {
    this.activeRelayUrl = null;
    const list = this.getEffectiveRelayList();
    if (list.length <= 1) return;
    this.consecutiveFailuresOnCurrent += 1;
    if (this.consecutiveFailuresOnCurrent >= this.maxFailuresPerRelay) {
      const prevIdx = this.currentRelayIndex % list.length;
      const nextIdx = (prevIdx + 1) % list.length;
      this.currentRelayIndex = nextIdx;
      this.consecutiveFailuresOnCurrent = 0;
      this.reconnectAttempts = 0;
      console.warn(
        `[RelayBridge] Relay ${failedUrl ?? list[prevIdx]} failed ${this.maxFailuresPerRelay} times; switching to next relay ${list[nextIdx]}`,
      );
    }
  }

  private hasRemoteDemand(): boolean {
    return (
      this.remoteService.getActivePairingOffers().length > 0 ||
      this.remoteService.listDevices().length > 0
    );
  }

  public wakeIfNeeded(): void {
    if (
      this.running &&
      !this.ws &&
      this.getEffectiveRelayList().length > 0 &&
      this.hasRemoteDemand()
    ) {
      this.clearReconnectTimer();
      this.reconnectAttempts = 0;
      this.connectNow();
    }
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.unsubscribeJournal = this.journal.subscribe((event) => {
      this.broadcastEvent(event);
    });
    this.syncWithConfig();
  }

  public stop(): void {
    this.running = false;
    this.clearReconnectTimer();
    this.clearConnectTimeout();
    this.clearPingTimer();
    this.clearStabilityTimer();
    if (this.unsubscribeJournal) {
      this.unsubscribeJournal();
      this.unsubscribeJournal = null;
    }
    this.disconnectSocket();
    this.sessions.clear();
    this.status = "disabled";
    this.lastError = null;
    this.activeRelayUrl = null;
    this.connectingRelayUrl = null;
    this.currentRelayIndex = 0;
    this.consecutiveFailuresOnCurrent = 0;
  }

  public syncWithConfig(): void {
    if (!this.running) return;
    const list = this.getEffectiveRelayList();
    if (list.length === 0 || !this.hasRemoteDemand()) {
      this.clearReconnectTimer();
      this.disconnectSocket();
      this.clearSessionsAndNotify();
      this.activeRelayUrl = null;
      this.connectingRelayUrl = null;
      this.currentRelayIndex = 0;
      this.consecutiveFailuresOnCurrent = 0;
      this.setState("disabled", null);
      return;
    }
    this.clearReconnectTimer();
    this.disconnectSocket();
    this.clearSessionsAndNotify();
    this.activeRelayUrl = null;
    this.connectingRelayUrl = null;
    this.currentRelayIndex = 0;
    this.consecutiveFailuresOnCurrent = 0;
    this.reconnectAttempts = 0;
    this.connectNow();
  }

  public notifyHostNameChanged(hostName: string): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify({ type: "host.updateName", hostName }));
      } catch {
        // ignore
      }
    }
  }

  public registerPairingOffer(offer: PairingOfferRegistration): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendJson(this.ws, {
        type: "host.register_pairing",
        pairingCode: offer.pairingCode,
        hostId: offer.hostId,
        hostName: offer.hostName,
        hostPubKey: offer.hostPubKey,
        expiresAt: offer.expiresAt,
      });
      return;
    }
    // BUG-9: Wake hibernated relay bridge immediately when a pairing code is created.
    if (this.running && !this.ws && this.getEffectiveRelayList().length > 0) {
      this.clearReconnectTimer();
      this.reconnectAttempts = 0;
      this.connectNow();
    }
  }

  public revokePairingOffer(pairingCode: string): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendJson(this.ws, {
        type: "host.revoke_pairing",
        pairingCode,
      });
    }
  }

  public kickDevice(deviceId: string): void {
    let kicked = false;
    for (const [sessionId, session] of this.sessions.entries()) {
      if (session.deviceId === deviceId) {
        this.sessions.delete(sessionId);
        kicked = true;
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          try {
            this.ws.send(
              JSON.stringify({
                type: "host.kick",
                sessionId,
                reason: "Device revoked",
              }),
            );
          } catch {
            // ignore
          }
        }
      }
    }
    if (kicked) {
      this.onDevicePresenceChanged?.();
    }
  }

  private setState(
    status: RelayConnectionStatus,
    error: string | null,
    activeRelayUrl?: string | null,
  ): void {
    const nextActive = activeRelayUrl !== undefined ? activeRelayUrl : this.activeRelayUrl;
    const changed =
      this.status !== status || this.lastError !== error || this.activeRelayUrl !== nextActive;
    this.status = status;
    this.lastError = error;
    this.activeRelayUrl = nextActive;
    if (changed && this.running) {
      this.journal.append({
        type: "remote.configUpdated",
        payload: { config: this.remoteService.getConfig() },
      });
    }
  }

  private connectNow(): void {
    if (!this.running) return;
    const creds = this.remoteService.getHostCredentials();
    const list = this.getEffectiveRelayList();
    if (list.length === 0 || !this.hasRemoteDemand()) {
      this.setState("disabled", null, null);
      return;
    }

    const targetRelayUrl = list[this.currentRelayIndex % list.length]!;
    this.connectingRelayUrl = targetRelayUrl;

    const baseWs = toWsBaseUrl(targetRelayUrl);
    const params = new URLSearchParams({
      hostId: creds.hostId,
      hostName: creds.hostName,
      hostSecret: creds.hostSecret,
      hostPubKey: creds.hostPubKey,
    });
    if (creds.relaySecret) {
      params.set("secret", creds.relaySecret);
    }
    const url = `${baseWs}/host?${params.toString()}`;

    this.setState("connecting", null, null);
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch (err) {
      this.recordRelayFailure(targetRelayUrl);
      this.setState("error", err instanceof Error ? err.message : String(err), null);
      this.scheduleReconnect();
      return;
    }

    this.ws = socket;
    this.startConnectTimeout(socket, targetRelayUrl);

    socket.onopen = () => {
      if (this.ws !== socket) return;
      // BUG-9: Only reset reconnectAttempts once connection stays healthy >= 60s.
      this.armStabilityReset(socket);
    };

    socket.onmessage = (ev) => {
      if (this.ws !== socket) return;
      this.lastPongAt = Date.now();
      const raw =
        typeof ev.data === "string"
          ? ev.data
          : Buffer.from(ev.data as ArrayBuffer).toString("utf8");
      void this.handleRelayMessage(socket, raw);
    };

    socket.onerror = () => {
      if (this.ws !== socket) return;
      console.warn(`[RelayBridge] WebSocket error connecting to ${targetRelayUrl}`);
      this.setState("error", "Relay connection error", null);
    };

    socket.onclose = (ev) => {
      if (this.ws !== socket) return;
      this.ws = null;
      this.clearConnectTimeout();
      this.clearPingTimer();
      this.clearSessionsAndNotify();
      if (!this.running) return;
      const currentList = this.getEffectiveRelayList();
      if (currentList.length === 0) {
        this.setState("disabled", null, null);
        return;
      }
      const reason = ev.reason || `Closed (${ev.code})`;
      console.warn(`[RelayBridge] Disconnected from ${targetRelayUrl}: ${reason}`);
      this.recordRelayFailure(targetRelayUrl);
      this.setState("disconnected", reason, null);
      this.scheduleReconnect();
    };
  }

  private async handleRelayMessage(socket: WebSocket, raw: string): Promise<void> {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = typeof msg.type === "string" ? msg.type : "";
    if (type === "ping") {
      this.sendJson(socket, { type: "pong", ts: Date.now() });
      return;
    }
    if (type === "pong") {
      this.lastPongAt = Date.now();
      return;
    }

    if (type === "host.registered") {
      this.clearConnectTimeout();
      this.lastPongAt = Date.now();
      this.consecutiveFailuresOnCurrent = 0;
      this.setState("connected", null, this.connectingRelayUrl);
      this.startPingTimer(socket);
      // Sync any currently active unexpired 6-digit pairing codes to the relay
      for (const offer of this.remoteService.getActivePairingOffers()) {
        this.registerPairingOffer(offer);
      }
      return;
    }

    if (type === "host.error") {
      this.clearConnectTimeout();
      const message = typeof msg.message === "string" ? msg.message : "Relay rejected host";
      console.warn(`[RelayBridge] Relay rejected host: ${message}`);
      this.setState("error", message);
      return;
    }

    if (type === "host.http_pair") {
      const reqId = typeof msg.reqId === "string" ? msg.reqId : "";
      const body = (msg.body ?? {}) as {
        pairingCode?: string;
        deviceName?: string;
        deviceType?: "mobile" | "desktop";
        clientId?: string;
      };
      try {
        const result = this.remoteService.exchangePairing({
          pairingCode: String(body.pairingCode ?? ""),
          deviceName: body.deviceName,
          deviceType: body.deviceType,
          clientId: typeof body.clientId === "string" ? body.clientId : undefined,
        });
        this.sendJson(socket, {
          type: "host.http_pair_result",
          reqId,
          ok: true,
          data: result,
        });
      } catch (err) {
        const status = err instanceof AnnaRpcError && err.annaCode === "CONFLICT" ? 409 : 401;
        this.sendJson(socket, {
          type: "host.http_pair_result",
          reqId,
          ok: false,
          status,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (type === "client.open") {
      const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : "";
      const deviceToken = typeof msg.deviceToken === "string" ? msg.deviceToken : "";
      const pairingCode = typeof msg.pairingCode === "string" ? msg.pairingCode : "";

      const device = this.remoteService.verifyDeviceToken(deviceToken);
      if (device) {
        this.sessions.set(sessionId, {
          sessionId,
          authenticated: true,
          connectedAt: Date.now(),
          deviceId: device.id,
        });
        this.onDevicePresenceChanged?.();
        const creds = this.remoteService.getHostCredentials();
        this.sendJson(socket, {
          type: "client.accepted",
          sessionId,
          deviceId: device.id,
          hostId: creds.hostId,
          hostName: creds.hostName,
        });
        return;
      }

      if (pairingCode && this.remoteService.isPairingCodeValid(pairingCode)) {
        this.sessions.set(sessionId, {
          sessionId,
          authenticated: false,
          connectedAt: Date.now(),
          pairingCode,
        });
        const creds = this.remoteService.getHostCredentials();
        this.sendJson(socket, {
          type: "client.accepted",
          sessionId,
          mode: "pairing",
          hostId: creds.hostId,
          hostName: creds.hostName,
        });
        return;
      }

      this.sendJson(socket, {
        type: "client.rejected",
        sessionId,
        code: 401,
        reason: "Invalid or revoked device token",
      });
      return;
    }

    if (type === "client.close") {
      const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : "";
      const existing = this.sessions.get(sessionId);
      this.sessions.delete(sessionId);
      if (sessionId) {
        this.onClientDisconnected?.(`relay:${sessionId}`);
      }
      if (existing?.authenticated && existing.deviceId) {
        this.onDevicePresenceChanged?.();
      }
      return;
    }

    if (type === "client.rpc") {
      const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : "";
      const payload = typeof msg.payload === "string" ? msg.payload : "";
      const session = this.sessions.get(sessionId);
      if (!session) {
        this.sendJson(socket, {
          type: "client.rejected",
          sessionId,
          code: 401,
          reason: "Unknown relay session",
        });
        return;
      }

      // Pairing-only sessions may only invoke remote.exchangePairing; once exchanged, upgrade session
      if (!session.authenticated) {
        let parsed: { id?: string | number | null; method?: string } | null = null;
        try {
          parsed = JSON.parse(payload) as { id?: string | number | null; method?: string };
        } catch {
          parsed = null;
        }
        if (parsed?.method !== "remote.exchangePairing") {
          this.sendJson(socket, {
            type: "host.rpc",
            sessionId,
            payload: JSON.stringify({
              jsonrpc: "2.0",
              id: parsed?.id ?? null,
              error: {
                code: JSON_RPC_ERRORS.UNAUTHORIZED,
                message: "Pairing session must complete remote.exchangePairing first",
                data: { annaCode: "UNAUTHORIZED" },
              },
            }),
          });
          return;
        }
        const response = await this.rpcRouter.dispatchRaw(payload, {
          clientId: `relay:${sessionId}`,
          principal: { role: "pairing_guest", source: "relay" },
        });
        if ("result" in response && response.result && typeof response.result === "object") {
          const resObj = response.result as { device?: { id?: string } };
          if (resObj.device?.id) {
            session.authenticated = true;
            session.connectedAt = Date.now();
            session.deviceId = resObj.device.id;
            session.pairingCode = undefined;
            this.onDevicePresenceChanged?.();
          }
        }
        this.sendJson(socket, {
          type: "host.rpc",
          sessionId,
          payload: JSON.stringify(response),
        });
        return;
      }

      if (session.deviceId && !this.remoteService.isDeviceActive(session.deviceId)) {
        this.sessions.delete(sessionId);
        this.onClientDisconnected?.(`relay:${sessionId}`);
        this.onDevicePresenceChanged?.();
        this.sendJson(socket, {
          type: "host.kick",
          sessionId,
          reason: "Device revoked",
        });
        return;
      }

      // Check for E2EE handshake or encrypted envelope
      let parsedMsg: unknown = null;
      try {
        parsedMsg = JSON.parse(payload);
      } catch {
        parsedMsg = null;
      }

      if (isE2eeClientHello(parsedMsg)) {
        // P0-12: Prevent mid-session E2EE re-handshake hijacking!
        if (session.e2ee) {
          this.sendJson(socket, {
            type: "host.rpc",
            sessionId,
            payload: JSON.stringify({
              jsonrpc: "2.0",
              id: null,
              error: {
                code: JSON_RPC_ERRORS.UNAUTHORIZED,
                message: "E2EE session already established; mid-session re-handshake forbidden",
                data: { annaCode: "UNAUTHORIZED" },
              },
            }),
          });
          return;
        }
        try {
          const creds = this.remoteService.getHostCredentials();
          const key = await deriveE2eeSessionKey(
            creds.hostPrivKey,
            parsedMsg.clientPubKey,
            parsedMsg.salt,
            creds.hostId,
          );
          // P0-12: Relay transport currently frames JSON text envelopes only; do NOT falsely advertise
          // `binaryCiphertext: true` until the relay server supports raw binary frame passthrough!
          const binaryCiphertext = negotiateE2eeBinaryMode(parsedMsg, false);
          session.e2ee = {
            key,
            lastClientSeq: 0,
            nextServerSeq: 1,
            binaryCiphertext,
          };
          this.sendJson(socket, {
            type: "host.rpc",
            sessionId,
            payload: JSON.stringify({
              __anna_e2ee_handshake__: "server_hello",
              alg: E2EE_ALGORITHM,
              hostId: creds.hostId,
              hostPubKey: creds.hostPubKey,
              verified: true,
              ...(binaryCiphertext ? { binaryCiphertext: true } : {}),
            }),
          });
        } catch {
          this.sendJson(socket, {
            type: "client.rejected",
            sessionId,
            code: 400,
            reason: "E2EE handshake failed",
          });
          this.sessions.delete(sessionId);
        }
        return;
      }

      if (session.e2ee) {
        if (!isE2eeEnvelope(parsedMsg) || parsedMsg.seq <= session.e2ee.lastClientSeq) {
          this.sendJson(socket, {
            type: "host.rpc",
            sessionId,
            payload: JSON.stringify({
              jsonrpc: "2.0",
              id: null,
              error: {
                code: JSON_RPC_ERRORS.UNAUTHORIZED,
                message: "E2EE envelope required with strictly increasing sequence number",
                data: { annaCode: "UNAUTHORIZED" },
              },
            }),
          });
          return;
        }
        let decryptedPayload: string;
        try {
          // R2-P0-08: Enforce client-to-server ("c2s") AAD direction to block reflection attacks
          decryptedPayload = await decryptE2eePayload(session.e2ee.key, parsedMsg, "c2s");
          session.e2ee.lastClientSeq = parsedMsg.seq;
        } catch {
          this.sendJson(socket, {
            type: "host.rpc",
            sessionId,
            payload: JSON.stringify({
              jsonrpc: "2.0",
              id: null,
              error: {
                code: JSON_RPC_ERRORS.UNAUTHORIZED,
                message: "E2EE decryption failed",
                data: { annaCode: "UNAUTHORIZED" },
              },
            }),
          });
          return;
        }

        const relayRole = this.remoteService.getDeviceRole(session.deviceId);
        const response = await this.rpcRouter.dispatchRaw(decryptedPayload, {
          clientId: `relay:${sessionId}`,
          principal: {
            role: relayRole,
            source: "relay",
            ...(session.deviceId ? { deviceId: session.deviceId } : {}),
          },
        });
        const seq = session.e2ee.nextServerSeq++;
        const sanitizedResponse = this.sanitizeRelayJson(JSON.stringify(response));
        const encrypted = await encryptE2eePayload(session.e2ee.key, sanitizedResponse, seq, "s2c");
        this.sendJson(socket, {
          type: "host.rpc",
          sessionId,
          payload: JSON.stringify(encrypted),
        });
        return;
      }

      const relayRolePlain = this.remoteService.getDeviceRole(session.deviceId);
      const response = await this.rpcRouter.dispatchRaw(payload, {
        clientId: `relay:${sessionId}`,
        principal: {
          role: relayRolePlain,
          source: "relay",
          ...(session.deviceId ? { deviceId: session.deviceId } : {}),
        },
      });
      this.sendJson(socket, {
        type: "host.rpc",
        sessionId,
        payload: this.sanitizeRelayJson(JSON.stringify(response)),
      });
    }
  }

  private broadcastEvent(event: AnnaServerEvent): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const plainSessionIds: string[] = [];
    const e2eeSessions: ActiveRelayClientSession[] = [];
    for (const s of this.sessions.values()) {
      if (!s.authenticated) continue;
      if (s.e2ee) {
        e2eeSessions.push(s);
      } else {
        plainSessionIds.push(s.sessionId);
      }
    }
    if (plainSessionIds.length === 0 && e2eeSessions.length === 0) return;

    const notif: AnnaEventNotification = {
      jsonrpc: "2.0",
      method: "anna.event",
      params: event,
    };
    const serialized = this.sanitizeRelayJson(JSON.stringify(notif));

    if (plainSessionIds.length > 0) {
      this.sendJson(ws, {
        type: "host.broadcast",
        sessionIds: plainSessionIds,
        payload: serialized,
      });
    }

    for (const session of e2eeSessions) {
      const e2ee = session.e2ee;
      if (!e2ee) continue;
      const seq = e2ee.nextServerSeq++;
      void encryptE2eePayload(e2ee.key, serialized, seq, "s2c")
        .then((envelope) => {
          if (this.ws === ws && ws.readyState === WebSocket.OPEN) {
            this.sendJson(ws, {
              type: "host.rpc",
              sessionId: session.sessionId,
              payload: JSON.stringify(envelope),
            });
          }
        })
        .catch(() => {
          // ignore encryption errors for closed session
        });
    }
  }

  private sendJson(socket: WebSocket, obj: unknown): void {
    if (socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(JSON.stringify(obj));
    } catch {
      // ignore
    }
  }

  private armStabilityReset(socket: WebSocket): void {
    this.clearStabilityTimer();
    this.stabilityTimer = setTimeout(() => {
      this.stabilityTimer = null;
      if (this.ws === socket && socket.readyState === WebSocket.OPEN) {
        this.reconnectAttempts = 0;
      }
    }, 60_000);
    this.stabilityTimer.unref?.();
  }

  private clearStabilityTimer(): void {
    if (this.stabilityTimer) {
      clearTimeout(this.stabilityTimer);
      this.stabilityTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (!this.running || this.reconnectTimer) return;
    if (!this.hasRemoteDemand()) {
      this.setState("disabled", null, null);
      return;
    }
    const baseDelay = Math.min(
      this.reconnectMaxMs,
      this.reconnectBaseMs * Math.pow(2, Math.min(this.reconnectAttempts, 5)),
    );
    // ±25% random jitter prevents thundering-herd 1006 reconnect storms
    const jittered = Math.max(1, Math.round(baseDelay * (0.75 + Math.random() * 0.5)));
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connectNow();
    }, jittered);
    this.reconnectTimer.unref?.();
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private startConnectTimeout(socket: WebSocket, relayUrl: string): void {
    this.clearConnectTimeout();
    if (this.connectTimeoutMs <= 0) return;
    this.connectTimeoutTimer = setTimeout(() => {
      this.connectTimeoutTimer = null;
      if (this.ws !== socket || !this.running) return;
      console.warn(
        `[RelayBridge] Connect/register timeout after ${this.connectTimeoutMs}ms for ${relayUrl}; forcing reconnect`,
      );
      this.disconnectSocket();
      this.clearSessionsAndNotify();
      this.recordRelayFailure(relayUrl);
      this.setState("disconnected", "Relay connect timeout", null);
      this.scheduleReconnect();
    }, this.connectTimeoutMs);
    this.connectTimeoutTimer.unref?.();
  }

  private clearConnectTimeout(): void {
    if (this.connectTimeoutTimer) {
      clearTimeout(this.connectTimeoutTimer);
      this.connectTimeoutTimer = null;
    }
  }

  private startPingTimer(socket: WebSocket): void {
    this.clearPingTimer();
    this.pingTimer = setInterval(() => {
      if (this.ws !== socket || socket.readyState !== WebSocket.OPEN) return;
      if (this.pongTimeoutMs > 0 && this.lastPongAt > 0 && Date.now() - this.lastPongAt > this.pongTimeoutMs) {
        console.warn(
          `[RelayBridge] Heartbeat pong timeout (>${this.pongTimeoutMs}ms); closing stale relay socket and reconnecting`,
        );
        this.disconnectSocket();
        this.clearSessionsAndNotify();
        this.recordRelayFailure(this.connectingRelayUrl);
        this.setState("disconnected", "Relay heartbeat timeout", null);
        this.scheduleReconnect();
        return;
      }
      try {
        socket.send('{"type":"ping"}');
      } catch {
        this.disconnectSocket();
        this.clearSessionsAndNotify();
        this.recordRelayFailure(this.connectingRelayUrl);
        this.setState("disconnected", "Relay ping send failed", null);
        this.scheduleReconnect();
      }
    }, this.pingIntervalMs);
    this.pingTimer.unref?.();
  }

  private clearPingTimer(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private disconnectSocket(): void {
    this.clearConnectTimeout();
    this.clearPingTimer();
    this.clearStabilityTimer();
    const socket = this.ws;
    this.ws = null;
    if (socket) {
      try {
        socket.close(1000, "Relay bridge disconnecting");
      } catch {
        // ignore
      }
    }
  }
}
