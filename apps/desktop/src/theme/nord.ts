import { computed, platform, signal } from "nsh";
import { isAppMotionReduced } from "./motion";
import {
  ACCENTS_THEME_FILE_NAME,
  BUILTIN_ACCENT_GROUPS,
  BUILTIN_ACCENT_THEMES,
  BUILTIN_TRI_ROLE_PRESETS as SHARED_BUILTIN_TRI_ROLE_PRESETS,
  CUSTOM_ACCENT_GROUP_ID,
  DEFAULT_ACCENT_THEME_ID,
  DEFAULT_SIDEBAR_RAIL_STYLE,
  DEFAULT_SURFACE_THEME_ID,
  DEFAULT_TRI_ROLE_PRESET_ID,
  LEGACY_ACCENT_ID_MAP,
  LEGACY_THEME_ID_MAP,
  accentsInGroup,
  contrastRatio,
  deriveAccentTokens,
  deserializeThemeCatalogCache,
  getTriRolePreset as sharedGetTriRolePreset,
  isLegacyThemeId,
  isTriRolePresetId,
  listAccentGroupIds,
  lookupLocalizedText,
  migrateAccentThemeId,
  migrateTriRolePresetId,
  resolveAccentGroupId,
  resolveSidebarStructuralTokens,
  resolveThemeDescription,
  resolveThemeDisplayName,
  resolveTriRolePaletteTokens as sharedResolveTriRolePaletteTokens,
  serializeThemeCatalogCache,
  themeDisplayNameKey,
  BUILTIN_SURFACE_THEMES as SHARED_BUILTIN_SURFACE_THEMES,
  CORNER_RADIUS_DEFAULT,
  CORNER_RADIUS_MAX,
  CORNER_RADIUS_MIN,
  THEME_ACCENTS_SCHEMA_URI,
  THEME_ID_PATTERN,
  THEME_SURFACE_SCHEMA_URI,
  THEME_TOKEN_SCHEMA_VERSION,
  buildAccentsFileJson,
  buildSurfaceThemeFileJson,
  clampCornerRadius,
  cornerRadius,
  cornerStyleFromRadius,
  createDefaultThemeCatalog as sharedCreateDefaultThemeCatalog,
  formatCornerRadius,
  getCornerRadii,
  getElevationTokens,
  hexToRgba,
  mergeThemeCatalog,
  parseCornerRadiusInput,
  parseThemeTokenFile,
  resolveCornerRadius,
  resolveSurfaceModeTokens,
  resolveThemePalette as sharedResolveThemePalette,
  type AccentGroupId,
  type AccentGroupMeta,
  type AccentThemeId,
  type AccentThemeMeta,
  type AccentTokens,
  type BuiltinAccentThemeId,
  type BuiltinSurfaceThemeId,
  type CornerRadii,
  type CornerStyle,
  type LocalizableThemeDescriptionItem,
  type LocalizableThemeItem,
  type NordPalette,
  type ResolveThemePaletteOptions,
  type SidebarRailStyle,
  type SidebarStructuralTokens,
  type SurfaceBaseTokens,
  type SurfaceElevationOverrides,
  type SurfaceThemeId,
  type SurfaceThemeMeta,
  type SurfaceTokens,
  type ThemeCatalogSnapshotDTO,
  type ThemeDisplayNameKind,
  type ThemeKeyTranslator,
  type ThemeLoadErrorDTO,
  type ThemeMode,
  type ThemeOpenDirResultDTO,
  type TriRoleModeColors,
  type TriRoleThemePresetId,
  type TriRoleThemePresetMeta,
} from "../../../../packages/shared/src/theme-tokens";

