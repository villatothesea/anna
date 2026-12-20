import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestDaemon, TestWsClient, waitUntil } from "./helpers.ts";

describe("T60: Project '+' Standby Direct-Chat Agent Spawn & Pre-Flight Failure Guard", () => {
  test("T60.1: standby direct Agent with Chinese code starts immediately in 'waiting' (no fake initial dispatch, no mutex hijack) and answers first direct chat", async () => {
    const prompts: Array<{ sessionScopeKey: string | undefined; prompt: string }> = [];
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        prompts.push({ sessionScopeKey: req.sessionScopeKey, prompt: req.prompt });
        return {
          text: `收到分析请求：${req.prompt}`,
          externalSid: req.externalSid ?? `sid-${prompts.length}`,
          costUsd: 0.001,
          exitCode: 0,
          aborted: false,
        };
      },
    });

    try {
      const plainDir = join(env.tempRoot, "quair-matrix");
      mkdirSync(plainDir, { recursive: true });
      writeFileSync(join(plainDir, "README.md"), "# QuairMatrix\n", "utf8");

      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "QuairMatrix",
        rootPath: plainDir,
        orchestratorCli: "claude",
      });

      // Exact payload sent by desktop NewProjectAgentModal when user creates a standby direct Agent
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "分析师",
        taskTitle: "分析师",
        specMd: "",
        isolationMode: "direct",
        bypassOrchestrator: true,
        autoStart: false,
      });

      expect(subAgent.code).toBe("分析师");
      expect(subAgent.isolationMode).toBe("direct");
      expect(subAgent.bypassOrchestrator).toBe(true);
      expect(subAgent.status).toBe("waiting");
      expect(subAgent.hasDirectBackup).toBe(false);

      // Must NOT fabricate a fake ANNA "初次派单" message for a blank standby Agent
      const initialMsgs = env.daemon.repos.messages.listHistory({
        channel: "sub_agent",
        subAgentId: subAgent.id,
      }).messages;
      expect(initialMsgs).toHaveLength(0);

      // Releasing project direct-write mutex must NOT accidentally wake the standby Agent
      const woken = env.daemon.lifecycleService.releaseDirectWriteMutex(project.id);
      expect(woken).toBeNull();
      expect(prompts).toHaveLength(0);

      // User immediately chats with the standby Agent -> runs immediately & lazily takes direct backup
      await client.call("chat.send", {
        channel: "sub_agent",
        subAgentId: subAgent.id,
        text: "请先看一下 README 内容",
      });

      await waitUntil(() => {
        const cur = env.daemon.repos.subAgents.getById(subAgent.id);
        return prompts.length >= 1 && cur?.status === "waiting";
      });

      expect(prompts).toHaveLength(1);
      expect(prompts[0]!.sessionScopeKey).toBe(`sub_agent:${subAgent.id}`);
      expect(prompts[0]!.prompt).toContain("请先看一下 README 内容");
      expect(env.daemon.repos.subAgents.getDirectBackupPath(subAgent.id)).toBeTruthy();

      const afterMsgs = env.daemon.repos.messages.listHistory({
        channel: "sub_agent",
        subAgentId: subAgent.id,
      }).messages;
      expect(afterMsgs.some((m) => m.senderKind === "human")).toBe(true);
      expect(afterMsgs.some((m) => m.senderKind === "worker" && m.contentMd.includes("收到分析请求"))).toBe(true);

      client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T60.2: direct Agent created with an initial instruction auto-starts immediately and persists '初次派单'", async () => {
    const prompts: string[] = [];
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        prompts.push(req.prompt);
        return {
          text: "已完成目录分析",
          externalSid: req.externalSid ?? "sid-inst-1",
          costUsd: 0.001,
          exitCode: 0,
          aborted: false,
        };
      },
    });

    try {
      const plainDir = join(env.tempRoot, "quair-matrix-inst");
      mkdirSync(plainDir, { recursive: true });
      writeFileSync(join(plainDir, "notes.txt"), "hello\n", "utf8");

      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "QuairMatrixInst",
        rootPath: plainDir,
        orchestratorCli: "claude",
      });

      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "研究员",
        taskTitle: "分析目录结构",
        specMd: "分析目录结构并列出关键文件",
        isolationMode: "direct",
        bypassOrchestrator: true,
        autoStart: true,
      });

      await waitUntil(() => {
        const cur = env.daemon.repos.subAgents.getById(subAgent.id);
        return prompts.length >= 1 && cur?.status === "waiting";
      });

      expect(prompts[0]).toContain("分析目录结构并列出关键文件");
      const msgs = env.daemon.repos.messages.listHistory({
        channel: "sub_agent",
        subAgentId: subAgent.id,
      }).messages;
      expect(msgs.some((m) => m.subtag === "初次派单")).toBe(true);
      expect(msgs.some((m) => m.senderKind === "worker" && m.contentMd.includes("已完成目录分析"))).toBe(true);

      client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T60.3: autoStart pre-flight failure transitions sub-agent out of 'queued' to 'failed' with system error message", async () => {
    const env = await createTestDaemon({
      fixtureHandler: async () => ({
        text: "unreachable",
        externalSid: "sid-never",
        costUsd: 0,
        exitCode: 0,
        aborted: false,
      }),
    });

    try {
      const plainDir = join(env.tempRoot, "quair-matrix-fail");
      mkdirSync(plainDir, { recursive: true });

      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "QuairMatrixFail",
        rootPath: plainDir,
        orchestratorCli: "claude",
      });

      // Trip the circuit breaker before spawning so startSubAgentTurn rejects pre-flight
      await env.daemon.breaker.toggle(true);

      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "排障员",
        taskTitle: "触发预检失败",
        specMd: "执行任务",
        isolationMode: "direct",
        bypassOrchestrator: true,
        autoStart: true,
      });

      await waitUntil(() => {
        const cur = env.daemon.repos.subAgents.getById(subAgent.id);
        return cur?.status === "failed";
      });

      const failed = env.daemon.repos.subAgents.getById(subAgent.id)!;
      expect(failed.status).toBe("failed");
      expect(failed.lastErrorMessage).toBeTruthy();

      const msgs = env.daemon.repos.messages.listHistory({
        channel: "sub_agent",
        subAgentId: subAgent.id,
      }).messages;
      expect(msgs.some((m) => m.senderKind === "system" && m.subtag === "启动失败")).toBe(true);

      client.close();
    } finally {
      await env.cleanup();
    }
  });
});
