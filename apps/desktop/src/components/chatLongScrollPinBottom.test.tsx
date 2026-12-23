import { expect, open, test } from "nsh/test";
import type { ScrollRef } from "nsh";
import {
  createTimelineFollowController,
  shiftEpochRowLayouts,
  type RowLayoutRect,
} from "./ChatView";

function getBottomMetrics(app: Awaited<ReturnType<typeof open>>) {
  const scrollBox = app.layout("id:chat-message-scroll");
  const anchorBox = app.layout("id:chat-scroll-bottom-anchor");
  const gapPx =
    scrollBox && anchorBox
      ? Math.round(anchorBox.y + anchorBox.height - (scrollBox.y + scrollBox.height))
      : null;
  return {
    scrollBox,
    anchorBox,
    gapPx,
    jumpBtnVisible: app.layout("id:chat-scroll-bottom-btn") !== null,
  };
}

test("createTimelineFollowController: Composer growth, clamped scroll echo, and horizontal drag delegate to native scrollToEnd without JS y-estimation", () => {
  const scrollToCalls: number[] = [];
  const scrollToEndCalls: Array<{ animated?: boolean } | undefined> = [];
  const mockScrollRef = {
    scrollTo(opts: { y?: number }) {
      if (typeof opts.y === "number") scrollToCalls.push(opts.y);
    },
    scrollToEnd(opts?: { animated?: boolean }) {
      scrollToEndCalls.push(opts);
    },
  } as unknown as ScrollRef;

  const ctrl = createTimelineFollowController({
    contentPadTop: 44,
    contentPadBottom: 16,
    stickThresholdPx: 48,
  });
  ctrl.attachRefs(mockScrollRef);

  // Initial pinned state in a long 12,000px chat (total = 12,060, viewport = 600 -> bottom = 11,460)
  ctrl.onViewportLayout(600, true);
  ctrl.onContentLayout(12000, true);
  ctrl.onScroll({ offsetY: 11460, viewportHeight: 600, contentHeight: 12060 }, true);
  expect(ctrl.followMode()).toBe(true);
  expect(scrollToCalls.length).toBe(0);

  const endCallsBeforeType = scrollToEndCalls.length;
  expect(endCallsBeforeType).toBeGreaterThan(0);

  // Composer grows by 1 line (+22px) -> viewport shrinks 600 -> 578: delegates straight to native scrollToEnd
  ctrl.onViewportLayout(578, true);
  expect(ctrl.followMode()).toBe(true);
  expect(scrollToEndCalls.length).toBe(endCallsBeforeType + 1);
  expect(scrollToEndCalls[scrollToEndCalls.length - 1]).toEqual({ animated: false });
  expect(scrollToCalls.length).toBe(0);

  // Simulate native <Scroll> reporting clamped offset 11,460 (22px gap < 48px stickThreshold!)
  const endCallsBeforeClampedScroll = scrollToEndCalls.length;
  ctrl.onScroll({ offsetY: 11460, viewportHeight: 578, contentHeight: 12060 }, true);
  expect(ctrl.followMode()).toBe(true);
  expect(scrollToEndCalls.length).toBeGreaterThan(endCallsBeforeClampedScroll);
  expect(scrollToCalls.length).toBe(0);

  // Horizontal drag (viewportHeight unchanged at 578) must produce ZERO extra scrollToEnd / scrollTo calls
  ctrl.onScroll({ offsetY: 11482, viewportHeight: 578, contentHeight: 12060 }, true);
  const endCallsBeforeHorizDrag = scrollToEndCalls.length;
  ctrl.onViewportLayout(578, true);
  expect(scrollToEndCalls.length).toBe(endCallsBeforeHorizDrag);
  expect(scrollToCalls.length).toBe(0);

  ctrl.dispose();
});

