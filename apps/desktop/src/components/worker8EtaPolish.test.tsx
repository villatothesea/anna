import { expect, open, test } from "nsh/test";
import { createAnnaStore } from "../client/annaClient";
import type { AnnaClient, DaemonConnectionState } from "../client/types";
import {
  cornerRadius,
  FONT_MONO,
  FONT_SANS,
  getCornerRadii,
  getThemePalette,
  hexToRgba,
} from "../theme/nord";
import {
  ANNA_SPINNER_STEP_MS,
  ANNA_SPINNER_SWAP_PHASE,
  buildAnnaSpinnerMotionSpecs,
  computeAnnaSpinnerSwapOffsetMs,
} from "./AnnaSpinner";
import { resolveCardChrome } from "./BriefingBoard";
import {
  composeMessageWithQuotes,
  computeNextStickToBottom,
  formatMarkdownQuotes,
  formatMessageHeaderDisplay,
  formatQuotePreview,
  hasTooLargePasteFiles,
  resolvePasteDaemonFallback,
} from "./ChatView";
import { t } from "../i18n";
import { BOT_AVATAR_IDS, resolveProjectAvatarLogoUrl } from "./Icons";
import {
  clampLightboxZoom,
  LIGHTBOX_MAX_ZOOM,
  LIGHTBOX_MIN_ZOOM,
  stepLightboxZoom,
} from "./ImageLightbox";
import {
  computeQuotaTickerOffsets,
  isSubAgentAutoArchived,
  QUOTA_TICKER_DURATION_MS,
  QUOTA_TICKER_HEIGHT,
  QUOTA_TICKER_INTERVAL_MS,
} from "./LeftSidebar";
import {
  buildMarkdownTextViewStyles,
  MARKDOWN_FONT_FAMILY,
  MARKDOWN_SANS_FONT_FAMILY,
  shouldRenderInlineImageCard,
} from "./MarkdownMessage";

const RPC_HOST = { host: { params: {}, handlers: { "anna.rpc": null } } } as const;

