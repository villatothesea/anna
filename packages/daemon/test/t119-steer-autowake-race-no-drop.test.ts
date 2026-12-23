import { describe, expect, test } from "bun:test";
import type { AnnaServerEvent, ChatQueueItemDTO, MessageDTO } from "@anna/shared";
import type { AgentTurnRequest } from "../src/harness/driver.interface.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

describe("T119 (C-172): Concurrent steer at Auto-Wake / turn-end boundary never drops user messages or leaves ghost queue items", () => {
  test("T119.1: Concurrent steer while Auto-Wake is streaming final reply or settling downgrades cleanly, delivers user message to CLI, and leaves zero ghost queue items", async () => {
    let releaseAutoWake = null as (() => void) | null;
    let emitAutoWakeDelta = null as ((text: string) => void) | null;
    let autoWakeAborted = false;
    const cliReceivedPrompts: string[] = [];

    const env = await createTestDaemon({
      fixtureHandler: async (req: AgentTurnRequest) => {
        if (req.sessionScopeKey === "anna:global") {
          cliReceivedPrompts.push(req.prompt);
          if (req.prompt.includes("[ANNA SubAgent Auto-Wake]")) {
            await new Promise<void>((resolve) => {
              emitAutoWakeDelta = (t) => req.onEvent({ type: "delta", text: t });
              releaseAutoWake = resolve;
              req.signal?.addEventListener(
                "abort",
                () => {
                  autoWakeAborted = true;
                  resolve();
                },
                { once: true },
              );
            });
            return {
              text: "DAEMON-GUARD [C-169] 验收完成并已合入主分支。",
              externalSid: "t119-sid-1",
              costUsd: 0,
              exitCode: 0,
              aborted: autoWakeAborted,
            };
          }
          return {
            text: `已收到并处理：${req.prompt}`,
            externalSid: "t119-sid-1",
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        }
        return { text: "worker ok", externalSid: "w-sid", costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      env.daemon.commandBus.setAutoWakeTimings({
        globalDebounceMs: 15,
        siblingWaitMs: 0,
        siblingMaxWaitMs: 0,
      });
      const repoDir = await createTestGitRepo(env.tempRoot, "t119-autowake-replying");
      const project = await env.daemon.projectService.createProject({
        name: "T119 AutoWake Race",
        rootPath: repoDir,
        orchestratorCli: "claude",
      });
      const worker = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "DAEMON-GUARD",
        taskTitle: "C-169 验收回归",
        autoStart: false,
      });
      env.daemon.repos.subAgents.update(worker.id, { status: "running" });

      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: worker.id,
        summaryMd: "完成 C-169 全部修复并通过单测",
        changedFiles: ["packages/daemon/src/harness/acp-driver.ts"],
        verifyPassed: true,
      });

      await waitUntil(() => emitAutoWakeDelta !== null && releaseAutoWake !== null, 8_000);

      // Auto-Wake begins streaming its final reply (even with suppressBackgroundStream=true)
      emitAutoWakeDelta!("DAEMON-GUARD [C-169] 验收完成");
      expect(env.daemon.commandBus.isTurnReplying("anna:global")).toBe(true);

      // User fires steer right as Auto-Wake is finishing its final reply
      const steerRes = (await client.call("chat.send", {
        channel: "anna",
        text: "请顺便检查下发版状态",
        deliveryMode: "steer",
      })) as {
        message: MessageDTO | null;
        turnId: string | null;
        queued: ChatQueueItemDTO | null;
        deferredToQueue?: boolean;
      };
      // Auto-Wake soft-shield keeps the item at priority 0 (`mode: "steer"`) without downgrading via `reason=replying`,
      // and protects background Auto-Wake acceptance from soft abort until it settles (or explicit force-promote).
      expect(steerRes.deferredToQueue).toBeUndefined();
      expect(steerRes.queued?.mode).toBe("steer");

      // Release Auto-Wake simultaneously
      releaseAutoWake!();

      await waitUntil(
        () =>
          cliReceivedPrompts.some((p) => p.includes("请顺便检查下发版状态")) &&
          !env.daemon.commandBus.isConversationBusy("anna:global"),
        10_000,
      );

      expect(autoWakeAborted).toBe(false);
      expect(cliReceivedPrompts).toHaveLength(2);
      expect(cliReceivedPrompts[0]).toContain("[ANNA SubAgent Auto-Wake]");
      expect(cliReceivedPrompts[1]).toBe("请顺便检查下发版状态");

      // Queue is completely empty & last queueUpdated event cleared the bar
      const queues = (await client.call("chat.queue.list", {})) as { queues: Record<string, ChatQueueItemDTO[]> };
      expect(queues.queues).toEqual({});
      const queueEvents = client.events.filter(
        (e): e is AnnaServerEvent<"chat.queueUpdated"> =>
          e.type === "chat.queueUpdated" && e.payload.conversationKey === "anna:global",
      );
      expect(queueEvents.length).toBeGreaterThan(0);
      expect(queueEvents[queueEvents.length - 1]!.payload.items).toEqual([]);

      const msgs = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 30 }).messages;
      expect(msgs.some((m) => m.senderKind === "human" && m.contentMd === "请顺便检查下发版状态")).toBe(true);
      expect(msgs.some((m) => m.senderKind === "anna" && m.contentMd.includes("已收到并处理：请顺便检查下发版状态"))).toBe(true);
    } finally {
      releaseAutoWake?.();
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T119.2: Steer arriving during in-flight drainConversation queueBlocker never returns ghost queued item and never aborts its own turn", async () => {
    const cliReceivedPrompts: string[] = [];
    let releaseSlowBlocker = null as (() => void) | null;
    let slowBlockerTriggered = false;

    const env = await createTestDaemon({
      fixtureHandler: async (req: AgentTurnRequest) => {
        if (req.sessionScopeKey === "anna:global") {
          cliReceivedPrompts.push(req.prompt);
          expect(req.signal?.aborted).toBe(false);
          return {
            text: `CLI_ACK:${req.prompt}`,
            externalSid: "t119-sid-2",
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        }
        return { text: "ok", externalSid: "w-sid", costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      // Inject a deterministic async pause into resolveDriver ONLY for the first drain's queueBlocker
      const origResolveDriver = env.daemon.driverFactory.resolveDriver.bind(env.daemon.driverFactory);
      env.daemon.driverFactory.resolveDriver = async (cli) => {
        if (!slowBlockerTriggered) {
          slowBlockerTriggered = true;
          await new Promise<void>((resolve) => {
            releaseSlowBlocker = resolve;
          });
        }
        return origResolveDriver(cli);
      };

      // Park a hidden background subagent_autowake item and start draining it (pauses in queueBlocker)
      env.daemon.repos.chatQueue.enqueueOrMergeAutoWake("anna:global", {
        text: "[ANNA SubAgent Auto-Wake] 后台验收条目",
      });
      const drainP = env.daemon.commandBus["drainConversation"]("anna:global") as Promise<unknown>;
      await waitUntil(() => releaseSlowBlocker !== null, 5_000);
      expect(env.daemon.commandBus.isConversationBusy("anna:global")).toBe(true);

      // While drainConversation is awaiting queueBlocker, user sends a steer message!
      const sendP = client.call("chat.send", {
        channel: "anna",
        text: "竞态瞬间插话绝不能丢",
        deliveryMode: "steer",
      }) as Promise<{
        message: MessageDTO | null;
        turnId: string | null;
        queued: ChatQueueItemDTO | null;
      }>;

      // Wait until the steer row is persisted in SQLite, then release queueBlocker
      await waitUntil(
        () => env.daemon.repos.chatQueue.list("anna:global").some((i) => i.text === "竞态瞬间插话绝不能丢"),
        5_000,
      );
      releaseSlowBlocker!();

      const [sendRes] = await Promise.all([sendP, drainP]);

      // CRITICAL INVARIANT: drainConversation already popped & dispatched the priority-0 steer item,
      // so `chat.send` MUST return `queued: null` (never resurrecting a ghost item in QueueStrip!)
      expect(sendRes.queued).toBeNull();
      expect(sendRes.turnId).toBeTruthy();
      expect(sendRes.message?.contentMd).toBe("竞态瞬间插话绝不能丢");

      // Both the user steer AND the hidden Auto-Wake must reach the CLI cleanly in order
      await waitUntil(
        () =>
          cliReceivedPrompts.length >= 2 &&
          !env.daemon.commandBus.isConversationBusy("anna:global") &&
          env.daemon.repos.chatQueue.count("anna:global") === 0,
        10_000,
      );
      expect(cliReceivedPrompts[0]).toBe("竞态瞬间插话绝不能丢");
      expect(cliReceivedPrompts[1]).toContain("[ANNA SubAgent Auto-Wake]");

      // Zero residual items in queue bar
      const listed = (await client.call("chat.queue.list", {})) as { queues: Record<string, ChatQueueItemDTO[]> };
      expect(listed.queues).toEqual({});
    } finally {
      releaseSlowBlocker?.();
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T119.3: Late chat.queue.promote on already-drained steer item returns authoritative conversationKey + empty queue and never poisons abortOnRegister", async () => {
    const cliReceivedPrompts: string[] = [];
    let releaseFirstTurn = null as (() => void) | null;
    let releaseSecondTurn = null as (() => void) | null;

    const env = await createTestDaemon({
      fixtureHandler: async (req: AgentTurnRequest) => {
        if (req.sessionScopeKey === "anna:global") {
          cliReceivedPrompts.push(req.prompt);
          if (req.prompt.includes("TURN_1")) {
            await new Promise<void>((resolve) => {
              releaseFirstTurn = resolve;
            });
            return { text: "T1_DONE", externalSid: "t119-sid-3", costUsd: 0, exitCode: 0, aborted: false };
          }
          if (req.prompt.includes("TURN_2_STEER")) {
            // Must NEVER be aborted by a stale abortOnRegister!
            expect(req.signal?.aborted).toBe(false);
            await new Promise<void>((resolve) => {
              releaseSecondTurn = resolve;
            });
            return { text: "T2_DONE", externalSid: "t119-sid-3", costUsd: 0, exitCode: 0, aborted: false };
          }
          return { text: `ACK:${req.prompt}`, externalSid: "t119-sid-3", costUsd: 0, exitCode: 0, aborted: false };
        }
        return { text: "ok", externalSid: "w-sid", costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      await client.call("chat.send", { channel: "anna", text: "TURN_1" });
      await waitUntil(() => releaseFirstTurn !== null, 5_000);

      // Enqueue TURN_2_STEER while TURN_1 is running
      const qRes = (await client.call("chat.send", {
        channel: "anna",
        text: "TURN_2_STEER",
        deliveryMode: "queue",
      })) as { queued: ChatQueueItemDTO | null };
      const qId = qRes.queued!.id;

      // Mark TURN_1 settling (simulating post-CLI teardown window) and test promoteQueued during teardown
      env.daemon.commandBus.markTurnSettling("anna:global");
      const promDuringSettle = (await client.call("chat.queue.promote", { queueId: qId })) as {
        promoted: boolean;
        deferredToQueue?: boolean;
        conversationKey: string;
        items: ChatQueueItemDTO[];
      };
      expect(promDuringSettle.promoted).toBe(true);
      expect(promDuringSettle.deferredToQueue).toBe(true);
      expect(promDuringSettle.items[0]?.mode).toBe("queue");

      // Release TURN_1 -> TURN_2_STEER drains immediately and starts executing
      releaseFirstTurn!();
      await waitUntil(() => releaseSecondTurn !== null, 8_000);

      // Late click on `chat.queue.promote(qId)` AFTER qId was already dequeued:
      // must return authoritative conversationKey="anna:global" + items=[] to clear client optimistic ghost!
      const lateProm = (await client.call("chat.queue.promote", { queueId: qId })) as {
        promoted: boolean;
        conversationKey: string;
        items: ChatQueueItemDTO[];
      };
      expect(lateProm.promoted).toBe(false);
      expect(lateProm.conversationKey).toBe("anna:global");
      expect(lateProm.items).toEqual([]);

      // Complete TURN_2_STEER
      releaseSecondTurn!();
      await waitUntil(() => !env.daemon.commandBus.isConversationBusy("anna:global"), 8_000);

      expect(cliReceivedPrompts).toEqual(["TURN_1", "TURN_2_STEER"]);
      const msgs = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 20 }).messages;
      expect(msgs.some((m) => m.senderKind === "anna" && m.contentMd === "T2_DONE")).toBe(true);
    } finally {
      releaseFirstTurn?.();
      releaseSecondTurn?.();
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T119.4: Rapid 10x Auto-Wake finish + concurrent user steer stress test delivers 100% of user messages with zero drops and zero ghost queue entries", async () => {
    const cliUserMessages: string[] = [];
    let releaseCurrentAutoWake = null as (() => void) | null;

    const env = await createTestDaemon({
      fixtureHandler: async (req: AgentTurnRequest) => {
        if (req.sessionScopeKey === "anna:global") {
          if (req.prompt.includes("[ANNA SubAgent Auto-Wake]")) {
            await new Promise<void>((resolve) => {
              releaseCurrentAutoWake = resolve;
              req.signal?.addEventListener("abort", () => resolve(), { once: true });
            });
            return {
              text: "Auto-Wake 验收结束",
              externalSid: "t119-stress-sid",
              costUsd: 0,
              exitCode: 0,
              aborted: Boolean(req.signal?.aborted),
            };
          }
          cliUserMessages.push(req.prompt);
          return {
            text: `REPLY:${req.prompt}`,
            externalSid: "t119-stress-sid",
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        }
        return { text: "ok", externalSid: "w-sid", costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      // Introduce realistic 10ms async resolveDriver latency so race windows are exercised heavily
      const origResolve = env.daemon.driverFactory.resolveDriver.bind(env.daemon.driverFactory);
      env.daemon.driverFactory.resolveDriver = async (cli) => {
        await Bun.sleep(10);
        return origResolve(cli);
      };

      const ROUNDS = 8;
      for (let i = 1; i <= ROUNDS; i++) {
        releaseCurrentAutoWake = null;
        env.daemon.repos.chatQueue.enqueueOrMergeAutoWake("anna:global", {
          text: `[ANNA SubAgent Auto-Wake] Round #${i}`,
        });
        env.daemon.commandBus["scheduleDrain"]("anna:global");
        await waitUntil(() => releaseCurrentAutoWake !== null, 5_000);

        const userText = `STRESS_USER_MSG_${i}`;
        // Fire Auto-Wake completion AND user steer at the exact same tick!
        const sendPromise = client.call("chat.send", {
          channel: "anna",
          text: userText,
          deliveryMode: "steer",
        });
        releaseCurrentAutoWake!();
        await sendPromise;

        await waitUntil(
          () =>
            cliUserMessages.includes(userText) &&
            !env.daemon.commandBus.isConversationBusy("anna:global") &&
            env.daemon.repos.chatQueue.count("anna:global") === 0,
          8_000,
        );
      }

      expect(cliUserMessages).toEqual(
        Array.from({ length: ROUNDS }, (_, idx) => `STRESS_USER_MSG_${idx + 1}`),
      );
      const finalQueues = (await client.call("chat.queue.list", {})) as {
        queues: Record<string, ChatQueueItemDTO[]>;
      };
      expect(finalQueues.queues).toEqual({});
      expect(env.daemon.repos.settings.get().annaStatus).toBe("idle");
    } finally {
      releaseCurrentAutoWake?.();
      await client.close();
      await env.cleanup();
    }
  }, 45_000);
});
