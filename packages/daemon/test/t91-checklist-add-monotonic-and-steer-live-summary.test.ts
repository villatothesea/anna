import { describe, expect, test } from "bun:test";
import type { TaskChecklistItem } from "@anna/shared";
import type { AgentTurnRequest } from "../src/harness/driver.interface.ts";
import { refineInstructionSummary } from "../src/orchestrator/task-card-service.ts";
import { applyChecklistMutation, maxChecklistSeq } from "../src/orchestrator/task-checklist.ts";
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

const T = 1_700_000_000_000;
const item = (id: string, title: string, extra: Partial<TaskChecklistItem> = {}): TaskChecklistItem => ({
  id,
  title,
  status: "pending",
  updatedAt: T,
  ...extra,
});

describe("T91.A: anna_update_checklist(add) allocates strictly increasing ids", () => {
  test("maxChecklistSeq ignores non chk_N ids", () => {
    expect(maxChecklistSeq([])).toBe(0);
    expect(maxChecklistSeq(["chk_2", "chk_10", "custom", "chk_x", "chk_3"])).toBe(10);
  });

  test("add never back-fills a gap or reuses an existing id (pending items stay intact)", () => {
    const current = [item("chk_1", "Alpha"), item("chk_3", "Gamma", { summary: "keep me" })];
    const next = applyChecklistMutation(current, { actor: "anna", add: [{ title: "Delta" }, { title: "Epsilon" }], now: T + 1 });
    expect(next.map((i) => i.id)).toEqual(["chk_1", "chk_3", "chk_4", "chk_5"]);
    expect(next.find((i) => i.id === "chk_3")).toMatchObject({ title: "Gamma", summary: "keep me", status: "pending" });
    expect(next.find((i) => i.id === "chk_1")?.title).toBe("Alpha");
  });

  test("archived history raises the high-water mark (new round continues after max archived)", () => {
    const current = [
      item("chk_7", "Old round A", { status: "done", archived: true, archivedAt: T }),
      item("chk_2", "Old round B", { status: "done", archived: true, archivedAt: T }),
    ];
    const next = applyChecklistMutation(current, { actor: "anna", add: [{ title: "New round item" }] });
    const added = next.find((i) => i.title === "New round item");
    expect(added?.id).toBe("chk_8");
    expect(next.filter((i) => i.id === "chk_7")).toHaveLength(1);
  });

  test("worker-added items also continue after max id", () => {
    const current = [item("chk_1", "A"), item("chk_2", "B", { status: "running" })];
    const next = applyChecklistMutation(current, { actor: "sub_agent", add: [{ title: "Hidden issue" }] });
    expect(next.map((i) => i.id)).toEqual(["chk_1", "chk_2", "chk_3"]);
    expect(next[2]?.status).toBe("running");
  });

  test("full-list replacement: dropped ids are never recycled and an id-less entry cannot steal a re-sent id", () => {
    const current = [
      item("chk_1", "One", { summary: "s1" }),
      item("chk_2", "Two", { summary: "s2", feedback: "fb2", commitSha: "abc1234" }),
      item("chk_3", "Three"),
    ];
    const next = applyChecklistMutation(current, {
      actor: "anna",
      items: [{ title: "Brand new" }, { id: "chk_2", title: "Two" }, { id: "chk_1", title: "One" }],
    });
    const byTitle = new Map(next.map((i) => [i.title, i]));
    expect(byTitle.get("Two")).toMatchObject({ id: "chk_2", summary: "s2", feedback: "fb2", commitSha: "abc1234" });
    expect(byTitle.get("One")).toMatchObject({ id: "chk_1", summary: "s1" });
    // chk_3 was dropped by the replacement, so the new item must NOT recycle it.
    expect(byTitle.get("Brand new")?.id).toBe("chk_4");
    expect(new Set(next.map((i) => i.id)).size).toBe(next.length);

    const after = applyChecklistMutation(next, { actor: "anna", add: [{ title: "Later" }] });
    expect(after.find((i) => i.title === "Later")?.id).toBe("chk_5");
  });
});

