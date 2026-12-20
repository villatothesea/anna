import { expect, open, test } from "nsh/test";
import { formatLiveToolLabel } from "../client/annaClient";
import type { LiveToolStep } from "../client/types";
import {
  computeToolTickerOffsets,
  resolveNextToolTickerIndex,
  TOOL_TICKER_DURATION_MS,
  TOOL_TICKER_HEIGHT,
  TOOL_TICKER_INTERVAL_MS,
} from "./ChatView";

test("Streaming Tool Ticker — pure offset math and index resolution", () => {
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

  // 2. Index resolution: empty, single static, new tool arrival, clamp
  const t1: LiveToolStep = { id: "t1", toolName: "read_file", status: "ok", ts: 1 };
  const t2: LiveToolStep = { id: "t2", toolName: "edit_file", status: "running", ts: 2 };
  const t3: LiveToolStep = { id: "t3", toolName: "run_command", status: "running", ts: 3 };

  expect(
    resolveNextToolTickerIndex({ tools: [], currentIdx: 0, prevCount: 0, prevTailId: "" }),
  ).toEqual({ nextIdx: 0, shouldSlideToLatest: false, tailId: "" });

  expect(
    resolveNextToolTickerIndex({ tools: [t1], currentIdx: 0, prevCount: 0, prevTailId: "" }),
  ).toEqual({ nextIdx: 0, shouldSlideToLatest: false, tailId: "t1" });

  // Second tool arrives -> immediately slides to latest index (1)
  expect(
    resolveNextToolTickerIndex({ tools: [t1, t2], currentIdx: 0, prevCount: 1, prevTailId: "t1" }),
  ).toEqual({ nextIdx: 1, shouldSlideToLatest: true, tailId: "t2" });

  // Same tools (e.g. in-place status change) -> preserves current index without sliding
  expect(
    resolveNextToolTickerIndex({ tools: [t1, t2], currentIdx: 0, prevCount: 2, prevTailId: "t2" }),
  ).toEqual({ nextIdx: 0, shouldSlideToLatest: false, tailId: "t2" });

  // Third tool arrives while showing index 0 -> slides to latest index (2)
  expect(
    resolveNextToolTickerIndex({
      tools: [t1, t2, t3],
      currentIdx: 0,
      prevCount: 2,
      prevTailId: "t2",
    }),
  ).toEqual({ nextIdx: 2, shouldSlideToLatest: true, tailId: "t3" });

  // Out-of-bounds index clamps safely
  expect(
    resolveNextToolTickerIndex({ tools: [t1, t2], currentIdx: 5, prevCount: 2, prevTailId: "t2" }),
  ).toEqual({ nextIdx: 1, shouldSlideToLatest: false, tailId: "t2" });
});

test("Streaming Tool Ticker — single-row layout, static single tool, multi-tool vertical carousel, and timer cleanup", async () => {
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

  // 3. Interval fires -> cycles vertically back to tk-1 (1/2); mid-glide both outgoing & incoming are mounted
  await app.wait(TOOL_TICKER_INTERVAL_MS - TOOL_TICKER_DURATION_MS + 40);
  expect(app.layout("id:chat-streaming-tool-tk-1")).not.toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker-outgoing")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("1/2");

  // Finish the 240ms glide -> outgoing unmounts cleanly
  await app.wait(TOOL_TICKER_DURATION_MS + 60);
  expect(app.layout("id:chat-streaming-tool-ticker-outgoing")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-tk-1")).not.toBeNull();

  // 4. Third tool arrives while showing tk-1 -> prioritizes sliding straight to tk-3 (3/3)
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

  // Create & navigate to a running Worker (mimicking DAEMON-LIVE-FIX) with default showProcessInChat=false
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

  // 3. Carousel interval cycles back to tool 1 (1/2)
  await app.wait(TOOL_TICKER_INTERVAL_MS + 60);
  expect(app.layout("id:chat-streaming-tool-wk-tool-1")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("1/2");

  // 4. Turn ends -> ticker unmounts cleanly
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
        stepCount: 2,
        toolCallCount: 2,
        durationMs: 7_000,
      },
    },
  });
  expect(app.layout("id:chat-streaming-tool-ticker")).toBeNull();
});
