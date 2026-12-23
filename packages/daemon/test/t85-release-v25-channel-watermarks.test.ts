import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  inferCardAffectedChannels,
  isStrictPathsChannel,
  type ReleaseProfileDTO,
} from "@anna/shared";
import {
  MOBILE_SNAPSHOT_TARGET_BYTES,
  slimWorkspaceSnapshotForMobile,
  snapshotByteSize,
} from "../src/remote/mobile-snapshot.ts";
import {
  loadDeclaredReleaseChannels,
  matchWithBunGlob,
  sha256FileStreaming,
  sniffProjectReleaseChannels,
  writeProjectReleasesManifestV2,
} from "../src/orchestrator/release-manifest.ts";
import { execGit } from "../src/worktree/git.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient } from "./helpers.ts";

describe("T85: ANNA Release V2.5 Multi-Channel Watermarks, 3-Tier Sniffing, Record Gates & Rebase Diff Self-Heal", () => {
  test("T85.1: Multi-channel partial settlement, .anna/releases.json live packageCmd precedence & per-channel exemption", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "AnnaV25Monorepo");
      mkdirSync(join(repoDir, ".anna"), { recursive: true });
      mkdirSync(join(repoDir, "apps", "desktop", "src"), { recursive: true });
      mkdirSync(join(repoDir, "apps", "mobile-demo", "src"), { recursive: true });
      mkdirSync(join(repoDir, "apps", "mobile-demo", "android"), { recursive: true });
      mkdirSync(join(repoDir, "packages", "shared", "src"), { recursive: true });
      mkdirSync(join(repoDir, "apps", "website"), { recursive: true });
      writeFileSync(join(repoDir, "apps", "desktop", "nsh.json"), JSON.stringify({ version: "0.9.4" }), "utf8");
      writeFileSync(join(repoDir, "apps", "mobile-demo", "package.json"), JSON.stringify({ version: "1.3.2" }), "utf8");

      const manifestPath = join(repoDir, ".anna", "releases.json");
      writeFileSync(
        manifestPath,
        JSON.stringify(
          {
            $schema: "anna-releases-v2",
            channels: [
              {
                id: "desktop",
                aliases: ["portable"],
                name: "桌面便携版",
                mode: "milestone",
                kind: "local",
                settlesCards: true,
                paths: ["apps/desktop/**", "packages/shared/**"],
                excludePaths: ["**/*.test.*", "docs/**", "apps/website/**"],
                versionSource: "apps/desktop/nsh.json#version",
              },
              {
                id: "mobile-ota",
                name: "手机热更包",
                mode: "milestone",
                kind: "local",
                settlesCards: true,
                paths: ["apps/mobile-demo/src/**", "packages/shared/**"],
                excludePaths: ["apps/mobile-demo/android/**", "**/*.test.*", "docs/**", "apps/website/**"],
              },
              {
                id: "mobile-apk",
                name: "手机 APK",
                mode: "milestone",
                kind: "public",
                settlesCards: true,
                paths: ["apps/mobile-demo/android/**"],
                excludePaths: ["**/*.test.*", "docs/**", "apps/website/**"],
                versionSource: "apps/mobile-demo/package.json#version",
              },
            ],
          },
          null,
          2,
        ),
        "utf8",
      );
      await execGit(repoDir, ["add", "-A"]);
      await execGit(repoDir, ["commit", "-m", "chore: init V2.5 channels"]);
      const baseSha = (await execGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();

      const { project } = await client.call("project.create", {
        name: "AnnaV25Monorepo",
        rootPath: repoDir,
      });

      // Seed initial watermark for mobile-apk at baseSha so we can later verify `unaffected_behind`
      await client.call("release.record", {
        projectId: project.id,
        channelId: "mobile-apk",
        targetCommit: baseSha,
      });

      // Card C-001 touches packages/shared -> affects desktop + mobile-ota (NOT mobile-apk!)
      const sa1 = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "SHARED-1",
        taskTitle: "Shared protocol update",
        specMd: "Update shared",
        checklist: ["Update shared"],
        autoStart: false,
      });
      mkdirSync(join(sa1.worktreePath, "packages", "shared", "src"), { recursive: true });
      writeFileSync(join(sa1.worktreePath, "packages", "shared", "src", "proto.ts"), "export const v = 2;\n", "utf8");
      await execGit(sa1.worktreePath, ["add", "-A"]);
      await execGit(sa1.worktreePath, ["commit", "-m", "feat: shared proto"]);
      await env.daemon.mergePipeline.executeMerge(sa1.id, { skipVerify: true, keepWarm: false });

      // Card C-002 touches apps/desktop ONLY -> affects desktop only!
      const sa2 = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "DESK-1",
        taskTitle: "Desktop button polish",
        specMd: "Polish desktop",
        checklist: ["Polish desktop"],
        autoStart: false,
      });
      mkdirSync(join(sa2.worktreePath, "apps", "desktop", "src"), { recursive: true });
      writeFileSync(join(sa2.worktreePath, "apps", "desktop", "src", "btn.ts"), "export const btn = 1;\n", "utf8");
      await execGit(sa2.worktreePath, ["add", "-A"]);
      await execGit(sa2.worktreePath, ["commit", "-m", "feat: desktop button"]);
      await env.daemon.mergePipeline.executeMerge(sa2.id, { skipVerify: true, keepWarm: false });

      // Card C-003 touches apps/website ONLY (excluded by ALL formal channels) -> auto-exempt archived!
      const sa3 = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "WEB-1",
        taskTitle: "Website landing copy",
        specMd: "Update landing",
        checklist: ["Update landing"],
        autoStart: false,
      });
      mkdirSync(join(sa3.worktreePath, "apps", "website"), { recursive: true });
      writeFileSync(join(sa3.worktreePath, "apps", "website", "index.html"), "<h1>Hi</h1>\n", "utf8");
      await execGit(sa3.worktreePath, ["add", "-A"]);
      await execGit(sa3.worktreePath, ["commit", "-m", "docs: website copy"]);
      await env.daemon.mergePipeline.executeMerge(sa3.id, { skipVerify: true, keepWarm: false });

      const pendingBefore = env.daemon.repos.taskCards.listMergedUnreleased(project.id);
      expect(pendingBefore).toHaveLength(2);
      const c1 = pendingBefore.find((c) => c.workerCode === "SHARED-1")!;
      const c2 = pendingBefore.find((c) => c.workerCode === "DESK-1")!;
      expect(c1.affectedChannels).toEqual(["desktop", "mobile-ota"]);
      expect(c2.affectedChannels).toEqual(["desktop"]);

      // Verify C-003 auto-archived because apps/website/** is excluded by all formal channels
      const allCards = env.daemon.repos.taskCards.list({ projectId: project.id });
      const c3 = allCards.find((c) => c.workerCode === "WEB-1")!;
      expect(c3.status).toBe("archived");

      // Check sync states BEFORE releasing desktop: mobile-apk MUST be `unaffected_behind` (zero false amber!)
      const projBeforeDesktop = (await client.call("project.get", { projectId: project.id })).project;
      const syncBefore = projBeforeDesktop.releaseSync!;
      expect(syncBefore.channels.find((c) => c.id === "desktop")?.behindCards).toBe(2);
      expect(syncBefore.channels.find((c) => c.id === "desktop")?.version).toBe("0.9.4");
      expect(syncBefore.channels.find((c) => c.id === "mobile-ota")?.behindCards).toBe(1);
      const apkBefore = syncBefore.channels.find((c) => c.id === "mobile-apk")!;
      expect(apkBefore.state).toBe("unaffected_behind");
      expect(apkBefore.behindCards).toBe(0);
      expect(apkBefore.behindCommits).toBeGreaterThanOrEqual(2);

      // Release `desktop` ONLY -> C-002 MUST archive, C-001 MUST stay merged_unreleased waiting for mobile-ota!
      const deskRel = await client.call("release.confirm", {
        projectId: project.id,
        profileId: "desktop",
      });
      expect(deskRel.release.status).toBe("released");
      expect(deskRel.release.version).toBe("0.9.4");
      expect(deskRel.archivedCardIds).toEqual([c2.id]);

      const pendingAfterDesktop = env.daemon.repos.taskCards.listMergedUnreleased(project.id);
      expect(pendingAfterDesktop.map((c) => c.id)).toEqual([c1.id]);
      expect(pendingAfterDesktop[0]!.releasedChannels).toEqual(["desktop"]);
      expect(pendingAfterDesktop[0]!.channelReleases?.desktop?.releaseCode).toBe(deskRel.release.code);

      // Verify releaseSync after desktop release: desktop=synced(0), mobile-ota=never_released(behindCards=1), mobile-apk=unaffected_behind(0)
      const projAfterDesktop = (await client.call("project.get", { projectId: project.id })).project;
      expect(projAfterDesktop.releaseSync?.channels.find((c) => c.id === "desktop")?.state).toBe("synced");
      expect(projAfterDesktop.releaseSync?.channels.find((c) => c.id === "desktop")?.behindCards).toBe(0);
      expect(projAfterDesktop.releaseSync?.channels.find((c) => c.id === "mobile-ota")?.behindCards).toBe(1);
      expect(projAfterDesktop.releaseSync?.channels.find((c) => c.id === "mobile-apk")?.state).toBe("unaffected_behind");

      // Verify editing packageCmd in `.anna/releases.json` takes effect immediately (NOT shadowed by DB watermark!)
      const rawManifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
        channels: Array<Record<string, unknown>>;
      };
      rawManifest.channels[0]!.packageCmd = "echo updated-desktop-cmd";
      writeFileSync(manifestPath, JSON.stringify(rawManifest, null, 2), "utf8");
      const projAfterEdit = (await client.call("project.get", { projectId: project.id })).project;
      expect(projAfterEdit.releaseProfiles?.find((p) => p.id === "desktop")?.packageCmd).toBe(
        "echo updated-desktop-cmd",
      );

      // Per-channel exemption on C-001 for `mobile-ota` -> since desktop was already released, C-001 settles to `released`!
      const exemptRes = await client.call("taskCard.exempt", {
        cardId: c1.id,
        channels: ["mobile-ota"],
        reason: "No mobile OTA needed for this change",
      });
      expect(exemptRes.card.status).toBe("released");
      expect(exemptRes.card.exemptedChannels).toContain("mobile-ota");
      expect(env.daemon.repos.taskCards.listMergedUnreleased(project.id)).toHaveLength(0);
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T85.2: Three-tier zero-config discovery (default fallback -> 6-category sniff + Git Tag baseline -> organic growth)", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      // 1) Pure 6-category read-only sniffer unit verification
      const pluginRepo = await createTestGitRepo(env.tempRoot, "SniffPluginRepo");
      writeFileSync(
        join(pluginRepo, "anna-plugin.json"),
        JSON.stringify({ id: "anna.mathfield", name: "MathField", version: "0.2.0" }),
        "utf8",
      );
      mkdirSync(join(pluginRepo, "scripts"), { recursive: true });
      writeFileSync(join(pluginRepo, "scripts", "pack-plugin.ts"), "console.log('pack');\n", "utf8");
      const pluginSniff = sniffProjectReleaseChannels(pluginRepo);
      expect(pluginSniff.map((c) => c.id)).toEqual(["local-plugin", "public-plugin"]);
      expect(pluginSniff[0]!.artifactPaths).toEqual(["~/.anna/plugins/anna.mathfield/anna-plugin.json"]);

      const crossRepo = await createTestGitRepo(env.tempRoot, "SniffCrossRepo");
      mkdirSync(join(crossRepo, "src-tauri"), { recursive: true });
      mkdirSync(join(crossRepo, "scripts"), { recursive: true });
      writeFileSync(join(crossRepo, "src-tauri", "tauri.conf.json"), JSON.stringify({ version: "2.1.0" }), "utf8");
      writeFileSync(join(crossRepo, "scripts", "package_mac.sh"), "#!/bin/sh\n", "utf8");
      const crossSniff = sniffProjectReleaseChannels(crossRepo);
      expect(crossSniff.map((c) => c.id)).toEqual(["win-local", "win-public", "mac-public"]);
      expect(crossSniff.find((c) => c.id === "mac-public")?.mode).toBe(
        process.platform === "darwin" ? "script" : "record",
      );

      // 2) Tier-1 fallback `default` -> Tier-2 `sniff` & `applySniff` with Git Tag anchoring
      const legacyRepo = await createTestGitRepo(env.tempRoot, "MidFlightLegacyRepo");
      await execGit(legacyRepo, ["tag", "v1.4.0"]);
      const tagSha = (await execGit(legacyRepo, ["rev-parse", "HEAD"])).stdout.trim();

      const { project } = await client.call("project.create", {
        name: "MidFlightLegacyRepo",
        rootPath: legacyRepo,
      });
      // Initially no manifest -> Tier-1 virtual `default` in releaseSync
      expect(project.releaseSync?.hasManifest).toBe(false);
      expect(project.releaseSync?.channels.map((c) => c.id)).toEqual(["default"]);

      // Now repo gains Capacitor + nsh multi-channel structure (imported mid-flight without manifest)
      mkdirSync(join(legacyRepo, "apps", "desktop"), { recursive: true });
      mkdirSync(join(legacyRepo, "apps", "mobile-demo", "android"), { recursive: true });
      writeFileSync(join(legacyRepo, "apps", "desktop", "nsh.json"), JSON.stringify({ version: "1.4.1" }), "utf8");
      writeFileSync(join(legacyRepo, "apps", "mobile-demo", "capacitor.config.ts"), "export default {};\n", "utf8");
      writeFileSync(
        join(legacyRepo, "apps", "mobile-demo", "package.json"),
        JSON.stringify({ version: "1.4.1", scripts: { "bundle:ota": "echo ota", "android:apk": "echo apk" } }),
        "utf8",
      );

      const sniffRes = await client.call("release.sniff", { projectId: project.id });
      expect(sniffRes.hasManifest).toBe(false);
      expect(sniffRes.recommended).toBe(true);
      expect(sniffRes.channels.map((c) => c.id)).toEqual(["desktop", "mobile-ota", "mobile-apk"]);
      // Pure read-only: manifest still does NOT exist until user confirms!
      expect(existsSync(join(legacyRepo, ".anna", "releases.json"))).toBe(false);

      // Confirm via release.applySniff -> writes V2 manifest & seeds watermarks from Git Tag `v1.4.0`!
      const applied = await client.call("release.applySniff", { projectId: project.id });
      expect(applied.created).toBe(true);
      expect(applied.seededWatermarks).toBe(3);
      expect(existsSync(join(legacyRepo, ".anna", "releases.json"))).toBe(true);
      const deskWm = env.daemon.repos.releaseChannels.get(project.id, "desktop")!;
      expect(deskWm.lastReleaseCommit).toBe(tagSha);
      expect(deskWm.version).toBe("1.4.0");

      // 3) Tier-3 Organic Growth: record on an undeclared channel `mac-public` auto-grows & retires fallback `default`
      const organicRepo = await createTestGitRepo(env.tempRoot, "OrganicGrowthRepo");
      const { project: orgProj } = await client.call("project.create", {
        name: "OrganicGrowthRepo",
        rootPath: organicRepo,
      });
      // Seed fallback `default` first
      env.daemon.repos.releaseChannels.upsert({
        projectId: orgProj.id,
        channelId: "default",
        displayName: "默认版本",
        mode: "milestone",
        source: "fallback",
      });
      const validSha = "a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0";
      const recOrganic = await client.call("release.record", {
        projectId: orgProj.id,
        channelId: "mac-public",
        channelName: "Mac 公开版 (.dmg)",
        version: "2.0.0",
        remoteArtifacts: [
          { path: "/Users/build/App-2.0.0.dmg", sha256: validSha, sizeBytes: 42_000_000, host: "mac-mini" },
        ],
      });
      expect(recOrganic.release.status).toBe("released");
      expect(recOrganic.release.settlementKind).toBe("record");
      expect(recOrganic.release.version).toBe("2.0.0");
      expect(recOrganic.release.artifacts[0]?.reason).toBe("remote:mac-mini");
      const macRow = env.daemon.repos.releaseChannels.get(orgProj.id, "mac-public")!;
      expect(macRow.source).toBe("organic");
      expect(macRow.version).toBe("2.0.0");
      const defaultRow = env.daemon.repos.releaseChannels.get(orgProj.id, "default")!;
      expect(defaultRow.retiredAt).not.toBeNull();
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T85.3: release.record triple anti-hallucination verification gates (streaming SHA-256, ~/.anna/plugins, remote digest & unmerged commit rejection)", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "RecordGatesRepo");
      const { project } = await client.call("project.create", {
        name: "RecordGatesRepo",
        rootPath: repoDir,
      });

      // Spawn a worktree worker with an UNMERGED commit
      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-GATE",
        taskTitle: "Unmerged feature",
        specMd: "Test",
        checklist: ["Test"],
        autoStart: false,
      });
      writeFileSync(join(sa.worktreePath, "unmerged.ts"), "export const x = 1;\n", "utf8");
      await execGit(sa.worktreePath, ["add", "-A"]);
      await execGit(sa.worktreePath, ["commit", "-m", "feat: unmerged"]);
      const unmergedSha = (await execGit(sa.worktreePath, ["rev-parse", "HEAD"])).stdout.trim();

      // Gate 1 rejection: unmerged worktree commit MUST be rejected
      await expect(
        client.call("release.record", {
          projectId: project.id,
          channelId: "local-plugin",
          targetCommit: unmergedSha,
          remoteArtifacts: [
            {
              path: "dist/out.bin",
              sha256: "1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef",
              sizeBytes: 100,
            },
          ],
        }),
      ).rejects.toThrow(/not reachable on integration branch/i);

      // Gate 2 rejection: missing artifact
      await expect(
        client.call("release.record", {
          projectId: project.id,
          channelId: "local-plugin",
          artifactPaths: ["dist/does-not-exist.bin"],
        }),
      ).rejects.toThrow(/Artifact not found/i);

      // Gate 2 rejection: empty 0-byte artifact
      mkdirSync(join(repoDir, "dist"), { recursive: true });
      writeFileSync(join(repoDir, "dist", "empty.bin"), "", "utf8");
      await expect(
        client.call("release.record", {
          projectId: project.id,
          channelId: "local-plugin",
          artifactPaths: ["dist/empty.bin"],
        }),
      ).rejects.toThrow(/missing or empty/i);

      // Gate 2 rejection: trivial fake all-zero SHA-256 remote artifact
      await expect(
        client.call("release.record", {
          projectId: project.id,
          channelId: "mac-public",
          remoteArtifacts: [
            { path: "App.dmg", sha256: "0".repeat(64), sizeBytes: 1024 },
          ],
        }),
      ).rejects.toThrow(/invalid or trivial SHA-256/i);

      // Gate 2 PASS: installed plugin directory under ~/.anna/plugins/<id> (expands to env.daemon.paths.annaHome!)
      const pluginInstallDir = join(env.daemon.paths.pluginsDir, "anna.sketchfield");
      mkdirSync(join(pluginInstallDir, "dist"), { recursive: true });
      writeFileSync(
        join(pluginInstallDir, "anna-plugin.json"),
        JSON.stringify({
          id: "anna.sketchfield",
          name: "SketchField",
          version: "0.3.5",
          entry: { module: "dist/index.js" },
        }),
        "utf8",
      );
      // Write a >2 MiB payload to exercise multi-chunk 1 MiB streaming SHA-256
      const bigContent = Buffer.alloc(2.2 * 1024 * 1024, 0x41);
      const modulePath = join(pluginInstallDir, "dist", "index.js");
      writeFileSync(modulePath, bigContent);
      const expectedDigest = sha256FileStreaming(modulePath);

      const recPlugin = await client.call("release.record", {
        projectId: project.id,
        channelId: "local-plugin",
        artifactPaths: ["~/.anna/plugins/anna.sketchfield"],
      });
      expect(recPlugin.release.status).toBe("released");
      expect(recPlugin.release.version).toBe("0.3.5");
      expect(recPlugin.release.artifacts[0]?.sha256).toBe(expectedDigest.sha256);
      expect(recPlugin.release.artifacts[0]?.sizeBytes).toBe(bigContent.byteLength);
      expect(recPlugin.release.artifacts[0]?.reason).toBe("plugin:anna.sketchfield");
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T85.4: C-041 Rebase Diff baseline self-heal (zero upstream +500-line inflation on computeDiff & merge)", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "RebaseDiffRepo");
      const { project } = await client.call("project.create", {
        name: "RebaseDiffRepo",
        rootPath: repoDir,
      });

      // Spawn Worker at commit A with allowedPaths scoped ONLY to `skill.ts`
      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "SKILL-1",
        taskTitle: "Add small skill helper",
        specMd: "Add 15 lines in skill.ts",
        allowedPaths: ["skill.ts"],
        checklist: ["Add skill helper"],
        autoStart: false,
      });

      // Meanwhile, upstream merges +500 lines (`upstream.ts`) onto `main` (commit B)
      const upstreamLines = Array.from({ length: 500 }, (_, i) => `export const up_${i} = ${i};`).join("\n") + "\n";
      writeFileSync(join(repoDir, "upstream.ts"), upstreamLines, "utf8");
      await execGit(repoDir, ["add", "upstream.ts"]);
      await execGit(repoDir, ["commit", "-m", "feat: large upstream change (+500)"]);
      const mainB = (await execGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();

      // Worker writes ONLY +15 lines in `skill.ts` and rebases onto new `main` (commit B)
      const workerLines = Array.from({ length: 15 }, (_, i) => `export const sk_${i} = ${i};`).join("\n") + "\n";
      writeFileSync(join(sa.worktreePath, "skill.ts"), workerLines, "utf8");
      await execGit(sa.worktreePath, ["add", "skill.ts"]);
      await execGit(sa.worktreePath, ["commit", "-m", "feat: add skill helper (+15)"]);
      await execGit(sa.worktreePath, ["rebase", project.integrationBranch]);

      // 1) computeDiff MUST self-heal baseCommit to mainB and report EXACTLY +15 lines (NOT +515!) and 0 scope violations!
      const diffRes = await env.daemon.diffService.computeDiff(sa.id);
      expect(diffRes.baseCommit).toBe(mainB);
      expect(diffRes.stats.add).toBe(15);
      expect(diffRes.stats.del).toBe(0);
      expect(diffRes.files.map((f) => f.filePath)).toEqual(["skill.ts"]);
      expect(diffRes.scopeViolations).toEqual([]);

      // 2) Merge into main -> TaskCardDTO MUST record exact baseCommit=mainB, diffAdd=15, changedFiles=["skill.ts"]
      await env.daemon.mergePipeline.executeMerge(sa.id, { skipVerify: true, keepWarm: false });
      const mergedCards = env.daemon.repos.taskCards.listMergedUnreleased(project.id);
      expect(mergedCards).toHaveLength(1);
      const card = mergedCards[0]!;
      expect(card.baseCommit).toBe(mainB);
      expect(card.diffAdd).toBe(15);
      expect(card.diffDel).toBe(0);
      expect(card.changedFiles).toEqual(["skill.ts"]);

      // 3) Viewing sealed card diff via explicit commitSha replays exact complete patch using card.baseCommit
      const sealedDiff = await env.daemon.diffService.computeDiff(sa.id, 3, card.mergedCommit!);
      expect(sealedDiff.stats.add).toBe(15);
      expect(sealedDiff.files.map((f) => f.filePath)).toEqual(["skill.ts"]);
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T85.5: Mobile E2EE Relay snapshot retains releaseSync for 8 multi-channel projects well under 200 KiB budget", () => {
    const projects = Array.from({ length: 8 }, (_, idx) => ({
      id: `proj_${idx}`,
      name: `Project ${idx}`,
      slug: `proj-${idx}`,
      handle: `proj-${idx}`,
      rootPath: `/repo/proj-${idx}`,
      defaultBranch: "main",
      integrationBranch: "main",
      botKind: "dev" as const,
      groupId: null,
      avatarId: null,
      systemPrompt: null,
      modelConfig: null,
      color: "#5E81AC",
      logoPath: null,
      logoUrl: null,
      orchestratorCli: "antigravity" as const,
      orchestratorStatus: "idle" as const,
      verifyCmd: null,
      setupHookCmd: null,
      teardownHookCmd: null,
      memoryVersion: 1,
      stallCount: 0,
      costSpentUsd: 0,
      costBudgetUsd: 0,
      status: "active" as const,
      archived: false,
      pendingDecisionsCount: 0,
      subAgents: [],
      activeMeetingId: null,
      releaseSync: {
        headCommit: "9dedb32abcdef1234567890abcdef1234567890ab",
        hasManifest: true,
        sniffAvailable: false,
        channels: [
          {
            id: "desktop",
            name: "桌面便携版",
            mode: "script" as const,
            kind: "local" as const,
            source: "declared" as const,
            version: "0.9.4",
            lastReleaseCode: "R-012",
            lastReleaseCommit: "9dedb32abcdef1234567890abcdef1234567890ab",
            lastReleasedAt: Date.now(),
            behindCards: 0,
            behindCommits: 0,
            untrackedAffectingCommits: 0,
            state: "synced" as const,
          },
          {
            id: "mobile-ota",
            name: "手机热更包",
            mode: "script" as const,
            kind: "local" as const,
            source: "declared" as const,
            version: "1.3.2-ota4",
            lastReleaseCode: "R-011",
            lastReleaseCommit: "59c2ac4abcdef1234567890abcdef1234567890ab",
            lastReleasedAt: Date.now() - 3600_000,
            behindCards: 1,
            behindCommits: 2,
            untrackedAffectingCommits: 0,
            state: "behind" as const,
          },
          {
            id: "mobile-apk",
            name: "手机 APK",
            mode: "script" as const,
            kind: "public" as const,
            source: "declared" as const,
            version: "1.3.2 (9)",
            lastReleaseCode: "R-008",
            lastReleaseCommit: "e2f1735abcdef1234567890abcdef1234567890ab",
            lastReleasedAt: Date.now() - 86400_000,
            behindCards: 0,
            behindCommits: 5,
            untrackedAffectingCommits: 0,
            state: "unaffected_behind" as const,
          },
        ],
      },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }));

    const slim = slimWorkspaceSnapshotForMobile({
      systemState: {
        schemaVersion: 10,
        annaCliDriver: "antigravity",
        annaExternalSid: null,
        annaStatus: "idle",
        defaultCliDriver: "antigravity",
        permissionMode: "bypass",
        annaBotSettings: {
          cli: "antigravity",
          modelId: "gemini-4-neon",
          thinking: "high",
          contextWindow: "200k",
          fastMode: false,
          systemPrompt: "",
          permissionMode: "bypass",
        },
        breakerActive: false,
        globalMemoryVersion: 1,
        preferredIde: "vscode",
        theme: "dark",
        updatedAt: Date.now(),
      },
      cliSupply: [],
      projects,
      botGroups: [],
      globalMemory: [],
      pendingDecisions: [],
      recentAnnaMessages: [],
      projectRecentMessages: {},
    });

    expect(slim.projects).toHaveLength(8);
    expect(slim.projects[0]?.releaseSync?.headCommit).toBe("9dedb32a");
    expect(slim.projects[0]?.releaseSync?.channels).toHaveLength(3);
    expect(snapshotByteSize(slim)).toBeLessThan(MOBILE_SNAPSHOT_TARGET_BYTES);
    // 8 projects * 3 channels releaseSync overhead alone should be ~4-5 KiB
    const syncBytes = Buffer.byteLength(
      JSON.stringify(slim.projects.map((p) => p.releaseSync)),
      "utf8",
    );
    expect(syncBytes).toBeLessThan(8 * 1024);
  });

  test("T85.6: C-065 local artifact commit auto-reconciliation (dist/portable-ready build-meta.json & custom artifactPaths) + stale/unmerged safety guards", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    const writePortableFiles = (dir: string, buildCommit: string) => {
      const nshDir = join(dir, "nsh");
      mkdirSync(nshDir, { recursive: true });
      writeFileSync(join(dir, "ANNA.exe"), "fake-portable-exe", "utf8");
      writeFileSync(join(nshDir, "nsh.exe"), "fake-nsh-exe", "utf8");
      writeFileSync(join(nshDir, "bun.exe"), "fake-bun-exe", "utf8");
      writeFileSync(join(nshDir, "annad.js"), "console.log('annad');\n", "utf8");
      writeFileSync(join(nshDir, "App.tsx"), "export default () => null;\n", "utf8");
      writeFileSync(
        join(nshDir, "build-meta.json"),
        JSON.stringify({ buildCommit, builtAt: new Date().toISOString() }, null, 2),
        "utf8",
      );
    };

    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "AutoArtifactReconcileRepo");
      mkdirSync(join(repoDir, ".anna"), { recursive: true });
      mkdirSync(join(repoDir, "apps", "desktop", "src"), { recursive: true });
      mkdirSync(join(repoDir, "apps", "mobile-demo", "src"), { recursive: true });
      mkdirSync(join(repoDir, "packages", "shared", "src"), { recursive: true });
      writeFileSync(join(repoDir, "apps", "desktop", "nsh.json"), JSON.stringify({ version: "0.9.9" }), "utf8");
      writeFileSync(
        join(repoDir, ".anna", "releases.json"),
        JSON.stringify(
          {
            $schema: "anna-releases-v2",
            channels: [
              {
                id: "desktop",
                aliases: ["portable"],
                name: "桌面便携版",
                description: "电脑端主程序",
                mode: "script",
                kind: "local",
                settlesCards: true,
                paths: ["apps/desktop/**", "packages/shared/**"],
                excludePaths: ["**/*.test.*", "docs/**"],
                versionSource: "apps/desktop/nsh.json#version",
                artifactPaths: [
                  "dist/portable-ready/ANNA.exe",
                  "dist/portable-ready/nsh/build-meta.json",
                ],
              },
              {
                id: "mobile-ota",
                name: "手机热更包",
                description: "手机端免重装热更",
                mode: "script",
                kind: "local",
                settlesCards: true,
                paths: ["apps/mobile-demo/src/**", "packages/shared/**"],
                excludePaths: ["**/*.test.*", "docs/**"],
                versionSource: "dist/mobile/version.json#webBundleVersion",
                artifactPaths: ["dist/mobile/web-bundle.zip", "dist/mobile/version.json"],
              },
            ],
          },
          null,
          2,
        ),
        "utf8",
      );
      await execGit(repoDir, ["add", "-A"]);
      await execGit(repoDir, ["commit", "-m", "chore: setup releases manifest with descriptions"]);
      const baseSha = (await execGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();

      const { project } = await client.call("project.create", {
        name: "AutoArtifactReconcileRepo",
        rootPath: repoDir,
      });

      // Seed both watermarks at baseSha
      env.daemon.repos.releaseChannels.upsert({
        projectId: project.id,
        channelId: "desktop",
        displayName: "桌面便携版",
        mode: "script",
        kind: "local",
        source: "declared",
        version: "0.9.8",
        lastReleaseCommit: baseSha,
        lastReleasedAt: Date.now() - 60_000,
      });
      env.daemon.repos.releaseChannels.upsert({
        projectId: project.id,
        channelId: "mobile-ota",
        displayName: "手机热更包",
        mode: "script",
        kind: "local",
        source: "declared",
        version: "0.9.8-ota0",
        lastReleaseCommit: baseSha,
        lastReleasedAt: Date.now() - 60_000,
      });

      // Merge C-001 (desktop-only) and C-002 (desktop + mobile-ota)
      const sa1 = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-DESK",
        taskTitle: "桌面端发版台去噪",
        specMd: "Desktop only",
        checklist: ["Done"],
        autoStart: false,
      });
      mkdirSync(join(sa1.worktreePath, "apps", "desktop", "src"), { recursive: true });
      writeFileSync(join(sa1.worktreePath, "apps", "desktop", "src", "view.ts"), "export const v = 1;\n", "utf8");
      await execGit(sa1.worktreePath, ["add", "-A"]);
      await execGit(sa1.worktreePath, ["commit", "-m", "feat: desktop view"]);
      await env.daemon.mergePipeline.executeMerge(sa1.id, { skipVerify: true, keepWarm: false });

      const sa2 = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-SHARED",
        taskTitle: "共享协议描述字段",
        specMd: "Shared",
        checklist: ["Done"],
        autoStart: false,
      });
      mkdirSync(join(sa2.worktreePath, "packages", "shared", "src"), { recursive: true });
      writeFileSync(join(sa2.worktreePath, "packages", "shared", "src", "desc.ts"), "export const d = 1;\n", "utf8");
      await execGit(sa2.worktreePath, ["add", "-A"]);
      await execGit(sa2.worktreePath, ["commit", "-m", "feat: shared desc"]);
      await env.daemon.mergePipeline.executeMerge(sa2.id, { skipVerify: true, keepWarm: false });

      const headSha = (await execGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
      const headShort = (await execGit(repoDir, ["rev-parse", "--short", "HEAD"])).stdout.trim();

      // Verify descriptions flow into releaseProfiles & releaseSync and both channels are behind
      const beforeProj = (await client.call("project.get", { projectId: project.id })).project;
      expect(beforeProj.releaseProfiles?.find((p) => p.id === "desktop")?.description).toBe("电脑端主程序");
      expect(beforeProj.releaseSync?.channels.find((c) => c.id === "desktop")?.description).toBe("电脑端主程序");
      expect(beforeProj.releaseSync?.channels.find((c) => c.id === "desktop")?.state).toBe("behind");
      expect(beforeProj.releaseSync?.channels.find((c) => c.id === "desktop")?.behindCards).toBe(2);
      expect(beforeProj.releaseSync?.channels.find((c) => c.id === "mobile-ota")?.behindCards).toBe(1);

      // Guard 1: Unmerged worktree commit in build-meta.json MUST NOT falsely advance watermark
      const saUnmerged = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-UNMERGED",
        taskTitle: "Unmerged work",
        specMd: "Unmerged",
        checklist: ["Pending"],
        autoStart: false,
      });
      mkdirSync(join(saUnmerged.worktreePath, "apps", "desktop", "src"), { recursive: true });
      writeFileSync(join(saUnmerged.worktreePath, "apps", "desktop", "src", "unmerged.ts"), "export const u = 1;\n", "utf8");
      await execGit(saUnmerged.worktreePath, ["add", "-A"]);
      await execGit(saUnmerged.worktreePath, ["commit", "-m", "wip: unmerged"]);
      const unmergedSha = (await execGit(saUnmerged.worktreePath, ["rev-parse", "HEAD"])).stdout.trim();
      writePortableFiles(join(repoDir, "dist", "portable-ready"), unmergedSha);

      const afterUnmerged = (await client.call("project.get", { projectId: project.id })).project;
      expect(afterUnmerged.releaseSync?.channels.find((c) => c.id === "desktop")?.state).toBe("behind");
      expect(afterUnmerged.releaseSync?.channels.find((c) => c.id === "desktop")?.lastReleaseCommit).toBe(baseSha);

      // Real manual portable build at HEAD (short SHA) -> auto-advances `desktop` watermark & settles desktop-only C-001!
      writePortableFiles(join(repoDir, "dist", "portable-ready"), headShort);
      const afterPortable = (await client.call("project.get", { projectId: project.id })).project;
      const deskSync = afterPortable.releaseSync?.channels.find((c) => c.id === "desktop");
      expect(deskSync?.state).toBe("synced");
      expect(deskSync?.behindCards).toBe(0);
      expect(deskSync?.lastReleaseCommit).toBe(headSha);
      expect(deskSync?.version).toBe("0.9.9");
      // Desktop-only card C-001 is now released; shared card C-002 stays merged_unreleased ONLY for mobile-ota
      const remainingPending = env.daemon.repos.taskCards.listMergedUnreleased(project.id);
      expect(remainingPending).toHaveLength(1);
      expect(remainingPending[0]!.workerCode).toBe("W-SHARED");
      expect(remainingPending[0]!.releasedChannels).toContain("desktop");

      // Guard 2: Writing an OLDER commit (baseSha) into build-meta.json MUST NOT regress desktop watermark!
      writePortableFiles(join(repoDir, "dist", "portable-ready"), baseSha);
      const afterStale = (await client.call("project.get", { projectId: project.id })).project;
      expect(afterStale.releaseSync?.channels.find((c) => c.id === "desktop")?.lastReleaseCommit).toBe(headSha);
      expect(afterStale.releaseSync?.channels.find((c) => c.id === "desktop")?.state).toBe("synced");

      // Manual mobile-ota artifact manifest with `webBundleCommit` -> auto-advances `mobile-ota` & settles C-002!
      const mobileDistDir = join(repoDir, "dist", "mobile");
      mkdirSync(mobileDistDir, { recursive: true });
      writeFileSync(join(mobileDistDir, "web-bundle.zip"), "fake-zip-payload", "utf8");
      writeFileSync(
        join(mobileDistDir, "version.json"),
        JSON.stringify(
          {
            webBundleVersion: "0.9.9-ota2",
            webBundleCommit: headSha,
            webBundleBuiltAt: new Date().toISOString(),
          },
          null,
          2,
        ),
        "utf8",
      );
      const afterMobile = (await client.call("project.get", { projectId: project.id })).project;
      const otaSync = afterMobile.releaseSync?.channels.find((c) => c.id === "mobile-ota");
      expect(otaSync?.state).toBe("synced");
      expect(otaSync?.behindCards).toBe(0);
      expect(otaSync?.version).toBe("0.9.9-ota2");
      expect(env.daemon.repos.taskCards.listMergedUnreleased(project.id)).toHaveLength(0);
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T85.7: C-065 release.skipChannel atomically exempts channel cards & advances watermark without fake release", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "SkipChannelRepo");
      mkdirSync(join(repoDir, ".anna"), { recursive: true });
      mkdirSync(join(repoDir, "apps", "desktop", "src"), { recursive: true });
      mkdirSync(join(repoDir, "apps", "mobile-demo", "android"), { recursive: true });
      mkdirSync(join(repoDir, "packages", "shared", "src"), { recursive: true });
      writeFileSync(
        join(repoDir, ".anna", "releases.json"),
        JSON.stringify(
          {
            $schema: "anna-releases-v2",
            channels: [
              {
                id: "desktop",
                name: "桌面便携版",
                mode: "milestone",
                kind: "local",
                settlesCards: true,
                paths: ["apps/desktop/**", "packages/shared/**"],
              },
              {
                id: "mobile-apk",
                name: "手机 APK",
                mode: "milestone",
                kind: "public",
                settlesCards: true,
                paths: ["apps/mobile-demo/android/**", "packages/shared/**"],
              },
            ],
          },
          null,
          2,
        ),
        "utf8",
      );
      await execGit(repoDir, ["add", "-A"]);
      await execGit(repoDir, ["commit", "-m", "chore: init skip repo"]);
      const baseSha = (await execGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();

      const { project } = await client.call("project.create", {
        name: "SkipChannelRepo",
        rootPath: repoDir,
      });

      // Seed both at baseSha
      await client.call("release.record", { projectId: project.id, channelId: "desktop", targetCommit: baseSha });
      await client.call("release.record", { projectId: project.id, channelId: "mobile-apk", targetCommit: baseSha });
      const releasesBefore = (await client.call("release.list", { projectId: project.id })).releases.length;

      // 1) Card affecting BOTH desktop + mobile-apk
      const sa1 = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-BOTH",
        taskTitle: "共享协议调整",
        specMd: "Both",
        checklist: ["Done"],
        autoStart: false,
      });
      mkdirSync(join(sa1.worktreePath, "packages", "shared", "src"), { recursive: true });
      writeFileSync(join(sa1.worktreePath, "packages", "shared", "src", "both.ts"), "export const b = 1;\n", "utf8");
      await execGit(sa1.worktreePath, ["add", "-A"]);
      await execGit(sa1.worktreePath, ["commit", "-m", "feat: shared both"]);
      await env.daemon.mergePipeline.executeMerge(sa1.id, { skipVerify: true, keepWarm: false });

      // 2) Card affecting mobile-apk ONLY
      const sa2 = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-APK",
        taskTitle: "安卓权限微调",
        specMd: "Apk only",
        checklist: ["Done"],
        autoStart: false,
      });
      mkdirSync(join(sa2.worktreePath, "apps", "mobile-demo", "android"), { recursive: true });
      writeFileSync(join(sa2.worktreePath, "apps", "mobile-demo", "android", "build.gradle"), "// bump\n", "utf8");
      await execGit(sa2.worktreePath, ["add", "-A"]);
      await execGit(sa2.worktreePath, ["commit", "-m", "feat: android gradle"]);
      await env.daemon.mergePipeline.executeMerge(sa2.id, { skipVerify: true, keepWarm: false });

      // 3) Untracked direct commit on main touching android
      writeFileSync(join(repoDir, "apps", "mobile-demo", "android", "direct.txt"), "direct\n", "utf8");
      await execGit(repoDir, ["add", "-A"]);
      await execGit(repoDir, ["commit", "-m", "chore: direct android tweak"]);
      const headSha = (await execGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();

      // Skip `mobile-apk` via RPC
      const skipRes = await client.call("release.skipChannel", {
        projectId: project.id,
        channelId: "mobile-apk",
      });
      expect(skipRes.channelId).toBe("mobile-apk");
      expect(skipRes.skippedCommit).toBe(headSha);
      expect(skipRes.exemptedCardIds).toHaveLength(2);
      expect(skipRes.channel?.state).toBe("synced");
      expect(skipRes.channel?.behindCards).toBe(0);
      expect(skipRes.channel?.untrackedAffectingCommits).toBe(0);

      // Must NOT have invented a fake R-xxx release
      const releasesAfter = (await client.call("release.list", { projectId: project.id })).releases.length;
      expect(releasesAfter).toBe(releasesBefore);

      // APK-only card archived; shared card stays merged_unreleased waiting ONLY for desktop!
      const pending = env.daemon.repos.taskCards.listMergedUnreleased(project.id);
      expect(pending).toHaveLength(1);
      expect(pending[0]!.workerCode).toBe("W-BOTH");
      expect(pending[0]!.exemptedChannels).toContain("mobile-apk");
      expect(skipRes.project?.releaseSync?.channels.find((c) => c.id === "desktop")?.state).toBe("behind");
      expect(skipRes.project?.releaseSync?.channels.find((c) => c.id === "desktop")?.behindCards).toBe(1);
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T85.8 (C-098): anna-releases-v2 strictPaths & no-diffusion rules (C-094 / C-086 / native gradle) + mobile sniff templates", async () => {
    const repoRoot = resolve(import.meta.dir, "..", "..", "..");
    const rootChannels = loadDeclaredReleaseChannels(repoRoot);
    const rootApk = rootChannels.find((c) => c.id === "mobile-apk");
    expect(rootApk).toBeDefined();
    expect(rootApk?.strictPaths).toBe(true);
    expect(isStrictPathsChannel(rootApk)).toBe(true);

    // 1) C-094 scenario: apps/desktop/** + scripts/launch-showcase.ps1 -> ONLY desktop & public, NEVER mobile-apk or mobile-ota
    const c094 = inferCardAffectedChannels(
      rootChannels,
      ["apps/desktop/src/App.tsx", "scripts/launch-showcase.ps1"],
      matchWithBunGlob,
    );
    expect(c094.autoExempt).toBe(false);
    expect(c094.affectedChannels).toEqual(["desktop", "public"]);
    expect(c094.affectedChannels).not.toContain("mobile-apk");

    // 2) C-086 scenario: entire card touches only apps/website/** -> NEVER hits strictPaths mobile-apk
    const c086 = inferCardAffectedChannels(
      rootChannels,
      ["apps/website/index.html", "apps/website/styles.css"],
      matchWithBunGlob,
    );
    expect(c086.affectedChannels).not.toContain("mobile-apk");
    expect(c086.affectedChannels).toEqual(["desktop", "public", "mobile-ota"]);

    // 2b) Legacy manifest WITHOUT explicit strictPaths on mobile-apk / ios still protects native shell channels
    const legacyNoFlagChannels: ReleaseProfileDTO[] = [
      {
        id: "desktop",
        name: "Desktop",
        mode: "script",
        settlesCards: true,
        paths: ["apps/desktop/**"],
      },
      {
        id: "mobile-apk",
        name: "Mobile APK",
        mode: "script",
        settlesCards: true,
        paths: ["apps/mobile-demo/android/**", "apps/mobile-demo/capacitor.config.*"],
      },
      {
        id: "ios",
        name: "iOS IPA",
        mode: "record",
        settlesCards: true,
        paths: ["apps/mobile-demo/ios/**"],
      },
    ];
    expect(isStrictPathsChannel(legacyNoFlagChannels[1])).toBe(true);
    expect(isStrictPathsChannel(legacyNoFlagChannels[2])).toBe(true);
    const websiteLegacy = inferCardAffectedChannels(
      legacyNoFlagChannels,
      ["apps/website/index.html"],
      matchWithBunGlob,
    );
    expect(websiteLegacy.affectedChannels).toEqual(["desktop"]);
    expect(websiteLegacy.affectedChannels).not.toContain("mobile-apk");
    expect(websiteLegacy.affectedChannels).not.toContain("ios");

    // 3) Native Android change -> accurately hits mobile-apk (even with misc script)
    const nativeOnly = inferCardAffectedChannels(
      rootChannels,
      ["apps/mobile-demo/android/app/build.gradle"],
      matchWithBunGlob,
    );
    expect(nativeOnly.autoExempt).toBe(false);
    expect(nativeOnly.affectedChannels).toEqual(["mobile-apk"]);

    const nativeWithMisc = inferCardAffectedChannels(
      rootChannels,
      ["apps/mobile-demo/android/app/build.gradle", "scripts/launch-showcase.ps1"],
      matchWithBunGlob,
    );
    expect(nativeWithMisc.affectedChannels).toEqual(["mobile-apk"]);

    // 4) release-sniff mobile templates across Capacitor, Flutter, React Native, Native Android & Native iOS
    const env = await createTestDaemon();
    try {
      // 4a) Capacitor (even without bundle:ota script yet -> still generates mobile-ota + strictPaths mobile-apk)
      const capRepo = await createTestGitRepo(env.tempRoot, "SniffCapacitorMobile");
      mkdirSync(join(capRepo, "apps", "mobile", "android"), { recursive: true });
      writeFileSync(join(capRepo, "apps", "mobile", "capacitor.config.ts"), "export default {};\n", "utf8");
      writeFileSync(join(capRepo, "apps", "mobile", "package.json"), JSON.stringify({ version: "1.0.0" }), "utf8");
      const capCh = sniffProjectReleaseChannels(capRepo);
      expect(capCh.map((c) => c.id)).toEqual(["mobile-ota", "mobile-apk"]);
      expect(capCh.find((c) => c.id === "mobile-apk")?.strictPaths).toBe(true);

      // Verify V2 manifest serialization preserves strictPaths: true
      const written = writeProjectReleasesManifestV2(capRepo, capCh, { overwrite: true });
      expect(written.created).toBe(true);
      const reloaded = loadDeclaredReleaseChannels(capRepo);
      expect(reloaded.find((c) => c.id === "mobile-apk")?.strictPaths).toBe(true);

      // 4b) Flutter
      const flutterRepo = await createTestGitRepo(env.tempRoot, "SniffFlutterMobile");
      mkdirSync(join(flutterRepo, "android"), { recursive: true });
      mkdirSync(join(flutterRepo, "ios"), { recursive: true });
      writeFileSync(join(flutterRepo, "pubspec.yaml"), "name: demo\nflutter:\n  uses-material-design: true\n", "utf8");
      const flutterCh = sniffProjectReleaseChannels(flutterRepo);
      expect(flutterCh.map((c) => c.id)).toEqual(["mobile-ota", "mobile-apk"]);
      expect(flutterCh.find((c) => c.id === "mobile-apk")?.strictPaths).toBe(true);

      // 4c) React Native
      const rnRepo = await createTestGitRepo(env.tempRoot, "SniffRNMobile");
      mkdirSync(join(rnRepo, "android"), { recursive: true });
      writeFileSync(
        join(rnRepo, "package.json"),
        JSON.stringify({ name: "rn-app", version: "1.0.0", dependencies: { "react-native": "0.76.0" } }),
        "utf8",
      );
      const rnCh = sniffProjectReleaseChannels(rnRepo);
      expect(rnCh.map((c) => c.id)).toEqual(["mobile-ota", "mobile-apk"]);
      expect(rnCh.find((c) => c.id === "mobile-apk")?.strictPaths).toBe(true);

      // 4d) Pure Native Android
      const androidRepo = await createTestGitRepo(env.tempRoot, "SniffNativeAndroid");
      mkdirSync(join(androidRepo, "app"), { recursive: true });
      writeFileSync(join(androidRepo, "settings.gradle.kts"), 'rootProject.name = "Demo"\n', "utf8");
      writeFileSync(join(androidRepo, "app", "build.gradle.kts"), "android {}\n", "utf8");
      const androidCh = sniffProjectReleaseChannels(androidRepo);
      expect(androidCh.map((c) => c.id)).toEqual(["mobile-ota", "mobile-apk"]);
      expect(androidCh.find((c) => c.id === "mobile-apk")?.strictPaths).toBe(true);

      // 4e) Pure Native iOS
      const iosRepo = await createTestGitRepo(env.tempRoot, "SniffNativeIos");
      mkdirSync(join(iosRepo, "ios"), { recursive: true });
      writeFileSync(join(iosRepo, "ios", "Podfile"), "platform :ios, '15.0'\n", "utf8");
      const iosCh = sniffProjectReleaseChannels(iosRepo);
      expect(iosCh.map((c) => c.id)).toEqual(["mobile-ota", "mobile-apk"]);
      expect(iosCh.find((c) => c.id === "mobile-apk")?.strictPaths).toBe(true);
    } finally {
      await env.cleanup();
    }
  }, 30_000);
});
