import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_RELEASE_SCRIPT_TIMEOUT_MS,
  sanitizeReleaseProfiles,
} from "@anna/shared";
import { buildSubAgentSystemPrompt } from "../src/harness/prompt-builder.ts";
import { execGit } from "../src/worktree/git.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient } from "./helpers.ts";

describe("T83: C-024 Multi-Channel Batch Release, Retry Card Sync & Auto .anna/releases.json", () => {
  test("T83.1: Sequential multi-channel batch (profileIds) settles C-xxx ONLY after all channels finish (script & agent modes)", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "BatchReleaseRepo");
      const { project } = await client.call("project.create", {
        name: "BatchReleaseRepo",
        rootPath: repoDir,
        releaseProfiles: [
          {
            id: "preview",
            name: "DEV 预览构建",
            mode: "milestone",
            kind: "preview",
            settlesCards: false,
          },
          {
            id: "local",
            name: "Local Full",
            mode: "agent",
            kind: "local",
            settlesCards: true,
            releasePrompt: "Build Local Full",
          },
          {
            id: "public",
            name: "Public",
            mode: "agent",
            kind: "public",
            settlesCards: true,
            releasePrompt: "Build Public",
          },
        ],
      });

      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "FE-BATCH",
        taskTitle: "Batch release feature",
        specMd: "Add feature for batch release",
        checklist: [{ title: "Add batch feature" }],
        autoStart: false,
      });
      writeFileSync(join(subAgent.worktreePath, "feature.ts"), "export const v = 1;\n", "utf8");
      await execGit(subAgent.worktreePath, ["add", "-A"]);
      await execGit(subAgent.worktreePath, ["commit", "-m", "feat: batch feature"]);
      await env.daemon.mergePipeline.executeMerge(subAgent.id, { skipVerify: true, keepWarm: false });

      const pendingBefore = await client.call("taskCard.list", {
        projectId: project.id,
        statuses: ["merged_unreleased"],
      });
      expect(pendingBefore.cards).toHaveLength(1);
      const pendingCardId = pendingBefore.cards[0]!.id;

      // Stub releaseAgentLauncher so we control exact step completion timing
      const launchedProfiles: string[] = [];
      env.daemon.releaseService.setReleaseAgentLauncher(async (ctx) => {
        launchedProfiles.push(ctx.profile.id);
        return { subAgentId: `sa_rel_${ctx.profile.id}` };
      });

      // Trigger sequential multi-channel batch: preview (milestone) -> local (agent) -> public (agent)
      const startRes = await client.call("release.confirm", {
        projectId: project.id,
        profileIds: ["preview", "local", "public"],
      });

      // All 3 R-xxx rows are created upfront; preview settled immediately, local is active packaging, public is queued packaging
      expect(startRes.releases).toHaveLength(3);
      expect(launchedProfiles).toEqual(["local"]);
      expect(startRes.archivedCardIds).toHaveLength(0);

      // Pending card MUST remain merged_unreleased while local & public are still in flight
      const midCards1 = await client.call("taskCard.list", {
        projectId: project.id,
        statuses: ["merged_unreleased"],
      });
      expect(midCards1.cards.map((c) => c.id)).toContain(pendingCardId);

      const relLocal = startRes.releases!.find((r) => r.profileId === "local")!;
      const relPublic = startRes.releases!.find((r) => r.profileId === "public")!;
      expect(relLocal.status).toBe("packaging");
      expect(relPublic.status).toBe("packaging");

      // Finish step 2 (local) -> MUST NOT clear pending card yet, and MUST kick off step 3 (public)
      const afterLocal = env.daemon.releaseService.onReleaseAgentFinished({
        releaseId: relLocal.id,
        subAgentId: "sa_rel_local",
        succeeded: true,
        summaryMd: "Local Full done",
      });
      expect(afterLocal?.release.status).toBe("released");
      expect(afterLocal?.archivedCardIds).toHaveLength(0);

      // Wait for async batch advance to run previewRelease & launch `public`
      const deadline = Date.now() + 5_000;
      while (launchedProfiles.length < 2 && Date.now() < deadline) {
        await Bun.sleep(25);
      }
      expect(launchedProfiles).toEqual(["local", "public"]);

      // Pending card STILL intact after local succeeded because public hasn't finished yet!
      const midCards2 = await client.call("taskCard.list", {
        projectId: project.id,
        statuses: ["merged_unreleased"],
      });
      expect(midCards2.cards.map((c) => c.id)).toContain(pendingCardId);

      // Finish final step 3 (public) -> NOW unified settlement archives the pending card!
      const afterPublic = env.daemon.releaseService.onReleaseAgentFinished({
        releaseId: relPublic.id,
        subAgentId: "sa_rel_public",
        succeeded: true,
        summaryMd: "Public done",
      });
      expect(afterPublic?.release.status).toBe("released");
      expect(afterPublic?.archivedCardIds).toEqual([pendingCardId]);

      const pendingAfter = await client.call("taskCard.list", {
        projectId: project.id,
        statuses: ["merged_unreleased"],
      });
      expect(pendingAfter.cards).toHaveLength(0);

      // Both formal channels advanced their independent watermarks to HEAD
      const updatedProj = (await client.call("project.get", { projectId: project.id })).project;
      const headSha = (await execGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
      expect(updatedProj.releaseProfiles?.find((p) => p.id === "local")?.lastReleaseCommit).toBe(headSha);
      expect(updatedProj.releaseProfiles?.find((p) => p.id === "public")?.lastReleaseCommit).toBe(headSha);
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T83.2: Retrying a failed Worker immediately syncs task_card.status back to running and broadcasts taskCard.updated", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "RetrySyncRepo");
      const { project } = await client.call("project.create", {
        name: "RetrySyncRepo",
        rootPath: repoDir,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "RETRY-1",
        taskTitle: "Sync card on retry",
        specMd: "Test retry task card sync",
        checklist: [{ title: "Verify retry sync" }],
        autoStart: false,
      });

      const projRec = env.daemon.repos.projects.getById(project.id)!;
      const failedSa = env.daemon.repos.subAgents.update(subAgent.id, {
        status: "failed",
        lastErrorMessage: "Simulated CLI crash",
      })!;
      const failedCard = env.daemon.taskCardService.onWorkerStatusMirror({
        project: projRec,
        subAgent: failedSa,
        status: "failed",
        liveSummary: "CLI crashed unexpectedly",
        feedbackMd: "Simulated CLI crash",
      });
      expect(failedCard?.status).toBe("failed");

      const eventsBefore = client.events.length;

      // Execute retry (even without waiting for any worker progress push)
      const retried = await client.call("subagent.retry", {
        subAgentId: subAgent.id,
        autoStart: false,
      });
      expect(retried.subAgent.retryCount).toBe(1);
      expect(retried.subAgent.lastError ?? null).toBeNull();

      // Immediately after RPC returns, task_card in SQLite is ALREADY `running` with stale error cleared!
      const cardsNow = await client.call("taskCard.list", { projectId: project.id });
      const cardNow = cardsNow.cards.find((c) => c.id === failedCard!.id)!;
      expect(cardNow.status).toBe("running");
      expect(cardNow.liveSummary).toBeNull();
      expect(cardNow.feedbackMd).toBeNull();

      // Verify `taskCard.updated` with status `running` was broadcast over WebSocket
      const updatedEv = await client.waitForEvent(
        (ev) => {
          if (ev.type !== "taskCard.updated" || !ev.payload || typeof ev.payload !== "object") {
            return false;
          }
          const card = (ev.payload as { card?: { id?: string; status?: string } }).card;
          return card?.id === failedCard!.id && card?.status === "running";
        },
        3_000,
      );
      expect(client.events.length).toBeGreaterThan(eventsBefore);
      expect(updatedEv.type).toBe("taskCard.updated");
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T83.3: Auto-detect & generate .anna/releases.json on project creation & release.detectProfiles without overwriting user manifest", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      // 1. Project with package.json build/preview/release scripts auto-generates `.anna/releases.json` on creation
      const repoAuto = await createTestGitRepo(env.tempRoot, "AutoDetectPkgRepo");
      writeFileSync(join(repoAuto, "bun.lock"), "", "utf8");
      writeFileSync(
        join(repoAuto, "package.json"),
        JSON.stringify(
          {
            name: "auto-pkg",
            scripts: {
              "build:preview": "echo preview",
              "package:local": "echo local",
              release: "echo public",
            },
          },
          null,
          2,
        ),
        "utf8",
      );

      const created = await client.call("project.create", {
        name: "AutoDetectPkgRepo",
        rootPath: repoAuto,
      });
      expect(created.project.isGitRepo).toBe(true);
      const manifestPath = join(repoAuto, ".anna", "releases.json");
      expect(existsSync(manifestPath)).toBe(true);
      expect(created.project.releaseProfiles?.map((p) => p.id)).toEqual([
        "preview",
        "local",
        "public",
      ]);
      expect(created.project.releaseProfiles?.[0]?.settlesCards).toBe(false);
      expect(created.project.releaseProfiles?.[1]?.packageCmd).toBe("bun run package:local");
      expect(created.project.releaseProfiles?.[2]?.packageCmd).toBe("bun run release");

      // 2. Existing `.anna/releases.json` is NEVER overwritten on create or on-demand `release.detectProfiles`
      const repoCustom = await createTestGitRepo(env.tempRoot, "CustomManifestRepo");
      mkdirSync(join(repoCustom, ".anna"), { recursive: true });
      const customRaw = `${JSON.stringify(
        {
          profiles: [
            { id: "my-custom", name: "自定义通道", mode: "agent", releasePrompt: "Keep me" },
          ],
        },
        null,
        2,
      )}\n`;
      const customManifestPath = join(repoCustom, ".anna", "releases.json");
      writeFileSync(customManifestPath, customRaw, "utf8");
      writeFileSync(
        join(repoCustom, "package.json"),
        JSON.stringify({ name: "custom-pkg", scripts: { build: "echo build" } }),
        "utf8",
      );

      const customProj = (
        await client.call("project.create", {
          name: "CustomManifestRepo",
          rootPath: repoCustom,
        })
      ).project;
      expect(readFileSync(customManifestPath, "utf8")).toBe(customRaw);
      expect(customProj.releaseProfiles?.map((p) => p.id)).toEqual(["my-custom"]);

      const detectExisting = await client.call("release.detectProfiles", {
        projectId: customProj.id,
      });
      expect(detectExisting.created).toBe(false);
      expect(detectExisting.existed).toBe(true);
      expect(readFileSync(customManifestPath, "utf8")).toBe(customRaw);
      expect(detectExisting.profiles.map((p) => p.id)).toEqual(["my-custom"]);

      // 3. Project initially lacking scripts -> later adds Cargo.toml -> on-demand `release.detectProfiles` generates manifest!
      const repoCargo = await createTestGitRepo(env.tempRoot, "OnDemandCargoRepo");
      const cargoProj = (
        await client.call("project.create", {
          name: "OnDemandCargoRepo",
          rootPath: repoCargo,
        })
      ).project;
      expect(existsSync(join(repoCargo, ".anna", "releases.json"))).toBe(false);
      expect(cargoProj.releaseProfiles).toEqual([]);

      writeFileSync(join(repoCargo, "Cargo.toml"), '[package]\nname = "demo"\n', "utf8");
      const detectNow = await client.call("release.detectProfiles", {
        projectId: cargoProj.id,
      });
      expect(detectNow.created).toBe(true);
      expect(detectNow.existed).toBe(false);
      expect(existsSync(join(repoCargo, ".anna", "releases.json"))).toBe(true);
      expect(detectNow.profiles.map((p) => p.id)).toEqual(["release"]);
      expect(detectNow.profiles[0]?.packageCmd).toBe("cargo build --release");
      expect(detectNow.project.releaseProfiles?.map((p) => p.id)).toEqual(["release"]);

      // 4. C-093: Non-Git `dev` folder (with existing non-empty file so auto-init skips) and `ops`/`daily` projects MUST be excluded from `releaseSync`
      const nonGitDir = join(env.tempRoot, "NonGitDevFolder");
      mkdirSync(nonGitDir, { recursive: true });
      writeFileSync(join(nonGitDir, "notes.txt"), "non-git scratch folder\n", "utf8");
      const nonGitDevProj = (
        await client.call("project.create", {
          name: "NonGitDevFolder",
          rootPath: nonGitDir,
          botKind: "dev",
        })
      ).project;
      expect(nonGitDevProj.isGitRepo).toBe(false);
      expect(nonGitDevProj.releaseSync).toBeUndefined();

      const opsGitRepo = await createTestGitRepo(env.tempRoot, "OpsGitProject");
      const opsGitProj = (
        await client.call("project.create", {
          name: "OpsGitProject",
          rootPath: opsGitRepo,
          botKind: "ops",
        })
      ).project;
      expect(opsGitProj.isGitRepo).toBe(true);
      expect(opsGitProj.releaseSync).toBeUndefined();
      // Whereas a real `dev` + `.git` repo ALWAYS surfaces `releaseSync`
      expect(created.project.releaseSync).toBeDefined();
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T83.4: Release script default timeout is 20m (1_200_000ms), profile timeoutMs validates cleanly, and Worker prompt enforces real-time incremental checklist updates", () => {
    expect(DEFAULT_RELEASE_SCRIPT_TIMEOUT_MS).toBe(1_200_000);

    const sanitized = sanitizeReleaseProfiles([
      { id: "fast", name: "Fast", mode: "script", packageCmd: "echo ok", timeoutMs: 45_000 },
      { id: "huge", name: "Huge", mode: "script", packageCmd: "echo ok", timeoutMs: 1_800_000 },
      { id: "bad-low", name: "Too Low", mode: "script", packageCmd: "echo ok", timeoutMs: 500 },
      { id: "bad-high", name: "Too High", mode: "script", packageCmd: "echo ok", timeoutMs: 99_999_999 },
      { id: "bad-neg", name: "Negative", mode: "script", packageCmd: "echo ok", timeoutMs: -1000 },
    ]);
    expect(sanitized.find((p) => p.id === "fast")?.timeoutMs).toBe(45_000);
    expect(sanitized.find((p) => p.id === "huge")?.timeoutMs).toBe(1_800_000);
    expect(sanitized.find((p) => p.id === "bad-low")?.timeoutMs).toBeUndefined();
    expect(sanitized.find((p) => p.id === "bad-high")?.timeoutMs).toBeUndefined();
    expect(sanitized.find((p) => p.id === "bad-neg")?.timeoutMs).toBeUndefined();

    const prompt = buildSubAgentSystemPrompt({
      project: { name: "PROJECT ANNA" } as never,
      subAgent: {
        code: "FE-WORKER",
        branch: "wt/test",
        portOffset: 100,
        isolationMode: "worktree",
        allowedPaths: ["**"],
      } as never,
      globalMemory: [],
    });
    expect(prompt).toContain("逐项实时勾选硬纪律");
    expect(prompt).toContain("严禁全部做完攒到最后");
  });
});
