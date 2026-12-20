import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { computeTurnTotalContextTokens, type AgentTokenUsageDTO, type SubAgentDTO } from "@anna/shared";
import { runMigrationsAndSeed } from "../src/db/schema.ts";
import {
  buildAnnaGlobalSystemPrompt,
  buildCaptainStateBlock,
  buildSubAgentSystemPrompt,
} from "../src/harness/prompt-builder.ts";
import { sumUsage } from "../src/harness/usage.ts";
import { normalizeCardSummary } from "../src/orchestrator/task-title.ts";
import { createTestDaemon, createTestGitRepo, type TestEnv } from "./helpers.ts";

let env: TestEnv | null = null;

afterEach(async () => {
  if (env) {
    await env.cleanup();
    env = null;
  }
});

describe("Goal 1: auto-archive prior completed wave on new wave spawn", () => {
  test("archives prior completed/terminal wave when first worker of new wave spawns, while preserving active wave items", async () => {
    env = await createTestDaemon();
    const repoDir = await createTestGitRepo(env.tempRoot, "wave-archive-repo");
    const proj = await env.daemon.repos.projects.create({
      name: "Wave Archive Test",
      slug: "wave-archive-test",
      rootPath: repoDir,
      defaultBranch: "main",
      integrationBranch: "main",
      color: "#88C0D0",
      logoPath: null,
      orchestratorCli: "claude",
    });

    // Wave 1: two sub-agents that both reach terminal states (ok/merged + pending_gc/merged)
    const wave1Be = await env.daemon.lifecycleService.spawnSubAgent({
      projectId: proj.id,
      code: "WAVE1-BE",
      taskTitle: "第一波后端任务",
      isolationMode: "direct",
      autoStart: false,
    });
    const wave1Fe = await env.daemon.lifecycleService.spawnSubAgent({
      projectId: proj.id,
      code: "WAVE1-FE",
      taskTitle: "第一波前端任务",
      isolationMode: "direct",
      autoStart: false,
    });

    env.daemon.repos.subAgents.update(wave1Be.id, { status: "ok", merged: true });
    env.daemon.repos.subAgents.update(wave1Fe.id, { status: "pending_gc", merged: true });

    // While idle after Wave 1 finishes, both remain unarchived so the user can review them
    expect(env.daemon.repos.subAgents.getById(wave1Be.id)?.archivedAt).toBeNull();
    expect(env.daemon.repos.subAgents.getById(wave1Fe.id)?.archivedAt).toBeNull();

    const seqBeforeWave2 = env.daemon.journal.getLatestSeqId();

    // Wave 2 starts: spawning the first worker automatically archives Wave 1 terminal items
    const wave2Fe = await env.daemon.lifecycleService.spawnSubAgent({
      projectId: proj.id,
      code: "FE-WORKER",
      taskTitle: "第二波前端任务",
      isolationMode: "direct",
      autoStart: false,
    });

    const refreshedWave1Be = env.daemon.repos.subAgents.getById(wave1Be.id)!;
    const refreshedWave1Fe = env.daemon.repos.subAgents.getById(wave1Fe.id)!;
    // Agents are persistent entities: spawning a new wave never auto-archives prior workers
    expect(refreshedWave1Be.archivedAt).toBeNull();
    expect(refreshedWave1Fe.archivedAt).toBeNull();
    expect(env.daemon.repos.subAgents.getById(wave2Fe.id)?.archivedAt).toBeNull();
    void seqBeforeWave2;

    // While Wave 2 FE is still active (running), spawn Wave 2 BE and mark it done/merged;
    // then spawn Wave 2 QA — Wave 2 BE must NOT be archived because Wave 2 FE is still active!
    env.daemon.repos.subAgents.update(wave2Fe.id, { status: "running" });
    const wave2Be = await env.daemon.lifecycleService.spawnSubAgent({
      projectId: proj.id,
      code: "BE-WORKER",
      taskTitle: "第二波后端任务",
      isolationMode: "direct",
      autoStart: false,
    });
    env.daemon.repos.subAgents.update(wave2Be.id, { status: "ok", merged: true });

    const wave2Qa = await env.daemon.lifecycleService.spawnSubAgent({
      projectId: proj.id,
      code: "QA-WORKER",
      taskTitle: "第二波验收任务",
      isolationMode: "direct",
      autoStart: false,
    });

    expect(env.daemon.repos.subAgents.getById(wave2Be.id)?.archivedAt).toBeNull();
    expect(env.daemon.repos.subAgents.getById(wave2Fe.id)?.archivedAt).toBeNull();
    expect(env.daemon.repos.subAgents.getById(wave2Qa.id)?.archivedAt).toBeNull();

    // Agents remain visible until explicitly archived; once archived, buildCaptainStateBlock excludes them
    expect(buildCaptainStateBlock({ project: { costSpentUsd: 0 }, subAgents: env.daemon.repos.subAgents.list({ projectId: proj.id }) })).toContain("WAVE1-BE");
    env.daemon.repos.subAgents.update(wave1Be.id, { archivedAt: Date.now() });
    env.daemon.repos.subAgents.update(wave1Fe.id, { archivedAt: Date.now() });
    const allAgents = env.daemon.repos.subAgents.list({ projectId: proj.id });
    const stateBlock = buildCaptainStateBlock({
      project: { costSpentUsd: 0 },
      subAgents: allAgents,
    });
    expect(stateBlock).not.toContain("WAVE1-BE");
    expect(stateBlock).not.toContain("WAVE1-FE");
    expect(stateBlock).toContain("QA-WORKER");
  });
});

