import fs from "fs/promises";
import os from "os";
import proc, { type ChildProcess } from "process";
import { isAvailable as isDesktopAvailable } from "nsh/desktop";

/** Minimum cooldown (ms) between automatic or manual `annad` respawn attempts (first retry). */
export const DAEMON_RESPAWN_COOLDOWN_MS = 5_000;
/** Consecutive WebSocket reconnect failures before auto-respawn triggers. */
export const DAEMON_RESPAWN_FAILURE_THRESHOLD = 2;
/** Backoff ceiling between consecutive unsuccessful respawns (no infinite tight self-heal loop). */
export const DAEMON_RESPAWN_MAX_COOLDOWN_MS = 60_000;
/** Freshness window (ms) within which an on-disk `annad.lock` suppresses duplicate watchdog WMI spawns. */
export const DAEMON_LOCK_ACTIVE_FRESHNESS_MS = 20_000;

const DEFAULT_DAEMON_PORT = 48219;
/** A busy-but-alive daemon must not be mistaken for a dead one (that spawned duplicates). */
const DEFAULT_HEALTH_TIMEOUT_MS = 2500;

export interface DaemonDiscoveryRecord {
  pid: number;
  host: string;
  port: number;
  token: string;
  wsUrl: string;
  httpUrl: string;
  version: string;
}

export interface DaemonInstanceLockRecord {
  pid: number;
  state: "starting" | "running" | "stopping";
  acquiredAt: number;
  heartbeatAt: number;
  port?: number;
}

/** Keep spawned `ChildProcess` handles referenced until exit so QuickJS GC never drops them. */
const activeDaemonChildren = new Set<ChildProcess>();

function safeEnv(key: string): string | undefined {
  try {
    const val = proc.env?.[key];
    return typeof val === "string" && val.trim().length > 0 ? val.trim() : undefined;
  } catch {
    return undefined;
  }
}

function parentDirOf(filePath: string): string | null {
  const clean = filePath.replace(/[\\/]+$/, "");
  const sep = Math.max(clean.lastIndexOf("\\"), clean.lastIndexOf("/"));
  if (sep <= 0) return null;
  return clean.slice(0, sep);
}

function isDevModeEnv(): boolean {
  const devFlag = safeEnv("ANNA_DEV_MODE")?.toLowerCase();
  if (devFlag === "1" || devFlag === "true") return true;
  const envHome = safeEnv("ANNA_HOME")?.toLowerCase() ?? "";
  if (envHome.includes(".anna-dev")) return true;
  try {
    const dataDir = ((proc as unknown as { dataDir?: string }).dataDir ?? "").trim().toLowerCase();
    if (dataDir.includes(".anna-dev") || dataDir.includes("io.anna.desktop.dev")) return true;
  } catch {
    // ignore
  }
  return false;
}

function resolveLocalAnnaFileCandidates(fileName: string): { candidates: string[]; devMode: boolean } {
  const candidates: string[] = [];
  const pushUnique = (p: string) => {
    if (p && !candidates.includes(p)) candidates.push(p);
  };

  let explicitHome = safeEnv("ANNA_HOME") ?? "";
  let devMode = isDevModeEnv();
  try {
    const dataDir = ((proc as unknown as { dataDir?: string }).dataDir ?? "").trim();
    if (!explicitHome && dataDir && /[\\/]\.anna-dev[\\/]ui-data[\\/]?$/i.test(dataDir)) {
      explicitHome = dataDir.replace(/[\\/]ui-data[\\/]?$/i, "");
      devMode = true;
    }
  } catch {
    // ignore
  }

  if (explicitHome) {
    const clean = explicitHome.replace(/[\\/]+$/, "");
    pushUnique(`${clean}/${fileName}`);
    pushUnique(`${clean}\\${fileName}`);
  }

  // Strict isolation: when `ANNA_HOME` is explicitly set or DEV mode is active, NEVER fall back
  // to production `${homeDir}/.anna/*` or production port 48219!
  if (!explicitHome && !devMode) {
    pushUnique(`\${homeDir}/.anna/${fileName}`);

    try {
      const home = os.homedir();
      if (home && home.trim()) {
        const clean = home.trim().replace(/[\\/]+$/, "");
        pushUnique(`${clean}/.anna/${fileName}`);
        pushUnique(`${clean}\\.anna\\${fileName}`);
      }
    } catch {
      // os.homedir requires capabilities.homeDir
    }

    const up = safeEnv("USERPROFILE") ?? safeEnv("HOME");
    if (up) {
      const clean = up.replace(/[\\/]+$/, "");
      pushUnique(`${clean}/.anna/${fileName}`);
      pushUnique(`${clean}\\.anna\\${fileName}`);
    }
  }

  return { candidates, devMode };
}

