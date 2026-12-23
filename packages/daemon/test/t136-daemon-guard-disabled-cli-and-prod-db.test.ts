import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isCliProviderDisabled, type CliAccountDTO, type CliDriverId, type CliSupplyItemDTO } from "@anna/shared";
import {
  isExplicitAgyLoggedOutOutput,
  parseAgyLoginStatus,
} from "../src/cli-supply/cli-account-labels.ts";
import { CliAccountService } from "../src/cli-supply/cli-account-service.ts";
import type { CliSupplyRegistry } from "../src/cli-supply/registry.ts";
import {
  isAutomatedTestRuntime,
  isSameAnnaHomePath,
  resolveAnnaPaths,
  resolveDefaultHostAnnaHome,
} from "../src/config/paths.ts";
import { AnnaDaemon, type AnnaDaemonOptions } from "../src/daemon.ts";
import { AcpStdioDriver } from "../src/harness/acp-driver.ts";
import type {
  AgentTurnDriver,
  AgentTurnEvent,
  AgentTurnRequest,
  AgentTurnResult,
} from "../src/harness/driver.interface.ts";
import { buildSubAgentSystemPrompt } from "../src/harness/prompt-builder.ts";
import { evaluateAcpReadOnlyPermission } from "../src/harness/readonly-guard.ts";
import { ProcessTreeRegistry } from "../src/harness/win32-job.ts";
import { inspectActiveForeignInstanceLock } from "../src/lifecycle/instance-lock.ts";
import { createTempDir, createTestDaemon, createTestGitRepo, TestWsClient } from "./helpers.ts";

function safeRemoveDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 60 });
  } catch {
    // Windows SQLite WAL handles may briefly linger right after daemon.stop()
  }
}

function makeRecordingDriver(id: "claude" | "antigravity" | "grok") {
  const calls: AgentTurnRequest[] = [];
  const driver: AgentTurnDriver = {
    id,
    async runTurn(req: AgentTurnRequest): Promise<AgentTurnResult> {
      calls.push(req);
      const sid = req.externalSid ?? `${id}-sid-${calls.length}`;
      req.onEvent({ type: "session_id", sessionId: sid });
      const text = `[${id}#${calls.length}] ${req.prompt}`;
      req.onEvent({ type: "delta", text });
      return {
        text,
        externalSid: sid,
        costUsd: 0.001,
        exitCode: 0,
        aborted: false,
      };
    },
  };
  return { driver, calls };
}

