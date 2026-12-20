import { expect, open, test } from "nsh/test";
import { discoverLocalDaemon, isAnnaDevMode } from "../client/annaClient";
import type { ChatMessage } from "../client/types";
import { BOOT_FADE_DURATION_MS, BOOT_LOGO_GLYPHS } from "./BootSplash";
import { detectDispatchKind, formatMessageHeaderDisplay } from "./ChatView";
import { DEV_BADGE_BG, DEV_BADGE_FG } from "./DevModeBadge";
import {
  formatSubAgentModelMeta,
  resolveAnnaSpinnerBrandColor,
  resolveSubAgentCardStatus,
} from "./LeftSidebar";

test("V2 LeftSidebar clean project/sub-agent cards (no checklist/pulse/focus-bar), restored RightPane Briefing & unified Memory scope switcher", async () => {
  expect(resolveAnnaSpinnerBrandColor("dark")).toBe("#ECEFF4");
  expect(resolveAnnaSpinnerBrandColor("light")).toBe("#2E3440");

  // Status badge classification across all states
  expect(resolveSubAgentCardStatus({ status: "running", merged: false, verifyPassed: null }, true)).toBe("running");
  expect(resolveSubAgentCardStatus({ status: "review", merged: false, verifyPassed: true }, false)).toBe("review");
  expect(resolveSubAgentCardStatus({ status: "waiting", merged: false, verifyPassed: false }, false)).toBe("error");
  expect(resolveSubAgentCardStatus({ status: "waiting", merged: false, verifyPassed: false, isolationMode: "direct" }, false)).toBe("waiting");
  expect(resolveSubAgentCardStatus({ status: "review", merged: false, verifyPassed: false, isolationMode: "direct" }, false)).toBe("review");
  expect(resolveSubAgentCardStatus({ status: "failed", merged: false, verifyPassed: false, isolationMode: "direct" }, false)).toBe("error");
  expect(resolveSubAgentCardStatus({ status: "waiting", merged: false, verifyPassed: null }, false)).toBe("waiting");
  expect(resolveSubAgentCardStatus({ status: "queued", merged: false, verifyPassed: null }, false)).toBe("queued");
  expect(resolveSubAgentCardStatus({ status: "ok", merged: true, verifyPassed: true }, false)).toBe("done");

  // Concise single-line model + uppercase thinking metadata formatter (no middle dot, no context)
  expect(
    formatSubAgentModelMeta({ modelId: "gemini-4-neon", thinking: "high", cli: "Antigravity" }),
  ).toBe("gemini-4-neon HIGH");
  expect(
    formatSubAgentModelMeta(
      { modelId: "gemini-4-neon", thinking: "high", cli: "Antigravity" },
      "Gemini 4 Neon",
    ),
  ).toBe("Gemini 4 Neon HIGH");
  expect(
    formatSubAgentModelMeta({ modelId: "claude-opus-4.6", thinking: "off", cli: "Claude Code" }),
  ).toBe("claude-opus-4.6 OFF");

  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // 1. Streamlined pinned ANNA master card: "TALK TO ME." subtitle, NO "就绪", NO gear, borderless transparent '+'
  expect(app.layout("id:sidebar-card-anna")).not.toBeNull();
  expect(app.layout("id:sidebar-anna-subtitle")).not.toBeNull();
  expect(app.texts()).toContain("TALK TO ME.");
  expect(app.layout("id:sidebar-anna-settings-btn")).toBeNull();
  expect(app.layout("id:sidebar-new-project")).not.toBeNull();
  const addProjStyle = app.viewStyle("id:sidebar-new-project");
  expect(
    addProjStyle?.backgroundColor === undefined ||
      addProjStyle?.backgroundColor === null ||
      addProjStyle?.backgroundColor === "transparent",
  ).toBe(true);
  expect(app.texts()).not.toContain("就绪");
  expect(app.texts()).not.toContain("BOTS");
  expect(app.texts()).not.toContain("施工树");
  expect(app.layout("id:sidebar-card-bots")).toBeNull();
  expect(app.layout("id:sidebar-execution-tree")).toBeNull();

  // 2. Focus filter bar & LeftSidebar pulse bar & sub-agent checklists are completely removed
  expect(app.layout("id:anna-focus-filter-bar")).toBeNull();
  expect(app.layout("id:stage-focus-project-chip")).toBeNull();
  expect(app.layout("id:sidebar-briefing-pulse")).toBeNull();
  expect(app.layout("id:sidebar-agent-todos-toggle-d-1")).toBeNull();
  expect(app.layout("id:sidebar-agent-todos-d-1")).toBeNull();

  // 3. RightPane Briefing is restored & open by default; sole Briefing toggle lives on LeftSidebar ANNA card
  expect(app.layout("id:topbar-briefing-btn")).toBeNull();
  expect(app.layout("id:stage-tab-briefing")).toBeNull();
  expect(app.layout("id:sidebar-anna-briefing-toggle")).not.toBeNull();
  expect(app.layout("id:right-close-view-btn")).toBeNull();
  expect(app.layout("id:topbar-memory-btn")).toBeNull();
  expect(app.layout("id:right-pane-inner")).not.toBeNull();
  expect(app.layout("id:right-overview-pane")).not.toBeNull();
  // Toggling LeftSidebar ANNA card Briefing button collapses and re-opens RightPane cleanly
  await app.press("id:sidebar-anna-briefing-toggle");
  await app.wait(260);
  expect(app.layout("id:right-pane-inner")).toBeNull();
  await app.press("id:sidebar-anna-briefing-toggle");
  await app.wait(260);
  expect(app.layout("id:right-overview-pane")).not.toBeNull();

  // 4. Per-project cards (no '@' button; idle Daily-Brief starts collapsed) + clean 2-row sub-agent cards
  expect(app.layout("id:sidebar-pending-decisions-pill")).not.toBeNull();
  expect(app.layout("id:sidebar-project-group-proj-app-core")).not.toBeNull();
  expect(app.layout("id:sidebar-project-header-proj-app-core")).toBeNull();
  expect(app.layout("id:sidebar-project-body-proj-app-core")).not.toBeNull();
  expect(app.layout("id:sidebar-project-group-proj-daily-brief")).not.toBeNull();
  expect(app.layout("id:sidebar-project-body-proj-daily-brief")).toBeNull();
  await app.press("id:sidebar-project-collapse-proj-daily-brief");
  expect(app.layout("id:sidebar-project-body-proj-daily-brief")).not.toBeNull();

  // Sub-agent cards: running-only AnnaSpinner, CLI Logo + model·thinking row, status pill, NO +/- diff stats
  expect(app.layout("id:subagent-spinner-r-1")).not.toBeNull();
  expect(app.layout("id:subagent-spinner-d-1")).toBeNull();
  expect(app.layout("id:subagent-d-1")).not.toBeNull();
  expect(app.layout("id:sidebar-agent-status-d-1")).not.toBeNull();
  expect(app.layout("id:sidebar-agent-model-row-d-1")).not.toBeNull();
  expect(app.layout("id:sidebar-agent-model-meta-d-1")).not.toBeNull();
  expect(app.texts()).toContain("Gemini 4 Neon HIGH");

  // Clicking sub-agent card slides in sub-agent breadcrumb; clicking ← ANNA slides it back out and returns to global ANNA
  await app.press("id:subagent-d-1");
  expect(app.layout("id:stage-v2-breadcrumb")).not.toBeNull();
  await app.press("id:stage-breadcrumb-back-anna");
  await app.waitUntil(() => app.layout("id:stage-v2-breadcrumb") === null);
  expect(app.layout("id:stage-v2-breadcrumb")).toBeNull();

  // 5. Unified Memory Tab: top scope switcher manages Global Memory & all Projects in one place
  await app.press("id:stage-tab-memory");
  expect(app.layout("id:memory-view-root")).not.toBeNull();
  expect(app.layout("id:memory-scope-switcher")).not.toBeNull();
  expect(app.layout("id:memory-scope-global")).not.toBeNull();
  expect(app.layout("id:memory-scope-proj-proj-app-core")).not.toBeNull();
  await app.press("id:memory-scope-proj-proj-app-core");
  expect(app.texts().join("\n")).toContain("App-Core");
  await app.press("id:memory-scope-global");
  expect(app.texts().join("\n")).toContain("全局");
  await app.press("id:stage-tab-chat");

  // 6. Bottom Recent / Archived drawer removed from LeftSidebar (unified into BriefingBoard) above Quota Bar
  expect(app.layout("id:sidebar-delivered-today-drawer")).toBeNull();
  expect(app.layout("id:sidebar-quota-bar")).not.toBeNull();

  // 7. Clicking '+' button on ANNA card opens the add menu (New Project + New Group); choosing New Project opens the simplified modal
  await app.press("id:sidebar-new-project");
  expect(app.layout("id:sidebar-add-menu")).not.toBeNull();
  expect(app.layout("id:sidebar-add-menu-new-project")).not.toBeNull();
  expect(app.layout("id:sidebar-add-menu-new-group")).not.toBeNull();
  await app.press("id:sidebar-add-menu-new-project");
  expect(app.layout("id:modal-new-project-card")).not.toBeNull();
  const modalTexts = app.texts().join("\n");
  expect(modalTexts).toContain("新建项目");
  expect(modalTexts).not.toContain("从零创建");
  expect(modalTexts).not.toContain("PR 审查员");
  expect(modalTexts).not.toContain("选择项目类型");
  expect(app.layout("id:new-bot-template-blank")).toBeNull();
  expect(app.layout("id:new-bot-kind-dev")).toBeNull();
  expect(app.layout("id:new-bot-kind-ops")).toBeNull();
  expect(app.layout("id:new-bot-kind-daily")).toBeNull();
  // Project mode switcher (Code Dev with Git vs Daily Non-Code without Git)
  expect(app.layout("id:new-proj-mode-dev")).not.toBeNull();
  expect(app.layout("id:new-proj-mode-daily")).not.toBeNull();
  await app.press("id:new-proj-mode-daily");
  await app.press("id:new-proj-mode-dev");
  // Default model picker is collapsed by default and expands on click
  expect(app.layout("id:new-proj-model-toggle")).not.toBeNull();
  expect(app.layout("id:new-proj-model-summary")).not.toBeNull();
  expect(app.layout("id:new-proj-model-picker-panel")).toBeNull();
  await app.press("id:new-proj-model-toggle");
  expect(app.layout("id:new-proj-model-picker-panel")).not.toBeNull();
  await app.press("id:new-proj-model-toggle");
  expect(app.layout("id:new-proj-model-picker-panel")).toBeNull();
  // Selecting a directory when name is empty auto-fills the project name from the folder basename and enables submit
  await app.press("id:new-proj-browse-btn");
  expect(app.layout("id:new-proj-dir-browser")).not.toBeNull();
  await app.press("id:new-proj-dir-select-btn");
  expect(app.layout("id:new-proj-dir-browser")).toBeNull();
  await app.press("id:new-proj-confirm-btn");
  expect(app.layout("id:modal-new-project-card")).toBeNull();
  expect(app.texts().join("\n")).toContain("VibeCoding");
  // Re-open modal via ANNA '+' add menu to verify cancel button also closes cleanly
  await app.press("id:sidebar-new-project");
  await app.press("id:sidebar-add-menu-new-project");
  expect(app.layout("id:modal-new-project-card")).not.toBeNull();
  expect(app.layout("id:new-proj-model-picker-panel")).toBeNull();
  await app.press("id:modal-new-proj-cancel");
  expect(app.layout("id:modal-new-project-card")).toBeNull();
});

