import { expect, open, test } from "nsh/test";
import { resolveThemeName } from "../i18n";
import {
  BUILTIN_TRI_ROLE_PRESETS,
  contrastRatio,
  getThemePalette,
  getTriRolePreset,
  resolveTriRolePaletteTokens,
} from "../theme/nord";
import {
  STATUS_BADGE_PILL_RADIUS,
  statusBadgeBoxStyle,
  statusBadgeTextStyle,
} from "./Badge";
import { iconButtonRadius } from "./Button";
import { AGENT_HEADER_FADE_OFFSET } from "./ChatView";
import { DARK_RAIL_QUOTA_COLORS, remainingBarColor } from "./quota";
import { segmentedThumbRadius, segmentedTrackRadius } from "./SlidingTabs";
import {
  buildSidebarSessionOrderMap,
  computeSlidingCutoutGeometry,
  GLOBAL_SESSION_ORDER_KEY,
  makeAgentSessionOrderKey,
  resolveSidebarSessionSlideDirection,
  SIDEBAR_AGENT_INDENT,
  SIDEBAR_CONTENT_AXIS_X,
  SIDEBAR_TREE_LINE_X,
} from "./LeftSidebar";
import type { Project, SubAgent } from "../client/types";

const normHex = (val: unknown): string => {
  const s = String(val ?? "").toLowerCase();
  return s.length === 9 && s.endsWith("ff") ? s.slice(0, 7) : s;
};

test("8 ANNA natural contrasting Tri-Role themes match exact spec hexes, keep bgSidebar decoupled, and expose dark structural CTA tokens", () => {
  const expected: Record<string, { name: string; nameZh: string; primary: string; secondary: string; tint: string }> = {
    forest: { name: "Forest", nameZh: "林境", primary: "#c89b2b", secondary: "#3b564d", tint: "#e3eae7" },
    ocean: { name: "Ocean", nameZh: "深海", primary: "#d96b43", secondary: "#324354", tint: "#e3e8ee" },
    canyon: { name: "Canyon", nameZh: "峡谷", primary: "#237b85", secondary: "#594238", tint: "#ede7e3" },
    stone: { name: "Stone", nameZh: "磐石", primary: "#4f83d1", secondary: "#383c42", tint: "#e9ecef" },
    glacier: { name: "Glacier", nameZh: "冰川", primary: "#e08642", secondary: "#315159", tint: "#e4eef0" },
    autumn: { name: "Autumn", nameZh: "秋枫", primary: "#489e7e", secondary: "#57363d", tint: "#efe6e8" },
    twilight: { name: "Twilight", nameZh: "暮紫", primary: "#e0b43c", secondary: "#443a59", tint: "#eae7f0" },
    dune: { name: "Dune", nameZh: "金沙", primary: "#8f72cc", secondary: "#544b34", tint: "#efece3" },
  };

  expect(BUILTIN_TRI_ROLE_PRESETS.map((p) => p.id)).toEqual(Object.keys(expected));

  for (const preset of BUILTIN_TRI_ROLE_PRESETS) {
    const spec = expected[preset.id]!;
    expect(preset.name).toBe(spec.name);
    expect(preset.nameZh).toBeUndefined();
    expect(resolveThemeName("zh", "surface", preset)).toBe(spec.nameZh);
    expect(resolveThemeName("en", "surface", preset)).toBe(spec.name);
    expect(preset.light.primary.toLowerCase()).toBe(spec.primary);
    expect(preset.light.secondary.toLowerCase()).toBe(spec.secondary);
    expect(preset.light.tint.toLowerCase()).toBe(spec.tint);

    const lightDarkRail = getThemePalette("light", "forest", "morning-gold", 6, {
      triRolePresetId: preset.id,
      sidebarRailStyle: "dark",
    });
    expect(lightDarkRail.sidebarIsDark).toBe(true);
    expect(lightDarkRail.sidebarBg.toLowerCase()).toBe(spec.secondary);
    // Content surfaces referencing `bgSidebar` must stay light-tinted, NEVER dark structural secondary
    expect(lightDarkRail.bgSidebar.toLowerCase()).not.toBe(spec.secondary);
    expect(lightDarkRail.bgBase.toLowerCase()).toBe(spec.tint);
    expect(lightDarkRail.bgTitlebar.toLowerCase()).toBe(spec.tint);
    expect(lightDarkRail.bgFloatingPane.toUpperCase()).toBe("#FFFFFF");
    expect(lightDarkRail.bgElevated.toUpperCase()).toBe("#FFFFFF");
    // Harmonious tint-derived bubble/track surface sits cleanly between Tint canvas and pure-white floating pane
    expect(lightDarkRail.bgSurface.toLowerCase()).not.toBe(spec.tint);
    expect(lightDarkRail.bgSurface.toUpperCase()).not.toBe("#FFFFFF");
    expect(lightDarkRail.accent.toLowerCase()).toBe(spec.primary);
    // Global primary/special CTA buttons use dark structural color + pure white ink
    expect(lightDarkRail.structuralActionBg.toLowerCase()).toBe(spec.secondary);
    expect(lightDarkRail.structuralActionFg.toUpperCase()).toBe("#FFFFFF");

    const lightFollowRail = getThemePalette("light", "forest", "morning-gold", 6, {
      triRolePresetId: preset.id,
      sidebarRailStyle: "light",
    });
    expect(lightFollowRail.sidebarIsDark).toBe(false);
    expect(lightFollowRail.sidebarBg.toLowerCase()).not.toBe(spec.secondary);

    const darkTokens = resolveTriRolePaletteTokens(preset, "dark", "dark");
    expect(darkTokens.sidebar.sidebarIsDark).toBe(true);
    expect(darkTokens.surface.bgBase).toBeTruthy();
    expect(darkTokens.accent.accent.toLowerCase()).toBe(preset.dark.primary.toLowerCase());
    // Light/Dark split strategy: dark mode tabs & primary CTAs use theme Accent + auto high-contrast dark ink (#111816)
    expect(darkTokens.sidebar.structuralActionBg.toLowerCase()).toBe(preset.dark.primary.toLowerCase());
    expect(darkTokens.sidebar.structuralActionFg.toUpperCase()).toBe("#111816");
  }

  // Dark mode custom accent override also drives structuralActionBg & auto-contrast fg
  const darkCustomOverride = getThemePalette("dark", "forest", "twilight-violet", 6, {
    triRolePresetId: "forest",
    sidebarRailStyle: "dark",
    useCustomAccentOverride: true,
  });
  expect(darkCustomOverride.structuralActionBg.toLowerCase()).toBe(darkCustomOverride.accent.toLowerCase());
  expect(["#111816", "#FFFFFF"]).toContain(darkCustomOverride.structuralActionFg.toUpperCase());

  // Legacy preset IDs migrate smoothly without throwing
  expect(getTriRolePreset("evergreen")?.id).toBe("forest");
  expect(getTriRolePreset("fjord")?.id).toBe("ocean");
  expect(getTriRolePreset("sienna")?.id).toBe("canyon");
  expect(getTriRolePreset("onyx")?.id).toBe("stone");
  expect(getTriRolePreset("cove")?.id).toBe("glacier");
  expect(getTriRolePreset(null)).toBeUndefined();
});

