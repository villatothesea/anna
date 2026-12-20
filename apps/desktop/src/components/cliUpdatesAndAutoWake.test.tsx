import { expect, open, test } from "nsh/test";
import {
  classifyCrossSessionMessage,
  createTimelineFollowController,
  formatAutoWakeCompactSummary,
} from "./ChatView";

const RPC_HOST = {
  host: {
    handlers: {
      "anna.rpc": () => ({ ok: true }),
    },
  },
};

function postedRpcs(app: { host: { posts: () => Array<{ name: string; data: unknown }> } }) {
  return app.host
    .posts()
    .filter((p) => p.name === "anna.rpc")
    .map((p) => p.data as { method: string; params: Record<string, unknown> });
}

test("Settings → Providers & TopBar: local CLI update badges, check/idle-update RPCs, error display, and gear dot", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // Before any CLI update arrives, TopBar settings gear has NO update dot
  expect(app.layout("id:topbar-settings-cli-update-dot")).toBeNull();

  // Open Settings → Providers; all provider cards remain collapsed by default
  await app.press("id:topbar-settings-btn");
  expect(app.layout("id:settings-check-cli-updates")).not.toBeNull();
  expect(app.layout("id:provider-card-claude")).not.toBeNull();
  expect(app.layout("id:provider-card-body-claude")).toBeNull();
  expect(app.layout("id:provider-card-body-codex")).toBeNull();
  expect(app.layout("id:provider-card-body-antigravity")).toBeNull();
  expect(app.layout("id:provider-card-body-opencode")).toBeNull();

  // Clicking top-bar "检查更新" button sends cli.checkUpdates({ force: true })
  await app.press("id:settings-check-cli-updates");
  expect(
    postedRpcs(app).some((r) => r.method === "cli.checkUpdates" && r.params?.force === true),
  ).toBe(true);

  // Feed live cli.updatesChanged event covering all 4 badge states
  const now = Date.now();
  await app.host.send("anna.event", {
    seqId: 0,
    transient: true,
    ts: now,
    type: "cli.updatesChanged",
    payload: {
      updates: [
        {
          cli: "claude",
          installedVersion: "1.0.10",
          latestVersion: "1.0.25",
          updateAvailable: true,
          updateCommand: "npm install -g @anthropic-ai/claude-code@latest",
          status: "idle",
          checkedAt: now,
          error: null,
        },
        {
          cli: "codex",
          installedVersion: "0.10.0",
          latestVersion: "0.11.0",
          updateAvailable: true,
          updateCommand: "npm install -g @openai/codex@latest",
          status: "queued_idle",
          checkedAt: now,
          error: null,
        },
        {
          cli: "opencode",
          installedVersion: "0.5.0",
          latestVersion: "0.6.0",
          updateAvailable: true,
          updateCommand: "npm install -g opencode-ai@latest",
          status: "updating",
          checkedAt: now,
          error: null,
        },
        {
          cli: "antigravity",
          installedVersion: "2.0.0",
          latestVersion: "2.0.0",
          updateAvailable: false,
          updateCommand: "agy update",
          status: "updated",
          checkedAt: now,
          error: null,
        },
      ],
    },
  });

  // C-145: Global Settings gear entry NEVER renders an update dot; dot lives strictly on the Providers tab label
  expect(app.layout("id:topbar-settings-cli-update-dot")).toBeNull();
  expect(app.layout("id:settings-tab-update-dot-providers")).not.toBeNull();

  // All 4 provider cards remain collapsed:
  // - updateAvailable (idle) shows compact breathing green arrow (`provider-update-arrow-*`), NOT the long blue version bar
  // - queued_idle / updating / updated keep compact single-line status pills (`provider-update-badge-*`)
  expect(app.layout("id:provider-card-body-claude")).toBeNull();
  expect(app.layout("id:provider-update-arrow-claude")).not.toBeNull();
  expect(app.layout("id:provider-update-badge-claude")).toBeNull();
  expect(app.layout("id:provider-update-badge-codex")).not.toBeNull();
  expect(app.layout("id:provider-update-badge-opencode")).not.toBeNull();
  expect(app.layout("id:provider-update-badge-antigravity")).not.toBeNull();

  // Single-line header check: no tier tags ("主力"/"可选") in collapsed cards and compact single-row height
  const zhCollapsedTexts = app.texts().join("\n");
  expect(zhCollapsedTexts).not.toContain("可更新 v1.0.10 → v1.0.25");
  expect(zhCollapsedTexts).not.toContain("主力");
  expect(zhCollapsedTexts).not.toContain("可选");
  expect(zhCollapsedTexts).toContain("待闲时自动更新");
  expect(zhCollapsedTexts).toContain("后台更新中…");
  expect(zhCollapsedTexts).toContain("已更新");
  for (const id of ["claude", "antigravity", "codex", "opencode"]) {
    const hdr = app.layout(`id:provider-card-header-${id}`);
    expect(hdr).not.toBeNull();
    if (hdr) {
      expect(hdr.height).toBeLessThanOrEqual(34);
    }
  }

  // Clicking the breathing green update arrow triggers cli.update({ cli: "claude" }) without expanding the card
  const beforeBadgeClicks = postedRpcs(app).filter(
    (r) => r.method === "cli.update" && r.params?.cli === "claude",
  ).length;
  await app.press("id:provider-update-arrow-claude");
  const afterBadgeClicks = postedRpcs(app).filter(
    (r) => r.method === "cli.update" && r.params?.cli === "claude",
  ).length;
  expect(afterBadgeClicks).toBe(beforeBadgeClicks + 1);
  expect(app.layout("id:provider-card-body-claude")).toBeNull();

  // Expand Claude card -> blue version update bar + transparent updateCommand + "闲时更新" button inside card
  await app.press("id:provider-card-toggle-claude");
  expect(app.layout("id:provider-card-body-claude")).not.toBeNull();
  expect(app.layout("id:provider-update-box-claude")).not.toBeNull();
  expect(app.layout("id:provider-update-badge-claude")).not.toBeNull();
  expect(app.layout("id:provider-update-cmd-claude")).not.toBeNull();
  const zhExpandedTexts = app.texts().join("\n");
  expect(zhExpandedTexts).toContain("可更新 v1.0.10 → v1.0.25");
  expect(zhExpandedTexts).toContain("npm install -g @anthropic-ai/claude-code@latest");

  // Pressing the expanded blue version update bar triggers cli.update({ cli: "claude" })
  await app.press("id:provider-update-badge-claude");
  const afterBannerClicks = postedRpcs(app).filter(
    (r) => r.method === "cli.update" && r.params?.cli === "claude",
  ).length;
  expect(afterBannerClicks).toBe(afterBadgeClicks + 1);

  // Pressing in-card "闲时更新" button also triggers cli.update({ cli: "claude" })
  await app.press("id:provider-idle-update-btn-claude");
  const afterCardClicks = postedRpcs(app).filter(
    (r) => r.method === "cli.update" && r.params?.cli === "claude",
  ).length;
  expect(afterCardClicks).toBe(afterBannerClicks + 1);

  // Error feedback is transparently rendered inside the expanded card
  await app.host.send("anna.event", {
    seqId: 0,
    transient: true,
    ts: now + 50,
    type: "cli.updatesChanged",
    payload: {
      updates: [
        {
          cli: "claude",
          installedVersion: "1.0.10",
          latestVersion: "1.0.25",
          updateAvailable: true,
          updateCommand: "npm install -g @anthropic-ai/claude-code@latest",
          status: "error",
          checkedAt: now + 50,
          error: "Exit 1: EACCES permission denied",
        },
      ],
    },
  });
  expect(app.layout("id:provider-update-error-claude")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("Exit 1: EACCES permission denied");

  // Once all CLIs finish updating, TopBar dot disappears and Claude version syncs to v1.0.25
  await app.host.send("anna.event", {
    seqId: 0,
    transient: true,
    ts: now + 100,
    type: "cli.updatesChanged",
    payload: {
      updates: [
        {
          cli: "claude",
          installedVersion: "1.0.25",
          latestVersion: "1.0.25",
          updateAvailable: false,
          updateCommand: "npm install -g @anthropic-ai/claude-code@latest",
          status: "updated",
          checkedAt: now + 100,
          error: null,
        },
        {
          cli: "codex",
          installedVersion: "0.11.0",
          latestVersion: "0.11.0",
          updateAvailable: false,
          updateCommand: "npm install -g @openai/codex@latest",
          status: "updated",
          checkedAt: now + 100,
          error: null,
        },
        {
          cli: "opencode",
          installedVersion: "0.6.0",
          latestVersion: "0.6.0",
          updateAvailable: false,
          updateCommand: "npm install -g opencode-ai@latest",
          status: "updated",
          checkedAt: now + 100,
          error: null,
        },
      ],
    },
  });
  expect(app.layout("id:topbar-settings-cli-update-dot")).toBeNull();
  expect(app.texts().join("\n")).toContain("v1.0.25");
});

