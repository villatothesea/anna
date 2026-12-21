import { describe, expect, test } from "bun:test";
import type { AgentTurnSummaryDTO } from "@anna/shared";
import { resolveAuditSinceMs } from "../src/db/repos/agent-trace.repo.ts";
import { createTestDaemon, TestWsClient } from "./helpers.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

function makeTurn(overrides: Partial<AgentTurnSummaryDTO> & { turnId: string }): AgentTurnSummaryDTO {
  const startedAt = overrides.startedAt ?? Date.now() - 10_000;
  const durationMs = overrides.durationMs === undefined ? 4000 : overrides.durationMs;
  const endedAt =
    overrides.endedAt === undefined
      ? durationMs !== null
        ? startedAt + durationMs
        : null
      : overrides.endedAt;
  return {
    scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
    cli: "claude",
    modelId: "claude-opus-4-6",
    startedAt,
    endedAt,
    status: "ok",
    stepCount: 3,
    toolCallCount: 2,
    durationMs,
    usage: {
      inputTokens: 1000,
      cacheCreationTokens: 500,
      cacheReadTokens: 8500,
      outputTokens: 400,
      thinkingTokens: null,
    },
    cacheHitPct: 85,
    ...overrides,
  };
}

describe("T33: Audit multi-dimensional usage stats (SQL filtering + byModel/byCli/byScope + RPC)", () => {
  test("T33.1 repo.usageStats filters by range/sinceMs, cli, modelId, scope, and query with exact aggregates", async () => {
    const { daemon, cleanup } = await createTestDaemon();
    try {
      const repo = daemon.repos.agentTraces;
      const now = new Date(2026, 11, 11, 16, 0, 0).getTime();

      // 1. Today: ANNA on Claude Opus 4.6
      repo.upsertTurn(
        makeTurn({
          turnId: "t-today-anna-opus",
          scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
          cli: "claude",
          modelId: "claude-opus-4-6",
          startedAt: now - 30 * 60_000,
          durationMs: 4000,
          toolCallCount: 2,
          usage: {
            inputTokens: 1000,
            cacheCreationTokens: 500,
            cacheReadTokens: 8500,
            outputTokens: 400,
            thinkingTokens: null,
          },
        }),
      );

      // 2. 3 days ago: Project Bot on Claude Sonnet 4.6
      repo.upsertTurn(
        makeTurn({
          turnId: "t-3d-bot-sonnet",
          scope: { kind: "bot", id: "proj-alpha", name: "Alpha_Bot", projectId: "proj-alpha" },
          cli: "claude",
          modelId: "claude-sonnet-4-6",
          startedAt: now - 3 * DAY_MS,
          durationMs: 2000,
          toolCallCount: 5,
          usage: {
            inputTokens: 2000,
            cacheCreationTokens: 1000,
            cacheReadTokens: 7000,
            outputTokens: 600,
            thinkingTokens: null,
          },
        }),
      );

      // 3. 15 days ago: Sub-agent on Codex GPT-5.4 (with thinkingTokens, null cacheCreation)
      repo.upsertTurn(
        makeTurn({
          turnId: "t-15d-sa-codex",
          scope: { kind: "subagent", id: "sa-9", name: "WORKER-9", projectId: "proj-alpha" },
          cli: "codex",
          modelId: "gpt-5.4",
          startedAt: now - 15 * DAY_MS,
          durationMs: 5000,
          toolCallCount: 3,
          usage: {
            inputTokens: 3000,
            cacheCreationTokens: null,
            cacheReadTokens: 12000,
            outputTokens: 1000,
            thinkingTokens: 500,
          },
        }),
      );

      // 4. 45 days ago: Antigravity with NO usage reported & NULL modelId
      repo.upsertTurn(
        makeTurn({
          turnId: "t-45d-agy-null",
          scope: { kind: "bot", id: "proj-beta", name: "Beta-Ops", projectId: "proj-beta" },
          cli: "antigravity",
          modelId: null,
          startedAt: now - 45 * DAY_MS,
          durationMs: 6000,
          toolCallCount: 1,
          usage: null,
          cacheHitPct: null,
        }),
      );

      // 5. Running turn MUST be excluded from finished usage aggregates
      repo.upsertTurn(
        makeTurn({
          turnId: "t-running",
          status: "running",
          endedAt: null,
          durationMs: null,
          startedAt: now - 1000,
          toolCallCount: 99,
          usage: {
            inputTokens: 999999,
            cacheCreationTokens: 0,
            cacheReadTokens: 0,
            outputTokens: 999999,
            thinkingTokens: 0,
          },
        }),
      );

      // Unfiltered: 4 finished turns, 3 distinct non-empty models, 3 CLIs
      const all = repo.usageStats(undefined, now);
      expect(all.overall.turns).toBe(4);
      expect(all.overall.toolCalls).toBe(11);
      expect(all.overall.turnsWithUsage).toBe(3);
      expect(all.overall.usage).toEqual({
        inputTokens: 6000,
        cacheCreationTokens: 1500,
        cacheReadTokens: 27500,
        outputTokens: 2000,
        thinkingTokens: 500,
      });
      // throughput: (400 + 600 + 1000) / ((4000 + 2000 + 5000) / 1000) = 2000 / 11
      expect(all.overall.outputTokPerSec).toBeCloseTo(2000 / 11, 3);
      expect(all.availableModels).toEqual(["claude-opus-4-6", "claude-sonnet-4-6", "gpt-5.4"]);
      expect(all.availableClis).toEqual(["antigravity", "claude", "codex"]);
      expect(all.byModel.length).toBe(4);
      expect(all.byCli.map((r) => r.cli)).toEqual(["antigravity", "claude", "codex"]);
      expect(all.byScope.length).toBe(4);

      // Time ranges
      expect(resolveAuditSinceMs("all", undefined, now)).toBeNull();
      const today = repo.usageStats({ range: "today" }, now);
      expect(today.overall.turns).toBe(1);
      expect(today.byModel.map((m) => m.modelId)).toEqual(["claude-opus-4-6"]);

      const d7 = repo.usageStats({ range: "7d" }, now);
      expect(d7.overall.turns).toBe(2);
      expect(d7.overall.toolCalls).toBe(7);
      expect(d7.overall.usage?.thinkingTokens).toBeNull();

      const d30 = repo.usageStats({ range: "30d" }, now);
      expect(d30.overall.turns).toBe(3);

      // Explicit sinceMs takes precedence over range
      const since2d = repo.usageStats({ range: "30d", sinceMs: now - 2 * DAY_MS }, now);
      expect(since2d.overall.turns).toBe(1);

      // CLI filter
      const claude = repo.usageStats({ cli: "claude" }, now);
      expect(claude.overall.turns).toBe(2);
      expect(claude.byCli.map((r) => r.cli)).toEqual(["claude"]);
      expect(claude.byModel.map((r) => r.modelId).sort()).toEqual([
        "claude-opus-4-6",
        "claude-sonnet-4-6",
      ]);
      // availableModels remains unfiltered so UI keeps sibling model chips
      expect(claude.availableModels).toEqual(["claude-opus-4-6", "claude-sonnet-4-6", "gpt-5.4"]);

      // Model filter
      const codexModel = repo.usageStats({ modelId: "gpt-5.4" }, now);
      expect(codexModel.overall.turns).toBe(1);
      expect(codexModel.overall.usage?.thinkingTokens).toBe(500);
      expect(codexModel.byScope.map((s) => s.scope.name)).toEqual(["WORKER-9"]);

      // Scope filter: anna / bot:<id> / subagent
      expect(repo.usageStats({ scope: "anna" }, now).overall.turns).toBe(1);
      expect(repo.usageStats({ scope: "bot:proj-alpha" }, now).overall.turns).toBe(1);
      expect(repo.usageStats({ scope: "subagent" }, now).overall.turns).toBe(1);

      // Keyword search (case-insensitive + escapes SQL LIKE underscore cleanly)
      expect(repo.usageStats({ query: "alpha_bot" }, now).overall.turns).toBe(1);
      expect(repo.usageStats({ query: "alphaXbot" }, now).overall.turns).toBe(0);
      expect(repo.usageStats({ query: "SONNET" }, now).overall.turns).toBe(1);
      expect(repo.usageStats({ query: "worker-9" }, now).overall.turns).toBe(1);

      // Combined multi-dimensional filter
      const combo = repo.usageStats({ range: "7d", cli: "claude", scope: "bot:proj-alpha" }, now);
      expect(combo.overall.turns).toBe(1);
      expect(combo.overall.toolCalls).toBe(5);
      expect(combo.overall.avgDurationMs).toBe(2000);
    } finally {
      await cleanup();
    }
  });

  test("T33.2 audit.stats and audit.usageStats RPCs support optional multi-dim filters over WS", async () => {
    const { daemon, wsUrl, token, cleanup } = await createTestDaemon();
    const client = await TestWsClient.connect(wsUrl, token);
    try {
      const now = Date.now();
      daemon.repos.agentTraces.upsertTurn(
        makeTurn({
          turnId: "rpc-t1",
          scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
          cli: "claude",
          modelId: "claude-opus-4-6",
          startedAt: now - 60_000,
          durationMs: 3000,
          toolCallCount: 2,
          usage: {
            inputTokens: 500,
            cacheCreationTokens: 0,
            cacheReadTokens: 4500,
            outputTokens: 300,
            thinkingTokens: null,
          },
        }),
      );
      daemon.repos.agentTraces.upsertTurn(
        makeTurn({
          turnId: "rpc-t2",
          scope: { kind: "subagent", id: "sa-2", name: "WORKER-2", projectId: "p-1" },
          cli: "codex",
          modelId: "gpt-5.4",
          startedAt: now - 10 * DAY_MS,
          durationMs: 5000,
          toolCallCount: 6,
          usage: {
            inputTokens: 2000,
            cacheCreationTokens: null,
            cacheReadTokens: 8000,
            outputTokens: 1000,
            thinkingTokens: 250,
          },
        }),
      );

      // Unfiltered audit.stats returns both turns + byModel + availableModels
      const full = await client.call("audit.stats", {});
      expect(full.totalTurns).toBe(2);
      expect(full.totalToolCalls).toBe(8);
      expect(full.byModel?.length).toBe(2);
      expect(full.availableModels).toEqual(["claude-opus-4-6", "gpt-5.4"]);

      // Filtered audit.usageStats narrows to 7d + claude
      const filtered = await client.call("audit.usageStats", {
        range: "7d",
        cli: "claude",
      });
      expect(filtered.totalTurns).toBe(1);
      expect(filtered.totalToolCalls).toBe(2);
      expect(filtered.overall?.turns).toBe(1);
      expect(filtered.byCli?.map((r) => r.cli)).toEqual(["claude"]);
      expect(filtered.byModel?.map((r) => r.modelId)).toEqual(["claude-opus-4-6"]);
      expect(filtered.availableModels).toEqual(["claude-opus-4-6", "gpt-5.4"]);

      // Filtered audit.stats with query works identically
      const byQuery = await client.call("audit.stats", {
        query: "worker-2",
      });
      expect(byQuery.totalTurns).toBe(1);
      expect(byQuery.overall?.usage?.thinkingTokens).toBe(250);
      expect(byQuery.byScope?.map((r) => r.scope.name)).toEqual(["WORKER-2"]);
    } finally {
      await client.close();
      await cleanup();
    }
  });

  test("T33.3 byProject rolls up workers into owning projects, pins ANNA first, and sorts by consumption desc (while keeping byScope compatible)", async () => {
    const { daemon, cleanup } = await createTestDaemon();
    try {
      const repo = daemon.repos.agentTraces;
      const now = new Date(2026, 11, 18, 12, 0, 0).getTime();

      // Seed real project rows so SQL LEFT JOIN resolves canonical project names
      const seedProject = (id: string, name: string, slug: string) => {
        daemon.sqlite.db
          .query(
            `INSERT INTO projects (id, name, slug, root_path, color, created_at, updated_at)
             VALUES (?, ?, ?, ?, '#88C0D0', ?, ?)`,
          )
          .run(id, name, slug, `/tmp/${slug}`, now, now);
      };
      seedProject("proj-anna", "PROJECT ANNA", "project-anna");
      seedProject("proj-demo", "DemoEngine", "demo-engine");
      seedProject("proj-tools", "DemoTools", "demo-tools");

      // ANNA has smaller tokens than PROJECT ANNA, yet MUST stay pinned at row #0
      repo.upsertTurn(
        makeTurn({
          turnId: "bp-anna",
          scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
          cli: "claude",
          modelId: "claude-opus-4-6",
          startedAt: now - 10_000,
          durationMs: 2000,
          toolCallCount: 1,
          usage: {
            inputTokens: 100,
            cacheCreationTokens: 0,
            cacheReadTokens: 900,
            outputTokens: 100,
            thinkingTokens: null,
          },
        }),
      );

      // Two workers under PROJECT ANNA -> rolled up into one PROJECT ANNA row (total tokens = 50_000)
      repo.upsertTurn(
        makeTurn({
          turnId: "bp-anna-w1",
          scope: { kind: "subagent", id: "w-ui", name: "UI-POLISH", projectId: "proj-anna" },
          cli: "antigravity",
          modelId: "gemini-4-neon",
          startedAt: now - 20_000,
          durationMs: 4000,
          toolCallCount: 5,
          usage: {
            inputTokens: 5000,
            cacheCreationTokens: 0,
            cacheReadTokens: 20000,
            outputTokens: 2000,
            thinkingTokens: 1000,
          },
        }),
      );
      repo.upsertTurn(
        makeTurn({
          turnId: "bp-anna-w2",
          scope: { kind: "subagent", id: "w-fe", name: "FE-WORKER", projectId: "proj-anna" },
          cli: "codex",
          modelId: "gpt-5.4",
          startedAt: now - 30_000,
          durationMs: 6000,
          toolCallCount: 3,
          usage: {
            inputTokens: 2000,
            cacheCreationTokens: 0,
            cacheReadTokens: 18000,
            outputTokens: 1500,
            thinkingTokens: 500,
          },
        }),
      );

      // DemoEngine (total tokens = 10_000)
      repo.upsertTurn(
        makeTurn({
          turnId: "bp-demo-w1",
          scope: { kind: "subagent", id: "w-demo", name: "DEMO-DEV", projectId: "proj-demo" },
          cli: "codex",
          modelId: "gpt-5.4",
          startedAt: now - 40_000,
          durationMs: 3000,
          toolCallCount: 2,
          usage: {
            inputTokens: 1000,
            cacheCreationTokens: 0,
            cacheReadTokens: 8000,
            outputTokens: 1000,
            thinkingTokens: 0,
          },
        }),
      );

      // DemoTools (total tokens = 80_000 -> highest project, ranks #1 right after ANNA)
      repo.upsertTurn(
        makeTurn({
          turnId: "bp-tools-w1",
          scope: { kind: "subagent", id: "w-tools", name: "TOOLS-DEV", projectId: "proj-tools" },
          cli: "claude",
          modelId: "claude-sonnet-4-6",
          startedAt: now - 50_000,
          durationMs: 5000,
          toolCallCount: 4,
          usage: {
            inputTokens: 10000,
            cacheCreationTokens: 5000,
            cacheReadTokens: 60000,
            outputTokens: 5000,
            thinkingTokens: null,
          },
        }),
      );

      const res = repo.usageStats(undefined, now);
      // Backward compatibility: byScope still lists individual scopes (5 distinct scopes)
      expect(res.byScope.length).toBe(5);

      // byProject pins ANNA first, rolls up UI-POLISH + FE-WORKER into PROJECT ANNA, and sorts projects desc
      expect(res.byProject.map((r) => ({ kind: r.kind, name: r.name, turns: r.turns, tools: r.toolCalls }))).toEqual([
        { kind: "anna", name: "ANNA", turns: 1, tools: 1 },
        { kind: "project", name: "DemoTools", turns: 1, tools: 4 },
        { kind: "project", name: "PROJECT ANNA", turns: 2, tools: 8 },
        { kind: "project", name: "DemoEngine", turns: 1, tools: 2 },
      ]);
      const annaProj = res.byProject[2]!;
      expect(annaProj.usage?.inputTokens).toBe(7000);
      expect(annaProj.usage?.cacheReadTokens).toBe(38000);
      expect(annaProj.usage?.outputTokens).toBe(3500);
      expect(annaProj.avgDurationMs).toBe(5000);
    } finally {
      await cleanup();
    }
  });
});
