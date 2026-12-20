import { describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatAttachmentDTO, ChatQueueItemDTO } from "@anna/shared";
import { resolveAnnaPaths } from "../src/config/paths.ts";
import { AcpStdioDriver } from "../src/harness/acp-driver.ts";
import type { AgentTurnEvent, AgentTurnRequest } from "../src/harness/driver.interface.ts";
import { buildAnnaGlobalSystemPrompt } from "../src/harness/prompt-builder.ts";
import { ProcessTreeRegistry } from "../src/harness/win32-job.ts";
import { STEER_FORCE_ABORT_REASON } from "../src/orchestrator/chat-queue.ts";
import { createTempDir, createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

/**
 * Fake ACP stdio agent used to test:
 * 1) `deferredSteerPending` hard timeout when a tool call stays `in_progress` forever;
 * 2) `session/cancel` settle timeout when the agent ignores `session/cancel` and never resolves `session/prompt`.
 */
const FAKE_STUBBORN_ACP_AGENT = `
let buf = "";
let counter = 0;
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");

function handle(msg) {
  if (!msg.method) return;
  if (msg.method === "session/cancel") {
    const mode = process.env.FAKE_CANCEL_MODE || "settle";
    if (mode === "settle" && globalThis.__pendingPromptId !== undefined) {
      const id = globalThis.__pendingPromptId;
      globalThis.__pendingPromptId = undefined;
      send({ id, result: { stopReason: "cancelled" } });
    }
    // mode === "hang": deliberately ignore session/cancel and never respond to session/prompt
    return;
  }
  if (msg.id === undefined) return;
  switch (msg.method) {
    case "initialize":
      return send({
        id: msg.id,
        result: { protocolVersion: 1, agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } } },
      });
    case "session/new":
      return send({ id: msg.id, result: { sessionId: "stubborn-sid-" + (++counter) } });
    case "session/prompt": {
      const sid = msg.params.sessionId;
      globalThis.__pendingPromptId = msg.id;
      send({
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "stuck-tool-1",
            title: "MCP Tool anna_dispatch_to_project",
            status: "in_progress",
          },
        },
      });
      // Deliberately never finish tool_call or session/prompt unless session/cancel settles it.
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

async function callAnnaMcpTool(
  httpUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = await fetch(`${httpUrl}/mcp?st=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { result?: { content?: Array<{ text: string }> } };
  const raw = body.result?.content?.[0]?.text ?? "{}";
  return JSON.parse(raw) as Record<string, unknown>;
}

