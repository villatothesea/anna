/**
 * T15: Scheduled Automations Full-Stack Verification & Real Live CLI Self-Hosting Bug-Fix E2E
 *
 * Covers:
 * - T15.1: Scheduled Automations (precheck_cmd exit 0 vs non-0 -> skipped_precheck zero-token,
 *          once auto-disable, missed_run_grace_minutes catch-up vs skip, session_mode fresh/reuse,
 *          results_to bot/debrief/group:<id>, and v3->v4 legacy SQLite DB migration)
 * - T15.2: Dynamic .anna/endpoint.cmd generation & restart refresh, Hook env injection,
 *          plus full feature sweep (fs.*, calendar CRUD, groupchat conclude->memory,
 *          @handle + skills.list, single-active CLI account mutex, ANNA archive/delete protection)
 * - T15.3: REAL Live CLI Self-Hosting Bug-Fix E2E (zero mocked CLI!):
 *          Initializes a real temp Git repo with an intentional TypeScript bug + failing test,
 *          starts real `annad` (temp ANNA_HOME), spawns an isolated Git Worktree Sub-Agent driven
 *          by real `claude` CLI (2.1.334, bypass mode, auto-fallback to codex/opencode if limited),
 *          verifies clean Unified Diff, verify_cmd FAIL -> PASS, 4-step controlled merge into main,
 *          and zero-residue Worktree cleanup!
 */
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CliDriverId } from "@anna/shared";
import { AnnaDaemon } from "../src/daemon.ts";
import {
  computeAcpCatalogCacheKey,
  parseAcpSessionCatalog,
  splitMergedAcpModelId,
} from "../src/cli-supply/registry.ts";
import { parseAgyUsageJson } from "../src/cli-supply/usage-service.ts";
import { runMigrationsAndSeed } from "../src/db/schema.ts";
import { runShellVerifyCommand } from "../src/worktree/merge-pipeline.ts";
import {
  createTempDir,
  createTestDaemon,
  createTestGitRepo,
  TestWsClient,
  waitUntil,
} from "./helpers.ts";

