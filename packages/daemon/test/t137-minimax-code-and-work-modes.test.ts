import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLI_DECLARED_WORK_MODES,
  CLI_DRIVER_IDS,
  CLI_OFFICIAL_URLS,
  CLI_PROVIDER_DISPLAY_NAMES,
  DEFAULT_CLI_PRICING,
  isCliDriverId,
  resolveCliWorkModes,
  resolveDefaultCliWorkMode,
  type RpcResultMap,
} from "@anna/shared";
import {
  CliSupplyRegistry,
  parseAcpSessionCatalog,
} from "../src/cli-supply/registry.ts";
import {
  resolveCliInstallPlan,
  type CliInstallEnvironment,
} from "../src/cli-supply/cli-install-service.ts";
import {
  CLI_NPM_PACKAGES,
  resolveCliUpdateCommand,
} from "../src/cli-supply/cli-update-service.ts";
import { AnnaDaemon } from "../src/daemon.ts";
import {
  applyMinimaxWorkModePrompt,
} from "../src/harness/acp-driver.ts";
import { resolveModeOption } from "../src/harness/acp-config.ts";
import { buildClaudePermissionArgs } from "../src/harness/claude-driver.ts";
import { ContractFixtureCliDriver, DriverFactory } from "../src/harness/driver-factory.ts";
import { GenericAcpCliDriver } from "../src/harness/generic-acp-driver.ts";
import { buildOpenCodeRunArgs } from "../src/harness/opencode-driver.ts";
import { ProcessTreeRegistry } from "../src/harness/win32-job.ts";
import {
  isSameAnnaHomePath,
  resolveAnnaPaths,
  resolveDefaultHostAnnaHome,
} from "../src/config/paths.ts";
import type { AgentTurnRequest } from "../src/harness/driver.interface.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeEnv(overrides: Partial<CliInstallEnvironment> = {}): CliInstallEnvironment {
  return {
    platform: "win32",
    hasBrew: false,
    hasBun: true,
    hasNpm: true,
    hasNode: true,
    hasCurl: true,
    hasPowershell: true,
    hasWinget: true,
    bunPath: "bun",
    npmPath: "npm",
    brewPath: "brew",
    powershellPath: "powershell.exe",
    wingetPath: "winget",
    ...overrides,
  };
}

/**
 * Minimal real ACP server stub simulating MiniMax Code (`mcode acp`):
 * - `initialize` returns `loadSession: true`
 * - `session/new` advertises `models.availableModels` + `modes: { currentModeId: "default", availableModes: [default, plan] }`
 * - Records `session/set_mode` & `session/prompt` calls and returns them in the assistant text so tests assert real wire protocol!
 */
