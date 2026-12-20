/**
 * Create / edit composer for calendar events: title, all-day toggle, start date +
 * duration (multi-day), start / end time, QuairMatrix dual swatch cards (+ custom hex),
 * tags, and a live time-conflict alert that blocks saving overlapping timed events.
 */
import { computed, effect, Overlay, Scroll, signal, Text, untracked, View, type ViewRef } from "nsh";
import { Input } from "nsh/base";
import { LazyCollapsible } from "../MeasuredReveal";
import type { AnnaStore } from "../../client/annaClient";
import type { CalendarEvent, CalendarTodoItem } from "../../client/types";
import { addDays, diffDays, hmToMinutes, pad2 } from "../../calendar/dateUtils";
import {
  calendarTodoProgress,
  eventEndDate,
  findConflicts,
  formatEventRange,
  isAllDayEvent,
  type CalendarEventShape,
} from "../../calendar/events";
import { resolveThemeName, t, type NoParamTranslationKey } from "../../i18n";
import {
  CHEVRON_TRANSITION,
  HOVER_TRANSITION,
} from "../../theme/motion";
import { glideScroll } from "../../theme/glideScroll";
import {
  CALENDAR_THEME_SWATCH_PALETTES,
  DEFAULT_CALENDAR_COLOR,
  findCalendarSwatch,
  floatingSurfaceStyle,
  FONT_MONO,
  FONT_SANS,
  fs,
  resolveCalendarColor,
  resolveThemeCalendarPalette,
  type CalendarThemePaletteId,
} from "../../theme/nord";
import { SolarIcon } from "../Icons";
import { MarkdownMessage } from "../MarkdownMessage";
import { Chip, Field, IconButton, Notice, Segmented, TextButton, type PaletteFn } from "./calendarUi";

const PRESET_TAGS: readonly { id: string; labelKey: NoParamTranslationKey }[] = [
  { id: "dev", labelKey: "calendar.tagDev" },
  { id: "meeting", labelKey: "calendar.tagMeeting" },
  { id: "ops", labelKey: "calendar.tagOps" },
  { id: "personal", labelKey: "calendar.tagPersonal" },
];

const MAX_SPAN_DAYS = 60;

function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const digits = raw.replace(/\D/g, "");
  if (!digits) return fallback;
  const parsed = Number.parseInt(digits.slice(-2), 10);
  if (Number.isNaN(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

/** HH : MM editor with direct typing + ▲/▼ steppers (test ids `${idPrefix}-hour-input` …). */
function TimeField(props: {
  palette: PaletteFn;
  idPrefix: string;
  hour: { (): number; set(v: number): void };
  minute: { (): number; set(v: number): void };
}) {
  const p = props.palette;
  const hourText = signal(pad2(props.hour()));
  const minuteText = signal(pad2(props.minute()));
  // Mirror external value changes (edit-load, auto end push) into the text without
  // clobbering an in-progress partial entry that already parses to the same value.
  const lastRaw = { hour: pad2(props.hour()), minute: pad2(props.minute()) };
  effect(() => {
    const h = props.hour();
    if (clampInt(untracked(hourText), 0, 23, h) !== h) {
      hourText.set(pad2(h));
      lastRaw.hour = pad2(h);
    }
  });
  effect(() => {
    const m = props.minute();
    if (clampInt(untracked(minuteText), 0, 59, m) !== m) {
      minuteText.set(pad2(m));
      lastRaw.minute = pad2(m);
    }
  });
  const syncHour = (v: number) => {
    const w = ((v % 24) + 24) % 24;
    props.hour.set(w);
    hourText.set(pad2(w));
    lastRaw.hour = pad2(w);
  };
  const syncMinute = (v: number) => {
    const w = ((v % 60) + 60) % 60;
    props.minute.set(w);
    minuteText.set(pad2(w));
    lastRaw.minute = pad2(w);
  };

  const unit = (kind: "hour" | "minute") => {
    const text = kind === "hour" ? hourText : minuteText;
    const max = kind === "hour" ? 23 : 59;
    const value = kind === "hour" ? props.hour : props.minute;
    const sync = kind === "hour" ? syncHour : syncMinute;
    return (
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          height: 28,
          backgroundColor: p().bgInput,
          borderWidth: 1,
          borderColor: p().lineSubtle,
          borderRadius: p().radius.sm,
          overflow: "hidden",
        }}
      >
        <Input
          testID={`${props.idPrefix}-${kind}-input`}
          value={text()}
          placeholder="00"
          onChange={(e) => {
            // Typing past a full 2-digit value starts a fresh entry (overwrite-style stepper field).
            const digits = nextStepperDigits(untracked(text), lastRaw[kind], e.value);
            lastRaw[kind] = e.value;
            text.set(digits);
            if (digits.length > 0) value.set(clampInt(digits, 0, max, value()));
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowUp") {
              sync(value() + 1);
            } else if (e.key === "ArrowDown") {
              sync(value() - 1);
            }
          }}
          style={{
            width: 26,
            fontFamily: FONT_MONO,
            fontSize: fs(12),
            fontWeight: "600",
            textAlign: "center",
            color: p().textPrimary,
            placeholderColor: p().textFaint,
            paddingHorizontal: 2,
            borderWidth: 0,
          }}
        />
        <View style={{ flexDirection: "column", height: "100%", width: 22, backgroundColor: p().bgSurface }}>
          <View
            role="button"
            testID={`${props.idPrefix}-${kind}-inc`}
            onPress={() => sync(value() + 1)}
            hoverStyle={{ backgroundColor: p().bgHover }}
            style={{ flex: 1, alignItems: "center", justifyContent: "center", cursor: "pointer" }}
          >
            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(7.5), color: p().textSecondary }}>▲</Text>
          </View>
          <View
            role="button"
            testID={`${props.idPrefix}-${kind}-dec`}
            onPress={() => sync(value() - 1)}
            hoverStyle={{ backgroundColor: p().bgHover }}
            style={{ flex: 1, alignItems: "center", justifyContent: "center", cursor: "pointer" }}
          >
            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(7.5), color: p().textSecondary }}>▼</Text>
          </View>
        </View>
      </View>
    );
  };

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
      {unit("hour")}
      <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), fontWeight: "700", color: p().textMuted }}>:</Text>
      {unit("minute")}
    </View>
  );
}

