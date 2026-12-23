import { expect, test } from "nsh/test";
import { createAnnaClient, createAnnaStore } from "./annaClient";
import {
  buildDaemonLaunchArgs,
  createDaemonRespawnWatchdog,
  DAEMON_LOCK_ACTIVE_FRESHNESS_MS,
  DAEMON_RESPAWN_COOLDOWN_MS,
  DAEMON_RESPAWN_MAX_COOLDOWN_MS,
  isDaemonLockActive,
} from "./daemonLauncher";
import type { AnnaClient, DaemonConnectionState } from "./types";

/** Minimal controllable WebSocket double: tests decide when each socket opens / closes. */
class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  sent: string[] = [];
  onopen: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  constructor(public readonly url: string) {
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    if (this.readyState === FakeSocket.CLOSED) return;
    this.readyState = FakeSocket.CLOSED;
    // Real sockets fire onclose asynchronously, after the caller already moved on.
    setTimeout(() => this.onclose?.(), 0);
  }
  serverOpen() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
  serverDrop() {
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.();
  }
}

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

function withFakeWebSocket<T>(fn: () => Promise<T>): Promise<T> {
  const g = globalThis as unknown as { WebSocket: unknown };
  const original = g.WebSocket;
  FakeSocket.instances = [];
  g.WebSocket = FakeSocket;
  return fn().finally(() => {
    g.WebSocket = original;
  });
}

test("annaClient: a retired socket's late onclose never clobbers the new connection", async () => {
  await withFakeWebSocket(async () => {
    const client = createAnnaClient({ wsUrl: "ws://127.0.0.1:1/ws", token: "t", connectTimeoutMs: 1000 });
    const states: DaemonConnectionState[] = [];
    const onState = (s: DaemonConnectionState) => states.push(s);

    const first = client.connect(onState);
    await tick();
    FakeSocket.instances[0]!.serverOpen();
    expect(await first).toBe("connected");

    // Manual reconnect: old socket is retired, its async onclose fires after the new one is live.
    const second = client.connect(onState);
    await tick();
    FakeSocket.instances[1]!.serverOpen();
    expect(await second).toBe("connected");
    await tick(20);

    expect(states[states.length - 1]).toBe("connected");
    expect(states.filter((s) => s === "mock").length).toBe(0);
    // New socket is still usable for RPC.
    expect(client.sendRpc("system.ping", {})).toBe(true);
    expect(FakeSocket.instances[1]!.sent.length).toBe(1);
    client.disconnect();
  });
});

test("annaClient: mid-session drop reports mock exactly once; intentional disconnect reports nothing", async () => {
  await withFakeWebSocket(async () => {
    const client = createAnnaClient({ wsUrl: "ws://127.0.0.1:1/ws", token: "t", connectTimeoutMs: 1000 });
    const states: DaemonConnectionState[] = [];
    const p = client.connect((s) => states.push(s));
    await tick();
    FakeSocket.instances[0]!.serverOpen();
    await p;

    const pending = client.callRpc("system.hello", {}, 5000).catch((e: Error) => e.message);
    FakeSocket.instances[0]!.onerror?.();
    FakeSocket.instances[0]!.serverDrop();
    expect(await pending).toBe("WebSocket error");
    expect(states.filter((s) => s === "mock").length).toBe(1);

    const states2: DaemonConnectionState[] = [];
    const p2 = client.connect((s) => states2.push(s));
    await tick();
    FakeSocket.instances[1]!.serverOpen();
    await p2;
    client.disconnect();
    await tick(20);
    expect(states2).toEqual(["connecting", "connected"]);
  });
});

