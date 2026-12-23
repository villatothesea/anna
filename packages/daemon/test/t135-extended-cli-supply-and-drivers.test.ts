import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CLI_DRIVER_IDS,
  CLI_OFFICIAL_URLS,
  CLI_PROVIDER_DISPLAY_NAMES,
  CliDriverIdSchema,
  DEFAULT_CLI_PRICING,
  isCliDriverId,
  type CliDriverId,
} from "@anna/shared";
import { resolveAnnaPaths } from "../src/config/paths.ts";
import {
  parseDevinAuthStatus,
  parseGrokLoginStatus,
} from "../src/cli-supply/cli-account-labels.ts";
import {
  resolveCliInstallPlan,
  type CliInstallEnvironment,
} from "../src/cli-supply/cli-install-service.ts";
import {
  ALL_CLI_DRIVERS,
  CLI_NPM_PACKAGES,
  resolveCliUpdateCommand,
} from "../src/cli-supply/cli-update-service.ts";
import {
  CliSupplyRegistry,
  parseAcpSessionCatalog,
  parseGeminiListModelsOutput,
  parsePiListModelsOutput,
} from "../src/cli-supply/registry.ts";
import { migrateWidenedCliDriverChecks, runMigrationsAndSeed } from "../src/db/schema.ts";
import { DriverFactory } from "../src/harness/driver-factory.ts";
import type { AgentTurnEvent, AgentTurnRequest } from "../src/harness/driver.interface.ts";
import { GenericAcpCliDriver } from "../src/harness/generic-acp-driver.ts";
import {
  PiCliDriver,
  mapThinkingToPi,
  parsePiJsonLine,
  prepareIsolatedPiAgentDir,
} from "../src/harness/pi-driver.ts";
import { ProcessTreeRegistry } from "../src/harness/win32-job.ts";
import { createTempDir } from "./helpers.ts";

const NEW_CLI_IDS: readonly CliDriverId[] = [
  "devin",
  "gemini",
  "grok",
  "kimi",
  "omp",
  "pi",
  "qwen",
];

const FAKE_GENERIC_ACP_SCRIPT = `
let buf = "";
let sidSeq = 0;
let turnCount = 0;
let lastSetModel = null;
let lastMode = null;
const argv = process.argv.slice(2);
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");

function handle(msg) {
  if (!msg.method || msg.id === undefined) return;
  switch (msg.method) {
    case "initialize":
      return send({
        id: msg.id,
        result: { protocolVersion: 1, agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } } },
      });
    case "session/new":
      return send({
        id: msg.id,
        result: {
          sessionId: "generic-acp-sid-" + (++sidSeq),
          models: {
            currentModelId: "grok-4.20",
            availableModels: [
              { modelId: "grok-4.20", name: "Grok 4.20" },
              { modelId: "grok-code-fast-1", name: "Grok Code Fast 1" },
            ],
          },
          configOptions: [
            {
              id: "mode",
              name: "Mode",
              category: "mode",
              type: "select",
              currentValue: "agent",
              options: [
                { value: "agent", name: "Agent" },
                { value: "plan", name: "Plan" },
              ],
            },
          ],
        },
      });
    case "session/set_config_option":
      if (msg.params?.configId === "mode") lastMode = msg.params.value;
      return send({ id: msg.id, result: { configOptions: [] } });
    case "session/set_model":
      lastSetModel = msg.params?.modelId || null;
      return send({ id: msg.id, result: {} });
    case "session/prompt": {
      const sid = msg.params.sessionId;
      turnCount += 1;
      send({
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: {
              type: "text",
              text: JSON.stringify({ argv, sid, turnCount, lastSetModel, lastMode }),
            },
          },
        },
      });
      return send({ id: msg.id, result: { stopReason: "end_turn" } });
    }
    default:
      return send({ id: msg.id, result: {} });
  }
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (line) {
      try { handle(JSON.parse(line)); } catch {}
    }
  }
});
`;

