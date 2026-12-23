import type { ScrollRef } from "nsh";
import { signal } from "nsh";
import { expect, open, test } from "nsh/test";
import {
  clearWorkspaceBasenameCache,
  getCachedWorkspaceBasenames,
  indexWorkspaceBasenames,
} from "../client/localFs";
import type { ChatMessage } from "../client/types";
import {
  CHAT_LEVEL_SLIDE_DURATION_MS,
  CHAT_LEVEL_TABS,
  createRowLayoutBatcher,
  createTimelineFollowController,
  sameMessageListRef,
  type RowLayoutRect,
} from "./ChatView";
import {
  buildEnrichedMarkdownDocument,
  clearEnrichedMarkdownCache,
} from "./MarkdownMessage";
import { createSlidingTabs } from "./SlidingTabs";

test("P0 · createSlidingTabs keepAliveIds retains visited keep-alive slots in hidden state while unmounting others", () => {
  const tabs = [
    { id: "chat", label: "Chat" },
    { id: "automations", label: "Automations" },
    { id: "hooks", label: "Hooks" },
  ] as const;
  type TabId = (typeof tabs)[number]["id"];
  const active = signal<TabId>("chat");

  const ctrl = createSlidingTabs({
    tabs: () => tabs,
    active,
    onChange: (id) => active.set(id),
    durationMs: 0,
    keepAliveIds: ["chat"],
  });

  // Initially only chat is mounted and visible
  expect(ctrl.slots()).toEqual(["chat"]);
  expect(ctrl.isHidden("chat")).toBe(false);

  // Switching to automations keeps chat mounted but hidden
  active.set("automations");
  expect(ctrl.slots()).toEqual(["chat", "automations"]);
  expect(ctrl.isHidden("chat")).toBe(true);
  expect(ctrl.isHidden("automations")).toBe(false);

  // Switching to hooks unmounts automations while chat stays mounted & hidden
  active.set("hooks");
  expect(ctrl.slots()).toEqual(["chat", "hooks"]);
  expect(ctrl.isHidden("chat")).toBe(true);
  expect(ctrl.isHidden("hooks")).toBe(false);

  // Switching back to chat unhides chat and unmounts hooks
  active.set("chat");
  expect(ctrl.slots()).toEqual(["chat"]);
  expect(ctrl.isHidden("chat")).toBe(false);
});

