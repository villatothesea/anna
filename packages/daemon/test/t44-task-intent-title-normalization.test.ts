import { Database } from "bun:sqlite";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { runMigrationsAndSeed } from "../src/db/schema.ts";
import {
  buildAnnaGlobalSystemPrompt,
  buildCaptainSystemPrompt,
  buildSubAgentSystemPrompt,
} from "../src/harness/prompt-builder.ts";
import { normalizeTaskIntentTitle } from "../src/orchestrator/task-title.ts";
import { createTestDaemon, createTestGitRepo, type TestEnv } from "./helpers.ts";

let env: TestEnv | null = null;

afterEach(async () => {
  if (env) {
    await env.cleanup();
    env = null;
  }
});

describe("normalizeTaskIntentTitle", () => {
  test("preserves concise single-sentence Chinese and English titles as-is", () => {
    expect(normalizeTaskIntentTitle("修复左侧边栏无活跃任务时旋转图标残留")).toBe(
      "修复左侧边栏无活跃任务时旋转图标残留",
    );
    expect(
      normalizeTaskIntentTitle("Fix spinner icon residue when sidebar has no active tasks"),
    ).toBe("Fix spinner icon residue when sidebar has no active tasks");
  });

  test("strips markdown headings, list prefixes, and inline markdown syntax", () => {
    expect(normalizeTaskIntentTitle("## 修复 `task-title.ts` 中的 **标题** 规范化")).toBe(
      "修复 task-title.ts 中的 标题 规范化",
    );
    expect(normalizeTaskIntentTitle("1. 为 [任务清单](https://example.com) 增加意图标题清洗")).toBe(
      "为 任务清单 增加意图标题清洗",
    );
    expect(normalizeTaskIntentTitle("- **加固** `anna_spawn_subagent` 派单参数描述")).toBe(
      "加固 anna_spawn_subagent 派单参数描述",
    );
    expect(normalizeTaskIntentTitle("3、 • 统一校验 `upsertPlan` 步骤标题")).toBe(
      "统一校验 upsertPlan 步骤标题",
    );
  });

  test("skips boilerplate redlines, prerequisite headers, and fenced blocks in multi-line input", () => {
    const dirtyZh = [
      "## 必须先读与绝对红线",
      "1. 先完整阅读 AGENTS.md 与后端派单核心源码",
      "- 严格隔离测试环境变量，严禁触碰正式版 ANNA.exe / 48219 端口",
      "- 统一构建/测试工具：bun test",
      "```bash",
      "bun test packages/daemon/test",
      "```",
      "### 现象与已知根因线索",
      "### 注意事项",
      "### 执行步骤与技术要求",
      "### 任务规格书",
      "为后端派单与计划写入入口接入任务意图标题规范化纯函数。",
      "并补充完整的单元测试覆盖各类脏输入场景。",
    ].join("\n");

    expect(normalizeTaskIntentTitle(dirtyZh)).toBe(
      "为后端派单与计划写入入口接入任务意图标题规范化纯函数。",
    );

    const dirtyEn = [
      "## Notes",
      "### Summary",
      "### Verification",
      "Redlines: never touch production port",
      "Normalize task titles at daemon spawn and plan upsert entrypoints.",
    ].join("\n");

    expect(normalizeTaskIntentTitle(dirtyEn)).toBe(
      "Normalize task titles at daemon spawn and plan upsert entrypoints.",
    );
  });

  test("condenses overly long single-line text to one sentence or safe truncation <= 80 chars", () => {
    const longWithSentenceEnd =
      "修复右侧任务清单把多行 Prompt 整段塞入标题导致列表高度失控的问题。随后补充后端派单入口规范化逻辑、更新 MCP 工具参数描述并完善回归单元测试以防止再次出现类似污染。";
    expect(normalizeTaskIntentTitle(longWithSentenceEnd)).toBe(
      "修复右侧任务清单把多行 Prompt 整段塞入标题导致列表高度失控的问题",
    );

    const longWithoutSentenceEnd =
      "实现后端任务清单意图标题规范化纯函数并在生命周期服务主控计划服务以及赛马扇出服务落库前统一清洗展示标题同时完整保留原始任务规格书内容以确保所有下游子代理收到完整上下文";
    const condensed = normalizeTaskIntentTitle(longWithoutSentenceEnd);
    expect(condensed.length).toBeLessThanOrEqual(80);
    expect(condensed.endsWith("…")).toBe(true);
  });

  test("falls back to fallback or cleaned first line when input is empty or boilerplate-only", () => {
    expect(
      normalizeTaskIntentTitle("## 必须先读与绝对红线\n### 注意事项\n### 验证结果", "默认任务标题"),
    ).toBe("默认任务标题");
    expect(normalizeTaskIntentTitle("   \n  ", "空输入回退")).toBe("空输入回退");
    expect(normalizeTaskIntentTitle("## 必须先读与绝对红线")).toBe("必须先读与绝对红线");
    expect(normalizeTaskIntentTitle("   ")).toBe("");
  });
});

