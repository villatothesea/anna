import { expect, open, test } from "nsh/test";
import type { BotGroup, Project } from "../client/types";
import { en, zh } from "../i18n";
import {
  buildProjectReorderPatch,
  buildRunningStartedAtByAgentId,
  computeCardDisplacements,
  computeDragDropTarget,
  DRAG_SHIFT_TRANSITION,
  DRAG_THRESHOLD_PX,
  exceedsDragThreshold,
  partitionProjectsByGroups,
  SIDEBAR_CARD_GAP,
  sortProjectsForDisplay,
  UNGROUPED_SECTION_ID,
} from "./sidebarGroupsAndDrag";

function mkProject(
  id: string,
  opts: {
    groupId?: string;
    sortOrder?: number;
    pinned?: boolean;
    pinnedAt?: number | null;
    running?: boolean;
  } = {},
): Project {
  return {
    id,
    name: id,
    handle: id,
    path: `/tmp/${id}`,
    botKind: "dev",
    groupId: opts.groupId ?? "",
    sortOrder: opts.sortOrder,
    pinned: opts.pinned ?? false,
    pinnedAt: opts.pinnedAt ?? null,
    agents: opts.running ? [{ id: `ag-${id}`, status: "running" }] : [],
  } as unknown as Project;
}

function mkGroup(id: string, name: string, sortOrder = 0, collapsed = false): BotGroup {
  return { id, name, kind: "dev", sortOrder, collapsed };
}

const defaultSortOpts = {
  isBusyOrActive: (p: Project) => p.agents.length > 0,
  runningSubAgentCount: (p: Project) => p.agents.length,
  pendingCount: () => 0,
};

test("partitionProjectsByGroups respects user groups, pins running projects to top, and honors explicit sortOrder among non-running projects", () => {
  const g1 = mkGroup("grp-core", "Core Infra", 0);
  const g2 = mkGroup("grp-lab", "Experiments", 1);

  const projects = [
    mkProject("p-idle-2", { groupId: "grp-core", sortOrder: 3, running: false }),
    mkProject("p-run", { groupId: "grp-core", sortOrder: 2, running: true }),
    mkProject("p-idle-1", { groupId: "grp-core", sortOrder: 1, running: false }),
    mkProject("p-orphan", { groupId: "grp-deleted" }),
    mkProject("p-free", { groupId: "" }),
  ];

  const part = partitionProjectsByGroups(projects, [g2, g1], defaultSortOpts);

  // Groups ordered by sortOrder
  expect(part.groups.map((g) => g.group.id)).toEqual(["grp-core", "grp-lab"]);
  // Tier 1: running project pinned first; Tier 2: non-running projects strictly preserve explicit sortOrder (1 before 3)
  expect(part.groups[0].projects.map((p) => p.id)).toEqual(["p-run", "p-idle-1", "p-idle-2"]);
  // Empty custom group is preserved
  expect(part.groups[1].projects).toEqual([]);
  // Orphaned groupId safely falls back to ungrouped
  expect(part.ungrouped.map((p) => p.id)).toEqual(["p-orphan", "p-free"]);
});

