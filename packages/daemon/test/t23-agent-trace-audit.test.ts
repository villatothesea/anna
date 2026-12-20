import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentTraceItemDTO, AgentTurnSummaryDTO, AnnaServerEvent, AuditTraceEntryDTO, MessageDTO } from "@anna/shared";
import { decodeAuditListCompact } from "@anna/shared";
import { AcpStdioDriver } from "../src/harness/acp-driver.ts";
import { ClaudeCliDriver } from "../src/harness/claude-driver.ts";
import { CodexCliDriver } from "../src/harness/codex-driver.ts";
import type { AgentTraceStep, AgentTurnEvent } from "../src/harness/driver.interface.ts";
import { ProcessTreeRegistry } from "../src/harness/win32-job.ts";
import {
  AcpTraceExtractor,
  ClaudeTraceExtractor,
  CodexTraceExtractor,
  TRACE_ARGS_MAX,
  TRACE_TEXT_MAX,
} from "../src/harness/trace-extract.ts";
import { resolveAnnaPaths } from "../src/config/paths.ts";
import { createTempDir, createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

/** Deterministic clock for extractor unit tests. */
function fakeClock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

const lines = (...objs: unknown[]) => objs.map((o) => JSON.stringify(o));

// ---- Realistic samples (shapes copied from real raw JSONL logs; paths/ids anonymized) ----

const CLAUDE_LINES = lines(
  {
    type: "assistant",
    message: {
      model: "claude-sonnet-5-5",
      id: "msg_01",
      type: "message",
      role: "assistant",
      content: [{ type: "thinking", thinking: "The user wants the project list; call the ANNA tool.", signature: "EqQB" }],
    },
    parent_tool_use_id: null,
    session_id: "sess-1",
    uuid: "u1",
  },
  {
    type: "assistant",
    message: {
      id: "msg_01",
      role: "assistant",
      content: [{ type: "tool_use", id: "toolu_01ABC", name: "mcp__anna__anna_list_projects_overview", input: {} }],
    },
    session_id: "sess-1",
  },
  {
    type: "user",
    message: {
      role: "user",
      content: [{ tool_use_id: "toolu_01ABC", type: "tool_result", content: [{ type: "text", text: '{"projects":[]}' }] }],
    },
    session_id: "sess-1",
  },
  {
    type: "assistant",
    message: {
      id: "msg_02",
      role: "assistant",
      content: [
        { type: "tool_use", id: "toolu_02XYZ", name: "Bash", input: { command: "git status", description: "Show working tree status" } },
      ],
    },
    session_id: "sess-1",
  },
  {
    type: "user",
    message: {
      role: "user",
      content: [{ type: "tool_result", content: "fatal: not a git repository", is_error: true, tool_use_id: "toolu_02XYZ" }],
    },
    session_id: "sess-1",
  },
);

const CODEX_LINES = lines(
  { type: "thread.started", thread_id: "0199a-thread" },
  { type: "turn.started" },
  { type: "item.completed", item: { id: "item_0", type: "reasoning", text: "**Inspecting repository layout**\n\nList files first." } },
  {
    type: "item.started",
    item: { id: "item_1", type: "command_execution", command: "bash -lc ls", aggregated_output: "", exit_code: null, status: "in_progress" },
  },
  {
    type: "item.completed",
    item: { id: "item_1", type: "command_execution", command: "bash -lc ls", aggregated_output: "README.md\nsrc\n", exit_code: 0, status: "completed" },
  },
  {
    type: "item.started",
    item: { id: "item_2", type: "mcp_tool_call", server: "anna", tool: "anna_report_progress", arguments: { percent: 50 }, result: null, error: null, status: "in_progress" },
  },
  {
    type: "item.completed",
    item: {
      id: "item_2",
      type: "mcp_tool_call",
      server: "anna",
      tool: "anna_report_progress",
      arguments: { percent: 50 },
      result: null,
      error: { message: "session token revoked" },
      status: "failed",
    },
  },
  { type: "item.completed", item: { id: "item_3", type: "file_change", changes: [{ path: "src/a.ts", kind: "update" }], status: "completed" } },
  { type: "item.completed", item: { id: "item_4", type: "agent_message", text: "Done." } },
);

const ACP_MCP_TOOL = {
  toolCallId: "call_538314667227966259",
  name: "call_mcp_tool",
  args: { Arguments: {}, ServerName: "anna", ToolName: "anna_list_projects_overview" },
  kind: "execute",
  title: "MCP Tool anna_list_projects_overview",
  rawInput: { Arguments: {}, ServerName: "anna", ToolName: "anna_list_projects_overview" },
};

describe("T23: agent execution trace extraction (unit)", () => {
  test("T23.1 Claude stream-json: thinking → thought; tool_use → running; tool_result → ok / error", () => {
    const clock = fakeClock();
    const ex = new ClaudeTraceExtractor(clock.now);
    const out: AgentTraceStep[] = [];
    for (const line of CLAUDE_LINES) {
      out.push(...ex.handle(JSON.parse(line)));
      clock.advance(100);
    }
    expect(out.map((s) => [s.kind, s.status ?? null])).toEqual([
      ["thought", null],
      ["tool", "running"],
      ["tool", "ok"],
      ["tool", "running"],
      ["tool", "error"],
    ]);
    expect(out[0]!.detail).toBe("The user wants the project list; call the ANNA tool.");
    expect(out[1]).toMatchObject({ id: "toolu_01ABC", title: "anna_list_projects_overview", toolName: "mcp__anna__anna_list_projects_overview" });
    expect(out[2]).toMatchObject({ id: "toolu_01ABC", status: "ok", result: '{"projects":[]}', durationMs: 100 });
    expect(out[3]).toMatchObject({ id: "toolu_02XYZ", title: "Bash: Show working tree status", toolName: "Bash" });
    expect(JSON.parse(out[3]!.args!)).toEqual({ command: "git status", description: "Show working tree status" });
    expect(out[4]).toMatchObject({ id: "toolu_02XYZ", status: "error", result: "fatal: not a git repository", durationMs: 100 });
    // A replayed identical block is not duplicated
    expect(ex.handle(JSON.parse(CLAUDE_LINES[0]!))).toEqual([]);
  });

  test("T23.2 Claude driver emits trace events alongside the unchanged log events", () => {
    const driver = new ClaudeCliDriver();
    const events: AgentTurnEvent[] = [];
    const req = { rawLogPath: join(createTempDir("anna-t23-"), "claude.jsonl"), onEvent: (e: AgentTurnEvent) => events.push(e) };
    const tracer = new ClaudeTraceExtractor();
    const cb = { onSession: () => {}, onDelta: () => {}, onFinalText: () => {}, onCost: () => {}, tracer };
    for (const line of CLAUDE_LINES) {
      (driver as unknown as { handleLine: (l: string, r: unknown, c: unknown) => void }).handleLine(line, req, cb);
    }
    const traces = events.filter((e) => e.type === "trace");
    expect(traces.length).toBe(5);
    const logs = events.flatMap((e) => (e.type === "log" ? [e.log.msg] : []));
    expect(logs).toEqual(["call mcp__anna__anna_list_projects_overview", "call Bash"]);
  });

  test("T23.3 Codex --json: reasoning → thought; command/mcp/file_change → tool steps with status + duration", () => {
    const clock = fakeClock();
    const ex = new CodexTraceExtractor(clock.now);
    const out: AgentTraceStep[] = [];
    for (const line of CODEX_LINES) {
      out.push(...ex.handle(JSON.parse(line)));
      clock.advance(50);
    }
    expect(out.map((s) => [s.kind, s.toolName ?? null, s.status ?? null])).toEqual([
      ["thought", null, null],
      ["tool", "shell", "running"],
      ["tool", "shell", "ok"],
      ["tool", "anna_report_progress", "running"],
      ["tool", "anna_report_progress", "error"],
      ["tool", "apply_patch", "ok"],
    ]);
    expect(out[0]).toMatchObject({ title: "Inspecting repository layout", detail: "**Inspecting repository layout**\n\nList files first." });
    expect(out[1]!.id).toBe(out[2]!.id);
    expect(out[2]).toMatchObject({ title: "Shell: bash -lc ls", result: "README.md\nsrc", durationMs: 50 });
    expect(out[4]).toMatchObject({ result: "session token revoked", args: '{"percent":50}', durationMs: 50 });
    expect(out[5]).toMatchObject({ title: "Edit: src/a.ts", result: "update src/a.ts" });

    // Driver wiring: trace events + existing log events unchanged
    const driver = new CodexCliDriver();
    const events: AgentTurnEvent[] = [];
    const req = { rawLogPath: join(createTempDir("anna-t23-"), "codex.jsonl"), onEvent: (e: AgentTurnEvent) => events.push(e) };
    let text = "";
    const cb = {
      onSession: () => {},
      onText: (t: string) => {
        text += t;
      },
      onCost: () => {},
      tracer: new CodexTraceExtractor(),
    };
    for (const line of CODEX_LINES) driver.parseCodexLine(line, req, cb);
    expect(text).toBe("Done.");
    expect(events.filter((e) => e.type === "trace").length).toBe(6);
    expect(events.flatMap((e) => (e.type === "log" ? [e.log.msg] : []))).toEqual(["exec: bash -lc ls", "call anna_report_progress"]);
    // Without a tracer (legacy callers) nothing changes
    const legacy: AgentTurnEvent[] = [];
    for (const line of CODEX_LINES) {
      driver.parseCodexLine(line, { rawLogPath: req.rawLogPath, onEvent: (e) => legacy.push(e) }, { onSession: () => {}, onText: () => {}, onCost: () => {} });
    }
    expect(legacy.some((e) => e.type === "trace")).toBe(false);
  });

  test("T23.4 ACP session/update: contiguous thought chunks → ONE step; tool_call → running → ok / error", () => {
    const clock = fakeClock();
    const ex = new AcpTraceExtractor(clock.now);
    const out: AgentTraceStep[] = [];
    const feed = (u: Record<string, unknown>, dt = 10) => {
      out.push(...ex.handle(u));
      clock.advance(dt);
    };
    feed({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Project directory contains tools. " }, messageId: "step-7" });
    feed({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Querying project listings." }, messageId: "step-7" });
    feed({ sessionUpdate: "usage_update", used: 1, size: 100 });
    feed({ sessionUpdate: "tool_call", ...ACP_MCP_TOOL, status: "in_progress" }, 0);
    feed({ sessionUpdate: "tool_call_update", ...ACP_MCP_TOOL, status: "pending" }, 0);
    feed({ sessionUpdate: "tool_call_update", ...ACP_MCP_TOOL, status: "in_progress" }, 120);
    feed({
      sessionUpdate: "tool_call_update",
      ...ACP_MCP_TOOL,
      status: "completed",
      rawOutput: '{\n  "projects": [],\n  "pendingDecisions": []\n}',
      content: [{ type: "content", content: { type: "text", text: "ignored when rawOutput exists" } }],
    });
    feed({ sessionUpdate: "tool_call", toolCallId: "call_2", name: "run_command", kind: "execute", title: "Run failing_cmd", status: "in_progress", rawInput: { CommandLine: "failing_cmd" } }, 30);
    feed({ sessionUpdate: "tool_call_update", toolCallId: "call_2", status: "failed", content: [{ type: "content", content: { type: "text", text: "boom" } }] });
    feed({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done" }, messageId: "step-14" });
    out.push(...ex.flush());

    const thoughts = out.filter((s) => s.kind === "thought");
    // first chunk emitted immediately; the grown block re-emitted (same id) when the tool call closes it
    expect(new Set(thoughts.map((t) => t.id)).size).toBe(1);
    expect(thoughts.at(-1)!.detail).toBe("Project directory contains tools. Querying project listings.");
    const tools = out.filter((s) => s.kind === "tool");
    expect(tools.map((t) => [t.id, t.status])).toEqual([
      ["call_538314667227966259", "running"],
      ["call_538314667227966259", "ok"],
      ["call_2", "running"],
      ["call_2", "error"],
    ]);
    expect(tools[0]).toMatchObject({ title: "anna_list_projects_overview", toolName: "anna_list_projects_overview" });
    expect(JSON.parse(tools[0]!.args!)).toEqual(ACP_MCP_TOOL.rawInput);
    expect(tools[1]).toMatchObject({ result: '{\n  "projects": [],\n  "pendingDecisions": []\n}', durationMs: 120 });
    expect(tools[3]).toMatchObject({ title: "Run failing_cmd", toolName: "run_command", result: "boom", durationMs: 30 });
    // late updates after completion are ignored
    expect(ex.handle({ sessionUpdate: "tool_call_update", ...ACP_MCP_TOOL, status: "completed" })).toEqual([]);
  });

  test("T23.5 ACP driver end-to-end (fake agent): replayed history never becomes trace; prompt phase does", async () => {
    const dir = createTempDir("anna-t23-acp-");
    const agentPath = join(dir, "fake-acp-agent.ts");
    writeFileSync(
      agentPath,
      `
const SID = "fake-session-1";
let buf = "";
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const upd = (update) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: SID, update } });
const MCP = ${JSON.stringify(ACP_MCP_TOOL)};
function handle(msg) {
  if (msg.id === undefined || !msg.method) return;
  switch (msg.method) {
    case "initialize":
      return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } } } });
    case "session/load":
      upd({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "REPLAYED THOUGHT" }, messageId: "step-1" });
      upd({ sessionUpdate: "tool_call", toolCallId: "call_replayed", title: "MCP Tool anna_replayed", kind: "execute", status: "completed", rawInput: {} });
      return send({ jsonrpc: "2.0", id: msg.id, result: {} });
    case "session/new":
      return send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: SID } });
    case "session/prompt":
      upd({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Live thought A. " }, messageId: "step-7" });
      upd({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Live thought B." }, messageId: "step-7" });
      upd({ sessionUpdate: "tool_call", ...MCP, status: "in_progress" });
      upd({ sessionUpdate: "tool_call_update", ...MCP, status: "completed", rawOutput: "{\\"projects\\":[]}" });
      upd({ sessionUpdate: "tool_call", toolCallId: "call_2", title: "Run failing_cmd", kind: "execute", status: "in_progress", rawInput: { CommandLine: "failing_cmd" } });
      upd({ sessionUpdate: "tool_call_update", toolCallId: "call_2", status: "failed", content: [{ type: "content", content: { type: "text", text: "boom" } }] });
      upd({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "live reply" }, messageId: "step-9" });
      return setTimeout(() => send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } }), 50);
    default:
      return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "not supported" } });
  }
}
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line) handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));
`,
      "utf8",
    );

    const events: AgentTurnEvent[] = [];
    const processRegistry = new ProcessTreeRegistry();
    const res = await new AcpStdioDriver().runAcpTurn(
      {
        cli: "antigravity",
        executablePath: process.execPath,
        cwd: dir,
        prompt: "hello",
        externalSid: "fake-session-1",
        env: { ...(process.env as Record<string, string>) },
        rawLogPath: join(dir, "acp.jsonl"),
        processGuardKey: "t23-acp",
        paths: resolveAnnaPaths(join(dir, ".anna")),
        processRegistry,
        onEvent: (e) => events.push(e),
      },
      [agentPath],
    );
    expect(res.exitCode).toBe(0);
    expect(res.text).toBe("live reply");
    const traces = events.flatMap((e) => (e.type === "trace" ? [e.item] : []));
    expect(JSON.stringify(traces)).not.toContain("REPLAYED");
    expect(JSON.stringify(traces)).not.toContain("call_replayed");
    const thoughts = traces.filter((t) => t.kind === "thought");
    expect(new Set(thoughts.map((t) => t.id)).size).toBe(1);
    expect(thoughts.at(-1)!.detail).toBe("Live thought A. Live thought B.");
    const finalTools = new Map(traces.filter((t) => t.kind === "tool").map((t) => [t.id, t]));
    expect(finalTools.get("call_538314667227966259")).toMatchObject({ status: "ok", result: '{"projects":[]}' });
    expect(finalTools.get("call_2")).toMatchObject({ status: "error", result: "boom" });
    // existing log events are kept as before
    const logs = events.flatMap((e) => (e.type === "log" ? [e.log.msg] : []));
    expect(logs).toContain("call MCP Tool anna_list_projects_overview");
    expect(logs).toContain("tool failed: Run failing_cmd");
  }, 20_000);
});

describe("T23: live trace broadcast + audit trail (integration)", () => {
  test("T23.6 turn → chat.activity/chat.trace broadcasts (seqId 0, not journaled), audit.list/stats, meta.trace, settings", async () => {
    const env = await createTestDaemon({ fixtureTrace: true });
    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const hello = await client.call("system.hello", { clientName: "t23", clientVersion: "1", lastSeqId: 0 });
      expect(hello.snapshot?.settings?.showProcessInChat).toBe(false);

      // ---- ANNA turn ----
      const seqBefore = env.daemon.journal.getLatestSeqId();
      const turnId = (await client.call("chat.send", { channel: "anna", text: "trace me" })).turnId!;
      const endEv = (await client.waitForEvent(
        (ev) => ev.type === "chat.activity" && ev.payload.turn.turnId === turnId && ev.payload.turn.status !== "running",
      )) as AnnaServerEvent<"chat.activity">;
      const replyEv = (await client.waitForEvent(
        (ev) => ev.type === "chat.message" && ev.payload.message.senderKind === "anna",
      )) as AnnaServerEvent<"chat.message">;

      const activity = client.events.filter(
        (ev): ev is AnnaServerEvent<"chat.activity"> => ev.type === "chat.activity" && ev.payload.turn.turnId === turnId,
      );
      expect(activity.length).toBe(2);
      expect(activity[0]!.payload.turn).toMatchObject({ status: "running", endedAt: null, scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null } });
      const expectedAnnaCli = hello.snapshot!.systemState.annaCliDriver;
      const end: AgentTurnSummaryDTO = endEv.payload.turn;
      expect(end).toMatchObject({ status: "ok", stepCount: 4, toolCallCount: 3, cli: expectedAnnaCli });
      expect(typeof end.durationMs).toBe("number");

      const traceEvs = client.events.filter(
        (ev): ev is AnnaServerEvent<"chat.trace"> => ev.type === "chat.trace" && ev.payload.item.turnId === turnId,
      );
      // thought, mcp running, mcp ok, shell error, dangling running, dangling finalized at turn end
      expect(traceEvs.length).toBe(6);
      for (const ev of [...traceEvs, ...activity]) {
        expect(ev.seqId).toBe(0);
      }
      const items: AgentTraceItemDTO[] = traceEvs.map((e) => e.payload.item);
      const mcpUpdates = items.filter((i) => i.toolName === "anna_list_projects_overview");
      expect(mcpUpdates.map((i) => i.status)).toEqual(["running", "ok"]);
      expect(mcpUpdates[0]!.id).toBe(mcpUpdates[1]!.id);
      const shell = items.find((i) => i.toolName === "shell")!;
      expect(shell.status).toBe("error");
      expect(shell.result!.length).toBeLessThanOrEqual(TRACE_TEXT_MAX);
      expect(shell.args!.length).toBeLessThanOrEqual(TRACE_ARGS_MAX);
      const dangling = items.filter((i) => i.toolName === "Read");
      expect(dangling.map((i) => i.status)).toEqual(["running", "ok"]);
      expect(dangling[1]!.result).toBe("(no result reported)");

      // Not journaled: no rows, and the journal seq only advanced for journaled events
      const journaledTypes = env.daemon.sqlite.db
        .query("SELECT COUNT(*) AS n FROM event_journal WHERE event_type IN ('chat.trace', 'chat.activity')")
        .get() as { n: number };
      expect(journaledTypes.n).toBe(0);
      const journaledSince = env.daemon.journal.getEventsSince(seqBefore);
      expect(journaledSince.every((e) => e.type !== "chat.trace" && e.type !== "chat.activity")).toBe(true);
      expect(env.daemon.journal.getLatestSeqId()).toBe(seqBefore + journaledSince.length);
      const seqNow = env.daemon.journal.getLatestSeqId();
      const manual = env.daemon.traceService.startTurn({
        turnId: "turn-manual-1",
        scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
        cli: "claude",
      });
      manual.record({ id: "m1", ts: Date.now(), kind: "info", title: "notice" });
      expect(env.daemon.traceService.stats().runningTurns.map((t) => t.turnId)).toContain("turn-manual-1");
      manual.end("aborted");
      expect(env.daemon.journal.getLatestSeqId()).toBe(seqNow);
      expect(env.daemon.traceService.stats().runningTurns.map((t) => t.turnId)).not.toContain("turn-manual-1");

      // P0 #2: Reply message carries lightweight trace summary (no heavy meta.trace step array)
      const reply: MessageDTO = replyEv.payload.message;
      expect(reply.meta?.trace).toBeUndefined();
      expect(reply.meta?.traceTurnId).toBe(turnId);
      expect(reply.meta?.traceStepCount).toBe(4);
      expect(reply.meta?.traceToolCount).toBe(3);
      expect(typeof reply.meta?.traceDurationMs).toBe("number");
      const hist = await client.call("chat.history", { channel: "anna" });
      const histReply = hist.messages.find((m) => m.id === reply.id);
      expect(histReply?.meta?.trace).toBeUndefined();
      expect(histReply?.meta?.traceTurnId).toBe(turnId);
      expect(histReply?.meta?.traceStepCount).toBe(4);

      // ---- audit.list filters ----
      const byTurn = await client.call("audit.list", { turnId });
      expect(byTurn.items.length).toBe(4);
      expect(byTurn.hasMore).toBe(false);
      for (let i = 1; i < byTurn.items.length; i++) {
        expect(byTurn.items[i - 1]!.item.ts).toBeGreaterThanOrEqual(byTurn.items[i]!.item.ts);
      }
      // Default `summary` projection strips args / result / detail and flags them via `hasDetail`.
      const summaryShell = byTurn.items.find((e) => e.item.toolName === "shell")!;
      expect(byTurn.view).toBe("summary");
      expect(summaryShell.item.result).toBeUndefined();
      expect(summaryShell.item.args).toBeUndefined();
      expect(summaryShell.item.hasDetail).toBe(true);
      expect(summaryShell.scope).toEqual({ kind: "anna", id: "anna", name: "ANNA", projectId: null });
      // Expanding one row loads the complete stored step on demand.
      const detail = await client.call("audit.getDetail", { id: summaryShell.item.id, turnId });
      const persistedShell = detail.entry!;
      expect(persistedShell.item.result!.length).toBe(TRACE_TEXT_MAX);
      expect(persistedShell.scope).toEqual({ kind: "anna", id: "anna", name: "ANNA", projectId: null });
      expect((await client.call("audit.get", { id: summaryShell.item.id })).entry?.item.result).toBe(
        persistedShell.item.result,
      );
      expect((await client.call("audit.getDetail", { id: "missing-step" })).entry).toBeNull();
      // Legacy complete rows stay available via `view: "full"`.
      const fullRows = await client.call("audit.list", { turnId, view: "full" });
      expect(fullRows.items.find((e) => e.item.toolName === "shell")!.item.result!.length).toBe(TRACE_TEXT_MAX);
      // Columnar projection decodes back to the same summary rows.
      const compact = await client.call("audit.list", { turnId, view: "compact" });
      expect(compact.items).toEqual([]);
      expect(decodeAuditListCompact(compact.compact)).toEqual(byTurn.items);
      const toolsOnly = await client.call("audit.list", { turnId, kind: "tool" });
      expect(toolsOnly.items.length).toBe(3);
      expect(toolsOnly.items.every((e) => e.item.kind === "tool" && e.item.status !== "running")).toBe(true);
      const paged = await client.call("audit.list", { turnId, limit: 1 });
      expect(paged.items.length).toBe(1);
      expect(paged.hasMore).toBe(true);
      const older = await client.call("audit.list", { turnId, beforeTs: paged.items[0]!.item.ts });
      expect(older.items.every((e) => e.item.ts < paged.items[0]!.item.ts)).toBe(true);
      expect((await client.call("audit.list", { scopeKind: "bot" })).items.length).toBe(0);

      // ---- Legacy channel="project" redirects to ANNA + sub-agent scopes ----
      const repoDir = await createTestGitRepo(env.tempRoot, "TraceProj");
      const { project } = await client.call("project.create", { name: "TraceProj", rootPath: repoDir });
      const redirectedTurn = await client.call("chat.send", { channel: "project", projectId: project.id, text: "project redirect trace" });
      await client.waitForEvent(
        (ev) => ev.type === "chat.activity" && ev.payload.turn.turnId === redirectedTurn.turnId && ev.payload.turn.status !== "running",
      );
      const annaItems = await client.call("audit.list", { scopeKind: "anna", turnId: redirectedTurn.turnId! });
      expect(annaItems.items.length).toBe(4);
      expect(annaItems.items[0]!.scope).toEqual({ kind: "anna", id: "anna", name: "ANNA", projectId: null });

      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Trace worker",
        cliDriver: "codex",
      });
      const saTurn = await client.call("chat.send", { channel: "sub_agent", subAgentId: subAgent.id, text: "worker trace" });
      const saEnd = (await client.waitForEvent(
        (ev) => ev.type === "chat.activity" && ev.payload.turn.turnId === saTurn.turnId && ev.payload.turn.status !== "running",
      )) as AnnaServerEvent<"chat.activity">;
      expect(saEnd.payload.turn.scope).toMatchObject({ kind: "subagent", id: subAgent.id, projectId: project.id });
      expect(saEnd.subAgentId).toBe(subAgent.id);
      const saItems = await client.call("audit.list", { scopeKind: "subagent", scopeId: subAgent.id, turnId: saTurn.turnId! });
      expect(saItems.items.length).toBe(4);
      const saTraceEv = client.events.find(
        (ev) => ev.type === "chat.trace" && ev.payload.item.turnId === saTurn.turnId,
      ) as AnnaServerEvent<"chat.trace">;
      expect(saTraceEv.subAgentId).toBe(subAgent.id);
      expect(saTraceEv.projectId).toBe(project.id);
      await waitUntil(() =>
        env.daemon.repos.messages
          .listHistory({ channel: "sub_agent", subAgentId: subAgent.id })
          .messages.some(
            (m) =>
              m.senderKind === "worker" &&
              m.meta?.trace === undefined &&
              typeof m.meta?.traceTurnId === "string" &&
              typeof m.meta?.traceStepCount === "number",
          ),
      );

      // ---- audit.stats ----
      await waitUntil(() => env.daemon.traceService.runningTurns().length === 0);
      const stats = await client.call("audit.stats", {});
      expect(stats.runningTurns).toEqual([]);
      expect(stats.totalTurns).toBeGreaterThanOrEqual(4); // anna + captain + sub-agent (+ manual)
      expect(stats.totalToolCalls).toBeGreaterThanOrEqual(9);
      expect(typeof stats.lastTurnDurationMs).toBe("number");

      const all: AuditTraceEntryDTO[] = (await client.call("audit.list", {})).items;
      expect(new Set(all.map((e) => e.scope.kind))).toEqual(new Set(["anna", "subagent"]));

      // ---- showProcessInChat setting round-trip ----
      const upd = await client.call("settings.update", { showProcessInChat: true });
      expect(upd.settings.showProcessInChat).toBe(true);
      expect((await client.call("settings.get", {})).settings.showProcessInChat).toBe(true);
      // unrelated updates keep it
      await client.call("settings.update", { userName: "小林" });
      expect((await client.call("settings.get", {})).settings.showProcessInChat).toBe(true);
      const c2 = await TestWsClient.connect(env.wsUrl, env.token);
      const hello2 = await c2.call("system.hello", { clientName: "t23b", clientVersion: "1", lastSeqId: 0 });
      expect(hello2.snapshot?.settings?.showProcessInChat).toBe(true);
      await c2.close();
      await client.call("settings.update", { showProcessInChat: false });
      expect((await client.call("settings.get", {})).settings.showProcessInChat).toBe(false);

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 60_000);

  test("T23.7 crashed daemon's leftover running turns → aborted on boot; retention trims oldest traces", async () => {
    const env = await createTestDaemon();
    try {
      const db = env.daemon.sqlite.db;
      db.query(
        `INSERT INTO agent_turns (turn_id, scope_kind, scope_id, scope_name, project_id, cli, status, started_at)
         VALUES ('turn-crashed', 'anna', 'anna', 'ANNA', NULL, 'claude', 'running', ?)`,
      ).run(Date.now() - 5000);
      expect(env.daemon.traceService.stats().runningTurns).toEqual([]); // never counted: not this process
      env.daemon.sqlite.reconcileCrashOrphans();
      const row = env.daemon.repos.agentTraces.getTurn("turn-crashed")!;
      expect(row.status).toBe("aborted");
      expect(row.endedAt).not.toBeNull();

      const repo = env.daemon.repos.agentTraces;
      repo.maxRetainedTraces = 5;
      const scope = { kind: "anna" as const, id: "anna", name: "ANNA", projectId: null };
      for (let i = 0; i < 12; i++) {
        repo.upsertItem(scope, { id: `r${i}`, turnId: "turn-retention", ts: 1000 + i, kind: "info", title: `n${i}` });
      }
      repo.trim();
      const left = repo.list({ turnId: "turn-retention" }).items.map((e) => e.item.id);
      expect(left).toEqual(["r11", "r10", "r9", "r8", "r7"]);
      // upsert keeps one row per (turnId, id)
      repo.upsertItem(scope, { id: "r11", turnId: "turn-retention", ts: 1011, kind: "info", title: "updated" });
      const again = repo.list({ turnId: "turn-retention" }).items;
      expect(again.length).toBe(5);
      expect(again[0]!.item.title).toBe("updated");
    } finally {
      await env.cleanup();
    }
  });
});
