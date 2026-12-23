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

describe("T109 (C-140 / C-285): Steer genuinely interrupts active replying turns while settling still defers safely", () => {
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

  test("T109.2: Explicit steer & /steer while active turn is replying genuinely interrupt ANNA & Worker, preserve partial reply, and run steered messages immediately ahead of plain queued items", async () => {
    const fx = makeControlledFixture();
    const env = await createTestDaemon({ fixtureHandler: fx.handler });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      // --- Part A: ANNA global session ---
      await client.call("chat.send", { channel: "anna", text: "write full summary [hold]" });
      await waitUntil(() => fx.turns.length === 1);
      expect(env.daemon.commandBus.isTurnReplying("anna:global")).toBe(false);

      // Emit first non-empty assistant reply chunk -> enters replying state
      fx.turns[0]!.emitDelta("Here is the partial answer before steer...");
      expect(env.daemon.commandBus.isTurnReplying("anna:global")).toBe(true);

      // Enqueue a plain queued message first, then send explicit steer while replying
      const plainQ = await client.call("chat.send", {
        channel: "anna",
        text: "plain queued follow-up",
        deliveryMode: "queue",
      });
      expect(plainQ.queued?.mode).toBe("queue");

      const steer1 = await client.call("chat.send", {
        channel: "anna",
        text: "urgent steer while replying",
        deliveryMode: "steer",
      });
      expect(steer1.message).toBeNull();
      expect(steer1.deferredToQueue).toBeUndefined();
      expect(steer1.deferReason).toBeUndefined();
      expect(steer1.queued?.mode).toBe("steer");

      // Active replying turn MUST be interrupted immediately and steered message runs BEFORE plainQ
      await waitUntil(
        () => fx.turns.length === 3 && !env.daemon.commandBus.isConversationBusy("anna:global"),
        10_000,
      );
      expect(fx.turns[0]!.aborted).toBe(true);
      expect(fx.turns[0]!.abortReason).toBe("steer");
      expect(fx.turns.map((t) => t.prompt)).toEqual([
        "write full summary [hold]",
        "urgent steer while replying",
        "plain queued follow-up",
      ]);

      const msgs = annaMessages(env).filter((m) => m.senderKind === "anna");
      expect(msgs[0]!.contentMd).toBe("Here is the partial answer before steer...");
      expect(msgs[0]!.meta?.interrupted).toBe("steer");
      expect((await client.call("chat.queue.list", {})).queues).toEqual({});

      // Also verify `/steer` OOB command genuinely interrupts an active replying turn
      await client.call("chat.send", { channel: "anna", text: "second long reply [hold]" });
      await waitUntil(() => fx.turns.length === 4);
      fx.turns[3]!.emitDelta("Streaming second reply...");
      expect(env.daemon.commandBus.isTurnReplying("anna:global")).toBe(true);

      const oobSteer = await client.call("chat.send", {
        channel: "anna",
        text: "/steer switch immediately via slash",
      });
      expect(oobSteer.deferredToQueue).toBeUndefined();
      expect(oobSteer.queued?.mode).toBe("steer");

      await waitUntil(
        () => fx.turns.length === 5 && !env.daemon.commandBus.isConversationBusy("anna:global"),
        10_000,
      );
      expect(fx.turns[3]!.aborted).toBe(true);
      expect(fx.turns[3]!.abortReason).toBe("steer");
      expect(fx.turns[4]!.prompt).toBe("switch immediately via slash");

      // --- Part B: Sub-agent Worker direct session (`subagent:<id>`) ---
      const repoDir = await createTestGitRepo(env.tempRoot, "ReplyingWorkerRepo");
      const { project } = await client.call("project.create", {
        name: "ReplyingWorkerRepo",
        rootPath: repoDir,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Worker reply steer test",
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

      workerTurn.emitDelta("Worker streaming partial answer...");
      expect(env.daemon.commandBus.isTurnReplying(workerAbortKey)).toBe(true);

      const workerSteer = await client.call("chat.send", {
        channel: "sub_agent",
        subAgentId: subAgent.id,
        text: "worker urgent steer",
        deliveryMode: "steer",
      });
      expect(workerSteer.deferredToQueue).toBeUndefined();
      expect(workerSteer.queued?.mode).toBe("steer");

      await waitUntil(
        () =>
          fx.turns.length === turnsBeforeWorker + 2 &&
          !env.daemon.commandBus.isConversationBusy(workerConvKey),
        10_000,
      );
      expect(workerTurn.aborted).toBe(true);
      expect(workerTurn.abortReason).toBe("steer");
      expect(fx.turns[turnsBeforeWorker + 1]!.prompt).toBe("worker urgent steer");
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T109.3: Promoting a queued item (chat.queue.promote) while replying genuinely steers & aborts; settling still safely defers with deferReason='settling' + prioritized=true", async () => {
    const fx = makeControlledFixture();
    const env = await createTestDaemon({ fixtureHandler: fx.handler });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      // Part A: Active replying turn -> promote genuinely promotes to steer and interrupts immediately
      await client.call("chat.send", { channel: "anna", text: "streaming essay [hold]" });
      await waitUntil(() => fx.turns.length === 1);

      fx.turns[0]!.emitDelta("Paragraph 1...");
      expect(env.daemon.commandBus.isTurnReplying("anna:global")).toBe(true);

      const q1 = (await client.call("chat.send", { channel: "anna", text: "Q1 older", deliveryMode: "queue" })).queued!;
      const q2 = (await client.call("chat.send", { channel: "anna", text: "Q2 urgent", deliveryMode: "queue" })).queued!;

      const prom = await client.call("chat.queue.promote", { queueId: q2.id });
      expect(prom.promoted).toBe(true);
      expect(prom.deferredToQueue).toBeUndefined();
      expect(prom.deferReason).toBeUndefined();
      expect(prom.items.map((i) => `${i.id}:${i.mode}`)).toEqual([
        `${q2.id}:steer`,
        `${q1.id}:queue`,
      ]);

      await waitUntil(
        () => fx.turns.length === 3 && !env.daemon.commandBus.isConversationBusy("anna:global"),
        10_000,
      );
      expect(fx.turns[0]!.aborted).toBe(true);
      expect(fx.turns[0]!.abortReason).toBe("steer");
      expect(fx.turns.map((t) => t.prompt)).toEqual([
        "streaming essay [hold]",
        "Q2 urgent",
        "Q1 older",
      ]);

      // Part B: Post-CLI settling teardown -> promote MUST still defer cleanly with deferReason="settling" & prioritized=true
      await client.call("chat.send", { channel: "anna", text: "settling essay [hold]" });
      await waitUntil(() => fx.turns.length === 4);
      const sq1 = (await client.call("chat.send", { channel: "anna", text: "SQ1 older", deliveryMode: "queue" })).queued!;
      const sq2 = (await client.call("chat.send", { channel: "anna", text: "SQ2 urgent", deliveryMode: "queue" })).queued!;

      env.daemon.commandBus.markTurnSettling("anna:global");
      const promSettling = await client.call("chat.queue.promote", { queueId: sq2.id });
      expect(promSettling.promoted).toBe(true);
      expect(promSettling.deferredToQueue).toBe(true);
      expect(promSettling.deferReason).toBe("settling");
      expect(promSettling.items.map((i) => `${i.id}:${i.mode}:${Boolean(i.prioritized)}`)).toEqual([
        `${sq2.id}:queue:true`,
        `${sq1.id}:queue:false`,
      ]);

      const qEv = (await client.waitForEvent(
        (ev) =>
          ev.type === "chat.queueUpdated" &&
          ev.payload.conversationKey === "anna:global" &&
          ev.payload.items[0]?.id === sq2.id,
      )) as AnnaServerEvent<"chat.queueUpdated">;
      expect(qEv.payload.items[0]!.mode).toBe("queue");
      expect(qEv.payload.items[0]!.prioritized).toBe(true);
      expect(qEv.payload.items[1]?.prioritized).toBeUndefined();

      expect(fx.turns[3]!.aborted).toBe(false);
      fx.turns[3]!.finish("Settled cleanly.");
      await waitUntil(
        () => fx.turns.length === 6 && !env.daemon.commandBus.isConversationBusy("anna:global"),
        10_000,
      );
      expect(fx.turns[3]!.aborted).toBe(false);
      expect(fx.turns.slice(3).map((t) => t.prompt)).toEqual([
        "settling essay [hold]",
        "SQ2 urgent",
        "SQ1 older",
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

  test("T109.5 (C-277): Tool execution after brief narration clears replying state so chat.queue.promote genuinely steers; settling returns deferReason='settling' + prioritized=true", async () => {
    const fx = makeControlledFixture();
    const env = await createTestDaemon({ fixtureHandler: fx.handler });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      await client.call("chat.send", { channel: "anna", text: "narration then tool [hold]" });
      await waitUntil(() => fx.turns.length === 1);

      // Brief narration text marks turn replying...
      fx.turns[0]!.emitDelta("好的，我先排查一下...");
      expect(env.daemon.commandBus.isTurnReplying("anna:global")).toBe(true);

      // ...then entering a running tool call clears replying state so mid-turn steer is NOT stuck!
      fx.turns[0]!.emitTool("anna_inspect_worker", "running");
      expect(env.daemon.commandBus.isTurnReplying("anna:global")).toBe(false);

      const q = (
        await client.call("chat.send", {
          channel: "anna",
          text: "改查另一个问题",
          deliveryMode: "queue",
        })
      ).queued!;
      const prom = await client.call("chat.queue.promote", { queueId: q.id });
      expect(prom.promoted).toBe(true);
      expect(prom.deferredToQueue).toBeUndefined();
      expect(prom.deferReason).toBeUndefined();
      expect(prom.items[0]?.mode).toBe("steer");

      await waitUntil(
        () => fx.turns.length === 2 && !env.daemon.commandBus.isConversationBusy("anna:global"),
        8_000,
      );
      expect(fx.turns[0]!.aborted).toBe(true);
      expect(fx.turns[0]!.abortReason).toBe("steer");
      expect(fx.turns[1]!.prompt).toBe("改查另一个问题");
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);
});
