import { expect, open, test } from "nsh/test";
import {
  createAnnaStore,
  mergeChatHistoryMessages,
  shouldClearStreamingOnMessage,
  sortChatMessages,
} from "../client/annaClient";
import type { AnnaClient, ChatMessage, DaemonConnectionState } from "../client/types";
import { FONT_MONO, FONT_SANS, getNordPalette } from "../theme/nord";
import { ANNA_SPINNER_STEP_MS } from "./AnnaSpinner";
import {
  buildClipboardImageAttachment,
  computeNextStickToBottom,
  STICK_THRESHOLD_PX,
} from "./ChatView";
import { getFileTypeIconDataUrl, resolveFileTypeKind } from "./FileTypeIcon";
import {
  buildMarkdownTextViewStyles,
  MARKDOWN_FONT_FAMILY,
} from "./MarkdownMessage";

function createFakeClient(
  rpcHandler: (method: string, params?: Record<string, unknown>) => Promise<unknown>,
): AnnaClient {
  const noop = () => false;
  return {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    async connect(onStateChange) {
      onStateChange("connected" as DaemonConnectionState);
      return "connected";
    },
    disconnect() {},
    sendRpc: noop,
    async callRpc<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
      return (await rpcHandler(method, params)) as T;
    },
    async openInIde() {
      return false;
    },
    hookList: noop,
    hookUpsert: noop,
    hookDelete: noop,
    hookToggle: noop,
    hookTest: noop,
    scheduleList: noop,
    scheduleUpsert: noop,
    scheduleDelete: noop,
    scheduleToggle: noop,
    scheduleRunNow: noop,
    cliAccountStatus: noop,
    cliLogin: noop,
    cliLogout: noop,
    cliSwitchAccount: noop,
    cliAddAccount: noop,
  };
}

test("mergeChatHistoryMessages & sortChatMessages: deduplicates by id, replaces optimistic human, skips dup decisions, sorts by createdAt/seqId", () => {
  const existing: ChatMessage[] = [
    {
      id: "m-2",
      kind: "captain",
      sender: "Bot",
      subtag: "",
      time: "10:02",
      text: "second",
      createdAt: 2000,
    },
    {
      id: "opt-human-1",
      kind: "human",
      sender: "YOU",
      subtag: "",
      time: "10:03",
      text: "third",
    },
    {
      id: "decision-dc-1",
      kind: "decision",
      sender: "Arch",
      subtag: "",
      time: "10:02",
      text: "Pick DB",
      createdAt: 2500,
      card: {
        id: "dc-1",
        projectId: "p1",
        agentId: "",
        kicker: "Arch",
        title: "Pick DB",
        desc: "",
        status: "pending",
        chosenId: null,
        resolvedAt: null,
        options: [],
      },
    },
  ];

  const incoming: ChatMessage[] = [
    {
      id: "m-1b",
      kind: "captain",
      sender: "Bot",
      subtag: "",
      time: "10:01",
      text: "first-b",
      createdAt: 1000,
      seqId: 12,
    },
    {
      id: "m-1a",
      kind: "human",
      sender: "YOU",
      subtag: "",
      time: "10:01",
      text: "first-a",
      createdAt: 1000,
      seqId: 11,
    },
    {
      id: "m-2",
      kind: "captain",
      sender: "Bot",
      subtag: "",
      time: "10:02",
      text: "second",
      createdAt: 2000,
      seqId: 20,
    },
    {
      id: "m-dec-dup",
      kind: "decision",
      sender: "SYSTEM",
      subtag: "",
      time: "10:02",
      text: "Pick DB text copy",
      decisionId: "dc-1",
      createdAt: 2500,
      seqId: 25,
    },
    {
      id: "m-3",
      kind: "human",
      sender: "YOU",
      subtag: "",
      time: "10:03",
      text: "third",
      createdAt: 3000,
      seqId: 30,
    },
  ];

  const merged = mergeChatHistoryMessages(existing, incoming);
  // Expect order: m-1a (seq 11), m-1b (seq 12), m-2 (seq 20, enriched), decision-dc-1 (2500), m-3 (replaced opt-human-1)
  expect(merged.map((m) => m.id)).toEqual(["m-1a", "m-1b", "m-2", "decision-dc-1", "m-3"]);
  expect(merged.find((m) => m.id === "m-2")?.seqId).toBe(20);
  expect(merged.some((m) => m.id === "m-dec-dup")).toBe(false);
  expect(merged.some((m) => m.id === "opt-human-1")).toBe(false);

  // Calling sortChatMessages directly preserves seqId tie-break
  const sorted = sortChatMessages([incoming[0]!, incoming[1]!]);
  expect(sorted.map((m) => m.id)).toEqual(["m-1a", "m-1b"]);
});

