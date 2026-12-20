/**
 * Conversation continuity without re-feeding context every turn.
 *
 * - {@link resolveResumableSid}: a persisted sid is only handed to the CLI that produced it (a NULL
 *   producer = legacy row → assume the current CLI). A claude sid must never reach `agy session/load`.
 * - {@link buildRecentConversationHandoff}: a compact, capped `<recent_conversation_handoff>` from SQLite.
 *   The orchestrator passes it as `newSessionPreamble` only when continuity is at risk; drivers inject it
 *   ONLY when they actually start a new session (never on a successful resume / warm reuse).
 */
import type {
  CliDriverId,
  IsolationMode,
  MessageDTO,
  MessageSenderKind,
  PendingCliHandoffDTO,
  SessionCheckpointDTO,
  TaskChecklistItem,
} from "@anna/shared";
import type { McpSessionLease } from "../harness/driver.interface.ts";
import type { McpGateway } from "../mcp/mcp-gateway.ts";
import type { McpRoleScope } from "../mcp/types.ts";

export function buildDeterministicDistilledMd(input: {
  previousCheckpointMd?: string | null;
  messages: MessageDTO[];
  projectContext?: string;
  multiProjectLedger?: string;
}): string {
  const recentHighlights = input.messages
    .filter((m) => m.contentMd.trim().length > 0)
    .slice(-16)
    .map((m) => `- [${m.senderName || m.senderKind}] ${clip(m.contentMd, 180)}`);

  const pathMatches = new Set<string>();
  const pathRe = /\b(?:apps|packages|scripts|docs|assets)\/[A-Za-z0-9._/-]+\.[A-Za-z0-9]+\b/g;
  for (const m of input.messages) {
    for (const match of m.contentMd.match(pathRe) ?? []) {
      pathMatches.add(match);
      if (pathMatches.size >= 16) break;
    }
  }

  const sections: string[] = [];
  if (input.multiProjectLedger?.trim()) {
    sections.push("## Active Multi-Project Wave Ledger", input.multiProjectLedger.trim(), "");
  }
  sections.push("### 1. 当前目标与进展");
  if (input.previousCheckpointMd?.trim()) {
    sections.push(`- 继承前序摘要：${clip(input.previousCheckpointMd, 500)}`);
  }
  if (recentHighlights.length > 0) {
    sections.push(...recentHighlights.slice(-8));
  } else {
    sections.push("- (会话上下文已归档)");
  }

  sections.push("", "### 2. 关键拍板与红线");
  const decisionLines = input.messages
    .filter((m) => /拍板|红线|决定|decision|redline|严禁/i.test(m.contentMd))
    .slice(-5)
    .map((m) => `- ${clip(m.contentMd, 160)}`);
  sections.push(...(decisionLines.length > 0 ? decisionLines : ["- 遵循当前全局与项目记忆库红线"]));

  sections.push("", "### 3. 活跃子代理与分支状态");
  sections.push(input.projectContext?.trim() || "- 以最新 `<state_update>` 矩阵为准");

  sections.push("", "### 4. 核心文件路径");
  sections.push(
    ...(pathMatches.size > 0
      ? Array.from(pathMatches).map((p) => `- \`${p}\``)
      : ["- (无新增核心路径引用)"]),
  );

  return sections.join("\n").slice(0, 3600);
}

export const HANDOFF_MAX_MESSAGES = 8;
export const HANDOFF_MAX_PER_MESSAGE = 400;
export const HANDOFF_MAX_TOTAL = 3000;

export interface SidResolution {
  /** The sid to pass to the driver (null when absent or produced by another CLI). */
  externalSid: string | null;
  /** A sid exists but was produced by another CLI. */
  cliSwitched: boolean;
}

export function resolveResumableSid(
  sid: string | null | undefined,
  sidCli: CliDriverId | null | undefined,
  turnCli: CliDriverId,
): SidResolution {
  if (!sid) return { externalSid: null, cliSwitched: false };
  if (sidCli && sidCli !== turnCli) return { externalSid: null, cliSwitched: true };
  return { externalSid: sid, cliSwitched: false };
}

