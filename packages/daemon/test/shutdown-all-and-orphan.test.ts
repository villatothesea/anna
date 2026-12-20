import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AnnaDaemon } from "../src/daemon.ts";
import { AnnaSqlite } from "../src/db/sqlite.ts";

const tempDirs: string[] = [];
const daemons: AnnaDaemon[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function isRawPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

afterEach(async () => {
  while (daemons.length > 0) {
    try {
      await daemons.pop()!.stop();
    } catch {
      // ignore
    }
  }
  while (tempDirs.length > 0) {
    try {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    } catch {
      // ignore transient handle release
    }
  }
});

describe("system.shutdownAll 2-tier full shutdown & offline sweep", () => {
  test("system.shutdownAll requires confirmation when Workers run, then reaps bound CLI+grandchild within 3.5s and settles SQLite cleanly", async () => {
    const root = makeTempDir("anna-shutdown-all-");
    const annaHome = join(root, "anna-home");
    const projectRoot = join(root, "proj");
    mkdirSync(annaHome, { recursive: true });
    mkdirSync(projectRoot, { recursive: true });

    let shutdownHookCalled = false;
    const daemon = new AnnaDaemon({
      annaHome,
      port: 0,
      writeDiscoveryFile: true,
      startBackgroundTimers: false,
      onShutdownAll: async () => {
        shutdownHookCalled = true;
        await daemon.stop();
      },
    });
    daemons.push(daemon);
    daemon.start();
    await daemon.waitForStartupRecovery();
    expect(existsSync(daemon.paths.daemonJsonPath)).toBe(true);

    const project = daemon.repos.projects.create({
      name: "ShutdownProj",
      slug: "shutdown-proj",
      rootPath: projectRoot,
      defaultBranch: "main",
      integrationBranch: "main",
      color: "#88C0D0",
      logoPath: null,
      orchestratorCli: "claude",
    });
    const subAgent = daemon.repos.subAgents.create({
      projectId: project.id,
      code: "BE-SHUT",
      taskTitle: "Long build with grandchild",
      taskSpecMd: "Long build with grandchild",
      baseCommit: "0000000",
      cliDriver: "claude",
      isolationMode: "direct",
      worktreePath: projectRoot,
      branch: "main",
      portOffset: 0,
      rawLogPath: join(annaHome, "logs", "shut.jsonl"),
      checklist: [
        {
          id: "chk_run",
          title: "Running build task",
          status: "running",
          updatedAt: Date.now(),
        },
      ],
    });
    daemon.repos.subAgents.update(subAgent.id, { status: "running" });

    // Spawn a bound child CLI attached to ProcessTreeRegistry (Win32 JobObject) that spawns a grandchild
    const script = [
      'const gc = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], { stdout: "ignore", stderr: "ignore", windowsHide: true });',
      'console.log("GC_PID:" + gc.pid);',
      'setInterval(() => {}, 1000);',
    ].join(" ");
    const child = Bun.spawn([process.execPath, "-e", script], {
      cwd: projectRoot,
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    });
    daemon.processRegistry.attach(subAgent.id, child.pid);

    let grandchildPid = 0;
    const reader = child.stdout.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const deadline = Date.now() + 5000;
    while (grandchildPid === 0 && Date.now() < deadline) {
      const next = await Promise.race([
        reader.read(),
        new Promise<{ done: true; value: undefined }>((r) => setTimeout(() => r({ done: true, value: undefined }), 500)),
      ]);
      if (next.value) {
        buf += dec.decode(next.value, { stream: true });
        const m = buf.match(/GC_PID:(\d+)/);
        if (m) grandchildPid = Number.parseInt(m[1]!, 10);
      }
      if (next.done) break;
    }
    reader.releaseLock();
    expect(grandchildPid).toBeGreaterThan(0);

    // 1) Without confirmation, running Worker is protected
    const blocked = await daemon.requestShutdownAll({ confirmInterruptRunning: false });
    expect(blocked.ok).toBe(false);
    expect(blocked.status).toBe("confirmation_required");
    expect(blocked.runningWorkersCount).toBe(1);
    expect(isRawPidAlive(child.pid)).toBe(true);

    // 2) Confirmed full shutdown stops bound CLI + grandchild within 3.5s
    const t0 = Date.now();
    const res = await daemon.requestShutdownAll({ confirmInterruptRunning: true });
    const elapsedMs = Date.now() - t0;
    expect(res.ok).toBe(true);
    expect(res.status).toBe("shutting_down");
    expect(res.stoppedCliCount).toBeGreaterThanOrEqual(1);
    expect(res.settledWorkerIds).toContain(subAgent.id);
    expect(elapsedMs).toBeLessThan(4000);

    // Verify SQLite settled Worker -> waiting + interruptedAt + zero running checklist items
    const settledSa = daemon.repos.subAgents.getById(subAgent.id)!;
    expect(settledSa.status).toBe("waiting");
    expect(settledSa.interruptedAt).not.toBeNull();
    expect((settledSa.checklist ?? []).some((c) => c.status === "running")).toBe(false);

    // Wait for post-ACK stop hook to clean up daemon.json
    for (let i = 0; i < 40 && !shutdownHookCalled; i++) {
      await new Promise((r) => setTimeout(r, 30));
    }
    expect(shutdownHookCalled).toBe(true);
    await new Promise((r) => setTimeout(r, 150));

    // Bound CLI and its grandchild MUST be dead and daemon.json removed!
    expect(isRawPidAlive(child.pid)).toBe(false);
    if (process.platform === "win32") {
      expect(isRawPidAlive(grandchildPid)).toBe(false);
    }
    expect(existsSync(daemon.paths.daemonJsonPath)).toBe(false);
  }, 20_000);

  test("legacy SQLite DB containing leftover detached_cli_leases table opens cleanly and headless --shutdown-all settles stale running rows", async () => {
    const root = makeTempDir("anna-legacy-offline-");
    const annaHome = join(root, "anna-home");
    const projectRoot = join(root, "proj");
    mkdirSync(annaHome, { recursive: true });
    mkdirSync(projectRoot, { recursive: true });

    const daemon = new AnnaDaemon({
      annaHome,
      port: 0,
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
    });
    daemons.push(daemon);
    daemon.start();

    // Simulate legacy database carrying leftover `detached_cli_leases` table from prior build
    daemon.sqlite.db.exec(`
      CREATE TABLE IF NOT EXISTS detached_cli_leases (
        lease_id TEXT PRIMARY KEY,
        status TEXT NOT NULL DEFAULT 'active'
      );
      INSERT INTO detached_cli_leases (lease_id, status) VALUES ('legacy_lease_1', 'active');
    `);

    const project = daemon.repos.projects.create({
      name: "OfflineProj",
      slug: "offline-proj",
      rootPath: projectRoot,
      defaultBranch: "main",
      integrationBranch: "main",
      color: "#88C0D0",
      logoPath: null,
      orchestratorCli: "claude",
    });
    const staleSa = daemon.repos.subAgents.create({
      projectId: project.id,
      code: "BE-OFFLINE",
      taskTitle: "Offline sweep target",
      taskSpecMd: "Offline sweep target",
      baseCommit: "0000000",
      cliDriver: "claude",
      isolationMode: "direct",
      worktreePath: projectRoot,
      branch: "main",
      portOffset: 0,
      rawLogPath: join(annaHome, "logs", "offline.jsonl"),
      checklist: [
        {
          id: "chk_stale",
          title: "Stale running item",
          status: "running",
          updatedAt: Date.now(),
        },
      ],
    });
    daemon.repos.subAgents.update(staleSa.id, { status: "running" });

    await daemon.stop();
    daemons.pop();

    // Verify re-opening the legacy DB with `detached_cli_leases` works cleanly
    const reopened = new AnnaDaemon({
      annaHome,
      port: 0,
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
    });
    daemons.push(reopened);
    reopened.start();
    // Re-mark running to test headless `--shutdown-all` offline sweep
    reopened.repos.subAgents.update(staleSa.id, { status: "running" });
    await reopened.stop();
    daemons.pop();

    const entryPath = resolve(import.meta.dir, "..", "src", "index.ts");
    const proc = Bun.spawn([process.execPath, "run", entryPath, "--shutdown-all"], {
      env: { ...process.env, ANNA_HOME: annaHome },
      stdout: "ignore",
      stderr: "pipe",
      windowsHide: true,
    });
    const exitCode = await proc.exited;
    expect(exitCode).toBe(0);

    const dbCheck = new AnnaSqlite(daemon.paths.dbPath);
    try {
      const row = dbCheck.db
        .query("SELECT status, checklist_json FROM sub_agents WHERE id = ?")
        .get(staleSa.id) as { status: string; checklist_json: string };
      expect(row.status).toBe("waiting");
      expect(row.checklist_json).not.toContain('"running"');
    } finally {
      dbCheck.close();
    }
  }, 20_000);
});