const FAKE_PI_SCRIPT = `
const argv = process.argv.slice(2);
let stdinData = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { stdinData += c; });
process.stdin.on("end", () => {
  const emit = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
  const isErr = stdinData.includes("[simulate-error]");
  emit({ type: "session", version: 3, id: "pi-sid-001", cwd: process.cwd() });
  emit({ type: "agent_start" });
  emit({
    type: "tool_execution_start",
    toolCallId: "tc-1",
    toolName: "read",
    args: { path: "README.md" },
  });
  emit({
    type: "tool_execution_end",
    toolCallId: "tc-1",
    toolName: "read",
    result: { ok: true },
    isError: false,
  });
  if (isErr) {
    emit({
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "error",
        errorMessage: "401 Unauthorized: missing API key",
        content: [],
      },
    });
    emit({ type: "agent_end", messages: [] });
    // Per Pi docs/cli-integration.md, --mode json can still exit 0 on assistant stopReason="error"
    process.exit(0);
  }
  const payload = JSON.stringify({ argv, promptLen: stdinData.length });
  emit({
    type: "message_update",
    assistantMessageEvent: { type: "thinking_delta", delta: "Checking files" },
  });
  emit({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", delta: payload },
  });
  emit({
    type: "message_end",
    message: {
      role: "assistant",
      stopReason: "stop",
      content: [{ type: "text", text: payload }],
      usage: { input: 120, output: 45, cacheRead: 30, cacheWrite: 10, cost: { total: 0.0021 } },
    },
  });
  emit({ type: "agent_end", messages: [] });
});
`;

