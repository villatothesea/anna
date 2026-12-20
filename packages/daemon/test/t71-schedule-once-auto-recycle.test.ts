import { describe, expect, test } from "bun:test";
import type { AnnaServerEvent } from "@anna/shared";
import { createTestDaemon, TestWsClient, waitUntil } from "./helpers.ts";

describe("T71: One-Shot (once: true) Schedule Auto-Recycle & Live Sync", () => {
  test("T71.1: once: true triggered via tickOnce() succeeds -> leaves schedule.triggered record, auto-deletes from DB, and broadcasts schedule.deleted", async () => {
    const env = await createTestDaemon({
      fixtureHandler: async () => ({
        text: "ONE_SHOT_OK",
        externalSid: "sid-once-ok",
        costUsd: 0.001,
        exitCode: 0,
        aborted: false,
      }),
    });

    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const events = client.events;

      const { schedule } = await client.call("schedule.upsert", {
        name: "一次性定时回收测试",
        targetKind: "anna",
        triggerKind: "interval",
        intervalMinutes: 10,
        prompt: "检查一次即可",
        once: true,
        enabled: true,
      });

      // Backdate next_run_at slightly (within grace window) so tickOnce fires it immediately
      const nowMs = Date.now();
      env.daemon.repos.schedules.setNextRunAt(schedule.id, nowMs - 1_000);

      const triggeredCount = await env.daemon.schedulerService.tickOnce(nowMs);
      expect(triggeredCount).toBe(1);

      // 1. Schedule is auto-deleted from DB and schedule.list
      expect(env.daemon.repos.schedules.getById(schedule.id)).toBeNull();
      const listed = await client.call("schedule.list", {});
      expect(listed.schedules.some((s) => s.id === schedule.id)).toBe(false);

      // 2. Both schedule.triggered (with ok run & deleted:true) and schedule.deleted (reason: once_completed) are broadcast
      await waitUntil(
        () =>
          events.some((e) => e.type === "schedule.triggered") &&
          events.some((e) => e.type === "schedule.deleted"),
        5_000,
      );

      const triggeredEv = events.find(
        (e): e is AnnaServerEvent<"schedule.triggered"> =>
          e.type === "schedule.triggered" &&
          (e.payload as { schedule: { id: string } }).schedule.id === schedule.id,
      );
      expect(triggeredEv).toBeDefined();
      expect(triggeredEv!.payload.run.status).toBe("ok");
      expect(triggeredEv!.payload.schedule.lastStatus).toBe("ok");
      expect(triggeredEv!.payload.schedule.runCount).toBe(1);
      expect(triggeredEv!.payload.deleted).toBe(true);

      const deletedEv = events.find(
        (e): e is AnnaServerEvent<"schedule.deleted"> =>
          e.type === "schedule.deleted" &&
          (e.payload as { scheduleId: string }).scheduleId === schedule.id,
      );
      expect(deletedEv).toBeDefined();
      expect(deletedEv!.payload.scheduleId).toBe(schedule.id);
      expect(deletedEv!.payload.reason).toBe("once_completed");
      expect(deletedEv!.seqId).toBeGreaterThan(triggeredEv!.seqId);

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);

  test("T71.2: once: true triggered via manual schedule.runNow succeeds -> auto-deletes and broadcasts schedule.deleted", async () => {
    const env = await createTestDaemon({
      fixtureHandler: async () => ({
        text: "MANUAL_RUN_OK",
        externalSid: "sid-once-manual",
        costUsd: 0.001,
        exitCode: 0,
        aborted: false,
      }),
    });

    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const events = client.events;

      const { schedule } = await client.call("schedule.upsert", {
        name: "手动立即运行一次性任务",
        targetKind: "anna",
        triggerKind: "interval",
        intervalMinutes: 60,
        prompt: "手动执行一次",
        once: true,
        enabled: true,
      });

      const res = await client.call("schedule.runNow", { scheduleId: schedule.id });
      expect(res.run.status).toBe("ok");
      expect(res.schedule.lastStatus).toBe("ok");
      expect(res.deleted).toBe(true);

      expect(env.daemon.repos.schedules.getById(schedule.id)).toBeNull();
      const listed = await client.call("schedule.list", {});
      expect(listed.schedules.some((s) => s.id === schedule.id)).toBe(false);

      await waitUntil(
        () =>
          events.some(
            (e) =>
              e.type === "schedule.deleted" &&
              (e.payload as { scheduleId: string }).scheduleId === schedule.id,
          ),
        5_000,
      );

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);

  test("T71.3: once: true execution fails -> retains record with enabled=false & lastStatus=error (no delete), then retry runNow succeeds -> auto-deletes", async () => {
    let shouldFail = true;
    const env = await createTestDaemon({
      fixtureHandler: async () => {
        if (shouldFail) {
          throw new Error("Simulated CLI failure");
        }
        return {
          text: "RETRY_SUCCEEDED",
          externalSid: "sid-once-retry-ok",
          costUsd: 0.001,
          exitCode: 0,
          aborted: false,
        };
      },
    });

    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const events = client.events;

      const { schedule } = await client.call("schedule.upsert", {
        name: "失败后暂停的一次性任务",
        targetKind: "anna",
        triggerKind: "interval",
        intervalMinutes: 30,
        prompt: "可能失败的任务",
        once: true,
        enabled: true,
      });

      // 1. First execution fails via tickOnce
      const nowMs = Date.now();
      env.daemon.repos.schedules.setNextRunAt(schedule.id, nowMs - 1_000);
      await env.daemon.schedulerService.tickOnce(nowMs);

      // Must remain in DB with enabled=false, nextRunAt=null, lastStatus='error'
      const afterFail = env.daemon.repos.schedules.getById(schedule.id);
      expect(afterFail).not.toBeNull();
      expect(afterFail!.enabled).toBe(false);
      expect(afterFail!.nextRunAt).toBeNull();
      expect(afterFail!.lastStatus).toBe("error");
      expect(afterFail!.runCount).toBe(1);

      const listAfterFail = await client.call("schedule.list", {});
      const listedItem = listAfterFail.schedules.find((s) => s.id === schedule.id);
      expect(listedItem).toBeDefined();
      expect(listedItem!.enabled).toBe(false);
      expect(listedItem!.lastStatus).toBe("error");

      await waitUntil(
        () =>
          events.some(
            (e) =>
              e.type === "schedule.triggered" &&
              (e.payload as { schedule: { id: string } }).schedule.id === schedule.id,
          ),
        5_000,
      );
      expect(
        events.some(
          (e) =>
            e.type === "schedule.deleted" &&
            (e.payload as { scheduleId: string }).scheduleId === schedule.id,
        ),
      ).toBe(false);

      // 2. Retry via manual schedule.runNow after fixing failure -> succeeds and auto-deletes!
      shouldFail = false;
      const retryRes = await client.call("schedule.runNow", { scheduleId: schedule.id });
      expect(retryRes.run.status).toBe("ok");
      expect(retryRes.deleted).toBe(true);

      expect(env.daemon.repos.schedules.getById(schedule.id)).toBeNull();
      const listAfterRetry = await client.call("schedule.list", {});
      expect(listAfterRetry.schedules.some((s) => s.id === schedule.id)).toBe(false);

      await waitUntil(
        () =>
          events.some(
            (e) =>
              e.type === "schedule.deleted" &&
              (e.payload as { scheduleId: string }).scheduleId === schedule.id,
          ),
        5_000,
      );

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);

  test("T71.4: recurring schedule (once: false) stays active after ok run; manual schedule.delete broadcasts schedule.deleted", async () => {
    const env = await createTestDaemon({
      fixtureHandler: async () => ({
        text: "RECURRING_OK",
        externalSid: "sid-recurring-ok",
        costUsd: 0.001,
        exitCode: 0,
        aborted: false,
      }),
    });

    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const events = client.events;

      const { schedule } = await client.call("schedule.upsert", {
        name: "周期巡检任务",
        targetKind: "anna",
        triggerKind: "interval",
        intervalMinutes: 30,
        prompt: "周期巡检",
        once: false,
        enabled: true,
      });

      const runRes = await client.call("schedule.runNow", { scheduleId: schedule.id });
      expect(runRes.run.status).toBe("ok");
      expect(runRes.deleted).toBeUndefined();

      const kept = env.daemon.repos.schedules.getById(schedule.id);
      expect(kept).not.toBeNull();
      expect(kept!.enabled).toBe(true);
      expect(kept!.nextRunAt).toBeGreaterThan(Date.now());
      expect(
        events.some(
          (e) =>
            e.type === "schedule.deleted" &&
            (e.payload as { scheduleId: string }).scheduleId === schedule.id,
        ),
      ).toBe(false);

      // Manual delete broadcasts schedule.deleted (reason: manual)
      await client.call("schedule.delete", { scheduleId: schedule.id });
      await waitUntil(
        () =>
          events.some(
            (e) =>
              e.type === "schedule.deleted" &&
              (e.payload as { scheduleId: string }).scheduleId === schedule.id,
          ),
        5_000,
      );
      const manualDelEv = events.find(
        (e): e is AnnaServerEvent<"schedule.deleted"> =>
          e.type === "schedule.deleted" &&
          (e.payload as { scheduleId: string }).scheduleId === schedule.id,
      );
      expect(manualDelEv!.payload.reason).toBe("manual");

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);
});
