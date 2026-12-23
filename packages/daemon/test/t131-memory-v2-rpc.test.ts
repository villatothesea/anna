import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { buildMemoryNodeUri, buildMemoryV2Tree, classifyMemoryL3PoolKind } from "@anna/shared";
import { createTestDaemon, TestWsClient } from "./helpers.ts";

describe("T131: Memory V2 JSON-RPC (L0-L3 tree CRUD, layer migration, 0-LLM consolidate & feature flag gating)", () => {
  test("shared memory-tree helpers group L0-L3 accurately and filter by domain/project/pool/query", () => {
    const now = Date.now();
    const uri = buildMemoryNodeUri({
      layer: "l1",
      domain: "ui_dev",
      slug: "Nord Card Rule",
    });
    expect(uri).toBe("brain://domain/ui_dev/nord-card-rule");

    const nodes = [
      {
        id: "n-l0",
        uri: "brain://l0/constitution/core",
        layer: "l0" as const,
        scopePrefix: "brain://l0/constitution/",
        domain: null,
        projectId: null,
        pluginId: null,
        category: "redline",
        title: "核心红线",
        content: "绝不在主分支直改",
        summary: null,
        tags: ["git"],
        source: "founder",
        sourceRef: null,
        confidence: 1,
        hitCount: 5,
        lastHitAt: null,
        supersededBy: null,
        expiresAt: null,
        isActive: true,
        createdAt: now - 1000,
        updatedAt: now,
      },
      {
        id: "n-l1",
        uri: "brain://domain/ui_dev/solar",
        layer: "l1" as const,
        scopePrefix: "brain://domain/ui_dev/",
        domain: "ui_dev" as const,
        projectId: null,
        pluginId: null,
        category: "fact",
        title: "图标规范",
        content: "统一使用 Solar Linear",
        summary: null,
        tags: ["ui"],
        source: "anna",
        sourceRef: null,
        confidence: 1,
        hitCount: 3,
        lastHitAt: null,
        supersededBy: null,
        expiresAt: null,
        isActive: true,
        createdAt: now - 500,
        updatedAt: now,
      },
      {
        id: "n-l2",
        uri: "brain://project/demo-app/arch",
        layer: "l2" as const,
        scopePrefix: "brain://project/demo-app/",
        domain: null,
        projectId: "p-1",
        pluginId: null,
        category: "fact",
        title: "Demo Arch",
        content: "SQLite WAL",
        summary: null,
        tags: [],
        source: "anna",
        sourceRef: null,
        confidence: 1,
        hitCount: 1,
        lastHitAt: null,
        supersededBy: null,
        expiresAt: null,
        isActive: true,
        createdAt: now - 300,
        updatedAt: now,
      },
      {
        id: "n-l3-bm",
        uri: "brain://pool/bookmarks/bm-1",
        layer: "l3" as const,
        scopePrefix: "brain://pool/bookmarks/",
        domain: null,
        projectId: null,
        pluginId: null,
        category: "bookmark",
        title: "FTS5 Docs",
        content: "SQLite FTS5 reference",
        summary: null,
        tags: ["sqlite"],
        source: "bookmark",
        sourceRef: "bookmark:1",
        confidence: 1,
        hitCount: 2,
        lastHitAt: null,
        supersededBy: null,
        expiresAt: null,
        isActive: true,
        createdAt: now - 200,
        updatedAt: now,
      },
      {
        id: "n-l3-learn",
        uri: "brain://pool/learnings/l-1",
        layer: "l3" as const,
        scopePrefix: "brain://pool/learnings/",
        domain: null,
        projectId: null,
        pluginId: null,
        category: "learning",
        title: "Perf Note",
        content: "LazyCollapsible saves layout nodes",
        summary: null,
        tags: ["perf"],
        source: "anna",
        sourceRef: null,
        confidence: 1,
        hitCount: 4,
        lastHitAt: null,
        supersededBy: null,
        expiresAt: null,
        isActive: true,
        createdAt: now - 100,
        updatedAt: now,
      },
    ];

    expect(classifyMemoryL3PoolKind(nodes[3]!)).toBe("bookmarks");
    expect(classifyMemoryL3PoolKind(nodes[4]!)).toBe("learnings");

    const full = buildMemoryV2Tree(nodes, {
      projects: [{ id: "p-1", name: "Demo App", slug: "demo-app" }],
    });
    expect(full.l0Count).toBe(1);
    expect(full.l0Max).toBe(8);
    expect(full.l1Count).toBe(1);
    expect(full.l2Count).toBe(1);
    expect(full.l3BookmarksCount).toBe(1);
    expect(full.l3LearningsCount).toBe(1);
    expect(full.l2Groups[0]?.projectName).toBe("Demo App");

    const filtered = buildMemoryV2Tree(nodes, { query: "FTS5" });
    expect(filtered.filteredTotal).toBe(1);
    expect(filtered.l3Bookmarks[0]?.id).toBe("n-l3-bm");
  });

  test("daemon memory.v2* RPCs support CRUD, layer migration, L0<=8 guard, 0-LLM consolidate preview/apply", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const projDir = join(env.tempRoot, "proj-mem-v2");
      mkdirSync(projDir, { recursive: true });
      const { project } = await client.call("project.create", {
        name: "MemProject",
        rootPath: projDir,
        botKind: "dev",
      });

      // 1. Store L0, L1, L2, and duplicate L3 nodes via RPC
      const l0Res = await client.call("memory.v2Store", {
        layer: "l0",
        title: "宪法规则一",
        content: "所有交付必须通过无头回归测试。",
        category: "redline",
        tags: ["qa"],
      });
      expect(l0Res.node.layer).toBe("l0");
      expect(l0Res.demotedFromL0).toBe(false);
      expect(l0Res.l0Count).toBeGreaterThanOrEqual(1);

      const l2Res = await client.call("memory.v2Store", {
        layer: "l2",
        projectId: project.id,
        title: "项目缓存规范",
        content: "使用 **SQLite WAL** 模式持久化。",
        category: "fact",
      });
      expect(l2Res.node.layer).toBe("l2");
      expect(l2Res.node.projectId).toBe(project.id);

      await client.call("memory.v2Store", {
        uri: "brain://pool/learnings/dup-a",
        layer: "l3",
        title: "经验 A",
        content: "桌面端默认折叠面板一律使用 LazyCollapsible 惰性挂载避免隐藏节点重排。",
        category: "learning",
      });
      await client.call("memory.v2Store", {
        uri: "brain://pool/learnings/dup-b",
        layer: "l3",
        title: "经验 B",
        content: "桌面端默认折叠面板一律使用 LazyCollapsible 惰性挂载避免隐藏节点重排。",
        category: "learning",
      });

      // 2. List & Recall
      const listed = await client.call("memory.v2List", { limit: 100 });
      expect(listed.v2Enabled).toBe(true);
      expect(listed.nodes.length).toBeGreaterThanOrEqual(4);

      const recalled = await client.call("memory.v2Recall", { query: "LazyCollapsible" });
      expect(recalled.hits.length).toBeGreaterThanOrEqual(1);

      // 3. Edit & Migrate Layer (L0 -> L1 domain=release)
      const moved = await client.call("memory.v2Update", {
        id: l0Res.node.id,
        layer: "l1",
        domain: "release",
        title: "发版回归红线",
        content: "发版前必须通过无头测试与类型检查。",
      });
      expect(moved.moved).toBe(true);
      expect(moved.node.layer).toBe("l1");
      expect(moved.node.domain).toBe("release");
      expect(moved.node.uri.startsWith("brain://domain/release/")).toBe(true);

      // 4. 0-LLM Consolidate dryRun preview vs real apply
      const dry = await client.call("memory.v2Consolidate", { dryRun: true });
      expect(dry.dryRun).toBe(true);
      expect(dry.dedupedCount).toBe(1);

      const applied = await client.call("memory.v2Consolidate", { dryRun: false });
      expect(applied.dryRun).toBe(false);
      expect(applied.dedupedCount).toBe(1);

      // 5. Forget
      const forgot = await client.call("memory.v2Forget", { id: l2Res.node.id });
      expect(forgot.forgotten).toBe(true);
      const afterForget = await client.call("memory.v2List", { limit: 100 });
      expect(afterForget.nodes.some((n) => n.id === l2Res.node.id)).toBe(false);

      client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("memory.v2List returns v2Enabled=false and write RPCs reject when v2Memory flag is disabled", async () => {
    const env = await createTestDaemon({ featureFlags: { v2Memory: false } });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const listed = await client.call("memory.v2List", {});
      expect(listed.v2Enabled).toBe(false);
      expect(listed.nodes).toEqual([]);

      let rejected = false;
      try {
        await client.call("memory.v2Store", { layer: "l1", domain: "coding", content: "blocked" });
      } catch {
        rejected = true;
      }
      expect(rejected).toBe(true);
      client.close();
    } finally {
      await env.cleanup();
    }
  });
});