test("createTimelineFollowController: pinToBottom & reply growth always call native scrollToEnd and never unpin or jump mid-list; upward wheel immediately releases follow", () => {
  const scrollToCalls: number[] = [];
  let scrollToEndCount = 0;
  const mockScrollRef = {
    scrollTo(opts: { y?: number }) {
      if (typeof opts.y === "number") scrollToCalls.push(opts.y);
    },
    scrollToEnd() {
      scrollToEndCount += 1;
    },
  } as unknown as ScrollRef;

  const ctrl = createTimelineFollowController({
    contentPadTop: 44,
    contentPadBottom: 16,
    stickThresholdPx: 48,
  });
  ctrl.attachRefs(mockScrollRef);

  // Simulate expanded history (column = 25,000, viewport = 600), user reading near top
  ctrl.onViewportLayout(600, true);
  ctrl.onContentLayout(25000, true);
  ctrl.onUserWheel(-120);
  ctrl.onScroll({ offsetY: 1200, viewportHeight: 600, contentHeight: 25060 }, true);
  expect(ctrl.followMode()).toBe(false);

  // User clicks Jump to Bottom (or sends message) while window trims 100 -> 50 rows (25,000 -> 12,000)
  const beforePin = scrollToEndCount;
  ctrl.pinToBottom(true);
  expect(ctrl.followMode()).toBe(true);
  expect(scrollToEndCount).toBe(beforePin + 1);

  // Frame 1: trimmed column reports 12,000 -> native scrollToEnd handles the new bottom directly
  ctrl.onContentLayout(12000, true);
  expect(scrollToEndCount).toBe(beforePin + 2);

  // Frame 2: newly un-virtualized bottom reply finishes measuring (+380px -> 12,380) -> stays pinned via scrollToEnd
  ctrl.onContentLayout(12380, true);
  expect(scrollToEndCount).toBe(beforePin + 3);
  expect(scrollToCalls.length).toBe(0);

  // User scrolls upward -> immediately leaves follow mode and never gets yanked back on new reply growth
  ctrl.onUserWheel(-120);
  expect(ctrl.followMode()).toBe(false);
  ctrl.onScroll({ offsetY: 9000, viewportHeight: 600, contentHeight: 12440 }, true);
  const endCallsAfterUnpin = scrollToEndCount;
  ctrl.onContentLayout(13000, true);
  expect(ctrl.followMode()).toBe(false);
  expect(scrollToEndCount).toBe(endCallsAfterUnpin);

  // Conversation switch: only restores saved offset when explicitly unpinned; pinned switches use scrollToEnd
  const endBeforeSwitch = scrollToEndCount;
  ctrl.resetForConversation({ offsetY: 4200, stickToBottom: true }, true);
  expect(ctrl.followMode()).toBe(true);
  expect(scrollToEndCount).toBe(endBeforeSwitch + 1);
  expect(scrollToCalls.length).toBe(0);

  ctrl.resetForConversation({ offsetY: 4200, stickToBottom: false }, true);
  expect(ctrl.followMode()).toBe(false);
  expect(scrollToCalls).toEqual([4200]);

  ctrl.dispose();
});

test("shiftEpochRowLayouts: translates surviving row y coordinates on tail-window append while rejecting cross-session and top-prepend transitions", () => {
  const prevRects: Record<string, RowLayoutRect> = {
    "m-1": { y: 44, h: 120 },
    "m-2": { y: 174, h: 200 },
    "m-3": { y: 384, h: 150 },
    "m-4": { y: 544, h: 90 },
  };

  // Tail append shifts window `[m-1..m-4]` -> `[m-2..m-5]` within same convKey
  const shifted = shiftEpochRowLayouts({
    prevEpoch: "global:m-1",
    nextEpoch: "global:m-2",
    convKey: "global",
    prevRects,
    nextMessages: [{ id: "m-2" }, { id: "m-3" }, { id: "m-4" }, { id: "m-5" }],
    defaultFirstRowY: 44,
  });
  expect(shifted).not.toBeNull();
  expect(shifted!["m-2"]).toEqual({ y: 44, h: 200 });
  expect(shifted!["m-3"]).toEqual({ y: 254, h: 150 });
  expect(shifted!["m-4"]).toEqual({ y: 414, h: 90 });
  expect(shifted!["m-5"]).toBeUndefined();

  // Cross-session switch MUST return null (strict session isolation)
  const crossSession = shiftEpochRowLayouts({
    prevEpoch: "agent:p1:a1:m-1",
    nextEpoch: "agent:p1:a2:m-2",
    convKey: "agent:p1:a2",
    prevRects,
    nextMessages: [{ id: "m-2" }, { id: "m-3" }],
    defaultFirstRowY: 44,
  });
  expect(crossSession).toBeNull();

  // Top prepend (`[m-0, m-1, ...]`) MUST return null (new head wasn't in prevRects)
  const topPrepend = shiftEpochRowLayouts({
    prevEpoch: "global:m-1",
    nextEpoch: "global:m-0",
    convKey: "global",
    prevRects,
    nextMessages: [{ id: "m-0" }, { id: "m-1" }, { id: "m-2" }],
    defaultFirstRowY: 44,
  });
  expect(topPrepend).toBeNull();
});

