import type { zh } from "./zh";

/** Supported UI locales. */
export type Locale = "zh" | "en";

/** Union of all valid translation keys, derived from the canonical dictionary. */
export type TranslationKey = keyof typeof zh;

/** Dictionary shape enforced across all locale files. */
export type TranslationDictionary = Record<TranslationKey, string>;

/** Recursively extracts `{param}` placeholder names from a template string. */
type ExtractPlaceholders<S extends string> =
  S extends `${string}{${infer Param}}${infer Rest}`
    ? Param | ExtractPlaceholders<Rest>
    : never;

/**
 * Strongly-typed interpolation parameters for a given translation key.
 * Evaluates to `undefined` when the message contains no placeholders.
 */
export type TranslationParams<K extends TranslationKey> =
  [ExtractPlaceholders<(typeof zh)[K]>] extends [never]
    ? undefined
    : Record<ExtractPlaceholders<(typeof zh)[K]>, string | number>;

/** Union of translation keys that do not require interpolation parameters. */
export type NoParamTranslationKey = {
  [K in TranslationKey]: TranslationParams<K> extends undefined ? K : never;
}[TranslationKey];

/** Tuple argument helper so keys without placeholders require no params argument. */
export type TranslateArgs<K extends TranslationKey> =
  TranslationParams<K> extends undefined
    ? []
    : [params: TranslationParams<K>];

/** Public i18n instance returned by `createI18n`. */
export interface I18nInstance {
  getLocale(): Locale;
  setLocale(next: Locale): void;
  toggleLocale(): Locale;
  t<K extends TranslationKey>(key: K, ...args: TranslateArgs<K>): string;
  subscribe(listener: (locale: Locale) => void): () => void;
}
