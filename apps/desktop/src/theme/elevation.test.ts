import { expect, test } from "nsh/test";
import {
  ACCENT_THEMES,
  SURFACE_THEMES,
  elevatedCardStyle,
  floatingPaneStyle,
  floatingSurfaceStyle,
  getThemePalette,
  type ThemeMode,
} from "./nord";

const MODES: ThemeMode[] = ["dark", "light"];

/** Top-level comma split (commas inside `rgba(...)` stay with their layer). */
function layers(shadow: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of shadow) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

test("Elevation — every surface × mode defines layered popover and modal shadows", () => {
  for (const surface of SURFACE_THEMES) {
    for (const mode of MODES) {
      const p = getThemePalette(mode, surface.id, ACCENT_THEMES[0].id, "rounded");
      const label = `${surface.id}/${mode}`;
      const pop = layers(p.shadowPopover);
      const modal = layers(p.shadowModal);
      if (pop.length < 3 || modal.length < 3) {
        throw new Error(`${label} needs multi-layer shadows (popover ${pop.length}, modal ${modal.length})`);
      }
      // Hairline contact ring keeps the outline legible on near-identical fills.
      expect(pop.some((l) => /^0 0 0 1px /.test(l))).toBe(true);
      expect(modal.some((l) => /^0 0 0 1px /.test(l))).toBe(true);
      // Modal sits higher than popovers.
      expect(p.shadowModal).not.toBe(p.shadowPopover);
      // Dark keeps a subtle inner top highlight; light stays outer-only.
      expect(pop.some((l) => l.startsWith("inset"))).toBe(mode === "dark");
      expect(p.lineFloat).toBe(surface[mode].lineFloat ?? surface[mode].lineStrong);
    }
  }
});

test("Elevation — floatingSurfaceStyle shares one spec and picks the tier", () => {
  const p = getThemePalette("light", "forest", "morning-gold", "sharp");
  expect(floatingSurfaceStyle(p)).toEqual({
    backgroundColor: p.bgModal,
    borderWidth: 1,
    borderColor: p.lineFloat,
    boxShadow: p.shadowPopover,
  });
  expect(floatingSurfaceStyle(p, "modal").boxShadow).toBe(p.shadowModal);
});

test("Elevation — elevatedCardStyle and floatingPaneStyle drop dark halo shadows across all 8 dark themes and preserve light shadows", () => {
  for (const surface of SURFACE_THEMES) {
    for (const mode of MODES) {
      const rounded = getThemePalette(mode, surface.id, ACCENT_THEMES[0].id, "rounded");
      const sharp = getThemePalette(mode, surface.id, ACCENT_THEMES[0].id, "sharp");

      const card = elevatedCardStyle(rounded);
      const pane = floatingPaneStyle(rounded);
      expect(card.borderRadius).toBe(rounded.radius.lg);
      expect(pane.borderRadius).toBe(rounded.radius.lg);
      expect(pane.borderWidth).toBe(mode === "light" ? 0 : 1);
      expect(pane.borderColor).toBe(mode === "light" ? "transparent" : rounded.lineFloat);
      if (mode === "light") {
        expect(rounded.shadowCard).not.toBe("none");
        expect(rounded.shadowFloatingPane).not.toBe("none");
        expect(card.boxShadow).toBe(rounded.shadowCard);
        expect(pane.boxShadow).toBe(rounded.shadowFloatingPane);
        expect(layers(pane.boxShadow!)).toHaveLength(2);
        expect(pane.boxShadow).toContain("0 2px 6px ");
        expect(pane.boxShadow).toContain("0 0 2px ");
      } else {
        expect(rounded.shadowCard).toBe("none");
        expect(rounded.shadowFloatingPane).toBe("none");
        expect(card.boxShadow).toBeUndefined();
        expect(pane.boxShadow).toBeUndefined();
      }
      expect(card.overflow).toBe("hidden");
      expect(pane.overflow).toBe("hidden");

      expect(elevatedCardStyle(sharp).borderRadius).toBe(0);
      expect(floatingPaneStyle(sharp).borderRadius).toBe(0);
    }
  }
});

test("Surface themes — all 8 natural themes exist and avoid harsh pure #000/#FFF canvas extremes", () => {
  expect(SURFACE_THEMES.map((s) => s.id)).toEqual([
    "forest",
    "ocean",
    "canyon",
    "stone",
    "glacier",
    "autumn",
    "twilight",
    "dune",
  ]);
  for (const theme of SURFACE_THEMES) {
    expect(theme.dark.bgBase.toLowerCase()).not.toBe("#000000");
    expect(theme.dark.textPrimary.toLowerCase()).not.toBe("#ffffff");
    expect(theme.light.bgBase.toLowerCase()).not.toBe("#ffffff");
    expect(theme.light.textPrimary.toLowerCase()).not.toBe("#000000");
  }
});
