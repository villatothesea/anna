import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { join, resolve } from "node:path";
import type { Repositories } from "../db/repos/index.ts";
import { SCHEMA_VERSION } from "../db/schema.ts";
import {
  type AnnaSqlite,
  DEFAULT_INCREMENTAL_VACUUM_PAGES,
  type IdleVacuumMaintenanceOptions,
  type IdleVacuumMaintenanceResult,
  MAX_DB_BACKUPS,
  rotateDbBackups,
} from "../db/sqlite.ts";
import { safeJsonParse } from "../utils/id.ts";
import { execGit } from "./git.ts";
import { unlinkNodeModulesJunctionIfPresent } from "./env-isolator.ts";
import { unlinkWorktreeManagedSkills } from "../cli-supply/skill-sync-engine.ts";
import { isSafeManagedWorktreePath } from "./manager.ts";
import { cleanupStaleDirectBackups } from "./direct-backup.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const LOG_RETENTION_MS = 7 * DAY_MS;
const DB_BACKUP_RETENTION_MS = 7 * DAY_MS;
const LOG_QUOTA_BYTES = 100 * 1024 * 1024; // 100 MiB
const OLD_DB_BACKUP_RE = /\.bak-v(\d+)$/i;

/** Default retention threshold before archived/discarded Worker process messages move to cold gzip archive. */
export const DEFAULT_WORKER_MESSAGE_RETENTION_DAYS = 30;
/** Max rows exported & pruned per cold-archive sweep to bound memory & latency. */
export const DEFAULT_COLD_ARCHIVE_BATCH_LIMIT = 500;
const DEFAULT_COLD_ARCHIVE_INTERVAL_MS = 60 * 60_000;
const DEFAULT_VACUUM_INTERVAL_MS = 10 * 60_000;

export interface ColdArchivedMessageRecord {
  id: string;
  seqId: number;
  channel: "sub_agent";
  projectId: string | null;
  subAgentId: string;
  subAgentCode: string | null;
  subAgentStatus: string;
  meetingId: string | null;
  senderKind: string;
  senderName: string;
  subtag: string | null;
  tone: string | null;
  contentMd: string;
  reviewLoc: string | null;
  decisionId: string | null;
  attachments: unknown | null;
  meta: Record<string, unknown> | null;
  createdAt: number;
  archivedAt: number;
}

export interface ArchiveOldWorkerMessagesOptions {
  archiveDir: string;
  /** Retention window in days (default 30). Injectable for deterministic unit tests. */
  retentionDays?: number;
  /** Explicit retention window in milliseconds (overrides `retentionDays` when provided). */
  retentionMs?: number;
  /** Reference epoch ms (default `Date.now()`). */
  nowMs?: number;
  /** Max rows processed in one call (default 500). */
  batchLimit?: number;
}

export interface ColdArchiveResult {
  archivedCount: number;
  deletedCount: number;
  filesUpdated: string[];
  monthsProcessed: string[];
}

interface ArchivableWorkerMessageRow {
  id: string;
  seq_id: number;
  channel: string;
  project_id: string | null;
  sub_agent_id: string;
  meeting_id: string | null;
  sender_kind: string;
  sender_name: string;
  subtag: string | null;
  tone: string | null;
  content_md: string;
  review_loc: string | null;
  decision_id: string | null;
  attachments_json: string | null;
  meta_json: string | null;
  created_at: number;
  sub_agent_code: string | null;
  sub_agent_status: string;
}

