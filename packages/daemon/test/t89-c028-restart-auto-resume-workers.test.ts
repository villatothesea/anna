/**
 * C-028: annad restart auto in-place resume of interrupted Workers (+ ≤2 consecutive-resume safety valve).
 *
 * - Hot restart (Strategy A) and plain stop/crash both leave interrupted Workers resumable; on boot they are
 *   resumed in place (same CLI session, same C-xxx round card, same worktree) by default, independent of
 *   `autoResumeOnRestart` (which still governs only the ANNA global channel).
 * - Never wakes Workers that were idle `waiting`, `review`, `failed`, user-stopped, or without unfinished checklist.
 * - Safety valve: ≤ 2 consecutive restart auto-resumes per round; then stays `waiting` with one explicit warning.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SubAgentDTO } from "@anna/shared";
import { AnnaDaemon } from "../src/daemon.ts";
import { ContractFixtureCliDriver, type FixtureTurnHandler } from "../src/harness/driver-factory.ts";
import {
  buildInterruptedWorkerResumePrompt,
  stripRestartRecoveryPreamble,
} from "../src/orchestrator/startup-recovery.ts";
import { createTempDir, createTestGitRepo, waitUntil } from "./helpers.ts";

const tempDirs: string[] = [];

afterAll(async () => {
  for (const dir of tempDirs) {
    for (let i = 0; i < 5; i++) {
      try {
        rmSync(dir, { recursive: true, force: true });
        break;
      } catch {
        await Bun.sleep(120);
      }
    }
  }
});

interface TurnCall {
  cwd: string;
  prompt: string;
  externalSid: string | null | undefined;
}

/** Fixture that records every CLI turn and blocks until aborted (an in-flight turn at restart time). */
function blockingHandler(calls: TurnCall[], sid = "sid-c028-keep"): FixtureTurnHandler {
  return async (req) => {
    calls.push({ cwd: req.cwd, prompt: req.prompt, externalSid: req.externalSid });
    const s = req.externalSid ?? sid;
    req.onEvent({ type: "session_id", sessionId: s });
    await new Promise<void>((resolve) => {
      if (req.signal?.aborted) return resolve();
      req.signal?.addEventListener("abort", () => resolve(), { once: true });
    });
    return { text: "", externalSid: s, costUsd: 0, exitCode: 130, aborted: true };
  };
}

/** Fixture that records every CLI turn and completes it cleanly. */
function completingHandler(calls: TurnCall[], text = "已从中断处续跑完成"): FixtureTurnHandler {
  return async (req) => {
    calls.push({ cwd: req.cwd, prompt: req.prompt, externalSid: req.externalSid });
    return { text, externalSid: req.externalSid ?? "sid-c028-keep", costUsd: 0, exitCode: 0, aborted: false };
  };
}

function bootDaemon(
  annaHome: string,
  handler: FixtureTurnHandler,
  extra?: { onHotRestart?: () => Promise<void> },
): AnnaDaemon {
  // NOTE: no `startupRecoveryOptions.enabled` → default `autoResumeOnRestart=false` (ledger auto-resume off).
  const daemon = new AnnaDaemon({
    annaHome,
    port: 0,
    writeDiscoveryFile: false,
    startBackgroundTimers: false,
    networkRecoveryOptions: { probe: async () => true },
    ...(extra?.onHotRestart ? { onHotRestart: extra.onHotRestart } : {}),
  });
  for (const cli of ["claude", "codex", "opencode", "antigravity"] as const) {
    daemon.driverFactory.setDriverOverride(cli, new ContractFixtureCliDriver(cli, handler));
  }
  return daemon;
}

function cardIdsOf(daemon: AnnaDaemon, subAgentId: string): string[] {
  return daemon.repos.taskCards
    .list({ limit: 500 })
    .filter((c) => c.subAgentId === subAgentId)
    .map((c) => c.id)
    .sort();
}