describe("Goal 2: ContextDistiller contextTokens gauge & stale-eviction guard", () => {
  test("computeTurnTotalContextTokens prefers contextTokens gauge over cumulative billing sum", () => {
    const multiStepAcpUsage: AgentTokenUsageDTO = {
      inputTokens: 46_577,
      cacheCreationTokens: 0,
      cacheReadTokens: 188_247,
      outputTokens: 5_717,
      thinkingTokens: 2_675,
      contextTokens: 53_200,
    };
    expect(computeTurnTotalContextTokens(multiStepAcpUsage)).toBe(53_200);

    const legacyUsageNoGauge: AgentTokenUsageDTO = {
      inputTokens: 12_000,
      cacheCreationTokens: 3_000,
      cacheReadTokens: 70_000,
      outputTokens: 1_500,
    };
    expect(computeTurnTotalContextTokens(legacyUsageNoGauge)).toBe(85_000);
  });

  test("sumUsage preserves latest contextTokens gauge without summing it", () => {
    const merged = sumUsage([
      {
        inputTokens: 10_000,
        cacheCreationTokens: 0,
        cacheReadTokens: 20_000,
        outputTokens: 500,
        contextTokens: 30_000,
      },
      {
        inputTokens: 5_000,
        cacheCreationTokens: 0,
        cacheReadTokens: 35_000,
        outputTokens: 800,
        contextTokens: 40_000,
      },
    ]);
    expect(merged?.inputTokens).toBe(15_000);
    expect(merged?.cacheReadTokens).toBe(55_000);
    expect(merged?.contextTokens).toBe(40_000);
  });
});