test("Settings → Providers & TopBar: disabled CLIs never prompt updates; Ignore this version suppresses arrow & gear dot and recovers on newer version", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  await app.press("id:topbar-settings-btn");
  const now = Date.now();
  await app.host.send("anna.event", {
    seqId: 0,
    transient: true,
    ts: now,
    type: "cli.updatesChanged",
    payload: {
      updates: [
        {
          cli: "claude",
          installedVersion: "1.0.10",
          latestVersion: "1.0.25",
          updateAvailable: true,
          updateCommand: "npm install -g @anthropic-ai/claude-code@latest",
          status: "idle",
          checkedAt: now,
          error: null,
        },
      ],
    },
  });

  // Enabled Claude with update -> arrow + Providers tab dot both visible (global Settings gear stays clean)
  expect(app.layout("id:provider-update-arrow-claude")).not.toBeNull();
  expect(app.layout("id:topbar-settings-cli-update-dot")).toBeNull();
  expect(app.layout("id:settings-tab-update-dot-providers")).not.toBeNull();

  // 1. Disable Claude -> arrow, expanded update box/buttons, and Providers tab dot ALL disappear
  await app.press("id:provider-toggle-claude-off");
  expect(app.layout("id:provider-update-arrow-claude")).toBeNull();
  expect(app.layout("id:topbar-settings-cli-update-dot")).toBeNull();
  expect(app.layout("id:settings-tab-update-dot-providers")).toBeNull();
  await app.press("id:provider-card-toggle-claude");
  expect(app.layout("id:provider-card-body-claude")).not.toBeNull();
  expect(app.layout("id:provider-update-box-claude")).toBeNull();
  expect(app.layout("id:provider-idle-update-btn-claude")).toBeNull();
  expect(app.layout("id:provider-update-badge-claude")).toBeNull();

  // 2. Re-enable Claude -> arrow, update box & ignore button, and Providers tab dot reappear
  await app.press("id:provider-toggle-claude-on");
  expect(app.layout("id:provider-update-arrow-claude")).not.toBeNull();
  expect(app.layout("id:topbar-settings-cli-update-dot")).toBeNull();
  expect(app.layout("id:settings-tab-update-dot-providers")).not.toBeNull();
  expect(app.layout("id:provider-ignore-update-btn-claude")).not.toBeNull();

  // 3. Click "忽略此版本" -> persists ignoredCliUpdateVersions, hides arrow & tab dot, shows restore button
  await app.press("id:provider-ignore-update-btn-claude");
  expect(
    postedRpcs(app).some(
      (r) =>
        r.method === "settings.update" &&
        (r.params?.ignoredCliUpdateVersions as Record<string, unknown> | undefined)?.claude === "1.0.25",
    ),
  ).toBe(true);
  expect(app.layout("id:provider-update-arrow-claude")).toBeNull();
  expect(app.layout("id:provider-update-badge-claude")).toBeNull();
  expect(app.layout("id:topbar-settings-cli-update-dot")).toBeNull();
  expect(app.layout("id:settings-tab-update-dot-providers")).toBeNull();
  expect(app.layout("id:provider-unignore-update-btn-claude")).not.toBeNull();
  expect(app.texts().join("\n")).toContain("已忽略 v1.0.25");

  // 4. Click "恢复提示" -> clears ignore and restores arrow & Providers tab dot
  await app.press("id:provider-unignore-update-btn-claude");
  expect(
    postedRpcs(app).some(
      (r) =>
        r.method === "settings.update" &&
        (r.params?.ignoredCliUpdateVersions as Record<string, unknown> | undefined)?.claude === null,
    ),
  ).toBe(true);
  expect(app.layout("id:provider-update-arrow-claude")).not.toBeNull();
  expect(app.layout("id:topbar-settings-cli-update-dot")).toBeNull();
  expect(app.layout("id:settings-tab-update-dot-providers")).not.toBeNull();

  // 5. Ignore v1.0.25 again, then upstream releases newer v1.0.26 -> automatically recovers notice
  await app.press("id:provider-ignore-update-btn-claude");
  expect(app.layout("id:settings-tab-update-dot-providers")).toBeNull();
  await app.host.send("anna.event", {
    seqId: 0,
    transient: true,
    ts: now + 200,
    type: "cli.updatesChanged",
    payload: {
      updates: [
        {
          cli: "claude",
          installedVersion: "1.0.10",
          latestVersion: "1.0.26",
          updateAvailable: true,
          updateCommand: "npm install -g @anthropic-ai/claude-code@latest",
          status: "idle",
          checkedAt: now + 200,
          error: null,
        },
      ],
    },
  });
  expect(app.layout("id:provider-update-arrow-claude")).not.toBeNull();
  expect(app.layout("id:topbar-settings-cli-update-dot")).toBeNull();
  expect(app.layout("id:settings-tab-update-dot-providers")).not.toBeNull();
});

