import { describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveAnnaPaths } from "../src/config/paths.ts";
import { AcpStdioDriver } from "../src/harness/acp-driver.ts";
import type { AgentTurnRequest } from "../src/harness/driver.interface.ts";
import { ProcessTreeRegistry } from "../src/harness/win32-job.ts";
import { createTempDir } from "./helpers.ts";

/**
 * Fake ACP agent simulating a Worker that emits narration + `usage_update` while a background
 * build/test tool (e.g. `cargo test`) is still `in_progress`, then finishes naturally later.
 *
 * Daemon architecture rule: monitor errors only, NEVER force-complete or evict a running turn
 * via silent post-output timers.
 */
const FAKE_ACP_LONG_BG_TOOL_AGENT = `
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
        result: { protocolVersion: 1, agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } } },
      });
    case "session/new":
      return send({ id: msg.id, result: { sessionId: "acp-no-intervene-sid-" + (++counter) } });
    case "session/load":
      return send({ id: msg.id, result: {} });
    case "session/prompt": {
      const sid = msg.params.sessionId;
      send({
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "bg-cargo-test",
            name: "run_command",
            title: "cargo test --workspace",
            status: "in_progress",
          },
        },
      });
      send({
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "后台编译测试已启动，等待结果…" },
          },
        },
      });
      send({
        method: "session/update",
        params: {
          sessionId: sid,
          update: { sessionUpdate: "usage_update", used: 42000, size: 1048576 },
        },
      });
      // Stay silent while the background tool executes, then finish naturally.
      setTimeout(() => {
        send({
          method: "session/update",
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "bg-cargo-test",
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
              content: { type: "text", text: "cargo test 全部通过。" },
            },
          },
        });
        send({ id: msg.id, result: { stopReason: "end_turn" } });
      }, 350);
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

function makeReq(
  dir: string,
  scriptPath: string,
  registry: ProcessTreeRegistry,
  overrides?: Partial<AgentTurnRequest>,
): AgentTurnRequest {
  return {
    cli: "antigravity",
    executablePath: process.execPath,
    cwd: dir,
    prompt: "run cargo test",
    systemPrompt: "sys",
    permissionMode: "bypass",
    env: {},
    rawLogPath: join(dir, "raw.jsonl"),
    processGuardKey: "sa:perf-opt",
    sessionScopeKey: "sa:perf-opt",
    paths: resolveAnnaPaths(dir),
    processRegistry: registry,
    onEvent: () => {},
    ...overrides,
  };
}

describe("T62: ACP driver never interrupts running turns with post-output settle timers", () => {
  test("waits for an in-progress background tool after intermediate output + usage_update without evicting the warm session", async () => {
    const dir = createTempDir("anna-t62-no-intervene");
    const scriptPath = join(dir, "fake-acp.mjs");
    writeFileSync(scriptPath, FAKE_ACP_LONG_BG_TOOL_AGENT, "utf8");
    const registry = new ProcessTreeRegistry();
    const driver = new AcpStdioDriver();
    const logs: string[] = [];

    try {
      const res = await driver.runAcpTurn(
        makeReq(dir, scriptPath, registry, {
          onEvent: (ev) => {
            if (ev.type === "log") logs.push(ev.log.msg);
          },
        }),
        [scriptPath],
      );

      expect(res.aborted).toBe(false);
      expect(res.exitCode).toBe(0);
      expect(res.text).toBe("后台编译测试已启动，等待结果…cargo test 全部通过。");
      expect(res.usage?.contextTokens).toBe(42000);
      expect(logs.some((m) => /post-output settle/i.test(m))).toBe(false);
      // Warm process must remain pooled (never evicted mid-turn)
      expect(driver.pool.size).toBe(1);
    } finally {
      await driver.shutdown();
      await registry.killAll();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
