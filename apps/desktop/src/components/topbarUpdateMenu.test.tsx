import { expect, open, test } from "nsh/test";
import { createAnnaStore } from "../client/annaClient";
import type { AnnaClient } from "../client/types";

const RPC_HOST = {
  handlers: {
    "anna.rpc": () => ({ ok: true }),
  },
};

function getRpcCalls(app: Awaited<ReturnType<typeof open>>, method: string) {
  return app.host
    .posts()
    .filter((p) => p.name === "anna.rpc" && (p.data as { method?: string })?.method === method)
    .map((p) => p.data as { method: string; params?: Record<string, unknown> });
}

test("TopBar circular update button: popover menu, click-outside dismissal, idle queue state & immediate override in zh/en", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: RPC_HOST,
  });

  // Hidden until a portable update is available
  expect(app.layout("id:topbar-update-btn")).toBeNull();

  await app.host.send("anna.event", {
    type: "system.updateAvailable",
    payload: {
      supported: true,
      available: true,
      updating: false,
      queuedUntilIdle: false,
      activeTurnCount: 2,
      currentCommit: "24afcb4",
      latestCommit: "c062999",
      latestSubject: "feat(topbar): circular update popover",
      sourceRepoPath: "E:\\repo",
      installDir: "E:\\portable",
    },
  });

  const btnBox = app.layout("id:topbar-update-btn");
  const titleBarBox = app.layout("id:custom-titlebar");
  const liveBox = app.layout("id:topbar-daemon");
  expect(btnBox).not.toBeNull();
  expect(titleBarBox).not.toBeNull();
  expect(liveBox).not.toBeNull();
  if (btnBox && titleBarBox && liveBox) {
    expect(btnBox.width).toBe(26);
    expect(btnBox.height).toBe(26);
    expect(btnBox.x + btnBox.width).toBeLessThanOrEqual(liveBox.x);
    expect(titleBarBox.height).toBeLessThanOrEqual(45);
  }
  const lightCircleBg = app.viewStyle("id:topbar-update-btn-circle")?.backgroundColor;
  expect(lightCircleBg).toBeTruthy();

  // Toggling to dark theme updates circular button background to dark mode accent structuralActionBg
  await app.press("id:topbar-theme-toggle");
  const darkCircleBg = app.viewStyle("id:topbar-update-btn-circle")?.backgroundColor;
  expect(darkCircleBg).toBeTruthy();
  expect(darkCircleBg).not.toBe(lightCircleBg);
  await app.press("id:topbar-theme-toggle");

  // Open menu while busy (demo fixtures have running workers) and verify summary + two choices (zh)
  await app.press("id:topbar-update-btn");
  expect(app.layout("id:topbar-update-menu")).not.toBeNull();
  const zhTexts = app.texts().join("\n");
  expect(zhTexts).toContain("24afcb4 → c062999");
  expect(zhTexts).toContain("feat(topbar): circular update popover");
  expect(zhTexts).toContain("立即升级");
  expect(zhTexts).toContain("立即重启应用，进行中任务重启后自动续跑");
  expect(zhTexts).toContain("空闲时自动升级");
  expect(zhTexts).toContain("等待当前活跃任务完成后自动零中断升级");

  // Click outside closes the popover automatically via Overlay.onPressOutside
  await app.press("id:topbar-settings-btn");
  expect(app.layout("id:topbar-update-menu")).toBeNull();

  // Escape also closes the popover cleanly via Overlay.onCancel
  await app.press("id:topbar-update-btn");
  expect(app.layout("id:topbar-update-menu")).not.toBeNull();
  await app.keyboard.press("escape");
  expect(app.layout("id:topbar-update-menu")).toBeNull();

  // Switch to English and verify bilingual menu copy
  await app.press("id:topbar-locale-toggle");
  await app.press("id:topbar-lang-en");
  await app.press("id:topbar-update-btn");
  const enTexts = app.texts().join("\n");
  expect(enTexts).toContain("Upgrade Now");
  expect(enTexts).toContain("Upgrade When Idle");

  // Choose Upgrade When Idle while busy -> sends mode:"idle", shows queued dot & highlights idle row
  await app.press("id:topbar-update-idle");
  expect(app.layout("id:topbar-update-menu")).toBeNull();
  const afterIdleCalls = getRpcCalls(app, "system.triggerUpdate");
  expect(afterIdleCalls.length).toBe(1);
  expect(afterIdleCalls[0]?.params?.mode).toBe("idle");
  expect(app.layout("id:topbar-update-queued-dot")).not.toBeNull();
  expect(app.accessibility("id:topbar-update-btn")?.value).toBe("queued");

  // Reopen menu while queued -> Idle option is selected/highlighted with Queued badge
  await app.press("id:topbar-update-btn");
  expect(app.layout("id:topbar-update-idle-active")).not.toBeNull();
  expect(app.accessibility("id:topbar-update-idle")?.selected).toBe(true);
  expect(app.texts().join("\n")).toContain("Queued");

  // Clicking the queued Idle option cancels the reservation cleanly
  await app.press("id:topbar-update-idle");
  expect(app.layout("id:topbar-update-menu")).toBeNull();
  expect(getRpcCalls(app, "system.cancelQueuedUpdate").length).toBe(1);
  expect(app.layout("id:topbar-update-queued-dot")).toBeNull();
  expect(app.accessibility("id:topbar-update-btn")?.value).toBe("available");

  // Re-queue idle upgrade, then choosing Upgrade Now breaks out of queued state -> sends mode:"immediate"
  await app.press("id:topbar-update-btn");
  await app.press("id:topbar-update-idle");
  expect(app.layout("id:topbar-update-queued-dot")).not.toBeNull();
  await app.press("id:topbar-update-btn");
  await app.press("id:topbar-update-immediate");
  expect(app.layout("id:topbar-update-menu")).toBeNull();
  const afterImmediateCalls = getRpcCalls(app, "system.triggerUpdate");
  expect(afterImmediateCalls.length).toBe(3);
  expect(afterImmediateCalls[2]?.params?.mode).toBe("immediate");
  expect(app.layout("id:topbar-update-queued-dot")).toBeNull();
  expect(app.layout("id:topbar-update-spinner")).not.toBeNull();
  expect(app.accessibility("id:topbar-update-btn")?.value).toBe("updating");
});

