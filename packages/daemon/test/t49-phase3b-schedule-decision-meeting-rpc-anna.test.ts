import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AnnaServerEvent } from "@anna/shared";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

async function callAnnaMcpTool(
  httpUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ status: number; isError: boolean; data: Record<string, unknown> }> {
  const res = await fetch(`${httpUrl}/mcp?st=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const body = (await res.json()) as {
    result?: { isError?: boolean; content?: Array<{ text: string }> };
  };
  const text = body.result?.content?.[0]?.text ?? "{}";
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, isError: Boolean(body.result?.isError), data };
}

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

describe("T49: Two-Tier Architecture Phase 3B — Schedule, DecisionGate, Meeting & RPC Rebound to ANNA (Zero CaptainService Runtime Deps)", () => {
  test("P3B-1: Schedule triggers wake ANNA with projectId context, queue non-disruptively behind human messages when busy, and support MCP create/list/delete", async () => {
    const seenTurns: Array<{ role: string; scope?: string; prompt: string }> = [];
    let releaseBlockingTurn: (() => void) | null = null;
    let blockingTurnStarted = false;

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        seenTurns.push({
          role: req.env.ANNA_ROLE ?? "unknown",
          scope: req.sessionScopeKey,
          prompt: req.prompt,
        });
        if (req.prompt.includes("[HOLD_ANNA_BUSY]")) {
          blockingTurnStarted = true;
          await new Promise<void>((resolve) => {
            releaseBlockingTurn = resolve;
          });
          return { text: "BLOCKING_DONE", externalSid: "sid-anna-sched", costUsd: 0, exitCode: 0, aborted: false };
        }
        return { text: `ANNA_ACK:${req.prompt.slice(0, 60)}`, externalSid: "sid-anna-sched", costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "SchedProj");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "SchedProj",
        rootPath: repoDir,
        orchestratorCli: "claude",
      });

      // 1. Legacy project-targeted schedule still executes via ANNA with explicit project context & debrief card
      const { schedule: projSched } = await client.call("schedule.upsert", {
        name: "早报巡检",
        targetKind: "project",
        projectId: project.id,
        triggerKind: "interval",
        intervalMinutes: 60,
        prompt: "检查今日测试与构建状态",
        sessionMode: "reuse",
        resultsTo: "debrief",
        enabled: true,
      });

      const run1 = await client.call("schedule.runNow", { scheduleId: projSched.id });
      expect(run1.run.status).toBe("ok");
      expect(seenTurns.length).toBe(1);
      expect(seenTurns[0]!.role).toBe("global");
      expect(seenTurns[0]!.scope).toBe("anna:global");
      expect(seenTurns[0]!.prompt).toContain(`[项目上下文: SchedProj (${project.id})]`);
      expect(seenTurns[0]!.prompt).toContain("[定时任务 · 早报巡检]");
      expect(seenTurns[0]!.prompt).toContain("检查今日测试与构建状态");
      expect(
        env.daemon.repos.messages.listHistory({ channel: "project", projectId: project.id }).messages.length,
      ).toBe(0);
      expect(
        env.daemon.repos.messages
          .listHistory({ channel: "anna", limit: 20 })
          .messages.some(
            (m) =>
              m.senderName === "ANNA · 定时简报" &&
              m.projectId === project.id &&
              m.contentMd.includes("早报巡检"),
          ),
      ).toBe(true);

      // Deprecated group:* resultsTo is normalized safely to 'bot'
      const normSched = env.daemon.schedulerService.upsert({
        name: "GroupCompat",
        targetKind: "anna",
        projectId: project.id,
        triggerKind: "interval",
        intervalMinutes: 30,
        prompt: "ping",
        resultsTo: "group:legacy-1",
      });
      expect(normSched.resultsTo).toBe("bot");

      // 2. Non-interrupting queueing + human-priority when ANNA is busy
      await client.call("chat.send", {
        channel: "anna",
        text: "[HOLD_ANNA_BUSY] 正在处理用户主线任务",
      });
      await waitUntil(() => blockingTurnStarted, 5_000);
      expect(env.daemon.commandBus.isConversationBusy("anna:global")).toBe(true);

      // Fire schedule while ANNA is busy -> MUST queue (NOT interrupt!)
      const busyRun = await client.call("schedule.runNow", { scheduleId: projSched.id });
      expect(busyRun.run.status).toBe("ok");
      expect(busyRun.run.outputSummary).toContain("已排队");
      expect(env.daemon.commandBus.isConversationBusy("anna:global")).toBe(true);

      // Human queues a follow-up message AFTER the schedule queued -> human MUST preempt schedule!
      const humanQueued = await client.call("chat.send", {
        channel: "anna",
        text: "人类优先插队消息",
        deliveryMode: "queue",
      });
      expect(humanQueued.queued).not.toBeNull();
      const queuedOrder = env.daemon.repos.chatQueue.list("anna:global");
      expect(queuedOrder.length).toBe(2);
      expect(queuedOrder[0]!.text).toBe("人类优先插队消息");
      expect(queuedOrder[1]!.routedFrom).toBe("schedule_trigger");

      // Release blocking turn -> human turn runs BEFORE scheduled turn
      const turnsBeforeRelease = seenTurns.length;
      releaseBlockingTurn!();
      await waitUntil(
        () =>
          seenTurns.length >= turnsBeforeRelease + 2 &&
          !env.daemon.commandBus.isConversationBusy("anna:global") &&
          env.daemon.repos.chatQueue.count("anna:global") === 0,
        8_000,
      );
      expect(seenTurns[turnsBeforeRelease]!.prompt).toContain("人类优先插队消息");
      expect(seenTurns[turnsBeforeRelease + 1]!.prompt).toContain("[定时任务 · 早报巡检]");
      expect(seenTurns[turnsBeforeRelease + 1]!.prompt).toContain(`[项目上下文: SchedProj (${project.id})]`);
      expect(seenTurns.every((t) => t.role === "global")).toBe(true);

      // 3. ANNA MCP create / list / delete schedule end-to-end
      const annaMcp = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });
      const createdMcp = await callAnnaMcpTool(env.httpUrl, annaMcp.token, "anna_create_schedule", {
        name: "MCP直控巡检",
        projectId: "SchedProj",
        triggerKind: "interval",
        intervalMinutes: 45,
        prompt: "巡检项目依赖",
      });
      expect(createdMcp.status).toBe(200);
      expect(createdMcp.isError).toBe(false);
      const createdId = String(createdMcp.data.id ?? "");
      expect(createdId).toBeTruthy();
      expect(createdMcp.data.projectId).toBe(project.id);

      const listedMcp = await callAnnaMcpTool(env.httpUrl, annaMcp.token, "anna_list_schedules", {
        projectId: project.id,
      });
      expect(listedMcp.isError).toBe(false);
      const listArr = (listedMcp.data.schedules as Array<{ id: string }>) ?? [];
      expect(listArr.some((s) => s.id === createdId)).toBe(true);

      const deletedMcp = await callAnnaMcpTool(env.httpUrl, annaMcp.token, "anna_delete_schedule", {
        scheduleId: createdId,
      });
      expect(deletedMcp.isError).toBe(false);
      expect(deletedMcp.data.deleted).toBe(true);

      const afterDelete = await client.call("schedule.list", { projectId: project.id });
      expect(afterDelete.schedules.some((s) => s.id === createdId)).toBe(false);

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);

  test("P3B-2: DecisionGate creation & resolution stay strictly on channel='anna' with projectId and push back resolved project cards to ANNA", async () => {
    const annaPrompts: string[] = [];
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        if (req.env.ANNA_ROLE === "global") {
          annaPrompts.push(req.prompt);
        }
        return { text: "ANNA received decision", externalSid: "sid-dec", costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "DecProj");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "DecProj",
        rootPath: repoDir,
        orchestratorCli: "claude",
      });

      // 1. Project-level card posts to channel='anna' (NOT 'project')
      const created = env.daemon.decisionGate.createCard({
        projectId: project.id,
        sourceKind: "mcp_ask",
        category: "Architecture",
        title: "选择缓存方案",
        description: "内存 LRU 还是 SQLite 缓存？",
        options: [
          { id: "lru", label: "内存 LRU", sub: "零磁盘 IO", rec: true },
          { id: "sqlite", label: "SQLite 持久化", sub: "重启保留" },
        ],
      });
      const card = created.card!;
      expect(card.kicker).toContain("来自 ANNA · DecProj");
      expect(card.kicker).not.toContain("主控");

      const projHistAfterCreate = env.daemon.repos.messages.listHistory({
        channel: "project",
        projectId: project.id,
      }).messages;
      expect(projHistAfterCreate.length).toBe(0);

      const annaHistAfterCreate = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 20 }).messages;
      const decisionMsg = annaHistAfterCreate.find((m) => m.decisionId === card.id && m.senderKind === "decision");
      expect(decisionMsg).toBeDefined();
      expect(decisionMsg!.channel).toBe("anna");
      expect(decisionMsg!.projectId).toBe(project.id);
      expect(decisionMsg!.senderName).toBe("SYSTEM · DecProj");

      // 2. Resolving (even if legacy caller sends resolvedFromChannel='project') normalizes to 'anna',
      //    posts green confirmation to channel='anna', emits decision.resolved, and wakes ANNA!
      const resolvedEvPromise = client.waitForEvent((ev) => ev.type === "decision.resolved");
      const resolveRes = await client.call("decision.resolve", {
        decisionId: card.id,
        optionId: "lru",
        resolvedFromChannel: "project",
      });
      expect(resolveRes.status).toBe("resolved");
      expect(resolveRes.card.resolvedFromChannel).toBe("anna");

      const resolvedEv = (await resolvedEvPromise) as AnnaServerEvent<"decision.resolved">;
      expect(resolvedEv.payload.card.id).toBe(card.id);
      expect(resolvedEv.payload.card.resolvedFromChannel).toBe("anna");

      await waitUntil(
        () => annaPrompts.length >= 1 && !env.daemon.commandBus.isConversationBusy("anna:global"),
        5_000,
      );
      expect(annaPrompts[0]).toContain(`[项目上下文: DecProj (${project.id})]`);
      expect(annaPrompts[0]).toContain(`#${card.id}`);
      expect(annaPrompts[0]).toContain("内存 LRU");

      // Zero messages ever written to channel='project'
      expect(
        env.daemon.repos.messages.listHistory({ channel: "project", projectId: project.id }).messages.length,
      ).toBe(0);

      // 3. Resolving via ANNA MCP `anna_resolve_decision` does NOT echo-wake ANNA
      const card2 = env.daemon.decisionGate.createCard({
        projectId: project.id,
        sourceKind: "mcp_ask",
        category: "Release",
        title: "是否打标签",
        description: "确认发布标签",
        options: [
          { id: "yes", label: "打标签", sub: "v1.0", rec: true },
          { id: "no", label: "暂不", sub: "跳过" },
        ],
      }).card!;
      const promptsBeforeMcpResolve = annaPrompts.length;
      const annaMcp = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" });
      const mcpResolve = await callAnnaMcpTool(env.httpUrl, annaMcp.token, "anna_resolve_decision", {
        decisionId: card2.id,
        optionId: "yes",
      });
      expect(mcpResolve.isError).toBe(false);
      await Bun.sleep(120);
      expect(annaPrompts.length).toBe(promptsBeforeMcpResolve);

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);

  test("P3B-4: Zero CaptainService runtime deps, project archive/stop never interrupts ANNA, PtyHub release writes to channel='anna', and legacy project recovery cancels cleanly", async () => {
    let releaseAnna: (() => void) | null = null;
    let annaStarted = false;
    let annaWasAborted = false;

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        if (req.sessionScopeKey === "anna:global") {
          annaStarted = true;
          await new Promise<void>((resolve) => {
            releaseAnna = resolve;
            req.signal?.addEventListener(
              "abort",
              () => {
                annaWasAborted = true;
                resolve();
              },
              { once: true },
            );
          });
          return {
            text: annaWasAborted ? "" : "ANNA_UNINTERRUPTED",
            externalSid: "sid-stay",
            costUsd: 0,
            exitCode: annaWasAborted ? 130 : 0,
            aborted: annaWasAborted,
          };
        }
        return { text: "worker ok", externalSid: "sid-w", costUsd: 0, exitCode: 0, aborted: false };
      },
    });

    try {
      // 1. AnnaDaemon no longer instantiates or exposes captainService
      expect("captainService" in env.daemon).toBe(false);

      const repoA = await createTestGitRepo(env.tempRoot, "StopIsoA");
      const repoB = await createTestGitRepo(env.tempRoot, "StopIsoB");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project: projA } = await client.call("project.create", { name: "StopIsoA", rootPath: repoA });
      const { project: projB } = await client.call("project.create", { name: "StopIsoB", rootPath: repoB });

      // 2. Start a long-running ANNA turn; bot.stop(projA) and project.archive(projB) MUST NOT abort ANNA!
      await client.call("chat.send", { channel: "anna", text: "保持全局总控运行" });
      await waitUntil(() => annaStarted, 5_000);

      await client.call("bot.stop", { botId: projA.id });
      await client.call("project.archive", { projectId: projB.id });
      expect(annaWasAborted).toBe(false);
      expect(env.daemon.commandBus.isConversationBusy("anna:global")).toBe(true);

      releaseAnna!();
      await waitUntil(() => !env.daemon.commandBus.isConversationBusy("anna:global"), 5_000);
      expect(annaWasAborted).toBe(false);

      // 3. PtyHub human takeover release writes handback summary to channel='anna' (NOT 'project')
      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: projA.id,
        code: "TAKEOVER-W",
        taskTitle: "Takeover check",
        autoStart: false,
      });
      await env.daemon.ptyHub.takeover(sa.id);
      writeFileSync(join(sa.worktreePath, "human-edit.txt"), "edited by founder\n", "utf8");
      const rel = await env.daemon.ptyHub.release(sa.id);
      expect(rel.subAgent.takeoverActive).toBe(false);
      expect(
        env.daemon.repos.messages.listHistory({ channel: "project", projectId: projA.id }).messages.length,
      ).toBe(0);
      expect(
        env.daemon.repos.messages
          .listHistory({ channel: "anna", limit: 30 })
          .messages.some(
            (m) =>
              m.projectId === projA.id &&
              m.subAgentId === sa.id &&
              m.senderName === "SYSTEM · 人工接管交还",
          ),
      ).toBe(true);

      // 4. resumeInterruptedSession cancels legacy channel='project' recovery record cleanly
      const legacyConvKey = `project:${projA.id}`;
      env.daemon.repos.recovery.recordTurnStart({
        conversationKey: legacyConvKey,
        channel: "project",
        projectId: projA.id,
        subAgentId: null,
        turnId: "legacy-turn-1",
        originalPrompt: "legacy captain prompt",
        externalSid: "old-cap-sid",
        worktreePath: null,
      });
      env.daemon.commandBus.resumeInterruptedSession(
        {
          conversationKey: legacyConvKey,
          channel: "project",
          projectId: projA.id,
          subAgentId: null,
          externalSid: "old-cap-sid",
          worktreePath: null,
          originalPrompt: "legacy captain prompt",
          errorReason: "ECONNRESET",
          attempts: 1,
          interruptedAt: Date.now() - 1000,
          lastInterruptedAt: Date.now(),
        },
        "resume prompt",
      );
      expect(env.daemon.repos.recovery.getByConversationKey(legacyConvKey)?.status).toBe("cancelled");

      // 5. Static dependency audit: dead CaptainService files removed and zero CaptainService runtime references remain
      const srcRoot = join(import.meta.dir, "..", "src");
      expect(existsSync(join(srcRoot, "orchestrator", "captain-service.ts"))).toBe(false);
      expect(existsSync(join(srcRoot, "mcp", "tools", "project-captain.tools.ts"))).toBe(false);
      const offenders: string[] = [];
      for (const file of walkTsFiles(srcRoot)) {
        const normalized = file.replace(/\\/g, "/");
        const content = readFileSync(file, "utf8");
        if (/\bfrom\s+["'][^"']*captain-service(?:\.ts)?["']|\bnew\s+CaptainService\b/.test(content)) {
          offenders.push(normalized);
        }
      }
      expect(offenders).toEqual([]);

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);
});
