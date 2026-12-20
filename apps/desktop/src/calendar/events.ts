/**
 * Calendar event model helpers: multi-day spans, all-day vs timed classification,
 * month/week bar lane layout, time-grid columns and time-conflict detection.
 *
 * Extended fields (`endDate`, `endTime`, `allDay`) are optional so events from an
 * older daemon (date + time only) keep working unchanged.
 */
import type { CalendarTodoItemDTO } from "../../../../packages/shared/src/domain";
import { addDays, dayNumber, diffDays, hmToMinutes, isIsoDate, minutesToHm, parseIso, weekdayOf } from "./dateUtils";

export type CalendarTodoItemShape = CalendarTodoItemDTO;

export interface CalendarEventShape {
  id: string;
  date: string;
  time: string;
  title: string;
  color?: string;
  tag?: string;
  botId?: string;
  done: boolean;
  endDate?: string;
  endTime?: string;
  allDay?: boolean;
  notesMd?: string;
  todos?: CalendarTodoItemShape[];
}

/** Default duration when a timed event has no end time. */
export const DEFAULT_EVENT_MINUTES = 60;

/** All-day when flagged, or when the start "time" is not a clock value (e.g. legacy `全天`). */
export function isAllDayEvent(ev: Pick<CalendarEventShape, "time" | "allDay">): boolean {
  if (ev.allDay === true) return true;
  return hmToMinutes(ev.time) === null;
}

export function eventEndDate(ev: Pick<CalendarEventShape, "date" | "endDate">): string {
  if (isIsoDate(ev.endDate) && ev.endDate > ev.date) return ev.endDate;
  return ev.date;
}

export function isMultiDayEvent(ev: Pick<CalendarEventShape, "date" | "endDate">): boolean {
  return eventEndDate(ev) !== ev.date;
}

export function eventSpanDays(ev: Pick<CalendarEventShape, "date" | "endDate">): number {
  return diffDays(ev.date, eventEndDate(ev)) + 1;
}

export function eventCoversDate(ev: Pick<CalendarEventShape, "date" | "endDate">, iso: string): boolean {
  return iso >= ev.date && iso <= eventEndDate(ev);
}

/** Rendered as a continuous bar (month cells / all-day lane) rather than a time block. */
export function isBarEvent(ev: CalendarEventShape): boolean {
  return isAllDayEvent(ev) || isMultiDayEvent(ev);
}

export interface TimedInterval {
  /** Absolute minutes since 1970-01-01 00:00 (timezone-free). */
  start: number;
  end: number;
}

/**
 * Absolute interval of a timed event (`null` for all-day events).
 * No end time → start + 60 minutes; an end not after the start also falls back to +60.
 */
export function timedInterval(ev: CalendarEventShape): TimedInterval | null {
  if (isAllDayEvent(ev)) return null;
  const startMin = hmToMinutes(ev.time);
  if (startMin === null) return null;
  const start = dayNumber(ev.date) * 1440 + startMin;
  const endMin = hmToMinutes(ev.endTime);
  const endDay = eventEndDate(ev);
  let end: number;
  if (endMin !== null) {
    end = dayNumber(endDay) * 1440 + endMin;
  } else if (endDay !== ev.date) {
    end = dayNumber(endDay) * 1440 + 24 * 60;
  } else {
    end = start + DEFAULT_EVENT_MINUTES;
  }
  if (end <= start) end = start + DEFAULT_EVENT_MINUTES;
  return { start, end };
}

export function intervalsOverlap(a: TimedInterval, b: TimedInterval): boolean {
  return a.start < b.end && b.start < a.end;
}

/**
 * Timed events that overlap `candidate`. All-day events never conflict with anything
 * (they co-exist with timed tasks on the same day).
 */
export function findConflicts<T extends CalendarEventShape>(
  candidate: CalendarEventShape,
  events: readonly T[],
  excludeId?: string,
): T[] {
  const a = timedInterval(candidate);
  if (!a) return [];
  const out: T[] = [];
  for (const ev of events) {
    if (ev.id === candidate.id || (excludeId && ev.id === excludeId)) continue;
    const b = timedInterval(ev);
    if (b && intervalsOverlap(a, b)) out.push(ev);
  }
  return out;
}

/** Ids of every timed event that overlaps at least one other timed event (sweep line). */
export function conflictingEventIds(events: readonly CalendarEventShape[]): Set<string> {
  const timed = events
    .map((ev) => ({ ev, iv: timedInterval(ev) }))
    .filter((x): x is { ev: CalendarEventShape; iv: TimedInterval } => x.iv !== null)
    .sort((a, b) => a.iv.start - b.iv.start || a.iv.end - b.iv.end);
  const ids = new Set<string>();
  let active: { ev: CalendarEventShape; iv: TimedInterval }[] = [];
  for (const cur of timed) {
    active = active.filter((x) => x.iv.end > cur.iv.start);
    if (active.length > 0) {
      ids.add(cur.ev.id);
      for (const x of active) ids.add(x.ev.id);
    }
    active.push(cur);
  }
  return ids;
}

