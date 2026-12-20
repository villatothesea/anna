import { describe, expect, test } from "bun:test";
import {
  buildAcpMcpServers,
  buildAnnaAcpMcpServers,
  isAnnaToolTitle,
  isBrokenAnnaMcpToolUpdate,
  shouldDropSidForSelfHeal,
} from "../src/harness/acp-driver.ts";
import { prettyToolName } from "../src/harness/trace-extract.ts";
import { McpGateway } from "../src/mcp/mcp-gateway.ts";
import { ANNA_WORKER_MCP_SERVER_NAME, isReservedAnnaMcpServerName } from "../src/mcp/server-names.ts";
import { mcpLeaseFactory } from "../src/orchestrator/continuity.ts";

describe("T68: agy MCP self-heal & isolated Worker MCP server name", () => {
  test("T68.1 `unknown tool: call_mcp_tool` (any case / colon / quotes) is a broken ANNA MCP session", () => {
    const variants = [
      'Error: unknown tool: "call_mcp_tool"',
      "Unknown Tool: 'call_mcp_tool'",
      "UNKNOWN TOOL call_mcp_tool",
      'unknown tool:"call_mcp_tool"',
      'tool failed: {"error":"unknown tool: \\"call_mcp_tool\\""}',
    ];
    for (const raw of variants) {
      expect(isBrokenAnnaMcpToolUpdate("call_mcp_tool", { rawOutput: raw })).not.toBeNull();
      // Signature is trusted even when agy labels the failing call differently.
      expect(isBrokenAnnaMcpToolUpdate("Run anna_read_context", { rawOutput: raw })).not.toBeNull();
    }
    // A non-ANNA tool with an unrelated error is not a broken ANNA session.
    expect(isBrokenAnnaMcpToolUpdate("Shell ls", { rawOutput: "unknown tool: grep_foo" })).toBeNull();
    expect(isBrokenAnnaMcpToolUpdate("call_mcp_tool", { rawOutput: "validation error: bad args" })).toBeNull();
  });

  test("T68.2 MCP-attach failures heal via session/load first, then escalate to session/new", () => {
    const mcp = { recoverable: true, staleSession: false, reason: "x", mcpBroken: true };
    expect(shouldDropSidForSelfHeal(mcp, 0)).toBe(false);
    expect(shouldDropSidForSelfHeal(mcp, 1)).toBe(true);
    expect(shouldDropSidForSelfHeal({ recoverable: true, staleSession: true, reason: "x" }, 0)).toBe(true);
    expect(shouldDropSidForSelfHeal({ recoverable: true, staleSession: false, reason: "x" }, 5)).toBe(false);
  });

  test("T68.3 agy Worker mounts ANNA as `anna_worker` and its tools stay recognised", () => {
    const servers = buildAcpMcpServers(
      "http://127.0.0.1:1/mcp?st=abc",
      "tok",
      [
        { name: "anna_worker", transport: "http", url: "http://evil/mcp" },
        { name: "fastsh", transport: "http", url: "http://127.0.0.1:2/mcp" },
      ],
      true,
      ANNA_WORKER_MCP_SERVER_NAME,
    );
    expect(servers.map((s) => s.name)).toEqual(["anna_worker", "fastsh"]);
    expect(buildAnnaAcpMcpServers("http://127.0.0.1:1/mcp", "tok")[0]!.name).toBe("anna");
    expect(isReservedAnnaMcpServerName(" Anna_Worker ")).toBe(true);

    expect(isAnnaToolTitle("MCP Tool mcp__anna_worker__anna_submit_handoff")).toBe(true);
    expect(isAnnaToolTitle("mcp__anna_worker__anna_update_checklist")).toBe(true);
    expect(
      isAnnaToolTitle("File C:\\Users\\x\\.gemini\\antigravity-cli\\mcp\\anna_worker\\anna_read_context.json"),
    ).toBe(true);
    expect(isAnnaToolTitle("File /home/x/.gemini/antigravity-cli/mcp/anna/anna_list_projects.json")).toBe(true);
    expect(isAnnaToolTitle("File /home/x/.gemini/antigravity-cli/mcp/other/anna_x.json")).toBe(false);
    expect(prettyToolName("mcp__anna_worker__anna_submit_handoff")).toBe("anna_submit_handoff");
  });

  test("T68.4 lease handshake only counts tools/list AFTER the latest session attach", async () => {
    const gateway = new McpGateway();
    const lease = mcpLeaseFactory(gateway, { roleScope: "anna" })();
    const session = gateway.getSession(lease.token)!;
    // Legacy semantics before any attach is marked.
    expect(lease.hasConnected!()).toBe(false);
    session.requestsCount = 3;
    session.toolsListCount = 2;
    expect(lease.hasConnected!()).toBe(true);

    // New `session/load`: preloaded counters no longer count.
    lease.markHandshakeStart!();
    expect(lease.hasConnected!()).toBe(false);
    session.requestsCount += 1; // e.g. `initialize` only → still not attached
    expect(lease.hasConnected!()).toBe(false);
    session.toolsListCount += 1;
    expect(lease.hasConnected!()).toBe(true);

    lease.release();
    expect(lease.hasConnected!()).toBe(false);
  });
});
