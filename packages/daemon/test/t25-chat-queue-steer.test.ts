import { describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import type { AnnaServerEvent, ChatQueueItemDTO, MessageDTO } from "@anna/shared";
import { AnnaDaemon } from "../src/daemon.ts";
import { ContractFixtureCliDriver, type FixtureTurnHandler } from "../src/harness/driver-factory.ts";
import { buildMergedQueuePrompt } from "../src/orchestrator/chat-queue.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

interface FixtureCall {
  prompt: string;
  externalSid: string | null;
  scope: string | undefined;
  cli: string;
  aborted?: boolean;
}

/**
 * Controllable fixture CLI: prompts containing "[slow]" stream a partial delta and then block until
 * released (`release()`) or aborted (returns the partial text with `aborted: true`, like ACP
 * session/cancel). Prompts containing "[boom]" throw. Sessions: a turn without a sid gets a new one;
 * a turn with a sid keeps it (resume).
 */
function makeFixture() {
  const calls: FixtureCall[] = [];
  const waiters: Array<() => void> = [];
  let sidCounter = 0;
  const handler: FixtureTurnHandler = async (req) => {
    const call: FixtureCall = {
      prompt: req.prompt,
      externalSid: req.externalSid ?? null,
      scope: req.sessionScopeKey,
      cli: req.cli,
    };
    calls.push(call);
    const sid = req.externalSid ?? `sess-${++sidCounter}`;
    req.onEvent({ type: "session_id", sessionId: sid });
    if (req.prompt.includes("[boom]")) throw new Error("fixture exploded");
    if (req.prompt.includes("[slow]")) {
      // Simulate pre-reply thinking phase (C-140: turns that have not emitted reply text deltas yet remain steerable)
      req.onEvent({
        type: "trace",
        item: { id: "t25-think", ts: Date.now(), kind: "thought", title: "Thinking...", status: "running" },
      });
      const outcome = await new Promise<"released" | "aborted">((resolve) => {
        const waiter = () => resolve("released");
        waiters.push(waiter);
        const onAbort = () => {
          const i = waiters.indexOf(waiter);
          if (i >= 0) waiters.splice(i, 1);
          resolve("aborted");
        };
        if (req.signal?.aborted) onAbort();
        req.signal?.addEventListener("abort", onAbort, { once: true });
      });
      if (outcome === "aborted") {
        call.aborted = true;
        return { text: "partial-answer", externalSid: sid, costUsd: 0, exitCode: 0, aborted: true };
      }
    }
    return { text: `reply to: ${req.prompt.slice(0, 300)}`, externalSid: sid, costUsd: 0, exitCode: 0, aborted: false };
  };
  return {
    calls,
    handler,
    /** Releases the oldest blocked "[slow]" turn. */
    release: () => waiters.shift()?.(),
    pendingSlow: () => waiters.length,
  };
}

const humanTexts = (msgs: MessageDTO[]) => msgs.filter((m) => m.senderKind === "human").map((m) => m.contentMd);

function history(env: { daemon: AnnaDaemon }, q: { channel: "anna" | "project" | "sub_agent"; projectId?: string }) {
  return env.daemon.repos.messages.listHistory({ ...q, limit: 200 }).messages;
}

describe("T25: running-turn message queue & steer", () => {
  test("T25.1 idle send runs now; busy send queues (no human message), journaled, list + snapshot + delta replay; turn end drains in the same session", async () => {
    const fx = makeFixture();
    const env = await createTestDaemon({ fixtureHandler: fx.handler });
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      await client.call("settings.update", { defaultBusySendMode: "queue" });
      const h1 = await client.call("system.hello", { clientName: "t25", clientVersion: "1", lastSeqId: 0 });
      expect(h1.snapshot?.chatQueues).toEqual({});

      const first = await client.call("chat.send", { channel: "anna", text: "first [slow]" });
      expect(first.message?.contentMd).toBe("first [slow]");
      expect(first.turnId).toBeTruthy();
      expect(first.queued).toBeNull();
      await waitUntil(() => fx.calls.length === 1);
      const seqBeforeQueue = env.daemon.journal.getLatestSeqId();

      const second = await client.call("chat.send", { channel: "anna", text: "second" });
      expect(second.message).toBeNull();
      expect(second.turnId).toBeNull();
      expect(second.queued).toMatchObject({ conversationKey: "anna:global", channel: "anna", mode: "queue", text: "second" });
      // No human message yet
      expect(humanTexts(history(env, { channel: "anna" }))).toEqual(["first [slow]"]);

      // Journaled (seqId > 0) chat.queueUpdated
      const qEv = (await client.waitForEvent(
        (ev) => ev.type === "chat.queueUpdated" && ev.payload.items.length === 1,
      )) as AnnaServerEvent<"chat.queueUpdated">;
      expect(qEv.seqId).toBeGreaterThan(0);
      expect(qEv.payload.conversationKey).toBe("anna:global");
      expect(qEv.payload.items[0]!.id).toBe(second.queued!.id);

      const listed = await client.call("chat.queue.list", {});
      expect(listed.queues["anna:global"]!.map((i) => i.id)).toEqual([second.queued!.id]);
      const h2 = await client.call("system.hello", { clientName: "t25", clientVersion: "1", lastSeqId: 0 });
      expect(h2.snapshot?.chatQueues?.["anna:global"]?.[0]?.id).toBe(second.queued!.id);
      const delta = await client.call("system.hello", {
        clientName: "t25",
        clientVersion: "1",
        lastSeqId: seqBeforeQueue,
        lastInstanceId: h1.instanceId,
      });
      expect(delta.syncMode).toBe("delta_replay");
      expect(delta.missedEvents?.some((e) => e.type === "chat.queueUpdated")).toBe(true);

      // Turn ends → the queued item runs in the SAME session; its human message is created now.
      fx.release();
      await waitUntil(() => fx.calls.length === 2);
      expect(fx.calls[1]!.prompt).toBe("second");
      expect(fx.calls[0]!.externalSid).toBeNull();
      expect(fx.calls[1]!.externalSid).toBe("sess-1");
      expect(fx.calls[1]!.scope).toBe("anna:global");
      await waitUntil(() => history(env, { channel: "anna" }).filter((m) => m.senderKind === "anna").length === 2);
      const hist = history(env, { channel: "anna" });
      expect(hist.map((m) => `${m.senderKind}:${m.contentMd.slice(0, 22)}`)).toEqual([
        "human:first [slow]",
        "anna:reply to: first [slow]",
        "human:second",
        "anna:reply to: second",
      ]);
      const secondMsg = hist.find((m) => m.contentMd === "second")!;
      expect(secondMsg.meta).toMatchObject({ queueId: second.queued!.id, deliveryMode: "queue" });
      expect((await client.call("chat.queue.list", {})).queues).toEqual({});
      await client.waitForEvent((ev) => ev.type === "chat.queueUpdated" && ev.payload.items.length === 0);
      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test("T25.2 several queued items merge into ONE turn (numbered, in order), one human message each", async () => {
    const fx = makeFixture();
    const env = await createTestDaemon({ fixtureHandler: fx.handler });
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      await client.call("settings.update", { defaultBusySendMode: "queue" });
      await client.call("chat.send", { channel: "anna", text: "busy [slow]" });
      await waitUntil(() => fx.calls.length === 1);
      const ids: string[] = [];
      for (const t of ["q1", "q2", "q3"]) {
        const r = await client.call("chat.send", { channel: "anna", text: t });
        ids.push(r.queued!.id);
      }
      expect((await client.call("chat.queue.list", {})).queues["anna:global"]!.map((i) => i.id)).toEqual(ids);

      fx.release();
      await waitUntil(() => history(env, { channel: "anna" }).filter((m) => m.senderKind === "anna").length === 2);
      await Bun.sleep(150);
      expect(fx.calls.length).toBe(2);
      const merged = fx.calls[1]!.prompt;
      expect(merged).toBe(buildMergedQueuePrompt(["q1", "q2", "q3"]));
      expect(merged).toContain('<queued_message index="1" of="3">\nq1\n</queued_message>');
      expect(merged.indexOf("q1")).toBeLessThan(merged.indexOf("q2"));
      expect(merged.indexOf("q2")).toBeLessThan(merged.indexOf("q3"));
      expect(fx.calls[1]!.externalSid).toBe("sess-1");

      const hist = history(env, { channel: "anna" });
      expect(humanTexts(hist)).toEqual(["busy [slow]", "q1", "q2", "q3"]);
      const batch = hist.filter((m) => ["q1", "q2", "q3"].includes(m.contentMd));
      const batchMeta = batch.map((m) => m.meta?.queueBatch as { index: number; count: number; turnId: string });
      expect(batchMeta.map((b) => b.index)).toEqual([1, 2, 3]);
      expect(batchMeta.every((b) => b.count === 3 && b.turnId === batchMeta[0]!.turnId)).toBe(true);
      // The reply comes after all three human messages
      expect(hist[hist.length - 1]!.senderKind).toBe("anna");
      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test("T25.3 steer: running turn aborted gracefully, partial reply persisted (interrupted), steer runs next before older queued items, same session", async () => {
    const fx = makeFixture();
    const env = await createTestDaemon({ fixtureHandler: fx.handler });
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      await client.call("settings.update", { defaultBusySendMode: "queue" });
      const repoDir = await createTestGitRepo(env.tempRoot, "SteerProj");
      const { project } = await client.call("project.create", { name: "SteerProj", rootPath: repoDir });
      // Legacy channel="project" redirects transparently to anna:global with project context
      const conv = "anna:global";

      await client.call("chat.send", { channel: "project", projectId: project.id, text: "work [slow]" });
      await waitUntil(() => fx.calls.length === 1);
      const older = await client.call("chat.send", { channel: "project", projectId: project.id, text: "older queued" });
      expect(older.queued?.mode).toBe("queue");
      const steer = await client.call("chat.send", {
        channel: "project",
        projectId: project.id,
        text: "STEER now",
        deliveryMode: "steer",
      });
      expect(steer.message).toBeNull();
      expect(steer.queued).toMatchObject({ mode: "steer", conversationKey: conv, projectId: project.id });

      await waitUntil(() => fx.calls.length >= 3, 10_000);
      expect(fx.calls[0]!.aborted).toBe(true);
      expect(fx.calls.map((c) => c.prompt)).toEqual([
        `[项目上下文: SteerProj (${project.id})]\nwork [slow]`,
        `[项目上下文: SteerProj (${project.id})]\nSTEER now`,
        `[项目上下文: SteerProj (${project.id})]\nolder queued`,
      ]);
      // Same session throughout: resumed sid, same pooled scope (no fresh session → no handoff).
      expect(fx.calls[1]!.externalSid).toBe("sess-1");
      expect(fx.calls[2]!.externalSid).toBe("sess-1");
      expect(fx.calls.every((c) => c.scope === conv)).toBe(true);

      await waitUntil(
        () => history(env, { channel: "anna" }).filter((m) => m.senderKind === "anna").length === 3,
      );
      const hist = history(env, { channel: "anna" });
      const convo = hist.filter((m) => m.senderKind === "human" || m.senderKind === "anna");
      expect(convo.map((m) => `${m.senderKind}:${m.contentMd.slice(0, 26)}`)).toEqual([
        "human:work [slow]",
        "anna:partial-answer",
        "human:STEER now",
        "anna:reply to: [项目上下文: SteerPro",
        "human:older queued",
        "anna:reply to: [项目上下文: SteerPro",
      ]);
      expect(convo[1]!.meta?.interrupted).toBe("steer");
      expect(convo[3]!.meta?.interrupted).toBeUndefined();
      expect(convo[2]!.meta).toMatchObject({ queueId: steer.queued!.id, deliveryMode: "steer" });
      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test("T25.4 cancel / promote, including the dequeue and abort races (nothing runs twice)", async () => {
    const fx = makeFixture();
    const env = await createTestDaemon({ fixtureHandler: fx.handler });
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      await client.call("settings.update", { defaultBusySendMode: "queue" });
      const bus = env.daemon.commandBus;
      const countPrompt = (p: string) => fx.calls.filter((c) => c.prompt === p).length;

      await client.call("chat.send", { channel: "anna", text: "x [slow]" });
      await waitUntil(() => fx.calls.length === 1);
      const a = (await client.call("chat.send", { channel: "anna", text: "A" })).queued!;
      const b = (await client.call("chat.send", { channel: "anna", text: "B" })).queued!;
      const c = (await client.call("chat.send", { channel: "anna", text: "C" })).queued!;

      const cancelB = await client.call("chat.queue.cancel", { queueId: b.id });
      expect(cancelB.cancelled).toBe(true);
      expect(cancelB.conversationKey).toBe("anna:global");
      expect(cancelB.items.map((i) => i.id)).toEqual([a.id, c.id]);
      expect((await client.call("chat.queue.cancel", { queueId: b.id })).cancelled).toBe(false);

      // Promote C → steer at the head, running turn aborted; C runs alone, then A.
      const promC = await client.call("chat.queue.promote", { queueId: c.id });
      expect(promC.promoted).toBe(true);
      expect(promC.items.map((i) => `${i.id}:${i.mode}`)).toEqual([`${c.id}:steer`, `${a.id}:queue`]);
      await waitUntil(() => fx.calls.length >= 3);
      expect(fx.calls.map((x) => x.prompt)).toEqual(["x [slow]", "C", "A"]);
      expect(fx.calls[0]!.aborted).toBe(true);
      expect((await client.call("chat.queue.promote", { queueId: c.id })).promoted).toBe(false);
      await waitUntil(() => !bus.isConversationBusy("anna:global"));

      // Race 1: cancel the only queued item while the drain is in its async pre-check → never runs.
      await client.call("chat.send", { channel: "anna", text: "y [slow]" });
      await waitUntil(() => fx.pendingSlow() === 1);
      const d = (await client.call("chat.send", { channel: "anna", text: "D" })).queued!;
      fx.release();
      await waitUntil(() => !env.daemon.commandBus["liveTurns"].has("anna:global"));
      // Drain is scheduled on a macrotask after the turn ended; cancel races it.
      const raced = bus.cancelQueued(d.id);
      await Bun.sleep(300);
      expect(countPrompt("D")).toBe(raced.cancelled ? 0 : 1);
      expect(humanTexts(history(env, { channel: "anna" })).filter((t) => t === "D").length).toBe(raced.cancelled ? 0 : 1);
      await waitUntil(() => !bus.isConversationBusy("anna:global"));

      // Race 1b (deterministic): drain reserved + awaiting its pre-check, cancel lands in between.
      const e = bus["enqueueChat"](
        { conversationKey: "anna:global", channel: "anna", projectId: null, subAgentId: null },
        { text: "E", attachments: [], mode: "queue", routedFrom: null },
      ) as ChatQueueItemDTO;
      const drainP = bus["drainConversation"]("anna:global") as Promise<unknown>;
      expect(bus.isConversationBusy("anna:global")).toBe(true);
      expect(bus.cancelQueued(e.id).cancelled).toBe(true);
      expect(await drainP).toBeNull();
      expect(countPrompt("E")).toBe(0);
      expect(bus.isConversationBusy("anna:global")).toBe(false);

      // Race 2: promote during the abort race (steer F aborts; promote G while the turn is settling).
      await client.call("chat.send", { channel: "anna", text: "z [slow]" });
      await waitUntil(() => fx.pendingSlow() === 1);
      const before = fx.calls.length;
      const g = (await client.call("chat.send", { channel: "anna", text: "G" })).queued!;
      const f = (await client.call("chat.send", { channel: "anna", text: "F", deliveryMode: "steer" })).queued!;
      const promG = bus.promoteQueued(g.id);
      const promF = bus.promoteQueued(f.id); // already a steer → keeps its place
      expect(promG.promoted).toBe(true);
      expect(promF.promoted).toBe(true);
      await waitUntil(() => fx.calls.length >= before + 2);
      await Bun.sleep(300);
      expect(fx.calls.slice(before - 1).map((x) => x.prompt)).toEqual(["z [slow]", "F", "G"]);
      expect(countPrompt("F")).toBe(1);
      expect(countPrompt("G")).toBe(1);
      expect((await client.call("chat.queue.list", {})).queues).toEqual({});
      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test("T25.5 turn ending in error still drains; breaker pauses the queue (items intact) and resumes it", async () => {
    const fx = makeFixture();
    const env = await createTestDaemon({ fixtureHandler: fx.handler });
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      await client.call("settings.update", { defaultBusySendMode: "queue" });
      await client.call("chat.send", { channel: "anna", text: "first [slow] [boom]" });
      // [boom] throws before blocking → the turn errors immediately; send while it may still be busy.
      await client.call("chat.send", { channel: "anna", text: "after error" });
      await waitUntil(() => fx.calls.some((c) => c.prompt === "after error"));
      await waitUntil(() =>
        history(env, { channel: "anna" }).some((m) => m.senderKind === "system" && m.contentMd.includes("fixture exploded")),
      );

      // Breaker: running turn aborted, queued item NOT run, stays pending; release → drains.
      await waitUntil(() => !env.daemon.commandBus.isConversationBusy("anna:global"));
      await client.call("chat.send", { channel: "anna", text: "long [slow]" });
      await waitUntil(() => fx.pendingSlow() === 1);
      const held = (await client.call("chat.send", { channel: "anna", text: "held" })).queued!;
      await client.call("system.toggleBreaker", { active: true });
      await waitUntil(() => !env.daemon.commandBus.isConversationBusy("anna:global"));
      await Bun.sleep(300);
      expect(fx.calls.some((c) => c.prompt === "held")).toBe(false);
      expect((await client.call("chat.queue.list", {})).queues["anna:global"]!.map((i) => i.id)).toEqual([held.id]);
      await expect(client.call("chat.send", { channel: "anna", text: "while tripped" })).rejects.toThrow();

      await client.call("system.toggleBreaker", { active: false });
      await waitUntil(() => fx.calls.some((c) => c.prompt === "held"));
      expect((await client.call("chat.queue.list", {})).queues).toEqual({});
      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test("T25.6 queue persists across a daemon restart (with autoResumeOnRestart=false, stop leaves rows intact, boot does not auto-run, next send drains in order)", async () => {
    const fx = makeFixture();
    const env = await createTestDaemon({ fixtureHandler: fx.handler });
    let daemon2: AnnaDaemon | null = null;
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      await client.call("settings.update", { autoResumeOnRestart: false, defaultBusySendMode: "queue" });
      await client.call("chat.send", { channel: "anna", text: "boot [slow]" });
      await waitUntil(() => fx.pendingSlow() === 1);
      const survivor = (await client.call("chat.send", { channel: "anna", text: "survivor" })).queued!;
      await client.close();
      await env.daemon.stop();
      expect(fx.calls.some((c) => c.prompt === "survivor")).toBe(false);

      const fx2 = makeFixture();
      daemon2 = new AnnaDaemon({ annaHome: env.annaHome, port: 0, writeDiscoveryFile: false, startBackgroundTimers: false });
      for (const cli of ["claude", "codex", "opencode", "antigravity"] as const) {
        daemon2.driverFactory.setDriverOverride(cli, new ContractFixtureCliDriver(cli, fx2.handler));
      }
      const info = daemon2.start();
      const c2 = await TestWsClient.connect(info.wsUrl, info.token);
      const listed = await c2.call("chat.queue.list", {});
      expect(listed.queues["anna:global"]!.map((i) => i.id)).toEqual([survivor.id]);
      const hello = await c2.call("system.hello", { clientName: "t25", clientVersion: "1", lastSeqId: 0 });
      expect(hello.snapshot?.chatQueues?.["anna:global"]?.[0]?.text).toBe("survivor");
      await Bun.sleep(300);
      expect(fx2.calls.length).toBe(0); // safe boot: nothing auto-runs

      // Next send to the idle conversation: appended after the survivor, both merged into one turn.
      const next = await c2.call("chat.send", { channel: "anna", text: "next" });
      expect(next.queued).toBeNull();
      expect(next.message?.contentMd).toBe("next");
      expect(next.turnId).toBeTruthy();
      await waitUntil(() => fx2.calls.length === 1);
      expect(fx2.calls[0]!.prompt).toBe(buildMergedQueuePrompt(["survivor", "next"]));
      expect(fx2.calls[0]!.externalSid).toBe("sess-1"); // the pre-restart session is resumed
      const humans = humanTexts(daemon2.repos.messages.listHistory({ channel: "anna", limit: 200 }).messages);
      expect(humans).toEqual(["boot [slow]", "survivor", "next"]);
      await c2.close();
    } finally {
      await daemon2?.stop();
      await env.cleanup();
      rmSync(env.tempRoot, { recursive: true, force: true });
    }
  }, 30_000);

  test("T25.7 routedFrom direct mail & legacy channel=project redirect transparently to anna:global with project context", async () => {
    const fx = makeFixture();
    const env = await createTestDaemon({ fixtureHandler: fx.handler });
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      await client.call("settings.update", { defaultBusySendMode: "queue" });
      const repoDir = await createTestGitRepo(env.tempRoot, "MailProj");
      const { project } = await client.call("project.create", { name: "MailProj", rootPath: repoDir });

      const mail = await client.call("chat.send", {
        channel: "anna",
        projectId: project.id,
        text: "direct mail [slow]",
        routedFrom: "anna_console_direct",
      });
      expect(mail.message?.channel).toBe("anna");
      expect(mail.message?.projectId).toBe(project.id);
      expect(mail.message?.meta?.routedFrom).toBe("anna_console_direct");
      await waitUntil(() => fx.calls.length === 1);
      expect(fx.calls[0]!.scope).toBe("anna:global");
      expect(fx.calls[0]!.prompt).toContain(`[项目上下文: MailProj (${project.id})]`);

      const followUp = await client.call("chat.send", {
        channel: "project",
        projectId: project.id,
        text: "briefing follow-up",
        routedFrom: "anna_briefing_followup",
      });
      expect(followUp.queued).toMatchObject({
        conversationKey: "anna:global",
        channel: "anna",
        projectId: project.id,
        routedFrom: "anna_briefing_followup",
      });
      fx.release();
      await waitUntil(() => fx.calls.length === 2);
      expect(fx.calls[1]!.prompt).toContain(`[项目上下文: MailProj (${project.id})]`);
      await waitUntil(
        () => history(env, { channel: "anna" }).filter((m) => m.senderKind === "anna").length === 2,
      );
      const annaHist = history(env, { channel: "anna" });
      const fu = annaHist.find((m) => m.contentMd === "briefing follow-up")!;
      expect(fu.meta?.routedFrom).toBe("anna_briefing_followup");
      expect(fu.projectId).toBe(project.id);

      // Captain channel is never invoked
      expect(fx.calls.some((c) => c.scope === `project:${project.id}`)).toBe(false);
      await expect(
        client.call("chat.send", { channel: "anna", text: "no target", routedFrom: "anna_console_direct" }),
      ).rejects.toThrow();
      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);
});
