import { Database } from "bun:sqlite";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import type { ProjectSummaryDTO } from "@anna/shared";
import { AnnaDaemon } from "../src/daemon.ts";
import { runMigrationsAndSeed } from "../src/db/schema.ts";
import { createTempDir, createTestDaemon, TestWsClient } from "./helpers.ts";

describe("T42: project pin/unpin persistence, sorting, broadcast, and migration", () => {
  test("legacy projects table without pinned_at migrates cleanly via ensureColumn", () => {
    const tempDir = createTempDir("anna-pin-mig-");
    const dbPath = join(tempDir, "legacy.db");
    const db = new Database(dbPath, { create: true });
    try {
      db.exec(`
        CREATE TABLE projects (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          slug TEXT NOT NULL UNIQUE,
          root_path TEXT NOT NULL UNIQUE,
          default_branch TEXT NOT NULL DEFAULT 'main',
          integration_branch TEXT NOT NULL DEFAULT 'main',
          color TEXT NOT NULL,
          orchestrator_cli TEXT NOT NULL DEFAULT 'claude',
          orchestrator_status TEXT NOT NULL DEFAULT 'idle',
          copy_untracked_json TEXT NOT NULL DEFAULT '[]',
          memory_version INTEGER NOT NULL DEFAULT 1,
          stall_count INTEGER NOT NULL DEFAULT 0,
          cost_spent_usd REAL NOT NULL DEFAULT 0.0,
          cost_budget_usd REAL NOT NULL DEFAULT 0.0,
          next_port_index INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL DEFAULT 'active',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        INSERT INTO projects (id, name, slug, root_path, color, created_at, updated_at)
        VALUES ('proj_legacy_1', 'Legacy Bot', 'legacy-bot', '/tmp/legacy-bot', '#5E81AC', 1000, 1000);
      `);

      runMigrationsAndSeed(db);

      const cols = db.query("PRAGMA table_info(projects)").all() as Array<{ name: string }>;
      expect(cols.some((c) => c.name === "pinned_at")).toBe(true);

      const row = db
        .query("SELECT id, name, pinned_at FROM projects WHERE id = 'proj_legacy_1'")
        .get() as { id: string; name: string; pinned_at: number | null } | null;
      expect(row).toEqual({ id: "proj_legacy_1", name: "Legacy Bot", pinned_at: null });
    } finally {
      db.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("project.update pin/unpin persists, preserves pinnedAt, sorts project.list, broadcasts project.updated, and survives restart", async () => {
    const env = await createTestDaemon();
    const { annaHome, tempRoot } = env;
    let restartedDaemon: AnnaDaemon | null = null;
    try {
      const c1 = await TestWsClient.connect(env.wsUrl, env.token);
      const c2 = await TestWsClient.connect(env.wsUrl, env.token);

      // Create three daily bots in deterministic created_at order: Alpha, Beta, Gamma
      const pAlpha = (
        await c1.call("project.create", { name: "Alpha", botKind: "daily" })
      ).project;
      await Bun.sleep(5);
      const pBeta = (
        await c1.call("project.create", { name: "Beta", botKind: "daily" })
      ).project;
      await Bun.sleep(5);
      const pGamma = (
        await c1.call("project.create", { name: "Gamma", botKind: "daily" })
      ).project;

      // Default unpinned state & created_at ASC order
      expect(pAlpha.pinned).toBe(false);
      expect(pAlpha.pinnedAt).toBeNull();
      const initialList = (await c1.call("project.list")).projects;
      expect(initialList.map((p) => p.id)).toEqual([pAlpha.id, pBeta.id, pGamma.id]);

      // 1. Pin Beta via `pinned: true` and verify `project.updated` broadcast to peer client c2
      const pinBetaEvPromise = c2.waitForEvent(
        (ev) =>
          ev.type === "project.updated" &&
          (ev.payload as { project: ProjectSummaryDTO }).project.id === pBeta.id &&
          (ev.payload as { project: ProjectSummaryDTO }).project.pinned === true,
      );
      const betaPinned = (
        await c1.call("project.update", { projectId: pBeta.id, pinned: true })
      ).project;
      expect(betaPinned.pinned).toBe(true);
      expect(typeof betaPinned.pinnedAt).toBe("number");
      expect(betaPinned.pinnedAt!).toBeGreaterThan(0);

      const pinBetaEv = await pinBetaEvPromise;
      const evProject = (pinBetaEv.payload as { project: ProjectSummaryDTO }).project;
      expect(evProject.pinned).toBe(true);
      expect(evProject.pinnedAt).toBe(betaPinned.pinnedAt);

      // 2. Calling `pinned: true` again on already-pinned Beta keeps original `pinnedAt`
      await Bun.sleep(10);
      const betaPinnedAgain = (
        await c1.call("project.update", { projectId: pBeta.id, pinned: true })
      ).project;
      expect(betaPinnedAgain.pinned).toBe(true);
      expect(betaPinnedAgain.pinnedAt).toBe(betaPinned.pinnedAt);

      // 3. Pin Gamma with an explicit newer `pinnedAt` timestamp
      const gammaPinTs = (betaPinned.pinnedAt ?? Date.now()) + 5000;
      const gammaPinned = (
        await c1.call("project.update", { projectId: pGamma.id, pinnedAt: gammaPinTs })
      ).project;
      expect(gammaPinned.pinned).toBe(true);
      expect(gammaPinned.pinnedAt).toBe(gammaPinTs);

      // List order: pinned first by pinned_at DESC (Gamma, Beta), then unpinned by created_at ASC (Alpha)
      const sortedList = (await c1.call("project.list")).projects;
      expect(sortedList.map((p) => p.id)).toEqual([pGamma.id, pBeta.id, pAlpha.id]);

      // 4. Unpin Beta via `pinned: false` and verify `project.updated` broadcast
      const unpinBetaEvPromise = c2.waitForEvent(
        (ev) =>
          ev.type === "project.updated" &&
          (ev.payload as { project: ProjectSummaryDTO }).project.id === pBeta.id &&
          (ev.payload as { project: ProjectSummaryDTO }).project.pinned === false,
      );
      const betaUnpinned = (
        await c1.call("project.update", { projectId: pBeta.id, pinned: false })
      ).project;
      expect(betaUnpinned.pinned).toBe(false);
      expect(betaUnpinned.pinnedAt).toBeNull();

      const unpinEv = await unpinBetaEvPromise;
      const unpinEvProj = (unpinEv.payload as { project: ProjectSummaryDTO }).project;
      expect(unpinEvProj.pinned).toBe(false);
      expect(unpinEvProj.pinnedAt).toBeNull();

      // List order now: Gamma (pinned), then Alpha, Beta (unpinned in created_at ASC order)
      const afterUnpinList = (await c1.call("project.list")).projects;
      expect(afterUnpinList.map((p) => p.id)).toEqual([pGamma.id, pAlpha.id, pBeta.id]);

      // 5. Explicit `pinnedAt: null` unpins Gamma; then re-pin Alpha with explicit timestamp for restart check
      const gammaUnpinned = (
        await c1.call("project.update", { projectId: pGamma.id, pinnedAt: null })
      ).project;
      expect(gammaUnpinned.pinned).toBe(false);
      expect(gammaUnpinned.pinnedAt).toBeNull();

      const alphaPinTs = Date.now() + 10_000;
      await c1.call("project.update", { projectId: pAlpha.id, pinnedAt: alphaPinTs });
      const betaPinTs = alphaPinTs + 2_000;
      await c1.call("project.update", { projectId: pBeta.id, pinnedAt: betaPinTs });

      await c1.close();
      await c2.close();

      // 6. Restart daemon against the same annaHome and verify persistence & sorting
      await env.daemon.stop();

      restartedDaemon = new AnnaDaemon({
        annaHome,
        port: 0,
        writeDiscoveryFile: true,
        startBackgroundTimers: false,
      });
      const restartedInfo = restartedDaemon.start();
      const c3 = await TestWsClient.connect(restartedInfo.wsUrl, restartedInfo.token);

      const hello = await c3.call("system.hello", {
        clientName: "t42-restart",
        clientVersion: "1.0.0",
        lastSeqId: 0,
      });
      expect(hello.syncMode).toBe("full_snapshot");
      expect(hello.snapshot?.projects.map((p) => p.id)).toEqual([pBeta.id, pAlpha.id, pGamma.id]);

      const reloadedList = (await c3.call("project.list")).projects;
      expect(reloadedList.map((p) => p.id)).toEqual([pBeta.id, pAlpha.id, pGamma.id]);
      expect(reloadedList[0]?.pinned).toBe(true);
      expect(reloadedList[0]?.pinnedAt).toBe(betaPinTs);
      expect(reloadedList[1]?.pinned).toBe(true);
      expect(reloadedList[1]?.pinnedAt).toBe(alphaPinTs);
      expect(reloadedList[2]?.pinned).toBe(false);
      expect(reloadedList[2]?.pinnedAt).toBeNull();

      await c3.close();
    } finally {
      if (restartedDaemon) {
        await restartedDaemon.stop();
      }
      await env.daemon.stop().catch(() => {});
      for (let i = 0; i < 5; i++) {
        try {
          rmSync(tempRoot, { recursive: true, force: true });
          break;
        } catch {
          await Bun.sleep(150);
        }
      }
    }
  }, 60_000);
});
