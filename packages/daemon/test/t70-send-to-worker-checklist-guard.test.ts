import { describe, expect, test } from "bun:test";
import type { AgentTurnRequest } from "../src/harness/driver.interface.ts";
import { hasActiveUnfinishedChecklist } from "../src/orchestrator/task-checklist.ts";
import { createTestDaemon, createTestGitRepo, waitUntil } from "./helpers.ts";

async function callMcpTool(
  httpUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; text: string; json: Record<string, unknown> | null }> {
  const res = await fetch(`${httpUrl}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Math.floor(Math.random() * 1_000_000),
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const body = (await res.json()) as {
    result?: { isError?: boolean; content?: Array<{ type: string; text?: string }> };
    error?: { message: string };
  };
  const text = body.result?.content?.[0]?.text ?? body.error?.message ?? "";
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = null;
  }
  return { isError: Boolean(body.result?.isError || body.error), text, json };
}

describe("T70: anna_send_to_worker empty-checklist dispatch guard", () => {
  test("T70.1: hasActiveUnfinishedChecklist accurately distinguishes active unfinished vs empty/done/archived", () => {
    const now = Date.now();
    expect(hasActiveUnfinishedChecklist(undefined)).toBe(false);
    expect(hasActiveUnfinishedChecklist([])).toBe(false);
    expect(
      hasActiveUnfinishedChecklist([
        { id: "chk_1", title: "Finished", status: "done", updatedAt: now },
      ]),
    ).toBe(false);
    expect(
      hasActiveUnfinishedChecklist([
        { id: "chk_1", title: "Archived pending", status: "pending", updatedAt: now, archived: true, archivedAt: now },
        { id: "chk_2", title: "Archived done", status: "done", updatedAt: now, archived: true, archivedAt: now },
      ]),
    ).toBe(false);
    expect(
      hasActiveUnfinishedChecklist([
        { id: "chk_1", title: "Finished", status: "done", updatedAt: now },
        { id: "chk_2", title: "Still pending", status: "pending", updatedAt: now },
      ]),
    ).toBe(true);
    expect(
      hasActiveUnfinishedChecklist([
        { id: "chk_1", title: "In progress", status: "running", updatedAt: now },
      ]),
    ).toBe(true);
    expect(
      hasActiveUnfinishedChecklist([
        { id: "chk_1", title: "In review", status: "review", updatedAt: now },
      ]),
    ).toBe(true);
  });

  test("T70.2: rejects anna_send_to_worker without checklist when Worker has no active unfinished items (empty / all done / all archived / freshSession)", async () => {
    let workerTurns = 0;
    const env = await createTestDaemon({
      fixtureHandler: async (req: AgentTurnRequest) => {
        if (req.sessionScopeKey === "anna:global") {
          return { text: "ok", externalSid: "anna-sid", costUsd: 0, exitCode: 0, aborted: false };
        }
        workerTurns += 1;
        return {
          text: `worker turn #${workerTurns}`,
          externalSid: `worker-sid-${workerTurns}`,
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      },
    });
    try {
      const repoPath = await createTestGitRepo(env.tempRoot, "t70-guard-reject");
      const project = await env.daemon.projectService.createProject({
        name: "T70 Guard Reject",
        rootPath: repoPath,
        orchestratorCli: "claude",
      });
      const annaToken = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" }).token;
      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "FE-WORKER",
        taskTitle: "Standing frontend slot",
        autoStart: false,
      });

      // 1) Empty checklist on waiting Worker -> rejected
      env.daemon.repos.subAgents.update(sa.id, {
        status: "waiting",
        externalSid: "sid-keep-intact",
        checklist: [],
      });
      const emptyRes = await callMcpTool(env.httpUrl, annaToken, "anna_send_to_worker", {
        subAgentId: sa.id,
        prompt: "帮我做个新功能",
      });
      expect(emptyRes.isError).toBe(true);
      expect(emptyRes.json?.errorCode).toBe("INVALID_PARAMS");
      expect(emptyRes.text).toContain("checklist");
      expect(emptyRes.text).toContain("title");
      expect(emptyRes.text).toContain("summary");
      expect(workerTurns).toBe(0);

      // 2) Explicit empty array or whitespace-only checklist -> still rejected
      const blankRes = await callMcpTool(env.httpUrl, annaToken, "anna_send_to_worker", {
        subAgentId: sa.id,
        prompt: "帮我做个新功能",
        checklist: [],
      });
      expect(blankRes.isError).toBe(true);
      expect(blankRes.json?.errorCode).toBe("INVALID_PARAMS");

      // 3) All items `done` (unarchived) + freshSession: true -> rejected with ZERO side effects
      const now = Date.now();
      env.daemon.repos.subAgents.update(sa.id, {
        status: "waiting",
        externalSid: "sid-keep-intact",
        checklist: [{ id: "chk_done", title: "上轮已完成", status: "done", updatedAt: now }],
      });
      const doneFreshRes = await callMcpTool(env.httpUrl, annaToken, "anna_send_to_worker", {
        subAgentId: sa.id,
        prompt: "开启不相关新任务",
        freshSession: true,
      });
      expect(doneFreshRes.isError).toBe(true);
      expect(doneFreshRes.json?.errorCode).toBe("INVALID_PARAMS");
      expect(workerTurns).toBe(0);
      // Guard must run BEFORE freshSession reset & message persistence
      const afterReject = env.daemon.repos.subAgents.getById(sa.id)!;
      expect(afterReject.externalSid).toBe("sid-keep-intact");
      expect(afterReject.checklist?.[0]?.archived ?? false).toBe(false);
      expect(
        env.daemon.repos.messages.listHistory({ channel: "sub_agent", subAgentId: sa.id, limit: 20 }).messages.length,
      ).toBe(0);

      // 4) All items archived -> rejected without checklist
      env.daemon.repos.subAgents.update(sa.id, {
        status: "waiting",
        checklist: [
          { id: "chk_arch", title: "历史已归档项", status: "pending", updatedAt: now, archived: true, archivedAt: now },
        ],
      });
      const archivedRes = await callMcpTool(env.httpUrl, annaToken, "anna_send_to_worker", {
        subAgentId: sa.id,
        prompt: "继续派新任务",
      });
      expect(archivedRes.isError).toBe(true);
      expect(archivedRes.json?.errorCode).toBe("INVALID_PARAMS");
      expect(workerTurns).toBe(0);

      // 5) Providing non-empty checklist with { title, summary } -> allowed and persisted
      const okRes = await callMcpTool(env.httpUrl, annaToken, "anna_send_to_worker", {
        subAgentId: sa.id,
        prompt: "执行带清单的新任务",
        freshSession: true,
        checklist: [{ title: "新增防呆校验", summary: "确保空清单派单被拦截并提示总控补充清单" }],
      });
      expect(okRes.isError).toBe(false);
      expect(okRes.json?.ok).toBe(true);
      await waitUntil(() => workerTurns === 1 && env.daemon.repos.subAgents.getById(sa.id)?.status === "waiting", 8_000);
      const afterOk = env.daemon.repos.subAgents.getById(sa.id)!;
      expect(
        (afterOk.checklist ?? []).some(
          (c) => !c.archived && c.title === "新增防呆校验" && c.summary?.includes("确保空清单派单被拦截"),
        ),
      ).toBe(true);
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test("T70.3: allows omitting checklist when Worker already has active unfinished items (in-round follow-up, rework, steer)", async () => {
    let releaseRunningTurn: (() => void) | undefined;
    let turns = 0;
    const env = await createTestDaemon({
      fixtureHandler: async (req: AgentTurnRequest) => {
        if (req.sessionScopeKey === "anna:global") {
          return { text: "ok", externalSid: "anna-sid", costUsd: 0, exitCode: 0, aborted: false };
        }
        turns += 1;
        if (req.prompt.includes("BLOCK_FOR_STEER")) {
          await new Promise<void>((resolve) => {
            releaseRunningTurn = resolve;
            if (req.signal?.aborted) resolve();
            req.signal?.addEventListener("abort", () => resolve(), { once: true });
          });
        }
        return {
          text: `ack #${turns}`,
          externalSid: req.externalSid ?? `sid-${turns}`,
          costUsd: 0,
          exitCode: 0,
          aborted: Boolean(req.signal?.aborted),
        };
      },
    });
    try {
      const repoPath = await createTestGitRepo(env.tempRoot, "t70-guard-allow");
      const project = await env.daemon.projectService.createProject({
        name: "T70 Guard Allow",
        rootPath: repoPath,
        orchestratorCli: "claude",
      });
      const annaToken = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" }).token;
      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "BE-WORKER",
        taskTitle: "Active checklist slot",
        checklist: [{ title: "实现核心接口", summary: "完成服务端接口与单测" }],
        autoStart: false,
      });

      // 1) Waiting Worker with active `pending` item -> follow-up without checklist is ALLOWED
      env.daemon.repos.subAgents.update(sa.id, { status: "waiting" });
      const followRes = await callMcpTool(env.httpUrl, annaToken, "anna_send_to_worker", {
        subAgentId: sa.id,
        prompt: "补充边界条件说明",
      });
      expect(followRes.isError).toBe(false);
      await waitUntil(() => turns === 1 && env.daemon.repos.subAgents.getById(sa.id)?.status === "waiting", 8_000);

      // 2) Review Worker with `review` item -> mode="rework" without checklist is ALLOWED and reverts review -> running
      const now = Date.now();
      env.daemon.repos.subAgents.update(sa.id, {
        status: "review",
        checklist: [{ id: "chk_1", title: "实现核心接口", summary: "完成服务端接口与单测", status: "review", updatedAt: now }],
      });
      const reworkRes = await callMcpTool(env.httpUrl, annaToken, "anna_send_to_worker", {
        subAgentId: sa.id,
        prompt: "请修复审校指出的空指针",
        mode: "rework",
      });
      expect(reworkRes.isError).toBe(false);
      await waitUntil(() => turns === 2 && env.daemon.repos.subAgents.getById(sa.id)?.status === "waiting", 8_000);

      // 3) Running Worker with active `running` item -> mode="steer" without checklist is ALLOWED
      env.daemon.repos.subAgents.update(sa.id, {
        status: "waiting",
        checklist: [{ id: "chk_1", title: "实现核心接口", summary: "完成服务端接口与单测", status: "running", updatedAt: now }],
      });
      const startBlocking = await callMcpTool(env.httpUrl, annaToken, "anna_send_to_worker", {
        subAgentId: sa.id,
        prompt: "BLOCK_FOR_STEER",
      });
      expect(startBlocking.isError).toBe(false);
      await waitUntil(() => releaseRunningTurn !== undefined && env.daemon.repos.subAgents.getById(sa.id)?.status === "running", 8_000);

      const steerRes = await callMcpTool(env.httpUrl, annaToken, "anna_send_to_worker", {
        subAgentId: sa.id,
        prompt: "纠偏：请保持向后兼容",
        mode: "steer",
      });
      expect(steerRes.isError).toBe(false);
      expect(steerRes.json?.delivery).toBe("steered");

      const releaseNow = releaseRunningTurn as (() => void) | undefined;
      releaseNow?.();
      await waitUntil(() => env.daemon.repos.subAgents.getById(sa.id)?.status === "waiting", 8_000);
    } finally {
      const releaseFinally = releaseRunningTurn as (() => void) | undefined;
      releaseFinally?.();
      await env.cleanup();
    }
  }, 30_000);
});
