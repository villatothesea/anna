import { expect, open, test } from "nsh/test";
import type { Project, SubAgent } from "../client/types";
import { BUILTIN_SURFACE_THEMES, resolveThemePalette } from "../theme/nord";
import {
  ANNA_DEBOSS_DEFAULTS,
  ANNA_GLYPH_SVG_BOX,
  ANNA_GLYPH_SVG_PATHS,
  ANNA_WORDMARK_PATHS,
  ANNA_WORDMARK_VIEWBOX_H,
  BOOT_GLYPH_SPIN_MS,
  BOOT_GLYPH_STAGGER_MS,
  BOOT_LOGO_GLYPHS,
  BOOT_LOOP_CYCLE_MS,
  BOOT_LOOP_PAUSE_MS,
  buildAnnaDebossGlyphSvg,
  buildAnnaDebossWordmarkSvg,
  buildAnnaWordmarkGlyphLayout,
  buildAnnaWordmarkSpinSpecs,
  getAnnaDebossGlyphDataUrl,
  parseCssColorToRgba,
  resolveAnnaDebossSpec,
} from "./AnnaBrandLogo";
import { ANNA_BRAND_INK_DARK, ANNA_BRAND_INK_LIGHT } from "./AnnaSpinner";
import { buildBootLogoGlyphSpecs } from "./BootSplash";
import { computeRunningWorkersCount, resolveAnnaCardRunningState } from "./LeftSidebar";

let demoSeq = 50_000;

async function emitDemoEvent(
  app: Awaited<ReturnType<typeof open>>,
  type: string,
  payload: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) {
  demoSeq += 1;
  await app.host.send("anna.event", {
    seqId: demoSeq,
    ts: Date.now(),
    type,
    payload,
    ...extra,
  });
  await app.wait(30);
}

function makeSubAgent(overrides: Partial<SubAgent> = {}): SubAgent {
  return {
    id: overrides.id ?? "sa-1",
    handle: overrides.handle ?? "worker-1",
    code: overrides.code ?? "WORKER-1",
    role: overrides.role ?? "WORKER",
    taskTitle: overrides.taskTitle ?? "Task",
    branch: overrides.branch ?? "wt/test",
    port: overrides.port ?? "+100",
    cliId: overrides.cliId ?? "claude",
    cli: overrides.cli ?? "Claude Code",
    modelId: overrides.modelId ?? "claude-sonnet-4.6",
    thinking: overrides.thinking ?? "medium",
    context: overrides.context ?? "200k",
    fast: overrides.fast ?? false,
    status: overrides.status ?? "running",
    takeover: overrides.takeover ?? false,
    merged: overrides.merged ?? false,
    arenaId: overrides.arenaId ?? null,
    arenaSlot: overrides.arenaSlot ?? null,
    allowedPaths: overrides.allowedPaths ?? [],
    checklist: overrides.checklist ?? [],
    files: overrides.files ?? [],
    ...overrides,
  } as SubAgent;
}

test("AnnaBrandLogo pure specs: matches BootSplash 4-letter Λ N И Λ staggered wave + 1s pause and exact wordmark geometry", () => {
  expect(BOOT_LOGO_GLYPHS.map((g) => g.glyph)).toEqual(["Λ", "N", "И", "Λ"]);
  expect(BOOT_LOOP_PAUSE_MS).toBe(1000);
  expect(BOOT_LOOP_CYCLE_MS).toBe(BOOT_GLYPH_STAGGER_MS * 3 + BOOT_GLYPH_SPIN_MS + 1000);

  const logoSpecs = buildAnnaWordmarkSpinSpecs();
  const bootSpecs = buildBootLogoGlyphSpecs();
  expect(logoSpecs.length).toBe(4);
  for (let i = 0; i < 4; i += 1) {
    expect(logoSpecs[i]!.glyph).toBe(bootSpecs[i]!.glyph);
    expect(logoSpecs[i]!.delayMs).toBe(bootSpecs[i]!.delayMs);
    expect(logoSpecs[i]!.durationMs).toBe(bootSpecs[i]!.durationMs);
    expect(logoSpecs[i]!.pauseMs).toBe(1000);
    expect(logoSpecs[i]!.cycleDurationMs).toBe(bootSpecs[i]!.cycleDurationMs);
    expect(logoSpecs[i]!.loop.duration).toBe(BOOT_LOOP_CYCLE_MS);
    expect(logoSpecs[i]!.loop.iterations).toBe("infinite");
  }

  // Geometry matches 274x48 wordmark scaled to 79x14 with 72x72 spinner boxes (ink height 48 -> boxSize 21)
  const layout = buildAnnaWordmarkGlyphLayout(79, 14);
  expect(layout.length).toBe(4);
  expect(layout.map((p) => p.glyph)).toEqual(["Λ", "N", "И", "Λ"]);
  const expectedBox = (14 * ANNA_GLYPH_SVG_BOX) / ANNA_WORDMARK_VIEWBOX_H;
  expect(expectedBox).toBe(21);
  for (let i = 0; i < layout.length; i += 1) {
    expect(layout[i]!.boxSize).toBe(expectedBox);
    expect(layout[i]!.top).toBe(-3.5);
    if (i > 0) {
      expect(layout[i]!.left).toBeGreaterThan(layout[i - 1]!.left);
    }
  }
});