test("Long chat E2E (120 rich messages): Composer multiline growth, repeated sends without full un-virtualization storm, history typing isolation, and Jump-to-Bottom convergence", async () => {
  const app = await open("./chatPerfOpt.fixture.tsx", {
    width: 1280,
    height: 840,
    platform: "windows",
  });

  await app.wait(100);
  const init = getBottomMetrics(app);
  expect(init.scrollBox).not.toBeNull();
  expect(init.anchorBox).not.toBeNull();
  expect(Math.abs(init.gapPx!)).toBeLessThanOrEqual(4);
  expect(init.jumpBtnVisible).toBe(false);

  // 1. Progressive multiline input in Composer (2 -> 3 -> 4 -> 6 lines) while pinned at bottom
  const typingSteps = [
    "第 1 行测试输入",
    "\n第 2 行继续输入",
    "\n第 3 行开始撑高输入框",
    "\n第 4 行继续撑高输入框",
    "\n第 5 行再增高一行\n第 6 行到达最大高度",
  ];
  let prevVh = init.scrollBox!.height;
  for (const chunk of typingSteps) {
    await app.type("id:chat-composer-input", chunk);
    await app.wait(70);
    const m = getBottomMetrics(app);
    expect(m.gapPx).not.toBeNull();
    expect(m.gapPx!).toBeLessThanOrEqual(4);
    expect(m.gapPx!).toBeGreaterThanOrEqual(-4);
    expect(m.jumpBtnVisible).toBe(false);
    prevVh = Math.min(prevVh, m.scrollBox!.height);
  }
  // Confirm Composer actually grew and compressed the scroll viewport
  expect(prevVh).toBeLessThan(init.scrollBox!.height - 60);

  // 2. Send message in 120-msg chat (triggers 50-item sliding window shift + composer shrink + new bubbles)
  const wcBeforeSend = app.workCounts();
  await app.press("id:chat-send-btn");
  await app.wait(100);
  const wcAfterSend = app.workCounts();
  const sendLayouts = wcAfterSend.layouts - wcBeforeSend.layouts;
  const afterSend1 = getBottomMetrics(app);
  expect(afterSend1.gapPx).not.toBeNull();
  expect(afterSend1.gapPx!).toBeLessThanOrEqual(4);
  expect(afterSend1.jumpBtnVisible).toBe(false);
  // Sliding-window epoch shift must avoid the 3,184-layout full un-virtualization storm
  expect(sendLayouts).toBeLessThan(1200);

  // Send a second multiline message right after
  await app.type("id:chat-composer-input", "连续第二条消息 L1\nL2\nL3\nL4");
  await app.wait(70);
  expect(getBottomMetrics(app).gapPx!).toBeLessThanOrEqual(4);
  await app.press("id:chat-send-btn");
  await app.wait(100);
  const afterSend2 = getBottomMetrics(app);
  expect(afterSend2.gapPx!).toBeLessThanOrEqual(4);
  expect(afterSend2.jumpBtnVisible).toBe(false);

  // 3. Scroll deep into history -> typing in Composer MUST NOT yank back to bottom
  await app.scroll("id:chat-message-scroll", -3200);
  await app.wait(60);
  const atHistory = getBottomMetrics(app);
  expect(atHistory.jumpBtnVisible).toBe(true);
  expect(atHistory.gapPx!).toBeGreaterThan(2500);

  await app.type("id:chat-composer-input", "翻历史时输入多行\n行2\n行3\n行4");
  await app.wait(70);
  const typedUnpinned = getBottomMetrics(app);
  expect(typedUnpinned.jumpBtnVisible).toBe(true);
  expect(typedUnpinned.gapPx!).toBeGreaterThan(2500);

  // 4. Sending from history MUST force-pin all the way to the true bottom
  await app.press("id:chat-send-btn");
  await app.wait(120);
  const sentFromHistory = getBottomMetrics(app);
  expect(sentFromHistory.gapPx!).toBeLessThanOrEqual(4);
  expect(sentFromHistory.jumpBtnVisible).toBe(false);

  // 5. Scroll up again and press Jump-to-Bottom -> MUST reliably reach the very bottom
  await app.scroll("id:chat-message-scroll", -3600);
  await app.wait(60);
  expect(app.layout("id:chat-scroll-bottom-btn")).not.toBeNull();
  await app.press("id:chat-scroll-bottom-btn");
  await app.wait(120);
  const afterJump = getBottomMetrics(app);
  expect(afterJump.gapPx!).toBeLessThanOrEqual(4);
  expect(afterJump.jumpBtnVisible).toBe(false);

  // 6. Active streaming + multiline Composer growth + more streaming deltas stay pinned to bottom
  await app.press("id:perf-stream-delta");
  await app.press("id:perf-stream-delta");
  await app.wait(80);
  expect(getBottomMetrics(app).gapPx!).toBeLessThanOrEqual(4);

  await app.type("id:chat-composer-input", "流式期间输入1\n2\n3\n4\n5\n6");
  await app.wait(80);
  expect(getBottomMetrics(app).gapPx!).toBeLessThanOrEqual(4);

  await app.press("id:perf-stream-delta");
  await app.wait(80);
  const afterStreamWithTallComposer = getBottomMetrics(app);
  expect(afterStreamWithTallComposer.gapPx!).toBeLessThanOrEqual(4);
  expect(afterStreamWithTallComposer.jumpBtnVisible).toBe(false);

  console.log(JSON.stringify({ sendLayouts, finalGapPx: afterStreamWithTallComposer.gapPx }));
});