test("UI E2E: Unified Appearance Studio (single PREVIEW, 8-theme grid, 16-color horizontal rainbow Accent rail) & pure-white light Composer", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // 1. Default theme is Stone (磐石) light mode
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");

  expect(app.layout("id:settings-theme-studio")).not.toBeNull();
  expect(app.layout("id:settings-theme-live-preview")).not.toBeNull();
  // Duplicate second preview box is removed
  expect(app.layout("id:settings-surface-live-preview")).toBeNull();
  // P2-1: Theme grid defaults to showing only the active row + "展开全部主题" toggle
  expect(app.layout("id:settings-themes-expand-btn")).not.toBeNull();
  expect(app.layout("id:settings-preset-stone")).not.toBeNull();
  expect(app.layout("id:settings-preset-ocean")).toBeNull();
  await app.press("id:settings-themes-expand-btn");

  const appearanceTexts = app.texts().join("\n");
  expect(appearanceTexts).toContain("PREVIEW · Built from the live tokens");
  // All 8 ANNA natural themes rendered cleanly in unified 3-column grid (zero Nord/Catppuccin/Rose Pine)
  for (const label of ["林境", "深海", "峡谷", "磐石", "冰川", "秋枫", "暮紫", "金沙"]) {
    expect(appearanceTexts).toContain(label);
  }
  expect(app.layout("id:settings-surface-nord")).toBeNull();
  expect(app.layout("id:settings-surface-catppuccin")).toBeNull();
  expect(app.layout("id:settings-surface-rose-pine")).toBeNull();
  expect(app.accessibility("id:settings-preset-stone")?.selected).toBe(true);

  // 3-column equal-width rounded-rect theme grid (Forest, Ocean, Canyon on row 1; Stone on row 2)
  // Strictly stays inside settings-theme-studio right edge (zero col-3 clipping)
  const studioBox = app.layout("id:settings-theme-studio")!;
  const card0 = app.layout("id:settings-preset-forest")!;
  const card1 = app.layout("id:settings-preset-ocean")!;
  const card2 = app.layout("id:settings-preset-canyon")!;
  const card3 = app.layout("id:settings-preset-stone")!;
  const card5 = app.layout("id:settings-preset-autumn")!;
  const card7 = app.layout("id:settings-preset-dune")!;
  expect(Math.abs(card0.y - card1.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(card1.y - card2.y)).toBeLessThanOrEqual(1);
  expect(card3.y).toBeGreaterThan(card0.y + card0.height - 1);
  expect(Math.abs(card0.width - card1.width)).toBeLessThanOrEqual(2);
  expect(Math.abs(card1.width - card2.width)).toBeLessThanOrEqual(2);
  for (const colCard of [card2, card5, card7]) {
    expect(colCard.x + colCard.width).toBeLessThanOrEqual(studioBox.x + studioBox.width + 1);
  }

  // Dual color block order: Large block = structural main color (#3b564d), Small block = accent (#c89b2b)
  await app.press("id:settings-mode-light");
  expect(normHex(app.viewStyle("id:settings-theme-swatch-main-forest")?.backgroundColor)).toBe("#3b564d");
  expect(normHex(app.viewStyle("id:settings-theme-swatch-accent-forest")?.backgroundColor)).toBe("#c89b2b");
  expect(normHex(app.viewStyle("id:settings-theme-swatch-main-ocean")?.backgroundColor)).toBe("#324354");
  expect(normHex(app.viewStyle("id:settings-theme-swatch-accent-ocean")?.backgroundColor)).toBe("#d96b43");
  await app.press("id:settings-mode-dark");

  // Corner radius live tracking updates PREVIEW badge (12px -> 8px) and card geometry
  expect(app.texts().join("\n")).toContain("PREVIEW · Built from the live tokens · 磐石 · 12px");
  await app.clear("id:settings-corner-radius-input");
  await app.type("id:settings-corner-radius-input", "8");
  await app.submit("id:settings-corner-radius-input");
  expect(app.texts().join("\n")).toContain("8px");

  // Switch to light mode with Forest active
  await app.press("id:settings-mode-light");
  await app.press("id:settings-preset-forest");
  expect(app.accessibility("id:settings-preset-forest")?.selected).toBe(true);
  expect(app.accessibility("id:settings-rail-dark")?.selected).toBe(true);

  const railForest = normHex(app.viewStyle("id:settings-theme-preview-rail")?.backgroundColor);
  const sidebarForest = normHex(app.viewStyle("id:left-sidebar-v2")?.backgroundColor);
  const canvasForest = normHex(app.viewStyle("id:settings-theme-preview-canvas")?.backgroundColor);
  const previewCardForest = normHex(app.viewStyle("id:settings-theme-preview-card")?.backgroundColor);
  expect(railForest).toBe("#3b564d");
  expect(sidebarForest).toBe("#3b564d");
  expect(canvasForest).toBe("#e3eae7");
  expect(previewCardForest).toBe("#ffffff");

  // Light-mode LeftSidebar casts a 6px 3-stop right-edge micro-shadow with a vertically feathered cutout mask
  const cutoutBackdrop = app.layout("id:sidebar-active-cutout-backdrop");
  const rightEdgeShadow = app.layout("id:sidebar-right-edge-shadow");
  const cutoutShadowMask = app.layout("id:sidebar-active-cutout-shadow-mask");
  const cutoutShadowMaskTop = app.layout("id:sidebar-active-cutout-shadow-mask-top");
  const cutoutShadowMaskBottom = app.layout("id:sidebar-active-cutout-shadow-mask-bottom");
  expect(rightEdgeShadow?.width).toBe(6);
  expect(cutoutShadowMask?.width).toBe(6);
  expect(cutoutShadowMaskTop?.height).toBe(12);
  expect(cutoutShadowMaskBottom?.height).toBe(12);
  // Mask extends 8px past both 14px concave arcs (total +44px over backdrop body height) for soft feathering
  expect(cutoutShadowMask!.height).toBeGreaterThanOrEqual(cutoutBackdrop!.height + 44 - 1);
  expect(normHex(app.viewStyle("id:sidebar-active-cutout-shadow-mask-core")?.backgroundColor)).toBe("#e3eae7");

  // Tabs & SegmentedControls follow global cornerRadius (rounded-rect, NOT 999 full-pill)
  const pal0 = getThemePalette("light", "forest", "morning-gold", 0, { triRolePresetId: "forest" });
  const pal6 = getThemePalette("light", "forest", "morning-gold", 6, { triRolePresetId: "forest" });
  const pal12 = getThemePalette("light", "forest", "morning-gold", 12, { triRolePresetId: "forest" });
  expect(segmentedTrackRadius(pal0)).toBe(0);
  expect(segmentedThumbRadius(pal0)).toBe(0);
  expect(iconButtonRadius(pal0)).toBe(0);
  expect(segmentedTrackRadius(pal6)).toBe(6);
  expect(segmentedThumbRadius(pal6)).toBe(5);
  expect(iconButtonRadius(pal6)).toBe(6);
  expect(segmentedTrackRadius(pal12)).toBe(12);
  expect(segmentedThumbRadius(pal12)).toBe(11);
  expect(iconButtonRadius(pal12)).toBe(12);
  expect(app.layout("id:settings-tabs-track")).not.toBeNull();
  expect(app.layout("id:settings-seg-theme-mode")).not.toBeNull();

  // Dark rail quota progress bars (mini bar + expanded popover bars) use high-contrast luminous fills
  const darkMiniFill =
    app.viewStyle("id:sidebar-quota-mini-fill-5h")?.backgroundColor ??
    app.viewStyle("id:sidebar-quota-mini-fill-fallback")?.backgroundColor;
  expect(normHex(darkMiniFill)).toBe(DARK_RAIL_QUOTA_COLORS.green.toLowerCase());
  await app.press("id:sidebar-quota-bar");
  await app.waitFor("id:sidebar-quota-popover");
  const darkExpandedFill =
    app.viewStyle("id:quota-pool-claude-5h-bar-fill")?.backgroundColor ??
    app.viewStyle("id:quota-pool-codex-5h-bar-fill")?.backgroundColor;
  if (darkExpandedFill) {
    expect(normHex(darkExpandedFill)).toBe(DARK_RAIL_QUOTA_COLORS.green.toLowerCase());
  }
  await app.press("id:sidebar-quota-bar");
  await app.waitUntil(() => app.layout("id:sidebar-quota-popover") === null);
  expect(
    remainingBarColor(80, pal6, { onDarkRail: true }),
  ).toBe(DARK_RAIL_QUOTA_COLORS.green);
  expect(
    remainingBarColor(35, pal6, { onDarkRail: true }),
  ).toBe(DARK_RAIL_QUOTA_COLORS.amber);
  expect(
    remainingBarColor(10, pal6, { onDarkRail: true }),
  ).toBe(DARK_RAIL_QUOTA_COLORS.red);

  // Switch to light rail -> quota mini bar switches back to deep saturated light-mode green (#2d7a56)
  await app.press("id:settings-rail-light");
  const lightMiniFill =
    app.viewStyle("id:sidebar-quota-mini-fill-5h")?.backgroundColor ??
    app.viewStyle("id:sidebar-quota-mini-fill-fallback")?.backgroundColor;
  expect(normHex(lightMiniFill)).toBe("#2d7a56");
  await app.press("id:settings-rail-dark");

  // Composer in Forest light mode MUST be pure white floating card (#ffffff), NEVER dark forest (#3b564d)
  const composerStyle = app.viewStyle("id:anna-composer-panel");
  expect(normHex(composerStyle?.backgroundColor)).toBe("#ffffff");

  // Accent linkage: Theme Default Accent is pinned first and selected by default; picking a rainbow swatch overrides it; clicking Theme Default restores it
  expect(app.layout("id:settings-accent-theme-default")).not.toBeNull();
  expect(app.layout("id:settings-accent-scroll-rail")).not.toBeNull();
  expect(app.layout("id:settings-accent-group-seg")).toBeNull();
  expect(app.accessibility("id:settings-accent-theme-default")?.selected).toBe(true);
  const defaultBar = app.layout("id:settings-accent-bar-theme-default")!;
  const mapleBar = app.layout("id:settings-accent-bar-maple-red")!;
  expect(defaultBar.x).toBeLessThan(mapleBar.x);

  await app.press("id:settings-accent-maple-red");
  expect(app.accessibility("id:settings-accent-theme-default")?.selected).toBe(false);
  expect(app.accessibility("id:settings-accent-maple-red")?.selected).toBe(true);

  await app.press("id:settings-accent-theme-default");
  expect(app.accessibility("id:settings-accent-theme-default")?.selected).toBe(true);

  // Switch to Ocean -> preview & sidebar sync instantly; toggle Left Rail -> follows light tint
  await app.press("id:settings-preset-ocean");
  expect(normHex(app.viewStyle("id:left-sidebar-v2")?.backgroundColor)).toBe("#324354");
  await app.press("id:settings-rail-light");
  expect(normHex(app.viewStyle("id:left-sidebar-v2")?.backgroundColor)).not.toBe("#324354");
});

