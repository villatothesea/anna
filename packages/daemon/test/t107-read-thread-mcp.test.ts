import { afterEach, describe, expect, test } from "bun:test";
import type { RpcInputParamsMap, RpcMethodName, RpcResultMap } from "@anna/shared";
import { buildCliSwitchHandoffPreamble } from "../src/orchestrator/continuity.ts";
import { createTestDaemon, createTestGitRepo, type TestEnv } from "./helpers.ts";

async function callRpc<M extends RpcMethodName>(
  env: TestEnv,
  method: M,
  params?: RpcInputParamsMap[M],
): Promise<RpcResultMap[M]> {
  const raw = JSON.stringify({ jsonrpc: "2.0", id: "t107", method, params: params ?? {} });
  const res = await env.daemon.rpcRouter.dispatchRaw(raw, {
    clientId: "t107-test",
    principal: { role: "local_owner", source: "internal" },
  });
  if ("error" in res) {
    throw new Error(`RPC ${method} failed: ${res.error.message}`);
  }
  return res.result as RpcResultMap[M];
}

describe("T107: Cross-Session On-Demand Thread Reader (anna_read_thread) & CLI Handoff Hint", () => {
  const envs: TestEnv[] = [];

  afterEach(async () => {
    while (envs.length > 0) {
      await envs.pop()!.cleanup();
    }
  });

  async function boot(): Promise<TestEnv> {
    const env = await createTestDaemon({ useFixtures: true });
    envs.push(env);
    return env;
  }

  test("paginates with limit/beforeSeqId/afterSeqId, filters by query, truncates long messages, and enforces strict RBAC/project isolation", async () => {
    const env = await boot();
    const { daemon } = env;
    const repoA = await createTestGitRepo(env.tempRoot, "thread-proj-a");
    const repoB = await createTestGitRepo(env.tempRoot, "thread-proj-b");

    const { project: projA } = await callRpc(env, "project.create", {
      name: "ProjA",
      rootPath: repoA,
    });
    const { project: projB } = await callRpc(env, "project.create", {
      name: "ProjB",
      rootPath: repoB,
    });

    const workerA1 = await daemon.lifecycleService.spawnSubAgent({
      projectId: projA.id,
      code: "FE-A1",
      taskTitle: "前端任务 A1",
      autoStart: false,
    });
    const workerA2 = await daemon.lifecycleService.spawnSubAgent({
      projectId: projA.id,
      code: "BE-A2",
      taskTitle: "后端任务 A2",
      autoStart: false,
    });
    const workerB1 = await daemon.lifecycleService.spawnSubAgent({
      projectId: projB.id,
      code: "FE-B1",
      taskTitle: "跨项目任务 B1",
      autoStart: false,
    });

    // Seed global ANNA thread messages
    let seq = 100;
    for (let i = 1; i <= 5; i++) {
      daemon.repos.messages.create({
        seqId: seq++,
        channel: "anna",
        senderKind: i % 2 === 1 ? "human" : "anna",
        senderName: i % 2 === 1 ? "VILLA" : "ANNA",
        contentMd:
          i === 3
            ? `Global decision #3 about Redis_Cluster 100% quota: ${"X".repeat(1200)}`
            : `Global message #${i}`,
      });
    }

    // Seed workerA1 messages
    for (let i = 1; i <= 4; i++) {
      daemon.repos.messages.create({
        seqId: seq++,
        channel: "sub_agent",
        projectId: projA.id,
        subAgentId: workerA1.id,
        senderKind: i % 2 === 1 ? "human" : "worker",
        senderName: i % 2 === 1 ? "ANNA" : "FE-A1",
        contentMd: `WorkerA1 turn #${i} ${i === 2 ? "KEYWORD_ALPHA" : ""}`.trim(),
      });
    }

    // Seed workerA2 & workerB1 messages
    daemon.repos.messages.create({
      seqId: seq++,
      channel: "sub_agent",
      projectId: projA.id,
      subAgentId: workerA2.id,
      senderKind: "worker",
      senderName: "BE-A2",
      contentMd: "Same-project sibling worker note",
    });
    daemon.repos.messages.create({
      seqId: seq++,
      channel: "sub_agent",
      projectId: projB.id,
      subAgentId: workerB1.id,
      senderKind: "worker",
      senderName: "FE-B1",
      contentMd: "Secret cross-project payload B1",
    });

    const bridge = await (
      daemon.commandBus as unknown as {
        loadMcpBridge: () => Promise<{
          readThread: (input: Record<string, unknown>) => Promise<{
            ok: boolean;
            channel: string;
            count: number;
            hasMore: boolean;
            oldestSeqId: number | null;
            newestSeqId: number | null;
            messages: Array<{
              seqId: number;
              content: string;
              truncated?: boolean;
              totalChars?: number;
            }>;
          }>;
        }>;
      }
    ).loadMcpBridge();

    // 1. ANNA global reads latest 2 messages from 'anna' thread (chronological oldest-first)
    const page1 = await bridge.readThread({
      callerScope: "anna",
      channel: "anna",
      limit: 2,
    });
    expect(page1.ok).toBe(true);
    expect(page1.count).toBe(2);
    expect(page1.hasMore).toBe(true);
    expect(page1.messages.map((m) => m.content)).toEqual(["Global message #4", "Global message #5"]);

    // 2. Backward pagination with beforeSeqId returns truncated message #3
    const page2 = await bridge.readThread({
      callerScope: "anna",
      channel: "anna",
      limit: 2,
      beforeSeqId: page1.oldestSeqId!,
      maxCharsPerMessage: 200,
    });
    expect(page2.count).toBe(2);
    expect(page2.hasMore).toBe(true);
    expect(page2.messages[0]?.content).toBe("Global message #2");
    expect(page2.messages[1]?.truncated).toBe(true);
    expect(page2.messages[1]?.totalChars).toBeGreaterThan(1200);
    expect(page2.messages[1]?.content).toContain("[truncated,");

    // 3. Forward pagination with afterSeqId
    const pageForward = await bridge.readThread({
      callerScope: "anna",
      channel: "anna",
      limit: 2,
      afterSeqId: page2.oldestSeqId!,
    });
    expect(pageForward.count).toBe(2);
    expect(pageForward.messages[0]?.seqId).toBe(page2.newestSeqId!);
    expect(pageForward.messages[1]?.content).toBe("Global message #4");

    // 4. Keyword search escapes SQL LIKE wildcards (% and _) accurately
    const searchHit = await bridge.readThread({
      callerScope: "anna",
      channel: "anna",
      query: "Redis_Cluster 100%",
    });
    expect(searchHit.count).toBe(1);
    expect(searchHit.messages[0]?.content).toContain("Redis_Cluster 100%");

    const searchMiss = await bridge.readThread({
      callerScope: "anna",
      channel: "anna",
      query: "RedisXCluster",
    });
    expect(searchMiss.count).toBe(0);

    // 5. Worker A1 reads its own thread (default channel & subAgentId) with keyword filter
    const selfRead = await bridge.readThread({
      callerScope: "sub_agent",
      callerProjectId: projA.id,
      callerSubAgentId: workerA1.id,
      query: "keyword_alpha",
    });
    expect(selfRead.count).toBe(1);
    expect(selfRead.messages[0]?.content).toContain("KEYWORD_ALPHA");

    // 6. Worker A1 can read sibling Worker A2 inside the SAME project
    const siblingRead = await bridge.readThread({
      callerScope: "sub_agent",
      callerProjectId: projA.id,
      callerSubAgentId: workerA1.id,
      subAgentId: workerA2.id,
    });
    expect(siblingRead.count).toBe(1);
    expect(siblingRead.messages[0]?.content).toBe("Same-project sibling worker note");

    // 7. RBAC: Worker A1 is FORBIDDEN from reading global 'anna' thread
    await expect(
      bridge.readThread({
        callerScope: "sub_agent",
        callerProjectId: projA.id,
        callerSubAgentId: workerA1.id,
        channel: "anna",
      }),
    ).rejects.toMatchObject({ errorCode: "FORBIDDEN" });

    // 8. RBAC: Worker A1 is FORBIDDEN from reading cross-project Worker B1 (by ID or projectId)
    await expect(
      bridge.readThread({
        callerScope: "sub_agent",
        callerProjectId: projA.id,
        callerSubAgentId: workerA1.id,
        subAgentId: workerB1.id,
      }),
    ).rejects.toMatchObject({ errorCode: "FORBIDDEN" });

    await expect(
      bridge.readThread({
        callerScope: "sub_agent",
        callerProjectId: projA.id,
        callerSubAgentId: workerA1.id,
        channel: "project",
        projectId: projB.id,
      }),
    ).rejects.toMatchObject({ errorCode: "FORBIDDEN" });

    // 9. Global ANNA can read any project's worker thread
    const annaReadsB1 = await bridge.readThread({
      callerScope: "anna",
      subAgentId: workerB1.id,
    });
    expect(annaReadsB1.count).toBe(1);
    expect(annaReadsB1.messages[0]?.content).toBe("Secret cross-project payload B1");
  }, 30_000);

  test("buildCliSwitchHandoffPreamble includes anna_read_thread on-demand hint in both normal and truncated outputs", () => {
    const baseMsgs = [
      {
        id: "m1",
        seqId: 1,
        channel: "anna" as const,
        projectId: null,
        subAgentId: null,
        meetingId: null,
        senderKind: "human" as const,
        senderName: "VILLA",
        subtag: null,
        tone: null,
        contentMd: "Previous user question about architecture",
        reviewLoc: null,
        decisionId: null,
        meta: null,
        createdAt: Date.now() - 1000,
      },
      {
        id: "m2",
        seqId: 2,
        channel: "anna" as const,
        projectId: null,
        subAgentId: null,
        meetingId: null,
        senderKind: "anna" as const,
        senderName: "ANNA",
        subtag: null,
        tone: null,
        contentMd: "Previous ANNA response summary",
        reviewLoc: null,
        decisionId: null,
        meta: null,
        createdAt: Date.now() - 500,
      },
    ];

    const normal = buildCliSwitchHandoffPreamble({
      handoff: {
        fromCli: "antigravity",
        fromModelId: "gemini-4-neon",
        toCli: "codex",
        toModelId: "gpt-5.4",
        switchedAt: Date.now(),
        switchedAtSeqId: 2,
      },
      messages: baseMsgs,
      currentPrompt: "Continue the task",
      assistantKinds: ["anna"],
    });
    expect(normal).toBeDefined();
    expect(normal).toContain("anna_read_thread");
    expect(normal).toContain("beforeSeqId");
    expect(normal!.endsWith("</cli_engine_handoff>")).toBe(true);

    const truncated = buildCliSwitchHandoffPreamble({
      handoff: {
        fromCli: "antigravity",
        fromModelId: "gemini-4-neon",
        toCli: "codex",
        toModelId: "gpt-5.4",
        switchedAt: Date.now(),
        switchedAtSeqId: 2,
      },
      messages: baseMsgs,
      currentPrompt: "Continue the task",
      assistantKinds: ["anna"],
      maxTotal: 220,
    });
    expect(truncated).toBeDefined();
    expect(truncated).toContain("anna_read_thread");
    expect(truncated!.endsWith("</cli_engine_handoff>")).toBe(true);
  });
});
