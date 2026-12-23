import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decodePtyFrame,
  encodePtyFrame,
  PTY_FRAME_TYPE,
  type AnnaEventNotification,
  type AnnaServerEvent,
  type DecodedPtyFrame,
  type JsonRpcResponse,
  type RpcInputParamsMap,
  type RpcMethodName,
  type RpcResultMap,
} from "@anna/shared";
import { AnnaDaemon, type AnnaDaemonOptions } from "../src/daemon.ts";
import { ContractFixtureCliDriver, type FixtureTurnHandler } from "../src/harness/driver-factory.ts";
import type { NetworkRecoveryOptions } from "../src/orchestrator/network-recovery.ts";
import type { StartupRecoveryOptions } from "../src/orchestrator/startup-recovery.ts";
import type { UpdateFetchFn, UpgradeSpawnExecutor } from "../src/orchestrator/update-service.ts";
import type { ClipboardImageReadResult } from "../src/utils/clipboard-image.ts";
import { execGit } from "../src/worktree/git.ts";

export interface TestEnv {
  tempRoot: string;
  annaHome: string;
  daemon: AnnaDaemon;
  httpUrl: string;
  wsUrl: string;
  token: string;
  cleanup: () => Promise<void>;
}

export function createTempDir(prefix = "anna-test-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export async function createTestGitRepo(
  parentDir: string,
  name: string,
  files?: Record<string, string>,
): Promise<string> {
  const repoDir = join(parentDir, name);
  mkdirSync(repoDir, { recursive: true });
  await execGit(repoDir, ["init", "-b", "main"]);
  await execGit(repoDir, ["config", "user.name", "Test Founder"]);
  await execGit(repoDir, ["config", "user.email", "founder@test.local"]);
  writeFileSync(join(repoDir, "README.md"), `# ${name}\n`, "utf8");
  if (files) {
    for (const [rel, content] of Object.entries(files)) {
      const full = join(repoDir, rel);
      mkdirSync(join(full, ".."), { recursive: true });
      writeFileSync(full, content, "utf8");
    }
  }
  await execGit(repoDir, ["add", "-A"]);
  await execGit(repoDir, ["commit", "-m", "initial commit"]);
  return repoDir;
}

export async function createTestDaemon(options?: {
  useFixtures?: boolean;
  fixtureHandler?: FixtureTurnHandler;
  /** Fixture drivers also emit deterministic structured trace steps (thinking / tool calls). */
  fixtureTrace?: boolean;
  buildMetaPath?: string | null;
  prebuiltDir?: string | null;
  spawnUpgrade?: UpgradeSpawnExecutor;
  version?: string;
  updateFetch?: UpdateFetchFn;
  networkRecoveryOptions?: NetworkRecoveryOptions;
  startupRecoveryOptions?: StartupRecoveryOptions;
  readClipboardImage?: () => Promise<ClipboardImageReadResult>;
  cargoCacheOptions?: AnnaDaemonOptions["cargoCacheOptions"];
  customToolsOptions?: AnnaDaemonOptions["customToolsOptions"];
  visualReviewOptions?: AnnaDaemonOptions["visualReviewOptions"];
  featureFlags?: AnnaDaemonOptions["featureFlags"];
}): Promise<TestEnv> {
  const tempRoot = createTempDir("anna-e2e-");
  const annaHome = join(tempRoot, ".anna");
  const useFixtures = options?.useFixtures !== false;
  const networkRecoveryOptions: NetworkRecoveryOptions | undefined =
    options?.networkRecoveryOptions || useFixtures
      ? {
          ...(useFixtures ? { probe: async () => true } : {}),
          ...(options?.networkRecoveryOptions ?? {}),
        }
      : undefined;
  const daemon = new AnnaDaemon({
    annaHome,
    port: 0,
    writeDiscoveryFile: true,
    startBackgroundTimers: false,
    buildMetaPath: options?.buildMetaPath,
    prebuiltDir: options?.prebuiltDir,
    spawnUpgrade: options?.spawnUpgrade,
    version: options?.version,
    updateFetch: options?.updateFetch,
    networkRecoveryOptions,
    startupRecoveryOptions: options?.startupRecoveryOptions,
    readClipboardImage: options?.readClipboardImage,
    cargoCacheOptions: options?.cargoCacheOptions,
    customToolsOptions: options?.customToolsOptions,
    visualReviewOptions: options?.visualReviewOptions,
    featureFlags: options?.featureFlags,
  });

  if (useFixtures) {
    for (const cli of ["claude", "codex", "opencode", "antigravity"] as const) {
      daemon.driverFactory.setDriverOverride(
        cli,
        new ContractFixtureCliDriver(cli, options?.fixtureHandler, { emitTrace: options?.fixtureTrace }),
      );
    }
  }

  const info = daemon.start();
  return {
    tempRoot,
    annaHome,
    daemon,
    httpUrl: info.httpUrl,
    wsUrl: info.wsUrl,
    token: info.token,
    cleanup: async () => {
      await daemon.stop();
      // Retry cleanup briefly on Windows in case a file handle closes asynchronously
      for (let i = 0; i < 5; i++) {
        try {
          rmSync(tempRoot, { recursive: true, force: true });
          break;
        } catch {
          await Bun.sleep(150);
        }
      }
    },
  };
}

