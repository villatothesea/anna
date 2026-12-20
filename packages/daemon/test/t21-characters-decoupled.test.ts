import { describe, expect, test } from "bun:test";
import { resolveProjectBotCli } from "../src/orchestrator/lifecycle-service.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

describe("T21 · Role-less Workers & Natural Exit (No Role / No Stalled)", () => {
  test("resolveProjectBotCli uses project modelConfig.cli then orchestratorCli", () => {
    expect(resolveProjectBotCli({ orchestratorCli: "claude", modelConfig: { cli: "codex" } })).toBe("codex");
    expect(resolveProjectBotCli({ orchestratorCli: "antigravity", modelConfig: null })).toBe("antigravity");
  });

  test("spawns role-less workers with clean specMd, normalizes legacy SQLite 'stalled' to 'waiting', and naturally transitions exit-0 turns to 'waiting'", async () => {
    const env = await createTestDaemon({
      fixtureHandler: async () => ({
        text: "阶段性调研完成，等待下一步指示。",
        externalSid: "sid-orch-simplify-1",
        costUsd: 0.001,
        exitCode: 0,
        aborted: false,
      }),
    });
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "orch-simplify-repo");
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      const { project } = await client.call("project.create", {
        name: "OrchSimplify",
        rootPath: repoDir,
        orchestratorCli: "claude",
      });

      // 1. Spawn worker without any role/character; specMd is passed verbatim (no role persona injected)
      const { subAgent: sa } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "调研认证模块",
        specMd: "请只读分析 auth 目录并汇报。",
        isolationMode: "direct",
        checklist: ["分析 auth 流程"],
        autoStart: true,
      });

      expect(sa.code).toBe("WORKER-1");
      expect(sa.taskSpecMd).toBe("请只读分析 auth 目录并汇报。");
      expect("role" in sa).toBe(false);
      expect("roleLabel" in sa).toBe(false);

      // 2. Normal exit (exit 0) without handoff and with unfinished checklist -> naturally enters 'waiting' (never 'stalled')
      await waitUntil(
        () => !env.daemon.commandBus.isConversationBusy(`subagent:${sa.id}`),
        5_000,
      );
      const afterTurn = env.daemon.repos.subAgents.getById(sa.id)!;
      expect(afterTurn.status).toBe("waiting");

      // 3. Legacy SQLite row with status = 'stalled' is transparently read as 'waiting'
      env.daemon.sqlite.db
        .query("UPDATE sub_agents SET status = 'stalled' WHERE id = ?")
        .run(sa.id);
      const compat = env.daemon.repos.subAgents.getById(sa.id)!;
      expect(compat.status).toBe("waiting");

      // 4. bypassOrchestrator toggle persists via RPC and suppresses ANNA Auto-Wake
      expect(compat.bypassOrchestrator).toBe(false);
      const toggled = await client.call("subagent.setBypassOrchestrator", {
        subAgentId: sa.id,
        bypassOrchestrator: true,
      });
      expect(toggled.subAgent.bypassOrchestrator).toBe(true);
      expect(env.daemon.repos.subAgents.getById(sa.id)?.bypassOrchestrator).toBe(true);
      const woke = env.daemon.commandBus.notifyAnnaOfWorkerEvent({
        subAgentId: sa.id,
        kind: "waiting",
        summaryMd: "直连模式回复",
      });
      expect(woke).toBe(false);

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);
});
