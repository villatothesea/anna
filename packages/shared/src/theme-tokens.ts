export type ThemeMode = "dark" | "light";
export type CornerStyle = "sharp" | "rounded";
export type SidebarRailStyle = "dark" | "light";
export const DEFAULT_SIDEBAR_RAIL_STYLE: SidebarRailStyle = "dark";

export type TriRoleThemePresetId =
  | "forest"
  | "ocean"
  | "canyon"
  | "stone"
  | "glacier"
  | "autumn"
  | "twilight"
  | "dune";

export const DEFAULT_TRI_ROLE_PRESET_ID: TriRoleThemePresetId = "stone";
export const DEFAULT_SURFACE_THEME_ID: TriRoleThemePresetId = "stone";

export interface TriRoleModeColors {
  primary: string;
  secondary: string;
  tint: string;
  highlight: string;
}

export interface TriRoleThemePresetMeta {
  id: TriRoleThemePresetId;
  name: string;
  /** Optional per-locale display names (e.g. `{ zh: "...", ja: "..." }`) for custom/external themes. */
  names?: Record<string, string>;
  /** @deprecated Legacy Chinese-only display name kept strictly for backward compatibility with older external theme files. */
  nameZh?: string;
  description: string;
  /** Optional per-locale descriptions for custom/external themes. */
  descriptions?: Record<string, string>;
  dots: readonly [string, string];
  light: TriRoleModeColors;
  dark: TriRoleModeColors;
}

export interface SidebarStructuralTokens {
  sidebarBg: string;
  sidebarSurface: string;
  sidebarHover: string;
  sidebarLine: string;
  sidebarTextPrimary: string;
  sidebarTextSecondary: string;
  sidebarTextMuted: string;
  sidebarActiveBg: string;
  sidebarActiveText: string;
  sidebarActiveSub: string;
  sidebarIsDark: boolean;
  focusBg: string;
  focusInk: string;
  focusSub: string;
  focusLine: string;
  /** Global primary/special CTA button tokens: theme dark structural fill + pure white text/icons. */
  structuralActionBg: string;
  structuralActionHoverBg: string;
  structuralActionFg: string;
  structuralActionBorder: string;
}

export interface ResolveThemePaletteOptions {
  triRolePresetId?: TriRoleThemePresetId | string | null;
  sidebarRailStyle?: SidebarRailStyle;
  useCustomAccentOverride?: boolean;
}

export type BuiltinSurfaceThemeId = TriRoleThemePresetId;
export type SurfaceThemeId = BuiltinSurfaceThemeId | (string & {});

export type BuiltinAccentThemeId =
  | "maple-red"
  | "ochre-orange"
  | "coral-orange"
  | "apricot-orange"
  | "amber-gold"
  | "morning-gold"
  | "sunset-gold"
  | "deep-forest"
  | "pine-green"
  | "turquoise"
  | "glacier-cyan"
  | "ocean-blue"
  | "cobalt-blue"
  | "twilight-violet"
  | "indigo-violet"
  | "iron-slate";

export const DEFAULT_ACCENT_THEME_ID: BuiltinAccentThemeId = "morning-gold";
export type AccentThemeId = BuiltinAccentThemeId | (string & {});

/** Built-in accent palette group (single unified 16-color rainbow rail). */
export type BuiltinAccentGroupId = "rainbow";
export type AccentGroupId = BuiltinAccentGroupId | (string & {});
/** Pseudo group bucket for external custom accents that do not declare a known group. */
export const CUSTOM_ACCENT_GROUP_ID = "custom" as const;

export const THEME_TOKEN_SCHEMA_VERSION = 1 as const;
export const THEME_SURFACE_SCHEMA_URI = "anna-theme-v1" as const;
export const THEME_ACCENTS_SCHEMA_URI = "anna-accents-v1" as const;
export const ACCENTS_THEME_FILE_NAME = "accents.json" as const;
export const THEME_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;

export const CORNER_RADIUS_MIN = 0;
export const CORNER_RADIUS_MAX = 16;
/** Default base corner radius in pixels (`12px` = fresh-install rounded mode; `0px` = sharp). */
export const CORNER_RADIUS_DEFAULT = 12;

export interface CornerRadii {
  none: number;
  sm: number;
  md: number;
  lg: number;
  pill: number;
}

/** Clamps any numeric input to an integer in `[0, 16]`; non-finite values fall back to default (`6`). */
export function clampCornerRadius(value: number): number {
  if (!Number.isFinite(value)) return CORNER_RADIUS_DEFAULT;
  const rounded = Math.round(value);
  if (rounded < CORNER_RADIUS_MIN) return CORNER_RADIUS_MIN;
  if (rounded > CORNER_RADIUS_MAX) return CORNER_RADIUS_MAX;
  return rounded;
}

/**
 * Parses a user-entered corner radius string (e.g. `"0"`, `"6"`, `"8px"`, `" 12 px "`)
 * into a clamped integer in `[0, 16]`.
 */
export function parseCornerRadiusInput(
  raw: string,
  fallback: number = CORNER_RADIUS_DEFAULT,
): number {
  const trimmed = raw.trim();
  if (!trimmed) return clampCornerRadius(fallback);
  const normalized = trimmed.replace(/\s*px$/i, "").trim();
  if (!/^-?\d+(\.\d+)?$/.test(normalized)) {
    return clampCornerRadius(fallback);
  }
  return clampCornerRadius(Number(normalized));
}

/** Formats corner radius for display inside the Settings numeric stepper (`0px` .. `16px`). */
export function formatCornerRadius(radius: number): string {
  return `${clampCornerRadius(radius)}px`;
}

/** Maps numeric corner radius to legacy `CornerStyle` (`0` -> `"sharp"`, `> 0` -> `"rounded"`). */
export function cornerStyleFromRadius(radius: number): CornerStyle {
  return clampCornerRadius(radius) > 0 ? "rounded" : "sharp";
}

/**
 * Resolves effective numeric corner radius from new `cornerRadius` field or legacy `cornerStyle`.
 * - Explicit finite `cornerRadius` wins.
 * - Legacy `"sharp"` migrates smoothly to `0`.
 * - Legacy `"rounded"` or unset migrates smoothly to `CORNER_RADIUS_DEFAULT` (`6`).
 */
export function resolveCornerRadius(
  cornerRadiusValue?: number | null,
  legacyCornerStyle?: CornerStyle | null,
): number {
  if (typeof cornerRadiusValue === "number" && Number.isFinite(cornerRadiusValue)) {
    return clampCornerRadius(cornerRadiusValue);
  }
  if (legacyCornerStyle === "sharp") return 0;
  if (legacyCornerStyle === "rounded") return CORNER_RADIUS_DEFAULT;
  return CORNER_RADIUS_DEFAULT;
}

/**
 * Derives proportional corner radii across buttons/badges (`sm`), cards/inputs (`md`),
 * large floating blocks (`lg`), and pills (`pill`) from a single base radius (`0..16px`).
 * `0` produces strictly sharp (`0px`) corners everywhere.
 */
export function getCornerRadii(input: number | CornerStyle = CORNER_RADIUS_DEFAULT): CornerRadii {
  const base =
    typeof input === "number"
      ? clampCornerRadius(input)
      : input === "sharp"
        ? 0
        : CORNER_RADIUS_DEFAULT;
  if (base <= 0) {
    return { none: 0, sm: 0, md: 0, lg: 0, pill: 0 };
  }
  return {
    none: 0,
    sm: Math.max(1, Math.min(base, Math.round((base * 2) / 3))),
    md: base,
    lg: Math.max(base, Math.min(24, Math.round((base * 4) / 3))),
    pill: 999,
  };
}

export function cornerRadius(
  input: number | CornerStyle = CORNER_RADIUS_DEFAULT,
  size: "sm" | "md" | "lg" | "pill" = "md",
): number {
  return getCornerRadii(input)[size];
}

/** Converts a 6-digit `#RRGGBB` hex string to `rgba(r, g, b, alpha)`. */
export function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
  }
  return `rgba(59, 86, 77, ${alpha})`;
}

export interface SurfaceBaseTokens {
  bgBase: string;
  bgTitlebar: string;
  bgSidebar: string;
  bgHeader: string;
  bgSurface: string;
  bgHover: string;
  bgActive: string;
  bgDiff: string;
  bgTerm: string;
  bgInput: string;
  bgHuddle: string;
  bgResolved: string;
  bgModal: string;
  bgBackdrop: string;

  lineSubtle: string;
  lineDefault: string;
  lineStrong: string;

  textPrimary: string;
  textBody: string;
  textSecondary: string;
  textMuted: string;
  textFaint: string;

  green: string;
  greenSolid: string;
  greenText: string;
  greenTint: string;

  amber: string;
  amberText: string;
  amberFg: string;
  amberTint: string;

  red: string;
  redText: string;
  redTint: string;

  diffAddBg: string;
  diffDelBg: string;
  diffAddWord: string;
  diffDelWord: string;
  diffHunkBg: string;
}

export interface SurfaceElevationOverrides {
  /** Subtle elevated card fill (defaults to light: `bgDiff`, dark: `bgSurface`). */
  bgElevated?: string;
  /** Floating right-pane card fill (defaults to light: `bgDiff`, dark: `bgHeader`). */
  bgFloatingPane?: string;
  /** Edge color of floating surfaces (defaults to `lineStrong`). */
  lineFloat?: string;
  shadowCard?: string;
  shadowFloatingPane?: string;
  shadowPopover?: string;
  shadowModal?: string;
}

export type SurfaceTokens = SurfaceBaseTokens & SurfaceElevationOverrides;

export interface AccentTokens {
  accent: string;
  accentBar: string;
  accentText: string;
  accentTint: string;
  accentFg: string;
}

export interface NordPalette extends SurfaceBaseTokens, AccentTokens, SidebarStructuralTokens {
  mode: ThemeMode;
  surfaceId: SurfaceThemeId;
  accentId: AccentThemeId;
  triRolePresetId: TriRoleThemePresetId | null;
  sidebarRailStyle: SidebarRailStyle;
  cornerRadius: number;
  cornerStyle: CornerStyle;
  radius: CornerRadii;
  bgElevated: string;
  bgFloatingPane: string;
  shadowCard: string;
  shadowFloatingPane: string;
  shadowPopover: string;
  shadowModal: string;
  lineFloat: string;
}

export const SCENE_BACKDROP_SCRIM_MIN = 0.3;
export const SCENE_BACKDROP_SCRIM_MAX = 0.9;
export const SCENE_BACKDROP_SCRIM_DEFAULT = 0.68;

export interface ThemeSceneSlotDefinition {
  /** Local file path, `file:///` URI, HTTPS URL, or `data:image/...` URI. */
  image?: string;
  /** Adaptive overlay scrim opacity in `[0.3, 0.9]`. */
  scrimOpacity?: number;
}

export interface ThemeScenesDefinition {
  home?: ThemeSceneSlotDefinition;
  chat?: ThemeSceneSlotDefinition;
}

