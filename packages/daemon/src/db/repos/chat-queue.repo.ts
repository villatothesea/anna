import {
  clampSidechatContext,
  type ChatAttachmentDTO,
  type ChatDeliveryMode,
  type ChatQueueItemDTO,
  type ChatRoutedFrom,
  type PluginSidechatContext,
} from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { safeJsonParse, uuidv7 } from "../../utils/id.ts";

interface ChatQueueRow {
  id: string;
  conversation_key: string;
  channel: "anna" | "project" | "sub_agent";
  project_id: string | null;
  sub_agent_id: string | null;
  text: string;
  attachments_json: string | null;
  mentions_json: string | null;
  sidechat_context_json: string | null;
  mode: ChatDeliveryMode;
  routed_from: ChatRoutedFrom | null;
  ord: number;
  created_at: number;
}

export interface EnqueueChatInput {
  conversationKey: string;
  channel: "anna" | "project" | "sub_agent";
  projectId: string | null;
  subAgentId: string | null;
  text: string;
  attachments?: ChatAttachmentDTO[];
  mentions?: string[];
  sidechatContext?: PluginSidechatContext;
  mode: ChatDeliveryMode;
  routedFrom?: ChatRoutedFrom | null;
  /** Places a `mode: "queue"` item into the high-priority head band (`ord < 0`, FIFO among prioritized items) ahead of plain queued items. */
  prioritize?: boolean;
}

/**
 * Negative `ord` band reserved for deferred-steer / promoted-while-replying queue items.
 * Strictly ahead of plain queued items (`ord >= 1`) while preserving FIFO order among multiple prioritized items.
 */
const PRIORITY_ORD_BASE = -1_000_000_000;

export interface EnqueueAutoWakePayload {
  channel?: "anna" | "project" | "sub_agent";
  projectId?: string | null;
  subAgentId?: string | null;
  text: string;
  /** Optional custom merge combiner when an unconsumed `subagent_autowake` queue row already exists. */
  mergeText?: (existingText: string, incomingText: string) => string;
}

/**
 * Execution priority order:
 * 0. Steer items (`mode = 'steer'`), FIFO by ord/created_at.
 * 1. Human-authored queued messages (`routed_from IS NULL` or direct/briefing follow-up), FIFO.
 * 2. Background automated items (e.g. `subagent_autowake`, recovery callbacks), FIFO.
 */
const ORDER_BY = `ORDER BY
  CASE
    WHEN mode = 'steer' THEN 0
    WHEN routed_from IS NULL OR routed_from IN ('anna_console_direct', 'anna_briefing_followup') THEN 1
    ELSE 2
  END ASC,
  ord ASC,
  created_at ASC`;

function inferChannelFromConversationKey(conversationKey: string): "anna" | "project" | "sub_agent" {
  if (conversationKey === "anna:global") return "anna";
  if (conversationKey.startsWith("project:")) return "project";
  if (conversationKey.startsWith("subagent:")) return "sub_agent";
  return "anna";
}

function defaultMergeAutoWakeText(existingText: string, incomingText: string): string {
  const prev = existingText.trim();
  const next = incomingText.trim();
  if (!next) return prev;
  if (!prev) return next;
  if (prev === next) return prev;
  return `${prev}\n\n---\n\n${next}`;
}

export function isHumanQueuedPriority(item: Pick<ChatQueueItemDTO, "routedFrom">): boolean {
  return (
    item.routedFrom == null ||
    item.routedFrom === "anna_console_direct" ||
    item.routedFrom === "anna_briefing_followup"
  );
}

/**
 * Only human-authored queued messages are visible in the Composer's user-facing queue strip.
 * Internal system callbacks (`subagent_autowake`, `schedule_trigger`, `decision_resolved`,
 * `project_dispatch_callback`, `network_recovery`, `restart_recovery`) stay in `chat_queue`
 * for reliable background execution but are hidden from the user queue bar and protected
 * from accidental user cancel/edit/promote operations.
 */
export function isUserVisibleQueueItem(item: Pick<ChatQueueItemDTO, "routedFrom">): boolean {
  return isHumanQueuedPriority(item);
}

export function filterUserVisibleQueueItems(items: ChatQueueItemDTO[]): ChatQueueItemDTO[] {
  return items.filter(isUserVisibleQueueItem);
}

export function filterUserVisibleQueues(
  queues: Record<string, ChatQueueItemDTO[]>,
): Record<string, ChatQueueItemDTO[]> {
  const out: Record<string, ChatQueueItemDTO[]> = {};
  for (const [convKey, items] of Object.entries(queues)) {
    const visible = filterUserVisibleQueueItems(items);
    if (visible.length > 0) {
      out[convKey] = visible;
    }
  }
  return out;
}

