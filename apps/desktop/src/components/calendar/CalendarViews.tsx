/**
 * Month / Week / Day calendar views.
 * - Month: 6-week grid, date + compact lunar / holiday subtitle, 休/班 badge,
 *   continuous multi-day bars (lanes) and per-day timed-event dots.
 * - Week / Day: header, all-day lane area with continuous bars, 24h time grid
 *   with side-by-side overlap columns and conflict highlighting.
 */
import { computed, effect, PanResponder, signal, Text, untracked, View } from "nsh";
import { Input } from "nsh/base";
import type { CalendarEvent } from "../../client/types";
import { hmToMinutes, parseIso, weekdayOf } from "../../calendar/dateUtils";
import {
  eventsOnDate,
  isBarEvent,
  laneSegments,
  layoutBars,
  layoutTimeBlocks,
  type BarPlacement,
} from "../../calendar/events";
import { annotateDay, type DayAnnotation, type HolidayRegion } from "../../calendar/holidays";
import { t } from "../../i18n";
import { HOVER_TRANSITION } from "../../theme/motion";
import { calendarTint, floatingSurfaceStyle, FONT_MONO, FONT_SANS, fs, resolveCalendarColor } from "../../theme/nord";
import { SolarIcon } from "../Icons";
import type { PaletteFn } from "./calendarUi";

export const WEEKDAYS_ZH = ["日", "一", "二", "三", "四", "五", "六"] as const;
export const WEEKDAYS_EN = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"] as const;

export interface CalendarQuickCreatePayload {
  date: string;
  title: string;
  allDay: boolean;
  startTime: string;
  endTime?: string;
}

export interface CalendarViewProps {
  palette: PaletteFn;
  locale: () => "zh" | "en";
  events: () => readonly CalendarEvent[];
  conflictIds: () => ReadonlySet<string>;
  regions: () => readonly HolidayRegion[];
  selectedDate: () => string;
  today: () => string;
  onSelectDate: (iso: string) => void;
  onPressEvent: (ev: CalendarEvent) => void;
  onQuickCreate?: (payload: CalendarQuickCreatePayload) => void;
}

const MONTH_BAR_LANES = 3;
const WEEK_BAR_LANES = 4;
const BAR_HEIGHT = 16;
export const HOUR_HEIGHT = 34;
const GUTTER = 34;

function weekdayLabel(locale: "zh" | "en", wd: number): string {
  return locale === "zh" ? (WEEKDAYS_ZH[wd] ?? "") : (WEEKDAYS_EN[wd] ?? "");
}

/** Builds a memoized annotation lookup for the visible dates. */
function useAnnotations(props: CalendarViewProps, dates: () => readonly string[]) {
  return computed<Map<string, DayAnnotation>>(() => {
    const regions = props.regions();
    const locale = props.locale();
    const m = new Map<string, DayAnnotation>();
    for (const iso of dates()) m.set(iso, annotateDay(iso, regions, locale));
    return m;
  });
}

/** 休 / 班 corner badge. */
function DayBadge(props: { palette: PaletteFn; locale: () => "zh" | "en"; badge: () => DayAnnotation["badge"] }) {
  const p = props.palette;
  return (
    <If when={props.badge()}>
      {(b) => (
        <Text
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(8),
            fontWeight: "700",
            lineHeight: 10,
            paddingHorizontal: 2,
            borderRadius: p().radius.sm,
            color: b() === "off" ? p().greenText : p().redText,
            backgroundColor: b() === "off" ? p().greenTint : p().redTint,
          }}
        >
          {props.locale() === "zh" ? (b() === "off" ? "休" : "班") : b() === "off" ? "off" : "wk"}
        </Text>
      )}
    </If>
  );
}

