import {
  CALENDAR_NOTES_MD_MAX_LENGTH,
  CALENDAR_TODOS_MAX_ITEMS,
  type CalendarEventDTO,
  type CalendarTodoItemDTO,
} from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { uuidv7 } from "../../utils/id.ts";

interface CalendarEventRow {
  id: string;
  date: string;
  time: string;
  title: string;
  color: string | null;
  tag: string | null;
  bot_id: string | null;
  done: number;
  end_date: string | null;
  end_time: string | null;
  all_day: number | null;
  notes_md?: string | null;
  todos_json?: string | null;
  created_at: number;
  updated_at: number;
}

export interface CalendarEventInput {
  id?: string;
  date: string;
  time?: string;
  title: string;
  color?: string | null;
  tag?: string | null;
  botId?: string | null;
  done?: boolean;
  endDate?: string | null;
  endTime?: string | null;
  allDay?: boolean;
  notesMd?: string | null;
  todos?: CalendarTodoItemDTO[] | null;
}

/** Partial edit; `null` clears an optional column. */
export interface CalendarEventPatch {
  date?: string;
  time?: string;
  title?: string;
  color?: string | null;
  tag?: string | null;
  botId?: string | null;
  done?: boolean;
  endDate?: string | null;
  endTime?: string | null;
  allDay?: boolean;
  notesMd?: string | null;
  todos?: CalendarTodoItemDTO[] | null;
}

/** An end date not after the start collapses to a same-day event (never persists an inverted range). */
function normalizeEndDate(start: string, end: string | null | undefined): string | null {
  if (!end || end <= start) return null;
  return end;
}

/** `""` / whitespace means "cleared" on optional text columns. */
function blankToNull(v: string | null | undefined): string | null {
  return v && v.trim() ? v : null;
}

/** Preserves Markdown formatting while clearing empty/whitespace-only notes and enforcing max length. */
function normalizeNotesMd(v: string | null | undefined): string | null {
  if (typeof v !== "string" || v.trim().length === 0) return null;
  return v.length > CALENDAR_NOTES_MD_MAX_LENGTH ? v.slice(0, CALENDAR_NOTES_MD_MAX_LENGTH) : v;
}

function serializeTodos(v: readonly CalendarTodoItemDTO[] | null | undefined): string | null {
  if (!Array.isArray(v) || v.length === 0) return null;
  const cleaned: CalendarTodoItemDTO[] = [];
  for (const item of v) {
    if (!item || typeof item !== "object") continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    if (!id) continue;
    cleaned.push({
      id: id.slice(0, 128),
      text: typeof item.text === "string" ? item.text.slice(0, 1000) : "",
      done: Boolean(item.done),
    });
    if (cleaned.length >= CALENDAR_TODOS_MAX_ITEMS) break;
  }
  return cleaned.length > 0 ? JSON.stringify(cleaned) : null;
}

/** Fault-tolerant JSON parser for `todos_json` so corrupt/legacy rows never break calendar reads. */
function parseTodosJson(raw: string | null | undefined): CalendarTodoItemDTO[] | undefined {
  if (!raw || typeof raw !== "string") return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return undefined;
    const out: CalendarTodoItemDTO[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.id !== "string" || rec.id.trim().length === 0) continue;
      if (typeof rec.text !== "string") continue;
      out.push({
        id: rec.id,
        text: rec.text,
        done: Boolean(rec.done),
      });
      if (out.length >= CALENDAR_TODOS_MAX_ITEMS) break;
    }
    return out.length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

