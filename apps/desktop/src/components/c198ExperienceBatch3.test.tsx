import { signal } from "nsh";
import { expect, open, test } from "nsh/test";
import {
  createSideThreadController,
  type SideThreadDTO,
} from "../client/sideThreadStore";
import {
  formatRemotePeerBriefingGroupLabel,
  normalizeRemotePeerDisplayPrefs,
  type RemotePeerBriefingDTO,
  type RemotePeerDTO,
  type RemotePeerMainChatDTO,
} from "../client/types";
import { en, zh } from "../i18n";
import {
  computeMatteGrainGrid,
  MATTE_GRAIN_MAX_COLS,
  MATTE_GRAIN_MAX_ROWS,
} from "./MatteGrainOverlay";
import {
  clampMatteGrainOpacity,
  clearMatteGrainTileCache,
  DEFAULT_MATTE_GRAIN_CONFIG,
  formatMatteGrainOpacity,
  getMatteGrainTile,
  getMatteGrainTileCacheSize,
  parseMatteGrainConfig,
  parseMatteGrainOpacityInput,
  serializeMatteGrainConfig,
} from "../theme/matteGrain";

test("C-198 · pure helpers: remote displayPrefs, matteGrain config/PNG tile cache, and zh/en i18n parity", () => {
  // 1. Remote peer prefs & briefing group label
  expect(normalizeRemotePeerDisplayPrefs(undefined)).toEqual({
    onlyMainChat: false,
    mergeBriefing: false,
    displayTarget: "right",
  });
  expect(
    normalizeRemotePeerDisplayPrefs({
      onlyMainChat: true,
      mergeBriefing: true,
      displayTarget: "center",
    }),
  ).toEqual({
    onlyMainChat: true,
    mergeBriefing: true,
    displayTarget: "center",
  });
  expect(formatRemotePeerBriefingGroupLabel("Mac Studio")).toBe("远程节点 · Mac Studio");
  expect(formatRemotePeerBriefingGroupLabel("   ")).toBe("远程节点 · Remote");

  // 2. Matte grain config clamp & round-trip persistence parser
  expect(clampMatteGrainOpacity(-10)).toBe(0);
  expect(clampMatteGrainOpacity(18.4)).toBe(18);
  expect(clampMatteGrainOpacity(99)).toBe(35);
  expect(formatMatteGrainOpacity(22)).toBe("22%");
  expect(parseMatteGrainOpacityInput("28%", 12)).toBe(28);
  expect(parseMatteGrainOpacityInput("50", 12)).toBe(35);
  expect(parseMatteGrainOpacityInput("invalid", 12)).toBe(12);

  const serialized = serializeMatteGrainConfig({
    enabled: true,
    opacity: 24,
    density: "film",
    scope: "sidebar",
  });
  expect(parseMatteGrainConfig(serialized)).toEqual({
    enabled: true,
    opacity: 24,
    density: "film",
    scope: "sidebar",
  });
  expect(parseMatteGrainConfig("not-json")).toEqual(DEFAULT_MATTE_GRAIN_CONFIG);

  // 3. Pre-generated PNG noise tile cache: valid PNG magic header + 100% cache hit + C-223 anti-Moiré & 4K grid coverage
  clearMatteGrainTileCache();
  expect(getMatteGrainTileCacheSize()).toBe(0);
  const fineDark1 = getMatteGrainTile("fine", "dark");
  const fineDark2 = getMatteGrainTile("fine", "dark");
  expect(fineDark1).toBe(fineDark2);
  expect(fineDark1.pixelated).toBe(false);
  expect(fineDark1.tileSize).toBe(256);
  expect(fineDark1.tileSize % fineDark1.blockSize).toBe(0);
  expect(fineDark1.tileSize % 32).toBe(0);
  expect(fineDark1.dataUrl.startsWith("data:image/png;base64,")).toBe(true);
  // PNG signature `\x89PNG\r\n\x1a\n` base64 prefix is `iVBORw0KGgo`
  expect(fineDark1.dataUrl.slice("data:image/png;base64,".length, "data:image/png;base64,".length + 11)).toBe(
    "iVBORw0KGgo",
  );
  expect(getMatteGrainTileCacheSize()).toBe(1);

  const standardDark = getMatteGrainTile("standard", "dark");
  expect(standardDark.pixelated).toBe(false);
  expect(standardDark.tileSize).toBe(256);
  expect(standardDark.tileSize % standardDark.blockSize).toBe(0);
  expect(standardDark.tileSize % 32).toBe(0);

  const filmLight = getMatteGrainTile("film", "light");
  expect(filmLight.pixelated).toBe(false);
  expect(filmLight.tileSize).toBe(288);
  expect(filmLight.tileSize % filmLight.blockSize).toBe(0);
  expect(filmLight.tileSize % 32).toBe(0);
  expect(filmLight.dataUrl).not.toBe(fineDark1.dataUrl);
  expect(getMatteGrainTileCacheSize()).toBe(3);

  // Grid coverage covers 4K displays seamlessly without cutoff and clamps cleanly at MAX_COLS / MAX_ROWS
  expect(MATTE_GRAIN_MAX_COLS).toBeGreaterThanOrEqual(24);
  expect(MATTE_GRAIN_MAX_ROWS).toBeGreaterThanOrEqual(16);
  const grid4k = computeMatteGrainGrid(3840, 2160, fineDark1.tileSize);
  expect(grid4k).toEqual({ cols: 15, rows: 9 });
  expect(grid4k.cols * fineDark1.tileSize).toBeGreaterThanOrEqual(3840);
  expect(grid4k.rows * fineDark1.tileSize).toBeGreaterThanOrEqual(2160);
  expect(computeMatteGrainGrid(99999, 99999, fineDark1.tileSize)).toEqual({
    cols: MATTE_GRAIN_MAX_COLS,
    rows: MATTE_GRAIN_MAX_ROWS,
  });

  // 4. zh/en i18n parity for all new C-198 keys
  const requiredKeys = [
    "sideThread.modelFollowMain",
    "sideThread.modelFollowMainHint",
    "sideThread.modelSwitchA11y",
    "sideThread.modelPopoverTitle",
    "remoteNodes.prefsBtnA11y",
    "remoteNodes.prefOnlyMainChat",
    "remoteNodes.prefMergeBriefing",
    "remoteNodes.prefTargetRight",
    "remoteNodes.prefTargetCenter",
    "remoteNodes.centerBackToLocal",
    "remoteNodes.mainChatTitle",
    "remoteNodes.briefingGroupOpenBtn",
    "settings.matteGrainLabel",
    "settings.matteGrainOpacityLabel",
    "settings.matteGrainDensityLabel",
    "settings.matteGrainScopeLabel",
  ] as const;
  for (const key of requiredKeys) {
    expect((zh as Record<string, string>)[key]?.length).toBeGreaterThan(0);
    expect((en as Record<string, string>)[key]?.length).toBeGreaterThan(0);
  }
});