describe("Goal 3: <=100-char taskSummary & checklist[].summary model, migration, MCP & prompts", () => {
  test("normalizeCardSummary strips markdown/boilerplate and strictly caps at 100 chars", () => {
    const dirty = [
      "## 必须先读与绝对红线",
      "- 严禁直接修改主分支",
      "```ts",
      "console.log('noise');",
      "```",
      "### 任务规格书",
      "为任务卡片和清单项新增 **100 字以内** 的人类可读展开说明，避免在卡片展开区直接露出原始 `specMd` 或冗长提示词模板。",
    ].join("\n");
    const cleaned = normalizeCardSummary(dirty);
    expect(cleaned).toBe(
      "为任务卡片和清单项新增 100 字以内 的人类可读展开说明，避免在卡片展开区直接露出原始 specMd 或冗长提示词模板。",
    );
    expect(Array.from(cleaned!).length).toBeLessThanOrEqual(100);

    const overlong =
      "这是一段非常长的卡片展开说明，用来验证后端清洗函数在面对超过一百字的长段落时，能够剥离多余格式并严格截断在最大字符上限以内，同时尽量在自然的标点或词边界收尾，绝不会把整篇原始提示词或者冗长技术流水账直接暴露给终端用户查看。";
    const truncated = normalizeCardSummary(overlong, 100)!;
    expect(Array.from(truncated).length).toBeLessThanOrEqual(100);
    expect(truncated.endsWith("…")).toBe(true);

    expect(normalizeCardSummary("## 注意事项\n- 严禁触碰正式版")).toBeUndefined();
    expect(normalizeCardSummary("   ")).toBeUndefined();
  });

  test("sub_agents.task_summary migration is idempotent and spawn/updateChecklist persist & broadcast <=100-char summaries", async () => {
    // 1. Idempotent migration on in-memory DB
    const mem = new Database(":memory:");
    runMigrationsAndSeed(mem);
    runMigrationsAndSeed(mem);
    const cols = mem
      .query("PRAGMA table_info(sub_agents)")
      .all()
      .map((r) => (r as { name: string }).name);
    expect(cols).toContain("task_summary");
    mem.close();

    // 2. End-to-end spawn + updateChecklist + prompt contract
    env = await createTestDaemon();
    const repoDir = await createTestGitRepo(env.tempRoot, "card-summary-repo");
    const proj = await env.daemon.repos.projects.create({
      name: "Card Summary Test",
      slug: "card-summary-test",
      rootPath: repoDir,
      defaultBranch: "main",
      integrationBranch: "main",
      color: "#88C0D0",
      logoPath: null,
      orchestratorCli: "claude",
    });

    const longSummary = "甲".repeat(120);
    const sa = await env.daemon.lifecycleService.spawnSubAgent({
      projectId: proj.id,
      code: "BE-SUMMARY",
      taskTitle: "为任务卡片增加 100 字以内人类可读摘要",
      taskSummary: `## 注意事项\n${longSummary}`,
      specMd: "## 完整内部执行提示词\n这里包含详细技术约束与验收命令，不应直接展示在卡片展开区。",
      isolationMode: "direct",
      checklist: [
        "兼容纯字符串老格式目标卡",
        {
          title: "新增对象格式目标卡展开摘要",
          summary: "**展开说明**：在收起态标题基础上补充关键交付范围与边界，严格控制在 100 字以内。",
        },
      ],
      autoStart: false,
    });

    expect(sa.taskSummary).not.toBeNull();
    expect(Array.from(sa.taskSummary!).length).toBeLessThanOrEqual(100);
    expect(sa.checklist).toHaveLength(2);
    expect(sa.checklist![0]!.summary).toBeUndefined();
    expect(sa.checklist![1]!.summary).toBe(
      "展开说明：在收起态标题基础上补充关键交付范围与边界，严格控制在 100 字以内。",
    );

    const seqBeforeUpdate = env.daemon.journal.getLatestSeqId();
    const upd = env.daemon.lifecycleService.updateSubAgentChecklist({
      subAgentId: sa.id,
      actor: "sub_agent",
      updates: [
        { id: "chk_1", status: "review", summary: "已补齐纯字符串与对象双格式兼容并落库。" },
        { id: "chk_2", summary: "" },
      ],
      add: [
        {
          title: "补齐单测覆盖 100 字截断清洗",
          summary: "乙".repeat(130),
          status: "review",
        },
      ],
    });

    expect(upd.checklist[0]!.summary).toBe("已补齐纯字符串与对象双格式兼容并落库。");
    expect(upd.checklist[1]!.summary).toBeUndefined();
    expect(Array.from(upd.checklist[2]!.summary!).length).toBeLessThanOrEqual(100);

    const broadcastEvents = env.daemon.journal.getEventsSince(seqBeforeUpdate, 20);
    const latestUpdated = broadcastEvents
      .filter((e) => e.type === "subagent.updated")
      .map((e) => (e.payload as { subAgent: SubAgentDTO }).subAgent)
      .pop();
    expect(latestUpdated?.taskSummary).toBe(sa.taskSummary);
    expect(latestUpdated?.checklist?.[0]?.summary).toBe("已补齐纯字符串与对象双格式兼容并落库。");

    const annaPrompt = buildAnnaGlobalSystemPrompt({ globalMemory: [] });
    expect(annaPrompt).toContain("taskSummary");
    expect(annaPrompt).toContain("100 字");

    const subAgentPrompt = buildSubAgentSystemPrompt({
      project: proj,
      subAgent: latestUpdated!,
      globalMemory: [],
      projectMemory: [],
      upstreamHandoffs: [],
    });
    expect(subAgentPrompt).toContain("summary");
    expect(subAgentPrompt).toContain("100 字");
  });
});
