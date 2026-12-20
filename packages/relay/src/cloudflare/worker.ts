import type { RelayWorkerEnv } from "./cf-types.ts";
import { PairingRegistry, type StoredPairingOffer } from "./pairing-registry-do.ts";
import { RelayRoom } from "./relay-room-do.ts";

export { PairingRegistry, RelayRoom };

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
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

export default {
  async fetch(request: Request, env: RelayWorkerEnv): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (url.pathname === "/health" && request.method === "GET") {
      return Response.json(
        {
          ok: true,
          service: "anna-relay",
          runtime: "cloudflare-workers",
          hibernation: true,
          ts: Date.now(),
        },
        { status: 200, headers: corsHeaders() },
      );
    }

    if (url.pathname === "/" && request.method === "GET") {
      const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>ANNA Relay (Cloudflare Workers)</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #1e222a; color: #e5e9f0; margin: 2rem; }
    .card { max-width: 680px; background: #262b36; border: 1px solid #3b4252; border-radius: 10px; padding: 1.5rem; }
    h1 { margin: 0 0 0.5rem; font-size: 1.25rem; }
    .meta { color: #9aa5b1; font-size: 0.9rem; margin-bottom: 1rem; }
    code { color: #a3be8c; background: #1e222a; padding: 0.1rem 0.35rem; border-radius: 4px; }
    ul { padding-left: 1.2rem; line-height: 1.7; color: #d8dee9; font-size: 0.92rem; }
  </style>
</head>
<body>
  <div class="card">
    <h1>ANNA Relay Gateway</h1>
    <div class="meta">Runtime: <strong>Cloudflare Workers + Durable Objects (Hibernation API)</strong> · Status: <strong>Online</strong></div>
    <ul>
      <li><code>GET /health</code> — Health probe</li>
      <li><code>WS /host?hostId=...&amp;hostSecret=...</code> — Daemon outbound tunnel</li>
      <li><code>WS /client?hostId=...&amp;deviceToken=...</code> — Mobile/Peer blind E2EE tunnel</li>
      <li><code>POST /api/pair/exchange</code> — One-time 6-digit pairing code exchange</li>
    </ul>
  </div>
</body>
</html>`;
      return new Response(html, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8", ...corsHeaders() },
      });
    }

    // Host WebSocket channel: /host or /ws/host
    if (url.pathname === "/host" || url.pathname === "/ws/host") {
      const expectedSecret = (env.RELAY_SECRET ?? "").trim();
      if (expectedSecret) {
        const provided = extractRelaySecret(request, url);
        if (!provided || !constantTimeEquals(expectedSecret, provided)) {
          return Response.json(
            { error: "Invalid relay secret" },
            { status: 401, headers: corsHeaders() },
          );
        }
      }
      const hostId = (url.searchParams.get("hostId") ?? "").trim();
      if (!hostId) {
        return Response.json(
          { error: "hostId query parameter is required" },
          { status: 400, headers: corsHeaders() },
        );
      }
      const stub = env.RELAY_ROOM.get(env.RELAY_ROOM.idFromName(hostId));
      return stub.fetch(request);
    }

    // Client WebSocket channel: /client, /ws/client, or /ws
    if (url.pathname === "/client" || url.pathname === "/ws/client" || url.pathname === "/ws") {
      const hostId = (url.searchParams.get("hostId") ?? "").trim();
      if (!hostId) {
        return Response.json(
          { error: "hostId query parameter is required" },
          { status: 400, headers: corsHeaders() },
        );
      }
      const stub = env.RELAY_ROOM.get(env.RELAY_ROOM.idFromName(hostId));
      return stub.fetch(request);
    }

    // Optional read-only pairing offer metadata lookup: GET /api/pair/offer/:code
    if (request.method === "GET" && url.pathname.startsWith("/api/pair/offer/")) {
      const code = decodeURIComponent(url.pathname.slice("/api/pair/offer/".length)).trim();
      if (!code) {
        return Response.json({ error: "code is required" }, { status: 400, headers: corsHeaders() });
      }
      const registry = env.PAIRING_REGISTRY.get(env.PAIRING_REGISTRY.idFromName("global"));
      const lookupRes = await registry.fetch("https://pairing-registry/internal/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, consume: false }),
      });
      if (!lookupRes.ok) {
        return Response.json(
          { error: "Invalid or expired pairing code" },
          { status: 404, headers: corsHeaders() },
        );
      }
      const data = (await lookupRes.json()) as { offer: StoredPairingOffer };
      return Response.json(
        {
          relayUrl: `${url.protocol}//${url.host}`,
          hostId: data.offer.hostId,
          hostName: data.offer.hostName,
          hostPubKey: data.offer.hostPubKey,
          expiresAt: data.offer.expiresAt,
        },
        { status: 200, headers: corsHeaders() },
      );
    }

    // One-time 6-digit pairing code exchange:
    // POST /api/pair/exchange, POST /pair, POST /api/pair, POST /api/pair/:hostId
    // Supports BOTH code-only (resolves hostId from PairingRegistry) and explicit hostId.
    if (
      request.method === "POST" &&
      (url.pathname === "/api/pair/exchange" ||
        url.pathname === "/pair" ||
        url.pathname === "/api/pair" ||
        url.pathname.startsWith("/api/pair/"))
    ) {
      let body: Record<string, unknown>;
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return Response.json(
          { error: "Invalid JSON body" },
          { status: 400, headers: corsHeaders() },
        );
      }

      const pairingCode = typeof body.pairingCode === "string" ? body.pairingCode.trim() : "";
      if (!pairingCode) {
        return Response.json(
          { error: "pairingCode is required" },
          { status: 400, headers: corsHeaders() },
        );
      }

      const pathHostId =
        url.pathname.startsWith("/api/pair/") &&
        url.pathname !== "/api/pair/exchange" &&
        !url.pathname.startsWith("/api/pair/offer/")
          ? decodeURIComponent(url.pathname.slice("/api/pair/".length)).trim()
          : "";
      let hostId = (typeof body.hostId === "string" ? body.hostId.trim() : "") || pathHostId;

      const registry = env.PAIRING_REGISTRY.get(env.PAIRING_REGISTRY.idFromName("global"));
      if (!hostId) {
        const resolveRes = await registry.fetch("https://pairing-registry/internal/resolve", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: pairingCode, consume: false }),
        });
        if (!resolveRes.ok) {
          return Response.json(
            { error: "Invalid or expired pairing code" },
            { status: 404, headers: corsHeaders() },
          );
        }
        const resolved = (await resolveRes.json()) as { offer: StoredPairingOffer };
        hostId = resolved.offer.hostId;
      }

      const room = env.RELAY_ROOM.get(env.RELAY_ROOM.idFromName(hostId));
      const pairRes = await room.fetch("https://relay-room/internal/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pairingCode,
          deviceName: typeof body.deviceName === "string" ? body.deviceName : "",
          deviceType: body.deviceType === "desktop" ? "desktop" : "mobile",
          ...(typeof body.clientId === "string" && body.clientId.trim()
            ? { clientId: body.clientId.trim() }
            : {}),
        }),
      });

      // Immediately revoke the short code in PairingRegistry on success (one-time invalidation)
      if (pairRes.ok) {
        await registry
          .fetch("https://pairing-registry/internal/revoke", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code: pairingCode }),
          })
          .catch(() => undefined);
      }

      return pairRes;
    }

    return new Response("Not Found", { status: 404, headers: corsHeaders() });
  },
};
