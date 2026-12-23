import { existsSync, readFileSync } from "node:fs";
import type { DaemonDiscoveryInfo } from "@anna/shared";
import { ensureAnnaDirectories, resolveAnnaPaths } from "./config/paths.ts";
import { AnnaDaemon } from "./daemon.ts";
import { AnnaSqlite } from "./db/sqlite.ts";
import { createRepositories } from "./db/repos/index.ts";
import { settleRunningChecklistOnWorkerExit } from "./orchestrator/task-checklist.ts";
import { installDaemonLogging } from "./lifecycle/crash-log.ts";
import { applyLaunchEnv, launchDetachedDaemon, parseDaemonCliArgs } from "./lifecycle/detached-launch.ts";
import { removeDiscoveryFileIfOwned } from "./lifecycle/discovery-file.ts";
import { acquireInstanceLock, type InstanceLock } from "./lifecycle/instance-lock.ts";
import { resolveWatchedParentPid, startParentProcessWatchdog } from "./lifecycle/parent-watchdog.ts";
import { ANNA_DAEMON_HEADER } from "./server/http-ws.ts";

const HEALTH_TIMEOUT_MS = 2500;
/** How long a restarting annad waits for its predecessor (lock `stopping` / port held) to go away. */
const PREDECESSOR_EXIT_WAIT_MS = 20_000;
/** Upper bound for a graceful `daemon.stop()` before the process exits anyway. */
const GRACEFUL_STOP_TIMEOUT_MS = 15_000;

async function isExistingDaemonHealthy(daemonJsonPath: string): Promise<DaemonDiscoveryInfo | null> {
  if (!existsSync(daemonJsonPath)) return null;
  try {
    const info = JSON.parse(readFileSync(daemonJsonPath, "utf8")) as DaemonDiscoveryInfo;
    if (!info.httpUrl || !info.token) return null;
    const controller = new AbortController();
    // Generous: a live daemon that is briefly busy must not be mistaken for a dead one.
    const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
    const res = await fetch(`${info.httpUrl}/health`, {
      headers: { Authorization: `Bearer ${info.token}` },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) return info;
    return null;
  } catch {
    return null;
  }
}

export type PortOwnerState = "annad" | "annad_stopping" | "free_or_foreign";

/** Who answers `/health` on `port`: a live annad, an annad that is shutting down, or nobody/foreign. */
export async function probePortOwner(port: number, timeoutMs = HEALTH_TIMEOUT_MS): Promise<PortOwnerState> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: controller.signal });
    if (res.headers.get(ANNA_DAEMON_HEADER) === "1") {
      return res.status === 503 ? "annad_stopping" : "annad";
    }
    // Daemons built before the header existed answer an unauthenticated /health with this exact body.
    if (res.status !== 401) return "free_or_foreign";
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
    return body?.error === "Unauthorized" ? "annad" : "free_or_foreign";
  } catch {
    return "free_or_foreign"; // nothing listening (or not HTTP) → free for us / unrelated program
  } finally {
    clearTimeout(timer);
  }
}

/**
 * True when the preferred port is already owned by another (live) annad (even if `daemon.json` is
 * stale or was overwritten). Must run BEFORE `new AnnaDaemon()`, whose constructor reconciles crash
 * orphans in the shared SQLite and would wrongly mark the live daemon's running agents as crashed.
 */
export async function isPortHeldByAnnad(port: number, timeoutMs = HEALTH_TIMEOUT_MS): Promise<boolean> {
  return (await probePortOwner(port, timeoutMs)) === "annad";
}

/** Waits while the port is held by an annad that is shutting down; returns the final owner state. */
export async function waitForPortRelease(
  port: number,
  waitMs = PREDECESSOR_EXIT_WAIT_MS,
  pollMs = 250,
): Promise<PortOwnerState> {
  const deadline = Date.now() + waitMs;
  let state = await probePortOwner(port);
  while (state === "annad_stopping" && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, pollMs));
    state = await probePortOwner(port, 1000);
  }
  return state;
}

