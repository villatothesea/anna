import { expect, open, test } from "nsh/test";
import type { CanvasRenderingContext2D } from "nsh";
import { resolveThemePalette } from "../../theme/nord";
import { detectTrailingUnclosedCodeFence } from "../MarkdownMessage";
import { compileDiagramToSvg, estimateTextWidthPx, splitLabelLines } from "./flowEngine";
import {
  computeCanvasHeight,
  computeLightboxDimensions,
  computeLightboxFitZoom,
  MIN_INLINE_DIAGRAM_SCALE,
  resolveInlineCanvasLanguage,
  stepCanvasWheelZoom,
} from "./InlineCanvasCard";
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

test("C-262: Mermaid CJK multiline \\n & <br/> rendering, non-overlapping node & subgraph boxes, edge quote stripping & readable default scale", () => {
  // 1. Line splitting normalizes literal \n, real newlines, <br/> and outer quotes
  expect(splitLabelLines('"第一行\\n第二行"')).toEqual(["第一行", "第二行"]);
  expect(splitLabelLines("前端界面<br/>桌面渲染<BR>引擎")).toEqual(["前端界面", "桌面渲染", "引擎"]);

  // 2. Complex CJK architecture diagram with multiline labels, multiple subgraphs & quoted edge labels
  const compiled = compileDiagramToSvg(
    "mermaid",
    [
      "flowchart TD",
      '  subgraph Desktop["桌面端 Native UI\\n(D2D + QuickJS)"]',
      '    A["ANNA 全局总控对话面板\\n流式渲染与侧栏协作"] -->|"JSON-RPC 双向同步"| B["原生矢量画布引擎<br/>中文自适应排版"]',
      "  end",
      '  subgraph Daemon["核心守护进程\\n(annad + SQLite)"]',
      '    C["多路 CLI 并发调度器\\n热复用与进程树隔离"] -- "WAL 增量落盘" --> D[("本地 SQLite 数据库\\n零破坏迁移")]',
      "  end",
      '  B -->|"派发任务"| C',
      '  C -.->|"事件回推"| A',
    ].join("\n"),
  );

  expect(compiled.ok).toBe(true);
  expect(compiled.doc).not.toBeNull();
  expect(compiled.layoutMeta).toBeDefined();
  const svg = compiled.svgSource ?? "";
  const meta = compiled.layoutMeta!;

  // No literal \n or raw <br/> leaks into rendered SVG text
  expect(svg).not.toContain("\\n");
  expect(svg.toLowerCase()).not.toContain("<br");
  expect(svg).toContain("<tspan");

  // Multiline node labels & subgraph titles parsed into real separate lines
  expect(meta.nodes.A!.lines).toEqual(["ANNA 全局总控对话面板", "流式渲染与侧栏协作"]);
  expect(meta.nodes.B!.lines).toEqual(["原生矢量画布引擎", "中文自适应排版"]);
  expect(meta.groups.length).toBe(2);
  expect(meta.groups[0]!.lines).toEqual(["桌面端 Native UI", "(D2D + QuickJS)"]);

  // Edge labels strip surrounding quotes completely
  const edgeLabels = meta.edges.map((e) => e.label).filter(Boolean);
  expect(edgeLabels).toContain("JSON-RPC 双向同步");
  expect(edgeLabels).toContain("WAL 增量落盘");
  expect(edgeLabels).toContain("派发任务");
  expect(edgeLabels).toContain("事件回推");
  for (const lbl of edgeLabels) {
    expect(lbl!.startsWith('"')).toBe(false);
    expect(lbl!.endsWith('"')).toBe(false);
  }
  expect(svg).not.toContain('&quot;JSON-RPC 双向同步&quot;');
  expect(svg).toContain(">JSON-RPC 双向同步<");

  // Every node box generously encloses its widest measured CJK line (zero text overflow)
  const nodeList = Object.values(meta.nodes);
  for (const n of nodeList) {
    const maxLineW = Math.max(...n.lines.map((l) => estimateTextWidthPx(l, 13.5, true)));
    expect(n.width).toBeGreaterThanOrEqual(maxLineW + 24);
  }

  // Zero bounding-box overlap between any pair of nodes
  for (let i = 0; i < nodeList.length; i++) {
    for (let j = i + 1; j < nodeList.length; j++) {
      const a = nodeList[i]!;
      const b = nodeList[j]!;
      const overlapX = a.x < b.x + b.width && b.x < a.x + a.width;
      const overlapY = a.y < b.y + b.height && b.y < a.y + a.height;
      expect(overlapX && overlapY).toBe(false);
    }
  }

  // Zero bounding-box overlap between disjoint subgraphs
  const [g0, g1] = meta.groups;
  const grpOverlapX = g0!.x < g1!.x + g1!.width && g1!.x < g0!.x + g0!.width;
  const grpOverlapY = g0!.y < g1!.y + g1!.height && g1!.y < g0!.y + g0!.height;
  expect(grpOverlapX && grpOverlapY).toBe(false);

  // Readable default inline scale floor prevents huge diagrams from shrinking into ant-sized text
  const hugeFit = computeSvgViewportFit(
    { x: 0, y: 0, width: 1800, height: 1400 },
    { width: 720, height: 480 },
    { zoom: 1, padding: 14, minFitScale: MIN_INLINE_DIAGRAM_SCALE, alignOverflow: "top-center" },
  );
  expect(hugeFit.fitScale).toBeLessThan(0.5);
  expect(Math.abs(hugeFit.scale - MIN_INLINE_DIAGRAM_SCALE)).toBeLessThan(0.01);
  expect(hugeFit.ty).toBeGreaterThanOrEqual(14); // top entry stays visible instead of cropping top+bottom

  // Trailing unclosed fence detector accurately distinguishes streaming open vs closed fences
  expect(detectTrailingUnclosedCodeFence("Intro\n```mermaid\nflowchart TD\n  A --> B")).toEqual({
    language: "mermaid",
    code: "flowchart TD\n  A --> B",
  });
  expect(detectTrailingUnclosedCodeFence("Intro\n```mermaid\nflowchart TD\n  A --> B\n```\nDone")).toBeNull();
});