test("TopBar circular update button: idle state triggers immediate upgrade directly without opening menu; queued worker still opens menu", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: RPC_HOST,
  });

  // Transition all demo running workers (r-1, n-2, ops-1) to waiting so workspace is completely idle
  for (const id of ["r-1", "n-2", "ops-1"]) {
    await app.host.send("anna.event", {
      type: "subagent.statusChanged",
      payload: { id, status: "waiting" },
    });
  }

  // Even if system.updateAvailable carries a stale activeTurnCount=2, live idle state wins
  await app.host.send("anna.event", {
    type: "system.updateAvailable",
    payload: {
      supported: true,
      available: true,
      updating: false,
      queuedUntilIdle: false,
      activeTurnCount: 2,
      currentCommit: "4198560",
      latestCommit: "1bf8970",
      latestSubject: "feat(desktop): direct idle upgrade",
      sourceRepoPath: "E:\\repo",
      installDir: "E:\\portable",
    },
  });

  expect(app.layout("id:topbar-update-btn")).not.toBeNull();
  expect(app.accessibility("id:topbar-update-btn")?.label).toContain("立即升级");

  // First, mark one worker as queued -> busy! Clicking must open the menu (not direct-upgrade)
  await app.host.send("anna.event", {
    type: "subagent.statusChanged",
    payload: { id: "r-1", status: "queued" },
  });
  await app.press("id:topbar-update-btn");
  expect(app.layout("id:topbar-update-menu")).not.toBeNull();
  expect(getRpcCalls(app, "system.triggerUpdate").length).toBe(0);
  await app.keyboard.press("escape");
  expect(app.layout("id:topbar-update-menu")).toBeNull();

  // Clear queued worker back to waiting -> truly idle! C-165 P0-3: clicking STILL opens the update notes Popover first
  await app.host.send("anna.event", {
    type: "subagent.statusChanged",
    payload: { id: "r-1", status: "waiting" },
  });
  await app.press("id:topbar-update-btn");
  expect(app.layout("id:topbar-update-menu")).not.toBeNull();
  expect(app.layout("id:topbar-update-menu-summary")).not.toBeNull();
  expect(app.layout("id:topbar-update-immediate")).not.toBeNull();
  expect(app.layout("id:topbar-update-idle")).toBeNull();
  expect(getRpcCalls(app, "system.triggerUpdate").length).toBe(0);

  // Explicit confirmation press inside Popover triggers immediate upgrade
  await app.press("id:topbar-update-immediate");
  expect(app.layout("id:topbar-update-menu")).toBeNull();
  const calls = getRpcCalls(app, "system.triggerUpdate");
  expect(calls.length).toBe(1);
  expect(calls[0]?.params?.mode).toBe("immediate");
  expect(app.layout("id:topbar-update-spinner")).not.toBeNull();
  expect(app.accessibility("id:topbar-update-btn")?.value).toBe("updating");
});

