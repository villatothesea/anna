import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  compareFastshSemver,
  DEFAULT_FASTSH_PRESET,
  FASTSH_PRESETS,
  formatFastshUpdateLabel,
  isFastshVersionNewer,
  type FastshDoctorResult,
  type FastshInstallResult,
  type FastshReloadIdleWorkersResult,
  type FastshStatus,
  type FastshUpdateResult,
} from "@anna/shared";
import { resolveAnnaPaths } from "../src/config/paths.ts";
import { AnnaDaemon } from "../src/daemon.ts";
import {
  buildFastshReleaseDownloadUrl,
  buildFastshReleasePageUrl,
  buildFastshWorkerMcpSpec,
  computeSha256Hex,
  extractReleaseTagFromLocation,
  FASTSH_CHECKSUMS_ASSET_NAME,
  FASTSH_INACTIVE_CONFIG_HASH,
  FASTSH_LATEST_RELEASE_URL,
  FASTSH_WEB_LATEST_RELEASE_URL,
  FastshManager,
  parseFastshVersion,
  parseSha256Sums,
  selectFastshAssetName,
} from "../src/fastshManager.ts";
import { buildAcpMcpServers } from "../src/harness/acp-driver.ts";
import { AcpSessionPool, type AcpAgentProcess, type AcpPoolEntry } from "../src/harness/acp-session-pool.ts";
import { buildSubAgentSystemPrompt, FASTSH_WORKER_PROMPT_HINT } from "../src/harness/prompt-builder.ts";
import { prepareMcpConfigForCli } from "../src/mcp/config-injector.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "anna-fastsh-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function touchFile(filePath: string, content = "stub"): string {
  mkdirSync(join(filePath, ".."), { recursive: true });
  writeFileSync(filePath, content, "utf8");
  return resolve(filePath);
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

describe("FastshManager: platform, detection priority, SHA-256 install, uninstall, doctor", () => {
  test("non-Windows platform returns supported: false and skips Worker MCP injection", async () => {
    const root = makeTempDir();
    const paths = resolveAnnaPaths(join(root, ".anna"));
    const mgr = new FastshManager({ paths, platform: "darwin" });

    const status = await mgr.setConfig({ enabled: true });
    expect(status.supported).toBe(false);
    expect(status.enabled).toBe(true);
    expect(status.installed).toBe(false);
    expect(status.source).toBe("none");
    expect(status.binaryPath).toBeNull();
    expect(mgr.resolveWorkerMcpServer(join(root, "wt"))).toBeNull();

    await expect(mgr.install()).rejects.toThrow(/only supported on Windows/i);
    const doc = await mgr.doctor();
    expect(doc.ok).toBe(false);
    expect(doc.exitCode).toBe(-1);
  });

  test("binary detection priority: custom > managed > localappdata > PATH > none", async () => {
    const root = makeTempDir();
    const paths = resolveAnnaPaths(join(root, ".anna"));
    const customBin = touchFile(join(root, "custom", "fastsh.exe"));
    const managedBin = touchFile(join(paths.annaHome, "bin", "fastsh.exe"));
    const localAppDataDir = join(root, "LocalAppData");
    const localBin = touchFile(join(localAppDataDir, "fastsh", "fastsh.exe"));
    const pathBinDir = join(root, "PathBin");
    const pathBin = touchFile(join(pathBinDir, "fastsh.exe"));

    const mgr = new FastshManager({
      paths,
      platform: "win32",
      env: {
        LOCALAPPDATA: localAppDataDir,
        PATH: pathBinDir,
      },
      fetchFn: (async () =>
        new Response(JSON.stringify({ tag_name: "v0.8.2", assets: [] }), {
          status: 200,
        })) as unknown as typeof fetch,
      execCommand: async (_bin, args) => {
        if (args[0] === "--version") {
          return { exitCode: 0, stdout: "fastsh 0.8.2\n", stderr: "" };
        }
        return { exitCode: 0, stdout: "ok", stderr: "" };
      },
    });

    // 1. custom wins over everything
    await mgr.setConfig({ enabled: true, binaryPath: customBin });
    let status = await mgr.getStatus();
    expect(status.supported).toBe(true);
    expect(status.installed).toBe(true);
    expect(status.source).toBe("custom");
    expect(status.binaryPath).toBe(customBin);
    expect(status.customBinaryPath).toBe(customBin);
    expect(status.version).toBe("0.8.2");

    // 2. clear custom -> managed (~/.anna/bin/fastsh.exe) wins
    await mgr.setConfig({ binaryPath: null });
    status = await mgr.getStatus();
    expect(status.source).toBe("managed");
    expect(status.binaryPath).toBe(managedBin);

    // 3. uninstall removes ONLY managed -> falls back to %LOCALAPPDATA%\fastsh\fastsh.exe
    status = await mgr.uninstall();
    expect(existsSync(managedBin)).toBe(false);
    expect(existsSync(localBin)).toBe(true);
    expect(existsSync(pathBin)).toBe(true);
    expect(status.source).toBe("localappdata");
    expect(status.binaryPath).toBe(localBin);

    // 4. remove localappdata -> falls back to PATH
    rmSync(localBin, { force: true });
    status = await mgr.getStatus();
    expect(status.source).toBe("path");
    expect(status.binaryPath).toBe(pathBin);

    // 5. remove PATH binary -> none
    rmSync(pathBin, { force: true });
    status = await mgr.getStatus();
    expect(status.installed).toBe(false);
    expect(status.source).toBe("none");
    expect(status.binaryPath).toBeNull();
    expect(status.version).toBeNull();
  });

  test("install downloads arch-specific asset, verifies SHA-256, and atomically writes managed binary", async () => {
    const root = makeTempDir();
    const paths = resolveAnnaPaths(join(root, ".anna"));
    const binaryPayload = new TextEncoder().encode("MZ-fake-fastsh-arm64-binary-payload");
    const expectedSha = computeSha256Hex(binaryPayload);
    const assetName = selectFastshAssetName("arm64");
    expect(assetName).toBe("fastsh-windows-arm64.exe");
    expect(selectFastshAssetName("x64")).toBe("fastsh-windows-x86_64.exe");

    const fakeFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === FASTSH_LATEST_RELEASE_URL) {
        return new Response(
          JSON.stringify({
            tag_name: "v0.9.0",
            assets: [
              {
                name: assetName,
                browser_download_url: `https://example.test/releases/${assetName}`,
              },
              {
                name: FASTSH_CHECKSUMS_ASSET_NAME,
                browser_download_url: `https://example.test/releases/${FASTSH_CHECKSUMS_ASSET_NAME}`,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith(FASTSH_CHECKSUMS_ASSET_NAME)) {
        return new Response(`${expectedSha}  ${assetName}\n`, { status: 200 });
      }
      if (url.endsWith(assetName)) {
        return new Response(binaryPayload, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const mgr = new FastshManager({
      paths,
      platform: "win32",
      arch: "arm64",
      env: {},
      fetchFn: fakeFetch,
      execCommand: async (_bin, args) => {
        if (args[0] === "--version") {
          return { exitCode: 0, stdout: "fastsh v0.9.0", stderr: "" };
        }
        return { exitCode: 0, stdout: "fastsh doctor: all checks passed", stderr: "" };
      },
    });

    const installed = await mgr.install();
    expect(installed.ok).toBe(true);
    expect(installed.assetName).toBe("fastsh-windows-arm64.exe");
    expect(installed.releaseTag).toBe("v0.9.0");
    expect(installed.sha256).toBe(expectedSha);
    expect(installed.version).toBe("0.9.0");
    expect(installed.installedPath).toBe(mgr.getManagedPath());
    expect(existsSync(mgr.getManagedPath())).toBe(true);
    expect(readFileSync(mgr.getManagedPath(), "utf8")).toBe("MZ-fake-fastsh-arm64-binary-payload");

    // Ensure no leftover .tmp files in ~/.anna/bin
    const binEntries = readdirSync(join(paths.annaHome, "bin"));
    expect(binEntries).toEqual(["fastsh.exe"]);

    const doc = await mgr.doctor();
    expect(doc.ok).toBe(true);
    expect(doc.exitCode).toBe(0);
    expect(doc.output).toContain("all checks passed");
  });

  test("install rejects SHA-256 mismatch, deletes temp file, and preserves prior managed state", async () => {
    const root = makeTempDir();
    const paths = resolveAnnaPaths(join(root, ".anna"));
    const binaryPayload = new TextEncoder().encode("tampered-binary");
    const wrongSha = "0".repeat(64);
    const assetName = selectFastshAssetName("x64");

    const fakeFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === FASTSH_LATEST_RELEASE_URL) {
        return new Response(
          JSON.stringify({
            tag_name: "v0.9.1",
            assets: [
              { name: assetName, browser_download_url: `https://example.test/${assetName}` },
              {
                name: FASTSH_CHECKSUMS_ASSET_NAME,
                browser_download_url: `https://example.test/${FASTSH_CHECKSUMS_ASSET_NAME}`,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(FASTSH_CHECKSUMS_ASSET_NAME)) {
        return new Response(`${wrongSha} *${assetName}\n`, { status: 200 });
      }
      return new Response(binaryPayload, { status: 200 });
    }) as unknown as typeof fetch;

    const mgr = new FastshManager({
      paths,
      platform: "win32",
      arch: "x64",
      env: {},
      fetchFn: fakeFetch,
    });

    await expect(mgr.install()).rejects.toThrow(/SHA-256 mismatch/i);
    expect(existsSync(mgr.getManagedPath())).toBe(false);
    const binDir = join(paths.annaHome, "bin");
    expect(existsSync(binDir) ? readdirSync(binDir) : []).toEqual([]);

    const status = await mgr.getStatus();
    expect(status.installed).toBe(false);
    expect(status.installing).toBe(false);
    expect(status.installProgress).toBeNull();
    expect(status.lastError).toMatch(/SHA-256 mismatch/i);
  });

  test("install exposes stage & streaming byte progress via getStatus() and passes AbortSignal", async () => {
    const root = makeTempDir();
    const paths = resolveAnnaPaths(join(root, ".anna"));
    const assetName = selectFastshAssetName("x64");
    const chunk1 = new Uint8Array(64 * 1024).fill(0x41);
    const chunk2 = new Uint8Array(64 * 1024).fill(0x42);
    const fullPayload = new Uint8Array(chunk1.byteLength + chunk2.byteLength);
    fullPayload.set(chunk1, 0);
    fullPayload.set(chunk2, chunk1.byteLength);
    const expectedSha = computeSha256Hex(fullPayload);

    const seenSignals: Array<AbortSignal | undefined> = [];
    let releaseGate!: () => void;
    let checksumGate!: () => void;
    let chunk2Gate!: () => void;
    const releaseStarted = new Promise<void>((r) => {
      releaseGate = r;
    });
    const checksumStarted = new Promise<void>((r) => {
      checksumGate = r;
    });
    const chunk2Ready = new Promise<void>((r) => {
      chunk2Gate = r;
    });

    let notifyReleaseEntered!: () => void;
    const releaseEntered = new Promise<void>((r) => {
      notifyReleaseEntered = r;
    });
    let notifyChecksumEntered!: () => void;
    const checksumEntered = new Promise<void>((r) => {
      notifyChecksumEntered = r;
    });
    let notifyChunk1Enqueued!: () => void;
    const chunk1Enqueued = new Promise<void>((r) => {
      notifyChunk1Enqueued = r;
    });

    const fakeFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenSignals.push(init?.signal ?? undefined);
      const url = String(input);
      if (url === FASTSH_LATEST_RELEASE_URL) {
        notifyReleaseEntered();
        await releaseStarted;
        return new Response(
          JSON.stringify({
            tag_name: "v1.2.0",
            assets: [
              {
                name: assetName,
                size: fullPayload.byteLength,
                browser_download_url: `https://example.test/${assetName}`,
              },
              {
                name: FASTSH_CHECKSUMS_ASSET_NAME,
                browser_download_url: `https://example.test/${FASTSH_CHECKSUMS_ASSET_NAME}`,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(FASTSH_CHECKSUMS_ASSET_NAME)) {
        notifyChecksumEntered();
        await checksumStarted;
        return new Response(`${expectedSha}  ${assetName}\n`, { status: 200 });
      }
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(chunk1);
          notifyChunk1Enqueued();
          await chunk2Ready;
          controller.enqueue(chunk2);
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-length": String(fullPayload.byteLength) },
      });
    }) as unknown as typeof fetch;

    const mgr = new FastshManager({
      paths,
      platform: "win32",
      arch: "x64",
      env: {},
      fetchFn: fakeFetch,
      execCommand: async () => ({ exitCode: 0, stdout: "fastsh 1.2.0", stderr: "" }),
    });

    const before = await mgr.getStatus();
    expect(before.installing).toBe(false);
    expect(before.installProgress).toBeNull();

    const installPromise = mgr.install();

    await releaseEntered;
    const sRelease = await mgr.getStatus();
    expect(sRelease.installing).toBe(true);
    expect(sRelease.installProgress?.stage).toBe("fetching_release");
    expect(typeof sRelease.installProgress?.startedAt).toBe("number");
    expect(sRelease.installProgress?.message).toBeTruthy();
    releaseGate();

    await checksumEntered;
    const sChecksum = await mgr.getStatus();
    expect(sChecksum.installing).toBe(true);
    expect(sChecksum.installProgress?.stage).toBe("downloading_checksum");
    checksumGate();

    await chunk1Enqueued;
    // Allow reader.read() microtask to consume chunk1 and update progress
    await new Promise((r) => setTimeout(r, 15));
    const sBinary = await mgr.getStatus();
    expect(sBinary.installing).toBe(true);
    expect(sBinary.installProgress?.stage).toBe("downloading_binary");
    expect(sBinary.installProgress?.downloadedBytes).toBe(chunk1.byteLength);
    expect(sBinary.installProgress?.totalBytes).toBe(fullPayload.byteLength);
    expect(sBinary.installProgress?.message).toContain("MB");
    chunk2Gate();

    const result = await installPromise;
    expect(result.ok).toBe(true);
    expect(result.sha256).toBe(expectedSha);
    expect(result.status.installing).toBe(false);
    expect(result.status.installProgress).toBeNull();
    expect(seenSignals).toHaveLength(3);
    for (const sig of seenSignals) {
      expect(sig).toBeInstanceOf(AbortSignal);
    }

    const after = await mgr.getStatus();
    expect(after.installing).toBe(false);
    expect(after.installProgress).toBeNull();
  });

  test("install falls back to arrayBuffer() when response body has no getReader()", async () => {
    const root = makeTempDir();
    const paths = resolveAnnaPaths(join(root, ".anna"));
    const assetName = selectFastshAssetName("x64");
    const binaryPayload = new TextEncoder().encode("MZ-fallback-arraybuffer-payload");
    const expectedSha = computeSha256Hex(binaryPayload);

    const fakeFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === FASTSH_LATEST_RELEASE_URL) {
        return new Response(
          JSON.stringify({
            tag_name: "v1.2.1",
            assets: [
              { name: assetName, browser_download_url: `https://example.test/${assetName}` },
              {
                name: FASTSH_CHECKSUMS_ASSET_NAME,
                browser_download_url: `https://example.test/${FASTSH_CHECKSUMS_ASSET_NAME}`,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(FASTSH_CHECKSUMS_ASSET_NAME)) {
        return new Response(`${expectedSha}  ${assetName}\n`, { status: 200 });
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "content-length": String(binaryPayload.byteLength) }),
        body: null,
        arrayBuffer: async () => binaryPayload.buffer.slice(0),
      } as unknown as Response;
    }) as unknown as typeof fetch;

    const mgr = new FastshManager({
      paths,
      platform: "win32",
      arch: "x64",
      env: {},
      fetchFn: fakeFetch,
      execCommand: async () => ({ exitCode: 0, stdout: "fastsh 1.2.1", stderr: "" }),
    });

    const result = await mgr.install();
    expect(result.ok).toBe(true);
    expect(result.sha256).toBe(expectedSha);
    expect(result.status.installing).toBe(false);
    expect(result.status.installProgress).toBeNull();
  });

  test("install times out cleanly on hanging release fetch and clears installInFlight for retry", async () => {
    const root = makeTempDir();
    const paths = resolveAnnaPaths(join(root, ".anna"));
    const assetName = selectFastshAssetName("x64");
    const binaryPayload = new TextEncoder().encode("MZ-retry-ok");
    const expectedSha = computeSha256Hex(binaryPayload);
    let releaseAttempt = 0;

    const fakeFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === FASTSH_LATEST_RELEASE_URL) {
        releaseAttempt += 1;
        if (releaseAttempt === 1) {
          // Simulate hung network request that never resolves
          return await new Promise<Response>(() => {});
        }
        return new Response(
          JSON.stringify({
            tag_name: "v1.3.0",
            assets: [
              { name: assetName, browser_download_url: `https://example.test/${assetName}` },
              {
                name: FASTSH_CHECKSUMS_ASSET_NAME,
                browser_download_url: `https://example.test/${FASTSH_CHECKSUMS_ASSET_NAME}`,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(FASTSH_CHECKSUMS_ASSET_NAME)) {
        return new Response(`${expectedSha}  ${assetName}\n`, { status: 200 });
      }
      return new Response(binaryPayload, { status: 200 });
    }) as unknown as typeof fetch;

    const mgr = new FastshManager({
      paths,
      platform: "win32",
      arch: "x64",
      env: {},
      fetchFn: fakeFetch,
      releaseFetchTimeoutMs: 40,
      binaryDownloadTimeoutMs: 200,
      execCommand: async () => ({ exitCode: 0, stdout: "fastsh 1.3.0", stderr: "" }),
    });

    await expect(mgr.install()).rejects.toThrow(/超时/);
    const failedStatus = await mgr.getStatus();
    expect(failedStatus.installing).toBe(false);
    expect(failedStatus.installProgress).toBeNull();
    expect(failedStatus.lastError).toMatch(/超时/);

    // Subsequent retry succeeds cleanly because installInFlight was cleared
    const retryRes = await mgr.install();
    expect(retryRes.ok).toBe(true);
    expect(retryRes.status.lastError).toBeNull();
    expect(retryRes.status.installing).toBe(false);
    expect(retryRes.status.installProgress).toBeNull();
  });

  test("install times out cleanly when binary download stream hangs and cleans up state", async () => {
    const root = makeTempDir();
    const paths = resolveAnnaPaths(join(root, ".anna"));
    const assetName = selectFastshAssetName("x64");
    const expectedSha = "a".repeat(64);

    const fakeFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === FASTSH_LATEST_RELEASE_URL) {
        return new Response(
          JSON.stringify({
            tag_name: "v1.3.1",
            assets: [
              { name: assetName, browser_download_url: `https://example.test/${assetName}` },
              {
                name: FASTSH_CHECKSUMS_ASSET_NAME,
                browser_download_url: `https://example.test/${FASTSH_CHECKSUMS_ASSET_NAME}`,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(FASTSH_CHECKSUMS_ASSET_NAME)) {
        return new Response(`${expectedSha}  ${assetName}\n`, { status: 200 });
      }
      const stalledStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(1024));
          // Never close or enqueue more chunks
        },
      });
      return new Response(stalledStream, {
        status: 200,
        headers: { "content-length": "1048576" },
      });
    }) as unknown as typeof fetch;

    const mgr = new FastshManager({
      paths,
      platform: "win32",
      arch: "x64",
      env: {},
      fetchFn: fakeFetch,
      releaseFetchTimeoutMs: 500,
      binaryDownloadTimeoutMs: 50,
    });

    await expect(mgr.install()).rejects.toThrow(/下载 FastSH 二进制文件.*超时/);
    const status = await mgr.getStatus();
    expect(status.installed).toBe(false);
    expect(status.installing).toBe(false);
    expect(status.installProgress).toBeNull();
    expect(status.lastError).toMatch(/超时/);
  });

  test("install surfaces readable Chinese network error and cleans up state", async () => {
    const root = makeTempDir();
    const paths = resolveAnnaPaths(join(root, ".anna"));

    const fakeFetch: typeof fetch = (async () => {
      throw new TypeError("Unable to connect");
    }) as unknown as typeof fetch;

    const mgr = new FastshManager({
      paths,
      platform: "win32",
      arch: "x64",
      env: {},
      fetchFn: fakeFetch,
    });

    await expect(mgr.install()).rejects.toThrow(/网络错误.*Unable to connect/);
    const status = await mgr.getStatus();
    expect(status.installing).toBe(false);
    expect(status.installProgress).toBeNull();
    expect(status.lastError).toMatch(/网络错误.*Unable to connect/);
  });

  test("version and SHA256SUMS parsers handle standard formats", () => {
    expect(parseFastshVersion("fastsh 0.4.1 (windows x86_64)\n")).toBe("0.4.1");
    expect(parseFastshVersion("v1.2.3-beta.1")).toBe("1.2.3-beta.1");
    expect(parseFastshVersion("   ")).toBeNull();

    const digest = "a".repeat(64);
    const sums = [
      `# checksums`,
      `${"b".repeat(64)}  fastsh-windows-arm64.exe`,
      `${digest.toUpperCase()}  ./fastsh-windows-x86_64.exe`,
    ].join("\n");
    expect(parseSha256Sums(sums, "fastsh-windows-x86_64.exe")).toBe(digest);
    expect(parseSha256Sums(sums, "missing.exe")).toBeNull();
  });
});

describe("Worker MCP injection & Worktree fence across all CLI drivers", () => {
  test("buildFastshWorkerMcpSpec binds --root and FASTSH_ROOT to workerCwd", () => {
    const root = makeTempDir();
    const binPath = join(root, "fastsh.exe");
    const wtDir = join(root, "wt-worker-1");
    const spec = buildFastshWorkerMcpSpec(binPath, wtDir);

    expect(spec).toEqual({
      name: "fastsh",
      command: resolve(binPath),
      args: ["mcp", "--root", resolve(wtDir)],
      env: {
        FASTSH_ROOT: resolve(wtDir),
        FASTSH_MAX_OUTPUT_BYTES: String(FASTSH_PRESETS.standard.maxOutputBytes),
      },
    });
  });

  test("presets, custom runtime params, and args/env mapping (fenced vs unfenced)", async () => {
    const root = makeTempDir();
    const paths = resolveAnnaPaths(join(root, ".anna"));
    const managedBin = touchFile(join(paths.annaHome, "bin", "fastsh.exe"));
    const wtDir = resolve(join(root, "wt-opts"));

    const mgr = new FastshManager({
      paths,
      platform: "win32",
      env: {},
      fetchFn: (async () =>
        new Response(JSON.stringify({ tag_name: "v1.1.0", assets: [] }), {
          status: 200,
        })) as unknown as typeof fetch,
      execCommand: async () => ({ exitCode: 0, stdout: "fastsh 1.1.0", stderr: "" }),
    });

    // Default preset is standard, inactive hash when disabled
    const init = await mgr.getStatus();
    expect(init.preset).toBe(DEFAULT_FASTSH_PRESET);
    expect(init.fenceToWorktree).toBe(true);
    expect(init.maxOutputBytes).toBe(8800);
    expect(init.disableCache).toBe(false);
    expect(init.noBuiltin).toBe("");
    expect(init.fallbackEncoding).toBe("");
    expect(init.extraArgs).toEqual([]);
    expect(init.configHash).toBe(FASTSH_INACTIVE_CONFIG_HASH);

    // Enable + switch to large-output preset
    const large = await mgr.setConfig({ enabled: true, preset: "large-output" });
    expect(large.preset).toBe("large-output");
    expect(large.maxOutputBytes).toBe(32768);
    expect(large.configHash).not.toBe(FASTSH_INACTIVE_CONFIG_HASH);
    expect(mgr.resolveWorkerMcpServer(wtDir)).toEqual({
      name: "fastsh",
      command: managedBin,
      args: ["mcp", "--root", wtDir],
      env: {
        FASTSH_ROOT: wtDir,
        FASTSH_MAX_OUTPUT_BYTES: "32768",
      },
    });

    // Switch to unlimited preset (maxOutputBytes = 0)
    const unlimited = await mgr.setConfig({ preset: "unlimited" });
    expect(unlimited.preset).toBe("unlimited");
    expect(unlimited.maxOutputBytes).toBe(0);
    expect(unlimited.configHash).not.toBe(large.configHash);

    // Deviating with fine-grained options automatically marks preset as "custom"
    const custom = await mgr.setConfig({
      fenceToWorktree: false,
      maxOutputBytes: 0,
      disableCache: true,
      noBuiltin: "awk,jq",
      fallbackEncoding: "cp936",
      extraArgs: ["--trace", " --json "],
    });
    expect(custom.preset).toBe("custom");
    expect(custom.configHash).not.toBe(unlimited.configHash);
    expect(mgr.resolveWorkerMcpServer(wtDir)).toEqual({
      name: "fastsh",
      command: managedBin,
      args: ["mcp", "--trace", "--json"],
      env: {
        FASTSH_MAX_OUTPUT_BYTES: "0",
        FASTSH_NO_CACHE: "1",
        FASTSH_NO_BUILTIN: "awk,jq",
        FASTSH_FALLBACK_ENCODING: "cp936",
      },
    });

    // Persisted across FastshManager reload
    const mgr2 = new FastshManager({
      paths,
      platform: "win32",
      env: {},
      fetchFn: (async () =>
        new Response(JSON.stringify({ tag_name: "v1.1.0", assets: [] }), {
          status: 200,
        })) as unknown as typeof fetch,
      execCommand: async () => ({ exitCode: 0, stdout: "fastsh 1.1.0", stderr: "" }),
    });
    const reloaded = await mgr2.getStatus();
    expect(reloaded.preset).toBe("custom");
    expect(reloaded.fenceToWorktree).toBe(false);
    expect(reloaded.disableCache).toBe(true);
    expect(reloaded.noBuiltin).toBe("awk,jq");
    expect(reloaded.fallbackEncoding).toBe("cp936");
    expect(reloaded.extraArgs).toEqual(["--trace", "--json"]);
    expect(reloaded.configHash).toBe(custom.configHash);

    // One-click resetDefaults restores standard preset
    const reset = await mgr2.setConfig({ resetDefaults: true });
    expect(reset.preset).toBe("standard");
    expect(reset.fenceToWorktree).toBe(true);
    expect(reset.maxOutputBytes).toBe(8800);
    expect(reset.disableCache).toBe(false);
    expect(reset.noBuiltin).toBe("");
    expect(reset.fallbackEncoding).toBe("");
    expect(reset.extraArgs).toEqual([]);
  });

  test("AcpSessionPool reloadStaleSessions evicts idle stale Workers and never interrupts running ones", async () => {
    const pool = new AcpSessionPool({ idleMs: 60_000 });
    const closedIds: string[] = [];

    const makeEntry = (
      scopeKey: string,
      sessionId: string,
      fastshConfigHash: string,
    ): AcpPoolEntry => {
      let alive = true;
      const fakeAgent = {
        pid: Math.floor(Math.random() * 10000),
        sessionId,
        get alive() {
          return alive;
        },
        exitedPromise: new Promise<number>(() => {}),
        conn: { closed: new Promise<void>(() => {}), signal: { aborted: false } },
        close: async () => {
          alive = false;
          closedIds.push(scopeKey);
        },
      } as unknown as AcpAgentProcess;

      return {
        key: AcpSessionPool.keyOf(scopeKey, "antigravity", "/wt"),
        scopeKey,
        configKey: `cfg-${scopeKey}`,
        fastshConfigHash,
        pendingMcpReload: false,
        agent: fakeAgent,
        lastUsedAt: Date.now(),
        turns: 1,
        idleTimer: null,
      };
    };

    const idleStale = makeEntry("sub_agent:idle-1", "sid-idle-1", "old_hash");
    const runningStale = makeEntry("sub_agent:run-1", "sid-run-1", "old_hash");
    const idleFresh = makeEntry("sub_agent:fresh-1", "sid-fresh-1", "new_hash");
    const annaGlobal = makeEntry("anna:global", "sid-anna", "old_hash");

    pool.add(idleStale);
    pool.add(runningStale);
    pool.add(idleFresh);
    pool.add(annaGlobal);

    const runningScopes = new Set<string>(["sub_agent:run-1"]);

    // First pass: idle stale worker is evicted, running stale worker is only flagged pendingMcpReload
    const r1 = await pool.reloadStaleSessions("new_hash", (s) => runningScopes.has(s), "sub_agent:");
    expect(r1.reloadedScopeKeys).toEqual(["sub_agent:idle-1"]);
    expect(r1.markedRunningScopeKeys).toEqual(["sub_agent:run-1"]);
    expect(closedIds).toEqual(["sub_agent:idle-1"]);
    expect(pool.get(idleStale.key)).toBeNull();
    expect(pool.get(runningStale.key)).not.toBeNull();
    expect(runningStale.pendingMcpReload).toBe(true);
    expect(pool.get(idleFresh.key)).not.toBeNull();
    expect(pool.get(annaGlobal.key)).not.toBeNull();

    // After running worker finishes its turn (now idle), reload evicts it cleanly
    runningScopes.delete("sub_agent:run-1");
    const r2 = await pool.reloadStaleSessions("new_hash", (s) => runningScopes.has(s), "sub_agent:");
    expect(r2.reloadedScopeKeys).toEqual(["sub_agent:run-1"]);
    expect(r2.markedRunningScopeKeys).toEqual([]);
    expect(closedIds).toEqual(["sub_agent:idle-1", "sub_agent:run-1"]);
    expect(pool.get(runningStale.key)).toBeNull();
  });

  test("prepareMcpConfigForCli injects fastsh alongside anna for claude, codex, opencode, and antigravity", () => {
    const root = makeTempDir();
    const paths = resolveAnnaPaths(join(root, ".anna"));
    const workerCwd = resolve(join(root, "worktree-a"));
    const fastshBin = resolve(join(paths.annaHome, "bin", "fastsh.exe"));
    const fastshSpec = buildFastshWorkerMcpSpec(fastshBin, workerCwd);

    // 1. Claude Code
    const claudeCfg = prepareMcpConfigForCli({
      cli: "claude",
      httpUrl: "http://127.0.0.1:48219",
      sessionToken: "tok_claude_1234567890",
      paths,
      extraMcpServers: [fastshSpec],
    });
    const claudeJson = JSON.parse(readFileSync(claudeCfg.configFilePath!, "utf8"));
    expect(claudeJson.mcpServers.anna).toEqual({
      type: "http",
      url: "http://127.0.0.1:48219/mcp?st=tok_claude_1234567890",
    });
    expect(claudeJson.mcpServers.fastsh).toEqual({
      type: "stdio",
      command: fastshBin,
      args: ["mcp", "--root", workerCwd],
      env: {
        FASTSH_ROOT: workerCwd,
        FASTSH_MAX_OUTPUT_BYTES: String(FASTSH_PRESETS.standard.maxOutputBytes),
      },
    });
    claudeCfg.cleanup();

    // 2. Codex (-c TOML overrides)
    const codexCfg = prepareMcpConfigForCli({
      cli: "codex",
      httpUrl: "http://127.0.0.1:48219",
      sessionToken: "tok_codex_1234567890",
      paths,
      extraMcpServers: [fastshSpec],
    });
    expect(codexCfg.extraCliArgs).toEqual([
      "-c",
      'mcp_servers.anna.url="http://127.0.0.1:48219/mcp?st=tok_codex_1234567890"',
      "-c",
      `mcp_servers.fastsh.command=${JSON.stringify(fastshBin)}`,
      "-c",
      `mcp_servers.fastsh.args=${JSON.stringify(["mcp", "--root", workerCwd])}`,
      "-c",
      `mcp_servers.fastsh.env.FASTSH_ROOT=${JSON.stringify(workerCwd)}`,
      "-c",
      `mcp_servers.fastsh.env.FASTSH_MAX_OUTPUT_BYTES=${JSON.stringify(String(FASTSH_PRESETS.standard.maxOutputBytes))}`,
    ]);

    // 3. OpenCode (OPENCODE_CONFIG JSON)
    const opencodeCfg = prepareMcpConfigForCli({
      cli: "opencode",
      httpUrl: "http://127.0.0.1:48219",
      sessionToken: "tok_open_1234567890",
      paths,
      extraMcpServers: [fastshSpec],
    });
    const opencodeJson = JSON.parse(readFileSync(opencodeCfg.configFilePath!, "utf8"));
    expect(opencodeJson.mcp.anna).toEqual({
      type: "remote",
      url: "http://127.0.0.1:48219/mcp?st=tok_open_1234567890",
      enabled: true,
    });
    expect(opencodeJson.mcp.fastsh).toEqual({
      type: "local",
      command: [fastshBin, "mcp", "--root", workerCwd],
      environment: {
        FASTSH_ROOT: workerCwd,
        FASTSH_MAX_OUTPUT_BYTES: String(FASTSH_PRESETS.standard.maxOutputBytes),
      },
      enabled: true,
    });
    opencodeCfg.cleanup();

    // 4. Antigravity stdio fallback config
    const agyCfg = prepareMcpConfigForCli({
      cli: "antigravity",
      httpUrl: "http://127.0.0.1:48219",
      sessionToken: "tok_agy_1234567890",
      paths,
      extraMcpServers: [fastshSpec],
    });
    const agyJson = JSON.parse(readFileSync(agyCfg.configFilePath!, "utf8"));
    expect(agyJson.mcpServers.anna.command).toBe("bun");
    expect(agyJson.mcpServers.fastsh).toEqual({
      command: fastshBin,
      args: ["mcp", "--root", workerCwd],
      env: {
        FASTSH_ROOT: workerCwd,
        FASTSH_MAX_OUTPUT_BYTES: String(FASTSH_PRESETS.standard.maxOutputBytes),
      },
    });
    agyCfg.cleanup();
  });

  test("buildAcpMcpServers combines ANNA HTTP MCP with FastSH ACP stdio MCP", () => {
    const root = makeTempDir();
    const workerCwd = resolve(join(root, "wt-acp"));
    const fastshBin = resolve(join(root, "fastsh.exe"));
    const fastshSpec = buildFastshWorkerMcpSpec(fastshBin, workerCwd);

    const both = buildAcpMcpServers(
      "http://127.0.0.1:48219/mcp?st=tok1",
      "tok1",
      [fastshSpec],
      true,
    );
    expect(both).toEqual([
      {
        type: "http",
        name: "anna",
        url: "http://127.0.0.1:48219/mcp",
        headers: [{ name: "Authorization", value: "Bearer tok1" }],
      },
      {
        name: "fastsh",
        command: fastshBin,
        args: ["mcp", "--root", workerCwd],
        env: [
          { name: "FASTSH_ROOT", value: workerCwd },
          { name: "FASTSH_MAX_OUTPUT_BYTES", value: String(FASTSH_PRESETS.standard.maxOutputBytes) },
        ],
      },
    ]);

    // Even when agent lacks HTTP MCP capability, stdio fastsh entry is preserved
    const stdioOnly = buildAcpMcpServers(
      "http://127.0.0.1:48219/mcp?st=tok1",
      "tok1",
      [fastshSpec],
      false,
    );
    expect(stdioOnly).toHaveLength(1);
    expect(stdioOnly[0]).toEqual({
      name: "fastsh",
      command: fastshBin,
      args: ["mcp", "--root", workerCwd],
      env: [
        { name: "FASTSH_ROOT", value: workerCwd },
        { name: "FASTSH_MAX_OUTPUT_BYTES", value: String(FASTSH_PRESETS.standard.maxOutputBytes) },
      ],
    });
  });

  test("Worker system prompt appends concise <=4-line FastSH hint only when enabled", () => {
    expect(FASTSH_WORKER_PROMPT_HINT.split("\n").length).toBeLessThanOrEqual(4);

    const project = {
      id: "proj_1",
      name: "Demo",
      rootPath: "/repo",
      defaultBranch: "main",
      orchestratorCli: "antigravity" as const,
      systemPrompt: null,
      costSpentUsd: 0,
      status: "active" as const,
      createdAt: 1,
      updatedAt: 1,
    };
    const subAgent = {
      id: "sa_1",
      projectId: "proj_1",
      code: "BE-WORKER",
      role: "WORKER" as const,
      cliDriver: "antigravity" as const,
      isolationMode: "worktree" as const,
      branch: "wt/be",
      worktreePath: "/repo/.worktrees/wt-be",
      portOffset: 100,
      allowedPaths: ["packages/**"],
      taskTitle: "Do task",
      taskSpecMd: "Spec",
      status: "running" as const,
      diffAdd: 0,
      diffDel: 0,
      scopeViolations: [],
      rawLogPath: "/tmp/log",
      createdAt: 1,
      updatedAt: 1,
    };

    const withoutHint = buildSubAgentSystemPrompt({
      project: project as never,
      subAgent: subAgent as never,
      globalMemory: [],
      upstreamHandoffs: [],
      fastshEnabled: false,
    });
    expect(withoutHint).not.toContain("FastSH");

    const withHint = buildSubAgentSystemPrompt({
      project: project as never,
      subAgent: subAgent as never,
      globalMemory: [],
      upstreamHandoffs: [],
      fastshEnabled: true,
    });
    expect(withHint).toContain(FASTSH_WORKER_PROMPT_HINT);
    expect(withHint).toContain("run_batch");
    expect(withHint).toContain("compact: true");
    expect(withHint).toContain("零改动调研");
  });
});

describe("Daemon RPC exposure: fastsh.*", () => {
  test("fastsh.getStatus / setConfig / install / doctor / uninstall RPCs work end-to-end", async () => {
    const root = makeTempDir();
    const binaryPayload = new TextEncoder().encode("MZ-fastsh-rpc-test");
    const expectedSha = computeSha256Hex(binaryPayload);
    const assetName = selectFastshAssetName("x64");

    const fakeFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === FASTSH_LATEST_RELEASE_URL) {
        return new Response(
          JSON.stringify({
            tag_name: "v1.0.0",
            assets: [
              { name: assetName, browser_download_url: `https://example.test/${assetName}` },
              {
                name: FASTSH_CHECKSUMS_ASSET_NAME,
                browser_download_url: `https://example.test/${FASTSH_CHECKSUMS_ASSET_NAME}`,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(FASTSH_CHECKSUMS_ASSET_NAME)) {
        return new Response(`${expectedSha}  ${assetName}\n`, { status: 200 });
      }
      return new Response(binaryPayload, { status: 200 });
    }) as unknown as typeof fetch;

    const daemon = new AnnaDaemon({
      annaHome: join(root, ".anna"),
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
      fastshOptions: {
        platform: "win32",
        arch: "x64",
        env: {},
        fetchFn: fakeFetch,
        execCommand: async (_bin, args) => {
          if (args[0] === "--version") {
            return { exitCode: 0, stdout: "fastsh 1.0.0", stderr: "" };
          }
          return { exitCode: 0, stdout: "doctor ok", stderr: "" };
        },
      },
    });

    const callRpc = async <T>(method: string, params?: unknown): Promise<T> => {
      const res = await daemon.rpcRouter.dispatchRaw(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        { clientId: "test-client", principal: { role: "local_owner", source: "internal" } },
      );
      if ("error" in res) {
        throw new Error(`RPC ${method} failed: ${res.error.message}`);
      }
      return res.result as T;
    };

    try {
      const s0 = await callRpc<FastshStatus>("fastsh.getStatus");
      expect(s0.supported).toBe(true);
      expect(s0.enabled).toBe(false);
      expect(s0.installed).toBe(false);
      expect(s0.preset).toBe("standard");
      expect(s0.configHash).toBe(FASTSH_INACTIVE_CONFIG_HASH);

      // Install with autoEnable: true immediately activates FastSH without daemon restart
      const inst = await callRpc<FastshInstallResult>("fastsh.install", { autoEnable: true });
      expect(inst.ok).toBe(true);
      expect(inst.version).toBe("1.0.0");
      expect(inst.status.enabled).toBe(true);
      expect(inst.status.installed).toBe(true);
      expect(inst.status.source).toBe("managed");
      expect(inst.status.configHash).not.toBe(FASTSH_INACTIVE_CONFIG_HASH);
      expect(inst.pendingRunningWorkers).toBe(0);
      expect(inst.reloadedIdleWorkers).toBe(0);
      expect(daemon.fastshManager.resolveWorkerMcpServer(join(root, "wt"))).not.toBeNull();

      // Preset update changes configHash and returns reload stats
      const s1 = await callRpc<FastshStatus>("fastsh.setConfig", {
        preset: "large-output",
      });
      expect(s1.preset).toBe("large-output");
      expect(s1.maxOutputBytes).toBe(32768);
      expect(s1.configHash).not.toBe(inst.status.configHash);
      expect(s1.reloadedIdleWorkers).toBe(0);
      expect(s1.pendingRunningWorkers).toBe(0);

      const rel = await callRpc<FastshReloadIdleWorkersResult>("fastsh.reloadIdleWorkers");
      expect(rel.configHash).toBe(s1.configHash);
      expect(rel.reloadedIdleWorkers).toBe(0);
      expect(rel.pendingRunningWorkers).toBe(0);

      const doc = await callRpc<FastshDoctorResult>("fastsh.doctor");
      expect(doc.ok).toBe(true);
      expect(doc.output).toBe("doctor ok");

      const s2 = await callRpc<FastshStatus>("fastsh.uninstall");
      expect(s2.installed).toBe(false);
      expect(s2.enabled).toBe(false);
      expect(s2.source).toBe("none");
      expect(s2.version).toBeNull();
      expect(s2.updateAvailable).toBe(false);
      expect(s2.updateLabel).toBeNull();
      expect(s2.configHash).toBe(FASTSH_INACTIVE_CONFIG_HASH);
      expect(daemon.fastshManager.resolveWorkerMcpServer(join(root, "wt"))).toBeNull();
    } finally {
      await daemon.stop();
    }
  });

  test("official update detection: semver comparison, TTL cache, forceRefresh, network/timeout graceful degradation", async () => {
    // 1. Pure SemVer & updateLabel helpers
    expect(compareFastshSemver("0.9.0", "0.10.0")).toBe(-1);
    expect(compareFastshSemver("1.0.0-beta.1", "1.0.0")).toBe(-1);
    expect(compareFastshSemver("1.2.0", "1.2.0")).toBe(0);
    expect(compareFastshSemver("1.3.0", "1.2.9")).toBe(1);
    expect(isFastshVersionNewer("0.9.0", "1.0.0")).toBe(true);
    expect(isFastshVersionNewer("1.0.0", "1.0.0")).toBe(false);
    expect(isFastshVersionNewer("1.2.0", "1.0.0")).toBe(false);
    expect(isFastshVersionNewer(null, "1.0.0")).toBe(false);
    expect(formatFastshUpdateLabel("0.9.0", "1.0.0")).toBe("v0.9.0 → v1.0.0");
    expect(formatFastshUpdateLabel("1.0.0", "1.0.0")).toBeNull();

    // 2. Uninstalled -> Installed (old -> new) -> TTL cache -> forceRefresh -> Up-to-date
    const root = makeTempDir();
    const paths = resolveAnnaPaths(join(root, ".anna"));
    let nowMs = 1_700_000_000_000;
    let remoteTag = "v1.2.0";
    let installedVer = "0.9.0";
    let fetchCalls = 0;

    const fakeFetch: typeof fetch = (async () => {
      fetchCalls += 1;
      return new Response(JSON.stringify({ tag_name: remoteTag, assets: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const mgr = new FastshManager({
      paths,
      platform: "win32",
      env: {},
      fetchFn: fakeFetch,
      execCommand: async () => ({ exitCode: 0, stdout: `fastsh ${installedVer}`, stderr: "" }),
      updateCheckCacheTtlMs: 30 * 60_000,
      updateCheckTimeoutMs: 500,
      now: () => nowMs,
    });

    // Uninstalled default: does not hit network, updateAvailable is false
    const uninstalledDefault = await mgr.getStatus();
    expect(uninstalledDefault.installed).toBe(false);
    expect(uninstalledDefault.version).toBeNull();
    expect(uninstalledDefault.latestVersion).toBeNull();
    expect(uninstalledDefault.updateAvailable).toBe(false);
    expect(uninstalledDefault.updateLabel).toBeNull();
    expect(uninstalledDefault.checkedAt).toBeNull();
    expect(uninstalledDefault.checkError).toBeNull();
    expect(fetchCalls).toBe(0);

    // Uninstalled with forceRefresh: populates latestVersion, still updateAvailable: false
    const uninstalledForced = await mgr.getStatus({ forceRefresh: true });
    expect(uninstalledForced.installed).toBe(false);
    expect(uninstalledForced.latestVersion).toBe("1.2.0");
    expect(uninstalledForced.updateAvailable).toBe(false);
    expect(uninstalledForced.updateLabel).toBeNull();
    expect(uninstalledForced.checkedAt).toBe(nowMs);
    expect(uninstalledForced.checkError).toBeNull();
    expect(fetchCalls).toBe(1);

    // Install local older binary (0.9.0); cache is still fresh so 0 extra fetch calls
    touchFile(join(paths.annaHome, "bin", "fastsh.exe"), "old-bin");
    const outdated = await mgr.getStatus();
    expect(outdated.installed).toBe(true);
    expect(outdated.version).toBe("0.9.0");
    expect(outdated.latestVersion).toBe("1.2.0");
    expect(outdated.updateAvailable).toBe(true);
    expect(outdated.updateLabel).toBe("v0.9.0 → v1.2.0");
    expect(outdated.checkError).toBeNull();
    expect(fetchCalls).toBe(1);

    // Remote bumps to v1.3.0: within 30m TTL, normal getStatus still serves cache
    remoteTag = "v1.3.0";
    nowMs += 5 * 60_000;
    const cachedStill = await mgr.getStatus();
    expect(cachedStill.latestVersion).toBe("1.2.0");
    expect(fetchCalls).toBe(1);

    // forceRefresh bypasses TTL and picks up v1.3.0
    const refreshed = await mgr.getStatus({ forceRefresh: true });
    expect(refreshed.latestVersion).toBe("1.3.0");
    expect(refreshed.updateAvailable).toBe(true);
    expect(refreshed.updateLabel).toBe("v0.9.0 → v1.3.0");
    expect(refreshed.checkedAt).toBe(nowMs);
    expect(fetchCalls).toBe(2);

    // Advance past 30m TTL + concurrent calls deduplicate to single-flight
    remoteTag = "v1.4.0";
    nowMs += 31 * 60_000;
    const [p1, p2] = await Promise.all([mgr.getStatus(), mgr.getStatus()]);
    expect(p1.latestVersion).toBe("1.4.0");
    expect(p2.latestVersion).toBe("1.4.0");
    expect(fetchCalls).toBe(3);

    // Installed already matches latest (up-to-date)
    installedVer = "1.4.0";
    const upToDate = await mgr.getStatus();
    expect(upToDate.installed).toBe(true);
    expect(upToDate.version).toBe("1.4.0");
    expect(upToDate.latestVersion).toBe("1.4.0");
    expect(upToDate.updateAvailable).toBe(false);
    expect(upToDate.updateLabel).toBeNull();
    expect(upToDate.checkError).toBeNull();

    // 3. Network error & timeout graceful degradation (never throws, never corrupts lastError)
    const errRoot = makeTempDir();
    const errPaths = resolveAnnaPaths(join(errRoot, ".anna"));
    touchFile(join(errPaths.annaHome, "bin", "fastsh.exe"), "bin");
    let mode: "network-error" | "timeout" | "http-403" | "ok" = "network-error";
    let errFetchCount = 0;

    const flakyFetch: typeof fetch = (async () => {
      errFetchCount += 1;
      if (mode === "network-error") {
        throw new TypeError("ECONNREFUSED");
      }
      if (mode === "timeout") {
        return await new Promise<Response>(() => {});
      }
      if (mode === "http-403") {
        return new Response("rate limit exceeded", { status: 403 });
      }
      return new Response(JSON.stringify({ tag_name: "v2.0.0", assets: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const flakyMgr = new FastshManager({
      paths: errPaths,
      platform: "win32",
      env: {},
      fetchFn: flakyFetch,
      execCommand: async () => ({ exitCode: 0, stdout: "fastsh 1.0.0", stderr: "" }),
      updateCheckTimeoutMs: 40,
      updateCheckFailureCooldownMs: 60_000,
      now: () => nowMs,
    });

    const netErrStatus = await flakyMgr.getStatus();
    expect(netErrStatus.installed).toBe(true);
    expect(netErrStatus.version).toBe("1.0.0");
    expect(netErrStatus.latestVersion).toBeNull();
    expect(netErrStatus.updateAvailable).toBe(false);
    expect(netErrStatus.updateLabel).toBeNull();
    expect(netErrStatus.checkedAt).toBe(nowMs);
    expect(netErrStatus.checkError).toMatch(/ECONNREFUSED/);
    expect(netErrStatus.lastError).toBeNull();
    expect(errFetchCount).toBe(1);

    // Within failure cooldown, non-forced getStatus does not stall again
    const cooldownStatus = await flakyMgr.getStatus();
    expect(cooldownStatus.latestVersion).toBeNull();
    expect(errFetchCount).toBe(1);

    // Hanging fetch aborts cleanly at short timeout (40ms)
    mode = "timeout";
    const timeoutStatus = await flakyMgr.getStatus({ forceRefresh: true });
    expect(timeoutStatus.latestVersion).toBeNull();
    expect(timeoutStatus.updateAvailable).toBe(false);
    expect(timeoutStatus.checkError).toMatch(/超时/);
    expect(errFetchCount).toBe(2);

    // HTTP 403 attempts web-redirect fallback; when both fail, surfaces friendly rate-limit error
    mode = "http-403";
    const httpErrStatus = await flakyMgr.getStatus({ forceRefresh: true });
    expect(httpErrStatus.latestVersion).toBeNull();
    expect(httpErrStatus.updateAvailable).toBe(false);
    expect(httpErrStatus.checkError).toMatch(/HTTP 403/);
    expect(httpErrStatus.checkError).toMatch(/限流/);
    expect(errFetchCount).toBe(4);

    // Recovers cleanly when upstream is healthy again
    mode = "ok";
    const recovered = await flakyMgr.getStatus({ forceRefresh: true });
    expect(recovered.latestVersion).toBe("2.0.0");
    expect(recovered.updateAvailable).toBe(true);
    expect(recovered.updateLabel).toBe("v1.0.0 → v2.0.0");
    expect(recovered.checkError).toBeNull();
    expect(errFetchCount).toBe(5);
  });

  test("C-098: GitHub token auth + HTTP 403/429 automatic web-redirect fallback for update check & install", async () => {
    expect(extractReleaseTagFromLocation("https://github.com/QwinkleTee/fastsh/releases/tag/v1.4.4")).toBe("v1.4.4");
    expect(extractReleaseTagFromLocation("/QwinkleTee/fastsh/releases/tag/v1.5.0-beta.1?foo=1")).toBe("v1.5.0-beta.1");
    expect(extractReleaseTagFromLocation("https://github.com/QwinkleTee/fastsh/releases")).toBeNull();

    // 1. GITHUB_TOKEN / GH_TOKEN attaches Authorization: Bearer header to api.github.com
    const seenAuthHeaders: Array<string | null> = [];
    const root1 = makeTempDir();
    const paths1 = resolveAnnaPaths(join(root1, ".anna"));
    const tokenFetch: typeof fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      seenAuthHeaders.push(headers.get("authorization"));
      return new Response(JSON.stringify({ tag_name: "v1.4.4", assets: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const mgrGithubToken = new FastshManager({
      paths: paths1,
      platform: "win32",
      env: { GITHUB_TOKEN: "ghp_primary_token", GH_TOKEN: "ghp_secondary" },
      fetchFn: tokenFetch,
    });
    const r1 = await mgrGithubToken.checkLatestRelease(true);
    expect(r1.succeeded).toBe(true);
    expect(r1.latestVersion).toBe("1.4.4");
    expect(seenAuthHeaders[0]).toBe("Bearer ghp_primary_token");

    const mgrGhToken = new FastshManager({
      paths: paths1,
      platform: "win32",
      env: { GH_TOKEN: "ghp_fallback_token" },
      fetchFn: tokenFetch,
    });
    const r2 = await mgrGhToken.checkLatestRelease(true);
    expect(r2.succeeded).toBe(true);
    expect(seenAuthHeaders[1]).toBe("Bearer ghp_fallback_token");

    // 2. api.github.com returns HTTP 403 -> automatically falls back to github.com/.../releases/latest (redirect: "manual")
    const root2 = makeTempDir();
    const paths2 = resolveAnnaPaths(join(root2, ".anna"));
    touchFile(join(paths2.annaHome, "bin", "fastsh.exe"), "old-bin");
    const calls: Array<{ url: string; redirect?: RequestRedirect }> = [];
    let apiStatus = 403;

    const fallbackFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, redirect: init?.redirect });
      if (url === FASTSH_LATEST_RELEASE_URL) {
        return new Response("API rate limit exceeded", { status: apiStatus });
      }
      if (url === FASTSH_WEB_LATEST_RELEASE_URL) {
        return new Response(null, {
          status: 302,
          headers: {
            Location: "https://github.com/QwinkleTee/fastsh/releases/tag/v1.4.4",
          },
        });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const mgr403 = new FastshManager({
      paths: paths2,
      platform: "win32",
      arch: "x64",
      env: {},
      fetchFn: fallbackFetch,
      execCommand: async () => ({ exitCode: 0, stdout: "fastsh 1.2.0", stderr: "" }),
    });

    const check403 = await mgr403.checkLatestRelease(true);
    expect(check403.succeeded).toBe(true);
    expect(check403.error).toBeNull();
    expect(check403.releaseTag).toBe("v1.4.4");
    expect(check403.latestVersion).toBe("1.4.4");
    expect(check403.releaseUrl).toBe(buildFastshReleasePageUrl("v1.4.4"));
    expect(check403.downloadUrl).toBe(
      buildFastshReleaseDownloadUrl("v1.4.4", "fastsh-windows-x86_64.exe"),
    );
    expect(calls).toEqual([
      { url: FASTSH_LATEST_RELEASE_URL, redirect: undefined },
      { url: FASTSH_WEB_LATEST_RELEASE_URL, redirect: "manual" },
    ]);

    const status403 = await mgr403.getStatus();
    expect(status403.checkError).toBeNull();
    expect(status403.latestVersion).toBe("1.4.4");
    expect(status403.releaseUrl).toBe("https://github.com/QwinkleTee/fastsh/releases/tag/v1.4.4");
    expect(status403.updateAvailable).toBe(true);
    expect(status403.updateLabel).toBe("v1.2.0 → v1.4.4");

    // 2b. HTTP 429 also triggers the same web-redirect fallback cleanly
    apiStatus = 429;
    const check429 = await mgr403.checkLatestRelease(true);
    expect(check429.succeeded).toBe(true);
    expect(check429.error).toBeNull();
    expect(check429.latestVersion).toBe("1.4.4");

    // 3. install() also succeeds when api.github.com returns 403 by downloading from constructed release URLs
    const root3 = makeTempDir();
    const paths3 = resolveAnnaPaths(join(root3, ".anna"));
    const assetName = selectFastshAssetName("x64");
    const payload = new TextEncoder().encode("MZ-fastsh-v1.4.4-fallback-binary");
    const expectedSha = computeSha256Hex(payload);
    const expectedBinUrl = buildFastshReleaseDownloadUrl("v1.4.4", assetName);
    const expectedChecksumUrl = buildFastshReleaseDownloadUrl("v1.4.4", FASTSH_CHECKSUMS_ASSET_NAME);

    const installFallbackFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === FASTSH_LATEST_RELEASE_URL) {
        return new Response("API rate limit exceeded", { status: 403 });
      }
      if (url === FASTSH_WEB_LATEST_RELEASE_URL) {
        return new Response(null, {
          status: 302,
          headers: { Location: "/QwinkleTee/fastsh/releases/tag/v1.4.4" },
        });
      }
      if (url === expectedChecksumUrl) {
        return new Response(`${expectedSha}  ${assetName}\n`, { status: 200 });
      }
      if (url === expectedBinUrl) {
        return new Response(payload, { status: 200 });
      }
      return new Response(`unexpected url: ${url}`, { status: 404 });
    }) as unknown as typeof fetch;

    const mgrInstallFallback = new FastshManager({
      paths: paths3,
      platform: "win32",
      arch: "x64",
      env: {},
      fetchFn: installFallbackFetch,
      execCommand: async () => ({ exitCode: 0, stdout: "fastsh 1.4.4", stderr: "" }),
    });
    const inst = await mgrInstallFallback.install();
    expect(inst.ok).toBe(true);
    expect(inst.releaseTag).toBe("v1.4.4");
    expect(inst.version).toBe("1.4.4");
    expect(inst.sha256).toBe(expectedSha);
    expect(inst.status.checkError).toBeNull();
    expect(inst.status.latestVersion).toBe("1.4.4");
  });

  test("fastsh.update & fastsh.uninstall RPC lifecycle: old -> new upgrade, safe uninstall, and clean reinstall", async () => {
    const root = makeTempDir();
    const assetName = selectFastshAssetName("x64");
    const payloadV1 = new TextEncoder().encode("MZ-fastsh-v1.0.0");
    const shaV1 = computeSha256Hex(payloadV1);
    const payloadV2 = new TextEncoder().encode("MZ-fastsh-v1.5.0");
    const shaV2 = computeSha256Hex(payloadV2);

    let activeRelease: "1.0.0" | "1.5.0" = "1.0.0";
    const currentPayload = () => (activeRelease === "1.0.0" ? payloadV1 : payloadV2);
    const currentSha = () => (activeRelease === "1.0.0" ? shaV1 : shaV2);

    const fakeFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === FASTSH_LATEST_RELEASE_URL) {
        return new Response(
          JSON.stringify({
            tag_name: `v${activeRelease}`,
            assets: [
              { name: assetName, browser_download_url: `https://example.test/${assetName}` },
              {
                name: FASTSH_CHECKSUMS_ASSET_NAME,
                browser_download_url: `https://example.test/${FASTSH_CHECKSUMS_ASSET_NAME}`,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(FASTSH_CHECKSUMS_ASSET_NAME)) {
        return new Response(`${currentSha()}  ${assetName}\n`, { status: 200 });
      }
      return new Response(currentPayload(), { status: 200 });
    }) as unknown as typeof fetch;

    const daemon = new AnnaDaemon({
      annaHome: join(root, ".anna"),
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
      fastshOptions: {
        platform: "win32",
        arch: "x64",
        env: {},
        fetchFn: fakeFetch,
        execCommand: async (bin, args) => {
          if (args[0] === "--version") {
            const content = readFileSync(bin, "utf8");
            const ver = content.includes("1.5.0") ? "1.5.0" : "1.0.0";
            return { exitCode: 0, stdout: `fastsh ${ver}\n`, stderr: "" };
          }
          return { exitCode: 0, stdout: "doctor ok", stderr: "" };
        },
      },
    });

    const callRpc = async <T>(method: string, params?: unknown): Promise<T> => {
      const res = await daemon.rpcRouter.dispatchRaw(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        { clientId: "test-client", principal: { role: "local_owner", source: "internal" } },
      );
      if ("error" in res) {
        throw new Error(`RPC ${method} failed: ${res.error.message}`);
      }
      return res.result as T;
    };

    try {
      // 1. Install v1.0.0 with autoEnable
      const inst1 = await callRpc<FastshInstallResult>("fastsh.install", { autoEnable: true });
      expect(inst1.ok).toBe(true);
      expect(inst1.version).toBe("1.0.0");
      expect(inst1.status.latestVersion).toBe("1.0.0");
      expect(inst1.status.updateAvailable).toBe(false);
      expect(inst1.status.updateLabel).toBeNull();
      expect(inst1.status.enabled).toBe(true);

      // 2. Official release publishes v1.5.0 -> forceRefresh detects update (old -> new)
      activeRelease = "1.5.0";
      const sOutdated = await callRpc<FastshStatus>("fastsh.getStatus", { forceRefresh: true });
      expect(sOutdated.installed).toBe(true);
      expect(sOutdated.version).toBe("1.0.0");
      expect(sOutdated.latestVersion).toBe("1.5.0");
      expect(sOutdated.updateAvailable).toBe(true);
      expect(sOutdated.updateLabel).toBe("v1.0.0 → v1.5.0");

      // 3. Call fastsh.update -> overwrites binary, refreshes cache, clears updateAvailable
      const upd = await callRpc<FastshUpdateResult>("fastsh.update");
      expect(upd.ok).toBe(true);
      expect(upd.previousVersion).toBe("1.0.0");
      expect(upd.version).toBe("1.5.0");
      expect(upd.releaseTag).toBe("v1.5.0");
      expect(upd.sha256).toBe(shaV2);
      expect(upd.status.installed).toBe(true);
      expect(upd.status.enabled).toBe(true);
      expect(upd.status.version).toBe("1.5.0");
      expect(upd.status.latestVersion).toBe("1.5.0");
      expect(upd.status.updateAvailable).toBe(false);
      expect(upd.status.updateLabel).toBeNull();
      expect(readFileSync(daemon.fastshManager.getManagedPath(), "utf8")).toBe("MZ-fastsh-v1.5.0");

      // Drop a leftover .tmp file in managed bin dir to ensure uninstall cleans it up
      const managedBinDir = join(root, ".anna", "bin");
      touchFile(join(managedBinDir, "fastsh-a1b2c3.tmp"), "leftover");

      // 4. Call fastsh.uninstall -> removes binary & stale temp files, disables FastSH, clears status
      const uninstalled = await callRpc<FastshStatus>("fastsh.uninstall");
      expect(uninstalled.installed).toBe(false);
      expect(uninstalled.enabled).toBe(false);
      expect(uninstalled.source).toBe("none");
      expect(uninstalled.binaryPath).toBeNull();
      expect(uninstalled.customBinaryPath).toBeNull();
      expect(uninstalled.version).toBeNull();
      expect(uninstalled.updateAvailable).toBe(false);
      expect(uninstalled.updateLabel).toBeNull();
      expect(uninstalled.configHash).toBe(FASTSH_INACTIVE_CONFIG_HASH);
      expect(existsSync(daemon.fastshManager.getManagedPath())).toBe(false);
      expect(existsSync(managedBinDir)).toBe(false);
      expect(daemon.fastshManager.resolveWorkerMcpServer(join(root, "wt"))).toBeNull();

      // Reloading config from disk confirms enabled: false persisted
      const persistedCfg = JSON.parse(
        readFileSync(join(root, ".anna", "data", "fastsh-config.json"), "utf8"),
      ) as { enabled: boolean; binaryPath: string | null };
      expect(persistedCfg.enabled).toBe(false);
      expect(persistedCfg.binaryPath).toBeNull();

      // 5. Reinstall cleanly via fastsh.install after uninstall
      const reinstalled = await callRpc<FastshInstallResult>("fastsh.install", {
        autoEnable: true,
      });
      expect(reinstalled.ok).toBe(true);
      expect(reinstalled.version).toBe("1.5.0");
      expect(reinstalled.status.installed).toBe(true);
      expect(reinstalled.status.enabled).toBe(true);
      expect(reinstalled.status.source).toBe("managed");
      expect(reinstalled.status.latestVersion).toBe("1.5.0");
      expect(reinstalled.status.updateAvailable).toBe(false);
      expect(reinstalled.status.updateLabel).toBeNull();
      expect(existsSync(daemon.fastshManager.getManagedPath())).toBe(true);
      expect(daemon.fastshManager.resolveWorkerMcpServer(join(root, "wt"))).not.toBeNull();
    } finally {
      await daemon.stop();
    }
  });
});