/** Clamps a scene backdrop scrim opacity into `[0.3, 0.9]` (rounded to 2 decimal places). */
export function clampSceneBackdropScrimOpacity(value: number): number {
  if (!Number.isFinite(value)) return SCENE_BACKDROP_SCRIM_DEFAULT;
  const clamped = Math.max(SCENE_BACKDROP_SCRIM_MIN, Math.min(SCENE_BACKDROP_SCRIM_MAX, value));
  return Math.round(clamped * 100) / 100;
}

export interface SurfaceThemeMeta {
  id: SurfaceThemeId;
  name: string;
  /** Optional per-locale display names (e.g. `{ zh: "午夜蓝", ja: "ミッドナイト" }`) declared by external theme JSON files. */
  names?: Record<string, string>;
  /** @deprecated Legacy Chinese-only display name kept strictly for backward compatibility with older external theme files. */
  nameZh?: string;
  description?: string;
  /** Optional per-locale descriptions declared by external theme JSON files. */
  descriptions?: Record<string, string>;
  darkPreview: string;
  lightPreview: string;
  dark: SurfaceTokens;
  light: SurfaceTokens;
  /** Optional scene backdrop definitions (Home / Chat background image & scrim opacity). */
  scenes?: ThemeScenesDefinition;
  /** Origin of this theme entry (`builtin` vs external `custom` JSON file). */
  source?: "builtin" | "custom";
  /** True when a built-in theme's tokens are currently overridden by a file under `~/.anna/themes/`. */
  overridden?: boolean;
  /** Backing JSON file path on disk (when loaded from `~/.anna/themes/`). */
  filePath?: string;
}

export interface AccentThemeMeta {
  id: AccentThemeId;
  name: string;
  /** Optional per-locale display names declared by external `accents.json` files. */
  names?: Record<string, string>;
  /** @deprecated Legacy Chinese-only display name kept strictly for backward compatibility with older external `accents.json` files. */
  nameZh?: string;
  swatch: string;
  dark: AccentTokens;
  light: AccentTokens;
  /** Palette group this accent belongs to (`rainbow` for built-in 16-color rail, or `custom`). */
  group?: AccentGroupId;
  source?: "builtin" | "custom";
  overridden?: boolean;
  filePath?: string;
}

export interface ThemeLoadErrorDTO {
  fileName: string;
  filePath: string;
  message: string;
}

export interface ThemeCatalogSnapshotDTO {
  themesDir: string;
  surfaces: SurfaceThemeMeta[];
  accents: AccentThemeMeta[];
  errors: ThemeLoadErrorDTO[];
  loadedAt: number;
  revision: number;
}

export interface ThemeOpenDirResultDTO {
  opened: boolean;
  path: string;
  error?: string;
}

export interface SurfaceThemeFileV1 {
  $schema: typeof THEME_SURFACE_SCHEMA_URI;
  version: typeof THEME_TOKEN_SCHEMA_VERSION;
  id: string;
  name: string;
  names?: Record<string, string>;
  /** @deprecated Legacy Chinese-only display name kept for backward compatibility. */
  nameZh?: string;
  description?: string;
  descriptions?: Record<string, string>;
  extends?: string;
  darkPreview: string;
  lightPreview: string;
  dark: SurfaceTokens & Required<SurfaceElevationOverrides>;
  light: SurfaceTokens & Required<SurfaceElevationOverrides>;
  scenes?: ThemeScenesDefinition;
}

export interface AccentsThemeFileV1 {
  $schema: typeof THEME_ACCENTS_SCHEMA_URI;
  version: typeof THEME_TOKEN_SCHEMA_VERSION;
  kind: "accents";
  accents: Array<{
    id: string;
    name: string;
    names?: Record<string, string>;
    /** @deprecated Legacy Chinese-only display name kept for backward compatibility. */
    nameZh?: string;
    swatch: string;
    group?: string;
    dark: AccentTokens;
    light: AccentTokens;
  }>;
}

// ============================================================================
// 1. COLOR MATH & WCAG CONTRAST UTILITIES
// ============================================================================

type Rgb = readonly [number, number, number];

function parseHexRgb(hex: string): Rgb | null {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function rgbToHex(c: Rgb): string {
  return `#${c
    .map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase()}`;
}

/** Linear sRGB mix rounded to whole channels, so contrast is checked on the exact emitted hex. */
function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

function mixHexColor(aHex: string, bHex: string, t: number): string {
  const a = parseHexRgb(aHex) ?? [0, 0, 0];
  const b = parseHexRgb(bHex) ?? [255, 255, 255];
  return rgbToHex(mixRgb(a, b, t));
}

function relativeLuminance(c: Rgb): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
}

