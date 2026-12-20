import { expect, open, test } from "nsh/test";
import {
  buildAuditStatsFromTurns,
  filterAuditTurns,
  formatCompact,
  resolveTimeRangeSinceMs,
  resolveTopProjectBreakdownRows,
  usageStatsOfTurns,
} from "../client/auditUsage";
import type { AgentTurnSummary } from "../client/types";
import {
  BREAKDOWN_EDGE_PAD_X,
  BREAKDOWN_MIN_TOTAL_W,
  computeBreakdownTableLayout,
  totalTokensTooltipLines,
} from "./SettingsAuditTab";

const NOW = new Date(2026, 11, 11, 15, 0, 0).getTime();
const DAY_MS = 24 * 60 * 60 * 1000;

function sampleTurns(): AgentTurnSummary[] {
  return [
    {
      turnId: "t-today-opus",
      scope: { kind: "anna", id: "anna", name: "ANNA", projectId: null },
      cli: "claude",
      modelId: "claude-opus-4-6",
      startedAt: NOW - 2 * 3_600_000,
      endedAt: NOW - 2 * 3_600_000 + 5000,
      status: "ok",
      stepCount: 4,
      toolCallCount: 2,
      durationMs: 5000,
      usage: {
        inputTokens: 1000,
        cacheCreationTokens: 500,
        cacheReadTokens: 8500,
        outputTokens: 500,
        thinkingTokens: null,
      },
      cacheHitPct: 85,
    },
    {
      turnId: "t-3d-sonnet",
      scope: { kind: "bot", id: "proj-1", name: "App-Core", projectId: "proj-1" },
      cli: "claude",
      modelId: "claude-sonnet-4-6",
      startedAt: NOW - 3 * DAY_MS,
      endedAt: NOW - 3 * DAY_MS + 4000,
      status: "ok",
      stepCount: 3,
      toolCallCount: 3,
      durationMs: 4000,
      usage: {
        inputTokens: 2000,
        cacheCreationTokens: 1000,
        cacheReadTokens: 7000,
        outputTokens: 800,
        thinkingTokens: null,
      },
      cacheHitPct: 70,
    },
    {
      turnId: "t-12d-codex",
      scope: { kind: "subagent", id: "w-1", name: "WORKER-1", projectId: "proj-1" },
      cli: "codex",
      modelId: "gpt-5.4",
      startedAt: NOW - 12 * DAY_MS,
      endedAt: NOW - 12 * DAY_MS + 10000,
      status: "ok",
      stepCount: 5,
      toolCallCount: 4,
      durationMs: 10000,
      usage: {
        inputTokens: 4000,
        cacheCreationTokens: null,
        cacheReadTokens: 16000,
        outputTokens: 1200,
        thinkingTokens: 600,
      },
      cacheHitPct: 80,
    },
    {
      turnId: "t-40d-agy",
      scope: { kind: "bot", id: "proj-2", name: "Ops-Agent", projectId: "proj-2" },
      cli: "antigravity",
      modelId: "gemini-4-neon",
      startedAt: NOW - 40 * DAY_MS,
      endedAt: NOW - 40 * DAY_MS + 6000,
      status: "ok",
      stepCount: 2,
      toolCallCount: 1,
      durationMs: 6000,
      usage: null,
      cacheHitPct: null,
    },
  ];
}

test("auditUsage pure multi-dimensional aggregation: time range, CLI, model, scope, and keyword search", () => {
  const turns = sampleTurns();

  // Time range resolution & filtering
  expect(resolveTimeRangeSinceMs("all", NOW)).toBeNull();
  expect(filterAuditTurns(turns, { range: "today" }, NOW).map((t) => t.turnId)).toEqual(["t-today-opus"]);
  expect(filterAuditTurns(turns, { range: "7d" }, NOW).map((t) => t.turnId)).toEqual([
    "t-today-opus",
    "t-3d-sonnet",
  ]);
  expect(filterAuditTurns(turns, { range: "30d" }, NOW).map((t) => t.turnId)).toEqual([
    "t-today-opus",
    "t-3d-sonnet",
    "t-12d-codex",
  ]);

  // CLI + Model + Scope + Query filters
  const claudeOnly = usageStatsOfTurns(turns, { cli: "claude" }, NOW);
  expect(claudeOnly.overall?.turns).toBe(2);
  expect(claudeOnly.byCli?.map((r) => r.cli)).toEqual(["claude"]);
  expect(claudeOnly.byModel?.map((r) => r.modelId)).toEqual(["claude-sonnet-4-6", "claude-opus-4-6"]);
  // availableModels stays populated from ALL finished turns so sibling chips remain selectable
  expect(claudeOnly.availableModels).toEqual([
    "claude-opus-4-6",
    "claude-sonnet-4-6",
    "gemini-4-neon",
    "gpt-5.4",
  ]);

  const byModelExact = buildAuditStatsFromTurns(turns, { modelId: "gpt-5.4" }, [], NOW);
  expect(byModelExact.totalTurns).toBe(1);
  expect(byModelExact.totalToolCalls).toBe(4);
  expect(byModelExact.overall?.usage?.thinkingTokens).toBe(600);
  expect(byModelExact.byScope?.map((r) => r.scope.name)).toEqual(["WORKER-1"]);

  const byQuery = buildAuditStatsFromTurns(turns, { query: "ops-agent" }, [], NOW);
  expect(byQuery.totalTurns).toBe(1);
  expect(byQuery.byCli?.map((r) => r.cli)).toEqual(["antigravity"]);
  expect(byQuery.overall?.usage).toBeNull();
});

