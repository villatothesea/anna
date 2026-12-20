import { describe, expect, test } from "bun:test";
import {
  detectAutoWakeContinuationDispatch,
  detectAutoWakeUserFacingContent,
  evaluateAutoWakeExpandPolicy,
  isCollapsedAutoWakeMessage,
  shouldShowMessageInMainChat,
} from "@anna/shared";
import type { AgentTurnRequest } from "../src/harness/driver.interface.ts";
import {
  renderAutoWakeBatchMarkdown,
  type PendingAnnaWakeItem,
} from "../src/orchestrator/auto-wake.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

describe("T100: Auto-Wake Scheme A Auto-Expand & User-Interrupt Zero-Loss Protection", () => {
  test("T100.1: Scheme A pure policy helpers classify continuation dispatch, user-facing content, and collapse/expand decisions accurately", () => {
    // 1. Continuation dispatch detection
    expect(
      detectAutoWakeContinuationDispatch([
        { kind: "tool", status: "ok", toolName: "anna_inspect_worker" },
        { kind: "tool", status: "ok", toolName: "anna_trigger_merge" },
      ]),
    ).toBe(false);
    expect(
      detectAutoWakeContinuationDispatch([
        { kind: "tool", status: "ok", toolName: "anna_send_to_worker" },
      ]),
    ).toBe(true);
    expect(
      detectAutoWakeContinuationDispatch([
        { kind: "tool", status: "ok", toolName: "anna_spawn_worker" },
      ]),
    ).toBe(true);
    expect(
      detectAutoWakeContinuationDispatch([
        { kind: "tool", status: "ok", toolName: "anna_control_worker", args: '{"action":"retry"}' },
      ]),
    ).toBe(true);
    expect(
      detectAutoWakeContinuationDispatch([
        { kind: "tool", status: "ok", toolName: "anna_control_worker", args: '{"action":"archive"}' },
      ]),
    ).toBe(false);
    expect(
      detectAutoWakeContinuationDispatch([
        { kind: "tool", status: "ok", toolName: "anna_manage_arena", args: '{"action":"fanout"}' },
      ]),
    ).toBe(true);
    expect(
      detectAutoWakeContinuationDispatch([
        { kind: "tool", status: "error", toolName: "anna_send_to_worker" },
      ]),
    ).toBe(false);

    // 2. User-facing content detection (images/files, deliverables, questions) + false-positive guards
    expect(
      detectAutoWakeUserFacingContent("初版海报如下：\n![poster](file:///E:/out/poster.png)").reasons,
    ).toContain("image_or_file_link");
    expect(
      detectAutoWakeUserFacingContent("产物已生成：`C:\\tmp\\ui-preview.webp`").reasons,
    ).toContain("image_or_file_link");
    expect(
      detectAutoWakeUserFacingContent("详情见 [报告](file:///E:/docs/report.md)").reasons,
    ).toContain("image_or_file_link");
    expect(
      detectAutoWakeUserFacingContent("已发布交付物", [
        { kind: "tool", status: "ok", toolName: "anna_manage_deliverables", args: '{"action":"publish"}' },
      ]).reasons,
    ).toContain("deliverable");
    expect(
      detectAutoWakeUserFacingContent("已同步架构图", [
        { kind: "tool", status: "ok", toolName: "anna_push_scratchpad" },
      ]).reasons,
    ).toContain("deliverable");
    expect(
      detectAutoWakeUserFacingContent("改动已验收，要不要现在一起发版？").reasons,
    ).toContain("question_or_confirm");
    expect(
      detectAutoWakeUserFacingContent("请确认一下这个配色方案。").reasons,
    ).toContain("question_or_confirm");
    expect(
      detectAutoWakeUserFacingContent("Ready to release, should I proceed?").reasons,
    ).toContain("question_or_confirm");

    // False positives: code file paths, query params in URLs, `?` in inline code or fences
    expect(
      detectAutoWakeUserFacingContent(
        "已检查 `src/foo.ts` 与 `const x = a?.b ?? 1`，单测有报错已打回返工。参考 https://example.com/docs?tab=1",
      ),
    ).toEqual({ matched: false, reasons: [] });
    expect(
      detectAutoWakeUserFacingContent("```ts\nconst q = '要不要?';\n```\n已打回 W1 返工修复构建。"),
    ).toEqual({ matched: false, reasons: [] });

    // 3. Scheme A combined policy
    // Stopped waiting for user (no continuation dispatch, no running workers) -> auto-expand without [FINAL_DELIVERY]
    const stoppedDecision = evaluateAutoWakeExpandPolicy({
      explicitFinalDelivery: false,
      hasAnomaly: false,
      calledAskDecision: false,
      releaseFailed: false,
      replyText: "已完成核验并合入 main，全部单测通过。",
      traceSteps: [
        { kind: "tool", status: "ok", toolName: "anna_inspect_worker" },
        { kind: "tool", status: "ok", toolName: "anna_trigger_merge" },
      ],
      hasRunningProjectWorkers: false,
    });
    expect(stoppedDecision.shouldExpand).toBe(true);
    expect(stoppedDecision.isFinalDelivery).toBe(true);
    expect(stoppedDecision.reasons).toContain("stopped_waiting_user");

    // Pure intermediate rework -> collapsed
    const reworkDecision = evaluateAutoWakeExpandPolicy({
      explicitFinalDelivery: false,
      hasAnomaly: false,
      calledAskDecision: false,
      releaseFailed: false,
      replyText: "单测有 1 处断言失败，已打回 FE-1 返工修复。",
      traceSteps: [{ kind: "tool", status: "ok", toolName: "anna_send_to_worker" }],
      hasRunningProjectWorkers: true,
    });
    expect(reworkDecision.shouldExpand).toBe(false);
    expect(reworkDecision.isFinalDelivery).toBe(false);

    // Sibling still running, plain reply -> collapsed
    const siblingRunningDecision = evaluateAutoWakeExpandPolicy({
      explicitFinalDelivery: false,
      hasAnomaly: false,
      calledAskDecision: false,
      releaseFailed: false,
      replyText: "W1 已验收合入，继续等待 W2 完成。",
      traceSteps: [{ kind: "tool", status: "ok", toolName: "anna_trigger_merge" }],
      hasRunningProjectWorkers: true,
    });
    expect(siblingRunningDecision.shouldExpand).toBe(false);

    // Rework dispatched OR sibling running, BUT reply includes image/question -> auto-expand!
    const reworkWithImage = evaluateAutoWakeExpandPolicy({
      explicitFinalDelivery: false,
      hasAnomaly: false,
      calledAskDecision: false,
      releaseFailed: false,
      replyText: "已打回 W1 调细节，同时先看当前出图：![preview](file:///E:/out/v1.png)",
      traceSteps: [{ kind: "tool", status: "ok", toolName: "anna_send_to_worker" }],
      hasRunningProjectWorkers: true,
    });
    expect(reworkWithImage.shouldExpand).toBe(true);
    expect(reworkWithImage.isFinalDelivery).toBe(true);
    expect(reworkWithImage.reasons).toContain("image_or_file_link");

    // Prompt rendering reflects Scheme A (does not require manually writing [FINAL_DELIVERY])
    const sampleItem: PendingAnnaWakeItem = {
      projectId: "proj-1",
      projectName: "Demo",
      subAgentId: "sa-1",
      cardId: "card-1",
      cardCode: "C-101",
      code: "W1",
      isolationMode: "worktree",
      status: "review",
      branch: "wt/w1",
      cliDriver: "antigravity",
      modelId: null,
      kind: "handoff",
      add: 12,
      del: 3,
      filesChanged: 1,
      verifyLabel: "PASS",
      verifyPassed: true,
      checklistSummary: "1/1 review (0 done)",
      scopeViolations: [],
      summaryExcerpt: "done",
      errorCategory: null,
      errorCode: null,
      errorLabel: null,
      errExcerpt: "",
      recoveryHint: null,
      errorRecoverable: null,
      capturedMergedCommit: null,
      capturedTurnId: "t1",
      capturedAt: Date.now(),
    };
    const promptNoOther = renderAutoWakeBatchMarkdown([sampleItem], { hasOtherActiveWorkers: false });
    expect(promptNoOther).toContain("无需手写 `[FINAL_DELIVERY]`");
    expect(promptNoOther).toContain("Daemon 会自动展开完整气泡");
  });

  test("T100.2: E2E Scheme A auto-expands stopped / image / question / [FINAL_DELIVERY] turns and collapses pure intermediate rework or running-sibling turns", async () => {
    let scenario:
      | "stopped_no_tag"
      | "rework_plain"
      | "sibling_running_plain"
      | "sibling_running_with_image"
      | "sibling_running_with_question"
      | "sibling_running_explicit_tag" = "stopped_no_tag";

    const env = await createTestDaemon({
      fixtureHandler: async (req: AgentTurnRequest) => {
        if (req.sessionScopeKey === "anna:global") {
          if (scenario === "stopped_no_tag") {
            req.onEvent({
              type: "trace",
              item: {
                id: "tr-inspect-1",
                ts: Date.now(),
                kind: "tool",
                status: "ok",
                toolName: "anna_inspect_worker",
                title: "anna_inspect_worker",
              },
            });
            return {
              text: "W-STOP 已验收完成，改动无问题，所有任务已收口。",
              externalSid: "anna-t100-sid",
              costUsd: 0,
              exitCode: 0,
              aborted: false,
            };
          }
          if (scenario === "rework_plain") {
            req.onEvent({
              type: "trace",
              item: {
                id: "tr-rework-1",
                ts: Date.now(),
                kind: "tool",
                status: "ok",
                toolName: "anna_send_to_worker",
                title: "anna_send_to_worker",
              },
            });
            return {
              text: "W-REWORK 缺少边界单测，已打回继续补充。",
              externalSid: "anna-t100-sid",
              costUsd: 0,
              exitCode: 0,
              aborted: false,
            };
          }
          if (scenario === "sibling_running_plain") {
            return {
              text: "W-SIB-A 已验收完成，继续等待并行任务结束。",
              externalSid: "anna-t100-sid",
              costUsd: 0,
              exitCode: 0,
              aborted: false,
            };
          }
          if (scenario === "sibling_running_with_image") {
            return {
              text: "W-IMG 已出图：![首屏预览](file:///E:/renders/hero.png)",
              externalSid: "anna-t100-sid",
              costUsd: 0,
              exitCode: 0,
              aborted: false,
            };
          }
          if (scenario === "sibling_running_with_question") {
            return {
              text: "W-ASK 改动已就绪，请确认要不要连同旧开关一起下线？",
              externalSid: "anna-t100-sid",
              costUsd: 0,
              exitCode: 0,
              aborted: false,
            };
          }
          return {
            text: "[FINAL_DELIVERY] W-TAG 显式标签兼容交付摘要。",
            externalSid: "anna-t100-sid",
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        }
        return { text: "worker ok", externalSid: "w-sid", costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    try {
      env.daemon.commandBus.setAutoWakeTimings({
        globalDebounceMs: 20,
        siblingWaitMs: 0,
        siblingMaxWaitMs: 0,
      });
      const repoDir = await createTestGitRepo(env.tempRoot, "t100-scheme-a");
      const project = await env.daemon.projectService.createProject({
        name: "T100 Scheme A",
        rootPath: repoDir,
        orchestratorCli: "claude",
      });

      const triggerHandoff = async (code: string, expectedReplySubstring: string) => {
        const w = await env.daemon.lifecycleService.spawnSubAgent({
          projectId: project.id,
          code,
          taskTitle: `任务 ${code}`,
          autoStart: false,
        });
        env.daemon.repos.subAgents.update(w.id, { status: "running" });
        await env.daemon.lifecycleService.submitWorkerHandoff({
          subAgentId: w.id,
          summaryMd: `${code} 完成`,
          changedFiles: [`src/${code}.ts`],
          verifyPassed: true,
        });
        await waitUntil(() => {
          const msgs = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 60 }).messages;
          return msgs.some((m) => m.senderKind === "anna" && m.contentMd.includes(expectedReplySubstring));
        }, 10_000);
        const reply = env.daemon.repos.messages
          .listHistory({ channel: "anna", limit: 60 })
          .messages.find((m) => m.senderKind === "anna" && m.contentMd.includes(expectedReplySubstring));
        return { worker: w, reply: reply! };
      };

      // Case A: Stopped waiting for user (no [FINAL_DELIVERY] tag!) -> AUTO-EXPAND
      scenario = "stopped_no_tag";
      const resStopped = await triggerHandoff("W-STOP", "W-STOP 已验收完成");
      expect(resStopped.reply.meta?.visibility).toBe("visible");
      expect(resStopped.reply.meta?.autoWakeEscalated).toBe(true);
      expect(resStopped.reply.meta?.autoWakeFinalDelivery).toBe(true);
      expect(isCollapsedAutoWakeMessage(resStopped.reply)).toBe(false);
      expect(shouldShowMessageInMainChat(resStopped.reply)).toBe(true);

      // Case B: Pure intermediate rework (`anna_send_to_worker`) -> COLLAPSED
      scenario = "rework_plain";
      const resRework = await triggerHandoff("W-REWORK", "W-REWORK 缺少边界单测");
      expect(resRework.reply.meta?.visibility).toBe("collapsed");
      expect(resRework.reply.meta?.autoWakeFinalDelivery).toBeUndefined();
      expect(isCollapsedAutoWakeMessage(resRework.reply)).toBe(true);

      // Spawn a running sibling worker in the same project to test Cases C, D, E, F
      const wBusySibling = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-BUSY-BG",
        taskTitle: "后台并行长任务",
        autoStart: false,
      });
      env.daemon.repos.subAgents.update(wBusySibling.id, { status: "running" });

      // Case C: Sibling still running + plain status reply -> COLLAPSED
      scenario = "sibling_running_plain";
      const resSibPlain = await triggerHandoff("W-SIB-A", "W-SIB-A 已验收完成");
      expect(resSibPlain.reply.meta?.visibility).toBe("collapsed");
      expect(isCollapsedAutoWakeMessage(resSibPlain.reply)).toBe(true);

      // Case D: Sibling still running, BUT reply contains local image -> AUTO-EXPAND
      scenario = "sibling_running_with_image";
      const resSibImg = await triggerHandoff("W-IMG", "W-IMG 已出图");
      expect(resSibImg.reply.meta?.visibility).toBe("visible");
      expect(resSibImg.reply.meta?.autoWakeFinalDelivery).toBe(true);
      expect(isCollapsedAutoWakeMessage(resSibImg.reply)).toBe(false);

      // Case E: Sibling still running, BUT reply asks user a question -> AUTO-EXPAND
      scenario = "sibling_running_with_question";
      const resSibAsk = await triggerHandoff("W-ASK", "W-ASK 改动已就绪");
      expect(resSibAsk.reply.meta?.visibility).toBe("visible");
      expect(resSibAsk.reply.meta?.autoWakeFinalDelivery).toBe(true);
      expect(isCollapsedAutoWakeMessage(resSibAsk.reply)).toBe(false);

      // Case F: Explicit [FINAL_DELIVERY] while sibling running -> strips marker & EXPAND
      scenario = "sibling_running_explicit_tag";
      const resSibTag = await triggerHandoff("W-TAG", "W-TAG 显式标签兼容交付摘要");
      expect(resSibTag.reply.contentMd).toBe("W-TAG 显式标签兼容交付摘要。");
      expect(resSibTag.reply.contentMd).not.toContain("[FINAL_DELIVERY]");
      expect(resSibTag.reply.meta?.visibility).toBe("visible");
      expect(resSibTag.reply.meta?.autoWakeFinalDelivery).toBe(true);
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test("T100.3: User soft-steer (or defaultBusySendMode=steer) while Auto-Wake is running does NOT kill Auto-Wake; full visible feedback persists first, then user message runs immediately next", async () => {
    let releaseAutoWake = null as (() => void) | null;
    let autoWakeSawAbort = false;
    const executedPrompts: string[] = [];

    const env = await createTestDaemon({
      fixtureHandler: async (req: AgentTurnRequest) => {
        if (req.sessionScopeKey === "anna:global") {
          executedPrompts.push(req.prompt);
          if (req.prompt.includes("[ANNA SubAgent Auto-Wake]")) {
            await new Promise<void>((resolve) => {
              releaseAutoWake = resolve;
              req.signal?.addEventListener(
                "abort",
                () => {
                  autoWakeSawAbort = true;
                  resolve();
                },
                { once: true },
              );
            });
            return {
              text: autoWakeSawAbort
                ? ""
                : "W-SHIELD 验收通过并已合入 main，关键指标全部达标。",
              externalSid: "anna-shield-sid",
              costUsd: 0,
              exitCode: 0,
              aborted: autoWakeSawAbort,
            };
          }
          return {
            text: `已回复用户新消息：${req.prompt}`,
            externalSid: "anna-shield-sid",
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        }
        return { text: "done", externalSid: "w-sid", costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      env.daemon.commandBus.setAutoWakeTimings({
        globalDebounceMs: 20,
        siblingWaitMs: 0,
        siblingMaxWaitMs: 0,
      });
      await client.call("settings.update", { defaultBusySendMode: "steer" });

      const repoDir = await createTestGitRepo(env.tempRoot, "t100-soft-steer-shield");
      const project = await env.daemon.projectService.createProject({
        name: "T100 Steer Shield",
        rootPath: repoDir,
        orchestratorCli: "claude",
      });
      const w = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-SHIELD",
        taskTitle: "验证软插话不吞后台验收",
        autoStart: false,
      });
      env.daemon.repos.subAgents.update(w.id, { status: "running" });

      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: w.id,
        summaryMd: "完成核心重构并通过单测",
        changedFiles: ["src/core.ts"],
        verifyPassed: true,
      });

      // Wait until the Auto-Wake turn is actively executing inside ANNA
      await waitUntil(() => releaseAutoWake !== null, 8_000);

      // User sends a new message while defaultBusySendMode === "steer" (no explicit deliveryMode)
      const sendRes = (await client.call("chat.send", {
        channel: "anna",
        text: "顺便问一下下一轮计划怎么排？",
      })) as { message: unknown; turnId: string | null; queued: { id: string; mode: string } | null };
      expect(sendRes.queued?.mode).toBe("steer");

      // Also enqueue a normal queued user message behind it to verify priority ordering
      await client.call("chat.send", {
        channel: "anna",
        text: "普通排队消息",
        deliveryMode: "queue",
      });

      // Soft steer MUST NOT abort the running Auto-Wake turn!
      await Bun.sleep(100);
      expect(autoWakeSawAbort).toBe(false);

      // Let Auto-Wake finish naturally
      releaseAutoWake!();

      await waitUntil(() => executedPrompts.length >= 3, 10_000);
      expect(autoWakeSawAbort).toBe(false);
      expect(executedPrompts[0]).toContain("[ANNA SubAgent Auto-Wake]");
      expect(executedPrompts[1]).toContain("顺便问一下下一轮计划怎么排？");
      expect(executedPrompts[2]).toContain("普通排队消息");

      const msgs = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 40 }).messages;
      const autoWakeReply = msgs.find(
        (m) => m.senderKind === "anna" && m.contentMd.includes("W-SHIELD 验收通过并已合入 main"),
      );
      const userSteerReply = msgs.find(
        (m) => m.senderKind === "anna" && m.contentMd.includes("顺便问一下下一轮计划怎么排？"),
      );
      expect(autoWakeReply).toBeDefined();
      expect(autoWakeReply?.meta?.visibility).toBe("visible");
      expect(autoWakeReply?.meta?.autoWakeFinalDelivery).toBe(true);
      expect(autoWakeReply?.meta?.interrupted).toBeUndefined();
      expect(isCollapsedAutoWakeMessage(autoWakeReply!)).toBe(false);
      expect(userSteerReply).toBeDefined();
      expect(autoWakeReply!.seqId).toBeLessThan(userSteerReply!.seqId);
    } finally {
      releaseAutoWake?.();
      client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T100.4: Force-steer (repeated promote) on a hung zero-progress Auto-Wake re-queues Auto-Wake behind user steer so acceptance runs cleanly afterward with zero lost feedback", async () => {
    let autoWakeAttempts = 0;
    let releaseFirstAutoWake = null as (() => void) | null;
    const executedPrompts: string[] = [];

    const env = await createTestDaemon({
      fixtureHandler: async (req: AgentTurnRequest) => {
        if (req.sessionScopeKey === "anna:global") {
          executedPrompts.push(req.prompt);
          if (req.prompt.includes("[ANNA SubAgent Auto-Wake]")) {
            autoWakeAttempts += 1;
            if (autoWakeAttempts === 1) {
              // Simulate hung Auto-Wake before any text or mutating tool call
              await new Promise<void>((resolve) => {
                releaseFirstAutoWake = resolve;
                req.signal?.addEventListener("abort", () => resolve(), { once: true });
              });
              return {
                text: "",
                externalSid: "anna-requeue-sid",
                costUsd: 0,
                exitCode: 0,
                aborted: Boolean(req.signal?.aborted),
              };
            }
            return {
              text: "W-REQUEUE 延迟补验收完成，产物已核验通过。",
              externalSid: "anna-requeue-sid",
              costUsd: 0,
              exitCode: 0,
              aborted: false,
            };
          }
          return {
            text: `优先响应用户插话：${req.prompt}`,
            externalSid: "anna-requeue-sid",
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        }
        return { text: "done", externalSid: "w-sid", costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      env.daemon.commandBus.setAutoWakeTimings({
        globalDebounceMs: 20,
        siblingWaitMs: 0,
        siblingMaxWaitMs: 0,
      });
      const repoDir = await createTestGitRepo(env.tempRoot, "t100-force-requeue");
      const project = await env.daemon.projectService.createProject({
        name: "T100 Force Requeue",
        rootPath: repoDir,
        orchestratorCli: "claude",
      });
      const w = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-REQUEUE",
        taskTitle: "强插话零进展重排验收",
        autoStart: false,
      });
      env.daemon.repos.subAgents.update(w.id, { status: "running" });
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: w.id,
        summaryMd: "等待 ANNA 验收",
        changedFiles: ["src/requeue.ts"],
        verifyPassed: true,
      });

      await waitUntil(() => releaseFirstAutoWake !== null, 8_000);

      // User sends steer (soft-shielded) then explicitly promotes again (force=true) to break out
      const sent = (await client.call("chat.send", {
        channel: "anna",
        text: "紧急插话先回答我",
        deliveryMode: "steer",
      })) as { queued: { id: string } };
      await client.call("chat.queue.promote", { queueId: sent.queued.id });

      // Order: hung Auto-Wake #1 (aborted + re-queued) -> user steer -> replayed Auto-Wake #2!
      await waitUntil(() => executedPrompts.length >= 3 && !env.daemon.commandBus.isConversationBusy("anna:global"), 10_000);
      expect(autoWakeAttempts).toBe(2);
      expect(executedPrompts[0]).toContain("[ANNA SubAgent Auto-Wake]");
      expect(executedPrompts[1]).toContain("紧急插话先回答我");
      expect(executedPrompts[2]).toContain("[ANNA SubAgent Auto-Wake]");

      const msgs = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 40 }).messages;
      // Zero empty "(回复已被插话打断)" noise message left behind!
      expect(msgs.some((m) => m.contentMd.includes("回复已被插话打断"))).toBe(false);
      const replayedReply = msgs.find(
        (m) => m.senderKind === "anna" && m.contentMd.includes("W-REQUEUE 延迟补验收完成"),
      );
      expect(replayedReply).toBeDefined();
      expect(replayedReply?.meta?.visibility).toBe("visible");
      expect(replayedReply?.meta?.autoWakeFinalDelivery).toBe(true);
      expect(isCollapsedAutoWakeMessage(replayedReply!)).toBe(false);
    } finally {
      releaseFirstAutoWake?.();
      client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T100.5: Force-steer AFTER Auto-Wake executed mutating tools preserves visible action summary without re-running side effects", async () => {
    let autoWakeAttempts = 0;
    let releaseAfterTool = null as (() => void) | null;
    const executedPrompts: string[] = [];

    const env = await createTestDaemon({
      fixtureHandler: async (req: AgentTurnRequest) => {
        if (req.sessionScopeKey === "anna:global") {
          executedPrompts.push(req.prompt);
          if (req.prompt.includes("[ANNA SubAgent Auto-Wake]")) {
            autoWakeAttempts += 1;
            req.onEvent({
              type: "trace",
              item: {
                id: "tr-insp",
                ts: Date.now(),
                kind: "tool",
                status: "ok",
                toolName: "anna_inspect_worker",
                title: "anna_inspect_worker",
              },
            });
            req.onEvent({
              type: "trace",
              item: {
                id: "tr-merge",
                ts: Date.now(),
                kind: "tool",
                status: "ok",
                toolName: "anna_trigger_merge",
                title: "anna_trigger_merge",
              },
            });
            await new Promise<void>((resolve) => {
              releaseAfterTool = resolve;
              req.signal?.addEventListener("abort", () => resolve(), { once: true });
            });
            return {
              text: "",
              externalSid: "anna-partial-tool-sid",
              costUsd: 0,
              exitCode: 0,
              aborted: Boolean(req.signal?.aborted),
            };
          }
          return {
            text: `收到用户指令：${req.prompt}`,
            externalSid: "anna-partial-tool-sid",
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        }
        return { text: "done", externalSid: "w-sid", costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      env.daemon.commandBus.setAutoWakeTimings({
        globalDebounceMs: 20,
        siblingWaitMs: 0,
        siblingMaxWaitMs: 0,
      });
      const repoDir = await createTestGitRepo(env.tempRoot, "t100-force-after-tool");
      const project = await env.daemon.projectService.createProject({
        name: "T100 Force After Tool",
        rootPath: repoDir,
        orchestratorCli: "claude",
      });
      const w = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-MERGED-MID",
        taskTitle: "工具执行后被强插话保活摘要",
        autoStart: false,
      });
      env.daemon.repos.subAgents.update(w.id, { status: "running" });
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: w.id,
        summaryMd: "改动已完成",
        changedFiles: ["src/merged.ts"],
        verifyPassed: true,
      });

      await waitUntil(() => releaseAfterTool !== null, 8_000);

      // Force-steer after anna_trigger_merge already completed
      const sent = (await client.call("chat.send", {
        channel: "anna",
        text: "先切去看看别的任务",
        deliveryMode: "steer",
      })) as { queued: { id: string } };
      await client.call("chat.queue.promote", { queueId: sent.queued.id });

      await waitUntil(() => executedPrompts.length >= 2 && !env.daemon.commandBus.isConversationBusy("anna:global"), 10_000);
      await Bun.sleep(150);

      // Must NOT re-run the Auto-Wake (preventing duplicate merge side effects)
      expect(autoWakeAttempts).toBe(1);

      // Synthesized action summary MUST be persisted visibly (never collapsed or lost!)
      const msgs = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 40 }).messages;
      const partialSummary = msgs.find(
        (m) =>
          m.senderKind === "anna" &&
          m.contentMd.includes("anna_trigger_merge") &&
          m.contentMd.includes("插话打断"),
      );
      expect(partialSummary).toBeDefined();
      expect(partialSummary?.meta?.visibility).toBe("visible");
      expect(partialSummary?.meta?.autoWakeEscalated).toBe(true);
      expect(partialSummary?.meta?.interrupted).toBe("steer");
      expect(isCollapsedAutoWakeMessage(partialSummary!)).toBe(false);
    } finally {
      releaseAfterTool?.();
      client.close();
      await env.cleanup();
    }
  }, 30_000);
});
