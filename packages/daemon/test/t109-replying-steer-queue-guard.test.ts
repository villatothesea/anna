import { describe, expect, test } from "bun:test";
import type { AnnaServerEvent, MessageDTO } from "@anna/shared";
import type { FixtureTurnHandler } from "../src/harness/driver-factory.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

interface ControlledTurn {
  prompt: string;
  scope: string | undefined;
  aborted: boolean;
  abortReason: unknown;
  emitDelta: (text: string) => void;
  emitThought: (title: string) => void;
  emitTool: (title: string, status: "running" | "ok") => void;
  finish: (fullText?: string) => void;
}

function makeControlledFixture() {
  const turns: ControlledTurn[] = [];
  const handler: FixtureTurnHandler = async (req) => {
    const sid = req.externalSid ?? `c140-sid-${turns.length + 1}`;
    req.onEvent({ type: "session_id", sessionId: sid });

    let streamed = "";
    const isHold = req.prompt.includes("[hold]");
    let resolveDone!: (finalText?: string) => void;
    const donePromise = isHold
      ? new Promise<string | undefined>((resolve) => {
          resolveDone = resolve;
        })
      : Promise.resolve(undefined);

    const turn: ControlledTurn = {
      prompt: req.prompt,
      scope: req.sessionScopeKey,
      aborted: false,
      abortReason: undefined,
      emitDelta: (text: string) => {
        streamed += text;
        req.onEvent({ type: "delta", text });
      },
      emitThought: (title: string) => {
        req.onEvent({
          type: "trace",
          item: { id: `th-${Date.now()}`, ts: Date.now(), kind: "thought", title, status: "running" },
        });
      },
      emitTool: (title: string, status: "running" | "ok") => {
        req.onEvent({
          type: "trace",
          item: { id: "tool-1", ts: Date.now(), kind: "tool", title, toolName: title, status },
        });
      },
      finish: (fullText?: string) => {
        resolveDone?.(fullText);
      },
    };
    turns.push(turn);

    if (!isHold) {
      return {
        text: `reply: ${req.prompt}`,
        externalSid: sid,
        costUsd: 0,
        exitCode: 0,
        aborted: false,
      };
    }

    const onAbort = () => {
      turn.aborted = true;
      turn.abortReason = req.signal?.reason;
      resolveDone(undefined);
    };
    if (req.signal?.aborted) {
      onAbort();
    } else {
      req.signal?.addEventListener("abort", onAbort, { once: true });
    }

    const customFinal = await donePromise;
    req.signal?.removeEventListener("abort", onAbort);
    if (turn.aborted) {
      return {
        text: streamed || "partial-aborted",
        externalSid: sid,
        costUsd: 0,
        exitCode: 0,
        aborted: true,
      };
    }
    return {
      text: customFinal ?? (streamed || `reply: ${req.prompt}`),
      externalSid: sid,
      costUsd: 0,
      exitCode: 0,
      aborted: false,
    };
  };

  return { turns, handler };
}

function annaMessages(env: { daemon: { repos: { messages: { listHistory: Function } } } }): MessageDTO[] {
  return env.daemon.repos.messages.listHistory({ channel: "anna", limit: 100 }).messages as MessageDTO[];
}