test("UI E2E: Flush right-edge Agent cutout, global dark-structural CTA buttons, Antigravity display name, and LazyCollapsible first-open reveal", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // 1. CenterStage top fade aligns horizontally with left ANNA card top edge (12px) in global ANNA view
  const annaCard = app.layout("id:sidebar-card-anna");
  const topFade = app.layout("id:chat-scroll-top-fade");
  const stageHeader = app.layout("id:stage-header-bar");
  expect(annaCard && topFade && stageHeader).toBeTruthy();
  if (annaCard && topFade) {
    expect(Math.abs(topFade.y - annaCard.y)).toBeLessThanOrEqual(1);
  }

  // 1b. Non-ANNA Agent/Worker view shifts top fade to strictly 4px below the 44px breadcrumb Header
  await app.press("id:subagent-d-1");
  const agentTopFade = app.layout("id:chat-scroll-top-fade");
  expect(agentTopFade).not.toBeNull();
  if (agentTopFade && stageHeader) {
    expect(Math.abs(agentTopFade.y - (stageHeader.y + stageHeader.height + 4))).toBeLessThanOrEqual(1);
    expect(AGENT_HEADER_FADE_OFFSET).toBe(36);
  }
  await app.press("id:sidebar-card-anna");

  // 2. Content-to-Content vertical axis (no redundant `项目` heading; Project row icons align strictly to `ANNA` Logo / `TALK TO ME.`
  //    while `ANNA` highlight cutout expands outward to the left; 1px tree guide sits centered under project icon;
  //    indented Agent rows & shared sliding cutout align to `SIDEBAR_CONTENT_AXIS_X + SIDEBAR_AGENT_INDENT`)
  const sidebarBox = app.layout("id:left-sidebar-v2")!;
  const annaWordmarkBox = app.layout("id:sidebar-anna-wordmark")!;
  const projHeaderBox = app.layout("id:sidebar-project-collapse-proj-app-core")!;
  const treeLineBox = app.layout("id:sidebar-project-tree-line-proj-app-core")!;
  const annaLeft = Math.round(annaCard!.x - sidebarBox.x);
  const contentAxisX = Math.round(annaWordmarkBox.x - sidebarBox.x);
  expect(contentAxisX).toBe(SIDEBAR_CONTENT_AXIS_X);
  expect(annaCard!.x).toBeLessThan(annaWordmarkBox.x);
  expect(app.layout("id:sidebar-projects-flat-header")).toBeNull();
  expect(app.layout("id:sidebar-projects-heading-text")).toBeNull();
  expect(Math.abs(projHeaderBox.x - annaWordmarkBox.x)).toBeLessThanOrEqual(1);
  expect(treeLineBox).not.toBeNull();
  expect(treeLineBox.width).toBe(1);
  expect(Math.abs(treeLineBox.x - (annaWordmarkBox.x + SIDEBAR_TREE_LINE_X))).toBeLessThanOrEqual(1);

  const cutoutAtAnna = app.accessibility("id:sidebar-active-cutout-backdrop")?.value ?? "";
  expect(cutoutAtAnna).toBe(
    `visible:${Math.round(annaCard!.y - sidebarBox.y)}:${Math.round(annaCard!.height)}:${annaLeft}:1:1`,
  );

  await app.press("id:subagent-d-1");
  // 2b. Unselected ANNA card dims ΛNИΛ at rest and brightens ΛNИΛ + TALK TO ME. together on hover;
  //     right-side Briefing & '+' icons stay softly translucent at rest and brighten individually on hover (borderless).
  const wordmarkIdleOpacity = Number(app.viewStyle("id:sidebar-anna-wordmark-wrap")?.opacity ?? 1);
  const briefingIdleOpacity = Number(app.viewStyle("id:sidebar-anna-briefing-toggle")?.opacity ?? 1);
  const plusIdleOpacity = Number(app.viewStyle("id:sidebar-new-project")?.opacity ?? 1);
  expect(wordmarkIdleOpacity).toBeLessThan(0.9);
  expect(briefingIdleOpacity).toBeLessThan(0.9);
  expect(plusIdleOpacity).toBeLessThan(0.9);

  await app.hover("id:sidebar-anna-wordmark");
  expect(Number(app.viewStyle("id:sidebar-anna-wordmark-wrap")?.opacity ?? 0)).toBe(1);
  expect(Number(app.viewStyle("id:sidebar-anna-briefing-toggle")?.opacity ?? 1)).toBeLessThan(0.9);
  expect(Number(app.viewStyle("id:sidebar-new-project")?.opacity ?? 1)).toBeLessThan(0.9);

  await app.hover("id:sidebar-anna-briefing-toggle");
  expect(Number(app.viewStyle("id:sidebar-anna-briefing-toggle")?.opacity ?? 0)).toBe(1);
  expect(Number(app.viewStyle("id:sidebar-new-project")?.opacity ?? 1)).toBeLessThan(0.9);

  await app.hover("id:sidebar-new-project");
  expect(Number(app.viewStyle("id:sidebar-new-project")?.opacity ?? 0)).toBe(1);
  expect(Number(app.viewStyle("id:sidebar-anna-briefing-toggle")?.opacity ?? 1)).toBeLessThan(0.9);

  // Move mouse off ANNA card to confirm unselected dim restores
  await app.hover("id:subagent-d-1");
  expect(Number(app.viewStyle("id:sidebar-anna-wordmark-wrap")?.opacity ?? 1)).toBeLessThan(0.9);
  expect(Number(app.viewStyle("id:sidebar-new-project")?.opacity ?? 1)).toBeLessThan(0.9);

  const agentBox = app.layout("id:subagent-d-1")!;
  const cutoutBox = app.layout("id:sidebar-active-cutout-backdrop")!;
  const topArc = app.layout("id:sidebar-active-cutout-top")!;
  const bottomArc = app.layout("id:sidebar-active-cutout-bottom")!;
  const agentLeft = Math.round(agentBox.x - sidebarBox.x);
  expect(agentLeft).toBe(SIDEBAR_CONTENT_AXIS_X + SIDEBAR_AGENT_INDENT);
  expect(Math.abs(cutoutBox.x - agentBox.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(agentBox.x + agentBox.width - (sidebarBox.x + sidebarBox.width))).toBeLessThanOrEqual(1);
  expect(Math.abs(cutoutBox.x + cutoutBox.width - (sidebarBox.x + sidebarBox.width))).toBeLessThanOrEqual(1);
  expect(topArc).not.toBeNull();
  expect(bottomArc).not.toBeNull();
  // 1px inward overlap between concave SVG arcs and cutout backdrop prevents 125%/150% DPI subpixel seams
  expect(topArc.y + topArc.height).toBe(cutoutBox.y + 1);
  expect(bottomArc.y).toBe(cutoutBox.y + cutoutBox.height - 1);
  expect(Math.abs(topArc.x + topArc.width - (sidebarBox.x + sidebarBox.width))).toBeLessThanOrEqual(1);
  expect(Math.abs(bottomArc.x + bottomArc.width - (sidebarBox.x + sidebarBox.width))).toBeLessThanOrEqual(1);
  const cutoutAtAgent = app.accessibility("id:sidebar-active-cutout-backdrop")?.value ?? "";
  expect(cutoutAtAgent).toBe(
    `visible:${Math.round(agentBox.y - sidebarBox.y)}:${Math.round(agentBox.height)}:${agentLeft}:1:1`,
  );

  // Rows carry zero static background fills & ANNA card stays borderless
  const annaStyleUnselected = app.viewStyle("id:sidebar-card-anna") as Record<string, unknown> | null;
  const agentStyleSelected = app.viewStyle("id:subagent-d-1") as Record<string, unknown> | null;
  expect(annaStyleUnselected?.borderWidth ?? 0).toBe(0);
  expect(annaStyleUnselected?.backgroundColor).toBeUndefined();
  expect(agentStyleSelected?.backgroundColor).toBeUndefined();

  // 3. Quota capsule displays clean "Antigravity" (no "(agy)" suffix), stays open on inside clicks, and collapses smoothly on outside clicks
  await app.press("id:sidebar-quota-bar");
  await app.waitFor("id:sidebar-quota-popover");
  const quotaTexts = app.texts().join("\n");
  expect(quotaTexts).toContain("Antigravity");
  expect(quotaTexts).not.toContain("Antigravity (agy)");
  // Clicking inside the expanded quota capsule (Refresh button) must NOT collapse it
  await app.press("id:quota-refresh-btn");
  expect(app.layout("id:sidebar-quota-popover")).not.toBeNull();
  // Clicking outside on an interactive control (ANNA card) smoothly collapses the quota capsule
  await app.press("id:sidebar-card-anna");
  await app.waitUntil(() => app.layout("id:sidebar-quota-popover") === null);
  // Re-open & click outside on right-pane Briefing filter chip also smoothly collapses
  await app.press("id:sidebar-quota-bar");
  await app.waitFor("id:sidebar-quota-popover");
  await app.press("id:briefing-v2-filter-all");
  await app.waitUntil(() => app.layout("id:sidebar-quota-popover") === null);

  // 4. Switch to Forest light mode and verify circular Back-to-Briefing button + global primary/special buttons
  await app.press("id:topbar-settings-btn");
  const backBtnBox = app.layout("id:right-back-overview-btn")!;
  expect(backBtnBox).not.toBeNull();
  expect(backBtnBox.width).toBe(28);
  expect(backBtnBox.height).toBe(28);
  expect(app.accessibility("id:right-back-overview-btn")?.label).toBeTruthy();
  expect(app.texts()).not.toContain("返回简报");
  await app.press("id:settings-tab-guardrails");
  await app.press("id:settings-mode-light");
  if (app.layout("id:settings-preset-forest") === null) {
    await app.press("id:settings-themes-expand-btn");
  }
  await app.press("id:settings-preset-forest");

  // Settings -> MCP "+ 新建 MCP" button uses dark structural fill (#3b564d)
  await app.press("id:settings-tab-mcp");
  expect(normHex(app.viewStyle("id:mcp-open-add-btn")?.backgroundColor)).toBe("#3b564d");

  // Settings -> Plugins "+ 安装插件" button uses dark structural fill (#3b564d) + zero overflow + no duplicate banner
  await app.press("id:settings-tab-plugins");
  expect(normHex(app.viewStyle("id:settings-plugins-install")?.backgroundColor)).toBe("#3b564d");
  const pluginsCard = app.layout("id:settings-plugins-tab");
  const installBtn = app.layout("id:settings-plugins-install");
  const installHint = app.layout("id:settings-plugins-install-hint");
  expect(app.layout("id:settings-plugins-dropzone")).toBeNull();
  expect(app.layout("id:settings-plugins-assoc-btn")).toBeNull();
  expect(pluginsCard && installBtn && installHint).toBeTruthy();
  if (pluginsCard && installBtn && installHint) {
    expect(installBtn.x + installBtn.width).toBeLessThanOrEqual(pluginsCard.x + pluginsCard.width + 1);
    expect(installHint.x + installHint.width).toBeLessThanOrEqual(pluginsCard.x + pluginsCard.width + 1);
  }
  expect(app.texts().join("\n")).not.toContain("更新完成:");

  // Settings top bar no longer mounts the standalone Skills tab (delegated to SkillBro via host.skills bridge)
  expect(app.layout("id:settings-tab-skills")).toBeNull();

  // Settings -> FastSH "一键安装" uses dark structural fill (#3b564d) and status badge renders cleanly
  await app.press("id:settings-tab-fastsh");
  expect(app.layout("id:fastsh-status-badge")).not.toBeNull();
  if (app.layout("id:fastsh-install-btn")) {
    expect(normHex(app.viewStyle("id:fastsh-install-btn")?.backgroundColor)).toBe("#3b564d");
  }

  // AuditPane: filter slicers match Briefing V2 1:1 (pure white #ffffff active fill, transparent idle)
  // AND Audit/Settings/Calendar/SegmentedControl active tabs use theme dark structural fill (#3b564d)
  await app.press("id:topbar-audit-btn");
  expect(app.viewStyle("id:audit-filter-scope-anna")?.backgroundColor).toBeUndefined();
  expect(normHex(app.viewStyle("id:audit-filter-scope-all")?.backgroundColor)).toBe("#ffffff");
  expect(app.viewStyle("id:audit-filter-kind-tool")?.backgroundColor).toBeUndefined();
  expect(normHex(app.viewStyle("id:audit-filter-kind-all")?.backgroundColor)).toBe("#ffffff");
  expect(normHex(app.viewStyle("id:audit-tab-audit")?.backgroundColor)).toBe("#3b564d");
  expect(app.layout("id:audit-tabs-track")).not.toBeNull();

  // Calendar: 月/周/日 & 日程/收藏 segmented switches use unified dark structural fill (#3b564d)
  await app.press("id:topbar-calendar-btn");
  expect(normHex(app.viewStyle("id:cal-view-month")?.backgroundColor)).toBe("#3b564d");
  expect(app.layout("id:calendar-view-switch")).not.toBeNull();
  expect(normHex(app.viewStyle("id:calendar-section-schedule")?.backgroundColor)).toBe("#3b564d");

  await app.press("id:topbar-settings-btn");

  // Settings -> Providers LazyCollapsible: 0 hidden child nodes before first click, expands cleanly on first click
  await app.press("id:settings-tab-providers");
  expect(app.layout("id:provider-card-body-claude")).toBeNull();
  await app.press("id:provider-card-toggle-claude");
  expect(app.layout("id:provider-card-body-claude")).not.toBeNull();

  // Back to Briefing: Pending Decision CTA uses dark structural fill (#3b564d) in light mode
  await app.press("id:right-back-overview-btn");
  const resolveBtn = app.viewStyle("id:overview-jump-decision-DC-01");
  expect(normHex(resolveBtn?.backgroundColor)).toBe("#3b564d");

  // Dark mode split strategy: switch Forest to dark mode -> Tabs & Primary CTAs switch to Morning Gold Accent (#d9ae3e)
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");
  await app.press("id:settings-mode-dark");
  expect(normHex(app.viewStyle("id:settings-mode-dark")?.backgroundColor)).toBe("#d9ae3e");
  await app.press("id:settings-tab-mcp");
  expect(normHex(app.viewStyle("id:mcp-open-add-btn")?.backgroundColor)).toBe("#d9ae3e");
});

