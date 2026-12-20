import { expect, open, test } from "nsh/test";
import {
  composeHierarchicalListMarker,
  estimateMarkdownMarkerWidthPx,
  extractExplicitMultilevelNumber,
  extractHeadingNumberPrefix,
  MARKDOWN_LIST_INDENT_STEP_PX,
  MARKDOWN_MARKER_GAP_PX,
  preprocessExplicitMultilevelListMarkdown,
  resolveDynamicHierarchicalIndentPx,
  resolveHierarchicalIndentPx,
  resolveHierarchicalMarkerLayout,
} from "../../../../packages/shared/src/markdown-numbering";
import { resolveThemePalette } from "../theme/nord";
import {
  buildEnrichedMarkdownDocument,
  createStreamingBlockReuseCache,
  type HierarchicalListEntry,
} from "./MarkdownMessage";

function getOrderedEntries(markdown: string): Extract<HierarchicalListEntry, { kind: "ordered" }>[] {
  const { doc } = buildEnrichedMarkdownDocument(markdown, {});
  const out: Extract<HierarchicalListEntry, { kind: "ordered" }>[] = [];
  for (const block of doc.blocks) {
    if (block.type === "custom" && block.name === "anna-numbered-list" && Array.isArray(block.data)) {
      for (const entry of block.data as HierarchicalListEntry[]) {
        if (entry.kind === "ordered") out.push(entry);
      }
    }
  }
  return out;
}

test("Shared hierarchical numbering helpers: heading extraction, nesting, explicit preservation & stepped indent", () => {
  expect(extractHeadingNumberPrefix("2. 架构设计")).toBe("2");
  expect(extractHeadingNumberPrefix("1、总体目标")).toBe("1");
  expect(extractHeadingNumberPrefix("2.1 子模块")).toBe("2.1");
  expect(extractHeadingNumberPrefix("普通无编号标题")).toBeNull();
  expect(extractHeadingNumberPrefix("2026. 年度复盘")).toBeNull();

  expect(extractExplicitMultilevelNumber("2.1 核心模块")).toEqual({
    marker: "2.1",
    level: 2,
    rest: "核心模块",
  });
  expect(extractExplicitMultilevelNumber("1.1.2 细节")).toEqual({
    marker: "1.1.2",
    level: 3,
    rest: "细节",
  });
  expect(extractExplicitMultilevelNumber("3.14ms 延迟")).toBeNull();
  expect(extractExplicitMultilevelNumber("127.0.0.1:8080")).toBeNull();

  // Dynamic first-char column alignment (no hardcoded 0 / 28 / 64 table):
  // Every child indent equals the cumulative rendered width of all ancestor markers + gaps.
  const lv1 = resolveHierarchicalMarkerLayout(1);
  const lv2 = resolveHierarchicalMarkerLayout(2);
  const lv3 = resolveHierarchicalMarkerLayout(3);
  expect(lv1.indentPx).toBe(0);
  expect(lv1.markerWidthPx).toBe(estimateMarkdownMarkerWidthPx("1."));
  expect(lv1.markerGapPx).toBe(MARKDOWN_MARKER_GAP_PX);
  expect(lv1.bodyStartPx).toBe(lv1.markerWidthPx + MARKDOWN_MARKER_GAP_PX);
  expect(lv2.indentPx).toBe(lv1.bodyStartPx);
  expect(lv2.markerWidthPx).toBe(estimateMarkdownMarkerWidthPx("1.1"));
  expect(lv3.indentPx).toBe(lv2.bodyStartPx);
  expect(lv3.markerWidthPx).toBe(estimateMarkdownMarkerWidthPx("1.1.1"));
  expect(resolveHierarchicalIndentPx(1)).toBe(0);
  expect(resolveHierarchicalIndentPx(2)).toBe(MARKDOWN_LIST_INDENT_STEP_PX);
  expect(resolveHierarchicalIndentPx(3)).toBe(lv2.bodyStartPx);

  // Longer prefixes produce strictly wider dynamic indents than shorter prefixes
  const indentAfterShort = resolveDynamicHierarchicalIndentPx(["1.", "1.1", "1.1.2"]);
  const indentAfterLong = resolveDynamicHierarchicalIndentPx(["1.", "1.1", "1.1.2", "1.1.2.1"]);
  const indentAfterBullet = resolveDynamicHierarchicalIndentPx(["1.", "1.1", "1.1.2", "1.1.2.1", "•"]);
  expect(indentAfterLong).toBe(indentAfterShort + estimateMarkdownMarkerWidthPx("1.1.2.1") + MARKDOWN_MARKER_GAP_PX);
  expect(indentAfterBullet).toBe(indentAfterLong + estimateMarkdownMarkerWidthPx("•") + MARKDOWN_MARKER_GAP_PX);

  // Already explicit multi-level prefix never double-stacks under heading `2`
  const noDup = composeHierarchicalListMarker({
    parentPrefix: "2",
    itemIndex: 1,
    explicitMultilevel: "2.1",
  });
  expect(noDup.marker).toBe("2.1");
  expect(noDup.indentPx).toBe(resolveDynamicHierarchicalIndentPx(["2."]));
  expect(noDup.markerWidthPx).toBe(estimateMarkdownMarkerWidthPx("2.1"));
  expect(noDup.markerGapPx).toBe(MARKDOWN_MARKER_GAP_PX);
  expect(noDup.preservedExplicit).toBe(true);
});