export class TestWsClient {
  private readonly ws: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<
    string,
    { resolve: (val: unknown) => void; reject: (err: Error) => void }
  >();
  public readonly events: AnnaServerEvent[] = [];
  public readonly binaryFrames: DecodedPtyFrame[] = [];
  private readonly eventWaiters: Array<{
    pred: (ev: AnnaServerEvent) => boolean;
    resolve: (ev: AnnaServerEvent) => void;
  }> = [];
  private readonly frameWaiters: Array<{
    pred: (f: DecodedPtyFrame) => boolean;
    resolve: (f: DecodedPtyFrame) => void;
  }> = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    this.ws.binaryType = "arraybuffer";
    this.ws.onmessage = (ev) => {
      if (typeof ev.data === "string") {
        const parsed = JSON.parse(ev.data) as JsonRpcResponse | AnnaEventNotification;
        if ("method" in parsed && parsed.method === "anna.event") {
          const serverEvent = parsed.params;
          this.events.push(serverEvent);
          for (let i = this.eventWaiters.length - 1; i >= 0; i--) {
            if (this.eventWaiters[i]!.pred(serverEvent)) {
              const w = this.eventWaiters.splice(i, 1)[0]!;
              w.resolve(serverEvent);
            }
          }
          return;
        }
        if ("id" in parsed && parsed.id !== null) {
          const waiter = this.pending.get(String(parsed.id));
          if (waiter) {
            this.pending.delete(String(parsed.id));
            if ("error" in parsed) {
              waiter.reject(new Error(`RPC ${parsed.error.code}: ${parsed.error.message}`));
            } else {
              waiter.resolve(parsed.result);
            }
          }
        }
      } else if (ev.data instanceof ArrayBuffer) {
        const frame = decodePtyFrame(ev.data);
        this.binaryFrames.push(frame);
        for (let i = this.frameWaiters.length - 1; i >= 0; i--) {
          if (this.frameWaiters[i]!.pred(frame)) {
            const w = this.frameWaiters.splice(i, 1)[0]!;
            w.resolve(frame);
          }
        }
      }
    };
  }

  public static async connect(wsUrl: string, token: string): Promise<TestWsClient> {
    const ws = new WebSocket(`${wsUrl}?token=${encodeURIComponent(token)}`);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = (e) => reject(new Error(`WebSocket error: ${String(e)}`));
    });
    return new TestWsClient(ws);
  }

  public call<M extends RpcMethodName>(
    method: M,
    params?: RpcInputParamsMap[M],
  ): Promise<RpcResultMap[M]> {
    const id = `req_${this.nextId++}`;
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: params ?? {},
    });
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (val: unknown) => void,
        reject,
      });
      this.ws.send(payload);
    });
  }

  public sendPtyStdin(subAgentId: string, data: string): void {
    const frame = encodePtyFrame(PTY_FRAME_TYPE.STDIN, subAgentId, data);
    this.ws.send(frame);
  }

  public waitForEvent(
    pred: (ev: AnnaServerEvent) => boolean,
    timeoutMs = 10_000,
  ): Promise<AnnaServerEvent> {
    const existing = this.events.find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const entry = { pred, resolve };
      const timer = setTimeout(() => {
        const idx = this.eventWaiters.indexOf(entry);
        if (idx >= 0) this.eventWaiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for WS event after ${timeoutMs}ms`));
      }, timeoutMs);
      entry.resolve = (ev) => {
        clearTimeout(timer);
        resolve(ev);
      };
      this.eventWaiters.push(entry);
    });
  }

  public waitForBinaryFrame(
    pred: (f: DecodedPtyFrame) => boolean,
    timeoutMs = 10_000,
  ): Promise<DecodedPtyFrame> {
    const existing = this.binaryFrames.find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const entry = { pred, resolve };
      const timer = setTimeout(() => {
        const idx = this.frameWaiters.indexOf(entry);
        if (idx >= 0) this.frameWaiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for binary PTY frame after ${timeoutMs}ms`));
      }, timeoutMs);
      entry.resolve = (frame) => {
        clearTimeout(timer);
        resolve(frame);
      };
      this.frameWaiters.push(entry);
    });
  }

  public async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
      await new Promise<void>((resolve) => {
        this.ws.onclose = () => resolve();
        this.ws.close();
      });
    }
  }
}

export async function waitUntil(
  cond: () => boolean | Promise<boolean>,
  timeoutMs = 10_000,
  intervalMs = 50,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await cond()) return;
    await Bun.sleep(intervalMs);
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}