test("LazyCollapsible animated clock: first click enters measuring -> opening -> open smoothly (zero hard cut) & 0 hidden nodes when collapsed", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    reducedMotion: false,
    clock: {},
  });

  // Navigate to Settings -> Providers (provider cards are collapsed by default)
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-providers");
  await app.clock!.runFor(350);

  // Before first click: 0 hidden child nodes mounted (neither outer MeasuredReveal nor body)
  expect(app.layout("id:provider-card-reveal-claude")).toBeNull();
  expect(app.layout("id:provider-card-body-claude")).toBeNull();

  // Pause clock so we can observe Frame 0 -> Frame 1 -> settle of the VERY FIRST expand click
  app.clock!.pause();
  await app.press("id:provider-card-toggle-claude");

  // Frame 0 MUST hold at height 0 (clipped measuring slot, NOT hard-cut open to 331px on click frame!)
  expect(app.accessibility("id:provider-card-toggle-claude")?.expanded).toBe(true);
  expect(app.layout("id:provider-card-reveal-claude")).toBeNull();
  expect(app.layout("id:provider-card-body-claude")).toBeNull();

  // Frame 1 (+16ms): pre-measure completes -> triggers native GPUI animateLayout (`phase === "opening"`)
  await app.clock!.runFor(16);
  expect(app.accessibility("id:provider-card-reveal-claude")?.value).toBe("opening");
  const openingReveal = app.layout("id:provider-card-reveal-claude")!;
  expect(openingReveal).not.toBeNull();
  expect(openingReveal.height).toBeGreaterThan(40);

  // Mid-glide (+16ms..+160ms): ZERO JS commits while native GPUI spring glides 0 -> H
  const midBefore = app.workCounts();
  await app.clock!.runFor(144);
  const midAfter = app.workCounts();
  expect(midAfter.commits - midBefore.commits).toBe(0);

  // After settle (+320ms total): settles cleanly to `open`
  await app.clock!.runFor(200);
  expect(app.accessibility("id:provider-card-reveal-claude")?.value).toBe("open");

  // Close -> smoothly collapses (`closing`) and unmounts body cleanly after settle (0 idle hidden nodes)
  await app.press("id:provider-card-toggle-claude");
  await app.clock!.runFor(320);
  expect(app.layout("id:provider-card-body-claude")).toBeNull();

  // LeftSidebar `N 个空闲待命` standby workers also uses LazyCollapsible: 0 hidden nodes when folded, smooth reveal on first click, and cutout aligns cleanly onto standby worker w-1
  expect(app.layout("id:subagent-w-1")).toBeNull();
  await app.press("id:sidebar-project-standby-toggle-proj-app-core");
  // Frame 0 holds at measuring (height 0 clip slot); +16ms starts native GPUI opening glide
  expect(app.layout("id:subagent-w-1")).toBeNull();
  await app.clock!.runFor(16);
  expect(app.accessibility("id:sidebar-project-standby-reveal-proj-app-core")?.value).toBe("opening");
  await app.clock!.runFor(300);
  expect(app.accessibility("id:sidebar-project-standby-reveal-proj-app-core")?.value).toBe("open");
  const w1Box = app.layout("id:subagent-w-1")!;
  const sidebarBox = app.layout("id:left-sidebar-v2")!;
  expect(w1Box).not.toBeNull();
  await app.press("id:subagent-w-1");
  await app.clock!.runFor(260);
  const cutoutAtW1 = app.accessibility("id:sidebar-active-cutout-backdrop")?.value ?? "";
  expect(cutoutAtW1).toBe(
    `visible:${Math.round(w1Box.y - sidebarBox.y)}:${Math.round(w1Box.height)}:${Math.round(w1Box.x - sidebarBox.x)}:1:1`,
  );
  app.clock!.resume();
});

