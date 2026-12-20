import { describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isAgentTurnActivelyRunning, type AnnaServerEvent } from "@anna/shared";
import { resolveAnnaPaths } from "../src/config/paths.ts";
import { AcpStdioDriver } from "../src/harness/acp-driver.ts";
import type { AgentTurnRequest } from "../src/harness/driver.interface.ts";
import { awaitProcessExitAndDrain } from "../src/harness/process-exit-drain.ts";
import { ProcessTreeRegistry } from "../src/harness/win32-job.ts";
import { createTempDir, createTestDaemon, TestWsClient, waitUntil } from "./helpers.ts";

/**
 * Fake ACP agent that emits an output chunk and exits cleanly (exitCode=0) WITHOUT replying to
 * `session/prompt`, simulating a CLI process that terminates cleanly while an inherited handle
 * or abrupt exit leaves the JSON-RPC request unfulfilled.
 */
const FAKE_ACP_EXIT_ZERO_NO_REPLY = `
let buf = "";
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");

function handle(msg) {
  if (!msg.method || msg.id === undefined) return;
  if (msg.method === "initialize") {
    return send({
      id: msg.id,
      result: { protocolVersion: 1, agentCapabilities: { loadSession: true } },
    });
  }
  if (msg.method === "session/new") {
    return send({ id: msg.id, result: { sessionId: "acp-exit0-sid-1" } });
  }
  if (msg.method === "session/prompt") {
    const sid = msg.params.sessionId;
    send({
      method: "session/update",
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "工作已完成" },
        },
      },
    });
    setTimeout(() => process.exit(0), 40);
  }
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  const lines = buf.split(/\\r?\\n/);
  buf = lines.pop() ?? "";
  for (const line of lines) {
    if (!line.trim()) continue;
    try { handle(JSON.parse(line)); } catch {}
  }
});
`;

