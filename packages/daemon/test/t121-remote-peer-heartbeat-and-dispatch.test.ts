import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { RemotePeerDTO } from "@anna/shared";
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

async function waitForCondition(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 8_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await Bun.sleep(20);
  }
  throw new Error(`Condition timed out after ${timeoutMs}ms`);
}

function bootDaemon(options?: {
  prefix?: string;
  version?: string;
  remotePeerHeartbeatIntervalMs?: number;
  remotePeerProbeTimeoutMs?: number;
}): {
  daemon: AnnaDaemon;
  tempRoot: string;
  httpUrl: string;
  wsUrl: string;
  token: string;
} {
  const tempRoot = createTempDir(options?.prefix ?? "anna-t121-");
  const daemon = new AnnaDaemon({
    annaHome: join(tempRoot, ".anna"),
    host: "127.0.0.1",
    port: 0,
    version: options?.version ?? "1.0.0-test",
    writeDiscoveryFile: false,
    startBackgroundTimers: false,
    remotePeerHeartbeatIntervalMs: options?.remotePeerHeartbeatIntervalMs,
    remotePeerProbeTimeoutMs: options?.remotePeerProbeTimeoutMs,
  });

  for (const cli of ["claude", "codex", "opencode", "antigravity"] as const) {
    daemon.driverFactory.setDriverOverride(cli, new ContractFixtureCliDriver(cli));
  }

  const info = daemon.start();
  registerCleanup(async () => {
    await daemon.stop();
    for (let i = 0; i < 5; i++) {
      try {
        rmSync(tempRoot, { recursive: true, force: true });
        break;
      } catch {
        await Bun.sleep(40);
      }
    }
  });

  return {
    daemon,
    tempRoot,
    httpUrl: info.httpUrl,
    wsUrl: info.wsUrl,
    token: info.token,
  };
}

