import { setColorScheme, Storage } from "nsh";
import {
  CORNER_RADIUS_DEFAULT,
  DEFAULT_ACCENT_THEME_ID,
  DEFAULT_SIDEBAR_RAIL_STYLE,
  DEFAULT_SURFACE_THEME_ID,
  DEFAULT_TRI_ROLE_PRESET_ID,
  LEGACY_ACCENT_ID_MAP,
  deserializeThemeCatalogCache,
  isLegacyThemeId,
  isTriRolePresetId,
  migrateTriRolePresetId,
  parseCornerRadiusInput,
  resolveCornerRadius,
  serializeThemeCatalogCache,
  THEME_ID_PATTERN,
  type AccentThemeId,
  type SidebarRailStyle,
  type SurfaceThemeId,
  type ThemeCatalogSnapshotDTO,
  type ThemeMode,
  type TriRoleThemePresetId,
} from "../../../../packages/shared/src/theme-tokens";
import { applyThemeCatalog, resetThemeCatalog } from "./nord";

export const THEME_MODE_STORAGE_KEY = "anna.theme.mode";
export const THEME_SURFACE_STORAGE_KEY = "anna.theme.surface";
export const THEME_ACCENT_STORAGE_KEY = "anna.theme.accent";
export const THEME_TRI_ROLE_PRESET_STORAGE_KEY = "anna.theme.triRolePreset";
export const THEME_TRI_ROLE_ACCENT_OVERRIDE_STORAGE_KEY = "anna.theme.triRoleAccentOverride";
export const THEME_SIDEBAR_RAIL_STORAGE_KEY = "anna.theme.sidebarRail";
export const THEME_CORNER_RADIUS_STORAGE_KEY = "anna.theme.cornerRadius";
export const THEME_CORNER_STYLE_STORAGE_KEY = "anna.theme.cornerStyle";
export const THEME_CATALOG_STORAGE_KEY = "anna.theme.catalog.v1";
export const LOCALE_STORAGE_KEY = "anna.locale";

export const BOOT_THEME_STORAGE_KEYS = [
  THEME_MODE_STORAGE_KEY,
  THEME_SURFACE_STORAGE_KEY,
  THEME_ACCENT_STORAGE_KEY,
  THEME_TRI_ROLE_PRESET_STORAGE_KEY,
  THEME_TRI_ROLE_ACCENT_OVERRIDE_STORAGE_KEY,
  THEME_SIDEBAR_RAIL_STORAGE_KEY,
  THEME_CORNER_RADIUS_STORAGE_KEY,
  THEME_CORNER_STYLE_STORAGE_KEY,
  THEME_CATALOG_STORAGE_KEY,
  LOCALE_STORAGE_KEY,
] as const;

export type BootLocale = "zh" | "en";

export type BootThemeStorageKey = (typeof BOOT_THEME_STORAGE_KEYS)[number];

export interface BootThemePrefs {
  themeMode: ThemeMode;
  surfaceTheme: SurfaceThemeId;
  accentTheme: AccentThemeId;
  triRolePreset: TriRoleThemePresetId | null;
  triRoleAccentOverride: boolean;
  sidebarRailStyle: SidebarRailStyle;
  cornerRadius: number;
}

export const DEFAULT_BOOT_THEME_PREFS: Readonly<BootThemePrefs> = {
  themeMode: "light",
  surfaceTheme: DEFAULT_SURFACE_THEME_ID,
  accentTheme: DEFAULT_ACCENT_THEME_ID,
  triRolePreset: DEFAULT_TRI_ROLE_PRESET_ID,
  triRoleAccentOverride: false,
  sidebarRailStyle: DEFAULT_SIDEBAR_RAIL_STYLE,
  cornerRadius: CORNER_RADIUS_DEFAULT,
};