test("Three-symptom regression E2E: send reaches true bottom, replies never jump mid-list, and Jump-to-Bottom converges after history expansion", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    clock: {},
    host: { handlers: { "anna.rpc": () => ({ ok: true }) } },
  });

  const baseTs = Date.now() - 800_000;
  for (let i = 1; i <= 60; i++) {
    await app.host.send("anna.event", {
      seqId: 91_000 + i,
      transient: false,
      ts: baseTs + i * 1000,
      type: "chat.message",
      payload: {
        message: {
          id: `c185-hist-${i}`,
          channel: "anna",
          projectId: null,
          senderKind: i % 2 === 0 ? "anna" : "human",
          senderName: i % 2 === 0 ? "ANNA" : "VILLA",
          contentMd:
            i % 2 === 0
              ? `### 历史回复 #${i}\n\n- 已核对原生 \`scrollToEnd\` 行为\n\n\`\`\`ts\nexport const step_${i} = ${i};\n\`\`\``
              : `第 ${i} 条用户提问内容`,
          createdAt: baseTs + i * 1000,
        },
      },
    });
  }
  await app.wait(80);
  expect(Math.abs(getBottomMetrics(app).gapPx!)).toBeLessThanOrEqual(4);

  // Symptom 1 & 2: repeated send + finalized rich reply across 50-item sliding window boundary
  for (let round = 1; round <= 3; round++) {
    await app.type("id:chat-composer-input", `第 ${round} 轮实测发送\n第二行`);
    await app.press("id:chat-send-btn");
    await app.wait(60);
    const afterSend = getBottomMetrics(app);
    expect(Math.abs(afterSend.gapPx!)).toBeLessThanOrEqual(4);
    expect(afterSend.jumpBtnVisible).toBe(false);

    // Finalized long assistant reply arrives (pushes 50-item sliding window forward)
    const replyId = `c185-reply-${round}`;
    await app.host.send("anna.event", {
      seqId: 92_000 + round,
      transient: false,
      ts: Date.now() + round * 1000,
      type: "chat.message",
      payload: {
        message: {
          id: replyId,
          channel: "anna",
          projectId: null,
          senderKind: "anna",
          senderName: "ANNA",
          contentMd: [
            `### 回复收口 #${round}`,
            "",
            "验证回复到达后不会随机跳到中间历史会话：",
            "- 原生 `scrollRef.scrollToEnd({ animated: false })`",
            "",
            "```ts",
            `export const replyRound_${round} = { round: ${round}, pinned: true };`,
            "```",
          ].join("\n"),
          createdAt: Date.now() + round * 1000,
        },
      },
    });
    await app.wait(60);
    const afterReply = getBottomMetrics(app);
    expect(Math.abs(afterReply.gapPx!)).toBeLessThanOrEqual(4);
    expect(afterReply.jumpBtnVisible).toBe(false);
    const replyRow = app.layout(`id:chat-msg-row-${replyId}`);
    expect(replyRow).not.toBeNull();
    expect(replyRow!.y + replyRow!.height).toBeLessThanOrEqual(
      afterReply.scrollBox!.y + afterReply.scrollBox!.height + 4,
    );
  }

  // Symptom 3: expand history upward past 50 items, scroll deep up so bottom rows virtualize, then press Jump-to-Bottom
  for (let s = 0; s < 15; s++) {
    try {
      await app.scroll("id:chat-message-scroll", -1200);
      await app.wait(20);
    } catch {
      break;
    }
  }
  await app.wait(60);
  expect(app.layout("id:chat-scroll-bottom-btn")).not.toBeNull();
  await app.press("id:chat-scroll-bottom-btn");
  await app.wait(80);
  const afterJumpBottom = getBottomMetrics(app);
  expect(Math.abs(afterJumpBottom.gapPx!)).toBeLessThanOrEqual(4);
  expect(afterJumpBottom.jumpBtnVisible).toBe(false);
  const lastReplyBox = app.layout("id:chat-msg-row-c185-reply-3");
  expect(lastReplyBox).not.toBeNull();
  expect(lastReplyBox!.width).toBeGreaterThan(200);
  expect(lastReplyBox!.y + lastReplyBox!.height).toBeLessThanOrEqual(
    afterJumpBottom.scrollBox!.y + afterJumpBottom.scrollBox!.height + 4,
  );
}, 60_000);