test("C-262: Lightbox dimensions (~92% viewport), fit zoom & smooth wheel zoom helpers", () => {
  const dims1440 = computeLightboxDimensions({ width: 1440, height: 900 });
  expect(dims1440.width / 1440).toBeGreaterThanOrEqual(0.9);
  expect(dims1440.width / 1440).toBeLessThanOrEqual(0.94);
  expect(dims1440.height / 900).toBeGreaterThanOrEqual(0.9);
  expect(dims1440.height / 900).toBeLessThanOrEqual(0.94);

  const dims1920 = computeLightboxDimensions({ width: 1920, height: 1080 });
  // No 1080px maxWidth cap — scales cleanly to ~92% of 1920px wide screens
  expect(dims1920.width).toBeGreaterThanOrEqual(1700);
  expect(dims1920.height).toBeGreaterThanOrEqual(960);

  // Smooth wheel zoom respects 25%–300% bounds
  expect(stepCanvasWheelZoom(1, -2, "lines")).toBeGreaterThan(1);
  expect(stepCanvasWheelZoom(1, 2, "lines")).toBeLessThan(1);
  expect(stepCanvasWheelZoom(0.25, 10, "lines")).toBe(0.25);
  expect(stepCanvasWheelZoom(3.0, -10, "lines")).toBe(3.0);
  expect(stepCanvasWheelZoom(1, -40, "points")).toBeGreaterThan(1);

  // Fit-to-viewport helper fits large diagrams below 100% and caps tiny diagrams at 150%
  expect(computeLightboxFitZoom({ width: 2200, height: 1600 }, { width: 1200, height: 740 })).toBeLessThan(0.6);
  expect(computeLightboxFitZoom({ width: 200, height: 120 }, { width: 1200, height: 740 })).toBe(1.5);
});