let etaSeq = 97000;
async function emitDemoEvent(
  app: Awaited<ReturnType<typeof open>>,
  type: string,
  payload: Record<string, unknown>,
  extra?: { projectId?: string; subAgentId?: string },
) {
  etaSeq += 1;
  await app.host.send("anna.event", {
    seqId: etaSeq,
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

test("Item 1 — Windows CJK typography: Helix Mono Latin/digits + Microsoft YaHei UI CJK fallback with crisp integer sizes", () => {
  expect(FONT_SANS).toBe("Helix Mono, Microsoft YaHei UI, PingFang SC, Noto Sans SC, Microsoft YaHei, Segoe UI, system-ui, sans-serif");
  expect(FONT_SANS).not.toBe(FONT_MONO);
  expect(MARKDOWN_SANS_FONT_FAMILY).toBe(FONT_SANS);
  expect(MARKDOWN_FONT_FAMILY).toBe(FONT_MONO);

  const styles = buildMarkdownTextViewStyles(getThemePalette("dark", "nord", "frost", "sharp"));
  const root = styles.root as { fontFamily?: string; fontSize?: number };
  const paragraph = styles.paragraph as { fontFamily?: string; fontSize?: number };
  const code = styles.code as { fontFamily?: string; fontSize?: number };
  expect(root.fontFamily).toBe(FONT_SANS);
  expect(root.fontSize).toBe(14);
  expect(paragraph.fontFamily).toBe(FONT_SANS);
  expect(paragraph.fontSize).toBe(14);
  expect(code.fontFamily).toBe(FONT_MONO);
  expect(code.fontSize).toBe(12);
});

test("Item 2 — Corner Radius numeric stepper (0px sharp .. 16px, default 6px): theme helper & live Settings → Workspace control", async () => {
  expect(getCornerRadii(0)).toEqual({ none: 0, sm: 0, md: 0, lg: 0, pill: 0 });
  expect(getCornerRadii("sharp")).toEqual({ none: 0, sm: 0, md: 0, lg: 0, pill: 0 });
  expect(getCornerRadii(6)).toEqual({ none: 0, sm: 4, md: 6, lg: 8, pill: 999 });
  expect(getCornerRadii("rounded")).toEqual({ none: 0, sm: 4, md: 6, lg: 8, pill: 999 });
  expect(cornerRadius("sharp", "lg")).toBe(0);
  expect(cornerRadius(6, "lg")).toBe(8);
  expect(cornerRadius(12, "lg")).toBe(16);

  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // Palette derives proportional radii from numeric base radius (0 = sharp)
  expect(getThemePalette("dark", "nord", "frost", 0).radius.lg).toBe(0);
  expect(getThemePalette("dark", "nord", "frost", 6).radius.lg).toBe(8);

  // Open Settings → Workspace and verify single numeric corner radius stepper (binary toggle removed)
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");
  expect(app.layout("id:settings-seg-corner-style")).toBeNull();
  expect(app.layout("id:settings-corner-radius-stepper")).not.toBeNull();
  expect(app.value("id:settings-corner-radius-input")).toBe("6px");

  // Step up to 7px
  await app.press("id:settings-corner-radius-inc");
  expect(app.value("id:settings-corner-radius-input")).toBe("7px");
  expect(app.storage()["anna.theme.cornerRadius"]).toBe("7");
  expect(app.storage()["anna.theme.cornerStyle"]).toBe("rounded");

  const updates = demoRpcPosts(app, "settings.update");
  expect(updates[updates.length - 1]?.params.cornerRadius).toBe(7);
  expect(updates[updates.length - 1]?.params.cornerStyle).toBe("rounded");

  // Type 0 -> sharp mode (0px)
  await app.clear("id:settings-corner-radius-input");
  await app.type("id:settings-corner-radius-input", "0");
  await app.submit("id:settings-corner-radius-input");
  expect(app.value("id:settings-corner-radius-input")).toBe("0px");
  expect(app.storage()["anna.theme.cornerRadius"]).toBe("0");
  expect(app.storage()["anna.theme.cornerStyle"]).toBe("sharp");
  expect(demoRpcPosts(app, "settings.update").slice(-1)[0]?.params.cornerRadius).toBe(0);
  expect(demoRpcPosts(app, "settings.update").slice(-1)[0]?.params.cornerStyle).toBe("sharp");
});

test("Item 3 — Borderless ImageLightbox: zoom clamping, wheel zoom, backdrop & Esc dismissal", async () => {
  expect(clampLightboxZoom(0.1)).toBe(LIGHTBOX_MIN_ZOOM);
  expect(clampLightboxZoom(9.9)).toBe(LIGHTBOX_MAX_ZOOM);
  expect(clampLightboxZoom(1.5)).toBe(1.5);
  expect(stepLightboxZoom(1, -2, "lines")).toBeGreaterThan(1);
  expect(stepLightboxZoom(1, 2, "lines")).toBeLessThan(1);

  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // Resolve demo pending decision cards so the ANNA global message stream sits completely unobstructed
  await app.press("id:decision-opt-DC-01-opt_sqlite");
  await app.press("id:decision-opt-DC-NX-01-opt_nx_3500");

  // Emit image message directly on single global ANNA channel
  await emitDemoEvent(
    app,
    "chat.message",
    {
      message: {
        id: "srv-lightbox-img-1",
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd: "查看图预览：![Icon](assets/anna-icon.png)",
        createdAt: Date.now(),
      },
    },
    { projectId: "proj-daily-brief" },
  );

  // Click inline Markdown image -> borderless fullscreen lightbox appears at 100%
  await app.press("id:md-inline-image-anna-icon.png");
  expect(app.layout("id:image-lightbox-img")).not.toBeNull();
  expect(app.texts()).toContain("100%");
  const stageBg = app.viewStyle("id:image-lightbox-stage")?.backgroundColor;
  expect(stageBg === undefined || stageBg === null || stageBg === "transparent").toBe(true);

  // Clicking outside closes the lightbox cleanly
  await app.press("id:image-lightbox-backdrop");
  expect(app.layout("id:image-lightbox-img")).toBeNull();

  // Re-open and dismiss with Escape key
  await app.press("id:md-inline-image-anna-icon.png");
  expect(app.layout("id:image-lightbox-img")).not.toBeNull();
  await app.keyboard.press("escape");
  expect(app.layout("id:image-lightbox-img")).toBeNull();
});

test("Item 4 — Quote-to-Chat: context menu adds compact quote capsule, sends as Markdown blockquote & clears", async () => {
  expect(formatQuotePreview("  hello   world  ")).toBe("hello world");
  expect(formatQuotePreview("a".repeat(90), 20)).toBe(`${"a".repeat(19)}…`);
  expect(
    formatMarkdownQuotes([{ id: "q1", text: "第一行\n第二行" }]),
  ).toBe("> 第一行\n> 第二行");
  expect(
    composeMessageWithQuotes([{ id: "q1", text: "核心结论" }], "请展开说明"),
  ).toBe("> 核心结论\n\n请展开说明");

  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // Emit quote target directly on single global ANNA channel
  await emitDemoEvent(
    app,
    "chat.message",
    {
      message: {
        id: "srv-quote-target-1",
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd: "建议先统一字体再切换全局圆角开关。",
        createdAt: Date.now(),
      },
    },
    { projectId: "proj-daily-brief" },
  );

  // 1. Right-click Markdown assistant message -> opens ANNA's custom ContextMenuHost (never OS native menu)
  await app.rightClick("id:chat-msg-md-srv-quote-target-1");
  expect(app.menu()).toBeNull();
  expect(app.layout("id:anna-context-menu")).not.toBeNull();
  expect(app.layout("id:ctx-msg-copy")).not.toBeNull();
  expect(app.layout("id:ctx-msg-quote")).not.toBeNull();
  await app.press("id:ctx-msg-quote");

  expect(app.layout("id:composer-quotes-bar")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("建议先统一字体再切换全局圆角开关。");

  // Type reply & submit -> sent text starts with Markdown `> ...` quote and capsule clears
  await app.type("id:chat-composer-input", "按这个顺序执行");
  await app.submit("id:chat-composer-input");

  expect(app.layout("id:composer-quotes-bar")).toBeNull();
  const lastSend = demoRpcPosts(app, "chat.send").slice(-1)[0];
  expect(lastSend?.params.text).toBe("> 建议先统一字体再切换全局圆角开关。\n\n按这个顺序执行");

  // 2. Right-clicking a human message text opens ANNA's custom ContextMenuHost with「复制」「引用到会话」
  await app.press("id:decision-opt-DC-01-opt_sqlite");
  await app.press("id:decision-opt-DC-NX-01-opt_nx_3500");
  await emitDemoEvent(
    app,
    "chat.message",
    {
      message: {
        id: "srv-quote-human-1",
        channel: "anna",
        senderKind: "human",
        senderName: "YOU",
        contentMd: "把灯箱默认缩放范围限制在 0.5x 到 5x",
        createdAt: Date.now() + 1000,
      },
    },
  );
  await app.rightClick("id:chat-msg-human-tv-srv-quote-human-1");
  expect(app.menu()).toBeNull();
  expect(app.layout("id:anna-context-menu")).not.toBeNull();
  expect(app.layout("id:ctx-msg-copy")).not.toBeNull();
  expect(app.layout("id:ctx-msg-quote")).not.toBeNull();
  await app.press("id:ctx-msg-quote");
  expect(app.layout("id:composer-quotes-bar")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("把灯箱默认缩放范围限制在 0.5x 到 5x");

  // Removing the quote capsule via its × button clears composer-quotes-bar cleanly
  await app.press("label:移除引用");
  expect(app.layout("id:composer-quotes-bar")).toBeNull();
});

test("Item 5 (S4) — Worker chat defaults to Project Captain routing; split send menu enables direct Worker send & keeps toolbar single-line", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // Drill directly into Worker w-1 under App-Core in V2 execution tree (unfold standby tier first)
  await app.press("id:sidebar-project-standby-toggle-proj-app-core");
  await app.press("id:subagent-w-1");

  // Standalone left-side direct toggle is removed; right-side split send button owns send mode switching
  expect(app.layout("id:composer-direct-worker-toggle")).toBeNull();
  expect(app.layout("id:chat-send-split")).not.toBeNull();
  expect(app.layout("id:chat-send-mode-btn")).not.toBeNull();
  expect(app.accessibility("id:chat-send-mode-btn")?.selected).toBe(false);

  // Bottom toolbar left controls (attach · model · branch) stay on a single line (no wrapping), and role picker is removed
  const attachBox = app.layout("id:composer-attach-btn");
  const modelBox = app.layout("id:composer-model-picker-btn");
  const branchBox = app.layout("id:composer-branch-hint");
  expect(app.layout("id:composer-character-picker-btn")).toBeNull();
  expect(attachBox && modelBox && branchBox).toBeTruthy();
  if (attachBox && modelBox && branchBox) {
    const midY = (b: { y: number; height: number }) => b.y + b.height / 2;
    expect(Math.abs(midY(attachBox) - midY(modelBox))).toBeLessThanOrEqual(4);
    expect(Math.abs(midY(modelBox) - midY(branchBox))).toBeLessThanOrEqual(4);
  }

  // Default send from Worker window routes to ANNA global orchestrator (`channel: "anna"` + `projectId`, no `subAgentId`)
  await app.type("id:chat-composer-input", "统筹看一下 WORKER-1 的进度");
  await app.submit("id:chat-composer-input");

  const routed = demoRpcPosts(app, "chat.send").slice(-1)[0];
  expect(routed?.params.channel).toBe("anna");
  expect(routed?.params.projectId).toBe("proj-app-core");
  expect(routed?.params.subAgentId).toBeUndefined();
  expect(routed?.params.text).toBe("统筹看一下 WORKER-1 的进度");
  expect(app.layout("id:composer-worker-route-receipt")).not.toBeNull();
  expect(app.layout("id:composer-worker-route-jump")).not.toBeNull();

  // Open split dropdown menu -> explicitly select「直发给 Worker」-> sends directly to `channel: "sub_agent"`
  await app.press("id:chat-send-mode-btn");
  expect(app.layout("id:composer-send-mode-menu")).not.toBeNull();
  expect(app.accessibility("id:send-mode-captain")?.selected).toBe(true);
  expect(app.accessibility("id:send-mode-direct")?.selected).toBe(false);
  await app.press("id:send-mode-direct");
  expect(app.layout("id:composer-send-mode-menu")).toBeNull();
  expect(app.accessibility("id:chat-send-mode-btn")?.selected).toBe(true);
  expect(app.layout("id:chat-send-direct-tag")).not.toBeNull();

  await app.type("id:chat-composer-input", "原地微调一下日志格式");
  await app.submit("id:chat-composer-input");

  const direct = demoRpcPosts(app, "chat.send").slice(-1)[0];
  expect(direct?.params.channel).toBe("sub_agent");
  expect(direct?.params.projectId).toBe("proj-app-core");
  expect(direct?.params.subAgentId).toBe("w-1");
  expect(direct?.params.text).toBe("原地微调一下日志格式");

  // Switching away and back preserves the persisted direct mode until explicitly switched back
  await app.press("id:bot-global-anna");
  await app.press("id:subagent-w-1");
  expect(app.accessibility("id:chat-send-mode-btn")?.selected).toBe(true);
  expect(app.layout("id:chat-send-direct-tag")).not.toBeNull();

  // Explicitly switching back to routed mode persists OFF
  await app.press("id:chat-send-mode-btn");
  await app.press("id:send-mode-captain");
  expect(app.accessibility("id:chat-send-mode-btn")?.selected).toBe(false);
});

test("Item 6 — Transparent thinking bar & 4 Steer/queue streaming anti-blank fixes", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // 1. Running turn via chat.activity lights up streaming state & renders transparent indicator (zero bg / border)
  await emitDemoEvent(app, "chat.activity", {
    turn: {
      turnId: "turn-new-2",
      scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
      cli: "claude",
      startedAt: Date.now(),
      endedAt: null,
      status: "running",
      stepCount: 0,
      toolCallCount: 0,
      durationMs: null,
    },
  });

  const indicatorStyle = app.viewStyle("id:chat-streaming-indicator");
  expect(app.layout("id:chat-streaming-indicator")).not.toBeNull();
  expect(
    indicatorStyle?.backgroundColor === undefined ||
      indicatorStyle?.backgroundColor === null ||
      indicatorStyle?.backgroundColor === "transparent",
  ).toBe(true);

  // 2. Late interrupted chat.message from an older turn (`turn-old-1`) must NOT wipe `turn-new-2`!
  await emitDemoEvent(app, "chat.message", {
    message: {
      id: "srv-stale-interrupted-1",
      channel: "anna",
      senderKind: "anna",
      senderName: "ANNA",
      contentMd: "上一轮部分输出（回复已被插话打断）",
      createdAt: Date.now(),
      meta: { traceTurnId: "turn-old-1", interrupted: "steer" },
    },
  });
  expect(app.layout("id:chat-streaming-indicator")).not.toBeNull();
  expect(app.layout("id:chat-stop-btn")).not.toBeNull();

  // 3. Clicking Stop optimistically clears both streamingByConv and runningTurns immediately!
  await app.press("id:chat-stop-btn");
  expect(app.layout("id:chat-streaming-indicator")).toBeNull();
  expect(app.layout("id:chat-stop-btn")).toBeNull();

  // 4. Unit-level verification of store.isConversationStreaming + streamingSender fallback via activeChatRunningTurn
  let serverListener: ((ev: unknown) => void) | undefined;
  const noop = () => false;
  const fakeClient: AnnaClient = {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    async connect(onStateChange, onServerEvent) {
      serverListener = onServerEvent;
      onStateChange("connected" as DaemonConnectionState);
      return "connected";
    },
    disconnect() {},
    sendRpc: noop,
    async callRpc<T = unknown>(method: string): Promise<T> {
      if (method === "system.hello") {
        return {
          daemonVersion: "1.0.0",
          pid: 1,
          port: 48219,
          instanceId: "inst-eta",
          currentSeqId: 1,
          syncMode: "full_snapshot",
          snapshot: {
            systemState: { annaCliDriver: "claude", globalMemoryVersion: 1 },
            recentAnnaMessages: [],
            projects: [],
            pendingDecisions: [],
            cliSupply: [],
            globalMemory: [],
            botGroups: [],
          },
        } as T;
      }
      if (method === "audit.stats") {
        return { runningTurns: [], totalTurns: 0, totalToolCalls: 0, lastTurnDurationMs: null } as T;
      }
      return {} as T;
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

  const store = createAnnaStore({ client: fakeClient, demoMode: false });
  store.connectDaemon();
  await new Promise((r) => setTimeout(r, 20));

  serverListener?.({
    seqId: 0,
    transient: true,
    type: "chat.activity",
    payload: {
      turn: {
        turnId: "turn-sync-1",
        scope: { kind: "anna", id: "anna", name: "ANNA · 主控", projectId: null },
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

  expect(store.isStreaming()).toBe(true);
  expect(store.isConversationStreaming("anna")).toBe(true);
  expect(store.streamingSender()).toBe("ANNA · 主控");

  store.stopStreaming();
  expect(store.isStreaming()).toBe(false);
  expect(store.isConversationStreaming("anna")).toBe(false);
  expect(store.activeChatRunningTurn()).toBeNull();

  store.disposeConnection();
});

test("Item 7 — AnnaSpinner: swaps glyph at peak angular velocity (~9% phase) instead of late deceleration", async () => {
  expect(ANNA_SPINNER_SWAP_PHASE).toBe(0.09);
  expect(ANNA_SPINNER_SWAP_PHASE).toBeGreaterThanOrEqual(0.08);
  expect(ANNA_SPINNER_SWAP_PHASE).toBeLessThanOrEqual(0.1);
  const swapMs = computeAnnaSpinnerSwapOffsetMs(ANNA_SPINNER_STEP_MS);
  expect(swapMs).toBe(Math.round(ANNA_SPINNER_STEP_MS * 0.09));

  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    clock: {},
  });

  const val = () => app.accessibility("id:subagent-spinner-r-1")?.value;
  expect(val()).toBe("0:Λ");

  // Just before ~9% peak-velocity phase -> still initial glyph
  await app.wait(swapMs - 20);
  expect(val()).toBe("0:Λ");

  // Crosses ~9% mid-spin peak velocity -> swaps seamlessly to 1:N
  await app.wait(30);
  expect(val()).toBe("1:N");

  // Remains 1:N through deceleration + rest beat until next ~9% phase
  await app.wait(ANNA_SPINNER_STEP_MS - 30);
  expect(val()).toBe("1:N");

  await app.wait(30);
  expect(val()).toBe("2:И");
});

test("Follow-up 1 & 4 — Default keep-warm merge keeps agent in waiting standby; legacy ok/merged filtered from sidebar", async () => {
  // Unit test archive classification: explicit archive/discard AND legacy terminal ok/merged fold out of the active sidebar
  expect(isSubAgentAutoArchived({ archived: false, merged: true, status: "review" })).toBe(true);
  expect(isSubAgentAutoArchived({ archived: false, merged: false, status: "ok" })).toBe(true);
  expect(isSubAgentAutoArchived({ archived: true, merged: false, status: "running" })).toBe(true);
  expect(isSubAgentAutoArchived({ archived: false, merged: false, status: "running" })).toBe(false);
  expect(isSubAgentAutoArchived({ archived: false, merged: false, status: "waiting" })).toBe(false);
  expect(isSubAgentAutoArchived({ archived: false, merged: false, status: "review" })).toBe(false);
  expect(isSubAgentAutoArchived({ archived: false, merged: false, status: "failed" })).toBe(false);

  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    clock: {},
  });

  // Merge a review sub-agent (d-1) via right-click context menu -> Diff -> Merge
  expect(app.layout("id:subagent-d-1")).not.toBeNull();
  await app.rightClick("id:subagent-d-1");
  await app.press("id:agent-menu-diff-d-1");
  await app.press("id:diff-merge-btn");
  await app.press("id:modal-merge-confirm");
  await app.wait(600);

  // d-1 stays visible in the sidebar in waiting standby (default keep_warm merge),
  // with no unarchived completed items piling up in the overview
  expect(app.layout("id:subagent-d-1")).not.toBeNull();
  expect(app.layout("id:sidebar-delivered-today-drawer")).toBeNull();
  await app.press("id:right-back-overview-btn");
  expect(app.layout("id:right-overview-pane")).not.toBeNull();
  expect(app.layout("id:briefing-archive-completed-btn")).toBeNull();
});

test("Follow-up 2 & 3 — Concise CLI Providers header (no subtitle) & zero-jitter ANNA card expand in Settings → Bots", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // Open Settings → Providers
  await app.press("id:topbar-settings-btn");
  const zhTexts = app.texts();
  expect(zhTexts).toContain("本机 CLI 服务商");
  expect(zhTexts.some((s) => s.includes("主力：Claude Code"))).toBe(false);
  expect(zhTexts.some((s) => s.includes("零 API Key，直连本机 CLI 登录态"))).toBe(false);

  // Switch to English and check concise title + no subtitle
  await app.press("id:topbar-locale-toggle");
  await app.press("id:topbar-lang-en");
  const enTexts = app.texts();
  expect(enTexts).toContain("Local CLI Providers");
  expect(enTexts.some((s) => s.includes("Primary: Claude Code"))).toBe(false);
  expect(enTexts.some((s) => s.includes("Zero API keys, uses local CLI sign-ins"))).toBe(false);

  // Bots tab is completely removed from Settings; Project settings live in ProjectSettingsModal
  expect(app.layout("id:settings-tab-bots")).toBeNull();
  expect(app.layout("id:settings-bot-card-anna")).toBeNull();
});

test("Visual Upgrade 1 & 2 — Restored transparent 32px Phantom Bot avatars & concise [CLI Logo] model · Thinking chat headers", async () => {
  // Verify original 17 Phantom Bot avatar names (zh + en) and color helper
  expect(BOT_AVATAR_IDS.length).toBe(17);
  expect(t("zh", "botAvatar.bot-01")).toBe("歪头小幽灵");
  expect(t("zh", "botAvatar.bot-17")).toBe("跳蛛");
  expect(t("en", "botAvatar.bot-01")).toBe("Tilted Ghost");
  expect(t("en", "botAvatar.bot-17")).toBe("Jumping Spider");
  expect(hexToRgba("#88C0D0", 0.12)).toBe("rgba(136, 192, 208, 0.12)");

  // Legacy boilerplate message without frozen modelId/thinking MUST NOT pull live Bot modelConfig
  expect(
    formatMessageHeaderDisplay(
      {
        kind: "captain",
        sender: "PROJECT ANNA · 项目主控",
        subtag: "antigravity · 项目主控",
      },
      { cliId: "antigravity", modelId: "gemini-4-neon", thinking: "medium" },
    ),
  ).toEqual({
    sender: "PROJECT ANNA",
    cliId: "antigravity",
    metaText: "",
  });

  expect(
    formatMessageHeaderDisplay({
      kind: "captain",
      sender: "PROJECT ANNA",
      subtag: "gemini-4-neon · Medium",
      cliId: "antigravity",
      modelId: "gemini-4-neon",
      thinking: "medium",
    }),
  ).toEqual({
    sender: "PROJECT ANNA",
    cliId: "antigravity",
    metaText: "gemini-4-neon MED",
  });

  expect(
    formatMessageHeaderDisplay({
      kind: "anna",
      sender: "ANNA · 全局主控",
      subtag: "Claude Code · claude-opus-4.6 (High · 1M)",
    }),
  ).toEqual({
    sender: "ANNA",
    cliId: "claude",
    metaText: "claude-opus-4.6 HIGH",
  });

  expect(
    formatMessageHeaderDisplay({
      kind: "captain",
      sender: "App-Core · 主控",
      subtag: "初次派单",
    }),
  ).toEqual({
    sender: "App-Core",
    cliId: undefined,
    metaText: "初次派单",
  });

  // Live UI verification
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // 1. ANNA global chat renders concise [CLI Logo] model THINKING chat headers without redundant「项目主控」
  const msgTexts = app.texts();
  expect(msgTexts).toContain("claude-opus-4.6 HIGH");
  expect(msgTexts.some((s) => s === "App-Core 项目主控")).toBe(false);
  expect(msgTexts.some((s) => s.includes("Claude Code · claude-opus-4.6"))).toBe(false);

  // Incoming server reply with structured cli/modelId/thinking renders concise `[Logo] gemini-4-neon MED`
  await emitDemoEvent(app, "chat.message", {
    message: {
      id: "srv-concise-hdr-1",
      channel: "anna",
      senderKind: "anna",
      senderName: "ANNA",
      subtag: "antigravity",
      contentMd: "精简消息头测试回复",
      createdAt: Date.now(),
      meta: { cli: "antigravity", modelId: "gemini-4-neon", thinking: "medium" },
    },
  });
  expect(app.layout("id:chat-msg-sender-srv-concise-hdr-1")).not.toBeNull();
  expect(app.layout("id:chat-msg-meta-srv-concise-hdr-1")).not.toBeNull();
  const afterTexts = app.texts();
  expect(afterTexts).toContain("gemini-4-neon MED");
  expect(afterTexts.some((s) => s.includes("antigravity · 项目主控"))).toBe(false);
});

test("Quota Ticker — vertical stock-ticker carousel glides smoothly every 5s and pauses when popover is open", async () => {
  // 1. Pure ticker math: duration in 240–280ms band, lockstep vertical offsets
  expect(QUOTA_TICKER_DURATION_MS).toBeGreaterThanOrEqual(240);
  expect(QUOTA_TICKER_DURATION_MS).toBeLessThanOrEqual(280);
  expect(computeQuotaTickerOffsets(0, QUOTA_TICKER_HEIGHT)).toEqual({
    outgoingY: 0,
    incomingY: QUOTA_TICKER_HEIGHT,
  });
  const mid = computeQuotaTickerOffsets(0.5, QUOTA_TICKER_HEIGHT);
  expect(mid.outgoingY).toBeLessThan(0);
  expect(mid.incomingY).toBeGreaterThan(0);
  expect(mid.incomingY - mid.outgoingY).toBe(QUOTA_TICKER_HEIGHT);
  expect(computeQuotaTickerOffsets(1, QUOTA_TICKER_HEIGHT)).toEqual({
    outgoingY: -QUOTA_TICKER_HEIGHT,
    incomingY: 0,
  });

  // 2. Live fake-clock UI verification in Demo mode (multiple CLIs enabled)
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    clock: {},
  });

  const activeCli = () => app.accessibility("id:sidebar-quota-bar")?.value;
  const firstCli = activeCli();
  expect(firstCli).toBeTruthy();
  expect(app.layout("id:sidebar-quota-ticker-viewport")).not.toBeNull();
  expect(app.layout("id:sidebar-quota-ticker-outgoing")).toBeNull();

  // Trigger 5s ticker switch -> outgoing & incoming both mounted mid-glide
  await app.wait(QUOTA_TICKER_INTERVAL_MS + 40);
  const secondCli = activeCli();
  expect(secondCli).toBeTruthy();
  expect(secondCli).not.toBe(firstCli);
  expect(app.layout("id:sidebar-quota-ticker-outgoing")).not.toBeNull();
  expect(app.layout("id:sidebar-quota-ticker-current")).not.toBeNull();

  // Finish the ~260ms glide -> outgoing cleanly unmounts and row settles
  await app.wait(QUOTA_TICKER_DURATION_MS + 60);
  expect(app.layout("id:sidebar-quota-ticker-outgoing")).toBeNull();
  expect(app.layout("id:sidebar-quota-ticker-current")).not.toBeNull();

  // Opening the quota popover pauses the carousel completely
  await app.press("id:sidebar-quota-bar");
  expect(app.layout("id:sidebar-quota-popover")).not.toBeNull();
  await app.wait(QUOTA_TICKER_INTERVAL_MS + 500);
  expect(activeCli()).toBe(secondCli);
  expect(app.layout("id:sidebar-quota-ticker-outgoing")).toBeNull();
});

test("Release Polish 2, 4, 6, 7 & 8 — Paste dedup/fallback, switch-back scroll-to-bottom, frozen history headers, ANNA ΛNИΛ wordmark, and silent image sniffing", async () => {
  // --- Item 2: PasteEvent.tooLarge array handling & zero duplicate daemon clipboard probe ---
  expect(hasTooLargePasteFiles({ tooLarge: [] })).toBe(false);
  expect(hasTooLargePasteFiles({ tooLarge: undefined })).toBe(false);
  expect(hasTooLargePasteFiles({ tooLarge: [{ name: "huge.png", type: "image/png", size: 25_000_000 }] })).toBe(true);
  // Normal e.files image paste MUST NOT probe daemon clipboard again
  expect(
    resolvePasteDaemonFallback({
      fileCount: 1,
      builtImageCount: 1,
      hasTooLarge: false,
      hasUris: false,
      hasText: false,
    }),
  ).toBe("none");
  expect(
    resolvePasteDaemonFallback({
      fileCount: 1,
      builtImageCount: 1,
      hasTooLarge: true,
      hasUris: false,
      hasText: false,
    }),
  ).toBe("none");
  // tooLarge with zero built images -> silent fallback to daemon readClipboardImage
  expect(
    resolvePasteDaemonFallback({
      fileCount: 0,
      builtImageCount: 0,
      hasTooLarge: true,
      hasUris: false,
      hasText: false,
    }),
  ).toBe("fallback_too_large");
  // Plain text paste with empty tooLarge: [] -> none
  expect(
    resolvePasteDaemonFallback({
      fileCount: 0,
      builtImageCount: 0,
      hasTooLarge: false,
      hasUris: false,
      hasText: true,
    }),
  ).toBe("none");

  // --- Item 4: Conversation-switch scroll-to-bottom settle lock ---
  // Fresh conversation switch (prevContentHeight === 0, offsetY === 0) MUST stay stuck to bottom
  expect(
    computeNextStickToBottom({
      wasSticking: true,
      offsetY: 0,
      viewportHeight: 600,
      contentHeight: 2400,
      prevOffsetY: 0,
      prevContentHeight: 0,
    }),
  ).toEqual({ stick: true, contentGrewWhileSticking: true });
  // During settle window after switch, intermediate non-upward scroll events keep sticking
  expect(
    computeNextStickToBottom({
      wasSticking: true,
      offsetY: 900,
      viewportHeight: 600,
      contentHeight: 2400,
      prevOffsetY: 800,
      prevContentHeight: 1600,
      settlingToBottom: true,
    }),
  ).toEqual({ stick: true, contentGrewWhileSticking: true });
  // Explicit upward user scroll still unpins even during settle window
  expect(
    computeNextStickToBottom({
      wasSticking: true,
      offsetY: 400,
      viewportHeight: 600,
      contentHeight: 2400,
      prevOffsetY: 1800,
      prevContentHeight: 2400,
      settlingToBottom: true,
    }),
  ).toEqual({ stick: false, contentGrewWhileSticking: false });

  // --- Item 6: Historical message headers stay frozen when Bot thinking / model changes ---
  const legacyNoModel = formatMessageHeaderDisplay(
    {
      kind: "anna",
      sender: "ANNA",
      subtag: "claude · 全局总控",
    },
    { cliId: "antigravity", modelId: "gemini-4-neon", thinking: "low" },
  );
  expect(legacyNoModel).toEqual({ sender: "ANNA", cliId: "claude", metaText: "" });

  const frozenMsg = formatMessageHeaderDisplay(
    {
      kind: "captain",
      sender: "App-Core",
      subtag: "",
      cliId: "claude",
      modelId: "claude-opus-4.6",
      thinking: "high",
    },
    { cliId: "antigravity", modelId: "gemini-4-neon", thinking: "low" },
  );
  expect(frozenMsg).toEqual({
    sender: "App-Core",
    cliId: "claude",
    metaText: "claude-opus-4.6 HIGH",
  });

  // --- Item 8: Auto-sniffed image tokens stay silent when unresolved/failed; explicit Markdown always renders ---
  expect(shouldRenderInlineImageCard({ explicit: false, resolved: false, loadFailed: false })).toBe(false);
  expect(shouldRenderInlineImageCard({ explicit: false, resolved: false, loadFailed: true })).toBe(false);
  expect(shouldRenderInlineImageCard({ explicit: false, resolved: true, loadFailed: true })).toBe(false);
  expect(shouldRenderInlineImageCard({ explicit: false, resolved: true, loadFailed: false })).toBe(true);
  expect(shouldRenderInlineImageCard({ explicit: true, resolved: false, loadFailed: true })).toBe(true);

  // --- Live UI Verification ---
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // Item 7: ANNA uses transparent horizontal ΛNИΛ wordmark in sidebar and ANNA chat replies (top-center stays clean in global view)
  expect(app.layout("id:sidebar-anna-wordmark")).not.toBeNull();
  expect(app.layout("id:stage-anna-wordmark")).toBeNull();
  expect(app.layout("id:chat-msg-sender-gm-2")).not.toBeNull();
  expect(app.texts().filter((x) => x === "ANNA").length).toBe(0);
  expect(app.texts()).not.toContain("ANNA · 全局主控");
  expect(app.texts()).not.toContain("全局总控");
  expect(app.texts()).not.toContain("global");

  // Item 8: Prose mentioning `anna-wordmark-dark/light.svg` MUST NOT render a broken "图片无法加载" box
  await emitDemoEvent(app, "chat.message", {
    message: {
      id: "srv-sniff-silent-1",
      channel: "anna",
      senderKind: "anna",
      senderName: "ANNA",
      contentMd: "主题切换时会自动在 anna-wordmark-dark/light.svg 与 foo/missing-diagram.png 之间切换，无需手工配置。",
      createdAt: Date.now(),
      meta: { cli: "claude", modelId: "claude-opus-4.6", thinking: "high" },
    },
  });
  await app.wait(60);
  expect(app.layout("id:md-inline-image-light.svg")).toBeNull();
  expect(app.layout("id:md-inline-image-missing-diagram.png")).toBeNull();
  expect(app.texts().join("\n")).not.toContain("图片无法加载");

  // Item 4: Populate ANNA chat past one viewport, switch to App-Core and switch back -> lands at very bottom
  for (let i = 1; i <= 8; i += 1) {
    await emitDemoEvent(app, "chat.message", {
      message: {
        id: `srv-switch-bot-${i}`,
        channel: "anna",
        senderKind: "anna",
        senderName: "ANNA",
        contentMd: `历史消息 #${i}：${"长段落内容测试，确保滚动区域超过一屏高度。".repeat(4)}`,
        createdAt: Date.now() + i,
        meta: { cli: "claude", modelId: "claude-opus-4.6", thinking: "high" },
      },
    });
  }
  await app.press("id:sidebar-project-standby-toggle-proj-app-core");
  await app.press("id:subagent-w-1");
  await app.press("id:sidebar-card-anna");
  await app.wait(100);
  const bottomAnchor = app.layout("id:chat-scroll-bottom-anchor");
  expect(bottomAnchor).not.toBeNull();
  expect(bottomAnchor?.clipped).toBe(false);

  // Item 6: Historical message header remains `claude-opus-4.6 HIGH` after changing ANNA's thinking level
  await app.press("id:composer-model-picker-btn");
  await app.press("id:picker-think-low");
  await app.press("id:composer-model-picker-btn");
  const textsAfterThinkChange = app.texts();
  expect(textsAfterThinkChange).toContain("claude-opus-4.6 HIGH");
  expect(textsAfterThinkChange).not.toContain("claude-opus-4.6 LOW");
});

test("Final 6 Polish — Project logoUrl priority, Settings Bots group removal, MemoryView real RPC & card layout, zero-drift AnnaSpinner keyframes, cornerStyle radius, and compact Direct toggle", async () => {
  // 1. Project logoUrl priority helper
  expect(
    resolveProjectAvatarLogoUrl({ logoUrl: "http://127.0.0.1:48219/assets/project-logo/p1", logoMode: "auto" }),
  ).toBe("http://127.0.0.1:48219/assets/project-logo/p1");
  expect(
    resolveProjectAvatarLogoUrl({ logoUrl: "http://127.0.0.1:48219/assets/project-logo/p1", logoMode: undefined }),
  ).toBe("http://127.0.0.1:48219/assets/project-logo/p1");
  expect(
    resolveProjectAvatarLogoUrl({ logoUrl: "http://127.0.0.1:48219/assets/project-logo/p1", logoMode: "monogram" }),
  ).toBeNull();
  expect(resolveProjectAvatarLogoUrl({ logoUrl: null, logoMode: "auto" })).toBeNull();

  // 4. Zero-drift AnnaSpinner pure GPUI 4-beat synchronized keyframes
  const specs = buildAnnaSpinnerMotionSpecs(ANNA_SPINNER_STEP_MS, 0);
  expect(specs.cycleDurationMs).toBe(ANNA_SPINNER_STEP_MS * 4);
  expect(specs.rotate.duration).toBe(specs.cycleDurationMs);
  expect(specs.glyphOpacity["Λ"].duration).toBe(specs.cycleDurationMs);
  expect(specs.glyphOpacity.N.duration).toBe(specs.cycleDurationMs);
  expect(specs.glyphOpacity["И"].duration).toBe(specs.cycleDurationMs);

  // 5. BriefingBoard / Overview / Memory card chrome radius follows global cornerStyle (0px sharp vs 6px rounded)
  expect(resolveCardChrome(getThemePalette("dark", "nord", "frost", "sharp")).radius).toBe(0);
  expect(resolveCardChrome(getThemePalette("dark", "nord", "frost", "rounded")).radius).toBe(6);

  // 6. Compact Direct toggle i18n copy
  expect(t("zh", "composer.directWorkerOff")).toBe("直发");
  expect(t("zh", "composer.directWorkerOn")).toBe("直发");
  expect(t("en", "composer.directWorkerOff")).toBe("Direct");
  expect(t("en", "composer.directWorkerOn")).toBe("Direct");

  // 3. MemoryView RPC hydration & live UI (no duplicate Execution Plan, no 01/03/04 numbered prefixes)
  const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const fakeClient = {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    connect: async (onState: (s: DaemonConnectionState) => void) => {
      onState("connected");
      return "connected" as const;
    },
    disconnect: () => {},
    sendRpc: (method: string, params: Record<string, unknown>) => {
      rpcCalls.push({ method, params });
      return true;
    },
    callRpc: async (method: string, params: Record<string, unknown> = {}) => {
      rpcCalls.push({ method, params });
      if (method === "system.hello") {
        return {
          daemonVersion: "1.0.0",
          pid: 1,
          port: 48219,
          instanceId: "inst-mem",
          currentSeqId: 1,
          syncMode: "full_snapshot",
          snapshot: {
            systemState: { annaCliDriver: "claude", globalMemoryVersion: 1 },
            projects: [],
            botGroups: [],
            recentAnnaMessages: [],
            pendingDecisions: [],
            globalMemory: [],
          },
        };
      }
      if (method === "memory.getProject") {
        return {
          projectId: params.projectId,
          version: 7,
          estimatedTokens: 1450,
          preferences: [{ id: "pm-1", content: "前端使用 Helix Mono + 微软雅黑 UI", versionAdded: 5 }],
          redlines: [{ id: "pm-2", content: "禁止直接在主分支修改源码", versionAdded: 2 }],
          decisions: [{ id: "pm-3", title: "缓存策略", content: "采用 SQLite 持久化", decidedBy: "VILLA", createdAt: Date.now() }],
          verifiedFacts: [{ id: "pm-4", content: "nsh check 与 nsh test 在 Windows 下稳定通过", versionAdded: 6 }],
        };
      }
      if (method === "memory.getGlobal") {
        return {
          version: 3,
          items: [
            { id: "gm-1", category: "redline", content: "严格在隔离 Git Worktree 编码", source: "user" },
            { id: "gm-2", category: "fact", content: "daemon 默认端口 48219", source: "anna" },
          ],
          recentProjectDecisions: [],
        };
      }
      if (method === "memory.addProject") {
        return {
          version: 8,
          item: { id: "pm-added-1", category: params.category, content: params.content, versionAdded: 8 },
        };
      }
      return {};
    },
  } as unknown as AnnaClient;
  const memStore = createAnnaStore({ demoMode: false, client: fakeClient });
  await memStore.connectDaemon();
  await memStore.loadGlobalMemory();
  expect(memStore.globalState().memoryVersion).toBe(3);
  expect(memStore.globalState().memoryItems?.length).toBe(2);
  expect(memStore.globalState().preferences).toContain("严格在隔离 Git Worktree 编码");
  memStore.disposeConnection();

  // Live Demo UI verification for MemoryView (zero Execution Plan, zero 01/03/04 prefixes, working add/delete)
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });
  await app.press("id:stage-tab-memory");
  await app.press("id:memory-scope-proj-proj-app-core");
  expect(app.layout("id:memory-view-root")).not.toBeNull();
  expect(app.layout("id:memory-card-preferences")).not.toBeNull();
  expect(app.layout("id:memory-card-decisions")).not.toBeNull();
  expect(app.layout("id:memory-card-facts")).not.toBeNull();
  const memTexts = app.texts().join("\n");
  expect(memTexts).not.toContain("01 / ");
  expect(memTexts).not.toContain("02 / ");
  expect(memTexts).not.toContain("03 / ");
  expect(memTexts).not.toContain("04 / ");
  expect(memTexts).not.toContain("当前执行计划");
  await app.type("id:memory-add-pref-input", "统一使用全局 cornerStyle 圆角开关");
  await app.press("id:memory-add-pref-btn");
  expect(app.texts().join("\n")).toContain("统一使用全局 cornerStyle 圆角开关");
  await app.type("id:memory-add-fact-input", "已验证 MemoryView 真实接入数据库记忆");
  await app.press("id:memory-add-fact-btn");
  expect(app.texts().join("\n")).toContain("已验证 MemoryView 真实接入数据库记忆");
});

