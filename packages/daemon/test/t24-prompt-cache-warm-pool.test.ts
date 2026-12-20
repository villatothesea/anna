/**
 * T24: prompt-cache safety + warm ACP session pool + capped continuity handoff + native token usage.
 * Uses a fake ACP agent (raw NDJSON, spawned with the real bun executable — never a .cmd shim).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { computeCacheHitPct, type MessageDTO } from "@anna/shared";
import { resolveAnnaPaths } from "../src/config/paths.ts";
import { AcpStdioDriver } from "../src/harness/acp-driver.ts";
import { AgyCliDriver } from "../src/harness/agy-driver.ts";
import { CLAUDE_STALE_RESUME_RE, ClaudeCliDriver } from "../src/harness/claude-driver.ts";
import { CODEX_STALE_RESUME_RE, CodexCliDriver } from "../src/harness/codex-driver.ts";
import type { AgentTurnEvent, AgentTurnRequest, AgentTurnResult } from "../src/harness/driver.interface.ts";
import {
  buildAnnaGlobalSystemPrompt,
  buildAnnaStateBlock,
  buildCaptainStateBlock,
  buildCaptainSystemPrompt,
} from "../src/harness/prompt-builder.ts";
import { composeTurnInput } from "../src/harness/turn-input.ts";
import { acpUsage, ClaudeUsageAccumulator, codexUsage, sumUsage } from "../src/harness/usage.ts";
import { isProcessAlive, ProcessTreeRegistry } from "../src/harness/win32-job.ts";
import { buildRecentConversationHandoff, resolveResumableSid } from "../src/orchestrator/continuity.ts";
import type { ProjectRecord } from "../src/db/repos/project.repo.ts";
import { createTempDir, createTestDaemon, waitUntil } from "./helpers.ts";

const SYS = "# STABLE-SYSTEM-PROMPT-MARKER\nYou are a test bot.";
const HANDOFF = "<recent_conversation_handoff>\n[user] remember ZEBRA-42\n</recent_conversation_handoff>";

// ---------------------------------------------------------------------------------------------
// Fake ACP agent: logs every inbound request/notification (with its pid) to FAKE_ACP_LOG.
// ---------------------------------------------------------------------------------------------
const FAKE_AGENT = `
import { appendFileSync } from "node:fs";
const LOG = process.env.FAKE_ACP_LOG;
const pid = process.pid;
let buf = "";
let counter = 0;
let mcp = null;
let prompts = 0;
const pending = new Map();
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
const log = (o) => appendFileSync(LOG, JSON.stringify({ pid, t: Date.now(), ...o }) + "\\n");
const configOptions = (model = "m-a", thought = "low") => [
  { id: "model", name: "Model", category: "model", type: "select", currentValue: model,
    options: [{ value: "m-a", name: "M A" }, { value: "m-b", name: "M B" }] },
  { id: "thought_level", name: "Thinking", category: "thought_level", type: "select", currentValue: thought,
    options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
];
async function onPrompt(msg) {
  const sid = msg.params.sessionId;
  const text = msg.params.prompt.map((p) => p.text).join("");
  prompts += 1;
  log({ method: "session/prompt", sessionId: sid, text, phase: "start" });
  let mcpStatus = "-";
  if (text.includes("CALL_MCP") && mcp) {
    const auth = (mcp.headers || []).find((h) => h.name === "Authorization");
    const res = await fetch(mcp.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: auth ? auth.value : "" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "anna_list_projects_overview", arguments: {} } }),
    });
    mcpStatus = String(res.status);
  }
  const finish = (stopReason) => {
    pending.delete(sid);
    log({ method: "session/prompt", sessionId: sid, phase: "end", stopReason });
    send({ id: msg.id, result: { stopReason, usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 900, cachedWriteTokens: 0, thoughtTokens: 5, totalTokens: 1020 } } });
  };
  const delay = text.includes("IGNORE_CANCEL") ? 6000 : text.includes("SLOW") ? 2500 : text.includes("BRIEF") ? 700 : 0;
  send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "reply#" + prompts + " mcp=" + mcpStatus } } } });
  if (delay === 0) return finish("end_turn");
  const timer = setTimeout(() => finish("end_turn"), delay);
  pending.set(sid, { timer, ignoreCancel: text.includes("IGNORE_CANCEL"), cancel: () => { clearTimeout(timer); finish("cancelled"); } });
}
function handle(msg) {
  if (msg.method && msg.id === undefined) {
    log({ method: msg.method, params: msg.params });
    if (msg.method === "session/cancel") {
      const p = pending.get(msg.params.sessionId);
      if (p && !p.ignoreCancel) p.cancel();
    }
    return;
  }
  if (msg.id === undefined || !msg.method) return;
  if (msg.method !== "session/prompt") log({ method: msg.method, params: msg.params });
  switch (msg.method) {
    case "initialize":
      return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } } } });
    case "session/new": {
      mcp = (msg.params.mcpServers || [])[0] || null;
      const sessionId = "fake-sid-" + pid + "-" + (++counter);
      return send({ id: msg.id, result: { sessionId, configOptions: configOptions() } });
    }
    case "session/load":
      if (!String(msg.params.sessionId).startsWith("fake-sid-")) {
        return send({ id: msg.id, error: { code: -32002, message: "Session not found" } });
      }
      mcp = (msg.params.mcpServers || [])[0] || null;
      send({ method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "REPLAYED HISTORY" } } } });
      return send({ id: msg.id, result: { configOptions: configOptions() } });
    case "session/set_config_option":
      return send({ id: msg.id, result: { configOptions: configOptions(msg.params.configId === "model" ? msg.params.value : "m-a", msg.params.configId === "thought_level" ? msg.params.value : "low") } });
    case "session/prompt":
      return void onPrompt(msg);
    default:
      return send({ id: msg.id, error: { code: -32601, message: "not supported" } });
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
`;

interface LogLine {
  pid: number;
  t: number;
  method: string;
  sessionId?: string;
  text?: string;
  phase?: string;
  stopReason?: string;
  params?: Record<string, unknown>;
}

const dirs: string[] = [];
function setupFake() {
  const dir = createTempDir("anna-t24-");
  dirs.push(dir);
  const agentPath = join(dir, "fake-acp-agent.ts");
  writeFileSync(agentPath, FAKE_AGENT, "utf8");
  const logPath = join(dir, "acp-calls.jsonl");
  const readLog = (): LogLine[] =>
    existsSync(logPath)
      ? readFileSync(logPath, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as LogLine)
      : [];
  return { dir, agentPath, logPath, readLog };
}

type Fake = ReturnType<typeof setupFake>;

function makeReq(
  fake: Fake,
  registry: ProcessTreeRegistry,
  over: Partial<AgentTurnRequest> & { prompt: string },
): { req: AgentTurnRequest; events: AgentTurnEvent[]; logs: () => string[] } {
  const events: AgentTurnEvent[] = [];
  const req: AgentTurnRequest = {
    cli: "antigravity",
    executablePath: process.execPath,
    cwd: fake.dir,
    systemPrompt: SYS,
    env: { ...(process.env as Record<string, string>), FAKE_ACP_LOG: fake.logPath },
    rawLogPath: join(fake.dir, "raw.jsonl"),
    processGuardKey: "t24:scope",
    sessionScopeKey: "t24:scope",
    paths: resolveAnnaPaths(join(fake.dir, ".anna")),
    processRegistry: registry,
    onEvent: (e) => events.push(e),
    ...over,
  };
  return { req, events, logs: () => events.flatMap((e) => (e.type === "log" ? [`${e.log.tag}:${e.log.msg}`] : [])) };
}

const prompts = (lines: LogLine[]) => lines.filter((l) => l.method === "session/prompt" && l.phase === "start");
const count = (lines: LogLine[], method: string) => lines.filter((l) => l.method === method).length;
const pidsOf = (lines: LogLine[]) => [...new Set(lines.map((l) => l.pid))];

afterAll(() => {
  // temp dirs are tiny; leave them to the OS temp cleaner if a handle is still closing
});

describe("T24.A warm ACP session pool (fake agent)", () => {
  test("T24.1 two turns, same scope → ONE spawn, ONE session/new, TWO session/prompt; 2nd prompt has no system prompt / handoff; state_update only when changed", async () => {
    const fake = setupFake();
    const registry = new ProcessTreeRegistry();
    const driver = new AcpStdioDriver();
    try {
      const t1 = makeReq(fake, registry, { prompt: "hello one", stateUpdate: "STATE-A", newSessionPreamble: HANDOFF });
      const r1 = await driver.runAcpTurn(t1.req, [fake.agentPath]);
      expect(r1.exitCode).toBe(0);
      expect(r1.text).toBe("reply#1 mcp=-");
      expect(r1.startedNewSession).toBe(true);
      expect(r1.usedPreamble).toBe(true);
      expect(driver.pool.size).toBe(1);

      const t2 = makeReq(fake, registry, {
        prompt: "hello two",
        externalSid: r1.externalSid,
        stateUpdate: "STATE-A",
        newSessionPreamble: HANDOFF,
      });
      const r2 = await driver.runAcpTurn(t2.req, [fake.agentPath]);
      expect(r2.exitCode).toBe(0);
      expect(r2.externalSid).toBe(r1.externalSid);
      expect(r2.startedNewSession).toBe(false);
      expect(r2.usedPreamble).toBe(false);
      expect(t2.logs().some((l) => l.includes(`reuse warm session ${r1.externalSid}`))).toBe(true);

      const t3 = makeReq(fake, registry, { prompt: "hello three", externalSid: r1.externalSid, stateUpdate: "STATE-B" });
      await driver.runAcpTurn(t3.req, [fake.agentPath]);

      const log = fake.readLog();
      expect(pidsOf(log).length).toBe(1);
      expect(count(log, "initialize")).toBe(1);
      expect(count(log, "session/new")).toBe(1);
      expect(count(log, "session/load")).toBe(0);
      const p = prompts(log);
      expect(p.length).toBe(3);
      // 1st prompt of a NEW session: system prompt + handoff + input + state
      expect(p[0]!.text).toContain("STABLE-SYSTEM-PROMPT-MARKER");
      expect(p[0]!.text).toContain("<recent_conversation_handoff>");
      expect(p[0]!.text).toContain("<state_update>\nSTATE-A\n</state_update>");
      expect(p[0]!.text!.indexOf("hello one")).toBeLessThan(p[0]!.text!.indexOf("<state_update>"));
      // warm reuse: only the new input (state unchanged → no state_update)
      expect(p[1]!.text).toBe("hello two");
      // state changed → appended after the input
      expect(p[2]!.text).toBe("hello three\n\n<state_update>\nSTATE-B\n</state_update>");
      // usage from the session/prompt result
      expect(r2.usage).toEqual({ inputTokens: 100, cacheCreationTokens: 0, cacheReadTokens: 900, outputTokens: 20, thinkingTokens: 5 });
    } finally {
      await driver.shutdown();
    }
    expect(driver.pool.size).toBe(0);
  }, 30_000);

  test("T24.2 idle eviction → process gone; next turn cold-starts with session/load (no system prompt re-inline)", async () => {
    const fake = setupFake();
    const registry = new ProcessTreeRegistry();
    const driver = new AcpStdioDriver({ idleMs: 300 });
    try {
      const r1 = await driver.runAcpTurn(makeReq(fake, registry, { prompt: "first" }).req, [fake.agentPath]);
      const pid1 = driver.pool.pids()[0]!;
      expect(isProcessAlive(pid1)).toBe(true);
      await waitUntil(() => driver.pool.size === 0, 8000);
      await waitUntil(() => !isProcessAlive(pid1), 8000);

      const t2 = makeReq(fake, registry, { prompt: "second", externalSid: r1.externalSid, newSessionPreamble: HANDOFF });
      const r2 = await driver.runAcpTurn(t2.req, [fake.agentPath]);
      expect(r2.exitCode).toBe(0);
      expect(r2.externalSid).toBe(r1.externalSid);
      expect(r2.startedNewSession).toBe(false);
      expect(r2.text).not.toContain("REPLAYED");
      const log = fake.readLog();
      expect(pidsOf(log).length).toBe(2);
      expect(count(log, "session/load")).toBe(1);
      const p = prompts(log);
      expect(p[1]!.text).toBe("second"); // loaded session already has system prompt + history; no handoff
    } finally {
      await driver.shutdown();
    }
  }, 30_000);

  test("T24.3 model change → old process killed, new one created; CLI change → old killed; fresh (unscoped) → never pooled", async () => {
    const fake = setupFake();
    const registry = new ProcessTreeRegistry();
    const driver = new AcpStdioDriver();
    try {
      const r1 = await driver.runAcpTurn(makeReq(fake, registry, { prompt: "a", modelId: "m-a" }).req, [fake.agentPath]);
      const pidA = driver.pool.pids()[0]!;
      const t2 = makeReq(fake, registry, { prompt: "b", modelId: "m-b", externalSid: r1.externalSid });
      const r2 = await driver.runAcpTurn(t2.req, [fake.agentPath]);
      expect(r2.exitCode).toBe(0);
      expect(t2.logs().some((l) => l.includes("config changed → evict warm session"))).toBe(true);
      expect(isProcessAlive(pidA)).toBe(false);
      const pidB = driver.pool.pids()[0]!;
      expect(pidB).not.toBe(pidA);
      expect(fake.readLog().filter((l) => l.method === "session/load").length).toBe(1); // cold resume on the new process

      // Same scope, another CLI → the old warm process is killed before the new one exists
      const r3 = await driver.runAcpTurn(
        makeReq(fake, registry, { prompt: "c", cli: "opencode", modelId: "m-b" }).req,
        [fake.agentPath],
      );
      expect(r3.exitCode).toBe(0);
      expect(isProcessAlive(pidB)).toBe(false);
      expect(driver.pool.size).toBe(1);

      // fresh: no sessionScopeKey → cold one-shot, never enters the pool
      await driver.shutdown();
      const fresh = new AcpStdioDriver();
      const before = pidsOf(fake.readLog()).length;
      const rf = await fresh.runAcpTurn(
        makeReq(fake, registry, { prompt: "fresh", sessionScopeKey: undefined }).req,
        [fake.agentPath],
      );
      expect(rf.exitCode).toBe(0);
      expect(fresh.pool.size).toBe(0);
      const pids = pidsOf(fake.readLog());
      expect(pids.length).toBe(before + 1);
      await waitUntil(() => !isProcessAlive(pids.at(-1)!), 8000);
    } finally {
      await driver.shutdown();
    }
  }, 40_000);

  test("T24.4 concurrent turns on one scope are serialized; abort → session/cancel keeps the entry; unsettled abort evicts", async () => {
    const fake = setupFake();
    const registry = new ProcessTreeRegistry();
    const driver = new AcpStdioDriver();
    try {
      const r0 = await driver.runAcpTurn(makeReq(fake, registry, { prompt: "warmup" }).req, [fake.agentPath]);
      const sid = r0.externalSid;
      const [ra, rb] = await Promise.all([
        driver.runAcpTurn(makeReq(fake, registry, { prompt: "BRIEF A", externalSid: sid }).req, [fake.agentPath]),
        driver.runAcpTurn(makeReq(fake, registry, { prompt: "BRIEF B", externalSid: sid }).req, [fake.agentPath]),
      ]);
      expect(ra.exitCode).toBe(0);
      expect(rb.exitCode).toBe(0);
      const log = fake.readLog().filter((l) => l.method === "session/prompt");
      const startB = log.find((l) => l.phase === "start" && l.text === "BRIEF B")!;
      const startA = log.find((l) => l.phase === "start" && l.text === "BRIEF A")!;
      const first = startA.t <= startB.t ? startA : startB;
      const second = first === startA ? startB : startA;
      const endFirst = log.filter((l) => l.phase === "end")[1]!; // [0] = warmup
      expect(endFirst.t).toBeLessThanOrEqual(second.t);
      expect(first.t).toBeLessThan(second.t);
      expect(pidsOf(fake.readLog()).length).toBe(1);

      // abort a slow turn: session/cancel → prompt settles "cancelled" → entry survives
      const pid = driver.pool.pids()[0]!;
      const ctrl = new AbortController();
      const slow = driver.runAcpTurn(
        makeReq(fake, registry, { prompt: "SLOW", externalSid: sid, signal: ctrl.signal }).req,
        [fake.agentPath],
      );
      await Bun.sleep(400);
      ctrl.abort();
      const rs = await slow;
      expect(rs.aborted).toBe(true);
      expect(fake.readLog().some((l) => l.method === "session/cancel")).toBe(true);
      expect(driver.pool.size).toBe(1);
      expect(driver.pool.pids()[0]).toBe(pid);
      const rAfter = await driver.runAcpTurn(makeReq(fake, registry, { prompt: "after cancel", externalSid: sid }).req, [fake.agentPath]);
      expect(rAfter.exitCode).toBe(0);
      expect(pidsOf(fake.readLog()).length).toBe(1);

      // abort that does not settle within the grace period → hard-kill + evict
      const ctrl2 = new AbortController();
      const stuck = driver.runAcpTurn(
        makeReq(fake, registry, { prompt: "IGNORE_CANCEL", externalSid: sid, signal: ctrl2.signal }).req,
        [fake.agentPath],
      );
      await Bun.sleep(400);
      ctrl2.abort();
      const rStuck = await stuck;
      expect(rStuck.aborted).toBe(true);
      expect(driver.pool.size).toBe(0);
      await waitUntil(() => !isProcessAlive(pid), 8000);
    } finally {
      await driver.shutdown();
    }
  }, 40_000);

  test("T24.5 stale sid → session/load fails → session/new WITH handoff; warm reuse never re-injects it", async () => {
    const fake = setupFake();
    const registry = new ProcessTreeRegistry();
    const driver = new AcpStdioDriver();
    try {
      const t1 = makeReq(fake, registry, { prompt: "hi after switch", externalSid: "claude-foreign-sid", newSessionPreamble: HANDOFF });
      const r1 = await driver.runAcpTurn(t1.req, [fake.agentPath]);
      expect(r1.exitCode).toBe(0);
      expect(r1.startedNewSession).toBe(true);
      expect(r1.usedPreamble).toBe(true);
      expect(t1.logs().some((l) => l.startsWith("warn:session/load failed"))).toBe(true);
      const r2 = await driver.runAcpTurn(
        makeReq(fake, registry, { prompt: "next", externalSid: r1.externalSid, newSessionPreamble: HANDOFF }).req,
        [fake.agentPath],
      );
      expect(r2.usedPreamble).toBe(false);
      const p = prompts(fake.readLog());
      expect(p[0]!.text).toContain("ZEBRA-42");
      expect(p[1]!.text).toBe("next");
    } finally {
      await driver.shutdown();
    }
  }, 30_000);
});

describe("T24.B MCP auth + daemon lifecycle", () => {
  test("T24.6 pooled session keeps a valid MCP lease on turn 2 (per-turn tokens are revoked); lease revoked on eviction", async () => {
    const env = await createTestDaemon();
    const fake = setupFake();
    const driver = new AcpStdioDriver();
    const gw = env.daemon.mcpGateway;
    const leases: string[] = [];
    try {
      const turn = async (prompt: string, externalSid: string | null) => {
        const perTurn = gw.issueSessionToken({ roleScope: "anna" });
        const { req } = makeReq(fake, env.daemon.processRegistry, {
          prompt,
          externalSid,
          mcpUrl: `${env.httpUrl}/mcp?st=${perTurn.token}`,
          mcpSessionToken: perTurn.token,
          mcpSessionLease: () => {
            const s = gw.issueSessionToken({ roleScope: "anna" });
            leases.push(s.token);
            return { token: s.token, release: () => gw.revokeSessionToken(s.token) };
          },
        });
        const res = await driver.runAcpTurn(req, [fake.agentPath]);
        gw.revokeSessionToken(perTurn.token); // exactly what the orchestrators do in `finally`
        return { res, perTurn: perTurn.token };
      };
      const t1 = await turn("CALL_MCP first", null);
      expect(t1.res.text).toContain("mcp=200");
      const t2 = await turn("CALL_MCP second", t1.res.externalSid);
      expect(t2.res.text).toContain("mcp=200"); // still authorized on the warm session
      expect(leases.length).toBe(1);
      // control: the per-turn token of turn 1 really is dead now
      const dead = await fetch(`${env.httpUrl}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${t1.perTurn}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(dead.status).toBe(401);
      expect(gw.getSession(leases[0]!)).not.toBeNull();
      await driver.pool.evictAll();
      expect(gw.getSession(leases[0]!)).toBeNull();
    } finally {
      await driver.shutdown();
      await env.cleanup();
    }
  }, 40_000);

  test("T24.7 daemon stop closes the warm pool → zero leftover agent processes", async () => {
    const env = await createTestDaemon();
    const fake = setupFake();
    const agy = env.daemon.driverFactory.getRealDriver("antigravity") as AgyCliDriver;
    const acp = (agy as unknown as { acp: AcpStdioDriver }).acp;
    const res = await acp.runAcpTurn(makeReq(fake, env.daemon.processRegistry, { prompt: "x" }).req, [fake.agentPath]);
    expect(res.exitCode).toBe(0);
    expect(agy.acpPool.size).toBe(1);
    const pid = agy.acpPool.pids()[0]!;
    expect(isProcessAlive(pid)).toBe(true);
    await env.cleanup();
    expect(agy.acpPool.size).toBe(0);
    expect(agy.acpPool.isClosed).toBe(true);
    await waitUntil(() => !isProcessAlive(pid), 8000);
  }, 30_000);
});

describe("T24.C cache-safe prompt builders + handoff", () => {
  const project = {
    id: "p1",
    name: "Proj",
    slug: "proj",
    rootPath: "C:/proj",
    memoryVersion: 3,
    costSpentUsd: 1.5,
    costBudgetUsd: 10,
  } as unknown as ProjectRecord;
  const mem = [
    { id: "g2", category: "preference", content: "short replies", createdAt: 5 },
    { id: "g1", category: "redline", content: "never force push", createdAt: 5 },
  ] as never[];

  test("T24.8 stable part byte-identical when only volatile numbers change; volatile goes to the state block", () => {
    const sum = (cost: number, pending: number) => [
      { id: "p1", name: "Proj", rootPath: "C:/proj", orchestratorCli: "claude", pendingDecisionsCount: pending, subAgentsCount: 2, costSpentUsd: cost, costBudgetUsd: 10 },
    ];
    const a = buildAnnaGlobalSystemPrompt({ globalMemory: mem, projectsSummary: sum(1, 0), userName: "Lin" });
    const b = buildAnnaGlobalSystemPrompt({ globalMemory: [...mem].reverse(), projectsSummary: sum(7.77, 9), userName: "Lin" });
    expect(a).toBe(b);
    expect(a).not.toMatch(/cost=|pendingDecisions=/);
    expect(a).toContain("<state_update>");
    expect(buildAnnaStateBlock({ projectsSummary: sum(1, 0) })).not.toBe(buildAnnaStateBlock({ projectsSummary: sum(7.77, 9) }));
    expect(buildAnnaStateBlock({ projectsSummary: sum(7.77, 9) })).toContain("cost=$7.77");
    expect(buildAnnaStateBlock({ projectsSummary: sum(7.77, 9) })).not.toContain("/$10.00");

    const agents = (status: string, add: number) =>
      [{ id: "s1", code: "W1", role: "dev", roleLabel: "Dev", cliDriver: "claude", status, branch: "b", diffAdd: add, diffDel: 0, scopeViolations: [] }] as never[];
    const c1 = buildCaptainSystemPrompt({ project, globalMemory: mem, projectMemory: [], subAgents: agents("running", 1), userName: null });
    const c2 = buildCaptainSystemPrompt({ project, globalMemory: mem, projectMemory: [], subAgents: agents("review", 99), userName: null });
    expect(c1).toBe(c2);
    expect(c1).not.toContain("W1");
    const s1 = buildCaptainStateBlock({ project, subAgents: agents("running", 1) });
    expect(s1).toContain("status=running");
    expect(s1).toContain("+1/-0");
  });

  test("T24.9 handoff: built from history, capped (≤10 msgs, ≤~400 chars each, ≤3000 total), excludes the current input", () => {
    const msgs: MessageDTO[] = [];
    for (let i = 0; i < 30; i++) {
      msgs.push({ senderKind: i % 2 === 0 ? "human" : "anna", contentMd: `m${i} ${"x".repeat(1000)}` } as MessageDTO);
    }
    msgs.push({ senderKind: "human", contentMd: "CURRENT INPUT" } as MessageDTO);
    const h = buildRecentConversationHandoff(msgs, { currentPrompt: "CURRENT INPUT", assistantKinds: ["anna"] })!;
    expect(h.startsWith("<recent_conversation_handoff>")).toBe(true);
    expect(h.length).toBeLessThanOrEqual(3000);
    expect(h).not.toContain("CURRENT INPUT");
    const lines = h.split("\n").filter((l) => l.startsWith("["));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.length).toBeLessThanOrEqual(10);
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(412);
    expect(h).toContain("m29"); // newest kept, oldest dropped
    expect(h).not.toContain("m19 ");
    expect(buildRecentConversationHandoff([], { currentPrompt: "x", assistantKinds: ["anna"] })).toBeUndefined();
    expect(
      buildRecentConversationHandoff([{ senderKind: "human", contentMd: "only" } as MessageDTO], {
        currentPrompt: "only",
        assistantKinds: ["anna"],
      }),
    ).toBeUndefined();

    expect(resolveResumableSid("s", "claude", "antigravity")).toEqual({ externalSid: null, cliSwitched: true });
    expect(resolveResumableSid("s", null, "antigravity")).toEqual({ externalSid: "s", cliSwitched: false });
    expect(resolveResumableSid(null, "claude", "claude")).toEqual({ externalSid: null, cliSwitched: false });
  });

  test("T24.10 composeTurnInput: handoff only on a new session; system_update only when the stable prompt changed", () => {
    const base = {
      cli: "codex",
      processGuardKey: "k-compose",
      sessionScopeKey: "k-compose",
      prompt: "Q",
      systemPrompt: "SYS-V1",
      newSessionPreamble: HANDOFF,
      stateUpdate: "ST1",
    } as unknown as AgentTurnRequest;
    const n = composeTurnInput(base, { newSession: true, inlineSystemPrompt: true });
    expect(n.text).toContain("SYS-V1");
    expect(n.text).toContain("ZEBRA-42");
    n.commit("sid-c");
    const r = composeTurnInput(base, { newSession: false, resumeSessionId: "sid-c", inlineSystemPrompt: true });
    expect(r.text).toBe("Q");
    const changed = composeTurnInput({ ...base, systemPrompt: "SYS-V2" } as AgentTurnRequest, {
      newSession: false,
      resumeSessionId: "sid-c",
      inlineSystemPrompt: true,
    });
    expect(changed.text).toBe("<system_update>\nSYS-V2\n</system_update>\n\nQ");
    // claude passes the system prompt out of band: never inlined
    const c = composeTurnInput(base, { newSession: true, inlineSystemPrompt: false });
    expect(c.text).not.toContain("SYS-V1");
    expect(c.text).toContain("ZEBRA-42");
  });

  test("T24.11 claude / codex stale resume → retry as a NEW session (handoff eligible); signatures match the real CLI strings", async () => {
    expect(CLAUDE_STALE_RESUME_RE.test("No conversation found with session ID: 1234-abcd")).toBe(true);
    expect(CODEX_STALE_RESUME_RE.test("Error: no rollout found for thread id 0199-xyz")).toBe(true);
    expect(CODEX_STALE_RESUME_RE.test("thread not found: 0199-xyz")).toBe(true);
    expect(CODEX_STALE_RESUME_RE.test("No saved session found with ID 0199")).toBe(true);
    expect(CLAUDE_STALE_RESUME_RE.test("rate limit exceeded")).toBe(false);

    for (const Driver of [ClaudeCliDriver, CodexCliDriver]) {
      const d = new Driver();
      const calls: Array<string | null> = [];
      (d as unknown as { runOnce: unknown }).runOnce = async (_req: unknown, _m: boolean, resumeSid: string | null) => {
        calls.push(resumeSid);
        const result: AgentTurnResult = resumeSid
          ? { text: "", externalSid: null, costUsd: 0, exitCode: 1, aborted: false }
          : { text: "fresh", externalSid: "new-sid", costUsd: 0, exitCode: 0, aborted: false, startedNewSession: true, usedPreamble: true };
        return { result, modelRejected: false, staleResume: Boolean(resumeSid) };
      };
      const res = await d.runTurn({ prompt: "hi", externalSid: "stale", onEvent: () => {} } as unknown as AgentTurnRequest);
      expect(calls).toEqual(["stale", null]);
      expect(res.externalSid).toBe("new-sid");
      expect(res.usedPreamble).toBe(true);
    }
  });
});

describe("T24.D native token usage", () => {
  test("T24.12 parsers on real-shaped samples (claude / codex / agy ACP / agy print)", () => {
    // claude stream-json (shapes from a real Claude Code 2.x run)
    const acc = new ClaudeUsageAccumulator();
    const u1 = { input_tokens: 2, cache_creation_input_tokens: 12377, cache_read_input_tokens: 17596, output_tokens: 9 };
    acc.onAssistant({ id: "msg_1", usage: u1 });
    acc.onAssistant({ id: "msg_1", usage: u1 }); // second content block of the same API call → not double-counted
    acc.onAssistant({ id: "msg_2", usage: { input_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 29973, output_tokens: 40 } });
    expect(acc.total()).toEqual({ inputTokens: 7, cacheCreationTokens: 12377, cacheReadTokens: 47569, outputTokens: 49, thinkingTokens: null });
    acc.onResult({
      input_tokens: 2,
      cache_creation_input_tokens: 12377,
      cache_read_input_tokens: 17596,
      output_tokens: 16,
      output_tokens_details: { thinking_tokens: 0 },
    });
    expect(acc.total()).toEqual({ inputTokens: 2, cacheCreationTokens: 12377, cacheReadTokens: 17596, outputTokens: 16, thinkingTokens: 0 });

    // codex turn.completed: input_tokens INCLUDES cached
    expect(codexUsage({ input_tokens: 12000, cached_input_tokens: 9000, output_tokens: 300, reasoning_output_tokens: 120 })).toEqual({
      inputTokens: 3000,
      cacheCreationTokens: null,
      cacheReadTokens: 9000,
      outputTokens: 300,
      thinkingTokens: 120,
    });
    expect(codexUsage({ input_tokens: 10, output_tokens: 2 })!.thinkingTokens).toBeNull();

    // agy acp 1.5.x session/prompt result
    expect(acpUsage({ inputTokens: 9915, outputTokens: 1249, cachedReadTokens: 40528, cachedWriteTokens: 0, thoughtTokens: 974, totalTokens: 51692 })).toEqual({
      inputTokens: 9915,
      cacheCreationTokens: 0,
      cacheReadTokens: 40528,
      outputTokens: 1249,
      thinkingTokens: 974,
    });
    expect(acpUsage(undefined)).toBeNull();
    expect(acpUsage({})).toBeNull();

    // agy --print result envelope
    const agy = new AgyCliDriver();
    const parsed = agy.parseAgyChunk(
      JSON.stringify({ event: "result", result: { conversation_id: "c", status: "SUCCESS", response: "ok", usage: { inputTokens: 5, outputTokens: 1 } } }),
    );
    expect(parsed.usage).toEqual({ inputTokens: 5, cacheCreationTokens: null, cacheReadTokens: null, outputTokens: 1, thinkingTokens: null });
    expect(agy.parseAgyChunk(JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "ok" } })).usage).toBeUndefined();
  });

  test("T24.13 computeCacheHitPct: null / zero cases; sumUsage keeps unreported fields null", () => {
    expect(computeCacheHitPct(null)).toBeNull();
    expect(computeCacheHitPct({ inputTokens: 10, cacheCreationTokens: null, cacheReadTokens: null, outputTokens: 1 })).toBeNull();
    expect(computeCacheHitPct({ inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 })).toBeNull();
    expect(computeCacheHitPct({ inputTokens: 100, cacheCreationTokens: 0, cacheReadTokens: 900, outputTokens: 1 })).toBe(90);
    expect(sumUsage([null, { inputTokens: 1, cacheCreationTokens: null, cacheReadTokens: 2, outputTokens: null }])).toEqual({
      inputTokens: 1,
      cacheCreationTokens: null,
      cacheReadTokens: 2,
      outputTokens: null,
      thinkingTokens: null,
    });
    expect(sumUsage([null, undefined])).toBeNull();
  });
});

describe("T24.E orchestrator integration (fixture drivers)", () => {
  test("T24.14 ANNA: stable system prompt + state_update, pool opt-in, CLI switch → no foreign sid + handoff; fresh → none", async () => {
    const seen: AgentTurnRequest[] = [];
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        seen.push(req);
        const sid = req.externalSid ?? `${req.cli}-sid-${seen.length}`;
        req.onEvent({ type: "session_id", sessionId: sid });
        return { text: `ok ${seen.length}`, externalSid: sid, costUsd: 0, exitCode: 0, aborted: false };
      },
    });
    try {
      env.daemon.repos.settings.setAnnaCliDriver("claude");
      await env.daemon.commandBus.sendChat({ channel: "anna", text: "remember ZEBRA-42 please" });
      await waitUntil(() => seen.length === 1);
      await waitUntil(() => env.daemon.repos.settings.get().annaStatus === "idle");
      const r1 = seen[0]!;
      expect(r1.sessionScopeKey).toBe("anna:global");
      expect(typeof r1.mcpSessionLease).toBe("function");
      expect(r1.systemPrompt).not.toMatch(/cost=\$|pendingDecisions=/);
      expect(r1.stateUpdate).toContain("[Active Projects");
      expect(r1.newSessionPreamble).toBeUndefined(); // no prior conversation
      expect(env.daemon.repos.settings.getAnnaSidBinding()).toEqual({ sid: "claude-sid-1", cli: "claude" });

      // switch ANNA to antigravity → the claude sid must NOT reach agy; handoff is offered
      env.daemon.repos.settings.setAnnaCliDriver("antigravity");
      expect(env.daemon.repos.settings.getAnnaSidBinding().cli).toBe("claude");
      await env.daemon.commandBus.sendChat({ channel: "anna", text: "what was the codeword?" });
      await waitUntil(() => seen.length === 2);
      await waitUntil(() => env.daemon.repos.settings.getAnnaSidBinding().cli === "antigravity");
      const r2 = seen[1]!;
      expect(r2.cli).toBe("antigravity");
      expect(r2.externalSid).toBeNull();
      expect(r2.newSessionPreamble).toContain("<recent_conversation_handoff>");
      expect(r2.newSessionPreamble).toContain("ZEBRA-42");
      expect(r2.newSessionPreamble).not.toContain("what was the codeword?");
      expect(r1.systemPrompt).toBe(r2.systemPrompt); // byte-stable across turns
      await waitUntil(() => env.daemon.repos.settings.get().annaStatus === "idle");

      // reuse on the same CLI: sid passed through
      await env.daemon.annaService.runAnnaTurn({ prompt: "third", turnId: "t24-third" });
      expect(seen[2]!.externalSid).toBe("antigravity-sid-2");

      // fresh: ephemeral, no pool scope, no handoff, sid untouched
      await env.daemon.annaService.runAnnaTurn({ prompt: "fresh one", turnId: "t24-fresh", sessionMode: "fresh" });
      const rf = seen[3]!;
      expect(rf.externalSid).toBeNull();
      expect(rf.sessionScopeKey).toBeUndefined();
      expect(rf.mcpSessionLease).toBeUndefined();
      expect(rf.newSessionPreamble).toBeUndefined();
      expect(env.daemon.repos.settings.getAnnaSidBinding().sid).toBe("antigravity-sid-2");

      // project bot: CLI switch keeps sid + producer → next turn does not hand it over
      const proj = await env.daemon.projectService.createProject({ name: "T24P", rootPath: env.tempRoot, orchestratorCli: "claude" });
      env.daemon.repos.projects.update(proj.id, { orchestratorExternalSid: "claude-proj-sid" }); // legacy row (no producer)
      env.daemon.repos.projects.update(proj.id, { orchestratorCli: "codex" });
      const rec = env.daemon.repos.projects.getById(proj.id)!;
      expect(rec.orchestratorExternalSid).toBe("claude-proj-sid");
      expect(rec.orchestratorExternalSidCli).toBe("claude");
      expect(resolveResumableSid(rec.orchestratorExternalSid, rec.orchestratorExternalSidCli, rec.orchestratorCli).externalSid).toBeNull();
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test("T24.15 audit.stats: usage aggregates across mixed CLIs (unreported fields stay null), thinking, throughput, by scope", async () => {
    const usageByCli: Record<string, AgentTurnResult["usage"]> = {
      claude: { inputTokens: 10, cacheCreationTokens: 100, cacheReadTokens: 890, outputTokens: 50, thinkingTokens: null },
      codex: { inputTokens: 300, cacheCreationTokens: null, cacheReadTokens: 700, outputTokens: 150, thinkingTokens: 40 },
      opencode: null,
    };
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        await Bun.sleep(30);
        return { text: "ok", externalSid: null, costUsd: 0, exitCode: 0, aborted: false, usage: usageByCli[req.cli] ?? null };
      },
    });
    try {
      env.daemon.repos.settings.setAnnaCliDriver("claude");
      await env.daemon.annaService.runAnnaTurn({ prompt: "a", turnId: "u-1" });
      env.daemon.repos.settings.setAnnaCliDriver("codex");
      await env.daemon.annaService.runAnnaTurn({ prompt: "b", turnId: "u-2" });
      const proj = await env.daemon.projectService.createProject({ name: "UsageBot", rootPath: env.tempRoot, orchestratorCli: "opencode" });
      env.daemon.repos.projects.update(proj.id, { botKind: "daily" });
      const worker = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: proj.id,
        code: "USAGE-W",
        taskTitle: "Usage worker",
        cliDriver: "opencode",
        isolationMode: "direct",
        autoStart: false,
      });
      await env.daemon.commandBus.runSubAgentTurn({ subAgentId: worker.id, prompt: "c", turnId: "u-3" });
      await waitUntil(() => Boolean(env.daemon.repos.agentTraces.getTurn("u-3")?.endedAt), 5_000);

      const turn1 = env.daemon.repos.agentTraces.getTurn("u-1")!;
      expect(turn1.usage).toEqual(usageByCli.claude!);
      expect(turn1.cacheHitPct).toBeCloseTo(89, 5);
      expect(env.daemon.repos.agentTraces.getTurn("u-3")!.usage).toBeNull();

      const stats = env.daemon.traceService.stats();
      const o = stats.overall!;
      expect(o.turns).toBe(3);
      expect(o.turnsWithUsage).toBe(2);
      expect(o.usage).toEqual({ inputTokens: 310, cacheCreationTokens: 100, cacheReadTokens: 1590, outputTokens: 200, thinkingTokens: 40 });
      expect(o.cacheHitPct).toBeCloseTo((1590 / (310 + 100 + 1590)) * 100, 5);
      expect(stats.usageTotals).toEqual(o.usage);
      expect(stats.cacheHitPct).toBe(o.cacheHitPct);
      expect(stats.lastTurnCacheHitPct).toBeCloseTo(70, 5); // codex turn is the newest one with usage
      const d1 = env.daemon.repos.agentTraces.getTurn("u-1")!.durationMs!;
      const d2 = env.daemon.repos.agentTraces.getTurn("u-2")!.durationMs!;
      expect(o.outputTokPerSec).toBeCloseTo(200 / ((d1 + d2) / 1000), 3);
      expect(o.avgDurationMs).not.toBeNull();

      const byCli = new Map(stats.byCli!.map((c) => [c.cli, c]));
      expect([...byCli.keys()].sort()).toEqual(["claude", "codex", "opencode"]);
      expect(byCli.get("codex")!.usage!.cacheCreationTokens).toBeNull(); // never reported → null, not 0
      expect(byCli.get("codex")!.usage!.thinkingTokens).toBe(40);
      expect(byCli.get("claude")!.usage!.thinkingTokens).toBeNull();
      expect(byCli.get("opencode")!.usage).toBeNull();
      expect(byCli.get("opencode")!.cacheHitPct).toBeNull();
      expect(byCli.get("opencode")!.outputTokPerSec).toBeNull();
      expect(byCli.get("opencode")!.turnsWithUsage).toBe(0);

      const anna = stats.byScope!.find((s) => s.scope.kind === "anna")!;
      expect(anna.turns).toBe(2);
      expect(anna.usage!.outputTokens).toBe(200);
      const subScope = stats.byScope!.find((s) => s.scope.kind === "subagent")!;
      expect(subScope.scope).toEqual({
        kind: "subagent",
        id: worker.id,
        name: worker.code,
        projectId: proj.id,
      });
      expect(subScope.turns).toBe(1);
      expect(subScope.usage).toBeNull();
    } finally {
      await env.cleanup();
    }
  }, 30_000);
});
