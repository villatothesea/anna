import { describe, expect, test } from "bun:test";
import {
  extractQuotaDisplayBuckets,
  filterQuotaUsage,
  getProviderQuotaSelectionState,
  isQuotaBucketVisible,
  isQuotaProviderHidden,
  normalizeQuotaDisplayConfig,
  QUOTA_FALLBACK_5H_ID,
  QUOTA_FALLBACK_WEEKLY_ID,
  setQuotaProviderVisibility,
  toggleQuotaBucketVisibility,
  type CliUsageBucketDTO,
  type CliUsageResultDTO,
} from "@anna/shared";
import { createTestDaemon, TestWsClient, waitUntil } from "./helpers.ts";

function makeBucket(
  id: string,
  groupName: string,
  window: "5h" | "weekly" | "other",
  remainingPct: number,
  extra?: Partial<CliUsageBucketDTO>,
): CliUsageBucketDTO {
  return {
    id,
    groupName,
    label: window === "5h" ? "5h 限额" : window === "weekly" ? "每周限额" : id,
    window,
    usedPct: Math.max(0, Math.min(100, 100 - remainingPct)),
    remainingPct,
    resetTime: null,
    resetLabel: "2h",
    ...extra,
  };
}

function makeAgyUsage(): CliUsageResultDTO {
  return {
    driver: "antigravity",
    available: true,
    source: "agy_cli_usage",
    fiveHourPct: 10,
    fiveHourSummary: "Gemini Models · 剩余 90%",
    fiveHourReset: "3h",
    weeklyPct: 20,
    weeklySummary: "Gemini Models · 剩余 80%",
    weeklyReset: "5d",
    buckets: [
      makeBucket("gemini-5h", "Gemini Models", "5h", 90),
      makeBucket("gemini-weekly", "Gemini Models", "weekly", 80),
      makeBucket("claude-gpt-5h", "Claude and GPT models", "5h", 40),
      makeBucket("claude-gpt-weekly", "Claude and GPT models", "weekly", 25),
    ],
    checkedAt: 1_700_000_000_000,
    cached: false,
  };
}

