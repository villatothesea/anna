import { defaultIsPidAlive } from "./instance-lock.ts";

export const PARENT_WATCHDOG_DEFAULT_INTERVAL_MS = 5_000;

/**
 * Resolves the optional parent PID to watch (`--parent-pid` CLI flag overrides `ANNA_PARENT_PID`).
 * Returns `null` when unset, invalid, or equal to `selfPid`.
 */
export function resolveWatchedParentPid(
  cliParentPid?: number | null,
  env: Record<string, string | undefined> = process.env,
  selfPid = process.pid,
): number | null {
  let candidate: number | null = null;
  if (typeof cliParentPid === "number" && Number.isInteger(cliParentPid) && cliParentPid > 0) {
    candidate = cliParentPid;
  } else {
    const raw = env.ANNA_PARENT_PID?.trim();
    if (raw && /^\d+$/.test(raw)) {
      const parsed = Number(raw);
      if (Number.isInteger(parsed) && parsed > 0) {
        candidate = parsed;
      }
    }
  }
  if (candidate === null || candidate === selfPid) return null;
  return candidate;
}

export interface ParentWatchdogOptions {
  parentPid: number;
  intervalMs?: number;
  isPidAlive?: (pid: number) => boolean;
  onParentExit: (parentPid: number) => void;
}

/**
 * Starts a lightweight, unref'd interval watchdog that invokes `onParentExit` once when
 * `parentPid` is no longer alive. Designed for DEV/preview `annad` instances so closing or
 * killing the parent launcher/window never leaves an orphan 300+ MB `bun.exe` behind.
 */
export function startParentProcessWatchdog(options: ParentWatchdogOptions): () => void {
  const intervalMs = Math.max(100, Math.floor(options.intervalMs ?? PARENT_WATCHDOG_DEFAULT_INTERVAL_MS));
  const isAlive = options.isPidAlive ?? defaultIsPidAlive;
  let stopped = false;
  let triggered = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };

  const check = () => {
    if (stopped || triggered) return;
    let alive = true;
    try {
      alive = isAlive(options.parentPid);
    } catch {
      alive = false;
    }
    if (!alive) {
      triggered = true;
      stop();
      options.onParentExit(options.parentPid);
    }
  };

  timer = setInterval(check, intervalMs);
  timer.unref?.();
  // Also schedule an immediate micro-delay check so an already-dead parent is caught promptly.
  const initialTimer = setTimeout(check, Math.min(intervalMs, 250));
  initialTimer.unref?.();

  return () => {
    clearTimeout(initialTimer);
    stop();
  };
}
