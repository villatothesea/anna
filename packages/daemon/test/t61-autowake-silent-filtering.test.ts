import { describe, expect, test } from "bun:test";
import {
  extractExplicitUserNotification,
  isBackgroundAutoWakeMessage,
  isCollapsedAutoWakeMessage,
  shouldShowMessageInMainChat,
} from "@anna/shared";
import { buildAnnaGlobalSystemPrompt } from "../src/harness/prompt-builder.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

describe("T61: Background Auto-Wake / Handoff silent filtering & high-priority escalation", () => {
  test("shared helpers: filter background Auto-Wake by default, preserve decisions & legacy messages, reveal on showProcessInChat", () => {
    const bgWake = {
      senderKind: "system",
      decisionId: null,
      meta: { visibility: "background", backgroundAutoWake: true, silent: true, routedFrom: "subagent_autowake" },
    };
    const bgAnnaReply = {
      senderKind: "anna",
      decisionId: null,
      meta: { visibility: "background", backgroundAutoWake: true, silent: true, routedFrom: "subagent_autowake" },
    };
    const escalatedAnnaReply = {
      senderKind: "anna",
      decisionId: null,
      meta: { visibility: "visible", backgroundAutoWake: false, autoWakeEscalated: true },
    };
    const decisionMsg = {
      senderKind: "decision",
      decisionId: "DC-99",
      meta: { visibility: "background", backgroundAutoWake: true },
    };
    const legacyAutoWake = {
      senderKind: "system",
      decisionId: null,
      meta: { routedFrom: "subagent_autowake" },
    };
    const normalHuman = {
      senderKind: "human",
      decisionId: null,
      meta: null,
    };

    expect(isBackgroundAutoWakeMessage(bgWake)).toBe(true);
    expect(isBackgroundAutoWakeMessage(bgAnnaReply)).toBe(true);
    expect(isBackgroundAutoWakeMessage(escalatedAnnaReply)).toBe(false);
    expect(isBackgroundAutoWakeMessage(decisionMsg)).toBe(false);
    expect(isBackgroundAutoWakeMessage(legacyAutoWake)).toBe(false);
    expect(isBackgroundAutoWakeMessage(normalHuman)).toBe(false);

    // Default mode (showProcessInChat OFF)
    expect(shouldShowMessageInMainChat(bgWake)).toBe(false);
    expect(shouldShowMessageInMainChat(bgAnnaReply)).toBe(false);
    expect(shouldShowMessageInMainChat(escalatedAnnaReply)).toBe(true);
    expect(shouldShowMessageInMainChat(decisionMsg)).toBe(true);
    expect(shouldShowMessageInMainChat(legacyAutoWake)).toBe(true);
    expect(shouldShowMessageInMainChat(normalHuman)).toBe(true);

    // Process/debug mode (showProcessInChat ON) reveals background messages
    expect(shouldShowMessageInMainChat(bgWake, { showProcessInChat: true })).toBe(true);
    expect(shouldShowMessageInMainChat(bgAnnaReply, { showProcessInChat: true })).toBe(true);
  });

  test("extractExplicitUserNotification handles leading newlines, Markdown wrappers, post-tool segments & ignores false positives", () => {
    expect(extractExplicitUserNotification("[NOTIFY_USER] 调研结论如下")).toEqual({
      matched: true,
      text: "调研结论如下",
    });
    expect(extractExplicitUserNotification("\n\n  \uFEFF[notify_user]：调研结论如下")).toEqual({
      matched: true,
      text: "调研结论如下",
    });
    expect(extractExplicitUserNotification("**[NOTIFY_USER]**\n- 要点 1\n- 要点 2")).toEqual({
      matched: true,
      text: "- 要点 1\n- 要点 2",
    });
    expect(extractExplicitUserNotification("`[NOTIFY_USER]` 重要提醒")).toEqual({
      matched: true,
      text: "重要提醒",
    });
    expect(extractExplicitUserNotification("### [NOTIFY_USER] 架构结论\n详情")).toEqual({
      matched: true,
      text: "### 架构结论\n详情",
    });
    // Multi-step tool turn: pre-tool narration + post-tool `[NOTIFY_USER]` concatenated without newline
    expect(
      extractExplicitUserNotification(
        "收到回报，先调用 anna_inspect_worker 看一下。[NOTIFY_USER] 调研结果：\n1. 根因已定位",
        {
          segments: [
            "收到回报，先调用 anna_inspect_worker 看一下。",
            "[NOTIFY_USER] 调研结果：\n1. 根因已定位",
          ],
        },
      ),
    ).toEqual({
      matched: true,
      text: "调研结果：\n1. 根因已定位",
    });
    // Same-line fallback without segments
    expect(
      extractExplicitUserNotification(
        "先查看交接摘要。[NOTIFY_USER] 调研结果：\n- 结论 A",
      ),
    ).toEqual({
      matched: true,
      text: "调研结果：\n- 结论 A",
    });
    // Pre-tool commentary + blank line + `[NOTIFY_USER]`
    expect(
      extractExplicitUserNotification("已核验完成。\n\n[NOTIFY_USER]\n调研总结如下"),
    ).toEqual({
      matched: true,
      text: "调研总结如下",
    });
    // False positives must NOT trigger escalation
    expect(
      extractExplicitUserNotification("已后台静默验收并合入，无需触发 `[NOTIFY_USER]` 通知用户。"),
    ).toEqual({
      matched: false,
      text: "已后台静默验收并合入，无需触发 `[NOTIFY_USER]` 通知用户。",
    });
    expect(
      extractExplicitUserNotification("```md\n[NOTIFY_USER] 示例模板\n```\n已静默合入。"),
    ).toEqual({
      matched: false,
      text: "```md\n[NOTIFY_USER] 示例模板\n```\n已静默合入。",
    });
  });

  test("ANNA global system prompt documents Scheme A Auto-Wake expansion & escalation without legacy [NOTIFY_USER]", () => {
    const prompt = buildAnnaGlobalSystemPrompt({ globalMemory: [] });
    expect(prompt).toContain("Auto-Wake 收折规则");
    expect(prompt).toContain("anna_ask_decision");
    expect(prompt).not.toContain("[NOTIFY_USER]");
  });

  test("E2E: normal Worker handoff Auto-Wake persists SYSTEM as background and ANNA reply as 28px collapsed bar; anomaly & decision escalate to full visible bubble", async () => {
    let annaTurnMode:
      | "silent_normal"
      | "ask_decision"
      | "explicit_notify"
      | "explicit_notify_after_tool"
      | "silent_meta_mention"
      | "anomaly" = "silent_normal";
    let envRef: Awaited<ReturnType<typeof createTestDaemon>> | null = null;
    let projectIdRef = "";

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        if (req.sessionScopeKey === "anna:global") {
          req.onEvent?.({ type: "delta", text: "streaming chunk..." });

          if (annaTurnMode === "ask_decision" && envRef) {
            envRef.daemon.decisionGate.createCard({
              projectId: projectIdRef,
              title: "是否切换备选方案？",
              description: "核验中发现需要用户拍板的关键架构选择",
              category: "architecture",
              sourceKind: "mcp_ask",
              options: [
                { id: "opt_a", label: "保持现方案", sub: "低风险" },
                { id: "opt_b", label: "切换新方案", sub: "改动较大" },
              ],
            });
            return {
              text: "已为你发起架构决策卡，请拍板。",
              externalSid: "anna-sid-1",
              costUsd: 0,
              exitCode: 0,
              aborted: false,
            };
          }

          if (annaTurnMode === "explicit_notify") {
            return {
              text: "\n\n  [NOTIFY_USER] 核验发现潜在回归风险，建议确认后再合入。",
              externalSid: "anna-sid-1",
              costUsd: 0,
              exitCode: 0,
              aborted: false,
            };
          }

          if (annaTurnMode === "explicit_notify_after_tool") {
            req.onEvent?.({ type: "delta", text: "收到汇报，我先调用 anna_inspect_worker 核验产物。" });
            req.onEvent?.({
              type: "trace",
              item: {
                id: "tr-tool-1",
                ts: Date.now(),
                kind: "tool",
                status: "ok",
                toolName: "anna_inspect_worker",
                title: "anna_inspect_worker",
              },
            });
            req.onEvent?.({
              type: "delta",
              text: "[NOTIFY_USER] Worker 调研完成：\n1. 根因已定位\n2. 建议直接合入",
            });
            return {
              text: "收到汇报，我先调用 anna_inspect_worker 核验产物。[NOTIFY_USER] Worker 调研完成：\n1. 根因已定位\n2. 建议直接合入",
              externalSid: "anna-sid-1",
              costUsd: 0,
              exitCode: 0,
              aborted: false,
            };
          }

          if (annaTurnMode === "silent_meta_mention") {
            req.onEvent?.({
              type: "trace",
              item: {
                id: "tr-rework-meta",
                ts: Date.now(),
                kind: "tool",
                status: "ok",
                toolName: "anna_send_to_worker",
                title: "anna_send_to_worker",
              },
            });
            return {
              text: "已后台静默核验并打回返工，无异常，无需触发 `[NOTIFY_USER]`。",
              externalSid: "anna-sid-1",
              costUsd: 0,
              exitCode: 0,
              aborted: false,
            };
          }

          if (annaTurnMode === "anomaly") {
            return {
              text: "BE-FAIL 执行异常失败，已定位到构建错误，是否需要我切换模型重派？",
              externalSid: "anna-sid-1",
              costUsd: 0,
              exitCode: 0,
              aborted: false,
            };
          }

          req.onEvent?.({
            type: "trace",
            item: {
              id: "tr-next-step",
              ts: Date.now(),
              kind: "tool",
              status: "ok",
              toolName: "anna_spawn_worker",
              title: "anna_spawn_worker",
            },
          });
          return {
            text: "已后台核验完成并派发下一步。",
            externalSid: "anna-sid-1",
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        }

        return {
          text: "Worker completed work cleanly",
          externalSid: "worker-ok-sid",
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      },
    });
    envRef = env;

    const repoDir = await createTestGitRepo(env.tempRoot, "t61-autowake-filter", {
      "README.md": "# T61 Silent Auto-Wake\n",
    });
    const client = await TestWsClient.connect(env.wsUrl, env.token);

    try {
      env.daemon.commandBus.setAutoWakeTimings({
        globalDebounceMs: 30,
        siblingWaitMs: 0,
        siblingMaxWaitMs: 0,
      });

      const created = await client.call("project.create", {
        name: "T61-Silent-AutoWake",
        rootPath: repoDir,
      });
      projectIdRef = created.project.id;

      // -----------------------------------------------------------------------
      // Case 1: Normal Worker completion -> Auto-Wake & ANNA reply both SILENT
      // -----------------------------------------------------------------------
      annaTurnMode = "silent_normal";
      const eventsBeforeNormal = client.events.length;

      const wNormal = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: projectIdRef,
        code: "BE-NORMAL",
        taskTitle: "常规小修",
        specMd: "完成常规修改",
        isolationMode: "worktree",
        autoStart: false,
      });
      env.daemon.repos.subAgents.update(wNormal.id, { status: "running" });
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: wNormal.id,
        summaryMd: "常规小修完成并已通过单测",
        changedFiles: ["src/ok.ts"],
        verifyPassed: true,
      });

      await waitUntil(() => {
        const msgs = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 50 }).messages;
        return msgs.some((m) => m.senderKind === "anna" && m.contentMd.includes("已后台核验完成并派发下一步"));
      }, 10_000);

      const msgsAfterNormal = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 50 }).messages;
      const normalWakeSys = msgsAfterNormal.find(
        (m) => m.senderKind === "system" && m.meta?.routedFrom === "subagent_autowake",
      );
      const normalAnnaReply = msgsAfterNormal.find(
        (m) => m.senderKind === "anna" && m.contentMd.includes("已后台核验完成并派发下一步"),
      );

      expect(normalWakeSys).toBeDefined();
      expect(normalWakeSys?.meta?.visibility).toBe("background");
      expect(normalWakeSys?.meta?.backgroundAutoWake).toBe(true);
      expect(normalWakeSys?.meta?.silent).toBe(true);
      expect(shouldShowMessageInMainChat(normalWakeSys!)).toBe(false);

      expect(normalAnnaReply).toBeDefined();
      expect(normalAnnaReply?.meta?.visibility).toBe("collapsed");
      expect(typeof normalAnnaReply?.meta?.autoWakeSummary).toBe("string");
      expect((normalAnnaReply?.meta?.autoWakeSummary as string).length).toBeGreaterThan(0);
      expect(isCollapsedAutoWakeMessage(normalAnnaReply!)).toBe(true);
      expect(isBackgroundAutoWakeMessage(normalAnnaReply!)).toBe(false);
      expect(shouldShowMessageInMainChat(normalAnnaReply!)).toBe(true);
      // Streaming delta was suppressed when showProcessInChat is false
      const annaDeltasDuringNormal = client.events
        .slice(eventsBeforeNormal)
        .filter((ev) => ev.type === "chat.delta" && (ev.payload as { channel?: string }).channel === "anna");
      expect(annaDeltasDuringNormal.length).toBe(0);

      // -----------------------------------------------------------------------
      // Case 2: Worker failure -> Auto-Wake raw notice stays background,
      //         ANNA's anomaly escalation reply surfaces to user
      // -----------------------------------------------------------------------
      annaTurnMode = "anomaly";

      const wFail = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: projectIdRef,
        code: "BE-FAIL",
        taskTitle: "异常失败测试",
        specMd: "模拟构建失败",
        isolationMode: "worktree",
        autoStart: false,
      });
      env.daemon.repos.subAgents.update(wFail.id, { status: "failed" });
      env.daemon.commandBus.notifyAnnaOfWorkerEvent({
        subAgentId: wFail.id,
        kind: "failed",
        errorMessage: "fatal: build failed with syntax error",
      });

      await waitUntil(() => {
        const msgs = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 50 }).messages;
        return msgs.some((m) => m.senderKind === "anna" && m.contentMd.includes("BE-FAIL 执行异常失败"));
      }, 10_000);

      const msgsAfterFail = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 50 }).messages;
      const failAnnaReply = msgsAfterFail.find(
        (m) => m.senderKind === "anna" && m.contentMd.includes("BE-FAIL 执行异常失败"),
      );
      expect(failAnnaReply).toBeDefined();
      expect(failAnnaReply?.meta?.visibility).toBe("visible");
      expect(failAnnaReply?.meta?.backgroundAutoWake).toBe(false);
      expect(failAnnaReply?.meta?.autoWakeEscalated).toBe(true);
      expect(shouldShowMessageInMainChat(failAnnaReply!)).toBe(true);

      // -----------------------------------------------------------------------
      // Case 3: Normal Auto-Wake where ANNA calls anna_ask_decision ->
      //         both decision card & ANNA reply remain visible
      // -----------------------------------------------------------------------
      annaTurnMode = "ask_decision";

      const wDecide = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: projectIdRef,
        code: "BE-DECIDE",
        taskTitle: "需决策任务",
        specMd: "完成改动等待架构拍板",
        isolationMode: "worktree",
        autoStart: false,
      });
      env.daemon.repos.subAgents.update(wDecide.id, { status: "running" });
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: wDecide.id,
        summaryMd: "完成原型，等待架构拍板",
        changedFiles: ["src/arch.ts"],
        verifyPassed: true,
      });

      await waitUntil(() => {
        const msgs = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 50 }).messages;
        return msgs.some((m) => m.senderKind === "anna" && m.contentMd.includes("已为你发起架构决策卡"));
      }, 10_000);

      const msgsAfterDecision = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 50 }).messages;
      const decisionAnnaReply = msgsAfterDecision.find(
        (m) => m.senderKind === "anna" && m.contentMd.includes("已为你发起架构决策卡"),
      );
      const decisionCardMsg = msgsAfterDecision.find((m) => m.senderKind === "decision");
      expect(decisionCardMsg).toBeDefined();
      expect(shouldShowMessageInMainChat(decisionCardMsg!)).toBe(true);
      expect(decisionAnnaReply).toBeDefined();
      expect(decisionAnnaReply?.meta?.visibility).toBe("visible");
      expect(decisionAnnaReply?.meta?.autoWakeHasDecision).toBe(true);
      expect(shouldShowMessageInMainChat(decisionAnnaReply!)).toBe(true);

      // -----------------------------------------------------------------------
      // Case 4: Routine Auto-Wake without anomaly/decision stays `collapsed` (no `[NOTIFY_USER]` magic tag)
      // -----------------------------------------------------------------------
      annaTurnMode = "silent_meta_mention";

      const wMetaMention = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: projectIdRef,
        code: "BE-META",
        taskTitle: "常规折叠条测试",
        specMd: "常规改动",
        isolationMode: "worktree",
        autoStart: false,
      });
      env.daemon.repos.subAgents.update(wMetaMention.id, { status: "running" });
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: wMetaMention.id,
        summaryMd: "常规完成",
        changedFiles: ["src/meta.ts"],
        verifyPassed: true,
      });

      await waitUntil(() => {
        const msgs = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 50 }).messages;
        return msgs.some((m) => m.senderKind === "anna" && m.contentMd.includes("无需触发"));
      }, 10_000);

      const msgsAfterMeta = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 50 }).messages;
      const metaMentionReply = msgsAfterMeta.find(
        (m) => m.senderKind === "anna" && m.contentMd.includes("无需触发"),
      );
      expect(metaMentionReply).toBeDefined();
      expect(metaMentionReply?.meta?.visibility).toBe("collapsed");
      expect(isCollapsedAutoWakeMessage(metaMentionReply!)).toBe(true);
      expect(shouldShowMessageInMainChat(metaMentionReply!)).toBe(true);
    } finally {
      client.close();
      await env.cleanup();
    }
  }, 30_000);
});