test("C-198 chk_109 · sideThreadStore per-thread model override passes cliDriver & modelId on create and send", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let seq = 1;
  const parentKey = signal<string | null>("anna:global");

  const makeThread = (overrides: Partial<SideThreadDTO> = {}): SideThreadDTO => ({
    id: overrides.id ?? `side-${seq++}`,
    parentConversationKey: "anna:global",
    slotIndex: overrides.slotIndex ?? 1,
    title: overrides.title ?? "Side #1",
    status: "idle",
    activeTurnId: null,
    lastError: null,
    cliDriver: overrides.cliDriver ?? "antigravity",
    modelId: overrides.modelId ?? "gemini-4-neon",
    messages: overrides.messages ?? [],
    createdAt: 100,
    updatedAt: 100,
    ...overrides,
  });

  const ctrl = createSideThreadController({
    callRpc: async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
      calls.push({ method, params: params ?? {} });
      if (method === "sideThread.create") {
        return {
          thread: makeThread({
            cliDriver: (params?.cliDriver as SideThreadDTO["cliDriver"]) ?? "antigravity",
            modelId: (params?.modelId as string | undefined) ?? "gemini-4-neon",
          }),
        } as T;
      }
      if (method === "sideThread.close") {
        return { closed: true, threadId: String(params?.threadId), parentConversationKey: "anna:global" } as T;
      }
      if (method === "sideThread.send") {
        const th = makeThread({
          id: String(params?.threadId),
          cliDriver: (params?.cliDriver as SideThreadDTO["cliDriver"]) ?? "codex",
          modelId: (params?.modelId as string | undefined) ?? "gpt-5.3-codex",
          messages: [{ id: "m1", role: "user", text: String(params?.text ?? ""), createdAt: 101 }],
        });
        return { thread: th, message: th.messages[0], turnId: "turn-1" } as T;
      }
      return {} as T;
    },
    isDemoMode: () => false,
    activeParentKey: () => parentKey(),
    defaultCliDriver: () => "antigravity",
    defaultModelId: () => "gemini-4-neon",
  });

  // 1. Default create follows main agent (no override recorded)
  const t1 = await ctrl.createSideThread();
  expect(t1).not.toBeNull();
  expect(ctrl.activeSideThreadModelOverride()).toBeNull();

  // 2. Switching model on an empty thread closes & recreates with explicit cliDriver/modelId
  const recreated = await ctrl.setSideThreadModelOverride(t1!.id, {
    cliDriver: "codex",
    modelId: "gpt-5.3-codex",
  });
  expect(recreated).not.toBeNull();
  expect(ctrl.activeSideThreadModelOverride()).toEqual({
    cliDriver: "codex",
    modelId: "gpt-5.3-codex",
  });
  const createCall = calls.filter((c) => c.method === "sideThread.create").at(-1);
  expect(createCall?.params.cliDriver).toBe("codex");
  expect(createCall?.params.modelId).toBe("gpt-5.3-codex");

  // 3. Sending forwards cliDriver & modelId
  await ctrl.sendSideThreadMessage({
    threadId: recreated!.id,
    text: "帮我查一下这个报错",
  });
  const sendCall = calls.find((c) => c.method === "sideThread.send");
  expect(sendCall?.params.cliDriver).toBe("codex");
  expect(sendCall?.params.modelId).toBe("gpt-5.3-codex");

  // 4. Switching model on a thread with existing messages preserves history & updates override
  const switched = await ctrl.setSideThreadModelOverride(recreated!.id, {
    cliDriver: "antigravity",
    modelId: "gemini-3-flash",
  });
  expect(switched?.messages.length).toBe(1);
  expect(ctrl.activeSideThreadModelOverride()).toEqual({
    cliDriver: "antigravity",
    modelId: "gemini-3-flash",
  });

  // 5. Resetting to null restores follow-main state
  await ctrl.setSideThreadModelOverride(recreated!.id, null);
  expect(ctrl.activeSideThreadModelOverride()).toBeNull();
});

