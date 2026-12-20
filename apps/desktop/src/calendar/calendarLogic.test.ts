import { expect, test } from "nsh/test";
import {
  bookmarkCategories,
  BOOKMARK_CATEGORY_ALL,
  filterBookmarks,
  isOpenableUrl,
  isRpcUnsupportedError,
  normalizeBookmark,
  normalizeBookmarkList,
  type BookmarkItem,
} from "./bookmarks";
import { addMonths, monthGrid, nthWeekdayOfMonth, setYearMonth, startOfWeek, weekdayOf, yearGrid } from "./dateUtils";
import {
  AGENDA_WINDOW_DAYS,
  buildAgendaWindow,
  conflictingEventIds,
  eventSpanDays,
  eventsOnDate,
  findConflicts,
  formatAgendaDayLabel,
  formatEventRange,
  isAllDayEvent,
  laneSegments,
  layoutBars,
  layoutTimeBlocks,
  normalizeCalendarEvent,
  timedInterval,
  type CalendarEventShape,
} from "./events";
import {
  annotateDay,
  cnDayStatus,
  holidaysOn,
  jpHolidaysOfYear,
  krHolidaysOfYear,
  normalizeHolidayRegions,
  usHolidaysOfYear,
} from "./holidays";
import { chineseDayInfo, lunarToSolar, solarTermDate, solarToLunar } from "./lunar";
import {
  CALENDAR_SWATCH_PALETTES,
  CALENDAR_THEME_SWATCH_PALETTES,
  findCalendarSwatch,
  getThemePalette,
  resolveCalendarColor,
  resolveThemeCalendarPalette,
} from "../theme/nord";

function ev(partial: Partial<CalendarEventShape> & { id: string; date: string }): CalendarEventShape {
  return { time: "09:00", title: partial.id, done: false, ...partial };
}

// ---------------------------------------------------------------------------
// Lunar calendar & solar terms
// ---------------------------------------------------------------------------

test("lunar: Spring Festival (正月初一) matches the published dates 2020–2035", () => {
  const cny: Record<number, string> = {
    2020: "2020-01-25",
    2021: "2021-02-12",
    2022: "2022-02-01",
    2023: "2023-01-22",
    2024: "2024-02-10",
    2025: "2025-01-29",
    2026: "2026-02-17",
    2027: "2027-02-06",
    2028: "2028-01-26",
    2029: "2029-02-13",
    2030: "2030-02-03",
    2031: "2031-01-23",
    2032: "2032-02-11",
    2033: "2033-01-31",
    2034: "2034-02-19",
    2035: "2035-02-08",
  };
  for (const [year, iso] of Object.entries(cny)) {
    expect(lunarToSolar(Number(year), 1, 1)).toBe(iso);
    const lunar = solarToLunar(iso);
    expect(lunar?.month).toBe(1);
    expect(lunar?.day).toBe(1);
    expect(lunar?.isLeap).toBe(false);
  }
});

test("lunar: traditional festivals, leap months and month-name labels", () => {
  expect(chineseDayInfo("2026-06-19").festival).toBe("端午节");
  expect(chineseDayInfo("2026-09-25").festival).toBe("中秋节");
  expect(chineseDayInfo("2025-10-06").festival).toBe("中秋节");
  expect(chineseDayInfo("2024-09-17").festival).toBe("中秋节");
  expect(chineseDayInfo("2026-02-16").festival).toBe("除夕");
  expect(chineseDayInfo("2026-03-03").festival).toBe("元宵节");

  // 2025 闰六月: 2025-07-25 is 闰六月初一 and the cell shows the month name.
  const leap = chineseDayInfo("2025-07-25");
  expect(leap.lunar?.isLeap).toBe(true);
  expect(leap.lunarShort).toBe("闰六月");

  // 初一 shows the month name (冬月 / 正月), other days show the day name.
  expect(chineseDayInfo("2026-12-09").lunarShort).toBe("冬月");
  expect(chineseDayInfo("2026-02-17").lunarShort).toBe("正月");
  expect(chineseDayInfo("2026-12-14").lunarLabel).toBe("冬月初六");
  expect(chineseDayInfo("2026-12-29").lunarShort).toBe("廿一");
});