test("sortProjectsForDisplay pins running projects by earliest start timestamp ascending and keeps deterministic fallback", () => {
  const mkWithAgents = (
    id: string,
    opts: {
      sortOrder?: number;
      pinned?: boolean;
      pinnedAt?: number | null;
      agents?: Array<{ id: string; status: string; createdAt?: number; updatedAt?: number; archived?: boolean }>;
    },
  ) => ({
    id,
    name: id,
    sortOrder: opts.sortOrder,
    pinned: opts.pinned ?? false,
    pinnedAt: opts.pinnedAt ?? null,
    agents: opts.agents ?? [],
  });

  const runningStartedAtByAgentId = buildRunningStartedAtByAgentId({
    runningTurns: [
      { scope: { kind: "subagent", id: "ag-late" }, status: "running", startedAt: 5000, endedAt: null },
      { scope: { kind: "subagent", id: "ag-early" }, status: "running", startedAt: 1000, endedAt: null },
      // Ended turn must be ignored
      { scope: { kind: "subagent", id: "ag-late" }, status: "running", startedAt: 100, endedAt: 200 },
    ],
    taskCards: [
      { subAgentId: "ag-mid", status: "running", createdAt: 3000 },
      // Must not override earlier live runningTurn
      { subAgentId: "ag-late", status: "running", createdAt: 2000 },
    ],
  });

  const input = [
    mkWithAgents("idle-2", { sortOrder: 2 }),
    mkWithAgents("run-late", { sortOrder: 1, agents: [{ id: "ag-late", status: "running", createdAt: 900 }] }),
    mkWithAgents("run-no-ts-b", { sortOrder: 5, agents: [{ id: "ag-no-b", status: "running" }] }),
    mkWithAgents("idle-1", { sortOrder: 1 }),
    mkWithAgents("run-mid", { sortOrder: 4, agents: [{ id: "ag-mid", status: "running" }] }),
    mkWithAgents("run-early", {
      sortOrder: 3,
      agents: [
        { id: "ag-early-2", status: "running", createdAt: 4000 },
        { id: "ag-early", status: "running", createdAt: 6000 },
      ],
    }),
    mkWithAgents("run-no-ts-a", { sortOrder: 2, agents: [{ id: "ag-no-a", status: "running" }] }),
    // Archived running agent must NOT promote project to Tier 1
    mkWithAgents("idle-archived-run", {
      sortOrder: 3,
      agents: [{ id: "ag-arch", status: "running", archived: true, createdAt: 50 }],
    }),
  ];

  const sorted = sortProjectsForDisplay(input, {
    isSubAgentActive: (a) => a.status === "running",
    runningStartedAtByAgentId,
  });

  // Tier 1 (running): run-early (1000) -> run-mid (3000) -> run-late (5000) -> missing-ts fallback by sortOrder (2 then 5)
  // Tier 2 (non-running): preserved manual sortOrder (1 -> 2 -> 3)
  expect(sorted.map((p) => p.id)).toEqual([
    "run-early",
    "run-mid",
    "run-late",
    "run-no-ts-a",
    "run-no-ts-b",
    "idle-1",
    "idle-2",
    "idle-archived-run",
  ]);
  // Input array is never mutated
  expect(input[0]!.id).toBe("idle-2");
});

test("drag threshold and smooth sibling displacement math for intra-group, cross-group, and empty-group drags", () => {
  expect(DRAG_THRESHOLD_PX).toBe(5);
  expect(exceedsDragThreshold(3, 3)).toBe(false); // hypot ≈ 4.24 < 5
  expect(exceedsDragThreshold(3, 4)).toBe(true); // hypot = 5 >= 5
  expect(DRAG_SHIFT_TRANSITION.transitionDuration).toBeGreaterThanOrEqual(180);
  expect(DRAG_SHIFT_TRANSITION.transitionDuration).toBeLessThanOrEqual(240);

  const sectionProjectIds = {
    "grp-a": ["p1", "p2", "p3"],
    "grp-b": ["p4", "p5"],
    "grp-empty": [],
  };
  const slotPitch = 38 + SIDEBAR_CARD_GAP; // 46px

  // 1. Intra-group drag down: p1 (index 0) -> index 2
  const downPlan = computeCardDisplacements({
    draggingProjectId: "p1",
    sourceGroupId: "grp-a",
    targetGroupId: "grp-a",
    targetIndex: 2,
    slotPitch,
    sectionProjectIds,
  });
  expect(downPlan.displacements["p2"]).toBe(-slotPitch);
  expect(downPlan.displacements["p3"]).toBe(-slotPitch);
  expect(downPlan.displacements["p1"]).toBe(2 * slotPitch);

  // 2. Intra-group drag up: p3 (index 2) -> index 0
  const upPlan = computeCardDisplacements({
    draggingProjectId: "p3",
    sourceGroupId: "grp-a",
    targetGroupId: "grp-a",
    targetIndex: 0,
    slotPitch,
    sectionProjectIds,
  });
  expect(upPlan.displacements["p1"]).toBe(slotPitch);
  expect(upPlan.displacements["p2"]).toBe(slotPitch);
  expect(upPlan.displacements["p3"]).toBe(-2 * slotPitch);

  // 3. Cross-group drag: p1 from grp-a into grp-b at index 1 (between p4 and p5)
  const crossPlan = computeCardDisplacements({
    draggingProjectId: "p1",
    sourceGroupId: "grp-a",
    targetGroupId: "grp-b",
    targetIndex: 1,
    slotPitch,
    sectionProjectIds,
  });
  expect(crossPlan.displacements["p2"]).toBe(-slotPitch);
  expect(crossPlan.displacements["p3"]).toBe(-slotPitch);
  expect(crossPlan.displacements["p4"]).toBeUndefined();
  expect(crossPlan.displacements["p5"]).toBe(slotPitch);
  expect(crossPlan.crossGroupTargetPadding["grp-b"]).toBe(slotPitch);

  // 4. Hit-test over empty group resolves targetGroupId="grp-empty", targetIndex=0
  const emptyHit = computeDragDropTarget({
    draggingProjectId: "p1",
    sourceGroupId: "grp-a",
    cursorY: 320,
    groupOrder: ["grp-a", "grp-b", "grp-empty"],
    groupZones: {
      "grp-a": { x: 8, y: 80, width: 220, height: 140, collapsed: false },
      "grp-b": { x: 8, y: 228, width: 220, height: 70, collapsed: false },
      "grp-empty": { x: 8, y: 306, width: 220, height: 48, collapsed: false },
    },
    cardRects: {
      p1: { x: 8, y: 100, width: 220, height: 38, groupId: "grp-a" },
      p2: { x: 8, y: 146, width: 220, height: 38, groupId: "grp-a" },
      p3: { x: 8, y: 192, width: 220, height: 38, groupId: "grp-a" },
      p4: { x: 8, y: 248, width: 220, height: 38, groupId: "grp-b" },
    },
    sectionProjectIds,
  });
  expect(emptyHit).toEqual({ targetGroupId: "grp-empty", targetIndex: 0 });
});

