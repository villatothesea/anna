import { expect, open, test } from "nsh/test";
import { resolveCardChrome } from "../components/BriefingBoard";
import { glideScroll } from "./glideScroll";
import {
  CHEVRON_TRANSITION,
  COLLAPSE_BODY_FADE_TRANSITION,
  HOVER_TRANSITION,
  setGlobalUiAnimationsEnabled,
} from "./motion";
import { resolveThemeName } from "../i18n";
import {
  computeSurfacePickerLayout,
  estimateSurfaceChipWidth,
} from "../components/SettingsPane";
import {
  BUILTIN_ACCENT_GROUPS,
  BUILTIN_ACCENT_THEMES,
  BUILTIN_SURFACE_THEMES,
  BUILTIN_TRI_ROLE_PRESETS,
  CALENDAR_SWATCH_PALETTES,
  CALENDAR_THEME_SWATCH_PALETTES,
  CORNER_RADIUS_DEFAULT,
  CORNER_RADIUS_MAX,
  CORNER_RADIUS_MIN,
  THEME_ACCENTS_SCHEMA_URI,
  THEME_SURFACE_SCHEMA_URI,
  accentsInGroup,
  applyThemeCatalog,
  buildAccentsFileJson,
  buildSurfaceThemeFileJson,
  clampCornerRadius,
  contrastRatio,
  cornerStyleFromRadius,
  deriveAccentTokens,
  deserializeThemeCatalogCache,
  formatCornerRadius,
  getCornerRadii,
  getThemePalette,
  mergeThemeCatalog,
  parseCornerRadiusInput,
  parseThemeTokenFile,
  resetThemeCatalog,
  resolveCornerRadius,
  resolveThemeDescription,
  serializeThemeCatalogCache,
} from "./nord";

const RPC_HOST = { host: { params: {}, handlers: { "anna.rpc": null } } } as const;

let themeSeq = 98000;
async function emitDemoEvent(
  app: Awaited<ReturnType<typeof open>>,
  type: string,
  payload: Record<string, unknown>,
) {
  themeSeq += 1;
  await app.host.send("anna.event", {
    seqId: themeSeq,
    transient: true,
    ts: Date.now(),
    type,
    payload,
  });
}

function demoRpcPosts(
  app: Awaited<ReturnType<typeof open>>,
  method: string,
): Array<{ method: string; params: Record<string, unknown> }> {
  return app.host
    .posts()
    .filter((p) => p.name === "anna.rpc")
    .map((p) => p.data as { method: string; params: Record<string, unknown> })
    .filter((d) => d.method === method);
}

test("Corner radius — clamp, parse, format, proportional radii, and legacy cornerStyle migration", () => {
  expect(CORNER_RADIUS_MIN).toBe(0);
  expect(CORNER_RADIUS_MAX).toBe(16);
  expect(CORNER_RADIUS_DEFAULT).toBe(12);

  expect(clampCornerRadius(-4)).toBe(0);
  expect(clampCornerRadius(0)).toBe(0);
  expect(clampCornerRadius(6.4)).toBe(6);
  expect(clampCornerRadius(16)).toBe(16);
  expect(clampCornerRadius(99)).toBe(16);
  expect(clampCornerRadius(Number.NaN)).toBe(12);

  expect(parseCornerRadiusInput("0")).toBe(0);
  expect(parseCornerRadiusInput("8px")).toBe(8);
  expect(parseCornerRadiusInput(" 14 px ")).toBe(14);
  expect(parseCornerRadiusInput("-3")).toBe(0);
  expect(parseCornerRadiusInput("40px")).toBe(16);
  expect(parseCornerRadiusInput("abc", 4)).toBe(4);

  expect(formatCornerRadius(0)).toBe("0px");
  expect(formatCornerRadius(6)).toBe("6px");
  expect(formatCornerRadius(16)).toBe("16px");

  // Legacy migration
  expect(resolveCornerRadius(undefined, "sharp")).toBe(0);
  expect(resolveCornerRadius(undefined, "rounded")).toBe(12);
  expect(resolveCornerRadius(undefined, undefined)).toBe(12);
  expect(resolveCornerRadius(10, "sharp")).toBe(10);
  expect(cornerStyleFromRadius(0)).toBe("sharp");
  expect(cornerStyleFromRadius(1)).toBe("rounded");

  // Proportional scaling: 0 -> strictly sharp, >0 -> sm < md < lg
  expect(getCornerRadii(0)).toEqual({ none: 0, sm: 0, md: 0, lg: 0, pill: 0 });
  expect(getCornerRadii(6)).toEqual({ none: 0, sm: 4, md: 6, lg: 8, pill: 999 });
  expect(getCornerRadii(12)).toEqual({ none: 0, sm: 8, md: 12, lg: 16, pill: 999 });
});

