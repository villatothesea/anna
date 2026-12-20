import { expect, open, test } from "nsh/test";
import { shouldPlayConversationRunningAnimation } from "../client/annaClient";
import type { AgentTurnSummary, SubAgent } from "../client/types";
import {
  isProjectAttentionActive,
  reconcileProjectOpenOverrides,
  resolveProjectExpandedState,
} from "./LeftSidebar";

let seqCounter = 98000;
async function emitDemoEvent(
  app: Awaited<ReturnType<typeof open>>,
  type: string,
  payload: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) {
  await app.host.send("anna.event", {
    seqId: ++seqCounter,
    transient: type === "chat.activity" || type === "chat.trace" || type === "chat.delta",
    ts: Date.now(),
    type,
    ...extra,
    payload,
  });
}

function mkAgent(id: string, opts: Partial<SubAgent> = {}): SubAgent {
  return {
    id,
    code: id.toUpperCase(),
    status: "waiting",
    merged: false,
    isolationMode: "worktree",
    verifyPassed: null,
    ...opts,
  } as unknown as SubAgent;
}

function mkTurn(overrides: Partial<AgentTurnSummary> = {}): AgentTurnSummary {
  return {
    turnId: "turn-gate-1",
    scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
    cli: "claude",
    startedAt: Date.now() - 1000,
    endedAt: null,
    status: "running",
    stepCount: 0,
    toolCallCount: 0,
    durationMs: null,
    stopReason: null,
    exitCode: null,
    processAlive: true,
    ...overrides,
  };
}

// =========================================================================
// Requirement 1: Real termination signal (end_turn / exitCode=0 / processAlive)
// =========================================================================

test("shouldPlayConversationRunningAnimation: strictly gates on real end_turn / exitCode / processAlive signals", () => {
  // 1. Truly active running turn plays animation
  expect(
    shouldPlayConversationRunningAnimation({
      streamState: { isStreaming: true, turnId: "t1" },
      runningTurn: mkTurn({ turnId: "t1" }),
    }),
  ).toBe(true);

  // 2. stopReason === "end_turn" IMMEDIATELY stops animation even if status was stale "running"
  const endTurnSummary = mkTurn({ turnId: "t1", status: "running", stopReason: "end_turn" });
  expect(
    shouldPlayConversationRunningAnimation({
      streamState: { isStreaming: true, turnId: "t1" },
      runningTurn: endTurnSummary,
      turnSummaries: { t1: endTurnSummary },
    }),
  ).toBe(false);

  // 3. exitCode === 0 IMMEDIATELY stops animation even if status was stale "running"
  const exitZeroSummary = mkTurn({ turnId: "t2", status: "running", exitCode: 0 });
  expect(
    shouldPlayConversationRunningAnimation({
      streamState: { isStreaming: true, turnId: "t2" },
      runningTurn: exitZeroSummary,
      turnSummaries: { t2: exitZeroSummary },
    }),
  ).toBe(false);

  // 4. processAlive === false IMMEDIATELY stops animation
  const deadProcSummary = mkTurn({ turnId: "t3", status: "running", processAlive: false });
  expect(
    shouldPlayConversationRunningAnimation({
      streamState: { isStreaming: true, turnId: "t3" },
      runningTurn: deadProcSummary,
      turnSummaries: { t3: deadProcSummary },
    }),
  ).toBe(false);

  // 5. Ended turnId in endedTurnIds blocks stale local isStreaming
  expect(
    shouldPlayConversationRunningAnimation({
      streamState: { isStreaming: true, turnId: "t4" },
      runningTurn: null,
      endedTurnIds: new Set(["t4"]),
    }),
  ).toBe(false);
});

