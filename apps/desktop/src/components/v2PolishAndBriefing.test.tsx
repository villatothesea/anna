import { expect, open, test } from "nsh/test";
import {
  isEphemeralPreviewUrl,
  sanitizeAttachmentPreviewUrl,
  resolveAttachmentImageSrc,
  isSyntheticAttachmentPlaceholder,
} from "../client/localFs";
import {
  createAnnaStore,
  mergeOptimisticHumanAttachments,
  resolveProjectPinFields,
  sanitizeTaskChecklist,
} from "../client/annaClient";
import { resolveCrispSolarIconSize } from "./Icons";
import {
  formatStreamingStatusText,
  mergeEditedQueueItemIntoComposer,
  resolveInterruptedMessageDisplay,
  STEER_RETRY_HINT_MS,
  STEER_SYNC_FALLBACK_MS,
  stripSteerInterruptedSuffix,
} from "./ChatView";
import {
  computeProjectRunningCount,
  shouldDisplayCliInQuotaPopover,
  sortSidebarProjects,
} from "./LeftSidebar";
import { buildMarkdownTextViewStyles } from "./MarkdownMessage";
import { formatStreamingElapsed } from "./TraceViews";
import { getThemePalette } from "../theme/nord";
import type { AnnaClient, ChatAttachment, DaemonConnectionState, Project, SubAgent } from "../client/types";

const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("Screenshot attachments: resilient URL resolution, synthetic placeholder detection, and optimistic preservation", () => {
  expect(isEphemeralPreviewUrl("blob:http://localhost/abc")).toBe(true);
  expect(isEphemeralPreviewUrl("http://127.0.0.1:48219/api/uploads/x.png")).toBe(false);
  expect(sanitizeAttachmentPreviewUrl("blob:http://localhost/abc")).toBeUndefined();
  expect(sanitizeAttachmentPreviewUrl(SAMPLE_PNG_DATA_URL)).toBe(SAMPLE_PNG_DATA_URL);

  // Local disk file path wins over dead blob: and ephemeral localhost upload URLs
  expect(
    resolveAttachmentImageSrc({
      kind: "image",
      path: "C:\\Users\\test\\.anna\\uploads\\shot.png",
      previewUrl: "blob:http://localhost/dead-blob",
      dataUrl: SAMPLE_PNG_DATA_URL,
    }),
  ).toBe("file:///C:/Users/test/.anna/uploads/shot.png");

  // Falls back cleanly to dataUrl when no local disk path exists
  expect(
    resolveAttachmentImageSrc({
      kind: "image",
      previewUrl: "blob:http://localhost/dead-blob",
      dataUrl: SAMPLE_PNG_DATA_URL,
    }),
  ).toBe(SAMPLE_PNG_DATA_URL);

  // Synthetic attachment placeholders are suppressed when images are attached
  expect(isSyntheticAttachmentPlaceholder("[已发送 1 个附件]")).toBe(true);
  expect(isSyntheticAttachmentPlaceholder("[Sent 2 attachments]")).toBe(true);
  expect(isSyntheticAttachmentPlaceholder("请帮我看看这张报错截图")).toBe(false);

  // Server echo with missing/stripped attachments preserves optimistic image previews without dead blob URLs
  const optimistic: ChatAttachment[] = [
    {
      id: "att-1",
      name: "clip.png",
      mimeType: "image/png",
      kind: "image",
      dataUrl: SAMPLE_PNG_DATA_URL,
      previewUrl: "blob:http://localhost/dead",
    },
  ];
  const mergedWhenEmpty = mergeOptimisticHumanAttachments(optimistic, undefined);
  expect(mergedWhenEmpty?.length).toBe(1);
  expect(mergedWhenEmpty?.[0]?.dataUrl).toBe(SAMPLE_PNG_DATA_URL);
  expect(mergedWhenEmpty?.[0]?.previewUrl).toBeUndefined();

  const mergedWithServerPath = mergeOptimisticHumanAttachments(optimistic, [
    {
      id: "att-server-1",
      name: "clip.png",
      mimeType: "image/png",
      kind: "image",
      path: "C:\\Users\\test\\.anna\\uploads\\clip.png",
    },
  ]);
  expect(mergedWithServerPath?.length).toBe(1);
  expect(mergedWithServerPath?.[0]?.path).toBe("C:\\Users\\test\\.anna\\uploads\\clip.png");
  expect(mergedWithServerPath?.[0]?.dataUrl).toBe(SAMPLE_PNG_DATA_URL);
});

test("Solar icons snap odd pixel sizes to crisp even integers & quota popover filters out signed-out CLIs", () => {
  expect(resolveCrispSolarIconSize(13)).toBe(14);
  expect(resolveCrispSolarIconSize(15)).toBe(16);
  expect(resolveCrispSolarIconSize(16)).toBe(16);
  expect(resolveCrispSolarIconSize(18)).toBe(18);
  expect(resolveCrispSolarIconSize(undefined)).toBe(16);

  // Signed-out Codex (e.g. showing "未登录 / 暂无额度进度条") is strictly filtered out
  expect(
    shouldDisplayCliInQuotaPopover({
      id: "codex",
      acct: { state: "signedOut" },
      usage: {
        available: false,
        source: "unavailable",
        fiveHourPct: null,
        fiveHourSummary: "—",
        fiveHourReset: "—",
        weeklyPct: null,
        weeklySummary: "—",
        weeklyReset: "—",
        checkedAt: "12:00",
      },
      enabled: true,
    }),
  ).toBe(false);

  // Signed-in Claude with valid usage is shown
  expect(
    shouldDisplayCliInQuotaPopover({
      id: "claude",
      acct: { state: "signedIn", email: "user@example.com", tier: "Pro" },
      usage: {
        available: true,
        source: "claude_cli_usage",
        fiveHourPct: 72,
        fiveHourSummary: "72%",
        fiveHourReset: "2h",
        weeklyPct: 59,
        weeklySummary: "59%",
        weeklyReset: "3d",
        checkedAt: "12:00",
      },
      enabled: true,
    }),
  ).toBe(true);

  // Disabled provider is hidden even if signed in
  expect(
    shouldDisplayCliInQuotaPopover({
      id: "claude",
      acct: { state: "signedIn", email: "user@example.com", tier: "Pro" },
      usage: undefined,
      enabled: false,
    }),
  ).toBe(false);
});

