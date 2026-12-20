import { describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveAnnaPaths } from "../src/config/paths.ts";
import { AcpStdioDriver } from "../src/harness/acp-driver.ts";
import { AgyCliDriver } from "../src/harness/agy-driver.ts";
import type { AgentTurnRequest } from "../src/harness/driver.interface.ts";
import { ProcessTreeRegistry } from "../src/harness/win32-job.ts";
import { createTempDir, createTestDaemon, waitUntil } from "./helpers.ts";

/**
 * Fake ACP agent simulating the real `anna:global` incident:
 * 1) Runs `run_command`, which completes (converted to background task) while leaving an orphan child.
 * 2) Emits the full final assistant reply + `usage_update`.
 * 3) Never resolves `session/prompt` because of the dangling background subtask.
 */
const FAKE_ACP_ORPHAN_BG_AGENT = `
import { spawn } from "node:child_process";
let buf = "";
let counter = 0;
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");

function handle(msg) {
  if (!msg.method) return;
  if (msg.method === "session/cancel") return;
  if (msg.id === undefined) return;
  switch (msg.method) {
    case "initialize":
      return send({
        id: msg.id,
        result: { protocolVersion: 1, agentCapabilities: { loadSession: true, mcpCapabilities: { http: false } } },
      });
    case "session/new":
      return send({ id: msg.id, result: { sessionId: "acp-orphan-sid-" + (++counter) } });
    case "session/load":
      return send({ id: msg.id, result: {} });
    case "session/prompt": {
      const sid = msg.params.sessionId;
      const promptText = msg.params?.prompt?.[0]?.text ?? "";
      // Turn 2 (after queue unlock) finishes normally to prove the queue drained cleanly.
      if (promptText.includes("SECOND_USER_MESSAGE")) {
        send({
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "第二条排队消息已顺利执行并返回。" },
            },
          },
        });
        return send({ id: msg.id, result: { stopReason: "end_turn" } });
      }
      // Spawn a long-lived orphan child process inside the CLI tree
      spawn(process.execPath, ["-e", "setInterval(() => {}, 10000)"], { stdio: "ignore" });
      send({
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc-bg-1",
            name: "run_command",
            title: "run_command: long scan",
            status: "in_progress",
          },
        },
      });
      setTimeout(() => {
        send({
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "tc-bg-1",
              status: "completed",
            },
          },
        });
        send({
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "最终回复已完整交付：" },
            },
          },
        });
        send({
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "后台扫描已转异步，主流程全部完成。" },
            },
          },
        });
        send({
          method: "session/update",
          params: {
            sessionId: sid,
            update: { sessionUpdate: "usage_update", used: 18000, size: 1048576 },
          },
        });
        // Deliberately NEVER send JSON-RPC result for session/prompt!
      }, 40);
      return;
    }
    default:
      return send({ id: msg.id, result: {} });
  }
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (line) {
      try { handle(JSON.parse(line)); } catch {}
    }
  }
});
`;

/**
 * Fake ACP agent verifying safety guards:
 * - Phase 1: Pure thinking silence (260ms > 120ms threshold, 0 assistant text) -> MUST NOT trigger.
 * - Phase 2: Narration text + active sync tool (260ms > 120ms threshold) -> MUST NOT trigger.
 * - Phase 3: Tool completes, then LLM thinks silently for 260ms (> 120ms threshold) before final text -> MUST NOT trigger.
 * - Phase 4: Emits final text and settles normally with end_turn.
 */
const FAKE_ACP_GUARD_AGENT = `
let buf = "";
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");

function handle(msg) {
  if (!msg.method || msg.id === undefined) return;
  if (msg.method === "initialize") {
    return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  }
  if (msg.method === "session/new") {
    return send({ id: msg.id, result: { sessionId: "acp-guard-sid-1" } });
  }
  if (msg.method === "session/prompt") {
    const sid = msg.params.sessionId;
    // Phase 1: thinking with zero text for 260ms
    send({
      method: "session/update",
      params: { sessionId: sid, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "思考中…" } } },
    });
    setTimeout(() => {
      // Phase 2: narration + sync tool in_progress for 260ms
      send({
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "准备执行工具。" } } },
      });
      send({
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "tc-sync-1", title: "sync_cmd", status: "in_progress" } },
      });
      setTimeout(() => {
        // Phase 3: tool completes, then 260ms LLM wait before final text (no text after tool yet!)
        send({
          method: "session/update",
          params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: "tc-sync-1", status: "completed" } },
        });
        setTimeout(() => {
          send({
            method: "session/update",
            params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "工具结果已分析完毕。" } } },
          });
          send({ id: msg.id, result: { stopReason: "end_turn" } });
        }, 260);
      }, 260);
    }, 260);
  }
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (line) {
      try { handle(JSON.parse(line)); } catch {}
    }
  }
});
`;

