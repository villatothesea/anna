import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { AnnaDaemon } from "../src/daemon.ts";
import {
  buildMobileApkSearchCandidates,
  MOBILE_APK_DOWNLOAD_URL,
  MOBILE_WEB_BUNDLE_URL,
  pickMobileRepoRoot,
  readMobileWebBundleChunk,
  resolveMobileApkFile,
  resolveMobileApkVersion,
  resolveMobileVersionInfo,
  WEB_BUNDLE_CHUNK_MAX_BYTES,
} from "../src/server/mobile-apk.ts";
import { TestWsClient } from "./helpers.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "anna-mobile-apk-test-"): string {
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
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors on Windows
    }
  }
});

describe("Mobile APK resolver priority and fallback metadata", () => {
  test("returns available: false when no APK exists", () => {
    const repoRoot = makeTempDir();
    const res = resolveMobileApkVersion({ repoRoot });
    expect(res).toEqual({
      available: false,
      error: "APK not built yet",
    });
  });

  test("prefers dist/mobile/ANNA-Mobile.apk + version.json over dist-apk and gradle outputs", () => {
    const repoRoot = makeTempDir();
    const distApk = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
    const fallbackApk = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 9, 9, 9]);

    writeFileEnsureDir(join(repoRoot, "dist", "mobile", "ANNA-Mobile.apk"), distApk);
    writeFileEnsureDir(
      join(repoRoot, "dist", "mobile", "version.json"),
      JSON.stringify({
        version: "1.4.2",
        versionCode: 10402,
        buildTime: "2026-12-13T01:23:45.000Z",
        notes: "Fix LAN reconnect",
      }),
    );
    writeFileEnsureDir(
      join(repoRoot, "apps", "mobile-demo", "dist-apk", "ANNA-Mobile.apk"),
      fallbackApk,
    );
    writeFileEnsureDir(
      join(
        repoRoot,
        "apps",
        "mobile-demo",
        "android",
        "app",
        "build",
        "outputs",
        "apk",
        "debug",
        "app-debug.apk",
      ),
      fallbackApk,
    );

    const res = resolveMobileApkVersion({ repoRoot });
    expect(res.available).toBe(true);
    if (!res.available) return;
    expect(res.version).toBe("1.4.2");
    expect(res.versionCode).toBe(10402);
    expect(res.buildTime).toBe("2026-12-13T01:23:45.000Z");
    expect(res.notes).toBe("Fix LAN reconnect");
    expect(res.apkUrl).toBe(MOBILE_APK_DOWNLOAD_URL);
    expect(res.sizeBytes).toBe(distApk.byteLength);
    expect(res.sha256).toBe(sha256Hex(distApk));
  });

  test("falls back to apps/mobile-demo/dist-apk and synthesizes metadata from package.json & file stat", () => {
    const repoRoot = makeTempDir();
    const apkBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 11, 22, 33, 44, 55]);

    writeFileEnsureDir(
      join(repoRoot, "apps", "mobile-demo", "package.json"),
      JSON.stringify({ name: "@anna/mobile-demo", version: "2.3.4" }),
    );
    writeFileEnsureDir(
      join(repoRoot, "apps", "mobile-demo", "dist-apk", "ANNA-Mobile.apk"),
      apkBytes,
    );

    const res = resolveMobileApkVersion({ repoRoot });
    expect(res.available).toBe(true);
    if (!res.available) return;
    expect(res.version).toBe("2.3.4");
    expect(res.versionCode).toBeGreaterThan(0);
    expect(Number.isNaN(Date.parse(res.buildTime))).toBe(false);
    expect(res.notes).toBe("");
    expect(res.apkUrl).toBe("/api/mobile/ANNA-Mobile.apk");
    expect(res.sizeBytes).toBe(apkBytes.byteLength);
    expect(res.sha256).toBe(sha256Hex(apkBytes));
  });

  test("falls back to gradle debug output APK when dist/mobile and dist-apk are absent", () => {
    const repoRoot = makeTempDir();
    const debugApk = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 77, 88]);

    writeFileEnsureDir(
      join(repoRoot, "apps", "mobile-demo", "package.json"),
      JSON.stringify({ version: "1.0.9" }),
    );
    writeFileEnsureDir(
      join(
        repoRoot,
        "apps",
        "mobile-demo",
        "android",
        "app",
        "build",
        "outputs",
        "apk",
        "debug",
        "app-debug.apk",
      ),
      debugApk,
    );

    const res = resolveMobileApkVersion({ repoRoot });
    expect(res.available).toBe(true);
    if (!res.available) return;
    expect(res.version).toBe("1.0.9");
    expect(res.sizeBytes).toBe(debugApk.byteLength);
    expect(res.sha256).toBe(sha256Hex(debugApk));
  });
});

