import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentTurnDriver, AgentTurnRequest, AgentTurnResult } from "../src/harness/driver.interface.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

function makeRecordingDriver(
  id: "claude" | "antigravity" | "codex",
  opts?: {
    onTurn?: (req: AgentTurnRequest, callIndex: number) => Promise<AgentTurnResult> | AgentTurnResult;
  },
) {
  const calls: AgentTurnRequest[] = [];
  const evictedScopes: string[] = [];
  let count = 0;

  const driver: AgentTurnDriver = {
    id,
    async evictWarmSession(scopeKey: string) {
      evictedScopes.push(scopeKey);
    },
    async runTurn(req: AgentTurnRequest): Promise<AgentTurnResult> {
      calls.push(req);
      count += 1;
      if (opts?.onTurn) {
        return await opts.onTurn(req, count);
      }
      const sid = req.externalSid ?? `${id}-sid-${count}`;
      req.onEvent({ type: "session_id", sessionId: sid });
      const text = `[${id}#${count}] reply to: ${req.prompt}`;
      req.onEvent({ type: "delta", text });
      return {
        text,
        externalSid: sid,
        costUsd: 0.001,
        exitCode: 0,
        aborted: false,
        startedNewSession: !req.externalSid,
        usedPreamble: Boolean(!req.externalSid && req.newSessionPreamble),
      };
    },
  };

  return { driver, calls, evictedScopes };
}