test("solar terms: 24 节气 on the right days, incl. corrected years", () => {
  expect(solarTermDate(2025, 2)).toBe("2025-02-03"); // 立春
  expect(solarTermDate(2026, 2)).toBe("2026-02-04"); // 立春
  expect(solarTermDate(2026, 3)).toBe("2026-02-18"); // 雨水 (corrected)
  expect(solarTermDate(2021, 23)).toBe("2021-12-21"); // 冬至 (corrected)
  expect(solarTermDate(2026, 23)).toBe("2026-12-22"); // 冬至
  expect(solarTermDate(2023, 6)).toBe("2023-04-05"); // 清明
  expect(solarTermDate(2024, 6)).toBe("2024-04-04"); // 清明
  expect(chineseDayInfo("2026-12-22").solarTerm).toBe("冬至");
});

// ---------------------------------------------------------------------------
// Holidays
// ---------------------------------------------------------------------------

test("China: statutory 休 / 班 markers and subtitles", () => {
  expect(cnDayStatus("2026-02-15").status).toBe("off");
  expect(cnDayStatus("2026-02-23").status).toBe("off");
  expect(cnDayStatus("2026-02-14").status).toBe("work");
  expect(cnDayStatus("2026-10-10").status).toBe("work");
  expect(cnDayStatus("2026-12-14").status).toBe(null);

  const springEve = annotateDay("2026-02-16", ["cn"], "zh");
  expect(springEve.subtitle).toBe("除夕");
  expect(springEve.badge).toBe("off");
  expect(annotateDay("2026-02-28", ["cn"], "zh").badge).toBe("work");
  expect(annotateDay("2026-12-22", ["cn"], "zh").subtitle).toBe("冬至");
  expect(annotateDay("2026-12-14", ["cn"], "zh").subtitle).toBe("初六");
  expect(annotateDay("2026-12-14", ["cn"], "zh").lunarDetail).toBe("冬月初六");

  // Without China enabled there is no lunar subtitle or badge.
  const plain = annotateDay("2026-12-14", [], "zh");
  expect(plain.subtitle).toBe("");
  expect(plain.badge).toBe(null);
});

test("Japan: fixed, Happy-Monday, equinox, substitute and citizens' holidays", () => {
  const jp2026 = jpHolidaysOfYear(2026);
  expect(jp2026.get("2026-01-12")?.zh).toBe("成人之日");
  expect(jp2026.get("2026-02-11")?.zh).toBe("建国纪念日");
  expect(jp2026.get("2026-03-20")?.zh).toBe("春分之日");
  expect(jp2026.get("2026-05-03")?.noteZh).toBe("黄金周");
  expect(jp2026.get("2026-05-06")?.zh).toBe("振替休日"); // 5/3 is a Sunday
  expect(jp2026.get("2026-07-20")?.zh).toBe("海之日");
  expect(jp2026.get("2026-09-21")?.zh).toBe("敬老之日");
  expect(jp2026.get("2026-09-22")?.zh).toBe("国民休日"); // sandwiched before 秋分 9/23
  expect(jp2026.get("2026-11-03")?.zh).toBe("文化之日");
});

test("Korea: lunar Seollal / Chuseok blocks, national days and substitutes", () => {
  const kr2026 = krHolidaysOfYear(2026);
  for (const d of ["2026-02-16", "2026-02-17", "2026-02-18"]) expect(kr2026.get(d)?.en).toBe("Seollal");
  expect(kr2026.get("2026-03-01")?.zh).toBe("三一节");
  expect(kr2026.get("2026-03-02")?.en).toBe("Substitute Holiday"); // 3/1 is a Sunday
  expect(kr2026.get("2026-05-05")?.zh).toBe("儿童节");
  expect(kr2026.get("2026-08-15")?.zh).toBe("光复节");
  for (const d of ["2026-09-24", "2026-09-25", "2026-09-26"]) expect(kr2026.get(d)?.en).toBe("Chuseok");
  expect(kr2026.get("2026-10-09")?.zh).toBe("韩文节");
});

test("United States: floating federal holidays and observed days", () => {
  const us2026 = usHolidaysOfYear(2026);
  expect(us2026.get("2026-01-19")?.en).toBe("Martin Luther King Jr. Day");
  expect(us2026.get("2026-05-25")?.en).toBe("Memorial Day");
  expect(us2026.get("2026-07-03")?.en).toBe("Independence Day (observed)"); // 7/4 is a Saturday
  expect(us2026.get("2026-09-07")?.en).toBe("Labor Day");
  expect(us2026.get("2026-11-26")?.en).toBe("Thanksgiving Day");
  expect(usHolidaysOfYear(2024).get("2024-11-28")?.en).toBe("Thanksgiving Day");
});

