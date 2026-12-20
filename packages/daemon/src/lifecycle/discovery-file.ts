import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import type { DaemonDiscoveryInfo } from "@anna/shared";

/**
 * `daemon.json` I/O that never exposes a half-written file.
 *
 * The desktop re-reads `daemon.json` on every (re)connect. A plain `writeFileSync` truncates first,
 * so a reader racing the write saw `""` / partial JSON, concluded "no daemon", and started the
 * self-heal respawn loop. Writes go to a pid-unique temp file and are renamed over the target
 * (atomic on NTFS/ext4); Windows sharing violations (a reader holding the file) are retried.
 */
function sleepSync(ms: number): void {
  try {
    Bun.sleepSync(ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // spin (fallback only)
    }
  }
}

export function writeDiscoveryFileAtomic(
  path: string,
  info: DaemonDiscoveryInfo,
  options?: { retries?: number; retryDelayMs?: number },
): void {
  const body = JSON.stringify(info, null, 2);
  const tmp = `${path}.${process.pid}.tmp`;
  const retries = Math.max(0, options?.retries ?? 8);
  const delay = Math.max(1, options?.retryDelayMs ?? 25);
  writeFileSync(tmp, body, "utf8");
  for (let i = 0; i <= retries; i++) {
    try {
      renameSync(tmp, path);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (i === retries || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) break;
      sleepSync(delay * (i + 1));
    }
  }
  // Last resort: direct write (still better than no discovery file), then drop the temp file.
  try {
    writeFileSync(path, body, "utf8");
  } finally {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // ignore
    }
  }
}

export function readDiscoveryFile(path: string): DaemonDiscoveryInfo | null {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<DaemonDiscoveryInfo>;
    if (typeof parsed.port !== "number" || typeof parsed.token !== "string" || !parsed.token) return null;
    return parsed as DaemonDiscoveryInfo;
  } catch {
    return null;
  }
}

/**
 * Removes `daemon.json` on shutdown only when it still describes THIS process — a successor that
 * already started (restart overlap) must keep its file. Returns whether it was removed.
 */
export function removeDiscoveryFileIfOwned(path: string, pid: number = process.pid): boolean {
  const current = readDiscoveryFile(path);
  if (!current || current.pid !== pid) return false;
  try {
    rmSync(path, { force: true });
    return true;
  } catch {
    return false;
  }
}