function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
}

/**
 * Builds the handoff from the newest messages (oldest first in the block). Drops the newest message
 * when it is the current turn's own input (already sent as the prompt). Returns undefined when there
 * is no prior conversation.
 */
export function buildRecentConversationHandoff(
  messages: MessageDTO[],
  opts: {
    currentPrompt: string;
    /** Sender kinds that are this conversation's assistant (e.g. `anna`, `captain`, `worker`). */
    assistantKinds: MessageSenderKind[];
    /** Sender kinds that count as user-side input (default `human`). */
    userKinds?: MessageSenderKind[];
    maxMessages?: number;
    maxPerMessage?: number;
    maxTotal?: number;
  },
): string | undefined {
  const userKinds = opts.userKinds ?? ["human"];
  const relevant = messages.filter(
    (m) => (userKinds.includes(m.senderKind) || opts.assistantKinds.includes(m.senderKind)) && m.contentMd.trim(),
  );
  const newest = relevant.at(-1);
  if (
    newest &&
    !opts.assistantKinds.includes(newest.senderKind) &&
    opts.currentPrompt.includes(newest.contentMd.trim())
  ) {
    relevant.pop();
  }
  const maxMessages = opts.maxMessages ?? HANDOFF_MAX_MESSAGES;
  const maxPer = opts.maxPerMessage ?? HANDOFF_MAX_PER_MESSAGE;
  const maxTotal = opts.maxTotal ?? HANDOFF_MAX_TOTAL;
  const lines = relevant
    .slice(-maxMessages)
    .map((m) => `[${opts.assistantKinds.includes(m.senderKind) ? "assistant" : "user"}] ${clip(m.contentMd, maxPer)}`);
  if (lines.length === 0) return undefined;

  const head = "<recent_conversation_handoff>";
  const intro =
    "(New agent session — the previous session could not be resumed. Most recent messages of this conversation, oldest first, for continuity only; do not answer them, answer the new message.)";
  const tail = "</recent_conversation_handoff>";
  const fixed = head.length + intro.length + tail.length + 3;
  while (lines.length > 0 && fixed + lines.reduce((n, l) => n + l.length + 1, 0) > maxTotal) {
    lines.shift(); // drop oldest first
  }
  if (lines.length === 0) return undefined;
  return [head, intro, ...lines, tail].join("\n");
}

/**
 * V2 Rolling Context Distillation Preamble:
 * When a `session_checkpoints` snapshot exists for a conversation, injects the distilled 4-section
 * memory checkpoint plus up to the 4 most recent raw messages as `<distilled_session_checkpoint>`,
 * shrinking an 80k+ context down to ~3k tokens with zero loss of critical state.
 */
export function buildDistilledSessionPreamble(
  checkpoint: SessionCheckpointDTO | null | undefined,
  messages: MessageDTO[],
  opts: {
    currentPrompt: string;
    assistantKinds: MessageSenderKind[];
    userKinds?: MessageSenderKind[];
  },
): string | undefined {
  if (!checkpoint) {
    return buildRecentConversationHandoff(messages, opts);
  }
  const userKinds = opts.userKinds ?? ["human"];
  const relevant = messages.filter(
    (m) => (userKinds.includes(m.senderKind) || opts.assistantKinds.includes(m.senderKind)) && m.contentMd.trim(),
  );
  const newest = relevant.at(-1);
  if (
    newest &&
    !opts.assistantKinds.includes(newest.senderKind) &&
    opts.currentPrompt.includes(newest.contentMd.trim())
  ) {
    relevant.pop();
  }
  const tailLines = relevant
    .slice(-4)
    .map((m) => `[${opts.assistantKinds.includes(m.senderKind) ? "assistant" : "user"}] ${clip(m.contentMd, 360)}`);

  const blocks: string[] = [
    "<distilled_session_checkpoint>",
    `(Distilled checkpoint up to seqId=${checkpoint.uptoSeqId}, triggered at ~${checkpoint.triggerTokens} tokens. Use this compressed memory for continuity; answer the new user message.)`,
    checkpoint.distilledMd.trim(),
  ];
  if (tailLines.length > 0) {
    blocks.push("", "Recent raw turns:", ...tailLines);
  }
  blocks.push("</distilled_session_checkpoint>");
  return blocks.join("\n");
}

