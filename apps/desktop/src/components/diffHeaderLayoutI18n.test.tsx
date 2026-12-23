import { expect, open, test } from "nsh/test";
import { en, zh } from "../i18n";

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const CJK_RE = /[\u4e00-\u9fff]/;

function rectsOverlap(a: Rect, b: Rect, tol = 0.5): boolean {
  const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return overlapX > tol && overlapY > tol;
}

function assertHeaderNoOverlapAndContained(
  app: Awaited<ReturnType<typeof open>>,
  containerId: string,
  elementIds: string[],
  label: string,
) {
  const container = app.layout(containerId);
  if (!container) {
    throw new Error(`${label}: container ${containerId} must exist`);
  }

  const boxes: Array<{ id: string; rect: Rect }> = [];
  for (const id of elementIds) {
    const r = app.layout(id);
    if (!r) continue;
    if (r.width <= 0 || r.height <= 0) {
      throw new Error(`${label}: ${id} has non-positive size ${JSON.stringify(r)}`);
    }
    if (r.x < container.x - 1) {
      throw new Error(`${label}: ${id} left (${r.x}) < container left (${container.x})`);
    }
    if (r.x + r.width > container.x + container.width + 1) {
      throw new Error(
        `${label}: ${id} right (${r.x + r.width}) > container right (${container.x + container.width})`,
      );
    }
    boxes.push({ id, rect: r });
  }

  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      if (rectsOverlap(a.rect, b.rect)) {
        throw new Error(
          `${label}: ${a.id} ${JSON.stringify(a.rect)} overlaps ${b.id} ${JSON.stringify(b.rect)}`,
        );
      }
    }
  }
}

const HEADER_ELEMENT_IDS = [
  "id:diff-header-code",
  "id:diff-header-stat-add",
  "id:diff-header-stat-del",
  "id:diff-header-branch",
  "id:diff-mode-toggle",
  "id:diff-batch-send-annotations",
  "id:diff-batch-send-notice",
  "id:diff-open-vscode",
  "id:diff-merge-btn",
  "id:diff-merged-badge",
  "id:diff-fork-btn",
  "id:diff-retry-btn",
  "id:diff-discard-btn",
  "id:diff-header-verify-text",
];

test("Diff header i18n keys exist in zh and en with no CJK leaks in English", () => {
  const keys = [
    "diff.modeBase",
    "diff.modeUncommitted",
    "diff.batchSend",
    "diff.batchSentNotice",
    "diff.batchSendHeader",
    "diff.sideOld",
    "diff.sideNew",
    "diff.inlineCommentTitle",
    "diff.inlineCommentSubmit",
    "diff.annotationBadge",
  ] as const;
  for (const k of keys) {
    expect(zh[k].length).toBeGreaterThan(0);
    expect(en[k].length).toBeGreaterThan(0);
    expect(CJK_RE.test(en[k])).toBe(false);
  }
  expect(zh["diff.modeBase"]).toBe("Base 分支");
  expect(en["diff.modeBase"]).toBe("Base");
  expect(zh["diff.batchSend"]).toBe("打包回发 ({count})");
  expect(en["diff.batchSend"]).toBe("Send Notes ({count})");
});

test("Diff header elements never overlap or clip at 420px / 560px / 760px in EN and ZH (with batch-send button & notice)", async () => {
  const app = await open("./diffHeaderLayoutI18n.fixture.tsx", {
    width: 1000,
    height: 700,
    platform: "windows",
  });

  // Switch to English and check rendered strings contain no hardcoded Chinese
  await app.press("id:fixture-lang-en");
  const enTexts = app.texts();
  expect(enTexts).toContain("Base");
  expect(enTexts).toContain("Send Notes (1)");
  expect(enTexts.some((s) => s.includes("Base 分支"))).toBe(false);
  expect(enTexts.some((s) => s.includes("打包回发"))).toBe(false);
  expect(enTexts.some((s) => s.includes("批注打回"))).toBe(false);

  // Assert zero overlap & full containment across narrow (420px), split (560px), and wide (760px) widths
  for (const w of [560, 760, 420] as const) {
    await app.press(`id:fixture-w-${w}`);
    assertHeaderNoOverlapAndContained(app, "id:diff-header", HEADER_ELEMENT_IDS, `EN ${w}px`);
  }

  // Toggle diff mode -> Uncommitted (English)
  await app.press("id:fixture-w-560");
  await app.press("id:diff-mode-toggle");
  expect(app.texts()).toContain("Uncommitted");
  assertHeaderNoOverlapAndContained(app, "id:diff-header", HEADER_ELEMENT_IDS, "EN 560px uncommitted");

  // Click Send Notes (1) -> shows localized notice and still has zero overlap even at 420px & 560px
  await app.press("id:diff-batch-send-annotations");
  expect(app.texts()).toContain("Added 1 note(s) to input");
  expect(app.texts().some((s) => s.includes("已打包"))).toBe(false);
  assertHeaderNoOverlapAndContained(app, "id:diff-header", HEADER_ELEMENT_IDS, "EN 560px with notice");
  await app.press("id:fixture-w-420");
  assertHeaderNoOverlapAndContained(app, "id:diff-header", HEADER_ELEMENT_IDS, "EN 420px with notice");

  // Switch to Chinese -> live reactive update including batchSendNotice
  await app.press("id:fixture-lang-zh");
  const zhTexts = app.texts();
  expect(zhTexts).toContain("未提交");
  expect(zhTexts).toContain("打包回发 (1)");
  expect(zhTexts).toContain("已打包 1 条批注至输入框");
  await app.press("id:diff-mode-toggle");
  expect(app.texts()).toContain("Base 分支");
  await app.press("id:fixture-w-560");
  assertHeaderNoOverlapAndContained(app, "id:diff-header", HEADER_ELEMENT_IDS, "ZH 560px with notice");

  // C-244: VS Code and Merge buttons follow theme borderRadius (cornerRadii=[4,4,4,4] when cornerRadius=6)
  const vscodeStyle = app.viewStyle("id:diff-open-vscode") as { cornerRadii?: number[]; borderWidths?: number[] } | null;
  const mergeStyle = app.viewStyle("id:diff-merge-btn") as { cornerRadii?: number[] } | null;
  expect(vscodeStyle?.cornerRadii?.[0] ?? 0).toBeGreaterThan(0);
  expect(vscodeStyle?.borderWidths?.[0] ?? 0).toBeGreaterThan(0);
  expect(mergeStyle?.cornerRadii?.[0] ?? 0).toBeGreaterThan(0);
});

test("Real App.demo.tsx English Diff review header has zero overlap and no hardcoded Chinese at 1440px default split (~497px right pane)", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // Switch locale to English
  await app.press("id:topbar-locale-toggle");
  await app.press("id:topbar-lang-en");

  // Open Diff review for a review sub-agent (d-1)
  await app.rightClick("id:subagent-d-1");
  await app.press("id:agent-menu-diff-d-1");

  expect(app.layout("id:diff-header")).not.toBeNull();
  const texts = app.texts();
  expect(texts).toContain("Base");
  expect(texts).toContain("Merge Changes");
  expect(texts.some((s) => s.includes("Base 分支"))).toBe(false);
  expect(texts.some((s) => s.includes("打包回发"))).toBe(false);
  expect(texts.some((s) => s.includes("未提交"))).toBe(false);

  assertHeaderNoOverlapAndContained(app, "id:diff-header", HEADER_ELEMENT_IDS, "App.demo EN 1440px");
});
