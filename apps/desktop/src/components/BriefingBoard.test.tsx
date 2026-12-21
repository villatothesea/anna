import { expect, open, test } from "nsh/test";
import type { Project } from "../client/types";
import { GLOBAL_SCHEDULE_GROUP_KEY, groupSchedulesByProject } from "./AutomationsView";
import {
  BRIEFING_ARCHIVE_PAGE_SIZE,
  collectResolvedDecisions,
  dedupePendingDecisions,
  formatModelWithThinking,
  GLOBAL_ARCHIVE_GROUP_KEY,
  groupResolvedDecisionsByProject,
  sliceArchivedGroupItems,
} from "./BriefingBoard";
import { GLOBAL_HOOK_GROUP_KEY, groupHooksByProject } from "./HooksView";

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: "proj-test",
    name: "TestProject",
    handle: "testproject",
    botKind: "dev",
    groupId: "grp-dev",
    path: "C:\\workspace\\project",
    accentIndex: 0,
    avatarId: "bot-01",
    captainCli: "Claude Code",
    captainCliId: "claude",
    captainModelId: "claude-opus-4.6",
    captainThinking: "high",
    captainContext: "1m",
    captainFast: false,
    systemPrompt: "",
    enableWorktree: true,
    enableHeartbeat: false,
    enableMemoryDocs: true,
    costBudget: 10,
    costSpent: 0,
    selectedAgentId: "sa-1",
    selectedFileIdx: 0,
    memory: {
      version: 1,
      contextSize: "2k",
      preferences: [],
      decisions: [],
      verifiedFacts: [],
    },
    huddle: { active: false, topic: "", memberIds: [], messages: [] },
    arenas: [],
    messages: [],
    agents: [],
    ...overrides,
  };
}

test("Briefing shared helpers: deduplicates pending decisions and collects resolved decisions newest-first", () => {
  const projA = makeProject({ id: "proj-a", name: "Alpha" });
  const projB = makeProject({ id: "proj-b", name: "Beta" });

  const pendingDeduped = dedupePendingDecisions([
    {
      project: projA,
      card: {
        id: "DC-OLD",
        projectId: "proj-a",
        agentId: "sa-1",
        kicker: "K",
        title: "数据库选型",
        desc: "old",
        status: "pending",
        chosenId: null,
        resolvedAt: null,
        options: [],
      },
    },
    {
      project: projA,
      card: {
        id: "DC-NEW",
        projectId: "proj-a",
        agentId: "sa-1",
        kicker: "K",
        title: "数据库选型",
        desc: "new",
        status: "pending",
        chosenId: null,
        resolvedAt: null,
        options: [],
      },
    },
    {
      project: projB,
      card: {
        id: "DC-OTHER-PROJ",
        projectId: "proj-b",
        agentId: "sa-1",
        kicker: "K",
        title: "数据库选型",
        desc: "other project",
        status: "pending",
        chosenId: null,
        resolvedAt: null,
        options: [],
      },
    },
  ]);

  expect(pendingDeduped.map((x) => x.card.id)).toEqual(["DC-NEW", "DC-OTHER-PROJ"]);

  const projWithResolved = makeProject({
    id: "proj-r",
    name: "Gamma",
    messages: [
      {
        id: "m1",
        kind: "decision",
        sender: "Gamma",
        subtag: "",
        time: "10:00",
        createdAt: 1000,
        card: {
          id: "DC-R1",
          projectId: "proj-r",
          agentId: "sa-1",
          kicker: "K",
          title: "旧拍板",
          desc: "d1",
          status: "resolved",
          chosenId: "a",
          resolvedAt: "10:05",
          options: [{ id: "a", label: "方案 A", sub: "" }],
        },
      },
      {
        id: "m2",
        kind: "decision",
        sender: "Gamma",
        subtag: "",
        time: "11:00",
        createdAt: 2000,
        card: {
          id: "DC-R2",
          projectId: "proj-r",
          agentId: "sa-2",
          kicker: "K",
          title: "新拍板",
          desc: "d2",
          status: "resolved",
          chosenId: "b",
          resolvedAt: "11:05",
          options: [{ id: "b", label: "方案 B", sub: "" }],
        },
      },
    ],
  });
  const resolved = collectResolvedDecisions([projWithResolved]);
  expect(resolved.map((r) => r.card.id)).toEqual(["DC-R2", "DC-R1"]);
});

