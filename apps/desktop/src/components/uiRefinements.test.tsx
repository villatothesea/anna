import { expect, open, test } from "nsh/test";
import { resolveEventConversationKey } from "../client/annaClient";
import {
  computeComposerBoundaryArrowSelection,
  computeOrderedListNewline,
  detectSingleNewlineInsertion,
  resolveComposerBoundaryArrowTargets,
} from "../client/composerBridge";
import {
  fileToAttachmentResult,
  filterVisibleQueueItems,
  resolveHumanSenderLabel,
} from "./ChatView";
import type { ChatMessage, ChatQueueItem } from "../client/types";

test("computeOrderedListNewline: continues numbered lists, preserves indent/delimiter, and exits on empty prefix", () => {
  // Basic 1. continuation
  const r1 = computeOrderedListNewline("1. 左侧工作台栏", "1. 左侧工作台栏".length);
  expect(r1).toEqual({
    value: "1. 左侧工作台栏\n2. ",
    selection: "1. 左侧工作台栏\n2. ".length,
    kind: "continue",
  });

  // Multi-digit continuation (10. -> 11.)
  const r2 = computeOrderedListNewline("10. tenth item", "10. tenth item".length);
  expect(r2).toEqual({
    value: "10. tenth item\n11. ",
    selection: "10. tenth item\n11. ".length,
    kind: "continue",
  });

  // Preserves leading indentation and `)` delimiter
  const r3 = computeOrderedListNewline("  2) nested item", "  2) nested item".length);
  expect(r3).toEqual({
    value: "  2) nested item\n  3) ",
    selection: "  2) nested item\n  3) ".length,
    kind: "continue",
  });

  // Mid-line split keeps trailing content on the new numbered line and places caret right after `2. `
  const r4 = computeOrderedListNewline("1. hello world", 8, 8);
  expect(r4).toEqual({
    value: "1. hello\n2.  world",
    selection: 12,
    kind: "continue",
  });

  // Selection replacement
  const r5 = computeOrderedListNewline("1. hello world", 9, 14);
  expect(r5).toEqual({
    value: "1. hello \n2. ",
    selection: 13,
    kind: "continue",
  });

  // Empty numbered prefix on a subsequent line -> clears empty prefix and inserts plain newline
  const r6 = computeOrderedListNewline("1. first\n2. second\n3. ", "1. first\n2. second\n3. ".length);
  expect(r6).toEqual({
    value: "1. first\n2. second\n\n",
    selection: "1. first\n2. second\n\n".length,
    kind: "exit",
  });

  // Empty numbered prefix on the first line
  const r7 = computeOrderedListNewline("1. ", 3);
  expect(r7).toEqual({
    value: "\n",
    selection: 1,
    kind: "exit",
  });

  // Non-numbered lines or missing space after delimiter -> null (keep plain newline)
  expect(computeOrderedListNewline("hello world", 11)).toBeNull();
  expect(computeOrderedListNewline("1.no-space", 10)).toBeNull();
  expect(computeOrderedListNewline("- bullet item", 13)).toBeNull();
  // Caret inside prefix itself (`1|. foo`) -> null
  expect(computeOrderedListNewline("1. foo", 1)).toBeNull();
});

test("detectSingleNewlineInsertion: locates single newline insertion accurately", () => {
  expect(detectSingleNewlineInsertion("1. foo", "1. foo\n", 6, 6)).toEqual({ start: 6, end: 6 });
  expect(detectSingleNewlineInsertion("1. foo bar", "1. foo\n bar", 6, 6)).toEqual({ start: 6, end: 6 });
  expect(detectSingleNewlineInsertion("1. foo bar", "1. foo\n", 6, 10)).toEqual({ start: 6, end: 10 });
  // Pasted multi-line chunk is NOT a single newline insertion
  expect(detectSingleNewlineInsertion("1. foo", "1. foo\nline2")).toBeNull();
});

