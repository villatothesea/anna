import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  decryptE2eePayload,
  deriveE2eeSessionKey,
  E2EE_ALGORITHM,
  encryptE2eePayload,
  generateE2eeKeyPair,
  generateE2eeSalt,
  isE2eeEnvelope,
  isE2eeServerHello,
  parsePairingUri,
} from "@anna/shared";
import { AnnaRelayServer } from "../../relay/src/relay-server.ts";
import { AnnaDaemon } from "../src/daemon.ts";
import { ContractFixtureCliDriver } from "../src/harness/driver-factory.ts";
import { createTempDir, TestWsClient } from "./helpers.ts";

const cleanups: Array<() => Promise<void> | void> = [];

function registerCleanup(fn: () => Promise<void> | void): void {
  cleanups.push(fn);
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    try {
      await fn();
    } catch {
      // ignore
    }
  }
});

function createDaemonInstance(options?: {
  annaHome?: string;
  mobileDistDir?: string | null;
  remotePairingTtlMs?: number;
  remoteNow?: () => number;
  resolveRequestIp?: (req: Request) => string | null;
}): { daemon: AnnaDaemon; tempRoot: string; annaHome: string; httpUrl: string; wsUrl: string; token: string } {
  const tempRoot = options?.annaHome ? join(options.annaHome, "..") : createTempDir("anna-remote-");
  const annaHome = options?.annaHome ?? join(tempRoot, ".anna");
  const daemon = new AnnaDaemon({
    annaHome,
    host: "127.0.0.1",
    port: 0,
    writeDiscoveryFile: false,
    startBackgroundTimers: false,
    mobileDistDir: options?.mobileDistDir,
    remotePairingTtlMs: options?.remotePairingTtlMs,
    remoteNow: options?.remoteNow,
    resolveRequestIp: options?.resolveRequestIp
      ? (req) => options.resolveRequestIp!(req)
      : undefined,
  });

  for (const cli of ["claude", "codex", "opencode", "antigravity"] as const) {
    daemon.driverFactory.setDriverOverride(cli, new ContractFixtureCliDriver(cli));
  }

  const info = daemon.start();
  registerCleanup(async () => {
    await daemon.stop();
    if (!options?.annaHome) {
      for (let i = 0; i < 5; i++) {
        try {
          rmSync(tempRoot, { recursive: true, force: true });
          break;
        } catch {
          await Bun.sleep(40);
        }
      }
    }
  });

  return {
    daemon,
    tempRoot,
    annaHome,
    httpUrl: info.httpUrl,
    wsUrl: info.wsUrl,
    token: info.token,
  };
}

function openRawWs(url: string, headers?: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, headers ? ({ headers } as unknown as string[]) : undefined);
    registerCleanup(() => {
      try {
        ws.close();
      } catch {
        // ignore
      }
    });
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error(`WS error connecting to ${url}`));
    ws.onclose = (ev) => reject(new Error(`WS closed (${ev.code}): ${ev.reason}`));
  });
}

function waitWsMessage(ws: WebSocket, predicate?: (raw: string) => boolean, timeoutMs = 5000): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.removeEventListener("message", onMsg);
      reject(new Error("Timed out waiting for WS message"));
    }, timeoutMs);
    const onMsg = (ev: MessageEvent) => {
      const raw = typeof ev.data === "string" ? ev.data : Buffer.from(ev.data as ArrayBuffer).toString("utf8");
      if (!predicate || predicate(raw)) {
        clearTimeout(timer);
        ws.removeEventListener("message", onMsg);
        resolve(raw);
      }
    };
    ws.addEventListener("message", onMsg);
  });
}

function waitWsClose(ws: WebSocket, timeoutMs = 5000): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    if (ws.readyState === WebSocket.CLOSED) {
      resolve({ code: 1000, reason: "" });
      return;
    }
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

async function waitForCondition(check: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await Bun.sleep(25);
  }
  throw new Error("Condition timed out");
}