test("LeftSidebar UI: resolving all pending decisions unmounts pending alert pill cleanly (0px height)", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  const pillBefore = app.layout("id:sidebar-pending-decisions-pill");
  const panelBefore = app.layout("id:sidebar-briefing-panel");
  expect(pillBefore && panelBefore).toBeTruthy();
  if (pillBefore && panelBefore) {
    expect(pillBefore.y).toBeLessThan(panelBefore.y);
  }

  await app.press("id:decision-opt-DC-01-opt_sqlite");
  await app.press("id:decision-opt-DC-NX-01-opt_nx_3500");

  expect(app.layout("id:sidebar-pending-decisions-pill")).toBeNull();
  const panelAfter = app.layout("id:sidebar-briefing-panel");
  expect(panelAfter).not.toBeNull();
  if (panelAfter && panelBefore) {
    expect(panelAfter.y).toBeLessThan(panelBefore.y);
  }
});

test("LeftSidebar UI: V2 integrated briefing adapts cleanly above quota bar, with idle projects collapsed by default", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  const briefingPanel = app.layout("id:sidebar-briefing-panel");
  const quotaBar = app.layout("id:sidebar-quota-bar");
  expect(briefingPanel && quotaBar).toBeTruthy();
  expect(app.layout("id:sidebar-delivered-today-drawer")).toBeNull();
  if (briefingPanel && quotaBar) {
    expect(briefingPanel.y + briefingPanel.height).toBeLessThanOrEqual(quotaBar.y + 1);
  }

  expect(app.layout("id:sidebar-project-group-proj-app-core")).not.toBeNull();
  expect(app.layout("id:sidebar-project-body-proj-app-core")).not.toBeNull();
  expect(app.layout("id:sidebar-project-group-proj-win-ops")).not.toBeNull();
  expect(app.layout("id:sidebar-project-group-proj-daily-brief")).not.toBeNull();
  expect(app.layout("id:sidebar-project-body-proj-daily-brief")).toBeNull();
  await app.press("id:sidebar-project-collapse-proj-daily-brief");
  expect(app.layout("id:sidebar-project-body-proj-daily-brief")).not.toBeNull();

  await app.press("id:topbar-settings-btn");
  expect(app.layout("id:settings-tab-bots")).toBeNull();
  expect(app.layout("id:settings-tab-providers")).not.toBeNull();
  expect(app.layout("id:settings-tab-guardrails")).not.toBeNull();
});

test("MarkdownMessage list markers: ordered numbers and bullets align vertically with first line body text", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { handlers: { "anna.rpc": () => ({ ok: true }) } },
  });

  await app.host.send("anna.event", {
    seqId: 9901,
    transient: false,
    ts: Date.now(),
    type: "chat.message",
    payload: {
      message: {
        id: "srv-md-list-align-1",
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd: [
          "1. 有序列表首行中文与 English 正文对齐验证",
          "2. 第二条有序项",
          "",
          "- 无序圆点首行中文与 English 正文对齐验证",
        ].join("\n"),
        createdAt: Date.now(),
      },
    },
  });

  const ordMarker = app.layout("id:chat-msg-row-srv-md-list-align-1 >> text:1.");
  const ordBody = app.layout("id:chat-msg-row-srv-md-list-align-1 >> text:有序列表首行中文与 English 正文对齐验证");
  const bulMarker = app.layout("id:chat-msg-row-srv-md-list-align-1 >> text:•");
  const bulBody = app.layout("id:chat-msg-row-srv-md-list-align-1 >> text:无序圆点首行中文与 English 正文对齐验证");

  expect(ordMarker && ordBody && bulMarker && bulBody).toBeTruthy();
  if (ordMarker && ordBody && bulMarker && bulBody) {
    const ordMarkerMid = ordMarker.y + ordMarker.height / 2;
    const ordBodyMid = ordBody.y + ordBody.height / 2;
    const bulMarkerMid = bulMarker.y + bulMarker.height / 2;
    const bulBodyMid = bulBody.y + bulBody.height / 2;
    expect(Math.abs(ordMarker.y - ordBody.y)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(bulMarker.y - bulBody.y)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(ordBodyMid - ordMarkerMid)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(bulBodyMid - bulMarkerMid)).toBeLessThanOrEqual(0.5);
  }
});

