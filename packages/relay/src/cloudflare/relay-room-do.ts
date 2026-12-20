import {
  createWebSocketAutoResponsePair,
  createWebSocketPair,
  createWebSocketUpgradeResponse,
  type CFWebSocket,
  type DurableObjectState,
  type RelayWorkerEnv,
} from "./cf-types.ts";

interface HostAttachment {
  role: "host";
  hostId: string;
  hostName: string;
  hostSecret: string;
  hostPubKey: string;
  connectedAt: number;
}

interface ClientAttachment {
  role: "client";
  sessionId: string;
  hostId: string;
  clientType: "mobile" | "desktop";
  deviceName: string;
  pairingCode: string;
  deviceToken: string;
  remoteAddress: string;
  accepted: boolean;
  connectedAt: number;
}

type WsAttachment = HostAttachment | ClientAttachment;

interface PendingPairRequest {
  reqId: string;
  resolve: (res: Response) => void;
  timer: ReturnType<typeof setTimeout>;
}

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function corsHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Relay-Secret",
  };
}

/**
 * SQLite-backed Durable Object (one instance per `hostId`) using WebSocket Hibernation API.
 * Blindly forwards encrypted or JSON-RPC frames between one host daemon and N mobile/desktop clients.
 */
export class RelayRoom {
  private readonly ctx: DurableObjectState;
  private readonly env: RelayWorkerEnv;
  private readonly pendingPairRequests = new Map<string, PendingPairRequest>();
  private readonly pendingClientQueues = new Map<string, string[]>();
  private initialized = false;

  constructor(ctx: DurableObjectState, env: RelayWorkerEnv) {
    this.ctx = ctx;
    this.env = env;
    // Respond to {"type":"ping"} without waking the Durable Object from hibernation
    const autoPair = createWebSocketAutoResponsePair('{"type":"ping"}', '{"type":"pong"}');
    if (autoPair) {
      this.ctx.setWebSocketAutoResponse(autoPair);
    }
  }

