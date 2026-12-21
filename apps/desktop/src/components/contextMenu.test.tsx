import { expect, open, test } from "nsh/test";
import {
  clampContextMenuPosition,
  estimateContextMenuWidth,
  findNextContextMenuIndex,
  type ContextMenuEntry,
} from "./ContextMenu";
import {
  captureContextMenuSelection,
  createSelectionSnapshotTracker,
  normalizeSelectedSnippet,
  SELECTION_CLEAR_GRACE_MS,
} from "./MarkdownMessage";
import { formatMarkdownQuotes } from "./ChatView";

const RPC_HOST = { host: { params: {}, handlers: { "anna.rpc": null } } } as const;

let ctxSeq = 98000;
async function emitDemoEvent(
  app: Awaited<ReturnType<typeof open>>,
  type: string,
  payload: Record<string, unknown>,
  extra?: { projectId?: string; subAgentId?: string },
) {
  ctxSeq += 1;
  await app.host.send("anna.event", {
    seqId: ctxSeq,
    transient: false,
    ts: Date.now(),
    type,
    ...(extra ?? {}),
    payload,
  });
}

test("clampContextMenuPosition & keyboard index helpers guard viewport bounds and skip separators/disabled", () => {
  const entries: ContextMenuEntry[] = [
    { label: "复制", shortcut: "Ctrl+C", icon: "file-text", onSelect: () => {} },
    { type: "separator", id: "s1" },
    { label: "禁用项", disabled: true, onSelect: () => {} },
    { label: "引用到会话", icon: "chat", onSelect: () => {} },
  ];

  // Width accounts for label + icon + shortcut hint
  const w = estimateContextMenuWidth(entries, 13, 1400);
  expect(w).toBeGreaterThanOrEqual(220);

  // Near bottom-right corner -> flips upward & clamps inside right margin
  const br = clampContextMenuPosition({ x: 1430, y: 890 }, entries, { width: 1440, height: 900 }, 13);
  expect(br.left + br.width).toBeLessThanOrEqual(1440 - 8);
  expect(br.top).toBeLessThan(890);
  expect(br.top).toBeGreaterThanOrEqual(8);

  // Near top-left negative anchor -> clamps to safe margin
  const tl = clampContextMenuPosition({ x: -20, y: -10 }, entries, { width: 1440, height: 900 }, 13);
  expect(tl.left).toBe(8);
  expect(tl.top).toBe(8);

  // Keyboard navigation skips separators & disabled entries and wraps cleanly
  expect(findNextContextMenuIndex(entries, -1, 1)).toBe(0);
  expect(findNextContextMenuIndex(entries, 0, 1)).toBe(3);
  expect(findNextContextMenuIndex(entries, 3, 1)).toBe(0);
  expect(findNextContextMenuIndex(entries, 0, -1)).toBe(3);
  expect(findNextContextMenuIndex(entries, -1, -1)).toBe(3);
});

