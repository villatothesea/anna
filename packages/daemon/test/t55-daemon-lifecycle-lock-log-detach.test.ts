import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { waitAtMost } from "../src/daemon.ts";
import { probePortOwner, waitForPortRelease } from "../src/index.ts";
import { createDaemonLogger, formatLogArg } from "../src/lifecycle/crash-log.ts";
import {
  ANNA_ENV_FLAG,
  applyLaunchEnv,
  buildDaemonCommandLine,
  buildWmiCreateScript,
  decodeLaunchEnv,
  encodeLaunchEnv,
  launchDetachedDaemon,
  mergePathLists,
  parseDaemonCliArgs,
} from "../src/lifecycle/detached-launch.ts";
import {
  readDiscoveryFile,
  removeDiscoveryFileIfOwned,
  writeDiscoveryFileAtomic,
} from "../src/lifecycle/discovery-file.ts";
import { acquireInstanceLock, defaultIsPidAlive, readInstanceLock } from "../src/lifecycle/instance-lock.ts";
import { createTempDir, createTestDaemon } from "./helpers.ts";

const discovery = (pid: number, port: number) => ({
  pid,
  host: "127.0.0.1",
  port,
  token: "t".repeat(64),
  wsUrl: `ws://127.0.0.1:${port}/ws`,
  httpUrl: `http://127.0.0.1:${port}`,
  version: "1.0.0",
  startedAt: 1,
});