test("computeComposerBoundaryArrowSelection: single-line, multi-line first/middle/last line, and Shift selection", () => {
  // Empty text -> always null
  expect(computeComposerBoundaryArrowSelection("", 0, 0, "up", false)).toBeNull();
  expect(computeComposerBoundaryArrowSelection("", 0, 0, "down", false)).toBeNull();
  expect(computeComposerBoundaryArrowSelection("", 0, 0, "up", true)).toBeNull();
  expect(computeComposerBoundaryArrowSelection("", 0, 0, "down", true)).toBeNull();

  // Single-line text ("hello world", length 11)
  const single = "hello world";
  // Caret in middle -> ArrowUp jumps to 0, ArrowDown jumps to end
  expect(computeComposerBoundaryArrowSelection(single, 5, 5, "up", false)).toEqual({ start: 0, end: 0 });
  expect(computeComposerBoundaryArrowSelection(single, 5, 5, "down", false)).toEqual({ start: 11, end: 11 });
  // Caret in middle + Shift -> selects to start / end
  expect(computeComposerBoundaryArrowSelection(single, 5, 5, "up", true)).toEqual({ start: 0, end: 5 });
  expect(computeComposerBoundaryArrowSelection(single, 5, 5, "down", true)).toEqual({ start: 5, end: 11 });
  // Already at start (0) -> ArrowUp & Shift+ArrowUp return null; ArrowDown & Shift+ArrowDown jump/select to end
  expect(computeComposerBoundaryArrowSelection(single, 0, 0, "up", false)).toBeNull();
  expect(computeComposerBoundaryArrowSelection(single, 0, 0, "up", true)).toBeNull();
  expect(computeComposerBoundaryArrowSelection(single, 0, 0, "down", false)).toEqual({ start: 11, end: 11 });
  expect(computeComposerBoundaryArrowSelection(single, 0, 0, "down", true)).toEqual({ start: 0, end: 11 });
  // Already at end (11) -> ArrowDown & Shift+ArrowDown return null; ArrowUp & Shift+ArrowUp jump/select to start
  expect(computeComposerBoundaryArrowSelection(single, 11, 11, "down", false)).toBeNull();
  expect(computeComposerBoundaryArrowSelection(single, 11, 11, "down", true)).toBeNull();
  expect(computeComposerBoundaryArrowSelection(single, 11, 11, "up", false)).toEqual({ start: 0, end: 0 });
  expect(computeComposerBoundaryArrowSelection(single, 11, 11, "up", true)).toEqual({ start: 0, end: 11 });
  // Existing partial selection on single line: Arrow collapses to boundary, Shift+Arrow extends to boundary
  expect(computeComposerBoundaryArrowSelection(single, 3, 7, "up", false)).toEqual({ start: 0, end: 0 });
  expect(computeComposerBoundaryArrowSelection(single, 3, 7, "up", true)).toEqual({ start: 0, end: 7 });
  expect(computeComposerBoundaryArrowSelection(single, 3, 7, "down", false)).toEqual({ start: 11, end: 11 });
  expect(computeComposerBoundaryArrowSelection(single, 3, 7, "down", true)).toEqual({ start: 3, end: 11 });
  // Selection already touching boundary: Shift+Arrow is a no-op, plain Arrow collapses to boundary
  expect(computeComposerBoundaryArrowSelection(single, 0, 5, "up", true)).toBeNull();
  expect(computeComposerBoundaryArrowSelection(single, 0, 5, "up", false)).toEqual({ start: 0, end: 0 });
  expect(computeComposerBoundaryArrowSelection(single, 5, 11, "down", true)).toBeNull();
  expect(computeComposerBoundaryArrowSelection(single, 5, 11, "down", false)).toEqual({ start: 11, end: 11 });

  // Multi-line text (3 lines: 0..10 "first line", \n at 10, 11..22 "middle line", \n at 22, 23..32 "last line")
  const multi = "first line\nmiddle line\nlast line";
  expect(multi.length).toBe(32);

  // First line (mid-line & end of first line)
  expect(computeComposerBoundaryArrowSelection(multi, 5, 5, "up", false)).toEqual({ start: 0, end: 0 });
  expect(computeComposerBoundaryArrowSelection(multi, 10, 10, "up", false)).toEqual({ start: 0, end: 0 });
  expect(computeComposerBoundaryArrowSelection(multi, 5, 5, "up", true)).toEqual({ start: 0, end: 5 });
  expect(computeComposerBoundaryArrowSelection(multi, 0, 0, "up", false)).toBeNull();
  expect(computeComposerBoundaryArrowSelection(multi, 5, 5, "down", false)).toBeNull();
  expect(computeComposerBoundaryArrowSelection(multi, 5, 5, "down", true)).toBeNull();

  // Middle line (start, middle, end of middle line) -> never intercepts, native moves lines
  for (const pos of [11, 16, 22]) {
    expect(computeComposerBoundaryArrowSelection(multi, pos, pos, "up", false)).toBeNull();
    expect(computeComposerBoundaryArrowSelection(multi, pos, pos, "up", true)).toBeNull();
    expect(computeComposerBoundaryArrowSelection(multi, pos, pos, "down", false)).toBeNull();
    expect(computeComposerBoundaryArrowSelection(multi, pos, pos, "down", true)).toBeNull();
  }

  // Last line (start of last line & middle of last line)
  expect(computeComposerBoundaryArrowSelection(multi, 23, 23, "down", false)).toEqual({ start: 32, end: 32 });
  expect(computeComposerBoundaryArrowSelection(multi, 27, 27, "down", false)).toEqual({ start: 32, end: 32 });
  expect(computeComposerBoundaryArrowSelection(multi, 27, 27, "down", true)).toEqual({ start: 27, end: 32 });
  expect(computeComposerBoundaryArrowSelection(multi, 32, 32, "down", false)).toBeNull();
  expect(computeComposerBoundaryArrowSelection(multi, 32, 32, "down", true)).toBeNull();
  expect(computeComposerBoundaryArrowSelection(multi, 27, 27, "up", false)).toBeNull();
  expect(computeComposerBoundaryArrowSelection(multi, 27, 27, "up", true)).toBeNull();

  // Cross-line Shift selection reaching first or last line continues to document boundary
  expect(computeComposerBoundaryArrowSelection(multi, 4, 16, "up", true)).toEqual({ start: 0, end: 16 });
  expect(computeComposerBoundaryArrowSelection(multi, 4, 16, "down", true)).toBeNull();
  expect(computeComposerBoundaryArrowSelection(multi, 16, 27, "down", true)).toEqual({ start: 16, end: 32 });
  expect(computeComposerBoundaryArrowSelection(multi, 16, 27, "up", true)).toBeNull();

  // Trailing / leading empty lines respect line boundaries
  expect(computeComposerBoundaryArrowSelection("hello\n", 3, 3, "down", false)).toBeNull();
  expect(computeComposerBoundaryArrowSelection("hello\n", 6, 6, "down", false)).toBeNull();
  expect(computeComposerBoundaryArrowSelection("\nhello", 3, 3, "up", false)).toBeNull();
  expect(computeComposerBoundaryArrowSelection("\nhello", 0, 0, "up", false)).toBeNull();

  // CJK text UTF-16 offset handling
  const cjk = "第一行内容\n第二行测试";
  expect(computeComposerBoundaryArrowSelection(cjk, 3, 3, "up", true)).toEqual({ start: 0, end: 3 });
  expect(computeComposerBoundaryArrowSelection(cjk, 8, 8, "down", true)).toEqual({ start: 8, end: cjk.length });

  // resolveComposerBoundaryArrowTargets: popup open, IME composition, and unfocused all suppress bindings
  const suppressed = { up: null, shiftUp: null, down: null, shiftDown: null };
  expect(
    resolveComposerBoundaryArrowTargets({
      text: "hello world",
      selectionStart: 5,
      selectionEnd: 5,
      focused: false,
      composing: false,
      popupOpen: false,
    }),
  ).toEqual(suppressed);
  expect(
    resolveComposerBoundaryArrowTargets({
      text: "hello world",
      selectionStart: 5,
      selectionEnd: 5,
      focused: true,
      composing: true,
      popupOpen: false,
    }),
  ).toEqual(suppressed);
  expect(
    resolveComposerBoundaryArrowTargets({
      text: "/skill",
      selectionStart: 6,
      selectionEnd: 6,
      focused: true,
      composing: false,
      popupOpen: true,
    }),
  ).toEqual(suppressed);
  expect(
    resolveComposerBoundaryArrowTargets({
      text: "hello world",
      selectionStart: 5,
      selectionEnd: 5,
      focused: true,
      composing: false,
      popupOpen: false,
    }),
  ).toEqual({
    up: { start: 0, end: 0 },
    shiftUp: { start: 0, end: 5 },
    down: { start: 11, end: 11 },
    shiftDown: { start: 5, end: 11 },
  });
  // Middle line leaves all 4 keys unbound so native line-by-line movement runs untouched
  expect(
    resolveComposerBoundaryArrowTargets({
      text: multi,
      selectionStart: 16,
      selectionEnd: 16,
      focused: true,
      composing: false,
      popupOpen: false,
    }),
  ).toEqual(suppressed);
});