describe("Mobile APK search chain for portable & dev layouts", () => {
  test("portable layout: annad.js under <root>/nsh resolves <root>/dist/mobile", () => {
    const root = makeTempDir();
    const runtimeDir = join(root, "install", "nsh");
    mkdirSync(runtimeDir, { recursive: true });
    const apk = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 5, 6, 7]);
    writeFileEnsureDir(join(root, "install", "dist", "mobile", "ANNA-Mobile.apk"), apk);
    writeFileEnsureDir(
      join(root, "install", "dist", "mobile", "version.json"),
      JSON.stringify({ version: "1.2.3", versionCode: 6 }),
    );

    const candidates = buildMobileApkSearchCandidates({
      runtimeDir,
      cwd: makeTempDir(),
      devRepoRoot: join(root, "no-repo"),
    });
    const file = resolveMobileApkFile({ repoRoot: root, candidates });
    expect(file?.apkPath).toBe(resolve(root, "install", "dist", "mobile", "ANNA-Mobile.apk"));

    const res = resolveMobileApkVersion({ repoRoot: root, candidates });
    expect(res.available).toBe(true);
    if (!res.available) return;
    expect(res.version).toBe("1.2.3");
    expect(res.versionCode).toBe(6);
    expect(res.sha256).toBe(sha256Hex(apk));
  });

  test("ANNA_MOBILE_APK_DIR wins over portable dist/mobile; fallback repo roots are last; paths deduped", () => {
    const root = makeTempDir();
    const runtimeDir = join(root, "install", "nsh");
    const envDir = join(root, "custom-apk");
    const envApk = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 42]);
    writeFileEnsureDir(join(root, "install", "dist", "mobile", "ANNA-Mobile.apk"), new Uint8Array([1]));
    writeFileEnsureDir(join(envDir, "ANNA-Mobile.apk"), envApk);

    const candidates = buildMobileApkSearchCandidates({
      runtimeDir,
      envApkDir: envDir,
      cwd: join(root, "install"),
      devRepoRoot: join(root, "no-repo"),
      fallbackRepoRoots: [join(root, "source-repo"), join(root, "install")],
    });
    const apkPaths = candidates.map((c) => c.apkPath);
    expect(apkPaths[0]).toBe(resolve(envDir, "ANNA-Mobile.apk"));
    expect(apkPaths[1]).toBe(resolve(root, "install", "dist", "mobile", "ANNA-Mobile.apk"));
    expect(new Set(apkPaths).size).toBe(apkPaths.length);
    expect(apkPaths[apkPaths.length - 1]).toBe(
      resolve(root, "source-repo", "dist", "mobile", "ANNA-Mobile.apk"),
    );

    const res = resolveMobileApkVersion({ repoRoot: root, candidates });
    expect(res.available).toBe(true);
    if (!res.available) return;
    expect(res.sha256).toBe(sha256Hex(envApk));
  });

  test("falls back to managed/source repo dist/mobile when portable dir has no APK", () => {
    const root = makeTempDir();
    const sourceRepo = join(root, "ANNA");
    const apk = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 99]);
    writeFileEnsureDir(join(sourceRepo, "dist", "mobile", "ANNA-Mobile.apk"), apk);
    writeFileEnsureDir(
      join(sourceRepo, "apps", "mobile-demo", "package.json"),
      JSON.stringify({ version: "3.1.0" }),
    );

    const devRepoRoot = join(root, "no-repo");
    const candidates = buildMobileApkSearchCandidates({
      runtimeDir: join(root, "install", "nsh"),
      cwd: makeTempDir(),
      devRepoRoot,
      fallbackRepoRoots: [sourceRepo],
    });
    const repoRoot = pickMobileRepoRoot([devRepoRoot, sourceRepo], devRepoRoot);
    expect(repoRoot).toBe(resolve(sourceRepo));
    const res = resolveMobileApkVersion({ repoRoot, candidates });
    expect(res.available).toBe(true);
    if (!res.available) return;
    expect(res.version).toBe("3.1.0");
    expect(res.sha256).toBe(sha256Hex(apk));
  });

  test("daemon honours ANNA_MOBILE_APK_DIR when no explicit mobileApkOptions are injected", async () => {
    const root = makeTempDir();
    const envDir = join(root, "env-apk");
    const apk = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 3, 5, 7]);
    writeFileEnsureDir(join(envDir, "ANNA-Mobile.apk"), apk);
    writeFileEnsureDir(
      join(envDir, "version.json"),
      JSON.stringify({ version: "9.9.9", versionCode: 999, buildTime: "2026-12-14T00:00:00.000Z" }),
    );

    const prevEnv = process.env.ANNA_MOBILE_APK_DIR;
    process.env.ANNA_MOBILE_APK_DIR = envDir;
    const daemon = new AnnaDaemon({
      annaHome: join(root, ".anna"),
      host: "127.0.0.1",
      port: 0,
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
      resolveRequestIp: () => "192.168.1.88",
    });
    const info = daemon.start();
    try {
      const res = await fetch(`${info.httpUrl}/api/mobile/version`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { available: boolean; version?: string; sha256?: string };
      expect(body.available).toBe(true);
      expect(body.version).toBe("9.9.9");
      expect(body.sha256).toBe(sha256Hex(apk));

      const dl = await fetch(`${info.httpUrl}/api/mobile/ANNA-Mobile.apk`);
      expect(dl.status).toBe(200);
      expect(sha256Hex(new Uint8Array(await dl.arrayBuffer()))).toBe(sha256Hex(apk));
    } finally {
      await daemon.stop();
      if (prevEnv === undefined) delete process.env.ANNA_MOBILE_APK_DIR;
      else process.env.ANNA_MOBILE_APK_DIR = prevEnv;
    }
  });
});

