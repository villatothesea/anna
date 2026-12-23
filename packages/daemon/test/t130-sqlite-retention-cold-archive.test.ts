import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { AgentTraceItemDTO, AgentTraceScopeDTO } from "@anna/shared";
import {
  MAX_TRACE_FIELD_BYTES,
  TRACE_TRUNCATION_SUFFIX,
  truncateTraceFieldUtf8,
} from "../src/db/repos/agent-trace.repo.ts";
import { createRepositories } from "../src/db/repos/index.ts";
import { AnnaSqlite, MAX_DB_BACKUPS, rotateDbBackups } from "../src/db/sqlite.ts";
import { resolveAnnaPaths } from "../src/config/paths.ts";
import {
  archiveOldWorkerMessages,
  cleanupOldDbBackups,
  type ColdArchivedMessageRecord,
  GcReaper,
} from "../src/worktree/gc-reaper.ts";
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
      // ignore Windows transient lock
    }
  }
});

function createDbWithRepos(dbPath = ":memory:") {
  const sqlite = new AnnaSqlite(dbPath);
  openDbs.push(sqlite);
  const repos = createRepositories(sqlite);
  return { sqlite, repos };
}

function readGzipJsonl(filePath: string): ColdArchivedMessageRecord[] {
  const gz = readFileSync(filePath);
  const text = Buffer.from(Bun.gunzipSync(gz)).toString("utf8");
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as ColdArchivedMessageRecord);
}

