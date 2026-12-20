import { describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatQueueItemDTO } from "@anna/shared";
import { resolveAnnaPaths } from "../src/config/paths.ts";
import { AcpStdioDriver } from "../src/harness/acp-driver.ts";
import type { AgentTurnRequest } from "../src/harness/driver.interface.ts";
import { ProcessTreeRegistry } from "../src/harness/win32-job.ts";
import { STEER_ABORT_REASON } from "../src/orchestrator/chat-queue.ts";
import { createTempDir, createTestDaemon, TestWsClient, waitUntil } from "./helpers.ts";

/**
 * Fake ACP agent that emits an in_progress tool_call and only settles session/prompt
 * once it receives `session/cancel`. Used to verify that force-cancel penetrates
 * `deferredSteerPending` even after `AbortController.signal.aborted` is already true.
 */
const FAKE_DEFERRED_TOOL_ACP_AGENT = `
let buf = "";
let counter = 0;
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");

function handle(msg) {
  if (!msg.method) return;
  if (msg.method === "session/cancel") {
    if (globalThis.__pendingPromptId !== undefined) {
      const id = globalThis.__pendingPromptId;
      globalThis.__pendingPromptId = undefined;
      send({ id, result: { stopReason: "cancelled" } });
    }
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
      return send({ id: msg.id, result: { sessionId: "force-cancel-sid-" + (++counter) } });
    case "session/prompt": {
      const sid = msg.params.sessionId;
      globalThis.__pendingPromptId = msg.id;
      send({
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "long-tool-1",
            title: "MCP Tool anna_inspect_worker",
            status: "in_progress",
          },
        },
      });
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

describe("T50: Auto-Wake queue visibility isolation & forced-steer penetration", () => {
  test("T50.1 internal Auto-Wake queue items are hidden from UI RPCs/events, protected from user cancel/edit/promote, yet still drain after user steer", async () => {
    let releaseFirst: (() => void) | null = null;
    const seenPrompts: string[] = [];

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        seenPrompts.push(req.prompt);
        if (req.prompt.includes("[hold-turn]")) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
            req.signal?.addEventListener("abort", () => resolve(), { once: true });
          });
          return {
            text: req.signal?.aborted ? "partial before steer" : "first done",
            externalSid: "t50-sid-1",
            costUsd: 0,
            exitCode: 0,
            aborted: Boolean(req.signal?.aborted),
          };
        }
        return {
          text: `handled: ${req.prompt.slice(0, 40)}`,
          externalSid: "t50-sid-1",
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      },
    });

    const client = await TestWsClient.connect(env.wsUrl, env.token);

    try {
      // 1. Start a blocking ANNA turn
      await client.call("chat.send", { channel: "anna", text: "[hold-turn] long thinking" });
      await waitUntil(() => releaseFirst !== null, 3000);

      // 2. Enqueue a background [ANNA SubAgent Auto-Wake] directly into SQLite chat_queue
      const autoWake = env.daemon.repos.chatQueue.enqueueOrMergeAutoWake("anna:global", {
        text: "[ANNA SubAgent Auto-Wake] 收到 1 个项目共 1 个 Worker 状态回报：DONE",
      }).item;

      // 3. Verify snapshot & chat.queue.list DO NOT expose Auto-Wake to UI
      const snap = await env.daemon.annaService.buildWorkspaceSnapshot();
      expect(snap.chatQueues?.["anna:global"] ?? []).toHaveLength(0);

      const listed = (await client.call("chat.queue.list", {})) as {
        queues: Record<string, ChatQueueItemDTO[]>;
      };
      expect(listed.queues["anna:global"] ?? []).toHaveLength(0);

      // 4. Verify user RPCs cannot cancel / update / promote internal Auto-Wake item
      const cancelRes = (await client.call("chat.queue.cancel", { queueId: autoWake.id })) as {
        cancelled: boolean;
        items: ChatQueueItemDTO[];
      };
      expect(cancelRes.cancelled).toBe(false);
      expect(cancelRes.items).toHaveLength(0);

      const updateRes = (await client.call("chat.queue.update", {
        queueId: autoWake.id,
        text: "hijacked",
      })) as { updated: boolean; items: ChatQueueItemDTO[] };
      expect(updateRes.updated).toBe(false);
      expect(updateRes.items).toHaveLength(0);

      const promoteRes = (await client.call("chat.queue.promote", { queueId: autoWake.id })) as {
        promoted: boolean;
        items: ChatQueueItemDTO[];
      };
      expect(promoteRes.promoted).toBe(false);
      expect(promoteRes.items).toHaveLength(0);

      // Auto-Wake row is still intact in SQLite for background drain
      expect(env.daemon.repos.chatQueue.getById(autoWake.id)).not.toBeNull();

      // 5. Now user sends a steer message while ANNA is busy & Auto-Wake is pending
      await client.call("chat.send", {
        channel: "anna",
        text: "用户立即插话优先处理",
        deliveryMode: "steer",
      });

      // Every broadcast chat.queueUpdated must NEVER contain subagent_autowake
      const queueEvents = client.events.filter(
        (ev): ev is Extract<(typeof client.events)[number], { type: "chat.queueUpdated" }> =>
          ev.type === "chat.queueUpdated",
      );
      for (const ev of queueEvents) {
        const items = (ev.payload as { items: ChatQueueItemDTO[] }).items ?? [];
        expect(items.some((it) => it.routedFrom === "subagent_autowake")).toBe(false);
      }

      // 6. Both the user steer AND the background Auto-Wake execute in order:
      //    [hold-turn] (steered) -> user steer -> background Auto-Wake
      await waitUntil(() => seenPrompts.length >= 3, 5000);
      expect(seenPrompts[0]).toContain("[hold-turn]");
      expect(seenPrompts[1]).toContain("用户立即插话优先处理");
      expect(seenPrompts[2]).toContain("[ANNA SubAgent Auto-Wake]");
    } finally {
      await client.close();
      await env.cleanup();
    }
  });

  test("T50.2 AcpStdioDriver registerForceCancel penetrates deferredSteerPending even after AbortSignal is already aborted", async () => {
    const tmpDir = createTempDir("anna-t50-force-cancel-");
    const fakeAgentPath = join(tmpDir, "fake-deferred-acp.mjs");
    writeFileSync(fakeAgentPath, FAKE_DEFERRED_TOOL_ACP_AGENT, "utf8");

    const paths = resolveAnnaPaths(join(tmpDir, "home"));
    const registry = new ProcessTreeRegistry();
    // Long deferredSteerTimeoutMs (10s) to prove forceCancel cuts it short immediately
    const driver = new AcpStdioDriver({
      maxReconnectAttempts: 0,
      deferredSteerTimeoutMs: 10_000,
      cancelSettleTimeoutMs: 2_000,
      cancelGraceMs: 500,
    });

    try {
      const ctrl = new AbortController();
      let registeredForceCancel: (() => void) | null = null;
      let toolStarted = false;

      const req: AgentTurnRequest = {
        cli: "claude",
        executablePath: process.execPath,
        cwd: tmpDir,
        prompt: "run long tool",
        env: { ...process.env } as Record<string, string>,
        sessionScopeKey: "anna:global",
        rawLogPath: join(tmpDir, "raw.jsonl"),
        processGuardKey: "t50-force-cancel",
        paths,
        processRegistry: registry,
        signal: ctrl.signal,
        registerForceCancel: (fn) => {
          registeredForceCancel = fn;
          return () => {
            if (registeredForceCancel === fn) registeredForceCancel = null;
          };
        },
        onEvent: (ev) => {
          if (ev.type === "trace" && ev.item.kind === "tool" && ev.item.status === "running") {
            toolStarted = true;
          }
        },
      };

      const turnPromise = driver.runAcpTurn(req, [fakeAgentPath]);
      await waitUntil(() => toolStarted && registeredForceCancel !== null, 5000);

      // Step 1: Soft steer aborts the AbortController (signal.aborted is now true!),
      //         but AcpStdioDriver defers session/cancel for 10s because tool is in_progress.
      ctrl.abort(STEER_ABORT_REASON);
      expect(ctrl.signal.aborted).toBe(true);

      // Step 2: Forced steer invokes the registered force-cancel hook (simulating repeated promote / timeout).
      const forceStart = Date.now();
      registeredForceCancel!();

      const res = await turnPromise;
      const elapsedMs = Date.now() - forceStart;
      expect(res.aborted).toBe(true);
      expect(elapsedMs).toBeLessThan(2_500);
    } finally {
      await driver.shutdown();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
