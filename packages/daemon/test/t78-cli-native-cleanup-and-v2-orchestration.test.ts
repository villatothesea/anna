import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  formatReleaseCode,
  formatTaskCardCode,
  type ReleaseDTO,
  type TaskCardDTO,
  type WorkspaceSnapshotDTO,
} from "@anna/shared";
import { slimWorkspaceSnapshotForMobile, MOBILE_SNAPSHOT_TARGET_BYTES } from "../src/remote/mobile-snapshot.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

describe("T78: CLI Native Cleanup (Part A) & Briefing V2 Full-Stack Orchestration (Part B)", () => {
  // ==========================================================================
  // 1. A-4: anna_submit_handoff during live turn defers review flip & Auto-Wake until turn settles
  // ==========================================================================
  test("T78.1 (A-4): live Worker calling anna_submit_handoff stays running with 0 Auto-Wakes until end_turn, then atomically flips to review & emits 1 Auto-Wake with [C-001]", async () => {
    let releaseWorkerTurn: (() => void) | null = null;
    let handoffSubmitted = false;
    const annaWakePrompts: string[] = [];
    let daemonRef: Awaited<ReturnType<typeof createTestDaemon>>["daemon"] | null = null;

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        if (req.env.ANNA_ROLE === "global") {
          annaWakePrompts.push(req.prompt);
          return {
            text: "已验收 C-001",
            externalSid: req.externalSid ?? "anna-sid-a4",
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        }
        const saId = req.env.ANNA_SUB_AGENT_ID!;
        writeFileSync(join(req.cwd, "feature-a4.ts"), "export const a4 = true;\n", "utf8");
        // Worker calls anna_submit_handoff while the turn is still live
        await daemonRef!.lifecycleService.submitWorkerHandoff({
          subAgentId: saId,
          summaryMd: "完成 A-4 改动并自测通过",
          changedFiles: ["feature-a4.ts"],
          verifyPassed: true,
        });
        handoffSubmitted = true;
        // Stay live until test verifies mid-turn state (simulating 50ms+ post-tool tail before end_turn)
        await new Promise<void>((resolve) => {
          releaseWorkerTurn = resolve;
        });
        return {
          text: "已提交交接并完成收尾。",
          externalSid: "worker-sid-a4",
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      },
    });
    daemonRef = env.daemon;

    try {
      env.daemon.commandBus.setAutoWakeTimings({
        globalDebounceMs: 20,
        siblingWaitMs: 0,
        siblingMaxWaitMs: 0,
      });
      const repoDir = await createTestGitRepo(env.tempRoot, "t78-a4-repo");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "T78-A4",
        rootPath: repoDir,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "BE-A4",
        taskTitle: "A-4 原子交接验证",
        specMd: "完成 feature-a4.ts",
        isolationMode: "worktree",
        autoStart: true,
      });

      await waitUntil(() => handoffSubmitted && releaseWorkerTurn !== null, 5_000);
      await Bun.sleep(80);

      // While Worker turn is STILL LIVE:
      // 1. Sub-agent & TaskCard MUST remain `running` (not prematurely flipped to `review`)
      // 2. ZERO Auto-Wake calls fired to ANNA
      const saMid = env.daemon.repos.subAgents.getById(subAgent.id)!;
      const cardMid = env.daemon.repos.taskCards.findActiveBySubAgent(subAgent.id)!;
      expect(saMid.status).toBe("running");
      expect(cardMid.code).toBe("C-001");
      expect(cardMid.status).toBe("running");
      expect(annaWakePrompts.length).toBe(0);

      // Now let Worker hit end_turn
      releaseWorkerTurn!();

      await waitUntil(
        () =>
          env.daemon.repos.subAgents.getById(subAgent.id)?.status === "review" &&
          annaWakePrompts.length >= 1,
        5_000,
      );
      await Bun.sleep(80);

      // After end_turn: atomically flipped to `review` with EXACTLY 1 Auto-Wake carrying `[C-001]`
      const saAfter = env.daemon.repos.subAgents.getById(subAgent.id)!;
      const cardAfter = env.daemon.repos.taskCards.getById(cardMid.id)!;
      expect(saAfter.status).toBe("review");
      expect(cardAfter.status).toBe("review");
      expect(annaWakePrompts.length).toBe(1);
      expect(annaWakePrompts[0]).toContain("[C-001]");

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);

  // ==========================================================================
  // 2. Part B: Cross-round hot-reuse zero contamination (worktree + direct) & KV-Cache stability
  // ==========================================================================
  test("T78.2 (Part B): worktree hot-reuse & direct mode seal Round 1 cleanly, prevent checklist contamination, refresh taskTitle, and keep Worker systemPrompt byte-identical", async () => {
    const workerReqs: Array<{ subAgentId: string; systemPrompt: string; prompt: string }> = [];
    let workerTurnCount = 0;

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        if (req.env.ANNA_ROLE === "sub_agent") {
          workerTurnCount += 1;
          workerReqs.push({
            subAgentId: req.env.ANNA_SUB_AGENT_ID ?? "",
            systemPrompt: req.systemPrompt ?? "",
            prompt: req.prompt,
          });
          if (req.env.ANNA_SUB_AGENT_ID && req.prompt.includes("第一轮代码")) {
            writeFileSync(join(req.cwd, "round1.ts"), "export const r1 = 1;\n", "utf8");
          } else if (req.env.ANNA_SUB_AGENT_ID && req.prompt.includes("第二轮优化")) {
            writeFileSync(join(req.cwd, "round2.ts"), "export const r2 = 2;\n", "utf8");
          }
          return {
            text: `worker round #${workerTurnCount} done`,
            externalSid: req.externalSid ?? "worker-reuse-sid",
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        }
        return {
          text: "anna ack",
          externalSid: "anna-reuse-sid",
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      },
    });

    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "t78-reuse-repo");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "T78-Reuse",
        rootPath: repoDir,
      });

      // --- Part 2A: Worktree hot-reuse ---
      const { subAgent: wtWorker } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "BE-REUSE",
        taskTitle: "第一轮实现",
        specMd: "完成第一轮代码",
        checklist: ["旧项1", "旧项2"],
        isolationMode: "worktree",
        autoStart: true,
      });

      await waitUntil(() => !env.daemon.commandBus.isConversationBusy(`subagent:${wtWorker.id}`), 5_000);
      const c1 = env.daemon.repos.taskCards.list({ projectId: project.id })[0]!;
      expect(c1.code).toBe("C-001");
      expect(c1.items.map((i) => i.title)).toEqual(["旧项1", "旧项2"]);

      // Merge C-001 with keepWarm: true -> C-001 sealed as merged_unreleased
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: wtWorker.id,
        summaryMd: "第一轮完成",
        changedFiles: ["round1.ts"],
        verifyPassed: true,
      });
      const mergeRes = await client.call("worktree.merge", {
        subAgentId: wtWorker.id,
        keepWarm: true,
      });
      expect(mergeRes.merged).toBe(true);
      expect(env.daemon.repos.taskCards.getById(c1.id)?.status).toBe("merged_unreleased");

      // Dispatch Round 2 on the SAME warm worker slot via MCP bridge `sendToSubAgent`
      const mcpToken = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });
      const sendRes = await fetch(`${env.httpUrl}/mcp?st=${encodeURIComponent(mcpToken.token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "anna_send_to_worker",
            arguments: {
              subAgentId: wtWorker.id,
              prompt: "请开始第二轮优化任务",
              taskTitle: "第二轮优化",
              checklist: ["新项A"],
            },
          },
        }),
      });
      expect(sendRes.ok).toBe(true);
      const sendBody = (await sendRes.json()) as { error?: unknown; result?: { isError?: boolean } };
      expect(sendBody.error).toBeUndefined();
      expect(sendBody.result?.isError).not.toBe(true);

      await waitUntil(
        () =>
          workerReqs.filter((r) => r.subAgentId === wtWorker.id).length >= 2 &&
          !env.daemon.commandBus.isConversationBusy(`subagent:${wtWorker.id}`),
        5_000,
      );

      const updatedSlot = env.daemon.repos.subAgents.getById(wtWorker.id)!;
      expect(updatedSlot.taskTitle).toBe("第二轮优化");

      const allCardsAfterWt = env.daemon.repos.taskCards
        .list({ projectId: project.id })
        .sort((a, b) => a.seq - b.seq);
      expect(allCardsAfterWt.length).toBe(2);
      const c2 = allCardsAfterWt[1]!;
      expect(c2.code).toBe("C-002");
      expect(c2.title).toBe("第二轮优化");
      expect(c2.fromCardId).toBe(c1.id);
      expect(c2.items.map((i) => i.title)).toEqual(["新项A"]);

      // Worker systemPrompt MUST be 100% byte-identical between Round 1 and Round 2 (KV-Cache!)
      const wtReqs = workerReqs.filter((r) => r.subAgentId === wtWorker.id);
      expect(wtReqs.length).toBe(2);
      expect(wtReqs[0]!.systemPrompt).toBe(wtReqs[1]!.systemPrompt);
      expect(wtReqs[0]!.systemPrompt).not.toContain("完成第一轮代码");
      expect(wtReqs[0]!.prompt).toContain('<round_task card="C-001">');
      expect(wtReqs[1]!.prompt).toContain('<round_task card="C-002">');

      // --- Part 2B: Direct mode auto-archive & zero Round-2 contamination ---
      const { subAgent: dirWorker } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "DIR-RESEARCH",
        taskTitle: "直连调研第一轮",
        checklist: ["调研项1", "调研项2"],
        isolationMode: "direct",
        autoStart: true,
      });
      await waitUntil(
        () => !env.daemon.commandBus.isConversationBusy(`subagent:${dirWorker.id}`),
        5_000,
      );
      const dirCards1 = env.daemon.repos.taskCards
        .list({ projectId: project.id })
        .filter((c) => c.subAgentId === dirWorker.id);
      expect(dirCards1.length).toBe(1);
      const dirC1 = dirCards1[0]!;
      expect(dirC1.items.map((i) => i.title)).toEqual(["调研项1", "调研项2"]);

      // Mark all items done via updateSubAgentChecklist (simulating ANNA acceptance)
      const dirSlot = env.daemon.repos.subAgents.getById(dirWorker.id)!;
      const doneUpdates = (dirSlot.checklist ?? []).map((it) => ({
        id: it.id,
        status: "done" as const,
        feedback: "验收通过",
      }));
      env.daemon.lifecycleService.updateSubAgentChecklist({
        subAgentId: dirWorker.id,
        actor: "anna",
        updates: doneUpdates,
      });

      // Direct card auto-archived AND old checklist items archived cleanly
      expect(env.daemon.repos.taskCards.getById(dirC1.id)?.status).toBe("archived");
      const dirSlotAfterDone = env.daemon.repos.subAgents.getById(dirWorker.id)!;
      expect((dirSlotAfterDone.checklist ?? []).every((i) => i.archived === true)).toBe(true);

      // Start Round 2 on the SAME direct slot -> new card has ONLY Round 2 items (zero Round 1 leakage!)
      const sendDirRes = await fetch(`${env.httpUrl}/mcp?st=${encodeURIComponent(mcpToken.token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "anna_send_to_worker",
            arguments: {
              subAgentId: dirWorker.id,
              prompt: "开始第二轮直连调研",
              taskTitle: "直连调研第二轮",
              checklist: ["新调研项X"],
            },
          },
        }),
      });
      expect(sendDirRes.ok).toBe(true);

      await waitUntil(
        () => !env.daemon.commandBus.isConversationBusy(`subagent:${dirWorker.id}`),
        5_000,
      );
      const dirCards2 = env.daemon.repos.taskCards
        .list({ projectId: project.id })
        .filter((c) => c.subAgentId === dirWorker.id)
        .sort((a, b) => a.seq - b.seq);
      expect(dirCards2.length).toBe(2);
      expect(dirCards2[1]!.title).toBe("直连调研第二轮");
      expect(dirCards2[1]!.fromCardId).toBe(dirC1.id);
      expect(dirCards2[1]!.items.map((i) => i.title)).toEqual(["新调研项X"]);

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 25_000);

  // ==========================================================================
  // 3. Part B: Full-path state mirroring — zero fake spinners (0-diff, stop, askDecision)
  // ==========================================================================
  test("T78.3 (Part B): zero-diff exit, user stop, and decision block/resume mirror cleanly onto task_cards with zero fake spinners", async () => {
    let releaseStopTurn: (() => void) | null = null;

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        if (req.prompt.includes("[wait-for-stop]")) {
          await new Promise<void>((resolve) => {
            releaseStopTurn = resolve;
            req.signal?.addEventListener("abort", () => resolve(), { once: true });
          });
          return { text: "partial", externalSid: "sid-stop", costUsd: 0, exitCode: 130, aborted: true };
        }
        // Normal 0-diff text answer (no file writes, no handoff)
        return { text: "已完成分析，无需修改代码。", externalSid: "sid-0diff", costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "t78-mirror-repo");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "T78-Mirror",
        rootPath: repoDir,
      });

      // Case A: 0-diff natural exit (no handoff) -> both sub_agent & task_card settle to `waiting`
      const { subAgent: wZeroDiff } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "W-0DIFF",
        taskTitle: "纯分析无改动",
        specMd: "回答架构问题",
        isolationMode: "worktree",
        autoStart: true,
      });
      await waitUntil(
        () => !env.daemon.commandBus.isConversationBusy(`subagent:${wZeroDiff.id}`),
        5_000,
      );
      expect(env.daemon.repos.subAgents.getById(wZeroDiff.id)?.status).toBe("waiting");
      const cardZero = env.daemon.repos.taskCards.findActiveBySubAgent(wZeroDiff.id)!;
      expect(cardZero.status).toBe("waiting");

      // Case B: User clicks Stop mid-turn -> both sub_agent & task_card settle to `waiting`
      const { subAgent: wStop } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "W-STOP",
        taskTitle: "长任务待中止",
        specMd: "[wait-for-stop]",
        isolationMode: "worktree",
        autoStart: true,
      });
      await waitUntil(() => releaseStopTurn !== null, 5_000);
      expect(env.daemon.repos.taskCards.findActiveBySubAgent(wStop.id)?.status).toBe("running");

      await client.call("subagent.stop", { subAgentId: wStop.id });
      await waitUntil(
        () => !env.daemon.commandBus.isConversationBusy(`subagent:${wStop.id}`),
        5_000,
      );
      expect(env.daemon.repos.subAgents.getById(wStop.id)?.status).toBe("waiting");
      expect(env.daemon.repos.taskCards.findActiveBySubAgent(wStop.id)?.status).toBe("waiting");

      // Case C: Worker calls anna_ask_decision -> task_card enters `blocked` with livePhase="blocked",
      //         then resolves back to `running` once user resolves the decision!
      const { subAgent: wBlock } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "W-BLOCK",
        taskTitle: "决策阻塞测试",
        isolationMode: "direct",
        autoStart: false,
      });
      const projectRec = env.daemon.repos.projects.getById(project.id)!;
      const wBlockRunning = env.daemon.repos.subAgents.update(wBlock.id, { status: "running" })!;
      env.daemon.taskCardService.onWorkerDispatched({
        project: projectRec,
        subAgent: wBlockRunning,
      });

      const workerToken = env.daemon.mcpGateway.issueSessionToken({
        roleScope: "sub_agent",
        projectId: project.id,
        subAgentId: wBlock.id,
      });
      const askPromise = fetch(`${env.httpUrl}/mcp?st=${encodeURIComponent(workerToken.token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "anna_ask_decision",
            arguments: {
              category: "architecture",
              title: "选择缓存后端",
              description: "请选择本轮缓存实现",
              options: [
                { id: "opt_mem", label: "内存缓存", sub: "简单快速" },
                { id: "opt_sqlite", label: "SQLite 持久化", sub: "重启不丢" },
              ],
            },
          },
        }),
      });

      await waitUntil(
        () => env.daemon.repos.taskCards.findActiveBySubAgent(wBlock.id)?.status === "blocked",
        5_000,
      );
      const blockedCard = env.daemon.repos.taskCards.findActiveBySubAgent(wBlock.id)!;
      expect(blockedCard.status).toBe("blocked");
      expect(blockedCard.livePhase).toBe("blocked");
      expect(blockedCard.liveSummary).toContain("选择缓存后端");

      const pendingDecs = env.daemon.repos.decisions.listPending(project.id);
      expect(pendingDecs.length).toBeGreaterThanOrEqual(1);
      await client.call("decision.resolve", {
        decisionId: pendingDecs[0]!.id,
        optionId: "opt_sqlite",
        resolvedFromChannel: "anna",
      });
      const askRes = await askPromise;
      expect(askRes.ok).toBe(true);

      const resumedCard = env.daemon.repos.taskCards.findActiveBySubAgent(wBlock.id)!;
      expect(resumedCard.status).toBe("running");

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);

  // ==========================================================================
  // 4. Part B: Mobile Relay 200KB Snapshot Guard
  // ==========================================================================
  test("T78.4 (Relay Guard): slimWorkspaceSnapshotForMobile keeps payload <= 200KB while retaining 100% of active & merged_unreleased cards", () => {
    const now = Date.now();
    const longFeedback = "超长历史交接反馈摘要：".repeat(300); // ~3000+ chars
    const manyFiles = Array.from({ length: 30 }, (_, idx) => `packages/daemon/src/mod-${idx}/file-${idx}.ts`);

    const makeCard = (
      seq: number,
      status: TaskCardDTO["status"],
    ): TaskCardDTO => ({
      id: `tc_${seq}`,
      projectId: "proj_1",
      seq,
      code: formatTaskCardCode(seq),
      subAgentId: `sa_${seq}`,
      workerCode: `W-${seq}`,
      fromCardId: null,
      releaseId: status === "released" ? "rel_1" : null,
      kind: "code",
      title: `任务卡片 #${seq} — 详细说明标题`,
      goalSummary: "详细目标说明".repeat(20),
      items: [
        { id: `i_${seq}_1`, title: "子项一", checked: true, updatedAt: now },
        { id: `i_${seq}_2`, title: "子项二", checked: status !== "running", updatedAt: now },
      ],
      feedbackMd: longFeedback,
      livePhase: status === "running" ? "coding" : null,
      liveSummary: status === "running" ? "正在执行回归验证" : null,
      status,
      baseCommit: "aaaaaaaaaaaaaaaa",
      headCommit: "bbbbbbbbbbbbbbbb",
      commits: ["bbbbbbbbbbbbbbbb"],
      mergedCommit: status === "merged_unreleased" || status === "released" ? "cccccccccccccccc" : null,
      diffAdd: 120,
      diffDel: 45,
      changedFiles: manyFiles,
      verifyPassed: true,
      affectedChannels: ["portable"],
      releasedChannels: status === "released" ? ["portable"] : [],
      createdAt: now - (200 - seq) * 1000,
      updatedAt: now - (200 - seq) * 1000,
      mergedAt: null,
      releasedAt: null,
      archivedAt: status === "archived" ? now - (200 - seq) * 1000 : null,
    });

    const activeCards: TaskCardDTO[] = [
      makeCard(151, "running"),
      makeCard(152, "blocked"),
      makeCard(153, "review"),
    ];
    const unreleasedCards: TaskCardDTO[] = [
      makeCard(154, "merged_unreleased"),
      makeCard(155, "merged_unreleased"),
      makeCard(156, "merged_unreleased"),
      makeCard(157, "merged_unreleased"),
    ];
    const archivedCards: TaskCardDTO[] = Array.from({ length: 150 }, (_, i) =>
      makeCard(i + 1, i % 2 === 0 ? "archived" : "released"),
    );

    const releases: ReleaseDTO[] = Array.from({ length: 30 }, (_, i) => ({
      id: `rel_${i + 1}`,
      projectId: "proj_1",
      seq: i + 1,
      code: formatReleaseCode(i + 1),
      status: "released",
      targetCommit: "dddddddddddddddd",
      prevReleaseCommit: "cccccccccccccccc",
      channels: ["portable", "mobile"],
      cardIds: [`tc_${i + 1}`],
      untrackedCommits: [],
      summaryMd: "发版变更清单与说明内容：".repeat(80),
      artifacts: [],
      errorMessage: null,
      createdAt: now - (30 - i) * 10_000,
      updatedAt: now - (30 - i) * 10_000,
      releasedAt: now - (30 - i) * 10_000,
    }));

    const bloatedSnapshot = {
      systemState: {
        annaCliDriver: "claude" as const,
        annaStatus: "idle" as const,
        breakerActive: false,
        totalCostUsd: 0,
      },
      cliSupply: [],
      globalMemory: [],
      botGroups: [],
      projects: [],
      pendingDecisions: [],
      recentAnnaMessages: [],
      taskCards: [...archivedCards, ...unreleasedCards, ...activeCards],
      releases,
    } as unknown as WorkspaceSnapshotDTO;

    const rawBytes = Buffer.byteLength(JSON.stringify(bloatedSnapshot), "utf8");
    expect(rawBytes).toBeGreaterThan(MOBILE_SNAPSHOT_TARGET_BYTES * 3);

    const slimmed = slimWorkspaceSnapshotForMobile(bloatedSnapshot);
    const slimBytes = Buffer.byteLength(JSON.stringify(slimmed), "utf8");
    expect(slimBytes).toBeLessThanOrEqual(MOBILE_SNAPSHOT_TARGET_BYTES);

    // 100% of active + merged_unreleased cards MUST be preserved
    const keptIds = new Set((slimmed.taskCards ?? []).map((c) => c.id));
    for (const c of [...activeCards, ...unreleasedCards]) {
      expect(keptIds.has(c.id)).toBe(true);
    }
    // Historical cards and releases are capped
    const keptHistorical = (slimmed.taskCards ?? []).filter(
      (c) => c.status === "archived" || c.status === "released",
    );
    expect(keptHistorical.length).toBeLessThanOrEqual(15);
    expect((slimmed.releases ?? []).length).toBeLessThanOrEqual(10);
    // Heavy per-card fields are truncated
    for (const c of slimmed.taskCards ?? []) {
      expect((c.changedFiles ?? []).length).toBeLessThanOrEqual(5);
      expect((c.feedbackMd ?? "").length).toBeLessThanOrEqual(301);
    }
  });
});
