import { Storage } from "nsh";
import { expect, open, test } from "nsh/test";
import { DEFAULT_DIFF_STAT_DISPLAY, normalizeDiffStatDisplay } from "../../../../packages/shared/src/diff-stat-display";
import { DEFAULT_CHAT_RAIL_POSITION, normalizeChatRailPosition } from "../../../../packages/shared/src/domain";
import {
  CORNER_RADIUS_DEFAULT,
  DEFAULT_SIDEBAR_RAIL_STYLE,
  DEFAULT_SURFACE_THEME_ID,
  DEFAULT_TRI_ROLE_PRESET_ID,
} from "../../../../packages/shared/src/theme-tokens";
import { createAnnaStore } from "../client/annaClient";
import { createCleanSettings } from "../client/defaults";
import { DEFAULT_LOCALE, t } from "../i18n";
import {
  BOOT_THEME_STORAGE_KEYS,
  DEFAULT_BOOT_THEME_PREFS,
  parseBootThemePrefs,
  preloadBootThemePrefs,
  readCachedBootThemePrefs,
  resetBootThemePrefsForTest,
  THEME_CORNER_RADIUS_STORAGE_KEY,
  THEME_MODE_STORAGE_KEY,
  THEME_SIDEBAR_RAIL_STORAGE_KEY,
  THEME_SURFACE_STORAGE_KEY,
  THEME_TRI_ROLE_ACCENT_OVERRIDE_STORAGE_KEY,
  THEME_TRI_ROLE_PRESET_STORAGE_KEY,
} from "../theme/bootThemePrefs";
import {
  FONT_SIZE_DELTA_DEFAULT,
  FONT_SIZE_DELTA_STORAGE_KEY,
  formatFontSizeDelta,
  fontSizeDelta,
  hydrateFontSizeDelta,
  setFontSizeDelta,
} from "../theme/fontScale";
import {
  DEFAULT_MATTE_GRAIN_CONFIG,
  hydrateMatteGrainConfig,
  MATTE_GRAIN_STORAGE_KEY,
  persistMatteGrainConfig,
} from "../theme/matteGrain";
import { ANNA_DESKTOP_VERSION, OPEN_SOURCE_NOTICES } from "./SettingsAboutTab";

const RPC_HOST = {
  handlers: {
    "anna.rpc": () => ({ ok: true }),
  },
};

async function clearStorageKeys(keys: readonly string[]) {
  for (const key of keys) {
    try {
      await Storage.removeItem(key);
    } catch {
      // ignore
    }
    try {
      (globalThis as unknown as { localStorage?: { removeItem?: (k: string) => void } }).localStorage?.removeItem?.(key);
    } catch {
      // ignore
    }
  }
}