test("createTimelineFollowController & shiftEpochRowLayouts: immune to viewportHeight layout/onScroll mismatch, sub-1px jitter, and 50->51 load-earlier shift", () => {
  let scrollToEndCount = 0;
  const mockScrollRef = {
    scrollTo() {},
    scrollToEnd() {
      scrollToEndCount += 1;
    },
  } as unknown as ScrollRef;

  const ctrl = createTimelineFollowController({
    contentPadTop: 44,
    contentPadBottom: 16,
    stickThresholdPx: 48,
  });
  ctrl.attachRefs(mockScrollRef);

  // Initial pinned layout
  ctrl.onViewportLayout(600, true);
  ctrl.onContentLayout(12000, true);
  ctrl.onScroll({ offsetY: 11460, viewportHeight: 598.4, contentHeight: 12060 }, true);
  const settledCalls = scrollToEndCount;

  // Repeated onViewportLayout(600) after onScroll reported 598.4 (fractional DPI rounding) MUST NOT fight/oscillate
  for (let i = 0; i < 6; i += 1) {
    ctrl.onViewportLayout(600, true);
    ctrl.onScroll({ offsetY: 11460, viewportHeight: 598.4, contentHeight: 12060 }, true);
  }
  expect(scrollToEndCount).toBe(settledCalls);

  // Sub-1px content/viewport layout fluctuation MUST NOT re-trigger scrollToEnd
  ctrl.onContentLayout(12000.6, true);
  ctrl.onViewportLayout(600.4, true);
  expect(scrollToEndCount).toBe(settledCalls);

  // shiftEpochRowLayouts when canLoadEarlier flips false -> true (prevFirstY=0 -> defaultFirstRowY=44)
  const shiftedWithLoadEarlier = shiftEpochRowLayouts({
    prevEpoch: "global:m-1",
    nextEpoch: "global:m-2",
    convKey: "global",
    prevRects: {
      "m-1": { y: 0, h: 120 },
      "m-2": { y: 130, h: 200 },
      "m-3": { y: 340, h: 150 },
    },
    nextMessages: [{ id: "m-2" }, { id: "m-3" }, { id: "m-4" }],
    defaultFirstRowY: 44,
  });
  expect(shiftedWithLoadEarlier).not.toBeNull();
  expect(shiftedWithLoadEarlier!["m-2"]).toEqual({ y: 44, h: 200 });
  expect(shiftedWithLoadEarlier!["m-3"]).toEqual({ y: 254, h: 150 });

  // C-235: short evicted head message (h=28 -> m-2 at y=42 < 44px Load-Earlier button) MUST still
  // translate surviving rows instead of returning null and un-virtualizing all 50 rows in a flash.
  const shiftedShortHead = shiftEpochRowLayouts({
    prevEpoch: "global:m-1",
    nextEpoch: "global:m-2",
    convKey: "global",
    prevRects: {
      "m-1": { y: 0, h: 28 },
      "m-2": { y: 42, h: 200 },
      "m-3": { y: 256, h: 150 },
    },
    nextMessages: [{ id: "m-2" }, { id: "m-3" }, { id: "m-4" }],
    defaultFirstRowY: 44,
  });
  expect(shiftedShortHead).not.toBeNull();
  expect(shiftedShortHead!["m-2"]).toEqual({ y: 44, h: 200 });
  expect(shiftedShortHead!["m-3"]).toEqual({ y: 258, h: 150 });

  ctrl.dispose();
});

