import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { inferAgentRole } from "@anna/shared";
import type { AgentTurnRequest } from "../src/harness/driver.interface.ts";
import { ProcessTreeRegistry } from "../src/harness/win32-job.ts";
import { classifyWorkerInactivity, resolveInactivityPolicy } from "../src/orchestrator/stall-detector.ts";
import { execGit } from "../src/worktree/git.ts";
import { getHeadCommit } from "../src/worktree/manager.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

async function callMcpTool(
  httpUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; text: string; json: Record<string, unknown> | null }> {
  const res = await fetch(`${httpUrl}/mcp?st=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method: "tools/call", params: { name, arguments: args } }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
  const text = body.result?.content?.[0]?.text ?? "";
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = null;
  }
  return { isError: Boolean(body.result?.isError), text, json };
}

async function commitOnMain(repoPath: string, file: string, content: string): Promise<string> {
  writeFileSync(join(repoPath, file), content, "utf8");
  await execGit(repoPath, ["add", "-A"]);
  await execGit(repoPath, ["commit", "-m", `main: ${file}`]);
  return getHeadCommit(repoPath);
}

function spawnSleeper(): ReturnType<typeof Bun.spawn> {
  return Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], {
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
  });
}

describe("T66: freshSession in-place reuse, liveness-aware watchdog & agent roles", () => {
  test("T66.1: anna_send_to_worker freshSession resets session, archives done items and ff-aligns a clean worktree", async () => {
    const turns: Array<{ externalSid: string | null; preamble: string | undefined; prompt: string }> = [];
    const env = await createTestDaemon({
      fixtureHandler: async (req: AgentTurnRequest) => {
        if (req.sessionScopeKey === "anna:global") {
          return { text: "ok", externalSid: "anna-sid", costUsd: 0, exitCode: 0, aborted: false };
        }
        turns.push({ externalSid: req.externalSid ?? null, preamble: req.newSessionPreamble, prompt: req.prompt });
        return { text: `done #${turns.length}`, externalSid: `worker-sid-${turns.length}`, costUsd: 0, exitCode: 0, aborted: false };
      },
    });
    try {
      const repoPath = await createTestGitRepo(env.tempRoot, "t66-fresh");
      const project = await env.daemon.projectService.createProject({
        name: "T66 Fresh Project",
        rootPath: repoPath,
        orchestratorCli: "claude",
      });
      const annaToken = env.daemon.mcpGateway.issueSessionToken({ roleScope: "anna" }).token;
      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "BE-WORKER",
        taskTitle: "Standing backend slot",
        autoStart: false,
      });
      const now = Date.now();
      env.daemon.repos.subAgents.update(sa.id, {
        status: "waiting",
        externalSid: "old-heavy-sid",
        checklist: [
          { id: "c-done", title: "Old finished goal", status: "done", updatedAt: now },
          { id: "c-pending", title: "Still open goal", status: "pending", updatedAt: now },
        ],
      });
      // Old-task history that a normal new session would replay as a handoff preamble.
      for (const [senderKind, contentMd] of [
        ["human", "old unrelated task instructions"],
        ["worker", "old unrelated task finished in detail"],
      ] as const) {
        env.daemon.repos.messages.create({
          seqId: env.daemon.journal.getLatestSeqId() + 1,
          channel: "sub_agent",
          projectId: project.id,
          subAgentId: sa.id,
          senderKind,
          senderName: senderKind === "human" ? "YOU" : "BE-WORKER",
          contentMd,
        });
      }

      const worktreeHeadBefore = await getHeadCommit(sa.worktreePath);
      const mainHead = await commitOnMain(repoPath, "main-advance.txt", "main moved\n");
      expect(worktreeHeadBefore).not.toBe(mainHead);
      const workersBefore = env.daemon.repos.subAgents.list({ projectId: project.id, includeArchived: true }).length;

      // Running workers cannot be reset in place.
      env.daemon.repos.subAgents.update(sa.id, { status: "running" });
      const rejected = await callMcpTool(env.httpUrl, annaToken, "anna_send_to_worker", {
        subAgentId: sa.id,
        prompt: "unrelated new task",
        freshSession: true,
      });
      expect(rejected.isError).toBe(true);
      expect(rejected.text).toContain("freshSession");
      env.daemon.repos.subAgents.update(sa.id, { status: "waiting" });

      const res = await callMcpTool(env.httpUrl, annaToken, "anna_send_to_worker", {
        subAgentId: sa.id,
        prompt: "Brand new unrelated task",
        freshSession: true,
        checklist: ["New goal"],
      });
      expect(res.isError).toBe(false);
      expect(res.json?.subAgentId).toBe(sa.id);
      expect(res.json?.delivery).toBe("fresh_session_turn");
      const fresh = res.json?.freshSession as Record<string, unknown>;
      expect(fresh.sessionReset).toBe(true);
      expect(fresh.archivedChecklistCount).toBe(1);
      expect(fresh.worktreeAlignment).toBe("aligned");
      expect(fresh.alignedTo).toBe(mainHead);

      await waitUntil(() => turns.length === 1 && env.daemon.repos.subAgents.getById(sa.id)?.status === "waiting", 8_000);
      // Zero context: no resumed sid and no distilled/history preamble.
      expect(turns[0]!.externalSid).toBeNull();
      expect(turns[0]!.preamble).toBeUndefined();

      const after = env.daemon.repos.subAgents.getById(sa.id)!;
      expect(after.worktreePath).toBe(sa.worktreePath);
      expect(after.branch).toBe(sa.branch);
      expect(after.baseCommit).toBe(mainHead);
      expect(await getHeadCommit(after.worktreePath)).toBe(mainHead);
      const byId = new Map((after.checklist ?? []).map((c) => [c.id, c]));
      expect(byId.get("c-done")?.archived).toBe(true);
      // Part B 3.1(2): freshSession archives ALL prior-round checklist items (zero cross-round contamination)
      expect(byId.get("c-pending")?.archived).toBe(true);
      expect((after.checklist ?? []).some((c) => c.title === "New goal" && !c.archived)).toBe(true);
      expect(env.daemon.repos.subAgents.list({ projectId: project.id, includeArchived: true }).length).toBe(workersBefore);

      // Control: a normal (non-fresh) dispatch on a new CLI session DOES replay the history preamble.
      env.daemon.repos.subAgents.update(sa.id, { externalSid: null });
      const normal = await callMcpTool(env.httpUrl, annaToken, "anna_send_to_worker", {
        subAgentId: sa.id,
        prompt: "related follow-up",
      });
      expect(normal.isError).toBe(false);
      expect(normal.json?.delivery).toBe("resumed_turn");
      await waitUntil(() => turns.length === 2 && env.daemon.repos.subAgents.getById(sa.id)?.status === "waiting", 8_000);
      expect(typeof turns[1]!.preamble).toBe("string");

      // Dirty worktree is never realigned (unsaved work is preserved).
      writeFileSync(join(sa.worktreePath, "wip.txt"), "uncommitted work\n", "utf8");
      const mainHead2 = await commitOnMain(repoPath, "main-advance-2.txt", "main moved again\n");
      const dirty = await callMcpTool(env.httpUrl, annaToken, "anna_send_to_worker", {
        subAgentId: sa.id,
        prompt: "another unrelated task",
        freshSession: true,
      });
      expect(dirty.isError).toBe(false);
      expect((dirty.json?.freshSession as Record<string, unknown>).worktreeAlignment).toBe("skipped_dirty");
      expect(await getHeadCommit(sa.worktreePath)).not.toBe(mainHead2);
      await waitUntil(() => turns.length === 3, 8_000);
      expect(turns[2]!.externalSid).toBeNull();
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test("T66.2: inactivity classification never kills a live, silent Worker before its ceiling", () => {
    const policy = resolveInactivityPolicy(180_000, {
      warnAfterMs: 10 * 60_000,
      hardTimeoutMs: 60 * 60_000,
      toolHardTimeoutMs: 3 * 60 * 60_000,
    });
    const base = { policy, hasLiveTurn: true, processAlive: true as boolean | null, toolInFlight: false };
    expect(classifyWorkerInactivity({ ...base, silentMs: 5 * 60_000 })).toBeNull();
    expect(classifyWorkerInactivity({ ...base, silentMs: 15 * 60_000 })).toBe("advise");
    expect(classifyWorkerInactivity({ ...base, silentMs: 15 * 60_000, processAlive: null })).toBe("advise");
    expect((classifyWorkerInactivity({ ...base, silentMs: 61 * 60_000 }) as { kind: string }).kind).toBe("hard_timeout");
    // Long build / test inside a running tool call: still only an advisory after 61 min.
    expect(classifyWorkerInactivity({ ...base, toolInFlight: true, silentMs: 61 * 60_000 })).toBe("advise");
    expect(
      (classifyWorkerInactivity({ ...base, toolInFlight: true, silentMs: 181 * 60_000 }) as { kind: string }).kind,
    ).toBe("tool_hard_timeout");
    // Zombie rows are still reaped quickly.
    expect((classifyWorkerInactivity({ ...base, hasLiveTurn: false, silentMs: 200_000 }) as { kind: string }).kind).toBe(
      "orphan",
    );
    expect(
      (classifyWorkerInactivity({ ...base, processAlive: false, silentMs: 200_000 }) as { kind: string }).kind,
    ).toBe("process_exited");
    expect(classifyWorkerInactivity({ ...base, processAlive: false, silentMs: 100_000 })).toBeNull();
  });

  test("T66.3: ProcessTreeRegistry.isAlive reports unknown / alive / exited", async () => {
    const registry = new ProcessTreeRegistry();
    expect(registry.isAlive("nobody")).toBeNull();
    const proc = spawnSleeper();
    registry.attach("k1", proc.pid);
    expect(registry.isAlive("k1")).toBe(true);
    await registry.kill("k1");
    await proc.exited;
    registry.attach("k2", proc.pid);
    expect(registry.isAlive("k2")).toBe(false);
  });

  test("T66.4: watchdog keeps a silent live Worker running, then hard-timeout aborts the turn, kills the process tree and fails it", async () => {
    let turnSignal: AbortSignal | undefined;
    const env = await createTestDaemon({
      fixtureHandler: async (req: AgentTurnRequest) => {
        if (req.sessionScopeKey === "anna:global") {
          return { text: "ok", externalSid: "anna-sid", costUsd: 0, exitCode: 0, aborted: false };
        }
        turnSignal = req.signal;
        await new Promise<void>((resolve) => {
          if (req.signal?.aborted) return resolve();
          req.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return { text: "", externalSid: "hung-sid", costUsd: 0, exitCode: 0, aborted: true };
      },
    });
    const sleeper = spawnSleeper();
    try {
      const repoPath = await createTestGitRepo(env.tempRoot, "t66-watchdog");
      const project = await env.daemon.projectService.createProject({
        name: "T66 Watchdog Project",
        rootPath: repoPath,
        orchestratorCli: "claude",
      });
      const sa = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "LONG-BUILD",
        taskTitle: "Long silent build",
        autoStart: true,
      });
      await waitUntil(() => Boolean(turnSignal) && env.daemon.repos.subAgents.getById(sa.id)?.status === "running", 8_000);
      env.daemon.processRegistry.attach(sa.id, sleeper.pid);
      expect(env.daemon.commandBus.hasLiveSubAgentTurn(sa.id)).toBe(true);

      // 1) 15 minutes of silence with a live CLI (testing advisory/hard-timeout path with stall nudge off):
      //    advisory only (legacy build failed it after 180s).
      env.daemon.stallDetector.setPolicyOverrides({ stallNudgeMaxCount: 0 });
      env.daemon.repos.subAgents.update(sa.id, { lastHeartbeatAt: Date.now() - 15 * 60_000 });
      const first = await env.daemon.stallDetector.checkInactivityNow(180_000);
      expect(first).toEqual([]);
      expect(env.daemon.repos.subAgents.getById(sa.id)?.status).toBe("running");
      expect(turnSignal?.aborted).toBe(false);
      expect(env.daemon.ptyHub.getStructuredLogs(sa.id).some((l) => l.msg.includes("[watchdog]"))).toBe(true);

      // 2) Past the hard ceiling: terminate the turn + process tree together with the failed transition.
      env.daemon.stallDetector.setPolicyOverrides({
        stallNudgeMaxCount: 0,
        warnAfterMs: 60_000,
        hardTimeoutMs: 120_000,
        toolHardTimeoutMs: 120_000,
      });
      env.daemon.repos.subAgents.update(sa.id, { lastHeartbeatAt: Date.now() - 10 * 60_000 });
      const second = await env.daemon.stallDetector.checkInactivityNow(180_000);
      expect(second).toEqual([sa.id]);
      expect(turnSignal?.aborted).toBe(true);
      await Promise.race([sleeper.exited, Bun.sleep(5_000)]);
      expect(env.daemon.processRegistry.isAlive(sa.id)).toBeNull();
      expect(sleeper.killed || sleeper.exitCode !== null || sleeper.signalCode !== null).toBe(true);
      await waitUntil(() => !env.daemon.commandBus.hasLiveSubAgentTurn(sa.id), 5_000);
      await Bun.sleep(100);
      const failed = env.daemon.repos.subAgents.getById(sa.id)!;
      // The aborted turn's late completion must not overwrite `failed`.
      expect(failed.status).toBe("failed");
      expect(failed.lastErrorMessage).toContain("inactivity timeout");
    } finally {
      try {
        sleeper.kill();
      } catch {
        // already dead
      }
      await env.cleanup();
    }
  }, 30_000);

  test("T66.5: agentRole is inferred (bypassOrchestrator → companion) and can be set explicitly", async () => {
    expect(inferAgentRole({ bypassOrchestrator: true })).toBe("companion");
    expect(inferAgentRole({ bypassOrchestrator: false })).toBe("worker");
    expect(inferAgentRole({})).toBe("worker");
    expect(inferAgentRole({ agentRole: "worker", bypassOrchestrator: true })).toBe("worker");
    expect(inferAgentRole({ agentRole: "companion", bypassOrchestrator: false })).toBe("companion");

    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const repoPath = await createTestGitRepo(env.tempRoot, "t66-roles");
      const project = await env.daemon.projectService.createProject({
        name: "T66 Roles Project",
        rootPath: repoPath,
        orchestratorCli: "claude",
      });
      const coding = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "FE-WORKER",
        taskTitle: "Coding slot",
        autoStart: false,
      });
      expect(coding.agentRole).toBe("worker");
      const companion = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "MUSE",
        taskTitle: "Direct co-creation partner",
        isolationMode: "direct",
        bypassOrchestrator: true,
        autoStart: false,
      });
      expect(companion.agentRole).toBe("companion");
      const opsDirect = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "OPS-WORKER",
        taskTitle: "Release slot",
        isolationMode: "direct",
        autoStart: false,
      });
      expect(opsDirect.agentRole).toBe("worker");
      const explicit = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        code: "PAIR",
        taskTitle: "Explicit companion",
        agentRole: "companion",
        autoStart: false,
      });
      expect(explicit.agentRole).toBe("companion");
      expect(explicit.bypassOrchestrator).toBe(false);

      // Toggling bypass keeps inference live; an explicit role wins until cleared.
      const toggled = await client.call("subagent.setBypassOrchestrator", {
        subAgentId: coding.id,
        bypassOrchestrator: true,
      });
      expect(toggled.subAgent.agentRole).toBe("companion");
      const pinned = await client.call("subagent.setAgentRole", {
        subAgentId: coding.id,
        agentRole: "worker",
      });
      expect(pinned.subAgent.agentRole).toBe("worker");
      const cleared = await client.call("subagent.setAgentRole", {
        agentId: coding.id,
        agentRole: null,
      });
      expect(cleared.subAgent.agentRole).toBe("companion");
      expect(env.daemon.repos.subAgents.getById(explicit.id)?.agentRole).toBe("companion");
    } finally {
      await client.close();
      await env.cleanup();
    }
  }, 30_000);
});