test("annaClient: loads full ANNA & project history on connect/switch and pages older messages with beforeSeqId", async () => {
  const rpcCalls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const fakeClient = createFakeClient(async (method, params) => {
    rpcCalls.push({ method, params });
    if (method === "system.hello") {
      return {
        daemonVersion: "1.0.0",
        pid: 100,
        port: 48219,
        instanceId: "inst-1",
        currentSeqId: 500,
        syncMode: "full_snapshot",
        snapshot: {
          systemState: { annaCliDriver: "claude", globalMemoryVersion: 1 },
          recentAnnaMessages: [
            { id: "anna-10", seqId: 10, channel: "anna", senderKind: "anna", senderName: "ANNA", contentMd: "latest anna", createdAt: 10000 },
          ],
          projects: [
            {
              id: "proj-1",
              name: "Alpha",
              rootPath: "E:/Alpha",
              orchestratorCli: "claude",
              subAgents: [
                {
                  id: "sa-1",
                  projectId: "proj-1",
                  code: "WORKER-1",
                  roleLabel: "Fullstack",
                  taskTitle: "History pagination",
                  branch: "wt/sa-1",
                  status: "running",
                  cliDriver: "claude",
                },
              ],
            },
          ],
          projectRecentMessages: {},
          pendingDecisions: [],
          cliSupply: [],
          globalMemory: [],
          botGroups: [],
        },
      };
    }
    if (method === "chat.history") {
      const channel = params?.channel;
      const beforeSeqId = params?.beforeSeqId as number | undefined;
      if (channel === "anna") {
        return {
          messages: [
            { id: "anna-9", seqId: 9, channel: "anna", senderKind: "human", senderName: "YOU", contentMd: "earlier anna", createdAt: 9000 },
            { id: "anna-10", seqId: 10, channel: "anna", senderKind: "anna", senderName: "ANNA", contentMd: "latest anna", createdAt: 10000 },
          ],
          hasMore: false,
        };
      }
      if (channel === "sub_agent" && params?.projectId === "proj-1" && params?.subAgentId === "sa-1") {
        if (beforeSeqId === undefined) {
          return {
            messages: [
              { id: "sa-20", seqId: 20, channel: "sub_agent", projectId: "proj-1", subAgentId: "sa-1", senderKind: "human", senderName: "YOU", contentMd: "msg 20", createdAt: 20000 },
              { id: "sa-30", seqId: 30, channel: "sub_agent", projectId: "proj-1", subAgentId: "sa-1", senderKind: "worker", senderName: "WORKER-1", contentMd: "msg 30", createdAt: 30000 },
            ],
            hasMore: true,
          };
        }
        if (beforeSeqId === 20) {
          return {
            messages: [
              { id: "sa-10", seqId: 10, channel: "sub_agent", projectId: "proj-1", subAgentId: "sa-1", senderKind: "human", senderName: "YOU", contentMd: "msg 10", createdAt: 10000 },
            ],
            hasMore: false,
          };
        }
      }
      return { messages: [], hasMore: false };
    }
    if (method === "skills.list") return { skills: [] };
    if (method === "cli.usage") return { antigravityUsageQuotaEnabled: false, usage: {} };
    if (method === "system.updateStatus") return { supported: false, available: false };
    if (method === "audit.stats") return { runningTurns: [], totalTurns: 0, totalToolCalls: 0, lastTurnDurationMs: null };
    return {};
  });

  const store = createAnnaStore({ client: fakeClient, demoMode: false });
  store.connectDaemon();
  await new Promise((r) => setTimeout(r, 30));

  // Startup auto-loaded ANNA history and deduped with snapshot
  expect(store.globalState().messages.map((m) => m.id)).toEqual(["anna-9", "anna-10"]);
  expect(store.activeChatHistoryState().hasMore).toBe(false);

  // Focusing a project workspace stays on ANNA global chat and NEVER calls chat.history(channel: "project")
  store.selectProjectWorkspace("proj-1");
  await new Promise((r) => setTimeout(r, 20));
  expect(store.talkLevel()).toBe("global");
  expect(store.briefingProjectFilter()).toBe("proj-1");
  expect(
    rpcCalls.filter((c) => c.method === "chat.history" && c.params?.channel === "project").length,
  ).toBe(0);

  // Drilling into a Sub-Agent triggers chat.history(channel: "sub_agent", limit: 200) and supports beforeSeqId paging
  store.selectSubAgent("proj-1", "sa-1");
  await new Promise((r) => setTimeout(r, 30));

  expect(store.activeAgent().directMessages.map((m) => m.id)).toEqual(["sa-20", "sa-30"]);
  expect(store.activeChatHistoryState().hasMore).toBe(true);
  expect(store.activeChatHistoryState().oldestSeqId).toBe(20);

  const ok = await store.loadActiveChatOlderHistory();
  expect(ok).toBe(true);
  expect(store.activeAgent().directMessages.map((m) => m.id)).toEqual(["sa-10", "sa-20", "sa-30"]);
  expect(store.activeChatHistoryState().hasMore).toBe(false);
  expect(store.activeChatHistoryState().oldestSeqId).toBe(10);

  const subHistoryCalls = rpcCalls.filter(
    (c) => c.method === "chat.history" && c.params?.channel === "sub_agent",
  );
  expect(subHistoryCalls.length).toBe(2);
  expect(subHistoryCalls[0]?.params?.limit).toBe(200);
  expect(subHistoryCalls[1]?.params?.beforeSeqId).toBe(20);

  store.disposeConnection();
});