function formatArchiveMonthUtc(epochMs: number, fallbackMs: number): string {
  const ts = Number.isFinite(epochMs) && epochMs > 0 ? epochMs : fallbackMs;
  const d = new Date(ts);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

/**
 * Atomically merges `records` into `<targetPath>` (`messages-YYYY-MM.jsonl.gz`) with `id`-level
 * deduplication, `fsyncSync`, size & gzip header verification, and atomic rename.
 * Throws before touching SQLite on any disk failure so hot rows are never lost.
 */
function appendMonthArchiveGzipAtomic(
  targetPath: string,
  records: ColdArchivedMessageRecord[],
): void {
  const existingLines: string[] = [];
  const existingIds = new Set<string>();
  if (existsSync(targetPath)) {
    const compressed = readFileSync(targetPath);
    if (compressed.byteLength > 0) {
      const raw = Buffer.from(Bun.gunzipSync(compressed)).toString("utf8");
      for (const line of raw.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        existingLines.push(trimmed);
        try {
          const parsed = JSON.parse(trimmed) as { id?: unknown };
          if (typeof parsed.id === "string" && parsed.id.length > 0) {
            existingIds.add(parsed.id);
          }
        } catch {
          // preserve legacy line verbatim
        }
      }
    }
  }

  const linesToWrite = [...existingLines];
  for (const rec of records) {
    if (existingIds.has(rec.id)) continue;
    existingIds.add(rec.id);
    linesToWrite.push(JSON.stringify(rec));
  }

  const payload = Buffer.from(`${linesToWrite.join("\n")}\n`, "utf8");
  const gzBytes = Bun.gzipSync(payload);
  if (gzBytes.byteLength < 2 || gzBytes[0] !== 0x1f || gzBytes[1] !== 0x8b) {
    throw new Error(`Invalid gzip archive output for ${targetPath}`);
  }

  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let fd: number | null = null;
  try {
    fd = openSync(tmpPath, "w");
    let offset = 0;
    while (offset < gzBytes.byteLength) {
      offset += writeSync(fd, gzBytes, offset, gzBytes.byteLength - offset);
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = null;

    const tmpStat = statSync(tmpPath);
    if (tmpStat.size !== gzBytes.byteLength || tmpStat.size === 0) {
      throw new Error(`Cold archive write size mismatch for ${tmpPath}`);
    }
    renameSync(tmpPath, targetPath);
  } catch (err) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore close error
      }
    }
    try {
      if (existsSync(tmpPath)) rmSync(tmpPath, { force: true });
    } catch {
      // ignore temp cleanup error
    }
    throw err;
  }

  const finalStat = statSync(targetPath);
  if (finalStat.size === 0) {
    throw new Error(`Cold archive verification failed (empty file): ${targetPath}`);
  }
}

/**
 * Moves old Worker process messages belonging to `sub_agents.status IN ('archived', 'discarded')`
 * whose archive/update timestamp is older than `retentionDays` (default 30 days) into monthly
 * gzip-compressed JSONL archives (`<archiveDir>/messages-YYYY-MM.jsonl.gz`), and only deletes
 * the archived rows from SQLite `messages` inside a transaction AFTER durable disk verification.
 *
 * Strictly NEVER touches `channel = 'anna'`, `channel = 'project'`, `channel = 'meeting'`,
 * active/unarchived Worker messages, or `task_cards.feedback_md`.
 */