function contrastRatioRgb(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** WCAG 2.x contrast ratio between two `#RRGGBB` colors (returns 1 when either is unparsable). */
export function contrastRatio(hexA: string, hexB: string): number {
  const a = parseHexRgb(hexA);
  const b = parseHexRgb(hexB);
  if (!a || !b) return 1;
  return contrastRatioRgb(a, b);
}

const WHITE_RGB: Rgb = [255, 255, 255];
const BLACK_RGB: Rgb = [0, 0, 0];
const ACCENT_INK_FG = "#16191F";
const ACCENT_INK_RGB = parseHexRgb(ACCENT_INK_FG)!;
/** Minimum contrast of accent labels on their own fill (matches the desktop WCAG gate). */
const ACCENT_FILL_LABEL_CONTRAST = 4.5;

function worstContrast(c: Rgb, canvases: readonly Rgb[]): number {
  let worst = Infinity;
  for (const bg of canvases) worst = Math.min(worst, contrastRatioRgb(c, bg));
  return worst;
}

/** Mixes `base` toward `toward` in 2% steps until it reaches `minContrast` against every canvas. */
function pushToContrast(base: Rgb, canvases: readonly Rgb[], minContrast: number, toward: Rgb): Rgb {
  for (let step = 0; step <= 50; step += 1) {
    const candidate = mixRgb(base, toward, step / 50);
    if (worstContrast(candidate, canvases) >= minContrast) return candidate;
  }
  return toward;
}

function pickHighContrastFg(bgHex: string): string {
  const bg = parseHexRgb(bgHex);
  if (!bg) return "#FFFFFF";
  const whiteCr = contrastRatioRgb(WHITE_RGB, bg);
  const darkInk: Rgb = [17, 24, 22];
  const darkCr = contrastRatioRgb(darkInk, bg);
  return darkCr > whiteCr ? "#111816" : "#FFFFFF";
}

// ============================================================================
// 2. ANNA 8 NATURAL CONTRASTING-COLOR TRI-ROLE THEMES (Single Source of Truth)
// ============================================================================

export const BUILTIN_TRI_ROLE_PRESETS: readonly TriRoleThemePresetMeta[] = [
  {
    id: "forest",
    name: "Forest",
    description: "Deep forest structural rail paired with morning gold contrast",
    dots: ["#C89B2B", "#3B564D"],
    light: { primary: "#C89B2B", secondary: "#3B564D", tint: "#E3EAE7", highlight: "#C89B2B" },
    dark: { primary: "#D9AE3E", secondary: "#16231F", tint: "#101715", highlight: "#D9AE3E" },
  },
  {
    id: "ocean",
    name: "Ocean",
    description: "Deep maritime slate paired with warm coral orange contrast",
    dots: ["#D96B43", "#324354"],
    light: { primary: "#D96B43", secondary: "#324354", tint: "#E3E8EE", highlight: "#D96B43" },
    dark: { primary: "#E67D55", secondary: "#16212C", tint: "#10151C", highlight: "#E67D55" },
  },
  {
    id: "canyon",
    name: "Canyon",
    description: "Warm canyon earth paired with mineral turquoise contrast",
    dots: ["#237B85", "#594238"],
    light: { primary: "#237B85", secondary: "#594238", tint: "#EDE7E3", highlight: "#237B85" },
    dark: { primary: "#3AA0AB", secondary: "#261C17", tint: "#181311", highlight: "#3AA0AB" },
  },
  {
    id: "stone",
    name: "Stone",
    description: "Architectural iron stone paired with crisp cobalt blue contrast",
    dots: ["#4F83D1", "#383C42"],
    light: { primary: "#4F83D1", secondary: "#383C42", tint: "#E9ECEF", highlight: "#4F83D1" },
    dark: { primary: "#6A9BE3", secondary: "#2B2F34", tint: "#111316", highlight: "#6A9BE3" },
  },
  {
    id: "glacier",
    name: "Glacier",
    description: "Glacial fjord teal paired with warm apricot orange contrast",
    dots: ["#E08642", "#315159"],
    light: { primary: "#E08642", secondary: "#315159", tint: "#E4EEF0", highlight: "#E08642" },
    dark: { primary: "#ED9855", secondary: "#152428", tint: "#0F1719", highlight: "#ED9855" },
  },
  {
    id: "autumn",
    name: "Autumn",
    description: "Autumn maple burgundy paired with crisp pine green contrast",
    dots: ["#489E7E", "#57363D"],
    light: { primary: "#489E7E", secondary: "#57363D", tint: "#EFE6E8", highlight: "#489E7E" },
    dark: { primary: "#5EB897", secondary: "#26171A", tint: "#181113", highlight: "#5EB897" },
  },
  {
    id: "twilight",
    name: "Twilight",
    description: "Twilight plum slate paired with luminous sunset gold contrast",
    dots: ["#E0B43C", "#443A59"],
    light: { primary: "#E0B43C", secondary: "#443A59", tint: "#EAE7F0", highlight: "#E0B43C" },
    dark: { primary: "#EDC452", secondary: "#1E1929", tint: "#13111A", highlight: "#EDC452" },
  },
  {
    id: "dune",
    name: "Dune",
    description: "Desert bronze dune paired with dusk indigo violet contrast",
    dots: ["#8F72CC", "#544B34"],
    light: { primary: "#8F72CC", secondary: "#544B34", tint: "#EFECE3", highlight: "#8F72CC" },
    dark: { primary: "#A68CE0", secondary: "#242016", tint: "#171510", highlight: "#A68CE0" },
  },
] as const;

const TRI_ROLE_PRESET_MAP = new Map<string, TriRoleThemePresetMeta>(
  BUILTIN_TRI_ROLE_PRESETS.map((preset) => [preset.id, preset]),
);

/** Smooth legacy migration table for older theme IDs & display aliases -> new 8 natural themes. */
export const LEGACY_THEME_ID_MAP: Readonly<Record<string, TriRoleThemePresetId>> = {
  evergreen: "forest",
  fjord: "ocean",
  sienna: "canyon",
  onyx: "stone",
  cove: "glacier",
  "brass-pine": "forest",
  harbour: "ocean",
  terracotta: "canyon",
  runway: "stone",
  lagoon: "glacier",
  nord: "forest",
  neutral: "forest",
  obsidian: "forest",
  graphite: "forest",
  slate: "forest",
  catppuccin: "forest",
  "rose-pine": "forest",
};

/** Legacy accent ID migration map -> new 16-color rainbow accent rail. */
export const LEGACY_ACCENT_ID_MAP: Readonly<Record<string, BuiltinAccentThemeId>> = {
  frost: "ocean-blue",
  "swiss-orange": "coral-orange",
  emerald: "deep-forest",
  amber: "morning-gold",
  lilac: "indigo-violet",
  mauve: "twilight-violet",
  rose: "maple-red",
  mono: "iron-slate",
  "exec-crimson": "maple-red",
  "exec-tangerine": "apricot-orange",
  "exec-honey": "sunset-gold",
  "exec-teal": "pine-green",
  "exec-cyan": "glacier-cyan",
  "exec-azure": "cobalt-blue",
  "exec-iris": "twilight-violet",
  "exec-orchid": "indigo-violet",
  "jade-clay": "maple-red",
  "jade-terracotta": "ochre-orange",
  "jade-ochre": "morning-gold",
  "jade-sage": "pine-green",
  "jade-celadon": "glacier-cyan",
  "jade-lagoon": "turquoise",
  "jade-ink": "ocean-blue",
  "jade-peony": "indigo-violet",
  "swiss-signal": "maple-red",
  "swiss-vermilion": "coral-orange",
  "swiss-saffron": "sunset-gold",
  "swiss-olive": "deep-forest",
  "swiss-sky": "cobalt-blue",
  "swiss-ultramarine": "ocean-blue",
  "swiss-petrol": "turquoise",
  "swiss-violet": "twilight-violet",
};

export function isTriRolePresetId(value: unknown): value is TriRoleThemePresetId {
  return typeof value === "string" && TRI_ROLE_PRESET_MAP.has(value.trim().toLowerCase());
}

export function isLegacyThemeId(value: unknown): boolean {
  if (typeof value !== "string") return false;
  return Object.prototype.hasOwnProperty.call(LEGACY_THEME_ID_MAP, value.trim().toLowerCase());
}

/** Migrates any built-in or legacy theme ID to one of the 8 canonical presets (fallback: `"ocean"`). */
export function migrateTriRolePresetId(value: unknown): TriRoleThemePresetId {
  if (typeof value !== "string") return DEFAULT_TRI_ROLE_PRESET_ID;
  const clean = value.trim().toLowerCase();
  if (TRI_ROLE_PRESET_MAP.has(clean)) return clean as TriRoleThemePresetId;
  return LEGACY_THEME_ID_MAP[clean] ?? DEFAULT_TRI_ROLE_PRESET_ID;
}

/** Resolves a canonical preset by current or legacy ID (`undefined` for `null`/unrecognized custom IDs). */
export function getTriRolePreset(
  id: string | null | undefined,
): TriRoleThemePresetMeta | undefined {
  if (typeof id !== "string") return undefined;
  const clean = id.trim().toLowerCase();
  const direct = TRI_ROLE_PRESET_MAP.get(clean);
  if (direct) return direct;
  const migrated = LEGACY_THEME_ID_MAP[clean];
  return migrated ? TRI_ROLE_PRESET_MAP.get(migrated) : undefined;
}

export function resolveSidebarStructuralTokens(
  mode: ThemeMode,
  railStyle: SidebarRailStyle,
  opts: {
    secondaryHex: string;
    accentHex: string;
    lightRailBg: string;
    cardBg: string;
    textPrimary: string;
    textSecondary: string;
    textMuted: string;
    bgHover: string;
    lineSubtle: string;
  },
): SidebarStructuralTokens {
  const isDarkMode = mode === "dark";
  const focusBg = mixHexColor(opts.secondaryHex, "#000000", isDarkMode ? 0.36 : 0.30);
  // Light/Dark split strategy for Tabs & Primary CTAs:
  // - Light mode: dark structural secondary (matches left rail) + crisp #FFFFFF ink
  // - Dark mode: active theme Accent fill + auto high-contrast #111816 or #FFFFFF ink
  const darkActionHex = opts.accentHex.toUpperCase();
  const structuralActionBg = isDarkMode ? darkActionHex : opts.secondaryHex;
  const structuralActionHoverBg = isDarkMode
    ? mixHexColor(darkActionHex, "#FFFFFF", 0.12)
    : mixHexColor(opts.secondaryHex, "#000000", 0.14);
  const structuralActionFg = isDarkMode ? pickHighContrastFg(darkActionHex) : "#FFFFFF";
  const structuralActionBorder = "transparent";
  if (railStyle === "dark") {
    return {
      sidebarBg: opts.secondaryHex,
      sidebarSurface: "rgba(255, 255, 255, 0.08)",
      sidebarHover: "rgba(255, 255, 255, 0.13)",
      sidebarLine: "rgba(255, 255, 255, 0.12)",
      sidebarTextPrimary: "#F5F8F7",
      sidebarTextSecondary: "rgba(245, 248, 247, 0.78)",
      sidebarTextMuted: "rgba(245, 248, 247, 0.52)",
      sidebarActiveBg: isDarkMode ? opts.cardBg : "#FFFFFF",
      sidebarActiveText: isDarkMode ? "#F5F8F7" : "#161D1B",
      sidebarActiveSub: isDarkMode ? "rgba(245, 248, 247, 0.64)" : "#5D6A65",
      sidebarIsDark: true,
      focusBg,
      focusInk: "#F5F8F7",
      focusSub: "rgba(245, 248, 247, 0.64)",
      focusLine: "rgba(255, 255, 255, 0.12)",
      structuralActionBg,
      structuralActionHoverBg,
      structuralActionFg,
      structuralActionBorder,
    };
  }
  return {
    sidebarBg: opts.lightRailBg,
    sidebarSurface: isDarkMode ? "rgba(255, 255, 255, 0.05)" : "rgba(255, 255, 255, 0.62)",
    sidebarHover: isDarkMode ? opts.bgHover : "rgba(255, 255, 255, 0.84)",
    sidebarLine: opts.lineSubtle,
    sidebarTextPrimary: opts.textPrimary,
    sidebarTextSecondary: opts.textSecondary,
    sidebarTextMuted: opts.textMuted,
    sidebarActiveBg: opts.cardBg,
    sidebarActiveText: opts.textPrimary,
    sidebarActiveSub: opts.textMuted,
    sidebarIsDark: isDarkMode,
    focusBg,
    focusInk: "#F5F8F7",
    focusSub: "rgba(245, 248, 247, 0.64)",
    focusLine: "rgba(255, 255, 255, 0.12)",
    structuralActionBg,
    structuralActionHoverBg,
    structuralActionFg,
    structuralActionBorder,
  };
}

function deriveTriRoleAccentTokens(
  primaryHex: string,
  highlightHex: string,
  mode: ThemeMode,
  bgCanvasHex: string,
): AccentTokens {
  const primaryRgb = parseHexRgb(primaryHex) ?? [200, 155, 43];
  const canvasRgb = parseHexRgb(bgCanvasHex) ?? (mode === "light" ? [255, 255, 255] : [16, 23, 21]);
  const away = mode === "light" ? BLACK_RGB : WHITE_RGB;
  const textRgb = pushToContrast(primaryRgb, [canvasRgb], 4.5, away);
  return {
    accent: primaryHex.toUpperCase(),
    accentBar: highlightHex.toUpperCase(),
    accentText: rgbToHex(textRgb),
    accentTint: hexToRgba(highlightHex, mode === "light" ? 0.13 : 0.17),
    accentFg: pickHighContrastFg(primaryHex),
  };
}

// ============================================================================
// 3. ELEVATION & SURFACE MODE TOKENS
// ============================================================================

/** Layered elevation shadows + floating edge color for one surface family and mode. */
export function getElevationTokens(
  mode: ThemeMode,
  s: Pick<SurfaceBaseTokens, "textPrimary" | "lineStrong">,
): Pick<NordPalette, "shadowCard" | "shadowFloatingPane" | "shadowPopover" | "shadowModal" | "lineFloat"> {
  if (mode === "light") {
    const ink = (alpha: number) => hexToRgba(s.textPrimary, alpha);
    return {
      shadowCard: `0 1px 3px ${ink(0.08)}`,
      shadowFloatingPane: [
        `0 2px 6px ${ink(0.06)}`,
        `0 0 2px ${ink(0.04)}`,
      ].join(", "),
      shadowPopover: [
        `0 0 0 1px ${ink(0.05)}`,
        `0 2px 6px ${ink(0.08)}`,
        `0 10px 28px -4px ${ink(0.18)}`,
      ].join(", "),
      shadowModal: [
        `0 0 0 1px ${ink(0.06)}`,
        `0 6px 16px ${ink(0.1)}`,
        `0 28px 64px -8px ${ink(0.28)}`,
      ].join(", "),
      lineFloat: s.lineStrong,
    };
  }
  return {
    shadowCard: "none",
    shadowFloatingPane: "none",
    shadowPopover: [
      "inset 0 1px 0 rgba(255, 255, 255, 0.05)",
      "0 0 0 1px rgba(0, 0, 0, 0.32)",
      "0 4px 10px rgba(0, 0, 0, 0.3)",
      "0 14px 34px -4px rgba(0, 0, 0, 0.5)",
    ].join(", "),
    shadowModal: [
      "inset 0 1px 0 rgba(255, 255, 255, 0.06)",
      "0 0 0 1px rgba(0, 0, 0, 0.4)",
      "0 8px 20px rgba(0, 0, 0, 0.36)",
      "0 32px 72px -10px rgba(0, 0, 0, 0.62)",
    ].join(", "),
    lineFloat: s.lineStrong,
  };
}

/** Resolves a surface mode object with all derived elevation & floating fills explicitly populated. */
export function resolveSurfaceModeTokens(
  mode: ThemeMode,
  s: SurfaceTokens,
): SurfaceTokens & Required<SurfaceElevationOverrides> {
  const elev = getElevationTokens(mode, s);
  return {
    ...s,
    bgElevated: s.bgElevated ?? (mode === "light" ? s.bgDiff : s.bgSurface),
    bgFloatingPane: s.bgFloatingPane ?? (mode === "light" ? s.bgDiff : s.bgHeader),
    lineFloat: s.lineFloat ?? elev.lineFloat,
    shadowCard: s.shadowCard ?? elev.shadowCard,
    shadowFloatingPane: s.shadowFloatingPane ?? elev.shadowFloatingPane,
    shadowPopover: s.shadowPopover ?? elev.shadowPopover,
    shadowModal: s.shadowModal ?? elev.shadowModal,
  };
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
  const colors = mode === "light" ? preset.light : preset.dark;
  const isDark = mode === "dark";
  // Light Tri-Role presets use each theme's calm Tint canvas (`bgBase` / `bgTitlebar`) paired with
  // brighter pure-white `#FFFFFF` floating panes & elevated cards (`bgFloatingPane` / `bgElevated`)
  // and harmonious tint-derived intermediate surfaces (`bgSurface` / `bgHeader` / `bgHover`).
  const bgBase = colors.tint;
  const bgTitlebar = isDark ? mixHexColor(colors.tint, "#000000", 0.22) : colors.tint;
  const cardBg = isDark ? mixHexColor(colors.tint, "#FFFFFF", 0.055) : "#FFFFFF";
  const bgSurface = isDark
    ? mixHexColor(colors.tint, "#FFFFFF", 0.03)
    : mixHexColor(colors.tint, "#FFFFFF", 0.56);
  const bgHeader = isDark
    ? mixHexColor(colors.tint, "#FFFFFF", 0.075)
    : mixHexColor(colors.tint, "#FFFFFF", 0.36);
  const bgHover = isDark
    ? mixHexColor(colors.tint, "#FFFFFF", 0.11)
    : mixHexColor(colors.tint, "#000000", 0.04);
  const bgActive = isDark
    ? mixHexColor(colors.tint, "#FFFFFF", 0.155)
    : mixHexColor(colors.tint, "#000000", 0.085);
  const lightRailBg = isDark
    ? mixHexColor(colors.tint, "#FFFFFF", 0.03)
    : mixHexColor(colors.tint, "#000000", 0.045);

  const textPrimary = isDark ? "#F2F5F4" : "#17191C";
  const textBody = isDark ? "#DCE3E0" : "#26292E";
  const textSecondary = isDark ? "#CFD8D5" : "#3B3F46";
  const textMuted = isDark ? "#94A29E" : "#5D636D";
  const textFaint = isDark ? "#71807B" : "#787F8A";

  const lineSubtle = isDark ? "rgba(255, 255, 255, 0.075)" : "rgba(23, 25, 28, 0.085)";
  const lineDefault = isDark ? "rgba(255, 255, 255, 0.13)" : "rgba(23, 25, 28, 0.14)";
  const lineStrong = isDark ? "rgba(255, 255, 255, 0.24)" : "rgba(23, 25, 28, 0.24)";

  const sidebar = resolveSidebarStructuralTokens(mode, railStyle, {
    secondaryHex: colors.secondary,
    accentHex: colors.primary,
    lightRailBg,
    cardBg,
    textPrimary,
    textSecondary,
    textMuted,
    bgHover,
    lineSubtle,
  });

  const rawSurface: SurfaceTokens = {
    bgBase,
    bgTitlebar,
    bgSidebar: lightRailBg,
    bgHeader,
    bgSurface,
    bgHover,
    bgActive,
    bgDiff: cardBg,
    bgTerm: isDark
      ? mixHexColor(colors.tint, "#000000", 0.25)
      : mixHexColor(colors.tint, "#000000", 0.06),
    bgInput: isDark ? mixHexColor(colors.tint, "#000000", 0.16) : "#FFFFFF",
    bgHuddle: bgHeader,
    bgResolved: isDark
      ? mixHexColor(colors.tint, "#2A4435", 0.24)
      : mixHexColor(colors.tint, "#2D7A56", 0.09),
    bgModal: isDark ? mixHexColor(colors.tint, "#FFFFFF", 0.07) : "#FFFFFF",
    bgBackdrop: isDark ? "rgba(8, 12, 11, 0.72)" : "rgba(18, 24, 22, 0.34)",
    bgElevated: cardBg,
    bgFloatingPane: cardBg,
    lineSubtle,
    lineDefault,
    lineStrong,
    lineFloat: lineDefault,
    textPrimary,
    textBody,
    textSecondary,
    textMuted,
    textFaint,
    green: isDark ? "#6CC497" : "#2D7A56",
    greenSolid: isDark ? "#2F7D57" : "#2D7A56",
    greenText: isDark ? "#7AD4A6" : "#246345",
    greenTint: isDark ? "rgba(108, 196, 151, 0.13)" : "rgba(45, 122, 86, 0.10)",
    amber: isDark ? "#E6B85C" : "#B47A1E",
    amberText: isDark ? "#EBC372" : "#8D5E13",
    amberFg: "#18181B",
    amberTint: isDark ? "rgba(230, 184, 92, 0.13)" : "rgba(180, 122, 30, 0.11)",
    red: isDark ? "#DF6D75" : "#C24A54",
    redText: isDark ? "#EB8890" : "#A23A43",
    redTint: isDark ? "rgba(223, 109, 117, 0.15)" : "rgba(194, 74, 84, 0.11)",
    diffAddBg: isDark ? "rgba(108, 196, 151, 0.12)" : "rgba(45, 122, 86, 0.10)",
    diffDelBg: isDark ? "rgba(223, 109, 117, 0.14)" : "rgba(194, 74, 84, 0.10)",
    diffAddWord: isDark ? "rgba(108, 196, 151, 0.24)" : "rgba(45, 122, 86, 0.22)",
    diffDelWord: isDark ? "rgba(223, 109, 117, 0.26)" : "rgba(194, 74, 84, 0.22)",
    diffHunkBg: bgHeader,
    shadowCard: isDark
      ? "none"
      : "0 1px 2px rgba(15, 23, 42, 0.045), 0 4px 14px rgba(15, 23, 42, 0.055)",
    shadowFloatingPane: isDark
      ? "none"
      : "0 2px 6px rgba(15, 23, 42, 0.06), 0 0 2px rgba(15, 23, 42, 0.04)",
  };

  const surface = resolveSurfaceModeTokens(mode, rawSurface);
  // Calibrate accentText against the slightly darker Tint canvas in light mode (and lighter cardBg in dark mode)
  // so WCAG AA (>= 4.5:1) holds simultaneously on both Tint center canvas and pure-white floating panes.
  const accent = deriveTriRoleAccentTokens(colors.primary, colors.highlight, mode, isDark ? cardBg : bgBase);
  return { surface, accent, sidebar };
}

// ============================================================================
// 4. BUILT-IN SURFACE THEMES (Strictly the 8 ANNA Natural Contrasting Themes)
// ============================================================================

export const BUILTIN_SURFACE_THEMES: readonly SurfaceThemeMeta[] = BUILTIN_TRI_ROLE_PRESETS.map((preset) => {
  const darkRes = resolveTriRolePaletteTokens(preset, "dark", "dark");
  const lightRes = resolveTriRolePaletteTokens(preset, "light", "dark");
  return {
    id: preset.id,
    name: preset.name,
    description: preset.description,
    darkPreview: preset.dark.secondary,
    lightPreview: preset.light.secondary,
    source: "builtin",
    dark: darkRes.surface,
    light: lightRes.surface,
  };
});

// ============================================================================
// 5. BUILT-IN ACCENT PRESETS (8 Themes × 2 Signature Colors = 16 Rainbow Accents)
// ============================================================================

/** Resting canvases text sits on (hover / active fills are transient and excluded). */
const ACCENT_RESTING_SURFACE_KEYS = [
  "bgBase",
  "bgSidebar",
  "bgHeader",
  "bgSurface",
  "bgInput",
  "bgModal",
  "bgTitlebar",
  "bgTerm",
  "bgDiff",
] as const;

function collectRestingCanvases(mode: ThemeMode): Rgb[] {
  const out: Rgb[] = [];
  for (const surface of BUILTIN_SURFACE_THEMES) {
    const tokens = surface[mode] as unknown as Record<string, string | undefined>;
    for (const key of ACCENT_RESTING_SURFACE_KEYS) {
      const rgb = tokens[key] ? parseHexRgb(tokens[key]!) : null;
      if (rgb) out.push(rgb);
    }
  }
  return out;
}

/** Every built-in resting canvas per mode, so derived accents read on all 8 theme families. */
const ACCENT_REFERENCE_CANVASES: Record<ThemeMode, readonly Rgb[]> = {
  dark: collectRestingCanvases("dark"),
  light: collectRestingCanvases("light"),
};

/**
 * Derives a complete, readable accent token set from one brand hex for the given mode:
 * - `accentBar` (indicators) >= 3:1 and `accentText` >= 4.5:1 on every built-in resting canvas;
 * - `accent` fill keeps its label `accentFg` >= 4.5:1 — prefers dark ink on bright warm/luminous
 *   hues so golds & oranges stay vibrant instead of turning muddy brown, and white ink on deep hues.
 */
export function deriveAccentTokens(hex: string, mode: ThemeMode): AccentTokens {
  const base = parseHexRgb(hex) ?? parseHexRgb("#C89B2B")!;
  const canvases = ACCENT_REFERENCE_CANVASES[mode];
  const away = mode === "light" ? BLACK_RGB : WHITE_RGB;

  const bar = pushToContrast(base, canvases, 3, away);
  const text = pushToContrast(base, canvases, 4.5, away);
  // Dark mode: lift near-invisible deep hues off the canvas; light mode keeps the brand fill.
  let fill = mode === "dark" ? pushToContrast(base, canvases, 1.8, WHITE_RGB) : base;
  let fg = "#FFFFFF";

  const whiteCr = contrastRatioRgb(WHITE_RGB, fill);
  if (whiteCr < ACCENT_FILL_LABEL_CONTRAST) {
    const darkInkCr = contrastRatioRgb(ACCENT_INK_RGB, fill);
    if (whiteCr < 3.4 && darkInkCr >= ACCENT_FILL_LABEL_CONTRAST) {
      fg = ACCENT_INK_FG;
    } else {
      let resolved = false;
      for (let step = 1; step <= 12 && !resolved; step += 1) {
        const candidate = mixRgb(fill, BLACK_RGB, step / 50);
        if (contrastRatioRgb(WHITE_RGB, candidate) >= ACCENT_FILL_LABEL_CONTRAST) {
          fill = candidate;
          resolved = true;
        }
      }
      if (!resolved && darkInkCr >= ACCENT_FILL_LABEL_CONTRAST) {
        fg = ACCENT_INK_FG;
        resolved = true;
      }
      if (!resolved) {
        fill = pushToContrast(fill, [WHITE_RGB], ACCENT_FILL_LABEL_CONTRAST, BLACK_RGB);
      }
    }
  }

  const barHex = rgbToHex(bar);
  return {
    accent: rgbToHex(fill),
    accentBar: barHex,
    accentText: rgbToHex(text),
    accentTint: hexToRgba(barHex, mode === "light" ? 0.12 : 0.15),
    accentFg: fg,
  };
}

function rainbowAccent(
  id: BuiltinAccentThemeId,
  name: string,
  swatch: string,
): AccentThemeMeta {
  return {
    id,
    name,
    swatch,
    group: "rainbow",
    source: "builtin",
    dark: deriveAccentTokens(swatch, "dark"),
    light: deriveAccentTokens(swatch, "light"),
  };
}

/**
 * All 16 built-in accents (8 themes × 2 signature colors), strictly grouped by rainbow hue
 * (Red → Orange → Yellow/Gold → Green → Cyan → Blue → Violet → Gray) and ordered dark → light
 * within each hue family.
 */
export const BUILTIN_ACCENT_THEMES: readonly AccentThemeMeta[] = [
  // 1. Red
  rainbowAccent("maple-red", "Maple Red", "#B53D4E"),
  // 2. Orange (dark → light)
  rainbowAccent("ochre-orange", "Ochre Orange", "#B85A3A"),
  rainbowAccent("coral-orange", "Coral Orange", "#D96B43"),
  rainbowAccent("apricot-orange", "Apricot Orange", "#E08642"),
  // 3. Yellow / Gold (dark → light)
  rainbowAccent("amber-gold", "Amber Gold", "#A67C24"),
  rainbowAccent("morning-gold", "Morning Gold", "#C89B2B"),
  rainbowAccent("sunset-gold", "Sunset Gold", "#E0B43C"),
  // 4. Green (dark → light)
  rainbowAccent("deep-forest", "Deep Forest", "#2F7D63"),
  rainbowAccent("pine-green", "Pine Green", "#489E7E"),
  // 5. Cyan (dark → light)
  rainbowAccent("turquoise", "Turquoise", "#237B85"),
  rainbowAccent("glacier-cyan", "Glacier Cyan", "#3BA2B3"),
  // 6. Blue (dark → light)
  rainbowAccent("ocean-blue", "Ocean Blue", "#2B6EA6"),
  rainbowAccent("cobalt-blue", "Cobalt Blue", "#4F83D1"),
  // 7. Violet (dark → light)
  rainbowAccent("twilight-violet", "Twilight Violet", "#684BA6"),
  rainbowAccent("indigo-violet", "Indigo Violet", "#8F72CC"),
  // 8. Gray
  rainbowAccent("iron-slate", "Iron Slate", "#4E5663"),
];

const BUILTIN_ACCENT_MAP = new Map<string, AccentThemeMeta>(
  BUILTIN_ACCENT_THEMES.map((a) => [a.id, a]),
);

/** Migrates any built-in or legacy accent ID to the 16-color rainbow rail (fallback: `"morning-gold"`). */
export function migrateAccentThemeId(value: unknown): BuiltinAccentThemeId {
  if (typeof value !== "string") return DEFAULT_ACCENT_THEME_ID;
  const clean = value.trim().toLowerCase();
  if (BUILTIN_ACCENT_MAP.has(clean)) return clean as BuiltinAccentThemeId;
  return LEGACY_ACCENT_ID_MAP[clean] ?? DEFAULT_ACCENT_THEME_ID;
}

export interface AccentGroupMeta {
  id: BuiltinAccentGroupId;
  name: string;
  /** Optional per-locale display names for custom/external groups. */
  names?: Record<string, string>;
  /** @deprecated Legacy Chinese-only display name fallback. */
  nameZh?: string;
}

/** Built-in accent palette groups (single unified 16-color rainbow rail). */
export const BUILTIN_ACCENT_GROUPS: readonly AccentGroupMeta[] = [
  { id: "rainbow", name: "Rainbow" },
];

// ============================================================================
// 5b. UNIFIED MULTILINGUAL THEME / ACCENT DISPLAY-NAME RESOLUTION
// ============================================================================

/**
 * Theme entity kinds whose built-in display names are resolved via standard i18n keys:
 * - `"surface"`     → `theme.surface.<id>` (8 built-in natural themes & tri-role presets)
 * - `"accent"`      → `theme.accent.<id>` (16 built-in rainbow accents)
 * - `"accentGroup"` → `theme.accentGroup.<id>` (`rainbow`, `custom`)
 */
export type ThemeDisplayNameKind = "surface" | "accent" | "accentGroup";

export interface LocalizableThemeItem {
  id: string;
  name: string;
  /** Optional per-locale display names (e.g. `{ zh: "午夜蓝", ja: "ミッドナイト" }`). */
  names?: Readonly<Record<string, string>>;
  /** @deprecated Legacy Chinese-only display name kept strictly for backward compatibility with older external theme files. */
  nameZh?: string;
}

export interface LocalizableThemeDescriptionItem {
  description?: string;
  /** Optional per-locale descriptions (e.g. `{ zh: "...", ja: "..." }`). */
  descriptions?: Readonly<Record<string, string>>;
}

export type ThemeKeyTranslator = (locale: string, key: string) => string | undefined;

/** Builds the canonical i18n key for a built-in theme / accent / accent-group entry. */
export function themeDisplayNameKey(kind: ThemeDisplayNameKind, id: string): string {
  return `theme.${kind}.${id}`;
}

/**
 * Looks up a localized string from a `{ [locale]: text }` map with BCP-47 fallback:
 * 1. Exact key match (`map[locale]`)
 * 2. Case-insensitive tag match (`"zh-tw"` ↔ `"zh-TW"` / `"zh_tw"`)
 * 3. Base language subtag match (`"zh-CN"` → `"zh"`, `"ja-JP"` → `"ja"`)
 */
export function lookupLocalizedText(
  map: Readonly<Record<string, string>> | undefined | null,
  locale: string,
): string | undefined {
  if (!map || typeof locale !== "string") return undefined;
  const trimmedLocale = locale.trim();
  if (!trimmedLocale) return undefined;

  const direct = map[trimmedLocale];
  if (typeof direct === "string" && direct.trim()) return direct.trim();

  const normalizedTarget = trimmedLocale.replace(/_/g, "-").toLowerCase();
  const baseLang = normalizedTarget.split("-")[0] ?? normalizedTarget;

  let baseFallback: string | undefined;
  for (const [rawKey, rawVal] of Object.entries(map)) {
    if (typeof rawVal !== "string") continue;
    const val = rawVal.trim();
    if (!val) continue;
    const normKey = rawKey.trim().replace(/_/g, "-").toLowerCase();
    if (normKey === normalizedTarget) return val;
    if (baseFallback === undefined && normKey === baseLang) {
      baseFallback = val;
    }
  }
  return baseFallback;
}

function isChineseLocaleTag(locale: string): boolean {
  const norm = locale.trim().replace(/_/g, "-").toLowerCase();
  return norm === "zh" || norm.startsWith("zh-");
}

/**
 * Resolves the localized display name of a surface theme, tri-role preset, accent color,
 * or accent group in strict priority order:
 * 1. i18n dictionary lookup via `translate(locale, "theme.<kind>.<id>")` (built-ins & future locale packs)
 * 2. `item.names?.[locale]` (external multilingual theme JSON, with BCP-47 subtag fallback)
 * 3. `item.nameZh` when `locale` is Chinese (`"zh"` / `"zh-*"`) — legacy external theme file compatibility
 * 4. `item.name` (English / canonical baseline; falls back to `item.id` if blank)
 */
export function resolveThemeDisplayName(
  kind: ThemeDisplayNameKind,
  item: LocalizableThemeItem,
  locale: string,
  translate?: ThemeKeyTranslator,
): string {
  if (translate) {
    const key = themeDisplayNameKey(kind, item.id);
    const translated = translate(locale, key);
    if (typeof translated === "string" && translated.trim() && translated !== key) {
      return translated.trim();
    }
  }

  const fromNames = lookupLocalizedText(item.names, locale);
  if (fromNames) return fromNames;

  if (isChineseLocaleTag(locale) && typeof item.nameZh === "string" && item.nameZh.trim()) {
    return item.nameZh.trim();
  }

  if (typeof item.name === "string" && item.name.trim()) {
    return item.name.trim();
  }
  return item.id;
}

/**
 * Resolves an optional localized theme description (`item.descriptions?.[locale]` → `item.description`).
 */
export function resolveThemeDescription(
  item: LocalizableThemeDescriptionItem,
  locale: string,
): string | undefined {
  const fromMap = lookupLocalizedText(item.descriptions, locale);
  if (fromMap) return fromMap;
  if (typeof item.description === "string" && item.description.trim()) {
    return item.description.trim();
  }
  return undefined;
}

const BUILTIN_ACCENT_GROUP_IDS = new Set<string>(BUILTIN_ACCENT_GROUPS.map((g) => g.id));

/** Resolves the palette group of one accent (`rainbow` for built-ins, `custom` for external custom). */
export function resolveAccentGroupId(meta: Pick<AccentThemeMeta, "id" | "group">): AccentGroupId {
  if (meta.group && BUILTIN_ACCENT_GROUP_IDS.has(meta.group)) return meta.group;
  const builtin = BUILTIN_ACCENT_MAP.get(meta.id);
  if (builtin?.group) return builtin.group;
  return CUSTOM_ACCENT_GROUP_ID;
}

/** Filters a catalog accent list down to one palette group, preserving catalog order. */
export function accentsInGroup(
  accents: readonly AccentThemeMeta[],
  groupId: AccentGroupId,
): AccentThemeMeta[] {
  return accents.filter((a) => resolveAccentGroupId(a) === groupId);
}

/** Lists switchable group ids for a catalog: `rainbow`, plus `custom` when external custom accents exist. */
export function listAccentGroupIds(accents: readonly AccentThemeMeta[]): AccentGroupId[] {
  const ids: AccentGroupId[] = BUILTIN_ACCENT_GROUPS.map((g) => g.id);
  if (accents.some((a) => resolveAccentGroupId(a) === CUSTOM_ACCENT_GROUP_ID)) {
    ids.push(CUSTOM_ACCENT_GROUP_ID);
  }
  return ids;
}

// ============================================================================
// 6. PALETTE RESOLUTION
// ============================================================================

/** Resolves a complete `NordPalette` from built-in 8 natural Tri-Role themes or external custom themes. */
export function resolveThemePalette(
  mode: ThemeMode,
  surfaceId: SurfaceThemeId = DEFAULT_SURFACE_THEME_ID,
  accentId: AccentThemeId = DEFAULT_ACCENT_THEME_ID,
  cornerInput: number | CornerStyle = CORNER_RADIUS_DEFAULT,
  catalog?: Pick<ThemeCatalogSnapshotDTO, "surfaces" | "accents"> | null,
  options?: ResolveThemePaletteOptions,
): NordPalette {
  const surfaceList = catalog?.surfaces?.length ? catalog.surfaces : BUILTIN_SURFACE_THEMES;
  const accentList = catalog?.accents?.length ? catalog.accents : BUILTIN_ACCENT_THEMES;

  const cleanSurfaceId = typeof surfaceId === "string" ? surfaceId.trim().toLowerCase() : "";
  const cleanAccentId = typeof accentId === "string" ? accentId.trim().toLowerCase() : "";

  const accentMeta =
    accentList.find((a) => a.id === cleanAccentId) ??
    BUILTIN_ACCENT_MAP.get(LEGACY_ACCENT_ID_MAP[cleanAccentId] ?? "") ??
    BUILTIN_ACCENT_MAP.get(DEFAULT_ACCENT_THEME_ID) ??
    BUILTIN_ACCENT_THEMES[0]!;

  const resolvedRadius =
    typeof cornerInput === "number"
      ? clampCornerRadius(cornerInput)
      : cornerInput === "sharp"
        ? 0
        : CORNER_RADIUS_DEFAULT;

  const railStyle: SidebarRailStyle = options?.sidebarRailStyle ?? DEFAULT_SIDEBAR_RAIL_STYLE;

  // External custom surface theme takes precedence when explicitly selected (`triRolePresetId` unset or `null`)
  const explicitCustomSurface =
    (options?.triRolePresetId === undefined || options?.triRolePresetId === null)
      ? surfaceList.find((s) => s.id === cleanSurfaceId && s.source === "custom")
      : undefined;

  if (explicitCustomSurface) {
    const s = resolveSurfaceModeTokens(
      mode,
      mode === "light" ? explicitCustomSurface.light : explicitCustomSurface.dark,
    );
    const a = mode === "light" ? accentMeta.light : accentMeta.dark;
    const sidebar = resolveSidebarStructuralTokens(mode, railStyle, {
      secondaryHex: explicitCustomSurface.dark.bgSidebar,
      accentHex: a.accent,
      lightRailBg: s.bgSidebar,
      cardBg: s.bgElevated,
      textPrimary: s.textPrimary,
      textSecondary: s.textSecondary,
      textMuted: s.textMuted,
      bgHover: s.bgHover,
      lineSubtle: s.lineSubtle,
    });

    return {
      mode,
      surfaceId: explicitCustomSurface.id,
      accentId: accentMeta.id,
      triRolePresetId: null,
      sidebarRailStyle: railStyle,
      cornerRadius: resolvedRadius,
      cornerStyle: cornerStyleFromRadius(resolvedRadius),
      radius: getCornerRadii(resolvedRadius),
      ...s,
      ...a,
      ...sidebar,
    };
  }

  // Otherwise resolve to one of the 8 built-in natural contrasting-color themes (migrating any legacy ID)
  const resolvedPresetId =
    typeof options?.triRolePresetId === "string" && options.triRolePresetId.trim().length > 0
      ? migrateTriRolePresetId(options.triRolePresetId)
      : migrateTriRolePresetId(cleanSurfaceId);
  const triPreset =
    TRI_ROLE_PRESET_MAP.get(resolvedPresetId) ??
    TRI_ROLE_PRESET_MAP.get(DEFAULT_TRI_ROLE_PRESET_ID) ??
    BUILTIN_TRI_ROLE_PRESETS[0]!;
  const resolvedTri = resolveTriRolePaletteTokens(triPreset, mode, railStyle);

  // If the user customized `~/.anna/themes/<preset>.json`, honor overridden surface tokens live!
  const overriddenBuiltin = surfaceList.find((s) => s.id === triPreset.id && s.overridden === true);
  const surfaceTokens = overriddenBuiltin
    ? resolveSurfaceModeTokens(mode, mode === "light" ? overriddenBuiltin.light : overriddenBuiltin.dark)
    : resolvedTri.surface;

  const activeAccent = options?.useCustomAccentOverride
    ? (mode === "light" ? accentMeta.light : accentMeta.dark)
    : resolvedTri.accent;

  const sidebarTokens =
    mode === "dark" && options?.useCustomAccentOverride
      ? {
          ...resolvedTri.sidebar,
          structuralActionBg: activeAccent.accent.toUpperCase(),
          structuralActionHoverBg: mixHexColor(activeAccent.accent, "#FFFFFF", 0.12),
          structuralActionFg: pickHighContrastFg(activeAccent.accent),
          structuralActionBorder: "transparent",
        }
      : resolvedTri.sidebar;

  return {
    mode,
    surfaceId: triPreset.id,
    accentId: accentMeta.id,
    triRolePresetId: triPreset.id,
    sidebarRailStyle: railStyle,
    cornerRadius: resolvedRadius,
    cornerStyle: cornerStyleFromRadius(resolvedRadius),
    radius: getCornerRadii(resolvedRadius),
    ...surfaceTokens,
    ...activeAccent,
    ...sidebarTokens,
  };
}

export function createDefaultThemeCatalog(themesDir = ""): ThemeCatalogSnapshotDTO {
  return {
    themesDir,
    surfaces: BUILTIN_SURFACE_THEMES.map((s) => ({
      ...s,
      dark: { ...s.dark },
      light: { ...s.light },
      source: "builtin",
      overridden: false,
    })),
    accents: BUILTIN_ACCENT_THEMES.map((a) => ({
      ...a,
      dark: { ...a.dark },
      light: { ...a.light },
      source: "builtin",
      overridden: false,
    })),
    errors: [],
    loadedAt: 0,
    revision: 0,
  };
}

// ============================================================================
// 7. JSON EXPORT & EXTERNAL TOKEN VALIDATION / MERGING
// ============================================================================

export const SURFACE_COLOR_TOKEN_KEYS: readonly (keyof SurfaceBaseTokens | "bgElevated" | "bgFloatingPane" | "lineFloat")[] = [
  "bgBase",
  "bgTitlebar",
  "bgSidebar",
  "bgHeader",
  "bgSurface",
  "bgElevated",
  "bgFloatingPane",
  "bgHover",
  "bgActive",
  "bgDiff",
  "bgTerm",
  "bgInput",
  "bgHuddle",
  "bgResolved",
  "bgModal",
  "bgBackdrop",
  "lineSubtle",
  "lineDefault",
  "lineStrong",
  "lineFloat",
  "textPrimary",
  "textBody",
  "textSecondary",
  "textMuted",
  "textFaint",
  "green",
  "greenSolid",
  "greenText",
  "greenTint",
  "amber",
  "amberText",
  "amberFg",
  "amberTint",
  "red",
  "redText",
  "redTint",
  "diffAddBg",
  "diffDelBg",
  "diffAddWord",
  "diffDelWord",
  "diffHunkBg",
] as const;

export const SURFACE_SHADOW_TOKEN_KEYS: readonly ("shadowCard" | "shadowFloatingPane" | "shadowPopover" | "shadowModal")[] = [
  "shadowCard",
  "shadowFloatingPane",
  "shadowPopover",
  "shadowModal",
] as const;

export const ACCENT_COLOR_TOKEN_KEYS: readonly (keyof AccentTokens)[] = [
  "accent",
  "accentBar",
  "accentText",
  "accentTint",
  "accentFg",
] as const;

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const FUNC_COLOR_RE = /^(?:rgba?|hsla?)\(\s*[-+0-9.%\s,/]+\)$/i;

/** Validates a single CSS color token (hex, rgb/rgba, hsl/hsla, or transparent). */
export function isValidThemeColorValue(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 80) return false;
  if (/[\r\n\t;{}]/.test(trimmed)) return false;
  if (trimmed.toLowerCase() === "transparent") return true;
  return HEX_COLOR_RE.test(trimmed) || FUNC_COLOR_RE.test(trimmed);
}