function makeAcpReq(
  dir: string,
  registry: ProcessTreeRegistry,
  overrides?: Partial<AgentTurnRequest>,
): AgentTurnRequest {
  return {
    cli: "antigravity",
    executablePath: process.execPath,
    cwd: dir,
    prompt: "check status",
    systemPrompt: "sys",
    permissionMode: "bypass",
    env: {},
    rawLogPath: join(dir, "raw.jsonl"),
    processGuardKey: "anna:global",
    sessionScopeKey: "anna:global",
    paths: resolveAnnaPaths(dir),
    processRegistry: registry,
    onEvent: () => {},
    ...overrides,
  };
}

describe("T116: Antigravity post-reply orphan background task watchdog & queue unlock", () => {
  test("T116.1: ACP mode auto-completes hung post-reply turn with 0 active tools, preserves text, and reclaims process tree", async () => {
    const dir = createTempDir("anna-t116-acp-orphan-");
    const scriptPath = join(dir, "fake-acp-orphan.mjs");
    writeFileSync(scriptPath, FAKE_ACP_ORPHAN_BG_AGENT, "utf8");
    const registry = new ProcessTreeRegistry();
    const driver = new AcpStdioDriver({ postReplyIdleTimeoutMs: 120 });
    const logs: string[] = [];

    try {
      const t0 = Date.now();
      const res = await driver.runAcpTurn(
        makeAcpReq(dir, registry, {
          onEvent: (ev) => {
            if (ev.type === "log") logs.push(ev.log.msg);
          },
        }),
        [scriptPath],
      );
      const elapsed = Date.now() - t0;

      expect(elapsed).toBeLessThan(4_000);
      expect(res.exitCode).toBe(0);
      expect(res.aborted).toBe(false);
      expect(res.stopReason).toBe("end_turn");
      expect(res.streamError).toBeUndefined();
      expect(res.text).toBe("最终回复已完整交付：后台扫描已转异步，主流程全部完成。");
      expect(res.usage?.contextTokens).toBe(18000);
      // Warm session was evicted so the orphan background process tree is gone
      expect(driver.pool.size).toBe(0);
      expect(logs.some((m) => /post-reply silence/i.test(m))).toBe(true);
    } finally {
      await driver.shutdown();
      await registry.killAll();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test("T116.2: ACP watchdog NEVER falsely triggers while thinking, running a sync tool, or waiting for LLM after tool completion", async () => {
    const dir = createTempDir("anna-t116-acp-guard-");
    const scriptPath = join(dir, "fake-acp-guard.mjs");
    writeFileSync(scriptPath, FAKE_ACP_GUARD_AGENT, "utf8");
    const registry = new ProcessTreeRegistry();
    const driver = new AcpStdioDriver({ postReplyIdleTimeoutMs: 120 });
    const logs: string[] = [];

    try {
      const res = await driver.runAcpTurn(
        makeAcpReq(dir, registry, {
          onEvent: (ev) => {
            if (ev.type === "log") logs.push(ev.log.msg);
          },
        }),
        [scriptPath],
      );

      expect(res.exitCode).toBe(0);
      expect(res.aborted).toBe(false);
      expect(res.stopReason).toBe("end_turn");
      expect(res.text).toBe("准备执行工具。工具结果已分析完毕。");
      expect(logs.some((m) => /post-reply silence/i.test(m))).toBe(false);
      expect(driver.pool.size).toBe(1);
    } finally {
      await driver.shutdown();
      await registry.killAll();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test("T116.3: Agy --print stream-json mode auto-completes when final text delivered and CLI hangs without result frame", async () => {
    const dir = createTempDir("anna-t116-print-orphan-");
    const fakeScript = join(dir, "fake-agy-print.mjs");
    writeFileSync(
      fakeScript,
      `
      console.log(JSON.stringify({ event: "init", conversation_id: "cid-print-1" }));
      console.log(JSON.stringify({ event: "step_update", step_update: { step_index: 1, step_type: "tool", state: "ACTIVE", tool_name: "run_command" } }));
      setTimeout(() => {
        console.log(JSON.stringify({ event: "step_update", step_update: { step_index: 1, step_type: "tool", state: "DONE", tool_name: "run_command" } }));
        console.log(JSON.stringify({ event: "step_update", step_update: { step_index: 2, step_type: "agent_response", state: "ACTIVE", text_delta: "Print 模式最终回复已完成。" } }));
      }, 30);
      // Hang forever without emitting result event
      setInterval(() => {}, 10000);
      `,
      "utf8",
    );
    const wrapperCmd = join(dir, "fake-agy.cmd");
    writeFileSync(wrapperCmd, `@echo off\r\n"${process.execPath}" "${fakeScript}"\r\n`, "utf8");

    const registry = new ProcessTreeRegistry();
    const driver = new AgyCliDriver({ postReplyIdleTimeoutMs: 120 });

    try {
      const res = await driver.runTurn({
        cli: "antigravity",
        executablePath: process.platform === "win32" ? wrapperCmd : process.execPath,
        cwd: dir,
        prompt: "run bg task",
        env: { ...process.env, ANNA_AGY_USE_PRINT: "1" } as Record<string, string>,
        rawLogPath: join(dir, "print.jsonl"),
        processGuardKey: "t116-print",
        paths: resolveAnnaPaths(dir),
        processRegistry: registry,
        onEvent: () => {},
      });

      expect(res.exitCode).toBe(0);
      expect(res.aborted).toBe(false);
      expect(res.stopReason).toBe("end_turn");
      expect(res.text).toBe("Print 模式最终回复已完成。");
      expect(res.externalSid).toBe("cid-print-1");
    } finally {
      await driver.shutdown();
      await registry.killAll();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test("T116.4: E2E CommandBus unlocks anna:global queue and drains queued user message after post-reply orphan hang", async () => {
    const dir = createTempDir("anna-t116-e2e-queue-");
    const scriptPath = join(dir, "fake-acp-e2e.mjs");
    writeFileSync(scriptPath, FAKE_ACP_ORPHAN_BG_AGENT, "utf8");

    const prevPostReplyMs = process.env.ANNA_ACP_POST_REPLY_IDLE_MS;
    process.env.ANNA_ACP_POST_REPLY_IDLE_MS = "150";
    const env = await createTestDaemon();
    const realAgyDriver = new AgyCliDriver({ postReplyIdleTimeoutMs: 150 });
    const acpDriver = (realAgyDriver as unknown as { acp: AcpStdioDriver }).acp;

    try {
      env.daemon.repos.settings.setAnnaCliDriver("antigravity");
      // Wire CommandBus/AnnaService's driverFactory to run our fake ACP agent through the real AcpStdioDriver
      const origResolve = env.daemon.driverFactory.resolveDriver.bind(env.daemon.driverFactory);
      env.daemon.driverFactory.resolveDriver = async (cli) => {
        if (cli === "antigravity") {
          return {
            executablePath: process.execPath,
            driver: {
              id: "antigravity",
              runTurn: (req) => acpDriver.runAcpTurn(req, [scriptPath]),
              shutdown: () => acpDriver.shutdown(),
            },
          };
        }
        return origResolve(cli);
      };

      // Send Turn 1 (will deliver reply then hang on orphan bg task)
      const r1 = await env.daemon.commandBus.sendChat({
        channel: "anna",
        text: "FIRST_USER_MESSAGE",
      });
      expect(r1.queued).toBeNull();
      expect(r1.turnId).toBeTruthy();

      // While Turn 1 is active, send Turn 2 (queued)
      const r2 = await env.daemon.commandBus.sendChat({
        channel: "anna",
        text: "SECOND_USER_MESSAGE",
        deliveryMode: "queue",
      });
      expect(r2.queued).not.toBeNull();

      // Watchdog auto-completes Turn 1 -> releases anna:global lock -> automatically drains Turn 2!
      await waitUntil(() => {
        const msgs = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 20 }).messages;
        const annaReplies = msgs.filter((m) => m.senderKind === "anna");
        return (
          annaReplies.some((m) => m.contentMd.includes("最终回复已完整交付")) &&
          annaReplies.some((m) => m.contentMd.includes("第二条排队消息已顺利执行并返回")) &&
          !env.daemon.commandBus.isConversationBusy("anna:global") &&
          env.daemon.repos.chatQueue.count("anna:global") === 0
        );
      }, 10_000);

      const state = env.daemon.repos.settings.get();
      expect(state.annaStatus).toBe("idle");
      expect(state.annaLastError).toBeNull();
    } finally {
      if (prevPostReplyMs === undefined) delete process.env.ANNA_ACP_POST_REPLY_IDLE_MS;
      else process.env.ANNA_ACP_POST_REPLY_IDLE_MS = prevPostReplyMs;
      await realAgyDriver.shutdown();
      await env.cleanup();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }, 20_000);
});
