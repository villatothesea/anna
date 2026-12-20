import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AnnaSqlite } from "../src/db/sqlite.ts";
import { migrateToSchemaV10, SCHEMA_VERSION } from "../src/db/schema.ts";
import { createRepositories } from "../src/db/repos/index.ts";
import { PlanService } from "../src/orchestrator/plan-service.ts";
import { execGit } from "../src/worktree/git.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

describe("T47: Two-Tier Phase 1 — Headless Services, Project Merge Mutex, SQLite v10 & Auto-Wake Queue", () => {
  test("P1-1: Headless PlanService & LifecycleService.submitWorkerHandoff work without Captain LLM coupling", async () => {
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "Phase1HeadlessRepo", {
        "src/index.ts": "export const v = 1;\n",
      });
      const project = await env.daemon.projectService.createProject({
        name: "Phase1Headless",
        rootPath: repoDir,
      });

      // Standalone PlanService instantiated directly with zero CaptainService dependency
      const standalonePlan = new PlanService({
        sqlite: env.daemon.sqlite,
        repos: env.daemon.repos,
        journal: env.daemon.journal,
      });

      const planRes = standalonePlan.upsertPlan({
        projectId: project.id,
        title: "Phase 1 Headless DAG",
        goalPrompt: "Verify standalone PlanService",
        steps: [
          {
            stepCode: "STEP-A",
            title: "实现模块 A",
            specMd: "Implement module A",
            preferredCli: "claude",
            allowedPaths: ["src/a/**"],
            dependsOn: [],
          },
          {
            stepCode: "STEP-B",
            title: "依赖 A 的模块 B",
            specMd: "Implement module B after A",
            preferredCli: "claude",
            allowedPaths: ["src/b/**"],
            dependsOn: ["STEP-A"],
          },
        ],
      });

      expect(planRes.steps).toHaveLength(2);
      const stepA = planRes.steps.find((s) => s.stepCode === "STEP-A")!;
      const stepB = planRes.steps.find((s) => s.stepCode === "STEP-B")!;
      expect(stepB.status).toBe("queued");

      const workerA = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "BE-A",
        taskTitle: "实现模块 A",
        planStepId: stepA.id,
        checklist: ["完成模块 A"],
        autoStart: false,
      });
      const workerB = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "BE-B",
        taskTitle: "实现模块 B",
        planStepId: stepB.id,
        dependsOn: [workerA.id],
        autoStart: false,
      });
      expect(workerB.status).toBe("queued");

      // Submit handoff directly through headless LifecycleService.submitWorkerHandoff
      writeFileSync(join(workerA.worktreePath, "src", "a.ts"), "export const a = 1;\n", "utf8");
      const handoff = await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: workerA.id,
        summaryMd: "模块 A 已完成",
        changedFiles: ["src/a.ts"],
        verifyPassed: true,
      });

      expect(handoff.accepted).toBe(true);
      expect(handoff.status).toBe("review");
      expect(handoff.unlockedStepIds).toContain(stepB.id);

      const updatedA = env.daemon.repos.subAgents.getById(workerA.id)!;
      expect(updatedA.status).toBe("review");
      expect(updatedA.checklist?.[0]?.status).toBe("review");

      // Dependent plan step and dependent queued worker unlocked headlessly
      const updatedSteps = env.daemon.repos.plans.getStepsByPlan(planRes.plan.id);
      expect(updatedSteps.find((s) => s.id === stepA.id)?.status).toBe("review");
      expect(updatedSteps.find((s) => s.id === stepB.id)?.status).toBe("ready");
      expect(env.daemon.repos.subAgents.getById(workerB.id)?.status).toBe("running");
    } finally {
      await env.cleanup();
    }
  }, 25_000);

  test("P1-2a: Same-project 2 worktrees concurrent triggerMerge serialize cleanly via rebase + verify + ff-merge & mark checklists done", async () => {
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "ConcurrentMergeRepo", {
        "base.txt": "base\n",
        "verify.js": `setTimeout(() => { process.exit(0); }, 180);\n`,
      });
      const project = await env.daemon.projectService.createProject({
        name: "ConcurrentMergeProj",
        rootPath: repoDir,
        verifyCmd: "node verify.js",
      });

      const worker1 = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "BE-1",
        taskTitle: "Add feature alpha",
        checklist: ["编写 alpha 模块", "运行基础验证"],
        autoStart: false,
      });
      const worker2 = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "BE-2",
        taskTitle: "Add feature beta",
        checklist: ["编写 beta 模块"],
        autoStart: false,
      });

      // Both workers edit independent files based on the exact same initial main commit
      writeFileSync(join(worker1.worktreePath, "alpha.txt"), "alpha content\n", "utf8");
      writeFileSync(join(worker2.worktreePath, "beta.txt"), "beta content\n", "utf8");

      const initialHead = (await execGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();

      // Fire both merges concurrently on the SAME project!
      const [res1, res2] = await Promise.all([
        env.daemon.lifecycleService.triggerMerge(worker1.id),
        env.daemon.lifecycleService.triggerMerge(worker2.id),
      ]);

      expect(res1.merged).toBe(true);
      expect(res2.merged).toBe(true);
      expect(res1.mergedCommit).toBeTruthy();
      expect(res2.mergedCommit).toBeTruthy();
      expect(res1.mergedCommit).not.toBe(res2.mergedCommit);
      expect(env.daemon.mergePipeline.isProjectMergeLocked(project.id)).toBe(false);

      // Verify strict linear fast-forward history: initialHead -> commit1 -> commit2 (1 parent each!)
      const parents1 = (await execGit(repoDir, ["rev-list", "--parents", "-n", "1", res1.mergedCommit!]))
        .stdout.trim()
        .split(/\s+/);
      const parents2 = (await execGit(repoDir, ["rev-list", "--parents", "-n", "1", res2.mergedCommit!]))
        .stdout.trim()
        .split(/\s+/);
      expect(parents1).toEqual([res1.mergedCommit!, initialHead]);
      expect(parents2).toEqual([res2.mergedCommit!, res1.mergedCommit!]);

      // Both files are present on main HEAD
      expect(readFileSync(join(repoDir, "alpha.txt"), "utf8")).toBe("alpha content\n");
      expect(readFileSync(join(repoDir, "beta.txt"), "utf8")).toBe("beta content\n");

      // Under C-159 per-role warm-slot cap (= 1), both workers record mergedCommit and archive all
      // checklist items as `done`; the latest merged slot stays `waiting` while the older redundant
      // clean slot is automatically archived (`ok` with `archivedAt`).
      const after1 = env.daemon.repos.subAgents.getById(worker1.id)!;
      const after2 = env.daemon.repos.subAgents.getById(worker2.id)!;
      expect([after1.status, after2.status].sort()).toEqual(["ok", "waiting"]);
      expect(after1.mergedCommit).toBe(res1.mergedCommit!);
      expect(after1.checklist?.map((i) => i.status)).toEqual(["done", "done"]);
      expect(after1.checklist?.every((i) => i.archived === true)).toBe(true);
      expect(after2.mergedCommit).toBe(res2.mergedCommit!);
      expect(after2.checklist?.map((i) => i.status)).toEqual(["done"]);
      expect(after2.checklist?.every((i) => i.archived === true)).toBe(true);
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test("P1-2b: Distinct projects merge concurrently without blocking each other", async () => {
    const env = await createTestDaemon();
    try {
      const slowRepo = await createTestGitRepo(env.tempRoot, "SlowMergeProj", {
        "slow-verify.js": `setTimeout(() => { process.exit(0); }, 700);\n`,
      });
      const fastRepo = await createTestGitRepo(env.tempRoot, "FastMergeProj", {
        "fast-verify.js": `process.exit(0);\n`,
      });
      const slowProj = await env.daemon.projectService.createProject({
        name: "SlowProj",
        rootPath: slowRepo,
        verifyCmd: "node slow-verify.js",
      });
      const fastProj = await env.daemon.projectService.createProject({
        name: "FastProj",
        rootPath: fastRepo,
        verifyCmd: "node fast-verify.js",
      });

      const slowWorker = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: slowProj.id,
        code: "SLOW-1",
        taskTitle: "Slow verify task",
        autoStart: false,
      });
      const fastWorker = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: fastProj.id,
        code: "FAST-1",
        taskTitle: "Fast verify task",
        autoStart: false,
      });

      writeFileSync(join(slowWorker.worktreePath, "slow.txt"), "slow\n", "utf8");
      writeFileSync(join(fastWorker.worktreePath, "fast.txt"), "fast\n", "utf8");

      const finishOrder: string[] = [];
      const pSlow = env.daemon.lifecycleService.triggerMerge(slowWorker.id).then((r) => {
        finishOrder.push("slow");
        return r;
      });
      // Give slow merge a tiny head start so it holds SlowProj's mutex
      await new Promise((r) => setTimeout(r, 80));
      const pFast = env.daemon.lifecycleService.triggerMerge(fastWorker.id).then((r) => {
        finishOrder.push("fast");
        return r;
      });

      const [rSlow, rFast] = await Promise.all([pSlow, pFast]);
      expect(rSlow.merged).toBe(true);
      expect(rFast.merged).toBe(true);
      // Fast project must finish before Slow project finishes, proving per-project isolation
      expect(finishOrder[0]).toBe("fast");
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test("P1-2c: readonly & direct workers auto-promote from review to ok when all checklists are marked done (worktree stays review)", async () => {
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "ReadonlyCloseRepo", {
        "README.md": "# Test\n",
      });
      const project = await env.daemon.projectService.createProject({
        name: "ReadonlyCloseProj",
        rootPath: repoDir,
      });

      // 1. Direct audit worker (previously readonly)
      const readonlyWorker = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "ARCH-EVAL",
        isolationMode: "direct",
        taskTitle: "架构评估报告",
        checklist: ["完成现状盘点", "输出分阶段方案"],
        autoStart: false,
      });
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: readonlyWorker.id,
        summaryMd: "评估报告已输出",
        changedFiles: [],
        verifyPassed: true,
      });
      expect(env.daemon.repos.subAgents.getById(readonlyWorker.id)?.status).toBe("review");

      // Sub-agent trying to mark done is clamped to review -> stays review
      const clamped = env.daemon.lifecycleService.updateSubAgentChecklist({
        subAgentId: readonlyWorker.id,
        actor: "sub_agent",
        updates: [
          { id: "chk_1", status: "done" },
          { id: "chk_2", status: "done" },
        ],
      });
      expect(clamped.checklist.map((c) => c.status)).toEqual(["review", "review"]);
      expect(clamped.subAgent.status).toBe("review");

      // Partial done by ANNA -> still review
      const partial = env.daemon.lifecycleService.updateSubAgentChecklist({
        subAgentId: readonlyWorker.id,
        actor: "anna",
        updates: [{ id: "chk_1", status: "done" }],
      });
      expect(partial.subAgent.status).toBe("review");

      // Final item marked done by ANNA -> settles readonly worker to calm `waiting` standby (never auto-`ok`!)
      const completed = env.daemon.lifecycleService.updateSubAgentChecklist({
        subAgentId: readonlyWorker.id,
        actor: "anna",
        updates: [{ id: "chk_2", status: "done" }],
      });
      expect(completed.checklist.map((c) => c.status)).toEqual(["done", "done"]);
      expect(completed.subAgent.status).toBe("waiting");
      expect(env.daemon.repos.subAgents.getById(readonlyWorker.id)?.status).toBe("waiting");

      // 2. Direct worker
      const directWorker = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "DIRECT-1",
        isolationMode: "direct",
        taskTitle: "直写配置整理",
        checklist: ["更新配置"],
        autoStart: false,
      });
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: directWorker.id,
        summaryMd: "直写已完成",
        changedFiles: [],
        verifyPassed: true,
      });
      expect(env.daemon.repos.subAgents.getById(directWorker.id)?.status).toBe("review");

      const directDone = env.daemon.lifecycleService.updateSubAgentChecklist({
        subAgentId: directWorker.id,
        actor: "anna",
        updates: [{ id: "chk_1", status: "done" }],
      });
      expect(directDone.subAgent.status).toBe("waiting");

      // 3. Worktree worker MUST NOT bypass merge even if all checklists are marked done
      const wtWorker = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "WT-1",
        isolationMode: "worktree",
        taskTitle: "代码改动任务",
        checklist: ["写代码"],
        autoStart: false,
      });
      writeFileSync(join(wtWorker.worktreePath, "wt.txt"), "wt\n", "utf8");
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: wtWorker.id,
        summaryMd: "待合入",
        changedFiles: ["wt.txt"],
        verifyPassed: true,
      });
      const wtMarkedDone = env.daemon.lifecycleService.updateSubAgentChecklist({
        subAgentId: wtWorker.id,
        actor: "anna",
        updates: [{ id: "chk_1", status: "done" }],
      });
      expect(wtMarkedDone.subAgent.status).toBe("review");
    } finally {
      await env.cleanup();
    }
  }, 25_000);

  test("P1-3: SQLite v10 additive-only idempotent migration creates anna.sqlite.bak-v9, migrates queues/recovery/projects, and defaults new ops/daily to workspaces/projects/<slug>", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "anna-t47-v10-"));
    try {
      const dbPath = join(tempDir, "data", "anna.sqlite");
      const backupPath = `${dbPath}.bak-v9`;

      // 1. Seed a pre-v10 database (simulate v9 production state)
      const seedSqlite = new AnnaSqlite(dbPath);
      const now = Date.now();
      seedSqlite.db
        .query("UPDATE system_state SET schema_version = 9 WHERE id = 'singleton'")
        .run();
      seedSqlite.db
        .query(
          `INSERT INTO projects (
             id, name, slug, root_path, default_branch, integration_branch, bot_kind,
             color, orchestrator_cli, orchestrator_external_sid, orchestrator_external_sid_cli,
             orchestrator_status, status, created_at, updated_at
           ) VALUES (?, ?, ?, ?, 'main', 'main', 'dev', '#38bdf8', 'claude', 'legacy-cap-sid-1', 'claude', 'running', 'active', ?, ?)`,
        )
        .run("proj_legacy_1", "LegacyProj", "legacy-proj", join(tempDir, "legacy-repo"), now, now);

      // Seed residual project-channel recovery tasks (active, waiting_network, completed) + anna active
      seedSqlite.db
        .query(
          `INSERT INTO recovery_tasks (
             conversation_key, channel, project_id, original_prompt, reason, status, created_at, updated_at
           ) VALUES
             ('project:proj_legacy_1', 'project', 'proj_legacy_1', 'old cap task', 'running', 'active', ?, ?),
             ('project:proj_legacy_done', 'project', 'proj_legacy_1', 'done cap task', 'running', 'completed', ?, ?),
             ('anna:global', 'anna', NULL, 'keep anna task', 'running', 'active', ?, ?)`,
        )
        .run(now, now, now, now, now, now);

      // Seed residual project-channel chat_queue rows + anna row
      seedSqlite.db
        .query(
          `INSERT INTO chat_queue (
             id, conversation_key, channel, project_id, sub_agent_id, text, mode, routed_from, ord, created_at
           ) VALUES
             ('cq_proj_1', 'project:proj_legacy_1', 'project', 'proj_legacy_1', NULL, '请继续合入', 'queue', NULL, 1, ?),
             ('cq_anna_1', 'anna:global', 'anna', NULL, NULL, '你好 ANNA', 'queue', NULL, 2, ?)`,
        )
        .run(now, now);

      // Seed historical channel='project' message (must remain untouched!)
      seedSqlite.db
        .query(
          `INSERT INTO messages (
             id, seq_id, channel, project_id, sender_kind, sender_name, content_md, created_at
           ) VALUES ('msg_hist_1', 1, 'project', 'proj_legacy_1', 'captain', 'LegacyProj', 'legacy history', ?)`,
        )
        .run(now);
      seedSqlite.close();
      expect(existsSync(backupPath)).toBe(false);

      // 2. Open with AnnaSqlite -> must create anna.sqlite.bak-v9 BEFORE migrating to v10!
      const upgraded = new AnnaSqlite(dbPath);
      expect(upgraded.v9BackupPath).toBe(backupPath);
      expect(existsSync(backupPath)).toBe(true);

      // Inspect the backup snapshot: it MUST preserve the exact pre-v10 state!
      const bakDb = new Database(backupPath, { readonly: true });
      const bakVer = bakDb
        .query("SELECT schema_version FROM system_state WHERE id = 'singleton'")
        .get() as { schema_version: number };
      expect(bakVer.schema_version).toBe(9);
      const bakProj = bakDb
        .query("SELECT orchestrator_external_sid, orchestrator_status FROM projects WHERE id = 'proj_legacy_1'")
        .get() as { orchestrator_external_sid: string | null; orchestrator_status: string };
      expect(bakProj.orchestrator_external_sid).toBe("legacy-cap-sid-1");
      expect(bakProj.orchestrator_status).toBe("running");
      const bakRec = bakDb
        .query("SELECT status FROM recovery_tasks WHERE conversation_key = 'project:proj_legacy_1'")
        .get() as { status: string };
      expect(bakRec.status).toBe("active");
      const bakQueue = bakDb
        .query("SELECT channel, conversation_key FROM chat_queue WHERE id = 'cq_proj_1'")
        .get() as { channel: string; conversation_key: string };
      expect(bakQueue.channel).toBe("project");
      expect(bakQueue.conversation_key).toBe("project:proj_legacy_1");
      bakDb.close();

      // Inspect upgraded v10 DB
      const liveVer = upgraded.db
        .query("SELECT schema_version FROM system_state WHERE id = 'singleton'")
        .get() as { schema_version: number };
      expect(liveVer.schema_version).toBe(SCHEMA_VERSION);
      expect(SCHEMA_VERSION).toBe(10);

      // Additive-only: orchestrator_* columns still exist and were reset cleanly
      const projRow = upgraded.db
        .query(
          "SELECT orchestrator_external_sid, orchestrator_external_sid_cli, orchestrator_status FROM projects WHERE id = 'proj_legacy_1'",
        )
        .get() as {
        orchestrator_external_sid: string | null;
        orchestrator_external_sid_cli: string | null;
        orchestrator_status: string;
      };
      expect(projRow).toEqual({
        orchestrator_external_sid: null,
        orchestrator_external_sid_cli: null,
        orchestrator_status: "idle",
      });

      // Recovery tasks: unfinished project row cancelled, completed project & active anna untouched
      const recProj = upgraded.db
        .query("SELECT status, error_reason FROM recovery_tasks WHERE conversation_key = 'project:proj_legacy_1'")
        .get() as { status: string; error_reason: string | null };
      expect(recProj.status).toBe("cancelled");
      expect(recProj.error_reason).toContain("v10");

      const recDone = upgraded.db
        .query("SELECT status FROM recovery_tasks WHERE conversation_key = 'project:proj_legacy_done'")
        .get() as { status: string };
      expect(recDone.status).toBe("completed");

      const recAnna = upgraded.db
        .query("SELECT status FROM recovery_tasks WHERE conversation_key = 'anna:global'")
        .get() as { status: string };
      expect(recAnna.status).toBe("active");

      // Chat queue: residual project row migrated to anna:global with project prefix
      const qMigrated = upgraded.db
        .query("SELECT channel, conversation_key, project_id, text FROM chat_queue WHERE id = 'cq_proj_1'")
        .get() as { channel: string; conversation_key: string; project_id: string | null; text: string };
      expect(qMigrated).toEqual({
        channel: "anna",
        conversation_key: "anna:global",
        project_id: "proj_legacy_1",
        text: "[项目: LegacyProj]\n请继续合入",
      });

      // Historical project message preserved & CHECK constraint not narrowed (.prev rollback safe!)
      const histMsg = upgraded.db
        .query("SELECT channel, content_md FROM messages WHERE id = 'msg_hist_1'")
        .get() as { channel: string; content_md: string };
      expect(histMsg).toEqual({ channel: "project", content_md: "legacy history" });
      expect(() =>
        upgraded.db
          .query(
            `INSERT INTO messages (id, seq_id, channel, project_id, sender_kind, sender_name, content_md, created_at)
             VALUES ('msg_prev_compat', 2, 'project', 'proj_legacy_1', 'captain', 'LegacyProj', 'rollback compat', ?)`,
          )
          .run(now),
      ).not.toThrow();

      // 3. Re-running migration directly & reopening DB is 100% idempotent
      const secondPass = migrateToSchemaV10(upgraded.db, now + 1000);
      expect(secondPass).toEqual({
        cancelledRecoveryTasks: 0,
        migratedChatQueueItems: 0,
        resetProjects: 0,
      });
      upgraded.close();

      const reopened = new AnnaSqlite(dbPath);
      const qAfterReopen = reopened.db
        .query("SELECT text FROM chat_queue WHERE id = 'cq_proj_1'")
        .get() as { text: string };
      expect(qAfterReopen.text).toBe("[项目: LegacyProj]\n请继续合入");
      reopened.close();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }

    // 4. New pathless ops/daily projects default to ~/.anna/workspaces/projects/<slug> while legacy captains dir stays untouched
    const env = await createTestDaemon();
    try {
      const legacyCaptainFile = join(env.daemon.paths.captainsSandboxDir, "legacy-keep.txt");
      mkdirSync(env.daemon.paths.captainsSandboxDir, { recursive: true });
      writeFileSync(legacyCaptainFile, "do not delete\n", "utf8");

      const opsProj = await env.daemon.projectService.createProject({
        name: "Daily Ops",
        botKind: "ops",
      });
      expect(opsProj.rootPath).toBe(join(env.daemon.paths.projectsSandboxDir, opsProj.slug));
      expect(existsSync(opsProj.rootPath)).toBe(true);
      expect(existsSync(legacyCaptainFile)).toBe(true);
    } finally {
      await env.cleanup();
    }
  }, 25_000);

  test("P1-4: ChatQueueRepo coalesces 5 consecutive enqueueOrMergeAutoWake calls into 1 row, prioritizes human messages in popNext, and never interrupts a busy ANNA turn", async () => {
    // 1. Unit-level atomic coalescing & popNext priority tests
    const sqlite = new AnnaSqlite(":memory:");
    const repos = createRepositories(sqlite);
    try {
      const r1 = repos.chatQueue.enqueueOrMergeAutoWake("anna:global", { text: "Event #1: BE-1 review" });
      const r2 = repos.chatQueue.enqueueOrMergeAutoWake("anna:global", { text: "Event #2: FE-1 review" });
      const r3 = repos.chatQueue.enqueueOrMergeAutoWake("anna:global", { text: "Event #3: QA-1 failed" });
      const r4 = repos.chatQueue.enqueueOrMergeAutoWake("anna:global", { text: "Event #4: ARCH-1 review" });
      const r5 = repos.chatQueue.enqueueOrMergeAutoWake("anna:global", { text: "Event #5: OPS-1 stalled" });

      expect(r1.merged).toBe(false);
      expect(r2.merged).toBe(true);
      expect(r3.merged).toBe(true);
      expect(r4.merged).toBe(true);
      expect(r5.merged).toBe(true);
      expect(new Set([r1.item.id, r2.item.id, r3.item.id, r4.item.id, r5.item.id]).size).toBe(1);

      expect(repos.chatQueue.count("anna:global")).toBe(1);
      const onlyWake = repos.chatQueue.list("anna:global")[0]!;
      expect(onlyWake.mode).toBe("queue");
      expect(onlyWake.routedFrom).toBe("subagent_autowake");
      for (const marker of ["Event #1", "Event #2", "Event #3", "Event #4", "Event #5"]) {
        expect(onlyWake.text).toContain(marker);
      }

      // Enqueue human queued messages & a steer message AFTER the auto-wake
      const human1 = repos.chatQueue.enqueue({
        conversationKey: "anna:global",
        channel: "anna",
        projectId: null,
        subAgentId: null,
        text: "人类普通排队消息 1",
        mode: "queue",
        routedFrom: null,
      });
      const human2 = repos.chatQueue.enqueue({
        conversationKey: "anna:global",
        channel: "anna",
        projectId: null,
        subAgentId: null,
        text: "人类普通排队消息 2",
        mode: "queue",
        routedFrom: "anna_briefing_followup",
      });
      const steer1 = repos.chatQueue.enqueue({
        conversationKey: "anna:global",
        channel: "anna",
        projectId: null,
        subAgentId: null,
        text: "人类紧急插话",
        mode: "steer",
        routedFrom: null,
      });

      // Strict popNext priority: steer -> human queued FIFO -> coalesced subagent_autowake
      const pop1 = repos.chatQueue.popNext("anna:global");
      const pop2 = repos.chatQueue.popNext("anna:global");
      const pop3 = repos.chatQueue.popNext("anna:global");
      const pop4 = repos.chatQueue.popNext("anna:global");
      const pop5 = repos.chatQueue.popNext("anna:global");

      expect(pop1?.id).toBe(steer1.id);
      expect(pop2?.id).toBe(human1.id);
      expect(pop3?.id).toBe(human2.id);
      expect(pop4?.id).toBe(onlyWake.id);
      expect(pop4?.text).toContain("Event #1");
      expect(pop4?.text).toContain("Event #5");
      expect(pop5).toBeNull();
    } finally {
      sqlite.close();
    }

    // 2. End-to-end busy ANNA session: multiple auto-wakes coalesce without aborting busy turn,
    //    and a queued human message drains BEFORE the coalesced auto-wake!
    const prompts: string[] = [];
    let releaseSlow: (() => void) | null = null;
    let slowAborted = false;

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        prompts.push(req.prompt);
        if (req.prompt.includes("[anna-slow]")) {
          const outcome = await new Promise<"done" | "aborted">((resolve) => {
            releaseSlow = () => resolve("done");
            req.signal?.addEventListener("abort", () => {
              slowAborted = true;
              resolve("aborted");
            });
          });
          return {
            text: outcome === "aborted" ? "aborted" : "slow finished cleanly",
            externalSid: "anna-sid-1",
            costUsd: 0,
            exitCode: 0,
            aborted: outcome === "aborted",
          };
        }
        return {
          text: `ack: ${req.prompt.slice(0, 60)}`,
          externalSid: "anna-sid-1",
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      },
    });
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      await client.call("chat.send", { channel: "anna", text: "正在回复用户 [anna-slow]" });
      await waitUntil(() => releaseSlow !== null);

      // Push 3 consecutive auto-wakes while ANNA is busy -> must coalesce into 1 queue row & NOT abort!
      await env.daemon.commandBus.sendChat({
        channel: "anna",
        text: "[ANNA SubAgent Auto-Wake] worker-1 done",
        deliveryMode: "queue",
        routedFrom: "subagent_autowake",
      });
      await env.daemon.commandBus.sendChat({
        channel: "anna",
        text: "[ANNA SubAgent Auto-Wake] worker-2 done",
        deliveryMode: "queue",
        routedFrom: "subagent_autowake",
      });
      await env.daemon.commandBus.sendChat({
        channel: "anna",
        text: "[ANNA SubAgent Auto-Wake] worker-3 done",
        deliveryMode: "queue",
        routedFrom: "subagent_autowake",
      });

      expect(slowAborted).toBe(false);
      expect(env.daemon.repos.chatQueue.count("anna:global")).toBe(1);

      // Now user sends a normal queued message while ANNA is still busy
      await client.call("chat.send", { channel: "anna", text: "用户优先问题", deliveryMode: "queue" });
      expect(env.daemon.repos.chatQueue.count("anna:global")).toBe(2);
      expect(slowAborted).toBe(false);

      // Release slow turn -> human queued message drains FIRST, then coalesced auto-wake drains SECOND!
      releaseSlow!();
      await waitUntil(() => prompts.length === 3, 8_000);
      expect(slowAborted).toBe(false);
      expect(prompts[1]).toContain("用户优先问题");
      expect(prompts[2]).toContain("worker-1 done");
      expect(prompts[2]).toContain("worker-2 done");
      expect(prompts[2]).toContain("worker-3 done");

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 25_000);
});
