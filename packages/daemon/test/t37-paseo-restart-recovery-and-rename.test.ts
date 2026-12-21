import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AnnaServerEvent } from "@anna/shared";
import { AnnaDaemon } from "../src/daemon.ts";
import { ContractFixtureCliDriver, type FixtureTurnHandler } from "../src/harness/driver-factory.ts";
import {
  createTempDir,
  createTestDaemon,
  createTestGitRepo,
  TestWsClient,
  waitUntil,
} from "./helpers.ts";

function installFixtures(daemon: AnnaDaemon, handler: FixtureTurnHandler): void {
  for (const cli of ["claude", "codex", "opencode", "antigravity"] as const) {
    daemon.driverFactory.setDriverOverride(cli, new ContractFixtureCliDriver(cli, handler));
  }
}

async function cleanupDir(dir: string): Promise<void> {
  for (let i = 0; i < 5; i++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      break;
    } catch {
      await Bun.sleep(120);
    }
  }
}

describe("T37: Daemon Restart/Crash/Network Recovery, Sub-Agent Status Guard, Custom Code & subagent.rename", () => {
  // ==========================================================================
  // 1. Daemon restart auto-resumes running sub-agent + preserves worktree/sid + closes zombie turns
  // ==========================================================================
  test("T37.1: Daemon restart auto-resumes running sub-agent in-place, preserves WIP/sid, handles missing worktree, and closes zombie agent_turns", async () => {
    const tempRoot = createTempDir("anna-t37-sub-");
    const annaHome = join(tempRoot, ".anna");
    let daemon1: AnnaDaemon | null = null;
    let daemon2: AnnaDaemon | null = null;
    try {
      const repoDir = await createTestGitRepo(tempRoot, "RestartSubRepo");

      // Boot #1: start a sub-agent turn that writes WIP code and stays in-flight when daemon stops
      let workerStarted = false;
      daemon1 = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
        networkRecoveryOptions: { probe: async () => true },
      });
      installFixtures(daemon1, async (req) => {
        req.onEvent({ type: "session_id", sessionId: "sid-worker-restart-1" });
        writeFileSync(join(req.cwd, "wip.ts"), "export const step = 1;\n", "utf8");
        workerStarted = true;
        await new Promise<void>((resolve) => {
          if (req.signal?.aborted) resolve();
          else req.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return { text: "", externalSid: "sid-worker-restart-1", costUsd: 0, exitCode: 0, aborted: true };
      });
      const info1 = daemon1.start();
      const c1 = await TestWsClient.connect(info1.wsUrl, info1.token);

      const { project } = await c1.call("project.create", { name: "RestartSubRepo", rootPath: repoDir });
      const { subAgent: sa1 } = await c1.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Implement resilient feature",
        specMd: "Create wip.ts and finish feature",
        cliDriver: "claude",
        autoStart: true,
      });
      // Second sub-agent whose worktree will vanish before restart (simulates external deletion)
      const { subAgent: saMissing } = await c1.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Missing worktree worker",
        specMd: "Should fail gracefully on missing worktree",
        cliDriver: "claude",
        autoStart: false,
      });

      await waitUntil(() => workerStarted, 5_000);

      // Seed a simulated crash-orphaned running turn & active recovery record for saMissing
      daemon1.repos.subAgents.update(saMissing.id, { status: "running", externalSid: "sid-missing" });
      daemon1.repos.recovery.recordTurnStart({
        conversationKey: `subagent:${saMissing.id}`,
        channel: "sub_agent",
        projectId: project.id,
        subAgentId: saMissing.id,
        turnId: "turn-zombie-missing",
        originalPrompt: "Finish missing worktree task",
        externalSid: "sid-missing",
        worktreePath: saMissing.worktreePath,
      });
      // Also seed a zombie 'running' row in agent_turns (simulating abrupt SIGKILL)
      daemon1.repos.agentTraces.upsertTurn({
        turnId: "turn-zombie-crash-1",
        scope: { kind: "subagent", id: sa1.id, name: sa1.code, projectId: project.id },
        cli: "claude",
        startedAt: Date.now() - 5_000,
        endedAt: null,
        status: "running",
        stepCount: 2,
        toolCallCount: 1,
        durationMs: null,
      });

      await c1.close();
      await daemon1.stop();
      daemon1 = null;

      // Delete saMissing's worktree while daemon is down
      rmSync(saMissing.worktreePath, { recursive: true, force: true });
      expect(existsSync(saMissing.worktreePath)).toBe(false);

      // Boot #2: startup auto-recovery kicks in on start()
      const resumedCalls: Array<{ cwd: string; externalSid: string | null | undefined; prompt: string }> = [];
      daemon2 = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
        networkRecoveryOptions: { probe: async () => true },
        startupRecoveryOptions: { enabled: true, cooldownMs: 0 },
      });
      installFixtures(daemon2, async (req) => {
        resumedCalls.push({ cwd: req.cwd, externalSid: req.externalSid, prompt: req.prompt });
        const existing = readFileSync(join(req.cwd, "wip.ts"), "utf8");
        writeFileSync(join(req.cwd, "wip.ts"), `${existing}export const step2 = 2;\n`, "utf8");
        return {
          text: "重启后已原地续跑完成",
          externalSid: req.externalSid ?? "sid-worker-restart-1",
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      });
      daemon2.start();
      const report = await daemon2.waitForStartupRecovery();
      expect(report?.resumed).toContain(`subagent:${sa1.id}`);
      expect(report?.failedMissingWorktree).toContain(`subagent:${saMissing.id}`);
      expect(report?.reconciledZombieTurns).toBeGreaterThanOrEqual(1);

      // Wait for resumed worker turn to complete
      await waitUntil(() => {
        const msgs = daemon2!.repos.messages.listHistory({
          channel: "sub_agent",
          subAgentId: sa1.id,
          limit: 20,
        }).messages;
        return msgs.some((m) => m.contentMd.includes("重启后已原地续跑完成"));
      }, 5_000);

      // 1. Original sid & worktree preserved, WIP code intact and appended (never reset!)
      expect(resumedCalls.length).toBe(1);
      expect(resumedCalls[0]!.externalSid).toBe("sid-worker-restart-1");
      expect(resumedCalls[0]!.cwd).toBe(sa1.worktreePath);
      expect(resumedCalls[0]!.prompt).toContain("Create wip.ts and finish feature");
      const finalCode = readFileSync(join(sa1.worktreePath, "wip.ts"), "utf8");
      expect(finalCode).toContain("step = 1");
      expect(finalCode).toContain("step2 = 2");

      // 2. Concise system notice emitted in sub-agent feed
      const sa1Msgs = daemon2.repos.messages.listHistory({
        channel: "sub_agent",
        subAgentId: sa1.id,
        limit: 20,
      }).messages;
      expect(
        sa1Msgs.some((m) => m.senderKind === "system" && m.contentMd.includes("检测到服务重启，已自动原地恢复未完成任务")),
      ).toBe(true);

      // 3. Recovery ledger marked completed after clean resume
      expect(daemon2.repos.recovery.getByConversationKey(`subagent:${sa1.id}`)?.status).toBe("completed");

      // 4. Missing-worktree sub-agent gracefully marked failed (no ENOENT) with clear system message
      const afterMissing = daemon2.repos.subAgents.getById(saMissing.id)!;
      expect(afterMissing.status).toBe("failed");
      const missingMsgs = daemon2.repos.messages.listHistory({
        channel: "sub_agent",
        subAgentId: saMissing.id,
        limit: 20,
      }).messages;
      expect(missingMsgs.some((m) => m.senderKind === "system" && m.contentMd.includes("工作目录已不存在"))).toBe(true);

      // 5. Zombie 'running' agent_turn was reconciled to 'aborted' (audit panel has zero fake running turns)
      const zombieTurn = daemon2.repos.agentTraces.getTurn("turn-zombie-crash-1")!;
      expect(zombieTurn.status).toBe("aborted");
      expect(zombieTurn.endedAt).not.toBeNull();
      expect(zombieTurn.durationMs).not.toBeNull();
      expect(daemon2.traceService.stats().runningTurns.some((t) => t.turnId === "turn-zombie-crash-1")).toBe(false);
    } finally {
      await daemon1?.stop();
      await daemon2?.stop();
      await cleanupDir(tempRoot);
    }
  }, 25_000);

  // ==========================================================================
  // 2. Daemon restart auto-resumes interrupted ANNA & Project Captain turns + drains chat_queue in order
  // ==========================================================================
  test("T37.2: Daemon restart auto-resumes interrupted ANNA & Captain turns (preserving sid) and drains persisted chat_queue", async () => {
    const tempRoot = createTempDir("anna-t37-cap-");
    const annaHome = join(tempRoot, ".anna");
    let daemon1: AnnaDaemon | null = null;
    let daemon2: AnnaDaemon | null = null;
    try {
      const repoDir = await createTestGitRepo(tempRoot, "CaptainRestartRepo");
      let annaRunning = false;
      let captainRunning = false;

      daemon1 = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
        networkRecoveryOptions: { probe: async () => true },
      });
      installFixtures(daemon1, async (req) => {
        if (req.env.ANNA_ROLE === "global") {
          req.onEvent({ type: "session_id", sessionId: "sid-anna-restart" });
          annaRunning = true;
        } else if (req.env.ANNA_ROLE === "sub_agent") {
          req.onEvent({ type: "session_id", sessionId: "sid-captain-restart" });
          captainRunning = true;
        }
        await new Promise<void>((resolve) => {
          if (req.signal?.aborted) resolve();
          else req.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return { text: "", externalSid: req.externalSid ?? null, costUsd: 0, exitCode: 0, aborted: true };
      });
      const info1 = daemon1.start();
      const c1 = await TestWsClient.connect(info1.wsUrl, info1.token);
      const { project } = await c1.call("project.create", { name: "CaptainRestartRepo", rootPath: repoDir });
      const { project: queueOnlyProj } = await c1.call("project.create", {
        name: "QueueOnlyProj",
        rootPath: await createTestGitRepo(tempRoot, "QueueOnlyRepo"),
      });

      // Start ANNA turn + queue a follow-up message behind it
      await c1.call("chat.send", { channel: "anna", text: "汇总所有项目状态" });
      await waitUntil(() => annaRunning, 5_000);
      const queuedBehindAnna = await c1.call("chat.send", {
        channel: "anna",
        text: "然后再生成周报",
        deliveryMode: "queue",
      });
      expect(queuedBehindAnna.queued).not.toBeNull();

      // Also spawn a Worker running during restart
      const { subAgent: runningWorker } = await c1.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "拆解后端重构任务",
        cliDriver: "claude",
        autoStart: true,
      });
      await waitUntil(() => captainRunning, 5_000);

      // Seed a standalone persisted chat_queue item on an idle worker
      const { subAgent: queueOnlyWorker } = await c1.call("subagent.spawn", {
        projectId: queueOnlyProj.id,
        taskTitle: "队列排空测试",
        cliDriver: "claude",
        autoStart: false,
      });
      daemon1.repos.chatQueue.enqueue({
        conversationKey: `subagent:${queueOnlyWorker.id}`,
        channel: "sub_agent",
        projectId: queueOnlyProj.id,
        subAgentId: queueOnlyWorker.id,
        text: "重启后自动排空这条排队消息",
        mode: "queue",
      });

      await c1.close();
      await daemon1.stop();
      daemon1 = null;

      // Boot #2
      const annaPrompts: Array<{ prompt: string; externalSid: string | null | undefined }> = [];
      const workerPrompts: Array<{ subAgentId: string; prompt: string; externalSid: string | null | undefined }> = [];
      daemon2 = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
        networkRecoveryOptions: { probe: async () => true },
        startupRecoveryOptions: { enabled: true, cooldownMs: 0 },
      });
      installFixtures(daemon2, async (req) => {
        if (req.env.ANNA_ROLE === "global") {
          annaPrompts.push({ prompt: req.prompt, externalSid: req.externalSid });
          return { text: `ANNA done #${annaPrompts.length}`, externalSid: req.externalSid ?? "sid-anna-restart", costUsd: 0, exitCode: 0, aborted: false };
        }
        const saId = req.env.ANNA_SUB_AGENT_ID ?? "";
        workerPrompts.push({ subAgentId: saId, prompt: req.prompt, externalSid: req.externalSid });
        return { text: `Worker done: ${req.prompt.slice(0, 30)}`, externalSid: req.externalSid ?? "sid-captain-restart", costUsd: 0, exitCode: 0, aborted: false };
      });
      daemon2.start();

      // Wait for: ANNA resumed turn + ANNA queued follow-up + Worker resumed turn + QueueOnlyWorker drained item
      await waitUntil(
        () =>
          annaPrompts.length >= 2 &&
          workerPrompts.some((w) => w.subAgentId === runningWorker.id) &&
          workerPrompts.some((w) => w.subAgentId === queueOnlyWorker.id),
        8_000,
      );

      // ANNA resumed interrupted turn FIRST with original externalSid, then drained queued message SECOND!
      expect(annaPrompts[0]!.externalSid).toBe("sid-anna-restart");
      expect(annaPrompts[0]!.prompt).toContain("汇总所有项目状态");
      expect(annaPrompts[1]!.externalSid).toBe("sid-anna-restart");
      expect(annaPrompts[1]!.prompt).toBe("然后再生成周报");

      // Running worker resumed interrupted turn with original externalSid
      const wCall = workerPrompts.find((w) => w.subAgentId === runningWorker.id)!;
      expect(wCall.externalSid).toBe("sid-captain-restart");
      expect(wCall.prompt).toContain("拆解后端重构任务");

      // QueueOnlyWorker drained its standalone persisted chat_queue item
      const qCall = workerPrompts.find((w) => w.subAgentId === queueOnlyWorker.id)!;
      expect(qCall.prompt).toBe("重启后自动排空这条排队消息");

      // All queues are empty now
      await waitUntil(() => Object.keys(daemon2!.repos.chatQueue.listAll()).length === 0, 5_000);
    } finally {
      await daemon1?.stop();
      await daemon2?.stop();
      await cleanupDir(tempRoot);
    }
  }, 25_000);

  // ==========================================================================
  // 3. User-stopped turns MUST NEVER be auto-resumed after restart
  // ==========================================================================
  test("T37.3: Turns explicitly stopped by user (bot.stop / subagent.stop / chat.abort) are NEVER auto-resumed on restart", async () => {
    const tempRoot = createTempDir("anna-t37-stop-");
    const annaHome = join(tempRoot, ".anna");
    let daemon1: AnnaDaemon | null = null;
    let daemon2: AnnaDaemon | null = null;
    try {
      const repoDir = await createTestGitRepo(tempRoot, "UserStopRepo");
      const started = { anna: false, captain: false, worker: false };

      daemon1 = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
        networkRecoveryOptions: { probe: async () => true },
      });
      installFixtures(daemon1, async (req) => {
        if (req.env.ANNA_ROLE === "global") started.anna = true;
        else if (req.env.ANNA_ROLE === "captain") started.captain = true;
        else started.worker = true;
        await new Promise<void>((resolve) => {
          if (req.signal?.aborted) resolve();
          else req.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return { text: "partial", externalSid: "sid-stopped", costUsd: 0, exitCode: 0, aborted: true };
      });
      const info1 = daemon1.start();
      const c1 = await TestWsClient.connect(info1.wsUrl, info1.token);
      const { project } = await c1.call("project.create", { name: "UserStopRepo", rootPath: repoDir });
      const { subAgent } = await c1.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "User will stop me",
        cliDriver: "claude",
        autoStart: true,
      });
      await c1.call("chat.send", { channel: "anna", text: "ANNA long task" });
      await waitUntil(() => started.anna && started.worker, 5_000);

      // User explicitly stops both via RPCs
      await c1.call("bot.stop", { botId: "anna" });
      await c1.call("subagent.stop", { subAgentId: subAgent.id });

      await waitUntil(
        () =>
          !daemon1!.commandBus.isConversationBusy("anna:global") &&
          !daemon1!.commandBus.isConversationBusy(`subagent:${subAgent.id}`),
        5_000,
      );

      expect(daemon1.repos.recovery.getByConversationKey("anna:global")?.status).toBe("cancelled");
      expect(daemon1.repos.recovery.getByConversationKey(`subagent:${subAgent.id}`)?.status).toBe("cancelled");

      await c1.close();
      await daemon1.stop();
      daemon1 = null;

      // Boot #2: ZERO calls should be dispatched!
      let boot2Calls = 0;
      daemon2 = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
        networkRecoveryOptions: { probe: async () => true },
      });
      installFixtures(daemon2, async () => {
        boot2Calls += 1;
        return { text: "should never run", externalSid: null, costUsd: 0, exitCode: 0, aborted: false };
      });
      daemon2.start();
      const report = await daemon2.waitForStartupRecovery();
      await Bun.sleep(200);

      expect(report?.resumed).toEqual([]);
      expect(report?.deferredToNetwork).toEqual([]);
      expect(boot2Calls).toBe(0);
    } finally {
      await daemon1?.stop();
      await daemon2?.stop();
      await cleanupDir(tempRoot);
    }
  }, 25_000);

  // ==========================================================================
  // 4. Restart while offline (including persisted network outage) -> hands off to NetworkRecoveryManager -> resumes when online
  // ==========================================================================
  test("T37.4: Restart while offline persists network-outage records and hands interrupted sessions to NetworkRecoveryManager until connectivity returns", async () => {
    const tempRoot = createTempDir("anna-t37-net-");
    const annaHome = join(tempRoot, ".anna");
    let daemon1: AnnaDaemon | null = null;
    let daemon2: AnnaDaemon | null = null;
    try {
      const repoDir = await createTestGitRepo(tempRoot, "OfflineRestartRepo");

      // Boot #1: ANNA hits a network disconnect while offline, then daemon restarts BEFORE network returns!
      daemon1 = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
        networkRecoveryOptions: {
          probe: async () => false,
          probeBackoffMs: [500, 500],
        },
      });
      installFixtures(daemon1, async (req) => {
        if (req.env.ANNA_ROLE === "global") {
          throw new Error("fetch failed: ECONNRESET");
        }
        // Captain is mid-turn when restart happens
        req.onEvent({ type: "session_id", sessionId: "sid-cap-offline" });
        await new Promise<void>((resolve) => {
          if (req.signal?.aborted) resolve();
          else req.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return { text: "", externalSid: "sid-cap-offline", costUsd: 0, exitCode: 0, aborted: true };
      });
      const info1 = daemon1.start();
      const c1 = await TestWsClient.connect(info1.wsUrl, info1.token);
      const { project } = await c1.call("project.create", { name: "OfflineRestartRepo", rootPath: repoDir });

      await c1.call("chat.send", { channel: "anna", text: "离线时中断的 ANNA 任务" });
      await waitUntil(() => daemon1!.networkRecovery.listPendingSessions().length === 1, 5_000);
      expect(daemon1.repos.recovery.getByConversationKey("anna:global")?.status).toBe("waiting_network");

      const { subAgent: offlineWorker } = await c1.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "重启瞬间仍在运行的 Worker 任务",
        cliDriver: "claude",
        autoStart: true,
      });
      await waitUntil(
        () => daemon1!.repos.recovery.getByConversationKey(`subagent:${offlineWorker.id}`)?.status === "active",
        5_000,
      );

      await c1.close();
      await daemon1.stop();
      daemon1 = null;

      // Boot #2: Still offline at startup! Both should be deferred to NetworkRecoveryManager's probe loop.
      let online = false;
      const resumedPrompts: string[] = [];
      daemon2 = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
        networkRecoveryOptions: {
          maxRetries: 3,
          maxProbeAttempts: 50,
          probeBackoffMs: [40, 40, 40],
          probe: async () => online,
        },
        startupRecoveryOptions: { enabled: true, cooldownMs: 0 },
      });
      installFixtures(daemon2, async (req) => {
        resumedPrompts.push(req.prompt);
        return { text: "网络恢复后已续跑完成", externalSid: req.externalSid ?? "sid-net-ok", costUsd: 0, exitCode: 0, aborted: false };
      });
      daemon2.start();
      const report = await daemon2.waitForStartupRecovery();
      expect(report?.resumed).toEqual([]);
      expect(report?.deferredToNetwork).toContain("anna:global");
      expect(report?.deferredToNetwork).toContain(`subagent:${offlineWorker.id}`);
      expect(daemon2.networkRecovery.listPendingSessions().length).toBe(2);
      expect(resumedPrompts.length).toBe(0);

      // Flip network online -> backoff probe detects connectivity & auto-resumes BOTH sessions!
      online = true;
      await waitUntil(() => resumedPrompts.length >= 2, 5_000);
      expect(resumedPrompts.some((p) => p.includes("离线时中断的 ANNA 任务"))).toBe(true);
      expect(resumedPrompts.some((p) => p.includes("重启瞬间仍在运行的 Worker 任务"))).toBe(true);

      await waitUntil(
        () =>
          daemon2!.repos.recovery.getByConversationKey("anna:global")?.status === "completed" &&
          daemon2!.repos.recovery.getByConversationKey(`subagent:${offlineWorker.id}`)?.status === "completed",
        5_000,
      );
    } finally {
      await daemon1?.stop();
      await daemon2?.stop();
      await cleanupDir(tempRoot);
    }
  }, 25_000);

  // ==========================================================================
  // 5. Anti-restart-loop circuit breaker (maxRetries) & stale (>24h) threshold guard
  // ==========================================================================
  test("T37.5: Anti-loop maxRetries circuit breaker and stale (>24h) guard stop endless restarts with clear notices", async () => {
    const tempRoot = createTempDir("anna-t37-guard-");
    const annaHome = join(tempRoot, ".anna");
    let daemon1: AnnaDaemon | null = null;
    let daemon2: AnnaDaemon | null = null;
    try {
      const repoDir = await createTestGitRepo(tempRoot, "GuardRepo");
      daemon1 = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
        networkRecoveryOptions: { probe: async () => true },
      });
      daemon1.start();
      const project = daemon1.repos.projects.create({
        name: "GuardRepo",
        slug: "guardrepo",
        rootPath: repoDir,
        defaultBranch: "main",
        integrationBranch: "main",
        color: "#88C0D0",
        logoPath: null,
        orchestratorCli: "claude",
      });

      // Seed #1: ANNA task already at attempts = 3 (maxRetries = 3) -> must circuit-break
      daemon1.repos.recovery.recordTurnStart({
        conversationKey: "anna:global",
        channel: "anna",
        projectId: null,
        subAgentId: null,
        turnId: "turn-loop-anna",
        originalPrompt: "Keep crashing task",
        externalSid: "sid-loop",
        worktreePath: null,
        maxRetries: 3,
      });
      daemon1.repos.recovery.markResuming("anna:global", 3);

      // Seed #2: Captain task updated 30 hours ago -> must skip as stale (>24h)
      daemon1.repos.recovery.recordTurnStart({
        conversationKey: `project:${project.id}`,
        channel: "project",
        projectId: project.id,
        subAgentId: null,
        turnId: "turn-stale-cap",
        originalPrompt: "Old stale task",
        externalSid: "sid-stale",
        worktreePath: null,
        maxRetries: 3,
      });
      const thirtyHoursAgo = Date.now() - 30 * 60 * 60 * 1000;
      daemon1.sqlite.db
        .query("UPDATE recovery_tasks SET created_at = ?, updated_at = ? WHERE conversation_key = ?")
        .run(thirtyHoursAgo, thirtyHoursAgo, `project:${project.id}`);

      await daemon1.stop();
      daemon1 = null;

      // Boot #2: neither should be dispatched; both get clear amber notices
      let calls = 0;
      daemon2 = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
        networkRecoveryOptions: { probe: async () => true },
        startupRecoveryOptions: { enabled: true, maxRetries: 3, staleThresholdMs: 24 * 60 * 60 * 1000, cooldownMs: 0 },
      });
      installFixtures(daemon2, async () => {
        calls += 1;
        return { text: "unexpected", externalSid: null, costUsd: 0, exitCode: 0, aborted: false };
      });
      daemon2.start();
      const report = await daemon2.waitForStartupRecovery();
      await Bun.sleep(150);

      expect(calls).toBe(0);
      expect(report?.resumed).toEqual([]);
      expect(report?.exhausted).toEqual(["anna:global"]);
      expect(report?.skippedStale).toEqual([`project:${project.id}`]);
      expect(daemon2.repos.recovery.getByConversationKey("anna:global")?.status).toBe("exhausted");
      expect(daemon2.repos.recovery.getByConversationKey(`project:${project.id}`)?.status).toBe("failed");

      const annaMsgs = daemon2.repos.messages.listHistory({ channel: "anna", limit: 10 }).messages;
      expect(annaMsgs.some((m) => m.senderKind === "system" && m.contentMd.includes("已达到自动恢复上限"))).toBe(true);
      const projMsgs = daemon2.repos.messages.listHistory({ channel: "project", projectId: project.id, limit: 10 }).messages;
      expect(projMsgs.some((m) => m.senderKind === "system" && m.contentMd.includes("已跳过自动拉起"))).toBe(true);
    } finally {
      await daemon1?.stop();
      await daemon2?.stop();
      await cleanupDir(tempRoot);
    }
  }, 20_000);

  // ==========================================================================
  // 6. Bug fix: Sub-agent status stays 'running' during re-dispatch (never overwritten to 'review' by settling prior turn)
  // ==========================================================================
  test("T37.6: Re-dispatching a review sub-agent via anna_send_to_subagent keeps status 'running' even when prior turn settles mid-flight", async () => {
    let releaseT1!: () => void;
    let releaseT2!: () => void;
    let t1Started = false;
    let t2Started = false;
    let turnNum = 0;

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        // Ignore auto-woken captain turns so turnNum tracks only the sub-agent's own turns
        if (req.env.ANNA_ROLE !== "sub_agent") {
          return { text: "captain ack", externalSid: "sid-cap", costUsd: 0, exitCode: 0, aborted: false };
        }
        turnNum += 1;
        const myNum = turnNum;
        if (myNum === 1) {
          // Turn 1 modifies a file and lingers even after handoff (simulating closing summary after anna_submit_handoff)
          writeFileSync(join(req.cwd, "feature.ts"), "export const v = 1;\n", "utf8");
          t1Started = true;
          await new Promise<void>((resolve) => {
            releaseT1 = resolve;
          });
          return { text: "T1 closing summary", externalSid: "sid-sa-race", costUsd: 0, exitCode: 0, aborted: false };
        }
        // Turn 2 runs until released
        t2Started = true;
        await new Promise<void>((resolve) => {
          releaseT2 = resolve;
        });
        writeFileSync(join(req.cwd, "feature.ts"), "export const v = 2;\n", "utf8");
        return { text: "T2 finished cleanly", externalSid: "sid-sa-race", costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "StatusRaceRepo");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", { name: "StatusRaceRepo", rootPath: repoDir });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Status race test",
        cliDriver: "claude",
        autoStart: true,
      });
      await waitUntil(() => t1Started, 5_000);

      // T1 submits handoff while live turn is still winding down -> A-4 keeps status 'running' until settle
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: subAgent.id,
        summaryMd: "First pass done",
        changedFiles: ["feature.ts"],
        verifyPassed: true,
      });
      expect(env.daemon.repos.subAgents.getById(subAgent.id)!.status).toBe("running");

      // Release T1 so handoff settles atomically to 'review', then captain immediately re-dispatches T2
      releaseT1();
      await waitUntil(() => env.daemon.repos.subAgents.getById(subAgent.id)?.status === "review", 5_000);

      // Captain immediately re-dispatches T2 via MCP anna_send_to_subagent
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
          id: 101,
          method: "tools/call",
          params: {
            name: "anna_send_to_subagent",
            arguments: {
              subAgentId: subAgent.id,
              instruction: "补充第二轮修改",
              checklist: ["补充第二轮修改"],
            },
          },
        }),
      });
      expect(mcpRes.status).toBe(200);
      await waitUntil(() => t2Started, 5_000);
      expect(env.daemon.repos.subAgents.getById(subAgent.id)!.status).toBe("running");

      await Bun.sleep(150);

      // CRITICAL ASSERTION: T1 settling MUST NOT overwrite T2's 'running' status back to 'review'!
      expect(env.daemon.repos.subAgents.getById(subAgent.id)!.status).toBe("running");

      // Also refresh diff while T2 is running -> status MUST remain 'running'
      await env.daemon.diffService.refreshAndBroadcast(subAgent.id);
      expect(env.daemon.repos.subAgents.getById(subAgent.id)!.status).toBe("running");

      // Now T2 finishes -> status cleanly transitions to 'review'
      releaseT2();
      await waitUntil(() => env.daemon.repos.subAgents.getById(subAgent.id)!.status === "review", 5_000);
      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);

  // ==========================================================================
  // 7. anna_spawn_subagent optional `code` & subagent.rename real-time persistence + broadcast
  // ==========================================================================
  test("T37.7: anna_spawn_subagent supports optional custom code and subagent.rename persists & pushes subagent.updated in real time", async () => {
    const env = await createTestDaemon({
      fixtureHandler: async () => ({
        text: "ready",
        externalSid: "sid-code",
        costUsd: 0,
        exitCode: 0,
        aborted: false,
      }),
    });

    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "CodeRenameRepo");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", { name: "CodeRenameRepo", rootPath: repoDir });

      const captainSession = env.daemon.mcpGateway.issueSessionToken({
        roleScope: "captain",
        projectId: project.id,
      });

      const callSpawnTool = async (args: Record<string, unknown>, id: number) => {
        const res = await fetch(`${env.httpUrl}/mcp?st=${captainSession.token}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id,
            method: "tools/call",
            params: { name: "anna_spawn_subagent", arguments: args },
          }),
        });
        expect(res.status).toBe(200);
        const text = await res.text();
        // Parse SSE or JSON MCP response
        const dataLine = text
          .split(/\r?\n/)
          .find((l) => l.startsWith("data:"))
          ?.slice(5)
          .trim();
        const envelope = JSON.parse(dataLine ?? text) as {
          result: { content: Array<{ text: string }> };
        };
        return JSON.parse(envelope.result.content[0]!.text) as {
          id: string;
          code: string;
          handle: string;
          roleLabel: string;
          taskTitle: string;
        };
      };

      // 1. Spawn with custom code 'FE-WORKER'
      const feSpawnEventPromise = client.waitForEvent(
        (ev) => ev.type === "subagent.spawned" && ev.payload.subAgent.code === "FE-WORKER",
        5_000,
      ) as Promise<AnnaServerEvent<"subagent.spawned">>;
      const feWorker = await callSpawnTool(
        {
          code: "FE-WORKER",
          taskTitle: "实现顶部导航栏",
        },
        201,
      );
      expect(feWorker.code).toBe("FE-WORKER");
      expect(feWorker.handle).toBe("fe-worker");
      expect(feWorker.taskTitle).toBe("实现顶部导航栏");

      const feSpawnEv = await feSpawnEventPromise;
      expect(feSpawnEv.payload.subAgent.code).toBe("FE-WORKER");
      expect(feSpawnEv.payload.subAgent.handle).toBe("fe-worker");
      expect(feSpawnEv.payload.subAgent.taskTitle).toBe("实现顶部导航栏");

      // 2. Spawn without code -> keeps automatic WORKER-N numbering
      const autoWorker = await callSpawnTool(
        {
          taskTitle: "默认编号子代理",
        },
        202,
      );
      expect(autoWorker.code).toBe("WORKER-2");
      expect(autoWorker.handle).toBe("worker-2");

      // Wait for initial turns to settle cleanly
      await waitUntil(
        () =>
          !env.daemon.commandBus.isConversationBusy(`subagent:${feWorker.id}`) &&
          !env.daemon.commandBus.isConversationBusy(`subagent:${autoWorker.id}`),
        5_000,
      );

      // 3. Real-time rename via `subagent.rename` RPC (using `subAgentId`)
      const renameEvPromise = client.waitForEvent(
        (ev) =>
          ev.type === "subagent.updated" &&
          ev.subAgentId === autoWorker.id &&
          ev.payload.subAgent.code === "BE-WORKER",
        5_000,
      ) as Promise<AnnaServerEvent<"subagent.updated">>;

      const renamed = await client.call("subagent.rename", {
        subAgentId: autoWorker.id,
        code: "BE-WORKER",
        taskTitle: "实现重启自动恢复引擎",
      });

      expect(renamed.subAgent.code).toBe("BE-WORKER");
      expect(renamed.subAgent.handle).toBe("be-worker");
      expect(renamed.subAgent.taskTitle).toBe("实现重启自动恢复引擎");

      // Event pushed immediately over WebSocket with complete fields
      const renameEv = await renameEvPromise;
      expect(renameEv.projectId).toBe(project.id);
      expect(renameEv.subAgentId).toBe(autoWorker.id);
      expect(renameEv.payload.subAgent.code).toBe("BE-WORKER");
      expect(renameEv.payload.subAgent.handle).toBe("be-worker");
      expect(renameEv.payload.subAgent.taskTitle).toBe("实现重启自动恢复引擎");

      // Persisted in SQLite immediately
      const fromDb = env.daemon.repos.subAgents.getById(autoWorker.id)!;
      expect(fromDb.code).toBe("BE-WORKER");
      expect(fromDb.handle).toBe("be-worker");
      expect(fromDb.taskTitle).toBe("实现重启自动恢复引擎");

      // Also verify `agentId` alias works
      const renamedViaAlias = await client.call("subagent.rename", {
        agentId: feWorker.id,
        taskTitle: "实现顶部导航栏 v2",
      });
      expect(renamedViaAlias.subAgent.code).toBe("FE-WORKER");
      expect(renamedViaAlias.subAgent.taskTitle).toBe("实现顶部导航栏 v2");

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 25_000);

  test("T37.8 (A-11): default cold boot (autoResumeOnRestart=false) settles crashed running sub_agents & task_cards to waiting without launching CLI", async () => {
    const tempRoot = createTempDir("anna-t37-default-off-");
    const annaHome = join(tempRoot, ".anna");
    let daemon1: AnnaDaemon | null = null;
    let daemon2: AnnaDaemon | null = null;
    try {
      const repoDir = await createTestGitRepo(tempRoot, "DefaultOffRepo");
      let workerStarted = false;
      daemon1 = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
        networkRecoveryOptions: { probe: async () => true },
      });
      installFixtures(daemon1, async (req) => {
        workerStarted = true;
        await new Promise<void>((resolve) => {
          if (req.signal?.aborted) resolve();
          else req.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return { text: "", externalSid: "sid-crash", costUsd: 0, exitCode: 0, aborted: true };
      });
      const info1 = daemon1.start();
      const c1 = await TestWsClient.connect(info1.wsUrl, info1.token);
      const { project } = await c1.call("project.create", { name: "DefaultOffRepo", rootPath: repoDir });
      const { subAgent } = await c1.call("subagent.spawn", {
        projectId: project.id,
        code: "W-CRASH",
        taskTitle: "默认不偷跑续跑验证",
        cliDriver: "claude",
        autoStart: true,
      });
      await waitUntil(() => workerStarted, 5_000);
      await c1.close();
      await daemon1.stop();
      daemon1 = null;

      // Simulate abrupt crash leaving both sub_agent and task_card in `running`
      daemon2 = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
        networkRecoveryOptions: { probe: async () => true },
      });
      daemon2.repos.subAgents.update(subAgent.id, { status: "running" });
      const activeCard = daemon2.repos.taskCards.findActiveBySubAgent(subAgent.id);
      if (activeCard) {
        daemon2.repos.taskCards.update(activeCard.id, { status: "running" });
      }
      let cliLaunched = 0;
      installFixtures(daemon2, async () => {
        cliLaunched += 1;
        return { text: "must not run", externalSid: null, costUsd: 0, exitCode: 0, aborted: false };
      });
      daemon2.start();
      const report = await daemon2.waitForStartupRecovery();
      await Bun.sleep(150);

      expect(cliLaunched).toBe(0);
      expect(report?.resumed).toEqual([]);
      expect(daemon2.repos.subAgents.getById(subAgent.id)?.status).toBe("waiting");
      if (activeCard) {
        expect(daemon2.repos.taskCards.getById(activeCard.id)?.status).toBe("waiting");
      }
    } finally {
      await daemon1?.stop();
      await daemon2?.stop();
      await cleanupDir(tempRoot);
    }
  }, 20_000);
});
