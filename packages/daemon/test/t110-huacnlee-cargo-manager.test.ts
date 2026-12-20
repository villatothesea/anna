import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  compareCargoToolVersion,
  formatCargoToolUpdateLabel,
  isCargoToolVersionNewer,
  resolveCargoToolTarget,
  selectCargoToolAssetName,
} from "@anna/shared";
import {
  CargoCacheManager,
  HUACNLEE_CARGO_CHECKSUMS_ASSET_NAME,
  HUACNLEE_CARGO_LATEST_RELEASE_URL,
  resolveCargoTargetsDirs,
} from "../src/cargoCacheManager.ts";
import { resolveAnnaPaths } from "../src/config/paths.ts";
import { computeSha256Hex } from "../src/fastshManager.ts";
import { buildIsolatedWorktreeEnv, runWorktreeWarmup } from "../src/worktree/env-isolator.ts";
import { createTempDir, createTestDaemon, TestWsClient } from "./helpers.ts";

function makeFakeReleaseFetch(opts: {
  tag: string;
  assetName: string;
  archiveBytes: Uint8Array;
  sha256Override?: string;
}): { fetchFn: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const digest = opts.sha256Override ?? computeSha256Hex(opts.archiveBytes);
  const archiveUrl = `https://example.test/releases/${opts.tag}/${opts.assetName}`;
  const checksumUrl = `https://example.test/releases/${opts.tag}/${HUACNLEE_CARGO_CHECKSUMS_ASSET_NAME}`;

  const fetchFn = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    if (url === HUACNLEE_CARGO_LATEST_RELEASE_URL) {
      return new Response(
        JSON.stringify({
          tag_name: opts.tag,
          html_url: `https://github.com/huacnlee/cargo/releases/tag/${opts.tag}`,
          assets: [
            {
              name: opts.assetName,
              browser_download_url: archiveUrl,
              size: opts.archiveBytes.byteLength,
            },
            {
              name: HUACNLEE_CARGO_CHECKSUMS_ASSET_NAME,
              browser_download_url: checksumUrl,
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url === checksumUrl) {
      return new Response(`${digest}  ${opts.assetName}\n`, { status: 200 });
    }
    if (url === archiveUrl) {
      return new Response(Buffer.from(opts.archiveBytes), {
        status: 200,
        headers: { "Content-Length": String(opts.archiveBytes.byteLength) },
      });
    }
    return new Response("Not Found", { status: 404 });
  }) as typeof fetch;

  return { fetchFn, calls };
}

describe("T110 (C-145): huacnlee/cargo managed tool, SHA256 verification & zero-intrusion Rust env-isolator", () => {
  test("T110.1: asset selection covers Windows/macOS/Linux targets and version comparator handles -N patch revisions", () => {
    expect(selectCargoToolAssetName("win32", "x64", "v0.103.0-3")).toBe(
      "cargo-0.103.0-3-x86_64-pc-windows-msvc.zip",
    );
    expect(selectCargoToolAssetName("darwin", "arm64", "v0.103.0-3")).toBe(
      "cargo-0.103.0-3-aarch64-apple-darwin.tar.gz",
    );
    expect(selectCargoToolAssetName("darwin", "x64", "v0.103.0-3")).toBe(
      "cargo-0.103.0-3-x86_64-apple-darwin.tar.gz",
    );
    expect(selectCargoToolAssetName("linux", "x64", "v0.103.0-3")).toBe(
      "cargo-0.103.0-3-x86_64-unknown-linux-gnu.tar.gz",
    );
    expect(selectCargoToolAssetName("linux", "arm64", "v0.103.0-3")).toBe(
      "cargo-0.103.0-3-aarch64-unknown-linux-gnu.tar.gz",
    );
    expect(resolveCargoToolTarget("win32", "ia32")).toBeNull();

    expect(compareCargoToolVersion("0.103.0", "0.103.0-1")).toBe(-1);
    expect(compareCargoToolVersion("0.103.0-2", "0.103.0-3")).toBe(-1);
    expect(compareCargoToolVersion("0.103.0-3", "0.103.0-10")).toBe(-1);
    expect(isCargoToolVersionNewer("0.103.0-2", "0.103.0-3")).toBe(true);
    expect(isCargoToolVersionNewer("0.103.0-3", "0.103.0-3")).toBe(false);
    expect(formatCargoToolUpdateLabel("0.103.0-2", "0.103.0-3")).toBe("v0.103.0-2 → v0.103.0-3");
  });

  test("T110.2: SHA256 mismatch aborts install, deletes temp archive immediately, and leaves managed path clean", async () => {
    const tempRoot = createTempDir("anna-t110-sha-");
    try {
      const paths = resolveAnnaPaths(join(tempRoot, "anna-home"));
      const archiveBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
      const assetName = "cargo-0.103.0-3-x86_64-pc-windows-msvc.zip";
      const { fetchFn } = makeFakeReleaseFetch({
        tag: "v0.103.0-3",
        assetName,
        archiveBytes,
        sha256Override: "0".repeat(64),
      });

      const mgr = new CargoCacheManager({
        paths,
        platform: "win32",
        arch: "x64",
        fetchFn,
        extractArchive: async () => {
          throw new Error("extractArchive must not run on SHA256 mismatch");
        },
      });

      await expect(mgr.install()).rejects.toThrow(/SHA-256 mismatch/i);
      expect(existsSync(mgr.getManagedPath())).toBe(false);
      if (existsSync(mgr.getManagedDir())) {
        expect(readdirSync(mgr.getManagedDir())).toEqual([]);
      }
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test("T110.3: zero-intrusion env-isolator prepends managed huacnlee-cargo dir to PATH and skips .shared-cargo-target when enabled; falls back when disabled", async () => {
    const tempRoot = createTempDir("anna-t110-env-");
    try {
      const rustProjRoot = join(tempRoot, "rust-app");
      const wtPath = join(rustProjRoot, ".worktrees", "wt-1");
      mkdirSync(wtPath, { recursive: true });
      writeFileSync(join(rustProjRoot, "Cargo.toml"), '[package]\nname = "demo"\nversion = "0.1.0"\n', "utf8");
      const managedBinDir = join(tempRoot, "anna-home", "tools", "huacnlee-cargo");
      mkdirSync(managedBinDir, { recursive: true });

      const project = {
        id: "proj-rust",
        name: "rust-app",
        rootPath: rustProjRoot,
        integrationBranch: "main",
        copyUntracked: [],
      } as unknown as Parameters<typeof buildIsolatedWorktreeEnv>[0];

      // 1) Enabled (default cargoHomeDir = null): PATH starts with managed dir (Windows `;` & POSIX `:`),
      //    NO .shared-cargo-target injected, CARGO_FORK_AUTO_UPDATE=0 injected, CARGO_HOME untouched
      const winEnv = buildIsolatedWorktreeEnv(project, wtPath, "wt/r1", 1000, undefined, {
        huacnleeCargoBinDir: managedBinDir,
        huacnleeCargoHomeDir: null,
        platform: "win32",
        basePath: `C:\\Users\\demo\\.cargo\\bin;C:\\Windows\\System32`,
      });
      expect(winEnv.PATH!.startsWith(`${managedBinDir};`)).toBe(true);
      expect(winEnv.CARGO_TARGET_DIR).toBeUndefined();
      expect(winEnv.CARGO_FORK_AUTO_UPDATE).toBe("0");
      expect(winEnv.CARGO_HOME).toBeUndefined();

      // 1b) Enabled with custom cargoHomeDir: auto-creates directory & injects CARGO_HOME + CARGO_FORK_AUTO_UPDATE=0
      const customCargoHome = join(tempRoot, "custom-cargo-cache", "nested");
      expect(existsSync(customCargoHome)).toBe(false);
      const customHomeEnv = buildIsolatedWorktreeEnv(project, wtPath, "wt/r1", 1000, undefined, {
        huacnleeCargoBinDir: managedBinDir,
        huacnleeCargoHomeDir: customCargoHome,
        platform: "win32",
        basePath: `C:\\Users\\demo\\.cargo\\bin;C:\\Windows\\System32`,
      });
      expect(existsSync(customCargoHome)).toBe(true);
      expect(customHomeEnv.CARGO_HOME).toBe(customCargoHome);
      expect(customHomeEnv.CARGO_FORK_AUTO_UPDATE).toBe("0");
      expect(customHomeEnv.CARGO_TARGET_DIR).toBeUndefined();

      const posixEnv = buildIsolatedWorktreeEnv(project, wtPath, "wt/r1", 1000, undefined, {
        huacnleeCargoBinDir: "/home/demo/.anna/tools/huacnlee-cargo",
        platform: "linux",
        basePath: "/home/demo/.cargo/bin:/usr/bin",
      });
      expect(posixEnv.PATH).toBe("/home/demo/.anna/tools/huacnlee-cargo:/home/demo/.cargo/bin:/usr/bin");
      expect(posixEnv.CARGO_TARGET_DIR).toBeUndefined();
      expect(posixEnv.CARGO_FORK_AUTO_UPDATE).toBe("0");
      expect(posixEnv.CARGO_HOME).toBeUndefined();

      // Warmup also skips creating `.worktrees/.shared-cargo-target` when huacnlee/cargo is active
      const warmEnabled = await runWorktreeWarmup(project, wtPath, "wt/r1", 1000, {
        automationLocked: true,
        huacnleeCargoBinDir: managedBinDir,
        huacnleeCargoHomeDir: customCargoHome,
      });
      expect(warmEnabled.cargoSharedDir).toBeNull();
      expect(existsSync(join(rustProjRoot, ".worktrees", ".shared-cargo-target"))).toBe(false);

      // 2) Disabled (huacnleeCargoBinDir = null): restores legacy `.shared-cargo-target` behavior
      //    and does NOT inject CARGO_FORK_AUTO_UPDATE or custom CARGO_HOME
      const legacyEnv = buildIsolatedWorktreeEnv(project, wtPath, "wt/r1", 1000, undefined, {
        huacnleeCargoBinDir: null,
        huacnleeCargoHomeDir: customCargoHome,
        platform: "win32",
        basePath: `C:\\Users\\demo\\.cargo\\bin`,
      });
      expect(legacyEnv.CARGO_TARGET_DIR).toBe(join(rustProjRoot, ".worktrees", ".shared-cargo-target"));
      expect(legacyEnv.PATH ?? "").not.toContain(managedBinDir);
      expect(legacyEnv.CARGO_FORK_AUTO_UPDATE).toBeUndefined();
      expect(legacyEnv.CARGO_HOME).toBeUndefined();
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test("T110.4: end-to-end tools.cargo.* RPC lifecycle (getStatus cache, install, setEnabled persistence, update, uninstall)", async () => {
    const archiveV1 = new TextEncoder().encode("fake-zip-v1");
    const archiveV2 = new TextEncoder().encode("fake-zip-v2");
    let currentTag = "v0.103.0-2";
    let currentAsset = "cargo-0.103.0-2-x86_64-pc-windows-msvc.zip";
    let currentBytes = archiveV1;
    let nowMs = 1_700_000_000_000;
    let releaseFetches = 0;

    const dynamicFetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === HUACNLEE_CARGO_LATEST_RELEASE_URL) releaseFetches += 1;
      const { fetchFn } = makeFakeReleaseFetch({
        tag: currentTag,
        assetName: currentAsset,
        archiveBytes: currentBytes,
      });
      return fetchFn(input);
    }) as typeof fetch;

    const env = await createTestDaemon({
      cargoCacheOptions: {
        platform: "win32",
        arch: "x64",
        fetchFn: dynamicFetch,
        now: () => nowMs,
        execCommand: async () => ({
          exitCode: 0,
          stdout: `cargo ${currentTag.replace(/^v/, "")} (huacnlee/cargo)\n`,
          stderr: "",
        }),
        extractArchive: async (_archivePath, destDir, spec) => {
          mkdirSync(join(destDir, "nested"), { recursive: true });
          writeFileSync(join(destDir, "nested", spec.binaryName), "MZ-fake-cargo", "utf8");
        },
      },
    });

    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      // 1) Initial status: uninstalled, disabled by default, latestVersion fetched & cached (30m TTL)
      const st0 = await client.call("tools.cargo.getStatus", {});
      expect(st0.supported).toBe(true);
      expect(st0.installed).toBe(false);
      expect(st0.enabled).toBe(false);
      expect(st0.latestVersion).toBe("0.103.0-2");
      expect(st0.managedPath).toContain(join("tools", "huacnlee-cargo", "cargo.exe"));
      expect(releaseFetches).toBe(1);

      // Cached call within 30 min does NOT re-hit GitHub API
      await client.call("tools.cargo.getStatus", {});
      expect(releaseFetches).toBe(1);

      // 2) Install -> extracts to %ANNA_HOME%/tools/huacnlee-cargo/cargo.exe
      const inst = await client.call("tools.cargo.install", { autoEnable: false });
      expect(inst.ok).toBe(true);
      expect(inst.version).toBe("0.103.0-2");
      expect(existsSync(inst.installedPath)).toBe(true);
      expect(inst.status.installed).toBe(true);
      expect(inst.status.enabled).toBe(false);
      expect(env.daemon.cargoCacheManager.getActiveBinDirSync()).toBeNull();

      // 3) Enable toggle & custom cargoHomeDir persist to settings.repo & activate managed env config
      expect(st0.cargoHomeDir).toBeNull();
      const enabledSt = await client.call("tools.cargo.setEnabled", { enabled: true });
      expect(enabledSt.enabled).toBe(true);
      expect(env.daemon.repos.settings.getHuacnleeCargoEnabled()).toBe(true);
      expect(env.daemon.cargoCacheManager.getActiveBinDirSync()).toBe(
        env.daemon.cargoCacheManager.getManagedDir(),
      );
      expect(env.daemon.cargoCacheManager.getActiveEnvConfigSync()).toEqual({
        binDir: env.daemon.cargoCacheManager.getManagedDir(),
        cargoHomeDir: null,
      });

      // 3b) tools.cargo.setConfig persists custom cargoHomeDir & resets via null/empty
      const customDir = "E:\\CargoCache";
      const cfgSt = await client.call("tools.cargo.setConfig", { cargoHomeDir: customDir });
      expect(cfgSt.cargoHomeDir).toBe(customDir);
      expect(env.daemon.repos.settings.getHuacnleeCargoHomeDir()).toBe(customDir);
      expect(env.daemon.cargoCacheManager.getActiveEnvConfigSync()).toEqual({
        binDir: env.daemon.cargoCacheManager.getManagedDir(),
        cargoHomeDir: customDir,
      });
      // Preserves cargoHomeDir across unrelated settings.updateFullSettings() writes
      env.daemon.repos.settings.updateFullSettings({ theme: "dark" });
      expect(env.daemon.repos.settings.getHuacnleeCargoHomeDir()).toBe(customDir);

      // Clearing via empty string resets to null (default ~/.cargo)
      const clearedSt = await client.call("tools.cargo.setConfig", { cargoHomeDir: "   " });
      expect(clearedSt.cargoHomeDir).toBeNull();
      expect(env.daemon.repos.settings.getHuacnleeCargoHomeDir()).toBeNull();
      expect(env.daemon.cargoCacheManager.getActiveEnvConfigSync()).toEqual({
        binDir: env.daemon.cargoCacheManager.getManagedDir(),
        cargoHomeDir: null,
      });

      // 4) Upstream publishes v0.103.0-3 -> forceRefresh detects updateAvailable
      currentTag = "v0.103.0-3";
      currentAsset = "cargo-0.103.0-3-x86_64-pc-windows-msvc.zip";
      currentBytes = archiveV2;
      nowMs += 5_000;
      const stCheck = await client.call("tools.cargo.getStatus", { forceRefresh: true });
      expect(stCheck.updateAvailable).toBe(true);
      expect(stCheck.updateLabel).toBe("v0.103.0-2 → v0.103.0-3");

      // 5) Update -> installs v0.103.0-3, clears updateAvailable, preserves enabled=true
      const upd = await client.call("tools.cargo.update", {});
      expect(upd.ok).toBe(true);
      expect(upd.previousVersion).toBe("0.103.0-2");
      expect(upd.version).toBe("0.103.0-3");
      expect(upd.status.updateAvailable).toBe(false);
      expect(upd.status.enabled).toBe(true);

      // 6) Uninstall -> disables, removes managed binary & deactivates bin dir
      const afterUninstall = await client.call("tools.cargo.uninstall", {});
      expect(afterUninstall.installed).toBe(false);
      expect(afterUninstall.enabled).toBe(false);
      expect(existsSync(inst.installedPath)).toBe(false);
      expect(env.daemon.cargoCacheManager.getActiveBinDirSync()).toBeNull();
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T110.5 (C-151): resolveCargoTargetsDirs exposes effectiveTargetsDir and resolves symlink/Junction realpath", async () => {
    const tempRoot = createTempDir("anna-t110-targets-");
    try {
      const fakeHome = join(tempRoot, "home");
      const dotCargo = join(fakeHome, ".cargo");
      const realSharedTargets = join(tempRoot, "SharedCargo", "huacnlee-targets");
      mkdirSync(dotCargo, { recursive: true });
      mkdirSync(realSharedTargets, { recursive: true });

      const linkTargets = join(dotCargo, "targets");
      symlinkSync(realSharedTargets, linkTargets, process.platform === "win32" ? "junction" : "dir");

      const resolvedDefault = resolveCargoTargetsDirs(
        null,
        { USERPROFILE: fakeHome, HOME: fakeHome },
        process.platform,
      );
      expect(resolvedDefault.effectiveTargetsDir.toLowerCase()).toBe(linkTargets.toLowerCase());
      expect(resolvedDefault.resolvedTargetsDir?.toLowerCase()).toBe(realSharedTargets.toLowerCase());

      const customHome = join(tempRoot, "custom-cargo");
      const customTargets = join(customHome, "targets");
      mkdirSync(customTargets, { recursive: true });
      const resolvedCustom = resolveCargoTargetsDirs(
        customHome,
        { USERPROFILE: fakeHome, HOME: fakeHome },
        process.platform,
      );
      expect(resolvedCustom.effectiveTargetsDir.toLowerCase()).toBe(customTargets.toLowerCase());
      expect(resolvedCustom.resolvedTargetsDir?.toLowerCase()).toBe(customTargets.toLowerCase());
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