describe("T73: Single-session in-place CLI engine hot-switch (Claude <-> Antigravity <-> Codex)", () => {
  test("T73.1: Global ANNA in-place switch is lazy (zero tokens), evicts warm session, injects distilled+incremental handoff, and switch-back never resumes stale sid", async () => {
    const env = await createTestDaemon();
    const claude = makeRecordingDriver("claude");
    const agy = makeRecordingDriver("antigravity");
    env.daemon.driverFactory.setDriverOverride("claude", claude.driver);
    env.daemon.driverFactory.setDriverOverride("antigravity", agy.driver);

    const client = await TestWsClient.connect(env.wsUrl, env.token);
    await client.call("system.hello", { clientName: "test-t73", clientVersion: "1.0.0" });

    try {
      // Turn 1 on Claude
      await client.call("chat.send", { channel: "anna", text: "第一轮在 Claude 讨论接口方案" });
      await waitUntil(() => claude.calls.length === 1 && env.daemon.repos.settings.get().annaStatus === "idle");
      const sidAfterTurn1 = env.daemon.repos.settings.get().annaExternalSid;
      expect(sidAfterTurn1).toBe("claude-sid-1");

      // In-place switch: Claude -> Antigravity (lazy: must NOT call agy!)
      const swRes = await client.call("chat.switchCli", {
        channel: "anna",
        cli: "antigravity",
        modelId: "gemini-3-pro-high",
        thinking: "high",
      });

      expect(swRes.cliChanged).toBe(true);
      expect(swRes.cli).toBe("antigravity");
      expect(swRes.modelId).toBe("gemini-3-pro-high");
      expect(swRes.thinking).toBe("high");
      expect(swRes.pendingHandoff?.fromCli).toBe("claude");
      expect(swRes.pendingHandoff?.toCli).toBe("antigravity");
      expect(swRes.dividerMessage?.meta?.kind).toBe("cli_switch_divider");

      // Zero tokens burned during switch; old warm session evicted; sid cleared
      expect(agy.calls.length).toBe(0);
      expect(claude.evictedScopes).toContain("anna:global");
      expect(env.daemon.repos.settings.get().annaExternalSid).toBeNull();
      expect(env.daemon.repos.settings.get().annaPendingCliHandoff?.toCli).toBe("antigravity");
      await waitUntil(() => client.events.some((e) => e.type === "chat.cliSwitched"));
      const switchedEv = client.events.find((e) => e.type === "chat.cliSwitched");
      expect((switchedEv?.payload as { toCli?: string } | undefined)?.toCli).toBe("antigravity");

      // Turn 2 on Antigravity: receives distilled checkpoint + Turn 1 incremental handoff
      await client.call("chat.send", { channel: "anna", text: "继续刚才的支付接口设计" });
      await waitUntil(() => agy.calls.length === 1 && env.daemon.repos.settings.get().annaStatus === "idle");

      const agyReq = agy.calls[0]!;
      expect(agyReq.externalSid).toBeNull();
      expect(agyReq.modelId).toBe("gemini-3-pro-high");
      expect(agyReq.thinkingLevel).toBe("high");
      expect(agyReq.newSessionPreamble).toContain('<cli_engine_handoff from="claude" to="antigravity">');
      // Part A (A-1 / A-15): continuity relies on recent raw turns without reading legacy 80k distilled checkpoints
      expect(agyReq.newSessionPreamble).toContain("第一轮在 Claude 讨论接口方案");
      expect(agyReq.newSessionPreamble).toContain("[claude#1] reply to: 第一轮在 Claude 讨论接口方案");

      // Pending handoff cleared once turn 2 succeeds
      expect(env.daemon.repos.settings.get().annaPendingCliHandoff).toBeNull();

      // Switch BACK to Claude (A -> B -> A) and verify it does NOT resume stale `claude-sid-1`
      await client.call("chat.switchCli", {
        channel: "anna",
        cli: "claude",
        modelId: "claude-opus-4-6",
        thinking: "medium",
      });
      expect(claude.calls.length).toBe(1); // still lazy
      expect(env.daemon.repos.settings.get().annaExternalSid).toBeNull();

      await client.call("chat.send", {
        channel: "anna",
        text: "Claude 额度恢复了，接着 Antigravity 刚才的方案写总结",
      });
      await waitUntil(() => claude.calls.length === 2 && env.daemon.repos.settings.get().annaStatus === "idle");

      const claudeReq2 = claude.calls[1]!;
      expect(claudeReq2.externalSid).toBeNull();
      expect(claudeReq2.newSessionPreamble).toContain('<cli_engine_handoff from="antigravity" to="claude">');
      expect(claudeReq2.newSessionPreamble).toContain("[antigravity#1] reply to: 继续刚才的支付接口设计");
      expect(env.daemon.repos.settings.get().annaPendingCliHandoff).toBeNull();
    } finally {
      client.close();
      await env.cleanup();
    }
  });

  test("T73.2: Worktree Worker in-place switch preserves worktree files, branch & checklist and injects live git status + unfinished checklist", async () => {
    const env = await createTestDaemon();
    const repoDir = await createTestGitRepo(env.tempRoot, "hot-switch-repo");
    const claude = makeRecordingDriver("claude");
    const codex = makeRecordingDriver("codex");
    env.daemon.driverFactory.setDriverOverride("claude", claude.driver);
    env.daemon.driverFactory.setDriverOverride("codex", codex.driver);

    const client = await TestWsClient.connect(env.wsUrl, env.token);
    await client.call("system.hello", { clientName: "test-t73", clientVersion: "1.0.0" });
    try {
      const { project } = await client.call("project.create", {
        name: "HotSwitchProj",
        rootPath: repoDir,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "BE-SWITCH",
        taskTitle: "实现热切 Worker 测试",
        cliDriver: "claude",
        modelId: "claude-sonnet-4-6",
        thinking: "high",
        isolationMode: "worktree",
        checklist: [
          { title: "完成数据库迁移", summary: "增量加列" },
          { title: "补齐路由与单测", summary: "验证热切" },
        ],
        autoStart: false,
      });

      // Turn 1 on Claude
      await client.call("chat.send", {
        channel: "sub_agent",
        projectId: project.id,
        subAgentId: subAgent.id,
        text: "请先完成第一步数据库迁移",
      });
      await waitUntil(() => {
        const cur = env.daemon.repos.subAgents.getById(subAgent.id);
        return claude.calls.length === 1 && cur?.status === "waiting";
      });

      // Mark first checklist item done, leave second pending, and create an uncommitted file in worktree
      const beforeSwitch = env.daemon.repos.subAgents.getById(subAgent.id)!;
      const updatedChecklist = (beforeSwitch.checklist ?? []).map((c, idx) =>
        idx === 0 ? { ...c, status: "done" as const } : c,
      );
      env.daemon.repos.subAgents.updateChecklist(subAgent.id, updatedChecklist);
      const dirtyFile = join(subAgent.worktreePath, "uncommitted-work.ts");
      writeFileSync(dirtyFile, "export const wip = 42;\n", "utf8");

      // In-place switch: Claude -> Codex
      const sw = await client.call("chat.switchCli", {
        channel: "sub_agent",
        subAgentId: subAgent.id,
        cli: "codex",
        modelId: "gpt-5.3-codex",
        thinking: "high",
      });

      expect(sw.cliChanged).toBe(true);
      expect(sw.cli).toBe("codex");
      expect(sw.modelId).toBe("gpt-5.3-codex");
      expect(sw.dividerMessage?.meta?.kind).toBe("cli_switch_divider");
      expect(codex.calls.length).toBe(0); // lazy, zero tokens!
      expect(claude.evictedScopes).toContain(`sub_agent:${subAgent.id}`);

      // Worktree, uncommitted file, branch, checklist & chat history are 100% intact
      expect(sw.subAgent?.worktreePath).toBe(subAgent.worktreePath);
      expect(sw.subAgent?.branch).toBe(subAgent.branch);
      expect(existsSync(dirtyFile)).toBe(true);
      expect(readFileSync(dirtyFile, "utf8")).toBe("export const wip = 42;\n");
      expect(sw.subAgent?.checklist?.length).toBe(2);
      expect(sw.subAgent?.checklist?.[0]?.status).toBe("done");
      expect(sw.subAgent?.checklist?.[1]?.status).toBe("pending");

      // Turn 2 on Codex: receives live workspace snapshot + unfinished checklist + history
      await client.call("chat.send", {
        channel: "sub_agent",
        projectId: project.id,
        subAgentId: subAgent.id,
        text: "继续完成第二步路由与单测",
      });
      await waitUntil(() => {
        const cur = env.daemon.repos.subAgents.getById(subAgent.id);
        return codex.calls.length === 1 && (cur?.status === "waiting" || cur?.status === "review");
      });

      const codexReq = codex.calls[0]!;
      expect(codexReq.externalSid).toBeNull();
      expect(codexReq.cwd).toBe(subAgent.worktreePath);
      expect(codexReq.modelId).toBe("gpt-5.3-codex");
      expect(codexReq.newSessionPreamble).toContain('<cli_engine_handoff from="claude" to="codex">');
      expect(codexReq.newSessionPreamble).toContain("<worker_workspace_snapshot>");
      expect(codexReq.newSessionPreamble).toContain(subAgent.worktreePath);
      expect(codexReq.newSessionPreamble).toContain(subAgent.branch);
      expect(codexReq.newSessionPreamble).toContain("uncommitted-work.ts");
      expect(codexReq.newSessionPreamble).toContain("补齐路由与单测");
      expect(codexReq.newSessionPreamble).toContain("Checklist progress: 1/2 done");

      const afterTurn2 = env.daemon.repos.subAgents.getById(subAgent.id)!;
      expect(afterTurn2.pendingCliHandoff).toBeNull();
    } finally {
      client.close();
      await env.cleanup();
    }
  });

  test("T73.3: Running-state protection rejects chat.switchCli cleanly with CONFLICT on both ANNA and Worker", async () => {
    const env = await createTestDaemon();
    const repoDir = await createTestGitRepo(env.tempRoot, "running-guard-repo");
    let releaseAnna!: () => void;
    let releaseWorker!: () => void;
    let resolveAnnaStarted!: () => void;
    const annaStarted = new Promise<void>((r) => {
      resolveAnnaStarted = r;
    });

    const claude = makeRecordingDriver("claude", {
      onTurn: async (req) => {
        if (req.processGuardKey === "anna:global") {
          resolveAnnaStarted();
          await new Promise<void>((r) => {
            releaseAnna = r;
          });
        } else {
          await new Promise<void>((r) => {
            releaseWorker = r;
          });
        }
        return {
          text: "done",
          externalSid: "claude-busy-sid",
          costUsd: 0.001,
          exitCode: 0,
          aborted: false,
        };
      },
    });
    const agy = makeRecordingDriver("antigravity");
    env.daemon.driverFactory.setDriverOverride("claude", claude.driver);
    env.daemon.driverFactory.setDriverOverride("antigravity", agy.driver);

    const client = await TestWsClient.connect(env.wsUrl, env.token);
    await client.call("system.hello", { clientName: "test-t73", clientVersion: "1.0.0" });
    try {
      // Start a long-running ANNA turn
      await client.call("chat.send", { channel: "anna", text: "长时间运行的任务" });
      await annaStarted;

      // Attempting to switch ANNA while running MUST fail with CONFLICT
      await expect(
        client.call("chat.switchCli", {
          channel: "anna",
          cli: "antigravity",
          modelId: "gemini-3-pro-high",
        }),
      ).rejects.toThrow(/正在运行中|CONFLICT/);
      expect(env.daemon.repos.settings.get().annaCliDriver).toBe("claude");

      // Finish ANNA turn, then switching succeeds
      releaseAnna();
      await waitUntil(() => env.daemon.repos.settings.get().annaStatus === "idle");

      // Spawn Worker and test Worker running-state protection
      const { project } = await client.call("project.create", {
        name: "RunningGuardProj",
        rootPath: repoDir,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "GUARD-1",
        taskTitle: "运行态切 CLI 保护",
        cliDriver: "claude",
        autoStart: false,
      });
      await client.call("chat.send", {
        channel: "sub_agent",
        projectId: project.id,
        subAgentId: subAgent.id,
        text: "开始执行耗时任务",
      });
      await waitUntil(() => env.daemon.repos.subAgents.getById(subAgent.id)?.status === "running");

      await expect(
        client.call("chat.switchCli", {
          channel: "sub_agent",
          subAgentId: subAgent.id,
          cli: "antigravity",
        }),
      ).rejects.toThrow(/正在运行中|CONFLICT/);
      expect(env.daemon.repos.subAgents.getById(subAgent.id)?.cliDriver).toBe("claude");

      // Release Worker turn -> switching now succeeds
      releaseWorker();
      await waitUntil(() => env.daemon.repos.subAgents.getById(subAgent.id)?.status === "waiting");
      const okRes = await client.call("chat.switchCli", {
        channel: "sub_agent",
        subAgentId: subAgent.id,
        cli: "antigravity",
      });
      expect(okRes.cli).toBe("antigravity");
    } finally {
      releaseAnna?.();
      releaseWorker?.();
      client.close();
      await env.cleanup();
    }
  });

  test("T73.4: Failed-state (429 quota exceeded) allows in-place CLI switch + one-click retry on both ANNA and Worker", async () => {
    const env = await createTestDaemon();
    const repoDir = await createTestGitRepo(env.tempRoot, "quota-retry-repo");
    const failingClaude = makeRecordingDriver("claude", {
      onTurn: async () => ({
        text: "",
        externalSid: null,
        costUsd: 0,
        exitCode: 1,
        aborted: false,
        streamError: "HTTP 429 Too Many Requests: usage limit / quota exceeded",
      }),
    });
    const agy = makeRecordingDriver("antigravity");
    env.daemon.driverFactory.setDriverOverride("claude", failingClaude.driver);
    env.daemon.driverFactory.setDriverOverride("antigravity", agy.driver);

    const client = await TestWsClient.connect(env.wsUrl, env.token);
    await client.call("system.hello", { clientName: "test-t73", clientVersion: "1.0.0" });
    try {
      // 1) Global ANNA hits 429 quota exceeded
      await client.call("chat.send", { channel: "anna", text: "帮我分析线上慢查询" });
      await waitUntil(
        () =>
          failingClaude.calls.length === 1 &&
          env.daemon.repos.settings.get().annaStatus === "idle" &&
          env.daemon.repos.settings.get().annaLastError !== null,
      );
      const annaStateAfterErr = env.daemon.repos.settings.get();
      expect(annaStateAfterErr.annaLastError?.category).toBe("quota_exceeded");
      expect(annaStateAfterErr.annaLastFailedPrompt).toBe("帮我分析线上慢查询");

      // Switch ANNA to Antigravity with retryLastFailed=true -> seamlessly retries the failed prompt!
      const annaRetryRes = await client.call("chat.switchCli", {
        channel: "anna",
        cli: "antigravity",
        modelId: "gemini-3-pro-high",
        retryLastFailed: true,
      });
      expect(annaRetryRes.cli).toBe("antigravity");
      expect(annaRetryRes.retriedTurnId).toBeTruthy();

      await waitUntil(() => agy.calls.length === 1 && env.daemon.repos.settings.get().annaStatus === "idle");
      expect(agy.calls[0]?.prompt).toBe("帮我分析线上慢查询");
      expect(env.daemon.repos.settings.get().annaLastError).toBeNull();
      expect(env.daemon.repos.settings.get().annaPendingCliHandoff).toBeNull();

      // 2) Worker hits 429 quota exceeded -> transitions to `failed` with lastFailedPrompt
      const { project } = await client.call("project.create", {
        name: "QuotaRetryProj",
        rootPath: repoDir,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "RETRY-1",
        taskTitle: "限流切换续跑",
        cliDriver: "claude",
        autoStart: false,
      });
      await client.call("chat.send", {
        channel: "sub_agent",
        projectId: project.id,
        subAgentId: subAgent.id,
        text: "修复限流重试逻辑并跑单测",
      });
      await waitUntil(() => env.daemon.repos.subAgents.getById(subAgent.id)?.status === "failed");

      const failedWorker = env.daemon.repos.subAgents.getById(subAgent.id)!;
      expect(failedWorker.lastErrorCategory).toBe("quota_exceeded");
      expect(failedWorker.lastFailedPrompt).toBe("修复限流重试逻辑并跑单测");

      // Switch Worker in-place from `failed` state to Antigravity + retryLastFailed=true
      const workerRetryRes = await client.call("chat.switchCli", {
        channel: "sub_agent",
        subAgentId: subAgent.id,
        cli: "antigravity",
        modelId: "gemini-3-pro-high",
        retryLastFailed: true,
      });
      expect(workerRetryRes.cli).toBe("antigravity");
      expect(workerRetryRes.retriedTurnId).toBeTruthy();

      await waitUntil(() => {
        const cur = env.daemon.repos.subAgents.getById(subAgent.id);
        return (
          agy.calls.some((c) => c.prompt === "修复限流重试逻辑并跑单测") &&
          cur?.status === "waiting"
        );
      });
      const recovered = env.daemon.repos.subAgents.getById(subAgent.id)!;
      expect(agy.calls.some((c) => c.prompt === "修复限流重试逻辑并跑单测")).toBe(true);
      expect(recovered.cliDriver).toBe("antigravity");
      expect(recovered.lastError).toBeNull();
      expect(recovered.pendingCliHandoff).toBeNull();
      expect(recovered.lastFailedPrompt).toBeNull();
    } finally {
      client.close();
      await env.cleanup();
    }
  });
});
