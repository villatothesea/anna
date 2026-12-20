import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPairingUri, parsePairingUri } from "@anna/shared";
import { EventJournal } from "../src/db/event-journal.ts";
import { AnnaSqlite } from "../src/db/sqlite.ts";
import { RelayBridge } from "../src/remote/relay-bridge.ts";
import { RemoteService } from "../src/remote/remote-service.ts";
import { RemoteConfigStore } from "../src/remote/remote-store.ts";
import { RpcRouter, type RpcHandlerTable } from "../src/server/rpc-router.ts";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures on Windows
    }
  }
});

describe("Remote pairing clientId deduplication & RelayBridge health", () => {
  test("re-pairing with the same clientId updates the device in-place, revokes old token, and kicks old session", () => {
    const dir = createTempDir("anna-clientid-");
    const db = new AnnaSqlite(join(dir, "anna.db"));
    const journal = new EventJournal(db);
    const store = new RemoteConfigStore(join(dir, "remote.json"), 48219);
    const kickedDeviceIds: string[] = [];

    const remoteService = new RemoteService({
      store,
      journal,
      getPort: () => 48219,
      onDeviceRevoked: (deviceId) => {
        kickedDeviceIds.push(deviceId);
      },
    });

    const p1 = remoteService.createPairing();
    const res1 = remoteService.exchangePairing({
      pairingCode: p1.pairingCode,
      deviceName: "Pixel 9",
      deviceType: "mobile",
      clientId: "devid_mobile_001",
    });

    expect(res1.device.clientId).toBe("devid_mobile_001");
    expect(remoteService.listDevices(true)).toHaveLength(1);
    expect(remoteService.verifyDeviceToken(res1.deviceToken)?.id).toBe(res1.device.id);
    expect(kickedDeviceIds).toEqual([]);

    // Re-pair with same clientId (even with updated name) -> in-place update, no duplicate entry
    const p2 = remoteService.createPairing();
    const res2 = remoteService.exchangePairing({
      pairingCode: p2.pairingCode,
      deviceName: "Pixel 9 Pro",
      deviceType: "mobile",
      clientId: "devid_mobile_001",
    });

    expect(res2.device.id).toBe(res1.device.id);
    expect(res2.device.name).toBe("Pixel 9 Pro");
    expect(res2.device.clientId).toBe("devid_mobile_001");
    expect(res2.deviceToken).not.toBe(res1.deviceToken);
    expect(remoteService.listDevices(true)).toHaveLength(1);
    expect(remoteService.verifyDeviceToken(res1.deviceToken)).toBeNull();
    expect(remoteService.verifyDeviceToken(res2.deviceToken)?.id).toBe(res1.device.id);
    expect(kickedDeviceIds).toEqual([res1.device.id]);

    // Revoke device, then re-pair with same clientId -> reactivates in-place (revokedAt = null)
    remoteService.revokeDevice(res1.device.id);
    expect(remoteService.listDevices()).toHaveLength(0);
    expect(remoteService.listDevices(true)).toHaveLength(1);

    const p3 = remoteService.createPairing();
    const res3 = remoteService.exchangePairing({
      pairingCode: p3.pairingCode,
      deviceName: "Pixel 9 Pro",
      deviceType: "mobile",
      clientId: "devid_mobile_001",
    });

    expect(res3.device.id).toBe(res1.device.id);
    expect(res3.device.revokedAt).toBeNull();
    expect(remoteService.listDevices()).toHaveLength(1);
    expect(remoteService.listDevices(true)).toHaveLength(1);
    expect(remoteService.verifyDeviceToken(res3.deviceToken)?.id).toBe(res1.device.id);

    // Legacy client without clientId still creates a distinct device entry
    const p4 = remoteService.createPairing();
    const res4 = remoteService.exchangePairing({
      pairingCode: p4.pairingCode,
      deviceName: "Legacy Phone",
      deviceType: "mobile",
    });
    expect(res4.device.id).not.toBe(res1.device.id);
    expect(res4.device.clientId).toBeUndefined();
    expect(remoteService.listDevices()).toHaveLength(2);

    db.close();
  });

  test("RelayBridge forwards clientId on host.http_pair and reconnects on stale heartbeat pong timeout", async () => {
    const dir = createTempDir("anna-relay-health-");
    const db = new AnnaSqlite(join(dir, "anna.db"));
    const journal = new EventJournal(db);
    const store = new RemoteConfigStore(join(dir, "remote.json"), 48219);
    const remoteService = new RemoteService({
      store,
      journal,
      getPort: () => 48219,
    });
    remoteService.updateConfig({
      relayEnabled: true,
      relayUrl: "https://relay.example.test",
    });

    const rpcRouter = new RpcRouter({} as RpcHandlerTable);

    const OriginalWebSocket = globalThis.WebSocket;
    let connectCount = 0;
    const sentFrames: Array<Record<string, unknown>> = [];
    const createdSockets: Array<{
      readyState: number;
      closed: boolean;
      onopen?: () => void;
      onmessage?: (ev: { data: string }) => void;
      onerror?: () => void;
      onclose?: (ev: { code: number; reason: string }) => void;
      send: (raw: string) => void;
      close: (code?: number, reason?: string) => void;
    }> = [];

    class FakeRelaySocket {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      readyState = FakeRelaySocket.OPEN;
      closed = false;
      onopen?: () => void;
      onmessage?: (ev: { data: string }) => void;
      onerror?: () => void;
      onclose?: (ev: { code: number; reason: string }) => void;

      constructor(_url: string) {
        connectCount += 1;
        createdSockets.push(this);
        queueMicrotask(() => {
          this.onopen?.();
          this.onmessage?.({ data: JSON.stringify({ type: "host.registered" }) });
        });
      }

      send(raw: string): void {
        try {
          sentFrames.push(JSON.parse(raw) as Record<string, unknown>);
        } catch {
          // ignore
        }
      }

      close(code = 1000, reason = ""): void {
        if (this.closed) return;
        this.closed = true;
        this.readyState = FakeRelaySocket.CLOSED;
        this.onclose?.({ code, reason });
      }
    }

    (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket =
      FakeRelaySocket as unknown as typeof WebSocket;

    const bridge = new RelayBridge({
      remoteService,
      rpcRouter,
      journal,
      reconnectBaseMs: 30,
      reconnectMaxMs: 60,
      connectTimeoutMs: 500,
      pingIntervalMs: 25,
      pongTimeoutMs: 55,
    });

    try {
      // Seed an active pairing offer before start so BUG-9 demand check wakes RelayBridge
      const offer1 = remoteService.createPairing();
      bridge.start();
      await Bun.sleep(20);
      expect(connectCount).toBe(1);
      expect(bridge.getState().status).toBe("connected");

      // Simulate host.http_pair twice with the same clientId -> only 1 paired device stored
      createdSockets[0]!.onmessage?.({
        data: JSON.stringify({
          type: "host.http_pair",
          reqId: "req-1",
          body: {
            pairingCode: offer1.pairingCode,
            deviceName: "Phone A",
            deviceType: "mobile",
            clientId: "devid_relay_1",
          },
        }),
      });
      await Bun.sleep(10);

      const offer2 = remoteService.createPairing();
      createdSockets[0]!.onmessage?.({
        data: JSON.stringify({
          type: "host.http_pair",
          reqId: "req-2",
          body: {
            pairingCode: offer2.pairingCode,
            deviceName: "Phone A",
            deviceType: "mobile",
            clientId: "devid_relay_1",
          },
        }),
      });
      await Bun.sleep(10);

      expect(remoteService.listDevices(true)).toHaveLength(1);
      expect(remoteService.listDevices()[0]?.clientId).toBe("devid_relay_1");

      // Stop replying with pong -> RelayBridge must detect stale socket and reconnect automatically
      await Bun.sleep(140);
      expect(createdSockets[0]!.closed).toBe(true);
      expect(connectCount).toBeGreaterThanOrEqual(2);
      expect(sentFrames.some((f) => f.type === "ping")).toBe(true);
    } finally {
      bridge.stop();
      (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket = OriginalWebSocket;
      db.close();
    }
  });

  test("tracks live device online status and transport (lan vs relay) and broadcasts remote.devicesUpdated", () => {
    const dir = createTempDir("anna-presence-");
    const db = new AnnaSqlite(join(dir, "anna.db"));
    const journal = new EventJournal(db);
    const store = new RemoteConfigStore(join(dir, "remote.json"), 48219);

    const presenceMap = new Map<string, { online: boolean; transport: "lan" | "relay" | null }>();
    const broadcasted: Array<Array<{ id: string; online?: boolean; transport?: "lan" | "relay" | null }>> = [];
    const unsubscribe = journal.subscribe((ev) => {
      if (ev.type === "remote.devicesUpdated") {
        const devices = (ev.payload as { devices?: Array<{ id: string; online?: boolean; transport?: "lan" | "relay" | null }> }).devices;
        if (devices) broadcasted.push(devices);
      }
    });

    const remoteService = new RemoteService({
      store,
      journal,
      getPort: () => 48219,
      getDevicePresence: (deviceId) => presenceMap.get(deviceId) ?? { online: false, transport: null },
    });

    const offer = remoteService.createPairing();
    const paired = remoteService.exchangePairing({
      pairingCode: offer.pairingCode,
      deviceName: "iPhone 16",
      deviceType: "mobile",
      clientId: "devid_ios_99",
    });

    // Initially offline
    expect(remoteService.listDevices()[0]?.online).toBe(false);
    expect(remoteService.listDevices()[0]?.transport).toBeNull();

    // Connects via LAN
    presenceMap.set(paired.device.id, { online: true, transport: "lan" });
    remoteService.notifyDevicePresenceChanged();
    expect(remoteService.listDevices()[0]?.online).toBe(true);
    expect(remoteService.listDevices()[0]?.transport).toBe("lan");
    expect(broadcasted.at(-1)?.[0]).toMatchObject({
      id: paired.device.id,
      online: true,
      transport: "lan",
    });

    // Switches to Relay
    presenceMap.set(paired.device.id, { online: true, transport: "relay" });
    remoteService.notifyDevicePresenceChanged();
    expect(remoteService.listDevices()[0]?.online).toBe(true);
    expect(remoteService.listDevices()[0]?.transport).toBe("relay");
    expect(broadcasted.at(-1)?.[0]).toMatchObject({
      id: paired.device.id,
      online: true,
      transport: "relay",
    });

    // Disconnects
    presenceMap.delete(paired.device.id);
    remoteService.notifyDevicePresenceChanged();
    expect(remoteService.listDevices()[0]?.online).toBe(false);
    expect(remoteService.listDevices()[0]?.transport).toBeNull();
    expect(broadcasted.at(-1)?.[0]).toMatchObject({
      id: paired.device.id,
      online: false,
      transport: null,
    });

    unsubscribe();
    db.close();
  });

  test("multi-relay config: legacy single relayUrl migration, priority ordering, manual pin, QR encoding, and 3-retry failover", async () => {
    const dir = createTempDir("anna-multirelay-");
    const db = new AnnaSqlite(join(dir, "anna.db"));
    const journal = new EventJournal(db);

    // 1. Legacy single relayUrl config file migrates seamlessly into relayUrls[]
    const cfgPath = join(dir, "remote.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({
        version: 1,
        hostId: "host_legacy_1",
        hostName: "LegacyPC",
        hostSecret: "sec_legacy",
        lanEnabled: true,
        lanPort: 48219,
        relayEnabled: true,
        relayUrl: "https://relay-a.example.test/",
        relaySecret: "",
        pairedDevices: [],
        peers: [],
      }),
      "utf8",
    );

    const store = new RemoteConfigStore(cfgPath, 48219);
    const remoteService = new RemoteService({
      store,
      journal,
      getPort: () => 48219,
    });
    expect(remoteService.getConfig().relayUrls).toEqual(["https://relay-a.example.test"]);
    expect(remoteService.getConfig().relayUrl).toBe("https://relay-a.example.test");
    expect(remoteService.getConfig().preferredRelayUrl).toBeNull();

    // 2. Update with prioritized multi-relay list -> QR encodes relayUrls
    remoteService.updateConfig({
      relayUrls: [
        "https://relay-1.example.test/",
        "https://relay-2.example.test",
        "https://relay-1.example.test",
      ],
      preferredRelayUrl: null,
    });
    const cfg = remoteService.getConfig();
    expect(cfg.relayUrls).toEqual(["https://relay-1.example.test", "https://relay-2.example.test"]);
    expect(cfg.relayUrl).toBe("https://relay-1.example.test");

    const pairing = remoteService.createPairing();
    expect(pairing.relayUrls).toEqual([
      "https://relay-1.example.test",
      "https://relay-2.example.test",
    ]);
    const parsedQr = parsePairingUri(pairing.qrPayload!);
    expect(parsedQr?.relayUrl).toBe("https://relay-1.example.test");
    expect(parsedQr?.relayUrls).toEqual([
      "https://relay-1.example.test",
      "https://relay-2.example.test",
    ]);

    const manualUri = buildPairingUri({
      relayUrls: ["https://r1.test", "https://r2.test"],
      pairingCode: "123456",
      hostId: "host_1",
      hostName: "PC",
      hostPubKey: "pub_1",
      expiresAt: Date.now() + 60_000,
    });
    expect(parsePairingUri(manualUri)?.relayUrls).toEqual(["https://r1.test", "https://r2.test"]);

    // 3. RelayBridge failover: fails 3 times on relay-1, then switches to relay-2 and connects
    const rpcRouter = new RpcRouter({} as RpcHandlerTable);
    const OriginalWebSocket = globalThis.WebSocket;
    const attemptedHosts: string[] = [];

    class FailoverMockSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      readyState = FailoverMockSocket.OPEN;
      onopen?: () => void;
      onmessage?: (ev: { data: string }) => void;
      onerror?: () => void;
      onclose?: (ev: { code: number; reason: string }) => void;

      constructor(url: string) {
        const host = new URL(url).host;
        attemptedHosts.push(host);
        queueMicrotask(() => {
          if (host === "relay-1.example.test") {
            this.readyState = FailoverMockSocket.CLOSED;
            this.onclose?.({ code: 1006, reason: "unreachable" });
          } else {
            this.onopen?.();
            this.onmessage?.({ data: JSON.stringify({ type: "host.registered" }) });
          }
        });
      }

      send(_raw: string): void {}
      close(_code?: number, _reason?: string): void {
        this.readyState = FailoverMockSocket.CLOSED;
      }
    }

    (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket =
      FailoverMockSocket as unknown as typeof WebSocket;

    const bridge = new RelayBridge({
      remoteService,
      rpcRouter,
      journal,
      reconnectBaseMs: 10,
      reconnectMaxMs: 20,
      maxFailuresPerRelay: 3,
    });

    try {
      bridge.start();
      const deadline = Date.now() + 2000;
      while (bridge.getState().status !== "connected" && Date.now() < deadline) {
        await Bun.sleep(15);
      }
      expect(bridge.getState().status).toBe("connected");
      expect(bridge.getState().activeRelayUrl).toBe("https://relay-2.example.test");
      expect(attemptedHosts).toEqual([
        "relay-1.example.test",
        "relay-1.example.test",
        "relay-1.example.test",
        "relay-2.example.test",
      ]);

      // 4. Manual preferredRelayUrl pins to relay-1 and does NOT fail over to relay-2
      attemptedHosts.length = 0;
      remoteService.updateConfig({ preferredRelayUrl: "https://relay-1.example.test" });
      bridge.syncWithConfig();
      await Bun.sleep(120);
      expect(attemptedHosts.length).toBeGreaterThanOrEqual(3);
      expect(attemptedHosts.every((h) => h === "relay-1.example.test")).toBe(true);
      expect(bridge.getState().activeRelayUrl).toBeNull();
    } finally {
      bridge.stop();
      (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket = OriginalWebSocket;
      db.close();
    }
  });
});