test("Chat message right-click uses ANNA custom ContextMenuHost (copy, quote, Esc, outside click, keyboard)", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  await emitDemoEvent(app, "chat.message", {
    message: {
      id: "srv-ctx-test-1",
      channel: "anna",
      senderKind: "anna",
      senderName: "ANNA",
      contentMd: "统一使用 ANNA 自绘右键菜单验证文本。",
      createdAt: Date.now(),
    },
  });

  // 1. Right-click message markdown -> custom ANNA menu opens, OS native menu stays null
  await app.rightClick("id:chat-msg-md-srv-ctx-test-1");
  expect(app.menu()).toBeNull();
  expect(app.layout("id:anna-context-menu")).not.toBeNull();
  expect(app.layout("id:ctx-msg-copy")).not.toBeNull();
  expect(app.layout("id:ctx-msg-quote")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("Ctrl+C");

  // 2. Escape dismisses the menu
  await app.keyboard.press("escape");
  expect(app.layout("id:anna-context-menu")).toBeNull();

  // 3. Click outside (backdrop) dismisses the menu
  await app.rightClick("id:chat-msg-md-srv-ctx-test-1");
  expect(app.layout("id:anna-context-menu")).not.toBeNull();
  await app.press("id:anna-context-menu-backdrop");
  expect(app.layout("id:anna-context-menu")).toBeNull();

  // 4. Copy action closes menu and copies message content to clipboard
  await app.rightClick("id:chat-msg-md-srv-ctx-test-1");
  await app.press("id:ctx-msg-copy");
  expect(app.layout("id:anna-context-menu")).toBeNull();
  expect(app.clipboard()).toBe("统一使用 ANNA 自绘右键菜单验证文本。");

  // 5. Keyboard navigation: ArrowDown twice -> Quote item -> Enter triggers quote capsule
  await app.rightClick("id:chat-msg-md-srv-ctx-test-1");
  expect(app.layout("id:anna-context-menu")).not.toBeNull();
  await app.keyboard.press("down");
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  expect(app.layout("id:anna-context-menu")).toBeNull();
  expect(app.layout("id:composer-quotes-bar")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("统一使用 ANNA 自绘右键菜单验证文本。");
});

test("SelectionSnapshotTracker normalizes multiline snippets and preserves partial selection across right-click/menu-click clears", () => {
  // Multi-line normalization keeps readable line breaks and trims trailing spaces / excessive blank lines
  expect(
    normalizeSelectedSnippet("  第一行 `inlineCode`   \r\n第二行 **加粗**  \r\n\r\n\r\n第三行  "),
  ).toBe("第一行 `inlineCode`\n第二行 **加粗**\n\n第三行");

  const tracker = createSelectionSnapshotTracker(350);
  expect(tracker.snapshot(1000)).toBe("");

  // Active partial selection is returned directly
  expect(tracker.update("局部第一行\r\n局部第二行", 1000)).toBe("局部第一行\n局部第二行");
  expect(tracker.snapshot(1050)).toBe("局部第一行\n局部第二行");

  // If right-mousedown clears selection right before onContextMenu (within grace window), snapshot recovers it
  expect(tracker.update("", 1100)).toBe("");
  expect(tracker.snapshot(1100 + 80)).toBe("局部第一行\n局部第二行");
  expect(tracker.snapshot(1100 + SELECTION_CLEAR_GRACE_MS)).toBe("局部第一行\n局部第二行");

  // Once outside the grace window (user deliberately deselected earlier), snapshot returns empty -> falls back to full message
  expect(tracker.snapshot(1100 + SELECTION_CLEAR_GRACE_MS + 1)).toBe("");

  // Explicit clear resets everything immediately
  tracker.update("另一段选区", 2000);
  tracker.clear();
  expect(tracker.snapshot(2010)).toBe("");

  // consumeGrace clears an already-dismissed grace cache without affecting an active selection
  tracker.update("持续选中的两行\n第二行", 3000);
  tracker.consumeGrace();
  expect(tracker.snapshot(3010)).toBe("持续选中的两行\n第二行");
  tracker.update("", 3050);
  expect(tracker.snapshot(3100)).toBe("持续选中的两行\n第二行");
  tracker.consumeGrace();
  expect(tracker.snapshot(3110)).toBe("");
});

test("captureContextMenuSelection preserves 2-line partial selection even when menu click clears TextView selection", async () => {
  const fullReply = [
    "第一行未选中内容",
    "第二行选中内容含 inlineCode 和 加粗重点",
    "第三行选中内容",
    "第四行未选中内容",
  ].join("\n");

  // Case 1: Active 2-line selection -> right-click captures -> clicking ctx-msg-quote clears selection before onSelect
  const tracker = createSelectionSnapshotTracker(350);
  let nativeSel = "第二行选中内容含 inlineCode 和 加粗重点\r\n第三行选中内容";
  tracker.update(nativeSel, 1000);

  const captured = captureContextMenuSelection(
    tracker,
    async () => nativeSel,
    1050,
  );

  // Simulate pointer-down on ContextMenuHost item clearing TextView selection BEFORE onSelect runs
  nativeSel = "";
  tracker.update("", 1200);

  const resolved = (await captured.getSelectedText()) || normalizeSelectedSnippet(fullReply);
  expect(resolved).toBe("第二行选中内容含 inlineCode 和 加粗重点\n第三行选中内容");
  expect(resolved).not.toContain("第一行未选中内容");
  expect(resolved).not.toContain("第四行未选中内容");
  expect(formatMarkdownQuotes([{ id: "q1", text: resolved }])).toBe(
    "> 第二行选中内容含 inlineCode 和 加粗重点\n> 第三行选中内容",
  );

  // Case 2: Tracker empty (onSelectionChange hadn't fired), native selectedText() queried eagerly at right-click time
  const tracker2 = createSelectionSnapshotTracker(350);
  let nativeSel2 = "仅通过原生接口读取的第一行\n仅通过原生接口读取的第二行";
  let resolveNative!: (v: string) => void;
  const captured2 = captureContextMenuSelection(
    tracker2,
    () =>
      new Promise<string>((r) => {
        resolveNative = r;
      }),
    2000,
  );
  // Capture started eagerly at menu-open time with nativeSel2
  const valueAtRightClick = nativeSel2;
  nativeSel2 = "";
  resolveNative(valueAtRightClick);

  expect(await captured2.getSelectedText()).toBe(
    "仅通过原生接口读取的第一行\n仅通过原生接口读取的第二行",
  );

  // Case 3: No selection at all -> returns empty so caller cleanly falls back to full message
  const tracker3 = createSelectionSnapshotTracker(350);
  const captured3 = captureContextMenuSelection(tracker3, async () => "", 3000);
  const resolved3 = (await captured3.getSelectedText()) || normalizeSelectedSnippet(fullReply);
  expect(resolved3).toBe(fullReply);
});

test("LeftSidebar Worker context menu stays open during background chat streaming/auto-scroll and Worker status updates", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  // 1. Right-click a running Worker card in LeftSidebar to open its context menu
  await app.rightClick("id:subagent-r-1");
  expect(app.layout("id:anna-context-menu")).not.toBeNull();

  // 2. Push multiple long chat messages (triggering ChatView content growth & programmatic
  //    auto-follow scroll) plus live subagent status/checklist updates while the menu is open
  for (let i = 1; i <= 6; i += 1) {
    await app.host.send("anna.event", {
      seqId: 9950 + i,
      type: "chat.message",
      payload: {
        message: {
          id: `srv-bg-stream-msg-${i}`,
          channel: "anna",
          senderKind: "anna",
          senderName: "ANNA",
          contentMd: `后台流式推进更新 #${i}\n\n${"正在持续运行测试与日志输出，触发聊天区内容增长与自动滚底。\n".repeat(4)}`,
          createdAt: Date.now() + i * 100,
        },
      },
    });
  }

  await app.host.send("anna.event", {
    seqId: 9960,
    type: "subagent.updated",
    payload: {
      subAgent: {
        id: "r-1",
        projectId: "proj-core",
        code: "REVIEWER-1",
        status: "running",
        updatedAt: Date.now() + 1000,
        checklist: [
          {
            id: "chk-live-1",
            title: "后台状态推送更新",
            status: "running",
            updatedAt: Date.now() + 1000,
          },
        ],
      },
    },
  });

  // 3. The LeftSidebar context menu must remain open and intact
  expect(app.layout("id:anna-context-menu")).not.toBeNull();

  // 4. Normal dismissal interactions still work: Esc closes the menu
  await app.keyboard.press("escape");
  expect(app.layout("id:anna-context-menu")).toBeNull();

  // 5. Re-open and verify clicking outside (backdrop) closes the menu
  await app.rightClick("id:subagent-r-1");
  expect(app.layout("id:anna-context-menu")).not.toBeNull();
  await app.press("id:anna-context-menu-backdrop");
  expect(app.layout("id:anna-context-menu")).toBeNull();
});

