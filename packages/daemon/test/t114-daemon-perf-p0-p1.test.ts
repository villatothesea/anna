import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AnnaSqlite } from "../src/db/sqlite.ts";
import { createRepositories } from "../src/db/repos/index.ts";
import { EventJournal } from "../src/db/event-journal.ts";
import { StallDetector } from "../src/orchestrator/stall-detector.ts";
import { AgentTraceService } from "../src/orchestrator/agent-trace-service.ts";
import { cleanupOldDbBackups } from "../src/worktree/gc-reaper.ts";
import { createTempDir } from "./helpers.ts";

const tempDirs: string[] = [];
const openDbs: AnnaSqlite[] = [];

afterEach(() => {
  while (openDbs.length) {
    openDbs.pop()?.close();
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("t114: Daemon P0 #1-#3 & P1 #4 Performance Optimizations", () => {
  test("P0 #1: StallDetector throttles heartbeat to 5s single-column SQL, avoids full 49-col update, and flushes on turn end", () => {
    const sqlite = new AnnaSqlite(":memory:");
    openDbs.push(sqlite);
    const repos = createRepositories(sqlite);
    const journal = new EventJournal(sqlite);
    const detector = new StallDetector(repos, journal);

    const proj = repos.projects.create({
      name: "PerfProj",
      slug: "perf-proj",
      rootPath: "/tmp/perf-proj",
      defaultBranch: "main",
      integrationBranch: "main",
      logoPath: null,
      orchestratorCli: "codex",
      color: "#88C0D0",
    });
    const sa = repos.subAgents.create({
      projectId: proj.id,
      code: "WORKER-1",
      taskTitle: "Heartbeat test",
      taskSpecMd: "spec",
      worktreePath: "/tmp/perf-proj",
      branch: "wt/perf",
      baseCommit: "HEAD",
      portOffset: 1000,
      cliDriver: "codex",
      rawLogPath: "/tmp/perf.log",
    });

    const fullUpdateSpy = spyOn(repos.subAgents, "update");
    const singleColSpy = spyOn(repos.subAgents, "touchHeartbeat");

    const t0 = 1_700_000_000_000;
    // 50 rapid streaming tokens within 4 seconds -> ONLY 1 single-column DB write, 0 full 49-col updates!
    for (let i = 0; i < 50; i++) {
      detector.touchHeartbeat(sa.id, { now: t0 + i * 80, throttled: true });
    }
    expect(fullUpdateSpy).toHaveBeenCalledTimes(0);
    expect(singleColSpy).toHaveBeenCalledTimes(1);
    expect(detector.getEffectiveHeartbeatAt(sa.id, 0)).toBe(t0 + 49 * 80);

    // Passive heartbeat also stays in-memory inside the 5s window
    detector.recordPassiveHeartbeat(sa.id, { now: t0 + 4_500 });
    expect(singleColSpy).toHaveBeenCalledTimes(1);
    expect(detector.getEffectiveHeartbeatAt(sa.id, 0)).toBe(t0 + 4_500);

    // Crossing the 5000ms threshold triggers the next single-column write
    detector.touchHeartbeat(sa.id, { now: t0 + 5_100, throttled: true });
    expect(singleColSpy).toHaveBeenCalledTimes(2);

    // Advance in-memory heartbeat and flush once at turn end
    detector.touchHeartbeat(sa.id, { now: t0 + 6_200, throttled: true });
    expect(singleColSpy).toHaveBeenCalledTimes(2);
    detector.flushHeartbeat(sa.id);
    expect(singleColSpy).toHaveBeenCalledTimes(3);
    expect(repos.subAgents.getById(sa.id)?.lastHeartbeatAt).toBe(t0 + 6_200);
  });

  test("P0 #2: metaPatch() omits meta.trace array & stripLegacyMetaTraceBatch cleans historical rows idempotently", () => {
    const sqlite = new AnnaSqlite(":memory:");
    openDbs.push(sqlite);
    const repos = createRepositories(sqlite);
    const journal = new EventJournal(sqlite);
    const traceService = new AgentTraceService(journal, repos.agentTraces, 0);

    const turn = traceService.startTurn({
      turnId: "turn-perf-1",
      scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
      cli: "codex",
    });
    turn.record({ id: "s1", ts: 1000, kind: "thought", title: "Analyzing" });
    turn.record({ id: "s2", ts: 1050, kind: "tool", title: "Run cmd", toolName: "shell", status: "ok", result: "x".repeat(5000) });
    turn.end("ok");

    const patch = turn.metaPatch()!;
    expect(patch.trace).toBeUndefined();
    expect(patch.traceTurnId).toBe("turn-perf-1");
    expect(patch.traceStepCount).toBe(2);
    expect(patch.traceToolCount).toBe(1);
    expect(typeof patch.traceDurationMs).toBe("number");

    // Seed a legacy message row containing a bloated meta.trace array
    const legacy = repos.messages.create({
      seqId: 10,
      channel: "anna",
      senderKind: "anna",
      senderName: "ANNA",
      contentMd: "legacy reply",
      meta: {
        traceTurnId: "turn-legacy-1",
        trace: [
          { id: "a", ts: 1, kind: "thought", title: "t" },
          { id: "b", ts: 2, kind: "tool", title: "shell", result: "heavy".repeat(200) },
        ],
      },
    });
    expect(Array.isArray(legacy.meta?.trace)).toBe(true);

    // First sweep strips $.trace and preserves counts
    expect(repos.messages.stripLegacyMetaTraceBatch(100)).toBe(1);
    const reloaded = repos.messages.listHistory({ channel: "anna" }).messages.find((m) => m.id === legacy.id)!;
    expect(reloaded.meta?.trace).toBeUndefined();
    expect(reloaded.meta?.traceTurnId).toBe("turn-legacy-1");
    expect(reloaded.meta?.traceStepCount).toBe(2);
    expect(reloaded.meta?.traceToolCount).toBe(1);

    // Second sweep is idempotent (0 rows updated)
    expect(repos.messages.stripLegacyMetaTraceBatch(100)).toBe(0);
  });

  test("P0 #3: fresh on-disk DB defaults to auto_vacuum=INCREMENTAL, legacy DB migrates at >=15% freelist, and old .bak-v* reaped after 7d", () => {
    const dir = createTempDir("anna-p03-");
    tempDirs.push(dir);

    // 1. Fresh on-disk DB -> auto_vacuum = 2 (INCREMENTAL)
    const freshPath = join(dir, "fresh.sqlite");
    const freshDb = new AnnaSqlite(freshPath);
    openDbs.push(freshDb);
    const avRow = freshDb.db.query("PRAGMA auto_vacuum").get() as { auto_vacuum: number };
    expect(avRow.auto_vacuum).toBe(2);

    // 2. Legacy ANNA DB with auto_vacuum = 0 and >= 15% freelist migrates to INCREMENTAL on open
    const legacyPath = join(dir, "legacy.sqlite");
    const seeded = new AnnaSqlite(legacyPath);
    // Revert auto_vacuum to legacy NONE (0) via VACUUM, then create bloat & delete >= 25% pages
    seeded.db.exec("PRAGMA auto_vacuum = NONE; VACUUM;");
    seeded.db.exec("CREATE TABLE IF NOT EXISTS _legacy_bloat (id INTEGER PRIMARY KEY, payload TEXT);");
    const ins = seeded.db.query("INSERT INTO _legacy_bloat (payload) VALUES (?)");
    const pad = "x".repeat(4000);
    seeded.db.transaction(() => {
      for (let i = 0; i < 120; i++) ins.run(pad);
    })();
    seeded.db.exec("DELETE FROM _legacy_bloat WHERE id <= 80;");
    const beforeAv = seeded.db.query("PRAGMA auto_vacuum").get() as { auto_vacuum: number };
    const beforeFree = seeded.db.query("PRAGMA freelist_count").get() as { freelist_count: number };
    expect(beforeAv.auto_vacuum).toBe(0);
    expect(beforeFree.freelist_count).toBeGreaterThan(20);
    seeded.close();

    const migrated = new AnnaSqlite(legacyPath);
    openDbs.push(migrated);
    const afterAv = migrated.db.query("PRAGMA auto_vacuum").get() as { auto_vacuum: number };
    expect(afterAv.auto_vacuum).toBe(2);

    // 3. GcReaper cleanupOldDbBackups removes >7d .bak-v9 and keeps <7d .bak-v8
    const oldBak = join(dir, "anna.sqlite.bak-v9");
    const recentBak = join(dir, "anna.sqlite.bak-v8");
    writeFileSync(oldBak, "old-backup-bytes", "utf8");
    writeFileSync(recentBak, "recent-backup-bytes", "utf8");
    const nowMs = Date.now();
    const eightDaysAgo = new Date(nowMs - 8 * 24 * 60 * 60 * 1000);
    utimesSync(oldBak, eightDaysAgo, eightDaysAgo);

    const res = cleanupOldDbBackups(dir, { nowMs, currentSchemaVersion: 10 });
    expect(res.removedCount).toBe(1);
    expect(existsSync(oldBak)).toBe(false);
    expect(existsSync(recentBak)).toBe(true);
  });

  test("P1 #4: EventJournal caches lastSeqId (0 SQL on emitTransient) and AgentTraceService batches writes into single transaction", () => {
    const sqlite = new AnnaSqlite(":memory:");
    openDbs.push(sqlite);
    const repos = createRepositories(sqlite);
    const journal = new EventJournal(sqlite);

    // Append one event -> caches seqId = 1
    const appended = journal.append({
      type: "remote.peersUpdated",
      payload: { peers: [] },
    });
    expect(appended.seqId).toBeGreaterThan(0);

    // Spy on db.query: emitTransient must execute 0 SQL queries!
    const querySpy = spyOn(sqlite.db, "query");
    const t1 = journal.emitTransient({
      type: "chat.delta",
      payload: { channel: "anna", turnId: "t1", senderName: "ANNA", textDelta: "hi" },
    });
    const t2 = journal.emitTransient({
      type: "chat.delta",
      payload: { channel: "anna", turnId: "t1", senderName: "ANNA", textDelta: "!" },
    });
    expect(t1.seqId).toBe(appended.seqId);
    expect(t2.seqId).toBe(appended.seqId);
    expect(querySpy).toHaveBeenCalledTimes(0);
    querySpy.mockRestore();

    // AgentTraceService batches rapid record() calls within 33ms into a single upsertItemsBatch transaction
    const batchSpy = spyOn(repos.agentTraces, "upsertItemsBatch");
    const traceService = new AgentTraceService(journal, repos.agentTraces, 40);
    const turn = traceService.startTurn({
      turnId: "turn-batch-1",
      scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
      cli: "codex",
    });
    for (let i = 0; i < 10; i++) {
      turn.record({ id: `step-${i}`, ts: 1000 + i, kind: "thought", title: `step ${i}` });
    }
    // Before timer fires, nothing flushed individually yet
    expect(batchSpy).toHaveBeenCalledTimes(0);

    // Explicit flush / turn end writes all 10 steps in ONE batch transaction!
    turn.end("ok");
    expect(batchSpy).toHaveBeenCalledTimes(1);
    expect(batchSpy.mock.calls[0]![0].length).toBe(10);
    expect(repos.agentTraces.list({ turnId: "turn-batch-1" }).items.length).toBe(10);
  });
});