describe("Daemon HTTP /api/mobile/* OTA endpoints & route coexistence", () => {
  test("serves version check, APK streaming download, /download alias, CORS, /m, and WS JSON-RPC without interference", async () => {
    const root = makeTempDir();
    const repoRoot = join(root, "repo");
    const mobileDistDir = join(repoRoot, "apps", "mobile-demo", "dist");
    writeFileEnsureDir(
      join(mobileDistDir, "index.html"),
      "<!doctype html><html><body>ANNA Mobile Web</body></html>",
    );

    const daemon = new AnnaDaemon({
      annaHome: join(root, ".anna"),
      host: "127.0.0.1",
      port: 0,
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
      mobileDistDir,
      mobileApkOptions: { repoRoot },
      // Simulate LAN mobile client IP to ensure /api/mobile/* requires no complex auth
      resolveRequestIp: () => "192.168.1.88",
    });

    const info = daemon.start();
    try {
      // 1. CORS preflight
      const optRes = await fetch(`${info.httpUrl}/api/mobile/version`, { method: "OPTIONS" });
      expect(optRes.status).toBe(204);
      expect(optRes.headers.get("access-control-allow-origin")).toBe("*");

      // 2. When APK is not built yet
      const v0Res = await fetch(`${info.httpUrl}/api/mobile/version`);
      expect(v0Res.status).toBe(200);
      expect(v0Res.headers.get("access-control-allow-origin")).toBe("*");
      expect(v0Res.headers.get("cache-control")).toBe("no-store");
      expect(await v0Res.json()).toEqual({
        available: false,
        error: "APK not built yet",
      });

      const dlMissing = await fetch(`${info.httpUrl}/api/mobile/ANNA-Mobile.apk`);
      expect(dlMissing.status).toBe(404);
      expect(dlMissing.headers.get("access-control-allow-origin")).toBe("*");
      expect(await dlMissing.json()).toEqual({ error: "APK not built yet" });

      const dlAliasMissing = await fetch(`${info.httpUrl}/api/mobile/download`);
      expect(dlAliasMissing.status).toBe(404);

      // 3. Place APK + version.json into dist/mobile
      const apkPayload = new Uint8Array(4096);
      apkPayload.set([0x50, 0x4b, 0x03, 0x04], 0);
      for (let i = 4; i < apkPayload.length; i++) {
        apkPayload[i] = i & 0xff;
      }
      const expectedSha = sha256Hex(apkPayload);

      writeFileEnsureDir(join(repoRoot, "dist", "mobile", "ANNA-Mobile.apk"), apkPayload);
      writeFileEnsureDir(
        join(repoRoot, "dist", "mobile", "version.json"),
        JSON.stringify({
          version: "1.2.0",
          versionCode: 120,
          buildTime: "2026-12-13T09:50:00.000Z",
          notes: "OTA support",
        }),
      );

      // 4. Version endpoint returns full metadata
      const v1Res = await fetch(`${info.httpUrl}/api/mobile/version`);
      expect(v1Res.status).toBe(200);
      expect(v1Res.headers.get("access-control-allow-origin")).toBe("*");
      expect(await v1Res.json()).toEqual({
        available: true,
        version: "1.2.0",
        versionCode: 120,
        buildTime: "2026-12-13T09:50:00.000Z",
        notes: "OTA support",
        apkUrl: "/api/mobile/ANNA-Mobile.apk",
        sha256: expectedSha,
        sizeBytes: apkPayload.byteLength,
      });

      // 5. Primary APK download endpoint streams exact bytes with required headers
      const dlRes = await fetch(`${info.httpUrl}/api/mobile/ANNA-Mobile.apk`);
      expect(dlRes.status).toBe(200);
      expect(dlRes.headers.get("access-control-allow-origin")).toBe("*");
      expect(dlRes.headers.get("content-type")).toBe("application/vnd.android.package-archive");
      expect(dlRes.headers.get("content-disposition")).toBe(
        'attachment; filename="ANNA-Mobile.apk"',
      );
      expect(dlRes.headers.get("content-length")).toBe(String(apkPayload.byteLength));
      expect(dlRes.headers.get("cache-control")).toBe("no-store");
      const dlBytes = new Uint8Array(await dlRes.arrayBuffer());
      expect(dlBytes.byteLength).toBe(apkPayload.byteLength);
      expect(sha256Hex(dlBytes)).toBe(expectedSha);

      // 6. Alias /api/mobile/download works identically
      const aliasRes = await fetch(`${info.httpUrl}/api/mobile/download`);
      expect(aliasRes.status).toBe(200);
      expect(aliasRes.headers.get("content-type")).toBe("application/vnd.android.package-archive");
      expect(aliasRes.headers.get("content-disposition")).toBe(
        'attachment; filename="ANNA-Mobile.apk"',
      );
      expect(aliasRes.headers.get("content-length")).toBe(String(apkPayload.byteLength));
      expect(aliasRes.headers.get("cache-control")).toBe("no-store");
      expect(sha256Hex(new Uint8Array(await aliasRes.arrayBuffer()))).toBe(expectedSha);

      // 7. HEAD request returns metadata headers without body
      const headRes = await fetch(`${info.httpUrl}/api/mobile/ANNA-Mobile.apk`, {
        method: "HEAD",
      });
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get("content-length")).toBe(String(apkPayload.byteLength));
      expect(headRes.headers.get("content-type")).toBe("application/vnd.android.package-archive");
      expect((await headRes.arrayBuffer()).byteLength).toBe(0);

      // 8. Existing /m static web route still works
      const mRes = await fetch(`${info.httpUrl}/m`);
      expect(mRes.status).toBe(200);
      expect(await mRes.text()).toContain("ANNA Mobile Web");

      // 9. Existing WebSocket JSON-RPC still works (via paired device token on LAN IP)
      const pair = daemon.remoteService.createPairing();
      const exchanged = daemon.remoteService.exchangePairing({
        pairingCode: pair.pairingCode,
        deviceName: "Test Phone",
        deviceType: "mobile",
      });
      const rpcRes = await new Promise<{ id: number; result?: unknown; error?: unknown }>(
        (resolvePromise, rejectPromise) => {
          const ws = new WebSocket(
            `${info.wsUrl}?token=${encodeURIComponent(exchanged.deviceToken)}`,
          );
          const timer = setTimeout(() => {
            ws.close();
            rejectPromise(new Error("WebSocket RPC timed out"));
          }, 5000);
          ws.onopen = () => {
            ws.send(JSON.stringify({ jsonrpc: "2.0", id: 42, method: "remote.getConfig" }));
          };
          ws.onmessage = (ev) => {
            // Skip server-pushed notifications (e.g. device presence events) until the RPC reply arrives.
            const msg = JSON.parse(String(ev.data)) as { id?: number; result?: unknown };
            if (msg.id !== 42) return;
            clearTimeout(timer);
            ws.close();
            resolvePromise(msg as { id: number; result?: unknown });
          };
          ws.onerror = (err) => {
            clearTimeout(timer);
            rejectPromise(err);
          };
        },
      );
      expect(rpcRes.id).toBe(42);
      expect(rpcRes.error).toBeUndefined();
    } finally {
      await daemon.stop();
    }
  });
});

