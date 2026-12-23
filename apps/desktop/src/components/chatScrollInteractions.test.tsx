import type { ScrollRef } from "nsh";
import { expect, open, test } from "nsh/test";
import {
  CHAT_SCROLL_DIAG_CAPACITY,
  clearChatScrollDiagEvents,
  formatChatScrollDiagJsonl,
  getChatScrollDiagEvents,
  isChatScrollDiagEnabled,
  recordChatScrollDiag,
  setChatScrollDiagEnabled,
} from "../utils/chatScrollDiagnostics";
import { createTimelineFollowController } from "./ChatView";

function getBottomGapPx(app: Awaited<ReturnType<typeof open>>): number | null {
  const scrollBox = app.layout("id:chat-message-scroll");
  const anchorBox = app.layout("id:chat-scroll-bottom-anchor");
  if (!scrollBox || !anchorBox) return null;
  return Math.round(anchorBox.y + anchorBox.height - (scrollBox.y + scrollBox.height));
}

test("C-258 Diagnostic probe: zero overhead when disabled, bounded ring buffer and JSONL output when enabled", () => {
  clearChatScrollDiagEvents();
  setChatScrollDiagEnabled(false);
  expect(isChatScrollDiagEnabled()).toBe(false);

  recordChatScrollDiag({ event: "scroll", offsetY: 100 });
  expect(getChatScrollDiagEvents().length).toBe(0);

  setChatScrollDiagEnabled(true);
  try {
    for (let i = 0; i < CHAT_SCROLL_DIAG_CAPACITY + 25; i += 1) {
      recordChatScrollDiag({
        ts: 1000 + i,
        convKey: "global",
        event: i % 2 === 0 ? "wheel" : "scroll",
        offsetY: i,
        followMode: false,
      });
    }
    const events = getChatScrollDiagEvents();
    expect(events.length).toBe(CHAT_SCROLL_DIAG_CAPACITY);
    // Ring buffer keeps the newest entries in chronological order
    expect(events[0]!.offsetY).toBe(25);
    expect(events[events.length - 1]!.offsetY).toBe(CHAT_SCROLL_DIAG_CAPACITY + 24);

    const lines = formatChatScrollDiagJsonl().split("\n");
    expect(lines.length).toBe(CHAT_SCROLL_DIAG_CAPACITY);
    const parsedLast = JSON.parse(lines[lines.length - 1]!) as { event: string; offsetY: number };
    expect(parsedLast.offsetY).toBe(CHAT_SCROLL_DIAG_CAPACITY + 24);
  } finally {
    setChatScrollDiagEnabled(false);
    clearChatScrollDiagEvents();
  }
});