test("LeftSidebar: clicking a Project header clears Worker highlight so only one session is highlighted at a time", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  const isTransparent = (bg: string | null | undefined) =>
    bg === undefined || bg === null || bg === "transparent";

  // 1. Click Worker w-1 -> shared cutout glides to w-1 while worker row itself stays transparent
  const cutoutAtAnna = app.accessibility("id:sidebar-active-cutout-backdrop")?.value;
  await app.press("id:sidebar-project-standby-toggle-proj-app-core");
  await app.press("id:subagent-w-1");
  expect(isTransparent(app.viewStyle("id:subagent-w-1")?.backgroundColor)).toBe(true);
  const cutoutAtWorker = app.accessibility("id:sidebar-active-cutout-backdrop")?.value;
  expect(cutoutAtWorker).toBeTruthy();
  expect(cutoutAtWorker).not.toBe(cutoutAtAnna);

  // 2. Click ANNA -> shared cutout glides back to ANNA and worker row stays transparent
  await app.press("id:bot-global-anna");
  expect(isTransparent(app.viewStyle("id:subagent-w-1")?.backgroundColor)).toBe(true);
  expect(app.accessibility("id:sidebar-active-cutout-backdrop")?.value).toBe(cutoutAtAnna);
});

test("FileTypeIcon: resolves extension categories accurately and builds cached SVG data URLs", () => {
  expect(resolveFileTypeKind("src/App.tsx")).toBe("ts");
  expect(resolveFileTypeKind("packages/shared/src/domain.ts")).toBe("ts");
  expect(resolveFileTypeKind("index.jsx")).toBe("js");
  expect(resolveFileTypeKind("config.mjs")).toBe("js");
  expect(resolveFileTypeKind("package.json")).toBe("json");
  expect(resolveFileTypeKind("README.md")).toBe("markdown");
  expect(resolveFileTypeKind("styles/theme.scss")).toBe("css");
  expect(resolveFileTypeKind("demo/preview.html")).toBe("html");
  expect(resolveFileTypeKind("assets/logo.svg")).toBe("svg");
  expect(resolveFileTypeKind("captures/shot.png")).toBe("image");
  expect(resolveFileTypeKind("captures/raw.bmp")).toBe("image");
  expect(resolveFileTypeKind("scripts/deploy.ps1")).toBe("shell");
  expect(resolveFileTypeKind("scripts/build.sh")).toBe("shell");
  expect(resolveFileTypeKind("scripts/run.cmd")).toBe("shell");
  expect(resolveFileTypeKind("db/schema.sql")).toBe("sql");
  expect(resolveFileTypeKind("data/anna.sqlite")).toBe("sql");
  expect(resolveFileTypeKind("data/cache.db")).toBe("sql");
  expect(resolveFileTypeKind("src/main.rs")).toBe("rust");
  expect(resolveFileTypeKind("tools/check.py")).toBe("python");
  expect(resolveFileTypeKind("cmd/server.go")).toBe("go");
  expect(resolveFileTypeKind(".github/ci.yml")).toBe("config");
  expect(resolveFileTypeKind("Cargo.toml")).toBe("config");
  expect(resolveFileTypeKind("notes.unknownext")).toBe("generic");
  expect(resolveFileTypeKind("Makefile")).toBe("generic");

  const tsUrl = getFileTypeIconDataUrl("ts");
  expect(tsUrl.startsWith("data:image/svg+xml;base64,")).toBe(true);
  expect(getFileTypeIconDataUrl("ts")).toBe(tsUrl); // cached
});