async function main(): Promise<void> {
  const args = parseDaemonCliArgs(process.argv.slice(2));
  // Re-apply ANNA_* / PATH forwarded by a detached launch (WMI starts us with the registry env).
  applyLaunchEnv(args.annaEnv);

  const paths = resolveAnnaPaths();
  ensureAnnaDirectories(paths);
  const logger = installDaemonLogging({ logPath: paths.daemonLogPath });

  if (args.shutdownAll) {
    // Offline fallback mode (triggered by desktop "Quit ANNA Completely" when WS is disconnected):
    // 1) If a live annad is still reachable via daemon.json, ask it to gracefully shut down first so
    //    we never mutate SQLite under a running daemon and all bound CLI trees stop cleanly.
    // 2) Otherwise (annad already dead/crashed), settle any stale running rows directly and remove stale daemon.json.
    let settledCount = 0;
    try {
      const liveDaemon = await isExistingDaemonHealthy(paths.daemonJsonPath);
      if (liveDaemon) {
        try {
          const ctrl = new AbortController();
          const t = setTimeout(() => ctrl.abort(), 5_000);
          await fetch(`${liveDaemon.httpUrl}/api/system/graceful-stop`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${liveDaemon.token}`,
              "Content-Type": "application/json",
            },
            body: "{}",
            signal: ctrl.signal,
          });
          clearTimeout(t);
          // Wait up to 5s for the live daemon to release port & finish WAL checkpoint
          await waitForPortRelease(liveDaemon.port, 5_000, 150);
          logger.write("info", `[annad] --shutdown-all delegated to live daemon (pid=${liveDaemon.pid}) cleanly`);
          process.exit(0);
        } catch {
          // Fall through to offline SQLite sweep if loopback stop failed
        }
      }
      const sqlite = new AnnaSqlite(paths.dbPath);
      try {
        const repos = createRepositories(sqlite);
        const now = Date.now();
        sqlite.transaction(() => {
          for (const sa of repos.subAgents.list({ includeArchived: false })) {
            if (sa.status !== "running") continue;
            const settled = settleRunningChecklistOnWorkerExit(sa.checklist ?? [], "waiting");
            repos.subAgents.update(sa.id, {
              status: "waiting",
              interruptedAt: now,
              pid: null,
              ...(settled.changed ? { checklist: settled.items } : {}),
            });
            settledCount += 1;
          }
          sqlite.db
            .query("UPDATE system_state SET anna_status = 'idle', updated_at = ? WHERE id = 'singleton'")
            .run(now);
          sqlite.db
            .query(
              `UPDATE agent_turns
               SET status = 'aborted', ended_at = COALESCE(ended_at, ?),
                   duration_ms = COALESCE(duration_ms, MAX(0, ? - started_at))
               WHERE status = 'running'`,
            )
            .run(now, now);
        });
        sqlite.checkpointTruncate();
      } finally {
        sqlite.close();
      }
      removeDiscoveryFileIfOwned(paths.daemonJsonPath);
      logger.write("info", `[annad] --shutdown-all offline sweep complete (settledWorkers=${settledCount})`);
      process.exit(0);
    } catch (err) {
      logger.write("error", `[annad] --shutdown-all offline sweep failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
  }

  if (args.detach) {
    // Launcher mode (desktop self-heal): start the real daemon outside our Job Object and exit.
    const res = launchDetachedDaemon();
    logger.write(
      res.ok ? "info" : "error",
      `[annad] detached launch via ${res.method}: ok=${res.ok} pid=${res.pid ?? "?"}${res.error ? ` (${res.error})` : ""}`,
    );
    process.exit(res.ok ? 0 : 1);
  }

  const existing = await isExistingDaemonHealthy(paths.daemonJsonPath);
  if (existing) {
    console.log(
      `[annad] Healthy instance already running at ${existing.httpUrl} (pid=${existing.pid}). Exiting cleanly.`,
    );
    process.exit(0);
  }

  // Single instance, part 1: the lock file. Waits out a predecessor that is gracefully stopping
  // (restart), reclaims locks left by crashed / recycled pids, and otherwise backs off.
  const acquired = await acquireInstanceLock({
    lockPath: paths.instanceLockPath,
    waitForStopMs: PREDECESSOR_EXIT_WAIT_MS,
    waitForStartingMs: 3_000,
  });
  if (!acquired.ok) {
    console.log(
      `[annad] Another annad holds ${paths.instanceLockPath} (pid=${acquired.holder.pid}, state=${acquired.holder.state}, reason=${acquired.reason}). Not starting a second instance.`,
    );
    process.exit(0);
  }
  const lock: InstanceLock = acquired.lock;
  if (acquired.tookOverFrom) {
    console.warn(
      `[annad] Reclaimed stale instance lock from pid=${acquired.tookOverFrom.pid} (state=${acquired.tookOverFrom.state}).`,
    );
  }
  const stopHeartbeat = lock.startHeartbeat(5_000);
  let stopParentWatchdog: () => void = () => {};
  // Crash / process.exit path: never leave our lock or discovery file behind for the successor.
  process.on("exit", () => {
    stopParentWatchdog();
    stopHeartbeat();
    removeDiscoveryFileIfOwned(paths.daemonJsonPath);
    lock.release();
  });

  // Single instance, part 2: an annad built before the lock existed may still own the port.
  const preferredPort = Number(process.env.ANNA_PORT ?? 48219);
  const portOwner = await waitForPortRelease(preferredPort);
  if (portOwner === "annad") {
    console.log(
      `[annad] Another annad already owns port ${preferredPort} (daemon.json may be stale). Not starting a second instance.`,
    );
    process.exit(0);
  }

  let daemon: AnnaDaemon;
  let shuttingDown = false;
  const shutdown = async (signal: string, opts?: { respawnDetached?: boolean }) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(
      `[annad] Received ${signal}, shutting down gracefully${opts?.respawnDetached ? " (spawning detached hot-restart successor)" : ""}...`,
    );
    lock.update({ state: "stopping" });
    const forceTimer = setTimeout(() => {
      console.error(`[annad] Graceful stop exceeded ${GRACEFUL_STOP_TIMEOUT_MS}ms; exiting anyway.`);
      stopHeartbeat();
      removeDiscoveryFileIfOwned(paths.daemonJsonPath);
      lock.release();
      if (opts?.respawnDetached) {
        const res = launchDetachedDaemon();
        logger.write(
          res.ok ? "info" : "error",
          `[annad] hot-restart detached launch (forced timeout) via ${res.method}: ok=${res.ok} pid=${res.pid ?? "?"}${res.error ? ` (${res.error})` : ""}`,
        );
      }
      process.exit(0);
    }, GRACEFUL_STOP_TIMEOUT_MS);
    try {
      stopParentWatchdog();
      await daemon.stop();
    } catch (err) {
      console.error("[annad] Error during graceful stop:", err);
    } finally {
      clearTimeout(forceTimer);
      stopParentWatchdog();
      stopHeartbeat();
      removeDiscoveryFileIfOwned(paths.daemonJsonPath);
      lock.release();
      if (opts?.respawnDetached) {
        const res = launchDetachedDaemon();
        logger.write(
          res.ok ? "info" : "error",
          `[annad] hot-restart detached launch via ${res.method}: ok=${res.ok} pid=${res.pid ?? "?"}${res.error ? ` (${res.error})` : ""}`,
        );
      }
      process.exit(0);
    }
  };

  try {
    daemon = new AnnaDaemon({
      annaHome: paths.annaHome,
      onListening: (listeningInfo) => {
        lock.update({ state: "running", port: listeningInfo.port });
      },
      onHotRestart: () => shutdown("HOT_RESTART", { respawnDetached: true }),
      onShutdownAll: () => shutdown("SHUTDOWN_ALL"),
    });
    const info = daemon.start();
    lock.update({ state: "running", port: info.port });
    const watchedParentPid = resolveWatchedParentPid(args.parentPid);
    if (watchedParentPid !== null) {
      stopParentWatchdog = startParentProcessWatchdog({
        parentPid: watchedParentPid,
        onParentExit: (ppid) => {
          console.warn(
            `[annad] Watched parent process pid=${ppid} exited; shutting down dev/orphan daemon gracefully.`,
          );
          void shutdown(`PARENT_EXIT(${ppid})`);
        },
      });
    }
    console.log(
      `[annad] Listening on ${info.httpUrl} (ws=${info.wsUrl}, pid=${info.pid}, discovery=${paths.daemonJsonPath}, log=${logger.logPath}${watchedParentPid !== null ? `, parentWatchPid=${watchedParentPid}` : ""})`,
    );
  } catch (err) {
    console.error("[annad] Fatal startup error:", err);
    process.exit(1);
  }

  for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"] as const) {
    try {
      process.on(signal, () => void shutdown(signal));
    } catch {
      // signal not supported on this platform
    }
  }
}

if (import.meta.main) {
  void main().catch((err) => {
    console.error("[annad] main() crashed:", err);
    process.exit(1);
  });
}