test("buildProjectReorderPatch generates atomic cross-group and intra-group sortOrder updates", () => {
  const sectionProjectIds = {
    "grp-a": ["p1", "p2", "p3"],
    [UNGROUPED_SECTION_ID]: ["p4"],
  };

  // No-op when dropped back onto original slot
  expect(
    buildProjectReorderPatch({
      draggingProjectId: "p2",
      sourceGroupId: "grp-a",
      targetGroupId: "grp-a",
      targetIndex: 1,
      sectionProjectIds,
    }),
  ).toEqual([]);

  // Intra-group reorder: move p3 to index 0
  expect(
    buildProjectReorderPatch({
      draggingProjectId: "p3",
      sourceGroupId: "grp-a",
      targetGroupId: "grp-a",
      targetIndex: 0,
      sectionProjectIds,
    }),
  ).toEqual([
    { projectId: "p3", groupId: "grp-a", sortOrder: 1 },
    { projectId: "p1", groupId: "grp-a", sortOrder: 2 },
    { projectId: "p2", groupId: "grp-a", sortOrder: 3 },
  ]);

  // Cross-group move: move p1 out of grp-a into ungrouped (groupId: null) at index 1
  expect(
    buildProjectReorderPatch({
      draggingProjectId: "p1",
      sourceGroupId: "grp-a",
      targetGroupId: UNGROUPED_SECTION_ID,
      targetIndex: 1,
      sectionProjectIds,
    }),
  ).toEqual([
    { projectId: "p2", groupId: "grp-a", sortOrder: 1 },
    { projectId: "p3", groupId: "grp-a", sortOrder: 2 },
    { projectId: "p4", groupId: null, sortOrder: 1 },
    { projectId: "p1", groupId: null, sortOrder: 2 },
  ]);
});

