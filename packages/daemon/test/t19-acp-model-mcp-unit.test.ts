import { describe, expect, test } from "bun:test";
import {
  findConfigOption,
  flattenSelectOptions,
  resolveModelOption,
  resolveThinkingOption,
  thinkingToEffort,
} from "../src/harness/acp-config.ts";
import { buildAnnaAcpMcpServers, isAnnaToolTitle } from "../src/harness/acp-driver.ts";
import { claudeModelArg } from "../src/harness/claude-driver.ts";
import { buildCodexExecArgs, CodexCliDriver, codexModelArg } from "../src/harness/codex-driver.ts";
import { selectTurnModel } from "../src/harness/model-selection.ts";
import { parseBearerToken } from "../src/mcp/mcp-gateway.ts";

// Shapes captured from real `agy acp` 1.5.28 `session/new` → configOptions (2026-12-11)
const AGY_CONFIG = [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "gemini-4-neon",
    options: [
      { value: "gemini-4-neon", name: "Gemini 4 Neon" },
      { value: "gemini-4-carbon", name: "Gemini 4 Carbon" },
      { value: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
      { value: "claude-opus-5-5", name: "Claude Opus 5.5" },
    ],
  },
  {
    id: "thought_level",
    name: "Thinking Level",
    category: "thought_level",
    type: "select",
    currentValue: "high",
    options: [
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" },
      { value: "high", name: "High" },
      { value: "xhigh", name: "Extra" },
    ],
  },
  { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "default", options: [] },
];

