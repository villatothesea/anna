import type { CliDriverId } from "./domain.ts";

/**
 * Ephemeral `/side` floating drawer pure-chat protocol (`sideThread.*`).
 *
 * Intentionally distinct from right-pane plugin `PluginSidechatContext` and `plugin.agent.*`:
 * - Lives purely in daemon memory (burn-after-reading: closed = destroyed, never written to main chat DB).
 * - Decoupled from main conversation `chat_queue` and `anna:global` serial execution locks.
 * - Supports multiple parallel side threads (`#1`, `#2`, ...) attached to any `parentConversationKey`.
 */

export type SideThreadStatus = "idle" | "streaming" | "error";

export type SideMessageRole = "user" | "assistant";

export interface SideMessageDTO {
  id: string;
  role: SideMessageRole;
  text: string;
  /** Optional selected snippet quoted from the parent conversation for this turn. */
  quoteText?: string;
  /** True when a read-only summary of recent parent conversation turns was attached. */
  includedParentContext?: boolean;
  /** True when the assistant turn failed with an error message. */
  error?: boolean;
  /** True when the assistant turn was cancelled mid-stream (partial output preserved if any). */
  aborted?: boolean;
  createdAt: number;
}

export interface SideThreadDTO {
  id: string;
  /** Parent main conversation key (e.g. `anna:global`, `project:<id>`, `subagent:<id>`). */
  parentConversationKey: string;
  /** Smallest available 1-based slot index within the parent conversation (`#1`, `#2`, ...). */
  slotIndex: number;
  title: string;
  status: SideThreadStatus;
  /** In-flight streaming turn id when `status === "streaming"`, otherwise `null`. */
  activeTurnId: string | null;
  /** Last error message when `status === "error"`, otherwise `null`. */
  lastError: string | null;
  /** Effective CLI driver bound to this ephemeral side thread. */
  cliDriver: CliDriverId;
  /** Effective model id bound to this ephemeral side thread (if configured). */
  modelId: string | null;
  messages: SideMessageDTO[];
  createdAt: number;
  updatedAt: number;
}

export interface SideParentContextItem {
  senderName: string;
  senderKind: string;
  contentMd: string;
}

export const SIDE_THREAD_LIMITS = {
  maxThreadsPerParent: 8,
  maxTotalThreads: 32,
  maxMessagesPerThread: 80,
  maxTitleChars: 80,
  maxAutoTitleChars: 32,
  maxPromptChars: 16_000,
  maxQuoteChars: 4_000,
  defaultParentContextMessages: 6,
  maxParentContextMessages: 8,
  maxParentMessageChars: 800,
  maxParentContextTotalChars: 4_800,
  maxConversationKeyChars: 160,
} as const;

export function clampSideText(raw: string | undefined | null, maxChars: number): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return trimmed.length <= maxChars ? trimmed : `${trimmed.slice(0, Math.max(1, maxChars - 1))}…`;
}

export function deriveSideThreadAutoTitle(text: string, fallback: string): string {
  const firstLine = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return fallback;
  return clampSideText(firstLine, SIDE_THREAD_LIMITS.maxAutoTitleChars);
}

/**
 * Formats recent read-only parent conversation turns into a bounded reference block
 * for an ephemeral `/side` Q&A turn.
 */
export function formatSideParentContextBlock(items: readonly SideParentContextItem[]): string {
  if (!items || items.length === 0) return "";
  const lines: string[] = [];
  let total = 0;
  const maxTotal = SIDE_THREAD_LIMITS.maxParentContextTotalChars;
  for (const item of items) {
    const body = clampSideText(item.contentMd, SIDE_THREAD_LIMITS.maxParentMessageChars);
    if (!body) continue;
    const speaker = item.senderName?.trim() || item.senderKind || "unknown";
    const line = `- [${speaker}]: ${body.replace(/\r?\n/g, " ")}`;
    if (total + line.length > maxTotal && lines.length > 0) {
      break;
    }
    lines.push(line);
    total += line.length + 1;
  }
  if (lines.length === 0) return "";
  return [
    `<parent_conversation_context readonly="true">`,
    ...lines,
    `</parent_conversation_context>`,
  ].join("\n");
}

/**
 * Assembles the final prompt for an ephemeral `/side` turn, placing optional read-only
 * parent context and user-quoted selection ahead of the user's question.
 */
export function buildSideThreadTurnPrompt(input: {
  text: string;
  quoteText?: string;
  parentContextBlock?: string;
}): string {
  const parts: string[] = [];
  const ctx = input.parentContextBlock?.trim();
  if (ctx) parts.push(ctx);
  const quote = clampSideText(input.quoteText, SIDE_THREAD_LIMITS.maxQuoteChars);
  if (quote) {
    parts.push(`<quoted_text>\n${quote}\n</quoted_text>`);
  }
  parts.push(clampSideText(input.text, SIDE_THREAD_LIMITS.maxPromptChars));
  return parts.join("\n\n");
}
