import { describe, expect, test } from "nsh/test";
import {
  computeFrameCharBudget,
  createStreamPacer,
  DEFAULT_STREAM_PACER_CONFIG,
  takeNextStreamChunkLength,
  type StreamPacerScheduler,
  type StreamPacerSnapshot,
} from "./streamPacer";
import {
  applySoftRevealToLastBlock,
  buildEnrichedMarkdownDocument,
  createStreamingBlockReuseCache,
} from "../components/MarkdownMessage";

function createFakeScheduler() {
  let nowMs = 0;
  let nextId = 1;
  const pending = new Map<number, () => void>();

  const scheduler: StreamPacerScheduler = {
    now: () => nowMs,
    scheduleFrame: (cb) => {
      const id = nextId++;
      pending.set(id, cb);
      return id;
    },
    cancelFrame: (handle) => {
      pending.delete(handle);
    },
  };

  return {
    scheduler,
    get pendingCount() {
      return pending.size;
    },
    get now() {
      return nowMs;
    },
    stepFrame(dtMs = 16) {
      nowMs += dtMs;
      const entries = Array.from(pending.entries());
      pending.clear();
      for (const [, cb] of entries) {
        cb();
      }
    },
  };
}

describe("streamPacer — CJK & Latin tokenization", () => {
  test("releases CJK text at 2–4 chars per calm frame and attaches trailing CJK punctuation", () => {
    const text = "流式文字不仅要调视觉，更要调节奏。";
    const len1 = takeNextStreamChunkLength(text, 3, DEFAULT_STREAM_PACER_CONFIG);
    expect(len1).toBeGreaterThanOrEqual(2);
    expect(len1).toBeLessThanOrEqual(4);
    expect(text.slice(0, len1)).toBe("流式文");

    // When the 3rd char is right before a CJK comma, the comma is attached instead of orphaned
    const withPunct = "视觉，更要";
    const len2 = takeNextStreamChunkLength(withPunct, 2, DEFAULT_STREAM_PACER_CONFIG);
    expect(withPunct.slice(0, len2)).toBe("视觉，");
  });

  test("releases Latin text at whole-word boundaries in calm pace and splits huge unbroken tokens", () => {
    const en = "Smooth streaming feels effortless when paced well.";
    const len1 = takeNextStreamChunkLength(en, 3, DEFAULT_STREAM_PACER_CONFIG);
    expect(en.slice(0, len1)).toBe("Smooth ");

    const longToken = "supercalifragilisticexpialidocious1234567890";
    const tokenStep = takeNextStreamChunkLength(longToken, 3, DEFAULT_STREAM_PACER_CONFIG);
    expect(tokenStep).toBe(DEFAULT_STREAM_PACER_CONFIG.latinMaxCharsPerNormalStep);
    expect(tokenStep).toBeLessThan(longToken.length);
  });

  test("never splits UTF-16 surrogate pairs (emoji) and groups Markdown syntax prefixes", () => {
    const emojiText = "🚀✨🎉完成";
    const len = takeNextStreamChunkLength(emojiText, 1, DEFAULT_STREAM_PACER_CONFIG);
    expect(emojiText.slice(0, len)).toBe("🚀");
    expect(len).toBe(2);

    const mdBold = "**重要** 提示";
    const boldLen = takeNextStreamChunkLength(mdBold, 2, DEFAULT_STREAM_PACER_CONFIG);
    expect(boldLen).toBeGreaterThanOrEqual(2);
    expect(mdBold.slice(0, boldLen)).toBe("**");
  });
});

