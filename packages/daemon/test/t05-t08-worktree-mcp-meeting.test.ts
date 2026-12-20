import { describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execGit } from "../src/worktree/git.ts";
import { createTestDaemon, createTestGitRepo, TestWsClient, waitUntil } from "./helpers.ts";

describe("T05-T08: Windows Worktree Warmup, Diff/Fence/Annotations, MCP DecisionGate & Meetings", () => {
  test("T05: Windows Worktree isolation, .env copy, .anna/setup.ps1, port offsets & NTFS junction", async () => {
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "WarmupRepo", {
        ".anna/setup.ps1": `Set-Content -Path ".anna-warmed.txt" -Value "OFFSET=$env:ANNA_PORT_OFFSET" -Encoding UTF8\n`,
      });

      // Place untracked .env and node_modules in main repo root
      writeFileSync(join(repoDir, ".env"), "LOCAL_SECRET=anna_ok\n", "utf8");
      mkdirSync(join(repoDir, "node_modules", "demo-pkg"), { recursive: true });
      writeFileSync(join(repoDir, "node_modules", "demo-pkg", "index.js"), "module.exports = 42;\n", "utf8");
      // Exclude untracked test fixtures from git status via .gitignore so we can verify main repo cleanliness
      writeFileSync(join(repoDir, ".gitignore"), ".env\nnode_modules/\n.anna-warmed.txt\n", "utf8");
      await execGit(repoDir, ["add", ".gitignore"]);
      await execGit(repoDir, ["commit", "-m", "add gitignore"]);

      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "WarmupRepo",
        rootPath: repoDir,
      });

      const s1 = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Feature A",
        cliDriver: "claude",
      });
      const s2 = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Feature B",
        cliDriver: "codex",
      });

      // Distinct worktrees, branches, and port offsets (+100, +200)
      expect(s1.subAgent.worktreePath).not.toBe(s2.subAgent.worktreePath);
      expect(existsSync(s1.subAgent.worktreePath)).toBe(true);
      expect(existsSync(s2.subAgent.worktreePath)).toBe(true);
      expect(s1.subAgent.portOffset).toBe(100);
      expect(s2.subAgent.portOffset).toBe(200);

      // Step A: .env copied
      expect(readFileSync(join(s1.subAgent.worktreePath, ".env"), "utf8")).toContain("LOCAL_SECRET=anna_ok");
      expect(readFileSync(join(s2.subAgent.worktreePath, ".env"), "utf8")).toContain("LOCAL_SECRET=anna_ok");

      // Step C: node_modules mounted via Windows NTFS Junction (isSymbolicLink === true)
      const wt1Nm = join(s1.subAgent.worktreePath, "node_modules");
      expect(existsSync(wt1Nm)).toBe(true);
      expect(lstatSync(wt1Nm).isSymbolicLink()).toBe(true);
      expect(readFileSync(join(wt1Nm, "demo-pkg", "index.js"), "utf8")).toContain("42");

      // Step D: .anna/setup.ps1 executed with ANNA_PORT_OFFSET
      expect(readFileSync(join(s1.subAgent.worktreePath, ".anna-warmed.txt"), "utf8").trim()).toBe("OFFSET=100");
      expect(readFileSync(join(s2.subAgent.worktreePath, ".anna-warmed.txt"), "utf8").trim()).toBe("OFFSET=200");

      // Main repo git status remains 100% clean
      const mainSt = await execGit(repoDir, ["status", "--porcelain"]);
      expect(mainSt.stdout.trim()).toBe("");

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test("T06: Real-time Unified Diff, ScopeFence violation detection & line annotation rework loop", async () => {
    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        // When invoked for annotation fix, edit the target file automatically
        if (req.prompt.includes("行级审查批注打回")) {
          const target = join(req.cwd, "src", "gate.ts");
          writeFileSync(target, "export const timeoutMs = 5000;\nexport const retryLimit = 3;\n", "utf8");
        }
        return {
          text: "已按行级批注定点修复 src/gate.ts",
          externalSid: "sid-fix-1",
          costUsd: 0.001,
          exitCode: 0,
          aborted: false,
        };
      },
    });
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "DiffRepo", {
        "src/gate.ts": "export const timeoutMs = 1000;\n",
      });

      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "DiffRepo",
        rootPath: repoDir,
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Tune gate timeout",
        cliDriver: "claude",
        allowedPaths: ["src/**"],
      });

      // Modify allowed file + create new untracked allowed file + create out-of-scope file
      writeFileSync(join(subAgent.worktreePath, "src", "gate.ts"), "export const timeoutMs = 2000;\n", "utf8");
      writeFileSync(join(subAgent.worktreePath, "src", "helper.ts"), "export const ok = true;\n", "utf8");
      writeFileSync(join(subAgent.worktreePath, "secret-outside.txt"), "violation\n", "utf8");

      const diff1 = await client.call("worktree.diff", { subAgentId: subAgent.id });
      expect(diff1.stats.add).toBeGreaterThanOrEqual(3);
      expect(diff1.rawPatch).toContain("src/gate.ts");
      expect(diff1.rawPatch).toContain("src/helper.ts");
      expect(diff1.files.length).toBe(3);
      expect(diff1.scopeViolations).toEqual(["secret-outside.txt"]);

      // Inspect fence across project
      const fenceRes = await client.call("worktree.inspectFence", { projectId: project.id });
      expect(fenceRes.violationsCount).toBe(1);

      // Submit line annotation on src/gate.ts -> status starts 'fixing', sub-agent wakes & edits file -> flips to 'fixed'
      const annRes = await client.call("worktree.annotateLine", {
        subAgentId: subAgent.id,
        filePath: "src/gate.ts",
        lineIndex: 1,
        newLine: 1,
        codeSnippet: "+export const timeoutMs = 2000;",
        commentText: "请把 timeoutMs 改为 5000 并补充 retryLimit",
      });
      expect(annRes.annotation.status).toBe("fixing");
      expect(annRes.dispatchedTurnId).toBeTruthy();

      await waitUntil(() => {
        const anns = env.daemon.repos.annotations.listBySubAgent(subAgent.id);
        return anns.some((a) => a.id === annRes.annotation.id && a.status === "fixed");
      });

      const updatedContent = readFileSync(join(subAgent.worktreePath, "src", "gate.ts"), "utf8");
      expect(updatedContent).toContain("timeoutMs = 5000");

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test("T07: MCP anna_ask_decision HTTP suspension, cross-project resolve, memory write-back & idempotency", async () => {
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "DecisionRepo");
      const client1 = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client1.call("project.create", {
        name: "DecisionRepo",
        rootPath: repoDir,
      });
      const { subAgent } = await client1.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Design storage",
        cliDriver: "claude",
      });

      // Issue scoped MCP session token for sub-agent and call `anna_ask_decision` over real HTTP /mcp
      const mcpSession = env.daemon.mcpGateway.issueSessionToken({
        roleScope: "sub_agent",
        projectId: project.id,
        subAgentId: subAgent.id,
      });

      let mcpResolved = false;
      const suspendedMcpFetch = fetch(`${env.httpUrl}/mcp?st=${mcpSession.token}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 99,
          method: "tools/call",
          params: {
            name: "anna_ask_decision",
            arguments: {
              category: "MCP 架构二选一",
              title: "决策卡挂起存储方案",
              description: "请选择 SQLite WAL 持久化或纯内存队列",
              options: [
                { id: "opt_sqlite", label: "SQLite WAL 持久化", sub: "关窗重启零丢失", recommended: true },
                { id: "opt_mem", label: "纯内存队列", sub: "简单但重启丢失" },
              ],
            },
          },
        }),
      }).then(async (res) => {
        mcpResolved = true;
        return { status: res.status, body: await res.json() };
      });

      // Wait until pending card is persisted in SQLite
      await waitUntil(() => env.daemon.repos.decisions.listPending().length === 1);
      expect(mcpResolved).toBe(false); // HTTP MCP request is genuinely suspended!

      // Simulate desktop window closing & reopening
      await client1.close();
      const client2 = await TestWsClient.connect(env.wsUrl, env.token);

      // Cross-project listPending (no projectId) sees the pending card
      const pending = await client2.call("decision.listPending", {});
      expect(pending.cards.length).toBe(1);
      const card = pending.cards[0]!;
      expect(card.status).toBe("pending");

      // Resolve from ANNA global channel
      const memVerBefore = env.daemon.repos.projects.getById(project.id)!.memoryVersion;
      const memPanelBefore = await client2.call("memory.getProject", { projectId: project.id });
      const res1 = await client2.call("decision.resolve", {
        decisionId: card.id,
        optionId: "opt_sqlite",
        resolvedFromChannel: "anna",
      });
      expect(res1.status).toBe("resolved");
      expect(res1.card.chosenOptionId).toBe("opt_sqlite");
      expect(res1.card.memoryEntryId).toBeNull();
      // C-028: the retired `project_memory` table is never written by DecisionGate (no version bump).
      expect(res1.projectMemoryVersion).toBe(memVerBefore);

      // Suspended HTTP MCP call immediately unblocks and receives chosenOptionId!
      const mcpResult = await suspendedMcpFetch;
      expect(mcpResult.status).toBe(200);
      const mcpText = (mcpResult.body as { result: { content: Array<{ text: string }> } }).result
        .content[0]!.text;
      expect(mcpText).toContain("opt_sqlite");

      // Idempotency: resolving the same card again returns 'already_resolved' and does NOT bump memory version
      const res2 = await client2.call("decision.resolve", {
        decisionId: card.id,
        optionId: "opt_sqlite",
        resolvedFromChannel: "project",
      });
      expect(res2.status).toBe("already_resolved");
      expect(res2.projectMemoryVersion).toBe(memVerBefore);

      const memPanel = await client2.call("memory.getProject", { projectId: project.id });
      expect(memPanel.decisions.length).toBe(memPanelBefore.decisions.length);
      expect(memPanel.decisions.some((d) => d.content.includes("SQLite WAL 持久化"))).toBe(false);
      expect(env.daemon.repos.memory.listProjectActive(project.id).some((m) => m.category === "decision")).toBe(false);
      expect(
        client2.events.some(
          (ev) => ev.type === "memory.projectUpdated" && ev.payload.projectId === project.id,
        ),
      ).toBe(false);

      await client2.close();
    } finally {
      await env.cleanup();
    }
  });
});