test("Headless UI E2E: end_turn / exitCode=0 immediately stops thinking & spinner animations and blocks late chat.delta resurrection", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { handlers: { "anna.rpc": () => ({ ok: true }) } },
  });

  const startedAt = Date.now();
  // Start ANNA turn -> wordmark spins & chat streaming indicator renders
  await emitDemoEvent(app, "chat.activity", {
    turn: {
      turnId: "turn-real-gate-1",
      scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
      cli: "antigravity",
      startedAt,
      endedAt: null,
      status: "running",
      stepCount: 0,
      toolCallCount: 0,
      durationMs: null,
      stopReason: null,
      exitCode: null,
      processAlive: true,
    },
  });
  expect(app.accessibility("id:sidebar-anna-wordmark")?.value).toBe("spinning");
  expect(app.layout("id:chat-streaming-indicator")).not.toBeNull();

  // Receive real termination signal (stopReason="end_turn", exitCode=0, processAlive=false)
  // — even if status were stale "running", UI MUST stop animating immediately!
  await emitDemoEvent(app, "chat.activity", {
    turn: {
      turnId: "turn-real-gate-1",
      scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
      cli: "antigravity",
      startedAt,
      endedAt: null,
      status: "running",
      stepCount: 1,
      toolCallCount: 0,
      durationMs: null,
      stopReason: "end_turn",
      exitCode: 0,
      processAlive: false,
    },
  });
  expect(app.accessibility("id:sidebar-anna-wordmark")?.value).toBe("idle");
  expect(app.layout("id:chat-streaming-indicator")).toBeNull();

  // Late / out-of-order chat.delta for the already-ended turnId MUST NOT resurrect animation
  await emitDemoEvent(app, "chat.delta", {
    channel: "anna",
    turnId: "turn-real-gate-1",
    senderName: "ANNA",
    textDelta: "late trailing chunk",
  });
  expect(app.accessibility("id:sidebar-anna-wordmark")?.value).toBe("idle");
  expect(app.layout("id:chat-streaming-indicator")).toBeNull();

  // Sub-agent turn ending with exitCode=0 immediately stops its LeftSidebar spinner
  await emitDemoEvent(app, "chat.activity", {
    turn: {
      turnId: "turn-sub-exit0-1",
      scope: { kind: "subagent", id: "d-1", name: "DESIGNER-1", projectId: "proj-app-core" },
      cli: "claude",
      startedAt: Date.now(),
      endedAt: null,
      status: "running",
      stepCount: 0,
      toolCallCount: 0,
      durationMs: null,
      processAlive: true,
    },
  });
  expect(app.layout("id:subagent-spinner-d-1")).not.toBeNull();

  await emitDemoEvent(app, "chat.activity", {
    turn: {
      turnId: "turn-sub-exit0-1",
      scope: { kind: "subagent", id: "d-1", name: "DESIGNER-1", projectId: "proj-app-core" },
      cli: "claude",
      startedAt: Date.now() - 500,
      endedAt: Date.now(),
      status: "ok",
      stepCount: 1,
      toolCallCount: 0,
      durationMs: 500,
      stopReason: "end_turn",
      exitCode: 0,
      processAlive: false,
    },
  });
  expect(app.layout("id:subagent-spinner-d-1")).toBeNull();
});

// =========================================================================
// Requirement 2: Left Sidebar all-idle/standby project auto-collapse
// =========================================================================

