import { expect, test } from "nsh/test";
import { LAYOUT_SPACE, SHELL_METRICS, SPACE } from "./spacing";

test("4px Spacing System — every SPACE, LAYOUT_SPACE and SHELL_METRICS token is an integer multiple of 4px", () => {
  for (const v of Object.values(SPACE)) {
    expect(Number.isInteger(v)).toBe(true);
    expect(v % 4).toBe(0);
  }
  for (const v of Object.values(LAYOUT_SPACE)) {
    expect(Number.isInteger(v)).toBe(true);
    expect(v % 4).toBe(0);
  }
  for (const v of Object.values(SHELL_METRICS)) {
    expect(Number.isInteger(v)).toBe(true);
    expect(v % 4).toBe(0);
  }
});

test("Gestalt Proximity — inner spacing is strictly smaller than outer spacing across nesting levels", () => {
  // Inline pairs < peer groups < container padding
  expect(LAYOUT_SPACE.inlineTight).toBeLessThan(LAYOUT_SPACE.inlineGroup);
  expect(LAYOUT_SPACE.inlineGroup).toBeLessThan(LAYOUT_SPACE.cardPadX);

  // Sub-item stack < sibling card stack < section stack
  expect(LAYOUT_SPACE.itemStack).toBeLessThan(LAYOUT_SPACE.cardStack);
  expect(LAYOUT_SPACE.cardStack).toBeLessThan(LAYOUT_SPACE.sectionStack);

  // Sidebar outer inset > card stack > inner sub-item stack
  expect(LAYOUT_SPACE.sidebarInset).toBeGreaterThan(LAYOUT_SPACE.cardStack);
  expect(LAYOUT_SPACE.heroCardPadY).toBeGreaterThan(LAYOUT_SPACE.inlineTight);

  // Floating right pane outer margin & scroll padding respect inner < outer hierarchy
  expect(LAYOUT_SPACE.paneScrollPad).toBeGreaterThan(LAYOUT_SPACE.paneSectionGap);
  expect(LAYOUT_SPACE.floatingPaneInsetBottom).toBe(LAYOUT_SPACE.sidebarInset);

  // Hero ANNA card is heightened to 60px in the 4px system (up from legacy 50px)
  expect(SHELL_METRICS.annaCardMinHeight).toBe(60);
  expect(SHELL_METRICS.quotaCardHeight).toBe(36);
});
