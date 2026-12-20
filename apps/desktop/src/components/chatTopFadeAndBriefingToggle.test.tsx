import "../client/registerDemoFixtures";
import { expect, open, test } from "nsh/test";
import { createAnnaStore } from "../client/annaClient";
import { t } from "../i18n";
import { getThemePalette, hexToRgba } from "../theme/nord";
import { buildChatTopFadeGradient, CHAT_TOP_FADE_HEIGHT } from "./ChatView";
import { resolveBriefingToggleAppearance } from "./LeftSidebar";

test("Chat top fade helper adapts dynamically to dark and light theme bgBase", () => {
  expect(CHAT_TOP_FADE_HEIGHT).toBe(20);

  const nordDark = getThemePalette("dark", "nord", "frost", "sharp");
  const nordLight = getThemePalette("light", "nord", "frost", "sharp");
  const obsidianDark = getThemePalette("dark", "obsidian", "frost", "sharp");

  expect(buildChatTopFadeGradient(nordDark.bgBase)).toBe(
    `linear-gradient(to bottom, ${hexToRgba(nordDark.bgBase, 1)} 0%, ${hexToRgba(nordDark.bgBase, 1)} 20%, ${hexToRgba(nordDark.bgBase, 0.55)} 55%, ${hexToRgba(nordDark.bgBase, 0)} 100%)`,
  );
  expect(buildChatTopFadeGradient(nordLight.bgBase)).toBe(
    `linear-gradient(to bottom, ${hexToRgba(nordLight.bgBase, 1)} 0%, ${hexToRgba(nordLight.bgBase, 1)} 20%, ${hexToRgba(nordLight.bgBase, 0.55)} 55%, ${hexToRgba(nordLight.bgBase, 0)} 100%)`,
  );
  expect(buildChatTopFadeGradient(nordDark.bgBase)).not.toBe(
    buildChatTopFadeGradient(nordLight.bgBase),
  );
  expect(buildChatTopFadeGradient(obsidianDark.bgBase)).not.toBe(
    buildChatTopFadeGradient(nordDark.bgBase),
  );
});