test("UI E2E: LeftSidebar flat project list omits group headers while preserving drag ghost and reorder", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // 1. Flat project list: no redundant `项目` heading or group headers rendered, all active projects listed flat
  expect(app.layout("id:sidebar-projects-flat-header")).toBeNull();
  expect(app.layout("id:sidebar-projects-heading-text")).toBeNull();
  expect(app.layout("id:sidebar-ungrouped-header")).toBeNull();
  expect(app.layout("id:sidebar-new-group-btn")).toBeNull();
  expect(app.layout("id:sidebar-project-group-proj-app-core")).not.toBeNull();
  expect(app.layout("id:sidebar-project-group-proj-api-service")).not.toBeNull();

  // 2. Dragging an expanded project card vertically shows collapsed-state Drag Ghost & collapses source body
  const firstBox = app.layout("id:sidebar-project-collapse-proj-app-core");
  const secondBox = app.layout("id:sidebar-project-collapse-proj-api-service");
  expect(firstBox).not.toBeNull();
  expect(secondBox).not.toBeNull();
  const dy = Math.round(
    (secondBox!.y + secondBox!.height / 2) -
      (firstBox!.y + firstBox!.height / 2),
  );
  await app.dragAndHold("id:sidebar-project-collapse-proj-app-core", { y: dy }, { hold: 20 });
  await app.wait(40);
  expect(app.layout("id:sidebar-drag-ghost")).not.toBeNull();
  expect(app.layout("id:sidebar-project-body-proj-app-core")).toBeNull();
  await app.drop();
  await app.wait(40);
  expect(app.layout("id:sidebar-drag-ghost")).toBeNull();
  expect(app.layout("id:sidebar-project-body-proj-app-core")).not.toBeNull();

  // 3. Project cards align strictly to ANNA Logo / TALK TO ME. vertical content axis (while ANNA highlight box expands outward left)
  const annaWordmarkBox = app.layout("id:sidebar-anna-wordmark")!;
  const firstProjCardBox = app.layout("id:sidebar-project-group-proj-app-core")!;
  expect(Math.abs(firstProjCardBox.x - annaWordmarkBox.x)).toBeLessThanOrEqual(1);
});

test("UI E2E: LeftSidebar Agent context menu Copy Agent ID & bypassOrchestrator direct-chat toggle + badge", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // 1. Right-click sub-agent card -> Copy Agent ID -> shows inline '已复制 ID' confirmation
  expect(app.layout("id:subagent-d-1")).not.toBeNull();
  expect(app.layout("id:sidebar-agent-direct-badge-d-1")).toBeNull();
  await app.rightClick("id:subagent-d-1");
  const menuBox = app.layout("id:anna-context-menu");
  expect(menuBox).not.toBeNull();
  // Menu is wide enough that the longest label is not clipped.
  const longestLabel = app.layout("text:切换为直连（直接对话）");
  expect(longestLabel).not.toBeNull();
  expect(longestLabel!.x + longestLabel!.width).toBeLessThanOrEqual(menuBox!.x + menuBox!.width);
  expect(app.layout("id:agent-menu-copy-id-d-1")).not.toBeNull();
  expect(app.texts()).toContain("复制 Agent ID");
  expect(app.texts()).toContain("切换为直连（直接对话）");
  await app.press("id:agent-menu-copy-id-d-1");
  expect(app.layout("id:sidebar-agent-copied-d-1")).not.toBeNull();
  expect(app.texts()).toContain("已复制 ID");

  // 2. Right-click sub-agent card -> toggle bypassOrchestrator ON -> unified card visual with '直连' badge (no '搭档')
  await app.rightClick("id:subagent-d-1");
  await app.press("id:agent-menu-bypass-orchestrator-d-1");
  expect(app.layout("id:sidebar-agent-direct-badge-d-1")).not.toBeNull();
  expect(app.layout("id:sidebar-agent-companion-badge-d-1")).toBeNull();
  expect(app.layout("id:sidebar-agent-companion-mark-d-1")).toBeNull();
  expect(app.texts()).toContain("直连");
  expect(app.texts()).not.toContain("搭档");

  // 3. Right-click sub-agent card again -> shows '切换为通过主控（由 ANNA 编排）' -> clicking turns direct mode OFF
  await app.rightClick("id:subagent-d-1");
  const orchestratorLabel = app.layout("text:切换为通过主控（由 ANNA 编排）");
  expect(orchestratorLabel).not.toBeNull();
  expect(orchestratorLabel!.x + orchestratorLabel!.width).toBeLessThanOrEqual(
    app.layout("id:anna-context-menu")!.x + app.layout("id:anna-context-menu")!.width,
  );
  await app.press("id:agent-menu-bypass-orchestrator-d-1");
  expect(app.layout("id:sidebar-agent-direct-badge-d-1")).toBeNull();
  expect(app.layout("id:sidebar-agent-companion-badge-d-1")).toBeNull();
});