test("LeftSidebar idle-project collapse pure logic: classifies all-standby vs active and respects overrides", () => {
  const runningIds = new Set<string>();
  const isActive = (a: SubAgent) => runningIds.has(a.id);

  // 0 agents -> idle (collapsed)
  expect(
    isProjectAttentionActive({
      visibleAgents: [],
      allAgents: [],
      isSubAgentActive: isActive,
      pendingCount: 0,
    }),
  ).toBe(false);

  // 3 standby waiting workers (DuckCommander scenario) -> idle (collapsed)
  const threeStandby = [mkAgent("w1"), mkAgent("w2"), mkAgent("w3")];
  expect(
    isProjectAttentionActive({
      visibleAgents: threeStandby,
      allAgents: threeStandby,
      isSubAgentActive: isActive,
      pendingCount: 0,
    }),
  ).toBe(false);

  // Companion (waiting) + waiting workers -> idle (collapsed)
  const standbyWithComp = [mkAgent("c1", { agentRole: "companion" }), mkAgent("w1")];
  expect(
    isProjectAttentionActive({
      visibleAgents: standbyWithComp,
      allAgents: standbyWithComp,
      isSubAgentActive: isActive,
      pendingCount: 0,
    }),
  ).toBe(false);

  // Any running / review / failed / queued agent OR pending decision -> attention-active (expanded)
  runningIds.add("w2");
  expect(
    isProjectAttentionActive({
      visibleAgents: threeStandby,
      allAgents: threeStandby,
      isSubAgentActive: isActive,
      pendingCount: 0,
    }),
  ).toBe(true);
  runningIds.clear();

  const withReview = [mkAgent("w1"), mkAgent("w2", { status: "review" })];
  expect(
    isProjectAttentionActive({
      visibleAgents: withReview,
      allAgents: withReview,
      isSubAgentActive: isActive,
      pendingCount: 0,
    }),
  ).toBe(true);

  const withFailed = [mkAgent("w1"), mkAgent("w2", { status: "failed" })];
  expect(
    isProjectAttentionActive({
      visibleAgents: withFailed,
      allAgents: withFailed,
      isSubAgentActive: isActive,
      pendingCount: 0,
    }),
  ).toBe(true);

  expect(
    isProjectAttentionActive({
      visibleAgents: threeStandby,
      allAgents: threeStandby,
      isSubAgentActive: isActive,
      pendingCount: 1,
    }),
  ).toBe(true);

  // Expansion resolution: manual override wins, else attention-active or viewing agent
  expect(
    resolveProjectExpandedState({ override: undefined, isAttentionActive: false, isViewingProjectAgent: false }),
  ).toBe(false);
  expect(
    resolveProjectExpandedState({ override: undefined, isAttentionActive: true, isViewingProjectAgent: false }),
  ).toBe(true);
  expect(
    resolveProjectExpandedState({ override: undefined, isAttentionActive: false, isViewingProjectAgent: true }),
  ).toBe(true);
  expect(
    resolveProjectExpandedState({ override: true, isAttentionActive: false, isViewingProjectAgent: false }),
  ).toBe(true);
  expect(
    resolveProjectExpandedState({ override: false, isAttentionActive: true, isViewingProjectAgent: true }),
  ).toBe(false);

  // Reconcile overrides: false -> true clears stale manual collapse, preserves manual open lock
  const reconciled = reconcileProjectOpenOverrides({
    overrides: { p1: false, p2: true, p3: false },
    prevActiveById: new Map([
      ["p1", false],
      ["p2", false],
      ["p3", true],
    ]),
    nextActiveById: new Map([
      ["p1", true],
      ["p2", true],
      ["p3", true],
    ]),
  });
  expect(reconciled).toEqual({ p2: true, p3: false });
});

