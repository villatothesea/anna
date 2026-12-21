/**
 * T129 (C-237): First-class ANNA global orchestrator startup recovery (parity with Workers).
 *
 * Covers:
 *  - T129.1 Prompt helpers (`[ANNA Startup Recovery]` preamble, `wasReplying` wording, non-nesting strip)
 *  - T129.2 Mid-reply (`replying`) interruption on default settings → auto-resumes with preserved `externalSid`
 *           and `[ANNA Startup Recovery]`, then automatically drains queued follow-up user messages
 *  - T129.3 Strategy A `system.hotRestart` preserves ANNA's interrupted turn (`restart_pending` + `wasReplying`)
 *           instead of cancelling it, and successor daemon auto-resumes in place
 *  - T129.4 Settled (`completed`) turns never falsely re-trigger on restart; standalone unconsumed `chat_queue`
 *           user messages on `anna:global` are auto-drained on boot
 *  - T129.5 User manual stop (`chat.abort` / `bot.stop`) is strictly honored and never resurrected on restart
 *  - T129.6 Single-recovery anti-loop cap (max 1 automatic recovery per interrupted turn), zero spam on
 *           subsequent boots, and hot-restart mid-recovery preserves attempt count
 */
import { afterAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { AnnaDaemon } from "../src/daemon.ts";
import { ContractFixtureCliDriver, type FixtureTurnHandler } from "../src/harness/driver-factory.ts";
import {
  buildAnnaStartupRecoveryPrompt,
  STARTUP_RECOVERY_PREAMBLE,
  stripRestartRecoveryPreamble,
} from "../src/orchestrator/startup-recovery.ts";
import { createTempDir, TestWsClient, waitUntil } from "./helpers.ts";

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

interface AnnaTurnCall {
  prompt: string;
  externalSid: string | null | undefined;
}

function installFixtures(daemon: AnnaDaemon, handler: FixtureTurnHandler): void {
  for (const cli of ["claude", "codex", "opencode", "antigravity"] as const) {
    daemon.driverFactory.setDriverOverride(cli, new ContractFixtureCliDriver(cli, handler));
  }
}

/** Boots a daemon with default settings (no `startupRecoveryOptions.enabled` override). */
function bootDefaultDaemon(
  annaHome: string,
  handler: FixtureTurnHandler,
  extra?: { onHotRestart?: () => Promise<void> },
): AnnaDaemon {
  const daemon = new AnnaDaemon({
    annaHome,
    port: 0,
    writeDiscoveryFile: false,
    startBackgroundTimers: false,
    networkRecoveryOptions: { probe: async () => true },
    ...(extra?.onHotRestart ? { onHotRestart: extra.onHotRestart } : {}),
  });
  installFixtures(daemon, handler);
  return daemon;
}

function annaSystemNotices(daemon: AnnaDaemon): string[] {
  return daemon.repos.messages
    .listHistory({ channel: "anna", limit: 50 })
    .messages.filter((m) => m.senderKind === "system")
    .map((m) => m.contentMd);
}

describe("T129 (C-237): ANNA global orchestrator startup recovery", () => {
  test("T129.1 prompt helpers include [ANNA Startup Recovery], reflect mid-reply cause, and never nest wrappers", () => {
    const first = buildAnnaStartupRecoveryPrompt({
      originalPrompt: "请帮我检查所有 Worker 的当前状态并汇总",
      reason: "running",
      wasReplying: true,
    });
    expect(first.startsWith(STARTUP_RECOVERY_PREAMBLE)).toBe(true);
    expect(first).toContain("回复中途");
    expect(first).toContain("请帮我检查所有 Worker 的当前状态并汇总");

    const second = buildAnnaStartupRecoveryPrompt({
      originalPrompt: first,
      reason: "restart_pending",
      wasReplying: false,
    });
    expect(second.split(STARTUP_RECOVERY_PREAMBLE).length - 1).toBe(1);
    expect(stripRestartRecoveryPreamble(second)).toBe("请帮我检查所有 Worker 的当前状态并汇总");
  });

  test("T129.2 default boot auto-resumes ANNA interrupted mid-reply with preserved externalSid and drains queued follow-up", async () => {
    const tempRoot = createTempDir("anna-t129-replying-");
    tempDirs.push(tempRoot);
    const annaHome = join(tempRoot, ".anna");

    let enteredReplying = false;
    const daemon1 = bootDefaultDaemon(annaHome, async (req) => {
      const sid = req.externalSid ?? "sid-anna-replying-c237";
      req.onEvent({ type: "session_id", sessionId: sid });
      req.onEvent({ type: "delta", text: "正在汇总最新进度，先看第一部分..." });
      enteredReplying = true;
      await new Promise<void>((resolve) => {
        if (req.signal?.aborted) return resolve();
        req.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      return {
        text: "正在汇总最新进度，先看第一部分...",
        externalSid: sid,
        costUsd: 0,
        exitCode: 130,
        aborted: true,
      };
    });

    let daemon2: AnnaDaemon | null = null;
    try {
      const info1 = daemon1.start();
      const c1 = await TestWsClient.connect(info1.wsUrl, info1.token);

      await c1.call("chat.send", { channel: "anna", text: "汇总今天所有已完成卡片" });
      await waitUntil(() => enteredReplying, 5_000);
      expect(daemon1.commandBus.isTurnReplying("anna:global")).toBe(true);

      const recBeforeStop = daemon1.repos.recovery.getByConversationKey("anna:global");
      expect(recBeforeStop?.status).toBe("active");
      expect(recBeforeStop?.wasReplying).toBe(true);
      expect(recBeforeStop?.externalSid).toBe("sid-anna-replying-c237");

      // Queue a follow-up user message while ANNA is replying (downgraded to queue cleanly)
      const followUp = await c1.call("chat.send", {
        channel: "anna",
        text: "再顺便确认一下发版状态",
        deliveryMode: "queue",
      });
      expect(followUp.queued).not.toBeNull();

      await c1.close();
      await daemon1.stop();

      // Boot #2 with DEFAULT settings (autoResumeOnRestart untouched)
      const calls2: AnnaTurnCall[] = [];
      daemon2 = bootDefaultDaemon(annaHome, async (req) => {
        calls2.push({ prompt: req.prompt, externalSid: req.externalSid });
        return {
          text: `主控已完成第 ${calls2.length} 轮回复`,
          externalSid: req.externalSid ?? "sid-anna-replying-c237",
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      });
      daemon2.start();
      const report = await daemon2.waitForStartupRecovery();
      expect(report?.autoResumedAnna).toBe(true);
      expect(report?.annaResumeCapped).toBe(false);
      expect(report?.resumed).toContain("anna:global");

      // Both interrupted turn AND queued follow-up complete in order
      await waitUntil(
        () => calls2.length >= 2 && !daemon2!.commandBus.isConversationBusy("anna:global"),
        8_000,
      );

      expect(calls2[0]!.externalSid).toBe("sid-anna-replying-c237");
      expect(calls2[0]!.prompt).toContain(STARTUP_RECOVERY_PREAMBLE);
      expect(calls2[0]!.prompt).toContain("回复中途");
      expect(calls2[0]!.prompt).toContain("汇总今天所有已完成卡片");

      expect(calls2[1]!.externalSid).toBe("sid-anna-replying-c237");
      expect(calls2[1]!.prompt).toBe("再顺便确认一下发版状态");

      expect(daemon2.repos.recovery.getByConversationKey("anna:global")?.status).toBe("completed");
      expect(daemon2.repos.chatQueue.count("anna:global")).toBe(0);
      expect(
        annaSystemNotices(daemon2).some((t) => t.includes("主控回复中途被中断，已自动原地续跑")),
      ).toBe(true);
    } finally {
      await daemon1.stop();
      await daemon2?.stop();
    }
  }, 30_000);

  test("T129.3 Strategy A hotRestart preserves ANNA's interrupted turn (never marks cancelled) and auto-resumes on reboot", async () => {
    const tempRoot = createTempDir("anna-t129-hotrestart-");
    tempDirs.push(tempRoot);
    const annaHome = join(tempRoot, ".anna");

    let enteredReplying = false;
    let resolveStopped: (() => void) | null = null;
    const stopped = new Promise<void>((r) => {
      resolveStopped = r;
    });

    const daemon1 = bootDefaultDaemon(
      annaHome,
      async (req) => {
        const sid = req.externalSid ?? "sid-anna-hot-c237";
        req.onEvent({ type: "session_id", sessionId: sid });
        req.onEvent({ type: "delta", text: "热重启前正在输出回复..." });
        enteredReplying = true;
        await new Promise<void>((resolve) => {
          if (req.signal?.aborted) return resolve();
          req.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return {
          text: "热重启前正在输出回复...",
          externalSid: sid,
          costUsd: 0,
          exitCode: 130,
          aborted: true,
        };
      },
      {
        onHotRestart: async () => {
          await daemon1.stop();
          resolveStopped?.();
        },
      },
    );

    let daemon2: AnnaDaemon | null = null;
    try {
      const info1 = daemon1.start();
      const c1 = await TestWsClient.connect(info1.wsUrl, info1.token);
      await c1.call("chat.send", { channel: "anna", text: "热重启前未完成的主控请求" });
      await waitUntil(() => enteredReplying, 5_000);

      const restart = await daemon1.requestHotRestart({ confirmInterruptRunning: true });
      expect(restart.status).toBe("restarting");
      await c1.close();
      await stopped;

      // Boot #2: verify persisted restart_pending row was NOT wiped by hotRestart and auto-resumes!
      const calls2: AnnaTurnCall[] = [];
      daemon2 = bootDefaultDaemon(annaHome, async (req) => {
        calls2.push({ prompt: req.prompt, externalSid: req.externalSid });
        return {
          text: "热重启后主控已无缝续跑回复完成",
          externalSid: req.externalSid ?? "sid-anna-hot-c237",
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      });

      const persistedRow = daemon2.repos.recovery.getByConversationKey("anna:global");
      expect(persistedRow?.status).toBe("active");
      expect(persistedRow?.reason).toBe("restart_pending");
      expect(persistedRow?.wasReplying).toBe(true);
      expect(persistedRow?.externalSid).toBe("sid-anna-hot-c237");

      daemon2.start();
      const report = await daemon2.waitForStartupRecovery();
      expect(report?.autoResumedAnna).toBe(true);
      expect(report?.resumed).toContain("anna:global");

      await waitUntil(
        () => calls2.length >= 1 && !daemon2!.commandBus.isConversationBusy("anna:global"),
        5_000,
      );
      expect(calls2.length).toBe(1);
      expect(calls2[0]!.externalSid).toBe("sid-anna-hot-c237");
      expect(calls2[0]!.prompt).toContain(STARTUP_RECOVERY_PREAMBLE);
      expect(calls2[0]!.prompt).toContain("热重启前未完成的主控请求");
      expect(daemon2.repos.recovery.getByConversationKey("anna:global")?.status).toBe("completed");
    } finally {
      await daemon1.stop();
      await daemon2?.stop();
    }
  }, 30_000);

  test("T129.4 settled turns never re-trigger on restart; unconsumed persisted anna:global queue messages drain automatically", async () => {
    const tempRoot = createTempDir("anna-t129-settled-");
    tempDirs.push(tempRoot);
    const annaHome = join(tempRoot, ".anna");

    const daemon1 = bootDefaultDaemon(annaHome, async (req) => {
      req.onEvent({ type: "session_id", sessionId: "sid-anna-settled" });
      req.onEvent({ type: "delta", text: "已经完整答复完毕。" });
      return {
        text: "已经完整答复完毕。",
        externalSid: "sid-anna-settled",
        costUsd: 0,
        exitCode: 0,
        aborted: false,
      };
    });

    let daemon2: AnnaDaemon | null = null;
    let daemon3: AnnaDaemon | null = null;
    try {
      const info1 = daemon1.start();
      const c1 = await TestWsClient.connect(info1.wsUrl, info1.token);
      await c1.call("chat.send", { channel: "anna", text: "第一轮正常完成的对话" });
      await waitUntil(
        () =>
          !daemon1.commandBus.isConversationBusy("anna:global") &&
          daemon1.repos.recovery.getByConversationKey("anna:global")?.status === "completed",
        5_000,
      );
      const replyCountBefore = daemon1.repos.messages
        .listHistory({ channel: "anna", limit: 20 })
        .messages.filter((m) => m.senderKind === "anna").length;
      expect(replyCountBefore).toBe(1);
      await c1.close();
      await daemon1.stop();

      // Part A: Reboot after clean settlement → ZERO CLI calls, ZERO duplicate replies
      const calls2: AnnaTurnCall[] = [];
      daemon2 = bootDefaultDaemon(annaHome, async (req) => {
        calls2.push({ prompt: req.prompt, externalSid: req.externalSid });
        return {
          text: "不应被误触发",
          externalSid: req.externalSid ?? "sid-anna-settled",
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      });
      daemon2.start();
      const report2 = await daemon2.waitForStartupRecovery();
      await Bun.sleep(200);
      expect(report2?.autoResumedAnna).toBe(false);
      expect(report2?.resumed).toEqual([]);
      expect(calls2.length).toBe(0);
      expect(
        daemon2.repos.messages
          .listHistory({ channel: "anna", limit: 20 })
          .messages.filter((m) => m.senderKind === "anna").length,
      ).toBe(1);

      // Part B: Seed an unconsumed persisted user message in anna:global chat_queue and restart
      daemon2.repos.chatQueue.enqueue({
        conversationKey: "anna:global",
        channel: "anna",
        projectId: null,
        subAgentId: null,
        text: "重启前刚排队的未消费用户消息",
        mode: "queue",
      });
      await daemon2.stop();
      daemon2 = null;

      const calls3: AnnaTurnCall[] = [];
      daemon3 = bootDefaultDaemon(annaHome, async (req) => {
        calls3.push({ prompt: req.prompt, externalSid: req.externalSid });
        return {
          text: "已消费重启前排队的请求",
          externalSid: req.externalSid ?? "sid-anna-settled",
          costUsd: 0,
          exitCode: 0,
          aborted: false,
        };
      });
      daemon3.start();
      const report3 = await daemon3.waitForStartupRecovery();
      expect(report3?.autoResumedAnna).toBe(true);
      expect(report3?.annaDrainedQueue).toBe(true);
      await waitUntil(
        () => calls3.length >= 1 && !daemon3!.commandBus.isConversationBusy("anna:global"),
        5_000,
      );
      expect(calls3.length).toBe(1);
      expect(calls3[0]!.externalSid).toBe("sid-anna-settled");
      expect(calls3[0]!.prompt).toBe("重启前刚排队的未消费用户消息");
      expect(daemon3.repos.chatQueue.count("anna:global")).toBe(0);
    } finally {
      await daemon1.stop();
      await daemon2?.stop();
      await daemon3?.stop();
    }
  }, 30_000);

  test("T129.5 manual_stop (chat.abort / bot.stop) is strictly respected and NEVER resurrected after restart", async () => {
    const tempRoot = createTempDir("anna-t129-manual-stop-");
    tempDirs.push(tempRoot);
    const annaHome = join(tempRoot, ".anna");

    let enteredReplying = false;
    const daemon1 = bootDefaultDaemon(annaHome, async (req) => {
      req.onEvent({ type: "session_id", sessionId: "sid-anna-manual-stop" });
      req.onEvent({ type: "delta", text: "输出一半..." });
      enteredReplying = true;
      await new Promise<void>((resolve) => {
        if (req.signal?.aborted) return resolve();
        req.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      return {
        text: "输出一半...",
        externalSid: "sid-anna-manual-stop",
        costUsd: 0,
        exitCode: 0,
        aborted: true,
      };
    });

    let daemon2: AnnaDaemon | null = null;
    try {
      const info1 = daemon1.start();
      const c1 = await TestWsClient.connect(info1.wsUrl, info1.token);
      await c1.call("chat.send", { channel: "anna", text: "用户将手动中止的长回复" });
      await waitUntil(() => enteredReplying, 5_000);

      // User explicitly clicks Stop (`chat.abort`)
      const aborted = await c1.call("chat.abort", { channel: "anna" });
      expect(aborted.aborted).toBe(true);
      await waitUntil(() => !daemon1.commandBus.isConversationBusy("anna:global"), 5_000);
      expect(daemon1.repos.recovery.getByConversationKey("anna:global")?.status).toBe("cancelled");

      await c1.close();
      await daemon1.stop();

      // Reboot with default settings → MUST NOT resurrect
      let boot2Calls = 0;
      daemon2 = bootDefaultDaemon(annaHome, async () => {
        boot2Calls += 1;
        return { text: "must not run", externalSid: null, costUsd: 0, exitCode: 0, aborted: false };
      });
      daemon2.start();
      const report = await daemon2.waitForStartupRecovery();
      await Bun.sleep(200);

      expect(report?.autoResumedAnna).toBe(false);
      expect(report?.resumed).toEqual([]);
      expect(boot2Calls).toBe(0);
    } finally {
      await daemon1.stop();
      await daemon2?.stop();
    }
  }, 30_000);

  test("T129.6 anti-loop cap: at most 1 automatic recovery per interrupted turn, no repeated spam on later boots, hotRestart preserves attempt count", async () => {
    const tempRoot = createTempDir("anna-t129-antiloop-");
    tempDirs.push(tempRoot);
    const annaHome = join(tempRoot, ".anna");

    const blockingCalls: AnnaTurnCall[] = [];
    const makeBlocking = (): FixtureTurnHandler => async (req) => {
      blockingCalls.push({ prompt: req.prompt, externalSid: req.externalSid });
      const sid = req.externalSid ?? "sid-anna-loop-c237";
      req.onEvent({ type: "session_id", sessionId: sid });
      req.onEvent({ type: "delta", text: "处理中..." });
      await new Promise<void>((resolve) => {
        if (req.signal?.aborted) return resolve();
        req.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      return { text: "处理中...", externalSid: sid, costUsd: 0, exitCode: 130, aborted: true };
    };

    let daemon: AnnaDaemon | null = null;
    try {
      // Boot #1: initial turn interrupted mid-reply
      daemon = bootDefaultDaemon(annaHome, makeBlocking());
      const info1 = daemon.start();
      const c1 = await TestWsClient.connect(info1.wsUrl, info1.token);
      await c1.call("chat.send", { channel: "anna", text: "会连续遭遇重启的主控回合" });
      await waitUntil(() => blockingCalls.length === 1, 5_000);
      await c1.close();
      await daemon.stop();

      // Boot #2: 1st (and only) automatic recovery fires → then interrupted AGAIN via hotRestart!
      let resolveHotStopped: (() => void) | null = null;
      const hotStopped = new Promise<void>((r) => {
        resolveHotStopped = r;
      });
      const daemon2 = bootDefaultDaemon(annaHome, makeBlocking(), {
        onHotRestart: async () => {
          await daemon2.stop();
          resolveHotStopped?.();
        },
      });
      daemon = daemon2;
      daemon2.start();
      const report2 = await daemon2.waitForStartupRecovery();
      expect(report2?.autoResumedAnna).toBe(true);
      expect(report2?.annaResumeCapped).toBe(false);
      await waitUntil(() => blockingCalls.length === 2, 5_000);
      expect(blockingCalls[1]!.externalSid).toBe("sid-anna-loop-c237");
      expect(blockingCalls[1]!.prompt).toContain(STARTUP_RECOVERY_PREAMBLE);
      expect(daemon2.repos.recovery.getByConversationKey("anna:global")?.attempts).toBe(1);

      // Hot restart mid-recovery MUST preserve `attempts = 1`!
      await daemon2.requestHotRestart({ confirmInterruptRunning: true });
      await hotStopped;

      // Boot #3: cap (1/1) trips → ZERO CLI launches, marked exhausted, single amber warning
      daemon = bootDefaultDaemon(annaHome, makeBlocking());
      expect(daemon.repos.recovery.getByConversationKey("anna:global")?.attempts).toBe(1);
      daemon.start();
      const report3 = await daemon.waitForStartupRecovery();
      await Bun.sleep(200);
      expect(report3?.autoResumedAnna).toBe(false);
      expect(report3?.annaResumeCapped).toBe(true);
      expect(report3?.exhausted).toContain("anna:global");
      expect(blockingCalls.length).toBe(2);
      expect(daemon.repos.recovery.getByConversationKey("anna:global")?.status).toBe("exhausted");
      const warnings3 = annaSystemNotices(daemon).filter((t) =>
        t.includes("已达到自动恢复上限（1/1 次）"),
      );
      expect(warnings3.length).toBe(1);
      await daemon.stop();

      // Boot #4: still exhausted → silently skipped, zero CLI launches, no duplicate warning spam
      daemon = bootDefaultDaemon(annaHome, makeBlocking());
      daemon.start();
      const report4 = await daemon.waitForStartupRecovery();
      await Bun.sleep(150);
      expect(report4?.autoResumedAnna).toBe(false);
      expect(report4?.annaResumeCapped).toBe(false);
      expect(report4?.exhausted).toEqual([]);
      expect(blockingCalls.length).toBe(2);
      const warnings4 = annaSystemNotices(daemon).filter((t) =>
        t.includes("已达到自动恢复上限（1/1 次）"),
      );
      expect(warnings4.length).toBe(1);
    } finally {
      await daemon?.stop();
    }
  }, 45_000);
});