describe("T109 (C-140): Steer during active reply degrades to priority queue without aborting", () => {
  test("T109.1: Pre-reply thinking/tool phase (no non-empty reply text delta yet) still allows steer abort", async () => {
    const fx = makeControlledFixture();
    const env = await createTestDaemon({ fixtureHandler: fx.handler });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      await client.call("chat.send", { channel: "anna", text: "analyze repo [hold]" });
      await waitUntil(() => fx.turns.length === 1);

      // Emit thought + tool call + whitespace-only delta: MUST NOT mark turn as replying
      fx.turns[0]!.emitThought("Planning architecture");
      fx.turns[0]!.emitTool("read_file", "running");
      fx.turns[0]!.emitDelta("   \n  ");
      expect(env.daemon.commandBus.isTurnReplying("anna:global")).toBe(false);

      const steerRes = await client.call("chat.send", {
        channel: "anna",
        text: "change direction now",
        deliveryMode: "steer",
      });
      expect(steerRes.queued?.mode).toBe("steer");
      expect(steerRes.deferredToQueue).toBeUndefined();

      await waitUntil(
        () => fx.turns.length === 2 && !env.daemon.commandBus.isConversationBusy("anna:global"),
        8_000,
      );
      expect(fx.turns[0]!.aborted).toBe(true);
      expect(fx.turns[0]!.abortReason).toBe("steer");
      expect(fx.turns[1]!.prompt).toBe("change direction now");
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T109.2: Once first non-empty reply delta streams, steer on ANNA & Worker degrades to priority queue, never aborts, and auto-drains in order after end_turn", async () => {
    const fx = makeControlledFixture();
    const env = await createTestDaemon({ fixtureHandler: fx.handler });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      // --- Part A: ANNA global session ---
      await client.call("chat.send", { channel: "anna", text: "write full summary [hold]" });
      await waitUntil(() => fx.turns.length === 1);
      expect(env.daemon.commandBus.isTurnReplying("anna:global")).toBe(false);

      // Emit first non-empty assistant reply chunk -> enters replying state
      fx.turns[0]!.emitDelta("Here is the complete answer...");
      expect(env.daemon.commandBus.isTurnReplying("anna:global")).toBe(true);

      // Enqueue a plain queued message first, then send TWO steer requests (explicit steer + /steer OOB)
      const plainQ = await client.call("chat.send", {
        channel: "anna",
        text: "plain queued follow-up",
        deliveryMode: "queue",
      });
      expect(plainQ.queued?.mode).toBe("queue");

      const steer1 = await client.call("chat.send", {
        channel: "anna",
        text: "priority steer 1",
        deliveryMode: "steer",
      });
      expect(steer1.message).toBeNull();
      expect(steer1.deferredToQueue).toBe(true);
      expect(steer1.queued?.mode).toBe("queue");

      const steer2 = await client.call("chat.send", {
        channel: "anna",
        text: "/steer priority steer 2",
      });
      expect(steer2.deferredToQueue).toBe(true);
      expect(steer2.queued?.mode).toBe("queue");

      // Active replying turn MUST NOT have been aborted
      await Bun.sleep(100);
      expect(fx.turns[0]!.aborted).toBe(false);
      expect(fx.turns.length).toBe(1);

      // Queue bar shows prioritized FIFO order: [steer1, steer2, plainQ], all mode="queue"
      const listed = await client.call("chat.queue.list", {});
      const qItems = listed.queues["anna:global"] ?? [];
      expect(qItems.map((i) => `${i.text}:${i.mode}`)).toEqual([
        "priority steer 1:queue",
        "priority steer 2:queue",
        "plain queued follow-up:queue",
      ]);

      // Complete Turn 1 naturally -> full reply persisted without interrupted flag, then deferred items drain in order
      fx.turns[0]!.finish("Here is the complete answer... DONE.");
      await waitUntil(
        () => fx.turns.length === 4 && !env.daemon.commandBus.isConversationBusy("anna:global"),
        10_000,
      );
      expect(fx.turns[0]!.aborted).toBe(false);
      expect(fx.turns.map((t) => t.prompt)).toEqual([
        "write full summary [hold]",
        "priority steer 1",
        "priority steer 2",
        "plain queued follow-up",
      ]);

      const msgs = annaMessages(env).filter((m) => m.senderKind === "anna");
      expect(msgs[0]!.contentMd).toBe("Here is the complete answer... DONE.");
      expect(msgs[0]!.meta?.interrupted).toBeUndefined();
      expect((await client.call("chat.queue.list", {})).queues).toEqual({});

      // --- Part B: Sub-agent Worker direct session (`subagent:<id>`) ---
      const repoDir = await createTestGitRepo(env.tempRoot, "ReplyingWorkerRepo");
      const { project } = await client.call("project.create", {
        name: "ReplyingWorkerRepo",
        rootPath: repoDir,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Worker reply guard test",
        cliDriver: "claude",
        autoStart: false,
      });
      const workerAbortKey = `sub_agent:${subAgent.id}`;
      const workerConvKey = `subagent:${subAgent.id}`;

      const turnsBeforeWorker = fx.turns.length;
      await client.call("chat.send", {
        channel: "sub_agent",
        subAgentId: subAgent.id,
        text: "worker reply [hold]",
      });
      await waitUntil(() => fx.turns.length === turnsBeforeWorker + 1);
      const workerTurn = fx.turns[turnsBeforeWorker]!;
      expect(env.daemon.commandBus.isTurnReplying(workerAbortKey)).toBe(false);

      workerTurn.emitDelta("Worker streaming answer...");
      expect(env.daemon.commandBus.isTurnReplying(workerAbortKey)).toBe(true);

      const workerSteer = await client.call("chat.send", {
        channel: "sub_agent",
        subAgentId: subAgent.id,
        text: "worker follow-up after reply",
        deliveryMode: "steer",
      });
      expect(workerSteer.deferredToQueue).toBe(true);
      expect(workerSteer.queued?.mode).toBe("queue");
      await Bun.sleep(100);
      expect(workerTurn.aborted).toBe(false);

      workerTurn.finish("Worker streaming answer... COMPLETE.");
      await waitUntil(
        () =>
          fx.turns.length === turnsBeforeWorker + 2 &&
          !env.daemon.commandBus.isConversationBusy(workerConvKey),
        10_000,
      );
      expect(workerTurn.aborted).toBe(false);
      expect(fx.turns[turnsBeforeWorker + 1]!.prompt).toBe("worker follow-up after reply");
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T109.3: Promoting a queued item (chat.queue.promote, even repeatedly) while replying does NOT abort and jumps it to queue head", async () => {
    const fx = makeControlledFixture();
    const env = await createTestDaemon({ fixtureHandler: fx.handler });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      await client.call("chat.send", { channel: "anna", text: "streaming essay [hold]" });
      await waitUntil(() => fx.turns.length === 1);

      fx.turns[0]!.emitDelta("Paragraph 1...");
      expect(env.daemon.commandBus.isTurnReplying("anna:global")).toBe(true);

      const q1 = (await client.call("chat.send", { channel: "anna", text: "Q1 older", deliveryMode: "queue" })).queued!;
      const q2 = (await client.call("chat.send", { channel: "anna", text: "Q2 urgent", deliveryMode: "queue" })).queued!;

      // Promote Q2 while replying -> moves to head of queue with mode="queue", NO abort
      const prom1 = await client.call("chat.queue.promote", { queueId: q2.id });
      expect(prom1.promoted).toBe(true);
      expect(prom1.deferredToQueue).toBe(true);
      expect(prom1.items.map((i) => `${i.id}:${i.mode}`)).toEqual([
        `${q2.id}:queue`,
        `${q1.id}:queue`,
      ]);

      // Clicking promote a second time while still replying MUST STILL NOT abort
      const prom2 = await client.call("chat.queue.promote", { queueId: q2.id });
      expect(prom2.promoted).toBe(true);
      expect(prom2.deferredToQueue).toBe(true);
      expect(prom2.items.map((i) => i.id)).toEqual([q2.id, q1.id]);

      // Queue update event was broadcast to clients
      const qEv = (await client.waitForEvent(
        (ev) =>
          ev.type === "chat.queueUpdated" &&
          ev.payload.conversationKey === "anna:global" &&
          ev.payload.items[0]?.id === q2.id,
      )) as AnnaServerEvent<"chat.queueUpdated">;
      expect(qEv.payload.items[0]!.mode).toBe("queue");

      await Bun.sleep(100);
      expect(fx.turns[0]!.aborted).toBe(false);
      expect(fx.turns.length).toBe(1);

      // Finish Turn 1 naturally -> Q2 runs FIRST (Turn 2), then Q1 (Turn 3)
      fx.turns[0]!.finish("Paragraph 1... Paragraph 2.");
      await waitUntil(
        () => fx.turns.length === 3 && !env.daemon.commandBus.isConversationBusy("anna:global"),
        10_000,
      );
      expect(fx.turns[0]!.aborted).toBe(false);
      expect(fx.turns.map((t) => t.prompt)).toEqual([
        "streaming essay [hold]",
        "Q2 urgent",
        "Q1 older",
      ]);
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T109.4: Explicit user Stop (chat.abort, reason='user') and daemon shutdown STILL immediately interrupt a replying turn", async () => {
    const fx = makeControlledFixture();
    const env = await createTestDaemon({ fixtureHandler: fx.handler });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      await client.call("chat.send", { channel: "anna", text: "long streaming reply [hold]" });
      await waitUntil(() => fx.turns.length === 1);

      fx.turns[0]!.emitDelta("Streaming partial text before user stop...");
      expect(env.daemon.commandBus.isTurnReplying("anna:global")).toBe(true);

      // Explicit user Stop via chat.abort -> MUST abort immediately even while replying
      const abortRes = await client.call("chat.abort", { channel: "anna" });
      expect(abortRes.aborted).toBe(true);

      await waitUntil(() => !env.daemon.commandBus.isConversationBusy("anna:global"), 5_000);
      expect(fx.turns[0]!.aborted).toBe(true);
      expect(fx.turns[0]!.abortReason).toBe("user");
      expect(env.daemon.commandBus.isTurnReplying("anna:global")).toBe(false);

      const stoppedReply = annaMessages(env).find(
        (m) => m.senderKind === "anna" && m.contentMd.includes("Streaming partial text before user stop..."),
      );
      expect(stoppedReply?.meta?.interrupted).toBe("user");

      // Next turn starts fresh (not poisoned by previous turn's replying state) and daemon stop aborts cleanly
      await client.call("chat.send", { channel: "anna", text: "second streaming reply [hold]" });
      await waitUntil(() => fx.turns.length === 2);
      expect(env.daemon.commandBus.isTurnReplying("anna:global")).toBe(false);
      fx.turns[1]!.emitDelta("Second reply streaming...");
      expect(env.daemon.commandBus.isTurnReplying("anna:global")).toBe(true);

      await client.close();
      await env.daemon.stop();
      expect(fx.turns[1]!.aborted).toBe(true);
      expect(fx.turns[1]!.abortReason).toBe("daemon_shutdown");
    } finally {
      await env.cleanup();
    }
  }, 30_000);
});