test("C-258 Scenario 1 (Unit): Alt+Tab focus return, fractional DPI clamped distance, and A<->B content micro-bounce never trigger infinite scrollToEnd oscillation", () => {
  let now = 10_000;
  let scrollToEndCalls = 0;
  const scrollToCalls: number[] = [];

  const ctrl = createTimelineFollowController({
    contentPadTop: 44,
    contentPadBottom: 16,
    stickThresholdPx: 48,
    now: () => now,
    getConvKey: () => "global",
  });
  ctrl.attachRefs({
    scrollTo: (opts: { y?: number }) => {
      if (typeof opts.y === "number") scrollToCalls.push(opts.y);
    },
    scrollToEnd: () => {
      scrollToEndCalls += 1;
    },
  } as unknown as ScrollRef);

  setChatScrollDiagEnabled(true);
  clearChatScrollDiagEvents();

  try {
    // Settled at bottom
    ctrl.onViewportLayout(700, true);
    ctrl.onContentLayout(6000, true);
    ctrl.onScroll({ offsetY: 5360, viewportHeight: 700, contentHeight: 6060 }, true);
    expect(ctrl.followMode()).toBe(true);
    scrollToEndCalls = 0;

    // 1. Alt+Tab away -> back (focus blur -> focus return)
    ctrl.onWindowFocusChange(false);
    now += 5000;
    ctrl.onWindowFocusChange(true);
    expect(scrollToEndCalls).toBe(0);

    // 2. Win32 WM_ACTIVATE / DWM sub-4px viewport & content repaint jitter within 200ms focus settle
    now += 16;
    ctrl.onViewportLayout(702, true);
    ctrl.onContentLayout(6002, true);
    ctrl.onScroll({ offsetY: 5354, viewportHeight: 702, contentHeight: 6062 }, true); // distance = 6 <= stickThreshold
    now += 16;
    ctrl.onViewportLayout(700, true);
    ctrl.onContentLayout(6000, true);
    ctrl.onScroll({ offsetY: 5355, viewportHeight: 700, contentHeight: 6060 }, true); // distance = 5
    expect(scrollToEndCalls).toBe(0);

    // 3. Past focus settle: native scroll floors 5px short of contentHeight-viewportHeight (clamped max)
    // Repeated onScroll reports at the same clamped offset MUST converge after 1 attempt (zero loop!)
    now += 300;
    for (let i = 0; i < 12; i += 1) {
      now += 16;
      ctrl.onScroll({ offsetY: 5355, viewportHeight: 700, contentHeight: 6060 }, true);
    }
    expect(scrollToEndCalls).toBeLessThanOrEqual(1);

    // 4. Rapid A <-> B alternating contentHeight micro-bounce (6000 -> 6008 -> 6000 -> 6008)
    // Must be dampened after initial growth instead of firing scrollToEnd on every reversal
    const beforeBounce = scrollToEndCalls;
    for (let i = 0; i < 8; i += 1) {
      now += 20;
      ctrl.onContentLayout(i % 2 === 0 ? 6008 : 6000, true);
    }
    expect(scrollToEndCalls - beforeBounce).toBeLessThanOrEqual(2);

    // 5. Genuine new message growth (+220px) STILL pins immediately
    const beforeRealMsg = scrollToEndCalls;
    now += 300;
    ctrl.onContentLayout(6220, true);
    expect(scrollToEndCalls).toBe(beforeRealMsg + 1);

    // 6. Downward smooth-wheel glide approaching bottom (distance 36 -> 20 -> 8 -> 0) MUST NOT hard-snap mid-glide
    ctrl.onUserWheel(-3);
    expect(ctrl.followMode()).toBe(false);
    ctrl.onScroll({ offsetY: 5500, viewportHeight: 700, contentHeight: 6280 }, true); // distance = 80
    const beforeDownGlide = scrollToEndCalls;
    now += 50;
    ctrl.onUserWheel(3);
    now += 16;
    ctrl.onScroll({ offsetY: 5544, viewportHeight: 700, contentHeight: 6280 }, true); // distance = 36 -> repins
    expect(ctrl.followMode()).toBe(true);
    now += 16;
    ctrl.onScroll({ offsetY: 5560, viewportHeight: 700, contentHeight: 6280 }, true); // distance = 20 (mid-glide)
    now += 16;
    ctrl.onScroll({ offsetY: 5572, viewportHeight: 700, contentHeight: 6280 }, true); // distance = 8 (mid-glide)
    now += 16;
    ctrl.onScroll({ offsetY: 5580, viewportHeight: 700, contentHeight: 6280 }, true); // distance = 0 (landed)
    expect(scrollToEndCalls).toBe(beforeDownGlide);

    const diag = getChatScrollDiagEvents();
    expect(diag.some((e) => e.event === "focus" && e.detail === "focused")).toBe(true);
    expect(diag.some((e) => e.event === "dampened")).toBe(true);
  } finally {
    ctrl.dispose();
    setChatScrollDiagEnabled(false);
    clearChatScrollDiagEvents();
  }
});

