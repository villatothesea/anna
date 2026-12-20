import { expect, open, test } from "nsh/test";
import type { ReleaseRecord, RemotePeerDTO, TaskCardRecord } from "../client/types";
import { en, zh } from "../i18n";
import { resolveUserActionPrimaryOption } from "./OverviewPane";
import {
  collectTimelineChannels,
  filterTimelineReleases,
} from "./ReleaseTimelinePane";
import {
  formatRemotePeerSidebarMeta,
  resolveRemotePeerDisplayName,
  resolveRemotePeerStatusKind,
} from "./RemotePeerPane";

function makeCard(overrides: Partial<TaskCardRecord> = {}): TaskCardRecord {
  const now = Date.now();
  return {
    id: overrides.id ?? "tc_c186_1",
    projectId: overrides.projectId ?? "proj-app-core",
    seq: overrides.seq ?? 169,
    code: overrides.code ?? "C-169",
    subAgentId: overrides.subAgentId ?? "sa-1",
    workerCode: overrides.workerCode ?? "FE-WORKER",
    fromCardId: overrides.fromCardId ?? null,
    releaseId: overrides.releaseId ?? null,
    kind: overrides.kind ?? "code",
    title: overrides.title ?? "测试展开态透明样式",
    goalSummary: overrides.goalSummary ?? "验证展开态无嵌套重灰框",
    items: overrides.items ?? [
      { id: "chk_1", title: "核对背景透明与细线", checked: true, updatedAt: now },
    ],
    feedbackMd: overrides.feedbackMd ?? "已完成展开态精修",
    livePhase: null,
    liveSummary: null,
    status: overrides.status ?? "merged_unreleased",
    baseCommit: "aaaa1111bbbb2222",
    headCommit: "cccc3333dddd4444",
    commits: ["cccc3333dddd4444"],
    mergedCommit: "eeee5555ffff6666",
    diffAdd: 42,
    diffDel: 8,
    changedFiles: ["apps/desktop/src/components/BriefingV2Board.tsx"],
    verifyPassed: true,
    affectedChannels: overrides.affectedChannels ?? ["desktop"],
    releasedChannels: overrides.releasedChannels ?? [],
    branch: "wt/ui-polish",
    isolationMode: "worktree",
    cliDriver: "antigravity",
    modelId: "gemini-4-neon",
    thinking: "high",
    allowedPaths: ["apps/desktop/**"],
    createdAt: overrides.createdAt ?? now - 60_000,
    updatedAt: overrides.updatedAt ?? now,
    mergedAt: overrides.mergedAt ?? now - 30_000,
    releasedAt: overrides.releasedAt ?? null,
    archivedAt: overrides.archivedAt ?? null,
  };
}

function makeRelease(overrides: Partial<ReleaseRecord> = {}): ReleaseRecord {
  const now = Date.now();
  return {
    id: overrides.id ?? "rel_1",
    projectId: overrides.projectId ?? "proj-app-core",
    seq: overrides.seq ?? 1,
    code: overrides.code ?? "R-001",
    version: overrides.version ?? "v0.14.1",
    status: overrides.status ?? "released",
    profileId: overrides.profileId ?? "desktop",
    profileName: overrides.profileName ?? "Desktop",
    channels: overrides.channels ?? ["desktop"],
    cardIds: overrides.cardIds ?? ["tc_c186_1"],
    untrackedCommits: overrides.untrackedCommits ?? [],
    prevReleaseCommit: overrides.prevReleaseCommit ?? null,
    targetCommit: overrides.targetCommit ?? "1234567abcdef",
    artifacts: overrides.artifacts ?? [],
    summaryMd: overrides.summaryMd ?? "修复桌面端布局与性能问题",
    releaseAgentId: null,
    errorMessage: overrides.errorMessage ?? null,
    createdAt: overrides.createdAt ?? now - 120_000,
    updatedAt: overrides.updatedAt ?? now - 60_000,
    releasedAt: overrides.releasedAt ?? now - 60_000,
    archivedAt: overrides.archivedAt ?? null,
  };
}