function makeBatchLauncher(dir: string, name: string, scriptPath: string): string {
  if (process.platform === "win32") {
    const cmdPath = join(dir, `${name}.cmd`);
    writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`, "utf8");
    return cmdPath;
  }
  const shPath = join(dir, `${name}.sh`);
  writeFileSync(shPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, {
    encoding: "utf8",
    mode: 0o755,
  });
  return shPath;
}

describe("t135 · Extended Coding CLI supply (12 CLIs), ACP/Pi drivers & SQLite migration", () => {
  test("shared SSOT, driver factory & zero hardcoded preset models", () => {
    expect(CLI_DRIVER_IDS).toEqual([
      "antigravity",
      "claude",
      "codex",
      "devin",
      "gemini",
      "grok",
      "kimi",
      "minimax",
      "omp",
      "opencode",
      "pi",
      "qwen",
    ]);
    expect(ALL_CLI_DRIVERS).toEqual(CLI_DRIVER_IDS);

    for (const id of CLI_DRIVER_IDS) {
      expect(isCliDriverId(id)).toBe(true);
      expect(CliDriverIdSchema.parse(id)).toBe(id);
      expect(CLI_OFFICIAL_URLS[id]).toMatch(/^https:\/\//);
      expect(CLI_PROVIDER_DISPLAY_NAMES[id].length).toBeGreaterThan(0);
      expect(DEFAULT_CLI_PRICING[id].inputPerMillion).toBeGreaterThan(0);
      expect(DEFAULT_CLI_PRICING[id].outputPerMillion).toBeGreaterThan(0);
    }
    expect(isCliDriverId("unknown-cli")).toBe(false);

    const factory = new DriverFactory(new CliSupplyRegistry());
    for (const id of ["devin", "gemini", "grok", "kimi", "minimax", "omp", "qwen"] as const) {
      expect(factory.getRealDriver(id)).toBeInstanceOf(GenericAcpCliDriver);
    }
    expect(factory.getRealDriver("pi")).toBeInstanceOf(PiCliDriver);
  });

  test("parseAcpSessionCatalog handles Grok, Devin, OMP (100+ models + thought_level) and Antigravity backward-compat", () => {
    // 1. Grok Build: availableModels + _meta.contextWindows/_meta.reasoningEfforts + configOptions
    const grokCatalog = parseAcpSessionCatalog({
      models: {
        currentModelId: "grok-4.20",
        availableModels: [
          {
            modelId: "grok-4.20",
            name: "Grok 4.20",
            _meta: {
              contextWindows: [2_000_000],
              reasoningEfforts: ["low", "medium", "high"],
            },
          },
          {
            modelId: "grok-code-fast-1",
            name: "Grok Code Fast 1",
            _meta: { totalContextTokens: 256_000 },
          },
        ],
      },
      configOptions: [
        {
          id: "model",
          category: "model",
          currentValue: "grok-4.20",
          options: [
            { value: "grok-4.20", name: "Grok 4.20" },
            { value: "grok-code-fast-1", name: "Grok Code Fast 1" },
          ],
        },
        {
          id: "reasoning_effort",
          category: "thought_level",
          currentValue: "high",
          options: [
            { value: "low", name: "Low" },
            { value: "medium", name: "Medium" },
            { value: "high", name: "High" },
          ],
        },
      ],
    });
    expect(grokCatalog).not.toBeNull();
    expect(grokCatalog!.defaultModelId).toBe("grok-4.20");
    expect(grokCatalog!.models.map((m) => m.id)).toEqual(["grok-4.20", "grok-code-fast-1"]);
    expect(grokCatalog!.models[0]?.contextWindowTokens).toBe(2_000_000);
    expect(grokCatalog!.models[0]?.supports1M).toBe(true);
    expect(grokCatalog!.models[0]?.thinkingLevels).toEqual(["low", "medium", "high"]);

    // 2. Devin CLI: configOptions only
    const devinCatalog = parseAcpSessionCatalog({
      configOptions: [
        {
          id: "model",
          category: "model",
          currentValue: "swe-1.5",
          options: [
            { value: "swe-1.5", name: "SWE-1.5" },
            { value: "claude-opus-4-6", name: "Claude Opus 4.6" },
          ],
        },
      ],
    });
    expect(devinCatalog).not.toBeNull();
    expect(devinCatalog!.defaultModelId).toBe("swe-1.5");
    expect(devinCatalog!.models.map((m) => m.id)).toEqual(["swe-1.5", "claude-opus-4-6"]);

    // 3. Oh My Pi: 30+ provider/model entries + session thought_level -> active default surfaced first
    const ompOptions = Array.from({ length: 30 }, (_, i) => ({
      value: `provider-${i}/model-${i}`,
      name: `Model ${i}`,
    }));
    ompOptions.push({
      value: "zhipu-coding-plan/glm-5.3-flash",
      name: "GLM 5.3 Flash",
    });
    const ompCatalog = parseAcpSessionCatalog({
      configOptions: [
        {
          id: "model",
          category: "model",
          currentValue: "zhipu-coding-plan/glm-5.3-flash",
          options: ompOptions,
        },
        {
          id: "thinking",
          category: "thought_level",
          currentValue: "high",
          options: [
            { value: "off", name: "Off" },
            { value: "minimal", name: "Minimal" },
            { value: "medium", name: "Medium" },
            { value: "high", name: "High" },
            { value: "xhigh", name: "XHigh" },
          ],
        },
      ],
    });
    expect(ompCatalog).not.toBeNull();
    expect(ompCatalog!.defaultModelId).toBe("zhipu-coding-plan/glm-5.3-flash");
    expect(ompCatalog!.models[0]?.id).toBe("zhipu-coding-plan/glm-5.3-flash");
    expect(ompCatalog!.models[0]?.thinkingLevels).toEqual(["off", "low", "medium", "high", "extra"]);

    // 4. Antigravity backward-compat: merged `model-tier` IDs collapse into base model + thinkingLevels
    const agyCatalog = parseAcpSessionCatalog({
      models: {
        currentModelId: "gemini-4-neon-high",
        availableModels: [
          { modelId: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
          { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
          { modelId: "gemini-4-neon-xhigh", name: "Gemini 4 Neon (XHigh)" },
        ],
      },
      _meta: { antigravity: { tier: { name: "Google AI Ultra" } } },
    });
    expect(agyCatalog).not.toBeNull();
    expect(agyCatalog!.defaultModelId).toBe("gemini-4-neon");
    expect(agyCatalog!.tierName).toBe("Google AI Ultra");
    expect(agyCatalog!.models).toHaveLength(1);
    expect(agyCatalog!.models[0]?.thinkingLevels).toEqual(["low", "high", "extra"]);
  });

  test("parsePiListModelsOutput, parseGeminiListModelsOutput, parseGrokLoginStatus & parseDevinAuthStatus", () => {
    const piOut = [
      "provider           model            context  max-out  thinking  images",
      "anthropic          claude-sonnet-4  200K     64K      yes       yes",
      "zhipu-coding-plan  glm-5.3-flash    1M       32K      yes       no",
      "openai             gpt-4.1-mini     128K     16K      no        yes",
    ].join("\n");
    const piParsed = parsePiListModelsOutput(piOut, {
      provider: "zhipu-coding-plan",
      model: "glm-5.3-flash",
    });
    expect(piParsed.defaultModelId).toBe("zhipu-coding-plan/glm-5.3-flash");
    expect(piParsed.models[0]?.id).toBe("zhipu-coding-plan/glm-5.3-flash");
    expect(piParsed.models[0]?.supports1M).toBe(true);
    expect(piParsed.models[0]?.thinkingLevels).toEqual(["off", "low", "medium", "high", "extra"]);
    expect(piParsed.models[2]?.thinkingLevels).toBeUndefined();
    expect(parsePiListModelsOutput("")).toEqual({ defaultModelId: null, models: [] });

    const geminiOut = [
      "Available models:",
      "auto (Auto)",
      "  Context limit: 1,048,576 input tokens",
      "gemini-2.5-pro (gemini-2.5-pro)",
      "  Context limit: 1,048,576 input tokens",
      "gemini-2.5-flash (gemini-2.5-flash)",
      "  Context limit: 1,000,000 input tokens",
    ].join("\n");
    const geminiParsed = parseGeminiListModelsOutput(geminiOut);
    expect(geminiParsed.defaultModelId).toBe("auto");
    expect(geminiParsed.models.map((m) => m.id)).toEqual([
      "auto",
      "gemini-2.5-pro",
      "gemini-2.5-flash",
    ]);
    expect(geminiParsed.models[1]?.contextWindowTokens).toBe(1_048_576);
    expect(geminiParsed.models[1]?.supports1M).toBe(true);
    expect(parseGeminiListModelsOutput("No models available")).toEqual({
      defaultModelId: null,
      models: [],
    });

    expect(parseGrokLoginStatus("You are logged in with grok.com.\n", 0)).toEqual({
      loggedIn: true,
      authMethod: "grok.com",
    });
    expect(parseGrokLoginStatus("You are not authenticated.\n", 0)).toEqual({
      loggedIn: false,
      authMethod: null,
    });

    expect(
      parseDevinAuthStatus(
        "Logged in (via Devin).\nEmail: villa@example.com\nTier:  Devin Free\n",
        0,
      ),
    ).toEqual({
      loggedIn: true,
      email: "villa@example.com",
      plan: "Devin Free",
    });
    expect(parseDevinAuthStatus("Not logged in.\n", 0)).toEqual({
      loggedIn: false,
      email: null,
      plan: null,
    });
  });

  test("resolveCliInstallPlan & resolveCliUpdateCommand cover all 7 new CLIs across win32/darwin/linux", () => {
    const envs: Record<"win32" | "darwin" | "linux", CliInstallEnvironment> = {
      win32: {
        platform: "win32",
        hasNode: true,
        hasNpm: true,
        hasBun: true,
        hasBrew: false,
        hasCurl: true,
        hasPowershell: true,
        hasWinget: true,
        npmPath: "npm.cmd",
        bunPath: "bun.exe",
        brewPath: null,
        powershellPath: "powershell.exe",
        wingetPath: "winget.exe",
      },
      darwin: {
        platform: "darwin",
        hasNode: true,
        hasNpm: true,
        hasBun: true,
        hasBrew: true,
        hasCurl: true,
        hasPowershell: false,
        hasWinget: false,
        npmPath: "/usr/local/bin/npm",
        bunPath: "/usr/local/bin/bun",
        brewPath: "/opt/homebrew/bin/brew",
        powershellPath: null,
        wingetPath: null,
      },
      linux: {
        platform: "linux",
        hasNode: true,
        hasNpm: true,
        hasBun: true,
        hasBrew: false,
        hasCurl: true,
        hasPowershell: false,
        hasWinget: false,
        npmPath: "/usr/bin/npm",
        bunPath: "/usr/local/bin/bun",
        brewPath: null,
        powershellPath: null,
        wingetPath: null,
      },
    };

    for (const cli of NEW_CLI_IDS) {
      for (const plat of ["win32", "darwin", "linux"] as const) {
        const plan = resolveCliInstallPlan(cli, envs[plat]);
        expect(plan.cli).toBe(cli);
        expect(plan.officialUrl).toBe(CLI_OFFICIAL_URLS[cli]);
        expect(plan.command?.length ?? 0).toBeGreaterThan(0);
        expect(plan.argv.length).toBeGreaterThan(0);
      }
    }

    expect(CLI_NPM_PACKAGES.gemini).toBe("@google/gemini-cli");
    expect(CLI_NPM_PACKAGES.qwen).toBe("@qwen-code/qwen-code");
    expect(CLI_NPM_PACKAGES.kimi).toBe("@moonshot-ai/kimi-code");
    expect(CLI_NPM_PACKAGES.omp).toBe("@oh-my-pi/pi-coding-agent");
    expect(CLI_NPM_PACKAGES.pi).toBe("@earendil-works/pi-coding-agent");

    expect(resolveCliUpdateCommand("grok", "/usr/bin/grok").command).toContain("grok update");
    expect(resolveCliUpdateCommand("devin", "/usr/bin/devin").command).toContain("devin update");
    expect(resolveCliUpdateCommand("pi", "/usr/bin/pi").command).toContain("pi update self");
    expect(resolveCliUpdateCommand("gemini", "/usr/bin/gemini").command).toContain("@google/gemini-cli");
    expect(resolveCliUpdateCommand("qwen", "/usr/bin/qwen").command).toContain("@qwen-code/qwen-code");
    expect(resolveCliUpdateCommand("kimi", "/usr/bin/kimi").command).toContain("@moonshot-ai/kimi-code");
  });

  test("GenericAcpCliDriver reuses warm ACP session, applies session/set_model fallback & readOnly plan mode", async () => {
    const dir = createTempDir("anna-t135-acp-");
    const procTree = new ProcessTreeRegistry();
    const driver = new GenericAcpCliDriver("grok", ["agent", "stdio"]);
    try {
      const scriptPath = join(dir, "fake-acp.js");
      writeFileSync(scriptPath, FAKE_GENERIC_ACP_SCRIPT, "utf8");
      const exePath = makeBatchLauncher(dir, "fake-grok", scriptPath);
      const paths = resolveAnnaPaths(join(dir, ".anna"));

      const runOne = async (
        permissionMode: "bypass" | "readOnly",
        modelId: string,
        externalSid?: string | null,
      ) => {
        const events: AgentTurnEvent[] = [];
        const req: AgentTurnRequest = {
          cli: "grok",
          executablePath: exePath,
          sessionScopeKey: "subagent:t135-grok-1",
          cwd: dir,
          paths,
          env: { ...process.env } as Record<string, string>,
          rawLogPath: join(dir, "grok-raw.jsonl"),
          processGuardKey: "t135-grok-1",
          prompt: "hello",
          modelId,
          externalSid: externalSid ?? null,
          permissionMode,
          processRegistry: procTree,
          onEvent: (ev) => events.push(ev),
        };
        return await driver.runTurn(req);
      };

      const r1 = await runOne("readOnly", "grok-code-fast-1");
      expect(r1.exitCode).toBe(0);
      const p1 = JSON.parse(r1.text) as {
        argv: string[];
        sid: string;
        turnCount: number;
        lastSetModel: string | null;
        lastMode: string | null;
      };
      expect(p1.argv).toEqual(["agent", "stdio"]);
      expect(p1.sid).toBe("generic-acp-sid-1");
      expect(p1.turnCount).toBe(1);
      expect(p1.lastSetModel).toBe("grok-code-fast-1");
      expect(p1.lastMode).toBe("plan");
      expect(driver.countHealthyWarmSessions()).toBe(1);

      // Second turn with same scope/permissionMode/modelId + externalSid reuses the exact warm ACP process (turnCount=2)
      const r2 = await runOne("readOnly", "grok-code-fast-1", r1.externalSid);
      expect(r2.exitCode).toBe(0);
      const p2 = JSON.parse(r2.text) as {
        sid: string;
        turnCount: number;
        lastSetModel: string | null;
      };
      expect(p2.sid).toBe("generic-acp-sid-1");
      expect(p2.turnCount).toBe(2);
      expect(p2.lastSetModel).toBe("grok-code-fast-1");
    } finally {
      await driver.shutdown();
      procTree.killAll();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("PiCliDriver parses JSON events, isolates MCP config (dropping SSE), runs turns & surfaces stopReason=error", async () => {
    expect(mapThinkingToPi("off")).toBe("off");
    expect(mapThinkingToPi("low")).toBe("low");
    expect(mapThinkingToPi("medium")).toBe("medium");
    expect(mapThinkingToPi("high")).toBe("high");
    expect(mapThinkingToPi("extra")).toBe("xhigh");
    expect(mapThinkingToPi(null)).toBeNull();

    expect(parsePiJsonLine('{"type":"session","id":"s1"}')?.sessionId).toBe("s1");
    expect(
      parsePiJsonLine('{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"hi"}}')
        ?.textDelta,
    ).toBe("hi");
    expect(parsePiJsonLine("not-json")).toBeNull();

    const dir = createTempDir("anna-t135-pi-");
    const procTree = new ProcessTreeRegistry();
    try {
      // Test isolated agent-dir preparation without polluting real user ~/.pi/agent
      const fakeUserAgentDir = join(dir, "user-pi-agent");
      mkdirSync(fakeUserAgentDir, { recursive: true });
      writeFileSync(join(fakeUserAgentDir, "auth.json"), '{"provider":"ok"}', "utf8");
      writeFileSync(
        join(fakeUserAgentDir, "mcp.json"),
        JSON.stringify({
          mcpServers: {
            user_tool: { type: "stdio", command: "echo", args: ["hi"] },
            anna: { type: "http", url: "http://stale.local/mcp" },
          },
        }),
        "utf8",
      );
      const originalUserMcp = readFileSync(join(fakeUserAgentDir, "mcp.json"), "utf8");

      const prepared = prepareIsolatedPiAgentDir({
        mcpUrl: "http://127.0.0.1:48219/mcp?st=secret",
        sessionToken: "tok_test_1234567890",
        mcpConfigsDir: join(dir, "mcp-configs"),
        env: { PI_CODING_AGENT_DIR: fakeUserAgentDir },
        extraMcpServers: [
          { name: "ext_http", transport: "http", url: "http://127.0.0.1:9999/mcp" },
          { name: "legacy_sse", transport: "sse", url: "http://127.0.0.1:9999/sse" },
          { name: "ext_stdio", transport: "stdio", command: "bun", args: ["run", "tool.ts"] },
        ],
      });
      expect(existsSync(join(prepared.agentDir, "auth.json"))).toBe(true);
      const writtenMcp = JSON.parse(readFileSync(join(prepared.agentDir, "mcp.json"), "utf8")) as {
        mcpServers: Record<string, Record<string, unknown>>;
      };
      expect(writtenMcp.mcpServers.anna?.type).toBe("http");
      expect(writtenMcp.mcpServers.anna?.url).toBe("http://127.0.0.1:48219/mcp");
      expect(writtenMcp.mcpServers.user_tool).toBeDefined();
      expect(writtenMcp.mcpServers.ext_http?.type).toBe("http");
      expect(writtenMcp.mcpServers.ext_stdio?.type).toBe("stdio");
      expect(writtenMcp.mcpServers.legacy_sse).toBeUndefined();
      // User's original mcp.json is completely untouched
      expect(readFileSync(join(fakeUserAgentDir, "mcp.json"), "utf8")).toBe(originalUserMcp);
      prepared.cleanup();
      expect(existsSync(prepared.agentDir)).toBe(false);

      // End-to-end PiCliDriver turn test
      const scriptPath = join(dir, "fake-pi.js");
      writeFileSync(scriptPath, FAKE_PI_SCRIPT, "utf8");
      const exePath = makeBatchLauncher(dir, "fake-pi", scriptPath);
      const paths = resolveAnnaPaths(join(dir, ".anna"));
      const piDriver = new PiCliDriver();

      const events: AgentTurnEvent[] = [];
      const okRes = await piDriver.runTurn({
        cli: "pi",
        executablePath: exePath,
        sessionScopeKey: "subagent:t135-pi-1",
        cwd: dir,
        paths,
        rawLogPath: join(dir, "pi-raw-ok.jsonl"),
        processGuardKey: "t135-pi-1",
        prompt: "inspect README",
        modelId: "zhipu-coding-plan/glm-5.3-flash",
        thinkingLevel: "extra",
        forkFromSid: "prev-sid-0",
        permissionMode: "readOnly",
        mcpUrl: "http://127.0.0.1:48219/mcp",
        mcpSessionToken: "tok_pi_123456",
        env: { ...(process.env as Record<string, string>), PI_CODING_AGENT_DIR: fakeUserAgentDir },
        processRegistry: procTree,
        onEvent: (ev) => events.push(ev),
      });
      expect(okRes.exitCode).toBe(0);
      expect(okRes.externalSid).toBe("pi-sid-001");
      expect(okRes.usage?.inputTokens).toBe(120);
      expect(okRes.usage?.outputTokens).toBe(45);
      expect(okRes.usage?.cacheReadTokens).toBe(30);
      expect(events.some((e) => e.type === "trace" && e.item.kind === "tool")).toBe(true);
      expect(events.some((e) => e.type === "activity" && e.source === "thought")).toBe(true);
      const parsedOut = JSON.parse(okRes.text) as { argv: string[] };
      expect(parsedOut.argv).toContain("--mode");
      expect(parsedOut.argv).toContain("json");
      expect(parsedOut.argv).toContain("--model");
      expect(parsedOut.argv).toContain("zhipu-coding-plan/glm-5.3-flash");
      expect(parsedOut.argv).toContain("--thinking");
      expect(parsedOut.argv).toContain("xhigh");
      expect(parsedOut.argv).toContain("--fork");
      expect(parsedOut.argv).toContain("prev-sid-0");
      expect(parsedOut.argv).toContain("--tools");
      expect(parsedOut.argv).toContain("read,grep,find,ls");

      // Assistant stopReason="error" must fail the turn even when process exits 0
      const errRes = await piDriver.runTurn({
        cli: "pi",
        executablePath: exePath,
        sessionScopeKey: "subagent:t135-pi-err",
        cwd: dir,
        paths,
        rawLogPath: join(dir, "pi-raw-err.jsonl"),
        processGuardKey: "t135-pi-err",
        env: { ...(process.env as Record<string, string>) },
        prompt: "[simulate-error]",
        permissionMode: "bypass",
        processRegistry: procTree,
        onEvent: () => {},
      });
      expect(errRes.exitCode).toBe(1);
      expect(errRes.streamError).toContain("401 Unauthorized");
    } finally {
      procTree.killAll();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("SQLite migrateWidenedCliDriverChecks preserves existing rows, additive columns & indexes while allowing all 11 CLIs", () => {
    const db = new Database(":memory:");
    try {
      // Seed legacy schema with narrow 4-CLI CHECK constraints + an extra additive column + index
      db.exec(`
        CREATE TABLE projects (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          slug TEXT NOT NULL UNIQUE,
          root_path TEXT NOT NULL,
          orchestrator_cli TEXT NOT NULL CHECK (orchestrator_cli IN ('claude','antigravity','codex','opencode')),
          custom_extra_col TEXT DEFAULT 'keep-me'
        );
        CREATE INDEX idx_projects_custom ON projects(slug);
        CREATE TABLE sub_agents (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          code TEXT NOT NULL,
          cli_driver TEXT NOT NULL CHECK (cli_driver IN ('claude','antigravity','codex','opencode'))
        );
        CREATE INDEX idx_sub_agents_proj ON sub_agents(project_id);
        CREATE TABLE cli_accounts (
          id TEXT PRIMARY KEY,
          cli_driver TEXT NOT NULL CHECK (cli_driver IN ('claude','antigravity','codex','opencode')),
          email TEXT NOT NULL
        );
      `);
      db.prepare(
        `INSERT INTO projects (id, name, slug, root_path, orchestrator_cli, custom_extra_col)
         VALUES ('p1', 'Legacy', 'legacy', '/tmp/legacy', 'claude', 'preserved-val')`,
      ).run();
      db.prepare(
        `INSERT INTO sub_agents (id, project_id, code, cli_driver) VALUES ('sa1', 'p1', 'WORKER-1', 'antigravity')`,
      ).run();
      db.prepare(
        `INSERT INTO cli_accounts (id, cli_driver, email) VALUES ('acc1', 'codex', 'user@example.com')`,
      ).run();

      // Run twice to prove strict idempotency
      migrateWidenedCliDriverChecks(db);
      migrateWidenedCliDriverChecks(db);

      const legacyProj = db
        .prepare("SELECT id, custom_extra_col FROM projects WHERE id = 'p1'")
        .get() as { id: string; custom_extra_col: string } | null;
      expect(legacyProj).toEqual({ id: "p1", custom_extra_col: "preserved-val" });

      const idxList = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('projects', 'sub_agents')")
        .all() as Array<{ name: string }>;
      expect(idxList.map((r) => r.name)).toContain("idx_projects_custom");
      expect(idxList.map((r) => r.name)).toContain("idx_sub_agents_proj");

      // All 7 new CLIs insert cleanly into all 3 tables
      for (const cli of NEW_CLI_IDS) {
        db.prepare(
          `INSERT INTO projects (id, name, slug, root_path, orchestrator_cli)
           VALUES (?, ?, ?, ?, ?)`,
        ).run(`p-${cli}`, cli, `slug-${cli}`, `/tmp/${cli}`, cli);
        db.prepare(
          `INSERT INTO sub_agents (id, project_id, code, cli_driver) VALUES (?, ?, ?, ?)`,
        ).run(`sa-${cli}`, `p-${cli}`, `W-${cli}`, cli);
        db.prepare(
          `INSERT INTO cli_accounts (id, cli_driver, email) VALUES (?, ?, ?)`,
        ).run(`acc-${cli}`, cli, `${cli}@example.com`);
      }

      // Empty/whitespace driver still rejected by length(trim(...)) > 0
      expect(() =>
        db
          .prepare(
            `INSERT INTO projects (id, name, slug, root_path, orchestrator_cli)
             VALUES ('p-bad', 'Bad', 'bad', '/tmp/bad', '   ')`,
          )
          .run(),
      ).toThrow();
    } finally {
      db.close();
    }

    // Fresh DB init via runMigrationsAndSeed also accepts all 11 CLIs
    const freshDb = new Database(":memory:");
    try {
      runMigrationsAndSeed(freshDb);
      const now = Date.now();
      for (const cli of NEW_CLI_IDS) {
        freshDb
          .prepare(
            `INSERT INTO projects (id, name, slug, root_path, color, orchestrator_cli, created_at, updated_at)
             VALUES (?, ?, ?, ?, '#88C0D0', ?, ?, ?)`,
          )
          .run(`fresh-${cli}`, cli, `fresh-${cli}`, `/tmp/${cli}`, cli, now, now);
      }
      const cnt = freshDb
        .prepare("SELECT COUNT(*) as c FROM projects WHERE id LIKE 'fresh-%'")
        .get() as { c: number };
      expect(cnt.c).toBe(NEW_CLI_IDS.length);
    } finally {
      freshDb.close();
    }
  });

  test("CliSupplyRegistry.listInstant returns honest empty models (zero hardcoded presets) for all 7 new CLIs on cold start", () => {
    const dir = createTempDir("anna-t135-supply-");
    try {
      const reg = new CliSupplyRegistry(dir);
      const instant = reg.listInstant();
      expect([...instant.map((d) => d.id)].sort()).toEqual([...CLI_DRIVER_IDS]);
      for (const cli of NEW_CLI_IDS) {
        const entry = instant.find((d) => d.id === cli);
        expect(entry).toBeDefined();
        expect(entry!.officialUrl).toBe(CLI_OFFICIAL_URLS[cli]);
        if (!entry!.installed || !entry!.ready) {
          // Honest empty state: uninstalled or unauthenticated CLIs NEVER get hardcoded preset models
          expect(entry!.models).toEqual([]);
          expect(entry!.defaultModelId).toBeNull();
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
