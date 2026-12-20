import type {
  AnnaEventPayloadMap,
  AnnaServerEvent,
  AnnaServerEventType,
} from "@anna/shared";
import type { AnnaSqlite } from "./sqlite.ts";
import { safeJsonParse } from "../utils/id.ts";

export interface JournalWriteInput<T extends AnnaServerEventType> {
  type: T;
  projectId?: string;
  subAgentId?: string;
  meetingId?: string;
  payload: AnnaEventPayloadMap[T];
}

export type EventListener = (event: AnnaServerEvent) => void;

const MAX_RETAINED_EVENTS = 500;
const INLINE_DATA_URL_RE = /^data:image\/[^;]+;base64,/i;

function sanitizeJournalValue(val: unknown): unknown {
  if (typeof val === "string") {
    if (val.length > 256 && INLINE_DATA_URL_RE.test(val)) {
      return undefined;
    }
    return val;
  }
  if (Array.isArray(val)) {
    return val.map((item) => sanitizeJournalValue(item));
  }
  if (val && typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (k === "dataUrl" && typeof v === "string" && INLINE_DATA_URL_RE.test(v)) {
        continue;
      }
      const sanitized = sanitizeJournalValue(v);
      if (sanitized !== undefined) {
        out[k] = sanitized;
      }
    }
    return out;
  }
  return val;
}

interface EventJournalRow {
  seq_id: number;
  event_type: string;
  project_id: string | null;
  sub_agent_id: string | null;
  meeting_id: string | null;
  payload_json: string;
  created_at: number;
}

export class EventJournal {
  private readonly sqlite: AnnaSqlite;
  private readonly listeners = new Set<EventListener>();
  private writeCounter = 0;
  /** In-memory cache of latest persisted `seq_id` so `emitTransient()` executes 0 SQL. */
  private cachedLatestSeqId: number | null = null;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  public subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Append a persistent event inside the current (or standalone) SQLite transaction
   * and immediately emit it to live subscribers.
   */
  public append<T extends AnnaServerEventType>(
    input: JournalWriteInput<T>,
    deferBroadcast = false,
  ): AnnaServerEvent<T> {
    const now = Date.now();
    const persistedPayload = sanitizeJournalValue(input.payload);
    const res = this.sqlite.db
      .query(
        `INSERT INTO event_journal (event_type, project_id, sub_agent_id, meeting_id, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.type,
        input.projectId ?? null,
        input.subAgentId ?? null,
        input.meetingId ?? null,
        JSON.stringify(persistedPayload),
        now,
      );

    const seqId = Number(res.lastInsertRowid);
    this.cachedLatestSeqId = Math.max(this.cachedLatestSeqId ?? 0, seqId);
    const event = {
      seqId,
      ts: now,
      type: input.type,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.subAgentId ? { subAgentId: input.subAgentId } : {}),
      ...(input.meetingId ? { meetingId: input.meetingId } : {}),
      payload: input.payload,
    } as AnnaServerEvent<T>;

    this.writeCounter++;
    if (this.writeCounter % 100 === 0) {
      this.trimOldEvents(seqId);
    }

    if (!deferBroadcast) {
      this.broadcast(event as unknown as AnnaServerEvent);
    }
    return event;
  }

  /**
   * Emit a transient event (e.g. chat.delta, subagent.log) without persisting to event_journal.
   */
  public emitTransient<T extends AnnaServerEventType>(input: JournalWriteInput<T>): AnnaServerEvent<T> {
    const event = {
      seqId: this.getLatestSeqId(),
      transient: true,
      ts: Date.now(),
      type: input.type,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.subAgentId ? { subAgentId: input.subAgentId } : {}),
      ...(input.meetingId ? { meetingId: input.meetingId } : {}),
      payload: input.payload,
    } as AnnaServerEvent<T>;
    this.broadcast(event as unknown as AnnaServerEvent);
    return event;
  }

  public broadcast(event: AnnaServerEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  public getLatestSeqId(): number {
    if (this.cachedLatestSeqId !== null) {
      return this.cachedLatestSeqId;
    }
    const row = this.sqlite.db
      .query("SELECT COALESCE(MAX(seq_id), 0) as seq FROM event_journal")
      .get() as { seq: number };
    this.cachedLatestSeqId = Number(row.seq ?? 0);
    return this.cachedLatestSeqId;
  }

  /** Invalidates the cached latest sequence id (used only after out-of-band DB mutations in tests). */
  public invalidateSeqCache(): void {
    this.cachedLatestSeqId = null;
  }

  public getMinSeqId(): number {
    const row = this.sqlite.db
      .query("SELECT COALESCE(MIN(seq_id), 0) as seq FROM event_journal")
      .get() as { seq: number };
    return row.seq;
  }

  public canReplayFrom(lastSeqId: number): boolean {
    if (lastSeqId <= 0) return false;
    const latest = this.getLatestSeqId();
    if (lastSeqId > latest) return false;
    const minSeq = this.getMinSeqId();
    if (minSeq === 0) return true;
    return lastSeqId >= minSeq - 1;
  }

  public getEventsSince(lastSeqId: number, limit = 5000): AnnaServerEvent[] {
    const rows = this.sqlite.db
      .query(
        `SELECT seq_id, event_type, project_id, sub_agent_id, meeting_id, payload_json, created_at
         FROM event_journal
         WHERE seq_id > ?
         ORDER BY seq_id ASC
         LIMIT ?`,
      )
      .all(lastSeqId, limit) as EventJournalRow[];

    return rows.map((row) => ({
      seqId: row.seq_id,
      ts: row.created_at,
      type: row.event_type as AnnaServerEventType,
      ...(row.project_id ? { projectId: row.project_id } : {}),
      ...(row.sub_agent_id ? { subAgentId: row.sub_agent_id } : {}),
      ...(row.meeting_id ? { meetingId: row.meeting_id } : {}),
      payload: safeJsonParse(row.payload_json, {}),
    })) as AnnaServerEvent[];
  }

  public trimToRetention(): void {
    const latest = this.getLatestSeqId();
    if (latest > 0) {
      this.trimOldEvents(latest);
    }
  }

  private trimOldEvents(latestSeqId: number): void {
    const cutoff = latestSeqId - MAX_RETAINED_EVENTS;
    if (cutoff > 0) {
      this.sqlite.db.query("DELETE FROM event_journal WHERE seq_id < ?").run(cutoff);
    }
  }
}