/** Human time range label (`14:00–15:00`, `12-14 09:00 → 12-17 18:00`, `全天`). */
export function formatEventRange(ev: CalendarEventShape, allDayLabel: string): string {
  const end = eventEndDate(ev);
  const short = (iso: string) => iso.slice(5);
  if (isAllDayEvent(ev)) {
    return end === ev.date ? allDayLabel : `${short(ev.date)} → ${short(end)} · ${allDayLabel}`;
  }
  const iv = timedInterval(ev)!;
  const endLabel = iv.end % 1440 === 0 ? "24:00" : minutesToHm(iv.end % 1440);
  if (end === ev.date) return `${ev.time}–${endLabel}`;
  return `${short(ev.date)} ${ev.time} → ${short(end)} ${endLabel}`;
}

/** Events touching `iso`, all-day / multi-day bars first, then timed by start. */
export function eventsOnDate<T extends CalendarEventShape>(events: readonly T[], iso: string): T[] {
  return events.filter((ev) => eventCoversDate(ev, iso)).sort(compareDayEvents);
}

function compareDayEvents<T extends CalendarEventShape>(a: T, b: T): number {
  const ab = isBarEvent(a) ? 0 : 1;
  const bb = isBarEvent(b) ? 0 : 1;
  if (ab !== bb) return ab - bb;
  if (ab === 0 && a.date !== b.date) return a.date.localeCompare(b.date);
  return a.time.localeCompare(b.time) || a.title.localeCompare(b.title);
}

// ---------------------------------------------------------------------------
// 7-day agenda window & beyond-window grouping
// ---------------------------------------------------------------------------

export const AGENDA_WINDOW_DAYS = 7;

export interface AgendaDayGroup<T extends CalendarEventShape = CalendarEventShape> {
  date: string;
  events: T[];
}

export interface AgendaWindow<T extends CalendarEventShape = CalendarEventShape> {
  anchorDate: string;
  windowEnd: string;
  /** Non-empty day groups in `[anchorDate, anchorDate + windowDays]`, ordered chronologically (`anchorDate` first). */
  upcomingGroups: AgendaDayGroup<T>[];
  /** Total event count across `upcomingGroups`. */
  upcomingCount: number;
  /** Non-empty day groups strictly after `anchorDate + windowDays`, ordered chronologically. */
  laterGroups: AgendaDayGroup<T>[];
  /** Total event count across `laterGroups`. */
  laterCount: number;
}

/**
 * Partitions events from `anchorDate` onward into:
 * - `upcomingGroups`: `[anchorDate, anchorDate + windowDays]` (inclusive), grouped by effective date
 * - `laterGroups`: strictly after `anchorDate + windowDays`, grouped by start date
 *
 * Multi-day events already in progress on `anchorDate` are placed under `anchorDate` once so
 * they stay visible without repeating across every intermediate day group. Events that ended
 * before `anchorDate` are excluded.
 */
export function buildAgendaWindow<T extends CalendarEventShape>(
  events: readonly T[],
  anchorDate: string,
  windowDays = AGENDA_WINDOW_DAYS,
): AgendaWindow<T> {
  const windowEnd = addDays(anchorDate, Math.max(0, windowDays));
  const upcomingMap = new Map<string, T[]>();
  const laterMap = new Map<string, T[]>();

  for (const ev of events) {
    if (!isIsoDate(ev.date)) continue;
    const end = eventEndDate(ev);
    if (end < anchorDate) continue;
    const groupDate = ev.date < anchorDate ? anchorDate : ev.date;
    const bucket = groupDate <= windowEnd ? upcomingMap : laterMap;
    const list = bucket.get(groupDate);
    if (list) list.push(ev);
    else bucket.set(groupDate, [ev]);
  }

  const toSortedGroups = (map: Map<string, T[]>): AgendaDayGroup<T>[] =>
    [...map.keys()].sort().map((date) => ({
      date,
      events: map.get(date)!.sort(compareDayEvents),
    }));

  const upcomingGroups = toSortedGroups(upcomingMap);
  const laterGroups = toSortedGroups(laterMap);
  const upcomingCount = upcomingGroups.reduce((sum, g) => sum + g.events.length, 0);
  const laterCount = laterGroups.reduce((sum, g) => sum + g.events.length, 0);

  return { anchorDate, windowEnd, upcomingGroups, upcomingCount, laterGroups, laterCount };
}