/**
 * Next text of a 2-digit HH / MM field after an edit. `lastRaw` is the field's previous raw
 * content: the inserted digits are found against it, so the result is the same whether the
 * native field was reset to the controlled text between keys or not. Typing into a full field
 * starts a fresh entry; a short raw value (deletion, select-all + type) is taken as is.
 */
export function nextStepperDigits(prevText: string, lastRaw: string, raw: string): string {
  const d = raw.replace(/\D/g, "");
  const base = lastRaw.replace(/\D/g, "");
  const full = prevText.length >= 2;
  if (base && d.length > base.length && d.startsWith(base)) {
    return ((full ? "" : prevText) + d.slice(base.length)).slice(0, 2);
  }
  if (base && d.length > base.length && d.endsWith(base)) {
    return (d.slice(0, d.length - base.length) + (full ? "" : prevText)).slice(0, 2);
  }
  if (d.length <= 2) return d;
  return d.slice(-1);
}

export interface EventComposerApi {
  /** Expand composer for creating a new event. */
  open: () => void;
  /** Collapse and reset composer. */
  close: () => void;
  /** Load an existing event for editing (auto-expands). */
  edit: (ev: CalendarEvent) => void;
  reset: () => void;
}

/** Circular color dot with crisp active ring (used in both inline quick bar and popover). */
function SwatchDot(props: {
  palette: PaletteFn;
  color: () => string;
  active: () => boolean;
  label: string;
  tooltip: string;
  testID: string;
  onPress: () => void;
  size?: number;
}) {
  const p = props.palette;
  const outer = () => props.size ?? 18;
  const inner = () => (props.active() ? outer() - 8 : outer() - 6);
  return (
    <View
      role="button"
      testID={props.testID}
      tooltip={props.tooltip}
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.active() }}
      onPress={props.onPress}
      hoverStyle={{ backgroundColor: p().bgHover }}
      style={{
        ...HOVER_TRANSITION,
        width: outer(),
        height: outer(),
        borderRadius: p().radius.pill,
        alignItems: "center",
        justifyContent: "center",
        borderWidth: props.active() ? 1.5 : 0,
        borderColor: props.active() ? props.color() : "transparent",
        cursor: "pointer",
      }}
    >
      <View
        style={{
          width: inner(),
          height: inner(),
          borderRadius: p().radius.pill,
          backgroundColor: props.color(),
        }}
      />
    </View>
  );
}