test("C-186 · pure helpers cover remote peer formatting, timeline channel filtering, user_action option & zh/en i18n parity", () => {
  expect(resolveRemotePeerDisplayName({ customName: "Mac Studio", hostName: "mac.local" })).toBe("Mac Studio");
  expect(resolveRemotePeerDisplayName({ customName: "", hostName: "mac.local", displayName: "Lab Mac" })).toBe("Lab Mac");
  expect(resolveRemotePeerStatusKind("online")).toBe("online");
  expect(resolveRemotePeerStatusKind("reconnecting")).toBe("reconnecting");
  expect(resolveRemotePeerStatusKind("connecting")).toBe("reconnecting");
  expect(resolveRemotePeerStatusKind("offline")).toBe("offline");
  expect(
    formatRemotePeerSidebarMeta(
      { status: "online", latencyMs: 18.4, activeWorkerCount: 2, activeWorkersCount: 2 },
      "zh",
    ),
  ).toBe("2W · 18ms");

  const r1 = makeRelease({ id: "rel_old", seq: 1, code: "R-001", profileId: "desktop", profileName: "Desktop", channels: ["desktop"], releasedAt: 1000 });
  const r2 = makeRelease({ id: "rel_new", seq: 2, code: "R-002", profileId: "mobile", profileName: "Mobile", channels: ["mobile"], releasedAt: 2000 });
  const r3 = makeRelease({ id: "rel_pkg", seq: 3, code: "R-003", status: "packaging", profileId: "desktop", profileName: "Desktop", releasedAt: null });

  expect(collectTimelineChannels(null, [r1, r2, r3], "en").map((c) => c.id)).toEqual(["desktop", "mobile"]);
  const allHist = filterTimelineReleases([r1, r2, r3], "proj-app-core", null, null);
  expect(allHist.map((r) => r.id)).toEqual(["rel_new", "rel_old"]);
  expect(filterTimelineReleases([r1, r2, r3], "proj-app-core", "desktop", null).map((r) => r.id)).toEqual(["rel_old"]);
  expect(filterTimelineReleases([r1, r2, r3], "proj-app-core", "mobile", null).map((r) => r.id)).toEqual(["rel_new"]);

  expect(
    resolveUserActionPrimaryOption({
      options: [
        { id: "abort", label: "取消", sub: "" },
        { id: "continue", label: "我已处理，继续", sub: "", rec: true },
      ],
    })?.id,
  ).toBe("continue");

  // Verify zh/en i18n keys exist for active C-186 & C-192 additions
  for (const key of [
    "orchestration.teamMatrix",
    "remoteNodes.sectionTitle",
    "remoteNodes.pingReconnectBtn",
    "remoteNodes.promptTitle",
    "briefingV2.timelineEntry",
    "releaseTimeline.copyChangelog",
    "overview.userActionBadge",
    "overview.userActionContinueBtn",
  ] as const) {
    expect(zh[key]).toBeTruthy();
    expect(en[key]).toBeTruthy();
  }
});

