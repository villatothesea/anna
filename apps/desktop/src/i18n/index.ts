import { setLocale as setNativeLocale } from "nsh/i18n";
import {
  resolveThemeDisplayName,
  type LocalizableThemeItem,
  type ThemeDisplayNameKind,
} from "../../../../packages/shared/src/theme-tokens";
import { en } from "./en";
import type {
  I18nInstance,
  Locale,
  NoParamTranslationKey,
  TranslateArgs,
  TranslationDictionary,
  TranslationKey,
} from "./types";
import { zh } from "./zh";

export type {
  I18nInstance,
  Locale,
  NoParamTranslationKey,
  TranslateArgs,
  TranslationDictionary,
  TranslationKey,
  TranslationParams,
} from "./types";
export { en, zh };

export const DEFAULT_LOCALE: Locale = "zh";

export const SUPPORTED_LOCALES: readonly Locale[] = ["zh", "en"] as const;

export const LOCALE_LABELS: Record<Locale, string> = {
  zh: "简体中文",
  en: "English",
};

const DICTIONARIES: Record<Locale, TranslationDictionary> = {
  zh,
  en,
};

function interpolate(
  template: string,
  params?: Record<string, string | number>,
): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    if (Object.prototype.hasOwnProperty.call(params, name)) {
      const value = params[name];
      return value === undefined || value === null ? "" : String(value);
    }
    return match;
  });
}

/**
 * Pure, zero-dependency translation lookup and interpolation helper.
 * Compatible with QuickJS (`nsh 0.9.0`) and standard ES2023 runtimes.
 */
export function t(locale: Locale, key: NoParamTranslationKey): string;
export function t<K extends TranslationKey>(
  locale: Locale,
  key: K,
  ...args: TranslateArgs<K>
): string;
export function t(
  locale: Locale,
  key: TranslationKey,
  params?: Record<string, string | number>,
): string {
  const dict = DICTIONARIES[locale] ?? DICTIONARIES[DEFAULT_LOCALE];
  const template = dict[key] ?? DICTIONARIES[DEFAULT_LOCALE][key] ?? String(key);
  return interpolate(template, params);
}

/**
 * Looks up a translation key strictly within the requested locale dictionary
 * (supports BCP-47 subtag fallback such as `"zh-CN"` → `"zh"`, `"en-US"` → `"en"`).
 * Returns `undefined` when either the locale or key is absent — allowing multilingual
 * resolvers (such as themes & accents) to fall through to `item.names[locale]` or baseline `item.name`.
 */
export function lookupTranslation(locale: string, key: string): string | undefined {
  if (typeof locale !== "string") return undefined;
  const norm = locale.trim().replace(/_/g, "-").toLowerCase();
  if (!norm) return undefined;
  const base = norm.split("-")[0] ?? norm;
  const dicts = DICTIONARIES as Record<string, Record<string, string> | undefined>;
  const dict = dicts[norm] ?? dicts[base];
  if (!dict) return undefined;
  const value = dict[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Unified localized display-name resolver for built-in & external custom themes, presets,
 * accent colors, and accent palette groups:
 * `t(locale, "theme.<kind>.<id>")` → `item.names?.[locale]` → legacy `item.nameZh` (zh only) → `item.name`.
 */
export function resolveThemeName(
  locale: string,
  kind: ThemeDisplayNameKind,
  item: LocalizableThemeItem,
): string {
  return resolveThemeDisplayName(kind, item, locale, lookupTranslation);
}

export interface CreateI18nOptions {
  initialLocale?: Locale;
  onLocaleChange?: (locale: Locale) => void;
}

/**
 * Creates an isolated, lightweight i18n controller with subscription support.
 */
export function createI18n(options?: CreateI18nOptions): I18nInstance {
  let currentLocale: Locale =
    options?.initialLocale === "en" || options?.initialLocale === "zh"
      ? options.initialLocale
      : DEFAULT_LOCALE;

  const listeners = new Set<(locale: Locale) => void>();

  const getLocale = (): Locale => currentLocale;

  const setLocale = (next: Locale): void => {
    if (next !== "zh" && next !== "en") return;
    if (next === currentLocale) return;
    currentLocale = next;
    options?.onLocaleChange?.(next);
    for (const listener of listeners) {
      listener(next);
    }
  };

  const toggleLocale = (): Locale => {
    const next: Locale = currentLocale === "zh" ? "en" : "zh";
    setLocale(next);
    return next;
  };

  const translate = <K extends TranslationKey>(
    key: K,
    ...args: TranslateArgs<K>
  ): string => t(currentLocale, key, ...args);

  const subscribe = (listener: (locale: Locale) => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return {
    getLocale,
    setLocale,
    toggleLocale,
    t: translate,
    subscribe,
  };
}

/** BCP 47 tag handed to the native text stack for an app locale. */
export function toNativeLocaleTag(locale: Locale): "zh-CN" | "en-US" {
  return locale === "en" ? "en-US" : "zh-CN";
}

/**
 * Mirrors the app locale into `nsh/i18n` so the native text stack (DirectWrite on Windows)
 * shapes and falls back with the right language: Han characters resolve to Simplified-Chinese
 * glyph forms and zh-CN fallback fonts instead of Japanese/Traditional variants (Yu Gothic,
 * MS Gothic, SimSun hairlines) that read as faint, misaligned strokes; `Intl` follows too.
 */
export function syncNativeLocale(locale: Locale): void {
  try {
    setNativeLocale(toNativeLocaleTag(locale));
  } catch {
    // A host without locale support keeps the user's system locale.
  }
}

const defaultI18n = createI18n({ onLocaleChange: syncNativeLocale });
syncNativeLocale(defaultI18n.getLocale());

export const getLocale = (): Locale => defaultI18n.getLocale();
export const setLocale = (next: Locale): void => defaultI18n.setLocale(next);
export const toggleLocale = (): Locale => defaultI18n.toggleLocale();
export const subscribeLocale = (listener: (locale: Locale) => void): (() => void) =>
  defaultI18n.subscribe(listener);
