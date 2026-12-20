import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AnnaSqlite } from "../src/db/sqlite.ts";
import { createRepositories } from "../src/db/repos/index.ts";
import { runMigrationsAndSeed } from "../src/db/schema.ts";
import { createTestDaemon, TestWsClient } from "./helpers.ts";

describe("T33: Startup pending decision cleanup migration & zero preset bot groups", () => {
  test("T33.1: runMigrationsAndSeed cancels legacy pending stall_alert cards and deduplicates pending (project_id, sub_agent_id, title) keeping newest", () => {
    const dir = mkdtempSync(join(tmpdir(), "anna-t33-db-"));
    const dbPath = join(dir, "anna.db");
    const sqlite = new AnnaSqlite(dbPath);
    try {
      const repos = createRepositories(sqlite);
      // Fresh DB starts with zero preset bot_groups
      expect(repos.botGroups.list()).toEqual([]);

      const projA = repos.projects.create({
        name: "Alpha",
        slug: "alpha",
        rootPath: join(dir, "alpha"),
        defaultBranch: "main",
        integrationBranch: "main",
        color: "#88C0D0",
        logoPath: null,
        orchestratorCli: "claude",
      });
      const projB = repos.projects.create({
        name: "Beta",
        slug: "beta",
        rootPath: join(dir, "beta"),
        defaultBranch: "main",
        integrationBranch: "main",
        color: "#A3BE8C",
        logoPath: null,
        orchestratorCli: "claude",
      });
      expect(projA.groupId).toBeNull();

      const insertCard = (row: {
        id: string;
        seqId: number;
        projectId: string;
        subAgentId: string | null;
        sourceKind: "mcp_ask" | "stall_alert" | "scope_fence";
        title: string;
        status: "pending" | "resolved" | "cancelled";
        createdAt: number;
      }) => {
        sqlite.db
          .query(
            `INSERT INTO decision_cards (
               id, seq_id, project_id, sub_agent_id, source_kind, category, risk_level,
               kicker, title, description, options_json, status, created_at
             ) VALUES (?, ?, ?, ?, ?, 'test', 'medium', 'KICKER', ?, 'desc', '[]', ?, ?)`,
          )
          .run(
            row.id,
            row.seqId,
            row.projectId,
            row.subAgentId,
            row.sourceKind,
            row.title,
            row.status,
            row.createdAt,
          );
      };

      // Insert legacy pending stall_alert cards + one already resolved stall_alert
      insertCard({
        id: "DC-STALL-1",
        seqId: 1,
        projectId: projA.id,
        subAgentId: null,
        sourceKind: "stall_alert",
        title: "WORKER-1 连续 3 轮未产生有效代码进展",
        status: "pending",
        createdAt: 1000,
      });
      insertCard({
        id: "DC-STALL-RESOLVED",
        seqId: 2,
        projectId: projA.id,
        subAgentId: null,
        sourceKind: "stall_alert",
        title: "WORKER-1 历史已拍板卡顿",
        status: "resolved",
        createdAt: 1100,
      });

      // Insert duplicate pending cards for same (project_id, sub_agent_id, title)
      insertCard({
        id: "DC-DUP-OLD",
        seqId: 3,
        projectId: projA.id,
        subAgentId: null,
        sourceKind: "mcp_ask",
        title: "数据库持久化策略",
        status: "pending",
        createdAt: 2000,
      });
      insertCard({
        id: "DC-DUP-MID",
        seqId: 4,
        projectId: projA.id,
        subAgentId: null,
        sourceKind: "mcp_ask",
        title: "数据库持久化策略",
        status: "pending",
        createdAt: 3000,
      });
      insertCard({
        id: "DC-DUP-NEWEST",
        seqId: 5,
        projectId: projA.id,
        subAgentId: null,
        sourceKind: "mcp_ask",
        title: "数据库持久化策略",
        status: "pending",
        createdAt: 4000,
      });

      // Same title in a different project MUST be kept independently
      insertCard({
        id: "DC-PROJ-B",
        seqId: 6,
        projectId: projB.id,
        subAgentId: null,
        sourceKind: "mcp_ask",
        title: "数据库持久化策略",
        status: "pending",
        createdAt: 4500,
      });

      // Different title in projA MUST also be kept
      insertCard({
        id: "DC-UNIQUE-A",
        seqId: 7,
        projectId: projA.id,
        subAgentId: null,
        sourceKind: "scope_fence",
        title: "作用域围栏确认",
        status: "pending",
        createdAt: 4600,
      });

      // Simulate daemon restart running startup migrations
      runMigrationsAndSeed(sqlite.db);

      // Legacy pending stall_alert is cancelled; resolved stall_alert stays resolved
      expect(repos.decisions.getById("DC-STALL-1")?.status).toBe("cancelled");
      expect(repos.decisions.getById("DC-STALL-1")?.resolvedAt).not.toBeNull();
      expect(repos.decisions.getById("DC-STALL-RESOLVED")?.status).toBe("resolved");

      // Duplicate pending cards: only DC-DUP-NEWEST remains pending; older ones cancelled
      expect(repos.decisions.getById("DC-DUP-OLD")?.status).toBe("cancelled");
      expect(repos.decisions.getById("DC-DUP-MID")?.status).toBe("cancelled");
      expect(repos.decisions.getById("DC-DUP-NEWEST")?.status).toBe("pending");

      // Distinct pending cards remain pending & counts are exact
      expect(repos.decisions.countPending(projA.id)).toBe(2);
      expect(repos.decisions.countPending(projB.id)).toBe(1);
      expect(repos.decisions.listPending().map((d) => d.id)).toEqual([
        "DC-DUP-NEWEST",
        "DC-PROJ-B",
        "DC-UNIQUE-A",
      ]);

      // Still zero preset bot_groups after re-running migrations
      expect(repos.botGroups.list()).toEqual([]);
    } finally {
      sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("T33.2: ProjectService defaults new bots to groupId=null and allows moving bots in and out of user groups", async () => {
    const env = await createTestDaemon();
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      const initialGroups = await client.call("botGroup.list", {});
      expect(initialGroups.groups).toEqual([]);

      // New bot without groupId -> null; new bot with nonexistent legacy grp-dev -> null
      const bot1 = await client.call("project.create", {
        name: "FlatBot1",
        botKind: "daily",
      });
      const bot2 = await client.call("project.create", {
        name: "FlatBot2",
        botKind: "ops",
        groupId: "grp-dev",
      });
      expect(bot1.project.groupId).toBeNull();
      expect(bot2.project.groupId).toBeNull();

      // User creates a group, assigns bot1 into it, then moves bot1 back out (groupId: null)
      const created = await client.call("botGroup.create", { name: "自定义组", kind: "dev" });
      await client.call("bot.update", {
        botId: bot1.project.id,
        patch: { groupId: created.group.id },
      });
      const grouped = await client.call("project.get", { projectId: bot1.project.id });
      expect(grouped.project.groupId).toBe(created.group.id);

      await client.call("bot.update", {
        botId: bot1.project.id,
        patch: { groupId: null },
      });
      const ungroupedAgain = await client.call("project.get", { projectId: bot1.project.id });
      expect(ungroupedAgain.project.groupId).toBeNull();

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);
});
