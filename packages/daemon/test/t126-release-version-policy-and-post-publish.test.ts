import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bumpVersionString,
  ReleaseProfileSchema,
  resolveChannelVersionPlan,
  resolveEffectiveVersionPolicy,
  sanitizePostPublishSteps,
  sanitizeReleaseProfiles,
  sanitizeReleaseVersionPolicy,
} from "@anna/shared";
import {
  extractVersionFromSource,
  loadDeclaredReleaseChannels,
  readRawVersionFromSource,
  writeProjectReleasesManifestV2,
  writeVersionToSource,
} from "../src/orchestrator/release-manifest.ts";
import {
  buildReleaseAgentPrompt,
  type ReleaseAgentLaunchContext,
} from "../src/orchestrator/release-service.ts";
import { execGit } from "../src/worktree/git.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient } from "./helpers.ts";

describe("T126: Channel-level versionPolicy auto-bump, versionSource atomic rewrite & public postPublishSteps", () => {
  test("T126.1: Pure versionPolicy calculations (none / patch / minor / major / padded_patch), overrides & Zod/sanitizer contracts", () => {
    // 1. Bump strategy matrix
    expect(bumpVersionString("0.1.0", { bump: "none" })).toBe("0.1.0");
    expect(bumpVersionString("0.1.003", { bump: "none" })).toBe("0.1.003");
    expect(bumpVersionString("0.1.0", { bump: "patch" })).toBe("0.1.1");
    expect(bumpVersionString("0.1.9", { bump: "patch" })).toBe("0.1.10");
    expect(bumpVersionString("v1.2.3", { bump: "patch" })).toBe("v1.2.4");
    expect(bumpVersionString("1.2.3-beta.1", { bump: "patch" })).toBe("1.2.4");
    expect(bumpVersionString("1.3.2 (9)", { bump: "patch" })).toBe("1.3.3");

    expect(bumpVersionString("0.1.5", { bump: "minor" })).toBe("0.2.0");
    expect(bumpVersionString("0.9.5", { bump: "minor" })).toBe("0.10.0");
    expect(bumpVersionString("0.1.003", { bump: "minor", padWidth: 3 })).toBe("0.2.000");

    expect(bumpVersionString("0.1.5", { bump: "major" })).toBe("1.0.0");
    expect(bumpVersionString("v1.4.2", { bump: "major" })).toBe("v2.0.0");

    // SampleApp-style 3-digit zero-padded patch (`0.1.003 -> 0.1.004`)
    expect(bumpVersionString("0.1.003", { bump: "padded_patch" })).toBe("0.1.004");
    expect(bumpVersionString("0.1.009", { bump: "padded_patch" })).toBe("0.1.010");
    expect(bumpVersionString("0.1.099", { bump: "padded_patch" })).toBe("0.1.100");
    expect(bumpVersionString("0.1.999", { bump: "padded_patch" })).toBe("0.1.1000");
    expect(bumpVersionString("0.1.3", { bump: "padded_patch" })).toBe("0.1.004");
    expect(bumpVersionString("0.1.0003", { bump: "padded_patch" })).toBe("0.1.0004");
    expect(bumpVersionString("0.1.003", { bump: "padded_patch", prefix: "v" })).toBe("v0.1.004");
    expect(bumpVersionString("v0.1.003", { bump: "padded_patch", prefix: "" })).toBe("0.1.004");

    // Unparseable versions fail safely without crashing
    expect(bumpVersionString("nightly-2026", { bump: "patch" })).toBeNull();
    expect(bumpVersionString("", { bump: "padded_patch" })).toBeNull();

    // 2. Plan resolution & explicit version override
    expect(resolveChannelVersionPlan("0.1.003", { bump: "none" })).toEqual({
      currentVersion: "0.1.003",
      nextVersion: "0.1.003",
      bump: "none",
      willBump: false,
    });
    expect(resolveChannelVersionPlan("0.1.003", { bump: "padded_patch" })).toEqual({
      currentVersion: "0.1.003",
      nextVersion: "0.1.004",
      bump: "padded_patch",
      willBump: true,
    });
    expect(resolveChannelVersionPlan("0.1.003", { bump: "padded_patch" }, "0.2.000")).toEqual({
      currentVersion: "0.1.003",
      nextVersion: "0.2.000",
      bump: "padded_patch",
      willBump: true,
    });
    expect(resolveChannelVersionPlan("nightly-2026", { bump: "patch" })).toEqual({
      currentVersion: "nightly-2026",
      nextVersion: null,
      bump: "patch",
      willBump: false,
    });

    // 3. Effective policy defaults: omitted & preview channels ALWAYS default to `bump: "none"`
    expect(resolveEffectiveVersionPolicy(null)).toEqual({ bump: "none" });
    expect(resolveEffectiveVersionPolicy({ kind: "local" })).toEqual({ bump: "none" });
    expect(resolveEffectiveVersionPolicy({ kind: "public" })).toEqual({ bump: "none" });
    expect(
      resolveEffectiveVersionPolicy({
        kind: "preview",
        settlesCards: false,
        versionPolicy: { bump: "patch" },
      }),
    ).toEqual({ bump: "none" });
    expect(
      resolveEffectiveVersionPolicy({
        kind: "public",
        settlesCards: true,
        versionPolicy: { bump: "padded_patch", padWidth: 3 },
      }),
    ).toEqual({ bump: "padded_patch", padWidth: 3 });

    // 4. Sanitizer supports object, string shorthand, `semver` alias & structured postPublishSteps
    expect(sanitizeReleaseVersionPolicy("padded_patch")).toEqual({ bump: "padded_patch" });
    expect(sanitizeReleaseVersionPolicy("semver")).toEqual({ bump: "patch" });
    expect(sanitizeReleaseVersionPolicy({ bump: "padded_patch", padWidth: 4, prefix: "v" })).toEqual({
      bump: "padded_patch",
      padWidth: 4,
      prefix: "v",
    });
    expect(sanitizeReleaseVersionPolicy({ bump: "unknown" })).toBeUndefined();

    expect(
      sanitizePostPublishSteps([
        "  更新官网下载页  ",
        { title: "同步四语 Changelog", detail: "zh/en/ja/ko" },
        { step: "部署 Cloudflare Pages", command: "bun run deploy:web" },
        "更新官网下载页", // duplicate deduplicated
      ]),
    ).toEqual([
      "更新官网下载页",
      "同步四语 Changelog — zh/en/ja/ko",
      "部署 Cloudflare Pages (`bun run deploy:web`)",
    ]);

    // 5. sanitizeReleaseProfiles + Zod ReleaseProfileSchema round-trip (new & legacy)
    const profiles = sanitizeReleaseProfiles([
      {
        id: "public",
        name: "公开发布",
        mode: "agent",
        kind: "public",
        versionSource: "package.json#version",
        versionPolicy: "padded_patch",
        postPublishSteps: ["更新官网下载页", "核验线上 HTTP 200 与 SHA-256"],
      },
      {
        id: "local-full",
        name: "本地全量版",
        mode: "script",
        kind: "local",
        versionSource: "package.json#version",
      },
    ]);
    expect(profiles[0]?.versionPolicy).toEqual({ bump: "padded_patch" });
    expect(profiles[0]?.postPublishSteps).toEqual(["更新官网下载页", "核验线上 HTTP 200 与 SHA-256"]);
    expect(profiles[1]?.versionPolicy).toBeUndefined();
    expect(profiles[1]?.postPublishSteps).toBeUndefined();

    const parsedNew = ReleaseProfileSchema.parse({
      id: "public",
      name: "公开版",
      mode: "script",
      kind: "public",
      versionSource: "package.json",
      versionPolicy: "padded_patch",
      postPublishSteps: ["校验 CDN SHA-256"],
    });
    expect(parsedNew.versionPolicy).toEqual({ bump: "padded_patch" });
    expect(parsedNew.postPublishSteps).toEqual(["校验 CDN SHA-256"]);

    const parsedLegacy = ReleaseProfileSchema.parse({
      id: "desktop",
      name: "桌面便携版",
      mode: "script",
      kind: "local",
    });
    expect(parsedLegacy.versionPolicy).toBeUndefined();
    expect(parsedLegacy.postPublishSteps).toBeUndefined();
  });

  test("T126.2: Atomic versionSource read/write across package.json, app/nsh.json, nested JSON, Cargo.toml & path-escape guard", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "anna-t126-versrc-"));
    try {
      const repoDir = join(tmpDir, "repo");
      mkdirSync(join(repoDir, "app"), { recursive: true });
      mkdirSync(join(repoDir, "dist", "mobile"), { recursive: true });

      // 1. package.json (2-space indent, trailing newline, omitted #version)
      const pkgPath = join(repoDir, "package.json");
      writeFileSync(
        pkgPath,
        '{\n  "name": "sampleapp",\n  "version": "0.1.003",\n  "private": true\n}\n',
        "utf8",
      );
      expect(readRawVersionFromSource(repoDir, "package.json")).toBe("0.1.003");
      const pkgRes = writeVersionToSource(repoDir, "package.json", "0.1.004");
      expect(pkgRes.updated).toBe(true);
      expect(pkgRes.previousVersion).toBe("0.1.003");
      expect(pkgRes.nextVersion).toBe("0.1.004");
      const pkgAfter = readFileSync(pkgPath, "utf8");
      expect(pkgAfter).toBe(
        '{\n  "name": "sampleapp",\n  "version": "0.1.004",\n  "private": true\n}\n',
      );
      expect(readRawVersionFromSource(repoDir, "package.json#version")).toBe("0.1.004");

      // 2. app/nsh.json (4-space indent + CRLF)
      const nshPath = join(repoDir, "app", "nsh.json");
      writeFileSync(
        nshPath,
        '{\r\n    "name": "ANNA",\r\n    "version": "0.9.4"\r\n}\r\n',
        "utf8",
      );
      const nshRes = writeVersionToSource(repoDir, "app/nsh.json#version", "0.9.5");
      expect(nshRes.updated).toBe(true);
      expect(readFileSync(nshPath, "utf8")).toBe(
        '{\r\n    "name": "ANNA",\r\n    "version": "0.9.5"\r\n}\r\n',
      );

      // 3. Nested JSON & versionCode separation (extractVersionFromSource vs readRawVersionFromSource)
      const mobPath = join(repoDir, "dist", "mobile", "version.json");
      writeFileSync(
        mobPath,
        JSON.stringify({ version: "1.3.2", versionCode: 9, meta: { tag: "0.1.0" } }, null, 2) + "\n",
        "utf8",
      );
      expect(extractVersionFromSource(repoDir, "dist/mobile/version.json#version")).toBe("1.3.2 (9)");
      expect(readRawVersionFromSource(repoDir, "dist/mobile/version.json#version")).toBe("1.3.2");
      writeVersionToSource(repoDir, "dist/mobile/version.json#meta.tag", "0.1.1");
      expect(readRawVersionFromSource(repoDir, "dist/mobile/version.json#meta.tag")).toBe("0.1.1");

      // 4. Cargo.toml section-aware read/write: updates [package] ONLY, never [dependencies], preserves comments & quotes
      const cargoPath = join(repoDir, "Cargo.toml");
      const cargoOriginal = [
        "[package]",
        'name = "sampleapp-core"',
        'version = "0.1.003" # release version',
        'edition = "2021"',
        "",
        "[workspace.package]",
        "version = '0.5.0'",
        "",
        "[dependencies]",
        'serde = { version = "1.0.200", features = ["derive"] }',
        'version = "9.9.9"',
        "",
      ].join("\n");
      writeFileSync(cargoPath, cargoOriginal, "utf8");
      expect(extractVersionFromSource(repoDir, "Cargo.toml")).toBe("0.1.003");
      expect(extractVersionFromSource(repoDir, "Cargo.toml#workspace.package.version")).toBe("0.5.0");

      const cargoRes = writeVersionToSource(repoDir, "Cargo.toml", "0.1.004");
      expect(cargoRes.updated).toBe(true);
      expect(cargoRes.previousVersion).toBe("0.1.003");
      const cargoAfter1 = readFileSync(cargoPath, "utf8");
      expect(cargoAfter1).toContain('version = "0.1.004" # release version');
      expect(cargoAfter1).toContain("version = '0.5.0'");
      expect(cargoAfter1).toContain('serde = { version = "1.0.200", features = ["derive"] }');
      expect(cargoAfter1).toContain('version = "9.9.9"');

      writeVersionToSource(repoDir, "Cargo.toml#workspace.package.version", "0.6.0");
      const cargoAfter2 = readFileSync(cargoPath, "utf8");
      expect(cargoAfter2).toContain("version = '0.6.0'");
      expect(cargoAfter2).toContain('version = "0.1.004" # release version');

      // 5. Path traversal escape is rejected
      const outsidePath = join(tmpDir, "outside.json");
      writeFileSync(outsidePath, '{"version":"1.0.0"}\n', "utf8");
      expect(() => writeVersionToSource(repoDir, "../outside.json#version", "9.9.9")).toThrow(
        /escapes project root/i,
      );
      expect(readFileSync(outsidePath, "utf8")).toBe('{"version":"1.0.0"}\n');

      // 6. writeProjectReleasesManifestV2 persists versionPolicy & postPublishSteps cleanly
      writeProjectReleasesManifestV2(
        repoDir,
        [
          {
            id: "local-full",
            name: "本地全量版",
            mode: "script",
            kind: "local",
            versionSource: "package.json#version",
            versionPolicy: { bump: "none" },
          },
          {
            id: "public",
            name: "正式公开版",
            mode: "agent",
            kind: "public",
            versionSource: "Cargo.toml#version",
            versionPolicy: { bump: "padded_patch", padWidth: 3 },
            postPublishSteps: ["更新官网下载页", "校验线上 SHA-256"],
          },
        ],
        { overwrite: true },
      );
      const reloaded = loadDeclaredReleaseChannels(repoDir);
      expect(reloaded).toHaveLength(2);
      expect(reloaded[0]?.versionPolicy).toEqual({ bump: "none" });
      expect(reloaded[1]?.versionPolicy).toEqual({ bump: "padded_patch", padWidth: 3 });
      expect(reloaded[1]?.postPublishSteps).toEqual(["更新官网下载页", "校验线上 SHA-256"]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("T126.3: End-to-end ReleaseService RPC (local/preview never bump, public padded_patch atomic rewrite, failure rollback & explicit version override)", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "VersionPolicyRepo");
      mkdirSync(join(repoDir, ".anna"), { recursive: true });
      mkdirSync(join(repoDir, "src"), { recursive: true });
      mkdirSync(join(repoDir, "dist"), { recursive: true });

      const pkgPath = join(repoDir, "package.json");
      writeFileSync(
        pkgPath,
        JSON.stringify({ name: "sampleapp-demo", version: "0.1.003" }, null, 2) + "\n",
        "utf8",
      );
      writeFileSync(join(repoDir, "src", "app.ts"), "export const v = 1;\n", "utf8");

      const isWin = process.platform === "win32";
      // Script that asserts package.json ALREADY has the bumped version and writes a proof artifact
      const proofCmd = isWin
        ? "node -e \"const fs=require('fs');const v=JSON.parse(fs.readFileSync('package.json','utf8')).version;fs.mkdirSync('dist',{recursive:true});fs.writeFileSync('dist/out.bin','ver='+v+'|env='+(process.env.ANNA_RELEASE_VERSION||''));\""
        : "node -e \"const fs=require('fs');const v=JSON.parse(fs.readFileSync('package.json','utf8')).version;fs.mkdirSync('dist',{recursive:true});fs.writeFileSync('dist/out.bin','ver='+v+'|env='+(process.env.ANNA_RELEASE_VERSION||''));\"";

      const postSteps = [
        "更新官网下载页版本号与链接",
        "补齐四语 Changelog (zh/en/ja/ko)",
        "部署 Cloudflare Pages 并核验线上 HTTP 200 与 SHA-256",
      ];

      writeFileSync(
        join(repoDir, ".anna", "releases.json"),
        JSON.stringify(
          {
            $schema: "anna-releases-v2",
            channels: [
              {
                id: "local-full",
                name: "本地全量版",
                mode: "script",
                kind: "local",
                settlesCards: true,
                paths: ["src/**"],
                versionSource: "package.json#version",
                packageCmd: proofCmd,
              },
              {
                id: "dev-preview",
                name: "DEV 预览包",
                mode: "script",
                kind: "preview",
                settlesCards: false,
                paths: ["src/**"],
                versionSource: "package.json#version",
                packageCmd: proofCmd,
              },
              {
                id: "public",
                name: "对外正式版",
                mode: "script",
                kind: "public",
                settlesCards: true,
                paths: ["src/**"],
                versionSource: "package.json#version",
                versionPolicy: { bump: "padded_patch", padWidth: 3 },
                postPublishSteps: postSteps,
                packageCmd: proofCmd,
              },
            ],
          },
          null,
          2,
        ),
        "utf8",
      );
      await execGit(repoDir, ["add", "-A"]);
      await execGit(repoDir, ["commit", "-m", "chore: setup versionPolicy channels"]);

      const { project } = await client.call("project.create", {
        name: "VersionPolicyRepo",
        rootPath: repoDir,
      });

      // 1. Project status projection (`releaseSync`) exposes currentVersion, nextVersion, versionPolicy & postPublishSteps
      const localSync = project.releaseSync?.channels.find((c) => c.id === "local-full");
      const publicSync = project.releaseSync?.channels.find((c) => c.id === "public");
      expect(localSync?.currentVersion).toBe("0.1.003");
      expect(localSync?.nextVersion).toBe("0.1.003");
      expect(localSync?.versionPolicy).toEqual({ bump: "none" });
      expect(localSync?.postPublishSteps).toBeUndefined();

      expect(publicSync?.currentVersion).toBe("0.1.003");
      expect(publicSync?.nextVersion).toBe("0.1.004");
      expect(publicSync?.versionPolicy).toEqual({ bump: "padded_patch", padWidth: 3 });
      expect(publicSync?.postPublishSteps).toEqual(postSteps);

      // 2. `release.preview` returns predicted nextVersion & postPublishSteps per channel
      const previewLocal = await client.call("release.preview", {
        projectId: project.id,
        profileId: "local-full",
      });
      expect(previewLocal.currentVersion).toBe("0.1.003");
      expect(previewLocal.nextVersion).toBe("0.1.003");
      expect(previewLocal.versionPolicy).toEqual({ bump: "none" });
      expect(previewLocal.postPublishSteps).toBeUndefined();

      const previewPublic = await client.call("release.preview", {
        projectId: project.id,
        profileId: "public",
      });
      expect(previewPublic.currentVersion).toBe("0.1.003");
      expect(previewPublic.nextVersion).toBe("0.1.004");
      expect(previewPublic.versionPolicy).toEqual({ bump: "padded_patch", padWidth: 3 });
      expect(previewPublic.versionSource).toBe("package.json#version");
      expect(previewPublic.postPublishSteps).toEqual(postSteps);

      // 3. Releasing `local-full` & `dev-preview` MUST NOT bump package.json
      const localRel = await client.call("release.confirm", {
        projectId: project.id,
        profileId: "local-full",
        artifactPaths: ["dist/out.bin"],
        skipPrebuiltCheck: true,
      });
      expect(localRel.release.status).toBe("released");
      expect(localRel.release.version).toBe("0.1.003");
      expect(readRawVersionFromSource(repoDir, "package.json#version")).toBe("0.1.003");
      expect(readFileSync(join(repoDir, "dist", "out.bin"), "utf8")).toBe("ver=0.1.003|env=0.1.003");

      const previewRel = await client.call("release.confirm", {
        projectId: project.id,
        profileId: "dev-preview",
        artifactPaths: ["dist/out.bin"],
        skipPrebuiltCheck: true,
      });
      expect(previewRel.release.status).toBe("released");
      expect(previewRel.release.version).toBe("0.1.003");
      expect(readRawVersionFromSource(repoDir, "package.json#version")).toBe("0.1.003");

      // 4. Failing `public` build MUST roll back versionSource cleanly to `0.1.003`
      const failedPublic = await client.call("release.confirm", {
        projectId: project.id,
        profileId: "public",
        packageCmd: "node -e \"process.exit(1)\"",
        skipPrebuiltCheck: true,
      });
      expect(failedPublic.release.status).toBe("failed");
      expect(readRawVersionFromSource(repoDir, "package.json#version")).toBe("0.1.003");

      // 5. Succeeding `public` release atomically bumps package.json BEFORE packageCmd runs!
      const pubRel = await client.call("release.confirm", {
        projectId: project.id,
        profileId: "public",
        artifactPaths: ["dist/out.bin"],
        skipPrebuiltCheck: true,
      });
      expect(pubRel.release.status).toBe("released");
      expect(pubRel.release.version).toBe("0.1.004");
      expect(readRawVersionFromSource(repoDir, "package.json#version")).toBe("0.1.004");
      // Proof: packageCmd observed `0.1.004` inside package.json AND ANNA_RELEASE_VERSION!
      expect(readFileSync(join(repoDir, "dist", "out.bin"), "utf8")).toBe("ver=0.1.004|env=0.1.004");

      const previewAfter = await client.call("release.preview", {
        projectId: project.id,
        profileId: "public",
      });
      expect(previewAfter.currentVersion).toBe("0.1.004");
      expect(previewAfter.nextVersion).toBe("0.1.005");

      // 6. Explicit `version` override jumps version (`0.1.004 -> 0.2.000`) & rewrites versionSource
      writeFileSync(join(repoDir, "src", "app.ts"), "export const v = 2;\n", "utf8");
      await execGit(repoDir, ["add", "-A"]);
      await execGit(repoDir, ["commit", "-m", "feat: next milestone"]);

      const jumpRel = await client.call("release.confirm", {
        projectId: project.id,
        profileId: "public",
        version: "0.2.000",
        artifactPaths: ["dist/out.bin"],
        skipPrebuiltCheck: true,
      });
      expect(jumpRel.release.status).toBe("released");
      expect(jumpRel.release.version).toBe("0.2.000");
      expect(readRawVersionFromSource(repoDir, "package.json#version")).toBe("0.2.000");
      expect(readFileSync(join(repoDir, "dist", "out.bin"), "utf8")).toBe("ver=0.2.000|env=0.2.000");

      const previewAfterJump = await client.call("release.preview", {
        projectId: project.id,
        profileId: "public",
      });
      expect(previewAfterJump.currentVersion).toBe("0.2.000");
      expect(previewAfterJump.nextVersion).toBe("0.2.001");
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T126.4: Agent-mode prompt injects versionPolicy & postPublishSteps after atomic Cargo.toml bump + legacy manifest 100% compatibility", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      // Part A: Agent mode with Cargo.toml versionSource, SemVer patch bump & postPublishSteps
      const agentRepo = await createTestGitRepo(env.tempRoot, "AgentPublicRepo");
      mkdirSync(join(agentRepo, ".anna"), { recursive: true });
      mkdirSync(join(agentRepo, "src"), { recursive: true });
      writeFileSync(
        join(agentRepo, "Cargo.toml"),
        '[package]\nname = "demo-cli"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\nserde = "1.0"\n',
        "utf8",
      );
      writeFileSync(join(agentRepo, "src", "main.rs"), "fn main() {}\n", "utf8");
      const postSteps = [
        "更新官网下载页",
        "同步四语 Changelog",
        "部署 Cloudflare Pages 并校验 HTTP 200 与 SHA-256",
      ];
      writeFileSync(
        join(agentRepo, ".anna", "releases.json"),
        JSON.stringify(
          {
            $schema: "anna-releases-v2",
            channels: [
              {
                id: "public",
                name: "公开正式版",
                mode: "agent",
                kind: "public",
                settlesCards: true,
                paths: ["src/**", "Cargo.toml"],
                versionSource: "Cargo.toml#version",
                versionPolicy: { bump: "patch" },
                postPublishSteps: postSteps,
                releasePrompt: "执行公开发布并验证线上链接。",
              },
            ],
          },
          null,
          2,
        ),
        "utf8",
      );
      await execGit(agentRepo, ["add", "-A"]);
      await execGit(agentRepo, ["commit", "-m", "chore: init agent public channel"]);

      const { project: agentProj } = await client.call("project.create", {
        name: "AgentPublicRepo",
        rootPath: agentRepo,
      });

      let capturedCtx: ReleaseAgentLaunchContext | null = null;
      env.daemon.releaseService.setReleaseAgentLauncher(async (ctx) => {
        capturedCtx = ctx;
        return { subAgentId: "sa_mock_release_agent" };
      });

      const confirmRes = await client.call("release.confirm", {
        projectId: agentProj.id,
        profileId: "public",
      });
      expect(confirmRes.release.status).toBe("packaging");
      expect(confirmRes.release.version).toBe("0.1.1");
      // Cargo.toml was atomically bumped BEFORE agent launcher was invoked
      expect(readRawVersionFromSource(agentRepo, "Cargo.toml#version")).toBe("0.1.1");
      expect(readFileSync(join(agentRepo, "Cargo.toml"), "utf8")).toContain('serde = "1.0"');

      expect(capturedCtx).not.toBeNull();
      expect(capturedCtx!.versionSourceUpdated).toBe(true);
      expect(capturedCtx!.previousVersion).toBe("0.1.0");
      expect(capturedCtx!.preview.postPublishSteps).toEqual(postSteps);

      const prompt = buildReleaseAgentPrompt({
        release: capturedCtx!.release,
        profile: capturedCtx!.profile,
        preview: capturedCtx!.preview,
        previousVersion: capturedCtx!.previousVersion,
        versionSourceUpdated: capturedCtx!.versionSourceUpdated,
      });
      expect(prompt).toContain("目标版本：`0.1.1`（由 `0.1.0` 升级，策略 `patch`；已原子改写 `Cargo.toml#version`，请勿重复升号）");
      expect(prompt).toContain("## 对外发布后置清单 (postPublishSteps)");
      expect(prompt).toContain("1. 更新官网下载页");
      expect(prompt).toContain("2. 同步四语 Changelog");
      expect(prompt).toContain("3. 部署 Cloudflare Pages 并校验 HTTP 200 与 SHA-256");
      expect(prompt).toContain("逐项执行并核验上述「对外发布后置清单 (postPublishSteps)」");

      const finished = env.daemon.releaseService.onReleaseAgentFinished({
        releaseId: confirmRes.release.id,
        subAgentId: "sa_mock_release_agent",
        succeeded: true,
        summaryMd: "公开版 0.1.1 发布并完成全部后置验收",
      });
      expect(finished?.release.status).toBe("released");
      expect(finished?.release.version).toBe("0.1.1");

      // Part B: Legacy .anna/releases.json WITHOUT versionPolicy or postPublishSteps stays 100% untouched
      const legacyRepo = await createTestGitRepo(env.tempRoot, "LegacyManifestRepo");
      mkdirSync(join(legacyRepo, ".anna"), { recursive: true });
      const legacyPkgPath = join(legacyRepo, "package.json");
      const legacyPkgRaw = '{\n  "name": "legacy-app",\n  "version": "1.2.3"\n}\n';
      writeFileSync(legacyPkgPath, legacyPkgRaw, "utf8");
      writeFileSync(
        join(legacyRepo, ".anna", "releases.json"),
        JSON.stringify(
          {
            $schema: "anna-releases-v2",
            channels: [
              {
                id: "public",
                name: "老配置公开版",
                mode: "milestone",
                kind: "public",
                settlesCards: true,
                versionSource: "package.json#version",
              },
            ],
          },
          null,
          2,
        ),
        "utf8",
      );
      await execGit(legacyRepo, ["add", "-A"]);
      await execGit(legacyRepo, ["commit", "-m", "chore: init legacy manifest"]);

      const { project: legacyProj } = await client.call("project.create", {
        name: "LegacyManifestRepo",
        rootPath: legacyRepo,
      });

      const legacyPreview = await client.call("release.preview", {
        projectId: legacyProj.id,
        profileId: "public",
      });
      expect(legacyPreview.currentVersion).toBe("1.2.3");
      expect(legacyPreview.nextVersion).toBe("1.2.3");
      expect(legacyPreview.versionPolicy).toEqual({ bump: "none" });
      expect(legacyPreview.postPublishSteps).toBeUndefined();

      const legacyConfirm = await client.call("release.confirm", {
        projectId: legacyProj.id,
        profileId: "public",
      });
      expect(legacyConfirm.release.status).toBe("released");
      expect(legacyConfirm.release.version).toBe("1.2.3");
      // Exact bytes of legacy package.json remain completely untouched!
      expect(readFileSync(legacyPkgPath, "utf8")).toBe(legacyPkgRaw);
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);
});
