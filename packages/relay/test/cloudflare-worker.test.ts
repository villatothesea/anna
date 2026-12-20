import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type {
  CFWebSocket,
  DurableObjectId,
  DurableObjectNamespace,
  DurableObjectState,
  DurableObjectStub,
  RelayWorkerEnv,
  SqlStorage,
  SqlStorageCursor,
} from "../src/cloudflare/cf-types.ts";
import worker, { PairingRegistry, RelayRoom } from "../src/cloudflare/worker.ts";

class MockSqlStorage implements SqlStorage {
  private readonly db = new Database(":memory:");

  exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]): SqlStorageCursor<T> {
    const trimmed = query.trim();
    if (trimmed.toUpperCase().startsWith("SELECT")) {
      const rows = this.db.query(query).all(...(bindings as never[])) as T[];
      return {
        toArray: () => rows,
        one: () => rows[0]!,
        rowsRead: rows.length,
        rowsWritten: 0,
        [Symbol.iterator]: () => rows[Symbol.iterator](),
      };
    }
    this.db.run(query, ...(bindings as never[]));
    return {
      toArray: () => [],
      one: () => ({}) as T,
      rowsRead: 0,
      rowsWritten: 1,
      [Symbol.iterator]: () => [][Symbol.iterator](),
    };
  }
}

class MockCFWebSocket implements CFWebSocket {
  public readyState = 1;
  public readonly sent: string[] = [];
  public closed: { code?: number; reason?: string } | null = null;
  private attachment: unknown = null;
  public peer?: MockCFWebSocket;
  public onPeerMessage?: (msg: string) => void;

  send(message: string | ArrayBuffer | ArrayBufferView): void {
    const text =
      typeof message === "string"
        ? message
        : new TextDecoder().decode(
            message instanceof ArrayBuffer
              ? new Uint8Array(message)
              : new Uint8Array(message.buffer, message.byteOffset, message.byteLength),
          );
    this.sent.push(text);
    this.peer?.onPeerMessage?.(text);
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.closed = { code, reason };
  }

  accept(): void {
    // no-op
  }

  serializeAttachment(value: unknown): void {
    this.attachment = structuredClone(value);
  }

  deserializeAttachment(): unknown {
    return this.attachment;
  }
}

function createMockDoState(name: string): {
  state: DurableObjectState;
  sockets: Array<{ ws: MockCFWebSocket; tags: string[] }>;
} {
  const sql = new MockSqlStorage();
  const sockets: Array<{ ws: MockCFWebSocket; tags: string[] }> = [];
  const state: DurableObjectState = {
    id: { toString: () => name, name },
    storage: {
      sql,
      get: async () => undefined,
      put: async () => undefined,
      delete: async () => false,
    },
    acceptWebSocket(ws: CFWebSocket, tags: string[] = []): void {
      sockets.push({ ws: ws as MockCFWebSocket, tags });
    },
    getWebSockets(tag?: string): CFWebSocket[] {
      return sockets
        .filter((s) => s.ws.readyState === 1 && (!tag || s.tags.includes(tag)))
        .map((s) => s.ws);
    },
    setWebSocketAutoResponse(): void {
      // no-op in mock
    },
    waitUntil(p: Promise<unknown>): void {
      void p;
    },
  };
  return { state, sockets };
}

function createMockWorkerEnv(relaySecret?: string): {
  env: RelayWorkerEnv;
  rooms: Map<string, { instance: RelayRoom; sockets: Array<{ ws: MockCFWebSocket; tags: string[] }> }>;
} {
  const rooms = new Map<
    string,
    { instance: RelayRoom; sockets: Array<{ ws: MockCFWebSocket; tags: string[] }> }
  >();
  let registryInstance: PairingRegistry | null = null;

  const makeNamespace = (kind: "room" | "registry"): DurableObjectNamespace => ({
    idFromName(name: string): DurableObjectId {
      return { toString: () => name, name };
    },
    get(id: DurableObjectId): DurableObjectStub {
      const name = id.name ?? id.toString();
      return {
        fetch: (input: Request | string, init?: RequestInit) => {
          const req = typeof input === "string" ? new Request(input, init) : input;
          if (kind === "registry") {
            if (!registryInstance) {
              const { state } = createMockDoState("global");
              registryInstance = new PairingRegistry(state, env);
            }
            return registryInstance.fetch(req);
          }
          let rec = rooms.get(name);
          if (!rec) {
            const { state, sockets } = createMockDoState(name);
            rec = { instance: new RelayRoom(state, env), sockets };
            rooms.set(name, rec);
          }
          return rec.instance.fetch(req);
        },
      };
    },
  });

  const env: RelayWorkerEnv = {
    RELAY_ROOM: makeNamespace("room"),
    PAIRING_REGISTRY: makeNamespace("registry"),
    RELAY_SECRET: relaySecret,
  };

  return { env, rooms };
}