test("External theme token parser — valid custom JSON, partial overrides, and safe invalid fallback", () => {
  const validRes = parseThemeTokenFile(
    JSON.stringify({
      $schema: THEME_SURFACE_SCHEMA_URI,
      version: 1,
      id: "midnight-blue",
      name: "Midnight Blue",
      extends: "nord",
      dark: { bgBase: "#101828", bgFloatingPane: "#1D2939" },
    }),
    "midnight-blue.json",
    "C:/Users/dev/.anna/themes/midnight-blue.json",
  );
  expect(validRes.ok).toBe(true);
  if (validRes.ok && validRes.kind === "surface") {
    expect(validRes.theme.id).toBe("midnight-blue");
    expect(validRes.theme.dark.bgBase).toBe("#101828");
    expect(validRes.theme.dark.bgFloatingPane).toBe("#1D2939");
    expect(validRes.theme.light.bgBase).toBe(BUILTIN_SURFACE_THEMES[0]!.light.bgBase);
  }

  const invalidJson = parseThemeTokenFile("{ bad json", "bad.json", "/tmp/bad.json");
  expect(invalidJson.ok).toBe(false);

  const invalidColor = parseThemeTokenFile(
    JSON.stringify({ id: "bad", dark: { bgBase: "not-a-hex" } }),
    "bad.json",
    "/tmp/bad.json",
  );
  expect(invalidColor.ok).toBe(false);

  // Applying a catalog with a custom theme immediately updates getThemePalette reactively
  if (validRes.ok && validRes.kind === "surface") {
    applyThemeCatalog(
      mergeThemeCatalog({
        themesDir: "C:/Users/dev/.anna/themes",
        externalSurfaces: [validRes.theme],
        externalAccents: [],
        errors: [],
        revision: 1,
      }),
    );
    const p = getThemePalette("dark", "midnight-blue", "morning-gold", 8);
    expect(p.bgBase).toBe("#101828");
    expect(p.bgFloatingPane).toBe("#1D2939");
    expect(p.cornerRadius).toBe(8);
    expect(p.radius.md).toBe(8);
  }
  // Unknown theme id safely falls back to built-in stone without throwing
  const fallback = getThemePalette("dark", "non-existent-theme", "morning-gold", 6);
  expect(fallback.surfaceId).toBe("stone");
  resetThemeCatalog();
});