/** Validates a CSS `box-shadow` string (or `"none"`). */
export function isValidThemeShadowValue(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 480) return false;
  if (/[\r\n;{}]/.test(trimmed)) return false;
  return true;
}

/** Builds the readable, complete v1 JSON representation for a Surface theme (all color & shadow tokens explicit). */
export function buildSurfaceThemeFileJson(meta: SurfaceThemeMeta): SurfaceThemeFileV1 {
  return {
    $schema: THEME_SURFACE_SCHEMA_URI,
    version: THEME_TOKEN_SCHEMA_VERSION,
    id: meta.id,
    name: meta.name,
    ...(meta.names && Object.keys(meta.names).length > 0 ? { names: { ...meta.names } } : {}),
    ...(meta.nameZh ? { nameZh: meta.nameZh } : {}),
    ...(meta.description ? { description: meta.description } : {}),
    ...(meta.descriptions && Object.keys(meta.descriptions).length > 0
      ? { descriptions: { ...meta.descriptions } }
      : {}),
    darkPreview: meta.darkPreview,
    lightPreview: meta.lightPreview,
    dark: resolveSurfaceModeTokens("dark", meta.dark),
    light: resolveSurfaceModeTokens("light", meta.light),
    ...(meta.scenes ? { scenes: meta.scenes } : {}),
  };
}