test("Headless UI E2E: LeftSidebar auto-collapses all-standby project, auto-expands on active work, auto-collapses back, and honors manual clicks", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 1100,
    platform: "windows",
    host: { handlers: { "anna.rpc": () => ({ ok: true }) } },
  });

  // 1. Create "DuckCommander" with 3 standby waiting workers -> MUST default to COLLAPSED!
  await emitDemoEvent(app, "project.created", {
    project: {
      id: "proj-duck",
      name: "DuckCommander",
      rootPath: "E:/Projects/DuckCommander",
      botKind: "dev",
      subAgents: [
        { id: "duck-w1", projectId: "proj-duck", code: "DUCK-FE", status: "waiting", branch: "wt/fe" },
        { id: "duck-w2", projectId: "proj-duck", code: "DUCK-BE", status: "waiting", branch: "wt/be" },
        { id: "duck-w3", projectId: "proj-duck", code: "DUCK-QA", status: "waiting", branch: "wt/qa" },
      ],
    },
  });

  // Header row (name, count badge '3', '+' add button, collapse button) is visible; body is COLLAPSED!
  expect(app.layout("id:sidebar-project-group-proj-duck")).not.toBeNull();
  expect(app.layout("id:sidebar-project-collapse-proj-duck")).not.toBeNull();
  expect(app.layout("id:sidebar-project-add-agent-proj-duck")).not.toBeNull();
  expect(app.layout("id:sidebar-project-agent-count-proj-duck")).not.toBeNull();
  expect(app.count("id:sidebar-project-collapse-proj-duck >> text:3")).toBe(1);
  expect(app.layout("id:sidebar-project-body-proj-duck")).toBeNull();

  // 2. Active project (proj-app-core with running/review workers) stays EXPANDED by default
  expect(app.layout("id:sidebar-project-body-proj-app-core")).not.toBeNull();

  // 3. One DuckCommander worker becomes running -> project AUTO-EXPANDS
  await emitDemoEvent(
    app,
    "subagent.updated",
    {
      subAgent: { id: "duck-w1", projectId: "proj-duck", code: "DUCK-FE", status: "running", branch: "wt/fe" },
    },
    { projectId: "proj-duck", subAgentId: "duck-w1" },
  );
  expect(app.layout("id:sidebar-project-body-proj-duck")).not.toBeNull();
  expect(app.layout("id:subagent-duck-w1")).not.toBeNull();

  // 4. That worker returns to standby while user is on ANNA global chat -> project AUTO-COLLAPSES
  await emitDemoEvent(
    app,
    "subagent.updated",
    {
      subAgent: { id: "duck-w1", projectId: "proj-duck", code: "DUCK-FE", status: "waiting", branch: "wt/fe" },
    },
    { projectId: "proj-duck", subAgentId: "duck-w1" },
  );
  expect(app.layout("id:sidebar-project-body-proj-duck")).toBeNull();

  // 5. Worker enters review -> AUTO-EXPANDS; user opens that worker to inspect it, then it returns to waiting:
  //    stays open while viewing, then AUTO-COLLAPSES once user returns to ANNA!
  await emitDemoEvent(
    app,
    "subagent.updated",
    {
      subAgent: { id: "duck-w2", projectId: "proj-duck", code: "DUCK-BE", status: "review", branch: "wt/be" },
    },
    { projectId: "proj-duck", subAgentId: "duck-w2" },
  );
  expect(app.layout("id:sidebar-project-body-proj-duck")).not.toBeNull();
  await app.press("id:subagent-duck-w2");
  await emitDemoEvent(
    app,
    "subagent.updated",
    {
      subAgent: { id: "duck-w2", projectId: "proj-duck", code: "DUCK-BE", status: "waiting", branch: "wt/be" },
    },
    { projectId: "proj-duck", subAgentId: "duck-w2" },
  );
  // Still open because user is actively viewing duck-w2
  expect(app.layout("id:sidebar-project-body-proj-duck")).not.toBeNull();
  // Return to global ANNA -> no longer viewing duck-w2 -> auto-collapses!
  await app.press("id:bot-global-anna");
  expect(app.layout("id:sidebar-project-body-proj-duck")).toBeNull();

  // 6. Manual click on collapsed all-standby project -> immediately EXPANDS and stays open!
  await app.press("id:sidebar-project-collapse-proj-duck");
  expect(app.layout("id:sidebar-project-body-proj-duck")).not.toBeNull();
  expect(app.layout("id:subagent-duck-w1")).not.toBeNull();

  // Even if a worker runs and finishes later, user's manual open lock is respected (stays open)
  await emitDemoEvent(
    app,
    "subagent.updated",
    {
      subAgent: { id: "duck-w3", projectId: "proj-duck", code: "DUCK-QA", status: "running", branch: "wt/qa" },
    },
    { projectId: "proj-duck", subAgentId: "duck-w3" },
  );
  await emitDemoEvent(
    app,
    "subagent.updated",
    {
      subAgent: { id: "duck-w3", projectId: "proj-duck", code: "DUCK-QA", status: "waiting", branch: "wt/qa" },
    },
    { projectId: "proj-duck", subAgentId: "duck-w3" },
  );
  expect(app.layout("id:sidebar-project-body-proj-duck")).not.toBeNull();

  // Manual click again -> immediately COLLAPSES!
  await app.press("id:sidebar-project-collapse-proj-duck");
  expect(app.layout("id:sidebar-project-body-proj-duck")).toBeNull();

  // Later, a new failure arrives on the manually-collapsed standby project -> AUTO-EXPANDS!
  await emitDemoEvent(
    app,
    "subagent.updated",
    {
      subAgent: { id: "duck-w3", projectId: "proj-duck", code: "DUCK-QA", status: "failed", branch: "wt/qa" },
    },
    { projectId: "proj-duck", subAgentId: "duck-w3" },
  );
  expect(app.layout("id:sidebar-project-body-proj-duck")).not.toBeNull();
});
