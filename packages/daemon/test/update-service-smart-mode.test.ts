import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AnnaDaemon } from "../src/daemon.ts";
import {
  computeDaemonArtifactHash,
  computeUiArtifactHash,
  resolvePortableUpgradeMode,
  UpdateService,
} from "../src/orchestrator/update-service.ts";
import { EventJournal } from "../src/db/event-journal.ts";
import { AnnaSqlite } from "../src/db/sqlite.ts";

const tempDirs: string[] = [];
const daemons: AnnaDaemon[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writePortableFixture(
  dir: string,
  opts: {
    commit: string;
    bundleContent: string;
    annadContent: string;
    chunkContent?: string;
    bunContent?: string;
    sourceRepoPath: string;
    installDir: string;
    includeDaemonHashInMeta?: boolean;
  },
): string {
  mkdirSync(join(dir, "nsh"), { recursive: true });
  writeFileSync(join(dir, "ANNA.exe"), "fake-exe-" + opts.commit);
  writeFileSync(join(dir, "nsh", "bundle.nshc"), opts.bundleContent);
  writeFileSync(join(dir, "nsh", "app.json"), '{"name":"ANNA"}');
  writeFileSync(join(dir, "nsh", "capabilities.json"), "{}");
  writeFileSync(join(dir, "nsh", "annad.js"), opts.annadContent);
  if (opts.chunkContent !== undefined) {
    writeFileSync(join(dir, "nsh", "annad-mcp123.js"), opts.chunkContent);
  }
  if (opts.bunContent !== undefined) {
    writeFileSync(join(dir, "nsh", "bun.exe"), opts.bunContent);
  }
  const daemonHash = computeDaemonArtifactHash(dir);
  const uiHash = computeUiArtifactHash(dir);
  const meta: Record<string, unknown> = {
    buildCommit: opts.commit,
    builtAt: "2026-12-17T05:00:00Z",
    sourceRepoPath: opts.sourceRepoPath,
    installDir: opts.installDir,
    ...(opts.includeDaemonHashInMeta !== false && daemonHash ? { daemonHash } : {}),
    ...(opts.includeDaemonHashInMeta !== false && uiHash ? { uiHash } : {}),
  };
  const metaPath = join(dir, "nsh", "build-meta.json");
  writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  return metaPath;
}

afterEach(async () => {
  while (daemons.length > 0) {
    await daemons.pop()!.stop();
  }
  while (tempDirs.length > 0) {
    try {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    } catch {
      // ignore transient Windows git/SQLite handle release
    }
  }
});

describe("UpdateService smart upgradeMode (daemonHash) & zero-downtime reloadBuildMeta", () => {
  test("UI-only change (bundle.nshc updated, daemon artifacts identical) resolves upgradeMode = 'ui_only'", async () => {
    const root = makeTempDir("anna-smart-ui-only-");
    const installedDir = join(root, "installed");
    const prebuiltDir = join(root, "prebuilt");
    const fakeRepo = join(root, "repo");
    mkdirSync(fakeRepo, { recursive: true });

    const installedMetaPath = writePortableFixture(installedDir, {
      commit: "aaa1111",
      bundleContent: "ui-v1",
      annadContent: "console.log('daemon-v1');",
      chunkContent: "export const chunk = 1;",
      bunContent: "bun-bin-v1",
      sourceRepoPath: fakeRepo,
      installDir: installedDir,
    });
    writePortableFixture(prebuiltDir, {
      commit: "bbb2222",
      bundleContent: "ui-v2-changed",
      annadContent: "console.log('daemon-v1');",
      chunkContent: "export const chunk = 1;",
      bunContent: "bun-bin-v1",
      sourceRepoPath: fakeRepo,
      installDir: installedDir,
    });

    const sqlite = new AnnaSqlite(":memory:");
    const journal = new EventJournal(sqlite);
    const service = new UpdateService({
      journal,
      buildMetaPath: installedMetaPath,
      prebuiltDir,
    });

    const before = await service.checkStatus(false);
    expect(before.supported).toBe(true);
    expect(before.available).toBe(true);
    expect(before.currentCommit).toBe("aaa1111");
    expect(before.latestCommit).toBe("bbb2222");
    expect(before.upgradeMode).toBe("ui_only");

    // Simulate upgrade-portable.ps1 updating build-meta.json in place without restarting annad
    writePortableFixture(installedDir, {
      commit: "bbb2222",
      bundleContent: "ui-v2-changed",
      annadContent: "console.log('daemon-v1');",
      chunkContent: "export const chunk = 1;",
      bunContent: "bun-bin-v1",
      sourceRepoPath: fakeRepo,
      installDir: installedDir,
    });

    const after = await service.reloadBuildMeta();
    expect(after.currentCommit).toBe("bbb2222");
    expect(after.available).toBe(false);
    expect(after.updating).toBe(false);
    sqlite.close();
  });

  test("Daemon chunk or bun.exe change resolves upgradeMode = 'full_stack'; legacy meta falls back to disk SHA-256", () => {
    const root = makeTempDir("anna-smart-full-stack-");
    const installedDir = join(root, "installed");
    const prebuiltSameDaemon = join(root, "prebuilt-same");
    const prebuiltNewChunk = join(root, "prebuilt-chunk");
    const prebuiltNewBun = join(root, "prebuilt-bun");
    const fakeRepo = join(root, "repo");
    mkdirSync(fakeRepo, { recursive: true });

    // Legacy installed build-meta.json WITHOUT daemonHash field
    writePortableFixture(installedDir, {
      commit: "aaa1111",
      bundleContent: "ui-v1",
      annadContent: "daemon-same",
      chunkContent: "chunk-v1",
      bunContent: "bun-v1",
      sourceRepoPath: fakeRepo,
      installDir: installedDir,
      includeDaemonHashInMeta: false,
    });
    writePortableFixture(prebuiltSameDaemon, {
      commit: "bbb2222",
      bundleContent: "ui-v2",
      annadContent: "daemon-same",
      chunkContent: "chunk-v1",
      bunContent: "bun-v1",
      sourceRepoPath: fakeRepo,
      installDir: installedDir,
    });
    writePortableFixture(prebuiltNewChunk, {
      commit: "ccc3333",
      bundleContent: "ui-v2",
      annadContent: "daemon-same",
      chunkContent: "chunk-v2-modified",
      bunContent: "bun-v1",
      sourceRepoPath: fakeRepo,
      installDir: installedDir,
    });
    writePortableFixture(prebuiltNewBun, {
      commit: "ddd4444",
      bundleContent: "ui-v2",
      annadContent: "daemon-same",
      chunkContent: "chunk-v1",
      bunContent: "bun-v2-modified",
      sourceRepoPath: fakeRepo,
      installDir: installedDir,
    });

    // Legacy fallback computes on-disk SHA-256 -> ui_only when identical
    expect(resolvePortableUpgradeMode(installedDir, prebuiltSameDaemon, { buildCommit: "aaa1111" }, null)).toBe(
      "ui_only",
    );
    // ESM chunk change -> full_stack
    expect(resolvePortableUpgradeMode(installedDir, prebuiltNewChunk, null, null)).toBe("full_stack");
    // bun.exe change -> full_stack
    expect(resolvePortableUpgradeMode(installedDir, prebuiltNewBun, null, null)).toBe("full_stack");
  });

  test("POST /api/system/reload-build-meta refreshes live daemon buildMeta with 0ms restart", async () => {
    const root = makeTempDir("anna-reload-meta-http-");
    const homeDir = join(root, "home");
    const installedDir = join(root, "installed");
    const prebuiltDir = join(root, "prebuilt");
    const fakeRepo = join(root, "repo");
    mkdirSync(homeDir, { recursive: true });
    mkdirSync(fakeRepo, { recursive: true });

    const installedMetaPath = writePortableFixture(installedDir, {
      commit: "111aaaa",
      bundleContent: "ui-v1",
      annadContent: "daemon-v1",
      sourceRepoPath: fakeRepo,
      installDir: installedDir,
    });
    writePortableFixture(prebuiltDir, {
      commit: "222bbbb",
      bundleContent: "ui-v2",
      annadContent: "daemon-v1",
      sourceRepoPath: fakeRepo,
      installDir: installedDir,
    });

    const prevDevEnv = process.env.ANNA_DEV_MODE;
    delete process.env.ANNA_DEV_MODE;

    try {
      const daemon = new AnnaDaemon({
        annaHome: homeDir,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
        buildMetaPath: installedMetaPath,
        prebuiltDir,
      });
      daemons.push(daemon);
      const started = await daemon.start();

      // Unauthorized request rejected
      const unauth = await fetch(`${started.httpUrl}/api/system/reload-build-meta`, {
        method: "POST",
      });
      expect(unauth.status).toBe(401);

      // Update installed build-meta.json on disk (simulating UI-only robocopy)
      writePortableFixture(installedDir, {
        commit: "222bbbb",
        bundleContent: "ui-v2",
        annadContent: "daemon-v1",
        sourceRepoPath: fakeRepo,
        installDir: installedDir,
      });

      const res = await fetch(`${started.httpUrl}/api/system/reload-build-meta`, {
        method: "POST",
        headers: { Authorization: `Bearer ${started.token}` },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        status: { currentCommit: string; available: boolean; upgradeMode?: string };
      };
      expect(body.ok).toBe(true);
      expect(body.status.currentCommit).toBe("222bbbb");
      expect(body.status.available).toBe(false);
    } finally {
      if (prevDevEnv === undefined) delete process.env.ANNA_DEV_MODE;
      else process.env.ANNA_DEV_MODE = prevDevEnv;
    }
  });

  test(
    "system.hello returns in-flight activeStreams on both full_snapshot & delta_replay and clears on turn completion",
    async () => {
    const root = makeTempDir("anna-active-streams-");
    const homeDir = join(root, "home");
    mkdirSync(homeDir, { recursive: true });

    const daemon = new AnnaDaemon({
      annaHome: homeDir,
      port: 0,
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
    });
    daemons.push(daemon);
    await daemon.start();

    // Seed at least one journal seq so delta_replay is eligible (canReplayFrom requires lastSeqId > 0)
    daemon.journal.append({ type: "system.breakerChanged", payload: { breakerActive: false } });

    // Simulate a mid-turn stream emitted while UI was detached/restarting
    daemon.coalescer.pushChatDelta({
      channel: "anna",
      turnId: "turn_mid_1",
      senderName: "ANNA",
      textDelta: "First half of streaming answer... ",
    });
    daemon.coalescer.pushChatDelta({
      channel: "anna",
      turnId: "turn_mid_1",
      senderName: "ANNA",
      textDelta: "still typing",
    });
    daemon.coalescer.flushNow();

    const callHello = async (params: Record<string, unknown>) => {
      const resp = await daemon.rpcRouter.dispatchRaw(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "system.hello", params }),
        { clientId: "test-desktop", principal: { role: "local_owner", source: "local_ws" } },
      );
      if ("error" in resp) throw new Error(resp.error.message);
      return resp.result as {
        syncMode: string;
        currentSeqId: number;
        instanceId: string;
        snapshot?: { activeStreams?: Array<Record<string, unknown>> };
        activeStreams?: Array<Record<string, unknown>>;
      };
    };

    // 1) Brand-new ANNA.exe connects -> full_snapshot carries activeStreams prefix
    const fullHello = await callHello({
      clientName: "anna-desktop-nsh",
      clientVersion: "0.1.0",
      lastSeqId: 0,
    });
    expect(fullHello.syncMode).toBe("full_snapshot");
    expect(fullHello.snapshot?.activeStreams?.length).toBe(1);
    expect(fullHello.snapshot?.activeStreams?.[0]).toMatchObject({
      channel: "anna",
      turnId: "turn_mid_1",
      senderName: "ANNA",
      text: "First half of streaming answer... still typing",
    });

    // 2) Same-instance reconnect -> delta_replay also carries activeStreams
    const deltaHello = await callHello({
      clientName: "anna-desktop-nsh",
      clientVersion: "0.1.0",
      lastSeqId: fullHello.currentSeqId,
      lastInstanceId: fullHello.instanceId,
    });
    expect(deltaHello.syncMode).toBe("delta_replay");
    expect(deltaHello.activeStreams?.length).toBe(1);
    expect(deltaHello.activeStreams?.[0]?.text).toBe("First half of streaming answer... still typing");

    // 3) Once turn finishes, activeStreams is cleared cleanly
    daemon.coalescer.clearTurnStreams("turn_mid_1");
    const afterDone = await callHello({
      clientName: "anna-desktop-nsh",
      clientVersion: "0.1.0",
      lastSeqId: 0,
    });
    expect(afterDone.snapshot?.activeStreams).toBeUndefined();
    },
    15_000,
  );

  test("POST /api/system/graceful-stop requires auth and invokes graceful shutdown hook", async () => {
    const root = makeTempDir("anna-graceful-stop-");
    const homeDir = join(root, "home");
    mkdirSync(homeDir, { recursive: true });

    let hookCalled = false;
    const daemon = new AnnaDaemon({
      annaHome: homeDir,
      port: 0,
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
      onShutdownAll: async () => {
        hookCalled = true;
        await daemon.stop();
      },
    });
    daemons.push(daemon);
    const started = await daemon.start();

    const unauth = await fetch(`${started.httpUrl}/api/system/graceful-stop`, { method: "POST" });
    expect(unauth.status).toBe(401);

    const okRes = await fetch(`${started.httpUrl}/api/system/graceful-stop`, {
      method: "POST",
      headers: { Authorization: `Bearer ${started.token}` },
    });
    expect(okRes.status).toBe(200);
    for (let i = 0; i < 30 && !hookCalled; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(hookCalled).toBe(true);
  });

  test("UpdateService when_idle queues full_stack upgrade while turns are active and auto-triggers on idle; ui_only runs immediately", async () => {
    const root = makeTempDir("anna-when-idle-");
    const installedDir = join(root, "installed");
    const prebuiltUiOnly = join(root, "prebuilt-ui");
    const prebuiltFullStack = join(root, "prebuilt-full");
    const fakeRepo = join(root, "repo");
    mkdirSync(join(fakeRepo, "scripts"), { recursive: true });
    writeFileSync(join(fakeRepo, "scripts", "upgrade-portable.ps1"), "# stub\n");

    const installedMetaPath = writePortableFixture(installedDir, {
      commit: "aaa1111",
      bundleContent: "ui-v1",
      annadContent: "daemon-v1",
      sourceRepoPath: fakeRepo,
      installDir: installedDir,
    });
    writePortableFixture(prebuiltUiOnly, {
      commit: "bbb2222",
      bundleContent: "ui-v2",
      annadContent: "daemon-v1",
      sourceRepoPath: fakeRepo,
      installDir: installedDir,
    });
    writePortableFixture(prebuiltFullStack, {
      commit: "ccc3333",
      bundleContent: "ui-v2",
      annadContent: "daemon-v2-changed",
      sourceRepoPath: fakeRepo,
      installDir: installedDir,
    });

    const prevDevEnv = process.env.ANNA_DEV_MODE;
    delete process.env.ANNA_DEV_MODE;
    const sqlite = new AnnaSqlite(":memory:");
    const journal = new EventJournal(sqlite);

    try {
      // 1) ui_only with activeTurns = 2 -> launches immediately (daemon untouched)
      let uiSpawns = 0;
      const uiSvc = new UpdateService({
        journal,
        buildMetaPath: installedMetaPath,
        prebuiltDir: prebuiltUiOnly,
        getActiveTurnCount: () => 2,
        spawnUpgrade: () => {
          uiSpawns += 1;
        },
      });
      const uiRes = uiSvc.triggerUpdate({ applyMode: "when_idle" });
      expect(uiRes.started).toBe(true);
      expect(uiRes.queuedUntilIdle).toBe(false);
      expect(uiRes.upgradeMode).toBe("ui_only");
      expect(uiSpawns).toBe(1);

      // 2) full_stack with activeTurns = 2 -> queues & sets drain barrier until idle
      let activeTurns = 2;
      let barrierActive = false;
      let fullSpawns = 0;
      const fullSvc = new UpdateService({
        journal,
        buildMetaPath: installedMetaPath,
        prebuiltDir: prebuiltFullStack,
        getActiveTurnCount: () => activeTurns,
        onDrainBarrierChanged: (active) => {
          barrierActive = active;
        },
        spawnUpgrade: () => {
          fullSpawns += 1;
        },
      });

      const queuedRes = fullSvc.triggerUpdate({ applyMode: "when_idle" });
      expect(queuedRes.started).toBe(true);
      expect(queuedRes.queuedUntilIdle).toBe(true);
      expect(queuedRes.activeTurnCount).toBe(2);
      expect(queuedRes.upgradeMode).toBe("full_stack");
      expect(fullSpawns).toBe(0);
      expect(barrierActive).toBe(true);
      expect(fullSvc.isQueuedUntilIdle()).toBe(true);

      // Dropping from 2 -> 1 active turn must NOT launch yet
      activeTurns = 1;
      expect(fullSvc.onActivityIdleCheck()).toBe(false);
      expect(fullSpawns).toBe(0);

      // Dropping to 0 active turns MUST auto-launch immediately
      activeTurns = 0;
      expect(fullSvc.onActivityIdleCheck()).toBe(true);
      expect(fullSpawns).toBe(1);
      expect(fullSvc.isQueuedUntilIdle()).toBe(false);

      // 3) immediate applyMode overrides activeTurns > 0
      let immSpawns = 0;
      const immSvc = new UpdateService({
        journal,
        buildMetaPath: installedMetaPath,
        prebuiltDir: prebuiltFullStack,
        getActiveTurnCount: () => 3,
        spawnUpgrade: () => {
          immSpawns += 1;
        },
      });
      const immRes = immSvc.triggerUpdate({ applyMode: "immediate" });
      expect(immRes.started).toBe(true);
      expect(immRes.queuedUntilIdle).toBe(false);
      expect(immSpawns).toBe(1);
    } finally {
      sqlite.close();
      if (prevDevEnv === undefined) delete process.env.ANNA_DEV_MODE;
      else process.env.ANNA_DEV_MODE = prevDevEnv;
    }
  });

  test("UpdateService mode ('immediate' | 'idle') queues while busy, runs immediately when idle, and immediate breaks an existing idle queue", async () => {
    const root = makeTempDir("anna-dual-mode-update-");
    const installedDir = join(root, "installed");
    const prebuiltUiOnly = join(root, "prebuilt-ui");
    const prebuiltFullStack = join(root, "prebuilt-full");
    const fakeRepo = join(root, "repo");
    const homeDir = join(root, "home");
    mkdirSync(join(fakeRepo, "scripts"), { recursive: true });
    mkdirSync(homeDir, { recursive: true });
    writeFileSync(join(fakeRepo, "scripts", "upgrade-portable.ps1"), "# stub\n");

    const installedMetaPath = writePortableFixture(installedDir, {
      commit: "aaa1111",
      bundleContent: "ui-v1",
      annadContent: "daemon-v1",
      sourceRepoPath: fakeRepo,
      installDir: installedDir,
    });
    writePortableFixture(prebuiltUiOnly, {
      commit: "bbb2222",
      bundleContent: "ui-v2",
      annadContent: "daemon-v1",
      sourceRepoPath: fakeRepo,
      installDir: installedDir,
    });
    writePortableFixture(prebuiltFullStack, {
      commit: "ccc3333",
      bundleContent: "ui-v2",
      annadContent: "daemon-v2-changed",
      sourceRepoPath: fakeRepo,
      installDir: installedDir,
    });

    const prevDevEnv = process.env.ANNA_DEV_MODE;
    delete process.env.ANNA_DEV_MODE;
    const sqlite = new AnnaSqlite(":memory:");
    const journal = new EventJournal(sqlite);

    try {
      // 1) Explicit mode: "idle" queues even for ui_only when turns > 0, then auto-runs & releases barrier on idle
      let uiActive = 1;
      let uiBarrier = false;
      let uiSpawns = 0;
      const uiIdleSvc = new UpdateService({
        journal,
        buildMetaPath: installedMetaPath,
        prebuiltDir: prebuiltUiOnly,
        getActiveTurnCount: () => uiActive,
        onDrainBarrierChanged: (active) => {
          uiBarrier = active;
        },
        spawnUpgrade: () => {
          uiSpawns += 1;
        },
      });
      const uiQueued = uiIdleSvc.triggerUpdate({ mode: "idle" });
      expect(uiQueued.started).toBe(true);
      expect(uiQueued.queuedUntilIdle).toBe(true);
      expect(uiQueued.reason).toBe("queued_until_idle");
      expect(uiSpawns).toBe(0);
      expect(uiBarrier).toBe(true);
      expect(uiIdleSvc.isQueuedUntilIdle()).toBe(true);

      uiActive = 0;
      expect(uiIdleSvc.onActivityIdleCheck()).toBe(true);
      expect(uiSpawns).toBe(1);
      expect(uiIdleSvc.isQueuedUntilIdle()).toBe(false);
      expect(uiBarrier).toBe(false);

      // 2) mode: "idle" with 0 active turns runs immediately without queuing
      let idleNowSpawns = 0;
      const idleNowSvc = new UpdateService({
        journal,
        buildMetaPath: installedMetaPath,
        prebuiltDir: prebuiltFullStack,
        getActiveTurnCount: () => 0,
        spawnUpgrade: () => {
          idleNowSpawns += 1;
        },
      });
      const idleNowRes = idleNowSvc.triggerUpdate({ mode: "idle" });
      expect(idleNowRes.started).toBe(true);
      expect(idleNowRes.queuedUntilIdle).toBe(false);
      expect(idleNowSpawns).toBe(1);

      // 3) Queued under mode: "idle", then overridden by mode: "immediate" -> immediately breaks queue and spawns once
      let breakSpawns = 0;
      let breakBarrier = false;
      const breakSvc = new UpdateService({
        journal,
        buildMetaPath: installedMetaPath,
        prebuiltDir: prebuiltFullStack,
        getActiveTurnCount: () => 2,
        onDrainBarrierChanged: (active) => {
          breakBarrier = active;
        },
        spawnUpgrade: () => {
          breakSpawns += 1;
        },
      });
      const firstIdle = breakSvc.triggerUpdate({ mode: "idle" });
      expect(firstIdle.queuedUntilIdle).toBe(true);
      expect(breakSpawns).toBe(0);
      expect(breakBarrier).toBe(true);
      expect(breakSvc.isQueuedUntilIdle()).toBe(true);

      const breakOut = breakSvc.triggerUpdate({ mode: "immediate" });
      expect(breakOut.started).toBe(true);
      expect(breakOut.queuedUntilIdle).toBe(false);
      expect(breakSpawns).toBe(1);
      expect(breakSvc.isQueuedUntilIdle()).toBe(false);
      const afterBreakStatus = await breakSvc.checkStatus(false);
      expect(afterBreakStatus.queuedUntilIdle).toBe(false);
      expect(afterBreakStatus.updating).toBe(true);

      // 4) JSON-RPC system.triggerUpdate accepts mode: "immediate" & mode: "idle"
      let rpcSpawns = 0;
      const daemon = new AnnaDaemon({
        annaHome: homeDir,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
        buildMetaPath: installedMetaPath,
        prebuiltDir: prebuiltFullStack,
        spawnUpgrade: () => {
          rpcSpawns += 1;
        },
      });
      daemons.push(daemon);
      await daemon.start();

      const cancelResp = await daemon.rpcRouter.dispatchRaw(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 98,
          method: "system.cancelQueuedUpdate",
          params: {},
        }),
        { clientId: "test-desktop", principal: { role: "local_owner", source: "local_ws" } },
      );
      expect("error" in cancelResp).toBe(false);
      if (!("error" in cancelResp)) {
        const res = cancelResp.result as { cancelled: boolean; queuedUntilIdle: boolean };
        expect(res.cancelled).toBe(false);
        expect(res.queuedUntilIdle).toBe(false);
      }

      const resp = await daemon.rpcRouter.dispatchRaw(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 99,
          method: "system.triggerUpdate",
          params: { mode: "immediate" },
        }),
        { clientId: "test-desktop", principal: { role: "local_owner", source: "local_ws" } },
      );
      expect("error" in resp).toBe(false);
      if (!("error" in resp)) {
        const res = resp.result as { started: boolean; queuedUntilIdle?: boolean };
        expect(res.started).toBe(true);
        expect(res.queuedUntilIdle).toBe(false);
      }
      expect(rpcSpawns).toBe(1);
    } finally {
      sqlite.close();
      if (prevDevEnv === undefined) delete process.env.ANNA_DEV_MODE;
      else process.env.ANNA_DEV_MODE = prevDevEnv;
    }
  });

  test("HttpWsGateway fixed-port retry absorbs transient EADDRINUSE handover and falls back only when permanently occupied", async () => {
    const root = makeTempDir("anna-port-retry-");
    const home1 = join(root, "home1");
    const home2 = join(root, "home2");
    mkdirSync(home1, { recursive: true });
    mkdirSync(home2, { recursive: true });

    // Grab a free port via a temporary server simulating the exiting predecessor daemon
    const blocker = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("old"),
    });
    const fixedPort = blocker.port!;

    // Case A: blocker stays held permanently -> falls back after bounded retries (2 × 20ms)
    const daemonFallback = new AnnaDaemon({
      annaHome: home1,
      port: fixedPort,
      portRetryAttempts: 2,
      portRetryDelayMs: 20,
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
    });
    daemons.push(daemonFallback);
    const fallbackInfo = daemonFallback.start();
    expect(fallbackInfo.port).not.toBe(fixedPort);
    expect(fallbackInfo.port).toBeGreaterThan(0);

    // Case B: blocker releases shortly after retry begins -> retries succeed on the exact fixedPort!
    // Spawn a tiny helper subprocess that releases the port after 120ms (since Atomics.wait blocks main thread)
    blocker.stop(true);
    const holderScript = `
      const s = Bun.serve({ hostname: "127.0.0.1", port: ${fixedPort}, fetch: () => new Response("old") });
      console.log("HELD:" + s.port);
      setTimeout(() => { s.stop(true); process.exit(0); }, 150);
    `;
    const holder = Bun.spawn([process.execPath, "-e", holderScript], {
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    });
    // Wait until child actually holds the port
    const r = holder.stdout.getReader();
    const dec = new TextDecoder();
    let out = "";
    while (!out.includes("HELD:")) {
      const chunk = await r.read();
      if (chunk.done) break;
      out += dec.decode(chunk.value, { stream: true });
    }
    r.releaseLock();

    const daemonRecovered = new AnnaDaemon({
      annaHome: home2,
      port: fixedPort,
      portRetryAttempts: 20,
      portRetryDelayMs: 30,
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
    });
    daemons.push(daemonRecovered);
    const recoveredInfo = daemonRecovered.start();
    await holder.exited;
    expect(recoveredInfo.port).toBe(fixedPort);
  }, 15_000);
});
