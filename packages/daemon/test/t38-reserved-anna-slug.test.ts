import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { migrateReservedAnnaProjectSlugs, runMigrationsAndSeed } from "../src/db/schema.ts";
import { createTempDir, createTestDaemon, createTestGitRepo, TestWsClient } from "./helpers.ts";

describe("T38: Reserve global @anna handle and migrate legacy slug='anna' projects", () => {
  test("T38.1: creating projects named ANNA / PROJECT ANNA / explicit slug='anna' avoids reserved slug 'anna'", async () => {
    const sandbox = createTempDir("anna-t38-slug-");
    const repo1 = await createTestGitRepo(sandbox, "RepoAnna1");
    const repo2 = await createTestGitRepo(sandbox, "RepoProjectAnna2");
    const repo3 = await createTestGitRepo(sandbox, "RepoAnnaExplicit3");
    const env = await createTestDaemon();

    try {
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      // 1. Named "ANNA" -> must avoid reserved "anna" and become "project-anna"
      const p1 = await client.call("project.create", {
        name: "ANNA",
        rootPath: repo1,
      });
      expect(p1.project.slug).toBe("project-anna");
      expect(p1.project.handle).toBe("project-anna");

      // 2. Named "PROJECT ANNA" -> collides with "project-anna", appends suffix -> "project-anna-2"
      const p2 = await client.call("project.create", {
        name: "PROJECT ANNA",
        rootPath: repo2,
      });
      expect(p2.project.slug).toBe("project-anna-2");
      expect(p2.project.handle).toBe("project-anna-2");

      // 3. Passing explicit slug="anna" directly through ProjectService -> becomes "project-anna-3"
      const p3 = await env.daemon.projectService.createProject({
        name: "Custom Core",
        slug: "anna",
        rootPath: repo3,
      });
      expect(p3.slug).toBe("project-anna-3");
      expect(p3.handle).toBe("project-anna-3");

      // No managed project occupies reserved slug "anna"
      const listed = await client.call("project.list", { includeArchived: true });
      expect(listed.projects.some((p) => p.slug.toLowerCase() === "anna")).toBe(false);

      await client.close();
    } finally {
      await env.cleanup();
      rmSync(sandbox, { recursive: true, force: true });
    }
  });

  test("T38.2: startup migration idempotently migrates legacy slug='anna' to 'project-anna' or 'project-anna-2' on conflict", () => {
    // Case A: clean migration (no existing project-anna)
    const db1 = new Database(":memory:");
    try {
      runMigrationsAndSeed(db1);
      const now = Date.now();
      db1
        .query(
          `INSERT INTO projects (id, name, slug, root_path, color, created_at, updated_at)
           VALUES ('proj_legacy_anna', 'PROJECT ANNA', 'anna', 'E:\\Fake\\ANNA', '#88c0d0', ?, ?)`,
        )
        .run(now, now);

      const firstRun = migrateReservedAnnaProjectSlugs(db1, now + 1000);
      expect(firstRun).toEqual([
        { id: "proj_legacy_anna", oldSlug: "anna", newSlug: "project-anna" },
      ]);
      const row1 = db1
        .query("SELECT slug FROM projects WHERE id = 'proj_legacy_anna'")
        .get() as { slug: string };
      expect(row1.slug).toBe("project-anna");

      // Re-running migration (and full runMigrationsAndSeed) is strictly idempotent
      expect(migrateReservedAnnaProjectSlugs(db1, now + 2000)).toEqual([]);
      runMigrationsAndSeed(db1);
      const row1After = db1
        .query("SELECT slug FROM projects WHERE id = 'proj_legacy_anna'")
        .get() as { slug: string };
      expect(row1After.slug).toBe("project-anna");
    } finally {
      db1.close();
    }

    // Case B: collision with an existing 'project-anna' row -> falls back to 'project-anna-2'
    const db2 = new Database(":memory:");
    try {
      runMigrationsAndSeed(db2);
      const now = Date.now();
      db2
        .query(
          `INSERT INTO projects (id, name, slug, root_path, color, created_at, updated_at)
           VALUES ('proj_existing', 'Existing Project Anna', 'project-anna', 'E:\\Fake\\Existing', '#a3be8c', ?, ?)`,
        )
        .run(now, now);
      db2
        .query(
          `INSERT INTO projects (id, name, slug, root_path, color, created_at, updated_at)
           VALUES ('proj_conflict_anna', 'ANNA', 'anna', 'E:\\Fake\\Conflict', '#ebcb8b', ?, ?)`,
        )
        .run(now + 1, now + 1);

      runMigrationsAndSeed(db2);

      const existingRow = db2
        .query("SELECT slug FROM projects WHERE id = 'proj_existing'")
        .get() as { slug: string };
      const migratedRow = db2
        .query("SELECT slug FROM projects WHERE id = 'proj_conflict_anna'")
        .get() as { slug: string };
      expect(existingRow.slug).toBe("project-anna");
      expect(migratedRow.slug).toBe("project-anna-2");

      // Second startup migration pass is a no-op
      expect(migrateReservedAnnaProjectSlugs(db2, now + 5000)).toEqual([]);
    } finally {
      db2.close();
    }
  });
});