test("C-262: Streaming unclosed Mermaid maintains zero height jitter and lightbox renders at ~92% viewport with zoom, pan, fit & Esc", async () => {
  const app = await open("./inlineCanvas.fixture.tsx", {
    width: 1280,
    height: 820,
    platform: "windows",
    reducedMotion: true,
  });

  // 1. Streaming unclosed Mermaid stays locked at a calm fixed height across token growth
  await app.press("id:fixture-tab-streaming-mermaid");
  expect(app.layout("id:inline-canvas-streaming-placeholder")).not.toBeNull();
  expect(app.layout("id:inline-canvas-surface")).toBeNull();
  expect(app.layout("id:inline-canvas-error-banner")).toBeNull();
  const h0 = app.layout("id:inline-canvas-card-mermaid")!.height;

  // Step 1 (more lines, still unclosed) -> exact same card height (0px jitter)
  await app.press("id:fixture-stream-next");
  expect(app.layout("id:inline-canvas-streaming-placeholder")).not.toBeNull();
  expect(app.layout("id:inline-canvas-surface")).toBeNull();
  const h1 = app.layout("id:inline-canvas-card-mermaid")!.height;
  expect(h1).toBe(h0);

  // Step 2 (multi-subgraph partial code, still unclosed) -> still exact same card height
  await app.press("id:fixture-stream-next");
  expect(app.layout("id:inline-canvas-streaming-placeholder")).not.toBeNull();
  expect(app.layout("id:inline-canvas-surface")).toBeNull();
  const h2 = app.layout("id:inline-canvas-card-mermaid")!.height;
  expect(h2).toBe(h0);

  // Step 3 (closing fence arrives while trailing message text still streams) -> smooth switch to graphic
  await app.press("id:fixture-stream-next");
  expect(app.layout("id:inline-canvas-streaming-placeholder")).toBeNull();
  expect(app.layout("id:inline-canvas-error-banner")).toBeNull();
  expect(app.layout("id:inline-canvas-surface")).not.toBeNull();

  // 2. Fullscreen ~92% viewport lightbox on complex CJK Mermaid diagram
  await app.press("id:fixture-tab-cjk-mermaid");
  expect(app.layout("id:inline-canvas-card-mermaid")).not.toBeNull();
  expect(app.layout("id:inline-canvas-surface")).not.toBeNull();

  await app.press("id:inline-canvas-fullscreen-btn");
  const lb = app.layout("id:inline-canvas-lightbox");
  const lbViewport = app.layout("id:inline-canvas-lightbox-viewport");
  expect(lb).not.toBeNull();
  expect(lbViewport).not.toBeNull();
  // Occupies >= 88% (target 92%) of both viewport width and height
  expect(lb!.width / 1280).toBeGreaterThanOrEqual(0.88);
  expect(lb!.width / 1280).toBeLessThanOrEqual(0.96);
  expect(lb!.height / 820).toBeGreaterThanOrEqual(0.88);
  expect(lb!.height / 820).toBeLessThanOrEqual(0.96);
  expect(lbViewport!.height).toBeGreaterThanOrEqual(lb!.height - 60);

  // C-265: Immediate first-press left-mouse drag pans immediately WITHOUT requiring a prior activation click
  const parsePan = (raw?: string | null) => {
    const [x, y] = (raw ?? "0,0").split(",").map((s) => Number.parseFloat(s));
    return { x: Number.isFinite(x) ? x! : 0, y: Number.isFinite(y) ? y! : 0 };
  };
  expect(parsePan(app.accessibility("id:inline-canvas-lightbox-viewport")?.value)).toEqual({ x: 0, y: 0 });
  await app.drag("id:inline-canvas-lightbox-viewport", { x: 90, y: -45 });
  const firstPan = parsePan(app.accessibility("id:inline-canvas-lightbox-viewport")?.value);
  expect(Math.abs(firstPan.x)).toBeGreaterThanOrEqual(40);
  expect(Math.abs(firstPan.y)).toBeGreaterThanOrEqual(20);
  expect(app.layout("id:inline-canvas-lightbox")).not.toBeNull();

  // Zoom controls: reset 100% (also resets pan to 0,0), +, -, wheel smooth zoom, and fit-to-viewport
  const readLbZoomPct = () => {
    const pcts = app.texts().filter((s) => /^\d+%$/.test(s));
    return Number.parseInt(pcts[pcts.length - 1] ?? "0", 10);
  };

  await app.press("id:inline-canvas-lb-zoom-reset");
  expect(readLbZoomPct()).toBe(100);
  expect(parsePan(app.accessibility("id:inline-canvas-lightbox-viewport")?.value)).toEqual({ x: 0, y: 0 });

  await app.press("id:inline-canvas-lb-zoom-in");
  expect(readLbZoomPct()).toBe(125);

  await app.press("id:inline-canvas-lb-zoom-out");
  await app.press("id:inline-canvas-lb-zoom-out");
  expect(readLbZoomPct()).toBe(75);

  // Wheel zoom in lightbox smoothly increases zoom
  await app.wheel("id:inline-canvas-lightbox-viewport", { y: -3 });
  const wheelPct = readLbZoomPct();
  expect(wheelPct).toBeGreaterThan(75);

  // Fit-to-viewport button works cleanly
  await app.press("id:inline-canvas-lb-zoom-fit");
  const fitPct = readLbZoomPct();
  expect(fitPct).toBeGreaterThanOrEqual(25);
  expect(fitPct).toBeLessThanOrEqual(300);

  // Second drag after reset also pans smoothly
  await app.drag("id:inline-canvas-lightbox-viewport", { x: -70, y: 40 });
  const secondPan = parsePan(app.accessibility("id:inline-canvas-lightbox-viewport")?.value);
  expect(secondPan.x).toBeLessThanOrEqual(-30);
  expect(secondPan.y).toBeGreaterThanOrEqual(15);

  // Graphic <-> Source toggle inside fullscreen lightbox preserves full-screen height
  await app.press("id:inline-canvas-lb-mode-source");
  expect(app.layout("id:inline-canvas-lb-source-view")).not.toBeNull();
  expect(app.layout("id:inline-canvas-lightbox")!.height).toBe(lb!.height);
  await app.press("id:inline-canvas-lb-mode-graphic");
  expect(app.layout("id:inline-canvas-lightbox-surface")).not.toBeNull();

  // Esc key closes the lightbox cleanly
  await app.keyboard.press("escape");
  expect(app.layout("id:inline-canvas-lightbox")).toBeNull();
});

