import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RpcInputParamsMap, RpcMethodName, RpcResultMap } from "@anna/shared";
import {
  buildAnnaGlobalSystemPrompt,
  buildSubAgentSystemPrompt,
  buildWorkerRoundDispatchPrompt,
} from "../src/harness/prompt-builder.ts";
import { McpToolError } from "../src/mcp/errors.ts";
import {
  classifyScopePathDomain,
  evaluateSlotReuse,
  findDisallowedScopePatterns,
  isScopePatternCoveredBy,
  OrchestrationPolicy,
} from "../src/orchestrator/orchestration-policy.ts";
import { execGit } from "../src/worktree/git.ts";
import { seedDefaultRoleProfilesAndGroups } from "../src/db/schema.ts";
import { createTestDaemon, createTestGitRepo, waitUntil, type TestEnv } from "./helpers.ts";

async function callRpc<M extends RpcMethodName>(
  env: TestEnv,
  method: M,
  params?: RpcInputParamsMap[M],
): Promise<RpcResultMap[M]> {
  const raw = JSON.stringify({ jsonrpc: "2.0", id: "t124", method, params: params ?? {} });
  const res = await env.daemon.rpcRouter.dispatchRaw(raw, {
    clientId: "t124-test",
    principal: { role: "local_owner", source: "internal" },
  });
  if ("error" in res) {
    throw new Error(`RPC ${method} failed: ${res.error.message}`);
  }
  return res.result as RpcResultMap[M];
}

async function loadBridge(env: TestEnv) {
  return (
    env.daemon.commandBus as unknown as {
      loadMcpBridge: () => Promise<{
        readProjectContext: (i: { projectId: string }) => Promise<Record<string, unknown>>;
        spawnSubAgent: (i: Record<string, unknown>) => Promise<Record<string, unknown>>;
        sendToSubAgent: (i: Record<string, unknown>) => Promise<Record<string, unknown>>;
        manageRelease: (i: Record<string, unknown>) => Promise<Record<string, unknown>>;
      }>;
    }
  ).loadMcpBridge();
}

