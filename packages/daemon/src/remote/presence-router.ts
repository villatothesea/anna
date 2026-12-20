/**
 * Wave 2 O-P1-1: Multi-Client Presence-Routed Attention & Offline Push Service.
 *
 * Implements Paseo-inspired 3-tier attention routing with ZERO background timers:
 * 1. Focus Suppression: if any visible active client is focused on `eventScope`, suppress popup/push.
 * 2. Most Recently Active Client: if at least one visible client was active within `PRESENCE_ACTIVE_THRESHOLD_MS`
 *    (180s), route notification ONLY to that single most-recently-active client.
 * 3. Offline Push: when all clients are hidden/inactive/disconnected, dispatch offline Push (WebPush/FCM/APNs)
 *    for high-signal events (`decision_required`, `worker_review`, `worker_failed`) and automatically revoke
 *    invalid/expired push tokens.
 */
import {
  AnnaRpcError,
  JSON_RPC_ERRORS,
  type AttentionEventKind,
  type AttentionRouteDecisionDTO,
  type ClientPresenceDTO,
  type PushPlatform,
  type PushTokenRegistrationDTO,
} from "@anna/shared";
import {
  assertPublicHostDns,
  isPrivateOrMetadataHost,
  type DnsLookupAllFn,
} from "../cli-supply/endpoint-probe.ts";
import type { AnnaSqlite } from "../db/sqlite.ts";
import { uuidv7 } from "../utils/id.ts";

export const PRESENCE_ACTIVE_THRESHOLD_MS = 180_000;

export interface OfflinePushPayload {
  kind: AttentionEventKind;
  title: string;
  body: string;
  scope: string;
  projectId?: string;
  subAgentId?: string;
  decisionId?: string;
}

export interface OfflinePushDeliveryResult {
  ok: boolean;
  /** When true (e.g. HTTP 404/410 Gone from WebPush/FCM), PresenceRouter automatically revokes this token. */
  invalidToken?: boolean;
  error?: string;
}

export type OfflinePushAdapter = (
  target: PushTokenRegistrationDTO,
  payload: OfflinePushPayload,
) => Promise<OfflinePushDeliveryResult>;

export function createDefaultHttpPushAdapter(opts?: {
  dnsLookup?: DnsLookupAllFn;
  fetchImpl?: typeof fetch;
}): OfflinePushAdapter {
  const fetchFn = opts?.fetchImpl ?? fetch;
  return async (target, payload) => {
    const endpoint = target.endpointOrToken.trim();
    let parsed: URL;
    try {
      parsed = new URL(endpoint);
    } catch {
      return { ok: false, error: "Invalid push endpoint URL" };
    }
    if (parsed.protocol !== "https:") {
      return { ok: false, error: "Unsupported non-HTTPS push endpoint" };
    }
    // R2-P0-08: Enforce strict SSRF & DNS-rebinding protection against loopback/private/IMDS endpoints!
    if (isPrivateOrMetadataHost(parsed.hostname)) {
      return {
        ok: false,
        error: `SSRF blocked: private/loopback/metadata push endpoint '${parsed.hostname}' is forbidden`,
      };
    }
    if (fetchFn === fetch || opts?.dnsLookup) {
      const dnsCheck = await assertPublicHostDns(parsed.hostname, opts?.dnsLookup);
      if (!dnsCheck.ok) {
        return { ok: false, error: `SSRF blocked: ${dnsCheck.reason}` };
      }
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    try {
      const res = await fetchFn(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          platform: target.platform,
          deviceId: target.deviceId,
          ...payload,
        }),
        redirect: "error",
        signal: controller.signal,
      });
      if (res.status === 404 || res.status === 410) {
        return { ok: false, invalidToken: true, error: `HTTP ${res.status}` };
      }
      return { ok: res.ok, ...(res.ok ? {} : { error: `HTTP ${res.status}` }) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      clearTimeout(timer);
    }
  };
}

export class PresenceRouter {
  private readonly sqlite?: AnnaSqlite;
  private readonly clients = new Map<string, ClientPresenceDTO>();
  private readonly pushTokens = new Map<string, PushTokenRegistrationDTO>();
  private readonly activeThresholdMs: number;
  private readonly now: () => number;
  private pushAdapter: OfflinePushAdapter | null;

  constructor(options?: {
    sqlite?: AnnaSqlite;
    activeThresholdMs?: number;
    now?: () => number;
    pushAdapter?: OfflinePushAdapter | null;
  }) {
    this.sqlite = options?.sqlite;
    this.activeThresholdMs = options?.activeThresholdMs ?? PRESENCE_ACTIVE_THRESHOLD_MS;
    this.now = options?.now ?? (() => Date.now());
    this.pushAdapter = options?.pushAdapter === undefined ? createDefaultHttpPushAdapter() : options.pushAdapter;
    this.loadPersistedPushTokens();
  }