test("holidays overlay: regions stack independently, CN lunar keeps the subtitle slot", () => {
  const all = holidaysOn("2026-12-25", ["cn", "jp", "kr", "us"]);
  expect(all.map((h) => h.region)).toEqual(["kr", "us"]);
  const usOnly = annotateDay("2026-11-26", ["us"], "en");
  expect(usOnly.subtitle).toBe("Thanksgiving Day");
  expect(usOnly.highlight).toBe(true);
  // CN festival wins over a foreign holiday on the same day.
  expect(annotateDay("2026-01-01", ["cn", "us"], "zh").subtitle).toBe("元旦");
  // Plain lunar day yields to a foreign holiday name.
  expect(annotateDay("2026-07-20", ["cn", "jp"], "zh").subtitle).toBe("海之日");
  expect(normalizeHolidayRegions(["us", "bogus", "cn", "cn"])).toEqual(["cn", "us"]);
  expect(normalizeHolidayRegions(null)).toEqual(["cn"]);
});

test("date utils: weeks start on Monday, nth weekdays, month clamping", () => {
  expect(weekdayOf("2026-12-14")).toBe(1);
  expect(startOfWeek("2026-12-20")).toBe("2026-12-14");
  expect(nthWeekdayOfMonth(2026, 11, 4, 4)).toBe("2026-11-26");
  expect(nthWeekdayOfMonth(2026, 5, 1, -1)).toBe("2026-05-25");
  expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
  expect(setYearMonth("2026-01-31", 2026, 2)).toBe("2026-02-28");
  expect(setYearMonth("2026-01-31", 2024, 2)).toBe("2024-02-29");
  expect(setYearMonth("2026-12-14", 2028, 5)).toBe("2028-05-14");
  const yrs = yearGrid(2026);
  expect(yrs.length).toBe(12);
  expect(yrs[0]).toBe(2019);
  expect(yrs[11]).toBe(2030);
  const grid = monthGrid("2026-12-14");
  expect(grid.length).toBe(6);
  expect(grid[0]![0]).toBe("2026-11-30");
});

// ---------------------------------------------------------------------------
// Multi-day spans & conflicts
// ---------------------------------------------------------------------------