test("P0 + P1 · SlidingTabs keep-alive preserves ChatView instance, ChatView tail-windows 50 messages, and CrossSessionMessageBubble lazily mounts Markdown", async () => {
  const app = await open("./chatPerfOpt.fixture.tsx", {
    width: 1280,
    height: 840,
    platform: "windows",
  });

  // 1. P1 Tail window: 121 total messages (bulk-msg-1..120 + bulk-msg-cross-1) -> only last 50 rendered initially
  // Last 50 = bulk-msg-72..120 (49) + bulk-msg-cross-1 (1)
  expect(app.layout("id:chat-msg-row-bulk-msg-cross-1")).not.toBeNull();
  expect(app.layout("id:chat-msg-row-bulk-msg-120")).not.toBeNull();
  expect(app.layout("id:chat-msg-row-bulk-msg-72")).not.toBeNull();
  expect(app.layout("id:chat-msg-row-bulk-msg-71")).toBeNull();
  expect(app.layout("id:chat-msg-row-bulk-msg-1")).toBeNull();
  expect(app.layout("id:chat-load-earlier-btn")).not.toBeNull();

  // 2. P1 Lazy Markdown in collapsed CrossSessionMessageBubble: body & MarkdownMessage are NOT mounted before expand
  expect(app.layout("id:cross-session-bubble-bulk-msg-cross-1")).not.toBeNull();
  expect(app.layout("id:cross-session-body-bulk-msg-cross-1")).toBeNull();
  expect(app.layout("id:chat-msg-md-bulk-msg-cross-1")).toBeNull();
  expect(app.texts().join("\n")).not.toContain("惰性挂载验证");

  // Expand the cross-session card -> MarkdownMessage mounts lazily
  await app.press("id:cross-session-toggle-bulk-msg-cross-1");
  expect(app.layout("id:cross-session-body-bulk-msg-cross-1")).not.toBeNull();
  expect(app.layout("id:chat-msg-md-bulk-msg-cross-1")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("惰性挂载验证");

  // 3. P1 Click "Load earlier" once -> expands local window from 50 to 100 (bulk-msg-22..120 + cross-1)
  await app.press("id:chat-load-earlier-btn");
  expect(app.layout("id:chat-msg-row-bulk-msg-71")).not.toBeNull();
  expect(app.layout("id:chat-msg-row-bulk-msg-22")).not.toBeNull();
  expect(app.layout("id:chat-msg-row-bulk-msg-21")).toBeNull();
  expect(app.layout("id:chat-load-earlier-btn")).not.toBeNull();

  // Click "Load earlier" a second time -> expands to 150 (all 121 messages visible, button hides when hasMore is false)
  await app.press("id:chat-load-earlier-btn");
  expect(app.layout("id:chat-msg-row-bulk-msg-1")).not.toBeNull();
  expect(app.layout("id:chat-load-earlier-btn")).toBeNull();

  // 4. P0 Keep-Alive: switching chat -> automations -> hooks -> chat NEVER unmounts or remounts ChatView
  expect(app.texts().join("\n")).toContain("chat-mounts:1");
  expect(app.texts().join("\n")).toContain("chat-unmounts:0");

  await app.press("id:perf-tab-automations");
  expect(app.layout("id:tracked-auto-slot")).not.toBeNull();
  expect(app.layout("id:tracked-chat-slot")).toBeNull();
  expect(app.texts().join("\n")).toContain("chat-mounts:1");
  expect(app.texts().join("\n")).toContain("chat-unmounts:0");
  expect(app.texts().join("\n")).toContain("auto-mounts:1");

  await app.press("id:perf-tab-hooks");
  expect(app.layout("id:tracked-hooks-slot")).not.toBeNull();
  expect(app.layout("id:tracked-auto-slot")).toBeNull();
  expect(app.layout("id:tracked-chat-slot")).toBeNull();
  // Non-keep-alive automations slot WAS unmounted, while chat slot stayed mounted!
  expect(app.texts().join("\n")).toContain("auto-unmounts:1");
  expect(app.texts().join("\n")).toContain("chat-mounts:1");
  expect(app.texts().join("\n")).toContain("chat-unmounts:0");

  await app.press("id:perf-tab-chat");
  expect(app.layout("id:tracked-chat-slot")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("chat-mounts:1");
  expect(app.texts().join("\n")).toContain("chat-unmounts:0");
});

test("Tab visibility return: Chat -> Memory -> Chat keeps ChatView mounted, pins to latest bottom, and does not auto-expand old history", async () => {
  const app = await open("./chatPerfOpt.fixture.tsx", {
    width: 1280,
    height: 840,
    platform: "windows",
  });

  await app.wait(120);
  const scrollBoxBefore = app.layout("id:chat-message-scroll");
  const latestBefore = app.layout("id:chat-msg-row-bulk-msg-cross-1");
  expect(scrollBoxBefore).not.toBeNull();
  expect(latestBefore).not.toBeNull();
  // Latest message sits inside the visible scroll viewport (pinned to bottom, not top)
  expect(latestBefore!.y).toBeGreaterThanOrEqual(scrollBoxBefore!.y - 2);
  expect(latestBefore!.y + latestBefore!.height).toBeLessThanOrEqual(
    scrollBoxBefore!.y + scrollBoxBefore!.height + 48,
  );
  // Tail window stays at 50 (msg 71 not mounted)
  expect(app.layout("id:chat-msg-row-bulk-msg-71")).toBeNull();

  // Switch Chat -> Memory
  await app.press("id:perf-tab-memory");
  expect(app.layout("id:tracked-memory-slot")).not.toBeNull();
  expect(app.layout("id:tracked-chat-slot")).toBeNull();
  expect(app.texts().join("\n")).toContain("chat-mounts:1");
  expect(app.texts().join("\n")).toContain("chat-unmounts:0");

  // Hidden stacked keep-alive Chat layer MUST NOT intercept clicks on active Memory tab
  await app.press("id:memory-interactive-btn");
  expect(app.texts().join("\n")).toContain("memory-clicks:1");

  // Push a new message AND streaming delta while Chat is hidden on Memory tab
  await app.press("id:perf-push-new-msg");
  await app.press("id:perf-stream-delta");
  // Streaming Markdown stays paused while hidden
  expect(app.layout("id:chat-streaming-delta-text")).toBeNull();

  // Switch Memory -> Chat
  await app.press("id:perf-tab-chat");
  await app.wait(60);

  // ChatView was NEVER unmounted or remounted
  expect(app.layout("id:tracked-chat-slot")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("chat-mounts:1");
  expect(app.texts().join("\n")).toContain("chat-unmounts:0");

  // Did NOT spuriously trigger auto-expand of older history on tab return
  expect(app.layout("id:chat-msg-row-bulk-msg-71")).toBeNull();

  // Streaming delta resumes immediately on return and sits pinned at the bottom of the viewport
  const scrollBoxAfter = app.layout("id:chat-message-scroll");
  const streamingAfter = app.layout("id:chat-streaming-delta-text");
  const newestAfter = app.layout("id:chat-msg-row-bulk-msg-live-after-memory");
  expect(scrollBoxAfter).not.toBeNull();
  expect(newestAfter).not.toBeNull();
  expect(streamingAfter).not.toBeNull();
  expect(streamingAfter!.y + streamingAfter!.height).toBeLessThanOrEqual(
    scrollBoxAfter!.y + scrollBoxAfter!.height + 48,
  );
});

test("createTimelineFollowController: decouples user scroll intent from layout/streaming growth, tab switches, and prepend anchoring", () => {
  const scrollCalls: number[] = [];
  let scrollToEndCount = 0;
  const mockScrollRef = {
    scrollTo(opts: { y?: number }) {
      if (typeof opts.y === "number") scrollCalls.push(opts.y);
    },
    scrollToEnd() {
      scrollToEndCount += 1;
    },
  } as unknown as ScrollRef;

  const ctrl = createTimelineFollowController({
    contentPadTop: 16,
    contentPadBottom: 16,
    stickThresholdPx: 48,
  });
  ctrl.attachRefs(mockScrollRef);

  // 1. Initial layout: viewport 600, content column 3000 -> pins via native scrollToEnd (zero manual scrollTo)
  ctrl.onViewportLayout(600, true);
  ctrl.onContentLayout(3000, true);
  expect(ctrl.followMode()).toBe(true);
  expect(scrollToEndCount).toBeGreaterThanOrEqual(2);
  expect(scrollCalls.length).toBe(0);

  // Native scroll echo at bottom
  ctrl.onScroll({ offsetY: 2432, viewportHeight: 600, contentHeight: 3032 }, true);
  expect(ctrl.followMode()).toBe(true);

  // 2. Streaming growth / card expansion: content grows to 3400 while scroll event reports stale offset 2432
  // MUST stay in followMode and delegate to native scrollToEnd (never unpin!)
  const endBeforeGrow = scrollToEndCount;
  ctrl.onContentLayout(3400, true);
  expect(ctrl.followMode()).toBe(true);
  expect(scrollToEndCount).toBe(endBeforeGrow + 1);
  ctrl.onScroll({ offsetY: 2432, viewportHeight: 600, contentHeight: 3432 }, true);
  expect(ctrl.followMode()).toBe(true);

  // 3. Viewport resize (e.g. queue strip appears, viewport shrinks 600 -> 520): MUST stay pinned via scrollToEnd
  const endBeforeResize = scrollToEndCount;
  ctrl.onViewportLayout(520, true);
  expect(ctrl.followMode()).toBe(true);
  expect(scrollToEndCount).toBe(endBeforeResize + 1);
  ctrl.onScroll({ offsetY: 2832, viewportHeight: 520, contentHeight: 3432 }, true);
  expect(ctrl.followMode()).toBe(true);

  // 4. Genuine user wheel scroll up -> immediately releases followMode; subsequent streaming growth NEVER yanks back
  ctrl.onUserWheel(-120);
  expect(ctrl.followMode()).toBe(false);
  ctrl.onScroll({ offsetY: 1800, viewportHeight: 520, contentHeight: 3432 }, true);
  expect(ctrl.followMode()).toBe(false);
  const endBeforeStreaming = scrollToEndCount;
  const callsBeforeStreaming = scrollCalls.length;
  ctrl.onContentLayout(3900, true);
  expect(ctrl.followMode()).toBe(false);
  expect(scrollToEndCount).toBe(endBeforeStreaming);
  expect(scrollCalls.length).toBe(callsBeforeStreaming);

  // 5. Tab switch while unpinned (reading history at 1800): returning MUST NOT yank back to bottom
  ctrl.onVisibilityChange(false);
  ctrl.onContentLayout(4200, false);
  ctrl.onVisibilityChange(true);
  expect(ctrl.followMode()).toBe(false);
  expect(scrollToEndCount).toBe(endBeforeStreaming);
  expect(scrollCalls.length).toBe(callsBeforeStreaming);
  expect(ctrl.getLastOffsetY()).toBe(1800);

  // 6. Prepend older history while unpinned: column grows 4200 -> 5000 (+800), anchor shifts 1800 -> 2600
  ctrl.capturePrependAnchor();
  ctrl.onContentLayout(5000, true);
  expect(ctrl.followMode()).toBe(false);
  expect(scrollCalls[scrollCalls.length - 1]).toBe(2600);

  // 7. User scrolls back down within 48px of bottom -> automatically re-pins followMode
  ctrl.onUserWheel(200);
  ctrl.onScroll({ offsetY: 4500, viewportHeight: 520, contentHeight: 5032 }, true);
  expect(ctrl.followMode()).toBe(true);

  // 8. Keyboard upward nav (PageUp) releases followMode cleanly
  ctrl.onUserNavKey("PageUp");
  expect(ctrl.followMode()).toBe(false);

  // 9. Tab switch while pinned: background growth syncs once on return via scrollToEnd (zero timers)
  ctrl.pinToBottom(true);
  expect(ctrl.followMode()).toBe(true);
  ctrl.onVisibilityChange(false);
  ctrl.onContentLayout(5400, false);
  const endBeforeReturn = scrollToEndCount;
  ctrl.onVisibilityChange(true);
  expect(ctrl.followMode()).toBe(true);
  expect(scrollToEndCount).toBe(endBeforeReturn + 1);
  // Warm return without hidden growth emits zero extra scrollToEnd calls
  ctrl.onVisibilityChange(false);
  ctrl.onVisibilityChange(true);
  expect(scrollToEndCount).toBe(endBeforeReturn + 1);
});

test("sameMessageListRef: preserves reference identity across unrelated store updates to prevent full-list recomputation", () => {
  const m1: ChatMessage = { id: "m1", kind: "human", sender: "VILLA", subtag: "", text: "hi", time: "10:00" };
  const m2: ChatMessage = { id: "m2", kind: "anna", sender: "ANNA", subtag: "", text: "hello", time: "10:01" };
  const listA = [m1, m2];
  const listB = [m1, m2];
  const listC: ChatMessage[] = [
    m1,
    m2,
    { id: "m3", kind: "anna", sender: "ANNA", subtag: "", text: "new", time: "10:02" },
  ];

  expect(sameMessageListRef(listA, listB)).toBe(true);
  expect(sameMessageListRef(listA, listC)).toBe(false);
  expect(sameMessageListRef(undefined, listA)).toBe(false);
});

test("P2 · getCachedWorkspaceBasenames returns synchronous cache hits after warm-up", async () => {
  clearWorkspaceBasenameCache();
  const root = "E:\\Projects\\NonExistentDemoWorkspaceForCacheTest";

  // Cold miss returns null synchronously
  expect(getCachedWorkspaceBasenames(root, true)).toBeNull();

  // Warm the cache via async scan (mock fallback enabled)
  const warmed = await indexWorkspaceBasenames(root, true);

  // Subsequent sync lookup hits the exact same Map instance without async I/O
  const syncHit = getCachedWorkspaceBasenames(root, true);
  expect(syncHit).toBe(warmed);

  // Different mode key does not collide
  expect(getCachedWorkspaceBasenames(root, false)).toBeNull();

  clearWorkspaceBasenameCache();
  expect(getCachedWorkspaceBasenames(root, true)).toBeNull();
});

test("P2 · buildEnrichedMarkdownDocument hits LRU cache for identical inputs and separates distinct cache identities", () => {
  clearEnrichedMarkdownCache();
  const md = "Check `App.test.tsx` and **bold** text.";

  const first = buildEnrichedMarkdownDocument(md, {
    basePath: "E:\\repo",
    cacheIdentity: "1:0",
    resolveBareFile: (name) => (name === "App.test.tsx" ? "E:\\repo\\App.test.tsx" : null),
  });
  const second = buildEnrichedMarkdownDocument(md, {
    basePath: "E:\\repo",
    cacheIdentity: "1:0",
    resolveBareFile: (name) => (name === "App.test.tsx" ? "E:\\repo\\App.test.tsx" : null),
  });
  expect(second).toBe(first);

  const differentIdentity = buildEnrichedMarkdownDocument(md, {
    basePath: "E:\\repo",
    cacheIdentity: "2:0",
    resolveBareFile: () => null,
  });
  expect(differentIdentity).not.toBe(first);

  // Streaming documents bypass the LRU cache
  const streamA = buildEnrichedMarkdownDocument(md, { streaming: true, basePath: "E:\\repo" });
  const streamB = buildEnrichedMarkdownDocument(md, { streaming: true, basePath: "E:\\repo" });
  expect(streamB).not.toBe(streamA);
});

test("P2 · createRowLayoutBatcher coalesces bursts of record() calls into a single microtask commit", async () => {
  let state: Record<string, RowLayoutRect> = {};
  let commitCount = 0;

  const batcher = createRowLayoutBatcher(
    () => state,
    (updater) => {
      const next = updater(state);
      if (next !== state) {
        state = next;
        commitCount += 1;
      }
    },
  );

  // Simulate 50 rows firing onLayout synchronously in one layout pass
  for (let i = 0; i < 50; i++) {
    batcher.record(`row-${i}`, i * 40, 36);
  }
  // Overwrite row-0 before microtask flushes -> last value wins in same batch
  batcher.record("row-0", 0, 48);

  // Not committed yet synchronously
  expect(commitCount).toBe(0);

  // Wait one microtask
  await Promise.resolve();
  expect(commitCount).toBe(1);
  expect(Object.keys(state).length).toBe(50);
  expect(state["row-0"]).toEqual({ y: 0, h: 48 });
  expect(state["row-49"]).toEqual({ y: 49 * 40, h: 36 });

  // Recording identical values produces zero commits
  batcher.record("row-0", 0, 48);
  batcher.record("row-49", 49 * 40, 36);
  await Promise.resolve();
  expect(commitCount).toBe(1);

  // Disposing cancels any pending uncommitted writes
  batcher.record("row-99", 999, 20);
  batcher.dispose();
  await Promise.resolve();
  expect(commitCount).toBe(1);
  expect(state["row-99"]).toBeUndefined();
});

test("High-fidelity stress E2E: rich long session (Markdown + code + traces), repeated tab switches with background streaming, wheel/click isolation, and manual scroll-up anchor lock", async () => {
  const app = await open("./chatPerfOpt.fixture.tsx", {
    width: 1280,
    height: 840,
    platform: "windows",
  });

  await app.wait(80);
  const initialScrollBox = app.layout("id:chat-message-scroll");
  const initialLatest = app.layout("id:chat-msg-row-bulk-msg-cross-1");
  expect(initialScrollBox).not.toBeNull();
  expect(initialLatest).not.toBeNull();
  expect(initialLatest!.y + initialLatest!.height).toBeLessThanOrEqual(
    initialScrollBox!.y + initialScrollBox!.height + 48,
  );

  // --- Path A: 4 rounds of Chat -> Memory -> background streaming burst -> Memory scroll/click -> Chat ---
  const switchBackDurationsMs: number[] = [];
  const switchBackLayouts: number[] = [];
  const switchBackTextMeasures: number[] = [];
  const bgStreamLayouts: number[] = [];

  for (let round = 1; round <= 4; round++) {
    await app.press("id:perf-tab-memory");
    expect(app.layout("id:tracked-memory-slot")).not.toBeNull();
    expect(app.layout("id:tracked-chat-slot")).toBeNull();

    // Verify Memory tab receives both clicks AND scroll wheel without hidden Chat layer interception
    await app.press("id:memory-interactive-btn");
    await app.scroll("id:memory-scroll-list", 240);
    expect(app.texts().join("\n")).toContain(`memory-clicks:${round}`);
    const memRow0 = app.layout("id:memory-row-0");
    const memScrollBox = app.layout("id:memory-scroll-list");
    expect(memScrollBox).not.toBeNull();
    // Row 0 scrolled upward past the top of Memory scroll viewport
    expect(memRow0 === null || memRow0.y < memScrollBox!.y).toBe(true);

    // Background high-frequency streaming deltas (5 deltas per round) while Chat is hidden
    const beforeBgStream = app.workCounts();
    for (let d = 0; d < 5; d++) {
      await app.press("id:perf-stream-delta");
    }
    const afterBgStream = app.workCounts();
    bgStreamLayouts.push(afterBgStream.layouts - beforeBgStream.layouts);
    // Streaming Markdown stays paused while hidden
    expect(app.layout("id:chat-streaming-delta-text")).toBeNull();

    // Switch back Memory -> Chat and measure real layout/textMeasure work & elapsed ms
    const beforeReturn = app.workCounts();
    const t0 = performance.now();
    await app.press("id:perf-tab-chat");
    const elapsedMs = performance.now() - t0;
    const afterReturn = app.workCounts();

    switchBackDurationsMs.push(elapsedMs);
    switchBackLayouts.push(afterReturn.layouts - beforeReturn.layouts);
    switchBackTextMeasures.push(afterReturn.textMeasures - beforeReturn.textMeasures);

    // Zero ghosting: Memory slot is completely gone; Chat never remounted
    expect(app.layout("id:tracked-memory-slot")).toBeNull();
    expect(app.layout("id:tracked-chat-slot")).not.toBeNull();
    expect(app.texts().join("\n")).toContain("chat-mounts:1");
    expect(app.texts().join("\n")).toContain("chat-unmounts:0");

    // Pinned cleanly to latest streaming bottom (zero jump-to-top, zero stale offset)
    const box = app.layout("id:chat-message-scroll")!;
    const streamBox = app.layout("id:chat-streaming-delta-text");
    expect(streamBox).not.toBeNull();
    expect(streamBox!.y + streamBox!.height).toBeLessThanOrEqual(box.y + box.height + 48);
    expect(streamBox!.y + streamBox!.height).toBeGreaterThanOrEqual(box.y);
  }

  // --- Path B: User scrolls up into history -> switch to Memory -> background streaming -> return to Chat ---
  // Scroll upward 2800px deep into rich-Markdown history (past the 20-chunk streaming block)
  await app.scroll("id:chat-message-scroll", -2800);
  await app.wait(40);
  // Jump-to-bottom button appears -> confirms followMode === false
  expect(app.layout("id:chat-scroll-bottom-btn")).not.toBeNull();

  // Capture a visible historical message's exact Y coordinate before leaving Chat
  const scrollBoxHist = app.layout("id:chat-message-scroll")!;
  let anchorMsgId = "";
  let anchorYBefore = 0;
  for (let i = 120; i >= 72; i--) {
    const id = `bulk-msg-${i}`;
    const r = app.layout(`id:chat-msg-row-${id}`);
    if (r && r.y + r.height > scrollBoxHist.y + 20 && r.y < scrollBoxHist.y + scrollBoxHist.height - 20) {
      anchorMsgId = id;
      anchorYBefore = r.y;
      break;
    }
  }
  expect(anchorMsgId).not.toBe("");

  // Leave Chat -> Memory, push new message + streaming delta in background
  await app.press("id:perf-tab-memory");
  await app.press("id:perf-push-new-msg");
  await app.press("id:perf-stream-delta");

  // Return Memory -> Chat (pure layer reveal while unpinned — should be near-zero layout work!)
  const beforeUnpinnedReturn = app.workCounts();
  const tUnpinned0 = performance.now();
  await app.press("id:perf-tab-chat");
  const unpinnedReturnMs = performance.now() - tUnpinned0;
  const afterUnpinnedReturn = app.workCounts();

  // Anchor historical message stays at the EXACT same viewport Y (zero jump-to-top, zero yank-to-bottom)
  const anchorAfter = app.layout(`id:chat-msg-row-${anchorMsgId}`);
  expect(anchorAfter).not.toBeNull();
  expect(Math.abs(anchorAfter!.y - anchorYBefore)).toBeLessThanOrEqual(4);
  // Jump-to-bottom button is still visible (followMode stayed false)
  expect(app.layout("id:chat-scroll-bottom-btn")).not.toBeNull();

  // Clicking 「回到底部」 snaps back to bottom and hides the button
  await app.press("id:chat-scroll-bottom-btn");
  await app.wait(40);
  expect(app.layout("id:chat-scroll-bottom-btn")).toBeNull();
  const boxFinal = app.layout("id:chat-message-scroll")!;
  const streamFinal = app.layout("id:chat-streaming-delta-text")!;
  expect(streamFinal.y + streamFinal.height).toBeLessThanOrEqual(boxFinal.y + boxFinal.height + 48);

  // Print measured metrics for verification log
  console.log(
    JSON.stringify({
      switchBackDurationsMs: switchBackDurationsMs.map((n) => Number(n.toFixed(1))),
      switchBackLayouts,
      switchBackTextMeasures,
      bgStreamLayouts,
      unpinnedReturnMs: Number(unpinnedReturnMs.toFixed(1)),
      unpinnedReturnLayouts: afterUnpinnedReturn.layouts - beforeUnpinnedReturn.layouts,
      unpinnedReturnTextMeasures: afterUnpinnedReturn.textMeasures - beforeUnpinnedReturn.textMeasures,
      anchorDriftPx: Math.abs(anchorAfter!.y - anchorYBefore),
    }),
  );
});

test("ANNA <-> SubAgent sliding tab controller: directional offsets & keep-alive global pane", () => {
  expect(CHAT_LEVEL_TABS.map((t) => t.id)).toEqual(["global", "agent"]);
  expect(CHAT_LEVEL_SLIDE_DURATION_MS).toBeGreaterThanOrEqual(180);
  expect(CHAT_LEVEL_SLIDE_DURATION_MS).toBeLessThanOrEqual(240);

  const active = signal<"global" | "agent">("global");
  const ctrl = createSlidingTabs({
    tabs: () => CHAT_LEVEL_TABS,
    active,
    onChange: (id) => active.set(id),
    durationMs: CHAT_LEVEL_SLIDE_DURATION_MS,
    keepAliveIds: ["global"],
  });
  ctrl.measureBody({ origin: { x: 0, y: 0 }, size: { width: 800, height: 600 } });

  // Initially only ANNA (global) is mounted at offset 0
  expect(ctrl.slots()).toEqual(["global"]);
  expect(ctrl.isHidden("global")).toBe(false);
  expect(ctrl.offsetOf("global")).toBe(0);

  // Switch ANNA -> SubAgent: very first commit places agent at +800 (entering from right) and global at 0 (sliding left)
  active.set("agent");
  expect(ctrl.slots()).toEqual(["global", "agent"]);
  expect(ctrl.isHidden("global")).toBe(false);
  expect(ctrl.isHidden("agent")).toBe(false);
  expect(ctrl.offsetOf("global")).toBe(0);
  expect(ctrl.offsetOf("agent")).toBe(800);

  // Switch SubAgent -> ANNA (instant check with durationMs: 0 for settled keep-alive invariant)
  const activeInstant = signal<"global" | "agent">("global");
  const instantCtrl = createSlidingTabs({
    tabs: () => CHAT_LEVEL_TABS,
    active: activeInstant,
    onChange: (id) => activeInstant.set(id),
    durationMs: 0,
    keepAliveIds: ["global"],
  });
  activeInstant.set("agent");
  expect(instantCtrl.slots()).toEqual(["global", "agent"]);
  expect(instantCtrl.isHidden("global")).toBe(true);
  expect(instantCtrl.isHidden("agent")).toBe(false);
  activeInstant.set("global");
  expect(instantCtrl.slots()).toEqual(["global"]);
  expect(instantCtrl.isHidden("global")).toBe(false);
});

test("ANNA <-> SubAgent UI: smooth tab-like horizontal slide preserves ANNA scroll & avoids remount/flash on ← ANNA and sidebar switch", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { handlers: { "anna.rpc": () => ({ ok: true }) } },
  });

  // Hydrate enough ANNA messages to make ANNA's scroll container scrollable
  const baseTs = Date.now() - 600_000;
  for (let i = 1; i <= 24; i++) {
    await app.host.send("anna.event", {
      seqId: 50_000 + i,
      transient: false,
      ts: baseTs + i * 1000,
      type: "chat.message",
      payload: {
        message: {
          id: `anna-keepalive-msg-${i}`,
          channel: "anna",
          projectId: null,
          senderKind: i % 2 === 0 ? "anna" : "human",
          senderName: i % 2 === 0 ? "ANNA" : "VILLA",
          contentMd: `ANNA 保活验证消息 #${i}：确认切入子 Agent 后再切回 ANNA 时不卸载、不闪白、滚动位置零漂移。`,
          createdAt: baseTs + i * 1000,
        },
      },
    });
  }
  await app.wait(60);

  const slideBody = app.layout("id:chat-level-slide-body")!;
  expect(slideBody).not.toBeNull();
  expect(app.layout("id:chat-level-slot-global")).not.toBeNull();
  expect(app.layout("id:chat-level-slot-agent")).toBeNull();

  // Scroll up in ANNA so followMode becomes false and jump-to-bottom appears
  await app.scroll("id:chat-message-scroll", -600);
  await app.wait(60);
  expect(app.layout("id:chat-scroll-bottom-btn")).not.toBeNull();

  const scrollBox = app.layout("id:chat-message-scroll")!;
  let anchorId = "";
  let anchorYBefore = 0;
  for (let i = 24; i >= 1; i--) {
    const id = `anna-keepalive-msg-${i}`;
    const r = app.layout(`id:chat-msg-row-${id}`);
    if (r && r.y + r.height > scrollBox.y + 20 && r.y < scrollBox.y + scrollBox.height - 20) {
      anchorId = id;
      anchorYBefore = r.y;
      break;
    }
  }
  expect(anchorId).not.toBe("");

  // Spawn & select a Sub-Agent -> slides in from right, ANNA stays kept-alive hidden
  await app.host.send("anna.event", {
    seqId: 50_100,
    transient: false,
    ts: Date.now(),
    type: "subagent.spawned",
    projectId: "proj-app-core",
    payload: {
      subAgent: {
        id: "sa-slide-target",
        projectId: "proj-app-core",
        code: "SLIDE-TEST",
        taskTitle: "平滑滑动切换验证",
        taskSpecMd: "验证 ANNA 与子 Agent 页签式平滑滑动切换",
        branch: "wt/slide-test",
        cliDriver: "claude",
        status: "running",
      },
    },
  });
  await app.press("id:subagent-sa-slide-target");
  await app.wait(320);

  const agentSlot = app.layout("id:chat-level-slot-agent")!;
  expect(agentSlot).not.toBeNull();
  expect(Math.abs(agentSlot.x - slideBody.x)).toBeLessThanOrEqual(2);
  // ANNA slot is kept-alive hidden (zero pointer/a11y bleed, invisible to layout hit-testing)
  expect(app.layout("id:chat-level-slot-global")).toBeNull();

  // 1. Return via top `← ANNA` breadcrumb -> slides back from left, ANNA scroll anchor preserved!
  await app.press("id:stage-breadcrumb-back-anna");
  await app.wait(320);

  const globalSlotBack1 = app.layout("id:chat-level-slot-global")!;
  expect(globalSlotBack1).not.toBeNull();
  expect(Math.abs(globalSlotBack1.x - slideBody.x)).toBeLessThanOrEqual(2);
  expect(app.layout("id:chat-level-slot-agent")).toBeNull();
  expect(app.layout("id:chat-scroll-bottom-btn")).not.toBeNull();
  const anchorAfterBreadcrumb = app.layout(`id:chat-msg-row-${anchorId}`)!;
  expect(anchorAfterBreadcrumb).not.toBeNull();
  expect(Math.abs(anchorAfterBreadcrumb.y - anchorYBefore)).toBeLessThanOrEqual(4);

  // 2. Enter Sub-Agent again and return via LeftSidebar ANNA card -> same clean slide & preserved scroll!
  await app.press("id:subagent-sa-slide-target");
  await app.wait(320);
  expect(app.layout("id:chat-level-slot-agent")).not.toBeNull();

  await app.press("id:sidebar-card-anna");
  await app.wait(320);
  const globalSlotBack2 = app.layout("id:chat-level-slot-global")!;
  expect(globalSlotBack2).not.toBeNull();
  expect(Math.abs(globalSlotBack2.x - slideBody.x)).toBeLessThanOrEqual(2);
  expect(app.layout("id:chat-level-slot-agent")).toBeNull();
  const anchorAfterSidebar = app.layout(`id:chat-msg-row-${anchorId}`)!;
  expect(anchorAfterSidebar).not.toBeNull();
  expect(Math.abs(anchorAfterSidebar.y - anchorYBefore)).toBeLessThanOrEqual(4);
});
