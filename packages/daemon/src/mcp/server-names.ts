/**
 * Names under which the built-in ANNA MCP gateway is mounted into agent CLIs.
 *
 * agy (Antigravity CLI) materialises every MCP server's tool schemas into a SHARED, per-user
 * directory `~/.gemini/antigravity-cli/mcp/<serverName>/`. When the global ANNA session and a Worker
 * session both mounted the server as `anna`, the Worker's (sub_agent-scoped) `tools/list` overwrote
 * the global ANNA schema directory and the global session's `call_mcp_tool` started failing with
 * `unknown tool`. agy Workers therefore mount the gateway under a distinct name.
 */
export const ANNA_MCP_SERVER_NAME = "anna";
export const ANNA_WORKER_MCP_SERVER_NAME = "anna_worker";

/** Server names that user-configured external MCP servers may never shadow. */
export const RESERVED_ANNA_MCP_SERVER_NAMES: ReadonlySet<string> = new Set([
  ANNA_MCP_SERVER_NAME,
  ANNA_WORKER_MCP_SERVER_NAME,
]);

export function isReservedAnnaMcpServerName(name: string): boolean {
  return RESERVED_ANNA_MCP_SERVER_NAMES.has(name.trim().toLowerCase());
}