describe("T53 Remote Relay, Pairing, Auth & Cross-Machine Peers", () => {
  test("pairing code lifecycle: issue, one-time exchange, expiry, list & revoke, config persistence", async () => {
    let fakeNow = 1_700_000_000_000;
    const env = createDaemonInstance({
      remotePairingTtlMs: 5 * 60 * 1000,
      remoteNow: () => fakeNow,
    });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    registerCleanup(() => client.close());

    // 1. Update hostName & persist
    const updated = await client.call("remote.updateConfig", {
      hostName: "WORKSTATION-PC",
      relayUrl: "https://relay.example.com",
    });
    expect(updated.config.hostName).toBe("WORKSTATION-PC");
    expect(updated.config.relayUrl).toBe("https://relay.example.com");
    const hostId = updated.config.hostId;

    // 2. Create pairing code & verify dual-path payload (LAN + Relay when relayUrl is configured)
    const { pairing } = await client.call("remote.createPairing", {});
    expect(pairing.pairingCode).toMatch(/^\d{6}$/);
    expect(pairing.hostId).toBe(hostId);
    expect(pairing.hostName).toBe("WORKSTATION-PC");
    expect(pairing.hostPubKey).toBeTruthy();
    expect(pairing.relayUrl).toBe("https://relay.example.com");
    expect(pairing.qrPayload).toBeTruthy();
    const parsedQr = parsePairingUri(pairing.qrPayload!);
    expect(parsedQr).not.toBeNull();
    expect(parsedQr?.relayUrl).toBe("https://relay.example.com");
    expect(parsedQr?.pairingCode).toBe(pairing.pairingCode);
    expect(parsedQr?.hostId).toBe(hostId);
    expect(parsedQr?.hostPubKey).toBe(pairing.hostPubKey);
    expect(pairing.expiresAt).toBe(fakeNow + 5 * 60 * 1000);

    // 2b. Clearing relayUrl still allows LAN-only pairing code & QR generation + HTTP /api/remote/pair exchange
    await client.call("remote.updateConfig", { relayUrl: "" });
    const { pairing: lanOnlyPairing } = await client.call("remote.createPairing", {});
    expect(lanOnlyPairing.pairingCode).toMatch(/^\d{6}$/);
    expect(lanOnlyPairing.relayUrl).toBeNull();
    if (lanOnlyPairing.lanUrls.length > 0) {
      expect(lanOnlyPairing.qrPayload).toBeTruthy();
      const parsedLanQr = parsePairingUri(lanOnlyPairing.qrPayload!);
      expect(parsedLanQr).not.toBeNull();
      expect(parsedLanQr?.relayUrl).toBe("");
      expect(parsedLanQr?.lanUrl).toBe(lanOnlyPairing.lanUrl ?? undefined);
      expect(parsedLanQr?.pairingCode).toBe(lanOnlyPairing.pairingCode);
    }
    const lanPairRes = await fetch(`${env.httpUrl}/api/remote/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pairingCode: lanOnlyPairing.pairingCode,
        deviceName: "LAN Phone",
        deviceType: "mobile",
      }),
    });
    expect(lanPairRes.status).toBe(200);
    const lanPairJson = (await lanPairRes.json()) as {
      deviceToken: string;
      hostId: string;
      device: { id: string };
    };
    expect(lanPairJson.deviceToken.startsWith("anna_dev_")).toBe(true);
    expect(lanPairJson.hostId).toBe(hostId);
    // Verify LAN deviceToken can authenticate over WebSocket without any relay configured
    const lanWsClient = await TestWsClient.connect(env.wsUrl, lanPairJson.deviceToken);
    const lanHello = await lanWsClient.call("system.hello", {});
    expect(lanHello.daemonVersion).toBeTruthy();
    lanWsClient.close();
    // Clean up temporary LAN device & restore relayUrl for subsequent assertions in this test
    await client.call("remote.revokeDevice", { deviceId: lanPairJson.device.id });
    await client.call("remote.updateConfig", { relayUrl: "https://relay.example.com" });

    // 3. Exchange pairing code for long-lived deviceToken
    const exchanged = await client.call("remote.exchangePairing", {
      pairingCode: pairing.pairingCode,
      deviceName: "Pixel Fold",
      deviceType: "mobile",
    });
    expect(exchanged.deviceToken.startsWith("anna_dev_")).toBe(true);
    expect(exchanged.device.name).toBe("Pixel Fold");
    expect(exchanged.device.deviceType).toBe("mobile");
    expect(exchanged.hostName).toBe("WORKSTATION-PC");

    // 4. Reusing the same pairing code must fail (one-time)
    let replayErr: unknown = null;
    try {
      await client.call("remote.exchangePairing", {
        pairingCode: pairing.pairingCode,
        deviceName: "Replay Device",
        deviceType: "mobile",
      });
    } catch (err) {
      replayErr = err;
    }
    expect(replayErr).toBeInstanceOf(Error);

    // 5. Expired pairing code must fail
    const { pairing: expPairing } = await client.call("remote.createPairing", { ttlMs: 10_000 });
    fakeNow += 15_000;
    let expiredErr: unknown = null;
    try {
      await client.call("remote.exchangePairing", {
        pairingCode: expPairing.pairingCode,
        deviceName: "Late Phone",
        deviceType: "mobile",
      });
    } catch (err) {
      expiredErr = err;
    }
    expect(expiredErr).toBeInstanceOf(Error);

    // 6. List & revoke device
    const listed = await client.call("remote.listDevices", {});
    expect(listed.devices).toHaveLength(1);
    expect(listed.devices[0]!.id).toBe(exchanged.device.id);
    expect(env.daemon.remoteService.verifyDeviceToken(exchanged.deviceToken)).not.toBeNull();

    const revoked = await client.call("remote.revokeDevice", { deviceId: exchanged.device.id });
    expect(revoked.revoked).toBe(true);
    expect(revoked.devices).toHaveLength(0);
    expect(env.daemon.remoteService.verifyDeviceToken(exchanged.deviceToken)).toBeNull();

    // 7. Persistence across daemon restart
    client.close();
    await env.daemon.stop();
    const restarted = createDaemonInstance({ annaHome: env.annaHome });
    const persistedCfg = restarted.daemon.remoteService.getConfig();
    expect(persistedCfg.hostId).toBe(hostId);
    expect(persistedCfg.hostName).toBe("WORKSTATION-PC");
    expect(persistedCfg.relayUrl).toBe("https://relay.example.com");
  });

  test("non-localhost auth enforcement blocks missing token and internal authToken, allows valid deviceToken, and kicks on revoke", async () => {
    let simulatedIp = "192.168.1.88";
    const env = createDaemonInstance({
      resolveRequestIp: () => simulatedIp,
    });

    // Non-localhost without token -> 401
    const noTokenRes = await fetch(`${env.httpUrl}/health`);
    expect(noTokenRes.status).toBe(401);

    // Non-localhost with internal daemon authToken -> 401 (must use paired deviceToken!)
    const internalTokenRes = await fetch(`${env.httpUrl}/health`, {
      headers: { Authorization: `Bearer ${env.token}` },
    });
    expect(internalTokenRes.status).toBe(401);

    // Issue pairing code & exchange via public POST /api/remote/pair
    const pairing = env.daemon.remoteService.createPairing();
    const pairRes = await fetch(`${env.httpUrl}/api/remote/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pairingCode: pairing.pairingCode,
        deviceName: "Android Remote",
        deviceType: "mobile",
      }),
    });
    expect(pairRes.status).toBe(200);
    const pairData = (await pairRes.json()) as { deviceToken: string; device: { id: string } };
    expect(pairData.deviceToken.startsWith("anna_dev_")).toBe(true);

    // Non-localhost with valid deviceToken -> 200 on /health
    const okHealth = await fetch(`${env.httpUrl}/health`, {
      headers: { Authorization: `Bearer ${pairData.deviceToken}` },
    });
    expect(okHealth.status).toBe(200);

    // Non-localhost WS with valid deviceToken (even with browser Origin header) -> succeeds & executes RPC
    const remoteWs = await openRawWs(
      `${env.wsUrl}?token=${encodeURIComponent(pairData.deviceToken)}`,
      { Origin: "http://192.168.1.88:48219" },
    );
    const statusPromise = waitWsMessage(remoteWs, (raw) => raw.includes('"id":101'));
    remoteWs.send(JSON.stringify({ jsonrpc: "2.0", id: 101, method: "system.status", params: {} }));
    const statusReply = JSON.parse(await statusPromise) as { result?: { pid: number } };
    expect(statusReply.result?.pid).toBe(process.pid);

    // Revoking the device immediately disconnects its WS and rejects subsequent HTTP requests
    const closePromise = waitWsClose(remoteWs);
    env.daemon.remoteService.revokeDevice(pairData.device.id);
    const closed = await closePromise;
    expect(closed.code).toBe(4401);

    const afterRevokeRes = await fetch(`${env.httpUrl}/health`, {
      headers: { Authorization: `Bearer ${pairData.deviceToken}` },
    });
    expect(afterRevokeRes.status).toBe(401);

    // Localhost IP still works with internal authToken
    simulatedIp = "127.0.0.1";
    const localRes = await fetch(`${env.httpUrl}/health`, {
      headers: { Authorization: `Bearer ${env.token}` },
    });
    expect(localRes.status).toBe(200);
  });

  test("/m static route serves mobile-demo dist with SPA fallback and path traversal guard", async () => {
    const mobileDist = createTempDir("anna-mobile-dist-");
    mkdirSync(join(mobileDist, "assets"), { recursive: true });
    writeFileSync(join(mobileDist, "index.html"), "<html><body>ANNA Mobile Remote</body></html>", "utf8");
    writeFileSync(join(mobileDist, "assets", "app.js"), "console.log('anna-mobile');", "utf8");
    registerCleanup(() => rmSync(mobileDist, { recursive: true, force: true }));

    const env = createDaemonInstance({ mobileDistDir: mobileDist });

    const rootRes = await fetch(`${env.httpUrl}/m`);
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers.get("content-type")).toContain("text/html");
    expect(await rootRes.text()).toContain("ANNA Mobile Remote");

    const jsRes = await fetch(`${env.httpUrl}/m/assets/app.js`);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get("content-type")).toContain("javascript");
    expect(await jsRes.text()).toContain("anna-mobile");

    // SPA fallback
    const spaRes = await fetch(`${env.httpUrl}/m/projects/demo`);
    expect(spaRes.status).toBe(200);
    expect(await spaRes.text()).toContain("ANNA Mobile Remote");

    // Path traversal blocked
    const badRes = await fetch(`${env.httpUrl}/m/..%5Cpackage.json`);
    expect([400, 403, 404]).toContain(badRes.status);
  });

  test("Relay end-to-end forwarding: pairing exchange, JSON-RPC tunnel, event broadcast & kick on revoke", async () => {
    const relay = new AnnaRelayServer({ host: "127.0.0.1", port: 0, relaySecret: "e2e-relay-secret" });
    const relayInfo = relay.start();
    registerCleanup(() => relay.stop());

    const env = createDaemonInstance();
    env.daemon.remoteService.updateConfig({
      hostName: "WORKSTATION-PC",
      relayEnabled: true,
      relayUrl: relayInfo.httpUrl,
      relaySecret: "e2e-relay-secret",
    });

    // BUG-9: Relay stays hibernated until an active pairing offer or paired device exists
    expect(env.daemon.relayBridge.getState().status).toBe("disabled");
    const hostId = env.daemon.remoteService.getConfig().hostId;

    // 1. Creating a pairing offer wakes the hibernated RelayBridge immediately
    const pairing = env.daemon.remoteService.createPairing();
    await waitForCondition(() => env.daemon.relayBridge.getState().status === "connected");
    const pairRes = await fetch(`${relayInfo.httpUrl}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        hostId,
        pairingCode: pairing.pairingCode,
        deviceName: "Fold Phone",
        deviceType: "mobile",
      }),
    });
    expect(pairRes.status).toBe(200);
    const pairData = (await pairRes.json()) as {
      deviceToken: string;
      device: { id: string };
      hostName: string;
    };
    expect(pairData.hostName).toBe("WORKSTATION-PC");

    // 2. Connect remote client WS via Relay with deviceToken
    const remoteWs = await openRawWs(
      `${relayInfo.wsUrl}/client?hostId=${encodeURIComponent(hostId)}&deviceToken=${encodeURIComponent(pairData.deviceToken)}&clientType=mobile&deviceName=Fold`,
    );

    // 3. Call remote.getConfig transparently through Relay
    const cfgReplyPromise = waitWsMessage(remoteWs, (raw) => raw.includes('"id":42'));
    remoteWs.send(JSON.stringify({ jsonrpc: "2.0", id: 42, method: "remote.getConfig", params: {} }));
    const cfgReply = JSON.parse(await cfgReplyPromise) as {
      result?: { config?: { hostName: string; relayStatus: string } };
    };
    expect(cfgReply.result?.config?.hostName).toBe("WORKSTATION-PC");
    expect(cfgReply.result?.config?.relayStatus).toBe("connected");

    // 4. Broadcast journal event from Daemon reaches remote client via Relay
    const eventPromise = waitWsMessage(remoteWs, (raw) => raw.includes("remote.configUpdated"));
    env.daemon.remoteService.updateConfig({ hostName: "ALEX-WORKSTATION" });
    const eventMsg = JSON.parse(await eventPromise) as {
      method: string;
      params: { type: string; payload: { config: { hostName: string } } };
    };
    expect(eventMsg.method).toBe("anna.event");
    expect(eventMsg.params.payload.config.hostName).toBe("ALEX-WORKSTATION");

    // 5. Revoking device kicks client through Relay
    const kickPromise = waitWsClose(remoteWs);
    env.daemon.remoteService.revokeDevice(pairData.device.id);
    const kicked = await kickPromise;
    expect(kicked.code).toBe(4401);
  });

  test("Cross-machine REMOTE peer (Windows <-> Mac via Relay): auto-pair, snapshot sync & sendToPeer", async () => {
    const relay = new AnnaRelayServer({ host: "127.0.0.1", port: 0 });
    const relayInfo = relay.start();
    registerCleanup(() => relay.stop());

    // Host A: Windows ANNA ("WORKSTATION-PC")
    const winEnv = createDaemonInstance();
    winEnv.daemon.remoteService.updateConfig({
      hostName: "WORKSTATION-PC",
      relayEnabled: true,
      relayUrl: relayInfo.httpUrl,
    });

    // Host B: Mac ANNA ("MacBook Pro")
    const macEnv = createDaemonInstance();
    macEnv.daemon.remoteService.updateConfig({
      hostName: "MacBook Pro",
      relayEnabled: true,
      relayUrl: relayInfo.httpUrl,
    });

    // Create a project on Mac so snapshot sync has real data
    const macClient = await TestWsClient.connect(macEnv.wsUrl, macEnv.token);
    registerCleanup(() => macClient.close());
    const createdProj = await macClient.call("project.create", {
      name: "iOS Companion",
      rootPath: join(macEnv.tempRoot, "ios-companion"),
    });
    expect(createdProj.project.name).toBe("iOS Companion");

    // Mac generates a pairing code -> wakes Mac's hibernated RelayBridge
    const macPairing = macEnv.daemon.remoteService.createPairing();
    await waitForCondition(() => macEnv.daemon.relayBridge.getState().status === "connected");

    // Windows adds Mac as a REMOTE peer via Relay using pairingCode
    const winClient = await TestWsClient.connect(winEnv.wsUrl, winEnv.token);
    registerCleanup(() => winClient.close());

    const added = await winClient.call("remote.addPeer", {
      hostId: macPairing.hostId,
      relayUrl: relayInfo.httpUrl,
      connectionMode: "relay",
      pairingCode: macPairing.pairingCode,
    });
    expect(added.peer.hostName).toBe("MacBook Pro");
    expect(added.peer.status).toBe("online");
    expect(added.peer.activeTransport).toBe("relay");

    // Windows lists peers
    const listed = await winClient.call("remote.listPeers", {});
    expect(listed.peers).toHaveLength(1);
    expect(listed.peers[0]!.hostName).toBe("MacBook Pro");

    // Windows fetches Mac's live project/worker snapshot
    const snapRes = await winClient.call("remote.getPeerSnapshot", {
      peerId: added.peer.id,
      refresh: true,
    });
    expect(snapRes.snapshot.hostName).toBe("MacBook Pro");
    expect(snapRes.snapshot.projects.some((p) => p.name === "iOS Companion")).toBe(true);

    // Windows sends cross-machine message to Mac's ANNA channel
    const sent = await winClient.call("remote.sendToPeer", {
      peerId: added.peer.id,
      channel: "anna",
      text: "Hello Mac ANNA from WORKSTATION-PC!",
    });
    expect(sent.ok).toBe(true);
    expect(sent.hostName).toBe("MacBook Pro");

    // Verify message arrived in Mac ANNA's chat history
    await waitForCondition(() => {
      const history = macEnv.daemon.repos.messages.listHistory({ channel: "anna", limit: 20 });
      return history.messages.some((m) => m.contentMd.includes("Hello Mac ANNA from WORKSTATION-PC!"));
    });

    // Remove peer cleanly
    const removed = await winClient.call("remote.removePeer", { peerId: added.peer.id });
    expect(removed.removed).toBe(true);
    expect(removed.peers).toHaveLength(0);
  });

  test("Paseo pure-relay 6-digit code exchange (without hostId) + E2EE X25519/AES-GCM tunnel", async () => {
    const relay = new AnnaRelayServer({ host: "127.0.0.1", port: 0, relaySecret: "paseo-secret" });
    const relayInfo = relay.start();
    registerCleanup(() => relay.stop());

    const env = createDaemonInstance();
    // Saving relayUrl auto-enables relayEnabled in Paseo pure-relay mode
    const cfg = env.daemon.remoteService.updateConfig({
      hostName: "ALEX-DESK",
      relayUrl: relayInfo.httpUrl,
      relaySecret: "paseo-secret",
    });
    expect(cfg.relayEnabled).toBe(true);
    expect(cfg.hostPubKey.length).toBeGreaterThan(20);
    expect(cfg.e2eeEnabled).toBe(true);

    // 1. Daemon generates temporary 6-digit code + QR payload -> wakes RelayBridge & registers short code
    const pairing = env.daemon.remoteService.createPairing();
    await waitForCondition(() => env.daemon.relayBridge.getState().status === "connected");
    expect(pairing.qrPayload).toBeTruthy();
    const parsedOffer = parsePairingUri(pairing.qrPayload!);
    expect(parsedOffer?.pairingCode).toBe(pairing.pairingCode);
    expect(parsedOffer?.hostPubKey).toBe(cfg.hostPubKey);

    // Wait briefly for host.register_pairing frame to reach relay
    await waitForCondition(async () => {
      const res = await fetch(`${relayInfo.httpUrl}/api/pair/offer/${pairing.pairingCode}`);
      return res.status === 200;
    });

    // 2. Mobile exchanges using ONLY the 6-digit pairingCode (no hostId needed!)
    const exchangeRes = await fetch(`${relayInfo.httpUrl}/api/pair/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pairingCode: pairing.pairingCode,
        deviceName: "iPhone 16 Pro",
        deviceType: "mobile",
      }),
    });
    expect(exchangeRes.status).toBe(200);
    const exchanged = (await exchangeRes.json()) as {
      hostId: string;
      hostName: string;
      hostPubKey: string;
      deviceToken: string;
      relayUrl: string;
    };
    expect(exchanged.hostId).toBe(cfg.hostId);
    expect(exchanged.hostName).toBe("ALEX-DESK");
    expect(exchanged.hostPubKey).toBe(cfg.hostPubKey);
    expect(exchanged.deviceToken.startsWith("anna_dev_")).toBe(true);

    // 3. One-time invalidation: replaying the same 6-digit code or QR offer immediately fails
    const offerAfterRes = await fetch(`${relayInfo.httpUrl}/api/pair/offer/${pairing.pairingCode}`);
    expect(offerAfterRes.status).toBe(404);
    const replayRes = await fetch(`${relayInfo.httpUrl}/api/pair/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pairingCode: pairing.pairingCode, deviceName: "Attacker" }),
    });
    expect(replayRes.status).toBe(404);

    // 4. Mobile connects via Relay WS and performs X25519 + AES-256-GCM E2EE handshake
    const clientKeys = await generateE2eeKeyPair();
    const salt = generateE2eeSalt();
    const mobileWs = await openRawWs(
      `${relayInfo.wsUrl}/client?hostId=${encodeURIComponent(exchanged.hostId)}&deviceToken=${encodeURIComponent(exchanged.deviceToken)}&clientType=mobile&deviceName=iPhone`,
    );

    const serverHelloPromise = waitWsMessage(mobileWs);
    mobileWs.send(
      JSON.stringify({
        __anna_e2ee_handshake__: "client_hello",
        alg: E2EE_ALGORITHM,
        clientPubKey: clientKeys.publicKey,
        salt,
      }),
    );
    const serverHello = JSON.parse(await serverHelloPromise);
    expect(isE2eeServerHello(serverHello)).toBe(true);
    expect(serverHello.hostPubKey).toBe(exchanged.hostPubKey);

    const sessionKey = await deriveE2eeSessionKey(
      clientKeys.privateKey,
      serverHello.hostPubKey,
      salt,
      exchanged.hostId,
    );

    // 5. Send encrypted JSON-RPC request and decrypt encrypted response
    const rpcReq = JSON.stringify({ jsonrpc: "2.0", id: 77, method: "remote.getConfig", params: {} });
    const encReq = await encryptE2eePayload(sessionKey, rpcReq, 1, "c2s");
    const encResPromise = waitWsMessage(mobileWs);
    mobileWs.send(JSON.stringify(encReq));
    const encResRaw = JSON.parse(await encResPromise);
    expect(isE2eeEnvelope(encResRaw)).toBe(true);
    const decryptedRes = JSON.parse(await decryptE2eePayload(sessionKey, encResRaw, "s2c")) as {
      id: number;
      result?: { config?: { hostName: string } };
    };
    expect(decryptedRes.id).toBe(77);
    expect(decryptedRes.result?.config?.hostName).toBe("ALEX-DESK");

    // 6. Plaintext request or replayed seq=1 after E2EE upgrade must be rejected
    const rejectPlainPromise = waitWsMessage(mobileWs);
    mobileWs.send(JSON.stringify({ jsonrpc: "2.0", id: 78, method: "system.status", params: {} }));
    const plainReject = JSON.parse(await rejectPlainPromise) as { error?: { data?: { annaCode?: string } } };
    expect(plainReject.error?.data?.annaCode).toBe("UNAUTHORIZED");

    const rejectReplayPromise = waitWsMessage(mobileWs);
    mobileWs.send(JSON.stringify(encReq)); // seq=1 replay
    const replayReject = JSON.parse(await rejectReplayPromise) as { error?: { data?: { annaCode?: string } } };
    expect(replayReject.error?.data?.annaCode).toBe("UNAUTHORIZED");

    // 7. Journal broadcast arrives encrypted with AES-GCM
    const encEventPromise = waitWsMessage(mobileWs);
    env.daemon.remoteService.updateConfig({ hostName: "ALEX-DESK-E2EE" });
    const encEventRaw = JSON.parse(await encEventPromise);
    expect(isE2eeEnvelope(encEventRaw)).toBe(true);
    const decryptedEvent = JSON.parse(await decryptE2eePayload(sessionKey, encEventRaw, "s2c")) as {
      method: string;
      params: { payload: { config: { hostName: string } } };
    };
    expect(decryptedEvent.method).toBe("anna.event");
    expect(decryptedEvent.params.payload.config.hostName).toBe("ALEX-DESK-E2EE");
  });

  test("LAN-only pairing (no Relay configured) exchanges 6-digit code via POST /api/remote/pair with complete hostId & deviceToken", async () => {
    const env = createDaemonInstance();

    // Ensure pure LAN-only state (no relayUrl)
    env.daemon.remoteService.updateConfig({
      hostName: "LAN-ONLY-HOST",
      relayUrl: "",
      relayEnabled: false,
      lanEnabled: true,
    });

    const pairing = env.daemon.remoteService.createPairing();
    expect(pairing.pairingCode).toMatch(/^\d{6}$/);
    expect(pairing.relayUrl).toBeNull();
    expect(pairing.hostId.length).toBeGreaterThan(0);

    // Simulate mobile client exchanging 6-digit code directly against daemon HTTP endpoint
    const res = await fetch(`${env.httpUrl}/api/remote/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pairingCode: pairing.pairingCode,
        deviceName: "Android Phone",
        deviceType: "mobile",
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      hostId?: string;
      hostName?: string;
      hostPubKey?: string;
      deviceToken?: string;
      device?: { id?: string; deviceType?: string };
    };
    expect(body.hostId).toBe(pairing.hostId);
    expect(body.hostName).toBe("LAN-ONLY-HOST");
    expect(typeof body.hostPubKey).toBe("string");
    expect(body.hostPubKey!.length).toBeGreaterThan(0);
    expect(typeof body.deviceToken).toBe("string");
    expect(body.deviceToken!.startsWith("anna_dev_")).toBe(true);
    expect(body.device?.deviceType).toBe("mobile");

    // Reusing the same 6-digit code must fail with 401
    const replay = await fetch(`${env.httpUrl}/api/remote/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pairingCode: pairing.pairingCode, deviceName: "Replay" }),
    });
    expect(replay.status).toBe(401);
  });
});