test("MarkdownMessage FileLinkChip: borderless transparent link with FileTypeIcon + body-color underlined text, icon & text both clickable", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  await app.host.send("anna.event", {
    seqId: 9901,
    type: "chat.message",
    payload: {
      message: {
        id: "srv-filelink-redesign-1",
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd: "已修改 [annaClient.ts](file:///E:/Repo/src/annaClient.ts) 与 [schema.sql](file:///E:/Repo/db/schema.sql)。",
        createdAt: Date.now(),
      },
    },
  });

  const lastReadFile = () => {
    const posts = app.host
      .posts()
      .filter((p) => p.name === "anna.rpc")
      .map((p) => p.data as { method?: string; params?: Record<string, unknown> })
      .filter((d) => d.method === "fs.readFile");
    return posts[posts.length - 1];
  };

  const tsLinkId = "id:md-file-link-annaClient.ts";
  const tsIconId = "id:md-file-link-icon-ts-annaClient.ts";
  const sqlIconId = "id:md-file-link-icon-sql-schema.sql";

  expect(app.layout(tsLinkId)).not.toBeNull();
  expect(app.layout(tsIconId)).not.toBeNull();
  expect(app.layout(sqlIconId)).not.toBeNull();

  // No background fill (transparent optimizes to undefined in nsh viewStyle)
  const linkStyle = app.viewStyle(tsLinkId);
  expect(linkStyle?.backgroundColor === undefined || linkStyle?.backgroundColor === "transparent").toBe(true);

  // Clicking the icon itself opens code file directly in RightPane reader
  await app.press(tsIconId);
  expect(lastReadFile()?.params?.path).toBe("E:\\Repo\\src\\annaClient.ts");
  expect(app.layout("id:right-code-pane")).not.toBeNull();

  // Clicking the text opens code file directly in RightPane reader too
  await app.press("id:md-file-link-text-schema.sql");
  expect(lastReadFile()?.params?.path).toBe("E:\\Repo\\db\\schema.sql");
  expect(app.layout("id:right-code-pane")).not.toBeNull();
});

test("buildClipboardImageAttachment: builds image attachment from daemon clipboard.readImage result", () => {
  expect(buildClipboardImageAttachment(null)).toBeNull();
  expect(buildClipboardImageAttachment({ found: false })).toBeNull();

  const att = buildClipboardImageAttachment({
    found: true,
    path: "C:\\Users\\demo\\.anna\\uploads\\clipboard-123.png",
    name: "clipboard-123.png",
    mimeType: "image/png",
    sizeBytes: 184320,
    previewUrl: "http://127.0.0.1:48219/assets/uploads/clipboard-123.png?token=abc",
  });
  expect(att).not.toBeNull();
  expect(att?.kind).toBe("image");
  expect(att?.mimeType).toBe("image/png");
  expect(att?.name).toBe("clipboard-123.png");
  expect(att?.path).toBe("C:\\Users\\demo\\.anna\\uploads\\clipboard-123.png");
  expect(att?.sizeBytes).toBe(184320);
  expect(att?.previewUrl).toBe("http://127.0.0.1:48219/assets/uploads/clipboard-123.png?token=abc");
});