test("LeftSidebar ANNA card pure state: strictly separates ANNA self-running from pure Worker running count across all 4 states", () => {
  const projects: Pick<Project, "id" | "agents">[] = [
    {
      id: "p1",
      agents: [
        makeSubAgent({ id: "w1", status: "running" }),
        makeSubAgent({ id: "w2", status: "running", archived: true }),
        makeSubAgent({ id: "w3", status: "running", discarded: true }),
        makeSubAgent({ id: "w4", status: "ok" }),
      ],
    },
    {
      id: "p2",
      agents: [
        makeSubAgent({ id: "w5", status: "running" }),
        makeSubAgent({ id: "w6", status: "review" }),
      ],
    },
  ];
  const workerCount = computeRunningWorkersCount(projects, (a) => a.status === "running");
  expect(workerCount).toBe(2);

  // State 1: ANNA running alone (0 workers) -> left wordmark spins, right pulse hidden
  expect(resolveAnnaCardRunningState(true, 0)).toEqual({
    annaWordmarkSpinning: true,
    runningWorkersCount: 0,
    showWorkersPulse: false,
  });

  // State 2: ANNA idle, N>=1 workers running -> left wordmark idle, right pulse shows N
  expect(resolveAnnaCardRunningState(false, 2)).toEqual({
    annaWordmarkSpinning: false,
    runningWorkersCount: 2,
    showWorkersPulse: true,
  });

  // State 3: ANNA running + N>=1 workers running -> left wordmark spins, right pulse shows N (excludes ANNA)
  expect(resolveAnnaCardRunningState(true, 2)).toEqual({
    annaWordmarkSpinning: true,
    runningWorkersCount: 2,
    showWorkersPulse: true,
  });

  // State 4: All idle -> left wordmark idle, right pulse hidden
  expect(resolveAnnaCardRunningState(false, 0)).toEqual({
    annaWordmarkSpinning: false,
    runningWorkersCount: 0,
    showWorkersPulse: false,
  });
});

