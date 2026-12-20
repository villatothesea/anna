import { writeFileSync } from "fs";
import { join } from "path";
import { describe, expect, test } from "bun:test";
import {
  classifyThrownWorkerError,
  classifyWorkerErrorText,
  evaluateEmptyTurnAbort,
  evaluateWorkerTurnError,
  extractTrailingUnrecoveredError,
} from "../src/orchestrator/worker-execution-monitor.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

describe("Worker Execution Status Monitor & ANNA Auto-Wake Failure Escalation", () => {
  // ==========================================================================
  // 1. Unit tests for Paseo-inspired classifier & empty-turn detector
  // ==========================================================================
  test("classifies quota/rate-limit, network, auth, model_unavailable, and extracts reset window", () => {
    const quota = classifyWorkerErrorText(
      "HTTP 429 Too Many Requests: Rate limit exceeded, try again in 5m.",
    );
    expect(quota?.category).toBe("quota_exceeded");
    expect(quota?.retryAfterHint).toBe("5m");
    expect(quota?.recoveryHint).toContain("5m");

    // 403 billing/quota should classify as quota_exceeded rather than auth_error
    const billing403 = classifyWorkerErrorText(
      "Error 403: insufficient_quota — credit balance is too low.",
    );
    expect(billing403?.category).toBe("quota_exceeded");

    const auth = classifyWorkerErrorText("401 Unauthorized: invalid_api_key provided");
    expect(auth?.category).toBe("auth_error");

    const model = classifyWorkerErrorText("API error: model_not_found — unsupported model claude-99");
    expect(model?.category).toBe("model_unavailable");

    const net = classifyThrownWorkerError(Object.assign(new Error("fetch failed"), { code: "ETIMEDOUT" }));
    expect(net.category).toBe("network_error");
    expect(net.retryableByNetworkRecovery).toBe(true);

    const generic = classifyThrownWorkerError(new Error("unexpected segfault in worker"));
    expect(generic.category).toBe("process_error");

    const invalidArg = classifyWorkerErrorText("INVALID_ARGUMENT (code 400): tool_use without matching tool_result");
    expect(invalidArg?.category).toBe("invalid_argument");
    expect(invalidArg?.code).toBe("400");
    expect(invalidArg?.recoverable).toBe(true);
    expect(invalidArg?.recoveryHint).toContain("freshSession: true");

    const settle = classifyWorkerErrorText("session/cancel settle timeout (2500ms)");
    expect(settle?.category).toBe("settle_timeout");
    expect(settle?.code).toBe("SETTLE_TIMEOUT");
    expect(settle?.retryableByNetworkRecovery).toBe(false);

    const http500 = classifyWorkerErrorText("HTTP 503 Service Unavailable from upstream gateway");
    expect(http500?.category).toBe("network_error");
    expect(http500?.code).toBe("503");
  });

  test("catches trailing INVALID_ARGUMENT (code 400) after narration & tool calls without false positives on summaries", () => {
    const interruptedReply = [
      "已完成第一阶段代码检查，准备执行回归校验。",
      "",
      "INVALID_ARGUMENT (code 400)",
    ].join("\n");

    expect(extractTrailingUnrecoveredError(interruptedReply)).toBe("INVALID_ARGUMENT (code 400)");
    const diag = evaluateWorkerTurnError({
      result: { text: interruptedReply, exitCode: 0, aborted: false },
      hasEffectiveWork: true,
    });
    expect(diag?.category).toBe("invalid_argument");
    expect(diag?.code).toBe("400");

    // Normal Chinese summary explaining a bugfix mentioning INVALID_ARGUMENT (code 400) must NOT false-trigger
    const cleanSummary = [
      "## 修复完成",
      "已修复 INVALID_ARGUMENT (code 400) 导致的静默误判问题，相关单测全绿。",
    ].join("\n");
    expect(
      evaluateWorkerTurnError({
        result: { text: cleanSummary, exitCode: 0, aborted: false },
        hasEffectiveWork: true,
      }),
    ).toBeNull();
  });

  test("ignores normal multi-paragraph or code-fenced replies that merely mention 429/network", () => {
    const normalReply = [
      "## 修复说明",
      "已为客户端添加 429 rate limit 与 ECONNRESET 重试逻辑：",
      "```ts",
      "if (res.status === 429) retry();",
      "```",
    ].join("\n");

    const diag = evaluateWorkerTurnError({
      result: { text: normalReply, exitCode: 0, aborted: false },
    });
    expect(diag).toBeNull();

    // Part A (A-6): exitCode=0 prose endings with warning/error symbols MUST NOT false-trigger failure
    for (const safeEnding of [
      "## 变更说明\n已更新配置。\n\n⚠ 注意事项：需同步更新环境变量",
      "## 方案对比\n- ✅ 新方案\n- ❌ 旧方案存在并发竞争",
      "## 校验结果\n所有用例已通过。\nError: 示例说明仅用于文档演示",
      "## 限流策略对照\nHTTP 429 限流说明：客户端将自动退避",
    ]) {
      expect(extractTrailingUnrecoveredError(safeEnding)).toBeNull();
      expect(
        evaluateWorkerTurnError({
          result: { text: safeEnding, exitCode: 0, aborted: false },
          hasEffectiveWork: true,
        }),
      ).toBeNull();
    }
  });

  test("detects empty_turn_abort only when 0 text, 0 tools, 0 diff, 0 checklist progress, 0 handoff", () => {
    const emptyDiag = evaluateEmptyTurnAbort({
      result: { text: "   ", exitCode: 0, aborted: false },
      toolCallCount: 0,
      diffAdd: 0,
      diffDel: 0,
      checklistProgressed: false,
      handoffSubmittedInTurn: false,
      durationMs: 1_800,
      cliDriver: "antigravity",
      modelId: "gemini-3.1-pro",
    });
    expect(emptyDiag?.category).toBe("empty_turn_abort");
    expect(emptyDiag?.message).toContain("antigravity/gemini-3.1-pro");
    expect(emptyDiag?.message).toContain("0 文本输出");

    // If toolCallCount > 0, it is NOT an empty_turn_abort
    expect(
      evaluateEmptyTurnAbort({
        result: { text: "", exitCode: 0, aborted: false },
        toolCallCount: 1,
        diffAdd: 0,
        diffDel: 0,
        checklistProgressed: false,
        handoffSubmittedInTurn: false,
        durationMs: 2_000,
        cliDriver: "antigravity",
      }),
    ).toBeNull();

    // If aborted by user, it is NOT an empty_turn_abort
    expect(
      evaluateEmptyTurnAbort({
        result: { text: "", exitCode: 0, aborted: true },
        toolCallCount: 0,
        diffAdd: 0,
        diffDel: 0,
        checklistProgressed: false,
        handoffSubmittedInTurn: false,
        durationMs: 500,
        cliDriver: "antigravity",
      }),
    ).toBeNull();
  });

  // ==========================================================================
  // 2. E2E Scenario A: Quota / 429 error -> failed + Auto-Wake ANNA
  // ==========================================================================
  test("E2E: quota/429 error marks Worker failed with structured metadata and wakes ANNA via Auto-Wake", async () => {
    const annaWakePrompts: string[] = [];

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        if (req.env.ANNA_ROLE === "global") {
          annaWakePrompts.push(req.prompt);
          return {
            text: "ANNA 已收到额度不足上报，将切换模型重派。",
            externalSid: req.externalSid ?? "sid-anna-quota",
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        }
        // Worker CLI returns non-zero exit with 429 quota error (without throwing)
        req.onEvent({
          type: "log",
          log: {
            ts: "10:00:00",
            tag: "err",
            msg: "HTTP 429 Too Many Requests: You exceeded your current quota, resets in 10m.",
          },
        });
        return {
          text: "HTTP 429 Too Many Requests: You exceeded your current quota, resets in 10m.",
          externalSid: "sid-w-quota",
          costUsd: 0,
          exitCode: 1,
          aborted: false,
        };
      },
    });

    try {
      env.daemon.commandBus.setAutoWakeDebounceMs(20);
      const repoDir = await createTestGitRepo(env.tempRoot, "QuotaMonitorRepo");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "QuotaMonitorRepo",
        rootPath: repoDir,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "测试额度不足监控",
        cliDriver: "claude",
        modelId: "claude-sonnet-4-6",
      });

      await env.daemon.commandBus.runSubAgentTurn({
        subAgentId: subAgent.id,
        prompt: "请实现核心模块",
      });

      await waitUntil(() => {
        const sa = env.daemon.repos.subAgents.getById(subAgent.id);
        return sa?.status === "failed" && annaWakePrompts.length >= 1;
      }, 5_000);

      const failedSa = env.daemon.repos.subAgents.getById(subAgent.id)!;
      expect(failedSa.status).toBe("failed");
      expect(failedSa.lastErrorCategory).toBe("quota_exceeded");
      expect(failedSa.lastErrorMessage).toContain("429");
      expect(failedSa.lastErrorRecoveryHint).toContain("10m");
      expect(typeof failedSa.lastErrorAt).toBe("number");

      // Worker chat has red system error notice with category & recovery hint
      const workerMsgs = env.daemon.repos.messages.listHistory({
        channel: "sub_agent",
        subAgentId: subAgent.id,
        limit: 20,
      }).messages;
      expect(
        workerMsgs.some(
          (m) =>
            m.senderKind === "system" &&
            m.tone === "red" &&
            m.contentMd.includes("quota_exceeded") &&
            m.contentMd.includes("恢复建议"),
        ),
      ).toBe(true);

      // ANNA Auto-Wake received structured failure alert
      expect(annaWakePrompts.length).toBe(1);
      const wakePrompt = annaWakePrompts[0]!;
      expect(wakePrompt).toContain("[ANNA SubAgent Auto-Wake]");
      expect(wakePrompt).toContain("event=`failed`");
      expect(wakePrompt).toContain("errorCategory=`quota_exceeded`");
      expect(wakePrompt).toContain("cli=`claude/claude-sonnet-4-6`");
      expect(wakePrompt).toContain("exceeded your current quota");
      expect(wakePrompt).toContain("恢复建议：");

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);

  // ==========================================================================
  // 3. E2E Scenario B: Network disconnect / timeout -> failed + Auto-Wake ANNA
  // ==========================================================================
  test("E2E: persistent network timeout/disconnect marks Worker failed and wakes ANNA after probes exhaust", async () => {
    const annaWakePrompts: string[] = [];

    const env = await createTestDaemon({
      networkRecoveryOptions: {
        maxRetries: 1,
        maxProbeAttempts: 1,
        probeBackoffMs: [15],
        probe: async () => false,
      },
      fixtureHandler: async (req) => {
        if (req.env.ANNA_ROLE === "global") {
          annaWakePrompts.push(req.prompt);
          return {
            text: "ANNA 已收到网络异常上报。",
            externalSid: req.externalSid ?? "sid-anna-net",
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        }
        // Worker hits network timeout
        return {
          text: "Error: fetch failed (ETIMEDOUT) connecting to upstream API",
          externalSid: "sid-w-net",
          costUsd: 0,
          exitCode: 1,
          aborted: false,
        };
      },
    });

    try {
      env.daemon.commandBus.setAutoWakeDebounceMs(20);
      const repoDir = await createTestGitRepo(env.tempRoot, "NetMonitorRepo");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "NetMonitorRepo",
        rootPath: repoDir,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "测试网络超时上报",
        cliDriver: "codex",
      });

      await env.daemon.commandBus.runSubAgentTurn({
        subAgentId: subAgent.id,
        prompt: "请拉取依赖并实现功能",
      });

      await waitUntil(() => {
        const sa = env.daemon.repos.subAgents.getById(subAgent.id);
        return sa?.status === "failed" && annaWakePrompts.length >= 1;
      }, 5_000);

      const failedSa = env.daemon.repos.subAgents.getById(subAgent.id)!;
      expect(failedSa.status).toBe("failed");
      expect(failedSa.lastErrorCategory).toBe("network_error");
      expect(failedSa.lastErrorMessage).toContain("ETIMEDOUT");

      expect(annaWakePrompts.length).toBe(1);
      const wakePrompt = annaWakePrompts[0]!;
      expect(wakePrompt).toContain("[ANNA SubAgent Auto-Wake]");
      expect(wakePrompt).toContain("event=`failed`");
      expect(wakePrompt).toContain("errorCategory=`network_error`");
      expect(wakePrompt).toContain("cli=`codex`");
      expect(wakePrompt).toContain("ETIMEDOUT");

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);

  // ==========================================================================
  // 4. E2E Scenario C: ACP 0-tool / 0-output empty turn abort -> failed + Auto-Wake ANNA
  // ==========================================================================
  test("E2E: ACP empty turn abort (0 tools, 0 text, 0 diff) is flagged failed instead of waiting and wakes ANNA", async () => {
    const annaWakePrompts: string[] = [];

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        if (req.env.ANNA_ROLE === "global") {
          annaWakePrompts.push(req.prompt);
          return {
            text: "ANNA 已收到空转异常上报，准备切换 CLI 重派。",
            externalSid: req.externalSid ?? "sid-anna-empty",
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        }
        // Simulate real-world ACP turn that logs "acp turn completed" in <1s with 0 tools & 0 output
        req.onEvent({
          type: "log",
          log: { ts: "10:00:01", tag: "ok", msg: "acp turn completed" },
        });
        return {
          text: "",
          externalSid: "sid-acp-empty",
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      },
    });

    try {
      env.daemon.commandBus.setAutoWakeDebounceMs(20);
      const repoDir = await createTestGitRepo(env.tempRoot, "EmptyTurnRepo");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "EmptyTurnRepo",
        rootPath: repoDir,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "测试 ACP 空转秒退识别",
        cliDriver: "antigravity",
        modelId: "gemini-3.1-pro",
      });

      await env.daemon.commandBus.runSubAgentTurn({
        subAgentId: subAgent.id,
        prompt: "请修复 daemon 异常监控",
      });

      await waitUntil(() => {
        const sa = env.daemon.repos.subAgents.getById(subAgent.id);
        return sa?.status === "failed" && annaWakePrompts.length >= 1;
      }, 5_000);

      const failedSa = env.daemon.repos.subAgents.getById(subAgent.id)!;
      expect(failedSa.status).toBe("failed");
      expect(failedSa.lastErrorCategory).toBe("empty_turn_abort");
      expect(failedSa.lastErrorMessage).toContain("0 文本输出");

      // Should NOT have written a fake "(子代理已完成本轮执行)" normal worker message
      const workerMsgs = env.daemon.repos.messages.listHistory({
        channel: "sub_agent",
        subAgentId: subAgent.id,
        limit: 20,
      }).messages;
      expect(workerMsgs.some((m) => m.contentMd.includes("子代理已完成本轮执行"))).toBe(false);
      expect(
        workerMsgs.some((m) => m.senderKind === "system" && m.contentMd.includes("empty_turn_abort")),
      ).toBe(true);

      // ANNA Auto-Wake fired once with structured empty_turn_abort details
      expect(annaWakePrompts.length).toBe(1);
      const wakePrompt = annaWakePrompts[0]!;
      expect(wakePrompt).toContain("[ANNA SubAgent Auto-Wake]");
      expect(wakePrompt).toContain("event=`failed`");
      expect(wakePrompt).toContain("errorCategory=`empty_turn_abort`");
      expect(wakePrompt).toContain("cli=`antigravity/gemini-3.1-pro`");
      expect(wakePrompt).toContain("恢复建议：");

      // Duplicate failure notification for the same fingerprint within 15s is deduplicated
      const dupResult = env.daemon.commandBus.notifyAnnaOfWorkerEvent({
        subAgentId: subAgent.id,
        kind: "failed",
        turnId: null,
        errorCategory: "empty_turn_abort",
        errorMessage: failedSa.lastErrorMessage,
      });
      expect(dupResult).toBe(true);
      const dupResult2 = env.daemon.commandBus.notifyAnnaOfWorkerEvent({
        subAgentId: subAgent.id,
        kind: "failed",
        turnId: null,
        errorCategory: "empty_turn_abort",
        errorMessage: failedSa.lastErrorMessage,
      });
      expect(dupResult2).toBe(false);

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);

  // ==========================================================================
  // 5. E2E Scenario D: INVALID_ARGUMENT (code 400) after diff/tools -> NEVER review_implicit, 0-delay Auto-Wake
  // ==========================================================================
  test("E2E: INVALID_ARGUMENT (code 400) after partial work & diff is NOT misjudged as review_implicit and fires 0-delay Auto-Wake", async () => {
    const annaWakePrompts: string[] = [];
    let workerTurnCount = 0;

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        if (req.env.ANNA_ROLE === "global") {
          annaWakePrompts.push(req.prompt);
          return {
            text: "ANNA 已第一时间收到 400 异常告警，将使用 freshSession 重建会话续跑。",
            externalSid: req.externalSid ?? "sid-anna-400",
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        }
        workerTurnCount += 1;
        if (workerTurnCount === 1) {
          // Simulate Worker doing real work (tool call + git diff) before upstream fails with 400 INVALID_ARGUMENT
          req.onEvent({
            type: "log",
            log: { ts: "10:01:00", tag: "tool", msg: "call edit_file" },
          });
          writeFileSync(join(req.cwd, "partial-work.ts"), "export const partial = true;\n", "utf8");
          return {
            text: "已修改 partial-work.ts，继续校验中...\n\nINVALID_ARGUMENT (code 400)",
            externalSid: "sid-w-400",
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        }
        // Turn 2: healthy recovery clears lastError automatically
        return {
          text: "已完成全部改动并验证通过。",
          externalSid: "sid-w-400-fresh",
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      },
    });

    try {
      // Deliberately set a huge debounce window (5000ms) to prove `failed` bypasses debounce with 0 delay!
      env.daemon.commandBus.setAutoWakeDebounceMs(5_000);
      const repoDir = await createTestGitRepo(env.tempRoot, "InvalidArgRepo");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "InvalidArgRepo",
        rootPath: repoDir,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "测试 400 报错防误判与零延迟唤醒",
        cliDriver: "antigravity",
        modelId: "gemini-4-neon",
      });

      const startedAt = Date.now();
      await env.daemon.commandBus.runSubAgentTurn({
        subAgentId: subAgent.id,
        prompt: "请修改模块并验证",
      });

      // Must arrive well below the 5000ms debounce window (0-delay bypass!)
      await waitUntil(() => {
        const sa = env.daemon.repos.subAgents.getById(subAgent.id);
        return sa?.status === "failed" && annaWakePrompts.length >= 1;
      }, 2_500);
      const elapsedMs = Date.now() - startedAt;
      expect(elapsedMs).toBeLessThan(3_500);

      const failedSa = env.daemon.repos.subAgents.getById(subAgent.id)!;
      expect(failedSa.status).toBe("failed");
      expect(failedSa.lastErrorCategory).toBe("invalid_argument");
      expect(failedSa.lastError?.category).toBe("invalid_argument");
      expect(failedSa.lastError?.code).toBe("400");
      expect(failedSa.lastError?.recoverable).toBe(true);
      expect(failedSa.lastError?.message).toContain("INVALID_ARGUMENT");
      expect(typeof failedSa.lastError?.at).toBe("number");

      const wakePrompt = annaWakePrompts[0]!;
      expect(wakePrompt).not.toContain("event=`review_implicit`");
      expect(wakePrompt).toContain("event=`failed`");
      expect(wakePrompt).toContain("alert=`error`");
      expect(wakePrompt).toContain("errorCategory=`invalid_argument`");
      expect(wakePrompt).toContain("code=`400`");
      expect(wakePrompt).toContain("freshSession: true");

      // Turn 2: healthy recovery clears lastError & transitions out of failed
      await env.daemon.commandBus.runSubAgentTurn({
        subAgentId: subAgent.id,
        prompt: "请用干净会话继续完成",
        freshSession: true,
      });
      await waitUntil(() => {
        const sa = env.daemon.repos.subAgents.getById(subAgent.id);
        return sa != null && sa.status !== "running" && sa.status !== "failed";
      }, 5_000);

      const recoveredSa = env.daemon.repos.subAgents.getById(subAgent.id)!;
      expect(recoveredSa.lastErrorCategory).toBeNull();
      expect(recoveredSa.lastErrorMessage).toBeNull();
      expect(recoveredSa.lastErrorAt).toBeNull();
      expect(recoveredSa.lastError).toBeNull();

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);
});