/** Persistent per-conversation queue of messages waiting for a running turn (`chat_queue`). */
export class ChatQueueRepo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  private map(row: ChatQueueRow): ChatQueueItemDTO {
    const attachments = safeJsonParse<ChatAttachmentDTO[]>(row.attachments_json, []);
    const mentions = safeJsonParse<string[]>(row.mentions_json, []);
    const rawSidechat = safeJsonParse<PluginSidechatContext | null>(row.sidechat_context_json, null);
    const sidechatContext =
      rawSidechat && typeof rawSidechat === "object" && typeof rawSidechat.pluginId === "string" && rawSidechat.pluginId.trim()
        ? clampSidechatContext(rawSidechat)
        : undefined;
    return {
      id: row.id,
      conversationKey: row.conversation_key,
      channel: row.channel,
      projectId: row.project_id,
      subAgentId: row.sub_agent_id,
      text: row.text,
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(mentions.length > 0 ? { mentions } : {}),
      ...(sidechatContext ? { sidechatContext } : {}),
      mode: row.mode,
      ...(row.mode === "queue" && row.ord < 0 ? { prioritized: true } : {}),
      routedFrom: row.routed_from ?? null,
      createdAt: row.created_at,
    };
  }

  private nextOrd(): number {
    const r = this.sqlite.db.query("SELECT COALESCE(MAX(ord), 0) AS m FROM chat_queue").get() as { m: number };
    return Math.max(0, r.m) + 1;
  }

  private nextPriorityOrd(conversationKey: string): number {
    const r = this.sqlite.db
      .query("SELECT MAX(ord) AS m FROM chat_queue WHERE conversation_key = ? AND ord < 0")
      .get(conversationKey) as { m: number | null };
    return r.m === null ? PRIORITY_ORD_BASE : r.m + 1;
  }

  public enqueue(input: EnqueueChatInput): ChatQueueItemDTO {
    const id = uuidv7("cq");
    const ord = input.prioritize ? this.nextPriorityOrd(input.conversationKey) : this.nextOrd();
    const clampedSidechat = input.sidechatContext
      ? clampSidechatContext(input.sidechatContext)
      : null;
    this.sqlite.db
      .query(
        `INSERT INTO chat_queue (
           id, conversation_key, channel, project_id, sub_agent_id, text,
           attachments_json, mentions_json, sidechat_context_json, mode, routed_from, ord, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.conversationKey,
        input.channel,
        input.projectId,
        input.subAgentId,
        input.text,
        input.attachments && input.attachments.length > 0 ? JSON.stringify(input.attachments) : null,
        input.mentions && input.mentions.length > 0 ? JSON.stringify(input.mentions) : null,
        clampedSidechat ? JSON.stringify(clampedSidechat) : null,
        input.mode,
        input.routedFrom ?? null,
        ord,
        Date.now(),
      );
    return this.getById(id)!;
  }

  /**
   * Atomically enqueues a `mode = 'queue', routed_from = 'subagent_autowake'` item for `conversationKey`
   * (defaulting to `"anna:global"` semantics) or merges it into an already-pending unconsumed
   * `subagent_autowake` queue row inside a single SQLite transaction.
   *
   * Never creates a `steer` item and never interrupts a busy session.
   */
  public enqueueOrMergeAutoWake(
    conversationKey: string,
    payload: string | EnqueueAutoWakePayload,
  ): { item: ChatQueueItemDTO; merged: boolean } {
    const opts: EnqueueAutoWakePayload =
      typeof payload === "string" ? { text: payload } : payload;
    const channel = opts.channel ?? inferChannelFromConversationKey(conversationKey);
    const incomingText = opts.text.trim();

    return this.sqlite.transaction(() => {
      const existing = this.sqlite.db
        .query(
          `SELECT * FROM chat_queue
           WHERE conversation_key = ?
             AND routed_from = 'subagent_autowake'
             AND mode = 'queue'
           ORDER BY ord ASC, created_at ASC
           LIMIT 1`,
        )
        .get(conversationKey) as ChatQueueRow | null;

      if (existing) {
        const mergedText = opts.mergeText
          ? opts.mergeText(existing.text, incomingText)
          : defaultMergeAutoWakeText(existing.text, incomingText);
        this.sqlite.db
          .query("UPDATE chat_queue SET text = ? WHERE id = ?")
          .run(mergedText, existing.id);
        return { item: this.getById(existing.id)!, merged: true };
      }

      const id = uuidv7("cq");
      this.sqlite.db
        .query(
          `INSERT INTO chat_queue (
             id, conversation_key, channel, project_id, sub_agent_id, text,
             attachments_json, mentions_json, mode, routed_from, ord, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 'queue', 'subagent_autowake', ?, ?)`,
        )
        .run(
          id,
          conversationKey,
          channel,
          opts.projectId ?? null,
          opts.subAgentId ?? null,
          incomingText,
          this.nextOrd(),
          Date.now(),
        );
      return { item: this.getById(id)!, merged: false };
    });
  }

  /**
   * Atomically pops and returns the next highest-priority pending item for `conversationKey`:
   * `steer` first, then human queued messages, then background `subagent_autowake` items.
   */
  public popNext(conversationKey: string): ChatQueueItemDTO | null {
    return this.sqlite.transaction(() => {
      const row = this.sqlite.db
        .query(`SELECT * FROM chat_queue WHERE conversation_key = ? ${ORDER_BY} LIMIT 1`)
        .get(conversationKey) as ChatQueueRow | null;
      if (!row) return null;
      this.sqlite.db.query("DELETE FROM chat_queue WHERE id = ?").run(row.id);
      return this.map(row);
    });
  }

  public getById(id: string): ChatQueueItemDTO | null {
    const row = this.sqlite.db.query("SELECT * FROM chat_queue WHERE id = ?").get(id) as ChatQueueRow | null;
    return row ? this.map(row) : null;
  }

  /** Pending items of one conversation, in execution order. */
  public list(conversationKey: string): ChatQueueItemDTO[] {
    const rows = this.sqlite.db
      .query(`SELECT * FROM chat_queue WHERE conversation_key = ? ${ORDER_BY}`)
      .all(conversationKey) as ChatQueueRow[];
    return rows.map((r) => this.map(r));
  }

  public count(conversationKey: string): number {
    const r = this.sqlite.db
      .query("SELECT COUNT(*) AS c FROM chat_queue WHERE conversation_key = ?")
      .get(conversationKey) as { c: number };
    return r.c;
  }

  /** All non-empty queues, keyed by conversation. */
  public listAll(): Record<string, ChatQueueItemDTO[]> {
    const rows = this.sqlite.db
      .query(`SELECT * FROM chat_queue ${ORDER_BY}`)
      .all() as ChatQueueRow[];
    const out: Record<string, ChatQueueItemDTO[]> = {};
    for (const row of rows) {
      (out[row.conversation_key] ??= []).push(this.map(row));
    }
    return out;
  }

  public delete(id: string): boolean {
    return this.sqlite.db.query("DELETE FROM chat_queue WHERE id = ?").run(id).changes > 0;
  }

  public deleteByConversation(conversationKey: string): number {
    return this.sqlite.db.query("DELETE FROM chat_queue WHERE conversation_key = ?").run(conversationKey).changes;
  }

  /**
   * Turns an item into a steer: it moves after the existing steers, before every plain item.
   * An item that already is a steer keeps its place.
   */
  public promote(id: string): ChatQueueItemDTO | null {
    const res = this.sqlite.db
      .query("UPDATE chat_queue SET ord = CASE WHEN mode = 'steer' THEN ord ELSE ? END, mode = 'steer' WHERE id = ?")
      .run(this.nextOrd(), id);
    return res.changes > 0 ? this.getById(id) : null;
  }

  /**
   * Non-interrupting promote while the active turn is already replying: keeps `mode = 'queue'`
   * and moves the item into the high-priority head band (`ord < 0`, FIFO among prioritized items)
   * so it executes first as soon as the current reply finishes naturally.
   */
  public promoteToQueueHead(id: string): ChatQueueItemDTO | null {
    const row = this.sqlite.db
      .query("SELECT conversation_key, ord FROM chat_queue WHERE id = ?")
      .get(id) as { conversation_key: string; ord: number } | null;
    if (!row) return null;
    const nextOrd = row.ord < 0 ? row.ord : this.nextPriorityOrd(row.conversation_key);
    const res = this.sqlite.db
      .query("UPDATE chat_queue SET ord = ?, mode = 'queue' WHERE id = ?")
      .run(nextOrd, id);
    return res.changes > 0 ? this.getById(id) : null;
  }

  /** Returns true when a queued row sits in the high-priority deferred-steer head band (`ord < 0`). */
  public isPrioritized(id: string): boolean {
    const row = this.sqlite.db
      .query("SELECT ord FROM chat_queue WHERE id = ?")
      .get(id) as { ord: number } | null;
    return row !== null && row.ord < 0;
  }

  /**
   * Updates the text (and optionally attachments) of a still-queued item in place without changing its order/mode.
   * When `attachments` is omitted, existing attachments are preserved.
   */
  public update(
    id: string,
    input: { text: string; attachments?: ChatAttachmentDTO[] },
  ): ChatQueueItemDTO | null {
    const res =
      input.attachments === undefined
        ? this.sqlite.db
            .query("UPDATE chat_queue SET text = ? WHERE id = ?")
            .run(input.text, id)
        : this.sqlite.db
            .query("UPDATE chat_queue SET text = ?, attachments_json = ? WHERE id = ?")
            .run(
              input.text,
              input.attachments.length > 0 ? JSON.stringify(input.attachments) : null,
              id,
            );
    return res.changes > 0 ? this.getById(id) : null;
  }
}
