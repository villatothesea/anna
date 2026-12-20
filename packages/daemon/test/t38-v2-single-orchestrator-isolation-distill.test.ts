import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentTurnRequest } from "../src/harness/driver.interface.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

describe("T38: V2 Single-Orchestrator, Tri-Modal Isolation, @-Handoff, 80k Distillation & Tool-Safe Steer", () => {
  test("T38.1: ANNA global channel routes directly to anna:global without focus-filter shard splitting", async () => {
    const calls: Array<{ role: string; projectRoot?: string; prompt: string }> = [];
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        calls.push({
          role: req.env.ANNA_ROLE ?? "unknown",
          projectRoot: req.env.ANNA_PROJECT_ROOT,
          prompt: req.prompt,
        });
        return {
          text: `ack:${req.env.ANNA_ROLE}:${req.prompt.slice(0, 40)}`,
          externalSid: req.externalSid ?? `sid-${calls.length}`,
          costUsd: 0.001,
          exitCode: 0,
          aborted: false,
        };
      },
    });

    try {
      const repoA = await createTestGitRepo(env.tempRoot, "proj-alpha");
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      const { project: projA } = await client.call("project.create", {
        name: "AlphaApp",
        rootPath: repoA,
        orchestratorCli: "claude",
      });

      // Standard ANNA chat stays cleanly on single global orchestrator (`anna:global`)
      await client.call("chat.send", {
        channel: "anna",
        text: `@${projA.slug} 查看当前编译状态`,
      });
      await waitUntil(() => calls.length >= 1 && !env.daemon.commandBus.isConversationBusy("anna:global"));
      expect(calls[0]!.role).toBe("global");

      const annaMsgs = env.daemon.repos.messages.listHistory({ channel: "anna" }).messages;
      expect(annaMsgs.some((m) => m.senderKind === "anna")).toBe(true);

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T38.2: Silent HandoffDeliveryCard (channel='anna') + smart_batch debounced Auto-Wake merges concurrent workers into 1 ANNA wake", async () => {
    const annaWakePrompts: string[] = [];
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        if (req.env.ANNA_ROLE === "global") {
          annaWakePrompts.push(req.prompt);
          return { text: "ANNA batch reviewed", externalSid: "anna-sid", costUsd: 0.001, exitCode: 0, aborted: false };
        }
        return { text: "worker done", externalSid: "w-sid", costUsd: 0.001, exitCode: 0, aborted: false };
      },
    });
    env.daemon.commandBus.setAutoWakeDebounceMs(120);

    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "batch-wake");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "BatchWake",
        rootPath: repoDir,
        orchestratorCli: "claude",
      });

      const w1 = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-ONE",
        taskTitle: "Task 1",
        autoStart: false,
      });
      const w2 = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-TWO",
        taskTitle: "Task 2",
        autoStart: false,
      });

      // Part A (A-13): default siblingWaitMs is 0; explicitly opt into sibling wait here to verify optional batching
      env.daemon.commandBus.setAutoWakeTimings({
        globalDebounceMs: 60,
        siblingWaitMs: 600,
        siblingMaxWaitMs: 1_500,
      });

      // Mark both as running
      env.daemon.repos.subAgents.update(w1.id, { status: "running" });
      env.daemon.repos.subAgents.update(w2.id, { status: "running" });

      // W-ONE submits handoff while W-TWO is still running -> card written to channel="anna", NO wake yet!
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: w1.id,
        summaryMd: "W-ONE 交付完成",
        changedFiles: ["a.ts"],
        verifyPassed: true,
      });

      await Bun.sleep(260);
      expect(annaWakePrompts.length).toBe(0);

      // Verify structured HandoffDeliveryCard was persisted directly into channel="anna" with projectId & subAgentId
      const annaMsgs = env.daemon.repos.messages.listHistory({ channel: "anna" }).messages;
      const cardMsg = annaMsgs.find((m) => m.meta?.cardKind === "handoff_delivery");
      expect(cardMsg).toBeDefined();
      expect(cardMsg?.subtag).toBe("handoff_delivery");
      expect(cardMsg?.projectId).toBe(project.id);
      expect(cardMsg?.subAgentId).toBe(w1.id);
      expect(cardMsg?.meta?.code).toBe("W-ONE");

      // Now W-TWO submits handoff (last running sibling finishes) -> ONE merged batch wake to anna:global after debounce!
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: w2.id,
        summaryMd: "W-TWO 交付完成",
        changedFiles: ["b.ts"],
        verifyPassed: true,
      });

      await waitUntil(() => annaWakePrompts.length >= 1, 5000);
      await Bun.sleep(200);
      expect(annaWakePrompts.length).toBe(1);
      expect(annaWakePrompts[0]).toContain("W-ONE");
      expect(annaWakePrompts[0]).toContain("W-TWO");
      expect(annaWakePrompts[0]).toContain(project.id);

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T38.3: Tri-modal isolation — readonly in non-git folder & direct write mutex + rollbackDirect", async () => {
    const seenPermissions: Array<{ subAgentId?: string; permissionMode?: string }> = [];
    let releaseDirect1: (() => void) | null = null;
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        seenPermissions.push({
          subAgentId: req.env.ANNA_SUB_AGENT_ID,
          permissionMode: req.permissionMode,
        });
        if (req.prompt.includes("[hold-direct-1]")) {
          await new Promise<void>((resolve) => {
            releaseDirect1 = resolve;
          });
        }
        return { text: "ok", externalSid: "iso-sid", costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    try {
      const plainDir = join(env.tempRoot, "non-git-folder");
      mkdirSync(plainDir, { recursive: true });
      writeFileSync(join(plainDir, "doc.txt"), "original-content\n", "utf8");

      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "PlainOps",
        rootPath: plainDir,
        botKind: "ops",
        orchestratorCli: "claude",
      });

      // 1. Legacy "readonly" RPC parameter gracefully maps to "direct" in non-git folder without forced readOnly lock
      const { subAgent: ro } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "RO-AUDIT",
        taskTitle: "只读分析",
        isolationMode: "readonly",
        autoStart: true,
      });
      expect(ro.isolationMode).toBe("direct");
      expect(ro.branch).toBe("(direct)");
      await waitUntil(() => seenPermissions.some((p) => p.subAgentId === ro.id), 5000);
      expect(seenPermissions.find((p) => p.subAgentId === ro.id)?.permissionMode).not.toBe("readOnly");

      // Legacy SQLite row with isolation_mode = 'readonly' also reads smoothly as 'direct'
      env.daemon.sqlite.db
        .query("UPDATE sub_agents SET isolation_mode = 'readonly' WHERE id = ?")
        .run(ro.id);
      expect(env.daemon.repos.subAgents.getById(ro.id)?.isolationMode).toBe("direct");

      // Direct mode audit/chat handoff without verifyCommandRan does NOT mark verifyPassed=false (no false error state)
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: ro.id,
        summaryMd: "零改动审计结论已交付",
        changedFiles: [],
        verifyPassed: false,
      });
      expect(env.daemon.repos.subAgents.getById(ro.id)?.verifyPassed).toBeNull();

      // Guardrail: discard + GcReaper MUST NEVER delete plainDir or doc.txt!
      await client.call("subagent.discard", { subAgentId: ro.id, reason: "test_ro_guard" });
      env.daemon.repos.subAgents.update(ro.id, { status: "pending_gc" });
      await env.daemon.gcReaper.sweepOnce();
      expect(existsSync(join(plainDir, "doc.txt"))).toBe(true);
      expect(readFileSync(join(plainDir, "doc.txt"), "utf8")).toBe("original-content\n");

      // 2. direct mode: 2 concurrent spawns -> 1st running, 2nd queued by direct write mutex
      const { subAgent: d1 } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "DIR-1",
        taskTitle: "直接修改1",
        specMd: "[hold-direct-1]",
        isolationMode: "direct",
        autoStart: true,
      });
      await waitUntil(() => releaseDirect1 !== null, 5000);
      expect(d1.hasDirectBackup).toBe(true);

      const { subAgent: d2 } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "DIR-2",
        taskTitle: "直接修改2",
        isolationMode: "direct",
        autoStart: true,
      });
      expect(env.daemon.repos.subAgents.getById(d2.id)?.status).toBe("queued");
      // Queued direct sub-agent defers backup until mutex is actually acquired (never snapshots stale pre-d1 state)
      expect(d2.hasDirectBackup).toBe(false);

      // Mutate existing file & create a new file while d1 holds workspace
      writeFileSync(join(plainDir, "doc.txt"), "mutated-content\n", "utf8");
      writeFileSync(join(plainDir, "extra-new.txt"), "brand-new\n", "utf8");

      // Release d1 and call subagent.rollbackDirect -> restores doc.txt and removes extra-new.txt,
      // and releases direct mutex so d2 acquires fresh post-rollback backup & starts!
      releaseDirect1!();
      await waitUntil(() => !env.daemon.commandBus.isConversationBusy(`subagent:${d1.id}`), 5000);

      const rb = await client.call("subagent.rollbackDirect", { subAgentId: d1.id });
      expect(rb.ok).toBe(true);
      expect(rb.restoredCount).toBeGreaterThanOrEqual(1);
      expect(rb.removedNewCount).toBe(1);
      expect(readFileSync(join(plainDir, "doc.txt"), "utf8")).toBe("original-content\n");
      expect(existsSync(join(plainDir, "extra-new.txt"))).toBe(false);
      // After mutex release, d2 has captured its fresh pre-edit backup
      await waitUntil(() => env.daemon.repos.subAgents.getById(d2.id)?.hasDirectBackup === true, 5000);

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T38.4: @-Handoff relay & taskSpecMd are delivered in initial User Turn prompt while Worker systemPrompt stays static (KV-Cache safe)", async () => {
    let capturedSystemPrompt = "";
    let capturedPrompt = "";
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        if (req.env.ANNA_ROLE === "sub_agent") {
          capturedSystemPrompt = req.systemPrompt ?? "";
          capturedPrompt = req.prompt;
        }
        return { text: "downstream ack", externalSid: "rel-sid", costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "handoff-relay");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "RelayProj",
        rootPath: repoDir,
        orchestratorCli: "claude",
      });

      const { subAgent: arch } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "ARCH-V2-CARBON",
        taskTitle: "设计蓝图",
        isolationMode: "direct",
        autoStart: false,
      });
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: arch.id,
        summaryMd: "蓝图核心结论：零跳无头分片 + 14帧超采样图标",
        changedFiles: [],
        verifyPassed: true,
      });

      // Spawn downstream passing code string in handoffFromAgentIds!
      const { subAgent: worker } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "V2-NEON",
        taskTitle: "按蓝图施工",
        specMd: "严格执行 V2 规格书",
        handoffFromAgentIds: ["ARCH-V2-CARBON"],
        autoStart: true,
      });

      await waitUntil(() => capturedPrompt.length > 0, 5000);
      expect(capturedPrompt).toContain('<upstream_handoff code="ARCH-V2-CARBON"');
      expect(capturedPrompt).toContain("零跳无头分片 + 14帧超采样图标");
      expect(capturedPrompt).toContain("严格执行 V2 规格书");
      // Part A (A-3): per-round taskSpecMd & upstream handoffs MUST NOT pollute static systemPrompt
      expect(capturedSystemPrompt).not.toContain("严格执行 V2 规格书");
      expect(capturedSystemPrompt).not.toContain('<upstream_handoff code="ARCH-V2-CARBON"');

      // Also verify MCP anna_read_context resolves by code
      const saToken = env.daemon.mcpGateway.issueSessionToken({
        roleScope: "sub_agent",
        projectId: project.id,
        subAgentId: worker.id,
      });
      const res = await fetch(`${env.httpUrl}/mcp?st=${encodeURIComponent(saToken.token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "anna_read_context", arguments: { includeUpstreamDiffSummary: true } },
        }),
      });
      const bodyText = await res.text();
      expect(bodyText).toContain("ARCH-V2-CARBON");
      expect(bodyText).toContain("零跳无头分片");

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T38.5 (A-1): 83k+ tokens preserves native CLI session without 80k distillation wipe, while keeping session_checkpoints table intact", async () => {
    let turnNum = 0;
    const preamblesSeen: Array<string | undefined> = [];
    const sidsSeen: Array<string | null | undefined> = [];
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        turnNum += 1;
        preamblesSeen.push(req.newSessionPreamble);
        sidsSeen.push(req.externalSid);
        return {
          text: `turn-${turnNum} reply`,
          externalSid: req.externalSid ?? `anna-sid-${turnNum}`,
          costUsd: 0.01,
          exitCode: 0,
          aborted: false,
          // Turn 1 hits 5000 + 78000 = 83,000 tokens: CLI manages compaction natively!
          usage:
            turnNum === 1
              ? { inputTokens: 5000, cacheCreationTokens: 0, cacheReadTokens: 78000, outputTokens: 800 }
              : { inputTokens: 1200, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 200 },
        };
      },
    });

    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      await client.call("chat.send", { channel: "anna", text: "第一轮超大上下文任务" });
      await waitUntil(() => turnNum >= 1 && !env.daemon.commandBus.isConversationBusy("anna:global"), 5000);
      await Bun.sleep(150);

      // A-1: 80k auto-distiller MUST NOT wipe externalSid or create distilled checkpoints
      expect(env.daemon.repos.settings.get().annaExternalSid).toBe("anna-sid-1");

      // Turn 2 resumes the exact same native CLI session without injecting <distilled_session_checkpoint>
      await client.call("chat.send", { channel: "anna", text: "第二轮续聊" });
      await waitUntil(() => turnNum >= 2 && !env.daemon.commandBus.isConversationBusy("anna:global"), 5000);
      expect(sidsSeen[1]).toBe("anna-sid-1");
      expect(preamblesSeen[1] ?? "").not.toContain("<distilled_session_checkpoint>");

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T38.6 (A-10): Steer aborts directly without legacy 10s soft-steer layer; explicit Stop aborts immediately", async () => {
    let firstTurnReq: AgentTurnRequest | null = null;
    let firstTurnAbortReason: unknown = null;
    const promptsSeen: string[] = [];

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        promptsSeen.push(req.prompt);
        if (req.prompt.includes("[tool-in-flight]")) {
          firstTurnReq = req;
          const toolId = "tool-call-1";
          req.onEvent({
            type: "trace",
            item: { id: toolId, ts: Date.now(), kind: "tool", title: "Shell: bun test", toolName: "shell", status: "running" },
          });
          await new Promise<void>((resolve) => {
            if (req.signal?.aborted) {
              firstTurnAbortReason = req.signal.reason;
              resolve();
              return;
            }
            req.signal?.addEventListener(
              "abort",
              () => {
                firstTurnAbortReason = req.signal?.reason;
                resolve();
              },
              { once: true },
            );
          });
          return { text: "partial before steer", externalSid: "st-sid", costUsd: 0, exitCode: 0, aborted: Boolean(req.signal?.aborted) };
        }
        if (req.prompt.includes("[hard-stop-tool]")) {
          const toolId = "tool-call-2";
          req.onEvent({
            type: "trace",
            item: { id: toolId, ts: Date.now(), kind: "tool", title: "Shell: long-cmd", toolName: "shell", status: "running" },
          });
          await new Promise<void>((resolve) => {
            req.signal?.addEventListener("abort", () => resolve(), { once: true });
          });
          return { text: "", externalSid: "st-sid", costUsd: 0, exitCode: 130, aborted: true };
        }
        return { text: `steered reply: ${req.prompt}`, externalSid: "st-sid", costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      // 1. Start turn with an in-progress tool
      await client.call("chat.send", { channel: "anna", text: "跑一下测试 [tool-in-flight]" });
      await waitUntil(() => firstTurnReq !== null && env.daemon.commandBus.hasInProgressTool("anna:global"), 5000);

      // 2. Send a STEER message -> triggers steer abort directly & drains steered message (protocol-level 1.5s grace in ACP)
      const steerRes = await client.call("chat.send", {
        channel: "anna",
        text: "顺便改用严格模式",
        deliveryMode: "steer",
      });
      expect(steerRes.queued).not.toBeNull();
      expect(env.daemon.commandBus.isSoftSteerPending("anna:global")).toBe(false);

      await waitUntil(
        () => promptsSeen.some((p) => p.includes("顺便改用严格模式")) && !env.daemon.commandBus.isConversationBusy("anna:global"),
        5000,
      );
      expect(firstTurnAbortReason).toBeTruthy();

      // 4. Explicit red Stop (`chat.abort`) while tool is in_progress MUST abort IMMEDIATELY (never waits!)
      await client.call("chat.send", { channel: "anna", text: "启动长命令 [hard-stop-tool]" });
      await waitUntil(() => env.daemon.commandBus.hasInProgressTool("anna:global"), 5000);
      const stopRes = await client.call("chat.abort", { channel: "anna" });
      expect(stopRes.aborted).toBe(true);
      await waitUntil(() => !env.daemon.commandBus.isConversationBusy("anna:global"), 5000);

      await client.close();
    } finally {
      await env.cleanup();
    }
  });
});