test("Sub-Agent Inline Rename — LeftSidebar menu, Enter/Esc inline edit, subagent.rename RPC, graceful fallback, and real-time subagent.updated sync", async () => {
  const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let onServerEvent: ((ev: { seqId: number; ts: number; type: string; projectId?: string; payload: Record<string, unknown> }) => void) | null = null;
  let shouldFailRename = false;

  const fakeClient = {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    connect: async (
      onState: (s: DaemonConnectionState) => void,
      onEvent?: (ev: { seqId: number; ts: number; type: string; projectId?: string; payload: Record<string, unknown> }) => void,
    ) => {
      onServerEvent = onEvent ?? null;
      onState("connected");
      return "connected" as const;
    },
    disconnect: () => {},
    sendRpc: (method: string, params: Record<string, unknown>) => {
      rpcCalls.push({ method, params });
      return true;
    },
    callRpc: async (method: string, params: Record<string, unknown> = {}) => {
      rpcCalls.push({ method, params });
      if (method === "system.hello") {
        return {
          daemonVersion: "1.0.0",
          pid: 1,
          port: 48219,
          instanceId: "inst-rename",
          currentSeqId: 1,
          syncMode: "full_snapshot",
          snapshot: {
            systemState: { annaCliDriver: "claude", globalMemoryVersion: 1 },
            projects: [
              {
                id: "proj-live-1",
                name: "ANNA",
                handle: "anna",
                botKind: "dev",
                orchestratorCli: "claude",
                subAgents: [
                  {
                    id: "sa-live-1",
                    projectId: "proj-live-1",
                    code: "WORKER-1",
                    role: "worker",
                    roleLabel: "前端开发",
                    taskTitle: "初始任务",
                    status: "running",
                    cliDriver: "claude",
                    branch: "wt/worker-1",
                  },
                ],
              },
            ],
            botGroups: [],
            recentAnnaMessages: [],
            pendingDecisions: [],
            globalMemory: [],
          },
        };
      }
      if (method === "subagent.rename") {
        if (shouldFailRename) {
          throw new Error("Unknown method: subagent.rename");
        }
        return {
          subAgent: {
            id: String(params.subAgentId),
            projectId: "proj-live-1",
            code: String(params.code ?? "WORKER-1"),
            roleLabel: String(params.roleLabel ?? "前端开发"),
            taskTitle: String(params.taskTitle ?? "初始任务"),
            status: "running",
            cliDriver: "claude",
            branch: "wt/worker-1",
          },
        };
      }
      return {};
    },
  } as unknown as AnnaClient;

  const liveStore = createAnnaStore({ demoMode: false, client: fakeClient });
  liveStore.connectDaemon();
  for (let i = 0; i < 10 && liveStore.projects().length === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 10));
  }
  expect(liveStore.projects()[0]?.agents[0]?.code).toBe("WORKER-1");

  // 1. Successful RPC rename updates code & handle immediately
  const okRes = await liveStore.renameSubAgent("sa-live-1", { code: "FE-WORKER" });
  expect(okRes.ok).toBe(true);
  expect(
    rpcCalls.some(
      (c) =>
        c.method === "subagent.rename" &&
        c.params.subAgentId === "sa-live-1" &&
        c.params.code === "FE-WORKER",
    ),
  ).toBe(true);
  expect(liveStore.projects()[0]?.agents[0]?.code).toBe("FE-WORKER");

  // 2. Graceful error handling when daemon hasn't restarted yet (rolls back optimistic state cleanly)
  shouldFailRename = true;
  const failRes = await liveStore.renameSubAgent("sa-live-1", { code: "UNSYNCED-NAME" });
  expect(failRes.ok).toBe(false);
  expect(failRes.error).toContain("subagent.rename");
  expect(liveStore.projects()[0]?.agents[0]?.code).toBe("FE-WORKER");
  shouldFailRename = false;

  // 3. Real-time `subagent.updated` event syncs code / roleLabel / taskTitle immediately (zero restart/re-snapshot)
  expect(onServerEvent).not.toBeNull();
  onServerEvent!({
    seqId: 2,
    ts: Date.now(),
    type: "subagent.updated",
    projectId: "proj-live-1",
    payload: {
      subAgent: {
        id: "sa-live-1",
        projectId: "proj-live-1",
        code: "UI-LEAD",
        roleLabel: "UI 架构师",
        taskTitle: "实时同步任务标题",
        status: "running",
        cliDriver: "claude",
        branch: "wt/worker-1",
      },
    },
  });
  const afterEvent = liveStore.projects()[0]?.agents[0];
  expect(afterEvent?.code).toBe("UI-LEAD");
  expect(afterEvent?.taskTitle).toBe("实时同步任务标题");
  liveStore.disposeConnection();

  // 4. Live UI verification in LeftSidebar (Demo mode)
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });
  await app.press("id:sidebar-project-standby-toggle-proj-app-core");
  expect(app.layout("id:subagent-w-1")).not.toBeNull();

  // Right-click sub-agent row -> click Rename -> Escape cancels cleanly
  await app.rightClick("id:subagent-w-1");
  expect(app.layout("id:agent-menu-rename-w-1")).not.toBeNull();
  await app.press("id:agent-menu-rename-w-1");
  expect(app.layout("id:sidebar-agent-rename-input-w-1")).not.toBeNull();
  await app.keyboard.press("escape");
  expect(app.layout("id:sidebar-agent-rename-input-w-1")).toBeNull();

  // Reopen -> type new name -> submit -> row reflects new code immediately
  await app.rightClick("id:subagent-w-1");
  await app.press("id:agent-menu-rename-w-1");
  expect(app.layout("id:sidebar-agent-rename-input-w-1")).not.toBeNull();
  await app.clear("id:sidebar-agent-rename-input-w-1");
  await app.type("id:sidebar-agent-rename-input-w-1", "FE-WORKER");
  await app.submit("id:sidebar-agent-rename-input-w-1");
  expect(app.layout("id:sidebar-agent-rename-input-w-1")).toBeNull();
  expect(app.texts().join("\n")).toContain("FE-WORKER");
});