/** Builds the readable, complete v1 JSON representation for `accents.json`. */
export function buildAccentsFileJson(accents: readonly AccentThemeMeta[]): AccentsThemeFileV1 {
  return {
    $schema: THEME_ACCENTS_SCHEMA_URI,
    version: THEME_TOKEN_SCHEMA_VERSION,
    kind: "accents",
    accents: accents.map((a) => ({
      id: a.id,
      name: a.name,
      ...(a.names && Object.keys(a.names).length > 0 ? { names: { ...a.names } } : {}),
      ...(a.nameZh ? { nameZh: a.nameZh } : {}),
      swatch: a.swatch,
      ...(a.group ? { group: a.group } : {}),
      dark: { ...a.dark },
      light: { ...a.light },
    })),
  };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const LOCALE_KEY_RE = /^[a-zA-Z]{2,8}(?:[-_][a-zA-Z0-9]{2,8})*$/;

function parseThemeSceneSlot(raw: unknown): ThemeSceneSlotDefinition | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: ThemeSceneSlotDefinition = {};
  if (typeof raw.image === "string") {
    const trimmed = raw.image.trim();
    if (
      trimmed.length > 0 &&
      trimmed.length <= 2048 &&
      !/[\r\n\t\0]/.test(trimmed) &&
      !/^(?:javascript|vbscript):/i.test(trimmed)
    ) {
      out.image = trimmed;
    }
  }
  if (typeof raw.scrimOpacity === "number" && Number.isFinite(raw.scrimOpacity)) {
    out.scrimOpacity = clampSceneBackdropScrimOpacity(raw.scrimOpacity);
  }
  return out.image !== undefined || out.scrimOpacity !== undefined ? out : undefined;
}