test("Settings UI — redesigned multi-tone Surface cards, external theme hot-reload, Accent chips & Corner Radius stepper (zh + en)", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");

  // 1. Binary sharp/rounded toggle is removed; single numeric Corner Radius stepper matches Font Size stepper
  expect(app.layout("id:settings-seg-corner-style")).toBeNull();
  expect(app.layout("id:settings-corner-sharp")).toBeNull();
  expect(app.layout("id:settings-corner-rounded")).toBeNull();

  const radiusBox = app.layout("id:settings-corner-radius-stepper")!;
  const fontBox = app.layout("id:settings-font-size-stepper")!;
  expect(radiusBox).not.toBeNull();
  expect(fontBox).not.toBeNull();
  expect(Math.abs(radiusBox.width - fontBox.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(radiusBox.height - fontBox.height)).toBeLessThanOrEqual(1);
  expect(app.value("id:settings-corner-radius-input")).toBe("12px");

  // No error banner initially
  expect(app.layout("id:settings-themes-error-banner")).toBeNull();

  // Stepping to 0px switches to sharp mode (0px) and disables decrement
  await app.clear("id:settings-corner-radius-input");
  await app.type("id:settings-corner-radius-input", "0");
  await app.submit("id:settings-corner-radius-input");
  expect(app.value("id:settings-corner-radius-input")).toBe("0px");
  expect(app.storage()["anna.theme.cornerRadius"]).toBe("0");
  expect(app.storage()["anna.theme.cornerStyle"]).toBe("sharp");
  expect(app.accessibility("id:settings-corner-radius-dec")?.disabled).toBe(true);

  // Typing 10 updates to 10px, and typing >16 clamps cleanly to 16px and disables increment
  await app.clear("id:settings-corner-radius-input");
  await app.type("id:settings-corner-radius-input", "10");
  await app.submit("id:settings-corner-radius-input");
  expect(app.value("id:settings-corner-radius-input")).toBe("10px");
  expect(app.storage()["anna.theme.cornerRadius"]).toBe("10");
  expect(app.storage()["anna.theme.cornerStyle"]).toBe("rounded");

  await app.clear("id:settings-corner-radius-input");
  await app.type("id:settings-corner-radius-input", "99");
  await app.submit("id:settings-corner-radius-input");
  expect(app.value("id:settings-corner-radius-input")).toBe("16px");
  expect(app.accessibility("id:settings-corner-radius-inc")?.disabled).toBe(true);

  // 2. Unified Theme Studio: single top live PREVIEW + 3-column equal-width rounded-rect grid (8 natural themes)
  expect(app.layout("id:settings-theme-studio")).not.toBeNull();
  expect(app.layout("id:settings-surface-grid")).not.toBeNull();
  const livePreview = app.layout("id:settings-theme-live-preview");
  expect(livePreview).not.toBeNull();
  expect(app.layout("id:settings-surface-live-preview")).toBeNull();
  const surfGrid = app.layout("id:settings-surface-grid")!;
  expect(surfGrid.y).toBeGreaterThanOrEqual(livePreview!.y + livePreview!.height);
  // P2-1: Theme grid collapses to the active row by default; expanding reveals all 8 presets
  expect(app.layout("id:settings-themes-expand-btn")).not.toBeNull();
  expect(app.layout("id:settings-preset-stone")).not.toBeNull();
  expect(app.layout("id:settings-preset-ocean")).toBeNull();
  await app.press("id:settings-themes-expand-btn");
  for (const s of BUILTIN_SURFACE_THEMES) {
    const btn = app.layout(`id:settings-preset-${s.id}`);
    const lbl = app.layout(`id:settings-preset-label-${s.id}`);
    expect(btn).not.toBeNull();
    expect(lbl).not.toBeNull();
    expect(lbl!.clipped).toBe(false);
    expect(lbl!.width).toBeLessThanOrEqual(btn!.width + 1);
  }
  // Every card in the 3-col grid is exactly as wide as the others
  const surfWidths = BUILTIN_SURFACE_THEMES.map((s) => app.layout(`id:settings-preset-${s.id}`)!.width);
  for (const w of surfWidths) expect(Math.abs(w - surfWidths[0]!)).toBeLessThanOrEqual(1);
  expect(livePreview!.width).toBeGreaterThanOrEqual(120);
  // First 3 items in unified grid share row 1; 4th wraps onto row 2 (3-per-row grid at default size)
  const p0 = app.layout("id:settings-preset-forest")!;
  const p2 = app.layout("id:settings-preset-canyon")!;
  const p3 = app.layout("id:settings-preset-stone")!;
  expect(Math.abs(p0.y - p2.y)).toBeLessThanOrEqual(1);
  expect(p3.y).toBeGreaterThan(p0.y + p0.height - 1);

  // Accent bar picker: single-row horizontal scroll rail (16 rainbow colors), full-width divider,
  // varied-height flat-bottom bars above; Hex stays hidden at rest and appears only on hover or selection with zero height jitter
  expect(app.layout("id:settings-accent-group-seg")).toBeNull();
  expect(app.layout("id:settings-accent-scroll-rail")).not.toBeNull();
  const divider = app.layout("id:settings-accent-divider");
  const mapleBar = app.layout("id:settings-accent-bar-maple-red");
  const ochreBar = app.layout("id:settings-accent-bar-ochre-orange");
  const accentRowBefore = app.layout("id:settings-accent-swatch-row");
  expect(divider && mapleBar && ochreBar && accentRowBefore).toBeTruthy();
  if (divider && mapleBar && ochreBar) {
    expect(Math.abs(mapleBar.y + mapleBar.height - divider.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(ochreBar.y + ochreBar.height - divider.y)).toBeLessThanOrEqual(1);
    expect(mapleBar.height).not.toBe(ochreBar.height);
  }
  // At rest (Theme Default selected), none of the 16 rainbow swatches display a resting Hex code
  for (const acc of BUILTIN_ACCENT_THEMES) {
    expect(app.layout(`id:settings-accent-hex-${acc.id}`)).toBeNull();
  }
  // Hovering a rainbow swatch reveals ONLY its Hex below the divider without shifting row height or bar height (C-158 0-reflow)
  const mapleBarHeightBefore = mapleBar!.height;
  await app.hover("id:settings-accent-maple-red");
  const mapleHexHover = app.layout("id:settings-accent-hex-maple-red");
  const mapleBarAfterHover = app.layout("id:settings-accent-bar-maple-red");
  const accentRowHover = app.layout("id:settings-accent-swatch-row");
  expect(mapleHexHover).not.toBeNull();
  expect(mapleBarAfterHover?.height).toBe(mapleBarHeightBefore);
  expect(app.layout("id:settings-accent-hex-ochre-orange")).toBeNull();
  if (divider && mapleHexHover && accentRowBefore && accentRowHover) {
    expect(mapleHexHover.y).toBeGreaterThanOrEqual(divider.y + divider.height);
    expect(Math.abs(accentRowHover.height - accentRowBefore.height)).toBeLessThanOrEqual(1);
  }
  // Moving pointer away hides the hover Hex cleanly again
  await app.hover("id:settings-theme-live-preview");
  expect(app.layout("id:settings-accent-hex-maple-red")).toBeNull();
  // All 16 rainbow swatches sit on the SAME single horizontal row (never wrap)
  const railSwatches = BUILTIN_ACCENT_THEMES.map((a) => app.layout(`id:settings-accent-${a.id}`)!);
  for (let i = 1; i < railSwatches.length; i += 1) {
    expect(Math.abs(railSwatches[i]!.y - railSwatches[0]!.y)).toBeLessThanOrEqual(1);
    expect(railSwatches[i]!.x).toBeGreaterThan(railSwatches[i - 1]!.x);
  }
  expect(app.layout("id:settings-themes-open-dir-btn")).not.toBeNull();
  expect(app.layout("id:settings-themes-reload-btn")).not.toBeNull();

  await app.press("id:settings-themes-open-dir-btn");
  expect(demoRpcPosts(app, "theme.openDir").length).toBeGreaterThanOrEqual(1);

  await app.press("id:settings-themes-reload-btn");
  expect(demoRpcPosts(app, "theme.reload").length).toBeGreaterThanOrEqual(1);

  // 3. Hot-reload event (`theme.catalogUpdated`) adds custom theme + updates Forest override live + displays invalid JSON warning
  const parsedCustom = parseThemeTokenFile(
    JSON.stringify({
      $schema: THEME_SURFACE_SCHEMA_URI,
      version: 1,
      id: "tokyo-night",
      name: "Tokyo Night",
      extends: "stone",
      dark: { bgBase: "#1A1B26", bgFloatingPane: "#24283B" },
    }),
    "tokyo-night.json",
    "C:/Users/dev/.anna/themes/tokyo-night.json",
  );
  const parsedOceanOverride = parseThemeTokenFile(
    JSON.stringify({
      $schema: THEME_SURFACE_SCHEMA_URI,
      version: 1,
      id: "ocean",
      name: "Ocean",
      dark: { bgBase: "#1B2230" },
    }),
    "ocean.json",
    "C:/Users/dev/.anna/themes/ocean.json",
  );
  const parsedLongZh = parseThemeTokenFile(
    JSON.stringify({
      $schema: THEME_SURFACE_SCHEMA_URI,
      version: 1,
      id: "midnight-blue-zh",
      name: "深海午夜蓝灰",
      extends: "ocean",
      dark: { bgBase: "#121826" },
    }),
    "midnight-blue-zh.json",
    "C:/Users/dev/.anna/themes/midnight-blue-zh.json",
  );
  expect(parsedCustom.ok && parsedCustom.kind === "surface").toBe(true);
  expect(parsedOceanOverride.ok && parsedOceanOverride.kind === "surface").toBe(true);
  expect(parsedLongZh.ok && parsedLongZh.kind === "surface").toBe(true);

  if (
    parsedCustom.ok &&
    parsedCustom.kind === "surface" &&
    parsedOceanOverride.ok &&
    parsedOceanOverride.kind === "surface" &&
    parsedLongZh.ok &&
    parsedLongZh.kind === "surface"
  ) {
    const catalog = mergeThemeCatalog({
      themesDir: "C:/Users/dev/.anna/themes",
      externalSurfaces: [parsedOceanOverride.theme, parsedCustom.theme, parsedLongZh.theme],
      externalAccents: [],
      errors: [
        {
          fileName: "broken.json",
          filePath: "C:/Users/dev/.anna/themes/broken.json",
          message: "Invalid JSON: Unexpected token",
        },
      ],
      revision: 2,
    });
    await emitDemoEvent(app, "theme.catalogUpdated", catalog as unknown as Record<string, unknown>);
  }

  expect(app.layout("id:settings-surface-tokyo-night")).not.toBeNull();
  expect(app.layout("id:settings-surface-midnight-blue-zh")).not.toBeNull();
  expect(app.layout("id:settings-themes-error-banner")).not.toBeNull();
  for (const id of ["tokyo-night", "midnight-blue-zh"]) {
    const lbl = app.layout(`id:settings-surface-label-${id}`);
    expect(lbl).not.toBeNull();
    expect(lbl!.clipped).toBe(false);
  }
  await app.press("id:settings-mode-dark");
  await app.press("id:settings-preset-ocean");
  expect(
    app.viewStyle("id:settings-theme-preview-canvas")?.backgroundColor?.toLowerCase().startsWith("#1b2230"),
  ).toBe(true);
  expect(app.texts().join("\n")).toContain("broken.json");

  // Select custom theme and verify live selection + RPC dispatch
  await app.press("id:settings-surface-tokyo-night");
  expect(app.accessibility("id:settings-surface-tokyo-night")?.selected).toBe(true);
  expect(demoRpcPosts(app, "settings.update").slice(-1)[0]?.params.surfaceTheme).toBe("tokyo-night");

  // 4. Rainbow accent swatch selects cleanly, reveals ONLY selected Hex, and dispatches RPC
  await app.press("id:settings-accent-coral-orange");
  expect(app.accessibility("id:settings-accent-coral-orange")?.selected).toBe(true);
  expect(demoRpcPosts(app, "settings.update").slice(-1)[0]?.params.accentTheme).toBe("coral-orange");
  expect(app.texts().join("\n")).toContain("珊瑚橘");
  expect(app.layout("id:settings-accent-hex-coral-orange")).not.toBeNull();
  expect(app.layout("id:settings-accent-hex-maple-red")).toBeNull();

  // 5. Font size increments (+4 and +8): unified theme cards adapt cleanly without clipping or overflow
  for (const deltaInput of ["4", "8", "0"]) {
    await app.clear("id:settings-font-size-input");
    await app.type("id:settings-font-size-input", deltaInput);
    await app.submit("id:settings-font-size-input");
    const studioNow = app.layout("id:settings-theme-studio")!;
    const gridNow = app.layout("id:settings-surface-grid")!;
    const previewNow = app.layout("id:settings-theme-live-preview")!;
    expect(gridNow.y).toBeGreaterThanOrEqual(previewNow.y + previewNow.height);
    expect(previewNow.width).toBeGreaterThanOrEqual(120);
    expect(gridNow.width).toBeLessThanOrEqual(studioNow.width + 1);
    for (const s of BUILTIN_SURFACE_THEMES) {
      const btn = app.layout(`id:settings-preset-${s.id}`)!;
      const lbl = app.layout(`id:settings-preset-label-${s.id}`)!;
      expect(btn).not.toBeNull();
      expect(lbl).not.toBeNull();
      expect(lbl.width).toBeLessThanOrEqual(btn.width + 1);
      expect(lbl.height).toBeLessThanOrEqual(btn.height + 1);
      expect(lbl.clipped).toBe(false);
    }
  }

  // 6. Switch to English locale -> zero hardcoded Chinese in Appearance card labels
  await app.press("id:settings-lang-en");
  const enJoined = app.texts().join("\n");
  expect(enJoined).toContain("Corner Radius");
  expect(enJoined).toContain("Theme & Colors");
  expect(enJoined).toContain("Layout, Font & Motion");
  expect(enJoined).toContain("Accent Color");
  expect(enJoined).not.toContain("圆角半径");
  expect(enJoined).not.toContain("外挂主题 JSON 解析失败");
});

test("C-030 computeSurfacePickerLayout — adapts columns & widths across fontSizeDelta (+0..+8) and long names", () => {
  const builtinItems = BUILTIN_SURFACE_THEMES.map((s) => ({ name: s.name, hasDot: false }));
  const defaultLayout = computeSurfacePickerLayout({
    splitWidth: 440,
    items: builtinItems,
    fontSize: 11.5,
  });
  expect(defaultLayout.columns).toBe(3);
  expect(defaultLayout.gridWidth + 12 + defaultLayout.minPreviewWidth).toBeLessThanOrEqual(440);
  // Each column must comfortably exceed Catppuccin's estimated single-line width
  const catWidth = estimateSurfaceChipWidth("Catppuccin", 11.5, false);
  expect((defaultLayout.gridWidth - 8) / 3).toBeGreaterThanOrEqual(catWidth - 1);

  // Large font size (+8 => 19.5pt) steps down columns so chips never truncate or crush live preview
  const largeFontLayout = computeSurfacePickerLayout({
    splitWidth: 440,
    items: [...builtinItems, { name: "Tokyo Night", hasDot: true }, { name: "深海午夜蓝灰", hasDot: true }],
    fontSize: 19.5,
  });
  expect(largeFontLayout.columns).toBeLessThan(3);
  expect(largeFontLayout.gridWidth + 12 + largeFontLayout.minPreviewWidth).toBeLessThanOrEqual(440);

  // Narrow right pane (320px => split ~254px) stays side-by-side without horizontal overflow
  const narrowLayout = computeSurfacePickerLayout({
    splitWidth: 254,
    items: builtinItems,
    fontSize: 11.5,
  });
  expect(narrowLayout.columns).toBeLessThanOrEqual(2);
  expect(narrowLayout.gridWidth + 12 + narrowLayout.minPreviewWidth).toBeLessThanOrEqual(254);
});

test("C-079 16-color rainbow accent rail — exact rainbow order, WCAG AA contrast across all 8 themes, accents.json round-trip", () => {
  expect(BUILTIN_ACCENT_GROUPS.map((g) => g.id)).toEqual(["rainbow"]);
  expect(accentsInGroup(BUILTIN_ACCENT_THEMES, "rainbow").length).toBe(16);
  expect(BUILTIN_ACCENT_THEMES.map((a) => a.swatch)).toEqual([
    "#B53D4E",
    "#B85A3A",
    "#D96B43",
    "#E08642",
    "#A67C24",
    "#C89B2B",
    "#E0B43C",
    "#2F7D63",
    "#489E7E",
    "#237B85",
    "#3BA2B3",
    "#2B6EA6",
    "#4F83D1",
    "#684BA6",
    "#8F72CC",
    "#4E5663",
  ]);

  // Derived tokens: text >= 4.5 and bars >= 3 on every built-in resting canvas; fill/fg >= 4.5
  for (const acc of BUILTIN_ACCENT_THEMES) {
    for (const mode of ["dark", "light"] as const) {
      const a = acc[mode];
      expect(contrastRatio(a.accent, a.accentFg)).toBeGreaterThanOrEqual(4.5);
      for (const surface of BUILTIN_SURFACE_THEMES) {
        for (const canvas of [surface[mode].bgBase, surface[mode].bgSurface, surface[mode].bgSidebar]) {
          expect(contrastRatio(a.accentText, canvas)).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(a.accentBar, canvas)).toBeGreaterThanOrEqual(3);
        }
      }
    }
  }
  // Bright golds switch to dark ink instead of turning muddy
  expect(deriveAccentTokens("#E0B43C", "dark").accentFg).not.toBe("#FFFFFF");
  expect(deriveAccentTokens("#C89B2B", "light").accentFg).not.toBe("#FFFFFF");

  // accents.json export carries 16 built-in accents; legacy removed built-ins are filtered cleanly on merge
  const exported = buildAccentsFileJson(BUILTIN_ACCENT_THEMES);
  expect(exported.accents.length).toBe(16);
  expect(exported.accents.find((a) => a.id === "morning-gold")?.group).toBe("rainbow");
  const customFile = parseThemeTokenFile(
    JSON.stringify({
      $schema: THEME_ACCENTS_SCHEMA_URI,
      version: 1,
      accents: [
        { id: "morning-gold" },
        { id: "my-custom-pink", name: "My Pink", swatch: "#E85D9C" },
      ],
    }),
    "accents.json",
    "C:/x/accents.json",
  );
  expect(customFile.ok && customFile.kind === "accents").toBe(true);
  if (customFile.ok && customFile.kind === "accents") {
    const merged = mergeThemeCatalog({
      themesDir: "C:/x",
      externalSurfaces: [],
      externalAccents: customFile.accents,
      errors: [],
      revision: 1,
    });
    expect(merged.accents.length).toBe(17);
    expect(merged.accents[16]?.id).toBe("my-custom-pink");
    expect(merged.accents[16]?.source).toBe("custom");
  }
});