test("V2 Sub-agent drill-down keeps ANNA horizontal wordmark pixel-locked as fixed breadcrumb anchor & returns cleanly on click", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // Zero focus filter bar in ANNA global view
  expect(app.layout("id:anna-focus-filter-bar")).toBeNull();
  expect(app.layout("id:stage-focus-project-chip")).toBeNull();

  // In ANNA global view, top-center wordmark & breadcrumb stay hidden (no duplication with top-left ANNA master card)
  expect(app.layout("id:stage-anna-wordmark")).toBeNull();
  expect(app.layout("id:stage-v2-breadcrumb")).toBeNull();

  // Clicking a sub-agent card smoothly slides in the ANNA anchor + `/ ● Project / Agent` breadcrumb
  await app.press("id:sidebar-project-standby-toggle-proj-app-core");
  expect(app.layout("id:subagent-w-1")).not.toBeNull();
  await app.press("id:subagent-w-1");
  await app.wait(260);
  const logoInAgent = app.layout("id:stage-anna-wordmark")!;
  const breadcrumbInAgent = app.layout("id:stage-v2-breadcrumb")!;
  expect(logoInAgent).not.toBeNull();
  expect(breadcrumbInAgent).not.toBeNull();
  expect(app.layout("id:stage-breadcrumb-back-anna")).not.toBeNull();
  expect(breadcrumbInAgent.x).toBeGreaterThan(logoInAgent.x + logoInAgent.width);

  // One-click return via the ANNA wordmark anchor smoothly slides out & unmounts the breadcrumb
  await app.press("id:stage-breadcrumb-back-anna");
  await app.waitUntil(() => app.layout("id:stage-v2-breadcrumb") === null);
  expect(app.layout("id:stage-v2-breadcrumb")).toBeNull();
  expect(app.layout("id:stage-anna-wordmark")).toBeNull();
});

