import { expect, open, test } from "nsh/test";
import type { CanvasRenderingContext2D } from "nsh";
import { resolveThemePalette } from "../../theme/nord";
import { compileDiagramToSvg } from "./flowEngine";
import { computeCanvasHeight, resolveInlineCanvasLanguage } from "./InlineCanvasCard";
import {
  computeSvgViewportFit,
  drawSvgDocument,
  parseSvgDocument,
  parseSvgTransform,
  resolveSvgColor,
  sampleSvgPathPoints,
} from "./svgCanvasRenderer";
import { parseUiPreviewSpec } from "./uiPreviewRenderer";

test("C-138: SVG parser, transforms, theme variables, flow path sampling & Path2D Canvas rendering", () => {
  const lightPalette = resolveThemePalette("light", "ocean", "ocean", 8);
  const darkPalette = resolveThemePalette("dark", "ocean", "ocean", 8);

  // Transform composition
  const m = parseSvgTransform("translate(10, 20) scale(2)");
  expect(m).toEqual([2, 0, 0, 2, 10, 20]);

  // Theme CSS variable resolution (semantic palette tokens & safe unknown-var fallbacks, never accent yellow)
  expect(resolveSvgColor("var(--accent)", lightPalette, "#000")).toBe(lightPalette.accent);
  expect(resolveSvgColor("var(--accent-fg)", lightPalette, "#000")).toBe(lightPalette.accentFg);
  expect(resolveSvgColor("var(--bg-card)", lightPalette, "#000", "fill")).toBe(lightPalette.bgFloatingPane);
  expect(resolveSvgColor("var(--bg-floating)", darkPalette, "#000", "fill")).toBe(darkPalette.bgFloatingPane);
  expect(resolveSvgColor("var(--bg-surface)", lightPalette, "#000", "fill")).toBe(lightPalette.bgSurface);
  expect(resolveSvgColor("var(--bg-panel)", darkPalette, "#000", "fill")).toBe(darkPalette.bgSurface);
  expect(resolveSvgColor("var(--bg-base)", lightPalette, "#000", "fill")).toBe(lightPalette.bgBase);
  expect(resolveSvgColor("var(--bg-hover)", lightPalette, "#000", "fill")).toBe(lightPalette.bgHover);
  expect(resolveSvgColor("var(--bg-input)", lightPalette, "#000", "fill")).toBe(lightPalette.bgInput);
  expect(resolveSvgColor("var(--line-default)", lightPalette, "#000", "stroke")).toBe(lightPalette.lineDefault);
  expect(resolveSvgColor("var(--line-subtle)", darkPalette, "#000", "stroke")).toBe(darkPalette.lineSubtle);
  expect(resolveSvgColor("var(--fg)", darkPalette, "#000", "color")).toBe(darkPalette.textPrimary);
  expect(resolveSvgColor("var(--text-secondary)", darkPalette, "#000", "color")).toBe(darkPalette.textSecondary);
  expect(resolveSvgColor("var(--never-defined-token)", lightPalette, "#000", "fill")).toBeNull();
  expect(resolveSvgColor("var(--never-defined-token)", lightPalette, "#000", "stroke")).toBe(
    lightPalette.textSecondary,
  );
  expect(resolveSvgColor("var(--never-defined-token)", lightPalette, "#000", "stroke")).not.toBe(
    lightPalette.accent,
  );
  expect(resolveSvgColor("currentColor", darkPalette, "#ABCDEF")).toBe("#ABCDEF");
  expect(resolveSvgColor("var(--unknown-token, #123456)", lightPalette, "#000")).toBe("#123456");
  expect(resolveSvgColor("none", lightPalette, "#000")).toBeNull();

  // Path sampling
  const pts = sampleSvgPathPoints("M 0 0 H 100 V 50 L 150 50");
  expect(pts.length).toBe(4);
  expect(pts[0]).toEqual({ x: 0, y: 0 });
  expect(pts[3]).toEqual({ x: 150, y: 50 });

  // Full SVG parse with gradient, CSS class, transform, data-flow & data-anim
  const svgSource = `
    <svg viewBox="0 0 320 140" xmlns="http://www.w3.org/2000/svg">
      <style>.card { fill: var(--card); stroke: var(--accent); }</style>
      <defs>
        <linearGradient id="g1" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="var(--accent)"/>
          <stop offset="100%" stop-color="var(--ok)"/>
        </linearGradient>
      </defs>
      <g transform="translate(10 10)">
        <rect class="card" x="0" y="0" width="100" height="50" rx="6"/>
        <path d="M100 25 H220 V65" fill="none" stroke="url(#g1)" stroke-width="2" data-flow="req" data-every="500"/>
        <circle cx="240" cy="65" r="18" fill="var(--accent-tint)" stroke="var(--accent)" data-anim="pulse"/>
        <text x="50" y="30" text-anchor="middle" font-size="12" fill="var(--text)">Node A</text>
      </g>
    </svg>
  `;
  const parsed = parseSvgDocument(svgSource);
  expect(parsed.ok).toBe(true);
  expect(parsed.doc).not.toBeNull();
  expect(parsed.doc!.viewBox).toEqual({ x: 0, y: 0, width: 320, height: 140 });
  expect(parsed.doc!.gradients.has("g1")).toBe(true);
  expect(parsed.doc!.hasAnimation).toBe(true);
  expect(parsed.doc!.flowPaths.length).toBe(1);
  expect(parsed.doc!.flowPaths[0]!.count).toBeGreaterThanOrEqual(2);
  expect(parsed.doc!.flowPaths[0]!.fractions[0]).toBe(0);
  expect(parsed.doc!.flowPaths[0]!.fractions[parsed.doc!.flowPaths[0]!.fractions.length - 1]).toBe(1);

  // Viewport aspect-fit + zoom + pan
  const fit = computeSvgViewportFit(parsed.doc!.viewBox, { width: 640, height: 280 }, { zoom: 1.5, panX: 12, panY: -8 });
  expect(fit.scale).toBeGreaterThan(1);

  // Spy CanvasRenderingContext2D draw verification
  const ops: string[] = [];
  const spyCx = {
    canvas: { width: 640, height: 280 },
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    miterLimit: 4,
    lineDashOffset: 0,
    globalAlpha: 1,
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    save: () => ops.push("save"),
    restore: () => ops.push("restore"),
    clearRect: () => ops.push("clearRect"),
    translate: () => ops.push("translate"),
    scale: () => ops.push("scale"),
    rotate: () => ops.push("rotate"),
    transform: () => ops.push("transform"),
    beginPath: () => ops.push("beginPath"),
    arc: () => ops.push("arc"),
    setLineDash: () => {},
    fill: () => ops.push("fill"),
    stroke: () => ops.push("stroke"),
    fillText: (txt: string) => ops.push(`text:${txt}`),
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
  } as unknown as CanvasRenderingContext2D;

  drawSvgDocument(spyCx, { width: 640, height: 280 }, parsed.doc!, lightPalette, { reducedMotion: true });
  expect(ops).toContain("clearRect");
  expect(ops).toContain("transform");
  expect(ops).toContain("fill");
  expect(ops).toContain("stroke");
  expect(ops).toContain("text:Node A");
  expect(ops).toContain("arc"); // flow particle rendered statically under reducedMotion

  // Malformed / empty SVG fails gracefully without throwing
  expect(parseSvgDocument("").ok).toBe(false);
  expect(parseSvgDocument("<div>not svg</div>").ok).toBe(false);
});

