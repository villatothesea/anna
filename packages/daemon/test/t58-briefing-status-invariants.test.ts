import { describe, expect, test } from "bun:test";
import {
  BRIEFING_STATUS_BUCKETS,
  collectForkHandedOffParentIds,
  computeBriefingChecklistSummary,
  filterBriefingEntriesByBucket,
  filterUnarchivedChecklistItems,
  getSummaryCountForBucket,
  isBriefingEntryNeedsAttention,
  isChecklistItemArchived,
  isForkHandoffSettled,
  IsolationModeSchema,
  LegacyCompatibleIsolationModeSchema,
  normalizeIsolationMode,
  resolveEffectiveChecklistLane,
  resolveWorkerDisplayStatus,
  type BriefingEntryAttentionSubject,
  type TaskChecklistItem,
} from "@anna/shared";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventJournal } from "../src/db/event-journal.ts";
import { createRepositories } from "../src/db/repos/index.ts";
import { AnnaSqlite } from "../src/db/sqlite.ts";
import type { PtyHub } from "../src/harness/pty-hub.ts";
import { LifecycleService } from "../src/orchestrator/lifecycle-service.ts";
import {
  advanceChecklistOnHandoff,
  advanceChecklistOnMerge,
  applyChecklistMutation,
  MAX_CHECKLIST_ITEMS,
  settleChecklistOnForkHandoff,
  settleRunningChecklistOnWorkerExit,
} from "../src/orchestrator/task-checklist.ts";
import { ProcessTreeRegistry } from "../src/harness/win32-job.ts";
import type { AnnaPaths } from "../src/config/paths.ts";
import { DiffService } from "../src/worktree/diff-service.ts";
import { execGit } from "../src/worktree/git.ts";
import { MergePipeline } from "../src/worktree/merge-pipeline.ts";

