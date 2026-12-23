import { describe, expect, test } from "bun:test";
import type { CliSupplyItemDTO } from "@anna/shared";
import type { AgentTurnRequest } from "../src/harness/driver.interface.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

async function callAnnaMcpTool(
  httpUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError?: boolean; data: Record<string, unknown> }> {
  const res = await fetch(`${httpUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Date.now(),
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const text = await res.text();
  const payloadLine = text.startsWith("data:")
    ? text
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trim())
        .join("")
    : text;
  const parsed = JSON.parse(payloadLine) as {
    result?: { isError?: boolean; content?: Array<{ text?: string }> };
    error?: { message?: string };
  };
  const bodyText = parsed.result?.content?.[0]?.text ?? JSON.stringify(parsed.error ?? {});
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(bodyText) as Record<string, unknown>;
  } catch {
    data = { raw: bodyText };
  }
  return { isError: parsed.result?.isError || Boolean(parsed.error), data };
}

function makeFakeCliSupply(): CliSupplyItemDTO[] {
  return [
    {
      id: "antigravity",
      displayName: "Antigravity",
      tier: "primary",
      installed: true,
      ready: true,
      version: "1.9.0",
      executablePath: "fixture:antigravity",
      preferredTransport: "acp",
      supportsAcp: true,
      supportsStreamJson: false,
      supportsNativeFork: false,
      defaultModelId: "gemini-4-neon",
      models: [
        { id: "gemini-4-neon", label: "Gemini 4 Neon", supports1M: true, thinkingLevels: ["low", "medium", "high", "extra"] },
        { id: "gemini-helium", label: "Gemini Helium", supports1M: true, thinkingLevels: ["low", "medium", "high"] },
      ],
    },
    {
      id: "codex",
      displayName: "Codex CLI",
      tier: "optional",
      installed: true,
      ready: true,
      version: "0.10.0",
      executablePath: "fixture:codex",
      preferredTransport: "stream_json",
      supportsAcp: false,
      supportsStreamJson: true,
      supportsNativeFork: true,
      defaultModelId: "gpt-5.4",
      models: [
        { id: "gpt-5.4", label: "GPT-5.4", supports1M: true, thinkingLevels: ["low", "medium", "high", "extra"] },
      ],
    },
  ];
}

describe("T136 (C-288): start_todo & warm-slot reuse model/thinking/cliDriver override", () => {
  test("T136.1: start_todo reusing idle warm slot (waiting/review/failed) applies explicit modelId & thinking to slot, TaskCard, and actual CLI turn", async () => {
    const capturedTurns: Array<{
      cli: string;
      modelId?: string;
      thinkingLevel?: string;
      externalSid?: string | null;
      prompt: string;
    }> = [];
    const env = await createTestDaemon({
      fixtureHandler: (req: AgentTurnRequest) => {
        capturedTurns.push({
          cli: req.cli,
          modelId: req.modelId,
          thinkingLevel: req.thinkingLevel,
          externalSid: req.externalSid,
          prompt: req.prompt,
        });
        return {
          text: `ok:${req.cli}:${req.modelId ?? "default"}:${req.thinkingLevel ?? "default"}`,
          externalSid: `${req.cli}-sid-${capturedTurns.length}`,
          costUsd: 0.001,
          exitCode: 0,
          aborted: false,
        };
      },
    });
    const fakeSupply = makeFakeCliSupply();
    env.daemon.cliRegistry.list = async () => fakeSupply;
    env.daemon.cliRegistry.listInstant = () => fakeSupply;

    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "SlotOverrideRepo");
      const { project } = await client.call("project.create", {
        name: "SlotOverrideRepo",
        rootPath: repoDir,
        orchestratorCli: "antigravity",
        modelConfig: { cli: "antigravity", modelId: "gemini-4-neon", thinking: "high" },
      });
      const mcp = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });

      // 1. Seed warm slot ORCH-V2-NEON on antigravity / gemini-4-neon / extra
      const todo1 = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "create_todo",
        projectId: project.id,
        title: "首轮预热槽位",
        specMd: "建立初始槽位",
        checklist: [{ title: "预热完成", summary: "确认初始模型为 gemini-4-neon extra" }],
        workerCode: "ORCH-V2-NEON",
        isolationMode: "worktree",
        cliDriver: "antigravity",
        modelId: "gemini-4-neon",
        thinking: "extra",
      });
      expect(todo1.isError).toBeFalsy();
      const c1Id = String((todo1.data.card as Record<string, unknown>).id);

      const start1 = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "start_todo",
        cardId: c1Id,
      });
      expect(start1.isError).toBeFalsy();
      expect(start1.data.reusedExistingSlot).toBe(false);
      const slotId = String(start1.data.subAgentId);
      await waitUntil(() => capturedTurns.length >= 1 && !env.daemon.commandBus.hasLiveSubAgentTurn(slotId), 8_000);
      expect(capturedTurns[0]).toMatchObject({
        cli: "antigravity",
        modelId: "gemini-4-neon",
        thinkingLevel: "extra",
      });

      // Return ORCH-V2-NEON to clean idle `waiting` standby
      env.daemon.repos.taskCards.update(c1Id, { status: "archived", archivedAt: Date.now() });
      env.daemon.repos.subAgents.update(slotId, { status: "waiting", diffAdd: 0, diffDel: 0 });

      // 2. Exact C-287/C-288 repro: start_todo with subAgentId + explicit modelId="gemini-helium" + thinking="high"
      const todo2 = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "create_todo",
        projectId: project.id,
        title: "复用热槽切换至 Helium High",
        specMd: "验证显式覆盖 modelId 和 thinking",
        checklist: [{ title: "覆盖生效", summary: "热槽、任务卡与实际 CLI 启动参数均生效" }],
        isolationMode: "worktree",
      });
      expect(todo2.isError).toBeFalsy();
      const c2Id = String((todo2.data.card as Record<string, unknown>).id);

      const start2 = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "start_todo",
        cardId: c2Id,
        subAgentId: "ORCH-V2-NEON",
        modelId: "gemini-helium",
        thinking: "high",
      });
      expect(start2.isError).toBeFalsy();
      expect(start2.data.reusedExistingSlot).toBe(true);
      expect(start2.data.subAgentId).toBe(slotId);
      expect(start2.data.cliDriver).toBe("antigravity");
      expect(start2.data.modelId).toBe("gemini-helium");
      expect(start2.data.thinking).toBe("high");

      await waitUntil(() => capturedTurns.length >= 2 && !env.daemon.commandBus.hasLiveSubAgentTurn(slotId), 8_000);

      // Verify DB slot, promoted TaskCard, and actual CLI turn request all received gemini-helium / high
      const slotAfter2 = env.daemon.repos.subAgents.getById(slotId)!;
      expect(slotAfter2.cliDriver).toBe("antigravity");
      expect(slotAfter2.modelId).toBe("gemini-helium");
      expect(slotAfter2.thinking).toBe("high");

      const cardAfter2 = env.daemon.repos.taskCards.getById(c2Id)!;
      expect(cardAfter2.cliDriver).toBe("antigravity");
      expect(cardAfter2.modelId).toBe("gemini-helium");
      expect(cardAfter2.thinking).toBe("high");

      expect(capturedTurns[1]).toMatchObject({
        cli: "antigravity",
        modelId: "gemini-helium",
        thinkingLevel: "high",
        externalSid: null, // freshSession cleared old sid
      });

      // 3. Also verify idle `review` and `failed` states accept explicit modelId/thinking overrides
      for (const [idleStatus, nextModel, nextThink] of [
        ["review", "gemini-4-neon", "medium"],
        ["failed", "gemini-helium", "low"],
      ] as const) {
        env.daemon.repos.subAgents.update(slotId, { status: idleStatus, diffAdd: 0, diffDel: 0 });
        const todoNext = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
          action: "create_todo",
          projectId: project.id,
          title: `复用 ${idleStatus} 槽位覆盖模型`,
          checklist: [{ title: `从 ${idleStatus} 覆盖` }],
          isolationMode: "worktree",
        });
        const cardId = String((todoNext.data.card as Record<string, unknown>).id);
        const turnsBefore = capturedTurns.length;
        const startNext = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
          action: "start_todo",
          cardId,
          subAgentId: slotId,
          modelId: nextModel,
          thinking: nextThink,
        });
        expect(startNext.isError).toBeFalsy();
        expect(startNext.data.reusedExistingSlot).toBe(true);
        await waitUntil(
          () => capturedTurns.length >= turnsBefore + 1 && !env.daemon.commandBus.hasLiveSubAgentTurn(slotId),
          8_000,
        );
        expect(env.daemon.repos.subAgents.getById(slotId)).toMatchObject({
          modelId: nextModel,
          thinking: nextThink,
        });
        expect(env.daemon.repos.taskCards.getById(cardId)).toMatchObject({
          modelId: nextModel,
          thinking: nextThink,
        });
        expect(capturedTurns[turnsBefore]).toMatchObject({
          cli: "antigravity",
          modelId: nextModel,
          thinkingLevel: nextThink,
        });
      }
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T136.2: start_todo without cliDriver/modelId/thinking preserves warm slot's existing configuration (both explicit subAgentId and auto-reuse)", async () => {
    const capturedTurns: Array<{ cli: string; modelId?: string; thinkingLevel?: string }> = [];
    const env = await createTestDaemon({
      fixtureHandler: (req: AgentTurnRequest) => {
        capturedTurns.push({
          cli: req.cli,
          modelId: req.modelId,
          thinkingLevel: req.thinkingLevel,
        });
        return {
          text: "ok",
          externalSid: `sid-${capturedTurns.length}`,
          costUsd: 0.001,
          exitCode: 0,
          aborted: false,
        };
      },
    });
    const fakeSupply = makeFakeCliSupply();
    env.daemon.cliRegistry.list = async () => fakeSupply;
    env.daemon.cliRegistry.listInstant = () => fakeSupply;

    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "SlotPreserveRepo");
      const { project } = await client.call("project.create", {
        name: "SlotPreserveRepo",
        rootPath: repoDir,
        orchestratorCli: "antigravity",
        modelConfig: { cli: "antigravity", modelId: "gemini-4-neon", thinking: "high" },
      });
      await client.call("roleProfile.create", {
        code: "WORKER",
        name: "通用研发",
        isolationMode: "worktree",
        primaryModel: { cli: "antigravity", modelId: "gemini-4-neon", thinking: "high" },
      });
      const mcp = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });

      // Seed warm slot on gemini-4-neon / extra (distinct from role/project default thinking="high")
      const todo1 = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "create_todo",
        projectId: project.id,
        title: "初始化 extra 热槽",
        checklist: [{ title: "初始化" }],
        roleId: "WORKER",
        workerCode: "ORCH-V2-NEON",
        isolationMode: "worktree",
        cliDriver: "antigravity",
        modelId: "gemini-4-neon",
        thinking: "extra",
      });
      const c1Id = String((todo1.data.card as Record<string, unknown>).id);
      const s1 = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "start_todo",
        cardId: c1Id,
      });
      if (s1.isError) throw new Error(`s1 failed: ${JSON.stringify(s1.data)}`);
      const slotId = String(s1.data.subAgentId);
      await waitUntil(() => capturedTurns.length >= 1 && !env.daemon.commandBus.hasLiveSubAgentTurn(slotId), 8_000);

      // 1. Reuse via explicit subAgentId WITHOUT modelId/thinking/cliDriver -> preserves gemini-4-neon / extra
      env.daemon.repos.taskCards.update(c1Id, { status: "archived", archivedAt: Date.now() });
      env.daemon.repos.subAgents.update(slotId, { status: "waiting", diffAdd: 0, diffDel: 0 });
      const todo2 = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "create_todo",
        projectId: project.id,
        title: "不传模型沿用旧配置(subAgentId)",
        checklist: [{ title: "沿用检查 1" }],
        isolationMode: "worktree",
      });
      const c2Id = String((todo2.data.card as Record<string, unknown>).id);
      const s2 = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "start_todo",
        cardId: c2Id,
        subAgentId: slotId,
      });
      expect(s2.isError).toBeFalsy();
      expect(s2.data.reusedExistingSlot).toBe(true);
      await waitUntil(() => capturedTurns.length >= 2 && !env.daemon.commandBus.hasLiveSubAgentTurn(slotId), 8_000);
      expect(env.daemon.repos.subAgents.getById(slotId)).toMatchObject({
        cliDriver: "antigravity",
        modelId: "gemini-4-neon",
        thinking: "extra",
      });
      expect(env.daemon.repos.taskCards.getById(c2Id)).toMatchObject({
        cliDriver: "antigravity",
        modelId: "gemini-4-neon",
        thinking: "extra",
      });
      expect(capturedTurns[1]).toEqual({
        cli: "antigravity",
        modelId: "gemini-4-neon",
        thinkingLevel: "extra",
      });

      // 2. Auto-reuse WITHOUT subAgentId and WITHOUT modelId/thinking -> preserves gemini-4-neon / extra (NOT overwritten by role default "high")
      env.daemon.repos.taskCards.update(c2Id, { status: "archived", archivedAt: Date.now() });
      env.daemon.repos.subAgents.update(slotId, { status: "waiting", diffAdd: 0, diffDel: 0 });
      const todo3 = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "create_todo",
        projectId: project.id,
        title: "不传模型自动复用沿用旧配置",
        checklist: [{ title: "沿用检查 2" }],
        roleId: "WORKER",
        isolationMode: "worktree",
      });
      const c3Id = String((todo3.data.card as Record<string, unknown>).id);
      const s3 = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "start_todo",
        cardId: c3Id,
      });
      expect(s3.isError).toBeFalsy();
      expect(s3.data.reusedExistingSlot).toBe(true);
      expect(s3.data.subAgentId).toBe(slotId);
      await waitUntil(() => capturedTurns.length >= 3 && !env.daemon.commandBus.hasLiveSubAgentTurn(slotId), 8_000);
      expect(env.daemon.repos.subAgents.getById(slotId)).toMatchObject({
        cliDriver: "antigravity",
        modelId: "gemini-4-neon",
        thinking: "extra",
      });
      expect(capturedTurns[2]).toEqual({
        cli: "antigravity",
        modelId: "gemini-4-neon",
        thinkingLevel: "extra",
      });
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T136.3: cross-CLI override, incompatible modelId honest error, workerCode reuse, and normal reuse via anna_send_to_worker", async () => {
    const capturedTurns: Array<{ cli: string; modelId?: string; thinkingLevel?: string }> = [];
    const env = await createTestDaemon({
      fixtureHandler: (req: AgentTurnRequest) => {
        capturedTurns.push({
          cli: req.cli,
          modelId: req.modelId,
          thinkingLevel: req.thinkingLevel,
        });
        return {
          text: "ok",
          externalSid: `${req.cli}-sid-${capturedTurns.length}`,
          costUsd: 0.001,
          exitCode: 0,
          aborted: false,
        };
      },
    });
    const fakeSupply = makeFakeCliSupply();
    env.daemon.cliRegistry.list = async () => fakeSupply;
    env.daemon.cliRegistry.listInstant = () => fakeSupply;

    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "CrossCliReuseRepo");
      const { project } = await client.call("project.create", {
        name: "CrossCliReuseRepo",
        rootPath: repoDir,
        orchestratorCli: "antigravity",
        modelConfig: { cli: "antigravity", modelId: "gemini-4-neon", thinking: "high" },
      });
      const mcp = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });

      // Seed antigravity slot
      const todo1 = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "create_todo",
        projectId: project.id,
        title: "初始 AGY 槽位",
        checklist: [{ title: "初始" }],
        workerCode: "MULTI-SLOT",
        isolationMode: "worktree",
        cliDriver: "antigravity",
        modelId: "gemini-4-neon",
        thinking: "high",
      });
      const c1Id = String((todo1.data.card as Record<string, unknown>).id);
      const s1 = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "start_todo",
        cardId: c1Id,
      });
      if (s1.isError) throw new Error(`s1 failed: ${JSON.stringify(s1.data)}`);
      const slotId = String(s1.data.subAgentId);
      await waitUntil(() => capturedTurns.length >= 1 && !env.daemon.commandBus.hasLiveSubAgentTurn(slotId), 8_000);
      env.daemon.repos.taskCards.update(c1Id, { status: "archived", archivedAt: Date.now() });
      env.daemon.repos.subAgents.update(slotId, { status: "waiting", diffAdd: 0, diffDel: 0 });

      // 1. Incompatible cross-CLI modelId without switching cliDriver -> honest error, zero mutation!
      const todoBad = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "create_todo",
        projectId: project.id,
        title: "跨 CLI 错误模型校验",
        checklist: [{ title: "应被拦截" }],
        isolationMode: "worktree",
      });
      const cBadId = String((todoBad.data.card as Record<string, unknown>).id);
      const badRes = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "start_todo",
        cardId: cBadId,
        subAgentId: slotId,
        modelId: "gpt-5.4",
      });
      expect(badRes.isError).toBe(true);
      expect(JSON.stringify(badRes.data)).toContain("gpt-5.4");
      expect(env.daemon.repos.taskCards.getById(cBadId)?.status).toBe("todo");
      expect(env.daemon.repos.subAgents.getById(slotId)?.cliDriver).toBe("antigravity");
      expect(env.daemon.repos.subAgents.getById(slotId)?.modelId).toBe("gemini-4-neon");

      // 2. Valid cross-CLI switch: cliDriver="codex", modelId="gpt-5.4", thinking="medium"
      const switchRes = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "start_todo",
        cardId: cBadId,
        subAgentId: slotId,
        cliDriver: "codex",
        modelId: "gpt-5.4",
        thinking: "medium",
      });
      expect(switchRes.isError).toBeFalsy();
      expect(switchRes.data.reusedExistingSlot).toBe(true);
      await waitUntil(() => capturedTurns.length >= 2 && !env.daemon.commandBus.hasLiveSubAgentTurn(slotId), 8_000);
      expect(env.daemon.repos.subAgents.getById(slotId)).toMatchObject({
        cliDriver: "codex",
        modelId: "gpt-5.4",
        thinking: "medium",
      });
      expect(env.daemon.repos.taskCards.getById(cBadId)).toMatchObject({
        cliDriver: "codex",
        modelId: "gpt-5.4",
        thinking: "medium",
      });
      expect(capturedTurns[1]).toEqual({
        cli: "codex",
        modelId: "gpt-5.4",
        thinkingLevel: "medium",
      });

      // 3. Switch CLI back to antigravity WITHOUT modelId -> clears stale codex "gpt-5.4" (no cross-CLI leak!)
      env.daemon.repos.taskCards.update(cBadId, { status: "archived", archivedAt: Date.now() });
      env.daemon.repos.subAgents.update(slotId, { status: "waiting", diffAdd: 0, diffDel: 0 });
      const todoBack = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "create_todo",
        projectId: project.id,
        title: "切回 AGY 清空旧 Codex 模型",
        checklist: [{ title: "跨 CLI 清理旧模型" }],
        isolationMode: "worktree",
      });
      const cBackId = String((todoBack.data.card as Record<string, unknown>).id);
      const backRes = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "start_todo",
        cardId: cBackId,
        subAgentId: slotId,
        cliDriver: "antigravity",
      });
      expect(backRes.isError).toBeFalsy();
      await waitUntil(() => capturedTurns.length >= 3 && !env.daemon.commandBus.hasLiveSubAgentTurn(slotId), 8_000);
      expect(env.daemon.repos.subAgents.getById(slotId)?.cliDriver).toBe("antigravity");
      expect(env.daemon.repos.subAgents.getById(slotId)?.modelId).toBeNull();
      // Actual turn inherits project default for antigravity (gemini-4-neon), NEVER codex's gpt-5.4
      expect(capturedTurns[2]?.cli).toBe("antigravity");
      expect(capturedTurns[2]?.modelId).not.toBe("gpt-5.4");

      // 4. Auto-reuse by workerCode (Level 1 exact-code match, WITHOUT subAgentId) overrides modelId/thinking in-place
      env.daemon.repos.taskCards.update(cBackId, { status: "archived", archivedAt: Date.now() });
      env.daemon.repos.subAgents.update(slotId, { status: "waiting", diffAdd: 0, diffDel: 0 });
      const todoByCode = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "create_todo",
        projectId: project.id,
        title: "通过 workerCode 复用热槽覆盖模型",
        checklist: [{ title: "workerCode 复用覆盖" }],
        isolationMode: "worktree",
      });
      const cByCodeId = String((todoByCode.data.card as Record<string, unknown>).id);
      const byCodeRes = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_manage_task_cards", {
        action: "start_todo",
        cardId: cByCodeId,
        workerCode: "MULTI-SLOT",
        modelId: "gemini-helium",
        thinking: "high",
      });
      expect(byCodeRes.isError).toBeFalsy();
      expect(byCodeRes.data.reusedExistingSlot).toBe(true);
      expect(byCodeRes.data.subAgentId).toBe(slotId);
      await waitUntil(() => capturedTurns.length >= 4 && !env.daemon.commandBus.hasLiveSubAgentTurn(slotId), 8_000);
      expect(env.daemon.repos.subAgents.getById(slotId)).toMatchObject({
        cliDriver: "antigravity",
        modelId: "gemini-helium",
        thinking: "high",
      });
      expect(env.daemon.repos.taskCards.getById(cByCodeId)).toMatchObject({
        cliDriver: "antigravity",
        modelId: "gemini-helium",
        thinking: "high",
      });
      expect(capturedTurns[3]).toEqual({
        cli: "antigravity",
        modelId: "gemini-helium",
        thinkingLevel: "high",
      });

      // 5. Normal reuse (freshSession=false) via anna_send_to_worker on idle waiting slot with explicit modelId/thinking
      env.daemon.repos.subAgents.update(slotId, { status: "waiting", diffAdd: 0, diffDel: 0 });
      const sendOverride = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_send_to_worker", {
        subAgentId: slotId,
        prompt: "普通复用切模型继续",
        checklist: [{ title: "普通复用切换" }],
        modelId: "gemini-4-neon",
        thinking: "low",
      });
      expect(sendOverride.isError).toBeFalsy();
      await waitUntil(() => capturedTurns.length >= 5 && !env.daemon.commandBus.hasLiveSubAgentTurn(slotId), 8_000);
      expect(env.daemon.repos.subAgents.getById(slotId)).toMatchObject({
        cliDriver: "antigravity",
        modelId: "gemini-4-neon",
        thinking: "low",
      });
      expect(capturedTurns[4]).toEqual({
        cli: "antigravity",
        modelId: "gemini-4-neon",
        thinkingLevel: "low",
      });

      // 6. Reject model override when Worker is actively running
      env.daemon.repos.subAgents.update(slotId, { status: "running" });
      const busyOverride = await callAnnaMcpTool(env.httpUrl, mcp.token, "anna_send_to_worker", {
        subAgentId: slotId,
        prompt: "运行中强改模型应拒绝",
        modelId: "gemini-helium",
      });
      expect(busyOverride.isError).toBe(true);
      expect(env.daemon.repos.subAgents.getById(slotId)?.modelId).toBe("gemini-4-neon");
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);
});