export function archiveOldWorkerMessages(
  sqlite: AnnaSqlite,
  options: ArchiveOldWorkerMessagesOptions,
): ColdArchiveResult {
  const empty: ColdArchiveResult = {
    archivedCount: 0,
    deletedCount: 0,
    filesUpdated: [],
    monthsProcessed: [],
  };
  if (!options.archiveDir) return empty;

  const nowMs = options.nowMs ?? Date.now();
  const retentionMs = Math.max(
    0,
    options.retentionMs ??
      Math.max(0, options.retentionDays ?? DEFAULT_WORKER_MESSAGE_RETENTION_DAYS) * DAY_MS,
  );
  const cutoffMs = nowMs - retentionMs;
  const batchLimit = Math.max(
    1,
    Math.min(5_000, Math.floor(options.batchLimit ?? DEFAULT_COLD_ARCHIVE_BATCH_LIMIT)),
  );

  const rows = sqlite.db
    .query(
      `SELECT m.id, m.seq_id, m.channel, m.project_id, m.sub_agent_id, m.meeting_id,
              m.sender_kind, m.sender_name, m.subtag, m.tone, m.content_md,
              m.review_loc, m.decision_id, m.attachments_json, m.meta_json, m.created_at,
              sa.code AS sub_agent_code, sa.status AS sub_agent_status
       FROM messages m
       INNER JOIN sub_agents sa ON sa.id = m.sub_agent_id
       WHERE m.channel = 'sub_agent'
         AND m.sub_agent_id IS NOT NULL
         AND sa.status IN ('archived', 'discarded')
         AND COALESCE(sa.archived_at, sa.updated_at) <= ?
       ORDER BY m.created_at ASC, m.seq_id ASC
       LIMIT ?`,
    )
    .all(cutoffMs, batchLimit) as ArchivableWorkerMessageRow[];

  if (rows.length === 0) return empty;

  // Group records by UTC YYYY-MM based on message creation time
  const byMonth = new Map<string, ColdArchivedMessageRecord[]>();
  for (const row of rows) {
    // Double belt-and-suspenders guard: strictly only sub_agent process messages
    if (row.channel !== "sub_agent" || !row.sub_agent_id) continue;
    const monthKey = formatArchiveMonthUtc(row.created_at, nowMs);
    let bucket = byMonth.get(monthKey);
    if (!bucket) {
      bucket = [];
      byMonth.set(monthKey, bucket);
    }
    bucket.push({
      id: row.id,
      seqId: row.seq_id,
      channel: "sub_agent",
      projectId: row.project_id,
      subAgentId: row.sub_agent_id,
      subAgentCode: row.sub_agent_code,
      subAgentStatus: row.sub_agent_status,
      meetingId: row.meeting_id,
      senderKind: row.sender_kind,
      senderName: row.sender_name,
      subtag: row.subtag,
      tone: row.tone,
      contentMd: row.content_md,
      reviewLoc: row.review_loc,
      decisionId: row.decision_id,
      attachments: row.attachments_json ? safeJsonParse<unknown>(row.attachments_json, null) : null,
      meta: row.meta_json ? safeJsonParse<Record<string, unknown> | null>(row.meta_json, null) : null,
      createdAt: row.created_at,
      archivedAt: nowMs,
    });
  }

  if (byMonth.size === 0) return empty;

  mkdirSync(options.archiveDir, { recursive: true });

  const filesUpdated: string[] = [];
  const monthsProcessed: string[] = [];
  let archivedCount = 0;
  let deletedCount = 0;

  const deleteStmt = sqlite.db.query(
    `DELETE FROM messages
     WHERE channel = 'sub_agent'
       AND id IN (SELECT value FROM json_each(?))`,
  );

  for (const [monthKey, records] of byMonth) {
    if (records.length === 0) continue;
    const targetPath = join(options.archiveDir, `messages-${monthKey}.jsonl.gz`);
    // 1. Durably flush & verify compressed archive on disk FIRST
    appendMonthArchiveGzipAtomic(targetPath, records);
    // 2. Only after archive write + verification succeeds, prune archived rows atomically in SQLite
    const ids = records.map((r) => r.id);
    const changes = sqlite.transaction(() => {
      const res = deleteStmt.run(JSON.stringify(ids));
      return Number(res.changes ?? 0);
    });
    archivedCount += records.length;
    deletedCount += changes;
    filesUpdated.push(targetPath);
    monthsProcessed.push(monthKey);
  }

  return { archivedCount, deletedCount, filesUpdated, monthsProcessed };
}

/**
 * Reaps superseded SQLite migration backup files (`*.bak-v*`) older than 7 days once the live DB
 * has upgraded past that schema version, AND strictly caps all remaining `.db.bak*` / `.sqlite.bak*`
 * backups to at most `maxBackups` (default 2) newest files.
 */
