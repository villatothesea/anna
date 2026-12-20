import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FixtureTurnHandler } from "../src/harness/driver-factory.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

describe("T31: Captain dispatch persistence (#10) & Auto-Wake Captain Hook (#13)", () => {
  test("T31.1: spawnSubAgent and sendToSubAgent persist captain messages to sub_agent channel & broadcast chat.message", async () => {
    const env = await createTestDaemon({
      fixtureHandler: async (req) => ({
        text: `worker ack: ${req.prompt.slice(0, 60)}`,
        externalSid: req.externalSid ?? "sid-w1",
        costUsd: 0,
        exitCode: 0,
        aborted: false,
      }),
    });

    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "anna-t31-dispatch");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const created = await client.call("project.create", {
        name: "T31-Dispatch",
        rootPath: repoDir,
        orchestratorCli: "claude",
      });
      const projectId = created.project.id;

      // 1. Initial spawn with autoStart -> persists initial captain dispatch + worker reply
      const subAgent = await env.daemon.lifecycleService.spawnSubAgent({
        projectId,
        taskTitle: "实现派单持久化",
        specMd: "请完成派单书持久化并补单测",
        checklist: [{ title: "实现派单持久化", summary: "完成派单书持久化并补单测" }],
        autoStart: true,
      });

      await waitUntil(() => {
        const hist = env.daemon.repos.messages.listHistory({
          channel: "sub_agent",
          subAgentId: subAgent.id,
          limit: 50,
        }).messages;
        return hist.some((m) => m.senderKind === "worker");
      });

      // 2. Follow-up instruction via MCP sendToSubAgent -> persists follow-up captain message + 2nd worker reply
      const mcpBridge = await (
        env.daemon.commandBus as unknown as {
          loadMcpBridge: () => Promise<{
            sendToSubAgent: (input: { subAgentId: string; instruction: string }) => Promise<{
              dispatched: boolean;
              turnId: string;
            }>;
          }>;
        }
      ).loadMcpBridge();

      await mcpBridge.sendToSubAgent({
        subAgentId: subAgent.id,
        instruction: "请顺便补充边界条件测试",
      });

      await waitUntil(() => {
        const hist = env.daemon.repos.messages.listHistory({
          channel: "sub_agent",
          subAgentId: subAgent.id,
          limit: 50,
        }).messages;
        return hist.filter((m) => m.senderKind === "worker").length >= 2;
      });

      const history = await client.call("chat.history", {
        channel: "sub_agent",
        projectId,
        subAgentId: subAgent.id,
        limit: 50,
      });

      const annaMsgs = history.messages.filter((m) => m.senderKind === "anna");
      expect(annaMsgs.length).toBe(2);
      expect(annaMsgs[0]?.subtag).toBe("初次派单");
      expect(annaMsgs[0]?.contentMd).toContain("实现派单持久化");
      expect(annaMsgs[0]?.contentMd).toContain("请完成派单书持久化并补单测");
      expect(annaMsgs[1]?.subtag).toBe("续派指令");
      expect(annaMsgs[1]?.contentMd).toBe("请顺便补充边界条件测试");

      // Order must be: initial dispatch -> worker reply 1 -> follow-up -> worker reply 2
      expect(history.messages.map((m) => m.senderKind)).toEqual([
        "anna",
        "worker",
        "anna",
        "worker",
      ]);

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T31.2: anna_submit_handoff wakes idle captain once and natural turn end in the same turn does not double-wake", async () => {
    const captainPrompts: string[] = [];
    let workerIdRef = "";
    let envRef: Awaited<ReturnType<typeof createTestDaemon>> | null = null;

    const handler: FixtureTurnHandler = async (req) => {
      if (req.systemPrompt?.includes("Tier 2") || req.prompt.includes("[ANNA SubAgent Auto-Wake]")) {
        captainPrompts.push(req.prompt);
        return {
          text: "主控已收到并完成验收",
          externalSid: req.externalSid ?? "sid-cap",
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      }
      // Sub-agent turn: write a file in worktree, then call submitSubAgentHandoff mid-turn!
      if (workerIdRef && envRef) {
        const sa = envRef.daemon.repos.subAgents.getById(workerIdRef);
        if (sa) {
          writeFileSync(join(sa.worktreePath, "feature.txt"), "hello world\n", "utf8");
          await envRef.daemon.lifecycleService.submitWorkerHandoff({
            subAgentId: sa.id,
            summaryMd: "已完成 feature.txt 改造并通过验证",
            changedFiles: ["feature.txt"],
            verifyCommandRan: "bun test",
            verifyPassed: true,
          });
        }
      }
      return {
        text: "工作已完成并提交交接",
        externalSid: req.externalSid ?? "sid-worker",
        costUsd: 0,
        exitCode: 0,
        aborted: false,
      };
    };

    const env = await createTestDaemon({ fixtureHandler: handler });
    env.daemon.commandBus.setAutoWakeDebounceMs(50);
    envRef = env;

    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "anna-t31-dedupe");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const created = await client.call("project.create", {
        name: "T31-AutoWake",
        rootPath: repoDir,
        orchestratorCli: "claude",
      });
      const projectId = created.project.id;

      const subAgent = await env.daemon.lifecycleService.spawnSubAgent({
        projectId,
        taskTitle: "交接防重测试",
        specMd: "提交交接并结束本轮",
        autoStart: false,
      });
      workerIdRef = subAgent.id;

      await env.daemon.commandBus.runSubAgentTurn({
        subAgentId: subAgent.id,
        prompt: "执行并交接",
      });

      // Wait for BOTH worker turn AND ANNA auto-wake turn to fully settle before cleanup
      await waitUntil(() => {
        const subMsgs = env.daemon.repos.messages.listHistory({
          channel: "sub_agent",
          subAgentId: subAgent.id,
          limit: 20,
        }).messages;
        const annaMsgs = env.daemon.repos.messages.listHistory({
          channel: "anna",
          limit: 20,
        }).messages;
        return (
          captainPrompts.length >= 1 &&
          subMsgs.some((m) => m.senderKind === "worker") &&
          annaMsgs.some((m) => m.senderKind === "anna") &&
          !env.daemon.commandBus.isConversationBusy(`subagent:${subAgent.id}`) &&
          !env.daemon.commandBus.isConversationBusy("anna:global")
        );
      });
      // Give a small buffer to verify a second duplicate wake-up never fires after turn end
      await new Promise((r) => setTimeout(r, 250));

      expect(captainPrompts.length).toBe(1);
      expect(captainPrompts[0]).toContain("[ANNA SubAgent Auto-Wake]");
      expect(captainPrompts[0]).toContain(subAgent.code);
      expect(captainPrompts[0]).toContain("已完成 feature.txt 改造并通过验证");
      expect(captainPrompts[0]).toContain("PASS");

      // Auto-wake entry in ANNA chat history is recorded as `system`, not fake `human`
      const annaMsgs = env.daemon.repos.messages.listHistory({
        channel: "anna",
        limit: 50,
      }).messages;
      expect(
        annaMsgs.some(
          (m) => m.senderKind === "system" && m.subtag === "auto-wake" && m.contentMd.includes(subAgent.code),
        ),
      ).toBe(true);
      expect(annaMsgs.some((m) => m.senderKind === "human")).toBe(false);

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("T31.3: busy captain queues auto-wake without interrupting user turn; failed, takeover & abort guards respected", async () => {
    let releaseSlowCaptain: (() => void) | null = null;
    let captainAborted = false;
    const captainPrompts: string[] = [];

    const handler: FixtureTurnHandler = async (req) => {
      if (req.prompt.includes("[captain-slow]")) {
        captainPrompts.push(req.prompt);
        await new Promise<void>((resolve) => {
          releaseSlowCaptain = resolve;
          req.signal?.addEventListener(
            "abort",
            () => {
              captainAborted = true;
              resolve();
            },
            { once: true },
          );
        });
        return {
          text: "captain finished user request",
          externalSid: req.externalSid ?? "sid-cap",
          costUsd: 0,
          exitCode: 0,
          aborted: captainAborted,
        };
      }
      if (req.prompt.includes("[ANNA SubAgent Auto-Wake]")) {
        captainPrompts.push(req.prompt);
        return {
          text: "captain handled queued wake",
          externalSid: req.externalSid ?? "sid-cap",
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      }
      if (req.prompt.includes("[worker-boom]")) {
        throw new Error("simulated compile failure");
      }
      if (req.prompt.includes("[worker-slow]")) {
        await new Promise<void>((resolve) => {
          req.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return {
          text: "partial",
          externalSid: req.externalSid ?? "sid-w-abort",
          costUsd: 0,
          exitCode: 0,
          aborted: true,
        };
      }
      return {
        text: "ok",
        externalSid: req.externalSid ?? "sid-w",
        costUsd: 0,
        exitCode: 0,
        aborted: false,
      };
    };

    const env = await createTestDaemon({ fixtureHandler: handler });
    env.daemon.commandBus.setAutoWakeDebounceMs(50);
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "anna-t31-guards");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const created = await client.call("project.create", {
        name: "T31-Guards",
        rootPath: repoDir,
        orchestratorCli: "claude",
      });
      const projectId = created.project.id;

      // 1. Start a busy user turn on ANNA (anna:global)
      await client.call("chat.send", {
        channel: "anna",
        projectId,
        text: "请先整理文档 [captain-slow]",
      });
      await waitUntil(() => releaseSlowCaptain !== null);

      // 2. Spawn a sub-agent whose turn fails -> auto-wake MUST queue cleanly in anna:global without aborting ANNA
      const failingWorker = await env.daemon.lifecycleService.spawnSubAgent({
        projectId,
        taskTitle: "异常唤醒测试",
        autoStart: false,
      });
      await env.daemon.commandBus.runSubAgentTurn({
        subAgentId: failingWorker.id,
        prompt: "[worker-boom]",
      });

      await waitUntil(() => {
        const queued = env.daemon.repos.chatQueue.list("anna:global");
        return queued.length === 1;
      });
      expect(captainAborted).toBe(false);
      expect(env.daemon.repos.chatQueue.list("anna:global")[0]?.mode).toBe("queue");
      expect(env.daemon.repos.chatQueue.list("anna:global")[0]?.text).toContain(
        "simulated compile failure",
      );

      // 3. Release ANNA -> queued auto-wake drains and executes right after
      releaseSlowCaptain!();
      await waitUntil(() => captainPrompts.length >= 2);
      expect(captainAborted).toBe(false);
      expect(captainPrompts[1]).toContain("[ANNA SubAgent Auto-Wake]");
      expect(captainPrompts[1]).toContain("simulated compile failure");

      // 4. Guard: takeoverActive sub-agent must NOT wake ANNA
      const takeoverWorker = await env.daemon.lifecycleService.spawnSubAgent({
        projectId,
        taskTitle: "接管保护测试",
        autoStart: false,
      });
      env.daemon.repos.subAgents.update(takeoverWorker.id, { takeoverActive: true });
      const wokeTakeover = env.daemon.commandBus.notifyAnnaOfWorkerEvent({
        subAgentId: takeoverWorker.id,
        kind: "review_implicit",
      });
      expect(wokeTakeover).toBe(false);

      // 5. Guard: user-aborted sub-agent turn must NOT wake captain
      const abortWorker = await env.daemon.lifecycleService.spawnSubAgent({
        projectId,
        taskTitle: "中断保护测试",
        autoStart: false,
      });
      const promptsBeforeAbort = captainPrompts.length;
      await env.daemon.commandBus.runSubAgentTurn({
        subAgentId: abortWorker.id,
        prompt: "[worker-slow]",
      });
      await waitUntil(() => env.daemon.repos.subAgents.getById(abortWorker.id)?.status === "running");
      await env.daemon.commandBus.abortSubAgentTurn(abortWorker.id, "user");
      await new Promise((r) => setTimeout(r, 200));
      expect(captainPrompts.length).toBe(promptsBeforeAbort);

      await client.close();
    } finally {
      await env.cleanup();
    }
  });
});