describe("streamPacer — adaptive catch-up & completion flush", () => {
  test("scales per-frame char budget up under backlog and narrows back when calm", () => {
    const calm = computeFrameCharBudget({ backlog: 8, flushing: false, flushElapsedMs: 0 });
    const medium = computeFrameCharBudget({ backlog: 120, flushing: false, flushElapsedMs: 0 });
    const burst = computeFrameCharBudget({ backlog: 900, flushing: false, flushElapsedMs: 0 });

    expect(calm).toBeGreaterThanOrEqual(DEFAULT_STREAM_PACER_CONFIG.cjkStepMin);
    expect(calm).toBeLessThanOrEqual(DEFAULT_STREAM_PACER_CONFIG.cjkStepMax);
    expect(medium).toBeGreaterThan(calm);
    expect(burst).toBeGreaterThan(medium);
  });

  test("drains buffered backlog smoothly within flushDurationMs on finish() and fires onFlushComplete", () => {
    const fake = createFakeScheduler();
    let latest: StreamPacerSnapshot | null = null;
    let flushDoneCount = 0;

    const pacer = createStreamPacer({
      scheduler: fake.scheduler,
      onUpdate: (snap) => {
        latest = snap;
      },
      onFlushComplete: () => {
        flushDoneCount += 1;
      },
    });

    const full = "第一段内容正在快速输出中，测试自适应追赶与结束收口能力。".repeat(4);
    pacer.setTarget(full, "turn-1");
    expect(latest!.displayedText.length).toBeGreaterThan(0);
    expect(latest!.displayedText.length).toBeLessThan(full.length);

    // Trigger turn completion
    const finishStart = fake.now;
    pacer.finish();

    let frames = 0;
    while (latest!.displayedText.length < full.length && frames < 30) {
      fake.stepFrame(16);
      frames += 1;
    }

    const elapsedMs = fake.now - finishStart;
    expect(latest!.displayedText).toBe(full);
    expect(flushDoneCount).toBe(1);
    expect(elapsedMs).toBeLessThanOrEqual(DEFAULT_STREAM_PACER_CONFIG.flushDurationMs + 16);

    // Advance past soft-reveal duration so revealTail settles and no timers remain
    for (let i = 0; i < 15; i += 1) {
      fake.stepFrame(16);
    }
    expect(latest!.revealTail).toEqual([]);
    expect(fake.pendingCount).toBe(0);
  });

  test("tracks soft-reveal tail opacities from softRevealMinOpacity to 1.0 without lingering timers", () => {
    const fake = createFakeScheduler();
    let latest: StreamPacerSnapshot | null = null;

    const pacer = createStreamPacer({
      scheduler: fake.scheduler,
      onUpdate: (snap) => {
        latest = snap;
      },
    });

    pacer.pushDelta("你好世界", "turn-2");
    expect(latest!.revealTail.length).toBeGreaterThan(0);
    const initialOpacity = latest!.revealTail[latest!.revealTail.length - 1]!.opacity;
    expect(initialOpacity).toBeGreaterThanOrEqual(DEFAULT_STREAM_PACER_CONFIG.softRevealMinOpacity);
    expect(initialOpacity).toBeLessThan(1);

    // Advance frames until all chars revealed and soft-reveal window completes
    for (let i = 0; i < 20; i += 1) {
      fake.stepFrame(16);
    }
    expect(latest!.displayedText).toBe("你好世界");
    expect(latest!.revealTail).toEqual([]);
    expect(latest!.isAnimating).toBe(false);
    expect(fake.pendingCount).toBe(0);
  });

  test("cleans up timers immediately on reset(), turn switch, visibility hide, and reduceMotion", () => {
    const fake = createFakeScheduler();
    let latest: StreamPacerSnapshot | null = null;
    let reduced = false;

    const pacer = createStreamPacer({
      scheduler: fake.scheduler,
      isReducedMotion: () => reduced,
      onUpdate: (snap) => {
        latest = snap;
      },
    });

    pacer.setTarget("这是一段较长的流式输出文本，用于验证切换会话与取消时的清理。", "turn-a");
    expect(fake.pendingCount).toBe(1);

    // Pause when hidden -> zero scheduled frames
    pacer.setVisible(false);
    expect(fake.pendingCount).toBe(0);

    // Background deltas accumulate target without scheduling frames
    const bgFull = "这是一段较长的流式输出文本，用于验证切换会话与取消时的清理。追加后台内容。";
    pacer.setTarget(bgFull, "turn-a");
    expect(fake.pendingCount).toBe(0);

    // Returning to visible snaps cleanly to latest accumulated text
    pacer.setVisible(true);
    expect(latest!.displayedText).toBe(bgFull);
    expect(fake.pendingCount).toBe(0);

    // Reset clears displayed/target text and cancels frames
    pacer.setTarget(bgFull + "继续流式输出更多内容", "turn-a");
    expect(fake.pendingCount).toBe(1);
    pacer.reset();
    expect(fake.pendingCount).toBe(0);
    expect(latest!.displayedText).toBe("");
    expect(latest!.pendingCount).toBe(0);

    // Reduced motion snaps immediately with zero revealTail and zero frames
    reduced = true;
    pacer.setTarget("减少动态效果模式下直接呈现全文。", "turn-b");
    expect(latest!.displayedText).toBe("减少动态效果模式下直接呈现全文。");
    expect(latest!.revealTail).toEqual([]);
    expect(fake.pendingCount).toBe(0);
  });
});