test("UI E2E: LeftSidebar unifies all Agent visuals (no companion badge/icon/font split) while preserving priority tiers and standby fold", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 1200,
    platform: "windows",
  });

  const spawn = async (seqId: number, subAgent: Record<string, unknown>) =>
    app.host.send("anna.event", {
      seqId,
      type: "subagent.spawned",
      payload: { subAgent: { projectId: "proj-app-core", branch: "main", ...subAgent } },
    });

  // Legacy agentRole='companion' (without bypassOrchestrator), running direct agent, waiting direct agent,
  // plus two extra standby agents (demo already has idle WORKER-1 → 3 standby in total).
  await spawn(9911, { id: "sa-writer", code: "WRITER", taskTitle: "写作助手", status: "waiting", agentRole: "companion" });
  await spawn(9912, { id: "sa-music", code: "MUSIC-AGENT", taskTitle: "音乐", status: "waiting", bypassOrchestrator: true });
  await spawn(9915, { id: "sa-direct-run", code: "DIRECT-RUN", taskTitle: "直连运行", status: "running", bypassOrchestrator: true, agentRole: "companion" });
  await spawn(9913, { id: "sa-idle-a", code: "IDLE-A", taskTitle: "idle a", status: "waiting" });
  await spawn(9914, { id: "sa-idle-b", code: "IDLE-B", taskTitle: "idle b", status: "waiting" });

  const y = (id: string) => app.layout(`id:subagent-${id}`)!.y;

  // C-302: Zero '搭档' / 'Companion' badges or chat marks anywhere; every Agent renders the unified card visual.
  expect(app.texts()).not.toContain("搭档");
  expect(app.texts()).not.toContain("Companion");
  expect(app.layout("id:sidebar-agent-companion-badge-sa-writer")).toBeNull();
  expect(app.layout("id:sidebar-agent-companion-badge-sa-music")).toBeNull();
  expect(app.layout("id:sidebar-agent-companion-mark-sa-writer")).toBeNull();
  expect(app.layout("id:sidebar-agent-companion-mark-sa-music")).toBeNull();

  // Direct badge follows `bypassOrchestrator` only (not legacy `agentRole`).
  expect(app.layout("id:sidebar-agent-direct-badge-sa-writer")).toBeNull();
  expect(app.layout("id:sidebar-agent-direct-badge-sa-music")).not.toBeNull();
  expect(app.layout("id:sidebar-agent-direct-badge-sa-direct-run")).not.toBeNull();

  // Toggling a legacy agentRole='companion' + bypassOrchestrator=true agent back to Orchestrator removes its '直连' badge
  await app.rightClick("id:subagent-sa-direct-run");
  expect(app.texts()).toContain("切换为通过主控（由 ANNA 编排）");
  await app.press("id:agent-menu-bypass-orchestrator-sa-direct-run");
  expect(app.layout("id:sidebar-agent-direct-badge-sa-direct-run")).toBeNull();
  expect(app.layout("id:sidebar-agent-companion-badge-sa-direct-run")).toBeNull();
  // Toggle it back ON so subsequent assertions keep sa-direct-run in direct mode
  await app.rightClick("id:subagent-sa-direct-run");
  expect(app.texts()).toContain("切换为直连（直接对话）");
  await app.press("id:agent-menu-bypass-orchestrator-sa-direct-run");
  expect(app.layout("id:sidebar-agent-direct-badge-sa-direct-run")).not.toBeNull();

  // Unified status pills & active model rows: waiting agents show status pill + compact single row;
  // running direct agents show the exact same model row and typography as orchestrated running agents.
  expect(app.layout("id:sidebar-agent-status-sa-writer")).not.toBeNull();
  expect(app.layout("id:sidebar-agent-status-sa-music")).not.toBeNull();
  expect(app.layout("id:sidebar-agent-model-row-sa-writer")).toBeNull();
  expect(app.layout("id:sidebar-agent-model-row-sa-direct-run")).not.toBeNull();
  expect(app.layout("id:sidebar-agent-model-row-r-1")).not.toBeNull();

  const directRunNameStyle = app.viewStyle("id:sidebar-agent-name-sa-direct-run") as Record<string, unknown> | null;
  const orchRunNameStyle = app.viewStyle("id:sidebar-agent-name-r-1") as Record<string, unknown> | null;
  expect(directRunNameStyle?.fontFamily).toBe(orchRunNameStyle?.fontFamily);
  expect(directRunNameStyle?.fontSize).toBe(orchRunNameStyle?.fontSize);
  expect(directRunNameStyle?.fontWeight).toBe(orchRunNameStyle?.fontWeight);

  // Direct agents sit directly above active agents with NO "任务 Worker" divider row.
  expect(app.layout("id:sidebar-project-workers-divider-proj-app-core")).toBeNull();
  expect(app.texts()).not.toContain("任务 Worker");
  expect(y("sa-writer")).toBeLessThan(y("r-1"));
  expect(y("sa-music")).toBeLessThan(y("r-1"));

  // Standby agents are folded behind a one-click toggle by default.
  expect(app.layout("id:sidebar-project-standby-toggle-proj-app-core")).not.toBeNull();
  expect(app.texts()).toContain("3 个空闲待命");
  expect(app.layout("id:subagent-sa-idle-a")).toBeNull();
  expect(app.layout("id:subagent-w-1")).toBeNull();

  await app.press("id:sidebar-project-standby-toggle-proj-app-core");
  expect(app.layout("id:subagent-sa-idle-a")).not.toBeNull();
  expect(app.layout("id:subagent-sa-idle-b")).not.toBeNull();
  // Compact standby rows: single line, no model row, same typography as waiting legacy-companion row.
  expect(app.layout("id:sidebar-agent-model-row-sa-idle-a")).toBeNull();
  const waitingWriterStyle = app.viewStyle("id:sidebar-agent-name-sa-writer") as Record<string, unknown> | null;
  const waitingIdleStyle = app.viewStyle("id:sidebar-agent-name-sa-idle-a") as Record<string, unknown> | null;
  expect(waitingWriterStyle?.fontFamily).toBe(waitingIdleStyle?.fontFamily);
  expect(waitingWriterStyle?.fontSize).toBe(waitingIdleStyle?.fontSize);
  expect(y("sa-idle-a")).toBeGreaterThan(y("r-1"));

  await app.press("id:sidebar-project-standby-toggle-proj-app-core");
  expect(app.layout("id:subagent-sa-idle-a")).toBeNull();
});

