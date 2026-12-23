import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  DECISION_ACTION_HINT_MAX_LENGTH,
  resolveAnnaFeatureFlags,
  TaskChecklistStatusSchema,
  type AnnaFeatureFlags,
} from "@anna/shared";
import type { McpOrchestratorBridge, McpSessionContext } from "../types.ts";
import { registerPushScratchpadTool } from "./scratchpad.tool.ts";
import { registerReadThreadTool } from "./read-thread.tool.ts";
import { registerOpenVisualReviewTool } from "./visual-review.tool.ts";
import { registerMemoryTool } from "./memory.tool.ts";

function textResult(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: typeof data === "string" ? data : JSON.stringify(data, null, 2),
      },
    ],
  };
}

/**
 * Registers the strict 4 minimal worker tools for Tier 3 Sub-Agents (< 550 tokens total schema).
 */
export function registerSubAgentTools(
  server: McpServer,
  session: McpSessionContext,
  bridge: McpOrchestratorBridge,
  featureFlags?: AnnaFeatureFlags,
): void {
  const flags = featureFlags ?? resolveAnnaFeatureFlags();
  const getSubAgentId = () => session.subAgentId!;
  const getProjectId = () => session.projectId!;

  const guardTool = (toolName: string) => {
    const decision = bridge.checkBotMcpToolPolicy?.(getSubAgentId(), toolName);
    if (decision && typeof decision === "object" && "allowed" in decision && decision.allowed === false) {
      return textResult({
        ok: false,
        error: "FORBIDDEN_BY_TOOL_POLICY",
        toolName,
        reason: decision.reason ?? `MCP tool '${toolName}' is denied by Bot toolPolicy`,
      });
    }
    return null;
  };

  server.tool(
    "anna_read_context",
    "Read global redlines, your active Briefing V2 round card (`activeTaskCard`), current task spec, checklist, allowed_paths fence, port offset, and upstream handoffs. Project norms/decisions/lessons live in repo docs (`AGENTS.md` -> `docs/DECISIONS.md` / `docs/LESSONS.md`); `project_memory` is not auto-injected.",
    {
      includeUpstreamDiffSummary: z.boolean().optional(),
    },
    async (args) => {
      const blocked = guardTool("anna_read_context");
      if (blocked) return blocked;
      const res = await bridge.readSubAgentContext({
        subAgentId: getSubAgentId(),
        includeUpstreamDiffSummary: args.includeUpstreamDiffSummary,
      });
      return textResult(res);
    },
  );

  server.tool(
    "anna_post_update",
    "Post a concise single-line live progress update onto your active Briefing V2 round card (`livePhase`/`liveSummary`) and ANNA's live feed (feed rate-limited to 1 public card per 15s). Phase 'blocked' transitions the V2 round card to `blocked` and immediately notifies ANNA.",
    {
      summary: z.string().min(1),
      phase: z.enum(["analyzing", "coding", "testing", "blocked"]).optional(),
    },
    async (args) => {
      const blocked = guardTool("anna_post_update");
      if (blocked) return blocked;
      const res = await bridge.postSubAgentUpdate({
        subAgentId: getSubAgentId(),
        summary: args.summary,
        phase: args.phase,
      });
      return textResult(res);
    },
  );

  server.tool(
    "anna_ask_decision",
    "Suspend and ask the user for a One-Tap Decision Card (`kind: 'decision'`), external human-intervention blocker reminder (`kind: 'user_action'` with concise `actionHint`, e.g. sleeping remote machine / CAPTCHA / manual auth — clicking 「我已处理，继续」 resumes via `resolveDecision`), or handover (`human_action` / `external_link`). Resolves immediately once the user responds.",
    {
      category: z.string().min(1),
      title: z.string().min(1),
      description: z.string().min(1),
      commandPreview: z.string().optional(),
      severity: z.enum(["low", "medium", "high", "critical"]).optional(),
      kind: z
        .enum(["decision", "user_action"])
        .optional()
        .describe("Card kind: 'decision' (default) or 'user_action' (external human intervention blocker)."),
      actionHint: z
        .string()
        .max(DECISION_ACTION_HINT_MAX_LENGTH)
        .optional()
        .describe("Concise one-line instruction telling the user what to do before continuing (used with kind='user_action')."),
      actionKind: z.enum(["decision", "human_action", "external_link"]).optional(),
      externalUrl: z.string().url().optional(),
      actionInstructions: z.string().optional(),
      riskPreview: z
        .object({
          command: z.string().optional(),
          targetPaths: z.array(z.string()).max(16).optional(),
          blastRadius: z.string().optional(),
          reversible: z.boolean().optional(),
          riskReasons: z.array(z.string()).max(10).optional(),
          dryRunOutput: z.string().max(4000).optional(),
        })
        .optional(),
      options: z
        .array(
          z.object({
            id: z.string().min(1),
            label: z.string().min(1),
            sub: z.string(),
            recommended: z.boolean().optional(),
            grantTrustRule: z.boolean().optional(),
          }),
        )
        .min(1)
        .optional(),
    },
    async (args) => {
      const blocked = guardTool("anna_ask_decision");
      if (blocked) return blocked;
      const kind = args.kind ?? "decision";
      const actionHint = args.actionHint?.trim() || undefined;
      const actionKind = args.actionKind ?? (kind === "user_action" ? "human_action" : "decision");
      const resolvedOptions =
        args.options && args.options.length > 0
          ? args.options.map((o) => ({
              id: o.id,
              label: o.label,
              sub: o.sub,
              ...(o.recommended ? { rec: true } : {}),
              ...(o.grantTrustRule ? { grantTrustRule: true } : {}),
            }))
          : kind === "user_action"
            ? [
                {
                  id: "continue",
                  label: "我已处理，继续",
                  sub: actionHint
                    ? `已完成「${actionHint}」，继续执行后续流程`
                    : "已完成人工处理，继续执行后续流程",
                  rec: true,
                },
                {
                  id: "cancel",
                  label: "暂不处理 / 跳过",
                  sub: "暂不执行该人工步骤并告知 Worker",
                },
              ]
            : actionKind === "human_action" || actionKind === "external_link"
              ? [
                  {
                    id: "completed",
                    label: "我已完成操作",
                    sub: "已按指引完成人工操作，继续执行后续步骤",
                    rec: true,
                  },
                  {
                    id: "cancel",
                    label: "取消 / 跳过",
                    sub: "暂不执行该人工步骤并告知 Worker",
                  },
                ]
              : [];
      if (kind === "decision" && actionKind === "decision" && resolvedOptions.length < 2) {
        throw new Error("At least 2 options are required for standard decision cards.");
      }
      const res = await bridge.askDecision({
        projectId: getProjectId(),
        subAgentId: getSubAgentId(),
        category: args.category,
        title: args.title,
        description: args.description,
        severity: args.severity,
        commandPreview: args.commandPreview,
        kind,
        ...(actionHint !== undefined ? { actionHint } : {}),
        actionKind,
        externalUrl: args.externalUrl,
        actionInstructions: args.actionInstructions,
        riskPreview: args.riskPreview,
        options: resolvedOptions,
      });
      return textResult(res);
    },
  );

  server.tool(
    "anna_update_checklist",
    "Update your task checklist progress live (set items, advance completed goals to 'running' or 'review', or add an unexpected hidden issue). Workers cannot mark items 'done' directly (ANNA / merge marks 'done'). Each card has `summary` = 「需求」 (set at dispatch; leave it alone) and `feedback` = 「反馈」: when an item is finished or blocked, put a concise conclusion (≤100 chars, result only, no process narration) in `feedback`; it never overwrites `summary`.",
    {
      items: z
        .array(
          z.object({
            id: z.string().min(1).optional(),
            title: z.string().min(1),
            summary: z
              .string()
              .optional()
              .describe("「需求」：卡片展开区的人类可读需求说明（严格 ≤100 字，禁止填原始 prompt）。完工结论请写 feedback，不要写在这里。"),
            feedback: z
              .string()
              .optional()
              .describe("「反馈」：完工 / 受阻时的精简结论（直说结果，严格 ≤100 字，不写过程）。只写入 feedback，不会覆盖 summary（需求）；传空串清空。"),
            status: TaskChecklistStatusSchema.optional(),
          }),
        )
        .max(30)
        .optional()
        .describe("Full list of concise one-sentence deliverable goals (max 30)."),
      updates: z
        .array(
          z.object({
            id: z.string().min(1),
            status: TaskChecklistStatusSchema.optional(),
            title: z.string().min(1).optional(),
            summary: z
              .string()
              .optional()
              .describe("「需求」说明（严格 ≤100 字）。通常无需传：不传即保留原需求；同时传 feedback 时本字段被忽略。"),
            feedback: z
              .string()
              .optional()
              .describe("「反馈」：完工 / 受阻时的精简结论（直说结果，严格 ≤100 字，不写过程）。只写入 feedback，不会覆盖 summary（需求）；传空串清空。"),
          }),
        )
        .optional()
        .describe("Targeted status/title/feedback updates by item id ('running' | 'review'; 'done' is clamped to 'review'). Put completion / blocker conclusions in `feedback`, not `summary`."),
      add: z
        .array(
          z.object({
            title: z.string().min(1),
            summary: z
              .string()
              .optional()
              .describe("「需求」：卡片展开区的人类可读需求说明（严格 ≤100 字，禁止填原始 prompt）。完工结论请写 feedback，不要写在这里。"),
            feedback: z
              .string()
              .optional()
              .describe("「反馈」：完工 / 受阻时的精简结论（直说结果，严格 ≤100 字，不写过程）。只写入 feedback，不会覆盖 summary（需求）；传空串清空。"),
            status: z.enum(["running", "review"]).optional(),
          }),
        )
        .max(30)
        .optional()
        .describe("Append a newly discovered hidden issue/deliverable goal only when needed."),
    },
    async (args) => {
      const blocked = guardTool("anna_update_checklist");
      if (blocked) return blocked;
      const res = await bridge.updateSubAgentChecklist({
        subAgentId: getSubAgentId(),
        actor: "sub_agent",
        items: args.items,
        updates: args.updates,
        add: args.add,
      });
      return textResult(res);
    },
  );

  server.tool(
    "anna_submit_handoff",
    "Submit completed work for ScopeFence validation, ResultEnvelope runtime evidence verification (git diff file match + real agent_traces verification command check), diff statistics, and Briefing V2 round card (`C-xxx`) handoff to ANNA. `summaryMd` is displayed directly to the user as the V2 round card's final unified feedback — keep it crisp and high-signal (2~5 lines of core changes & verification results; never dump raw logs). After calling this tool, wrap up and end the current CLI turn immediately.",
    {
      summaryMd: z.string().min(1),
      changedFiles: z.array(z.string()),
      verifyCommandRan: z.string().optional(),
      verifyPassed: z.boolean(),
      evidenceRefs: z.array(z.string().min(1)).max(32).optional(),
    },
    async (args) => {
      const blocked = guardTool("anna_submit_handoff");
      if (blocked) return blocked;
      const res = await bridge.submitHandoff({
        subAgentId: getSubAgentId(),
        summaryMd: args.summaryMd,
        changedFiles: args.changedFiles,
        verifyCommandRan: args.verifyCommandRan,
        verifyPassed: args.verifyPassed,
        ...(args.evidenceRefs ? { evidenceRefs: args.evidenceRefs } : {}),
      });
      return textResult(res);
    },
  );

  registerPushScratchpadTool(server, bridge, {
    source: "worker",
    sourceLabel: "Worker",
    get projectId() {
      return session.projectId;
    },
    get subAgentId() {
      return session.subAgentId;
    },
    guardTool,
  });

  registerReadThreadTool(server, bridge, {
    callerScope: "sub_agent",
    getProjectId: () => session.projectId,
    getSubAgentId: () => session.subAgentId,
    guardTool,
  });

  registerOpenVisualReviewTool(server, bridge, {
    callerScope: "sub_agent",
    getProjectId: () => session.projectId,
    getSubAgentId: () => session.subAgentId,
    guardTool,
  });

  if (flags.v2Memory) {
    registerMemoryTool(server, bridge, {
      callerScope: "sub_agent",
      getProjectId: () => session.projectId,
      getSubAgentId: () => session.subAgentId,
      guardTool,
    });
  }
}