test("Shared Sliding Cutout: pure boundary clamping, scroll fade, cornerRadius=0, and animated ANNA <-> Agent <-> Agent glide with 0 mid-glide commits", async () => {
  // 1. Pure geometry checks: ANNA, Agent inside viewport, Agent partially clipped, Agent fully outside, sharp corners
  const annaG = computeSlidingCutoutGeometry({
    kind: "anna",
    rawTop: 12,
    rawHeight: 60,
    scrollTop: 140,
    scrollBottom: 780,
    hasRadius: true,
  });
  expect(annaG).toEqual({
    visible: true,
    top: 12,
    height: 60,
    opacity: 1,
    showTopArc: true,
    showBottomArc: true,
  });

  const agentInside = computeSlidingCutoutGeometry({
    kind: "agent",
    rawTop: 220,
    rawHeight: 48,
    scrollTop: 140,
    scrollBottom: 780,
    hasRadius: true,
  });
  expect(agentInside).toEqual({
    visible: true,
    top: 220,
    height: 48,
    opacity: 1,
    showTopArc: true,
    showBottomArc: true,
  });

  const agentPartialTop = computeSlidingCutoutGeometry({
    kind: "agent",
    rawTop: 120,
    rawHeight: 48,
    scrollTop: 140,
    scrollBottom: 780,
    hasRadius: true,
  });
  expect(agentPartialTop.visible).toBe(true);
  expect(agentPartialTop.top).toBe(140);
  expect(agentPartialTop.height).toBe(28);
  expect(agentPartialTop.opacity).toBeGreaterThan(0);
  expect(agentPartialTop.opacity).toBeLessThan(1);
  expect(agentPartialTop.showTopArc).toBe(false);
  expect(agentPartialTop.showBottomArc).toBe(true);

  const agentOutsideBottom = computeSlidingCutoutGeometry({
    kind: "agent",
    rawTop: 790,
    rawHeight: 48,
    scrollTop: 140,
    scrollBottom: 780,
    hasRadius: true,
  });
  expect(agentOutsideBottom.visible).toBe(false);
  expect(agentOutsideBottom.opacity).toBe(0);
  expect(agentOutsideBottom.showTopArc).toBe(false);
  expect(agentOutsideBottom.showBottomArc).toBe(false);

  // C-151: even when global cornerRadius=0 (hasRadius=false), outer concave 14px arcs remain visible
  const sharp = computeSlidingCutoutGeometry({
    kind: "agent",
    rawTop: 220,
    rawHeight: 48,
    scrollTop: 140,
    scrollBottom: 780,
    hasRadius: false,
  });
  expect(sharp.showTopArc).toBe(true);
  expect(sharp.showBottomArc).toBe(true);

  const sharpAnna = computeSlidingCutoutGeometry({
    kind: "anna",
    rawTop: 12,
    rawHeight: 60,
    scrollTop: 140,
    scrollBottom: 780,
    hasRadius: false,
  });
  expect(sharpAnna.showTopArc).toBe(true);
  expect(sharpAnna.showBottomArc).toBe(true);

  // 2. Animated clock E2E: ANNA -> Agent d-1 -> Agent r-1 -> rapid back to ANNA with 0 mid-glide JS commits
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    reducedMotion: false,
    clock: {},
  });
  await app.clock!.runFor(100);

  const sidebarBox = app.layout("id:left-sidebar-v2")!;
  const annaBox = app.layout("id:sidebar-card-anna")!;
  const d1Box = app.layout("id:subagent-d-1")!;
  const r1Box = app.layout("id:subagent-r-1")!;

  const annaLeft = Math.round(annaBox.x - sidebarBox.x);
  const agentLeft = Math.round(d1Box.x - sidebarBox.x);
  expect(agentLeft).toBe(SIDEBAR_CONTENT_AXIS_X + SIDEBAR_AGENT_INDENT);

  expect(app.accessibility("id:sidebar-active-cutout-backdrop")?.value).toBe(
    `visible:${Math.round(annaBox.y - sidebarBox.y)}:${Math.round(annaBox.height)}:${annaLeft}:1:1`,
  );

  // Switch ANNA -> d-1 and verify 0 mid-glide JS commits during the 220ms native createMotion glide
  app.clock!.pause();
  await app.press("id:subagent-d-1");
  expect(app.accessibility("id:sidebar-active-cutout-backdrop")?.value).toBe(
    `visible:${Math.round(d1Box.y - sidebarBox.y)}:${Math.round(d1Box.height)}:${agentLeft}:1:1`,
  );
  await app.clock!.runFor(24);
  const g0 = app.workCounts();
  await app.clock!.runFor(160);
  const g1 = app.workCounts();
  expect(g1.commits - g0.commits).toBe(0);

  // Rapid mid-glide redirect to r-1 then back to ANNA settles cleanly without flicker
  await app.press("id:subagent-r-1");
  expect(app.accessibility("id:sidebar-active-cutout-backdrop")?.value).toBe(
    `visible:${Math.round(r1Box.y - sidebarBox.y)}:${Math.round(r1Box.height)}:${agentLeft}:1:1`,
  );
  await app.clock!.runFor(48);
  await app.press("id:sidebar-card-anna");
  await app.clock!.runFor(260);
  expect(app.accessibility("id:sidebar-active-cutout-backdrop")?.value).toBe(
    `visible:${Math.round(annaBox.y - sidebarBox.y)}:${Math.round(annaBox.height)}:${annaLeft}:1:1`,
  );

  // Collapsing the project of an active Agent hides the cutout cleanly instead of floating over unrelated rows
  await app.press("id:subagent-d-1");
  await app.clock!.runFor(260);
  expect(app.accessibility("id:sidebar-active-cutout-backdrop")?.value?.startsWith("visible:")).toBe(true);
  await app.press("id:sidebar-project-collapse-proj-app-core");
  await app.clock!.runFor(260);
  expect(app.accessibility("id:sidebar-active-cutout-backdrop")?.value?.startsWith("hidden:")).toBe(true);
  // C-151: Setting cornerRadius=0 preserves both outer concave 14px arcs (:1:1) on ANNA and active Agent
  await app.press("id:sidebar-project-collapse-proj-app-core");
  await app.press("id:sidebar-card-anna");
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");
  await app.clear("id:settings-corner-radius-input");
  await app.type("id:settings-corner-radius-input", "0");
  await app.submit("id:settings-corner-radius-input");
  await app.clock!.runFor(100);
  expect(app.value("id:settings-corner-radius-input")).toBe("0px");
  expect(app.accessibility("id:sidebar-active-cutout-backdrop")?.value?.endsWith(":1:1")).toBe(true);
  await app.press("id:subagent-d-1");
  await app.clock!.runFor(260);
  expect(app.accessibility("id:sidebar-active-cutout-backdrop")?.value?.endsWith(":1:1")).toBe(true);
  app.clock!.resume();
});

