/**
 * Running-turn message queue & steer: conversation keys and the merged-prompt format.
 *
 * Conversation keys (contract): `anna:global`, `project:<projectId>`, `subagent:<subAgentId>`.
 * Abort-controller keys (CommandBus.activeTurns): `anna:global`, `project:<id>`, `sub_agent:<id>`.
 */
import type { AgentTraceItemDTO, ChatChannel } from "@anna/shared";

/** `AbortController.abort(reason)` used by a steer; services mark the interrupted reply with it. */
export const STEER_ABORT_REASON = "steer";

/** `AbortController.abort(reason)` used when a steer times out or is forced by a repeated promote (skips driver soft-wait). */
export const STEER_FORCE_ABORT_REASON = "steer_force";

/** Reply body persisted for a steered turn that had not streamed any text yet. */
export const STEER_INTERRUPTED_PLACEHOLDER = "(回复已被插话打断)";

/** `AbortController.abort(reason)` used when the user stops a turn (chat.abort / bot.stop / pause). */
export const USER_ABORT_REASON = "user";

/** `AbortController.abort(reason)` used when the daemon is shutting down / restarting (preserves recovery ledger). */
export const DAEMON_SHUTDOWN_ABORT_REASON = "daemon_shutdown";

/** `AbortController.abort(reason)` used when the inactivity watchdog / failure path hard-terminates a Worker. */
export const WATCHDOG_ABORT_REASON = "watchdog";

/** Reply body head persisted for a user-stopped turn that had not streamed any text yet. */
export const USER_INTERRUPTED_PLACEHOLDER = "（已中断：用户停止）";

/** Compact duration: `45s`, `3m12s`, `1h02m`. */
export function formatTurnDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  if (m < 60) return `${m}m${String(total % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}m`;
}

/** `（已中断：用户停止 · 用时 3m12s）` (no duration → {@link USER_INTERRUPTED_PLACEHOLDER}). */
export function userInterruptedHead(durationMs?: number | null): string {
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs)) return USER_INTERRUPTED_PLACEHOLDER;
  return `（已中断：用户停止 · 用时 ${formatTurnDuration(durationMs)}）`;
}

export type QueueChannel = Extract<ChatChannel, "anna" | "project" | "sub_agent">;

export interface QueueTarget {
  conversationKey: string;
  channel: QueueChannel;
  projectId: string | null;
  subAgentId: string | null;
}

export function conversationKeyFor(channel: QueueChannel, projectId?: string | null, subAgentId?: string | null): string {
  if (channel === "anna") return "anna:global";
  if (channel === "project") return `project:${projectId}`;
  return `subagent:${subAgentId}`;
}

/** Conversation key → the abort-controller key its turns register under. */
export function abortKeyOfConversation(conversationKey: string): string {
  return conversationKey.startsWith("subagent:")
    ? `sub_agent:${conversationKey.slice("subagent:".length)}`
    : conversationKey;
}

/** Abort-controller key → conversation key (null for keys that are not queueable, e.g. meetings). */
export function conversationOfAbortKey(abortKey: string): string | null {
  if (abortKey === "anna:global") return abortKey;
  if (abortKey.startsWith("project:")) return abortKey;
  if (abortKey.startsWith("sub_agent:")) return `subagent:${abortKey.slice("sub_agent:".length)}`;
  return null;
}

/** Parses a conversation key (null when malformed). */
export function parseConversationKey(
  conversationKey: string,
): { channel: QueueChannel; id: string | null } | null {
  if (conversationKey === "anna:global") return { channel: "anna", id: null };
  if (conversationKey.startsWith("project:") && conversationKey.length > "project:".length) {
    return { channel: "project", id: conversationKey.slice("project:".length) };
  }
  if (conversationKey.startsWith("subagent:") && conversationKey.length > "subagent:".length) {
    return { channel: "sub_agent", id: conversationKey.slice("subagent:".length) };
  }
  return null;
}

/**
 * Merge format for several plain queued items executed as ONE turn. Each item stays a separate,
 * numbered user input (already formatted with its own @mentions / attachments block):
 *
 *   [Queued messages] The user sent N separate messages while you were busy. Handle each one, in order:
 *
 *   <queued_message index="1" of="N">
 *   …first input…
 *   </queued_message>
 *
 *   <queued_message index="2" of="N">
 *   …second input…
 *   </queued_message>
 *
 * A single item is sent verbatim (no wrapper).
 */
export function buildMergedQueuePrompt(prompts: string[]): string {
  if (prompts.length === 1) return prompts[0]!;
  const n = prompts.length;
  const blocks = prompts.map(
    (p, i) => `<queued_message index="${i + 1}" of="${n}">\n${p}\n</queued_message>`,
  );
  return [
    `[Queued messages] The user sent ${n} separate messages while you were busy. Handle each one, in order:`,
    ...blocks,
  ].join("\n\n");
}