test("Audit panel 2-tab split: Audit tab (default, clean ledger) <-> Stats tab (multi-dim filters, search, frozen first col)", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
  });

  await app.press("id:topbar-audit-btn");
  expect(app.layout("id:settings-audit-panel")).not.toBeNull();

  // 1. Top SlidingTabStrip renders 2 tabs; "审计" is active by default and focuses cleanly on telemetry + filters + ledger
  expect(app.layout("id:audit-tabs-strip")).not.toBeNull();
  expect(app.accessibility("id:audit-tab-audit")?.selected).toBe(true);
  expect(app.accessibility("id:audit-tab-stats")?.selected).toBe(false);
  expect(app.layout("id:audit-tab-panel-audit")).not.toBeNull();
  expect(app.layout("id:audit-telemetry-bar")).not.toBeNull();
  const auditRefreshBox = app.layout("id:audit-refresh-btn");
  expect(auditRefreshBox && auditRefreshBox.width >= 26 && auditRefreshBox.height >= 26).toBe(true);
  expect(app.layout("id:audit-filter-row")).not.toBeNull();
  expect(app.layout("id:audit-ledger")).not.toBeNull();
  // Token cards & breakdown table are NOT shown on the default Audit tab
  expect(app.layout("id:audit-usage-cards")).toBeNull();
  expect(app.layout("id:audit-breakdown")).toBeNull();

  // 2. Switch to "统计" tab -> multi-dim filter panel defaults collapsed; metric cards and 3-dim breakdown table appear
  await app.press("id:audit-tab-stats");
  expect(app.accessibility("id:audit-tab-stats")?.selected).toBe(true);
  expect(app.accessibility("id:audit-tab-audit")?.selected).toBe(false);
  expect(app.layout("id:audit-tab-panel-stats")).not.toBeNull();
  expect(app.layout("id:audit-tab-panel-audit")).toBeNull();
  expect(app.layout("id:audit-stats-filters")).not.toBeNull();
  const statsRefreshBox = app.layout("id:audit-stats-refresh");
  expect(statsRefreshBox && statsRefreshBox.width >= 26 && statsRefreshBox.height >= 26).toBe(true);
  expect(app.layout("id:audit-stats-filters-toggle")).not.toBeNull();
  expect(app.layout("id:audit-stats-extra-filters")).toBeNull();
  expect(app.layout("id:audit-stats-model-all")).toBeNull();
  expect(app.layout("id:audit-usage-cards")).not.toBeNull();
  expect(app.layout("id:audit-breakdown-body")).not.toBeNull();

  // Expand collapsible multi-dim filter drawer
  await app.press("id:audit-stats-filters-toggle");
  expect(app.layout("id:audit-stats-extra-filters")).not.toBeNull();

  // Unfiltered demo baseline: 42 turns, 4 dynamic model chips + "All"
  expect(app.count("id:audit-card-turns >> text:42")).toBe(1);
  expect(app.layout("id:audit-stats-model-all")).not.toBeNull();
  expect(app.layout("id:audit-stats-model-claude-opus-4-6")).not.toBeNull();
  expect(app.layout("id:audit-stats-model-claude-sonnet-4-6")).not.toBeNull();
  expect(app.layout("id:audit-stats-model-gpt-5-4")).not.toBeNull();
  expect(app.layout("id:audit-stats-model-gemini-4-neon")).not.toBeNull();

  // 3. Time range chip filter ("今日" narrows 42h demo turns to today-only; active highlight updates)
  const inactiveRangeBg = app.viewStyle("id:audit-stats-range-today")?.backgroundColor;
  const activeRangeBg = app.viewStyle("id:audit-stats-range-all")?.backgroundColor;
  expect(activeRangeBg).toBeTruthy();
  expect(inactiveRangeBg).toBeUndefined();
  expect(activeRangeBg).not.toBe(inactiveRangeBg);

  await app.press("id:audit-stats-range-today");
  expect(app.accessibility("id:audit-stats-range-today")?.selected).toBe(true);
  expect(app.accessibility("id:audit-stats-range-all")?.selected).toBe(false);
  expect(app.viewStyle("id:audit-stats-range-today")?.backgroundColor).toBe(activeRangeBg);
  expect(app.count("id:audit-card-turns >> text:42")).toBe(0);

  // Back to "全部"
  await app.press("id:audit-stats-range-all");
  expect(app.count("id:audit-card-turns >> text:42")).toBe(1);

  // 4. CLI chip filter ("Codex CLI" -> only codex & gpt-5.4 remain, 14 turns) + badge shows active count
  await app.press("id:audit-stats-cli-codex");
  expect(app.accessibility("id:audit-stats-cli-codex")?.selected).toBe(true);
  expect(app.count("id:audit-stats-filters-toggle >> text:筛选 (已激活 1 项)")).toBe(1);
  expect(app.count("id:audit-card-turns >> text:14")).toBe(1);
  expect(app.layout("id:audit-breakdown-cli-codex")).not.toBeNull();
  expect(app.layout("id:audit-breakdown-cli-claude")).toBeNull();
  expect(app.layout("id:audit-breakdown-model-codex-gpt-5-4")).not.toBeNull();
  expect(app.layout("id:audit-breakdown-model-claude-claude-opus-4-6")).toBeNull();

  // Reset restores all 42 turns and clears active badge
  await app.press("id:audit-stats-reset");
  expect(app.accessibility("id:audit-stats-cli-all")?.selected).toBe(true);
  expect(app.count("id:audit-stats-filters-toggle >> text:筛选")).toBe(1);
  expect(app.count("id:audit-card-turns >> text:42")).toBe(1);

  // 5. Dynamic Model chip filter ("claude-opus-4-6")
  await app.press("id:audit-stats-model-claude-opus-4-6");
  expect(app.accessibility("id:audit-stats-model-claude-opus-4-6")?.selected).toBe(true);
  expect(app.layout("id:audit-breakdown-model-claude-claude-opus-4-6")).not.toBeNull();
  expect(app.layout("id:audit-breakdown-model-claude-claude-sonnet-4-6")).toBeNull();
  expect(app.layout("id:audit-breakdown-cli-claude")).not.toBeNull();
  expect(app.layout("id:audit-breakdown-cli-codex")).toBeNull();
  await app.press("id:audit-stats-reset");

  // Collapse multi-dim filter drawer back before layout checks
  await app.press("id:audit-stats-filters-toggle");
  expect(app.layout("id:audit-stats-extra-filters")).toBeNull();

  // 6. Keyword search input filters live by scope / model / CLI name
  await app.type("id:audit-stats-search", "gemini-4-neon");
  expect(app.count("id:audit-card-turns >> text:7")).toBe(1);
  expect(app.layout("id:audit-breakdown-cli-antigravity")).not.toBeNull();
  expect(app.layout("id:audit-breakdown-cli-claude")).toBeNull();
  await app.press("id:audit-stats-reset");
  expect(app.count("id:audit-card-turns >> text:42")).toBe(1);

  // 7. Default 1440px right-pane width fits all 11 columns (including tok/s) with ZERO horizontal scroll & no top title row
  expect(app.layout("id:audit-breakdown-toggle")).toBeNull();
  const cardBefore = app.layout("id:audit-breakdown");
  const headerBefore = app.layout("id:audit-breakdown-header-row");
  const frozenBefore = app.layout("id:audit-breakdown-frozen-col");
  const modelRowBefore = app.layout("id:audit-breakdown-model-claude-claude-opus-4-6");
  const modelTurnsBefore = app.layout("id:audit-breakdown-model-claude-claude-opus-4-6-turns");
  const modelSpeedBefore = app.layout("id:audit-breakdown-model-claude-claude-opus-4-6-speed");
  const speedHdrBefore = app.layout("id:audit-breakdown-col-hdr-speed");
  const lastBody = app.layout("id:audit-breakdown-body");
  expect(
    cardBefore &&
      headerBefore &&
      frozenBefore &&
      modelRowBefore &&
      modelTurnsBefore &&
      modelSpeedBefore &&
      speedHdrBefore &&
      lastBody,
  ).toBeTruthy();
  if (cardBefore && headerBefore && modelRowBefore && modelTurnsBefore && modelSpeedBefore && speedHdrBefore && lastBody) {
    // Card starts directly at header row (1px top border)
    expect(Math.abs(headerBefore.y - (cardBefore.y + 1))).toBeLessThanOrEqual(1);
    // Row & metric cells vertically centered
    const c1 = modelRowBefore.y + modelRowBefore.height / 2;
    const c2 = modelTurnsBefore.y + modelTurnsBefore.height / 2;
    expect(Math.abs(c1 - c2)).toBeLessThanOrEqual(1);
    // All 11 columns including tok/s are unclipped at default right-pane width (zero horizontal scroll needed)
    expect(modelRowBefore.clipped).toBe(false);
    expect(modelSpeedBefore.clipped).toBe(false);
    expect(speedHdrBefore.clipped).toBe(false);
    expect(modelSpeedBefore.x + modelSpeedBefore.width).toBeLessThanOrEqual(cardBefore.x + cardBefore.width);
    expect(Math.abs(speedHdrBefore.x - modelSpeedBefore.x)).toBeLessThanOrEqual(0.5);
    // Card bottom border sits tightly flush against the last data row (no bottom whitespace stretch)
    const cardBottom = cardBefore.y + cardBefore.height;
    const bodyBottom = lastBody.y + lastBody.height;
    expect(Math.abs(cardBottom - (bodyBottom + 1))).toBeLessThanOrEqual(1.5);
  }

  // 8. Switching back to "审计" tab cleanly restores the focused ledger view
  await app.press("id:audit-tab-audit");
  expect(app.accessibility("id:audit-tab-audit")?.selected).toBe(true);
  expect(app.layout("id:audit-ledger")).not.toBeNull();
  await app.waitUntil(() => app.layout("id:audit-usage-cards") === null);
  expect(app.layout("id:audit-usage-cards")).toBeNull();
});