export {
  ACCENTS_THEME_FILE_NAME,
  BUILTIN_ACCENT_GROUPS,
  BUILTIN_ACCENT_THEMES,
  CUSTOM_ACCENT_GROUP_ID,
  DEFAULT_ACCENT_THEME_ID,
  DEFAULT_SIDEBAR_RAIL_STYLE,
  DEFAULT_SURFACE_THEME_ID,
  DEFAULT_TRI_ROLE_PRESET_ID,
  LEGACY_ACCENT_ID_MAP,
  LEGACY_THEME_ID_MAP,
  accentsInGroup,
  contrastRatio,
  deriveAccentTokens,
  deserializeThemeCatalogCache,
  isLegacyThemeId,
  isTriRolePresetId,
  listAccentGroupIds,
  lookupLocalizedText,
  migrateAccentThemeId,
  migrateTriRolePresetId,
  resolveAccentGroupId,
  resolveSidebarStructuralTokens,
  resolveThemeDescription,
  resolveThemeDisplayName,
  serializeThemeCatalogCache,
  themeDisplayNameKey,
  CORNER_RADIUS_DEFAULT,
  CORNER_RADIUS_MAX,
  CORNER_RADIUS_MIN,
  THEME_ACCENTS_SCHEMA_URI,
  THEME_ID_PATTERN,
  THEME_SURFACE_SCHEMA_URI,
  THEME_TOKEN_SCHEMA_VERSION,
  buildAccentsFileJson,
  buildSurfaceThemeFileJson,
  clampCornerRadius,
  cornerRadius,
  cornerStyleFromRadius,
  formatCornerRadius,
  getCornerRadii,
  getElevationTokens,
  hexToRgba,
  mergeThemeCatalog,
  parseCornerRadiusInput,
  parseThemeTokenFile,
  resolveCornerRadius,
  resolveSurfaceModeTokens,
  type AccentGroupId,
  type AccentGroupMeta,
  type AccentThemeId,
  type AccentThemeMeta,
  type AccentTokens,
  type BuiltinAccentThemeId,
  type BuiltinSurfaceThemeId,
  type CornerRadii,
  type CornerStyle,
  type LocalizableThemeDescriptionItem,
  type LocalizableThemeItem,
  type NordPalette,
  type ResolveThemePaletteOptions,
  type SidebarRailStyle,
  type SidebarStructuralTokens,
  type SurfaceBaseTokens,
  type SurfaceElevationOverrides,
  type SurfaceThemeId,
  type SurfaceThemeMeta,
  type SurfaceTokens,
  type ThemeCatalogSnapshotDTO,
  type ThemeDisplayNameKind,
  type ThemeKeyTranslator,
  type ThemeLoadErrorDTO,
  type ThemeMode,
  type ThemeOpenDirResultDTO,
  type TriRoleModeColors,
  type TriRoleThemePresetId,
  type TriRoleThemePresetMeta,
};

/**
 * Stone Dark calibrated surface tokens (Plan B: #1A1D1F cold basalt charcoal + Option 2 rail):
 * - Left structural rail (`sidebarBg`): #2B2F34
 * - Top bar / Right pane / sub-sidebar: #171A1C
 * - Main chat canvas (`bgBase`):        #1A1D1F
 * - Cards / Inputs:                     #222629
 * - Elevated / Hover surface:           #272B2F
 */
const STONE_DARK_PLAN_B_SURFACE: SurfaceTokens & Required<SurfaceElevationOverrides> = (() => {
  const sharedStone =
    SHARED_BUILTIN_SURFACE_THEMES.find((s) => s.id === "stone") ?? SHARED_BUILTIN_SURFACE_THEMES[0]!;
  return resolveSurfaceModeTokens("dark", {
    ...sharedStone.dark,
    bgBase: "#1A1D1F",
    bgTitlebar: "#171A1C",
    bgSidebar: "#171A1C",
    bgSurface: "#171A1C",
    bgFloatingPane: "#171A1C",
    bgHeader: "#222629",
    bgDiff: "#222629",
    bgInput: "#222629",
    bgHuddle: "#222629",
    diffHunkBg: "#222629",
    bgModal: "#222629",
    bgElevated: "#272B2F",
    bgHover: "#272B2F",
    bgActive: "#2D3237",
    bgTerm: "#121416",
    bgResolved: "#1E2624",
    bgBackdrop: "rgba(10, 12, 14, 0.72)",
    lineSubtle: "rgba(255, 255, 255, 0.08)",
    lineDefault: "#2A2F33",
    lineStrong: "#383E45",
    lineFloat: "#32373D",
    shadowCard: "none",
    shadowFloatingPane: "none",
    textPrimary: "#E9ECEF",
    textBody: "#DCE1E6",
    textSecondary: "#C2C9D0",
    textMuted: "#8E969E",
    textFaint: "#7E8790",
  });
})();

const STONE_DARK_PLAN_B_MODE_COLORS: TriRoleModeColors = {
  primary: "#6A9BE3",
  secondary: "#2B2F34",
  tint: "#1A1D1F",
  highlight: "#6A9BE3",
};

function resolveStoneDarkSidebarTokens(
  railStyle: SidebarRailStyle,
  accentHex: string,
): SidebarStructuralTokens {
  const base = resolveSidebarStructuralTokens("dark", railStyle, {
    secondaryHex: "#2B2F34",
    accentHex,
    lightRailBg: "#171A1C",
    cardBg: "#222629",
    textPrimary: "#E9ECEF",
    textSecondary: "#C2C9D0",
    textMuted: "#8E969E",
    bgHover: "#272B2F",
    lineSubtle: "rgba(255, 255, 255, 0.08)",
  });
  if (railStyle === "dark") {
    return {
      ...base,
      sidebarLine: "rgba(255, 255, 255, 0.12)",
      sidebarTextPrimary: "#E9ECEF",
      sidebarTextSecondary: "rgba(233, 236, 239, 0.78)",
      sidebarTextMuted: "rgba(233, 236, 239, 0.58)",
      sidebarActiveBg: "#1A1D1F",
      sidebarActiveText: "#E9ECEF",
      sidebarActiveSub: "#8E969E",
    };
  }
  return base;
}

