import { expect, open, test } from "nsh/test";
import { addDays, monthGrid, parseIso } from "../calendar/dateUtils";
import { todayIsoDate } from "../client/mockData";
import { calendarPageKey, calendarTitle } from "./CalendarPane";
import { openBookmarkTarget } from "./calendar/BookmarkPanel";
import { HOUR_HEIGHT, minutesToHm, resolveTimeGridSelection } from "./calendar/CalendarViews";
import { nextStepperDigits } from "./calendar/EventComposer";

async function openCalendar() {
  const app = await open("../../App.demo.tsx", { width: 1440, height: 900, platform: "windows" });
  await app.press("id:topbar-calendar-btn");
  await app.wait(200);
  expect(app.layout("id:right-calendar-pane")).not.toBeNull();
  return app;
}

test("calendarTitle: month / week / day toolbar labels in zh and en", () => {
  expect(calendarTitle("month", "2026-12-14", "zh")).toBe("2026年12月");
  expect(calendarTitle("month", "2026-12-14", "en")).toBe("Dec 2026");
  expect(calendarTitle("week", "2026-12-16", "zh")).toBe("12月14日 – 20日");
  expect(calendarTitle("week", "2026-12-30", "zh")).toBe("12月28日 – 1月3日");
  expect(calendarTitle("day", "2026-12-14", "zh")).toBe("12月14日 周一");
});

test("time stepper typing: full field restarts with the inserted digits regardless of caret", () => {
  // Native field reset to the controlled text between keys
  expect(nextStepperDigits("14", "14", "141")).toBe("1");
  expect(nextStepperDigits("1", "141", "10")).toBe("10");
  // Native field keeps accumulating
  expect(nextStepperDigits("1", "141", "1410")).toBe("10");
  // Caret at the start of a full field
  expect(nextStepperDigits("14", "14", "114")).toBe("1");
  // Deleting / select-all + type
  expect(nextStepperDigits("14", "14", "")).toBe("");
  expect(nextStepperDigits("14", "14", "9")).toBe("9");
  expect(nextStepperDigits("00", "00", "003")).toBe("3");
  expect(nextStepperDigits("3", "003", "0030")).toBe("30");
});

test("Calendar: multi-day bar spans the month row, week/day views show all-day lanes and time blocks", async () => {
  const app = await openCalendar();
  const texts = app.texts().join("\n");
  // Demo seeds a 4-day all-day sprint starting today.
  expect(texts).toContain("QuairMatrix · 日历 2.0 联调冲刺（跨 4 天）");
  expect(app.layout("id:cal-month-view")).not.toBeNull();

  await app.press("id:cal-view-week");
  await app.wait(100);
  expect(app.layout("id:cal-week-view-allday")).not.toBeNull();
  expect(app.layout("id:cal-block-cal-1")).not.toBeNull();

  await app.press("id:cal-view-day");
  await app.wait(100);
  expect(app.layout("id:cal-day-view")).not.toBeNull();
  expect(app.layout("id:cal-block-cal-2")).not.toBeNull();

  // Navigation pages the day view.
  const before = app.texts().join("\n");
  await app.press("id:calendar-nav-next");
  await app.wait(60);
  expect(app.texts().join("\n")).not.toBe(before);
  await app.press("id:calendar-today-btn");
  await app.press("id:cal-view-month");
});

