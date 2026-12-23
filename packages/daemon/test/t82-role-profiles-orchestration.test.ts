import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_ROLE_PROFILE_SEEDS,
  ROLE_GROUP_CODING_ID,
  ROLE_GROUP_UNGROUPED_ID,
  type RpcInputParamsMap,
  type RpcMethodName,
  type RpcResultMap,
} from "@anna/shared";
import { buildAnnaGlobalSystemPrompt, buildSubAgentSystemPrompt } from "../src/harness/prompt-builder.ts";
import { seedDefaultRoleProfilesAndGroups } from "../src/db/schema.ts";
import { resolveWorkerSpawnRouting } from "../src/orchestrator/role-routing.ts";
import { isDocsOrTestsOnlyChangedFiles } from "../src/orchestrator/task-card-service.ts";
import { createTestDaemon, createTestGitRepo, type TestEnv } from "./helpers.ts";

async function callRpc<M extends RpcMethodName>(
  env: TestEnv,
  method: M,
  params?: RpcInputParamsMap[M],
): Promise<RpcResultMap[M]> {
  const raw = JSON.stringify({ jsonrpc: "2.0", id: "t82", method, params: params ?? {} });
  const res = await env.daemon.rpcRouter.dispatchRaw(raw, {
    clientId: "t82-test",
    principal: { role: "local_owner", source: "internal" },
  });
  if ("error" in res) {
    throw new Error(`RPC ${method} failed: ${res.error.message}`);
  }
  return res.result as RpcResultMap[M];
}

