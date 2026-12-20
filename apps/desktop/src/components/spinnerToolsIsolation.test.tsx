import { expect, open, test } from "nsh/test";
import {
  finalizeRunningAuditTraces,
  selectLiveStepForTurn,
  selectLiveToolsForTurn,
} from "../client/annaClient";
import type { AuditTraceEntry } from "../client/types";

const ANNA_SCOPE = { kind: "anna" as const, id: "anna", name: "ANNA", projectId: null };
const WORKER_SCOPE = {
  kind: "subagent" as const,
  id: "sa-worker-1",
  name: "WORKER-1",
  projectId: "proj-app-core",
};

function makeToolEntry(params: {
  id: string;
  turnId: string;
  toolName: string;
  status: "running" | "ok" | "error";
  ts: number;
  scope?: AuditTraceEntry["scope"];
}): AuditTraceEntry {
  return {
    scope: params.scope ?? ANNA_SCOPE,
    item: {
      id: params.id,
      turnId: params.turnId,
      ts: params.ts,
      kind: "tool",
      title: params.toolName,
      toolName: params.toolName,
      status: params.status,
    },
  };
}

test("Spinner live tools isolation — pure selectors never leak prior turns or untagged traces", () => {
  const historyEntries: AuditTraceEntry[] = [
    makeToolEntry({ id: "t1-1", turnId: "turn-1", toolName: "run_command", status: "ok", ts: 100 }),
    makeToolEntry({
      id: "t1-2",
      turnId: "turn-1",
      toolName: "anna_send_to_worker",
      status: "error",
      ts: 200,
    }),
    makeToolEntry({ id: "t2-1", turnId: "turn-2", toolName: "read_file", status: "running", ts: 300 }),
    makeToolEntry({ id: "untagged-1", turnId: "", toolName: "legacy_tool", status: "running", ts: 350 }),
    makeToolEntry({ id: "t3-1", turnId: "turn-3", toolName: "edit_file", status: "running", ts: 400 }),
  ];

  // 1. Optimistic streaming right after user sends a new message (isStreaming=true, turnId=""):
  //    MUST return empty tools and thinking-only live step (zero leakage from turns 1/2 or untagged).
  expect(
    selectLiveToolsForTurn({
      entries: historyEntries,
      target: ANNA_SCOPE,
      turnId: "",
      isStreaming: true,
      hasRunningTurn: false,
    }),
  ).toEqual([]);
  expect(
    selectLiveStepForTurn({
      entries: historyEntries,
      target: ANNA_SCOPE,
      turnId: "",
      isStreaming: true,
      hasRunningTurn: false,
    }),
  ).toEqual({ toolName: null });

  // 2. Active turn-3: ONLY includes turn-3's tool; excludes turn-1, turn-2, and untagged entries.
  const turn3Tools = selectLiveToolsForTurn({
    entries: historyEntries,
    target: ANNA_SCOPE,
    turnId: "turn-3",
    isStreaming: true,
    hasRunningTurn: true,
  });
  expect(turn3Tools.map((t) => t.id)).toEqual(["t3-1"]);
  expect(
    selectLiveStepForTurn({
      entries: historyEntries,
      target: ANNA_SCOPE,
      turnId: "turn-3",
      isStreaming: true,
      hasRunningTurn: true,
    }),
  ).toEqual({ toolName: "edit_file" });

  // 3. Brand new turn-4 with no tools yet: MUST be empty and show thinking (never untagged running tool).
  expect(
    selectLiveToolsForTurn({
      entries: historyEntries,
      target: ANNA_SCOPE,
      turnId: "turn-4",
      isStreaming: true,
      hasRunningTurn: true,
    }),
  ).toEqual([]);
  expect(
    selectLiveStepForTurn({
      entries: historyEntries,
      target: ANNA_SCOPE,
      turnId: "turn-4",
      isStreaming: true,
      hasRunningTurn: true,
    }),
  ).toEqual({ toolName: null });

  // 4. Sub-agent fallback ignores ended turns and untagged traces, surfaces only truly live turn.
  const workerEntries: AuditTraceEntry[] = [
    makeToolEntry({
      id: "w-old",
      turnId: "w-turn-ended",
      toolName: "stale_tool",
      status: "running",
      ts: 100,
      scope: WORKER_SCOPE,
    }),
    makeToolEntry({
      id: "w-untagged",
      turnId: "",
      toolName: "untagged_worker_tool",
      status: "running",
      ts: 150,
      scope: WORKER_SCOPE,
    }),
  ];
  const ended = new Set(["w-turn-ended"]);
  expect(
    selectLiveToolsForTurn({
      entries: workerEntries,
      target: WORKER_SCOPE,
      turnId: "",
      isStreaming: false,
      hasRunningTurn: false,
      endedTurnIds: ended,
    }),
  ).toEqual([]);
  expect(
    selectLiveStepForTurn({
      entries: workerEntries,
      target: WORKER_SCOPE,
      turnId: "",
      isStreaming: false,
      hasRunningTurn: false,
      endedTurnIds: ended,
    }),
  ).toBeNull();

  // 5. finalizeRunningAuditTraces closes matching running entries while preserving completed ones.
  const finalized = finalizeRunningAuditTraces(
    historyEntries,
    (e) => e.item.turnId === "turn-2" || !e.item.turnId,
    "error",
  );
  expect(finalized.find((e) => e.item.id === "t1-1")?.item.status).toBe("ok");
  expect(finalized.find((e) => e.item.id === "t2-1")?.item.status).toBe("error");
  expect(finalized.find((e) => e.item.id === "untagged-1")?.item.status).toBe("error");
  expect(finalized.find((e) => e.item.id === "t3-1")?.item.status).toBe("running");
});