function buildFakeZip(totalBytes: number, seed = 7): Uint8Array {
  const buf = new Uint8Array(totalBytes);
  buf.set([0x50, 0x4b, 0x03, 0x04], 0);
  for (let i = 4; i < totalBytes; i++) buf[i] = (i * seed + 13) & 0xff;
  return buf;
}

describe("Mobile web bundle (front-end hot update) resolver & chunk reader", () => {
  test("version info adds webBundle* fields only when web-bundle.zip exists; APK check unaffected", () => {
    const repoRoot = makeTempDir();
    const distMobile = join(repoRoot, "dist", "mobile");

    // No APK, no bundle: legacy shape unchanged.
    expect(resolveMobileVersionInfo({ repoRoot })).toEqual({ available: false, error: "APK not built yet" });

    // Bundle without APK: APK still reported unavailable, bundle fields present.
    const zip = buildFakeZip(10_000);
    writeFileEnsureDir(join(distMobile, "web-bundle.zip"), zip);
    writeFileEnsureDir(join(distMobile, "version.json"), JSON.stringify({ version: "1.3.0", webBundleVersion: "1.3.0-web.4" }));
    expect(resolveMobileVersionInfo({ repoRoot })).toEqual({
      available: false,
      error: "APK not built yet",
      webBundleVersion: "1.3.0-web.4",
      webBundleSha256: sha256Hex(zip),
      webBundleSize: zip.byteLength,
      webBundleUrl: MOBILE_WEB_BUNDLE_URL,
    });

    // APK + bundle: both sets of fields.
    const apk = buildFakeZip(2048, 3);
    writeFileEnsureDir(join(distMobile, "ANNA-Mobile.apk"), apk);
    const info = resolveMobileVersionInfo({ repoRoot });
    expect(info).toMatchObject({
      available: true,
      version: "1.3.0",
      sha256: sha256Hex(apk),
      webBundleVersion: "1.3.0-web.4",
      webBundleSha256: sha256Hex(zip),
      webBundleUrl: "/api/mobile/web-bundle.zip",
    });
  });

  test("web bundle version falls back to version.json version, then a content-derived sha id", () => {
    const repoRoot = makeTempDir();
    const distMobile = join(repoRoot, "dist", "mobile");
    const zip = buildFakeZip(512);
    writeFileEnsureDir(join(distMobile, "web-bundle.zip"), zip);
    expect(resolveMobileVersionInfo({ repoRoot }).webBundleVersion).toBe(`sha-${sha256Hex(zip).slice(0, 12)}`);
    writeFileEnsureDir(join(distMobile, "version.json"), JSON.stringify({ version: "2.0.0" }));
    expect(resolveMobileVersionInfo({ repoRoot }).webBundleVersion).toBe("2.0.0");
  });

  test("portable layout: <root>/nsh runtime finds <root>/dist/mobile/web-bundle.zip", () => {
    const root = makeTempDir();
    const zip = buildFakeZip(4096);
    writeFileEnsureDir(join(root, "dist", "mobile", "web-bundle.zip"), zip);
    const options = {
      repoRoot: root,
      candidates: buildMobileApkSearchCandidates({
        runtimeDir: join(root, "nsh"),
        cwd: join(root, "elsewhere"),
        devRepoRoot: join(root, "no-repo"),
      }),
    };
    expect(resolveMobileVersionInfo(options).webBundleSha256).toBe(sha256Hex(zip));
    expect(readMobileWebBundleChunk(options, { offset: 0 }).totalSize).toBe(zip.byteLength);
  });

  test("chunked reads reassemble byte-exact; default/max chunk sizes, eof, offset bounds and missing file", () => {
    const repoRoot = makeTempDir();
    const options = { repoRoot };
    // Missing bundle → NOT_FOUND RPC error, never a crash.
    expect(() => readMobileWebBundleChunk(options, { offset: 0 })).toThrow(/Web bundle not built yet/);

    const zip = buildFakeZip(700 * 1024 + 123);
    writeFileEnsureDir(join(repoRoot, "dist", "mobile", "web-bundle.zip"), zip);
    const sha = sha256Hex(zip);

    const first = readMobileWebBundleChunk(options, { offset: 0 });
    expect(first.bytesRead).toBe(256 * 1024); // default 256 KiB
    expect(first).toMatchObject({ offset: 0, totalSize: zip.byteLength, sha256: sha, eof: false });
    expect(first.version).toBe(`sha-${sha.slice(0, 12)}`);

    // Requests above the 512 KiB ceiling are clamped.
    const big = readMobileWebBundleChunk(options, { offset: 0, length: 4 * 1024 * 1024 });
    expect(big.bytesRead).toBe(WEB_BUNDLE_CHUNK_MAX_BYTES);

    const parts: Buffer[] = [];
    let offset = 0;
    for (let guard = 0; guard < 100; guard++) {
      const r = readMobileWebBundleChunk(options, { offset, length: 200 * 1024 });
      expect(r.offset).toBe(offset);
      expect(r.sha256).toBe(sha);
      parts.push(Buffer.from(r.chunkBase64, "base64"));
      offset += r.bytesRead;
      if (r.eof) break;
    }
    expect(offset).toBe(zip.byteLength);
    expect(sha256Hex(new Uint8Array(Buffer.concat(parts)))).toBe(sha);

    // offset === totalSize → empty eof chunk; beyond → INVALID_PARAMS.
    const tail = readMobileWebBundleChunk(options, { offset: zip.byteLength });
    expect(tail).toMatchObject({ bytesRead: 0, chunkBase64: "", eof: true });
    expect(() => readMobileWebBundleChunk(options, { offset: zip.byteLength + 1 })).toThrow(/beyond web bundle size/);
    expect(() => readMobileWebBundleChunk(options, { offset: -1 })).toThrow(/offset/);
  });

  test("sha256 cache invalidates when the bundle is rebuilt (size/mtime change)", () => {
    const repoRoot = makeTempDir();
    const zipPath = join(repoRoot, "dist", "mobile", "web-bundle.zip");
    const v1 = buildFakeZip(3000, 5);
    writeFileEnsureDir(zipPath, v1);
    expect(readMobileWebBundleChunk({ repoRoot }, { offset: 0 }).sha256).toBe(sha256Hex(v1));
    const v2 = buildFakeZip(3100, 9);
    writeFileEnsureDir(zipPath, v2);
    expect(readMobileWebBundleChunk({ repoRoot }, { offset: 0 }).sha256).toBe(sha256Hex(v2));
    expect(resolveMobileVersionInfo({ repoRoot }).webBundleSha256).toBe(sha256Hex(v2));
  });
});