test("C-115 Multilingual theme/accent i18n resolution — zero hardcoded nameZh, unknown locale fallback, names[locale] & legacy nameZh compat", () => {
  // 1. All built-in definitions are free of hardcoded nameZh
  for (const preset of BUILTIN_TRI_ROLE_PRESETS) {
    expect(preset.nameZh).toBeUndefined();
    expect(resolveThemeName("en", "surface", preset)).toBe(preset.name);
    expect(resolveThemeName("zh", "surface", preset)).not.toBe(preset.name);
    // Unknown locale (e.g. ja/fr) falls back cleanly to English baseline `name` (never `zh`)
    expect(resolveThemeName("ja", "surface", preset)).toBe(preset.name);
    expect(resolveThemeName("fr", "surface", preset)).toBe(preset.name);
    // BCP-47 tag fallback (`zh-CN` -> `zh`, `en-US` -> `en`)
    expect(resolveThemeName("zh-CN", "surface", preset)).toBe(resolveThemeName("zh", "surface", preset));
    expect(resolveThemeName("en-US", "surface", preset)).toBe(preset.name);
  }
  for (const surface of BUILTIN_SURFACE_THEMES) {
    expect(surface.nameZh).toBeUndefined();
  }
  for (const accent of BUILTIN_ACCENT_THEMES) {
    expect(accent.nameZh).toBeUndefined();
    expect(resolveThemeName("en", "accent", accent)).toBe(accent.name);
    expect(resolveThemeName("zh", "accent", accent)).not.toBe(accent.name);
    expect(resolveThemeName("ja", "accent", accent)).toBe(accent.name);
  }
  for (const group of BUILTIN_ACCENT_GROUPS) {
    expect(group.nameZh).toBeUndefined();
    expect(resolveThemeName("zh", "accentGroup", group)).toBe("彩虹色板");
    expect(resolveThemeName("en", "accentGroup", group)).toBe("Rainbow");
    expect(resolveThemeName("ko", "accentGroup", group)).toBe("Rainbow");
  }
  expect(resolveThemeName("zh", "accentGroup", { id: "custom", name: "Custom" })).toBe("自定义");
  expect(resolveThemeName("en", "accentGroup", { id: "custom", name: "Custom" })).toBe("Custom");
  for (const calPal of CALENDAR_SWATCH_PALETTES) {
    expect(calPal.nameZh).toBeUndefined();
  }
  for (const calThemePal of CALENDAR_THEME_SWATCH_PALETTES) {
    expect(calThemePal.nameZh).toBeUndefined();
    expect(resolveThemeName("zh", "surface", calThemePal)).toBe(
      resolveThemeName("zh", "surface", BUILTIN_SURFACE_THEMES.find((s) => s.id === calThemePal.id)!),
    );
  }

  // 2. Built-in JSON exports carry zero hardcoded nameZh
  for (const exportedAcc of buildAccentsFileJson(BUILTIN_ACCENT_THEMES).accents) {
    expect(exportedAcc.nameZh).toBeUndefined();
  }

  // 3. External custom surface theme with multilingual `names` & `descriptions` + legacy `nameZh` fallback
  const customMultilang = parseThemeTokenFile(
    JSON.stringify({
      $schema: THEME_SURFACE_SCHEMA_URI,
      version: 1,
      id: "tokyo-night",
      name: "Tokyo Night",
      names: { zh: "东京夜色", ja: "東京ナイト", "zh-TW": "東京夜色" },
      description: "Deep neon night palette",
      descriptions: { zh: "深邃霓虹夜色", ja: "深いネオンナイト" },
      extends: "stone",
      dark: { bgBase: "#1A1B26" },
    }),
    "tokyo-night.json",
    "C:/x/tokyo-night.json",
  );
  expect(customMultilang.ok && customMultilang.kind === "surface").toBe(true);
  if (customMultilang.ok && customMultilang.kind === "surface") {
    expect(resolveThemeName("zh", "surface", customMultilang.theme)).toBe("东京夜色");
    expect(resolveThemeName("zh-TW", "surface", customMultilang.theme)).toBe("東京夜色");
    expect(resolveThemeName("zh-CN", "surface", customMultilang.theme)).toBe("东京夜色");
    expect(resolveThemeName("ja", "surface", customMultilang.theme)).toBe("東京ナイト");
    expect(resolveThemeName("ja-JP", "surface", customMultilang.theme)).toBe("東京ナイト");
    expect(resolveThemeName("en", "surface", customMultilang.theme)).toBe("Tokyo Night");
    expect(resolveThemeName("fr", "surface", customMultilang.theme)).toBe("Tokyo Night");
    expect(resolveThemeDescription(customMultilang.theme, "zh")).toBe("深邃霓虹夜色");
    expect(resolveThemeDescription(customMultilang.theme, "ja")).toBe("深いネオンナイト");
    expect(resolveThemeDescription(customMultilang.theme, "fr")).toBe("Deep neon night palette");

    // Round-trip via buildSurfaceThemeFileJson & compact catalog cache preserves `names`
    const exportedJson = buildSurfaceThemeFileJson(customMultilang.theme);
    expect(exportedJson.names).toEqual({ zh: "东京夜色", ja: "東京ナイト", "zh-TW": "東京夜色" });
    const merged = mergeThemeCatalog({
      themesDir: "C:/x",
      externalSurfaces: [customMultilang.theme],
      externalAccents: [],
      errors: [],
      revision: 1,
    });
    const compact = serializeThemeCatalogCache(merged);
    const restored = deserializeThemeCatalogCache(compact);
    expect(restored?.surfaces.find((s) => s.id === "tokyo-night")?.names?.ja).toBe("東京ナイト");
  }

  // 4. Legacy external surface & accent files using deprecated `nameZh` keep full backward compatibility
  const legacySurface = parseThemeTokenFile(
    JSON.stringify({
      $schema: THEME_SURFACE_SCHEMA_URI,
      version: 1,
      id: "legacy-indigo",
      name: "Legacy Indigo",
      nameZh: "遗留靛蓝",
      extends: "ocean",
      dark: { bgBase: "#13172A" },
    }),
    "legacy-indigo.json",
    "C:/x/legacy-indigo.json",
  );
  expect(legacySurface.ok && legacySurface.kind === "surface").toBe(true);
  if (legacySurface.ok && legacySurface.kind === "surface") {
    expect(resolveThemeName("zh", "surface", legacySurface.theme)).toBe("遗留靛蓝");
    expect(resolveThemeName("zh-CN", "surface", legacySurface.theme)).toBe("遗留靛蓝");
    expect(resolveThemeName("en", "surface", legacySurface.theme)).toBe("Legacy Indigo");
    expect(resolveThemeName("ja", "surface", legacySurface.theme)).toBe("Legacy Indigo");
  }

  // Priority check: `names.zh` wins over legacy `nameZh` when both are present
  expect(
    resolveThemeName("zh", "accent", {
      id: "custom-coral",
      name: "Custom Coral",
      names: { zh: "新珊瑚", ko: "커스텀 코랄" },
      nameZh: "旧珊瑚",
    }),
  ).toBe("新珊瑚");
  expect(
    resolveThemeName("ko", "accent", {
      id: "custom-coral",
      name: "Custom Coral",
      names: { zh: "新珊瑚", ko: "커스텀 코랄" },
      nameZh: "旧珊瑚",
    }),
  ).toBe("커스텀 코랄");
});