test("groupResolvedDecisionsByProject, groupSchedulesByProject, groupHooksByProject & formatModelWithThinking", () => {
  const projA = makeProject({ id: "proj-alpha", name: "Alpha", accentIndex: 0 });
  const projB = makeProject({ id: "proj-beta", name: "Beta", accentIndex: 1 });
  const now = 1_750_000_000_000;

  const resolvedGroups = groupResolvedDecisionsByProject([
    {
      project: projB,
      card: { id: "dc-b", projectId: projB.id, agentId: "w1", kicker: "", title: "B", desc: "", status: "resolved", chosenId: "1", resolvedAt: "10:00", options: [] },
      time: "10:00",
      ts: now - 3000,
    },
    {
      project: null as unknown as Project,
      card: { id: "dc-g", projectId: "", agentId: "w0", kicker: "", title: "G", desc: "", status: "resolved", chosenId: "1", resolvedAt: "10:05", options: [] },
      time: "10:05",
      ts: now - 100,
    },
    {
      project: projA,
      card: { id: "dc-a", projectId: projA.id, agentId: "w2", kicker: "", title: "A", desc: "", status: "resolved", chosenId: "1", resolvedAt: "10:02", options: [] },
      time: "10:02",
      ts: now - 1000,
    },
  ]);
  expect(resolvedGroups.map((g) => g.groupKey)).toEqual([
    "proj-alpha",
    "proj-beta",
    GLOBAL_ARCHIVE_GROUP_KEY,
  ]);

  const schedGroups = groupSchedulesByProject(
    [
      {
        id: "s-global",
        name: "Global Patrol",
        targetBot: "anna",
        triggerKind: "cron",
        expression: "0 9 * * *",
        prompt: "global",
        enabled: true,
        lastRunAt: null,
        lastStatus: "idle",
        nextRunAt: "09:00",
        runCount: 0,
      },
      {
        id: "s-alpha",
        name: "Alpha Lint",
        targetBot: "proj-alpha",
        triggerKind: "interval",
        expression: "30m",
        prompt: "alpha",
        enabled: true,
        lastRunAt: null,
        lastStatus: "idle",
        nextRunAt: "09:00",
        runCount: 0,
      },
      {
        id: "s-orphan",
        name: "Orphan Task",
        targetBot: "deleted-proj",
        triggerKind: "cron",
        expression: "0 18 * * *",
        prompt: "orphan",
        enabled: false,
        lastRunAt: null,
        lastStatus: "idle",
        nextRunAt: "09:00",
        runCount: 0,
      },
    ],
    [projA, projB],
  );
  expect(schedGroups.map((g) => g.groupKey)).toEqual([
    "proj-alpha",
    GLOBAL_SCHEDULE_GROUP_KEY,
  ]);
  expect(schedGroups[0]?.items.map((s) => s.id)).toEqual(["s-alpha"]);
  expect(schedGroups[1]?.items.map((s) => s.id)).toEqual(["s-global", "s-orphan"]);

  const hookGroups = groupHooksByProject(
    [
      {
        id: "h-global",
        name: "Global Notify",
        scope: "global",
        event: "subagent.done",
        actionType: "notification",
        target: "done",
        enabled: true,
        lastTriggeredAt: null,
        lastStatus: "idle",
      },
      {
        id: "h-alpha",
        name: "Alpha Check",
        scope: "proj-alpha",
        event: "worktree.merged",
        actionType: "powershell",
        target: "nsh check",
        enabled: true,
        lastTriggeredAt: null,
        lastStatus: "idle",
      },
    ],
    [projA, projB],
  );
  expect(hookGroups.map((g) => g.groupKey)).toEqual(["proj-alpha", GLOBAL_HOOK_GROUP_KEY]);

  expect(formatModelWithThinking("gemini-4-carbon", "high")).toBe("gemini-4-carbon HIGH");
  expect(formatModelWithThinking("gemini-4-carbon", "MEDIUM")).toBe("gemini-4-carbon MED");
  expect(formatModelWithThinking("gemini-4-carbon", "low")).toBe("gemini-4-carbon LOW");
  expect(formatModelWithThinking("gemini-4-carbon", "")).toBe("gemini-4-carbon");
  expect(formatModelWithThinking("gemini-4-carbon", null)).toBe("gemini-4-carbon");
  expect(formatModelWithThinking("gemini-4-carbon", undefined)).toBe("gemini-4-carbon");
  expect(formatModelWithThinking("", "high")).toBe("");
});

