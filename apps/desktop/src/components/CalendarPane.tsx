import { cleanup, computed, effect, Overlay, Scroll, signal, Text, untracked, View, type ViewRef } from "nsh";
import { LazyCollapsible } from "./MeasuredReveal";
import type { AnnaStore } from "../client/annaClient";
import { readPrefSync, writePref } from "../client/calendarStore";
import { todayIsoDate } from "../client/defaults";
import type { CalendarEvent } from "../client/types";
import { addDays, addMonths, monthGrid, pad2, parseIso, setYearMonth, startOfWeek, weekDates, weekdayOf, yearGrid } from "../calendar/dateUtils";
import {
  buildAgendaWindow,
  calendarTodoProgress,
  conflictingEventIds,
  eventCoversDate,
  formatAgendaDayLabel,
  formatEventRange,
  hasCalendarEventDetails,
  isBarEvent,
  type AgendaDayGroup,
} from "../calendar/events";
import { annotateDay, HOLIDAY_REGION_LABELS, HOLIDAY_REGIONS } from "../calendar/holidays";
import { t, type NoParamTranslationKey } from "../i18n";
import {
  CHEVRON_TRANSITION,
  COLLAPSE_BODY_FADE_TRANSITION,
  COLLAPSE_REVEAL_SPRING,
  easePanel,
  HOVER_TRANSITION,
  isAppMotionReduced,
  PANE_GLIDE_DURATION_MS,
} from "../theme/motion";
import { calendarTint, DEFAULT_CALENDAR_COLOR, floatingSurfaceStyle, FONT_MONO, FONT_SANS, fs, lh, resolveCalendarColor, resolveThemeCalendarPalette, type NordPalette } from "../theme/nord";
import { Caption, IconButton, Notice, Segmented } from "./calendar/calendarUi";
import { MonthView, TimeGridView, WEEKDAYS_EN, WEEKDAYS_ZH, type CalendarQuickCreatePayload } from "./calendar/CalendarViews";
import { BookmarkPanel } from "./calendar/BookmarkPanel";
import { EventComposer, type EventComposerApi } from "./calendar/EventComposer";
import { SolarIcon } from "./Icons";
import { MarkdownMessage } from "./MarkdownMessage";
import { glideScroll } from "../theme/glideScroll";

export interface CalendarPaneProps {
  store: AnnaStore;
  palette: () => NordPalette;
}

export type CalendarViewMode = "month" | "week" | "day";
export type CalendarSection = "schedule" | "bookmarks";

const VIEW_PREF_KEY = "anna.calendar.view";
const MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const MONTH_ROWS: readonly (readonly number[])[] = [
  [1, 2, 3, 4],
  [5, 6, 7, 8],
  [9, 10, 11, 12],
];

const SLIDE_OFFSET_PX = 28;
const SLIDE_START_OPACITY = 0.35;

interface CalendarSlideHandle {
  raf?: number;
  timer?: ReturnType<typeof setTimeout>;
}

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
}

function cancelSlideFrame(handle: CalendarSlideHandle): void {
  if (handle.raf !== undefined && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(handle.raf);
    handle.raf = undefined;
  }
  if (handle.timer !== undefined) {
    clearTimeout(handle.timer);
    handle.timer = undefined;
  }
}

function scheduleSlideFrame(handle: CalendarSlideHandle, cb: () => void): void {
  if (typeof requestAnimationFrame === "function") {
    handle.raf = requestAnimationFrame(cb);
  } else {
    handle.timer = setTimeout(cb, 16);
  }
}

function isMotionReduced(): boolean {
  return isAppMotionReduced();
}

/** Page key that determines when the calendar grid should slide horizontally. */
export function calendarPageKey(view: CalendarViewMode, anchor: string): string {
  if (view === "month") {
    const { y, m } = parseIso(anchor);
    return `${y}-${pad2(m)}`;
  }
  if (view === "week") return startOfWeek(anchor);
  return anchor;
}

function readViewPref(): CalendarViewMode {
  const raw = readPrefSync(VIEW_PREF_KEY);
  return raw === "week" || raw === "day" ? raw : "month";
}

/** Toolbar title for the current view (`2026年12月`, `12月14日 – 20日`, `12月14日 周一`). */
export function calendarTitle(view: CalendarViewMode, anchor: string, locale: "zh" | "en"): string {
  const { y, m, d } = parseIso(anchor);
  if (view === "month") return locale === "zh" ? `${y}年${m}月` : `${MONTHS_EN[m - 1]} ${y}`;
  if (view === "day") {
    const wd = weekdayOf(anchor);
    return locale === "zh"
      ? `${m}月${d}日 周${WEEKDAYS_ZH[wd]}`
      : `${WEEKDAYS_EN[wd]}, ${MONTHS_EN[m - 1]} ${d}`;
  }
  const days = weekDates(anchor);
  const a = parseIso(days[0]!);
  const b = parseIso(days[6]!);
  if (locale === "zh") return a.m === b.m ? `${a.m}月${a.d}日 – ${b.d}日` : `${a.m}月${a.d}日 – ${b.m}月${b.d}日`;
  return a.m === b.m
    ? `${MONTHS_EN[a.m - 1]} ${a.d} – ${b.d}`
    : `${MONTHS_EN[a.m - 1]} ${a.d} – ${MONTHS_EN[b.m - 1]} ${b.d}`;
}