/** One continuous bar segment (rounded only at true event start / end). */
function EventBar(props: {
  palette: PaletteFn;
  placement: BarPlacement<CalendarEvent>;
  conflict: boolean;
  onPress: (ev: CalendarEvent) => void;
  showTitle: boolean;
}) {
  const p = props.palette;
  const ev = () => props.placement.ev;
  const color = () => resolveCalendarColor(ev().color, p().mode);
  const r = () => p().radius.sm;
  return (
    <View
      role="button"
      testID={`cal-bar-${ev().id}-${props.placement.startCol}`}
      tooltip={ev().title}
      onPress={() => props.onPress(ev())}
      hoverStyle={{ opacity: 0.85 }}
      style={{
        ...HOVER_TRANSITION,
        flex: 1,
        height: BAR_HEIGHT,
        marginHorizontal: 1,
        flexDirection: "row",
        alignItems: "center",
        gap: 3,
        paddingHorizontal: 5,
        backgroundColor: calendarTint(color(), ev().done ? 0.1 : 0.2),
        borderTopLeftRadius: props.placement.continuesBefore ? 0 : r(),
        borderBottomLeftRadius: props.placement.continuesBefore ? 0 : r(),
        borderTopRightRadius: props.placement.continuesAfter ? 0 : r(),
        borderBottomRightRadius: props.placement.continuesAfter ? 0 : r(),
        overflow: "hidden",
        cursor: "pointer",
      }}
    >
      <If when={!props.placement.continuesBefore || props.conflict}>
        <View
          style={{
            width: 5,
            height: 5,
            borderRadius: p().radius.pill,
            backgroundColor: props.conflict ? p().red : color(),
            flexShrink: 0,
          }}
        />
      </If>
      <If when={props.showTitle}>
        <Text
          style={{
            flex: 1,
            fontFamily: FONT_SANS,
            fontSize: fs(10),
            fontWeight: "600",
            color: ev().done ? p().textMuted : p().textPrimary,
            textDecorationLine: ev().done ? "line-through" : "none",
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {ev().title}
        </Text>
      </If>
    </View>
  );
}

/** Lane rows of continuous bars across `days` columns (+N overflow per column). */
function BarLanes(props: CalendarViewProps & { days: () => readonly string[]; maxLanes: number; leading?: number }) {
  const placements = computed(() => layoutBars(props.events(), props.days()));
  const laneCount = computed(() => placements().reduce((m, pl) => Math.max(m, pl.lane + 1), 0));
  const visibleLanes = computed(() => Array.from({ length: Math.min(laneCount(), props.maxLanes) }, (_, i) => i));
  const hiddenPerCol = computed(() => {
    const cols = props.days().map(() => 0);
    for (const pl of placements()) {
      if (pl.lane < props.maxLanes) continue;
      for (let c = pl.startCol; c <= pl.endCol; c++) cols[c] = (cols[c] ?? 0) + 1;
    }
    return cols;
  });
  const anyHidden = computed(() => hiddenPerCol().some((n) => n > 0));
  const p = props.palette;
  return (
    <View style={{ gap: 2 }}>
      <Each of={visibleLanes()} key="index">
        {(lane) => (
          <View style={{ flexDirection: "row", height: BAR_HEIGHT }}>
            <If when={props.leading}>
              <View style={{ width: props.leading ?? 0 }} />
            </If>
            <Each of={laneSegments(placements(), lane(), props.days().length)}>
              {(seg) => {
                const s = seg();
                if (s.kind === "gap") return <View style={{ flex: s.span }} />;
                return (
                  <View style={{ flex: s.span, flexDirection: "row" }}>
                    <EventBar
                      palette={p}
                      placement={s.placement}
                      conflict={props.conflictIds().has(s.placement.ev.id)}
                      onPress={props.onPressEvent}
                      showTitle
                    />
                  </View>
                );
              }}
            </Each>
          </View>
        )}
      </Each>
      <If when={anyHidden()}>
        <View style={{ flexDirection: "row" }}>
          <If when={props.leading}>
            <View style={{ width: props.leading ?? 0 }} />
          </If>
          <Each of={hiddenPerCol()} key="index">
            {(n, i) => (
              <View
                role="button"
                onPress={() => props.onSelectDate(props.days()[i()] ?? props.selectedDate())}
                style={{ flex: 1, alignItems: "center", cursor: n() > 0 ? "pointer" : "default" }}
              >
                <If when={n() > 0}>
                  <Text style={{ fontFamily: FONT_MONO, fontSize: fs(9), color: p().textMuted }}>{`+${n()}`}</Text>
                </If>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Month view
// ---------------------------------------------------------------------------

export function MonthView(props: CalendarViewProps & { weeks: () => readonly (readonly string[])[]; month: () => number }) {
  const p = props.palette;
  const allDates = computed(() => props.weeks().flat());
  const annotations = useAnnotations(props, allDates);
  const weekdayHeader = computed(() => (props.weeks()[0] ?? []).map((iso) => weekdayOf(iso)));

  /** Up to 3 timed single-day events per date (colors + conflict flag). */
  const timedByDate = computed(() => {
    const m = new Map<string, { color: string; conflict: boolean }[]>();
    const conflicts = props.conflictIds();
    for (const ev of props.events()) {
      if (isBarEvent(ev)) continue;
      const list = m.get(ev.date) ?? [];
      list.push({ color: resolveCalendarColor(ev.color, p().mode), conflict: conflicts.has(ev.id) });
      m.set(ev.date, list);
    }
    return m;
  });

  return (
    <View testID="cal-month-view" style={{ gap: 2 }}>
      <View style={{ flexDirection: "row", height: 22, alignItems: "center" }}>
        <Each of={weekdayHeader()} key="index">
          {(wd) => (
            <View style={{ flex: 1, alignItems: "center" }}>
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  fontWeight: "600",
                  color: wd() === 0 || wd() === 6 ? p().textMuted : p().textFaint,
                }}
              >
                {weekdayLabel(props.locale(), wd())}
              </Text>
            </View>
          )}
        </Each>
      </View>

      <Each of={props.weeks()} key="index">
        {(week) => (
          <View style={{ gap: 2, paddingBottom: 3, borderBottomWidth: 1, borderBottomColor: p().lineSubtle }}>
            <View style={{ flexDirection: "row" }}>
              <Each of={week()} key={(iso) => iso}>
                {(isoAcc) => {
                  const iso = isoAcc();
                  const { m, d } = parseIso(iso);
                  const outside = () => m !== props.month();
                  const selected = () => props.selectedDate() === iso;
                  const isToday = () => props.today() === iso;
                  const ann = () => annotations().get(iso);
                  const dots = () => (timedByDate().get(iso) ?? []).slice(0, 3);
                  const dotConflict = () => (timedByDate().get(iso) ?? []).some((x) => x.conflict);
                  return (
                    <View
                      role="button"
                      testID={`cal-day-${iso}`}
                      accessibilityState={{ selected: selected() }}
                      tooltip={ann()?.lunarDetail || undefined}
                      onPress={() => props.onSelectDate(iso)}
                      hoverStyle={{ backgroundColor: selected() ? p().accentTint : p().bgHover }}
                      style={{
                        ...HOVER_TRANSITION,
                        flex: 1,
                        minWidth: 0,
                        height: 44,
                        marginHorizontal: 1,
                        paddingTop: 3,
                        alignItems: "center",
                        gap: 1,
                        borderRadius: p().radius.sm,
                        backgroundColor: selected() ? p().accentTint : "transparent",
                        opacity: outside() && !selected() && !isToday() ? 0.36 : 1,
                        cursor: "pointer",
                      }}
                    >
                      <View style={{ position: "absolute", top: 2, right: 2 }}>
                        <DayBadge palette={p} locale={props.locale} badge={() => ann()?.badge ?? null} />
                      </View>
                      <View
                        style={{
                          minWidth: 20,
                          height: 18,
                          paddingHorizontal: 3,
                          alignItems: "center",
                          justifyContent: "center",
                          borderRadius: p().radius.sm,
                          backgroundColor: isToday() ? p().accent : "transparent",
                        }}
                      >
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(12),
                            fontWeight: isToday() || selected() ? "700" : outside() ? "400" : "500",
                            fontVariant: ["tabular-nums"],
                            color: isToday()
                              ? p().accentFg
                              : outside()
                                ? p().textFaint
                                : selected()
                                  ? p().accentText
                                  : p().textPrimary,
                          }}
                        >
                          {d}
                        </Text>
                      </View>
                      <Text
                        style={{
                          maxWidth: "100%",
                          fontFamily: FONT_SANS,
                          fontSize: fs(9),
                          lineHeight: 11,
                          color: ann()?.highlight && !outside() ? p().accentText : p().textFaint,
                          numberOfLines: 1,
                          textOverflow: "ellipsis",
                        }}
                      >
                        {ann()?.subtitle ?? ""}
                      </Text>
                      <View
                        testID={`cal-day-dots-${iso}`}
                        style={{
                          flexDirection: "row",
                          gap: 2,
                          height: 4,
                          alignItems: "center",
                          opacity: outside() && !selected() ? 0.5 : 1,
                        }}
                      >
                        <Each of={dots()} key="index">
                          {(dot) => (
                            <View
                              style={{
                                width: 4,
                                height: 4,
                                borderRadius: p().radius.pill,
                                backgroundColor: dot().color,
                              }}
                            />
                          )}
                        </Each>
                        <If when={dotConflict()}>
                          <View style={{ width: 4, height: 4, borderRadius: p().radius.pill, backgroundColor: p().red }} />
                        </If>
                      </View>
                    </View>
                  );
                }}
              </Each>
            </View>
            <BarLanes {...props} days={week} maxLanes={MONTH_BAR_LANES} />
          </View>
        )}
      </Each>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Week / Day time grid
// ---------------------------------------------------------------------------

const HOURS = Array.from({ length: 24 }, (_, h) => h);

export const CALENDAR_DRAG_SNAP_MIN = 30;
export const CALENDAR_CLICK_DEFAULT_DURATION_MIN = 60;
const CALENDAR_DRAG_THRESHOLD_PX = 6;

export interface CalendarQuickDraft {
  date: string;
  allDay: boolean;
  startMin: number;
  endMin: number;
  dayIndex: number;
  dayCount: number;
}

export function minutesToHm(totalMin: number): string {
  const clamped = Math.max(0, Math.min(24 * 60, Math.round(totalMin)));
  if (clamped >= 24 * 60) return "23:59";
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function yToSnappedMinutes(
  localY: number,
  hourHeight = HOUR_HEIGHT,
  snapMin = CALENDAR_DRAG_SNAP_MIN,
  mode: "floor" | "round" = "round",
): number {
  const clampedY = Math.max(0, Math.min(24 * hourHeight, localY));
  const rawMin = (clampedY / hourHeight) * 60;
  const fn = mode === "floor" ? Math.floor : Math.round;
  return Math.max(0, Math.min(24 * 60, fn(rawMin / snapMin) * snapMin));
}

export function resolveTimeGridSelection(
  anchorY: number,
  currentY: number,
  isDrag: boolean,
  hourHeight = HOUR_HEIGHT,
): { startMin: number; endMin: number } {
  if (!isDrag) {
    // Clicking the upper half or exact center of an hour slot snaps to `:00`; lower half snaps to `:30`.
    const adjustedY = Math.max(0, anchorY - 0.5);
    const startMin = Math.min(
      23 * 60 + 30,
      yToSnappedMinutes(adjustedY, hourHeight, CALENDAR_DRAG_SNAP_MIN, "floor"),
    );
    const endMin = Math.min(24 * 60, startMin + CALENDAR_CLICK_DEFAULT_DURATION_MIN);
    return { startMin, endMin };
  }
  const a = yToSnappedMinutes(anchorY, hourHeight, CALENDAR_DRAG_SNAP_MIN, "round");
  const b = yToSnappedMinutes(currentY, hourHeight, CALENDAR_DRAG_SNAP_MIN, "round");
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const startMin = Math.min(23 * 60 + 30, lo);
  const endMin = Math.min(24 * 60, Math.max(startMin + CALENDAR_DRAG_SNAP_MIN, hi));
  return { startMin, endMin };
}

function nowMinutes(): number {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
}

export function TimeGridView(props: CalendarViewProps & { days: () => readonly string[]; testID: string }) {
  const p = props.palette;
  const annotations = useAnnotations(props, props.days);
  const blocksByDay = computed(() => props.days().map((iso) => layoutTimeBlocks(props.events(), iso)));

  const dragSelection = signal<{
    date: string;
    dayIndex: number;
    anchorY: number;
    currentY: number;
    isDrag: boolean;
    startMin: number;
    endMin: number;
  } | null>(null);
  const quickDraft = signal<CalendarQuickDraft | null>(null);
  const quickTitle = signal("");

  // Clear in-place quick-create draft when navigating to a different week/day range.
  effect(() => {
    const visibleDays = props.days();
    const cur = untracked(quickDraft);
    if (cur && !visibleDays.includes(cur.date)) {
      quickDraft.set(null);
      quickTitle.set("");
    }
  });

  const openQuickDraft = (draft: CalendarQuickDraft) => {
    props.onSelectDate(draft.date);
    quickDraft.set(draft);
    quickTitle.set("");
  };

  const closeQuickDraft = () => {
    quickDraft.set(null);
    quickTitle.set("");
  };

  const commitQuickCreate = () => {
    const d = quickDraft();
    const title = quickTitle().trim();
    if (!d || !title) return;
    props.onQuickCreate?.({
      date: d.date,
      title,
      allDay: d.allDay,
      startTime: d.allDay ? t(props.locale(), "calendar.allDay") : minutesToHm(d.startMin),
      endTime: d.allDay ? undefined : minutesToHm(d.endMin),
    });
    closeQuickDraft();
  };

  const quickRangeLabel = (d: CalendarQuickDraft): string => {
    const { m, d: dayNum } = parseIso(d.date);
    const dayPrefix = `${String(m).padStart(2, "0")}-${String(dayNum).padStart(2, "0")}`;
    return d.allDay
      ? `${dayPrefix} · ${t(props.locale(), "calendar.allDay")}`
      : `${dayPrefix} · ${minutesToHm(d.startMin)}–${minutesToHm(d.endMin)}`;
  };

  const buildSlotInteraction = (iso: string, dayIndex: number, hour: number) => {
    let anchorY = hour * HOUR_HEIGHT;
    let suppressNextPress = false;
    const panHandlers = PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dy) >= CALENDAR_DRAG_THRESHOLD_PX,
      onPanResponderGrant: (e, g) => {
        const evt = e as unknown as { position?: { y?: number }; nativeEvent?: { locationY?: number } } | undefined;
        const currentLocalY = evt?.position?.y ?? evt?.nativeEvent?.locationY ?? HOUR_HEIGHT / 2;
        anchorY = Math.max(0, Math.min(HOUR_HEIGHT * 24, hour * HOUR_HEIGHT + currentLocalY - g.dy));
        quickDraft.set(null);
        const nextY = Math.max(0, Math.min(HOUR_HEIGHT * 24, anchorY + g.dy));
        const sel = resolveTimeGridSelection(anchorY, nextY, true);
        dragSelection.set({
          date: iso,
          dayIndex,
          anchorY,
          currentY: nextY,
          isDrag: true,
          startMin: sel.startMin,
          endMin: sel.endMin,
        });
      },
      onPanResponderMove: (_e, g) => {
        const prev = untracked(dragSelection);
        if (!prev || prev.date !== iso) return;
        const nextY = Math.max(0, Math.min(HOUR_HEIGHT * 24, anchorY + g.dy));
        const sel = resolveTimeGridSelection(anchorY, nextY, true);
        dragSelection.set({
          ...prev,
          currentY: nextY,
          isDrag: true,
          startMin: sel.startMin,
          endMin: sel.endMin,
        });
      },
      onPanResponderRelease: (_e, g) => {
        suppressNextPress = true;
        const finalY = Math.max(0, Math.min(HOUR_HEIGHT * 24, anchorY + g.dy));
        const sel = resolveTimeGridSelection(anchorY, finalY, true);
        dragSelection.set(null);
        openQuickDraft({
          date: iso,
          allDay: false,
          startMin: sel.startMin,
          endMin: sel.endMin,
          dayIndex,
          dayCount: props.days().length,
        });
      },
      onPanResponderTerminate: () => {
        dragSelection.set(null);
      },
    }).panHandlers;

    const onPress = (e?: { position?: { y?: number } }) => {
      if (suppressNextPress) {
        suppressNextPress = false;
        return;
      }
      const localY = Math.max(0, Math.min(HOUR_HEIGHT, e?.position?.y ?? HOUR_HEIGHT / 2));
      const clickY = hour * HOUR_HEIGHT + localY;
      const sel = resolveTimeGridSelection(clickY, clickY, false);
      openQuickDraft({
        date: iso,
        allDay: false,
        startMin: sel.startMin,
        endMin: sel.endMin,
        dayIndex,
        dayCount: props.days().length,
      });
    };

    return { panHandlers, onPress };
  };

  const renderQuickCreateCard = (d: CalendarQuickDraft, topPx: number) => (
    <View
      testID="cal-quick-create-card"
      style={{
        ...floatingSurfaceStyle(p(), "popover"),
        position: "absolute",
        top: topPx,
        left: GUTTER + 6,
        right: 6,
        zIndex: 30,
        borderRadius: p().radius.md,
        padding: 9,
        gap: 6,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
          <View
            style={{
              width: 6,
              height: 6,
              borderRadius: p().radius.pill,
              backgroundColor: p().accent,
              flexShrink: 0,
            }}
          />
          <Text
            testID="cal-quick-create-range"
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(10.5),
              fontWeight: "700",
              color: p().accentText,
              fontVariant: ["tabular-nums"],
              numberOfLines: 1,
            }}
          >
            {quickRangeLabel(d)}
          </Text>
        </View>
        <View
          role="button"
          testID="cal-quick-create-allday"
          accessibilityState={{ selected: d.allDay }}
          onPress={() => {
            const cur = quickDraft();
            if (!cur) return;
            quickDraft.set({
              ...cur,
              allDay: !cur.allDay,
              startMin: cur.allDay && cur.endMin <= cur.startMin ? 9 * 60 : cur.startMin,
              endMin: cur.allDay && cur.endMin <= cur.startMin ? 10 * 60 : cur.endMin,
            });
          }}
          hoverStyle={{ backgroundColor: d.allDay ? undefined : p().bgHover }}
          style={{
            ...HOVER_TRANSITION,
            paddingHorizontal: 6,
            paddingVertical: 2,
            borderRadius: p().radius.sm,
            borderWidth: 1,
            borderColor: d.allDay ? p().accent : p().lineDefault,
            backgroundColor: d.allDay ? p().accent : p().bgSurface,
            cursor: "pointer",
          }}
        >
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(9.5),
              fontWeight: "600",
              color: d.allDay ? p().accentFg : p().textSecondary,
            }}
          >
            {t(props.locale(), "calendar.allDay")}
          </Text>
        </View>
        <View
          role="button"
          testID="cal-quick-create-cancel"
          onPress={closeQuickDraft}
          hoverStyle={{ backgroundColor: p().bgHover }}
          style={{
            width: 20,
            height: 20,
            borderRadius: p().radius.sm,
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
          }}
        >
          <SolarIcon name="close" size={11} color={p().textMuted} />
        </View>
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <View
          style={{
            flex: 1,
            minWidth: 0,
            backgroundColor: p().bgInput,
            borderWidth: 1,
            borderColor: p().lineDefault,
            borderRadius: p().radius.sm,
            paddingHorizontal: 8,
            paddingVertical: 4,
          }}
        >
          <Input
            testID="cal-quick-create-input"
            autoFocus
            value={quickTitle()}
            placeholder={t(props.locale(), "calendar.quickCreatePlaceholder")}
            onChange={(e) => quickTitle.set(e.value)}
            onSubmit={commitQuickCreate}
            onKeyDown={(e) => {
              if (e.key === "Escape") closeQuickDraft();
            }}
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(11.5),
              color: p().textPrimary,
              placeholderColor: p().textFaint,
              minHeight: 18,
              backgroundColor: "transparent",
              borderWidth: 0,
            }}
          />
        </View>
        <View
          role="button"
          testID="cal-quick-create-save"
          accessibilityState={{ disabled: quickTitle().trim().length === 0 }}
          onPress={commitQuickCreate}
          style={{
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: p().radius.sm,
            backgroundColor: p().accent,
            opacity: quickTitle().trim().length === 0 ? 0.45 : 1,
            cursor: quickTitle().trim().length === 0 ? "default" : "pointer",
          }}
        >
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(11),
              fontWeight: "700",
              color: p().accentFg,
            }}
          >
            {t(props.locale(), "calendar.save")}
          </Text>
        </View>
      </View>

      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(9.5), color: p().textFaint }}>
        {t(props.locale(), "calendar.quickCreateHint")}
      </Text>
    </View>
  );

  return (
    <View testID={props.testID} style={{ gap: 4 }}>
      {/* Day headers */}
      <View style={{ flexDirection: "row" }}>
        <View style={{ width: GUTTER }} />
        <Each of={props.days()} key={(iso) => iso}>
          {(isoAcc) => {
            const iso = isoAcc();
            const selected = () => props.selectedDate() === iso;
            const isToday = () => props.today() === iso;
            const ann = () => annotations().get(iso);
            return (
              <View
                role="button"
                testID={`cal-col-${iso}`}
                accessibilityState={{ selected: selected() }}
                tooltip={ann()?.lunarDetail || undefined}
                onPress={() => props.onSelectDate(iso)}
                hoverStyle={{ backgroundColor: selected() ? p().accentTint : p().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  flex: 1,
                  minWidth: 0,
                  marginHorizontal: 1,
                  paddingVertical: 3,
                  alignItems: "center",
                  gap: 1,
                  borderRadius: p().radius.sm,
                  backgroundColor: selected() ? p().accentTint : "transparent",
                  cursor: "pointer",
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: p().textFaint }}>
                    {weekdayLabel(props.locale(), weekdayOf(iso))}
                  </Text>
                  <DayBadge palette={p} locale={props.locale} badge={() => ann()?.badge ?? null} />
                </View>
                <View
                  style={{
                    minWidth: 22,
                    height: 20,
                    paddingHorizontal: 3,
                    alignItems: "center",
                    justifyContent: "center",
                    borderRadius: p().radius.sm,
                    backgroundColor: isToday() ? p().accent : "transparent",
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(13),
                      fontWeight: "700",
                      fontVariant: ["tabular-nums"],
                      color: isToday() ? p().accentFg : selected() ? p().accentText : p().textPrimary,
                    }}
                  >
                    {parseIso(iso).d}
                  </Text>
                </View>
                <Text
                  style={{
                    maxWidth: "100%",
                    fontFamily: FONT_SANS,
                    fontSize: fs(9),
                    color: ann()?.highlight ? p().accentText : p().textFaint,
                    numberOfLines: 1,
                    textOverflow: "ellipsis",
                  }}
                >
                  {ann()?.subtitle ?? ""}
                </Text>
              </View>
            );
          }}
        </Each>
      </View>

      {/* All-day / multi-day lane area (click any day cell or "全天" label to quick-create an all-day event) */}
      <View
        testID={`${props.testID}-allday`}
        style={{
          position: "relative",
          flexDirection: "row",
          alignItems: "stretch",
          minHeight: BAR_HEIGHT + 8,
          paddingVertical: 3,
          borderTopWidth: 1,
          borderBottomWidth: 1,
          borderColor: p().lineSubtle,
        }}
      >
        <View
          role="button"
          testID={`${props.testID}-allday-label`}
          onPress={() => {
            const target = props.days().includes(props.selectedDate())
              ? props.selectedDate()
              : (props.days()[0] ?? props.selectedDate());
            const dayIdx = Math.max(0, props.days().indexOf(target));
            openQuickDraft({
              date: target,
              allDay: true,
              startMin: 9 * 60,
              endMin: 10 * 60,
              dayIndex: dayIdx,
              dayCount: props.days().length,
            });
          }}
          hoverStyle={{ backgroundColor: p().bgHover }}
          style={{
            width: GUTTER,
            paddingTop: 2,
            borderRadius: p().radius.sm,
            cursor: "pointer",
          }}
        >
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(9), color: p().textFaint }}>
            {props.locale() === "zh" ? "全天" : "all-day"}
          </Text>
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <BarLanes {...props} days={props.days} maxLanes={WEEK_BAR_LANES} />
          <View style={{ flexDirection: "row", height: BAR_HEIGHT + 2 }}>
            <Each of={props.days()} key={(iso) => iso}>
              {(isoAcc, dayIdx) => {
                const iso = isoAcc();
                const isQuickAllDay = () => {
                  const q = quickDraft();
                  return Boolean(q && q.allDay && q.date === iso);
                };
                return (
                  <View
                    role="button"
                    testID={`cal-allday-slot-${iso}`}
                    onPress={() =>
                      openQuickDraft({
                        date: iso,
                        allDay: true,
                        startMin: 9 * 60,
                        endMin: 10 * 60,
                        dayIndex: dayIdx(),
                        dayCount: props.days().length,
                      })
                    }
                    hoverStyle={{ backgroundColor: calendarTint(p().accent, 0.1) }}
                    style={{
                      ...HOVER_TRANSITION,
                      flex: 1,
                      minWidth: 0,
                      borderLeftWidth: 1,
                      borderLeftColor: p().lineSubtle,
                      borderRadius: p().radius.sm,
                      backgroundColor: isQuickAllDay() ? calendarTint(p().accent, 0.2) : "transparent",
                      cursor: "pointer",
                    }}
                  />
                );
              }}
            </Each>
          </View>
        </View>
      </View>

      {/* 24h grid */}
      <View style={{ height: HOUR_HEIGHT * 24, position: "relative" }}>
        <Each of={HOURS} key="index">
          {(h) => (
            <View
              style={{
                position: "absolute",
                top: h() * HOUR_HEIGHT,
                left: 0,
                right: 0,
                height: HOUR_HEIGHT,
                flexDirection: "row",
                borderTopWidth: h() === 0 ? 0 : 1,
                borderTopColor: p().lineSubtle,
                pointerEvents: "none",
              }}
            >
              <View style={{ width: GUTTER, paddingTop: 1 }}>
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(9),
                    color: p().textFaint,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {`${String(h()).padStart(2, "0")}:00`}
                </Text>
              </View>
            </View>
          )}
        </Each>

        <View style={{ position: "absolute", top: 0, bottom: 0, left: GUTTER, right: 0, flexDirection: "row" }}>
          <Each of={props.days()} key={(iso) => iso}>
            {(isoAcc, idx) => {
              const iso = isoAcc();
              const blocks = () => blocksByDay()[idx()] ?? [];
              const isToday = () => props.today() === iso;
              const activeHighlight = () => {
                const drag = dragSelection();
                if (drag && drag.date === iso) {
                  return { startMin: drag.startMin, endMin: drag.endMin, dragging: true };
                }
                const q = quickDraft();
                if (q && !q.allDay && q.date === iso) {
                  return { startMin: q.startMin, endMin: q.endMin, dragging: false };
                }
                return null;
              };
              return (
                <View
                  testID={`cal-grid-col-${iso}`}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    position: "relative",
                    borderLeftWidth: 1,
                    borderLeftColor: p().lineSubtle,
                    backgroundColor: props.selectedDate() === iso && props.days().length > 1 ? calendarTint(p().accent, 0.04) : "transparent",
                  }}
                >
                  {/* Interactive 24h click / drag slots (rendered underneath existing event blocks) */}
                  <Each of={HOURS} key="index">
                    {(hAcc) => {
                      const h = hAcc();
                      const slot = buildSlotInteraction(iso, idx(), h);
                      return (
                        <View
                          {...slot.panHandlers}
                          role="button"
                          testID={`cal-grid-slot-${iso}-${h}`}
                          onPress={slot.onPress}
                          hoverStyle={{ backgroundColor: calendarTint(p().accent, 0.06) }}
                          style={{
                            position: "absolute",
                            top: h * HOUR_HEIGHT,
                            left: 0,
                            right: 0,
                            height: HOUR_HEIGHT,
                            cursor: "pointer",
                          }}
                        />
                      );
                    }}
                  </Each>

                  {/* Live drag / quick-create selection highlight */}
                  <If when={activeHighlight()}>
                    {(hl) => {
                      const topPx = () => (hl().startMin / 60) * HOUR_HEIGHT;
                      const heightPx = () =>
                        Math.max(17, ((hl().endMin - hl().startMin) / 60) * HOUR_HEIGHT);
                      return (
                        <View
                          testID={hl().dragging ? "cal-drag-selection-preview" : "cal-quick-selection-highlight"}
                          style={{
                            position: "absolute",
                            top: topPx(),
                            left: 2,
                            right: 2,
                            height: heightPx(),
                            borderRadius: p().radius.sm,
                            borderWidth: 1,
                            borderColor: p().accent,
                            backgroundColor: calendarTint(p().accent, 0.24),
                            paddingHorizontal: 4,
                            paddingVertical: 1,
                            pointerEvents: "none",
                            zIndex: 12,
                          }}
                        >
                          <Text
                            testID="cal-selection-range-label"
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(9.5),
                              fontWeight: "700",
                              color: p().accentText,
                              fontVariant: ["tabular-nums"],
                              numberOfLines: 1,
                            }}
                          >
                            {`${minutesToHm(hl().startMin)}–${minutesToHm(hl().endMin)}`}
                          </Text>
                        </View>
                      );
                    }}
                  </If>

                  <Each of={blocks()} key={(b) => b.ev.id}>
                    {(bAcc) => {
                      const b = () => bAcc();
                      const color = () => resolveCalendarColor(b().ev.color, p().mode);
                      const conflict = () => props.conflictIds().has(b().ev.id);
                      const height = () => Math.max(16, ((b().endMin - b().startMin) / 60) * HOUR_HEIGHT - 2);
                      /** Short blocks put time + title on one line. */
                      const compact = () => height() < 30;
                      return (
                        <View
                          role="button"
                          testID={`cal-block-${b().ev.id}`}
                          tooltip={`${b().ev.time} ${b().ev.title}`}
                          onPress={() => props.onPressEvent(b().ev)}
                          hoverStyle={{ opacity: 0.88 }}
                          style={{
                            ...HOVER_TRANSITION,
                            position: "absolute",
                            top: (b().startMin / 60) * HOUR_HEIGHT + 1,
                            height: height(),
                            left: `${(b().column / b().columns) * 100}%`,
                            width: `${100 / b().columns}%`,
                            paddingHorizontal: 4,
                            paddingVertical: 1,
                            borderRadius: p().radius.sm,
                            borderWidth: conflict() ? 1 : 0,
                            borderColor: p().red,
                            backgroundColor: calendarTint(color(), b().ev.done ? 0.1 : 0.22),
                            overflow: "hidden",
                            cursor: "pointer",
                          }}
                        >
                          <View style={{ flexDirection: compact() ? "row" : "column", gap: compact() ? 3 : 0 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                            <If
                              when={conflict()}
                              else={
                                <View
                                  style={{
                                    width: 5,
                                    height: 5,
                                    borderRadius: p().radius.pill,
                                    backgroundColor: color(),
                                    flexShrink: 0,
                                  }}
                                />
                              }
                            >
                              <SolarIcon name="danger-triangle" size={9} color={p().red} />
                            </If>
                            <Text
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(9),
                                color: p().textSecondary,
                                fontVariant: ["tabular-nums"],
                                numberOfLines: 1,
                              }}
                            >
                              {b().ev.time}
                            </Text>
                          </View>
                          <Text
                            style={{
                              fontFamily: FONT_SANS,
                              fontSize: fs(10),
                              fontWeight: "600",
                              color: b().ev.done ? p().textMuted : p().textPrimary,
                              textDecorationLine: b().ev.done ? "line-through" : "none",
                              numberOfLines: compact() ? 1 : Math.max(1, Math.floor((height() - 12) / 13)),
                              textOverflow: "ellipsis",
                              flexShrink: 1,
                            }}
                          >
                            {b().ev.title}
                          </Text>
                          </View>
                        </View>
                      );
                    }}
                  </Each>
                  <If when={isToday()}>
                    <View
                      style={{
                        position: "absolute",
                        left: 0,
                        right: 0,
                        top: (nowMinutes() / 60) * HOUR_HEIGHT,
                        height: 2,
                        backgroundColor: p().red,
                        pointerEvents: "none",
                      }}
                    />
                  </If>
                </View>
              );
            }}
          </Each>
        </View>

        {/* In-place Quick-Create Card popped right after click or drag release */}
        <If when={quickDraft()}>
          {(dAcc) => {
            const d = dAcc();
            const cardHeightEst = 104;
            const rawTop = d.allDay ? 4 : (d.endMin / 60) * HOUR_HEIGHT + 4;
            const topPx =
              rawTop + cardHeightEst > HOUR_HEIGHT * 24
                ? Math.max(4, (d.startMin / 60) * HOUR_HEIGHT - cardHeightEst - 4)
                : rawTop;
            return renderQuickCreateCard(d, topPx);
          }}
        </If>
      </View>
    </View>
  );
}

/** Sorted events of a date (for the agenda list). */
export function agendaFor(events: readonly CalendarEvent[], iso: string): CalendarEvent[] {
  return eventsOnDate(events, iso);
}

/** Minutes since midnight of an event start (for scroll hints / tests). */
export function startMinutes(ev: CalendarEvent): number | null {
  return hmToMinutes(ev.time);
}