test("C-219: Fresh-install defaults match all 16 calibrated appearance & interaction settings", async () => {
  await clearStorageKeys([
    ...BOOT_THEME_STORAGE_KEYS,
    FONT_SIZE_DELTA_STORAGE_KEY,
    MATTE_GRAIN_STORAGE_KEY,
    "anna.locale",
    "anna.window.closeAction",
    "anna.layout.chatRailPosition",
  ]);
  resetBootThemePrefsForTest();
  setFontSizeDelta(FONT_SIZE_DELTA_DEFAULT, { persist: false });

  expect(DEFAULT_LOCALE).toBe("en");
  expect(DEFAULT_BOOT_THEME_PREFS.themeMode).toBe("light");
  expect(DEFAULT_SURFACE_THEME_ID).toBe("stone");
  expect(DEFAULT_TRI_ROLE_PRESET_ID).toBe("stone");
  expect(DEFAULT_BOOT_THEME_PREFS.surfaceTheme).toBe("stone");
  expect(DEFAULT_BOOT_THEME_PREFS.triRolePreset).toBe("stone");
  expect(DEFAULT_BOOT_THEME_PREFS.triRoleAccentOverride).toBe(false);
  expect(DEFAULT_SIDEBAR_RAIL_STYLE).toBe("dark");
  expect(DEFAULT_BOOT_THEME_PREFS.sidebarRailStyle).toBe("dark");
  expect(DEFAULT_CHAT_RAIL_POSITION).toBe("left");
  expect(normalizeChatRailPosition(undefined)).toBe("left");
  expect(CORNER_RADIUS_DEFAULT).toBe(12);
  expect(DEFAULT_BOOT_THEME_PREFS.cornerRadius).toBe(12);
  expect(FONT_SIZE_DELTA_DEFAULT).toBe(0);
  expect(formatFontSizeDelta(fontSizeDelta())).toBe("+0");
  expect(DEFAULT_MATTE_GRAIN_CONFIG.enabled).toBe(false);
  expect(DEFAULT_DIFF_STAT_DISPLAY).toBe("card");
  expect(normalizeDiffStatDisplay(undefined)).toBe("card");

  const clean = createCleanSettings();
  expect(clean.chatRailPosition).toBe("left");
  expect(clean.cornerRadius).toBe(12);
  expect(clean.uiAnimationsEnabled).toBe(true);
  expect(clean.defaultBusySendMode).toBe("steer");
  expect(clean.fileClickAction).toBe("reveal");
  expect(clean.closeWindowAction).toBe("minimize_to_tray");
  expect(clean.userName).toBe("");
  expect(clean.showProcessInChat).toBe(false);
  expect(clean.diffStatDisplay).toBe("card");

  const store = createAnnaStore({ demoMode: false, bootProvidersMaxWaitMs: 0 });
  try {
    expect(store.locale()).toBe("en");
    expect(store.surfaceTheme()).toBe("stone");
    expect(store.triRolePreset()).toBe("stone");
    expect(store.triRoleAccentOverride()).toBe(false);
    expect(store.sidebarRailStyle()).toBe("dark");
    expect(store.cornerRadius()).toBe(12);
    expect(store.matteGrain().enabled).toBe(false);
    expect(store.settings().uiAnimationsEnabled).toBe(true);
    expect(store.settings().chatRailPosition).toBe("left");
    expect(store.settings().defaultBusySendMode).toBe("steer");
    expect(store.settings().fileClickAction).toBe("reveal");
    expect(store.settings().closeWindowAction).toBe("minimize_to_tray");
    expect(store.settings().userName).toBe("");
    expect(store.settings().showProcessInChat).toBe(false);
    expect(store.settings().diffStatDisplay).toBe("card");
    // Clean empty data collections
    expect(store.projects()).toEqual([]);
    expect(store.globalState().messages).toEqual([]);
    expect(store.calendarEvents()).toEqual([]);
    expect(store.auditEntries()).toEqual([]);
    expect(store.deliverables()).toEqual([]);
    expect(store.taskCards()).toEqual([]);
  } finally {
    store.disposeConnection();
  }
});