test("SYSTEM auto-wake: ultra-compact single-line strip (~28-32px) that expands via Collapsible into MarkdownMessage", async () => {
  // 1. Pure compact summary formatting across handoff / review / failed (zh & en)
  expect(
    formatAutoWakeCompactSummary(
      "[ANNA SubAgent Auto-Wake] 子代理 ARCH-V2-CARBON（架构师）已提交交接 (anna_submit_handoff)\n- 状态：review | Diff：+120 / -18",
      "zh",
    ),
  ).toBe("ARCH-V2-CARBON 已提交交接");
  expect(
    formatAutoWakeCompactSummary(
      "[ANNA SubAgent Auto-Wake] 子代理 ARCH-V2-CARBON（架构师）已提交交接 (anna_submit_handoff)\n- 状态：review",
      "en",
    ),
  ).toBe("ARCH-V2-CARBON submitted handoff");
  expect(
    formatAutoWakeCompactSummary(
      "[ANNA SubAgent Auto-Wake] 子代理 FE-WORKER（前端）本轮执行结束并进入待验收 (review)",
      "zh",
    ),
  ).toBe("FE-WORKER 进入待验收");
  expect(
    formatAutoWakeCompactSummary(
      "[ANNA SubAgent Auto-Wake] 子代理 BE-WORKER（后端）执行异常失败 (failed)",
      "zh",
    ),
  ).toBe("BE-WORKER 执行失败");

  // Existing classifier contract stays intact
  const classified = classifyCrossSessionMessage({
    kind: "system",
    sender: "SYSTEM",
    subtag: "auto-wake",
    routedFrom: "subagent_autowake",
    text: "[ANNA SubAgent Auto-Wake] 子代理 ARCH-V2-CARBON（架构师）已提交交接 (anna_submit_handoff)\n- 状态：review",
  });
  expect(classified?.kind).toBe("subagent_autowake");

  // 2. Live UI height & Collapsible expand/collapse test with a long multi-paragraph handoff
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  const longHandoff = [
    "[ANNA SubAgent Auto-Wake] 子代理 ARCH-V2-CARBON（架构师）已提交交接 (anna_submit_handoff)",
    "- 状态：review | 分支：wt/arch-v2-carbon | Diff：+412 / -64 | 验证：通过 (true)",
    "- 交接摘要：",
    "## 核心架构重构摘要",
    "1. **零阻塞事件总线**：完成异步通道拆解",
    "2. **状态持久化**：补齐增量回放与断点恢复",
    "3. **全量单测**：42/42 用例全部通过",
    "请验收该子代理的改动与测试结果，决定是否合入主分支、续派返工或向用户汇报。",
  ].join("\n");

  await app.host.send("anna.event", {
    seqId: 9901,
    transient: false,
    ts: Date.now(),
    type: "chat.message",
    payload: {
      message: {
        id: "msg-autowake-compact-1",
        channel: "anna",
        projectId: null,
        senderKind: "system",
        senderName: "SYSTEM",
        subtag: "auto-wake",
        contentMd: longHandoff,
        createdAt: Date.now(),
        meta: { routedFrom: "subagent_autowake" },
      },
    },
  });

  const collapsedBox = app.layout("id:cross-session-bubble-msg-autowake-compact-1");
  expect(collapsedBox).not.toBeNull();
  // Ultra-compact single-line height (~28-32px, never sprawling across the viewport)
  expect(collapsedBox!.height).toBeGreaterThanOrEqual(24);
  expect(collapsedBox!.height).toBeLessThanOrEqual(34);
  expect(app.accessibility("id:cross-session-toggle-msg-autowake-compact-1")?.expanded).toBe(false);
  expect(app.layout("id:cross-session-body-msg-autowake-compact-1")).toBeNull();

  const collapsedTexts = app.texts().join("\n");
  expect(collapsedTexts).toContain("↳");
  expect(collapsedTexts).toContain("ARCH-V2-CARBON 已提交交接");
  expect(collapsedTexts).toContain("展开原文");
  expect(collapsedTexts).not.toContain("核心架构重构摘要");

  // Click to expand full MarkdownMessage smoothly inside Collapsible (must expand in-place without upward scroll)
  const toggleBeforeExpand = app.layout("id:cross-session-toggle-msg-autowake-compact-1");
  expect(toggleBeforeExpand).not.toBeNull();
  await app.press("id:cross-session-toggle-msg-autowake-compact-1");
  expect(app.accessibility("id:cross-session-toggle-msg-autowake-compact-1")?.expanded).toBe(true);
  expect(app.layout("id:cross-session-body-msg-autowake-compact-1")).not.toBeNull();
  expect(app.layout("id:chat-msg-md-msg-autowake-compact-1")).not.toBeNull();
  const toggleAfterExpand = app.layout("id:cross-session-toggle-msg-autowake-compact-1");
  expect(toggleAfterExpand).not.toBeNull();
  expect(Math.abs(toggleAfterExpand!.y - toggleBeforeExpand!.y)).toBeLessThanOrEqual(2);
  const expandedBox = app.layout("id:cross-session-bubble-msg-autowake-compact-1");
  expect(expandedBox!.height).toBeGreaterThan(80);
  const expandedTexts = app.texts().join("\n");
  expect(expandedTexts).toContain("收起原文");
  expect(expandedTexts).toContain("核心架构重构摘要");
  expect(expandedTexts).toContain("零阻塞事件总线");

  // Click again to collapse back to compact 1-line strip
  await app.press("id:cross-session-toggle-msg-autowake-compact-1");
  expect(app.accessibility("id:cross-session-toggle-msg-autowake-compact-1")?.expanded).toBe(false);
  expect(app.layout("id:cross-session-body-msg-autowake-compact-1")).toBeNull();
  const recollapsedBox = app.layout("id:cross-session-bubble-msg-autowake-compact-1");
  expect(recollapsedBox!.height).toBeLessThanOrEqual(34);
});