function systemNotices(daemon: AnnaDaemon, subAgentId: string): string[] {
  return daemon.repos.messages
    .listHistory({ channel: "sub_agent", subAgentId, limit: 50 })
    .messages.filter((m) => m.senderKind === "system")
    .map((m) => m.contentMd);
}

describe("T89 (C-028): annad restart auto in-place resume of interrupted Workers", () => {
  test("T89.1 prompt helpers unwrap nested restart preambles and never stack wrappers", () => {
    const first = buildInterruptedWorkerResumePrompt("实现核心逻辑并交接");
    expect(first.startsWith("[ANNA Restart Recovery]")).toBe(true);
    expect(first).toContain("实现核心逻辑并交接");
    const second = buildInterruptedWorkerResumePrompt(first);
    expect(second.split("[ANNA Restart Recovery]").length - 1).toBe(1);
    expect(stripRestartRecoveryPreamble(second)).toBe("实现核心逻辑并交接");
    expect(buildInterruptedWorkerResumePrompt(null)).toContain("anna_submit_handoff");
  });

  test("T89.2 hot restart (default settings) auto-resumes the interrupted Worker in place: same sid/worktree/round card, no duplicate card; idle/review/failed Workers untouched", async () => {
    const tempRoot = createTempDir("anna-t89-hot-");
    tempDirs.push(tempRoot);
    const annaHome = join(tempRoot, ".anna");
    const repoDir = await createTestGitRepo(tempRoot, "HotResumeRepo");

    const calls1: TurnCall[] = [];
    let resolveStopped: (() => void) | null = null;
    const stopped = new Promise<void>((r) => {
      resolveStopped = r;
    });
    const daemon1 = bootDaemon(annaHome, blockingHandler(calls1), {
      onHotRestart: async () => {
        await daemon1.stop();
        resolveStopped?.();
      },
    });
    daemon1.start();
    const proj = await daemon1.projectService.createProject({ name: "HotResumeRepo", rootPath: repoDir });
    const hot = await daemon1.lifecycleService.spawnSubAgent({
      projectId: proj.id,
      code: "HOT-C028",
      taskTitle: "热重启自动续跑",
      specMd: "C028 原始需求：实现自动续跑并交接。",
      checklist: [{ title: "实现核心逻辑" }, { title: "补充测试" }],
      autoStart: true,
    });
    await waitUntil(() => calls1.length >= 1, 5_000);
    writeFileSync(join(hot.worktreePath, "wip.ts"), "export const wip = 1;\n", "utf8");

    // Bystanders that must NEVER be woken (all with unfinished checklists).
    const mk = async (code: string) =>
      daemon1.lifecycleService.spawnSubAgent({
        projectId: proj.id,
        code,
        taskTitle: `${code} 任务`,
        checklist: [{ title: `${code} 子项` }],
        autoStart: false,
      });
    const idle = await mk("IDLE-C028");
    const review = await mk("REVIEW-C028");
    const failed = await mk("FAILED-C028");
    daemon1.repos.subAgents.update(idle.id, { status: "waiting" });
    daemon1.repos.subAgents.update(review.id, { status: "review" });
    daemon1.repos.subAgents.update(failed.id, { status: "failed" });

    const cardsBefore = cardIdsOf(daemon1, hot.id);
    const restart = await daemon1.requestHotRestart({ confirmInterruptRunning: true });
    expect(restart.interruptedWorkerIds).toEqual([hot.id]);
    await stopped;

    const calls2: TurnCall[] = [];
    const daemon2 = bootDaemon(annaHome, blockingHandler(calls2));
    try {
      daemon2.start();
      const report = await daemon2.waitForStartupRecovery();
      expect(report?.skippedReason).toBe("disabled"); // ledger (ANNA) auto-resume stays opt-in
      expect(report?.autoResumedWorkers).toEqual([hot.id]);
      expect(report?.workerResumeCapped).toEqual([]);

      // (The orphan `review` bystander legitimately triggers one ANNA catch-up turn in ANNA's global sandbox.)
      await waitUntil(() => calls2.some((c) => c.cwd === hot.worktreePath), 5_000);
      await Bun.sleep(150);
      const hotCalls = calls2.filter((c) => c.cwd === hot.worktreePath);
      expect(hotCalls.length).toBe(1);
      expect(calls2.filter((c) => c.cwd.includes(".worktrees")).length).toBe(1);
      expect(hotCalls[0]!.externalSid).toBe("sid-c028-keep");
      expect(hotCalls[0]!.prompt).toContain("[ANNA Restart Recovery]");
      expect(hotCalls[0]!.prompt).toContain("C028 原始需求：实现自动续跑并交接。");
      expect(existsSync(join(hot.worktreePath, "wip.ts"))).toBe(true); // WIP never reset

      const after = daemon2.repos.subAgents.getById(hot.id)!;
      expect(after.status).toBe("running");
      expect(after.interruptedAt).toBeNull();
      // Same round card(s), no duplicate C-xxx card created.
      expect(cardIdsOf(daemon2, hot.id)).toEqual(cardsBefore);
      expect(daemon2.repos.subAgents.getRestartResumeState(hot.id).streak).toBe(1);
      expect(systemNotices(daemon2, hot.id).some((t) => t.includes("已自动原位续跑中断的任务"))).toBe(true);

      for (const sa of [idle, review, failed]) {
        expect(calls2.some((c) => c.cwd === sa.worktreePath)).toBe(false);
      }
      expect(daemon2.repos.subAgents.getById(idle.id)!.status).toBe("waiting");
      expect(daemon2.repos.subAgents.getById(review.id)!.status).toBe("review");
      expect(daemon2.repos.subAgents.getById(failed.id)!.status).toBe("failed");
    } finally {
      await daemon2.stop();
    }
  }, 30_000);

  test("T89.3 stop/crash path: running Worker with unfinished checklist is auto-resumed; user-stopped and checklist-less Workers stay waiting", async () => {
    const tempRoot = createTempDir("anna-t89-crash-");
    tempDirs.push(tempRoot);
    const annaHome = join(tempRoot, ".anna");
    const repoDir = await createTestGitRepo(tempRoot, "CrashResumeRepo");

    const calls1: TurnCall[] = [];
    const daemon1 = bootDaemon(annaHome, blockingHandler(calls1));
    daemon1.start();
    const proj = await daemon1.projectService.createProject({ name: "CrashResumeRepo", rootPath: repoDir });
    const spawn = (code: string, checklist?: Array<{ title: string }>) =>
      daemon1.lifecycleService.spawnSubAgent({
        projectId: proj.id,
        code,
        taskTitle: `${code} 任务`,
        specMd: `${code} spec`,
        ...(checklist ? { checklist } : {}),
        autoStart: true,
      });
    const victim = await spawn("CRASH-C028", [{ title: "未完成子项" }]);
    const stoppedByUser = await spawn("STOPPED-C028", [{ title: "用户停止子项" }]);
    const noChecklist = await spawn("NOCHK-C028");
    await waitUntil(() => calls1.length >= 3, 5_000);

    await daemon1.lifecycleService.controlSubAgent({ subAgentId: stoppedByUser.id, action: "pause" });
    await waitUntil(() => !daemon1.commandBus.isConversationBusy(`subagent:${stoppedByUser.id}`), 5_000);
    await daemon1.stop(); // graceful stop leaves in-flight Workers `running` (same as a crash)

    const calls2: TurnCall[] = [];
    const daemon2 = bootDaemon(annaHome, completingHandler(calls2));
    try {
      daemon2.start();
      const report = await daemon2.waitForStartupRecovery();
      expect(report?.autoResumedWorkers).toEqual([victim.id]);

      await waitUntil(
        () =>
          calls2.length >= 1 &&
          daemon2.repos.subAgents.getById(victim.id)!.status !== "running" &&
          !daemon2.commandBus.isConversationBusy(`subagent:${victim.id}`),
        5_000,
      );
      await Bun.sleep(150);
      expect(calls2.length).toBe(1);
      expect(calls2[0]!.cwd).toBe(victim.worktreePath);
      expect(calls2[0]!.prompt).toContain("CRASH-C028 spec");
      // Clean completion of the resumed turn breaks the consecutive streak.
      expect(daemon2.repos.subAgents.getRestartResumeState(victim.id).streak).toBe(0);

      expect(daemon2.repos.subAgents.getById(stoppedByUser.id)!.status).toBe("waiting");
      expect(daemon2.repos.subAgents.getById(noChecklist.id)!.status).toBe("waiting");
      expect(calls2.some((c) => c.cwd === stoppedByUser.worktreePath || c.cwd === noChecklist.worktreePath)).toBe(false);
    } finally {
      await daemon2.stop();
    }
  }, 30_000);

  test("T89.4 safety valve: ≤2 consecutive restart auto-resumes per round, then waiting + single explicit warning; manual resume re-arms", async () => {
    const tempRoot = createTempDir("anna-t89-valve-");
    tempDirs.push(tempRoot);
    const annaHome = join(tempRoot, ".anna");
    const repoDir = await createTestGitRepo(tempRoot, "ValveRepo");

    const calls: TurnCall[] = [];
    let daemon = bootDaemon(annaHome, blockingHandler(calls));
    daemon.start();
    const proj = await daemon.projectService.createProject({ name: "ValveRepo", rootPath: repoDir });
    const worker: SubAgentDTO = await daemon.lifecycleService.spawnSubAgent({
      projectId: proj.id,
      code: "LOOP-C028",
      taskTitle: "每次续跑都会被重启打断",
      specMd: "LOOP spec",
      checklist: [{ title: "永远做不完的子项" }],
      autoStart: true,
    });
    await waitUntil(() => calls.length >= 1, 5_000);
    const cards = cardIdsOf(daemon, worker.id);
    await daemon.stop();

    try {
      // Boot #2 and #3: consecutive auto-resumes 1/2 and 2/2 (each resumed turn interrupted again).
      for (const expectedStreak of [1, 2]) {
        const before = calls.length;
        daemon = bootDaemon(annaHome, blockingHandler(calls));
        daemon.start();
        const report = await daemon.waitForStartupRecovery();
        expect(report?.autoResumedWorkers).toEqual([worker.id]);
        await waitUntil(() => calls.length === before + 1, 5_000);
        expect(daemon.repos.subAgents.getRestartResumeState(worker.id).streak).toBe(expectedStreak);
        expect(cardIdsOf(daemon, worker.id)).toEqual(cards);
        await daemon.stop();
      }

      // Boot #4: valve trips → no CLI launch, stays waiting (still 1-click resumable), explicit warning.
      let before = calls.length;
      daemon = bootDaemon(annaHome, blockingHandler(calls));
      daemon.start();
      let report = await daemon.waitForStartupRecovery();
      await Bun.sleep(150);
      expect(report?.autoResumedWorkers).toEqual([]);
      expect(report?.workerResumeCapped).toEqual([worker.id]);
      expect(calls.length).toBe(before);
      let sa = daemon.repos.subAgents.getById(worker.id)!;
      expect(sa.status).toBe("waiting");
      expect(sa.interruptedAt).not.toBeNull();
      const warnings = systemNotices(daemon, worker.id).filter((t) => t.includes("为防止重启死循环已停止自动续跑"));
      expect(warnings.length).toBe(1);
      expect(warnings[0]).toContain("上限 2 次");
      await daemon.stop();

      // Boot #5: still capped, silently (no repeated warning spam).
      daemon = bootDaemon(annaHome, blockingHandler(calls));
      daemon.start();
      report = await daemon.waitForStartupRecovery();
      await Bun.sleep(100);
      expect(report?.autoResumedWorkers).toEqual([]);
      expect(report?.workerResumeCapped).toEqual([]);
      expect(calls.length).toBe(before);
      expect(
        systemNotices(daemon, worker.id).filter((t) => t.includes("为防止重启死循环已停止自动续跑")).length,
      ).toBe(1);

      // Manual 1-click resume re-arms the valve (streak reset) and resumes in place.
      const res = await daemon.resumeInterruptedWorkers({ subAgentIds: [worker.id] });
      expect(res.resumedWorkerIds).toEqual([worker.id]);
      await waitUntil(() => calls.length === before + 1, 5_000);
      expect(daemon.repos.subAgents.getRestartResumeState(worker.id).streak).toBe(0);
      expect(calls[calls.length - 1]!.prompt.split("[ANNA Restart Recovery]").length - 1).toBe(1);
      await daemon.stop();

      // Boot #6: interrupted again after manual re-arm → auto-resume allowed again (1/2).
      before = calls.length;
      daemon = bootDaemon(annaHome, blockingHandler(calls));
      daemon.start();
      report = await daemon.waitForStartupRecovery();
      expect(report?.autoResumedWorkers).toEqual([worker.id]);
      await waitUntil(() => calls.length === before + 1, 5_000);
      sa = daemon.repos.subAgents.getById(worker.id)!;
      expect(sa.status).toBe("running");
      expect(daemon.repos.subAgents.getRestartResumeState(worker.id).streak).toBe(1);
      expect(cardIdsOf(daemon, worker.id)).toEqual(cards);
    } finally {
      await daemon.stop();
    }
  }, 60_000);

  test("T89.5 opt-in ledger mode caps Worker restart retries at the same ≤2 valve", async () => {
    const tempRoot = createTempDir("anna-t89-ledger-");
    tempDirs.push(tempRoot);
    const annaHome = join(tempRoot, ".anna");
    const repoDir = await createTestGitRepo(tempRoot, "LedgerRepo");

    const daemon1 = bootDaemon(annaHome, completingHandler([]));
    daemon1.start();
    const proj = await daemon1.projectService.createProject({ name: "LedgerRepo", rootPath: repoDir });
    const worker = await daemon1.lifecycleService.spawnSubAgent({
      projectId: proj.id,
      code: "LEDGER-C028",
      taskTitle: "ledger capped",
      checklist: [{ title: "子项" }],
      autoStart: false,
    });
    daemon1.repos.subAgents.update(worker.id, { status: "running" });
    daemon1.repos.recovery.recordTurnStart({
      conversationKey: `subagent:${worker.id}`,
      channel: "sub_agent",
      projectId: proj.id,
      subAgentId: worker.id,
      turnId: "turn-ledger-loop",
      originalPrompt: "ledger loop task",
      externalSid: "sid-ledger",
      worktreePath: worker.worktreePath,
      maxRetries: 3,
    });
    daemon1.repos.recovery.markResuming(`subagent:${worker.id}`, 2);
    await daemon1.stop();

    const calls: TurnCall[] = [];
    const daemon2 = new AnnaDaemon({
      annaHome,
      port: 0,
      writeDiscoveryFile: false,
      startBackgroundTimers: false,
      networkRecoveryOptions: { probe: async () => true },
      startupRecoveryOptions: { enabled: true, cooldownMs: 0 },
    });
    for (const cli of ["claude", "codex", "opencode", "antigravity"] as const) {
      daemon2.driverFactory.setDriverOverride(cli, new ContractFixtureCliDriver(cli, completingHandler(calls)));
    }
    try {
      daemon2.start();
      const report = await daemon2.waitForStartupRecovery();
      await Bun.sleep(150);
      expect(report?.exhausted).toContain(`subagent:${worker.id}`);
      expect(report?.resumed).toEqual([]);
      expect(report?.autoResumedWorkers).toEqual([]);
      expect(calls.length).toBe(0);
      expect(daemon2.repos.subAgents.getById(worker.id)!.status).toBe("waiting");
    } finally {
      await daemon2.stop();
    }
  }, 30_000);
});