test("Store triggerAppUpdate(mode) live RPC: idle queues when busy, immediate breaks out of idle queue", async () => {
  const noop = () => false;
  const rpcCalls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  let queued = false;

  const mockClient: AnnaClient = {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    getLastConnectError: () => null,
    async connect(onState) {
      onState("connected");
      return "connected";
    },
    disconnect() {},
    sendRpc: () => true,
    async callRpc<T>(method: string, params?: Record<string, unknown>): Promise<T> {
      rpcCalls.push({ method, params });
      if (method === "system.hello") {
        return {
          daemonVersion: "1.0.0",
          pid: 1001,
          port: 48219,
          instanceId: "inst-1",
          currentSeqId: 1,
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
      if (method === "system.updateStatus") {
        return {
          supported: true,
          available: true,
          updating: false,
          queuedUntilIdle: queued,
          activeTurnCount: 2,
          upgradeMode: "full_stack",
          currentCommit: "111aaaa",
          latestCommit: "222bbbb",
          latestSubject: "feat: dual mode update",
          sourceRepoPath: "E:\\repo",
          installDir: "E:\\portable",
        } as T;
      }
      if (method === "system.triggerUpdate") {
        if (params?.mode === "idle") {
          queued = true;
          return {
            started: true,
            queuedUntilIdle: true,
            activeTurnCount: 2,
            upgradeMode: "full_stack",
          } as T;
        }
        queued = false;
        return {
          started: true,
          queuedUntilIdle: false,
          activeTurnCount: 2,
          upgradeMode: "full_stack",
        } as T;
      }
      if (method === "system.cancelQueuedUpdate") {
        const wasQueued = queued;
        queued = false;
        return {
          cancelled: wasQueued,
          queuedUntilIdle: false,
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
    bootProvidersMaxWaitMs: 0,
    reconnectBaseDelayMs: 60_000,
    respawnCooldownMs: 30_000,
  });

  await store.connectDaemon();
  await store.refreshUpdateStatus();
  expect(store.updateStatus()?.available).toBe(true);
  expect(store.updateStatus()?.queuedUntilIdle).toBe(false);

  // 1) Idle upgrade queues cleanly without locking updateTriggering
  const idleOk = await store.triggerAppUpdate("idle");
  expect(idleOk).toBe(true);
  expect(store.updateTriggering()).toBe(false);
  expect(store.updateStatus()?.queuedUntilIdle).toBe(true);

  // 2) Cancelling queued idle upgrade calls system.cancelQueuedUpdate and clears queuedUntilIdle
  const cancelOk = await store.cancelQueuedAppUpdate();
  expect(cancelOk).toBe(true);
  expect(store.updateStatus()?.queuedUntilIdle).toBe(false);

  // 3) Re-queue then immediate upgrade breaks out of queue and flips updating=true
  await store.triggerAppUpdate("idle");
  expect(store.updateStatus()?.queuedUntilIdle).toBe(true);
  const immOk = await store.triggerAppUpdate("immediate");
  expect(immOk).toBe(true);
  expect(store.updateTriggering()).toBe(true);
  expect(store.updateStatus()?.queuedUntilIdle).toBe(false);
  expect(store.updateStatus()?.updating).toBe(true);

  const triggers = rpcCalls.filter((c) => c.method === "system.triggerUpdate");
  expect(triggers.map((t) => t.params?.mode)).toEqual(["idle", "idle", "immediate"]);
  const cancels = rpcCalls.filter((c) => c.method === "system.cancelQueuedUpdate");
  expect(cancels.length).toBe(1);
});
