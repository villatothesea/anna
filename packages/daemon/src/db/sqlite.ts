import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync, renameSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import { runMigrationsAndSeed, SCHEMA_VERSION } from "./schema.ts";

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
    if (existedBeforeOpen) {
      this.v9BackupPath = this.createPreV10BackupIfNeeded();
    }
    runMigrationsAndSeed(this.db);
    this.compactFreePagesIfBloated();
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
        console.warn(`[annad] Failed to create pre-v10 SQLite backup (${backupPath}):`, fallbackErr);
        return null;
      }
    }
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
  public incrementalVacuum(maxPages = 256): void {
    if (this.dbPath === ":memory:") return;
    try {
      const modeRow = this.db.query("PRAGMA auto_vacuum").get() as { auto_vacuum?: number } | null;
      if (Number(modeRow?.auto_vacuum ?? 0) !== 2) return;
      const pages = Math.max(1, Math.min(4096, Math.floor(maxPages)));
      this.db.exec(`PRAGMA incremental_vacuum(${pages});`);
    } catch {
      // best-effort incremental compaction
    }
  }

  /**
   * Startup-only freelist guard: if an on-disk DB accumulated dead freelist pages
   * (`freelist >= 8 MiB || ratio >= 0.15`) under `auto_vacuum = NONE`, switches to `INCREMENTAL`
   * and runs a one-time `VACUUM` before concurrent RPC traffic starts; if already `INCREMENTAL`,
   * performs a quick bounded step.
   */
  public compactFreePagesIfBloated(
    minFreelistRatio = 0.15,
    minFreelistBytes = 8 * 1024 * 1024,
  ): { compacted: boolean; freelistPages: number; pageCount: number } {
    if (this.dbPath === ":memory:") {
      return { compacted: false, freelistPages: 0, pageCount: 0 };
    }
    try {
      const pageCountRow = this.db.query("PRAGMA page_count").get() as { page_count?: number } | null;
      const pageSizeRow = this.db.query("PRAGMA page_size").get() as { page_size?: number } | null;
      const freelistRow = this.db.query("PRAGMA freelist_count").get() as { freelist_count?: number } | null;
      const autoVacuumRow = this.db.query("PRAGMA auto_vacuum").get() as { auto_vacuum?: number } | null;
      const pageCount = Number(pageCountRow?.page_count ?? 0);
      const pageSize = Number(pageSizeRow?.page_size ?? 4096) || 4096;
      const freelistPages = Number(freelistRow?.freelist_count ?? 0);
      const autoVacuum = Number(autoVacuumRow?.auto_vacuum ?? 0);
      if (pageCount <= 0 || freelistPages <= 0) {
        return { compacted: false, freelistPages, pageCount };
      }
      if (autoVacuum === 2) {
        if (freelistPages >= 512) {
          this.db.exec("PRAGMA incremental_vacuum(256);");
          return { compacted: true, freelistPages, pageCount };
        }
        return { compacted: false, freelistPages, pageCount };
      }
      const freelistBytes = freelistPages * pageSize;
      const ratio = freelistPages / pageCount;
      if (autoVacuum === 0 && (freelistBytes >= minFreelistBytes || ratio >= minFreelistRatio)) {
        this.db.exec("PRAGMA auto_vacuum = INCREMENTAL; VACUUM;");
        this.shrinkMemory();
        return { compacted: true, freelistPages, pageCount };
      }
      return { compacted: false, freelistPages, pageCount };
    } catch {
      return { compacted: false, freelistPages: 0, pageCount: 0 };
    }
  }

  public close(): void {
    try {
      this.db.close(false);
    } catch {
      // ignore close errors during shutdown
    }
  }
}