describe("t130: Single global anna.db hot/cold retention governance (C-270)", () => {
  test("1. agent_traces.item_json truncates individual fields >8KB cleanly (UTF-8 & valid JSON) on both single and batch upserts", () => {
    const { sqlite, repos } = createDbWithRepos(":memory:");
    const scope: AgentTraceScopeDTO = {
      kind: "subagent",
      id: "sa_trace_trunc",
      name: "WORKER-TRUNC",
      projectId: "proj_1",
    };

    const bigAscii = "A".repeat(24 * 1024);
    // 4,500 CJK chars (13.5 KB) + 4-byte emoji tail (tests multi-byte & surrogate pair boundary)
    const bigCjkEmoji = "中文测试数据".repeat(750) + "🚀🔥".repeat(500);
    const bigExtraOutput = "OUT:".repeat(5_000);
    const bigExtraError = "ERR_STACK\n".repeat(2_000);
    const smallArgs = JSON.stringify({ cmd: "bun test", note: "ok".repeat(500) });

    const singleItem = {
      id: "step-single-1",
      turnId: "turn-trunc-1",
      ts: 1_700_000_000_000,
      kind: "tool" as const,
      title: "Shell: huge output",
      toolName: "shell",
      status: "ok" as const,
      args: smallArgs,
      result: bigAscii,
      detail: bigCjkEmoji,
      output: bigExtraOutput,
      content: "内容".repeat(4_000),
      error: bigExtraError,
      nested: { rawStdout: "Z".repeat(16 * 1024) },
    } as AgentTraceItemDTO & Record<string, unknown>;

    repos.agentTraces.upsertItem(scope, singleItem);

    const batchItem = {
      id: "step-batch-1",
      turnId: "turn-trunc-1",
      ts: 1_700_000_000_100,
      kind: "thought" as const,
      title: "Long reasoning",
      detail: "思考日志".repeat(3_000),
      result: "B".repeat(12 * 1024),
    } as AgentTraceItemDTO;

    repos.agentTraces.upsertItemsBatch([{ scope, item: batchItem }]);

    const rawRows = sqlite.db
      .query("SELECT item_id, item_json FROM agent_traces WHERE turn_id = ? ORDER BY seq ASC")
      .all("turn-trunc-1") as Array<{ item_id: string; item_json: string }>;
    expect(rawRows.length).toBe(2);

    // Every stored item_json must be valid JSON and every string field <= 8192 UTF-8 bytes
    for (const row of rawRows) {
      const parsed = JSON.parse(row.item_json) as Record<string, unknown>;
      expect(parsed.turnId).toBe("turn-trunc-1");
      const checkNode = (val: unknown): void => {
        if (typeof val === "string") {
          expect(Buffer.byteLength(val, "utf8")).toBeLessThanOrEqual(MAX_TRACE_FIELD_BYTES);
          // No broken UTF-8 replacement characters introduced by mid-char slicing
          expect(val.includes("\uFFFD")).toBe(false);
        } else if (val && typeof val === "object") {
          for (const child of Object.values(val as Record<string, unknown>)) {
            checkNode(child);
          }
        }
      };
      checkNode(parsed);
    }

    const parsedSingle = JSON.parse(rawRows[0]!.item_json) as Record<string, unknown>;
    expect(parsedSingle.args).toBe(smallArgs); // < 8KB field preserved verbatim
    expect(typeof parsedSingle.result).toBe("string");
    expect((parsedSingle.result as string).endsWith(TRACE_TRUNCATION_SUFFIX)).toBe(true);
    expect(Buffer.byteLength(parsedSingle.result as string, "utf8")).toBeLessThanOrEqual(
      MAX_TRACE_FIELD_BYTES,
    );
    expect((parsedSingle.detail as string).endsWith(TRACE_TRUNCATION_SUFFIX)).toBe(true);
    expect((parsedSingle.output as string).endsWith(TRACE_TRUNCATION_SUFFIX)).toBe(true);
    expect((parsedSingle.content as string).endsWith(TRACE_TRUNCATION_SUFFIX)).toBe(true);
    expect((parsedSingle.error as string).endsWith(TRACE_TRUNCATION_SUFFIX)).toBe(true);
    expect(
      ((parsedSingle.nested as Record<string, unknown>).rawStdout as string).endsWith(
        TRACE_TRUNCATION_SUFFIX,
      ),
    ).toBe(true);

    // Verify helper boundary directly on awkward multi-byte sizes
    const exactEmoji = "🚀".repeat(50); // 200 bytes
    const cut = truncateTraceFieldUtf8(exactEmoji, 35);
    expect(Buffer.byteLength(cut, "utf8")).toBeLessThanOrEqual(35);
    expect(cut.endsWith(TRACE_TRUNCATION_SUFFIX)).toBe(true);
    expect(cut.includes("\uFFFD")).toBe(false);
  });

  test("2. Cold-archives >30d archived/discarded Worker messages into monthly .jsonl.gz and preserves anna, active Workers, <30d Workers, and task_cards.feedbackMd", () => {
    const dir = createTempDir("anna-t130-archive-");
    tempDirs.push(dir);
    const paths = resolveAnnaPaths(dir);
    const { sqlite, repos } = createDbWithRepos(paths.dbPath);

    const DAY_MS = 24 * 60 * 60 * 1000;
    const nowMs = Date.UTC(2026, 3, 15, 12, 0, 0); // 2026-04-15T12:00:00Z
    const janTs = Date.UTC(2026, 0, 20, 8, 30, 0); // 2026-01
    const febTs = Date.UTC(2026, 1, 14, 15, 0, 0); // 2026-02
    const recentTs = nowMs - 10 * DAY_MS; // 10 days ago (< 30d)
    const oldArchiveTs = nowMs - 45 * DAY_MS; // 45 days ago (> 30d)

    const proj = repos.projects.create({
      name: "ArchiveProj",
      slug: "archive-proj",
      rootPath: join(dir, "repo"),
      defaultBranch: "main",
      integrationBranch: "main",
      logoPath: null,
      orchestratorCli: "codex",
      color: "#88C0D0",
    });

    const makeWorker = (code: string, status: string, archivedAt: number | null, updatedAt: number) => {
      const sa = repos.subAgents.create({
        projectId: proj.id,
        code,
        taskTitle: `Task ${code}`,
        taskSpecMd: "spec",
        worktreePath: join(dir, "wt", code),
        branch: `wt/${code.toLowerCase()}`,
        baseCommit: "HEAD",
        portOffset: 1000,
        cliDriver: "codex",
        rawLogPath: join(dir, `${code}.log`),
      });
      sqlite.db
        .query("UPDATE sub_agents SET status = ?, archived_at = ?, updated_at = ? WHERE id = ?")
        .run(status, archivedAt, updatedAt, sa.id);
      return sa;
    };

    const saOldArchived = makeWorker("OLD-ARCH", "archived", oldArchiveTs, oldArchiveTs);
    const saOldDiscarded = makeWorker("OLD-DISC", "discarded", null, nowMs - 35 * DAY_MS);
    const saRecentArchived = makeWorker("NEW-ARCH", "archived", recentTs, recentTs);
    const saActiveRunning = makeWorker("ACT-RUN", "running", null, oldArchiveTs);
    const saActiveOk = makeWorker("ACT-OK", "ok", null, oldArchiveTs);

    // Seed permanent task_card with feedbackMd (must NEVER be touched!)
    const card = repos.taskCards.create({
      projectId: proj.id,
      seq: 901,
      subAgentId: saOldArchived.id,
      workerCode: saOldArchived.code,
      code: "C-901",
      title: "Archived delivery card",
      feedbackMd: "核心结论与回归指标永久保留，绝不随热表清理丢失。",
      status: "archived",
    });

    const insertMsg = (opts: {
      id: string;
      seqId: number;
      channel: "anna" | "project" | "sub_agent";
      subAgentId?: string | null;
      senderKind: "human" | "anna" | "worker" | "captain";
      senderName: string;
      contentMd: string;
      createdAt: number;
      meta?: Record<string, unknown> | null;
    }) => {
      sqlite.db
        .query(
          `INSERT INTO messages (
             id, seq_id, channel, project_id, sub_agent_id, sender_kind, sender_name,
             content_md, meta_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          opts.id,
          opts.seqId,
          opts.channel,
          opts.channel === "anna" ? null : proj.id,
          opts.subAgentId ?? null,
          opts.senderKind,
          opts.senderName,
          opts.contentMd,
          opts.meta ? JSON.stringify(opts.meta) : null,
          opts.createdAt,
        );
    };

    // Protected messages
    insertMsg({
      id: "msg_anna_old",
      seqId: 1,
      channel: "anna",
      senderKind: "anna",
      senderName: "ANNA",
      contentMd: "主会话 60 天前重要历史消息",
      createdAt: janTs,
    });
    insertMsg({
      id: "msg_proj_old",
      seqId: 2,
      channel: "project",
      senderKind: "captain",
      senderName: "ArchiveProj",
      contentMd: "历史项目通道消息",
      createdAt: janTs,
    });
    insertMsg({
      id: "msg_recent_arch",
      seqId: 3,
      channel: "sub_agent",
      subAgentId: saRecentArchived.id,
      senderKind: "worker",
      senderName: "NEW-ARCH",
      contentMd: "10 天前归档，未满 30 天",
      createdAt: recentTs,
    });
    insertMsg({
      id: "msg_active_run",
      seqId: 4,
      channel: "sub_agent",
      subAgentId: saActiveRunning.id,
      senderKind: "worker",
      senderName: "ACT-RUN",
      contentMd: "活跃运行中 Worker 消息",
      createdAt: janTs,
    });
    insertMsg({
      id: "msg_active_ok",
      seqId: 5,
      channel: "sub_agent",
      subAgentId: saActiveOk.id,
      senderKind: "worker",
      senderName: "ACT-OK",
      contentMd: "未归档 ok Worker 消息",
      createdAt: janTs,
    });

    // Archivable messages (>30d archived & discarded Workers across two months)
    insertMsg({
      id: "msg_arch_jan_1",
      seqId: 6,
      channel: "sub_agent",
      subAgentId: saOldArchived.id,
      senderKind: "human",
      senderName: "ANNA",
      contentMd: "请排查内存泄漏",
      createdAt: janTs,
      meta: { round: 1 },
    });
    insertMsg({
      id: "msg_arch_feb_1",
      seqId: 7,
      channel: "sub_agent",
      subAgentId: saOldArchived.id,
      senderKind: "worker",
      senderName: "OLD-ARCH",
      contentMd: "已修复并验证通过",
      createdAt: febTs,
      meta: { traceTurnId: "t-feb-1", traceStepCount: 4 },
    });
    insertMsg({
      id: "msg_disc_feb_1",
      seqId: 8,
      channel: "sub_agent",
      subAgentId: saOldDiscarded.id,
      senderKind: "worker",
      senderName: "OLD-DISC",
      contentMd: "废弃分支中间日志",
      createdAt: febTs + 60_000,
    });

    const reaper = new GcReaper(repos, {
      annaHome: paths.annaHome,
      dataDir: paths.dataDir,
      archiveDir: paths.archiveDir,
      sqlite,
      isIdle: () => true,
    });

    const first = reaper.archiveOldWorkerMessages({ nowMs, retentionDays: 30 });
    expect(first.archivedCount).toBe(3);
    expect(first.deletedCount).toBe(3);
    expect(first.monthsProcessed.sort()).toEqual(["2026-01", "2026-02"]);

    const janFile = join(paths.archiveDir, "messages-2026-01.jsonl.gz");
    const febFile = join(paths.archiveDir, "messages-2026-02.jsonl.gz");
    expect(existsSync(janFile)).toBe(true);
    expect(existsSync(febFile)).toBe(true);

    // Decompress & verify lossless restoration
    const janRecords = readGzipJsonl(janFile);
    expect(janRecords.length).toBe(1);
    expect(janRecords[0]!.id).toBe("msg_arch_jan_1");
    expect(janRecords[0]!.contentMd).toBe("请排查内存泄漏");
    expect(janRecords[0]!.subAgentCode).toBe("OLD-ARCH");
    expect(janRecords[0]!.meta).toEqual({ round: 1 });

    const febRecords = readGzipJsonl(febFile);
    expect(febRecords.map((r) => r.id)).toEqual(["msg_arch_feb_1", "msg_disc_feb_1"]);
    expect(febRecords[0]!.contentMd).toBe("已修复并验证通过");
    expect(febRecords[1]!.subAgentStatus).toBe("discarded");

    // Hot table must retain ALL protected rows and delete ONLY the 3 archived rows
    const remainingIds = (
      sqlite.db.query("SELECT id FROM messages ORDER BY seq_id ASC").all() as Array<{ id: string }>
    ).map((r) => r.id);
    expect(remainingIds).toEqual([
      "msg_anna_old",
      "msg_proj_old",
      "msg_recent_arch",
      "msg_active_run",
      "msg_active_ok",
    ]);

    // task_cards.feedbackMd must remain 100% untouched
    expect(repos.taskCards.getById(card.id)?.feedbackMd).toBe(
      "核心结论与回归指标永久保留，绝不随热表清理丢失。",
    );

    // Incremental append into existing 2026-02 archive without duplicates or data loss
    insertMsg({
      id: "msg_arch_feb_2",
      seqId: 9,
      channel: "sub_agent",
      subAgentId: saOldArchived.id,
      senderKind: "worker",
      senderName: "OLD-ARCH",
      contentMd: "追加的二月归档消息",
      createdAt: febTs + 120_000,
    });
    const second = reaper.archiveOldWorkerMessages({ nowMs, retentionDays: 30 });
    expect(second.archivedCount).toBe(1);
    expect(second.deletedCount).toBe(1);
    const febAfterAppend = readGzipJsonl(febFile);
    expect(febAfterAppend.map((r) => r.id)).toEqual([
      "msg_arch_feb_1",
      "msg_disc_feb_1",
      "msg_arch_feb_2",
    ]);

    // Safety guarantee: if archive write fails (e.g. target path blocked by a directory), hot rows are NOT deleted
    const marTs = Date.UTC(2026, 2, 1, 10, 0, 0);
    insertMsg({
      id: "msg_arch_mar_fail",
      seqId: 10,
      channel: "sub_agent",
      subAgentId: saOldArchived.id,
      senderKind: "worker",
      senderName: "OLD-ARCH",
      contentMd: "写盘失败必须保留在热表",
      createdAt: marTs,
    });
    mkdirSync(join(paths.archiveDir, "messages-2026-03.jsonl.gz"), { recursive: true });
    expect(() =>
      archiveOldWorkerMessages(sqlite, {
        archiveDir: paths.archiveDir,
        nowMs,
        retentionDays: 30,
      }),
    ).toThrow();
    const stillThere = sqlite.db
      .query("SELECT id FROM messages WHERE id = 'msg_arch_mar_fail'")
      .get() as { id: string } | null;
    expect(stillThere?.id).toBe("msg_arch_mar_fail");
  });

  test("3. auto_vacuum=INCREMENTAL on fresh DB, legacy >30% idle migration, and idle-only incremental_vacuum(200) page reclamation", () => {
    const dir = createTempDir("anna-t130-vacuum-");
    tempDirs.push(dir);

    // 3a. Fresh DB uses INCREMENTAL and idle incremental_vacuum(200) reclaims freelist pages (skipped when busy)
    const freshPath = join(dir, "fresh.sqlite");
    const { sqlite: freshDb, repos: freshRepos } = createDbWithRepos(freshPath);
    const freshAv = freshDb.db.query("PRAGMA auto_vacuum").get() as { auto_vacuum: number };
    expect(freshAv.auto_vacuum).toBe(2);

    freshDb.db.exec("CREATE TABLE IF NOT EXISTS _inc_test (id INTEGER PRIMARY KEY, body TEXT);");
    const insFresh = freshDb.db.query("INSERT INTO _inc_test (body) VALUES (?)");
    const payload = "P".repeat(3800);
    freshDb.transaction(() => {
      for (let i = 0; i < 160; i++) insFresh.run(payload);
    });
    freshDb.db.exec("DELETE FROM _inc_test WHERE id <= 120;");

    const freeBefore = (
      freshDb.db.query("PRAGMA freelist_count").get() as { freelist_count: number }
    ).freelist_count;
    expect(freeBefore).toBeGreaterThan(80);

    let busy = true;
    const reaper = new GcReaper(freshRepos, {
      annaHome: dir,
      sqlite: freshDb,
      isIdle: () => !busy,
      incrementalVacuumPages: 200,
    });

    // Busy turn running -> MUST skip vacuum completely
    const busyRes = reaper.runIdleVacuumMaintenance();
    expect(busyRes.action).toBe("skipped_busy");
    const freeWhileBusy = (
      freshDb.db.query("PRAGMA freelist_count").get() as { freelist_count: number }
    ).freelist_count;
    expect(freeWhileBusy).toBe(freeBefore);

    // Idle window -> incremental_vacuum(200) reclaims freed pages
    busy = false;
    const idleRes = reaper.runIdleVacuumMaintenance();
    expect(idleRes.action).toBe("incremental_vacuum");
    expect(idleRes.reclaimedPages).toBeGreaterThan(0);
    expect(idleRes.afterFreelist).toBeLessThan(idleRes.beforeFreelist);

    // 3b. Legacy DB (auto_vacuum = 0): below 30% stays NONE; >30% migrates ONLY when idle
    const legacyPath = join(dir, "legacy.sqlite");
    const legacyDb = new AnnaSqlite(legacyPath);
    openDbs.push(legacyDb);
    legacyDb.db.exec("PRAGMA auto_vacuum = NONE; VACUUM;");
    legacyDb.db.exec("CREATE TABLE IF NOT EXISTS _leg_test (id INTEGER PRIMARY KEY, body TEXT);");
    const insLeg = legacyDb.db.query("INSERT INTO _leg_test (body) VALUES (?)");
    legacyDb.transaction(() => {
      for (let i = 0; i < 200; i++) insLeg.run(payload);
    });
    // Delete ~15% -> below 30% threshold, should NOT migrate automatically
    legacyDb.db.exec("DELETE FROM _leg_test WHERE id <= 25;");
    const belowRes = legacyDb.runIdleVacuumMaintenance({ isIdle: true });
    expect(belowRes.action).toBe("noop");
    expect(belowRes.freelistRatio).toBeLessThanOrEqual(0.3);
    expect((legacyDb.db.query("PRAGMA auto_vacuum").get() as { auto_vacuum: number }).auto_vacuum).toBe(
      0,
    );

    // Delete up to 150/200 (>50% > 30%) -> blocked while busy, migrates cleanly when idle
    legacyDb.db.exec("DELETE FROM _leg_test WHERE id <= 150;");
    const legacyBusy = legacyDb.runIdleVacuumMaintenance({ isIdle: false });
    expect(legacyBusy.action).toBe("skipped_busy");
    expect((legacyDb.db.query("PRAGMA auto_vacuum").get() as { auto_vacuum: number }).auto_vacuum).toBe(
      0,
    );

    const legacyIdle = legacyDb.runIdleVacuumMaintenance({ isIdle: true });
    expect(legacyIdle.action).toBe("migrated_to_incremental");
    expect(legacyIdle.freelistRatio).toBeGreaterThan(0.3);
    expect(legacyIdle.autoVacuum).toBe(2);
    expect(legacyIdle.afterFreelist).toBe(0);
    expect((legacyDb.db.query("PRAGMA auto_vacuum").get() as { auto_vacuum: number }).auto_vacuum).toBe(
      2,
    );
  });

  test("4. .db.bak / .sqlite.bak backup rotation strictly caps retained backups at newest 2 files", async () => {
    const dir = createTempDir("anna-t130-backups-");
    tempDirs.push(dir);
    const paths = resolveAnnaPaths(dir);
    mkdirSync(paths.dataDir, { recursive: true });

    const nowMs = Date.now();
    const names = [
      "anna.db.bak.1",
      "anna.db.bak.2",
      "anna.db.bak.3",
      "anna.sqlite.bak-20260401",
      "anna.sqlite.bak-20260402",
    ];
    for (let i = 0; i < names.length; i++) {
      const p = join(paths.dataDir, names[i]!);
      writeFileSync(p, `backup-${i}`, "utf8");
      const ts = new Date(nowMs - (names.length - i) * 60_000);
      utimesSync(p, ts, ts);
    }
    // Non-backup files & in-flight tmp must NEVER be deleted
    const activeDbFile = join(paths.dataDir, "anna.sqlite");
    const activeWalFile = join(paths.dataDir, "anna.sqlite-wal");
    const inflightTmp = join(paths.dataDir, "anna.sqlite.bak-v10.tmp-1234-9999");
    writeFileSync(activeDbFile, "live-db", "utf8");
    writeFileSync(activeWalFile, "live-wal", "utf8");
    writeFileSync(inflightTmp, "in-flight", "utf8");

    const rotated = rotateDbBackups(paths.dataDir);
    expect(MAX_DB_BACKUPS).toBe(2);
    expect(rotated.removedCount).toBe(3);
    expect(rotated.keptFiles.length).toBe(2);
    expect(existsSync(join(paths.dataDir, "anna.db.bak.1"))).toBe(false);
    expect(existsSync(join(paths.dataDir, "anna.db.bak.2"))).toBe(false);
    expect(existsSync(join(paths.dataDir, "anna.db.bak.3"))).toBe(false);
    expect(existsSync(join(paths.dataDir, "anna.sqlite.bak-20260401"))).toBe(true);
    expect(existsSync(join(paths.dataDir, "anna.sqlite.bak-20260402"))).toBe(true);
    expect(existsSync(activeDbFile)).toBe(true);
    expect(existsSync(activeWalFile)).toBe(true);
    expect(existsSync(inflightTmp)).toBe(true);

    // AnnaSqlite.createBackupSnapshot also enforces the 2-backup ceiling automatically
    const snapDir = createTempDir("anna-t130-snap-");
    tempDirs.push(snapDir);
    const snapDbPath = join(snapDir, "anna.sqlite");
    const snapDb = new AnnaSqlite(snapDbPath);
    openDbs.push(snapDb);

    for (let i = 1; i <= 4; i++) {
      const bak = snapDb.createBackupSnapshot(`r${i}`);
      expect(bak).not.toBeNull();
      const ts = new Date(nowMs - (10 - i) * 5_000);
      utimesSync(bak!, ts, ts);
      const currentBaks = readdirSync(snapDir).filter((f) => /\.bak/i.test(f));
      expect(currentBaks.length).toBeLessThanOrEqual(MAX_DB_BACKUPS);
    }
    const survivingBackups = readdirSync(snapDir).filter((f) => /\.bak/i.test(f));
    expect(survivingBackups.sort()).toEqual(["anna.sqlite.bak-r3", "anna.sqlite.bak-r4"]);

    // cleanupOldDbBackups also enforces the 2-backup ceiling on generic .db.bak* files
    const cleanDir = createTempDir("anna-t130-clean-");
    tempDirs.push(cleanDir);
    for (let i = 1; i <= 4; i++) {
      const p = join(cleanDir, `anna.db.bak-${i}`);
      writeFileSync(p, `clean-${i}`, "utf8");
      const ts = new Date(nowMs - (10 - i) * 1_000);
      utimesSync(p, ts, ts);
    }
    const cleanRes = cleanupOldDbBackups(cleanDir, { nowMs });
    expect(cleanRes.removedCount).toBe(2);
    expect(readdirSync(cleanDir).sort()).toEqual(["anna.db.bak-3", "anna.db.bak-4"]);

    // Verify GcReaper.sweepOnce() cleans backups in dataDir as well as annaHome
    const homeDir = createTempDir("anna-t130-sweep-");
    tempDirs.push(homeDir);
    const homePaths = resolveAnnaPaths(homeDir);
    const { sqlite: sweepDb, repos: sweepRepos } = createDbWithRepos(homePaths.dbPath);
    for (let i = 1; i <= 4; i++) {
      const p = join(homePaths.dataDir, `anna.db.bak.${i}`);
      writeFileSync(p, `bak-${i}`, "utf8");
      const ts = new Date(nowMs - (10 - i) * 60_000);
      utimesSync(p, ts, ts);
    }
    const reaper = new GcReaper(sweepRepos, {
      annaHome: homePaths.annaHome,
      dataDir: homePaths.dataDir,
      logsDir: homePaths.logsDir,
      archiveDir: homePaths.archiveDir,
      sqlite: sweepDb,
      isIdle: () => true,
    });
    await reaper.sweepOnce();
    const dataBackups = readdirSync(homePaths.dataDir).filter((f) => /\.db\.bak/i.test(f));
    expect(dataBackups.sort()).toEqual(["anna.db.bak.3", "anna.db.bak.4"]);
  });
});