test("Unified full-pill StatusBadge tokens (radius 999, borderless neutral default & semantic tones) and exact cutout left-radius tracking", () => {
  const palLight = getThemePalette("light", "nord", "frost", 6);
  const palDark = getThemePalette("dark", "nord", "frost", 8);

  const neutralBox = statusBadgeBoxStyle(palLight, "neutral", { compact: true });
  const neutralText = statusBadgeTextStyle(palLight, "neutral", { compact: true });
  expect(neutralBox.borderRadius).toBe(STATUS_BADGE_PILL_RADIUS);
  expect(STATUS_BADGE_PILL_RADIUS).toBe(999);
  expect(neutralBox.borderWidth).toBe(0);
  expect(neutralText.color).toBe(palLight.textSecondary);

  const successBox = statusBadgeBoxStyle(palDark, "success", { compact: true });
  const warnBox = statusBadgeBoxStyle(palDark, "warn", { compact: true });
  const dangerBox = statusBadgeBoxStyle(palDark, "danger", { compact: true });
  expect(successBox.borderRadius).toBe(999);
  expect(successBox.backgroundColor).toBe(palDark.greenTint);
  expect(warnBox.borderRadius).toBe(999);
  expect(warnBox.backgroundColor).toBe(palDark.amberTint);
  expect(dangerBox.borderRadius).toBe(999);
  expect(dangerBox.backgroundColor).toBe(palDark.redTint);

  // Corner radius 0 / 6 / 8 strictly maps to palette.cornerRadius (no 14px minimum clamp)
  expect(getThemePalette("light", "nord", "frost", 0).cornerRadius).toBe(0);
  expect(palLight.cornerRadius).toBe(6);
  expect(palDark.cornerRadius).toBe(8);
});