describe("T124 (C-189): Unified OrchestrationPolicy Hard Gates", () => {
  const envs: TestEnv[] = [];

  afterEach(async () => {
    while (envs.length > 0) {
      await envs.pop()!.cleanup();
    }
  });

  async function boot(): Promise<TestEnv> {
    const env = await createTestDaemon({ useFixtures: true });
    seedDefaultRoleProfilesAndGroups(env.daemon.sqlite.db);
    envs.push(env);
    return env;
  }

  test("T124.1: Scope pattern containment & path domain classifier handle globs, prefixes, widening & traversal", () => {
    // Open domain
    expect(isScopePatternCoveredBy("apps/website/index.html", [])).toBe(true);
    expect(isScopePatternCoveredBy("**", ["**"])).toBe(true);

    // Restricted domain positive cases
    const backendDomain = ["packages/daemon/**", "packages/shared/**"];
    expect(isScopePatternCoveredBy("packages/daemon/src/orchestrator/policy.ts", backendDomain)).toBe(true);
    expect(isScopePatternCoveredBy("packages/daemon/src/**", backendDomain)).toBe(true);
    expect(isScopePatternCoveredBy("packages/daemon/", backendDomain)).toBe(true);
    expect(isScopePatternCoveredBy("packages/daemon", backendDomain)).toBe(true);
    expect(isScopePatternCoveredBy("packages/shared/src/orchestration.ts", backendDomain)).toBe(true);

    // Restricted domain negative cases (escape / widening / traversal)
    expect(isScopePatternCoveredBy("apps/desktop/**", backendDomain)).toBe(false);
    expect(isScopePatternCoveredBy("apps/website/index.html", backendDomain)).toBe(false);
    expect(isScopePatternCoveredBy("**", backendDomain)).toBe(false);
    expect(isScopePatternCoveredBy("packages/**", backendDomain)).toBe(false);
    expect(isScopePatternCoveredBy("packages/daemon/../../apps/desktop/src/App.tsx", backendDomain)).toBe(false);
    expect(findDisallowedScopePatterns(["packages/daemon/src/**", "apps/website/**"], backendDomain)).toEqual([
      "apps/website/**",
    ]);

    // Narrower subdirectory role rejects wider parent
    expect(isScopePatternCoveredBy("packages/daemon/**", ["packages/daemon/src/**"])).toBe(false);
    expect(isScopePatternCoveredBy("packages/daemon/src/mcp/**", ["packages/daemon/src/**"])).toBe(true);

    // Domain classifier
    expect(classifyScopePathDomain("apps/desktop/src/App.tsx")).toBe("ui");
    expect(classifyScopePathDomain("apps/website/**")).toBe("ui");
    expect(classifyScopePathDomain("apps/mobile-demo/src/foo.ts")).toBe("ui");
    expect(classifyScopePathDomain("packages/daemon/src/orchestrator/**")).toBe("backend");
    expect(classifyScopePathDomain("packages/shared/src/rpc.ts")).toBe("shared");
    expect(classifyScopePathDomain("**")).toBe("other");
  });

  test("T124.2: Pillar 1 enforces explicit role allowedPaths, implicit UI/backend split, read-only guard & send addAllowedPaths", async () => {
    const env = await boot();
    const { daemon } = env;
    const repoDir = await createTestGitRepo(env.tempRoot, "domain-guard-repo");
    const { project } = await callRpc(env, "project.create", {
      name: "DomainGuardProj",
      rootPath: repoDir,
      enabledRoles: ["role_worker", "role_ui_designer", "role_arch_auditor"],
      roleOverrides: {
        role_worker: {
          allowedPaths: ["packages/daemon/**", "packages/shared/**"],
        },
        role_ui_designer: {
          allowedPaths: ["apps/desktop/**", "apps/website/**"],
        },
      },
    });
    const bridge = await loadBridge(env);

    // 1. readProjectContext exposes configured role allowedPaths
    const ctx = (await bridge.readProjectContext({ projectId: project.id })) as {
      roles: Array<{ code: string; allowedPaths?: string[] }>;
    };
    expect(ctx.roles.find((r) => r.code === "WORKER")?.allowedPaths).toEqual([
      "packages/daemon/**",
      "packages/shared/**",
    ]);
    expect(ctx.roles.find((r) => r.code === "UI-DESIGNER")?.allowedPaths).toEqual([
      "apps/desktop/**",
      "apps/website/**",
    ]);

    // 2. Backend WORKER trying to target apps/website/** -> hard-blocked with suggestedRoles = [UI-DESIGNER]
    let domainErr: unknown = null;
    try {
      await bridge.spawnSubAgent({
        projectId: project.id,
        roleId: "WORKER",
        taskTitle: "越界改官网",
        allowedPaths: ["apps/website/**"],
        checklist: ["修改官网"],
      });
    } catch (e) {
      domainErr = e;
    }
    expect(domainErr).toBeInstanceOf(McpToolError);
    expect((domainErr as McpToolError).details?.code).toBe("ROLE_DOMAIN_BOUNDARY_VIOLATION");
    expect((domainErr as McpToolError).details?.violation).toBe("path_outside_role_domain");
    expect(
      ((domainErr as McpToolError).details?.suggestedRoles as Array<{ code: string }>)?.map((r) => r.code),
    ).toContain("UI-DESIGNER");

    // 3. Backend WORKER trying to widen to ["**"] -> hard-blocked
    await expect(
      bridge.spawnSubAgent({
        projectId: project.id,
        roleId: "WORKER",
        taskTitle: "企图放宽到全仓",
        allowedPaths: ["**"],
        checklist: ["全仓修改"],
      }),
    ).rejects.toMatchObject({
      details: { code: "ROLE_DOMAIN_BOUNDARY_VIOLATION" },
    });

    // 4. Read-only ARCH-AUDITOR trying to escalate to worktree -> hard-blocked
    await expect(
      bridge.spawnSubAgent({
        projectId: project.id,
        roleId: "ARCH-AUDITOR",
        taskTitle: "企图提权为可写 worktree",
        isolationMode: "worktree",
        checklist: ["只读审计"],
      }),
    ).rejects.toMatchObject({
      details: {
        code: "ROLE_DOMAIN_BOUNDARY_VIOLATION",
        violation: "readonly_role_worktree_escalation",
      },
    });

    // 5. Omitting allowedPaths on WORKER auto-scopes to role's allowedPaths!
    const scopedWorker = await bridge.spawnSubAgent({
      projectId: project.id,
      roleId: "WORKER",
      taskTitle: "守护进程重构",
      checklist: ["重构策略层"],
    });
    expect(scopedWorker.ok).toBe(true);
    expect(scopedWorker.autoScopedFromRole).toBe(true);
    expect(scopedWorker.allowedPaths).toEqual(["packages/daemon/**", "packages/shared/**"]);

    // 6. sendToSubAgent(addAllowedPaths) blocks cross-domain expansion to apps/desktop/**
    await expect(
      bridge.sendToSubAgent({
        subAgentId: String(scopedWorker.subAgentId),
        projectId: project.id,
        instruction: "顺便改一下桌面端 UI",
        addAllowedPaths: ["apps/desktop/**"],
      }),
    ).rejects.toMatchObject({
      details: {
        code: "ROLE_DOMAIN_BOUNDARY_VIOLATION",
        operation: "send",
      },
    });

    // 7. sendToSubAgent(addAllowedPaths) allows in-domain narrowing
    const inDomainSend = await bridge.sendToSubAgent({
      subAgentId: String(scopedWorker.subAgentId),
      projectId: project.id,
      instruction: "聚焦 orchestrator 子目录",
      addAllowedPaths: ["packages/daemon/src/orchestrator/**"],
    });
    expect(inDomainSend.ok).toBe(true);

    // 8. Implicit cross-domain split without explicit allowedPaths (when project enables both WORKER and UI-DESIGNER)
    const repo2 = await createTestGitRepo(env.tempRoot, "implicit-split-repo");
    const { project: splitProj } = await callRpc(env, "project.create", {
      name: "ImplicitSplitProj",
      rootPath: repo2,
      enabledRoles: ["role_worker", "role_ui_designer"],
    });
    await expect(
      bridge.spawnSubAgent({
        projectId: splitProj.id,
        roleId: "WORKER",
        taskTitle: "误派后端改官网",
        allowedPaths: ["apps/website/**"],
        checklist: ["修改官网"],
      }),
    ).rejects.toMatchObject({
      details: {
        code: "ROLE_DOMAIN_BOUNDARY_VIOLATION",
        violation: "cross_domain_role_mismatch",
      },
    });
    await expect(
      bridge.spawnSubAgent({
        projectId: splitProj.id,
        roleId: "UI-DESIGNER",
        taskTitle: "误派 UI 改 daemon",
        allowedPaths: ["packages/daemon/**"],
        checklist: ["修改后端"],
      }),
    ).rejects.toMatchObject({
      details: {
        code: "ROLE_DOMAIN_BOUNDARY_VIOLATION",
        violation: "cross_domain_role_mismatch",
      },
    });

    // 9. Backward compatibility: open project (enabledRoles = null, no role allowedPaths) permits WORKER anywhere
    const repo3 = await createTestGitRepo(env.tempRoot, "open-legacy-repo");
    const { project: openProj } = await callRpc(env, "project.create", {
      name: "OpenLegacyProj",
      rootPath: repo3,
    });
    const openSpawn = await bridge.spawnSubAgent({
      projectId: openProj.id,
      roleId: "WORKER",
      taskTitle: "开放项目兼容派单",
      allowedPaths: ["apps/website/**"],
      checklist: ["兼容改动"],
    });
    expect(openSpawn.ok).toBe(true);
    expect(openSpawn.allowedPaths).toEqual(["apps/website/**"]);

    // 10. Global RoleProfile.create / update persists allowedPaths end-to-end
    const customRole = await callRpc(env, "roleProfile.create", {
      code: "WEB-CRAFT",
      name: "官网工匠",
      isolationMode: "worktree",
      primaryModel: { cli: "antigravity", modelId: "gemini-4-neon", thinking: "high" },
      allowedPaths: ["apps/website/**"],
    });
    expect(customRole.profile.allowedPaths).toEqual(["apps/website/**"]);
    const updatedCustom = await callRpc(env, "roleProfile.update", {
      id: customRole.profile.id,
      allowedPaths: ["apps/website/**", "docs/**"],
    });
    expect(updatedCustom.profile.allowedPaths).toEqual(["apps/website/**", "docs/**"]);
  }, 45_000);

  test("T124.3: Pillar 2 enforces 4-level slot reuse state machine (auto-reuse clean waiting, reject duplicate busy code, allow parallel)", async () => {
    const env = await boot();
    const { daemon } = env;
    const repoDir = await createTestGitRepo(env.tempRoot, "slot-reuse-repo");
    const { project } = await callRpc(env, "project.create", {
      name: "SlotReuseProj",
      rootPath: repoDir,
    });
    const bridge = await loadBridge(env);

    // Level 4: Cold pool -> spawns new slot
    const first = await bridge.spawnSubAgent({
      projectId: project.id,
      roleId: "WORKER",
      code: "BE-SLOT",
      taskTitle: "第一轮后端任务",
      checklist: ["完成任务 1"],
    });
    expect(first.ok).toBe(true);
    expect(first.reusedExistingSlot).toBe(false);
    expect(first.slotDecision).toBe("spawn_new");
    const firstId = String(first.subAgentId);

    // Wait for fixture turn to finish cleanly, then deterministically hold BE-SLOT in `running`
    await waitUntil(() => !daemon.commandBus.hasLiveSubAgentTurn(firstId), 5_000);
    daemon.repos.subAgents.update(firstId, { status: "running" });
    await expect(
      bridge.spawnSubAgent({
        projectId: project.id,
        roleId: "WORKER",
        code: "BE-SLOT",
        taskTitle: "同名冲突派单",
        checklist: ["不应创建重复槽位"],
      }),
    ).rejects.toMatchObject({
      details: {
        code: "DUPLICATE_WORKER_SLOT",
        existingSubAgentId: firstId,
        recommendedTool: "anna_send_to_worker",
      },
    });

    // Level 3: Genuine parallelism while BE-SLOT is running (different/auto code) -> allowed!
    daemon.repos.subAgents.update(firstId, { status: "running" });
    const parallel = await bridge.spawnSubAgent({
      projectId: project.id,
      roleId: "WORKER",
      code: "BE-SLOT-2",
      taskTitle: "真并行后端任务",
      checklist: ["并行任务"],
    });
    expect(parallel.ok).toBe(true);
    expect(parallel.reusedExistingSlot).toBe(false);
    expect(parallel.slotDecision).toBe("spawn_parallel");
    expect(parallel.subAgentId).not.toBe(firstId);

    // Wait for parallel fixture turn to settle, archive BE-SLOT-2, and return BE-SLOT to clean `waiting`
    await waitUntil(() => !daemon.commandBus.hasLiveSubAgentTurn(String(parallel.subAgentId)), 5_000);
    await daemon.lifecycleService.archiveSubAgent(String(parallel.subAgentId), { reason: "test_done" });
    daemon.repos.subAgents.update(firstId, { status: "waiting", diffAdd: 0, diffDel: 0 });

    // Strict reject mode check via pure OrchestrationPolicy
    const projRec = daemon.repos.projects.getById(project.id)!;
    const activeNow = daemon.repos.subAgents.list({ projectId: project.id, includeArchived: false });
    expect(() =>
      evaluateSlotReuse({
        project: projRec,
        activeWorkers: activeNow,
        resolvedRoleId: "role_worker",
        isolationMode: "worktree",
        cliDriver: "antigravity",
        modelId: "gemini-4-neon",
        thinking: "high",
        onIdleSlotMatch: "reject",
        throwOnReject: true,
      }),
    ).toThrow(/禁止重复拉起/);

    // Level 2: Default MCP spawn while clean `waiting` same-role slot exists -> AUTO-REUSES in place (no duplicate Worker!)
    const beforeCount = daemon.repos.subAgents.list({ projectId: project.id, includeArchived: false }).length;
    const reused = await bridge.spawnSubAgent({
      projectId: project.id,
      roleId: "WORKER",
      taskTitle: "第二轮任务自动复用空闲槽位",
      checklist: ["新轮次交付项"],
    });
    const afterCount = daemon.repos.subAgents.list({ projectId: project.id, includeArchived: false }).length;
    expect(reused.ok).toBe(true);
    expect(reused.reusedExistingSlot).toBe(true);
    expect(reused.slotDecision).toBe("reuse_idle_slot");
    expect(reused.subAgentId).toBe(firstId);
    expect(afterCount).toBe(beforeCount); // ZERO duplicate Worker created!

    // Explicit forceNewSlot: true bypasses idle reuse when a deliberate parallel preview branch is needed
    daemon.repos.subAgents.update(firstId, { status: "waiting", diffAdd: 0, diffDel: 0 });
    const forced = await bridge.spawnSubAgent({
      projectId: project.id,
      roleId: "WORKER",
      taskTitle: "独立长分支预览",
      checklist: ["预览分支"],
      forceNewSlot: true,
    });
    expect(forced.ok).toBe(true);
    expect(forced.reusedExistingSlot).toBe(false);
    expect(forced.slotDecision).toBe("spawn_parallel");
    expect(forced.subAgentId).not.toBe(firstId);
  }, 45_000);

  test("T124.4: Pillar 3 enforces unified model & global concurrency hard gate across spawn AND send wake (without blocking steer)", async () => {
    const env = await boot();
    const { daemon } = env;
    const repoDir = await createTestGitRepo(env.tempRoot, "concurrency-gate-repo");
    const { project } = await callRpc(env, "project.create", {
      name: "ConcurrencyGateProj",
      rootPath: repoDir,
    });
    const bridge = await loadBridge(env);

    // Create a custom role with NO fallbackModel so model saturation cannot downgrade silently
    const soloRole = await callRpc(env, "roleProfile.create", {
      code: "SOLO-OPUS",
      name: "无备选专岗",
      isolationMode: "direct",
      primaryModel: { cli: "antigravity", modelId: "solo-limited-model", thinking: "high" },
      fallbackModel: null,
    });
    // Also disable other CLIs or rely on project default having same model so enabledDefault can't downgrade
    await callRpc(env, "project.update", {
      projectId: project.id,
      modelConfig: { cli: "antigravity", modelId: "solo-limited-model", thinking: "high" },
    });
    await callRpc(env, "settings.update", {
      defaultCliDriver: "antigravity",
      providerConfigs: {
        claude: { enabled: false },
        codex: { enabled: false },
        opencode: { enabled: false },
        antigravity: { enabled: true, defaultModelId: "solo-limited-model", defaultThinking: "high" },
      },
      orchestrationSettings: {
        modelConcurrencyLimits: { "solo-limited-model": 1 },
        maxGlobalConcurrentWorkers: null,
      },
    });

    // Spawn #1 -> allowed, mark running (active = 1/1)
    const w1 = await daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: soloRole.profile.id,
      code: "SOLO-1",
      taskTitle: "运行中槽位 1",
      checklist: ["任务 1"],
      autoStart: false,
    });
    daemon.repos.subAgents.update(w1.id, { status: "running" });

    // Create standby waiting slot #2 bound to the same saturated model
    const w2 = await daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: soloRole.profile.id,
      code: "SOLO-2",
      taskTitle: "空闲槽位 2",
      autoStart: false,
    });
    expect(w2.status).toBe("waiting");

    // 1. Spawn #3 on saturated model with no non-saturated fallback -> HARD BLOCKED!
    await expect(
      bridge.spawnSubAgent({
        projectId: project.id,
        roleId: soloRole.profile.id,
        code: "SOLO-3",
        taskTitle: "超限新派单",
        checklist: ["任务 3"],
        forceNewSlot: true,
      }),
    ).rejects.toMatchObject({
      details: {
        code: "CONCURRENCY_LIMIT_EXCEEDED",
        violation: "model_concurrency_limit",
        path: "spawn",
        modelId: "solo-limited-model",
      },
    });

    // 2. Waking idle waiting slot w2 via anna_send_to_worker while w1 is running -> HARD BLOCKED (send_wake)!
    await expect(
      bridge.sendToSubAgent({
        subAgentId: w2.id,
        projectId: project.id,
        instruction: "尝试绕过 spawn 唤醒空闲槽位",
        checklist: ["唤醒任务"],
        freshSession: true,
      }),
    ).rejects.toMatchObject({
      details: {
        code: "CONCURRENCY_LIMIT_EXCEEDED",
        violation: "model_concurrency_limit",
        path: "send_wake",
        subAgentId: w2.id,
      },
    });

    // 3. Steering/sending to ALREADY-running w1 -> ALLOWED (does not increase concurrency!)
    const steerOk = await bridge.sendToSubAgent({
      subAgentId: w1.id,
      projectId: project.id,
      instruction: "继续推进当前运行中任务",
      mode: "auto",
    });
    expect(steerOk.ok).toBe(true);

    // 4. Global concurrency cap (`maxGlobalConcurrentWorkers: 1`) blocks waking ANY idle worker across models
    const updatedSettings = await callRpc(env, "settings.update", {
      orchestrationSettings: {
        modelConcurrencyLimits: {},
        maxGlobalConcurrentWorkers: 1,
      },
    });
    expect(updatedSettings.settings.orchestrationSettings?.maxGlobalConcurrentWorkers).toBe(1);

    // Mark w1 running again (in case fixture finished)
    daemon.repos.subAgents.update(w1.id, { status: "running" });

    await expect(
      bridge.sendToSubAgent({
        subAgentId: w2.id,
        projectId: project.id,
        instruction: "全局并发超限唤醒",
        checklist: ["任务"],
        freshSession: true,
      }),
    ).rejects.toMatchObject({
      details: {
        code: "CONCURRENCY_LIMIT_EXCEEDED",
        violation: "global_concurrency_limit",
        path: "send_wake",
        limit: 1,
      },
    });

    // Release w1 to waiting -> now waking w2 succeeds!
    daemon.repos.subAgents.update(w1.id, { status: "waiting" });
    const wakeOk = await bridge.sendToSubAgent({
      subAgentId: w2.id,
      projectId: project.id,
      instruction: "槽位已空出，现在唤醒",
      checklist: ["恢复执行"],
      freshSession: true,
    });
    expect(wakeOk.ok).toBe(true);
  }, 45_000);

  test("T124.5: Pillar 4 enforces Mode A release confirmation hard lock (decision card / userConfirmed / Mode B / rpc_owner)", async () => {
    const env = await boot();
    const { daemon } = env;
    const repoDir = await createTestGitRepo(env.tempRoot, "release-lock-repo");
    const { project } = await callRpc(env, "project.create", {
      name: "ReleaseLockProj",
      rootPath: repoDir,
    });
    const projRec = daemon.repos.projects.getById(project.id)!;
    const policy = new OrchestrationPolicy(daemon.repos);
    const bridge = await loadBridge(env);

    // Stage 1 merged card + artifact so confirmRelease has valid release work
    const sa = await daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      code: "W-REL",
      taskTitle: "发版前改动",
      checklist: ["核心改动"],
      autoStart: false,
    });
    writeFileSync(join(sa.worktreePath, "app.ts"), "export const v = 1;\n", "utf8");
    await execGit(sa.worktreePath, ["add", "."]);
    await execGit(sa.worktreePath, ["commit", "-m", "feat: ready for release"]);
    await daemon.mergePipeline.executeMerge(sa.id, { skipVerify: true, keepWarm: true });
    const artifactPath = join(repoDir, "bundle.zip");
    writeFileSync(artifactPath, "release-artifact-v1", "utf8");

    // 1. Mode A (default: batch_on_release): unconfirmed MCP confirm -> HARD BLOCKED!
    await expect(
      bridge.manageRelease({
        action: "confirm",
        projectId: project.id,
        artifactPaths: [artifactPath],
      }),
    ).rejects.toMatchObject({
      details: {
        code: "RELEASE_CONFIRMATION_REQUIRED",
        violation: "mode_a_release_unconfirmed",
        releaseMode: "batch_on_release",
      },
    });
    // Zero release rows were created!
    expect(daemon.repos.releases.list({ projectId: project.id })).toHaveLength(0);

    // 2. Pending decision card CANNOT unlock Mode A confirm
    const pendingCard = daemon.repos.decisions.create({
      seqId: 101,
      projectId: project.id,
      sourceKind: "mcp_ask",
      category: "release",
      riskLevel: "high",
      kicker: "RELEASE",
      title: "确认正式发版",
      description: "确认打包核销 R-001",
      options: [
        { id: "approve", label: "确认发版", sub: "执行正式打包" },
        { id: "reject", label: "暂不发版", sub: "取消" },
      ],
    });
    expect(() =>
      policy.evaluateReleaseConfirm({
        project: projRec,
        caller: "mcp",
        approvedDecisionId: pendingCard.id,
      }),
    ).toThrow(/尚未获得用户批准/);

    // 3. Rejected decision card CANNOT unlock Mode A confirm
    await daemon.decisionGate.resolveDecision({
      decisionId: pendingCard.id,
      optionId: "reject",
      resolvedFromChannel: "anna",
      callerRole: "local_owner",
      skipAnnaWake: true,
    });
    expect(() =>
      policy.evaluateReleaseConfirm({
        project: projRec,
        caller: "mcp",
        approvedDecisionId: pendingCard.id,
      }),
    ).toThrow(/已被用户拒绝/);

    // 4. Resolved & user-approved decision card UNLOCKS Mode A confirm end-to-end with audit trail!
    const approvedCard = daemon.repos.decisions.create({
      seqId: 102,
      projectId: project.id,
      sourceKind: "mcp_ask",
      category: "release",
      riskLevel: "high",
      kicker: "RELEASE",
      title: "确认正式发版 R-001",
      description: "用户批准发版",
      options: [
        { id: "approve", label: "确认发版", sub: "执行正式打包" },
        { id: "reject", label: "暂不发版", sub: "取消" },
      ],
    });
    await daemon.decisionGate.resolveDecision({
      decisionId: approvedCard.id,
      optionId: "approve",
      resolvedFromChannel: "anna",
      callerRole: "local_owner",
      skipAnnaWake: true,
    });
    const confirmedRes = (await bridge.manageRelease({
      action: "confirm",
      projectId: project.id,
      artifactPaths: [artifactPath],
      approvedDecisionId: approvedCard.id,
      confirmationNote: "Decision card approved by owner",
    })) as {
      release: { code: string; status: string };
      releaseConfirmationAudit: { releaseMode: string; source: string; approvedDecisionId?: string };
    };
    expect(confirmedRes.release.code).toBe("R-001");
    expect(confirmedRes.release.status).toBe("released");
    expect(confirmedRes.releaseConfirmationAudit.releaseMode).toBe("batch_on_release");
    expect(confirmedRes.releaseConfirmationAudit.source).toBe("decision_card");
    expect(confirmedRes.releaseConfirmationAudit.approvedDecisionId).toBe(approvedCard.id);

    // 5. Manual UI RPC (`caller: "rpc_owner"`) and Mode B (`auto_on_merge`) pass cleanly
    const rpcAudit = policy.evaluateReleaseConfirm({ project: projRec, caller: "rpc_owner" });
    expect(rpcAudit.source).toBe("rpc_owner");

    await callRpc(env, "settings.update", {
      orchestrationSettings: { releaseMode: "auto_on_merge" },
    });
    const modeBAudit = policy.evaluateReleaseConfirm({ project: projRec, caller: "mcp" });
    expect(modeBAudit.releaseMode).toBe("auto_on_merge");
    expect(modeBAudit.source).toBe("auto_on_merge");
  }, 45_000);

  test("T124.6: Pillar 5 refines dispatch prompt contract (goal + acceptance criteria + scope; no hardcoded line numbers)", async () => {
    const env = await boot();
    const { daemon } = env;
    const repoDir = await createTestGitRepo(env.tempRoot, "prompt-contract-repo");
    const { project } = await callRpc(env, "project.create", {
      name: "PromptContractProj",
      rootPath: repoDir,
    });
    const projRec = daemon.repos.projects.getById(project.id)!;

    // 1. Global ANNA prompt states clean dispatch contract & OrchestrationPolicy hard gates
    const annaPrompt = buildAnnaGlobalSystemPrompt({ globalMemory: [] });
    expect(annaPrompt).toContain("OrchestrationPolicy");
    expect(annaPrompt).toContain("严禁替 Worker 硬编码具体行号改法");
    expect(annaPrompt).toContain("目录边界");
    expect(annaPrompt).toContain("userConfirmed: true");

    // 2. Round dispatch prompt surfaces explicit directory boundary when scoped, omits wildcard ["**"]
    const scopedRound = buildWorkerRoundDispatchPrompt({
      cardCode: "C-189",
      taskTitle: "重构编排策略层",
      goalSummary: "抽离统一 OrchestrationPolicy",
      allowedPaths: ["packages/daemon/**", "packages/shared/**"],
      specMd: "完成策略层抽离与回归单测",
    });
    expect(scopedRound).toContain('目录边界：["packages/daemon/**","packages/shared/**"]');
    expect(scopedRound).toContain("### 验收标准与执行约束");

    const openRound = buildWorkerRoundDispatchPrompt({
      cardCode: "C-190",
      taskTitle: "开放目录任务",
      allowedPaths: ["**"],
    });
    expect(openRound).not.toContain("目录边界：");

    // 3. Worker system prompt reinforces autonomous investigation contract & remains byte-stable
    const sa = await daemon.lifecycleService.spawnSubAgent({
      projectId: project.id,
      roleId: "WORKER",
      taskTitle: "自主排查测试",
      autoStart: false,
    });
    const workerSys1 = buildSubAgentSystemPrompt({ project: projRec, subAgent: sa, globalMemory: [] });
    const workerSys2 = buildSubAgentSystemPrompt({ project: projRec, subAgent: sa, globalMemory: [] });
    expect(workerSys1).toBe(workerSys2);
    expect(workerSys1).toContain("自主排查契约");
    expect(workerSys1).toContain("不依赖上游提供逐行改法");
  }, 30_000);
});
