import { describe, expect, test } from "bun:test";
import {
  buildClaudePermissionArgs,
  CLAUDE_ANNA_MCP_RULE,
} from "../src/harness/claude-driver.ts";

const listAfter = (args: string[], flag: string): string[] => {
  const i = args.indexOf(flag);
  return i >= 0 ? (args[i + 1] ?? "").split(",") : [];
};

describe("T56: Claude Code permission flags keep ANNA MCP reporting tools reachable", () => {
  test("bypass skips prompts; ask/askOnWrite use acceptEdits; readOnly enforces plan + disallowed write/Bash tools while keeping ANNA MCP", () => {
    expect(buildClaudePermissionArgs("bypass")).toEqual(["--dangerously-skip-permissions"]);
    expect(buildClaudePermissionArgs(undefined)).toEqual(["--dangerously-skip-permissions"]);
    for (const mode of ["ask", "askOnWrite"]) {
      const args = buildClaudePermissionArgs(mode);
      expect(args.slice(0, 2)).toEqual(["--permission-mode", "acceptEdits"]);
      expect(listAfter(args, "--allowedTools")).toEqual([CLAUDE_ANNA_MCP_RULE]);
      expect(args).not.toContain("--disallowedTools");
    }
    const roArgs = buildClaudePermissionArgs("readOnly");
    expect(roArgs.slice(0, 2)).toEqual(["--permission-mode", "plan"]);
    expect(listAfter(roArgs, "--allowedTools")).toEqual([CLAUDE_ANNA_MCP_RULE]);
    expect(listAfter(roArgs, "--disallowedTools")).toEqual([
      "Edit",
      "Write",
      "MultiEdit",
      "NotebookEdit",
      "Bash",
    ]);
  });
});
