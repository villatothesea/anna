import { describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveAnnaPaths } from "../src/config/paths.ts";
import { AcpStdioDriver } from "../src/harness/acp-driver.ts";
import { ClaudeCliDriver } from "../src/harness/claude-driver.ts";
import { CodexCliDriver } from "../src/harness/codex-driver.ts";
import type { AgentTurnRequest } from "../src/harness/driver.interface.ts";
import { awaitProcessExitAndDrain } from "../src/harness/process-exit-drain.ts";
import { AcpTraceExtractor, isTerminalToolStatus } from "../src/harness/trace-extract.ts";
import { ProcessTreeRegistry, Win32ProcessTreeGuard } from "../src/harness/win32-job.ts";
import {
  classifyWorkerInactivity,
  resolveInactivityPolicy,
  StallDetector,
} from "../src/orchestrator/stall-detector.ts";
import { createTempDir, createTestDaemon } from "./helpers.ts";

describe("T76: Driver stall vs true deadlock fixes, post-result drain, ACP handoff grace & Win32 JobObject probe", () => {
  test("T76.1: unified isTerminalToolStatus handles all 5 terminal statuses and AcpTraceExtractor never leaks running tools", () => {
    for (const s of ["completed", "failed", "cancelled", "error", "ok", "COMPLETED", " cancelled "]) {
      expect(isTerminalToolStatus(s)).toBe(true);
    }
    for (const s of ["pending", "in_progress", "running", ""]) {
      expect(isTerminalToolStatus(s)).toBe(false);
    }

    let now = 1000;
    const ex = new AcpTraceExtractor(() => now);
    // Initial tool_call already terminal → immediately finalized (never left running)
    const initDone = ex.handle({
      sessionUpdate: "tool_call",
      toolCallId: "tc-instant-ok",
      title: "fast_tool",
      status: "ok",
    });
    expect(initDone).toHaveLength(1);
    expect(initDone[0]?.status).toBe("ok");

    // Normal start then cancelled / error terminal updates
    const start1 = ex.handle({
      sessionUpdate: "tool_call",
      toolCallId: "tc-cancel",
      title: "run_cmd",
      status: "in_progress",
    });
    expect(start1[0]?.status).toBe("running");
    now += 250;
    const end1 = ex.handle({
      sessionUpdate: "tool_call_update",
      toolCallId: "tc-cancel",
      status: "cancelled",
    });
    expect(end1).toHaveLength(1);
    expect(end1[0]?.status).toBe("error");
    expect(end1[0]?.durationMs).toBe(250);

    // Unclosed running tool is forcibly finalized on flush()
    ex.handle({
      sessionUpdate: "tool_call",
      toolCallId: "tc-dangling",
      title: "dangling_tool",
      status: "in_progress",
    });
    now += 500;
    const flushed = ex.flush();
    expect(flushed.some((s) => s.id === "tc-dangling" && s.status === "ok")).toBe(true);
  });

  test("T76.2: Stream-JSON post-result bounded drain settles Claude & Codex cleanly when child/pipe hangs", async () => {
    let cleanupCalled = false;
    let resolveTerminal!: () => void;
    const terminalSignal = new Promise<void>((r) => {
      resolveTerminal = r;
    });
    setTimeout(() => resolveTerminal(), 20);
    const drainRes = await awaitProcessExitAndDrain({
      exited: new Promise<number>(() => {}), // never exits on its own
      stdoutDone: new Promise<void>(() => {}),
      stderrStream: null,
      terminalSignal,
      postResultDrainGraceMs: 60,
      onResultDrainTimeout: () => {
        cleanupCalled = true;
      },
    });
    expect(drainRes.exitCode).toBe(0);
    expect(drainRes.resultDrainTimedOut).toBe(true);
    expect(cleanupCalled).toBe(true);

    // End-to-end ClaudeCliDriver & CodexCliDriver with fake scripts that emit result/turn.completed and stay alive
    const tmp = createTempDir("anna-t76-stream-drain-");
    const prevEnv = process.env.ANNA_STREAM_RESULT_DRAIN_MS;
    process.env.ANNA_STREAM_RESULT_DRAIN_MS = "120";
    const registry = new ProcessTreeRegistry();
    try {
      const fakeClaude = join(tmp, "fake-claude.mjs");
      writeFileSync(
        fakeClaude,
        `
        console.log(JSON.stringify({ type: "system", session_id: "cl-sid-1" }));
        console.log(JSON.stringify({ type: "assistant", message: { id: "m1", content: [{ type: "text", text: "Claude done" }] } }));
        console.log(JSON.stringify({ type: "result", is_error: false, result: "Claude done", stop_reason: "end_turn" }));
        setInterval(() => {}, 10000);
        `,
        "utf8",
      );
      const claudeCmd = join(tmp, "fake-claude.cmd");
      writeFileSync(claudeCmd, `@echo off\r\n"${process.execPath}" "${fakeClaude}"\r\n`, "utf8");

      const claudeDriver = new ClaudeCliDriver();
      const clRes = await claudeDriver.runTurn({
        cli: "claude",
        executablePath: process.platform === "win32" ? claudeCmd : process.execPath,
        cwd: tmp,
        prompt: "hi",
        env: { ...process.env } as Record<string, string>,
        rawLogPath: join(tmp, "cl.jsonl"),
        processGuardKey: "t76-cl",
        paths: resolveAnnaPaths(join(tmp, ".anna")),
        processRegistry: registry,
        onEvent: () => {},
      });
      expect(clRes.exitCode).toBe(0);
      expect(clRes.text).toContain("Claude done");

      const fakeCodex = join(tmp, "fake-codex.mjs");
      writeFileSync(
        fakeCodex,
        `
        console.log(JSON.stringify({ type: "thread.started", thread_id: "cx-sid-1" }));
        console.log(JSON.stringify({ type: "item.completed", item: { id: "i1", type: "agent_message", text: "Codex done" } }));
        console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 10, output_tokens: 5 } }));
        setInterval(() => {}, 10000);
        `,
        "utf8",
      );
      const codexCmd = join(tmp, "fake-codex.cmd");
      writeFileSync(codexCmd, `@echo off\r\n"${process.execPath}" "${fakeCodex}"\r\n`, "utf8");

      const codexDriver = new CodexCliDriver();
      const cxRes = await codexDriver.runTurn({
        cli: "codex",
        executablePath: process.platform === "win32" ? codexCmd : process.execPath,
        cwd: tmp,
        prompt: "hi",
        env: { ...process.env } as Record<string, string>,
        rawLogPath: join(tmp, "cx.jsonl"),
        processGuardKey: "t76-cx",
        paths: resolveAnnaPaths(join(tmp, ".anna")),
        processRegistry: registry,
        onEvent: () => {},
      });
      expect(cxRes.exitCode).toBe(0);
      expect(cxRes.text).toContain("Codex done");
    } finally {
      if (prevEnv === undefined) delete process.env.ANNA_STREAM_RESULT_DRAIN_MS;
      else process.env.ANNA_STREAM_RESULT_DRAIN_MS = prevEnv;
      await registry.killAll();
      try {
        rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        // ignore transient Windows handle release delay
      }
    }
  });

  test("T76.3: ACP post-handoff gentle close triggers ONLY when handoff submitted + no active ANNA MCP tool + usage_update silence", async () => {
    const tmp = createTempDir("anna-t76-acp-handoff-");
    const agentPath = join(tmp, "fake-acp-handoff.mjs");
    writeFileSync(
      agentPath,
      `
      let buf = "";
      let sawCancel = false;
      const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
      function handle(msg) {
        if (!msg.method) return;
        if (msg.method === "session/cancel") { sawCancel = true; return; }
        if (msg.id === undefined) return;
        if (msg.method === "initialize") {
          return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
        }
        if (msg.method === "session/new") {
          return send({ id: msg.id, result: { sessionId: "acp-handoff-sid-1" } });
        }
        if (msg.method === "session/prompt") {
          const sid = msg.params.sessionId;
          send({
            method: "session/update",
            params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "已提交交接" } } },
          });
          send({
            method: "session/update",
            params: { sessionId: sid, update: { sessionUpdate: "usage_update", used: 12000, size: 200000 } },
          });
          // Deliberately never replies to session/prompt (simulates leaked end_turn after handoff)
        }
      }
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (chunk) => {
        buf += chunk;
        let nl;
        while ((nl = buf.indexOf("\\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) { try { handle(JSON.parse(line)); } catch {} }
        }
      });
      `,
      "utf8",
    );

    const registry = new ProcessTreeRegistry();
    const driver = new AcpStdioDriver({ handoffGraceMs: 120 });
    try {
      const req: AgentTurnRequest = {
        cli: "antigravity",
        executablePath: process.execPath,
        cwd: tmp,
        prompt: "finish and handoff",
        env: { ...process.env } as Record<string, string>,
        rawLogPath: join(tmp, "acp.jsonl"),
        processGuardKey: "t76-acp-handoff",
        sessionScopeKey: "sub_agent:t76-handoff",
        paths: resolveAnnaPaths(join(tmp, ".anna")),
        processRegistry: registry,
        hasTurnSubmittedHandoff: () => true,
        onEvent: () => {},
      };
      const res = await driver.runAcpTurn(req, [agentPath]);
      expect(res.exitCode).toBe(0);
      expect(res.aborted).toBe(false);
      expect(res.stopReason).toBe("end_turn");
      expect(res.text).toContain("已提交交接");
      expect(driver.pool.size).toBe(0); // evicted cleanly
    } finally {
      await driver.shutdown();
      await registry.killAll();
      try {
        rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        // ignore transient Windows handle release delay
      }
    }
  });

  test("T76.4: Win32 JobObject accounting probe + Watchdog four-quadrant classification", async () => {
    // Live Win32 JobObject QueryInformationJobObject smoke check on Windows
    if (process.platform === "win32") {
      const guard = new Win32ProcessTreeGuard();
      const child = Bun.spawn([process.execPath, "-e", "let x = 0; for (let i = 0; i < 2e6; i++) x += i; setTimeout(() => {}, 200);"], {
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
      });
      guard.attachPid(child.pid);
      const snap = guard.queryAccounting();
      expect(snap).not.toBeNull();
      expect(snap!.activeProcesses).toBeGreaterThanOrEqual(1);
      expect(snap!.totalCpuTime100ns >= 0n).toBe(true);
      await guard.killTree();
    }

    const policy = resolveInactivityPolicy();

    // Quadrant 1: normal tool wait with active CPU/disk (zeroActivityMs = 0) → silent pass / advise only
    expect(
      classifyWorkerInactivity({
        silentMs: 20 * 60_000,
        hasLiveTurn: true,
        processAlive: true,
        toolInFlight: true,
        activeProcesses: 2,
        zeroActivityMs: 0,
        policy,
      }),
    ).toBe("advise");

    // Quadrant 2: handoff submitted & no active tool, missed end_turn → gentle close
    const q2 = classifyWorkerInactivity({
      silentMs: 40_000,
      hasLiveTurn: true,
      processAlive: true,
      toolInFlight: false,
      handoffSubmitted: true,
      activeProcesses: 1,
      policy,
    });
    expect(typeof q2 === "object" && q2 !== null && q2.kind).toBe("handoff_missed_end_turn");

    // Quadrant 3: 15 min continuous 0 stdout + 0 CPU + 0 disk while toolInFlight → tool_deadlock
    const q3 = classifyWorkerInactivity({
      silentMs: 16 * 60_000,
      hasLiveTurn: true,
      processAlive: true,
      toolInFlight: true,
      activeProcesses: 1,
      zeroActivityMs: 15 * 60_000,
      policy,
    });
    expect(typeof q3 === "object" && q3 !== null && q3.kind).toBe("tool_deadlock");

    // Quadrant 4a: JobObject confirms ActiveProcesses === 0 → 30s fast convergence
    const q4a = classifyWorkerInactivity({
      silentMs: 35_000,
      hasLiveTurn: true,
      processAlive: true,
      toolInFlight: true,
      activeProcesses: 0,
      policy,
    });
    expect(typeof q4a === "object" && q4a !== null && q4a.kind).toBe("process_exited");

    // Quadrant 4b: Idle zombie process 15 min 0 stdout + 0 CPU + 0 disk → zombie_idle self-heal
    const q4b = classifyWorkerInactivity({
      silentMs: 16 * 60_000,
      hasLiveTurn: true,
      processAlive: true,
      toolInFlight: false,
      activeProcesses: 1,
      zeroActivityMs: 15 * 60_000,
      policy,
    });
    expect(typeof q4b === "object" && q4b !== null && q4b.kind).toBe("zombie_idle");

    // StallDetector tracks CPU delta resetting zeroActivitySince
    const env = await createTestDaemon();
    const projDir = createTempDir("anna-t76-proj-");
    try {
      const proj = env.daemon.repos.projects.create({
        name: "T76Proj",
        slug: "t76-proj",
        rootPath: projDir,
        defaultBranch: "main",
        integrationBranch: "main",
        color: "#5E81AC",
        logoPath: null,
        orchestratorCli: "claude",
      });
      const sa = env.daemon.repos.subAgents.create({
        projectId: proj.id,
        code: "W-T76",
        cliDriver: "claude",
        branch: "wt/t76",
        worktreePath: projDir,
        baseCommit: "0000000",
        allowedPaths: ["**"],
        portOffset: 100,
        taskTitle: "Deadlock test",
        taskSpecMd: "test",
        rawLogPath: join(projDir, "raw.jsonl"),
      });
      const baseNow = Date.now();
      env.daemon.repos.subAgents.update(sa.id, { status: "running", lastHeartbeatAt: baseNow });

      let cpuTicks = 1000n;
      let diskToken = "v1";
      const verdicts: string[] = [];
      const det = new StallDetector(env.daemon.repos, env.daemon.journal);
      det.setLivenessProbe({
        hasLiveTurn: () => true,
        hasInProgressTool: () => true,
        isProcessAlive: () => true,
        queryJobAccounting: () => ({
          totalCpuTime100ns: cpuTicks,
          userTime100ns: cpuTicks,
          kernelTime100ns: 0n,
          activeProcesses: 2,
          totalProcesses: 2,
        }),
        getDiskActivityToken: () => diskToken,
      });
      det.setInactivityHandler(async (_id, v) => {
        verdicts.push(v.kind);
      });

      // Sample 1 at t+0 (baseline)
      await det.checkInactivityNow(180_000, { now: baseNow + 10_000 });
      // Sample 2 at t+10m with CPU advancing → zeroActivity resets, no deadlock!
      cpuTicks = 5000n;
      await det.checkInactivityNow(180_000, { now: baseNow + 10 * 60_000 });
      expect(verdicts).toHaveLength(0);
      // Sample 3 at t+20m with disk advancing → zeroActivity resets, no deadlock!
      diskToken = "v2";
      await det.checkInactivityNow(180_000, { now: baseNow + 20 * 60_000 });
      expect(verdicts).toHaveLength(0);
      // Sample 4 at t+36m (16m with 0 stdout + 0 CPU + 0 disk) → tool_deadlock!
      await det.checkInactivityNow(180_000, { now: baseNow + 36 * 60_000 });
      expect(verdicts).toEqual(["tool_deadlock"]);
    } finally {
      await env.cleanup();
      rmSync(projDir, { recursive: true, force: true });
    }
  });
});