function getLocalStorageSafe(): {
  getItem?: (k: string) => string | null;
  setItem?: (k: string, v: string) => void;
} | null {
  try {
    const ls = (
      globalThis as unknown as {
        localStorage?: {
          getItem?: (k: string) => string | null;
          setItem?: (k: string, v: string) => void;
        };
      }
    ).localStorage;
    return ls ?? null;
  } catch {
    return null;
  }
}

function readLocalStorageKey(key: string): string | null {
  try {
    const raw = getLocalStorageSafe()?.getItem?.(key);
    return typeof raw === "string" ? raw : null;
  } catch {
    return null;
  }
}

function writeLocalStorageKey(key: string, value: string): void {
  try {
    getLocalStorageSafe()?.setItem?.(key, value);
  } catch {
    // ignore storage errors in non-DOM / QuickJS runtimes
  }
}

/** Pure parser turning raw persisted string values into a validated `BootThemePrefs` snapshot. */
export function parseBootThemePrefs(
  raw: Partial<Record<BootThemeStorageKey, string | null | undefined>>,
): BootThemePrefs {
  const modeRaw = raw[THEME_MODE_STORAGE_KEY];
  const themeMode: ThemeMode = modeRaw === "light" || modeRaw === "dark" ? modeRaw : DEFAULT_BOOT_THEME_PREFS.themeMode;

  const surfaceRaw = typeof raw[THEME_SURFACE_STORAGE_KEY] === "string"
    ? raw[THEME_SURFACE_STORAGE_KEY]!.trim().toLowerCase()
    : "";
  const hasCustomSurface =
    THEME_ID_PATTERN.test(surfaceRaw) && !isTriRolePresetId(surfaceRaw) && !isLegacyThemeId(surfaceRaw);

  const accentRaw = typeof raw[THEME_ACCENT_STORAGE_KEY] === "string"
    ? raw[THEME_ACCENT_STORAGE_KEY]!.trim().toLowerCase()
    : "";
  const accentTheme: AccentThemeId = THEME_ID_PATTERN.test(accentRaw)
    ? (LEGACY_ACCENT_ID_MAP[accentRaw] ?? accentRaw)
    : DEFAULT_BOOT_THEME_PREFS.accentTheme;

  const presetRaw = typeof raw[THEME_TRI_ROLE_PRESET_STORAGE_KEY] === "string"
    ? raw[THEME_TRI_ROLE_PRESET_STORAGE_KEY]!.trim().toLowerCase()
    : "";
  let triRolePreset: TriRoleThemePresetId | null = DEFAULT_BOOT_THEME_PREFS.triRolePreset;
  let surfaceTheme: SurfaceThemeId = DEFAULT_BOOT_THEME_PREFS.surfaceTheme;

  if (presetRaw === "none") {
    if (hasCustomSurface) {
      triRolePreset = null;
      surfaceTheme = surfaceRaw;
    } else {
      const migrated = migrateTriRolePresetId(surfaceRaw);
      triRolePreset = migrated;
      surfaceTheme = migrated;
    }
  } else if (presetRaw.length > 0) {
    const migrated = migrateTriRolePresetId(presetRaw);
    triRolePreset = migrated;
    surfaceTheme = migrated;
  } else if (hasCustomSurface) {
    triRolePreset = null;
    surfaceTheme = surfaceRaw;
  } else if (surfaceRaw.length > 0) {
    const migrated = migrateTriRolePresetId(surfaceRaw);
    triRolePreset = migrated;
    surfaceTheme = migrated;
  }

  const overrideRaw = raw[THEME_TRI_ROLE_ACCENT_OVERRIDE_STORAGE_KEY];
  const triRoleAccentOverride =
    triRolePreset !== null && (overrideRaw === "true" || overrideRaw === "1");

  const railRaw = raw[THEME_SIDEBAR_RAIL_STORAGE_KEY];
  const sidebarRailStyle: SidebarRailStyle =
    railRaw === "dark" || railRaw === "light"
      ? railRaw
      : DEFAULT_BOOT_THEME_PREFS.sidebarRailStyle;

  const radiusRaw = raw[THEME_CORNER_RADIUS_STORAGE_KEY];
  const styleRaw = raw[THEME_CORNER_STYLE_STORAGE_KEY];
  let cornerRadius = DEFAULT_BOOT_THEME_PREFS.cornerRadius;
  if (typeof radiusRaw === "string" && radiusRaw.trim().length > 0) {
    cornerRadius = parseCornerRadiusInput(radiusRaw, CORNER_RADIUS_DEFAULT);
  } else if (styleRaw === "sharp" || styleRaw === "rounded") {
    cornerRadius = resolveCornerRadius(undefined, styleRaw);
  }

  return {
    themeMode,
    surfaceTheme,
    accentTheme,
    triRolePreset,
    triRoleAccentOverride,
    sidebarRailStyle,
    cornerRadius,
  };
}

