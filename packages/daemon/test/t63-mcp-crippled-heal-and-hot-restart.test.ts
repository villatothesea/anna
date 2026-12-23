import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AnnaDaemon } from "../src/daemon.ts";
import { AcpStdioDriver } from "../src/harness/acp-driver.ts";
import { ContractFixtureCliDriver } from "../src/harness/driver-factory.ts";
import type { AgentTurnEvent, AgentTurnRequest } from "../src/harness/driver.interface.ts";
import { mcpLeaseFactory } from "../src/orchestrator/continuity.ts";
import { createTempDir, createTestDaemon, createTestGitRepo } from "./helpers.ts";

const tempDirs: string[] = [];
afterAll(() => {
  for (const dir of tempDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore Windows cleanup race
    }
  }
});

const CRIPPLED_THEN_HEALTHY_ACP_AGENT = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const spawnCounterFile = process.env.FAKE_SPAWN_COUNTER_FILE;
const mode = process.env.FAKE_ACP_MODE || "crippled_first";
let spawnIndex = 1;
if (spawnCounterFile) {
  const prev = existsSync(spawnCounterFile) ? Number(readFileSync(spawnCounterFile, "utf8").trim() || "0") : 0;
  spawnIndex = prev + 1;
  writeFileSync(spawnCounterFile, String(spawnIndex), "utf8");
}

let mcpEntry = null;
let promptCount = 0;

function isCrippledSpawn() {
  return (mode === "crippled_first" && spawnIndex === 1) || (mode === "crippled_twice" && spawnIndex <= 2);
}

function send(obj) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
}

async function performMcpHandshake() {
  if (!mcpEntry || !mcpEntry.url) return;
  const auth = (mcpEntry.headers || []).find((h) => h.name.toLowerCase() === "authorization");
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    ...(auth ? { Authorization: auth.value } : {}),
  };
  await fetch(mcpEntry.url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "fake-agy-acp", version: "1.5.0" },
      },
    }),
  });
  await fetch(mcpEntry.url, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
  });
}

