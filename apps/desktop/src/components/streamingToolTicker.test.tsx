import { expect, open, test } from "nsh/test";
import { formatLiveToolLabel } from "../client/annaClient";
import type { LiveToolStep } from "../client/types";
import {
  computeToolTickerOffsets,
  resolveNextToolTickerIndex,
  resolvePreferredToolTickerIndex,
  STREAMING_TOOLS_POPOVER_MAX_HEIGHT,
  STREAMING_TOOLS_POPOVER_WIDTH,
  TOOL_TICKER_DURATION_MS,
  TOOL_TICKER_HEIGHT,
  TOOL_TICKER_INTERVAL_MS,
} from "./ChatView";

test("Streaming Tool Ticker — pure offset math and preferred running/latest index resolution", () => {
  // 1. Offset lockstep math (0 -> mid -> 1)
  expect(computeToolTickerOffsets(0, TOOL_TICKER_HEIGHT)).toEqual({
    outgoingY: 0,
    incomingY: TOOL_TICKER_HEIGHT,
  });
  const mid = computeToolTickerOffsets(0.5, TOOL_TICKER_HEIGHT);
  expect(mid.outgoingY).toBeLessThan(0);
  expect(mid.incomingY).toBeGreaterThan(0);
  expect(mid.incomingY - mid.outgoingY).toBe(TOOL_TICKER_HEIGHT);
  expect(computeToolTickerOffsets(1, TOOL_TICKER_HEIGHT)).toEqual({
    outgoingY: -TOOL_TICKER_HEIGHT,
    incomingY: 0,
  });

  // 2. Index resolution: empty, single static, running priority, latest fallback, parallel completion
  const t1: LiveToolStep = { id: "t1", toolName: "anna_read_context", status: "ok", ts: 1 };
  const t2: LiveToolStep = { id: "t2", toolName: "edit_file", status: "running", ts: 2 };
  const t3: LiveToolStep = { id: "t3", toolName: "run_command", status: "running", ts: 3 };
  const t3Ok: LiveToolStep = { id: "t3", toolName: "run_command", status: "ok", ts: 3 };
  const t2Ok: LiveToolStep = { id: "t2", toolName: "edit_file", status: "ok", ts: 2 };
  const t4Ok: LiveToolStep = { id: "t4", toolName: "read_file", status: "ok", ts: 4 };
  const t5Run: LiveToolStep = { id: "t5", toolName: "invoke_subagent", status: "running", ts: 5 };

  expect(resolvePreferredToolTickerIndex([])).toBe(0);
  expect(resolvePreferredToolTickerIndex([t1])).toBe(0);
  // 4 completed + 5th running -> prefers 5th (index 4 -> 5/5)
  expect(resolvePreferredToolTickerIndex([t1, t2Ok, t3Ok, t4Ok, t5Run])).toBe(4);
  // Earlier tool still running after tail finished -> prioritizes running tool (index 1 -> 2/3)
  expect(resolvePreferredToolTickerIndex([t1, t2, t3Ok])).toBe(1);
  // Multiple running tools -> picks latest running (index 2 -> 3/3)
  expect(resolvePreferredToolTickerIndex([t1, t2, t3])).toBe(2);
  // Zero running tools -> falls back to latest tool at tail (index 2 -> 3/3)
  expect(resolvePreferredToolTickerIndex([t1, t2Ok, t3Ok])).toBe(2);

  expect(
    resolveNextToolTickerIndex({ tools: [], currentIdx: 0, prevCount: 0, prevTailId: "" }),
  ).toEqual({ nextIdx: 0, shouldSlideToLatest: false, tailId: "" });

  expect(
    resolveNextToolTickerIndex({ tools: [t1], currentIdx: 0, prevCount: 0, prevTailId: "" }),
  ).toEqual({ nextIdx: 0, shouldSlideToLatest: false, tailId: "t1" });

  // Second tool arrives -> immediately slides to latest running index (1)
  expect(
    resolveNextToolTickerIndex({ tools: [t1, t2], currentIdx: 0, prevCount: 1, prevTailId: "t1" }),
  ).toEqual({ nextIdx: 1, shouldSlideToLatest: true, tailId: "t2" });

  // Stale index 0 while t2 is running -> promotes & slides to running index (1)
  expect(
    resolveNextToolTickerIndex({ tools: [t1, t2], currentIdx: 0, prevCount: 2, prevTailId: "t2" }),
  ).toEqual({ nextIdx: 1, shouldSlideToLatest: true, tailId: "t2" });

  // Already showing running tool (index 1) -> stays put without redundant slide
  expect(
    resolveNextToolTickerIndex({ tools: [t1, t2], currentIdx: 1, prevCount: 2, prevTailId: "t2" }),
  ).toEqual({ nextIdx: 1, shouldSlideToLatest: false, tailId: "t2" });

  // Third tool arrives while showing index 1 -> slides to latest running index (2)
  expect(
    resolveNextToolTickerIndex({
      tools: [t1, t2, t3],
      currentIdx: 1,
      prevCount: 2,
      prevTailId: "t2",
    }),
  ).toEqual({ nextIdx: 2, shouldSlideToLatest: true, tailId: "t3" });

  // Tool 3 finishes while Tool 2 is still running -> slides back to still-running Tool 2 (index 1)
  expect(
    resolveNextToolTickerIndex({
      tools: [t1, t2, t3Ok],
      currentIdx: 2,
      prevCount: 3,
      prevTailId: "t3",
    }),
  ).toEqual({ nextIdx: 1, shouldSlideToLatest: true, tailId: "t3" });

  // Tool 2 also finishes -> no running tool left -> slides to latest item at list tail (index 2)
  expect(
    resolveNextToolTickerIndex({
      tools: [t1, t2Ok, t3Ok],
      currentIdx: 1,
      prevCount: 3,
      prevTailId: "t3",
    }),
  ).toEqual({ nextIdx: 2, shouldSlideToLatest: true, tailId: "t3" });
});

