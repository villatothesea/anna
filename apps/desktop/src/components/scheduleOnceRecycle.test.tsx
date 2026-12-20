import { expect, open, test } from "nsh/test";
import { createAnnaStore } from "../client/annaClient";
import type { AnnaClient, DaemonConnectionState } from "../client/types";
import { groupSchedulesByProject } from "./AutomationsView";

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

function createMockClient(schedulesSnapshot: Array<Record<string, unknown>>) {
  let onStateChange: ((s: DaemonConnectionState) => void) | null = null;
  let onServerEvent: ((ev: unknown) => void) | null = null;
  const noop = () => false;

  const client: AnnaClient = {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    getLastConnectError: () => null,
    async connect(cb: (s: DaemonConnectionState) => void, onEvent) {
      onStateChange = cb;
      onServerEvent = onEvent ?? null;
      cb("connecting");
      cb("connected");
      return "connected";
    },
    disconnect() {},
    sendRpc() {
      return true;
    },
    async callRpc<T = unknown>(method: string): Promise<T> {
      if (method === "system.hello") {
        return {
          daemonVersion: "1.0.0",
          pid: 100,
          port: 48219,
          instanceId: "inst-sched-test",
          currentSeqId: 1,
          syncMode: "full_snapshot",
          snapshot: {
            systemState: { annaCliDriver: "claude", globalMemoryVersion: 1 },
            recentAnnaMessages: [],
            projects: [],
            pendingDecisions: [],
            cliSupply: [],
            globalMemory: [],
            botGroups: [],
            schedules: schedulesSnapshot,
            hooks: [],
          },
        } as unknown as T;
      }
      if (method === "cli.list") {
        return { drivers: [] } as unknown as T;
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

  return {
    client,
    setState(next: DaemonConnectionState) {
      onStateChange?.(next);
    },
    emit(ev: unknown) {
      onServerEvent?.(ev);
    },
  };
}

test("annaClient: removes once schedule live on schedule.triggered(deleted:true) & schedule.deleted, keeps failed once schedule paused", async () => {
  const ctrl = createMockClient([
    {
      id: "sched-once-ok",
      name: "一次性自动回收卡",
      targetKind: "anna",
      projectId: null,
      triggerKind: "interval",
      cronExpr: null,
      intervalMinutes: 15,
      prompt: "run once ok",
      enabled: true,
      once: true,
      sessionMode: "fresh",
      resultsTo: "bot",
      lastRunAt: null,
      lastStatus: "idle",
      nextRunAt: Date.now() + 60_000,
      runCount: 0,
    },
    {
      id: "sched-once-fail",
      name: "一次性失败保留卡",
      targetKind: "anna",
      projectId: null,
      triggerKind: "interval",
      cronExpr: null,
      intervalMinutes: 15,
      prompt: "run once fail",
      enabled: true,
      once: true,
      sessionMode: "fresh",
      resultsTo: "bot",
      lastRunAt: null,
      lastStatus: "idle",
      nextRunAt: Date.now() + 60_000,
      runCount: 0,
    },
  ]);

  const store = createAnnaStore({
    demoMode: false,
    client: ctrl.client,
    reconnectBaseDelayMs: 60_000,
    bootProvidersMaxWaitMs: 0,
  });

  try {
    store.connectDaemon();
    ctrl.setState("connected");
    await tick(30);

    expect(store.settings().schedules.map((s) => s.id)).toEqual(["sched-once-ok", "sched-once-fail"]);

    // 1. once: true succeeds -> daemon emits schedule.triggered (deleted:true) then schedule.deleted
    ctrl.emit({
      seqId: 2,
      ts: Date.now(),
      type: "schedule.triggered",
      payload: {
        schedule: {
          id: "sched-once-ok",
          name: "一次性自动回收卡",
          targetKind: "anna",
          projectId: null,
          triggerKind: "interval",
          intervalMinutes: 15,
          prompt: "run once ok",
          enabled: false,
          once: true,
          lastRunAt: Date.now(),
          lastStatus: "ok",
          nextRunAt: null,
          runCount: 1,
        },
        run: { id: "srun-1", scheduleId: "sched-once-ok", status: "ok", startedAt: Date.now() },
        deleted: true,
      },
    });
    ctrl.emit({
      seqId: 3,
      ts: Date.now(),
      type: "schedule.deleted",
      payload: { scheduleId: "sched-once-ok", reason: "once_completed" },
    });
    await tick(10);

    expect(store.settings().schedules.some((s) => s.id === "sched-once-ok")).toBe(false);
    expect(groupSchedulesByProject(store.settings().schedules, store.projects())[0]?.items.length).toBe(1);

    // 2. once: true fails -> daemon emits schedule.triggered (enabled=false, lastStatus=error, no delete)
    ctrl.emit({
      seqId: 4,
      ts: Date.now(),
      type: "schedule.triggered",
      payload: {
        schedule: {
          id: "sched-once-fail",
          name: "一次性失败保留卡",
          targetKind: "anna",
          projectId: null,
          triggerKind: "interval",
          intervalMinutes: 15,
          prompt: "run once fail",
          enabled: false,
          once: true,
          lastRunAt: Date.now(),
          lastStatus: "error",
          nextRunAt: null,
          runCount: 1,
        },
        run: { id: "srun-2", scheduleId: "sched-once-fail", status: "error", startedAt: Date.now() },
      },
    });
    await tick(10);

    const failedCard = store.settings().schedules.find((s) => s.id === "sched-once-fail");
    expect(failedCard).toBeDefined();
    expect(failedCard!.enabled).toBe(false);
    expect(failedCard!.lastStatus).toBe("error");

    // 3. Subsequent schedule.deleted removes the remaining card cleanly
    ctrl.emit({
      seqId: 5,
      ts: Date.now(),
      type: "schedule.deleted",
      payload: { scheduleId: "sched-once-fail", reason: "manual" },
    });
    await tick(10);

    expect(store.settings().schedules.length).toBe(0);
    expect(groupSchedulesByProject(store.settings().schedules, store.projects()).length).toBe(0);

    // Actions on an already-deleted id must be safe no-ops without throwing
    expect(() => store.runScheduleNow("sched-once-ok")).not.toThrow();
    expect(() => store.toggleSchedule("sched-once-ok")).not.toThrow();
    expect(() => store.deleteSchedule("sched-once-ok")).not.toThrow();
  } finally {
    ctrl.client.disconnect();
  }
});

test("Headless UI E2E: AutomationsView removes once schedule card live on schedule.deleted and keeps failed once card paused", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 960,
    platform: "windows",
  });

  await app.press("id:stage-tab-automations");
  await tick(30);

  // Inject a once:true schedule via schedule.triggered (idle/pending) so it renders as a card
  await app.host.send("anna.event", {
    seqId: 9971,
    ts: Date.now(),
    type: "schedule.triggered",
    payload: {
      schedule: {
        id: "sched-live-once-1",
        name: "一次性实时回收测试卡",
        targetKind: "anna",
        projectId: null,
        triggerKind: "interval",
        intervalMinutes: 15,
        prompt: "once task",
        enabled: true,
        once: true,
        lastRunAt: null,
        lastStatus: "idle",
        nextRunAt: Date.now() + 60_000,
        runCount: 0,
      },
      run: { id: "srun-live-1", scheduleId: "sched-live-once-1", status: "ok", startedAt: Date.now() },
    },
  });
  await tick(40);
  expect(app.layout("id:schedule-card-sched-live-once-1")).not.toBeNull();

  // Auto-recycle broadcast removes the card live without refresh
  await app.host.send("anna.event", {
    seqId: 9972,
    ts: Date.now(),
    type: "schedule.deleted",
    payload: { scheduleId: "sched-live-once-1", reason: "once_completed" },
  });
  await tick(40);
  expect(app.layout("id:schedule-card-sched-live-once-1")).toBeNull();

  // Failed once:true stays rendered as paused
  await app.host.send("anna.event", {
    seqId: 9973,
    ts: Date.now(),
    type: "schedule.triggered",
    payload: {
      schedule: {
        id: "sched-live-once-err",
        name: "一次性失败暂停卡",
        targetKind: "anna",
        projectId: null,
        triggerKind: "interval",
        intervalMinutes: 15,
        prompt: "once fail task",
        enabled: false,
        once: true,
        lastRunAt: Date.now(),
        lastStatus: "error",
        nextRunAt: null,
        runCount: 1,
      },
      run: { id: "srun-live-err", scheduleId: "sched-live-once-err", status: "error", startedAt: Date.now() },
    },
  });
  await tick(40);
  expect(app.layout("id:schedule-card-sched-live-once-err")).not.toBeNull();
});