export const BUILTIN_TRI_ROLE_PRESETS: readonly TriRoleThemePresetMeta[] =
  SHARED_BUILTIN_TRI_ROLE_PRESETS.map((preset) =>
    preset.id === "stone"
      ? {
          ...preset,
          dark: { ...STONE_DARK_PLAN_B_MODE_COLORS },
        }
      : preset,
  );

export function getTriRolePreset(id: string | null | undefined): TriRoleThemePresetMeta | undefined {
  const matched = sharedGetTriRolePreset(id);
  if (!matched) return undefined;
  return matched.id === "stone"
    ? BUILTIN_TRI_ROLE_PRESETS.find((p) => p.id === "stone") ?? matched
    : matched;
}

export function resolveTriRolePaletteTokens(
  preset: TriRoleThemePresetMeta,
  mode: ThemeMode,
  railStyle: SidebarRailStyle = DEFAULT_SIDEBAR_RAIL_STYLE,
): {
  surface: SurfaceTokens & Required<SurfaceElevationOverrides>;
  accent: AccentTokens;
  sidebar: SidebarStructuralTokens;
} {
  if (preset.id === "stone" && mode === "dark") {
    const stonePreset =
      BUILTIN_TRI_ROLE_PRESETS.find((p) => p.id === "stone") ?? preset;
    const base = sharedResolveTriRolePaletteTokens(stonePreset, "dark", railStyle);
    return {
      surface: { ...STONE_DARK_PLAN_B_SURFACE },
      accent: base.accent,
      sidebar: resolveStoneDarkSidebarTokens(railStyle, stonePreset.dark.primary),
    };
  }
  return sharedResolveTriRolePaletteTokens(preset, mode, railStyle);
}

export const BUILTIN_SURFACE_THEMES: readonly SurfaceThemeMeta[] =
  SHARED_BUILTIN_SURFACE_THEMES.map((theme) =>
    theme.id === "stone"
      ? {
          ...theme,
          darkPreview: "#2B2F34",
          dark: { ...STONE_DARK_PLAN_B_SURFACE },
        }
      : theme,
  );

function normalizeCatalogSurfaces(surfaces: readonly SurfaceThemeMeta[]): SurfaceThemeMeta[] {
  return surfaces.map((s) =>
    s.id === "stone" && s.source !== "custom" && s.overridden !== true
      ? {
          ...s,
          darkPreview: "#2B2F34",
          dark: { ...STONE_DARK_PLAN_B_SURFACE },
        }
      : s,
  );
}

export function createDefaultThemeCatalog(themesDir = ""): ThemeCatalogSnapshotDTO {
  const base = sharedCreateDefaultThemeCatalog(themesDir);
  return {
    ...base,
    surfaces: normalizeCatalogSurfaces(base.surfaces),
  };
}

export function resolveThemePalette(
  mode: ThemeMode,
  surfaceId: SurfaceThemeId = DEFAULT_SURFACE_THEME_ID,
  accentId: AccentThemeId = DEFAULT_ACCENT_THEME_ID,
  cornerInput: number | CornerStyle = CORNER_RADIUS_DEFAULT,
  catalog?: Pick<ThemeCatalogSnapshotDTO, "surfaces" | "accents"> | null,
  options?: ResolveThemePaletteOptions,
): NordPalette {
  const resolved = sharedResolveThemePalette(mode, surfaceId, accentId, cornerInput, catalog, options);
  if (resolved.mode === "dark" && resolved.triRolePresetId === "stone") {
    const overriddenStone = catalog?.surfaces?.find(
      (s) => s.id === "stone" && s.overridden === true,
    );
    if (!overriddenStone) {
      return {
        ...resolved,
        ...STONE_DARK_PLAN_B_SURFACE,
        ...resolveStoneDarkSidebarTokens(resolved.sidebarRailStyle, resolved.accent),
      };
    }
  }
  return resolved;
}

/** Built-in surface presets (Stone Dark calibrated to Plan B #1A1D1F; all others match shared tokens). */
export const SURFACE_THEMES: readonly SurfaceThemeMeta[] = BUILTIN_SURFACE_THEMES;
/** Built-in accent presets (Single Source of Truth in `packages/shared/src/theme-tokens.ts`). */
export const ACCENT_THEMES: readonly AccentThemeMeta[] = BUILTIN_ACCENT_THEMES;

/**
 * Shared reactive corner-radius state (`0..16px`, default `6px`; `0` = sharp) so self-contained
 * emblems stay synchronized without threading props.
 */
export const activeCornerRadius = signal<number>(CORNER_RADIUS_DEFAULT);

export const activeCornerStyle = computed<CornerStyle>(() =>
  cornerStyleFromRadius(activeCornerRadius()),
);