test("LeftSidebar ANNA card UI E2E: covers all 4 running states (workers only / both / ANNA only / all idle)", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { handlers: { "anna.rpc": () => ({ ok: true }) } },
  });

  const expectWordmarkState = (expected: "idle" | "spinning") => {
    expect(app.layout("id:sidebar-anna-wordmark")).not.toBeNull();
    expect(app.accessibility("id:sidebar-anna-wordmark")?.value).toBe(expected);
    const glyphs = ["Λ", "N", "И", "Λ"] as const;
    for (let i = 0; i < glyphs.length; i += 1) {
      expect(app.layout(`id:sidebar-anna-wordmark-glyph-${i}`)).not.toBeNull();
      expect(app.accessibility(`id:sidebar-anna-wordmark-glyph-${i}`)?.value).toBe(
        `${expected}:${glyphs[i]}`,
      );
    }
  };

  // --- State 2: ANNA idle, 3 Workers running (demo baseline: r-1, n-2, ops-1) ---
  expectWordmarkState("idle");
  expect(app.layout("id:sidebar-anna-pulse")).not.toBeNull();
  expect(app.layout("id:sidebar-anna-spinner")).not.toBeNull();
  expect(app.count("id:sidebar-anna-pulse >> text:3")).toBe(1);

  // --- State 3: ANNA starts running while 3 Workers are running ---
  const turnStartedAt = Date.now();
  await emitDemoEvent(app, "chat.activity", {
    event: "turn_start",
    turn: {
      turnId: "turn-anna-anim-1",
      scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
      cli: "claude",
      startedAt: turnStartedAt,
      endedAt: null,
      status: "running",
      stepCount: 0,
      toolCallCount: 0,
      durationMs: null,
    },
  });
  expectWordmarkState("spinning");
  expect(app.layout("id:sidebar-anna-pulse")).not.toBeNull();
  expect(app.layout("id:sidebar-anna-spinner")).not.toBeNull();
  // Count MUST remain 3 (strictly excludes ANNA itself — never 4!)
  expect(app.count("id:sidebar-anna-pulse >> text:3")).toBe(1);
  expect(app.count("id:sidebar-anna-pulse >> text:4")).toBe(0);

  // --- State 1: All 3 Workers finish while ANNA is still running ---
  for (const [projectId, id] of [
    ["proj-app-core", "r-1"],
    ["proj-api-service", "n-2"],
    ["proj-win-ops", "ops-1"],
  ] as const) {
    await emitDemoEvent(
      app,
      "subagent.updated",
      { subAgent: { id, projectId, status: "ok", updatedAt: Date.now() } },
      { projectId, subAgentId: id },
    );
  }
  expectWordmarkState("spinning");
  // Right-side single-letter spinner + count MUST be hidden when 0 Workers are running
  expect(app.layout("id:sidebar-anna-pulse")).toBeNull();
  expect(app.layout("id:sidebar-anna-spinner")).toBeNull();
  expect(app.layout("id:sidebar-anna-worker-count")).toBeNull();

  // --- State 4: ANNA finishes -> all idle ---
  await emitDemoEvent(app, "chat.activity", {
    event: "turn_end",
    turn: {
      turnId: "turn-anna-anim-1",
      scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
      cli: "claude",
      startedAt: turnStartedAt,
      endedAt: Date.now(),
      status: "ok",
      stepCount: 1,
      toolCallCount: 0,
      durationMs: 120,
    },
  });
  expectWordmarkState("idle");
  expect(app.layout("id:sidebar-anna-pulse")).toBeNull();
  expect(app.layout("id:sidebar-anna-spinner")).toBeNull();
});

