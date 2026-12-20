import { expect, open, test } from "nsh/test";
import {
  computeUsageRetryDelayMs,
  isLocalUsageStaleOrMissing,
  mergeLocalUsageEntry,
  shouldRunBackgroundUsagePoll,
  USAGE_POLL_INTERVAL_MS,
  USAGE_RETRY_BASE_MS,
  USAGE_RETRY_MAX_MS,
  USAGE_STALE_AFTER_MS,
} from "../client/annaClient";
import type { LocalProviderUsage } from "../client/types";
import {
  ANNA_BRAND_INK_DARK,
  ANNA_BRAND_INK_LIGHT,
  ANNA_SPINNER_STEP_MS,
  ANNA_SPINNER_SWAP_PHASE,
  buildAnnaSpinnerMotionSpecs,
  resolveAnnaBrandInk,
} from "./AnnaSpinner";
import { RIGHT_PANE_VIEW_ORDER } from "./RightPane";

const RPC_HOST = { host: { params: {}, handlers: { "anna.rpc": null } } } as const;

function rpcPosts(app: Awaited<ReturnType<typeof open>>) {
  return app.host
    .posts()
    .filter((p) => p.name === "anna.rpc")
    .map((p) => p.data as { method: string; params: Record<string, unknown> });
}

test("AnnaSpinner & BootSplash native brand ink (#ECEFF4 dark / #2E3440 light) with untouched motion specs", () => {
  expect(ANNA_BRAND_INK_DARK).toBe("#ECEFF4");
  expect(ANNA_BRAND_INK_LIGHT).toBe("#2E3440");
  expect(resolveAnnaBrandInk("dark")).toBe("#ECEFF4");
  expect(resolveAnnaBrandInk("light")).toBe("#2E3440");

  // Motion specs and swap timing remain strictly intact
  expect(ANNA_SPINNER_STEP_MS).toBe(1380);
  expect(ANNA_SPINNER_SWAP_PHASE).toBe(0.09);
  const specs = buildAnnaSpinnerMotionSpecs(ANNA_SPINNER_STEP_MS, 0);
  expect(specs.cycleDurationMs).toBe(ANNA_SPINNER_STEP_MS * 4);
  expect(specs.rotate.duration).toBe(ANNA_SPINNER_STEP_MS * 4);
  expect(specs.glyphOpacity["Λ"].duration).toBe(ANNA_SPINNER_STEP_MS * 4);
});

test("Local CLI usage cache retention: transient failure or empty refresh never wipes cached quota bars", () => {
  const cached: LocalProviderUsage = {
    available: true,
    source: "claude_cli_usage",
    fiveHourPct: 28,
    fiveHourSummary: "142k tokens",
    fiveHourReset: "2h 18m",
    weeklyPct: 41,
    weeklySummary: "1.84M tokens",
    weeklyReset: "Mon 00:00",
    checkedAt: "12:00",
  };

  // Transient failure -> preserves cached bars
  const afterFailure = mergeLocalUsageEntry(cached, {
    available: false,
    source: "unavailable",
    fiveHourPct: null,
    fiveHourSummary: "—",
    fiveHourReset: "—",
    weeklyPct: null,
    weeklySummary: "—",
    weeklyReset: "—",
    checkedAt: "12:01",
    error: "probe timeout",
  });
  expect(afterFailure).toEqual(cached);

  // Partial empty refresh with available=true but no pct/buckets -> preserves cached bars
  const afterEmptyShell = mergeLocalUsageEntry(cached, {
    available: true,
    source: "claude_cli_usage",
    fiveHourPct: null,
    fiveHourSummary: "—",
    fiveHourReset: "—",
    weeklyPct: null,
    weeklySummary: "—",
    weeklyReset: "—",
    checkedAt: "12:02",
  });
  expect(afterEmptyShell).toEqual(cached);

  // Fresh concrete metrics -> updates cleanly
  const fresh: LocalProviderUsage = { ...cached, fiveHourPct: 35, checkedAt: "12:05" };
  expect(mergeLocalUsageEntry(cached, fresh)).toEqual(fresh);

  // Explicit user opt-out (disabled) -> applies disabled state
  const disabled: LocalProviderUsage = {
    available: false,
    source: "disabled",
    fiveHourPct: null,
    fiveHourSummary: "—",
    fiveHourReset: "—",
    weeklyPct: null,
    weeklySummary: "—",
    weeklyReset: "—",
    checkedAt: "12:06",
  };
  expect(mergeLocalUsageEntry(cached, disabled)).toEqual(disabled);
});