/** Reads `~/.anna/annad.lock` (respecting `ANNA_HOME` & DEV isolation). */
export async function readLocalDaemonLock(): Promise<DaemonInstanceLockRecord | null> {
  const { candidates } = resolveLocalAnnaFileCandidates("annad.lock");
  for (const filePath of candidates) {
    try {
      const raw = await fs.readFile(filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<DaemonInstanceLockRecord>;
      if (typeof parsed.pid !== "number" || !Number.isInteger(parsed.pid) || parsed.pid <= 0) {
        continue;
      }
      const state =
        parsed.state === "running" || parsed.state === "stopping" || parsed.state === "starting"
          ? parsed.state
          : "starting";
      return {
        pid: parsed.pid,
        state,
        acquiredAt: typeof parsed.acquiredAt === "number" ? parsed.acquiredAt : 0,
        heartbeatAt: typeof parsed.heartbeatAt === "number" ? parsed.heartbeatAt : 0,
        ...(typeof parsed.port === "number" ? { port: parsed.port } : {}),
      };
    } catch {
      // try next candidate
    }
  }
  return null;
}

/**
 * Pure check: returns `true` when `annad.lock` belongs to an actively booting/running/stopping
 * `annad` whose heartbeat/acquisition timestamp is within `freshnessMs` (default 20s).
 * Prevents the desktop watchdog from launching a second WMI `annad` while the first is still booting.
 */
export function isDaemonLockActive(
  lock: DaemonInstanceLockRecord | null,
  nowMs = Date.now(),
  freshnessMs = DAEMON_LOCK_ACTIVE_FRESHNESS_MS,
): boolean {
  if (!lock || !Number.isInteger(lock.pid) || lock.pid <= 0) return false;
  const lastTs = Math.max(lock.heartbeatAt || 0, lock.acquiredAt || 0);
  if (!Number.isFinite(lastTs) || lastTs <= 0) return false;
  const ageMs = nowMs - lastTs;
  return ageMs >= -5_000 && ageMs <= Math.max(1_000, freshnessMs);
}

/** Returns `true` when a fresh `annad.lock` indicates `annad` is already starting or running. */
export async function hasActiveLocalDaemonLock(
  nowMs = Date.now(),
  freshnessMs = DAEMON_LOCK_ACTIVE_FRESHNESS_MS,
): Promise<boolean> {
  const lock = await readLocalDaemonLock();
  return isDaemonLockActive(lock, nowMs, freshnessMs);
}

/** Reads `~/.anna/daemon.json` (respecting `ANNA_HOME`, DEV isolation, and nsh's `${homeDir}` placeholder). */
export async function readLocalDaemonDiscovery(): Promise<DaemonDiscoveryRecord | null> {
  const { candidates, devMode } = resolveLocalAnnaFileCandidates("daemon.json");

  for (const filePath of candidates) {
    try {
      const raw = await fs.readFile(filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<DaemonDiscoveryRecord>;
      if (
        typeof parsed.port === "number" &&
        parsed.port > 0 &&
        typeof parsed.token === "string" &&
        parsed.token.length > 0
      ) {
        if (devMode && parsed.port === DEFAULT_DAEMON_PORT) {
          continue;
        }
        const host = parsed.host || "127.0.0.1";
        return {
          pid: typeof parsed.pid === "number" ? parsed.pid : 0,
          host,
          port: parsed.port,
          token: parsed.token,
          wsUrl: parsed.wsUrl || `ws://${host}:${parsed.port}/ws`,
          httpUrl: parsed.httpUrl || `http://${host}:${parsed.port}`,
          version: parsed.version || "1.0.0",
        };
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

export interface DaemonHealthProbeDetail {
  alive: boolean;
  authenticated: boolean;
  stopping: boolean;
  pid: number | null;
  port: number | null;
  version: string | null;
  httpUrl: string;
  token: string | null;
  error: string | null;
}

export async function probeLocalDaemonHealthDetailed(
  timeoutMs = DEFAULT_HEALTH_TIMEOUT_MS,
): Promise<DaemonHealthProbeDetail> {
  const discovery = await readLocalDaemonDiscovery();
  const devMode = isDevModeEnv();
  const explicitHome = Boolean(safeEnv("ANNA_HOME"));
  const envPort = Number(safeEnv("ANNA_PORT") ?? "");
  const fallbackPort =
    Number.isFinite(envPort) && envPort > 0
      ? envPort
      : devMode || explicitHome
        ? 0
        : DEFAULT_DAEMON_PORT;
  const httpUrl = discovery?.httpUrl ?? (fallbackPort > 0 ? `http://127.0.0.1:${fallbackPort}` : "");
  const token = discovery?.token ?? null;

  if (!httpUrl || typeof fetch !== "function") {
    return {
      alive: false,
      authenticated: false,
      stopping: false,
      pid: discovery?.pid ?? null,
      port: discovery?.port ?? null,
      version: discovery?.version ?? null,
      httpUrl,
      token,
      error: !httpUrl ? "daemon.json not found" : "fetch unavailable",
    };
  }

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = setTimeout(() => {
    try {
      controller?.abort();
    } catch {
      // ignore
    }
  }, Math.max(150, timeoutMs));

  try {
    const res = await fetch(`${httpUrl}/health`, {
      ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (res.status === 503) {
      return {
        alive: false,
        authenticated: false,
        stopping: true,
        pid: discovery?.pid ?? null,
        port: discovery?.port ?? null,
        version: discovery?.version ?? null,
        httpUrl,
        token,
        error: "Daemon is shutting down (503)",
      };
    }
    if (res.ok) {
      let body: { pid?: number; port?: number; version?: string } | null = null;
      try {
        body = (await res.json()) as { pid?: number; port?: number; version?: string };
      } catch {
        body = null;
      }
      return {
        alive: true,
        authenticated: true,
        stopping: false,
        pid: typeof body?.pid === "number" ? body.pid : (discovery?.pid ?? null),
        port: typeof body?.port === "number" ? body.port : (discovery?.port ?? null),
        version: typeof body?.version === "string" ? body.version : (discovery?.version ?? null),
        httpUrl,
        token,
        error: null,
      };
    }
    if (res.status === 401) {
      const isAnnad = res.headers.get("x-anna-daemon") === "1";
      return {
        alive: isAnnad,
        authenticated: false,
        stopping: false,
        pid: discovery?.pid ?? null,
        port: discovery?.port ?? null,
        version: discovery?.version ?? null,
        httpUrl,
        token,
        error: token
          ? "Auth token mismatch with running annad (401)"
          : "Missing daemon.json auth token (401)",
      };
    }
    return {
      alive: false,
      authenticated: false,
      stopping: false,
      pid: discovery?.pid ?? null,
      port: discovery?.port ?? null,
      version: discovery?.version ?? null,
      httpUrl,
      token,
      error: `HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      alive: false,
      authenticated: false,
      stopping: false,
      pid: discovery?.pid ?? null,
      port: discovery?.port ?? null,
      version: discovery?.version ?? null,
      httpUrl,
      token,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Probes whether the local `annad` recorded in `daemon.json` (or default port) answers `/health`
 * and is usable (either authenticated 200 OK, or an unauthenticated live annad when `daemon.json` was missing).
 */
export async function probeLocalDaemonHealth(timeoutMs = DEFAULT_HEALTH_TIMEOUT_MS): Promise<boolean> {
  const detail = await probeLocalDaemonHealthDetailed(timeoutMs);
  if (detail.stopping) return false;
  if (detail.authenticated) return true;
  // If we had a token from daemon.json and got 401, daemon.json is stale/unusable; only treat bare 401
  // (no token on disk) as a live port-holding annad so the watchdog doesn't spawn a duplicate over it.
  return detail.alive && !detail.token;
}

async function resolveDaemonEntryScript(): Promise<string | null> {
  const candidates: string[] = [];
  const pushUnique = (p: string | null | undefined) => {
    if (p && p.trim() && !candidates.includes(p.trim())) candidates.push(p.trim());
  };

  pushUnique(safeEnv("ANNA_DAEMON_JS"));

  const buildMetaEnv = safeEnv("ANNA_BUILD_META");
  if (buildMetaEnv) {
    const metaDir = parentDirOf(buildMetaEnv);
    if (metaDir) {
      pushUnique(`${metaDir}/annad.js`);
      pushUnique(`${metaDir}\\annad.js`);
    }
  }

  const appDir = safeEnv("ANNA_APP_DIR");
  if (appDir) {
    const clean = appDir.replace(/[\\/]+$/, "");
    pushUnique(`${clean}/nsh/annad.js`);
    pushUnique(`${clean}\\nsh\\annad.js`);
  }

  const repoRoot = safeEnv("ANNA_REPO_ROOT");
  if (repoRoot) {
    const clean = repoRoot.replace(/[\\/]+$/, "");
    pushUnique(`${clean}/packages/daemon/src/index.ts`);
    pushUnique(`${clean}\\packages\\daemon\\src\\index.ts`);
  }

  // Standard Windows portable installation fallback
  pushUnique("C:\\Programs\\ANNA\\nsh\\annad.js");
  pushUnique("C:/Programs/ANNA/nsh/annad.js");

  for (const candidate of candidates) {
    try {
      if (await fs.exists(candidate)) return candidate;
    } catch {
      // ignore inaccessible paths
    }
  }
  return null;
}

/**
 * Verified `SAFE-A` Bun/JSC/mimalloc memory profile for `annad` (preserves DFG JIT & `bun:ffi`).
 * Injected directly by `ANNA.exe` (`scripts/package-portable.ps1`), passed through `nsh.json`
 * `capabilities.process.env`, and re-applied in `packages/daemon/src/lifecycle/detached-launch.ts`.
 */
export const DAEMON_SAFE_A_ENV: Readonly<Record<string, string>> = {
  BUN_JSC_useConcurrentGC: "0",
  BUN_JSC_numberOfGCMarkers: "1",
  BUN_JSC_useConcurrentJIT: "0",
  BUN_JSC_useFTLJIT: "0",
  MIMALLOC_PURGE_DELAY: "0",
  MIMALLOC_PURGE_DECOMMITS: "1",
  MIMALLOC_ARENA_EAGER_COMMIT: "0",
};

/**
 * Arguments for the self-heal launch: `bun --smol run <entry> --detach`.
 *
 * nsh's `process.spawn` puts every child in a `KILL_ON_JOB_CLOSE` Job Object (no breakaway) with an
 * allow-listed environment, so a daemon spawned directly died with the window / a hot reload and
 * lost `ANNA_*` vars. With `--detach`, the spawned `bun` is only a short-lived launcher: annad's
 * entry re-creates itself via WMI outside our job, with the user's full environment + `SAFE-A`
 * runtime memory variables, forwarding `ANNA_*` + PATH explicitly (see
 * `packages/daemon/src/lifecycle/detached-launch.ts`).
 */
export function buildDaemonLaunchArgs(entry: string): string[] {
  return ["--smol", "run", entry, "--detach"];
}

/**
 * Spawns `annad` silently in the background (detached launcher, see `buildDaemonLaunchArgs`).
 * Returns `true` if a spawn was initiated (or daemon came up during brief readiness poll).
 */
export async function spawnLocalDaemonProcess(): Promise<boolean> {
  if (!isDesktopAvailable) return false;
  const entry = await resolveDaemonEntryScript();
  if (!entry) return false;

  const commands = proc.platform === "windows" ? ["bun", "bun.exe"] : ["bun"];
  let child: ChildProcess | null = null;
  for (const cmd of commands) {
    try {
      child = proc.spawn(cmd, buildDaemonLaunchArgs(entry), { stdin: "null" });
      break;
    } catch {
      // try next executable alias
    }
  }
  if (!child) return false;

  activeDaemonChildren.add(child);
  child.on("exit", () => {
    activeDaemonChildren.delete(child!);
  });

  // Brief readiness poll so the caller's next WebSocket reconnect sees the fresh daemon.json immediately
  // (the WMI hop + annad boot takes ~1-3s; a restarting predecessor may need longer, which the
  // regular reconnect loop covers).
  for (let i = 0; i < 15; i++) {
    await new Promise<void>((r) => setTimeout(r, 200));
    if (await probeLocalDaemonHealth(350)) {
      return true;
    }
  }
  return true;
}

export interface DaemonRespawnWatchdogOptions {
  /** Minimum interval (ms) between respawn attempts; defaults to DAEMON_RESPAWN_COOLDOWN_MS (5000ms). */
  cooldownMs?: number;
  /**
   * Upper bound (ms) for the exponential backoff between consecutive respawns that did not bring
   * the daemon back (cooldown × 2^(n-1)); defaults to DAEMON_RESPAWN_MAX_COOLDOWN_MS (60s).
   */
  maxCooldownMs?: number;
  /** Clock provider (ms); defaults to `Date.now`. */
  now?: () => number;
  /** Returns false in demo/headless test environments where real OS spawns must never happen. */
  isEligible?: () => boolean;
  /** Checks whether a fresh `annad.lock` already indicates an actively starting/running daemon (true = skip respawn). */
  hasActiveLock?: () => Promise<boolean> | boolean;
  /** Probes whether the daemon is already healthy (true = alive -> skip respawn). */
  probeHealth?: () => Promise<boolean>;
  /** Performs the actual daemon spawn; returns true when a respawn attempt ran. */
  spawnDaemon?: () => Promise<boolean> | boolean;
}

export interface DaemonRespawnWatchdog {
  /**
   * Ensures `annad` is running:
   * - Single-flight lock prevents concurrent duplicate spawns.
   * - Cooldown debounce skips repeated spawns within `cooldownMs`.
   * - Probes health first (unless `skipHealthProbe` is true); spawns only when unreachable.
   */
  ensureDaemonRunning: (opts?: { skipHealthProbe?: boolean }) => Promise<boolean>;
  /** Clears cooldown and backoff (manual retry, or once the daemon is confirmed connected). */
  reset: () => void;
  /** Current cooldown (ms) the next attempt must wait for after the previous one. */
  currentCooldownMs: () => number;
}

export function createDaemonRespawnWatchdog(
  options: DaemonRespawnWatchdogOptions = {},
): DaemonRespawnWatchdog {
  const cooldownMs = Math.max(0, options.cooldownMs ?? DAEMON_RESPAWN_COOLDOWN_MS);
  const now = options.now ?? (() => Date.now());
  const isEligible = options.isEligible ?? (() => isDesktopAvailable);
  // Default to real `annad.lock` check only when using the real health probe (never pollute isolated unit tests).
  const hasActiveLock =
    options.hasActiveLock ??
    (options.probeHealth ? () => false : () => hasActiveLocalDaemonLock(now()));
  const probeHealth = options.probeHealth ?? (() => probeLocalDaemonHealth());
  const spawnDaemon = options.spawnDaemon ?? (() => spawnLocalDaemonProcess());

  const maxCooldownMs = Math.max(cooldownMs, options.maxCooldownMs ?? DAEMON_RESPAWN_MAX_COOLDOWN_MS);

  let lastAttemptAt = -Infinity;
  /** Spawns since the daemon was last seen healthy/connected (drives the backoff). */
  let spawnStreak = 0;
  let inFlight: Promise<boolean> | null = null;

  const currentCooldownMs = () =>
    spawnStreak <= 1 ? cooldownMs : Math.min(maxCooldownMs, cooldownMs * 2 ** (spawnStreak - 1));

  function ensureDaemonRunning(opts?: { skipHealthProbe?: boolean }): Promise<boolean> {
    if (!isEligible()) return Promise.resolve(false);
    if (inFlight) return inFlight;

    const ts = now();
    if (ts - lastAttemptAt < currentCooldownMs()) {
      return Promise.resolve(false);
    }

    inFlight = (async () => {
      try {
        if (!opts?.skipHealthProbe) {
          const lockActive = await Promise.resolve(hasActiveLock()).catch(() => false);
          if (lockActive) {
            // Another `annad` already holds a fresh `annad.lock` (e.g. cold boot in progress):
            // never launch a competing detached WMI `annad`.
            return false;
          }
          const alive = await probeHealth().catch(() => false);
          if (alive) {
            // A live daemon (merely slow to hand-shake) ends the streak: never respawn over it.
            spawnStreak = 0;
            return false;
          }
        }
        lastAttemptAt = now();
        spawnStreak += 1;
        const result = await spawnDaemon();
        return Boolean(result);
      } catch {
        return false;
      } finally {
        inFlight = null;
      }
    })();

    return inFlight;
  }

  return {
    ensureDaemonRunning,
    reset() {
      lastAttemptAt = -Infinity;
      spawnStreak = 0;
    },
    currentCooldownMs,
  };
}

const defaultWatchdog = createDaemonRespawnWatchdog();

/** Module-level default helper to respawn `annad` in a real desktop runtime with cooldown & single-flight lock. */
export function ensureDaemonRunning(opts?: { skipHealthProbe?: boolean }): Promise<boolean> {
  return defaultWatchdog.ensureDaemonRunning(opts);
}

/**
 * Offline fallback for "Full Quit ANNA" when `annad` is already unreachable/crashed:
 * runs `bun --smol run <annadEntry> --shutdown-all` headlessly so any stale running rows
 * in `~/.anna/anna.sqlite` are settled cleanly and stale discovery files are removed.
 */
export async function runOfflineShutdownAllFallback(timeoutMs = 5000): Promise<boolean> {
  if (!isDesktopAvailable) return false;
  const entry = await resolveDaemonEntryScript();
  if (!entry) return false;
  const commands = proc.platform === "windows" ? ["bun", "bun.exe"] : ["bun"];
  for (const cmd of commands) {
    try {
      const child = proc.spawn(cmd, ["--smol", "run", entry, "--shutdown-all"], { stdin: "null" });
      return await new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(ok);
        };
        const timer = setTimeout(() => {
          try {
            child.kill();
          } catch {
            // ignore
          }
          finish(false);
        }, Math.max(500, timeoutMs));
        child.on("exit", (result) => finish(result.code === 0));
      });
    } catch {
      // try next executable alias
    }
  }
  return false;
}
