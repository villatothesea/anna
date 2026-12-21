import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execGit } from "../src/worktree/git.ts";
import { seedDefaultRoleProfilesAndGroups } from "../src/db/schema.ts";
import { createTestDaemon, createTestGitRepo, type TestEnv } from "./helpers.ts";

const envs: TestEnv[] = [];

async function boot(): Promise<TestEnv> {
  const env = await createTestDaemon();
  seedDefaultRoleProfilesAndGroups(env.daemon.sqlite.db);
  envs.push(env);
  return env;
}

afterEach(async () => {
  while (envs.length) {
    await envs.pop()?.cleanup();
  }
});

describe("t115: Per-Role Idle Warm Slot Cap (= 1) Auto-Archive Hard Rule [C-159]", () => {
  test("1. Parallel same-role worktree Workers: sequential keep_warm merges keep newest waiting and auto-archive older clean slot", async () => {
    const env = await boot();
    const repoDir = await createTestGitRepo(env.tempRoot, "WarmCapWorktree", {
      "base.txt": "base\n",
    });
    const project = await env.daemon.projectService.createProject({
      name: "WarmCapWorktree",
      rootPath: repoDir,
    });

    // Spawn 2 parallel WORKER slots (true parallelism allowed!)
    const w1 = await env.daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: "WORKER",
      code: "WORKER-1",
      taskTitle: "Feature A",
      checklist: ["实现 A"],
      autoStart: false,
    });
    const w2 = await env.daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: "WORKER",
      code: "WORKER-2",
      taskTitle: "Feature B",
      checklist: ["实现 B"],
      autoStart: false,
    });

    expect(w1.roleId).toBe("role_worker");
    expect(w2.roleId).toBe("role_worker");

    writeFileSync(join(w1.worktreePath, "a.txt"), "feature A\n", "utf8");
    writeFileSync(join(w2.worktreePath, "b.txt"), "feature B\n", "utf8");
    env.daemon.repos.subAgents.update(w1.id, {
      status: "review",
      handoffSummaryMd: "Feature A handoff preserved",
    });
    env.daemon.repos.subAgents.update(w2.id, {
      status: "review",
      handoffSummaryMd: "Feature B handoff preserved",
    });

    // Merge Worker 1 -> kept warm as waiting (only 1 warm slot for WORKER)
    const m1 = await env.daemon.lifecycleService.triggerMerge(w1.id, { skipVerify: true });
    expect(m1.merged).toBe(true);
    expect(m1.keptWarm).toBe(true);
    const w1AfterM1 = env.daemon.repos.subAgents.getById(w1.id)!;
    expect(w1AfterM1.status).toBe("waiting");
    expect(w1AfterM1.archivedAt).toBeNull();

    // Merge Worker 2 -> Worker 2 stays waiting, Worker 1 auto-archived & clean worktree reclaimed!
    const m2 = await env.daemon.lifecycleService.triggerMerge(w2.id, { skipVerify: true });
    expect(m2.merged).toBe(true);
    expect(m2.keptWarm).toBe(true);

    const w1Final = env.daemon.repos.subAgents.getById(w1.id)!;
    const w2Final = env.daemon.repos.subAgents.getById(w2.id)!;
    expect(w2Final.status).toBe("waiting");
    expect(w2Final.archivedAt).toBeNull();
    expect(w1Final.status).toBe("ok");
    expect(w1Final.archivedAt).not.toBeNull();
    expect(w1Final.handoffSummaryMd).toBe("Feature A handoff preserved");
    expect(existsSync(w1.worktreePath)).toBe(false);

    // Active sidebar list for this project contains strictly 1 warm WORKER slot
    const activeWorkers = env.daemon.repos.subAgents.list({
      projectId: project.id,
      activeOnly: true,
    });
    expect(activeWorkers.map((w) => w.id)).toEqual([w2.id]);
  }, 30_000);

  test("2. Dirty worktree (uncommitted edits) or unmerged commits are NEVER auto-archived or deleted", async () => {
    const env = await boot();
    const repoDir = await createTestGitRepo(env.tempRoot, "WarmCapDirtyGuard", {
      "base.txt": "base\n",
    });
    const project = await env.daemon.projectService.createProject({
      name: "WarmCapDirtyGuard",
      rootPath: repoDir,
    });

    const w1 = await env.daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: "WORKER",
      code: "WORKER-DIRTY",
      taskTitle: "Merged then dirty",
      checklist: ["任务 1"],
      autoStart: false,
    });
    const w2 = await env.daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: "WORKER",
      code: "WORKER-CLEAN",
      taskTitle: "Second merge",
      checklist: ["任务 2"],
      autoStart: false,
    });

    writeFileSync(join(w1.worktreePath, "first.txt"), "first\n", "utf8");
    env.daemon.repos.subAgents.update(w1.id, { status: "review" });
    const m1 = await env.daemon.lifecycleService.triggerMerge(w1.id, { skipVerify: true });
    expect(m1.merged).toBe(true);

    // Leave an uncommitted dirty file in w1's worktree while w1 is in `waiting`
    const dirtyFilePath = join(w1.worktreePath, "uncommitted-wip.txt");
    writeFileSync(dirtyFilePath, "precious unsaved edits\n", "utf8");

    // Merge w2 -> triggers warm-slot pruning, which MUST skip w1 because its worktree is dirty!
    writeFileSync(join(w2.worktreePath, "second.txt"), "second\n", "utf8");
    env.daemon.repos.subAgents.update(w2.id, { status: "review" });
    const m2 = await env.daemon.lifecycleService.triggerMerge(w2.id, { skipVerify: true });
    expect(m2.merged).toBe(true);

    const w1After = env.daemon.repos.subAgents.getById(w1.id)!;
    const w2After = env.daemon.repos.subAgents.getById(w2.id)!;
    expect(w2After.status).toBe("waiting");
    expect(w1After.status).toBe("waiting");
    expect(w1After.archivedAt).toBeNull();
    expect(existsSync(dirtyFilePath)).toBe(true);
    expect(readFileSync(dirtyFilePath, "utf8")).toBe("precious unsaved edits\n");

    // Also verify unmerged local commits on a clean tree are skipped
    await execGit(w1.worktreePath, ["add", "uncommitted-wip.txt"]);
    await execGit(w1.worktreePath, ["commit", "-m", "local unmerged wip commit"]);
    const pruneRes = await env.daemon.lifecycleService.pruneExcessWarmSlots(
      project.id,
      w2.id,
      "role_worker",
    );
    expect(pruneRes.archivedIds).toEqual([]);
    expect(pruneRes.skippedDirtyIds).toContain(w1.id);
    expect(env.daemon.repos.subAgents.getById(w1.id)!.archivedAt).toBeNull();
  }, 30_000);

  test("3. Different roles (WORKER vs UI-DESIGNER) each retain 1 warm slot independently without cross-pruning", async () => {
    const env = await boot();
    const repoDir = await createTestGitRepo(env.tempRoot, "WarmCapCrossRole", {
      "base.txt": "base\n",
    });
    const project = await env.daemon.projectService.createProject({
      name: "WarmCapCrossRole",
      rootPath: repoDir,
    });

    const dev1 = await env.daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: "WORKER",
      code: "WORKER-1",
      taskTitle: "Backend work",
      autoStart: false,
    });
    const ui1 = await env.daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: "UI-DESIGNER",
      code: "UI-1",
      taskTitle: "UI polish 1",
      autoStart: false,
    });
    const ui2 = await env.daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: "UI-DESIGNER",
      code: "UI-2",
      taskTitle: "UI polish 2",
      autoStart: false,
    });

    writeFileSync(join(dev1.worktreePath, "dev.txt"), "dev\n", "utf8");
    writeFileSync(join(ui1.worktreePath, "ui1.txt"), "ui1\n", "utf8");
    writeFileSync(join(ui2.worktreePath, "ui2.txt"), "ui2\n", "utf8");
    env.daemon.repos.subAgents.update(dev1.id, { status: "review" });
    env.daemon.repos.subAgents.update(ui1.id, { status: "review" });
    env.daemon.repos.subAgents.update(ui2.id, { status: "review" });

    await env.daemon.lifecycleService.triggerMerge(dev1.id, { skipVerify: true });
    await env.daemon.lifecycleService.triggerMerge(ui1.id, { skipVerify: true });

    // Both WORKER-1 and UI-1 stay waiting (different roles!)
    expect(env.daemon.repos.subAgents.getById(dev1.id)!.status).toBe("waiting");
    expect(env.daemon.repos.subAgents.getById(ui1.id)!.status).toBe("waiting");

    // Merging UI-2 prunes UI-1 only, leaving WORKER-1 untouched!
    await env.daemon.lifecycleService.triggerMerge(ui2.id, { skipVerify: true });

    expect(env.daemon.repos.subAgents.getById(dev1.id)!.status).toBe("waiting");
    expect(env.daemon.repos.subAgents.getById(dev1.id)!.archivedAt).toBeNull();
    expect(env.daemon.repos.subAgents.getById(ui2.id)!.status).toBe("waiting");
    expect(env.daemon.repos.subAgents.getById(ui2.id)!.archivedAt).toBeNull();
    expect(env.daemon.repos.subAgents.getById(ui1.id)!.status).toBe("ok");
    expect(env.daemon.repos.subAgents.getById(ui1.id)!.archivedAt).not.toBeNull();
  }, 30_000);

  test("4. Direct read-only Workers accepted all-done via MCP bridge converge to 1 warm slot and spawn hint explains auto-convergence", async () => {
    const env = await boot();
    const repoDir = await createTestGitRepo(env.tempRoot, "WarmCapDirectMcp", {
      "base.txt": "base\n",
    });
    const project = await env.daemon.projectService.createProject({
      name: "WarmCapDirectMcp",
      rootPath: repoDir,
    });

    const a1 = await env.daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: "ARCH-AUDITOR",
      code: "AUDITOR-1",
      taskTitle: "Audit pass 1",
      checklist: ["审计报告 1"],
      autoStart: false,
    });
    const a2 = await env.daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: "ARCH-AUDITOR",
      code: "AUDITOR-2",
      taskTitle: "Audit pass 2",
      checklist: ["审计报告 2"],
      autoStart: false,
    });

    env.daemon.repos.subAgents.update(a1.id, {
      status: "review",
      handoffSummaryMd: "Audit 1 summary",
    });
    env.daemon.repos.subAgents.update(a2.id, {
      status: "review",
      handoffSummaryMd: "Audit 2 summary",
    });

    const bridge = await (
      env.daemon.commandBus as unknown as {
        loadMcpBridge: () => Promise<{
          updateSubAgentChecklist: (i: Record<string, unknown>) => Promise<Record<string, unknown>>;
          spawnSubAgent: (i: Record<string, unknown>) => Promise<Record<string, unknown>>;
        }>;
      }
    ).loadMcpBridge();

    // Accept a1 -> waiting (1 warm slot)
    const a1ChkId = env.daemon.repos.subAgents.getById(a1.id)!.checklist![0]!.id;
    const res1 = await bridge.updateSubAgentChecklist({
      subAgentId: a1.id,
      actor: "anna",
      updates: [{ id: a1ChkId, status: "done" }],
    });
    expect(res1.prunedWarmSlotIds).toBeUndefined();
    expect(env.daemon.repos.subAgents.getById(a1.id)!.status).toBe("waiting");

    // Accept a2 -> a2 becomes waiting, a1 auto-archived!
    const a2ChkId = env.daemon.repos.subAgents.getById(a2.id)!.checklist![0]!.id;
    const res2 = await bridge.updateSubAgentChecklist({
      subAgentId: a2.id,
      actor: "anna",
      updates: [{ id: a2ChkId, status: "done" }],
    });
    expect(res2.prunedWarmSlotIds).toEqual([a1.id]);
    expect(env.daemon.repos.subAgents.getById(a2.id)!.status).toBe("waiting");
    expect(env.daemon.repos.subAgents.getById(a1.id)!.status).toBe("archived");
    expect(env.daemon.repos.subAgents.getById(a1.id)!.archivedAt).not.toBeNull();
    expect(env.daemon.repos.subAgents.getById(a1.id)!.handoffSummaryMd).toBe("Audit 1 summary");

    // Spawning another worker reports the warm-slot cap auto-convergence hint
    const spawned = await bridge.spawnSubAgent({
      projectId: project.id,
      roleId: "ARCH-AUDITOR",
      taskTitle: "Audit pass 3",
      checklist: ["审计报告 3"],
    });
    expect(String(spawned.concurrencyHint ?? "")).toContain("空闲热槽位上限=1");
  }, 30_000);
});