test("V2 CollapsibleDispatchCard classification for initial spawn & auto-wake messages", () => {
  const baseTime = 1700000000000;
  const msgs: ChatMessage[] = [
    {
      id: "m1",
      seqId: 10,
      kind: "captain",
      sender: "ANNA",
      subtag: "初次派单",
      time: "10:00",
      text: "**Task A**\n\nImplement feature",
      projectId: "p1",
      createdAt: baseTime,
      correlationId: "corr-1",
    },
    {
      id: "m3",
      seqId: 12,
      kind: "system",
      sender: "SYSTEM",
      subtag: "auto-wake",
      time: "10:01",
      text: "[ANNA SubAgent Auto-Wake] W1 done",
      projectId: "p1",
      createdAt: baseTime + 5000,
    },
  ];

  expect(detectDispatchKind(msgs[0]!)).toBe("initial_spawn");
  expect(detectDispatchKind(msgs[1]!)).toBe("subagent_autowake");
});

test("V2 DEV Mode Badge tokens (#F5C518 / #111111) & discoverLocalDaemon strict no-fallback guard", async () => {
  expect(DEV_BADGE_BG).toBe("#F5C518");
  expect(DEV_BADGE_FG).toBe("#111111");

  // Security guard: when ANNA_HOME points at a non-existent dir or ANNA_DEV_MODE=1,
  // discoverLocalDaemon MUST return null and NEVER fall back to ~/.anna/daemon.json
  const foundDev = await discoverLocalDaemon({
    envHome: "C:/nonexistent-anna-dev-sandbox-dir-999999",
    devMode: true,
  });
  expect(foundDev).toBeNull();

  const foundExplicit = await discoverLocalDaemon({
    envHome: "C:/nonexistent-anna-explicit-home-999999",
    devMode: false,
  });
  expect(foundExplicit).toBeNull();

  // Direct Explorer / Taskbar-pin launch without parent env vars: infer DEV mode & ANNA_HOME from process.dataDir
  expect(isAnnaDevMode({ dataDir: "C:\\Users\\demo\\.anna-dev\\ui-data" })).toBe(true);
  expect(isAnnaDevMode({ dataDir: "C:\\Users\\demo\\io.anna.desktop.dev\\ui-data" })).toBe(true);
  const foundViaDataDir = await discoverLocalDaemon({
    dataDir: "C:\\nonexistent-user-999\\.anna-dev\\ui-data",
  });
  expect(foundViaDataDir).toBeNull();
});