const AGENDA_WEEKDAYS_ZH = ["日", "一", "二", "三", "四", "五", "六"] as const;
const AGENDA_WEEKDAYS_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const AGENDA_MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export interface AgendaDayLabel {
  primary: string;
  secondary?: string;
}

/** Human-friendly group heading (`今天 · 12月14日 周一`, `明天 · 12月15日 周二`, `12月17日 周四`). */
export function formatAgendaDayLabel(iso: string, todayIso: string, locale: "zh" | "en"): AgendaDayLabel {
  const { y, m, d } = parseIso(iso);
  const { y: ty } = parseIso(todayIso);
  const wd = weekdayOf(iso);
  const delta = diffDays(todayIso, iso);

  const dateText =
    locale === "zh"
      ? `${y !== ty ? `${y}年` : ""}${m}月${d}日 周${AGENDA_WEEKDAYS_ZH[wd]}`
      : `${AGENDA_WEEKDAYS_EN[wd]}, ${AGENDA_MONTHS_EN[m - 1]} ${d}${y !== ty ? `, ${y}` : ""}`;

  if (delta === 0) return { primary: locale === "zh" ? "今天" : "Today", secondary: dateText };
  if (delta === 1) return { primary: locale === "zh" ? "明天" : "Tomorrow", secondary: dateText };
  if (delta === 2) return { primary: locale === "zh" ? "后天" : "In 2 days", secondary: dateText };
  return { primary: dateText };
}

// ---------------------------------------------------------------------------
// Bar lanes (month rows / week all-day area)
// ---------------------------------------------------------------------------

export interface BarPlacement<T extends CalendarEventShape = CalendarEventShape> {
  ev: T;
  /** Inclusive start / end column inside the row (0-based). */
  startCol: number;
  endCol: number;
  lane: number;
  /** The event continues before / after this row. */
  continuesBefore: boolean;
  continuesAfter: boolean;
}

/**
 * Greedy lane packing of bar events across a row of consecutive `days`.
 * Longer / earlier events claim the upper lanes so continuous bars stay aligned.
 */
export function layoutBars<T extends CalendarEventShape>(events: readonly T[], days: readonly string[]): BarPlacement<T>[] {
  if (days.length === 0) return [];
  const first = days[0]!;
  const last = days[days.length - 1]!;
  const candidates = events
    .filter((ev) => isBarEvent(ev) && ev.date <= last && eventEndDate(ev) >= first)
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        eventSpanDays(b) - eventSpanDays(a) ||
        a.title.localeCompare(b.title) ||
        a.id.localeCompare(b.id),
    );
  const laneEnds: number[] = [];
  const out: BarPlacement<T>[] = [];
  for (const ev of candidates) {
    const startCol = Math.max(0, diffDays(first, ev.date));
    const endCol = Math.min(days.length - 1, diffDays(first, eventEndDate(ev)));
    let lane = laneEnds.findIndex((end) => end < startCol);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(endCol);
    } else {
      laneEnds[lane] = endCol;
    }
    out.push({
      ev,
      startCol,
      endCol,
      lane,
      continuesBefore: ev.date < first,
      continuesAfter: eventEndDate(ev) > last,
    });
  }
  return out;
}

export type LaneSegment<T extends CalendarEventShape = CalendarEventShape> =
  | { kind: "gap"; span: number }
  | { kind: "bar"; span: number; placement: BarPlacement<T> };

/** Flex-friendly segments (gap / bar) for one lane across `columns` days. */
export function laneSegments<T extends CalendarEventShape>(
  placements: readonly BarPlacement<T>[],
  lane: number,
  columns: number,
): LaneSegment<T>[] {
  const bars = placements.filter((p) => p.lane === lane).sort((a, b) => a.startCol - b.startCol);
  const segs: LaneSegment<T>[] = [];
  let col = 0;
  for (const p of bars) {
    if (p.startCol > col) segs.push({ kind: "gap", span: p.startCol - col });
    segs.push({ kind: "bar", span: p.endCol - p.startCol + 1, placement: p });
    col = p.endCol + 1;
  }
  if (col < columns) segs.push({ kind: "gap", span: columns - col });
  return segs;
}

// ---------------------------------------------------------------------------
// Time grid blocks (week / day views)
// ---------------------------------------------------------------------------

export interface TimeBlock<T extends CalendarEventShape = CalendarEventShape> {
  ev: T;
  /** Minutes since midnight of the rendered day. */
  startMin: number;
  endMin: number;
  column: number;
  columns: number;
}