test("UI E2E: LeftSidebar Worker rows omit DIR/RO/WT isolationMode abbreviation badges", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.host.send("anna.event", {
    seqId: 9901,
    type: "subagent.spawned",
    payload: {
      subAgent: {
        id: "sa-music-dir",
        projectId: "proj-app-core",
        code: "MUSIC-AGENT",
        role: "Worker",
        taskTitle: "Direct mode worker",
        status: "running",
        isolationMode: "direct",
        branch: "main",
      },
    },
  });

  await app.host.send("anna.event", {
    seqId: 9902,
    type: "subagent.spawned",
    payload: {
      subAgent: {
        id: "sa-audit-ro",
        projectId: "proj-app-core",
        code: "AUDIT-RO",
        role: "Worker",
        taskTitle: "Readonly mode worker",
        status: "running",
        isolationMode: "readonly",
        branch: "main",
      },
    },
  });

  expect(app.layout("id:subagent-sa-music-dir")).not.toBeNull();
  expect(app.layout("id:subagent-sa-audit-ro")).not.toBeNull();
  const texts = app.texts();
  expect(texts).toContain("MUSIC-AGENT");
  expect(texts).toContain("AUDIT-RO");
  expect(texts).not.toContain("DIR");
  expect(texts).not.toContain("RO");
  expect(texts).not.toContain("WT");
});

test("UI E2E: LeftSidebar flat project list preserves ANNA-to-first-project vertical spacing and uniform inter-project gaps", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  const annaCard = app.layout("id:sidebar-card-anna")!;
  const pendingPill = app.layout("id:sidebar-pending-decisions-pill");
  const topAnchorBottom = pendingPill ? pendingPill.y + pendingPill.height : annaCard.y + annaCard.height;
  const firstProjCard = app.layout("id:sidebar-project-group-proj-app-core")!;
  const secondProjCard = app.layout("id:sidebar-project-group-proj-api-service")!;
  const thirdProjCard = app.layout("id:sidebar-project-group-proj-win-ops")!;

  expect(app.layout("id:sidebar-projects-flat-header")).toBeNull();
  expect(app.layout("id:sidebar-projects-heading-text")).toBeNull();
  expect(app.layout("id:sidebar-ungrouped-header")).toBeNull();

  // Natural vertical breathing space from ANNA master card / pending pill to first project (without redundant heading)
  const totalTopToFirstCard = firstProjCard.y - topAnchorBottom;
  expect(totalTopToFirstCard).toBeGreaterThanOrEqual(16);
  expect(totalTopToFirstCard).toBeLessThanOrEqual(28);

  // Uniform 8px gap between adjacent projects
  const gap12 = secondProjCard.y - (firstProjCard.y + firstProjCard.height);
  const gap23 = thirdProjCard.y - (secondProjCard.y + secondProjCard.height);
  expect(gap12).toBe(8);
  expect(gap23).toBe(8);
});