function createMinimaxAcpStub(dir: string): string {
  const scriptPath = join(dir, "mcode-acp-stub.mjs");
  const script = `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let currentMode = "default";
const seenSetModes = [];
function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\\n");
}
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params?.protocolVersion ?? 1,
        agentCapabilities: { loadSession: true, mcpCapabilities: { http: false } },
      },
    });
    return;
  }
  if (method === "session/new") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        sessionId: "mcode-sid-1",
        models: {
          currentModelId: "MiniMax-M2.5",
          availableModels: [
            { modelId: "MiniMax-M2.5", name: "MiniMax M2.5" },
            { modelId: "MiniMax-M2.5-highspeed", name: "MiniMax M2.5 Highspeed" },
          ],
        },
        modes: {
          currentModeId: "default",
          availableModes: [
            { id: "default", name: "Default", description: "Standard MiniMax Code mode" },
            { id: "plan", name: "Plan", description: "Plan carefully before editing" },
          ],
        },
      },
    });
    return;
  }
  if (method === "session/set_mode") {
    currentMode = params?.modeId ?? currentMode;
    seenSetModes.push(currentMode);
    send({ jsonrpc: "2.0", id, result: { currentModeId: currentMode } });
    return;
  }
  if (method === "session/prompt") {
    const promptText = Array.isArray(params?.prompt)
      ? params.prompt.map((b) => b?.text ?? "").join("")
      : "";
    const summary = JSON.stringify({
      argv: process.argv.slice(2),
      currentMode,
      seenSetModes,
      hasWorkModeTag: promptText.includes('<work_mode name="work">'),
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: params?.sessionId ?? "mcode-sid-1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: summary },
        },
      },
    });
    send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
    return;
  }
  if (id !== undefined) {
    send({ jsonrpc: "2.0", id, result: {} });
  }
});
`;
  writeFileSync(scriptPath, script, "utf8");
  if (process.platform === "win32") {
    const cmdPath = join(dir, "mcode-stub.cmd");
    writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`, "utf8");
    return cmdPath;
  }
  const shPath = join(dir, "mcode-stub.sh");
  writeFileSync(shPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, {
    encoding: "utf8",
    mode: 0o755,
  });
  return shPath;
}

async function rpcCall<M extends keyof RpcResultMap>(
  daemon: AnnaDaemon,
  method: M,
  params?: unknown,
): Promise<RpcResultMap[M]> {
  const res = await daemon.rpcRouter.dispatchRaw(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    { clientId: "test-c293", principal: { role: "local_owner", source: "internal" } },
  );
  if ("error" in res) {
    throw new Error(`RPC ${method} failed: ${res.error.message}`);
  }
  return res.result as RpcResultMap[M];
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore Windows transient lock
    }
  }
});

describe("t137 · MiniMax Code CLI (mcode acp) & unified CLI work-mode protocol", () => {
  test("shared SSOT registers minimax as 12th CLI with official metadata, install/update plans & work modes", () => {
    expect(CLI_DRIVER_IDS.length).toBe(12);
    expect(isCliDriverId("minimax")).toBe(true);
    expect(CLI_PROVIDER_DISPLAY_NAMES.minimax).toBe("MiniMax Code");
    expect(CLI_OFFICIAL_URLS.minimax).toBe("https://www.minimax.io/code");
    expect(DEFAULT_CLI_PRICING.minimax.inputPerMillion).toBeGreaterThan(0);

    const factory = new DriverFactory(new CliSupplyRegistry());
    expect(factory.getRealDriver("minimax")).toBeInstanceOf(GenericAcpCliDriver);

    // Install plans (win32 official PS script + npm fallback, darwin/linux curl script)
    const winPlan = resolveCliInstallPlan("minimax", makeEnv({ platform: "win32" }));
    expect(winPlan.method).toBe("official_script");
    expect(winPlan.command).toBe("irm https://filecdn.minimax.chat/public/install.ps1 | iex");

    const winNpmFallback = resolveCliInstallPlan(
      "minimax",
      makeEnv({ platform: "win32", hasPowershell: false }),
    );
    expect(winNpmFallback.method).toBe("npm");
    expect(winNpmFallback.command).toContain("@minimax-ai/code");

    const unixPlan = resolveCliInstallPlan("minimax", makeEnv({ platform: "darwin" }));
    expect(unixPlan.method).toBe("official_script");
    expect(unixPlan.command).toBe("curl -fsSL https://filecdn.minimax.chat/public/install.sh | bash");

    // Update command + npm package metadata
    expect(CLI_NPM_PACKAGES.minimax).toBe("@minimax-ai/code");
    expect(resolveCliUpdateCommand("minimax", "C:\\Users\\demo\\.minimax\\bin\\mcode.exe").command).toBe(
      "mcode update",
    );
    expect(
      resolveCliUpdateCommand("minimax", "C:\\Users\\demo\\AppData\\Roaming\\npm\\mcode.cmd").command,
    ).toBe("npm install -g @minimax-ai/code@latest");
  });

  test("work-mode capability matrix matches each CLI's real capabilities (unsupported CLIs stay empty)", () => {
    // MiniMax Code exposes Coding / Work / Plan and deduplicates ACP `default` into `code`
    const mmModes = resolveCliWorkModes("minimax", [
      { id: "default", label: "Default" },
      { id: "plan", label: "Plan" },
    ]);
    expect(mmModes.map((m) => m.id)).toEqual(["code", "work", "plan"]);
    expect(resolveDefaultCliWorkMode("minimax")).toBe("code");
    expect(resolveDefaultCliWorkMode("minimax", undefined, "default")).toBe("code");
    expect(resolveDefaultCliWorkMode("minimax", undefined, "plan")).toBe("plan");

    // OpenCode: Build / Plan
    expect(resolveCliWorkModes("opencode").map((m) => m.id)).toEqual(["build", "plan"]);
    expect(resolveDefaultCliWorkMode("opencode")).toBe("build");

    // Antigravity, Devin, OMP, Claude, Gemini, Qwen
    expect(resolveCliWorkModes("antigravity").map((m) => m.id)).toEqual([
      "default",
      "accept-edits",
      "auto",
      "plan",
    ]);
    expect(resolveCliWorkModes("devin").map((m) => m.id)).toContain("plan");
    expect(resolveCliWorkModes("omp").map((m) => m.id)).toEqual(["default", "plan"]);
    expect(resolveCliWorkModes("claude").map((m) => m.id)).toEqual(["default", "plan"]);

    // Grok, Codex, Pi have NO work modes → composer hides menu cleanly
    expect(CLI_DECLARED_WORK_MODES.grok).toEqual([]);
    expect(CLI_DECLARED_WORK_MODES.codex).toEqual([]);
    expect(CLI_DECLARED_WORK_MODES.pi).toEqual([]);
    expect(resolveCliWorkModes("grok")).toEqual([]);
    expect(resolveDefaultCliWorkMode("grok")).toBeNull();
    expect(resolveDefaultCliWorkMode("codex")).toBeNull();
    expect(resolveDefaultCliWorkMode("pi")).toBeNull();

    // Dynamic ACP catalog parsing extracts both `modes.availableModes` and `configOptions[category=mode]`
    const parsed = parseAcpSessionCatalog({
      models: {
        currentModelId: "MiniMax-M2.5",
        availableModels: [{ modelId: "MiniMax-M2.5", name: "MiniMax M2.5" }],
      },
      modes: {
        currentModeId: "default",
        availableModes: [
          { id: "default", name: "Default" },
          { id: "plan", name: "Plan", description: "Plan before edits" },
        ],
      },
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.modes?.map((m) => m.id)).toEqual(["default", "plan"]);
    expect(parsed!.defaultModeId).toBe("default");
  });

  test("driver helpers translate workMode natively across ACP, MiniMax Work Mode, Claude & OpenCode", () => {
    // ACP configOptions mode resolution
    const cfgRes = resolveModeOption(
      {
        id: "mode",
        category: "mode",
        currentValue: "default",
        options: [
          { value: "default", name: "Default" },
          { value: "plan", name: "Plan" },
        ],
      },
      null,
      "plan",
      "antigravity",
    );
    expect(cfgRes).toEqual({
      transport: "config_option",
      configId: "mode",
      value: "plan",
      currentValue: "default",
    });

    // MiniMax `session/set_mode` mapping: code/work -> default, plan -> plan
    const mmPlanRes = resolveModeOption(
      null,
      { currentModeId: "default", availableModes: [{ id: "default" }, { id: "plan" }] },
      "plan",
      "minimax",
    );
    expect(mmPlanRes).toEqual({
      transport: "set_mode",
      modeId: "plan",
      currentModeId: "default",
    });

    const mmWorkRes = resolveModeOption(
      null,
      { currentModeId: "plan", availableModes: [{ id: "default" }, { id: "plan" }] },
      "work",
      "minimax",
    );
    expect(mmWorkRes).toEqual({
      transport: "set_mode",
      modeId: "default",
      currentModeId: "plan",
    });

    // MiniMax Work Mode prompt framing applies ONLY to minimax + workMode="work"
    expect(applyMinimaxWorkModePrompt("minimax", "work", "bypass", "Summarize docs")).toContain(
      '<work_mode name="work">',
    );
    expect(applyMinimaxWorkModePrompt("minimax", "code", "bypass", "Edit file")).toBe("Edit file");
    expect(applyMinimaxWorkModePrompt("antigravity", "work", "bypass", "Edit file")).toBe("Edit file");

    // Claude `--permission-mode plan`
    expect(buildClaudePermissionArgs("bypass", "plan")).toEqual([
      "--permission-mode",
      "plan",
      "--allowedTools",
      "mcp__anna",
    ]);
    expect(buildClaudePermissionArgs("bypass", "default")).toEqual(["--dangerously-skip-permissions"]);

    // OpenCode `--agent build|plan`
    expect(buildOpenCodeRunArgs({ cwd: "/tmp/proj", workMode: "plan" })).toContain("--agent");
    expect(buildOpenCodeRunArgs({ cwd: "/tmp/proj", workMode: "plan" })).toContain("plan");
    expect(buildOpenCodeRunArgs({ cwd: "/tmp/proj", workMode: "build" })).toContain("build");
  });

  test("GenericAcpCliDriver('minimax', ['acp']) runs real ACP handshake with session/set_mode('plan') and work mode", async () => {
    const dir = makeTempDir("anna-t137-mcode-");
    const stubExe = createMinimaxAcpStub(dir);
    const paths = resolveAnnaPaths(join(dir, "anna-home"));
    const processRegistry = new ProcessTreeRegistry();
    const driver = new GenericAcpCliDriver("minimax", ["acp"], {
      idleMs: 5_000,
      maxReconnectAttempts: 0,
    });

    const makeReq = (workMode: string): AgentTurnRequest => ({
      cli: "minimax",
      executablePath: stubExe,
      cwd: dir,
      prompt: `test in ${workMode}`,
      workMode,
      env: { ...process.env } as Record<string, string>,
      rawLogPath: join(dir, `${workMode}.jsonl`),
      processGuardKey: `t137-${workMode}`,
      paths,
      processRegistry,
      onEvent: () => {},
    });

    try {
      const planTurn = await driver.runTurn(makeReq("plan"));
      expect(planTurn.exitCode).toBe(0);
      const planOut = JSON.parse(planTurn.text) as {
        argv: string[];
        currentMode: string;
        seenSetModes: string[];
        hasWorkModeTag: boolean;
      };
      expect(planOut.argv).toEqual(["acp"]);
      expect(planOut.currentMode).toBe("plan");
      expect(planOut.seenSetModes).toEqual(["plan"]);
      expect(planOut.hasWorkModeTag).toBe(false);

      const workTurn = await driver.runTurn(makeReq("work"));
      expect(workTurn.exitCode).toBe(0);
      const workOut = JSON.parse(workTurn.text) as {
        argv: string[];
        currentMode: string;
        seenSetModes: string[];
        hasWorkModeTag: boolean;
      };
      expect(workOut.argv).toEqual(["acp"]);
      expect(workOut.currentMode).toBe("default");
      expect(workOut.seenSetModes).toEqual([]);
      expect(workOut.hasWorkModeTag).toBe(true);
    } finally {
      await driver.shutdown();
      await processRegistry.killAll().catch(() => {});
    }
  });

  test("chat.switchCli persists & forwards workMode on ANNA global without spurious divider, and resets on CLI switch", async () => {
    const homeDir = makeTempDir("anna-t137-daemon-");
    const daemon = new AnnaDaemon({ annaHome: homeDir, port: 0 });
    expect(isSameAnnaHomePath(daemon.paths.annaHome, homeDir)).toBe(true);
    expect(isSameAnnaHomePath(daemon.paths.annaHome, resolveDefaultHostAnnaHome())).toBe(false);
    const seenRequests: Array<{ cli: string; workMode?: string | null }> = [];
    daemon.driverFactory.setDriverOverride(
      "minimax",
      new ContractFixtureCliDriver("minimax", async (req) => {
        seenRequests.push({ cli: req.cli, workMode: req.workMode ?? null });
        return { text: `ok:${req.workMode ?? "none"}`, externalSid: "mm-sid-1", costUsd: 0, exitCode: 0, aborted: false };
      }),
    );
    daemon.driverFactory.setDriverOverride("grok", new ContractFixtureCliDriver("grok"));

    try {
      // 1. Switch ANNA to MiniMax Code → defaults workMode to "code"
      const sw1 = await rpcCall(daemon, "chat.switchCli", {
        channel: "anna",
        cli: "minimax",
        modelId: "MiniMax-M2.5",
        thinking: "high",
      });
      expect(sw1.cliChanged).toBe(true);
      expect(sw1.workMode).toBe("code");
      expect(sw1.dividerMessage).not.toBeNull();
      expect(daemon.repos.settings.get().annaBotSettings.workMode).toBe("code");

      // 2. Switch workMode only ("code" -> "plan") on same CLI → NO divider, workMode persisted
      const sw2 = await rpcCall(daemon, "chat.switchCli", {
        channel: "anna",
        cli: "minimax",
        modelId: "MiniMax-M2.5",
        thinking: "high",
        workMode: "plan",
      });
      expect(sw2.cliChanged).toBe(false);
      expect(sw2.previousWorkMode).toBe("code");
      expect(sw2.workMode).toBe("plan");
      expect(sw2.dividerMessage).toBeNull();
      expect(daemon.repos.settings.get().annaBotSettings.workMode).toBe("plan");

      // 3. Switch to Grok (no work modes) without workMode param → resets workMode to null
      const sw3 = await rpcCall(daemon, "chat.switchCli", {
        channel: "anna",
        cli: "grok",
        modelId: "grok-4.20",
      });
      expect(sw3.cliChanged).toBe(true);
      expect(sw3.workMode).toBeNull();
      expect(daemon.repos.settings.get().annaBotSettings.workMode).toBeNull();

      // 3b. [C-296] Disabled CLI gate & invalid modelId rejection also apply to minimax + workMode
      daemon.repos.settings.updateFullSettings({
        modelCatalog: {
          minimax: [
            { id: "MiniMax-M2.5", label: "MiniMax M2.5", visibleInPicker: true, favorite: false },
            { id: "MiniMax-M2.5-highspeed", label: "MiniMax M2.5 Highspeed", visibleInPicker: true, favorite: false },
          ],
        },
        providerConfigs: {
          minimax: { enabled: false },
        },
      });
      await expect(
        rpcCall(daemon, "chat.switchCli", {
          channel: "anna",
          cli: "minimax",
          modelId: "MiniMax-M2.5",
          workMode: "work",
        }),
      ).rejects.toThrow();
      expect(daemon.repos.settings.get().annaCliDriver).toBe("grok");
      expect(daemon.repos.settings.get().annaBotSettings.workMode).toBeNull();

      daemon.repos.settings.updateFullSettings({
        providerConfigs: {
          minimax: { enabled: true },
        },
      });
      await expect(
        rpcCall(daemon, "chat.switchCli", {
          channel: "anna",
          cli: "minimax",
          modelId: "non-existent-minimax-model",
          workMode: "plan",
        }),
      ).rejects.toThrow();
      expect(daemon.repos.settings.get().annaCliDriver).toBe("grok");

      // 4. Honest empty state when mcode is uninstalled (zero hardcoded preset models)
      const instant = new CliSupplyRegistry(join(homeDir, "supply-cache")).listInstant();
      const mmItem = instant.find((d) => d.id === "minimax");
      expect(mmItem).toBeDefined();
      expect(mmItem!.displayName).toBe("MiniMax Code");
      expect(mmItem!.modes?.map((m) => m.id)).toEqual(["code", "work", "plan"]);
      if (!mmItem!.installed) {
        expect(mmItem!.models).toEqual([]);
        expect(mmItem!.defaultModelId).toBeNull();
      }
      expect(seenRequests.length).toBe(0);
    } finally {
      await daemon.stop();
    }
  });
});