describe("T90: Quota display filtering model & settings persistence", () => {
  test("T90.1: normalizeQuotaDisplayConfig defaults to empty (legacy compatible, all visible)", () => {
    expect(normalizeQuotaDisplayConfig(undefined)).toEqual({
      hiddenProviders: [],
      hiddenBuckets: [],
    });
    expect(normalizeQuotaDisplayConfig(null)).toEqual({
      hiddenProviders: [],
      hiddenBuckets: [],
    });
    expect(
      normalizeQuotaDisplayConfig({
        hiddenProviders: ["claude", "claude", "invalid-cli", 123],
        hiddenBuckets: [
          "antigravity:claude-gpt-5h",
          "antigravity:claude-gpt-5h",
          "bad-format",
          "unknown:foo",
          "claude:",
          "  codex:b1  ",
        ],
      }),
    ).toEqual({
      hiddenProviders: ["claude"],
      hiddenBuckets: ["antigravity:claude-gpt-5h", "codex:b1"],
    });
  });

  test("T90.2: per-bucket toggle hides specific AGY non-Gemini buckets while future buckets default visible", () => {
    const agyIds = ["gemini-5h", "gemini-weekly", "claude-gpt-5h", "claude-gpt-weekly"];
    let cfg = normalizeQuotaDisplayConfig(undefined);

    cfg = toggleQuotaBucketVisibility(cfg, "antigravity", "claude-gpt-5h", agyIds);
    cfg = toggleQuotaBucketVisibility(cfg, "antigravity", "claude-gpt-weekly", agyIds);

    expect(isQuotaProviderHidden(cfg, "antigravity")).toBe(false);
    expect(isQuotaBucketVisible(cfg, "antigravity", "gemini-5h")).toBe(true);
    expect(isQuotaBucketVisible(cfg, "antigravity", "claude-gpt-5h")).toBe(false);
    // Any newly appearing bucket defaults to visible
    expect(isQuotaBucketVisible(cfg, "antigravity", "future-brand-new-pool")).toBe(true);

    expect(getProviderQuotaSelectionState(cfg, "antigravity", agyIds)).toEqual({
      state: "partial",
      visibleCount: 2,
      totalCount: 4,
    });

    const filtered = filterQuotaUsage("antigravity", makeAgyUsage(), cfg);
    expect(filtered.providerHidden).toBe(false);
    expect(filtered.allEntriesHidden).toBe(false);
    expect(filtered.visibleBuckets.map((b) => b.id)).toEqual(["gemini-5h", "gemini-weekly"]);
    expect(filtered.fiveHourRemainingPct).toBe(90);
    expect(filtered.weeklyRemainingPct).toBe(80);
    expect(filtered.hasVisibleTickerMetric).toBe(true);
  });

  test("T90.3: hiding Gemini buckets recalculates ticker summary from remaining visible buckets", () => {
    const agyIds = ["gemini-5h", "gemini-weekly", "claude-gpt-5h", "claude-gpt-weekly"];
    let cfg = normalizeQuotaDisplayConfig(undefined);
    cfg = toggleQuotaBucketVisibility(cfg, "antigravity", "gemini-5h", agyIds);
    cfg = toggleQuotaBucketVisibility(cfg, "antigravity", "gemini-weekly", agyIds);

    const filtered = filterQuotaUsage("antigravity", makeAgyUsage(), cfg);
    expect(filtered.visibleBuckets.map((b) => b.id)).toEqual([
      "claude-gpt-5h",
      "claude-gpt-weekly",
    ]);
    expect(filtered.fiveHourRemainingPct).toBe(40);
    expect(filtered.weeklyRemainingPct).toBe(25);
  });

  test("T90.4: provider batch hide-all hides entire provider, and re-checking 1 bucket transitions cleanly", () => {
    const claudeIds = ["claude-session-5h", "claude-weekly-all", "claude-weekly-fable"];
    let cfg = setQuotaProviderVisibility(undefined, "claude", false);

    expect(isQuotaProviderHidden(cfg, "claude")).toBe(true);
    expect(isQuotaBucketVisible(cfg, "claude", "claude-session-5h")).toBe(false);
    expect(isQuotaBucketVisible(cfg, "claude", "future-claude-bucket")).toBe(false);
    expect(getProviderQuotaSelectionState(cfg, "claude", claudeIds)).toEqual({
      state: "none",
      visibleCount: 0,
      totalCount: 3,
    });

    // Re-check ONLY claude-weekly-fable → clears whole-provider hide and hides the other 2 siblings
    cfg = toggleQuotaBucketVisibility(cfg, "claude", "claude-weekly-fable", claudeIds);
    expect(isQuotaProviderHidden(cfg, "claude")).toBe(false);
    expect(isQuotaBucketVisible(cfg, "claude", "claude-weekly-fable")).toBe(true);
    expect(isQuotaBucketVisible(cfg, "claude", "claude-session-5h")).toBe(false);
    expect(isQuotaBucketVisible(cfg, "claude", "claude-weekly-all")).toBe(false);
    expect(getProviderQuotaSelectionState(cfg, "claude", claudeIds)).toEqual({
      state: "partial",
      visibleCount: 1,
      totalCount: 3,
    });

    // Show all clears everything for claude
    cfg = setQuotaProviderVisibility(cfg, "claude", true);
    expect(cfg.hiddenProviders).toEqual([]);
    expect(cfg.hiddenBuckets).toEqual([]);
    expect(getProviderQuotaSelectionState(cfg, "claude", claudeIds)).toEqual({
      state: "all",
      visibleCount: 3,
      totalCount: 3,
    });
  });

  test("T90.5: fallback summary-only usage (no buckets) extracts synthetic 5h/weekly entries and filters cleanly", () => {
    const summaryUsage: CliUsageResultDTO = {
      driver: "claude",
      available: true,
      source: "claude_cli_usage",
      fiveHourPct: 28,
      fiveHourSummary: "剩余 72%",
      fiveHourReset: "2h",
      weeklyPct: 41,
      weeklySummary: "剩余 59%",
      weeklyReset: "Mon",
      buckets: [],
      checkedAt: 1_700_000_000_000,
      cached: false,
    };

    const extracted = extractQuotaDisplayBuckets(summaryUsage);
    expect(extracted.map((b) => b.id)).toEqual([QUOTA_FALLBACK_5H_ID, QUOTA_FALLBACK_WEEKLY_ID]);

    const hideWeekly = toggleQuotaBucketVisibility(
      undefined,
      "claude",
      QUOTA_FALLBACK_WEEKLY_ID,
      extracted.map((b) => b.id),
    );
    const filteredOne = filterQuotaUsage("claude", summaryUsage, hideWeekly);
    expect(filteredOne.showFallback5h).toBe(true);
    expect(filteredOne.showFallbackWeekly).toBe(false);
    expect(filteredOne.fiveHourRemainingPct).toBe(72);
    expect(filteredOne.weeklyRemainingPct).toBeNull();
    expect(filteredOne.hasVisibleDetail).toBe(true);
    expect(filteredOne.hasVisibleTickerMetric).toBe(true);

    const hideBoth = toggleQuotaBucketVisibility(
      hideWeekly,
      "claude",
      QUOTA_FALLBACK_5H_ID,
      extracted.map((b) => b.id),
    );
    const filteredNone = filterQuotaUsage("claude", summaryUsage, hideBoth);
    expect(filteredNone.allEntriesHidden).toBe(true);
    expect(filteredNone.hasVisibleDetail).toBe(false);
    expect(filteredNone.hasVisibleTickerMetric).toBe(false);
  });

  test("T90.6: daemon settings.update persists quotaDisplay to SQLite and broadcasts settings.updated", async () => {
    const ctx = await createTestDaemon();
    const ws = await TestWsClient.connect(ctx.wsUrl, ctx.token);
    try {
      const initial = await ws.call("settings.get", {});
      expect(initial.settings.quotaDisplay).toEqual({
        hiddenProviders: [],
        hiddenBuckets: [],
      });

      const updated = await ws.call("settings.update", {
        quotaDisplay: {
          hiddenProviders: ["claude"],
          hiddenBuckets: ["antigravity:claude-gpt-5h", "antigravity:claude-gpt-weekly"],
        },
      });
      expect(updated.settings.quotaDisplay).toEqual({
        hiddenProviders: ["claude"],
        hiddenBuckets: ["antigravity:claude-gpt-5h", "antigravity:claude-gpt-weekly"],
      });

      await waitUntil(() =>
        ws.events.some(
          (e) =>
            e.type === "settings.updated" &&
            Array.isArray(
              ((e.payload as { settings?: { quotaDisplay?: { hiddenProviders?: string[] } } }).settings
                ?.quotaDisplay?.hiddenProviders),
            ),
        ),
      );

      // Unrelated settings.update preserves quotaDisplay
      const other = await ws.call("settings.update", { showProcessInChat: true });
      expect(other.settings.quotaDisplay).toEqual({
        hiddenProviders: ["claude"],
        hiddenBuckets: ["antigravity:claude-gpt-5h", "antigravity:claude-gpt-weekly"],
      });

      // Re-read from repo to verify SQLite persistence
      const persisted = ctx.daemon.repos.settings.getFullSettings();
      expect(persisted.quotaDisplay).toEqual({
        hiddenProviders: ["claude"],
        hiddenBuckets: ["antigravity:claude-gpt-5h", "antigravity:claude-gpt-weekly"],
      });

      // C-031/chk_50: uiAnimationsEnabled defaults to true and persists cleanly
      expect(initial.settings.uiAnimationsEnabled).toBe(true);
      const animOff = await ws.call("settings.update", { uiAnimationsEnabled: false });
      expect(animOff.settings.uiAnimationsEnabled).toBe(false);
      expect(ctx.daemon.repos.settings.getFullSettings().uiAnimationsEnabled).toBe(false);
      await waitUntil(() =>
        ws.events.some(
          (e) =>
            e.type === "settings.updated" &&
            (e.payload as { settings?: { uiAnimationsEnabled?: boolean } }).settings
              ?.uiAnimationsEnabled === false,
        ),
      );
      const animOn = await ws.call("settings.update", { uiAnimationsEnabled: true });
      expect(animOn.settings.uiAnimationsEnabled).toBe(true);
      expect(ctx.daemon.repos.settings.getFullSettings().uiAnimationsEnabled).toBe(true);
    } finally {
      ws.close();
      await ctx.cleanup();
    }
  });
});