async function handle(msg) {
  if (msg.id === undefined || !msg.method) return;
  switch (msg.method) {
    case "initialize":
      return send({
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } },
        },
      });
    case "session/new": {
      mcpEntry = (msg.params.mcpServers || [])[0] || null;
      const shouldHandshake = !isCrippledSpawn();
      if (shouldHandshake) {
        await performMcpHandshake();
      }
      return send({
        id: msg.id,
        result: { sessionId: "sid-spawn-" + spawnIndex, configOptions: [] },
      });
    }
    case "session/load": {
      mcpEntry = (msg.params.mcpServers || [])[0] || null;
      const shouldHandshake = !isCrippledSpawn();
      if (shouldHandshake) {
        await performMcpHandshake();
      }
      return send({ id: msg.id, result: { configOptions: [] } });
    }
    case "session/prompt": {
      promptCount += 1;
      const sid = msg.params.sessionId;
      if (mode === "broken_tool_second_turn" && spawnIndex === 1 && promptCount === 2) {
        send({
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "tc-broken-1",
              title: "MCP Tool anna_read_context",
              status: "in_progress",
            },
          },
        });
        send({
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "tc-broken-1",
              title: "MCP Tool anna_read_context",
              status: "failed",
              rawOutput: "EPIPE: broken pipe, write to MCP server 'anna' disconnected",
              content: [
                {
                  type: "content",
                  content: {
                    type: "text",
                    text: "EPIPE: broken pipe, write to MCP server 'anna' disconnected",
                  },
                },
              ],
            },
          },
        });
        return send({ id: msg.id, result: { stopReason: "end_turn" } });
      }
      if (mode === "call_mcp_tool_unknown" && spawnIndex === 1) {
        send({
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "tc-unknown-1",
              title: "call_mcp_tool",
              status: "failed",
              rawOutput: 'Error: Unknown Tool: "call_mcp_tool"',
            },
          },
        });
        return send({ id: msg.id, result: { stopReason: "end_turn" } });
      }
      if (mode === "exit_immediately_epipe") {
        process.exit(1);
      }
      const text =
        isCrippledSpawn()
          ? "CRIPPLED_APOLOGY_NO_ANNA_TOOLS"
          : "HEALTHY_REPLY_SPAWN_" + spawnIndex + "_TURN_" + promptCount;
      send({
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text },
          },
        },
      });
      return send({ id: msg.id, result: { stopReason: "end_turn" } });
    }
    default:
      return send({ id: msg.id, error: { code: -32601, message: "unsupported" } });
  }
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (line) void handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));
`;

describe("T63: MCP Streamable HTTP 405 compliance, crippled ACP session self-heal & Strategy A hot restart", () => {
  test("T63.1 McpGateway returns 405 on stateless GET/DELETE (preventing 0-byte SSE disconnect storm) and tracks session telemetry", async () => {
    const env = await createTestDaemon();
    try {
      const gw = env.daemon.mcpGateway;
      const session = gw.issueSessionToken({ roleScope: "anna" });

      // Unauthorized GET still rejected with 401
      const unauthGet = await fetch(`${env.httpUrl}/mcp`, { method: "GET" });
      expect(unauthGet.status).toBe(401);

      // Authenticated GET / DELETE return 405 (Allow: POST) per MCP Streamable HTTP stateless spec
      const getRes = await fetch(`${env.httpUrl}/mcp`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${session.token}`,
          Accept: "text/event-stream",
        },
      });
      expect(getRes.status).toBe(405);
      expect(getRes.headers.get("allow")).toBe("POST");

      const delRes = await fetch(`${env.httpUrl}/mcp`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${session.token}` },
      });
      expect(delRes.status).toBe(405);

      // POST initialize + tools/list updates session & gateway telemetry
      const initRes = await fetch(`${env.httpUrl}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "t63-client", version: "1.0.0" },
          },
        }),
      });
      expect(initRes.status).toBe(200);

      const listRes = await fetch(`${env.httpUrl}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      });
      expect(listRes.status).toBe(200);

      const tracked = gw.getSession(session.token);
      expect(tracked).not.toBeNull();
      expect(tracked!.requestsCount).toBe(2);
      expect(tracked!.initializedAt).not.toBeNull();
      expect(tracked!.toolsListedAt).not.toBeNull();

      const health = gw.getHealthSummary();
      expect(health.healthy).toBe(true);
      expect(health.toolsCount).toBe(42);
      expect(health.handshakedSessions).toBeGreaterThanOrEqual(1);
      expect(health.totalRequests).toBeGreaterThanOrEqual(2);
    } finally {
      await env.cleanup();
    }
  });

  test("T63.2 AcpStdioDriver detects crippled tool-less ACP sessions, evicts & self-heals without reusing broken sessions or leaking EPIPE unhandledRejection", async () => {
    const env = await createTestDaemon();
    const dir = createTempDir("anna-t63-acp-");
    tempDirs.push(dir);
    const scriptPath = join(dir, "fake-acp.ts");
    writeFileSync(scriptPath, CRIPPLED_THEN_HEALTHY_ACP_AGENT, "utf8");

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    const driver = new AcpStdioDriver({ maxReconnectAttempts: 2, reconnectBackoffMs: [10, 20] });
    try {
      const counterFile1 = join(dir, "counter-1.txt");
      const perTurn1 = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });
      const events1: AgentTurnEvent[] = [];

      const makeBaseReq = (
        over: Partial<AgentTurnRequest> & { prompt: string; counterFile: string; mode: string },
      ): AgentTurnRequest => {
        const { prompt, counterFile, mode, ...restOver } = over;
        return {
          cli: "antigravity",
          executablePath: process.execPath,
          cwd: dir,
          prompt,
          permissionMode: "bypass",
          mcpUrl: `${env.httpUrl}/mcp?st=${perTurn1.token}`,
          mcpSessionToken: perTurn1.token,
          requireMcpHandshake: true,
          sessionScopeKey: "anna:global",
          mcpSessionLease: mcpLeaseFactory(env.daemon.mcpGateway, { roleScope: "anna" }),
          env: {
            ...(process.env as Record<string, string>),
            FAKE_SPAWN_COUNTER_FILE: counterFile,
            FAKE_ACP_MODE: mode,
          },
          rawLogPath: join(dir, "acp.jsonl"),
          processGuardKey: "t63:acp",
          paths: env.daemon.paths,
          processRegistry: env.daemon.processRegistry,
          onEvent: (e) => events1.push(e),
          ...restOver,
        };
      };

      // 1. Spawn #1 fails to connect to McpGateway -> evicted & transparently self-healed on Spawn #2!
      const res1 = await driver.runAcpTurn(
        makeBaseReq({
          prompt: "Check projects",
          counterFile: counterFile1,
          mode: "crippled_first",
        }),
        [scriptPath],
      );
      expect(res1.exitCode).toBe(0);
      expect(res1.text).toBe("HEALTHY_REPLY_SPAWN_2_TURN_1");
      expect(res1.text).not.toContain("CRIPPLED_APOLOGY_NO_ANNA_TOOLS");
      // Heal path: fresh process + `session/load` of the persisted sid (conversation kept) — no new session.
      expect(res1.externalSid).toBe("sid-spawn-1");
      expect(driver.pool.countHealthy()).toBe(1);

      // 2. Revoking the warm lease forces automatic eviction & fresh respawn on next turn (never 401 crippled reuse)
      const warmEntry = driver.pool.list()[0]!;
      expect(warmEntry.agent.lease).not.toBeNull();
      env.daemon.mcpGateway.revokeSessionToken(warmEntry.agent.lease!.token);
      expect(driver.pool.countHealthy()).toBe(0);

      const res2 = await driver.runAcpTurn(
        makeBaseReq({
          prompt: "Turn after lease revocation",
          externalSid: res1.externalSid,
          counterFile: counterFile1,
          mode: "crippled_first",
        }),
        [scriptPath],
      );
      expect(res2.exitCode).toBe(0);
      expect(res2.text).toBe("HEALTHY_REPLY_SPAWN_3_TURN_1");

      // 3. Mid-turn broken anna_* MCP tool (EPIPE / disconnected) evicts the broken warm process & heals
      const counterFile2 = join(dir, "counter-2.txt");
      const driver2 = new AcpStdioDriver({ maxReconnectAttempts: 2, reconnectBackoffMs: [10, 20] });
      try {
        const firstWarm = await driver2.runAcpTurn(
          makeBaseReq({
            prompt: "Warm turn 1",
            counterFile: counterFile2,
            mode: "broken_tool_second_turn",
            sessionScopeKey: "sub_agent:w1",
          }),
          [scriptPath],
        );
        expect(firstWarm.exitCode).toBe(0);
        expect(firstWarm.text).toBe("HEALTHY_REPLY_SPAWN_1_TURN_1");

        // Turn 2 on warm process hits broken anna_read_context EPIPE -> evicts Spawn #1 and heals on Spawn #2!
        const secondHealed = await driver2.runAcpTurn(
          makeBaseReq({
            prompt: "Warm turn 2 triggers MCP EPIPE",
            externalSid: firstWarm.externalSid,
            counterFile: counterFile2,
            mode: "broken_tool_second_turn",
            sessionScopeKey: "sub_agent:w1",
          }),
          [scriptPath],
        );
        expect(secondHealed.exitCode).toBe(0);
        expect(secondHealed.text).toBe("HEALTHY_REPLY_SPAWN_2_TURN_1");
      } finally {
        await driver2.shutdown();
      }

      // 3b. MCP still missing after the `session/load` heal → escalate to a clean `session/new`.
      const twiceRes = await driver.runAcpTurn(
        makeBaseReq({
          prompt: "Crippled twice",
          counterFile: join(dir, "counter-twice.txt"),
          mode: "crippled_twice",
          sessionScopeKey: "sub_agent:twice",
        }),
        [scriptPath],
      );
      expect(twiceRes.exitCode).toBe(0);
      expect(twiceRes.text).toBe("HEALTHY_REPLY_SPAWN_3_TURN_1");
      expect(twiceRes.externalSid).toBe("sid-spawn-3");

      // 3c. agy `unknown tool: "call_mcp_tool"` (ANNA server not re-attached) → evict + heal via session/load.
      const unknownRes = await driver.runAcpTurn(
        makeBaseReq({
          prompt: "Call ANNA tool",
          counterFile: join(dir, "counter-unknown.txt"),
          mode: "call_mcp_tool_unknown",
          sessionScopeKey: "sub_agent:unknown",
        }),
        [scriptPath],
      );
      expect(unknownRes.exitCode).toBe(0);
      expect(unknownRes.text).toBe("HEALTHY_REPLY_SPAWN_2_TURN_1");
      expect(unknownRes.externalSid).toBe("sid-spawn-1");

      // 4. Immediate child exit during stdin write never leaks unhandledRejection (EPIPE)
      const counterFile3 = join(dir, "counter-3.txt");
      const epipeRes = await driver.runAcpTurn(
        makeBaseReq({
          prompt: "Trigger immediate exit",
          counterFile: counterFile3,
          mode: "exit_immediately_epipe",
          sessionScopeKey: "sub_agent:epipe",
        }),
        [scriptPath],
      );
      expect(epipeRes.exitCode).not.toBe(0);
      await Bun.sleep(100);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      await driver.shutdown();
      await env.cleanup();
    }
  }, 40_000);

  test("T63.3 Strategy A system.hotRestart: guards N>0 running Workers, gracefully interrupts to waiting (settled checklist), reboots cleanly without auto-firing when Worker auto-resume is opted out, and supports 1-click resume", async () => {
    const tempRoot = createTempDir("anna-t63-hotrestart-");
    tempDirs.push(tempRoot);
    const annaHome = join(tempRoot, ".anna");
    const repoPath = await createTestGitRepo(tempRoot, "proj-alpha", {
      "src/index.ts": "export const ok = true;\n",
    });

    let hotRestartTriggered = false;
    let resolveHotRestartStopped: (() => void) | null = null;
    const hotRestartStoppedPromise = new Promise<void>((resolve) => {
      resolveHotRestartStopped = resolve;
    });

    const daemon1 = new AnnaDaemon({
      annaHome,
      port: 0,
      writeDiscoveryFile: true,
      startBackgroundTimers: false,
      startupRecoveryOptions: { enabled: true },
      onHotRestart: async () => {
        hotRestartTriggered = true;
        await daemon1.stop();
        resolveHotRestartStopped?.();
      },
    });

    let workerStartedResolve: (() => void) | null = null;
    const workerStartedPromise = new Promise<void>((resolve) => {
      workerStartedResolve = resolve;
    });

    // Fixture driver that stays running until aborted by Strategy A hot restart
    for (const cli of ["claude", "codex", "opencode", "antigravity"] as const) {
      daemon1.driverFactory.setDriverOverride(
        cli,
        new ContractFixtureCliDriver(cli, async (req) => {
          const sid = req.externalSid ?? "worker-sid-keep-1";
          req.onEvent({ type: "session_id", sessionId: sid });
          req.onEvent({ type: "delta", text: "正在修改代码..." });
          workerStartedResolve?.();
          await new Promise<void>((resolve) => {
            if (req.signal?.aborted) return resolve();
            req.signal?.addEventListener("abort", () => resolve(), { once: true });
          });
          return {
            text: "正在修改代码...",
            externalSid: sid,
            costUsd: 0.001,
            exitCode: 130,
            aborted: true,
          };
        }),
      );
    }

    const info1 = daemon1.start();
    const proj = await daemon1.projectService.createProject({
      name: "Alpha Service",
      rootPath: repoPath,
    });
    const spawned = await daemon1.lifecycleService.spawnSubAgent({
      projectId: proj.id,
      code: "HOT-WORKER-1",
      taskTitle: "实现热重启无损状态保存",
      specMd: "请实现核心热重启逻辑并在完成后交接。",
      checklist: [{ title: "实现核心逻辑" }, { title: "补充测试" }],
      autoStart: true,
    });
    await workerStartedPromise;

    // Advance first checklist item to `running` to verify zombie-running settlement on Strategy A interrupt
    daemon1.repos.subAgents.updateChecklist(
      spawned.id,
      spawned.checklist!.map((c, idx) => (idx === 0 ? { ...c, status: "running" } : c)),
    );

    // 1. system.status reflects 1 running Worker, MCP health, and endpoints
    const st1 = daemon1.getDetailedSystemStatus();
    expect(st1.pid).toBe(process.pid);
    expect(st1.port).toBe(info1.port);
    expect(st1.mcpHealthy).toBe(true);
    expect(st1.mcpToolsCount).toBe(42);
    expect(st1.runningWorkersCount).toBe(1);
    expect(st1.runningWorkers?.[0]?.code).toBe("HOT-WORKER-1");

    // 2. Unconfirmed system.hotRestart when N > 0 returns confirmation_required without stopping
    const unconfirmed = await daemon1.requestHotRestart({ confirmInterruptRunning: false });
    expect(unconfirmed.status).toBe("confirmation_required");
    expect(unconfirmed.runningWorkersCount).toBe(1);
    expect(unconfirmed.runningWorkers[0]?.id).toBe(spawned.id);
    expect(hotRestartTriggered).toBe(false);
    expect(daemon1.repos.subAgents.getById(spawned.id)?.status).toBe("running");

    // 3. Confirmed system.hotRestart gracefully aborts Worker, marks waiting + interruptedAt, and stops daemon1
    const confirmed = await daemon1.requestHotRestart({ confirmInterruptRunning: true });
    expect(confirmed.status).toBe("restarting");
    expect(confirmed.runningWorkersCount).toBe(1);
    expect(confirmed.interruptedWorkersCount).toBe(1);
    expect(confirmed.interruptedWorkerIds).toEqual([spawned.id]);

    await hotRestartStoppedPromise;
    expect(hotRestartTriggered).toBe(true);
    expect(existsSync(daemon1.paths.daemonJsonPath)).toBe(false);

    // 4. Successor daemon2 boots on the same annaHome & port (with StartupRecovery enabled!).
    //    C-028 interrupted-Worker auto-resume is opted out here to exercise the manual 1-click path
    //    (default auto in-place resume is covered by t89-c028-restart-auto-resume-workers.test.ts).
    const resumedPrompts: Array<{ prompt: string; externalSid: string | null | undefined }> = [];
    const daemon2 = new AnnaDaemon({
      annaHome,
      port: info1.port,
      writeDiscoveryFile: true,
      startBackgroundTimers: false,
      startupRecoveryOptions: { enabled: true, autoResumeWorkers: false },
    });
    for (const cli of ["claude", "codex", "opencode", "antigravity"] as const) {
      daemon2.driverFactory.setDriverOverride(
        cli,
        new ContractFixtureCliDriver(cli, async (req) => {
          resumedPrompts.push({ prompt: req.prompt, externalSid: req.externalSid });
          return {
            text: "已从中断处无缝续跑完成！",
            externalSid: req.externalSid ?? "worker-sid-keep-1",
            costUsd: 0.002,
            exitCode: 0,
            aborted: false,
          };
        }),
      );
    }

    try {
      daemon2.start();
      await daemon2.waitForStartupRecovery();

      // With auto-resume opted out, the Worker stays `waiting` (interruptedByRestart = true), not auto-fired.
      const afterBoot = daemon2.repos.subAgents.getById(spawned.id)!;
      expect(afterBoot.status).toBe("waiting");
      expect(afterBoot.interruptedByRestart).toBe(true);
      expect(afterBoot.interruptedAt).toBeGreaterThan(0);
      expect(afterBoot.externalSid).toBe("worker-sid-keep-1");
      // Running checklist item was cleanly settled (no zombie `running` item!)
      expect(afterBoot.checklist?.every((c) => c.status !== "running")).toBe(true);
      expect(resumedPrompts.length).toBe(0);

      const st2 = daemon2.getDetailedSystemStatus();
      expect(st2.runningWorkersCount).toBe(0);
      expect(st2.interruptedWorkersCount).toBe(1);
      expect(st2.interruptedWorkers?.[0]?.id).toBe(spawned.id);

      // 5. One-click resume (`system.resumeInterruptedWorkers`) resumes with preserved sid & original prompt!
      const resumeRes = await daemon2.resumeInterruptedWorkers();
      expect(resumeRes.resumedCount).toBe(1);
      expect(resumeRes.resumedWorkerIds).toEqual([spawned.id]);

      const deadline = Date.now() + 5_000;
      while (resumedPrompts.length === 0 && Date.now() < deadline) {
        await Bun.sleep(30);
      }
      expect(resumedPrompts.length).toBe(1);
      expect(resumedPrompts[0]!.externalSid).toBe("worker-sid-keep-1");
      expect(resumedPrompts[0]!.prompt).toContain("请实现核心热重启逻辑并在完成后交接。");

      // Once resumed, interrupted flag is cleared
      await Bun.sleep(80);
      const afterResume = daemon2.repos.subAgents.getById(spawned.id)!;
      expect(afterResume.interruptedAt).toBeNull();
      expect(afterResume.interruptedByRestart).toBe(false);
    } finally {
      await daemon2.stop();
    }
  }, 40_000);
});