test("C-138: flowEngine compiles Mermaid flowchart/sequence & visual-explainer flow grid to orthogonal SvgDocument", () => {
  // 1. Mermaid flowchart LR with subgraph, DB cylinder, diamond, key flow arrow & bidirectional edge
  const mermaidFlow = compileDiagramToSvg(
    "mermaid",
    [
      "flowchart LR",
      "  subgraph Backend [Core Engine]",
      "    A[Client] ==>|RPC| B{Router}",
      "    B -->|Write| C[(SQLite)]",
      "    C -.->|Ack| B",
      "  end",
    ].join("\n"),
  );
  expect(mermaidFlow.ok).toBe(true);
  expect(mermaidFlow.dialect).toBe("mermaid-flowchart");
  expect(mermaidFlow.nodeCount).toBe(3);
  expect(mermaidFlow.edgeCount).toBe(3);
  expect(mermaidFlow.doc).not.toBeNull();
  expect(mermaidFlow.doc!.hasAnimation).toBe(true); // `==>` emits flow particle
  expect(mermaidFlow.svgSource).toContain("Core Engine");
  expect(mermaidFlow.svgSource).toContain("stroke-dasharray");
  expect(mermaidFlow.svgSource).toContain("<ellipse"); // cylinder DB lid
  expect(mermaidFlow.svgSource).toContain("<polygon"); // diamond + arrowheads

  // 2. Mermaid sequenceDiagram
  const mermaidSeq = compileDiagramToSvg(
    "mermaid",
    [
      "sequenceDiagram",
      "  participant U as User",
      "  participant D as Daemon",
      "  U->>D: dispatchWorker",
      "  D-->>U: streamUpdate",
      "  Note over U,D: Zero WebView",
    ].join("\n"),
  );
  expect(mermaidSeq.ok).toBe(true);
  expect(mermaidSeq.dialect).toBe("mermaid-sequence");
  expect(mermaidSeq.nodeCount).toBe(2);
  expect(mermaidSeq.edgeCount).toBe(3);
  expect(mermaidSeq.svgSource).toContain("dispatchWorker");
  expect(mermaidSeq.svgSource).toContain("Zero WebView");

  // 3. Visual-explainer XML <ve-flow> + line-based `flow` DSL
  const veXml = compileDiagramToSvg(
    "flow",
    [
      '<ve-flow label="Cache Read">',
      '  <ve-node id="client" at="1 1">Client</ve-node>',
      '  <ve-node id="db" at="2 1" shape="db" key sub="WAL">SQLite</ve-node>',
      '  <ve-edge from="client" to="db" label="query" key flow />',
      "</ve-flow>",
    ].join("\n"),
  );
  expect(veXml.ok).toBe(true);
  expect(veXml.dialect).toBe("flow-grid");
  expect(veXml.title).toBe("Cache Read");
  expect(veXml.doc!.flowPaths.length).toBe(1);

  const veLine = compileDiagramToSvg(
    "flow",
    [
      'title: Worker Mesh',
      'node a @1,1 box "Orchestrator"',
      'node b @2,1 diamond "Guard"',
      'node c @3,1 db "Store"',
      'edge a ==> b "plan" flow',
      'edge b -.-> c "commit" async',
    ].join("\n"),
  );
  expect(veLine.ok).toBe(true);
  expect(veLine.nodeCount).toBe(3);
  expect(veLine.edgeCount).toBe(2);

  // 4. Cyclic back-edge (`WT --> Check` + `Check -.-> WT`) breaks cycle cleanly with zero empty columns
  const cyclicFlow = compileDiagramToSvg(
    "mermaid",
    [
      "flowchart LR",
      "  Main[主分支] --> WT[隔离 Worktree]",
      "  WT -->|提交| Check{门禁检查}",
      "  Check -.->|打回修复| WT",
      "  Check ==>|通过| Review[合入验收]",
    ].join("\n"),
  );
  expect(cyclicFlow.ok).toBe(true);
  expect(cyclicFlow.nodeCount).toBe(4);
  expect(cyclicFlow.edgeCount).toBe(4);
  expect(cyclicFlow.doc).not.toBeNull();
  // 4 consecutive columns: 4 * 160 + 3 * 96 + 64 = 992px (never inflated with empty columns)
  expect(cyclicFlow.doc!.viewBox.width).toBeLessThanOrEqual(1040);
  expect(cyclicFlow.doc!.viewBox.width).toBeGreaterThanOrEqual(880);
  // Bidirectional edges (`WT --> Check` and `Check -.-> WT`) separate their label pills vertically
  const labelYs = Array.from(
    (cyclicFlow.svgSource ?? "").matchAll(/<text x="[^"]+" y="([^"]+)"[^>]*>(?:提交|打回修复)<\/text>/g),
  ).map((m) => Number.parseFloat(m[1]!));
  expect(labelYs.length).toBe(2);
  expect(Math.abs(labelYs[0]! - labelYs[1]!)).toBeGreaterThanOrEqual(24);

  // Canvas height scaling bounds: baseline 740px width, clamped [240, 520]
  expect(computeCanvasHeight(cyclicFlow.doc!, false)).toBeGreaterThanOrEqual(240);
  expect(computeCanvasHeight(cyclicFlow.doc!, false)).toBeLessThanOrEqual(520);
  const tallDoc = parseSvgDocument('<svg viewBox="0 0 200 400"><rect x="0" y="0" width="200" height="400"/></svg>').doc!;
  expect(computeCanvasHeight(tallDoc, false)).toBe(520);

  // 5. Invalid diagram falls back gracefully
  const bad = compileDiagramToSvg("mermaid", "invalid syntax @@@");
  expect(bad.ok).toBe(false);
  expect(bad.doc).toBeNull();
});

test("C-138: parseUiPreviewSpec & resolveInlineCanvasLanguage handle valid, streaming & malformed inputs", () => {
  expect(resolveInlineCanvasLanguage("svg")).toBe("svg");
  expect(resolveInlineCanvasLanguage("mermaid")).toBe("mermaid");
  expect(resolveInlineCanvasLanguage("flow")).toBe("flow");
  expect(resolveInlineCanvasLanguage("anna-ui")).toBe("anna-ui");
  expect(resolveInlineCanvasLanguage("typescript")).toBeNull();
  expect(resolveInlineCanvasLanguage("json")).toBeNull();

  // Streaming incomplete JSON -> gentle streaming state (not error)
  expect(parseUiPreviewSpec('{"root": {"type": "col"', true).status).toBe("streaming");
  // Final incomplete JSON -> error state
  expect(parseUiPreviewSpec('{"root": {"type": "col"', false).status).toBe("error");
  // Valid spec
  const ok = parseUiPreviewSpec(
    JSON.stringify({ title: "Demo", state: { tab: "a" }, root: { type: "card", label: "Hello" } }),
    false,
  );
  expect(ok.status).toBe("ok");
  expect(ok.spec?.title).toBe("Demo");
});

test("C-138: MarkdownMessage routes svg/mermaid/flow/anna-ui to InlineCanvasCard with zoom, source toggle, lightbox, live UI state & 0-commit GPU animation", async () => {
  const app = await open("./inlineCanvas.fixture.tsx", {
    width: 960,
    height: 760,
    platform: "windows",
    reducedMotion: false,
    clock: {},
  });

  // 1. SVG fenced block renders InlineCanvasCard + plain `ts` block stays normal md-code-block
  expect(app.layout("id:inline-canvas-card-svg")).not.toBeNull();
  expect(app.layout("id:inline-canvas-surface")).not.toBeNull();
  expect(app.layout("id:md-code-block")).not.toBeNull();
  expect(app.texts()).toContain("SVG");
  expect(app.texts()).toContain("100%");

  // C-050 zero-cut proof: running GPU flow particle animation incurs 0 JS commits & 0 layouts
  const clock = app.clock!;
  clock.pause();
  const c0 = app.workCounts();
  await clock.runFor(600);
  const c1 = app.workCounts();
  expect(c1.commits - c0.commits).toBe(0);
  expect(c1.layouts - c0.layouts).toBe(0);
  clock.resume();

  // Zoom + -> 125%, reset -> 100%
  await app.press("id:inline-canvas-zoom-in");
  expect(app.texts()).toContain("125%");
  await app.press("id:inline-canvas-zoom-reset");
  expect(app.texts()).toContain("100%");

  // Graphic <-> Source toggle preserves exact card height (zero height jump, internal vertical scroll)
  const cardBeforeSource = app.layout("id:inline-canvas-card-svg")!;
  await app.press("id:inline-canvas-mode-source");
  expect(app.layout("id:inline-canvas-source-view")).not.toBeNull();
  expect(app.layout("id:inline-canvas-source-scroll")).not.toBeNull();
  expect(app.layout("id:inline-canvas-surface")).toBeNull();
  const cardInSource = app.layout("id:inline-canvas-card-svg")!;
  expect(cardInSource.height).toBe(cardBeforeSource.height);
  await app.press("id:inline-canvas-mode-graphic");
  expect(app.layout("id:inline-canvas-surface")).not.toBeNull();
  expect(app.layout("id:inline-canvas-card-svg")!.height).toBe(cardBeforeSource.height);

  // Fullscreen Lightbox open & close
  await app.press("id:inline-canvas-fullscreen-btn");
  expect(app.layout("id:inline-canvas-lightbox")).not.toBeNull();
  expect(app.layout("id:inline-canvas-lightbox-surface")).not.toBeNull();
  await app.press("id:inline-canvas-lightbox-close");
  expect(app.layout("id:inline-canvas-lightbox")).toBeNull();

  // 2. Mermaid diagram renders cleanly
  await app.press("id:fixture-tab-mermaid");
  expect(app.layout("id:inline-canvas-card-mermaid")).not.toBeNull();
  expect(app.layout("id:inline-canvas-surface")).not.toBeNull();
  expect(app.texts()).toContain("Diagram");

  // 3. Visual-explainer `flow` diagram renders cleanly with title
  await app.press("id:fixture-tab-flow");
  expect(app.layout("id:inline-canvas-card-flow")).not.toBeNull();
  expect(app.layout("id:inline-canvas-surface")).not.toBeNull();
  expect(app.texts()).toContain("Request Pipeline");

  // 4. `anna-ui` interactive declarative UI preview: state switches live on click + reacts to theme toggle
  await app.press("id:fixture-tab-anna-ui");
  expect(app.layout("id:inline-canvas-card-anna-ui")).not.toBeNull();
  expect(app.layout("id:anna-ui-preview-root")).not.toBeNull();
  expect(app.texts()).toContain("全局编排预览");
  expect(app.layout("id:anna-ui-automerge-on-badge")).toBeNull();

  // Toggle interactive button -> conditional badge appears
  await app.press("id:anna-ui-toggle-automerge");
  expect(app.layout("id:anna-ui-automerge-on-badge")).not.toBeNull();

  // Switching long anna-ui JSON to source mode keeps card height bounded & equal (no vertical blow-up)
  const uiCardBeforeSource = app.layout("id:inline-canvas-card-anna-ui")!;
  await app.press("id:inline-canvas-mode-source");
  const uiCardInSource = app.layout("id:inline-canvas-card-anna-ui")!;
  expect(uiCardInSource.height).toBe(uiCardBeforeSource.height);
  await app.press("id:inline-canvas-mode-graphic");

  // Click rail item -> switches live page to Roles preview
  await app.press("id:anna-ui-item-roles");
  expect(app.accessibility("id:anna-ui-item-roles")?.selected).toBe(true);
  expect(app.texts()).toContain("角色模板预览");

  // Toggle dark/light theme live and verify `anna-ui` container cards update reactively
  const normHex = (raw?: string | null) =>
    raw ? raw.toLowerCase().replace(/^#([0-9a-f]{6})ff$/, "#$1") : undefined;
  const lightPalette = resolveThemePalette("light", "ocean", "ocean", 8);
  const darkPalette = resolveThemePalette("dark", "ocean", "ocean", 8);
  expect(normHex(app.viewStyle("id:anna-ui-stage-card")?.backgroundColor)).toBe(
    normHex(lightPalette.bgFloatingPane),
  );
  await app.press("id:fixture-toggle-theme");
  expect(app.texts()).toContain("dark");
  expect(normHex(app.viewStyle("id:anna-ui-stage-card")?.backgroundColor)).toBe(
    normHex(darkPalette.bgFloatingPane),
  );

  // 5. Streaming incomplete `anna-ui` shows calm placeholder (no error banner)
  await app.press("id:fixture-tab-streaming-ui");
  expect(app.layout("id:inline-canvas-streaming-placeholder")).not.toBeNull();
  expect(app.layout("id:inline-canvas-error-banner")).toBeNull();

  // 6. Malformed `mermaid` degrades gracefully to error banner + source view
  await app.press("id:fixture-tab-invalid-mermaid");
  expect(app.layout("id:inline-canvas-error-banner")).not.toBeNull();
  expect(app.layout("id:inline-canvas-source-view")).not.toBeNull();
});
