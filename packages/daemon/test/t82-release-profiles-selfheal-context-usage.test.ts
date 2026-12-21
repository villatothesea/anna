import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RELEASE_AUTO_ARCHIVE_MS, type WorkerErrorCategory } from "@anna/shared";
import { runMigrationsAndSeed, seedDefaultRoleProfilesAndGroups } from "../src/db/schema.ts";
import {
  acpUsage,
  ClaudeUsageAccumulator,
  codexUsage,
  opencodeUsage,
} from "../src/harness/usage.ts";
import {
  isSilentCrashAutoRetryEligible,
  type WorkerExecutionDiagnosis,
} from "../src/orchestrator/worker-execution-monitor.ts";
import { execGit } from "../src/worktree/git.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient } from "./helpers.ts";

function makeDiag(category: WorkerErrorCategory, recoverable = true): WorkerExecutionDiagnosis {
  return {
    category,
    code: null,
    label: category,
    message: `sim ${category}`,
    recoveryHint: "retry",
    recoverable,
    retryableByNetworkRecovery: false,
  };
}

async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 5_000,
  stepMs = 25,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await Bun.sleep(stepMs);
  }
  throw new Error(`waitUntil timed out after ${timeoutMs}ms`);
}

describe("T82: Release Profiles, Agent-Driven Straight-Line Flow, 3-Condition Archive, Silent 1x Crash Self-Heal & Official Context Usage", () => {
  test("T82.1: Multi-channel releaseProfiles CRUD, independent watermarks, milestone vs agent mode (zero duplicate C-xxx), and 3-condition archive", async () => {
    const env = await createTestDaemon();
    // Simulate an existing DB that has the built-in role profiles seeded prior to v0.1.00
    seedDefaultRoleProfilesAndGroups(env.daemon.sqlite.db);
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "MultiChannelRepo");
      const { project } = await client.call("project.create", {
        name: "MultiChannelRepo",
        rootPath: repoDir,
        releaseProfiles: [
          {
            id: "local",
            name: "本地版",
            mode: "agent",
            releasePrompt: "执行本地发版构建并校验",
          },
          {
            id: "milestone",
            name: "公开里程碑",
            mode: "milestone",
          },
        ],
      });

      expect(project.releaseProfiles).toHaveLength(2);
      expect(project.hasPortablePackager).toBe(false);

      // Spawn a worker, commit, handoff, merge → creates pending merged_unreleased C-001
      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "BE-1",
        taskTitle: "Add feature A",
        specMd: "Add feature A",
        checklist: ["Implement A"],
        autoStart: false,
      });
      writeFileSync(join(sa.worktreePath, "feature-a.ts"), "export const a = 1;\n", "utf8");
      await execGit(sa.worktreePath, ["add", "."]);
      await execGit(sa.worktreePath, ["commit", "-m", "feat: add feature A"]);
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: sa.id,
        summaryMd: "Feature A done",
        verifyCommandRan: "bun test",
        verifyPassed: true,
        changedFiles: ["feature-a.ts"],
      });
      await env.daemon.mergePipeline.executeMerge(sa.id, { skipVerify: true, keepWarm: false });

      // 1) Confirm milestone channel -> settles milestone watermark ONLY; C-001 stays pending for `local` (Release V2.5 per-channel settlement)
      const resMilestone = await client.call("release.confirm", {
        projectId: project.id,
        profileId: "milestone",
      });
      expect(resMilestone.release.status).toBe("released");
      expect(resMilestone.release.profileId).toBe("milestone");
      expect(resMilestone.release.profileMode).toBe("milestone");
      expect(resMilestone.archivedCardIds).toHaveLength(0);
      expect(
        env.daemon.repos.taskCards.listMergedUnreleased(project.id)[0]?.releasedChannels,
      ).toContain("milestone");

      const projAfterMilestone = env.daemon.repos.projects.getById(project.id)!;
      const msProf = projAfterMilestone.releaseProfiles.find((p) => p.id === "milestone")!;
      const localProf = projAfterMilestone.releaseProfiles.find((p) => p.id === "local")!;
      expect(msProf.lastReleaseCommit).toBe(resMilestone.release.targetCommit);
      expect(localProf.lastReleaseCommit ?? null).toBeNull();

      // 2) Manual archive via RPC release.archive sets archivedAt
      const archivedRes = await client.call("release.archive", {
        releaseId: resMilestone.release.id,
      });
      expect(archivedRes.release.archivedAt).not.toBeNull();

      // 3) Create another pending card C-002, then confirm agent channel (`local`)
      const sa2 = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "BE-2",
        taskTitle: "Add feature B",
        specMd: "Add feature B",
        checklist: ["Implement B"],
        autoStart: false,
      });
      writeFileSync(join(sa2.worktreePath, "feature-b.ts"), "export const b = 2;\n", "utf8");
      await execGit(sa2.worktreePath, ["add", "."]);
      await execGit(sa2.worktreePath, ["commit", "-m", "feat: add feature B"]);
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: sa2.id,
        summaryMd: "Feature B done",
        verifyCommandRan: "bun test",
        verifyPassed: true,
        changedFiles: ["feature-b.ts"],
      });
      await env.daemon.mergePipeline.executeMerge(sa2.id, { skipVerify: true, keepWarm: false });

      const countBefore = env.daemon.repos.taskCards.list({ projectId: project.id }).length;

      // Stub releaseAgentLauncher so we verify straight-line binding & ZERO duplicate C-xxx cards
      let launchedReleaseId: string | null = null;
      let launchedSubAgentId = "";
      env.daemon.releaseService.setReleaseAgentLauncher(async ({ release, profile }) => {
        launchedReleaseId = release.id;
        expect(profile.id).toBe("local");
        const relSa = await env.daemon.lifecycleService.spawnSubAgent({
          projectId: project.id,
          code: "RELEASE-1",
          taskTitle: `发版 ${release.code}`,
          specMd: profile.releasePrompt ?? "release",
          activeReleaseId: release.id,
          autoStart: false,
        });
        launchedSubAgentId = relSa.id;
        return { subAgentId: relSa.id };
      });

      const resAgentStart = await client.call("release.confirm", {
        projectId: project.id,
        profileId: "local",
      });
      expect(resAgentStart.release.status).toBe("packaging");
      expect(resAgentStart.release.profileMode).toBe("agent");
      expect(resAgentStart.release.releaseAgentId).toBe(launchedSubAgentId);
      expect(launchedReleaseId ?? "").toBe(resAgentStart.release.id);

      // CRITICAL INVARIANT: RELEASE agent MUST NOT create any C-xxx active round card!
      expect(env.daemon.repos.taskCards.list({ projectId: project.id })).toHaveLength(countBefore);

      // Progress mirror updates R-xxx.liveSummary directly
      env.daemon.releaseService.onReleaseAgentProgress(
        resAgentStart.release.id,
        "正在执行便携包构建与哈希校验",
      );
      const midRel = env.daemon.repos.releases.getById(resAgentStart.release.id)!;
      expect(midRel.liveSummary).toBe("正在执行便携包构建与哈希校验");

      // Agent finishes successfully -> atomically settles R-xxx and updates local watermark
      const settled = await env.daemon.releaseService.onReleaseAgentFinished({
        releaseId: resAgentStart.release.id,
        subAgentId: launchedSubAgentId,
        succeeded: true,
        summaryMd: "本地版产物已校验通过",
      });
      expect(settled?.release.status).toBe("released");
      expect(settled?.release.summaryMd).toBe("本地版产物已校验通过");

      const projAfterLocal = env.daemon.repos.projects.getById(project.id)!;
      expect(
        projAfterLocal.releaseProfiles.find((p) => p.id === "local")?.lastReleaseCommit,
      ).toBe(settled?.release.targetCommit);

      // 4) 24-hour auto-archive sweep archives expired releases while keeping fresh ones intact
      const freshArchivedCount = env.daemon.releaseService.archiveExpiredReleases(Date.now());
      expect(freshArchivedCount).toBe(0);
      expect(env.daemon.repos.releases.getById(settled!.release.id)?.archivedAt).toBeNull();

      const expiredArchivedCount = env.daemon.releaseService.archiveExpiredReleases(
        Date.now() + RELEASE_AUTO_ARCHIVE_MS + 5_000,
      );
      expect(expiredArchivedCount).toBe(1);
      expect(env.daemon.repos.releases.getById(settled!.release.id)?.archivedAt).not.toBeNull();
    } finally {
      await client.close();
      await env.cleanup();
    }
  });

  test("T82.2: Legacy repo with scripts/package-portable.ps1 auto-exposes hasPortablePackager=true", async () => {
    const env = await createTestDaemon();
    // Simulate an existing DB that has the built-in role profiles seeded prior to v0.1.00
    seedDefaultRoleProfilesAndGroups(env.daemon.sqlite.db);
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "LegacyPortableRepo");
      mkdirSync(join(repoDir, "scripts"), { recursive: true });
      writeFileSync(join(repoDir, "scripts", "package-portable.ps1"), "# dummy\n", "utf8");
      const { project } = await client.call("project.create", {
        name: "LegacyPortableRepo",
        rootPath: repoDir,
      });
      expect(project.hasPortablePackager).toBe(true);
    } finally {
      await client.close();
      await env.cleanup();
    }
  });

  test("T82.3: Silent 1x in-place auto-retry recovers sporadic process_error without failed state or duplicate card; 2nd consecutive crash fails cleanly", async () => {
    expect(isSilentCrashAutoRetryEligible(makeDiag("process_error", true))).toBe(true);
    expect(isSilentCrashAutoRetryEligible(makeDiag("settle_timeout", true))).toBe(true);
    expect(isSilentCrashAutoRetryEligible(makeDiag("process_error", false))).toBe(false);
    expect(isSilentCrashAutoRetryEligible(makeDiag("quota_exceeded", true))).toBe(false);
    expect(isSilentCrashAutoRetryEligible(makeDiag("invalid_argument", true))).toBe(false);
    expect(isSilentCrashAutoRetryEligible(makeDiag("empty_turn_abort", true))).toBe(false);
    expect(isSilentCrashAutoRetryEligible(makeDiag("auth_error", true))).toBe(false);

    let workerCalls = 0;
    let shouldFailForever = false;

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        if (req.prompt.includes("HEAL_TASK")) {
          workerCalls += 1;
          if (shouldFailForever || workerCalls === 1) {
            return {
              text: "",
              externalSid: "sid-heal",
              exitCode: 1,
              stderr: "unexpected agy child crash (ActiveProcesses=0)",
              costUsd: 0,
              aborted: false,
            };
          }
          return {
            text: "自愈重试后正常完工",
            externalSid: "sid-heal",
            exitCode: 0,
            costUsd: 0.01,
            aborted: false,
            usage: {
              inputTokens: 120_000,
              cacheCreationTokens: 0,
              cacheReadTokens: 30_000,
              outputTokens: 5_000,
              thinkingTokens: null,
              contextTokens: 150_000,
              contextWindow: 1_000_000,
            },
          };
        }
        return {
          text: "ANNA ACK",
          externalSid: "sid-anna",
          exitCode: 0,
          costUsd: 0,
          aborted: false,
        };
      },
    });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "SelfHealRepo");
      const { project } = await client.call("project.create", {
        name: "SelfHealRepo",
        rootPath: repoDir,
      });

      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "HEAL-1",
        taskTitle: "Test silent 1x self-heal",
        specMd: "Run work",
        checklist: ["Complete task"],
        autoStart: false,
      });

      // Dispatch turn 1: attempt 1 crashes (process_error), Daemon silently retries in-place -> attempt 2 succeeds!
      await client.call("chat.send", {
        channel: "sub_agent",
        projectId: project.id,
        subAgentId: sa.id,
        text: "HEAL_TASK_1",
      });
      await waitUntil(
        () => workerCalls >= 2 && env.daemon.repos.subAgents.getById(sa.id)?.contextTokens === 150_000,
      );

      expect(workerCalls).toBe(2);
      const saAfterHeal = env.daemon.repos.subAgents.getById(sa.id)!;
      expect(saAfterHeal.status).not.toBe("failed");
      expect(saAfterHeal.lastError).toBeNull();
      expect(saAfterHeal.contextTokens).toBe(150_000);
      expect(saAfterHeal.contextWindow).toBe(1_000_000);
      expect(env.daemon.repos.taskCards.list({ projectId: project.id })).toHaveLength(1);

      // Dispatch turn 2 where both attempt 1 and silent retry attempt 2 fail -> enters failed state
      shouldFailForever = true;
      const callsBeforeFail = workerCalls;
      await client.call("chat.send", {
        channel: "sub_agent",
        projectId: project.id,
        subAgentId: sa.id,
        text: "HEAL_TASK_2",
      });
      await waitUntil(
        () => env.daemon.repos.subAgents.getById(sa.id)?.status === "failed",
      );

      expect(workerCalls - callsBeforeFail).toBe(2);
      const saAfterDoubleCrash = env.daemon.repos.subAgents.getById(sa.id)!;
      expect(saAfterDoubleCrash.status).toBe("failed");
      expect(saAfterDoubleCrash.lastErrorCategory).toBe("process_error");
    } finally {
      await client.close();
      await env.cleanup();
    }
  });

  test("T82.4: Official CLI contextTokens & contextWindow extraction (Claude/Codex/OpenCode/ACP) and SQLite persistence", async () => {
    // 1. Claude multi-call run: lastCallContextTokens beats cumulative billing sum, plus official modelUsage.contextWindow
    const claudeAcc = new ClaudeUsageAccumulator();
    claudeAcc.onAssistant({
      id: "msg_1",
      usage: { input_tokens: 10_000, cache_read_input_tokens: 40_000, output_tokens: 500 },
    });
    claudeAcc.onAssistant({
      id: "msg_2",
      usage: {
        input_tokens: 15_000,
        cache_creation_input_tokens: 5_000,
        cache_read_input_tokens: 80_000,
        output_tokens: 800,
      },
    });
    claudeAcc.onResult(
      {
        input_tokens: 25_000,
        cache_creation_input_tokens: 5_000,
        cache_read_input_tokens: 120_000,
        output_tokens: 1_300,
      },
      { "claude-opus-4-6[1m]": { contextWindow: 1_000_000 } },
    );
    const claudeTotal = claudeAcc.total()!;
    expect(claudeTotal.contextTokens).toBe(100_000);
    expect(claudeTotal.contextWindow).toBe(1_000_000);

    // 2. Codex turn.completed.usage
    const codexU = codexUsage(
      { input_tokens: 64_000, cached_input_tokens: 50_000, output_tokens: 1_200 },
      272_000,
    )!;
    expect(codexU.contextTokens).toBe(64_000);
    expect(codexU.contextWindow).toBe(272_000);

    // 3. OpenCode step_finish part.tokens
    const ocU = opencodeUsage(
      { input: 20_000, output: 1_000, cache: { read: 30_000, write: 2_000 } },
      200_000,
    )!;
    expect(ocU.contextTokens).toBe(52_000);
    expect(ocU.contextWindow).toBe(200_000);

    // 4. ACP result usage
    const acpU = acpUsage({
      inputTokens: 12_000,
      cachedReadTokens: 88_000,
      outputTokens: 900,
    })!;
    expect(acpU.inputTokens).toBe(12_000);
    expect(acpU.cacheReadTokens).toBe(88_000);

    // 5. SQLite persistence & reset on system_state (ANNA global session)
    const env = await createTestDaemon({
      fixtureHandler: async () => ({
        text: "Hello",
        externalSid: "sid-anna-ctx",
        exitCode: 0,
        costUsd: 0.01,
        aborted: false,
        usage: {
          inputTokens: 180_000,
          cacheCreationTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 2_000,
          thinkingTokens: null,
          contextTokens: 180_000,
          contextWindow: 1_000_000,
        },
      }),
    });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      await client.call("chat.send", { channel: "anna", text: "Ping ANNA" });
      await waitUntil(() => env.daemon.repos.settings.get().annaContextTokens === 180_000);
      const sysAfter = env.daemon.repos.settings.get();
      expect(sysAfter.annaContextTokens).toBe(180_000);
      expect(sysAfter.annaContextWindow).toBe(1_000_000);

      // Starting a fresh ANNA session resets official contextTokens cleanly to null
      env.daemon.repos.settings.setAnnaContextUsage(null, null);
      const sysCleared = env.daemon.repos.settings.get();
      expect(sysCleared.annaContextTokens).toBeNull();
      expect(sysCleared.annaContextWindow).toBeNull();
    } finally {
      await client.close();
      await env.cleanup();
    }
  });

  test("T82.5: .anna/releases.json auto-discovery + settings override merge, DEV preview non-settling mode, and sequential multi-channel push", async () => {
    const env = await createTestDaemon();
    // Simulate an existing DB that has the built-in role profiles seeded prior to v0.1.00
    seedDefaultRoleProfilesAndGroups(env.daemon.sqlite.db);
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "DeclarativeReleaseRepo");
      mkdirSync(join(repoDir, ".anna"), { recursive: true });
      writeFileSync(
        join(repoDir, ".anna", "releases.json"),
        JSON.stringify(
          {
            profiles: [
              { id: "dev-preview", name: "DEV 预览", kind: "preview", mode: "milestone" },
              { id: "local-full", name: "本地 Full 版", kind: "local", mode: "milestone" },
              { id: "public", name: "公开版", kind: "public", mode: "milestone" },
            ],
          },
          null,
          2,
        ),
        "utf8",
      );

      const { project } = await client.call("project.create", {
        name: "DeclarativeReleaseRepo",
        rootPath: repoDir,
      });

      // Automatically discovered 3 channels from `.anna/releases.json`
      expect(project.releaseProfiles?.map((p) => p.id)).toEqual([
        "dev-preview",
        "local-full",
        "public",
      ]);
      expect(project.releaseProfiles?.[0]?.settlesCards).toBe(false);
      expect(project.releaseProfiles?.[1]?.settlesCards).toBe(true);

      // Project settings override matching `id` while preserving the other declared profiles
      const { project: updatedProj } = await client.call("project.update", {
        projectId: project.id,
        releaseProfiles: [
          { id: "public", name: "公开版 (覆盖名)", kind: "public", mode: "milestone" },
        ],
      });
      expect(updatedProj.releaseProfiles?.map((p) => p.name)).toEqual([
        "DEV 预览",
        "本地 Full 版",
        "公开版 (覆盖名)",
      ]);

      // Merge one feature card so C-001 enters merged_unreleased
      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "BE-1",
        taskTitle: "Feature for preview & release",
        specMd: "Feature",
        checklist: ["Build feature"],
        autoStart: false,
      });
      writeFileSync(join(sa.worktreePath, "feat.ts"), "export const feat = 1;\n", "utf8");
      await execGit(sa.worktreePath, ["add", "."]);
      await execGit(sa.worktreePath, ["commit", "-m", "feat: previewable feature"]);
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: sa.id,
        summaryMd: "Ready",
        verifyCommandRan: "bun test",
        verifyPassed: true,
        changedFiles: ["feat.ts"],
      });
      await env.daemon.mergePipeline.executeMerge(sa.id, { skipVerify: true, keepWarm: false });

      // 1) DEV preview release (`settlesCards: false`): completes with settlesCards=false and leaves C-001 pending!
      const previewRes = await client.call("release.confirm", {
        projectId: project.id,
        profileId: "dev-preview",
      });
      expect(previewRes.release.status).toBe("released");
      expect(previewRes.release.settlesCards).toBe(false);
      expect(previewRes.release.profileKind).toBe("preview");
      expect(previewRes.archivedCardIds).toHaveLength(0);
      expect(env.daemon.repos.taskCards.listMergedUnreleased(project.id)).toHaveLength(1);

      // 2) Formal local-full release covers `local-full` only; C-001 stays pending until `public` also releases (Release V2.5)
      const localRes = await client.call("release.confirm", {
        projectId: project.id,
        profileId: "local-full",
      });
      expect(localRes.release.status).toBe("released");
      expect(localRes.release.settlesCards).toBe(true);
      expect(localRes.archivedCardIds).toHaveLength(0);
      const pendingAfterLocal = env.daemon.repos.taskCards.listMergedUnreleased(project.id);
      expect(pendingAfterLocal).toHaveLength(1);
      expect(pendingAfterLocal[0]?.releasedChannels).toContain("local-full");

      // 3) Immediately push unsynced `public` channel -> NOW C-001 is covered across all formal channels and archives!
      const publicRes = await client.call("release.confirm", {
        projectId: project.id,
        profileId: "public",
      });
      expect(publicRes.release.status).toBe("released");
      expect(publicRes.release.profileId).toBe("public");
      expect(publicRes.release.targetCommit).toBe(localRes.release.targetCommit);
      expect(publicRes.archivedCardIds).toHaveLength(1);
      expect(env.daemon.repos.taskCards.listMergedUnreleased(project.id)).toHaveLength(0);
    } finally {
      await client.close();
      await env.cleanup();
    }
  });

  test("T82.6: Built-in RELEASE role defaults to Gemini Helium High, non-destructively migrates untouched legacy DB rows, and lazily instantiates RELEASE-WORKER without creating C-xxx", async () => {
    const env = await createTestDaemon();
    // Simulate an existing DB that has the built-in role profiles seeded prior to v0.1.00
    seedDefaultRoleProfilesAndGroups(env.daemon.sqlite.db);
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const releaseRole = env.daemon.repos.roleProfiles.getById("role_release");
      expect(releaseRole).not.toBeNull();
      expect(releaseRole!.isolationMode).toBe("direct");
      expect(releaseRole!.primaryModel).toEqual({
        cli: "antigravity",
        modelId: "gemini-helium",
        thinking: "high",
      });
      expect(releaseRole!.fallbackModel).toEqual({
        cli: "antigravity",
        modelId: "gemini-4-neon",
        thinking: "high",
      });

      // Verify non-destructive V3 migration: untouched legacy Gemini 4 Neon Medium upgrades to Gemini Helium High
      const db = env.daemon.sqlite.db;
      const extRow = db
        .query("SELECT settings_ext_json FROM system_state WHERE id = 'singleton'")
        .get() as { settings_ext_json: string };
      const extObj = JSON.parse(extRow.settings_ext_json) as Record<string, unknown>;
      delete extObj.releaseRoleDefaultMigratedV3;
      db.query("UPDATE system_state SET settings_ext_json = ? WHERE id = 'singleton'").run(
        JSON.stringify(extObj),
      );
      db.query(
        "UPDATE role_profiles SET primary_model_json = ?, fallback_model_json = ? WHERE id = 'role_release'",
      ).run(
        JSON.stringify({ cli: "antigravity", modelId: "gemini-4-neon", thinking: "medium" }),
        JSON.stringify({ cli: "claude", modelId: "claude-sonnet-5-5", thinking: "medium" }),
      );
      runMigrationsAndSeed(db);
      const migratedRole = env.daemon.repos.roleProfiles.getById("role_release")!;
      expect(migratedRole.primaryModel).toEqual({
        cli: "antigravity",
        modelId: "gemini-helium",
        thinking: "high",
      });
      expect(migratedRole.fallbackModel).toEqual({
        cli: "antigravity",
        modelId: "gemini-4-neon",
        thinking: "high",
      });

      // Verify user-customized role_release is strictly preserved when V3 migration runs
      const extRow2 = db
        .query("SELECT settings_ext_json FROM system_state WHERE id = 'singleton'")
        .get() as { settings_ext_json: string };
      const extObj2 = JSON.parse(extRow2.settings_ext_json) as Record<string, unknown>;
      delete extObj2.releaseRoleDefaultMigratedV3;
      db.query("UPDATE system_state SET settings_ext_json = ? WHERE id = 'singleton'").run(
        JSON.stringify(extObj2),
      );
      db.query(
        "UPDATE role_profiles SET primary_model_json = ? WHERE id = 'role_release'",
      ).run(JSON.stringify({ cli: "codex", modelId: "gpt-5.4", thinking: "high" }));
      runMigrationsAndSeed(db);
      expect(env.daemon.repos.roleProfiles.getById("role_release")!.primaryModel).toEqual({
        cli: "codex",
        modelId: "gpt-5.4",
        thinking: "high",
      });

      // Restore built-in default before verifying lazy RELEASE-WORKER instantiation
      db.query(
        "UPDATE role_profiles SET primary_model_json = ? WHERE id = 'role_release'",
      ).run(JSON.stringify({ cli: "antigravity", modelId: "gemini-helium", thinking: "high" }));

      const repoDir = await createTestGitRepo(env.tempRoot, "LazyReleaseRepo");
      const { project } = await client.call("project.create", {
        name: "LazyReleaseRepo",
        rootPath: repoDir,
        releaseProfiles: [
          { id: "local", name: "本地版", kind: "local", mode: "agent", releasePrompt: "构建本地包" },
        ],
      });

      // Trigger agent release directly via real daemon launcher (no stub!)
      const res = await client.call("release.confirm", {
        projectId: project.id,
        profileId: "local",
      });
      expect(res.release.status).toBe("packaging");
      expect(res.release.releaseAgentId).toBeTruthy();

      const relAgent = env.daemon.repos.subAgents.getById(res.release.releaseAgentId!)!;
      expect(relAgent.code).toBe("RELEASE-WORKER");
      expect(relAgent.roleId).toBe("role_release");
      expect(relAgent.cliDriver).toBe("antigravity");
      expect(relAgent.modelId).toBe("gemini-helium");
      expect(relAgent.thinking).toBe("high");
      expect(relAgent.isolationMode).toBe("direct");

      // Zero duplicate C-xxx cards created for RELEASE-WORKER
      expect(env.daemon.repos.taskCards.list({ projectId: project.id })).toHaveLength(0);

      // Wait for fixture turn to finish settling R-001
      await waitUntil(() => env.daemon.repos.releases.getById(res.release.id)?.status === "released");
    } finally {
      await client.close();
      await env.cleanup();
    }
  });

  test("T82.7: Flat checklist persistence (up to 30 items, backward-compatible with legacy group JSON) & post-rebase Git commit SHA auto-backfill", async () => {
    const env = await createTestDaemon();
    // Simulate an existing DB that has the built-in role profiles seeded prior to v0.1.00
    seedDefaultRoleProfilesAndGroups(env.daemon.sqlite.db);
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "ProvenanceRepo");
      const { project } = await client.call("project.create", {
        name: "ProvenanceRepo",
        rootPath: repoDir,
      });

      // Seed 14 flat checklist items (verifies relaxed cap up to 30 without in-card grouping)
      const seeds = Array.from({ length: 14 }, (_, i) => ({
        title: `交付清单项 ${i + 1}`,
      }));
      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "BE-PROV",
        taskTitle: "大轮次平铺清单与提交溯源",
        specMd: "Test flat checklist & commit provenance",
        checklist: seeds,
        autoStart: false,
      });

      // Backward compatibility: legacy DB rows containing an old `group` key in checklist_json parse cleanly
      const legacyJson = JSON.stringify(
        (sa.checklist ?? []).map((it, idx) => (idx === 0 ? { ...it, group: "历史遗留分组" } : it)),
      );
      env.daemon.sqlite.db
        .query("UPDATE sub_agents SET checklist_json = ? WHERE id = ?")
        .run(legacyJson, sa.id);
      const reloadedSa = env.daemon.repos.subAgents.getById(sa.id)!;
      expect(reloadedSa.checklist).toHaveLength(14);

      const initialCards = env.daemon.repos.taskCards.list({ projectId: project.id });
      expect(initialCards).toHaveLength(1);
      expect(initialCards[0]!.items).toHaveLength(14);

      // Advance main with a conflicting-free commit so rebase rewrites SHAs (proving post-rebase backfill!)
      writeFileSync(join(repoDir, "main-advance.txt"), "main moved\n", "utf8");
      await execGit(repoDir, ["add", "."]);
      await execGit(repoDir, ["commit", "-m", "chore: advance main before rebase"]);

      // Make 2 tagged commits in worktree referencing chk_1 and chk_7
      writeFileSync(join(sa.worktreePath, "part1.ts"), "export const p1 = 1;\n", "utf8");
      await execGit(sa.worktreePath, ["add", "."]);
      await execGit(sa.worktreePath, ["commit", "-m", "feat(briefing): [C-001/chk_1] 落地清单项"]);
      const preRebaseSha1 = (await execGit(sa.worktreePath, ["rev-parse", "HEAD"])).stdout.trim();

      writeFileSync(join(sa.worktreePath, "part2.ts"), "export const p2 = 2;\n", "utf8");
      await execGit(sa.worktreePath, ["add", "."]);
      await execGit(sa.worktreePath, ["commit", "-m", "feat(chat): [C-001/chk_7,chk_8] 补齐会话优化"]);

      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: sa.id,
        summaryMd: "Done",
        verifyCommandRan: "bun test",
        verifyPassed: true,
        changedFiles: ["part1.ts", "part2.ts"],
      });

      const mergeRes = await env.daemon.mergePipeline.executeMerge(sa.id, {
        skipVerify: true,
        keepWarm: true,
      });
      expect(mergeRes.merged).toBe(true);

      const sealedCard = env.daemon.repos.taskCards.getById(initialCards[0]!.id)!;
      expect(sealedCard.commitEntries?.length).toBe(2);
      const item1 = sealedCard.items.find((it) => it.id === "chk_1")!;
      const item7 = sealedCard.items.find((it) => it.id === "chk_7")!;
      const item8 = sealedCard.items.find((it) => it.id === "chk_8")!;
      const item2 = sealedCard.items.find((it) => it.id === "chk_2")!;

      // Backfilled SHA must be the FINAL post-rebase commit SHA on main (NOT pre-rebase SHA!)
      expect(item1.commitSha).toBeTruthy();
      expect(item1.commitSha).not.toBe(preRebaseSha1);
      expect(sealedCard.commits).toContain(item1.commitSha!);
      expect(item7.commitSha).toBeTruthy();
      expect(item7.commitSha).toBe(item8.commitSha);
      expect(item2.commitSha).toBeUndefined();
    } finally {
      await client.close();
      await env.cleanup();
    }
  });

  test("T82.8: Configurable releaseAutoArchiveHours (default 1h, 0=immediate archive on settle & on settings.update, custom hours)", async () => {
    const env = await createTestDaemon();
    // Simulate an existing DB that has the built-in role profiles seeded prior to v0.1.00
    seedDefaultRoleProfilesAndGroups(env.daemon.sqlite.db);
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      // 1) Default releaseAutoArchiveHours is 1 hour
      const initial = await client.call("settings.get", {});
      expect(initial.settings.releaseAutoArchiveHours).toBe(1);

      const repoDir = await createTestGitRepo(env.tempRoot, "AutoArchiveCfgRepo");
      const { project } = await client.call("project.create", {
        name: "AutoArchiveCfgRepo",
        rootPath: repoDir,
      });

      // Set custom 6h window and create a milestone release -> stays unarchived at +2h, archives at +6h+5s
      const updated6 = await client.call("settings.update", { releaseAutoArchiveHours: 6 });
      expect(updated6.settings.releaseAutoArchiveHours).toBe(6);

      const rel6 = await env.daemon.releaseService.confirmRelease({
        projectId: project.id,
        summaryMd: "6h residency test",
      });
      expect(rel6.release.status).toBe("released");
      expect(rel6.release.archivedAt).toBeNull();
      expect(env.daemon.releaseService.archiveExpiredReleases(Date.now() + 2 * 3_600_000)).toBe(0);
      expect(env.daemon.repos.releases.getById(rel6.release.id)?.archivedAt).toBeNull();

      // Switching releaseAutoArchiveHours to 0 immediately archives existing unarchived settled release
      const updated0 = await client.call("settings.update", { releaseAutoArchiveHours: 0 });
      expect(updated0.settings.releaseAutoArchiveHours).toBe(0);
      expect(env.daemon.repos.releases.getById(rel6.release.id)?.archivedAt).not.toBeNull();

      // New commit + release while releaseAutoArchiveHours === 0 immediately stamps archivedAt on settlement
      writeFileSync(join(repoDir, "next.txt"), "v2\n", "utf8");
      await execGit(repoDir, ["add", "."]);
      await execGit(repoDir, ["commit", "-m", "chore: bump v2"]);

      const relImmediate = await env.daemon.releaseService.confirmRelease({
        projectId: project.id,
        summaryMd: "immediate archive test",
      });
      expect(relImmediate.release.status).toBe("released");
      expect(relImmediate.release.archivedAt).not.toBeNull();
      expect(env.daemon.repos.releases.getById(relImmediate.release.id)?.archivedAt).not.toBeNull();
    } finally {
      await client.close();
      await env.cleanup();
    }
  });
});
