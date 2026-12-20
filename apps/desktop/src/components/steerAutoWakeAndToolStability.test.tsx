import { expect, open, test } from "nsh/test";
import { isSystemInternalQueueItem } from "../client/annaClient";
import { MIN_TOOL_STATUS_HOLD_MS } from "./ChatView";

test("Auto-Wake & internal system queue items are filtered out of user queue strip while user items stay visible", async () => {
  // 1. Unit assertions for isSystemInternalQueueItem
  expect(
    isSystemInternalQueueItem({
      routedFrom: "subagent_autowake",
      text: "[ANNA SubAgent Auto-Wake] 收到 1 个项目共 1 个 Worker 状态回报",
    }),
  ).toBe(true);
  expect(
    isSystemInternalQueueItem({
      routedFrom: "schedule_trigger",
      text: "[定时任务触发] 每日巡检",
    }),
  ).toBe(true);
  expect(
    isSystemInternalQueueItem({
      routedFrom: "decision_resolved",
      text: "[决策拍板回推 · #dc_1]",
    }),
  ).toBe(true);
  expect(
    isSystemInternalQueueItem({
      routedFrom: "project_dispatch_callback",
      text: "callback",
    }),
  ).toBe(true);
  expect(
    isSystemInternalQueueItem({
      routedFrom: "network_recovery",
      text: "resume",
    }),
  ).toBe(true);
  expect(
    isSystemInternalQueueItem({
      routedFrom: "restart_recovery",
      text: "resume",
    }),
  ).toBe(true);
  // Text-prefix safeguard even if routedFrom is missing/null
  expect(
    isSystemInternalQueueItem({
      routedFrom: null,
      text: "[ANNA SubAgent Auto-Wake] 收到 1 个项目共 1 个 ...",
    }),
  ).toBe(true);
  // Human messages are NEVER filtered
  expect(isSystemInternalQueueItem({ routedFrom: null, text: "帮我看下这个 bug" })).toBe(false);
  expect(
    isSystemInternalQueueItem({ routedFrom: "anna_console_direct", text: "给项目发指令" }),
  ).toBe(false);
  expect(
    isSystemInternalQueueItem({ routedFrom: "anna_briefing_followup", text: "追问一下进度" }),
  ).toBe(false);

  // 2. UI E2E: Auto-Wake alone hides chat-queue-strip; mixed with user item shows only the user item
  const app = await open("../../App.demo.tsx", {
    width: 1280,
    height: 820,
    platform: "windows",
  });

  await app.host.send("anna.event", {
    seqId: 99101,
    transient: false,
    ts: Date.now(),
    type: "chat.queueUpdated",
    payload: {
      conversationKey: "anna:global",
      items: [
        {
          id: "q-autowake-only",
          conversationKey: "anna:global",
          channel: "anna",
          projectId: null,
          subAgentId: null,
          text: "[ANNA SubAgent Auto-Wake] 收到 1 个项目共 1 个 Worker 状态回报",
          mode: "queue",
          routedFrom: "subagent_autowake",
          createdAt: Date.now(),
        },
      ],
    },
  });
  expect(app.layout("id:chat-queue-strip")).toBeNull();
  expect(app.texts().join("\n")).not.toContain("[ANNA SubAgent Auto-Wake]");

  await app.host.send("anna.event", {
    seqId: 99102,
    transient: false,
    ts: Date.now(),
    type: "chat.queueUpdated",
    payload: {
      conversationKey: "anna:global",
      items: [
        {
          id: "q-human-1",
          conversationKey: "anna:global",
          channel: "anna",
          projectId: null,
          subAgentId: null,
          text: "先帮我看一下线上日志",
          mode: "queue",
          routedFrom: null,
          createdAt: Date.now(),
        },
        {
          id: "q-autowake-2",
          conversationKey: "anna:global",
          channel: "anna",
          projectId: null,
          subAgentId: null,
          text: "[ANNA SubAgent Auto-Wake] 收到 1 个项目共 1 个 Worker 状态回报",
          mode: "queue",
          routedFrom: "subagent_autowake",
          createdAt: Date.now() + 1,
        },
      ],
    },
  });
  expect(app.layout("id:chat-queue-strip")).not.toBeNull();
  expect(app.layout("id:chat-queue-item-q-human-1")).not.toBeNull();
  expect(app.layout("id:chat-queue-item-q-autowake-2")).toBeNull();
  expect(app.texts().join("\n")).toContain("排队中 (1)");
  expect(app.texts().join("\n")).toContain("先帮我看一下线上日志");
  expect(app.texts().join("\n")).not.toContain("[ANNA SubAgent Auto-Wake]");
});

