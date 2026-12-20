import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Repositories } from "../db/repos/index.ts";
import { SCHEMA_VERSION } from "../db/schema.ts";
import { execGit } from "./git.ts";
import { unlinkNodeModulesJunctionIfPresent } from "./env-isolator.ts";
import { unlinkWorktreeManagedSkills } from "../cli-supply/skill-sync-engine.ts";
import { isSafeManagedWorktreePath } from "./manager.ts";
import { cleanupStaleDirectBackups } from "./direct-backup.ts";

const LOG_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const DB_BACKUP_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const LOG_QUOTA_BYTES = 100 * 1024 * 1024; // 100 MiB
const OLD_DB_BACKUP_RE = /\.bak-v(\d+)$/i;

/**
 * Reaps SQLite migration backup files (`*.bak-v*`) older than 7 days once the live DB
 * has successfully upgraded past that backup's schema version.
 */
export function cleanupOldDbBackups(
  annaHome: string,
  options?: { maxAgeMs?: number; nowMs?: number; currentSchemaVersion?: number },
): { removedCount: number; freedBytes: number } {
  if (!annaHome || !existsSync(annaHome)) {
    return { removedCount: 0, freedBytes: 0 };
  }
  const maxAgeMs = options?.maxAgeMs ?? DB_BACKUP_RETENTION_MS;
  const nowMs = options?.nowMs ?? Date.now();
  const currentVersion = options?.currentSchemaVersion ?? SCHEMA_VERSION;

  let entries;
  try {
    entries = readdirSync(annaHome, { withFileTypes: true });
  } catch {
    return { removedCount: 0, freedBytes: 0 };
  }

  let removedCount = 0;
  let freedBytes = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const match = entry.name.match(OLD_DB_BACKUP_RE);
    if (!match) continue;
    const backupVer = Number(match[1]);
    // Only reap backups from strictly older schema versions (upgrade already succeeded)
    if (!Number.isFinite(backupVer) || backupVer >= currentVersion) continue;
    const abs = join(annaHome, entry.name);
    try {
      const st = statSync(abs);
      if (nowMs - st.mtimeMs >= maxAgeMs) {
        rmSync(abs, { force: true });
        removedCount += 1;
        freedBytes += st.size;
      }
    } catch {
      // ignore transient/locked file
    }
  }
  return { removedCount, freedBytes };
}

function collectLogFiles(
  dir: string,
  out: Array<{ path: string; mtimeMs: number; size: number }>,
): void {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectLogFiles(abs, out);
    } else if (entry.isFile()) {
      try {
        const st = statSync(abs);
        out.push({ path: abs, mtimeMs: st.mtimeMs, size: st.size });
      } catch {
        // ignore transient file
      }
    }
  }
}

export function enforceLogsQuota(
  logsDir: string,
  options?: { maxAgeMs?: number; maxBytes?: number; nowMs?: number },
): { removedCount: number; freedBytes: number } {
  if (!logsDir || !existsSync(logsDir)) {
    return { removedCount: 0, freedBytes: 0 };
  }
  const maxAgeMs = options?.maxAgeMs ?? LOG_RETENTION_MS;
  const maxBytes = options?.maxBytes ?? LOG_QUOTA_BYTES;
  const nowMs = options?.nowMs ?? Date.now();
  const files: Array<{ path: string; mtimeMs: number; size: number }> = [];
  collectLogFiles(logsDir, files);
  files.sort((a, b) => a.mtimeMs - b.mtimeMs); // oldest first

  let removedCount = 0;
  let freedBytes = 0;
  const kept: Array<{ path: string; mtimeMs: number; size: number }> = [];
  let totalBytes = 0;

  for (const file of files) {
    if (nowMs - file.mtimeMs > maxAgeMs) {
      try {
        rmSync(file.path, { force: true });
        removedCount++;
        freedBytes += file.size;
        continue;
      } catch {
        // file may be open; keep counting it
      }
    }
    kept.push(file);
    totalBytes += file.size;
  }

  for (const file of kept) {
    if (totalBytes <= maxBytes) break;
    try {
      rmSync(file.path, { force: true });
      totalBytes -= file.size;
      removedCount++;
      freedBytes += file.size;
    } catch {
      // ignore locked active log file
    }
  }

  return { removedCount, freedBytes };
}

/**
 * Background reaper that periodically retries cleanup of Windows NTFS-locked worktrees
 * marked as `status = 'pending_gc'`.
 */
export class GcReaper {
  private readonly repos: Repositories;
  private readonly annaHome?: string;
  private readonly logsDir?: string;
  private timer: ReturnType<typeof setInterval> | null = null;
  private bootTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private running = false;
  private lastQuotaSweepAt = 0;

  constructor(repos: Repositories, opts?: { annaHome?: string; logsDir?: string }) {
    this.repos = repos;
    this.annaHome = opts?.annaHome;
    this.logsDir = opts?.logsDir ?? (opts?.annaHome ? join(opts.annaHome, "logs") : undefined);
  }