test("Unified session horizontal slide: LeftSidebar linear order governs ANNA <-> Agent and Agent A <-> Agent B directions (0 mid-glide commits)", async () => {
  // 1) Pure linear order & direction rules across ANNA, same-project agents, and cross-project agents
  const mkAgent = (id: string, status: SubAgent["status"]): SubAgent =>
    ({
      id,
      handle: id,
      code: id.toUpperCase(),
      taskTitle: id,
      branch: `wt/${id}`,
      port: "0",
      isolationMode: "worktree",
      cliId: "codex",
      cli: "Codex",
      modelId: "gpt-5",
      thinking: "medium",
      context: "200k",
      fast: false,
      status,
      takeover: false,
      merged: false,
      forkGeneration: 0,
      retryCount: 0,
      waitingOn: [],
      allowedPaths: [],
      stats: { add: 0, del: 0 },
      logs: [],
      ptyInit: "",
      directMessages: [],
      files: [],
      checklist: [],
    }) satisfies SubAgent;
  const mkProj = (id: string, agents: SubAgent[], pinnedAt?: number): Project =>
    ({
      id,
      handle: id,
      name: id,
      path: `/tmp/${id}`,
      pinned: pinnedAt !== undefined,
      pinnedAt: pinnedAt ?? null,
      accentIndex: 0,
      agents,
      selectedAgentId: agents[0]?.id ?? "",
      selectedFileIdx: 0,
      messages: [],
    }) as unknown as Project;

  const p1 = mkProj("p1", [mkAgent("a1", "running"), mkAgent("a2", "waiting")], 200);
  const p2 = mkProj("p2", [mkAgent("b1", "running"), mkAgent("b2", "waiting")], 100);
  const orderMap = buildSidebarSessionOrderMap({
    projects: [p2, p1],
    isSubAgentActive: (a) => a.status === "running",
    pendingCount: () => 0,
  });

  const kAnna = GLOBAL_SESSION_ORDER_KEY;
  const kA1 = makeAgentSessionOrderKey("p1", "a1");
  const kA2 = makeAgentSessionOrderKey("p1", "a2");
  const kB1 = makeAgentSessionOrderKey("p2", "b1");
  const kB2 = makeAgentSessionOrderKey("p2", "b2");
  expect(orderMap.get(kAnna)).toBe(0);
  expect(orderMap.get(kA1)).toBe(1);
  expect(orderMap.get(kA2)).toBe(2);
  expect(orderMap.get(kB1)).toBe(3);
  expect(orderMap.get(kB2)).toBe(4);

  // Downward switches (nextOrder > prevOrder) -> +1 (enter from right, exit to left)
  expect(resolveSidebarSessionSlideDirection(orderMap, kAnna, kA1)).toBe(1);
  expect(resolveSidebarSessionSlideDirection(orderMap, kA1, kA2)).toBe(1);
  expect(resolveSidebarSessionSlideDirection(orderMap, kA2, kB1)).toBe(1);
  // Upward switches (nextOrder < prevOrder) -> -1 (enter from left, exit to right)
  expect(resolveSidebarSessionSlideDirection(orderMap, kB2, kB1)).toBe(-1);
  expect(resolveSidebarSessionSlideDirection(orderMap, kB1, kA2)).toBe(-1);
  expect(resolveSidebarSessionSlideDirection(orderMap, kA2, kA1)).toBe(-1);
  expect(resolveSidebarSessionSlideDirection(orderMap, kA1, kAnna)).toBe(-1);

  // 2) Live headless E2E with reducedMotion: false verifying Agent A -> Agent B (+1), Agent B -> Agent A (-1),
  //    and ANNA -> Agent zero double-slide with 0 mid-glide commits
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    reducedMotion: false,
    clock: {},
  });
  await app.clock!.runFor(100);

  const d1Box = app.layout("id:subagent-d-1")!;
  const r1Box = app.layout("id:subagent-r-1")!;
  expect(d1Box && r1Box).toBeTruthy();
  const topAgentId = d1Box.y < r1Box.y ? "subagent-d-1" : "subagent-r-1";
  const botAgentId = d1Box.y < r1Box.y ? "subagent-r-1" : "subagent-d-1";

  // Enter top agent from ANNA -> outer levelSlider slides; inner pool does NOT double-slide
  await app.press(`id:${topAgentId}`);
  await app.clock!.runFor(280);
  expect(app.accessibility("id:chat-agent-slot-pool")?.value).toContain("gliding=0");
  expect(app.layout("id:chat-agent-pool-slot0")).not.toBeNull();

  // Downward switch: topAgent -> botAgent => dir=+1, both slots visible mid-glide, 0 mid-glide JS commits
  app.clock!.pause();
  await app.press(`id:${botAgentId}`);
  expect(app.accessibility("id:chat-agent-slot-pool")?.value).toBe("dir=1 from=slot0 to=slot1 gliding=1");
  expect(app.layout("id:chat-agent-pool-slot0")).not.toBeNull();
  expect(app.layout("id:chat-agent-pool-slot1")).not.toBeNull();
  await app.clock!.runFor(24);
  const g0 = app.workCounts();
  await app.clock!.runFor(140);
  const g1 = app.workCounts();
  expect(g1.commits - g0.commits).toBe(0);
  await app.clock!.runFor(120);
  expect(app.accessibility("id:chat-agent-slot-pool")?.value).toBe("dir=1 from=slot0 to=slot1 gliding=0");
  expect(app.layout("id:chat-agent-pool-slot1")).not.toBeNull();
  expect(app.layout("id:chat-agent-pool-slot0")).toBeNull();

  // Upward switch: botAgent -> topAgent => dir=-1, both slots visible mid-glide, 0 mid-glide JS commits
  await app.press(`id:${topAgentId}`);
  expect(app.accessibility("id:chat-agent-slot-pool")?.value).toBe("dir=-1 from=slot1 to=slot0 gliding=1");
  expect(app.layout("id:chat-agent-pool-slot0")).not.toBeNull();
  expect(app.layout("id:chat-agent-pool-slot1")).not.toBeNull();
  await app.clock!.runFor(24);
  const g2 = app.workCounts();
  await app.clock!.runFor(140);
  const g3 = app.workCounts();
  expect(g3.commits - g2.commits).toBe(0);
  await app.clock!.runFor(120);
  expect(app.accessibility("id:chat-agent-slot-pool")?.value).toBe("dir=-1 from=slot1 to=slot0 gliding=0");
  expect(app.layout("id:chat-agent-pool-slot0")).not.toBeNull();
  expect(app.layout("id:chat-agent-pool-slot1")).toBeNull();

  // Return to ANNA then jump directly to botAgent -> outer levelSlider slides, inner pool switches cleanly without double-slide
  await app.press("id:sidebar-card-anna");
  await app.clock!.runFor(260);
  await app.press(`id:${botAgentId}`);
  expect(app.accessibility("id:chat-agent-slot-pool")?.value).toContain("gliding=0");
  await app.clock!.runFor(260);
  expect(app.layout("id:chat-agent-pool-slot1")).not.toBeNull();
  expect(app.layout("id:chat-agent-pool-slot0")).toBeNull();
  app.clock!.resume();
});