/**
 * Detects whether persisted storage holds a pre-C-079 Tri-Role preset that was written only to
 * desktop local `Storage` (`anna.theme.triRolePreset`) without syncing `surfaceTheme` to `annad`
 * (e.g. `triRolePreset = "fjord"` while `surface = "nord"` or unset).
 */
export function detectUnsyncedLegacyTriRolePreset(
  raw: Partial<Record<BootThemeStorageKey, string | null | undefined>>,
): boolean {
  const presetRaw =
    typeof raw[THEME_TRI_ROLE_PRESET_STORAGE_KEY] === "string"
      ? raw[THEME_TRI_ROLE_PRESET_STORAGE_KEY]!.trim().toLowerCase()
      : "";
  if (!presetRaw || presetRaw === "none") return false;
  const surfaceRaw =
    typeof raw[THEME_SURFACE_STORAGE_KEY] === "string"
      ? raw[THEME_SURFACE_STORAGE_KEY]!.trim().toLowerCase()
      : "";
  if (isLegacyThemeId(presetRaw)) {
    return true;
  }
  if (isTriRolePresetId(presetRaw)) {
    return surfaceRaw.length === 0 || isLegacyThemeId(surfaceRaw) || surfaceRaw !== presetRaw;
  }
  return false;
}

let hydrated = false;
let unsyncedLegacyTriRolePreset = false;
let preloadPromise: Promise<BootThemePrefs> | null = null;
const memoryRaw: Partial<Record<BootThemeStorageKey, string>> = {};

function collectSynchronousRaw(): Partial<Record<BootThemeStorageKey, string | null>> {
  const out: Partial<Record<BootThemeStorageKey, string | null>> = {};
  for (const key of BOOT_THEME_STORAGE_KEYS) {
    if (memoryRaw[key] !== undefined) {
      out[key] = memoryRaw[key]!;
    } else {
      const lsVal = readLocalStorageKey(key);
      if (lsVal !== null) out[key] = lsVal;
    }
  }
  return out;
}

/** True once `preloadBootThemePrefs()` has finished reading native `Storage` (never set on timeout). */
export function isBootThemePrefsHydrated(): boolean {
  return hydrated;
}

/** True when desktop local storage held an un-synced pre-C-079 Tri-Role preset awaiting daemon sync. */
export function hasUnsyncedLegacyTriRolePreset(): boolean {
  return unsyncedLegacyTriRolePreset || detectUnsyncedLegacyTriRolePreset(collectSynchronousRaw());
}

/** Clears the pre-C-079 un-synced preset flag once reconciled with `annad` (or updated explicitly). */
export function markBootThemePresetSynced(): void {
  unsyncedLegacyTriRolePreset = false;
}

/**
 * Synchronously reads the best available theme preferences for Frame 0 rendering:
 * uses the preloaded native `Storage` cache (and any local writes) with `localStorage` fallback.
 */
export function readCachedBootThemePrefs(): BootThemePrefs {
  return parseBootThemePrefs(collectSynchronousRaw());
}

