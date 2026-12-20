import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestDaemon, createTestGitRepo, TestWsClient } from "./helpers.ts";

describe("T34: DiffService mergedCommit fallback after worktree reclamation", () => {
  test("returns real unified diff & parsed file hunks via mergedCommit after merge reclaims worktree", async () => {
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "MergedDiffRepo", {
        "src/app.ts": "export const greeting = 'hello';\nexport const count = 1;\n",
      });

      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "MergedDiffRepo",
        rootPath: repoDir,
      });

      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Add todo module & update app greeting",
        cliDriver: "claude",
        allowedPaths: ["src/**"],
      });

      // Make real tracked + untracked changes in the isolated worktree
      mkdirSync(join(subAgent.worktreePath, "src"), { recursive: true });
      writeFileSync(
        join(subAgent.worktreePath, "src", "app.ts"),
        "export const greeting = 'hello ANNA';\nexport const count = 2;\n",
        "utf8",
      );
      writeFileSync(
        join(subAgent.worktreePath, "src", "todo.ts"),
        "export interface TodoItem {\n  id: string;\n  done: boolean;\n}\n",
        "utf8",
      );

      // Merge via 4-step pipeline with explicit archive -> creates --no-ff merge commit and reclaims worktree
      const mergeRes = await client.call("worktree.merge", {
        subAgentId: subAgent.id,
        postMerge: "archive",
      });
      expect(mergeRes.merged).toBe(true);
      expect(mergeRes.mergedCommit).toBeTruthy();
      expect(existsSync(subAgent.worktreePath)).toBe(false);

      // Call `worktree.diff` RPC AFTER the worktree directory has been deleted
      const diffDto = await client.call("worktree.diff", { subAgentId: subAgent.id });
      expect(diffDto.subAgentId).toBe(subAgent.id);
      expect(diffDto.rawPatch).toContain("diff --git a/src/app.ts b/src/app.ts");
      expect(diffDto.rawPatch).toContain("diff --git a/src/todo.ts b/src/todo.ts");
      expect(diffDto.rawPatch).toContain("+export const greeting = 'hello ANNA';");
      expect(diffDto.rawPatch).toContain("+export interface TodoItem {");

      const appFile = diffDto.files.find((f) => f.filePath === "src/app.ts");
      const todoFile = diffDto.files.find((f) => f.filePath === "src/todo.ts");
      expect(appFile).toBeTruthy();
      expect(todoFile).toBeTruthy();

      expect(appFile!.flag).toBe("M");
      expect(appFile!.add).toBe(2);
      expect(appFile!.del).toBe(2);
      expect(appFile!.hunks.length).toBeGreaterThan(0);

      expect(todoFile!.flag).toBe("A");
      expect(todoFile!.add).toBe(4);
      expect(todoFile!.del).toBe(0);
      expect(todoFile!.hunks.length).toBeGreaterThan(0);

      expect(diffDto.stats.add).toBe(6);
      expect(diffDto.stats.del).toBe(2);
      expect(diffDto.scopeViolations).toEqual([]);

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);

  test("returns empty files gracefully when worktree is absent and mergedCommit is null", async () => {
    const env = await createTestDaemon();
    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "DiscardedDiffRepo");
      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const { project } = await client.call("project.create", {
        name: "DiscardedDiffRepo",
        rootPath: repoDir,
      });

      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        taskTitle: "Discard me",
        cliDriver: "claude",
      });

      await client.call("subagent.discard", { subAgentId: subAgent.id, deleteBranch: true });
      expect(existsSync(subAgent.worktreePath)).toBe(false);

      const diffDto = await client.call("worktree.diff", { subAgentId: subAgent.id });
      expect(diffDto.rawPatch).toBe("");
      expect(diffDto.files).toEqual([]);

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 20_000);
});
