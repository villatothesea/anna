import "../client/registerDemoFixtures";
import { expect, open, test } from "nsh/test";
import { createAnnaStore } from "../client/annaClient";
import {
  CENTER_STAGE_MIN_WIDTH,
  computeRightPaneMaxWidth,
  computeRightPaneWidth,
  DEFAULT_LEFT_SIDEBAR_WIDTH,
  DEFAULT_RIGHT_PANE_RATIO,
  LEFT_SIDEBAR_MAX_WIDTH,
  LEFT_SIDEBAR_MIN_WIDTH,
  RIGHT_PANE_MIN_WIDTH,
} from "../WorkbenchApp";
import { SHELL_METRICS } from "../theme/spacing";

test("Default store state opens ANNA Briefing right pane automatically on launch", () => {
  const demoStore = createAnnaStore({ demoMode: true });
  expect(demoStore.rightPaneOpen()).toBe(true);
  expect(demoStore.rightView().kind).toBe("overview");

  const liveStore = createAnnaStore({ demoMode: false });
  expect(liveStore.rightPaneOpen()).toBe(true);
  expect(liveStore.rightView().kind).toBe("overview");
});

test("Default 3-pane layout math: 280px left sidebar + 4:3 Center:Right ratio with safe clamp bounds", () => {
  expect(DEFAULT_LEFT_SIDEBAR_WIDTH).toBe(280);
  expect(LEFT_SIDEBAR_MIN_WIDTH).toBe(220);
  expect(LEFT_SIDEBAR_MAX_WIDTH).toBe(380);
  expect(Math.abs(DEFAULT_RIGHT_PANE_RATIO - 3 / 7)).toBeLessThan(1e-9);
  expect(RIGHT_PANE_MIN_WIDTH).toBe(320);
  expect(CENTER_STAGE_MIN_WIDTH).toBe(360);

  // 1920px screen (1640px center+right): 4:3 => 937px center, 703px right
  const right1920 = computeRightPaneWidth(1640, null);
  expect(right1920).toBe(703);
  expect(1640 - right1920).toBe(937);

  // 2560px screen (2280px center+right): 4:3 => 1303px center, 977px right (not capped at old 760px maxWidth)
  const right2560 = computeRightPaneWidth(2280, null);
  expect(right2560).toBe(977);
  expect(2280 - right2560).toBe(1303);
  expect(computeRightPaneMaxWidth(2280)).toBe(1920);

  // 1440px default window (1160px center+right): 4:3 => 663px center, 497px right
  const right1440 = computeRightPaneWidth(1160, null);
  expect(right1440).toBe(497);
  expect(1160 - right1440).toBe(663);

  // Narrow window clamps safely so RightPane >= 320px and CenterStage >= 360px
  expect(computeRightPaneWidth(680, null)).toBe(320);
  expect(680 - computeRightPaneWidth(680, null)).toBe(360);

  // Manual drag override respects custom width within [minWidth, mainRowWidth - 360]
  expect(computeRightPaneWidth(1680, 520)).toBe(520);
  expect(computeRightPaneWidth(1680, 1000)).toBe(1000);
  expect(computeRightPaneWidth(1680, 200)).toBe(320);
  expect(computeRightPaneWidth(1680, 1500)).toBe(1320);
});