export function setActiveCornerRadius(radius: number): void {
  const clamped = clampCornerRadius(radius);
  if (activeCornerRadius() !== clamped) {
    activeCornerRadius.set(clamped);
  }
}

export function setActiveCornerStyle(style: CornerStyle): void {
  setActiveCornerRadius(style === "rounded" ? CORNER_RADIUS_DEFAULT : 0);
}

/**
 * Global reactive theme catalog populated from `~/.anna/themes/*.json` via `theme.list` /
 * `theme.catalogUpdated`. Starts with built-in defaults so first paint is synchronous and zero-flash.
 */
export const themeCatalogState = signal<ThemeCatalogSnapshotDTO>(createDefaultThemeCatalog());
export const surfaceThemes = computed<readonly SurfaceThemeMeta[]>(() => themeCatalogState().surfaces);
export const accentThemes = computed<readonly AccentThemeMeta[]>(() => themeCatalogState().accents);
export const themeLoadErrors = computed<readonly ThemeLoadErrorDTO[]>(() => themeCatalogState().errors);
export const themesDir = computed<string>(() => themeCatalogState().themesDir);

export function applyThemeCatalog(snapshot: ThemeCatalogSnapshotDTO): void {
  if (!snapshot || !Array.isArray(snapshot.surfaces) || !Array.isArray(snapshot.accents)) return;
  themeCatalogState.set({
    themesDir: typeof snapshot.themesDir === "string" ? snapshot.themesDir : "",
    surfaces:
      snapshot.surfaces.length > 0
        ? normalizeCatalogSurfaces(snapshot.surfaces)
        : [...BUILTIN_SURFACE_THEMES],
    accents: snapshot.accents.length > 0 ? snapshot.accents : [...BUILTIN_ACCENT_THEMES],
    errors: Array.isArray(snapshot.errors) ? snapshot.errors : [],
    loadedAt: typeof snapshot.loadedAt === "number" ? snapshot.loadedAt : Date.now(),
    revision: typeof snapshot.revision === "number" ? snapshot.revision : themeCatalogState().revision + 1,
  });
}

export function resetThemeCatalog(): void {
  themeCatalogState.set(createDefaultThemeCatalog());
}

/**
 * Resolves the active `NordPalette` reactively from `themeCatalogState()` so live edits to
 * `~/.anna/themes/*.json` repaint the entire window immediately without rebuild or restart.
 */
export function getThemePalette(
  mode: ThemeMode,
  surfaceId: SurfaceThemeId = DEFAULT_SURFACE_THEME_ID,
  accentId: AccentThemeId = DEFAULT_ACCENT_THEME_ID,
  cornerInput: number | CornerStyle = CORNER_RADIUS_DEFAULT,
  options?: ResolveThemePaletteOptions,
): NordPalette {
  return resolveThemePalette(mode, surfaceId, accentId, cornerInput, themeCatalogState(), options);
}

export type FloatingTier = "popover" | "modal";

/**
 * Shared elevated card surface (left sidebar ANNA hero card, project cards, bottom quota card).
 * Uniform 4-corner `radius.lg` preserves `ANNA-RENDER-PATCH v11` 9-Slice shadow baking cache.
 */
/**
 * C-158 (Mac Intel Retina P0): On macOS (software-blurred rounded `boxShadow` inside scroll
 * containers lacks 9-slice baking) or when UI motion is reduced, suppress inner scroll-stream
 * card/pill blur shadows and rely on crisp 1px high-contrast solid borders instead.
 * Outer static `RightPane` (`shadowFloatingPane`) and floating `Overlay`/`Modal` shadows stay intact.
 */
export function shouldSuppressScrollCardShadow(): boolean {
  try {
    if (platform.os === "macos") return true;
  } catch {
    // Graceful fallback in minimal test hosts
  }
  return isAppMotionReduced();
}

function resolveBoxShadow(shadow: string | undefined): string | undefined {
  if (!shadow) return undefined;
  const trimmed = shadow.trim();
  return !trimmed || trimmed.toLowerCase() === "none" ? undefined : trimmed;
}

export function elevatedCardStyle(palette: NordPalette) {
  const suppressShadow = shouldSuppressScrollCardShadow();
  const boxShadow = suppressShadow ? undefined : resolveBoxShadow(palette.shadowCard);
  return {
    backgroundColor: palette.bgElevated,
    borderWidth: 1,
    borderColor: suppressShadow ? palette.lineDefault : palette.lineSubtle,
    borderRadius: palette.radius.lg,
    boxShadow,
    overflow: "hidden" as const,
  };
}

/**
 * Light-floating rounded container surface for the RightPane briefing/inspector block.
 * Uses uniform 4-corner `radius.lg` to keep 9-Slice outer shadow cache warm during resize/slide.
 * In dark mode, relies on a crisp 1px `lineFloat` hairline + tiered surface fills without dark halo shadows.
 */