test("V2 BootSplash renders 4 vector Λ N И Λ spin-in glyphs, DEV badge in devMode, progress bar & offline Retry/Enter fallback", async () => {
  // Static geometry & transition assertions (aligned with unified 5-stage BootSplash)
  expect(BOOT_LOGO_GLYPHS.map((g) => g.glyph)).toEqual(["Λ", "N", "И", "Λ"]);
  expect(BOOT_FADE_DURATION_MS).toBeGreaterThan(0);

  const app = await open("./BootSplash.fixture.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.waitUntil(() => app.layout("id:boot-splash-root") !== null);
  expect(app.layout("id:boot-logo-row")).not.toBeNull();
  expect(app.layout("id:boot-progress-fill")).not.toBeNull();
  // Normal mode hides DEV badge; DEV mode displays high-contrast #F5C518 DEV pill
  expect(app.layout("id:boot-splash-dev-badge")).toBeNull();
  await app.host.send("boot.setDevMode", true);
  expect(app.layout("id:boot-splash-dev-badge")).not.toBeNull();
  expect(app.texts()).toContain("DEV");

  // Offline fallback buttons appear and "Enter Directly" dismisses BootSplash cleanly
  await app.waitUntil(() => app.layout("id:boot-enter-now-btn") !== null);
  expect(app.layout("id:boot-retry-btn")).not.toBeNull();
  await app.press("id:boot-enter-now-btn");
  await app.waitUntil(() => app.layout("id:boot-splash-root") === null);
});

test("System & decision chat messages always normalize header sender to SYSTEM prefix (never masquerading as ANNA)", () => {
  // Legacy persisted project decision card in ANNA channel (e.g. Git 初始化)
  expect(
    formatMessageHeaderDisplay({
      kind: "decision",
      sender: "ANNA · 个人写作",
      subtag: "Git 初始化",
    }),
  ).toEqual({
    sender: "SYSTEM · 个人写作",
    metaText: "Git 初始化",
  });

  // New backend-emitted project decision card
  expect(
    formatMessageHeaderDisplay({
      kind: "decision",
      sender: "SYSTEM · 个人写作",
      subtag: "Git 初始化",
    }),
  ).toEqual({
    sender: "SYSTEM · 个人写作",
    metaText: "Git 初始化",
  });

  // Mixed-case or non-prefixed system notifications
  expect(
    formatMessageHeaderDisplay({
      kind: "system",
      sender: "System",
      subtag: "启动失败",
    }),
  ).toEqual({
    sender: "SYSTEM",
    metaText: "启动失败",
  });
  expect(
    formatMessageHeaderDisplay({
      kind: "system",
      sender: "Lifecycle Guard",
      subtag: "idle_ttl_preserved",
    }),
  ).toEqual({
    sender: "SYSTEM · Lifecycle Guard",
    metaText: "idle_ttl_preserved",
  });
});
