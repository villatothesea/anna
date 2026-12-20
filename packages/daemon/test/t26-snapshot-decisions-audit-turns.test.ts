import { describe, expect, test } from "bun:test";
import { PROJECT_RECENT_MESSAGES_LIMIT, type AgentTurnSummaryDTO, type AnnaServerEvent, type MessageSenderKind } from "@anna/shared";
import { createTestDaemon, createTestGitRepo, TestWsClient } from "./helpers.ts";

describe("T26: snapshot project messages + pending decisions, audit.list turn summaries", () => {
  test("T26.1 snapshot carries each active project's newest human/bot messages (capped, oldest first) and pending decisions", async () => {
    const env = await createTestDaemon();
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const repoA = await createTestGitRepo(env.tempRoot, "SnapA");
      const repoB = await createTestGitRepo(env.tempRoot, "SnapB");
      const repoC = await createTestGitRepo(env.tempRoot, "SnapC");
      const { project: a } = await client.call("project.create", { name: "SnapA", rootPath: repoA });
      const { project: b } = await client.call("project.create", { name: "SnapB", rootPath: repoB });
      const { project: c } = await client.call("project.create", { name: "SnapC", rootPath: repoC });

      const msgs = env.daemon.repos.messages;
      let seq = env.daemon.journal.getLatestSeqId() + 1000;
      const put = (projectId: string, senderKind: MessageSenderKind, contentMd: string, channel: "project" | "anna" = "project") =>
        msgs.create({ seqId: seq++, channel, projectId: channel === "project" ? projectId : null, senderKind, senderName: "x", contentMd });

      // A: PROJECT_RECENT_MESSAGES_LIMIT + 2 human / bot messages + noise that must never be picked (system / decision / other channels)
      const aTotal = PROJECT_RECENT_MESSAGES_LIMIT + 2;
      const aIds: string[] = [];
      for (let i = 0; i < aTotal; i++) aIds.push(put(a.id, i % 2 === 0 ? "captain" : "human", `A-${i}`).id);
      put(a.id, "system", "A-system-newest");
      put(a.id, "decision", "A-decision-newest");
      put(a.id, "anna", "anna-channel", "anna");
      // B: 2 messages (fewer than the cap)
      const bIds = [put(b.id, "worker", "B-0").id, put(b.id, "anna", "B-1").id];
      // C: archived → omitted
      put(c.id, "captain", "C-0");
      await client.call("project.archive", { projectId: c.id });

      // A pending decision card (DecisionGate posts its own `decision` message, excluded above)
      const created = env.daemon.decisionGate.createCard({
        projectId: a.id,
        sourceKind: "mcp_ask",
        category: "Arch",
        title: "Pick a DB",
        description: "SQLite or Postgres?",
        options: [
          { id: "sqlite", label: "SQLite", sub: "embedded", rec: true },
          { id: "pg", label: "Postgres", sub: "server" },
        ],
      });
      const cardId = created.card!.id;

      const hello = await client.call("system.hello", { clientName: "t26", clientVersion: "1", lastSeqId: 0 });
      expect(hello.syncMode).toBe("full_snapshot");
      const snap = hello.snapshot!;
      // S4 M-3: deprecated projectRecentMessages is omitted from system.hello to keep snapshot payload slim
      expect(PROJECT_RECENT_MESSAGES_LIMIT).toBe(30);
      expect(snap.projectRecentMessages).toBeUndefined();

      // Pending decisions in the snapshot (the desktop hydrates its decision cards from these)
      expect(snap.pendingDecisions.map((d) => d.id)).toEqual([cardId]);
      expect(snap.pendingDecisions[0]).toMatchObject({ projectId: a.id, status: "pending", title: "Pick a DB" });

      // Resolving emits decision.resolved with the resolved card; the next snapshot has no pending card
      const resolvedEv = client.waitForEvent((ev) => ev.type === "decision.resolved");
      const res = await client.call("decision.resolve", { decisionId: cardId, optionId: "sqlite", resolvedFromChannel: "anna" });
      expect(res.status).toBe("resolved");
      const ev = (await resolvedEv) as AnnaServerEvent<"decision.resolved">;
      expect(ev.payload.card).toMatchObject({ id: cardId, status: "resolved", chosenOptionId: "sqlite" });
      const hello2 = await client.call("system.hello", { clientName: "t26b", clientVersion: "1", lastSeqId: 0 });
      expect(hello2.snapshot!.pendingDecisions).toEqual([]);

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test("T26.2 audit.list returns the summaries (usage / model / duration) of the turns its items reference", async () => {
    const env = await createTestDaemon();
    try {
      const repo = env.daemon.repos.agentTraces;
      const scope = { kind: "anna" as const, id: "anna", name: "ANNA", projectId: null };
      const now = Date.now();
      const t1: AgentTurnSummaryDTO = {
        turnId: "turn-u1",
        scope,
        cli: "claude",
        startedAt: now - 5000,
        endedAt: now - 800,
        status: "ok",
        stepCount: 2,
        toolCallCount: 1,
        durationMs: 4200,
        modelId: "claude-sonnet-4-5",
        usage: { inputTokens: 1000, cacheCreationTokens: 500, cacheReadTokens: 3500, outputTokens: 800, thinkingTokens: null },
      };
      const t2: AgentTurnSummaryDTO = {
        turnId: "turn-u2",
        scope,
        cli: "antigravity",
        startedAt: now - 700,
        endedAt: now - 100,
        status: "ok",
        stepCount: 1,
        toolCallCount: 0,
        durationMs: 600,
        modelId: null,
        usage: null,
      };
      repo.upsertTurn(t1);
      repo.upsertTurn(t2);
      repo.upsertTurn({ ...t2, turnId: "turn-unreferenced" });
      repo.upsertItem(scope, { id: "s1", turnId: "turn-u1", ts: now - 4000, kind: "tool", title: "Shell: ls", toolName: "Shell", status: "ok" });
      repo.upsertItem(scope, { id: "s2", turnId: "turn-u1", ts: now - 3000, kind: "thought", title: "Thinking" });
      repo.upsertItem(scope, { id: "s3", turnId: "turn-u2", ts: now - 500, kind: "info", title: "notice" });
      repo.upsertItem(scope, { id: "s4", turnId: "turn-gone", ts: now - 400, kind: "info", title: "turn row trimmed" });

      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const all = await client.call("audit.list", {});
      expect(all.items.map((e) => e.item.id)).toEqual(["s4", "s3", "s2", "s1"]);
      const turns = all.turns!;
      expect(Object.keys(turns).sort()).toEqual(["turn-u1", "turn-u2"]);
      expect(turns["turn-u1"]).toMatchObject({
        turnId: "turn-u1",
        cli: "claude",
        status: "ok",
        durationMs: 4200,
        modelId: "claude-sonnet-4-5",
        usage: { inputTokens: 1000, cacheCreationTokens: 500, cacheReadTokens: 3500, outputTokens: 800, thinkingTokens: null },
        scope,
      });
      expect(turns["turn-u1"]!.cacheHitPct).toBeCloseTo(70, 5);
      expect(turns["turn-u2"]).toMatchObject({ cli: "antigravity", usage: null, modelId: null, cacheHitPct: null, durationMs: 600 });

      // Only the turns of the returned page
      const page = await client.call("audit.list", { limit: 1, beforeTs: now - 450 });
      expect(page.items.map((e) => e.item.id)).toEqual(["s3"]);
      expect(Object.keys(page.turns!)).toEqual(["turn-u2"]);
      const none = await client.call("audit.list", { turnId: "nope" });
      expect(none.items).toEqual([]);
      expect(none.turns).toEqual({});

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);
});