export function CalendarPane(props: CalendarPaneProps) {
  const { store } = props;
  const p = props.palette;
  const loc = () => store.locale();
  const label = (key: NoParamTranslationKey) => t(loc(), key);

  const section = signal<CalendarSection>("schedule");
  const view = signal<CalendarViewMode>(readViewPref());
  const holidayMenuOpen = signal(false);
  const holidayBtnRef = signal<ViewRef | null>(null);
  const ymPickerOpen = signal(false);
  const ymBtnRef = signal<ViewRef | null>(null);
  const ymMode = signal<"month" | "year">("month");
  const pickerYear = signal<number>(parseIso(store.selectedCalendarDate()).y);
  const laterExpanded = signal(false);
  let composer: EventComposerApi | null = null;

  const selectedDate = () => store.selectedCalendarDate();
  const today = () => todayIsoDate();
  const selectDate = (iso: string) => store.selectedCalendarDate.set(iso);

  const openYmPicker = () => {
    holidayMenuOpen.set(false);
    if (ymPickerOpen()) {
      ymPickerOpen.set(false);
      return;
    }
    pickerYear.set(parseIso(selectedDate()).y);
    ymMode.set("month");
    ymPickerOpen.set(true);
  };

  const closeYmPicker = () => {
    ymPickerOpen.set(false);
  };

  const jumpToYearMonth = (year: number, month: number) => {
    selectDate(setYearMonth(selectedDate(), year, month));
    closeYmPicker();
  };

  // Flash-free horizontal slide transition on month/week/day navigation (mirrors SlidingTabs).
  const slideProgress = signal<{ seq: number; p: number }>({ seq: 0, p: 1 });
  const slideState = computed<{ seq: number; view: CalendarViewMode; key: string; dir: 1 | -1; instant: boolean }>(
    (prev) => {
      const v = view();
      const k = calendarPageKey(v, selectedDate());
      if (!prev) return { seq: 0, view: v, key: k, dir: 1, instant: true };
      if (prev.view === v && prev.key === k) return prev;
      const reduced = isMotionReduced();
      if (prev.view !== v || reduced) {
        return { seq: prev.seq + 1, view: v, key: k, dir: 1, instant: true };
      }
      const dir: 1 | -1 = k > prev.key ? 1 : -1;
      return { seq: prev.seq + 1, view: v, key: k, dir, instant: false };
    },
  );

  const slideFrame: CalendarSlideHandle = {};
  cleanup(() => cancelSlideFrame(slideFrame));
  effect(() => {
    const st = slideState();
    untracked(() => {
      cancelSlideFrame(slideFrame);
      if (st.instant) {
        slideProgress.set({ seq: st.seq, p: 1 });
        return;
      }
      let start: number | null = null;
      const tick = () => {
        const now = nowMs();
        if (start === null) start = now;
        const raw = Math.min(1, (now - start) / PANE_GLIDE_DURATION_MS);
        slideProgress.set({ seq: st.seq, p: raw });
        if (raw < 1) {
          scheduleSlideFrame(slideFrame, tick);
        }
      };
      scheduleSlideFrame(slideFrame, tick);
    });
  });

  const slideEase = computed(() => {
    const st = slideState();
    if (st.instant) return 1;
    const pr = slideProgress();
    const raw = pr.seq === st.seq ? pr.p : 0;
    return easePanel(raw);
  });

  const slideOffsetX = computed(() => {
    const st = slideState();
    const e = slideEase();
    if (e >= 1) return 0;
    return Math.round(st.dir * SLIDE_OFFSET_PX * (1 - e));
  });

  const slideOpacity = computed(() => {
    const e = slideEase();
    if (e >= 1) return 1;
    return SLIDE_START_OPACITY + (1 - SLIDE_START_OPACITY) * e;
  });

  const pickerYearRows = computed<number[][]>(() => {
    const yrs = yearGrid(pickerYear());
    return [yrs.slice(0, 4), yrs.slice(4, 8), yrs.slice(8, 12)];
  });

  const setView = (next: CalendarViewMode) => {
    ymPickerOpen.set(false);
    view.set(next);
    writePref(VIEW_PREF_KEY, next);
  };

  const navigate = (dir: -1 | 1) => {
    const v = view();
    selectDate(v === "month" ? addMonths(selectedDate(), dir) : addDays(selectedDate(), v === "week" ? dir * 7 : dir));
  };

  const conflictIds = computed(() => conflictingEventIds(store.calendarEvents()));
  const weeks = computed(() => monthGrid(selectedDate()));
  const currentMonth = computed(() => parseIso(selectedDate()).m);
  const weekDays = computed(() => weekDates(selectedDate()));
  const singleDay = computed(() => [selectedDate()]);
  const agenda = computed(() => buildAgendaWindow(store.calendarEvents(), selectedDate()));
  const confirmDeleteEventId = signal<string | null>(null);
  const hoveredEventId = signal<string | null>(null);
  const expandedDetailIds = signal<Record<string, boolean>>({});
  const toggleEventDetail = (eventId: string) => {
    expandedDetailIds.update((prev) => ({ ...prev, [eventId]: !prev[eventId] }));
  };
  const selectedDayEmpty = computed(
    () => agenda().upcomingGroups.length > 0 && agenda().upcomingGroups[0]!.date !== selectedDate(),
  );
  const selectedAnnotation = computed(() => annotateDay(selectedDate(), store.holidayRegions(), loc()));
  const activeSchedules = computed(() => store.settings().schedules.filter((s) => s.enabled));

  const botNameFor = (botId?: string) => {
    if (!botId) return null;
    if (botId === "anna") return "ANNA";
    return store.projects().find((pr) => pr.id === botId)?.name ?? null;
  };

  const pressEvent = (ev: CalendarEvent) => {
    if (!eventCoversDate(ev, selectedDate())) selectDate(ev.date);
    composer?.edit(ev);
  };

  const quickCreateEvent = (payload: CalendarQuickCreatePayload) => {
    const title = payload.title.trim();
    if (!title) return;
    const defaultColor = resolveThemeCalendarPalette(p()).colors[0]?.hex ?? DEFAULT_CALENDAR_COLOR;
    selectDate(payload.date);
    store.addCalendarEvent({
      date: payload.date,
      time: payload.allDay ? label("calendar.allDay") : payload.startTime,
      endTime: payload.allDay ? undefined : payload.endTime,
      allDay: payload.allDay,
      title,
      color: defaultColor,
    });
  };

  const viewProps = {
    palette: p,
    locale: loc,
    events: () => store.calendarEvents(),
    conflictIds,
    regions: () => store.holidayRegions(),
    selectedDate,
    today,
    onSelectDate: selectDate,
    onPressEvent: pressEvent,
    onQuickCreate: quickCreateEvent,
  };

  const holidayChips = computed(() =>
    selectedAnnotation().holidays.map((h) => ({
      key: `${h.region}-${h.zh}`,
      text: `${HOLIDAY_REGION_LABELS[h.region].short} · ${loc() === "zh" ? h.zh : h.en}${
        h.noteZh ? ` (${loc() === "zh" ? h.noteZh : h.noteEn})` : ""
      }`,
    })),
  );

  const renderAgendaGroup = (groupAcc: () => AgendaDayGroup<CalendarEvent>) => {
    const group = () => groupAcc();
    const heading = () => formatAgendaDayLabel(group().date, today(), loc());
    const isAnchor = () => group().date === selectedDate();
    const isTodayGroup = () => group().date === today();
    return (
      <View testID={`cal-agenda-group-${group().date}`} style={{ gap: 3 }}>
        <View
          role="button"
          testID={`cal-agenda-group-head-${group().date}`}
          onPress={() => selectDate(group().date)}
          hoverStyle={{ backgroundColor: p().bgHover }}
          style={{
            ...HOVER_TRANSITION,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 6,
            paddingVertical: 3,
            borderRadius: p().radius.sm,
            cursor: "pointer",
          }}
        >
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(11),
              fontWeight: "700",
              color: isAnchor() || isTodayGroup() ? p().accentText : p().textPrimary,
            }}
          >
            {heading().primary}
          </Text>
          <If when={heading().secondary}>
            {(sec) => (
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: p().textMuted }}>
                {sec()}
              </Text>
            )}
          </If>
          <View style={{ flex: 1 }} />
          <Text
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(10),
              color: p().textFaint,
              fontVariant: ["tabular-nums"],
            }}
          >
            {String(group().events.length)}
          </Text>
        </View>

        <Each of={group().events} key={(ev) => ev.id}>
          {(evAcc) => {
            const ev = () => evAcc();
            const color = () => resolveCalendarColor(ev().color, p().mode);
            const conflict = () => conflictIds().has(ev().id);
            const botTag = () => botNameFor(ev().botId);
            const isRowHovered = () => hoveredEventId() === ev().id;
            const isArmedDelete = () => confirmDeleteEventId() === ev().id;
            const hasNotes = () => Boolean(ev().notesMd && ev().notesMd!.trim().length > 0);
            const todoProg = () => calendarTodoProgress(ev().todos);
            const hasDetails = () => hasCalendarEventDetails(ev());
            const isDetailOpen = () => Boolean(expandedDetailIds()[ev().id]);
            return (
              <View
                testID={`cal-event-${ev().id}`}
                onMouseEnter={() => hoveredEventId.set(ev().id)}
                onMouseLeave={() => {
                  if (hoveredEventId() === ev().id) hoveredEventId.set(null);
                  if (confirmDeleteEventId() === ev().id) confirmDeleteEventId.set(null);
                }}
                hoverStyle={{ backgroundColor: p().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  flexDirection: "column",
                  gap: 6,
                  paddingHorizontal: 8,
                  paddingVertical: 7,
                  borderRadius: p().radius.sm,
                  backgroundColor: conflict() ? p().redTint : "transparent",
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
                  <View
                    role="checkbox"
                    testID={`cal-event-toggle-${ev().id}`}
                    accessibilityState={{ checked: ev().done }}
                    onPress={() => store.toggleCalendarEvent(ev().id)}
                    hoverStyle={{ backgroundColor: p().bgActive }}
                    style={{
                      width: 24,
                      height: 24,
                      marginTop: -2,
                      borderRadius: p().radius.sm,
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                      flexShrink: 0,
                    }}
                  >
                    <View
                      style={{
                        width: 14,
                        height: 14,
                        borderWidth: 1,
                        borderRadius: p().radius.sm,
                        borderColor: ev().done ? p().green : p().lineStrong,
                        backgroundColor: ev().done ? p().greenSolid : "transparent",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <If when={ev().done}>
                        <SolarIcon name="check" size={10} color="#FFFFFF" />
                      </If>
                    </View>
                  </View>

                  <View
                    role="button"
                    testID={`cal-event-edit-${ev().id}`}
                    onPress={() => composer?.edit(ev())}
                    style={{ flex: 1, minWidth: 0, gap: 3, cursor: "pointer" }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                      <View
                        testID={`cal-event-dot-${ev().id}`}
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: p().radius.pill,
                          backgroundColor: conflict() ? p().red : color(),
                          flexShrink: 0,
                        }}
                      />
                      <Text
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(11),
                          fontWeight: "700",
                          color: isBarEvent(ev()) ? p().textSecondary : p().accentText,
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        {formatEventRange(ev(), label("calendar.allDay"))}
                      </Text>
                      <If when={ev().tag}>
                        {(tagText) => (
                          <Text
                            style={{
                              fontFamily: FONT_SANS,
                              fontSize: fs(10),
                              fontWeight: "600",
                              color: color(),
                              backgroundColor: calendarTint(color(), 0.14),
                              paddingHorizontal: 6,
                              paddingVertical: 1,
                              borderRadius: p().radius.sm,
                            }}
                          >
                            {tagText()}
                          </Text>
                        )}
                      </If>
                      <If when={botTag()}>
                        {(name) => (
                          <Text
                            style={{
                              fontFamily: FONT_SANS,
                              fontSize: fs(10),
                              color: p().textMuted,
                              backgroundColor: p().bgSurface,
                              paddingHorizontal: 5,
                              paddingVertical: 1,
                              borderRadius: p().radius.sm,
                            }}
                          >
                            {name()}
                          </Text>
                        )}
                      </If>
                      <If when={hasNotes()}>
                        <View
                          testID={`cal-event-notes-badge-${ev().id}`}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 3,
                            backgroundColor: p().bgSurface,
                            paddingHorizontal: 5,
                            paddingVertical: 1,
                            borderRadius: p().radius.sm,
                          }}
                        >
                          <SolarIcon name="file-text" size={10} color={p().textMuted} />
                          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: p().textMuted }}>
                            {label("calendar.notesBadge")}
                          </Text>
                        </View>
                      </If>
                      <If when={todoProg().total > 0}>
                        <View
                          testID={`cal-event-todos-badge-${ev().id}`}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 3,
                            backgroundColor:
                              todoProg().done === todoProg().total ? p().greenTint : p().bgSurface,
                            paddingHorizontal: 5,
                            paddingVertical: 1,
                            borderRadius: p().radius.sm,
                          }}
                        >
                          <SolarIcon
                            name="check-square"
                            size={10}
                            color={
                              todoProg().done === todoProg().total ? p().greenText : p().textMuted
                            }
                          />
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(10),
                              color:
                                todoProg().done === todoProg().total ? p().greenText : p().textMuted,
                              fontVariant: ["tabular-nums"],
                            }}
                          >
                            {`${todoProg().done}/${todoProg().total}`}
                          </Text>
                        </View>
                      </If>
                      <If when={conflict()}>
                        <View
                          testID={`cal-event-conflict-${ev().id}`}
                          style={{ flexDirection: "row", alignItems: "center", gap: 2 }}
                        >
                          <SolarIcon name="danger-triangle" size={10} color={p().redText} />
                          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), fontWeight: "700", color: p().redText }}>
                            {label("calendar.conflictBadge")}
                          </Text>
                        </View>
                      </If>
                    </View>
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(12),
                        lineHeight: lh(17),
                        color: ev().done ? p().textMuted : p().textPrimary,
                        textDecorationLine: ev().done ? "line-through" : "none",
                      }}
                    >
                      {ev().title}
                    </Text>
                  </View>

                  <If when={hasDetails()}>
                    <View
                      role="button"
                      testID={`cal-event-detail-toggle-${ev().id}`}
                      accessibilityState={{ expanded: isDetailOpen() }}
                      accessibilityLabel={isDetailOpen() ? label("calendar.detailCollapse") : label("calendar.detailExpand")}
                      onPress={() => toggleEventDetail(ev().id)}
                      hoverStyle={{ backgroundColor: p().bgActive }}
                      style={{
                        ...HOVER_TRANSITION,
                        width: 24,
                        height: 24,
                        borderRadius: p().radius.sm,
                        alignItems: "center",
                        justifyContent: "center",
                        cursor: "pointer",
                        flexShrink: 0,
                      }}
                    >
                      <View style={{ ...CHEVRON_TRANSITION, rotate: isDetailOpen() ? "180deg" : "0deg" }}>
                        <SolarIcon name="chevron-down" size={12} color={p().textSecondary} />
                      </View>
                    </View>
                  </If>

                  <View
                    style={{
                      opacity: isRowHovered() || isArmedDelete() ? 1 : 0.25,
                      flexShrink: 0,
                    }}
                  >
                    <IconButton
                      palette={p}
                      icon={isArmedDelete() ? "trash" : "close"}
                      size={24}
                      testID={`cal-event-del-${ev().id}`}
                      tooltip={isArmedDelete() ? label("calendar.deleteConfirm") : label("calendar.delete")}
                      color={isArmedDelete() ? p().red : undefined}
                      onPress={() => {
                        if (confirmDeleteEventId() === ev().id) {
                          confirmDeleteEventId.set(null);
                          store.deleteCalendarEvent(ev().id);
                        } else {
                          confirmDeleteEventId.set(ev().id);
                        }
                      }}
                    />
                  </View>
                </View>

                <If when={hasDetails() && isDetailOpen()}>
                  <View
                    testID={`cal-event-detail-${ev().id}`}
                    style={{
                      marginLeft: 30,
                      paddingHorizontal: 9,
                      paddingVertical: 7,
                      gap: 7,
                      borderRadius: p().radius.sm,
                      borderWidth: 1,
                      borderColor: p().lineSubtle,
                      backgroundColor: p().bgSurface,
                    }}
                  >
                    <If when={hasNotes()}>
                      <View testID={`cal-event-notes-view-${ev().id}`} style={{ gap: 2 }}>
                        <MarkdownMessage
                          markdown={() => ev().notesMd ?? ""}
                          store={store}
                          palette={p}
                          themeMode={() => p().mode}
                          locale={loc}
                          surface="compact"
                        />
                      </View>
                    </If>

                    <If when={todoProg().total > 0}>
                      <View testID={`cal-event-todos-list-${ev().id}`} style={{ gap: 4 }}>
                        <Each of={ev().todos ?? []} key={(td) => td.id}>
                          {(tdAcc) => {
                            const td = () => tdAcc();
                            return (
                              <View
                                role="checkbox"
                                testID={`cal-event-todo-toggle-${ev().id}-${td().id}`}
                                accessibilityState={{ checked: td().done }}
                                onPress={() => void store.toggleCalendarEventTodo(ev().id, td().id)}
                                hoverStyle={{ backgroundColor: p().bgHover }}
                                style={{
                                  ...HOVER_TRANSITION,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 7,
                                  paddingHorizontal: 4,
                                  paddingVertical: 3,
                                  borderRadius: p().radius.sm,
                                  cursor: "pointer",
                                }}
                              >
                                <View
                                  style={{
                                    width: 13,
                                    height: 13,
                                    borderWidth: 1,
                                    borderRadius: p().radius.sm,
                                    borderColor: td().done ? p().green : p().lineStrong,
                                    backgroundColor: td().done ? p().greenSolid : "transparent",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    flexShrink: 0,
                                  }}
                                >
                                  <If when={td().done}>
                                    <SolarIcon name="check" size={9} color="#FFFFFF" />
                                  </If>
                                </View>
                                <Text
                                  testID={`cal-event-todo-text-${ev().id}-${td().id}`}
                                  style={{
                                    flex: 1,
                                    minWidth: 0,
                                    fontFamily: FONT_SANS,
                                    fontSize: fs(11.5),
                                    lineHeight: lh(16),
                                    color: td().done ? p().textMuted : p().textPrimary,
                                    textDecorationLine: td().done ? "line-through" : "none",
                                  }}
                                >
                                  {td().text}
                                </Text>
                              </View>
                            );
                          }}
                        </Each>
                      </View>
                    </If>
                  </View>
                </If>
              </View>
            );
          }}
        </Each>
      </View>
    );
  };

  return (
    <Scroll {...glideScroll()} testID="right-calendar-pane" style={{ flex: 1 }} contentStyle={{ padding: 14, gap: 12 }}>
      <View testID="right-calendar-body" style={{ gap: 12 }}>
        {/* Row 1: section switch (日程 | 收藏) + holidays dropdown */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Segmented<CalendarSection>
            palette={p}
            testID="calendar-section-switch"
            options={[
              { id: "schedule", label: label("calendar.sectionSchedule"), testID: "calendar-section-schedule" },
              { id: "bookmarks", label: label("calendar.sectionBookmarks"), testID: "calendar-section-bookmarks" },
            ]}
            value={section}
            onChange={(next) => {
              section.set(next);
              holidayMenuOpen.set(false);
              ymPickerOpen.set(false);
            }}
          />
          <View style={{ flex: 1 }} />
          <If when={section() === "schedule"}>
            <View
              role="button"
              testID="calendar-holiday-btn"
              ref={(el: ViewRef) => holidayBtnRef.set(el)}
              accessibilityState={{ expanded: holidayMenuOpen() }}
              onPress={() => {
                ymPickerOpen.set(false);
                holidayMenuOpen.set(!holidayMenuOpen());
              }}
              hoverStyle={{ backgroundColor: p().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                height: 26,
                paddingHorizontal: 8,
                borderRadius: p().radius.sm,
                backgroundColor: holidayMenuOpen() ? p().bgActive : "transparent",
                cursor: "pointer",
              }}
            >
              <View testID="calendar-holiday-icon" style={{ alignItems: "center", justifyContent: "center" }}>
                <SolarIcon name="palm-tree" size={13} color={p().textSecondary} />
              </View>
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: p().textSecondary }}>
                {label("calendar.holidays")}
              </Text>
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: p().textFaint }}>
                {store
                  .holidayRegions()
                  .map((r) => HOLIDAY_REGION_LABELS[r].short)
                  .join("·") || "—"}
              </Text>
              <View style={{ ...CHEVRON_TRANSITION, rotate: holidayMenuOpen() ? "180deg" : "0deg" }}>
                <SolarIcon name="chevron-down" size={11} color={p().textFaint} />
              </View>
            </View>
          </If>
        </View>

        <If when={holidayMenuOpen() && section() === "schedule"}>
          <Overlay
            anchor={holidayBtnRef()}
            placement="bottom"
            align="end"
            offset={4}
            onPressOutside={() => holidayMenuOpen.set(false)}
            onCancel={() => holidayMenuOpen.set(false)}
          >
            <View
              testID="calendar-holiday-menu"
              style={{
                ...floatingSurfaceStyle(p(), "popover"),
                borderRadius: p().radius.md,
                paddingVertical: 0,
                paddingHorizontal: 0,
                minWidth: 168,
                gap: 0,
              }}
            >
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: p().textFaint, paddingHorizontal: 12, paddingVertical: 6 }}>
                {label("calendar.holidaysHint")}
              </Text>
              <Each of={HOLIDAY_REGIONS} key={(r) => r}>
                {(region, idxAccessor) => {
                  const on = () => store.holidayRegions().includes(region());
                  const isLast = () => idxAccessor() === HOLIDAY_REGIONS.length - 1;
                  const innerR = () => Math.max(0, p().radius.md - 1);
                  return (
                    <View
                      role="checkbox"
                      testID={`calendar-holiday-${region()}`}
                      accessibilityState={{ checked: on() }}
                      onPress={() => store.toggleHolidayRegion(region())}
                      hoverStyle={{ backgroundColor: p().bgHover }}
                      style={{
                        ...HOVER_TRANSITION,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 8,
                        height: 28,
                        paddingHorizontal: 12,
                        borderBottomLeftRadius: isLast() ? innerR() : 0,
                        borderBottomRightRadius: isLast() ? innerR() : 0,
                        cursor: "pointer",
                      }}
                    >
                      <View
                        style={{
                          width: 14,
                          height: 14,
                          borderRadius: p().radius.sm,
                          borderWidth: 1,
                          borderColor: on() ? p().accent : p().lineStrong,
                          backgroundColor: on() ? p().accent : "transparent",
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <If when={on()}>
                          <SolarIcon name="check" size={10} color={p().accentFg} />
                        </If>
                      </View>
                      <Text style={{ flex: 1, fontFamily: FONT_SANS, fontSize: fs(12), color: p().textPrimary }}>
                        {loc() === "zh" ? HOLIDAY_REGION_LABELS[region()].zh : HOLIDAY_REGION_LABELS[region()].en}
                      </Text>
                      <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: p().textFaint }}>
                        {HOLIDAY_REGION_LABELS[region()].short}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </Overlay>
        </If>

        <If when={section() === "schedule"}>
          <View style={{ gap: 12 }}>
            {/* Row 2: navigation + quick year/month trigger + view switch */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <IconButton palette={p} icon="chevron-right" rotate="180deg" testID="calendar-nav-prev" tooltip={label("calendar.prev")} onPress={() => navigate(-1)} />
              <View
                role="button"
                testID="calendar-ym-trigger"
                ref={(el: ViewRef) => ymBtnRef.set(el)}
                accessibilityLabel={label("calendar.ymPickerA11y")}
                accessibilityState={{ expanded: ymPickerOpen() }}
                onPress={openYmPicker}
                hoverStyle={{ backgroundColor: p().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  height: 26,
                  paddingHorizontal: 6,
                  borderRadius: p().radius.sm,
                  backgroundColor: ymPickerOpen() ? p().bgActive : "transparent",
                  cursor: "pointer",
                }}
              >
                <Text
                  testID="calendar-nav-title"
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(14),
                    fontWeight: "700",
                    color: p().textPrimary,
                    fontVariant: ["tabular-nums"],
                    numberOfLines: 1,
                  }}
                >
                  {calendarTitle(view(), selectedDate(), loc())}
                </Text>
              </View>
              <IconButton palette={p} icon="chevron-right" testID="calendar-nav-next" tooltip={label("calendar.next")} onPress={() => navigate(1)} />
              <View
                role="button"
                testID="calendar-today-btn"
                onPress={() => {
                  closeYmPicker();
                  selectDate(todayIsoDate());
                }}
                hoverStyle={{ backgroundColor: p().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  height: 24,
                  paddingHorizontal: 8,
                  justifyContent: "center",
                  borderRadius: p().radius.sm,
                  backgroundColor: p().bgSurface,
                  cursor: "pointer",
                }}
              >
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: p().accentText }}>
                  {label("calendar.today")}
                </Text>
              </View>
              <View style={{ flex: 1 }} />
              <Segmented<CalendarViewMode>
                palette={p}
                testID="calendar-view-switch"
                options={[
                  { id: "month", label: label("calendar.viewMonth"), testID: "cal-view-month" },
                  { id: "week", label: label("calendar.viewWeek"), testID: "cal-view-week" },
                  { id: "day", label: label("calendar.viewDay"), testID: "cal-view-day" },
                ]}
                value={view}
                onChange={setView}
              />
            </View>

            {/* Year / Month quick-jump popover */}
            <If when={ymPickerOpen()}>
              <Overlay
                anchor={ymBtnRef()}
                placement="bottom"
                align="start"
                offset={4}
                onPressOutside={closeYmPicker}
                onCancel={closeYmPicker}
              >
                <View
                  testID="calendar-ym-popover"
                  style={{
                    ...floatingSurfaceStyle(p(), "popover"),
                    borderRadius: p().radius.md,
                    padding: 10,
                    width: 232,
                    gap: 8,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
                    <IconButton
                      palette={p}
                      icon="chevron-right"
                      rotate="180deg"
                      size={24}
                      testID="calendar-ym-year-prev"
                      tooltip={label("calendar.prevYear")}
                      onPress={() => pickerYear.set(pickerYear() - (ymMode() === "year" ? 10 : 1))}
                    />
                    <View
                      role="button"
                      testID="calendar-ym-year-toggle"
                      onPress={() => ymMode.set(ymMode() === "month" ? "year" : "month")}
                      hoverStyle={{ backgroundColor: p().bgHover }}
                      style={{
                        ...HOVER_TRANSITION,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 3,
                        height: 24,
                        paddingHorizontal: 8,
                        borderRadius: p().radius.sm,
                        cursor: "pointer",
                      }}
                    >
                      <Text
                        testID="calendar-ym-year-label"
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(12),
                          fontWeight: "700",
                          color: p().textPrimary,
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        {(() => {
                          if (ymMode() === "year") {
                            const yrs = yearGrid(pickerYear());
                            return `${yrs[0]}–${yrs[yrs.length - 1]}`;
                          }
                          return loc() === "zh" ? `${pickerYear()}年` : String(pickerYear());
                        })()}
                      </Text>
                      <View style={{ ...CHEVRON_TRANSITION, rotate: ymMode() === "year" ? "180deg" : "0deg" }}>
                        <SolarIcon name="chevron-down" size={10} color={p().textFaint} />
                      </View>
                    </View>
                    <IconButton
                      palette={p}
                      icon="chevron-right"
                      size={24}
                      testID="calendar-ym-year-next"
                      tooltip={label("calendar.nextYear")}
                      onPress={() => pickerYear.set(pickerYear() + (ymMode() === "year" ? 10 : 1))}
                    />
                  </View>

                  <If
                    when={ymMode() === "month"}
                    else={
                      <View testID="calendar-ym-year-grid" style={{ gap: 4 }}>
                        <Each of={pickerYearRows()} key="index">
                          {(rowAcc) => (
                            <View style={{ flexDirection: "row", gap: 4 }}>
                              <Each of={rowAcc()} key={(y) => String(y)}>
                                {(yAcc) => {
                                  const y = () => yAcc();
                                  const isViewed = () => parseIso(selectedDate()).y === y();
                                  const isRealYear = () => parseIso(today()).y === y();
                                  return (
                                    <View
                                      role="button"
                                      testID={`cal-ym-year-${y()}`}
                                      accessibilityState={{ selected: isViewed() }}
                                      onPress={() => {
                                        pickerYear.set(y());
                                        ymMode.set("month");
                                      }}
                                      hoverStyle={{ backgroundColor: isViewed() ? p().accent : p().bgHover }}
                                      style={{
                                        ...HOVER_TRANSITION,
                                        flex: 1,
                                        height: 30,
                                        alignItems: "center",
                                        justifyContent: "center",
                                        borderRadius: p().radius.sm,
                                        borderWidth: isRealYear() && !isViewed() ? 1 : 0,
                                        borderColor: isRealYear() && !isViewed() ? p().lineStrong : "transparent",
                                        backgroundColor: isViewed() ? p().accent : "transparent",
                                        cursor: "pointer",
                                      }}
                                    >
                                      <Text
                                        style={{
                                          fontFamily: FONT_MONO,
                                          fontSize: fs(11),
                                          fontWeight: isViewed() || isRealYear() ? "700" : "500",
                                          color: isViewed()
                                            ? p().accentFg
                                            : isRealYear()
                                              ? p().accentText
                                              : p().textPrimary,
                                          fontVariant: ["tabular-nums"],
                                        }}
                                      >
                                        {String(y())}
                                      </Text>
                                    </View>
                                  );
                                }}
                              </Each>
                            </View>
                          )}
                        </Each>
                      </View>
                    }
                  >
                    <View testID="calendar-ym-month-grid" style={{ gap: 4 }}>
                      <Each of={MONTH_ROWS} key="index">
                        {(rowAcc) => (
                          <View style={{ flexDirection: "row", gap: 4 }}>
                            <Each of={rowAcc()} key={(m) => String(m)}>
                              {(mAcc) => {
                                const m = () => mAcc();
                                const isViewed = () => {
                                  const sel = parseIso(selectedDate());
                                  return sel.y === pickerYear() && sel.m === m();
                                };
                                const isRealMonth = () => {
                                  const now = parseIso(today());
                                  return now.y === pickerYear() && now.m === m();
                                };
                                return (
                                  <View
                                    role="button"
                                    testID={`cal-ym-month-${m()}`}
                                    accessibilityState={{ selected: isViewed() }}
                                    onPress={() => jumpToYearMonth(pickerYear(), m())}
                                    hoverStyle={{ backgroundColor: isViewed() ? p().accent : p().bgHover }}
                                    style={{
                                      ...HOVER_TRANSITION,
                                      flex: 1,
                                      height: 30,
                                      alignItems: "center",
                                      justifyContent: "center",
                                      borderRadius: p().radius.sm,
                                      borderWidth: isRealMonth() && !isViewed() ? 1 : 0,
                                      borderColor: isRealMonth() && !isViewed() ? p().lineStrong : "transparent",
                                      backgroundColor: isViewed() ? p().accent : "transparent",
                                      cursor: "pointer",
                                    }}
                                  >
                                    <Text
                                      style={{
                                        fontFamily: FONT_SANS,
                                        fontSize: fs(12),
                                        fontWeight: isViewed() || isRealMonth() ? "700" : "500",
                                        color: isViewed()
                                          ? p().accentFg
                                          : isRealMonth()
                                            ? p().accentText
                                            : p().textPrimary,
                                      }}
                                    >
                                      {loc() === "zh" ? `${m()}月` : MONTHS_EN[m() - 1]}
                                    </Text>
                                  </View>
                                );
                              }}
                            </Each>
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>
                </View>
              </Overlay>
            </If>

            <If when={store.calendarNotice() === "eventExtFallback"}>
              <Notice
                palette={p}
                tone="warn"
                testID="calendar-ext-notice"
                lines={() => [label("calendar.noticeEventExt")]}
                dismissLabel={label("calendar.dismiss")}
                onDismiss={() => store.calendarNotice.set(null)}
              />
            </If>

            {/* Views wrapped in overflow-clipped stage with flash-free horizontal slide motion */}
            <View testID="right-native-calendar" style={{ overflow: "hidden" }}>
              <View
                testID="calendar-slide-stage"
                style={{
                  transform: [{ translateX: slideOffsetX() }],
                  opacity: slideOpacity(),
                }}
              >
                <If when={view() === "month"}>
                  <MonthView {...viewProps} weeks={weeks} month={currentMonth} />
                </If>
                <If when={view() === "week"}>
                  <TimeGridView {...viewProps} days={weekDays} testID="cal-week-view" />
                </If>
                <If when={view() === "day"}>
                  <TimeGridView {...viewProps} days={singleDay} testID="cal-day-view" />
                </If>
              </View>
            </View>

            {/* 7-day grouped agenda + collapsed beyond-7-days future section */}
            <View testID="calendar-agenda-section" style={{ gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <Text
                  testID="calendar-selected-date"
                  style={{ fontFamily: FONT_MONO, fontSize: fs(12), fontWeight: "700", color: p().textPrimary, fontVariant: ["tabular-nums"] }}
                >
                  {selectedDate()}
                </Text>
                <If when={selectedAnnotation().lunarDetail}>
                  {(detail) => (
                    <Text testID="calendar-lunar-detail" style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: p().textMuted }}>
                      {detail()}
                    </Text>
                  )}
                </If>
                <View style={{ flex: 1 }} />
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: p().textFaint }}>
                  {`${label("calendar.upcomingWindow")} · ${t(loc(), "calendar.eventsCount", { count: agenda().upcomingCount })}`}
                </Text>
              </View>
              <If when={holidayChips().length > 0}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                  <Each of={holidayChips()} key={(c) => c.key}>
                    {(chip) => (
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(10),
                          color: p().accentText,
                          backgroundColor: p().accentTint,
                          paddingHorizontal: 6,
                          paddingVertical: 1,
                          borderRadius: p().radius.sm,
                        }}
                      >
                        {chip().text}
                      </Text>
                    )}
                  </Each>
                </View>
              </If>

              <If
                when={agenda().upcomingGroups.length > 0}
                else={
                  <Text testID="cal-empty-window" style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: p().textMuted, paddingVertical: 6 }}>
                    {label("calendar.emptyWindow")}
                  </Text>
                }
              >
                <View testID="cal-upcoming-list" style={{ gap: 8 }}>
                  <If when={selectedDayEmpty()}>
                    <Text
                      testID="cal-empty-selected-day"
                      style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: p().textMuted, paddingHorizontal: 6, paddingVertical: 2 }}
                    >
                      {label("calendar.emptySelectedDay")}
                    </Text>
                  </If>
                  <Each of={agenda().upcomingGroups} key={(g) => g.date}>
                    {(groupAcc) => renderAgendaGroup(groupAcc)}
                  </Each>
                </View>
              </If>

              {/* Beyond-7-days future events (collapsed by default, smooth spring reveal) */}
              <If when={agenda().laterCount > 0}>
                <View testID="cal-later-section" style={{ gap: 4, paddingTop: 2 }}>
                  <View
                    role="button"
                    testID="cal-later-toggle"
                    accessibilityState={{ expanded: laterExpanded() }}
                    onPress={() => laterExpanded.set(!laterExpanded())}
                    hoverStyle={{ backgroundColor: p().bgHover }}
                    style={{
                      ...HOVER_TRANSITION,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      height: 30,
                      paddingHorizontal: 9,
                      borderRadius: p().radius.sm,
                      backgroundColor: p().bgSurface,
                      cursor: "pointer",
                    }}
                  >
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: p().textSecondary }}>
                      {t(loc(), "calendar.laterToggle", { count: agenda().laterCount })}
                    </Text>
                    <View
                      testID="cal-later-chevron"
                      style={{ ...CHEVRON_TRANSITION, rotate: laterExpanded() ? "180deg" : "0deg" }}
                    >
                      <SolarIcon name="chevron-down" size={12} color={p().textFaint} />
                    </View>
                  </View>

                  <LazyCollapsible
                    open={laterExpanded}
                    reveal={() => !isAppMotionReduced()}
                    content={() => (
                      <View
                        testID="cal-later-list"
                        style={{
                          gap: 8,
                          paddingTop: 4,
                        }}
                      >
                        <Each of={agenda().laterGroups} key={(g) => g.date}>
                          {(groupAcc) => renderAgendaGroup(groupAcc)}
                        </Each>
                      </View>
                    )}
                  />
                </View>
              </If>
            </View>

            <EventComposer
              store={store}
              palette={p}
              selectedDate={selectedDate}
              onSelectDate={selectDate}
              register={(api) => {
                composer = api;
              }}
            />

            {/* Associated ANNA automated schedules */}
            <View style={{ gap: 6, paddingTop: 4 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <SolarIcon name="clock" size={12} color={p().textSecondary} />
                <View style={{ flex: 1 }}>
                  <Caption palette={p} text={label("calendar.linkedSchedules")} trailing={String(activeSchedules().length)} />
                </View>
              </View>
              <Each of={activeSchedules()} key={(s) => s.id}>
                {(schedAccessor) => {
                  const sched = () => schedAccessor();
                  const targetName = () => botNameFor(sched().targetBot) ?? sched().targetBot;
                  return (
                    <View
                      hoverStyle={{ backgroundColor: p().bgHover }}
                      style={{
                        ...HOVER_TRANSITION,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        paddingHorizontal: 8,
                        paddingVertical: 6,
                        borderRadius: p().radius.sm,
                      }}
                    >
                      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), fontWeight: "700", color: p().accentText }}>
                            {sched().expression}
                          </Text>
                          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: p().textMuted }}>{targetName()}</Text>
                        </View>
                        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: p().textSecondary, numberOfLines: 1 }}>
                          {sched().name}
                        </Text>
                      </View>
                      <View
                        role="button"
                        testID={`cal-sched-run-${sched().id}`}
                        onPress={() => store.runScheduleNow(sched().id)}
                        hoverStyle={{ backgroundColor: p().bgActive }}
                        style={{
                          ...HOVER_TRANSITION,
                          paddingHorizontal: 7,
                          height: 24,
                          borderRadius: p().radius.sm,
                          backgroundColor: p().bgSurface,
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 4,
                          cursor: "pointer",
                        }}
                      >
                        <SolarIcon name="play" size={10} color={p().textSecondary} />
                        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: p().textSecondary }}>
                          {label("calendar.runNow")}
                        </Text>
                      </View>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>
        </If>

        <If when={section() === "bookmarks"}>
          <BookmarkPanel store={store} palette={p} />
        </If>
      </View>
    </Scroll>
  );
}
