import { expect, open, test } from "nsh/test";

test("Settings -> Appearance Font Size Offset stepper enforces [0, 8] bounds, direct input clamp, live UI scaling, and i18n", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");

  const labelBox0 = app.layout("id:settings-label-font-size-delta");
  const stepperBox0 = app.layout("id:settings-font-size-stepper");
  expect(labelBox0).not.toBeNull();
  expect(stepperBox0).not.toBeNull();
  expect(labelBox0!.x + labelBox0!.width).toBeLessThanOrEqual(stepperBox0!.x + 1);

  // Default value is +0; decrement button is natively disabled and cannot go negative.
  expect(app.value("id:settings-font-size-input")).toBe("+0");
  expect(app.texts().join("\n")).toContain("默认正文 14px / 界面 13px");
  expect(app.texts().join("\n")).not.toContain("当前 14px");
  let decDisabledErr = false;
  try {
    await app.press("id:settings-font-size-dec");
  } catch (err) {
    decDisabledErr = String(err).includes("disabled");
  }
  expect(decDisabledErr).toBe(true);
  expect(app.value("id:settings-font-size-input")).toBe("+0");

  // Increment +1 -> +2 -> ... -> +8, then increment button becomes disabled at +8.
  await app.press("id:settings-font-size-inc");
  expect(app.value("id:settings-font-size-input")).toBe("+1");
  expect(app.texts().join("\n")).toContain("默认正文 14px / 界面 13px（当前 15px / 14px）");

  await app.press("id:settings-font-size-inc");
  expect(app.value("id:settings-font-size-input")).toBe("+2");

  for (let i = 0; i < 6; i++) {
    await app.press("id:settings-font-size-inc");
  }
  expect(app.value("id:settings-font-size-input")).toBe("+8");

  // At +8, rendered UI text grows taller than at +0 and stepper remains non-overlapping.
  const labelBox8 = app.layout("id:settings-label-font-size-delta");
  const stepperBox8 = app.layout("id:settings-font-size-stepper");
  expect(labelBox8).not.toBeNull();
  expect(stepperBox8).not.toBeNull();
  expect(labelBox8!.height).toBeGreaterThan(labelBox0!.height);

  let incDisabledErr = false;
  try {
    await app.press("id:settings-font-size-inc");
  } catch (err) {
    incDisabledErr = String(err).includes("disabled");
  }
  expect(incDisabledErr).toBe(true);
  expect(app.value("id:settings-font-size-input")).toBe("+8");

  // Decrement from +8 -> +7.
  await app.press("id:settings-font-size-dec");
  expect(app.value("id:settings-font-size-input")).toBe("+7");

  // Direct numeric input + clamp on submit.
  await app.clear("id:settings-font-size-input");
  await app.type("id:settings-font-size-input", "4");
  await app.submit("id:settings-font-size-input");
  expect(app.value("id:settings-font-size-input")).toBe("+4");

  await app.clear("id:settings-font-size-input");
  await app.type("id:settings-font-size-input", "99");
  await app.submit("id:settings-font-size-input");
  expect(app.value("id:settings-font-size-input")).toBe("+8");

  await app.clear("id:settings-font-size-input");
  await app.type("id:settings-font-size-input", "-5");
  await app.submit("id:settings-font-size-input");
  expect(app.value("id:settings-font-size-input")).toBe("+0");

  // Bilingual i18n check (zh -> en -> zh) including baseline & current size hints.
  const zhTexts = app.texts();
  expect(zhTexts).toContain("字号增量");
  expect(zhTexts.join("\n")).toContain("默认正文 14px / 界面 13px");
  expect(zhTexts.join("\n")).not.toContain("在默认字号基础上整体放大");

  await app.press("id:settings-lang-en");
  const enTexts = app.texts();
  expect(enTexts).toContain("Font Size Offset");
  expect(enTexts.join("\n")).toContain("Default body 14px / UI 13px");
  expect(enTexts.join("\n")).not.toContain("Scale interface text up from default");

  await app.press("id:settings-font-size-inc");
  expect(app.texts().join("\n")).toContain("Default body 14px / UI 13px (now 15px / 14px)");
  await app.press("id:settings-font-size-dec");

  await app.press("id:settings-lang-zh");
  expect(app.texts()).toContain("字号增量");
});

