import { expect, open, test } from "nsh/test";
import { createDemoFinishedTurns } from "./src/client/mockData";
import {
  ANNA_SPINNER_FRAMES,
  ANNA_SPINNER_STEP_MS,
  annaSpinnerGlyphAt,
  nextAnnaSpinnerFrame,
} from "./src/components/AnnaSpinner";
import { fuzzyBotMatch } from "./src/components/ChatView";
import {
  buildEnrichedMarkdownDocument,
  tintCurrentColorSvgToDataUrl,
} from "./src/components/MarkdownMessage";
import * as slidingTabs from "./src/components/SlidingTabs";
import * as motionTokens from "./src/theme/motion";

test("verifies TopBar icon order, floating ModelPicker, LeftSidebar quota bar, RightPane minimal header, FileTree + drives, and Bot groups", async () => {
  const app = await open("./App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // 1. V2 Default startup: Two-column focus (RightPane Inspector collapsed by default)
  // LeftSidebar integrates streamlined ANNA card + conditional pending pill + 3-tier Briefing waterfall (zero duplicate RightPane Briefing)
  const initialTexts = app.texts();
  const initialJoined = initialTexts.join("\n");
  expect(initialTexts).not.toContain("BOTS");
  expect(initialTexts).not.toContain("就绪");
  expect(app.layout("id:sidebar-card-bots")).toBeNull();
  expect(app.layout("id:sidebar-anna-settings-btn")).toBeNull();
  expect(app.layout("id:sidebar-card-anna")).not.toBeNull();
  expect(app.layout("id:sidebar-anna-wordmark")).not.toBeNull();
  // In Global ANNA view, top-center ANNA wordmark is hidden to avoid duplicating the top-left ANNA master card
  expect(app.layout("id:stage-anna-wordmark")).toBeNull();
  expect(app.layout("id:sidebar-pending-decisions-pill")).not.toBeNull();
  expect(app.layout("id:sidebar-briefing-panel")).not.toBeNull();
  // Bottom-left Recent/Archived drawer was unified into BriefingBoard
  expect(app.layout("id:sidebar-delivered-today-drawer")).toBeNull();
  expect(initialTexts.filter((x) => x === "ANNA").length).toBe(0);
  expect(initialTexts).toContain("App-Core");
  expect(initialTexts).toContain("API-Service");
  expect(initialTexts).toContain("Win-Node-Ops");
  expect(initialJoined).not.toContain("DIFF ·");
  // RightPane starts open on restored Briefing (`right-overview-pane`); no raw code dumped
  expect(app.layout("id:right-pane-inner")).not.toBeNull();
  expect(app.layout("id:right-overview-pane")).not.toBeNull();
  expect(app.layout("id:right-code-pane")).toBeNull();

  // 1a. LeftSidebar has NO duplicate global pulse bar or sub-agent task checklists (owned by RightPane Briefing)
  expect(app.layout("id:sidebar-briefing-pulse")).toBeNull();
  expect(app.layout("id:anna-focus-filter-bar")).toBeNull();

  // 1b. Strict TopBar right toolbar left-to-right order + borderless 44px TitleBar with hoisted stage tabs:
  // Top-left logo strip is removed so LeftSidebar & its vertical divider run flush to y=0;
  // ANNA master card sits at the top of LeftSidebar (64px) and quota card floats at the bottom.
  const titlebarBox = app.layout("id:custom-titlebar");
  const sidebarBox = app.layout("id:left-sidebar-v2");
  const annaCardTop = app.layout("id:sidebar-card-anna");
  const quotaCardBox = app.layout("id:sidebar-quota-bar");
  expect(titlebarBox && sidebarBox && annaCardTop && quotaCardBox).toBeTruthy();
  if (titlebarBox && sidebarBox && annaCardTop && quotaCardBox) {
    expect(titlebarBox.height).toBe(44);
    expect(sidebarBox.y).toBe(0);
    expect(annaCardTop.y).toBe(12);
    expect(annaCardTop.height).toBeGreaterThanOrEqual(60);
    expect(quotaCardBox.x).toBe(12);
    expect(quotaCardBox.height).toBe(36);
  }
  expect(app.layout("id:topbar-wordmark")).toBeNull();
  expect(app.layout("id:topbar-breaker")).toBeNull();
  expect(app.layout("id:topbar-rightpane-toggle")).toBeNull();
  expect(app.layout("id:topbar-briefing-wordmark")).toBeNull();
  expect(app.layout("id:topbar-briefing-btn")).toBeNull();
  expect(app.layout("id:topbar-memory-btn")).toBeNull();
  expect(app.layout("id:stage-tab-briefing")).toBeNull();
  expect(app.layout("id:sidebar-anna-briefing-toggle")).not.toBeNull();
  const bTheme = app.layout("id:topbar-theme-toggle");
  const bLocale = app.layout("id:topbar-locale-toggle");
  const bFileTree = app.layout("id:topbar-filetree-btn");
  const bCalendar = app.layout("id:topbar-calendar-btn");
  const bAudit = app.layout("id:topbar-audit-btn");
  const bSettings = app.layout("id:topbar-settings-btn");
  expect(bTheme && bLocale && bFileTree && bCalendar && bAudit && bSettings).toBeTruthy();
  if (bTheme && bLocale && bFileTree && bCalendar && bAudit && bSettings) {
    expect(bTheme.x).toBeLessThan(bLocale.x);
    expect(bLocale.x).toBeLessThan(bFileTree.x);
    expect(bFileTree.x).toBeLessThan(bCalendar.x);
    expect(bCalendar.x).toBeLessThan(bAudit.x);
    expect(bAudit.x).toBeLessThan(bSettings.x);
    // All 6 right toolbar buttons use uniform even 32x32 sizing for razor-sharp 18px Solar icons
    for (const btn of [bTheme, bLocale, bFileTree, bCalendar, bAudit, bSettings]) {
      expect(btn.width).toBe(32);
      expect(btn.height).toBe(32);
    }
  }

  // 1b-2. LeftSidebar running Λ pulse spinner + Compact single-row 40px CenterStage header
  expect(app.layout("id:subagent-spinner-r-1")).not.toBeNull();
  expect(app.layout("id:sidebar-anna-spinner")).not.toBeNull();
  expect(initialJoined).not.toContain("跨项目决策聚拢与总控");
  expect(app.layout("id:stage-anna-wordmark")).toBeNull();
  expect(app.layout("id:stage-heading-handle")).toBeNull();
  expect(app.layout("id:stage-running-spinner")).toBeNull();
  expect(initialTexts).not.toContain("@anna");
  const stageHeader = app.layout("id:stage-header-bar");
  const stageTabs = app.layout("id:stage-tabs-strip");
  const rightCard = app.layout("id:right-pane");
  expect(app.layout("id:stage-heading-title")).toBeNull();
  expect(app.layout("id:composer-branch-hint")).toBeNull();
  expect(stageHeader && stageTabs && rightCard).toBeTruthy();
  if (stageHeader && stageTabs && titlebarBox && rightCard) {
    expect(stageHeader.height).toBe(44);
    expect(stageHeader.y).toBe(titlebarBox.y);
    // 5 pure Solar-icon mode tabs sit vertically centered on CenterStage's right rail, 12px left of floating RightPane
    expect(stageTabs.width).toBe(32);
    expect(stageTabs.height).toBe(5 * 32 + 4 * 4);
    expect(stageTabs.y).toBeGreaterThan(rightCard.y + 80);
    expect(stageTabs.x + stageTabs.width).toBeLessThanOrEqual(rightCard.x);
    expect(rightCard.x - (stageTabs.x + stageTabs.width)).toBe(12);
  }

  // 1c. Centered Composer & Reading Stream (maxWidth <= 800)
  // + Square 28x28 Up-Arrow Send button + @ Mentions Popover + / Skills Popover + Paste image attachment flow
  const composerBox = app.layout("id:orca-composer-panel");
  const streamBox = app.layout("id:chat-stream-column");
  const sendBtnBox = app.layout("id:chat-send-btn");
  expect(composerBox).not.toBeNull();
  expect(streamBox).not.toBeNull();
  expect(sendBtnBox).not.toBeNull();
  expect(app.layout("id:composer-attach-btn")).not.toBeNull();
  if (sendBtnBox) {
    expect(sendBtnBox.width).toBe(28);
    expect(sendBtnBox.height).toBe(28);
  }
  if (composerBox && streamBox) {
    expect(composerBox.width).toBeLessThanOrEqual(804);
    expect(streamBox.width).toBeLessThanOrEqual(804);
    expect(Math.abs(composerBox.x - streamBox.x)).toBeLessThanOrEqual(4);
  }

  // Test Composer '@' mention popover -> pick @app-core
  await app.type("id:chat-composer-input", "@");
  await app.wait(40);
  expect(app.layout("id:composer-mention-popover")).not.toBeNull();
  expect(app.layout("id:mention-item-anna")).not.toBeNull();
  expect(app.layout("id:mention-item-app-core")).not.toBeNull();
  expect(app.layout("id:mention-item-worker-1")).not.toBeNull();
  await app.press("id:mention-item-app-core");
  await app.wait(40);
  expect(app.layout("id:composer-mention-popover")).toBeNull();

  // Test Composer '/' skills popover -> pick /plan -> send
  await app.type("id:chat-composer-input", "/");
  await app.wait(40);
  expect(app.layout("id:composer-skills-popover")).not.toBeNull();
  expect(app.layout("id:skill-item-plan")).not.toBeNull();
  await app.press("id:skill-item-plan");
  await app.wait(40);
  expect(app.layout("id:composer-skills-popover")).toBeNull();
  await app.press("id:chat-send-btn");
  await app.wait(40);
  expect(app.texts().join("\n")).toContain("@app-core");
  expect(app.texts().join("\n")).toContain("/plan");

  await app.paste("id:chat-composer-input", {
    files: ["C:\\Workspace\\anna\\apps\\desktop\\src\\assets\\anna-icon.png"],
  });
  await app.wait(60);
  expect(app.layout("id:composer-attachments-bar")).not.toBeNull();
  expect(app.texts()).toContain("anna-icon.png");
  // Clicking the attachment chip opens the borderless fullscreen ImageLightbox
  await app.press("anna-icon.png");
  await app.wait(60);
  expect(app.layout("id:image-lightbox-img")).not.toBeNull();
  await app.press("id:image-lightbox-backdrop");
  await app.wait(60);
  expect(app.layout("id:image-lightbox-img")).toBeNull();
  // Sending attaches it cleanly into the message stream
  await app.press("id:chat-send-btn");
  expect(app.layout("id:composer-attachments-bar")).toBeNull();
  expect(app.texts().join("\n")).toContain("anna-icon.png");

  // 1d. LeftSidebar bottom Paseo-style Quota Bar + anchored detail popover (Antigravity never polls remotely)
  expect(app.layout("id:sidebar-quota-bar")).not.toBeNull();
  // Footer shows REMAINING % (demo Claude: 28% used / 41% used -> 72% / 59% left), same semantics as SettingsPane
  expect(initialJoined).toContain("72% 5h");
  expect(initialJoined).toContain("59% wk");
  await app.press("id:sidebar-quota-bar");
  expect(app.layout("id:sidebar-quota-popover")).not.toBeNull();
  const quotaTexts = app.texts().join("\n");
  expect(quotaTexts).not.toContain("本地 CLI 额度与用量统计");
  expect(quotaTexts).toContain("Claude Code");
  expect(quotaTexts).toContain("Codex");
  expect(quotaTexts).toContain("官方 agy /usage 配额");
  await app.press("id:sidebar-quota-bar");
  await app.waitUntil(() => app.layout("id:sidebar-quota-popover") === null);
  expect(app.layout("id:sidebar-quota-popover")).toBeNull();

  // 2. Floating ModelPicker via Overlay (<= 420px wide, 44px logo rail, left-aligned directly above trigger)
  const triggerBox = app.layout("id:composer-model-picker-btn");
  expect(triggerBox).not.toBeNull();
  await app.press("id:composer-model-picker-btn");
  const pickerBox = app.layout("id:paseo-model-picker");
  const railBox = app.layout("id:picker-logo-rail");
  expect(pickerBox).not.toBeNull();
  expect(railBox).not.toBeNull();
  if (pickerBox && railBox && triggerBox) {
    expect(pickerBox.width).toBeLessThanOrEqual(420);
    expect(railBox.width).toBeLessThanOrEqual(50);
    expect(Math.abs(pickerBox.x - triggerBox.x)).toBeLessThanOrEqual(6);
    expect(pickerBox.y + pickerBox.height).toBeLessThanOrEqual(triggerBox.y + 4);
  }

  // Star Claude Sonnet 4.6 -> verify it shows up in ★ Favorites tab (headerless ModelPicker: no title bar or close ×)
  await app.press("id:picker-star-claude-sonnet-4.6");
  await app.press("id:picker-provider-favorites");
  expect(app.layout("id:model-picker-close")).toBeNull();
  expect(app.layout("id:picker-fav-claude-sonnet-4.6")).not.toBeNull();
  const favText = app.texts().join("\n");
  expect(favText).toContain("Claude Sonnet 4.6");
  expect(favText).toContain("Gemini 4 Neon");
  await app.press("id:composer-model-picker-btn");
  expect(app.layout("id:paseo-model-picker")).toBeNull();

  // 3. Clicking a review sub-agent card + View Diff opens Diff Inspector in RightPane with `← 返回简报`
  await app.press("id:subagent-d-1");
  await app.press("id:stage-agent-diff-btn");
  await app.wait(260);
  expect(app.texts().join("\n")).toContain("DIFF ·");
  expect(app.layout("id:right-filetree-toggle")).toBeNull();
  expect(app.layout("id:right-back-overview-btn")).not.toBeNull();
  expect(app.layout("id:right-close-view-btn")).toBeNull();

  // Return to global ANNA via breadcrumb
  await app.press("id:stage-breadcrumb-back-anna");

  // 4. Exclusive FileTree inside RightPane + Dynamic Windows Drives + `←` back to FileTree
  await app.press("id:topbar-filetree-btn");
  await app.wait(100);
  const filesText = app.texts().join("\n");
  expect(filesText).toContain("FILES · App-Core");
  expect(filesText).toContain("docs");
  // Expand `docs` in place -> open PROJECT_GOALS.md -> press `←` to return to FileTree
  await app.press("id:ft-entry-docs");
  await app.wait(80);
  await app.press("id:ft-entry-PROJECT_GOALS.md");
  await app.wait(80);
  expect(app.texts().join("\n")).toContain("MD · PROJECT_GOALS.md");
  await app.press("id:right-back-files-btn");
  await app.wait(80);
  expect(app.texts().join("\n")).toContain("FILES · App-Core");

  // 5. Settings -> Providers CLI Login/Logout & Single-Active Mutex Multi-Account Switching + Antigravity Quota Toggle + Models visibility
  await app.press("id:topbar-settings-btn");
  // CLI cards start collapsed by default; expand Antigravity & Claude before inspecting inner drawers
  expect(app.layout("id:provider-card-body-antigravity")).toBeNull();
  expect(app.layout("id:provider-card-body-claude")).toBeNull();
  await app.press("id:provider-card-toggle-antigravity");
  await app.press("id:provider-card-toggle-claude");
  const provTexts = app.texts().join("\n");
  expect(provTexts).toContain("官方 agy /usage 配额");
  expect(provTexts).toContain("配额查询：开启");
  expect(provTexts).toContain("demo@example.com");
  // Toggle Antigravity quota query OFF -> verify fail-closed notice -> toggle back ON
  await app.press("id:provider-antigravity-quota-toggle");
  expect(app.texts().join("\n")).toContain("配额查询：已关闭");
  await app.press("id:provider-antigravity-quota-toggle");
  expect(app.texts().join("\n")).toContain("配额查询：开启");

  // Expand Claude multi-account mutex drawer -> switch from primary to work slot (auto-logs out previous)
  await app.press("id:provider-accounts-toggle-claude");
  const claudeAcctTexts = app.texts().join("\n");
  expect(claudeAcctTexts).toContain("单活互斥：切换将先退出当前账号");
  await app.press("id:provider-switch-claude-claude-work");
  expect(app.texts().join("\n")).toContain("studio@example.com");

  // Logout & One-Click Re-Login
  await app.press("id:provider-logout-btn-claude");
  expect(app.texts().join("\n")).toContain("未登录");
  await app.press("id:provider-login-btn-claude");
  expect(app.texts().join("\n")).toContain("demo@example.com");

  // Antigravity compliance notice inside account drawer
  await app.press("id:provider-accounts-toggle-antigravity");
  expect(app.texts().join("\n")).toContain("Google 合规提示：严禁高频或自动切号");

  // Tab strip: both legacy `Models` and `Bots` tabs are completely removed
  expect(app.layout("id:settings-tab-models")).toBeNull();
  expect(app.layout("id:settings-tab-bots")).toBeNull();
  expect(app.count("text:Bots")).toBe(0);

  // Model visibility / favorites moved into Providers → per-CLI collapsible section (collapsed by default)
  expect(app.layout("id:provider-models-box-claude")).not.toBeNull();
  expect(app.layout("id:provider-models-drawer-claude")).toBeNull();
  expect(app.layout("id:model-vis-toggle-claude-claude-haiku-4.5")).toBeNull();
  await app.press("id:provider-models-toggle-claude");
  expect(app.layout("id:provider-models-drawer-claude")).not.toBeNull();
  expect(app.layout("id:model-fav-toggle-claude-claude-haiku-4.5")).not.toBeNull();
  await app.press("id:model-vis-toggle-claude-claude-haiku-4.5");
  await app.press("id:composer-model-picker-btn");
  await app.press("id:picker-provider-claude");
  expect(app.layout("id:picker-model-claude-opus-4.6")).not.toBeNull();
  expect(app.layout("id:picker-model-claude-haiku-4.5")).toBeNull();
  await app.press("id:composer-model-picker-btn");
  expect(app.layout("id:paseo-model-picker")).toBeNull();

  // 6. Right-click project header 「项目设置」 → opens standalone ProjectSettingsModal cleanly (Bots settings tab retired)
  expect(app.layout("id:settings-bots-panel")).toBeNull();
  expect(app.layout("id:right-bot-settings-pane")).toBeNull();
  await app.rightClick("id:sidebar-project-collapse-proj-win-ops");
  expect(app.layout("id:anna-context-menu")).not.toBeNull();
  await app.press("id:project-menu-settings-proj-win-ops");
  expect(app.layout("id:modal-project-settings-card")).not.toBeNull();
  await app.press("id:modal-project-settings-cancel");
  expect(app.layout("id:modal-project-settings-card")).toBeNull();

  // 7. Collapse RightPane cleanly via the sole ANNA card Briefing toggle (waits for 200ms flush glide to unmount)
  await app.press("id:sidebar-anna-briefing-toggle");
  await app.wait(260);
  expect(app.layout("id:right-settings-pane")).toBeNull();

  // 7c. Settings has no Bots tab or Bot Groups manager card
  await app.press("id:topbar-settings-btn");
  expect(app.layout("id:settings-tab-bots")).toBeNull();
  expect(app.layout("id:settings-bot-groups-card")).toBeNull();
  await app.press("id:sidebar-anna-briefing-toggle");
  await app.wait(260);

  // 7d. Custom Self-Drawn ContextMenu Permission Boundaries (NEVER pushes list!)
  const panelBefore = app.layout("id:sidebar-briefing-panel");
  await app.rightClick("id:bot-global-anna");
  const panelAfter = app.layout("id:sidebar-briefing-panel");
  expect(app.layout("id:anna-context-menu")).not.toBeNull();
  // Popup menu MUST NOT push list rows down!
  if (panelBefore && panelAfter) {
    expect(panelAfter.y).toBe(panelBefore.y);
  }
  // ANNA MUST NOT have Archive or Delete actions!
  expect(app.layout("id:bot-menu-settings-anna")).not.toBeNull();
  expect(app.layout("id:bot-menu-stop-anna")).not.toBeNull();
  expect(app.layout("id:bot-menu-archive-anna")).toBeNull();
  expect(app.layout("id:bot-menu-delete-anna")).toBeNull();
  // Clicking outside (on the full-screen backdrop) immediately dismisses the self-drawn ContextMenu
  await app.press("id:anna-context-menu-backdrop", { position: { x: 720, y: 450 } });
  expect(app.layout("id:anna-context-menu")).toBeNull();

  // Archive a Sub-Agent session on App-Core via right-click context menu (unfold standby tier first)
  await app.press("id:sidebar-project-standby-toggle-proj-app-core");
  await app.rightClick("id:subagent-w-1");
  expect(app.layout("id:agent-menu-archive-w-1")).not.toBeNull();
  await app.press("id:agent-menu-archive-w-1");
  expect(app.layout("id:subagent-w-1")).toBeNull();

  // 8. Centered New Project Modal (via ANNA '+' dropdown menu) + Decision + Memory (Zero DAG) + PTY Terminal
  await app.press("id:sidebar-new-project");
  expect(app.layout("id:sidebar-add-menu")).not.toBeNull();
  await app.press("id:sidebar-add-menu-new-project");
  const newBotBox = app.layout("id:modal-new-project-card");
  expect(newBotBox).not.toBeNull();
  if (newBotBox) {
    expect(Math.abs(newBotBox.x + newBotBox.width / 2 - 720)).toBeLessThan(12);
    expect(Math.abs(newBotBox.y + newBotBox.height / 2 - 450)).toBeLessThan(12);
  }
  await app.press("id:new-proj-mode-daily");
  await app.type("id:new-proj-name-input", "Reading-Digest");
  await app.press("id:new-proj-confirm-btn");
  expect(app.texts()).toContain("Reading-Digest");

  await app.press("id:bot-global-anna");
  await app.press("id:decision-opt-DC-01-opt_sqlite");
  await app.press("id:stage-tab-memory");
  await app.press("id:memory-scope-proj-proj-app-core");
  const memTexts = app.texts().join("\n");
  expect(app.layout("id:memory-card-preferences")).not.toBeNull();
  expect(memTexts).not.toContain("当前执行计划");
  expect(memTexts).toContain("[#DC-01]");
  expect(memTexts).not.toContain("DAG");

  await app.press("id:subagent-r-1");
  await app.press("id:stage-tab-terminal");
  await app.press("id:term-force-stop-btn");
  expect(app.texts().join("\n")).toContain("[STOP] 已单点强制停止");
  await app.press("id:term-mode-pty");
  expect(app.texts()).toContain("PTY 原生终端");
});

test("switches locale cleanly between zh and en from TopBar dropdown menu and Settings Workspace", async () => {
  const app = await open("./App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  expect(app.texts().join("\n")).toContain("活跃");

  await app.press("id:topbar-locale-toggle");
  expect(app.layout("id:topbar-locale-menu")).not.toBeNull();
  await app.press("id:topbar-lang-en");
  expect(app.layout("id:topbar-locale-menu")).toBeNull();

  // Verify English LeftSidebar Briefing pulse + pure-icon CenterStage tab accessibility labels cleanly updated
  const enJoined = app.texts().join("\n");
  expect(app.accessibility("id:stage-tab-chat")?.label).toBe("Chat");
  expect(app.accessibility("id:stage-tab-automations")?.label).toBe("Automations");
  expect(app.accessibility("id:stage-tab-hooks")?.label).toBe("Hooks");
  expect(app.accessibility("id:stage-tab-memory")?.label).toBe("Memory");
  expect(app.accessibility("id:stage-tab-terminal")?.label).toBe("Terminal");
  expect(enJoined).toContain("Review");
  expect(enJoined).toContain("ANNA's Debrief");
  expect(enJoined).not.toContain("DAG");

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");
  expect(app.texts().join("\n")).toContain("Interface Language");
  expect(app.texts().join("\n")).not.toContain("06 / Interface Language");
  await app.press("id:settings-lang-zh");
  expect(app.texts().join("\n")).toContain("界面语言");

  // User display name: neutral by default, trimmed on save, clearable back to neutral
  const wsTexts = app.texts().join("\n");
  expect(wsTexts).toContain("用户称呼");
  expect(wsTexts).toContain("留空则统一以中性的「你」称呼");
  expect(app.value("id:settings-user-name-input")).toBe("");
  await app.type("id:settings-user-name-input", "  Alex ");
  await app.submit("id:settings-user-name-input");
  expect(app.value("id:settings-user-name-input")).toBe("Alex");
  await app.clear("id:settings-user-name-input");
  await app.submit("id:settings-user-name-input");
  expect(app.value("id:settings-user-name-input")).toBe("");
});

test("RightPane pushes and pulls CenterStage with flush locked edges and zero inner content squish", async () => {
  const app = await open("./App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // 0. Restored RightPane starts open on Briefing at 6:4 (40% of main row); switching to Audit keeps inner pinned flush against CenterStage
  const initialMainRow = app.layout("id:workbench-main-row");
  expect(initialMainRow).not.toBeNull();
  const expectedRightWidth = Math.round((initialMainRow?.width ?? 1200) * (3 / 7));
  expect(app.layout("id:right-pane-inner")).not.toBeNull();
  await app.press("id:topbar-audit-btn");
  await app.wait(260);
  const centerAtStart = app.layout("id:center-stage-slot");
  const rightAtStart = app.layout("id:right-pane-slot");
  const innerAtStart = app.layout("id:right-pane-inner");
  expect(centerAtStart && rightAtStart && innerAtStart).toBeTruthy();
  if (centerAtStart && rightAtStart && innerAtStart) {
    expect(rightAtStart.width).toBe(expectedRightWidth);
    expect(innerAtStart.width).toBe(expectedRightWidth);
    expect(Math.abs(centerAtStart.x + centerAtStart.width - rightAtStart.x)).toBeLessThanOrEqual(1);
  }
  expect(app.texts().join("\n")).toContain("执行审计");

  // 1. Clicking TopBar Audit toggle again returns to Briefing (overview) while keeping RightPane open;
  //    then clicking the sole ANNA card Briefing toggle collapses it (inner unmounted, right-pane-slot 0 width, CenterStage fills full main row)
  await app.press("id:topbar-audit-btn");
  await app.wait(120);
  expect(app.layout("id:right-overview-pane")).not.toBeNull();
  await app.press("id:sidebar-anna-briefing-toggle");
  await app.wait(260);
  const mainRow = app.layout("id:workbench-main-row");
  const centerClosed = app.layout("id:center-stage-slot");
  const rightClosed = app.layout("id:right-pane-slot");
  expect(mainRow).not.toBeNull();
  expect(centerClosed).not.toBeNull();
  expect(app.layout("id:right-pane-inner")).toBeNull();
  if (mainRow && centerClosed) {
    expect(Math.abs(centerClosed.width - mainRow.width)).toBeLessThanOrEqual(1);
    if (rightClosed) {
      expect(rightClosed.width).toBe(0);
    }
  }

  // 2. Open RightPane: mid-glide & settled, shared edge stays locked flush & inner width stays pinned at 40%
  await app.press("id:topbar-audit-btn");
  await app.wait(60);
  const centerMidOpen = app.layout("id:center-stage-slot");
  const rightMidOpen = app.layout("id:right-pane-slot");
  const innerMidOpen = app.layout("id:right-pane-inner");
  expect(centerMidOpen && rightMidOpen && innerMidOpen).toBeTruthy();
  if (centerMidOpen && rightMidOpen && innerMidOpen) {
    // Two sequential app.layout() IPC calls can straddle 1 animation frame (~16ms); verify inner stays pinned at target width!
    expect(innerMidOpen.width).toBe(expectedRightWidth);
    expect(rightMidOpen.width).toBeGreaterThan(0);
  }

  await app.wait(240);
  const centerOpen = app.layout("id:center-stage-slot");
  const rightOpen = app.layout("id:right-pane-slot");
  const innerOpen = app.layout("id:right-pane-inner");
  expect(centerOpen && rightOpen && innerOpen).toBeTruthy();
  if (centerClosed && centerOpen && rightOpen && innerOpen) {
    expect(rightOpen.width).toBe(expectedRightWidth);
    expect(innerOpen.width).toBe(expectedRightWidth);
    expect(Math.abs(centerOpen.x + centerOpen.width - rightOpen.x)).toBeLessThanOrEqual(1);
    expect(centerOpen.width).toBe(centerClosed.width - expectedRightWidth);
  }

  // 2b. Floating RightPane sits inside 4px-grid breathing margins below the 44px borderless TopBar
  // while keeping its own crisp 40px header inside the floating card.
  const assertFloatingRightPane = () => {
    const stageHeader = app.layout("id:stage-header-bar");
    const rightHeader = app.layout("id:right-pane-header");
    const rightCard = app.layout("id:right-pane");
    const rightInner = app.layout("id:right-pane-inner");
    expect(stageHeader && rightHeader && rightCard && rightInner).toBeTruthy();
    if (stageHeader && rightHeader && rightCard && rightInner) {
      expect(stageHeader.height).toBe(44);
      expect(rightHeader.height).toBe(40);
      expect(rightCard.y).toBeGreaterThanOrEqual(stageHeader.y + stageHeader.height + 8);
      expect(rightCard.x).toBeGreaterThan(rightInner.x);
      expect(rightCard.x + rightCard.width).toBeLessThan(rightInner.x + rightInner.width);
      expect(rightCard.y + rightCard.height).toBeLessThan(rightInner.y + rightInner.height);
    }
  };
  assertFloatingRightPane();
  // Every right-column view shares the same floating card chrome: verify after switching to Files view as well
  await app.press("id:topbar-filetree-btn");
  await app.wait(120);
  if (app.layout("id:right-pane-header")) {
    assertFloatingRightPane();
  }
  await app.press("id:topbar-audit-btn");
  await app.wait(120);

  // 3. Close RightPane via sole ANNA card Briefing toggle: check immediately after press (mid-glide if still in flight) and after settle
  await app.press("id:sidebar-anna-briefing-toggle");
  const centerMidClose = app.layout("id:center-stage-slot");
  const rightMidClose = app.layout("id:right-pane-slot");
  const innerMidClose = app.layout("id:right-pane-inner");
  expect(centerMidClose).not.toBeNull();
  if (centerMidClose && rightMidClose && rightMidClose.width > 0 && innerMidClose) {
    // Still mid-glide: inner width MUST stay pinned at target width (zero squishing while sliding out!)
    expect(innerMidClose.width).toBe(expectedRightWidth);
  }

  await app.wait(260);
  const centerRestored = app.layout("id:center-stage-slot");
  const rightRestored = app.layout("id:right-pane-slot");
  expect(app.layout("id:right-pane-inner")).toBeNull();
  if (centerClosed && centerRestored) {
    expect(centerRestored.width).toBe(centerClosed.width);
    if (rightRestored) {
      expect(rightRestored.width).toBe(0);
    }
  }
});

test("Calendar & Agenda uses native nsh/base Calendar and Settings switches decoupled Surface + Accent themes", async () => {
  const app = await open("./App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // 1. Open Calendar & Agenda from TopBar -> month grid (lunar subtitles), agenda, composer
  await app.press("id:topbar-calendar-btn");
  await app.wait(260);
  expect(app.layout("id:right-calendar-pane")).not.toBeNull();
  expect(app.layout("id:right-native-calendar")).not.toBeNull();
  expect(app.layout("id:cal-month-view")).not.toBeNull();
  const calTexts = app.texts().join("\n");
  expect(calTexts).toContain("日历与日程");
  expect(calTexts).toContain("关联的 ANNA 定时任务");

  const selectedIso = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  })();
  const todayCell = app.layout(`id:cal-day-${selectedIso}`);
  expect(todayCell).not.toBeNull();
  if (todayCell) {
    // Day cells share the row evenly and never collapse into a narrow strip.
    expect(todayCell.width).toBeGreaterThanOrEqual(34);
    expect(todayCell.height).toBe(44);
  }

  // Redundant time dropdown chevron buttons stay removed (compact [HH | ▲▼] : [MM | ▲▼])
  expect(app.layout("id:calendar-hour-dropdown-btn")).toBeNull();
  expect(app.layout("id:calendar-minute-dropdown-btn")).toBeNull();

  // Month / Week / Day view switches render instantly without crashing
  await app.press("id:cal-view-week");
  await app.wait(120);
  expect(app.layout("id:cal-week-view")).not.toBeNull();
  await app.press("id:cal-view-day");
  await app.wait(120);
  expect(app.layout("id:cal-day-view")).not.toBeNull();
  await app.press("id:cal-view-month");
  await app.wait(120);
  await app.press("id:calendar-today-btn");
  await app.wait(120);

  // Composer: default collapsed -> click to expand, HH : MM stepper & typing + popover Swiss Editorial swatch + Tag + quick add
  expect(app.layout("id:calendar-composer")).toBeNull();
  await app.press("id:calendar-composer-toggle");
  await app.wait(60);
  await app.press("id:calendar-hour-inc");
  await app.type("id:calendar-minute-input", "30");
  await app.press("id:calendar-color-picker-btn");
  await app.wait(60);
  expect(app.layout("id:cal-palette-executive")).not.toBeNull();
  expect(app.layout("id:cal-palette-swiss")).not.toBeNull();
  await app.press("id:cal-color-sw-editorial-crimson");
  await app.wait(60);
  await app.press("id:cal-tag-meeting");
  await app.type("id:calendar-new-title-input", "验收旗舰主题与日历视图");
  // 15:30 overlaps the demo 15:30 review -> conflict alert blocks saving
  expect(app.layout("id:calendar-conflict-alert")).not.toBeNull();
  await app.press("id:calendar-hour-inc");
  await app.wait(60);
  expect(app.layout("id:calendar-conflict-alert")).toBeNull();
  await app.press("id:calendar-add-btn");
  await app.wait(60);
  expect(app.layout("id:calendar-composer")).toBeNull();
  const afterAdd = app.texts().join("\n");
  expect(afterAdd).toContain("16:30");
  expect(afterAdd).toContain("验收旗舰主题与日历视图");

  // 2. Open Settings -> Workspace: test decoupled Surface (incl. Catppuccin & Rose Pine) × Accent themes
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");
  expect(app.layout("id:settings-surface-nord")).not.toBeNull();
  expect(app.layout("id:settings-surface-obsidian")).not.toBeNull();
  expect(app.layout("id:settings-surface-graphite")).not.toBeNull();
  expect(app.layout("id:settings-surface-slate")).not.toBeNull();
  expect(app.layout("id:settings-surface-catppuccin")).not.toBeNull();
  expect(app.layout("id:settings-surface-rose-pine")).not.toBeNull();
  expect(app.layout("id:settings-accent-frost")).not.toBeNull();
  expect(app.layout("id:settings-accent-swiss-orange")).not.toBeNull();
  expect(app.layout("id:settings-accent-mauve")).not.toBeNull();
  expect(app.layout("id:settings-accent-rose")).not.toBeNull();

  await app.press("id:settings-surface-catppuccin");
  await app.press("id:settings-accent-rose");
  // Restore defaults cleanly so persisted storage doesn't leak into other tests
  await app.press("id:settings-surface-nord");
  await app.press("id:settings-accent-frost");
});

test("Orca Automations UI: Debrief 3-tier priority, Schedules precheck/once/routing/skipped_precheck, and Bot Templates", async () => {
  const app = await open("./App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // 1. Integrated LeftSidebar Briefing shows pending decisions pill above 3-tier waterfall
  const s1 = app.layout("id:sidebar-pending-decisions-pill");
  const s2 = app.layout("id:sidebar-briefing-panel");
  expect(s1 && s2).toBeTruthy();
  if (s1 && s2) {
    expect(s1.y).toBeLessThan(s2.y);
  }

  // 2. CenterStage -> Automations tab: skipped_precheck badge & new Orca fields (precheck, once, session, resultsTo)
  await app.press("id:stage-tab-automations");
  expect(app.layout("id:center-automations-pane")).not.toBeNull();
  expect(app.layout("id:schedule-skipped-badge-sched-anna-patrol")).not.toBeNull();
  await app.press("id:automations-new-schedule-btn");
  expect(app.layout("id:schedule-form-precheck")).not.toBeNull();
  expect(app.layout("id:schedule-mode-once")).not.toBeNull();
  expect(app.layout("id:schedule-session-reuse")).not.toBeNull();
  expect(app.layout("id:schedule-route-debrief")).not.toBeNull();

  await app.type("id:schedule-form-name", "PR 变更前置巡检");
  await app.type("id:schedule-form-precheck", "git status --porcelain | Select-String .");
  await app.press("id:schedule-mode-once");
  await app.press("id:schedule-session-reuse");
  await app.press("id:schedule-route-debrief");
  await app.type("id:schedule-form-prompt", "分析所有变更并写入简报");
  await app.press("id:schedule-form-save");
  const schedTexts = app.texts().join("\n");
  expect(schedTexts).toContain("PR 变更前置巡检");
  expect(schedTexts).toContain("ONCE");
  expect(schedTexts).toContain("PRECHECK");
  expect(schedTexts).toContain("→ 简报");

  // 3. Simplified V2 New Project Modal (via ANNA '+' dropdown menu; legacy Bot templates removed)
  await app.press("id:sidebar-new-project");
  await app.press("id:sidebar-add-menu-new-project");
  expect(app.layout("id:modal-new-project-card")).not.toBeNull();
  expect(app.layout("id:new-bot-template-blank")).toBeNull();
  expect(app.layout("id:new-proj-mode-dev")).not.toBeNull();
  expect(app.layout("id:new-proj-mode-daily")).not.toBeNull();
  await app.press("id:new-proj-mode-daily");
  await app.type("id:new-proj-name-input", "Stringers-Brief");
  await app.press("id:new-proj-confirm-btn");
  expect(app.texts()).toContain("Stringers-Brief");
});

test("Zero-flash switches: Settings tabs, center tabs, right-pane views, provider rail and modals show fully opaque at once (no replayed fade)", async () => {
  // The switch-triggered fade tokens are gone for good: an `effect`-driven `motion.play({ opacity: [0, 1] })`
  // re-faded freshly committed content (1 -> 0 -> 1 flicker). Do not bring them back.
  const tokens = motionTokens as Record<string, unknown>;
  for (const name of [
    "MOTION_VIEW_SWITCH",
    "MOTION_MODAL_IN",
    "MOTION_POPOVER_DOWN",
    "MOTION_POPOVER_UP",
    "MOTION_MENU_FADE",
    "MOTION_CALENDAR_SLIDE_NEXT",
    "MOTION_CALENDAR_SLIDE_PREV",
    "MOTION_CALENDAR_ZOOM_IN",
    "MOTION_CALENDAR_ZOOM_OUT",
  ]) {
    expect(tokens[name]).toBeUndefined();
  }

  const app = await open("./App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  const expectOpaque = (selector: string) => {
    const style = app.viewStyle(selector);
    expect(style).not.toBeNull();
    if (style) {
      expect(style.opacity).toBe(1);
      expect(style.effectiveOpacity).toBe(1);
    }
    const box = app.layout(selector);
    expect(box).not.toBeNull();
    if (box) {
      expect(box.hidden).toBe(false);
      expect(box.width).toBeGreaterThan(0);
      expect(box.height).toBeGreaterThan(0);
    }
  };

  // 1. Settings sub-tabs: each tab's own content is laid out and the body fully opaque right after the press
  await app.press("id:topbar-settings-btn");
  expectOpaque("id:settings-tab-body");
  const settingsTabs: readonly [string, string][] = [
    ["guardrails", "id:settings-user-name-input"],
    ["providers", "id:provider-card-antigravity"],
  ];
  for (const [tab, marker] of settingsTabs) {
    await app.press(`id:settings-tab-${tab}`);
    expect(app.layout(marker)).not.toBeNull();
    expectOpaque("id:settings-tab-body");
    expectOpaque("id:right-settings-pane");
  }

  // 2. Right-pane view switches while open (Settings -> Calendar -> Audit -> Memory): instant, fully opaque
  await app.press("id:topbar-calendar-btn");
  expectOpaque("id:right-pane-view-body");
  expectOpaque("id:right-calendar-body");
  await app.press("id:topbar-audit-btn");
  expectOpaque("id:right-pane-view-body");
  expect(app.layout("id:settings-audit-panel")).not.toBeNull();

  // 3. Center stage tabs (Memory unified here with zero duplicate TopBar/RightPane entry)
  for (const tab of ["memory", "terminal", "chat"]) {
    await app.press(`id:stage-tab-${tab}`);
    expectOpaque("id:stage-tab-body");
  }
  // The chat body slides in with the underline (SlidingTabs): let the glide land before pressing
  // into it, else under load the press can hit the still-moving content. Settled = only the chat slot
  // is mounted and the underline sits exactly on the chat tab.
  await app.waitUntil(() => {
    const bar = app.layout("id:stage-tabs-indicator");
    const chatTab = app.layout("id:stage-tab-chat");
    return (
      app.layout("id:stage-tab-slot-memory") === null &&
      app.layout("id:stage-tab-slot-terminal") === null &&
      app.layout("id:stage-tab-slot-chat") !== null &&
      bar !== null &&
      chatTab !== null &&
      bar.x === chatTab.x &&
      bar.width === chatTab.width
    );
  });
  expectOpaque("id:stage-tab-slot-chat");

  // 4. Model picker provider rail switches
  await app.press("id:composer-model-picker-btn");
  expectOpaque("id:picker-models-scroll");
  await app.press("id:picker-provider-favorites");
  expectOpaque("id:picker-models-scroll");
  await app.press("id:picker-provider-claude");
  expect(app.layout("id:picker-model-claude-opus-4.6")).not.toBeNull();
  expectOpaque("id:picker-models-scroll");
  await app.press("id:composer-model-picker-btn");
  expect(app.layout("id:paseo-model-picker")).toBeNull();

  // 5. Modal card: no extra card fade on top of the Dialog's own native entrance
  await app.press("id:sidebar-new-project");
  await app.press("id:sidebar-add-menu-new-project");
  expectOpaque("id:modal-new-project-card");
});

test("Sliding tabs: CenterStage underline lands on the active tab, new content is laid out opaque, translate-only slide (never scale)", async () => {
  // 1. The glide curve the native motion plays (C-050: `createMotion` on translateX, no JS frame loop)
  //    is easePanel's cubic-bezier(0.2, 0, 0, 1); the JS mirror used for mid-flight interruptions
  //    interpolates whole pixels, monotonically, along that same curve.
  expect(slidingTabs.GLIDE_EASING).toEqual([0.2, 0, 0, 1]);
  const W = 1184;
  for (const dir of [1, -1]) {
    expect(slidingTabs.slideValue(dir * W, 0, 0)).toBe(dir * W);
    expect(slidingTabs.slideValue(dir * W, 0, 1)).toBe(0);
    let last = Number.POSITIVE_INFINITY;
    for (let i = 0; i <= 20; i++) {
      const x = slidingTabs.slideValue(dir * W, 0, i / 20);
      expect(Number.isInteger(x)).toBe(true);
      expect(Math.abs(x)).toBeLessThanOrEqual(last);
      last = Math.abs(x);
    }
  }

  const app = await open("./App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });
  const box = (selector: string) => {
    const b = app.layout(selector);
    expect(b).not.toBeNull();
    return b!;
  };

  // 2. Pure Solar-icon mode tabs sit in a vertical 32px pill rail on CenterStage's right edge below the 44px borderless TopBar.
  const header = box("id:stage-header-bar");
  const strip = box("id:stage-tabs-strip");
  expect(header.height).toBe(44);
  expect(strip.width).toBe(32);
  expect(strip.height).toBe(5 * 32 + 4 * 4);
  let prevTabY = -1;
  for (const id of ["chat", "automations", "hooks", "memory", "terminal"]) {
    const tabBox = box(`id:stage-tab-${id}`);
    expect(tabBox.width).toBe(32);
    expect(tabBox.height).toBe(32);
    expect(tabBox.y).toBeGreaterThan(prevTabY);
    prevTabY = tabBox.y;
  }

  const expectSettledOn = (tab: string) => {
    const bar = box("id:stage-tabs-indicator");
    const item = box(`id:stage-tab-${tab}`);
    expect(bar.x).toBe(item.x);
    expect(bar.width).toBe(item.width);
    expect(bar.height).toBe(item.height);
    expect(bar.y).toBe(item.y);
    // The new content fills the clipped body, fully opaque (translate-only slide: no fade, no scale)
    const body = box("id:stage-tab-body");
    const slot = box(`id:stage-tab-slot-${tab}`);
    expect(slot.x).toBe(body.x);
    expect(slot.width).toBe(body.width);
    expect(slot.height).toBe(body.height);
    expect(slot.hidden).toBe(false);
    const style = app.viewStyle(`id:stage-tab-slot-${tab}`);
    expect(style).not.toBeNull();
    if (style) {
      expect(style.opacity).toBe(1);
      expect(style.effectiveOpacity).toBe(1);
    }
    for (const other of ["chat", "memory", "terminal"]) {
      if (other !== tab) expect(app.layout(`id:stage-tab-slot-${other}`)).toBeNull();
    }
  };

  expectSettledOn("chat");
  // Rightward and leftward moves, adjacent and skipping a tab
  for (const tab of ["memory", "terminal", "chat", "terminal", "memory", "chat"]) {
    await app.press(`id:stage-tab-${tab}`);
    await app.wait(motionTokens.PANE_GLIDE_DURATION_MS + 80);
    expectSettledOn(tab);
  }

  // 3. Reduce Motion: switches land at once (no glide frames left to run)
  const reduced = await open("./App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    reducedMotion: true,
  });
  await reduced.press("id:stage-tab-terminal");
  const rBar = reduced.layout("id:stage-tabs-indicator");
  const rTab = reduced.layout("id:stage-tab-terminal");
  expect(rBar && rTab).toBeTruthy();
  if (rBar && rTab) {
    expect(rBar.x).toBe(rTab.x);
    expect(rBar.width).toBe(rTab.width);
  }
  expect(reduced.layout("id:stage-tab-slot-chat")).toBeNull();
  expect(reduced.layout("id:stage-tab-slot-terminal")).not.toBeNull();
});

test("Sliding tabs: Settings underline follows store.settingsTab, each tab body slides in opaque in its own slot", async () => {
  const app = await open("./App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });
  const box = (selector: string) => {
    const b = app.layout(selector);
    expect(b).not.toBeNull();
    return b!;
  };
  const TABS = ["providers", "guardrails", "remote", "fastsh"];
  const settled = (tab: string) =>
    TABS.every((other) => other === tab || app.layout(`id:settings-tab-slot-${other}`) === null);

  const expectSettledOn = (tab: string, marker: string) => {
    const bar = box("id:settings-tabs-indicator");
    const item = box(`id:settings-tab-${tab}`);
    expect(bar.x).toBe(item.x);
    expect(bar.width).toBe(item.width);
    expect(bar.y).toBe(item.y);
    expect(bar.height).toBe(item.height);
    // Pill indicator fills the active tab height seamlessly inside the segmented strip
    const strip = box("id:settings-tabs-strip");
    expect(item.height).toBe(strip.height);
    expect(bar.y + bar.height).toBe(strip.y + strip.height);
    // The tab's own body fills the clipped settings body, fully opaque, the others unmounted
    const body = box("id:settings-tab-body");
    const slot = box(`id:settings-tab-slot-${tab}`);
    expect(slot.x).toBe(body.x);
    expect(slot.width).toBe(body.width);
    expect(slot.height).toBe(body.height);
    for (const sel of ["id:settings-tab-body", `id:settings-tab-slot-${tab}`]) {
      const style = app.viewStyle(sel);
      expect(style).not.toBeNull();
      if (style) {
        expect(style.opacity).toBe(1);
        expect(style.effectiveOpacity).toBe(1);
      }
    }
    expect(app.layout(marker)).not.toBeNull();
    expect(settled(tab)).toBe(true);
  };

  await app.press("id:topbar-settings-btn");
  await app.waitUntil(() => settled("providers") && app.layout("id:settings-tabs-indicator") !== null);
  expectSettledOn("providers", "id:provider-card-antigravity");

  // Rightward, leftward, adjacent and skipping tabs
  const steps: readonly [string, string][] = [
    ["guardrails", "id:settings-user-name-input"],
    ["providers", "id:provider-card-antigravity"],
  ];
  for (const [tab, marker] of steps) {
    await app.press(`id:settings-tab-${tab}`);
    // The incoming body is laid out and opaque in the very commit of the press
    expect(app.layout(marker)).not.toBeNull();
    await app.waitUntil(() => settled(tab));
    expectSettledOn(tab, marker);
  }

  // Bots, Characters, Hooks & Schedules tabs are completely removed; TopBar settings button returns to Briefing when already in Settings
  expect(app.layout("id:settings-tab-bots")).toBeNull();
  expect(app.layout("id:settings-tab-characters")).toBeNull();
  expect(app.layout("id:settings-tab-hooks")).toBeNull();
  expect(app.layout("id:settings-tab-schedules")).toBeNull();
  await app.press("id:settings-tab-guardrails");
  await app.waitUntil(() => settled("guardrails"));
  await app.press("id:topbar-settings-btn");
  await app.wait(220);
  expect(app.layout("id:right-overview-pane")).not.toBeNull();
  await app.press("id:topbar-settings-btn");
  await app.waitUntil(() => settled("guardrails"));
  expectSettledOn("guardrails", "id:settings-user-name-input");
});

test("Real App.tsx clean startup: zero fake demo bots, zero hardcoded fake models, never pretends Demo", async () => {
  const app = await open("./App.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // Wait briefly for initial offline probe settle & dismiss offline BootSplash if shown
  await app.wait(200);
  if (app.layout("id:boot-splash-enter-btn")) {
    await app.press("id:boot-splash-enter-btn");
    await app.wait(300);
  }
  const texts = app.texts();
  const joined = texts.join("\n");

  // 1. Pinned ANNA wordmark + V2 integrated Briefing panel (ZERO fake demo bots, fake quota %, "就绪" noise, or fake group chats!)
  expect(app.layout("id:sidebar-anna-wordmark")).not.toBeNull();
  expect(texts).not.toContain("ANNA");
  expect(texts).not.toContain("BOTS");
  expect(texts).not.toContain("就绪");
  expect(app.layout("id:sidebar-briefing-panel")).not.toBeNull();
  expect(app.layout("id:sidebar-pending-decisions-pill")).toBeNull();
  expect(texts).not.toContain("编程");
  expect(texts).not.toContain("运维");
  expect(texts).not.toContain("日常");
  expect(joined).not.toContain("App-Core");
  expect(joined).not.toContain("API-Service");
  expect(joined).not.toContain("Win-Node-Ops");
  expect(joined).not.toContain("Daily-Brief");
  expect(joined).not.toContain("架构重构讨论群");
  expect(joined).not.toContain("发布前审查群");
  expect(joined).not.toContain("72% 5h");
  expect(joined).not.toContain("59% wk");
  expect(joined).not.toContain("142k tokens");

  // 2. Real entry App.tsx MUST NOT show "Demo" badge
  expect(texts).not.toContain("Demo");

  // 3. Restored RightPane Briefing starts open; sole Briefing toggle lives on LeftSidebar ANNA card (removed from TopBar & CenterStage)
  expect(app.layout("id:right-pane-inner")).not.toBeNull();
  expect(app.layout("id:right-overview-pane")).not.toBeNull();
  expect(app.layout("id:topbar-briefing-btn")).toBeNull();
  expect(app.layout("id:stage-tab-briefing")).toBeNull();
  expect(app.layout("id:sidebar-anna-briefing-toggle")).not.toBeNull();
  expect(app.layout("id:topbar-memory-btn")).toBeNull();

  // 5. Zero mock leakage: TopBar Audit pane starts empty (no demo ledger rows, zeroed telemetry)
  await app.press("id:topbar-audit-btn");
  expect(app.layout("id:settings-audit-panel")).not.toBeNull();
  expect(app.layout("id:audit-tab-panel-audit")).not.toBeNull();
  expect(app.layout("id:audit-usage-cards")).toBeNull();
  expect(app.layout("id:audit-empty")).not.toBeNull();
  expect(app.layout("id:audit-row-tr-demo-gm2-2")).toBeNull();
  const auditJoined = app.texts().join("\n");
  expect(auditJoined).toContain("轮次 0");
  expect(auditJoined).toContain("工具调用 0");
  expect(auditJoined).not.toContain("anna_list_projects_overview");
  // Token & cache stats live in the Stats sub-tab: no data → "—" everywhere, never a mock number; breakdown has zero rows
  expect(auditJoined).toContain("缓存命中 —");
  await app.press("id:audit-tab-stats");
  expect(app.layout("id:audit-tab-panel-stats")).not.toBeNull();
  expect(app.count("id:audit-card-cache-hit-value >> text:—")).toBe(1);
  expect(app.count("id:audit-card-total-tokens-value >> text:—")).toBe(1);
  expect(app.count("id:audit-card-cache-read >> text:—")).toBe(1);
  expect(app.count("id:audit-card-turns >> text:—")).toBe(1);
  expect(app.count("id:audit-card-speed >> text:—")).toBe(1);
  expect(app.layout("id:audit-breakdown-body")).not.toBeNull();
  expect(app.layout("id:audit-breakdown-model-empty")).not.toBeNull();
  expect(app.layout("id:audit-breakdown-cli-empty")).not.toBeNull();
  expect(app.layout("id:audit-breakdown-scope-empty")).not.toBeNull();
  for (const cli of ["claude", "antigravity", "codex", "opencode"]) {
    expect(app.layout(`id:audit-breakdown-cli-${cli}`)).toBeNull();
  }
});

test("Real App.tsx LIVE connection: reads ~/.anna/daemon.json, handshakes WS -> Live + real FileTree + real Skills + real CLI models", async () => {
  const app = await open("./App.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    network: "live",
  });

  // Poll up to 15s for real annad WS connect ("Live") AND system.hello cliSupply hydration (e.g. "4 CLI Ready")
  let connected = false;
  let hydrated = false;
  for (let i = 0; i < 60; i++) {
    await app.wait(250);
    const curTexts = app.texts();
    if (curTexts.includes("Live")) {
      connected = true;
    }
    // Hydrated = real CLI supply ("N CLI Ready") OR real quota already rendered in the footer
    // (official `claude /usage` / `agy /usage` can arrive within the polling window).
    if (curTexts.some((s) => /^[1-9]\d*\s+CLI Ready$/.test(s) || /^(\d{1,3}%|—)\s+(5h|wk)$/.test(s))) {
      hydrated = true;
    }
    if (connected && hydrated) {
      break;
    }
  }

  expect(connected).toBe(true);
  expect(hydrated).toBe(true);
  const liveTexts = app.texts();
  const liveJoined = liveTexts.join("\n");
  expect(liveTexts).toContain("Live");
  expect(liveTexts).not.toContain("Demo");

  // Real DB snapshot MUST have ZERO fake demo projects and ZERO fake quota %
  expect(liveJoined).not.toContain("App-Core");
  expect(liveJoined).not.toContain("Win-Node-Ops");
  expect(liveJoined).not.toContain("72% 5h");
  expect(liveJoined).not.toContain("59% wk");

  // Verify REAL FileTree reads real host drives (C:\, E:\, etc.) via fs.listDrives / fs.listDir
  await app.press("id:topbar-filetree-btn");
  await app.wait(260);
  const ftJoined = app.texts().join("\n");
  expect(ftJoined).toContain("C:\\");
  expect(ftJoined).not.toContain("Nexus-API");
  await app.press("id:sidebar-anna-briefing-toggle");
  await app.wait(220);

  // Verify REAL `/` Skills popover shows real local scanned skills from `skills.list`
  await app.type("id:chat-composer-input", "/");
  await app.wait(80);
  if (app.layout("id:composer-skills-popover")) {
    const skJoined = app.texts().join("\n");
    expect(skJoined).toContain("agent-reach");
    expect(skJoined).not.toContain("项目级规划与任务拆解");
  }

  // Open Composer ModelPicker and verify REAL probed models from local annad cliSupply!
  // Note: when the real live ANNA session happens to be mid-turn (`运行中不可切`), the picker button
  // is intentionally disabled; verify the live chip is mounted and only open the popover when idle.
  expect(app.layout("id:composer-model-picker-btn")).not.toBeNull();
  if (!app.texts().includes("运行中不可切")) {
    await app.press("id:composer-model-picker-btn");
    await app.wait(120);
    expect(app.layout("id:paseo-model-picker")).not.toBeNull();

    // Check Claude real probed models (claude-opus-4-6, NOT old hardcoded dot-notation)
    expect(app.layout("id:picker-provider-claude")).not.toBeNull();
    await app.press("id:picker-provider-claude");
    await app.wait(80);
    const claudeText = app.texts().join("\n");
    expect(claudeText).toContain("Claude Opus 4.6");
    expect(app.layout("id:picker-model-claude-opus-4-6")).not.toBeNull();
    expect(app.layout("id:picker-model-claude-opus-4.6")).toBeNull();

    // Check Codex real probed models from ~/.codex/config.toml (NO hardcoded gpt-5.3-codex!)
    if (app.layout("id:picker-provider-codex")) {
      await app.press("id:picker-provider-codex");
      await app.wait(80);
      const codexText = app.texts().join("\n");
      expect(codexText).toContain("GPT-6.1-Sol");
      expect(codexText).not.toContain("gpt-5.3-codex");
    }

    // Check Antigravity real dynamic ACP catalog models (gemini-4-neon, gemini-4-carbon, gemini-4-hydrogen)
    if (app.layout("id:picker-provider-antigravity")) {
      await app.press("id:picker-provider-antigravity");
      await app.wait(80);
      const agyText = app.texts().join("\n");
      expect(agyText).toContain("Gemini 4 Neon");
    }

    // Check OpenCode real probed models from `opencode models` (NO hardcoded fake kimi-k2.5/glm-5!)
    if (app.layout("id:picker-provider-opencode")) {
      await app.press("id:picker-provider-opencode");
      await app.wait(80);
      const ocText = app.texts().join("\n");
      expect(ocText).not.toContain("Kimi K2.5");
      expect(ocText).not.toContain("GLM-5");
    }

    await app.press("id:composer-model-picker-btn");
    expect(app.layout("id:paseo-model-picker")).toBeNull();
  }

  // Open LeftSidebar Quota Detail Popover (zero-scale / single-frame crisp Overlay; headerless, click trigger/outside closes)
  await app.press("id:sidebar-quota-bar");
  await app.wait(100);
  expect(app.layout("id:sidebar-quota-popover")).not.toBeNull();
  await app.press("id:sidebar-quota-bar");
  await app.waitUntil(() => app.layout("id:sidebar-quota-popover") === null);
  expect(app.layout("id:sidebar-quota-popover")).toBeNull();
});

test("quota capsule expands upward in-place with same-line tier tag, hidden personal emails, and bottom global refresh (demo)", async () => {
  const app = await open("./App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  const barBefore = app.layout("id:sidebar-quota-bar");
  expect(barBefore).not.toBeNull();
  await app.press("id:sidebar-quota-bar");
  const pop = app.layout("id:sidebar-quota-popover");
  const capsule = app.layout("id:sidebar-quota-capsule");
  expect(pop).not.toBeNull();
  expect(capsule).not.toBeNull();
  // Expands upward in-place keeping the exact same width as the compact bar
  if (barBefore && capsule && pop) {
    expect(Math.abs(capsule.width - barBefore.width)).toBeLessThanOrEqual(2);
    expect(pop.y).toBeLessThan(barBefore.y);
  }

  // Claude Code & Antigravity blocks show tier tag on the same line as CLI title, personal emails hidden
  expect(app.layout("id:quota-tier-claude")).not.toBeNull();
  expect(app.layout("id:quota-account-claude")).toBeNull();
  expect(app.layout("id:quota-tier-antigravity")).not.toBeNull();
  expect(app.layout("id:quota-account-antigravity")).toBeNull();
  expect(app.layout("id:quota-global-footer")).not.toBeNull();
  expect(app.layout("id:quota-refresh-btn")).not.toBeNull();

  const texts = app.texts();
  expect(texts).toContain("Max 20x");
  expect(texts).toContain("Google AI Ultra");
  expect(texts).not.toContain("demo@example.com");
  expect(texts).not.toContain("demo.user@example.com");
  // Removed verbose footer note
  expect(texts.join("\n")).not.toContain("JSONL");

  // Tier tag sits on the same horizontal row as the CLI header
  const header = app.layout("id:quota-header-claude");
  const tier = app.layout("id:quota-tier-claude");
  if (header && tier) {
    expect(Math.abs(tier.y - header.y)).toBeLessThanOrEqual(6);
  }

  await app.press("id:sidebar-quota-bar");
  await app.waitUntil(() => app.layout("id:sidebar-quota-popover") === null);
  expect(app.layout("id:sidebar-quota-popover")).toBeNull();
});

test("Worker role/character abstraction is removed from Settings and Sub-Agent composer", async () => {
  const app = await open("./App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.press("id:topbar-settings-btn");
  expect(app.layout("id:settings-tab-characters")).toBeNull();

  // Sub-agent view keeps model picker & branch hint, with no character/role picker button
  await app.press("id:sidebar-anna-briefing-toggle");
  await app.wait(260);
  await app.press("id:sidebar-project-standby-toggle-proj-app-core");
  await app.press("id:subagent-w-1");
  expect(app.layout("id:composer-model-picker-btn")).not.toBeNull();
  expect(app.layout("id:composer-character-picker-btn")).toBeNull();
  expect(app.layout("id:quick-character-drawer")).toBeNull();
});

test("Left sidebar V2 streamlined ANNA card + integrated Briefing + quick New Project / New Group Chat controls", async () => {
  const app = await open("./App.demo.tsx", { width: 1440, height: 900, platform: "windows" });

  // Streamlined pinned ANNA master card sits at top (no "就绪" text, no redundant settings gear)
  const annaCard = app.layout("id:sidebar-card-anna");
  const pendingPill = app.layout("id:sidebar-pending-decisions-pill");
  const briefingPanel = app.layout("id:sidebar-briefing-panel");
  expect(annaCard && pendingPill && briefingPanel).toBeTruthy();
  expect(app.layout("id:sidebar-anna-settings-btn")).toBeNull();
  if (annaCard && pendingPill && briefingPanel) {
    expect(pendingPill.y).toBeGreaterThanOrEqual(annaCard.y + annaCard.height);
    expect(briefingPanel.y).toBeGreaterThanOrEqual(pendingPill.y + pendingPill.height);
  }

  // ANNA '+' menu -> New Project / New Group; New Project opens centered modal
  await app.press("id:sidebar-new-project");
  expect(app.layout("id:sidebar-add-menu-new-project")).not.toBeNull();
  expect(app.layout("id:sidebar-add-menu-new-group")).not.toBeNull();
  await app.press("id:sidebar-add-menu-new-project");
  expect(app.layout("id:modal-new-project-card")).not.toBeNull();
  await app.press("id:modal-new-proj-cancel");
  expect(app.layout("id:modal-new-project-card")).toBeNull();

  // Bottom-left Recent / Archived drawer removed (unified into BriefingBoard); quota bar stays pinned at bottom
  expect(app.layout("id:sidebar-delivered-today-drawer")).toBeNull();
  expect(app.layout("id:sidebar-quota-bar")).not.toBeNull();
});

test("FileTree path bar, context menu (Add to chat / Copy full path / Preview) and drag onto the Composer", async () => {
  const app = await open("./App.demo.tsx", { width: 1440, height: 900, platform: "windows" });
  await app.press("id:topbar-filetree-btn");
  await app.wait(260);

  const ROOT = "C:\\Workspace\\anna";
  // Nothing selected: the path bar shows the root; it is one line and does not overflow the pane
  expect(app.texts()).toContain(ROOT);
  const bar = app.layout("id:ft-path-bar");
  const tree = app.layout("id:local-file-tree");
  expect(bar && tree).toBeTruthy();
  if (bar && tree) {
    expect(bar.width).toBeLessThanOrEqual(tree.width);
    expect(bar.height).toBeLessThan(26);
  }

  // Selecting a folder shows its full path; click copies it
  await app.press("id:ft-entry-docs");
  await app.wait(80);
  expect(app.texts()).toContain(`${ROOT}\\docs`);
  await app.press("id:ft-path-bar");
  expect(app.clipboard()).toBe(`${ROOT}\\docs`);

  // Selecting a file (opens its preview); `←` back keeps the selection in the path bar
  await app.press("id:ft-entry-PROJECT_GOALS.md");
  await app.wait(80);
  await app.press("id:right-back-files-btn");
  await app.wait(80);
  expect(app.texts()).toContain(`${ROOT}\\docs\\PROJECT_GOALS.md`);

  // Right-click a file: the self-drawn menu with the 3 items
  await app.rightClick("id:ft-entry-README.md");
  expect(app.layout("id:anna-context-menu")).not.toBeNull();
  expect(app.layout("id:ft-ctx-add-to-chat")).not.toBeNull();
  expect(app.layout("id:ft-ctx-copy-path")).not.toBeNull();
  expect(app.layout("id:ft-ctx-preview")).not.toBeNull();
  expect(app.texts()).toContain("添加到会话");
  expect(app.texts()).toContain("复制完整路径");
  expect(app.texts()).toContain("只读预览");
  expect(app.texts()).toContain(`${ROOT}\\README.md`);
  await app.press("id:ft-ctx-copy-path");
  expect(app.layout("id:anna-context-menu")).toBeNull();
  expect(app.clipboard()).toBe(`${ROOT}\\README.md`);

  // Add to chat → a chip in the active composer
  expect(app.layout("id:composer-attachments-bar")).toBeNull();
  await app.rightClick("id:ft-entry-README.md");
  await app.press("id:ft-ctx-add-to-chat");
  expect(app.layout("id:composer-attachments-bar")).not.toBeNull();
  expect(app.count("id:composer-attachments-bar >> text:README.md")).toBe(1);
  // The same path is not added twice
  await app.rightClick("id:ft-entry-README.md");
  await app.press("id:ft-ctx-add-to-chat");
  expect(app.count("id:composer-attachments-bar >> text:README.md")).toBe(1);

  // Folders: no Preview item; Add to chat makes a folder chip
  await app.rightClick("id:ft-entry-assets");
  expect(app.layout("id:ft-ctx-add-to-chat")).not.toBeNull();
  expect(app.layout("id:ft-ctx-preview")).toBeNull();
  await app.press("id:ft-ctx-add-to-chat");
  expect(app.count("id:composer-attachments-bar >> text:assets")).toBe(1);

  // Preview item opens the read-only preview
  await app.rightClick("id:ft-entry-README.md");
  await app.press("id:ft-ctx-preview");
  await app.wait(80);
  expect(app.texts().join("\n")).toContain("MD · README.md");
  await app.press("id:right-back-files-btn");
  await app.wait(80);

  // Drag a row onto the composer: accent outline while over it, a chip on drop
  const row = app.layout("id:ft-entry-packages");
  const composer = app.layout("id:orca-composer-panel");
  expect(row && composer).toBeTruthy();
  if (row && composer) {
    const by = {
      x: Math.round(composer.x + composer.width / 2 - (row.x + row.width / 2)),
      y: Math.round(composer.y + composer.height / 2 - (row.y + row.height / 2)),
    };
    expect(app.layout("id:composer-drop-outline")).toBeNull();
    await app.dragAndHold("id:ft-entry-packages", by);
    expect(app.layout("id:composer-drop-outline")).not.toBeNull();
    await app.drop();
    expect(app.layout("id:composer-drop-outline")).toBeNull();
    expect(app.count("id:composer-attachments-bar >> text:packages")).toBe(1);

    // A drag released outside the composer adds nothing
    await app.drag("id:ft-entry-apps", { x: 0, y: 120 });
    expect(app.count("id:composer-attachments-bar >> text:apps")).toBe(0);
  }

  // Files dragged in from the OS file manager are accepted by the composer too
  await app.dropFiles("id:orca-composer-panel", ["file:///E:/backup/pith-HEAD.txt"]);
  await app.waitUntil(() => app.count("id:composer-attachments-bar >> text:pith-HEAD.txt") === 1);
});

test("Real App.tsx with zero bots: Settings → Bots shows only the pinned ANNA card; Characters ship the 4 defaults only", async () => {
  const app = await open("./App.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });
  await app.wait(200);
  if (app.layout("id:boot-splash-enter-btn")) {
    await app.press("id:boot-splash-enter-btn");
    await app.wait(300);
  }

  // TopBar settings icon → opens Settings (Bots tab removed completely); no demo projects
  await app.press("id:topbar-settings-btn");
  expect(app.layout("id:right-settings-pane")).not.toBeNull();
  expect(app.layout("id:settings-tab-bots")).toBeNull();
  expect(app.layout("id:settings-bots-panel")).toBeNull();
  expect(app.texts().join("\n")).not.toContain("App-Core");

  // Same entry again returns to Briefing overview
  await app.press("id:topbar-settings-btn");
  await app.wait(260);
  expect(app.layout("id:right-settings-pane")).toBeNull();

  // Characters tab is removed
  await app.press("id:topbar-settings-btn");
  expect(app.layout("id:settings-tab-characters")).toBeNull();
});

// ---------------------------------------------------------------------------
// Process visibility / auto-scroll / Audit — server events are injected in demo mode through the
// store's own event handler (`host.on("anna.event")` → handleServerEvent), as the daemon socket does.
// ---------------------------------------------------------------------------

type TestApp = Awaited<ReturnType<typeof open>>;

const DEMO_HOST = { host: { params: {} } } as const;
const ANNA_SCOPE = { kind: "anna", id: "anna", name: "ANNA", projectId: null };
const APP_CORE_SCOPE = { kind: "bot", id: "proj-app-core", name: "App-Core", projectId: "proj-app-core" };

async function emit(app: TestApp, type: string, payload: Record<string, unknown>, seqId = 0) {
  await app.host.send("anna.event", { seqId, transient: seqId === 0, ts: Date.now(), type, payload });
}

function turnSummary(
  turnId: string,
  scope: Record<string, unknown>,
  status: "running" | "ok",
  extra: Record<string, unknown> = {},
) {
  return {
    turnId,
    scope,
    cli: "claude",
    startedAt: Date.now() - 4200,
    endedAt: status === "running" ? null : Date.now(),
    status,
    stepCount: 0,
    toolCallCount: 0,
    durationMs: status === "running" ? null : 4200,
    ...extra,
  };
}

test("Default layout: RightPane Briefing starts open at 6:4 ratio and toggles cleanly; chat area holds only messages + single deduped decision cards (no status strip or focus bar)", async () => {
  const app = await open("./App.demo.tsx", { width: 1440, height: 900, platform: "windows" });

  // Restored RightPane Briefing starts open on launch at 6:4 (40% of center+right); zero focus filter bar
  const mainRow = app.layout("id:workbench-main-row");
  const initialInner = app.layout("id:right-pane-inner");
  expect(mainRow).not.toBeNull();
  expect(initialInner).not.toBeNull();
  expect(initialInner?.width).toBe(Math.round((mainRow?.width ?? 1200) * (3 / 7)));
  expect(app.layout("id:right-overview-pane")).not.toBeNull();
  expect(app.layout("id:anna-focus-filter-bar")).toBeNull();
  expect(app.layout("id:sidebar-briefing-panel")).not.toBeNull();
  expect(app.layout("id:sidebar-pending-decisions-pill")).not.toBeNull();

  // ANNA chat: no persistent status strip, only the real pending decision cards (deduped to 1 view each)
  const strip = ["跨项目待拍板决策聚拢", "常规命令已默认 Bypass 自动放行", "所有跨项目待拍板决策均已清零"];
  const chatJoined = app.texts().join("\n");
  for (const s of strip) expect(chatJoined).not.toContain(s);
  expect(app.layout("id:decision-card-DC-01")).not.toBeNull();
  // The composer never clips anything below the last card: the stream ends above it
  const anchor = app.layout("id:chat-scroll-bottom-anchor");
  const composer = app.layout("id:orca-composer-panel");
  expect(anchor && composer).toBeTruthy();
  if (anchor && composer) expect(anchor.y + anchor.height).toBeLessThanOrEqual(composer.y);

  // LeftSidebar ANNA card Briefing toggle collapses and re-opens RightPane smoothly
  expect(app.layout("id:topbar-briefing-btn")).toBeNull();
  expect(app.layout("id:stage-tab-briefing")).toBeNull();
  await app.press("id:sidebar-anna-briefing-toggle");
  await app.wait(260);
  expect(app.layout("id:right-pane-inner")).toBeNull();
  await app.press("id:sidebar-anna-briefing-toggle");
  await app.wait(260);
  expect(app.layout("id:right-overview-pane")).not.toBeNull();
});

test("Chat auto-scroll: sticks to the bottom on send / new messages / streaming, never yanks a reader scrolled up", async () => {
  const app = await open("./App.demo.tsx", { width: 1440, height: 900, platform: "windows", ...DEMO_HOST });
  const atBottom = () => {
    const b = app.layout("id:chat-scroll-bottom-anchor");
    return b !== null && !b.clipped;
  };

  // Fill the ANNA stream well past one viewport; every send keeps the newest message in view
  for (let i = 1; i <= 10; i++) {
    await app.type("id:chat-composer-input", `第 ${i} 条滚动测试指令：请汇总所有项目的进度、阻塞点与下一步计划，并给出风险评估。`);
    await app.press("id:chat-send-btn");
    expect(atBottom()).toBe(true);
  }

  // Streaming text growing while at the bottom: followed
  await emit(app, "chat.delta", { channel: "anna", turnId: "t-scroll-1", senderName: "ANNA", textDelta: "流式回复第一段。\n".repeat(12) });
  await emit(app, "chat.delta", { channel: "anna", turnId: "t-scroll-1", senderName: "ANNA", textDelta: "流式回复第二段。\n".repeat(12) });
  expect(app.layout("id:chat-streaming-delta-text")).not.toBeNull();
  expect(atBottom()).toBe(true);
  // The streamed reply lands as a chat.message: still pinned to the bottom
  await emit(app, "chat.message", {
    message: { id: "srv-scroll-1", channel: "anna", senderKind: "anna", senderName: "ANNA", contentMd: "流式回复完成。", createdAt: Date.now(), meta: null },
  }, 9001);
  expect(atBottom()).toBe(true);

  // Reader scrolls up into history
  await app.scroll("id:chat-message-scroll", -6000);
  expect(atBottom()).toBe(false);

  // New message + streaming growth while reading history: not yanked back down
  await emit(app, "chat.message", {
    message: { id: "srv-scroll-2", channel: "anna", senderKind: "anna", senderName: "ANNA", contentMd: "后台推送的新消息。", createdAt: Date.now(), meta: null },
  }, 9002);
  await emit(app, "chat.delta", { channel: "anna", turnId: "t-scroll-2", senderName: "ANNA", textDelta: "阅读历史时的流式增长。\n".repeat(10) });
  expect(app.texts().join("\n")).toContain("后台推送的新消息。");
  expect(atBottom()).toBe(false);
  await emit(app, "chat.message", {
    message: { id: "srv-scroll-3", channel: "anna", senderKind: "anna", senderName: "ANNA", contentMd: "流式结束。", createdAt: Date.now(), meta: null },
  }, 9003);
  expect(atBottom()).toBe(false);

  // Sending always jumps to the bottom
  await app.type("id:chat-composer-input", "回到底部");
  await app.press("id:chat-send-btn");
  expect(atBottom()).toBe(true);
});

/** Fills the demo ANNA chat with `n` long messages (odd = YOU, even = ANNA) after gm-1 / gm-2. */
async function seedNavMessages(app: TestApp, n: number): Promise<string[]> {
  const ids = ["gm-1", "gm-2"];
  for (let i = 1; i <= n; i++) {
    const id = `srv-nav-${i}`;
    ids.push(id);
    const human = i % 2 === 1;
    await emit(app, "chat.message", {
      message: {
        id, channel: "anna", senderKind: human ? "human" : "anna", senderName: human ? "YOU" : "ANNA",
        contentMd: `第 ${i} 条导航测试消息：${"汇总所有项目的进度、阻塞点与下一步计划。".repeat(5)}`,
        createdAt: Date.now(), meta: null,
      },
    }, 9300 + i);
  }
  return ids;
}

test("Chat tick rail: one tick per message on CenterStage right rail below the 5 vertical mode buttons, active ticks follow scrolling, click jumps, hover tooltip opens leftward", async () => {
  const app = await open("./App.demo.tsx", { width: 1440, height: 900, platform: "windows", ...DEMO_HOST });
  const ids = await seedNavMessages(app, 14);
  const lineWidth = (id: string) => app.layout(`id:chat-minimap-tick-line-${id}`)?.width ?? -1;

  // One tick per message in the unified feed (decision cards / streaming are not messages)
  const rail = app.layout("id:chat-minimap");
  expect(rail).not.toBeNull();
  const railA11y = app.accessibility("id:chat-minimap");
  const totalTicks = railA11y?.children.filter((c) => c.role === "button").length ?? 0;
  expect(totalTicks).toBeGreaterThanOrEqual(ids.length);
  for (const id of ids) {
    expect(app.layout(`id:chat-minimap-tick-${id}`)).not.toBeNull();
    expect(app.layout(`id:chat-msg-row-${id}`)).not.toBeNull();
  }
  // Ticks run top to bottom in message order
  const firstTick = app.layout("id:chat-minimap-tick-gm-1");
  const lastTick = app.layout(`id:chat-minimap-tick-${ids[ids.length - 1]}`);
  expect(firstTick && lastTick).toBeTruthy();
  if (firstTick && lastTick) expect(firstTick.y).toBeLessThan(lastTick.y);

  // Pinned on CenterStage's slender right rail directly beneath the 5 vertical mode buttons,
  // right of the centered stream column (which stays aligned with the Composer below)
  const area = app.layout("id:chat-scroll-area");
  const column = app.layout("id:chat-stream-column");
  const stageTabs = app.layout("id:stage-tabs-strip");
  const rightCard = app.layout("id:right-pane");
  expect(area && column && rail && stageTabs && rightCard).toBeTruthy();
  if (area && column && rail && stageTabs && rightCard) {
    expect(rail.x).toBe(stageTabs.x);
    expect(rail.width).toBe(32);
    expect(rail.y).toBe(stageTabs.y + stageTabs.height + 20);
    expect(rail.x).toBeGreaterThanOrEqual(area.x + area.width);
    expect(rail.x + rail.width).toBeLessThanOrEqual(rightCard.x);
    expect(column.x + column.width).toBeLessThanOrEqual(rail.x);
    expect(column.width).toBe(Math.min(800, area.width - 40));
    expect(Math.abs(column.x - area.x - (area.width - column.width) / 2)).toBeLessThanOrEqual(0.5);
  }
  // Without a rail: the Composer below is centered by the same 20px padding / 800px cap and has no
  // rail beside it; the stream column lines up with it exactly
  const composerBox = app.layout("id:orca-composer-panel");
  expect(composerBox && column).toBeTruthy();
  if (composerBox && column) {
    expect(column.x).toBe(composerBox.x);
    expect(column.width).toBe(composerBox.width);
  }

  // At the bottom: the newest message's tick is the longest (active); off-screen user ticks are
  // longer than off-screen assistant ticks
  const newest = ids[ids.length - 1]!;
  expect(lineWidth(newest)).toBe(13);
  expect(lineWidth("gm-1")).toBe(9);
  expect(lineWidth("gm-2")).toBe(6);
  expect(app.viewStyle(`id:chat-minimap-tick-line-${newest}`)?.backgroundColor).not.toBe(
    app.viewStyle("id:chat-minimap-tick-line-gm-1")?.backgroundColor,
  );

  // Active ticks follow scrolling: at the top, gm-1 is active and the newest is not
  await app.scroll("id:chat-message-scroll", -20000);
  expect(lineWidth("gm-1")).toBe(13);
  expect(lineWidth(newest)).toBe(6);
  const selected = () => (app.accessibility("id:chat-minimap")?.children ?? []).filter((c) => c.selected).length;
  expect(selected()).toBeGreaterThan(0);
  expect(selected()).toBeLessThan(ids.length);

  // Click a tick → that message lands at the top of the viewport (below the 16px stream padding)
  await app.press("id:chat-minimap-tick-srv-nav-7");
  const row7 = app.layout("id:chat-msg-row-srv-nav-7");
  const area2 = app.layout("id:chat-scroll-area");
  expect(row7 && area2).toBeTruthy();
  if (row7 && area2) {
    expect(row7.clipped).toBe(false);
    expect(Math.abs(row7.y - (area2.y + 16))).toBeLessThanOrEqual(1);
  }
  expect(lineWidth("srv-nav-7")).toBe(13);
  expect(lineWidth("gm-1")).toBe(9);

  // Hover a tick → tooltip opens leftward (never occluded by RightPane) with sender + first 40 chars of the message
  await app.hover("id:chat-minimap-tick-srv-nav-3");
  await app.wait(300);
  const tipBox = app.layout("id:chat-minimap-tooltip-srv-nav-3");
  expect(tipBox).not.toBeNull();
  if (tipBox && rail) {
    expect(tipBox.x + tipBox.width).toBeLessThanOrEqual(rail.x);
  }
  const full = `第 3 条导航测试消息：${"汇总所有项目的进度、阻塞点与下一步计划。".repeat(5)}`;
  const tipTexts = app.texts();
  expect(tipTexts).toContain(`${full.slice(0, 40)}…`);
  expect(app.count("id:chat-minimap-tooltip-srv-nav-3 >> text:YOU")).toBe(1);
  expect(app.spanStyle("id:chat-minimap-tooltip-srv-nav-3 >> text:YOU").fontFamily).toContain("Mono");
});

test("Back-to-bottom button: hidden at the bottom, 28×28 centered above the Composer once 80px up, click returns and streaming follows again", async () => {
  const app = await open("./App.demo.tsx", { width: 1440, height: 900, platform: "windows", ...DEMO_HOST });
  await seedNavMessages(app, 12);
  const atBottom = () => {
    const b = app.layout("id:chat-scroll-bottom-anchor");
    return b !== null && !b.clipped;
  };
  expect(atBottom()).toBe(true);
  expect(app.layout("id:chat-scroll-bottom-btn")).toBeNull();

  // Within the threshold: still following, no button
  await app.scroll("id:chat-message-scroll", -40);
  expect(app.layout("id:chat-scroll-bottom-btn")).toBeNull();

  // Past it: the button shows, 28×28, centered over the Composer, just above it
  await app.scroll("id:chat-message-scroll", -400);
  const btn = app.layout("id:chat-scroll-bottom-btn");
  const composer = app.layout("id:orca-composer-panel");
  expect(btn && composer).toBeTruthy();
  if (btn && composer) {
    expect(btn.width).toBe(28);
    expect(btn.height).toBe(28);
    expect(Math.abs(btn.x + btn.width / 2 - (composer.x + composer.width / 2))).toBeLessThanOrEqual(1);
    expect(btn.y + btn.height).toBeLessThanOrEqual(composer.y);
    expect(composer.y - (btn.y + btn.height)).toBeLessThanOrEqual(24);
  }
  // Square surface: opaque bgSurface fill (0 radius: no borderRadius is ever set), shown fully opaque
  const st = app.viewStyle("id:chat-scroll-bottom-btn");
  expect(st?.backgroundColor).toBeTruthy();
  expect(st?.effectiveOpacity).toBe(1);
  await app.hover("id:chat-scroll-bottom-btn");
  await app.wait(400);
  expect(app.texts()).toContain("回到底部");

  // New content while reading history: not yanked, the button stays
  await emit(app, "chat.delta", { channel: "anna", turnId: "t-jump-1", senderName: "ANNA", textDelta: "阅读历史时的流式增长。\n".repeat(8) });
  expect(atBottom()).toBe(false);
  expect(app.layout("id:chat-scroll-bottom-btn")).not.toBeNull();

  // Click → bottom, button gone, and later streamed text keeps auto-following
  await app.press("id:chat-scroll-bottom-btn");
  expect(atBottom()).toBe(true);
  expect(app.layout("id:chat-scroll-bottom-btn")).toBeNull();
  await emit(app, "chat.delta", { channel: "anna", turnId: "t-jump-1", senderName: "ANNA", textDelta: "回到底部后的流式增长。\n".repeat(12) });
  expect(atBottom()).toBe(true);
  expect(app.layout("id:chat-scroll-bottom-btn")).toBeNull();
  await emit(app, "chat.delta", { channel: "anna", turnId: "t-jump-1", senderName: "ANNA", textDelta: "继续增长。\n".repeat(12) });
  expect(atBottom()).toBe(true);
  expect(app.layout("id:chat-scroll-bottom-btn")).toBeNull();
});

test("Process visibility: off = clean replies + plain indicator; on = live line + collapsed per-reply process row that expands", async () => {
  const app = await open("./App.demo.tsx", { width: 1440, height: 900, platform: "windows", ...DEMO_HOST });
  const joined = () => app.texts().join("\n");

  // 1. Default OFF: persisted demo reply carries meta.trace, but no process UI anywhere
  expect(app.layout("id:msg-process-gm-2")).toBeNull();
  expect(joined()).not.toContain("执行过程 ·");

  // A running turn shows only the existing lightweight indicator (no live step line)
  await emit(app, "chat.activity", { turn: turnSummary("t-off", ANNA_SCOPE, "running") });
  await emit(app, "chat.trace", {
    scope: ANNA_SCOPE,
    item: { id: "s-off-1", turnId: "t-off", ts: Date.now(), kind: "tool", title: "anna_list_projects_overview", toolName: "anna_list_projects_overview", status: "running" },
  });
  await emit(app, "chat.delta", { channel: "anna", turnId: "t-off", senderName: "ANNA", textDelta: "正在汇总……" });
  expect(app.layout("id:chat-streaming-indicator")).not.toBeNull();
  expect(app.layout("id:chat-streaming-spinner")).not.toBeNull();
  expect(app.layout("id:chat-streaming-spinner-glyph-3")).not.toBeNull();
  expect(app.layout("id:chat-live-line")).toBeNull();
  // Compact single-row inline tool ticker remains visible during active turns even when showProcessInChat=false
  expect(app.layout("id:chat-streaming-tool-ticker")).not.toBeNull();
  expect(joined()).not.toContain("正在调用工具");
  expect(joined()).not.toContain("正在等待 anna_list_projects_overview");
  await emit(app, "chat.message", {
    message: {
      id: "srv-off-reply", channel: "anna", senderKind: "anna", senderName: "ANNA", contentMd: "关闭态的干净回复。", createdAt: Date.now(),
      meta: { traceTurnId: "t-off", trace: [{ id: "s-off-1", turnId: "t-off", ts: Date.now() - 900, kind: "tool", title: "anna_list_projects_overview", toolName: "anna_list_projects_overview", status: "ok", durationMs: 800 }] },
    },
  }, 9101);
  await emit(app, "chat.activity", { turn: turnSummary("t-off", ANNA_SCOPE, "ok", { stepCount: 1, toolCallCount: 1 }) });
  expect(joined()).toContain("关闭态的干净回复。");
  expect(app.layout("id:msg-process-srv-off-reply")).toBeNull();
  expect(app.layout("id:chat-streaming-indicator")).toBeNull();
  expect(app.layout("id:chat-streaming-tool-ticker")).toBeNull();

  // 2. Settings → Workspace toggle 「会话区显示思考与工具过程」 → ON (persisted setting, default off)
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");
  expect(joined()).toContain("会话区显示思考与工具过程");
  // C-029: single-button toggle replaced by the global [ 关闭 | 开启 ] SegmentedControl
  expect(app.accessibility("id:settings-show-process-off")?.selected).toBe(true);
  await app.press("id:settings-show-process-on");
  expect(app.accessibility("id:settings-show-process-on")?.selected).toBe(true);

  // 3. Persisted replies: collapsed one-line process row above the reply, expandable to every step
  expect(app.layout("id:msg-process-gm-2")).not.toBeNull();
  expect(joined()).toContain("执行过程 · 3 步（2 次工具调用）");
  expect(app.layout("id:msg-process-srv-off-reply")).not.toBeNull();
  expect(joined()).toContain("执行过程 · 1 步（1 次工具调用）");
  expect(app.layout("id:msg-process-steps-gm-2")).toBeNull();
  const rowBox = app.layout("id:msg-process-gm-2");
  expect(rowBox).not.toBeNull();
  // gm-2 is the oldest reply: scroll up to it (auto-scroll keeps the stream at its newest end)
  await app.scroll("id:chat-message-scroll", -6000);
  await app.press("id:msg-process-toggle-gm-2");
  expect(app.layout("id:msg-process-steps-gm-2")).not.toBeNull();
  expect(app.layout("id:msg-process-step-tr-demo-gm2-1")).not.toBeNull();
  expect(app.layout("id:msg-process-step-tr-demo-gm2-3")).not.toBeNull();
  const expanded = joined();
  expect(expanded).toContain("anna_list_projects_overview");
  expect(expanded).toContain("4 active projects · 2 pending decisions");
  expect(expanded).toContain("{\"includeArchived\":false}");
  expect(expanded).toContain("640ms");
  await app.press("id:msg-process-toggle-gm-2");
  expect(app.layout("id:msg-process-steps-gm-2")).toBeNull();
  await app.scroll("id:chat-message-scroll", 6000);

  // 4. Live turn: compact live line (animated 4-letter Λ N И Λ wordmark + 正在思考… / 正在调用工具: X)
  await emit(app, "chat.activity", { turn: turnSummary("t-on", ANNA_SCOPE, "running") });
  expect(app.layout("id:chat-live-line")).not.toBeNull();
  const spin = app.layout("id:chat-live-spinner");
  expect(spin?.width).toBe(51);
  expect(spin?.height).toBe(9);
  expect(app.layout("id:chat-live-spinner-glyph-3")).not.toBeNull();
  expect(joined()).toContain("正在思考…");
  await emit(app, "chat.trace", {
    scope: ANNA_SCOPE,
    item: { id: "s-on-1", turnId: "t-on", ts: Date.now(), kind: "thought", title: "Thinking", detail: "先读取全局记忆。" },
  });
  await emit(app, "chat.trace", {
    scope: ANNA_SCOPE,
    item: { id: "s-on-2", turnId: "t-on", ts: Date.now() + 1, kind: "tool", title: "anna_read_memory", toolName: "anna_read_memory", args: "{}", status: "running" },
  });
  expect(joined()).toContain("正在等待 anna_read_memory");
  // Same step re-sent finished (upsert by id) → back to thinking
  await emit(app, "chat.trace", {
    scope: ANNA_SCOPE,
    item: { id: "s-on-2", turnId: "t-on", ts: Date.now() + 1, kind: "tool", title: "anna_read_memory", toolName: "anna_read_memory", args: "{}", result: "12 items", status: "ok", durationMs: 310 },
  });
  expect(joined()).not.toContain("正在等待 anna_read_memory");
  expect(joined()).toContain("正在思考…");
  // A turn in another conversation never drives this chat's live line
  await emit(app, "chat.trace", {
    scope: APP_CORE_SCOPE,
    item: { id: "s-other-1", turnId: "t-other", ts: Date.now() + 2, kind: "tool", title: "Shell", toolName: "Shell", status: "running" },
  });
  expect(joined()).not.toContain("正在等待 Shell");

  // Reply lands with meta.trace → live line gone, new collapsed process row
  await emit(app, "chat.message", {
    message: {
      id: "srv-on-reply", channel: "anna", senderKind: "anna", senderName: "ANNA", contentMd: "开启态的回复。", createdAt: Date.now(),
      meta: {
        traceTurnId: "t-on",
        trace: [
          { id: "s-on-1", turnId: "t-on", ts: Date.now() - 2000, kind: "thought", title: "Thinking", detail: "先读取全局记忆。" },
          { id: "s-on-2", turnId: "t-on", ts: Date.now() - 1000, kind: "tool", title: "anna_read_memory", toolName: "anna_read_memory", args: "{}", result: "12 items", status: "ok", durationMs: 310 },
        ],
      },
    },
  }, 9102);
  await emit(app, "chat.activity", { turn: turnSummary("t-on", ANNA_SCOPE, "ok", { stepCount: 2, toolCallCount: 1 }) });
  expect(app.layout("id:chat-live-line")).toBeNull();
  expect(app.layout("id:msg-process-srv-on-reply")).not.toBeNull();
  expect(joined()).toContain("执行过程 · 2 步（1 次工具调用）");
  expect(app.layout("id:msg-process-steps-srv-on-reply")).toBeNull();

  // 5. Toggle back OFF: every process row disappears again
  await app.press("id:settings-show-process-off");
  expect(app.layout("id:msg-process-gm-2")).toBeNull();
  expect(app.layout("id:msg-process-srv-on-reply")).toBeNull();
});

test("Settings → Audit: telemetry bar, object/event filters and a live ledger fed by chat.trace / chat.activity", async () => {
  const app = await open("./App.demo.tsx", { width: 1440, height: 900, platform: "windows", ...DEMO_HOST });
  const joined = () => app.texts().join("\n");

  await app.press("id:topbar-audit-btn");
  expect(app.layout("id:topbar-audit-btn")).not.toBeNull();
  expect(app.layout("id:settings-audit-panel")).not.toBeNull();

  // 1. One-line telemetry bar (demo audit.stats snapshot): nothing running → no spinner
  const bar = app.layout("id:audit-telemetry-bar");
  expect(bar).not.toBeNull();
  expect(bar!.height).toBeLessThanOrEqual(32);
  expect(joined()).toContain("运行中 0");
  expect(joined()).toContain("轮次 42");
  expect(joined()).toContain("工具调用 137");
  expect(joined()).toContain("上一轮 12.4s");
  expect(app.layout("id:audit-running-spinner")).toBeNull();
  expect(app.spanStyle("id:audit-telemetry-bar >> text:轮次 42").fontFamily).toContain("Mono");

  // 1a. Token & cache stats from the demo audit.stats snapshot (sums computed independently here)
  const demoTurns = createDemoFinishedTurns();
  const sum = (pick: (u: NonNullable<(typeof demoTurns)[number]["usage"]>) => number | null | undefined) =>
    demoTurns.reduce((n, tr) => n + (tr.usage ? (pick(tr.usage) ?? 0) : 0), 0);
  let read = sum((u) => u.cacheReadTokens);
  let totalIn = sum((u) => u.inputTokens) + sum((u) => u.cacheCreationTokens) + read;
  const pct = (r: number, tot: number) => `${((r / tot) * 100).toFixed(1)}%`;
  const thousands = (v: number) => String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  expect(joined()).toContain(`缓存命中 ${pct(read, totalIn)}`);
  // Hover the bar item on the default Audit tab → read / total input breakdown with thousands separators
  await app.hover("id:audit-stat-cache");
  await app.wait(400);
  expect(joined()).toContain(`缓存读取 ${thousands(read)} / 总输入 ${thousands(totalIn)}`);

  // Switch to Stats sub-tab to inspect Token cards + multi-dimensional breakdown table
  await app.press("id:audit-tab-stats");
  expect(app.count(`id:audit-card-cache-hit-value >> text:${pct(read, totalIn)}`)).toBe(1);
  expect(app.count("id:audit-card-turns >> text:42")).toBe(1);
  expect(app.count("id:audit-card-tools >> text:137")).toBe(1);
  // Claude reports no thinking split but Codex does: thinking is a real sum, never estimated
  expect(app.layout("id:audit-card-thinking")).not.toBeNull();
  expect(app.spanStyle(`id:audit-card-cache-hit-value >> text:${pct(read, totalIn)}`).fontFamily).toContain("Mono");
  // Cards: an even grid (2 × 2 in the 460px pane), every card inside the panel
  const grid = app.layout("id:audit-usage-cards");
  const cardA = app.layout("id:audit-card-cache-hit");
  const cardB = app.layout("id:audit-card-total-tokens");
  const cardC = app.layout("id:audit-card-cache");
  expect(grid && cardA && cardB && cardC).toBeTruthy();
  if (grid && cardA && cardB && cardC) {
    expect(Math.abs(cardA.y - cardB.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(cardA.width - cardB.width)).toBeLessThanOrEqual(1);
    expect(cardC.x).toBe(cardA.x);
    expect(cardB.x + cardB.width).toBeLessThanOrEqual(grid.x + grid.width);
  }

  // Breakdown table: expanded by default in the Stats sub-tab, one row per Model / CLI / object
  expect(app.layout("id:audit-breakdown-body")).not.toBeNull();
  for (const cli of ["claude", "codex", "antigravity"]) {
    expect(app.layout(`id:audit-breakdown-cli-${cli}`)).not.toBeNull();
  }
  expect(app.layout("id:audit-breakdown-cli-opencode")).toBeNull();
  for (const sc of ["anna-anna", "bot-proj-app-core", "subagent-w-1"]) {
    expect(app.layout(`id:audit-breakdown-scope-${sc}`)).not.toBeNull();
  }
  // Antigravity reported no usage: its token / hit cells are "—", its turn count is real
  expect(app.count("id:audit-breakdown-cli-antigravity-input >> text:—")).toBe(1);
  expect(app.count("id:audit-breakdown-cli-antigravity-hit >> text:—")).toBe(1);
  expect(app.count("id:audit-breakdown-cli-antigravity-turns >> text:7")).toBe(1);
  // Claude never reports a thinking split
  expect(app.count("id:audit-breakdown-cli-claude-thinking >> text:—")).toBe(1);

  // A turn ending with native usage re-aggregates: new CLI row + new object row + overall hit rate
  const API_SCOPE = { kind: "bot", id: "proj-api-service", name: "API-Service", projectId: "proj-api-service" };
  const usage = { inputTokens: 1000, cacheCreationTokens: 500, cacheReadTokens: 3500, outputTokens: 800, thinkingTokens: null };
  await emit(app, "chat.activity", { turn: { ...turnSummary("t-usage-1", API_SCOPE, "ok", { stepCount: 2, toolCallCount: 2, durationMs: 4000 }), cli: "opencode", usage, cacheHitPct: 70 } });
  expect(app.layout("id:audit-breakdown-cli-opencode")).not.toBeNull();
  expect(app.count("id:audit-breakdown-cli-opencode-hit >> text:70.0%")).toBe(1);
  expect(app.count("id:audit-breakdown-cli-opencode-cache-read >> text:3.5k")).toBe(1);
  expect(app.count("id:audit-breakdown-cli-opencode-output >> text:800")).toBe(1);
  expect(app.count("id:audit-breakdown-cli-opencode-thinking >> text:—")).toBe(1);
  expect(app.count("id:audit-breakdown-cli-opencode-speed >> text:200")).toBe(1);
  expect(app.count("id:audit-breakdown-cli-opencode-avg >> text:4.0s")).toBe(1);
  expect(app.layout("id:audit-breakdown-scope-bot-proj-api-service")).not.toBeNull();
  // The 10-column table is wider than the pane: scroll vertically into view, then sideways to its last column
  await app.scroll("id:right-audit-scroll", 220);
  expect(app.layout("id:audit-breakdown-cli-opencode-speed")?.clipped).toBe(true);
  await app.scroll("id:audit-breakdown-scroll", 400);
  expect(app.layout("id:audit-breakdown-cli-opencode-speed")?.clipped).toBe(false);
  read += 3500;
  totalIn += 5000;
  expect(app.count("id:audit-card-turns >> text:43")).toBe(1);
  await app.press("id:audit-breakdown-toggle");
  expect(app.layout("id:audit-breakdown-body")).toBeNull();

  // Switch back to the default Audit sub-tab for telemetry bar + object/event filters + live ledger
  await app.press("id:audit-tab-audit");
  expect(joined()).toContain(`缓存命中 ${pct(read, totalIn)}`);

  // 2. Compact filter row: object (全部 / ANNA / each bot / sub-agents) × event (全部 / 思考 / 工具 / 警告)
  for (const id of ["all", "anna", "bot-proj-app-core", "bot-proj-api-service", "subagent"]) {
    expect(app.layout(`id:audit-filter-scope-${id}`)).not.toBeNull();
  }
  for (const id of ["all", "thought", "tool", "warn"]) {
    expect(app.layout(`id:audit-filter-kind-${id}`)).not.toBeNull();
  }

  // 3. Demo ledger rows (newest first)
  expect(app.layout("id:audit-row-tr-demo-gm2-2")).not.toBeNull();
  expect(app.layout("id:audit-row-tr-demo-w1-2")).not.toBeNull();

  // 4. Live: a turn starts (running count + spinner + total turns), a tool step streams in
  await emit(app, "chat.activity", { turn: turnSummary("t-audit-1", APP_CORE_SCOPE, "running") });
  expect(joined()).toContain("运行中 1");
  expect(joined()).toContain("轮次 44");
  expect(app.layout("id:audit-running-spinner")).not.toBeNull();

  const liveTs = Date.now();
  await emit(app, "chat.trace", {
    scope: APP_CORE_SCOPE,
    item: { id: "tr-live-1", turnId: "t-audit-1", ts: liveTs, kind: "tool", title: "Shell: cargo build", toolName: "Shell", args: "cargo build -p annad", status: "running" },
  });
  expect(app.layout("id:audit-row-tr-live-1")).not.toBeNull();
  expect(app.count("id:audit-row-tr-live-1 >> text:运行中")).toBe(1);
  const liveRow = app.layout("id:audit-row-tr-live-1");
  const olderRow = app.layout("id:audit-row-tr-demo-w1-2");
  expect(liveRow && olderRow).toBeTruthy();
  if (liveRow && olderRow) expect(liveRow.y).toBeLessThan(olderRow.y);

  // Same id re-sent finished → upserted in place (one row, ok + duration)
  await emit(app, "chat.trace", {
    scope: APP_CORE_SCOPE,
    item: { id: "tr-live-1", turnId: "t-audit-1", ts: liveTs, kind: "tool", title: "Shell: cargo build", toolName: "Shell", args: "cargo build -p annad", result: "Finished dev profile in 2.30s", status: "ok", durationMs: 2300 },
  });
  expect(app.count("id:audit-row-tr-live-1")).toBe(1);
  expect(app.count("id:audit-row-tr-live-1 >> text:成功")).toBe(1);
  expect(app.count("id:audit-row-tr-live-1 >> text:2.3s")).toBe(1);

  // Turn ends: running back to 0, tool calls + last duration updated, turns not double counted
  await emit(app, "chat.activity", { turn: turnSummary("t-audit-1", APP_CORE_SCOPE, "ok", { stepCount: 1, toolCallCount: 1, durationMs: 4200 }) });
  expect(joined()).toContain("运行中 0");
  expect(joined()).toContain("轮次 44");
  expect(joined()).toContain("工具调用 140");
  expect(joined()).toContain("上一轮 4.2s");
  expect(app.layout("id:audit-running-spinner")).toBeNull();

  // 5. Click a row → detail / args / result
  await app.press("id:audit-row-toggle-tr-live-1");
  expect(app.layout("id:audit-row-detail-tr-live-1")).not.toBeNull();
  expect(joined()).toContain("cargo build -p annad");
  expect(joined()).toContain("Finished dev profile in 2.30s");
  await app.press("id:audit-row-toggle-tr-live-1");
  expect(app.layout("id:audit-row-detail-tr-live-1")).toBeNull();

  // 6. Filters: event kind
  await app.press("id:audit-filter-kind-tool");
  expect(app.layout("id:audit-row-tr-live-1")).not.toBeNull();
  expect(app.layout("id:audit-row-tr-demo-ac-1")).toBeNull();
  expect(app.layout("id:audit-row-tr-demo-w1-2")).toBeNull();
  await app.press("id:audit-filter-kind-warn");
  expect(app.layout("id:audit-row-tr-demo-w1-2")).not.toBeNull();
  expect(app.layout("id:audit-row-tr-live-1")).toBeNull();
  await app.press("id:audit-filter-kind-all");

  // Filters: object
  await app.press("id:audit-filter-scope-bot-proj-app-core");
  expect(app.layout("id:audit-row-tr-live-1")).not.toBeNull();
  expect(app.layout("id:audit-row-tr-demo-ac-1")).not.toBeNull();
  expect(app.layout("id:audit-row-tr-demo-gm2-2")).toBeNull();
  expect(app.layout("id:audit-row-tr-demo-w1-1")).toBeNull();
  await app.press("id:audit-filter-scope-subagent");
  expect(app.layout("id:audit-row-tr-demo-w1-1")).not.toBeNull();
  expect(app.layout("id:audit-row-tr-live-1")).toBeNull();
  await app.press("id:audit-filter-scope-anna");
  expect(app.layout("id:audit-row-tr-demo-gm2-2")).not.toBeNull();
  expect(app.layout("id:audit-row-tr-demo-w1-1")).toBeNull();
  await app.press("id:audit-filter-scope-all");
  expect(app.layout("id:audit-row-tr-live-1")).not.toBeNull();
  expect(app.layout("id:audit-row-tr-demo-w1-1")).not.toBeNull();

  // 7. English locale keeps the same structure (zh / en key-identical)
  await app.press("id:topbar-locale-toggle");
  await app.press("id:topbar-lang-en");
  expect(joined()).toContain("TURNS 44");
  expect(joined()).toContain("TOOL CALLS 140");
  expect(joined()).toContain(`CACHE HIT ${pct(read, totalIn)}`);
  await app.press("id:topbar-locale-toggle");
  await app.press("id:topbar-lang-zh");
});

// ---------------------------------------------------------------------------
// Queue & steer / ANNA console direct mail / briefing 追问 / audit per-turn detail.
// The demo hands every chat RPC it would send to the embedding host (`host.post("anna.rpc")`),
// read back here from `app.host.posts()`.
// ---------------------------------------------------------------------------

const RPC_HOST = { host: { params: {}, handlers: { "anna.rpc": null } } } as const;

interface RpcPost {
  method: string;
  params: Record<string, unknown>;
}

function rpcPosts(app: TestApp, method: string): RpcPost[] {
  return app.host
    .posts()
    .filter((p) => p.name === "anna.rpc")
    .map((p) => p.data as RpcPost)
    .filter((d) => d.method === method);
}

function lastRpc(app: TestApp, method: string): RpcPost | undefined {
  const all = rpcPosts(app, method);
  return all[all.length - 1];
}

/** Ticks of the chat's message rail = messages of the shown conversation (few messages: 1 each). */
function chatTickCount(app: TestApp): number {
  return (app.accessibility("id:chat-minimap")?.children ?? []).filter((c) => c.role === "button").length;
}

function queueItem(id: string, text: string, extra: Record<string, unknown> = {}) {
  return {
    id, conversationKey: "anna:global", channel: "anna", projectId: null, subAgentId: null,
    text, mode: "queue", routedFrom: null, createdAt: Date.now(), ...extra,
  };
}

test("Queue & steer: Composer stays editable mid-turn, Enter queues (never stops), strip above the Composer steers / cancels, interrupted marker", async () => {
  const app = await open("./App.demo.tsx", { width: 1440, height: 900, platform: "windows", ...RPC_HOST });
  const joined = () => app.texts().join("\n");

  // A turn is running in ANNA's conversation: ■ stop shows, no send button while the input is empty
  await emit(app, "chat.activity", { turn: turnSummary("t-q", ANNA_SCOPE, "running") });
  await emit(app, "chat.delta", { channel: "anna", turnId: "t-q", senderName: "ANNA", textDelta: "正在处理上一条指令……" });
  expect(app.layout("id:chat-stop-btn")).not.toBeNull();
  expect(app.layout("id:chat-send-btn")).toBeNull();
  const ticksBefore = chatTickCount(app);

  // The Composer accepts input; with text the send button joins the stop button
  await app.type("id:chat-composer-input", "排队的第一条指令");
  expect(app.layout("id:chat-send-btn")).not.toBeNull();
  expect(app.layout("id:chat-stop-btn")).not.toBeNull();
  const stopBox = app.layout("id:chat-stop-btn");
  const sendBox = app.layout("id:chat-send-btn");
  if (stopBox && sendBox) {
    expect(sendBox.width).toBe(28);
    expect(stopBox.x + stopBox.width).toBeLessThanOrEqual(sendBox.x);
  }

  // Enter sends with deliveryMode "queue" and never stops the running reply
  await app.submit("id:chat-composer-input");
  const sent = lastRpc(app, "chat.send");
  expect(sent?.params.channel).toBe("anna");
  expect(sent?.params.text).toBe("排队的第一条指令");
  expect(sent?.params.deliveryMode).toBe("queue");
  expect(app.layout("id:chat-streaming-indicator")).not.toBeNull();
  expect(app.layout("id:chat-stop-btn")).not.toBeNull();
  expect(joined()).toContain("正在处理上一条指令……");
  // Not in the history yet (it is created when it actually runs): only the strip shows it
  expect(chatTickCount(app)).toBe(ticksBefore);
  expect(app.layout("id:chat-queue-strip")).not.toBeNull();
  expect(app.count("id:chat-queue-strip >> text:排队的第一条指令")).toBe(1);

  // chat.queueUpdated is authoritative: N items, 「排队中 (N)」
  await emit(app, "chat.queueUpdated", {
    conversationKey: "anna:global",
    items: [queueItem("q-1", "排队的第一条指令"), queueItem("q-2", "第二条：顺便检查 API-Service 的部署")],
  }, 9501);
  expect(joined()).toContain("排队中 (2)");
  expect(app.layout("id:chat-queue-item-q-1")).not.toBeNull();
  expect(app.layout("id:chat-queue-item-q-2")).not.toBeNull();
  expect(app.count("id:chat-queue-strip >> text:排队的第一条指令")).toBe(1);
  expect(app.spanStyle("id:chat-queue-title >> text:排队中 (2)").fontFamily).toContain("Microsoft YaHei UI");

  // The strip sits directly above the Composer, aligned with it, below the chat area
  const strip = app.layout("id:chat-queue-strip");
  const composer = app.layout("id:orca-composer-panel");
  const area = app.layout("id:chat-scroll-area");
  expect(strip && composer && area).toBeTruthy();
  if (strip && composer && area) {
    expect(Math.abs(strip.y + strip.height - composer.y)).toBeLessThanOrEqual(1);
    expect(strip.x).toBe(composer.x);
    expect(strip.width).toBe(composer.width);
    expect(area.y + area.height).toBeLessThanOrEqual(strip.y);
  }

  // 「立即插话」 → chat.queue.promote (optimistic: head, steering)
  await app.press("id:chat-queue-steer-q-2");
  expect(lastRpc(app, "chat.queue.promote")?.params.queueId).toBe("q-2");
  expect(joined()).toContain("正在插话打断…");
  const row1 = app.layout("id:chat-queue-item-q-1");
  const row2 = app.layout("id:chat-queue-item-q-2");
  if (row1 && row2) expect(row2.y).toBeLessThan(row1.y);

  // 「× 取消」 → chat.queue.cancel (optimistic removal)
  await app.press("id:chat-queue-cancel-q-1");
  expect(lastRpc(app, "chat.queue.cancel")?.params.queueId).toBe("q-1");
  expect(app.layout("id:chat-queue-item-q-1")).toBeNull();
  expect(joined()).toContain("正在插话打断…");
  expect(joined()).not.toContain("排队中 (1)");

  // The steer interrupts the running reply: partial text kept, plain-text marker
  await emit(app, "chat.message", {
    message: {
      id: "srv-int-1", channel: "anna", senderKind: "anna", senderName: "ANNA",
      contentMd: "部分回复：先汇总了 App-Core 的进度……", createdAt: Date.now(), meta: { interrupted: "steer" },
    },
  }, 9502);
  expect(app.layout("id:msg-interrupted-srv-int-1")).not.toBeNull();
  expect(joined()).toContain("已被插话中断");
  expect(app.spanStyle("id:msg-interrupted-srv-int-1 >> text:已被插话中断").fontFamily).toContain("Microsoft YaHei UI");

  // A user-stopped reply: same subtle marker, with how long the turn had run
  await emit(app, "chat.message", {
    message: {
      id: "srv-int-user-1", channel: "anna", senderKind: "anna", senderName: "ANNA",
      contentMd: "（已中断：用户停止 · 用时 3m12s）\n已执行 9 步：读取 4 个文件、运行 3 条命令、思考 2 次。",
      createdAt: Date.now(), meta: { interrupted: "user", interruptedAfterMs: 192_000 },
    },
  }, 9503);
  expect(app.layout("id:msg-interrupted-srv-int-user-1")).not.toBeNull();
  expect(app.count("id:msg-interrupted-srv-int-user-1 >> text:已中断（用户停止 · 用时 3m12s）")).toBe(1);
  expect(app.spanStyle("id:msg-interrupted-srv-int-user-1 >> text:已中断（用户停止 · 用时 3m12s）").fontFamily).toContain("Microsoft YaHei UI");
  // The steer marker is unchanged
  expect(app.count("id:msg-interrupted-srv-int-1 >> text:已被插话中断")).toBe(1);

  // Queue empties → strip disappears
  await emit(app, "chat.queueUpdated", { conversationKey: "anna:global", items: [] }, 9504);
  expect(app.layout("id:chat-queue-strip")).toBeNull();

  // Another conversation's queue never shows here, only in that conversation
  await emit(app, "chat.queueUpdated", {
    conversationKey: "subagent:w-1",
    items: [queueItem("q-p-1", "Worker 排队消息", { conversationKey: "subagent:w-1", channel: "sub_agent", projectId: "proj-app-core", subAgentId: "w-1" })],
  }, 9505);
  expect(app.layout("id:chat-queue-strip")).toBeNull();
  await app.press("id:sidebar-project-standby-toggle-proj-app-core");
  await app.press("id:subagent-w-1");
  expect(app.layout("id:chat-queue-item-q-p-1")).not.toBeNull();

  // English locale: same strip, key-identical strings
  await app.press("id:topbar-locale-toggle");
  await app.press("id:topbar-lang-en");
  expect(joined()).toContain("QUEUED (1)");
  expect(joined()).toContain("Steer now");
  await app.press("id:topbar-locale-toggle");
  await app.press("id:topbar-lang-zh");
});

test("ANNA console direct mail: > / 》 open a Bot picker, fuzzy filter, capsule routes to the bot's project channel (ANNA receives nothing)", async () => {
  const app = await open("./App.demo.tsx", { width: 1440, height: 900, platform: "windows", ...RPC_HOST });
  const joined = () => app.texts().join("\n");
  const input = "id:chat-composer-input";
  const annaTicks = chatTickCount(app);

  // `>` at position 0 opens the picker with every active bot
  await app.type(input, ">");
  expect(app.layout("id:composer-direct-picker")).not.toBeNull();
  expect(app.layout("id:direct-pick-item-proj-app-core")).not.toBeNull();
  expect(app.layout("id:direct-pick-item-proj-api-service")).not.toBeNull();
  expect(app.layout("id:composer-mention-popover")).toBeNull();
  // Directly above the Composer, 0px popover like the @-mention one
  const picker = app.layout("id:composer-direct-picker");
  const composer = app.layout("id:orca-composer-panel");
  if (picker && composer) expect(picker.y + picker.height).toBeLessThanOrEqual(composer.y);

  // Fuzzy (subsequence) filtering on name / handle
  await app.type(input, "acor");
  expect(app.layout("id:direct-pick-item-proj-app-core")).not.toBeNull();
  expect(app.layout("id:direct-pick-item-proj-api-service")).toBeNull();

  // Enter selects → trigger + filter text removed, capsule at the Composer's top-left
  await app.submit(input);
  expect(app.layout("id:composer-direct-picker")).toBeNull();
  expect(app.layout("id:composer-route-capsule")).not.toBeNull();
  expect(joined()).toContain("→ 关联项目 App-Core（发给 ANNA）");
  expect(joined()).not.toContain(">acor");
  const capsule = app.layout("id:composer-route-capsule");
  const panel = app.layout("id:orca-composer-panel");
  if (capsule && panel) {
    expect(capsule.x - panel.x).toBeLessThanOrEqual(14);
    expect(capsule.y - panel.y).toBeLessThanOrEqual(12);
  }
  expect(app.spanStyle("id:composer-route-capsule >> text:→ 关联项目 App-Core（发给 ANNA）").fontFamily).toContain("Microsoft YaHei UI");

  // Sending with the capsule → chat.send on ANNA's main channel (`channel: "anna"`) with `projectId` context (never `channel: "project"`)
  await app.type(input, "请直接汇报构建状态");
  await app.submit(input);
  const mail = lastRpc(app, "chat.send");
  expect(mail?.params.channel).toBe("anna");
  expect(mail?.params.projectId).toBe("proj-app-core");
  expect(mail?.params.routedFrom).toBe("anna_console_direct");
  expect(mail?.params.deliveryMode).toBe("queue");
  expect(mail?.params.text).toBe("请直接汇报构建状态");
  // Capsule cleared, still ANNA's console (top-center breadcrumb stays hidden), message lands in ANNA's unified stream + local receipt
  expect(app.layout("id:composer-route-capsule")).toBeNull();
  expect(app.layout("id:stage-v2-breadcrumb")).toBeNull();
  expect(chatTickCount(app)).toBeGreaterThan(annaTicks);
  expect(app.layout("id:composer-route-receipt")).not.toBeNull();
  expect(joined()).toContain("已发给 ANNA（App-Core）");

  // Full-width 》 + click selects; × cancels the binding
  await app.type(input, "》");
  expect(app.layout("id:composer-direct-picker")).not.toBeNull();
  await app.press("id:direct-pick-item-proj-api-service");
  expect(joined()).toContain("→ 关联项目 API-Service（发给 ANNA）");
  await app.press("id:composer-route-capsule-clear");
  expect(app.layout("id:composer-route-capsule")).toBeNull();

  // Esc closes the picker and leaves the text untouched → it goes to ANNA as normal text
  await app.type(input, ">");
  expect(app.layout("id:composer-direct-picker")).not.toBeNull();
  await app.keyboard.press("escape");
  expect(app.layout("id:composer-direct-picker")).toBeNull();
  await app.type(input, " 引用：上周的结论");
  expect(app.layout("id:composer-direct-picker")).toBeNull();
  await app.submit(input);
  const toAnna = lastRpc(app, "chat.send");
  expect(toAnna?.params.channel).toBe("anna");
  expect(toAnna?.params.text).toBe("> 引用：上周的结论");
  expect(app.layout("id:composer-route-receipt")).toBeNull();
  expect(chatTickCount(app)).toBeGreaterThan(annaTicks);

  // Text matching no bot closes the picker → normal ANNA text as well
  await app.type(input, ">zzzq");
  expect(app.layout("id:composer-direct-picker")).toBeNull();
  expect(app.layout("id:composer-route-capsule")).toBeNull();
  await app.submit(input);
  expect(lastRpc(app, "chat.send")?.params.channel).toBe("anna");
  expect(lastRpc(app, "chat.send")?.params.text).toBe(">zzzq");

  // `>` anywhere but position 0 never opens it; `@handle` keeps its meaning
  await app.type(input, "a > b");
  expect(app.layout("id:composer-direct-picker")).toBeNull();
  await app.clear(input);
  await app.type(input, "@");
  expect(app.layout("id:composer-mention-popover")).not.toBeNull();
  expect(app.layout("id:composer-direct-picker")).toBeNull();
  await app.clear(input);

  // Only ANNA's console has direct mail (sub-agent drill-down does not)
  await app.press("id:sidebar-project-standby-toggle-proj-app-core");
  await app.press("id:subagent-w-1");
  await app.type(input, ">");
  expect(app.layout("id:composer-direct-picker")).toBeNull();
});

test("Direct-mail fuzzy match: substring or subsequence, letters and CJK", () => {
  expect(fuzzyBotMatch("acor", "app-core")).toBe(true);
  expect(fuzzyBotMatch("CORE", "App-Core")).toBe(true);
  expect(fuzzyBotMatch("前端", "前端重构助手")).toBe(true);
  expect(fuzzyBotMatch("前助", "前端重构助手")).toBe(true);
  expect(fuzzyBotMatch("后端", "前端重构助手")).toBe(false);
  expect(fuzzyBotMatch("zzq", "api-service")).toBe(false);
  expect(fuzzyBotMatch("", "anything")).toBe(true);
});

test("ANNA RightPane Briefing & LeftSidebar cards: live sub-agent & taskCard updates land directly in both", async () => {
  const app = await open("./App.demo.tsx", { width: 1440, height: 900, platform: "windows", ...RPC_HOST });
  const joined = () => app.texts().join("\n");
  // RightPane Briefing V2 owns round cards; LeftSidebar shows clean project/sub-agent cards
  expect(app.layout("id:briefing-digest")).toBeNull();
  expect(app.layout("id:topbar-briefing-btn")).toBeNull();
  expect(app.layout("id:stage-tab-briefing")).toBeNull();
  expect(app.layout("id:briefing-version-toggle")).toBeNull();
  expect(app.layout("id:sidebar-anna-briefing-toggle")).not.toBeNull();
  expect(app.layout("id:right-overview-pane")).not.toBeNull();
  expect(app.layout("id:briefing-v2-board")).not.toBeNull();
  expect(app.layout("id:sidebar-pending-decisions-pill")).not.toBeNull();
  expect(app.layout("id:sidebar-briefing-panel")).not.toBeNull();

  // Live sub-agent update lands in LeftSidebar card AND taskCard update lands in Briefing V2
  const ts = Date.now();
  await emit(app, "subagent.updated", {
    subAgent: {
      id: "w-1", projectId: "proj-app-core", code: "WORKER-1", roleLabel: "全栈开发", taskTitle: "决策门持久化",
      branch: "feat/decision-gate", status: "review", cliDriver: "claude", diffAdd: 42, diffDel: 7, updatedAt: ts + 1000,
    },
  }, 9602);
  await emit(app, "taskCard.created", {
    card: {
      id: "tc-live-1",
      projectId: "proj-app-core",
      seq: 1,
      code: "C-001",
      subAgentId: "w-1",
      workerCode: "WORKER-1",
      fromCardId: null,
      releaseId: null,
      kind: "code",
      title: "决策门持久化",
      goalSummary: "决策门持久化",
      items: [],
      feedbackMd: null,
      livePhase: null,
      liveSummary: null,
      status: "review",
      baseCommit: null,
      headCommit: null,
      commits: [],
      mergedCommit: null,
      diffAdd: 42,
      diffDel: 7,
      changedFiles: [],
      verifyPassed: true,
      affectedChannels: [],
      releasedChannels: [],
      branch: "feat/decision-gate",
      isolationMode: "worktree",
      cliDriver: "claude",
      modelId: "claude-opus-4.6",
      thinking: "high",
      allowedPaths: [],
      createdAt: ts,
      updatedAt: ts + 1000,
      mergedAt: null,
      releasedAt: null,
      archivedAt: null,
    },
  }, 9603);
  expect(app.layout("id:subagent-w-1")).not.toBeNull();
  expect(app.layout("id:sidebar-agent-todos-toggle-w-1")).toBeNull();
  expect(app.layout("id:briefing-v2-card-row-tc-live-1")).not.toBeNull();
  expect(joined()).toContain("决策门持久化");
});

test("Real App.tsx: LeftSidebar Briefing starts clean with zero mock projects or queue items", async () => {
  const app = await open("./App.tsx", { width: 1440, height: 900, platform: "windows" });
  await app.wait(200);
  if (app.layout("id:boot-splash-enter-btn")) {
    await app.press("id:boot-splash-enter-btn");
    await app.wait(300);
  }
  expect(app.layout("id:sidebar-briefing-panel")).not.toBeNull();
  expect(app.layout("id:sidebar-pending-decisions-pill")).toBeNull();
  expect(app.layout("id:briefing-digest")).toBeNull();
  expect(app.layout("id:chat-queue-strip")).toBeNull();
});

test("Settings → Audit: an expanded step shows its turn's model, cache hit %, cache_read / total_input and breakdown; — for nulls", async () => {
  const app = await open("./App.demo.tsx", { width: 1440, height: 900, platform: "windows", ...DEMO_HOST });
  await app.press("id:topbar-audit-btn");

  // Turn with native usage
  await emit(app, "chat.activity", { turn: turnSummary("t-td-1", APP_CORE_SCOPE, "running") });
  await emit(app, "chat.trace", {
    scope: APP_CORE_SCOPE,
    item: { id: "tr-td-1", turnId: "t-td-1", ts: Date.now(), kind: "tool", title: "Shell: cargo test", toolName: "Shell", status: "ok", durationMs: 900 },
  });
  await emit(app, "chat.activity", {
    turn: {
      ...turnSummary("t-td-1", APP_CORE_SCOPE, "ok", { stepCount: 1, toolCallCount: 1, durationMs: 4200 }),
      modelId: "claude-sonnet-4-5",
      usage: { inputTokens: 1000, cacheCreationTokens: 500, cacheReadTokens: 3500, outputTokens: 800, thinkingTokens: null },
      cacheHitPct: 70,
    },
  });
  await app.press("id:audit-row-toggle-tr-td-1");
  expect(app.layout("id:audit-turn-detail-tr-td-1")).not.toBeNull();
  expect(app.count("id:audit-turn-hit-tr-td-1 >> text:70.0%")).toBe(1);
  expect(app.count("id:audit-turn-read-total-tr-td-1 >> text:3,500 / 5,000")).toBe(1);
  expect(app.count("id:audit-turn-write-tr-td-1 >> text:500")).toBe(1);
  expect(app.count("id:audit-turn-output-tr-td-1 >> text:800")).toBe(1);
  expect(app.count("id:audit-turn-thinking-tr-td-1 >> text:—")).toBe(1);
  expect(app.count("id:audit-turn-duration-tr-td-1 >> text:4.2s")).toBe(1);
  expect(app.count("id:audit-turn-model-tr-td-1 >> text:Claude Code · claude-sonnet-4-5")).toBe(1);
  expect(app.texts().join("\n")).toContain("本轮汇总");
  expect(app.spanStyle("id:audit-turn-hit-tr-td-1 >> text:70.0%").fontFamily).toContain("Mono");
  await app.press("id:audit-row-toggle-tr-td-1");

  // Turn whose CLI reported nothing: every value "—", never estimated
  await emit(app, "chat.trace", {
    scope: APP_CORE_SCOPE,
    item: { id: "tr-td-2", turnId: "t-td-2", ts: Date.now() + 5, kind: "thought", title: "Thinking", detail: "…" },
  });
  await emit(app, "chat.activity", {
    turn: { ...turnSummary("t-td-2", APP_CORE_SCOPE, "ok", { stepCount: 1, durationMs: null }), endedAt: null, cli: "antigravity" },
  });
  await app.press("id:audit-row-toggle-tr-td-2");
  expect(app.count("id:audit-turn-hit-tr-td-2 >> text:—")).toBe(1);
  expect(app.count("id:audit-turn-read-total-tr-td-2 >> text:— / —")).toBe(1);
  expect(app.count("id:audit-turn-write-tr-td-2 >> text:—")).toBe(1);
  expect(app.count("id:audit-turn-output-tr-td-2 >> text:—")).toBe(1);
  expect(app.count("id:audit-turn-duration-tr-td-2 >> text:—")).toBe(1);
  expect(app.count("id:audit-turn-model-tr-td-2 >> text:Antigravity · —")).toBe(1);
  await app.press("id:audit-row-toggle-tr-td-2");

  // A step whose turn summary this client never saw: no turn block at all
  await app.press("id:audit-row-toggle-tr-demo-w1-2");
  expect(app.layout("id:audit-row-detail-tr-demo-w1-2")).not.toBeNull();
  expect(app.layout("id:audit-turn-detail-tr-demo-w1-2")).toBeNull();

  // English: key-identical labels
  await app.press("id:audit-row-toggle-tr-demo-w1-2");
  await app.press("id:topbar-locale-toggle");
  await app.press("id:topbar-lang-en");
  await app.press("id:audit-row-toggle-tr-td-1");
  expect(app.texts().join("\n")).toContain("TURN SUMMARY");
  expect(app.texts().join("\n")).toContain("cache_read / total_input");
  await app.press("id:topbar-locale-toggle");
  await app.press("id:topbar-lang-zh");
});
// ---------------------------------------------------------------------------
// Workspace snapshot hydration / decision events / audit history turn summaries. A demo-mode
// embedding host feeds the store's real code paths: `anna.snapshot` → hydrateFromWorkspaceSnapshot
// (a `system.hello` full snapshot), `anna.event` → handleServerEvent, `anna.auditList` → the
// `audit.list` result handler.
// ---------------------------------------------------------------------------

function snapProject(id: string, name: string, idx: number) {
  return {
    id, name, slug: name.toLowerCase(), rootPath: `E:\\work\\${name}`, status: "active", archived: false,
    botKind: "dev", orchestratorCli: "claude", modelConfig: { accentIndex: idx }, memoryVersion: 1,
    costSpentUsd: 0, costBudgetUsd: 5, pendingDecisionsCount: 0, subAgents: [],
  };
}

function snapMessage(id: string, projectId: string, senderKind: string, contentMd: string, createdAt: number, seqId: number) {
  return {
    id, seqId, channel: "project", projectId, subAgentId: null, meetingId: null, senderKind,
    senderName: senderKind === "human" ? "你" : projectId, subtag: null, tone: null, contentMd,
    reviewLoc: null, decisionId: null, meta: null, createdAt,
  };
}

function snapDecision(id: string, projectId: string, title: string, createdAt: number, extra: Record<string, unknown> = {}) {
  return {
    id, seqId: 0, projectId, subAgentId: null, sourceKind: "mcp_ask", category: "Arch", riskLevel: "medium",
    kicker: `DECISION #${id} · Arch`, title, description: `${title} — 需要你拍板`, commandPreview: null,
    options: [
      { id: "opt-a", label: "方案 A", sub: "保守", rec: true },
      { id: "opt-b", label: "方案 B", sub: "激进" },
    ],
    recommendedOptionId: "opt-a", status: "pending", chosenOptionId: null, resolvedFromChannel: null,
    trustFingerprint: null, memoryEntryId: null, createdAt, resolvedAt: null, ...extra,
  };
}

test("Snapshot hydration: project messages + pending decisions feed 01 / 等你拍板, the digest and the chats; decision.created / resolved flow", async () => {
  const app = await open("./App.demo.tsx", { width: 1440, height: 900, platform: "windows", ...RPC_HOST });
  const ts = Date.now() - 60_000;
  await app.host.send("anna.snapshot", {
    projects: [snapProject("proj-snap-a", "Snap-Alpha", 0), snapProject("proj-snap-b", "Snap-Beta", 1)],
    pendingDecisions: [snapDecision("DEC-701", "proj-snap-a", "数据库选型", ts + 3000)],
    projectRecentMessages: {
      "proj-snap-a": [
        snapMessage("pm-a1", "proj-snap-a", "human", "请汇报迁移进度", ts, 11),
        snapMessage("pm-a2", "proj-snap-a", "captain", "## 迁移完成 80%\n剩余两张表待回填，预计今晚完成。", ts + 1000, 12),
      ],
      "proj-snap-b": [snapMessage("pm-b1", "proj-snap-b", "worker", "构建流水线已恢复\n全部 42 项测试通过。", ts + 2000, 13)],
    },
  });

  // Activity stream is removed; pending decisions show in LeftSidebar amber pill & ANNA's console
  expect(app.layout("id:briefing-digest")).toBeNull();
  expect(app.layout("id:decision-card-DC-01")).toBeNull();
  expect(app.layout("id:sidebar-pending-decisions-pill")).not.toBeNull();
  expect(app.layout("id:decision-card-DEC-701")).not.toBeNull();

  // Live messages on the single ANNA global channel dedupe cleanly by id (and DecisionGate decision cards never duplicate)
  await emit(app, "chat.message", {
    message: {
      id: "anna-snap-1",
      seqId: 12,
      channel: "anna",
      senderKind: "anna",
      senderName: "ANNA",
      contentMd: "## 迁移完成 80%\n剩余两张表待回填，预计今晚完成。",
      createdAt: ts + 1000,
    },
  }, 12);
  await emit(app, "chat.message", {
    message: {
      id: "anna-snap-1",
      seqId: 12,
      channel: "anna",
      senderKind: "anna",
      senderName: "ANNA",
      contentMd: "## 迁移完成 80%\n剩余两张表待回填，预计今晚完成。",
      createdAt: ts + 1000,
    },
  }, 12);
  expect(app.count("id:chat-msg-row-anna-snap-1")).toBe(1);
  expect(app.count("id:decision-card-DEC-701")).toBe(1);

  // decision.created → a new card & sidebar pending count increments to 2
  await emit(app, "decision.created", {
    card: snapDecision("DEC-702", "proj-snap-b", "发布窗口确认", Date.now()), projectName: "Snap-Beta", projectColor: "#88C0D0",
  }, 20);
  expect(app.layout("id:decision-card-DEC-702")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("2 项待拍板决策");

  await emit(app, "decision.resolved", {
    card: snapDecision("DEC-702", "proj-snap-b", "发布窗口确认", Date.now(), {
      status: "resolved", chosenOptionId: "opt-b", resolvedFromChannel: "project", resolvedAt: Date.now(),
    }),
    newProjectMemoryVersion: 2, newGlobalMemoryVersion: 1,
  }, 21);
  expect(app.layout("id:decision-card-DEC-702")).toBeNull();
  expect(app.layout("id:decision-card-DEC-701")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("1 项待拍板决策");

  // Resolving from the UI goes through the daemon's decision.resolve
  await app.press("id:decision-opt-DEC-701-opt-a");
  const resolve = lastRpc(app, "decision.resolve");
  expect(resolve?.params).toEqual({ decisionId: "DEC-701", optionId: "opt-a", resolvedFromChannel: "anna" });
  await emit(app, "decision.resolved", {
    card: snapDecision("DEC-701", "proj-snap-a", "数据库选型", ts + 3000, {
      status: "resolved", chosenOptionId: "opt-a", resolvedFromChannel: "anna", resolvedAt: Date.now(),
    }),
    newProjectMemoryVersion: 2, newGlobalMemoryVersion: 1,
  }, 22);
  expect(app.layout("id:decision-card-DEC-701")).toBeNull();
  expect(app.layout("id:decision-card-DEC-702")).toBeNull();
  // With 0 pending decisions left, LeftSidebar pending pill unmounts completely (0px)
  expect(app.layout("id:sidebar-pending-decisions-pill")).toBeNull();

  // A fresh snapshot is authoritative: a card it no longer lists as pending is gone, new ones show
  await emit(app, "decision.created", { card: snapDecision("DEC-703", "proj-snap-a", "缓存策略", Date.now()), projectName: "Snap-Alpha", projectColor: "#88C0D0" }, 23);
  expect(app.layout("id:decision-card-DEC-703")).not.toBeNull();
  await app.host.send("anna.snapshot", {
    projects: [snapProject("proj-snap-a", "Snap-Alpha", 0), snapProject("proj-snap-b", "Snap-Beta", 1)],
    pendingDecisions: [snapDecision("DEC-704", "proj-snap-b", "回滚预案", Date.now())],
    projectRecentMessages: {},
  });
  expect(app.layout("id:decision-card-DEC-703")).toBeNull();
  expect(app.layout("id:decision-card-DEC-704")).not.toBeNull();
  // Earlier ANNA global messages remain intact across fresh snapshots
  expect(app.count("id:chat-msg-row-anna-snap-1")).toBe(1);
});

test("Settings → Audit: a history step (audit.list) shows its turn block from audit.list.turns", async () => {
  const app = await open("./App.demo.tsx", { width: 1440, height: 900, platform: "windows", ...DEMO_HOST });
  await app.press("id:topbar-audit-btn");

  const now = Date.now();
  await app.host.send("anna.auditList", {
    items: [
      { scope: APP_CORE_SCOPE, item: { id: "tr-hist-1", turnId: "t-hist-1", ts: now + 2000, kind: "tool", title: "Shell: bun test", toolName: "Shell", status: "ok", durationMs: 1200 } },
      { scope: APP_CORE_SCOPE, item: { id: "tr-hist-2", turnId: "t-hist-gone", ts: now + 1000, kind: "thought", title: "Thinking", detail: "…" } },
    ],
    hasMore: false,
    turns: {
      "t-hist-1": {
        ...turnSummary("t-hist-1", APP_CORE_SCOPE, "ok", { stepCount: 1, toolCallCount: 1, durationMs: 6300 }),
        modelId: "claude-opus-4-1",
        usage: { inputTokens: 200, cacheCreationTokens: 300, cacheReadTokens: 1500, outputTokens: 640, thinkingTokens: 120 },
        cacheHitPct: 75,
      },
    },
  });

  expect(app.layout("id:audit-row-tr-hist-1")).not.toBeNull();
  await app.press("id:audit-row-toggle-tr-hist-1");
  expect(app.layout("id:audit-turn-detail-tr-hist-1")).not.toBeNull();
  expect(app.count("id:audit-turn-model-tr-hist-1 >> text:Claude Code · claude-opus-4-1")).toBe(1);
  expect(app.count("id:audit-turn-hit-tr-hist-1 >> text:75.0%")).toBe(1);
  expect(app.count("id:audit-turn-read-total-tr-hist-1 >> text:1,500 / 2,000")).toBe(1);
  expect(app.count("id:audit-turn-write-tr-hist-1 >> text:300")).toBe(1);
  expect(app.count("id:audit-turn-output-tr-hist-1 >> text:640")).toBe(1);
  expect(app.count("id:audit-turn-thinking-tr-hist-1 >> text:120")).toBe(1);
  expect(app.count("id:audit-turn-duration-tr-hist-1 >> text:6.3s")).toBe(1);
  await app.press("id:audit-row-toggle-tr-hist-1");

  // A history step whose turn the daemon no longer has: no turn block
  await app.press("id:audit-row-toggle-tr-hist-2");
  expect(app.layout("id:audit-row-detail-tr-hist-2")).not.toBeNull();
  expect(app.layout("id:audit-turn-detail-tr-hist-2")).toBeNull();
  await app.press("id:audit-row-toggle-tr-hist-2");

  // A later page carrying the same turn still running never downgrades the finished summary
  await app.host.send("anna.auditList", {
    items: [],
    hasMore: false,
    turns: { "t-hist-1": turnSummary("t-hist-1", APP_CORE_SCOPE, "running") },
  });
  await app.press("id:audit-row-toggle-tr-hist-1");
  expect(app.count("id:audit-turn-duration-tr-hist-1 >> text:6.3s")).toBe(1);
});

test("MarkdownMessage: full GFM syntax (headings, table, code copy, tasks, quote) + inline PNG / SVG / ICO previews", async () => {
  // 1. Pure AST & SVG currentColor helper verification
  const sampleMd = [
    "# 标题 H1",
    "",
    "包含 **加粗**、*斜体*、~~删除线~~ 与 `inlineCode`。",
    "",
    "| 字段 | 状态 | 备注 |",
    "|:---|:---:|---:|",
    "| Markdown | OK | GFM 表格 |",
    "| SVG/ICO | OK | 内联预览 |",
    "",
    "- [x] 已完成任务",
    "- [ ] 待办任务",
    "  - 嵌套子项",
    "",
    "> 极简柔和引用块，无彩色左侧霓虹条",
    "",
    "```ts",
    "export const answer = 42;",
    "```",
    "",
    "![Icon PNG](C:\\Workspace\\anna\\assets\\anna-icon.png)",
    "",
    "本地矢量与图标：C:\\Workspace\\anna\\assets\\anna-logo.svg 和 assets/anna-icon.ico",
  ].join("\n");

  const { doc, extractedImages } = buildEnrichedMarkdownDocument(sampleMd, {
    basePath: "C:\\Workspace\\anna",
  });
  const blockTypes = doc.blocks.map((b) => b.type);
  expect(blockTypes).toContain("heading");
  expect(blockTypes).toContain("table");
  expect(blockTypes).toContain("list");
  expect(blockTypes).toContain("blockquote");
  expect(blockTypes).toContain("codeBlock");
  expect(extractedImages.map((i) => i.ext)).toEqual(["SVG", "ICO"]);

  const tinted = tintCurrentColorSvgToDataUrl('<svg><path fill="currentColor"/></svg>', "#ECEFF4");
  expect(tinted.startsWith("data:image/svg+xml;base64,")).toBe(true);
  expect(atob(tinted.slice("data:image/svg+xml;base64,".length))).toContain("#ECEFF4");

  // 2. Live UI rendering in ChatView (assistant message + streaming delta)
  const app = await open("./App.demo.tsx", { width: 1440, height: 900, platform: "windows", ...RPC_HOST });
  const joined = () => app.texts().join("\n");

  await emit(app, "chat.message", {
    message: {
      id: "srv-md-rich-1",
      channel: "anna",
      senderKind: "anna",
      senderName: "ANNA",
      contentMd: sampleMd,
      createdAt: Date.now(),
    },
  }, 9601);

  expect(app.layout("id:chat-msg-md-srv-md-rich-1")).not.toBeNull();
  expect(joined()).toContain("标题 H1");
  expect(joined()).toContain("GFM 表格");
  expect(joined()).toContain("已完成任务");
  expect(joined()).toContain("极简柔和引用块");
  expect(joined()).toContain("TS");
  expect(joined()).toContain("export const answer = 42;");

  // Code block one-click copy button switches label to 已复制 (zero Toast)
  expect(app.layout("id:md-code-copy-btn")).not.toBeNull();
  await app.press("id:md-code-copy-btn");
  expect(joined()).toContain("已复制");

  // All 3 image formats (PNG + SVG + ICO) render real <Image> elements inside inline cards (not error fallback)
  expect(app.layout("id:md-inline-image-anna-icon.png")).not.toBeNull();
  expect(app.layout("id:md-inline-image-el-anna-icon.png")).not.toBeNull();
  expect(app.layout("id:md-inline-image-anna-logo.svg")).not.toBeNull();
  expect(app.layout("id:md-inline-image-el-anna-logo.svg")).not.toBeNull();
  expect(app.layout("id:md-inline-image-anna-icon.ico")).not.toBeNull();
  expect(app.layout("id:md-inline-image-el-anna-icon.ico")).not.toBeNull();
  expect(joined()).not.toContain("图片无法加载");

  // Clicking an inline image opens the borderless fullscreen ImageLightbox
  await app.press("id:md-inline-image-anna-icon.ico");
  expect(app.layout("id:image-lightbox-img")).not.toBeNull();
  await app.press("id:image-lightbox-backdrop");
  expect(app.layout("id:image-lightbox-img")).toBeNull();

  // Streaming Markdown delta renders inside MarkdownMessage too
  await emit(app, "chat.activity", { turn: turnSummary("t-md-stream", ANNA_SCOPE, "running") });
  await emit(app, "chat.delta", {
    channel: "anna",
    turnId: "t-md-stream",
    senderName: "ANNA",
    textDelta: "## 流式小节\n\n- 正在输出 **Markdown**",
  });
  expect(app.layout("id:chat-streaming-delta-text")).not.toBeNull();
  expect(joined()).toContain("流式小节");
});

test("Local HTML file links open directly in default browser; right-click ContextMenu & Settings fileClickAction govern non-HTML files", async () => {
  const app = await open("./App.demo.tsx", { width: 1440, height: 900, platform: "windows", ...RPC_HOST });
  const joined = () => app.texts().join("\n");

  const replyWithFiles =
    "已生成演示页面：[preview.html](file:///C:/Workspace/anna/demo/preview.html)\n\n补充网页：C:\\Workspace\\anna\\docs\\report.html。\n\n附件手册：C:\\Workspace\\anna\\docs\\manual.pdf。";

  await emit(app, "chat.message", {
    message: {
      id: "srv-html-link-1",
      channel: "anna",
      senderKind: "anna",
      senderName: "ANNA",
      contentMd: replyWithFiles,
      createdAt: Date.now(),
    },
  }, 9602);

  // 1. Default click on local HTML Markdown file link -> fs.openPath(mode: "browser") without opening RightPane
  const mdLinkSelector = "id:md-file-link-preview.html";
  expect(app.layout(mdLinkSelector)).not.toBeNull();
  await app.press(mdLinkSelector);
  const firstOpen = lastRpc(app, "fs.openPath");
  expect(firstOpen?.params.path).toBe("C:\\Workspace\\anna\\demo\\preview.html");
  expect(firstOpen?.params.mode).toBe("browser");
  expect(app.layout("id:right-code-pane")).toBeNull();

  // 2. Bare local HTML path also opens directly in default browser (mode: "browser")
  const bareHtmlSelector = "id:md-file-link-E_Demo_VibeCoding_ANNA_docs_report.html";
  expect(app.layout(bareHtmlSelector)).not.toBeNull();
  await app.press(bareHtmlSelector);
  const bareHtmlOpen = lastRpc(app, "fs.openPath");
  expect(bareHtmlOpen?.params.path).toBe("C:\\Workspace\\anna\\docs\\report.html");
  expect(bareHtmlOpen?.params.mode).toBe("browser");

  // 3. Right-click on HTML link opens self-drawn ContextMenu with Browser / Preview / Reveal / Open / Copy Path
  await app.rightClick(mdLinkSelector);
  expect(app.layout("id:anna-context-menu")).not.toBeNull();
  expect(app.layout("id:ctx-file-open-browser")).not.toBeNull();
  expect(app.layout("id:ctx-file-preview-right")).not.toBeNull();
  expect(app.layout("id:ctx-file-reveal")).not.toBeNull();
  expect(app.layout("id:ctx-file-open")).not.toBeNull();
  expect(app.layout("id:ctx-file-copy-path")).not.toBeNull();
  await app.press("id:ctx-file-open");
  expect(app.layout("id:anna-context-menu")).toBeNull();
  const ctxOpen = lastRpc(app, "fs.openPath");
  expect(ctxOpen?.params.path).toBe("C:\\Workspace\\anna\\demo\\preview.html");
  expect(ctxOpen?.params.mode).toBe("open");

  // 4. Non-HTML non-code local file (e.g. .pdf) defaults to reveal, then follows Settings toggle to "open"
  const pdfLinkSelector = "id:md-file-link-E_Demo_VibeCoding_ANNA_docs_manual.pdf";
  expect(app.layout(pdfLinkSelector)).not.toBeNull();
  await app.press(pdfLinkSelector);
  const pdfDefaultOpen = lastRpc(app, "fs.openPath");
  expect(pdfDefaultOpen?.params.path).toBe("C:\\Workspace\\anna\\docs\\manual.pdf");
  expect(pdfDefaultOpen?.params.mode).toBe("reveal");

  // 5. Switch Settings → Workspace 「文件链接点击行为」 to 「默认程序打开」
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");
  expect(joined()).toContain("文件链接点击行为");
  expect(app.layout("id:settings-file-click-reveal")).not.toBeNull();
  expect(app.layout("id:settings-file-click-open")).not.toBeNull();
  await app.press("id:settings-file-click-open");
  expect(lastRpc(app, "settings.update")?.params.fileClickAction).toBe("open");

  // 6. Subsequent click on bare local PDF path now uses mode: "open"
  await app.press(pdfLinkSelector);
  const afterSetting = lastRpc(app, "fs.openPath");
  expect(afterSetting?.params.path).toBe("C:\\Workspace\\anna\\docs\\manual.pdf");
  expect(afterSetting?.params.mode).toBe("open");
});

test("AnnaSpinner: cycles all 4 M1 Heavy Wordmark letters Λ → N → И → Λ seamlessly", async () => {
  // Pure state-machine sequence verification
  expect([...ANNA_SPINNER_FRAMES]).toEqual(["Λ", "N", "И", "Λ"]);
  let idx = 0;
  const seq: string[] = [annaSpinnerGlyphAt(idx)];
  for (let i = 0; i < 4; i++) {
    idx = nextAnnaSpinnerFrame(idx);
    seq.push(annaSpinnerGlyphAt(idx));
  }
  expect(seq).toEqual(["Λ", "N", "И", "Λ", "Λ"]);
  expect(idx).toBe(0);

  // Live UI timer-driven rotation using manual test clock (zero blocking!)
  const app = await open("./App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    clock: {},
  });

  const spinnerVal = () => app.accessibility("id:subagent-spinner-r-1")?.value;
  expect(spinnerVal()).toBe("0:Λ");

  await app.wait(ANNA_SPINNER_STEP_MS);
  expect(spinnerVal()).toBe("1:N");

  await app.wait(ANNA_SPINNER_STEP_MS);
  expect(spinnerVal()).toBe("2:И");

  await app.wait(ANNA_SPINNER_STEP_MS);
  expect(spinnerVal()).toBe("3:Λ");

  await app.wait(ANNA_SPINNER_STEP_MS);
  expect(spinnerVal()).toBe("0:Λ");
});

test("TopBar portable update circular button: hidden by default, appears on system.updateAvailable, opens dual-mode menu & triggers system.triggerUpdate", async () => {
  const app = await open("./App.demo.tsx", { width: 1440, height: 900, platform: "windows", ...RPC_HOST });
  const joined = () => app.texts().join("\n");

  // 1. Default / dev mode (no update available): strictly hidden (zero visual noise)
  expect(app.layout("id:topbar-update-btn")).toBeNull();
  expect(app.layout("id:topbar-update-menu")).toBeNull();

  // 2. Server broadcasts system.updateAvailable -> circular 26×26 button appears left of Live indicator
  await emit(
    app,
    "system.updateAvailable",
    {
      supported: true,
      available: true,
      updating: false,
      activeTurnCount: 1,
      currentCommit: "6369628",
      latestCommit: "a1b2c3d",
      latestSubject: "feat: portable auto-update",
      sourceRepoPath: "C:\\Workspace\\anna",
      installDir: "C:\\Program Files\\ANNA",
    },
    9701,
  );

  const btnBox = app.layout("id:topbar-update-btn");
  const daemonBox = app.layout("id:topbar-daemon");
  expect(btnBox).not.toBeNull();
  expect(daemonBox).not.toBeNull();
  if (btnBox && daemonBox) {
    expect(btnBox.x).toBeLessThan(daemonBox.x);
    expect(btnBox.width).toBe(26);
    expect(btnBox.height).toBe(26);
  }
  expect(app.accessibility("id:topbar-update-btn")?.value).toBe("available");

  // Hover tooltip displays currentCommit → latestCommit: latestSubject
  await app.hover("id:topbar-update-btn");
  await app.wait(320);
  expect(joined()).toContain("6369628 → a1b2c3d: feat: portable auto-update");

  // 3. Clicking opens dual-mode popover menu with version summary + 立即升级 / 闲时升级
  await app.press("id:topbar-update-btn");
  expect(app.layout("id:topbar-update-menu")).not.toBeNull();
  expect(app.layout("id:topbar-update-menu-summary")).not.toBeNull();
  expect(joined()).toContain("6369628 → a1b2c3d");
  expect(joined()).toContain("立即升级");
  expect(joined()).toContain("闲时升级");

  // 4. Selecting 立即升级 closes menu, sends mode: "immediate", and switches button to updating spinner
  await app.press("id:topbar-update-immediate");
  expect(app.layout("id:topbar-update-menu")).toBeNull();
  const rpc = lastRpc(app, "system.triggerUpdate");
  expect(rpc).toBeTruthy();
  expect((rpc?.params as { mode?: string } | undefined)?.mode).toBe("immediate");
  expect(app.layout("id:topbar-update-spinner")).not.toBeNull();
  expect(app.accessibility("id:topbar-update-btn")?.value).toBe("updating");
});
