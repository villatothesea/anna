import { afterEach, describe, expect, test } from "bun:test";
import { AnnaRelayServer } from "../src/relay-server.ts";

const activeRelays: AnnaRelayServer[] = [];
const activeSockets: WebSocket[] = [];

function trackRelay(server: AnnaRelayServer): AnnaRelayServer {
  activeRelays.push(server);
  return server;
}

function openWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    activeSockets.push(ws);
    ws.onopen = () => resolve(ws);
    ws.onerror = (err) => reject(err);
  });
}

function nextMessage(ws: WebSocket, timeoutMs = 5000): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for WS message")), timeoutMs);
    ws.addEventListener(
      "message",
      (ev) => {
        clearTimeout(timer);
        resolve(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data as ArrayBuffer).toString("utf8"));
      },
      { once: true },
    );
  });
}

function waitClose(ws: WebSocket, timeoutMs = 5000): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for WS close")), timeoutMs);
    ws.addEventListener(
      "close",
      (ev) => {
        clearTimeout(timer);
        resolve({ code: ev.code, reason: ev.reason });
      },
      { once: true },
    );
  });
}

afterEach(() => {
  while (activeSockets.length > 0) {
    try {
      activeSockets.pop()?.close();
    } catch {
      // ignore
    }
  }
  while (activeRelays.length > 0) {
    try {
      activeRelays.pop()?.stop();
    } catch {
      // ignore
    }
  }
});

describe("AnnaRelayServer", () => {
  test("health endpoint, status page, and RELAY_SECRET auth", async () => {
    const relay = trackRelay(new AnnaRelayServer({ host: "127.0.0.1", port: 0, relaySecret: "top-secret" }));
    const info = relay.start();

    const healthRes = await fetch(`${info.httpUrl}/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean; service: string; hostsOnline: number };
    expect(health.ok).toBe(true);
    expect(health.service).toBe("anna-relay");
    expect(health.hostsOnline).toBe(0);

    const statusRes = await fetch(`${info.httpUrl}/`);
    expect(statusRes.status).toBe(200);
    const html = await statusRes.text();
    expect(html).toContain("ANNA Relay Gateway");

    // Host without secret must be rejected (401)
    const badHostRes = await fetch(`${info.httpUrl}/host?hostId=h1&hostSecret=s1`);
    expect(badHostRes.status).toBe(401);
  });

  test("host registration, transparent JSON-RPC forwarding, broadcast, and disconnect cleanup", async () => {
    const relay = trackRelay(new AnnaRelayServer({ host: "127.0.0.1", port: 0, relaySecret: "relay-key" }));
    const info = relay.start();

    const hostWs = await openWs(
      `${info.wsUrl}/host?hostId=host_win&hostName=WORKSTATION-PC&hostSecret=sec123&secret=relay-key`,
    );
    const regMsg = JSON.parse(await nextMessage(hostWs)) as { type: string; hostId: string; hostName: string };
    expect(regMsg.type).toBe("host.registered");
    expect(regMsg.hostId).toBe("host_win");
    expect(regMsg.hostName).toBe("WORKSTATION-PC");

    // Connect a client targeting host_win
    const hostOpenPromise = nextMessage(hostWs);
    const clientWs = await openWs(
      `${info.wsUrl}/client?hostId=host_win&deviceToken=tok_abc&clientType=mobile&deviceName=Pixel`,
    );
    const openEvent = JSON.parse(await hostOpenPromise) as {
      type: string;
      sessionId: string;
      deviceToken: string;
      deviceName: string;
    };
    expect(openEvent.type).toBe("client.open");
    expect(openEvent.deviceToken).toBe("tok_abc");
    expect(openEvent.deviceName).toBe("Pixel");

    // Client sends RPC before host accepts -> queued and flushed once host accepts
    const rpcReq = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "system.status", params: {} });
    const hostRpcPromise = nextMessage(hostWs);
    clientWs.send(rpcReq);
    hostWs.send(JSON.stringify({ type: "client.accepted", sessionId: openEvent.sessionId }));

    const forwarded = JSON.parse(await hostRpcPromise) as { type: string; sessionId: string; payload: string };
    expect(forwarded.type).toBe("client.rpc");
    expect(forwarded.sessionId).toBe(openEvent.sessionId);
    expect(forwarded.payload).toBe(rpcReq);

    // Host replies with JSON-RPC response
    const clientReplyPromise = nextMessage(clientWs);
    const rpcRes = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } });
    hostWs.send(JSON.stringify({ type: "host.rpc", sessionId: openEvent.sessionId, payload: rpcRes }));
    expect(await clientReplyPromise).toBe(rpcRes);

    // Host broadcasts event to accepted clients
    const broadcastPromise = nextMessage(clientWs);
    const eventPayload = JSON.stringify({ jsonrpc: "2.0", method: "anna.event", params: { type: "ping" } });
    hostWs.send(JSON.stringify({ type: "host.broadcast", payload: eventPayload }));
    expect(await broadcastPromise).toBe(eventPayload);

    // Health reflects 1 host & 1 client
    const health = (await (await fetch(`${info.httpUrl}/health`)).json()) as {
      hostsOnline: number;
      clientsOnline: number;
    };
    expect(health.hostsOnline).toBe(1);
    expect(health.clientsOnline).toBe(1);

    // Host disconnect closes client cleanly and removes host
    const closePromise = waitClose(clientWs);
    hostWs.close();
    const closed = await closePromise;
    expect(closed.code).toBe(4410);

    await Bun.sleep(30);
    const healthAfter = (await (await fetch(`${info.httpUrl}/health`)).json()) as {
      hostsOnline: number;
      clientsOnline: number;
    };
    expect(healthAfter.hostsOnline).toBe(0);
    expect(healthAfter.clientsOnline).toBe(0);
  });

  test("HTTP /pair proxies pairing exchange to online host", async () => {
    const relay = trackRelay(new AnnaRelayServer({ host: "127.0.0.1", port: 0 }));
    const info = relay.start();

    const hostWs = await openWs(`${info.wsUrl}/host?hostId=host_mac&hostName=MacBook%20Pro&hostSecret=mac_sec`);
    await nextMessage(hostWs); // host.registered

    hostWs.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data)) as { type: string; reqId?: string; body?: { pairingCode: string } };
      if (msg.type === "host.http_pair" && msg.reqId) {
        hostWs.send(
          JSON.stringify({
            type: "host.http_pair_result",
            reqId: msg.reqId,
            ok: msg.body?.pairingCode === "123456",
            data: { deviceToken: "anna_dev_xyz", hostId: "host_mac", hostName: "MacBook Pro" },
            error: "Invalid pairing code",
            status: 401,
          }),
        );
      }
    });

    const okRes = await fetch(`${info.httpUrl}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hostId: "host_mac", pairingCode: "123456", deviceName: "Android" }),
    });
    expect(okRes.status).toBe(200);
    const okData = (await okRes.json()) as { deviceToken: string; hostName: string };
    expect(okData.deviceToken).toBe("anna_dev_xyz");
    expect(okData.hostName).toBe("MacBook Pro");

    const badRes = await fetch(`${info.httpUrl}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hostId: "host_mac", pairingCode: "999999" }),
    });
    expect(badRes.status).toBe(401);
  });
});