test("C-158: Reduced motion / macOS shadow suppression, motion transition getters & glideScroll", () => {
  const darkPal = getThemePalette("dark", "nord", "frost", "rounded");
  try {
    setGlobalUiAnimationsEnabled(true);
    expect({ ...HOVER_TRANSITION }.transitionDuration).toBe(110);
    expect({ ...HOVER_TRANSITION }.transitionProperty).toBe("background-color, border-color, opacity");
    expect({ ...CHEVRON_TRANSITION }.transitionDuration).toBe(150);
    expect({ ...COLLAPSE_BODY_FADE_TRANSITION }.transitionDuration).toBe(180);
    expect(glideScroll()).toEqual({ smoothWheel: true });

    setGlobalUiAnimationsEnabled(false);
    expect({ ...HOVER_TRANSITION }.transitionDuration).toBe(0);
    expect({ ...HOVER_TRANSITION }.transitionProperty).toBeUndefined();
    expect({ ...CHEVRON_TRANSITION }.transitionDuration).toBe(0);
    expect({ ...CHEVRON_TRANSITION }.transitionProperty).toBeUndefined();
    expect({ ...COLLAPSE_BODY_FADE_TRANSITION }.transitionDuration).toBe(0);
    expect({ ...COLLAPSE_BODY_FADE_TRANSITION }.transitionProperty).toBeUndefined();
    expect(glideScroll()).toEqual({});

    const suppressedChrome = resolveCardChrome(darkPal);
    expect(suppressedChrome.cardShadow).toBeUndefined();
    expect(suppressedChrome.borderColor).toBe(darkPal.lineDefault);
  } finally {
    setGlobalUiAnimationsEnabled(true);
  }
});