test("Background Auto-Wake messages are hidden by default, keep escalated replies & decisions visible, and reveal when showProcessInChat=true", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // Ensure showProcessInChat is OFF
  await app.host.send("anna.event", {
    seqId: 91010,
    transient: false,
    ts: Date.now(),
    type: "settings.updated",
    payload: { settings: { showProcessInChat: false } },
  });

  // 1. Silent background Auto-Wake system notice + routine ANNA reply
  await app.host.send("anna.event", {
    seqId: 91011,
    transient: false,
    ts: Date.now(),
    type: "chat.message",
    payload: {
      message: {
        id: "msg-bg-autowake-sys",
        channel: "anna",
        projectId: null,
        senderKind: "system",
        senderName: "SYSTEM",
        subtag: "auto-wake",
        contentMd: "[ANNA SubAgent Auto-Wake] BE-WORKER 已提交交接",
        createdAt: Date.now(),
        meta: {
          routedFrom: "subagent_autowake",
          visibility: "background",
          backgroundAutoWake: true,
          silent: true,
        },
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 91012,
    transient: false,
    ts: Date.now(),
    type: "chat.message",
    payload: {
      message: {
        id: "msg-bg-autowake-anna",
        channel: "anna",
        projectId: null,
        senderKind: "anna",
        senderName: "ANNA",
        subtag: "claude",
        contentMd: "后台静默验收并合入完成（不应打断主对话）",
        createdAt: Date.now(),
        meta: {
          routedFrom: "subagent_autowake",
          visibility: "background",
          backgroundAutoWake: true,
          silent: true,
        },
      },
    },
  });
  // 1b. Routine ANNA Auto-Wake reply with `visibility: "collapsed"` (Part A A-8):
  //     MUST stay visible by default as a 28px single-line `↳` bar showing `autoWakeSummary`,
  //     and expand full markdown on click (without requiring `[NOTIFY_USER]`).
  await app.host.send("anna.event", {
    seqId: 910125,
    transient: false,
    ts: Date.now(),
    type: "chat.message",
    payload: {
      message: {
        id: "msg-collapsed-autowake-anna",
        channel: "anna",
        projectId: null,
        senderKind: "anna",
        senderName: "ANNA",
        subtag: "claude",
        contentMd: "已验收 BE-WORKER [C-001] 并合入主分支，待发版栏 +1。\n- 详细单测结果：全部通过。",
        createdAt: Date.now(),
        meta: {
          routedFrom: "subagent_autowake",
          visibility: "collapsed",
          autoWakeSummary: "已验收 `BE-WORKER` **C-001** 并合入主分支",
          autoWakeCardCodes: ["C-001"],
        },
      },
    },
  });
  // 2. Escalated anomaly ANNA reply (must remain visible AND uncollapsed as normal ANNA reply)
  await app.host.send("anna.event", {
    seqId: 91013,
    transient: false,
    ts: Date.now(),
    type: "chat.message",
    payload: {
      message: {
        id: "msg-escalated-autowake-anna",
        channel: "anna",
        projectId: null,
        senderKind: "anna",
        senderName: "ANNA",
        subtag: "claude",
        contentMd: "BE-FAIL 构建失败需要你拍板是否切换方案\n- 第二行详细报错信息必须直接可见",
        createdAt: Date.now(),
        meta: {
          routedFrom: "subagent_autowake",
          visibility: "visible",
          backgroundAutoWake: false,
          autoWakeEscalated: true,
        },
      },
    },
  });
  // 2b. Defensive guard: even if a legacy persisted Auto-Wake message still has `silent: true`
  //     with an unstripped `[NOTIFY_USER]` after pre-tool commentary, desktop surfaces it cleanly
  //     as a normal ANNA message and strips the raw `[NOTIFY_USER]` prefix.
  await app.host.send("anna.event", {
    seqId: 91014,
    transient: false,
    ts: Date.now(),
    type: "chat.message",
    payload: {
      message: {
        id: "msg-legacy-notify-user-anna",
        channel: "anna",
        projectId: null,
        senderKind: "anna",
        senderName: "ANNA",
        subtag: "claude",
        contentMd: "先核验一下交接摘要。[NOTIFY_USER] 调研结果汇总：\n- 关键发现已定位并验证",
        createdAt: Date.now() + 1,
        meta: {
          routedFrom: "subagent_autowake",
          visibility: "background",
          backgroundAutoWake: true,
          silent: true,
        },
      },
    },
  });

  const defaultTexts = app.texts().join("\n");
  expect(defaultTexts).not.toContain("后台静默验收并合入完成");
  expect(app.layout("id:cross-session-bubble-msg-bg-autowake-sys")).toBeNull();
  // Collapsed Auto-Wake ANNA reply renders by default as a compact ~28px single-line strip
  const collapsedAnnaBox = app.layout("id:cross-session-bubble-msg-collapsed-autowake-anna");
  expect(collapsedAnnaBox).not.toBeNull();
  expect(collapsedAnnaBox!.height).toBeGreaterThanOrEqual(24);
  expect(collapsedAnnaBox!.height).toBeLessThanOrEqual(34);
  expect(defaultTexts).toContain("已验收 BE-WORKER C-001 并合入主分支");
  expect(defaultTexts).not.toContain("`BE-WORKER`");
  expect(defaultTexts).not.toContain("**C-001**");
  expect(defaultTexts).not.toContain("详细单测结果：全部通过");
  // Escalated Auto-Wake ANNA reply renders as full normal message (not a collapsed 28px `↳` strip)
  expect(app.layout("id:cross-session-bubble-msg-escalated-autowake-anna")).toBeNull();
  expect(app.layout("id:chat-msg-md-msg-escalated-autowake-anna")).not.toBeNull();
  expect(defaultTexts).toContain("BE-FAIL 构建失败需要你拍板是否切换方案");
  expect(defaultTexts).toContain("第二行详细报错信息必须直接可见");
  // Legacy `[NOTIFY_USER]` reply also renders uncollapsed with raw tag & pre-tool chatter stripped
  expect(app.layout("id:cross-session-bubble-msg-legacy-notify-user-anna")).toBeNull();
  expect(app.layout("id:chat-msg-md-msg-legacy-notify-user-anna")).not.toBeNull();
  expect(defaultTexts).toContain("调研结果汇总");
  expect(defaultTexts).toContain("关键发现已定位并验证");
  expect(defaultTexts).not.toContain("[NOTIFY_USER]");

  // 3. Toggle showProcessInChat ON -> background Auto-Wake messages become visible for troubleshooting
  await app.host.send("anna.event", {
    seqId: 91015,
    transient: false,
    ts: Date.now(),
    type: "settings.updated",
    payload: { settings: { showProcessInChat: true } },
  });

  const debugTexts = app.texts().join("\n");
  expect(debugTexts).toContain("后台静默验收并合入完成");
  expect(app.layout("id:cross-session-bubble-msg-bg-autowake-sys")).not.toBeNull();
});

test("Closed-loop final delivery Auto-Wake replies expand as full bubbles while intermediate replies stay 28px collapsed", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  await app.host.send("anna.event", {
    seqId: 92000,
    transient: false,
    ts: Date.now(),
    type: "settings.updated",
    payload: { settings: { showProcessInChat: false } },
  });

  // 1. Intermediate routine Auto-Wake stays a 28px single-line collapsed bar
  await app.host.send("anna.event", {
    seqId: 92001,
    transient: false,
    ts: Date.now(),
    type: "chat.message",
    payload: {
      message: {
        id: "msg-mid-step-collapsed",
        channel: "anna",
        projectId: null,
        senderKind: "anna",
        senderName: "ANNA",
        subtag: "claude",
        contentMd: "已验收 BE-STEP1 并合入，继续推进打包。\n- 中间详情折叠隐藏",
        createdAt: Date.now(),
        meta: {
          routedFrom: "subagent_autowake",
          visibility: "collapsed",
          autoWakeSummary: "后台验收 · 已合入中间阶段",
        },
      },
    },
  });
  // 2. Final delivery Auto-Wake with `autoWakeFinalDelivery: true` expands as full visible bubble
  await app.host.send("anna.event", {
    seqId: 92002,
    transient: false,
    ts: Date.now(),
    type: "chat.message",
    payload: {
      message: {
        id: "msg-final-delivery-meta",
        channel: "anna",
        projectId: null,
        senderKind: "anna",
        senderName: "ANNA",
        subtag: "claude",
        contentMd: "整套改码与打包已彻底完工交付\n- 双端回归单测全绿",
        createdAt: Date.now() + 1,
        meta: {
          routedFrom: "subagent_autowake",
          visibility: "visible",
          backgroundAutoWake: false,
          autoWakeEscalated: true,
          autoWakeFinalDelivery: true,
        },
      },
    },
  });
  // 3. Defensive fallback: raw `[FINAL_DELIVERY]` prefix strips tag and expands as full bubble
  await app.host.send("anna.event", {
    seqId: 92003,
    transient: false,
    ts: Date.now(),
    type: "chat.message",
    payload: {
      message: {
        id: "msg-final-delivery-raw",
        channel: "anna",
        projectId: null,
        senderKind: "anna",
        senderName: "ANNA",
        subtag: "claude",
        contentMd: "[FINAL_DELIVERY] 最终收口汇报：\n- 所有任务卡已闭环",
        createdAt: Date.now() + 2,
        meta: {
          routedFrom: "subagent_autowake",
          visibility: "collapsed",
        },
      },
    },
  });

  const texts = app.texts().join("\n");
  const midBox = app.layout("id:cross-session-bubble-msg-mid-step-collapsed");
  expect(midBox).not.toBeNull();
  expect(midBox!.height).toBeGreaterThanOrEqual(24);
  expect(midBox!.height).toBeLessThanOrEqual(34);
  expect(texts).toContain("后台验收 · 已合入中间阶段");
  expect(texts).not.toContain("中间详情折叠隐藏");

  expect(app.layout("id:cross-session-bubble-msg-final-delivery-meta")).toBeNull();
  expect(app.layout("id:chat-msg-md-msg-final-delivery-meta")).not.toBeNull();
  expect(texts).toContain("整套改码与打包已彻底完工交付");
  expect(texts).toContain("双端回归单测全绿");

  expect(app.layout("id:cross-session-bubble-msg-final-delivery-raw")).toBeNull();
  expect(app.layout("id:chat-msg-md-msg-final-delivery-raw")).not.toBeNull();
  expect(texts).toContain("最终收口汇报");
  expect(texts).toContain("所有任务卡已闭环");
  expect(texts).not.toContain("[FINAL_DELIVERY]");
});

