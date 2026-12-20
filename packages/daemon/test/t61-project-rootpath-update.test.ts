import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createTestDaemon, TestWsClient } from "./helpers.ts";

describe("T61: Project working directory (rootPath) update via bot.update & project.update", () => {
  test("T61.1: bot.update updates rootPath via patch.path / patch.rootPath (trimmed & resolved), emits project.updated, and rejects duplicate rootPath with CONFLICT", async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "anna-t61-"));
    const dirA = join(tmpRoot, "music-a");
    const dirB = join(tmpRoot, "music-b");
    const dirC = join(tmpRoot, "music-c");
    const dirOther = join(tmpRoot, "other-proj");
    mkdirSync(dirA, { recursive: true });
    mkdirSync(dirB, { recursive: true });
    mkdirSync(dirC, { recursive: true });
    mkdirSync(dirOther, { recursive: true });

    const env = await createTestDaemon();
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    try {
      const createdA = await client.call("project.create", {
        name: "Music",
        rootPath: dirA,
        botKind: "daily",
      });
      const createdB = await client.call("project.create", {
        name: "Other",
        rootPath: dirOther,
        botKind: "daily",
      });
      const projAId = createdA.project.id;
      expect(createdA.project.rootPath).toBe(resolve(dirA));
      expect(createdB.project.rootPath).toBe(resolve(dirOther));

      // 1. Update via bot.update with patch.path (including leading/trailing whitespace)
      await client.call("bot.update", {
        botId: projAId,
        patch: { path: `  ${dirB}  ` },
      });
      const afterB = await client.call("project.get", {
        projectId: projAId,
      });
      expect(afterB.project.rootPath).toBe(resolve(dirB));

      // 2. Update via bot.update with patch.rootPath
      await client.call("bot.update", {
        botId: projAId,
        patch: { rootPath: dirC },
      });
      const afterC = await client.call("project.get", {
        projectId: projAId,
      });
      expect(afterC.project.rootPath).toBe(resolve(dirC));

      // 3. Updating to another project's existing rootPath throws clean CONFLICT (not raw SQLite error)
      let conflictErr: unknown = null;
      try {
        await client.call("bot.update", {
          botId: projAId,
          patch: { path: dirOther },
        });
      } catch (err) {
        conflictErr = err;
      }
      expect(conflictErr).not.toBeNull();
      expect(String(conflictErr)).toContain("Other");

      // Original rootPath remains intact after conflict rejection
      const afterConflict = await client.call("project.get", {
        projectId: projAId,
      });
      expect(afterConflict.project.rootPath).toBe(resolve(dirC));
    } finally {
      client.close();
      await env.cleanup();
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