test("Audit filter rows (Object & Event): wrapped chips align left with 'All' and never clip at right edge", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1024,
    height: 800,
    platform: "windows",
  });

  await app.press("id:topbar-audit-btn");
  await app.waitUntil(() => app.layout("id:audit-filter-row") !== null);

  const scrollBox = app.layout("id:right-audit-scroll");
  const scopeLabel = app.layout("id:audit-filter-label-scope");
  const scopeChipsBox = app.layout("id:audit-filter-chips-scope");
  const scopeAll = app.layout("id:audit-filter-scope-all");
  const scopeSubagent = app.layout("id:audit-filter-scope-subagent");

  expect(scrollBox && scopeLabel && scopeChipsBox && scopeAll && scopeSubagent).toBeTruthy();
  if (scrollBox && scopeLabel && scopeChipsBox && scopeAll && scopeSubagent) {
    // Label column sits to the left of the chip column without overlap
    expect(scopeLabel.x + scopeLabel.width).toBeLessThanOrEqual(scopeChipsBox.x);
    expect(Math.abs(scopeAll.x - scopeChipsBox.x)).toBeLessThanOrEqual(1);
    expect(scopeChipsBox.x + scopeChipsBox.width).toBeLessThanOrEqual(scrollBox.x + scrollBox.width + 1);

    // Every scope chip stays inside the right-hand chip column (never wraps under "对象") and unclipped
    const scopeIds = [
      "audit-filter-scope-all",
      "audit-filter-scope-anna",
      "audit-filter-scope-bot-proj-app-core",
      "audit-filter-scope-bot-proj-api-service",
      "audit-filter-scope-bot-proj-win-ops",
      "audit-filter-scope-bot-proj-daily-brief",
      "audit-filter-scope-subagent",
    ];
    let wrappedCount = 0;
    const rowMinX = new Map<number, number>();
    for (const id of scopeIds) {
      const box = app.layout(`id:${id}`);
      expect(box).not.toBeNull();
      if (!box) continue;
      expect(box.x).toBeGreaterThanOrEqual(scopeAll.x - 1);
      expect(box.x + box.width).toBeLessThanOrEqual(scopeChipsBox.x + scopeChipsBox.width + 1);
      expect(box.x + box.width).toBeLessThanOrEqual(scrollBox.x + scrollBox.width + 1);
      expect(box.clipped).toBe(false);
      if (box.y > scopeAll.y + 4) wrappedCount++;
      const rowKey = Math.round(box.y);
      const prev = rowMinX.get(rowKey);
      rowMinX.set(rowKey, prev === undefined ? box.x : Math.min(prev, box.x));
    }
    expect(wrappedCount).toBeGreaterThan(0);
    for (const minX of rowMinX.values()) {
      expect(Math.abs(minX - scopeAll.x)).toBeLessThanOrEqual(1);
    }
  }

  // Event kind row uses the same 2-column aligned wrap layout
  const kindLabel = app.layout("id:audit-filter-label-kind");
  const kindChipsBox = app.layout("id:audit-filter-chips-kind");
  const kindAll = app.layout("id:audit-filter-kind-all");
  expect(scrollBox && kindLabel && kindChipsBox && kindAll).toBeTruthy();
  if (scrollBox && kindLabel && kindChipsBox && kindAll) {
    expect(kindLabel.x + kindLabel.width).toBeLessThanOrEqual(kindChipsBox.x);
    expect(Math.abs(kindAll.x - kindChipsBox.x)).toBeLessThanOrEqual(1);
    const kindIds = [
      "audit-filter-kind-all",
      "audit-filter-kind-thought",
      "audit-filter-kind-tool",
      "audit-filter-kind-warn",
    ];
    const rowMinX = new Map<number, number>();
    for (const id of kindIds) {
      const box = app.layout(`id:${id}`);
      expect(box).not.toBeNull();
      if (!box) continue;
      expect(box.x).toBeGreaterThanOrEqual(kindAll.x - 1);
      expect(box.x + box.width).toBeLessThanOrEqual(kindChipsBox.x + kindChipsBox.width + 1);
      expect(box.x + box.width).toBeLessThanOrEqual(scrollBox.x + scrollBox.width + 1);
      expect(box.clipped).toBe(false);
      const rowKey = Math.round(box.y);
      const prev = rowMinX.get(rowKey);
      rowMinX.set(rowKey, prev === undefined ? box.x : Math.min(prev, box.x));
    }
    for (const minX of rowMinX.values()) {
      expect(Math.abs(minX - kindAll.x)).toBeLessThanOrEqual(1);
    }
  }
});

