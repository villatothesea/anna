import { pixelRatio, signal, Storage } from "nsh";

export const FONT_SIZE_DELTA_MIN = 0;
export const FONT_SIZE_DELTA_MAX = 8;
export const FONT_SIZE_DELTA_DEFAULT = 0;
export const FONT_SIZE_DELTA_STORAGE_KEY = "anna.theme.fontSizeDelta";

/** Clamps any numeric input to an integer in `[0, 8]`; non-finite values fall back to `0`. */
export function clampFontSizeDelta(value: number): number {
  if (!Number.isFinite(value)) return FONT_SIZE_DELTA_DEFAULT;
  const rounded = Math.round(value);
  if (rounded < FONT_SIZE_DELTA_MIN) return FONT_SIZE_DELTA_MIN;
  if (rounded > FONT_SIZE_DELTA_MAX) return FONT_SIZE_DELTA_MAX;
  return rounded;
}

/**
 * Parses a user-entered string (e.g. `"+2"`, `"3"`, `" -1 "`, `"12"`) into a clamped
 * integer in `[0, 8]`. Returns `clampFontSizeDelta(fallback)` when the input has no digits.
 */
export function parseFontSizeDeltaInput(
  raw: string,
  fallback: number = FONT_SIZE_DELTA_DEFAULT,
): number {
  const trimmed = raw.trim();
  if (!trimmed) return clampFontSizeDelta(fallback);
  const normalized = trimmed.startsWith("+") ? trimmed.slice(1).trim() : trimmed;
  if (!/^-?\d+(\.\d+)?$/.test(normalized)) {
    return clampFontSizeDelta(fallback);
  }
  const parsed = Number(normalized);
  return clampFontSizeDelta(parsed);
}

/** Formats delta for display inside the Settings stepper (`+0`, `+1`, ..., `+8`). */
export function formatFontSizeDelta(delta: number): string {
  return `+${clampFontSizeDelta(delta)}`;
}

function readLocalStorageDelta(): number | null {
  try {
    const ls = (
      globalThis as unknown as { localStorage?: { getItem?: (k: string) => string | null } }
    ).localStorage;
    const raw = ls?.getItem?.(FONT_SIZE_DELTA_STORAGE_KEY);
    if (typeof raw === "string" && raw.trim().length > 0) {
      return parseFontSizeDeltaInput(raw, FONT_SIZE_DELTA_DEFAULT);
    }
  } catch {
    // ignore in non-DOM runtimes
  }
  return null;
}

function writeLocalStorageDelta(clamped: number): void {
  try {
    const ls = (
      globalThis as unknown as { localStorage?: { setItem?: (k: string, v: string) => void } }
    ).localStorage;
    ls?.setItem?.(FONT_SIZE_DELTA_STORAGE_KEY, String(clamped));
  } catch {
    // ignore in non-DOM runtimes
  }
}

/**
 * Global reactive font-size offset (`0..8`, integer, default `0`).
 * Every core desktop view reads `fs()` / `lh()` inside reactive JSX styles so changes
 * apply immediately across the entire window without prop threading.
 */
export const fontSizeDelta = signal<number>(readLocalStorageDelta() ?? FONT_SIZE_DELTA_DEFAULT);

export function setFontSizeDelta(
  next: number,
  options?: { persist?: boolean },
): number {
  const clamped = clampFontSizeDelta(next);
  if (fontSizeDelta() !== clamped) {
    fontSizeDelta.set(clamped);
  }
  if (options?.persist !== false) {
    writeLocalStorageDelta(clamped);
    void Storage.setItem(FONT_SIZE_DELTA_STORAGE_KEY, String(clamped)).catch(() => {});
  }
  return clamped;
}

export function stepFontSizeDelta(step: 1 | -1): number {
  return setFontSizeDelta(fontSizeDelta() + step);
}

/** Hydrates persisted `fontSizeDelta` from native `nsh` Storage on startup. */
export async function hydrateFontSizeDelta(): Promise<number> {
  try {
    const saved = await Storage.getItem(FONT_SIZE_DELTA_STORAGE_KEY);
    if (typeof saved === "string" && saved.trim().length > 0) {
      const clamped = parseFontSizeDeltaInput(saved, FONT_SIZE_DELTA_DEFAULT);
      if (fontSizeDelta() !== clamped) {
        fontSizeDelta.set(clamped);
      }
      writeLocalStorageDelta(clamped);
      return clamped;
    }
  } catch {
    // ignore storage errors
  }
  return fontSizeDelta();
}

/** Current device pixels per DIP; `1` when the runtime cannot report a sane value. */
function currentPixelRatio(): number {
  try {
    const pr = pixelRatio();
    if (typeof pr === "number" && Number.isFinite(pr) && pr > 0 && pr <= 8) return pr;
  } catch {
    // headless / test runtimes without a window
  }
  return 1;
}

/**
 * Snaps a DIP length onto whole device pixels at the current `pixelRatio()`
 * (`Math.round(x * pr) / pr`). At 100%/200% this is plain integer rounding; at
 * fractional scales (125%, 150%, 175%) it returns the DIP value whose device size is an
 * integer, e.g. 13 → 12.8 at 125% (16 device px instead of a blurry 16.25).
 */
export function snapToDevicePixels(dip: number, ratio: number = currentPixelRatio()): number {
  if (!Number.isFinite(dip)) return 0;
  const pr = Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
  const device = Math.max(1, Math.round(dip * pr));
  const snapped = device / pr;
  // Keep exact integers when the ratio is integral (avoids 12.999999 artefacts).
  return Number.isInteger(pr) ? Math.round(snapped) : Math.round(snapped * 1000) / 1000;
}

/**
 * Returns the font size for a given base size at the current `fontSizeDelta()`: an integer
 * DIP size, then snapped onto whole device pixels (`snapToDevicePixels`) so the em box lands
 * on the physical pixel grid at fractional Windows scaling (125% / 150% / 175%) as well.
 */
export function fs(base: number): number {
  return snapToDevicePixels(Math.max(1, Math.round(base + fontSizeDelta())));
}

/**
 * Returns an integer pixel line-height scaled proportionally with `fontSizeDelta()`.
 * When `baseFontSize` is provided, preserves the exact line-height-to-font-size ratio;
 * otherwise grows by `Math.round(delta * 1.4)` with a minimum lead above the scaled font.
 */
export function lh(baseLineHeight: number, baseFontSize?: number): number {
  return snapToDevicePixels(lhDip(baseLineHeight, baseFontSize));
}

function lhDip(baseLineHeight: number, baseFontSize?: number): number {
  const delta = fontSizeDelta();
  if (delta === 0) {
    return Math.max(1, Math.round(baseLineHeight));
  }
  if (typeof baseFontSize === "number" && baseFontSize > 0) {
    const scaledFont = Math.max(1, Math.round(baseFontSize + delta));
    const proportional = Math.round(baseLineHeight * (scaledFont / baseFontSize));
    const minLead = Math.max(2, Math.round(baseLineHeight - baseFontSize));
    return Math.max(scaledFont + minLead, proportional);
  }
  return Math.max(1, Math.round(baseLineHeight + delta * 1.4));
}