test("C-219: Existing persisted user preferences are never overwritten by new fresh-install defaults", async () => {
  await clearStorageKeys([
    ...BOOT_THEME_STORAGE_KEYS,
    FONT_SIZE_DELTA_STORAGE_KEY,
    MATTE_GRAIN_STORAGE_KEY,
    "anna.locale",
    "anna.window.closeAction",
    "anna.layout.chatRailPosition",
  ]);
  resetBootThemePrefsForTest();

  // Seed legacy / existing user preferences
  await Storage.setItem(THEME_MODE_STORAGE_KEY, "dark");
  await Storage.setItem(THEME_TRI_ROLE_PRESET_STORAGE_KEY, "forest");
  await Storage.setItem(THEME_SURFACE_STORAGE_KEY, "forest");
  await Storage.setItem(THEME_TRI_ROLE_ACCENT_OVERRIDE_STORAGE_KEY, "true");
  await Storage.setItem(THEME_SIDEBAR_RAIL_STORAGE_KEY, "light");
  await Storage.setItem(THEME_CORNER_RADIUS_STORAGE_KEY, "6");
  await Storage.setItem(FONT_SIZE_DELTA_STORAGE_KEY, "2");
  persistMatteGrainConfig({ enabled: true, opacity: 18, density: "film", scope: "sidebar" });
  await Storage.setItem("anna.locale", "zh");
  await Storage.setItem("anna.window.closeAction", "close_directly");
  await Storage.setItem("anna.layout.chatRailPosition", "right");

  const hydrated = await preloadBootThemePrefs();
  expect(hydrated.themeMode).toBe("dark");
  expect(hydrated.surfaceTheme).toBe("forest");
  expect(hydrated.triRolePreset).toBe("forest");
  expect(hydrated.triRoleAccentOverride).toBe(true);
  expect(hydrated.sidebarRailStyle).toBe("light");
  expect(hydrated.cornerRadius).toBe(6);

  expect(parseBootThemePrefs({ [THEME_MODE_STORAGE_KEY]: "dark" }).themeMode).toBe("dark");
  expect(readCachedBootThemePrefs().surfaceTheme).toBe("forest");
  expect(await hydrateFontSizeDelta()).toBe(2);
  expect((await hydrateMatteGrainConfig()).enabled).toBe(true);

  const store = createAnnaStore({ demoMode: false, bootProvidersMaxWaitMs: 0 });
  try {
    await new Promise((r) => setTimeout(r, 30));
    expect(store.locale()).toBe("zh");
    expect(store.surfaceTheme()).toBe("forest");
    expect(store.sidebarRailStyle()).toBe("light");
    expect(store.cornerRadius()).toBe(6);
    expect(store.settings().closeWindowAction).toBe("close_directly");
    expect(store.settings().chatRailPosition).toBe("right");
  } finally {
    store.disposeConnection();
    await clearStorageKeys([
      ...BOOT_THEME_STORAGE_KEYS,
      FONT_SIZE_DELTA_STORAGE_KEY,
      MATTE_GRAIN_STORAGE_KEY,
      "anna.locale",
      "anna.window.closeAction",
      "anna.layout.chatRailPosition",
    ]);
    resetBootThemePrefsForTest();
    setFontSizeDelta(FONT_SIZE_DELTA_DEFAULT, { persist: false });
  }
});

test("C-219: About tab constants enforce version 0.1.00, 15-item real-dependency A-Z notices excluding inspiration-only projects, and bilingual sort note", () => {
  expect(ANNA_DESKTOP_VERSION).toBe("0.1.00");
  expect(OPEN_SOURCE_NOTICES.length).toBe(15);

  // Verify required entries & strict case-insensitive A-Z ordering
  const requiredNames = [
    "nsh",
    "Bun",
    "SQLite",
    "Zod",
    "Helix Mono",
    "Solar Icons",
    "FastSH (QwinkleTee/fastsh)",
    "huacnlee/cargo",
  ];
  const actualNames = OPEN_SOURCE_NOTICES.map((x) => x.name);
  for (const req of requiredNames) {
    expect(actualNames).toContain(req);
  }
  for (const excluded of ["eta (0xfe-project/eta)", "huacnlee/noop", "stablyai/orca"]) {
    expect(actualNames).not.toContain(excluded);
  }
  for (let i = 1; i < actualNames.length; i += 1) {
    expect(actualNames[i - 1]!.toLowerCase() < actualNames[i]!.toLowerCase()).toBe(true);
    expect(
      actualNames[i - 1]!.localeCompare(actualNames[i]!, "en", { sensitivity: "base" }),
    ).toBeLessThan(0);
  }

  // Bilingual sort declaration keys exist and match spec
  expect(t("zh", "settings.aboutNoticesSortNote")).toBe("按项目名称首字母顺序排列（A–Z）");
  expect(t("en", "settings.aboutNoticesSortNote")).toBe("Listed alphabetically by project name (A–Z)");
});