test("multi-day: a 4-day event spans continuously and co-exists with same-day tasks", () => {
  const sprint = ev({ id: "sprint", date: "2026-12-14", endDate: "2026-12-17", allDay: true, time: "全天" });
  const meeting = ev({ id: "meet", date: "2026-12-15", time: "10:00", endTime: "11:00" });
  const allDayOther = ev({ id: "trip", date: "2026-12-16", allDay: true, time: "全天" });
  expect(eventSpanDays(sprint)).toBe(4);
  expect(eventsOnDate([meeting, sprint, allDayOther], "2026-12-16").map((e) => e.id)).toEqual(["sprint", "trip"]);
  expect(eventsOnDate([meeting, sprint], "2026-12-15").map((e) => e.id)).toEqual(["sprint", "meet"]);

  const week = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"];
  const bars = layoutBars([sprint, allDayOther, meeting], week);
  expect(bars.length).toBe(2);
  const sprintBar = bars.find((b) => b.ev.id === "sprint")!;
  expect([sprintBar.startCol, sprintBar.endCol, sprintBar.lane]).toEqual([0, 3, 0]);
  expect(bars.find((b) => b.ev.id === "trip")!.lane).toBe(1);
  const segs = laneSegments(bars, 0, 7);
  expect(segs.map((s) => [s.kind, s.span])).toEqual([
    ["bar", 4],
    ["gap", 3],
  ]);

  // Crossing into the next week row continues the bar.
  const longer = ev({ id: "long", date: "2026-12-18", endDate: "2026-12-22", allDay: true, time: "全天" });
  const row1 = layoutBars([longer], week)[0]!;
  expect(row1.continuesAfter).toBe(true);
  const row2 = layoutBars([longer], ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"])[0]!;
  expect(row2.continuesBefore).toBe(true);
  expect([row2.startCol, row2.endCol]).toEqual([0, 1]);
});

test("conflicts: timed overlaps conflict, all-day never does, default 60 minutes", () => {
  const a = ev({ id: "a", date: "2026-12-14", time: "14:00", endTime: "15:00" });
  const b = ev({ id: "b", date: "2026-12-14", time: "14:30" }); // no end → 60 min
  const c = ev({ id: "c", date: "2026-12-14", time: "15:00", endTime: "16:00" }); // touches a only at the edge
  const allDay = ev({ id: "d", date: "2026-12-14", allDay: true, time: "全天" });
  const legacyAllDay = ev({ id: "e", date: "2026-12-14", time: "全天" });

  expect(isAllDayEvent(legacyAllDay)).toBe(true);
  expect(findConflicts(b, [a, c, allDay, legacyAllDay]).map((x) => x.id)).toEqual(["a", "c"]);
  expect(findConflicts(c, [a, allDay]).map((x) => x.id)).toEqual([]);
  expect(findConflicts(allDay, [a, b, c])).toEqual([]);
  expect([...conflictingEventIds([a, b, c, allDay, legacyAllDay])].sort()).toEqual(["a", "b", "c"]);

  // Same start time with no end times → conflict.
  const s1 = ev({ id: "s1", date: "2026-12-15", time: "09:00" });
  const s2 = ev({ id: "s2", date: "2026-12-15", time: "09:00" });
  expect(findConflicts(s1, [s2]).map((x) => x.id)).toEqual(["s2"]);
  // Editing an event never conflicts with itself.
  expect(findConflicts(s1, [s1], "s1")).toEqual([]);
});

test("conflicts: cross-day timed spans use absolute timestamps", () => {
  const overnight = ev({ id: "night", date: "2026-12-14", endDate: "2026-12-16", time: "20:00", endTime: "08:00" });
  const iv = timedInterval(overnight)!;
  expect(iv.end - iv.start).toBe(36 * 60);
  const inside = ev({ id: "in", date: "2026-12-15", time: "12:00", endTime: "13:00" });
  const after = ev({ id: "after", date: "2026-12-16", time: "08:00", endTime: "09:00" });
  expect(findConflicts(inside, [overnight]).map((x) => x.id)).toEqual(["night"]);
  expect(findConflicts(after, [overnight])).toEqual([]);
  expect(formatEventRange(overnight, "全天")).toBe("12-14 20:00 → 12-16 08:00");
  expect(formatEventRange(ev({ id: "x", date: "2026-12-14", time: "14:00" }), "全天")).toBe("14:00–15:00");
});

test("time grid: overlapping blocks share columns, sequential ones reuse the full width", () => {
  const a = ev({ id: "a", date: "2026-12-14", time: "09:00", endTime: "10:30" });
  const b = ev({ id: "b", date: "2026-12-14", time: "10:00", endTime: "11:00" });
  const c = ev({ id: "c", date: "2026-12-14", time: "13:00" });
  const blocks = layoutTimeBlocks([a, b, c], "2026-12-14");
  const byId = Object.fromEntries(blocks.map((x) => [x.ev.id, x]));
  expect([byId.a!.column, byId.a!.columns]).toEqual([0, 2]);
  expect([byId.b!.column, byId.b!.columns]).toEqual([1, 2]);
  expect([byId.c!.column, byId.c!.columns]).toEqual([0, 1]);
  expect([byId.c!.startMin, byId.c!.endMin]).toEqual([780, 840]);
});

test("normalizeCalendarEvent: keeps extended fields, drops invalid ones (old daemon payloads stay valid)", () => {
  const legacy = normalizeCalendarEvent({ id: "1", date: "2026-12-14", time: "10:00", title: "x", done: 0 });
  expect(legacy.endDate).toBeUndefined();
  expect(legacy.allDay).toBeUndefined();
  const ext = normalizeCalendarEvent({
    id: "2",
    date: "2026-12-14",
    endDate: "2026-12-17",
    endTime: "18:00",
    allDay: true,
    title: "y",
  });
  expect([ext.endDate, ext.endTime, ext.allDay]).toEqual(["2026-12-17", "18:00", true]);
  const bad = normalizeCalendarEvent({ id: "3", date: "2026-12-14", endDate: "2026-12-01", endTime: "late", title: "z" });
  expect(bad.endDate).toBeUndefined();
  expect(bad.endTime).toBeUndefined();
});

test("buildAgendaWindow: groups [anchor, anchor+7] by day and folds >7d future events", () => {
  const events: CalendarEventShape[] = [
    ev({ id: "past", date: "2026-12-12", time: "09:00" }),
    ev({ id: "ongoing", date: "2026-12-13", endDate: "2026-12-16", allDay: true, time: "全天" }),
    ev({ id: "d0-late", date: "2026-12-14", time: "15:00" }),
    ev({ id: "d0-early", date: "2026-12-14", time: "09:00" }),
    ev({ id: "d1", date: "2026-12-15", time: "10:00" }),
    ev({ id: "d7-edge", date: "2026-12-21", time: "18:00" }),
    ev({ id: "d8-later", date: "2026-12-22", time: "09:00" }),
    ev({ id: "d20-later", date: "2027-01-03", time: "11:00" }),
  ];

  const win = buildAgendaWindow(events, "2026-12-14");
  expect(AGENDA_WINDOW_DAYS).toBe(7);
  expect(win.windowEnd).toBe("2026-12-21");
  expect(win.upcomingGroups.map((g) => g.date)).toEqual(["2026-12-14", "2026-12-15", "2026-12-21"]);
  // Ongoing multi-day bar is placed once on anchorDate ahead of timed events.
  expect(win.upcomingGroups[0]!.events.map((e) => e.id)).toEqual(["ongoing", "d0-early", "d0-late"]);
  expect(win.upcomingCount).toBe(5);
  expect(win.laterGroups.map((g) => g.date)).toEqual(["2026-12-22", "2027-01-03"]);
  expect(win.laterCount).toBe(2);

  // Clicking a far-future date shifts the window so that day's events appear immediately at the top.
  const farWin = buildAgendaWindow(events, "2026-12-22");
  expect(farWin.upcomingGroups.map((g) => g.date)).toEqual(["2026-12-22"]);
  expect(farWin.upcomingGroups[0]!.events.map((e) => e.id)).toEqual(["d8-later"]);
  expect(farWin.laterGroups.map((g) => g.date)).toEqual(["2027-01-03"]);
});

test("formatAgendaDayLabel: relative today/tomorrow/in-2-days and cross-year formatting", () => {
  expect(formatAgendaDayLabel("2026-12-14", "2026-12-14", "zh")).toEqual({
    primary: "今天",
    secondary: "12月14日 周一",
  });
  expect(formatAgendaDayLabel("2026-12-15", "2026-12-14", "zh")).toEqual({
    primary: "明天",
    secondary: "12月15日 周二",
  });
  expect(formatAgendaDayLabel("2026-12-16", "2026-12-14", "zh")).toEqual({
    primary: "后天",
    secondary: "12月16日 周三",
  });
  expect(formatAgendaDayLabel("2026-12-18", "2026-12-14", "zh")).toEqual({
    primary: "12月18日 周五",
  });
  expect(formatAgendaDayLabel("2027-01-03", "2026-12-14", "zh")).toEqual({
    primary: "2027年1月3日 周日",
  });
  expect(formatAgendaDayLabel("2026-12-14", "2026-12-14", "en")).toEqual({
    primary: "Today",
    secondary: "Mon, Dec 14",
  });
  expect(formatAgendaDayLabel("2027-01-03", "2026-12-14", "en")).toEqual({
    primary: "Sun, Jan 3, 2027",
  });
});

// ---------------------------------------------------------------------------
// Swatches & bookmarks
// ---------------------------------------------------------------------------

test("swatches: Executive CMF + Swiss Editorial with dark-mode renditions; custom hex passes through", () => {
  expect(CALENDAR_SWATCH_PALETTES.map((p) => p.id)).toEqual(["executive", "swiss"]);
  expect(CALENDAR_SWATCH_PALETTES[0]!.colors.length).toBe(9);
  expect(CALENDAR_SWATCH_PALETTES[1]!.colors.length).toBe(7);
  expect(resolveCalendarColor("#3B4FD2", "dark")).toBe("#7A8CE8");
  expect(resolveCalendarColor("#3B4FD2", "light")).toBe("#3B4FD2");
  expect(resolveCalendarColor("#c3383b", "dark")).toBe("#D95356");
  expect(resolveCalendarColor("#89B4FA", "dark")).toBe("#89B4FA"); // legacy color untouched
  expect(resolveCalendarColor(undefined, "light")).toBe("#4A90E2");
  expect(findCalendarSwatch("#e94560")?.swatch.label).toBe("Crimson Signal");
  expect(findCalendarSwatch("#123456")).toBeNull();

  // Per-theme 8-swatch palettes: every ANNA theme maps to 8 fixed absolute hexes (never altered by mode/theme switches)
  expect(CALENDAR_THEME_SWATCH_PALETTES.length).toBe(8);
  for (const pal of CALENDAR_THEME_SWATCH_PALETTES) {
    expect(pal.colors.length).toBe(8);
    for (const sw of pal.colors) {
      expect(resolveCalendarColor(sw.hex, "light").toUpperCase()).toBe(sw.hex.toUpperCase());
      expect(resolveCalendarColor(sw.hex, "dark").toUpperCase()).toBe(sw.hex.toUpperCase());
    }
  }
  const forestPal = getThemePalette("light", "forest", "morning-gold", 6, { triRolePresetId: "forest" });
  expect(resolveThemeCalendarPalette(forestPal).id).toBe("forest");
  expect(resolveThemeCalendarPalette(forestPal).name).toBe("Forest");
  const legacyPal = getThemePalette("dark", "nord", "frost", 6);
  expect(resolveThemeCalendarPalette(legacyPal).id).toBe("forest");
  const oceanPal = getThemePalette("light", "ocean", "coral-orange", 6, { triRolePresetId: "ocean" });
  expect(resolveThemeCalendarPalette(oceanPal).id).toBe("ocean");
  expect(findCalendarSwatch("#C89B2B")?.swatch.label).toBe("Morning Gold");
});

test("bookmarks: normalize, filter by category + keywords, unsupported-RPC detection", () => {
  const raw = [
    { id: "1", title: "Prompt 分层", category: "Prompt", summary: "system prompt caching", tags: ["cache"], createdAt: 2 },
    { id: "2", title: "视频分镜工作流", category: "视频工作流", summary: "storyboard", url: "https://x.dev/a", createdAt: 3 },
    { id: "3", title: "", category: "Prompt", summary: "dropped" },
    { id: "1", title: "dup", category: "Prompt", summary: "dup" },
    { id: "4", title: "自定义", category: "读书", summary: "", tags: "a, b #c", createdAt: 1 },
  ];
  const list = normalizeBookmarkList(raw);
  expect(list.map((b) => b.id)).toEqual(["2", "1", "4"]);
  expect(list.find((b) => b.id === "4")!.tags).toEqual(["a", "b", "c"]);
  expect(bookmarkCategories(list)).toContain("读书");
  expect(filterBookmarks(list, { category: "Prompt" }).map((b) => b.id)).toEqual(["1"]);
  expect(filterBookmarks(list, { category: BOOKMARK_CATEGORY_ALL, query: "CACHE" }).map((b) => b.id)).toEqual(["1"]);
  expect(filterBookmarks(list, { query: "x.dev storyboard" }).map((b) => b.id)).toEqual(["2"]);
  expect(normalizeBookmark({ id: "z" })).toBeNull();
  const ok = normalizeBookmark({ id: "z", title: "t", category: "", summary: 1 }) as BookmarkItem;
  expect(ok.category).toBe("未分类");
  expect(ok.summary).toBe("");
  expect(isOpenableUrl("https://a.b/c")).toBe(true);
  expect(isOpenableUrl("mailto:hi@example.com")).toBe(true);
  expect(isOpenableUrl("file:///E:/docs/spec.md")).toBe(true);
  expect(isOpenableUrl("file:///E:/designs/scene.amf")).toBe(true);
  expect(isOpenableUrl("C:\\Workspace\\report.md")).toBe(true);
  expect(isOpenableUrl("/Users/demo/notes.md")).toBe(true);
  expect(isOpenableUrl("javascript:alert(1)")).toBe(false);
  expect(isOpenableUrl("plain-note")).toBe(false);
  expect(isRpcUnsupportedError(new Error("RPC method not found: bookmark.list"))).toBe(true);
  expect(isRpcUnsupportedError(new Error("Daemon not connected for RPC: bookmark.list"))).toBe(true);
  expect(isRpcUnsupportedError(new Error("RPC timeout (8000ms): bookmark.list"))).toBe(false);
});