describe("Cloudflare Workers + Durable Objects Relay", () => {
  test("health, status page, RELAY_SECRET auth, and SQLite PairingRegistry lifecycle", async () => {
    const { env } = createMockWorkerEnv("cf-secret-123");

    const healthRes = await worker.fetch(new Request("https://relay.example.com/health"), env);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean; runtime: string; hibernation: boolean };
    expect(health.ok).toBe(true);
    expect(health.runtime).toBe("cloudflare-workers");
    expect(health.hibernation).toBe(true);

    const htmlRes = await worker.fetch(new Request("https://relay.example.com/"), env);
    expect(htmlRes.status).toBe(200);
    expect(await htmlRes.text()).toContain("Cloudflare Workers + Durable Objects");

    // Unauthorized host rejected with 401
    const unauthRes = await worker.fetch(
      new Request("https://relay.example.com/host?hostId=h1&hostSecret=s1", {
        headers: { Upgrade: "websocket" },
      }),
      env,
    );
    expect(unauthRes.status).toBe(401);

    // PairingRegistry direct SQLite register -> resolve -> revoke
    const regStub = env.PAIRING_REGISTRY.get(env.PAIRING_REGISTRY.idFromName("global"));
    const regRes = await regStub.fetch("https://pairing-registry/internal/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: "654321",
        hostId: "host_cf1",
        hostName: "CF-Host",
        hostPubKey: "pubkey_abc",
        expiresAt: Date.now() + 60_000,
      }),
    });
    expect(regRes.status).toBe(200);

    // Public GET /api/pair/offer/:code returns host metadata
    const offerRes = await worker.fetch(
      new Request("https://relay.example.com/api/pair/offer/654321"),
      env,
    );
    expect(offerRes.status).toBe(200);
    const offer = (await offerRes.json()) as {
      relayUrl: string;
      hostId: string;
      hostName: string;
      hostPubKey: string;
    };
    expect(offer.relayUrl).toBe("https://relay.example.com");
    expect(offer.hostId).toBe("host_cf1");
    expect(offer.hostPubKey).toBe("pubkey_abc");

    // Revoke removes code
    await regStub.fetch("https://pairing-registry/internal/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "654321" }),
    });
    const missingRes = await worker.fetch(
      new Request("https://relay.example.com/api/pair/offer/654321"),
      env,
    );
    expect(missingRes.status).toBe(404);
  });

  test("RelayRoom Hibernation API blind forwarding & code-only POST /api/pair/exchange", async () => {
    // Provide mock WebSocketPair global for Cloudflare DO runtime simulation
    const origPair = (globalThis as Record<string, unknown>).WebSocketPair;
    (globalThis as Record<string, unknown>).WebSocketPair = class {
      0: MockCFWebSocket;
      1: MockCFWebSocket;
      constructor() {
        const a = new MockCFWebSocket();
        const b = new MockCFWebSocket();
        a.peer = b;
        b.peer = a;
        this[0] = a;
        this[1] = b;
      }
    };

    try {
      const { env, rooms } = createMockWorkerEnv();

      // Directly invoke RelayRoom with a host upgrade (Response status 101 isn't constructible in Bun,
      // so verify host registration + pairing flow via RelayRoom webSocketMessage directly).
      const roomStub = env.RELAY_ROOM.get(env.RELAY_ROOM.idFromName("host_do"));
      const statusBefore = await (await roomStub.fetch("https://relay-room/internal/status")).json();
      expect((statusBefore as { online: boolean }).online).toBe(false);

      const rec = rooms.get("host_do")!;
      const hostServerWs = new MockCFWebSocket();
      hostServerWs.serializeAttachment({
        role: "host",
        hostId: "host_do",
        hostName: "DO-PC",
        hostSecret: "sec_do",
        hostPubKey: "pub_do",
        connectedAt: Date.now(),
      });
      rec.sockets.push({ ws: hostServerWs, tags: ["host", "host:host_do"] });

      // Host registers 6-digit pairing code via WS
      await rec.instance.webSocketMessage(
        hostServerWs,
        JSON.stringify({
          type: "host.register_pairing",
          pairingCode: "889900",
          hostId: "host_do",
          hostName: "DO-PC",
          hostPubKey: "pub_do",
          expiresAt: Date.now() + 300_000,
        }),
      );

      // Mobile calls POST /api/pair/exchange with ONLY pairingCode (no hostId!)
      const exchangePromise = worker.fetch(
        new Request("https://relay.example.com/api/pair/exchange", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            pairingCode: "889900",
            deviceName: "Pixel 9",
            deviceType: "mobile",
          }),
        }),
        env,
      );

      // Wait a tick for RelayRoom to send host.http_pair to hostServerWs
      await Bun.sleep(15);
      const pairReqRaw = hostServerWs.sent.find((m) => m.includes("host.http_pair"));
      expect(pairReqRaw).toBeTruthy();
      const pairReq = JSON.parse(pairReqRaw!) as { reqId: string; body: { pairingCode: string } };
      expect(pairReq.body.pairingCode).toBe("889900");

      // Host replies with host.http_pair_result
      await rec.instance.webSocketMessage(
        hostServerWs,
        JSON.stringify({
          type: "host.http_pair_result",
          reqId: pairReq.reqId,
          ok: true,
          data: {
            hostId: "host_do",
            hostName: "DO-PC",
            hostPubKey: "pub_do",
            deviceToken: "anna_dev_cf_tok",
          },
        }),
      );

      const exchangeRes = await exchangePromise;
      expect(exchangeRes.status).toBe(200);
      const exchangeData = (await exchangeRes.json()) as { deviceToken: string; hostId: string };
      expect(exchangeData.deviceToken).toBe("anna_dev_cf_tok");
      expect(exchangeData.hostId).toBe("host_do");

      // Immediately after exchange, the short code is revoked from PairingRegistry
      const afterOffer = await worker.fetch(
        new Request("https://relay.example.com/api/pair/offer/889900"),
        env,
      );
      expect(afterOffer.status).toBe(404);
    } finally {
      if (origPair === undefined) {
        delete (globalThis as Record<string, unknown>).WebSocketPair;
      } else {
        (globalThis as Record<string, unknown>).WebSocketPair = origPair;
      }
    }
  });
});