export function floatingPaneStyle(palette: NordPalette) {
  const isLight = palette.mode === "light";
  return {
    backgroundColor: palette.bgFloatingPane,
    borderWidth: isLight ? 0 : 1,
    borderColor: isLight ? "transparent" : palette.lineFloat,
    borderRadius: palette.radius.lg,
    boxShadow: resolveBoxShadow(palette.shadowFloatingPane),
    overflow: "hidden" as const,
  };
}

/**
 * The one floating-surface spec shared by every tooltip, hover card, dropdown, picker, context
 * menu, popover (`"popover"`) and dialog card (`"modal"`): fill, 1px floating edge, elevation.
 * Spread it first and keep per-site radius / size / padding after it.
 */
export function floatingSurfaceStyle(palette: NordPalette, tier: FloatingTier = "popover") {
  return {
    backgroundColor: palette.bgModal,
    borderWidth: 1,
    borderColor: palette.lineFloat,
    boxShadow: resolveBoxShadow(tier === "modal" ? palette.shadowModal : palette.shadowPopover),
  };
}

export const NORD_DARK: NordPalette = resolveThemePalette("dark", DEFAULT_SURFACE_THEME_ID, DEFAULT_ACCENT_THEME_ID, "sharp");
export const NORD_LIGHT: NordPalette = resolveThemePalette("light", DEFAULT_SURFACE_THEME_ID, DEFAULT_ACCENT_THEME_ID, "sharp");

export function getNordPalette(
  mode: ThemeMode,
  surfaceId: SurfaceThemeId = DEFAULT_SURFACE_THEME_ID,
  accentId: AccentThemeId = DEFAULT_ACCENT_THEME_ID,
  cornerInput: number | CornerStyle = CORNER_RADIUS_DEFAULT,
  options?: ResolveThemePaletteOptions,
): NordPalette {
  return getThemePalette(mode, surfaceId, accentId, cornerInput, options);
}

/**
 * Distinct Nord Frost & Aurora character fill colors assigned to each Project Bot.
 * Every Sub-Agent under a project strictly inherits its parent Project Bot's accent color.
 * Calibrated for transparent-background solid character silhouettes with pure #FFFFFF eyes!
 */
export interface ProjectAccentToken {
  id: string;
  dark: string;
  light: string;
  darkTint: string;
  lightTint: string;
  /** Rich mid-deep Nord fill color so pure #FFFFFF eyes stay razor-sharp on BOTH dark & light surfaces */
  avatarBg: string;
}

export const PROJECT_NORD_ACCENTS: readonly ProjectAccentToken[] = [
  {
    id: "frost-cyan",
    dark: "#6FA7C4",
    light: "#467394",
    darkTint: "rgba(136, 192, 208, 0.13)",
    lightTint: "rgba(76, 122, 140, 0.13)",
    avatarBg: "#4F83A8",
  },
  {
    id: "aurora-sage",
    dark: "#7FA66D",
    light: "#4E7A56",
    darkTint: "rgba(163, 190, 140, 0.13)",
    lightTint: "rgba(85, 125, 68, 0.13)",
    avatarBg: "#568A5F",
  },
  {
    id: "aurora-lilac",
    dark: "#A378A0",
    light: "#7A5A86",
    darkTint: "rgba(180, 142, 173, 0.14)",
    lightTint: "rgba(127, 90, 121, 0.13)",
    avatarBg: "#8B6399",
  },
  {
    id: "aurora-sand",
    dark: "#D4A048",
    light: "#B07A28",
    darkTint: "rgba(235, 203, 139, 0.13)",
    lightTint: "rgba(158, 109, 30, 0.13)",
    avatarBg: "#C2882D",
  },
  {
    id: "frost-teal",
    dark: "#5DA6A5",
    light: "#397575",
    darkTint: "rgba(143, 188, 187, 0.13)",
    lightTint: "rgba(61, 118, 117, 0.13)",
    avatarBg: "#428585",
  },
  {
    id: "aurora-clay",
    dark: "#CC745E",
    light: "#AE5648",
    darkTint: "rgba(208, 135, 112, 0.14)",
    lightTint: "rgba(163, 88, 65, 0.13)",
    avatarBg: "#BD614F",
  },
];

export function resolveProjectAccent(
  accentIndex: number,
  mode: ThemeMode,
): { color: string; tint: string; avatarBg: string } {
  const token = PROJECT_NORD_ACCENTS[Math.abs(accentIndex) % PROJECT_NORD_ACCENTS.length];
  return mode === "light"
    ? { color: token.light, tint: token.lightTint, avatarBg: token.avatarBg }
    : { color: token.dark, tint: token.darkTint, avatarBg: token.avatarBg };
}

// ============================================================================
// TYPOGRAPHY — one Latin voice (Helix Mono) + one CJK voice (Microsoft YaHei UI)
// ============================================================================