test("Desktop MarkdownMessage AST: numbered heading `### 2.` converts child `1.` `2.` to `2.1` `2.2`, nests `1.1.1`, and avoids `2.2.1` duplication", () => {
  const indentLv2 = resolveDynamicHierarchicalIndentPx(["1."]);
  const indentLv3 = resolveDynamicHierarchicalIndentPx(["1.", "1.1"]);

  // 1. Heading `### 2. 核心设计` + top-level `1.` `2.` -> `2.1` `2.2`
  const underHeading = getOrderedEntries(
    [
      "### 2. 核心设计",
      "",
      "1. **引擎层**：负责路径解析与调度",
      "2. 渲染层负责矢量绘制",
    ].join("\n"),
  );
  expect(underHeading.map((e) => e.item.marker)).toEqual(["2.1", "2.2"]);
  expect(underHeading.map((e) => e.item.indentPx)).toEqual([indentLv2, indentLv2]);
  expect(underHeading[0]!.item.startsWithBold).toBe(true);
  expect(underHeading[1]!.item.startsWithBold).toBe(false);

  // 2. 3-level nested ordered list -> `1.`, `1.1`, `1.1.1`, `1.1.2`, `2.`
  const nested = getOrderedEntries(
    [
      "1. 一级主项",
      "   1. 二级子项",
      "      1. 三级细节一",
      "      2. 三级细节二",
      "2. 一级次项",
    ].join("\n"),
  );
  expect(nested.map((e) => e.item.marker)).toEqual(["1.", "1.1", "1.1.1", "1.1.2", "2."]);
  expect(nested.map((e) => e.item.indentPx)).toEqual([0, indentLv2, indentLv3, indentLv3, 0]);

  // 3. Explicit multi-level numbers (`2.1`, `1.1`) preserved without double-prefixing (`2.2.1`)
  const explicitUnderHeading = getOrderedEntries(
    [
      "## 2. 规范检查",
      "",
      "1. 2.1 保留显式编号",
      "2. **2.2 加粗显式编号**",
    ].join("\n"),
  );
  expect(explicitUnderHeading.map((e) => e.item.marker)).toEqual(["2.1", "2.2"]);
  expect(explicitUnderHeading.map((e) => e.item.indentPx)).toEqual([indentLv2, indentLv2]);
  expect(explicitUnderHeading[1]!.item.startsWithBold).toBe(true);

  const explicitParagraphs = getOrderedEntries(
    [
      "## 2. 独立段落显式编号",
      "",
      "2.1 第一条显式说明",
      "",
      "2.1.1 三级显式说明",
    ].join("\n"),
  );
  expect(explicitParagraphs.map((e) => e.item.marker)).toEqual(["2.1", "2.1.1"]);
  expect(explicitParagraphs.map((e) => e.item.indentPx)).toEqual([indentLv2, indentLv3]);

  // 4. Indented explicit multi-level lines (`   1.1`, `   1.2`, `      1.2.1`) under `1.` never glue onto previous line
  const indentedExplicit = getOrderedEntries(
    [
      "1. **改版结构确认**",
      "   1.1 **每页统一全框**：所有子视图统一包在大框内",
      "   1.2 **去碎片卡片**：行间改为 1px 细分割线",
      "      1.2.1 保留全部按钮与标签",
      "2. **下一步验证**",
      "   2.1. 运行全量无头单测",
    ].join("\n"),
  );
  expect(indentedExplicit.map((e) => e.item.marker)).toEqual([
    "1.",
    "1.1",
    "1.2",
    "1.2.1",
    "2.",
    "2.1",
  ]);
  expect(indentedExplicit.map((e) => e.item.indentPx)).toEqual([0, indentLv2, indentLv2, indentLv3, 0, indentLv2]);
  expect(indentedExplicit[0]!.item.startsWithBold).toBe(true);
  expect(indentedExplicit[1]!.item.startsWithBold).toBe(true);
  expect(indentedExplicit[2]!.item.startsWithBold).toBe(true);
  expect(indentedExplicit[3]!.item.startsWithBold).toBe(false);

  // Verify item `1.` body text did NOT swallow `1.1`
  const firstBody = indentedExplicit[0]!.item.bodyBlocks[0];
  expect(firstBody?.type).toBe("paragraph");
  if (firstBody?.type === "paragraph") {
    const plain = firstBody.content
      .map((n) => (n.type === "text" ? n.text : n.type === "strong" ? n.content.map((c) => (c.type === "text" ? c.text : "")).join("") : ""))
      .join("");
    expect(plain).toBe("改版结构确认");
    expect(plain).not.toContain("1.1");
  }

  // 5. Fenced code blocks containing `1.1` lines must remain verbatim
  const fencedMd = [
    "```markdown",
    "1. 样例",
    "   1.1 代码块内原样保留",
    "```",
  ].join("\n");
  expect(preprocessExplicitMultilevelListMarkdown(fencedMd)).toBe(fencedMd);
});