describe("T91.B: anna_send_to_worker follow-up / steer refreshes TaskCard.liveSummary", () => {
  test("refineInstructionSummary condenses markdown into a single plain line", () => {
    expect(refineInstructionSummary("## 标题\n\n- **请**修复 `audit.list` [文档](http://x)\n第二行")).toBe(
      "请修复 audit.list 文档",
    );
    expect(refineInstructionSummary("## 只有标题")).toBe("只有标题");
    expect(refineInstructionSummary("```ts\nconst a = 1;\n```\n> 请保持向后兼容")).toBe("请保持向后兼容");
    expect(refineInstructionSummary("   \n---\n")).toBe("");
    expect(refineInstructionSummary("x".repeat(300)).length).toBe(120);
  });

  test("follow-up, rework and steer each write the instruction summary to the active card and broadcast", async () => {
    let releaseRunningTurn: (() => void) | undefined;
    let turns = 0;
    const unsubs: Array<() => void> = [];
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
      const repoPath = await createTestGitRepo(env.tempRoot, "t91-live-summary");
      const project = await env.daemon.projectService.createProject({
        name: "T91 Live Summary",
        rootPath: repoPath,
        orchestratorCli: "claude",
      });
      const annaToken = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" }).token;

      // Round dispatch creates the active C-xxx card.
      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "BE-WORKER",
        taskTitle: "Live summary slot",
        checklist: [{ title: "实现核心接口", summary: "完成服务端接口与单测" }],
        autoStart: false,
      });
      env.daemon.repos.subAgents.update(sa.id, { status: "waiting" });
      const first = await callMcpTool(env.httpUrl, annaToken, "anna_send_to_worker", {
        subAgentId: sa.id,
        prompt: "开始实现核心接口",
      });
      expect(first.isError).toBe(false);
      await waitUntil(() => turns === 1 && env.daemon.repos.subAgents.getById(sa.id)?.status !== "running", 8_000);
      const card = env.daemon.repos.taskCards.findActiveBySubAgent(sa.id);
      expect(card).toBeTruthy();
      const cardId = card!.id;

      const seen: Array<{ type: string; payload: unknown }> = [];
      const unsub = env.daemon.journal.subscribe((ev) => seen.push(ev as { type: string; payload: unknown }));
      unsubs.push(unsub);
      const cardEvents = () =>
        seen.filter((e) => e.type === "taskCard.updated" && (e.payload as { card?: { id?: string } }).card?.id === cardId);

      // 1) Idle follow-up (追问) on the same round.
      env.daemon.repos.subAgents.update(sa.id, { status: "waiting" });
      const beforeFollow = cardEvents().length;
      const follow = await callMcpTool(env.httpUrl, annaToken, "anna_send_to_worker", {
        subAgentId: sa.id,
        prompt: "## 追问\n请补充 **边界条件** 单测",
      });
      expect(follow.isError).toBe(false);
      expect((follow.json?.taskCard as { id?: string } | null)?.id).toBe(cardId);
      const afterFollow = env.daemon.repos.taskCards.getById(cardId)!;
      expect(afterFollow.liveSummary).toBe("追问：请补充 边界条件 单测");
      const followEvents = cardEvents().slice(beforeFollow);
      expect(
        followEvents.some(
          (e) => (e.payload as { card?: { liveSummary?: string } }).card?.liveSummary === "追问：请补充 边界条件 单测",
        ),
      ).toBe(true);
      await waitUntil(() => turns === 2 && env.daemon.repos.subAgents.getById(sa.id)?.status !== "running", 8_000);

      // 2) Rework.
      env.daemon.repos.subAgents.update(sa.id, { status: "waiting" });
      const rework = await callMcpTool(env.httpUrl, annaToken, "anna_send_to_worker", {
        subAgentId: sa.id,
        prompt: "请修复审校指出的空指针",
        mode: "rework",
      });
      expect(rework.isError).toBe(false);
      expect(env.daemon.repos.taskCards.getById(cardId)!.liveSummary).toBe("返工：请修复审校指出的空指针");
      await waitUntil(() => turns === 3 && env.daemon.repos.subAgents.getById(sa.id)?.status !== "running", 8_000);

      // 3) Steer while running (queued + steered delivery path).
      env.daemon.repos.subAgents.update(sa.id, { status: "waiting" });
      await callMcpTool(env.httpUrl, annaToken, "anna_send_to_worker", { subAgentId: sa.id, prompt: "BLOCK_FOR_STEER" });
      await waitUntil(
        () => releaseRunningTurn !== undefined && env.daemon.repos.subAgents.getById(sa.id)?.status === "running",
        8_000,
      );
      const steer = await callMcpTool(env.httpUrl, annaToken, "anna_send_to_worker", {
        subAgentId: sa.id,
        prompt: "纠偏：请保持向后兼容",
        mode: "steer",
      });
      expect(steer.isError).toBe(false);
      expect(steer.json?.delivery).toBe("steered");
      expect(env.daemon.repos.taskCards.getById(cardId)!.liveSummary).toBe("纠偏：请保持向后兼容");

      const releaseNow = releaseRunningTurn as (() => void) | undefined;
      releaseNow?.();
      await waitUntil(() => env.daemon.repos.subAgents.getById(sa.id)?.status !== "running", 8_000);
    } finally {
      for (const u of unsubs) u();
      const releaseFinally = releaseRunningTurn as (() => void) | undefined;
      releaseFinally?.();
      await env.cleanup();
    }
  }, 30_000);
});
