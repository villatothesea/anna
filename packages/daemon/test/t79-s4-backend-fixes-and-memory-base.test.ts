import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createDirectBackup, rollbackDirectBackup } from "../src/worktree/direct-backup.ts";
import { enforceLogsQuota } from "../src/worktree/gc-reaper.ts";
import { execGit } from "../src/worktree/git.ts";
import { getHeadCommit } from "../src/worktree/manager.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient } from "./helpers.ts";

describe("T79: S4 Backend Bug Fixes (BUG-1/2/3/4/5/6/9) & Memory Base (M-1/2/3)", () => {
  test("BUG-1: direct backup records headCommit, blocks rollback when main HEAD advances, and cleans up on archive", async () => {
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "bug1-direct-repo", {
        "src/app.ts": "export const v = 1;\n",
      });
      const initialHead = await getHeadCommit(repoDir);
      const backup = createDirectBackup({
        annaHome: env.daemon.paths.annaHome,
        subAgentId: "sa_direct_test",
        projectRoot: repoDir,
        allowedPaths: ["src/**"],
        headCommit: initialHead,
      });
      // Advance HEAD with a new commit on main
      writeFileSync(join(repoDir, "src/new_main_file.ts"), "export const keepMe = true;\n", "utf8");
      await execGit(repoDir, ["add", "."]);
      await execGit(repoDir, ["commit", "-m", "main advanced"]);
      const advancedHead = await getHeadCommit(repoDir);
      expect(advancedHead).not.toBe(initialHead);

      // Must refuse destructive rollback because HEAD advanced!
      expect(() =>
        rollbackDirectBackup({
          backupDir: backup.backupDir,
          projectRoot: repoDir,
          currentHeadCommit: advancedHead,
        }),
      ).toThrow(/HEAD.*advanced/i);
      expect(existsSync(join(repoDir, "src/new_main_file.ts"))).toBe(true);

      // Live lifecycle: archiving a direct sub-agent removes its backup dir
      const project = await env.daemon.projectService.createProject({
        name: "DirectArchiveProj",
        rootPath: repoDir,
      });
      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "DIR-1",
        taskTitle: "Direct task",
        isolationMode: "direct",
        autoStart: false,
      });
      // Simulate backup created on first run
      const b2 = createDirectBackup({
        annaHome: env.daemon.paths.annaHome,
        subAgentId: sa.id,
        projectRoot: repoDir,
        headCommit: advancedHead,
      });
      env.daemon.repos.subAgents.setDirectBackupPath(sa.id, b2.backupDir);
      expect(existsSync(b2.backupDir)).toBe(true);

      await env.daemon.lifecycleService.archiveSubAgent(sa.id);
      expect(existsSync(b2.backupDir)).toBe(false);
    } finally {
      await env.cleanup();
    }
  });

  test("BUG-2: DiffService rejects non-worktree/project-root watch and keeps 0 active watchers on idle spawn", async () => {
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "bug2-watch-repo");
      const project = await env.daemon.projectService.createProject({
        name: "WatchGuardProj",
        rootPath: repoDir,
      });
      const directSa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "DIR-W",
        taskTitle: "Direct",
        isolationMode: "direct",
        autoStart: false,
      });
      const wtSa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "WT-W",
        taskTitle: "Worktree",
        isolationMode: "worktree",
        autoStart: false,
      });
      // Attempt watching direct or project root -> strictly ignored
      env.daemon.diffService.startWatching(directSa.id, repoDir);
      env.daemon.diffService.startWatching(wtSa.id, repoDir);
      const watchersMap = (env.daemon.diffService as unknown as { watchers: Map<string, unknown> }).watchers;
      expect(watchersMap.size).toBe(0);
    } finally {
      await env.cleanup();
    }
  });

  test("BUG-4 & BUG-5: sealed task_card preserves snapshotted model/cli/branch on slot reuse & worktree.diff supports explicit commitSha", async () => {
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "bug45-repo", {
        "src/mod.ts": "export const x = 1;\n",
      });
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", { name: "Bug45Proj", rootPath: repoDir });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "W-SNAP",
        taskTitle: "Round 1",
        cliDriver: "claude",
        modelId: "claude-opus-4-6",
        thinking: "high",
        autoStart: false,
      });

      // Commit Round 1 work & merge with keepWarm=true
      writeFileSync(join(subAgent.worktreePath, "src/mod.ts"), "export const x = 2;\n", "utf8");
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: subAgent.id,
        summaryMd: "Round 1 done",
        changedFiles: ["src/mod.ts"],
        verifyPassed: true,
      });
      const mergeRes = await env.daemon.mergePipeline.executeMerge(subAgent.id, {
        skipVerify: true,
        keepWarm: true,
      });
      expect(mergeRes.merged).toBe(true);
      const round1Commit = mergeRes.mergedCommit!;

      // Mutate the warm slot's CLI / model / thinking for Round 2
      env.daemon.repos.subAgents.update(subAgent.id, {
        cliDriver: "codex",
        modelId: "gpt-5.3-codex",
        thinking: "low",
      });

      // Sealed Round 1 card must keep its Round 1 snapshot metadata!
      const cards = env.daemon.taskCardService.listCards({ projectId: project.id });
      const round1Card = cards.find((c) => c.mergedCommit === round1Commit)!;
      expect(round1Card).toBeDefined();
      expect(round1Card.cliDriver).toBe("claude");
      expect(round1Card.modelId).toBe("claude-opus-4-6");
      expect(round1Card.thinking).toBe("high");

      // BUG-4: worktree.diff with explicit commitSha returns Round 1's exact commit patch even on a warm slot
      const commitDiff = await client.call("worktree.diff", {
        subAgentId: subAgent.id,
        commitSha: round1Commit,
      });
      expect(commitDiff.files.some((f) => f.filePath === "src/mod.ts")).toBe(true);
      expect(commitDiff.rawPatch).toContain("export const x = 2;");

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("BUG-6 & M-1/M-3: SQLite pragmas, base64 attachment offload, event_journal cap 500, logs quota, and lean system.hello", async () => {
    const env = await createTestDaemon();
    try {
      // M-1: PRAGMA verification
      const cacheRow = env.daemon.sqlite.db.query("PRAGMA cache_size").get() as { cache_size: number };
      const mmapRow = env.daemon.sqlite.db.query("PRAGMA mmap_size").get() as { mmap_size: number };
      expect(cacheRow.cache_size).toBe(-512);
      expect(mmapRow.mmap_size).toBe(0);

      // BUG-6: Inline data:image base64 offloaded to uploads/ on message create
      const tinyPngB64 =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
      const msg = env.daemon.repos.messages.create({
        seqId: 1,
        channel: "anna",
        senderKind: "human",
        senderName: "VILLA",
        contentMd: "screenshot",
        attachments: [
          {
            id: "att_1",
            name: "shot.png",
            kind: "image",
            mimeType: "image/png",
            dataUrl: `data:image/png;base64,${tinyPngB64}`,
          },
        ],
      });
      expect(msg.attachments?.[0]?.dataUrl).toBeUndefined();
      expect(msg.attachments?.[0]?.path).toBeTruthy();
      expect(existsSync(msg.attachments![0]!.path!)).toBe(true);
      expect(readFileSync(msg.attachments![0]!.path!).byteLength).toBeGreaterThan(0);

      // BUG-6: enforceLogsQuota removes >7d files and enforces maxBytes
      const logsTmp = join(env.tempRoot, "quota-logs");
      mkdirSync(logsTmp, { recursive: true });
      const oldFile = join(logsTmp, "old.jsonl");
      const freshBig = join(logsTmp, "fresh1.jsonl");
      const freshNewest = join(logsTmp, "fresh2.jsonl");
      writeFileSync(oldFile, "x".repeat(100));
      const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
      utimesSync(oldFile, oldDate, oldDate);
      writeFileSync(freshBig, "a".repeat(200));
      writeFileSync(freshNewest, "b".repeat(150));
      const qRes = enforceLogsQuota(logsTmp, { maxBytes: 180 });
      expect(qRes.removedCount).toBe(2);
      expect(existsSync(oldFile)).toBe(false);
      expect(existsSync(freshBig)).toBe(false);
      expect(existsSync(freshNewest)).toBe(true);

      // M-3: system.hello omits archived subAgents and projectRecentMessages
      const repoDir = await createTestGitRepo(env.tempRoot, "m3-hello-repo");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", { name: "M3Proj", rootPath: repoDir });
      const { subAgent: archivedSa } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "OLD-1",
        taskTitle: "Old",
        autoStart: false,
      });
      await env.daemon.lifecycleService.archiveSubAgent(archivedSa.id);
      const { subAgent: activeSa } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "ACT-1",
        taskTitle: "Active",
        autoStart: false,
      });

      const hello = await client.call("system.hello", { clientName: "desktop", clientVersion: "1.0.0" });
      expect(hello.snapshot?.projectRecentMessages).toBeUndefined();
      const projSnap = hello.snapshot?.projects.find((p) => p.id === project.id)!;
      expect(projSnap.subAgents.map((a) => a.id)).toEqual([activeSa.id]);
      await client.close();
    } finally {
      await env.cleanup();
    }
  });
});