test("C-198 chk_108 · Remote peer 3 prefs (onlyMainChat / mergeBriefing / center stage) + live main chat & remote Briefing group", async () => {
  const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let peerPrefs = {
    onlyMainChat: false,
    mergeBriefing: false,
    displayTarget: "right" as "right" | "center",
  };

  const buildPeer = (): RemotePeerDTO => ({
    id: "peer_mac_studio",
    hostId: "host_mac_studio",
    hostName: "Mac-Studio-Pro",
    customName: "Mac Studio",
    connectionMode: "lan",
    lanUrl: "http://192.168.1.90:48219",
    relayUrl: null,
    status: "online",
    activeTransport: "lan",
    lastSeenAt: Date.now(),
    lastError: null,
    createdAt: Date.now() - 60_000,
    projectCount: 1,
    activeWorkerCount: 1,
    activeWorkersCount: 1,
    latencyMs: 9,
    remoteVersion: "0.16.0",
    displayPrefs: { ...peerPrefs },
  });

  const sampleMainChat: RemotePeerMainChatDTO = {
    peerId: "peer_mac_studio",
    hostId: "host_mac_studio",
    hostName: "Mac-Studio-Pro",
    customName: "Mac Studio",
    status: "online",
    activeTransport: "lan",
    ok: true,
    degraded: false,
    error: null,
    fetchedAt: Date.now(),
    latencyMs: 9,
    annaStatus: "idle",
    busy: false,
    queuedCount: 0,
    messages: [
      {
        id: "rmsg_1",
        seqId: 1,
        channel: "anna",
        projectId: null,
        subAgentId: null,
        meetingId: null,
        senderKind: "human",
        senderName: "VILLA",
        subtag: null,
        tone: null,
        contentMd: "检查 Mac 构建机磁盘空间",
        reviewLoc: null,
        decisionId: null,
        meta: null,
        createdAt: Date.now() - 5000,
      },
      {
        id: "rmsg_2",
        seqId: 2,
        channel: "anna",
        projectId: null,
        subAgentId: null,
        meetingId: null,
        senderKind: "anna",
        senderName: "ANNA (Mac Studio)",
        subtag: null,
        tone: null,
        contentMd: "当前剩余 **428 GB**，可正常打包。",
        reviewLoc: null,
        decisionId: null,
        meta: null,
        createdAt: Date.now() - 2000,
      },
    ],
    hasMore: false,
  };

  const sampleBriefing: RemotePeerBriefingDTO = {
    peerId: "peer_mac_studio",
    hostId: "host_mac_studio",
    hostName: "Mac-Studio-Pro",
    customName: "Mac Studio",
    displayName: "Mac Studio",
    groupLabel: "远程节点 · Mac Studio",
    status: "online",
    activeTransport: "lan",
    ok: true,
    degraded: false,
    error: null,
    fetchedAt: Date.now(),
    latencyMs: 9,
    activeCards: [
      {
        id: "rtc_1",
        projectId: "rproj_ios",
        projectName: "IOS-APP",
        code: "C-301",
        workerCode: "IOS-WORKER",
        title: "Xcode 16 签名归档验证",
        status: "running",
        checkedCount: 2,
        totalItems: 3,
        diffAdd: 40,
        diffDel: 12,
        verifyPassed: null,
        createdAt: Date.now() - 10_000,
        updatedAt: Date.now(),
      },
    ],
    pendingReleases: [
      {
        projectId: "rproj_ios",
        projectName: "IOS-APP",
        pendingCardCount: 2,
        pendingCards: [],
        releasing: false,
        channels: [],
        latestReleaseVersion: "v2.4.0",
      },
    ],
    counts: {
      running: 1,
      review: 0,
      failed: 0,
      blocked: 0,
      waiting: 0,
      pendingReleaseProjects: 1,
      pendingReleaseCards: 2,
    },
  };

  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 980,
    platform: "windows",
    host: {
      params: {},
      handlers: {
        "anna.rpc": (payload: unknown) => {
          const rec = payload as { method?: string; params?: Record<string, unknown> } | null;
          if (rec?.method) {
            rpcCalls.push({ method: rec.method, params: rec.params ?? {} });
          }
          if (rec?.method === "remote.updatePeerPrefs") {
            const p = rec.params ?? {};
            if (typeof p.onlyMainChat === "boolean") peerPrefs.onlyMainChat = p.onlyMainChat;
            if (typeof p.mergeBriefing === "boolean") peerPrefs.mergeBriefing = p.mergeBriefing;
            if (p.displayTarget === "right" || p.displayTarget === "center") {
              peerPrefs.displayTarget = p.displayTarget;
            }
            const next = buildPeer();
            return { ok: true, result: { peer: next, peers: [next] } };
          }
          if (rec?.method === "remote.getPeerMainChat") {
            return { ok: true, result: { chat: sampleMainChat } };
          }
          if (rec?.method === "remote.getPeerBriefing") {
            return {
              ok: true,
              result: {
                briefing: peerPrefs.mergeBriefing ? sampleBriefing : null,
                peers: peerPrefs.mergeBriefing ? [sampleBriefing] : [],
                fetchedAt: Date.now(),
              },
            };
          }
          if (rec?.method === "remote.getPeerOverview") {
            return {
              ok: true,
              result: {
                overview: {
                  peerId: "peer_mac_studio",
                  hostId: "host_mac_studio",
                  hostName: "Mac-Studio-Pro",
                  customName: "Mac Studio",
                  status: "online",
                  activeTransport: "lan",
                  fetchedAt: Date.now(),
                  health: { ok: true, version: "0.16.0", uptimeMs: 120_000, latencyMs: 9 },
                  projects: [{ id: "rproj_ios", name: "IOS-APP", status: "active", activeWorkers: 1, totalWorkers: 1 }],
                  workers: [{ id: "rw1", projectId: "rproj_ios", code: "IOS-WORKER", role: "build", status: "running", taskTitle: "Archive" }],
                  activeWorkersCount: 1,
                },
              },
            };
          }
          return { ok: true, result: {} };
        },
      },
    },
  });

  // Push remote peer via live WS event
  await app.host.send("anna.event", {
    seqId: 9901,
    type: "remote.peersUpdated",
    payload: { peers: [buildPeer()] },
  });
  await app.waitUntil(() => app.layout("id:sidebar-remote-peer-peer_mac_studio") !== null);

  // 1. Open peer in right pane (default displayTarget === "right")
  await app.press("id:sidebar-remote-peer-peer_mac_studio");
  await app.waitUntil(() => app.layout("id:right-remote-peer-pane") !== null);
  expect(app.layout("id:remote-peer-prefs-bar")).not.toBeNull();
  expect(app.layout("id:remote-peer-metrics-row")).not.toBeNull();
  expect(app.layout("id:remote-peer-projects-card")).not.toBeNull();
  expect(app.layout("id:remote-peer-main-chat-view")).not.toBeNull();

  // 2. Toggle `onlyMainChat` -> hides metrics, projects & workers, keeps main chat view
  await app.press("id:remote-peer-pref-only-main-chat");
  await app.waitUntil(() => app.layout("id:remote-peer-only-main-header") !== null);
  expect(app.layout("id:remote-peer-metrics-row")).toBeNull();
  expect(app.layout("id:remote-peer-projects-card")).toBeNull();
  expect(app.layout("id:remote-peer-workers-card")).toBeNull();
  expect(app.layout("id:remote-peer-main-chat-view")).not.toBeNull();

  // Live streaming delta event updates remote main chat view in real time
  await app.host.send("anna.event", {
    seqId: 9902,
    type: "remote.peerMainChatEvent",
    payload: {
      peerId: "peer_mac_studio",
      hostId: "host_mac_studio",
      hostName: "Mac-Studio-Pro",
      kind: "delta",
      delta: { turnId: "rt-1", senderName: "ANNA (Mac Studio)", textDelta: "正在校验签名证书…" },
    },
  });
  await app.waitUntil(() => app.layout("id:remote-peer-chat-stream") !== null);
  expect(app.texts().join("\n")).toContain("正在校验签名证书");

  // 3. Toggle `mergeBriefing` -> Briefing V2 renders separate 「远程节点 · Mac Studio」 group
  await app.press("id:remote-peer-pref-merge-briefing");
  // Switch to center stage (`displayTarget: "center"`) -> moves peer into CenterStage & opens Briefing in right pane
  await app.press("id:remote-peer-pref-target-center");
  await app.waitUntil(() => app.layout("id:center-remote-peer-pane") !== null);
  expect(app.layout("id:remote-peer-center-back-btn")).not.toBeNull();

  // Right pane switched back to Briefing overview and displays the remote group!
  await app.waitUntil(() => app.layout("id:briefing-v2-remote-peer-group-peer_mac_studio") !== null);
  const allTexts = app.texts().join("\n");
  expect(allTexts).toContain("远程节点 · Mac Studio");

  // 4. Click Back to Local ANNA returns center stage to local chat
  await app.press("id:remote-peer-center-back-btn");
  await app.waitUntil(() => app.layout("id:center-remote-peer-pane") === null);

  // 5. Sidebar prefs gear button opens context menu with all 3 preferences
  await app.press("id:sidebar-remote-peer-prefs-btn-peer_mac_studio");
  await app.waitUntil(() => app.layout("id:sidebar-remote-peer-menu-only-main-peer_mac_studio") !== null);
  expect(app.layout("id:sidebar-remote-peer-menu-merge-briefing-peer_mac_studio")).not.toBeNull();
  expect(app.layout("id:sidebar-remote-peer-menu-target-center-peer_mac_studio")).not.toBeNull();
});