describe("t121: Remote Peer Heartbeat Probe, Broadcast & Cross-Host Dispatch RPCs", () => {
  test("background heartbeat tracks online -> offline -> reconnecting -> online broadcasts and runs only when peers exist", async () => {
    const validToken = "anna_dev_mock_peer_token_001";
    let mockMode: "online" | "offline" | "unauthorized" = "online";
    let mockVersion = "2.4.1-mock";
    let mockActiveWorkers = 2;
    let mockProjectCount = 3;

    const mockServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req, server) {
        const url = new URL(req.url);
        const authHeader = req.headers.get("authorization") ?? "";
        if (url.pathname === "/health" && req.method === "GET") {
          if (mockMode === "offline") {
            return Response.json({ ok: false, stopping: true }, { status: 503 });
          }
          if (mockMode === "unauthorized" || authHeader !== `Bearer ${validToken}`) {
            return Response.json({ error: "Unauthorized" }, { status: 401 });
          }
          return Response.json({
            ok: true,
            pid: 4242,
            port: server.port,
            version: mockVersion,
            uptimeMs: 12_345,
            hostId: "host_mock_mac",
            hostName: "Mock-Mac-Studio",
            projectCount: mockProjectCount,
            activeWorkersCount: mockActiveWorkers,
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });
    registerCleanup(() => {
      mockServer.stop(true);
    });

    const local = bootDaemon({
      prefix: "anna-t121-hb-",
      remotePeerHeartbeatIntervalMs: 100,
      remotePeerProbeTimeoutMs: 1_000,
    });

    // Zero paired peers -> heartbeat timer MUST remain idle
    expect(local.daemon.remotePeerManager.isHeartbeatRunning()).toBe(false);

    const client = await TestWsClient.connect(local.wsUrl, local.token);
    registerCleanup(() => client.close());

    const statusTimeline: Array<{
      status: string;
      version?: string | null;
      activeWorkersCount?: number;
      latencyMs?: number | null;
    }> = [];
    const unsubscribe = local.daemon.journal.subscribe((ev) => {
      if (ev.type !== "remote.peersUpdated") return;
      const peers = (ev.payload as { peers?: RemotePeerDTO[] })?.peers ?? [];
      const first = peers[0];
      if (first) {
        statusTimeline.push({
          status: first.status,
          version: first.remoteVersion,
          activeWorkersCount: first.activeWorkersCount,
          latencyMs: first.latencyMs,
        });
      }
    });
    registerCleanup(unsubscribe);

    // Pair mock HTTP-only remote peer
    const added = await client.call("remote.addPeer", {
      hostId: "host_mock_mac",
      hostName: "Mock-Mac-Studio",
      customName: "lab-mac",
      connectionMode: "lan",
      lanUrl: `http://127.0.0.1:${mockServer.port}`,
      deviceToken: validToken,
      autoConnect: true,
    });

    expect(local.daemon.remotePeerManager.isHeartbeatRunning()).toBe(true);
    expect(added.peer.status).toBe("online");
    expect(added.peer.customName).toBe("lab-mac");
    expect(added.peer.remoteVersion).toBe("2.4.1-mock");
    expect(added.peer.activeWorkersCount).toBe(2);
    expect(added.peer.activeWorkerCount).toBe(2);
    expect(added.peer.projectCount).toBe(3);
    expect(typeof added.peer.latencyMs).toBe("number");
    expect(added.peer.latencyMs!).toBeGreaterThanOrEqual(0);
    expect(typeof added.peer.lastSeenAt).toBe("number");

    // 1. Remote node goes offline -> heartbeat detects and broadcasts `offline`
    const countBeforeOffline = statusTimeline.length;
    mockMode = "offline";
    await waitForCondition(() =>
      statusTimeline.slice(countBeforeOffline).some((s) => s.status === "offline"),
    );

    const afterOfflinePeers = (await client.call("remote.listPeers", {})).peers;
    expect(afterOfflinePeers[0]?.status).toBe("offline");
    expect(afterOfflinePeers[0]?.latencyMs).toBeNull();
    expect(afterOfflinePeers[0]?.lastError).toBeTruthy();

    // 2. Remote node comes back online with updated version & worker count -> broadcasts `reconnecting` -> `online`
    const countBeforeRecovery = statusTimeline.length;
    mockVersion = "2.5.0-mock";
    mockActiveWorkers = 4;
    mockMode = "online";

    await waitForCondition(() =>
      statusTimeline
        .slice(countBeforeRecovery)
        .some((s) => s.status === "online" && s.version === "2.5.0-mock" && s.activeWorkersCount === 4),
    );

    const recoverySlice = statusTimeline.slice(countBeforeRecovery).map((s) => s.status);
    expect(recoverySlice).toContain("reconnecting");
    expect(recoverySlice.indexOf("reconnecting")).toBeLessThan(recoverySlice.lastIndexOf("online"));

    // 3. Explicit remote.pingPeer returns latest DTO & handles 401 auth rejection cleanly
    const okPing = await client.call("remote.pingPeer", { peerId: added.peer.id });
    expect(okPing.ok).toBe(true);
    expect(okPing.peer.status).toBe("online");
    expect(okPing.peer.remoteVersion).toBe("2.5.0-mock");
    expect(okPing.peer.activeWorkersCount).toBe(4);
    expect(typeof okPing.latencyMs).toBe("number");

    mockMode = "unauthorized";
    const rejectedPing = await client.call("remote.pingPeer", { peerId: added.peer.id });
    expect(rejectedPing.ok).toBe(false);
    expect(rejectedPing.latencyMs).toBeNull();
    expect(rejectedPing.error).toContain("Unauthorized");
    expect(rejectedPing.peer.status).toBe("offline");

    // Restore valid token and verify explicit remote.pingPeer reconnects immediately
    mockMode = "online";
    const reconnectedPing = await client.call("remote.pingPeer", { peerId: added.peer.id });
    expect(reconnectedPing.ok).toBe(true);
    expect(reconnectedPing.peer.status).toBe("online");

    // Removing the last peer stops the background heartbeat timer (zero idle overhead)
    await client.call("remote.removePeer", { peerId: added.peer.id });
    expect(local.daemon.remotePeerManager.isHeartbeatRunning()).toBe(false);
  }, 20_000);

  test("dual-annad remote.getPeerOverview, remote.sendPrompt, remote.proxyCommand & strict peerToken/RBAC enforcement", async () => {
    const hostA = bootDaemon({ prefix: "anna-t121-hostA-", version: "3.0.0-local" });
    const hostB = bootDaemon({ prefix: "anna-t121-hostB-", version: "3.1.0-remote" });

    // Configure Host B with a distinct hostName and a real project
    hostB.daemon.remoteService.updateConfig({
      hostName: "Mac-Mini-Lab",
      lanEnabled: true,
    });
    const hostBClient = await TestWsClient.connect(hostB.wsUrl, hostB.token);
    registerCleanup(() => hostBClient.close());

    const createdProj = await hostBClient.call("project.create", {
      name: "Remote Alpha",
      rootPath: join(hostB.tempRoot, "remote-alpha"),
    });
    expect(createdProj.project.name).toBe("Remote Alpha");

    // Issue pairing code on Host B and pair from Host A via remote.addPeer
    const pairing = hostB.daemon.remoteService.createPairing();
    const hostAClient = await TestWsClient.connect(hostA.wsUrl, hostA.token);
    registerCleanup(() => hostAClient.close());

    const added = await hostAClient.call("remote.addPeer", {
      connectionMode: "lan",
      customName: "mac-mini",
      lanUrl: hostB.httpUrl,
      pairingCode: pairing.pairingCode,
      autoConnect: true,
    });
    const peerId = added.peer.id;
    expect(added.peer.status).toBe("online");
    expect(added.peer.hostName).toBe("Mac-Mini-Lab");
    expect(added.peer.customName).toBe("mac-mini");
    expect(added.peer.remoteVersion).toBe("3.1.0-remote");

    // 1. remote.getPeerOverview pulls real projects, workers & health over authenticated peerToken
    const { overview } = await hostAClient.call("remote.getPeerOverview", {
      peerId,
      refresh: true,
    });
    expect(overview.peerId).toBe(peerId);
    expect(overview.hostName).toBe("Mac-Mini-Lab");
    expect(overview.customName).toBe("mac-mini");
    expect(overview.status).toBe("online");
    expect(overview.health.ok).toBe(true);
    expect(overview.health.version).toBe("3.1.0-remote");
    expect(typeof overview.health.latencyMs).toBe("number");
    expect(typeof overview.health.uptimeMs).toBe("number");
    expect(overview.projects.some((p) => p.id === createdProj.project.id && p.name === "Remote Alpha")).toBe(true);
    expect(overview.activeWorkersCount).toBe(0);

    // 2. remote.sendPrompt dispatches prompt to Host B's project channel and lands in Host B chat history
    const promptText = "Cross-host dispatch test from Host A to Remote Alpha";
    const sendRes = await hostAClient.call("remote.sendPrompt", {
      peerId,
      projectId: createdProj.project.id,
      prompt: promptText,
    });
    expect(sendRes.ok).toBe(true);
    expect(sendRes.peerId).toBe(peerId);
    expect(sendRes.hostName).toBe("Mac-Mini-Lab");
    expect(sendRes.turnId || sendRes.queued).toBeTruthy();

    // Two-tier architecture routes project-scoped prompts to Host B's `anna` channel with project context
    await waitForCondition(() => {
      const hist = hostB.daemon.repos.messages.listHistory({
        channel: "anna",
        limit: 20,
      });
      return hist.messages.some((m) => m.contentMd.includes(promptText));
    });

    // 3. remote.proxyCommand succeeds for allowlisted method & blocks non-allowlisted method
    const proxyOk = await hostAClient.call("remote.proxyCommand", {
      peerId,
      method: "system.status",
      params: {},
    });
    expect(proxyOk.ok).toBe(true);
    expect(proxyOk.method).toBe("system.status");
    expect((proxyOk.result as { version?: string })?.version).toBe("3.1.0-remote");

    let forbiddenErr: unknown = null;
    try {
      await hostAClient.call("remote.proxyCommand", {
        peerId,
        method: "remote.updateConfig",
        params: { hostName: "HACKED" },
      });
    } catch (err) {
      forbiddenErr = err;
    }
    expect(forbiddenErr).toBeInstanceOf(Error);
    expect(String(forbiddenErr)).toMatch(/not permitted|FORBIDDEN/i);

    // 4. Direct HTTP endpoints strictly reject missing or invalid peerToken with 401
    for (const [method, path, body] of [
      ["GET", "/api/remote/overview", undefined],
      ["POST", "/api/remote/prompt", JSON.stringify({ prompt: "unauth" })],
      ["POST", "/api/remote/rpc", JSON.stringify({ method: "system.status", params: {} })],
      ["GET", "/health", undefined],
    ] as const) {
      const noAuthRes = await fetch(`${hostB.httpUrl}${path}`, {
        method,
        ...(body ? { headers: { "Content-Type": "application/json" }, body } : {}),
      });
      expect(noAuthRes.status).toBe(401);

      const badAuthRes = await fetch(`${hostB.httpUrl}${path}`, {
        method,
        headers: {
          Authorization: "Bearer anna_dev_forged_invalid_token",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body } : {}),
      });
      expect(badAuthRes.status).toBe(401);
    }

    // 5. RBAC role enforcement: remote_viewer can read overview (200) but is blocked from /api/remote/prompt (403)
    const viewerPairing = hostB.daemon.remoteService.createPairing({
      defaultRole: "remote_viewer",
    });
    const viewerExchanged = hostB.daemon.remoteService.exchangePairing({
      pairingCode: viewerPairing.pairingCode,
      deviceName: "Readonly Viewer",
      deviceType: "desktop",
    });
    const viewerOverviewRes = await fetch(`${hostB.httpUrl}/api/remote/overview`, {
      method: "GET",
      headers: { Authorization: `Bearer ${viewerExchanged.deviceToken}` },
    });
    expect(viewerOverviewRes.status).toBe(200);

    const viewerPromptRes = await fetch(`${hostB.httpUrl}/api/remote/prompt`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${viewerExchanged.deviceToken}`,
      },
      body: JSON.stringify({ prompt: "viewer should be denied" }),
    });
    expect(viewerPromptRes.status).toBe(403);

    // 6. Revoking Host A's paired device on Host B immediately rejects subsequent cross-host calls
    const pairedDevices = hostB.daemon.remoteService.listDevices();
    const hostADevice = pairedDevices.find((d) => d.id !== viewerExchanged.device.id);
    expect(hostADevice).toBeTruthy();
    hostB.daemon.remoteService.revokeDevice(hostADevice!.id);

    const sendAfterRevoke = await hostAClient.call("remote.sendPrompt", {
      peerId,
      prompt: "Should be rejected after revoke",
    });
    expect(sendAfterRevoke.ok).toBe(false);
    expect(sendAfterRevoke.error).toMatch(/Unauthorized/i);

    let overviewRevokeErr: unknown = null;
    try {
      await hostAClient.call("remote.getPeerOverview", { peerId, refresh: true });
    } catch (err) {
      overviewRevokeErr = err;
    }
    expect(overviewRevokeErr).toBeInstanceOf(Error);
    expect(String(overviewRevokeErr)).toMatch(/peerToken|Unauthorized/i);

    const pingAfterRevoke = await hostAClient.call("remote.pingPeer", { peerId });
    expect(pingAfterRevoke.ok).toBe(false);
    expect(pingAfterRevoke.peer.status).toBe("offline");
  }, 30_000);
});