export function EventComposer(props: {
  store: AnnaStore;
  palette: PaletteFn;
  selectedDate: () => string;
  onSelectDate: (iso: string) => void;
  register?: (api: EventComposerApi) => void;
}) {
  const { store } = props;
  const p = props.palette;
  const loc = () => store.locale();

  const expanded = signal(false);
  const colorMenuOpen = signal(false);
  const popoverThemeFilter = signal<CalendarThemePaletteId | "all">("all");
  const colorBtnRef = signal<ViewRef | null>(null);
  const editingId = signal<string | null>(null);
  const editStart = signal<string>(props.selectedDate());
  const title = signal("");
  const allDay = signal(false);
  const spanDays = signal(1);
  const startH = signal(14);
  const startM = signal(0);
  const endH = signal(15);
  const endM = signal(0);
  const activeThemePalette = () => resolveThemeCalendarPalette(p());
  const color = signal<string>(untracked(() => activeThemePalette().colors[0]?.hex ?? DEFAULT_CALENDAR_COLOR));
  const customHex = signal("");
  const selectedTag = signal<string>(t(loc(), "calendar.tagDev"));
  const customTag = signal("");
  const notesMd = signal("");
  const notesMode = signal<"edit" | "preview">("edit");
  const todos = signal<CalendarTodoItem[]>([]);
  const newTodoText = signal("");
  let localTodoSeq = 1;

  const todoProgress = computed(() => calendarTodoProgress(todos()));

  const addTodoDraft = () => {
    const clean = newTodoText().trim();
    if (!clean) return;
    const nextId = `todo_${Date.now()}_${localTodoSeq++}`;
    todos.update((list) => [...list, { id: nextId, text: clean, done: false }]);
    newTodoText.set("");
  };

  const toggleTodoDraft = (id: string) => {
    todos.update((list) => list.map((it) => (it.id === id ? { ...it, done: !it.done } : it)));
  };

  const updateTodoDraftText = (id: string, text: string) => {
    todos.update((list) => list.map((it) => (it.id === id ? { ...it, text } : it)));
  };

  const removeTodoDraft = (id: string) => {
    todos.update((list) => list.filter((it) => it.id !== id));
  };

  const startDate = () => (editingId() ? editStart() : props.selectedDate());
  const endDate = () => addDays(startDate(), Math.max(0, spanDays() - 1));

  const startHm = () => `${pad2(startH())}:${pad2(startM())}`;
  const endHm = () => `${pad2(endH())}:${pad2(endM())}`;

  /** Draft as an event shape for conflict checks. */
  const draft = computed<CalendarEventShape>(() => ({
    id: editingId() ?? "__draft__",
    date: startDate(),
    endDate: spanDays() > 1 ? endDate() : undefined,
    time: allDay() ? "全天" : startHm(),
    endTime: allDay() ? undefined : endHm(),
    allDay: allDay(),
    title: title(),
    done: false,
  }));

  const conflicts = computed(() =>
    allDay() ? [] : findConflicts(draft(), store.calendarEvents(), editingId() ?? undefined),
  );

  const endBeforeStart = computed(() => {
    if (allDay() || spanDays() > 1) return false;
    const s = hmToMinutes(startHm()) ?? 0;
    const e = hmToMinutes(endHm()) ?? 0;
    return e <= s;
  });

  const canSave = () => title().trim().length > 0 && conflicts().length === 0 && !endBeforeStart();

  const reset = () => {
    editingId.set(null);
    title.set("");
    allDay.set(false);
    spanDays.set(1);
    customTag.set("");
    colorMenuOpen.set(false);
    popoverThemeFilter.set("all");
    color.set(activeThemePalette().colors[0]?.hex ?? DEFAULT_CALENDAR_COLOR);
    notesMd.set("");
    notesMode.set("edit");
    todos.set([]);
    newTodoText.set("");
  };

  const open = () => {
    expanded.set(true);
  };

  const close = () => {
    reset();
    expanded.set(false);
  };

  const edit = (ev: CalendarEvent) => {
    editingId.set(ev.id);
    editStart.set(ev.date);
    title.set(ev.title);
    const isAll = isAllDayEvent(ev);
    allDay.set(isAll);
    spanDays.set(diffDays(ev.date, eventEndDate(ev)) + 1);
    const s = hmToMinutes(ev.time);
    if (s !== null) {
      startH.set(Math.floor(s / 60));
      startM.set(s % 60);
      const e = hmToMinutes(ev.endTime) ?? Math.min(23 * 60 + 59, s + 60);
      endH.set(Math.floor(e / 60) % 24);
      endM.set(e % 60);
    }
    color.set(ev.color ?? DEFAULT_CALENDAR_COLOR);
    const preset = PRESET_TAGS.find((tg) => t(loc(), tg.labelKey) === ev.tag);
    if (preset || !ev.tag) {
      selectedTag.set(ev.tag ?? t(loc(), "calendar.tagDev"));
      customTag.set("");
    } else {
      customTag.set(ev.tag);
    }
    colorMenuOpen.set(false);
    notesMd.set(ev.notesMd ?? "");
    notesMode.set("edit");
    todos.set(Array.isArray(ev.todos) ? ev.todos.map((item) => ({ ...item })) : []);
    newTodoText.set("");
    expanded.set(true);
  };

  props.register?.({ open, close, edit, reset });

  const save = () => {
    if (!canSave()) return;
    const tag = customTag().trim() || selectedTag().trim() || undefined;
    const cleanNotes = notesMd().trim().length > 0 ? notesMd() : undefined;
    const cleanTodos = todos()
      .map((item) => ({ ...item, text: item.text.trim() }))
      .filter((item) => item.text.length > 0);
    const fields = {
      date: startDate(),
      time: allDay() ? "全天" : startHm(),
      title: title().trim(),
      color: color(),
      tag,
      endDate: spanDays() > 1 ? endDate() : undefined,
      endTime: allDay() ? undefined : endHm(),
      allDay: allDay(),
      notesMd: cleanNotes,
      todos: cleanTodos.length > 0 ? cleanTodos : undefined,
    };
    const id = editingId();
    if (id) {
      void store.updateCalendarEvent(id, fields);
      props.onSelectDate(fields.date);
    } else {
      store.addCalendarEvent({
        ...fields,
        botId: store.talkLevel() === "global" ? "anna" : store.activeProject().id,
      });
    }
    close();
  };

  const shiftStart = (delta: number) => {
    if (editingId()) editStart.set(addDays(editStart(), delta));
    else props.onSelectDate(addDays(props.selectedDate(), delta));
  };

  const onStartChange = () => {
    // keep end after start for same-day ranges
    const s = startH() * 60 + startM();
    const e = endH() * 60 + endM();
    if (spanDays() === 1 && e <= s) {
      const next = Math.min(23 * 60 + 59, s + 60);
      endH.set(Math.floor(next / 60));
      endM.set(next % 60);
    }
  };

  const conflictLines = () =>
    conflicts().map((ev) =>
      t(loc(), "calendar.conflictWith", {
        title: ev.title,
        range: formatEventRange(ev, t(loc(), "calendar.allDay")),
      }),
    );

  const label = (key: NoParamTranslationKey) => t(loc(), key);
  const activeColorPaint = () => resolveCalendarColor(color(), p().mode);
  const quickSwatches = () => activeThemePalette().colors;
  const orderedThemePalettes = () => {
    const activeId = activeThemePalette().id;
    const active = CALENDAR_THEME_SWATCH_PALETTES.find((pal) => pal.id === activeId);
    const rest = CALENDAR_THEME_SWATCH_PALETTES.filter((pal) => pal.id !== activeId);
    return active ? [active, ...rest] : [...CALENDAR_THEME_SWATCH_PALETTES];
  };
  const visiblePopoverPalettes = () => {
    const filter = popoverThemeFilter();
    const ordered = orderedThemePalettes();
    return filter === "all" ? ordered : ordered.filter((pal) => pal.id === filter);
  };
  const isCustomOrExtraColor = () => !quickSwatches().some((sw) => sw.hex.toUpperCase() === color().toUpperCase());
  const colorTriggerLabel = () => {
    if (isCustomOrExtraColor()) {
      const matched = findCalendarSwatch(color());
      return matched ? matched.swatch.label : color().toUpperCase();
    }
    return label("calendar.moreColors");
  };

  const toggle = () => {
    if (expanded()) close();
    else open();
  };

  return (
    <View
      style={{
        ...HOVER_TRANSITION,
        borderRadius: p().radius.md,
        borderWidth: 1,
        borderColor: expanded() ? p().lineStrong : p().lineSubtle,
        backgroundColor: expanded() ? p().bgElevated : p().bgSurface,
        overflow: "hidden",
      }}
    >
      {/* Persistent trigger bar with smoothly rotating chevron */}
      <View
        role="button"
        testID="calendar-composer-toggle"
        accessibilityState={{ expanded: expanded() }}
        onPress={toggle}
        hoverStyle={{ backgroundColor: p().bgHover }}
        style={{
          ...HOVER_TRANSITION,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          height: 34,
          paddingHorizontal: 10,
          cursor: "pointer",
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <SolarIcon name={editingId() ? "calendar" : "plus"} size={13} color={p().accentText} />
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: p().textPrimary }}>
            {editingId() ? label("calendar.editEvent") : label("calendar.newEvent")}
          </Text>
        </View>
        <View
          testID="calendar-composer-chevron"
          style={{ ...CHEVRON_TRANSITION, rotate: expanded() ? "180deg" : "0deg" }}
        >
          <SolarIcon name="chevron-down" size={12} color={p().textFaint} />
        </View>
      </View>

      {/* Smooth native GPUI spring dropdown reveal on very first click (zero hidden nodes when collapsed) */}
      <LazyCollapsible
        open={expanded}
        content={() => (
          <View
            testID="calendar-composer"
            style={{
              gap: 9,
              paddingHorizontal: 10,
              paddingBottom: 10,
              paddingTop: 9,
              borderTopWidth: 1,
              borderTopColor: p().lineSubtle,
            }}
          >

          {/* Title */}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Field
              palette={p}
              testID="calendar-new-title-input"
              value={title}
              onChange={(v) => title.set(v)}
              onSubmit={save}
              placeholder={label("calendar.addPlaceholder")}
              grow
            />
          </View>

          {/* Date range: start (◀ ▶) + duration (− N +) */}
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
              <IconButton palette={p} icon="chevron-right" rotate="180deg" size={22} testID="calendar-start-prev" onPress={() => shiftStart(-1)} />
              <Text
                testID="calendar-start-date"
                style={{ fontFamily: FONT_MONO, fontSize: fs(12), fontWeight: "600", color: p().textPrimary, fontVariant: ["tabular-nums"] }}
              >
                {startDate()}
              </Text>
              <IconButton palette={p} icon="chevron-right" size={22} testID="calendar-start-next" onPress={() => shiftStart(1)} />
            </View>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 2,
                paddingHorizontal: 2,
                borderRadius: p().radius.sm,
                backgroundColor: p().bgSurface,
              }}
            >
              <View
                role="button"
                testID="calendar-span-dec"
                onPress={() => spanDays.set(Math.max(1, spanDays() - 1))}
                hoverStyle={{ backgroundColor: p().bgHover }}
                style={{ ...HOVER_TRANSITION, width: 22, height: 22, alignItems: "center", justifyContent: "center", borderRadius: p().radius.sm, cursor: "pointer" }}
              >
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: p().textSecondary }}>−</Text>
              </View>
              <Text testID="calendar-span-label" style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: p().textPrimary, fontVariant: ["tabular-nums"] }}>
                {t(loc(), "calendar.durationDays", { days: spanDays() })}
              </Text>
              <View
                role="button"
                testID="calendar-span-inc"
                onPress={() => spanDays.set(Math.min(MAX_SPAN_DAYS, spanDays() + 1))}
                hoverStyle={{ backgroundColor: p().bgHover }}
                style={{ ...HOVER_TRANSITION, width: 22, height: 22, alignItems: "center", justifyContent: "center", borderRadius: p().radius.sm, cursor: "pointer" }}
              >
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: p().textSecondary }}>+</Text>
              </View>
            </View>
            <If when={spanDays() > 1}>
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: p().textMuted, fontVariant: ["tabular-nums"] }}>
                {t(loc(), "calendar.endDateLabel", { date: endDate() })}
              </Text>
            </If>
          </View>

          {/* Prominent one-click All-day switch */}
          <View
            role="switch"
            testID="calendar-allday-toggle"
            accessibilityState={{ checked: allDay(), selected: allDay() }}
            onPress={() => allDay.set(!allDay())}
            hoverStyle={{ backgroundColor: allDay() ? p().accentTint : p().bgHover }}
            style={{
              ...HOVER_TRANSITION,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              height: 30,
              paddingHorizontal: 9,
              borderRadius: p().radius.sm,
              borderWidth: 1,
              borderColor: p().lineSubtle,
              backgroundColor: allDay() ? p().bgActive : p().bgSurface,
              cursor: "pointer",
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
              <SolarIcon name="sun" size={13} color={allDay() ? p().accentText : p().textMuted} />
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  fontWeight: allDay() ? "700" : "600",
                  color: allDay() ? p().accentText : p().textPrimary,
                }}
              >
                {label("calendar.allDayOption")}
              </Text>
              <If when={allDay()}>
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(10),
                    color: p().accentText,
                    opacity: 0.85,
                    numberOfLines: 1,
                    textOverflow: "ellipsis",
                  }}
                >
                  {label("calendar.allDayNoConflict")}
                </Text>
              </If>
            </View>
            <View
              style={{
                width: 28,
                height: 16,
                borderRadius: p().radius.pill,
                padding: 2,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: allDay() ? "flex-end" : "flex-start",
                backgroundColor: allDay() ? p().accent : p().lineStrong,
                flexShrink: 0,
              }}
            >
              <View
                style={{
                  width: 12,
                  height: 12,
                  borderRadius: p().radius.pill,
                  backgroundColor: "#FFFFFF",
                }}
              />
            </View>
          </View>

          {/* Times (hidden for all-day) */}
          <If when={!allDay()}>
            <View testID="calendar-time-row" style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: p().textMuted }}>{label("calendar.startTime")}</Text>
              <TimeField
                palette={p}
                idPrefix="calendar"
                hour={wrapSetter(startH, onStartChange)}
                minute={wrapSetter(startM, onStartChange)}
              />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: p().textMuted }}>{label("calendar.endTime")}</Text>
              <TimeField palette={p} idPrefix="calendar-end" hour={endH} minute={endM} />
            </View>
          </If>

          {/* Compact single-row quick color dots + popover palette trigger */}
          <View testID="calendar-color-row" style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: p().textMuted }}>
              {label("calendar.colorLabel")}
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <Each of={quickSwatches()} key={(sw) => sw.id}>
                {(sw) => (
                  <SwatchDot
                    palette={p}
                    testID={`cal-quick-color-${sw().id}`}
                    label={sw().label}
                    tooltip={`${sw().label} ${sw().hex}`}
                    color={() => resolveCalendarColor(sw().hex, p().mode)}
                    active={() => color().toUpperCase() === sw().hex.toUpperCase()}
                    onPress={() => {
                      color.set(sw().hex);
                      customHex.set("");
                    }}
                  />
                )}
              </Each>
            </View>
            <View style={{ flex: 1 }} />
            <View
              role="button"
              testID="calendar-color-picker-btn"
              ref={(el: ViewRef) => colorBtnRef.set(el)}
              accessibilityState={{ expanded: colorMenuOpen() }}
              onPress={() => colorMenuOpen.set(!colorMenuOpen())}
              hoverStyle={{ backgroundColor: p().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                height: 24,
                paddingHorizontal: 7,
                borderRadius: p().radius.sm,
                borderWidth: 1,
                borderColor: colorMenuOpen() || isCustomOrExtraColor() ? p().lineStrong : p().lineSubtle,
                backgroundColor: colorMenuOpen() ? p().bgActive : p().bgSurface,
                cursor: "pointer",
              }}
            >
              <View
                style={{
                  width: 9,
                  height: 9,
                  borderRadius: p().radius.pill,
                  backgroundColor: activeColorPaint(),
                }}
              />
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  color: isCustomOrExtraColor() ? p().textPrimary : p().textSecondary,
                  maxWidth: 96,
                  numberOfLines: 1,
                  textOverflow: "ellipsis",
                }}
              >
                {colorTriggerLabel()}
              </Text>
              <SolarIcon name="chevron-down" size={10} color={p().textFaint} />
            </View>
          </View>

          <If when={colorMenuOpen()}>
            <Overlay
              anchor={colorBtnRef()}
              placement="top"
              align="end"
              offset={6}
              onPressOutside={() => colorMenuOpen.set(false)}
              onCancel={() => colorMenuOpen.set(false)}
            >
              <View
                testID="calendar-color-popover"
                style={{
                  ...floatingSurfaceStyle(p(), "popover"),
                  borderRadius: p().radius.md,
                  padding: 10,
                  width: 268,
                  gap: 8,
                }}
              >
                {/* Theme Palette Group Switcher (All / switch to any ANNA theme's 8 swatches) */}
                <View
                  testID="calendar-color-theme-tabs"
                  style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 4 }}
                >
                  <View
                    role="button"
                    testID="cal-palette-tab-all"
                    accessibilityState={{ selected: popoverThemeFilter() === "all" }}
                    onPress={() => popoverThemeFilter.set("all")}
                    hoverStyle={popoverThemeFilter() === "all" ? undefined : { backgroundColor: p().bgHover }}
                    style={{
                      ...HOVER_TRANSITION,
                      paddingHorizontal: 7,
                      paddingVertical: 2.5,
                      borderRadius: p().radius.sm,
                      backgroundColor: popoverThemeFilter() === "all" ? p().structuralActionBg : p().bgSurface,
                      cursor: "pointer",
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(10),
                        fontWeight: popoverThemeFilter() === "all" ? "600" : "500",
                        color: popoverThemeFilter() === "all" ? p().structuralActionFg : p().textSecondary,
                      }}
                    >
                      {loc() === "zh" ? "全部" : "All"}
                    </Text>
                  </View>
                  <Each of={orderedThemePalettes()} key={(pal) => pal.id}>
                    {(pal) => {
                      const activeTab = () => popoverThemeFilter() === pal().id;
                      return (
                        <View
                          role="button"
                          testID={`cal-palette-tab-${pal().id}`}
                          accessibilityState={{ selected: activeTab() }}
                          onPress={() => popoverThemeFilter.set(activeTab() ? "all" : pal().id)}
                          hoverStyle={activeTab() ? undefined : { backgroundColor: p().bgHover }}
                          style={{
                            ...HOVER_TRANSITION,
                            paddingHorizontal: 7,
                            paddingVertical: 2.5,
                            borderRadius: p().radius.sm,
                            backgroundColor: activeTab() ? p().structuralActionBg : p().bgSurface,
                            cursor: "pointer",
                          }}
                        >
                          <Text
                            style={{
                              fontFamily: FONT_SANS,
                              fontSize: fs(10),
                              fontWeight: activeTab() ? "600" : "500",
                              color: activeTab() ? p().structuralActionFg : p().textSecondary,
                            }}
                          >
                            {pal().name}
                          </Text>
                        </View>
                      );
                    }}
                  </Each>
                </View>

                <Scroll {...glideScroll()} style={{ maxHeight: 220 }} contentStyle={{ gap: 8 }}>
                  <Each of={visiblePopoverPalettes()} key={(pal) => pal.id}>
                    {(pal) => {
                      const isCurrentTheme = () => pal().id === activeThemePalette().id;
                      return (
                        <View testID={`cal-palette-${pal().id}`} style={{ gap: 5 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                            <Text
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(10),
                                fontWeight: "600",
                                color: isCurrentTheme() ? p().textPrimary : p().textMuted,
                              }}
                            >
                              {resolveThemeName(loc(), "surface", pal())}
                            </Text>
                            <If when={isCurrentTheme()}>
                              <Text
                                style={{
                                  fontFamily: FONT_SANS,
                                  fontSize: fs(9.5),
                                  color: p().textFaint,
                                }}
                              >
                                {loc() === "zh" ? "当前主题" : "Current"}
                              </Text>
                            </If>
                          </View>
                          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                            <Each of={pal().colors} key={(c) => c.id}>
                              {(sw) => (
                                <SwatchDot
                                  palette={p}
                                  size={20}
                                  testID={`cal-color-${sw().id}`}
                                  label={sw().label}
                                  tooltip={`${sw().label} ${sw().hex}`}
                                  color={() => resolveCalendarColor(sw().hex, p().mode)}
                                  active={() => color().toUpperCase() === sw().hex.toUpperCase()}
                                  onPress={() => {
                                    color.set(sw().hex);
                                    customHex.set("");
                                    colorMenuOpen.set(false);
                                  }}
                                />
                              )}
                            </Each>
                          </View>
                        </View>
                      );
                    }}
                  </Each>
                </Scroll>
                <View style={{ height: 1, backgroundColor: p().lineSubtle }} />
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <View
                    style={{
                      width: 14,
                      height: 14,
                      borderRadius: p().radius.pill,
                      backgroundColor: activeColorPaint(),
                      flexShrink: 0,
                    }}
                  />
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), fontWeight: "600", color: p().textMuted }}>
                    {label("calendar.customColor")}
                  </Text>
                  <Field
                    palette={p}
                    testID="calendar-custom-color-input"
                    value={customHex}
                    mono
                    grow
                    placeholder={label("calendar.customColorPlaceholder")}
                    onChange={(v) => {
                      customHex.set(v);
                      const hex = v.trim().startsWith("#") ? v.trim() : `#${v.trim()}`;
                      if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex)) color.set(hex.toUpperCase());
                    }}
                  />
                </View>
              </View>
            </Overlay>
          </If>

          {/* Tags */}
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
            <Each of={PRESET_TAGS} key={(tg) => tg.id}>
              {(tg) => {
                const text = () => t(loc(), tg().labelKey);
                return (
                  <Chip
                    palette={p}
                    testID={`cal-tag-${tg().id}`}
                    label={text()}
                    active={() => customTag().trim() === "" && selectedTag() === text()}
                    onPress={() => {
                      selectedTag.set(text());
                      customTag.set("");
                    }}
                  />
                );
              }}
            </Each>
            <Field
              palette={p}
              testID="calendar-custom-tag-input"
              value={customTag}
              onChange={(v) => customTag.set(v)}
              placeholder={label("calendar.customTagPlaceholder")}
              grow
            />
          </View>

          {/* Rich Markdown Notes (Edit / Preview toggle) */}
          <View testID="calendar-notes-section" style={{ gap: 5 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <SolarIcon name="file-text" size={12} color={p().textMuted} />
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: p().textSecondary }}>
                  {label("calendar.notesLabel")}
                </Text>
              </View>
              <Segmented<"edit" | "preview">
                palette={p}
                testID="calendar-notes-mode-switch"
                options={[
                  { id: "edit", label: label("calendar.notesEdit"), testID: "calendar-notes-mode-edit" },
                  { id: "preview", label: label("calendar.notesPreview"), testID: "calendar-notes-mode-preview" },
                ]}
                value={notesMode}
                onChange={(mode) => notesMode.set(mode)}
              />
            </View>
            <If
              when={notesMode() === "edit"}
              else={
                <View
                  testID="calendar-notes-preview-box"
                  style={{
                    backgroundColor: p().bgInput,
                    borderWidth: 1,
                    borderColor: p().lineSubtle,
                    borderRadius: p().radius.sm,
                    paddingHorizontal: 9,
                    paddingVertical: 7,
                    minHeight: 54,
                  }}
                >
                  <If
                    when={notesMd().trim().length > 0}
                    else={
                      <Text
                        testID="calendar-notes-empty-preview"
                        style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: p().textFaint }}
                      >
                        {label("calendar.notesEmptyPreview")}
                      </Text>
                    }
                  >
                    <MarkdownMessage
                      markdown={() => notesMd()}
                      store={store}
                      palette={p}
                      themeMode={() => p().mode}
                      locale={loc}
                      surface="compact"
                    />
                  </If>
                </View>
              }
            >
              <Field
                palette={p}
                testID="calendar-notes-input"
                value={notesMd}
                onChange={(v) => notesMd.set(v)}
                placeholder={label("calendar.notesPlaceholder")}
                multiline
              />
            </If>
          </View>

          {/* Checkable Sub-Todos */}
          <View testID="calendar-todos-section" style={{ gap: 5 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <SolarIcon name="check-square" size={12} color={p().textMuted} />
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: p().textSecondary }}>
                  {label("calendar.todosLabel")}
                </Text>
              </View>
              <If when={todoProgress().total > 0}>
                <Text
                  testID="calendar-composer-todos-progress"
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(10.5),
                    color: todoProgress().done === todoProgress().total ? p().greenText : p().textMuted,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {`${todoProgress().done}/${todoProgress().total}`}
                </Text>
              </If>
            </View>

            <If
              when={todos().length > 0}
              else={
                <Text
                  testID="calendar-composer-todos-empty"
                  style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: p().textFaint }}
                >
                  {label("calendar.todosEmpty")}
                </Text>
              }
            >
              <View testID="calendar-composer-todos-list" style={{ gap: 4 }}>
                <Each of={todos()} key={(it) => it.id}>
                  {(itemAcc) => {
                    const item = () => itemAcc();
                    return (
                      <View
                        testID={`cal-composer-todo-row-${item().id}`}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 6,
                          paddingHorizontal: 6,
                          paddingVertical: 3,
                          borderRadius: p().radius.sm,
                          backgroundColor: p().bgSurface,
                          borderWidth: 1,
                          borderColor: p().lineSubtle,
                        }}
                      >
                        <View
                          role="checkbox"
                          testID={`cal-composer-todo-toggle-${item().id}`}
                          accessibilityState={{ checked: item().done }}
                          onPress={() => toggleTodoDraft(item().id)}
                          hoverStyle={{ backgroundColor: p().bgHover }}
                          style={{
                            width: 18,
                            height: 18,
                            borderRadius: p().radius.sm,
                            alignItems: "center",
                            justifyContent: "center",
                            cursor: "pointer",
                            flexShrink: 0,
                          }}
                        >
                          <View
                            style={{
                              width: 13,
                              height: 13,
                              borderWidth: 1,
                              borderRadius: p().radius.sm,
                              borderColor: item().done ? p().green : p().lineStrong,
                              backgroundColor: item().done ? p().greenSolid : "transparent",
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            <If when={item().done}>
                              <SolarIcon name="check" size={9} color="#FFFFFF" />
                            </If>
                          </View>
                        </View>
                        <Input
                          testID={`cal-composer-todo-input-${item().id}`}
                          value={item().text}
                          onChange={(e) => updateTodoDraftText(item().id, e.value)}
                          style={{
                            flex: 1,
                            minWidth: 0,
                            fontFamily: FONT_SANS,
                            fontSize: fs(11.5),
                            color: item().done ? p().textMuted : p().textPrimary,
                            textDecorationLine: item().done ? "line-through" : "none",
                            borderWidth: 0,
                            paddingVertical: 1,
                          }}
                        />
                        <IconButton
                          palette={p}
                          icon="close"
                          size={20}
                          testID={`cal-composer-todo-del-${item().id}`}
                          tooltip={label("calendar.todosDelete")}
                          onPress={() => removeTodoDraft(item().id)}
                        />
                      </View>
                    );
                  }}
                </Each>
              </View>
            </If>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Field
                palette={p}
                testID="cal-composer-todo-new-input"
                value={newTodoText}
                onChange={(v) => newTodoText.set(v)}
                onSubmit={addTodoDraft}
                placeholder={label("calendar.todosPlaceholder")}
                grow
              />
              <TextButton
                palette={p}
                testID="cal-composer-todo-add-btn"
                icon="plus"
                label={label("calendar.todosAdd")}
                disabled={newTodoText().trim().length === 0}
                onPress={addTodoDraft}
              />
            </View>
          </View>

          {/* Conflict alert */}
          <If when={conflicts().length > 0}>
            <Notice
              palette={p}
              tone="danger"
              testID="calendar-conflict-alert"
              title={label("calendar.conflictTitle")}
              lines={() => [...conflictLines(), label("calendar.conflictBlocked")]}
            />
          </If>

          {/* Actions */}
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6 }}>
            <TextButton palette={p} testID="calendar-cancel-edit" label={label("calendar.cancel")} onPress={close} />
            <TextButton
              palette={p}
              testID="calendar-add-btn"
              variant="primary"
              icon={editingId() ? "check" : "plus"}
              label={editingId() ? label("calendar.save") : label("common.add")}
              disabled={!canSave()}
              onPress={save}
            />
          </View>
        </View>
        )}
      />
    </View>
  );
}

/** Signal-like wrapper that runs `after` whenever the value is set. */
function wrapSetter(sig: { (): number; set(v: number): void }, after: () => void) {
  const fn = (() => sig()) as { (): number; set(v: number): void };
  fn.set = (v: number) => {
    sig.set(v);
    after();
  };
  return fn;
}
