import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { AnnaRpcError, VISUAL_REVIEW_LIMITS } from "@anna/shared";
import { McpToolError } from "../errors.ts";
import type { McpOrchestratorBridge, McpRoleScope } from "../types.ts";

export function registerOpenVisualReviewTool(
  server: McpServer,
  bridge: McpOrchestratorBridge,
  meta: {
    callerScope: McpRoleScope;
    getProjectId?: () => string | undefined;
    getSubAgentId?: () => string | undefined;
    guardTool?: (toolName: string) => { content: Array<{ type: "text"; text: string }> } | null;
  },
): void {
  const projectIdSchema =
    meta.callerScope === "sub_agent"
      ? z
          .string()
          .trim()
          .min(1)
          .max(200)
          .optional()
          .describe("Target project ID, name, or rootPath (defaults to your own project; cross-project access is forbidden).")
      : z
          .string()
          .trim()
          .min(1)
          .max(200)
          .describe("Target project ID, exact name/slug, or local rootPath.");

  server.tool(
    "anna_open_visual_review",
    "Host a persistent local Visual Review V2 preview managed by `annad`, bound to a project and optional task card (`C-xxx`), and broadcast live to Desktop/Mobile without stealing focus (`openWindow` defaults to `false`). Reuses an active preview session & port when the same `(projectId, taskCardId, target)` is already running. Provide exactly one of `staticDir` (static / `nsh --target web` directory inside the project or its worktree), `targetUrl` (local loopback dev server URL), or `nshDir` (an NSH app directory containing `nsh.json` for NSH independent hot-reload preview).",
    {
      projectId: projectIdSchema,
      taskCardId: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .optional()
        .describe("Optional Briefing V2 task card ID or code (e.g. `C-211`). Workers auto-bind their active round card when omitted."),
      staticDir: z
        .string()
        .trim()
        .min(1)
        .max(VISUAL_REVIEW_LIMITS.maxTargetChars)
        .optional()
        .describe("Local static or `nsh --target web` directory (relative to project/worktree root or absolute path inside it). Mutually exclusive with `targetUrl` and `nshDir`."),
      targetUrl: z
        .string()
        .trim()
        .min(1)
        .max(VISUAL_REVIEW_LIMITS.maxTargetChars)
        .optional()
        .describe("Local loopback dev server URL (`http://127.0.0.1:...` or `http://localhost:...`). Mutually exclusive with `staticDir` and `nshDir`."),
      nshDir: z
        .string()
        .trim()
        .min(1)
        .max(VISUAL_REVIEW_LIMITS.maxTargetChars)
        .optional()
        .describe("Local NSH app directory containing `nsh.json` (relative to project/worktree root or absolute path inside it) for NSH independent hot preview. Mutually exclusive with `staticDir` and `targetUrl`."),
      nshEntry: z
        .string()
        .trim()
        .min(1)
        .max(240)
        .optional()
        .describe("Optional NSH entry file relative to `nshDir` (defaults to `nsh.json` entry or `App.tsx`)."),
      nshMode: z
        .enum(["native", "web"])
        .optional()
        .describe("NSH hot preview mode: `native` (standalone desktop hot-reload window, default) or `web` (NSH web hot-reload dev server behind browser pin overlay)."),
      title: z
        .string()
        .trim()
        .min(1)
        .max(VISUAL_REVIEW_LIMITS.maxTitleChars)
        .optional()
        .describe("Optional human-readable title displayed in the preview list and overlay toolbar."),
      openWindow: z
        .boolean()
        .optional()
        .describe("Whether to launch the local browser / NSH preview window immediately (default: false for background Agent hosting so it never steals focus)."),
    },
    async (args) => {
      const blocked = meta.guardTool?.("anna_open_visual_review");
      if (blocked) return blocked;
      try {
        if (!bridge.openVisualReview) {
          throw new McpToolError(
            "INTERNAL_ERROR",
            "VisualReviewService is not available on this daemon.",
          );
        }
        const res = await bridge.openVisualReview({
          callerScope: meta.callerScope,
          ...(meta.getProjectId?.() ? { callerProjectId: meta.getProjectId() } : {}),
          ...(meta.getSubAgentId?.() ? { callerSubAgentId: meta.getSubAgentId() } : {}),
          ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
          ...(args.taskCardId !== undefined ? { taskCardId: args.taskCardId } : {}),
          ...(args.staticDir !== undefined ? { staticDir: args.staticDir } : {}),
          ...(args.targetUrl !== undefined ? { targetUrl: args.targetUrl } : {}),
          ...(args.nshDir !== undefined ? { nshDir: args.nshDir } : {}),
          ...(args.nshEntry !== undefined ? { nshEntry: args.nshEntry } : {}),
          ...(args.nshMode !== undefined ? { nshMode: args.nshMode } : {}),
          ...(args.title !== undefined ? { title: args.title } : {}),
          ...(args.openWindow !== undefined ? { openWindow: args.openWindow } : {}),
        });
        return {
          content: [{ type: "text" as const, text: JSON.stringify(res, null, 2) }],
        };
      } catch (err) {
        const errorCode =
          err instanceof McpToolError
            ? err.errorCode
            : err instanceof AnnaRpcError
              ? err.annaCode
              : "INTERNAL_ERROR";
        const msg = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({ ok: false, errorCode, error: msg }),
            },
          ],
        };
      }
    },
  );
}