test("ANNA card Briefing toggle uses theme-neutral shading (no accent) with clear active/inactive contrast in dark and light themes", () => {
  const darkPalette = getThemePalette("dark", "nord", "frost", "sharp");
  const lightPalette = getThemePalette("light", "nord", "frost", "sharp");
  const darkOrangeAccent = getThemePalette("dark", "nord", "swiss-orange", "sharp");
  const lightOrangeAccent = getThemePalette("light", "nord", "swiss-orange", "sharp");

  const activeDark = resolveBriefingToggleAppearance(true, darkPalette, "dark");
  const inactiveDark = resolveBriefingToggleAppearance(false, darkPalette, "dark");
  const activeLight = resolveBriefingToggleAppearance(true, lightPalette, "light");
  const inactiveLight = resolveBriefingToggleAppearance(false, lightPalette, "light");

  // Active state never uses any colored accent token in dark or light theme
  const darkAccentTokens = [
    darkPalette.accent,
    darkPalette.accentBar,
    darkPalette.accentText,
    darkPalette.accentTint,
  ];
  const lightAccentTokens = [
    lightPalette.accent,
    lightPalette.accentBar,
    lightPalette.accentText,
    lightPalette.accentTint,
  ];
  for (const field of [
    activeDark.iconColor,
    activeDark.backgroundColor,
    activeDark.borderColor,
    activeDark.hoverBackgroundColor,
  ]) {
    expect(darkAccentTokens).not.toContain(field);
  }
  for (const field of [
    activeLight.iconColor,
    activeLight.backgroundColor,
    activeLight.borderColor,
    activeLight.hoverBackgroundColor,
  ]) {
    expect(lightAccentTokens).not.toContain(field);
  }

  // Switching accent preset does not change briefing toggle colors at all
  expect(resolveBriefingToggleAppearance(true, darkOrangeAccent, "dark")).toEqual(activeDark);
  expect(resolveBriefingToggleAppearance(true, lightOrangeAccent, "light")).toEqual(activeLight);

  // Dark theme: borderless & backgroundless in both active and inactive states; icon fill & color convey active state
  expect(activeDark.iconName).toBe("briefing-filled");
  expect(activeDark.iconColor).toBe(darkPalette.textPrimary);
  expect(activeDark.backgroundColor).toBe("transparent");
  expect(activeDark.borderColor).toBe("transparent");
  expect(activeDark.hoverBackgroundColor).toBe(hexToRgba(darkPalette.textPrimary, 0.1));

  expect(inactiveDark.iconName).toBe("briefing");
  expect(inactiveDark.iconColor).toBe(darkPalette.textSecondary);
  expect(inactiveDark.backgroundColor).toBe("transparent");
  expect(inactiveDark.borderColor).toBe("transparent");
  expect(inactiveDark.hoverBackgroundColor).toBe(hexToRgba(darkPalette.textPrimary, 0.1));
  expect(activeDark.iconColor).not.toBe(inactiveDark.iconColor);

  // Light theme: borderless & backgroundless in both active and inactive states; icon fill & color convey active state
  expect(activeLight.iconName).toBe("briefing-filled");
  expect(activeLight.iconColor).toBe(lightPalette.textPrimary);
  expect(activeLight.backgroundColor).toBe("transparent");
  expect(activeLight.borderColor).toBe("transparent");
  expect(activeLight.hoverBackgroundColor).toBe(hexToRgba(lightPalette.textPrimary, 0.08));

  expect(inactiveLight.iconName).toBe("briefing");
  expect(inactiveLight.iconColor).toBe(lightPalette.textSecondary);
  expect(inactiveLight.backgroundColor).toBe("transparent");
  expect(inactiveLight.borderColor).toBe("transparent");
  expect(inactiveLight.hoverBackgroundColor).toBe(hexToRgba(lightPalette.textPrimary, 0.08));
  expect(activeLight.iconColor).not.toBe(inactiveLight.iconColor);

  // Dark and light icon polarity adapt to their respective themes
  expect(activeDark.iconColor).not.toBe(activeLight.iconColor);
});

test("Store state machine: non-briefing right-pane toggles return to overview on second click; only toggleOverviewPane collapses", () => {
  const store = createAnnaStore({ demoMode: true });

  // Starts open on overview
  expect(store.rightPaneOpen()).toBe(true);
  expect(store.rightView().kind).toBe("overview");

  // Every non-briefing toggle follows the 3-state machine:
  // 1) collapsed -> open panel; 2) open(other) -> switch to panel; 3) open(same) -> switch back to overview (stays open!)
  const toggles: Array<{
    name: string;
    kind: "settings" | "calendar" | "audit" | "files";
    invoke: () => void;
  }> = [
    { name: "settings", kind: "settings", invoke: () => store.toggleSettingsPane() },
    { name: "calendar", kind: "calendar", invoke: () => store.toggleCalendarPane() },
    { name: "audit", kind: "audit", invoke: () => store.toggleAuditPane() },
    { name: "files", kind: "files", invoke: () => store.toggleFileTree() },
    { name: "openCurrentBotSettings", kind: "settings", invoke: () => store.openCurrentBotSettings() },
    { name: "openBotSettings(anna)", kind: "settings", invoke: () => store.openBotSettings("anna") },
  ];

  for (const entry of toggles) {
    // State 1: from collapsed -> opens pane on target view
    store.collapseRightPane();
    expect(store.rightPaneOpen()).toBe(false);
    entry.invoke();
    expect(store.rightPaneOpen()).toBe(true);
    expect(store.rightView().kind).toBe(entry.kind);

    // State 3: already open on same view -> returns to overview and stays open
    entry.invoke();
    expect(store.rightPaneOpen()).toBe(true);
    expect(store.rightView().kind).toBe("overview");

    // State 2: open on overview (other) -> switches to target view and stays open
    entry.invoke();
    expect(store.rightPaneOpen()).toBe(true);
    expect(store.rightView().kind).toBe(entry.kind);

    // Clicking the sole Briefing toggle while on any open panel collapses the right pane
    store.toggleOverviewPane();
    expect(store.rightPaneOpen()).toBe(false);

    // Clicking the sole Briefing toggle while collapsed re-opens on overview
    store.toggleOverviewPane();
    expect(store.rightPaneOpen()).toBe(true);
    expect(store.rightView().kind).toBe("overview");
  }
});

