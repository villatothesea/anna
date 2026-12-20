/**
 * Calendar extensions for the Anna store: multi-day / all-day event fields and the
 * calendar「收藏区」bookmarks, with graceful degradation for daemons that predate them.
 *
 * - Extended event fields (`endDate` / `endTime` / `allDay`) are sent with
 *   `calendar.addEvent` / `calendar.updateEvent`. An old daemon silently strips them,
 *   so a local shadow (by event id) re-applies them whenever the server copy lacks them.
 * - `calendar.updateEvent` missing (method not found) → delete + re-add under the same id.
 * - `bookmark.*` missing or no daemon → bookmarks live in local storage ("local" backend);
 *   once the daemon supports them, local entries are uploaded and the remote list wins.
 */
import { signal, Storage } from "nsh";
import {
  createDemoBookmarks,
  isRpcUnsupportedError,
  normalizeBookmark,
  normalizeBookmarkList,
  normalizeTags,
  sortBookmarks,
  type BookmarkDraft,
  type BookmarkItem,
} from "../calendar/bookmarks";
import { normalizeCalendarEvent, toggleCalendarTodo } from "../calendar/events";
import { normalizeHolidayRegions, type HolidayRegion } from "../calendar/holidays";
import type { AnnaClient, CalendarEvent, CalendarTodoItem } from "./types";

type RpcPort = Pick<AnnaClient, "callRpc">;

export type CalendarEventExt = Pick<CalendarEvent, "endDate" | "endTime" | "allDay" | "notesMd" | "todos">;
export type CalendarEventPatch = Partial<Omit<CalendarEvent, "id">>;
export type BookmarkBackend = "unknown" | "remote" | "local";
/** Non-fatal notices surfaced by the calendar pane (translated in the UI). */
export type CalendarNotice = "eventExtFallback" | "bookmarkLocal" | "bookmarkSyncFailed" | null;

const EXT_SHADOW_KEY = "anna.calendar.eventExt";
const LOCAL_BOOKMARKS_KEY = "anna.calendar.bookmarks.local";
const HOLIDAY_REGIONS_KEY = "anna.calendar.holidayRegions";

// ---------------------------------------------------------------------------
// Sync-first preference storage (localStorage when present, mirrored to nsh Storage)
// ---------------------------------------------------------------------------

type LocalStorageLike = { getItem?: (k: string) => string | null; setItem?: (k: string, v: string) => void };

function localStorageLike(): LocalStorageLike | undefined {
  try {
    return (globalThis as unknown as { localStorage?: LocalStorageLike }).localStorage;
  } catch {
    return undefined;
  }
}

export function readPrefSync(key: string): string | null {
  try {
    return localStorageLike()?.getItem?.(key) ?? null;
  } catch {
    return null;
  }
}

export function writePref(key: string, value: string): void {
  try {
    localStorageLike()?.setItem?.(key, value);
  } catch {
    // ignore storage errors in non-DOM runtimes
  }
  void Storage.setItem(key, value).catch(() => {});
}

function readPrefAsync(key: string, apply: (raw: string) => void): void {
  void Storage.getItem(key)
    .then((raw) => {
      if (typeof raw === "string" && raw) apply(raw);
    })
    .catch(() => {});
}