test("Calendar: composer defaults collapsed, smoothly reveals on click with rotating chevron, collapses on toggle/cancel/submit", async () => {
  const app = await openCalendar();

  // Collapsed by default: trigger bar visible & aria-expanded=false, form body hidden inside Collapsible
  expect(app.layout("id:calendar-composer-toggle")).not.toBeNull();
  expect(app.layout("id:calendar-composer-chevron")).not.toBeNull();
  expect(app.accessibility("id:calendar-composer-toggle")?.expanded).toBe(false);
  expect(app.layout("id:calendar-composer")).toBeNull();

  // Agenda items render circular color dots without heavy side bars
  expect(app.layout("id:cal-event-dot-cal-1")).not.toBeNull();

  // Expand -> persistent trigger stays mounted with expanded=true, body reveals cleanly
  await app.press("id:calendar-composer-toggle");
  await app.wait(60);
  expect(app.layout("id:calendar-composer-toggle")).not.toBeNull();
  expect(app.accessibility("id:calendar-composer-toggle")?.expanded).toBe(true);
  expect(app.layout("id:calendar-composer")).not.toBeNull();
  expect(app.layout("id:calendar-color-row")).not.toBeNull();
  // Full theme swatch popover is closed until opened
  expect(app.layout("id:calendar-color-popover")).toBeNull();
  expect(app.layout("id:cal-palette-forest")).toBeNull();

  // Primary row renders active theme's 8 swatches (default Ocean); clicking a dot selects immediately
  await app.press("id:cal-quick-color-oc-ocean-blue");
  expect(app.accessibility("id:cal-quick-color-oc-ocean-blue")?.selected).toBe(true);

  // Open More Colors popover -> shows theme switcher tabs + grouped 8-swatch palettes + custom hex
  await app.press("id:calendar-color-picker-btn");
  await app.wait(60);
  expect(app.layout("id:calendar-color-popover")).not.toBeNull();
  expect(app.layout("id:calendar-color-theme-tabs")).not.toBeNull();
  expect(app.layout("id:cal-palette-forest")).not.toBeNull();
  expect(app.layout("id:cal-palette-ocean")).not.toBeNull();
  expect(app.layout("id:calendar-custom-color-input")).not.toBeNull();
  // Filter to Forest theme 8-swatch group (non-active theme) and pick Morning Gold (#C89B2B) -> saves absolute hex & closes popover
  await app.press("id:cal-palette-tab-forest");
  expect(app.layout("id:cal-palette-forest")).not.toBeNull();
  expect(app.layout("id:cal-palette-ocean")).toBeNull();
  await app.press("id:cal-color-fr-morning-gold");
  await app.wait(60);
  expect(app.layout("id:calendar-color-popover")).toBeNull();
  expect(app.texts()).toContain("Morning Gold");

  // Cancel collapses composer cleanly
  await app.press("id:calendar-cancel-edit");
  await app.wait(60);
  expect(app.layout("id:calendar-composer")).toBeNull();
  expect(app.accessibility("id:calendar-composer-toggle")?.expanded).toBe(false);

  // Clicking an existing event auto-expands the composer in edit mode
  await app.press("id:cal-event-edit-cal-1");
  await app.wait(60);
  expect(app.layout("id:calendar-composer")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("编辑日程");
  // Clicking the trigger bar again smoothly collapses it back
  await app.press("id:calendar-composer-toggle");
  await app.wait(60);
  expect(app.layout("id:calendar-composer")).toBeNull();
  expect(app.accessibility("id:calendar-composer-toggle")?.expanded).toBe(false);
});

test("Calendar: shows grouped 7-day agenda by default and folds >7d events until expanded", async () => {
  const app = await openCalendar();

  // Upcoming 7 days: today (cal-1, cal-6), tomorrow (cal-4), day+3 (cal-5) are all shown grouped by date
  expect(app.layout("id:cal-upcoming-list")).not.toBeNull();
  expect(app.layout("id:cal-event-cal-1")).not.toBeNull();
  expect(app.layout("id:cal-event-cal-4")).not.toBeNull();
  expect(app.layout("id:cal-event-cal-5")).not.toBeNull();
  const initialTexts = app.texts().join("\n");
  expect(initialTexts).toContain("今天");
  expect(initialTexts).toContain("明天");

  // Day+10 event (cal-7) is folded by default behind the >7d toggle
  expect(app.layout("id:cal-later-toggle")).not.toBeNull();
  expect(app.accessibility("id:cal-later-toggle")?.expanded).toBe(false);
  expect(app.layout("id:cal-later-list")).toBeNull();
  expect(app.layout("id:cal-event-cal-7")).toBeNull();
  expect(initialTexts).toContain("7 天后还有 1 条日程");

  // Expand >7d toggle -> reveals cal-7; toggle again -> folds back
  await app.press("id:cal-later-toggle");
  await app.wait(60);
  expect(app.accessibility("id:cal-later-toggle")?.expanded).toBe(true);
  expect(app.layout("id:cal-later-chevron")).not.toBeNull();
  expect(app.layout("id:cal-later-list")).not.toBeNull();
  expect(app.layout("id:cal-event-cal-7")).not.toBeNull();

  await app.press("id:cal-later-toggle");
  await app.wait(60);
  expect(app.accessibility("id:cal-later-toggle")?.expanded).toBe(false);
  expect(app.layout("id:cal-later-list")).toBeNull();

  // Clicking a far-future date cell (day+10) on the month grid brings cal-7 into the upcoming list
  const farIso = addDays(todayIsoDate(), 10);
  await app.press(`id:cal-day-${farIso}`);
  await app.wait(60);
  expect(app.layout("id:cal-later-toggle")).toBeNull();
  expect(app.layout("id:cal-event-cal-7")).not.toBeNull();
});

test("Calendar: creating a 4-day all-day event and a same-day timed task; overlapping timed task is blocked", async () => {
  const app = await openCalendar();
  await app.press("id:calendar-composer-toggle");
  await app.wait(60);

  // Timed by default: time pickers visible
  expect(app.layout("id:calendar-time-row")).not.toBeNull();

  // Toggle All-day ON -> hides time pickers
  await app.press("id:calendar-allday-toggle");
  await app.wait(60);
  expect(app.layout("id:calendar-time-row")).toBeNull();

  await app.press("id:calendar-span-inc");
  await app.press("id:calendar-span-inc");
  await app.press("id:calendar-span-inc");
  expect(app.texts().join("\n")).toContain("持续 4 天");
  await app.type("id:calendar-new-title-input", "四天封闭开发");
  await app.press("id:calendar-add-btn");
  await app.wait(60);
  expect(app.texts().join("\n")).toContain("四天封闭开发");
  // Submitting collapses the composer back down
  expect(app.layout("id:calendar-composer")).toBeNull();
  expect(app.layout("id:calendar-composer-toggle")).not.toBeNull();

  // Re-open for a timed task: 10:15 overlaps the demo 10:00 item -> blocked with a conflict notice.
  await app.press("id:calendar-composer-toggle");
  await app.wait(60);
  expect(app.layout("id:calendar-time-row")).not.toBeNull();
  await app.type("id:calendar-hour-input", "10");
  await app.type("id:calendar-minute-input", "15");
  await app.type("id:calendar-new-title-input", "冲突测试");
  await app.wait(60);
  expect(app.layout("id:calendar-conflict-alert")).not.toBeNull();
  expect(app.accessibility("id:calendar-add-btn")?.disabled).toBe(true);

  // One-click All-day hides time pickers and clears time conflict.
  await app.press("id:calendar-allday-toggle");
  await app.wait(60);
  expect(app.layout("id:calendar-time-row")).toBeNull();
  expect(app.layout("id:calendar-conflict-alert")).toBeNull();
  expect(app.accessibility("id:calendar-add-btn")?.disabled).toBe(false);
});

test("Calendar: holiday dropdown toggles regions independently", async () => {
  const app = await openCalendar();
  await app.press("id:calendar-holiday-btn");
  await app.wait(60);
  expect(app.layout("id:calendar-holiday-menu")).not.toBeNull();
  expect(app.accessibility("id:calendar-holiday-cn")?.checked).toBe("true");
  expect(app.accessibility("id:calendar-holiday-jp")?.checked).toBe("false");
  await app.press("id:calendar-holiday-jp");
  await app.press("id:calendar-holiday-us");
  expect(app.accessibility("id:calendar-holiday-jp")?.checked).toBe("true");
  expect(app.accessibility("id:calendar-holiday-us")?.checked).toBe("true");
  await app.press("id:calendar-holiday-cn");
  expect(app.accessibility("id:calendar-holiday-cn")?.checked).toBe("false");
});

test("Calendar 收藏区: list, filter, search, add, open link, expand and delete", async () => {
  const app = await openCalendar();
  await app.press("id:calendar-section-bookmarks");
  await app.wait(100);
  expect(app.layout("id:calendar-bookmarks")).not.toBeNull();
  expect(app.layout("id:right-native-calendar")).toBeNull();
  expect(app.layout("id:bookmark-item-bm-demo-1")).not.toBeNull();
  expect(app.layout("id:bookmark-item-bm-demo-2")).not.toBeNull();

  // Category filter
  await app.press("id:bookmark-cat-Agent架构");
  expect(app.layout("id:bookmark-item-bm-demo-1")).toBeNull();
  expect(app.layout("id:bookmark-item-bm-demo-2")).not.toBeNull();
  await app.press("id:bookmark-cat-all");

  // Keyword search
  await app.type("id:bookmark-search-input", "缓存");
  await app.wait(40);
  expect(app.layout("id:bookmark-item-bm-demo-1")).not.toBeNull();
  expect(app.layout("id:bookmark-item-bm-demo-3")).toBeNull();
  await app.clear("id:bookmark-search-input");

  // Source link opens in the system browser
  await app.press("id:bookmark-link-bm-demo-1");
  expect(app.openedUrls()).toContain("https://docs.anthropic.com/");

  // Add
  await app.press("id:bookmark-add-btn");
  expect(app.layout("id:bookmark-form")).not.toBeNull();
  await app.type("id:bookmark-form-title", "生图 Skill：分镜一致性");
  await app.press("id:bookmark-form-cat-生图Skill");
  await app.type("id:bookmark-form-url", "https://example.com/skill");
  await app.type("id:bookmark-form-summary", "固定角色种子 + 参考图权重，保证多镜头角色一致。");
  await app.type("id:bookmark-form-tags", "seed, consistency");
  await app.press("id:bookmark-form-save");
  await app.wait(60);
  expect(app.layout("id:bookmark-form")).toBeNull();
  const afterAdd = app.texts().join("\n");
  expect(afterAdd).toContain("生图 Skill：分镜一致性");
  expect(afterAdd).toContain("#consistency");

  // Delete needs a confirming second press
  await app.press("id:bookmark-delete-bm-demo-3");
  expect(app.layout("id:bookmark-item-bm-demo-3")).not.toBeNull();
  await app.press("id:bookmark-delete-bm-demo-3");
  await app.wait(40);
  expect(app.layout("id:bookmark-item-bm-demo-3")).toBeNull();

  // Back to schedule
  await app.press("id:calendar-section-schedule");
  expect(app.layout("id:right-native-calendar")).not.toBeNull();
});

test("Calendar: year-month quick picker jumps months/years, outside dates are lighter, rapid flip slides cleanly, and holiday uses palm-tree icon", async () => {
  expect(calendarPageKey("month", "2026-12-14")).toBe("2026-12");
  expect(calendarPageKey("week", "2026-12-16")).toBe("2026-12-14");
  expect(calendarPageKey("day", "2026-12-16")).toBe("2026-12-16");

  const app = await openCalendar();

  // Holiday button renders vacation palm-tree icon slot
  expect(app.layout("id:calendar-holiday-icon")).not.toBeNull();

  // Outside-month cells have significantly lighter opacity than in-month cells
  const todayIso = todayIsoDate();
  const { m: curM } = parseIso(todayIso);
  const allMonthCells = monthGrid(todayIso).flat();
  const outsideIso = allMonthCells.find((iso) => parseIso(iso).m !== curM)!;
  const inMonthIso = allMonthCells.find((iso) => parseIso(iso).m === curM && iso !== todayIso)!;
  expect(app.viewStyle(`id:cal-day-${outsideIso}`)?.opacity).toBeLessThan(0.5);
  expect(app.viewStyle(`id:cal-day-${outsideIso}`)?.effectiveOpacity).toBeLessThan(0.5);
  expect(app.viewStyle(`id:cal-day-${inMonthIso}`)?.opacity).toBe(1);

  // Year-Month quick picker opens on title click (without redundant dropdown chevron), switches year grid & jumps to a target month
  expect(app.layout("id:calendar-ym-chevron")).toBeNull();
  expect(app.layout("id:calendar-ym-popover")).toBeNull();
  expect(app.accessibility("id:calendar-ym-trigger")?.expanded).toBe(false);
  await app.press("id:calendar-ym-trigger");
  await app.wait(60);
  expect(app.accessibility("id:calendar-ym-trigger")?.expanded).toBe(true);
  expect(app.layout("id:calendar-ym-popover")).not.toBeNull();
  expect(app.layout("id:calendar-ym-month-grid")).not.toBeNull();
  expect(app.layout("id:cal-ym-month-1")).not.toBeNull();
  expect(app.layout("id:cal-ym-month-12")).not.toBeNull();

  // Toggle to 12-year grid, pick 2028, then pick May -> jumps to 2028年5月 and closes popover
  await app.press("id:calendar-ym-year-toggle");
  await app.wait(40);
  expect(app.layout("id:calendar-ym-year-grid")).not.toBeNull();
  await app.press("id:cal-ym-year-2028");
  await app.wait(40);
  expect(app.layout("id:calendar-ym-month-grid")).not.toBeNull();
  await app.press("id:cal-ym-month-5");
  await app.wait(260);
  expect(app.layout("id:calendar-ym-popover")).toBeNull();
  expect(app.texts().join("\n")).toContain("2028年5月");
  expect(app.viewStyle("id:calendar-slide-stage")?.opacity).toBe(1);

  // Rapid consecutive month flips settle cleanly without stalling
  await app.press("id:calendar-nav-next");
  await app.press("id:calendar-nav-next");
  await app.press("id:calendar-nav-prev");
  await app.wait(280);
  expect(app.texts().join("\n")).toContain("2028年6月");
  expect(app.viewStyle("id:calendar-slide-stage")?.opacity).toBe(1);

  // Week view rapid flips also settle cleanly
  await app.press("id:cal-view-week");
  await app.wait(60);
  await app.press("id:calendar-nav-next");
  await app.press("id:calendar-nav-prev");
  await app.wait(280);
  expect(app.viewStyle("id:calendar-slide-stage")?.opacity).toBe(1);
});

test("C-151 Calendar: week/day time grid click, all-day click, and drag range selection pop in-place quick-create card & save on Enter", async () => {
  // 1. Pure snapping & range math
  expect(minutesToHm(9 * 60)).toBe("09:00");
  expect(minutesToHm(9 * 60 + 30)).toBe("09:30");
  expect(minutesToHm(24 * 60)).toBe("23:59");
  // Clicking upper half or center of 10:00 hour slot -> 10:00-11:00
  expect(resolveTimeGridSelection(10 * HOUR_HEIGHT + HOUR_HEIGHT / 2, 10 * HOUR_HEIGHT + HOUR_HEIGHT / 2, false)).toEqual({
    startMin: 10 * 60,
    endMin: 11 * 60,
  });
  // Clicking lower half of 10:00 hour slot -> 10:30-11:30
  expect(resolveTimeGridSelection(10 * HOUR_HEIGHT + HOUR_HEIGHT * 0.75, 10 * HOUR_HEIGHT + HOUR_HEIGHT * 0.75, false)).toEqual({
    startMin: 10 * 60 + 30,
    endMin: 11 * 60 + 30,
  });
  // Dragging 09:00 -> 11:00 (2 hours) -> 09:00-11:00
  expect(resolveTimeGridSelection(9 * HOUR_HEIGHT, 11 * HOUR_HEIGHT, true)).toEqual({
    startMin: 9 * 60,
    endMin: 11 * 60,
  });
  // Dragging upward 11:00 -> 09:30 -> 09:30-11:00
  expect(resolveTimeGridSelection(11 * HOUR_HEIGHT, 9.5 * HOUR_HEIGHT, true)).toEqual({
    startMin: 9 * 60 + 30,
    endMin: 11 * 60,
  });

  // 2. Interactive Day view: single-click hour slot -> quick-create card -> Enter saves immediately
  const app = await openCalendar();
  const today = todayIsoDate();
  await app.press("id:cal-view-day");
  await app.wait(80);

  await app.press(`id:cal-grid-slot-${today}-8`);
  await app.wait(40);
  expect(app.layout("id:cal-quick-create-card")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("08:00–09:00");
  await app.type("id:cal-quick-create-input", "早会同步");
  await app.submit("id:cal-quick-create-input");
  await app.wait(60);
  expect(app.layout("id:cal-quick-create-card")).toBeNull();
  expect(app.texts().join("\n")).toContain("早会同步");

  // 3. Interactive Day view: click All-Day row -> quick-create defaults to all-day -> Enter saves
  await app.press(`id:cal-allday-slot-${today}`);
  await app.wait(40);
  expect(app.layout("id:cal-quick-create-card")).not.toBeNull();
  expect(app.accessibility("id:cal-quick-create-allday")?.selected).toBe(true);
  await app.type("id:cal-quick-create-input", "版本发布日");
  await app.submit("id:cal-quick-create-input");
  await app.wait(60);
  expect(app.layout("id:cal-quick-create-card")).toBeNull();
  expect(app.texts().join("\n")).toContain("版本发布日");

  // 4. Interactive Week view: drag down 2 hours across time grid -> quick-create card shows dragged range -> Enter saves
  await app.press("id:cal-view-week");
  await app.wait(80);
  await app.drag(`id:cal-grid-slot-${today}-14`, { y: HOUR_HEIGHT * 2 }, { hold: 0 });
  await app.wait(60);
  expect(app.layout("id:cal-quick-create-card")).not.toBeNull();
  expect(app.layout("id:cal-quick-selection-highlight")).not.toBeNull();
  await app.type("id:cal-quick-create-input", "深度评审两小时");
  await app.submit("id:cal-quick-create-input");
  await app.wait(60);
  expect(app.layout("id:cal-quick-create-card")).toBeNull();
  expect(app.texts().join("\n")).toContain("深度评审两小时");
});

test("Calendar 收藏区: local file:/// & absolute paths reuse MarkdownMessage routing and card text is selectable", async () => {
  // 1. Pure routing matrix for openBookmarkTarget (file:///, local paths, plugin-associated .amf, images, PDFs, web URLs)
  const calls: Array<{ kind: string; arg: string }> = [];
  const fakeStore = {
    hasPluginFileAssociation: (p: string) => p.toLowerCase().endsWith(".amf"),
    tryOpenFileWithPlugin: async (p: string) => {
      calls.push({ kind: "plugin", arg: p });
      return true;
    },
    openLocalFilePreview: async (p: string) => {
      calls.push({ kind: "right_pane", arg: p });
      return true;
    },
    openLocalFilePath: async (p: string, mode?: string) => {
      calls.push({ kind: mode ? `local:${mode}` : "local", arg: p });
      return true;
    },
    openLocalImageLightbox: async (p: string) => {
      calls.push({ kind: "image", arg: p });
    },
  };
  const fakeExternal = async (u: string) => {
    calls.push({ kind: "external", arg: u });
    return true;
  };

  expect(openBookmarkTarget("file:///E:/docs/guide.md", fakeStore, fakeExternal).kind).toBe("right_pane");
  expect(openBookmarkTarget("E:\\docs\\app.ts", fakeStore, fakeExternal).kind).toBe("right_pane");
  expect(openBookmarkTarget("file:///E:/designs/scene.amf", fakeStore, fakeExternal).kind).toBe("plugin_file");
  expect(openBookmarkTarget("file:///E:/shots/ui.png", fakeStore, fakeExternal).kind).toBe("image");
  expect(openBookmarkTarget("file:///E:/docs/spec.pdf", fakeStore, fakeExternal).kind).toBe("local_file");
  expect(openBookmarkTarget("https://docs.anthropic.com/", fakeStore, fakeExternal).kind).toBe("external_url");
  expect(openBookmarkTarget("mailto:hi@example.com", fakeStore, fakeExternal).kind).toBe("external_url");
  expect(openBookmarkTarget("javascript:alert(1)", fakeStore, fakeExternal).kind).toBe("none");

  expect(calls).toEqual([
    { kind: "right_pane", arg: "E:\\docs\\guide.md" },
    { kind: "right_pane", arg: "E:\\docs\\app.ts" },
    { kind: "plugin", arg: "E:\\designs\\scene.amf" },
    { kind: "image", arg: "E:\\shots\\ui.png" },
    { kind: "local", arg: "E:\\docs\\spec.pdf" },
    { kind: "external", arg: "https://docs.anthropic.com/" },
    { kind: "external", arg: "mailto:hi@example.com" },
  ]);

  // 2. UI verification: card title/url/summary render, expanded Markdown renders cleanly without raw `**`, and file:/// link opens RightPane preview
  const app = await openCalendar();
  await app.press("id:calendar-section-bookmarks");
  await app.wait(80);

  expect(app.layout("id:bookmark-title-bm-demo-1")).not.toBeNull();
  expect(app.layout("id:bookmark-summary-bm-demo-1")).not.toBeNull();
  expect(app.layout("id:bookmark-url-text-bm-demo-1")).not.toBeNull();

  // Add a local file:/// bookmark with a long Markdown summary and verify expand + local file preview routing
  await app.press("id:bookmark-add-btn");
  await app.type("id:bookmark-form-title", "本地架构决策文档");
  await app.type("id:bookmark-form-url", "file:///E:/docs/DECISIONS.md");
  await app.type(
    "id:bookmark-form-summary",
    "**核心结论**：所有跨端 DTO 与算法收口到 `packages/shared`，展开后应做真实 Markdown 渲染且支持鼠标框选复制。",
  );
  await app.press("id:bookmark-form-save");
  await app.wait(80);

  const allTexts = app.texts().join("\n");
  expect(allTexts).toContain("本地架构决策文档");
  expect(allTexts).toContain("file:///E:/docs/DECISIONS.md");

  // Expand the long summary -> MarkdownMessage renders bold/code without exposing raw `**`
  await app.press("text:展开");
  await app.wait(60);
  const expandedTexts = app.texts().join("\n");
  expect(expandedTexts).toContain("核心结论");
  expect(expandedTexts).not.toContain("**核心结论**");

  // Click the file:/// link -> routes into RightPane file preview (NOT silently ignored, NOT sent to external browser)
  await app.press("text:file:///E:/docs/DECISIONS.md");
  await app.wait(120);
  expect(app.openedUrls()).not.toContain("file:///E:/docs/DECISIONS.md");
  expect(app.layout("id:right-back-overview-btn")).not.toBeNull();
});