test("UI E2E: Screenshot bubble, @项目清单, CenterStage Briefing tab, no ANNA logo in Briefing header, and ProjectSettingsModal", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {} },
  });

  // 1. Briefing toggle moved to LeftSidebar ANNA card right before `+`; removed from TopBar & CenterStage tab bar
  expect(app.layout("id:topbar-briefing-btn")).toBeNull();
  expect(app.layout("id:stage-tab-briefing")).toBeNull();
  expect(app.layout("id:right-pane-briefing-wordmark")).toBeNull();
  const briefingToggle = app.layout("id:sidebar-anna-briefing-toggle");
  const newProjectBtn = app.layout("id:sidebar-new-project");
  expect(briefingToggle && newProjectBtn).toBeTruthy();
  if (briefingToggle && newProjectBtn) {
    expect(briefingToggle.x + briefingToggle.width).toBeLessThanOrEqual(newProjectBtn.x);
  }
  expect(app.texts()).toContain("ANNA的简报");

  // 2. BriefingBoard 3-state metrics (NO queued / 待派单)
  expect(app.layout("id:briefing-metric-queued")).toBeNull();
  expect(app.texts()).not.toContain("待派单");

  // 3. Screenshot bubble renders inline image and suppresses synthetic [已发送 1 个附件] placeholder
  await app.host.send("anna.event", {
    seqId: 9801,
    transient: false,
    ts: Date.now(),
    type: "chat.message",
    payload: {
      message: {
        id: "msg-shot-e2e-1",
        channel: "anna",
        senderKind: "human",
        senderName: "YOU",
        contentMd: "[已发送 1 个附件]",
        createdAt: Date.now(),
        attachments: [
          {
            id: "att-shot-e2e-1",
            name: "ui-bug.png",
            mimeType: "image/png",
            kind: "image",
            dataUrl: SAMPLE_PNG_DATA_URL,
          },
        ],
      },
    },
  });
  const shotPill = app.layout("id:msg-img-bubble-att-shot-e2e-1");
  const shotThumb = app.layout("id:msg-img-thumb-att-shot-e2e-1");
  expect(shotPill).not.toBeNull();
  expect(shotThumb).not.toBeNull();
  if (shotPill && shotThumb) {
    // Compact Composer-style pill (no bulky 168px+ gray frame) + 16x16 square thumb
    expect(shotPill.height).toBeLessThanOrEqual(34);
    expect(shotThumb.width).toBeLessThanOrEqual(20);
    expect(shotThumb.height).toBeLessThanOrEqual(20);
  }
  expect(app.texts().join("\n")).not.toContain("[已发送 1 个附件]");
  // Clicking the compact pill still opens ImageLightbox full preview
  await app.press("id:msg-img-bubble-att-shot-e2e-1");
  expect(app.layout("id:image-lightbox-img")).not.toBeNull();
  await app.press("id:image-lightbox-backdrop");
  expect(app.layout("id:image-lightbox-img")).toBeNull();

  // 4. @项目清单 toolbar button opens project-first mention popover & filters accurately
  expect(app.layout("id:composer-mention-btn")).not.toBeNull();
  await app.press("id:composer-mention-btn");
  expect(app.layout("id:composer-mention-popover")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("@ 项目清单");
  const itemAppCore = app.layout("id:mention-item-app-core");
  const itemAnna = app.layout("id:mention-item-anna");
  expect(itemAppCore && itemAnna).toBeTruthy();
  if (itemAppCore && itemAnna) {
    // Projects appear above @anna in @项目清单
    expect(itemAppCore.y).toBeLessThan(itemAnna.y);
  }
  await app.press("id:mention-item-app-core");
  expect(app.value("id:chat-composer-input")).toContain("@app-core");

  // 5. Project right-click menu has clean 4 items (zero Bot wording) & opens standalone ProjectSettingsModal
  await app.rightClick("id:sidebar-project-collapse-proj-app-core");
  expect(app.layout("id:project-menu-settings-proj-app-core")).not.toBeNull();
  expect(app.layout("id:project-menu-archive-proj-app-core")).not.toBeNull();
  expect(app.layout("id:project-menu-stop-proj-app-core")).not.toBeNull();
  expect(app.layout("id:project-menu-delete-proj-app-core")).not.toBeNull();
  await app.press("id:project-menu-settings-proj-app-core");
  expect(app.layout("id:modal-project-settings-card")).not.toBeNull();
  await app.clear("id:project-settings-name-input");
  await app.type("id:project-settings-name-input", "App-Core-Renamed");
  await app.press("id:modal-project-settings-save");
  expect(app.layout("id:modal-project-settings-card")).toBeNull();
  expect(app.texts()).toContain("App-Core-Renamed");
});