function parseJson(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function pickExt(ev: Partial<CalendarEvent>): CalendarEventExt {
  const out: CalendarEventExt = {};
  if (ev.endDate) out.endDate = ev.endDate;
  if (ev.endTime) out.endTime = ev.endTime;
  if (ev.allDay) out.allDay = true;
  if (ev.notesMd && ev.notesMd.trim().length > 0) out.notesMd = ev.notesMd;
  if (ev.todos && ev.todos.length > 0) out.todos = ev.todos;
  return out;
}

function hasExt(ext: CalendarEventExt): boolean {
  return Boolean(
    ext.endDate ||
      ext.endTime ||
      ext.allDay ||
      (ext.notesMd && ext.notesMd.trim().length > 0) ||
      (ext.todos && ext.todos.length > 0),
  );
}

export interface CalendarExtensionsOptions {
  client: RpcPort;
  demo: boolean;
  calendarEvents: { (): CalendarEvent[]; set(v: CalendarEvent[]): void; update(fn: (v: CalendarEvent[]) => CalendarEvent[]): void };
  uid: (prefix: string) => string;
}

export function createCalendarExtensions(opts: CalendarExtensionsOptions) {
  const { client, demo, calendarEvents, uid } = opts;

  const notice = signal<CalendarNotice>(null);

  // ---- Holiday region preference (default: China lunar on) ----
  const initialRegions = parseJson(readPrefSync(HOLIDAY_REGIONS_KEY));
  const holidayRegions = signal<HolidayRegion[]>(normalizeHolidayRegions(initialRegions));
  let regionsTouched = initialRegions !== null;
  readPrefAsync(HOLIDAY_REGIONS_KEY, (raw) => {
    if (!regionsTouched) holidayRegions.set(normalizeHolidayRegions(parseJson(raw)));
  });

  function setHolidayRegions(next: readonly HolidayRegion[]) {
    regionsTouched = true;
    const normalized = normalizeHolidayRegions([...next]);
    holidayRegions.set(normalized);
    writePref(HOLIDAY_REGIONS_KEY, JSON.stringify(normalized));
  }

  function toggleHolidayRegion(region: HolidayRegion) {
    const cur = holidayRegions();
    setHolidayRegions(cur.includes(region) ? cur.filter((r) => r !== region) : [...cur, region]);
  }

  // ---- Extended-field shadow (old daemons strip unknown event fields) ----
  let extShadow: Record<string, CalendarEventExt> = {};
  {
    const parsed = parseJson(readPrefSync(EXT_SHADOW_KEY));
    if (parsed && typeof parsed === "object") extShadow = parsed as Record<string, CalendarEventExt>;
  }
  readPrefAsync(EXT_SHADOW_KEY, (raw) => {
    const parsed = parseJson(raw);
    if (parsed && typeof parsed === "object") {
      extShadow = { ...(parsed as Record<string, CalendarEventExt>), ...extShadow };
      calendarEvents.set(calendarEvents().map(applyShadow));
    }
  });

  const persistShadow = () => writePref(EXT_SHADOW_KEY, JSON.stringify(extShadow));

  function rememberExt(id: string, ext: CalendarEventExt) {
    if (hasExt(ext)) extShadow[id] = ext;
    else delete extShadow[id];
    persistShadow();
  }

  function applyShadow(ev: CalendarEvent): CalendarEvent {
    const shadow = extShadow[ev.id];
    if (!shadow) return ev;
    const merged: CalendarEvent = { ...ev };
    if (!merged.endDate && shadow.endDate) merged.endDate = shadow.endDate;
    if (!merged.endTime && !merged.allDay && shadow.endTime) merged.endTime = shadow.endTime;
    if (!merged.allDay && shadow.allDay) merged.allDay = true;
    if (!merged.notesMd && shadow.notesMd) merged.notesMd = shadow.notesMd;
    if ((!merged.todos || merged.todos.length === 0) && shadow.todos && shadow.todos.length > 0) {
      merged.todos = shadow.todos;
    }
    return merged;
  }

  /** Server snapshot / `calendar.updated` → normalized events with shadowed extensions re-applied. */
  function hydrateCalendarEvents(raw: unknown) {
    if (!Array.isArray(raw)) return;
    const list = (raw as Array<Record<string, unknown>>)
      .filter((r) => r && typeof r === "object")
      .map((r) => applyShadow(normalizeCalendarEvent(r) as CalendarEvent));
    calendarEvents.set(list);
  }

  function addCalendarEvent(params: {
    date: string;
    time: string;
    title: string;
    color?: string;
    tag?: string;
    botId?: "anna" | string;
    endDate?: string;
    endTime?: string;
    allDay?: boolean;
    notesMd?: string;
    todos?: CalendarTodoItem[];
  }): CalendarEvent | null {
    const cleanTitle = params.title.trim();
    if (!cleanTitle) return null;
    const ev = normalizeCalendarEvent({
      id: uid("cal"),
      date: params.date,
      time: params.allDay ? "全天" : params.time.trim() || "09:00",
      title: cleanTitle,
      color: params.color || undefined,
      tag: params.tag?.trim() || undefined,
      botId: params.botId,
      done: false,
      endDate: params.endDate,
      endTime: params.allDay ? undefined : params.endTime,
      allDay: params.allDay === true,
      notesMd: params.notesMd,
      todos: params.todos,
    }) as CalendarEvent;
    const ext = pickExt(ev);
    if (hasExt(ext)) rememberExt(ev.id, ext);
    calendarEvents.update((list) => [...list, ev]);
    if (!demo) {
      void client.callRpc("calendar.addEvent", { event: ev }).catch(() => {});
    }
    return ev;
  }

  async function updateCalendarEvent(eventId: string, patch: CalendarEventPatch): Promise<void> {
    const prev = calendarEvents().find((e) => e.id === eventId);
    if (!prev) return;
    const merged = normalizeCalendarEvent({ ...prev, ...patch, id: eventId }) as CalendarEvent;
    // Explicitly cleared extension fields must not be resurrected by the merge above.
    if (patch.allDay === false) delete merged.allDay;
    if ("endDate" in patch && !patch.endDate) delete merged.endDate;
    if ("endTime" in patch && !patch.endTime) delete merged.endTime;
    if (merged.allDay) delete merged.endTime;
    if ("notesMd" in patch && (!patch.notesMd || !patch.notesMd.trim())) delete merged.notesMd;
    if ("todos" in patch && (!patch.todos || patch.todos.length === 0)) delete merged.todos;
    rememberExt(eventId, pickExt(merged));
    calendarEvents.update((list) => list.map((e) => (e.id === eventId ? merged : e)));
    if (demo) return;
    const rpcPatch: Record<string, unknown> = { ...merged, id: undefined };
    if ("notesMd" in patch) {
      rpcPatch.notesMd = merged.notesMd ?? null;
    }
    if ("todos" in patch) {
      rpcPatch.todos = merged.todos ?? [];
    }
    try {
      await client.callRpc("calendar.updateEvent", { eventId, patch: rpcPatch, event: merged });
    } catch (err) {
      if (!isRpcUnsupportedError(err) || /not connected/i.test(String((err as Error)?.message))) return;
      // Older daemon: emulate update with delete + add under the same id.
      notice.set("eventExtFallback");
      try {
        await client.callRpc("calendar.deleteEvent", { eventId });
        await client.callRpc("calendar.addEvent", { event: merged });
      } catch {
        // keep the optimistic local copy; the next snapshot reconciles
      }
    }
  }

  async function toggleCalendarEventTodo(eventId: string, todoId: string): Promise<void> {
    const prev = calendarEvents().find((e) => e.id === eventId);
    if (!prev || !prev.todos || prev.todos.length === 0) return;
    const nextTodos = toggleCalendarTodo(prev.todos, todoId);
    await updateCalendarEvent(eventId, { todos: nextTodos });
  }

  function forgetCalendarEvent(eventId: string) {
    if (extShadow[eventId]) {
      delete extShadow[eventId];
      persistShadow();
    }
  }

  // ---- Bookmarks (收藏区) ----
  const bookmarks = signal<BookmarkItem[]>(demo ? createDemoBookmarks() : []);
  const bookmarkBackend = signal<BookmarkBackend>(demo ? "local" : "unknown");
  const bookmarksLoading = signal(false);

  const readLocalBookmarks = (): BookmarkItem[] => normalizeBookmarkList(parseJson(readPrefSync(LOCAL_BOOKMARKS_KEY)));
  const persistLocalBookmarks = (list: readonly BookmarkItem[]) =>
    writePref(LOCAL_BOOKMARKS_KEY, JSON.stringify(list));

  function enterLocalMode() {
    if (bookmarkBackend() !== "local") {
      bookmarkBackend.set("local");
      const local = readLocalBookmarks();
      const merged = new Map<string, BookmarkItem>();
      for (const b of [...local, ...bookmarks()]) merged.set(b.id, b);
      bookmarks.set(sortBookmarks([...merged.values()]));
      readPrefAsync(LOCAL_BOOKMARKS_KEY, (raw) => {
        if (bookmarkBackend() !== "local") return;
        const more = normalizeBookmarkList(parseJson(raw));
        const byId = new Map(bookmarks().map((b) => [b.id, b] as const));
        for (const b of more) if (!byId.has(b.id)) byId.set(b.id, b);
        bookmarks.set(sortBookmarks([...byId.values()]));
      });
    }
    if (!demo) notice.set("bookmarkLocal");
  }

  async function loadBookmarks(): Promise<void> {
    if (demo) return;
    bookmarksLoading.set(true);
    try {
      const res = await client.callRpc<{ bookmarks?: unknown }>("bookmark.list", {});
      const remote = normalizeBookmarkList(res?.bookmarks);
      bookmarkBackend.set("remote");
      if (notice() === "bookmarkLocal") notice.set(null);
      // Upload entries created while the daemon lacked bookmark support.
      const pending = readLocalBookmarks().filter((b) => !remote.some((r) => r.id === b.id));
      bookmarks.set(remote);
      if (pending.length > 0) {
        for (const b of pending) {
          try {
            await client.callRpc("bookmark.add", { bookmark: b, ...b });
          } catch {
            // keep remaining local copies for the next attempt
            return;
          }
        }
        persistLocalBookmarks([]);
        const again = await client.callRpc<{ bookmarks?: unknown }>("bookmark.list", {}).catch(() => null);
        if (again) bookmarks.set(normalizeBookmarkList(again.bookmarks));
      }
    } catch (err) {
      if (isRpcUnsupportedError(err)) enterLocalMode();
      else notice.set("bookmarkSyncFailed");
    } finally {
      bookmarksLoading.set(false);
    }
  }

  function commitLocal(next: BookmarkItem[]) {
    const sorted = sortBookmarks(next);
    bookmarks.set(sorted);
    if (bookmarkBackend() === "local" && !demo) persistLocalBookmarks(sorted);
  }

  async function remoteOrLocal(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (demo || bookmarkBackend() === "local") return null;
    try {
      return await client.callRpc(method, params);
    } catch (err) {
      if (isRpcUnsupportedError(err)) {
        const snapshot = bookmarks();
        enterLocalMode();
        persistLocalBookmarks(snapshot);
        return null;
      }
      notice.set("bookmarkSyncFailed");
      return null;
    }
  }

  function applyRemoteList(res: unknown) {
    const list = (res as { bookmarks?: unknown } | null)?.bookmarks;
    if (Array.isArray(list)) bookmarks.set(normalizeBookmarkList(list));
  }

  async function addBookmark(draft: BookmarkDraft): Promise<BookmarkItem | null> {
    const now = Date.now();
    const item = normalizeBookmark({
      ...draft,
      id: uid("bm"),
      tags: normalizeTags(draft.tags),
      createdAt: now,
      updatedAt: now,
    });
    if (!item) return null;
    commitLocal([item, ...bookmarks()]);
    const res = await remoteOrLocal("bookmark.add", { bookmark: item, ...item });
    applyRemoteList(res);
    if (bookmarkBackend() === "local" && !demo) persistLocalBookmarks(bookmarks());
    return item;
  }

  async function updateBookmark(id: string, patch: Partial<BookmarkDraft>): Promise<void> {
    const prev = bookmarks().find((b) => b.id === id);
    if (!prev) return;
    const next = normalizeBookmark({ ...prev, ...patch, tags: normalizeTags(patch.tags ?? prev.tags), updatedAt: Date.now() });
    if (!next) return;
    for (const key of ["url", "author"] as const) {
      if (key in patch && !patch[key]) delete next[key];
    }
    commitLocal(bookmarks().map((b) => (b.id === id ? next : b)));
    const res = await remoteOrLocal("bookmark.update", { id, bookmarkId: id, patch, bookmark: next });
    applyRemoteList(res);
    if (bookmarkBackend() === "local" && !demo) persistLocalBookmarks(bookmarks());
  }

  async function deleteBookmark(id: string): Promise<void> {
    commitLocal(bookmarks().filter((b) => b.id !== id));
    const res = await remoteOrLocal("bookmark.delete", { id, bookmarkId: id });
    applyRemoteList(res);
    if (bookmarkBackend() === "local" && !demo) persistLocalBookmarks(bookmarks());
  }

  /** `bookmark.updated` server push. */
  function handleBookmarkEvent(payload: Record<string, unknown>): boolean {
    if (Array.isArray(payload.bookmarks)) {
      bookmarkBackend.set("remote");
      bookmarks.set(normalizeBookmarkList(payload.bookmarks));
      return true;
    }
    return false;
  }

  return {
    calendarNotice: notice,
    holidayRegions,
    setHolidayRegions,
    toggleHolidayRegion,
    hydrateCalendarEvents,
    addCalendarEvent,
    updateCalendarEvent,
    toggleCalendarEventTodo,
    forgetCalendarEvent,
    bookmarks,
    bookmarkBackend,
    bookmarksLoading,
    loadBookmarks,
    addBookmark,
    updateBookmark,
    deleteBookmark,
    handleBookmarkEvent,
  };
}

export type CalendarExtensions = ReturnType<typeof createCalendarExtensions>;
