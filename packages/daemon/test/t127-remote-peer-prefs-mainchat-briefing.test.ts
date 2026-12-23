import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RemotePeerDTO, RemotePeerMainChatEventDTO } from "@anna/shared";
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
    await Bun.sleep(25);
  }
  throw new Error(`Condition timed out after ${timeoutMs}ms`);
}

function bootDaemon(options?: {
  prefix?: string;
  annaHome?: string;
  version?: string;
  skipTempCleanup?: boolean;
}): {
  daemon: AnnaDaemon;
  tempRoot: string;
  annaHome: string;
  httpUrl: string;
  wsUrl: string;
  token: string;
} {
  const tempRoot = options?.annaHome ? join(options.annaHome, "..") : createTempDir(options?.prefix ?? "anna-t127-");
  const annaHome = options?.annaHome ?? join(tempRoot, ".anna");
  const daemon = new AnnaDaemon({
    annaHome,
    host: "127.0.0.1",
    port: 0,
    version: options?.version ?? "1.0.0-t127",
    writeDiscoveryFile: false,
    startBackgroundTimers: false,
  });

  for (const cli of ["claude", "codex", "opencode", "antigravity"] as const) {
    daemon.driverFactory.setDriverOverride(cli, new ContractFixtureCliDriver(cli));
  }

  const info = daemon.start();
  registerCleanup(async () => {
    await daemon.stop();
    if (!options?.skipTempCleanup) {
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

describe("t127: Remote Peer DisplayPrefs Persistence, Main Chat Proxy & Briefing Aggregation", () => {
  test("displayPrefs backward-compatible defaults, persistence across restart, remote.peersUpdated broadcast & RBAC enforcement", async () => {
    const tempRoot = createTempDir("anna-t127-prefs-");
    const annaHome = join(tempRoot, ".anna");
    const dataDir = join(annaHome, "data");
    mkdirSync(dataDir, { recursive: true });
    registerCleanup(async () => {
      for (let i = 0; i < 5; i++) {
        try {
          rmSync(tempRoot, { recursive: true, force: true });
          break;
        } catch {
          await Bun.sleep(40);
        }
      }
    });

    // Seed a legacy remote-config.json without `displayPrefs` on a stored peer
    const legacyPeerId = "peer_legacy_mac_01";
    writeFileSync(
      join(dataDir, "remote-config.json"),
      JSON.stringify(
        {
          version: 1,
          hostId: "host_local_prefs",
          hostName: "Local-Win-Box",
          hostSecret: "secret_0123456789abcdef0123456789abcdef",
          lanEnabled: true,
          lanPort: 48219,
          relayEnabled: false,
          relayUrl: "",
          relayUrls: [],
          preferredRelayUrl: null,
          relaySecret: "",
          pairedDevices: [],
          peers: [
            {
              id: legacyPeerId,
              hostId: "host_legacy_mac",
              hostName: "Mac-Studio-Legacy",
              customName: "mac",
              connectionMode: "lan",
              lanUrl: "http://127.0.0.1:19999",
              relayUrl: null,
              deviceToken: "anna_dev_legacy_token",
              createdAt: 1_700_000_000_000,
              lastSeenAt: null,
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );

    const first = bootDaemon({ annaHome, skipTempCleanup: true });
    const client = await TestWsClient.connect(first.wsUrl, first.token);
    registerCleanup(() => client.close());

    // 1. Legacy peer loads with backward-compatible normalized defaults
    const initialPeers = (await client.call("remote.listPeers", {})).peers;
    expect(initialPeers).toHaveLength(1);
    expect(initialPeers[0]!.displayPrefs).toEqual({
      onlyMainChat: false,
      mergeBriefing: false,
      displayTarget: "right",
    });

    // 2. Capture remote.peersUpdated broadcast on remote.updatePeerPrefs
    const broadcasts: RemotePeerDTO[][] = [];
    const unsub = first.daemon.journal.subscribe((ev) => {
      if (ev.type === "remote.peersUpdated") {
        broadcasts.push(((ev.payload as { peers?: RemotePeerDTO[] })?.peers ?? []).slice());
      }
    });
    registerCleanup(unsub);

    const updated1 = await client.call("remote.updatePeerPrefs", {
      peerId: legacyPeerId,
      onlyMainChat: true,
      mergeBriefing: true,
      displayTarget: "center",
    });
    expect(updated1.peer.displayPrefs).toEqual({
      onlyMainChat: true,
      mergeBriefing: true,
      displayTarget: "center",
    });
    expect(broadcasts.some((list) => list[0]?.displayPrefs?.displayTarget === "center")).toBe(true);

    // 3. Partial patch preserves untouched fields; nested displayPrefs form also supported
    const updated2 = await client.call("remote.updatePeerPrefs", {
      peerId: legacyPeerId,
      onlyMainChat: false,
    });
    expect(updated2.peer.displayPrefs).toEqual({
      onlyMainChat: false,
      mergeBriefing: true,
      displayTarget: "center",
    });

    const updated3 = await client.call("remote.updatePeerPrefs", {
      peerId: legacyPeerId,
      displayPrefs: { onlyMainChat: true },
    });
    expect(updated3.peer.displayPrefs).toEqual({
      onlyMainChat: true,
      mergeBriefing: true,
      displayTarget: "center",
    });

    // Verify persisted on disk
    const persistedJson = JSON.parse(readFileSync(join(dataDir, "remote-config.json"), "utf8")) as {
      peers: Array<{ id: string; displayPrefs?: unknown }>;
    };
    expect(persistedJson.peers[0]?.displayPrefs).toEqual({
      onlyMainChat: true,
      mergeBriefing: true,
      displayTarget: "center",
    });

    // 4. RBAC check: remote_viewer cannot mutate peer displayPrefs (403 / FORBIDDEN), but can read listPeers
    const viewerPairing = first.daemon.remoteService.createPairing({
      defaultRole: "remote_viewer",
    });
    const viewerExchanged = first.daemon.remoteService.exchangePairing({
      pairingCode: viewerPairing.pairingCode,
      deviceName: "Readonly Tablet",
      deviceType: "mobile",
    });
    const viewerClient = await TestWsClient.connect(first.wsUrl, viewerExchanged.deviceToken);
    registerCleanup(() => viewerClient.close());

    const viewerPeers = (await viewerClient.call("remote.listPeers", {})).peers;
    expect(viewerPeers[0]?.displayPrefs?.mergeBriefing).toBe(true);

    let rbacErr: unknown = null;
    try {
      await viewerClient.call("remote.updatePeerPrefs", {
        peerId: legacyPeerId,
        onlyMainChat: false,
      });
    } catch (err) {
      rbacErr = err;
    }
    expect(rbacErr).toBeInstanceOf(Error);
    expect(String(rbacErr)).toMatch(/FORBIDDEN|lacks permission/i);

    // 5. Unknown peerId returns NOT_FOUND across all three new RPCs
    for (const [method, params] of [
      ["remote.updatePeerPrefs", { peerId: "peer_nonexistent", onlyMainChat: true }],
      ["remote.getPeerMainChat", { peerId: "peer_nonexistent" }],
      ["remote.getPeerBriefing", { peerId: "peer_nonexistent" }],
    ] as const) {
      let notFoundErr: unknown = null;
      try {
        await client.call(method as never, params as never);
      } catch (err) {
        notFoundErr = err;
      }
      expect(notFoundErr).toBeInstanceOf(Error);
      expect(String(notFoundErr)).toMatch(/not found/i);
    }

    // 6. Restart daemon against the same annaHome and verify persisted displayPrefs survive restart
    viewerClient.close();
    client.close();
    await first.daemon.stop();

    const restarted = bootDaemon({ annaHome, skipTempCleanup: true });
    const clientAfterRestart = await TestWsClient.connect(restarted.wsUrl, restarted.token);
    registerCleanup(() => clientAfterRestart.close());

    const peersAfterRestart = (await clientAfterRestart.call("remote.listPeers", {})).peers;
    expect(peersAfterRestart).toHaveLength(1);
    expect(peersAfterRestart[0]?.displayPrefs).toEqual({
      onlyMainChat: true,
      mergeBriefing: true,
      displayTarget: "center",
    });
  }, 20_000);

  test("dual-annad remote.getPeerMainChat, live remote.peerMainChatEvent forwarding, pagination & auth/revocation boundaries", async () => {
    const hostA = bootDaemon({ prefix: "anna-t127-mcA-", version: "4.0.0-local" });
    const hostB = bootDaemon({ prefix: "anna-t127-mcB-", version: "4.1.0-remote" });

    hostB.daemon.remoteService.updateConfig({
      hostName: "Mac-Mini-M4",
      lanEnabled: true,
    });

    // Seed initial anna:global messages on Host B with early seqIds (before pairing & live turns)
    const msg1 = hostB.daemon.repos.messages.create({
      seqId: 1,
      channel: "anna",
      senderKind: "human",
      senderName: "VILLA",
      contentMd: "Earlier remote question #1",
    });
    const msg2 = hostB.daemon.repos.messages.create({
      seqId: 2,
      channel: "anna",
      senderKind: "anna",
      senderName: "ANNA",
      contentMd: "Earlier remote reply #2",
    });
    expect(msg1.seqId).toBe(1);
    expect(msg2.seqId).toBe(2);

    // Pair Host A -> Host B
    const pairing = hostB.daemon.remoteService.createPairing();
    const hostAClient = await TestWsClient.connect(hostA.wsUrl, hostA.token);
    registerCleanup(() => hostAClient.close());

    const liveMainChatEvents: RemotePeerMainChatEventDTO[] = [];
    const unsubMain = hostA.daemon.journal.subscribe((ev) => {
      if (ev.type === "remote.peerMainChatEvent") {
        liveMainChatEvents.push(ev.payload as RemotePeerMainChatEventDTO);
      }
    });
    registerCleanup(unsubMain);

    const added = await hostAClient.call("remote.addPeer", {
      connectionMode: "lan",
      customName: "mac-m4",
      lanUrl: hostB.httpUrl,
      pairingCode: pairing.pairingCode,
      autoConnect: true,
      displayPrefs: { onlyMainChat: true, displayTarget: "center" },
    });
    const peerId = added.peer.id;
    expect(added.peer.displayPrefs).toEqual({
      onlyMainChat: true,
      mergeBriefing: false,
      displayTarget: "center",
    });

    // 1. Send prompt from Host A to Host B's anna:global and confirm live `remote.peerMainChatEvent` arrives
    const promptText = "Check mac-m4 build queue status";
    const sendRes = await hostAClient.call("remote.sendPrompt", {
      peerId,
      channel: "anna",
      prompt: promptText,
    });
    expect(sendRes.ok).toBe(true);

    await waitForCondition(() =>
      liveMainChatEvents.some(
        (ev) =>
          ev.peerId === peerId &&
          ev.kind === "message" &&
          ev.message?.contentMd.includes(promptText),
      ),
    );

    // Wait for Host B's fixture reply to land in Host B's anna:global history
    await waitForCondition(() => {
      const hist = hostB.daemon.repos.messages.listHistory({ channel: "anna", limit: 20 });
      return hist.messages.some((m) => m.senderKind === "anna" && m.id !== msg2.id);
    });

    // 2. Pull full remote main chat history via remote.getPeerMainChat (with limit & beforeSeqId pagination)
    const page1 = await hostAClient.call("remote.getPeerMainChat", {
      peerId,
      limit: 2,
    });
    expect(page1.chat.ok).toBe(true);
    expect(page1.chat.degraded).toBe(false);
    expect(page1.chat.peerId).toBe(peerId);
    expect(page1.chat.hostName).toBe("Mac-Mini-M4");
    expect(page1.chat.customName).toBe("mac-m4");
    expect(page1.chat.status).toBe("online");
    expect(["idle", "running", "paused"]).toContain(page1.chat.annaStatus);
    expect(page1.chat.messages).toHaveLength(2);
    expect(page1.chat.hasMore).toBe(true);
    // Ensure Host B master authToken never leaks into cross-host payload
    expect(JSON.stringify(page1.chat)).not.toContain(hostB.token);

    const oldestOnPage1 = page1.chat.messages[0]!;
    const page2 = await hostAClient.call("remote.getPeerMainChat", {
      peerId,
      limit: 10,
      beforeSeqId: oldestOnPage1.seqId,
    });
    expect(page2.chat.ok).toBe(true);
    expect(page2.chat.messages.some((m) => m.contentMd === "Earlier remote question #1")).toBe(true);
    expect(page2.chat.messages.every((m) => m.seqId < oldestOnPage1.seqId)).toBe(true);

    // 3. Direct HTTP auth boundaries on /api/remote/main-chat & /api/remote/briefing
    for (const path of ["/api/remote/main-chat", "/api/remote/briefing"] as const) {
      const noAuth = await fetch(`${hostB.httpUrl}${path}`);
      expect(noAuth.status).toBe(401);

      const badAuth = await fetch(`${hostB.httpUrl}${path}`, {
        headers: { Authorization: "Bearer anna_dev_invalid_token_xyz" },
      });
      expect(badAuth.status).toBe(401);
    }

    // remote_viewer can read both /api/remote/main-chat and /api/remote/briefing (200)
    const viewerPairing = hostB.daemon.remoteService.createPairing({ defaultRole: "remote_viewer" });
    const viewerExchanged = hostB.daemon.remoteService.exchangePairing({
      pairingCode: viewerPairing.pairingCode,
      deviceName: "Viewer Mac",
      deviceType: "desktop",
    });
    const viewerChatRes = await fetch(`${hostB.httpUrl}/api/remote/main-chat?limit=10`, {
      headers: { Authorization: `Bearer ${viewerExchanged.deviceToken}` },
    });
    expect(viewerChatRes.status).toBe(200);
    const viewerBriefingRes = await fetch(`${hostB.httpUrl}/api/remote/briefing`, {
      headers: { Authorization: `Bearer ${viewerExchanged.deviceToken}` },
    });
    expect(viewerBriefingRes.status).toBe(200);

    // 4. Revoking Host A's paired device rejects getPeerMainChat with UNAUTHORIZED & degrades getPeerBriefing cleanly
    const devices = hostB.daemon.remoteService.listDevices();
    const hostADevice = devices.find((d) => d.id !== viewerExchanged.device.id);
    expect(hostADevice).toBeTruthy();
    hostB.daemon.remoteService.revokeDevice(hostADevice!.id);

    let unauthErr: unknown = null;
    try {
      await hostAClient.call("remote.getPeerMainChat", { peerId, limit: 10 });
    } catch (err) {
      unauthErr = err;
    }
    expect(unauthErr).toBeInstanceOf(Error);
    expect(String(unauthErr)).toMatch(/Unauthorized|peerToken/i);

    const briefingAfterRevoke = await hostAClient.call("remote.getPeerBriefing", { peerId });
    expect(briefingAfterRevoke.briefing?.ok).toBe(false);
    expect(briefingAfterRevoke.briefing?.degraded).toBe(true);
    expect(briefingAfterRevoke.briefing?.error).toMatch(/Unauthorized/i);
    expect(briefingAfterRevoke.briefing?.activeCards).toEqual([]);
    expect(briefingAfterRevoke.briefing?.pendingReleases).toEqual([]);
  }, 30_000);

  test("remote.getPeerBriefing aggregates active cards & pending releases for mergeBriefing peers and gracefully degrades slow/offline peers without stalling", async () => {
    const hostA = bootDaemon({ prefix: "anna-t127-brA-", version: "4.0.0-local" });
    const hostB = bootDaemon({ prefix: "anna-t127-brB-", version: "4.2.0-remote" });

    hostB.daemon.remoteService.updateConfig({
      hostName: "Mac-Studio-Ultra",
      lanEnabled: true,
    });
    const hostBClient = await TestWsClient.connect(hostB.wsUrl, hostB.token);
    registerCleanup(() => hostBClient.close());

    const projAlpha = (
      await hostBClient.call("project.create", {
        name: "Mac-Studio-App",
        rootPath: join(hostB.tempRoot, "mac-studio-app"),
        color: "#88C0D0",
      })
    ).project;
    const projBeta = (
      await hostBClient.call("project.create", {
        name: "Mac-CLI-Tool",
        rootPath: join(hostB.tempRoot, "mac-cli-tool"),
        color: "#A3BE8C",
      })
    ).project;

    // Seed active cards (running, review, failed) + pending release cards (merged_unreleased) + archived card
    hostB.daemon.repos.taskCards.create({
      projectId: projAlpha.id,
      seq: 1,
      code: "C-001",
      workerCode: "DEV-1",
      title: "Implement Metal renderer",
      status: "running",
      livePhase: "coding",
      liveSummary: "Writing shader pipeline",
      items: [
        { id: "chk_1", title: "Pipeline", checked: true, updatedAt: Date.now() },
        { id: "chk_2", title: "Tests", checked: false, updatedAt: Date.now() },
      ],
    });
    hostB.daemon.repos.taskCards.create({
      projectId: projAlpha.id,
      seq: 2,
      code: "C-002",
      workerCode: "DEV-2",
      title: "Review audio sync patch",
      status: "review",
      feedbackMd: "Passed audio latency tests",
      verifyPassed: true,
    });
    hostB.daemon.repos.taskCards.create({
      projectId: projBeta.id,
      seq: 1,
      code: "C-001",
      workerCode: "QA-1",
      title: "Fix notarization timeout",
      status: "failed",
      feedbackMd: "Apple notary service returned 503",
      verifyPassed: false,
    });
    hostB.daemon.repos.taskCards.create({
      projectId: projAlpha.id,
      seq: 3,
      code: "C-003",
      workerCode: "DEV-1",
      title: "Bump macOS notarized installer",
      status: "merged_unreleased",
      affectedChannels: ["mac-public"],
    });
    hostB.daemon.repos.taskCards.create({
      projectId: projAlpha.id,
      seq: 4,
      code: "C-004",
      workerCode: "DEV-2",
      title: "Polish menu bar icon",
      status: "merged_unreleased",
      affectedChannels: ["mac-public"],
    });
    hostB.daemon.repos.taskCards.create({
      projectId: projBeta.id,
      seq: 2,
      code: "C-002",
      workerCode: "DEV-3",
      title: "Already archived doc fix",
      status: "archived",
    });

    // Spin up a slow/hanging mock peer server (delays 8s) to prove bounded timeout degradation
    let slowTimers: Array<ReturnType<typeof setTimeout>> = [];
    const slowServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch() {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 8_000);
          t.unref?.();
          slowTimers.push(t);
        });
        return Response.json({ ok: true });
      },
    });
    registerCleanup(() => {
      for (const t of slowTimers) clearTimeout(t);
      slowTimers = [];
      slowServer.stop(true);
    });

    const hostAClient = await TestWsClient.connect(hostA.wsUrl, hostA.token);
    registerCleanup(() => hostAClient.close());

    // Pair Host B (mergeBriefing = true)
    const pairing = hostB.daemon.remoteService.createPairing();
    const peerB = (
      await hostAClient.call("remote.addPeer", {
        connectionMode: "lan",
        customName: "mac-studio",
        lanUrl: hostB.httpUrl,
        pairingCode: pairing.pairingCode,
        autoConnect: true,
        displayPrefs: { mergeBriefing: true },
      })
    ).peer;

    // Add slow peer (mergeBriefing = true)
    const peerSlow = (
      await hostAClient.call("remote.addPeer", {
        hostId: "host_slow_mac",
        hostName: "Slow-Mac",
        customName: "slow-mac",
        connectionMode: "lan",
        lanUrl: `http://127.0.0.1:${slowServer.port}`,
        deviceToken: "anna_dev_slow_token",
        autoConnect: false,
        displayPrefs: { mergeBriefing: true },
      })
    ).peer;

    // Add unmerged peer (mergeBriefing = false) -> must be excluded from default merged aggregation
    const peerIgnored = (
      await hostAClient.call("remote.addPeer", {
        hostId: "host_unmerged_mac",
        hostName: "Unmerged-Mac",
        connectionMode: "lan",
        lanUrl: "http://127.0.0.1:19998",
        deviceToken: "anna_dev_ignored_token",
        autoConnect: false,
        displayPrefs: { mergeBriefing: false },
      })
    ).peer;

    // Call aggregated remote.getPeerBriefing (omitted peerId) with tight 400ms timeout
    const t0 = performance.now();
    const agg = await hostAClient.call("remote.getPeerBriefing", {
      timeoutMs: 400,
    });
    const elapsedMs = performance.now() - t0;

    // Must complete promptly without waiting 8s for the hanging peer
    expect(elapsedMs).toBeLessThan(2_500);
    // Only mergeBriefing: true peers are aggregated (peerIgnored is excluded)
    expect(agg.peers).toHaveLength(2);
    expect(agg.peers.some((p) => p.peerId === peerIgnored.id)).toBe(false);

    const bGroup = agg.peers.find((p) => p.peerId === peerB.id)!;
    expect(bGroup).toBeTruthy();
    expect(bGroup.ok).toBe(true);
    expect(bGroup.degraded).toBe(false);
    expect(bGroup.displayName).toBe("mac-studio");
    expect(bGroup.groupLabel).toBe("远程节点 · mac-studio");
    expect(bGroup.activeCards.map((c) => `${c.projectName}:${c.code}:${c.status}`)).toEqual([
      "Mac-CLI-Tool:C-001:failed",
      "Mac-Studio-App:C-002:review",
      "Mac-Studio-App:C-001:running",
    ]);
    expect(bGroup.activeCards[2]?.checkedCount).toBe(1);
    expect(bGroup.activeCards[2]?.totalItems).toBe(2);
    expect(bGroup.pendingReleases).toHaveLength(1);
    expect(bGroup.pendingReleases[0]?.projectName).toBe("Mac-Studio-App");
    expect(bGroup.pendingReleases[0]?.pendingCardCount).toBe(2);
    expect(bGroup.pendingReleases[0]?.pendingCards.map((c) => c.code)).toEqual(["C-003", "C-004"]);
    expect(bGroup.counts).toEqual({
      running: 1,
      review: 1,
      failed: 1,
      blocked: 0,
      waiting: 0,
      pendingReleaseProjects: 1,
      pendingReleaseCards: 2,
    });

    const slowGroup = agg.peers.find((p) => p.peerId === peerSlow.id)!;
    expect(slowGroup).toBeTruthy();
    expect(slowGroup.ok).toBe(false);
    expect(slowGroup.degraded).toBe(true);
    expect(slowGroup.status).toBe("offline");
    expect(slowGroup.groupLabel).toBe("远程节点 · slow-mac");
    expect(slowGroup.activeCards).toEqual([]);
    expect(slowGroup.pendingReleases).toEqual([]);
    expect(slowGroup.error).toBeTruthy();

    // Offline peer remote.getPeerMainChat degrades cleanly instead of throwing unhandled error
    const offlineChat = await hostAClient.call("remote.getPeerMainChat", {
      peerId: peerIgnored.id,
      limit: 20,
    });
    expect(offlineChat.chat.ok).toBe(false);
    expect(offlineChat.chat.degraded).toBe(true);
    expect(offlineChat.chat.status).toBe("offline");
    expect(offlineChat.chat.messages).toEqual([]);
    expect(offlineChat.chat.error).toBeTruthy();

    // Live taskCard.created on Host B triggers transient remote.peerBriefingUpdated hint on Host A
    const briefingHints: Array<{ peerId: string; eventType: string }> = [];
    const unsubHint = hostA.daemon.journal.subscribe((ev) => {
      if (ev.type === "remote.peerBriefingUpdated") {
        briefingHints.push(ev.payload as { peerId: string; eventType: string });
      }
    });
    registerCleanup(unsubHint);

    const extraCard = hostB.daemon.repos.taskCards.create({
      projectId: projBeta.id,
      seq: 3,
      code: "C-003",
      workerCode: "DEV-4",
      title: "Live briefing hint check",
      status: "running",
    });
    hostB.daemon.journal.append({
      type: "taskCard.created",
      projectId: projBeta.id,
      payload: { card: extraCard },
    });

    await waitForCondition(() =>
      briefingHints.some((h) => h.peerId === peerB.id && h.eventType === "taskCard.created"),
    );
  }, 30_000);
});