test("C-258 Scenarios 2-5 (Headless E2E): Windows wheel smoothness without pull-back, history reading isolation, Load-Earlier anchor lock, and Alt+Tab focus + rapid send stability", async () => {
  const readAppDiag = async (app: Awaited<ReturnType<typeof open>>) => {
    await app.press("id:rapid-btn-diag-read");
    const texts = app.texts();
    const raw = texts.find((t) => t.startsWith('{"total":'));
    expect(raw).toBeDefined();
    return JSON.parse(raw!) as { total: number; counts: Record<string, number> };
  };

  const app = await open("./chatRapidSendFlicker.fixture.tsx", {
    width: 960,
    height: 760,
    platform: "windows",
  });
  await app.wait(140);

  // Ensure no child `chat-scroll-wheel-layer` hijacks native `<Scroll smoothWheel>`
  expect(app.layout("id:chat-scroll-wheel-layer")).toBeNull();
  expect(Math.abs(getBottomGapPx(app)!)).toBeLessThanOrEqual(4);

  // -----------------------------------------------------------------------
  // Scenario 2: Single upward wheel, 5 consecutive upward wheels, micro-wheel,
  // and downward wheels back to bottom — 0 pull-back reversals!
  // -----------------------------------------------------------------------
  await app.press("id:rapid-btn-diag-on");
  const colBeforeWheel = app.layout("id:chat-stream-column")!;
  const yTrailUp: number[] = [-Math.round(colBeforeWheel.y)];

  // Single gentle upward wheel notch (-48pt) + 5 rapid notches (-120pt each) + micro trackpad (-12pt)
  const upDeltas = [-48, -120, -120, -120, -120, -120, -12];
  for (const dy of upDeltas) {
    await app.wheel("id:chat-message-scroll", { y: dy });
    await app.wait(20);
    const col = app.layout("id:chat-stream-column")!;
    yTrailUp.push(-Math.round(col.y));
  }

  // Strictly non-increasing scrollY on upward wheel (0 downward snap-back reversals!)
  let upReversals = 0;
  for (let i = 1; i < yTrailUp.length; i += 1) {
    if (yTrailUp[i]! > yTrailUp[i - 1]! + 2) {
      upReversals += 1;
    }
  }
  expect(upReversals).toBe(0);
  // Actually scrolled upward significantly (~600+ px)
  expect(yTrailUp[yTrailUp.length - 1]!).toBeLessThan(yTrailUp[0]! - 400);

  // Native smoothWheel + observer on `<Scroll>`: wheel events observed AND 0 scrollToEnd pull-backs!
  const upDiag = await readAppDiag(app);
  expect(upDiag.counts.wheel ?? 0).toBe(upDeltas.length);
  expect(upDiag.counts.scrollToEnd ?? 0).toBe(0);

  // Downward wheeling moves monotonically downward with 0 upward reversals
  const yTrailDown: number[] = [yTrailUp[yTrailUp.length - 1]!];
  for (let i = 0; i < 3; i += 1) {
    await app.wheel("id:chat-message-scroll", { y: 120 });
    await app.wait(20);
    const col = app.layout("id:chat-stream-column")!;
    yTrailDown.push(-Math.round(col.y));
  }
  let downReversals = 0;
  for (let i = 1; i < yTrailDown.length; i += 1) {
    if (yTrailDown[i]! < yTrailDown[i - 1]! - 2) {
      downReversals += 1;
    }
  }
  expect(downReversals).toBe(0);
  expect(yTrailDown[yTrailDown.length - 1]!).toBeGreaterThan(yTrailDown[0]! + 200);

  // -----------------------------------------------------------------------
  // Scenario 3: History reading + background new message arrival -> viewport stays locked!
  // -----------------------------------------------------------------------
  // Wheel back up slightly so we're solidly in history
  await app.wheel("id:chat-message-scroll", { y: -360 });
  await app.wait(40);
  const colBeforeBgMsg = app.layout("id:chat-stream-column")!;
  const offsetBeforeBgMsg = -Math.round(colBeforeBgMsg.y);
  await app.press("id:rapid-btn-diag-on");

  await app.press("id:rapid-btn-append-human");
  await app.wait(40);
  await app.press("id:rapid-btn-append-human");
  await app.wait(60);

  const colAfterBgMsg = app.layout("id:chat-stream-column")!;
  const offsetAfterBgMsg = -Math.round(colAfterBgMsg.y);
  const bgDiag = await readAppDiag(app);
  expect(bgDiag.counts.scrollToEnd ?? 0).toBe(0);
  expect(Math.abs(offsetAfterBgMsg - offsetBeforeBgMsg)).toBeLessThanOrEqual(4);

  // -----------------------------------------------------------------------
  // Scenario 4: Expand earlier history upward (`chat-load-earlier-btn`) -> anchor stays in place!
  // -----------------------------------------------------------------------
  for (let i = 0; i < 6; i += 1) {
    await app.wheel("id:chat-message-scroll", { y: -1500 });
    await app.wait(20);
  }
  await app.wait(80);
  const scrollBox4 = app.layout("id:chat-message-scroll")!;
  let visibleAnchorRowId: string | null = null;
  let anchorYBefore = 0;
  for (let i = 1; i <= 50; i += 1) {
    const rid = `id:chat-msg-row-rapid-m-${i}`;
    const box = app.layout(rid);
    if (box && box.y >= scrollBox4.y + 8 && box.y < scrollBox4.y + scrollBox4.height - 24) {
      visibleAnchorRowId = rid;
      anchorYBefore = Math.round(box.y);
      break;
    }
  }
  expect(visibleAnchorRowId).not.toBeNull();
  const colBeforePrepend = app.layout("id:chat-stream-column")!;

  await app.press("id:chat-load-earlier-btn");
  await app.wait(120);

  expect(app.layout("id:chat-msg-row-rapid-m-1")).not.toBeNull();
  const anchorAfterPrepend = app.layout(visibleAnchorRowId!);
  const colAfterPrepend = app.layout("id:chat-stream-column")!;
  expect(anchorAfterPrepend).not.toBeNull();
  // Visible anchor row stays locked within tight tolerance after prepending earlier messages
  const anchorDriftPx = Math.abs(Math.round(anchorAfterPrepend!.y) - anchorYBefore);
  expect(anchorDriftPx).toBeLessThanOrEqual(16);
  expect(colAfterPrepend.height).toBeGreaterThan(colBeforePrepend.height + 500);

  // -----------------------------------------------------------------------
  // Scenario 5: Jump back to bottom, simulate Alt+Tab blur/refocus + lifecycle return
  // + background message arrival -> 0 self-oscillation, 0 jitter!
  // -----------------------------------------------------------------------
  await app.press("id:chat-scroll-bottom-btn");
  await app.wait(100);
  expect(Math.abs(getBottomGapPx(app)!)).toBeLessThanOrEqual(4);

  // Pure Alt+Tab away to external app (LibTV) and back to ANNA (zero mouse movement)
  await app.press("id:rapid-btn-diag-on");
  const commitsBeforeAltTab = app.workCounts().commits;
  await app.press("id:rapid-btn-win-blur");
  await app.setLifecycle("inactive");
  await app.wait(60);
  await app.setLifecycle("active");
  await app.press("id:rapid-btn-win-focus");

  const postAltTabHs: number[] = [];
  const postAltTabYs: number[] = [];
  for (let f = 0; f < 8; f += 1) {
    await app.wait(25);
    const col = app.layout("id:chat-stream-column")!;
    postAltTabHs.push(Math.round(col.height));
    postAltTabYs.push(Math.round(col.y));
  }
  expect(new Set(postAltTabHs).size).toBe(1);
  expect(new Set(postAltTabYs).size).toBe(1);
  expect(app.workCounts().commits - commitsBeforeAltTab).toBeLessThanOrEqual(4);
  const altTabDiag = await readAppDiag(app);
  expect(altTabDiag.counts.focus ?? 0).toBe(2);
  expect(altTabDiag.counts.scrollToEnd ?? 0).toBe(0);

  // Background message arrives while Alt+Tabbed away -> Alt+Tab back -> settles cleanly with 0 oscillation
  await app.press("id:rapid-btn-win-blur");
  await app.setLifecycle("background");
  await app.press("id:rapid-btn-append-human");
  await app.wait(50);
  await app.setLifecycle("active");
  await app.press("id:rapid-btn-win-focus");
  await app.wait(60);

  const postBgHs: number[] = [];
  const postBgYs: number[] = [];
  const commitsAfterBgSettle = app.workCounts().commits;
  for (let f = 0; f < 6; f += 1) {
    await app.wait(25);
    const col = app.layout("id:chat-stream-column")!;
    postBgHs.push(Math.round(col.height));
    postBgYs.push(Math.round(col.y));
  }
  expect(new Set(postBgHs).size).toBe(1);
  expect(new Set(postBgYs).size).toBe(1);
  expect(app.workCounts().commits - commitsAfterBgSettle).toBeLessThanOrEqual(1);
  expect(Math.abs(getBottomGapPx(app)!)).toBeLessThanOrEqual(4);
  await app.press("id:rapid-btn-diag-off");
}, 45_000);
