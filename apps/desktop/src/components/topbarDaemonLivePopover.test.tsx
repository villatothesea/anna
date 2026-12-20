import { expect, open, test } from "nsh/test";
import { createAnnaStore } from "../client/annaClient";
import type { AnnaClient, DaemonConnectionState } from "../client/types";

const tick = (ms = 10) => new Promise<void>((r) => setTimeout(r, ms));

test("Store refreshDaemonStatus & Strategy A requestDaemonHotRestart: in-place status refresh without WS teardown, offline cooldown reset, N>0 confirmation, smooth restart & 1-click resume", async () => {
  const noop = () => false;
  let daemonAlive = true;
  let currentPid = 1001;
  let instanceSeq = 1;
  let runningCount = 2;
  let interruptedCount = 0;
  let disconnectCount = 0;
  let connectCount = 0;
  let respawnCalls = 0;
  const rpcLog: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const stateHistory: DaemonConnectionState[] = [];

  const mockClient: AnnaClient = {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    getLastConnectError: () => (daemonAlive ? null : "ECONNREFUSED 127.0.0.1:48219"),
    async connect(onState) {
      connectCount += 1;
      onState("connecting");
      stateHistory.push("connecting");
      if (!daemonAlive) {
        onState("mock");
        stateHistory.push("mock");
        return "mock";
      }
      onState("connected");
      stateHistory.push("connected");
      return "connected";
    },
    disconnect() {
      disconnectCount += 1;
    },
    sendRpc: () => true,
    async callRpc<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      if (!daemonAlive) {
        throw new Error("WebSocket closed");
      }
      rpcLog.push({ method, params });
      if (method === "system.hello") {
        return {
          daemonVersion: "1.0.0",
          pid: currentPid,
          port: 48219,
          instanceId: `inst-${instanceSeq}`,
          currentSeqId: 50 + instanceSeq,
          syncMode: "full_snapshot",
          snapshot: {
            systemState: { annaCliDriver: "antigravity", globalMemoryVersion: 1 },
            recentAnnaMessages: [],
            projects: [],
            pendingDecisions: [],
            cliSupply: [],
            globalMemory: [],
            botGroups: [],
          },
        } as T;
      }
      if (method === "system.status") {
        return {
          pid: currentPid,
          port: 48219,
          uptimeMs: 42_000,
          sqliteWalSeq: 55,
          activeProcesses: runningCount,
          mcpToolsCount: 31,
          breakerActive: false,
          totalCostUsd: 0.12,
          version: "1.0.0",
          host: "127.0.0.1",
          httpUrl: "http://127.0.0.1:48219",
          wsUrl: "ws://127.0.0.1:48219/ws",
          mcpHealthy: true,
          mcpActiveSessions: 3,
          mcpHandshakedSessions: 3,
          warmAcpSessions: 2,
          runningWorkersCount: runningCount,
          runningWorkers:
            runningCount > 0
              ? [
                  {
                    id: "sa-1",
                    code: "WORKER-1",
                    projectId: "p-1",
                    projectName: "ANNA",
                    taskTitle: "Fix MCP bridge",
                    cliDriver: "antigravity",
                  },
                  {
                    id: "sa-2",
                    code: "WORKER-2",
                    projectId: "p-1",
                    projectName: "ANNA",
                    taskTitle: "Polish TopBar",
                    cliDriver: "claude",
                  },
                ].slice(0, runningCount)
              : [],
          interruptedWorkersCount: interruptedCount,
          interruptedWorkers:
            interruptedCount > 0
              ? [
                  {
                    id: "sa-1",
                    code: "WORKER-1",
                    projectId: "p-1",
                    projectName: "ANNA",
                    taskTitle: "Fix MCP bridge",
                    cliDriver: "antigravity",
                    interruptedAt: 1700000000000,
                  },
                  {
                    id: "sa-2",
                    code: "WORKER-2",
                    projectId: "p-1",
                    projectName: "ANNA",
                    taskTitle: "Polish TopBar",
                    cliDriver: "claude",
                    interruptedAt: 1700000000000,
                  },
                ].slice(0, interruptedCount)
              : [],
        } as T;
      }
      if (method === "system.hotRestart") {
        const confirmed = Boolean(params?.confirmInterruptRunning);
        if (runningCount > 0 && !confirmed) {
          return {
            status: "confirmation_required",
            previousPid: currentPid,
            port: 48219,
            runningWorkersCount: runningCount,
            runningWorkers: [
              {
                id: "sa-1",
                code: "WORKER-1",
                projectId: "p-1",
                projectName: "ANNA",
                taskTitle: "Fix MCP bridge",
                cliDriver: "antigravity",
              },
              {
                id: "sa-2",
                code: "WORKER-2",
                projectId: "p-1",
                projectName: "ANNA",
                taskTitle: "Polish TopBar",
                cliDriver: "claude",
              },
            ],
            interruptedWorkersCount: 0,
            interruptedWorkerIds: [],
          } as T;
        }
        const prevPid = currentPid;
        interruptedCount = runningCount;
        runningCount = 0;
        return {
          status: "restarting",
          previousPid: prevPid,
          port: 48219,
          runningWorkersCount: interruptedCount,
          runningWorkers: [],
          interruptedWorkersCount: interruptedCount,
          interruptedWorkerIds: ["sa-1", "sa-2"],
        } as T;
      }
      if (method === "system.resumeInterruptedWorkers") {
        const resumed = interruptedCount;
        runningCount = resumed;
        interruptedCount = 0;
        return {
          resumedCount: resumed,
          resumedWorkerIds: ["sa-1", "sa-2"],
          subAgents: [],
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

  let observedRestartingDuringWait = false;
  const observedPrevPids: Array<number | null | undefined> = [];
  const store = createAnnaStore({
    client: mockClient,
    demoMode: false,
    bootProvidersMaxWaitMs: 0,
    reconnectBaseDelayMs: 60_000,
    respawnCooldownMs: 30_000,
    probeDaemonHealth: async () => daemonAlive,
    ensureDaemonRunning: async () => {
      respawnCalls += 1;
      daemonAlive = true;
      return true;
    },
    waitForHotRestartReady: async (prevPid) => {
      observedRestartingDuringWait = store.daemonRestarting();
      observedPrevPids.push(prevPid);
      currentPid = (prevPid ?? 1001) + 1001;
      instanceSeq += 1;
      await tick(20);
      return true;
    },
  });

  // 1. Initial connect
  await store.connectDaemon();
  await tick(20);
  expect(store.connectionState()).toBe("connected");
  const connectsBeforeRefresh = connectCount;
  const disconnectsBeforeRefresh = disconnectCount;
  const statusCallsBefore = rpcLog.filter((c) => c.method === "system.status").length;

  // 2. Concurrent refreshDaemonStatus clicks share 1 single-flight RPC and NEVER tear down active WS!
  const [r1, r2] = await Promise.all([store.refreshDaemonStatus(), store.refreshDaemonStatus()]);
  expect(r1).toBe(true);
  expect(r2).toBe(true);
  expect(connectCount).toBe(connectsBeforeRefresh);
  expect(disconnectCount).toBe(disconnectsBeforeRefresh);
  expect(store.connectionState()).toBe("connected");
  expect(rpcLog.filter((c) => c.method === "system.status").length).toBe(statusCallsBefore + 1);
  expect(store.daemonStatus()?.pid).toBe(1001);
  expect(store.daemonStatus()?.mcpHealthy).toBe(true);
  expect(store.daemonRunningWorkers().length).toBe(2);
  expect(store.daemonFeedback()?.kind).toBe("ok");

  // 3. Strategy A hot restart with N=2 running Workers -> confirmation_required first
  const checkRes = await store.requestDaemonHotRestart({ confirmInterruptRunning: false });
  expect(checkRes?.status).toBe("confirmation_required");
  expect(checkRes?.runningWorkersCount).toBe(2);
  expect(store.daemonRestarting()).toBe(false);
  expect(store.connectionState()).toBe("connected");

  // 4. Confirmed Strategy A hot restart -> transitions smoothly to new PID 2002 without exiting app
  const restartRes = await store.requestDaemonHotRestart({ confirmInterruptRunning: true });
  expect(restartRes?.status).toBe("restarting");
  expect(observedRestartingDuringWait).toBe(true);
  expect(store.daemonRestarting()).toBe(false);
  expect(store.connectionState()).toBe("connected");
  expect(store.daemonInfo()?.pid).toBe(2002);
  expect(store.daemonStatus()?.pid).toBe(2002);
  expect(store.daemonRunningWorkers().length).toBe(0);
  expect(store.daemonInterruptedWorkers().length).toBe(2);
  expect(store.daemonFeedback()?.kind).toBe("ok");

  // 5. One-click resume restores the 2 interrupted Workers
  const resumedCount = await store.resumeInterruptedWorkers();
  expect(resumedCount).toBe(2);
  expect(store.daemonInterruptedWorkers().length).toBe(0);
  expect(store.daemonRunningWorkers().length).toBe(2);

  // 6. Offline manual refresh resets watchdog cooldown and respawns cleanly
  daemonAlive = false;
  store.client.disconnect();
  const recoveredConnect = await store.refreshDaemonStatus();
  expect(recoveredConnect).toBe(true);
  expect(respawnCalls).toBe(1);
  expect(store.connectionState()).toBe("connected");

  // 7. When N === 0 running Workers, requestDaemonHotRestart executes directly without confirmation_required
  runningCount = 0;
  interruptedCount = 0;
  await store.refreshDaemonStatus();
  expect(store.daemonRunningWorkers().length).toBe(0);
  const directRestart = await store.requestDaemonHotRestart({ confirmInterruptRunning: false });
  expect(directRestart?.status).toBe("restarting");
  expect(observedPrevPids).toEqual([1001, 2002]);
  expect(store.daemonStatus()?.pid).toBe(3003);
  expect(store.connectionState()).toBe("connected");
  expect(store.daemonFeedback()?.kind).toBe("ok");

  store.disposeConnection();

  // 8. Unrecoverable offline refresh surfaces explicit error feedback instead of failing silently
  const deadStore = createAnnaStore({
    client: mockClient,
    demoMode: false,
    bootProvidersMaxWaitMs: 0,
    reconnectBaseDelayMs: 60_000,
    probeDaemonHealth: async () => false,
    ensureDaemonRunning: async () => false,
  });
  daemonAlive = false;
  const deadRefresh = await deadStore.refreshDaemonStatus();
  expect(deadRefresh).toBe(false);
  expect(deadStore.daemonFeedback()?.kind).toBe("error");
  expect(deadStore.daemonFeedback()?.text).toContain("刷新失败");
  deadStore.disposeConnection();
});

test("TopBar LIVE capsule popover UI: displays real-time PID/endpoint/MCP health/Workers, refreshes reliably, and runs Strategy A confirmation + 1-click resume", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // Capsule sits directly to the left of the Moon theme toggle button
  const daemonCapsule = app.layout("id:topbar-daemon");
  const moonBtn = app.layout("id:topbar-theme-toggle");
  expect(daemonCapsule).not.toBeNull();
  expect(moonBtn).not.toBeNull();
  expect(daemonCapsule!.x).toBeLessThan(moonBtn!.x);

  // 1. Open LIVE popover
  expect(app.layout("id:topbar-daemon-popover")).toBeNull();
  await app.press("id:topbar-daemon");
  const popover = app.layout("id:topbar-daemon-popover");
  expect(popover).not.toBeNull();
  expect(app.layout("id:daemon-live-row-state")).not.toBeNull();
  expect(app.layout("id:modal-daemon-row-rpc-gateway")).not.toBeNull();
  expect(app.layout("id:daemon-live-row-mcp")).not.toBeNull();
  expect(app.layout("id:daemon-live-row-workers")).not.toBeNull();

  const joinedInitial = app.texts().join("\n");
  expect(joinedInitial).toContain("31");
  expect(joinedInitial).toContain("个运行中");

  // 2. Click Refresh Status -> shows crisp success feedback without closing popover
  await app.press("id:daemon-live-refresh-btn");
  await app.wait(50);
  expect(app.layout("id:daemon-live-feedback")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("状态已刷新");

  // 3. Demo workspace has running Worker(s) -> clicking Hot Restart opens Strategy A confirmation card
  await app.press("id:daemon-live-restart-btn");
  expect(app.layout("id:daemon-live-confirm-box")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("确认执行策略 A 热重启");
  expect(app.texts().join("\n")).toContain("interrupted / waiting");

  // Cancel confirmation hides confirm card without restarting
  await app.press("id:daemon-live-confirm-cancel");
  expect(app.layout("id:daemon-live-confirm-box")).toBeNull();

  // Re-click Hot Restart and confirm Strategy A -> interrupts running Workers and exposes 1-click Resume banner
  await app.press("id:daemon-live-restart-btn");
  expect(app.layout("id:daemon-live-confirm-accept")).not.toBeNull();
  await app.press("id:daemon-live-confirm-accept");
  await app.wait(220);

  expect(app.layout("id:daemon-live-confirm-box")).toBeNull();
  expect(app.layout("id:daemon-live-resume-box")).not.toBeNull();
  expect(app.layout("id:daemon-live-resume-btn")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("Daemon 热重启完成");

  // 4. Click One-Click Resume -> resumes all interrupted Workers and clears resume banner
  await app.press("id:daemon-live-resume-btn");
  await app.wait(60);
  expect(app.layout("id:daemon-live-resume-box")).toBeNull();
  expect(app.texts().join("\n")).toContain("已一键续跑");

  // 5. Close button dismisses popover cleanly
  await app.press("id:modal-daemon-close");
  expect(app.layout("id:topbar-daemon-popover")).toBeNull();
});