test("UI E2E: 4px chat top fade, ANNA card Briefing toggle left of +, sole collapse switch, and second-click return to Briefing", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // 1. Chat scroll area soft 20px top fade overlay aligns horizontally with the left ANNA card top edge (12px)
  const scrollArea = app.layout("id:chat-scroll-area");
  const topFade = app.layout("id:chat-scroll-top-fade");
  const annaCardTop = app.layout("id:sidebar-card-anna");
  expect(scrollArea && topFade && annaCardTop).toBeTruthy();
  if (scrollArea && topFade && annaCardTop) {
    expect(topFade.height).toBe(20);
    expect(topFade.x).toBe(scrollArea.x);
    expect(topFade.y).toBe(scrollArea.y);
    expect(topFade.width).toBe(scrollArea.width);
    expect(Math.abs(topFade.y - annaCardTop.y)).toBeLessThanOrEqual(1);
  }
  // Theme toggle keeps the 20px fade mounted and flush
  await app.press("id:topbar-theme-toggle");
  const topFadeLight = app.layout("id:chat-scroll-top-fade");
  expect(topFadeLight?.height).toBe(20);
  await app.press("id:topbar-theme-toggle");

  // 2. Briefing removed from CenterStage tab strip; RightPane × close button removed; sole toggle sits left of '+' on ANNA card
  expect(app.layout("id:stage-tab-briefing")).toBeNull();
  expect(app.layout("id:topbar-briefing-btn")).toBeNull();
  expect(app.layout("id:right-close-view-btn")).toBeNull();

  // CenterStage sliding tabs still switch cleanly without Briefing tab
  await app.press("id:stage-tab-memory");
  await app.wait(120);
  await app.press("id:stage-tab-chat");
  await app.wait(120);
  expect(app.layout("id:chat-scroll-top-fade")).not.toBeNull();

  const annaCard = app.layout("id:sidebar-card-anna");
  const annaPulse = app.layout("id:sidebar-anna-pulse");
  const briefingToggle = app.layout("id:sidebar-anna-briefing-toggle");
  const addProjectBtn = app.layout("id:sidebar-new-project");
  expect(annaCard && annaPulse && briefingToggle && addProjectBtn).toBeTruthy();
  if (annaCard && annaPulse && briefingToggle && addProjectBtn) {
    // Strictly inside ANNA card and immediately to the left of '+' with matching 28x28 geometry
    expect(briefingToggle.x).toBeGreaterThanOrEqual(annaCard.x);
    expect(briefingToggle.x + briefingToggle.width).toBeLessThanOrEqual(addProjectBtn.x);
    expect(briefingToggle.width).toBe(addProjectBtn.width);
    expect(briefingToggle.height).toBe(addProjectBtn.height);
    expect(Math.abs(briefingToggle.y - addProjectBtn.y)).toBeLessThanOrEqual(1);

    // Optical spacing balance: '+' icon (16px SVG, stroke x=4.25/24) inside 28px borderless box has ~8.83px left inset
    const leftGap = briefingToggle.x - (annaPulse.x + annaPulse.width);
    const rightBoxGap = addProjectBtn.x - (briefingToggle.x + briefingToggle.width);
    const plusLeftOpticalInset = (addProjectBtn.width - 16) / 2 + (4.25 / 24) * 16;
    const rightOpticalGap = rightBoxGap + plusLeftOpticalInset;
    expect(rightBoxGap).toBeGreaterThanOrEqual(1);
    expect(Math.abs(leftGap - rightOpticalGap)).toBeLessThanOrEqual(1.5);
  }

  // Selected state and zh/en accessibility labels track rightPaneOpen
  expect(app.accessibility("id:sidebar-anna-briefing-toggle")?.selected).toBe(true);
  expect(app.accessibility("id:sidebar-anna-briefing-toggle")?.label).toBe(
    t("zh", "v2.briefingCollapseTooltip"),
  );

  // 3. Every non-briefing right-pane button: 1st click opens panel, 2nd click returns to Briefing (right pane stays open!)
  const uiEntries: Array<{ btn: string; marker: string }> = [
    { btn: "id:topbar-settings-btn", marker: "id:right-settings-pane" },
    { btn: "id:topbar-calendar-btn", marker: "id:right-calendar-pane" },
    { btn: "id:topbar-audit-btn", marker: "id:settings-audit-panel" },
    { btn: "id:topbar-filetree-btn", marker: "id:ft-entry-docs" },
  ];

  for (const item of uiEntries) {
    await app.press(item.btn);
    await app.wait(120);
    expect(app.layout("id:right-pane-inner")).not.toBeNull();
    expect(app.layout(item.marker)).not.toBeNull();

    // Second click MUST NOT collapse right pane — it must switch back to Briefing (overview)
    await app.press(item.btn);
    await app.wait(160);
    expect(app.layout("id:right-pane-inner")).not.toBeNull();
    expect(app.layout("id:right-overview-pane")).not.toBeNull();
  }

  // 4. Sole ANNA card Briefing toggle collapses right pane even when currently viewing Settings
  await app.press("id:topbar-settings-btn");
  await app.wait(120);
  expect(app.layout("id:right-settings-pane")).not.toBeNull();
  await app.press("id:sidebar-anna-briefing-toggle");
  await app.wait(260);
  expect(app.layout("id:right-pane-inner")).toBeNull();
  expect(app.accessibility("id:sidebar-anna-briefing-toggle")?.selected).toBe(false);
  expect(app.accessibility("id:sidebar-anna-briefing-toggle")?.label).toBe(
    t("zh", "v2.briefingExpandTooltip"),
  );

  // Clicking Settings while collapsed opens right pane directly to Settings
  await app.press("id:topbar-settings-btn");
  await app.wait(260);
  expect(app.layout("id:right-pane-inner")).not.toBeNull();
  expect(app.layout("id:right-settings-pane")).not.toBeNull();
  expect(app.accessibility("id:sidebar-anna-briefing-toggle")?.selected).toBe(true);

  // Clicking ANNA card Briefing toggle collapses again, then re-clicking expands directly to Briefing (overview)
  await app.press("id:sidebar-anna-briefing-toggle");
  await app.wait(260);
  expect(app.layout("id:right-pane-inner")).toBeNull();
  await app.press("id:sidebar-anna-briefing-toggle");
  await app.wait(260);
  expect(app.layout("id:right-pane-inner")).not.toBeNull();
  expect(app.layout("id:right-overview-pane")).not.toBeNull();
  // Briefing renders tasks directly without redundant 任务 | 问答 tab switcher
  expect(app.layout("id:briefing-tasks-scroll")).not.toBeNull();
  expect(app.layout("id:briefing-tabs-bar")).toBeNull();
  expect(app.layout("id:briefing-tab-qa")).toBeNull();

  // 5. Clicking ANNA card Briefing toggle while drilled into a sub-agent does not clobber sub-agent breadcrumb
  await app.press("id:subagent-d-1");
  expect(app.layout("id:stage-v2-breadcrumb")).not.toBeNull();
  await app.press("id:sidebar-anna-briefing-toggle");
  await app.wait(260);
  expect(app.layout("id:right-pane-inner")).toBeNull();
  expect(app.layout("id:stage-v2-breadcrumb")).not.toBeNull();
});
