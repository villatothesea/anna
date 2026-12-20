import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { AnnaDaemon } from "../src/daemon.ts";
import {
  resolveRunningMobileApkDir,
  syncMobileOtaToDir,
} from "../src/server/mobile-apk.ts";
import { createTestGitRepo } from "./helpers.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "anna-t118-ota-sync-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFileEnsureDir(filePath: string, data: string | Uint8Array): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, data);
}

function sha256Hex(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // ignore Windows temp cleanup delay
    }
  }
});

describe("T118: Automatic mobile-ota artifact sync to running portable dist/mobile", () => {
  test("T118.1: syncMobileOtaToDir syncs newer webBundleBuiltAt atomically, preserves APK metadata, and skips stale/same-dir sources", () => {
    const root = makeTempDir();
    const portableMobileDir = join(root, "portable", "dist", "mobile");
    const sourceMobileDir = join(root, "repo", "dist", "mobile");

    const oldZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 1, 1, 1]);
    const newZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 2, 2, 2, 2, 9]);

    // Portable dir starts with APK metadata + older OTA bundle
    writeFileEnsureDir(join(portableMobileDir, "ANNA-Mobile.apk"), new Uint8Array([0x50, 0x4b, 9, 9]));
    writeFileEnsureDir(join(portableMobileDir, "web-bundle.zip"), oldZip);
    writeFileEnsureDir(
      join(portableMobileDir, "version.json"),
      JSON.stringify({
        version: "1.3.0",
        versionCode: 130,
        buildTime: "2026-12-10T00:00:00.000Z",
        notes: "Native APK 1.3.0",
        webBundleVersion: "1.3.0-ota.1",
        webBundleBuiltAt: "2026-12-18T10:00:00.000Z",
        minNativeVersionCode: 120,
      }),
    );

    // Source repo builds newer OTA bundle (with OTA fields only, omitting APK buildTime/notes)
    writeFileEnsureDir(join(sourceMobileDir, "web-bundle.zip"), newZip);
    writeFileEnsureDir(
      join(sourceMobileDir, "version.json"),
      JSON.stringify({
        webBundleVersion: "1.3.0-ota.2",
        webBundleBuiltAt: "2026-12-20T08:30:00.000Z",
        minNativeVersionCode: 120,
      }),
    );

    const res = syncMobileOtaToDir({
      sourceDirs: [sourceMobileDir],
      targetDir: portableMobileDir,
    });
    expect(res.synced).toBe(true);
    expect(res.reason).toBe("newer_web_bundle_built_at");
    expect(res.sourceDir).toBe(resolve(sourceMobileDir));
    expect(res.sourceBuiltAt).toBe("2026-12-20T08:30:00.000Z");

    // Target zip updated to new bytes
    const syncedZip = new Uint8Array(readFileSync(join(portableMobileDir, "web-bundle.zip")));
    expect(sha256Hex(syncedZip)).toBe(sha256Hex(newZip));

    // Target version.json merged new OTA fields while preserving existing APK fields
    const syncedMeta = JSON.parse(readFileSync(join(portableMobileDir, "version.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(syncedMeta.webBundleVersion).toBe("1.3.0-ota.2");
    expect(syncedMeta.webBundleBuiltAt).toBe("2026-12-20T08:30:00.000Z");
    expect(syncedMeta.version).toBe("1.3.0");
    expect(syncedMeta.versionCode).toBe(130);
    expect(syncedMeta.buildTime).toBe("2026-12-10T00:00:00.000Z");
    expect(syncedMeta.notes).toBe("Native APK 1.3.0");

    // Second call with same source -> up_to_date (no-op)
    const second = syncMobileOtaToDir({
      sourceDirs: [sourceMobileDir],
      targetDir: portableMobileDir,
    });
    expect(second.synced).toBe(false);
    expect(second.reason).toBe("up_to_date");

    // Portable layout detection helper
    const portableNshDir = join(root, "portable", "nsh");
    mkdirSync(portableNshDir, { recursive: true });
    expect(resolveRunningMobileApkDir({ runtimeDir: portableNshDir })).toBe(resolve(portableMobileDir));
    const devServerDir = join(root, "dev-checkout", "packages", "daemon", "src", "server");
    mkdirSync(devServerDir, { recursive: true });
    expect(resolveRunningMobileApkDir({ runtimeDir: devServerDir })).toBeNull();
  });

  test("T118.2: GET /api/mobile/version auto-syncs newer managed project OTA bundle into running portable mobileApkDir", async () => {
    const root = makeTempDir();
    const portableMobileDir = join(root, "portable-install", "dist", "mobile");
    const repoDir = await createTestGitRepo(root, "PROJECT-ANNA");
    mkdirSync(join(repoDir, "apps", "mobile-demo"), { recursive: true });

    const apkBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 7, 7, 7]);
    const oldZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 10, 20, 30]);
    const freshZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 40, 50, 60, 70]);

    writeFileEnsureDir(join(portableMobileDir, "ANNA-Mobile.apk"), apkBytes);
    writeFileEnsureDir(join(portableMobileDir, "web-bundle.zip"), oldZip);
    writeFileEnsureDir(
      join(portableMobileDir, "version.json"),
      JSON.stringify({
        version: "1.5.0",
        versionCode: 150,
        webBundleVersion: "1.5.0-ota.1",
        webBundleBuiltAt: "2026-12-19T01:00:00.000Z",
        minNativeVersionCode: 150,
      }),
    );

    // Newer OTA built in source repo
    writeFileEnsureDir(join(repoDir, "dist", "mobile", "web-bundle.zip"), freshZip);
    writeFileEnsureDir(
      join(repoDir, "dist", "mobile", "version.json"),
      JSON.stringify({
        version: "1.5.0",
        versionCode: 150,
        webBundleVersion: "1.5.0-ota.2",
        webBundleBuiltAt: "2026-12-20T12:00:00.000Z",
        minNativeVersionCode: 150,
      }),
    );

    const daemon = new AnnaDaemon({
      annaHome: join(root, ".anna"),
      host: "127.0.0.1",
      port: 0,
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
      mobileApkDir: portableMobileDir,
      resolveRequestIp: () => "192.168.1.55",
    });
    const info = daemon.start();
    try {
      await daemon.projectService.createProject({
        name: "PROJECT ANNA",
        rootPath: repoDir,
        orchestratorCli: "antigravity",
      });

      const verRes = await fetch(`${info.httpUrl}/api/mobile/version`);
      expect(verRes.status).toBe(200);
      const body = (await verRes.json()) as {
        available: boolean;
        webBundleVersion?: string;
        webBundleBuiltAt?: string;
        webBundleSha256?: string;
        webBundleSize?: number;
      };
      expect(body.available).toBe(true);
      expect(body.webBundleVersion).toBe("1.5.0-ota.2");
      expect(body.webBundleBuiltAt).toBe("2026-12-20T12:00:00.000Z");
      expect(body.webBundleSha256).toBe(sha256Hex(freshZip));
      expect(body.webBundleSize).toBe(freshZip.byteLength);

      // Verify portable install directory itself was atomically updated on disk
      const diskZip = new Uint8Array(readFileSync(join(portableMobileDir, "web-bundle.zip")));
      expect(sha256Hex(diskZip)).toBe(sha256Hex(freshZip));

      const dlRes = await fetch(`${info.httpUrl}/api/mobile/web-bundle.zip`);
      expect(dlRes.status).toBe(200);
      expect(sha256Hex(new Uint8Array(await dlRes.arrayBuffer()))).toBe(sha256Hex(freshZip));
    } finally {
      await daemon.stop();
    }
  });

  test("T118.3: ReleaseService completing a mobile-ota release proactively syncs artifacts to running portable mobileApkDir", async () => {
    const root = makeTempDir();
    const portableMobileDir = join(root, "portable-install", "dist", "mobile");
    const repoDir = await createTestGitRepo(root, "PROJECT-ANNA-REL");
    mkdirSync(join(repoDir, "apps", "mobile-demo"), { recursive: true });

    const oldZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
    const releaseZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 9, 8, 7, 6, 5]);

    writeFileEnsureDir(join(portableMobileDir, "web-bundle.zip"), oldZip);
    writeFileEnsureDir(
      join(portableMobileDir, "version.json"),
      JSON.stringify({
        version: "2.0.0",
        versionCode: 200,
        webBundleVersion: "2.0.0-ota.1",
        webBundleBuiltAt: "2026-12-19T00:00:00.000Z",
      }),
    );

    writeFileEnsureDir(join(repoDir, "dist", "mobile", "web-bundle.zip"), releaseZip);
    writeFileEnsureDir(
      join(repoDir, "dist", "mobile", "version.json"),
      JSON.stringify({
        version: "2.0.0",
        versionCode: 200,
        webBundleVersion: "2.0.0-ota.2",
        webBundleBuiltAt: "2026-12-20T14:00:00.000Z",
      }),
    );

    const daemon = new AnnaDaemon({
      annaHome: join(root, ".anna"),
      host: "127.0.0.1",
      port: 0,
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
      mobileApkDir: portableMobileDir,
    });
    daemon.start();
    try {
      const project = await daemon.projectService.createProject({
        name: "PROJECT ANNA",
        rootPath: repoDir,
        orchestratorCli: "antigravity",
      });

      // Settle mobile-ota release via ReleaseService (recordRelease exercises settleReleaseAtomically directly)
      await daemon.releaseService.recordRelease({
        projectId: project.id,
        channelId: "mobile-ota",
        channelName: "Mobile OTA",
        version: "2.0.0-ota.2",
        artifactPaths: ["dist/mobile/web-bundle.zip"],
        summaryMd: "Mobile OTA v2.0.0-ota.2",
      });

      // Even BEFORE any HTTP request hits /api/mobile/version, portable dist/mobile is ALREADY synced!
      const syncedMeta = JSON.parse(readFileSync(join(portableMobileDir, "version.json"), "utf8")) as {
        webBundleVersion?: string;
        webBundleBuiltAt?: string;
      };
      expect(syncedMeta.webBundleVersion).toBe("2.0.0-ota.2");
      expect(syncedMeta.webBundleBuiltAt).toBe("2026-12-20T14:00:00.000Z");
      const syncedZip = new Uint8Array(readFileSync(join(portableMobileDir, "web-bundle.zip")));
      expect(sha256Hex(syncedZip)).toBe(sha256Hex(releaseZip));
    } finally {
      await daemon.stop();
    }
  });
});
