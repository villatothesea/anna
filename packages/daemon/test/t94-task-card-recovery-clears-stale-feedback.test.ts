import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TaskCardDTO } from "@anna/shared";
import type { AgentTurnRequest } from "../src/harness/driver.interface.ts";
import { execGit } from "../src/worktree/git.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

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

describe("T94: TaskCard recovery from failed/blocked clears stale feedbackMd and broadcasts", () => {
  test("T94.1: anna_send_to_worker resuming a failed Worker clears stale error feedbackMd and broadcasts taskCard.updated", async () => {
    let releaseTurn: (() => void) | undefined;
    const env = await createTestDaemon({
      fixtureHandler: async (req: AgentTurnRequest) => {
        if (req.sessionScopeKey === "anna:global") {
          return { text: "ok", externalSid: "anna-sid", costUsd: 0, exitCode: 0, aborted: false };
        }
        await new Promise<void>((resolve) => {
          releaseTurn = resolve;
          if (req.signal?.aborted) resolve();
          req.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return {
          text: "Recovered and finished",
          externalSid: req.externalSid ?? "worker-sid-1",
          costUsd: 0,
          exitCode: 0,
          aborted: Boolean(req.signal?.aborted),
        };
      },
    });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "T94FailedResumeRepo");
      const { project } = await client.call("project.create", {
        name: "T94FailedResumeRepo",
        rootPath: repoDir,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "BE-WORKER",
        taskTitle: "Fix stale error feedback",
        specMd: "Reproduce failed -> resume feedback cleanup",
        checklist: [{ title: "Clear stale failure feedback on resume", summary: "验证异常恢复清空反馈" }],
        autoStart: false,
      });

      const projRec = env.daemon.repos.projects.getById(project.id)!;
      const errMsg = "Worker process tree exited without finishing the turn (ActiveProcesses=0)";
      const failedSa = env.daemon.repos.subAgents.update(subAgent.id, {
        status: "failed",
        lastErrorMessage: errMsg,
      })!;
      const failedCard = env.daemon.taskCardService.onWorkerStatusMirror({
        project: projRec,
        subAgent: failedSa,
        status: "failed",
        feedbackMd: errMsg,
      });
      expect(failedCard).toBeTruthy();
      expect(failedCard!.status).toBe("failed");
      expect(failedCard!.feedbackMd).toBe(errMsg);

      const eventsBefore = client.events.length;
      const annaToken = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" }).token;

      // Resume the failed Worker in place via anna_send_to_worker (same round)
      const res = await callMcpTool(env.httpUrl, annaToken, "anna_send_to_worker", {
        subAgentId: subAgent.id,
        prompt: "进程已恢复，请继续完成当前检查项。",
      });
      expect(res.isError).toBe(false);
      expect((res.json?.taskCard as { id?: string } | null)?.id).toBe(failedCard!.id);

      await waitUntil(
        () => releaseTurn !== undefined && env.daemon.repos.subAgents.getById(subAgent.id)?.status === "running",
        8_000,
      );

      // While running, the active card MUST have status="running" and feedbackMd=null
      const liveCard = (await client.call("taskCard.get", { cardId: failedCard!.id })).card;
      expect(liveCard.id).toBe(failedCard!.id);
      expect(liveCard.status).toBe("running");
      expect(liveCard.feedbackMd).toBeNull();

      // Verify WebSocket broadcast delivered taskCard.updated with status="running" and feedbackMd=null
      const broadcastEv = await client.waitForEvent(
        (ev) => {
          if (ev.type !== "taskCard.updated" || !ev.payload || typeof ev.payload !== "object") {
            return false;
          }
          const card = (ev.payload as { card?: TaskCardDTO }).card;
          return card?.id === failedCard!.id && card?.status === "running" && card?.feedbackMd === null;
        },
        3_000,
      );
      expect(client.events.length).toBeGreaterThan(eventsBefore);
      expect((broadcastEv.payload as { card: TaskCardDTO }).card.feedbackMd).toBeNull();

      releaseTurn?.();
      await waitUntil(() => env.daemon.repos.subAgents.getById(subAgent.id)?.status !== "running", 8_000);
    } finally {
      releaseTurn?.();
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T94.2: blocked -> running recovery clears stale feedbackMd across dispatch, status mirror, and progress update", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "T94BlockedRecoveryRepo");
      const { project } = await client.call("project.create", {
        name: "T94BlockedRecoveryRepo",
        rootPath: repoDir,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "BE-WORKER",
        taskTitle: "Blocked recovery",
        checklist: [{ title: "Verify blocked recovery clears feedbackMd" }],
        autoStart: false,
      });
      const projRec = env.daemon.repos.projects.getById(project.id)!;
      const sa = env.daemon.repos.subAgents.getById(subAgent.id)!;
      const activeCard = env.daemon.repos.taskCards.findActiveBySubAgent(sa.id)!;

      // 1) blocked -> running via onWorkerStatusMirror
      env.daemon.taskCardService.onWorkerStatusMirror({
        project: projRec,
        subAgent: sa,
        status: "blocked",
        livePhase: "blocked",
        liveSummary: "等待权限确认",
        feedbackMd: "Stale blocked error 1",
      });
      const afterMirror = env.daemon.taskCardService.onWorkerStatusMirror({
        project: projRec,
        subAgent: sa,
        status: "running",
      })!;
      expect(afterMirror.status).toBe("running");
      expect(afterMirror.livePhase).toBeNull();
      expect(afterMirror.liveSummary).toBeNull();
      expect(afterMirror.feedbackMd).toBeNull();

      // 2) blocked -> running via onWorkerDispatched (in-place reuse)
      env.daemon.taskCardService.onWorkerStatusMirror({
        project: projRec,
        subAgent: sa,
        status: "blocked",
        livePhase: "blocked",
        liveSummary: "静默挂起",
        feedbackMd: "Stale blocked error 2",
      });
      const afterDispatch = env.daemon.taskCardService.onWorkerDispatched({
        project: projRec,
        subAgent: sa,
      });
      expect(afterDispatch.id).toBe(activeCard.id);
      expect(afterDispatch.status).toBe("running");
      expect(afterDispatch.livePhase).toBeNull();
      expect(afterDispatch.feedbackMd).toBeNull();

      // 3) blocked -> running via onWorkerProgressUpdate with active phase
      env.daemon.taskCardService.onWorkerStatusMirror({
        project: projRec,
        subAgent: sa,
        status: "blocked",
        livePhase: "blocked",
        feedbackMd: "Stale blocked error 3",
      });
      const afterProgress = env.daemon.taskCardService.onWorkerProgressUpdate({
        project: projRec,
        subAgent: sa,
        phase: "coding",
        summary: "已解除阻塞，继续编码",
      })!;
      expect(afterProgress.status).toBe("running");
      expect(afterProgress.livePhase).toBe("coding");
      expect(afterProgress.liveSummary).toBe("已解除阻塞，继续编码");
      expect(afterProgress.feedbackMd).toBeNull();
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T94.3: preserves legitimate delivery feedbackMd on review, merged_unreleased, and archived cards", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "T94PreserveDeliveryFeedbackRepo");
      const { project } = await client.call("project.create", {
        name: "T94PreserveDeliveryFeedbackRepo",
        rootPath: repoDir,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "BE-WORKER",
        taskTitle: "Delivery feedback preservation",
        checklist: [{ title: "Deliver feature cleanly" }],
        autoStart: false,
      });
      const projRec = env.daemon.repos.projects.getById(project.id)!;
      const sa = env.daemon.repos.subAgents.getById(subAgent.id)!;
      const c1 = env.daemon.repos.taskCards.findActiveBySubAgent(sa.id)!;

      // Commit a product file and submit handoff -> review with delivery feedbackMd
      mkdirSync(join(sa.worktreePath, "packages", "daemon", "src"), { recursive: true });
      writeFileSync(join(sa.worktreePath, "packages", "daemon", "src", "feature.ts"), "export const ok = true;\n", "utf8");
      await execGit(sa.worktreePath, ["add", "."]);
      await execGit(sa.worktreePath, ["commit", "-m", "feat: add feature"]);

      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: sa.id,
        summaryMd: "Delivered feature and verified unit tests",
        changedFiles: ["packages/daemon/src/feature.ts"],
        verifyPassed: true,
      });
      expect(env.daemon.repos.taskCards.getById(c1.id)!.status).toBe("review");
      expect(env.daemon.repos.taskCards.getById(c1.id)!.feedbackMd).toBe("Delivered feature and verified unit tests");

      // Rework dispatch on a review card MUST NOT clear its existing delivery feedbackMd
      const afterRework = env.daemon.taskCardService.onWorkerDispatched({
        project: projRec,
        subAgent: env.daemon.repos.subAgents.getById(sa.id)!,
      });
      expect(afterRework.id).toBe(c1.id);
      expect(afterRework.status).toBe("running");
      expect(afterRework.feedbackMd).toBe("Delivered feature and verified unit tests");

      // Mirror running on a review card also preserves delivery feedbackMd
      env.daemon.repos.taskCards.update(c1.id, { status: "review" });
      const mirroredReview = env.daemon.taskCardService.onWorkerStatusMirror({
        project: projRec,
        subAgent: env.daemon.repos.subAgents.getById(sa.id)!,
        status: "running",
      })!;
      expect(mirroredReview.feedbackMd).toBe("Delivered feature and verified unit tests");

      // Merge seals C-001 into merged_unreleased with delivery feedbackMd preserved
      const mergeRes = await env.daemon.mergePipeline.executeMerge(sa.id, {
        skipVerify: true,
        keepWarm: true,
      });
      expect(mergeRes.merged).toBe(true);
      const sealedC1 = env.daemon.repos.taskCards.getById(c1.id)!;
      expect(sealedC1.status).toBe("merged_unreleased");
      expect(sealedC1.feedbackMd).toBe("Delivered feature and verified unit tests");

      // Exempt-archiving C-001 preserves its delivery feedbackMd as archived
      const archivedC1 = env.daemon.taskCardService.archiveExemptCard(c1.id);
      expect(archivedC1.status).toBe("archived");
      expect(archivedC1.feedbackMd).toBe("Delivered feature and verified unit tests");
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);
});