export class CalendarRepo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  private map(row: CalendarEventRow): CalendarEventDTO {
    const todos = parseTodosJson(row.todos_json);
    return {
      id: row.id,
      date: row.date,
      time: row.time,
      title: row.title,
      ...(row.color ? { color: row.color } : {}),
      ...(row.tag ? { tag: row.tag } : {}),
      ...(row.bot_id ? { botId: row.bot_id } : {}),
      done: row.done === 1,
      ...(row.end_date ? { endDate: row.end_date } : {}),
      ...(row.end_time ? { endTime: row.end_time } : {}),
      allDay: row.all_day === 1,
      ...(row.notes_md ? { notesMd: row.notes_md } : {}),
      ...(todos ? { todos } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  /** All events, or those whose [date, endDate] span covers `date` (cross-day events included). */
  public list(date?: string): CalendarEventDTO[] {
    const rows = date
      ? (this.sqlite.db
          .query(
            `SELECT * FROM calendar_events
             WHERE date <= ?1 AND COALESCE(end_date, date) >= ?1
             ORDER BY all_day DESC, time ASC, created_at ASC`,
          )
          .all(date) as CalendarEventRow[])
      : (this.sqlite.db
          .query("SELECT * FROM calendar_events ORDER BY date ASC, time ASC, created_at ASC")
          .all() as CalendarEventRow[]);
    return rows.map((r) => this.map(r));
  }

  public getById(id: string): CalendarEventDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM calendar_events WHERE id = ?")
      .get(id) as CalendarEventRow | null;
    return row ? this.map(row) : null;
  }

  public add(input: CalendarEventInput): CalendarEventDTO {
    const now = Date.now();
    const id = input.id ?? uuidv7("cal");
    const existing = this.getById(id);
    if (existing) {
      // Upsert by explicit id keeps the legacy semantics (fields not given are preserved).
      return this.update(id, {
        date: input.date,
        title: input.title,
        ...(input.time !== undefined ? { time: input.time } : {}),
        ...(input.color !== undefined ? { color: input.color } : {}),
        ...(input.tag !== undefined ? { tag: input.tag } : {}),
        ...(input.botId !== undefined ? { botId: input.botId } : {}),
        ...(input.done !== undefined ? { done: input.done } : {}),
        ...(input.endDate !== undefined ? { endDate: input.endDate } : {}),
        ...(input.endTime !== undefined ? { endTime: input.endTime } : {}),
        ...(input.allDay !== undefined ? { allDay: input.allDay } : {}),
        ...(input.notesMd !== undefined ? { notesMd: input.notesMd } : {}),
        ...(input.todos !== undefined ? { todos: input.todos } : {}),
      })!;
    }

    const allDay = Boolean(input.allDay);
    this.sqlite.db
      .query(
        `INSERT INTO calendar_events
           (id, date, time, title, color, tag, bot_id, done, end_date, end_time, all_day, notes_md, todos_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.date,
        input.time ?? "09:00",
        input.title,
        blankToNull(input.color) ?? "#89B4FA",
        blankToNull(input.tag),
        blankToNull(input.botId),
        input.done ? 1 : 0,
        normalizeEndDate(input.date, input.endDate),
        allDay ? null : blankToNull(input.endTime),
        allDay ? 1 : 0,
        normalizeNotesMd(input.notesMd),
        serializeTodos(input.todos),
        now,
        now,
      );
    return this.getById(id)!;
  }

  /** Edits any subset of fields; returns null when the event does not exist. */
  public update(id: string, patch: CalendarEventPatch): CalendarEventDTO | null {
    const cur = this.getById(id);
    if (!cur) return null;
    const date = patch.date ?? cur.date;
    const allDay = Boolean(patch.allDay ?? cur.allDay);
    const pick = <T>(next: T | null | undefined, prev: T | undefined): T | null =>
      next === undefined ? (prev ?? null) : next;
    const nextNotesMd =
      patch.notesMd === undefined ? (cur.notesMd ?? null) : normalizeNotesMd(patch.notesMd);
    const nextTodosJson =
      patch.todos === undefined ? serializeTodos(cur.todos) : serializeTodos(patch.todos);
    this.sqlite.db
      .query(
        `UPDATE calendar_events
         SET date = ?, time = ?, title = ?, color = ?, tag = ?, bot_id = ?, done = ?,
             end_date = ?, end_time = ?, all_day = ?, notes_md = ?, todos_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        date,
        patch.time ?? cur.time,
        patch.title ?? cur.title,
        blankToNull(pick(patch.color, cur.color)),
        blankToNull(pick(patch.tag, cur.tag)),
        blankToNull(pick(patch.botId, cur.botId ?? undefined)),
        (patch.done ?? cur.done) ? 1 : 0,
        normalizeEndDate(date, pick(patch.endDate, cur.endDate)),
        allDay ? null : blankToNull(pick(patch.endTime, cur.endTime)),
        allDay ? 1 : 0,
        nextNotesMd,
        nextTodosJson,
        Date.now(),
        id,
      );
    return this.getById(id);
  }

  public toggle(id: string): CalendarEventDTO | null {
    const cur = this.getById(id);
    if (!cur) return null;
    const nextDone = cur.done ? 0 : 1;
    this.sqlite.db
      .query("UPDATE calendar_events SET done = ?, updated_at = ? WHERE id = ?")
      .run(nextDone, Date.now(), id);
    return this.getById(id);
  }

  public delete(id: string): boolean {
    const res = this.sqlite.db.query("DELETE FROM calendar_events WHERE id = ?").run(id);
    return res.changes > 0;
  }
}