test("AnnaBrandLogo Blind Deboss pure specs: preserves exact brand ink color with subtle 1px deboss edges across all themes", () => {
  // 1. Confirmed inked deboss edge constants (1.0px offset, subtle shadow/highlight rims)
  expect(ANNA_DEBOSS_DEFAULTS).toEqual({
    offsetPx: 1.0,
    dxRatio: 0.45,
    darkShadowAlpha: 0.50,
    lightShadowAlpha: 0.18,
    darkHighlightAlpha: 0.14,
    lightHighlightAlpha: 0.72,
  });

  // 2. Dark card (#3B3E54) at height=16 -> preserves exact dark brand ink (#ECEFF4), scale=3.0 -> dx=1.35, dy=3.00
  const darkSpec = resolveAnnaDebossSpec({
    surfaceColor: "#3B3E54",
    themeMode: "dark",
    height: 16,
  });
  expect(darkSpec.isDarkSurface).toBe(true);
  expect(darkSpec.coreColor).toBe(ANNA_BRAND_INK_DARK);
  expect(darkSpec.topShadowColor).toBe("rgba(0, 0, 0, 0.5)");
  expect(darkSpec.topShadowAlpha).toBe(0.5);
  expect(darkSpec.botHighlightColor).toBe("rgba(255, 255, 255, 0.14)");
  expect(darkSpec.botHighlightAlpha).toBe(0.14);
  expect(darkSpec.dxViewBox).toBe(1.35);
  expect(darkSpec.dyViewBox).toBe(3);

  // 3. Light card (#F4F0E8) at height=16 -> preserves exact light brand ink (#2E3440), shadow 0.18, highlight 0.72
  const lightSpec = resolveAnnaDebossSpec({
    surfaceColor: "#F4F0E8",
    themeMode: "light",
    height: 16,
  });
  expect(lightSpec.isDarkSurface).toBe(false);
  expect(lightSpec.coreColor).toBe(ANNA_BRAND_INK_LIGHT);
  expect(lightSpec.topShadowColor).toBe("rgba(0, 0, 0, 0.18)");
  expect(lightSpec.topShadowAlpha).toBe(0.18);
  expect(lightSpec.botHighlightColor).toBe("rgba(255, 255, 255, 0.72)");
  expect(lightSpec.botHighlightAlpha).toBe(0.72);
  expect(lightSpec.dxViewBox).toBe(1.35);
  expect(lightSpec.dyViewBox).toBe(3);

  // 4. Explicit color override is honored verbatim without darkening or tinting
  const customInkSpec = resolveAnnaDebossSpec({
    surfaceColor: "#F4F0E8",
    themeMode: "light",
    height: 16,
    color: "#1A2B3C",
  });
  expect(customInkSpec.coreColor).toBe("#1A2B3C");

  // 5. Mid-dark external card (#677F70) auto-detected as dark surface -> uses snow-white brand ink (#ECEFF4)
  const sageSpec = resolveAnnaDebossSpec({
    surfaceColor: "#677F70",
    themeMode: "light",
    height: 18,
  });
  expect(sageSpec.isDarkSurface).toBe(true);
  expect(sageSpec.coreColor).toBe(ANNA_BRAND_INK_DARK);
  expect(sageSpec.dxViewBox).toBe(1.2);
  expect(sageSpec.dyViewBox).toBe(2.67);

  // 6. External theme CSS color formats (#RGB, #RRGGBBAA, rgb(), rgba() compositing, hsl(), transparent fallback)
  expect(parseCssColorToRgba("#345")).toEqual({ r: 51, g: 68, b: 85, a: 1 });
  expect(parseCssColorToRgba("rgb(42, 36, 44)")).toEqual({ r: 42, g: 36, b: 44, a: 1 });
  expect(parseCssColorToRgba("rgba(255 255 255 / 50%)")).toEqual({ r: 255, g: 255, b: 255, a: 0.5 });
  expect(parseCssColorToRgba("hsl(220, 20%, 20%)")).toEqual({ r: 41, g: 48, b: 61, a: 1 });
  const compositedSpec = resolveAnnaDebossSpec({
    surfaceColor: "rgba(255, 255, 255, 0.5)",
    fallbackColor: "#000000",
    themeMode: "dark",
    height: 16,
  });
  expect(compositedSpec.surfaceHex).toBe("#808080");
  const transparentSpec = resolveAnnaDebossSpec({
    surfaceColor: "transparent",
    fallbackColor: "#242933",
    themeMode: "dark",
    height: 16,
  });
  expect(transparentSpec.surfaceHex).toBe("#242933");
  expect(transparentSpec.isDarkSurface).toBe(true);
  expect(transparentSpec.coreColor).toBe(ANNA_BRAND_INK_DARK);

  // 7. Every built-in surface theme (7 families × dark/light × bgElevated/bgActive/bgHover) keeps exact brand ink
  for (const theme of BUILTIN_SURFACE_THEMES) {
    for (const mode of ["dark", "light"] as const) {
      const pal = resolveThemePalette(mode, theme.id, "frost");
      const expectedInk = mode === "dark" ? ANNA_BRAND_INK_DARK : ANNA_BRAND_INK_LIGHT;
      for (const bg of [pal.bgElevated, pal.bgActive, pal.bgHover]) {
        const spec = resolveAnnaDebossSpec({
          surfaceColor: bg,
          fallbackColor: pal.bgBase,
          themeMode: mode,
          height: 16,
        });
        expect(spec.isDarkSurface).toBe(mode === "dark");
        expect(spec.coreColor).toBe(expectedInk);
      }
    }
  }

  // 8. 3-layer pure-vector SVG structure (highlight -> shadow -> original brand ink core) with zero SVG filters
  for (const glyph of ["Λ", "N", "И"] as const) {
    const svg = buildAnnaDebossGlyphSvg(glyph, darkSpec);
    expect(svg).toContain('viewBox="0 0 72 72"');
    expect(svg).toContain('transform="translate(1.35, 3.00)" fill="#FFFFFF" fill-opacity="0.14"');
    expect(svg).toContain('transform="translate(-1.35, -3.00)" fill="#000000" fill-opacity="0.5"');
    expect(svg).toContain(`<g fill="${ANNA_BRAND_INK_DARK}"><path d="${ANNA_GLYPH_SVG_PATHS[glyph]}"/></g>`);
    expect(svg).not.toContain("<filter");
    // Layer painter order: highlight first, shadow second, core last
    const hiIdx = svg.indexOf('translate(1.35, 3.00)');
    const shIdx = svg.indexOf('translate(-1.35, -3.00)');
    const coreIdx = svg.indexOf(`fill="${ANNA_BRAND_INK_DARK}"`);
    expect(hiIdx).toBeGreaterThan(0);
    expect(shIdx).toBeGreaterThan(hiIdx);
    expect(coreIdx).toBeGreaterThan(shIdx);

    const dataUrl = getAnnaDebossGlyphDataUrl(glyph, darkSpec);
    expect(dataUrl.startsWith("data:image/svg+xml;base64,")).toBe(true);
    // Cache hit returns identical reference
    expect(getAnnaDebossGlyphDataUrl(glyph, darkSpec)).toBe(dataUrl);
  }

  // 9. Full 4-stroke 274×48 wordmark SVG builder carries all 4 official paths, 3 layers & original light ink
  const wordmarkSvg = buildAnnaDebossWordmarkSvg(lightSpec, 91, 16);
  expect(wordmarkSvg).toContain('viewBox="-4 -4 282 56"');
  expect(wordmarkSvg).toContain('fill="#FFFFFF" fill-opacity="0.72"');
  expect(wordmarkSvg).toContain('fill="#000000" fill-opacity="0.18"');
  expect(wordmarkSvg).toContain(`fill="${ANNA_BRAND_INK_LIGHT}"`);
  for (const pathD of ANNA_WORDMARK_PATHS) {
    expect(wordmarkSvg).toContain(pathD);
  }
});