describe("T82: Three-tier Role Profiles, Project Roster & Orchestration Preferences", () => {
  const envs: TestEnv[] = [];

  afterEach(async () => {
    while (envs.length > 0) {
      await envs.pop()!.cleanup();
    }
  });

  async function boot(opts?: { seedRoles?: boolean }): Promise<TestEnv> {
    const env = await createTestDaemon({ useFixtures: true });
    if (opts?.seedRoles !== false) {
      seedDefaultRoleProfilesAndGroups(env.daemon.sqlite.db);
    }
    envs.push(env);
    return env;
  }

  test(
    "fresh DB starts with 0 roles/groups & empty modelConcurrencyLimits; seeded roles support RPC CRUD and sync in system.hello",
    async () => {
    const env = await boot({ seedRoles: false });
    const { daemon } = env;

    // 0. Fresh DB has zero pre-seeded roles, zero role groups, and empty modelConcurrencyLimits
    const emptyList = await callRpc(env, "roleProfile.list", {});
    expect(emptyList.profiles).toEqual([]);
    expect(emptyList.groups).toEqual([]);
    const emptyHello = await callRpc(env, "system.hello", {
      clientName: "anna-desktop-nsh",
      clientVersion: "0.1.01",
      lastSeqId: 0,
    });
    expect(emptyHello.snapshot?.roleProfiles).toEqual([]);
    expect(emptyHello.snapshot?.roleGroups).toEqual([]);
    expect(emptyHello.snapshot?.settings?.orchestrationSettings?.releaseMode).toBe("batch_on_release");
    expect(emptyHello.snapshot?.settings?.orchestrationSettings?.mergePolicy).toBe("on_demand");
    expect(emptyHello.snapshot?.settings?.orchestrationSettings?.headlessUiTestRedline).toBe(true);
    expect(emptyHello.snapshot?.settings?.orchestrationSettings?.modelConcurrencyLimits).toEqual({});

    // 1. Explicit seed helper populates the 6 built-in roles (5 coding + OPS) and 2 groups (编程 + 未分组)
    seedDefaultRoleProfilesAndGroups(daemon.sqlite.db);
    const listRes = await callRpc(env, "roleProfile.list", {});
    expect(listRes.profiles.length).toBe(DEFAULT_ROLE_PROFILE_SEEDS.length);
    const codes = listRes.profiles.map((p) => p.code).sort();
    expect(codes).toEqual(["ARCH-AUDITOR", "OPS", "RELEASE", "REVIEWER", "UI-DESIGNER", "WORKER"]);
    expect(listRes.groups.map((g) => g.name)).toEqual(["编程", "未分组"]);

    const opsRole = listRes.profiles.find((p) => p.code === "OPS")!;
    expect(opsRole.name).toBe("运营专员");
    expect(opsRole.groupId).toBe(ROLE_GROUP_UNGROUPED_ID);
    expect(opsRole.isolationMode).toBe("worktree");
    expect(opsRole.toolPolicy?.allowWriteFiles).toBe(true);
    expect(opsRole.primaryModel).toEqual({
      cli: "antigravity",
      modelId: "gemini-helium",
      thinking: "high",
    });

    const hello = await callRpc(env, "system.hello", {
      clientName: "anna-desktop-nsh",
      clientVersion: "1.0.0",
      lastSeqId: 0,
    });
    expect(hello.snapshot?.roleProfiles?.length).toBe(6);
    expect(hello.snapshot?.roleGroups?.map((g) => g.id)).toEqual([
      ROLE_GROUP_CODING_ID,
      ROLE_GROUP_UNGROUPED_ID,
    ]);
    expect(hello.snapshot?.settings?.orchestrationSettings?.releaseMode).toBe("batch_on_release");
    expect(hello.snapshot?.settings?.orchestrationSettings?.mergePolicy).toBe("on_demand");
    expect(hello.snapshot?.settings?.orchestrationSettings?.headlessUiTestRedline).toBe(true);
    expect(hello.snapshot?.settings?.orchestrationSettings?.modelConcurrencyLimits).toEqual({});

    // 2. Create custom role
    const created = await callRpc(env, "roleProfile.create", {
      code: "QA-WORKER",
      name: "测试专员",
      description: "无头回归测试与边界验证",
      isolationMode: "worktree",
      primaryModel: { cli: "claude", modelId: "claude-sonnet-5-5", thinking: "high" },
      fallbackModel: { cli: "antigravity", modelId: "gemini-4-neon", thinking: "medium" },
      rolePrompt: "专注测试覆盖率与无头回归",
      skills: ["playwright-headless"],
    });
    expect(created.profile.code).toBe("QA-WORKER");
    expect(created.profile.skills).toEqual(["playwright-headless"]);
    expect(created.profiles.length).toBe(7);

    // 3. Update role
    const updated = await callRpc(env, "roleProfile.update", {
      id: created.profile.id,
      name: "质量保证专员",
      isolationMode: "direct",
      fallbackModel: null,
    });
    expect(updated.profile.name).toBe("质量保证专员");
    expect(updated.profile.isolationMode).toBe("direct");
    expect(updated.profile.fallbackModel).toBeNull();

    // 4. Delete role
    const delRes = await callRpc(env, "roleProfile.delete", {
      id: created.profile.id,
    });
    expect(delRes.deleted).toBe(true);
    expect(delRes.profiles.length).toBe(6);
    },
    30_000,
  );

  test(
    "project roster overrides global role profiles, blocks disabled roles, and exposes compact roles in anna_read_project_context",
    async () => {
    const env = await boot();
    const { daemon } = env;
    const repoDir = await createTestGitRepo(env.tempRoot, "roster-proj");

    const { project } = await callRpc(env, "project.create", {
      name: "RosterProj",
      rootPath: repoDir,
    });

    // Smooth default: enabledRoles is null -> all 6 global roles enabled
    const bridge = await (
      daemon.commandBus as unknown as { loadMcpBridge: () => Promise<{ readProjectContext: (i: { projectId: string }) => Promise<unknown> }> }
    ).loadMcpBridge();
    const ctxDefault = (await bridge.readProjectContext({ projectId: project.id })) as {
      roles: Array<{ id: string; code: string; primaryModel: string; overridden?: boolean }>;
      orchestrationPolicy: { releaseMode: string; mergePolicy: string; headlessUiTestRedline: boolean };
    };
    expect(ctxDefault.roles.length).toBe(6);
    expect(ctxDefault.orchestrationPolicy.releaseMode).toBe("batch_on_release");

    // Configure enabledRoles + roleOverrides via project.update
    const { project: updatedProj } = await callRpc(env, "project.update", {
      projectId: project.id,
      enabledRoles: ["role_worker", "role_ui_designer"],
      roleOverrides: {
        role_ui_designer: {
          primaryModel: { cli: "claude", modelId: "claude-opus-5-5", thinking: "extra" },
          fallbackModel: { cli: "codex", modelId: "gpt-5.4", thinking: "high" },
          rolePrompt: "本项目专属 UI 约束：必须遵守 Solar Linear 图标体系。",
        },
      },
    });
    expect(updatedProj.enabledRoles).toEqual(["role_worker", "role_ui_designer"]);
    expect(updatedProj.roleOverrides?.role_ui_designer?.primaryModel?.thinking).toBe("extra");

    // Compact roles in anna_read_project_context reflects project roster & override
    const ctxUpdated = (await bridge.readProjectContext({ projectId: project.id })) as {
      roles: Array<{ id: string; code: string; primaryModel: string; fallbackModel: string | null; overridden?: boolean }>;
    };
    expect(ctxUpdated.roles.map((r) => r.code).sort()).toEqual(["UI-DESIGNER", "WORKER"]);
    const uiRole = ctxUpdated.roles.find((r) => r.code === "UI-DESIGNER")!;
    expect(uiRole.overridden).toBe(true);
    expect(uiRole.primaryModel).toContain("claude-opus-5-5");
    expect(uiRole.primaryModel).toContain("extra");
    expect(uiRole.fallbackModel).toContain("gpt-5.4");

    // Spawning with an enabled role resolves project override cleanly
    const spawnedUi = await daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: "UI-DESIGNER",
      taskTitle: "优化桌面端设置卡片",
      specMd: "统一 Solar 图标",
      autoStart: false,
    });
    expect(spawnedUi.roleId).toBe("role_ui_designer");
    expect(spawnedUi.cliDriver).toBe("claude");
    expect(spawnedUi.modelId).toBe("claude-opus-5-5");
    expect(spawnedUi.thinking).toBe("extra");
    expect(spawnedUi.isolationMode).toBe("worktree");
    expect(daemon.repos.subAgents.getResolvedRolePrompt(spawnedUi.id)).toContain(
      "本项目专属 UI 约束",
    );

    // Spawning with an unselected role soft-falls back to the nearest enabled role (no deadlock!)
    const softFallbackSa = await daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: "RELEASE",
      taskTitle: "发版任务",
      autoStart: false,
    });
    expect(softFallbackSa.roleId).toBe("role_worker");
    expect(softFallbackSa.fallbackReason).toContain("软兜底");
    expect(softFallbackSa.fallbackReason).toContain("WORKER");
    },
    30_000,
  );

  test(
    "enforces global modelConcurrencyLimits with automatic fallbackModel downgrade and keeps legacy spawn without roleId compatible",
    async () => {
    const env = await boot();
    const { daemon } = env;
    const repoDir = await createTestGitRepo(env.tempRoot, "fallback-proj");

    const { project } = await callRpc(env, "project.create", {
      name: "FallbackProj",
      rootPath: repoDir,
    });

    // Set global concurrency limit: gemini-4-neon max 2
    const settingsRes = await callRpc(env, "settings.update", {
      orchestrationSettings: {
        modelConcurrencyLimits: { "gemini-4-neon": 2 },
        headlessUiTestRedline: true,
      },
    });
    expect(settingsRes.settings.orchestrationSettings?.modelConcurrencyLimits).toEqual({
      "gemini-4-neon": 2,
    });

    // Spawn #1 with roleId=UI-DESIGNER (primary = antigravity:gemini-4-neon) -> stays primary
    const sa1 = await daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: "UI-DESIGNER",
      taskTitle: "设计卡片 A",
      specMd: "实现卡片 A",
      autoStart: false,
    });
    expect(sa1.cliDriver).toBe("antigravity");
    expect(sa1.modelId).toBe("gemini-4-neon");
    expect(sa1.fallbackReason).toBeNull();
    // Mark #1 running
    daemon.repos.subAgents.update(sa1.id, { status: "running" });

    // Spawn #2 with roleId=UI-DESIGNER -> activeCount=1 < 2 -> stays primary
    const sa2 = await daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: "UI-DESIGNER",
      taskTitle: "设计卡片 B",
      specMd: "实现卡片 B",
      autoStart: false,
    });
    expect(sa2.cliDriver).toBe("antigravity");
    expect(sa2.modelId).toBe("gemini-4-neon");
    expect(sa2.fallbackReason).toBeNull();
    daemon.repos.subAgents.update(sa2.id, { status: "running" });

    // Spawn #3 with roleId=UI-DESIGNER -> activeCount=2 >= 2 -> auto-downgrades to fallbackModel!
    const sa3 = await daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: "UI-DESIGNER",
      taskTitle: "设计卡片 C",
      specMd: "实现卡片 C",
      autoStart: false,
    });
    expect(sa3.cliDriver).toBe("antigravity");
    expect(sa3.modelId).toBe("gemini-helium");
    expect(sa3.thinking).toBe("high");
    expect(sa3.fallbackReason).toContain("gemini-4-neon");
    expect(sa3.fallbackReason).toContain("2/2");

    // Verify a clear fallback system message was logged on sa3
    const sa3Msgs = daemon.repos.messages.listHistory({
      channel: "sub_agent",
      projectId: project.id,
      subAgentId: sa3.id,
      limit: 20,
    }).messages;
    expect(sa3Msgs.some((m) => m.subtag === "并发自动降级" && m.contentMd.includes("2/2"))).toBe(
      true,
    );

    // Once #1 finishes to waiting, activeCount drops to 1 < 2 -> next spawn gets primaryModel again!
    daemon.repos.subAgents.update(sa1.id, { status: "waiting" });
    const sa4 = await daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: "UI-DESIGNER",
      taskTitle: "设计卡片 D",
      specMd: "实现卡片 D",
      autoStart: false,
    });
    expect(sa4.cliDriver).toBe("antigravity");
    expect(sa4.modelId).toBe("gemini-4-neon");
    expect(sa4.fallbackReason).toBeNull();

    // Legacy backward-compatible spawn without roleId still works untouched
    const legacy = await daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      code: "LEGACY-1",
      taskTitle: "无 roleId 旧方式派单",
      cliDriver: "codex",
      modelId: "gpt-5.4",
      thinking: "medium",
      autoStart: false,
    });
    expect(legacy.roleId).toBeNull();
    expect(legacy.cliDriver).toBe("codex");
    expect(legacy.modelId).toBe("gpt-5.4");
    expect(legacy.thinking).toBe("medium");
    },
    30_000,
  );

  test(
    "buildSubAgentSystemPrompt injects rolePrompt and headless UI test redline deterministically",
    async () => {
    const env = await boot();
    const { daemon } = env;
    const repoDir = await createTestGitRepo(env.tempRoot, "prompt-proj");
    const { project } = await callRpc(env, "project.create", {
      name: "PromptProj",
      rootPath: repoDir,
    });
    const projRec = daemon.repos.projects.getById(project.id)!;
    const sa = await daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: "UI-DESIGNER",
      taskTitle: "重构组件样式",
      autoStart: false,
    });

    const withRedline = buildSubAgentSystemPrompt({
      project: projRec,
      subAgent: sa,
      globalMemory: [],
      roleCode: "UI-DESIGNER",
      roleName: "UI 设计师",
      rolePrompt: daemon.repos.subAgents.getResolvedRolePrompt(sa.id),
      injectHeadlessUiRedline: true,
    });
    expect(withRedline).toContain("## 角色专职规范 (UI-DESIGNER · UI 设计师)");
    expect(withRedline).toContain("Solar Linear");
    expect(withRedline).toContain("## UI 测试后台静默红线（自动注入）");
    expect(withRedline).toContain("严禁弹出前台 GUI 窗口");

    const withoutRedline = buildSubAgentSystemPrompt({
      project: projRec,
      subAgent: sa,
      globalMemory: [],
      roleCode: "UI-DESIGNER",
      roleName: "UI 设计师",
      rolePrompt: daemon.repos.subAgents.getResolvedRolePrompt(sa.id),
      injectHeadlessUiRedline: false,
    });
    expect(withoutRedline).not.toContain("## UI 测试后台静默红线（自动注入）");
    },
    30_000,
  );

  test(
    "releaseMode auto_on_merge automatically creates a release on merge, while batch_on_release keeps cards unreleased",
    async () => {
    const env = await boot();
    const { daemon } = env;
    const repoDir = await createTestGitRepo(env.tempRoot, "release-mode-proj");
    const { project } = await callRpc(env, "project.create", {
      name: "ReleaseModeProj",
      rootPath: repoDir,
    });

    // Mode A (default: batch_on_release) -> merge leaves card in merged_unreleased
    const saA = await daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: "WORKER",
      taskTitle: "模式 A 改动",
      specMd: "修改文件 A",
      autoStart: false,
    });
    writeFileSync(join(saA.worktreePath, "a.txt"), "hello a\n", "utf8");
    daemon.repos.subAgents.update(saA.id, { status: "review" });
    const mergeA = await daemon.lifecycleService.triggerMerge(saA.id, { skipVerify: true });
    expect(mergeA.merged).toBe(true);
    expect(daemon.repos.releases.list({ projectId: project.id }).length).toBe(0);
    expect(daemon.repos.taskCards.listMergedUnreleased(project.id).length).toBe(1);

    // Switch to Mode B (auto_on_merge) -> next merge automatically settles release!
    await callRpc(env, "settings.update", {
      orchestrationSettings: { releaseMode: "auto_on_merge" },
    });
    const saB = await daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: "WORKER",
      taskTitle: "模式 B 改动",
      specMd: "修改文件 B",
      autoStart: false,
    });
    writeFileSync(join(saB.worktreePath, "b.txt"), "hello b\n", "utf8");
    daemon.repos.subAgents.update(saB.id, { status: "review" });
    const mergeB = await daemon.lifecycleService.triggerMerge(saB.id, { skipVerify: true });
    expect(mergeB.merged).toBe(true);

    const releasesAfterB = daemon.repos.releases.list({ projectId: project.id });
    expect(releasesAfterB.length).toBe(1);
    expect(releasesAfterB[0]?.status).toBe("released");
    expect(daemon.repos.taskCards.listMergedUnreleased(project.id).length).toBe(0);
    },
    30_000,
  );

  test(
    "triggerMerge retry idempotency never clones duplicate merged_unreleased cards, and pure docs/tests auto-archive",
    async () => {
    expect(isDocsOrTestsOnlyChangedFiles(["README.md", "docs/DECISIONS.md", "AGENTS.md", "CLAUDE.md"])).toBe(true);
    expect(isDocsOrTestsOnlyChangedFiles(["apps/desktop/src/a.test.tsx", "packages/daemon/test/b.spec.ts"])).toBe(true);
    expect(isDocsOrTestsOnlyChangedFiles(["docs/README.md", "apps/desktop/src/App.tsx"])).toBe(false);
    expect(isDocsOrTestsOnlyChangedFiles([])).toBe(false);

    const env = await boot();
    const { daemon } = env;
    const repoDir = await createTestGitRepo(env.tempRoot, "merge-idem-proj");
    const { project } = await callRpc(env, "project.create", {
      name: "MergeIdemProj",
      rootPath: repoDir,
    });

    // 1. Real code change merged via keep-warm, then retried 3 more times (simulating cancel/retry loop)
    const saCode = await daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: "WORKER",
      taskTitle: "幂等合入验证",
      specMd: "修改核心代码",
      autoStart: false,
    });
    writeFileSync(join(saCode.worktreePath, "feature.ts"), "export const ok = 1;\n", "utf8");
    daemon.repos.subAgents.update(saCode.id, { status: "review" });

    const r1 = await daemon.lifecycleService.triggerMerge(saCode.id, { skipVerify: true, keepWarm: true });
    const r2 = await daemon.lifecycleService.triggerMerge(saCode.id, { skipVerify: true, keepWarm: true });
    const r3 = await daemon.lifecycleService.triggerMerge(saCode.id, { skipVerify: true, keepWarm: true });
    expect(r1.merged).toBe(true);
    expect(r2.merged).toBe(true);
    expect(r3.merged).toBe(true);
    expect(r2.mergedCommit).toBe(r1.mergedCommit);
    expect(r3.mergedCommit).toBe(r1.mergedCommit);

    // Direct duplicate onWorkerMerged call with same mergedCommit also stays strictly idempotent
    const projRec = daemon.repos.projects.getById(project.id)!;
    const latestSa = daemon.repos.subAgents.getById(saCode.id)!;
    daemon.taskCardService.onWorkerMerged({
      project: projRec,
      subAgent: latestSa,
      mergedCommit: r1.mergedCommit!,
      baseCommit: r1.mergedCommit!,
      commits: [r1.mergedCommit!],
      changedFiles: ["feature.ts"],
      diffAdd: 1,
      diffDel: 0,
      verifyPassed: true,
    });

    const unreleased = daemon.repos.taskCards.listMergedUnreleased(project.id);
    expect(unreleased.length).toBe(1);
    expect(unreleased[0]?.code).toBe("C-001");

    // 2. Pure docs + pure test merge auto-archives directly and never enters Pending Release
    const saDocs = await daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: "WORKER",
      taskTitle: "补充文档与单测",
      specMd: "仅修改 docs 和 test",
      autoStart: false,
    });
    writeFileSync(join(saDocs.worktreePath, "NOTES.md"), "# Notes\n", "utf8");
    writeFileSync(join(saDocs.worktreePath, "feature.test.ts"), "export const t = 1;\n", "utf8");
    daemon.repos.subAgents.update(saDocs.id, { status: "review" });

    const docsMerge = await daemon.lifecycleService.triggerMerge(saDocs.id, { skipVerify: true, keepWarm: true });
    expect(docsMerge.merged).toBe(true);

    // Still only C-001 in Pending Release; C-002 auto-archived with releaseId=null!
    const unreleasedAfterDocs = daemon.repos.taskCards.listMergedUnreleased(project.id);
    expect(unreleasedAfterDocs.map((c) => c.code)).toEqual(["C-001"]);
    const allCards = daemon.repos.taskCards.list({ projectId: project.id });
    const docsCard = allCards.find((c) => c.code === "C-002");
    expect(docsCard?.status).toBe("archived");
    expect(docsCard?.releaseId).toBeNull();
    expect(docsCard?.archivedAt).not.toBeNull();
    },
    30_000,
  );

  test(
    "settings.update persists defaultCaptainModel (Antigravity · Gemini 4 Neon) across unrelated updates, settings.get, and system.hello",
    async () => {
      const env = await boot();

      const updated = await callRpc(env, "settings.update", {
        defaultCaptainModel: {
          cli: "antigravity",
          modelId: "gemini-4-neon",
          thinking: "medium",
          context: "1m",
          fast: false,
        },
      });
      expect(updated.settings.defaultCaptainModel?.cli).toBe("antigravity");
      expect(updated.settings.defaultCaptainModel?.modelId).toBe("gemini-4-neon");
      expect(updated.settings.defaultCaptainModel?.thinking).toBe("medium");
      expect(updated.settings.defaultCaptainModel?.context).toBe("1m");
      expect(updated.settings.defaultCaptainModel?.fast).toBe(false);

      // Unrelated settings update must NOT wipe defaultCaptainModel
      await callRpc(env, "settings.update", { locale: "zh" });

      const fetched = await callRpc(env, "settings.get", {});
      expect(fetched.settings.defaultCaptainModel?.cli).toBe("antigravity");
      expect(fetched.settings.defaultCaptainModel?.modelId).toBe("gemini-4-neon");

      const hello = await callRpc(env, "system.hello", {
        clientName: "anna-desktop-nsh",
        clientVersion: "1.0.0",
        lastSeqId: 0,
      });
      expect(hello.snapshot?.settings?.defaultCaptainModel?.cli).toBe("antigravity");
      expect(hello.snapshot?.settings?.defaultCaptainModel?.modelId).toBe("gemini-4-neon");
      expect(hello.snapshot?.settings?.defaultCaptainModel?.thinking).toBe("medium");
      expect(hello.snapshot?.settings?.defaultCaptainModel?.context).toBe("1m");
      expect(hello.snapshot?.settings?.defaultCaptainModel?.fast).toBe(false);
    },
    30_000,
  );

  test(
    "C-119: role groups CRUD safely moves roles back to ungrouped on delete and protects built-in groups",
    async () => {
      const env = await boot();

      // Default groups: 编程 + 未分组
      const initGroups = await callRpc(env, "roleGroup.list", {});
      expect(initGroups.groups.map((g) => g.id)).toEqual([
        ROLE_GROUP_CODING_ID,
        ROLE_GROUP_UNGROUPED_ID,
      ]);

      // Built-in groups cannot be renamed or deleted
      await expect(
        callRpc(env, "roleGroup.delete", { id: ROLE_GROUP_CODING_ID }),
      ).rejects.toThrow(/cannot be deleted/i);
      await expect(
        callRpc(env, "roleGroup.update", { id: ROLE_GROUP_UNGROUPED_ID, name: "其他" }),
      ).rejects.toThrow(/cannot be renamed/i);

      // Create custom group, assign OPS & a custom role to it, rename group, then delete group
      const createdGrp = await callRpc(env, "roleGroup.create", { name: "财务专家" });
      expect(createdGrp.group.name).toBe("财务专家");
      expect(createdGrp.groups.map((g) => g.name)).toContain("财务专家");

      const renamedGrp = await callRpc(env, "roleGroup.update", {
        id: createdGrp.group.id,
        name: "商业与财务",
      });
      expect(renamedGrp.group.name).toBe("商业与财务");

      const movedOps = await callRpc(env, "roleProfile.update", {
        id: "role_ops",
        groupId: createdGrp.group.id,
      });
      expect(movedOps.profile.groupId).toBe(createdGrp.group.id);

      const delGrp = await callRpc(env, "roleGroup.delete", { id: createdGrp.group.id });
      expect(delGrp.deleted).toBe(true);
      expect(delGrp.groups.some((g) => g.id === createdGrp.group.id)).toBe(false);
      // OPS role is preserved and safely moved back to 未分组
      const opsAfter = delGrp.profiles.find((p) => p.id === "role_ops")!;
      expect(opsAfter).toBeDefined();
      expect(opsAfter.groupId).toBe(ROLE_GROUP_UNGROUPED_ID);
    },
    30_000,
  );

  test(
    "C-119: disabled or uninstalled CLI is automatically skipped to fallback or enabled default CLI (never launches disabled CLI)",
    async () => {
      const env = await boot();
      const { daemon } = env;
      const repoDir = await createTestGitRepo(env.tempRoot, "disabled-cli-proj");

      const { project } = await callRpc(env, "project.create", {
        name: "DisabledCliProj",
        rootPath: repoDir,
        orchestratorCli: "antigravity",
        modelConfig: { cli: "antigravity", modelId: "gemini-4-neon", thinking: "high" },
      });

      // 1. Disable claude in global providerConfigs
      await callRpc(env, "settings.update", {
        defaultCliDriver: "antigravity",
        providerConfigs: {
          claude: { enabled: false },
          antigravity: { enabled: true, defaultModelId: "gemini-4-neon", defaultThinking: "high" },
        },
      });

      // Create a role pointing at disabled claude primary + antigravity fallback
      await callRpc(env, "roleProfile.create", {
        code: "LEGACY-CLAUDE-UI",
        name: "旧版 Claude UI",
        isolationMode: "worktree",
        primaryModel: { cli: "claude", modelId: "claude-opus-5-5", thinking: "high" },
        fallbackModel: { cli: "antigravity", modelId: "gemini-4-neon", thinking: "high" },
      });
      // -> must skip disabled claude and resolve to antigravity:gemini-4-neon with transparent fallbackReason
      const saUi = await daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        roleId: "LEGACY-CLAUDE-UI",
        taskTitle: "设计新分组标签页",
        autoStart: false,
      });
      expect(saUi.cliDriver).toBe("antigravity");
      expect(saUi.modelId).toBe("gemini-4-neon");
      expect(saUi.fallbackReason).toContain("claude");
      expect(saUi.fallbackReason).toContain("已停用");

      const uiMsgs = daemon.repos.messages.listHistory({
        channel: "sub_agent",
        projectId: project.id,
        subAgentId: saUi.id,
        limit: 10,
      }).messages;
      expect(uiMsgs.some((m) => m.subtag === "CLI 自动回落")).toBe(true);

      // 2. Role where BOTH primary (claude) and fallback (codex) are disabled -> falls back to enabled project/global default (antigravity)
      await callRpc(env, "settings.update", {
        providerConfigs: {
          claude: { enabled: false },
          codex: { enabled: false },
          antigravity: { enabled: true, defaultModelId: "gemini-4-neon", defaultThinking: "high" },
        },
      });
      await callRpc(env, "roleProfile.create", {
        code: "BOTH-OFF",
        name: "双停用回落测试",
        isolationMode: "worktree",
        primaryModel: { cli: "claude", modelId: "claude-opus-5-5", thinking: "high" },
        fallbackModel: { cli: "codex", modelId: "gpt-5.4", thinking: "high" },
      });
      const saBothOff = await daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        roleId: "BOTH-OFF",
        taskTitle: "测试双重回落",
        autoStart: false,
      });
      expect(saBothOff.cliDriver).toBe("antigravity");
      expect(saBothOff.modelId).toBe("gemini-4-neon");
      expect(saBothOff.fallbackReason).toContain("已停用");
      expect(saBothOff.fallbackReason).toContain("codex");

      // 3. Uninstalled CLI check in resolveWorkerSpawnRouting directly
      const projRec = daemon.repos.projects.getById(project.id)!;
      const uninstalledRouting = resolveWorkerSpawnRouting({
        repos: daemon.repos,
        project: projRec,
        roleId: "OPS",
        taskTitle: "取数分析",
        gitReady: true,
        cliSupply: [
          { id: "antigravity", installed: false },
          { id: "opencode", installed: true, defaultModelId: "opencode-default" },
        ],
      });
      expect(uninstalledRouting.cliDriver).toBe("opencode");
      expect(uninstalledRouting.fallbackKind).toBe("cli_unavailable");
      expect(uninstalledRouting.fallbackReason).toContain("未安装");
    },
    30_000,
  );

  test(
    "C-119: dynamic project team member add/remove syncs to anna_read_project_context and orchestrator prompt enforces role-first routing",
    async () => {
      const env = await boot();
      const { daemon } = env;
      const repoDir = await createTestGitRepo(env.tempRoot, "dynamic-team-proj");

      const { project } = await callRpc(env, "project.create", {
        name: "DynamicTeamProj",
        rootPath: repoDir,
      });

      // Create team template with WORKER + REVIEWER and apply to project
      const { team } = await callRpc(env, "team.upsert", {
        projectId: null,
        name: "敏捷研发队",
        description: "研发 + 代码评审",
        members: [
          { profileId: "role_worker", slotName: "WORKER", autoSpawn: false },
          { profileId: "role_reviewer", slotName: "REVIEWER", autoSpawn: false },
        ],
      });
      const applied = await callRpc(env, "team.applyToProject", {
        teamId: team.id,
        projectId: project.id,
        autoStart: false,
      });
      expect(applied.enabledRoles).toEqual(["role_worker", "role_reviewer"]);
      expect(applied.project?.activeTeamId).toBe(team.id);

      // Dynamically add OPS mid-project
      const added = await callRpc(env, "project.addTeamMember", {
        projectId: project.id,
        roleId: "OPS",
      });
      expect(added.enabledRoles).toContain("role_ops");
      expect(added.roles.map((r) => r.code).sort()).toEqual(["OPS", "REVIEWER", "WORKER"]);

      // Dynamically remove REVIEWER mid-project
      const removed = await callRpc(env, "project.removeTeamMember", {
        projectId: project.id,
        roleId: "role_reviewer",
      });
      expect(removed.enabledRoles).not.toContain("role_reviewer");
      expect(removed.roles.map((r) => r.code).sort()).toEqual(["OPS", "WORKER"]);

      // Verify anna_read_project_context reflects dynamic team roster & group names live
      const bridge = await (
        daemon.commandBus as unknown as {
          loadMcpBridge: () => Promise<{ readProjectContext: (i: { projectId: string }) => Promise<unknown> }>;
        }
      ).loadMcpBridge();
      const ctx = (await bridge.readProjectContext({ projectId: project.id })) as {
        project: { roleSelectionMode: string; roleFallbackTimeoutMinutes: number };
        roles: Array<{ id: string; code: string; groupName: string; groupIds: string[] }>;
      };
      expect(ctx.project.roleSelectionMode).toBe("SOFT_PREFERENCE");
      expect(ctx.project.roleFallbackTimeoutMinutes).toBe(5);
      expect(ctx.roles.map((r) => r.code).sort()).toEqual(["OPS", "WORKER"]);
      expect(ctx.roles.find((r) => r.code === "WORKER")?.groupName).toBe("编程");
      expect(ctx.roles.find((r) => r.code === "WORKER")?.groupIds).toEqual([ROLE_GROUP_CODING_ID]);
      expect(ctx.roles.find((r) => r.code === "OPS")?.groupName).toBe("未分组");
      expect(ctx.roles.find((r) => r.code === "OPS")?.groupIds).toEqual([]);

      // Verify global orchestrator prompt enforces role-first, reuse-first & soft-fallback discipline
      const globalPrompt = buildAnnaGlobalSystemPrompt({ globalMemory: [] });
      expect(globalPrompt).toContain("默认必传 `roleId`");
      expect(globalPrompt).toContain("OPS");
      expect(globalPrompt).toContain("复用优先");
      expect(globalPrompt).toContain("SOFT_PREFERENCE");
      expect(globalPrompt).not.toContain("STRICT_WHITELIST");
    },
    30_000,
  );

  test(
    "C-131: soft-fallback routing replaces TEAM_MEMBER_APPROVAL_REQUIRED hard blocking, supports non-blocking role-add decision & nearest role fallback",
    async () => {
      const env = await boot();
      const { daemon } = env;
      const openRepo = await createTestGitRepo(env.tempRoot, "open-proj");
      const restrictedRepo = await createTestGitRepo(env.tempRoot, "restricted-proj");

      // 1. Open project (enabledRoles == null) allows free spawning
      const { project: openProj } = await callRpc(env, "project.create", {
        name: "OpenProj",
        rootPath: openRepo,
      });
      const openWorker = await daemon.lifecycleService.spawnSubAgent({
        projectId: openProj.id,
        taskTitle: "自由派单无 roleId",
        autoStart: false,
      });
      expect(openWorker.roleId).toBeNull();

      // 2. Project with explicit enabledRoles (WORKER + REVIEWER)
      const { project: prefProj } = await callRpc(env, "project.create", {
        name: "PrefProj",
        rootPath: restrictedRepo,
      });
      await callRpc(env, "project.update", {
        projectId: prefProj.id,
        enabledRoles: ["role_worker", "role_reviewer"],
      });

      // Configure roleFallbackTimeoutMinutes in global orchestration settings
      const updSettings = await callRpc(env, "settings.update", {
        orchestrationSettings: { roleFallbackTimeoutMinutes: 8 },
      });
      expect(updSettings.settings.orchestrationSettings?.roleFallbackTimeoutMinutes).toBe(8);

      // anna_read_project_context surfaces SOFT_PREFERENCE policy & timeout
      const bridge = await (
        daemon.commandBus as unknown as {
          loadMcpBridge: () => Promise<{
            readProjectContext: (i: { projectId: string }) => Promise<unknown>;
            askDecision: (i: Record<string, unknown>) => Promise<unknown>;
            resolveDecisionFromMcp: (i: { decisionId: string; optionId: string }) => Promise<unknown>;
          }>;
        }
      ).loadMcpBridge();
      const ctx = (await bridge.readProjectContext({ projectId: prefProj.id })) as {
        project: { roleSelectionMode: string; roleFallbackTimeoutMinutes: number };
        rolePolicyNotice?: string;
        roles: Array<{ code: string }>;
      };
      expect(ctx.project.roleSelectionMode).toBe("SOFT_PREFERENCE");
      expect(ctx.project.roleFallbackTimeoutMinutes).toBe(8);
      expect(ctx.rolePolicyNotice).toContain("8 分钟");
      expect(ctx.roles.map((r) => r.code).sort()).toEqual(["REVIEWER", "WORKER"]);

      // 3. Requesting unselected writable role OPS -> soft-falls back to nearest writable role WORKER (no hard throw!)
      const opsFallbackSa = await daemon.lifecycleService.spawnSubAgent({
        projectId: prefProj.id,
        roleId: "OPS",
        taskTitle: "需要取数分析",
        autoStart: false,
      });
      expect(opsFallbackSa.roleId).toBe("role_worker");
      expect(opsFallbackSa.fallbackReason).toContain("OPS");
      expect(opsFallbackSa.fallbackReason).toContain("WORKER");

      // 4. Requesting unselected read-only role ARCH-AUDITOR -> soft-falls back to nearest read-only role REVIEWER (safety preserved!)
      const auditFallbackSa = await daemon.lifecycleService.spawnSubAgent({
        projectId: prefProj.id,
        roleId: "ARCH-AUDITOR",
        taskTitle: "只读架构审计",
        autoStart: false,
      });
      expect(auditFallbackSa.roleId).toBe("role_reviewer");
      expect(auditFallbackSa.fallbackReason).toContain("REVIEWER");

      // 5. CollabBus dispatch does NOT throw TEAM_MEMBER_APPROVAL_REQUIRED
      const run = daemon.collabBus.createRun({
        projectId: prefProj.id,
        title: "软兜底协作测试",
      });
      const dispatchRes = await daemon.collabBus.createDispatch({
        runId: run.id,
        taskTitle: "CollabBus OPS 协作",
        promptMd: "请取数",
        profileId: "role_ops",
      });
      expect(dispatchRes.dispatch.id).toBeTruthy();

      // 6. Non-blocking decision card returns immediately without hanging, and user approval later adds OPS to enabledRoles
      const nonBlockingRes = (await bridge.askDecision({
        projectId: prefProj.id,
        category: "project_role_add",
        title: "是否将「运营专员 (OPS)」加入项目已选角色",
        description: "当前任务需要增长数据分析，已先由最临近角色开工，可随时批准加入 OPS。",
        approveTeamMemberRoleId: "OPS",
        nonBlocking: true,
        options: [
          { id: "approve_add_member", label: "同意加入项目角色", sub: "加入已选角色", rec: true },
          { id: "reject", label: "暂不加入", sub: "保持不变" },
        ],
      })) as { decisionId: string; status: string; nonBlocking: boolean; roleFallbackTimeoutMinutes: number };
      expect(nonBlockingRes.status).toBe("pending");
      expect(nonBlockingRes.nonBlocking).toBe(true);
      expect(nonBlockingRes.roleFallbackTimeoutMinutes).toBe(8);

      // Agent self-approving via MCP resolveDecision still fails with FORBIDDEN
      await expect(
        bridge.resolveDecisionFromMcp({
          decisionId: nonBlockingRes.decisionId,
          optionId: "approve_add_member",
        }),
      ).rejects.toThrow(/human admins/i);

      // Human approves -> OPS is added to project.enabledRoles
      const resolved = await daemon.decisionGate.resolveDecision({
        decisionId: nonBlockingRes.decisionId,
        optionId: "approve_add_member",
        resolvedFromChannel: "anna",
        callerRole: "local_owner",
        awaitSideEffects: true,
        skipAnnaWake: true,
      });
      expect(resolved.status).toBe("resolved");
      const updatedProj = daemon.repos.projects.getById(prefProj.id)!;
      expect(updatedProj.enabledRoles).toContain("role_ops");

      // Now spawning OPS resolves directly to OPS with no fallback!
      const opsSa = await daemon.lifecycleService.spawnSubAgent({
        projectId: prefProj.id,
        roleId: "OPS",
        taskTitle: "批准后拉起 OPS",
        autoStart: false,
      });
      expect(opsSa.roleId).toBe("role_ops");
      expect(opsSa.fallbackReason).toBeNull();
    },
    30_000,
  );

  test(
    "C-131: multi-group membership (groupIds[]), group reorder persistence, batchUpdateGroups, and non-destructive group deletion",
    async () => {
      const env = await boot();

      // Create two custom groups
      const gDesign = await callRpc(env, "roleGroup.create", { name: "设计" });
      const gGrowth = await callRpc(env, "roleGroup.create", { name: "增长" });

      // Assign UI-DESIGNER to BOTH 编程 & 设计; OPS to 设计 & 增长
      const updUi = await callRpc(env, "roleProfile.update", {
        id: "role_ui_designer",
        groupIds: [ROLE_GROUP_CODING_ID, gDesign.group.id],
      });
      expect(updUi.profile.groupIds).toEqual([ROLE_GROUP_CODING_ID, gDesign.group.id]);
      expect(updUi.profile.groupId).toBe(ROLE_GROUP_CODING_ID);

      // Batch update groups (Quick Group matrix save)
      const batchRes = await callRpc(env, "roleProfile.batchUpdateGroups", {
        assignments: {
          role_ops: [gDesign.group.id, gGrowth.group.id],
          role_reviewer: [],
        },
      });
      const opsAfterBatch = batchRes.profiles.find((p) => p.id === "role_ops")!;
      const revAfterBatch = batchRes.profiles.find((p) => p.id === "role_reviewer")!;
      expect(opsAfterBatch.groupIds).toEqual([gDesign.group.id, gGrowth.group.id]);
      expect(revAfterBatch.groupIds).toEqual([]);
      expect(revAfterBatch.groupId).toBe(ROLE_GROUP_UNGROUPED_ID);

      // Reorder groups: 增长 -> 设计 -> 编程 (未分组 stays last)
      const reorderRes = await callRpc(env, "roleGroup.reorder", {
        orderedIds: [gGrowth.group.id, gDesign.group.id, ROLE_GROUP_CODING_ID],
      });
      expect(reorderRes.groups.map((g) => g.id)).toEqual([
        gGrowth.group.id,
        gDesign.group.id,
        ROLE_GROUP_CODING_ID,
        ROLE_GROUP_UNGROUPED_ID,
      ]);

      // Delete 设计 group -> only stripped from groupIds[]; UI-DESIGNER keeps 编程, OPS keeps 增长
      const delDesign = await callRpc(env, "roleGroup.delete", { id: gDesign.group.id });
      expect(delDesign.deleted).toBe(true);
      const uiAfterDel = delDesign.profiles.find((p) => p.id === "role_ui_designer")!;
      const opsAfterDel = delDesign.profiles.find((p) => p.id === "role_ops")!;
      expect(uiAfterDel.groupIds).toEqual([ROLE_GROUP_CODING_ID]);
      expect(opsAfterDel.groupIds).toEqual([gGrowth.group.id]);

      // Delete 增长 group -> OPS now has empty groupIds[] (naturally ungrouped)
      const delGrowth = await callRpc(env, "roleGroup.delete", { id: gGrowth.group.id });
      const opsUngrouped = delGrowth.profiles.find((p) => p.id === "role_ops")!;
      expect(opsUngrouped.groupIds).toEqual([]);
      expect(opsUngrouped.groupId).toBe(ROLE_GROUP_UNGROUPED_ID);
    },
    30_000,
  );

  test(
    "C-133: project.create persists enabledRoles=null when omitted/null and deduplicated enabledRoles[] when selected",
    async () => {
      const env = await boot();

      // 1. Omitted enabledRoles -> defaults to null (unrestricted / default routing)
      const omittedRes = await callRpc(env, "project.create", {
        name: "C133-Omitted-Roles",
        botKind: "daily",
      });
      expect(omittedRes.project.enabledRoles).toBeNull();
      const omittedGot = await callRpc(env, "project.get", {
        projectId: omittedRes.project.id,
      });
      expect(omittedGot.project.enabledRoles).toBeNull();

      // 2. Explicit enabledRoles: null -> persists null
      const nullRes = await callRpc(env, "project.create", {
        name: "C133-Null-Roles",
        botKind: "daily",
        enabledRoles: null,
      });
      expect(nullRes.project.enabledRoles).toBeNull();
      const nullGot = await callRpc(env, "project.get", {
        projectId: nullRes.project.id,
      });
      expect(nullGot.project.enabledRoles).toBeNull();

      // 3. Explicit enabledRoles: [...] -> deduplicated & persisted across create/get/list
      const scopedRes = await callRpc(env, "project.create", {
        name: "C133-Scoped-Roles",
        botKind: "daily",
        enabledRoles: ["role_worker", "role_ops", "role_worker"],
      });
      expect(scopedRes.project.enabledRoles).toEqual(["role_worker", "role_ops"]);
      const scopedGot = await callRpc(env, "project.get", {
        projectId: scopedRes.project.id,
      });
      expect(scopedGot.project.enabledRoles).toEqual(["role_worker", "role_ops"]);

      const listed = await callRpc(env, "project.list", {});
      const scopedSummary = listed.projects.find((p) => p.id === scopedRes.project.id)!;
      const nullSummary = listed.projects.find((p) => p.id === nullRes.project.id)!;
      expect(scopedSummary.enabledRoles).toEqual(["role_worker", "role_ops"]);
      expect(nullSummary.enabledRoles).toBeNull();
    },
    30_000,
  );
});