/**
 * Safely parses optional `scenes` backdrop configuration from an external theme JSON file.
 * Returns `undefined` when omitted or when no valid Home/Chat slot fields are present.
 */
export function parseThemeScenes(raw: unknown): ThemeScenesDefinition | undefined {
  if (!isPlainObject(raw)) return undefined;
  const home = parseThemeSceneSlot(raw.home);
  const chat = parseThemeSceneSlot(raw.chat);
  if (!home && !chat) return undefined;
  return {
    ...(home ? { home } : {}),
    ...(chat ? { chat } : {}),
  };
}

function parseLocalizedTextMap(raw: unknown, maxLen: number): Record<string, string> | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [rawKey, rawVal] of Object.entries(raw)) {
    const key = rawKey.trim();
    if (!key || key.length > 32 || !LOCALE_KEY_RE.test(key)) continue;
    if (typeof rawVal !== "string") continue;
    const val = rawVal.trim().slice(0, maxLen);
    if (!val) continue;
    out[key] = val;
    count += 1;
    if (count >= 64) break;
  }
  return count > 0 ? out : undefined;
}

function sanitizeThemeIdFromFileName(fileName: string): string {
  return fileName
    .replace(/\.json$/i, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function mergeSurfaceModeOverrides(
  mode: ThemeMode,
  base: SurfaceTokens,
  rawMode: unknown,
  label: string,
): { ok: true; tokens: SurfaceTokens } | { ok: false; error: string } {
  const baseResolved = resolveSurfaceModeTokens(mode, base);
  if (rawMode === undefined) {
    return { ok: true, tokens: baseResolved };
  }
  if (!isPlainObject(rawMode)) {
    return { ok: false, error: `${label} must be an object` };
  }
  const out: Record<string, string> = { ...baseResolved };
  for (const key of SURFACE_COLOR_TOKEN_KEYS) {
    if (rawMode[key] === undefined) continue;
    if (!isValidThemeColorValue(rawMode[key])) {
      return { ok: false, error: `${label}.${key} has invalid color value` };
    }
    out[key] = rawMode[key].trim();
  }
  for (const key of SURFACE_SHADOW_TOKEN_KEYS) {
    if (rawMode[key] === undefined) continue;
    if (!isValidThemeShadowValue(rawMode[key])) {
      return { ok: false, error: `${label}.${key} has invalid shadow value` };
    }
    out[key] = rawMode[key].trim();
  }
  return { ok: true, tokens: out as unknown as SurfaceTokens };
}

function mergeAccentModeOverrides(
  base: AccentTokens,
  rawMode: unknown,
  label: string,
): { ok: true; tokens: AccentTokens } | { ok: false; error: string } {
  if (rawMode === undefined) {
    return { ok: true, tokens: { ...base } };
  }
  if (!isPlainObject(rawMode)) {
    return { ok: false, error: `${label} must be an object` };
  }
  const out: Record<string, string> = { ...base };
  for (const key of ACCENT_COLOR_TOKEN_KEYS) {
    if (rawMode[key] === undefined) continue;
    if (!isValidThemeColorValue(rawMode[key])) {
      return { ok: false, error: `${label}.${key} has invalid color value` };
    }
    out[key] = rawMode[key].trim();
  }
  return { ok: true, tokens: out as unknown as AccentTokens };
}

export type ParsedThemeFileResult =
  | { ok: true; kind: "surface"; theme: SurfaceThemeMeta }
  | { ok: true; kind: "accents"; accents: AccentThemeMeta[] }
  | { ok: false; error: ThemeLoadErrorDTO };

/**
 * Parses and validates one external `.json` theme file (either a surface theme or `accents.json`).
 * Never throws; invalid syntax or token values return a structured error so callers can safely fall back.
 */
export function parseThemeTokenFile(
  rawText: string,
  fileName: string,
  filePath: string,
): ParsedThemeFileResult {
  const fail = (message: string): ParsedThemeFileResult => ({
    ok: false,
    error: { fileName, filePath, message },
  });

  let parsed: unknown;
  try {
    // Strip UTF-8 BOM if saved by Windows Notepad / editors.
    const clean = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
    parsed = JSON.parse(clean);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return fail(`Invalid JSON: ${detail}`);
  }

  if (!isPlainObject(parsed)) {
    return fail("Root JSON value must be an object");
  }

  const isAccentsFile =
    parsed.kind === "accents" ||
    parsed.$schema === THEME_ACCENTS_SCHEMA_URI ||
    fileName.toLowerCase() === ACCENTS_THEME_FILE_NAME ||
    (Array.isArray(parsed.accents) && parsed.dark === undefined && parsed.light === undefined);

  if (isAccentsFile) {
    if (!Array.isArray(parsed.accents) || parsed.accents.length === 0) {
      return fail("accents.json must contain a non-empty `accents` array");
    }
    const accents: AccentThemeMeta[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < parsed.accents.length; i++) {
      const item = parsed.accents[i];
      if (!isPlainObject(item)) {
        return fail(`accents[${i}] must be an object`);
      }
      const id = typeof item.id === "string" ? item.id.trim().toLowerCase() : "";
      if (!THEME_ID_PATTERN.test(id)) {
        return fail(`accents[${i}].id must match ${THEME_ID_PATTERN.source}`);
      }
      if (seen.has(id)) {
        return fail(`accents[${i}].id "${id}" is duplicated`);
      }
      seen.add(id);
      const builtinMatch = BUILTIN_ACCENT_MAP.get(id);
      const base = builtinMatch ?? BUILTIN_ACCENT_THEMES[0]!;
      const name =
        typeof item.name === "string" && item.name.trim()
          ? item.name.trim().slice(0, 60)
          : (builtinMatch?.name ?? id);
      const names = parseLocalizedTextMap(item.names, 60);
      const nameZh =
        typeof item.nameZh === "string" && item.nameZh.trim()
          ? item.nameZh.trim().slice(0, 60)
          : undefined;
      const darkRes = mergeAccentModeOverrides(base.dark, item.dark, `accents[${i}].dark`);
      if (!darkRes.ok) return fail(darkRes.error);
      const lightRes = mergeAccentModeOverrides(base.light, item.light, `accents[${i}].light`);
      if (!lightRes.ok) return fail(lightRes.error);

      let swatch = darkRes.tokens.accentBar;
      if (item.swatch !== undefined) {
        if (!isValidThemeColorValue(item.swatch)) {
          return fail(`accents[${i}].swatch has invalid color value`);
        }
        swatch = item.swatch.trim();
      }
      let group: AccentGroupId | undefined = builtinMatch?.group;
      if (item.group !== undefined) {
        const rawGroup = typeof item.group === "string" ? item.group.trim().toLowerCase() : "";
        if (!THEME_ID_PATTERN.test(rawGroup)) {
          return fail(`accents[${i}].group must match ${THEME_ID_PATTERN.source}`);
        }
        group = rawGroup;
      }
      accents.push({
        id,
        name,
        ...(names ? { names } : {}),
        ...(nameZh ? { nameZh } : {}),
        swatch,
        ...(group ? { group } : {}),
        dark: darkRes.tokens,
        light: lightRes.tokens,
        source: builtinMatch ? "builtin" : "custom",
        filePath,
      });
    }
    return { ok: true, kind: "accents", accents };
  }

  // Surface theme file
  const rawId =
    typeof parsed.id === "string" && parsed.id.trim()
      ? parsed.id.trim().toLowerCase()
      : sanitizeThemeIdFromFileName(fileName);
  if (!THEME_ID_PATTERN.test(rawId)) {
    return fail(`Invalid theme id "${rawId}" (allowed: lowercase letters, digits, '-' and '_')`);
  }

  if (parsed.dark === undefined && parsed.light === undefined) {
    return fail("Theme file must define at least one of `dark` or `light` token tables");
  }

  const builtinSameId = BUILTIN_SURFACE_THEMES.find((s) => s.id === rawId);
  const extendsId = typeof parsed.extends === "string" ? parsed.extends.trim().toLowerCase() : "";
  const resolvedExtendsId = extendsId
    ? (BUILTIN_SURFACE_THEMES.some((s) => s.id === extendsId)
        ? extendsId
        : LEGACY_THEME_ID_MAP[extendsId])
    : undefined;
  const extendsMatch = resolvedExtendsId
    ? BUILTIN_SURFACE_THEMES.find((s) => s.id === resolvedExtendsId)
    : undefined;
  if (extendsId && !extendsMatch) {
    return fail(`Unknown extends base theme "${extendsId}"`);
  }
  const base = extendsMatch ?? builtinSameId ?? BUILTIN_SURFACE_THEMES[0]!;

  const darkRes = mergeSurfaceModeOverrides("dark", base.dark, parsed.dark, "dark");
  if (!darkRes.ok) return fail(darkRes.error);
  const lightRes = mergeSurfaceModeOverrides("light", base.light, parsed.light, "light");
  if (!lightRes.ok) return fail(lightRes.error);

  const name =
    typeof parsed.name === "string" && parsed.name.trim()
      ? parsed.name.trim().slice(0, 60)
      : (builtinSameId?.name ?? rawId);
  const names = parseLocalizedTextMap(parsed.names, 60);
  const nameZh =
    typeof parsed.nameZh === "string" && parsed.nameZh.trim()
      ? parsed.nameZh.trim().slice(0, 60)
      : undefined;
  const description =
    typeof parsed.description === "string" && parsed.description.trim()
      ? parsed.description.trim().slice(0, 140)
      : builtinSameId?.description;
  const descriptions = parseLocalizedTextMap(parsed.descriptions, 140);

  let darkPreview = darkRes.tokens.bgBase;
  if (parsed.darkPreview !== undefined) {
    if (!isValidThemeColorValue(parsed.darkPreview)) {
      return fail("darkPreview has invalid color value");
    }
    darkPreview = parsed.darkPreview.trim();
  }

  let lightPreview = lightRes.tokens.bgBase;
  if (parsed.lightPreview !== undefined) {
    if (!isValidThemeColorValue(parsed.lightPreview)) {
      return fail("lightPreview has invalid color value");
    }
    lightPreview = parsed.lightPreview.trim();
  }

  const scenes = parseThemeScenes(parsed.scenes);

  return {
    ok: true,
    kind: "surface",
    theme: {
      id: rawId,
      name,
      ...(names ? { names } : {}),
      ...(nameZh ? { nameZh } : {}),
      ...(description ? { description } : {}),
      ...(descriptions ? { descriptions } : {}),
      darkPreview,
      lightPreview,
      dark: darkRes.tokens,
      light: lightRes.tokens,
      ...(scenes ? { scenes } : {}),
      source: builtinSameId ? "builtin" : "custom",
      filePath,
    },
  };
}

function surfaceTokensEqual(a: SurfaceTokens, b: SurfaceTokens, mode: ThemeMode): boolean {
  const ra = resolveSurfaceModeTokens(mode, a) as unknown as Record<string, string>;
  const rb = resolveSurfaceModeTokens(mode, b) as unknown as Record<string, string>;
  for (const key of [...SURFACE_COLOR_TOKEN_KEYS, ...SURFACE_SHADOW_TOKEN_KEYS]) {
    if ((ra[key] ?? "").trim().toLowerCase() !== (rb[key] ?? "").trim().toLowerCase()) {
      return false;
    }
  }
  return true;
}

function accentTokensEqual(a: AccentTokens, b: AccentTokens): boolean {
  for (const key of ACCENT_COLOR_TOKEN_KEYS) {
    if (a[key].trim().toLowerCase() !== b[key].trim().toLowerCase()) {
      return false;
    }
  }
  return true;
}

/**
 * Merges parsed external surface & accent definitions on top of built-in defaults,
 * keeping the 8 built-in themes in canonical order and appending custom external themes sorted by name.
 * Legacy removed built-in JSON files (e.g. old `nord.json`, `catppuccin.json`) are skipped so they
 * do not pollute the built-in theme selector after upgrade.
 */
export function mergeThemeCatalog(options: {
  themesDir: string;
  externalSurfaces: readonly SurfaceThemeMeta[];
  externalAccents: readonly AccentThemeMeta[];
  errors: readonly ThemeLoadErrorDTO[];
  revision: number;
  loadedAt?: number;
}): ThemeCatalogSnapshotDTO {
  const extSurfaceMap = new Map<string, SurfaceThemeMeta>();
  for (const s of options.externalSurfaces) {
    extSurfaceMap.set(s.id, s);
  }

  const surfaces: SurfaceThemeMeta[] = [];
  const builtinSurfaceIds = new Set<string>();
  for (const builtin of BUILTIN_SURFACE_THEMES) {
    builtinSurfaceIds.add(builtin.id);
    const ext = extSurfaceMap.get(builtin.id);
    if (ext) {
      const overridden =
        ext.name !== builtin.name ||
        ext.darkPreview.toLowerCase() !== builtin.darkPreview.toLowerCase() ||
        ext.lightPreview.toLowerCase() !== builtin.lightPreview.toLowerCase() ||
        !surfaceTokensEqual(ext.dark, builtin.dark, "dark") ||
        !surfaceTokensEqual(ext.light, builtin.light, "light");
      surfaces.push({
        ...ext,
        source: "builtin",
        overridden,
      });
    } else {
      surfaces.push({
        ...builtin,
        dark: { ...builtin.dark },
        light: { ...builtin.light },
        source: "builtin",
        overridden: false,
      });
    }
  }

  const customSurfaces: SurfaceThemeMeta[] = [];
  for (const [id, ext] of extSurfaceMap.entries()) {
    if (builtinSurfaceIds.has(id)) continue;
    // Skip legacy removed built-in JSON exports left behind in `~/.anna/themes/`
    if (Object.prototype.hasOwnProperty.call(LEGACY_THEME_ID_MAP, id)) continue;
    customSurfaces.push({
      ...ext,
      source: "custom",
      overridden: false,
    });
  }
  customSurfaces.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  surfaces.push(...customSurfaces);

  const extAccentMap = new Map<string, AccentThemeMeta>();
  for (const a of options.externalAccents) {
    extAccentMap.set(a.id, a);
  }

  const accents: AccentThemeMeta[] = [];
  const builtinAccentIds = new Set<string>();
  for (const builtin of BUILTIN_ACCENT_THEMES) {
    builtinAccentIds.add(builtin.id);
    const ext = extAccentMap.get(builtin.id);
    if (ext) {
      const overridden =
        ext.name !== builtin.name ||
        ext.swatch.toLowerCase() !== builtin.swatch.toLowerCase() ||
        !accentTokensEqual(ext.dark, builtin.dark) ||
        !accentTokensEqual(ext.light, builtin.light);
      accents.push({
        ...ext,
        group: "rainbow",
        source: "builtin",
        overridden,
      });
    } else {
      accents.push({
        ...builtin,
        dark: { ...builtin.dark },
        light: { ...builtin.light },
        source: "builtin",
        overridden: false,
      });
    }
  }

  const customAccents: AccentThemeMeta[] = [];
  for (const [id, ext] of extAccentMap.entries()) {
    if (builtinAccentIds.has(id)) continue;
    // Skip legacy removed built-in accent IDs left behind in older `accents.json` exports
    if (Object.prototype.hasOwnProperty.call(LEGACY_ACCENT_ID_MAP, id)) continue;
    customAccents.push({
      ...ext,
      group: CUSTOM_ACCENT_GROUP_ID,
      source: "custom",
      overridden: false,
    });
  }
  customAccents.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  accents.push(...customAccents);

  return {
    themesDir: options.themesDir,
    surfaces,
    accents,
    errors: [...options.errors],
    loadedAt: options.loadedAt ?? Date.now(),
    revision: options.revision,
  };
}

// ============================================================================
// 8. COMPACT COLD-START THEME CATALOG CACHE (ZERO-FLASH CUSTOM THEME HYDRATION)
// ============================================================================

interface CompactThemeCatalogCacheV1 {
  version: typeof THEME_TOKEN_SCHEMA_VERSION;
  themesDir: string;
  surfaces: SurfaceThemeMeta[];
  accents: AccentThemeMeta[];
}

/**
 * Serializes only external/customized entries (`source === "custom"` or `overridden === true`)
 * from a live `ThemeCatalogSnapshotDTO` into a compact JSON string suitable for local `Storage`.
 * Returns `""` when only unmodified built-in themes/accents are present.
 */
export function serializeThemeCatalogCache(
  snapshot: Pick<ThemeCatalogSnapshotDTO, "themesDir" | "surfaces" | "accents"> | null | undefined,
): string {
  if (!snapshot) return "";
  const surfaces = (Array.isArray(snapshot.surfaces) ? snapshot.surfaces : [])
    .filter((s) => s && (s.source === "custom" || s.overridden === true))
    .map((s) => ({
      id: s.id,
      name: s.name,
      ...(s.names && Object.keys(s.names).length > 0 ? { names: { ...s.names } } : {}),
      ...(s.nameZh ? { nameZh: s.nameZh } : {}),
      ...(s.description ? { description: s.description } : {}),
      ...(s.descriptions && Object.keys(s.descriptions).length > 0
        ? { descriptions: { ...s.descriptions } }
        : {}),
      darkPreview: s.darkPreview,
      lightPreview: s.lightPreview,
      dark: resolveSurfaceModeTokens("dark", s.dark),
      light: resolveSurfaceModeTokens("light", s.light),
      source: s.source,
      overridden: s.overridden,
      ...(s.filePath ? { filePath: s.filePath } : {}),
    }));
  const accents = (Array.isArray(snapshot.accents) ? snapshot.accents : [])
    .filter((a) => a && (a.source === "custom" || a.overridden === true))
    .map((a) => ({
      id: a.id,
      name: a.name,
      ...(a.names && Object.keys(a.names).length > 0 ? { names: { ...a.names } } : {}),
      ...(a.nameZh ? { nameZh: a.nameZh } : {}),
      swatch: a.swatch,
      ...(a.group ? { group: a.group } : {}),
      dark: { ...a.dark },
      light: { ...a.light },
      source: a.source,
      overridden: a.overridden,
      ...(a.filePath ? { filePath: a.filePath } : {}),
    }));
  if (surfaces.length === 0 && accents.length === 0) {
    return "";
  }
  const payload: CompactThemeCatalogCacheV1 = {
    version: THEME_TOKEN_SCHEMA_VERSION,
    themesDir: typeof snapshot.themesDir === "string" ? snapshot.themesDir : "",
    surfaces,
    accents,
  };
  return JSON.stringify(payload);
}

function validateCachedSurfaceMeta(raw: unknown): SurfaceThemeMeta | null {
  if (!isPlainObject(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id.trim().toLowerCase() : "";
  if (!THEME_ID_PATTERN.test(id)) return null;
  if (raw.dark === undefined && raw.light === undefined) return null;

  const builtinSameId = BUILTIN_SURFACE_THEMES.find((s) => s.id === id);
  const base = builtinSameId ?? BUILTIN_SURFACE_THEMES[0]!;
  const darkRes = mergeSurfaceModeOverrides("dark", base.dark, raw.dark, "dark");
  if (!darkRes.ok) return null;
  const lightRes = mergeSurfaceModeOverrides("light", base.light, raw.light, "light");
  if (!lightRes.ok) return null;

  const name =
    typeof raw.name === "string" && raw.name.trim()
      ? raw.name.trim().slice(0, 60)
      : (builtinSameId?.name ?? id);
  const names = parseLocalizedTextMap(raw.names, 60);
  const nameZh =
    typeof raw.nameZh === "string" && raw.nameZh.trim()
      ? raw.nameZh.trim().slice(0, 60)
      : undefined;
  const description =
    typeof raw.description === "string" && raw.description.trim()
      ? raw.description.trim().slice(0, 140)
      : builtinSameId?.description;
  const descriptions = parseLocalizedTextMap(raw.descriptions, 140);

  const darkPreview = isValidThemeColorValue(raw.darkPreview)
    ? raw.darkPreview.trim()
    : darkRes.tokens.bgBase;
  const lightPreview = isValidThemeColorValue(raw.lightPreview)
    ? raw.lightPreview.trim()
    : lightRes.tokens.bgBase;

  const scenes = parseThemeScenes(raw.scenes);

  return {
    id,
    name,
    ...(names ? { names } : {}),
    ...(nameZh ? { nameZh } : {}),
    ...(description ? { description } : {}),
    ...(descriptions ? { descriptions } : {}),
    darkPreview,
    lightPreview,
    dark: darkRes.tokens,
    light: lightRes.tokens,
    ...(scenes ? { scenes } : {}),
    source: builtinSameId ? "builtin" : "custom",
    ...(typeof raw.filePath === "string" && raw.filePath ? { filePath: raw.filePath } : {}),
  };
}

function validateCachedAccentMeta(raw: unknown): AccentThemeMeta | null {
  if (!isPlainObject(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id.trim().toLowerCase() : "";
  if (!THEME_ID_PATTERN.test(id)) return null;
  const builtinMatch = BUILTIN_ACCENT_MAP.get(id);
  const base = builtinMatch ?? BUILTIN_ACCENT_THEMES[0]!;
  const darkRes = mergeAccentModeOverrides(base.dark, raw.dark, "dark");
  if (!darkRes.ok) return null;
  const lightRes = mergeAccentModeOverrides(base.light, raw.light, "light");
  if (!lightRes.ok) return null;

  const name =
    typeof raw.name === "string" && raw.name.trim()
      ? raw.name.trim().slice(0, 60)
      : (builtinMatch?.name ?? id);
  const names = parseLocalizedTextMap(raw.names, 60);
  const nameZh =
    typeof raw.nameZh === "string" && raw.nameZh.trim()
      ? raw.nameZh.trim().slice(0, 60)
      : undefined;
  const swatch = isValidThemeColorValue(raw.swatch)
    ? raw.swatch.trim()
    : darkRes.tokens.accentBar;
  const rawGroup = typeof raw.group === "string" ? raw.group.trim().toLowerCase() : "";
  const group: AccentGroupId | undefined = THEME_ID_PATTERN.test(rawGroup)
    ? rawGroup
    : builtinMatch?.group;

  return {
    id,
    name,
    ...(names ? { names } : {}),
    ...(nameZh ? { nameZh } : {}),
    swatch,
    ...(group ? { group } : {}),
    dark: darkRes.tokens,
    light: lightRes.tokens,
    source: builtinMatch ? "builtin" : "custom",
    ...(typeof raw.filePath === "string" && raw.filePath ? { filePath: raw.filePath } : {}),
  };
}

/**
 * Safely parses & validates a cached theme catalog JSON string (supports both compact cache
 * payloads and legacy full `ThemeCatalogSnapshotDTO` snapshots) and merges valid custom /
 * overridden entries on top of the current built-in catalog.
 * Returns `null` when `raw` is empty, malformed, or contains no valid catalog object.
 */
export function deserializeThemeCatalogCache(
  raw: string | null | undefined,
): ThemeCatalogSnapshotDTO | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  if (!Array.isArray(parsed.surfaces) && !Array.isArray(parsed.accents)) return null;

  const externalSurfaces: SurfaceThemeMeta[] = [];
  if (Array.isArray(parsed.surfaces)) {
    for (const item of parsed.surfaces) {
      if (isPlainObject(item) && item.source === "builtin" && item.overridden !== true) continue;
      const valid = validateCachedSurfaceMeta(item);
      if (valid) externalSurfaces.push(valid);
    }
  }

  const externalAccents: AccentThemeMeta[] = [];
  if (Array.isArray(parsed.accents)) {
    for (const item of parsed.accents) {
      if (isPlainObject(item) && item.source === "builtin" && item.overridden !== true) continue;
      const valid = validateCachedAccentMeta(item);
      if (valid) externalAccents.push(valid);
    }
  }

  return mergeThemeCatalog({
    themesDir: typeof parsed.themesDir === "string" ? parsed.themesDir : "",
    externalSurfaces,
    externalAccents,
    errors: [],
    revision: 0,
    loadedAt: 0,
  });
}
