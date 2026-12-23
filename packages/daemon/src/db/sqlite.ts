import { Database } from "bun:sqlite";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { runMigrationsAndSeed, SCHEMA_USER_VERSION, SCHEMA_VERSION } from "./schema.ts";

/** Maximum number of `.db.bak` / `.sqlite.bak` backup files retained per directory. */
export const MAX_DB_BACKUPS = 2;
/** Default page budget per lightweight idle `PRAGMA incremental_vacuum(N)` step. */
export const DEFAULT_INCREMENTAL_VACUUM_PAGES = 200;
/** Freelist ratio (`freelist_count / page_count > 0.30`) required to migrate a legacy `auto_vacuum = NONE` DB. */
export const DEFAULT_LEGACY_VACUUM_FREELIST_RATIO = 0.30;
const DB_BACKUP_TMP_RE = /\.tmp-\d+-\d+(?:-[a-z0-9]+)?$/i;

export interface IncrementalVacuumResult {
  autoVacuum: number;
  beforeFreelist: number;
  afterFreelist: number;
  reclaimedPages: number;
}

export interface IdleVacuumMaintenanceOptions {
  /** Whether no active ANNA/Worker turn is running (required for VACUUM / incremental_vacuum). */
  isIdle?: boolean;
  /** Freelist ratio threshold (`freelist_count / page_count > minFreelistRatio`) for legacy DB migration (default 0.30). */
  minFreelistRatio?: number;
  /** Explicit maintenance trigger that migrates a legacy `auto_vacuum = 0` DB even below the 0.30 ratio (still respects `isIdle`). */
  forceLegacyMigration?: boolean;
  /** Max pages reclaimed per incremental step (default 200). */
  incrementalPages?: number;
}

export interface IdleVacuumMaintenanceResult {
  action: "skipped_memory" | "skipped_busy" | "migrated_to_incremental" | "incremental_vacuum" | "noop";
  autoVacuum: number;
  pageCount: number;
  beforeFreelist: number;
  afterFreelist: number;
  reclaimedPages: number;
  freelistRatio: number;
}

/** Returns `true` when `fileName` is an on-disk SQLite backup file (`*.db.bak*` / `*.sqlite.bak*`). */
export function isDbBackupFilename(fileName: string): boolean {
  if (DB_BACKUP_TMP_RE.test(fileName)) return false;
  return (
    /\.(?:sqlite|db)\.bak(?:[-._].+)?$/i.test(fileName) ||
    /\.(?:sqlite|db)\.[^/\\]+\.bak$/i.test(fileName)
  );
}

export interface RotateDbBackupsResult {
  removedCount: number;
  freedBytes: number;
  keptFiles: string[];
  removedFiles: string[];
}

/**
 * Enforces a hard retention cap on SQLite backup files (`*.db.bak*` / `*.sqlite.bak*`) in `dir`,
 * keeping at most the newest `maxBackups` (default 2) files by mtime (tie-broken by name)
 * and deleting any older surplus backups immediately.
 */
export function rotateDbBackups(
  dir: string,
  options?: { maxBackups?: number },
): RotateDbBackupsResult {
  const empty: RotateDbBackupsResult = {
    removedCount: 0,
    freedBytes: 0,
    keptFiles: [],
    removedFiles: [],
  };
  if (!dir || !existsSync(dir)) return empty;
  const maxBackups = Math.max(0, Math.floor(options?.maxBackups ?? MAX_DB_BACKUPS));

  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return empty;
  }

  const backups: Array<{ name: string; path: string; mtimeMs: number; size: number }> = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!isDbBackupFilename(entry.name)) continue;
    const abs = join(dir, entry.name);
    try {
      const st = statSync(abs);
      backups.push({ name: entry.name, path: abs, mtimeMs: st.mtimeMs, size: st.size });
    } catch {
      // ignore transient/locked file
    }
  }

  // Sort newest first (highest mtimeMs first; lexicographical descending tie-breaker)
  backups.sort((a, b) => {
    if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
    return b.name.localeCompare(a.name);
  });

  const keptFiles: string[] = [];
  const removedFiles: string[] = [];
  let removedCount = 0;
  let freedBytes = 0;

  for (let i = 0; i < backups.length; i++) {
    const item = backups[i]!;
    if (i < maxBackups) {
      keptFiles.push(item.path);
      continue;
    }
    try {
      rmSync(item.path, { force: true });
      removedCount += 1;
      freedBytes += item.size;
      removedFiles.push(item.path);
    } catch {
      // ignore transient/locked file; preserve in kept list
      keptFiles.push(item.path);
    }
  }

  return { removedCount, freedBytes, keptFiles, removedFiles };
}