test("TimelineFollowController.unpinInPlace keeps viewport anchored when inline original text expands near bottom", () => {
  const scrollCalls: Array<{ y: number; animated?: boolean }> = [];
  let revealCalls = 0;
  const follow = createTimelineFollowController({ contentPadTop: 16, contentPadBottom: 16 });
  follow.attachRefs(
    { scrollTo: (opts: { y: number; animated?: boolean }) => scrollCalls.push(opts) } as any,
    { reveal: () => { revealCalls += 1; } } as any,
  );

  // Start pinned at bottom with a scrollable conversation
  follow.onViewportLayout(400, true);
  follow.onContentLayout(900, true);
  expect(follow.followMode()).toBe(true);
  const pinnedOffset = follow.maxScrollOffset(); // 16 + 900 + 16 - 400 = 532
  expect(pinnedOffset).toBe(532);

  scrollCalls.length = 0;
  revealCalls = 0;

  // User clicks "展开原文": unpin in place with zero scrollTo / reveal calls
  follow.unpinInPlace();
  expect(follow.followMode()).toBe(false);
  expect(follow.scrollOffsetY()).toBe(pinnedOffset);
  expect(scrollCalls.length).toBe(0);
  expect(revealCalls).toBe(0);

  // Collapsible expands downward by +450px: layout & scroll callbacks must NOT scroll upward to bottom
  follow.onContentLayout(1350, true);
  follow.onScroll({ offsetY: pinnedOffset, viewportHeight: 400, contentHeight: 1382 }, true);
  expect(follow.followMode()).toBe(false);
  expect(follow.scrollOffsetY()).toBe(pinnedOffset);
  expect(scrollCalls.length).toBe(0);
  expect(revealCalls).toBe(0);
});