test("C-064: Menus have zero vertical top/bottom gap so first & last items sit flush against menu border", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // 1. ContextMenu (LeftSidebar project right-click) -> zero top/bottom gap (1px border only)
  await app.rightClick("id:sidebar-project-collapse-proj-app-core");
  const ctxMenu = app.layout("id:anna-context-menu");
  const ctxFirst = app.layout("id:project-menu-pin-proj-app-core");
  const ctxLast = app.layout("id:project-menu-delete-proj-app-core");
  expect(ctxMenu && ctxFirst && ctxLast).toBeTruthy();
  if (ctxMenu && ctxFirst && ctxLast) {
    expect(Math.abs(ctxFirst.y - (ctxMenu.y + 1))).toBeLessThanOrEqual(1);
    expect(Math.abs((ctxLast.y + ctxLast.height) - (ctxMenu.y + ctxMenu.height - 1))).toBeLessThanOrEqual(1);
  }
  await app.keyboard.press("escape");

  // 2. LeftSidebar '+' add dropdown menu -> zero top/bottom gap
  await app.press("id:sidebar-new-project");
  const addMenu = app.layout("id:sidebar-add-menu");
  const addFirst = app.layout("id:sidebar-add-menu-new-project");
  const addLast = app.layout("id:sidebar-add-menu-new-group");
  expect(addMenu && addFirst && addLast).toBeTruthy();
  if (addMenu && addFirst && addLast) {
    expect(Math.abs(addFirst.y - (addMenu.y + 1))).toBeLessThanOrEqual(1);
    expect(Math.abs((addLast.y + addLast.height) - (addMenu.y + addMenu.height - 1))).toBeLessThanOrEqual(1);
  }
  await app.keyboard.press("escape");

  // 3. TopBar locale menu -> zero top/bottom gap
  await app.press("id:topbar-locale-toggle");
  const locMenu = app.layout("id:topbar-locale-menu");
  const locFirst = app.layout("id:topbar-lang-zh");
  const locLast = app.layout("id:topbar-lang-en");
  expect(locMenu && locFirst && locLast).toBeTruthy();
  if (locMenu && locFirst && locLast) {
    expect(Math.abs(locFirst.y - (locMenu.y + 1))).toBeLessThanOrEqual(1);
    expect(Math.abs((locLast.y + locLast.height) - (locMenu.y + locMenu.height - 1))).toBeLessThanOrEqual(1);
  }
  await app.keyboard.press("escape");
});