/** Code, paths, IDs, digits, terminal and Diff text. */
export const FONT_MONO =
  "Helix Mono, Cascadia Mono, Consolas, Microsoft YaHei UI, PingFang SC, Noto Sans SC, monospace";
/** UI and prose: original Helix Mono Latin/digits, YaHei UI / PingFang SC / Noto Sans SC Chinese. */
export const FONT_SANS =
  "Helix Mono, Microsoft YaHei UI, PingFang SC, Noto Sans SC, Microsoft YaHei, Segoe UI, system-ui, sans-serif";

export {
  LAYOUT_SPACE,
  SHELL_METRICS,
  SPACE,
  type SpaceStep,
} from "./spacing";

export {
  FONT_SIZE_DELTA_DEFAULT,
  FONT_SIZE_DELTA_MAX,
  FONT_SIZE_DELTA_MIN,
  FONT_SIZE_DELTA_STORAGE_KEY,
  clampFontSizeDelta,
  fontSizeDelta,
  formatFontSizeDelta,
  fs,
  hydrateFontSizeDelta,
  lh,
  parseFontSizeDeltaInput,
  setFontSizeDelta,
  snapToDevicePixels,
  stepFontSizeDelta,
} from "./fontScale";

/**
 * Type scale (points = DIPs on Windows). Nothing renders below `meta`: under
 * 11pt, CJK glyphs such as 画/断/regular-stroke radicals can't resolve their
 * horizontal strokes on a 96-DPI grid and collapse into grey blocks.
 */
export const TYPE_SCALE = {
  /** Badges, timestamps, counters, keycaps, section eyebrows. */
  meta: 11,
  /** Secondary labels, list subtitles, chips, menu shortcuts. */
  label: 12,
  /** Primary UI text: menu items, buttons, inputs, sidebar rows. */
  ui: 13,
  /** Reading text: chat messages and Markdown paragraphs. */
  body: 14,
} as const;

/**
 * Curated business swatch cards for Calendar event colors: Executive CMF and Swiss Editorial.
 * Events store the canonical `hex`; `dark` is the dark-mode rendition resolved at paint time
 * (`resolveCalendarColor`). Legacy / custom hex values pass through unchanged.
 */
export interface CalendarSwatch {
  id: string;
  hex: string;
  /** Dark-mode rendition (defaults to `hex`). */
  dark?: string;
  label: string;
}

export interface CalendarSwatchPalette {
  id: "executive" | "swiss";
  name: string;
  names?: Readonly<Record<string, string>>;
  /** @deprecated Legacy Chinese-only display name fallback. */
  nameZh?: string;
  colors: readonly CalendarSwatch[];
}

export const CALENDAR_SWATCH_PALETTES: readonly CalendarSwatchPalette[] = [
  {
    id: "executive",
    name: "Executive CMF",
    colors: [
      { id: "ex-slate-navy", hex: "#2C3E50", dark: "#5D7896", label: "Slate Navy" },
      { id: "ex-crimson-signal", hex: "#E94560", label: "Crimson Signal" },
      { id: "ex-amber-copper", hex: "#E67E22", label: "Amber Copper" },
      { id: "ex-warm-gold", hex: "#F8C471", label: "Warm Gold" },
      { id: "ex-emerald-signal", hex: "#16A085", label: "Emerald Signal" },
      { id: "ex-industrial-teal", hex: "#0097A7", label: "Industrial Teal" },
      { id: "ex-corporate-blue", hex: "#4A90E2", label: "Corporate Blue" },
      { id: "ex-royal-indigo", hex: "#6C5CE7", label: "Royal Indigo" },
      { id: "ex-plum-rose", hex: "#B85D8E", label: "Plum Rose" },
    ],
  },
  {
    id: "swiss",
    name: "Swiss Editorial",
    colors: [
      { id: "sw-editorial-cobalt", hex: "#3B4FD2", dark: "#7A8CE8", label: "Editorial Cobalt" },
      { id: "sw-cerulean-steel", hex: "#4C93C9", label: "Cerulean Steel" },
      { id: "sw-muted-sage", hex: "#6D846A", dark: "#8BA887", label: "Muted Sage" },
      { id: "sw-mustard-ochre", hex: "#E0A23B", label: "Mustard Ochre" },
      { id: "sw-burnt-terracotta", hex: "#E36847", label: "Burnt Terracotta" },
      { id: "sw-editorial-crimson", hex: "#C3383B", dark: "#D95356", label: "Editorial Crimson" },
      { id: "sw-cool-slate", hex: "#6B6F78", dark: "#8A8F99", label: "Cool Slate" },
    ],
  },
];

export type CalendarThemePaletteId = TriRoleThemePresetId;