  private loadPersistedPushTokens(): void {
    if (!this.sqlite) return;
    try {
      const rows = this.sqlite.db
        .query("SELECT * FROM push_tokens")
        .all() as Array<{
          endpoint_or_token: string;
          token_id: string;
          device_id: string;
          platform: PushPlatform;
          registered_at: number;
          last_used_at: number | null;
        }>;
      for (const r of rows) {
        this.pushTokens.set(r.endpoint_or_token, {
          tokenId: r.token_id,
          deviceId: r.device_id,
          platform: r.platform,
          endpointOrToken: r.endpoint_or_token,
          registeredAt: r.registered_at,
          lastUsedAt: r.last_used_at,
        });
      }
    } catch {
      // ignore if table absent in minimal unit test DB
    }
  }

  public setPushAdapter(adapter: OfflinePushAdapter | null): void {
    this.pushAdapter = adapter;
  }

  public updatePresence(input: {
    clientId: string;
    deviceId?: string | null;
    deviceType?: "desktop" | "mobile" | "web";
    appVisible: boolean;
    focusedScope?: string | null;
    lastActivityAtMs?: number;
  }): ClientPresenceDTO {
    const nowMs = this.now();
    const existing = this.clients.get(input.clientId);
    const next: ClientPresenceDTO = {
      clientId: input.clientId,
      deviceId: input.deviceId ?? existing?.deviceId ?? null,
      deviceType: input.deviceType ?? existing?.deviceType ?? "desktop",
      appVisible: input.appVisible,
      focusedScope: input.appVisible ? (input.focusedScope ?? null) : null,
      // P1-11: Clamp client-supplied lastActivityAtMs to <= nowMs so a malicious client cannot hijack Tier 2 forever!
      lastActivityAtMs:
        typeof input.lastActivityAtMs === "number" && Number.isFinite(input.lastActivityAtMs)
          ? Math.min(nowMs, input.lastActivityAtMs)
          : input.appVisible
            ? nowMs
            : (existing?.lastActivityAtMs ?? nowMs),
      updatedAt: nowMs,
    };
    this.clients.set(input.clientId, next);
    return next;
  }

  public removeClient(clientId: string): boolean {
    return this.clients.delete(clientId);
  }

