import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

describe("T59: Delayed Auto-Wake Stale Filtering & Merge Invalidation", () => {
  test("L1/L2 flush drops stale events when worker becomes merged/ok or advances mergedCommit (keepWarm) during debounce", async () => {
    const annaWakePrompts: string[] = [];
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        if (req.sessionScopeKey === "anna:global") {
          annaWakePrompts.push(req.prompt);
          return { text: "ANNA ack", externalSid: "anna-sid", costUsd: 0, exitCode: 0, aborted: false };
        }
        return { text: "worker ok", externalSid: "w-sid", costUsd: 0, exitCode: 0, aborted: false };
      },
    });
    env.daemon.commandBus.setAutoWakeTimings({
      siblingWaitMs: 0,
      siblingMaxWaitMs: 0,
      globalDebounceMs: 120,
    });

    try {
      const repo = await createTestGitRepo(env.tempRoot, "stale-l2");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", { name: "StaleL2", rootPath: repo });

      const wTerminal = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "MOBILE-TERM",
        taskTitle: "Terminal merge test",
        autoStart: false,
      });
      const wWarm = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "MOBILE-WARM",
        taskTitle: "KeepWarm merge test",
        autoStart: false,
      });

      env.daemon.repos.subAgents.update(wTerminal.id, { status: "review" });
      env.daemon.repos.subAgents.update(wWarm.id, { status: "review" });

      env.daemon.commandBus.notifyAnnaOfWorkerEvent({
        subAgentId: wTerminal.id,
        kind: "handoff",
        summaryMd: "Terminal handoff ready",
        verifyPassed: true,
      });
      env.daemon.commandBus.notifyAnnaOfWorkerEvent({
        subAgentId: wWarm.id,
        kind: "handoff",
        summaryMd: "KeepWarm handoff ready",
        verifyPassed: true,
      });

      // Before the 120ms debounce fires, simulate both workers being merged:
      // 1) wTerminal -> terminal merged/ok
      env.daemon.repos.subAgents.update(wTerminal.id, {
        status: "ok",
        merged: true,
        mergedCommit: "deadbeef0001",
        archivedAt: Date.now(),
      });
      // 2) wWarm -> keepWarm merge (merged stays false, status -> waiting, mergedCommit advances)
      env.daemon.repos.subAgents.update(wWarm.id, {
        status: "waiting",
        merged: false,
        mergedCommit: "deadbeef0002",
        diffAdd: 0,
        diffDel: 0,
      });

      await Bun.sleep(260);
      expect(annaWakePrompts.length).toBe(0);
      expect(env.daemon.repos.chatQueue.count("anna:global")).toBe(0);
    } finally {
      await env.cleanup();
    }
  });

  test("L3 drain-time filter drops stale queued auto-wake while ANNA was busy and re-renders remaining fresh workers", async () => {
    const annaPrompts: string[] = [];
    let releaseBusyTurn!: () => void;
    const busyTurnGate = new Promise<void>((resolve) => {
      releaseBusyTurn = resolve;
    });
    let busyTurnStarted!: () => void;
    const busyTurnStartedPromise = new Promise<void>((resolve) => {
      busyTurnStarted = resolve;
    });

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        if (req.sessionScopeKey === "anna:global") {
          annaPrompts.push(req.prompt);
          if (annaPrompts.length === 1) {
            busyTurnStarted();
            await busyTurnGate;
          }
          return { text: "ANNA done", externalSid: "anna-sid", costUsd: 0, exitCode: 0, aborted: false };
        }
        return { text: "worker ok", externalSid: "w-sid", costUsd: 0, exitCode: 0, aborted: false };
      },
    });
    env.daemon.commandBus.setAutoWakeTimings({
      siblingWaitMs: 0,
      siblingMaxWaitMs: 0,
      globalDebounceMs: 0,
    });

    try {
      const repo = await createTestGitRepo(env.tempRoot, "stale-l3");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", { name: "StaleL3", rootPath: repo });

      const wMerged = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "MOBILE-WORKER",
        taskTitle: "Already merged while ANNA busy",
        autoStart: false,
      });
      const wActive = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "FE-WORKER",
        taskTitle: "Still waiting for review",
        autoStart: false,
      });
      env.daemon.repos.subAgents.update(wMerged.id, { status: "review" });
      env.daemon.repos.subAgents.update(wActive.id, { status: "review" });

      // Put ANNA into a busy turn
      await client.call("chat.send", {
        channel: "anna",
        text: "Reviewing mobile worker right now",
      });
      await busyTurnStartedPromise;

      // Both workers emit Auto-Wake while ANNA is busy -> flushed into Level 3 chat_queue
      env.daemon.commandBus.notifyAnnaOfWorkerEvent({
        subAgentId: wMerged.id,
        kind: "handoff",
        summaryMd: "Mobile handoff",
        verifyPassed: true,
      });
      env.daemon.commandBus.notifyAnnaOfWorkerEvent({
        subAgentId: wActive.id,
        kind: "handoff",
        summaryMd: "FE handoff",
        verifyPassed: true,
      });
      expect(env.daemon.repos.chatQueue.count("anna:global")).toBe(1);

      // Before ANNA finishes the busy turn, MOBILE-WORKER is merged (even without explicit invalidation)
      env.daemon.repos.subAgents.update(wMerged.id, {
        status: "ok",
        merged: true,
        mergedCommit: "cafebabe0001",
      });

      // Release ANNA's busy turn -> L3 drain should re-validate & re-render ONLY FE-WORKER
      releaseBusyTurn();
      await waitUntil(
        () => annaPrompts.length >= 2 && !env.daemon.commandBus.isConversationBusy("anna:global"),
        5_000,
      );

      expect(annaPrompts.length).toBe(2);
      expect(annaPrompts[1]).toContain("FE-WORKER");
      expect(annaPrompts[1]).not.toContain("MOBILE-WORKER");
    } finally {
      await env.cleanup();
    }
  });

  test("L3 drain suppresses ANNA wake completely when ALL queued auto-wake workers become stale before drain", async () => {
    const annaPrompts: string[] = [];
    let releaseBusyTurn!: () => void;
    const busyTurnGate = new Promise<void>((resolve) => {
      releaseBusyTurn = resolve;
    });
    let busyTurnStarted!: () => void;
    const busyTurnStartedPromise = new Promise<void>((resolve) => {
      busyTurnStarted = resolve;
    });

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        if (req.sessionScopeKey === "anna:global") {
          annaPrompts.push(req.prompt);
          if (annaPrompts.length === 1) {
            busyTurnStarted();
            await busyTurnGate;
          }
          return { text: "ANNA done", externalSid: "anna-sid", costUsd: 0, exitCode: 0, aborted: false };
        }
        return { text: "worker ok", externalSid: "w-sid", costUsd: 0, exitCode: 0, aborted: false };
      },
    });
    env.daemon.commandBus.setAutoWakeTimings({
      siblingWaitMs: 0,
      siblingMaxWaitMs: 0,
      globalDebounceMs: 0,
    });

    try {
      const repo = await createTestGitRepo(env.tempRoot, "stale-all");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", { name: "StaleAll", rootPath: repo });

      const wMobile = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "MOBILE-WORKER",
        taskTitle: "Merged before ANNA finishes",
        autoStart: false,
      });
      writeFileSync(join(wMobile.worktreePath, "mobile-feature.txt"), "done\n", "utf8");

      // Busy ANNA turn
      await client.call("chat.send", {
        channel: "anna",
        text: "Merging mobile worker now",
      });
      await busyTurnStartedPromise;

      // Worker submits handoff while ANNA is busy -> queued in L3
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: wMobile.id,
        summaryMd: "Mobile ready",
        changedFiles: ["mobile-feature.txt"],
        verifyPassed: true,
      });
      expect(env.daemon.repos.chatQueue.count("anna:global")).toBe(1);

      // Real triggerMerge (keepWarm=true) succeeds during ANNA's turn -> actively invalidates pending auto-wake
      const mergeRes = await env.daemon.lifecycleService.triggerMerge(wMobile.id, {
        skipVerify: true,
        keepWarm: true,
      });
      expect(mergeRes.merged).toBe(true);
      expect(env.daemon.repos.chatQueue.count("anna:global")).toBe(0);

      // Release ANNA's busy turn -> no delayed auto-wake fires!
      releaseBusyTurn();
      await waitUntil(() => !env.daemon.commandBus.isConversationBusy("anna:global"), 5_000);
      await Bun.sleep(200);
      expect(annaPrompts.length).toBe(1);
    } finally {
      await env.cleanup();
    }
  });
});
