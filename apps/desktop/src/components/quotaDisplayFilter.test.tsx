import { expect, open, test } from "nsh/test";
import {
  QUOTA_FALLBACK_5H_ID,
  QUOTA_FALLBACK_WEEKLY_ID,
} from "../../../../packages/shared/src/quota";
import {
  formatContextUpper,
  formatModelSelectionSummary,
  formatThinkingUpper,
} from "../../../../packages/shared/src/model-display";
import { getThemePalette } from "../theme/nord";
import {
  resolveEmptyQuotaBarIconCli,
  resolveQuotaRefreshForeground,
} from "./quota";

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

test("C-031: Settings Providers per-bucket & batch quota checkboxes filter sidebar ticker/popover, A-Z provider order, Remote button alignment, and unified model display", async () => {
  // 0. Pure model display formatter invariants (Composer 3-part vs Agent 2-part)
  expect(formatThinkingUpper("off")).toBe("OFF");
  expect(formatThinkingUpper("low")).toBe("LOW");
  expect(formatThinkingUpper("medium")).toBe("MED");
  expect(formatThinkingUpper("high")).toBe("HIGH");
  expect(formatThinkingUpper("extra")).toBe("EXTRA");
  expect(formatContextUpper("1m")).toBe("1M");
  expect(formatContextUpper("200k")).toBe("200K");
  expect(
    formatModelSelectionSummary({
      modelLabel: "Gemini 4 Neon",
      modelId: "gemini-4-neon",
      thinking: "high",
      context: "1m",
      includeContext: true,
    }),
  ).toBe("Gemini 4 Neon HIGH 1M");
  expect(
    formatModelSelectionSummary({
      modelLabel: "Claude Opus 5.5",
      modelId: "claude-opus-5-5",
      thinking: "medium",
      context: "200k",
      includeContext: true,
    }),
  ).toBe("Claude Opus 5.5 MED 200K");
  expect(
    formatModelSelectionSummary({
      modelLabel: "Gemini 4 Neon",
      modelId: "gemini-4-neon",
      thinking: "high",
      context: "1m",
      includeContext: false,
    }),
  ).toBe("Gemini 4 Neon HIGH");

  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // 1. Composer model trigger uses unified 3-part format (ModelName THINKING CONTEXT, no middle dot)
  const composerName = app.layout("id:composer-model-picker-name");
  const composerMeta = app.layout("id:composer-model-picker-meta");
  expect(composerName).not.toBeNull();
  expect(composerMeta).not.toBeNull();
  expect(app.texts()).toContain("Claude Opus 4.6");
  expect(app.texts()).toContain("HIGH 1M");
  expect(app.texts().some((txt) => txt.includes("HIGH · 1M"))).toBe(false);

  // 2. ModelPicker left rail & Quota Popover respect A-Z provider order (Antigravity -> Claude -> Codex)
  await app.press("id:sidebar-quota-bar");
  await app.waitFor("id:sidebar-quota-popover");
  const agyNoticeBox = app.layout("id:quota-antigravity-notice");
  const claudeDetailBox = app.layout("id:quota-detail-claude");
  const codexDetailBox = app.layout("id:quota-detail-codex");
  expect(agyNoticeBox).not.toBeNull();
  expect(claudeDetailBox).not.toBeNull();
  expect(codexDetailBox).not.toBeNull();
  expect(agyNoticeBox!.y).toBeLessThan(claudeDetailBox!.y);
  expect(claudeDetailBox!.y).toBeLessThan(codexDetailBox!.y);
  // Close popover
  await app.press("id:sidebar-quota-bar");
  await app.waitUntil(() => app.layout("id:sidebar-quota-popover") === null);

  // 3. Settings → Providers: A-Z provider order (Antigravity -> Claude Code -> Codex -> OpenCode)
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-providers");
  await app.waitFor("id:provider-card-antigravity");

  const cardAgy = app.layout("id:provider-card-antigravity")!;
  const cardClaude = app.layout("id:provider-card-claude")!;
  const cardCodex = app.layout("id:provider-card-codex")!;
  const cardOpenCode = app.layout("id:provider-card-opencode")!;
  expect(cardAgy.y).toBeLessThan(cardClaude.y);
  expect(cardClaude.y).toBeLessThan(cardCodex.y);
  expect(cardCodex.y).toBeLessThan(cardOpenCode.y);

  // Default new project model summary uses unified 3-part format (no middle dot)
  expect(app.layout("id:settings-default-captain-model-summary")).not.toBeNull();

  // 4. Expand Claude Code & test per-bucket checkbox + provider batch hide-all / select-all
  await app.press("id:provider-card-toggle-claude");
  await app.waitFor("id:provider-quota-visibility-bar-claude");
  expect(app.layout(`id:provider-quota-bucket-toggle-claude-${QUOTA_FALLBACK_5H_ID}`)).not.toBeNull();
  expect(app.layout(`id:provider-quota-bucket-toggle-claude-${QUOTA_FALLBACK_WEEKLY_ID}`)).not.toBeNull();
  // Inline reset label sits on the SAME header row as the bucket title (compact 2-row card, never 3rd row under bar)
  const settings5hHead = app.layout(`id:provider-quota-bucket-toggle-claude-${QUOTA_FALLBACK_5H_ID}`)!;
  const settings5hReset = app.layout(`id:provider-quota-bucket-reset-claude-${QUOTA_FALLBACK_5H_ID}`)!;
  expect(settings5hReset).not.toBeNull();
  expect(settings5hReset.y).toBeGreaterThanOrEqual(settings5hHead.y - 1);
  expect(settings5hReset.y + settings5hReset.height).toBeLessThanOrEqual(settings5hHead.y + settings5hHead.height + 1);
  expect(EMOJI_RE.test(app.texts().join(" "))).toBe(false);

  // Uncheck ONLY Claude's weekly bucket -> count becomes (1/2), tri-state becomes mixed
  await app.press(`id:provider-quota-bucket-toggle-claude-${QUOTA_FALLBACK_WEEKLY_ID}`);
  expect(app.accessibility("id:provider-quota-toggle-all-claude")?.checked).toBe("mixed");
  expect(app.texts()).toContain("(1/2)");

  // Verify quota popover now renders Claude 5h (with inline same-row reset label) and hides Claude weekly
  await app.press("id:sidebar-quota-bar");
  await app.waitFor("id:sidebar-quota-popover");
  const pop5h = app.layout("id:quota-fallback-claude-5h")!;
  const pop5hReset = app.layout("id:quota-fallback-claude-5h-reset")!;
  expect(pop5h).not.toBeNull();
  expect(pop5hReset).not.toBeNull();
  expect(pop5hReset.y - pop5h.y).toBeLessThanOrEqual(4);
  expect(app.layout("id:quota-fallback-claude-weekly")).toBeNull();
  await app.press("id:sidebar-quota-bar");
  await app.waitUntil(() => app.layout("id:sidebar-quota-popover") === null);

  // Batch hide entire Claude provider via 「全不选」
  await app.press("id:provider-quota-hide-all-claude");
  expect(app.accessibility("id:provider-quota-toggle-all-claude")?.checked).toBe("false");

  // Verify Claude disappears completely from quota popover & ticker
  await app.press("id:sidebar-quota-bar");
  await app.waitFor("id:sidebar-quota-popover");
  expect(app.layout("id:quota-detail-claude")).toBeNull();
  expect(app.layout("id:quota-placeholder-claude")).toBeNull();
  expect(app.layout("id:quota-detail-codex")).not.toBeNull();
  expect(app.accessibility("id:sidebar-quota-bar")?.value).toBe("codex");
  await app.press("id:sidebar-quota-bar");
  await app.waitUntil(() => app.layout("id:sidebar-quota-popover") === null);

  // Batch hide Codex & Antigravity too -> graceful all-hidden state (zero NaN, clean CTA to Settings)
  await app.press("id:provider-card-toggle-codex");
  await app.waitFor("id:provider-quota-hide-all-codex");
  await app.press("id:provider-quota-hide-all-codex");

  await app.press("id:provider-card-toggle-antigravity");
  await app.waitFor("id:provider-quota-hide-all-antigravity");
  await app.press("id:provider-quota-hide-all-antigravity");

  expect(app.layout("id:sidebar-quota-all-hidden-label")).not.toBeNull();
  expect(app.texts().join(" ")).not.toContain("NaN");

  await app.press("id:sidebar-quota-bar");
  await app.waitFor("id:quota-empty-all-hidden");
  expect(app.layout("id:quota-open-settings-btn")).not.toBeNull();
  await app.press("id:quota-open-settings-btn");
  await app.waitUntil(() => app.layout("id:sidebar-quota-popover") === null);

  // Re-check ONLY 1 bucket on hidden Claude -> transitions smoothly from none -> partial (1/2)
  await app.press(`id:provider-quota-bucket-toggle-claude-${QUOTA_FALLBACK_5H_ID}`);
  expect(app.accessibility("id:provider-quota-toggle-all-claude")?.checked).toBe("mixed");
  expect(app.texts()).toContain("(1/2)");

  // Select all restores (2/2)
  await app.press("id:provider-quota-select-all-claude");
  expect(app.accessibility("id:provider-quota-toggle-all-claude")?.checked).toBe("true");
  expect(app.texts()).toContain("(2/2)");

  // 5. Settings → Remote: Host Name Save & Host ID Copy buttons have pixel-identical width & aligned right edges
  await app.press("id:settings-tab-remote");
  await app.waitFor("id:remote-host-name-save-btn");
  const nameInput = app.layout("id:remote-host-name-input")!;
  const hostIdBox = app.layout("id:remote-host-id-box")!;
  const saveBtn = app.layout("id:remote-host-name-save-btn")!;
  const copyBtn = app.layout("id:remote-host-id-copy-btn")!;
  expect(nameInput).not.toBeNull();
  expect(hostIdBox).not.toBeNull();
  expect(Math.abs(nameInput.x - hostIdBox.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(nameInput.width - hostIdBox.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(saveBtn.width - copyBtn.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(saveBtn.x - copyBtn.x)).toBeLessThanOrEqual(1);

  // Clicking Copy ("已复制") preserves exact button alignment without shifting widths
  await app.press("id:remote-host-id-copy-btn");
  const copyBtnAfter = app.layout("id:remote-host-id-copy-btn")!;
  expect(Math.abs(saveBtn.width - copyBtnAfter.width)).toBeLessThanOrEqual(1);

  // 6. Settings → Workspace: UI Animations SegmentedControl defaults to ON and hard-cuts when OFF
  await app.press("id:settings-tab-guardrails");
  await app.waitFor("id:settings-row-ui-animations");
  expect(app.layout("id:settings-ui-animations-toggle")).not.toBeNull();
  expect(app.accessibility("id:settings-ui-animations-on")?.selected).toBe(true);
  expect(app.accessibility("id:settings-ui-animations-off")?.selected).toBe(false);

  // Switch UI Animations OFF -> persists in store & allows instant hard-cut tab/popover switching
  await app.press("id:settings-ui-animations-off");
  await app.waitUntil(() => app.accessibility("id:settings-ui-animations-off")?.selected === true);
  expect(app.accessibility("id:settings-ui-animations-on")?.selected).toBe(false);

  // Rapid tab switch with animations disabled settles cleanly with zero stuck state
  await app.press("id:settings-tab-providers");
  await app.waitFor("id:provider-card-antigravity");
  await app.press("id:settings-tab-guardrails");
  await app.waitFor("id:settings-row-ui-animations");
  expect(app.accessibility("id:settings-ui-animations-off")?.selected).toBe(true);

  // Toggle back ON
  await app.press("id:settings-ui-animations-on");
  await app.waitUntil(() => app.accessibility("id:settings-ui-animations-on")?.selected === true);
});

test("C-064: Dark sidebar quota 'Refresh Local Stats' uses high-contrast soft/pure white foreground instead of light-mode accentText", async () => {
  // 1. Light mode + dark structural sidebar -> sidebarIsDark === true
  const darkPineRail = getThemePalette("light", "nord", "frost", 6, {
    sidebarRailStyle: "dark",
  });
  expect(darkPineRail.sidebarIsDark).toBe(true);
  expect(resolveQuotaRefreshForeground(darkPineRail)).toBe(darkPineRail.sidebarTextSecondary);
  expect(resolveQuotaRefreshForeground(darkPineRail, { hovered: true })).toBe(darkPineRail.sidebarTextPrimary);
  expect(resolveQuotaRefreshForeground(darkPineRail, { refreshing: true })).toBe(darkPineRail.sidebarTextPrimary);
  expect(resolveQuotaRefreshForeground(darkPineRail, { refreshing: true })).not.toBe(darkPineRail.accentText);
  expect(resolveQuotaRefreshForeground(darkPineRail, { refreshing: true })).not.toBe(darkPineRail.accentBar);

  // 2. Light mode + light sidebar -> keeps high-contrast light-canvas foregrounds
  const lightRail = getThemePalette("light", "nord", "frost", 6, {
    sidebarRailStyle: "light",
  });
  expect(lightRail.sidebarIsDark).toBe(false);
  expect(resolveQuotaRefreshForeground(lightRail)).toBe(lightRail.textSecondary);
  expect(resolveQuotaRefreshForeground(lightRail, { hovered: true })).toBe(lightRail.textPrimary);
  expect(resolveQuotaRefreshForeground(lightRail, { refreshing: true })).toBe(lightRail.accentText);

  // 3. Headless UI renders quota-refresh-btn-label on dark sidebar cleanly
  const app = await open("../../App.demo.tsx", {
    width: 1280,
    height: 860,
    platform: "windows",
  });
  await app.press("id:sidebar-quota-bar");
  await app.waitFor("id:quota-refresh-btn");
  expect(app.layout("id:quota-refresh-btn-label")).not.toBeNull();
});

test("C-296: Empty-quota sidebar bar follows active/first ready CLI icon (generic terminal at 0) and popover never contradicts ready CLI count", async () => {
  // 1. Pure icon resolution: active ANNA CLI -> first enabled healthy CLI -> null (generic terminal)
  expect(
    resolveEmptyQuotaBarIconCli({
      annaCliId: "antigravity",
      readyProviders: [
        { id: "claude", enabled: false, healthy: true },
        { id: "codex", enabled: true, healthy: true },
        { id: "antigravity", enabled: true, healthy: true },
      ],
    }),
  ).toBe("antigravity");

  expect(
    resolveEmptyQuotaBarIconCli({
      annaCliId: "claude",
      readyProviders: [
        { id: "claude", enabled: false, healthy: true },
        { id: "codex", enabled: true, healthy: true },
      ],
    }),
  ).toBe("codex");

  expect(
    resolveEmptyQuotaBarIconCli({
      annaCliId: "antigravity",
      readyProviders: [
        { id: "antigravity", enabled: false, healthy: true },
        { id: "claude", enabled: true, healthy: false },
      ],
    }),
  ).toBeNull();

  // 2. Headless UI: when only OpenCode (enabled & healthy, no quota window) is ready,
  //    bottom bar shows OpenCode icon (NOT hardcoded Claude) + "1 个 CLI 就绪",
  //    and expanding popover shows ready CLI list + no-quota hint instead of "当前暂无已登录的本地 CLI 服务".
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    host: { params: {}, handlers: { "anna.rpc": null } },
  });

  // Disable Antigravity, Claude, and Codex via Settings -> Providers, leaving OpenCode enabled & healthy
  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-providers");
  await app.waitFor("id:provider-card-antigravity");
  await app.press("id:provider-toggle-antigravity-off");
  await app.press("id:provider-toggle-claude-off");
  await app.press("id:provider-toggle-codex-off");

  await app.waitFor("id:sidebar-quota-empty-logo-opencode");
  expect(app.layout("id:sidebar-quota-empty-logo-claude")).toBeNull();
  expect(app.texts()).toContain("1 个 CLI 就绪");

  await app.press("id:sidebar-quota-bar");
  await app.waitFor("id:quota-ready-no-window");
  expect(app.layout("id:quota-ready-item-opencode")).not.toBeNull();
  expect(app.layout("id:quota-ready-no-window-hint")).not.toBeNull();
  expect(app.layout("id:quota-empty-signed-in")).toBeNull();
  expect(app.texts().some((txt) => txt.includes("当前暂无已登录的本地 CLI 服务"))).toBe(false);

  // Close popover, then disable OpenCode too -> 0 CLIs ready -> generic terminal icon + empty signed-in state
  await app.press("id:sidebar-quota-bar");
  await app.waitUntil(() => app.layout("id:sidebar-quota-popover") === null);
  await app.press("id:provider-toggle-opencode-off");

  await app.waitFor("id:sidebar-quota-empty-terminal-icon");
  expect(app.texts()).toContain("0 个 CLI 就绪");
  await app.press("id:sidebar-quota-bar");
  await app.waitFor("id:quota-empty-signed-in");
  expect(app.layout("id:quota-ready-no-window")).toBeNull();
});
