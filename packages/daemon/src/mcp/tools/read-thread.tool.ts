import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpToolError } from "../errors.ts";
import type { McpOrchestratorBridge, McpRoleScope } from "../types.ts";

export function registerReadThreadTool(
  server: McpServer,
  bridge: McpOrchestratorBridge,
  meta: {
    callerScope: McpRoleScope;
    getProjectId?: () => string | undefined;
    getSubAgentId?: () => string | undefined;
    guardTool?: (toolName: string) => { content: Array<{ type: "text"; text: string }> } | null;
  },
): void {
  server.tool(
    "anna_read_thread",
    "Read-only on-demand conversation history reader across sessions (paginated by seqId, with optional keyword search `query`). Enforces strict RBAC & project-scope isolation and truncates oversized messages to protect context budget.",
    {
      channel: z
        .enum(["anna", "sub_agent", "project"])
        .optional()
        .describe("Target thread channel: 'anna' (global orchestrator, ANNA-only), 'sub_agent' (worker thread), or 'project' (legacy project thread). Defaults to caller's own thread."),
      subAgentId: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .optional()
        .describe("Target Worker ID or code when reading a 'sub_agent' thread (workers may only read threads inside their own project)."),
      projectId: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .optional()
        .describe("Project ID, name, or path used to scope worker lookup or read a legacy 'project' thread."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(50)
        .optional()
        .describe("Max messages per page (default 20, max 50)."),
      beforeSeqId: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("Backward pagination cursor: return messages with seqId < beforeSeqId."),
      afterSeqId: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Forward pagination cursor: return messages with seqId > afterSeqId."),
      query: z
        .string()
        .trim()
        .max(200)
        .optional()
        .describe("Optional case-insensitive keyword filter matching message content, sender name, or subtag."),
      maxCharsPerMessage: z
        .number()
        .int()
        .min(100)
        .max(4000)
        .optional()
        .describe("Per-message truncation budget in characters (default 800, max 4000)."),
    },
    async (args) => {
      const blocked = meta.guardTool?.("anna_read_thread");
      if (blocked) return blocked;
      try {
        const res = await bridge.readThread({
          callerScope: meta.callerScope,
          ...(meta.getProjectId?.() ? { callerProjectId: meta.getProjectId() } : {}),
          ...(meta.getSubAgentId?.() ? { callerSubAgentId: meta.getSubAgentId() } : {}),
          ...(args.channel !== undefined ? { channel: args.channel } : {}),
          ...(args.subAgentId !== undefined ? { subAgentId: args.subAgentId } : {}),
          ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
          ...(args.limit !== undefined ? { limit: args.limit } : {}),
          ...(args.beforeSeqId !== undefined ? { beforeSeqId: args.beforeSeqId } : {}),
          ...(args.afterSeqId !== undefined ? { afterSeqId: args.afterSeqId } : {}),
          ...(args.query !== undefined ? { query: args.query } : {}),
          ...(args.maxCharsPerMessage !== undefined
            ? { maxCharsPerMessage: args.maxCharsPerMessage }
            : {}),
        });
        return {
          content: [{ type: "text" as const, text: JSON.stringify(res, null, 2) }],
        };
      } catch (err) {
        const errorCode = err instanceof McpToolError ? err.errorCode : "INTERNAL_ERROR";
        const msg = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: "text" as const, text: JSON.stringify({ ok: false, errorCode, error: msg }) }],
        };
      }
    },
  );
}
