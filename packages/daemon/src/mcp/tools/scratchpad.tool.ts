import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  ScratchpadAnchorSchema,
  ScratchpadArrowStyleSchema,
  ScratchpadLineStyleSchema,
  ScratchpadNodeShapeSchema,
  ScratchpadToneSchema,
} from "@anna/shared";
import { McpToolError } from "../errors.ts";
import type { McpOrchestratorBridge } from "../types.ts";

/**
 * Built-in Drawing Skill & Anti-Spam Gate description embedded directly in the MCP tool schema.
 */
export const SCRATCHPAD_TOOL_DESCRIPTION =
  "Push a persisted vector architecture/flowchart diagram to ANNA's right-pane Scratchpad canvas (auto-saved as a new history board without overwriting prior boards). " +
  "ANTI-SPAM GATE (STRICT): ONLY call this for system architecture, call/data flows, state machines, data-model relationships, or layout wireframes where plain text is hard to grasp. NEVER call it for ordinary Q&A, simple step lists, or plain code-change reports. " +
  "PORTRAIT RIGHT-PANE LAYOUT NORM (DEFAULT): Target the narrow right-pane viewport with a vertical/portrait composition — total diagram width 520~600px, at most 2 columns per row, stacked top-to-bottom by logical tier, primary fontSize 14~15px, and >=96px horizontal gap between nodes connected by a labeled horizontal edge. " +
  "DRAWING SKILL RULES: " +
  "(1) Grid & Equal Spacing: align coordinates/sizes to 8px/16px grid; same-tier nodes must share uniform width/height and uniform gaps (>=48px vertical, >=96px horizontal with edge labels). " +
  "(2) Zero Text Overflow: estimate width conservatively (CJK char ~= 2x Latin width) and leave generous padding; keep `label` concise and put details in `sublabel` (undersized boxes & enclosing frames are auto-expanded as fallback). " +
  "(3) Shape Semantics: `rect`=component/service, `diamond`=decision/branch, `pill`=start/end/terminal, `frame`=subsystem boundary, orthogonal `edges`=call/data flow. " +
  "(4) Restrained Nord Palette: default `neutral` + sparse semantic accents (`accent`/`info`/`success`/`warning`/`danger`/`purple`); avoid gaudy rainbow blocks.";

export function registerPushScratchpadTool(
  server: McpServer,
  bridge: McpOrchestratorBridge,
  meta: {
    source: "anna" | "worker";
    sourceLabel?: string;
    projectId?: string;
    subAgentId?: string;
    guardTool?: (toolName: string) => { content: Array<{ type: "text"; text: string }> } | null;
  },
): void {
  server.tool(
    "anna_push_scratchpad",
    SCRATCHPAD_TOOL_DESCRIPTION,
    {
      title: z
        .string()
        .max(140)
        .optional()
        .describe("Short diagram title shown in the Scratchpad header."),
      nodes: z
        .array(
          z.object({
            id: z.string().min(1).max(120),
            shape: ScratchpadNodeShapeSchema.optional().describe(
              "rect (service/module) | diamond (decision) | pill (start/end) | frame (dashed group boundary) | text (annotation).",
            ),
            x: z.number().finite().describe("Top-left X on 8px/16px grid."),
            y: z.number().finite().describe("Top-left Y on 8px/16px grid."),
            width: z.number().finite().min(24).max(2400).optional(),
            height: z.number().finite().min(20).max(2400).optional(),
            label: z.string().max(400).describe("Primary concise label (never overflow box)."),
            sublabel: z.string().max(400).optional().describe("Optional secondary technical subtitle."),
            tone: ScratchpadToneSchema.optional().describe(
              "Restrained Nord semantic tone: neutral (default) | accent | info | success | warning | danger | purple.",
            ),
            fontSize: z.number().finite().min(10).max(32).optional(),
          }),
        )
        .min(1)
        .max(200),
      edges: z
        .array(
          z.object({
            id: z.string().min(1).max(120).optional(),
            from: z.string().min(1).max(120).describe("Source node id."),
            to: z.string().min(1).max(120).describe("Target node id."),
            fromAnchor: ScratchpadAnchorSchema.optional(),
            toAnchor: ScratchpadAnchorSchema.optional(),
            label: z.string().max(160).optional().describe("Short edge label on the orthogonal line."),
            arrow: ScratchpadArrowStyleSchema.optional().describe("end (default) | both | none."),
            lineStyle: ScratchpadLineStyleSchema.optional().describe("solid (default) | dashed."),
            tone: ScratchpadToneSchema.optional(),
          }),
        )
        .max(400)
        .optional()
        .default([]),
    },
    async (args) => {
      const blocked = meta.guardTool?.("anna_push_scratchpad");
      if (blocked) return blocked;
      try {
        const res = await bridge.pushScratchpad({
          scene: {
            ...(args.title ? { title: args.title } : {}),
            nodes: args.nodes,
            edges: args.edges ?? [],
          },
          source: meta.source,
          ...(meta.sourceLabel ? { sourceLabel: meta.sourceLabel } : {}),
          ...(meta.projectId ? { projectId: meta.projectId } : {}),
          ...(meta.subAgentId ? { subAgentId: meta.subAgentId } : {}),
        });
        return {
          content: [{ type: "text" as const, text: JSON.stringify(res, null, 2) }],
        };
      } catch (err) {
        const msg = err instanceof McpToolError ? err.message : err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: "text" as const, text: JSON.stringify({ error: msg }) }],
        };
      }
    },
  );
}