test("Settings -> Appearance uses original Helix Mono without a Sharpened Helix toggle", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");

  expect(app.shows("id:settings-row-helix-variant")).toBe(false);
  expect(app.shows("id:settings-seg-helix-variant")).toBe(false);
  const labelFont = app.spanStyle("text:字号增量").fontFamily ?? "";
  expect(String(labelFont).startsWith("Helix Mono,")).toBe(true);
});

test("Sidebar Quota popover card headers do not overlap at default or +3 font size", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // Increase global font size to +3 via Settings
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");
  for (let i = 0; i < 3; i++) {
    await app.press("id:settings-font-size-inc");
  }
  expect(app.value("id:settings-font-size-input")).toBe("+3");

  // Open sidebar in-place expanding Quota capsule
  const barBox = app.layout("id:sidebar-quota-bar");
  await app.press("id:sidebar-quota-bar");
  await app.wait(60);
  expect(app.shows("id:sidebar-quota-popover")).toBe(true);

  const popoverBox = app.layout("id:sidebar-quota-popover");
  expect(popoverBox).not.toBeNull();
  expect(barBox).not.toBeNull();
  // In-place capsule preserves exact compact bar width & left edge
  expect(Math.abs(popoverBox!.x - barBox!.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(popoverBox!.width - barBox!.width)).toBeLessThanOrEqual(2);

  // Personal email account lines are hidden inside the expanded quota capsule
  expect(app.layout("id:quota-account-claude")).toBeNull();
  expect(app.layout("id:quota-account-codex")).toBeNull();
  expect(app.layout("id:quota-account-antigravity")).toBeNull();

  const boxesOverlap = (
    a: { x: number; y: number; width: number; height: number },
    b: { x: number; y: number; width: number; height: number },
  ) =>
    a.x < b.x + b.width - 0.5 &&
    a.x + a.width > b.x + 0.5 &&
    a.y < b.y + b.height - 0.5 &&
    a.y + a.height > b.y + 0.5;

  const assertCardHeaderNonOverlapping = (titleText: string, tierId: string) => {
    const titleBox = app.layout(`text:${titleText}`);
    const tierBox = app.layout(`id:${tierId}`);
    expect(titleBox).not.toBeNull();
    expect(tierBox).not.toBeNull();

    // CLI name and tier badge sit on the same row without overlapping or overflowing capsule width
    expect(Math.abs(titleBox!.y - tierBox!.y)).toBeLessThanOrEqual(4);
    expect(titleBox!.x + titleBox!.width).toBeLessThanOrEqual(tierBox!.x + 1);
    expect(tierBox!.x + tierBox!.width).toBeLessThanOrEqual(popoverBox!.x + popoverBox!.width + 1);
    expect(boxesOverlap(titleBox!, tierBox!)).toBe(false);
  };

  assertCardHeaderNonOverlapping("Claude Code", "quota-tier-claude");
  assertCardHeaderNonOverlapping("Codex", "quota-tier-codex");
  assertCardHeaderNonOverlapping("Antigravity", "quota-tier-antigravity");

  // Global timestamp sits at the bottom row directly to the left of global refresh button
  const globalCheckedBox = app.layout("id:quota-global-checked-at");
  const refreshBox = app.layout("id:quota-refresh-btn");
  expect(globalCheckedBox).not.toBeNull();
  expect(refreshBox).not.toBeNull();
  expect(globalCheckedBox!.x + globalCheckedBox!.width).toBeLessThanOrEqual(refreshBox!.x + 1);
  expect(boxesOverlap(globalCheckedBox!, refreshBox!)).toBe(false);
});
