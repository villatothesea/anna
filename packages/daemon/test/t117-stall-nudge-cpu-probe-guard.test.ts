import { describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { AgentTurnRequest } from "../src/harness/driver.interface.ts";
import {
  DEFAULT_STALL_NUDGE_MAX_CPU_DEFER_MS,
  evaluateStallNudge,
  resolveInactivityPolicy,
  StallDetector,
  type ProcessTreeCpuSample,
  type StallNudgeDeferAction,
} from "../src/orchestrator/stall-detector.ts";
import { createTempDir, createTestDaemon, createTestGitRepo, waitUntil } from "./helpers.ts";

describe("T117: Stall Auto-Nudge process-tree CPU probe deferral & non-destructive build guard", () => {
  test("T117.1: evaluateStallNudge defers while CPU is active up to 15min ceiling and respects deferUntil window", () => {
    const policy = resolveInactivityPolicy(180_000, {
      stallNudgeAfterMs: 4 * 60_000,
      stallNudgeMaxCount: 2,
      stallNudgeMaxCpuDeferMs: 15 * 60_000,
    });
    expect(DEFAULT_STALL_NUDGE_MAX_CPU_DEFER_MS).toBe(15 * 60_000);

    const base = {
      hasLiveTurn: true,
      processAlive: true as boolean | null,
      activeProcesses: 4 as number | null,
      handoffSubmitted: false,
      toolInFlight: true,
      policy,
    };

    // At 4m with active CPU -> defer to 8m (not nudge!)
    const d1 = evaluateStallNudge({
      ...base,
      silentMs: 4 * 60_000,
      now: 4 * 60_000,
      cpuActive: true,
      cpuDeltaMs: 120_000,
      state: { nudgeCount: 0, lastNudgeAt: 0, escalated: false },
    });
    expect(d1?.kind).toBe("defer");
    if (d1?.kind !== "defer") return;
    expect(d1.deferUntil).toBe(8 * 60_000);
    expect(d1.deferCount).toBe(1);
    expect(d1.cpuDeltaMs).toBe(120_000);

    // At 6m (inside deferred window) -> silent null
    expect(
      evaluateStallNudge({
        ...base,
        silentMs: 6 * 60_000,
        now: 6 * 60_000,
        cpuActive: true,
        state: {
          nudgeCount: 0,
          lastNudgeAt: 0,
          escalated: false,
          cpuDeferredUntil: 8 * 60_000,
          cpuDeferCount: 1,
        },
      }),
    ).toBeNull();

    // At 12m with active CPU -> defer capped at 15m ceiling
    const d3 = evaluateStallNudge({
      ...base,
      silentMs: 12 * 60_000,
      now: 12 * 60_000,
      cpuActive: true,
      cpuDeltaMs: 90_000,
      state: {
        nudgeCount: 0,
        lastNudgeAt: 0,
        escalated: false,
        cpuDeferredUntil: 12 * 60_000,
        cpuDeferCount: 2,
      },
    });
    expect(d3?.kind).toBe("defer");
    if (d3?.kind !== "defer") return;
    expect(d3.deferUntil).toBe(15 * 60_000);
    expect(d3.deferCount).toBe(3);

    // At 15m ceiling -> no more deferrals, proceeds to Nudge #1
    const n1 = evaluateStallNudge({
      ...base,
      silentMs: 15 * 60_000,
      now: 15 * 60_000,
      cpuActive: true,
      state: {
        nudgeCount: 0,
        lastNudgeAt: 0,
        escalated: false,
        cpuDeferredUntil: 15 * 60_000,
        cpuDeferCount: 3,
      },
    });
    expect(n1?.kind).toBe("nudge");
    expect(n1?.nudgeCount).toBe(1);
  });

  test("T117.2: StallDetector injectable probeProcessTreeCpu defers active Cargo/LTO compilation and nudges once CPU stalls", async () => {
    const env = await createTestDaemon();
    const projDir = createTempDir("anna-t117-proj-");
    try {
      const proj = env.daemon.repos.projects.create({
        name: "T117Proj",
        slug: "t117-proj",
        rootPath: projDir,
        defaultBranch: "main",
        integrationBranch: "main",
        color: "#5E81AC",
        logoPath: null,
        orchestratorCli: "antigravity",
      });
      const sa = env.daemon.repos.subAgents.create({
        projectId: proj.id,
        code: "W-RUST-LTO",
        cliDriver: "antigravity",
        branch: "wt/t117",
        worktreePath: projDir,
        baseCommit: "0000000",
        allowedPaths: ["**"],
        portOffset: 100,
        taskTitle: "Cargo Fat-LTO build",
        taskSpecMd: "package-portable",
        rawLogPath: join(projDir, "raw.jsonl"),
      });
      const t0 = Date.now();
      env.daemon.repos.subAgents.update(sa.id, { status: "running", lastHeartbeatAt: t0 });

      let cpuSample: ProcessTreeCpuSample = { totalCpuTimeMs: 1_000, activeProcesses: 3 };
      const nudges: number[] = [];
      const defers: StallNudgeDeferAction[] = [];

      const det = new StallDetector(env.daemon.repos, env.daemon.journal);
      det.setPolicyOverrides({
        stallNudgeAfterMs: 4 * 60_000,
        stallNudgeMaxCount: 2,
        stallNudgeMaxCpuDeferMs: 15 * 60_000,
        stallNudgeCpuGrowthThresholdMs: 50,
      });
      det.setLivenessProbe({
        hasLiveTurn: () => true,
        hasInProgressTool: () => true,
        isProcessAlive: () => true,
        probeProcessTreeCpu: () => cpuSample,
      });
      det.setStallDeferHandler((_id, action) => {
        defers.push(action);
      });
      det.setStallNudgeHandler((_id, action) => {
        nudges.push(action.nudgeCount);
        return true;
      });

      // t+1m: baseline sample
      await det.checkInactivityNow(180_000, { now: t0 + 60_000 });
      expect(nudges).toEqual([]);
      expect(defers).toHaveLength(0);

      // t+4m: rustc/lld-link actively burning CPU (+60,000ms) -> defer #1, NO nudge!
      cpuSample = { totalCpuTimeMs: 61_000, activeProcesses: 4 };
      await det.checkInactivityNow(180_000, { now: t0 + 4 * 60_000 });
      expect(nudges).toEqual([]);
      expect(defers).toHaveLength(1);
      expect(defers[0]?.deferCount).toBe(1);

      // t+8m: still compiling (+80,000ms) -> defer #2, NO nudge!
      cpuSample = { totalCpuTimeMs: 141_000, activeProcesses: 3 };
      await det.checkInactivityNow(180_000, { now: t0 + 8 * 60_000 });
      expect(nudges).toEqual([]);
      expect(defers).toHaveLength(2);
      expect(defers[1]?.deferCount).toBe(2);

      // t+12m: CPU stopped growing (+5ms noise < 50ms threshold) -> triggers Nudge #1!
      cpuSample = { totalCpuTimeMs: 141_005, activeProcesses: 2 };
      await det.checkInactivityNow(180_000, { now: t0 + 12 * 60_000 });
      expect(nudges).toEqual([1]);
    } finally {
      await env.cleanup();
      rmSync(projDir, { recursive: true, force: true });
    }
  });

  test("T117.3: E2E CommandBus defers active build and uses non-destructive first nudge when tool is in flight", async () => {
    const workerPrompts: string[] = [];
    const abortResolvers: Array<() => void> = [];
    let firstTurnAborted = false;

    const env = await createTestDaemon({
      fixtureHandler: async (req: AgentTurnRequest) => {
        if (req.sessionScopeKey === "anna:global") {
          return { text: "ok", externalSid: "anna-sid", costUsd: 0, exitCode: 0, aborted: false };
        }
        workerPrompts.push(req.prompt);
        const turnIdx = workerPrompts.length;
        if (turnIdx === 1) {
          // Emit a running tool call (e.g. scripts/package-portable.ps1 Fat-LTO build)
          req.onEvent({
            type: "trace",
            item: {
              id: "tool-lto-build",
              kind: "tool",
              status: "running",
              title: "scripts/package-portable.ps1",
              toolName: "run_command",
              ts: Date.now(),
            },
          });
          await new Promise<void>((resolve) => {
            abortResolvers.push(resolve);
            req.signal?.addEventListener(
              "abort",
              () => {
                firstTurnAborted = true;
                resolve();
              },
              { once: true },
            );
          });
          return { text: "", externalSid: "w-lto-sid", costUsd: 0, exitCode: 0, aborted: firstTurnAborted };
        }
        req.onEvent({ type: "delta", text: "收到第二次探活，已排查卡点。" });
        return { text: "收到第二次探活，已排查卡点。", externalSid: "w-lto-sid", costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "t117-e2e-build");
      const project = await env.daemon.projectService.createProject({
        name: "T117 Build Guard",
        rootPath: repoDir,
        orchestratorCli: "claude",
      });
      env.daemon.stallDetector.setPolicyOverrides({
        stallNudgeAfterMs: 500,
        stallNudgeMaxCount: 2,
        stallNudgeMaxCpuDeferMs: 1_500,
        stallNudgeCpuGrowthThresholdMs: 50,
      });

      let simulatedCpu100ns = 1_000_000n; // 100ms
      const origQueryAccounting = env.daemon.processRegistry.queryAccounting.bind(env.daemon.processRegistry);
      env.daemon.processRegistry.queryAccounting = (key: string) => {
        if (key === sa.id) {
          return {
            totalCpuTime100ns: simulatedCpu100ns,
            userTime100ns: simulatedCpu100ns,
            kernelTime100ns: 0n,
            activeProcesses: 3,
            totalProcesses: 3,
          };
        }
        return origQueryAccounting(key);
      };

      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "W-LTO-E2E",
        taskTitle: "Fat-LTO 保护验证",
        autoStart: true,
      });

      await waitUntil(
        () =>
          workerPrompts.length === 1 &&
          env.daemon.repos.subAgents.getById(sa.id)?.status === "running" &&
          env.daemon.commandBus.hasInProgressTool(`subagent:${sa.id}`),
        8_000,
      );

      const baseNow = Date.now();
      env.daemon.repos.subAgents.update(sa.id, { lastHeartbeatAt: baseNow });
      env.daemon.stallDetector.touchHeartbeat(sa.id, { now: baseNow, forceFlush: true });

      // Step 1: Baseline CPU sample at +100ms
      await env.daemon.stallDetector.checkInactivityNow(180_000, { now: baseNow + 100 });

      // Step 2: At +600ms (> 500ms threshold), CPU grew by +500ms -> DEFERRED, build NOT interrupted!
      simulatedCpu100ns += 5_000_000n; // +500ms
      await env.daemon.stallDetector.checkInactivityNow(180_000, { now: baseNow + 600 });
      expect(firstTurnAborted).toBe(false);
      expect(workerPrompts.length).toBe(1);
      expect(
        env.daemon.ptyHub.getStructuredLogs(sa.id).some((l) => l.msg.includes("[stall_defer]")),
      ).toBe(true);
      expect(env.daemon.stallDetector.getStallNudgeState(sa.id)?.nudgeCount).toBe(0);

      // Step 3: At +1200ms (after deferred window), CPU stopped growing -> Nudge #1 is NON-DESTRUCTIVE (build still NOT killed!)
      await env.daemon.stallDetector.checkInactivityNow(180_000, { now: baseNow + 1_200 });
      expect(firstTurnAborted).toBe(false);
      expect(workerPrompts.length).toBe(1);
      expect(env.daemon.stallDetector.getStallNudgeState(sa.id)?.nudgeCount).toBe(1);
      expect(
        env.daemon.ptyHub.getStructuredLogs(sa.id).some((l) => l.msg.includes("非破坏性探活观察")),
      ).toBe(true);

      // Step 4: At +1800ms (second full window with STILL 0 output & 0 CPU growth) -> Nudge #2 sends steer!
      await env.daemon.stallDetector.checkInactivityNow(180_000, { now: baseNow + 1_800 });
      await waitUntil(() => workerPrompts.length === 2, 8_000);
      expect(firstTurnAborted).toBe(true);
      expect(workerPrompts[1]).toContain("ANNA Stall Auto-Nudge #2/2");
    } finally {
      for (const fn of abortResolvers) fn();
      await env.cleanup();
    }
  }, 30_000);
});