describe("MarkdownMessage — streaming block stability & soft-reveal tail", () => {
  test("reuses settled leading block references across streaming deltas (zero historical flicker)", () => {
    const cache = createStreamingBlockReuseCache();

    const frame1 = buildEnrichedMarkdownDocument(
      "# 标题\n\n第一段已经落定。\n\n正在输入第二段",
      { streaming: true, streamingBlockCache: cache },
    );
    const frame2 = buildEnrichedMarkdownDocument(
      "# 标题\n\n第一段已经落定。\n\n正在输入第二段更多内容",
      { streaming: true, streamingBlockCache: cache },
    );

    expect(frame1.doc.blocks.length).toBe(3);
    expect(frame2.doc.blocks.length).toBe(3);
    // Settled blocks 0 and 1 keep identical object references
    expect(frame2.doc.blocks[0]).toBe(frame1.doc.blocks[0]);
    expect(frame2.doc.blocks[1]).toBe(frame1.doc.blocks[1]);
    // Only the active tail block (index 2) is updated
    expect(frame2.doc.blocks[2]).not.toBe(frame1.doc.blocks[2]);
  });

  test("defers incomplete trailing bare file path during streaming and promotes once delimited", () => {
    const partial = buildEnrichedMarkdownDocument("查看文件 E:\\repo\\app.ts", {
      streaming: true,
    });
    const p1 = partial.doc.blocks[0];
    expect(p1?.type).toBe("paragraph");
    if (p1?.type === "paragraph") {
      expect(p1.content.some((n) => n.type === "custom" && n.name === "fileLink")).toBe(false);
    }

    const delimited = buildEnrichedMarkdownDocument("查看文件 E:\\repo\\app.ts 即可", {
      streaming: true,
    });
    const p2 = delimited.doc.blocks[0];
    expect(p2?.type).toBe("paragraph");
    if (p2?.type === "paragraph") {
      expect(p2.content.some((n) => n.type === "custom" && n.name === "fileLink")).toBe(true);
    }
  });

  test("applySoftRevealToLastBlock tints only the trailing characters without mutating settled prefix", () => {
    const doc = buildEnrichedMarkdownDocument("第一段。\n\n正在平滑入场", {
      streaming: true,
      revealTail: [{ length: 2, opacity: 0.5 }],
      revealBaseColor: "#ECEFF4",
    }).doc;

    expect(doc.blocks.length).toBe(2);
    // Block 0 (historical) has no textStyle tint
    const b0 = doc.blocks[0]!;
    expect(b0.type).toBe("paragraph");
    if (b0.type === "paragraph") {
      expect(b0.content.some((n) => n.type === "textStyle")).toBe(false);
    }

    // Block 1 (active tail) splits settled prefix "正在平滑" and tinted tail "入场"
    const b1 = doc.blocks[1]!;
    expect(b1.type).toBe("paragraph");
    if (b1.type === "paragraph") {
      expect(b1.content[0]).toEqual({ type: "text", text: "正在平滑" });
      expect(b1.content[1]?.type).toBe("textStyle");
      if (b1.content[1]?.type === "textStyle") {
        expect(b1.content[1].color).toBe("rgba(236, 239, 244, 0.5)");
        expect(b1.content[1].content).toEqual([{ type: "text", text: "入场" }]);
      }
    }

    // Also verifies nested list last item support
    const listBlock = applySoftRevealToLastBlock(
      {
        type: "list",
        ordered: false,
        items: [
          { children: [{ type: "paragraph", content: [{ type: "text", text: "第一项" }] }] },
          { children: [{ type: "paragraph", content: [{ type: "text", text: "第二项新字" }] }] },
        ],
      },
      [{ length: 2, opacity: 0.45 }],
      "#ECEFF4",
    );
    expect(listBlock.type).toBe("list");
    if (listBlock.type === "list") {
      const firstP = listBlock.items[0]!.children[0]!;
      const secondP = listBlock.items[1]!.children[0]!;
      if (firstP.type === "paragraph") {
        expect(firstP.content).toEqual([{ type: "text", text: "第一项" }]);
      }
      if (secondP.type === "paragraph") {
        expect(secondP.content[0]).toEqual({ type: "text", text: "第二项" });
        expect(secondP.content[1]?.type).toBe("textStyle");
      }
    }
  });
});