describe("T15: Scheduled Automations, Dynamic endpoint.cmd, Full Feature Sweep & Live CLI Self-Hosting E2E", () => {
  test("T15.1: Scheduled Automations (precheck_cmd, skipped_precheck, once, missed_run_grace_minutes, session_mode, results_to, v3->v4 migration)", async () => {
    const driverCalls: Array<{
      prompt: string;
      externalSid: string | null | undefined;
    }> = [];

    const env = await createTestDaemon({
      fixtureHandler: async (req) => {
        driverCalls.push({
          prompt: req.prompt,
          externalSid: req.externalSid,
        });
        return {
          text: `AUTO_RUN_OK sid=${req.externalSid ?? "fresh"} :: ${req.prompt.slice(0, 60)}`,
          externalSid: req.externalSid ?? `sid-${driverCalls.length}`,
          costUsd: 0.001,
          exitCode: 0,
          aborted: false,
        };
      },
    });

    try {
      const repoDir = await createTestGitRepo(env.tempRoot, "OrcaSchedRepo");
      const client = await TestWsClient.connect(env.wsUrl, env.token);

      const { project } = await client.call("project.create", {
        name: "OrcaSchedRepo",
        rootPath: repoDir,
      });

      // Seed existing externalSid on ANNA so we can prove session_mode 'fresh' vs 'reuse'
      env.daemon.repos.settings.setAnnaExternalSid("anna-persistent-sid-001");

      // 1. precheck_cmd returning non-zero -> skipped_precheck with ZERO AI driver calls
      const precheckFailCmd = process.platform === "win32" ? "exit 1" : "exit 1";
      const { schedule: skippedSched } = await client.call("schedule.upsert", {
        name: "Zero-Token Precheck Gate (Fail)",
        targetKind: "project",
        projectId: project.id,
        triggerKind: "interval",
        intervalMinutes: 30,
        prompt: "Should never wake AI when precheck exits 1",
        precheckCmd: precheckFailCmd,
        precheckTimeoutSec: 30,
        once: true,
        enabled: true,
      });
      expect(skippedSched.precheckCmd).toBe(precheckFailCmd);
      expect(skippedSched.precheckTimeoutSec).toBe(30);
      expect(skippedSched.once).toBe(true);

      const skippedRes = await client.call("schedule.runNow", { scheduleId: skippedSched.id });
      expect(skippedRes.run.status).toBe("skipped_precheck");
      expect(skippedRes.schedule.lastStatus).toBe("skipped_precheck");
      // Must NOT disable `once` when precheck skipped, and MUST NOT invoke AI driver!
      expect(skippedRes.schedule.enabled).toBe(true);
      expect(driverCalls.length).toBe(0);

      const skippedRuns = await client.call("schedule.runs", { scheduleId: skippedSched.id });
      expect(skippedRuns.runs[0]?.status).toBe("skipped_precheck");

      // 2. precheck_cmd returning 0 -> wakes AI Bot + `once: true` auto-disables after success
      const precheckPassCmd = process.platform === "win32" ? "Write-Output 'DIRTY'; exit 0" : "echo DIRTY; exit 0";
      const { schedule: passOnceSched } = await client.call("schedule.upsert", {
        id: skippedSched.id,
        name: "Zero-Token Precheck Gate (Pass + Once)",
        targetKind: "project",
        projectId: project.id,
        triggerKind: "interval",
        intervalMinutes: 30,
        prompt: "Precheck passed, inspect dirty changes once",
        precheckCmd: precheckPassCmd,
        precheckTimeoutSec: 30,
        once: true,
        sessionMode: "fresh",
        resultsTo: "debrief",
        enabled: true,
      });
      expect(passOnceSched.resultsTo).toBe("debrief");

      const passRes = await client.call("schedule.runNow", { scheduleId: passOnceSched.id });
      expect(passRes.run.status).toBe("ok");
      expect(passRes.schedule.lastStatus).toBe("ok");
      // One-shot schedule auto-disables after successful execution!
      expect(passRes.schedule.enabled).toBe(false);
      expect(passRes.schedule.nextRunAt).toBeNull();
      expect(driverCalls.length).toBe(1);

      // Verify `results_to: 'debrief'` mirrored output into ANNA's debrief stream!
      const annaHist = await client.call("chat.history", { channel: "anna", limit: 20 });
      expect(
        annaHist.messages.some(
          (m) =>
            m.senderName === "ANNA · 定时简报" &&
            m.contentMd.includes("Zero-Token Precheck Gate (Pass + Once)"),
        ),
      ).toBe(true);

      // 3. session_mode: 'fresh' vs 'reuse' + results_to: 'bot'
      const { schedule: freshSched } = await client.call("schedule.upsert", {
        name: "Fresh Session -> ANNA",
        targetKind: "anna",
        triggerKind: "cron",
        cronExpr: "0 9 * * *",
        prompt: "Run fresh briefing and route to ANNA",
        sessionMode: "fresh",
        resultsTo: "bot",
        enabled: true,
      });
      await client.call("schedule.runNow", { scheduleId: freshSched.id });
      expect(driverCalls[driverCalls.length - 1]?.externalSid).toBeNull();
      // Persistent ANNA sid must remain untouched after fresh run
      expect(env.daemon.repos.settings.get().annaExternalSid).toBe("anna-persistent-sid-001");

      // Verify ANNA received the fresh run output
      const freshHist = await client.call("chat.history", { channel: "anna", limit: 30 });
      expect(
        freshHist.messages.some(
          (m) => m.senderKind === "anna" && m.contentMd.includes("AUTO_RUN_OK"),
        ),
      ).toBe(true);

      const { schedule: reuseSched } = await client.call("schedule.upsert", {
        name: "Reuse Session Schedule",
        targetKind: "anna",
        triggerKind: "interval",
        intervalMinutes: 60,
        prompt: "Continue in existing ANNA session",
        sessionMode: "reuse",
        resultsTo: "bot",
        enabled: true,
      });
      await client.call("schedule.runNow", { scheduleId: reuseSched.id });
      expect(driverCalls[driverCalls.length - 1]?.externalSid).toBe("anna-persistent-sid-001");

      // 4. missed_run_grace_minutes: within grace -> catch up; beyond grace -> fast-forward without spamming
      const now = Date.now();
      const { schedule: graceCatchup } = await client.call("schedule.upsert", {
        name: "Grace Catchup (5m late, 30m grace)",
        targetKind: "anna",
        triggerKind: "interval",
        intervalMinutes: 60,
        missedRunGraceMinutes: 30,
        prompt: "Catch up missed morning brief",
        enabled: true,
      });
      const { schedule: graceSkip } = await client.call("schedule.upsert", {
        name: "Grace Skip (120m late, 30m grace)",
        targetKind: "anna",
        triggerKind: "interval",
        intervalMinutes: 60,
        missedRunGraceMinutes: 30,
        prompt: "Too stale to spam after sleep",
        enabled: true,
      });

      env.daemon.repos.schedules.setNextRunAt(graceCatchup.id, now - 5 * 60_000);
      env.daemon.repos.schedules.setNextRunAt(graceSkip.id, now - 120 * 60_000);

      const callsBeforeTick = driverCalls.length;
      const triggeredCount = await env.daemon.schedulerService.tickOnce(now);
      expect(triggeredCount).toBe(1);
      expect(driverCalls.length).toBe(callsBeforeTick + 1);
      expect(driverCalls[driverCalls.length - 1]?.prompt).toContain("Catch up missed morning brief");

      const skipAfter = env.daemon.repos.schedules.getById(graceSkip.id)!;
      expect(skipAfter.runCount).toBe(0);
      expect(skipAfter.nextRunAt).toBeGreaterThan(now);

      // 5. Legacy v3 SQLite DB safe auto-migration to v4 (preserves rows + allows skipped_precheck)
      const legacyDbPath = join(env.tempRoot, "legacy-v3.sqlite");
      const legacyDb = new Database(legacyDbPath);
      legacyDb.exec(`
        CREATE TABLE schedules (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          target_kind TEXT NOT NULL DEFAULT 'anna' CHECK (target_kind IN ('anna', 'project')),
          project_id TEXT,
          trigger_kind TEXT NOT NULL DEFAULT 'interval' CHECK (trigger_kind IN ('cron', 'interval')),
          cron_expr TEXT,
          interval_minutes INTEGER,
          prompt TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1,
          next_run_at INTEGER,
          last_run_at INTEGER,
          last_status TEXT NOT NULL DEFAULT 'idle' CHECK (last_status IN ('idle', 'running', 'ok', 'error')),
          run_count INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE schedule_runs (
          id TEXT PRIMARY KEY,
          schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
          status TEXT NOT NULL CHECK (status IN ('running', 'ok', 'error')),
          output_summary TEXT,
          started_at INTEGER NOT NULL,
          finished_at INTEGER
        );
        INSERT INTO schedules (id, name, target_kind, trigger_kind, interval_minutes, prompt, enabled, created_at)
        VALUES ('legacy-1', 'Legacy Task', 'anna', 'interval', 15, 'Legacy prompt', 1, 1700000000000);
      `);
      runMigrationsAndSeed(legacyDb);
      const migratedRow = legacyDb
        .query("SELECT id, name, precheck_timeout_sec, missed_run_grace_minutes, once, session_mode, results_to FROM schedules WHERE id = 'legacy-1'")
        .get() as Record<string, unknown>;
      expect(migratedRow.name).toBe("Legacy Task");
      expect(migratedRow.precheck_timeout_sec).toBe(60);
      expect(migratedRow.missed_run_grace_minutes).toBe(30);
      expect(migratedRow.once).toBe(0);
      expect(migratedRow.session_mode).toBe("fresh");
      expect(migratedRow.results_to).toBe("bot");
      // Confirm CHECK constraint was upgraded cleanly to accept 'skipped_precheck'
      legacyDb.query("UPDATE schedules SET last_status = 'skipped_precheck' WHERE id = 'legacy-1'").run();
      legacyDb
        .query("INSERT INTO schedule_runs (id, schedule_id, status, output_summary, started_at, finished_at) VALUES ('lrun-1', 'legacy-1', 'skipped_precheck', 'ok', 1, 2)")
        .run();
      legacyDb.close();

      await client.close();
    } finally {
      await env.cleanup();
    }
  }, 30_000);

  test("T15.2: Dynamic .anna/endpoint.cmd across restarts, Hook env injection & full feature sweep", async () => {
    const tempRoot = createTempDir("anna-t15-2-");
    const annaHome = join(tempRoot, ".anna");

    // Start daemon instance #1
    const daemon1 = new AnnaDaemon({
      annaHome,
      port: 0,
      writeDiscoveryFile: true,
      startBackgroundTimers: false,
    });
    const info1 = daemon1.start();

    try {
      const endpointCmdPath = join(annaHome, "endpoint.cmd");
      expect(existsSync(endpointCmdPath)).toBe(true);
      const content1 = readFileSync(endpointCmdPath, "utf8");
      expect(content1).toContain(`set ANNA_PORT=${info1.port}`);
      expect(content1).toContain(`set ANNA_TOKEN=${info1.token}`);
      expect(content1).toContain(`set ANNA_BASE_URL=${info1.httpUrl}`);
      expect(content1).toContain(`set ANNA_WS_URL=${info1.wsUrl}`);

      // Execute endpoint.cmd from a real Windows batch script and verify values match live daemon
      if (process.platform === "win32") {
        const probeBat = join(tempRoot, "probe-endpoint.cmd");
        writeFileSync(
          probeBat,
          [
            "@echo off",
            `call "${endpointCmdPath}"`,
            "echo %ANNA_PORT%^|%ANNA_TOKEN%^|%ANNA_BASE_URL%",
          ].join("\r\n"),
          "utf8",
        );
        const probe = Bun.spawn(["cmd.exe", "/d", "/c", probeBat], {
          stdout: "pipe",
          stderr: "pipe",
        });
        const out = (await new Response(probe.stdout).text()).trim();
        expect(await probe.exited).toBe(0);
        expect(out).toBe(`${info1.port}|${info1.token}|${info1.httpUrl}`);
      }

      const repoDir = await createTestGitRepo(tempRoot, "SweepRepo", {
        "src/index.ts": "export const hello = 'anna';\n",
        ".anna/skills/deploy-check/SKILL.md": "---\nname: deploy-check\ndescription: Verify release readiness\n---\n# Deploy Check\n",
      });

      const client = await TestWsClient.connect(info1.wsUrl, info1.token);

      // Create dev Bot & verify @handle + skills.list
      const { project } = await client.call("project.create", {
        name: "SweepRepo",
        rootPath: repoDir,
      });
      expect(project.handle).toBe("sweeprepo");
      const { skills } = await client.call("skills.list", { projectId: project.id });
      expect(skills.some((s) => s.name === "deploy-check" && s.source === "project-anna")).toBe(true);

      // Verify cli.list returns real probed models[] (honest empty state when uninstalled/unauthenticated)
      const { drivers: cliItems } = await client.call("cli.list", { forceRefresh: false });
      expect(cliItems.length).toBeGreaterThanOrEqual(4);
      for (const cliItem of cliItems) {
        expect(Array.isArray(cliItem.models)).toBe(true);
        if (cliItem.installed && cliItem.models.length > 0) {
          expect(typeof cliItem.defaultModelId).toBe("string");
        } else if (!cliItem.installed) {
          expect(cliItem.models.length).toBe(0);
        }
      }

      // Hook env injection + auto-trigger on decision.created
      const hookCmd =
        process.platform === "win32"
          ? "Write-Output \"PORT=$env:ANNA_PORT|URL=$env:ANNA_BASE_URL|SCRIPT=$env:ANNA_ENDPOINT_SCRIPT\""
          : "echo \"PORT=$ANNA_PORT|URL=$ANNA_BASE_URL|SCRIPT=$ANNA_ENDPOINT_SCRIPT\"";
      const { hook } = await client.call("hook.upsert", {
        scope: "project",
        projectId: project.id,
        name: "Endpoint Env Verification Hook",
        event: "decision.created",
        actionType: "powershell",
        targetValue: hookCmd,
        enabled: true,
      });
      const tested = await client.call("hook.test", { hookId: hook.id });
      expect(tested.status).toBe("ok");
      expect(tested.output).toContain(`PORT=${info1.port}`);
      expect(tested.output).toContain(`URL=${info1.httpUrl}`);
      expect(tested.output).toContain("endpoint.cmd");

      // Trigger decision.created and confirm hook auto-fires
      const autoHookPromise = client.waitForEvent(
        (ev) => ev.type === "hook.executed" && ev.payload.hook.id === hook.id,
      );
      daemon1.decisionGate.createCard({
        projectId: project.id,
        sourceKind: "mcp_ask",
        category: "Verify",
        title: "Trigger Hook Test",
        description: "Auto-trigger check",
        options: [{ id: "ok", label: "OK", sub: "Proceed", rec: true }],
      });
      const autoEv = await autoHookPromise;
      expect(autoEv.type).toBe("hook.executed");

      // fs.listDrives / listDir / readFile
      const drives = await client.call("fs.listDrives", {});
      expect(drives.drives.length).toBeGreaterThan(0);
      const dir = await client.call("fs.listDir", { path: repoDir });
      expect(dir.entries.some((e) => e.name === "src")).toBe(true);
      const file = await client.call("fs.readFile", { path: join(repoDir, "src", "index.ts") });
      expect(file.content).toContain("hello = 'anna'");

      // Calendar CRUD
      const calAdd = await client.call("calendar.addEvent", {
        date: "2026-12-11",
        time: "10:00",
        title: "自动化调度全功能验收",
        tag: "研发",
        botId: project.id,
      });
      expect(calAdd.event.done).toBe(false);
      const calTog = await client.call("calendar.toggleEvent", { eventId: calAdd.event.id });
      expect(calTog.event.done).toBe(true);
      const calDel = await client.call("calendar.deleteEvent", { eventId: calAdd.event.id });
      expect(calDel.deleted).toBe(true);

      // Single-active CLI account mutex
      const slot1 = await client.call("cli.account.add", {
        cli: "claude",
        label: "Slot A",
        email: "a@anna.test",
      });
      const slot2 = await client.call("cli.account.add", {
        cli: "claude",
        label: "Slot B",
        email: "b@anna.test",
      });
      // Activate slot 1 then slot 2 via atomic single-active mutex repo and verify DB single-active invariant
      daemon1.repos.cliAccounts.upsertAndActivate({
        id: slot1.account.id,
        driver: "claude",
        label: "Slot A",
        accountEmail: "a@anna.test",
      });
      daemon1.repos.cliAccounts.upsertAndActivate({
        id: slot2.account.id,
        driver: "claude",
        label: "Slot B",
        accountEmail: "b@anna.test",
      });
      const activeSlots = daemon1.repos.cliAccounts
        .listByDriver("claude")
        .filter((a) => a.isActive);
      expect(activeSlots.length).toBe(1);
      expect(activeSlots[0]?.id).toBe(slot2.account.id);

      // ANNA archive / delete hard protection
      await expect(client.call("project.archive", { projectId: "anna" })).rejects.toThrow();
      await expect(client.call("project.delete", { projectId: "anna" })).rejects.toThrow();
      await expect(client.call("bot.archive", { projectId: "anna" })).rejects.toThrow();
      await expect(client.call("bot.delete", { projectId: "anna" })).rejects.toThrow();

      await client.close();
    } finally {
      await daemon1.stop();
    }

    // Restart annad (#2) on same ANNA_HOME -> endpoint.cmd MUST update to new port & token!
    const daemon2 = new AnnaDaemon({
      annaHome,
      port: 0,
      writeDiscoveryFile: true,
      startBackgroundTimers: false,
    });
    const info2 = daemon2.start();
    try {
      expect(info2.token).not.toBe(info1.token);
      const content2 = readFileSync(join(annaHome, "endpoint.cmd"), "utf8");
      expect(content2).toContain(`set ANNA_PORT=${info2.port}`);
      expect(content2).toContain(`set ANNA_TOKEN=${info2.token}`);
      expect(content2).toContain(`set ANNA_BASE_URL=${info2.httpUrl}`);
    } finally {
      await daemon2.stop();
      for (let i = 0; i < 5; i++) {
        try {
          rmSync(tempRoot, { recursive: true, force: true });
          break;
        } catch {
          await Bun.sleep(150);
        }
      }
    }
  }, 30_000);

  test(
    "T15.3: REAL Live CLI Self-Hosting E2E — Spawn real CLI Bot in Worktree to fix intentional TS bug, verify FAIL -> PASS, 4-step merge & zero-residue cleanup",
    async () => {
      const env = await createTestDaemon({ useFixtures: false });
      try {
        // 1. Initialize a real Git repo with an intentional TypeScript bug + failing Bun unit test
        const buggyPricingTs = [
          "export interface CartItem {",
          "  name: string;",
          "  price: number;",
          "  qty: number;",
          "}",
          "",
          "/**",
          " * Applies a percentage discount (0-100) to a positive price.",
          " */",
          "export function applyDiscount(price: number, discountPct: number): number {",
          "  // BUG: adds discount instead of subtracting it!",
          "  return Number((price + (price * discountPct) / 100).toFixed(2));",
          "}",
          "",
          "/**",
          " * Calculates total cart subtotal (sum of price * qty).",
          " */",
          "export function calculateSubtotal(items: CartItem[]): number {",
          "  // BUG: ignores item.qty!",
          "  return Number(items.reduce((sum, item) => sum + item.price, 0).toFixed(2));",
          "}",
          "",
        ].join("\n");

        const pricingTestTs = [
          'import { describe, expect, test } from "bun:test";',
          'import { applyDiscount, calculateSubtotal } from "./pricing.ts";',
          "",
          'describe("pricing", () => {',
          '  test("applyDiscount subtracts percentage accurately", () => {',
          "    expect(applyDiscount(100, 20)).toBe(80);",
          "    expect(applyDiscount(49.99, 10)).toBe(44.99);",
          "  });",
          "",
          '  test("calculateSubtotal multiplies price by quantity", () => {',
          "    expect(",
          "      calculateSubtotal([",
          '        { name: "Keyboard", price: 120, qty: 2 },',
          '        { name: "Cable", price: 15.5, qty: 3 },',
          "      ]),",
          "    ).toBe(286.5);",
          "  });",
          "});",
          "",
        ].join("\n");

        const repoDir = await createTestGitRepo(env.tempRoot, "SelfHostCalcRepo", {
          "src/pricing.ts": buggyPricingTs,
          "src/pricing.test.ts": pricingTestTs,
        });

        // 2. Confirm baseline `bun test` FAILS BEFORE invoking ANNA Bot!
        const baselineVerify = await runShellVerifyCommand("bun test", repoDir, 30_000);
        expect(baselineVerify.passed).toBe(false);

        // 3. Connect via real authenticated WebSocket RPC to real `annad`
        const client = await TestWsClient.connect(env.wsUrl, env.token);
        const { project } = await client.call("project.create", {
          name: "SelfHostCalcRepo",
          rootPath: repoDir,
          botKind: "dev",
          orchestratorCli: "claude",
          verifyCmd: "bun test",
        });

        // Candidate real CLIs in priority order (primary: claude 2.1.334 bypass; fallback: codex -> opencode)
        const supply = await client.call("cli.list", { forceRefresh: true });
        const candidateClis: CliDriverId[] = (["claude", "codex", "opencode"] as CliDriverId[]).filter(
          (id) => supply.drivers.some((d) => d.id === id && d.installed),
        );
        expect(candidateClis.length).toBeGreaterThan(0);

        const fixInstruction = [
          "You are running inside an isolated Git Worktree as an ANNA Sub-Agent.",
          "There are failing unit tests in `src/pricing.test.ts` caused by bugs in `src/pricing.ts`.",
          "1. Inspect `src/pricing.ts` and `src/pricing.test.ts`.",
          "2. Fix ONLY `src/pricing.ts` so both `applyDiscount` and `calculateSubtotal` pass all tests.",
          "3. Run `bun test` in this worktree to verify all tests pass.",
          "4. Reply with a concise summary of the fix.",
        ].join("\n");

        let winningSubAgentId: string | null = null;
        let winningWorktreePath: string | null = null;
        let usedCli: CliDriverId | null = null;
        let cliDurationMs = 0;
        let cliReplyText = "";
        const attemptLogs: string[] = [];

        for (const cli of candidateClis) {
          const { subAgent } = await client.call("subagent.spawn", {
            projectId: project.id,
            taskTitle: `Live CLI Self-Host BugFix (${cli})`,
            specMd: fixInstruction,
            cliDriver: cli,
            allowedPaths: ["src/**"],
            autoStart: false,
          });

          const startTs = Date.now();
          try {
            // Wait for the real CLI worker turn to finish (status transitions out of 'running' after worker message)
            const doneEventPromise = client.waitForEvent(
              (ev) =>
                ev.type === "subagent.updated" &&
                ev.payload.subAgent.id === subAgent.id &&
                ev.payload.subAgent.status !== "running" &&
                ev.payload.subAgent.status !== "queued" &&
                ev.payload.subAgent.status !== "provisioning",
              90_000,
            );

            // Dispatch instruction over REAL authenticated WebSocket JSON-RPC `chat.send`
            await client.call("chat.send", {
              channel: "sub_agent",
              subAgentId: subAgent.id,
              text: fixInstruction,
            });

            const doneEv = await doneEventPromise;
            cliDurationMs = Date.now() - startTs;

            // Wait briefly for the final worker chat.message to flush if anna_submit_handoff transitioned status first
            await waitUntil(async () => {
              const h = await client.call("chat.history", {
                channel: "sub_agent",
                subAgentId: subAgent.id,
                limit: 20,
              });
              return h.messages.some((m) => m.senderKind === "worker");
            }, 15_000).catch(() => {});

            const hist = await client.call("chat.history", {
              channel: "sub_agent",
              subAgentId: subAgent.id,
              limit: 20,
            });
            const workerMsg = [...hist.messages]
              .reverse()
              .find((m) => m.senderKind === "worker" || m.senderKind === "system");
            const latestAgent = env.daemon.repos.subAgents.getById(subAgent.id);
            cliReplyText =
              workerMsg?.contentMd ?? latestAgent?.handoffSummaryMd ?? "(no reply text)";

            // Check if the real CLI fixed the bug and passed `bun test` inside the isolated worktree
            const wtVerify = await runShellVerifyCommand("bun test", subAgent.worktreePath, 30_000);
            const wtDiff = await client.call("worktree.diff", { subAgentId: subAgent.id });
            const doneStatus =
              doneEv.type === "subagent.updated" ? doneEv.payload.subAgent.status : "unknown";

            attemptLogs.push(
              `cli=${cli} status=${doneStatus} duration=${cliDurationMs}ms verifyPassed=${wtVerify.passed} diff=+${wtDiff.stats.add}/-${wtDiff.stats.del} reply=${cliReplyText.slice(0, 180).replace(/\s+/g, " ")}`,
            );

            if (wtVerify.passed && wtDiff.files.length > 0) {
              winningSubAgentId = subAgent.id;
              winningWorktreePath = subAgent.worktreePath;
              usedCli = cli;
              break;
            }
          } catch (err) {
            await env.daemon.commandBus.abortSubAgentTurn(subAgent.id);
            cliDurationMs = Date.now() - startTs;
            attemptLogs.push(
              `cli=${cli} error after ${cliDurationMs}ms: ${err instanceof Error ? err.message : String(err)}`,
            );
          }

          // Clean up failed/rate-limited attempt before trying fallback CLI
          await client.call("subagent.discard", {
            subAgentId: subAgent.id,
            deleteBranch: true,
            reason: `Fallback from ${cli}`,
          });
        }

        console.log("[T15.3 LIVE SELF-HOSTING ATTEMPTS]\n" + attemptLogs.join("\n"));

        expect(winningSubAgentId).not.toBeNull();
        expect(usedCli).not.toBeNull();

        // 4. Inspect real Unified Diff via WebSocket RPC
        const finalDiff = await client.call("worktree.diff", { subAgentId: winningSubAgentId! });
        expect(finalDiff.scopeViolations.length).toBe(0);
        expect(finalDiff.stats.add).toBeGreaterThan(0);
        expect(finalDiff.stats.del).toBeGreaterThan(0);
        expect(finalDiff.files.some((f) => f.filePath === "src/pricing.ts")).toBe(true);

        // 5. Execute 4-Step Controlled Merge Pipeline into main (ScopeFence -> merge --no-ff -> verify_cmd -> memory + worktree GC)
        const mergeProgressSteps: Array<{ step: number; state: string }> = [];
        const mergeRes = await client.call("worktree.merge", {
          subAgentId: winningSubAgentId!,
        });
        for (const ev of client.events) {
          if (ev.type === "worktree.mergeProgress" && ev.payload.subAgentId === winningSubAgentId) {
            mergeProgressSteps.push({ step: ev.payload.step, state: ev.payload.state });
          }
        }

        expect(mergeRes.merged).toBe(true);
        expect(mergeRes.mergedCommit).toBeTruthy();

        // Confirm all 4 merge steps reached PASS
        for (const stepNum of [1, 2, 3, 4]) {
          expect(mergeProgressSteps.some((s) => s.step === stepNum && s.state === "PASS")).toBe(true);
        }

        // 6. Confirm zero-residue Worktree cleanup & main branch now PASSES `bun test`!
        expect(existsSync(winningWorktreePath!)).toBe(false);
        const postMergeVerify = await runShellVerifyCommand("bun test", repoDir, 30_000);
        expect(postMergeVerify.passed).toBe(true);

        const fixedMainSource = readFileSync(join(repoDir, "src", "pricing.ts"), "utf8");
        console.log(
          [
            "[T15.3 LIVE SELF-HOSTING SUCCESS]",
            `CLI: ${usedCli}`,
            `Duration: ${cliDurationMs}ms`,
            `MergedCommit: ${mergeRes.mergedCommit}`,
            `Baseline bun test: FAIL (${baselineVerify.durationMs}ms)\n${baselineVerify.output}`,
            `Post-merge bun test: PASS (${postMergeVerify.durationMs}ms)\n${postMergeVerify.output}`,
            `Diff (+${finalDiff.stats.add}/-${finalDiff.stats.del}):\n${finalDiff.rawPatch}`,
            `Fixed src/pricing.ts:\n${fixedMainSource}`,
            `CLI Reply:\n${cliReplyText.slice(0, 800)}`,
          ].join("\n"),
        );

        await client.close();
      } finally {
        await env.cleanup();
      }
    },
    180_000,
  );

  test(
    "T15.4: Antigravity ACP Dynamic Catalog Discovery (SHA-256 cache + effort splitting) & Safe Official `agy /usage` + Claude Local JSONL Quota",
    async () => {
      // 1. Unit check: merged identifier splitting (`gemini-4-neon-high` / `gemini-4-neon-xhigh`)
      expect(splitMergedAcpModelId("gemini-4-neon-high", "Gemini 4 Neon (High)")).toEqual({
        baseId: "gemini-4-neon",
        thinking: "high",
        baseLabel: "Gemini 4 Neon",
      });
      expect(splitMergedAcpModelId("gemini-4-neon-xhigh", "Gemini 4 Neon (XHigh)")).toEqual({
        baseId: "gemini-4-neon",
        thinking: "extra",
        baseLabel: "Gemini 4 Neon",
      });
      expect(splitMergedAcpModelId("gemini-pro-orchestrator-neon", "Orchestrator (Neon)")).toEqual({
        baseId: "gemini-pro-orchestrator-neon",
        thinking: null,
        baseLabel: "Orchestrator (Neon)",
      });

      // 2. Unit check: ACP session/new catalog parsing aggregates effort levels per base model
      const parsedCatalog = parseAcpSessionCatalog({
        models: {
          currentModelId: "gemini-4-neon-high",
          availableModels: [
            { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
            { modelId: "gemini-4-neon-xhigh", name: "Gemini 4 Neon (XHigh)" },
            { modelId: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
            { modelId: "claude-opus-5-5-medium", name: "Claude Opus 5.5 (Medium)" },
          ],
        },
        _meta: { antigravity: { tier: { name: "Google AI Ultra" } } },
      });
      expect(parsedCatalog).not.toBeNull();
      expect(parsedCatalog!.defaultModelId).toBe("gemini-4-neon");
      expect(parsedCatalog!.tierName).toBe("Google AI Ultra");
      expect(parsedCatalog!.models[0]?.thinkingLevels).toEqual(["low", "high", "extra"]);

      // 3. Unit check: SHA-256 shared cache key determinism
      const k1 = computeAcpCatalogCacheKey("C:\\agy.exe", ["acp"], { USERPROFILE: "C:\\Users\\a" });
      const k2 = computeAcpCatalogCacheKey("C:\\agy.exe", ["acp"], { USERPROFILE: "C:\\Users\\a" });
      const k3 = computeAcpCatalogCacheKey("C:\\agy.exe", ["acp"], { USERPROFILE: "C:\\Users\\b" });
      expect(k1).toBe(k2);
      expect(k1).not.toBe(k3);
      expect(k1.length).toBe(64);

      // 4. Unit check: `agy -p /usage --output-format json` parser
      const sampleUsage = parseAgyUsageJson(
        JSON.stringify({
          status: "SUCCESS",
          command: {
            name: "usage",
            data: {
              groups: [
                {
                  name: "Gemini Models",
                  buckets: [
                    {
                      id: "gemini-5h",
                      name: "Five Hour Limit Remaining",
                      window: "5h",
                      remaining_fraction: 0.96,
                      reset_time: "2026-12-11T04:20:58Z",
                    },
                    {
                      id: "gemini-weekly",
                      name: "Weekly Limit Remaining",
                      window: "weekly",
                      remaining_fraction: 0.39,
                      reset_time: "2026-12-12T23:07:30Z",
                    },
                  ],
                },
              ],
            },
          },
        }),
      );
      expect(sampleUsage).not.toBeNull();
      expect(sampleUsage!.available).toBe(true);
      expect(sampleUsage!.fiveHourPct).toBe(4);
      expect(sampleUsage!.weeklyPct).toBe(61);
      expect(sampleUsage!.buckets.length).toBe(2);

      // 5. Live daemon RPC test: `cli.probe` (dynamic ACP catalog) + `cli.usage` (real agy /usage + fail-closed toggle + Claude local JSONL)
      const env = await createTestDaemon();
      try {
        const client = await TestWsClient.connect(env.wsUrl, env.token);

        const probed = await client.call("cli.probe", { driver: "antigravity", force: false });
        const agyDriver = probed.drivers.find((d) => d.id === "antigravity");
        expect(agyDriver).toBeDefined();
        if (agyDriver?.installed) {
          expect(agyDriver.models.length).toBeGreaterThanOrEqual(5);
          expect(agyDriver.models.some((m) => m.id === "gemini-4-neon")).toBe(true);
        }

        // Default: antigravityUsageQuotaEnabled === true -> live `agy /usage` + local Claude JSONL
        const usageRes = await client.call("cli.usage", { force: false });
        expect(usageRes.antigravityUsageQuotaEnabled).toBe(true);
        // Official `claude -p /usage` when the CLI is installed & logged in; offline JSONL scan otherwise.
        expect(["claude_cli_usage", "claude_local_jsonl"]).toContain(usageRes.usage.claude?.source ?? "");
        expect(usageRes.usage.claude?.available).toBe(true);

        if (agyDriver?.installed) {
          expect(usageRes.usage.antigravity).toBeDefined();
          console.log(
            "[T15.4 LIVE CLI.USAGE]",
            "agy:",
            JSON.stringify({
              source: usageRes.usage.antigravity?.source,
              available: usageRes.usage.antigravity?.available,
              fiveHourPct: usageRes.usage.antigravity?.fiveHourPct,
              fiveHourSummary: usageRes.usage.antigravity?.fiveHourSummary,
              weeklyPct: usageRes.usage.antigravity?.weeklyPct,
              weeklySummary: usageRes.usage.antigravity?.weeklySummary,
              buckets: usageRes.usage.antigravity?.buckets.length,
            }),
            "claude:",
            JSON.stringify({
              source: usageRes.usage.claude?.source,
              fiveHourSummary: usageRes.usage.claude?.fiveHourSummary,
              weeklySummary: usageRes.usage.claude?.weeklySummary,
            }),
          );
        }

        // Fail-closed test: disable `antigravityUsageQuotaEnabled` -> MUST immediately return source="disabled"
        await client.call("settings.update", { antigravityUsageQuotaEnabled: false });
        const disabledRes = await client.call("cli.usage", { driver: "antigravity", force: true });
        expect(disabledRes.antigravityUsageQuotaEnabled).toBe(false);
        expect(disabledRes.usage.antigravity?.source).toBe("disabled");
        expect(disabledRes.usage.antigravity?.available).toBe(false);

        await client.close();
      } finally {
        await env.cleanup();
      }
    },
    45_000,
  );
});
