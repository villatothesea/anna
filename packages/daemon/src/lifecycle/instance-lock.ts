import { closeSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";

/**
 * Single-instance lock for `annad` (`~/.anna/annad.lock`).
 *
 * Acquired with an exclusive create (`wx`) BEFORE `new AnnaDaemon()` — whose constructor reconciles
 * crash orphans in the shared SQLite — so a second `annad` (double-click, desktop self-heal racing a
 * slow-but-alive daemon, two desktops) can never touch the live daemon's state, port or `daemon.json`.
 *
 * Staleness (crash / power loss leaves the file behind):
 * - the holder pid is gone → stale, taken over;
 * - the holder pid is alive but its heartbeat is older than `staleHeartbeatMs` → a recycled pid or a
 *   hung daemon → taken over (logged);
 * - the holder is `stopping` (graceful restart in flight) → wait up to `waitForStopMs` for it to
 *   release, instead of exiting and leaving nobody running (the classic "restart failed" race).
 */
export type InstanceLockState = "starting" | "running" | "stopping";

export interface InstanceLockRecord {
  pid: number;
  state: InstanceLockState;
  acquiredAt: number;
  heartbeatAt: number;
  port?: number;
}

export interface InstanceLockOptions {
  lockPath: string;
  pid?: number;
  now?: () => number;
  isPidAlive?: (pid: number) => boolean;
  /** Heartbeat older than this means the holder is dead/hung (default 45s). */
  staleHeartbeatMs?: number;
  /** How long to wait for a `stopping` holder to release (default 20s). */
  waitForStopMs?: number;
  /** How long to wait for a fresh `starting` holder (crashed mid-boot leaves no heartbeat) (default 0). */
  waitForStartingMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export type AcquireResult =
  | { ok: true; lock: InstanceLock; tookOverFrom: InstanceLockRecord | null }
  | { ok: false; holder: InstanceLockRecord; reason: "held" | "stopping_timeout" };

export interface InstanceLock {
  readonly lockPath: string;
  readonly pid: number;
  update(patch: Partial<Pick<InstanceLockRecord, "state" | "port">>): void;
  heartbeat(): void;
  /** Starts an unref'd heartbeat timer (default every 5s); returns a stop function. */
  startHeartbeat(intervalMs?: number): () => void;
  /** Removes the lock file iff it is still ours. Safe to call repeatedly / from `exit`. */
  release(): void;
  readonly released: boolean;
}

export function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

export function readInstanceLock(lockPath: string): InstanceLockRecord | null {
  try {
    const parsed = JSON.parse(readFileSync(lockPath, "utf8")) as Partial<InstanceLockRecord>;
    if (typeof parsed.pid !== "number" || parsed.pid <= 0) return null;
    return {
      pid: parsed.pid,
      state: parsed.state === "running" || parsed.state === "stopping" ? parsed.state : "starting",
      acquiredAt: typeof parsed.acquiredAt === "number" ? parsed.acquiredAt : 0,
      heartbeatAt: typeof parsed.heartbeatAt === "number" ? parsed.heartbeatAt : 0,
      ...(typeof parsed.port === "number" ? { port: parsed.port } : {}),
    };
  } catch {
    return null;
  }
}

export interface ActiveInstanceLockCheckOptions {
  lockPath: string;
  currentPid?: number;
  now?: () => number;
  isPidAlive?: (pid: number) => boolean;
  /** Heartbeat older than this means the holder is dead/hung (default 45s). */
  staleHeartbeatMs?: number;
}

/**
 * Synchronous guard: returns the active foreign `InstanceLockRecord` when `lockPath` is currently
 * held by another live process whose heartbeat is still fresh; returns `null` when unlocked, held
 * by our own PID (e.g. `index.ts` constructing `AnnaDaemon` after acquiring the lock), dead, or stale.
 */
export function inspectActiveForeignInstanceLock(
  options: ActiveInstanceLockCheckOptions,
): InstanceLockRecord | null {
  const holder = readInstanceLock(options.lockPath);
  if (!holder) return null;
  const currentPid = options.currentPid ?? process.pid;
  if (holder.pid === currentPid) return null;
  const now = options.now ?? (() => Date.now());
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive;
  const staleHeartbeatMs = options.staleHeartbeatMs ?? 45_000;
  if (!isPidAlive(holder.pid)) return null;
  const heartbeatAge = now() - Math.max(holder.heartbeatAt, holder.acquiredAt);
  if (heartbeatAge > staleHeartbeatMs) return null;
  return holder;
}

function fileAgeMs(path: string, now: number): number {
  try {
    return now - statSync(path).mtimeMs;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function tryCreateExclusive(lockPath: string, record: InstanceLockRecord): boolean {
  let fd: number;
  try {
    fd = openSync(lockPath, "wx");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "EEXIST") return false;
    throw err;
  }
  try {
    writeSync(fd, JSON.stringify(record));
  } finally {
    closeSync(fd);
  }
  return true;
}

function removeQuietly(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // locked by a reader for a moment: the next attempt retries
  }
}

export async function acquireInstanceLock(options: InstanceLockOptions): Promise<AcquireResult> {
  const pid = options.pid ?? process.pid;
  const now = options.now ?? (() => Date.now());
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive;
  const staleHeartbeatMs = options.staleHeartbeatMs ?? 45_000;
  const waitForStopMs = options.waitForStopMs ?? 20_000;
  const waitForStartingMs = options.waitForStartingMs ?? 0;
  const pollMs = Math.max(10, options.pollMs ?? 200);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const started = now();
  let tookOverFrom: InstanceLockRecord | null = null;

  for (let attempt = 0; attempt < 10_000; attempt++) {
    const t = now();
    const record: InstanceLockRecord = { pid, state: "starting", acquiredAt: t, heartbeatAt: t };
    if (tryCreateExclusive(options.lockPath, record)) {
      return { ok: true, lock: createLockHandle(options.lockPath, pid, now, record), tookOverFrom };
    }

    const holder = readInstanceLock(options.lockPath);
    if (!holder) {
      // Unreadable: a writer mid-flight (fresh) or garbage (old) → only reclaim garbage.
      if (fileAgeMs(options.lockPath, t) > 2_000) removeQuietly(options.lockPath);
      else await sleep(pollMs);
      continue;
    }
    if (holder.pid === pid) {
      // Our own pid (re-entry after an in-process restart): adopt it.
      const adopted: InstanceLockRecord = { ...holder, state: "starting", heartbeatAt: t };
      writeFileSync(options.lockPath, JSON.stringify(adopted));
      return { ok: true, lock: createLockHandle(options.lockPath, pid, now, adopted), tookOverFrom };
    }
    const alive = isPidAlive(holder.pid);
    const heartbeatAge = t - Math.max(holder.heartbeatAt, holder.acquiredAt);
    if (!alive || heartbeatAge > staleHeartbeatMs) {
      tookOverFrom = holder;
      removeQuietly(options.lockPath);
      continue;
    }
    if (holder.state === "stopping") {
      if (t - started < waitForStopMs) {
        await sleep(pollMs);
        continue;
      }
      return { ok: false, holder, reason: "stopping_timeout" };
    }
    if (holder.state === "starting" && t - started < waitForStartingMs) {
      await sleep(pollMs);
      continue;
    }
    return { ok: false, holder, reason: "held" };
  }
  const holder = readInstanceLock(options.lockPath) ?? { pid: 0, state: "running", acquiredAt: 0, heartbeatAt: 0 };
  return { ok: false, holder, reason: "held" };
}

function createLockHandle(
  lockPath: string,
  pid: number,
  now: () => number,
  initial: InstanceLockRecord,
): InstanceLock {
  let current = { ...initial };
  let released = false;

  const persist = () => {
    if (released) return;
    // Only ever rewrite a lock that is still ours (never resurrect / clobber a successor's).
    const onDisk = readInstanceLock(lockPath);
    if (onDisk && onDisk.pid !== pid) {
      released = true;
      return;
    }
    const tmp = `${lockPath}.${pid}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(current));
      renameSync(tmp, lockPath);
    } catch {
      removeQuietly(tmp);
      try {
        writeFileSync(lockPath, JSON.stringify(current));
      } catch {
        // transient sharing violation: next heartbeat retries
      }
    }
  };

  const handle: InstanceLock = {
    lockPath,
    pid,
    get released() {
      return released;
    },
    update(patch) {
      current = { ...current, ...patch, heartbeatAt: now() };
      persist();
    },
    heartbeat() {
      current = { ...current, heartbeatAt: now() };
      persist();
    },
    startHeartbeat(intervalMs = 5_000) {
      const timer = setInterval(() => handle.heartbeat(), Math.max(50, intervalMs));
      (timer as { unref?: () => void }).unref?.();
      return () => clearInterval(timer);
    },
    release() {
      if (released) return;
      released = true;
      const onDisk = readInstanceLock(lockPath);
      if (!onDisk || onDisk.pid === pid) removeQuietly(lockPath);
    },
  };
  return handle;
}