/** Parses a persisted locale string (`"zh"` | `"en"`), returning `null` when unset/invalid. */
export function parseBootLocale(raw: string | null | undefined): BootLocale | null {
  if (raw === "zh" || raw === "en") return raw;
  return null;
}

/**
 * Synchronously reads the preloaded/cached locale (`anna.locale`) so Frame 0 (including BootSplash)
 * renders in the user's real language with zero English-to-Chinese flicker.
 */
export function readCachedBootLocale(): BootLocale | null {
  if (memoryRaw[LOCALE_STORAGE_KEY] !== undefined) {
    return parseBootLocale(memoryRaw[LOCALE_STORAGE_KEY]);
  }
  return parseBootLocale(readLocalStorageKey(LOCALE_STORAGE_KEY));
}

/** Persists `anna.locale` to in-memory cache, synchronous `localStorage`, and native `Storage`. */
export function persistBootLocale(locale: BootLocale): void {
  persistBootThemeField(LOCALE_STORAGE_KEY, locale);
}

/** Syncs daemon-provided `anna.locale` into local boot cache only when changed. */
export function syncBootLocale(locale: BootLocale): void {
  syncBootThemeField(LOCALE_STORAGE_KEY, locale);
}

/**
 * Persists a single theme preference key to in-memory cache, synchronous `localStorage` (when
 * available), and native `nsh` `Storage` so subsequent cold launches hit the exact theme on Frame 1.
 */
export function persistBootThemeField(key: BootThemeStorageKey, value: string): void {
  memoryRaw[key] = value;
  writeLocalStorageKey(key, value);
  void Storage.setItem(key, value).catch(() => {});
}

/**
 * Persists `value` for `key` only when it differs from the in-memory `Storage` mirror,
 * preventing redundant native writes during steady-state `system.hello` reconciliation while
 * guaranteeing daemon-sourced theme changes are immediately cached for the next cold launch.
 */
export function syncBootThemeField(key: BootThemeStorageKey, value: string): void {
  if (memoryRaw[key] === value) return;
  persistBootThemeField(key, value);
}

/**
 * Persists a compact snapshot of custom & overridden external JSON themes (`source === "custom"`
 * or `overridden === true`) into native `Storage` + `localStorage` so the next cold start paints
 * exact custom theme tokens at 0ms Frame 0 without flashing built-in defaults before daemon sync.
 */
export function persistBootThemeCatalog(
  snapshot: Pick<ThemeCatalogSnapshotDTO, "themesDir" | "surfaces" | "accents">,
): void {
  const serialized = serializeThemeCatalogCache(snapshot);
  syncBootThemeField(THEME_CATALOG_STORAGE_KEY, serialized);
}

/**
 * Pre-hydrates all persisted theme keys from native `nsh` `Storage` in a single parallel batch
 * before `<Window>` opens. Bounded by `timeoutMs` (default 250ms) so cold start never stalls.
 */