test("UI E2E: LeftSidebar per-project '+' button opens NewAgentModal with Via Orchestrator / Direct two-option selector", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // Every project card has a visible '+' button and clicking it does NOT collapse the project body
  const addBtn = app.layout("id:sidebar-project-add-agent-proj-app-core");
  const addBtnApi = app.layout("id:sidebar-project-add-agent-proj-api-service");
  expect(addBtn).not.toBeNull();
  expect(addBtnApi).not.toBeNull();
  expect(app.layout("id:sidebar-project-body-proj-app-core")).not.toBeNull();

  await app.press("id:sidebar-project-add-agent-proj-app-core");
  expect(app.layout("id:modal-new-agent-card")).not.toBeNull();
  // Project card stayed expanded (no accidental collapse)
  expect(app.layout("id:sidebar-project-body-proj-app-core")).not.toBeNull();
  expect(app.layout("id:new-agent-locked-project")).not.toBeNull();

  // Unified two-option collaboration routing selector replaces the old toggle & has zero '搭档' copy
  expect(app.layout("id:new-agent-route-orchestrator")).not.toBeNull();
  expect(app.layout("id:new-agent-route-direct")).not.toBeNull();
  expect(app.layout("id:new-agent-direct-chat-toggle")).toBeNull();
  expect(app.texts()).toContain("通过主控");
  expect(app.texts()).toContain("由 ANNA 编排");
  expect(app.texts()).toContain("直连");
  expect(app.texts()).toContain("直接对话");
  expect(app.texts()).not.toContain("搭档");

  // 1) Create a Direct Agent (default selected route)
  await app.type("id:new-agent-code-input", "QA-BOT");
  await app.press("id:new-agent-route-direct");
  await app.press("id:new-agent-isolation-direct");
  await app.press("id:new-agent-confirm-btn");

  // Modal closes, new Direct Agent appears with unified card + '直连' badge (zero '搭档')
  expect(app.layout("id:modal-new-agent-card")).toBeNull();
  expect(app.texts()).toContain("QA-BOT");
  expect(app.texts()).toContain("直连");
  expect(app.texts()).not.toContain("搭档");
  // No "任务 Worker" divider row; the single standby agent (w-1) folds directly into "1 个空闲待命"
  expect(app.layout("id:sidebar-project-workers-divider-proj-app-core")).toBeNull();
  expect(app.texts()).not.toContain("任务 Worker");
  expect(app.layout("id:sidebar-project-standby-toggle-proj-app-core")).not.toBeNull();
  expect(app.texts()).toContain("1 个空闲待命");
  expect(app.layout("id:subagent-w-1")).toBeNull();
  // Standby direct Agent must be immediately ready ('待命'), never stuck in 'waiting for first output'
  expect(app.layout("id:subagent-brief-waiting")).toBeNull();

  // 2) Create an Orchestrated Agent via the two-option selector ('通过主控')
  await app.press("id:sidebar-project-add-agent-proj-app-core");
  expect(app.layout("id:modal-new-agent-card")).not.toBeNull();
  expect(app.texts()).toContain(zh["modal.newAgentRouteDirectHint"]);
  await app.type("id:new-agent-code-input", "ORCH-BOT");
  await app.press("id:new-agent-route-orchestrator");
  expect(app.texts()).toContain(zh["modal.newAgentRouteOrchestratorHint"]);
  await app.press("id:new-agent-confirm-btn");
  expect(app.layout("id:modal-new-agent-card")).toBeNull();
  expect(app.texts()).toContain("ORCH-BOT");
  expect(app.texts()).not.toContain("搭档");

  // Verify both created Agents reflect their chosen mode via right-click menu & direct badge:
  // ORCH-BOT (bypassOrchestrator=false) auto-switched to worktree (`wt/orch-bot`) and offers switching to Direct;
  // QA-BOT (bypassOrchestrator=true) offers switching to Orchestrator.
  expect(app.texts()).toContain("wt/orch-bot");
  await app.rightClick("id:sidebar-project-agents-proj-app-core >> text:ORCH-BOT");
  expect(app.texts()).toContain("切换为直连（直接对话）");
  await app.keyboard.press("escape");
  await app.rightClick("id:sidebar-project-agents-proj-app-core >> text:QA-BOT");
  expect(app.texts()).toContain("切换为通过主控（由 ANNA 编排）");
  await app.keyboard.press("escape");

  // Indented Agent sub-items: aligned to tree indent on the left, flush to project/sidebar right edge on the right
  const projCardBox = app.layout("id:sidebar-project-group-proj-app-core")!;
  const workerRowBox = app.layout("id:subagent-w-1")!;
  const treeLineBox = app.layout("id:sidebar-project-tree-line-proj-app-core")!;
  expect(projCardBox).not.toBeNull();
  expect(workerRowBox).not.toBeNull();
  expect(treeLineBox).not.toBeNull();
  expect(workerRowBox.x).toBeGreaterThan(treeLineBox.x + treeLineBox.width);
  expect(Math.abs(workerRowBox.x + workerRowBox.width - (projCardBox.x + projCardBox.width))).toBeLessThanOrEqual(1);
});