test("annad auto-respawn watchdog: triggers respawn on consecutive offline failures + failed health probe, enforces cooldown & single-flight lock", async () => {
  // 1. Unit test the standalone watchdog: health probe alive skips spawn; dead triggers spawn;
  //    concurrent calls share single in-flight promise; cooldown suppresses immediate re-spawn.
  let fakeNow = 10_000;
  let daemonAlive = true;
  let spawnCalls = 0;
  let releaseSpawn: (() => void) | null = null;
  const finishSpawn = () => {
    const fn = releaseSpawn;
    releaseSpawn = null;
    if (fn) fn();
  };

  const watchdog = createDaemonRespawnWatchdog({
    cooldownMs: DAEMON_RESPAWN_COOLDOWN_MS,
    now: () => fakeNow,
    isEligible: () => true,
    probeHealth: async () => daemonAlive,
    spawnDaemon: () => {
      spawnCalls += 1;
      return new Promise<boolean>((resolve) => {
        releaseSpawn = () => resolve(true);
      });
    },
  });

  // Alive health probe -> no respawn
  expect(await watchdog.ensureDaemonRunning()).toBe(false);
  expect(spawnCalls).toBe(0);

  // Daemon dies -> concurrent calls collapse into a single spawn attempt (single-flight lock)
  daemonAlive = false;
  const firstAttempt = watchdog.ensureDaemonRunning();
  const concurrentAttempt = watchdog.ensureDaemonRunning();
  await tick();
  expect(spawnCalls).toBe(1);
  finishSpawn();
  expect(await firstAttempt).toBe(true);
  expect(await concurrentAttempt).toBe(true);

  // Within 5s cooldown -> debounced (skipped)
  fakeNow += DAEMON_RESPAWN_COOLDOWN_MS - 500;
  expect(await watchdog.ensureDaemonRunning()).toBe(false);
  expect(spawnCalls).toBe(1);

  // Past 5s cooldown -> allows next respawn
  fakeNow += 500;
  const secondAttempt = watchdog.ensureDaemonRunning();
  await tick();
  expect(spawnCalls).toBe(2);
  finishSpawn();
  expect(await secondAttempt).toBe(true);

  // 2. Store integration: 2 consecutive WS failures trigger respawn + immediate reconnect;
  //    subsequent failure within cooldown is debounced; manual retryBootConnection also triggers when past cooldown.
  let storeNow = 50_000;
  let storeRespawns = 0;
  let connectAttempts = 0;
  let lastErr: string | null = "ECONNREFUSED 127.0.0.1:48219";

  const offlineClient: AnnaClient = {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    getLastConnectError: () => lastErr,
    connect: async (onState) => {
      connectAttempts += 1;
      onState("connecting");
      onState("mock");
      return "mock";
    },
    disconnect: () => {},
    sendRpc: () => false,
    callRpc: () => Promise.reject(new Error("offline")),
    openInIde: async () => false,
    hookList: () => false,
    hookUpsert: () => false,
    hookDelete: () => false,
    hookToggle: () => false,
    hookTest: () => false,
    scheduleList: () => false,
    scheduleUpsert: () => false,
    scheduleDelete: () => false,
    scheduleToggle: () => false,
    scheduleRunNow: () => false,
    cliAccountStatus: () => false,
    cliLogin: () => false,
    cliLogout: () => false,
    cliSwitchAccount: () => false,
    cliAddAccount: () => false,
  };

  const store = createAnnaStore({
    client: offlineClient,
    demoMode: false,
    reconnectBaseDelayMs: 60_000, // keep scheduled auto-reconnect out of the way for deterministic checks
    respawnCooldownMs: DAEMON_RESPAWN_COOLDOWN_MS,
    respawnFailureThreshold: 2,
    now: () => storeNow,
    probeDaemonHealth: async () => false,
    ensureDaemonRunning: async () => {
      storeRespawns += 1;
      return true;
    },
  });

  // Failure #1 -> below threshold (2), no respawn yet
  store.connectDaemon();
  await tick(15);
  expect(connectAttempts).toBe(1);
  expect(storeRespawns).toBe(0);

  // Failure #2 -> reaches threshold (2) -> triggers respawn + immediate follow-up connect!
  store.connectDaemon();
  await tick(20);
  expect(storeRespawns).toBe(1);
  expect(connectAttempts).toBeGreaterThanOrEqual(3);

  // Failure #3 within cooldown -> debounced, no second respawn
  storeNow += 1000;
  store.connectDaemon();
  await tick(15);
  expect(storeRespawns).toBe(1);

  // Manual retryBootConnection after cooldown expires -> triggers respawn proactively
  storeNow += DAEMON_RESPAWN_COOLDOWN_MS;
  store.retryBootConnection();
  await tick(20);
  expect(storeRespawns).toBe(2);

  // Headless test sandbox error NEVER triggers respawn
  storeNow += DAEMON_RESPAWN_COOLDOWN_MS * 2;
  lastErr = 'ws://127.0.0.1:48219/ws: a test\'s app reaches the network only with `open(entry, { network: "live" })`';
  store.connectDaemon();
  await tick(15);
  expect(storeRespawns).toBe(2);

  store.disposeConnection();
});