test("Desktop MarkdownMessage UI: exact child-to-parent-body first-char alignment & live light->dark theme reactivity on list text/markers/code chips", async () => {
  const lightPalette = resolveThemePalette("light", "ocean", "ocean", 8);
  const darkPalette = resolveThemePalette("dark", "ocean", "ocean", 8);

  const app = await open("./canvas/inlineCanvas.fixture.tsx", {
    width: 960,
    height: 760,
    platform: "windows",
  });

  await app.press("id:fixture-tab-numbering");

  const marker1 = app.layout("id:md-numbered-marker-1")!;
  const body1 = app.layout("id:md-numbered-body-1")!;
  const marker11 = app.layout("id:md-numbered-marker-1.1")!;
  const body11 = app.layout("id:md-numbered-body-1.1")!;
  const marker111 = app.layout("id:md-numbered-marker-1.1.1")!;
  const body111 = app.layout("id:md-numbered-body-1.1.1")!;
  const marker112 = app.layout("id:md-numbered-marker-1.1.2")!;
  const body112 = app.layout("id:md-numbered-body-1.1.2")!;
  const marker1121 = app.layout("id:md-numbered-marker-1.1.2.1")!;
  const body1121 = app.layout("id:md-numbered-body-1.1.2.1")!;
  const markerUl1 = app.layout("id:md-ul-marker-1.1.2.1-u0-0")!;
  const bodyUl1 = app.layout("id:md-ul-body-1.1.2.1-u0-0")!;
  const markerUl2 = app.layout("id:md-ul-marker-1.1.2.1-u0-0-u0-0")!;
  const bodyUl2 = app.layout("id:md-ul-body-1.1.2.1-u0-0-u0-0")!;

  expect(marker1).not.toBeNull();
  expect(body1).not.toBeNull();
  expect(marker11).not.toBeNull();
  expect(body11).not.toBeNull();
  expect(marker111).not.toBeNull();
  expect(body111).not.toBeNull();
  expect(marker112).not.toBeNull();
  expect(body112).not.toBeNull();
  expect(marker1121).not.toBeNull();
  expect(body1121).not.toBeNull();
  expect(markerUl1).not.toBeNull();
  expect(bodyUl1).not.toBeNull();
  expect(markerUl2).not.toBeNull();
  expect(bodyUl2).not.toBeNull();

  // Dynamic exact vertical first-character alignment across the full chain:
  // `1.` -> `1.1` -> `1.1.1` / `1.1.2` -> `1.1.2.1` -> `•` -> `◦`
  // Each child marker's left edge aligns strictly with its parent's first body character
  // using the parent marker's actual rendered width + gap (zero hardcoded 0/28/64px steps).
  expect(Math.abs(marker11.x - body1.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(marker111.x - body11.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(marker112.x - body11.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(marker1121.x - body112.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(markerUl1.x - body1121.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(markerUl2.x - bodyUl1.x)).toBeLessThanOrEqual(1);

  expect(Math.abs(marker11.x - (marker1.x + marker1.width + MARKDOWN_MARKER_GAP_PX))).toBeLessThanOrEqual(1);
  expect(Math.abs(marker1121.x - (marker112.x + marker112.width + MARKDOWN_MARKER_GAP_PX))).toBeLessThanOrEqual(1);
  expect(Math.abs(markerUl1.x - (marker1121.x + marker1121.width + MARKDOWN_MARKER_GAP_PX))).toBeLessThanOrEqual(1);
  expect(Math.abs(markerUl2.x - (markerUl1.x + markerUl1.width + MARKDOWN_MARKER_GAP_PX))).toBeLessThanOrEqual(1);
  expect(body111.x).toBeGreaterThan(marker111.x + marker111.width);
  expect(bodyUl2.x).toBeGreaterThan(markerUl2.x + markerUl2.width);

  // Harmonized marker weights: bold lead-in item uses 700, regular item uses 600
  expect(app.spanStyle("id:md-numbered-marker-1 >> text:1.")?.fontWeight).toBe(700);
  expect(app.spanStyle("id:md-numbered-marker-2 >> text:2.")?.fontWeight).toBe(600);

  const normHex = (raw?: string | null) =>
    raw ? raw.toLowerCase().replace(/^#([0-9a-f]{6})ff$/, "#$1") : undefined;

  const assertThemeColors = (expected: ReturnType<typeof resolveThemePalette>) => {
    expect(normHex(app.spanStyle("id:md-numbered-marker-1 >> text:1.")?.color)).toBe(
      normHex(expected.textPrimary),
    );
    expect(normHex(app.spanStyle("id:md-numbered-marker-2 >> text:2.")?.color)).toBe(
      normHex(expected.textSecondary),
    );
    expect(normHex(app.spanStyle("id:md-numbered-body-1 >> text:核心模块")?.color)).toBe(
      normHex(expected.textPrimary),
    );
    expect(normHex(app.spanStyle("id:md-numbered-body-2 >> text:常规无加粗条目含")?.color)).toBe(
      normHex(expected.textBody),
    );
    expect(normHex(app.spanStyle("id:md-numbered-body-2 >> text:steer")?.color)).toBe(
      normHex(expected.accentText),
    );
    expect(normHex(app.spanStyle("id:md-numbered-body-2 >> text:steer")?.backgroundColor)).toBe(
      normHex(expected.bgSurface),
    );
    expect(
      normHex(app.spanStyle("id:md-numbered-body-1.1.1 >> text:三级细节文字，三级编号左边缘对齐二级正文首字。")?.color),
    ).toBe(normHex(expected.textBody));
    expect(normHex(app.spanStyle("id:md-numbered-body-1 >> text:FE-WORKER")?.color)).toBe(
      normHex(expected.accentText),
    );
    expect(normHex(app.spanStyle("id:md-numbered-body-1 >> text:FE-WORKER")?.backgroundColor)).toBe(
      normHex(expected.bgSurface),
    );
    expect(normHex(app.spanStyle("id:md-numbered-nested-ul >> text:嵌套无序项含")?.color)).toBe(
      normHex(expected.textBody),
    );
    expect(normHex(app.spanStyle("id:md-numbered-nested-ul >> text:nestedCode")?.color)).toBe(
      normHex(expected.accentText),
    );
    expect(normHex(app.spanStyle("id:md-numbered-nested-ul >> text:nestedCode")?.backgroundColor)).toBe(
      normHex(expected.bgSurface),
    );
    expect(normHex(app.spanStyle("text:无序列表条目含")?.color)).toBe(
      normHex(expected.textBody),
    );
    expect(normHex(app.spanStyle("text:annad")?.color)).toBe(
      normHex(expected.accentText),
    );
    expect(normHex(app.spanStyle("text:annad")?.backgroundColor)).toBe(
      normHex(expected.bgSurface),
    );
  };

  // 1. Initial Light theme
  assertThemeColors(lightPalette);

  // 2. Light -> Dark (zero scroll, immediate update)
  await app.press("id:fixture-toggle-theme");
  expect(app.texts()).toContain("dark");
  assertThemeColors(darkPalette);

  // 3. Dark -> Light round-trip (zero scroll, zero stale dark white-on-black residue on body or `steer` chip!)
  await app.press("id:fixture-toggle-theme");
  expect(app.texts()).toContain("light");
  assertThemeColors(lightPalette);

  // 4. Light -> Dark again (verify repeatable live reactivity)
  await app.press("id:fixture-toggle-theme");
  expect(app.texts()).toContain("dark");
  assertThemeColors(darkPalette);
});

test("Streaming stability: trailing ordered list stays native TextView list with revealTail fade, settled prefix keeps exact `===` references across chunks, and finalizes to hierarchical `anna-numbered-list`", () => {
  const cache = createStreamingBlockReuseCache();

  // Frame 1: actively streaming an ordered list under numbered heading `### 2.`
  const f1 = buildEnrichedMarkdownDocument(
    ["### 2. 流式输出", "", "1. 第一条已输出", "2. 第二条正在流"].join("\n"),
    {
      streaming: true,
      streamingBlockCache: cache,
      revealTail: [{ length: 3, opacity: 0.4 }],
      revealBaseColor: "#E6EDF3",
    },
  );
  // Heading is settled (`0`), trailing ordered list (`1`) stays native `type: "list"` (zero per-frame custom teardown!)
  expect(f1.doc.blocks[0]?.type).toBe("heading");
  expect(f1.doc.blocks[1]?.type).toBe("list");
  const f1List = f1.doc.blocks[1]!;
  expect(f1List.type === "list" && f1List.ordered).toBe(true);
  // Verify `revealTail` soft-alpha slice was actually applied to the native streaming list's last item
  if (f1List.type === "list") {
    const lastItemPara = f1List.items[f1List.items.length - 1]?.children[0];
    expect(lastItemPara?.type).toBe("paragraph");
    if (lastItemPara?.type === "paragraph") {
      expect(lastItemPara.content.some((n) => n.type === "textStyle")).toBe(true);
    }
  }

  // Frame 2: next chunk arrives inside the SAME trailing list -> heading reference stays `===`, list stays native
  const f2 = buildEnrichedMarkdownDocument(
    ["### 2. 流式输出", "", "1. 第一条已输出", "2. 第二条正在流式追加文字"].join("\n"),
    {
      streaming: true,
      streamingBlockCache: cache,
      revealTail: [{ length: 4, opacity: 0.5 }],
      revealBaseColor: "#E6EDF3",
    },
  );
  expect(f2.doc.blocks[0]).toBe(f1.doc.blocks[0]);
  expect(f2.doc.blocks[1]?.type).toBe("list");

  // Frame 3: a new trailing paragraph opens -> earlier ordered list is now settled and converts ONCE to `anna-numbered-list`
  const f3 = buildEnrichedMarkdownDocument(
    [
      "### 2. 流式输出",
      "",
      "1. 第一条已输出",
      "2. 第二条已完成",
      "",
      "后续总结段正在输",
    ].join("\n"),
    {
      streaming: true,
      streamingBlockCache: cache,
    },
  );
  expect(f3.doc.blocks[0]).toBe(f1.doc.blocks[0]);
  expect(f3.doc.blocks[1]?.type).toBe("custom");
  expect(f3.doc.blocks[1]?.type === "custom" && f3.doc.blocks[1].name).toBe("anna-numbered-list");
  expect(f3.doc.blocks[2]?.type).toBe("paragraph");

  // Frame 4: more chunks append to the trailing paragraph -> settled `anna-numbered-list` MUST keep EXACT `===` reference!
  const f4 = buildEnrichedMarkdownDocument(
    [
      "### 2. 流式输出",
      "",
      "1. 第一条已输出",
      "2. 第二条已完成",
      "",
      "后续总结段正在输入更多字符，不能重建上方列表！",
    ].join("\n"),
    {
      streaming: true,
      streamingBlockCache: cache,
    },
  );
  expect(f4.doc.blocks[0]).toBe(f3.doc.blocks[0]);
  expect(f4.doc.blocks[1]).toBe(f3.doc.blocks[1]); // ZERO remount / ZERO rebuild of settled custom list!

  // Frame 5: streaming finishes (`streaming: false`) on a document ending in an ordered list -> upgrades cleanly to aligned multi-level `anna-numbered-list`
  const finalDoc = buildEnrichedMarkdownDocument(
    [
      "### 2. 流式输出",
      "",
      "1. 第一条已输出",
      "   1.1 子级缩进项",
      "2. 第二条已完成",
    ].join("\n"),
    { streaming: false },
  );
  const customBlock = finalDoc.doc.blocks[1];
  expect(customBlock?.type).toBe("custom");
  if (customBlock?.type === "custom" && Array.isArray(customBlock.data)) {
    const items = (customBlock.data as HierarchicalListEntry[]).filter((e) => e.kind === "ordered");
    const expectedLv2 = resolveDynamicHierarchicalIndentPx(["2."]);
    expect(items.map((e) => e.item.marker)).toEqual(["2.1", "1.1", "2.2"]);
    expect(items.map((e) => e.item.indentPx)).toEqual([expectedLv2, expectedLv2, expectedLv2]);
  }
});