export interface CalendarThemeSwatchPalette {
  id: CalendarThemePaletteId;
  name: string;
  names?: Readonly<Record<string, string>>;
  /** @deprecated Legacy Chinese-only display name fallback. */
  nameZh?: string;
  colors: readonly CalendarSwatch[];
}

/**
 * Per-theme 8-swatch calendar color palettes matching ANNA's 8 built-in natural contrasting themes.
 * Every swatch stores an absolute fixed hex (zero mode remapping) so saved calendar events
 * keep their exact chosen color even when the user switches ANNA's global theme later.
 */
export const CALENDAR_THEME_SWATCH_PALETTES: readonly CalendarThemeSwatchPalette[] = [
  {
    id: "forest",
    name: "Forest",
    colors: [
      { id: "fr-pine-deep", hex: "#3B564D", label: "Forest Deep" },
      { id: "fr-morning-gold", hex: "#C89B2B", label: "Morning Gold" },
      { id: "fr-deep-forest", hex: "#2F7D63", label: "Deep Forest" },
      { id: "fr-moss-sage", hex: "#5F8D7B", label: "Moss Sage" },
      { id: "fr-warm-ochre", hex: "#C97B3A", label: "Warm Ochre" },
      { id: "fr-cedar-red", hex: "#C75252", label: "Cedar Red" },
      { id: "fr-fjord-slate", hex: "#4B7A9E", label: "Fjord Slate" },
      { id: "fr-heather-plum", hex: "#7C6A94", label: "Heather Plum" },
    ],
  },
  {
    id: "ocean",
    name: "Ocean",
    colors: [
      { id: "oc-ocean-slate", hex: "#324354", label: "Ocean Slate" },
      { id: "oc-coral-orange", hex: "#D96B43", label: "Coral Orange" },
      { id: "oc-ocean-blue", hex: "#2B6EA6", label: "Ocean Blue" },
      { id: "oc-deep-sea", hex: "#2D8C8C", label: "Deep Sea" },
      { id: "oc-seaweed-green", hex: "#529972", label: "Seaweed Green" },
      { id: "oc-beacon-red", hex: "#D45D63", label: "Beacon Red" },
      { id: "oc-dusk-indigo", hex: "#7868A8", label: "Dusk Indigo" },
      { id: "oc-fog-steel", hex: "#6B7B8C", label: "Fog Steel" },
    ],
  },
  {
    id: "canyon",
    name: "Canyon",
    colors: [
      { id: "cn-canyon-earth", hex: "#594238", label: "Canyon Earth" },
      { id: "cn-turquoise", hex: "#237B85", label: "Turquoise" },
      { id: "cn-ochre-orange", hex: "#B85A3A", label: "Ochre Orange" },
      { id: "cn-sunlit-amber", hex: "#C98B32", label: "Sunlit Amber" },
      { id: "cn-olive-leaf", hex: "#6E8B63", label: "Olive Leaf" },
      { id: "cn-kiln-rose", hex: "#B84B5B", label: "Kiln Rose" },
      { id: "cn-fig-plum", hex: "#8C637E", label: "Fig Plum" },
      { id: "cn-warm-sand", hex: "#8C7A6B", label: "Warm Sand" },
    ],
  },
  {
    id: "stone",
    name: "Stone",
    colors: [
      { id: "st-iron-stone", hex: "#383C42", label: "Iron Stone" },
      { id: "st-cobalt-blue", hex: "#4F83D1", label: "Cobalt Blue" },
      { id: "st-iron-slate", hex: "#4E5663", label: "Iron Slate" },
      { id: "st-signal-mint", hex: "#2E9E75", label: "Signal Mint" },
      { id: "st-amber-brass", hex: "#D99B26", label: "Amber Brass" },
      { id: "st-oxide-red", hex: "#D4525E", label: "Oxide Red" },
      { id: "st-quartz-violet", hex: "#7B61C4", label: "Quartz Violet" },
      { id: "st-graphite-mist", hex: "#6E7785", label: "Graphite Mist" },
    ],
  },
  {
    id: "glacier",
    name: "Glacier",
    colors: [
      { id: "gl-glacier-deep", hex: "#315159", label: "Glacier Deep" },
      { id: "gl-apricot-orange", hex: "#E08642", label: "Apricot Orange" },
      { id: "gl-glacier-cyan", hex: "#3BA2B3", label: "Glacier Cyan" },
      { id: "gl-ice-blue", hex: "#2E84B8", label: "Ice Blue" },
      { id: "gl-reef-emerald", hex: "#2C9B72", label: "Reef Emerald" },
      { id: "gl-coral-blush", hex: "#D9626B", label: "Coral Blush" },
      { id: "gl-arctic-indigo", hex: "#6B6EC9", label: "Arctic Indigo" },
      { id: "gl-frost-slate", hex: "#65848F", label: "Frost Slate" },
    ],
  },
  {
    id: "autumn",
    name: "Autumn",
    colors: [
      { id: "au-maple-bark", hex: "#57363D", label: "Maple Bark" },
      { id: "au-pine-green", hex: "#489E7E", label: "Pine Green" },
      { id: "au-maple-red", hex: "#B53D4E", label: "Maple Red" },
      { id: "au-russet-orange", hex: "#C96A3B", label: "Russet Orange" },
      { id: "au-ginkgo-gold", hex: "#D4A338", label: "Ginkgo Gold" },
      { id: "au-teal-spruce", hex: "#2D7D82", label: "Teal Spruce" },
      { id: "au-mulberry-plum", hex: "#7E5285", label: "Mulberry Plum" },
      { id: "au-ash-mauve", hex: "#7D6A70", label: "Ash Mauve" },
    ],
  },
  {
    id: "twilight",
    name: "Twilight",
    colors: [
      { id: "tw-twilight-dusk", hex: "#443A59", label: "Twilight Dusk" },
      { id: "tw-sunset-gold", hex: "#E0B43C", label: "Sunset Gold" },
      { id: "tw-twilight-violet", hex: "#684BA6", label: "Twilight Violet" },
      { id: "tw-horizon-blue", hex: "#4874B8", label: "Horizon Blue" },
      { id: "tw-evening-teal", hex: "#2F8C88", label: "Evening Teal" },
      { id: "tw-afterglow-coral", hex: "#D6685C", label: "Afterglow Coral" },
      { id: "tw-orchid-rose", hex: "#B85C8E", label: "Orchid Rose" },
      { id: "tw-mist-lilac", hex: "#7C7494", label: "Mist Lilac" },
    ],
  },
  {
    id: "dune",
    name: "Dune",
    colors: [
      { id: "dn-dune-bronze", hex: "#544B34", label: "Dune Bronze" },
      { id: "dn-indigo-violet", hex: "#8F72CC", label: "Indigo Violet" },
      { id: "dn-amber-gold", hex: "#A67C24", label: "Amber Gold" },
      { id: "dn-terracotta-sun", hex: "#C96A42", label: "Terracotta Sun" },
      { id: "dn-oasis-green", hex: "#3D8A6B", label: "Oasis Green" },
      { id: "dn-mirage-teal", hex: "#2F8294", label: "Mirage Teal" },
      { id: "dn-canyon-rose", hex: "#B85462", label: "Canyon Rose" },
      { id: "dn-sandstone", hex: "#8A806B", label: "Sandstone" },
    ],
  },
];