/** Single-day timed events of `iso` packed into side-by-side columns where they overlap. */
export function layoutTimeBlocks<T extends CalendarEventShape>(events: readonly T[], iso: string): TimeBlock<T>[] {
  const dayStart = dayNumber(iso) * 1440;
  const items = events
    .filter((ev) => !isBarEvent(ev) && ev.date === iso)
    .map((ev) => {
      const iv = timedInterval(ev)!;
      return { ev, startMin: iv.start - dayStart, endMin: Math.min(1440, iv.end - dayStart) };
    })
    .sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);

  const blocks: TimeBlock<T>[] = [];
  let cluster: TimeBlock<T>[] = [];
  let clusterEnd = -1;
  const flush = () => {
    const columns = cluster.reduce((m, b) => Math.max(m, b.column + 1), 1);
    for (const b of cluster) b.columns = columns;
    blocks.push(...cluster);
    cluster = [];
  };
  for (const it of items) {
    if (cluster.length > 0 && it.startMin >= clusterEnd) flush();
    const used = new Set(cluster.filter((b) => b.endMin > it.startMin).map((b) => b.column));
    let column = 0;
    while (used.has(column)) column++;
    cluster.push({ ...it, column, columns: 1 });
    clusterEnd = Math.max(clusterEnd, it.endMin);
  }
  if (cluster.length > 0) flush();
  return blocks;
}

/** Sanitizes raw `todos` arrays from daemon payloads or UI drafts into clean `CalendarTodoItemShape[]`. */
export function normalizeCalendarTodos(raw: unknown): CalendarTodoItemShape[] {
  if (!Array.isArray(raw)) return [];
  const out: CalendarTodoItemShape[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const rawId = typeof rec.id === "string" ? rec.id.trim() : "";
    const id = rawId || `todo_${i + 1}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const text = typeof rec.text === "string" ? rec.text.slice(0, 1000) : "";
    out.push({ id: id.slice(0, 128), text, done: Boolean(rec.done) });
    if (out.length >= 200) break;
  }
  return out;
}

/** Pure helper returning a new todo array with `todoId`'s `done` flag flipped. */
export function toggleCalendarTodo(
  todos: readonly CalendarTodoItemShape[] | undefined,
  todoId: string,
): CalendarTodoItemShape[] {
  if (!Array.isArray(todos) || todos.length === 0) return [];
  return todos.map((item) => (item.id === todoId ? { ...item, done: !item.done } : { ...item }));
}

/** Computes `{ done, total }` completion counts for an event's sub-todos. */
export function calendarTodoProgress(
  todos: readonly CalendarTodoItemShape[] | undefined,
): { done: number; total: number } {
  if (!Array.isArray(todos) || todos.length === 0) return { done: 0, total: 0 };
  let done = 0;
  for (const item of todos) {
    if (item.done) done += 1;
  }
  return { done, total: todos.length };
}

/** True when an event carries non-empty Markdown notes or at least one sub-todo item. */
export function hasCalendarEventDetails(
  ev: Pick<CalendarEventShape, "notesMd" | "todos">,
): boolean {
  return Boolean((ev.notesMd && ev.notesMd.trim().length > 0) || (ev.todos && ev.todos.length > 0));
}

/** Normalizes a raw daemon / snapshot event, keeping the optional extended fields. */
export function normalizeCalendarEvent(raw: Record<string, unknown>): CalendarEventShape {
  const date = String(raw.date ?? "");
  const time = typeof raw.time === "string" && raw.time.trim() ? raw.time : "09:00";
  const endDate = isIsoDate(raw.endDate) && raw.endDate >= date ? raw.endDate : undefined;
  const endTime = typeof raw.endTime === "string" && hmToMinutes(raw.endTime) !== null ? raw.endTime : undefined;
  const notesMd =
    typeof raw.notesMd === "string" && raw.notesMd.trim().length > 0 ? raw.notesMd : undefined;
  const todos = normalizeCalendarTodos(raw.todos);
  return {
    id: String(raw.id),
    date,
    time,
    title: String(raw.title ?? ""),
    color: typeof raw.color === "string" ? raw.color : "#4A90E2",
    tag: typeof raw.tag === "string" ? raw.tag : undefined,
    botId: typeof raw.botId === "string" ? raw.botId : undefined,
    done: Boolean(raw.done),
    ...(endDate && endDate !== date ? { endDate } : {}),
    ...(endTime ? { endTime } : {}),
    ...(raw.allDay === true ? { allDay: true } : {}),
    ...(notesMd !== undefined ? { notesMd } : {}),
    ...(todos.length > 0 ? { todos } : {}),
  };
}
