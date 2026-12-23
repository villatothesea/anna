import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  GITHUB_RELEASES_LATEST_API_URL,
  GITHUB_RELEASES_PAGE_URL,
  isSafeGithubReleaseUrl,
  pickGithubReleaseAssetUrl,
} from "../src/orchestrator/update-service.ts";
import { execGit } from "../src/worktree/git.ts";
import { createTempDir, createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

function writePrebuiltRelease(
  prebuiltDir: string,
  meta: {
    buildCommit: string;
    builtAt?: string;
    sourceRepoPath: string;
    installDir: string;
  },
  options?: { omitFiles?: string[]; rawMetaContent?: string },
): void {
  const omit = new Set(options?.omitFiles ?? []);
  mkdirSync(join(prebuiltDir, "nsh"), { recursive: true });

  const files: Record<string, string> = {
    "ANNA.exe": "MZ-FAKE-ANNA-EXE",
    "nsh/annad.js": "// fake bundled annad\n",
    "nsh/bundle.nshc": "FAKE-BYTECODE",
    "nsh/app.json": JSON.stringify({ name: "ANNA" }),
    "nsh/capabilities.json": JSON.stringify({ version: 1 }),
    "nsh/build-meta.json":
      options?.rawMetaContent ??
      JSON.stringify({
        buildCommit: meta.buildCommit,
        builtAt: meta.builtAt ?? new Date().toISOString(),
        sourceRepoPath: meta.sourceRepoPath,
        installDir: meta.installDir,
      }),
  };

  for (const [rel, content] of Object.entries(files)) {
    if (omit.has(rel)) continue;
    writeFileSync(join(prebuiltDir, ...rel.split("/")), content, "utf8");
  }
}

describe("T29: Portable UpdateService (staged prebuilt release detection & zero-compile install trigger)", () => {
  test("T29.1: without build-meta.json and unreachable GitHub Releases degrades to supported=false, available=false and rejects triggerUpdate", async () => {
    const env = await createTestDaemon({
      buildMetaPath: null,
      updateFetch: async () => {
        throw new Error("network unreachable");
      },
    });
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const status = await client.call("system.updateStatus", {});
      expect(status.supported).toBe(false);
      expect(status.available).toBe(false);
      expect(status.source).toBe("github");
      expect(status.prebuiltReady).toBe(false);
      expect(status.currentCommit).toBeNull();
      expect(status.latestCommit).toBeNull();

      await expect(client.call("system.triggerUpdate", {})).rejects.toThrow();
      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T29.2: new Git commit WITHOUT staged prebuilt package keeps updateAvailable=false and rejects triggerUpdate", async () => {
    const sandbox = createTempDir("anna-t29-no-prebuilt-");
    const repo = await createTestGitRepo(sandbox, "SourceRepo", {
      "scripts/upgrade-portable.ps1": "# mock upgrade script\n",
    });
    const baseCommit = (await execGit(repo, ["rev-parse", "--short", "HEAD"])).stdout.trim();
    const installDir = join(sandbox, "PortableInstall");
    mkdirSync(join(installDir, "nsh"), { recursive: true });
    const metaPath = join(installDir, "nsh", "build-meta.json");
    writeFileSync(
      metaPath,
      JSON.stringify({
        buildCommit: baseCommit,
        builtAt: new Date().toISOString(),
        sourceRepoPath: repo,
        installDir,
      }),
      "utf8",
    );

    // Land a brand-new commit on main, but DO NOT stage dist/portable-ready yet
    writeFileSync(join(repo, "unbuilt-feature.txt"), "not compiled yet\n", "utf8");
    await execGit(repo, ["add", "-A"]);
    await execGit(repo, ["commit", "-m", "feat: commit without prebuilt bundle"]);
    const headCommit = (await execGit(repo, ["rev-parse", "--short", "HEAD"])).stdout.trim();
    expect(headCommit).not.toBe(baseCommit);

    const spawned: Array<{ scriptPath: string; sourceRepoPath: string; installDir: string; prebuiltDir: string }> = [];
    const env = await createTestDaemon({
      buildMetaPath: metaPath,
      spawnUpgrade: (input) => {
        spawned.push(input);
      },
      updateFetch: async () => {
        throw new Error("GitHub fetch must not be called when local source exists");
      },
    });

    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      const status = await client.call("system.updateStatus", {});
      expect(status.supported).toBe(true);
      expect(status.available).toBe(false);
      expect(status.prebuiltReady).toBe(false);
      expect(status.currentCommit).toBe(baseCommit);
      expect(status.latestCommit).toBeNull();
      expect(status.prebuiltCommit).toBeNull();
      expect(status.repoHeadCommit).toBe(headCommit);
      expect(status.prebuiltDir).toBe(resolve(repo, "dist", "portable-ready"));

      // Must NOT broadcast updateAvailable when prebuilt package does not exist
      expect(client.events.some((e) => e.type === "system.updateAvailable")).toBe(false);

      // Must reject triggerUpdate when prebuilt package is missing
      await expect(client.call("system.triggerUpdate", {})).rejects.toThrow(/not ready/i);
      expect(spawned.length).toBe(0);

      await client.close();
    } finally {
      await env.cleanup();
      rmSync(sandbox, { recursive: true, force: true });
    }
  });

  test("T29.3: complete prebuilt package with SAME commit as installed keeps updateAvailable=false", async () => {
    const sandbox = createTempDir("anna-t29-same-commit-");
    const repo = await createTestGitRepo(sandbox, "SourceRepo", {
      "scripts/upgrade-portable.ps1": "# mock upgrade script\n",
    });
    const baseCommit = (await execGit(repo, ["rev-parse", "--short", "HEAD"])).stdout.trim();
    const installDir = join(sandbox, "PortableInstall");
    mkdirSync(join(installDir, "nsh"), { recursive: true });
    const metaPath = join(installDir, "nsh", "build-meta.json");
    writeFileSync(
      metaPath,
      JSON.stringify({
        buildCommit: baseCommit,
        builtAt: new Date().toISOString(),
        sourceRepoPath: repo,
        installDir,
      }),
      "utf8",
    );

    const prebuiltDir = join(repo, "dist", "portable-ready");
    writePrebuiltRelease(prebuiltDir, {
      buildCommit: baseCommit,
      builtAt: "2026-12-12T04:00:00Z",
      sourceRepoPath: repo,
      installDir,
    });

    const env = await createTestDaemon({
      buildMetaPath: metaPath,
      spawnUpgrade: () => {},
    });

    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const status = await client.call("system.updateStatus", {});
      expect(status.supported).toBe(true);
      expect(status.available).toBe(false);
      expect(status.prebuiltReady).toBe(true);
      expect(status.currentCommit).toBe(baseCommit);
      expect(status.latestCommit).toBe(baseCommit);
      expect(status.prebuiltCommit).toBe(baseCommit);
      expect(status.repoHeadCommit).toBe(baseCommit);
      expect(client.events.some((e) => e.type === "system.updateAvailable")).toBe(false);

      await client.close();
    } finally {
      await env.cleanup();
      rmSync(sandbox, { recursive: true, force: true });
    }
  });

  test("T29.4: complete prebuilt package with newer commit sets updateAvailable=true, broadcasts, and spawns installer with prebuiltDir", async () => {
    const sandbox = createTempDir("anna-t29-ready-");
    const repo = await createTestGitRepo(sandbox, "SourceRepo", {
      "scripts/upgrade-portable.ps1": "# mock upgrade script\n",
    });
    const baseCommit = (await execGit(repo, ["rev-parse", "--short", "HEAD"])).stdout.trim();
    const installDir = join(sandbox, "PortableInstall");
    mkdirSync(join(installDir, "nsh"), { recursive: true });
    const metaPath = join(installDir, "nsh", "build-meta.json");
    writeFileSync(
      metaPath,
      JSON.stringify({
        buildCommit: baseCommit,
        builtAt: new Date().toISOString(),
        sourceRepoPath: repo,
        installDir,
      }),
      "utf8",
    );

    // Commit A: prebuilt target
    writeFileSync(join(repo, "feature.txt"), "new feature\n", "utf8");
    await execGit(repo, ["add", "-A"]);
    await execGit(repo, ["commit", "-m", "feat: decoupled prebuilt self-update"]);
    const prebuiltCommit = (await execGit(repo, ["rev-parse", "--short", "HEAD"])).stdout.trim();

    // Commit B: newer unbuilt commit on main (verifies latestCommit/latestSubject track prebuiltCommit, while repoHeadCommit tracks HEAD)
    writeFileSync(join(repo, "wip.txt"), "unbuilt follow-up\n", "utf8");
    await execGit(repo, ["add", "-A"]);
    await execGit(repo, ["commit", "-m", "chore: unbuilt follow-up"]);
    const headCommit = (await execGit(repo, ["rev-parse", "--short", "HEAD"])).stdout.trim();

    const prebuiltDir = join(repo, "dist", "portable-ready");
    writePrebuiltRelease(prebuiltDir, {
      buildCommit: prebuiltCommit,
      builtAt: "2026-12-12T04:10:00Z",
      sourceRepoPath: repo,
      installDir,
    });

    const spawned: Array<{ scriptPath: string; sourceRepoPath: string; installDir: string; prebuiltDir: string }> = [];
    const env = await createTestDaemon({
      buildMetaPath: metaPath,
      spawnUpgrade: (input) => {
        spawned.push(input);
      },
      updateFetch: async () => {
        throw new Error("GitHub fetch must not be called when local source exists");
      },
    });

    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      const status = await client.call("system.updateStatus", {});
      expect(status.supported).toBe(true);
      expect(status.available).toBe(true);
      expect(status.prebuiltReady).toBe(true);
      expect(status.currentCommit).toBe(baseCommit);
      expect(status.latestCommit).toBe(prebuiltCommit);
      expect(status.prebuiltCommit).toBe(prebuiltCommit);
      expect(status.repoHeadCommit).toBe(headCommit);
      expect(status.latestSubject).toBe("feat: decoupled prebuilt self-update");
      expect(status.prebuiltDir).toBe(resolve(prebuiltDir));

      await waitUntil(() => client.events.some((e) => e.type === "system.updateAvailable"));
      const ev = client.events.find((e) => e.type === "system.updateAvailable");
      expect(ev?.payload).toMatchObject({
        supported: true,
        available: true,
        prebuiltReady: true,
        currentCommit: baseCommit,
        latestCommit: prebuiltCommit,
        prebuiltCommit,
        repoHeadCommit: headCommit,
        latestSubject: "feat: decoupled prebuilt self-update",
      });

      // Trigger instant zero-compile install with -PrebuiltDir
      const trig = await client.call("system.triggerUpdate", {});
      expect(trig.started).toBe(true);
      expect(trig.prebuiltDir).toBe(resolve(prebuiltDir));
      expect(spawned.length).toBe(1);
      expect(spawned[0]!.scriptPath).toBe(join(repo, "scripts", "upgrade-portable.ps1"));
      expect(spawned[0]!.sourceRepoPath).toBe(repo);
      expect(spawned[0]!.installDir).toBe(installDir);
      expect(spawned[0]!.prebuiltDir).toBe(resolve(prebuiltDir));

      // Repeated trigger while already updating is idempotent (no duplicate spawn)
      const trig2 = await client.call("system.triggerUpdate", {});
      expect(trig2.started).toBe(true);
      expect(trig2.reason).toBe("already_running");
      expect(spawned.length).toBe(1);

      await client.close();
    } finally {
      await env.cleanup();
      rmSync(sandbox, { recursive: true, force: true });
    }
  });

  test("T29.5: prebuilt package missing required artifact or corrupt build-meta.json sets available=false and rejects triggerUpdate", async () => {
    const sandbox = createTempDir("anna-t29-incomplete-");
    const repo = await createTestGitRepo(sandbox, "SourceRepo", {
      "scripts/upgrade-portable.ps1": "# mock upgrade script\n",
    });
    const baseCommit = (await execGit(repo, ["rev-parse", "--short", "HEAD"])).stdout.trim();
    const installDir = join(sandbox, "PortableInstall");
    mkdirSync(join(installDir, "nsh"), { recursive: true });
    const metaPath = join(installDir, "nsh", "build-meta.json");
    writeFileSync(
      metaPath,
      JSON.stringify({
        buildCommit: baseCommit,
        builtAt: new Date().toISOString(),
        sourceRepoPath: repo,
        installDir,
      }),
      "utf8",
    );

    writeFileSync(join(repo, "change.txt"), "v2\n", "utf8");
    await execGit(repo, ["add", "-A"]);
    await execGit(repo, ["commit", "-m", "feat: v2"]);
    const newCommit = (await execGit(repo, ["rev-parse", "--short", "HEAD"])).stdout.trim();

    const prebuiltDir = join(repo, "dist", "portable-ready");
    // Missing nsh/bundle.nshc
    writePrebuiltRelease(
      prebuiltDir,
      { buildCommit: newCommit, sourceRepoPath: repo, installDir },
      { omitFiles: ["nsh/bundle.nshc"] },
    );

    const spawned: unknown[] = [];
    const env = await createTestDaemon({
      buildMetaPath: metaPath,
      spawnUpgrade: (input) => {
        spawned.push(input);
      },
      updateFetch: async () => {
        throw new Error("GitHub fetch must not be called when local source exists");
      },
    });

    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      // 1. Missing core file -> available=false, prebuiltReady=false, triggerUpdate rejected
      const missingStatus = await client.call("system.updateStatus", {});
      expect(missingStatus.available).toBe(false);
      expect(missingStatus.prebuiltReady).toBe(false);
      expect(missingStatus.latestCommit).toBeNull();
      await expect(client.call("system.triggerUpdate", {})).rejects.toThrow(/bundle\.nshc|not ready/i);
      expect(spawned.length).toBe(0);

      // 2. Restore missing file, but corrupt build-meta.json -> still rejected
      writePrebuiltRelease(
        prebuiltDir,
        { buildCommit: newCommit, sourceRepoPath: repo, installDir },
        { rawMetaContent: "{ not valid json" },
      );
      const corruptStatus = await client.call("system.updateStatus", {});
      expect(corruptStatus.available).toBe(false);
      expect(corruptStatus.prebuiltReady).toBe(false);
      await expect(client.call("system.triggerUpdate", {})).rejects.toThrow(/not valid JSON|not ready/i);
      expect(spawned.length).toBe(0);

      // 3. Remove ANNA.exe -> still rejected
      writePrebuiltRelease(prebuiltDir, { buildCommit: newCommit, sourceRepoPath: repo, installDir });
      unlinkSync(join(prebuiltDir, "ANNA.exe"));
      const noExeStatus = await client.call("system.updateStatus", {});
      expect(noExeStatus.available).toBe(false);
      expect(noExeStatus.prebuiltReady).toBe(false);
      await expect(client.call("system.triggerUpdate", {})).rejects.toThrow(/ANNA\.exe|not ready/i);
      expect(spawned.length).toBe(0);

      await client.close();
    } finally {
      await env.cleanup();
      rmSync(sandbox, { recursive: true, force: true });
    }
  });

  test("T29.6: ANNA_PREBUILT_DIR environment override resolves custom staged release directory", async () => {
    const sandbox = createTempDir("anna-t29-env-override-");
    const repo = await createTestGitRepo(sandbox, "SourceRepo", {
      "scripts/upgrade-portable.ps1": "# mock upgrade script\n",
    });
    const baseCommit = (await execGit(repo, ["rev-parse", "--short", "HEAD"])).stdout.trim();
    const installDir = join(sandbox, "PortableInstall");
    mkdirSync(join(installDir, "nsh"), { recursive: true });
    const metaPath = join(installDir, "nsh", "build-meta.json");
    writeFileSync(
      metaPath,
      JSON.stringify({
        buildCommit: baseCommit,
        builtAt: new Date().toISOString(),
        sourceRepoPath: repo,
        installDir,
      }),
      "utf8",
    );

    writeFileSync(join(repo, "custom.txt"), "env override\n", "utf8");
    await execGit(repo, ["add", "-A"]);
    await execGit(repo, ["commit", "-m", "feat: env override prebuilt"]);
    const newCommit = (await execGit(repo, ["rev-parse", "--short", "HEAD"])).stdout.trim();

    const customPrebuilt = join(sandbox, "CustomPrebuiltReady");
    writePrebuiltRelease(customPrebuilt, {
      buildCommit: newCommit,
      sourceRepoPath: repo,
      installDir,
    });

    const prevEnv = process.env.ANNA_PREBUILT_DIR;
    process.env.ANNA_PREBUILT_DIR = customPrebuilt;

    const spawned: Array<{ scriptPath: string; sourceRepoPath: string; installDir: string; prebuiltDir: string }> = [];
    const env = await createTestDaemon({
      buildMetaPath: metaPath,
      spawnUpgrade: (input) => {
        spawned.push(input);
      },
      updateFetch: async () => {
        throw new Error("GitHub fetch must not be called when local source exists");
      },
    });

    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const status = await client.call("system.updateStatus", {});
      expect(status.available).toBe(true);
      expect(status.prebuiltReady).toBe(true);
      expect(status.prebuiltDir).toBe(resolve(customPrebuilt));
      expect(status.latestCommit).toBe(newCommit);

      const trig = await client.call("system.triggerUpdate", {});
      expect(trig.started).toBe(true);
      expect(spawned.length).toBe(1);
      expect(spawned[0]!.prebuiltDir).toBe(resolve(customPrebuilt));

      await client.close();
    } finally {
      if (prevEnv === undefined) {
        delete process.env.ANNA_PREBUILT_DIR;
      } else {
        process.env.ANNA_PREBUILT_DIR = prevEnv;
      }
      await env.cleanup();
      rmSync(sandbox, { recursive: true, force: true });
    }
  });

  test("T29.8: dual-track GitHub Releases fallback discovers newer versions, respects cache/force, handles up-to-date & error degradation, and prefers local prebuilt", async () => {
    // Pure helper unit assertions
    expect(isSafeGithubReleaseUrl("https://github.com/villatothesea/anna/releases/tag/v0.1.01")).toBe(true);
    expect(isSafeGithubReleaseUrl("https://evil.example.com/anna/releases/tag/v0.1.01")).toBe(false);
    expect(isSafeGithubReleaseUrl("javascript:alert(1)")).toBe(false);
    expect(
      pickGithubReleaseAssetUrl(
        [
          { name: "ANNA-v0.1.01-win-x64.exe.sha256", browser_download_url: "https://github.com/villatothesea/anna/releases/download/v0.1.01/ANNA-v0.1.01-win-x64.exe.sha256" },
          { name: "ANNA-v0.1.01-win-arm64.exe", browser_download_url: "https://github.com/villatothesea/anna/releases/download/v0.1.01/ANNA-v0.1.01-win-arm64.exe" },
          { name: "ANNA-v0.1.01-win-x64.zip", browser_download_url: "https://github.com/villatothesea/anna/releases/download/v0.1.01/ANNA-v0.1.01-win-x64.zip" },
          { name: "ANNA-v0.1.01-win-x64.exe", browser_download_url: "https://github.com/villatothesea/anna/releases/download/v0.1.01/ANNA-v0.1.01-win-x64.exe" },
          { name: "ANNA-v0.1.01-macos-arm64.dmg", browser_download_url: "https://github.com/villatothesea/anna/releases/download/v0.1.01/ANNA-v0.1.01-macos-arm64.dmg" },
        ],
        "win32",
        "x64",
      ),
    ).toBe("https://github.com/villatothesea/anna/releases/download/v0.1.01/ANNA-v0.1.01-win-x64.exe");

    const sandbox = createTempDir("anna-t29-github-");
    const installDir = join(sandbox, "ExternalUserPortable");
    mkdirSync(join(installDir, "nsh"), { recursive: true });
    const metaPath = join(installDir, "nsh", "build-meta.json");
    writeFileSync(
      metaPath,
      JSON.stringify({
        buildCommit: "abc1234",
        builtAt: "2026-12-20T00:00:00Z",
        // Non-existent CI/pack-machine repo path simulates external open-source user
        sourceRepoPath: join(sandbox, "missing-pack-machine-repo"),
        installDir,
      }),
      "utf8",
    );

    const calls: Array<{ url: string; accept: string | null; userAgent: string | null }> = [];
    let mode: "newer" | "same" | "older" | "http_500" | "network_error" | "bad_url" = "newer";

    const env = await createTestDaemon({
      version: "0.1.00",
      buildMetaPath: metaPath,
      updateFetch: async (input, init) => {
        const headers = new Headers(init?.headers);
        calls.push({
          url: String(input),
          accept: headers.get("accept"),
          userAgent: headers.get("user-agent"),
        });
        if (mode === "network_error") {
          throw new TypeError("fetch failed");
        }
        if (mode === "http_500") {
          return new Response("Internal Error", { status: 500 });
        }
        if (mode === "bad_url") {
          return Response.json({
            tag_name: "v0.1.02",
            html_url: "https://evil.example.com/fake-release",
            assets: [],
          });
        }
        const tag = mode === "newer" ? "v0.1.01" : mode === "same" ? "v0.1.00" : "v0.0.99";
        return Response.json({
          tag_name: tag,
          name: mode === "newer" ? "ANNA v0.1.01 · Dual-Track Updates" : tag,
          html_url: `https://github.com/villatothesea/anna/releases/tag/${tag}`,
          assets: [
            {
              name: `ANNA-${tag}-win-x64.zip`,
              browser_download_url: `https://github.com/villatothesea/anna/releases/download/${tag}/ANNA-${tag}-win-x64.zip`,
            },
            {
              name: `ANNA-${tag}-macos-arm64.dmg`,
              browser_download_url: `https://github.com/villatothesea/anna/releases/download/${tag}/ANNA-${tag}-macos-arm64.dmg`,
            },
            {
              name: `ANNA-${tag}-linux-x64.AppImage`,
              browser_download_url: `https://github.com/villatothesea/anna/releases/download/${tag}/ANNA-${tag}-linux-x64.AppImage`,
            },
          ],
        });
      },
    });

    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      // 1. Newer release detected (0.1.00 -> v0.1.01) + broadcasts system.updateAvailable
      const newer = await client.call("system.updateStatus", { force: true });
      expect(newer.supported).toBe(true);
      expect(newer.available).toBe(true);
      expect(newer.source).toBe("github");
      expect(newer.currentVersion).toBe("0.1.00");
      expect(newer.latestVersion).toBe("v0.1.01");
      expect(newer.latestSubject).toBe("ANNA v0.1.01 · Dual-Track Updates");
      expect(newer.releaseUrl).toBe("https://github.com/villatothesea/anna/releases/tag/v0.1.01");
      expect(newer.downloadUrl).toContain("github.com/villatothesea/anna/releases/download/v0.1.01/");
      expect(calls).toHaveLength(1);
      expect(calls[0]).toEqual({
        url: GITHUB_RELEASES_LATEST_API_URL,
        accept: "application/vnd.github+json",
        userAgent: "ANNA-Desktop",
      });
      await waitUntil(() =>
        client.events.some(
          (e) =>
            e.type === "system.updateAvailable" &&
            (e.payload as { source?: string; latestVersion?: string }).source === "github" &&
            (e.payload as { latestVersion?: string }).latestVersion === "v0.1.01",
        ),
      );

      // Non-forced call reuses cache instead of hammering GitHub rate limits
      const cached = await client.call("system.updateStatus", {});
      expect(cached.available).toBe(true);
      expect(cached.latestVersion).toBe("v0.1.01");
      expect(calls).toHaveLength(1);

      // Local self-update RPC still refuses when no local prebuilt bundle exists
      await expect(client.call("system.triggerUpdate", {})).rejects.toThrow(/not ready/i);

      // 2. Force refresh sees same version (v0.1.00) -> up-to-date
      mode = "same";
      const same = await client.call("system.updateStatus", { force: true });
      expect(same.supported).toBe(true);
      expect(same.available).toBe(false);
      expect(same.source).toBe("github");
      expect(same.latestVersion).toBe("v0.1.00");
      expect(calls).toHaveLength(2);

      // 3. Older remote release (v0.0.99) -> available=false
      mode = "older";
      const older = await client.call("system.updateStatus", { force: true });
      expect(older.supported).toBe(true);
      expect(older.available).toBe(false);
      expect(older.source).toBe("github");

      // 4. Unsafe html_url falls back to canonical GitHub releases page
      mode = "bad_url";
      const badUrl = await client.call("system.updateStatus", { force: true });
      expect(badUrl.supported).toBe(true);
      expect(badUrl.available).toBe(true);
      expect(badUrl.releaseUrl).toBe(GITHUB_RELEASES_PAGE_URL);

      // 5. HTTP 500 & network error degrade gracefully without throwing
      mode = "http_500";
      const httpFail = await client.call("system.updateStatus", { force: true });
      expect(httpFail.supported).toBe(false);
      expect(httpFail.available).toBe(false);
      expect(httpFail.source).toBe("github");

      mode = "network_error";
      const netFail = await client.call("system.updateStatus", { force: true });
      expect(netFail.supported).toBe(false);
      expect(netFail.available).toBe(false);
      expect(netFail.source).toBe("github");

      await client.close();
    } finally {
      await env.cleanup();
      rmSync(sandbox, { recursive: true, force: true });
    }
  });

  if (process.platform === "win32") {
    test("T29.7: upgrade-portable.ps1 performs zero-compile validation, backup, mirror deploy, and rejects incomplete prebuilt cleanly", () => {
      const sandbox = createTempDir("anna-t29-ps1-");
      const repoRoot = resolve(import.meta.dir, "..", "..", "..");
      const upgradeScript = join(repoRoot, "scripts", "upgrade-portable.ps1");
      const annaHome = join(sandbox, ".anna");
      const installDir = join(sandbox, "InstalledANNA");
      const prebuiltDir = join(sandbox, "PrebuiltReady");

      try {
        // Seed existing installation (v1)
        writePrebuiltRelease(installDir, {
          buildCommit: "aaaa111",
          builtAt: "2026-12-11T00:00:00Z",
          sourceRepoPath: repoRoot,
          installDir,
        });
        writeFileSync(join(installDir, "stale-file.txt"), "should be cleaned by MIR", "utf8");

        // 1. Incomplete prebuilt (missing nsh/annad.js) must fail fast without touching installDir
        writePrebuiltRelease(
          prebuiltDir,
          {
            buildCommit: "bbbb222",
            builtAt: "2026-12-12T00:00:00Z",
            sourceRepoPath: repoRoot,
            installDir: "C:\\Programs\\ANNA",
          },
          { omitFiles: ["nsh/annad.js"] },
        );

        const failRes = Bun.spawnSync(
          [
            "powershell.exe",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            upgradeScript,
            "-SourceRepo",
            repoRoot,
            "-InstallDir",
            installDir,
            "-PrebuiltDir",
            prebuiltDir,
            "-NoLaunch",
          ],
          { env: { ...process.env, ANNA_HOME: annaHome } },
        );
        expect(failRes.exitCode).not.toBe(0);
        // Existing install must remain untouched
        const stillV1 = JSON.parse(readFileSync(join(installDir, "nsh", "build-meta.json"), "utf8"));
        expect(stillV1.buildCommit).toBe("aaaa111");
        expect(existsSync(join(installDir, "stale-file.txt"))).toBe(true);

        // 2. Complete prebuilt -> fast mirror install + backup (.prev) + normalized installDir in build-meta.json
        writePrebuiltRelease(prebuiltDir, {
          buildCommit: "bbbb222",
          builtAt: "2026-12-12T00:00:00Z",
          sourceRepoPath: repoRoot,
          installDir: "C:\\Programs\\ANNA",
        });

        const okRes = Bun.spawnSync(
          [
            "powershell.exe",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            upgradeScript,
            "-SourceRepo",
            repoRoot,
            "-InstallDir",
            installDir,
            "-PrebuiltDir",
            prebuiltDir,
            "-NoLaunch",
          ],
          { env: { ...process.env, ANNA_HOME: annaHome } },
        );
        expect(okRes.exitCode).toBe(0);

        // Deployed build-meta.json has new commit & accurate installDir
        const installedMeta = JSON.parse(readFileSync(join(installDir, "nsh", "build-meta.json"), "utf8"));
        expect(installedMeta.buildCommit).toBe("bbbb222");
        expect(installedMeta.installDir).toBe(resolve(installDir));
        expect(existsSync(join(installDir, "stale-file.txt"))).toBe(false);

        // Backup (.prev) holds previous v1 installation
        const backupMeta = JSON.parse(readFileSync(join(`${installDir}.prev`, "nsh", "build-meta.json"), "utf8"));
        expect(backupMeta.buildCommit).toBe("aaaa111");
      } finally {
        rmSync(sandbox, { recursive: true, force: true });
      }
    });
  }
});
