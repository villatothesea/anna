import { Storage, type TextStyle } from "nsh";
import { expect, test } from "nsh/test";
import { buildMarkdownTextViewStyles } from "../components/MarkdownMessage";
import {
  FONT_SANS,
  FONT_SIZE_DELTA_DEFAULT,
  FONT_SIZE_DELTA_MAX,
  FONT_SIZE_DELTA_MIN,
  FONT_SIZE_DELTA_STORAGE_KEY,
  NORD_DARK,
  TYPE_SCALE,
  clampFontSizeDelta,
  fontSizeDelta,
  formatFontSizeDelta,
  fs,
  hydrateFontSizeDelta,
  lh,
  parseFontSizeDeltaInput,
  setFontSizeDelta,
  stepFontSizeDelta,
} from "./nord";

test("fontScale — defaults, clamp, parse, and format bounds [0, 8]", () => {
  setFontSizeDelta(0, { persist: false });
  expect(fontSizeDelta()).toBe(FONT_SIZE_DELTA_DEFAULT);
  expect(FONT_SIZE_DELTA_MIN).toBe(0);
  expect(FONT_SIZE_DELTA_MAX).toBe(8);

  expect(clampFontSizeDelta(-5)).toBe(0);
  expect(clampFontSizeDelta(0)).toBe(0);
  expect(clampFontSizeDelta(3.6)).toBe(4);
  expect(clampFontSizeDelta(8)).toBe(8);
  expect(clampFontSizeDelta(99)).toBe(8);
  expect(clampFontSizeDelta(Number.NaN)).toBe(0);

  expect(parseFontSizeDeltaInput("+3")).toBe(3);
  expect(parseFontSizeDeltaInput(" 5 ")).toBe(5);
  expect(parseFontSizeDeltaInput("-2")).toBe(0);
  expect(parseFontSizeDeltaInput("42")).toBe(8);
  expect(parseFontSizeDeltaInput("abc", 2)).toBe(2);
  expect(parseFontSizeDeltaInput("", 4)).toBe(4);

  expect(formatFontSizeDelta(0)).toBe("+0");
  expect(formatFontSizeDelta(3)).toBe("+3");
  expect(formatFontSizeDelta(8)).toBe("+8");
  expect(formatFontSizeDelta(-2)).toBe("+0");
  expect(formatFontSizeDelta(20)).toBe("+8");
});

test("fontScale — stepFontSizeDelta respects lower bound 0 and upper bound 8", () => {
  setFontSizeDelta(0, { persist: false });
  expect(stepFontSizeDelta(-1)).toBe(0);
  expect(fontSizeDelta()).toBe(0);

  for (let expected = 1; expected <= 8; expected++) {
    expect(stepFontSizeDelta(1)).toBe(expected);
    expect(fontSizeDelta()).toBe(expected);
  }

  expect(stepFontSizeDelta(1)).toBe(8);
  expect(fontSizeDelta()).toBe(8);

  expect(stepFontSizeDelta(-1)).toBe(7);
  expect(fontSizeDelta()).toBe(7);

  setFontSizeDelta(0, { persist: false });
});

test("fontScale — fs() and lh() always return integer pixels and scale Markdown styles", () => {
  setFontSizeDelta(0, { persist: false });
  // Fractional base sizes round to crisp integers even at delta 0.
  expect(fs(10.5)).toBe(11);
  expect(fs(11.5)).toBe(12);
  expect(fs(TYPE_SCALE.body)).toBe(14);
  expect(lh(22, TYPE_SCALE.body)).toBe(22);

  setFontSizeDelta(4, { persist: false });
  expect(fs(TYPE_SCALE.meta)).toBe(15);
  expect(fs(TYPE_SCALE.label)).toBe(16);
  expect(fs(TYPE_SCALE.ui)).toBe(17);
  expect(fs(TYPE_SCALE.body)).toBe(18);

  const scaledLh = lh(22, TYPE_SCALE.body);
  expect(Number.isInteger(scaledLh)).toBe(true);
  expect(scaledLh).toBeGreaterThan(fs(TYPE_SCALE.body));
  expect(scaledLh).toBe(28);

  const mdStyles = buildMarkdownTextViewStyles(NORD_DARK, "default");
  const rootStyle = mdStyles.root as TextStyle;
  const h1Style = mdStyles.heading1 as TextStyle;
  expect(rootStyle.fontSize).toBe(18);
  expect(rootStyle.lineHeight).toBe(28);
  expect(h1Style.fontSize).toBe(22);
  expect(Number.isInteger(h1Style.lineHeight)).toBe(true);
  expect((h1Style.lineHeight as number) > 22).toBe(true);

  // Clarity fallback includes Noto Sans SC alongside Microsoft YaHei UI & PingFang SC.
  expect(FONT_SANS).toContain("Microsoft YaHei UI");
  expect(FONT_SANS).toContain("PingFang SC");
  expect(FONT_SANS).toContain("Noto Sans SC");

  setFontSizeDelta(0, { persist: false });
});

test("fontScale — persists to Storage and hydrates on startup", async () => {
  await Storage.removeItem(FONT_SIZE_DELTA_STORAGE_KEY);
  setFontSizeDelta(5);
  // Wait a microtask tick for async Storage.setItem to flush.
  await new Promise((r) => setTimeout(r, 20));

  const saved = await Storage.getItem(FONT_SIZE_DELTA_STORAGE_KEY);
  expect(saved).toBe("5");

  // Simulate cold start with signal reset to 0 then hydrate from Storage.
  setFontSizeDelta(0, { persist: false });
  expect(fontSizeDelta()).toBe(0);

  const restored = await hydrateFontSizeDelta();
  expect(restored).toBe(5);
  expect(fontSizeDelta()).toBe(5);

  // Clean up persisted state for subsequent tests.
  setFontSizeDelta(0);
  await Storage.removeItem(FONT_SIZE_DELTA_STORAGE_KEY);
});