  public start(intervalMs = 30_000): void {
    if (this.timer) return;
    this.stopped = false;
    // Initial boot sweep for orphaned direct backups & log quotas (async, non-blocking)
    this.bootTimer = setTimeout(() => {
      this.bootTimer = null;
      if (this.stopped) return;
      void this.sweepOnce();
    }, 3_000);
    this.bootTimer.unref?.();
    this.timer = setInterval(() => {
      if (this.stopped) return;
      void this.sweepOnce();
    }, intervalMs);
    this.timer.unref?.();
  }

  public stop(): void {
    this.stopped = true;
    if (this.bootTimer) {
      clearTimeout(this.bootTimer);
      this.bootTimer = null;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async sweepOnce(): Promise<{ cleanedIds: string[]; remainingIds: string[] }> {
    if (this.running || this.stopped) return { cleanedIds: [], remainingIds: [] };
    this.running = true;
    const cleanedIds: string[] = [];
    const remainingIds: string[] = [];

    try {
      let pending;
      try {
        pending = this.repos.subAgents.listByStatus(["pending_gc"]);
      } catch (err) {
        // P2-1: Gracefully bail out if SQLite was closed during daemon shutdown
        if (err instanceof Error && /closed database/i.test(err.message)) {
          return { cleanedIds, remainingIds };
        }
        throw err;
      }
      const isDevMode = process.env.ANNA_DEV_MODE === "1";
      for (const agent of pending) {
        const project = this.repos.projects.getById(agent.projectId);
        // DEV isolation guard: in ANNA_DEV_MODE=1, only reap DEV-created `wt/dev-*` branches
        // so a DEV instance can NEVER delete a production worktree.
        if (isDevMode && !agent.branch.startsWith("wt/dev-")) {
          this.repos.subAgents.update(agent.id, {
            status: agent.merged ? "ok" : "discarded",
          });
          cleanedIds.push(agent.id);
          continue;
        }
        // Absolute safety guardrail: NEVER unlink or rmSync non-worktree agents or project root!
        const isolationMode = agent.isolationMode ?? "worktree";
        if (
          isolationMode !== "worktree" ||
          !project ||
          !isSafeManagedWorktreePath(project.rootPath, agent.worktreePath)
        ) {
          this.repos.subAgents.update(agent.id, {
            status: agent.merged ? "ok" : "discarded",
          });
          cleanedIds.push(agent.id);
          continue;
        }
        unlinkNodeModulesJunctionIfPresent(agent.worktreePath);
        unlinkWorktreeManagedSkills(agent.worktreePath);

        let cleared = true;
        if (existsSync(agent.worktreePath)) {
          try {
            rmSync(agent.worktreePath, { recursive: true, force: true });
          } catch {
            cleared = false;
          }
        }

        if (cleared) {
          if (project && existsSync(project.rootPath)) {
            await execGit(project.rootPath, ["worktree", "prune"], { allowFailure: true });
            if (agent.discardedReason || agent.archivedAt != null) {
              await execGit(project.rootPath, ["branch", "-D", agent.branch], {
                allowFailure: true,
              });
            }
          }
          this.repos.subAgents.update(agent.id, {
            status: agent.merged ? "ok" : agent.discardedReason ? "discarded" : "archived",
          });
          cleanedIds.push(agent.id);
        } else {
          remainingIds.push(agent.id);
        }
      }

      const now = Date.now();
      if (this.annaHome && now - this.lastQuotaSweepAt >= 10 * 60_000) {
        this.lastQuotaSweepAt = now;
        const activeDirectIds = new Set(
          this.repos.subAgents
            .list()
            .filter(
              (a) =>
                (a.isolationMode ?? "worktree") === "direct" &&
                a.archivedAt == null &&
                !["ok", "archived", "discarded", "pending_gc"].includes(a.status),
            )
            .map((a) => a.id),
        );
        cleanupStaleDirectBackups(this.annaHome, activeDirectIds);
        const currentSchemaVersion = (() => {
          try {
            return this.repos.settings.get().schemaVersion;
          } catch {
            return SCHEMA_VERSION;
          }
        })();
        cleanupOldDbBackups(this.annaHome, { nowMs: now, currentSchemaVersion });
        if (this.logsDir) {
          enforceLogsQuota(this.logsDir, { nowMs: now });
        }
        // Enforce 7-day / 64 MiB rolling quota on ~/.anna/skills/.trash & .snapshots
        const skillsTrash = join(this.annaHome, "skills", ".trash");
        const skillsSnapshots = join(this.annaHome, "skills", ".snapshots");
        enforceLogsQuota(skillsTrash, { nowMs: now, maxBytes: 32 * 1024 * 1024 });
        enforceLogsQuota(skillsSnapshots, { nowMs: now, maxBytes: 32 * 1024 * 1024 });
      }
    } finally {
      this.running = false;
    }

    return { cleanedIds, remainingIds };
  }
}