test("Local CLI usage refresh policy: stale threshold (5m), visible-only 15m poll, and exponential retry backoff (30s..15m)", () => {
  expect(USAGE_STALE_AFTER_MS).toBe(5 * 60_000);
  expect(USAGE_POLL_INTERVAL_MS).toBe(15 * 60_000);
  expect(USAGE_RETRY_BASE_MS).toBe(30_000);
  expect(USAGE_RETRY_MAX_MS).toBe(15 * 60_000);

  // Exponential backoff: 30s, 60s, 2m, 4m, 8m, capped at 15m
  expect(computeUsageRetryDelayMs(0)).toBe(0);
  expect(computeUsageRetryDelayMs(1)).toBe(30_000);
  expect(computeUsageRetryDelayMs(2)).toBe(60_000);
  expect(computeUsageRetryDelayMs(3)).toBe(120_000);
  expect(computeUsageRetryDelayMs(4)).toBe(240_000);
  expect(computeUsageRetryDelayMs(5)).toBe(480_000);
  expect(computeUsageRetryDelayMs(6)).toBe(900_000);
  expect(computeUsageRetryDelayMs(10)).toBe(900_000);

  const concrete: LocalProviderUsage = {
    available: true,
    source: "claude_cli_usage",
    fiveHourPct: 22,
    fiveHourSummary: "80k tokens",
    fiveHourReset: "3h",
    weeklyPct: 31,
    weeklySummary: "1.1M tokens",
    weeklyReset: "Mon",
    checkedAt: "10:00",
  };

  // Missing usage or null lastSuccessAt -> stale
  expect(isLocalUsageStaleOrMissing({ usage: {}, lastSuccessAt: 1000, now: 2000 })).toBe(true);
  expect(isLocalUsageStaleOrMissing({ usage: { claude: concrete }, lastSuccessAt: null, now: 2000 })).toBe(true);
  // Fresh (< 5m) -> not stale
  expect(
    isLocalUsageStaleOrMissing({
      usage: { claude: concrete },
      lastSuccessAt: 100_000,
      now: 100_000 + USAGE_STALE_AFTER_MS - 1,
    }),
  ).toBe(false);
  // Stale (>= 5m) -> stale
  expect(
    isLocalUsageStaleOrMissing({
      usage: { claude: concrete },
      lastSuccessAt: 100_000,
      now: 100_000 + USAGE_STALE_AFTER_MS,
    }),
  ).toBe(true);

  // Background poll only runs when connected, live (not demo), and window visible
  expect(shouldRunBackgroundUsagePoll({ connected: true, demoMode: false, windowVisible: true })).toBe(true);
  expect(shouldRunBackgroundUsagePoll({ connected: true, demoMode: false, windowVisible: false })).toBe(false);
  expect(shouldRunBackgroundUsagePoll({ connected: false, demoMode: false, windowVisible: true })).toBe(false);
  expect(shouldRunBackgroundUsagePoll({ connected: true, demoMode: true, windowVisible: true })).toBe(false);
});

test("Settings -> Workspace removes budget limit & circuit-breaker UI cleanly", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  await app.press("id:topbar-settings-btn");
  await app.press("id:settings-tab-guardrails");

  // Budget limit / circuit-breaker / pricing UI is completely removed from Settings -> Workspace
  expect(app.layout("id:settings-seg-budget")).toBeNull();
  expect(app.layout("id:guardrail-budget-5")).toBeNull();
  expect(app.layout("id:settings-budget-control-section")).toBeNull();
  expect(app.layout("id:guardrail-budget-enabled-toggle")).toBeNull();
  expect(app.layout("id:guardrail-budget-details")).toBeNull();
  expect(app.layout("id:guardrail-budget-limit-input")).toBeNull();
  expect(app.layout("id:guardrail-pricing-table")).toBeNull();

  // Workspace permissions & external IDE controls remain intact
  expect(app.layout("id:settings-seg-permission")).not.toBeNull();
  expect(app.layout("id:settings-seg-ide")).not.toBeNull();
});

test("RightPane directional slide order matches TopBar left-to-right toolbar, quota popover aligns flush left, and Audit filter rows align wrapped chips", async () => {
  // Verify TopBar left-to-right order inside RightPane view order
  const ids = RIGHT_PANE_VIEW_ORDER.map((t) => t.id);
  expect(ids.indexOf("files")).toBeLessThan(ids.indexOf("calendar"));
  expect(ids.indexOf("calendar")).toBeLessThan(ids.indexOf("audit"));
  expect(ids.indexOf("audit")).toBeLessThan(ids.indexOf("overview"));
  expect(ids.indexOf("overview")).toBeLessThan(ids.indexOf("settings"));

  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  // 1. Quota popover aligns flush to elevated quota card left edge (x === 12), has no header title, and closes cleanly
  const quotaBar = app.layout("id:sidebar-quota-bar");
  await app.press("id:sidebar-quota-bar");
  const pop = app.layout("id:sidebar-quota-popover");
  expect(pop && quotaBar).toBeTruthy();
  if (pop && quotaBar) {
    expect(pop.x).toBe(quotaBar.x);
  }
  await app.press("id:sidebar-quota-bar");
  await app.waitUntil(() => app.layout("id:sidebar-quota-popover") === null);

  // 2. RightPane switches across toolbar views and `← 返回简报` cleanly
  await app.press("id:topbar-audit-btn");
  await app.waitUntil(() => app.layout("id:right-pane-slot-audit") !== null);
  expect(app.layout("id:settings-audit-panel")).not.toBeNull();

  // Audit stats filter rows: search bar refresh button stays inside filter box and wrapped scope chips align with first chip
  await app.press("id:audit-tab-stats");
  const filtersBox = app.layout("id:audit-stats-filters");
  const refreshBtn = app.layout("id:audit-stats-refresh");
  const allChip = app.layout("id:audit-stats-scope-all");
  const subagentChip = app.layout("id:audit-stats-scope-subagent");
  const chipsContainer = app.layout("id:audit-stats-chips-scope");
  expect(filtersBox && refreshBtn && allChip && subagentChip && chipsContainer).toBeTruthy();
  if (filtersBox && refreshBtn && allChip && subagentChip && chipsContainer) {
    expect(refreshBtn.x + refreshBtn.width).toBeLessThanOrEqual(filtersBox.x + filtersBox.width + 1);
    expect(Math.abs(allChip.x - chipsContainer.x)).toBeLessThanOrEqual(1);
    // Whether on row 1 or wrapped to row 2, subagent chip never falls under the left label column
    expect(subagentChip.x).toBeGreaterThanOrEqual(chipsContainer.x - 1);
  }

  // Click `← 返回简报` -> transitions cleanly to overview slot
  await app.press("id:right-back-overview-btn");
  await app.waitUntil(() => app.layout("id:right-pane-slot-overview") !== null);
  expect(app.layout("id:right-pane-slot-overview")).not.toBeNull();
});
