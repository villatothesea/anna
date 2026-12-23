import { describe, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import type { McpOrchestratorBridge } from "../src/mcp/types.ts";
import { McpGateway } from "../src/mcp/mcp-gateway.ts";
import {
  buildWmiCreateScript,
  DAEMON_SAFE_A_ENV,
  parseDaemonCliArgs,
  withDaemonSafeAEnv,
} from "../src/lifecycle/detached-launch.ts";
import { readDiscoveryFile } from "../src/lifecycle/discovery-file.ts";
import { readInstanceLock } from "../src/lifecycle/instance-lock.ts";
import {
  resolveWatchedParentPid,
  startParentProcessWatchdog,
} from "../src/lifecycle/parent-watchdog.ts";
import { stripSnapshotMessageTrace } from "../src/orchestrator/anna-service.ts";
import { createTempDir, createTestDaemon, createTestGitRepo, TestWsClient } from "./helpers.ts";

function makeStubBridge(overrides: Partial<McpOrchestratorBridge> = {}): McpOrchestratorBridge {
  return new Proxy(overrides as McpOrchestratorBridge, {
    get(target, prop) {
      if (prop === "then" || typeof prop === "symbol") return undefined;
      if (prop in target) return (target as unknown as Record<PropertyKey, unknown>)[prop];
      return async () => ({ ok: true, method: String(prop) });
    },
  });
}

async function postMcp(gateway: McpGateway, token: string, body: unknown): Promise<Response> {
  return gateway.handleHttpRequest(
    new Request(`http://127.0.0.1/mcp?st=${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

describe("T93: annad Bun P0+P1 memory optimizations & orphan parent watchdog", () => {
  test("P0: SAFE-A env defaults preserve explicit overrides and populate WMI EnvironmentVariables", () => {
    expect(Object.keys(DAEMON_SAFE_A_ENV).sort()).toEqual([
      "BUN_JSC_numberOfGCMarkers",
      "BUN_JSC_useConcurrentGC",
      "BUN_JSC_useConcurrentJIT",
      "BUN_JSC_useFTLJIT",
      "MIMALLOC_ARENA_EAGER_COMMIT",
      "MIMALLOC_PURGE_DECOMMITS",
      "MIMALLOC_PURGE_DELAY",
    ]);
    // Never disable baseline JIT (bun:ffi requires it).
    expect("BUN_JSC_useJIT" in DAEMON_SAFE_A_ENV).toBe(false);

    const merged = withDaemonSafeAEnv({
      PATH: "C:\\bin",
      BUN_JSC_useFTLJIT: "1",
      EMPTY_VAL: undefined,
    });
    expect(merged.BUN_JSC_useFTLJIT).toBe("1");
    expect(merged.BUN_JSC_useConcurrentGC).toBe("0");
    expect(merged.MIMALLOC_PURGE_DECOMMITS).toBe("1");

    const script = buildWmiCreateScript('"bun.exe" --smol run annad.js', "D:\\ANNA");
    expect(script).toContain("EnvironmentVariables = $envArr");
    for (const [k, v] of Object.entries(DAEMON_SAFE_A_ENV)) {
      expect(script).toContain(`'${k}'`);
      expect(script).toContain(`'${v}'`);
    }
  });

  test("P1-1: McpGateway caches scoped catalogs, handles initialize/notifications/list/call, and isolates concurrent worker sessions", async () => {
    const gateway = new McpGateway();
    const seenReads: Array<{ subAgentId: string; order: number }> = [];
    let callSeq = 0;
    gateway.setBridge(
      makeStubBridge({
        readSubAgentContext: async ({ subAgentId }) => {
          const order = ++callSeq;
          // Stagger async delays so concurrent calls interleave across await boundaries.
          await Bun.sleep(order % 2 === 0 ? 15 : 5);
          seenReads.push({ subAgentId, order });
          return { subAgentId, ok: true };
        },
        listProjectsOverview: async () => ({ projects: [{ id: "p-v1" }] }),
      }),
    );

    const annaSession = gateway.issueSessionToken({ roleScope: "anna" });
    // initialize + notifications/initialized + ping
    const initRes = await postMcp(gateway, annaSession.token, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } },
    });
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as { result: { protocolVersion: string; serverInfo: { name: string } } };
    expect(initJson.result.protocolVersion).toBe("2025-03-26");
    expect(initJson.result.serverInfo.name).toBe("anna-mcp-anna");

    const notifRes = await postMcp(gateway, annaSession.token, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(notifRes.status).toBe(202);

    // 25 repeated tools/list calls hit cached schema and return identical tool count (28 ANNA tools)
    let firstToolsCount = 0;
    for (let i = 0; i < 25; i++) {
      const listRes = await postMcp(gateway, annaSession.token, {
        jsonrpc: "2.0",
        id: 10 + i,
        method: "tools/list",
        params: {},
      });
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as { result: { tools: Array<{ name: string; inputSchema: unknown }> } };
      if (i === 0) {
        firstToolsCount = listJson.result.tools.length;
        expect(firstToolsCount).toBeGreaterThanOrEqual(28);
        expect(listJson.result.tools.some((t) => t.name === "anna_list_projects_overview")).toBe(true);
      } else {
        expect(listJson.result.tools.length).toBe(firstToolsCount);
      }
    }
    expect(gateway.getSession(annaSession.token)?.toolsListCount).toBe(25);

    // Hot-swapping bridge is respected immediately by cached catalog
    gateway.setBridge(
      makeStubBridge({
        listProjectsOverview: async () => ({ projects: [{ id: "p-v2" }] }),
        readSubAgentContext: async ({ subAgentId }) => {
          const order = ++callSeq;
          await Bun.sleep(order % 2 === 0 ? 12 : 4);
          seenReads.push({ subAgentId, order });
          return { subAgentId, ok: true };
        },
      }),
    );
    const callRes = await postMcp(gateway, annaSession.token, {
      jsonrpc: "2.0",
      id: 99,
      method: "tools/call",
      params: { name: "anna_list_projects_overview", arguments: {} },
    });
    const callJson = (await callRes.json()) as { result: { content: Array<{ text: string }> } };
    expect(JSON.parse(callJson.result.content[0]!.text)).toEqual({ projects: [{ id: "p-v2" }] });

    // Concurrent worker isolation across 8 simultaneous sessions
    const workerSessions = Array.from({ length: 8 }, (_, idx) =>
      gateway.issueSessionToken({
        roleScope: "sub_agent",
        projectId: `proj_${idx}`,
        subAgentId: `sa_${idx}`,
      }),
    );
    const workerListRes = await postMcp(gateway, workerSessions[0]!.token, {
      jsonrpc: "2.0",
      id: 200,
      method: "tools/list",
      params: {},
    });
    const workerListJson = (await workerListRes.json()) as { result: { tools: Array<{ name: string }> } };
    expect(workerListJson.result.tools.length).toBeGreaterThanOrEqual(7);
    expect(workerListJson.result.tools.some((t) => t.name === "anna_open_visual_review")).toBe(true);

    const results = await Promise.all(
      workerSessions.map(async (s, idx) => {
        const res = await postMcp(gateway, s.token, {
          jsonrpc: "2.0",
          id: 300 + idx,
          method: "tools/call",
          params: { name: "anna_read_context", arguments: {} },
        });
        const json = (await res.json()) as { result: { content: Array<{ text: string }> } };
        return JSON.parse(json.result.content[0]!.text) as { subAgentId: string };
      }),
    );
    expect(results.map((r) => r.subAgentId)).toEqual(workerSessions.map((s) => s.subAgentId!));
    expect(seenReads.length).toBe(8);

    // Invalid tool arguments return standard MCP isError payload
    const badRes = await postMcp(gateway, workerSessions[0]!.token, {
      jsonrpc: "2.0",
      id: 400,
      method: "tools/call",
      params: { name: "anna_post_update", arguments: { summary: "" } },
    });
    const badJson = (await badRes.json()) as { result: { isError?: boolean } };
    expect(badJson.result.isError).toBe(true);
  });

  test("P1-2 & P1-3 & P1-4: slim toProjectSummary, bounded system.hello snapshot, SQLite cache_size=-512 & json_each", async () => {
    const env = await createTestDaemon();
    const repoParent = createTempDir("anna-t93-repo-");
    const repoDir = await createTestGitRepo(repoParent, "slim-proj");
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      // P1-4: PRAGMA cache_size = -512 & safe shrinkMemory / incrementalVacuum
      const cacheRow = env.daemon.sqlite.db.query("PRAGMA cache_size").get() as { cache_size: number };
      expect(cacheRow.cache_size).toBe(-512);
      env.daemon.sqlite.shrinkMemory();
      env.daemon.sqlite.incrementalVacuum(64);

      const created = await client.call("project.create", { name: "SlimProj", rootPath: repoDir });
      const projectId = created.project.id;

      // Seed 1 active worker + 12 historical (merged / archived / discarded) workers
      const activeSa = env.daemon.repos.subAgents.create({
        projectId,
        code: "ACTIVE-1",
        taskTitle: "Active work",
        taskSpecMd: "spec",
        worktreePath: repoDir,
        branch: "wt/active-1",
        baseCommit: "abc",
        portOffset: 100,
        cliDriver: "antigravity",
        transportMode: "acp",
        rawLogPath: join(repoDir, "a.jsonl"),
      });
      env.daemon.repos.subAgents.update(activeSa.id, { status: "running" });

      for (let i = 0; i < 12; i++) {
        const hist = env.daemon.repos.subAgents.create({
          projectId,
          code: `HIST-${i}`,
          taskTitle: `Historical ${i}`,
          taskSpecMd: "x".repeat(2048),
          worktreePath: repoDir,
          branch: `wt/hist-${i}`,
          baseCommit: "abc",
          portOffset: 200 + i,
          cliDriver: "antigravity",
          transportMode: "acp",
          rawLogPath: join(repoDir, `h${i}.jsonl`),
        });
        env.daemon.repos.subAgents.update(hist.id, {
          status: i % 3 === 0 ? "ok" : i % 3 === 1 ? "discarded" : "archived",
          merged: i % 3 === 0,
          archivedAt: Date.now() - i * 1000,
        });
      }

      // P1-2: default toProjectSummary excludes historical workers (only active worker included)
      const projRec = env.daemon.repos.projects.getById(projectId)!;
      const summary = env.daemon.projectService.toProjectSummary(projRec);
      expect(summary.subAgents.map((s) => s.id)).toEqual([activeSa.id]);

      // `project.get` (detail) still loads historical non-archived workers on demand
      const detail = await client.call("project.get", { projectId });
      expect(detail.project.subAgents.length).toBeGreaterThan(1);

      // P1-3a: seed 3 active/unreleased task cards + 45 released/archived historical cards
      for (let i = 1; i <= 45; i++) {
        env.daemon.repos.taskCards.create({
          projectId,
          seq: i,
          code: `C-${String(i).padStart(3, "0")}`,
          workerCode: "HIST",
          title: `Historical card ${i}`,
          status: i % 2 === 0 ? "released" : "archived",
        });
      }
      for (let i = 46; i <= 48; i++) {
        env.daemon.repos.taskCards.create({
          projectId,
          seq: i,
          code: `C-${String(i).padStart(3, "0")}`,
          workerCode: "ACTIVE-1",
          title: `Active card ${i}`,
          status: i === 48 ? "merged_unreleased" : "running",
        });
      }

      // P1-3b: seed ANNA message with heavy meta.trace
      const msg = env.daemon.repos.messages.create({
        seqId: env.daemon.journal.getLatestSeqId() + 1,
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd: "All done",
        meta: {
          traceTurnId: "turn-trace-93",
          cli: "antigravity",
          trace: [
            { id: "s1", turnId: "turn-trace-93", ts: 1, kind: "thought", title: "Thinking", detail: "d".repeat(4000) },
            { id: "s2", turnId: "turn-trace-93", ts: 2, kind: "tool", title: "Tool", args: "a".repeat(4000), result: "r".repeat(4000), status: "ok" },
          ],
        },
      });
      const stripped = stripSnapshotMessageTrace(msg);
      expect(stripped.meta?.trace).toBeUndefined();
      expect(stripped.meta?.traceTurnId).toBe("turn-trace-93");
      expect(stripped.meta?.traceStepCount).toBe(2);
      expect(stripped.meta?.traceToolCount).toBe(1);

      const hello = await client.call("system.hello", {
        clientName: "anna-desktop-nsh",
        clientVersion: "1.0.0",
        lastSeqId: 0,
      });
      expect(hello.syncMode).toBe("full_snapshot");
      // 3 active/unreleased + 30 newest historical = 33 (NOT all 48)
      const cards = hello.snapshot!.taskCards ?? [];
      expect(cards.length).toBe(33);
      expect(cards.filter((c) => c.status === "running" || c.status === "merged_unreleased").length).toBe(3);

      // `taskCard.list` still returns all 48 cards on demand
      const allCards = await client.call("taskCard.list", { projectId, limit: 100 });
      expect(allCards.cards.length).toBe(48);

      // `recentAnnaMessages` stripped heavy meta.trace while keeping traceTurnId + counts
      const snapMsg = hello.snapshot!.recentAnnaMessages.find((m) => m.id === msg.id)!;
      expect(snapMsg.meta?.trace).toBeUndefined();
      expect(snapMsg.meta?.traceTurnId).toBe("turn-trace-93");
      expect(snapMsg.meta?.traceStepCount).toBe(2);
      expect(snapMsg.meta?.traceToolCount).toBe(1);

      // P1-4: json_each in MessageRepo.listRecentByProject works across variable senderKinds arity
      env.daemon.repos.messages.create({
        seqId: env.daemon.journal.getLatestSeqId() + 2,
        channel: "project",
        projectId,
        senderKind: "human",
        senderName: "VILLA",
        contentMd: "hello proj",
      });
      const recent1 = env.daemon.repos.messages.listRecentByProject([projectId], 5, ["human"]);
      const recent2 = env.daemon.repos.messages.listRecentByProject([projectId], 5, ["human", "anna", "worker"], {
        includeHandoffCards: true,
      });
      expect(recent1[projectId]?.length).toBe(1);
      expect(recent2[projectId]?.length).toBe(1);
    } finally {
      await client.close();
      await env.cleanup();
      rmSync(repoParent, { recursive: true, force: true });
    }
  }, 60_000);

  test("Orphan guard: CLI/env parent PID parsing, watchdog unit test, and real annad auto-exit when parent dies", async () => {
    expect(parseDaemonCliArgs(["--parent-pid", "4242"]).parentPid).toBe(4242);
    expect(parseDaemonCliArgs(["--parent-pid=9876"]).parentPid).toBe(9876);
    expect(parseDaemonCliArgs(["--parent-pid=abc"]).parentPid).toBeNull();

    expect(resolveWatchedParentPid(1234, { ANNA_PARENT_PID: "5678" }, 9999)).toBe(1234);
    expect(resolveWatchedParentPid(null, { ANNA_PARENT_PID: "5678" }, 9999)).toBe(5678);
    expect(resolveWatchedParentPid(9999, {}, 9999)).toBeNull(); // refuses watching self
    expect(resolveWatchedParentPid(null, { ANNA_PARENT_PID: "not-a-pid" }, 9999)).toBeNull();

    // Unit test watchdog fires exactly once when parent dies
    let alive = true;
    const exits: number[] = [];
    const stop = startParentProcessWatchdog({
      parentPid: 7777,
      intervalMs: 100,
      isPidAlive: () => alive,
      onParentExit: (ppid) => exits.push(ppid),
    });
    await Bun.sleep(160);
    expect(exits).toEqual([]);
    alive = false;
    await Bun.sleep(220);
    expect(exits).toEqual([7777]);
    await Bun.sleep(180);
    expect(exits).toEqual([7777]); // idempotent: never fires twice
    stop();

    // Real subprocess E2E: short-lived parent exits -> annad gracefully shuts down and removes daemon.json & lock
    const tempRoot = createTempDir("anna-t93-orphan-");
    const annaHome = join(tempRoot, ".anna");
    const entry = resolve(import.meta.dir, "../src/index.ts");
    const port = 58119 + Math.floor(Math.random() * 300);
    const daemonJson = join(annaHome, "daemon.json");
    const lockPath = join(annaHome, "annad.lock");

    // Spawn a real dummy parent process that stays alive until we kill it
    const dummyParent = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], {
      stdout: "ignore",
      stderr: "ignore",
    });
    const daemonProc = Bun.spawn(
      [process.execPath, "--smol", "run", entry, "--parent-pid", String(dummyParent.pid)],
      {
        env: {
          ...withDaemonSafeAEnv(process.env),
          ANNA_HOME: annaHome,
          ANNA_PORT: String(port),
        },
        stdout: "ignore",
        stderr: "ignore",
      },
    );

    const waitFor = async (cond: () => boolean, ms: number) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (cond()) return true;
        await Bun.sleep(100);
      }
      return cond();
    };

    try {
      expect(await waitFor(() => readDiscoveryFile(daemonJson)?.pid === daemonProc.pid, 20_000)).toBe(true);
      expect(readInstanceLock(lockPath)?.pid).toBe(daemonProc.pid);

      // Kill the parent process -> daemon's 5s watchdog must gracefully shut down annad!
      dummyParent.kill(9);
      await dummyParent.exited;

      const exitCode = await Promise.race([
        daemonProc.exited,
        Bun.sleep(15_000).then(() => -999),
      ]);
      expect(exitCode).toBe(0);
      expect(existsSync(daemonJson)).toBe(false);
      expect(existsSync(lockPath)).toBe(false);
    } finally {
      try {
        dummyParent.kill(9);
      } catch {
        // already dead
      }
      try {
        daemonProc.kill(9);
      } catch {
        // already exited
      }
      await Bun.sleep(200);
      rmSync(tempRoot, { recursive: true, force: true });
    }
  }, 45_000);
});