for (const platform of ["macos", "windows"] as const) {
  test(`Sidebar chrome on ${platform}: traffic lights, pinned card and footer at minimum window size`, async () => {
    const app = await open("../../App.demo.tsx", { width: 960, height: 600, platform });
    await app.waitUntil(() => app.layout("id:sidebar-project-collapse-proj-app-core") !== null);
    const sidebar = app.layout("id:left-sidebar-v2")!;
    const drag = app.layout("id:sidebar-titlebar-drag");
    const handle = app.layout("id:left-sidebar-resize-handle")!;
    const bar = app.layout("id:custom-titlebar")!;
    expect(bar.y).toBe(sidebar.y);
    expect(bar.x).toBe(sidebar.x + sidebar.width);
    expect(bar.height).toBe(44);
    if (platform === "macos") {
      expect(drag!.y).toBe(0);
      expect(drag!.width).toBe(sidebar.width);
      // C-151: Traffic lights (y=16..28) have strictly equal 16px top & bottom clearance inside 44px bar
      expect(drag!.height).toBe(SHELL_METRICS.macTrafficLightSafeHeight);
      expect(SHELL_METRICS.macTrafficLightSafeHeight).toBe(44);
      const topGap = SHELL_METRICS.macTrafficLightTopInset;
      const bottomGap =
        SHELL_METRICS.macTrafficLightSafeHeight -
        (SHELL_METRICS.macTrafficLightTopInset + SHELL_METRICS.macTrafficLightHeight);
      expect(bottomGap).toBe(topGap);

      expect(handle.y).toBe(drag!.height);
      expect(app.layout("id:bot-global-anna")!.y).toBe(drag!.height);
      expect(app.layout("id:topbar-win-close-btn")).toBeNull();

      // C-151: On macOS, LIVE / Theme / Language / Update global controls sit in LeftSidebar's 44px top strip,
      // vertically centered with traffic lights, while Settings & right-pane buttons stay in TopBar.
      const macGlobals = app.layout("id:sidebar-mac-global-controls")!;
      expect(macGlobals).not.toBeNull();
      expect(app.layout("id:topbar-global-controls")).toBeNull();
      expect(macGlobals.x).toBeGreaterThanOrEqual(SHELL_METRICS.macTrafficLightLeftInset);
      expect(macGlobals.x + macGlobals.width).toBeLessThanOrEqual(sidebar.x + sidebar.width);
      const stripCenterY = drag!.y + drag!.height / 2;
      expect(Math.abs(macGlobals.y + macGlobals.height / 2 - stripCenterY)).toBeLessThanOrEqual(1);

      for (const id of ["topbar-daemon", "topbar-theme-toggle", "topbar-locale-toggle"]) {
        const box = app.layout(`id:${id}`)!;
        expect(box).not.toBeNull();
        expect(box.x + box.width).toBeLessThanOrEqual(sidebar.x + sidebar.width);
        expect(Math.abs(box.y + box.height / 2 - stripCenterY)).toBeLessThanOrEqual(1);
      }
      for (const id of ["topbar-filetree-btn", "topbar-calendar-btn", "topbar-audit-btn", "topbar-settings-btn"]) {
        const box = app.layout(`id:${id}`)!;
        expect(box).not.toBeNull();
        expect(box.x).toBeGreaterThanOrEqual(bar.x);
      }
    } else {
      expect(drag).toBeNull();
      expect(handle.y).toBe(0);
      expect(app.layout("id:bot-global-anna")!.y).toBe(0);
      expect(app.layout("id:sidebar-mac-global-controls")).toBeNull();
      expect(app.layout("id:topbar-global-controls")).not.toBeNull();
      for (const id of ["topbar-daemon", "topbar-theme-toggle", "topbar-locale-toggle", "topbar-settings-btn"]) {
        const box = app.layout(`id:${id}`)!;
        expect(box).not.toBeNull();
        expect(box.x).toBeGreaterThanOrEqual(bar.x);
      }
    }

    const checkPinnedLayout = () => {
      const card = app.layout("id:sidebar-card-anna")!;
      const footer = app.layout("id:sidebar-quota-capsule")!;
      const panel = app.layout("id:sidebar-briefing-panel")!;
      const pill = app.layout("id:sidebar-pending-decisions-pill");
      expect(card.y).toBe(platform === "macos" ? 44 : 12);
      expect(card.x).toBe(12);
      expect(card.height).toBe(60);
      expect(app.accessibility("id:sidebar-active-cutout-backdrop")?.value).toBe(
        `visible:${card.y}:${card.height}:${card.x}:1:1`,
      );
      expect((pill ?? panel).y - card.y - card.height).toBe(8);
      expect(footer.x).toBe(card.x);
      expect(footer.y + footer.height).toBe(sidebar.y + sidebar.height - 12);
      expect(panel.y + panel.height).toBe(footer.y - 8);
    };
    checkPinnedLayout();
    await app.press("id:sidebar-project-collapse-proj-app-core");
    checkPinnedLayout();
  });
}