  private ensureSchema(): void {
    if (this.initialized) return;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS host_meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        host_id TEXT NOT NULL,
        host_name TEXT NOT NULL,
        host_secret TEXT NOT NULL,
        host_pub_key TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL
      );
    `);
    this.initialized = true;
  }

  private getStoredHostMeta(): {
    hostId: string;
    hostName: string;
    hostSecret: string;
    hostPubKey: string;
  } | null {
    this.ensureSchema();
    const rows = this.ctx.storage.sql
      .exec<{
        host_id: string;
        host_name: string;
        host_secret: string;
        host_pub_key: string;
      }>("SELECT host_id, host_name, host_secret, host_pub_key FROM host_meta WHERE id = 1")
      .toArray();
    const row = rows[0];
    if (!row) return null;
    return {
      hostId: row.host_id,
      hostName: row.host_name,
      hostSecret: row.host_secret,
      hostPubKey: row.host_pub_key,
    };
  }

  private saveHostMeta(hostId: string, hostName: string, hostSecret: string, hostPubKey: string): void {
    this.ensureSchema();
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO host_meta (id, host_id, host_name, host_secret, host_pub_key, updated_at)
       VALUES (1, ?, ?, ?, ?, ?)`,
      hostId,
      hostName,
      hostSecret,
      hostPubKey,
      Date.now(),
    );
  }

  private getHostSocket(): CFWebSocket | null {
    const sockets = this.ctx.getWebSockets("host");
    return sockets[0] ?? null;
  }

  private getClientSocket(sessionId: string): CFWebSocket | null {
    const sockets = this.ctx.getWebSockets(`session:${sessionId}`);
    return sockets[0] ?? null;
  }

  private getAllClientSockets(): CFWebSocket[] {
    return this.ctx.getWebSockets("client");
  }

  private getAttachment(ws: CFWebSocket): WsAttachment | null {
    try {
      const att = ws.deserializeAttachment();
      if (att && typeof att === "object" && "role" in att) {
        return att as WsAttachment;
      }
    } catch {
      // ignore
    }
    return null;
  }

  public async fetch(request: Request): Promise<Response> {
    this.ensureSchema();
    const url = new URL(request.url);

    // Internal status query
    if (url.pathname === "/internal/status" && request.method === "GET") {
      const hostWs = this.getHostSocket();
      const meta = this.getStoredHostMeta();
      return Response.json({
        online: Boolean(hostWs),
        hostId: meta?.hostId ?? null,
        hostName: meta?.hostName ?? null,
        clientCount: this.getAllClientSockets().length,
      });
    }

    // Internal HTTP pairing exchange proxied to the online host daemon
    if (url.pathname === "/internal/pair" && request.method === "POST") {
      const hostWs = this.getHostSocket();
      if (!hostWs) {
        return Response.json(
          { error: "Host offline" },
          { status: 404, headers: corsHeaders() },
        );
      }

      let body: {
        pairingCode?: string;
        deviceName?: string;
        deviceType?: "mobile" | "desktop";
        clientId?: string;
      };
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return Response.json(
          { error: "Invalid JSON body" },
          { status: 400, headers: corsHeaders() },
        );
      }

      const reqId = `pair_${crypto.randomUUID()}`;
      return new Promise<Response>((resolve) => {
        const timer = setTimeout(() => {
          this.pendingPairRequests.delete(reqId);
          resolve(
            Response.json(
              { error: "Host pairing request timed out" },
              { status: 504, headers: corsHeaders() },
            ),
          );
        }, 15_000);

        this.pendingPairRequests.set(reqId, { reqId, resolve, timer });
        try {
          hostWs.send(
            JSON.stringify({
              type: "host.http_pair",
              reqId,
              body: {
                pairingCode: typeof body.pairingCode === "string" ? body.pairingCode : "",
                deviceName: typeof body.deviceName === "string" ? body.deviceName : "",
                deviceType: body.deviceType === "desktop" ? "desktop" : "mobile",
                ...(typeof body.clientId === "string" && body.clientId.trim()
                  ? { clientId: body.clientId.trim() }
                  : {}),
              },
            }),
          );
        } catch {
          clearTimeout(timer);
          this.pendingPairRequests.delete(reqId);
          resolve(
            Response.json(
              { error: "Failed to forward pairing request to host" },
              { status: 502, headers: corsHeaders() },
            ),
          );
        }
      });
    }

    // Host WebSocket upgrade
    if (url.pathname === "/host" || url.pathname === "/ws/host") {
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return new Response("Expected WebSocket upgrade", { status: 426 });
      }
      const hostId = (url.searchParams.get("hostId") ?? "").trim();
      const hostName = (url.searchParams.get("hostName") ?? "").trim() || hostId;
      const hostSecret = (url.searchParams.get("hostSecret") ?? "").trim();
      const hostPubKey = (url.searchParams.get("hostPubKey") ?? "").trim();

      if (!hostId || !hostSecret) {
        return Response.json(
          { error: "hostId and hostSecret are required" },
          { status: 400, headers: corsHeaders() },
        );
      }

      const existingMeta = this.getStoredHostMeta();
      const existingHostWs = this.getHostSocket();
      if (existingHostWs && existingMeta && !constantTimeEquals(existingMeta.hostSecret, hostSecret)) {
        return Response.json(
          { error: "Host secret mismatch" },
          { status: 403, headers: corsHeaders() },
        );
      }

      // Close stale host connection and existing clients cleanly
      if (existingHostWs) {
        for (const clientWs of this.getAllClientSockets()) {
          try {
            clientWs.close(4410, "Host reconnected");
          } catch {
            // ignore
          }
        }
        try {
          existingHostWs.close(4000, "Replaced by newer host connection");
        } catch {
          // ignore
        }
      }

      this.saveHostMeta(hostId, hostName, hostSecret, hostPubKey);

      const pair = createWebSocketPair();
      const clientSide = pair[0];
      const serverSide = pair[1];

      this.ctx.acceptWebSocket(serverSide, ["host", `host:${hostId}`]);
      const attachment: HostAttachment = {
        role: "host",
        hostId,
        hostName,
        hostSecret,
        hostPubKey,
        connectedAt: Date.now(),
      };
      serverSide.serializeAttachment(attachment);
      serverSide.send(
        JSON.stringify({
          type: "host.registered",
          hostId,
          hostName,
          ts: Date.now(),
        }),
      );

      return createWebSocketUpgradeResponse(clientSide);
    }

    // Client WebSocket upgrade
    if (url.pathname === "/client" || url.pathname === "/ws/client" || url.pathname === "/ws") {
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return new Response("Expected WebSocket upgrade", { status: 426 });
      }
      const hostId = (url.searchParams.get("hostId") ?? "").trim();
      const hostWs = this.getHostSocket();
      if (!hostWs) {
        return Response.json(
          { error: `Host offline: ${hostId}` },
          { status: 404, headers: corsHeaders() },
        );
      }

      const authHeader = request.headers.get("authorization");
      const bearerToken =
        authHeader && authHeader.toLowerCase().startsWith("bearer ")
          ? authHeader.slice(7).trim()
          : "";
      const deviceToken = (
        url.searchParams.get("deviceToken") ??
        url.searchParams.get("token") ??
        bearerToken
      ).trim();
      const pairingCode = (url.searchParams.get("pairingCode") ?? "").trim();
      const deviceName = (url.searchParams.get("deviceName") ?? "").trim();
      const rawClientType = (url.searchParams.get("clientType") ?? "mobile").trim().toLowerCase();
      const clientType: "mobile" | "desktop" = rawClientType === "desktop" ? "desktop" : "mobile";
      const remoteAddress =
        request.headers.get("cf-connecting-ip") ??
        request.headers.get("x-forwarded-for") ??
        "unknown";
      const sessionId = `rc_${crypto.randomUUID()}`;

      const pair = createWebSocketPair();
      const clientSide = pair[0];
      const serverSide = pair[1];

      this.ctx.acceptWebSocket(serverSide, ["client", `session:${sessionId}`]);
      const attachment: ClientAttachment = {
        role: "client",
        sessionId,
        hostId,
        clientType,
        deviceName,
        pairingCode,
        deviceToken,
        remoteAddress,
        accepted: false,
        connectedAt: Date.now(),
      };
      serverSide.serializeAttachment(attachment);

      hostWs.send(
        JSON.stringify({
          type: "client.open",
          sessionId,
          clientType,
          deviceName,
          pairingCode,
          deviceToken,
          remoteAddress,
        }),
      );

      return createWebSocketUpgradeResponse(clientSide);
    }

    return new Response("Not Found", { status: 404, headers: corsHeaders() });
  }

  public async webSocketMessage(ws: CFWebSocket, message: string | ArrayBuffer): Promise<void> {
    const raw =
      typeof message === "string" ? message : new TextDecoder().decode(new Uint8Array(message));
    const att = this.getAttachment(ws);
    if (!att) return;

    if (att.role === "host") {
      await this.handleHostMessage(ws, att, raw);
    } else {
      this.handleClientMessage(ws, att, raw);
    }
  }

  public async webSocketClose(ws: CFWebSocket, _code: number, _reason: string): Promise<void> {
    const att = this.getAttachment(ws);
    if (!att) return;

    if (att.role === "host") {
      // Only clean up if no other host socket replaced this one
      const currentHost = this.getHostSocket();
      if (currentHost && currentHost !== ws) return;

      for (const clientWs of this.getAllClientSockets()) {
        try {
          clientWs.close(4410, "Host disconnected");
        } catch {
          // ignore
        }
      }
      this.pendingClientQueues.clear();

      for (const [reqId, pending] of this.pendingPairRequests.entries()) {
        clearTimeout(pending.timer);
        this.pendingPairRequests.delete(reqId);
        pending.resolve(
          Response.json(
            { error: "Host disconnected during pairing" },
            { status: 502, headers: corsHeaders() },
          ),
        );
      }

      // Revoke any active pairing codes for this host
      const registry = this.env.PAIRING_REGISTRY.get(this.env.PAIRING_REGISTRY.idFromName("global"));
      this.ctx.waitUntil(
        registry
          .fetch("https://pairing-registry/internal/revoke", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ hostId: att.hostId }),
          })
          .catch(() => undefined),
      );
      return;
    }

    // Client disconnected
    this.pendingClientQueues.delete(att.sessionId);
    const hostWs = this.getHostSocket();
    if (hostWs) {
      try {
        hostWs.send(
          JSON.stringify({
            type: "client.close",
            sessionId: att.sessionId,
          }),
        );
      } catch {
        // ignore
      }
    }
  }

  public async webSocketError(ws: CFWebSocket, _error: unknown): Promise<void> {
    try {
      ws.close(1011, "WebSocket error");
    } catch {
      // ignore
    }
  }

  private async handleHostMessage(ws: CFWebSocket, att: HostAttachment, raw: string): Promise<void> {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = typeof msg.type === "string" ? msg.type : "";
    if (type === "ping") {
      ws.send(JSON.stringify({ type: "pong", ts: Date.now() }));
      return;
    }
    if (type === "pong") {
      return;
    }

    if (type === "host.updateName" && typeof msg.hostName === "string" && msg.hostName.trim()) {
      att.hostName = msg.hostName.trim();
      ws.serializeAttachment(att);
      this.saveHostMeta(att.hostId, att.hostName, att.hostSecret, att.hostPubKey);
      return;
    }

    if (type === "host.register_pairing") {
      const pairingCode = typeof msg.pairingCode === "string" ? msg.pairingCode.trim() : "";
      const hostPubKey =
        typeof msg.hostPubKey === "string" ? msg.hostPubKey.trim() : att.hostPubKey;
      const hostName =
        typeof msg.hostName === "string" && msg.hostName.trim()
          ? msg.hostName.trim()
          : att.hostName;
      const expiresAt = typeof msg.expiresAt === "number" ? msg.expiresAt : Date.now() + 5 * 60_000;
      if (!pairingCode) return;

      const registry = this.env.PAIRING_REGISTRY.get(this.env.PAIRING_REGISTRY.idFromName("global"));
      await registry.fetch("https://pairing-registry/internal/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: pairingCode,
          hostId: att.hostId,
          hostName,
          hostPubKey,
          expiresAt,
        }),
      });
      return;
    }

    if (type === "host.revoke_pairing") {
      const pairingCode = typeof msg.pairingCode === "string" ? msg.pairingCode.trim() : "";
      if (!pairingCode) return;
      const registry = this.env.PAIRING_REGISTRY.get(this.env.PAIRING_REGISTRY.idFromName("global"));
      await registry.fetch("https://pairing-registry/internal/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: pairingCode }),
      });
      return;
    }

    if (type === "host.http_pair_result") {
      const reqId = typeof msg.reqId === "string" ? msg.reqId : "";
      const pending = this.pendingPairRequests.get(reqId);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pendingPairRequests.delete(reqId);
      if (msg.ok) {
        pending.resolve(Response.json(msg.data ?? {}, { status: 200, headers: corsHeaders() }));
      } else {
        const status = typeof msg.status === "number" ? msg.status : 400;
        pending.resolve(
          Response.json(
            { error: typeof msg.error === "string" ? msg.error : "Pairing failed" },
            { status, headers: corsHeaders() },
          ),
        );
      }
      return;
    }

    if (type === "client.accepted") {
      const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : "";
      const clientWs = this.getClientSocket(sessionId);
      if (!clientWs) return;
      const clientAtt = this.getAttachment(clientWs);
      if (!clientAtt || clientAtt.role !== "client") return;
      clientAtt.accepted = true;
      clientWs.serializeAttachment(clientAtt);

      const queued = this.pendingClientQueues.get(sessionId);
      if (queued && queued.length > 0) {
        this.pendingClientQueues.delete(sessionId);
        for (const payload of queued) {
          ws.send(
            JSON.stringify({
              type: "client.rpc",
              sessionId,
              payload,
            }),
          );
        }
      }
      return;
    }

    if (type === "client.rejected" || type === "host.kick") {
      const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : "";
      this.pendingClientQueues.delete(sessionId);
      const clientWs = this.getClientSocket(sessionId);
      if (!clientWs) return;
      const code =
        type === "host.kick"
          ? 4401
          : typeof msg.code === "number"
            ? 4000 + (msg.code % 1000)
            : 4401;
      const reason = typeof msg.reason === "string" ? msg.reason : "Unauthorized";
      try {
        clientWs.close(code, reason);
      } catch {
        // ignore
      }
      return;
    }

    if (type === "host.rpc") {
      const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : "";
      const payload = typeof msg.payload === "string" ? msg.payload : "";
      const clientWs = this.getClientSocket(sessionId);
      if (!clientWs) return;
      try {
        clientWs.send(payload);
      } catch {
        // ignore
      }
      return;
    }

    if (type === "host.broadcast") {
      const payload = typeof msg.payload === "string" ? msg.payload : "";
      if (!payload) return;
      const targetSessions = Array.isArray(msg.sessionIds)
        ? new Set(msg.sessionIds.filter((s): s is string => typeof s === "string"))
        : null;
      for (const clientWs of this.getAllClientSockets()) {
        const clientAtt = this.getAttachment(clientWs);
        if (!clientAtt || clientAtt.role !== "client" || !clientAtt.accepted) continue;
        if (targetSessions && !targetSessions.has(clientAtt.sessionId)) continue;
        try {
          clientWs.send(payload);
        } catch {
          // ignore
        }
      }
    }
  }

  private handleClientMessage(ws: CFWebSocket, att: ClientAttachment, raw: string): void {
    const hostWs = this.getHostSocket();
    if (!hostWs) {
      try {
        ws.close(4410, "Host offline");
      } catch {
        // ignore
      }
      return;
    }

    if (!att.accepted) {
      const queue = this.pendingClientQueues.get(att.sessionId) ?? [];
      if (queue.length < 32) {
        queue.push(raw);
        this.pendingClientQueues.set(att.sessionId, queue);
      }
      return;
    }

    hostWs.send(
      JSON.stringify({
        type: "client.rpc",
        sessionId: att.sessionId,
        payload: raw,
      }),
    );
  }
}