describe("T136 (C-296): Disabled CLI gate on ANNA switchCli/turn launch & production DB isolation guard", () => {
  test("T136.1: switchCli, cli.setDefault(anna), and settings.update reject disabled CLI (enabled===false) without mutating state or invoking driver", async () => {
    const env = await createTestDaemon();
    const agy = makeRecordingDriver("antigravity");
    const grok = makeRecordingDriver("grok");
    // Even if a fixture override (or real local binary) exists for grok, disabled status MUST win.
    env.daemon.driverFactory.setDriverOverride("antigravity", agy.driver);
    env.daemon.driverFactory.setDriverOverride("grok", grok.driver);

    const client = await TestWsClient.connect(env.wsUrl, env.token);
    await client.call("system.hello", { clientName: "test-t136", clientVersion: "1.0.0" });

    try {
      expect(isCliProviderDisabled("grok", { grok: { enabled: false } })).toBe(true);
      expect(isCliProviderDisabled("grok", { grok: { enabled: true } })).toBe(false);
      expect(isCliProviderDisabled("grok", {})).toBe(false);

      // Start ANNA on enabled Antigravity and disable Grok in providerConfigs
      await client.call("settings.update", {
        annaCliDriver: "antigravity",
        annaBotSettings: {
          cli: "antigravity",
          modelId: "gemini-4-neon",
          thinking: "high",
        },
        providerConfigs: {
          antigravity: { enabled: true },
          grok: { enabled: false },
        },
      });
      env.daemon.repos.settings.setAnnaExternalSid("agy-live-sid-1", "antigravity");

      // 1) chat.switchCli(channel="anna", cli="grok", modelId="grok-4.20") MUST be rejected
      await expect(
        client.call("chat.switchCli", {
          channel: "anna",
          cli: "grok",
          modelId: "grok-4.20",
          thinking: "high",
        }),
      ).rejects.toThrow(/已停用|disabled/i);

      // Verify ANNA state was NOT mutated at all (no switch, no sid wipe, no handoff, no driver call)
      const afterSwitchAttempt = env.daemon.repos.settings.get();
      expect(afterSwitchAttempt.annaCliDriver).toBe("antigravity");
      expect(afterSwitchAttempt.annaBotSettings.cli).toBe("antigravity");
      expect(afterSwitchAttempt.annaBotSettings.modelId).toBe("gemini-4-neon");
      expect(afterSwitchAttempt.annaExternalSid).toBe("agy-live-sid-1");
      expect(afterSwitchAttempt.annaPendingCliHandoff).toBeNull();
      expect(grok.calls.length).toBe(0);

      // 2) cli.setDefault(scope="anna", cli="grok") MUST also be rejected
      await expect(
        client.call("cli.setDefault", {
          scope: "anna",
          cli: "grok",
          modelId: "grok-4.20",
        }),
      ).rejects.toThrow(/已停用|disabled/i);
      expect(env.daemon.repos.settings.get().annaCliDriver).toBe("antigravity");

      // 3) settings.update explicitly pointing annaCliDriver / annaBotSettings.cli to disabled grok MUST be rejected
      await expect(
        client.call("settings.update", {
          annaCliDriver: "grok",
          annaBotSettings: { cli: "grok", modelId: "grok-4.20" },
        }),
      ).rejects.toThrow(/已停用|disabled/i);
      expect(env.daemon.repos.settings.get().annaCliDriver).toBe("antigravity");

      // 4) chat.switchCli(channel="sub_agent", cli="grok") MUST also be rejected
      const repoDir = await createTestGitRepo(env.tempRoot, "t136-worker-repo");
      const { project } = await client.call("project.create", {
        name: "T136Proj",
        rootPath: repoDir,
        orchestratorCli: "antigravity",
      });
      const { subAgent } = await client.call("subagent.spawn", {
        projectId: project.id,
        code: "GUARD-1",
        taskTitle: "验证停用 CLI 拦截",
        cliDriver: "antigravity",
        autoStart: false,
      });
      await expect(
        client.call("chat.switchCli", {
          channel: "sub_agent",
          subAgentId: subAgent.id,
          cli: "grok",
          modelId: "grok-4.20",
        }),
      ).rejects.toThrow(/已停用|disabled/i);
      expect(env.daemon.repos.subAgents.getById(subAgent.id)?.cliDriver).toBe("antigravity");

      // 5) Re-enabling Grok restores switch capability cleanly
      await client.call("cli.setDefault", {
        scope: "provider",
        cli: "grok",
        patch: { enabled: true },
      });
      const okSwitch = await client.call("chat.switchCli", {
        channel: "anna",
        cli: "grok",
        modelId: "grok-code-fast-1",
      });
      expect(okSwitch.cli).toBe("grok");
      expect(env.daemon.repos.settings.get().annaCliDriver).toBe("grok");
    } finally {
      client.close();
      await env.cleanup();
    }
  });

  test("T136.2: ANNA turn launch (runAnnaTurn, chat.send, driverFactory.resolveDriver) rejects disabled CLI instead of soft-falling back to Grok default", async () => {
    const env = await createTestDaemon();
    const grok = makeRecordingDriver("grok");
    env.daemon.driverFactory.setDriverOverride("grok", grok.driver);

    const client = await TestWsClient.connect(env.wsUrl, env.token);
    await client.call("system.hello", { clientName: "test-t136-turn", clientVersion: "1.0.0" });

    try {
      // Simulate pre-existing DB state where ANNA was on grok/grok-4.20 and then grok was disabled
      await client.call("settings.update", {
        annaCliDriver: "grok",
        annaBotSettings: {
          cli: "grok",
          modelId: "grok-4.20",
          thinking: "high",
        },
        providerConfigs: {
          grok: { enabled: true },
        },
      });
      // Disabling a provider in Settings is still allowed when annaCliDriver is not in the patch
      await client.call("settings.update", {
        providerConfigs: {
          grok: { enabled: false },
        },
      });

      // 1) Direct driver resolution rejects even with fixture override installed
      await expect(env.daemon.driverFactory.resolveDriver("grok")).rejects.toThrow(/已停用|disabled/i);

      // 2) Direct AnnaService.runAnnaTurn rejects BEFORE setting running status or invoking driver
      await expect(
        env.daemon.annaService.runAnnaTurn({
          prompt: "绝不允许拉起已停用的 Grok",
          turnId: "turn-t136-disabled",
        }),
      ).rejects.toThrow(/已停用|disabled/i);
      expect(grok.calls.length).toBe(0);
      expect(env.daemon.repos.settings.get().annaStatus).toBe("idle");

      // 3) chat.send on channel="anna" rejects fast without spawning or soft-falling back to Grok
      await expect(
        client.call("chat.send", {
          channel: "anna",
          text: "不应该触发已停用 Grok",
        }),
      ).rejects.toThrow(/已停用|disabled/i);
      expect(grok.calls.length).toBe(0);
      expect(env.daemon.repos.settings.get().annaStatus).toBe("idle");
    } finally {
      client.close();
      await env.cleanup();
    }
  });

  test("T136.3: AnnaDaemon & resolveAnnaPaths refuse missing/wrong annaHome, host ~/.anna, and actively locked temp ANNA_HOME (never touches ~/.anna/data/anna.sqlite)", async () => {
    expect(isAutomatedTestRuntime()).toBe(true);
    const hostDefaultHome = resolveDefaultHostAnnaHome();

    // 1) No-arg / empty / wrong-key (C-293 `{ homeDir, port: 0 }` typo) MUST throw immediately
    const prevEnvHome = process.env.ANNA_HOME;
    try {
      delete process.env.ANNA_HOME;

      expect(() => resolveAnnaPaths()).toThrow(/Refusing to fall back to host production ANNA_HOME/i);
      expect(() => resolveAnnaPaths(undefined)).toThrow(/Refusing to fall back to host production ANNA_HOME/i);
      expect(() => resolveAnnaPaths("   ")).toThrow(/Refusing to fall back to host production ANNA_HOME/i);

      expect(() => new (AnnaDaemon as unknown as new () => AnnaDaemon)()).toThrow(
        /explicit non-empty `options\.annaHome`/i,
      );

      const unusedTempDir = createTempDir("anna-t136-wrong-key-");
      try {
        // Reproduce exact C-293 mistake: `{ homeDir, port: 0 }` instead of `{ annaHome, port: 0 }`
        expect(
          () =>
            new AnnaDaemon({
              homeDir: unusedTempDir,
              port: 0,
            } as unknown as AnnaDaemonOptions),
        ).toThrow(/explicit non-empty `options\.annaHome`/i);
        // Neither the bogus dir nor host DB was opened
        expect(existsSync(join(unusedTempDir, "data", "anna.sqlite"))).toBe(false);
      } finally {
        safeRemoveDir(unusedTempDir);
      }

      expect(() => new AnnaDaemon({ annaHome: "   ", port: 0 })).toThrow(
        /explicit non-empty `options\.annaHome`/i,
      );

      // Even if process.env.ANNA_HOME is set, omitting options.annaHome STILL throws
      const envTmp = createTempDir("anna-t136-env-only-");
      try {
        process.env.ANNA_HOME = envTmp;
        expect(
          () =>
            new AnnaDaemon({
              port: 0,
            } as unknown as AnnaDaemonOptions),
        ).toThrow(/explicit non-empty `options\.annaHome`/i);
        expect(existsSync(join(envTmp, "data", "anna.sqlite"))).toBe(false);
      } finally {
        safeRemoveDir(envTmp);
      }

      // 2) Explicitly passing host default ~/.anna inside test runtime MUST throw without touching it
      expect(isSameAnnaHomePath(hostDefaultHome, join(hostDefaultHome, "."))).toBe(true);
      expect(
        () =>
          new AnnaDaemon({
            annaHome: hostDefaultHome,
            port: 0,
            writeDiscoveryFile: false,
            startBackgroundTimers: false,
          }),
      ).toThrow(/Refusing to open host production ANNA_HOME/i);
    } finally {
      if (prevEnvHome === undefined) delete process.env.ANNA_HOME;
      else process.env.ANNA_HOME = prevEnvHome;
    }

    // 3) Isolated temp ANNA_HOME holding an active foreign annad.lock MUST refuse instantiation
    //    WITHOUT creating/opening anna.sqlite (both mocked PID and real live child PID)
    const lockedDir = createTempDir("anna-t136-locked-");
    const realSleeper = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 30000)"], {
      stdout: "ignore",
      stderr: "ignore",
    });
    try {
      mkdirSync(lockedDir, { recursive: true });
      const lockPath = join(lockedDir, "annad.lock");
      const now = Date.now();

      // 3a. Real live foreign PID via defaultIsPidAlive (no mock)
      writeFileSync(
        lockPath,
        JSON.stringify({
          pid: realSleeper.pid,
          state: "running",
          acquiredAt: now,
          heartbeatAt: now,
          port: 48219,
        }),
      );
      expect(inspectActiveForeignInstanceLock({ lockPath })?.pid).toBe(realSleeper.pid);
      expect(
        () =>
          new AnnaDaemon({
            annaHome: lockedDir,
            port: 0,
            writeDiscoveryFile: false,
            startBackgroundTimers: false,
          }),
      ).toThrow(/locked ANNA_HOME/i);
      // Critical assertion: SQLite was NEVER created or opened!
      expect(existsSync(join(lockedDir, "data", "anna.sqlite"))).toBe(false);

      // 3b. Deterministic foreign PID in `starting` / `stopping` state also blocks instantiation
      const foreignPid = process.pid + 500_000;
      for (const state of ["starting", "stopping"] as const) {
        writeFileSync(
          lockPath,
          JSON.stringify({
            pid: foreignPid,
            state,
            acquiredAt: now,
            heartbeatAt: now,
          }),
        );
        expect(
          () =>
            new AnnaDaemon({
              annaHome: lockedDir,
              port: 0,
              writeDiscoveryFile: false,
              startBackgroundTimers: false,
              isLockPidAlive: (pid) => pid === foreignPid,
              lockNow: () => now + 1_000,
            }),
        ).toThrow(/locked ANNA_HOME/i);
        expect(existsSync(join(lockedDir, "data", "anna.sqlite"))).toBe(false);
      }

      // 3c. Same-process PID (production `index.ts` acquires lock before `new AnnaDaemon`) IS allowed
      writeFileSync(
        lockPath,
        JSON.stringify({
          pid: process.pid,
          state: "starting",
          acquiredAt: now,
          heartbeatAt: now,
        }),
      );
      expect(inspectActiveForeignInstanceLock({ lockPath })).toBeNull();
      const allowedDaemon = new AnnaDaemon({
        annaHome: lockedDir,
        port: 0,
        writeDiscoveryFile: false,
        startBackgroundTimers: false,
      });
      try {
        expect(existsSync(join(lockedDir, "data", "anna.sqlite"))).toBe(true);
      } finally {
        await allowedDaemon.stop();
      }

      // 3d. Stale heartbeat (> 45s) or dead foreign PID does NOT deadlock legitimate recovery
      const staleDir = createTempDir("anna-t136-stale-");
      try {
        writeFileSync(
          join(staleDir, "annad.lock"),
          JSON.stringify({
            pid: foreignPid,
            state: "running",
            acquiredAt: now - 120_000,
            heartbeatAt: now - 90_000,
          }),
        );
        const recovered = new AnnaDaemon({
          annaHome: staleDir,
          port: 0,
          writeDiscoveryFile: false,
          startBackgroundTimers: false,
          isLockPidAlive: () => true,
          lockNow: () => now,
        });
        try {
          expect(existsSync(join(staleDir, "data", "anna.sqlite"))).toBe(true);
        } finally {
          await recovered.stop();
        }
      } finally {
        safeRemoveDir(staleDir);
      }
    } finally {
      try {
        realSleeper.kill();
      } catch {
        // ignore
      }
      await realSleeper.exited.catch(() => {});
      safeRemoveDir(lockedDir);
    }
  });

  test("T136.4: Invalid modelId is rejected against known CLI catalog and runtime ACP/ANNA turns record honest effectiveModelId (never fake headers)", async () => {
    const env = await createTestDaemon();
    const grokCalls: AgentTurnRequest[] = [];
    let nextEffectiveModelId: string | null | undefined = "grok-code-fast-1";
    const grokDriver: AgentTurnDriver = {
      id: "grok",
      async runTurn(req: AgentTurnRequest): Promise<AgentTurnResult> {
        grokCalls.push(req);
        const sid = req.externalSid ?? `grok-honest-sid-${grokCalls.length}`;
        req.onEvent({ type: "session_id", sessionId: sid });
        const text = `honest-reply-${grokCalls.length}`;
        req.onEvent({ type: "delta", text });
        return {
          text,
          externalSid: sid,
          costUsd: 0.001,
          exitCode: 0,
          aborted: false,
          effectiveModelId: nextEffectiveModelId,
          effectiveThinkingLevel: null,
        };
      },
    };
    env.daemon.driverFactory.setDriverOverride("grok", grokDriver);

    const client = await TestWsClient.connect(env.wsUrl, env.token);
    await client.call("system.hello", { clientName: "test-t136-model", clientVersion: "1.0.0" });

    try {
      // Seed isolated Grok model catalog (only grok-code-fast-1 and grok-3 exist; grok-4.20 does NOT exist)
      await client.call("settings.update", {
        providerConfigs: { grok: { enabled: true } },
        modelCatalog: {
          ...env.daemon.repos.settings.getFullSettings().modelCatalog,
          grok: [
            { id: "grok-code-fast-1", label: "Grok Code Fast 1", visibleInPicker: true, favorite: false },
            { id: "grok-3", label: "Grok 3", visibleInPicker: true, favorite: false },
          ],
        },
      });

      // 1) chat.switchCli / cli.setDefault / settings.update MUST reject unknown modelId "grok-4.20"
      await expect(
        client.call("chat.switchCli", {
          channel: "anna",
          cli: "grok",
          modelId: "grok-4.20",
          thinking: "high",
        }),
      ).rejects.toThrow(/未知模型.*grok-4\.20/i);

      await expect(
        client.call("cli.setDefault", {
          scope: "anna",
          cli: "grok",
          modelId: "grok-4.20",
        }),
      ).rejects.toThrow(/未知模型.*grok-4\.20/i);

      await expect(
        client.call("settings.update", {
          annaCliDriver: "grok",
          annaBotSettings: { cli: "grok", modelId: "grok-4.20" },
        }),
      ).rejects.toThrow(/未知模型.*grok-4\.20/i);

      // 2) Valid modelId succeeds cleanly
      const okSwitch = await client.call("chat.switchCli", {
        channel: "anna",
        cli: "grok",
        modelId: "grok-code-fast-1",
      });
      expect(okSwitch.modelId).toBe("grok-code-fast-1");

      // 3) Runtime honesty: even if DB holds a stale/unoffered modelId ("grok-4.20"), ANNA stamps
      //    the driver's REAL effectiveModelId ("grok-code-fast-1") in message subtag, meta, and audit trace!
      env.daemon.repos.settings.updateFullSettings({
        annaCliDriver: "grok",
        annaBotSettings: { cli: "grok", modelId: "grok-4.20", thinking: "high" },
      });
      nextEffectiveModelId = "grok-code-fast-1";
      await env.daemon.annaService.runAnnaTurn({
        prompt: "verify honest effective model header",
        turnId: "turn-t136-honest-1",
      });
      const msgs1 = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 5 }).messages;
      const reply1 = msgs1.find((m) => m.meta?.traceTurnId === "turn-t136-honest-1");
      expect(reply1).toBeTruthy();
      expect(reply1?.subtag).toBe("grok-code-fast-1");
      expect(reply1?.subtag).not.toContain("grok-4.20");
      expect(reply1?.meta?.modelId).toBe("grok-code-fast-1");
      expect(env.daemon.repos.agentTraces.getTurn("turn-t136-honest-1")?.modelId).toBe("grok-code-fast-1");

      // 4) When driver reports effectiveModelId: null (CLI kept unknown default), header omits fake modelId!
      nextEffectiveModelId = null;
      await env.daemon.annaService.runAnnaTurn({
        prompt: "verify null effective model omits fake header",
        turnId: "turn-t136-honest-null",
      });
      const msgs2 = env.daemon.repos.messages.listHistory({ channel: "anna", limit: 5 }).messages;
      const reply2 = msgs2.find((m) => m.meta?.traceTurnId === "turn-t136-honest-null");
      expect(reply2).toBeTruthy();
      expect(reply2?.subtag).toBe("");
      expect(reply2?.meta?.modelId).toBeUndefined();
      expect(env.daemon.repos.agentTraces.getTurn("turn-t136-honest-null")?.modelId).toBeNull();

      // 5) Real AcpStdioDriver E2E: ACP agent advertises grok-code-fast-1; requesting non-existent
      //    grok-4.20 reports effectiveModelId="grok-code-fast-1" (NOT "grok-4.20")!
      const acpTmp = createTempDir("anna-t136-acp-model-");
      const fakeAgentPath = join(acpTmp, "fake-grok-acp.mjs");
      writeFileSync(
        fakeAgentPath,
        `
let buf = "";
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false, mcpCapabilities: { http: false } } } });
    } else if (msg.method === "session/new") {
      send({
        id: msg.id,
        result: {
          sessionId: "grok-acp-sid-1",
          models: {
            currentModelId: "grok-code-fast-1",
            availableModels: [{ modelId: "grok-code-fast-1", name: "Grok Code Fast 1" }],
          },
        },
      });
    } else if (msg.method === "session/prompt") {
      send({
        method: "session/update",
        params: {
          sessionId: msg.params.sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok-from-grok-default" } },
        },
      });
      send({ id: msg.id, result: { stopReason: "end_turn" } });
    } else if (msg.id !== undefined) {
      send({ id: msg.id, result: {} });
    }
  }
});
`,
        "utf8",
      );
      const procTree = new ProcessTreeRegistry();
      const acpDriver = new AcpStdioDriver({ maxReconnectAttempts: 0 });
      try {
        const events: AgentTurnEvent[] = [];
        const acpRes = await acpDriver.runAcpTurn(
          {
            cli: "grok",
            executablePath: process.execPath,
            cwd: acpTmp,
            prompt: "ping",
            modelId: "grok-4.20",
            permissionMode: "bypass",
            env: { ...process.env } as Record<string, string>,
            rawLogPath: join(acpTmp, "raw.jsonl"),
            processGuardKey: "t136-acp-model",
            paths: resolveAnnaPaths(join(acpTmp, ".anna")),
            processRegistry: procTree,
            onEvent: (ev) => events.push(ev),
          },
          [fakeAgentPath],
        );
        expect(acpRes.exitCode).toBe(0);
        expect(acpRes.effectiveModelId).toBe("grok-code-fast-1");
        expect(acpRes.effectiveModelId).not.toBe("grok-4.20");
      } finally {
        await acpDriver.shutdown();
        await procTree.killAll();
        safeRemoveDir(acpTmp);
      }
    } finally {
      client.close();
      await env.cleanup();
    }
  });

  test("T136.5: Read-only guard permits run_command while blocking file write/edit/delete tools, injects RO prompt, and auto-rollbacks + rejects dirty direct RO handoff", async () => {
    // 1) ACP readOnly permission layer: allows run_command (even bun -e / truncated titles),
    //    while hard-denying explicit file write/edit/delete tools & sensitive secret paths
    expect(
      evaluateAcpReadOnlyPermission({
        toolCall: {
          kind: "execute",
          name: "run_command",
          title: 'bun -e "console.log(123)"',
          rawInput: { CommandLine: 'bun -e "console.log(123)"' },
        },
      }).allowed,
    ).toBe(true);
    expect(
      evaluateAcpReadOnlyPermission({
        toolCall: {
          kind: "execute",
          title: 'Get-ChildItem -Path "apps/desktop" ...',
        },
      }).allowed,
    ).toBe(true);
    expect(
      evaluateAcpReadOnlyPermission({
        toolCall: {
          kind: "execute",
          name: "run_command",
          rawInput: { CommandLine: "Get-Content C:/Users/demo/.anna/daemon.json" },
        },
      }).allowed,
    ).toBe(false);
    expect(
      evaluateAcpReadOnlyPermission({
        toolCall: { kind: "edit", name: "edit_file", title: "File E:/repo/a.ts" },
      }).allowed,
    ).toBe(false);
    expect(
      evaluateAcpReadOnlyPermission({
        toolCall: { kind: "delete", name: "delete_file", title: "File E:/repo/a.ts" },
      }).allowed,
    ).toBe(false);
    expect(
      evaluateAcpReadOnlyPermission({
        toolCall: { name: "write_file", title: "File E:/repo/a.ts" },
      }).allowed,
    ).toBe(false);

    // 2) Direct read-only Worker: prompt includes read-only constraint, clean handoff succeeds,
    //    dirty workspace triggers automatic rollback + rejection!
    const env = await createTestDaemon();
    const repoDir = await createTestGitRepo(env.tempRoot, "t136-ro-direct-repo", {
      "src/app.ts": "export const version = 1;\n",
      "src/keep.ts": "export const keep = true;\n",
    });
    const client = await TestWsClient.connect(env.wsUrl, env.token);
    await client.call("system.hello", { clientName: "test-t136-ro", clientVersion: "1.0.0" });

    try {
      const { project } = await client.call("project.create", {
        name: "T136ReadOnlyProj",
        rootPath: repoDir,
        orchestratorCli: "antigravity",
      });
      const roRole = await client.call("roleProfile.create", {
        code: "T136-RO-AUDIT",
        name: "只读审计测试角色",
        isolationMode: "direct",
        toolPolicy: { allowWriteFiles: false },
        primaryModel: { cli: "antigravity", modelId: "gemini-4-neon", thinking: "high" },
      });

      const roWorker = await env.daemon.lifecycleService.spawnSubAgent({
        projectId: project.id,
        roleId: roRole.profile.id,
        code: "AUDIT-1",
        taskTitle: "只读审计验证",
        isolationMode: "direct",
        autoStart: false,
      });
      const projRec = env.daemon.repos.projects.getById(project.id)!;
      const prompt = buildSubAgentSystemPrompt({
        project: projRec,
        subAgent: roWorker,
        globalMemory: [],
        isReadOnly: true,
      });
      expect(prompt).toContain("只读角色硬约束");
      expect(prompt).toContain("自动回滚");

      // Simulate accidental mutation inside direct workspace (modify + create + delete)
      writeFileSync(join(repoDir, "src/app.ts"), "export const version = 999;\n", "utf8");
      writeFileSync(join(repoDir, "src/rogue-new.ts"), "export const rogue = true;\n", "utf8");
      rmSync(join(repoDir, "src/keep.ts"), { force: true });

      const rejected = await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: roWorker.id,
        summaryMd: "审计完成",
        changedFiles: [],
        verifyPassed: true,
      });
      expect(rejected.accepted).toBe(false);
      expect(rejected.rejected).toBe(true);
      expect(rejected.rejectionCode).toBe("readonly_workspace_dirty");
      expect(rejected.actualDiffFiles).toEqual(["src/app.ts", "src/keep.ts", "src/rogue-new.ts"]);

      // Verify automatic rollback restored modified/deleted files and removed created file!
      expect(readFileSync(join(repoDir, "src/app.ts"), "utf8")).toBe("export const version = 1;\n");
      expect(readFileSync(join(repoDir, "src/keep.ts"), "utf8")).toBe("export const keep = true;\n");
      expect(existsSync(join(repoDir, "src/rogue-new.ts"))).toBe(false);

      // Now that workspace is clean again, re-submitting handoff succeeds!
      const accepted = await env.daemon.lifecycleService.submitWorkerHandoff({
        subAgentId: roWorker.id,
        summaryMd: "只读审计完成，无文件改动",
        changedFiles: [],
        verifyPassed: true,
      });
      expect(accepted.accepted).toBe(true);
      expect(accepted.rejected).toBeUndefined();
    } finally {
      client.close();
      await env.cleanup();
    }
  });

  test("T136.6: `agy login --status` abnormal exit codes preserve active Antigravity login; only explicit signed-out clears it", async () => {
    expect(isExplicitAgyLoggedOutOutput("Not signed in. Run `agy login` to sign in.")).toBe(true);
    expect(isExplicitAgyLoggedOutOutput("Logged out.")).toBe(true);
    expect(isExplicitAgyLoggedOutOutput("")).toBe(false);
    expect(isExplicitAgyLoggedOutOutput("Error: transient daemon socket failure")).toBe(false);
    expect(parseAgyLoginStatus("Signed in as dev@example.com (Google OAuth).", 0).loggedIn).toBe(true);

    const makeSvc = (
      runner: () => { exitCode: number; stdout: string; stderr: string },
      tierName: string | null = "Google AI Ultra",
    ) => {
      const store = new Map<string, CliAccountDTO>([
        [
          "acct-agy-1",
          {
            id: "acct-agy-1",
            cliDriver: "antigravity",
            label: "Antigravity",
            accountEmail: "dev@example.com",
            planLabel: "Google AI Ultra",
            isActive: true,
            lastLoginAt: 100,
            createdAt: 100,
          },
        ],
      ]);
      const cliAccounts = {
        listByDriver: (d: CliDriverId) => [...store.values()].filter((a) => a.cliDriver === d),
        getActive: (d: CliDriverId) => [...store.values()].find((a) => a.cliDriver === d && a.isActive) ?? null,
        upsertAndActivate: (input: Partial<CliAccountDTO> & { driver: CliDriverId; label: string }) => {
          const rec: CliAccountDTO = {
            id: input.id ?? "acct-agy-1",
            cliDriver: input.driver,
            label: input.label,
            accountEmail: input.accountEmail ?? null,
            planLabel: input.planLabel ?? null,
            isActive: true,
            lastLoginAt: Date.now(),
            createdAt: 100,
          };
          store.set(rec.id, rec);
          return rec;
        },
        deactivateAll: (d: CliDriverId) => {
          for (const [k, v] of store) {
            if (v.cliDriver === d) store.set(k, { ...v, isActive: false });
          }
        },
        remove: (id: string) => store.delete(id),
      };
      const registry = {
        getDriver: async (): Promise<CliSupplyItemDTO> => ({
          id: "antigravity",
          displayName: "Antigravity",
          tier: "primary",
          installed: true,
          ready: true,
          executablePath: "agy",
          version: "1.5.0",
          preferredTransport: "acp",
          supportsAcp: true,
          supportsStreamJson: false,
          supportsNativeFork: false,
          defaultModelId: "gemini-4-neon",
          models: [{ id: "gemini-4-neon", label: "Gemini 4 Neon" }],
          installHint: "",
          officialUrl: "",
        }),
        getAntigravityTierName: () => tierName,
      } as unknown as CliSupplyRegistry;
      const svc = new CliAccountService(
        { cliAccounts } as unknown as ConstructorParameters<typeof CliAccountService>[0],
        registry,
        { runCommand: async () => runner() },
      );
      return { svc, cliAccounts };
    };

    // 1) Abnormal non-zero exit with empty output (and even no cached tier) MUST NOT wipe login
    const abnormalEmpty = makeSvc(() => ({ exitCode: 1, stdout: "", stderr: "" }), null);
    const st1 = await abnormalEmpty.svc.accountStatus("antigravity");
    expect(st1.loggedIn).toBe(true);
    expect(st1.currentEmail).toBe("dev@example.com");
    expect(abnormalEmpty.cliAccounts.getActive("antigravity")?.accountEmail).toBe("dev@example.com");

    // 2) Abnormal exit code 2 with crash stderr MUST NOT wipe login
    const abnormalCrash = makeSvc(() => ({ exitCode: 2, stdout: "", stderr: "fatal: IPC pipe busy" }), null);
    const st2 = await abnormalCrash.svc.accountStatus("antigravity");
    expect(st2.loggedIn).toBe(true);
    expect(st2.currentEmail).toBe("dev@example.com");
    expect(abnormalCrash.cliAccounts.getActive("antigravity")).not.toBeNull();

    // 3) Explicit "Not signed in." output DOES clear active login
    const explicitOut = makeSvc(() => ({ exitCode: 1, stdout: "Not signed in. Run `agy login` to sign in.", stderr: "" }));
    const st3 = await explicitOut.svc.accountStatus("antigravity");
    expect(st3.loggedIn).toBe(false);
    expect(st3.currentEmail).toBeNull();
    expect(explicitOut.cliAccounts.getActive("antigravity")).toBeNull();
  });
});