test("C-215 Zero vertical oscillation E2E: stale-height virtualization boundary, multiline send, streaming thinking, and live tool ticker updates stay monotonically pinned", async () => {
  const app = await open("./chatScrollOscillation.fixture.tsx", {
    width: 1000,
    height: 700,
    platform: "windows",
  });
  await app.wait(120);

  // Part 1: Narrow width while tall off-screen rows hold wide cached heights (ΔH ≈ +484px >> 130px hysteresis),
  // then push `osc-huge-10` across `exitTop` while pinned — must settle immediately with 0 commit-storm oscillation.
  await app.type("id:chat-composer-input", "L1\nL2\nL3\nL4\nL5\nL6");
  await app.wait(80);
  await app.press("id:osc-btn-narrow");
  await app.wait(180);
  await app.clear("id:chat-composer-input");
  await app.wait(80);

  for (let p = 1; p <= 6; p += 1) {
    await app.press("id:osc-btn-pop-short");
    const colHs: number[] = [];
    const colYs: number[] = [];
    const commitsStart = app.workCounts().commits;
    for (let f = 0; f < 10; f += 1) {
      await app.wait(20);
      const col = app.layout("id:chat-stream-column");
      expect(col).not.toBeNull();
      colHs.push(Math.round(col!.height));
      colYs.push(Math.round(col!.y));
    }
    const commitDelta = app.workCounts().commits - commitsStart;
    expect(commitDelta).toBeLessThanOrEqual(2);
    expect(new Set(colHs).size).toBe(1);
    expect(new Set(colYs).size).toBe(1);
    const m = getBottomMetrics(app);
    expect(Math.abs(m.gapPx!)).toBeLessThanOrEqual(4);
    expect(m.jumpBtnVisible).toBe(false);
  }

  // Part 2: Send multiline message via Enter + active streaming thinking + live tool ticker updates + deltas.
  // Verify scrollY (-colY) is monotonically non-decreasing (0 up/down inversions) and stays flush at bottom.
  await app.type(
    "id:chat-composer-input",
    "第一行测试消息\n第二行测试消息\n第三行测试消息\n第四行测试消息",
  );
  await app.wait(60);
  await app.keyboard.press("enter");
  await app.wait(40);
  await app.press("id:osc-btn-start-stream");

  const scrollYs: number[] = [];
  const gaps: number[] = [];
  const composerHeights: number[] = [];
  for (let f = 0; f < 32; f += 1) {
    await app.wait(20);
    if (f === 4 || f === 10 || f === 18) await app.press("id:osc-btn-next-tool");
    if (f === 6 || f === 14 || f === 22 || f === 26) await app.press("id:osc-btn-delta");
    const col = app.layout("id:chat-stream-column");
    const comp = app.layout("id:chat-composer-scroll");
    const m = getBottomMetrics(app);
    expect(col).not.toBeNull();
    expect(comp).not.toBeNull();
    scrollYs.push(-Math.round(col!.y));
    gaps.push(m.gapPx!);
    composerHeights.push(Math.round(comp!.height));
    expect(m.jumpBtnVisible).toBe(false);
  }

  // Zero up/down scrollY oscillation (every step must be monotonically non-decreasing within ±2px)
  let inversions = 0;
  for (let i = 1; i < scrollYs.length; i += 1) {
    if (scrollYs[i]! < scrollYs[i - 1]! - 2) {
      inversions += 1;
    }
  }
  expect(inversions).toBe(0);
  expect(Math.max(...gaps.map((g) => Math.abs(g)))).toBeLessThanOrEqual(4);
  expect(new Set(composerHeights)).toEqual(new Set([44]));
}, 45_000);

