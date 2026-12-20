import { describe, expect, test } from "bun:test";
import {
  extractFinalDeliveryMarker,
  isBackgroundAutoWakeMessage,
  isCollapsedAutoWakeMessage,
  resolveAutoWakeMessageDisplay,
  shouldShowMessageInMainChat,
} from "@anna/shared";
import type { AgentTurnRequest } from "../src/harness/driver.interface.ts";
import { buildAnnaGlobalSystemPrompt } from "../src/harness/prompt-builder.ts";
import {
  DEFAULT_STALL_NUDGE_AFTER_MS,
  DEFAULT_STALL_NUDGE_MAX_COUNT,
  evaluateStallNudge,
  resolveInactivityPolicy,
} from "../src/orchestrator/stall-detector.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

describe("T80: Running Worker Stall Auto-Nudge, Escalation Auto-Wake & Final Delivery Auto-Expand", () => {
  test("T80.1: evaluateStallNudge enforces thresholds, max nudge ceiling, once-per-episode escalation & dead-process guards", () => {
    const policy = resolveInactivityPolicy(180_000, {
      stallNudgeAfterMs: 240_000,
      stallNudgeMaxCount: 2,
    });
    expect(DEFAULT_STALL_NUDGE_AFTER_MS).toBe(240_000);
    expect(DEFAULT_STALL_NUDGE_MAX_COUNT).toBe(2);

    const base = {
      hasLiveTurn: true,
      processAlive: true as boolean | null,
      activeProcesses: 2 as number | null,
      handoffSubmitted: false,
      toolInFlight: true,
      policy,
    };

    // Below threshold → no action
    expect(
      evaluateStallNudge({
        ...base,
        silentMs: 120_000,
        now: 120_000,
        state: { nudgeCount: 0, lastNudgeAt: 0, escalated: false },
      }),
    ).toBeNull();

    // First silence threshold → nudge #1/2
    const n1 = evaluateStallNudge({
      ...base,
      silentMs: 240_000,
      now: 240_000,
      state: { nudgeCount: 0, lastNudgeAt: 0, escalated: false },
    });
    expect(n1).toEqual({
      kind: "nudge",
      silentMs: 240_000,
      nudgeCount: 1,
      maxNudges: 2,
      activeProcesses: 2,
      toolInFlight: true,
    });

    // Too soon after nudge #1 → wait
    expect(
      evaluateStallNudge({
        ...base,
        silentMs: 360_000,
        now: 360_000,
        state: { nudgeCount: 1, lastNudgeAt: 240_000, escalated: false },
      }),
    ).toBeNull();

    // Another 4m silent → nudge #2/2
    const n2 = evaluateStallNudge({
      ...base,
      silentMs: 480_000,
      now: 480_000,
      state: { nudgeCount: 1, lastNudgeAt: 240_000, escalated: false },
    });
    expect(n2?.kind).toBe("nudge");
    expect(n2?.nudgeCount).toBe(2);

    // Exhausted 2/2 nudges + another 4m silent → escalate to ANNA
    const esc = evaluateStallNudge({
      ...base,
      silentMs: 720_000,
      now: 720_000,
      state: { nudgeCount: 2, lastNudgeAt: 480_000, escalated: false },
    });
    expect(esc).toEqual({
      kind: "escalate",
      silentMs: 720_000,
      nudgeCount: 2,
      maxNudges: 2,
      activeProcesses: 2,
      toolInFlight: true,
    });

    // Already escalated → never spam ANNA
    expect(
      evaluateStallNudge({
        ...base,
        silentMs: 960_000,
        now: 960_000,
        state: { nudgeCount: 2, lastNudgeAt: 480_000, escalated: true },
      }),
    ).toBeNull();

    // Dead / orphan / ActiveProcesses=0 / handoffSubmitted → leave to inactivity quadrants
    expect(
      evaluateStallNudge({
        ...base,
        activeProcesses: 0,
        silentMs: 300_000,
        now: 300_000,
        state: { nudgeCount: 0, lastNudgeAt: 0, escalated: false },
      }),
    ).toBeNull();
    expect(
      evaluateStallNudge({
        ...base,
        hasLiveTurn: false,
        silentMs: 300_000,
        now: 300_000,
        state: { nudgeCount: 0, lastNudgeAt: 0, escalated: false },
      }),
    ).toBeNull();
    expect(
      evaluateStallNudge({
        ...base,
        handoffSubmitted: true,
        silentMs: 300_000,
        now: 300_000,
        state: { nudgeCount: 0, lastNudgeAt: 0, escalated: false },
      }),
    ).toBeNull();
  });

  test("T80.2: shared extractFinalDeliveryMarker & resolveAutoWakeMessageDisplay handle markers, false positives, and visibility", () => {
    expect(extractFinalDeliveryMarker("[FINAL_DELIVERY] 整套任务已全部合入并验证通过")).toEqual({
      matched: true,
      text: "整套任务已全部合入并验证通过",
    });
    expect(extractFinalDeliveryMarker("**[FINAL_DELIVERY]**\n- 改动 1\n- 改动 2")).toEqual({
      matched: true,
      text: "- 改动 1\n- 改动 2",
    });
    expect(
      extractFinalDeliveryMarker("先验收一下产物。[FINAL_DELIVERY] 全部闭环完工：\n- 单测全绿", {
        segments: ["先验收一下产物。", "[FINAL_DELIVERY] 全部闭环完工：\n- 单测全绿"],
      }),
    ).toEqual({
      matched: true,
      text: "全部闭环完工：\n- 单测全绿",
    });
    // False positives (negated meta-mention & fenced code block) must NOT trigger expansion
    expect(
      extractFinalDeliveryMarker("中间交接无需加 `[FINAL_DELIVERY]`，保持单行折叠。"),
    ).toEqual({
      matched: false,
      text: "中间交接无需加 `[FINAL_DELIVERY]`，保持单行折叠。",
    });
    expect(
      extractFinalDeliveryMarker("```md\n[FINAL_DELIVERY] 示例\n```\n常规合入完成。"),
    ).toEqual({
      matched: false,
      text: "```md\n[FINAL_DELIVERY] 示例\n```\n常规合入完成。",
    });

    // Shared display resolution: final delivery expands cleanly while collapsed stays collapsed
    const expanded = resolveAutoWakeMessageDisplay({
      kind: "anna",
      rawText: "整套闭环已完工",
      meta: {
        routedFrom: "subagent_autowake",
        visibility: "visible",
        autoWakeEscalated: true,
        autoWakeFinalDelivery: true,
      },
    });
    expect(expanded.visibility).toBe("visible");
    expect(expanded.autoWakeFinalDelivery).toBe(true);
    expect(expanded.autoWakeEscalated).toBe(true);
    expect(
      isCollapsedAutoWakeMessage({
        kind: "anna",
        visibility: expanded.visibility,
        autoWakeEscalated: expanded.autoWakeEscalated,
        autoWakeFinalDelivery: expanded.autoWakeFinalDelivery,
      }),
    ).toBe(false);

    // Defensive frontend fallback: even if meta still says collapsed, raw [FINAL_DELIVERY] expands & strips tag
    const fallbackExpanded = resolveAutoWakeMessageDisplay({
      kind: "anna",
      rawText: "[FINAL_DELIVERY] 最终交付摘要\n- 全部回归通过",
      meta: { routedFrom: "subagent_autowake", visibility: "collapsed" },
    });
    expect(fallbackExpanded.text).toBe("最终交付摘要\n- 全部回归通过");
    expect(fallbackExpanded.visibility).toBe("visible");
    expect(fallbackExpanded.autoWakeFinalDelivery).toBe(true);
    expect(isCollapsedAutoWakeMessage({ kind: "anna", ...fallbackExpanded })).toBe(false);
    expect(isBackgroundAutoWakeMessage({ kind: "anna", ...fallbackExpanded })).toBe(false);
    expect(shouldShowMessageInMainChat({ kind: "anna", ...fallbackExpanded })).toBe(true);

    // System prompt documents [FINAL_DELIVERY] & stall concisely without legacy [NOTIFY_USER]
    const prompt = buildAnnaGlobalSystemPrompt({ globalMemory: [] });
    expect(prompt).toContain("[FINAL_DELIVERY]");
    expect(prompt).toContain("stall");
    expect(prompt).not.toContain("[NOTIFY_USER]");
  });

  test("T80.3: E2E Stall Auto-Nudge sends lightweight steer without disturbing ANNA, and substantive output resets nudge count", async () => {
    const workerPrompts: string[] = [];
    let annaTurnCount = 0;
    const secondTurnResolvers: Array<() => void> = [];

    const env = await createTestDaemon({
      fixtureHandler: async (req: AgentTurnRequest) => {
        if (req.sessionScopeKey === "anna:global") {
          annaTurnCount += 1;
          return { text: "ok", externalSid: "anna-sid", costUsd: 0, exitCode: 0, aborted: false };
        }
        workerPrompts.push(req.prompt);
        const turnNo = workerPrompts.length;
        if (turnNo === 1) {
          // Hang silently until steered by stall_nudge
          await new Promise<void>((resolve) => {
            if (req.signal?.aborted) return resolve();
            req.signal?.addEventListener("abort", () => resolve(), { once: true });
          });
          return { text: "", externalSid: "w-sid", costUsd: 0, exitCode: 0, aborted: true };
        }
        // Turn 2 (received stall_nudge steer): emit substantive delta output → resets nudgeCount to 0!
        req.onEvent({ type: "delta", text: "收到探活，当前正在跑测试，马上回报进度。" });
        await new Promise<void>((resolve) => {
          secondTurnResolvers.push(resolve);
          req.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return {
          text: "收到探活，当前正在跑测试，马上回报进度。",
          externalSid: "w-sid",
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      },
    });

    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "t80-nudge-reset");
      const project = await env.daemon.projectService.createProject({
        name: "T80 Nudge Reset",
        rootPath: repoDir,
        orchestratorCli: "claude",
      });
      env.daemon.stallDetector.setPolicyOverrides({
        stallNudgeAfterMs: 500,
        stallNudgeMaxCount: 2,
      });

      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-NUDGE-OK",
        taskTitle: "测试探活与活跃重置",
        autoStart: true,
      });
      await waitUntil(
        () => workerPrompts.length === 1 && env.daemon.repos.subAgents.getById(sa.id)?.status === "running",
        8_000,
      );

      // Simulate 1s of silence (>= 500ms threshold) → triggers Tier-1 Stall Auto-Nudge #1
      const t0 = Date.now() - 1_000;
      env.daemon.repos.subAgents.update(sa.id, { lastHeartbeatAt: t0 });
      const timedOut = await env.daemon.stallDetector.checkInactivityNow(180_000, { now: t0 + 1_000 });
      expect(timedOut).toEqual([]);

      // Wait for steer to deliver the lightweight stall_nudge prompt to Worker
      await waitUntil(() => workerPrompts.length === 2, 8_000);
      expect(workerPrompts[1]).toContain("ANNA Stall Auto-Nudge #1/2");
      expect(workerPrompts[1]).toContain("挂起的后台命令");

      // Stall nudge event & log were recorded, and main ANNA session was NOT disturbed
      expect(
        env.daemon.ptyHub.getStructuredLogs(sa.id).some((l) => l.msg.includes("[stall_nudge]")),
      ).toBe(true);
      await waitUntil(() => client.events.some((e) => e.type === "subagent.stallNudge"), 4_000);
      expect(annaTurnCount).toBe(0);

      // Substantive delta on Turn 2 cleared nudgeCount back to 0 (null state)
      expect(env.daemon.stallDetector.getStallNudgeState(sa.id)).toBeNull();
      expect(env.daemon.repos.subAgents.getById(sa.id)?.status).toBe("running");

      // Checklist update also refreshes heartbeat & resets nudge state
      const nowBeforeChecklist = Date.now() - 5_000;
      env.daemon.repos.subAgents.update(sa.id, { lastHeartbeatAt: nowBeforeChecklist });
      env.daemon.stallDetector.touchHeartbeat(sa.id);
      expect(env.daemon.repos.subAgents.getById(sa.id)!.lastHeartbeatAt).toBeGreaterThan(nowBeforeChecklist);
      expect(env.daemon.stallDetector.getStallNudgeState(sa.id)).toBeNull();

      for (const fn of secondTurnResolvers) fn();
      await waitUntil(() => !env.daemon.commandBus.hasLiveSubAgentTurn(sa.id), 5_000);
    } finally {
      for (const fn of secondTurnResolvers) fn();
      client.close();
      await env.cleanup();
    }
  }, 30_000);

  test("T80.4: E2E Stall Auto-Nudge exhausted (2/2) escalates via high-priority Auto-Wake with stall/blocked anomaly & expanded bubble", async () => {
    const workerPrompts: string[] = [];
    let annaReceivedPrompt = "";
    const turnAborters: Array<() => void> = [];

    const env = await createTestDaemon({
      fixtureHandler: async (req: AgentTurnRequest) => {
        if (req.sessionScopeKey === "anna:global") {
          annaReceivedPrompt = req.prompt;
          return {
            text: "检测到 W-STUCK 连续 2 次探活无响应，已介入排查活跃子进程。",
            externalSid: "anna-esc-sid",
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        }
        workerPrompts.push(req.prompt);
        // Emit non-substantive ACP bookkeeping log only — MUST NOT reset nudgeCount!
        req.onEvent({
          type: "log",
          log: { ts: "12:00:00", tag: "acp", msg: "reuse warm session sid-hung" },
        });
        await new Promise<void>((resolve) => {
          turnAborters.push(resolve);
          if (req.signal?.aborted) return resolve();
          req.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return { text: "", externalSid: "w-hung-sid", costUsd: 0, exitCode: 0, aborted: true };
      },
    });

    try {
      env.daemon.commandBus.setAutoWakeTimings({
        globalDebounceMs: 20,
        siblingWaitMs: 0,
        siblingMaxWaitMs: 0,
      });
      const repoDir = await createTestGitRepo(env.tempRoot, "t80-escalate");
      const project = await env.daemon.projectService.createProject({
        name: "T80 Escalation",
        rootPath: repoDir,
        orchestratorCli: "claude",
      });
      env.daemon.stallDetector.setPolicyOverrides({
        stallNudgeAfterMs: 500,
        stallNudgeMaxCount: 2,
      });

      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-STUCK",
        taskTitle: "卡死升级唤醒测试",
        autoStart: true,
      });
      await waitUntil(
        () => workerPrompts.length === 1 && env.daemon.repos.subAgents.getById(sa.id)?.status === "running",
        8_000,
      );

      const baseNow = Date.now();
      env.daemon.repos.subAgents.update(sa.id, { lastHeartbeatAt: baseNow });

      // Nudge #1 at baseNow + 600ms
      await env.daemon.stallDetector.checkInactivityNow(180_000, { now: baseNow + 600 });
      await waitUntil(
        () => workerPrompts.length === 2 && env.daemon.repos.subAgents.getById(sa.id)?.status === "running",
        8_000,
      );
      expect(workerPrompts[1]).toContain("#1/2");
      expect(env.daemon.stallDetector.getStallNudgeState(sa.id)?.nudgeCount).toBe(1);
      expect(annaReceivedPrompt).toBe("");

      // Nudge #2 at baseNow + 1200ms (still zero substantive output!)
      await env.daemon.stallDetector.checkInactivityNow(180_000, { now: baseNow + 1_200 });
      await waitUntil(
        () => workerPrompts.length === 3 && env.daemon.repos.subAgents.getById(sa.id)?.status === "running",
        8_000,
      );
      expect(workerPrompts[2]).toContain("#2/2");
      expect(env.daemon.stallDetector.getStallNudgeState(sa.id)?.nudgeCount).toBe(2);
      expect(annaReceivedPrompt).toBe("");

      // Still silent after 2/2 nudges at baseNow + 1800ms → Escalation Auto-Wake to ANNA!
      await env.daemon.stallDetector.checkInactivityNow(180_000, { now: baseNow + 1_800 });
      expect(env.daemon.stallDetector.getStallNudgeState(sa.id)?.escalated).toBe(true);

      await waitUntil(() => {
        const msgs = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 30 }).messages;
        return msgs.some((m) => m.senderKind === "anna" && m.contentMd.includes("W-STUCK"));
      }, 10_000);

      // Verify Auto-Wake prompt includes stall/blocked marker, duration, nudge count, and ActiveProcesses
      expect(annaReceivedPrompt).toContain("alert=`stall`");
      expect(annaReceivedPrompt).toContain("event=`blocked`");
      expect(annaReceivedPrompt).toContain("nudges=`2/2`");
      expect(annaReceivedPrompt).toContain("activeProcesses=");

      // Verify ANNA's escalated reply is persisted as full visible bubble (NOT collapsed)
      const msgs = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 30 }).messages;
      const annaReply = msgs.find((m) => m.senderKind === "anna" && m.contentMd.includes("W-STUCK"));
      expect(annaReply).toBeDefined();
      expect(annaReply?.meta?.visibility).toBe("visible");
      expect(annaReply?.meta?.autoWakeEscalated).toBe(true);
      expect(annaReply?.meta?.autoWakeHasAnomaly).toBe(true);
      expect(isCollapsedAutoWakeMessage(annaReply!)).toBe(false);
      expect(shouldShowMessageInMainChat(annaReply!)).toBe(true);
    } finally {
      for (const fn of turnAborters) fn();
      await env.cleanup();
    }
  }, 30_000);

  test("T80.5: E2E Final Delivery Auto-Expand expands full bubble on [FINAL_DELIVERY] while keeping intermediate Auto-Wake collapsed", async () => {
    let mode: "intermediate" | "final_delivery" = "intermediate";

    const env = await createTestDaemon({
      fixtureHandler: async (req: AgentTurnRequest) => {
        if (req.sessionScopeKey === "anna:global") {
          if (mode === "intermediate") {
            req.onEvent({
              type: "trace",
              item: {
                id: "tr-dispatch-next",
                ts: Date.now(),
                kind: "tool",
                status: "ok",
                toolName: "anna_send_to_worker",
                title: "anna_send_to_worker",
              },
            });
            return {
              text: "已验收 BE-STEP1 并合入，继续推进打包环节。",
              externalSid: "anna-fd-sid",
              costUsd: 0,
              exitCode: 0,
              aborted: false,
            };
          }
          req.onEvent({ type: "delta", text: "先核验最终产物。" });
          req.onEvent({
            type: "trace",
            item: {
              id: "tr-inspect-final",
              ts: Date.now(),
              kind: "tool",
              status: "ok",
              toolName: "anna_inspect_worker",
              title: "anna_inspect_worker",
            },
          });
          req.onEvent({
            type: "delta",
            text: "[FINAL_DELIVERY] 整套改码 → 合入 → 打包流水线已全部完工！\n- 全量无头测试全绿",
          });
          return {
            text: "先核验最终产物。[FINAL_DELIVERY] 整套改码 → 合入 → 打包流水线已全部完工！\n- 全量无头测试全绿",
            externalSid: "anna-fd-sid",
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        }
        return { text: "done", externalSid: "w-sid", costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    try {
      env.daemon.commandBus.setAutoWakeTimings({
        globalDebounceMs: 20,
        siblingWaitMs: 0,
        siblingMaxWaitMs: 0,
      });
      const repoDir = await createTestGitRepo(env.tempRoot, "t80-final-delivery");
      const project = await env.daemon.projectService.createProject({
        name: "T80 Final Delivery",
        rootPath: repoDir,
        orchestratorCli: "claude",
      });

      // 1) Intermediate step handoff → stays collapsed 28px bar
      mode = "intermediate";
      const w1 = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "BE-STEP1",
        taskTitle: "阶段 1 改码",
        autoStart: false,
      });
      env.daemon.repos.subAgents.update(w1.id, { status: "running" });
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: w1.id,
        summaryMd: "阶段 1 完成",
        changedFiles: ["src/step1.ts"],
        verifyPassed: true,
      });

      await waitUntil(() => {
        const msgs = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 30 }).messages;
        return msgs.some((m) => m.senderKind === "anna" && m.contentMd.includes("BE-STEP1"));
      }, 10_000);

      const midReply = env.daemon.repos.messages
        .listHistory({ channel: "anna", limit: 30 })
        .messages.find((m) => m.senderKind === "anna" && m.contentMd.includes("BE-STEP1"));
      expect(midReply).toBeDefined();
      expect(midReply?.meta?.visibility).toBe("collapsed");
      expect(midReply?.meta?.autoWakeFinalDelivery).toBeUndefined();
      expect(isCollapsedAutoWakeMessage(midReply!)).toBe(true);

      // 2) Final closed-loop delivery with [FINAL_DELIVERY] → strips marker & expands full bubble
      mode = "final_delivery";
      const w2 = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "BE-FINAL",
        taskTitle: "最终打包收口",
        autoStart: false,
      });
      env.daemon.repos.subAgents.update(w2.id, { status: "running" });
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: w2.id,
        summaryMd: "最终打包与回归全部完成",
        changedFiles: ["dist/build.json"],
        verifyPassed: true,
      });

      await waitUntil(() => {
        const msgs = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 30 }).messages;
        return msgs.some((m) => m.senderKind === "anna" && m.contentMd.includes("整套改码"));
      }, 10_000);

      const finalReply = env.daemon.repos.messages
        .listHistory({ channel: "anna", limit: 30 })
        .messages.find((m) => m.senderKind === "anna" && m.contentMd.includes("整套改码"));
      expect(finalReply).toBeDefined();
      expect(finalReply?.contentMd).toBe("整套改码 → 合入 → 打包流水线已全部完工！\n- 全量无头测试全绿");
      expect(finalReply?.contentMd).not.toContain("[FINAL_DELIVERY]");
      expect(finalReply?.meta?.visibility).toBe("visible");
      expect(finalReply?.meta?.autoWakeEscalated).toBe(true);
      expect(finalReply?.meta?.autoWakeFinalDelivery).toBe(true);
      expect(isCollapsedAutoWakeMessage(finalReply!)).toBe(false);
      expect(shouldShowMessageInMainChat(finalReply!)).toBe(true);
    } finally {
      await env.cleanup();
    }
  }, 30_000);
});