test("CenterStage Automations & Hooks tabs, draft preservation, right-briefing cleanup, and Settings cleanup", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  expect(app.layout("id:briefing-delivery-card")).toBeNull();
  expect(app.layout("id:overview-section-automations")).toBeNull();
  const initialTexts = app.texts().join("\n");
  expect(initialTexts).not.toContain("阶段成果简报");

  await app.type("id:chat-composer-input", "保留草稿回归测试文本");
  expect(app.layout("id:stage-tab-automations")).not.toBeNull();
  expect(app.layout("id:stage-tab-hooks")).not.toBeNull();

  await app.press("id:stage-tab-automations");
  expect(app.layout("id:center-automations-pane")).not.toBeNull();
  expect(app.layout("id:automations-project-groups")).not.toBeNull();
  expect(app.layout("id:automations-project-header-__global__")).not.toBeNull();
  await app.press("id:automations-new-schedule-btn");
  expect(app.layout("id:schedule-editor-form")).not.toBeNull();
  await app.press("id:schedule-bot-proj-app-core");
  await app.type("id:schedule-form-name", "桌面端每日构建巡检");
  await app.type("id:schedule-form-prompt", "检查桌面端编译与单测状态");
  await app.press("id:schedule-form-save");
  expect(app.layout("id:schedule-editor-form")).toBeNull();
  expect(app.layout("id:automations-project-header-proj-app-core")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("桌面端每日构建巡检");

  await app.press("id:stage-tab-hooks");
  expect(app.layout("id:center-hooks-pane")).not.toBeNull();
  expect(app.layout("id:hooks-project-groups")).not.toBeNull();
  await app.press("id:hooks-new-btn");
  expect(app.layout("id:hook-editor-form")).not.toBeNull();
  await app.press("id:hook-scope-proj-app-core");
  await app.type("id:hook-form-name", "合入后自动校验");
  await app.type("id:hook-form-target", "nsh check");
  await app.press("id:hook-form-save");
  expect(app.layout("id:hook-editor-form")).toBeNull();
  expect(app.texts().join("\n")).toContain("合入后自动校验");

  await app.press("id:stage-tab-chat");
  expect(app.value("id:chat-composer-input")).toBe("保留草稿回归测试文本");

  await app.press("id:topbar-settings-btn");
  expect(app.layout("id:settings-tab-schedules")).toBeNull();
  expect(app.layout("id:settings-tab-hooks")).toBeNull();
  expect(app.layout("id:settings-tab-providers")).not.toBeNull();
  expect(app.layout("id:settings-tab-characters")).toBeNull();
  expect(app.layout("id:settings-tab-guardrails")).not.toBeNull();
  await app.press("id:settings-tab-guardrails");
  expect(app.layout("id:settings-user-name-input")).not.toBeNull();
});

test("Historical Archive paging helper: 10 rows per project by default, +10 per step, clamped to a page", () => {
  const items = Array.from({ length: 111 }, (_, i) => i);
  const first = sliceArchivedGroupItems(items);
  expect(BRIEFING_ARCHIVE_PAGE_SIZE).toBe(10);
  expect(first.visible).toEqual(items.slice(0, 10));
  expect(first.remaining).toBe(101);
  const second = sliceArchivedGroupItems(items, first.limit + BRIEFING_ARCHIVE_PAGE_SIZE);
  expect(second.visible).toHaveLength(20);
  expect(second.remaining).toBe(91);
  expect(sliceArchivedGroupItems(items, items.length).remaining).toBe(0);
  expect(sliceArchivedGroupItems(items, 0).visible).toHaveLength(10);
  expect(sliceArchivedGroupItems([1, 2, 3]).remaining).toBe(0);
});