test("ChatView Composer: boundary arrow keymaps stay active on first/last lines and yield cleanly to popups & IME", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  const input = "id:chat-composer-input";

  // 1. Single-line & multi-line arrow + shift+arrow presses fire cleanly without mutating draft
  await app.type(input, "hello");
  await app.keyboard.press("up");
  await app.keyboard.press("down");
  await app.keyboard.press("shift+up");
  await app.keyboard.press("shift+down");
  expect(app.value(input)).toBe("hello");

  await app.keyboard.press("shift+enter");
  await app.type(input, "second");
  await app.keyboard.press("up");
  await app.keyboard.press("down");
  expect(app.value(input)).toBe("hello\nsecond");

  // 2. Active IME composition suppresses boundary arrow jumps cleanly
  await app.compose(input, "ceshi");
  await app.keyboard.press("up");
  await app.keyboard.press("down");
  await app.compose(input, "");
  expect(app.value(input)).toBe("hello\nsecond");

  // 3. `/` skills popover & `@` mention popover remain open and interactive when pressing ArrowUp/ArrowDown
  await app.clear(input);
  await app.type(input, "/");
  expect(app.shows("id:composer-skills-popover")).toBe(true);
  await app.keyboard.press("up");
  await app.keyboard.press("down");
  expect(app.shows("id:composer-skills-popover")).toBe(true);
  await app.keyboard.press("a");
  expect(app.value(input)).toBe("/a");

  await app.clear(input);
  await app.type(input, "@");
  expect(app.shows("id:composer-mention-popover")).toBe(true);
  await app.keyboard.press("up");
  await app.keyboard.press("down");
  expect(app.shows("id:composer-mention-popover")).toBe(true);
  await app.keyboard.press("a");
  expect(app.value(input)).toBe("@a");
});

test("LeftSidebar: V2 4-section layout adapts to dark/light themes and collapses cleanly above quota bar", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  const anna = app.layout("id:sidebar-card-anna");
  const pendingPill = app.layout("id:sidebar-pending-decisions-pill");
  const briefing = app.layout("id:sidebar-briefing-panel");
  const quota = app.layout("id:sidebar-quota-bar");
  expect(anna && pendingPill && briefing && quota).toBeTruthy();
  // Bottom-left Recent/Archived drawer was unified into BriefingBoard
  expect(app.layout("id:sidebar-delivered-today-drawer")).toBeNull();

  if (anna && pendingPill && briefing && quota) {
    // 3-section vertical ordering bounded above quota bar
    expect(pendingPill.y).toBeGreaterThanOrEqual(anna.y + anna.height);
    expect(briefing.y).toBeGreaterThanOrEqual(pendingPill.y + pendingPill.height);
    expect(briefing.y + briefing.height).toBeLessThanOrEqual(quota.y + 1);
  }

  // Shared cutout backdrop adapts when switching Dark -> Light
  const darkCardBg = app.viewStyle("id:sidebar-active-cutout-backdrop")?.backgroundColor;
  await app.press("id:topbar-theme-toggle");
  const lightCardBg = app.viewStyle("id:sidebar-active-cutout-backdrop")?.backgroundColor;
  expect(darkCardBg).toBeTruthy();
  expect(lightCardBg).toBeTruthy();
  expect(lightCardBg).not.toBe(darkCardBg);

  // Project group & idle project drawers collapse & expand cleanly
  await app.press("id:sidebar-project-collapse-proj-app-core");
  await app.press("id:sidebar-project-collapse-proj-daily-brief");
  expect(app.layout("id:sidebar-quota-bar")).not.toBeNull();
});

test("SettingsPane: all 7 tabs fit without horizontal overflow and switch cleanly between zh and en", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");

  // 1. Default zh locale: Chinese settings header & 5 tab labels (Bots removed, Audit moved to TopBar)
  const zhTexts = app.texts();
  expect(zhTexts).toContain("设置");
  expect(zhTexts).toContain("服务商");
  expect(zhTexts).not.toContain("Bots");
  expect(zhTexts).not.toContain("角色");
  expect(zhTexts).not.toContain("定时任务");
  expect(zhTexts).toContain("工作区");
  expect(app.layout("id:settings-tab-bots")).toBeNull();
  expect(app.layout("id:settings-tab-characters")).toBeNull();
  expect(app.layout("id:settings-tab-hooks")).toBeNull();
  expect(app.layout("id:settings-tab-schedules")).toBeNull();
  expect(app.layout("id:settings-tab-audit")).toBeNull();
  expect(app.layout("id:settings-tab-skills")).toBeNull();

  const tabIds = [
    "providers",
    "orchestration",
    "guardrails",
    "mcp",
    "remote",
    "fastsh",
    "plugins",
    "about",
  ];
  const assertTabsFitInsideStrip = () => {
    const strip = app.layout("id:settings-tabs-strip");
    expect(strip).not.toBeNull();
    if (!strip) return;
    let prevRight = strip.x;
    const widths: number[] = [];
    for (const id of tabIds) {
      const tab = app.layout(`id:settings-tab-${id}`);
      expect(tab).not.toBeNull();
      if (tab) {
        expect(tab.clipped).toBe(false);
        expect(tab.x).toBeGreaterThanOrEqual(prevRight - 1);
        expect(tab.x + tab.width).toBeLessThanOrEqual(strip.x + strip.width + 1);
        prevRight = tab.x + tab.width;
        widths.push(tab.width);
      }
    }
    // Full-width flush stretch with zero trailing empty grey space in BOTH zh and en
    expect(Math.abs(prevRight - (strip.x + strip.width))).toBeLessThanOrEqual(2);
    // Equal-width distribution across all 7 tabs at standard 1440px viewport
    if (widths.length === tabIds.length) {
      expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(2);
    }
  };
  assertTabsFitInsideStrip();

  // 2. Switch to English locale -> verify ALL 5 English tabs fit without clipping & zero Chinese leftovers
  await app.press("id:topbar-locale-toggle");
  await app.press("id:topbar-lang-en");

  const enProvTexts = app.texts();
  expect(enProvTexts).toContain("SETTINGS");
  expect(enProvTexts).toContain("Providers");
  expect(enProvTexts).not.toContain("Bots");
  expect(enProvTexts).not.toContain("Characters");
  expect(enProvTexts).not.toContain("Schedules");
  expect(enProvTexts).toContain("Workspace");
  expect(enProvTexts).toContain("Detect CLI");
  expect(enProvTexts).toContain("[Default]");
  expect(enProvTexts).toContain("Enabled");
  expect(enProvTexts).not.toContain("探测 CLI");
  expect(enProvTexts).not.toContain("主力");
  expect(enProvTexts).not.toContain("[默认]");
  assertTabsFitInsideStrip();

  // 3. Check Workspace/Guardrails tab in English -> card-grouped, zero budget circuit breaker UI, no hardcoded Chinese labels
  await app.press("id:settings-tab-guardrails");
  const enWsJoined = app.texts().join("\n");
  expect(enWsJoined).toContain("Workspace & Guardrails");
  expect(enWsJoined).toContain("Theme & Colors");
  expect(enWsJoined).toContain("Layout, Font & Motion");
  expect(enWsJoined).toContain("Interaction & Window");
  expect(enWsJoined).toContain("Session Behavior");
  expect(enWsJoined).toContain("Guardrails & Worktree");
  expect(enWsJoined).toContain("Preferred External IDE");
  expect(enWsJoined).not.toContain("Enable Budget Circuit Breaker (Off by Default)");
  expect(enWsJoined).toContain("Copy Untracked Files on Worktree Warmup");
  expect(enWsJoined).not.toContain("02 / Preferred External IDE");
  expect(enWsJoined).toContain("No confirmation prompts; executes directly inside an isolated Worktree");
  expect(enWsJoined).not.toContain("免命令确认");
  expect(enWsJoined).not.toContain("默认外部 IDE");
  expect(enWsJoined).not.toContain("全局预算熔断阈值");
});

