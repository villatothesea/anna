import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { MemoryDomain, MemoryLayer } from "@anna/shared";
import { McpToolError, runMcpToolHandler } from "../errors.ts";
import type { McpOrchestratorBridge, McpRoleScope } from "../types.ts";

const MEMORY_LAYER_SCHEMA = z.enum(["l0", "l1", "l2", "l3"]);
const MEMORY_DOMAIN_SCHEMA = z.enum([
  "coding",
  "ui_dev",
  "release",
  "writing",
  "game_design",
  "ops",
  "qa",
  "general",
]);

export function registerMemoryTool(
  server: McpServer,
  bridge: McpOrchestratorBridge,
  ctx: {
    callerScope: McpRoleScope;
    getProjectId?: () => string | undefined;
    getSubAgentId?: () => string | undefined;
    guardTool?: (toolName: string) => unknown | null;
  },
): void {
  const description =
    ctx.callerScope === "sub_agent"
      ? "Scoped four-layer memory access (`recall` / `fetch` / `store` / `forget` / `list`). Strictly fenced by runtime Identity + Reach::subtree ACL and `toolPolicy.scopedMemory` (read L0/domain/own-project/bookmarks; write own-project/learnings only when `scopedMemory` is enabled)."
      : "Universal four-layer hierarchical memory engine (`recall` / `fetch` / `store` / `forget` / `list` / `consolidate`) backed by SQLite + CJK FTS5 (0 LLM calls). Layers: L0 `brain://l0/constitution/*` (hard cap <= 8), L1 `brain://domain/<domain>/*`, L2 `brain://project/<slug>/*`, L3 `brain://pool/{bookmarks,learnings}/*` & `plugin://<id>/*`.";

  server.tool(
    "anna_memory",
    description,
    {
      action: z.enum(["recall", "fetch", "store", "forget", "list", "consolidate"]),
      query: z.string().optional().describe("Search query for action='recall' (CJK + English BM25)."),
      scope: z
        .string()
        .optional()
        .describe("Optional URI subtree filter (e.g. 'brain://pool/bookmarks', 'brain://domain/writing', 'brain://project/anna')."),
      uri: z
        .string()
        .optional()
        .describe("Exact memory URI for fetch/store/forget (e.g. 'brain://l0/constitution/addressing' or 'brain://project/demo/arch')."),
      uris: z.array(z.string().min(1)).max(20).optional().describe("Multiple exact URIs for action='fetch'."),
      id: z.string().optional().describe("Optional memory node ID for fetch/forget."),
      layer: MEMORY_LAYER_SCHEMA.optional().describe("Optional layer filter: l0 | l1 | l2 | l3."),
      domain: MEMORY_DOMAIN_SCHEMA.optional().describe("Optional domain tag (coding | ui_dev | release | writing | game_design | ops | qa | general)."),
      title: z.string().max(200).optional().describe("Short human-readable title for action='store'."),
      content: z.string().optional().describe("Memory body text for action='store'."),
      summary: z.string().max(500).optional().describe("Optional compact summary for action='store'."),
      category: z.string().max(60).optional().describe("Optional category (redline | preference | fact | learning | bookmark)."),
      tags: z.array(z.string().min(1)).max(24).optional().describe("Optional tags for action='store'."),
      ttlSeconds: z.number().int().positive().optional().describe("Optional relative TTL in seconds for temporary facts."),
      expiresAt: z.number().int().positive().nullable().optional().describe("Optional absolute expiry timestamp (epoch ms)."),
      confidence: z.number().min(0).max(1).optional().describe("Optional confidence weight [0..1]."),
      supersedesUri: z.string().optional().describe("Optional older memory URI superseded by this new node."),
      topK: z.number().int().min(1).max(20).optional().describe("Max hits for action='recall' (default 5)."),
      limit: z.number().int().min(1).max(200).optional().describe("Max entries for action='list' (default 50)."),
      includeInactive: z.boolean().optional().describe("Include forgotten/superseded entries when true."),
      dryRun: z.boolean().optional().describe("For action='consolidate': preview planned actions without writing."),
      similarityThreshold: z.number().min(0.25).max(1).optional().describe("For action='consolidate': Jaccard CJK bigram similarity threshold (default 0.65)."),
    },
    async (args) => {
      const blocked = ctx.guardTool?.("anna_memory");
      if (blocked) return blocked as { content: Array<{ type: "text"; text: string }> };
      return runMcpToolHandler(async () => {
        if (!bridge.memoryV2) {
          throw new McpToolError("INTERNAL_ERROR", "Memory V2 service is not initialized on this daemon.");
        }
        return bridge.memoryV2({
          callerScope: ctx.callerScope,
          callerProjectId: ctx.getProjectId?.(),
          callerSubAgentId: ctx.getSubAgentId?.(),
          action: args.action,
          query: args.query,
          scope: args.scope,
          uri: args.uri,
          uris: args.uris,
          id: args.id,
          layer: args.layer as MemoryLayer | undefined,
          domain: args.domain as MemoryDomain | undefined,
          title: args.title,
          content: args.content,
          summary: args.summary,
          category: args.category,
          tags: args.tags,
          ttlSeconds: args.ttlSeconds,
          expiresAt: args.expiresAt,
          confidence: args.confidence,
          supersedesUri: args.supersedesUri,
          topK: args.topK,
          limit: args.limit,
          includeInactive: args.includeInactive,
          dryRun: args.dryRun,
          similarityThreshold: args.similarityThreshold,
        });
      });
    },
  );
}