test("C-263: Compound subgraph direction LR/TD, non-overlapping subgraph frames (>=24px gap), side-corridor back-edges & zero title occlusion", () => {
  const overlap = (
    a: { x: number; y: number; width: number; height: number },
    b: { x: number; y: number; width: number; height: number },
    pad = 0,
  ) =>
    a.x < b.x + b.width + pad &&
    b.x < a.x + a.width + pad &&
    a.y < b.y + b.height + pad &&
    b.y < a.y + a.height + pad;

  // 1. Realistic multi-subgraph TD architecture with inner `direction LR`, intra-group & cross-layer back-edges
  const compiled = compileDiagramToSvg(
    "mermaid",
    [
      "flowchart TD",
      '  O["ANNA 全局总控\\n(编排与验收)"]',
      '  subgraph S1["1. 派单与契约层"]',
      "    direction LR",
      '    P1["任务拆解\\nC-xxx 轮次卡"] -->|"生成规格"| P2["派单契约\\nAllowed Paths"]',
      "  end",
      '  subgraph S2["2. 隔离执行层"]',
      "    direction LR",
      '    D1["Git Worktree\\n独立分支"] -->|"拉起 CLI"| D2["项目 Worker\\n代码施工"] -->|"自跑校验"| D3["无头单测\\n与护栏门禁"]',
      '    D3 -.->|"打回修复"| D2',
      "  end",
      '  subgraph S3["3. 合并验收层"]',
      "    direction LR",
      '    M1["MergePipeline\\n串行互斥锁"] -->|"合入主干"| M2["便携版发版\\n与归档"]',
      "  end",
      '  subgraph S4["4. 韧性守护层"]',
      "    direction LR",
      '    HP["心跳与自愈\\nReaper 守护"]',
      "  end",
      '  O -->|"派单指令"| P1',
      '  P2 -->|"创建工作区"| D1',
      '  D3 -->|"提交交接"| M1',
      '  M1 -->|"合入回报"| O',
      '  M2 -.->|"巡检注册"| HP',
      '  HP -.->|"超时恢复"| P2',
    ].join("\n"),
  );

  expect(compiled.ok).toBe(true);
  expect(compiled.doc).not.toBeNull();
  expect(compiled.layoutMeta).toBeDefined();
  const meta = compiled.layoutMeta!;
  const svg = compiled.svgSource ?? "";

  // ① `direction LR` subgraphs expand horizontally: x strictly increasing, y centers aligned
  const p1 = meta.nodes.P1!;
  const p2 = meta.nodes.P2!;
  expect(p1.x + p1.width).toBeLessThan(p2.x);
  expect(Math.abs((p1.y + p1.height / 2) - (p2.y + p2.height / 2))).toBeLessThanOrEqual(4);

  const d1 = meta.nodes.D1!;
  const d2 = meta.nodes.D2!;
  const d3 = meta.nodes.D3!;
  expect(d1.x + d1.width).toBeLessThan(d2.x);
  expect(d2.x + d2.width).toBeLessThan(d3.x);
  expect(Math.abs((d1.y + d1.height / 2) - (d2.y + d2.height / 2))).toBeLessThanOrEqual(4);
  expect(Math.abs((d2.y + d2.height / 2) - (d3.y + d3.height / 2))).toBeLessThanOrEqual(4);

  const m1 = meta.nodes.M1!;
  const m2 = meta.nodes.M2!;
  expect(m1.x + m1.width).toBeLessThan(m2.x);
  expect(Math.abs((m1.y + m1.height / 2) - (m2.y + m2.height / 2))).toBeLessThanOrEqual(4);

  // ② All 4 non-nested subgraph bounding frames have zero overlap and >= 24px separation gap
  expect(meta.groups.length).toBe(4);
  for (let i = 0; i < meta.groups.length; i++) {
    for (let j = i + 1; j < meta.groups.length; j++) {
      const gA = meta.groups[i]!;
      const gB = meta.groups[j]!;
      expect(overlap(gA, gB, 24)).toBe(false);
    }
  }
  // Standalone node O also never overlaps any subgraph frame
  const nodeO = meta.nodes.O!;
  for (const g of meta.groups) {
    expect(overlap(nodeO, g, 16)).toBe(false);
  }

  // All pairs of nodes never overlap
  const allNodes = Object.values(meta.nodes);
  for (let i = 0; i < allNodes.length; i++) {
    for (let j = i + 1; j < allNodes.length; j++) {
      expect(overlap(allNodes[i]!, allNodes[j]!, 0)).toBe(false);
    }
  }

  // ③ Cross-layer upward back-edges route via rounded outer side corridors (`Q` curves) away from center spine
  const backM1ToO = meta.edges.find((e) => e.from === "M1" && e.to === "O");
  const backHpToP2 = meta.edges.find((e) => e.from === "HP" && e.to === "P2");
  expect(backM1ToO?.isBackEdge).toBe(true);
  expect(backHpToP2?.isBackEdge).toBe(true);
  expect(svg).toContain("Q");

  // ④ Zero edge label rectangle intersects any subgraph title rectangle (or any node box, or another label)
  const labeledEdges = meta.edges.filter((e) => Boolean(e.labelRect));
  expect(labeledEdges.length).toBeGreaterThanOrEqual(8);
  for (const e of labeledEdges) {
    const lr = e.labelRect!;
    for (const g of meta.groups) {
      expect(overlap(lr, g.titleRect, 0)).toBe(false);
    }
    for (const n of allNodes) {
      expect(overlap(lr, n, 0)).toBe(false);
    }
  }
  for (let i = 0; i < labeledEdges.length; i++) {
    for (let j = i + 1; j < labeledEdges.length; j++) {
      expect(overlap(labeledEdges[i]!.labelRect!, labeledEdges[j]!.labelRect!, 0)).toBe(false);
    }
  }

  // 2. Dual check: outer `flowchart LR` containing vertical `direction TD` subgraphs
  const lrWithTd = compileDiagramToSvg(
    "mermaid",
    [
      "flowchart LR",
      '  subgraph Left["前端输入"]',
      "    direction TD",
      '    U1["用户输入"] --> U2["参数校验"]',
      "  end",
      '  subgraph Right["后端落盘"]',
      "    direction TD",
      '    B1["事务执行"] --> B2["索引更新"]',
      '    B2 -.->|"重试"| B1',
      "  end",
      '  U2 -->|"RPC"| B1',
    ].join("\n"),
  );
  expect(lrWithTd.ok).toBe(true);
  const lm = lrWithTd.layoutMeta!;
  // Vertical inside each TD subgraph: y increases, x centers aligned
  expect(lm.nodes.U1!.y + lm.nodes.U1!.height).toBeLessThan(lm.nodes.U2!.y);
  expect(
    Math.abs((lm.nodes.U1!.x + lm.nodes.U1!.width / 2) - (lm.nodes.U2!.x + lm.nodes.U2!.width / 2)),
  ).toBeLessThanOrEqual(4);
  expect(lm.nodes.B1!.y + lm.nodes.B1!.height).toBeLessThan(lm.nodes.B2!.y);
  // Outer LR: Left subgraph is strictly to the left of Right subgraph with >= 24px gap
  const gLeft = lm.groups.find((g) => g.id === "Left")!;
  const gRight = lm.groups.find((g) => g.id === "Right")!;
  expect(gLeft.x + gLeft.width + 24).toBeLessThanOrEqual(gRight.x);
  // No edge label overlaps either subgraph title
  for (const e of lm.edges) {
    if (!e.labelRect) continue;
    for (const g of lm.groups) {
      expect(overlap(e.labelRect, g.titleRect, 0)).toBe(false);
    }
  }
});