test("Audit panel (#6): full-width SlidingTabStrip sits flush under RightPane header without redundant title/subtitle", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.press("id:topbar-audit-btn");
  const header = app.layout("id:right-pane-header");
  const strip = app.layout("id:audit-tabs-strip");
  const scroll = app.layout("id:right-audit-scroll");
  expect(header && strip && scroll).toBeTruthy();

  if (header && strip && scroll) {
    // Divider-free segmented pill bar sits directly beneath RightPane header (4px padding + 4px track inset)
    expect(strip.y - (header.y + header.height)).toBeLessThanOrEqual(12);
    expect(scroll.y).toBeGreaterThanOrEqual(strip.y + strip.height);
    // Audit tabs stretch full width of the pane (50/50 equal split in both zh & en)
    const auditTab = app.layout("id:audit-tab-audit");
    const statsTab = app.layout("id:audit-tab-stats");
    expect(auditTab && statsTab).toBeTruthy();
    if (auditTab && statsTab) {
      expect(strip.width).toBeGreaterThan(header.width - 48);
      expect(Math.abs(auditTab.width - statsTab.width)).toBeLessThanOrEqual(2);
      expect(Math.abs(statsTab.x + statsTab.width - (strip.x + strip.width))).toBeLessThanOrEqual(2);
    }
  }
  // Switch to English -> audit tabs remain full-width equal 50/50 split
  await app.press("id:topbar-locale-toggle");
  await app.press("id:topbar-lang-en");
  const enStrip = app.layout("id:audit-tabs-strip");
  const enAuditTab = app.layout("id:audit-tab-audit");
  const enStatsTab = app.layout("id:audit-tab-stats");
  expect(enStrip && enAuditTab && enStatsTab).toBeTruthy();
  if (enStrip && enAuditTab && enStatsTab) {
    expect(Math.abs(enAuditTab.width - enStatsTab.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(enStatsTab.x + enStatsTab.width - (enStrip.x + enStrip.width))).toBeLessThanOrEqual(2);
  }
  const allText = app.texts().join("\n");
  expect(allText).not.toContain("实时追踪所有 Agent 的思考与工具调用");
});

test("Thinking indicator (#7): ignores system/decision messages and shows whenever activeChatRunningTurn is active", async () => {
  expect(shouldClearStreamingOnMessage("anna", "anna")).toBe(true);
  expect(shouldClearStreamingOnMessage("worker", "sub_agent")).toBe(true);
  expect(shouldClearStreamingOnMessage("captain", "project")).toBe(true);
  expect(shouldClearStreamingOnMessage("captain", "sub_agent")).toBe(false);
  expect(shouldClearStreamingOnMessage("system", "anna")).toBe(false);
  expect(shouldClearStreamingOnMessage("system", "project")).toBe(false);
  expect(shouldClearStreamingOnMessage("decision", "project")).toBe(false);
  expect(shouldClearStreamingOnMessage("human", "anna")).toBe(false);

  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  // 1. Running turn via chat.activity (e.g. queued/auto-wake turn without chat.delta yet) shows thinking indicator
  await app.host.send("anna.event", {
    seqId: 0,
    transient: true,
    ts: Date.now(),
    type: "chat.activity",
    payload: {
      turn: {
        turnId: "turn-think-1",
        scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
        cli: "claude",
        startedAt: Date.now(),
        endedAt: null,
        status: "running",
        stepCount: 0,
        toolCallCount: 0,
        durationMs: null,
      },
    },
  });
  expect(app.layout("id:chat-streaming-indicator")).not.toBeNull();

  // 2. A system notice arriving mid-turn must NOT clear streaming / thinking indicator
  await app.host.send("anna.event", {
    seqId: 9910,
    ts: Date.now(),
    type: "chat.message",
    payload: {
      message: {
        id: "srv-sys-midturn",
        channel: "anna",
        senderKind: "system",
        senderName: "SYSTEM",
        contentMd: "网络状态正常，继续执行。",
        createdAt: Date.now(),
      },
    },
  });
  expect(app.layout("id:chat-streaming-indicator")).not.toBeNull();

  // 3. Final assistant reply + turn ok clears the indicator
  await app.host.send("anna.event", {
    seqId: 9911,
    ts: Date.now(),
    type: "chat.message",
    payload: {
      message: {
        id: "srv-anna-final",
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd: "已完成整理。",
        createdAt: Date.now(),
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 0,
    transient: true,
    ts: Date.now(),
    type: "chat.activity",
    payload: {
      turn: {
        turnId: "turn-think-1",
        scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
        cli: "claude",
        startedAt: Date.now() - 1000,
        endedAt: Date.now(),
        status: "ok",
        stepCount: 1,
        toolCallCount: 0,
        durationMs: 1000,
      },
    },
  });
  expect(app.layout("id:chat-streaming-indicator")).toBeNull();
});

test("AnnaSpinner (#8): all spinners share lockstep phase and crisp 12px sidebar sizes", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    clock: {},
  });

  const workerSpinner = app.layout("id:subagent-spinner-r-1");
  const annaSpinner = app.layout("id:sidebar-anna-spinner");
  expect(workerSpinner && annaSpinner).toBeTruthy();
  if (workerSpinner && annaSpinner) {
    expect(workerSpinner.width).toBe(12);
    expect(workerSpinner.height).toBe(12);
    expect(annaSpinner.width).toBe(12);
    expect(annaSpinner.height).toBe(12);
  }

  // Both spinners stay in exact lockstep phase on every shared clock tick
  expect(app.accessibility("id:subagent-spinner-r-1")?.value).toBe("0:Λ");
  expect(app.accessibility("id:sidebar-anna-spinner")?.value).toBe("0:Λ");

  await app.wait(ANNA_SPINNER_STEP_MS);
  expect(app.accessibility("id:subagent-spinner-r-1")?.value).toBe("1:N");
  expect(app.accessibility("id:sidebar-anna-spinner")?.value).toBe("1:N");

  await app.wait(ANNA_SPINNER_STEP_MS);
  expect(app.accessibility("id:subagent-spinner-r-1")?.value).toBe("2:И");
  expect(app.accessibility("id:sidebar-anna-spinner")?.value).toBe("2:И");
});