/** Resolves the active 8-swatch calendar palette matching the user's current ANNA theme. */
export function resolveThemeCalendarPalette(
  palette: Pick<NordPalette, "triRolePresetId" | "surfaceId">,
): CalendarThemeSwatchPalette {
  const targetId = migrateTriRolePresetId(palette.triRolePresetId ?? palette.surfaceId);
  return (
    CALENDAR_THEME_SWATCH_PALETTES.find((p) => p.id === targetId) ??
    CALENDAR_THEME_SWATCH_PALETTES[0]!
  );
}

/** Default event color (Executive · Corporate Blue). */
export const DEFAULT_CALENDAR_COLOR = "#4A90E2";

const CALENDAR_DARK_BY_HEX: ReadonlyMap<string, string> = new Map(
  CALENDAR_SWATCH_PALETTES.flatMap((p) =>
    p.colors.filter((c) => c.dark).map((c) => [c.hex.toUpperCase(), c.dark!] as const),
  ),
);

/** Paint color for a stored event color in the given mode (legacy swatch dark variants; theme & custom hexes stay fixed). */
export function resolveCalendarColor(hex: string | undefined | null, mode: ThemeMode): string {
  const raw = typeof hex === "string" && hex.trim() ? hex.trim() : DEFAULT_CALENDAR_COLOR;
  if (mode !== "dark") return raw;
  return CALENDAR_DARK_BY_HEX.get(raw.toUpperCase()) ?? raw;
}

/** Swatch palette / entry owning a stored hex (`null` for custom or legacy colors). */
export function findCalendarSwatch(
  hex: string | undefined | null,
): { palette: CalendarSwatchPalette | CalendarThemeSwatchPalette; swatch: CalendarSwatch } | null {
  if (!hex) return null;
  const key = hex.trim().toUpperCase();
  for (const palette of CALENDAR_THEME_SWATCH_PALETTES) {
    const swatch = palette.colors.find((c) => c.hex.toUpperCase() === key);
    if (swatch) return { palette, swatch };
  }
  for (const palette of CALENDAR_SWATCH_PALETTES) {
    const swatch = palette.colors.find((c) => c.hex.toUpperCase() === key);
    if (swatch) return { palette, swatch };
  }
  return null;
}

/** Translucent tint of any `#RGB` / `#RRGGBB` color (falls back to the raw value). */
export function calendarTint(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  let h = m[1]!;
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const n = Number.parseInt(h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}