describe("T19: ACP model/thinking mapping, MCP header injection, CLI model args", () => {
  test("model resolution: base id, display name, legacy merged id, unknown id", () => {
    const opt = findConfigOption(AGY_CONFIG, "model");
    expect(resolveModelOption(opt, "gemini-4-carbon")).toEqual({ value: "gemini-4-carbon", impliedThinking: null });
    expect(resolveModelOption(opt, "Claude Opus 5.5").value).toBe("claude-opus-5-5");
    expect(resolveModelOption(opt, "gemini-4-neon-xhigh")).toEqual({ value: "gemini-4-neon", impliedThinking: "extra" });
    expect(resolveModelOption(opt, "claude-opus-5-5-medium")).toEqual({ value: "claude-opus-5-5", impliedThinking: "medium" });
    const unknown = resolveModelOption(opt, "gemini-3-pro-high");
    expect(unknown.value).toBeNull();
    expect(unknown.warning).toContain("keeping session default");
    expect(resolveModelOption(opt, "").value).toBeNull();
    expect(resolveModelOption(null, "x").warning).toBeTruthy();
  });

  test("thinking resolution incl. extra→xhigh and models without a thought option", () => {
    const opt = findConfigOption(AGY_CONFIG, "thought_level");
    expect(resolveThinkingOption(opt, "extra").value).toBe("xhigh");
    expect(resolveThinkingOption(opt, "low").value).toBe("low");
    expect(resolveThinkingOption(opt, "off").value).toBe("low");
    expect(resolveThinkingOption(null, "high").warning).toBeTruthy();
    expect(resolveThinkingOption(opt, undefined).value).toBeNull();
    expect(flattenSelectOptions([{ group: "g", name: "G", options: [{ value: "a", name: "A" }] }])).toEqual([{ value: "a", name: "A" }]);
    expect(thinkingToEffort("extra")).toBe("xhigh");
    expect(thinkingToEffort("off")).toBeNull();
  });

  test("per-session ANNA MCP entry: token moved from ?st= into a Bearer header", () => {
    const [srv] = buildAnnaAcpMcpServers("http://127.0.0.1:48219/mcp?st=abc123", "abc123");
    expect(srv).toEqual({
      type: "http",
      name: "anna",
      url: "http://127.0.0.1:48219/mcp",
      headers: [{ name: "Authorization", value: "Bearer abc123" }],
    });
    expect(buildAnnaAcpMcpServers(undefined, "x")).toEqual([]);
    expect(parseBearerToken("Bearer abc123")).toBe("abc123");
    expect(parseBearerToken("bearer   abc123 ")).toBe("abc123");
    expect(parseBearerToken("Basic abc")).toBeNull();
    expect(isAnnaToolTitle("MCP Tool anna_list_projects_overview")).toBe(true);
    expect(isAnnaToolTitle("Shell: ls")).toBe(false);
    expect(isAnnaToolTitle("File ../../../../.gemini/antigravity-cli/mcp/anna/anna_list_projects_overview.json")).toBe(true);
    expect(isAnnaToolTitle("File D:/x/.gemini/antigravity-cli/mcp/anna/anna_create_project.json")).toBe(true);
    // Must not auto-approve commands that merely mention an ANNA tool name
    expect(isAnnaToolTitle("Shell: rm -rf anna_list_projects_overview")).toBe(false);
    expect(isAnnaToolTitle("File C:/repo/src/anna_secrets.json")).toBe(false);
  });

  test("selectTurnModel only forwards models configured for the same CLI", () => {
    expect(selectTurnModel("antigravity", { cli: "claude", modelId: "claude-opus-5-5" })).toEqual({});
    expect(selectTurnModel("antigravity", { cli: "antigravity", modelId: "gemini-4-neon", thinking: "high" })).toEqual({
      modelId: "gemini-4-neon",
      thinkingLevel: "high",
    });
    expect(
      selectTurnModel("claude", { provider: "codex", model: "gpt-5.4" }, { cli: "claude", model: "opus", thinking: "extra" }),
    ).toEqual({ modelId: "opus", thinkingLevel: "extra" });
    expect(selectTurnModel("claude", null, undefined)).toEqual({});
  });

  test("CLI model argument gates and codex model-rejection detection", () => {
    expect(claudeModelArg("claude-opus-4-6")).toBe("claude-opus-4-6");
    expect(claudeModelArg("claude-opus-4-6[1m]")).toBe("claude-opus-4-6[1m]");
    expect(claudeModelArg("fable")).toBe("fable");
    expect(claudeModelArg("gemini-4-neon")).toBeNull();
    expect(codexModelArg("gpt-5.3-codex")).toBe("gpt-5.3-codex");
    expect(codexModelArg("o4-mini")).toBe("o4-mini");
    expect(codexModelArg("claude-opus-5-5")).toBeNull();

    const d = new CodexCliDriver();
    let rejected = 0;
    const cb = { onSession: () => {}, onText: () => {}, onCost: () => {}, onModelRejected: () => rejected++ };
    const req = { rawLogPath: "", onEvent: () => {} };
    d.parseCodexLine(JSON.stringify({ type: "error", message: 'Reconnecting... 1/5 (unexpected status 404 Not Found: The model "x" is not available., url: …)' }), req, cb);
    d.parseCodexLine(JSON.stringify({ type: "turn.failed", error: { message: 'Reasoning effort "bogus" is not supported by model gpt-6.1-sol.' } }), req, cb);
    d.parseCodexLine(JSON.stringify({ type: "error", message: "Reconnecting... 1/5 (stream disconnected)" }), req, cb);
    expect(rejected).toBe(2);
  });

  test("buildCodexExecArgs passes --skip-git-repo-check across exec/resume/fork and preserves readOnly/bypass invariants", () => {
    const cwd = "/tmp/non-git-workspace";

    // New session (exec)
    expect(buildCodexExecArgs({ permissionMode: "bypass", cwd })).toEqual([
      "exec",
      "--skip-git-repo-check",
      "--json",
      "--color",
      "never",
      "-C",
      cwd,
      "--dangerously-bypass-approvals-and-sandbox",
    ]);
    expect(buildCodexExecArgs({ permissionMode: undefined, cwd })).toEqual([
      "exec",
      "--skip-git-repo-check",
      "--json",
      "--color",
      "never",
      "-C",
      cwd,
      "--dangerously-bypass-approvals-and-sandbox",
    ]);
    const execRo = buildCodexExecArgs({ permissionMode: "readOnly", cwd });
    expect(execRo).toEqual([
      "exec",
      "-s",
      "read-only",
      "--skip-git-repo-check",
      "--json",
      "--color",
      "never",
      "-C",
      cwd,
    ]);
    expect(execRo).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(buildCodexExecArgs({ permissionMode: "workspace", cwd })).toEqual([
      "exec",
      "--skip-git-repo-check",
      "--json",
      "--color",
      "never",
      "-C",
      cwd,
      "-s",
      "workspace-write",
    ]);

    // Resume session
    expect(buildCodexExecArgs({ permissionMode: "bypass", cwd, resumeSid: "sid_resume_1" })).toEqual([
      "exec",
      "--skip-git-repo-check",
      "resume",
      "sid_resume_1",
      "--json",
    ]);
    const resumeRo = buildCodexExecArgs({ permissionMode: "readOnly", cwd, resumeSid: "sid_resume_1" });
    expect(resumeRo).toEqual([
      "exec",
      "-s",
      "read-only",
      "--skip-git-repo-check",
      "resume",
      "sid_resume_1",
      "--json",
    ]);
    expect(resumeRo.slice(1, 3)).toEqual(["-s", "read-only"]);

    // Fork session (-C must precede the `fork` subcommand in codex-cli)
    expect(buildCodexExecArgs({ permissionMode: "bypass", cwd, forkFromSid: "sid_fork_1" })).toEqual([
      "exec",
      "--skip-git-repo-check",
      "-C",
      cwd,
      "fork",
      "sid_fork_1",
      "--json",
    ]);
    const forkRo = buildCodexExecArgs({ permissionMode: "readOnly", cwd, forkFromSid: "sid_fork_1" });
    expect(forkRo).toEqual([
      "exec",
      "-s",
      "read-only",
      "--skip-git-repo-check",
      "-C",
      cwd,
      "fork",
      "sid_fork_1",
      "--json",
    ]);
    expect(forkRo.slice(1, 3)).toEqual(["-s", "read-only"]);
  });
});
