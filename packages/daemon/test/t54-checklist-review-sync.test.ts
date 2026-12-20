import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import {
  advanceChecklistOnHandoff,
  advanceRunningChecklistToReview,
} from "../src/orchestrator/task-checklist.ts";
import { createTestDaemon, createTestGitRepo, type TestEnv } from "./helpers.ts";

let env: TestEnv | null = null;

async function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await Bun.sleep(25);
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

afterEach(async () => {
  if (env) {
    await env.cleanup();
    env = null;
  }
});

describe("checklist review status synchronization", () => {
  test("advanceRunningChecklistToReview only promotes running items and updates updatedAt", () => {
    const initial = [
      { id: "chk_1", title: "Step 1", status: "done" as const, updatedAt: 100 },
      { id: "chk_2", title: "Step 2", status: "review" as const, updatedAt: 100 },
      { id: "chk_3", title: "Step 3", status: "running" as const, updatedAt: 100 },
      { id: "chk_4", title: "Step 4", status: "pending" as const, updatedAt: 100 },
    ];
    const res = advanceRunningChecklistToReview(initial, 999);
    expect(res.changed).toBe(true);
    expect(res.items.map((i) => ({ id: i.id, status: i.status, updatedAt: i.updatedAt }))).toEqual([
      { id: "chk_1", status: "done", updatedAt: 100 },
      { id: "chk_2", status: "review", updatedAt: 100 },
      { id: "chk_3", status: "review", updatedAt: 999 },
      { id: "chk_4", status: "pending", updatedAt: 100 },
    ]);

    const noChange = advanceRunningChecklistToReview(res.items, 1234);
    expect(noChange.changed).toBe(false);
  });

  test("advanceChecklistOnHandoff promotes both pending and running items to review", () => {
    const initial = [
      { id: "chk_1", title: "Step 1", status: "running" as const, updatedAt: 100 },
      { id: "chk_2", title: "Step 2", status: "pending" as const, updatedAt: 100 },
      { id: "chk_3", title: "Step 3", status: "done" as const, updatedAt: 100 },
    ];
    const res = advanceChecklistOnHandoff(initial, 555);
    expect(res.changed).toBe(true);
    expect(res.items.map((i) => ({ id: i.id, status: i.status, updatedAt: i.updatedAt }))).toEqual([
      { id: "chk_1", status: "review", updatedAt: 555 },
      { id: "chk_2", status: "review", updatedAt: 555 },
      { id: "chk_3", status: "done", updatedAt: 100 },
    ]);
  });

  test("submitWorkerHandoff automatically advances running checklist items to review, persists to DB, and broadcasts subagent.updated", async () => {
    env = await createTestDaemon();
    const repoDir = await createTestGitRepo(env.tempRoot, "handoff-checklist-sync-repo");
    const project = await env.daemon.projectService.createProject({
      name: "Handoff Sync Repo",
      rootPath: repoDir,
    });

    const sa = await env.daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      code: "SYNC-HANDOFF",
      taskTitle: "Verify handoff checklist sync",
      checklist: ["实现后端收口", "补齐单测覆盖", "核对广播快照"],
      autoStart: false,
    });

    // Simulate worker marking all 3 items as running and then directly submitting handoff
    const beforeHandoff = env.daemon.lifecycleService.updateSubAgentChecklist({
      subAgentId: sa.id,
      actor: "sub_agent",
      updates: [
        { id: "chk_1", status: "running" },
        { id: "chk_2", status: "running" },
        { id: "chk_3", status: "running" },
      ],
    });
    expect(beforeHandoff.checklist.every((i) => i.status === "running")).toBe(true);
    const prevUpdatedAt = Math.min(...beforeHandoff.checklist.map((i) => i.updatedAt));

    writeFileSync(join(sa.worktreePath, "handoff-sync.txt"), "synced\n", "utf8");
    const broadcastEvents: Array<{ type: string; subAgentId?: string | null; payload: unknown }> = [];
    const unsubscribe = env.daemon.journal.subscribe((ev) => broadcastEvents.push(ev));

    try {
      const handoffRes = await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: sa.id,
        summaryMd: "Completed work without manually flipping checklist to review.",
        changedFiles: ["handoff-sync.txt"],
        verifyPassed: true,
      });
      expect(handoffRes.status).toBe("review");

      // 1. Verify persisted DB state
      const persisted = env.daemon.repos.subAgents.getById(sa.id)!;
      expect(persisted.status).toBe("review");
      expect(persisted.checklist).toHaveLength(3);
      expect(persisted.checklist!.map((i) => i.status)).toEqual(["review", "review", "review"]);
      expect(persisted.checklist!.every((i) => i.updatedAt >= prevUpdatedAt)).toBe(true);

      // 2. Verify broadcast subagent.updated event carries review checklist items
      const events = broadcastEvents.filter(
        (e) => e.type === "subagent.updated" && e.subAgentId === sa.id,
      );
      expect(events.length).toBeGreaterThanOrEqual(1);
      const lastPayload = events[events.length - 1]!.payload as {
        subAgent: { status: string; checklist?: Array<{ status: string }> };
      };
      expect(lastPayload.subAgent.status).toBe("review");
      expect(lastPayload.subAgent.checklist?.map((i) => i.status)).toEqual([
        "review",
        "review",
        "review",
      ]);
    } finally {
      unsubscribe();
    }
  });

  test("implicit turn completion to review automatically advances running checklist items to review", async () => {
    let targetWorktree = "";
    env = await createTestDaemon({
      fixtureHandler: async (req) => {
        if (targetWorktree) {
          writeFileSync(join(targetWorktree, "implicit-review.txt"), "changed without handoff\n", "utf8");
        }
        return {
          text: `Finished ${req.prompt.slice(0, 20)} without calling handoff.`,
          externalSid: "fixture-sid-implicit-review",
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      },
    });
    const repoDir = await createTestGitRepo(env.tempRoot, "implicit-review-sync-repo");
    const project = await env.daemon.projectService.createProject({
      name: "Implicit Review Sync Repo",
      rootPath: repoDir,
    });

    const sa = await env.daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      code: "FE-UI-CANVAS-P2P3",
      taskTitle: "Simulate turn completion without explicit handoff",
      checklist: ["任务一", "任务二", "任务三"],
      autoStart: false,
    });
    targetWorktree = sa.worktreePath;

    env.daemon.lifecycleService.updateSubAgentChecklist({
      subAgentId: sa.id,
      actor: "sub_agent",
      updates: [
        { id: "chk_1", status: "running" },
        { id: "chk_2", status: "running" },
        { id: "chk_3", status: "pending" },
      ],
    });

    const broadcastEvents: Array<{ type: string; subAgentId?: string | null; payload: unknown }> = [];
    const unsubscribe = env.daemon.journal.subscribe((ev) => broadcastEvents.push(ev));

    try {
      await env.daemon.commandBus.runSubAgentTurn({
        subAgentId: sa.id,
        prompt: "Do work and exit turn",
      });

      await waitFor(() => env!.daemon.repos.subAgents.getById(sa.id)?.status === "review", 5000);

      const persisted = env.daemon.repos.subAgents.getById(sa.id)!;
      expect(persisted.status).toBe("review");
      expect(persisted.checklist?.map((i) => i.status)).toEqual(["review", "review", "pending"]);

      const events = broadcastEvents.filter(
        (e) => e.type === "subagent.updated" && e.subAgentId === sa.id,
      );
      expect(events.length).toBeGreaterThanOrEqual(1);
      const lastPayload = events[events.length - 1]!.payload as {
        subAgent: { status: string; checklist?: Array<{ status: string }> };
      };
      expect(lastPayload.subAgent.status).toBe("review");
      expect(lastPayload.subAgent.checklist?.map((i) => i.status)).toEqual([
        "review",
        "review",
        "pending",
      ]);
    } finally {
      unsubscribe();
    }
  });

  test("ANNA accepting every checklist item settles a zero-diff worktree review Worker to waiting, but keeps unmerged diffs in review", async () => {
    env = await createTestDaemon();
    const repoDir = await createTestGitRepo(env.tempRoot, "accept-settle-repo");
    const project = await env.daemon.projectService.createProject({
      name: "Accept Settle Repo",
      rootPath: repoDir,
    });

    const spawnInReview = async (code: string, diff: { add: number; del: number }) => {
      const sa = await env!.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code,
        taskTitle: `Accept ${code}`,
        checklist: ["排查根因", "输出结论"],
        autoStart: false,
      });
      env!.daemon.repos.subAgents.update(sa.id, {
        status: "review",
        diffAdd: diff.add,
        diffDel: diff.del,
      });
      return sa;
    };

    // `+0 -0` pure investigation handoff in a worktree: nothing to merge once accepted.
    const investigation = await spawnInReview("BE-INVESTIGATE", { add: 0, del: 0 });
    const res = env.daemon.lifecycleService.updateSubAgentChecklist({
      subAgentId: investigation.id,
      actor: "anna",
      updates: [
        { id: "chk_1", status: "done" },
        { id: "chk_2", status: "done" },
      ],
    });
    expect(res.subAgent.status).toBe("waiting");
    expect(env.daemon.repos.subAgents.getById(investigation.id)!.status).toBe("waiting");

    // Unmerged worktree diff: stays `review` for the merge pipeline.
    const withDiff = await spawnInReview("BE-DIFF", { add: 12, del: 3 });
    const resDiff = env.daemon.lifecycleService.updateSubAgentChecklist({
      subAgentId: withDiff.id,
      actor: "anna",
      updates: [
        { id: "chk_1", status: "done" },
        { id: "chk_2", status: "done" },
      ],
    });
    expect(resDiff.subAgent.status).toBe("review");

    // Partial acceptance never settles.
    const partial = await spawnInReview("BE-PARTIAL", { add: 0, del: 0 });
    const resPartial = env.daemon.lifecycleService.updateSubAgentChecklist({
      subAgentId: partial.id,
      actor: "anna",
      updates: [{ id: "chk_1", status: "done" }],
    });
    expect(resPartial.subAgent.status).toBe("review");
  });
});