test("Streaming tool-call trail stays stably mounted without flicker across fast tool completions until turn ends", async () => {
  expect(MIN_TOOL_STATUS_HOLD_MS).toBeGreaterThanOrEqual(800);

  const app = await open("../../App.demo.tsx", {
    width: 1280,
    height: 820,
    platform: "windows",
  });

  const turnStart = Date.now() - 2_000;
  // Enable showProcessInChat so live tool ticker & active tool status render in chat
  await app.host.send("anna.event", {
    seqId: 99200,
    transient: false,
    ts: Date.now(),
    type: "settings.updated",
    payload: { settings: { showProcessInChat: true } },
  });
  await app.host.send("anna.event", {
    seqId: 99201,
    transient: true,
    ts: Date.now(),
    type: "chat.activity",
    payload: {
      turn: {
        turnId: "turn-tool-stability-1",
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
  expect(app.layout("id:chat-streaming-indicator")).not.toBeNull();
  expect(app.layout("id:chat-streaming-tools-trail")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker")).toBeNull();
  expect(app.texts().join("\n")).toContain("正在思考…");

  // 1. Fast tool starts -> inline tool ticker mounts on the same row and shows running tool
  await app.host.send("anna.event", {
    seqId: 99202,
    transient: true,
    ts: Date.now(),
    type: "chat.trace",
    payload: {
      scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
      item: {
        id: "tr-fast-1",
        turnId: "turn-tool-stability-1",
        ts: Date.now(),
        kind: "tool",
        toolName: "anna_list_projects",
        title: "anna_list_projects",
        status: "in_progress",
      },
    },
  });
  expect(app.layout("id:chat-streaming-tools-trail")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker")).not.toBeNull();
  expect(app.layout("id:chat-streaming-tool-tr-fast-1")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("anna_list_projects");

  // 2. Fast tool finishes immediately -> inline ticker MUST stay mounted with ✓ (no flash-and-vanish),
  //    and main status text holds smoothly without snapping back instantaneously
  await app.host.send("anna.event", {
    seqId: 99203,
    transient: true,
    ts: Date.now() + 20,
    type: "chat.trace",
    payload: {
      scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
      item: {
        id: "tr-fast-1",
        turnId: "turn-tool-stability-1",
        ts: Date.now() + 20,
        kind: "tool",
        toolName: "anna_list_projects",
        title: "anna_list_projects",
        status: "ok",
        durationMs: 20,
      },
    },
  });
  expect(app.layout("id:chat-streaming-tools-trail")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker")).not.toBeNull();
  expect(app.layout("id:chat-streaming-tool-tr-fast-1")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("anna_list_projects");

  // 3. Second tool starts & errors -> inline ticker switches to latest tool (2/2) without rendering a second row
  await app.host.send("anna.event", {
    seqId: 99204,
    transient: true,
    ts: Date.now() + 40,
    type: "chat.trace",
    payload: {
      scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
      item: {
        id: "tr-fast-2",
        turnId: "turn-tool-stability-1",
        ts: Date.now() + 40,
        kind: "tool",
        toolName: "anna_inspect_worker",
        title: "anna_inspect_worker",
        status: "error",
        durationMs: 15,
      },
    },
  });
  expect(app.layout("id:chat-streaming-tools-trail")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-tr-fast-2")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("2/2");

  // 4. Turn completes -> streaming indicator and inline tool ticker unmount cleanly together
  await app.host.send("anna.event", {
    seqId: 99205,
    transient: true,
    ts: Date.now() + 100,
    type: "chat.activity",
    payload: {
      turn: {
        turnId: "turn-tool-stability-1",
        scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
        cli: "claude",
        startedAt: turnStart,
        endedAt: Date.now() + 100,
        status: "ok",
        stepCount: 2,
        toolCallCount: 2,
        durationMs: 2100,
      },
    },
  });
  expect(app.layout("id:chat-streaming-indicator")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker")).toBeNull();
  expect(app.layout("id:chat-streaming-tools-trail")).toBeNull();
});

test("Final chat.message with traceTurnId clears stale runningTurns even if chat.activity turn-end was missed", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1280,
    height: 820,
    platform: "windows",
  });

  const turnStart = Date.now() - 1_500;
  // Turn starts -> runningTurns records turn-missed-end-1 and streaming indicator mounts
  await app.host.send("anna.event", {
    seqId: 99301,
    transient: true,
    ts: turnStart,
    type: "chat.activity",
    payload: {
      turn: {
        turnId: "turn-missed-end-1",
        scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
        cli: "agy",
        startedAt: turnStart,
        endedAt: null,
        status: "running",
        stepCount: 1,
        toolCallCount: 1,
        durationMs: null,
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 99302,
    transient: true,
    ts: turnStart + 500,
    type: "chat.stream",
    payload: {
      channel: "anna",
      turnId: "turn-missed-end-1",
      senderName: "ANNA",
      textDelta: "三路后台 Worker 完成后都会第一时间验收汇报。",
    },
  });
  expect(app.layout("id:chat-streaming-indicator")).not.toBeNull();

  // Final chat.message arrives directly (without a preceding chat.activity turn-end event)
  await app.host.send("anna.event", {
    seqId: 99303,
    transient: false,
    ts: turnStart + 1_200,
    type: "chat.message",
    payload: {
      message: {
        id: "msg-missed-end-1",
        seqId: 99303,
        channel: "anna",
        projectId: null,
        subAgentId: null,
        meetingId: null,
        senderKind: "anna",
        senderName: "ANNA",
        contentMd: "三路后台 Worker 完成后都会第一时间验收汇报。",
        createdAt: turnStart + 1_200,
        meta: { traceTurnId: "turn-missed-end-1" },
      },
    },
  });

  // Streaming indicator must unmount cleanly so composer is no longer stuck in busy/queue mode
  expect(app.layout("id:chat-streaming-indicator")).toBeNull();
  expect(app.texts().join("\n")).toContain("三路后台 Worker 完成后都会第一时间验收汇报。");
});
