import { describe, expect, test } from "bun:test";
import { buildAnnaGlobalStateUpdate, buildAnnaGlobalSystemPrompt } from "../src/harness/prompt-builder.ts";
import { slimWorkspaceSnapshotForMobile } from "../src/remote/mobile-snapshot.ts";
import { buildLocalRemoteBriefingPayload } from "../src/remote/peer-briefing-builder.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient } from "./helpers.ts";

async function callAnnaMcpTool(
  httpUrl: string,
  token: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<{ isError?: boolean; data: unknown }> {
  const res = await fetch(`${httpUrl}/mcp?st=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: toolName, arguments: args },
    }),
  });
  const text = await res.text();
  const dataLine = text
    .split(/\r?\n/)
    .find((l) => l.startsWith("data:"))
    ?.slice(5)
    .trim();
  const payload = JSON.parse(dataLine ?? text) as {
    result?: { isError?: boolean; content?: Array<{ text?: string }> };
    error?: { message?: string };
  };
  if (payload.error) return { isError: true, data: payload.error };
  const rawText = payload.result?.content?.[0]?.text ?? "{}";
  let parsed: unknown = rawText;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    // keep raw string
  }
  return { isError: payload.result?.isError, data: parsed };
}

describe("T128: Briefing V2 Todo C-cards (create without spawning Agent, edit/discard, single & batch one-click start)", () => {
  test("T128.1: taskCard.createTodo / updateTodo / discardTodo work with ZERO Agents spawned, survive boot reconciliation, and propagate to snapshots & prompts", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "TodoRepo");
      const { project } = await client.call("project.create", {
        name: "TodoRepo",
        rootPath: repoDir,
      });

      // 1. Create Todo C-card without spawning any Agent or worktree
      const created = await client.call("taskCard.createTodo", {
        projectId: project.id,
        title: "先挂一张待办卡",
        goalSummary: "只记需求，不拉 Agent",
        specMd: "## 目标\n实现离线缓存\n\n## 验收\n- 单测全绿",
        checklist: [
          { title: "实现缓存层", summary: "增加 LRU 上限保护" },
          "补齐单测",
        ],
        roleId: "WORKER",
        isolationMode: "worktree",
        allowedPaths: ["packages/daemon/**"],
      });

      expect(created.card.code).toBe("C-001");
      expect(created.card.status).toBe("todo");
      expect(created.card.subAgentId).toBeNull();
      expect(created.card.workerCode).toBe("");
      expect(created.card.specMd).toContain("实现离线缓存");
      expect(created.card.plannedRoleId).toBe("WORKER");
      expect(created.card.plannedIsolationMode).toBe("worktree");
      expect(created.card.plannedAllowedPaths).toEqual(["packages/daemon/**"]);
      expect(created.card.items).toHaveLength(2);
      expect(created.card.items[0]?.summary).toBe("增加 LRU 上限保护");
      expect(created.card.items.every((i) => !i.checked)).toBe(true);

      // Zero sub-agents created!
      expect(env.daemon.repos.subAgents.list({ projectId: project.id })).toHaveLength(0);

      // Boot zombie reconciliation MUST NOT archive queued Todo cards
      expect(env.daemon.taskCardService.reconcileZombieCardsOnBoot()).toBe(0);
      expect(env.daemon.repos.taskCards.getById(created.card.id)?.status).toBe("todo");

      // Snapshot, mobile snapshot, remote peer briefing & global state_update all include Todo cards
      const snapCards = env.daemon.taskCardService.listCardsForSnapshot(10);
      expect(snapCards.some((c) => c.id === created.card.id && c.status === "todo")).toBe(true);

      const hello = await client.call("system.hello", { clientName: "desktop-test" });
      expect(hello.snapshot).toBeDefined();
      const snap = hello.snapshot!;
      expect(snap.taskCards?.some((c) => c.id === created.card.id && c.status === "todo")).toBe(true);

      const mobileSnap = slimWorkspaceSnapshotForMobile(snap);
      expect(mobileSnap.taskCards?.some((c) => c.id === created.card.id && c.status === "todo")).toBe(true);

      const remotePayload = buildLocalRemoteBriefingPayload({
        projects: snap.projects,
        cards: snap.taskCards ?? [],
        releases: snap.releases ?? [],
      });
      expect(remotePayload.counts.todo).toBe(1);
      expect(remotePayload.activeCards.some((c) => c.id === created.card.id && c.status === "todo")).toBe(true);

      const sysPrompt1 = buildAnnaGlobalSystemPrompt({ globalMemory: [] });
      const sysPrompt2 = buildAnnaGlobalSystemPrompt({ globalMemory: [] });
      expect(sysPrompt1).toBe(sysPrompt2);
      expect(sysPrompt1).toContain("anna_manage_task_cards");

      const stateUpdate = buildAnnaGlobalStateUpdate({
        projectsSummary: [
          {
            id: project.id,
            name: project.name,
            pendingDecisionsCount: 0,
            subAgentsCount: 0,
            costSpentUsd: 0,
            todoCardsCount: 1,
          },
        ],
      });
      expect(stateUpdate).toContain("todos=1");

      // 2. Update Todo C-card in place
      const updated = await client.call("taskCard.updateTodo", {
        cardId: created.card.id,
        title: "更新后的待办标题",
        checklist: ["重构缓存键", "补充回归测试", "更新文档"],
      });
      expect(updated.card.code).toBe("C-001");
      expect(updated.card.title).toBe("更新后的待办标题");
      expect(updated.card.items).toHaveLength(3);

      // 3. Discard Todo C-card
      const discarded = await client.call("taskCard.discardTodo", {
        cardId: created.card.id,
        reason: "暂不做",
      });
      expect(discarded.card.status).toBe("discarded");
      expect(discarded.card.archivedAt).not.toBeNull();

      // Updating a discarded card is rejected
      let updateRejected = false;
      try {
        await client.call("taskCard.updateTodo", {
          cardId: created.card.id,
          title: "Should fail",
        });
      } catch {
        updateRejected = true;
      }
      expect(updateRejected).toBe(true);
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T128.2: taskCard.startTodo promotes the exact C-xxx card in place (no duplicate C-xxx+1) and reuses clean idle waiting slots", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "TodoStartRepo");
      const { project } = await client.call("project.create", {
        name: "TodoStartRepo",
        rootPath: repoDir,
      });

      // 1. Create Todo C-001 without Agent
      const todo1 = await client.call("taskCard.createTodo", {
        projectId: project.id,
        title: "首张待办卡开工",
        goalSummary: "验证原卡无缝升级",
        specMd: "完成功能 A 并跑单测",
        checklist: [{ title: "实现 A", summary: "核心逻辑" }],
        isolationMode: "worktree",
        allowedPaths: ["src/**"],
      });
      expect(todo1.card.code).toBe("C-001");
      expect(env.daemon.repos.subAgents.list({ projectId: project.id })).toHaveLength(0);

      // 2. Start C-001 → spawns Worker, promotes EXACT C-001 to running (NO C-002 allocated!)
      const started1 = await client.call("taskCard.startTodo", {
        cardId: todo1.card.id,
        autoStart: false,
      });
      expect(started1.card.id).toBe(todo1.card.id);
      expect(started1.card.code).toBe("C-001");
      expect(started1.card.status).toBe("running");
      expect(started1.card.subAgentId).toBe(started1.subAgent.id);
      expect(started1.card.workerCode).toBe(started1.subAgent.code);
      expect(started1.reusedExistingSlot).toBe(false);
      expect(started1.subAgent.checklist?.map((i) => i.title)).toEqual(["实现 A"]);
      expect(started1.subAgent.checklist?.[0]?.summary).toBe("核心逻辑");

      const allAfterStart1 = await client.call("taskCard.list", { projectId: project.id });
      expect(allAfterStart1.cards).toHaveLength(1);

      // 3. Return Worker to clean idle `waiting` standby, archive C-001, then create & start Todo C-002
      env.daemon.repos.taskCards.update(todo1.card.id, { status: "archived", archivedAt: Date.now() });
      env.daemon.repos.subAgents.update(started1.subAgent.id, {
        status: "waiting",
        diffAdd: 0,
        diffDel: 0,
        checklist: [],
      });

      const todo2 = await client.call("taskCard.createTodo", {
        projectId: project.id,
        title: "第二张待办复用空闲槽位",
        specMd: "在热槽位上继续执行",
        isolationMode: "worktree",
      });
      expect(todo2.card.code).toBe("C-002");

      const started2 = await client.call("taskCard.startTodo", {
        cardId: todo2.card.id,
        autoStart: false,
      });
      expect(started2.card.id).toBe(todo2.card.id);
      expect(started2.card.code).toBe("C-002");
      expect(started2.card.status).toBe("running");
      expect(started2.reusedExistingSlot).toBe(true);
      expect(started2.subAgent.id).toBe(started1.subAgent.id);
      expect(started2.card.subAgentId).toBe(started1.subAgent.id);

      // Still only 2 cards total (C-001 archived, C-002 running) — zero phantom cards!
      const allAfterStart2 = await client.call("taskCard.list", { projectId: project.id });
      expect(allAfterStart2.cards).toHaveLength(2);
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T128.3: taskCard.startTodos batch-starts stacked Todo cards in FIFO order and MCP anna_manage_task_cards works end-to-end", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "BatchTodoRepo");
      const { project } = await client.call("project.create", {
        name: "BatchTodoRepo",
        rootPath: repoDir,
      });

      // Mint ANNA MCP session token
      const mcp = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });

      // 1. Stack 3 Todo cards via MCP `anna_manage_task_cards` (ZERO Agents spawned!)
      const c1Res = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "create_todo",
        projectId: project.id,
        title: "待办一：接口补齐",
        specMd: "补齐 API 1",
        isolationMode: "direct",
      });
      expect(c1Res.isError).not.toBe(true);
      const c1 = (c1Res.data as { card: { id: string; code: string; status: string } }).card;
      expect(c1.code).toBe("C-001");
      expect(c1.status).toBe("todo");

      const c2Res = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "create_todo",
        projectId: project.id,
        title: "待办二：样式微调",
        specMd: "补齐 UI 2",
        isolationMode: "worktree",
      });
      expect(c2Res.isError).not.toBe(true);
      const c2 = (c2Res.data as { card: { id: string; code: string; status: string } }).card;
      expect(c2.code).toBe("C-002");

      const c3Res = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "create_todo",
        projectId: project.id,
        title: "待办三：废弃项",
        isolationMode: "direct",
      });
      const c3 = (c3Res.data as { card: { id: string; code: string } }).card;
      expect(c3.code).toBe("C-003");

      // Still zero sub-agents!
      expect(env.daemon.repos.subAgents.list({ projectId: project.id })).toHaveLength(0);

      // MCP list returns all 3 todo cards; readProjectContext also exposes them in activeTaskCards
      const listRes = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "list",
        projectId: project.id,
      });
      expect((listRes.data as { count: number }).count).toBe(3);

      const projCtx = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_read_project_context", {
        projectId: project.id,
      });
      const activeCards = (projCtx.data as { activeTaskCards: Array<{ code: string; status: string }> })
        .activeTaskCards;
      expect(activeCards.filter((c) => c.status === "todo").map((c) => c.code).sort()).toEqual([
        "C-001",
        "C-002",
        "C-003",
      ]);

      // Discard C-003 by code via MCP
      const discRes = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "discard_todo",
        projectId: project.id,
        cardId: "C-003",
      });
      expect((discRes.data as { card: { status: string } }).card.status).toBe("discarded");

      // Batch one-click start remaining todos (C-001, C-002) via RPC with autoStart: false
      const batch = await client.call("taskCard.startTodos", {
        projectId: project.id,
        autoStart: false,
      });
      expect(batch.totalRequested).toBe(2);
      expect(batch.failed).toHaveLength(0);
      expect(batch.started).toHaveLength(2);
      // FIFO order preserved: C-001 first, C-002 second
      expect(batch.started.map((s) => s.card.code)).toEqual(["C-001", "C-002"]);
      expect(batch.started.every((s) => s.card.status === "running")).toBe(true);
      expect(batch.started[0]?.subAgent.id).not.toBe(batch.started[1]?.subAgent.id);

      // Starting an already-running card alongside nothing else reports failure cleanly
      const retryBatch = await client.call("taskCard.startTodos", {
        cardIds: [c1.id],
        autoStart: false,
      });
      expect(retryBatch.started).toHaveLength(0);
      expect(retryBatch.failed).toHaveLength(1);
      expect(retryBatch.failed[0]?.code).toBe("C-001");
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);
});
