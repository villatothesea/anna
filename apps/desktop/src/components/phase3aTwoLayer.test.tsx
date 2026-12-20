import { expect, open, test } from "nsh/test";
import {
  createAnnaStore,
  normalizeHandoffDeliveryCard,
  resolveEventConversationKey,
} from "../client/annaClient";
import type { AnnaClient, DaemonConnectionState } from "../client/types";
import { isHandoffDeliveryChatMessage } from "./ChatView";

const RPC_HOST = { host: { params: {}, handlers: { "anna.rpc": null } } } as const;

let p3aSeq = 92000;
async function emitDemoEvent(
  app: Awaited<ReturnType<typeof open>>,
  type: string,
  payload: Record<string, unknown>,
  extra?: { projectId?: string; subAgentId?: string },
) {
  p3aSeq += 1;
  await app.host.send("anna.event", {
    seqId: p3aSeq,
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

test("Phase 3A pure helpers: anna-channel events with projectId stay on 'anna' & sparse Phase 2 HandoffDeliveryCard normalizes safely", () => {
  // Phase 2 `anna` channel events carrying `projectId` MUST route to "anna", NEVER "project:<id>"
  expect(
    resolveEventConversationKey({ projectId: "proj-alpha" }, { channel: "anna" }),
  ).toBe("anna");
  expect(
    resolveEventConversationKey({}, { channel: "anna", projectId: "proj-alpha" }),
  ).toBe("anna");
  // Sub-agent channel still isolates strictly to subagent:<id>
  expect(
    resolveEventConversationKey(
      { projectId: "proj-alpha", subAgentId: "sa-9" },
      { channel: "sub_agent" },
    ),
  ).toBe("subagent:sa-9");

  // Sparse Phase 2 handoff card payload (missing diffStats, projectName, changedFiles, code)
  const sparse = normalizeHandoffDeliveryCard(
    {
      cardKind: "handoff_delivery",
      verifyPassed: true,
    },
    {
      projectId: "proj-alpha",
      subAgentId: "sa-42",
    },
    [
      {
        id: "proj-alpha",
        name: "Alpha",
        agents: [
          {
            id: "sa-42",
            code: "FE-WORKER",
            role: "Frontend",
            taskTitle: "Two-layer UI consolidation",
            branch: "wt/fe-42",
            isolationMode: "worktree",
            stats: { add: 88, del: 12 },
            verifyPassed: true,
            hasDirectBackup: false,
          } as never,
        ],
      },
    ],
  );

  expect(sparse).toBeDefined();
  expect(sparse?.subAgentId).toBe("sa-42");
  expect(sparse?.projectId).toBe("proj-alpha");
  expect(sparse?.projectName).toBe("Alpha");
  expect(sparse?.code).toBe("FE-WORKER");
  expect(sparse?.taskTitle).toBe("Two-layer UI consolidation");
  expect(sparse?.diffStats).toEqual({ add: 88, del: 12 });
  expect(sparse?.changedFiles).toEqual([]);
  expect(sparse?.scopeViolations).toEqual([]);
  expect(sparse?.verifyPassed).toBe(true);
});

test("Phase 3A store: zero channel:'project' active RPCs + Phase 2 subagent.handoff & checklistUpdated compatibility", async () => {
  let serverListener: ((ev: unknown) => void) | undefined;
  const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];

  const fakeClient: AnnaClient = {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    async connect(onStateChange, onServerEvent) {
      serverListener = onServerEvent;
      onStateChange("connected" as DaemonConnectionState);
      return "connected";
    },
    disconnect() {},
    sendRpc(method, params) {
      rpcCalls.push({ method, params: (params ?? {}) as Record<string, unknown> });
      return true;
    },
    async callRpc<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
      rpcCalls.push({ method, params: (params ?? {}) as Record<string, unknown> });
      if (method === "system.hello") {
        return {
          daemonVersion: "2.0.0",
          pid: 1,
          port: 48219,
          instanceId: "inst-p3a",
          currentSeqId: 10,
          syncMode: "full_snapshot",
          snapshot: {
            systemState: { annaCliDriver: "claude", globalMemoryVersion: 1 },
            recentAnnaMessages: [],
            projects: [
              {
                id: "proj-1",
                name: "Alpha",
                handle: "alpha",
                rootPath: "E:/Alpha",
                orchestratorCli: "claude",
                subAgents: [
                  {
                    id: "sa-1",
                    projectId: "proj-1",
                    code: "FE-1",
                    roleLabel: "Frontend",
                    taskTitle: "Phase 3A UI",
                    branch: "wt/fe-1",
                    status: "running",
                    cliDriver: "claude",
                  },
                ],
              },
            ],
            pendingDecisions: [],
            cliSupply: [],
            globalMemory: [],
            botGroups: [],
          },
        } as T;
      }
      if (method === "chat.history") return { messages: [], hasMore: false } as T;
      if (method === "skills.list") return { skills: [] } as T;
      if (method === "cli.usage") return { antigravityUsageQuotaEnabled: false, usage: {} } as T;
      if (method === "system.updateStatus") return { supported: false, available: false } as T;
      if (method === "audit.stats") {
        return { runningTurns: [], totalTurns: 0, totalToolCalls: 0, lastTurnDurationMs: null } as T;
      }
      return {} as T;
    },
    openInIde: async () => false,
    hookList: () => false,
    hookUpsert: () => false,
    hookDelete: () => false,
    hookToggle: () => false,
    hookTest: () => false,
    scheduleList: () => false,
    scheduleUpsert: () => false,
    scheduleDelete: () => false,
    scheduleToggle: () => false,
    scheduleRunNow: () => false,
    cliAccountStatus: () => false,
    cliLogin: () => false,
    cliLogout: () => false,
    cliSwitchAccount: () => false,
    cliAddAccount: () => false,
  };

  const store = createAnnaStore({ client: fakeClient, demoMode: false });
  store.connectDaemon();
  await new Promise((r) => setTimeout(r, 30));

  // 1. Selecting a project workspace keeps talkLevel === "global" and opens filtered board (no project chat)
  store.selectProjectWorkspace("proj-1");
  expect(store.talkLevel()).toBe("global");
  expect(store.briefingProjectFilter()).toBe("proj-1");
  expect(store.rightPaneOpen()).toBe(true);
  expect(store.rightView().kind).toBe("overview");

  // 2. Routed project-context message sends on channel: "anna" with projectId (NEVER channel: "project")
  store.setAnnaRouteTarget({ kind: "direct", projectId: "proj-1", botName: "Alpha" });
  store.sendRoutedMessage("检查 Alpha 构建状态");
  const routedSend = rpcCalls.filter((c) => c.method === "chat.send").slice(-1)[0];
  expect(routedSend?.params.channel).toBe("anna");
  expect(routedSend?.params.projectId).toBe("proj-1");

  // 3. Default send inside Worker view routes to channel: "anna" with projectId (NEVER channel: "project")
  store.selectSubAgent("proj-1", "sa-1");
  expect(store.talkLevel()).toBe("agent");
  store.sendChatMessage("汇报 FE-1 进度");
  const workerRoutedSend = rpcCalls.filter((c) => c.method === "chat.send").slice(-1)[0];
  expect(workerRoutedSend?.params.channel).toBe("anna");
  expect(workerRoutedSend?.params.projectId).toBe("proj-1");

  // 4. Verify ZERO RPCs across the entire session targeted `channel: "project"`
  const anyProjectChannelRpc = rpcCalls.filter((c) => c.params?.channel === "project");
  expect(anyProjectChannelRpc).toEqual([]);

  // 5. Phase 2 `subagent.checklistUpdated` and `subagent.handoff` events update state & surface HandoffDeliveryCard
  serverListener?.({
    seqId: 21,
    transient: false,
    ts: Date.now(),
    type: "subagent.checklistUpdated",
    projectId: "proj-1",
    payload: {
      subAgentId: "sa-1",
      projectId: "proj-1",
      checklist: [{ id: "chk_1", title: "完成前端两层架构收口", status: "review", updatedAt: Date.now() }],
    },
  });
  expect(store.projects()[0]?.agents[0]?.checklist?.[0]?.status).toBe("review");

  serverListener?.({
    seqId: 22,
    transient: false,
    ts: Date.now(),
    type: "subagent.handoff",
    projectId: "proj-1",
    payload: {
      subAgent: {
        id: "sa-1",
        projectId: "proj-1",
        code: "FE-1",
        status: "review",
        verifyPassed: true,
        diffAdd: 45,
        diffDel: 10,
      },
      summaryMd: "两层架构纯前端改造交付完成",
    },
  });
  const surfaced = store.globalState().messages.find((m) => m.handoffCard?.subAgentId === "sa-1");
  expect(surfaced).toBeDefined();
  expect(surfaced?.handoffCard?.projectId).toBe("proj-1");
  expect(surfaced?.handoffCard?.projectName).toBe("Alpha");
  expect(surfaced?.handoffCard?.diffStats).toEqual({ add: 45, del: 10 });

  store.disposeConnection();
});

test("Phase 3A UI E2E: project workspace consolidation, projectId board filter, HandoffDeliveryCard hidden in chat stream & OverviewPane, zero Bot/Group/Captain copy", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // 1. Zero legacy Bot / Group Chat / Project Captain copy anywhere on initial workspace
  const initialJoined = app.texts().join("\n");
  expect(initialJoined).not.toContain("项目主控");
  expect(initialJoined).not.toContain("拉群会诊");
  expect(initialJoined).not.toContain("专题会诊");
  expect(initialJoined).not.toContain("ANNA 不接收");
  expect(app.texts()).not.toContain("BOTS");

  // 2. Project Filter Bar renders in RightPane Overview (Briefing V2)
  expect(app.layout("id:briefing-version-toggle")).toBeNull();
  expect(app.layout("id:briefing-v2-project-filter")).not.toBeNull();
  expect(app.layout("id:briefing-v2-filter-all")).not.toBeNull();
  expect(app.layout("id:overview-pending-DC-01")).not.toBeNull();
  expect(app.layout("id:overview-pending-DC-NX-01")).not.toBeNull();

  // Filter to API-Service: hides App-Core decision & shows API-Service decision
  await app.press("id:briefing-v2-filter-proj-api-service");
  expect(app.layout("id:overview-pending-DC-01")).toBeNull();
  expect(app.layout("id:overview-pending-DC-NX-01")).not.toBeNull();
  expect(app.texts().join("\n")).not.toContain("跨项目态势");
  expect(app.texts().join("\n")).not.toContain("API-Service · 项目态势");

  // Click active project pill again to deselect and restore All Projects view
  await app.press("id:briefing-v2-filter-proj-api-service");
  expect(app.layout("id:overview-pending-DC-01")).not.toBeNull();
  expect(app.layout("id:overview-pending-DC-NX-01")).not.toBeNull();

  // 3. Emit a Phase 2 `channel: "anna"` message carrying `projectId` + sparse `handoff_delivery` card
  await emitDemoEvent(
    app,
    "chat.message",
    {
      message: {
        id: "msg-p2-handoff-api",
        channel: "anna",
        projectId: "proj-api-service",
        subAgentId: "n-1",
        senderKind: "system",
        senderName: "WORKER-1",
        contentMd: "已完成令牌桶降级交付与压测验证。",
        createdAt: Date.now(),
        meta: {
          cardKind: "handoff_delivery",
          subAgentId: "n-1",
          projectId: "proj-api-service",
          code: "WORKER-1",
          taskTitle: "令牌桶降级中间件实现",
          verifyPassed: true,
        },
      },
    },
    { projectId: "proj-api-service" },
  );

  // HandoffDeliveryCard must NOT render inline in ANNA main chat stream or in RightPane OverviewPane
  expect(app.layout("id:handoff-delivery-card-n-1")).toBeNull();
  expect(app.layout("id:chat-msg-row-msg-p2-handoff-api")).toBeNull();
  expect(app.layout("id:overview-section-handoffs")).toBeNull();
  expect(app.layout("id:board-handoff-delivery-card-n-1")).toBeNull();

  // Legacy persisted handoff_delivery row (without card meta) also stays hidden in ChatView
  await emitDemoEvent(
    app,
    "chat.message",
    {
      message: {
        id: "msg-legacy-handoff-row",
        channel: "anna",
        projectId: "proj-api-service",
        subAgentId: "n-1",
        senderKind: "system",
        senderName: "WORKER-1 · 交接汇报",
        subtag: "handoff_delivery",
        contentMd: "**WORKER-1** 已提交交接（旧历史记录）",
        createdAt: Date.now(),
      },
    },
    { projectId: "proj-api-service" },
  );
  expect(app.layout("id:chat-msg-row-msg-legacy-handoff-row")).toBeNull();
  expect(isHandoffDeliveryChatMessage({ subtag: "handoff_delivery" })).toBe(true);
  expect(isHandoffDeliveryChatMessage({ subtag: "" })).toBe(false);

  // RightPane OverviewPane stays free of redundant HandoffDeliveryCard section across project filters
  await app.press("id:briefing-v2-filter-proj-app-core");
  expect(app.layout("id:overview-section-handoffs")).toBeNull();
  expect(app.layout("id:board-handoff-delivery-card-n-1")).toBeNull();
  await app.press("id:briefing-v2-filter-proj-api-service");
  expect(app.layout("id:overview-section-handoffs")).toBeNull();
  expect(app.layout("id:board-handoff-delivery-card-n-1")).toBeNull();

  // 4. Right-click project -> "查看项目看板" keeps ANNA global session and filters board to that project
  await app.press("id:sidebar-project-standby-toggle-proj-app-core");
  await app.press("id:subagent-w-1");
  expect(app.layout("id:stage-v2-breadcrumb")).not.toBeNull();
  await app.rightClick("id:sidebar-project-collapse-proj-app-core");
  expect(app.layout("id:project-menu-board-proj-app-core")).not.toBeNull();
  await app.press("id:project-menu-board-proj-app-core");
  // Returned to ANNA global chat (never a project chat!): breadcrumb glides out & unmounts, board filtered to App-Core
  await app.waitUntil(() => app.layout("id:stage-v2-breadcrumb") === null);
  expect(app.layout("id:stage-v2-breadcrumb")).toBeNull();
  expect(app.layout("id:stage-anna-wordmark")).toBeNull();
  expect(app.accessibility("id:briefing-v2-filter-proj-app-core")?.selected).toBe(true);

  // 5. Clicking "前往拍板" on a pending decision keeps ANNA global chat active (zero channel:'project')
  await app.press("id:overview-jump-decision-DC-01");
  expect(app.layout("id:stage-v2-breadcrumb")).toBeNull();
  expect(demoRpcPosts(app, "chat.send").some((r) => r.params.channel === "project")).toBe(false);
});