test("C-302 i18n parity: companion badge & old direct-chat toggle keys removed, new routing mode keys aligned in zh/en", () => {
  const zhRec = zh as Record<string, string>;
  const enRec = en as Record<string, string>;
  // Removed dead keys
  expect(zhRec["sidebar.agentCompanionBadge"]).toBeUndefined();
  expect(enRec["sidebar.agentCompanionBadge"]).toBeUndefined();
  expect(zhRec["modal.newAgentDirectChat"]).toBeUndefined();
  expect(enRec["modal.newAgentDirectChat"]).toBeUndefined();
  expect(zhRec["modal.newAgentDirectChatHint"]).toBeUndefined();
  expect(enRec["modal.newAgentDirectChatHint"]).toBeUndefined();

  // No '搭档' left anywhere in zh dictionary
  for (const val of Object.values(zhRec)) {
    expect(val.includes("搭档")).toBe(false);
  }

  // New unified routing keys exist in both zh & en, with zero CJK leaks in English
  const requiredKeys = [
    "sidebar.actionBypassOrchestratorOn",
    "sidebar.actionBypassOrchestratorOff",
    "sidebar.agentDirectBadge",
    "modal.newAgentRoutingMode",
    "modal.newAgentRouteOrchestrator",
    "modal.newAgentRouteOrchestratorSub",
    "modal.newAgentRouteDirect",
    "modal.newAgentRouteDirectSub",
    "modal.newAgentRouteOrchestratorHint",
    "modal.newAgentRouteDirectHint",
  ] as const;
  for (const key of requiredKeys) {
    expect(zhRec[key]?.trim().length).toBeGreaterThan(0);
    expect(enRec[key]?.trim().length).toBeGreaterThan(0);
    expect(/[\u4e00-\u9fff]/.test(enRec[key]!)).toBe(false);
  }
});

test("UI E2E: ModelPicker left CLI icon rail omits green/accent left border bar (soft bg highlight only)", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.press("id:composer-model-picker-btn");
  expect(app.layout("id:paseo-model-picker")).not.toBeNull();

  const claudeStyle = app.viewStyle("id:picker-provider-claude") as Record<string, unknown> | null;
  const agyStyle = app.viewStyle("id:picker-provider-antigravity") as Record<string, unknown> | null;
  expect(claudeStyle).not.toBeNull();
  expect(agyStyle).not.toBeNull();
  expect(claudeStyle?.borderLeftWidth ?? 0).toBe(0);
  expect(agyStyle?.borderLeftWidth ?? 0).toBe(0);
  expect(claudeStyle?.borderLeftColor).toBeUndefined();
  expect(agyStyle?.borderLeftColor).toBeUndefined();
  expect(claudeStyle?.backgroundColor).toBeTruthy();
});