test("C-114 chk_17 pure helpers: project roll-up pins ANNA first, caps at top 5, falls back to byScope, and balances column widths", () => {
  // 1. Project breakdown: ANNA pinned #1 + 6 projects -> returns exactly 5 rows (ANNA + top 4 by tokens/turns, no 'Other')
  const makeTurn = (
    id: string,
    scope: AgentTurnSummary["scope"],
    totalRead: number,
  ): AgentTurnSummary => ({
    turnId: id,
    scope,
    cli: "claude",
    modelId: "claude-opus-4-6",
    startedAt: NOW - 1000,
    endedAt: NOW,
    status: "ok",
    stepCount: 2,
    toolCallCount: 2,
    durationMs: 2000,
    usage: {
      inputTokens: 100,
      cacheCreationTokens: 0,
      cacheReadTokens: totalRead,
      outputTokens: 100,
      thinkingTokens: null,
    },
    cacheHitPct: 90,
  });

  const turns: AgentTurnSummary[] = [
    // ANNA has lowest consumption but MUST stay row #0
    makeTurn("t-anna", { kind: "anna", id: "anna", name: "ANNA", projectId: null }, 50),
    // Two workers under proj-anna -> rolled up together (3000 + 4000 = 7000)
    makeTurn("t-w1", { kind: "subagent", id: "sa-1", name: "UI-POLISH", projectId: "proj-anna" }, 3000),
    makeTurn("t-w2", { kind: "subagent", id: "sa-2", name: "FE-WORKER", projectId: "proj-anna" }, 4000),
    // 5 additional projects (total 6 projects + ANNA = 7 groups)
    makeTurn("t-p2", { kind: "subagent", id: "sa-3", name: "QM-DEV", projectId: "proj-qm" }, 9000),
    makeTurn("t-p3", { kind: "subagent", id: "sa-4", name: "SB-DEV", projectId: "proj-sb" }, 5000),
    makeTurn("t-p4", { kind: "subagent", id: "sa-5", name: "OPS-DEV", projectId: "proj-ops" }, 2000),
    makeTurn("t-p5", { kind: "subagent", id: "sa-6", name: "DOC-DEV", projectId: "proj-doc" }, 1000),
    makeTurn("t-p6", { kind: "subagent", id: "sa-7", name: "LAB-DEV", projectId: "proj-lab" }, 500),
  ];

  const projects = [
    { id: "proj-anna", name: "PROJECT ANNA" },
    { id: "proj-qm", name: "QuairMatrix" },
    { id: "proj-sb", name: "SkillBro" },
    { id: "proj-ops", name: "Win-Ops" },
    { id: "proj-doc", name: "Docs" },
    { id: "proj-lab", name: "Lab" },
  ];

  const stats = usageStatsOfTurns(turns, undefined, NOW);
  const top5 = resolveTopProjectBreakdownRows(stats, projects);
  expect(top5.length).toBe(5);
  expect(top5.map((r) => ({ kind: r.kind, name: r.name, turns: r.turns }))).toEqual([
    { kind: "anna", name: "ANNA", turns: 1 },
    { kind: "project", name: "QuairMatrix", turns: 1 },
    { kind: "project", name: "PROJECT ANNA", turns: 2 },
    { kind: "project", name: "SkillBro", turns: 1 },
    { kind: "project", name: "Win-Ops", turns: 1 },
  ]);

  // Legacy daemon fallback (byProject absent, only byScope present) produces identical top-5 ordering & roll-up
  const legacyTop5 = resolveTopProjectBreakdownRows({ byScope: stats.byScope }, projects);
  expect(legacyTop5.length).toBe(5);
  expect(legacyTop5.map((r) => ({ kind: r.kind, name: r.name, turns: r.turns }))).toEqual([
    { kind: "anna", name: "ANNA", turns: 1 },
    { kind: "project", name: "QuairMatrix", turns: 1 },
    { kind: "project", name: "PROJECT ANNA", turns: 2 },
    { kind: "project", name: "SkillBro", turns: 1 },
    { kind: "project", name: "Win-Ops", turns: 1 },
  ]);

  // 2. Column allocator: narrow stays at compact min width; default & wide fill exact innerWidth with zero right dead space
  expect(BREAKDOWN_MIN_TOTAL_W).toBeLessThanOrEqual(465);
  const narrow = computeBreakdownTableLayout(340);
  expect(narrow.totalW).toBe(BREAKDOWN_MIN_TOTAL_W);
  const defaultPane = computeBreakdownTableLayout(472);
  expect(defaultPane.totalW).toBe(472);
  const wide = computeBreakdownTableLayout(920);
  expect(wide.totalW).toBe(920);
  expect(wide.frozenW).toBeGreaterThan(narrow.frozenW);
  expect(wide.colWidths.every((w, i) => w >= narrow.colWidths[i]!)).toBe(true);

  // 3. Compact token formatting rounds uniformly to 1 decimal place
  expect(formatCompact(999)).toBe("999");
  expect(formatCompact(1_234)).toBe("1.2k");
  expect(formatCompact(12_340)).toBe("12.3k");
  expect(formatCompact(999_960)).toBe("1M");
  expect(formatCompact(1_350_000)).toBe("1.4M");
  expect(formatCompact(3_770_000)).toBe("3.8M");
  expect(formatCompact(6_690_000)).toBe("6.7M");
  expect(formatCompact(2_570_000_000)).toBe("2.6B");

  // 4. Total tokens tooltip includes full 5-part breakdown (input + output + thinking + cacheRead + cacheWrite)
  const sampleUsage = {
    inputTokens: 1_000,
    outputTokens: 500,
    thinkingTokens: 250,
    cacheReadTokens: 80_000,
    cacheCreationTokens: 4_000,
  };
  const zhTip = totalTokensTooltipLines("zh", sampleUsage);
  expect(zhTip[0]).toContain("85,750");
  expect(zhTip[1]).toBe("输入 1,000 · 输出 500 · 思考 250 · 缓存读 80,000 · 缓存写 4,000");
  const enTip = totalTokensTooltipLines("en", sampleUsage);
  expect(enTip[0]).toContain("85,750");
  expect(enTip[1]).toBe("In 1,000 · Out 500 · Think 250 · C.Read 80,000 · C.Write 4,000");
});