test("C-235 Zero message-list flicker E2E: rapid consecutive sends & streaming interjections over 60 rich Markdown messages stay free of virtualization oscillation and layout storms", async () => {
  const app = await open("./chatRapidSendFlicker.fixture.tsx", {
    width: 960,
    height: 760,
    platform: "windows",
  });
  await app.wait(150);

  // Part 1: 6 consecutive rapid sends across the 50-item sliding window with 2-pass rich Markdown
  // messages (code blocks + lists). Before C-235, parent onContentLayout + unshifted columnHeight
  // triggered an infinite virtualization loop (~875 commits / ~60,385 layouts / 293 bounces).
  const wc0 = app.workCounts();
  let placeholderFlashes = 0;
  for (let s = 1; s <= 6; s += 1) {
    await app.press("id:rapid-btn-append-human");
    const colHs: number[] = [];
    const colYs: number[] = [];
    for (let f = 0; f < 4; f += 1) {
      await app.wait(16);
      const sb = app.layout("id:chat-message-scroll");
      const col = app.layout("id:chat-stream-column");
      expect(sb).not.toBeNull();
      expect(col).not.toBeNull();
      colHs.push(Math.round(col!.height));
      colYs.push(Math.round(col!.y));
      for (let idNum = 56; idNum <= 60 + s; idNum += 1) {
        const box = app.layout(`id:chat-msg-row-rapid-m-${idNum}`);
        if (box && box.y + box.height > sb!.y + 4 && box.y < sb!.y + sb!.height - 4 && box.width <= 2) {
          placeholderFlashes += 1;
        }
      }
    }
    // Zero post-send height/offset oscillation across consecutive frames
    expect(new Set(colHs).size).toBe(1);
    expect(new Set(colYs).size).toBe(1);
    const m = getBottomMetrics(app);
    expect(Math.abs(m.gapPx!)).toBeLessThanOrEqual(4);
    expect(m.jumpBtnVisible).toBe(false);
  }
  const wc1 = app.workCounts();
  const rapidCommits = wc1.commits - wc0.commits;
  const rapidLayouts = wc1.layouts - wc0.layouts;
  expect(placeholderFlashes).toBe(0);
  expect(rapidCommits).toBeLessThanOrEqual(24);
  expect(rapidLayouts).toBeLessThanOrEqual(800);

  // Part 2: Rapid Composer Enter sends + streaming interjection (opt-human -> server echo,
  // QueueStrip viewport shrink, StreamingToolTicker, streaming deltas, final rich reply).
  const wc2 = app.workCounts();
  for (let i = 1; i <= 3; i += 1) {
    await app.type("id:chat-composer-input", `连续发送测试 #${i}`);
    await app.keyboard.press("enter");
    await app.wait(40);
    const m = getBottomMetrics(app);
    expect(Math.abs(m.gapPx!)).toBeLessThanOrEqual(4);
    expect(m.jumpBtnVisible).toBe(false);
  }

  await app.press("id:rapid-btn-start-stream-and-interject");
  await app.wait(40);
  await app.press("id:rapid-btn-delta");
  await app.wait(30);
  await app.press("id:rapid-btn-delta");
  await app.wait(30);
  await app.press("id:rapid-btn-finish-reply");
  await app.wait(60);

  const settleHs: number[] = [];
  const settleYs: number[] = [];
  const settleCommitsStart = app.workCounts().commits;
  for (let f = 0; f < 6; f += 1) {
    await app.wait(20);
    const col = app.layout("id:chat-stream-column");
    expect(col).not.toBeNull();
    settleHs.push(Math.round(col!.height));
    settleYs.push(Math.round(col!.y));
  }
  const settleCommitDelta = app.workCounts().commits - settleCommitsStart;
  const wc3 = app.workCounts();
  expect(settleCommitDelta).toBeLessThanOrEqual(2);
  expect(new Set(settleHs).size).toBe(1);
  expect(new Set(settleYs).size).toBe(1);
  // 27 typed chars + 3 Enter sends + streaming pacer frames + echo + finish (~52 commits, zero storm)
  expect(wc3.commits - wc2.commits).toBeLessThanOrEqual(80);
  const finalM = getBottomMetrics(app);
  expect(Math.abs(finalM.gapPx!)).toBeLessThanOrEqual(4);
  expect(finalM.jumpBtnVisible).toBe(false);
}, 45_000);