/** Adds `interrupted: "steer"` to a reply's meta when the turn was cut short by a steer. */
export function withSteerInterruptedMeta(
  meta: Record<string, unknown> | null,
  steered: boolean,
): Record<string, unknown> | null {
  if (!steered) return meta;
  return { ...(meta ?? {}), interrupted: "steer" };
}

export function wasSteered(signal: AbortSignal): boolean {
  return signal.aborted && (signal.reason === STEER_ABORT_REASON || signal.reason === STEER_FORCE_ABORT_REASON);
}

export function wasUserStopped(signal: AbortSignal): boolean {
  return signal.aborted && signal.reason === USER_ABORT_REASON;
}

export function wasDaemonShutdown(signal: AbortSignal): boolean {
  return signal.aborted && signal.reason === DAEMON_SHUTDOWN_ABORT_REASON;
}

type StepBucket = "read" | "command" | "edit" | "search" | "tool" | "other";

function classifyStepKey(key: string): StepBucket | null {
  if (!key) return null;
  if (/(^|\.)anna_/.test(key) || key.startsWith("mcp")) return "tool";
  if (/shell|bash|powershell|command|terminal|exec/.test(key)) return "command";
  if (/edit|write|patch|replace|create|delete|move/.test(key)) return "edit";
  if (/grep|glob|search|find|list|^ls$|fetch|web/.test(key)) return "search";
  if (/read|view|open|^cat$/.test(key)) return "read";
  return null;
}

/** Tool name first (e.g. `Read`, `shell`, ACP kinds `read` / `execute`), else the title head (`Shell: ls`). */
function bucketOf(step: Pick<AgentTraceItemDTO, "toolName" | "title">): StepBucket {
  const name = (step.toolName ?? "").trim().toLowerCase();
  const head = (step.title ?? "").split(":")[0]!.trim().toLowerCase();
  const key = name && name !== "tool" ? name : head;
  return classifyStepKey(key) ?? classifyStepKey(head) ?? "other";
}

/**
 * One-line Chinese summary of the steps a turn already executed (from its trace), e.g.
 * 「已执行 9 步：读取 4 个文件、运行 3 条命令、思考 2 次」. Only thought + tool steps count.
 */
export function summarizeExecutedSteps(steps: ReadonlyArray<Pick<AgentTraceItemDTO, "kind" | "toolName" | "title">>): string {
  const counts: Record<StepBucket, number> = { read: 0, command: 0, edit: 0, search: 0, tool: 0, other: 0 };
  let thoughts = 0;
  for (const s of steps) {
    if (s.kind === "thought") thoughts++;
    else if (s.kind === "tool") counts[bucketOf(s)]++;
  }
  const total = thoughts + Object.values(counts).reduce((a, b) => a + b, 0);
  if (total === 0) return "尚未执行任何步骤。";
  const parts = [
    counts.read ? `读取 ${counts.read} 个文件` : "",
    counts.command ? `运行 ${counts.command} 条命令` : "",
    counts.edit ? `修改 ${counts.edit} 处文件` : "",
    counts.search ? `搜索 ${counts.search} 次` : "",
    counts.tool ? `调用 ${counts.tool} 个工具` : "",
    counts.other ? `其他操作 ${counts.other} 步` : "",
    thoughts ? `思考 ${thoughts} 次` : "",
  ].filter(Boolean);
  return `已执行 ${total} 步：${parts.join("、")}。`;
}

/**
 * The reply persisted when a turn ends: steer / user-stop interruptions keep the partial text and
 * set `meta.interrupted`; with no text, a steer gets {@link STEER_INTERRUPTED_PLACEHOLDER} and a user
 * stop gets {@link USER_INTERRUPTED_PLACEHOLDER} + a one-line summary of the executed steps.
 * A normal turn without text gets `doneFallback`.
 */
export function resolveTurnReply(input: {
  text: string;
  signal: AbortSignal;
  meta: Record<string, unknown> | null | undefined;
  steps: ReadonlyArray<Pick<AgentTraceItemDTO, "kind" | "toolName" | "title">> | null | undefined;
  doneFallback: string;
  /** How long the turn ran (user stop: shown in the placeholder and stored as `meta.interruptedAfterMs`). */
  durationMs?: number;
}): { text: string; meta: Record<string, unknown> | null; interrupted: "steer" | "user" | null } {
  const meta = input.meta ?? null;
  if (wasSteered(input.signal)) {
    return {
      text: input.text || STEER_INTERRUPTED_PLACEHOLDER,
      meta: withSteerInterruptedMeta(meta, true),
      interrupted: "steer",
    };
  }
  if (wasUserStopped(input.signal)) {
    return {
      text: input.text || `${userInterruptedHead(input.durationMs)}\n${summarizeExecutedSteps(input.steps ?? [])}`,
      meta: {
        ...(meta ?? {}),
        interrupted: "user",
        ...(typeof input.durationMs === "number" ? { interruptedAfterMs: Math.max(0, Math.round(input.durationMs)) } : {}),
      },
      interrupted: "user",
    };
  }
  return { text: input.text || input.doneFallback, meta, interrupted: null };
}