describe("T55: annad single-instance lock", () => {
  test("second acquire backs off while the holder is alive; release only removes our own lock", async () => {
    const dir = createTempDir("anna-lock-");
    const lockPath = join(dir, "annad.lock");
    try {
      const a = await acquireInstanceLock({ lockPath, pid: 1111, isPidAlive: () => true });
      expect(a.ok).toBe(true);
      const b = await acquireInstanceLock({ lockPath, pid: 2222, isPidAlive: () => true });
      expect(b.ok).toBe(false);
      if (!b.ok) {
        expect(b.holder.pid).toBe(1111);
        expect(b.reason).toBe("held");
      }
      // A foreign process overwrote the lock: our release must not delete it.
      writeFileSync(lockPath, JSON.stringify({ pid: 3333, state: "running", acquiredAt: Date.now(), heartbeatAt: Date.now() }));
      if (a.ok) a.lock.release();
      expect(readInstanceLock(lockPath)?.pid).toBe(3333);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("dead pid, stale heartbeat (recycled pid / hung daemon) and garbage lock files are reclaimed", async () => {
    const dir = createTempDir("anna-lock-");
    const lockPath = join(dir, "annad.lock");
    try {
      writeFileSync(lockPath, JSON.stringify({ pid: 4444, state: "running", acquiredAt: 1, heartbeatAt: Date.now() }));
      const dead = await acquireInstanceLock({ lockPath, pid: 5555, isPidAlive: (p) => p !== 4444 });
      expect(dead.ok).toBe(true);
      if (dead.ok) {
        expect(dead.tookOverFrom?.pid).toBe(4444);
        dead.lock.release();
      }
      expect(existsSync(lockPath)).toBe(false);

      const now = Date.now();
      writeFileSync(lockPath, JSON.stringify({ pid: 6666, state: "running", acquiredAt: now - 600_000, heartbeatAt: now - 120_000 }));
      const stale = await acquireInstanceLock({ lockPath, pid: 7777, isPidAlive: () => true, staleHeartbeatMs: 45_000 });
      expect(stale.ok).toBe(true);
      if (stale.ok) stale.lock.release();

      writeFileSync(lockPath, "{not json");
      const old = new Date(Date.now() - 60_000);
      const { utimesSync } = await import("node:fs");
      utimesSync(lockPath, old, old);
      const garbage = await acquireInstanceLock({ lockPath, pid: 8888, isPidAlive: () => true });
      expect(garbage.ok).toBe(true);
      if (garbage.ok) {
        expect(readInstanceLock(lockPath)?.pid).toBe(8888);
        garbage.lock.release();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("restart race: successor waits for a stopping predecessor instead of exiting (no 'nobody running')", async () => {
    const dir = createTempDir("anna-lock-");
    const lockPath = join(dir, "annad.lock");
    try {
      const old = await acquireInstanceLock({ lockPath, pid: 1001, isPidAlive: () => true });
      expect(old.ok).toBe(true);
      if (!old.ok) return;
      old.lock.update({ state: "stopping" });
      // Predecessor finishes its graceful stop 120ms later.
      setTimeout(() => old.lock.release(), 120);
      const started = Date.now();
      const next = await acquireInstanceLock({ lockPath, pid: 1002, isPidAlive: () => true, waitForStopMs: 5_000, pollMs: 20 });
      expect(next.ok).toBe(true);
      expect(Date.now() - started).toBeGreaterThanOrEqual(100);
      if (next.ok) {
        expect(readInstanceLock(lockPath)?.pid).toBe(1002);
        // Stopping holder that never exits → bounded wait, then back off.
        next.lock.update({ state: "stopping" });
        const third = await acquireInstanceLock({ lockPath, pid: 1003, isPidAlive: () => true, waitForStopMs: 80, pollMs: 20 });
        expect(third.ok).toBe(false);
        if (!third.ok) expect(third.reason).toBe("stopping_timeout");
        next.lock.release();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("heartbeat keeps the lock fresh; defaultIsPidAlive sees our own pid and not a bogus one", async () => {
    const dir = createTempDir("anna-lock-");
    const lockPath = join(dir, "annad.lock");
    try {
      let clock = 1_000;
      const res = await acquireInstanceLock({ lockPath, pid: process.pid, now: () => clock });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      clock = 9_000;
      res.lock.heartbeat();
      expect(readInstanceLock(lockPath)?.heartbeatAt).toBe(9_000);
      res.lock.update({ state: "running", port: 57619 });
      const rec = readInstanceLock(lockPath);
      expect(rec?.state).toBe("running");
      expect(rec?.port).toBe(57619);
      res.lock.release();
      res.lock.release(); // idempotent
      expect(existsSync(lockPath)).toBe(false);
      expect(defaultIsPidAlive(process.pid)).toBe(true);
      expect(defaultIsPidAlive(0)).toBe(false);
      expect(defaultIsPidAlive(999_999_9)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("T55: daemon.json atomic discovery file", () => {
  test("concurrent readers never observe a truncated / partial daemon.json", async () => {
    const dir = createTempDir("anna-disc-");
    const path = join(dir, "daemon.json");
    try {
      writeDiscoveryFileAtomic(path, discovery(1, 50_000));
      let partial = 0;
      let reads = 0;
      const reader = (async () => {
        const end = Date.now() + 400;
        while (Date.now() < end) {
          try {
            JSON.parse(readFileSync(path, "utf8"));
          } catch {
            partial += 1;
          }
          reads += 1;
          await new Promise((r) => setTimeout(r, 0));
        }
      })();
      for (let i = 0; i < 200; i++) {
        writeDiscoveryFileAtomic(path, discovery(i + 2, 50_000 + i));
        if (i % 10 === 0) await new Promise((r) => setTimeout(r, 1));
      }
      await reader;
      expect(reads).toBeGreaterThan(0);
      expect(partial).toBe(0);
      expect(readDiscoveryFile(path)?.port).toBe(50_199);
      // No temp files left behind.
      const { readdirSync } = await import("node:fs");
      expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("shutdown only removes daemon.json when it still belongs to this pid (successor keeps its file)", () => {
    const dir = createTempDir("anna-disc-");
    const path = join(dir, "daemon.json");
    try {
      writeDiscoveryFileAtomic(path, discovery(4242, 50_001));
      expect(removeDiscoveryFileIfOwned(path, 1)).toBe(false);
      expect(existsSync(path)).toBe(true);
      expect(removeDiscoveryFileIfOwned(path, 4242)).toBe(true);
      expect(existsSync(path)).toBe(false);
      expect(removeDiscoveryFileIfOwned(path, 4242)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("T55: persistent annad.log + global exception guards", () => {
  test("logger writes ISO timestamp, pid, level and full stacks; rotates by size", () => {
    const dir = createTempDir("anna-log-");
    const logPath = join(dir, "annad.log");
    try {
      const logger = createDaemonLogger({ logPath, maxBytes: 64 * 1024, now: () => new Date("2026-12-13T00:00:00.000Z") });
      const err = new Error("kaboom");
      logger.write("error", "boom:", err, { a: 1 });
      const text = readFileSync(logPath, "utf8");
      expect(text).toContain(`2026-12-13T00:00:00.000Z [${process.pid}] ERROR boom:`);
      expect(text).toContain("Error: kaboom");
      expect(text).toContain("at "); // stack frames
      expect(formatLogArg({ a: 1 })).toContain("a: 1");

      for (let i = 0; i < 2_000; i++) logger.write("info", "x".repeat(100));
      expect(existsSync(`${logPath}.1`)).toBe(true);
      expect(statSync(logPath).size).toBeLessThan(200 * 1024);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("uncaughtException / unhandledRejection are logged with stacks and the process keeps running", async () => {
    const dir = createTempDir("anna-log-");
    const logPath = join(dir, "annad.log");
    const script = join(dir, "crashy.ts");
    const crashLog = resolve(import.meta.dir, "../src/lifecycle/crash-log.ts").replace(/\\/g, "/");
    writeFileSync(
      script,
      [
        `import { installDaemonLogging } from ${JSON.stringify(crashLog)};`,
        `installDaemonLogging({ logPath: ${JSON.stringify(logPath)}, echo: false });`,
        `setTimeout(() => { throw new Error("timer exploded"); }, 10);`,
        `setTimeout(() => { void Promise.reject(new Error("promise rejected")); }, 20);`,
        `setTimeout(() => { console.log("still alive after crashes"); process.exit(0); }, 150);`,
      ].join("\n"),
    );
    try {
      const proc = Bun.spawn([process.execPath, "run", script], { stdout: "pipe", stderr: "pipe" });
      const code = await proc.exited;
      const text = readFileSync(logPath, "utf8");
      expect(code).toBe(0);
      expect(text).toContain("FATAL uncaughtException (daemon kept alive): Error: timer exploded");
      expect(text).toContain("unhandledRejection (daemon kept alive): Error: promise rejected");
      expect(text).toContain("still alive after crashes");
      expect(text).toContain("process exit (code=0)");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("T55: detached self-heal launch (escape the desktop Job Object, keep env)", () => {
  test("ANNA_* + PATH round-trip through --anna-env and merge without clobbering explicit env", () => {
    const encoded = encodeLaunchEnv({ ANNA_HOME: "C:\\x\\.anna", ANNA_PORT: "57619", PATH: "C:\\bun;C:\\tools", SECRET: "nope" });
    const decoded = decodeLaunchEnv(encoded);
    expect(decoded).toEqual({ ANNA_HOME: "C:\\x\\.anna", ANNA_PORT: "57619", PATH: "C:\\bun;C:\\tools" });
    expect(decodeLaunchEnv("%%%garbage")).toBeNull();

    const args = parseDaemonCliArgs(["--detach", `${ANNA_ENV_FLAG}${encoded}`]);
    expect(args.detach).toBe(true);
    expect(args.annaEnv?.ANNA_PORT).toBe("57619");
    expect(parseDaemonCliArgs([]).detach).toBe(false);

    const sep = process.platform === "win32" ? ";" : ":";
    const env: Record<string, string | undefined> = { ANNA_PORT: "1234", PATH: ["C:\\Windows", "C:\\tools"].join(sep) };
    applyLaunchEnv({ ANNA_HOME: "H", ANNA_PORT: "57619", PATH: ["C:\\bun", "C:\\tools"].join(sep) }, env);
    expect(env.ANNA_HOME).toBe("H");
    expect(env.ANNA_PORT).toBe("1234"); // explicit env wins
    expect(env.PATH).toBe(["C:\\Windows", "C:\\tools", "C:\\bun"].join(sep));
    expect(mergePathLists(undefined, "a", ";")).toBe("a");
  });

  test("WMI Win32_Process.Create script quotes paths and requests a hidden console", () => {
    const cmd = buildDaemonCommandLine("C:\\Program Files\\bun\\bun.exe", "C:\\Programs\\ANNA\\nsh\\annad.js", "abc");
    expect(cmd).toBe(`"C:\\Program Files\\bun\\bun.exe" --smol run C:\\Programs\\ANNA\\nsh\\annad.js ${ANNA_ENV_FLAG}abc`);
    const script = buildWmiCreateScript(cmd, "D:\\it's here");
    expect(script).toContain("Win32_Process -MethodName Create");
    expect(script).toContain("ShowWindow = [uint16]0");
    expect(script).toContain("CreateFlags = [uint32]16");
    expect(script).toContain("'D:\\it''s here'");
  });

  test("launchDetachedDaemon prefers WMI on Windows and falls back to a detached spawn", () => {
    let fallbackCmd: string[] | null = null;
    const ok = launchDetachedDaemon({
      bunExe: "bun.exe",
      entry: "C:\\a\\annad.js",
      env: { ANNA_HOME: "H" },
      platform: "win32",
      runPowerShell: () => ({ exitCode: 0, stdout: "0 4321\r\n", stderr: "" }),
      spawnFallback: (cmd) => {
        fallbackCmd = cmd;
        return 1;
      },
    });
    expect(ok).toEqual({ ok: true, method: "wmi", pid: 4321 });
    expect(fallbackCmd).toBeNull();

    const fb = launchDetachedDaemon({
      bunExe: "bun.exe",
      entry: "C:\\a\\annad.js",
      env: { ANNA_HOME: "H" },
      platform: "win32",
      runPowerShell: () => ({ exitCode: 0, stdout: "9 0", stderr: "" }),
      spawnFallback: (cmd) => {
        fallbackCmd = cmd;
        return 77;
      },
    });
    expect(fb.ok).toBe(true);
    expect(fb.method).toBe("spawn");
    expect(fb.pid).toBe(77);
    expect(fb.error).toContain("WMI");
    expect(fallbackCmd![1]).toBe("--smol");
    expect(fallbackCmd![2]).toBe("run");
    expect(decodeLaunchEnv(fallbackCmd![4]!.slice(ANNA_ENV_FLAG.length))).toEqual({ ANNA_HOME: "H" });
  });
});

describe("T55: graceful stop, port ownership and hello budget", () => {
  test("a stopping daemon answers /health 503 (annad_stopping) and drops its own daemon.json", async () => {
    const env = await createTestDaemon();
    const port = Number(new URL(env.httpUrl).port);
    try {
      expect(await probePortOwner(port)).toBe("annad");
      env.daemon.gateway.setStopping(true);
      expect(await probePortOwner(port)).toBe("annad_stopping");
      // waitForPortRelease returns once the predecessor is gone.
      setTimeout(() => env.daemon.gateway.stop(), 100);
      expect(await waitForPortRelease(port, 5_000, 25)).toBe("free_or_foreign");
      env.daemon.gateway.setStopping(false);
    } finally {
      await env.cleanup();
    }
  });

  test("daemon.stop() removes daemon.json it owns", async () => {
    const env = await createTestDaemon();
    const path = env.daemon.paths.daemonJsonPath;
    mkdirSync(env.daemon.paths.annaHome, { recursive: true });
    writeDiscoveryFileAtomic(path, env.daemon.getDiscoveryInfo());
    try {
      expect(existsSync(path)).toBe(true);
      await env.daemon.stop();
      expect(existsSync(path)).toBe(false);
    } finally {
      await env.cleanup();
    }
  });

  test("waitAtMost bounds the hello account-probe wait and never rejects", async () => {
    expect(await waitAtMost(new Promise((r) => setTimeout(r, 1_000)), 30)).toBe("timeout");
    expect(await waitAtMost(Promise.resolve(1), 1_000)).toBe("settled");
    expect(await waitAtMost(Promise.reject(new Error("x")), 1_000)).toBe("settled");
  });
});

describe("T55: real annad processes — no double instance, stale lock recovery", () => {
  test("second annad on the same ANNA_HOME backs off; after a hard kill the next start reclaims the lock", async () => {
    const tempRoot = createTempDir("anna-t55-");
    const annaHome = join(tempRoot, ".anna");
    const entry = resolve(import.meta.dir, "../src/index.ts");
    // Port offset +9400 keeps this away from a developer's live annad (48219).
    const port = 57619 + Math.floor(Math.random() * 300);
    const envFor = () => ({ ...process.env, ANNA_HOME: annaHome, ANNA_PORT: String(port) });
    const lockPath = join(annaHome, "annad.lock");
    const daemonJson = join(annaHome, "daemon.json");
    const waitFor = async (cond: () => boolean, ms: number) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (cond()) return true;
        await new Promise((r) => setTimeout(r, 100));
      }
      return cond();
    };
    const first = Bun.spawn([process.execPath, "run", entry], { env: envFor(), stdout: "ignore", stderr: "ignore" });
    let third: ReturnType<typeof Bun.spawn> | null = null;
    try {
      expect(await waitFor(() => readDiscoveryFile(daemonJson)?.pid === first.pid, 25_000)).toBe(true);
      expect(readInstanceLock(lockPath)?.pid).toBe(first.pid);
      expect(readInstanceLock(lockPath)?.state).toBe("running");

      const second = Bun.spawn([process.execPath, "run", entry], { env: envFor(), stdout: "ignore", stderr: "ignore" });
      expect(await second.exited).toBe(0);
      // The live instance kept its discovery file and lock.
      expect(readDiscoveryFile(daemonJson)?.pid).toBe(first.pid);
      expect(readInstanceLock(lockPath)?.pid).toBe(first.pid);
      const log = readFileSync(join(annaHome, "annad.log"), "utf8");
      expect(log).toContain(`[${second.pid}]`);

      // Hard kill (TerminateProcess on Windows): lock + daemon.json are left behind as stale.
      first.kill(9);
      await first.exited;
      third = Bun.spawn([process.execPath, "run", entry], { env: envFor(), stdout: "ignore", stderr: "ignore" });
      expect(await waitFor(() => readDiscoveryFile(daemonJson)?.pid === third!.pid, 25_000)).toBe(true);
      expect(readInstanceLock(lockPath)?.pid).toBe(third.pid);
      expect(readDiscoveryFile(daemonJson)?.port).toBe(port);
    } finally {
      try {
        first.kill(9);
      } catch {
        // already gone
      }
      if (third) {
        third.kill(9);
        await third.exited;
      }
      await new Promise((r) => setTimeout(r, 200));
      rmSync(tempRoot, { recursive: true, force: true });
    }
  }, 60_000);
});