test("annaClient: delta_replay auto-fetches ANNA history when empty and empty snapshot never clobbers loaded history", async () => {
  const rpcCalls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  let helloCount = 0;

  const noop = () => false;
  const mockClient: AnnaClient = {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    getLastConnectError: () => null,
    async connect(onState) {
      onState("connecting");
      onState("connected");
      return "connected";
    },
    disconnect() {},
    sendRpc() {
      return true;
    },
    async callRpc<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      rpcCalls.push({ method, params });
      if (method === "system.hello") {
        helloCount += 1;
        if (helloCount === 1) {
          // Reconnect returns delta_replay while local globalState().messages is still empty
          return {
            daemonVersion: "1.0.0",
            pid: 100,
            port: 48219,
            instanceId: "inst-1",
            currentSeqId: 42,
            syncMode: "delta_replay",
            missedEvents: [],
          } as T;
        }
        // Subsequent full_snapshot returns an empty recentAnnaMessages array
        return {
          daemonVersion: "1.0.0",
          pid: 100,
          port: 48219,
          instanceId: "inst-2",
          currentSeqId: 43,
          syncMode: "full_snapshot",
          snapshot: {
            systemState: { annaCliDriver: "claude", globalMemoryVersion: 1 },
            recentAnnaMessages: [],
            projects: [],
            pendingDecisions: [],
            cliSupply: [],
            globalMemory: [],
            botGroups: [],
          },
        } as T;
      }
      if (method === "chat.history") {
        return {
          messages: [
            {
              id: "anna-hist-1",
              seqId: 10,
              channel: "anna",
              senderKind: "human",
              senderName: "YOU",
              contentMd: "重启前的历史消息",
              createdAt: 10_000,
            },
            {
              id: "anna-hist-2",
              seqId: 11,
              channel: "anna",
              senderKind: "anna",
              senderName: "ANNA",
              contentMd: "历史回复已恢复",
              createdAt: 11_000,
            },
          ],
          hasMore: false,
        } as T;
      }
      return {} as T;
    },
    openInIde: async () => false,
    hookList: noop,
    hookUpsert: noop,
    hookDelete: noop,
    hookToggle: noop,
    hookTest: noop,
    scheduleList: noop,
    scheduleUpsert: noop,
    scheduleDelete: noop,
    scheduleToggle: noop,
    scheduleRunNow: noop,
    cliAccountStatus: noop,
    cliLogin: noop,
    cliLogout: noop,
    cliSwitchAccount: noop,
    cliAddAccount: noop,
  };

  const store = createAnnaStore({
    client: mockClient,
    demoMode: false,
    reconnectBaseDelayMs: 60_000,
    bootProvidersMaxWaitMs: 0,
  });

  // 1. First connect returns delta_replay with empty globalState -> MUST auto-fetch chat.history
  store.connectDaemon();
  await tick(30);
  expect(rpcCalls.some((c) => c.method === "chat.history" && c.params?.channel === "anna")).toBe(true);
  expect(store.globalState().messages.map((m) => m.text)).toEqual([
    "重启前的历史消息",
    "历史回复已恢复",
  ]);

  // 2. Second connect returns full_snapshot with recentAnnaMessages: [] -> MUST NOT wipe loaded history
  store.connectDaemon();
  await tick(30);
  expect(store.globalState().messages.length).toBe(2);
  expect(store.globalState().messages[0]?.text).toBe("重启前的历史消息");

  store.disposeConnection();
});