describe("T75: Real termination signals (end_turn / exitCode=0 / processAlive) & queue cancel turn settle", () => {
  test("isAgentTurnActivelyRunning strictly gates on end_turn, exitCode, processAlive, endedAt, and status", () => {
    expect(
      isAgentTurnActivelyRunning({
        status: "running",
        endedAt: null,
        stopReason: null,
        exitCode: null,
        processAlive: true,
      }),
    ).toBe(true);
    // Legacy payloads without the new optional fields still work when genuinely running
    expect(
      isAgentTurnActivelyRunning({
        status: "running",
        endedAt: null,
      }),
    ).toBe(true);
    // Any real termination signal immediately gates to false, even if status was stale "running"
    expect(
      isAgentTurnActivelyRunning({
        status: "running",
        endedAt: null,
        stopReason: "end_turn",
        exitCode: null,
        processAlive: true,
      }),
    ).toBe(false);
    expect(
      isAgentTurnActivelyRunning({
        status: "running",
        endedAt: null,
        stopReason: null,
        exitCode: 0,
        processAlive: true,
      }),
    ).toBe(false);
    expect(
      isAgentTurnActivelyRunning({
        status: "running",
        endedAt: null,
        stopReason: null,
        exitCode: 1,
        processAlive: true,
      }),
    ).toBe(false);
    expect(
      isAgentTurnActivelyRunning({
        status: "running",
        endedAt: null,
        stopReason: null,
        exitCode: null,
        processAlive: false,
      }),
    ).toBe(false);
    expect(
      isAgentTurnActivelyRunning({
        status: "running",
        endedAt: Date.now(),
        stopReason: null,
        exitCode: null,
        processAlive: true,
      }),
    ).toBe(false);
    expect(
      isAgentTurnActivelyRunning({
        status: "ok",
        endedAt: Date.now(),
        stopReason: "end_turn",
        exitCode: 0,
        processAlive: false,
      }),
    ).toBe(false);
  });

  test("awaitProcessExitAndDrain settles promptly when proc.exited resolves even if stdout/stderr pipes never close", async () => {
    let stdoutCancelled = false;
    const neverEndingStdout = new Promise<void>(() => {
      // Simulates an inherited Windows handle keeping stdout open forever
    });
    const neverEndingStderr = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("partial stderr"));
      },
    });
    const exited = new Promise<number>((resolve) => {
      setTimeout(() => resolve(0), 25);
    });

    const t0 = Date.now();
    const res = await awaitProcessExitAndDrain({
      exited,
      stdoutDone: neverEndingStdout,
      stderrStream: neverEndingStderr,
      postExitDrainGraceMs: 60,
      onDrainTimeout: () => {
        stdoutCancelled = true;
      },
    });
    const elapsed = Date.now() - t0;

    expect(res.exitCode).toBe(0);
    expect(res.drainTimedOut).toBe(true);
    expect(res.stderrText).toContain("partial stderr");
    expect(stdoutCancelled).toBe(true);
    expect(elapsed).toBeLessThan(1500);
  });

  test("AcpStdioDriver settles cleanly with exitCode=0 and stopReason='end_turn' if ACP process exits with code 0", async () => {
    const tmp = createTempDir("anna-t75-acp-exit0-");
    const agentPath = join(tmp, "fake-acp-exit0.mjs");
    writeFileSync(agentPath, FAKE_ACP_EXIT_ZERO_NO_REPLY, "utf8");
    const paths = resolveAnnaPaths(join(tmp, ".anna"));
    const registry = new ProcessTreeRegistry();
    const driver = new AcpStdioDriver();

    try {
      const req: AgentTurnRequest = {
        cli: "antigravity",
        executablePath: process.execPath,
        cwd: tmp,
        prompt: "finish work and exit 0",
        env: { ...process.env } as Record<string, string>,
        rawLogPath: join(tmp, "raw.jsonl"),
        processGuardKey: "t75-acp-exit0",
        paths,
        processRegistry: registry,
        sessionScopeKey: "sub_agent:t75-exit0",
        onEvent: () => {},
      };

      const res = await driver.runAcpTurn(req, [agentPath]);
      expect(res.exitCode).toBe(0);
      expect(res.aborted).toBe(false);
      // Part A (A-12): clean process exit(0) after progress reports "process_exit_clean" (never fakes "end_turn")
      expect(res.stopReason).toBe("process_exit_clean");
      expect(res.text).toContain("工作已完成");
    } finally {
      await driver.shutdown();
      await registry.killAll();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("Daemon broadcasts stopReason='end_turn', exitCode=0, processAlive=false and cancelQueued settles any dangling turn", async () => {
    const { daemon, wsUrl, token, cleanup } = await createTestDaemon();
    const ws = await TestWsClient.connect(wsUrl, token);

    try {
      await ws.call("system.hello", { clientName: "desktop", clientVersion: "1.0.0" });

      // 1. Run a normal ANNA turn and verify real termination signals on chat.activity & reply meta
      const sendRes = await ws.call("chat.send", {
        channel: "anna",
        text: "hello real end_turn signal",
      });
      expect(sendRes.turnId).toBeTruthy();
      const turnId = sendRes.turnId!;

      await waitUntil(
        () =>
          ws.events.some(
            (e) =>
              e.type === "chat.activity" &&
              e.payload.turn.turnId === turnId &&
              e.payload.turn.status !== "running",
          ),
        5000,
      );

      const startEv = ws.events.find(
        (e): e is Extract<AnnaServerEvent, { type: "chat.activity" }> =>
          e.type === "chat.activity" &&
          e.payload.turn.turnId === turnId &&
          e.payload.turn.status === "running",
      );
      const endEv = ws.events.find(
        (e): e is Extract<AnnaServerEvent, { type: "chat.activity" }> =>
          e.type === "chat.activity" &&
          e.payload.turn.turnId === turnId &&
          e.payload.turn.status !== "running",
      );
      expect(startEv?.payload.turn.processAlive).toBe(true);
      expect(startEv?.payload.turn.stopReason).toBeNull();
      expect(startEv?.payload.turn.exitCode).toBeNull();

      expect(endEv?.payload.turn.status).toBe("ok");
      expect(endEv?.payload.turn.stopReason).toBe("end_turn");
      expect(endEv?.payload.turn.exitCode).toBe(0);
      expect(endEv?.payload.turn.processAlive).toBe(false);
      expect(daemon.traceService.runningTurns()).toHaveLength(0);
      await waitUntil(() => !daemon.commandBus.isConversationBusy("anna:global"), 5000);
      // Let turn 1's scheduleDrain macrotask settle before injecting the synthetic parked queue row.
      await Bun.sleep(25);

      // 2. Simulate the "push queued message back to composer" edge case with a dangling turn:
      //    a stale running turn exists in traceService + annaStatus="running", with a queued message
      //    parked in chat_queue, while no live CLI process is executing anymore.
      const staleTurn = daemon.traceService.startTurn({
        turnId: "turn-stale-dangling-1",
        scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
        cli: "claude",
      });
      daemon.repos.settings.setAnnaStatus("running");
      const queued = daemon.repos.chatQueue.enqueue({
        conversationKey: "anna:global",
        channel: "anna",
        projectId: null,
        subAgentId: null,
        text: "queued follow-up to pull back into composer",
        mode: "queue",
      });

      expect(daemon.traceService.runningTurns().some((t) => t.turnId === staleTurn.turnId)).toBe(true);

      const cancelRes = await ws.call("chat.queue.cancel", { queueId: queued.id });
      expect(cancelRes.cancelled).toBe(true);
      expect(cancelRes.hasLiveTurn).toBe(false);
      expect(daemon.traceService.runningTurns()).toHaveLength(0);
      expect(daemon.repos.settings.get().annaStatus).toBe("idle");

      await waitUntil(
        () =>
          ws.events.some(
            (e) =>
              e.type === "chat.activity" &&
              e.payload.turn.turnId === "turn-stale-dangling-1" &&
              e.payload.turn.processAlive === false,
          ),
        3000,
      );
      const settledEv = ws.events.find(
        (e): e is Extract<AnnaServerEvent, { type: "chat.activity" }> =>
          e.type === "chat.activity" &&
          e.payload.turn.turnId === "turn-stale-dangling-1" &&
          e.payload.turn.processAlive === false,
      );
      expect(settledEv?.payload.turn.stopReason).toBe("end_turn");
      expect(settledEv?.payload.turn.exitCode).toBe(0);
      expect(settledEv?.payload.turn.processAlive).toBe(false);
    } finally {
      ws.close();
      await cleanup();
    }
  });
});