test("Composer Shift+Enter: continues ordered list numbering and exits on empty numbered prefix", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  const input = "id:chat-composer-input";
  await app.type(input, "1. 第一项");
  await app.keyboard.press("shift+enter");
  expect(app.value(input)).toBe("1. 第一项\n2. ");

  await app.type(input, "第二项");
  await app.keyboard.press("shift+enter");
  expect(app.value(input)).toBe("1. 第一项\n2. 第二项\n3. ");

  // Pressing Shift+Enter on empty `3. ` clears the empty prefix and inserts a plain newline
  await app.keyboard.press("shift+enter");
  expect(app.value(input)).toBe("1. 第一项\n2. 第二项\n\n");

  // Regular Enter still submits cleanly
  await app.submit(input);
  expect(app.value(input)).toBe("");

  // Indented multi-digit list with `)` delimiter
  await app.type(input, "  10) 架构评审");
  await app.keyboard.press("shift+enter");
  expect(app.value(input)).toBe("  10) 架构评审\n  11) ");
  await app.clear(input);

  // Plain text line inserts a regular newline without numbering
  await app.type(input, "普通文本");
  await app.keyboard.press("shift+enter");
  expect(app.value(input)).toBe("普通文本\n");
  await app.clear(input);

  // Active IME composition does not falsely trigger auto-numbering
  await app.type(input, "1. 测试");
  await app.compose(input, "zhongwen");
  await app.compose(input, "");
  await app.keyboard.press("shift+enter");
  expect(app.value(input)).toBe("1. 测试\n2. ");
});

// ---------------------------------------------------------------------------
// Phase 2 regression & feature tests (6 fixes)
// ---------------------------------------------------------------------------

const RPC_HOST = { host: { params: {}, handlers: { "anna.rpc": null } } } as const;

let phase2Seq = 95000;
async function emitDemoEvent(
  app: Awaited<ReturnType<typeof open>>,
  type: string,
  payload: Record<string, unknown>,
  extra?: { projectId?: string; subAgentId?: string; meetingId?: string },
) {
  phase2Seq += 1;
  await app.host.send("anna.event", {
    seqId: phase2Seq,
    transient: false,
    ts: Date.now(),
    type,
    ...(extra ?? {}),
    payload,
  });
}

function demoRpcPosts(
  app: Awaited<ReturnType<typeof open>>,
  method: string,
): Array<{ method: string; params: Record<string, unknown> }> {
  return app.host
    .posts()
    .filter((p) => p.name === "anna.rpc")
    .map((p) => p.data as { method: string; params: Record<string, unknown> })
    .filter((d) => d.method === method);
}