test("daemonLauncher: self-heal goes through the detached launcher; failed respawns back off exponentially", async () => {
  // `--detach`: annad re-creates itself outside nsh's KILL_ON_JOB_CLOSE job with the full env.
  expect(buildDaemonLaunchArgs("C:\\Programs\\ANNA\\nsh\\annad.js")).toEqual([
    "--smol",
    "run",
    "C:\\Programs\\ANNA\\nsh\\annad.js",
    "--detach",
  ]);

  let fakeNow = 0;
  let alive = false;
  let spawns = 0;
  const watchdog = createDaemonRespawnWatchdog({
    cooldownMs: DAEMON_RESPAWN_COOLDOWN_MS,
    now: () => fakeNow,
    isEligible: () => true,
    probeHealth: async () => alive,
    spawnDaemon: async () => {
      spawns += 1;
      return true;
    },
  });

  // Respawns that never bring the daemon back: 5s, 10s, 20s, 40s, then capped at 60s.
  const expected = [5_000, 10_000, 20_000, 40_000, 60_000, 60_000];
  expect(await watchdog.ensureDaemonRunning()).toBe(true);
  for (const wait of expected) {
    expect(watchdog.currentCooldownMs()).toBe(Math.min(wait, DAEMON_RESPAWN_MAX_COOLDOWN_MS));
    fakeNow += wait - 1;
    expect(await watchdog.ensureDaemonRunning()).toBe(false); // still cooling down
    fakeNow += 1;
    expect(await watchdog.ensureDaemonRunning()).toBe(true);
  }
  expect(spawns).toBe(expected.length + 1);

  // A healthy probe (slow handshake, live daemon) ends the streak and never spawns over it.
  alive = true;
  fakeNow += 60_000;
  expect(await watchdog.ensureDaemonRunning()).toBe(false);
  expect(watchdog.currentCooldownMs()).toBe(DAEMON_RESPAWN_COOLDOWN_MS);

  // reset() (connected / manual retry) clears cooldown + backoff.
  alive = false;
  watchdog.reset();
  expect(await watchdog.ensureDaemonRunning()).toBe(true);
  expect(spawns).toBe(expected.length + 2);
});

test("C-286: watchdog honors fresh annad.lock (starting/running) to block duplicate WMI spawn", async () => {
  const nowMs = 1_700_000_000_000;
  // Fresh starting lock (t=1.5s) -> active
  expect(
    isDaemonLockActive(
      { pid: 4321, state: "starting", acquiredAt: nowMs - 1_500, heartbeatAt: nowMs - 1_500 },
      nowMs,
    ),
  ).toBe(true);
  // Stale lock beyond freshness window -> inactive (self-heal allowed)
  expect(
    isDaemonLockActive(
      {
        pid: 4321,
        state: "starting",
        acquiredAt: nowMs - DAEMON_LOCK_ACTIVE_FRESHNESS_MS - 500,
        heartbeatAt: nowMs - DAEMON_LOCK_ACTIVE_FRESHNESS_MS - 500,
      },
      nowMs,
    ),
  ).toBe(false);
  expect(isDaemonLockActive(null, nowMs)).toBe(false);

  let lockHeld = true;
  let healthCalls = 0;
  let spawnCalls = 0;
  const watchdog = createDaemonRespawnWatchdog({
    isEligible: () => true,
    hasActiveLock: async () => lockHeld,
    probeHealth: async () => {
      healthCalls += 1;
      return false;
    },
    spawnDaemon: async () => {
      spawnCalls += 1;
      return true;
    },
  });

  // While annad.lock is fresh, watchdog skips BOTH health probe and WMI spawn without penalizing cooldown
  expect(await watchdog.ensureDaemonRunning()).toBe(false);
  expect(healthCalls).toBe(0);
  expect(spawnCalls).toBe(0);

  // Once lock is gone / stale, watchdog probes and respawns immediately
  lockHeld = false;
  expect(await watchdog.ensureDaemonRunning()).toBe(true);
  expect(healthCalls).toBe(1);
  expect(spawnCalls).toBe(1);
});