test("C-223/C-226: Stone Dark Plan B (#1A1D1F + #2B2F34 rail) calibrates luminance ladder and preserves Stone Light & other 7 themes", () => {
  const stonePreset = getTriRolePreset("stone");
  expect(stonePreset?.dark.secondary).toBe("#2B2F34");

  const stoneDark = getThemePalette("dark", "stone", "cobalt-blue", 12, {
    triRolePresetId: "stone",
    sidebarRailStyle: "dark",
  });
  expect(stoneDark.sidebarBg).toBe("#2B2F34");
  expect(stoneDark.bgSidebar).toBe("#171A1C");
  expect(stoneDark.sidebarLine).toBe("rgba(255, 255, 255, 0.12)");
  expect(stoneDark.sidebarActiveBg).toBe("#1A1D1F");
  expect(stoneDark.bgTitlebar).toBe("#171A1C");
  expect(stoneDark.bgSurface).toBe("#171A1C");
  expect(stoneDark.bgFloatingPane).toBe("#171A1C");
  expect(stoneDark.bgBase).toBe("#1A1D1F");
  expect(stoneDark.bgInput).toBe("#222629");
  expect(stoneDark.bgHeader).toBe("#222629");
  expect(stoneDark.bgDiff).toBe("#222629");
  expect(stoneDark.bgElevated).toBe("#272B2F");
  expect(stoneDark.bgHover).toBe("#272B2F");
  expect(stoneDark.textPrimary).toBe("#E9ECEF");
  expect(stoneDark.textMuted).toBe("#8E969E");
  expect(stoneDark.lineSubtle).toBe("rgba(255, 255, 255, 0.08)");
  expect(stoneDark.lineDefault).toBe("#2A2F33");
  expect(stoneDark.accent).toBe("#6A9BE3");
  expect(contrastRatio(stoneDark.sidebarTextPrimary, stoneDark.sidebarBg)).toBeGreaterThanOrEqual(10);
  expect(contrastRatio(stoneDark.textPrimary, stoneDark.bgBase)).toBeGreaterThanOrEqual(12);
  expect(contrastRatio(stoneDark.textMuted, stoneDark.bgBase)).toBeGreaterThanOrEqual(5.4);
  expect(contrastRatio(stoneDark.accent, stoneDark.bgBase)).toBeGreaterThanOrEqual(5.5);
  expect(contrastRatio(stoneDark.accent, stoneDark.bgElevated)).toBeGreaterThanOrEqual(4.5);

  // Follow-canvas rail style in Stone Dark uses recessed #171A1C rather than structural #2B2F34
  const stoneDarkFollow = getThemePalette("dark", "stone", "cobalt-blue", 12, {
    triRolePresetId: "stone",
    sidebarRailStyle: "light",
  });
  expect(stoneDarkFollow.sidebarBg).toBe("#171A1C");

  // Stone Light and other dark themes stay unchanged
  const stoneLight = getThemePalette("light", "stone", "cobalt-blue", 12, {
    triRolePresetId: "stone",
    sidebarRailStyle: "dark",
  });
  expect(stoneLight.bgBase.toLowerCase()).toBe("#e9ecef");
  expect(stoneLight.sidebarBg.toLowerCase()).toBe("#383c42");

  const forestDark = getThemePalette("dark", "forest", "morning-gold", 12, {
    triRolePresetId: "forest",
    sidebarRailStyle: "dark",
  });
  expect(forestDark.bgBase.toLowerCase()).toBe("#101715");
  expect(forestDark.sidebarBg.toLowerCase()).toBe("#16231f");
});