export function preloadBootThemePrefs(timeoutMs = 250): Promise<BootThemePrefs> {
  if (hydrated) {
    return Promise.resolve(readCachedBootThemePrefs());
  }
  if (preloadPromise) {
    return preloadPromise;
  }

  const readAll = Promise.all(
    BOOT_THEME_STORAGE_KEYS.map(async (key) => {
      try {
        const val = await Storage.getItem(key);
        return [key, val] as const;
      } catch {
        return [key, null] as const;
      }
    }),
  ).then((entries) => {
    const rawFromStorage: Partial<Record<BootThemeStorageKey, string | null>> = {};
    for (const [key, val] of entries) {
      if (typeof val === "string") {
        rawFromStorage[key] = val;
      }
      // Never clobber an explicit local write that occurred while preloading.
      if (memoryRaw[key] === undefined && typeof val === "string") {
        memoryRaw[key] = val;
        writeLocalStorageKey(key, val);
      }
    }
    const hadUnsyncedLegacyPreset = detectUnsyncedLegacyTriRolePreset(rawFromStorage);
    if (hadUnsyncedLegacyPreset) {
      unsyncedLegacyTriRolePreset = true;
    }

    const resolved = readCachedBootThemePrefs();

    // Self-heal legacy persisted IDs (e.g. `evergreen` -> `forest`, `fjord` -> `ocean`,
    // `frost` -> `ocean-blue`) back into Storage so subsequent boots read canonical IDs directly.
    // When `hadUnsyncedLegacyPreset` is true, leave `THEME_SURFACE_STORAGE_KEY` untouched until
    // `annaClient` syncs the migrated preset up to `annad` so even an offline launch preserves the
    // upgrade signal for the next connected boot.
    const rawPreset = rawFromStorage[THEME_TRI_ROLE_PRESET_STORAGE_KEY]?.trim().toLowerCase() ?? "";
    const rawSurface = rawFromStorage[THEME_SURFACE_STORAGE_KEY]?.trim().toLowerCase() ?? "";
    const rawAccent = rawFromStorage[THEME_ACCENT_STORAGE_KEY]?.trim().toLowerCase() ?? "";
    if (
      rawPreset.length > 0 &&
      resolved.triRolePreset !== null &&
      rawPreset !== resolved.triRolePreset &&
      memoryRaw[THEME_TRI_ROLE_PRESET_STORAGE_KEY] === rawFromStorage[THEME_TRI_ROLE_PRESET_STORAGE_KEY]
    ) {
      persistBootThemeField(THEME_TRI_ROLE_PRESET_STORAGE_KEY, resolved.triRolePreset);
    }
    if (
      !hadUnsyncedLegacyPreset &&
      rawSurface.length > 0 &&
      rawSurface !== resolved.surfaceTheme &&
      memoryRaw[THEME_SURFACE_STORAGE_KEY] === rawFromStorage[THEME_SURFACE_STORAGE_KEY]
    ) {
      persistBootThemeField(THEME_SURFACE_STORAGE_KEY, resolved.surfaceTheme);
      if (resolved.triRolePreset !== null && rawPreset === "none") {
        persistBootThemeField(THEME_TRI_ROLE_PRESET_STORAGE_KEY, resolved.triRolePreset);
      }
    }
    if (
      rawAccent.length > 0 &&
      rawAccent !== resolved.accentTheme &&
      memoryRaw[THEME_ACCENT_STORAGE_KEY] === rawFromStorage[THEME_ACCENT_STORAGE_KEY]
    ) {
      persistBootThemeField(THEME_ACCENT_STORAGE_KEY, resolved.accentTheme);
    }

    const rawCatalog = memoryRaw[THEME_CATALOG_STORAGE_KEY] ?? readLocalStorageKey(THEME_CATALOG_STORAGE_KEY);
    if (typeof rawCatalog === "string" && rawCatalog.trim().length > 0) {
      const cachedCatalog = deserializeThemeCatalogCache(rawCatalog);
      if (cachedCatalog) {
        applyThemeCatalog(cachedCatalog);
      } else {
        // Self-heal corrupted cache so future boots fall back cleanly to built-in defaults.
        persistBootThemeField(THEME_CATALOG_STORAGE_KEY, "");
        resetThemeCatalog();
      }
    }

    hydrated = true;
    try {
      setColorScheme(resolved.themeMode);
    } catch {
      // ignore outside native host
    }
    return resolved;
  });

  const safeMs = Math.max(20, timeoutMs);
  preloadPromise = new Promise<BootThemePrefs>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(readCachedBootThemePrefs());
    }, safeMs);
    void readAll.then((prefs) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(prefs);
    });
  });

  return preloadPromise;
}

/** Test-only reset for isolated cold-start hydration tests. */
export function resetBootThemePrefsForTest(): void {
  hydrated = false;
  unsyncedLegacyTriRolePreset = false;
  preloadPromise = null;
  for (const key of BOOT_THEME_STORAGE_KEYS) {
    delete memoryRaw[key];
  }
  resetThemeCatalog();
}
