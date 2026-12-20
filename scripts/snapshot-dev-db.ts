/**
 * Zero-Lock Read-Only Production DB Snapshot + 7-Step Atomic Sanitizer for ANNA DEV.
 *
 * Uses `new Database(prodDbPath, { readonly: true })` + `VACUUM INTO ?` so:
 * - Zero write locks are ever taken on the production database;
 * - Zero bytes are written into the production `~/.anna` directory;
 * - Latest committed WAL frames in `anna.sqlite-wal` are cleanly merged into a consistent snapshot;
 * - All active sessions, recovery ledgers, pending queues, PIDs, pending_gc states, schedules, and
 *   hooks are sanitized in a single atomic transaction on the DEV staging file before renaming.
 */
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export interface SnapshotDevDbOptions {
  prodDbPath: string;
  devDbPath: string;
}

export interface SnapshotDevDbResult {
  copied: boolean;
  reason?: string;
  prodDbPath: string;
  devDbPath: string;
}

function tableExists(db: Database, name: string): boolean {
  const row = db
    .query("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) as { ok?: number } | null;
  return row?.ok === 1;
}

/**
 * Takes a read-only WAL-consistent snapshot of `prodDbPath` into `devDbPath` and runs
 * the 7-step DEV isolation sanitization transaction on the staging file.
 */
export function snapshotAndSanitizeDevDb(opts: SnapshotDevDbOptions): SnapshotDevDbResult {
  const prodDbPath = resolve(opts.prodDbPath);
  const devDbPath = resolve(opts.devDbPath);

  if (!existsSync(prodDbPath)) {
    return { copied: false, reason: "prod_db_missing", prodDbPath, devDbPath };
  }
  if (prodDbPath.toLowerCase() === devDbPath.toLowerCase()) {
    throw new Error(`Refusing to snapshot production DB onto itself: ${prodDbPath}`);
  }

  const devDir = dirname(devDbPath);
  mkdirSync(devDir, { recursive: true });
  const stagingPath = join(devDir, `anna-dev-staging-${Date.now()}-${process.pid}.sqlite`);

  if (existsSync(stagingPath)) {
    rmSync(stagingPath, { force: true });
  }

  // Step 1: Zero-lock read-only VACUUM INTO snapshot from production DB (merges WAL cleanly)
  const prodDb = new Database(prodDbPath, { readonly: true });
  try {
    prodDb.query("VACUUM INTO ?").run(stagingPath);
  } finally {
    prodDb.close();
  }

  // Step 2: 7-step atomic sanitization strictly on the DEV staging file (never touches prod!)
  const devDb = new Database(stagingPath);
  try {
    devDb.exec("PRAGMA journal_mode = WAL;");
    devDb.exec("BEGIN IMMEDIATE;");
    try {
      // 1. Reset global ANNA active status & external CLI session handle
      if (tableExists(devDb, "system_state")) {
        devDb.exec(
          "UPDATE system_state SET anna_status = 'idle', anna_external_sid = NULL, breaker_active = 0;",
        );
      }
      // 2. Reset project orchestrator status, SID & shift port offsets by +50
      if (tableExists(devDb, "projects")) {
        devDb.exec(
          `UPDATE projects
             SET orchestrator_status = 'idle',
                 orchestrator_external_sid = NULL,
                 next_port_index = next_port_index + 50;`,
        );
      }
      // 3. Clear crash recovery ledger & queued chat messages so StartupRecovery never steals prod tasks
      if (tableExists(devDb, "recovery_tasks")) {
        devDb.exec("DELETE FROM recovery_tasks;");
      }
      if (tableExists(devDb, "chat_queue")) {
        devDb.exec("DELETE FROM chat_queue;");
      }
      // 4. Freeze historical running/pending_gc sub-agents & clear live PIDs/SIDs (prevents GcReaper from touching prod .worktrees)
      if (tableExists(devDb, "sub_agents")) {
        devDb.exec(
          `UPDATE sub_agents
             SET pid = NULL,
                 external_sid = NULL,
                 takeover_active = 0,
                 status = CASE
                   WHEN status IN ('running', 'provisioning', 'queued', 'stalled') THEN 'waiting'
                   WHEN status = 'pending_gc' AND merged = 1 THEN 'ok'
                   WHEN status = 'pending_gc' AND merged = 0 THEN 'discarded'
                   ELSE status
                 END;`,
        );
      }
      // 5. Close any in-flight audit turns from snapshot moment
      if (tableExists(devDb, "agent_turns")) {
        devDb.exec(
          `UPDATE agent_turns
             SET status = 'aborted',
                 ended_at = COALESCE(ended_at, CAST(strftime('%s','now') AS INTEGER) * 1000)
           WHERE status = 'running';`,
        );
      }
      // 6. Pause all inherited schedules so DEV never double-fires cron/heartbeat jobs
      if (tableExists(devDb, "schedules")) {
        devDb.exec("UPDATE schedules SET enabled = 0, last_status = 'idle' WHERE enabled = 1;");
      }
      // 7. Pause all inherited automation hooks
      if (tableExists(devDb, "hooks")) {
        devDb.exec("UPDATE hooks SET enabled = 0 WHERE enabled = 1;");
      }
      devDb.exec("COMMIT;");
    } catch (err) {
      devDb.exec("ROLLBACK;");
      throw err;
    }
    // Checkpoint WAL back into the single staging file before atomic rename
    devDb.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  } finally {
    devDb.close();
  }

  // Clean up any stale WAL/SHM sidecars in DEV dir before replacing target
  for (const suffix of ["-wal", "-shm"]) {
    const sidecar = `${stagingPath}${suffix}`;
    if (existsSync(sidecar)) rmSync(sidecar, { force: true });
    const targetSidecar = `${devDbPath}${suffix}`;
    if (existsSync(targetSidecar)) rmSync(targetSidecar, { force: true });
  }
  if (existsSync(devDbPath)) {
    rmSync(devDbPath, { force: true });
  }
  renameSync(stagingPath, devDbPath);

  return { copied: true, prodDbPath, devDbPath };
}

// CLI entrypoint
if (import.meta.main) {
  const args = process.argv.slice(2);
  let prod = "";
  let dev = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--prod" && args[i + 1]) {
      prod = args[++i]!;
    } else if (args[i] === "--dev" && args[i + 1]) {
      dev = args[++i]!;
    }
  }
  const userHome = process.env.USERPROFILE || process.env.HOME || "";
  const prodPath = prod || join(userHome, ".anna", "data", "anna.sqlite");
  const devPath = dev || join(userHome, ".anna-dev", "data", "anna.sqlite");

  const res = snapshotAndSanitizeDevDb({ prodDbPath: prodPath, devDbPath: devPath });
  if (res.copied) {
    console.log(`[snapshot-dev-db] Created sanitized DEV snapshot: ${res.devDbPath}`);
  } else {
    console.log(`[snapshot-dev-db] Skipped (${res.reason}): ${res.prodDbPath}`);
  }
}