test("C-205 chk_117: clampContextMenuPosition button-anchored upward placement & LeftSidebar bottom remote node '...' menu never drifts to top", async () => {
  const peerEntries: ContextMenuEntry[] = [
    { label: "仅看主对话", icon: "chat", onSelect: () => {} },
    { label: "合并进简报", icon: "briefing", onSelect: () => {} },
    { type: "separator", id: "sep-1" },
    { label: "在右侧栏打开", icon: "check", onSelect: () => {} },
    { label: "在中间主舞台打开", icon: "circle-outline", onSelect: () => {} },
    { type: "separator", id: "sep-2" },
    { label: "重连 / Ping", icon: "refresh", onSelect: () => {} },
  ];

  // 1. Pure helper: bottom-left '...' button opens upward directly above the button and clamps left edge
  const btnRect = { x: 232, y: 830, width: 18, height: 18 };
  const pos = clampContextMenuPosition(
    { x: btnRect.x + 9, y: btnRect.y + 9 },
    peerEntries,
    { width: 1440, height: 900 },
    13,
    8,
    { anchorRect: btnRect, placement: "top", align: "end" },
  );
  // Estimated height = 2 + 5 * 32 + 2 * 9 = 180 -> menu bottom sits 4px above btnRect.y
  expect(pos.top).toBe(btnRect.y - 180 - 4);
  expect(pos.left + pos.width).toBe(btnRect.x + btnRect.width);
  expect(pos.left).toBeGreaterThanOrEqual(8);

  // Narrow sidebar where anchorRight - menuWidth < margin -> clamps cleanly to left margin (8)
  const narrowBtn = { x: 160, y: 830, width: 18, height: 18 };
  const narrowPos = clampContextMenuPosition(
    { x: 169, y: 839 },
    peerEntries,
    { width: 1440, height: 900 },
    13,
    8,
    { anchorRect: narrowBtn, placement: "top", align: "end" },
  );
  expect(narrowPos.left).toBe(8);
  expect(narrowPos.top).toBe(narrowBtn.y - 180 - 4);

  // Near top edge with preferred placement="top" -> flips below button instead of clipping off top
  const topBtn = { x: 232, y: 40, width: 18, height: 18 };
  const topPos = clampContextMenuPosition(
    { x: 241, y: 49 },
    peerEntries,
    { width: 1440, height: 900 },
    13,
    8,
    { anchorRect: topBtn, placement: "top", align: "end" },
  );
  expect(topPos.top).toBe(topBtn.y + topBtn.height + 4);

  // 2. Full headless UI test: click bottom remote node '...' button in LeftSidebar
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 980,
    platform: "windows",
    ...RPC_HOST,
  });

  await emitDemoEvent(app, "remote.peersUpdated", {
    peers: [
      {
        id: "peer_mac_c205",
        hostId: "host_mac_c205",
        hostName: "MAC",
        customName: "MAC",
        connectionMode: "lan",
        lanUrl: "http://192.168.1.90:48219",
        relayUrl: null,
        status: "online",
        activeTransport: "lan",
        lastSeenAt: Date.now(),
        lastError: null,
        createdAt: Date.now() - 60_000,
        projectCount: 1,
        activeWorkerCount: 0,
        activeWorkersCount: 0,
        latencyMs: 6,
        remoteVersion: "0.16.0",
      },
    ],
  });

  await app.waitUntil(() => app.layout("id:sidebar-remote-peer-prefs-btn-peer_mac_c205") !== null);
  const btnLayout = app.layout("id:sidebar-remote-peer-prefs-btn-peer_mac_c205")!;
  // Confirm the button actually sits near the bottom of the 980px sidebar
  expect(btnLayout.y).toBeGreaterThan(700);

  await app.press("id:sidebar-remote-peer-prefs-btn-peer_mac_c205");
  await app.waitUntil(() => app.layout("id:anna-context-menu") !== null);
  const menuLayout = app.layout("id:anna-context-menu")!;

  // Menu MUST open upward tightly anchored right above the '...' button (NEVER drifted to top!)
  expect(menuLayout.y).toBeGreaterThanOrEqual(8);
  expect(menuLayout.y + menuLayout.height).toBeLessThanOrEqual(btnLayout.y + 1);
  expect(btnLayout.y - (menuLayout.y + menuLayout.height)).toBeLessThanOrEqual(12);
  // Horizontally inside viewport and aligned near the '...' button
  expect(menuLayout.x).toBeGreaterThanOrEqual(8);
  expect(menuLayout.x + menuLayout.width).toBeLessThanOrEqual(1440 - 8);
  expect(Math.abs((menuLayout.x + menuLayout.width) - (btnLayout.x + btnLayout.width))).toBeLessThanOrEqual(24);

  await app.keyboard.press("escape");
  expect(app.layout("id:anna-context-menu")).toBeNull();
});