test("UI E2E: launches with 280px left sidebar + 4:3 Center:Right ratio on 1920px/2560px, hidden handles at rest, drag resize & double-click reset", async () => {
  // 1920px viewport (280px left, 1640px center+right -> 937px center, 703px right)
  const app1920 = await open("../../App.demo.tsx", {
    width: 1920,
    height: 1080,
    platform: "windows",
  });

  await app1920.waitUntil(() => {
    const row = app1920.layout("id:workbench-main-row");
    const right = app1920.layout("id:right-pane-slot");
    return (
      row !== null &&
      right !== null &&
      row.width >= 1630 &&
      Math.abs(right.width - Math.round(row.width * (3 / 7))) <= 2
    );
  });

  const left1920 = app1920.layout("id:left-sidebar-slot")!;
  const mainRow1920 = app1920.layout("id:workbench-main-row")!;
  const center1920 = app1920.layout("id:center-stage-slot")!;
  const right1920 = app1920.layout("id:right-pane-slot")!;
  const inner1920 = app1920.layout("id:right-pane-inner");
  const leftHandle1920 = app1920.layout("id:left-sidebar-resize-handle");
  const rightHandle1920 = app1920.layout("id:right-pane-resize-handle");

  expect(left1920.width).toBe(280);
  expect(inner1920).not.toBeNull();
  expect(app1920.layout("id:right-overview-pane")).not.toBeNull();
  expect(leftHandle1920).not.toBeNull();
  expect(rightHandle1920).not.toBeNull();
  // Left handle stays completely invisible (transparent hit target with zero divider line); right handle hidden at rest
  expect(app1920.viewStyle("id:left-sidebar-resize-handle")?.backgroundColor).toBeUndefined();
  expect(app1920.layout("id:left-sidebar-divider-strip")).toBeNull();
  expect(app1920.viewStyle("id:right-pane-resize-handle")?.opacity).toBe(0);
  expect(Math.abs(right1920.width - Math.round(mainRow1920.width * (3 / 7)))).toBeLessThanOrEqual(2);
  expect(Math.abs(center1920.width - Math.round(mainRow1920.width * (4 / 7)))).toBeLessThanOrEqual(2);

  // Drag left/center boundary wider (+80px -> 360px), then double-click to reset cleanly to 280px default
  await app1920.drag("id:left-sidebar-resize-handle", { x: 80 }, { hold: 0 });
  expect(app1920.layout("id:left-sidebar-slot")!.width).toBeGreaterThanOrEqual(350);
  await app1920.press("id:left-sidebar-resize-handle");
  await app1920.press("id:left-sidebar-resize-handle");
  expect(app1920.layout("id:left-sidebar-slot")!.width).toBe(280);

  // Drag center/right boundary wider (-100px), then double-click to reset cleanly to 4:3 ratio
  await app1920.drag("id:right-pane-resize-handle", { x: -100 }, { hold: 0 });
  expect(app1920.layout("id:right-pane-slot")!.width).toBeGreaterThanOrEqual(790);
  await app1920.press("id:right-pane-resize-handle");
  await app1920.press("id:right-pane-resize-handle");
  const rightAfterReset = app1920.layout("id:right-pane-slot")!;
  const mainRowAfterReset = app1920.layout("id:workbench-main-row")!;
  expect(
    Math.abs(rightAfterReset.width - Math.round(mainRowAfterReset.width * (3 / 7))),
  ).toBeLessThanOrEqual(2);

  // User can still collapse and re-open Briefing via ANNA card toggle
  await app1920.press("id:sidebar-anna-briefing-toggle");
  await app1920.waitUntil(() => app1920.layout("id:right-pane-inner") === null);
  await app1920.press("id:sidebar-anna-briefing-toggle");
  await app1920.waitUntil(() => app1920.layout("id:right-pane-inner") !== null);

  // 2560px viewport (280px left, 2280px center+right -> 1303px center, 977px right)
  const app2560 = await open("../../App.demo.tsx", {
    width: 2560,
    height: 1440,
    platform: "windows",
  });

  await app2560.waitUntil(() => {
    const row = app2560.layout("id:workbench-main-row");
    const right = app2560.layout("id:right-pane-slot");
    return (
      row !== null &&
      right !== null &&
      row.width >= 2270 &&
      Math.abs(right.width - Math.round(row.width * (3 / 7))) <= 2
    );
  });

  const mainRow2560 = app2560.layout("id:workbench-main-row")!;
  const center2560 = app2560.layout("id:center-stage-slot")!;
  const right2560 = app2560.layout("id:right-pane-slot")!;

  expect(right2560.width).toBeGreaterThan(950);
  expect(Math.abs(right2560.width - Math.round(mainRow2560.width * (3 / 7)))).toBeLessThanOrEqual(2);
  expect(Math.abs(center2560.width - Math.round(mainRow2560.width * (4 / 7)))).toBeLessThanOrEqual(2);
});

test("Left sidebar resize handle stays completely invisible on hover/drag (zero visible glow line cutting the cutout)", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    clock: {},
  });
  await app.waitUntil(() => app.layout("id:left-sidebar-resize-handle") !== null);

  expect(app.viewStyle("id:left-sidebar-resize-handle")?.backgroundColor).toBeUndefined();
  expect(app.layout("id:left-sidebar-divider-strip")).toBeNull();
  expect(app.layout("id:left-sidebar-divider-glow-left")).toBeNull();
  expect(app.layout("id:left-sidebar-divider-core")).toBeNull();
  expect(app.layout("id:left-sidebar-divider-glow-right")).toBeNull();

  // Hovering the invisible 8px hit target triggers ZERO extra JS commits/layouts and paints no divider line
  const beforeHover = app.workCounts();
  await app.hover("id:left-sidebar-resize-handle");
  await app.clock!.runFor(300);
  const afterHover = app.workCounts();
  expect(app.viewStyle("id:left-sidebar-resize-handle")?.backgroundColor).toBeUndefined();
  expect(app.layout("id:left-sidebar-divider-strip")).toBeNull();
  expect(afterHover.layouts - beforeHover.layouts).toBe(0);
});
