import { randomUUID, timingSafeEqual } from "node:crypto";
import type { Server, ServerWebSocket } from "bun";

export interface RelayServerOptions {
  host?: string;
  port?: number;
  relaySecret?: string;
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  pairRequestTimeoutMs?: number;
}

export interface RelayHostSummary {
  hostId: string;
  hostName: string;
  connectedAt: number;
  lastSeenAt: number;
  clientCount: number;
}

export interface RelayHealthSnapshot {
  ok: true;
  service: "anna-relay";
  uptimeMs: number;
  hostsOnline: number;
  clientsOnline: number;
  hosts: RelayHostSummary[];
}

type RelayWsData =
  | {
      role: "host";
      hostId: string;
      hostName: string;
      hostSecret: string;
      registered: boolean;
      connectedAt: number;
      lastSeenAt: number;
    }
  | {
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
      lastSeenAt: number;
      pendingMessages: string[];
    };

interface HostRecord {
  hostId: string;
  hostName: string;
  hostSecret: string;
  ws: ServerWebSocket<RelayWsData>;
  connectedAt: number;
  lastSeenAt: number;
  clients: Map<string, ServerWebSocket<RelayWsData>>;
}

interface PendingPairRequest {
  reqId: string;
  hostId: string;
  pairingCode: string;
  resolve: (res: Response) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface StoredPairingOffer {
  code: string;
  hostId: string;
  hostName: string;
  hostPubKey: string;
  expiresAt: number;
  createdAt: number;
}

function safeSecretEquals(expected: string, candidate: string | null | undefined): boolean {
  if (!candidate) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(candidate, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function extractRelaySecret(req: Request, url: URL): string | null {
  const auth = req.headers.get("authorization");
  if (auth && auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  const header = req.headers.get("x-relay-secret");
  if (header) return header.trim();
  return url.searchParams.get("secret");
}

function corsHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Relay-Secret",
  };
}

function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export class AnnaRelayServer {
  private readonly host: string;
  private readonly preferredPort: number;
  private readonly relaySecret: string;
  private readonly heartbeatIntervalMs: number;
  private readonly heartbeatTimeoutMs: number;
  private readonly pairRequestTimeoutMs: number;

  private server: Server<RelayWsData> | null = null;
  private startedAt = 0;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private readonly hosts = new Map<string, HostRecord>();
  private readonly pendingPairRequests = new Map<string, PendingPairRequest>();
  private readonly pairingOffers = new Map<string, StoredPairingOffer>();

  constructor(options?: RelayServerOptions) {
    this.host = options?.host ?? process.env.HOST ?? "0.0.0.0";
    this.preferredPort = options?.port ?? Number(process.env.PORT ?? 8787);
    this.relaySecret = (options?.relaySecret ?? process.env.RELAY_SECRET ?? "").trim();
    this.heartbeatIntervalMs = options?.heartbeatIntervalMs ?? 25_000;
    this.heartbeatTimeoutMs = options?.heartbeatTimeoutMs ?? 75_000;
    this.pairRequestTimeoutMs = options?.pairRequestTimeoutMs ?? 15_000;
  }

  public get port(): number {
    return this.server?.port ?? this.preferredPort;
  }

  public get httpUrl(): string {
    const connectHost = this.host === "0.0.0.0" || this.host === "::" ? "127.0.0.1" : this.host;
    return `http://${connectHost}:${this.port}`;
  }

  public get wsUrl(): string {
    const connectHost = this.host === "0.0.0.0" || this.host === "::" ? "127.0.0.1" : this.host;
    return `ws://${connectHost}:${this.port}`;
  }

  public start(): { port: number; httpUrl: string; wsUrl: string } {
    if (this.server) {
      return { port: this.port, httpUrl: this.httpUrl, wsUrl: this.wsUrl };
    }
    this.startedAt = Date.now();
    this.server = Bun.serve<RelayWsData>({
      hostname: this.host,
      port: this.preferredPort,
      idleTimeout: 120,
      fetch: (req, server) => this.handleFetch(req, server),
      websocket: {
        maxPayloadLength: 64 * 1024 * 1024,
        open: (ws) => this.handleWsOpen(ws),
        close: (ws) => this.handleWsClose(ws),
        message: (ws, message) => this.handleWsMessage(ws, message),
        pong: (ws) => {
          ws.data.lastSeenAt = Date.now();
          if (ws.data.role === "host") {
            const rec = this.hosts.get(ws.data.hostId);
            if (rec && rec.ws === ws) rec.lastSeenAt = ws.data.lastSeenAt;
          }
        },
      },
    });

    this.heartbeatTimer = setInterval(() => this.runHeartbeatSweep(), this.heartbeatIntervalMs);
    this.heartbeatTimer.unref?.();

    return { port: this.port, httpUrl: this.httpUrl, wsUrl: this.wsUrl };
  }

  public stop(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const pending of this.pendingPairRequests.values()) {
      clearTimeout(pending.timer);
      pending.resolve(
        Response.json({ error: "Relay shutting down" }, { status: 503, headers: corsHeaders() }),
      );
    }
    this.pendingPairRequests.clear();
    this.pairingOffers.clear();

    for (const host of this.hosts.values()) {
      for (const clientWs of host.clients.values()) {
        try {
          clientWs.close(1001, "Relay shutting down");
        } catch {
          // ignore
        }
      }
      host.clients.clear();
      try {
        host.ws.close(1001, "Relay shutting down");
      } catch {
        // ignore
      }
    }
    this.hosts.clear();

    if (this.server) {
      this.server.stop(true);
      this.server = null;
    }
  }

  public getHealth(): RelayHealthSnapshot {
    let clientsOnline = 0;
    const hostList: RelayHostSummary[] = [];
    for (const rec of this.hosts.values()) {
      clientsOnline += rec.clients.size;
      hostList.push({
        hostId: rec.hostId,
        hostName: rec.hostName,
        connectedAt: rec.connectedAt,
        lastSeenAt: rec.lastSeenAt,
        clientCount: rec.clients.size,
      });
    }
    return {
      ok: true,
      service: "anna-relay",
      uptimeMs: this.startedAt > 0 ? Date.now() - this.startedAt : 0,
      hostsOnline: this.hosts.size,
      clientsOnline,
      hosts: hostList,
    };
  }

  private async handleFetch(
    req: Request,
    server: Server<RelayWsData>,
  ): Promise<Response | undefined> {
    const url = new URL(req.url);

    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (url.pathname === "/health" && req.method === "GET") {
      return Response.json(this.getHealth(), { status: 200, headers: corsHeaders() });
    }

    if (url.pathname === "/" && req.method === "GET") {
      const health = this.getHealth();
      const rows =
        health.hosts.length === 0
          ? "<tr><td colspan='3'>No hosts currently connected</td></tr>"
          : health.hosts
              .map(
                (h) =>
                  `<tr><td>${escapeHtml(h.hostName)}</td><td><code>${escapeHtml(h.hostId)}</code></td><td>${h.clientCount}</td></tr>`,
              )
              .join("");
      const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>ANNA Relay</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #1e222a; color: #e5e9f0; margin: 2rem; }
    .card { max-width: 720px; background: #262b36; border: 1px solid #3b4252; border-radius: 10px; padding: 1.5rem; }
    h1 { margin: 0 0 0.5rem; font-size: 1.25rem; }
    .meta { color: #9aa5b1; font-size: 0.9rem; margin-bottom: 1rem; }
    table { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
    th, td { text-align: left; padding: 0.5rem 0.6rem; border-bottom: 1px solid #3b4252; }
    th { color: #88c0d0; }
    code { color: #a3be8c; }
  </style>
</head>
<body>
  <div class="card">
    <h1>ANNA Relay Gateway</h1>
    <div class="meta">Status: <strong>Online</strong> · Hosts: ${health.hostsOnline} · Clients: ${health.clientsOnline} · Uptime: ${Math.floor(health.uptimeMs / 1000)}s</div>
    <table>
      <thead><tr><th>Host Name</th><th>Host ID</th><th>Clients</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>
</body>
</html>`;
      return new Response(html, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    // Host WebSocket channel: /host or /ws/host
    if (url.pathname === "/host" || url.pathname === "/ws/host") {
      if (this.relaySecret) {
        const provided = extractRelaySecret(req, url);
        if (!safeSecretEquals(this.relaySecret, provided)) {
          return Response.json({ error: "Invalid relay secret" }, { status: 401 });
        }
      }
      const hostId = (url.searchParams.get("hostId") ?? "").trim();
      const hostName = (url.searchParams.get("hostName") ?? "").trim() || hostId;
      const hostSecret = (url.searchParams.get("hostSecret") ?? "").trim();

      if (hostId && !hostSecret) {
        return Response.json({ error: "hostSecret is required when hostId is provided" }, { status: 400 });
      }
      if (hostId) {
        const existing = this.hosts.get(hostId);
        if (existing && !safeSecretEquals(existing.hostSecret, hostSecret)) {
          return Response.json({ error: "Host secret mismatch" }, { status: 403 });
        }
      }

      const now = Date.now();
      const upgraded = server.upgrade(req, {
        data: {
          role: "host",
          hostId,
          hostName,
          hostSecret,
          registered: false,
          connectedAt: now,
          lastSeenAt: now,
        },
      });
      if (upgraded) return undefined;
      return new Response("WebSocket upgrade failed", { status: 400 });
    }

    // Client WebSocket channel: /client, /ws/client, or /ws
    if (url.pathname === "/client" || url.pathname === "/ws/client" || url.pathname === "/ws") {
      const hostId = (url.searchParams.get("hostId") ?? "").trim();
      if (!hostId) {
        return Response.json({ error: "hostId query parameter is required" }, { status: 400 });
      }
      if (!this.hosts.has(hostId)) {
        return Response.json({ error: `Host offline: ${hostId}` }, { status: 404 });
      }

      const authHeader = req.headers.get("authorization");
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
      const ipInfo = server.requestIP(req);
      const now = Date.now();

      const upgraded = server.upgrade(req, {
        data: {
          role: "client",
          sessionId: `rc_${randomUUID()}`,
          hostId,
          clientType,
          deviceName,
          pairingCode,
          deviceToken,
          remoteAddress: ipInfo?.address ?? "unknown",
          accepted: false,
          connectedAt: now,
          lastSeenAt: now,
          pendingMessages: [],
        },
      });
      if (upgraded) return undefined;
      return new Response("WebSocket upgrade failed", { status: 400 });
    }

    // Read-only pairing offer metadata lookup: GET /api/pair/offer/:code
    if (req.method === "GET" && url.pathname.startsWith("/api/pair/offer/")) {
      this.pruneExpiredPairingOffers();
      const code = decodeURIComponent(url.pathname.slice("/api/pair/offer/".length)).trim();
      const offer = code ? this.pairingOffers.get(code) : undefined;
      if (!offer || offer.expiresAt <= Date.now()) {
        if (code) this.pairingOffers.delete(code);
        return Response.json(
          { error: "Invalid or expired pairing code" },
          { status: 404, headers: corsHeaders() },
        );
      }
      return Response.json(
        {
          relayUrl: `${url.protocol}//${url.host}`,
          hostId: offer.hostId,
          hostName: offer.hostName,
          hostPubKey: offer.hostPubKey,
          expiresAt: offer.expiresAt,
        },
        { status: 200, headers: corsHeaders() },
      );
    }

    // HTTP Pairing Exchange proxy: POST /api/pair/exchange, POST /pair, POST /api/pair, POST /api/pair/:hostId
    // Supports BOTH code-only (resolves hostId from pairingOffers) and explicit hostId.
    if (
      req.method === "POST" &&
      (url.pathname === "/api/pair/exchange" ||
        url.pathname === "/pair" ||
        url.pathname === "/api/pair" ||
        url.pathname.startsWith("/api/pair/"))
    ) {
      this.pruneExpiredPairingOffers();
      let body: Record<string, unknown>;
      try {
        body = (await req.json()) as Record<string, unknown>;
      } catch {
        return Response.json({ error: "Invalid JSON body" }, { status: 400, headers: corsHeaders() });
      }
      const pairingCode = typeof body.pairingCode === "string" ? body.pairingCode.trim() : "";
      const pathHostId =
        url.pathname.startsWith("/api/pair/") &&
        url.pathname !== "/api/pair/exchange" &&
        !url.pathname.startsWith("/api/pair/offer/")
          ? decodeURIComponent(url.pathname.slice("/api/pair/".length)).trim()
          : "";
      let hostId = (typeof body.hostId === "string" ? body.hostId.trim() : "") || pathHostId;
      if (!hostId && pairingCode) {
        const offer = this.pairingOffers.get(pairingCode);
        if (offer && offer.expiresAt > Date.now()) {
          hostId = offer.hostId;
        }
      }
      if (!hostId) {
        return Response.json(
          { error: pairingCode ? "Invalid or expired pairing code" : "hostId or pairingCode is required" },
          { status: pairingCode ? 404 : 400, headers: corsHeaders() },
        );
      }
      const host = this.hosts.get(hostId);
      if (!host || host.ws.readyState !== 1) {
        return Response.json(
          { error: `Host offline: ${hostId}` },
          { status: 404, headers: corsHeaders() },
        );
      }

      const reqId = `pair_${randomUUID()}`;
      return new Promise<Response>((resolve) => {
        const timer = setTimeout(() => {
          this.pendingPairRequests.delete(reqId);
          resolve(
            Response.json(
              { error: "Host pairing request timed out" },
              { status: 504, headers: corsHeaders() },
            ),
          );
        }, this.pairRequestTimeoutMs);
        timer.unref?.();

        this.pendingPairRequests.set(reqId, { reqId, hostId, pairingCode, resolve, timer });
        host.ws.sendText(
          JSON.stringify({
            type: "host.http_pair",
            reqId,
            body: {
              pairingCode,
              deviceName: typeof body.deviceName === "string" ? body.deviceName : "",
              deviceType: body.deviceType === "desktop" ? "desktop" : "mobile",
              ...(typeof body.clientId === "string" && body.clientId.trim()
                ? { clientId: body.clientId.trim() }
                : {}),
            },
          }),
        );
      });
    }

    return new Response("Not Found", { status: 404, headers: corsHeaders() });
  }

  private handleWsOpen(ws: ServerWebSocket<RelayWsData>): void {
    const data = ws.data;
    if (data.role === "host") {
      if (data.hostId && data.hostSecret) {
        this.registerHost(ws, data.hostId, data.hostName || data.hostId, data.hostSecret);
      }
      return;
    }

    // Client connected: attach to host and send client.open control frame
    const host = this.hosts.get(data.hostId);
    if (!host || host.ws.readyState !== 1) {
      ws.close(4404, "Host offline");
      return;
    }
    host.clients.set(data.sessionId, ws);
    host.ws.sendText(
      JSON.stringify({
        type: "client.open",
        sessionId: data.sessionId,
        clientType: data.clientType,
        deviceName: data.deviceName,
        pairingCode: data.pairingCode,
        deviceToken: data.deviceToken,
        remoteAddress: data.remoteAddress,
      }),
    );
  }

  private handleWsClose(ws: ServerWebSocket<RelayWsData>): void {
    const data = ws.data;
    if (data.role === "host") {
      if (!data.hostId) return;
      const current = this.hosts.get(data.hostId);
      if (!current || current.ws !== ws) return;
      this.hosts.delete(data.hostId);
      for (const clientWs of current.clients.values()) {
        try {
          clientWs.close(4410, "Host disconnected");
        } catch {
          // ignore
        }
      }
      current.clients.clear();
      for (const [reqId, pending] of this.pendingPairRequests.entries()) {
        if (pending.hostId === data.hostId) {
          clearTimeout(pending.timer);
          this.pendingPairRequests.delete(reqId);
          pending.resolve(
            Response.json(
              { error: "Host disconnected during pairing" },
              { status: 502, headers: corsHeaders() },
            ),
          );
        }
      }
      for (const [code, offer] of this.pairingOffers.entries()) {
        if (offer.hostId === data.hostId) {
          this.pairingOffers.delete(code);
        }
      }
      return;
    }
    const host = this.hosts.get(data.hostId);
    if (!host) return;
    if (host.clients.delete(data.sessionId) && host.ws.readyState === 1) {
      host.ws.sendText(
        JSON.stringify({
          type: "client.close",
          sessionId: data.sessionId,
        }),
      );
    }
  }

  private handleWsMessage(
    ws: ServerWebSocket<RelayWsData>,
    message: string | Buffer | Uint8Array,
  ): void {
    const raw = typeof message === "string" ? message : Buffer.from(message).toString("utf8");
    ws.data.lastSeenAt = Date.now();

    if (ws.data.role === "host") {
      this.handleHostMessage(ws, raw);
    } else {
      this.handleClientMessage(ws, raw);
    }
  }

  private registerHost(
    ws: ServerWebSocket<RelayWsData>,
    hostId: string,
    hostName: string,
    hostSecret: string,
  ): void {
    if (ws.data.role !== "host") return;
    const existing = this.hosts.get(hostId);
    if (existing && existing.ws !== ws) {
      if (!safeSecretEquals(existing.hostSecret, hostSecret)) {
        ws.sendText(JSON.stringify({ type: "host.error", code: 403, message: "Host secret mismatch" }));
        ws.close(4403, "Host secret mismatch");
        return;
      }
      // Replace stale/previous connection cleanly
      for (const clientWs of existing.clients.values()) {
        try {
          clientWs.close(4410, "Host reconnected");
        } catch {
          // ignore
        }
      }
      existing.clients.clear();
      try {
        existing.ws.close(4000, "Replaced by newer host connection");
      } catch {
        // ignore
      }
    }

    ws.data.hostId = hostId;
    ws.data.hostName = hostName || hostId;
    ws.data.hostSecret = hostSecret;
    ws.data.registered = true;
    ws.data.lastSeenAt = Date.now();

    this.hosts.set(hostId, {
      hostId,
      hostName: ws.data.hostName,
      hostSecret,
      ws,
      connectedAt: ws.data.connectedAt,
      lastSeenAt: ws.data.lastSeenAt,
      clients: new Map(),
    });

    ws.sendText(
      JSON.stringify({
        type: "host.registered",
        hostId,
        hostName: ws.data.hostName,
        ts: Date.now(),
      }),
    );
  }

  private handleHostMessage(ws: ServerWebSocket<RelayWsData>, raw: string): void {
    if (ws.data.role !== "host") return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = typeof msg.type === "string" ? msg.type : "";
    if (type === "ping") {
      ws.sendText(JSON.stringify({ type: "pong", ts: Date.now() }));
      return;
    }
    if (type === "pong") {
      const rec = this.hosts.get(ws.data.hostId);
      if (rec && rec.ws === ws) rec.lastSeenAt = Date.now();
      return;
    }

    if (type === "host.register") {
      const hostId = typeof msg.hostId === "string" ? msg.hostId.trim() : "";
      const hostName = typeof msg.hostName === "string" ? msg.hostName.trim() : hostId;
      const hostSecret = typeof msg.hostSecret === "string" ? msg.hostSecret.trim() : "";
      if (!hostId || !hostSecret) {
        ws.sendText(
          JSON.stringify({ type: "host.error", code: 400, message: "hostId and hostSecret are required" }),
        );
        return;
      }
      this.registerHost(ws, hostId, hostName, hostSecret);
      return;
    }

    const host = this.hosts.get(ws.data.hostId);
    if (!host || host.ws !== ws) return;
    host.lastSeenAt = Date.now();

    if (type === "host.updateName" && typeof msg.hostName === "string" && msg.hostName.trim()) {
      host.hostName = msg.hostName.trim();
      ws.data.hostName = host.hostName;
      return;
    }

    if (type === "host.register_pairing") {
      this.pruneExpiredPairingOffers();
      const pairingCode = typeof msg.pairingCode === "string" ? msg.pairingCode.trim() : "";
      if (!pairingCode) return;
      const now = Date.now();
      const rawExpires = typeof msg.expiresAt === "number" ? msg.expiresAt : now + 5 * 60_000;
      const expiresAt = Math.min(Math.max(rawExpires, now + 5_000), now + 10 * 60_000);
      this.pairingOffers.set(pairingCode, {
        code: pairingCode,
        hostId: host.hostId,
        hostName:
          typeof msg.hostName === "string" && msg.hostName.trim()
            ? msg.hostName.trim()
            : host.hostName,
        hostPubKey: typeof msg.hostPubKey === "string" ? msg.hostPubKey.trim() : "",
        expiresAt,
        createdAt: now,
      });
      return;
    }

    if (type === "host.revoke_pairing") {
      const pairingCode = typeof msg.pairingCode === "string" ? msg.pairingCode.trim() : "";
      if (pairingCode) {
        this.pairingOffers.delete(pairingCode);
      }
      return;
    }

    if (type === "host.http_pair_result") {
      const reqId = typeof msg.reqId === "string" ? msg.reqId : "";
      const pending = this.pendingPairRequests.get(reqId);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pendingPairRequests.delete(reqId);
      if (msg.ok) {
        if (pending.pairingCode) {
          this.pairingOffers.delete(pending.pairingCode);
        }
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
      const clientWs = host.clients.get(sessionId);
      if (!clientWs || clientWs.data.role !== "client") return;
      clientWs.data.accepted = true;
      // Flush any RPC frames queued while waiting for host auth acceptance
      const queued = clientWs.data.pendingMessages.splice(0);
      for (const payload of queued) {
        host.ws.sendText(
          JSON.stringify({
            type: "client.rpc",
            sessionId,
            payload,
          }),
        );
      }
      return;
    }

    if (type === "client.rejected" || type === "host.kick") {
      const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : "";
      const clientWs = host.clients.get(sessionId);
      if (!clientWs) return;
      host.clients.delete(sessionId);
      const code = type === "host.kick" ? 4401 : typeof msg.code === "number" ? 4000 + (msg.code % 1000) : 4401;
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
      const clientWs = host.clients.get(sessionId);
      if (!clientWs || clientWs.readyState !== 1) return;
      clientWs.sendText(payload);
      return;
    }

    if (type === "host.broadcast") {
      const payload = typeof msg.payload === "string" ? msg.payload : "";
      if (!payload) return;
      const targetSessions = Array.isArray(msg.sessionIds)
        ? new Set(msg.sessionIds.filter((s): s is string => typeof s === "string"))
        : null;
      for (const [sessionId, clientWs] of host.clients.entries()) {
        if (targetSessions && !targetSessions.has(sessionId)) continue;
        if (clientWs.data.role === "client" && clientWs.data.accepted && clientWs.readyState === 1) {
          try {
            clientWs.sendText(payload);
          } catch {
            // ignore broken pipe
          }
        }
      }
    }
  }

  private handleClientMessage(ws: ServerWebSocket<RelayWsData>, raw: string): void {
    if (ws.data.role !== "client") return;
    const host = this.hosts.get(ws.data.hostId);
    if (!host || host.ws.readyState !== 1) {
      ws.close(4410, "Host offline");
      return;
    }

    if (!ws.data.accepted) {
      // Queue until host sends client.accepted (bounded to avoid abuse)
      if (ws.data.pendingMessages.length < 32) {
        ws.data.pendingMessages.push(raw);
      }
      return;
    }

    host.ws.sendText(
      JSON.stringify({
        type: "client.rpc",
        sessionId: ws.data.sessionId,
        payload: raw,
      }),
    );
  }

  private pruneExpiredPairingOffers(): void {
    const now = Date.now();
    for (const [code, offer] of this.pairingOffers.entries()) {
      if (offer.expiresAt <= now) {
        this.pairingOffers.delete(code);
      }
    }
  }

  private runHeartbeatSweep(): void {
    const now = Date.now();
    for (const [hostId, host] of this.hosts.entries()) {
      if (now - host.lastSeenAt > this.heartbeatTimeoutMs) {
        this.hosts.delete(hostId);
        for (const clientWs of host.clients.values()) {
          try {
            clientWs.close(4410, "Host heartbeat timeout");
          } catch {
            // ignore
          }
        }
        host.clients.clear();
        try {
          host.ws.close(4408, "Heartbeat timeout");
        } catch {
          // ignore
        }
        continue;
      }

      if (host.ws.readyState === 1) {
        try {
          host.ws.sendText(JSON.stringify({ type: "ping", ts: now }));
        } catch {
          // ignore
        }
      }

      for (const [sessionId, clientWs] of host.clients.entries()) {
        if (now - clientWs.data.lastSeenAt > this.heartbeatTimeoutMs) {
          host.clients.delete(sessionId);
          try {
            clientWs.close(4408, "Client heartbeat timeout");
          } catch {
            // ignore
          }
          if (host.ws.readyState === 1) {
            host.ws.sendText(JSON.stringify({ type: "client.close", sessionId }));
          }
        } else if (clientWs.readyState === 1) {
          try {
            clientWs.ping();
          } catch {
            // ignore
          }
        }
      }
    }
  }
}
