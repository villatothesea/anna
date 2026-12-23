import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { AnnaDaemon } from "../src/daemon.ts";
import { ContractFixtureCliDriver } from "../src/harness/driver-factory.ts";
import {
  buildAnnaGlobalStateUpdate,
  buildAnnaGlobalSystemPrompt,
  buildSubAgentSpecPrompt,
} from "../src/harness/prompt-builder.ts";
import { createTempDir, createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

async function callMcpTool(
  httpUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; text: string; json: Record<string, unknown> | null }> {
  const res = await fetch(`${httpUrl}/mcp?st=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Date.now(),
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    result?: { isError?: boolean; content?: Array<{ text?: string }> };
  };
  const text = body.result?.content?.[0]?.text ?? "";
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = null;
  }
  return { isError: Boolean(body.result?.isError), text, json };
}

describe("T48: Two-Tier Architecture Phase 2 — ANNA Direct-Control MCP, Anti-Bloat Prompts, 3-Tier Auto-Wake & Project Redirect", () => {
  test("P2-E2E: ANNA spawn_worker -> Worker submit_handoff -> Busy-Safe anna:global queue (no steer!) -> idle drain -> anti-bloat inspect_worker -> trigger_merge -> status=ok & checklist all done", async () => {
    let releaseBusyAnna: (() => void) | null = null;
    let annaAborted = false;
    const annaPrompts: string[] = [];
    let workerSubmitted = false;
    let envRef: Awaited<ReturnType<typeof createTestDaemon>> | null = null;

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        if (req.sessionScopeKey === "anna:global") {
          annaPrompts.push(req.prompt);
          if (req.prompt.includes("[anna-busy-hold]")) {
            await new Promise<void>((resolve) => {
              releaseBusyAnna = resolve;
              req.signal?.addEventListener(
                "abort",
                () => {
                  annaAborted = true;
                  resolve();
                },
                { once: true },
              );
            });
            return {
              text: "ANNA finished user reply uninterrupted",
              externalSid: "anna-sid-1",
              costUsd: 0,
              exitCode: 0,
              aborted: annaAborted,
            };
          }
          return {
            text: "ANNA received auto-wake batch",
            externalSid: "anna-sid-1",
            costUsd: 0,
            exitCode: 0,
            aborted: false,
          };
        }

        // Worker turn: edit files inside worktree & submit handoff via MCP
        const saId = req.env.ANNA_SUB_AGENT_ID!;
        const sa = envRef!.daemon.repos.subAgents.getById(saId)!;
        // Generate a large file so we can verify anti-bloat truncation
        const bigLines = Array.from({ length: 220 }, (_, i) => `export const line_${i} = ${i};`).join("\n");
        writeFileSync(join(sa.worktreePath, "src-feature.ts"), `${bigLines}\n`, "utf8");
        writeFileSync(join(sa.worktreePath, "package.json"), `{"name":"risk-flag-test"}\n`, "utf8");

        await envRef!.daemon.lifecycleService.submitWorkerHandoff({
          subAgentId: sa.id,
          summaryMd: "Implemented src-feature.ts and updated package.json",
          changedFiles: ["src-feature.ts", "package.json"],
          verifyCommandRan: "echo ok",
          verifyPassed: true,
        });
        workerSubmitted = true;
        return {
          text: "Done and handed off.",
          externalSid: "worker-sid-1",
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      },
    });
    envRef = env;
    env.daemon.commandBus.setAutoWakeTimings({
      siblingWaitMs: 60,
      siblingMaxWaitMs: 120,
      globalDebounceMs: 40,
    });

    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "phase2-e2e-repo", {
        "README.md": "# Phase 2 E2E\n",
      });
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "Phase2E2E",
        rootPath: repoDir,
        orchestratorCli: "claude",
      });
      const annaToken = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" }).token;

      // 1. Make ANNA busy with a user turn
      await client.call("chat.send", {
        channel: "anna",
        text: "请先起草发布说明 [anna-busy-hold]",
      });
      await waitUntil(() => releaseBusyAnna !== null, 5_000);

      // 2. ANNA spawns a Worker via direct-control MCP `anna_spawn_worker` with checklist
      const spawnRes = await callMcpTool(env.httpUrl, annaToken, "anna_spawn_worker", {
        projectId: project.name, // resolved by project name!
        code: "BE-P2",
        taskTitle: "实现 Phase 2 功能模块",
        specMd: "Create src-feature.ts",
        allowedPaths: ["src-feature.ts"],
        checklist: ["创建核心功能文件", "验证并提交交接"],
      });
      expect(spawnRes.isError).toBe(false);
      expect(spawnRes.json?.ok).toBe(true);
      const subAgentId = String(spawnRes.json?.subAgentId);
      expect(subAgentId).toMatch(/^sa_/);

      // Wait for worker handoff + Level 3 enqueue into anna:global
      await waitUntil(() => workerSubmitted, 5_000);
      await waitUntil(() => env.daemon.repos.chatQueue.list("anna:global").length === 1, 5_000);

      // Verify HandoffDeliveryCard was written directly to channel="anna" with projectId & subAgentId
      const annaMsgsBeforeDrain = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 50 }).messages;
      const handoffCard = annaMsgsBeforeDrain.find(
        (m) => m.meta?.cardKind === "handoff_delivery" && m.subAgentId === subAgentId,
      );
      expect(handoffCard).toBeDefined();
      expect(handoffCard?.projectId).toBe(project.id);
      expect(handoffCard?.subAgentId).toBe(subAgentId);

      // Verify busy ANNA was NEVER interrupted by steer; queue row has mode="queue" & routedFrom="subagent_autowake"
      expect(annaAborted).toBe(false);
      const queuedRow = env.daemon.repos.chatQueue.list("anna:global")[0]!;
      expect(queuedRow.mode).toBe("queue");
      expect(queuedRow.routedFrom).toBe("subagent_autowake");
      expect(queuedRow.text).toContain("BE-P2");
      expect(queuedRow.text).toContain(project.id);

      // 3. Release ANNA -> idle -> auto-wake drains automatically into ANNA's next turn
      releaseBusyAnna!();
      await waitUntil(
        () => annaPrompts.length >= 2 && !env.daemon.commandBus.isConversationBusy("anna:global"),
        5_000,
      );
      expect(annaAborted).toBe(false);
      expect(annaPrompts[1]).toContain("[ANNA SubAgent Auto-Wake]");
      expect(annaPrompts[1]).toContain("BE-P2");

      // 4. Anti-bloat `anna_inspect_worker`: default returns diffStat + scopeViolations + riskFlags + handoffSummaryMd, NO filePatch!
      const inspectSummary = await callMcpTool(env.httpUrl, annaToken, "anna_inspect_worker", {
        subAgentId: "BE-P2", // resolved by worker code!
      });
      expect(inspectSummary.isError).toBe(false);
      expect(inspectSummary.json?.ok).toBe(true);
      expect(inspectSummary.json?.filePatch).toBeUndefined();
      expect(inspectSummary.json?.rawPatch).toBeUndefined();
      expect(inspectSummary.json?.handoffSummaryMd).toContain("Implemented src-feature.ts");
      expect(inspectSummary.json?.scopeViolations).toEqual(["package.json"]);
      expect(inspectSummary.json?.riskFlags).toEqual(
        expect.arrayContaining(["scope_violation", "dependency_or_lockfile"]),
      );
      const diffStat = inspectSummary.json?.diffStat as {
        filesChanged: number;
        insertions: number;
        files: Array<{ path: string; add: number }>;
      };
      expect(diffStat.filesChanged).toBe(2);
      expect(diffStat.insertions).toBeGreaterThanOrEqual(220);

      // 5. Targeted single-file hunk inspection with maxPatchLines cap
      const inspectFile = await callMcpTool(env.httpUrl, annaToken, "anna_inspect_worker", {
        subAgentId,
        filePath: "src-feature.ts",
        maxPatchLines: 40,
      });
      expect(inspectFile.isError).toBe(false);
      expect(typeof inspectFile.json?.filePatch).toBe("string");
      expect(inspectFile.json?.filePatchTruncated).toBe(true);
      expect(String(inspectFile.json?.filePatch)).toContain("truncated");
      expect(String(inspectFile.json?.filePatch).split("\n").length).toBeLessThanOrEqual(42);

      // 6. ANNA calls `anna_trigger_merge` -> defaults to keep_warm (status === "waiting", checklist archived as "done")
      const mergeRes = await callMcpTool(env.httpUrl, annaToken, "anna_trigger_merge", {
        subAgentId,
        skipVerify: true,
        userConfirmed: true,
      });
      expect(mergeRes.isError).toBe(false);
      expect(mergeRes.json?.ok).toBe(true);
      expect(mergeRes.json?.merged).toBe(true);
      expect(mergeRes.json?.keptWarm).toBe(true);
      expect(typeof mergeRes.json?.commitSha).toBe("string");

      const finalSa = env.daemon.repos.subAgents.getById(subAgentId)!;
      expect(finalSa.status).toBe("waiting");
      expect(finalSa.mergedCommit).toBe(mergeRes.json?.commitSha as string);
      expect(finalSa.checklist?.length).toBe(2);
      expect(finalSa.checklist?.every((c) => c.status === "done" && c.archived === true)).toBe(true);

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 25_000);

  test("P2-1: resolveTargetProject (id/name/rootPath), structured error codes, lazy anna_read_project_context & isolated project_memory", async () => {
    const env = await createTestDaemon({
      fixtureHandler: async () => ({
        text: "ok",
        externalSid: "sid-1",
        costUsd: 0,
        exitCode: 0,
        aborted: false,
      }),
    });
    try {
      const repoA = await createTestGitRepo(env.tempRoot, "proj-alpha-p2");
      const repoB = await createTestGitRepo(env.tempRoot, "proj-beta-p2");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project: projA } = await client.call("project.create", { name: "AlphaP2", rootPath: repoA });
      const { project: projB } = await client.call("project.create", { name: "BetaP2", rootPath: repoB });

      const annaToken = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" }).token;

      // 1. Update project A conventions & memory; verify strict projectId isolation
      await callMcpTool(env.httpUrl, annaToken, "anna_update_project", {
        projectId: repoA, // resolved by rootPath!
        systemPrompt: "Always use strict TypeScript and Bun test runner.",
      });
      const memA = await callMcpTool(env.httpUrl, annaToken, "anna_update_project_memory", {
        projectId: "AlphaP2",
        category: "redline",
        title: "Alpha Redline",
        content: "Alpha-only secret convention",
      });
      expect(memA.isError).toBe(false);

      // Default call does NOT auto-dump project_memory (anti-bloat; project docs live in AGENTS.md)
      const ctxADefault = await callMcpTool(env.httpUrl, annaToken, "anna_read_project_context", {
        projectId: repoA,
      });
      expect(ctxADefault.isError).toBe(false);
      expect((ctxADefault.json?.project as { workerSystemPrompt: string }).workerSystemPrompt).toContain(
        "strict TypeScript",
      );
      expect(ctxADefault.json?.memories).toBeUndefined();

      // Explicit legacy opt-in (`includeMemory: true`) preserves strict projectId isolation
      const ctxA = await callMcpTool(env.httpUrl, annaToken, "anna_read_project_context", {
        projectId: repoA,
        includeMemory: true,
      });
      expect(ctxA.isError).toBe(false);
      expect(JSON.stringify(ctxA.json?.memories)).toContain("Alpha-only secret convention");

      const ctxB = await callMcpTool(env.httpUrl, annaToken, "anna_read_project_context", {
        projectId: projB.id,
        includeMemory: true,
      });
      expect(ctxB.isError).toBe(false);
      expect(JSON.stringify(ctxB.json?.memories)).not.toContain("Alpha-only secret convention");

      // 2. PROJECT_NOT_FOUND
      const missingProj = await callMcpTool(env.httpUrl, annaToken, "anna_read_project_context", {
        projectId: "non-existent-project-xyz",
      });
      expect(missingProj.isError).toBe(true);
      expect(missingProj.json?.errorCode).toBe("PROJECT_NOT_FOUND");

      // 3. AMBIGUOUS_WORKER_CODE across two projects vs disambiguated with projectId
      const wA = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: projA.id,
        code: "SHARED-W",
        isolationMode: "direct",
        taskTitle: "Audit A",
        autoStart: false,
      });
      const wB = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: projB.id,
        code: "SHARED-W",
        isolationMode: "direct",
        taskTitle: "Audit B",
        autoStart: false,
      });

      const ambig = await callMcpTool(env.httpUrl, annaToken, "anna_inspect_worker", {
        subAgentId: "SHARED-W",
      });
      expect(ambig.isError).toBe(true);
      expect(ambig.json?.errorCode).toBe("AMBIGUOUS_WORKER_CODE");

      const disambig = await callMcpTool(env.httpUrl, annaToken, "anna_inspect_worker", {
        subAgentId: "SHARED-W",
        projectId: projB.id,
      });
      expect(disambig.isError).toBe(false);
      expect(disambig.json?.subAgentId).toBe(wB.id);

      // 4. WORKER_NOT_FOUND
      const missingWorker = await callMcpTool(env.httpUrl, annaToken, "anna_inspect_worker", {
        subAgentId: "sa_does_not_exist",
      });
      expect(missingWorker.isError).toBe(true);
      expect(missingWorker.json?.errorCode).toBe("WORKER_NOT_FOUND");

      // 5. WORKTREE_REQUIRED when calling trigger_merge on a readonly worker
      const mergeRo = await callMcpTool(env.httpUrl, annaToken, "anna_trigger_merge", {
        subAgentId: wA.id,
      });
      expect(mergeRo.isError).toBe(true);
      expect(mergeRo.json?.errorCode).toBe("WORKTREE_REQUIRED");

      // 6. INVALID_WORKER_STATE when discarding an already completed (ok) worker
      env.daemon.repos.subAgents.update(wA.id, { status: "ok" });
      const discardOk = await callMcpTool(env.httpUrl, annaToken, "anna_discard_worker", {
        subAgentId: wA.id,
      });
      expect(discardOk.isError).toBe(true);
      expect(discardOk.json?.errorCode).toBe("INVALID_WORKER_STATE");

      await client.close();
    } finally {
      await env.cleanup();
    }
  });

  test("P2-2: Static ANNA prompt, O(1) active/idle state matrix (<800 tokens), Project Conventions in Worker prompt & Distiller multi-project ledger", async () => {
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "prompt-budget-repo");
      const proj = env.daemon.repos.projects.create({
        name: "ConventionsProj",
        slug: "conventions-proj",
        rootPath: repoDir,
        defaultBranch: "main",
        integrationBranch: "main",
        color: "#88C0D0",
        logoPath: null,
        orchestratorCli: "claude",
        systemPrompt: "Strict rule: all API handlers must return { ok: boolean }.",
      });

      // 1. Static byte-identical ANNA system prompt without anna_dispatch_to_project or project internals
      const sys1 = buildAnnaGlobalSystemPrompt({ globalMemory: [], userName: "VILLA" });
      const sys2 = buildAnnaGlobalSystemPrompt({ globalMemory: [], userName: "VILLA" });
      expect(sys1).toBe(sys2);
      expect(sys1).not.toContain("anna_dispatch_to_project");
      expect(sys1).not.toContain(repoDir);
      expect(sys1).not.toContain("Strict rule: all API handlers");
      expect(sys1).toContain("anna_read_project_context");
      expect(sys1).toContain("anna_inspect_worker");
      expect(sys1.length).toBeLessThan(5400);

      // 2. O(1) State Matrix: expands active project (caps >6 workers), folds idle projects, <2400 chars (<800 tokens)
      const manyActiveWorkers = Array.from({ length: 10 }, (_, i) => ({
        id: `sa_w_${i}`,
        code: `W-${i}`,
        isolationMode: "worktree",
        status: i === 0 ? "review" : "running",
        diffAdd: 10 + i,
        diffDel: i,
        verifyPassed: i === 0 ? true : null,
        checklistDone: 1,
        checklistTotal: 2,
        taskTitle: `Implement module ${i}`,
      }));
      const idleProjects = Array.from({ length: 12 }, (_, i) => ({
        id: `proj_idle_${i}`,
        name: `IdleApp${i}`,
        branch: "main",
        pendingDecisionsCount: 0,
        subAgentsCount: 0,
        costSpentUsd: 0,
        activeWorkers: [],
      }));
      const stateBlock = buildAnnaGlobalStateUpdate({
        focusedProjectId: proj.id,
        projectsSummary: [
          {
            id: proj.id,
            name: proj.name,
            branch: "main",
            pendingDecisionsCount: 0,
            subAgentsCount: manyActiveWorkers.length,
            costSpentUsd: 1.25,
            activeWorkers: manyActiveWorkers,
          },
          ...idleProjects,
        ],
        pendingDecisionsTotal: 1,
      });
      expect(stateBlock).toContain(`[Focused Project]: ConventionsProj (${proj.id})`);
      expect(stateBlock).toContain("[Active Projects (1/13)]:");
      expect(stateBlock).toContain("[+4 more active workers]");
      expect(stateBlock).toContain("[Idle Projects (12)]:");
      expect(stateBlock).toContain("[Pending Decisions]: 1");
      expect(stateBlock).not.toContain("orchestratorStatus");
      expect(stateBlock.length).toBeLessThanOrEqual(2400);

      // 3. Project Conventions injected into Worker spec prompt
      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: proj.id,
        code: "CONV-W",
        taskTitle: "Add endpoint",
        checklist: ["Implement handler"],
        autoStart: false,
      });
      const workerPrompt = buildSubAgentSpecPrompt({
        project: proj,
        subAgent: sa,
        globalMemory: [],
        projectMemory: [],
        upstreamHandoffs: [],
      });
      expect(workerPrompt).toContain("## 项目级施工规范 (Project Conventions)");
      expect(workerPrompt).toContain("Strict rule: all API handlers must return { ok: boolean }.");
    } finally {
      await env.cleanup();
    }
  });

  test("P2-3: 3-tier Auto-Wake coalescing (L1 sibling wait + L2 cross-project debounce + L3 queue upsert), stalled push & orphan review watchdog/startup", async () => {
    const annaWakePrompts: string[] = [];
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        if (req.sessionScopeKey === "anna:global") {
          annaWakePrompts.push(req.prompt);
          return { text: "ANNA processed", externalSid: "anna-sid", costUsd: 0, exitCode: 0, aborted: false };
        }
        return { text: "worker ok", externalSid: "w-sid", costUsd: 0, exitCode: 0, aborted: false };
      },
    });
    env.daemon.commandBus.setAutoWakeTimings({
      siblingWaitMs: 120,
      siblingMaxWaitMs: 220,
      globalDebounceMs: 80,
    });

    try {
      const repoA = await createTestGitRepo(env.tempRoot, "coal-a");
      const repoB = await createTestGitRepo(env.tempRoot, "coal-b");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project: projA } = await client.call("project.create", { name: "CoalA", rootPath: repoA });
      const { project: projB } = await client.call("project.create", { name: "CoalB", rootPath: repoB });

      const wA1 = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: projA.id,
        code: "A-ONE",
        taskTitle: "A1",
        autoStart: false,
      });
      const wA2 = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: projA.id,
        code: "A-TWO",
        taskTitle: "A2",
        autoStart: false,
      });
      const wB1 = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: projB.id,
        code: "B-ONE",
        taskTitle: "B1",
        autoStart: false,
      });
      env.daemon.repos.subAgents.update(wA1.id, { status: "running" });
      env.daemon.repos.subAgents.update(wA2.id, { status: "running" });
      env.daemon.repos.subAgents.update(wB1.id, { status: "running" });

      // L1: A-ONE hands off while A-TWO is still running -> held in sibling wait
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: wA1.id,
        summaryMd: "A1 ready",
        changedFiles: ["a1.ts"],
        verifyPassed: true,
      });
      // Immediately after (within L1+L2): A-TWO finishes & B-ONE fails -> L2 merges all 3 across 2 projects into 1 ANNA wake!
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: wA2.id,
        summaryMd: "A2 ready",
        changedFiles: ["a2.ts"],
        verifyPassed: true,
      });
      env.daemon.repos.subAgents.update(wB1.id, { status: "failed" });
      env.daemon.commandBus.notifyAnnaOfWorkerEvent({
        subAgentId: wB1.id,
        kind: "failed",
        errorMessage: "TypeError: boom",
      });

      await waitUntil(() => annaWakePrompts.length >= 1 && !env.daemon.commandBus.isConversationBusy("anna:global"), 5_000);
      await Bun.sleep(150);
      expect(annaWakePrompts.length).toBe(1);
      expect(annaWakePrompts[0]).toContain("2 个项目共 3 个 Worker");
      expect(annaWakePrompts[0]).toContain("A-ONE");
      expect(annaWakePrompts[0]).toContain("A-TWO");
      expect(annaWakePrompts[0]).toContain("B-ONE");
      expect(annaWakePrompts[0]).toContain("TypeError: boom");

      // StallDetector inactivity timeout marks hung worker `failed` and pushes directly to anna:global
      const wStall = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: projB.id,
        code: "B-STALL",
        taskTitle: "Stall test",
        autoStart: false,
      });
      env.daemon.repos.subAgents.update(wStall.id, {
        status: "running",
        lastHeartbeatAt: Date.now() - 300_000,
      });
      const timedOut = await env.daemon.stallDetector.checkInactivityNow(180_000);
      expect(timedOut).toContain(wStall.id);
      expect(env.daemon.repos.subAgents.getById(wStall.id)?.status).toBe("failed");
      await waitUntil(() => annaWakePrompts.some((p) => p.includes("B-STALL") && p.includes("failed")), 5_000);

      // Periodic 10-minute orphan review reminder is permanently removed from StallDetector
      expect("checkOrphanReviewsNow" in env.daemon.stallDetector).toBe(false);

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);

  test("P2-3 StartupRecovery: scans existing orphan review workers on boot and pushes 1 summary to anna:global", async () => {
    const tempRoot = createTempDir("anna-t48-startup-orphan-");
    const annaHome = join(tempRoot, ".anna");
    let d1: AnnaDaemon | null = null;
    let d2: AnnaDaemon | null = null;
    try {
      const repoDir = await createTestGitRepo(tempRoot, "startup-orphan-repo");
      d1 = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
      });
      d1.start();
      const proj = d1.repos.projects.create({
        name: "StartupOrphanProj",
        slug: "startup-orphan-proj",
        rootPath: repoDir,
        defaultBranch: "main",
        integrationBranch: "main",
        color: "#88C0D0",
        logoPath: null,
        orchestratorCli: "claude",
      });
      const sa = await d1.lifecycleService.spawnSubAgent({
        projectId: proj.id,
        code: "BOOT-REV-1",
        taskTitle: "Pending review from before restart",
        autoStart: false,
      });
      d1.repos.subAgents.update(sa.id, {
        status: "review",
        handoffSummaryMd: "Ready for merge before restart",
        verifyPassed: true,
      });
      await d1.stop();
      d1 = null;

      const bootPrompts: string[] = [];
      d2 = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
        networkRecoveryOptions: { probe: async () => true },
      });
      for (const cli of ["claude", "codex", "opencode", "antigravity"] as const) {
        d2.driverFactory.setDriverOverride(
          cli,
          new ContractFixtureCliDriver(cli, async (req) => {
            bootPrompts.push(req.prompt);
            return { text: "boot reviewed", externalSid: "sid-boot", costUsd: 0, exitCode: 0, aborted: false };
          }),
        );
      }
      d2.start();
      const report = await d2.waitForStartupRecovery();
      expect(report?.notifiedOrphanReviews).toContain(sa.id);
      await waitUntil(() => bootPrompts.length >= 1, 5_000);
      expect(bootPrompts[0]).toContain("[启动盘点 · 待验收 Worker 汇总]");
      expect(bootPrompts[0]).toContain("BOOT-REV-1");
      expect(bootPrompts[0]).toContain("StartupOrphanProj");
    } finally {
      await d1?.stop();
      await d2?.stop();
    }
  }, 20_000);

  test("P2-4: Backend RPC channel='project' transparently redirects to anna:global with [项目上下文] and never invokes Captain", async () => {
    const seenCalls: Array<{ role: string; scope?: string; prompt: string }> = [];
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        seenCalls.push({
          role: req.env.ANNA_ROLE ?? "unknown",
          scope: req.sessionScopeKey,
          prompt: req.prompt,
        });
        return { text: "ANNA handled project context", externalSid: "sid-anna-redir", costUsd: 0, exitCode: 0, aborted: false };
      },
    });
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "redir-proj-repo");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "RedirectTarget",
        rootPath: repoDir,
        orchestratorCli: "claude",
      });

      const sendRes = await client.call("chat.send", {
        channel: "project",
        projectId: project.id,
        text: "请帮我检查最新构建报错",
      });
      expect(sendRes.message?.channel).toBe("anna");
      expect(sendRes.message?.projectId).toBe(project.id);
      expect(sendRes.message?.meta?.redirectedFromChannel).toBe("project");

      await waitUntil(() => seenCalls.length >= 1 && !env.daemon.commandBus.isConversationBusy("anna:global"), 5_000);
      expect(seenCalls[0]!.role).toBe("global");
      expect(seenCalls[0]!.scope).toBe("anna:global");
      expect(seenCalls[0]!.prompt).toBe(`[项目上下文: RedirectTarget (${project.id})]\n请帮我检查最新构建报错`);
      // Captain was never called and project channel has zero captain messages
      expect(seenCalls.some((c) => c.role === "captain")).toBe(false);
      expect(
        env.daemon.repos.messages
          .listHistory({ channel: "project", projectId: project.id })
          .messages.some((m) => m.senderKind === "captain"),
      ).toBe(false);

      await client.close();
    } finally {
      await env.cleanup();
    }
  });
});