test("C-247: first upward wheel notch never snaps back to bottom and above-viewport height delta compensates scrollOffsetY", () => {
  const scrollToCalls: Array<{ y?: number; animated?: boolean }> = [];
  let scrollToEndCalls = 0;

  const ctrl = createTimelineFollowController({
    contentPadTop: 16,
    contentPadBottom: 16,
    stickThresholdPx: 24,
  });
  ctrl.attachRefs({
    scrollTo: (opts: { x?: number; y?: number; animated?: boolean }) => scrollToCalls.push(opts),
    scrollToEnd: () => {
      scrollToEndCalls += 1;
    },
  } as never);

  ctrl.onViewportLayout(600, true);
  ctrl.onContentLayout(1968, true); // maxScroll = 16 + 1968 + 16 - 600 = 1400
  ctrl.onScroll({ offsetY: 1400, viewportHeight: 600, contentHeight: 2000 }, true);
  expect(ctrl.followMode()).toBe(true);
  scrollToEndCalls = 0;
  scrollToCalls.length = 0;

  // 1. Light upward wheel notch while pinned -> immediately unpins, zero scrollToEnd snap-back
  ctrl.onUserWheel(-3);
  expect(ctrl.followMode()).toBe(false);
  ctrl.onScroll({ offsetY: 1388, viewportHeight: 600, contentHeight: 2000 }, true); // distance = 12 <= 24
  expect(ctrl.followMode()).toBe(false);
  expect(scrollToEndCalls).toBe(0);

  // Even a jitter scroll at the same offset while upward intent is active MUST NOT re-pin
  ctrl.onScroll({ offsetY: 1388, viewportHeight: 600, contentHeight: 2000 }, true);
  expect(ctrl.followMode()).toBe(false);
  expect(scrollToEndCalls).toBe(0);

  // 2. Reading deeper in history: above-viewport virtualized row expands +180px -> offset shifts +180px atomically
  ctrl.onScroll({ offsetY: 600, viewportHeight: 600, contentHeight: 2000 }, true);
  expect(ctrl.compensateAboveViewportDelta(180, true)).toBe(180);
  expect(ctrl.scrollOffsetY()).toBe(780);
  expect(ctrl.getLastOffsetY()).toBe(780);
  expect(scrollToCalls[scrollToCalls.length - 1]).toEqual({ y: 780, animated: false });

  // Above-viewport row shrinks -60px -> offset shifts -60px
  expect(ctrl.compensateAboveViewportDelta(-60, true)).toBe(-60);
  expect(ctrl.scrollOffsetY()).toBe(720);
  expect(scrollToCalls[scrollToCalls.length - 1]).toEqual({ y: 720, animated: false });

  // When pinned back to bottom, above-viewport delta is ignored
  ctrl.pinToBottom(true);
  expect(ctrl.followMode()).toBe(true);
  const callsBefore = scrollToCalls.length;
  expect(ctrl.compensateAboveViewportDelta(200, true)).toBe(0);
  expect(scrollToCalls.length).toBe(callsBefore);

  // When a downward wheel + downward bottom scroll occurs after unpinning, re-pin works normally
  ctrl.onUserWheel(-3);
  expect(ctrl.followMode()).toBe(false);
  ctrl.onScroll({ offsetY: 1350, viewportHeight: 600, contentHeight: 2000 }, true);
  expect(ctrl.followMode()).toBe(false);
  ctrl.onUserWheel(3);
  ctrl.onScroll({ offsetY: 1390, viewportHeight: 600, contentHeight: 2000 }, true);
  expect(ctrl.followMode()).toBe(true);
});