test("Fix 1 — Streaming isolation: chat.delta stays scoped per conversation without cross-window bleed", async () => {
  expect(resolveEventConversationKey({}, { channel: "anna" })).toBe("anna");
  // Phase 2 compatibility: `channel: "anna"` events carrying `projectId` MUST stay routed to `"anna"`!
  expect(
    resolveEventConversationKey({ projectId: "proj-1" }, { channel: "anna" }),
  ).toBe("anna");
  expect(
    resolveEventConversationKey({ projectId: "proj-1" }, { channel: "project" }),
  ).toBe("project:proj-1");
  expect(
    resolveEventConversationKey(
      { projectId: "proj-1", subAgentId: "sa-9" },
      { channel: "sub_agent" },
    ),
  ).toBe("subagent:sa-9");

  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // 1. ANNA receives streaming delta
  await emitDemoEvent(app, "chat.delta", {
    channel: "anna",
    turnId: "t-iso-anna",
    senderName: "ANNA",
    textDelta: "ANNA专属流式内容",
  });
  expect(app.layout("id:chat-streaming-delta-text")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("ANNA专属流式内容");

  // 2. Switch to Sub-Agent w-1 -> ANNA's streaming text MUST NOT bleed into Worker
  await app.press("id:sidebar-project-standby-toggle-proj-app-core");
  await app.press("id:subagent-w-1");
  expect(app.layout("id:chat-streaming-indicator")).toBeNull();
  expect(app.texts().join("\n")).not.toContain("ANNA专属流式内容");

  // 3. Worker w-1 receives its own streaming delta concurrently
  await emitDemoEvent(
    app,
    "chat.delta",
    {
      channel: "sub_agent",
      turnId: "t-iso-sub",
      senderName: "WORKER-1",
      textDelta: "Worker独立流式输出",
    },
    { projectId: "proj-app-core", subAgentId: "w-1" },
  );
  expect(app.layout("id:chat-streaming-delta-text")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("Worker独立流式输出");
  expect(app.texts().join("\n")).not.toContain("ANNA专属流式内容");

  // 4. Switch back to ANNA -> ANNA's streaming text is still intact
  await app.press("id:bot-global-anna");
  expect(app.layout("id:chat-streaming-delta-text")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("ANNA专属流式内容");

  // 5. ANNA's final chat.message lands -> clears ONLY ANNA's stream, NOT Worker's
  await emitDemoEvent(app, "chat.message", {
    message: {
      id: "srv-iso-anna-final",
      channel: "anna",
      senderKind: "anna",
      senderName: "ANNA",
      contentMd: "ANNA正式落地回复。",
      createdAt: Date.now(),
      meta: null,
    },
  });
  expect(app.layout("id:chat-streaming-indicator")).toBeNull();
  expect(app.texts().join("\n")).toContain("ANNA正式落地回复。");

  // 6. Switch back to Worker w-1 -> Worker's streaming bubble is still active!
  await app.press("id:subagent-w-1");
  expect(app.layout("id:chat-streaming-delta-text")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("Worker独立流式输出");
});

test("Fix 2 — Display Name: changing userName reactively syncs historical and new human message sender labels", async () => {
  expect(resolveHumanSenderLabel("")).toBe("YOU");
  expect(resolveHumanSenderLabel("   ")).toBe("YOU");
  expect(resolveHumanSenderLabel("  VILLA  ")).toBe("VILLA");

  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // Send an initial message while userName is empty -> sender shows "YOU"
  await app.type("id:chat-composer-input", "历史人类消息验证");
  await app.submit("id:chat-composer-input");
  expect(app.count("id:chat-stream-column >> text:YOU")).toBeGreaterThan(0);

  // Update 07 / Display Name to VILLA
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");
  await app.type("id:settings-user-name-input", "VILLA");
  await app.submit("id:settings-user-name-input");

  // Historical human messages immediately update to VILLA (zero leftover YOU sender labels)
  expect(app.count("id:chat-stream-column >> text:VILLA")).toBeGreaterThan(0);
  expect(app.count("id:chat-stream-column >> text:YOU")).toBe(0);

  // Clearing Display Name immediately falls back to YOU
  await app.clear("id:settings-user-name-input");
  await app.submit("id:settings-user-name-input");
  expect(app.count("id:chat-stream-column >> text:VILLA")).toBe(0);
  expect(app.count("id:chat-stream-column >> text:YOU")).toBeGreaterThan(0);
});

test("Fix 3 — Workspace defaultBusySendMode: toggles Queue/Steer and sets busy chat.send deliveryMode", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");

  expect(app.accessibility("id:settings-busy-send-queue")?.selected).toBe(true);
  expect(app.accessibility("id:settings-busy-send-steer")?.selected).toBe(false);

  // Switch default busy send mode to Steer
  await app.press("id:settings-busy-send-steer");
  expect(app.accessibility("id:settings-busy-send-steer")?.selected).toBe(true);
  expect(app.accessibility("id:settings-busy-send-queue")?.selected).toBe(false);
  expect(
    demoRpcPosts(app, "settings.update").some((c) => c.params.defaultBusySendMode === "steer"),
  ).toBe(true);

  // Simulate an active streaming turn on ANNA and submit a message -> deliveryMode must be "steer"
  await emitDemoEvent(app, "chat.delta", {
    channel: "anna",
    turnId: "t-busy-mode",
    senderName: "ANNA",
    textDelta: "正在执行当前任务……",
  });
  await app.type("id:chat-composer-input", "优先改做另一件事");
  await app.submit("id:chat-composer-input");

  const steerSends = demoRpcPosts(app, "chat.send");
  expect(steerSends[steerSends.length - 1]?.params.deliveryMode).toBe("steer");

  // Pure steering state: QueueStrip header displays "正在插话打断…" ONCE (no duplicate row-level label)
  expect(app.layout("id:chat-queue-strip")).not.toBeNull();
  const pureSteerMatches = app.texts().filter((txt) => txt === "正在插话打断…");
  expect(pureSteerMatches.length).toBe(1);
  expect(app.texts().join("\n")).not.toContain("排队中 (1)");

  // Switch back to Queue and submit another busy message -> mixed queue (1 steer + 1 queued)
  await app.press("id:settings-busy-send-queue");
  await app.type("id:chat-composer-input", "下一条排队执行");
  await app.submit("id:chat-composer-input");

  const queueSends = demoRpcPosts(app, "chat.send");
  expect(queueSends[queueSends.length - 1]?.params.deliveryMode).toBe("queue");

  // Mixed queue state: header shows mixed title AND steering row retains inline "正在插话打断…" badge
  const mixedTexts = app.texts();
  expect(mixedTexts.some((txt) => txt.includes("排队中 (1)"))).toBe(true);
  expect(mixedTexts.filter((txt) => txt === "正在插话打断…").length).toBe(1);

  // When server emits the formal human message matching the steering item, QueueStrip drops it immediately (no dual display)
  await emitDemoEvent(app, "chat.message", {
    message: {
      id: "msg-steer-landed-1",
      channel: "anna",
      senderKind: "human",
      senderName: "YOU",
      contentMd: "优先改做另一件事",
      createdAt: Date.now() + 50,
    },
  });
  expect(app.texts().filter((txt) => txt === "正在插话打断…").length).toBe(0);
  expect(app.texts().some((txt) => txt === "排队中 (1)")).toBe(true);

  // Routed project-context shortcut (`>project`) sends on `channel: "anna"` and respects defaultBusySendMode === "steer"
  await app.press("id:settings-busy-send-steer");
  await app.type("id:chat-composer-input", ">");
  await app.submit("id:chat-composer-input"); // selects first project context target
  await app.type("id:chat-composer-input", "紧急插话给 ANNA 统筹");
  await app.submit("id:chat-composer-input");

  const routedSends = demoRpcPosts(app, "chat.send").filter(
    (c) => c.params.routedFrom === "anna_console_direct",
  );
  expect(routedSends.length).toBeGreaterThanOrEqual(1);
  expect(routedSends[routedSends.length - 1]?.params.channel).toBe("anna");
  expect(routedSends[routedSends.length - 1]?.params.deliveryMode).toBe("steer");
});

test("Fix 4 — Large image attachments: accepts >20MB BMP without size cap and still rejects unreadable images without empty fallback", async () => {
  // 5MB BMP (previously dropped silently at >4MB) must succeed with valid base64 dataUrl
  const fiveMb = new Uint8Array(5 * 1024 * 1024);
  fiveMb[0] = 0x42; // 'B'
  fiveMb[1] = 0x4d; // 'M'
  const mock5MbBmp = {
    name: "clipboard-shot.bmp",
    type: "image/bmp",
    size: fiveMb.byteLength,
    bytes: async () => fiveMb,
    arrayBuffer: async () => fiveMb.buffer,
  } as unknown as File;

  const okRes = await fileToAttachmentResult(mock5MbBmp, undefined, "zh");
  expect(okRes.error).toBeUndefined();
  expect(okRes.attachment).toBeDefined();
  expect(okRes.attachment?.kind).toBe("image");
  expect(okRes.attachment?.dataUrl?.startsWith("data:image/bmp;base64,Qk0")).toBe(true);
  expect(okRes.attachment?.sizeBytes).toBe(fiveMb.byteLength);

  // 22MB BMP (> former 20MB cap) must now be ACCEPTED without artificial size limit rejection
  const hugeBytes = new Uint8Array(22 * 1024 * 1024);
  hugeBytes[0] = 0x42; // 'B'
  hugeBytes[1] = 0x4d; // 'M'
  const mock22MbBmp = {
    name: "huge-capture.bmp",
    type: "image/bmp",
    size: hugeBytes.byteLength,
    bytes: async () => hugeBytes,
    arrayBuffer: async () => hugeBytes.buffer,
  } as unknown as File;

  const overRes = await fileToAttachmentResult(mock22MbBmp, undefined, "zh");
  expect(overRes.error).toBeUndefined();
  expect(overRes.attachment).toBeDefined();
  expect(overRes.attachment?.kind).toBe("image");
  expect(overRes.attachment?.dataUrl?.startsWith("data:image/bmp;base64,Qk0")).toBe(true);
  expect(overRes.attachment?.sizeBytes).toBe(hugeBytes.byteLength);

  // Unreadable image must still return error and NO empty attachment
  const mockBroken = {
    name: "broken.png",
    type: "image/png",
    size: 1024,
    bytes: async () => {
      throw new Error("read failed");
    },
    arrayBuffer: async () => {
      throw new Error("read failed");
    },
  } as unknown as File;

  const errRes = await fileToAttachmentResult(mockBroken, undefined, "en");
  expect(errRes.attachment).toBeUndefined();
  expect(errRes.error).toContain("broken.png");
});

test("Fix 5 — Audit filter chips: clicking scope and kind filters reactively updates active highlight", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.press("id:topbar-audit-btn");

  const inactiveScopeBg = app.viewStyle("id:audit-filter-scope-anna")?.backgroundColor;
  const activeScopeBg = app.viewStyle("id:audit-filter-scope-all")?.backgroundColor;
  expect(activeScopeBg).toBeTruthy();
  expect(inactiveScopeBg).toBeUndefined();
  expect(activeScopeBg).not.toBe(inactiveScopeBg);
  expect(app.accessibility("id:audit-filter-scope-all")?.selected).toBe(true);
  expect(app.accessibility("id:audit-filter-scope-anna")?.selected).toBe(false);

  // Click scope chip "ANNA" -> active highlight moves cleanly
  await app.press("id:audit-filter-scope-anna");
  expect(app.accessibility("id:audit-filter-scope-anna")?.selected).toBe(true);
  expect(app.accessibility("id:audit-filter-scope-all")?.selected).toBe(false);
  expect(app.viewStyle("id:audit-filter-scope-anna")?.backgroundColor).toBe(activeScopeBg);
  expect(app.viewStyle("id:audit-filter-scope-all")?.backgroundColor).toBe(inactiveScopeBg);

  // Click kind chip "工具" -> active highlight moves cleanly
  const activeKindBg = app.viewStyle("id:audit-filter-kind-all")?.backgroundColor;
  const inactiveKindBg = app.viewStyle("id:audit-filter-kind-tool")?.backgroundColor;
  expect(activeKindBg).not.toBe(inactiveKindBg);
  await app.press("id:audit-filter-kind-tool");
  expect(app.accessibility("id:audit-filter-kind-tool")?.selected).toBe(true);
  expect(app.accessibility("id:audit-filter-kind-all")?.selected).toBe(false);
  expect(app.viewStyle("id:audit-filter-kind-tool")?.backgroundColor).toBe(activeKindBg);
  expect(app.viewStyle("id:audit-filter-kind-all")?.backgroundColor).toBe(inactiveKindBg);
});

test("Fix 6 — Sub-Agent view: shows task brief card and live tool step when running with zero messages", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // Spawn a brand-new running Worker with 0 messages and a rich taskSpecMd
  await emitDemoEvent(
    app,
    "subagent.spawned",
    {
      subAgent: {
        id: "sa-live-brief",
        projectId: "proj-app-core",
        code: "WORKER-9",
        role: "WORKER",
        roleLabel: "前端改造工",
        handle: "worker-9",
        taskTitle: "实现流式状态按会话隔离与审计筛选修复",
        taskSpecMd: "1. 按 conversationKey 隔离流式信号\n2. 修复审计筛选按钮高亮态",
        branch: "wt/worker-9-stream-fix",
        portOffset: 109,
        cliDriver: "claude",
        modelId: "claude-sonnet-4-6",
        thinking: "high",
        status: "running",
        allowedPaths: ["apps/desktop/src/components/"],
        updatedAt: Date.now(),
      },
    },
    { projectId: "proj-app-core", subAgentId: "sa-live-brief" },
  );

  // Navigate directly to the running Worker in V2 execution tree
  await app.press("id:subagent-sa-live-brief");

  // Task brief card + waiting indicator render immediately (no blank chat pane!)
  expect(app.layout("id:subagent-task-brief-card")).not.toBeNull();
  expect(app.layout("id:subagent-brief-waiting")).not.toBeNull();
  const initialTexts = app.texts().join("\n");
  expect(initialTexts).toContain("实现流式状态按会话隔离与审计筛选修复");
  expect(initialTexts).toContain("按 conversationKey 隔离流式信号");
  expect(initialTexts).toContain("apps/desktop/src/components/");

  // Emit sub-agent chat.activity + running tool trace (with default showProcessInChat=false)
  const subScope = {
    kind: "subagent",
    id: "sa-live-brief",
    name: "WORKER-9 · 前端改造工",
    projectId: "proj-app-core",
  };
  await emitDemoEvent(app, "chat.activity", {
    turn: {
      turnId: "t-sa-live-1",
      scope: subScope,
      cli: "claude",
      modelId: "claude-sonnet-4-6",
      startedAt: Date.now(),
      endedAt: null,
      durationMs: null,
      status: "running",
      stepCount: 1,
      toolCallCount: 1,
      error: null,
    },
  });
  await emitDemoEvent(app, "chat.trace", {
    scope: subScope,
    item: {
      id: "trace-sa-1",
      turnId: "t-sa-live-1",
      ts: Date.now(),
      kind: "tool",
      title: "edit_file",
      toolName: "edit_file",
      status: "running",
    },
  });

  // With default showProcessInChat=false, sub-agent chat shows plain streaming status + inline live tool ticker (no ChatLiveLine)
  expect(app.layout("id:chat-streaming-indicator")).not.toBeNull();
  expect(app.layout("id:chat-live-line")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker")).not.toBeNull();
  expect(app.layout("id:subagent-brief-waiting")).toBeNull();
  expect(app.texts().join("\n")).not.toContain("正在等待 edit_file");

  // Toggle showProcessInChat ON -> live step line appears immediately alongside tool ticker
  await emitDemoEvent(app, "settings.updated", { settings: { showProcessInChat: true } });
  expect(app.layout("id:chat-live-line")).not.toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("正在等待 edit_file");

  // Toggle showProcessInChat OFF -> live step line hides while compact tool ticker stays visible
  await emitDemoEvent(app, "settings.updated", { settings: { showProcessInChat: false } });
  expect(app.layout("id:chat-live-line")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker")).not.toBeNull();
  expect(app.texts().join("\n")).not.toContain("正在等待 edit_file");
});

test("Fix 10 & 11 — LeftSidebar: Worker uses AnnaSpinner without leading square; global pulse tracks running count; captain dispatch renders as collapsible Markdown card in Worker chat", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // In demo data, 3 sub-agents start running globally -> ANNA pulse shows spinner + 3
  expect(app.layout("id:sidebar-anna-spinner")).not.toBeNull();
  expect(app.count("id:sidebar-anna-pulse >> text:3")).toBe(1);

  // Spawn an additional running Worker under proj-app-core -> global running pulse increments to 4
  await emitDemoEvent(
    app,
    "subagent.spawned",
    {
      subAgent: {
        id: "sa-sidebar-spin",
        projectId: "proj-app-core",
        code: "WORKER-11",
        role: "WORKER",
        roleLabel: "UI 优化",
        handle: "worker-11",
        taskTitle: "优化侧边栏运行态展示",
        taskSpecMd: "去掉方块并显示运行数量",
        branch: "wt/worker-11-sidebar",
        portOffset: 111,
        cliDriver: "claude",
        modelId: "claude-sonnet-4-6",
        thinking: "high",
        status: "running",
        allowedPaths: ["apps/desktop/src/components/"],
        updatedAt: Date.now(),
      },
    },
    { projectId: "proj-app-core", subAgentId: "sa-sidebar-spin" },
  );

  expect(app.count("id:sidebar-anna-pulse >> text:4")).toBe(1);
  // Running sub-agent displays AnnaSpinner
  expect(app.layout("id:subagent-spinner-sa-sidebar-spin")).not.toBeNull();

  // Captain dispatch message arrives on sub_agent channel -> renders as single collapsible dispatch card in Worker chat
  await emitDemoEvent(
    app,
    "chat.message",
    {
      message: {
        id: "srv-cap-dispatch-11",
        channel: "sub_agent",
        projectId: "proj-app-core",
        subAgentId: "sa-sidebar-spin",
        senderKind: "captain",
        senderName: "App-Core · 主控",
        subtag: "初次派单",
        contentMd: "主控派单书：请优化左侧栏 Worker 指示器",
        createdAt: Date.now(),
        meta: null,
      },
    },
    { projectId: "proj-app-core", subAgentId: "sa-sidebar-spin" },
  );

  await app.press("id:subagent-sa-sidebar-spin");
  // V2 dedup: redundant SubAgentTaskBriefCard is suppressed when initial dispatch bubble exists
  expect(app.layout("id:subagent-task-brief-card")).toBeNull();
  expect(app.layout("id:cross-session-bubble-srv-cap-dispatch-11")).not.toBeNull();
  await app.press("id:cross-session-toggle-srv-cap-dispatch-11");
  const texts = app.texts().join("\n");
  expect(texts).toContain("初次派单");
  expect(texts).toContain("主控派单书：请优化左侧栏 Worker 指示器");

  // Transition WORKER-11 from running -> review: spinner disappears, global pulse drops back to 3
  await emitDemoEvent(
    app,
    "subagent.updated",
    {
      subAgent: {
        id: "sa-sidebar-spin",
        projectId: "proj-app-core",
        code: "WORKER-11",
        role: "WORKER",
        roleLabel: "UI 优化",
        handle: "worker-11",
        taskTitle: "优化侧边栏运行态展示",
        taskSpecMd: "去掉方块并显示运行数量",
        branch: "wt/worker-11-sidebar",
        portOffset: 111,
        cliDriver: "claude",
        modelId: "claude-sonnet-4-6",
        thinking: "high",
        status: "review",
        allowedPaths: ["apps/desktop/src/components/"],
        updatedAt: Date.now(),
      },
    },
    { projectId: "proj-app-core", subAgentId: "sa-sidebar-spin" },
  );
  expect(app.layout("id:subagent-spinner-sa-sidebar-spin")).toBeNull();
  expect(app.count("id:sidebar-anna-pulse >> text:3")).toBe(1);
});

test("Fix 15 & 16 — TopBar Audit button (between Calendar & Briefing) opens standalone Audit pane with frozen first column in usage breakdown table", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // 1. Audit button sits strictly between Calendar and Settings in TopBar (sole Briefing toggle lives on LeftSidebar ANNA card)
  const bCalendar = app.layout("id:topbar-calendar-btn");
  const bAudit = app.layout("id:topbar-audit-btn");
  const bSettings = app.layout("id:topbar-settings-btn");
  expect(app.layout("id:topbar-briefing-btn")).toBeNull();
  expect(app.layout("id:stage-tab-briefing")).toBeNull();
  expect(app.layout("id:sidebar-anna-briefing-toggle")).not.toBeNull();
  expect(bCalendar && bAudit && bSettings).toBeTruthy();
  if (bCalendar && bAudit && bSettings) {
    expect(bCalendar.x).toBeLessThan(bAudit.x);
    expect(bAudit.x).toBeLessThan(bSettings.x);
  }

  // 2. Clicking TopBar Audit button opens standalone Audit view in RightPane (with header title)
  await app.press("id:topbar-audit-btn");
  expect(app.layout("id:settings-audit-panel")).not.toBeNull();
  expect(app.count("id:right-pane-header >> text:执行审计")).toBe(1);

  // 3. Switch to Stats sub-tab -> verify frozen first column stays fixed while horizontal scroll reveals rightmost columns
  await app.press("id:audit-tab-stats");
  const frozenColBefore = app.layout("id:audit-breakdown-frozen-col");
  const claudeNameBefore = app.layout("id:audit-breakdown-cli-claude");
  const claudeTurnsBefore = app.layout("id:audit-breakdown-cli-claude-turns");
  const claudeSpeedBefore = app.layout("id:audit-breakdown-cli-claude-speed");
  expect(frozenColBefore && claudeNameBefore && claudeTurnsBefore && claudeSpeedBefore).toBeTruthy();

  if (claudeNameBefore && claudeTurnsBefore) {
    // Row alignment: frozen name row and metric cell share the exact same vertical centerline
    const nameCenterY = claudeNameBefore.y + claudeNameBefore.height / 2;
    const metricCenterY = claudeTurnsBefore.y + claudeTurnsBefore.height / 2;
    expect(Math.abs(nameCenterY - metricCenterY)).toBeLessThanOrEqual(1);
  }
  expect(claudeNameBefore?.clipped).toBe(false);
  // C-160: Default 1440px right-pane width fits all 11 columns including tok/s without horizontal clipping
  expect(claudeSpeedBefore?.clipped).toBe(false);

  // Scroll horizontally to bring rightmost `speed` column into view
  await app.scroll("id:audit-breakdown-scroll", 400);
  const frozenColAfter = app.layout("id:audit-breakdown-frozen-col");
  const claudeNameAfter = app.layout("id:audit-breakdown-cli-claude");
  const claudeSpeedAfter = app.layout("id:audit-breakdown-cli-claude-speed");
  expect(claudeSpeedAfter?.clipped).toBe(false);
  // Frozen first column MUST stay at the exact same x and unclipped!
  expect(claudeNameAfter?.clipped).toBe(false);
  expect(frozenColAfter?.x).toBe(frozenColBefore?.x);
  expect(claudeNameAfter?.x).toBe(claudeNameBefore?.x);

  // 4. Clicking TopBar Audit button again returns to Briefing (keeps RightPane open); ANNA card Briefing toggle collapses it
  await app.press("id:topbar-audit-btn");
  await app.wait(120);
  expect(app.layout("id:right-overview-pane")).not.toBeNull();
  await app.press("id:sidebar-anna-briefing-toggle");
  await app.wait(260);
  expect(app.layout("id:right-pane-inner")).toBeNull();
});

test("C-068: Composer context usage percentage renders as clean transparent borderless text across normal/warn/high states", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  const isTransparent = (c: string | null | undefined) =>
    !c || c === "transparent" || c === "rgba(0, 0, 0, 0)" || c === "#00000000";

  const pushUsage = async (seqId: number, turnId: string, contextTokens: number) => {
    const now = Date.now();
    await app.host.send("anna.event", {
      seqId,
      type: "chat.activity",
      payload: {
        turn: {
          turnId,
          scope: { kind: "anna", id: "anna", name: "ANNA" },
          status: "done",
          startedAt: now - 1000,
          endedAt: now,
          durationMs: 1000,
          toolCallCount: 0,
          usage: {
            inputTokens: contextTokens,
            outputTokens: 10_000,
            contextTokens,
            contextWindow: 1_000_000,
          },
        },
      },
    });
  };

  // Hidden before any official usage arrives
  expect(app.layout("id:composer-context-usage")).toBeNull();

  // Normal usage (38%): transparent background, zero border, tooltip preserved
  await pushUsage(9801, "turn_ctx_38", 380_000);
  expect(app.layout("id:composer-context-usage")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("38%");
  expect(app.accessibility("id:composer-context-usage")?.label).toContain("38%");
  const normalBox = app.viewStyle("id:composer-context-usage") as Record<string, unknown> | null;
  expect(isTransparent(normalBox?.backgroundColor as string | null | undefined)).toBe(true);
  expect(normalBox?.borderWidth ?? 0).toBe(0);

  // Warning usage (82%): still transparent & borderless, soft semantic text color only
  await pushUsage(9802, "turn_ctx_82", 820_000);
  expect(app.texts().join("\n")).toContain("82%");
  const warnBox = app.viewStyle("id:composer-context-usage") as Record<string, unknown> | null;
  expect(isTransparent(warnBox?.backgroundColor as string | null | undefined)).toBe(true);
  expect(warnBox?.borderWidth ?? 0).toBe(0);

  // Critical usage (93%): still transparent & borderless, soft semantic text color only
  await pushUsage(9803, "turn_ctx_93", 930_000);
  expect(app.texts().join("\n")).toContain("93%");
  const highBox = app.viewStyle("id:composer-context-usage") as Record<string, unknown> | null;
  expect(isTransparent(highBox?.backgroundColor as string | null | undefined)).toBe(true);
  expect(highBox?.borderWidth ?? 0).toBe(0);
});

test("filterVisibleQueueItems: suppresses ghost dual-display without hiding older or duplicate queued messages", () => {
  const baseTs = 1_750_000_000_000;
  const mkQ = (id: string, text: string, mode: "queue" | "steer", createdAt: number): ChatQueueItem => ({
    id,
    conversationKey: "anna:global",
    channel: "anna",
    projectId: null,
    subAgentId: null,
    text,
    mode,
    routedFrom: null,
    createdAt,
  });
  const mkMsg = (
    id: string,
    kind: ChatMessage["kind"],
    text: string,
    createdAt?: number,
    correlationId?: string,
  ): ChatMessage => ({
    id,
    kind,
    sender: kind === "human" ? "YOU" : "ANNA",
    subtag: "",
    time: "12:00",
    text,
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(correlationId ? { correlationId } : {}),
  });

  // 1) Persisted human bubble created at/after queue item suppresses the ghost queue item
  const qSteer = mkQ("q-1", "先改方案 B", "steer", baseTs);
  const landedMsg = mkMsg("msg-100", "human", "先改方案 B", baseTs + 400);
  expect(filterVisibleQueueItems([qSteer], [landedMsg])).toEqual([]);

  // 2) Exact ID or correlationId match always suppresses
  const qById = mkQ("cid-42", "换个文案", "steer", baseTs);
  const msgByCorr = mkMsg("msg-101", "human", "换个文案（服务端改写）", baseTs + 200, "cid-42");
  expect(filterVisibleQueueItems([qById], [msgByCorr])).toEqual([]);

  // 3) Optimistic opt-human-* bubble within short window suppresses matching queue item
  const qOpt = mkQ("q-2", "马上看一下", "queue", baseTs + 100);
  const optHuman = mkMsg("opt-human-99", "human", "马上看一下", baseTs);
  expect(filterVisibleQueueItems([qOpt], [optHuman])).toEqual([]);

  // 4) Older turn's identical message ("继续" sent 20s earlier) must NOT suppress a newly queued "继续"
  const oldHuman = mkMsg("msg-50", "human", "继续", baseTs - 20_000);
  const oldReply = mkMsg("msg-51", "anna", "好的，继续执行中", baseTs - 18_000);
  const newQueued = mkQ("q-3", "继续", "queue", baseTs);
  expect(filterVisibleQueueItems([newQueued], [oldHuman, oldReply])).toEqual([newQueued]);

  // 5) 1-to-1 matching: queuing two identical "继续" items and landing one bubble keeps the second item visible
  const qDup1 = mkQ("q-4", "继续", "steer", baseTs);
  const qDup2 = mkQ("q-5", "继续", "queue", baseTs + 100);
  const landedOne = mkMsg("msg-200", "human", "继续", baseTs + 500);
  expect(filterVisibleQueueItems([qDup1, qDup2], [landedOne])).toEqual([qDup2]);
});