test("C-219 UI E2E: Fresh-install workspace renders English/Light/Stone/12px/+0/Steer/Card defaults, honest empty states, v0.1.00, and A-Z About notices", async () => {
  const app = await open("./freshInstallDefaults.fixture.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: RPC_HOST,
  });

  // 1. Clean honest empty workspace on fresh install (zero fake demo projects or pre-filled user name defaults)
  const initialTexts = app.texts().join("\n");
  expect(initialTexts).not.toContain("App-Core");
  expect(initialTexts).not.toContain("API-Service");
  expect(initialTexts).not.toContain("Win-Node-Ops");
  expect(initialTexts).not.toContain("Alex");

  // 2. Open Settings -> Workspace & Guardrails and verify every default control state in English
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");

  const workspaceTexts = app.texts().join("\n");
  expect(workspaceTexts).toContain("Workspace");
  expect(workspaceTexts).toContain("Stone");
  expect(workspaceTexts).toContain("12px");
  expect(workspaceTexts).not.toContain("Alex");

  expect(app.accessibility("id:settings-mode-light")?.selected).toBe(true);
  expect(app.accessibility("id:settings-preset-stone")?.selected).toBe(true);
  expect(app.accessibility("id:settings-accent-theme-default")?.selected).toBe(true);
  expect(app.accessibility("id:settings-rail-dark")?.selected).toBe(true);
  expect(app.accessibility("id:settings-chat-rail-left")?.selected).toBe(true);
  expect(app.value("id:settings-corner-radius-input")).toBe("12px");
  expect(app.value("id:settings-font-size-input")).toBe("+0");
  expect(app.accessibility("id:settings-ui-animations-on")?.selected).toBe(true);
  expect(app.accessibility("id:settings-matte-grain-off")?.selected).toBe(true);
  expect(app.accessibility("id:settings-busy-send-steer")?.selected).toBe(true);
  expect(app.accessibility("id:settings-file-click-reveal")?.selected).toBe(true);
  expect(app.accessibility("id:settings-close-action-tray")?.selected).toBe(true);
  expect(app.accessibility("id:settings-show-process-off")?.selected).toBe(true);
  expect(app.accessibility("id:settings-diff-stat-card")?.selected).toBe(true);

  // 3. Open Settings -> About and verify v0.1.00 + A-Z open-source list + huacnlee/cargo + sort note
  await app.press("id:settings-tab-about");
  const aboutEnTexts = app.texts().join("\n");
  expect(aboutEnTexts).toContain("v0.1.00");
  expect(aboutEnTexts).toContain("Listed alphabetically by project name (A–Z)");
  expect(aboutEnTexts).toContain("huacnlee/cargo");
  expect(aboutEnTexts).toContain("Solar Icons");
  expect(aboutEnTexts).toContain("SQLite");
  expect(aboutEnTexts).toContain("Helix Mono");
  expect(aboutEnTexts).toContain("FastSH (QwinkleTee/fastsh)");

  // Verify visual top-to-bottom Y order matches strict A-Z order
  let prevY = -Infinity;
  for (const item of OPEN_SOURCE_NOTICES) {
    const box = app.layout(`id:settings-about-notice-${item.id}`);
    expect(box).not.toBeNull();
    expect(box!.y).toBeGreaterThan(prevY);
    prevY = box!.y;
  }

  // 4. Switch to Chinese and verify Chinese sort declaration & v0.1.00
  await app.press("id:topbar-locale-toggle");
  await app.press("id:topbar-lang-zh");
  const aboutZhTexts = app.texts().join("\n");
  expect(aboutZhTexts).toContain("v0.1.00");
  expect(aboutZhTexts).toContain("按项目名称首字母顺序排列（A–Z）");
  expect(aboutZhTexts).toContain("huacnlee/cargo");
});