test("C-198 chk_109 & chk_110 · /side top-bar mini model switcher & Settings Appearance Matte Grain live tuning", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 980,
    platform: "windows",
  });

  // --- Part A: `/side` RightPane Full Composer model switcher (opened via Sidebar Rail below Chat) ---
  await app.waitUntil(() => app.layout("id:rail-sidechat-btn") !== null);
  await app.press("id:rail-sidechat-btn");
  await app.waitUntil(() => app.layout("id:side-chat-pane") !== null);
  expect(app.layout("id:side-composer-model-btn")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("跟随主 Agent");

  // Open full ModelPicker popover and switch to another available model
  await app.press("id:side-composer-model-btn");
  await app.waitUntil(() => app.layout("id:side-composer-model-popover") !== null);
  expect(app.layout("id:side-composer-model-follow-main")).not.toBeNull();
  expect(app.layout("id:side-picker-model-picker")).not.toBeNull();

  // Switch to another model present in demo providers via embedded ModelPicker
  const optCandidates = [
    "id:side-picker-model-claude-sonnet-4.6",
    "id:side-picker-model-claude-haiku-4.5",
    "id:side-picker-model-gemini-4-flash",
    "id:side-picker-model-gemini-4-carbon",
  ];
  const pickTarget = optCandidates.find((sel) => app.layout(sel) !== null);
  expect(pickTarget).toBeDefined();
  await app.press(pickTarget!);
  await app.waitUntil(() => app.layout("id:side-composer-model-popover") === null);

  // Create a second parallel thread (`#2`) — it stays at default "Follow main" independently
  await app.press("id:side-pane-new-btn");
  await app.waitUntil(() => app.texts().join("\n").includes("跟随主 Agent"));

  // --- Part B: Settings → Appearance Matte Grain controls & zero-node-when-off overlay ---
  expect(app.layout("id:matte-grain-overlay-workbench")).toBeNull();
  expect(app.layout("id:matte-grain-overlay-sidebar")).toBeNull();

  await app.press("id:topbar-settings-btn");
  await app.waitUntil(() => app.layout("id:settings-tab-guardrails") !== null);
  await app.press("id:settings-tab-guardrails");
  await app.waitUntil(() => app.layout("id:settings-row-matte-grain") !== null);

  // Enable Matte Grain -> workbench overlay mounts & tuning controls appear
  await app.press("id:settings-matte-grain-on");
  await app.waitUntil(() => app.layout("id:settings-matte-grain-controls") !== null);
  await app.waitUntil(() => app.layout("id:matte-grain-overlay-workbench") !== null);
  expect(app.layout("id:matte-grain-overlay-sidebar")).toBeNull();

  // Tune opacity preset (22%) and density (film)
  await app.press("id:settings-matte-grain-opacity-preset-22");
  await app.press("id:settings-matte-grain-density-film");
  await app.waitUntil(
    () => app.accessibility("id:matte-grain-overlay-workbench")?.value === "film:22:workbench",
  );

  // Switch scope to Sidebar Only -> workbench overlay unmounts, sidebar overlay mounts
  await app.press("id:settings-matte-grain-scope-sidebar");
  await app.waitUntil(() => app.layout("id:matte-grain-overlay-sidebar") !== null);
  expect(app.layout("id:matte-grain-overlay-workbench")).toBeNull();
  expect(app.accessibility("id:matte-grain-overlay-sidebar")?.value).toBe("film:22:sidebar");

  // Disable Matte Grain -> zero overlay nodes mounted
  await app.press("id:settings-matte-grain-off");
  await app.waitUntil(() => app.layout("id:matte-grain-overlay-sidebar") === null);
  expect(app.layout("id:settings-matte-grain-controls")).toBeNull();
});