test("LeftSidebar ANNA card Blind Deboss UI E2E: adapts across dark/light & selection states without affecting TopBar breadcrumb", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { handlers: { "anna.rpc": () => ({ ok: true }) } },
  });

  // Top-left ANNA card renders debossed wordmark cleanly with intact 60px card geometry & 4 glyphs
  const cardDark = app.layout("id:sidebar-card-anna");
  const wordmarkDark = app.layout("id:sidebar-anna-wordmark");
  expect(cardDark && wordmarkDark).toBeTruthy();
  expect(cardDark!.height).toBe(60);
  expect(wordmarkDark!.width).toBe(91);
  expect(wordmarkDark!.height).toBe(16);
  for (let i = 0; i < 4; i += 1) {
    expect(app.layout(`id:sidebar-anna-wordmark-glyph-${i}`)).not.toBeNull();
  }
  const bgDarkGlobal = app.viewStyle("id:sidebar-active-cutout-backdrop")?.backgroundColor;

  // Toggle Dark -> Light: shared cutout backdrop & deboss adapt smoothly
  await app.press("id:topbar-theme-toggle");
  await app.wait(40);
  const bgLightGlobal = app.viewStyle("id:sidebar-active-cutout-backdrop")?.backgroundColor;
  expect(bgLightGlobal).toBeTruthy();
  expect(bgLightGlobal).not.toBe(bgDarkGlobal);
  expect(app.layout("id:sidebar-anna-wordmark")?.width).toBe(91);

  // Switch to a sub-agent: shared cutout glides from ANNA down to w-1 and TopBar small breadcrumb stays unaffected
  const cutoutAtAnna = app.accessibility("id:sidebar-active-cutout-backdrop")?.value;
  await app.press("id:sidebar-project-standby-toggle-proj-app-core");
  await app.press("id:subagent-w-1");
  await app.wait(260);
  const cutoutAtWorker = app.accessibility("id:sidebar-active-cutout-backdrop")?.value;
  expect(cutoutAtWorker).toBeTruthy();
  expect(cutoutAtWorker).not.toBe(cutoutAtAnna);
  expect(app.layout("id:stage-anna-wordmark")).not.toBeNull();
  // Return to Global ANNA: shared cutout glides back to ANNA
  await app.press("id:sidebar-card-anna");
  await app.wait(60);
  expect(app.accessibility("id:sidebar-active-cutout-backdrop")?.value).toBe(cutoutAtAnna);
});
