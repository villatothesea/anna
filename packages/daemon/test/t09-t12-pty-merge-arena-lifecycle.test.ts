import { describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeUtf8, PTY_FRAME_TYPE } from "@anna/shared";
import { isProcessAlive } from "../src/harness/win32-job.ts";
import { execGit } from "../src/worktree/git.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

describe("T09-T12: Windows ConPTY Takeover, 4-Step Merge + JobObject, Arena Fan-out & Fork/Retry/Discard", () => {
  test("T09: Windows ConPTY binary frames (0x01/0x02/0x03) & HUMAN_TAKEOVER memory write-back", async () => {
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "PtyRepo");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "PtyRepo",
        rootPath: repoDir,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "PTY Check",
        cliDriver: "claude",
      });

      // 1. terminal.attach -> immediately sends 0x03 PTY_REPLAY frame
      const attached = await client.call("terminal.attach", {
        subAgentId: subAgent.id,
        cols: 100,
        rows: 24,
      });
      expect(attached.attached).toBe(true);
      expect(attached.takeoverActive).toBe(false);

      const replayFrame = await client.waitForBinaryFrame(
        (f) => f.frameType === PTY_FRAME_TYPE.REPLAY && f.subAgentId === subAgent.id,
      );
      expect(replayFrame.subAgentId).toBe(subAgent.id);

      // 2. Non-takeover stdin rejected safely via RPC and ignored via binary 0x02
      await expect(
        client.call("terminal.input", { subAgentId: subAgent.id, data: "echo NOPE\r\n" }),
      ).rejects.toThrow(/HUMAN_TAKEOVER/);
      client.sendPtyStdin(subAgent.id, "echo SHOULD_BE_IGNORED\r\n");

      // 3. Activate HUMAN_TAKEOVER -> live Windows PowerShell ConPTY accepts 0x02 stdin and streams 0x01 stdout
      const taken = await client.call("terminal.takeover", { subAgentId: subAgent.id });
      expect(taken.subAgent.takeoverActive).toBe(true);

      await Bun.sleep(400);
      client.sendPtyStdin(subAgent.id, "echo ANNA_WIN_PTY_OK\r\n");

      let accumulatedOut = "";
      await waitUntil(() => {
        accumulatedOut = client.binaryFrames
          .filter((f) => f.frameType === PTY_FRAME_TYPE.STDOUT && f.subAgentId === subAgent.id)
          .map((f) => decodeUtf8(f.payload))
          .join("");
        return accumulatedOut.includes("ANNA_WIN_PTY_OK");
      }, 12_000);
      expect(accumulatedOut).toContain("ANNA_WIN_PTY_OK");

      // 4. Founder manually edits a file during takeover, then calls terminal.release
      writeFileSync(join(subAgent.worktreePath, "manual-fix.ts"), "export const fixedByHuman = true;\n", "utf8");
      const released = await client.call("terminal.release", { subAgentId: subAgent.id });
      expect(released.subAgent.takeoverActive).toBe(false);
      expect(released.humanDiffSummary).toContain("manual-fix.ts");
      expect(released.newMemoryVersion).toBe(2);

      const memPanel = await client.call("memory.getProject", { projectId: project.id });
      expect(
        memPanel.verifiedFacts.some(
          (m) => m.decidedBy === "Founder 人工接管" && m.content.includes("manual-fix.ts"),
        ),
      ).toBe(true);

      // 5. Direct terminal.takeover on project-root fallback `${project.id}-main` WITHOUT prior terminal.attach
      //    auto-subscribes the caller, spawns ConPTY in project.rootPath, echoes binary 0x02 stdin, and releases cleanly.
      const fallbackId = `${project.id}-main`;
      const fallbackTaken = await client.call("terminal.takeover", {
        subAgentId: fallbackId,
        cols: 100,
        rows: 24,
      });
      expect(fallbackTaken.subAgent.takeoverActive).toBe(true);

      await Bun.sleep(400);
      client.sendPtyStdin(fallbackId, "echo ANNA_FALLBACK_PTY_OK\r\n");

      let fallbackOut = "";
      await waitUntil(() => {
        fallbackOut = client.binaryFrames
          .filter((f) => f.frameType === PTY_FRAME_TYPE.STDOUT && f.subAgentId === fallbackId)
          .map((f) => decodeUtf8(f.payload))
          .join("");
        return fallbackOut.includes("ANNA_FALLBACK_PTY_OK");
      }, 12_000);
      expect(fallbackOut).toContain("ANNA_FALLBACK_PTY_OK");

      const fallbackReleased = await client.call("terminal.release", { subAgentId: fallbackId });
      expect(fallbackReleased.subAgent.takeoverActive).toBe(false);

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);

  test("T09b: Direct-mode Agent in non-git Chinese+spaces directory takes over ConPTY, echoes binary & RPC input, and releases cleanly", async () => {
    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    let subAgentId = "";
    try {
      // Non-git directory with Chinese characters + spaces (mirrors 「个人写作」 direct workspace)
      const writingDir = join(env.tempRoot, "个人写作 direct 工作区");
      mkdirSync(writingDir, { recursive: true });

      const { project } = await client.call("project.create", {
        name: "个人写作",
        rootPath: writingDir,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "临时",
        taskTitle: "个人写作直连会话",
        cliDriver: "claude",
        isolationMode: "direct",
      });
      subAgentId = subAgent.id;
      expect(subAgent.isolationMode).toBe("direct");

      // 1. Direct terminal.takeover WITHOUT prior attach must succeed on non-git folder & spawn ConPTY
      const taken = await client.call("terminal.takeover", {
        subAgentId: subAgent.id,
        cols: 100,
        rows: 24,
      });
      expect(taken.subAgent.takeoverActive).toBe(true);

      // 2. Wait for initial shell prompt over binary 0x01 STDOUT, then send real commands via binary 0x02 & RPC
      await waitUntil(() => {
        const out = client.binaryFrames
          .filter((f) => f.frameType === PTY_FRAME_TYPE.STDOUT && f.subAgentId === subAgent.id)
          .map((f) => decodeUtf8(f.payload))
          .join("");
        return out.length > 0;
      }, 10_000);

      client.sendPtyStdin(subAgent.id, "echo ANNA_DIRECT_NON_GIT_PTY_OK\r\n");
      await waitUntil(() => {
        const out = client.binaryFrames
          .filter((f) => f.frameType === PTY_FRAME_TYPE.STDOUT && f.subAgentId === subAgent.id)
          .map((f) => decodeUtf8(f.payload))
          .join("");
        return out.includes("ANNA_DIRECT_NON_GIT_PTY_OK");
      }, 12_000);

      await client.call("terminal.input", {
        subAgentId: subAgent.id,
        data: "echo ANNA_DIRECT_RPC_INPUT_OK\r\n",
      });
      await waitUntil(() => {
        const out = client.binaryFrames
          .filter((f) => f.frameType === PTY_FRAME_TYPE.STDOUT && f.subAgentId === subAgent.id)
          .map((f) => decodeUtf8(f.payload))
          .join("");
        return out.includes("ANNA_DIRECT_RPC_INPUT_OK");
      }, 12_000);

      // 3. Releasing takeover on non-git direct folder succeeds cleanly without git crash
      const released = await client.call("terminal.release", { subAgentId: subAgent.id });
      expect(released.subAgent.takeoverActive).toBe(false);

      // 4. Unknown subAgentId returns a clear NOT_FOUND error (never silently succeeds)
      await expect(
        client.call("terminal.takeover", { subAgentId: "sa_nonexistent_pty_id" }),
      ).rejects.toThrow(/Sub-agent not found/);
    } finally {
      if (subAgentId) {
        env.daemon.ptyHub.closeSession(subAgentId);
      }
      await client.close();
      // Give Windows ConPTY a brief moment to release directory handle before tempRoot removal
      await Bun.sleep(150);
      await env.cleanup();
    }
  }, 25_000);

  test("T10: 4-Step MergePipeline (verify rollback on fail -> pass on fix), Win32 JobObject kill & worktree reclaim", async () => {
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "MergeRepo", {
        "check.js": `const fs = require("fs"); if (!fs.existsSync("ok.txt")) { console.error("MISSING ok.txt"); process.exit(1); }\n`,
      });

      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "MergeRepo",
        rootPath: repoDir,
        verifyCmd: "node check.js",
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Add ok.txt feature",
        cliDriver: "claude",
      });

      // Spawn a long-lived background process attached to this sub-agent's Win32 JobObject
      const bgProc = Bun.spawn(["node", "-e", "setInterval(() => {}, 10000)"], {
        cwd: subAgent.worktreePath,
        stdout: "ignore",
        stderr: "ignore",
      });
      env.daemon.processRegistry.attach(subAgent.id, bgProc.pid);
      expect(isProcessAlive(bgProc.pid)).toBe(true);

      // 1. First merge attempt: ok.txt is missing -> Step 03 verify_cmd fails -> main branch rolled back cleanly!
      const headBeforeFail = (await execGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
      writeFileSync(join(subAgent.worktreePath, "feature.txt"), "v1\n", "utf8");
      const failRes = await client.call("worktree.merge", { subAgentId: subAgent.id });
      expect(failRes.merged).toBe(false);
      expect(failRes.failedStep).toBe(3);
      const headAfterFail = (await execGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
      expect(headAfterFail).toBe(headBeforeFail);
      expect(existsSync(join(repoDir, "feature.txt"))).toBe(false);

      // 2. Fix by adding ok.txt (plus a handoff summary) and re-run worktree.merge -> Steps 1..4 all PASS!
      env.daemon.repos.subAgents.update(subAgent.id, {
        handoffSummaryMd: "Long handoff log that must NOT be auto-copied into project_memory on merge.",
      });
      const memCountBeforeMerge = env.daemon.repos.memory.listProjectActive(project.id).length;
      const memVerBeforeMerge = env.daemon.repos.projects.getById(project.id)!.memoryVersion;
      writeFileSync(join(subAgent.worktreePath, "ok.txt"), "verified\n", "utf8");
      const passRes = await client.call("worktree.merge", {
        subAgentId: subAgent.id,
        postMerge: "archive",
      });
      expect(passRes.merged).toBe(true);
      expect(passRes.mergedCommit).toBeTruthy();

      // Verify all 4 PASS events emitted
      for (const step of [1, 2, 3, 4] as const) {
        expect(
          client.events.some(
            (ev) =>
              ev.type === "worktree.mergeProgress" &&
              ev.payload.subAgentId === subAgent.id &&
              ev.payload.step === step &&
              ev.payload.state === "PASS",
          ),
        ).toBe(true);
      }

      // Regression guard: controlled merge must NOT auto-write "Merged ..." logs into project_memory
      const memItemsAfterMerge = env.daemon.repos.memory.listProjectActive(project.id);
      expect(memItemsAfterMerge.length).toBe(memCountBeforeMerge);
      expect(memItemsAfterMerge.some((m) => (m.title ?? "").startsWith("Merged "))).toBe(false);
      expect(env.daemon.repos.projects.getById(project.id)!.memoryVersion).toBe(memVerBeforeMerge);
      expect(
        client.events.some(
          (ev) => ev.type === "memory.projectUpdated" && ev.payload.projectId === project.id,
        ),
      ).toBe(false);
      // Merge audit trail remains intact on sub_agents & subagent.updated journal event
      const mergedAgent = env.daemon.repos.subAgents.getById(subAgent.id)!;
      expect(mergedAgent.merged).toBe(true);
      expect(mergedAgent.mergedCommit).toBe(passRes.mergedCommit ?? null);
      expect(
        client.events.some(
          (ev) =>
            ev.type === "subagent.updated" &&
            ev.payload.subAgent.id === subAgent.id &&
            ev.payload.subAgent.merged === true,
        ),
      ).toBe(true);

      // Explicit project memory updates continue to work normally
      const explicitRes = await client.call("memory.addProject", {
        projectId: project.id,
        category: "verified_fact",
        title: "Explicit curated fact",
        content: "Curated memory written explicitly via memory.addProject.",
      });
      expect(explicitRes.item.title).toBe("Explicit curated fact");
      expect(env.daemon.repos.memory.listProjectActive(project.id).length).toBe(memCountBeforeMerge + 1);

      // Main branch has merged files
      expect(existsSync(join(repoDir, "ok.txt"))).toBe(true);
      expect(existsSync(join(repoDir, "feature.txt"))).toBe(true);

      // Background grandchild process was killed by Win32ProcessTreeGuard
      await bgProc.exited;
      expect(isProcessAlive(bgProc.pid)).toBe(false);

      // Worktree directory was reclaimed with zero residue
      expect(existsSync(subAgent.worktreePath)).toBe(false);

      // GcReaper sweep works cleanly when invoked
      const sweep = await env.daemon.gcReaper.sweepOnce();
      expect(sweep.remainingIds).toEqual([]);

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);

  test("T11: Orca Multi-CLI Arena Fan-out (fanout -> compare -> pickWinner merge + auto-discard runner-up)", async () => {
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "ArenaRepo");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "ArenaRepo",
        rootPath: repoDir,
      });

      // Create an execution plan with Step 1 (arena) -> Step 2 (dependent reviewer)
      const planRes = env.daemon.planService.upsertPlan({
        projectId: project.id,
        title: "Arena Race Plan",
        goalPrompt: "Implement fast parser and review",
        steps: [
          {
            stepCode: "ARENA-1",
            title: "Build Parser",
            specMd: "Create parser.ts",
            executionMode: "arena",
            preferredCli: "claude",
            fanoutClis: ["claude", "codex"],
            allowedPaths: ["src/**"],
          },
          {
            stepCode: "REVIEWER-1",
            title: "Review Parser",
            specMd: "Review parser.ts",
            preferredCli: "claude",
            dependsOn: ["ARENA-1"],
            allowedPaths: ["src/**"],
          },
        ],
      });
      const arenaStepId = planRes.steps[0]!.id;
      const reviewStepId = planRes.steps[1]!.id;

      // 1. Launch Arena with 2 CLIs: claude vs codex
      const fanout = await client.call("arena.fanout", {
        projectId: project.id,
        planStepId: arenaStepId,
        title: "Build Parser",
        specMd: "Implement parser.ts passing check",
        cliDrivers: ["claude", "codex"],
        allowedPaths: ["src/**"],
        verifyCmd: `node -e "const fs=require('fs'); process.exit(fs.existsSync('src/parser.ts') && fs.readFileSync('src/parser.ts','utf8').includes('WINNER') ? 0 : 1)"`,
      });
      expect(fanout.candidates.length).toBe(2);
      const candA = fanout.candidates[0]!;
      const candB = fanout.candidates[1]!;
      expect(candA.portOffset).not.toBe(candB.portOffset);
      expect(candA.worktreePath).not.toBe(candB.worktreePath);

      // Simulate both candidates writing different implementations and submitting handoff
      mkdirSync(join(candA.worktreePath, "src"), { recursive: true });
      writeFileSync(join(candA.worktreePath, "src", "parser.ts"), "export const impl = 'WINNER_CLAUDE';\n", "utf8");
      mkdirSync(join(candB.worktreePath, "src"), { recursive: true });
      writeFileSync(join(candB.worktreePath, "src", "parser.ts"), "export const impl = 'RUNNER_UP_CODEX';\n", "utf8");

      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: candA.id,
        summaryMd: "Claude implementation complete",
        changedFiles: ["src/parser.ts"],
        verifyPassed: true,
      });
      await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: candB.id,
        summaryMd: "Codex implementation complete",
        changedFiles: ["src/parser.ts"],
        verifyPassed: true,
      });

      // 2. Compare candidates objectively
      const cmp = await client.call("arena.compare", { arenaId: fanout.arena.id });
      expect(cmp.arena.status).toBe("comparing");
      const metricA = cmp.candidates.find((c) => c.subAgentId === candA.id)!;
      const metricB = cmp.candidates.find((c) => c.subAgentId === candB.id)!;
      expect(metricA.verifyPassed).toBe(true);
      expect(metricB.verifyPassed).toBe(false);
      expect(metricA.scopeViolations).toEqual([]);

      // 3. Pick winner (candA) -> merges candA, updates memory, unlocks REVIEWER-1, and auto-discards candB!
      const picked = await client.call("arena.pickWinner", {
        arenaId: fanout.arena.id,
        winnerSubAgentId: candA.id,
        autoDiscardOthers: true,
      });
      expect(picked.mergeResult.merged).toBe(true);
      expect(picked.arena.status).toBe("winner_merged");
      expect(picked.discardedAgentIds).toEqual([candB.id]);

      // Main branch has winner's code
      expect(readFileSync(join(repoDir, "src", "parser.ts"), "utf8")).toContain("WINNER_CLAUDE");

      // Runner-up worktree and branch were completely discarded!
      expect(existsSync(candB.worktreePath)).toBe(false);
      const branches = (await execGit(repoDir, ["branch", "--list"])).stdout;
      expect(branches).not.toContain(candB.branch);

      // Downstream plan step REVIEWER-1 unlocked to 'ready'
      const reviewStep = env.daemon.repos.plans.getStepById(reviewStepId)!;
      expect(reviewStep.status).toBe("ready");

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);

  test("T12: Orca Sub-Agent Lifecycle Primitives (subagent.fork with dirty state, subagent.retry, subagent.discard)", async () => {
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "LifecycleRepo", {
        ".anna/teardown.ps1": `Add-Content -Path "$env:ANNA_PROJECT_ROOT\\.teardown-log.txt" -Value "DISCARDED:$env:ANNA_BRANCH"\n`,
      });
      writeFileSync(join(repoDir, ".env"), "KEEP_ENV=1\n", "utf8");
      mkdirSync(join(repoDir, "node_modules", "cached-lib"), { recursive: true });
      writeFileSync(join(repoDir, "node_modules", "cached-lib", "index.js"), "module.exports = 1;\n", "utf8");
      writeFileSync(join(repoDir, ".gitignore"), ".env\nnode_modules/\n.teardown-log.txt\n", "utf8");
      await execGit(repoDir, ["add", ".gitignore"]);
      await execGit(repoDir, ["commit", "-m", "ignore env and node_modules"]);

      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "LifecycleRepo",
        rootPath: repoDir,
      });

      const { subAgent: source } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Base Experiment",
        cliDriver: "claude",
      });
      // Give source an external_sid so same-CLI native fork can be tested
      env.daemon.repos.subAgents.update(source.id, { externalSid: "claude-orig-sid-77" });

      // Create 1 committed file + 1 uncommitted dirty file in source worktree
      writeFileSync(join(source.worktreePath, "committed.ts"), "export const a = 1;\n", "utf8");
      await execGit(source.worktreePath, ["add", "committed.ts"]);
      await execGit(source.worktreePath, ["commit", "-m", "add committed.ts"]);
      writeFileSync(join(source.worktreePath, "dirty-wip.ts"), "export const wip = 'UNCOMMITTED';\n", "utf8");

      // 1a. Same-CLI native Fork
      const forkSame = await client.call("subagent.fork", {
        sourceSubAgentId: source.id,
        targetCliDriver: "claude",
        directionPrompt: "Try alternative algorithm",
      });
      expect(forkSame.subAgent.parentSubAgentId).toBe(source.id);
      expect(forkSame.subAgent.forkGeneration).toBe(1);
      expect(forkSame.subAgent.cliDriver).toBe("claude");
      expect(readFileSync(join(forkSame.subAgent.worktreePath, "committed.ts"), "utf8")).toContain("a = 1");
      expect(readFileSync(join(forkSame.subAgent.worktreePath, "dirty-wip.ts"), "utf8")).toContain("UNCOMMITTED");

      // 1b. Cross-CLI brain-swap Fork (claude -> codex)
      const forkCross = await client.call("subagent.fork", {
        sourceSubAgentId: source.id,
        targetCliDriver: "codex",
        directionPrompt: "Switch to Codex",
      });
      expect(forkCross.subAgent.cliDriver).toBe("codex");
      expect(readFileSync(join(forkCross.subAgent.worktreePath, "dirty-wip.ts"), "utf8")).toContain("UNCOMMITTED");
      // Source worktree remains untouched
      expect(existsSync(join(source.worktreePath, "dirty-wip.ts"))).toBe(true);

      // 2. Retry forkSame -> resets cleanly back to base_commit while keeping node_modules junction & .env
      const retried = await client.call("subagent.retry", {
        subAgentId: forkSame.subAgent.id,
        extraHint: "Start clean",
      });
      expect(retried.subAgent.retryCount).toBe(1);
      expect(existsSync(join(forkSame.subAgent.worktreePath, "dirty-wip.ts"))).toBe(false);
      expect(existsSync(join(forkSame.subAgent.worktreePath, "committed.ts"))).toBe(false);
      expect(existsSync(join(forkSame.subAgent.worktreePath, ".env"))).toBe(true);
      expect(lstatSync(join(forkSame.subAgent.worktreePath, "node_modules")).isSymbolicLink()).toBe(true);

      // 3. Discard forkCross -> runs .anna/teardown.ps1, deletes worktree & git branch cleanly
      const discarded = await client.call("subagent.discard", {
        subAgentId: forkCross.subAgent.id,
        deleteBranch: true,
      });
      expect(discarded.discarded).toBe(true);
      expect(discarded.subAgent.status).toBe("discarded");
      expect(existsSync(forkCross.subAgent.worktreePath)).toBe(false);

      const teardownLog = readFileSync(join(repoDir, ".teardown-log.txt"), "utf8");
      expect(teardownLog).toContain(`DISCARDED:${forkCross.subAgent.branch}`);

      const branchList = (await execGit(repoDir, ["branch", "--list"])).stdout;
      expect(branchList).not.toContain(forkCross.subAgent.branch);

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);
});