test("C-198 · Layout regressions: OverviewPane user_action card & BriefingV2Board Ready-to-Release header have zero overlap and zero clipping", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1200,
    height: 980,
    platform: "windows",
  });

  // Wait for Briefing overview pane to mount
  await app.waitUntil(() => app.layout("id:briefing-v2-board") !== null);

  // 1. Inject a `user_action` decision card with a long primary button label
  const longDecisionId = "dec_c198_user_action_overlap";
  await app.host.send("anna.event", {
    seqId: 9950,
    type: "decision.created",
    payload: {
      card: {
        id: longDecisionId,
        seqId: 201,
        projectId: "proj-app-core",
        subAgentId: "sa-1",
        sourceKind: "mcp_ask",
        category: "external_blocker",
        riskLevel: "medium",
        kicker: "EXTERNAL BLOCKER",
        title: "需要外部人工解锁授权后继续执行发布流水线",
        description: "请在另一台主机确认安全弹窗并完成 Apple Notarization 授权。",
        commandPreview: null,
        kind: "user_action",
        actionHint: "请在终端完成解锁后点击下方续跑按钮",
        actionKind: "human_action",
        options: [
          { id: "continue", label: "已唤醒并解锁授权，立即续跑", sub: "解锁后继续", rec: true },
        ],
        recommendedOptionId: "continue",
        status: "pending",
        chosenOptionId: null,
        resolvedFromChannel: null,
        trustFingerprint: null,
        memoryEntryId: null,
        createdAt: Date.now(),
        resolvedAt: null,
      },
    },
  });

  await app.waitUntil(() => app.layout(`id:overview-pending-${longDecisionId}`) !== null);
  const uaCard = app.layout(`id:overview-pending-${longDecisionId}`)!;
  const uaBadge = app.layout(`id:overview-pending-user-action-badge-${longDecisionId}`)!;
  const uaFollowup = app.layout(`id:overview-followup-decision-${longDecisionId}`)!;
  const uaResolve = app.layout(`id:overview-resolve-user-action-${longDecisionId}`)!;
  expect(uaBadge).not.toBeNull();
  expect(uaFollowup).not.toBeNull();
  expect(uaResolve).not.toBeNull();

  // Assert buttons sit strictly BELOW the badge row (zero overlap!) and inside the card width
  expect(uaFollowup.y).toBeGreaterThanOrEqual(uaBadge.y + uaBadge.height - 1);
  expect(uaResolve.y).toBeGreaterThanOrEqual(uaBadge.y + uaBadge.height - 1);
  expect(uaResolve.x + uaResolve.width).toBeLessThanOrEqual(uaCard.x + uaCard.width + 2);

  // 2. Verify BriefingV2Board Ready-to-Release 2-row project header (zero overlap & zero right-edge clipping)
  await app.host.send("anna.event", {
    seqId: 9951,
    type: "release.updated",
    payload: {
      release: {
        id: "rel_c198_prev",
        projectId: "proj-app-core",
        seq: 16,
        code: "R-016",
        version: "v1.6.0",
        status: "released",
        profileId: "desktop",
        profileName: "Desktop",
        channels: ["desktop", "website"],
        cardIds: [],
        untrackedCommits: [],
        prevReleaseCommit: null,
        targetCommit: "1111aaaa",
        artifacts: [],
        summaryMd: "上一正式版",
        releaseAgentId: null,
        errorMessage: null,
        createdAt: Date.now() - 120_000,
        updatedAt: Date.now() - 60_000,
        releasedAt: Date.now() - 60_000,
        archivedAt: null,
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 9952,
    type: "taskCard.created",
    payload: {
      card: {
        id: "tc_c198_rel_layout",
        projectId: "proj-app-core",
        seq: 198,
        code: "C-198",
        subAgentId: "sa-1",
        workerCode: "UI-POLISH",
        fromCardId: null,
        releaseId: null,
        kind: "code",
        title: "待发布项目头两行防重叠验证",
        goalSummary: "验证版本号与去发版按钮零重叠零裁切",
        items: [{ id: "chk_1", title: "完成", checked: true, updatedAt: Date.now() }],
        feedbackMd: "done",
        livePhase: null,
        liveSummary: null,
        status: "merged_unreleased",
        baseCommit: "1111aaaa",
        headCommit: "2222bbbb",
        commits: ["2222bbbb"],
        mergedCommit: "3333cccc",
        diffAdd: 12,
        diffDel: 4,
        changedFiles: ["apps/desktop/src/components/BriefingV2Board.tsx"],
        verifyPassed: true,
        affectedChannels: ["desktop", "website"],
        releasedChannels: [],
        branch: "wt/ui-polish",
        isolationMode: "worktree",
        cliDriver: "antigravity",
        modelId: "gemini-4-neon",
        thinking: "high",
        allowedPaths: ["apps/desktop/**"],
        createdAt: Date.now() - 10_000,
        updatedAt: Date.now(),
        mergedAt: Date.now() - 5000,
        releasedAt: null,
        archivedAt: null,
      },
    },
  });

  await app.waitUntil(() => app.layout("id:briefing-v2-pending-release-project-proj-app-core") !== null);
  const relCard = app.layout("id:briefing-v2-pending-release-bar")!;
  const relRow = app.layout("id:briefing-v2-pending-release-project-proj-app-core")!;
  const relProjOpen = app.layout("id:briefing-v2-pending-proj-open-proj-app-core")!;
  const relTimelineBtn = app.layout("id:briefing-v2-version-timeline-btn-proj-app-core")!;

  // C-292: left info does not overlap right icon-only timeline button, button stays inside card width, no legacy big button
  expect(relRow.height).toBeLessThanOrEqual(80);
  expect(relProjOpen.x + relProjOpen.width).toBeLessThanOrEqual(relTimelineBtn.x + 1);
  expect(relTimelineBtn.x + relTimelineBtn.width).toBeLessThanOrEqual(relCard.x + relCard.width + 2);
  expect(app.layout("id:briefing-v2-confirm-release-proj-app-core")).toBeNull();
  expect(app.layout("id:briefing-v2-pending-meta-row-proj-app-core")).toBeNull();
});