test("C-265: Isolated nodes in direction LR subgraphs expand horizontally, fan-in/fan-out edge labels have zero overlap & all corridor labels fit inside viewBox", () => {
  const overlap = (
    a: { x: number; y: number; width: number; height: number },
    b: { x: number; y: number; width: number; height: number },
    pad = 0,
  ) =>
    a.x < b.x + b.width + pad &&
    b.x < a.x + a.width + pad &&
    a.y < b.y + b.height + pad &&
    b.y < a.y + a.height + pad;

  const compiled = compileDiagramToSvg(
    "mermaid",
    [
      "flowchart TD",
      '  subgraph S_ACTORS["1. 协作主体层"]',
      "    direction LR",
      '    A_ANNA["ANNA 全局总控\\n统筹调度"]',
      '    A_WORKER["项目 Worker\\n隔离执行"]',
      '    A_PLUGIN["桌面端插件\\n独立窗口"]',
      "  end",
      '  G_MCP["MCP Gateway & 上下文路由器\\n权限鉴权与领域分发"]',
      '  subgraph S_LAYERS["2. 四层记忆与上下文挂载"]',
      "    direction LR",
      '    L0["L0 身份与全局红线"]',
      '    L1["L1 轮次契约快照"]',
      '    L2["L2 全局长期记忆"]',
      '    L3["L3 聚焦项目知识"]',
      "  end",
      '  A_ANNA -->|"MCP 调用"| G_MCP',
      '  A_WORKER -->|"受限 MCP 调用"| G_MCP',
      '  A_PLUGIN -->|"Host API / MCP"| G_MCP',
      '  G_MCP -->|"按活跃领域挂载"| L0',
      '  G_MCP -->|"首轮快照冻结"| L1',
      '  G_MCP -->|"Top-K 命中摘要"| L2',
      '  G_MCP -->|"仅挂载当前聚焦项目"| L3',
      '  L3 -.->|"反哺后续 1x / 跨轮全局记忆复用"| A_ANNA',
    ].join("\n"),
  );

  expect(compiled.ok).toBe(true);
  expect(compiled.doc).not.toBeNull();
  expect(compiled.layoutMeta).toBeDefined();
  const meta = compiled.layoutMeta!;
  const vb = compiled.doc!.viewBox;

  // 1. Isolated nodes in `S_ACTORS` (`direction LR`) expand horizontally: same row y, strictly increasing x
  const actors = [meta.nodes.A_ANNA!, meta.nodes.A_WORKER!, meta.nodes.A_PLUGIN!];
  for (let i = 0; i < actors.length - 1; i++) {
    expect(actors[i]!.x + actors[i]!.width).toBeLessThan(actors[i + 1]!.x);
    expect(
      Math.abs((actors[i]!.y + actors[i]!.height / 2) - (actors[i + 1]!.y + actors[i + 1]!.height / 2)),
    ).toBeLessThanOrEqual(4);
  }

  // 2. Isolated nodes in `S_LAYERS` (`direction LR`, 4 nodes) expand horizontally on one row: y aligned, x strictly increasing
  const layers = [meta.nodes.L0!, meta.nodes.L1!, meta.nodes.L2!, meta.nodes.L3!];
  for (let i = 0; i < layers.length - 1; i++) {
    expect(layers[i]!.x + layers[i]!.width).toBeLessThan(layers[i + 1]!.x);
    expect(
      Math.abs((layers[i]!.y + layers[i]!.height / 2) - (layers[i + 1]!.y + layers[i + 1]!.height / 2)),
    ).toBeLessThanOrEqual(4);
  }

  // 3. All 8 converging/diverging/corridor edge label rectangles have STRICTLY ZERO pairwise overlap
  //    and zero overlap against any node box or subgraph title rectangle
  const labeledEdges = meta.edges.filter((e) => Boolean(e.labelRect));
  expect(labeledEdges.length).toBe(8);
  const allNodes = Object.values(meta.nodes);
  for (let i = 0; i < labeledEdges.length; i++) {
    const ri = labeledEdges[i]!.labelRect!;
    for (let j = i + 1; j < labeledEdges.length; j++) {
      expect(overlap(ri, labeledEdges[j]!.labelRect!, 0)).toBe(false);
    }
    for (const g of meta.groups) {
      expect(overlap(ri, g.titleRect, 0)).toBe(false);
    }
    for (const n of allNodes) {
      expect(overlap(ri, n, 0)).toBe(false);
    }

    // 4. Every edge label (including outermost side-corridor back-edge label) fits 100% inside final viewBox
    expect(ri.x).toBeGreaterThanOrEqual(vb.x + 8);
    expect(ri.y).toBeGreaterThanOrEqual(vb.y + 8);
    expect(ri.x + ri.width).toBeLessThanOrEqual(vb.x + vb.width - 8);
    expect(ri.y + ri.height).toBeLessThanOrEqual(vb.y + vb.height - 8);
  }

  // Corridor back-edge specifically verified as present and fully unclipped
  const backEdge = meta.edges.find((e) => e.from === "L3" && e.to === "A_ANNA");
  expect(backEdge?.isBackEdge).toBe(true);
  expect(backEdge?.labelRect).toBeDefined();
  expect(backEdge!.labelRect!.x + backEdge!.labelRect!.width).toBeLessThanOrEqual(vb.x + vb.width - 16);
});