test("Settings Providers (#9): CLI cards start collapsed by default and expand/re-collapse cleanly", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  // All CLI cards render headers and start collapsed by default
  expect(app.layout("id:provider-card-claude")).not.toBeNull();
  expect(app.layout("id:provider-card-antigravity")).not.toBeNull();
  expect(app.layout("id:provider-card-body-claude")).toBeNull();
  expect(app.layout("id:provider-card-body-antigravity")).toBeNull();
  expect(app.layout("id:provider-toggle-claude")).not.toBeNull();

  // Expand Claude Code card while sibling Antigravity stays collapsed
  await app.press("id:provider-card-toggle-claude");
  expect(app.layout("id:provider-card-body-claude")).not.toBeNull();
  expect(app.layout("id:provider-card-body-antigravity")).toBeNull();

  // Re-collapse Claude Code card
  await app.press("id:provider-card-toggle-claude");
  expect(app.layout("id:provider-card-body-claude")).toBeNull();
});

test("Auto-scroll (#11) & Helix Mono Markdown inline code (#12): content growth stays locked; code uses Helix Mono-led FONT_MONO", () => {
  // 1. Content grows while locked to bottom -> stays stuck + requests follow scroll (never misclassified as scroll-up)
  const grew = computeNextStickToBottom({
    wasSticking: true,
    offsetY: 500,
    viewportHeight: 400,
    contentHeight: 1120,
    prevOffsetY: 500,
    prevContentHeight: 900,
  });
  expect(grew).toEqual({ stick: true, contentGrewWhileSticking: true });

  // 2. User scrolls up past STICK_THRESHOLD_PX (48px) with unchanged content -> unpins
  const scrolledUp = computeNextStickToBottom({
    wasSticking: true,
    offsetY: 400,
    viewportHeight: 400,
    contentHeight: 900,
    prevOffsetY: 500,
    prevContentHeight: 900,
  });
  expect(STICK_THRESHOLD_PX).toBe(48);
  expect(scrolledUp).toEqual({ stick: false, contentGrewWhileSticking: false });

  // 3. Scrolling back within 48px of bottom re-pins
  const backNearBottom = computeNextStickToBottom({
    wasSticking: false,
    offsetY: 460,
    viewportHeight: 400,
    contentHeight: 900,
    prevOffsetY: 400,
    prevContentHeight: 900,
  });
  expect(backNearBottom).toEqual({ stick: true, contentGrewWhileSticking: false });

  // 4. MarkdownMessage TextView styles use clear CJK FONT_SANS for prose and Helix Mono-led FONT_MONO
  //    (with the Microsoft YaHei UI CJK fallback) for code/keyboard
  const styles = buildMarkdownTextViewStyles(getNordPalette("dark"));
  expect(MARKDOWN_FONT_FAMILY).toBe(FONT_MONO);
  expect(MARKDOWN_FONT_FAMILY.startsWith("Helix Mono,")).toBe(true);
  expect((styles.root as { fontFamily?: string }).fontFamily).toBe(FONT_SANS);
  expect((styles.paragraph as { fontFamily?: string }).fontFamily).toBe(FONT_SANS);
  expect((styles.code as { fontFamily?: string }).fontFamily).toBe(FONT_MONO);
  expect((styles.codeBlockCode as { fontFamily?: string }).fontFamily).toBe(FONT_MONO);
  expect((styles.keyboard as { fontFamily?: string }).fontFamily).toBe(FONT_MONO);
});