test("C-186 · LeftSidebar remote nodes render only when paired, react to remote.peersUpdated, and open direct peer panel with ping & sendPrompt", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 920,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  // 1. Demo mode has 1 paired peer: renders above quota footer
  const remoteSec = app.layout("id:sidebar-remote-nodes-section");
  const quotaFooter = app.layout("id:sidebar-quota-footer");
  expect(remoteSec).not.toBeNull();
  expect(quotaFooter).not.toBeNull();
  expect(remoteSec!.y + remoteSec!.height).toBeLessThanOrEqual(quotaFooter!.y + 1);
  expect(app.layout("id:sidebar-remote-peer-peer_demo_studio")).not.toBeNull();
  expect(app.accessibility("id:sidebar-remote-peer-dot-peer_demo_studio")?.value).toBe("online");

  // 2. When remote.peersUpdated clears all peers, section completely disappears (zero footprint)
  await app.host.send("anna.event", {
    seqId: 9801,
    type: "remote.peersUpdated",
    payload: { peers: [] },
  });
  expect(app.layout("id:sidebar-remote-nodes-section")).toBeNull();

  // 3. Re-populate with customName + reconnecting + offline peers via live WS event
  const livePeers: RemotePeerDTO[] = [
    {
      id: "peer_mac_1",
      hostId: "host_mac_1",
      hostName: "Mac-Studio-Lab",
      customName: "实验室 Mac",
      connectionMode: "lan",
      lanUrl: "http://192.168.1.88:48219",
      relayUrl: null,
      status: "online",
      activeTransport: "lan",
      lastSeenAt: Date.now(),
      lastError: null,
      createdAt: Date.now() - 10_000,
      projectCount: 2,
      activeWorkerCount: 1,
      activeWorkersCount: 1,
      latencyMs: 14,
      remoteVersion: "0.14.2",
    },
    {
      id: "peer_win_2",
      hostId: "host_win_2",
      hostName: "Build-Rig",
      customName: null,
      connectionMode: "relay",
      lanUrl: null,
      relayUrl: "wss://relay.example.com",
      status: "reconnecting",
      activeTransport: "relay",
      lastSeenAt: Date.now() - 30_000,
      lastError: null,
      createdAt: Date.now() - 20_000,
      projectCount: 1,
      activeWorkerCount: 0,
      latencyMs: null,
      remoteVersion: "0.14.1",
    },
  ];
  await app.host.send("anna.event", {
    seqId: 9802,
    type: "remote.peersUpdated",
    payload: { peers: livePeers },
  });
  expect(app.layout("id:sidebar-remote-nodes-section")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("实验室 Mac");
  expect(app.accessibility("id:sidebar-remote-peer-dot-peer_mac_1")?.value).toBe("online");
  expect(app.accessibility("id:sidebar-remote-peer-dot-peer_win_2")?.value).toBe("reconnecting");

  // 4. Click remote peer row → opens RightPane direct peer panel with version, latency, projects, workers
  await app.press("id:sidebar-remote-peer-peer_mac_1");
  await app.waitUntil(() => app.layout("id:right-remote-peer-pane") !== null);
  expect(app.layout("id:remote-peer-version")).not.toBeNull();
  expect(app.layout("id:remote-peer-latency")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("0.14.2");
  expect(app.layout("id:remote-peer-projects-card")).not.toBeNull();
  expect(app.layout("id:remote-peer-workers-card")).not.toBeNull();

  // 5. Ping / Reconnect button triggers remote.pingPeer and renders feedback
  await app.press("id:remote-peer-ping-btn");
  await app.waitUntil(() => app.layout("id:remote-peer-ping-feedback") !== null);
  expect(app.texts().join("\n")).toContain("12ms");

  // 6. Send prompt input triggers remote.sendPrompt and shows receipt
  await app.type("id:remote-peer-prompt-input", "检查构建状态");
  await app.press("id:remote-peer-prompt-send-btn");
  await app.waitUntil(() => app.layout("id:remote-peer-prompt-feedback") !== null);
  expect(app.texts().join("\n")).toContain("检查构建状态");
});

test("C-186 · Briefing upgrades: C-192 removes flat version history & plan queue, keeps user_action blocker resolve and transparent expanded task card", async () => {
  const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 1100,
    platform: "windows",
    host: {
      params: {},
      handlers: {
        "anna.rpc": (payload: unknown) => {
          const rec = payload as { method?: string; params?: Record<string, unknown> } | null;
          if (rec?.method) {
            rpcCalls.push({ method: rec.method, params: rec.params ?? {} });
          }
          return null;
        },
      },
    },
  });

  const projId = "proj-app-core";
  const now = Date.now();

  // 1. Push merged_unreleased card + two released versions across distinct channels
  await app.host.send("anna.event", {
    seqId: 9901,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_169",
        projectId: projId,
        seq: 169,
        code: "C-169",
        title: "检查展开无灰框",
        status: "running",
      }),
    },
  });
  await app.host.send("anna.event", {
    seqId: 9902,
    type: "taskCard.created",
    payload: {
      card: makeCard({
        id: "tc_160",
        projectId: projId,
        seq: 160,
        code: "C-160",
        title: "桌面端发版卡",
        status: "released",
        releaseId: "rel_desk_1",
      }),
    },
  });
  await app.host.send("anna.event", {
    seqId: 9903,
    type: "release.updated",
    payload: {
      release: makeRelease({
        id: "rel_desk_1",
        projectId: projId,
        seq: 10,
        code: "R-010",
        version: "v0.14.0",
        profileId: "desktop",
        profileName: "Desktop",
        channels: ["desktop"],
        cardIds: ["tc_160"],
        targetCommit: "abcdef123456",
        summaryMd: "桌面端首版发版摘要",
        releasedAt: now - 3600_000,
      }),
    },
  });
  await app.host.send("anna.event", {
    seqId: 9904,
    type: "release.updated",
    payload: {
      release: makeRelease({
        id: "rel_mob_2",
        projectId: projId,
        seq: 11,
        code: "R-011",
        version: "v0.14.1",
        profileId: "mobile",
        profileName: "Mobile",
        channels: ["mobile"],
        cardIds: [],
        targetCommit: "9876543fedcb",
        summaryMd: "移动端遥控发版摘要",
        releasedAt: now - 600_000,
      }),
    },
  });

  // 2. Expanded task card has transparent background (no nested heavy gray box) and preserves left indent aligned to C-xxx
  await app.press("id:briefing-v2-card-row-tc_169");
  await app.waitUntil(() => app.layout("id:briefing-v2-card-detail-tc_169") !== null);
  const expandedCardStyle = app.viewStyle("id:briefing-v2-card-tc_169") as Record<string, unknown> | null;
  const bg = expandedCardStyle?.backgroundColor;
  expect(bg === undefined || bg === null || bg === "transparent" || bg === "#00000000").toBe(true);
  const statusSlotBox = app.layout("id:briefing-v2-card-status-slot-tc_169")!;
  const codeBox = app.layout("id:briefing-v2-card-code-tc_169")!;
  const chkIconBox = app.layout("id:briefing-v2-chk-icon-tc_169-chk_1")!;
  const engToggleBox = app.layout("id:briefing-v2-card-eng-toggle-tc_169")!;
  expect(statusSlotBox && codeBox && chkIconBox && engToggleBox).toBeTruthy();
  expect(chkIconBox.x).toBeGreaterThan(statusSlotBox.x + 12);
  expect(Math.abs(chkIconBox.x - codeBox.x)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(engToggleBox.x - codeBox.x)).toBeLessThanOrEqual(1.5);

  // 3. C-192 removes flat C-186 version history block & standalone plan queue; timeline drills horizontally instead
  expect(app.layout("id:briefing-v2-version-history-toggle")).toBeNull();
  expect(app.layout("id:briefing-v2-version-history-panel")).toBeNull();
  expect(app.layout(`id:briefing-v2-version-timeline-btn-${projId}`)).not.toBeNull();

  // 4. Plan updates never render standalone Queued Plan Steps section (removed in C-192)
  await app.host.send("anna.event", {
    seqId: 9905,
    type: "plan.updated",
    payload: {
      plan: {
        id: "plan_batch1",
        projectId: projId,
        title: "桌面体验批 1",
        goalPrompt: "落地三组体验升级",
        version: 1,
        replanCount: 0,
        status: "active",
        createdAt: now,
        updatedAt: now,
      },
      steps: [
        {
          id: "step_ready_1",
          planId: "plan_batch1",
          projectId: projId,
          stepCode: "S1",
          title: "接入远程节点",
          specMd: "",
          executionMode: "single",
          preferredCli: "antigravity",
          fanoutClis: null,
          dependsOn: [],
          allowedPaths: [],
          verifyCmd: null,
          subAgentId: null,
          arenaId: null,
          sortOrder: 1,
          status: "ready",
          createdAt: now,
          updatedAt: now,
        },
      ],
    },
  });
  expect(app.layout("id:briefing-v2-plan-queue-section")).toBeNull();

  // 5. External human-intervention blocker (`kind: "user_action"`) in Pending Decisions resolves directly
  await app.host.send("anna.event", {
    seqId: 9907,
    type: "decision.created",
    payload: {
      card: {
        id: "dec_user_action_1",
        seqId: 101,
        projectId: projId,
        subAgentId: "sa-1",
        sourceKind: "mcp_ask",
        category: "external_blocker",
        riskLevel: "medium",
        kicker: "EXTERNAL BLOCKER",
        title: "远端构建机处于休眠状态",
        description: "无法连接 Mac Studio 执行打包",
        commandPreview: null,
        kind: "user_action",
        actionHint: "请先唤醒实验室 Mac 并解锁屏幕，然后点击继续",
        actionKind: "human_action",
        options: [
          {
            id: "continue",
            label: "我已处理，继续",
            sub: "唤醒后继续打包",
            rec: true,
          },
        ],
        recommendedOptionId: "continue",
        status: "pending",
        chosenOptionId: null,
        resolvedFromChannel: null,
        trustFingerprint: null,
        memoryEntryId: null,
        createdAt: now,
        resolvedAt: null,
      },
    },
  });

  expect(app.layout("id:overview-pending-dec_user_action_1")).not.toBeNull();
  expect(app.layout("id:overview-pending-user-action-badge-dec_user_action_1")).not.toBeNull();
  expect(app.layout("id:overview-pending-action-hint-dec_user_action_1")).not.toBeNull();
  expect(app.layout("id:overview-resolve-user-action-dec_user_action_1")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("需人工介入");
  expect(app.texts().join("\n")).toContain("请先唤醒实验室 Mac 并解锁屏幕，然后点击继续");

  await app.press("id:overview-resolve-user-action-dec_user_action_1");
  await app.waitUntil(() => app.layout("id:overview-pending-dec_user_action_1") === null);
  expect(
    rpcCalls.some(
      (c) =>
        c.method === "decision.resolve" &&
        c.params.decisionId === "dec_user_action_1" &&
        c.params.optionId === "continue",
    ),
  ).toBe(true);
});

test("C-186 · SettingsOrchestrationTab renders Team Matrix section header matching Global Orchestration Preferences", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1280,
    height: 1500,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-orchestration");

  const matrixHeader = app.layout("id:orchestration-matrix-header");
  const matrixTopBar = app.layout("id:matrix-top-bar");
  const globalHeader = app.layout("id:orchestration-global-header");

  expect(matrixHeader).not.toBeNull();
  expect(matrixTopBar).not.toBeNull();
  expect(globalHeader).not.toBeNull();

  // Matrix header sits directly above the group slicer top bar, with identical height & left alignment to Global Prefs header
  expect(matrixHeader!.y + matrixHeader!.height).toBeLessThanOrEqual(matrixTopBar!.y + 1);
  expect(Math.abs(matrixHeader!.x - globalHeader!.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(matrixHeader!.height - globalHeader!.height)).toBeLessThanOrEqual(1);
  expect(app.texts().join("\n")).toContain("团队编排矩阵");
  expect(app.texts().join("\n")).toContain("全局编排偏好");
});