test("Streaming Tool Ticker — single-row layout, running/latest priority (never regresses to 1/N), click-to-expand details, and cleanup", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    clock: {},
  });

  const turnStart = Date.now() - 1_000;
  await app.host.send("anna.event", {
    seqId: 99500,
    transient: false,
    ts: Date.now(),
    type: "settings.updated",
    payload: { settings: { showProcessInChat: true } },
  });
  await app.host.send("anna.event", {
    seqId: 99501,
    transient: true,
    ts: Date.now(),
    type: "chat.activity",
    payload: {
      turn: {
        turnId: "turn-ticker-1",
        scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
        cli: "claude",
        startedAt: turnStart,
        endedAt: null,
        status: "running",
        stepCount: 0,
        toolCallCount: 0,
        durationMs: null,
      },
    },
  });

  expect(app.layout("id:chat-streaming-status-row")).not.toBeNull();
  expect(app.layout("id:chat-streaming-tools-trail")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker")).toBeNull();

  // 1. Single tool -> mounts inline on the SAME row, stays static (no cycling / no outgoing)
  await app.host.send("anna.event", {
    seqId: 99502,
    transient: true,
    ts: turnStart + 100,
    type: "chat.trace",
    payload: {
      scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
      item: {
        id: "tk-1",
        turnId: "turn-ticker-1",
        ts: turnStart + 100,
        kind: "tool",
        toolName: "read_file",
        title: "read_file",
        status: "in_progress",
      },
    },
  });

  // Second-row trail container must NEVER be rendered
  expect(app.layout("id:chat-streaming-tools-trail")).toBeNull();

  const statusRowRect = app.layout("id:chat-streaming-status-row");
  const elapsedRect = app.layout("id:chat-live-elapsed");
  const tickerRect = app.layout("id:chat-streaming-tool-ticker");
  const viewportRect = app.layout("id:chat-streaming-tool-ticker-viewport");
  expect(statusRowRect).not.toBeNull();
  expect(elapsedRect).not.toBeNull();
  expect(tickerRect).not.toBeNull();
  expect(viewportRect).not.toBeNull();

  // Same horizontal row (fixed single-line height, ticker positioned to the right of elapsed)
  expect(Math.round(statusRowRect!.height)).toBe(TOOL_TICKER_HEIGHT);
  expect(Math.round(tickerRect!.height)).toBe(TOOL_TICKER_HEIGHT);
  expect(Math.round(viewportRect!.height)).toBe(TOOL_TICKER_HEIGHT);
  expect(Math.abs(tickerRect!.y - statusRowRect!.y)).toBeLessThanOrEqual(2);
  expect(tickerRect!.x).toBeGreaterThan(elapsedRect!.x);

  // Single tool stays static: no outgoing slide and no count indicator even after 2x interval
  expect(app.layout("id:chat-streaming-tool-tk-1")).not.toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker-outgoing")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker-count")).toBeNull();

  await app.wait(TOOL_TICKER_INTERVAL_MS * 2);
  expect(app.layout("id:chat-streaming-tool-tk-1")).not.toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker-outgoing")).toBeNull();

  // Mark first tool ok -> still static and mounted
  await app.host.send("anna.event", {
    seqId: 99503,
    transient: true,
    ts: turnStart + 200,
    type: "chat.trace",
    payload: {
      scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
      item: {
        id: "tk-1",
        turnId: "turn-ticker-1",
        ts: turnStart + 200,
        kind: "tool",
        toolName: "read_file",
        title: "read_file",
        status: "ok",
        durationMs: 30,
      },
    },
  });
  expect(app.layout("id:chat-streaming-tool-tk-1")).not.toBeNull();

  // 2. Second tool arrives -> immediately slides vertically to tk-2 (2/2) and settles cleanly
  await app.host.send("anna.event", {
    seqId: 99504,
    transient: true,
    ts: turnStart + 300,
    type: "chat.trace",
    payload: {
      scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
      item: {
        id: "tk-2",
        turnId: "turn-ticker-1",
        ts: turnStart + 300,
        kind: "tool",
        toolName: "edit_file",
        title: "edit_file",
        status: "in_progress",
      },
    },
  });
  expect(app.layout("id:chat-streaming-tools-trail")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-tk-2")).not.toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker-count")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("2/2");
  // app.host.send drains the 240ms glide -> outgoing settles cleanly
  expect(app.layout("id:chat-streaming-tool-ticker-outgoing")).toBeNull();

  // 3. Advancing clock past multiple intervals MUST stay pinned on running tk-2 (2/2), NEVER drifting back to completed tk-1 (1/2)
  await app.wait(TOOL_TICKER_INTERVAL_MS * 2);
  expect(app.layout("id:chat-streaming-tool-tk-2")).not.toBeNull();
  expect(app.layout("id:chat-streaming-tool-tk-1")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker-outgoing")).toBeNull();
  expect(app.texts().join("\n")).toContain("2/2");

  // 4. Third tool arrives -> slides straight to tk-3 (3/3)
  await app.host.send("anna.event", {
    seqId: 99505,
    transient: true,
    ts: turnStart + 400,
    type: "chat.trace",
    payload: {
      scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
      item: {
        id: "tk-3",
        turnId: "turn-ticker-1",
        ts: turnStart + 400,
        kind: "tool",
        toolName: "run_command",
        title: "run_command",
        status: "in_progress",
      },
    },
  });
  expect(app.layout("id:chat-streaming-tool-tk-3")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("3/3");

  // 4b. Tool 3 finishes while Tool 2 is still running -> immediately promotes still-running tk-2 (2/3)
  await app.host.send("anna.event", {
    seqId: 995051,
    transient: true,
    ts: turnStart + 450,
    type: "chat.trace",
    payload: {
      scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
      item: {
        id: "tk-3",
        turnId: "turn-ticker-1",
        ts: turnStart + 400,
        kind: "tool",
        toolName: "run_command",
        title: "run_command",
        status: "ok",
        durationMs: 50,
      },
    },
  });
  expect(app.layout("id:chat-streaming-tool-tk-2")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("2/3");

  // 4c. Tool 2 finishes -> zero running tools -> shows latest tool at list tail tk-3 (3/3)
  await app.host.send("anna.event", {
    seqId: 995052,
    transient: true,
    ts: turnStart + 500,
    type: "chat.trace",
    payload: {
      scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
      item: {
        id: "tk-2",
        turnId: "turn-ticker-1",
        ts: turnStart + 300,
        kind: "tool",
        toolName: "edit_file",
        title: "edit_file",
        status: "ok",
        durationMs: 200,
      },
    },
  });
  expect(app.layout("id:chat-streaming-tool-tk-3")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("3/3");

  // 4d. Clicking the ticker expands full chronological tool call details, clicking again collapses cleanly
  expect(app.layout("id:chat-streaming-tools-expanded")).toBeNull();
  await app.press("id:chat-streaming-tool-ticker");
  expect(app.layout("id:chat-streaming-tools-expanded")).not.toBeNull();
  expect(app.layout("id:chat-streaming-tool-detail-tk-1")).not.toBeNull();
  expect(app.layout("id:chat-streaming-tool-detail-tk-2")).not.toBeNull();
  expect(app.layout("id:chat-streaming-tool-detail-tk-3")).not.toBeNull();

  await app.press("id:chat-streaming-tool-ticker");
  expect(app.layout("id:chat-streaming-tools-expanded")).toBeNull();

  // 5. Turn completes -> ticker unmounts and clears interval/frame timers cleanly
  await app.host.send("anna.event", {
    seqId: 99506,
    transient: true,
    ts: Date.now() + 100,
    type: "chat.activity",
    payload: {
      turn: {
        turnId: "turn-ticker-1",
        scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
        cli: "claude",
        startedAt: turnStart,
        endedAt: Date.now() + 100,
        status: "ok",
        stepCount: 3,
        toolCallCount: 3,
        durationMs: 4200,
      },
    },
  });

  expect(app.layout("id:chat-streaming-indicator")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker")).toBeNull();
  expect(app.layout("id:chat-streaming-tools-trail")).toBeNull();

  // Advancing clock well past multiple intervals after turn completion stays clean with zero phantom updates
  await app.wait(TOOL_TICKER_INTERVAL_MS * 3);
  expect(app.layout("id:chat-streaming-tool-ticker")).toBeNull();
});

test("formatLiveToolLabel — preserves title parameter summary, args fallback, and single-line truncation", () => {
  expect(formatLiveToolLabel("Read", "Read: apps/desktop/src/components/ChatView.tsx")).toBe(
    "Read: apps/desktop/src/components/ChatView.tsx",
  );
  expect(formatLiveToolLabel("read_file", "read_file", '{"path":"ChatView.tsx"}')).toBe(
    'read_file · {"path":"ChatView.tsx"}',
  );
  expect(formatLiveToolLabel("read_file", "read_file", "{}")).toBe("read_file");
  expect(formatLiveToolLabel("read_file", "read_file", "[]")).toBe("read_file");
  expect(formatLiveToolLabel("", "tool", "")).toBe("tool");
  const longLabel = formatLiveToolLabel("shell", `Shell: ${"a".repeat(120)}`);
  expect(longLabel.length).toBeLessThanOrEqual(96);
  expect(longLabel.endsWith("…")).toBe(true);
});

test("Streaming Tool Ticker — visible by default (showProcessInChat=false) in running Worker chat with parameter summaries & switching", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    clock: {},
  });

  // Create & navigate to a running Worker (simulating DAEMON-LIVE-FIX) with default showProcessInChat=false
  const subScope = {
    kind: "subagent",
    id: "sa-daemon-live-fix",
    name: "DAEMON-LIVE-FIX",
    projectId: "proj-app-core",
  };
  const turnStart = Date.now() - 5_000;
  let seq = 99700;

  await app.host.send("anna.event", {
    seqId: ++seq,
    transient: false,
    ts: turnStart,
    type: "subagent.updated",
    projectId: "proj-app-core",
    subAgentId: "sa-daemon-live-fix",
    payload: {
      subAgent: {
        id: "sa-daemon-live-fix",
        projectId: "proj-app-core",
        code: "DAEMON-LIVE-FIX",
        role: "Backend Worker",
        cliDriver: "agy",
        status: "running",
        isolationMode: "worktree",
        branch: "wt/daemon-live-fix",
        portOffset: 10200,
        taskTitle: "排查工具轮播展示",
        taskSpecMd: "排查并修复运行中 Worker 工具轮播",
        allowedPaths: ["apps/desktop/**"],
        checklist: [],
        createdAt: turnStart,
        updatedAt: turnStart,
      },
    },
  });

  await app.press("id:subagent-sa-daemon-live-fix");

  await app.host.send("anna.event", {
    seqId: ++seq,
    transient: true,
    ts: turnStart,
    type: "chat.activity",
    payload: {
      turn: {
        turnId: "turn-worker-default-1",
        scope: subScope,
        cli: "agy",
        startedAt: turnStart,
        endedAt: null,
        status: "running",
        stepCount: 0,
        toolCallCount: 0,
        durationMs: null,
      },
    },
  });

  // Default showProcessInChat=false shows plain status text + elapsed; no ticker before first tool event
  expect(app.layout("id:chat-streaming-status-text")).not.toBeNull();
  expect(app.layout("id:chat-streaming-elapsed")).not.toBeNull();
  expect(app.layout("id:chat-live-line")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker")).toBeNull();

  // 1. First tool event with parameter summary in title -> ticker mounts on same row even with showProcessInChat=false
  await app.host.send("anna.event", {
    seqId: ++seq,
    transient: true,
    ts: turnStart + 500,
    type: "chat.trace",
    payload: {
      scope: subScope,
      item: {
        id: "wk-tool-1",
        turnId: "turn-worker-default-1",
        ts: turnStart + 500,
        kind: "tool",
        toolName: "File",
        title: "call File ChatView.tsx",
        status: "running",
      },
    },
  });

  const statusRowRect = app.layout("id:chat-streaming-status-row");
  const elapsedRect = app.layout("id:chat-streaming-elapsed");
  const tickerRect = app.layout("id:chat-streaming-tool-ticker");
  expect(statusRowRect).not.toBeNull();
  expect(elapsedRect).not.toBeNull();
  expect(tickerRect).not.toBeNull();
  expect(Math.round(statusRowRect!.height)).toBe(TOOL_TICKER_HEIGHT);
  expect(Math.abs(tickerRect!.y - statusRowRect!.y)).toBeLessThanOrEqual(2);
  expect(tickerRect!.x).toBeGreaterThan(elapsedRect!.x);
  expect(app.layout("id:chat-streaming-tool-wk-tool-1")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("call File ChatView.tsx");

  // 2. Second tool event with args fallback -> ticker switches immediately to tool 2 (2/2)
  await app.host.send("anna.event", {
    seqId: ++seq,
    transient: true,
    ts: turnStart + 1_200,
    type: "chat.trace",
    payload: {
      scope: subScope,
      item: {
        id: "wk-tool-2",
        turnId: "turn-worker-default-1",
        ts: turnStart + 1_200,
        kind: "tool",
        toolName: "run",
        title: "run",
        args: "bun test packages/daemon",
        status: "running",
      },
    },
  });

  expect(app.layout("id:chat-streaming-tool-wk-tool-2")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("run · bun test packages/daemon");
  expect(app.texts().join("\n")).toContain("2/2");

  // 3. Stays pinned on running tool 2 (2/2) after interval elapses, and expands full list when clicked
  await app.wait(TOOL_TICKER_INTERVAL_MS + 60);
  expect(app.layout("id:chat-streaming-tool-wk-tool-2")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("2/2");

  // 3b. Simulate 5-call Worker run (1..4 completed, 5th invoke_subagent running) -> must display 5/5 invoke_subagent, NOT 1/5!
  const extraTools = [
    { id: "wk-tool-1", toolName: "anna_read_context", title: "anna_read_context", status: "ok", ts: turnStart + 500, durationMs: 42 },
    { id: "wk-tool-2", toolName: "run", title: "run", args: "bun test packages/daemon", status: "ok", ts: turnStart + 1_200, durationMs: 310 },
    { id: "wk-tool-3", toolName: "read_file", title: "read_file · ChatView.tsx", status: "ok", ts: turnStart + 1_600, durationMs: 25 },
    { id: "wk-tool-4", toolName: "edit_file", title: "edit_file · LeftSidebar.tsx", status: "ok", ts: turnStart + 2_000, durationMs: 60 },
    { id: "wk-tool-5", toolName: "invoke_subagent", title: "invoke_subagent · UI Audit", status: "running", ts: turnStart + 2_400 },
  ];
  for (const item of extraTools) {
    await app.host.send("anna.event", {
      seqId: ++seq,
      transient: true,
      ts: item.ts,
      type: "chat.trace",
      payload: {
        scope: subScope,
        item: {
          ...item,
          turnId: "turn-worker-default-1",
          kind: "tool",
        },
      },
    });
  }

  expect(app.layout("id:chat-streaming-tool-wk-tool-5")).not.toBeNull();
  expect(app.layout("id:chat-streaming-tool-wk-tool-1")).toBeNull();
  expect(app.texts().join("\n")).toContain("invoke_subagent · UI Audit");
  expect(app.texts().join("\n")).toContain("5/5");

  // Even after waiting multiple intervals, it MUST stay on running 5/5 invoke_subagent
  await app.wait(TOOL_TICKER_INTERVAL_MS * 2);
  expect(app.layout("id:chat-streaming-tool-wk-tool-5")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("5/5");

  // Click expands all 5 calls so user can inspect completed 1..4 alongside running #5
  await app.press("id:chat-streaming-tool-ticker");
  expect(app.layout("id:chat-streaming-tools-expanded")).not.toBeNull();
  expect(app.layout("id:chat-streaming-tool-detail-wk-tool-1")).not.toBeNull();
  expect(app.layout("id:chat-streaming-tool-detail-wk-tool-5")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("anna_read_context");

  // 4. Turn ends -> ticker & expanded panel unmount cleanly
  await app.host.send("anna.event", {
    seqId: ++seq,
    transient: true,
    ts: Date.now() + 200,
    type: "chat.activity",
    payload: {
      turn: {
        turnId: "turn-worker-default-1",
        scope: subScope,
        cli: "agy",
        startedAt: turnStart,
        endedAt: Date.now() + 200,
        status: "ok",
        stepCount: 5,
        toolCallCount: 5,
        durationMs: 7_000,
      },
    },
  });
  expect(app.layout("id:chat-streaming-tool-ticker")).toBeNull();
  expect(app.layout("id:chat-streaming-tools-expanded")).toBeNull();
});

test("Streaming Tool Ticker Popover — opens upward above 19/19 row, caps height with internal scroll, keeps open on inside press, and closes on outside/chevron/escape", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    clock: {},
  });

  const turnStart = Date.now() - 12_000;
  let seq = 99900;
  await app.host.send("anna.event", {
    seqId: ++seq,
    transient: true,
    ts: turnStart,
    type: "chat.activity",
    payload: {
      turn: {
        turnId: "turn-popover-19",
        scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
        cli: "agy",
        startedAt: turnStart,
        endedAt: null,
        status: "running",
        stepCount: 19,
        toolCallCount: 19,
        durationMs: null,
      },
    },
  });

  for (let i = 1; i <= 19; i++) {
    await app.host.send("anna.event", {
      seqId: ++seq,
      transient: true,
      ts: turnStart + i * 200,
      type: "chat.trace",
      payload: {
        scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
        item: {
          id: `pop-t-${i}`,
          turnId: "turn-popover-19",
          ts: turnStart + i * 200,
          kind: "tool",
          toolName: i === 19 ? "run_command" : "read_file",
          title: `Tool step #${i} · inspect apps/desktop/src/components/ChatView.tsx`,
          detail: `detail-line-${i} verifying compact capped scroll popover behavior`,
          status: i === 19 ? "running" : "ok",
          durationMs: i === 19 ? undefined : 45 + i,
        },
      },
    });
  }

  // Push a streaming delta below the status row so we can assert opening NEVER shifts content down
  await app.host.send("anna.event", {
    seqId: ++seq,
    transient: true,
    ts: turnStart + 4_200,
    type: "chat.delta",
    payload: {
      scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
      turnId: "turn-popover-19",
      delta: "正在整理修改建议…",
    },
  });

  // Status row wording, count (19/19), and elapsed remain untouched
  const beforeTexts = app.texts().join("\n");
  expect(beforeTexts).toContain("正在思考与生成回复...");
  expect(beforeTexts).toContain("19/19");
  expect(app.layout("id:chat-streaming-elapsed")).not.toBeNull();
  expect(app.layout("id:chat-streaming-tools-expanded")).toBeNull();

  const statusBefore = app.layout("id:chat-streaming-status-row")!;
  const tickerBefore = app.layout("id:chat-streaming-tool-ticker")!;
  const deltaBefore = app.layout("id:chat-streaming-delta-text");
  const bottomAnchorBefore = app.layout("id:chat-scroll-bottom-anchor")!;
  expect(Math.round(statusBefore.height)).toBe(TOOL_TICKER_HEIGHT);

  // 1. Press the right chevron -> compact popover pops gently UPWARD above the status row
  await app.press("id:chat-streaming-tool-ticker-chevron");
  const popoverRect = app.layout("id:chat-streaming-tools-expanded");
  const scrollRect = app.layout("id:chat-streaming-tools-expanded-scroll");
  expect(popoverRect).not.toBeNull();
  expect(scrollRect).not.toBeNull();

  // Positioned ABOVE status row (does not drop downward), right-aligned with trigger
  expect(popoverRect!.y + popoverRect!.height).toBeLessThanOrEqual(statusBefore.y + 1);
  expect(Math.abs(popoverRect!.x + popoverRect!.width - (tickerBefore.x + tickerBefore.width))).toBeLessThanOrEqual(4);

  // Compact capped size even with 19 verbose tool records (scroll viewport strictly capped)
  expect(popoverRect!.width).toBeLessThanOrEqual(STREAMING_TOOLS_POPOVER_WIDTH + 2);
  expect(popoverRect!.height).toBeLessThanOrEqual(STREAMING_TOOLS_POPOVER_MAX_HEIGHT + 2);
  expect(scrollRect!.height).toBeLessThanOrEqual(STREAMING_TOOLS_POPOVER_MAX_HEIGHT - 8);

  // Status row & downstream content do NOT get pushed down when popover opens
  const statusAfter = app.layout("id:chat-streaming-status-row")!;
  const bottomAnchorAfter = app.layout("id:chat-scroll-bottom-anchor")!;
  expect(Math.abs(statusAfter.y - statusBefore.y)).toBeLessThanOrEqual(1);
  expect(Math.round(statusAfter.height)).toBe(TOOL_TICKER_HEIGHT);
  expect(Math.abs(bottomAnchorAfter.y - bottomAnchorBefore.y)).toBeLessThanOrEqual(1);
  if (deltaBefore) {
    const deltaAfter = app.layout("id:chat-streaming-delta-text");
    expect(deltaAfter).not.toBeNull();
    expect(Math.abs(deltaAfter!.y - deltaBefore.y)).toBeLessThanOrEqual(1);
  }

  // Chevron accessibility expanded state updates while open
  expect(app.accessibility("id:chat-streaming-tool-ticker")?.expanded).toBe(true);

  // 2. Scrolling inside the capped popover keeps it open and reaches later tool records (e.g. #19)
  const firstBeforeScroll = app.layout("id:chat-streaming-tool-detail-pop-t-1");
  await app.scroll("id:chat-streaming-tools-expanded-scroll", 900);
  expect(app.layout("id:chat-streaming-tools-expanded")).not.toBeNull();
  const firstAfterScroll = app.layout("id:chat-streaming-tool-detail-pop-t-1");
  if (firstBeforeScroll && firstAfterScroll) {
    expect(firstAfterScroll.y).toBeLessThan(firstBeforeScroll.y);
  }
  const lastAfterScroll = app.layout("id:chat-streaming-tool-detail-pop-t-19");
  expect(lastAfterScroll).not.toBeNull();

  // 3. Pressing the chevron again closes it cleanly
  await app.press("id:chat-streaming-tool-ticker-chevron");
  expect(app.layout("id:chat-streaming-tools-expanded")).toBeNull();
  expect(app.accessibility("id:chat-streaming-tool-ticker")?.expanded).toBe(false);

  // 4. Re-open, then pressing OUTSIDE (same-screen control that leaves ChatView visible) closes it via Overlay.onPressOutside
  await app.press("id:chat-streaming-tool-ticker");
  expect(app.layout("id:chat-streaming-tools-expanded")).not.toBeNull();
  await app.press("id:briefing-v2-filter-all");
  expect(app.layout("id:chat-streaming-tools-expanded")).toBeNull();

  // 5. Re-open, then Escape closes it cleanly via Overlay.onCancel
  await app.press("id:chat-streaming-tool-ticker");
  expect(app.layout("id:chat-streaming-tools-expanded")).not.toBeNull();
  await app.keyboard.press("escape");
  expect(app.layout("id:chat-streaming-tools-expanded")).toBeNull();

  // 6. Status row wording, 19/19 count, and elapsed remain unchanged after interactions
  const afterTexts = app.texts().join("\n");
  expect(afterTexts).toContain("正在思考与生成回复...");
  expect(afterTexts).toContain("19/19");
});