test("C-114 chk_17: Stats tab pins single-row 4-col KPI bar & breakdown headers, aligns columns pixel-for-pixel, and rolls up objects by project", async () => {
  // 1. Compact height viewport to verify only breakdown body scrolls vertically while KPI bar & headers stay pinned
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 620,
    platform: "windows",
  });

  await app.press("id:topbar-audit-btn");
  await app.press("id:audit-tab-stats");
  await app.waitUntil(() => app.layout("id:audit-breakdown-header-row") !== null);

  // Single-row 4-column KPI bar: all 4 columns sit on the exact same horizontal row and compact height (<= 92px)
  const kpiBar = app.layout("id:audit-usage-cards");
  const col1 = app.layout("id:audit-card-cache-hit");
  const col2 = app.layout("id:audit-card-total-tokens");
  const col3 = app.layout("id:audit-card-activity");
  const col4 = app.layout("id:audit-card-speed-duration");
  expect(kpiBar && col1 && col2 && col3 && col4).toBeTruthy();
  if (kpiBar && col1 && col2 && col3 && col4) {
    expect(kpiBar.height).toBeLessThanOrEqual(92);
    expect(kpiBar.height).toBeGreaterThanOrEqual(60);
    expect(Math.abs(col1.y - col2.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(col2.y - col3.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(col3.y - col4.y)).toBeLessThanOrEqual(1);
    expect(col1.x).toBeLessThan(col2.x);
    expect(col2.x).toBeLessThan(col3.x);
    expect(col3.x).toBeLessThan(col4.x);
  }
  // All 4 KPI sub-metrics remain rendered with zero data loss
  expect(app.layout("id:audit-card-cache-hit-sub")).not.toBeNull();
  expect(app.layout("id:audit-card-total-tokens-sub")).not.toBeNull();
  expect(app.layout("id:audit-card-tools")).not.toBeNull();
  expect(app.layout("id:audit-card-avg")).not.toBeNull();

  // Breakdown header vs body pixel alignment (no top title row; header starts directly at card top)
  expect(app.layout("id:audit-breakdown-toggle")).toBeNull();
  const filtersBefore = app.layout("id:audit-stats-filters");
  const kpiBefore = app.layout("id:audit-usage-cards");
  const headerRowBefore = app.layout("id:audit-breakdown-header-row");
  const headerFrozenBefore = app.layout("id:audit-breakdown-header-frozen");
  const bodyFrozenBefore = app.layout("id:audit-breakdown-frozen-col");
  const turnsHdrBefore = app.layout("id:audit-breakdown-col-hdr-turns");
  const turnsCellBefore = app.layout("id:audit-breakdown-model-claude-claude-opus-4-6-turns");
  const inputHdrBefore = app.layout("id:audit-breakdown-col-hdr-input");
  const inputCellBefore = app.layout("id:audit-breakdown-model-claude-claude-opus-4-6-input");
  const speedHdrBefore = app.layout("id:audit-breakdown-col-hdr-speed");
  const speedCellBefore = app.layout("id:audit-breakdown-model-claude-claude-opus-4-6-speed");
  const modelRowBefore = app.layout("id:audit-breakdown-model-claude-claude-opus-4-6");

  expect(
    filtersBefore &&
      kpiBefore &&
      headerRowBefore &&
      headerFrozenBefore &&
      bodyFrozenBefore &&
      turnsHdrBefore &&
      turnsCellBefore &&
      inputHdrBefore &&
      inputCellBefore &&
      speedHdrBefore &&
      speedCellBefore &&
      modelRowBefore,
  ).toBeTruthy();

  if (
    headerFrozenBefore &&
    bodyFrozenBefore &&
    turnsHdrBefore &&
    turnsCellBefore &&
    inputHdrBefore &&
    inputCellBefore &&
    speedHdrBefore &&
    speedCellBefore
  ) {
    expect(Math.abs(headerFrozenBefore.width - bodyFrozenBefore.width)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(turnsHdrBefore.x - turnsCellBefore.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(turnsHdrBefore.width - turnsCellBefore.width)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(inputHdrBefore.x - inputCellBefore.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(inputHdrBefore.width - inputCellBefore.width)).toBeLessThanOrEqual(0.5);
    expect(speedCellBefore.clipped).toBe(false);
    expect(Math.abs(speedHdrBefore.x - speedCellBefore.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(speedHdrBefore.width - speedCellBefore.width)).toBeLessThanOrEqual(0.5);
  }

  // Vertical scroll isolation: scrolling table body moves rows upward while filters, KPI bar & header row stay strictly pinned
  await app.scroll("id:audit-breakdown-vscroll", 120);
  const filtersAfterV = app.layout("id:audit-stats-filters");
  const kpiAfterV = app.layout("id:audit-usage-cards");
  const headerRowAfterV = app.layout("id:audit-breakdown-header-row");
  const modelRowAfterV = app.layout("id:audit-breakdown-model-claude-claude-opus-4-6");
  expect(filtersAfterV && kpiAfterV && headerRowAfterV && modelRowAfterV).toBeTruthy();
  if (
    filtersBefore &&
    filtersAfterV &&
    kpiBefore &&
    kpiAfterV &&
    headerRowBefore &&
    headerRowAfterV &&
    modelRowBefore &&
    modelRowAfterV
  ) {
    expect(Math.abs(filtersAfterV.y - filtersBefore.y)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(kpiAfterV.y - kpiBefore.y)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(headerRowAfterV.y - headerRowBefore.y)).toBeLessThanOrEqual(0.5);
    expect(modelRowAfterV.y).toBeLessThan(modelRowBefore.y - 20);
  }

  // Narrow viewport (< BREAKDOWN_MIN_TOTAL_W): horizontal scroll fallback keeps frozen col fixed & syncs header with body
  const narrowApp = await open("../../App.demo.tsx", {
    width: 1024,
    height: 760,
    platform: "windows",
  });
  await narrowApp.press("id:topbar-audit-btn");
  await narrowApp.press("id:audit-tab-stats");
  await narrowApp.waitUntil(() => narrowApp.layout("id:audit-breakdown-header-row") !== null);
  const narrowFrozenBefore = narrowApp.layout("id:audit-breakdown-frozen-col");
  await narrowApp.scroll("id:audit-breakdown-scroll", 240);
  const narrowFrozenAfter = narrowApp.layout("id:audit-breakdown-frozen-col");
  const narrowSpeedHdr = narrowApp.layout("id:audit-breakdown-col-hdr-speed");
  const narrowSpeedCell = narrowApp.layout("id:audit-breakdown-model-claude-claude-opus-4-6-speed");
  expect(narrowFrozenBefore && narrowFrozenAfter && narrowSpeedHdr && narrowSpeedCell).toBeTruthy();
  if (narrowFrozenBefore && narrowFrozenAfter && narrowSpeedHdr && narrowSpeedCell) {
    expect(narrowFrozenAfter.x).toBe(narrowFrozenBefore.x);
    expect(narrowSpeedCell.clipped).toBe(false);
    expect(Math.abs(narrowSpeedHdr.x - narrowSpeedCell.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(narrowSpeedHdr.width - narrowSpeedCell.width)).toBeLessThanOrEqual(0.5);
  }

  // Object breakdown section rolls up workers by project with ANNA pinned #1 (no raw worker row)
  const annaRow = app.layout("id:audit-breakdown-project-anna");
  const appCoreRow = app.layout("id:audit-breakdown-project-proj-app-core");
  expect(annaRow && appCoreRow).toBeTruthy();
  if (annaRow && appCoreRow) {
    expect(annaRow.y).toBeLessThan(appCoreRow.y);
  }
  expect(app.layout("id:audit-breakdown-project-w-1")).toBeNull();

  // 2. Wide viewport (2400px): table expands smoothly so rightmost `tok/s` sits flush with symmetric 12px right inset
  const wideApp = await open("../../App.demo.tsx", {
    width: 2400,
    height: 900,
    platform: "windows",
  });
  await wideApp.press("id:topbar-audit-btn");
  await wideApp.press("id:audit-tab-stats");
  await wideApp.waitUntil(() => wideApp.layout("id:audit-breakdown-header-row") !== null);

  const wideCard = wideApp.layout("id:audit-breakdown");
  const wideSpeedHdr = wideApp.layout("id:audit-breakdown-col-hdr-speed");
  const wideSpeedCell = wideApp.layout("id:audit-breakdown-model-claude-claude-opus-4-6-speed");
  expect(wideCard && wideSpeedHdr && wideSpeedCell).toBeTruthy();
  if (wideCard && wideSpeedHdr && wideSpeedCell) {
    expect(wideSpeedCell.clipped).toBe(false);
    expect(Math.abs(wideSpeedHdr.x - wideSpeedCell.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(wideSpeedHdr.width - wideSpeedCell.width)).toBeLessThanOrEqual(0.5);
    // Symmetric right margin: card right edge - 1px border - 12px padding === speed cell right edge
    const rightGap = wideCard.x + wideCard.width - (wideSpeedCell.x + wideSpeedCell.width);
    expect(Math.abs(rightGap - (BREAKDOWN_EDGE_PAD_X + 1))).toBeLessThanOrEqual(2);
  }
});