test("Sub-Agent Spinner Guard — keeps LeftSidebar spinner, global pulse count, and ChatView stop/spinner alive while turn is running even if status is waiting/review", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // Baseline: demo has 3 running sub-agents globally, while `d-1` (DESIGNER-1) has status "review" (no spinner)
  expect(app.layout("id:subagent-spinner-d-1")).toBeNull();
  expect(app.count("id:sidebar-anna-pulse >> text:3")).toBe(1);

  // An active turn starts on `d-1` while its status remains "review"
  await emitDemoEvent(app, "chat.activity", {
    event: "turn_start",
    turn: {
      turnId: "turn-d1-bg-1",
      scope: { kind: "subagent", id: "d-1", name: "DESIGNER-1", projectId: "proj-app-core" },
      startedAt: Date.now(),
      endedAt: null,
      status: "running",
      toolCalls: 0,
      modelId: "gemini-4-neon",
    },
  });

  // LeftSidebar sub-agent row MUST show AnnaSpinner AND global pulse count MUST increment to 4
  expect(app.layout("id:subagent-spinner-d-1")).not.toBeNull();
  expect(app.count("id:sidebar-anna-pulse >> text:4")).toBe(1);

  // Even if `subagent.updated` flips `d-1` status to "waiting" mid-turn, spinner stays alive
  await emitDemoEvent(app, "subagent.updated", {
    subAgent: {
      id: "d-1",
      projectId: "proj-app-core",
      code: "DESIGNER-1",
      status: "waiting",
    },
  });
  expect(app.layout("id:subagent-spinner-d-1")).not.toBeNull();
  expect(app.count("id:sidebar-anna-pulse >> text:4")).toBe(1);

  // Selecting `d-1` shows ChatView streaming indicator + Stop button
  await app.press("id:subagent-d-1");
  expect(app.layout("id:chat-streaming-indicator")).not.toBeNull();
  expect(app.layout("id:chat-stop-btn")).not.toBeNull();

  // Once the turn ends, spinner & stop button clear and global pulse count returns to 3
  await emitDemoEvent(app, "chat.activity", {
    event: "turn_end",
    turn: {
      turnId: "turn-d1-bg-1",
      scope: { kind: "subagent", id: "d-1", name: "DESIGNER-1", projectId: "proj-app-core" },
      startedAt: Date.now() - 2000,
      endedAt: Date.now(),
      status: "ok",
      toolCalls: 1,
      modelId: "gemini-4-neon",
    },
  });
  expect(app.layout("id:subagent-spinner-d-1")).toBeNull();
  expect(app.count("id:sidebar-anna-pulse >> text:3")).toBe(1);
  expect(app.layout("id:chat-stop-btn")).toBeNull();
});