  public registerPushToken(input: {
    deviceId: string;
    platform: PushPlatform;
    endpointOrToken: string;
    callerDeviceId?: string;
    callerIsLocalOwner?: boolean;
  }): PushTokenRegistrationDTO {
    const key = input.endpointOrToken.trim();
    // R2-P0-08: Reject private/loopback/IMDS/non-HTTPS URL push endpoints at registration time too!
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(key) || input.platform === "webpush") {
      let parsed: URL;
      try {
        parsed = new URL(key);
      } catch {
        throw new AnnaRpcError(
          "INVALID_PARAMS",
          "Invalid push endpoint URL",
          JSON_RPC_ERRORS.INVALID_PARAMS,
        );
      }
      if (parsed.protocol !== "https:") {
        throw new AnnaRpcError(
          "INVALID_PARAMS",
          "Push endpoint URL must use https://",
          JSON_RPC_ERRORS.INVALID_PARAMS,
        );
      }
      if (isPrivateOrMetadataHost(parsed.hostname)) {
        throw new AnnaRpcError(
          "FORBIDDEN",
          `SSRF blocked: private/loopback/metadata push endpoint '${parsed.hostname}' is forbidden`,
          JSON_RPC_ERRORS.FORBIDDEN,
        );
      }
    }
    const targetDeviceId = input.callerIsLocalOwner
      ? input.deviceId.trim()
      : (input.callerDeviceId?.trim() || input.deviceId.trim());
    if (!input.callerIsLocalOwner && input.callerDeviceId && input.deviceId.trim() !== input.callerDeviceId.trim()) {
      throw new AnnaRpcError(
        "FORBIDDEN",
        "Remote clients may only register push tokens for their own deviceId",
        JSON_RPC_ERRORS.FORBIDDEN,
      );
    }
    const existing = this.pushTokens.get(key);
    if (existing && !input.callerIsLocalOwner && existing.deviceId !== targetDeviceId) {
      throw new AnnaRpcError(
        "FORBIDDEN",
        "Cannot overwrite push token belonging to another device",
        JSON_RPC_ERRORS.FORBIDDEN,
      );
    }
    const nowMs = this.now();
    const reg: PushTokenRegistrationDTO = {
      tokenId: existing?.tokenId ?? uuidv7("push"),
      deviceId: targetDeviceId,
      platform: input.platform,
      endpointOrToken: key,
      registeredAt: existing?.registeredAt ?? nowMs,
      lastUsedAt: existing?.lastUsedAt ?? null,
    };
    this.pushTokens.set(key, reg);
    if (this.sqlite) {
      try {
        this.sqlite.db
          .query(
            `INSERT INTO push_tokens (endpoint_or_token, token_id, device_id, platform, registered_at, last_used_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(endpoint_or_token) DO UPDATE SET
               device_id = excluded.device_id,
               platform = excluded.platform,
               last_used_at = excluded.last_used_at`,
          )
          .run(reg.endpointOrToken, reg.tokenId, reg.deviceId, reg.platform, reg.registeredAt, reg.lastUsedAt);
      } catch {
        // ignore
      }
    }
    return reg;
  }

  public unregisterPushToken(
    endpointOrToken: string,
    opts?: { callerDeviceId?: string; callerIsLocalOwner?: boolean },
  ): boolean {
    const key = endpointOrToken.trim();
    const existing = this.pushTokens.get(key);
    if (
      existing &&
      opts &&
      !opts.callerIsLocalOwner &&
      opts.callerDeviceId &&
      existing.deviceId !== opts.callerDeviceId
    ) {
      throw new AnnaRpcError(
        "FORBIDDEN",
        "Remote clients may only unregister their own device's push tokens",
        JSON_RPC_ERRORS.FORBIDDEN,
      );
    }
    const removed = this.pushTokens.delete(key);
    if (removed && this.sqlite) {
      try {
        this.sqlite.db.query("DELETE FROM push_tokens WHERE endpoint_or_token = ?").run(key);
      } catch {
        // ignore
      }
    }
    return removed;
  }

  public getStatus(): {
    clients: ClientPresenceDTO[];
    pushTokens: PushTokenRegistrationDTO[];
  } {
    return {
      clients: [...this.clients.values()],
      pushTokens: [...this.pushTokens.values()],
    };
  }

  /**
   * Pure 3-tier attention routing decision:
   * 1. Focus suppression (`appVisible && active && focusedScope === eventScope`) -> `suppress`
   * 2. Most recently active visible client (`now - lastActivityAtMs <= threshold`) -> `notify_client`
   * 3. All away -> `offline_push` (if push tokens registered) else `noop`
   */
  public decideAttentionRoute(input: {
    kind: AttentionEventKind;
    eventScope: string;
  }): AttentionRouteDecisionDTO {
    const nowMs = this.now();
    const activeVisible: ClientPresenceDTO[] = [];

    for (const c of this.clients.values()) {
      if (!c.appVisible) continue;
      if (nowMs - c.lastActivityAtMs > this.activeThresholdMs) continue;
      activeVisible.push(c);
    }

    // Tier 1: Focus suppression
    const focused = activeVisible.find(
      (c) => c.focusedScope && c.focusedScope === input.eventScope,
    );
    if (focused) {
      return {
        action: "suppress",
        reason: `Client '${focused.clientId}' is actively focused on '${input.eventScope}'`,
        targetClientId: focused.clientId,
        targetDeviceId: focused.deviceId,
      };
    }

    // Tier 2: Most recently active visible client
    if (activeVisible.length > 0) {
      activeVisible.sort((a, b) => b.lastActivityAtMs - a.lastActivityAtMs);
      const best = activeVisible[0]!;
      return {
        action: "notify_client",
        reason: `Routed to most recently active visible client '${best.clientId}'`,
        targetClientId: best.clientId,
        targetDeviceId: best.deviceId,
      };
    }

    // Tier 3: Offline Push
    const tokens = [...this.pushTokens.values()];
    if (tokens.length > 0) {
      return {
        action: "offline_push",
        reason: `All clients away; dispatching offline push for '${input.kind}' to ${tokens.length} target(s)`,
        pushTargets: tokens,
      };
    }

    return {
      action: "noop",
      reason: "All clients away and no offline push tokens registered",
    };
  }

  /**
   * Evaluates attention routing and, if Tier 3 `offline_push` is selected, delivers push
   * payloads via the configured adapter while automatically revoking expired/410 tokens.
   */
  public async routeAndDispatch(payload: OfflinePushPayload): Promise<{
    decision: AttentionRouteDecisionDTO;
    pushedCount: number;
    revokedTokens: string[];
  }> {
    const decision = this.decideAttentionRoute({
      kind: payload.kind,
      eventScope: payload.scope,
    });
    if (decision.action !== "offline_push" || !decision.pushTargets?.length || !this.pushAdapter) {
      return { decision, pushedCount: 0, revokedTokens: [] };
    }
    let pushedCount = 0;
    const revokedTokens: string[] = [];
    for (const target of decision.pushTargets) {
      try {
        const res = await this.pushAdapter(target, payload);
        if (res.ok) {
          pushedCount += 1;
          target.lastUsedAt = this.now();
        } else if (res.invalidToken) {
          this.pushTokens.delete(target.endpointOrToken);
          if (this.sqlite) {
            try {
              this.sqlite.db
                .query("DELETE FROM push_tokens WHERE endpoint_or_token = ?")
                .run(target.endpointOrToken);
            } catch {
              // ignore
            }
          }
          revokedTokens.push(target.endpointOrToken);
        }
      } catch {
        // non-fatal network failure
      }
    }
    return { decision, pushedCount, revokedTokens };
  }
}