export function cleanupOldDbBackups(
  targetDir: string,
  options?: {
    maxAgeMs?: number;
    nowMs?: number;
    currentSchemaVersion?: number;
    maxBackups?: number;
  },
): { removedCount: number; freedBytes: number } {
  if (!targetDir || !existsSync(targetDir)) {
    return { removedCount: 0, freedBytes: 0 };
  }
  const maxAgeMs = options?.maxAgeMs ?? DB_BACKUP_RETENTION_MS;
  const nowMs = options?.nowMs ?? Date.now();
  const currentVersion = options?.currentSchemaVersion ?? SCHEMA_VERSION;

  let entries;
  try {
    entries = readdirSync(targetDir, { withFileTypes: true });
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
    const abs = join(targetDir, entry.name);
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

  // Strictly enforce max-2 rolling cap on all remaining `.db.bak*` / `.sqlite.bak*` backups
  const rotated = rotateDbBackups(targetDir, {
    maxBackups: options?.maxBackups ?? MAX_DB_BACKUPS,
  });
  removedCount += rotated.removedCount;
  freedBytes += rotated.freedBytes;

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

export interface GcReaperOptions {
  annaHome?: string;
  dataDir?: string;
  logsDir?: string;
  archiveDir?: string;
  sqlite?: AnnaSqlite;
  /** Returns true when no ANNA or Worker turn is running (safe window for cold archive & vacuum). */
  isIdle?: () => boolean;
  /** Retention days before archived/discarded Worker messages are moved to cold gzip archive (default 30). */
  workerMessageRetentionDays?: number;
  /** Interval between automatic cold-archive sweeps (default 60 min). */
  coldArchiveIntervalMs?: number;
  /** Interval between idle `incremental_vacuum(200)` maintenance sweeps (default 10 min). */
  vacuumIntervalMs?: number;
  /** Max pages reclaimed per idle `PRAGMA incremental_vacuum(N)` step (default 200). */
  incrementalVacuumPages?: number;
}

/**
 * Background reaper that periodically retries cleanup of Windows NTFS-locked worktrees
 * marked as `status = 'pending_gc'`, enforces DB backup / log quotas, cold-archives
 * old archived Worker messages, and runs idle incremental page reclamation.
 */
export class GcReaper {
  private readonly repos: Repositories;
  private readonly annaHome?: string;
  private readonly dataDir?: string;
  private readonly logsDir?: string;
  private readonly archiveDir?: string;
  private readonly sqlite?: AnnaSqlite;
  private readonly isIdleFn: () => boolean;
  private readonly workerMessageRetentionDays: number;
  private readonly coldArchiveIntervalMs: number;
  private readonly vacuumIntervalMs: number;
  private readonly incrementalVacuumPages: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private bootTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private running = false;
  private lastQuotaSweepAt = 0;
  private lastColdArchiveSweepAt = 0;
  private lastVacuumSweepAt = 0;

  constructor(repos: Repositories, opts?: GcReaperOptions) {
    this.repos = repos;
    this.annaHome = opts?.annaHome;
    this.dataDir = opts?.dataDir ?? (opts?.annaHome ? join(opts.annaHome, "data") : undefined);
    this.logsDir = opts?.logsDir ?? (opts?.annaHome ? join(opts.annaHome, "logs") : undefined);
    this.archiveDir =
      opts?.archiveDir ?? (opts?.annaHome ? join(opts.annaHome, "archive") : undefined);
    this.sqlite = opts?.sqlite;
    this.isIdleFn = opts?.isIdle ?? (() => true);
    this.workerMessageRetentionDays =
      opts?.workerMessageRetentionDays ?? DEFAULT_WORKER_MESSAGE_RETENTION_DAYS;
    this.coldArchiveIntervalMs = opts?.coldArchiveIntervalMs ?? DEFAULT_COLD_ARCHIVE_INTERVAL_MS;
    this.vacuumIntervalMs = opts?.vacuumIntervalMs ?? DEFAULT_VACUUM_INTERVAL_MS;
    this.incrementalVacuumPages = opts?.incrementalVacuumPages ?? DEFAULT_INCREMENTAL_VACUUM_PAGES;
  }

  /**
   * Executes idle-window SQLite page reclamation (`PRAGMA incremental_vacuum(200)` or legacy
   * `auto_vacuum = NONE` → `INCREMENTAL` + `VACUUM` when `freelist_count / page_count > 0.30`).
   * Strictly no-ops whenever `isIdle()` is false.
   */
  public runIdleVacuumMaintenance(
    overrides?: IdleVacuumMaintenanceOptions,
  ): IdleVacuumMaintenanceResult {
    if (!this.sqlite) {
      return {
        action: "noop",
        autoVacuum: 0,
        pageCount: 0,
        beforeFreelist: 0,
        afterFreelist: 0,
        reclaimedPages: 0,
        freelistRatio: 0,
      };
    }
    return this.sqlite.runIdleVacuumMaintenance({
      isIdle: overrides?.isIdle ?? this.isIdleFn(),
      incrementalPages: overrides?.incrementalPages ?? this.incrementalVacuumPages,
      minFreelistRatio: overrides?.minFreelistRatio,
      forceLegacyMigration: overrides?.forceLegacyMigration,
    });
  }

  /**
   * Explicitly executes one cold-archive pass for archived/discarded Worker messages older than
   * `retentionDays` (default 30d). Safe to invoke directly in tests or maintenance routines.
   */
  public archiveOldWorkerMessages(
    overrides?: Partial<ArchiveOldWorkerMessagesOptions>,
  ): ColdArchiveResult {
    const archiveDir = overrides?.archiveDir ?? this.archiveDir;
    if (!this.sqlite || !archiveDir) {
      return { archivedCount: 0, deletedCount: 0, filesUpdated: [], monthsProcessed: [] };
    }
    return archiveOldWorkerMessages(this.sqlite, {
      archiveDir,
      retentionDays: overrides?.retentionDays ?? this.workerMessageRetentionDays,
      retentionMs: overrides?.retentionMs,
      nowMs: overrides?.nowMs,
      batchLimit: overrides?.batchLimit,
    });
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
        const backupDirs = new Set<string>([resolve(this.annaHome)]);
        if (this.dataDir) backupDirs.add(resolve(this.dataDir));
        for (const dir of backupDirs) {
          cleanupOldDbBackups(dir, { nowMs: now, currentSchemaVersion });
        }
        if (this.logsDir) {
          enforceLogsQuota(this.logsDir, { nowMs: now });
        }
        // Enforce 7-day / 64 MiB rolling quota on ~/.anna/skills/.trash & .snapshots
        const skillsTrash = join(this.annaHome, "skills", ".trash");
        const skillsSnapshots = join(this.annaHome, "skills", ".snapshots");
        enforceLogsQuota(skillsTrash, { nowMs: now, maxBytes: 32 * 1024 * 1024 });
        enforceLogsQuota(skillsSnapshots, { nowMs: now, maxBytes: 32 * 1024 * 1024 });
      }

      // Periodic cold-archive of >30d archived/discarded Worker process messages (idle window only)
      let archivedDeleted = 0;
      if (
        this.sqlite &&
        this.archiveDir &&
        now - this.lastColdArchiveSweepAt >= this.coldArchiveIntervalMs &&
        this.isIdleFn()
      ) {
        this.lastColdArchiveSweepAt = now;
        try {
          const res = this.archiveOldWorkerMessages({ nowMs: now });
          archivedDeleted = res.deletedCount;
        } catch (err) {
          if (err instanceof Error && /closed database/i.test(err.message)) {
            return { cleanedIds, remainingIds };
          }
          console.warn("[annad] GcReaper cold archive sweep failed:", err);
        }
      }

      // Idle-window incremental page reclamation (`PRAGMA incremental_vacuum(200)`) and
      // legacy `auto_vacuum = NONE` (>30% freelist) safe migration when 0 turns are running
      if (
        this.sqlite &&
        (archivedDeleted > 0 || now - this.lastVacuumSweepAt >= this.vacuumIntervalMs) &&
        this.isIdleFn()
      ) {
        this.lastVacuumSweepAt = now;
        try {
          this.runIdleVacuumMaintenance({ isIdle: true });
        } catch (err) {
          if (err instanceof Error && /closed database/i.test(err.message)) {
            return { cleanedIds, remainingIds };
          }
          console.warn("[annad] GcReaper idle vacuum sweep failed:", err);
        }
      }
    } finally {
      this.running = false;
    }

    return { cleanedIds, remainingIds };
  }
}