describe("T58: Briefing Status Single Source of Truth & Checklist Lifecycle Invariants", () => {
  test("shared briefing-state: strict 1:1 invariant between capsule summary counts and bucket filters", () => {
    const entries: BriefingEntryAttentionSubject[] = [
      { lane: "pending", workerStatus: "waiting" },
      { lane: "pending", workerStatus: "queued" },
      { lane: "running", workerStatus: "running" },
      { lane: "review", workerStatus: "review" },
      { lane: "pending", workerStatus: "failed" },
      { lane: "review", workerStatus: "review", verifyPassed: false },
      { lane: "pending", rawStatus: "blocked", workerStatus: "waiting" },
      { lane: "done", workerStatus: "waiting" },
      { lane: "done", workerStatus: "failed" }, // done never counts as needs_attention
    ];

    const summary = computeBriefingChecklistSummary(entries);
    expect(summary.total).toBe(entries.length);
    expect(summary.pending + summary.running + summary.review + summary.done).toBe(summary.total);

    for (const bucket of BRIEFING_STATUS_BUCKETS) {
      const filtered = filterBriefingEntriesByBucket(entries, bucket);
      expect(getSummaryCountForBucket(summary, bucket)).toBe(filtered.length);
    }

    expect(summary.pending).toBe(4);
    expect(summary.running).toBe(1);
    expect(summary.review).toBe(2);
    expect(summary.needsAttention).toBe(3); // failed + verifyPassed:false + rawStatus:blocked
    expect(summary.done).toBe(2);

    // Direct-mode workers do NOT count as needsAttention merely because verifyPassed === false
    expect(
      isBriefingEntryNeedsAttention({
        lane: "review",
        workerStatus: "review",
        isolationMode: "direct",
        verifyPassed: false,
      }),
    ).toBe(false);
    expect(
      isBriefingEntryNeedsAttention({
        lane: "review",
        workerStatus: "failed",
        isolationMode: "direct",
        verifyPassed: false,
      }),
    ).toBe(true);

    // IsolationMode protocol & legacy 'readonly' compatibility
    expect(IsolationModeSchema.options).toEqual(["worktree", "direct"]);
    expect(IsolationModeSchema.safeParse("readonly").success).toBe(false);
    expect(LegacyCompatibleIsolationModeSchema.parse("readonly")).toBe("direct");
    expect(normalizeIsolationMode("readonly")).toBe("direct");
    expect(normalizeIsolationMode("direct")).toBe("direct");
    expect(normalizeIsolationMode("worktree")).toBe("worktree");
    expect(normalizeIsolationMode(null)).toBe("worktree");
  });

  test("shared resolveEffectiveChecklistLane: eliminates zombie running items when parent Worker is not running", () => {
    expect(resolveEffectiveChecklistLane("running", "running")).toBe("running");
    expect(resolveEffectiveChecklistLane("running", "waiting")).toBe("pending");
    expect(resolveEffectiveChecklistLane("running", "failed")).toBe("pending");
    expect(resolveEffectiveChecklistLane("running", "queued")).toBe("pending");
    expect(resolveEffectiveChecklistLane("running", "aborted")).toBe("pending");
    expect(resolveEffectiveChecklistLane("running", "review")).toBe("review");
    expect(resolveEffectiveChecklistLane("running", "ok")).toBe("done");
    expect(resolveEffectiveChecklistLane("running", "waiting", { merged: true })).toBe("done");
    expect(resolveEffectiveChecklistLane("review", "waiting")).toBe("review");
    expect(resolveEffectiveChecklistLane("done", "waiting")).toBe("done");

    // Calm waiting never triggers needs_attention
    expect(isBriefingEntryNeedsAttention({ lane: "pending", workerStatus: "waiting" })).toBe(false);
    expect(isBriefingEntryNeedsAttention({ lane: "pending", workerStatus: "failed" })).toBe(true);
  });

  test("task-checklist lifecycle: handoff -> exit zombie convergence -> merge auto-archive -> warm reuse", () => {
    const t0 = 1_700_000_000_000;
    const round1: TaskChecklistItem[] = [
      { id: "chk_1", title: "完成 API 重构", status: "running", updatedAt: t0 },
      { id: "chk_2", title: "补齐单测", status: "pending", updatedAt: t0 },
    ];

    // 1. Worker exits to waiting without updating checklist -> zombie running converges to pending
    const settledWait = settleRunningChecklistOnWorkerExit(round1, "waiting", t0 + 100);
    expect(settledWait.changed).toBe(true);
    expect(settledWait.items.map((i) => i.status)).toEqual(["pending", "pending"]);

    // 2. Worker resumes, marks chk_1 running, then submits handoff -> advances to review
    const handoff = advanceChecklistOnHandoff(round1, t0 + 200);
    expect(handoff.changed).toBe(true);
    expect(handoff.items.map((i) => i.status)).toEqual(["review", "review"]);

    // 3. Merge into main -> all unarchived items become done + archived:true
    const merged = advanceChecklistOnMerge(handoff.items, t0 + 300);
    expect(merged.changed).toBe(true);
    expect(merged.items.every((i) => i.status === "done" && isChecklistItemArchived(i))).toBe(true);
    expect(filterUnarchivedChecklistItems(merged.items)).toHaveLength(0);

    // 4. Warm Worker reuse: adding a full new round of items ignores archived items for MAX_CHECKLIST_ITEMS cap
    const addInputs = Array.from({ length: MAX_CHECKLIST_ITEMS }, (_, idx) => ({
      title: `新一轮目标 ${idx + 1}`,
      status: "pending" as const,
    }));
    const round2 = applyChecklistMutation(merged.items, {
      actor: "anna",
      add: addInputs,
      now: t0 + 400,
    });
    const activeRound2 = filterUnarchivedChecklistItems(round2);
    expect(activeRound2).toHaveLength(MAX_CHECKLIST_ITEMS);
    // Archived items from round 1 remain archived and untouched
    expect(round2.filter(isChecklistItemArchived)).toHaveLength(2);
  });

  test("LifecycleService.backfillArchivedMergedChecklists & manual archive preserve warm Workers", () => {
    const root = mkdtempSync(join(tmpdir(), "anna-t58-backfill-"));
    try {
      const sqlite = new AnnaSqlite(join(root, "anna.sqlite"));
      const repos = createRepositories(sqlite);
      const journal = new EventJournal(sqlite);
      const processRegistry = new ProcessTreeRegistry();
      const diffService = new DiffService(repos, journal);
      const mockPtyHub = { closeSession: () => {} } as unknown as PtyHub;
      const mockPaths = { homeDir: root, logsDir: root } as unknown as AnnaPaths;
      const lifecycle = new LifecycleService({
        sqlite,
        repos,
        journal,
        paths: mockPaths,
        diffService,
        ptyHub: mockPtyHub,
        processRegistry,
        runSubAgentTurn: async () => "turn-1",
        abortSubAgentTurn: async () => false,
      });

      const project = repos.projects.create({
        name: "T58 Project",
        slug: "t58-project",
        rootPath: root,
        defaultBranch: "main",
        integrationBranch: "main",
        color: "#5E81AC",
        logoPath: null,
        orchestratorCli: "claude",
      });

      // Historical merged warm Worker with 2 unarchived done items + 1 pending item for next round
      const mergedWarm = repos.subAgents.create({
        id: "sa-merged-warm",
        projectId: project.id,
        code: "FE-WORKER",
        taskTitle: "历史已合入热复用 Worker",
        taskSpecMd: "spec",
        worktreePath: root,
        branch: "wt/fe",
        baseCommit: "aaa111",
        portOffset: 100,
        cliDriver: "claude",
        rawLogPath: join(root, "fe.log"),
        checklist: [
          { id: "c1", title: "历史已合入项 1", status: "done", updatedAt: 10 },
          { id: "c2", title: "历史已合入项 2", status: "done", updatedAt: 20 },
          { id: "c3", title: "新一轮待执行项", status: "pending", updatedAt: 30 },
        ],
      });
      repos.subAgents.update(mergedWarm.id, {
        status: "waiting",
        mergedCommit: "bbb222",
      });

      // Non-running Worker with a zombie running checklist item
      const zombieWorker = repos.subAgents.create({
        id: "sa-zombie",
        projectId: project.id,
        code: "BE-WORKER",
        taskTitle: "僵尸运行态修复",
        taskSpecMd: "spec",
        worktreePath: root,
        branch: "wt/be",
        baseCommit: "aaa111",
        portOffset: 200,
        cliDriver: "claude",
        rawLogPath: join(root, "be.log"),
        checklist: [
          { id: "z1", title: "遗留僵尸运行项", status: "running", updatedAt: 10 },
          { id: "z2", title: "待审核项", status: "review", updatedAt: 20 },
        ],
      });
      repos.subAgents.update(zombieWorker.id, { status: "waiting" });

      // Direct-mode Worker with unarchived done item (not merged)
      const directWorker = repos.subAgents.create({
        id: "sa-direct",
        projectId: project.id,
        code: "DIRECT-WORKER",
        taskTitle: "直连模式验收",
        taskSpecMd: "spec",
        worktreePath: root,
        branch: "main",
        baseCommit: "aaa111",
        portOffset: 300,
        isolationMode: "direct",
        cliDriver: "claude",
        rawLogPath: join(root, "direct.log"),
        checklist: [
          { id: "d1", title: "已验收项", status: "done", updatedAt: 10 },
          { id: "d2", title: "后续项", status: "pending", updatedAt: 20 },
        ],
      });
      repos.subAgents.update(directWorker.id, { status: "waiting" });

      // Legacy terminal `ok` Worker without archivedAt (historical DB record)
      const legacyOkWorker = repos.subAgents.create({
        id: "sa-legacy-ok",
        projectId: project.id,
        code: "LEGACY-OK",
        taskTitle: "历史旧终态任务",
        taskSpecMd: "spec",
        worktreePath: root,
        branch: "wt/legacy-ok",
        baseCommit: "aaa111",
        portOffset: 400,
        cliDriver: "claude",
        rawLogPath: join(root, "legacy-ok.log"),
        checklist: [
          { id: "l1", title: "历史已完成项", status: "done", updatedAt: 5 },
        ],
      });
      repos.subAgents.update(legacyOkWorker.id, { status: "ok", merged: true });

      // Run startup backfill
      const backfill = lifecycle.backfillArchivedMergedChecklists(1000);
      expect(backfill.updatedWorkers).toBe(3);
      expect(backfill.archivedItems).toBe(3);
      expect(backfill.settledZombieItems).toBe(1);
      expect(backfill.archivedLegacyOkWorkers).toBe(1);

      // Verify legacyOkWorker: smoothly archived (archivedAt stamped) & done checklist archived
      const afterLegacyOk = repos.subAgents.getById(legacyOkWorker.id)!;
      expect(afterLegacyOk.status).toBe("ok");
      expect(afterLegacyOk.archivedAt).toBe(1000);
      expect(filterUnarchivedChecklistItems(afterLegacyOk.checklist)).toHaveLength(0);

      // Verify mergedWarm: done items archived, pending item preserved, Worker stays warm waiting!
      const afterMergedWarm = repos.subAgents.getById(mergedWarm.id)!;
      expect(afterMergedWarm.status).toBe("waiting");
      expect(afterMergedWarm.archivedAt).toBeNull();
      expect(filterUnarchivedChecklistItems(afterMergedWarm.checklist).map((c) => c.id)).toEqual(["c3"]);

      // Verify zombieWorker: running item settled to pending, review item preserved!
      const afterZombie = repos.subAgents.getById(zombieWorker.id)!;
      expect(afterZombie.checklist?.find((c) => c.id === "z1")?.status).toBe("pending");
      expect(afterZombie.checklist?.find((c) => c.id === "z2")?.status).toBe("review");

      // Manual "归档已完成" on warm directWorker archives done checklist item WITHOUT hiding Worker
      lifecycle.archiveCompletedSubAgents({ subAgentIds: [directWorker.id] });
      const afterDirect = repos.subAgents.getById(directWorker.id)!;
      expect(afterDirect.status).toBe("waiting");
      expect(afterDirect.archivedAt).toBeNull();
      expect(filterUnarchivedChecklistItems(afterDirect.checklist).map((c) => c.id)).toEqual(["d2"]);
      expect(afterDirect.checklist?.find((c) => c.id === "d1")?.archived).toBe(true);

      sqlite.close();
    } finally {
      try {
        rmSync(root, { recursive: true, force: true });
      } catch {
        // Windows SQLite WAL handle may release asynchronously
      }
    }
  });

  test("MergePipeline keepWarm merge auto-archives checklist items while keeping Worker in waiting standby", async () => {
    const root = mkdtempSync(join(tmpdir(), "anna-t58-merge-"));
    const repoDir = join(root, "repo");
    const wtDir = join(root, "wt-worker");
    try {
      const sqlite = new AnnaSqlite(join(root, "anna.sqlite"));
      const repos = createRepositories(sqlite);
      const journal = new EventJournal(sqlite);
      const processRegistry = new ProcessTreeRegistry();
      const diffService = new DiffService(repos, journal);
      const ptyHub = { closeSession: () => {} } as unknown as PtyHub;

      // Initialize git repo + worktree
      await execGit(root, ["init", "-b", "main", repoDir]);
      await execGit(repoDir, ["config", "user.email", "test@anna.local"]);
      await execGit(repoDir, ["config", "user.name", "Test"]);
      writeFileSync(join(repoDir, "README.md"), "init\n");
      await execGit(repoDir, ["add", "."]);
      await execGit(repoDir, ["commit", "-m", "init"]);
      const baseCommit = (await execGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();

      await execGit(repoDir, ["worktree", "add", "-b", "wt/warm-archive", wtDir, "main"]);
      writeFileSync(join(wtDir, "feature.txt"), "hello\n");
      await execGit(wtDir, ["add", "."]);
      await execGit(wtDir, ["commit", "-m", "feat: add feature"]);

      const project = repos.projects.create({
        name: "Merge T58",
        slug: "merge-t58",
        rootPath: repoDir,
        defaultBranch: "main",
        integrationBranch: "main",
        color: "#5E81AC",
        logoPath: null,
        orchestratorCli: "claude",
      });

      const sa = repos.subAgents.create({
        id: "sa-merge-warm",
        projectId: project.id,
        code: "ORCH-SIMPLIFY",
        taskTitle: "合入自动归档验证",
        taskSpecMd: "spec",
        worktreePath: wtDir,
        branch: "wt/warm-archive",
        baseCommit,
        portOffset: 100,
        cliDriver: "claude",
        rawLogPath: join(root, "merge.log"),
        checklist: [
          { id: "m1", title: "已完成目标", status: "done", updatedAt: 10 },
          { id: "m2", title: "待审目标", status: "review", updatedAt: 20 },
        ],
      });
      repos.subAgents.update(sa.id, { status: "review" });

      const pipeline = new MergePipeline({
        sqlite,
        repos,
        journal,
        diffService,
        processRegistry,
        ptyHub,
      });

      // Default merge (no keepWarm/postMerge passed) defaults to keep_warm -> waiting + checklist archived
      const res = await pipeline.executeMerge(sa.id, { skipVerify: true });
      expect(res.merged).toBe(true);
      expect(res.keptWarm).toBe(true);

      const updated = repos.subAgents.getById(sa.id)!;
      expect(updated.status).toBe("waiting");
      expect(updated.archivedAt).toBeNull();
      expect(updated.mergedCommit).toBeTruthy();
      // Both done & review items are now done + archived:true
      expect(updated.checklist?.every((c) => c.status === "done" && isChecklistItemArchived(c))).toBe(true);
      expect(filterUnarchivedChecklistItems(updated.checklist)).toHaveLength(0);

      // Clean up worktree before rmSync
      diffService.stopWatching(sa.id);
      await execGit(repoDir, ["worktree", "remove", "--force", wtDir]);
      sqlite.close();
    } finally {
      try {
        rmSync(root, { recursive: true, force: true });
      } catch {
        // Windows SQLite WAL handle may release asynchronously
      }
    }
  });

  test("low-quota fork handoff: shared status helpers & settleChecklistOnForkHandoff", () => {
    const t0 = 1_700_000_000_000;
    const parentIds = collectForkHandedOffParentIds([
      { parentSubAgentId: "sa-plugin-arch", status: "running" },
      { parentSubAgentId: "sa-discarded-parent", status: "discarded" },
      { parentSubAgentId: "sa-discarded-flag", status: "waiting", discarded: true },
      { parentSubAgentId: null, status: "failed" },
    ]);
    expect(parentIds.has("sa-plugin-arch")).toBe(true);
    expect(parentIds.has("sa-discarded-parent")).toBe(false);
    expect(parentIds.has("sa-discarded-flag")).toBe(false);

    // Ordinary failed worker without fork handoff stays failed
    expect(resolveWorkerDisplayStatus({ status: "failed", checklist: [{ status: "done" }] })).toBe("failed");
    expect(isForkHandoffSettled({ status: "failed", checklist: [{ status: "done" }] })).toBe(false);

    // Historical failed worker whose active checklist is all done + has fork child settles to waiting
    expect(
      isForkHandoffSettled({
        status: "failed",
        checklist: [{ status: "done" }],
        hasForkHandoff: true,
      }),
    ).toBe(true);
    expect(
      resolveWorkerDisplayStatus({
        status: "failed",
        checklist: [{ status: "done" }],
        hasForkHandoff: true,
      }),
    ).toBe("waiting");

    // Failed worker with quota_exceeded + fork child settles even if checklist item wasn't manually marked done
    expect(
      resolveWorkerDisplayStatus({
        status: "failed",
        lastErrorCategory: "quota_exceeded",
        checklist: [{ status: "pending" }],
        hasForkHandoff: true,
      }),
    ).toBe("waiting");
    expect(resolveEffectiveChecklistLane("pending", "failed", { forkHandedOff: true })).toBe("done");
    expect(resolveEffectiveChecklistLane("running", "failed", { forkHandedOff: true })).toBe("done");
    expect(resolveEffectiveChecklistLane("review", "failed", { forkHandedOff: true })).toBe("done");
    expect(
      isBriefingEntryNeedsAttention({
        lane: "pending",
        workerStatus: "failed",
        forkHandedOff: true,
      }),
    ).toBe(false);

    // settleChecklistOnForkHandoff marks active non-done items done, fills empty feedback only, preserves existing
    const items: TaskChecklistItem[] = [
      {
        id: "chk_1",
        title: "归档旧项",
        status: "done",
        archived: true,
        archivedAt: t0 - 10,
        updatedAt: t0 - 10,
      },
      {
        id: "chk_2",
        title: "已完成项",
        status: "done",
        feedback: "前期架构已完成",
        updatedAt: t0,
      },
      {
        id: "chk_3",
        title: "进行中且有进度反馈",
        status: "running",
        feedback: "已完成接口设计 60%，等待接入存储层",
        updatedAt: t0,
      },
      {
        id: "chk_4",
        title: "待执行无反馈",
        status: "pending",
        updatedAt: t0,
      },
      {
        id: "chk_5",
        title: "待验收无反馈",
        status: "review",
        updatedAt: t0,
      },
    ];
    const settled = settleChecklistOnForkHandoff(items, {
      forkCode: "PLUGIN-ARCH-F1",
      now: t0 + 500,
    });
    expect(settled.changed).toBe(true);
    expect(settled.items.find((c) => c.id === "chk_1")?.archived).toBe(true);
    expect(settled.items.find((c) => c.id === "chk_2")?.feedback).toBe("前期架构已完成");
    expect(settled.items.find((c) => c.id === "chk_3")).toMatchObject({
      status: "done",
      feedback: "已完成接口设计 60%，等待接入存储层",
    });
    expect(settled.items.find((c) => c.id === "chk_4")).toMatchObject({
      status: "done",
      feedback: "已低额度交接至 PLUGIN-ARCH-F1 继续推进",
    });
    expect(settled.items.find((c) => c.id === "chk_5")).toMatchObject({
      status: "done",
      feedback: "已低额度交接至 PLUGIN-ARCH-F1 继续推进",
    });
  });

  test("LifecycleService.forkSubAgent settles low-quota failed source Worker & checklist, while leaving healthy experiment forks untouched", async () => {
    const root = mkdtempSync(join(tmpdir(), "anna-t58-fork-handoff-"));
    const repoDir = join(root, "repo");
    const wtQuotaDir = join(root, "wt-quota");
    const wtHealthyDir = join(root, "wt-healthy");
    try {
      const sqlite = new AnnaSqlite(join(root, "anna.sqlite"));
      const repos = createRepositories(sqlite);
      const journal = new EventJournal(sqlite);
      const processRegistry = new ProcessTreeRegistry();
      const diffService = new DiffService(repos, journal);
      const ptyHub = { closeSession: () => {} } as unknown as PtyHub;
      const mockPaths = { homeDir: root, logsDir: root } as unknown as AnnaPaths;

      await execGit(root, ["init", "-b", "main", repoDir]);
      await execGit(repoDir, ["config", "user.email", "test@anna.local"]);
      await execGit(repoDir, ["config", "user.name", "Test"]);
      writeFileSync(join(repoDir, "README.md"), "init\n");
      await execGit(repoDir, ["add", "."]);
      await execGit(repoDir, ["commit", "-m", "init"]);
      const baseCommit = (await execGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();

      await execGit(repoDir, ["worktree", "add", "-b", "wt/plugin-arch", wtQuotaDir, "main"]);
      await execGit(repoDir, ["worktree", "add", "-b", "wt/healthy-exp", wtHealthyDir, "main"]);

      const project = repos.projects.create({
        name: "Fork Handoff Project",
        slug: "fork-handoff",
        rootPath: repoDir,
        defaultBranch: "main",
        integrationBranch: "main",
        color: "#5E81AC",
        logoPath: null,
        orchestratorCli: "claude",
      });

      const lifecycle = new LifecycleService({
        sqlite,
        repos,
        journal,
        paths: mockPaths,
        diffService,
        ptyHub,
        processRegistry,
        runSubAgentTurn: async () => "turn-1",
        abortSubAgentTurn: async () => false,
      });

      // 1. Quota-failed source Worker
      const quotaSource = repos.subAgents.create({
        id: "sa-plugin-arch",
        projectId: project.id,
        code: "PLUGIN-ARCH",
        taskTitle: "插件架构改造",
        taskSpecMd: "spec",
        worktreePath: wtQuotaDir,
        branch: "wt/plugin-arch",
        baseCommit,
        portOffset: 100,
        cliDriver: "claude",
        rawLogPath: join(root, "quota.log"),
        checklist: [
          {
            id: "chk_1",
            title: "完成核心协议设计",
            summary: "输出插件注册协议",
            feedback: "已完成协议设计与评审，交接给 F1 落库实现",
            status: "pending",
            updatedAt: 10,
          },
          {
            id: "chk_2",
            title: "补齐插件加载单测",
            summary: "覆盖热加载边界",
            status: "running",
            updatedAt: 20,
          },
        ],
      });
      repos.subAgents.update(quotaSource.id, {
        status: "failed",
        lastErrorCategory: "quota_exceeded",
        lastErrorMessage: "Claude Opus 5h usage limit reached",
        lastErrorRecoveryHint: "建议切换 CLI 交接",
        lastErrorAt: 30,
        verifyPassed: false,
      });

      const forkedQuota = await lifecycle.forkSubAgent({
        sourceSubAgentId: quotaSource.id,
        targetCliDriver: "codex",
        directionPrompt: "继续完成剩余插件实现",
        autoStart: false,
      });
      expect(forkedQuota.code).toBe("PLUGIN-ARCH-F1");
      expect(forkedQuota.parentSubAgentId).toBe(quotaSource.id);

      const settledSource = repos.subAgents.getById(quotaSource.id)!;
      expect(settledSource.status).toBe("waiting");
      expect(settledSource.lastErrorCategory).toBeNull();
      expect(settledSource.lastErrorMessage).toBeNull();
      expect(settledSource.lastErrorRecoveryHint).toBeNull();
      expect(settledSource.lastErrorAt).toBeNull();
      expect(settledSource.verifyPassed).toBeNull();
      expect(settledSource.checklist?.find((c) => c.id === "chk_1")).toMatchObject({
        status: "done",
        feedback: "已完成协议设计与评审，交接给 F1 落库实现",
      });
      expect(settledSource.checklist?.find((c) => c.id === "chk_2")).toMatchObject({
        status: "done",
        feedback: "已低额度交接至 PLUGIN-ARCH-F1 继续推进",
      });

      // Journal emitted subagent.updated for the settled source
      const events = journal.getEventsSince(0);
      expect(
        events.some(
          (e) =>
            e.type === "subagent.updated" &&
            e.subAgentId === quotaSource.id &&
            (e.payload as { subAgent?: { status?: string } }).subAgent?.status === "waiting",
        ),
      ).toBe(true);

      // 2. Healthy parallel-experiment fork must NOT mark source checklist done
      const healthySource = repos.subAgents.create({
        id: "sa-healthy",
        projectId: project.id,
        code: "EXP-BASE",
        taskTitle: "算法方案对比",
        taskSpecMd: "spec",
        worktreePath: wtHealthyDir,
        branch: "wt/healthy-exp",
        baseCommit,
        portOffset: 200,
        cliDriver: "claude",
        rawLogPath: join(root, "healthy.log"),
        checklist: [{ id: "h1", title: "实验基准方案", status: "pending", updatedAt: 10 }],
      });
      repos.subAgents.update(healthySource.id, { status: "waiting" });

      const forkedHealthy = await lifecycle.forkSubAgent({
        sourceSubAgentId: healthySource.id,
        targetCliDriver: "codex",
        directionPrompt: "尝试备选算法方案",
        autoStart: false,
      });
      const healthyAfter = repos.subAgents.getById(healthySource.id)!;
      expect(healthyAfter.status).toBe("waiting");
      expect(healthyAfter.checklist?.find((c) => c.id === "h1")?.status).toBe("pending");

      // 3. Historical compatibility: legacy failed worker with done checklist + existing fork child
      const legacyFailed = repos.subAgents.create({
        id: "sa-legacy-plugin-arch",
        projectId: project.id,
        code: "LEGACY-ARCH",
        taskTitle: "历史低额度交接记录",
        taskSpecMd: "spec",
        worktreePath: root,
        branch: "wt/legacy-arch",
        baseCommit,
        portOffset: 300,
        cliDriver: "claude",
        rawLogPath: join(root, "legacy-arch.log"),
        checklist: [
          {
            id: "chk_13",
            title: "插件系统改造",
            summary: "接入插件热重载",
            feedback: "已完成脚手架搭建，触达 5h 额度上限已交接至 LEGACY-ARCH-F1",
            status: "done",
            updatedAt: 50,
          },
        ],
      });
      repos.subAgents.update(legacyFailed.id, {
        status: "failed",
        lastErrorCategory: "quota_exceeded",
        lastErrorMessage: "5h limit",
        lastErrorAt: 60,
      });
      repos.subAgents.create({
        id: "sa-legacy-plugin-arch-f1",
        projectId: project.id,
        parentSubAgentId: legacyFailed.id,
        forkGeneration: 1,
        code: "LEGACY-ARCH-F1",
        taskTitle: "历史低额度交接记录 (Fork #1)",
        taskSpecMd: "spec",
        worktreePath: root,
        branch: "wt/legacy-arch-f1",
        baseCommit,
        portOffset: 400,
        cliDriver: "codex",
        rawLogPath: join(root, "legacy-arch-f1.log"),
      });

      const backfill = lifecycle.backfillArchivedMergedChecklists(2000);
      expect(backfill.settledForkHandoffWorkers).toBe(1);
      const legacyAfter = repos.subAgents.getById(legacyFailed.id)!;
      expect(legacyAfter.status).toBe("waiting");
      expect(legacyAfter.lastErrorCategory).toBeNull();
      expect(legacyAfter.lastErrorMessage).toBeNull();
      expect(legacyAfter.checklist?.find((c) => c.id === "chk_13")).toMatchObject({
        status: "done",
        feedback: "已完成脚手架搭建，触达 5h 额度上限已交接至 LEGACY-ARCH-F1",
      });

      // 4. updateSubAgentChecklist marking all active items done on a failed worker with a fork child settles it
      const failedThenUpdated = repos.subAgents.create({
        id: "sa-failed-update",
        projectId: project.id,
        code: "UPDATE-ARCH",
        taskTitle: "后标 done 交接",
        taskSpecMd: "spec",
        worktreePath: root,
        branch: "wt/update-arch",
        baseCommit,
        portOffset: 500,
        cliDriver: "claude",
        rawLogPath: join(root, "update-arch.log"),
        checklist: [{ id: "u1", title: "子目标", status: "pending", updatedAt: 10 }],
      });
      repos.subAgents.update(failedThenUpdated.id, {
        status: "failed",
        lastErrorCategory: "quota_exceeded",
      });
      repos.subAgents.create({
        id: "sa-failed-update-f1",
        projectId: project.id,
        parentSubAgentId: failedThenUpdated.id,
        forkGeneration: 1,
        code: "UPDATE-ARCH-F1",
        taskTitle: "后标 done 交接 (Fork #1)",
        taskSpecMd: "spec",
        worktreePath: root,
        branch: "wt/update-arch-f1",
        baseCommit,
        portOffset: 600,
        cliDriver: "codex",
        rawLogPath: join(root, "update-arch-f1.log"),
      });
      const updatedRes = lifecycle.updateSubAgentChecklist({
        subAgentId: failedThenUpdated.id,
        actor: "anna",
        updates: [{ id: "u1", status: "done", feedback: "已完成前置分析，交接至 UPDATE-ARCH-F1" }],
      });
      expect(updatedRes.subAgent.status).toBe("waiting");
      expect(updatedRes.subAgent.lastErrorCategory).toBeNull();

      // Cleanup worktrees
      diffService.stopWatching(forkedQuota.id);
      diffService.stopWatching(forkedHealthy.id);
      for (const dir of [forkedQuota.worktreePath, forkedHealthy.worktreePath, wtQuotaDir, wtHealthyDir]) {
        try {
          await execGit(repoDir, ["worktree", "remove", "--force", dir]);
        } catch {
          // ignore
        }
      }
      sqlite.close();
    } finally {
      try {
        rmSync(root, { recursive: true, force: true });
      } catch {
        // Windows SQLite WAL handle may release asynchronously
      }
    }
  }, 20_000);
});