describe("orchestrator entrypoints & captain prompt contract", () => {
  test("spawnSubAgent, renameSubAgent, upsertPlan, and fanoutArena normalize titles while keeping specMd intact", async () => {
    env = await createTestDaemon();
    const repoDir = await createTestGitRepo(env.tempRoot, "title-norm-repo");
    const project = await env.daemon.projectService.createProject({
      name: "Title Norm Repo",
      rootPath: repoDir,
      orchestratorCli: "claude",
    });

    const dirtyTitle = [
      "## 必守红线",
      "- 先完整阅读 README.md",
      "## 任务规格书",
      "**修复** 左侧边栏无活跃任务时旋转图标残留",
    ].join("\n");
    const fullSpec = [
      "## 必须先读与绝对红线",
      "- 严禁修改 packages/shared",
      "## 具体要求",
      "完整保留这段多行任务规格书内容供子代理执行。",
    ].join("\n");

    const spawned = await env.daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      taskTitle: dirtyTitle,
      specMd: fullSpec,
      isolationMode: "direct",
      autoStart: false,
    });
    expect(spawned.taskTitle).toBe("修复 左侧边栏无活跃任务时旋转图标残留");
    expect(spawned.taskSpecMd).toBe(fullSpec);

    const renamed = env.daemon.lifecycleService.renameSubAgent({
      subAgentId: spawned.id,
      taskTitle: "### 1. **重构** `lifecycle-service.ts` 标题归一化",
    });
    expect(renamed.subAgent.taskTitle).toBe("重构 lifecycle-service.ts 标题归一化");

    const planRes = env.daemon.planService.upsertPlan({
      projectId: project.id,
      title: "规范化任务标题计划",
      goalPrompt: "规范化所有任务清单标题",
      steps: [
        {
          stepCode: "STEP-1",
          title: [
            "## 必须先读与绝对红线",
            "- 统一构建/测试工具：bun test",
            "## 执行步骤与技术要求",
            "接入 `normalizeTaskIntentTitle` 到计划写入入口",
          ].join("\n"),
          specMd: fullSpec,
          preferredCli: "claude",
        },
      ],
    });
    expect(planRes.steps).toHaveLength(1);
    expect(planRes.steps[0]!.title).toBe("接入 normalizeTaskIntentTitle 到计划写入入口");
    expect(planRes.steps[0]!.specMd).toBe(fullSpec);

    const arenaRes = await env.daemon.arenaService.fanout({
      projectId: project.id,
      title: "## 注意事项\n### 任务规格书\n实现 **Arena** 赛马标题规范化",
      specMd: fullSpec,
      cliDrivers: ["claude", "codex"],
      autoStart: false,
    });
    expect(arenaRes.arena.title).toBe("实现 Arena 赛马标题规范化");
    expect(arenaRes.arena.promptSpecMd).toBe(fullSpec);
    expect(arenaRes.candidates).toHaveLength(2);
    for (const c of arenaRes.candidates) {
      expect(c.taskTitle).toBe("实现 Arena 赛马标题规范化");
      expect(c.taskSpecMd).toBe(fullSpec);
    }

    const projectRecord = env.daemon.repos.projects.getById(project.id)!;
    const annaPrompt1 = buildAnnaGlobalSystemPrompt({ globalMemory: [] });
    const annaPrompt2 = buildAnnaGlobalSystemPrompt({ globalMemory: [] });
    expect(annaPrompt1).toBe(annaPrompt2);
    expect(annaPrompt1).toContain("taskTitle");
    expect(annaPrompt1).toContain("steps[].title");
    expect(annaPrompt1).toContain("一句话");
    expect(annaPrompt1).toContain("checklist");
    expect(annaPrompt1).toContain("anna_update_checklist");

    const subAgentPrompt = buildSubAgentSystemPrompt({
      project: projectRecord,
      subAgent: spawned,
      globalMemory: [],
      projectMemory: [],
      upstreamHandoffs: [],
    });
    expect(subAgentPrompt).toContain("## 任务清单与极简汇报规范");
    expect(subAgentPrompt).toContain("anna_update_checklist");
    expect(subAgentPrompt).toContain("省 Token");
    expect(subAgentPrompt).toContain("anna_submit_handoff");
  });

  test("sub_agents.checklist_json migration is idempotent on legacy databases", () => {
    const db = new Database(":memory:");
    try {
      // Simulate a legacy sub_agents table created before checklist_json existed
      db.exec(`
        CREATE TABLE sub_agents (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          arena_id TEXT,
          arena_slot INTEGER,
          code TEXT NOT NULL,
          role TEXT NOT NULL,
          role_label TEXT NOT NULL,
          task_title TEXT NOT NULL,
          task_spec_md TEXT NOT NULL,
          worktree_path TEXT NOT NULL,
          branch TEXT NOT NULL,
          base_commit TEXT NOT NULL,
          port_offset INTEGER NOT NULL,
          cli_driver TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'queued',
          raw_log_path TEXT NOT NULL,
          last_heartbeat_at INTEGER NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);
      runMigrationsAndSeed(db);
      runMigrationsAndSeed(db); // second run must remain idempotent

      const cols = db.query("PRAGMA table_info(sub_agents)").all() as Array<{ name: string }>;
      expect(cols.some((c) => c.name === "checklist_json")).toBe(true);
    } finally {
      db.close(false);
    }
  });

  test("task checklist lifecycle: captain spawn, sub-agent progress + anti-done clamp, hidden issue add, handoff, captain done, and merge auto-done", async () => {
    env = await createTestDaemon();
    const repoDir = await createTestGitRepo(env.tempRoot, "checklist-e2e-repo");
    const project = await env.daemon.projectService.createProject({
      name: "Checklist E2E Repo",
      rootPath: repoDir,
      orchestratorCli: "claude",
    });

    // 1. Captain spawns sub-agent with initial checklist (including markdown + boilerplate noise)
    const sa = await env.daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      taskTitle: "实现任务清单前后端闭环",
      specMd: "完整规格",
      isolationMode: "worktree",
      checklist: [
        "## 必须先读与绝对红线",
        "1. 新增 **checklist_json** 持久化迁移与仓储读写",
        "- 接入 `anna_update_checklist` 工具并广播更新",
      ],
      autoStart: false,
    });

    expect(sa.checklist).toHaveLength(2);
    expect(sa.checklist![0]!.id).toBe("chk_1");
    expect(sa.checklist![0]!.title).toBe("新增 checklist_json 持久化迁移与仓储读写");
    expect(sa.checklist![0]!.status).toBe("pending");
    expect(sa.checklist![1]!.id).toBe("chk_2");
    expect(sa.checklist![1]!.title).toBe("接入 anna_update_checklist 工具并广播更新");
    expect(sa.checklist![1]!.status).toBe("pending");

    // 2. Sub-agent updates chk_1 -> running, attempts to self-mark chk_1 -> done (clamped to review),
    //    and adds a newly discovered hidden issue card
    const broadcastEvents: Array<{ type: string; subAgentId?: string; payload: unknown }> = [];
    const unsub = env.daemon.journal.subscribe((ev) => {
      broadcastEvents.push(ev);
    });
    const workerRes = env.daemon.lifecycleService.updateSubAgentChecklist({
      subAgentId: sa.id,
      actor: "sub_agent",
      updates: [
        { id: "chk_1", status: "done" }, // must clamp to "review"
        { id: "chk_2", status: "running" },
      ],
      add: [{ title: "### 修复隐藏的并发写入竞态", status: "running" }],
    });
    unsub();

    expect(workerRes.checklist).toHaveLength(3);
    expect(workerRes.checklist[0]!.status).toBe("review");
    expect(workerRes.checklist[1]!.status).toBe("running");
    expect(workerRes.checklist[2]!.id).toBe("chk_3");
    expect(workerRes.checklist[2]!.title).toBe("修复隐藏的并发写入竞态");
    expect(workerRes.checklist[2]!.status).toBe("running");

    // Verify subagent.updated event was broadcast with latest checklist
    const updateEvents = broadcastEvents.filter(
      (e) => e.type === "subagent.updated" && e.subAgentId === sa.id,
    );
    expect(updateEvents.length).toBeGreaterThanOrEqual(1);
    const lastEvSubAgent = (updateEvents[updateEvents.length - 1]!.payload as { subAgent: { checklist?: unknown[] } })
      .subAgent;
    expect(lastEvSubAgent.checklist).toHaveLength(3);

    // 3. Captain marks chk_1 as done after verifying it
    const captainRes = env.daemon.lifecycleService.updateSubAgentChecklist({
      subAgentId: sa.id,
      actor: "captain",
      updates: [{ id: "chk_1", status: "done" }],
    });
    expect(captainRes.checklist[0]!.status).toBe("done");
    expect(captainRes.checklist[1]!.status).toBe("running");

    // 4. Sub-agent submits handoff -> remaining running/pending items advance to review; done stays done
    writeFileSync(join(sa.worktreePath, "checklist-demo.txt"), "hello checklist\n", "utf8");
    const handoffRes = await env.daemon.lifecycleService.submitWorkerHandoff({
      subAgentId: sa.id,
      summaryMd: "完成任务清单闭环",
      changedFiles: ["checklist-demo.txt"],
      verifyPassed: true,
    });
    expect(handoffRes.accepted).toBe(true);
    const afterHandoff = env.daemon.repos.subAgents.getById(sa.id)!;
    expect(afterHandoff.checklist!.map((i) => i.status)).toEqual(["done", "review", "review"]);

    // 5. Controlled merge succeeds -> defaults to keep_warm (`waiting`), remaining review items auto-advance to done & archive
    const mergeRes = await env.daemon.mergePipeline.executeMerge(sa.id);
    expect(mergeRes.merged).toBe(true);
    expect(mergeRes.keptWarm).toBe(true);
    const afterMerge = env.daemon.repos.subAgents.getById(sa.id)!;
    expect(afterMerge.status).toBe("waiting");
    expect(afterMerge.mergedCommit).toBeTruthy();
    expect(afterMerge.checklist!.map((i) => i.status)).toEqual(["done", "done", "done"]);
    expect(afterMerge.checklist!.every((i) => i.archived === true)).toBe(true);
  });
});
