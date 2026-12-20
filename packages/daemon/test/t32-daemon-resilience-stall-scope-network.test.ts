import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  detectNetworkDisconnectFromError,
  detectNetworkDisconnectFromTurnResult,
  NetworkRecoveryManager,
  type InterruptedSessionRecord,
  type NetworkSystemNotice,
} from "../src/orchestrator/network-recovery.ts";
import {
  detectParallelScopeOverlaps,
  evaluateScopeFence,
  normalizeScopePattern,
} from "../src/worktree/scope-fence.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

describe("T32: Daemon Resilience — Non-blocking Stall, Soft ScopeFence & Network Recovery (#17)", () => {
  // ==========================================================================
  // 1. StallDetector: non-blocking read-only stallCount, zero DecisionCards
  // ==========================================================================
  test("T32.1: StallDetector tracks read-only stallCount without forcing stalled status or creating DecisionCards", async () => {
    const env = await createTestDaemon({
      fixtureHandler: async () => ({
        text: "Checked tests, no code edits needed this turn.",
        externalSid: "sid-stall-1",
        costUsd: 0,
        exitCode: 0,
        aborted: false,
      }),
    });

    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "StallRepo");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "StallRepo",
        rootPath: repoDir,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Run checks without diff",
        cliDriver: "claude",
      });

      // Record 5 consecutive turns with the exact same diff hash
      const r1 = env.daemon.stallDetector.recordTurnDiffHash(subAgent.id, "hash-aaa");
      const r2 = env.daemon.stallDetector.recordTurnDiffHash(subAgent.id, "hash-aaa");
      const r3 = env.daemon.stallDetector.recordTurnDiffHash(subAgent.id, "hash-aaa");
      const r4 = env.daemon.stallDetector.recordTurnDiffHash(subAgent.id, "hash-aaa");
      const r5 = env.daemon.stallDetector.recordTurnDiffHash(subAgent.id, "hash-aaa");

      expect(r1).toEqual({ stalled: false, stallCount: 0, advisory: false });
      expect(r2).toEqual({ stalled: false, stallCount: 1, advisory: false });
      expect(r3).toEqual({ stalled: false, stallCount: 2, advisory: false });
      expect(r4).toEqual({ stalled: false, stallCount: 3, advisory: true });
      expect(r5).toEqual({ stalled: false, stallCount: 4, advisory: true });

      const after = env.daemon.repos.subAgents.getById(subAgent.id)!;
      expect(after.stallCount).toBe(4);
      expect(after.status).not.toBe("stalled");

      // Zero blocking stall_alert DecisionCards created and zero stall decision noise written to project memory
      expect(env.daemon.repos.decisions.listPending(project.id)).toEqual([]);
      expect(
        env.daemon.repos.memory
          .listProjectActive(project.id)
          .filter((m) => m.category === "decision"),
      ).toEqual([]);

      // Diff change resets stallCount back to 0
      const reset = env.daemon.stallDetector.recordTurnDiffHash(subAgent.id, "hash-bbb");
      expect(reset).toEqual({ stalled: false, stallCount: 0, advisory: false });
      expect(env.daemon.repos.subAgents.getById(subAgent.id)!.stallCount).toBe(0);

      // End-to-end: 4 consecutive no-diff turns via runSubAgentTurn never raise stall DecisionCards
      for (let i = 0; i < 4; i++) {
        await env.daemon.commandBus.runSubAgentTurn({
          subAgentId: subAgent.id,
          prompt: `Run check #${i + 1}`,
        });
        await waitUntil(() => {
          const hist = env.daemon.repos.messages.listHistory({
            channel: "sub_agent",
            subAgentId: subAgent.id,
            limit: 50,
          }).messages;
          return (
            hist.filter((m) => m.senderKind === "worker").length >= i + 1 &&
            !env.daemon.commandBus.isConversationBusy(`subagent:${subAgent.id}`)
          );
        });
      }

      const finalSa = env.daemon.repos.subAgents.getById(subAgent.id)!;
      expect(finalSa.status).toBe("waiting");
      expect(finalSa.stallCount).toBe(0);
      expect(env.daemon.repos.decisions.listPending(project.id)).toEqual([]);

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);

  // ==========================================================================
  // 2. ScopeFence: dir/ matching, soft advisory handoff & merge, addAllowedPaths
  // ==========================================================================
  test("T32.2: ScopeFence expands trailing-slash dir/ prefixes to dir/** cleanly", () => {
    expect(normalizeScopePattern("apps/desktop/src/components/")).toBe("apps/desktop/src/components/**");
    expect(normalizeScopePattern("./apps\\desktop\\src\\components\\")).toBe("apps/desktop/src/components/**");

    const violations = evaluateScopeFence(
      [
        "apps/desktop/src/components/TopBar.tsx",
        "apps/desktop/src/components/nested/BriefingBoard.tsx",
        "packages/daemon/src/index.ts",
      ],
      ["apps/desktop/src/components/"],
    );
    expect(violations).toEqual(["packages/daemon/src/index.ts"]);

    const overlaps = detectParallelScopeOverlaps([
      { stepCode: "S1", allowedPaths: ["apps/desktop/src/components/"], dependsOn: [] },
      { stepCode: "S2", allowedPaths: ["apps/desktop/src/components/**"], dependsOn: [] },
    ]);
    expect(overlaps.length).toBe(1);
    expect(overlaps[0]?.sharedPatterns).toEqual(["apps/desktop/src/components/**"]);
  });

  test("T32.3: ScopeFence is soft advisory on handoff & merge, and anna_send_to_subagent supports addAllowedPaths", async () => {
    const env = await createTestDaemon({
      fixtureHandler: async (req) => ({
        text: `done: ${req.prompt.slice(0, 40)}`,
        externalSid: req.externalSid ?? "sid-scope-1",
        costUsd: 0,
        exitCode: 0,
        aborted: false,
      }),
    });

    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "SoftFenceRepo", {
        "src/app.ts": "export const v = 1;\n",
      });
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "SoftFenceRepo",
        rootPath: repoDir,
      });

      const planRes = env.daemon.planService.upsertPlan({
        projectId: project.id,
        title: "Soft Fence Plan",
        goalPrompt: "Verify soft fence",
        steps: [
          {
            stepCode: "STEP-1",
            title: "Edit src and docs",
            specMd: "Update files",
            preferredCli: "claude",
            allowedPaths: ["src/"],
          },
          {
            stepCode: "STEP-2",
            title: "Downstream step",
            specMd: "Review",
            preferredCli: "claude",
            dependsOn: ["STEP-1"],
            allowedPaths: ["**"],
          },
        ],
      });

      const subAgent = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        planStepId: planRes.steps[0]!.id,
        taskTitle: "Edit src and docs",
        checklist: ["Edit src and docs"],
        cliDriver: "claude",
        allowedPaths: ["src/"],
        autoStart: false,
      });

      // Write an in-scope file under `src/` AND an out-of-scope file under `docs/`
      writeFileSync(join(subAgent.worktreePath, "src", "app.ts"), "export const v = 2;\n", "utf8");
      mkdirSync(join(subAgent.worktreePath, "docs"), { recursive: true });
      writeFileSync(join(subAgent.worktreePath, "docs", "notes.md"), "# Notes\n", "utf8");

      // 1. submitSubAgentHandoff: computes scopeViolations for `docs/notes.md`, does NOT flag `src/app.ts`,
      //    and STILL accepts into `review` and unlocks STEP-2!
      const handoff = await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: subAgent.id,
        summaryMd: "Updated src/app.ts and docs/notes.md",
        changedFiles: ["src/app.ts", "docs/notes.md"],
        verifyPassed: true,
      });
      expect(handoff.accepted).toBe(true);
      expect(handoff.status).toBe("review");
      expect(handoff.scopeViolations).toEqual(["docs/notes.md"]);
      expect(handoff.unlockedStepIds).toEqual([planRes.steps[1]!.id]);

      // 2. Call real MCP tool `anna_send_to_subagent` with `addAllowedPaths: ["docs/"]`
      const captainSession = env.daemon.mcpGateway.issueSessionToken({
        roleScope: "captain",
        projectId: project.id,
      });
      const mcpRes = await fetch(`${env.httpUrl}/mcp?st=${captainSession.token}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 42,
          method: "tools/call",
          params: {
            name: "anna_send_to_subagent",
            arguments: {
              subAgentId: subAgent.id,
              instruction: "把 docs/ 也纳入建议路径并补充说明",
              addAllowedPaths: ["docs/"],
            },
          },
        }),
      });
      expect(mcpRes.status).toBe(200);
      await waitUntil(() => {
        const cur = env.daemon.repos.subAgents.getById(subAgent.id);
        return Boolean(cur && cur.allowedPaths.includes("docs/"));
      });
      const expanded = env.daemon.repos.subAgents.getById(subAgent.id)!;
      expect(expanded.allowedPaths).toEqual(["src/", "docs/"]);
      expect(expanded.scopeViolations).toEqual([]);

      // Wait for the dispatched follow-up turn to settle before merging
      await waitUntil(() => !env.daemon.commandBus.isConversationBusy(`subagent:${subAgent.id}`));

      // 3. Even if another out-of-scope file is added, MergePipeline Step 1 does NOT block merge!
      writeFileSync(join(subAgent.worktreePath, "extra-outside.txt"), "soft advisory ok\n", "utf8");
      const diffBeforeMerge = await env.daemon.diffService.computeDiff(subAgent.id);
      expect(diffBeforeMerge.scopeViolations).toEqual(["extra-outside.txt"]);

      const mergeRes = await env.daemon.mergePipeline.executeMerge(subAgent.id);
      expect(mergeRes.merged).toBe(true);
      expect(mergeRes.mergedCommit).toBeTruthy();
      expect(existsSync(join(repoDir, "extra-outside.txt"))).toBe(true);
      expect(readFileSync(join(repoDir, "docs", "notes.md"), "utf8")).toContain("# Notes");

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 25_000);

  // ==========================================================================
  // 3. NetworkRecoveryManager (#17): detection, registration, auto-resume, cap
  // ==========================================================================
  test("T32.4: Network disconnect detection catches thrown errors & CLI text while ignoring normal replies", () => {
    expect(detectNetworkDisconnectFromError(new Error("fetch failed"))).toContain("fetch failed");
    expect(detectNetworkDisconnectFromError(new Error("read ECONNRESET"))).toContain("ECONNRESET");
    expect(detectNetworkDisconnectFromError(new Error("connect ETIMEDOUT 1.2.3.4:443"))).toContain("ETIMEDOUT");
    expect(detectNetworkDisconnectFromError(new Error("getaddrinfo ENOTFOUND api.example.com"))).toContain("ENOTFOUND");
    expect(detectNetworkDisconnectFromError(new Error("socket hang up"))).toContain("socket hang up");
    expect(
      detectNetworkDisconnectFromError(new Error("Request failed", { cause: { code: "ECONNRESET" } })),
    ).toContain("ECONNRESET");
    expect(detectNetworkDisconnectFromError(new Error("SyntaxError: unexpected token"))).toBeNull();

    // CLI pure network disconnect output even with exitCode 0
    expect(
      detectNetworkDisconnectFromTurnResult({
        text: "There was a network issue connecting to the server. Please try again.",
        exitCode: 0,
        aborted: false,
      }),
    ).toContain("network issue connecting to the server");

    // Non-zero exit with network error
    expect(
      detectNetworkDisconnectFromTurnResult({
        text: "API call failed: socket hang up",
        exitCode: 1,
        aborted: false,
      }),
    ).toContain("socket hang up");

    // Aborted turn is never treated as network disconnect
    expect(
      detectNetworkDisconnectFromTurnResult({
        text: "fetch failed",
        exitCode: 1,
        aborted: true,
      }),
    ).toBeNull();

    // Normal engineering reply discussing ECONNRESET in markdown/code must NOT false-positive
    expect(
      detectNetworkDisconnectFromTurnResult({
        text: "## Network Handler\nImplemented retry for `ECONNRESET` and `fetch failed`:\n```ts\nif (err.code === 'ECONNRESET') retry();\n```",
        exitCode: 0,
        aborted: false,
      }),
    ).toBeNull();
  });

  test("T32.5: NetworkRecoveryManager probes with backoff, resumes all sessions, and stops at maxRetries", async () => {
    let online = false;
    let probeCalls = 0;
    const notices: NetworkSystemNotice[] = [];
    const resumed: Array<{ record: InterruptedSessionRecord; prompt: string }> = [];

    const mgr = new NetworkRecoveryManager({
      maxRetries: 3,
      maxProbeAttempts: 5,
      probeBackoffMs: [10, 10, 10],
      probe: async () => {
        probeCalls += 1;
        return online;
      },
      onNotifySystemMessage: (n) => notices.push(n),
      onResumeSession: (record, prompt) => {
        resumed.push({ record, prompt });
      },
    });

    try {
      // Register two interrupted sessions
      const r1 = mgr.recordInterruption({
        conversationKey: "anna:global",
        channel: "anna",
        projectId: null,
        subAgentId: null,
        externalSid: "sid-anna-1",
        worktreePath: null,
        originalPrompt: "汇总所有项目进度",
        errorReason: "ECONNRESET",
      });
      const r2 = mgr.recordInterruption({
        conversationKey: "subagent:sa-1",
        channel: "sub_agent",
        projectId: "proj-1",
        subAgentId: "sa-1",
        externalSid: "sid-sa-1",
        worktreePath: "E:/repo/.worktrees/wt-1",
        originalPrompt: "完成接口单测",
        errorReason: "fetch failed",
      });
      expect(r1.scheduled).toBe(true);
      expect(r2.scheduled).toBe(true);
      expect(mgr.listPendingSessions().length).toBe(2);

      // Probe while offline -> stays pending
      expect(await mgr.runProbeOnce()).toBe(false);
      expect(resumed.length).toBe(0);
      expect(mgr.listPendingSessions().length).toBe(2);

      // Flip network online -> both resume in-place preserving sid & worktreePath!
      online = true;
      expect(await mgr.runProbeOnce()).toBe(true);
      expect(probeCalls).toBeGreaterThanOrEqual(2);
      expect(resumed.length).toBe(2);
      expect(resumed[0]?.record.externalSid).toBe("sid-anna-1");
      expect(resumed[1]?.record.externalSid).toBe("sid-sa-1");
      expect(resumed[1]?.record.worktreePath).toBe("E:/repo/.worktrees/wt-1");
      expect(resumed[1]?.prompt).toContain("完成接口单测");
      expect(mgr.listPendingSessions().length).toBe(0);

      // Simulate repeated disconnect on sa-1 until maxRetries (3) is exhausted
      // Attempt 1 already happened above; now trigger attempts 2 & 3
      for (let attempt = 2; attempt <= 3; attempt++) {
        const rec = mgr.recordInterruption({
          conversationKey: "subagent:sa-1",
          channel: "sub_agent",
          projectId: "proj-1",
          subAgentId: "sa-1",
          externalSid: "sid-sa-1",
          worktreePath: "E:/repo/.worktrees/wt-1",
          originalPrompt: "完成接口单测",
          errorReason: "ETIMEDOUT",
        });
        expect(rec.scheduled).toBe(true);
        expect(await mgr.runProbeOnce()).toBe(true);
      }
      expect(mgr.getAttemptCount("subagent:sa-1")).toBe(3);

      // 4th interruption exceeds maxRetries -> NOT scheduled, marked exhausted!
      const exhausted = mgr.recordInterruption({
        conversationKey: "subagent:sa-1",
        channel: "sub_agent",
        projectId: "proj-1",
        subAgentId: "sa-1",
        externalSid: "sid-sa-1",
        worktreePath: "E:/repo/.worktrees/wt-1",
        originalPrompt: "完成接口单测",
        errorReason: "socket hang up",
      });
      expect(exhausted.scheduled).toBe(false);
      expect(exhausted.exhausted).toBe(true);
      expect(exhausted.attempts).toBe(3);
      expect(mgr.listPendingSessions().length).toBe(0);
      expect(notices.some((n) => n.contentMd.includes("已达到自动续跑上限"))).toBe(true);
    } finally {
      mgr.stop();
    }

    // Regression: automatic timer-driven multi-probe backoff continues probing after offline failures
    let timerProbes = 0;
    let timerResumed = 0;
    const timerMgr = new NetworkRecoveryManager({
      maxRetries: 3,
      maxProbeAttempts: 5,
      probeBackoffMs: [15, 15, 15],
      probe: async () => {
        timerProbes += 1;
        return timerProbes >= 3; // offline on probes 1 & 2, online on probe 3
      },
      onResumeSession: () => {
        timerResumed += 1;
      },
    });
    try {
      timerMgr.recordInterruption({
        conversationKey: "anna:global",
        channel: "anna",
        projectId: null,
        subAgentId: null,
        externalSid: "sid-timer-1",
        worktreePath: null,
        originalPrompt: "timer backoff test",
        errorReason: "ECONNRESET",
      });
      await waitUntil(() => timerResumed === 1, 2_000);
      expect(timerProbes).toBeGreaterThanOrEqual(3);
    } finally {
      timerMgr.stop();
    }
  });

  test("T32.6: End-to-end daemon auto-recovery preserves sub-agent worktree/session & resumes ANNA, Captain, and Worker", async () => {
    let online = false;
    const callCounts = { anna: 0, captain: 0, worker: 0 };
    const seenWorkerSids: Array<string | null | undefined> = [];
    const seenWorkerCwds: string[] = [];

    const env = await createTestDaemon({
      networkRecoveryOptions: {
        maxRetries: 3,
        maxProbeAttempts: 100,
        probeBackoffMs: [60, 60, 60],
        probe: async () => online,
      },
      fixtureHandler: async (req) => {
        const role = req.env.ANNA_ROLE;
        if (role === "global") {
          callCounts.anna += 1;
          if (callCounts.anna === 1) {
            // Simulate CLI emitting pure network disconnect text with exitCode 0
            return {
              text: "There was a network issue connecting to the server. Please try again.",
              externalSid: "sid-anna-keep",
              costUsd: 0,
              exitCode: 0,
              aborted: false,
            };
          }
          return {
            text: "ANNA 已原位续跑完成",
            externalSid: req.externalSid ?? "sid-anna-keep",
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        }

        if (role === "captain") {
          callCounts.captain += 1;
          if (callCounts.captain === 1) {
            throw new Error("fetch failed: ECONNRESET");
          }
          return {
            text: "项目主控已原位续跑完成",
            externalSid: req.externalSid ?? "sid-cap-keep",
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        }

        // Sub-agent turn
        callCounts.worker += 1;
        seenWorkerSids.push(req.externalSid);
        seenWorkerCwds.push(req.cwd);
        if (callCounts.worker === 1) {
          // Sub-agent writes WIP code before upstream disconnects!
          writeFileSync(join(req.cwd, "wip-feature.ts"), "export const partial = 42;\n", "utf8");
          throw new Error("socket hang up");
        }
        // On auto-resume, WIP file MUST still exist (never reset!) and worker completes it
        const existingWip = readFileSync(join(req.cwd, "wip-feature.ts"), "utf8");
        writeFileSync(join(req.cwd, "wip-feature.ts"), `${existingWip}export const resumed = true;\n`, "utf8");
        return {
          text: "子代理已原位续跑完成",
          externalSid: req.externalSid ?? "sid-worker-keep",
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      },
    });

    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "NetRecoveryRepo");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "NetRecoveryRepo",
        rootPath: repoDir,
      });
      // Seed an existing externalSid on captain & worker to verify session preservation
      env.daemon.repos.projects.update(project.id, {
        orchestratorExternalSid: "sid-cap-keep",
        orchestratorExternalSidCli: project.orchestratorCli,
      });

      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Network resilient worker",
        cliDriver: "claude",
      });
      env.daemon.repos.subAgents.update(subAgent.id, { externalSid: "sid-worker-keep" });

      // Trigger turns on both two-tier channels (ANNA global + Worker) while network is down
      await client.call("chat.send", { channel: "anna", text: "检查全局状态" });
      await client.call("chat.send", {
        channel: "sub_agent",
        projectId: project.id,
        subAgentId: subAgent.id,
        text: "实现 wip-feature.ts",
      });

      // Wait until both interrupted sessions are recorded in memory
      await waitUntil(() => env.daemon.networkRecovery.listPendingSessions().length === 2, 5_000);

      // Verify sub-agent state during outage: WIP preserved, NOT failed, stallCount = 0, 0 decision cards
      const duringOutage = env.daemon.repos.subAgents.getById(subAgent.id)!;
      expect(duringOutage.status).toBe("waiting");
      expect(duringOutage.stallCount).toBe(0);
      expect(duringOutage.externalSid).toBe("sid-worker-keep");
      expect(readFileSync(join(subAgent.worktreePath, "wip-feature.ts"), "utf8")).toContain("partial = 42");
      expect(env.daemon.repos.decisions.listPending(project.id)).toEqual([]);

      // Verify gentle interruption notices were broadcast to conversations
      const workerMsgsBefore = env.daemon.repos.messages.listHistory({
        channel: "sub_agent",
        subAgentId: subAgent.id,
        limit: 20,
      }).messages;
      expect(workerMsgsBefore.some((m) => m.senderKind === "system" && m.contentMd.includes("检测到网络中断"))).toBe(true);

      // Bring network back online -> probe detects recovery & auto-resumes both sessions!
      online = true;

      await waitUntil(
        () => callCounts.anna >= 2 && callCounts.worker >= 2,
        5_000,
      );

      await waitUntil(() => {
        const aMsgs = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 20 }).messages;
        const wMsgs = env.daemon.repos.messages.listHistory({ channel: "sub_agent", subAgentId: subAgent.id, limit: 20 }).messages;
        return (
          aMsgs.some((m) => m.contentMd.includes("ANNA 已原位续跑完成")) &&
          wMsgs.some((m) => m.contentMd.includes("子代理已原位续跑完成"))
        );
      }, 5_000);

      // Verify original sessionId and original worktreePath were preserved across recovery
      expect(seenWorkerSids).toEqual(["sid-worker-keep", "sid-worker-keep"]);
      expect(seenWorkerCwds).toEqual([subAgent.worktreePath, subAgent.worktreePath]);

      // Verify WIP code was never reset and resumed work appended to it
      const finalFile = readFileSync(join(subAgent.worktreePath, "wip-feature.ts"), "utf8");
      expect(finalFile).toContain("partial = 42");
      expect(finalFile).toContain("resumed = true");

      // Verify "网络已恢复，已自动续跑" notice was emitted
      const annaMsgs = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 20 }).messages;
      expect(annaMsgs.some((m) => m.senderKind === "system" && m.contentMd.includes("网络已恢复，已自动续跑"))).toBe(true);

      // Healthy completion reset retry attempts back to 0
      expect(env.daemon.networkRecovery.getAttemptCount("anna:global")).toBe(0);
      expect(env.daemon.networkRecovery.getAttemptCount(`subagent:${subAgent.id}`)).toBe(0);

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 25_000);
});