test("Pure helpers: bubble Markdown contrast, steer interrupt dedup, project running count, pin sorting & live elapsed timer", () => {
  // 1. Human bubble Markdown surface uses distinct bgInput / bgBase contrast against bgSurface in both themes
  for (const mode of ["dark", "light"] as const) {
    const pal = getThemePalette(mode, "nord", "frost", "rounded");
    const bubbleStyles = buildMarkdownTextViewStyles(pal, "bubble");
    const codeStyle = bubbleStyles.code as Record<string, unknown>;
    const quoteStyle = bubbleStyles.blockquote as Record<string, unknown>;
    expect(codeStyle.backgroundColor).toBe(pal.bgInput);
    expect(codeStyle.borderColor).toBe(pal.lineDefault);
    // Blockquote is a classic left-bar quotation, not a bordered card.
    expect(quoteStyle.backgroundColor).toBe("transparent");
    expect(quoteStyle.borderWidth).toBe(0);
    expect(quoteStyle.borderLeftWidth).toBe(3);
    expect(quoteStyle.borderLeftColor).toBe(pal.lineStrong);
    expect(quoteStyle.borderRadius).toBe(0);
    // Alerts restate their full box so the quote's bar doesn't leak into them.
    const alertStyle = bubbleStyles.alert as Record<string, unknown>;
    expect(alertStyle.borderWidth).toBe(1);
    expect(alertStyle.borderLeftWidth).toBe(1);
  }

  // 2. Steer interruption suffix stripping (half-width, full-width, English, repeated, empty body, legacy)
  expect(stripSteerInterruptedSuffix("(回复已被插话打断)")).toEqual({ text: "", stripped: true });
  expect(stripSteerInterruptedSuffix("前半段内容（回复已被插话打断）")).toEqual({
    text: "前半段内容",
    stripped: true,
  });
  expect(stripSteerInterruptedSuffix("Partial output\n(Reply interrupted by steer)  ")).toEqual({
    text: "Partial output",
    stripped: true,
  });
  expect(
    resolveInterruptedMessageDisplay({
      kind: "anna",
      text: "(回复已被插话打断)",
      interrupted: "steer",
    }),
  ).toEqual({ bodyText: "", effectiveInterrupted: "steer" });
  expect(
    resolveInterruptedMessageDisplay({
      kind: "captain",
      text: "存量历史消息（回复已被插话打断）",
      interrupted: undefined,
    }),
  ).toEqual({ bodyText: "存量历史消息", effectiveInterrupted: "steer" });
  expect(
    resolveInterruptedMessageDisplay({
      kind: "human",
      text: "保留用户原话(回复已被插话打断)",
      interrupted: undefined,
    }),
  ).toEqual({ bodyText: "保留用户原话(回复已被插话打断)", effectiveInterrupted: undefined });

  // 3. Project running count strictly counts visible active running sub-agents (never ghost project-level streams)
  const mkAgent = (overrides: Partial<SubAgent>): SubAgent =>
    ({
      id: overrides.id ?? "a1",
      code: overrides.code ?? "W1",
      status: overrides.status ?? "running",
      merged: Boolean(overrides.merged),
      archived: Boolean(overrides.archived),
      archivedAt: overrides.archivedAt ?? null,
      discarded: Boolean(overrides.discarded),
    }) as SubAgent;

  const projSample = {
    id: "p1",
    agents: [
      mkAgent({ id: "a1", status: "running" }),
      mkAgent({ id: "a2", status: "review" }),
      mkAgent({ id: "a3", status: "running", archived: true }),
      mkAgent({ id: "a4", status: "running", merged: true }),
      mkAgent({ id: "a5", status: "running", archivedAt: 1700000000000 }),
      mkAgent({ id: "a6", status: "ok" }),
    ],
  };
  expect(computeProjectRunningCount(projSample, false, (a) => a.status === "running")).toBe(1);
  // Project-level streaming never inflates count or causes ghost spinners
  expect(computeProjectRunningCount(projSample, true, (a) => a.status === "running")).toBe(1);
  // Empty project with project-level streaming still reports 0
  expect(computeProjectRunningCount({ id: "p-empty", agents: [] }, true, () => true)).toBe(0);
  // Completed "ok" agent with stale isSubAgentActive=true still excluded
  expect(
    computeProjectRunningCount(
      { id: "p-ok", agents: [mkAgent({ id: "a-ok", status: "ok" })] },
      false,
      () => true,
    ),
  ).toBe(0);

  // 4. Pin field resolution (server authoritative when present; local fallback for legacy daemon)
  expect(resolveProjectPinFields({ pinned: true, pinnedAt: 1700000005000 }, 1700000001000)).toEqual({
    pinned: true,
    pinnedAt: 1700000005000,
  });
  expect(resolveProjectPinFields({ pinned: false, pinnedAt: null }, 1700000001000)).toEqual({
    pinned: false,
    pinnedAt: null,
  });
  expect(resolveProjectPinFields({}, 1700000001000)).toEqual({
    pinned: true,
    pinnedAt: 1700000001000,
  });

  // 5. Sidebar sorting (C-063 unified): running projects strictly first (earliest start time ASC),
  //    then non-running projects preserving pinned (pinnedAt DESC) -> attention-active -> idle
  const mkProj = (id: string, pinned?: boolean, pinnedAt?: number | null): Project =>
    ({ id, name: id, pinned, pinnedAt, agents: [] }) as unknown as Project;
  const sorted = sortSidebarProjects(
    [
      mkProj("running-late", false, null),
      mkProj("review-only", false, null),
      mkProj("idle-pin-old", true, 1000),
      mkProj("idle-1", false, null),
      mkProj("running-early", false, null),
      mkProj("idle-pin-new", true, 2000),
    ],
    {
      isBusyOrActive: (p) =>
        p.id === "running-late" || p.id === "running-early" || p.id === "review-only",
      runningSubAgentCount: (p) =>
        p.id === "running-late" ? 2 : p.id === "running-early" ? 1 : 0,
      runningStartedAt: (p) =>
        p.id === "running-early" ? 1000 : p.id === "running-late" ? 2000 : null,
      pendingCount: () => 0,
    },
  );
  expect(sorted.map((p) => p.id)).toEqual([
    "running-early",
    "running-late",
    "idle-pin-new",
    "idle-pin-old",
    "review-only",
    "idle-1",
  ]);

  // 6. Live streaming elapsed formatter & waiting-for-tool status formatter
  expect(formatStreamingElapsed(0)).toBe("0s");
  expect(formatStreamingElapsed(-500)).toBe("0s");
  expect(formatStreamingElapsed(5_000)).toBe("5s");
  expect(formatStreamingElapsed(72_000)).toBe("1m 12s");
  expect(formatStreamingElapsed(65_000)).toBe("1m 05s");
  expect(formatStreamingElapsed(3_725_000)).toBe("1h 02m 05s");
  expect(
    formatStreamingStatusText({
      sender: "ANNA",
      toolName: "anna_dispatch_to_project",
      locale: "zh",
    }),
  ).toBe("正在等待 anna_dispatch_to_project");
  expect(
    formatStreamingStatusText({
      sender: "",
      toolName: "anna_dispatch_to_project",
      locale: "en",
    }),
  ).toBe("Waiting for anna_dispatch_to_project");
  expect(
    formatStreamingStatusText({
      sender: "ANNA",
      toolName: null,
      locale: "zh",
    }),
  ).toBe("正在思考与生成回复...");
  // Plain-text ANNA brand is dropped (the animated Λ N И Λ wordmark carries it); other senders stay
  expect(formatStreamingStatusText({ sender: "ANNA · 主控", toolName: null, locale: "zh" })).toBe(
    "主控 · 正在思考与生成回复...",
  );
  expect(formatStreamingStatusText({ sender: "FE-WORKER", toolName: null, locale: "zh" })).toBe(
    "FE-WORKER · 正在思考与生成回复...",
  );
  expect(formatStreamingStatusText({ sender: "Annabel", toolName: null, locale: "zh" })).toBe(
    "Annabel · 正在思考与生成回复...",
  );

  // 7. Queue edit backfill preserves text, attachments (with image preview restoration), and existing draft
  expect(STEER_RETRY_HINT_MS).toBe(8_000);
  expect(STEER_SYNC_FALLBACK_MS).toBe(12_000);
  const imgAtt: ChatAttachment = {
    id: "att-q-1",
    name: "bug.png",
    kind: "image",
    mimeType: "image/png",
    dataUrl: SAMPLE_PNG_DATA_URL,
    previewUrl: "blob:http://localhost/expired-id",
  };
  const mergedWithDraft = mergeEditedQueueItemIntoComposer(
    { text: "先检查登录接口", attachments: [imgAtt] },
    "顺便看看日志",
    [imgAtt],
  );
  expect(mergedWithDraft.text).toBe("先检查登录接口\n\n顺便看看日志");
  expect(mergedWithDraft.attachments).toHaveLength(1);
  expect(mergedWithDraft.attachments[0]?.previewUrl).toBe(SAMPLE_PNG_DATA_URL);

  const mergedPlaceholderOnly = mergeEditedQueueItemIntoComposer(
    { text: "[已发送 1 个附件]", attachments: [imgAtt] },
    "",
    [],
  );
  expect(mergedPlaceholderOnly.text).toBe("");
  expect(mergedPlaceholderOnly.attachments).toHaveLength(1);
});

