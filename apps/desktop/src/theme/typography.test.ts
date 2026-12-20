import { locale } from "nsh";
import { expect, test } from "nsh/test";
import { MARKDOWN_FONT_FAMILY, MARKDOWN_SANS_FONT_FAMILY } from "../components/MarkdownMessage";
import { getLocale, setLocale, toNativeLocaleTag } from "../i18n";
import {
  ACCENT_THEMES,
  FONT_MONO,
  FONT_SANS,
  SURFACE_THEMES,
  TYPE_SCALE,
  type ThemeMode,
} from "./nord";

// --- WCAG 2.x relative luminance / contrast ---------------------------------
function channel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}
function luminance(hex: string): number {
  const h = hex.replace("#", "");
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Surfaces text rests on (hover / active fills are transient and excluded). */
const RESTING = [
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

function worstOnResting(fg: string, s: Record<string, string>): number {
  return Math.min(...RESTING.map((k) => contrast(fg, s[k])));
}

test("Typography — every stack leads with Helix Mono and names Microsoft YaHei UI for CJK", () => {
  for (const stack of [FONT_SANS, FONT_MONO, MARKDOWN_FONT_FAMILY, MARKDOWN_SANS_FONT_FAMILY]) {
    expect(stack.startsWith("Helix Mono,")).toBe(true);
    // Without an explicit CJK family, DirectWrite's system fallback may draw Chinese in
    // SimSun / Yu Gothic hairline faces that read as broken strokes at UI sizes.
    expect(stack).toContain("Microsoft YaHei UI");
  }
  expect(MARKDOWN_FONT_FAMILY).toBe(FONT_MONO);
  expect(MARKDOWN_SANS_FONT_FAMILY).toBe(FONT_SANS);
});

test("Typography — integer type scale with an 11pt floor", () => {
  expect(TYPE_SCALE).toEqual({ meta: 11, label: 12, ui: 13, body: 14 });
  for (const size of Object.values(TYPE_SCALE)) {
    expect(Number.isInteger(size)).toBe(true);
    expect(size >= 11).toBe(true);
  }
});

test("Locale — app locale is mirrored into nsh/i18n so CJK shapes as Simplified Chinese", () => {
  expect(toNativeLocaleTag("zh")).toBe("zh-CN");
  expect(toNativeLocaleTag("en")).toBe("en-US");

  const initial = getLocale();
  expect(initial).toBe("zh");
  expect(locale().startsWith("zh")).toBe(true);

  setLocale("en");
  expect(locale().startsWith("en")).toBe(true);

  setLocale("zh");
  expect(locale().startsWith("zh")).toBe(true);
});

test("Contrast — all 6 surfaces × dark/light keep every text tier readable (WCAG AA)", () => {
  const modes: ThemeMode[] = ["dark", "light"];
  for (const surface of SURFACE_THEMES) {
    for (const mode of modes) {
      const s = surface[mode] as unknown as Record<string, string>;
      const label = `${surface.id}/${mode}`;
      const check = (name: string, value: number, min: number) => {
        if (value < min) {
          throw new Error(`${label} ${name} contrast ${value.toFixed(2)} < ${min}`);
        }
      };
      check("textPrimary", worstOnResting(s.textPrimary, s), 8);
      check("textBody", worstOnResting(s.textBody, s), 7);
      check("textSecondary", worstOnResting(s.textSecondary, s), 6);
      check("textMuted", worstOnResting(s.textMuted, s), 4.8);
      check("textMuted@base", contrast(s.textMuted, s.bgBase), 5.4);
      check("textFaint", worstOnResting(s.textFaint, s), 4);
      check("textFaint@base", contrast(s.textFaint, s.bgBase), 4.5);
      check("greenText", worstOnResting(s.greenText, s), 4.5);
      check("amberText", worstOnResting(s.amberText, s), 4.5);
      check("redText", worstOnResting(s.redText, s), 4.5);
      check("amberFg-on-amber", contrast(s.amberFg, s.amber), 4.5);
      // Tiers stay ordered so hierarchy survives the lift.
      expect(contrast(s.textSecondary, s.bgBase) > contrast(s.textMuted, s.bgBase)).toBe(true);
      expect(contrast(s.textMuted, s.bgBase) > contrast(s.textFaint, s.bgBase)).toBe(true);
    }
  }
});

test("Contrast — every accent reads on every surface and its fill carries its label", () => {
  const modes: ThemeMode[] = ["dark", "light"];
  for (const accent of ACCENT_THEMES) {
    for (const mode of modes) {
      const a = accent[mode];
      const fillContrast = contrast(a.accentFg, a.accent);
      if (fillContrast < 4.5) {
        throw new Error(`${accent.id}/${mode} accentFg on accent ${fillContrast.toFixed(2)} < 4.5`);
      }
      for (const surface of SURFACE_THEMES) {
        const s = surface[mode] as unknown as Record<string, string>;
        const textContrast = worstOnResting(a.accentText, s);
        if (textContrast < 4.5) {
          throw new Error(
            `${accent.id}/${mode} accentText on ${surface.id} ${textContrast.toFixed(2)} < 4.5`,
          );
        }
      }
    }
  }
});
