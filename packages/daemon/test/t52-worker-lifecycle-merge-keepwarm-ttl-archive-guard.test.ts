import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execGit } from "../src/worktree/git.ts";
import { getHeadCommit } from "../src/worktree/manager.ts";
import { createTestDaemon, createTestGitRepo, waitUntil } from "./helpers.ts";

async function callMcpTool(
  httpUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; text: string; json: Record<string, unknown> | null }> {
  const res = await fetch(`${httpUrl}/mcp?st=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Date.now(),
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    result?: { isError?: boolean; content?: Array<{ text?: string }> };
  };
  const text = body.result?.content?.[0]?.text ?? "";
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = null;
  }
  return { isError: Boolean(body.result?.isError), text, json };
}

describe("T52: Worker Lifecycle — Merge/Archive Decoupling, Idle TTL Auto-Archive & Archived Cold-Wake Guard", () => {
  test("T52.1: keepWarm=true merges to main, aligns worktree to main HEAD, returns to waiting, supports Round 2 follow-up, then default merge archives & GCs worktree", async () => {
    let round = 0;
    const seenExternalSids: Array<string | null> = [];
    let envRef: Awaited<ReturnType<typeof createTestDaemon>> | null = null;

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        if (req.sessionScopeKey === "anna:global") {
          return { text: "ok", externalSid: "anna-sid-1", costUsd: 0, exitCode: 0, aborted: false };
        }
        round += 1;
        seenExternalSids.push(req.externalSid ?? null);
        const saId = req.env.ANNA_SUB_AGENT_ID!;
        const sa = envRef!.daemon.repos.subAgents.getById(saId)!;
        if (round === 1) {
          writeFileSync(join(sa.worktreePath, "round1.txt"), "round-1-payload\n", "utf8");
          await envRef!.daemon.lifecycleService.submitWorkerHandoff({
            subAgentId: saId,
            summaryMd: "Round 1 delivered round1.txt",
            changedFiles: ["round1.txt"],
            verifyPassed: true,
          });
        } else {
          writeFileSync(join(sa.worktreePath, "round2.txt"), "round-2-payload\n", "utf8");
          await envRef!.daemon.lifecycleService.submitWorkerHandoff({
            subAgentId: saId,
            summaryMd: "Round 2 delivered round2.txt",
            changedFiles: ["round2.txt"],
            verifyPassed: true,
          });
        }
        return {
          text: `Round ${round} complete`,
          externalSid: "worker-warm-sid-1",
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      },
    });
    envRef = env;

    try {
      const repoPath = await createTestGitRepo(env.tempRoot, "t52-keepwarm");
      const project = await env.daemon.projectService.createProject({
        name: "T52 KeepWarm Project",
        rootPath: repoPath,
        orchestratorCli: "claude",
      });
      const annaToken = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" }).token;

      // Spawn worker for Round 1
      const spawned = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "WARM-1",
        taskTitle: "Two-round feature delivery",
        checklist: ["Deliver round 1"],
        autoStart: true,
      });

      await waitUntil(() => env.daemon.repos.subAgents.getById(spawned.id)?.status === "review", 8_000);

      // Merge Round 1 with default postMerge (defaults to keep_warm / keepWarm=true)
      const merge1 = await callMcpTool(env.httpUrl, annaToken, "anna_trigger_merge", {
        subAgentId: spawned.id,
        skipVerify: true,
        userConfirmed: true,
      });
      expect(merge1.isError).toBe(false);
      expect(merge1.json?.merged).toBe(true);
      expect(merge1.json?.keptWarm).toBe(true);
      expect(merge1.json?.workerStatus).toBe("waiting");

      // Verify main has round1.txt and worktree is STILL ALIVE aligned to main HEAD
      expect(readFileSync(join(repoPath, "round1.txt"), "utf8")).toBe("round-1-payload\n");
      const mainHead1 = await getHeadCommit(repoPath);
      const afterMerge1 = env.daemon.repos.subAgents.getById(spawned.id)!;
      expect(afterMerge1.status).toBe("waiting");
      expect(afterMerge1.merged).toBe(false);
      expect(afterMerge1.mergedCommit).toBe(mainHead1);
      expect(afterMerge1.baseCommit).toBe(mainHead1);
      expect(afterMerge1.headCommit).toBe(mainHead1);
      expect(afterMerge1.externalSid).toBe("worker-warm-sid-1");
      expect(afterMerge1.checklist?.every((c) => c.status === "done")).toBe(true);
      expect(existsSync(afterMerge1.worktreePath)).toBe(true);
      expect(await getHeadCommit(afterMerge1.worktreePath)).toBe(mainHead1);

      // Round 2: Send follow-up instruction to the warm waiting worker via anna_send_to_worker
      const followUp = await callMcpTool(env.httpUrl, annaToken, "anna_send_to_worker", {
        subAgentId: spawned.id,
        prompt: "Proceed with Round 2",
        checklist: ["Deliver round 2"],
      });
      expect(followUp.isError).toBe(false);
      expect(followUp.json?.ok).toBe(true);

      await waitUntil(
        () => round === 2 && env.daemon.repos.subAgents.getById(spawned.id)?.status === "review",
        8_000,
      );
      // Confirm CLI session context was preserved across keepWarm merge!
      expect(seenExternalSids[1]).toBe("worker-warm-sid-1");

      // Merge Round 2 with explicit archive mode (`postMerge: "archive"`)
      const merge2 = await callMcpTool(env.httpUrl, annaToken, "anna_trigger_merge", {
        subAgentId: spawned.id,
        skipVerify: true,
        postMerge: "archive",
        userConfirmed: true,
      });
      expect(merge2.isError).toBe(false);
      expect(merge2.json?.merged).toBe(true);
      expect(merge2.json?.keptWarm).toBe(false);
      expect(merge2.json?.workerStatus).toBe("ok");

      // Verify main has round2.txt and worktree was reclaimed by GC + archivedAt stamped
      expect(readFileSync(join(repoPath, "round2.txt"), "utf8")).toBe("round-2-payload\n");
      const afterMerge2 = env.daemon.repos.subAgents.getById(spawned.id)!;
      expect(afterMerge2.status).toBe("ok");
      expect(afterMerge2.merged).toBe(true);
      expect(afterMerge2.archivedAt).not.toBeNull();
      expect(existsSync(afterMerge2.worktreePath)).toBe(false);
    } finally {
      await env.cleanup();
    }
  });

  test("T52.2: Explicit archive via anna_control_worker(action='archive') reclaims worktree and preserves handoffSummaryMd", async () => {
    const env = await createTestDaemon();
    try {
      const repoPath = await createTestGitRepo(env.tempRoot, "t52-explicit-archive");
      const project = await env.daemon.projectService.createProject({
        name: "T52 Explicit Archive Project",
        rootPath: repoPath,
        orchestratorCli: "claude",
      });
      const annaToken = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" }).token;

      // 1. Merged (keepWarm) worker -> explicit archive => status='ok', merged=true, worktree GC'd, handoffSummaryMd preserved
      const wMerged = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "ARC-MERGED",
        taskTitle: "Merged warm worker to archive",
        autoStart: false,
      });
      writeFileSync(join(wMerged.worktreePath, "delivered.txt"), "ok\n", "utf8");
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: wMerged.id,
        summaryMd: "Delivered feature X cleanly",
        changedFiles: ["delivered.txt"],
        verifyPassed: true,
      });
      const mRes = await env.daemon.mergePipeline.executeMerge(wMerged.id, {
        skipVerify: true,
        keepWarm: true,
      });
      expect(mRes.merged).toBe(true);
      expect(existsSync(wMerged.worktreePath)).toBe(true);

      const archMerged = await callMcpTool(env.httpUrl, annaToken, "anna_control_worker", {
        subAgentId: wMerged.id,
        action: "archive",
        reason: "done_with_iterations",
      });
      expect(archMerged.isError).toBe(false);
      expect(archMerged.json?.ok).toBe(true);
      expect(archMerged.json?.status).toBe("ok");
      expect(archMerged.json?.worktreeRemoved).toBe(true);

      const dbMerged = env.daemon.repos.subAgents.getById(wMerged.id)!;
      expect(dbMerged.status).toBe("ok");
      expect(dbMerged.merged).toBe(true);
      expect(dbMerged.archivedAt).not.toBeNull();
      expect(dbMerged.discardedReason).toBeNull();
      expect(dbMerged.handoffSummaryMd).toBe("Delivered feature X cleanly");
      expect(existsSync(dbMerged.worktreePath)).toBe(false);

      // 2. Unmerged waiting/review worker -> explicit archive => status='archived', worktree GC'd, handoffSummaryMd preserved
      const wUnmerged = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "ARC-WAITING",
        taskTitle: "Waiting worker to archive",
        autoStart: false,
      });
      env.daemon.repos.subAgents.update(wUnmerged.id, {
        status: "waiting",
        handoffSummaryMd: "Research notes preserved on archive",
      });
      expect(existsSync(wUnmerged.worktreePath)).toBe(true);

      const archUnmerged = await callMcpTool(env.httpUrl, annaToken, "anna_control_worker", {
        subAgentId: wUnmerged.id,
        action: "archive",
      });
      expect(archUnmerged.isError).toBe(false);
      expect(archUnmerged.json?.status).toBe("archived");
      expect(archUnmerged.json?.worktreeRemoved).toBe(true);

      const dbUnmerged = env.daemon.repos.subAgents.getById(wUnmerged.id)!;
      expect(dbUnmerged.status).toBe("archived");
      expect(dbUnmerged.archivedAt).not.toBeNull();
      expect(dbUnmerged.discardedReason).toBeNull();
      expect(dbUnmerged.handoffSummaryMd).toBe("Research notes preserved on archive");
      expect(existsSync(dbUnmerged.worktreePath)).toBe(false);
    } finally {
      await env.cleanup();
    }
  });

  test("T52.4: Archived terminal workers reject direct cold-wake and guide Spawn from Handoff (handoffFromAgentIds)", async () => {
    const env = await createTestDaemon();
    try {
      const repoPath = await createTestGitRepo(env.tempRoot, "t52-cold-wake-guard");
      const project = await env.daemon.projectService.createProject({
        name: "T52 Cold Wake Guard Project",
        rootPath: repoPath,
        orchestratorCli: "claude",
      });
      const annaToken = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" }).token;

      const w = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "TERM-1",
        taskTitle: "Archived terminal worker",
        autoStart: false,
      });
      env.daemon.repos.subAgents.update(w.id, {
        status: "waiting",
        handoffSummaryMd: "Final distilled summary for Spawn from Handoff",
      });
      await env.daemon.lifecycleService.archiveSubAgent(w.id);

      // 1. MCP anna_send_to_worker must reject with Spawn from Handoff guidance
      const sendRes = await callMcpTool(env.httpUrl, annaToken, "anna_send_to_worker", {
        subAgentId: w.id,
        prompt: "Try to wake archived worker",
      });
      expect(sendRes.isError).toBe(true);
      expect(sendRes.json?.errorCode).toBe("INVALID_WORKER_STATE");
      expect(String(sendRes.json?.message ?? "")).toContain("anna_spawn_worker");
      expect(String(sendRes.json?.message ?? "")).toContain("handoffFromAgentIds");
      expect(String(sendRes.json?.message ?? "")).toContain(w.id);
      expect((sendRes.json?.details as Record<string, unknown>)?.recommendedTool).toBe("anna_spawn_worker");
      expect((sendRes.json?.details as Record<string, unknown>)?.handoffFromAgentIds).toEqual([w.id]);

      // 2. MCP anna_control_worker(action='resume') must reject with Spawn from Handoff guidance
      const resumeRes = await callMcpTool(env.httpUrl, annaToken, "anna_control_worker", {
        subAgentId: w.id,
        action: "resume",
      });
      expect(resumeRes.isError).toBe(true);
      expect(resumeRes.json?.errorCode).toBe("INVALID_WORKER_STATE");
      expect(String(resumeRes.json?.message ?? "")).toContain("anna_spawn_worker");
      expect(String(resumeRes.json?.message ?? "")).toContain("handoffFromAgentIds");

      // 3. Direct RPC/service controlSubAgent('resume') must also reject
      await expect(
        env.daemon.lifecycleService.controlSubAgent({ subAgentId: w.id, action: "resume" }),
      ).rejects.toThrow("handoffFromAgentIds");
    } finally {
      await env.cleanup();
    }
  });
});