describe("T43: chat.queue.update, immediate steer hardening, and async anna_dispatch_to_project", () => {
  test("T43.1 chat.queue.update edits queued text, preserves attachments by default, updates attachments when provided, and broadcasts chat.queueUpdated", async () => {
    let releaseFirst: (() => void) | null = null;
    const seenPrompts: string[] = [];

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        seenPrompts.push(req.prompt);
        if (req.prompt.includes("[block]")) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
          return { text: "first done", externalSid: "q-upd-sid", costUsd: 0, exitCode: 0, aborted: false };
        }
        return { text: `ok: ${req.prompt}`, externalSid: "q-upd-sid", costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const getQueueEvents = () =>
        client.events.filter(
          (ev): ev is Extract<(typeof client.events)[number], { type: "chat.queueUpdated" }> =>
            ev.type === "chat.queueUpdated",
        );

      // Start blocking turn
      await client.call("chat.send", { channel: "anna", text: "hold on [block]" });
      await waitUntil(() => releaseFirst !== null, 5000);

      // Enqueue an item with an attachment
      const att1: ChatAttachmentDTO = {
        id: "att-1",
        name: "spec.md",
        kind: "markdown",
        path: "E:/tmp/spec.md",
      };
      const queued = await client.call("chat.send", {
        channel: "anna",
        text: "original queued text",
        attachments: [att1],
      });
      expect(queued.queued).not.toBeNull();
      const queueId = queued.queued!.id;

      // 1) Update text only → original attachment MUST be preserved & chat.queueUpdated broadcast
      const eventsBeforeUpdate = getQueueEvents().length;
      const upd1 = await client.call("chat.queue.update", {
        queueId,
        text: "edited queued text v1",
      });
      expect(upd1.updated).toBe(true);
      expect(upd1.conversationKey).toBe("anna:global");
      expect(upd1.items).toHaveLength(1);
      expect(upd1.items[0]!.text).toBe("edited queued text v1");
      expect(upd1.items[0]!.attachments?.map((a) => a.name)).toEqual(["spec.md"]);

      await waitUntil(() => getQueueEvents().length > eventsBeforeUpdate, 3000);
      const latestQueueEv = getQueueEvents()[getQueueEvents().length - 1]!;
      expect(latestQueueEv.payload.items[0]!.text).toBe("edited queued text v1");

      // 2) Update text + attachments → attachments replaced
      const att2: ChatAttachmentDTO = {
        id: "att-2",
        name: "notes.txt",
        kind: "file",
        path: "E:/tmp/notes.txt",
      };
      const upd2 = await client.call("chat.queue.update", {
        queueId,
        text: "edited queued text v2",
        attachments: [att2],
      });
      expect(upd2.updated).toBe(true);
      expect(upd2.items[0]!.text).toBe("edited queued text v2");
      expect(upd2.items[0]!.attachments?.map((a) => a.name)).toEqual(["notes.txt"]);

      // 3) Unknown queueId → updated: false
      const missing = await client.call("chat.queue.update", {
        queueId: "cq_nonexistent",
        text: "nope",
      });
      expect(missing.updated).toBe(false);
      expect(missing.items).toEqual([]);

      // 4) Release first turn → drained turn uses edited text + replaced attachment
      releaseFirst!();
      await waitUntil(
        () => seenPrompts.some((p) => p.includes("edited queued text v2")) && !env.daemon.commandBus.isConversationBusy("anna:global"),
        5000,
      );
      const drainedPrompt = seenPrompts.find((p) => p.includes("edited queued text v2"))!;
      expect(drainedPrompt).toContain("notes.txt");
      expect(drainedPrompt).not.toContain("original queued text");

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T43.2 Tool-Safe Steer hard timeout forces abort when an in-progress tool never finishes, then drains steer", async () => {
    let abortReasonSeen: unknown = null;
    const seenPrompts: string[] = [];

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        seenPrompts.push(req.prompt);
        if (req.prompt.includes("[hung-tool]")) {
          req.onEvent({
            type: "trace",
            item: {
              id: "hung-tool-call-1",
              ts: Date.now(),
              kind: "tool",
              title: "MCP Tool anna_dispatch_to_project",
              toolName: "anna_dispatch_to_project",
              status: "running",
            },
          });
          await new Promise<void>((resolve) => {
            if (req.signal?.aborted) {
              abortReasonSeen = req.signal.reason;
              resolve();
              return;
            }
            req.signal?.addEventListener(
              "abort",
              () => {
                abortReasonSeen = req.signal?.reason;
                resolve();
              },
              { once: true },
            );
          });
          return { text: "partial before timeout steer", externalSid: "steer-to-sid", costUsd: 0, exitCode: 0, aborted: true };
        }
        return { text: `steered ok: ${req.prompt}`, externalSid: "steer-to-sid", costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    try {
      // Configure a fast soft-steer timeout so the test runs in milliseconds
      env.daemon.commandBus.setSoftSteerTimeoutMs(180);
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      await client.call("chat.send", { channel: "anna", text: "run slow tool [hung-tool]" });
      await waitUntil(() => env.daemon.commandBus.hasInProgressTool("anna:global"), 5000);

      // Enqueue then promote → A-10 directly triggers steer abort & drains immediately (zero 10s soft-steer wait)
      const q = await client.call("chat.send", { channel: "anna", text: "立刻切过来", deliveryMode: "queue" });
      expect(q.queued).not.toBeNull();
      const promo = await client.call("chat.queue.promote", { queueId: q.queued!.id });
      expect(promo.promoted).toBe(true);
      expect(env.daemon.commandBus.isSoftSteerPending("anna:global")).toBe(false);

      await waitUntil(
        () => seenPrompts.some((p) => p.includes("立刻切过来")) && !env.daemon.commandBus.isConversationBusy("anna:global"),
        5000,
      );
      expect(abortReasonSeen).toBeTruthy();
      expect(env.daemon.commandBus.isSoftSteerPending("anna:global")).toBe(false);

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T43.3 repeated chat.queue.promote skips soft-wait and forces immediate abort; idle promote self-heals and drains", async () => {
    let abortReasonSeen: unknown = null;
    const seenPrompts: string[] = [];

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        seenPrompts.push(req.prompt);
        if (req.prompt.includes("[long-tool]")) {
          req.onEvent({
            type: "trace",
            item: {
              id: "long-tool-call-1",
              ts: Date.now(),
              kind: "tool",
              title: "Shell: sleep",
              toolName: "shell",
              status: "running",
            },
          });
          await new Promise<void>((resolve) => {
            if (req.signal?.aborted) {
              abortReasonSeen = req.signal.reason;
              resolve();
              return;
            }
            req.signal?.addEventListener(
              "abort",
              () => {
                abortReasonSeen = req.signal?.reason;
                resolve();
              },
              { once: true },
            );
          });
          return { text: "aborted on repeat promote", externalSid: "rep-sid", costUsd: 0, exitCode: 0, aborted: true };
        }
        return { text: `done: ${req.prompt}`, externalSid: "rep-sid", costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    try {
      // Set a very long soft-steer timeout so only repeated promote can break out immediately
      env.daemon.commandBus.setSoftSteerTimeoutMs(30_000);
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      await client.call("chat.send", { channel: "anna", text: "wait [long-tool]" });
      await waitUntil(() => env.daemon.commandBus.hasInProgressTool("anna:global"), 5000);

      const q = await client.call("chat.send", { channel: "anna", text: "紧急插话", deliveryMode: "queue" });
      const queueId = q.queued!.id;

      // Promote → A-10 triggers steer abort directly without waiting 30s!
      await client.call("chat.queue.promote", { queueId });
      await waitUntil(
        () => seenPrompts.some((p) => p.includes("紧急插话")) && !env.daemon.commandBus.isConversationBusy("anna:global"),
        3000,
      );
      expect(abortReasonSeen).toBeTruthy();

      // Idle/desync self-heal: manually seed a stranded `steer` row in chat_queue with no liveTurns
      const stranded = env.daemon.repos.chatQueue.enqueue({
        conversationKey: "anna:global",
        channel: "anna",
        projectId: null,
        subAgentId: null,
        text: "自愈插话消息",
        mode: "steer",
      });
      expect(env.daemon.commandBus.isConversationBusy("anna:global")).toBe(false);
      const healRes = await client.call("chat.queue.promote", { queueId: stranded.id });
      expect(healRes.promoted).toBe(true);
      await waitUntil(
        () => seenPrompts.some((p) => p.includes("自愈插话消息")) && !env.daemon.commandBus.isConversationBusy("anna:global"),
        5000,
      );
      expect(env.daemon.repos.chatQueue.list("anna:global")).toHaveLength(0);

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T43.4 AcpStdioDriver deferredSteerTimeoutMs forces session/cancel and cancelSettleTimeoutMs rejects hung prompt & evicts process", async () => {
    const tmpDir = createTempDir("anna-t43-acp-");
    const scriptPath = join(tmpDir, "fake-stubborn-acp.mjs");
    writeFileSync(scriptPath, FAKE_STUBBORN_ACP_AGENT, "utf8");
    const paths = resolveAnnaPaths(join(tmpDir, "home"));
    const registry = new ProcessTreeRegistry();

    const driver = new AcpStdioDriver({
      maxReconnectAttempts: 0,
      deferredSteerTimeoutMs: 180,
      cancelGraceMs: 5000,
      cancelSettleTimeoutMs: 250,
    });

    try {
      const events: AgentTurnEvent[] = [];
      const abortCtrl = new AbortController();

      const req: AgentTurnRequest = {
        cli: "antigravity",
        executablePath: process.execPath,
        cwd: tmpDir,
        prompt: "trigger stubborn tool",
        systemPrompt: "sys",
        env: { ...process.env, FAKE_CANCEL_MODE: "hang" } as Record<string, string>,
        sessionScopeKey: "anna:global",
        rawLogPath: join(tmpDir, "raw.jsonl"),
        processGuardKey: "anna:global",
        paths,
        processRegistry: registry,
        signal: abortCtrl.signal,
        onEvent: (ev) => {
          events.push(ev);
          // As soon as the tool_call is reported in_progress, fire a soft steer abort("steer")
          if (ev.type === "trace" && ev.item.kind === "tool" && ev.item.status === "running" && !abortCtrl.signal.aborted) {
            abortCtrl.abort("steer");
          }
        },
      };

      const startedAt = Date.now();
      const result = await driver.runAcpTurn(req, [scriptPath]);
      const elapsedMs = Date.now() - startedAt;

      expect(result.aborted).toBe(true);
      // Should settle promptly via deferredSteerTimeoutMs + cancelSettleTimeoutMs, never hang
      expect(elapsedMs).toBeLessThan(8000);
      // Hung process MUST be evicted from the warm pool
      expect(driver.pool.size).toBe(0);
      // Verify logs recorded both tool-safe steer timeout and cancel settle timeout
      const logTexts = events
        .filter((e): e is Extract<AgentTurnEvent, { type: "log" }> => e.type === "log")
        .map((e) => e.log.msg);
      expect(logTexts.some((m) => m.includes("tool-safe steer timeout"))).toBe(true);
      expect(logTexts.some((m) => m.includes("session/cancel settle timeout"))).toBe(true);
    } finally {
      await driver.shutdown();
      await registry.killAll();
      try {
        rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore transient windows handle
      }
    }
  });

  test("T43.5 anna_dispatch_to_project is decommissioned; anna_spawn_worker returns async & pushes worker outcome to anna:global", async () => {
    let releaseWorker: (() => void) | null = null;
    const annaPrompts: string[] = [];

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        if (req.sessionScopeKey === "anna:global") {
          annaPrompts.push(req.prompt);
          return { text: `ANNA ack: ${req.prompt.slice(0, 80)}`, externalSid: "anna-sid", costUsd: 0, exitCode: 0, aborted: false };
        }
        if (req.prompt.includes("[async-worker-fail]")) {
          await new Promise<void>((resolve) => {
            releaseWorker = resolve;
          });
          throw new Error("模拟 Worker 执行异常");
        }
        return { text: `worker done: ${req.prompt}`, externalSid: "w-sid", costUsd: 0, exitCode: 0, aborted: false };
      },
    });
    env.daemon.commandBus.setAutoWakeDebounceMs(50);
    const repoPath = await createTestGitRepo(env.tempRoot, "AsyncAlpha");

    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "AsyncAlpha",
        rootPath: repoPath,
        orchestratorCli: "claude",
      });
      const annaMcpSession = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });

      // 1) Legacy anna_dispatch_to_project is no longer registered on ANNA scope
      const listRes = await fetch(`${env.httpUrl}/mcp?st=${annaMcpSession.token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      const listJson = (await listRes.json()) as {
        result?: { tools?: Array<{ name: string; description?: string }> };
      };
      const tools = listJson.result?.tools ?? [];
      const toolNames = tools.map((t) => t.name);
      expect(toolNames).not.toContain("anna_dispatch_to_project");
      expect(toolNames).toContain("anna_spawn_worker");
      const spawnTool = tools.find((t) => t.name === "anna_spawn_worker");
      expect(spawnTool?.description).toContain("REUSE-FIRST");
      expect(spawnTool?.description).toContain("anna_send_to_worker");
      expect(spawnTool?.description).toContain("FE-WORKER");
      expect(spawnTool?.description).toContain("addAllowedPaths");
      expect(spawnTool?.description).toContain("keepWarm: true");

      // 2) anna_spawn_worker returns immediately asynchronously while worker runs in background
      const spawned = await callAnnaMcpTool(env.httpUrl, annaMcpSession.token, "anna_spawn_worker", {
        projectId: project.id,
        taskTitle: "异步异常回归测试",
        specMd: "请执行迁移检查 [async-worker-fail]",
      });
      expect(spawned.ok).toBe(true);
      expect(spawned.projectId).toBe(project.id);
      expect(typeof spawned.subAgentId).toBe("string");
      expect(spawned.concurrencyHint).toBeUndefined();

      await waitUntil(() => releaseWorker !== null, 5000);
      expect(annaPrompts).toHaveLength(0);

      // Soft guardrail: spawning a second concurrent Worker on the same project is NOT blocked,
      // and returns a gentle `concurrencyHint` + `existingActiveWorkers`.
      const secondSpawn = await callAnnaMcpTool(env.httpUrl, annaMcpSession.token, "anna_spawn_worker", {
        projectId: project.id,
        taskTitle: "并发软护栏验证",
        specMd: "请只读检查配置",
        isolationMode: "direct",
      });
      expect(secondSpawn.ok).toBe(true);
      expect(typeof secondSpawn.concurrencyHint).toBe("string");
      expect(String(secondSpawn.concurrencyHint)).toContain("anna_send_to_worker");
      expect(Array.isArray(secondSpawn.existingActiveWorkers)).toBe(true);
      expect((secondSpawn.existingActiveWorkers as unknown[]).length).toBeGreaterThanOrEqual(1);

      // Release failing worker → failure pushes directly to anna:global and wakes ANNA
      releaseWorker!();
      await waitUntil(
        () =>
          annaPrompts.some(
            (p) => p.includes("[ANNA SubAgent Auto-Wake]") && p.includes("模拟 Worker 执行异常"),
          ) && !env.daemon.commandBus.isConversationBusy("anna:global"),
        5000,
      );

      // 3) Global system prompt documents two-tier direct control + reuse-first policy and has zero anna_dispatch_to_project
      const sysPrompt = buildAnnaGlobalSystemPrompt({ globalMemory: [] });
      expect(sysPrompt).not.toContain("anna_dispatch_to_project");
      expect(sysPrompt).toContain("anna_spawn_worker");
      expect(sysPrompt).toContain("anna_trigger_merge");
      expect(sysPrompt).toContain("复用优先");
      expect(sysPrompt).toContain("anna_send_to_worker");
      expect(sysPrompt).toContain("FE-WORKER");
      expect(sysPrompt).toContain("addAllowedPaths");
      expect(sysPrompt).toContain("keepWarm: true");
      expect(sysPrompt).not.toContain("[truncated to preserve O(1) token budget]");

      await client.close();
    } finally {
      await env.cleanup();
    }
  });
});