test("Worker session ANNA dispatch messages (新任务（清零上下文） / 续接任务 / 续派指令) render inside CrossSessionMessageBubble with colored badge", async () => {
  const freshTaskInfo = classifyCrossSessionMessage({
    kind: "anna",
    sender: "ANNA",
    subtag: "新任务（清零上下文）",
    text: "## 新一轮重构任务\n请实现并验证新模块。",
    visibility: "visible",
    dispatchMeta: { dispatchKind: "followup_dispatch" },
  });
  expect(freshTaskInfo?.kind).toBe("new_task_dispatch");
  expect(freshTaskInfo?.badge).toBe("新任务（清零上下文）");

  const followupInfo = classifyCrossSessionMessage({
    kind: "anna",
    sender: "ANNA",
    subtag: "续接任务",
    text: "请补充单测并收尾。",
    visibility: "visible",
  });
  expect(followupInfo?.kind).toBe("followup_dispatch");
  expect(followupInfo?.badge).toBe("续接任务");

  const reworkInfo = classifyCrossSessionMessage({
    kind: "anna",
    sender: "ANNA",
    subtag: "验收打回返工",
    text: "请修复边界用例。",
  });
  expect(reworkInfo?.kind).toBe("followup_dispatch");
  expect(reworkInfo?.badge).toBe("验收打回返工");

  // Headless UI verification inside a real Worker session
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // Switch into App-Core -> WORKER-1 session (unfold standby tier first)
  await app.press("id:sidebar-project-standby-toggle-proj-app-core");
  await app.press("id:subagent-w-1");

  const snapshot = app.layout("id:chat-message-scroll");
  expect(snapshot).not.toBeNull();

  // Inject ANNA -> Worker dispatches (`新任务（清零上下文）` & `续派指令`)
  await app.host.send("anna.event", {
    seqId: 9981,
    transient: false,
    ts: Date.now(),
    type: "chat.message",
    payload: {
      message: {
        id: "msg-worker-fresh-dispatch",
        channel: "sub_agent",
        projectId: "proj-app-core",
        subAgentId: "w-1",
        senderKind: "anna",
        senderName: "ANNA",
        subtag: "新任务（清零上下文）",
        contentMd: "请落地本轮 C-009 的新任务与回归校验。",
        createdAt: Date.now(),
        meta: { dispatchKind: "followup_dispatch" },
      },
    },
  });
  await app.host.send("anna.event", {
    seqId: 9982,
    transient: false,
    ts: Date.now() + 10,
    type: "chat.message",
    payload: {
      message: {
        id: "msg-worker-followup-dispatch",
        channel: "sub_agent",
        projectId: "proj-app-core",
        subAgentId: "w-1",
        senderKind: "anna",
        senderName: "ANNA",
        subtag: "续派指令",
        contentMd: "再补充一项单测并提交。",
        createdAt: Date.now() + 10,
        meta: { dispatchKind: "followup_dispatch" },
      },
    },
  });

  expect(app.layout("id:cross-session-bubble-msg-worker-fresh-dispatch")).not.toBeNull();
  expect(app.layout("id:chat-msg-meta-msg-worker-fresh-dispatch")).not.toBeNull();
  expect(app.layout("id:cross-session-bubble-msg-worker-followup-dispatch")).not.toBeNull();
  expect(app.layout("id:chat-msg-meta-msg-worker-followup-dispatch")).not.toBeNull();
  const texts = app.texts().join("\n");
  expect(texts).toContain("新任务（清零上下文）");
  expect(texts).toContain("续派指令");
});