describe("Daemon web bundle endpoints: HTTP direct + WS mobile.getVersion / mobile.readWebBundleChunk", () => {
  test("HTTP version + zip download and paired-phone WS RPCs agree; missing bundle degrades cleanly", async () => {
    const root = makeTempDir();
    const repoRoot = join(root, "repo");
    const daemon = new AnnaDaemon({
      annaHome: join(root, ".anna"),
      host: "127.0.0.1",
      port: 0,
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
      mobileDistDir: null,
      mobileApkOptions: { repoRoot },
      resolveRequestIp: () => "192.168.1.88",
    });
    const info = daemon.start();
    const pair = daemon.remoteService.createPairing();
    const { deviceToken } = daemon.remoteService.exchangePairing({
      pairingCode: pair.pairingCode,
      deviceName: "Test Phone",
      deviceType: "mobile",
    });
    const phone = await TestWsClient.connect(info.wsUrl, deviceToken);
    try {
      // 1. Missing bundle: version stays 200 without webBundle fields; zip 404 JSON; RPC chunk errors.
      const v0 = await fetch(`${info.httpUrl}/api/mobile/version`);
      expect(v0.status).toBe(200);
      expect(await v0.json()).toEqual({ available: false, error: "APK not built yet" });
      expect(await phone.call("mobile.getVersion", {})).toEqual({ available: false, error: "APK not built yet" });
      const missing = await fetch(`${info.httpUrl}/api/mobile/web-bundle.zip`);
      expect(missing.status).toBe(404);
      expect(missing.headers.get("access-control-allow-origin")).toBe("*");
      expect(await missing.json()).toEqual({ error: "Web bundle not built yet", code: "WEB_BUNDLE_NOT_FOUND" });
      await expect(phone.call("mobile.readWebBundleChunk", { offset: 0 })).rejects.toThrow(/Web bundle not built yet/);

      // 2. Publish APK + bundle into dist/mobile.
      const apk = buildFakeZip(4096, 3);
      const zip = buildFakeZip(600 * 1024 + 7);
      const zipSha = sha256Hex(zip);
      writeFileEnsureDir(join(repoRoot, "dist", "mobile", "ANNA-Mobile.apk"), apk);
      writeFileEnsureDir(join(repoRoot, "dist", "mobile", "web-bundle.zip"), zip);
      writeFileEnsureDir(
        join(repoRoot, "dist", "mobile", "version.json"),
        JSON.stringify({
          version: "1.4.0",
          versionCode: 140,
          buildTime: "2026-12-14T08:00:00.000Z",
          notes: "hot",
          webBundleVersion: "1.4.0-web.2",
          // Builder-written fields: stale sha/size must never override the real file's values.
          webBundleSha256: "0".repeat(64),
          webBundleSize: 1,
          minNativeVersionCode: 130,
          webBundleBuiltAt: "2026-12-14T08:05:00.000Z",
        }),
      );

      // 3. HTTP version and WS mobile.getVersion return identical JSON.
      const httpInfo = await (await fetch(`${info.httpUrl}/api/mobile/version`)).json();
      const rpcInfo = await phone.call("mobile.getVersion", {});
      expect(rpcInfo).toEqual(httpInfo);
      expect(httpInfo).toEqual({
        available: true,
        version: "1.4.0",
        versionCode: 140,
        buildTime: "2026-12-14T08:00:00.000Z",
        notes: "hot",
        apkUrl: "/api/mobile/ANNA-Mobile.apk",
        sha256: sha256Hex(apk),
        sizeBytes: apk.byteLength,
        webBundleVersion: "1.4.0-web.2",
        webBundleSha256: zipSha,
        webBundleSize: zip.byteLength,
        webBundleUrl: "/api/mobile/web-bundle.zip",
        minNativeVersionCode: 130,
        webBundleBuiltAt: "2026-12-14T08:05:00.000Z",
      });

      // 4. HTTP direct download streams the exact zip with required headers (HEAD has no body).
      const dl = await fetch(`${info.httpUrl}/api/mobile/web-bundle.zip`);
      expect(dl.status).toBe(200);
      expect(dl.headers.get("content-type")).toBe("application/zip");
      expect(dl.headers.get("content-length")).toBe(String(zip.byteLength));
      expect(dl.headers.get("cache-control")).toBe("no-store");
      expect(dl.headers.get("x-web-bundle-sha256")).toBe(zipSha);
      expect(dl.headers.get("access-control-allow-origin")).toBe("*");
      expect(sha256Hex(new Uint8Array(await dl.arrayBuffer()))).toBe(zipSha);
      const head = await fetch(`${info.httpUrl}/api/mobile/web-bundle.zip`, { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(head.headers.get("x-web-bundle-sha256")).toBe(zipSha);
      expect((await head.arrayBuffer()).byteLength).toBe(0);

      // 5. WS chunked pull (the relay path) reassembles the same bytes.
      const parts: Buffer[] = [];
      let offset = 0;
      for (let guard = 0; guard < 50; guard++) {
        const r = await phone.call("mobile.readWebBundleChunk", { offset });
        expect(r).toMatchObject({ offset, totalSize: zip.byteLength, sha256: zipSha, version: "1.4.0-web.2" });
        parts.push(Buffer.from(r.chunkBase64, "base64"));
        offset += r.bytesRead;
        if (r.eof) break;
      }
      expect(parts.length).toBe(3); // 256 KiB default → 3 chunks for ~600 KiB
      expect(sha256Hex(new Uint8Array(Buffer.concat(parts)))).toBe(zipSha);

      // 6. Out-of-range offset and invalid params are rejected.
      await expect(phone.call("mobile.readWebBundleChunk", { offset: zip.byteLength + 10 })).rejects.toThrow(/beyond web bundle size/);
      await expect(phone.call("mobile.readWebBundleChunk", { offset: -5 })).rejects.toThrow();
    } finally {
      await phone.close();
      await daemon.stop();
    }
  });
});
