import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  buildSideThreadTurnPrompt,
  clampSideText,
  deriveSideThreadAutoTitle,
  evaluateRpcAccess,
  formatSideParentContextBlock,
  SIDE_THREAD_LIMITS,
  type AnnaServerEvent,
  type SideThreadDTO,
} from "@anna/shared";
import { createTestDaemon, TestWsClient, waitUntil } from "./helpers.ts";

describe("T125: Ephemeral /side floating drawer engine (sideThread.*)", () => {
  test("T125.1: multi-thread creation (#1/#2), streaming deltas, pure-chat sandbox isolation & zero main DB pollution", async () => {
    const seen: Array<{
      prompt: string;
      systemPrompt?: string;
      sessionScopeKey?: string;
      processGuardKey?: string;
      externalSid?: string | null;
      newSessionPreamble?: string;
      permissionMode?: string;
      cwd: string;
      mcpUrl?: string;
      extraMcpServers?: unknown;
    }> = [];

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        seen.push({
          prompt: req.prompt,
          systemPrompt: req.systemPrompt,
          sessionScopeKey: req.sessionScopeKey,
          processGuardKey: req.processGuardKey,
          externalSid: req.externalSid,
          newSessionPreamble: req.newSessionPreamble,
          permissionMode: req.permissionMode,
          cwd: req.cwd,
          mcpUrl: req.mcpUrl,
          extraMcpServers: req.extraMcpServers,
        });
        const sid = req.externalSid ?? `side-sid-${seen.length}`;
        req.onEvent({ type: "session_id", sessionId: sid });
        const reply = `旁白纯聊天回复 #${seen.length}：${req.prompt.slice(0, 40)}`;
        req.onEvent({ type: "delta", text: reply.slice(0, 8) });
        await new Promise((r) => setTimeout(r, 15));
        req.onEvent({ type: "delta", text: reply.slice(8) });
        return { text: reply, externalSid: sid, costUsd: 0, exitCode: 0, aborted: false };
      },
    });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      // Create #1 and #2 under anna:global, plus #1 under project:proj-1
      const c1 = await client.call("sideThread.create", {
        parentConversationKey: "anna:global",
      });
      expect(c1.thread.slotIndex).toBe(1);
      expect(c1.thread.title).toBe("旁白 #1");
      expect(c1.thread.status).toBe("idle");
      expect(c1.thread.messages).toHaveLength(0);

      const c2 = await client.call("sideThread.create", {
        parentConversationKey: "anna:global",
        title: "架构快问",
      });
      expect(c2.thread.slotIndex).toBe(2);
      expect(c2.thread.title).toBe("架构快问");

      const cProj = await client.call("sideThread.create", {
        parentConversationKey: "project:proj-1",
      });
      expect(cProj.thread.slotIndex).toBe(1);

      // Filtered vs unfiltered listing
      const annaList = await client.call("sideThread.list", {
        parentConversationKey: "anna:global",
      });
      expect(annaList.threads.map((t) => t.id)).toEqual([c1.thread.id, c2.thread.id]);
      expect(annaList.threads.map((t) => t.slotIndex)).toEqual([1, 2]);

      const allList = await client.call("sideThread.list", {});
      expect(allList.threads).toHaveLength(3);

      // Send first prompt in #1 and verify streaming delta + auto-title + idle completion
      const sent1 = await client.call("sideThread.send", {
        threadId: c1.thread.id,
        text: "帮我解释一下 Event Loop 原理",
      });
      expect(sent1.message.role).toBe("user");
      expect(sent1.thread.status).toBe("streaming");
      expect(sent1.thread.title).toBe("帮我解释一下 Event Loop 原理");

      await client.waitForEvent(
        (ev) =>
          ev.type === "sideThread.updated" &&
          (ev.payload as { thread: SideThreadDTO }).thread.id === c1.thread.id &&
          (ev.payload as { thread: SideThreadDTO }).thread.status === "idle" &&
          (ev.payload as { thread: SideThreadDTO }).thread.messages.length === 2,
      );

      const deltas = client.events.filter(
        (ev): ev is AnnaServerEvent<"sideThread.delta"> =>
          ev.type === "sideThread.delta" &&
          ev.payload.threadId === c1.thread.id &&
          ev.payload.turnId === sent1.turnId,
      );
      expect(deltas.length).toBeGreaterThanOrEqual(1);
      expect(deltas.every((d) => d.transient === true && d.seqId === 0)).toBe(true);

      const after1 = (
        await client.call("sideThread.list", { parentConversationKey: "anna:global" })
      ).threads.find((t) => t.id === c1.thread.id)!;
      expect(after1.status).toBe("idle");
      expect(after1.activeTurnId).toBeNull();
      expect(after1.messages).toHaveLength(2);
      expect(deltas.map((d) => d.payload.textDelta).join("")).toBe(after1.messages[1]!.text);
      expect(deltas.every((d) => d.payload.messageId === after1.messages[1]!.id)).toBe(true);

      // Verify pure-chat sandbox isolation (readOnly, sandbox cwd, no MCP tools)
      expect(seen).toHaveLength(1);
      expect(seen[0]!.permissionMode).toBe("readOnly");
      expect(seen[0]!.mcpUrl).toBeUndefined();
      expect(seen[0]!.extraMcpServers).toBeUndefined();
      expect(seen[0]!.cwd.replace(/\\/g, "/")).toContain("/sandbox/side-threads");
      expect(seen[0]!.sessionScopeKey).toBe(`side_thread:${c1.thread.id}`);
      expect(seen[0]!.processGuardKey).toBe(`side_thread:${c1.thread.id}`);
      expect(seen[0]!.systemPrompt).toContain("/side");

      // Second turn reuses in-memory externalSid and carries in-memory preamble
      await client.call("sideThread.send", {
        threadId: c1.thread.id,
        text: "再举个微任务的例子",
      });
      await waitUntil(async () => {
        const t = (
          await client.call("sideThread.list", { parentConversationKey: "anna:global" })
        ).threads.find((x) => x.id === c1.thread.id);
        return t?.status === "idle" && t.messages.length === 4;
      });
      expect(seen[1]!.externalSid).toBe("side-sid-1");
      expect(seen[1]!.newSessionPreamble).toContain("Event Loop");

      // Zero pollution of main conversation history, chat events, or global ANNA sid
      const annaHist = await client.call("chat.history", { channel: "anna" });
      expect(annaHist.messages).toHaveLength(0);
      expect(
        client.events.some(
          (e) =>
            e.type === "chat.message" ||
            e.type === "chat.delta" ||
            e.type === "chat.queueUpdated",
        ),
      ).toBe(false);
      expect(env.daemon.repos.settings.getAnnaSidBinding().sid ?? null).toBeNull();
    } finally {
      await client.close();
      await env.cleanup();
    }
  });

  test("T125.2: read-only parent context attachment (includeParentContext) & quoteText injection without mutating parent DB", async () => {
    const prompts: string[] = [];
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        prompts.push(req.prompt);
        return {
          text: `ok-${prompts.length}`,
          externalSid: req.externalSid ?? `sid-${prompts.length}`,
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      },
    });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      // Seed main anna:global conversation history
      env.daemon.repos.messages.create({
        seqId: 1,
        channel: "anna",
        senderKind: "human",
        senderName: "VILLA",
        contentMd: "主会话问题：帮我评估 Redis Cluster 方案",
      });
      env.daemon.repos.messages.create({
        seqId: 2,
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd: "主会话回复：Redis Cluster 采用 16384 个哈希槽分片。",
      });

      const beforeCount = (await client.call("chat.history", { channel: "anna" })).messages.length;
      expect(beforeCount).toBe(2);

      const { thread } = await client.call("sideThread.create", {
        parentConversationKey: "anna:global",
      });

      // Turn 1: includeParentContext = true + quoteText
      const sent1 = await client.call("sideThread.send", {
        threadId: thread.id,
        text: "为什么恰好是 16384 个槽？",
        quoteText: "采用 16384 个哈希槽分片",
        includeParentContext: true,
        parentContextLimit: 4,
      });
      expect(sent1.message.quoteText).toBe("采用 16384 个哈希槽分片");
      expect(sent1.message.includedParentContext).toBe(true);

      await waitUntil(async () => {
        const t = (
          await client.call("sideThread.list", { parentConversationKey: "anna:global" })
        ).threads.find((x) => x.id === thread.id);
        return t?.status === "idle" && t.messages.length === 2;
      });

      expect(prompts[0]).toContain('<parent_conversation_context readonly="true">');
      expect(prompts[0]).toContain("Redis Cluster");
      expect(prompts[0]).toContain("<quoted_text>\n采用 16384 个哈希槽分片\n</quoted_text>");
      expect(prompts[0]!.endsWith("为什么恰好是 16384 个槽？")).toBe(true);

      // Turn 2: includeParentContext = false (default) → no parent context block
      await client.call("sideThread.send", {
        threadId: thread.id,
        text: "纯聊天不带主上下文",
      });
      await waitUntil(async () => {
        const t = (
          await client.call("sideThread.list", { parentConversationKey: "anna:global" })
        ).threads.find((x) => x.id === thread.id);
        return t?.status === "idle" && t.messages.length === 4;
      });
      expect(prompts[1]).not.toContain("<parent_conversation_context");
      expect(prompts[1]).toBe("纯聊天不带主上下文");

      // Parent DB untouched
      const afterCount = (await client.call("chat.history", { channel: "anna" })).messages.length;
      expect(afterCount).toBe(beforeCount);
    } finally {
      await client.close();
      await env.cleanup();
    }
  });

  test("T125.3: multiple /side threads stream in parallel without blocking or being blocked by busy anna:global queue", async () => {
    let releaseMainTurn: () => void = () => {};
    const mainTurnGate = new Promise<void>((r) => {
      releaseMainTurn = r;
    });
    let mainTurnStartedResolve: () => void = () => {};
    const mainTurnStarted = new Promise<void>((r) => {
      mainTurnStartedResolve = r;
    });

    let releaseSide1: () => void = () => {};
    const side1Gate = new Promise<void>((r) => {
      releaseSide1 = r;
    });
    let releaseSide2: () => void = () => {};
    const side2Gate = new Promise<void>((r) => {
      releaseSide2 = r;
    });

    let activeSideConcurrent = 0;
    let maxSideConcurrent = 0;
    let mainFinished = false;

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        if (req.sessionScopeKey === "anna:global") {
          mainTurnStartedResolve();
          await mainTurnGate;
          mainFinished = true;
          return {
            text: "主控长任务完成",
            externalSid: "anna-main-sid",
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        }
        activeSideConcurrent += 1;
        maxSideConcurrent = Math.max(maxSideConcurrent, activeSideConcurrent);
        try {
          req.onEvent({ type: "delta", text: `[chunk:${req.prompt}]` });
          if (req.prompt.includes("旁白一")) {
            await side1Gate;
          } else if (req.prompt.includes("旁白二")) {
            await side2Gate;
          }
          return {
            text: `完成:${req.prompt}`,
            externalSid: `sid-${req.sessionScopeKey}`,
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        } finally {
          activeSideConcurrent -= 1;
        }
      },
    });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      // 1. Start a long-running main ANNA turn that holds the anna:global serial lock
      const mainSendPromise = client.call("chat.send", {
        channel: "anna",
        text: "执行超长编排任务",
      });
      await mainTurnStarted;

      // 2. While anna:global is busy, open #1 and #2 side threads and send concurrently
      const t1 = (await client.call("sideThread.create", { parentConversationKey: "anna:global" }))
        .thread;
      const t2 = (await client.call("sideThread.create", { parentConversationKey: "anna:global" }))
        .thread;

      await client.call("sideThread.send", { threadId: t1.id, text: "旁白一问题" });
      await client.call("sideThread.send", { threadId: t2.id, text: "旁白二问题" });

      // Same side thread rejects concurrent overlapping send
      await expect(
        client.call("sideThread.send", { threadId: t1.id, text: "重入冲突测试" }),
      ).rejects.toThrow(/still streaming/);

      // Both side threads must be concurrently inside the driver while main is STILL blocked
      await waitUntil(() => maxSideConcurrent === 2);
      expect(mainFinished).toBe(false);

      // Release both side threads and confirm BOTH finish while main ANNA is still blocked!
      releaseSide1();
      releaseSide2();
      await waitUntil(async () => {
        const list = (
          await client.call("sideThread.list", { parentConversationKey: "anna:global" })
        ).threads;
        return list.every((t) => t.status === "idle" && t.messages.length === 2);
      });
      expect(mainFinished).toBe(false);

      // Main chat_queue was never polluted by side threads
      const queue = await client.call("chat.queue.list", { conversationKey: "anna:global" });
      expect(queue.queues["anna:global"] ?? []).toHaveLength(0);

      // Finally release main ANNA turn and confirm clean completion
      releaseMainTurn();
      await mainSendPromise;
      await waitUntil(async () => {
        const hist = await client.call("chat.history", { channel: "anna" });
        return hist.messages.some((m) => m.contentMd.includes("主控长任务完成"));
      });
    } finally {
      releaseSide1();
      releaseSide2();
      releaseMainTurn();
      await client.close();
      await env.cleanup();
    }
  });

  test("T125.4: graceful cancel preserves partial text, triggers abort + forceCancel + process reap, and error turns recover cleanly", async () => {
    let abortObserved = false;
    let forceCancelObserved = false;
    let mode: "hang" | "throw" | "ok" = "hang";

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        if (mode === "throw") {
          throw new Error("模拟上游模型超时");
        }
        if (mode === "ok") {
          req.onEvent({ type: "delta", text: "恢复后的正常回复" });
          return {
            text: "恢复后的正常回复",
            externalSid: "sid-recovered",
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        }
        const unregister = req.registerForceCancel?.(() => {
          forceCancelObserved = true;
        });
        req.onEvent({ type: "delta", text: "已输出的一半内容" });
        await new Promise<void>((resolve) => {
          if (req.signal?.aborted) {
            abortObserved = true;
            resolve();
            return;
          }
          req.signal?.addEventListener(
            "abort",
            () => {
              abortObserved = true;
              resolve();
            },
            { once: true },
          );
        });
        unregister?.();
        return {
          text: "已输出的一半内容",
          externalSid: "sid-aborted",
          costUsd: 0,
          exitCode: 130,
          aborted: true,
        };
      },
    });

    const killedKeys: string[] = [];
    const origKill = env.daemon.processRegistry.kill.bind(env.daemon.processRegistry);
    env.daemon.processRegistry.kill = async (key: string) => {
      killedKeys.push(key);
      await origKill(key);
    };

    const evictedScopes: string[] = [];
    const origEvict = env.daemon.driverFactory.evictWarmSession.bind(env.daemon.driverFactory);
    env.daemon.driverFactory.evictWarmSession = async (scopeKey: string) => {
      evictedScopes.push(scopeKey);
      await origEvict(scopeKey);
    };

    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const { thread } = await client.call("sideThread.create", {
        parentConversationKey: "anna:global",
      });

      // Idle cancel is a safe no-op
      const idleCancel = await client.call("sideThread.cancel", { threadId: thread.id });
      expect(idleCancel.cancelled).toBe(false);

      // Start streaming turn and wait for first delta to arrive
      await client.call("sideThread.send", {
        threadId: thread.id,
        text: "请写一段很长的解释",
      });
      await client.waitForEvent(
        (ev) =>
          ev.type === "sideThread.delta" &&
          (ev.payload as { threadId: string }).threadId === thread.id,
      );

      // Cancel mid-stream
      const cancelled = await client.call("sideThread.cancel", { threadId: thread.id });
      expect(cancelled.cancelled).toBe(true);
      expect(cancelled.thread.status).toBe("idle");
      expect(cancelled.thread.activeTurnId).toBeNull();
      expect(cancelled.thread.messages).toHaveLength(2);
      expect(cancelled.thread.messages[1]!.text).toBe("已输出的一半内容");
      expect(cancelled.thread.messages[1]!.aborted).toBe(true);

      await waitUntil(() => abortObserved && forceCancelObserved);
      expect(killedKeys).toContain(`side_thread:${thread.id}`);
      expect(evictedScopes).toContain(`side_thread:${thread.id}`);

      // Error fallback sets status="error" with lastError
      mode = "throw";
      await client.call("sideThread.send", { threadId: thread.id, text: "触发异常" });
      await waitUntil(async () => {
        const t = (
          await client.call("sideThread.list", { parentConversationKey: "anna:global" })
        ).threads.find((x) => x.id === thread.id);
        return t?.status === "error";
      });
      const errored = (
        await client.call("sideThread.list", { parentConversationKey: "anna:global" })
      ).threads.find((x) => x.id === thread.id)!;
      expect(errored.lastError).toContain("模拟上游模型超时");
      expect(errored.messages.at(-1)?.error).toBe(true);

      // Next send recovers cleanly to idle
      mode = "ok";
      await client.call("sideThread.send", { threadId: thread.id, text: "重试提问" });
      await waitUntil(async () => {
        const t = (
          await client.call("sideThread.list", { parentConversationKey: "anna:global" })
        ).threads.find((x) => x.id === thread.id);
        return t?.status === "idle" && t.messages.at(-1)?.text === "恢复后的正常回复";
      });
    } finally {
      await client.close();
      await env.cleanup();
    }
  });

  test("T125.5: burn-after-reading close destroys active thread, reaps resources, reuses slot & enforces RBAC", async () => {
    let closeAbortObserved = false;
    let rawLogPathSeen = "";

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        rawLogPathSeen = req.rawLogPath;
        await new Promise<void>((resolve) => {
          req.signal?.addEventListener(
            "abort",
            () => {
              closeAbortObserved = true;
              resolve();
            },
            { once: true },
          );
        });
        return { text: "", externalSid: null, costUsd: 0, exitCode: 130, aborted: true };
      },
    });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const created = await client.call("sideThread.create", {
        parentConversationKey: "anna:global",
      });
      const threadId = created.thread.id;

      await client.call("sideThread.send", { threadId, text: "运行中被直接关闭" });
      await waitUntil(() => rawLogPathSeen.length > 0);

      // Burn-after-reading close mid-stream
      const closed = await client.call("sideThread.close", { threadId });
      expect(closed.closed).toBe(true);
      expect(closed.threadId).toBe(threadId);
      expect(closed.parentConversationKey).toBe("anna:global");

      const closedEv = (await client.waitForEvent(
        (ev) =>
          ev.type === "sideThread.closed" &&
          (ev.payload as { threadId: string }).threadId === threadId,
      )) as AnnaServerEvent<"sideThread.closed">;
      expect(closedEv.transient).toBe(true);
      expect(closedEv.payload.parentConversationKey).toBe("anna:global");

      await waitUntil(() => closeAbortObserved);
      expect(existsSync(rawLogPathSeen)).toBe(false);

      // Completely gone from memory
      const listed = await client.call("sideThread.list", {
        parentConversationKey: "anna:global",
      });
      expect(listed.threads).toHaveLength(0);

      // Further operations on closed thread reject; second close is idempotent
      await expect(
        client.call("sideThread.send", { threadId, text: "已销毁" }),
      ).rejects.toThrow(/not found/i);
      await expect(client.call("sideThread.cancel", { threadId })).rejects.toThrow(/not found/i);
      const secondClose = await client.call("sideThread.close", { threadId });
      expect(secondClose.closed).toBe(false);

      // Re-creating reuses slot #1 cleanly
      const recreated = await client.call("sideThread.create", {
        parentConversationKey: "anna:global",
      });
      expect(recreated.thread.slotIndex).toBe(1);

      // RBAC matrix verification for sideThread.*
      expect(
        evaluateRpcAccess("sideThread.list", { role: "remote_viewer", source: "relay" }).allowed,
      ).toBe(true);
      expect(
        evaluateRpcAccess("sideThread.create", { role: "remote_viewer", source: "relay" }).allowed,
      ).toBe(false);
      expect(
        evaluateRpcAccess("sideThread.send", { role: "remote_operator", source: "relay" }).allowed,
      ).toBe(true);
      expect(
        evaluateRpcAccess("sideThread.cancel", { role: "local_owner", source: "local_ws" }).allowed,
      ).toBe(true);
      expect(
        evaluateRpcAccess("sideThread.close", { role: "bot_worker", source: "bot" }).allowed,
      ).toBe(false);
    } finally {
      await client.close();
      await env.cleanup();
    }
  });

  test("T125.6: shared side-thread helpers clamp oversized inputs & per-parent capacity cap rejects overflow", async () => {
    // Pure shared helpers
    expect(clampSideText("  hello  ", 10)).toBe("hello");
    expect(clampSideText("abcdefghij", 5)).toBe("abcd…");
    expect(deriveSideThreadAutoTitle("\n  第一行标题\n第二行详情", "fallback")).toBe("第一行标题");
    expect(deriveSideThreadAutoTitle("   ", "旁白 #1")).toBe("旁白 #1");

    const ctxBlock = formatSideParentContextBlock([
      { senderName: "VILLA", senderKind: "human", contentMd: "第一句\n换行" },
      { senderName: "ANNA", senderKind: "anna", contentMd: "x".repeat(2000) },
    ]);
    expect(ctxBlock).toContain('<parent_conversation_context readonly="true">');
    expect(ctxBlock).toContain("- [VILLA]: 第一句 换行");
    expect(ctxBlock.length).toBeLessThanOrEqual(SIDE_THREAD_LIMITS.maxParentContextTotalChars + 120);

    const assembled = buildSideThreadTurnPrompt({
      text: "追问一下",
      quoteText: "高亮内容",
      parentContextBlock: ctxBlock,
    });
    expect(assembled).toContain("<quoted_text>\n高亮内容\n</quoted_text>");
    expect(assembled.endsWith("追问一下")).toBe(true);

    // Capacity cap per parent conversation
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      for (let i = 0; i < SIDE_THREAD_LIMITS.maxThreadsPerParent; i++) {
        const res = await client.call("sideThread.create", {
          parentConversationKey: "anna:global",
        });
        expect(res.thread.slotIndex).toBe(i + 1);
      }
      await expect(
        client.call("sideThread.create", { parentConversationKey: "anna:global" }),
      ).rejects.toThrow(/Maximum side threads/);
    } finally {
      await client.close();
      await env.cleanup();
    }
  });
});