test("Store promoteQueueItem rolls back optimistic steer & refreshes queues on promoted:false or RPC rejection", async () => {
  let serverListener: ((ev: unknown) => void) | undefined;
  let promoteBehavior: "false" | "reject" = "false";
  let listCalls = 0;

  const fakeClient: AnnaClient = {
    wsUrl: "ws://127.0.0.1:50119/ws",
    getRuntimeInfo: () => null,
    async connect(onStateChange, onServerEvent) {
      serverListener = onServerEvent;
      onStateChange("connected" as DaemonConnectionState);
      return "connected";
    },
    disconnect() {},
    sendRpc: () => true,
    async callRpc<T = unknown>(method: string): Promise<T> {
      if (method === "system.hello") {
        return {
          daemonVersion: "1.0.0",
          pid: 1,
          port: 50119,
          seqId: 1,
          syncMode: "full_snapshot",
          snapshot: {
            seqId: 1,
            projects: [],
            globalState: { messages: [] },
            queues: {},
          },
        } as T;
      }
      if (method === "chat.queue.promote") {
        if (promoteBehavior === "reject") {
          throw new Error("RPC timeout");
        }
        return { promoted: false } as T;
      }
      if (method === "chat.queue.list") {
        listCalls += 1;
        return {
          queues: {
            "anna:global": [
              {
                id: "q-1",
                conversationKey: "anna:global",
                channel: "anna",
                projectId: null,
                subAgentId: null,
                text: "排队指令 A",
                mode: "queue",
                createdAt: Date.now(),
              },
            ],
          },
        } as T;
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
  await new Promise((r) => setTimeout(r, 20));

  serverListener?.({
    seqId: 10,
    transient: true,
    ts: Date.now(),
    type: "chat.queueUpdated",
    payload: {
      conversationKey: "anna:global",
      items: [
        {
          id: "q-1",
          conversationKey: "anna:global",
          channel: "anna",
          projectId: null,
          subAgentId: null,
          text: "排队指令 A",
          mode: "queue",
          createdAt: Date.now(),
        },
      ],
    },
  });
  expect(store.activeChatQueue()[0]?.mode).toBe("queue");

  // Case 1: promoted: false -> rolls back immediately & calls chat.queue.list
  promoteBehavior = "false";
  store.promoteQueueItem("q-1");
  expect(store.activeChatQueue()[0]?.mode).toBe("steer");
  await new Promise((r) => setTimeout(r, 20));
  expect(store.activeChatQueue()[0]?.mode).toBe("queue");
  expect(listCalls).toBe(1);

  // Case 2: RPC throws -> rolls back immediately & calls chat.queue.list
  promoteBehavior = "reject";
  store.promoteQueueItem("q-1");
  expect(store.activeChatQueue()[0]?.mode).toBe("steer");
  await new Promise((r) => setTimeout(r, 20));
  expect(store.activeChatQueue()[0]?.mode).toBe("queue");
  expect(listCalls).toBe(2);
});

test("UI E2E: Human Markdown bubble, unified project pulse, pin context menu & sorting, steer dedup, and live elapsed timer", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });
  const postedRpcs = (method: string) =>
    app.host
      .posts()
      .filter((p) => p.name === "anna.rpc")
      .map((p) => p.data as { method: string; params: Record<string, unknown> })
      .filter((d) => d.method === method);

  // 1. CenterStage header cleanup: NO redundant `@anna` handle & NO topbar running spinner
  expect(app.layout("id:stage-heading-handle")).toBeNull();
  expect(app.layout("id:stage-running-spinner")).toBeNull();
  expect(app.texts()).not.toContain("@anna");

  // 1b. Unified project card header matches ANNA master card's [AnnaSpinner + bold count] pulse style
  expect(app.layout("id:sidebar-anna-pulse")).not.toBeNull();
  expect(app.layout("id:sidebar-project-pulse-proj-app-core")).not.toBeNull();
  expect(app.layout("id:sidebar-project-spinner-proj-app-core")).not.toBeNull();
  expect(app.layout("id:sidebar-project-running-count-proj-app-core")).not.toBeNull();
  // Idle Daily-Brief has zero spinner
  expect(app.layout("id:sidebar-project-pulse-proj-daily-brief")).toBeNull();

  // 2. Right-click menu order & pinning: Pin proj-daily-brief moves it strictly above proj-app-core
  const beforeAppCore = app.layout("id:sidebar-project-group-proj-app-core");
  const beforeDaily = app.layout("id:sidebar-project-group-proj-daily-brief");
  expect(beforeAppCore && beforeDaily).toBeTruthy();
  if (beforeAppCore && beforeDaily) {
    expect(beforeAppCore.y).toBeLessThan(beforeDaily.y);
  }

  await app.rightClick("id:sidebar-project-collapse-proj-daily-brief");
  const menuPin = app.layout("id:project-menu-pin-proj-daily-brief");
  const menuSettings = app.layout("id:project-menu-settings-proj-daily-brief");
  const menuArchive = app.layout("id:project-menu-archive-proj-daily-brief");
  const menuStop = app.layout("id:project-menu-stop-proj-daily-brief");
  const menuDelete = app.layout("id:project-menu-delete-proj-daily-brief");
  expect(menuPin && menuSettings && menuArchive && menuStop && menuDelete).toBeTruthy();
  if (menuPin && menuSettings && menuArchive && menuStop && menuDelete) {
    expect(menuPin.y).toBeLessThan(menuSettings.y);
    expect(menuSettings.y).toBeLessThan(menuArchive.y);
    expect(menuArchive.y).toBeLessThan(menuStop.y);
    expect(menuStop.y).toBeLessThan(menuDelete.y);
  }
  expect(app.texts()).toContain("置顶项目");
  expect(app.texts()).toContain("强制停止 (Stop)");

  // Add a second idle project so we verify pinned idle rises above other idle projects while staying below running projects
  await app.host.send("anna.event", {
    seqId: 9899,
    type: "project.created",
    payload: {
      project: {
        id: "proj-idle-extra",
        name: "Idle-Extra",
        slug: "idle-extra",
        rootPath: "E:\\Workspace\\idle-extra",
        botKind: "dev",
        isGitRepo: true,
      },
    },
  });
  await app.press("id:project-menu-pin-proj-daily-brief");
  await app.wait(60);
  expect(app.layout("id:sidebar-project-pinned-proj-daily-brief")).not.toBeNull();
  const afterAppCore = app.layout("id:sidebar-project-group-proj-app-core");
  const afterDaily = app.layout("id:sidebar-project-group-proj-daily-brief");
  const afterIdleExtra = app.layout("id:sidebar-project-group-proj-idle-extra");
  expect(afterAppCore && afterDaily && afterIdleExtra).toBeTruthy();
  if (afterAppCore && afterDaily && afterIdleExtra) {
    // Running project stays pinned in Tier 1 above idle pinned project; pinned idle leads non-running Tier 2
    expect(afterAppCore.y).toBeLessThan(afterDaily.y);
    expect(afterDaily.y).toBeLessThan(afterIdleExtra.y);
  }
  const pinRpc = postedRpcs("project.update").find(
    (r) => r.params.projectId === "proj-daily-brief",
  );
  expect(pinRpc?.params.pinned).toBe(true);

  // Unpin restores normal ordering
  await app.rightClick("id:sidebar-project-collapse-proj-daily-brief");
  expect(app.texts()).toContain("取消置顶");
  await app.press("id:project-menu-pin-proj-daily-brief");
  await app.wait(60);
  expect(app.layout("id:sidebar-project-pinned-proj-daily-brief")).toBeNull();
  const restoredAppCore = app.layout("id:sidebar-project-group-proj-app-core");
  const restoredDaily = app.layout("id:sidebar-project-group-proj-daily-brief");
  if (restoredAppCore && restoredDaily) {
    expect(restoredAppCore.y).toBeLessThan(restoredDaily.y);
  }

  // 3. Human message bubble renders Markdown (bold + inline code + list; no raw `**` tokens)
  await app.host.send("anna.event", {
    seqId: 9901,
    transient: false,
    ts: Date.now(),
    type: "chat.message",
    payload: {
      message: {
        id: "msg-human-md-e2e",
        channel: "anna",
        senderKind: "human",
        senderName: "VILLA",
        contentMd: "**重要规范**\n- 使用 `nsh check` 验证\n- 查看 https://example.com",
        createdAt: Date.now(),
      },
    },
  });
  expect(app.layout("id:chat-msg-human-tv-msg-human-md-e2e")).not.toBeNull();
  const renderedAllText = app.texts().join("\n");
  expect(renderedAllText).toContain("重要规范");
  expect(renderedAllText).toContain("nsh check");
  expect(renderedAllText).not.toContain("**重要规范**");

  // 4. Steer-interrupted reply deduplicates trailing `(回复已被插话打断)` and keeps single `已被插话中断`
  await app.host.send("anna.event", {
    seqId: 9902,
    transient: false,
    ts: Date.now(),
    type: "chat.message",
    payload: {
      message: {
        id: "msg-steer-empty-e2e",
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd: "(回复已被插话打断)",
        createdAt: Date.now(),
        meta: { interrupted: "steer" },
      },
    },
  });
  expect(app.layout("id:chat-msg-md-msg-steer-empty-e2e")).toBeNull();
  expect(app.layout("id:msg-interrupted-msg-steer-empty-e2e")).not.toBeNull();
  expect(app.texts().join("\n")).not.toContain("回复已被插话打断");
  expect(app.texts().join("\n")).toContain("已被插话中断");

  await app.host.send("anna.event", {
    seqId: 9903,
    transient: false,
    ts: Date.now(),
    type: "chat.message",
    payload: {
      message: {
        id: "msg-steer-partial-e2e",
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd: "已完成前半段分析（回复已被插话打断）",
        createdAt: Date.now(),
        meta: { interrupted: "steer" },
      },
    },
  });
  expect(app.layout("id:chat-msg-md-msg-steer-partial-e2e")).not.toBeNull();
  expect(app.layout("id:msg-interrupted-msg-steer-partial-e2e")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("已完成前半段分析");
  expect(app.texts().join("\n")).not.toContain("回复已被插话打断");

  // 5. Live elapsed timer appears during generation and stays continuous across tool switches
  const turnStart = Date.now() - 5_000;
  await app.host.send("anna.event", {
    seqId: 9904,
    transient: true,
    ts: Date.now(),
    type: "chat.activity",
    payload: {
      turn: {
        turnId: "turn-timer-e2e",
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
  expect(app.layout("id:chat-streaming-elapsed")).not.toBeNull();
  // Plain-text "ANNA ·" prefix is gone; the animated Λ N И Λ wordmark carries the brand
  expect(app.texts().join("\n")).toContain("正在思考与生成回复...");
  expect(app.texts().join("\n")).not.toContain("ANNA · 正在思考与生成回复...");
  expect(app.layout("id:chat-streaming-spinner-glyph-0")).not.toBeNull();
  const initialTimerText = app.texts().find((s) => /^·\s*\d+s$/.test(s.trim()) && parseInt(s.replace(/[^\d]/g, ""), 10) >= 5);
  expect(initialTimerText).toBeTruthy();

  // Active tool trace with showProcessInChat OFF keeps plain status text (no ChatLiveLine) while showing inline tool ticker
  await app.host.send("anna.event", {
    seqId: 99041,
    transient: true,
    ts: Date.now(),
    type: "chat.trace",
    payload: {
      scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
      item: {
        id: "trace-tool-dispatch-1",
        turnId: "turn-timer-e2e",
        ts: Date.now(),
        kind: "tool",
        toolName: "anna_dispatch_to_project",
        title: "anna_dispatch_to_project",
        status: "in_progress",
      },
    },
  });
  expect(app.texts().join("\n")).not.toContain("正在等待 anna_dispatch_to_project");
  expect(app.layout("id:chat-live-line")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker")).not.toBeNull();
  expect(app.layout("id:chat-streaming-elapsed")).not.toBeNull();

  // QueueStrip: Edit button cancels queued item & loads text + image attachment back into Composer
  await app.host.send("anna.event", {
    seqId: 99042,
    transient: true,
    ts: Date.now(),
    type: "chat.queueUpdated",
    payload: {
      conversationKey: "anna:global",
      items: [
        {
          id: "q-edit-e2e",
          conversationKey: "anna:global",
          channel: "anna",
          projectId: null,
          subAgentId: null,
          text: "把队列消息回填到输入框继续改",
          attachments: [
            {
              id: "att-q-e2e",
              name: "queued-shot.png",
              kind: "image",
              mimeType: "image/png",
              dataUrl: SAMPLE_PNG_DATA_URL,
            },
          ],
          mode: "queue",
          createdAt: Date.now(),
        },
      ],
    },
  });
  expect(app.layout("id:chat-queue-strip")).not.toBeNull();
  expect(app.layout("id:chat-queue-edit-q-edit-e2e")).not.toBeNull();
  await app.press("id:chat-queue-edit-q-edit-e2e");
  expect(app.layout("id:chat-queue-item-q-edit-e2e")).toBeNull();
  expect(app.value("id:chat-composer-input")).toContain("把队列消息回填到输入框继续改");
  expect(app.texts().join("\n")).toContain("queued-shot.png");

  // Toggle showProcessInChat ON -> ChatLiveLine renders `正在等待 anna_dispatch_to_project` + continuous elapsed
  await app.host.send("anna.event", {
    seqId: 9905,
    transient: false,
    ts: Date.now(),
    type: "settings.updated",
    payload: { settings: { showProcessInChat: true } },
  });
  expect(app.layout("id:chat-live-line")).not.toBeNull();
  expect(app.layout("id:chat-live-elapsed")).not.toBeNull();
  const liveTimerText = app.texts().find((s) => /^·\s*\d+s$/.test(s.trim()) && parseInt(s.replace(/[^\d]/g, ""), 10) >= 5);
  expect(liveTimerText).toBeTruthy();

  // Finish turn clears streaming indicator & elapsed timer
  await app.host.send("anna.event", {
    seqId: 9907,
    transient: true,
    ts: Date.now(),
    type: "chat.activity",
    payload: {
      turn: {
        turnId: "turn-timer-e2e",
        scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
        cli: "claude",
        startedAt: turnStart,
        endedAt: Date.now(),
        status: "ok",
        stepCount: 2,
        toolCallCount: 1,
        durationMs: 5200,
      },
    },
  });
  expect(app.layout("id:chat-streaming-indicator")).toBeNull();
  expect(app.layout("id:chat-streaming-elapsed")).toBeNull();
  expect(app.layout("id:chat-live-elapsed")).toBeNull();

  // Sub-agent drill-down breadcrumb also has NO topbar running spinner
  await app.press("id:subagent-r-1");
  expect(app.layout("id:stage-v2-breadcrumb")).not.toBeNull();
  expect(app.layout("id:stage-running-spinner")).toBeNull();
});

test("Sidebar ghost spinner elimination & heightened ANNA entry card (64-76px)", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // 1. Heightened 60px ANNA entry card (`sidebar-card-anna`) pinned at top of LeftSidebar with 4px-grid padding
  const annaCard = app.layout("id:sidebar-card-anna");
  const annaStyle = app.viewStyle("id:sidebar-card-anna");
  const wordmark = app.layout("id:sidebar-anna-wordmark");
  const subtitle = app.layout("id:sidebar-anna-subtitle");
  const addBtn = app.layout("id:sidebar-new-project");
  expect(annaCard && annaStyle && wordmark && subtitle && addBtn).toBeTruthy();
  if (annaCard && wordmark && subtitle && addBtn) {
    expect(annaCard.height).toBe(60);
    // Horizontal breathing room from paddingLeft=16 / paddingRight=12 (4px spacing tokens)
    expect(wordmark.x - annaCard.x).toBeGreaterThanOrEqual(15);
    expect(annaCard.x + annaCard.width - (addBtn.x + addBtn.width)).toBeGreaterThanOrEqual(11);
    // Tightly cropped Wordmark (274x48, ratio ~5.708): width/height <= 5.708 so contain leaves zero left gap
    expect(wordmark.width).toBeGreaterThanOrEqual(72);
    expect(wordmark.height).toBeGreaterThanOrEqual(13);
    expect(wordmark.height).toBeLessThanOrEqual(16);
    expect(wordmark.width / wordmark.height).toBeLessThanOrEqual(274 / 48 + 0.01);
    expect(addBtn.width).toBeGreaterThanOrEqual(26);
    expect(addBtn.height).toBeGreaterThanOrEqual(26);
    // Vertical centering of two-row brand lockup & right add button inside heightened card
    const cardMidY = annaCard.y + annaCard.height / 2;
    const lockupMidY = (wordmark.y + subtitle.y + subtitle.height) / 2;
    expect(Math.abs(lockupMidY - cardMidY)).toBeLessThanOrEqual(4);
    expect(subtitle.y).toBeGreaterThan(wordmark.y + 4);
    expect(Math.abs(subtitle.x - wordmark.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(addBtn.y + addBtn.height / 2 - cardMidY)).toBeLessThanOrEqual(4);
  }

  // 2. Idle project (`proj-daily-brief`, 0 active sub-agents) MUST NOT show a ghost spinner
  //    even if a `project:<id>` bot turn or delta event arrives in the background.
  expect(app.layout("id:sidebar-project-pulse-proj-daily-brief")).toBeNull();
  expect(app.layout("id:sidebar-project-spinner-proj-daily-brief")).toBeNull();

  await app.host.send("anna.event", {
    seqId: 9951,
    transient: true,
    ts: Date.now(),
    type: "chat.activity",
    payload: {
      turn: {
        turnId: "turn-ghost-bot-1",
        scope: { kind: "bot", id: "proj-daily-brief", name: "Daily-Brief", projectId: "proj-daily-brief" },
        cli: "claude",
        startedAt: Date.now(),
        endedAt: null,
        status: "running",
        stepCount: 1,
        toolCallCount: 0,
        durationMs: null,
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 9952,
    transient: true,
    ts: Date.now(),
    type: "chat.delta",
    projectId: "proj-daily-brief",
    payload: {
      channel: "project",
      projectId: "proj-daily-brief",
      turnId: "turn-ghost-bot-1",
      senderName: "Daily-Brief",
      textDelta: "background captain note",
    },
  });
  expect(app.layout("id:sidebar-project-pulse-proj-daily-brief")).toBeNull();
  expect(app.layout("id:sidebar-project-spinner-proj-daily-brief")).toBeNull();

  // 3. Active project (`proj-app-core`) clears its spinner immediately once its running sub-agent
  //    transitions to `review` via `subagent.updated` (even if a stale subagent stream was active).
  expect(app.layout("id:sidebar-project-pulse-proj-app-core")).not.toBeNull();
  await app.host.send("anna.event", {
    seqId: 9953,
    transient: true,
    ts: Date.now(),
    type: "chat.delta",
    projectId: "proj-app-core",
    subAgentId: "sa-1",
    payload: {
      channel: "sub_agent",
      projectId: "proj-app-core",
      subAgentId: "sa-1",
      turnId: "turn-sa-stale-1",
      senderName: "BE-1",
      textDelta: "still streaming...",
    },
  });
  // Transition every running sub-agent under proj-app-core to review/ok
  for (const sid of ["sa-1", "sa-2", "sa-3", "sa-4", "r-1"]) {
    await app.host.send("anna.event", {
      seqId: 9960,
      transient: false,
      ts: Date.now(),
      type: "subagent.updated",
      projectId: "proj-app-core",
      payload: {
        subAgent: {
          id: sid,
          projectId: "proj-app-core",
          status: "review",
        },
      },
    });
  }
  expect(app.layout("id:sidebar-project-pulse-proj-app-core")).toBeNull();
  expect(app.layout("id:sidebar-project-spinner-proj-app-core")).toBeNull();
});

test("ANNA top entry card two-row layout, sanitizeTaskChecklist, and SettingsPane provider card transparent toggle", async () => {
  // 1. sanitizeTaskChecklist tolerances & normalization
  expect(sanitizeTaskChecklist(undefined)).toEqual([]);
  expect(sanitizeTaskChecklist(null)).toEqual([]);
  expect(
    sanitizeTaskChecklist([
      { id: "t1", title: "  第一步  ", status: "in_progress", updatedAt: 100 },
      { id: "t1", title: "重复ID忽略", status: "done", updatedAt: 200 },
      { id: "t2", title: "第二步", status: "review", updatedAt: 300 },
      { id: "t3", title: "第三步", status: "merged", updatedAt: 400 },
      { id: "t4", title: "第四步", status: "unknown_state", updatedAt: -1 },
      { id: "bad", title: "   ", status: "pending", updatedAt: 0 },
    ]),
  ).toEqual([
    { id: "t1", title: "第一步", status: "running", updatedAt: 100 },
    { id: "t2", title: "第二步", status: "review", updatedAt: 300 },
    { id: "t3", title: "第三步", status: "done", updatedAt: 400 },
    { id: "t4", title: "第四步", status: "pending", updatedAt: 0 },
  ]);

  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { handlers: { "anna.rpc": () => ({ ok: true }) } },
  });

  // 2. LeftSidebar top ANNA card: two-row layout (Row 1: tightly cropped ANNA logo + DEV badge, Row 2: TALK TO ME. pixel-left-aligned)
  const annaCard = app.layout("id:sidebar-card-anna");
  const wordmark = app.layout("id:sidebar-anna-wordmark");
  const subtitle = app.layout("id:sidebar-anna-subtitle");
  expect(annaCard && wordmark && subtitle).toBeTruthy();
  if (annaCard && wordmark && subtitle) {
    expect(annaCard.height).toBe(60);
    expect(subtitle.y).toBeGreaterThan(wordmark.y + 4);
    expect(Math.abs(subtitle.x - wordmark.x)).toBeLessThanOrEqual(1);
    expect(wordmark.width / wordmark.height).toBeLessThanOrEqual(274 / 48 + 0.01);
    expect(subtitle.width).toBeGreaterThan(60);
  }
  expect(app.texts().join("\n")).toContain("TALK TO ME.");

  // 3. SettingsPane provider card: single-line header, transparent toggle, no 主力/可选 tags in both dark & light themes
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-providers");
  expect(app.layout("id:provider-card-toggle-claude")).not.toBeNull();
  const claudeHeader = app.layout("id:provider-card-header-claude");
  expect(claudeHeader).not.toBeNull();
  if (claudeHeader) {
    expect(claudeHeader.height).toBeLessThanOrEqual(34);
  }
  const providerTexts = app.texts().join("\n");
  expect(providerTexts).not.toContain("主力");
  expect(providerTexts).not.toContain("可选");
  const darkToggleBg = app.viewStyle("id:provider-card-toggle-claude")?.backgroundColor;
  expect(darkToggleBg === "transparent" || darkToggleBg === "rgba(0, 0, 0, 0)" || !darkToggleBg).toBe(true);

  await app.press("id:topbar-theme-toggle");
  const lightToggleBg = app.viewStyle("id:provider-card-toggle-claude")?.backgroundColor;
  expect(lightToggleBg === "transparent" || lightToggleBg === "rgba(0, 0, 0, 0)" || !lightToggleBg).toBe(true);
});