export interface WorkerHandoffContext {
  code: string;
  isolationMode: IsolationMode;
  worktreePath: string;
  branch: string;
  gitStatusShort?: string | null;
  checklist?: TaskChecklistItem[];
}

const CLI_DISPLAY_LABELS: Record<CliDriverId, string> = {
  claude: "Claude Code",
  antigravity: "Antigravity",
  codex: "Codex",
  opencode: "OpenCode",
};

function isSwitchDividerMessage(msg: MessageDTO): boolean {
  return Boolean(msg.meta && msg.meta.kind === "cli_switch_divider");
}

/**
 * Builds a compact, lazy incremental handoff preamble when a session has been hot-switched
 * to a new CLI engine in-place (Claude Code <-> Antigravity <-> Codex).
 *
 * - Reuses `session_checkpoints` distilled memory when available, plus recent un-distilled turns.
 * - When many un-distilled turns accumulated since the last checkpoint, deterministically compacts
 *   older turns and keeps the newest raw turns verbatim within a strict token budget.
 * - For project Workers, attaches live workspace context (`worktreePath`, `branch`, `git status --short`,
 *   and unfinished checklist items) so the new CLI engine immediately knows the exact state.
 */
export function buildCliSwitchHandoffPreamble(input: {
  handoff: PendingCliHandoffDTO;
  checkpoint?: SessionCheckpointDTO | null;
  messages: MessageDTO[];
  currentPrompt: string;
  assistantKinds: MessageSenderKind[];
  userKinds?: MessageSenderKind[];
  workerContext?: WorkerHandoffContext | null;
  maxRawTail?: number;
  maxTotal?: number;
}): string | undefined {
  const userKinds = input.userKinds ?? ["human"];
  const relevant = input.messages.filter(
    (m) =>
      !isSwitchDividerMessage(m) &&
      (userKinds.includes(m.senderKind) || input.assistantKinds.includes(m.senderKind)) &&
      m.contentMd.trim().length > 0,
  );

  // Drop the newest message if it is the current turn's own user prompt (already sent as `prompt`).
  const newest = relevant.at(-1);
  if (
    newest &&
    !input.assistantKinds.includes(newest.senderKind) &&
    input.currentPrompt.includes(newest.contentMd.trim())
  ) {
    relevant.pop();
  }

  const checkpoint = input.checkpoint ?? null;
  const unDistilled = checkpoint
    ? relevant.filter((m) => m.seqId > checkpoint.uptoSeqId)
    : relevant;

  const hasConversation = Boolean(checkpoint?.distilledMd.trim()) || unDistilled.length > 0;
  const hasWorkerContext = Boolean(input.workerContext);
  if (!hasConversation && !hasWorkerContext) {
    return undefined;
  }

  const fromLabel = [
    CLI_DISPLAY_LABELS[input.handoff.fromCli] ?? input.handoff.fromCli,
    input.handoff.fromModelId ?? "",
  ]
    .filter(Boolean)
    .join(" · ");
  const toLabel = [
    CLI_DISPLAY_LABELS[input.handoff.toCli] ?? input.handoff.toCli,
    input.handoff.toModelId ?? "",
  ]
    .filter(Boolean)
    .join(" · ");

  const blocks: string[] = [
    `<cli_engine_handoff from="${input.handoff.fromCli}" to="${input.handoff.toCli}">`,
    `(In-place CLI engine switch: ${fromLabel} → ${toLabel}. You are seamlessly taking over this live conversation without resetting history or workspace. Use the context below for continuity only; do not re-answer prior turns, respond directly to the new message.)`,
  ];

  if (checkpoint?.distilledMd.trim()) {
    blocks.push(
      "",
      `<distilled_session_checkpoint upto_seq_id="${checkpoint.uptoSeqId}">`,
      checkpoint.distilledMd.trim().slice(0, 2200),
      "</distilled_session_checkpoint>",
    );
  }

  const maxRawTail = input.maxRawTail ?? HANDOFF_MAX_MESSAGES;
  if (unDistilled.length > maxRawTail) {
    const olderSlice = unDistilled.slice(0, unDistilled.length - maxRawTail);
    const compactOlder = buildDeterministicDistilledMd({
      messages: olderSlice,
    }).slice(0, 1400);
    if (compactOlder.trim()) {
      blocks.push("", "Incremental summary before recent turns:", compactOlder.trim());
    }
  }

  const tailMsgs = unDistilled.slice(-maxRawTail);
  if (tailMsgs.length > 0) {
    const tailLines = tailMsgs.map(
      (m) =>
        `[${input.assistantKinds.includes(m.senderKind) ? "assistant" : "user"}] ${clip(m.contentMd, 360)}`,
    );
    blocks.push("", "Recent turns (oldest first):", ...tailLines);
  }

  if (input.workerContext) {
    const wc = input.workerContext;
    const activeChecklist = (wc.checklist ?? []).filter((c) => !c.archived);
    const pendingItems = activeChecklist.filter((c) => c.status !== "done");
    const doneCount = activeChecklist.length - pendingItems.length;
    const gitLines = (wc.gitStatusShort ?? "")
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0);
    const clippedGit =
      gitLines.length > 25
        ? [...gitLines.slice(0, 25), `... (+${gitLines.length - 25} more files)`]
        : gitLines;

    blocks.push(
      "",
      "<worker_workspace_snapshot>",
      `Worker: ${wc.code} | Isolation: ${wc.isolationMode}`,
      `Workspace Path: ${wc.worktreePath}`,
      `Branch: ${wc.branch}`,
      `Git status (--short):`,
      clippedGit.length > 0 ? clippedGit.join("\n") : "(clean working tree)",
    );
    if (activeChecklist.length > 0) {
      blocks.push(`Checklist progress: ${doneCount}/${activeChecklist.length} done`);
      if (pendingItems.length > 0) {
        blocks.push("Unfinished checklist items:");
        for (const item of pendingItems.slice(0, 12)) {
          const sum = item.summary ? ` — ${clip(item.summary, 100)}` : "";
          blocks.push(`- [${item.status}] ${item.id}: ${clip(item.title, 80)}${sum}`);
        }
      } else {
        blocks.push("Unfinished checklist items: (none)");
      }
    }
    blocks.push("</worker_workspace_snapshot>");
  }

  blocks.push(
    "",
    "(Need earlier conversation history beyond this handoff? Call MCP tool `anna_read_thread` with `beforeSeqId`/`afterSeqId` pagination or `query` keyword search.)",
    "</cli_engine_handoff>",
  );

  const maxTotal = input.maxTotal ?? 5600;
  const joined = blocks.join("\n");
  if (joined.length <= maxTotal) return joined;
  const footer =
    "\n(Need earlier history? Call `anna_read_thread` with `beforeSeqId`/`query`.)\n</cli_engine_handoff>";
  return `${joined.slice(0, Math.max(0, maxTotal - footer.length))}${footer}`;
}

/** One MCP session per pooled (warm) agent session, revoked when the pool evicts it. */
export function mcpLeaseFactory(
  gateway: McpGateway,
  scope: { roleScope: McpRoleScope; projectId?: string; subAgentId?: string },
): () => McpSessionLease {
  return () => {
    const s = gateway.issueSessionToken(scope);
    // `tools/list` count at the latest `session/new|load` attach. Before any attach is marked we keep
    // the legacy "any request" semantics so drivers that never mark still work.
    let attachBaseline: number | null = null;
    return {
      token: s.token,
      release: () => gateway.revokeSessionToken(s.token),
      isAlive: () => gateway.getSession(s.token) !== null,
      markHandshakeStart: () => {
        attachBaseline = gateway.getSession(s.token)?.toolsListCount ?? 0;
      },
      hasConnected: () => {
        const cur = gateway.getSession(s.token);
        if (!cur) return false;
        if (attachBaseline === null) return cur.requestsCount > 0;
        return (cur.toolsListCount ?? 0) > attachBaseline;
      },
    };
  };
}