test("Spinner tools E2E — multi-turn tool calls, optimistic new turn, auto-wake switch, and reconnect hydrate never leak old tools", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    clock: {},
  });

  let seq = 99600;
  const now = Date.now();

  // Enable showProcessInChat so live tool ticker is visible in chat
  await app.host.send("anna.event", {
    seqId: ++seq,
    transient: false,
    ts: now,
    type: "settings.updated",
    payload: { settings: { showProcessInChat: true } },
  });

  // --- Turn 1: multiple tools including ok, error, and a lingering running tool ---
  await app.host.send("anna.event", {
    seqId: ++seq,
    transient: true,
    ts: now,
    type: "chat.activity",
    payload: {
      turn: {
        turnId: "turn-iso-1",
        scope: ANNA_SCOPE,
        cli: "claude",
        startedAt: now,
        endedAt: null,
        status: "running",
        stepCount: 0,
        toolCallCount: 0,
        durationMs: null,
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: ++seq,
    transient: true,
    ts: now + 10,
    type: "chat.trace",
    payload: {
      scope: ANNA_SCOPE,
      item: {
        id: "iso-t1-a",
        turnId: "turn-iso-1",
        ts: now + 10,
        kind: "tool",
        toolName: "run_command",
        title: "run_command",
        status: "ok",
        durationMs: 12,
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: ++seq,
    transient: true,
    ts: now + 20,
    type: "chat.trace",
    payload: {
      scope: ANNA_SCOPE,
      item: {
        id: "iso-t1-b",
        turnId: "turn-iso-1",
        ts: now + 20,
        kind: "tool",
        toolName: "anna_send_to_worker",
        title: "anna_send_to_worker",
        status: "error",
        durationMs: 15,
      },
    },
  });
  // Intentionally leave iso-t1-c in "running" when turn-iso-1 ends (simulates dropped terminal trace)
  await app.host.send("anna.event", {
    seqId: ++seq,
    transient: true,
    ts: now + 30,
    type: "chat.trace",
    payload: {
      scope: ANNA_SCOPE,
      item: {
        id: "iso-t1-c",
        turnId: "turn-iso-1",
        ts: now + 30,
        kind: "tool",
        toolName: "stale_lingering_tool",
        title: "stale_lingering_tool",
        status: "in_progress",
      },
    },
  });

  expect(app.layout("id:chat-streaming-tool-ticker")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("3/3");

  // End Turn 1
  await app.host.send("anna.event", {
    seqId: ++seq,
    transient: true,
    ts: now + 50,
    type: "chat.activity",
    payload: {
      turn: {
        turnId: "turn-iso-1",
        scope: ANNA_SCOPE,
        cli: "claude",
        startedAt: now,
        endedAt: now + 50,
        status: "ok",
        stepCount: 3,
        toolCallCount: 3,
        durationMs: 50,
      },
    },
  });
  expect(app.layout("id:chat-streaming-indicator")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker")).toBeNull();

  // --- Turn 2 Phase A: optimistic streaming before turnId arrives (untagged chat.delta) ---
  await app.host.send("anna.event", {
    seqId: ++seq,
    transient: true,
    ts: now + 100,
    type: "chat.delta",
    payload: {
      channel: "anna",
      senderName: "ANNA",
      textDelta: "",
    },
  });
  expect(app.layout("id:chat-streaming-indicator")).not.toBeNull();
  // MUST NOT leak Turn 1's 3 tools under the fresh spinner!
  expect(app.layout("id:chat-streaming-tool-ticker")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-iso-t1-a")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-iso-t1-b")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-iso-t1-c")).toBeNull();
  expect(app.texts().join("\n")).not.toContain("stale_lingering_tool");

  // --- Turn 2 Phase B: Turn 2 activity arrives, still 0 tools -> ticker stays hidden ---
  await app.host.send("anna.event", {
    seqId: ++seq,
    transient: true,
    ts: now + 120,
    type: "chat.activity",
    payload: {
      turn: {
        turnId: "turn-iso-2",
        scope: ANNA_SCOPE,
        cli: "claude",
        startedAt: now + 120,
        endedAt: null,
        status: "running",
        stepCount: 0,
        toolCallCount: 0,
        durationMs: null,
      },
    },
  });
  expect(app.layout("id:chat-streaming-tool-ticker")).toBeNull();

  // Turn 2 triggers its first real tool -> ONLY Turn 2's tool appears (no 4/4 from Turn 1)
  await app.host.send("anna.event", {
    seqId: ++seq,
    transient: true,
    ts: now + 140,
    type: "chat.trace",
    payload: {
      scope: ANNA_SCOPE,
      item: {
        id: "iso-t2-a",
        turnId: "turn-iso-2",
        ts: now + 140,
        kind: "tool",
        toolName: "read_file",
        title: "read_file",
        status: "in_progress",
      },
    },
  });
  expect(app.layout("id:chat-streaming-tool-ticker")).not.toBeNull();
  expect(app.layout("id:chat-streaming-tool-iso-t2-a")).not.toBeNull();
  expect(app.layout("id:chat-streaming-tool-iso-t1-a")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker-pos")).toBeNull(); // single tool => no "1/4" badge

  // --- Reconnect / full snapshot hydrate while Turn 2 was running ---
  await app.host.send("anna.snapshot", {
    projects: [],
    systemState: { breakerActive: false },
  });
  // Stale streaming & running turn from prior socket session are cleared cleanly
  expect(app.layout("id:chat-streaming-indicator")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker")).toBeNull();

  // --- Turn 3 after reconnect: fresh spinner has empty tools until Turn 3 emits its own tool ---
  await app.host.send("anna.event", {
    seqId: ++seq,
    transient: true,
    ts: now + 300,
    type: "chat.activity",
    payload: {
      turn: {
        turnId: "turn-iso-3",
        scope: ANNA_SCOPE,
        cli: "claude",
        startedAt: now + 300,
        endedAt: null,
        status: "running",
        stepCount: 0,
        toolCallCount: 0,
        durationMs: null,
      },
    },
  });
  expect(app.layout("id:chat-streaming-indicator")).not.toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker")).toBeNull();

  await app.host.send("anna.event", {
    seqId: ++seq,
    transient: true,
    ts: now + 320,
    type: "chat.trace",
    payload: {
      scope: ANNA_SCOPE,
      item: {
        id: "iso-t3-a",
        turnId: "turn-iso-3",
        ts: now + 320,
        kind: "tool",
        toolName: "edit_file",
        title: "edit_file",
        status: "ok",
        durationMs: 25,
      },
    },
  });
  expect(app.layout("id:chat-streaming-tool-ticker")).not.toBeNull();
  expect(app.layout("id:chat-streaming-tool-iso-t3-a")).not.toBeNull();
  expect(app.layout("id:chat-streaming-tool-iso-t2-a")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker-pos")).toBeNull();
});