export interface ReconciledTurnInfo {
  turnId: string;
  scopeKind: string;
  scopeId: string;
  projectId: string | null;
  startedAt: number;
}

export interface CrashReconcileSnapshot {
  annaWasRunning: boolean;
  runningProjectIds: string[];
  runningSubAgentIds: string[];
  reconciledTurns: ReconciledTurnInfo[];
}

export class AnnaSqlite {
  public readonly db: Database;
  public readonly dbPath: string;
  /** Path to the pre-v10 automatic backup snapshot (`<dbPath>.bak-v9`) if created on this boot or already present. */
  public readonly v9BackupPath: string | null = null;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    const existedBeforeOpen = dbPath !== ":memory:" && existsSync(dbPath);
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath, { create: true, strict: true });
    this.applyPragmas(!existedBeforeOpen && dbPath !== ":memory:");
    const isCurrentSchemaOnDisk = existedBeforeOpen && this.isSchemaCurrentOnDisk();
    if (existedBeforeOpen && !isCurrentSchemaOnDisk) {
      this.v9BackupPath = this.createPreV10BackupIfNeeded();
      rotateDbBackups(dirname(dbPath), { maxBackups: MAX_DB_BACKUPS });
    } else if (existedBeforeOpen) {
      const existingBackup = `${dbPath}.bak-v9`;
      this.v9BackupPath = existsSync(existingBackup) ? existingBackup : null;
    }
    runMigrationsAndSeed(this.db);
    if (!isCurrentSchemaOnDisk) {
      this.compactFreePagesIfBloated();
    }
  }

  private isSchemaCurrentOnDisk(): boolean {
    try {
      const uv = this.db.query("PRAGMA user_version").get() as { user_version?: number } | null;
      if (Number(uv?.user_version ?? 0) !== SCHEMA_USER_VERSION) return false;
      const row = this.db
        .query("SELECT schema_version FROM system_state WHERE id = 'singleton'")
        .get() as { schema_version: number } | null;
      return row !== null && Number(row.schema_version) >= SCHEMA_VERSION;
    } catch {
      return false;
    }
  }

  /**
   * Atomically creates a backup snapshot of the live on-disk database (including WAL pages)
   * at `<dbPath>.bak-<tag>` (or `<dbPath>.bak` when `tag` is empty) and immediately enforces
   * the `MAX_DB_BACKUPS` (2) rolling retention cap.
   */
  public createBackupSnapshot(
    tag?: string,
    options?: { maxBackups?: number },
  ): string | null {
    if (this.dbPath === ":memory:") return null;
    const suffix = tag && tag.trim().length > 0 ? `.bak-${tag.trim()}` : ".bak";
    const backupPath = `${this.dbPath}${suffix}`;
    const written = this.writeAtomicBackupFile(backupPath);
    if (written) {
      rotateDbBackups(dirname(this.dbPath), {
        maxBackups: options?.maxBackups ?? MAX_DB_BACKUPS,
      });
    }
    return written;
  }

  private writeAtomicBackupFile(backupPath: string): string | null {
    const tmpPath = `${backupPath}.tmp-${process.pid}-${Date.now()}`;
    try {
      if (existsSync(tmpPath)) {
        unlinkSync(tmpPath);
      }
      const escaped = tmpPath.replace(/'/g, "''");
      this.db.exec(`VACUUM INTO '${escaped}'`);
      renameSync(tmpPath, backupPath);
      return backupPath;
    } catch {
      try {
        if (existsSync(tmpPath)) unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
      try {
        this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
        copyFileSync(this.dbPath, tmpPath);
        renameSync(tmpPath, backupPath);
        return backupPath;
      } catch (fallbackErr) {
        try {
          if (existsSync(tmpPath)) unlinkSync(tmpPath);
        } catch {
          // ignore cleanup error
        }
        console.warn(`[annad] Failed to create SQLite backup (${backupPath}):`, fallbackErr);
        return null;
      }
    }
  }

  /**
   * Before upgrading a pre-v10 SQLite file to v10, atomically snapshots the live database
   * (including any uncheckpointed WAL pages) to `<dbPath>.bak-v9` (e.g. `anna.sqlite.bak-v9`).
   * Idempotent: never overwrites an existing `.bak-v9` snapshot.
   */
  private createPreV10BackupIfNeeded(): string | null {
    if (this.dbPath === ":memory:") return null;
    const hasState = this.db
      .query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'system_state' LIMIT 1")
      .get();
    if (!hasState) return null;
    const row = this.db
      .query("SELECT schema_version FROM system_state WHERE id = 'singleton'")
      .get() as { schema_version: number } | null;
    if (!row || Number(row.schema_version) >= SCHEMA_VERSION) {
      const existingBackup = `${this.dbPath}.bak-v9`;
      return existsSync(existingBackup) ? existingBackup : null;
    }

    const backupPath = `${this.dbPath}.bak-v9`;
    if (existsSync(backupPath)) {
      return backupPath;
    }

    const written = this.writeAtomicBackupFile(backupPath);
    if (written) {
      rotateDbBackups(dirname(this.dbPath), { maxBackups: MAX_DB_BACKUPS });
    }
    return written;
  }

  private applyPragmas(isFreshDiskDb = false): void {
    // New on-disk databases default to `auto_vacuum = INCREMENTAL` before any table is created.
    if (isFreshDiskDb) {
      this.db.exec("PRAGMA auto_vacuum = INCREMENTAL;");
    }
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      PRAGMA wal_autocheckpoint = 1000;
      PRAGMA temp_store = FILE;
      PRAGMA cache_size = -512;
      PRAGMA mmap_size = 0;
    `);
  }

  /**
   * Single-writer synchronous atomic transaction wrapper.
   */
  public transaction<T>(fn: () => T): T {
    const tx = this.db.transaction(fn);
    return tx();
  }

  /**
   * On daemon startup after an abrupt crash/restart, reconcile orphaned 'running' statuses
   * while preserving all 'pending' decision_cards for seamless resume.
   * Returns a pre-reconcile snapshot of what was running so StartupRecoveryCoordinator can
   * recover interrupted turns (including legacy databases without recovery_tasks rows).
   */
  public reconcileCrashOrphans(): CrashReconcileSnapshot {
    const now = Date.now();

    return this.transaction(() => {
      const annaRow = this.db
        .query("SELECT anna_status FROM system_state WHERE id = 'singleton'")
        .get() as { anna_status: string } | null;
      const annaWasRunning = annaRow?.anna_status === "running";

      const runningProjectRows = this.db
        .query("SELECT id FROM projects WHERE orchestrator_status = 'running' AND status <> 'archived'")
        .all() as Array<{ id: string }>;
      const runningProjectIds = runningProjectRows.map((r) => r.id);

      const runningSubAgentRows = this.db
        .query(
          `SELECT id FROM sub_agents
           WHERE status = 'running' AND merged = 0`,
        )
        .all() as Array<{ id: string }>;
      const runningSubAgentIds = runningSubAgentRows.map((r) => r.id);

      const runningTurnRows = this.db
        .query(
          `SELECT turn_id, scope_kind, scope_id, project_id, started_at
           FROM agent_turns
           WHERE status = 'running'
           ORDER BY started_at ASC`,
        )
        .all() as Array<{
        turn_id: string;
        scope_kind: string;
        scope_id: string;
        project_id: string | null;
        started_at: number;
      }>;
      const reconciledTurns: ReconciledTurnInfo[] = runningTurnRows.map((r) => ({
        turnId: r.turn_id,
        scopeKind: r.scope_kind,
        scopeId: r.scope_id,
        projectId: r.project_id,
        startedAt: r.started_at,
      }));

      this.db
        .query("UPDATE system_state SET anna_status = 'idle', updated_at = ? WHERE id = 'singleton' AND anna_status = 'running'")
        .run(now);
      this.db
        .query("UPDATE projects SET orchestrator_status = 'idle', updated_at = ? WHERE orchestrator_status = 'running'")
        .run(now);
      this.db
        .query("UPDATE sub_agents SET pid = NULL, status = 'queued', updated_at = ? WHERE status = 'provisioning'")
        .run(now);
      this.db
        .query("UPDATE sub_agents SET pid = NULL, updated_at = ? WHERE pid IS NOT NULL")
        .run(now);
      // Turns left "running" by a crashed / killed daemon can never finish → aborted.
      this.db
        .query(
          `UPDATE agent_turns SET status = 'aborted', ended_at = COALESCE(ended_at, ?),
             duration_ms = COALESCE(duration_ms, MAX(0, ? - started_at))
           WHERE status = 'running'`,
        )
        .run(now, now);

      return {
        annaWasRunning,
        runningProjectIds,
        runningSubAgentIds,
        reconciledTurns,
      };
    });
  }

  public checkpointTruncate(): void {
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    } catch {
      // ignore on in-memory or busy DB
    }
  }

  /** Releases cached SQLite page / lookaside memory back to the allocator (best-effort, non-fatal). */
  public shrinkMemory(): void {
    try {
      this.db.exec("PRAGMA shrink_memory;");
    } catch {
      // ignore on closed / busy DB
    }
  }

  /** Reclaims up to `maxPages` free pages when `auto_vacuum = INCREMENTAL` (non-blocking, best-effort). */
  public incrementalVacuum(maxPages = DEFAULT_INCREMENTAL_VACUUM_PAGES): IncrementalVacuumResult {
    const empty: IncrementalVacuumResult = {
      autoVacuum: 0,
      beforeFreelist: 0,
      afterFreelist: 0,
      reclaimedPages: 0,
    };
    if (this.dbPath === ":memory:") return empty;
    try {
      const modeRow = this.db.query("PRAGMA auto_vacuum").get() as { auto_vacuum?: number } | null;
      const autoVacuum = Number(modeRow?.auto_vacuum ?? 0);
      const beforeRow = this.db.query("PRAGMA freelist_count").get() as { freelist_count?: number } | null;
      const beforeFreelist = Number(beforeRow?.freelist_count ?? 0);
      if (autoVacuum !== 2 || beforeFreelist <= 0) {
        return {
          autoVacuum,
          beforeFreelist,
          afterFreelist: beforeFreelist,
          reclaimedPages: 0,
        };
      }
      const pages = Math.max(1, Math.min(4096, Math.floor(maxPages)));
      this.db.exec(`PRAGMA incremental_vacuum(${pages});`);
      const afterRow = this.db.query("PRAGMA freelist_count").get() as { freelist_count?: number } | null;
      const afterFreelist = Number(afterRow?.freelist_count ?? 0);
      return {
        autoVacuum: 2,
        beforeFreelist,
        afterFreelist,
        reclaimedPages: Math.max(0, beforeFreelist - afterFreelist),
      };
    } catch {
      return empty;
    }
  }

  /**
   * Idle-window SQLite page reclamation & legacy `auto_vacuum = NONE` migration:
   * - Never executes while `isIdle === false` (active turn running).
   * - Legacy DB (`auto_vacuum = 0`): switches to `INCREMENTAL` and runs one-time `VACUUM`
   *   only when `freelist_count / page_count > 0.30` (or explicit `forceLegacyMigration`).
   * - `INCREMENTAL` DB (`auto_vacuum = 2`): runs lightweight `PRAGMA incremental_vacuum(200)`
   *   to smoothly return free pages without long lock stalls.
   */
  public runIdleVacuumMaintenance(
    options?: IdleVacuumMaintenanceOptions,
  ): IdleVacuumMaintenanceResult {
    if (this.dbPath === ":memory:") {
      return {
        action: "skipped_memory",
        autoVacuum: 0,
        pageCount: 0,
        beforeFreelist: 0,
        afterFreelist: 0,
        reclaimedPages: 0,
        freelistRatio: 0,
      };
    }
    if (options?.isIdle === false) {
      return {
        action: "skipped_busy",
        autoVacuum: -1,
        pageCount: 0,
        beforeFreelist: 0,
        afterFreelist: 0,
        reclaimedPages: 0,
        freelistRatio: 0,
      };
    }
    try {
      const pageCountRow = this.db.query("PRAGMA page_count").get() as { page_count?: number } | null;
      const freelistRow = this.db.query("PRAGMA freelist_count").get() as { freelist_count?: number } | null;
      const autoVacuumRow = this.db.query("PRAGMA auto_vacuum").get() as { auto_vacuum?: number } | null;
      const pageCount = Number(pageCountRow?.page_count ?? 0);
      const beforeFreelist = Number(freelistRow?.freelist_count ?? 0);
      const autoVacuum = Number(autoVacuumRow?.auto_vacuum ?? 0);
      const freelistRatio = pageCount > 0 ? beforeFreelist / pageCount : 0;
      const minFreelistRatio = options?.minFreelistRatio ?? DEFAULT_LEGACY_VACUUM_FREELIST_RATIO;

      if (autoVacuum === 0) {
        const shouldMigrate =
          options?.forceLegacyMigration === true ||
          (beforeFreelist > 0 && freelistRatio > minFreelistRatio);
        if (shouldMigrate) {
          this.db.exec("PRAGMA auto_vacuum = INCREMENTAL; VACUUM;");
          this.shrinkMemory();
          const afterFreeRow = this.db.query("PRAGMA freelist_count").get() as {
            freelist_count?: number;
          } | null;
          const afterAvRow = this.db.query("PRAGMA auto_vacuum").get() as {
            auto_vacuum?: number;
          } | null;
          const afterFreelist = Number(afterFreeRow?.freelist_count ?? 0);
          return {
            action: "migrated_to_incremental",
            autoVacuum: Number(afterAvRow?.auto_vacuum ?? 2),
            pageCount,
            beforeFreelist,
            afterFreelist,
            reclaimedPages: Math.max(0, beforeFreelist - afterFreelist),
            freelistRatio,
          };
        }
        return {
          action: "noop",
          autoVacuum,
          pageCount,
          beforeFreelist,
          afterFreelist: beforeFreelist,
          reclaimedPages: 0,
          freelistRatio,
        };
      }

      if (autoVacuum === 2 && beforeFreelist > 0) {
        const inc = this.incrementalVacuum(
          options?.incrementalPages ?? DEFAULT_INCREMENTAL_VACUUM_PAGES,
        );
        return {
          action: inc.reclaimedPages > 0 ? "incremental_vacuum" : "noop",
          autoVacuum: inc.autoVacuum,
          pageCount,
          beforeFreelist: inc.beforeFreelist,
          afterFreelist: inc.afterFreelist,
          reclaimedPages: inc.reclaimedPages,
          freelistRatio,
        };
      }

      return {
        action: "noop",
        autoVacuum,
        pageCount,
        beforeFreelist,
        afterFreelist: beforeFreelist,
        reclaimedPages: 0,
        freelistRatio,
      };
    } catch {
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
  }

  /**
   * Startup-only freelist guard (guaranteed idle before concurrent RPC traffic starts):
   * migrates legacy `auto_vacuum = NONE` DBs when `freelist_count / page_count > 0.30`
   * (or explicit `forceLegacyMigration`), or runs a bounded `incremental_vacuum(200)` step
   * when already `INCREMENTAL` with significant free pages.
   */
  public compactFreePagesIfBloated(
    minFreelistRatio = DEFAULT_LEGACY_VACUUM_FREELIST_RATIO,
    forceLegacyMigration = false,
  ): { compacted: boolean; freelistPages: number; pageCount: number } {
    const res = this.runIdleVacuumMaintenance({
      isIdle: true,
      minFreelistRatio,
      forceLegacyMigration,
      incrementalPages: DEFAULT_INCREMENTAL_VACUUM_PAGES,
    });
    return {
      compacted: res.action === "migrated_to_incremental" || res.action === "incremental_vacuum",
      freelistPages: res.beforeFreelist,
      pageCount: res.pageCount,
    };
  }

  public close(): void {
    try {
      this.db.close(false);
    } catch {
      // ignore close errors during shutdown
    }
  }
}
