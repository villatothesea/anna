import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CLI_DRIVER_IDS } from "@anna/shared";
import { CliSupplyRegistry } from "../src/cli-supply/registry.ts";
import { HELLO_ACCOUNT_PROBE_BUDGET_MS } from "../src/daemon.ts";
import { SCHEMA_USER_VERSION, SCHEMA_VERSION } from "../src/db/schema.ts";
import { AnnaSqlite } from "../src/db/sqlite.ts";
import { createTestDaemon, TestWsClient } from "./helpers.ts";

describe("T134: C-286 cold-boot fast-path (zero-CLI hello, single-flight/disk cliRegistry, SQLite user_version, upgrade EXE-before-icon)", () => {
  test("1. CliSupplyRegistry deduplicates concurrent list() via single-flight and serves disk cache synchronously via listInstant()", async () => {
    const dir = mkdtempSync(join(tmpdir(), "anna-t134-reg-"));
    try {
      const cacheFile = join(dir, "cli-supply-cache.json");
      const seededItems = [
        {
          id: "antigravity" as const,
          displayName: "Antigravity (agy)",
          tier: "primary" as const,
          installed: true,
          ready: true,
          executablePath: "C:\\fake\\agy.cmd",
          version: "1.2.3",
          preferredTransport: "stream_json" as const,
          supportsAcp: true,
          supportsStreamJson: true,
          supportsNativeFork: false,
          defaultModelId: "gemini-4-neon",
          models: [{ id: "gemini-4-neon", label: "Gemini 4 Neon" }],
        },
      ];
      writeFileSync(
        cacheFile,
        JSON.stringify({ version: 1, savedAt: Date.now(), items: seededItems }),
        "utf8",
      );

      // Brand-new registry loads disk cache in constructor; listInstant() returns it synchronously in <5ms
      const reg = new CliSupplyRegistry(dir);
      const t0 = performance.now();
      const instant = reg.listInstant();
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs).toBeLessThan(20);
      expect(instant.length).toBe(1);
      expect(instant[0]?.id).toBe("antigravity");
      expect(instant[0]?.version).toBe("1.2.3");

      // Concurrent list(false) calls must share the exact same single-flight promise
      const reg2 = new CliSupplyRegistry(dir);
      const p1 = reg2.list(false);
      const p2 = reg2.list(false);
      const p3 = reg2.list(false);
      expect(p1).toBe(p2);
      expect(p2).toBe(p3);
      const settled = await p1;
      expect(Array.isArray(settled)).toBe(true);
      expect(settled.length).toBe(CLI_DRIVER_IDS.length);
      expect(existsSync(cacheFile)).toBe(true);
      const persisted = JSON.parse(readFileSync(cacheFile, "utf8")) as {
        version: number;
        savedAt: number;
        items: unknown[];
      };
      expect(persisted.version).toBe(2);
      expect(persisted.items.length).toBe(CLI_DRIVER_IDS.length);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test("2. system.hello answers immediately with HELLO_ACCOUNT_PROBE_BUDGET_MS=0 even if ensureInitialProbed hangs", async () => {
    expect(HELLO_ACCOUNT_PROBE_BUDGET_MS).toBe(0);
    const env = await createTestDaemon();
    try {
      // Simulate a slow CLI account probe (5s) — system.hello MUST NOT block on it
      env.daemon.cliAccountService.ensureInitialProbed = () =>
        new Promise<void>((resolveLater) => {
          const timer = setTimeout(resolveLater, 5_000);
          timer.unref?.();
        });

      const client = await TestWsClient.connect(env.wsUrl, env.token);
      const t0 = performance.now();
      const hello = await client.call("system.hello", {
        clientName: "anna-desktop-nsh",
        clientVersion: "0.1.01",
        lastSeqId: 0,
      });
      const elapsedMs = performance.now() - t0;

      expect(hello.syncMode).toBe("full_snapshot");
      expect(hello.snapshot).toBeDefined();
      expect(Array.isArray(hello.snapshot?.cliSupply)).toBe(true);
      expect(elapsedMs).toBeLessThan(1_500);
      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test("3. SQLite stamps PRAGMA user_version = SCHEMA_USER_VERSION and reopens via fast-path without FTS rebuild", () => {
    const dir = mkdtempSync(join(tmpdir(), "anna-t134-sqlite-"));
    try {
      const dbPath = join(dir, "anna.sqlite");
      const db1 = new AnnaSqlite(dbPath);
      const uv1 = db1.db.query("PRAGMA user_version").get() as { user_version: number };
      expect(uv1.user_version).toBe(SCHEMA_USER_VERSION);
      const sv1 = db1.db
        .query("SELECT schema_version FROM system_state WHERE id = 'singleton'")
        .get() as { schema_version: number };
      expect(sv1.schema_version).toBe(SCHEMA_VERSION);
      db1.close();

      // Reopen existing DB: PRAGMA user_version remains stamped and opens cleanly via fast-path
      const t0 = performance.now();
      const db2 = new AnnaSqlite(dbPath);
      const reopenMs = performance.now() - t0;
      const uv2 = db2.db.query("PRAGMA user_version").get() as { user_version: number };
      expect(uv2.user_version).toBe(SCHEMA_USER_VERSION);
      expect(reopenMs).toBeLessThan(100);
      // FTS5 tables remain present & queryable
      const ftsTables = db2.db
        .query("SELECT name FROM sqlite_master WHERE name IN ('global_memory_fts', 'memory_nodes_fts')")
        .all() as Array<{ name: string }>;
      expect(ftsTables.length).toBe(2);
      db2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("4. scripts/upgrade-portable.ps1 launches ANNA.exe BEFORE scheduling async Shell icon cache refresh", () => {
    const repoRoot = resolve(import.meta.dir, "..", "..", "..");
    const scriptPath = join(repoRoot, "scripts", "upgrade-portable.ps1");
    const src = readFileSync(scriptPath, "utf8");

    const launchIdx = src.indexOf("Start-Process -FilePath $AnnaExe -WorkingDirectory $InstallDir");
    const iconCallIdx = src.indexOf("Start-AsyncShellIconCacheRefresh -ExePath $DeployedExe -TargetDir $InstallDir");
    expect(launchIdx).toBeGreaterThan(0);
    expect(iconCallIdx).toBeGreaterThan(launchIdx);
    expect(src).toContain("Refresh-WindowsShellIconCache");
    expect(src).toContain("WindowStyle]::Hidden");
  });
});
