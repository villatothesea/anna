import { effect, List, Scroll, signal, Text, untracked, View } from "nsh";
import type { JSX, ScrollEvent, ScrollRef, Signal } from "nsh";
import { Input, Tooltip } from "nsh/base";
import type { AnnaStore } from "../client/annaClient";
import {
  BREAKDOWN_PROJECT_ROW_LIMIT,
  computeCacheHitPct,
  formatCompact,
  formatInt,
  formatPct,
  formatTokPerSec,
  isAuditStatsFilterDefault,
  NONE,
  resolveTopProjectBreakdownRows,
  totalInputTokens,
  totalTokens,
} from "../client/auditUsage";
import { CLI_DRIVER_IDS } from "../../../../packages/shared/src/domain";
import { CLI_DISPLAY_NAME } from "../client/defaults";
import type {
  AgentTokenUsage,
  AgentTurnSummary,
  AuditKindFilter,
  AuditScopeFilter,
  AuditSubTabId,
  AuditTimeRange,
  AuditTraceEntry,
  AuditUsageAggregate,
  CliDriverId,
} from "../client/types";
import { t, type Locale, type NoParamTranslationKey } from "../i18n";
import {
  animateNextLayout,
  HOVER_TRANSITION,
  isAppMotionReduced,
  LAYOUT_FAST_TRANSITION,
} from "../theme/motion";
import { FONT_MONO, FONT_SANS, LAYOUT_SPACE, SPACE, floatingSurfaceStyle, type NordPalette, fs } from "../theme/nord";
import { AnnaSpinner } from "./AnnaSpinner";
import { ProviderLogo, SolarIcon } from "./Icons";
import {
  createSlidingTabs,
  segmentedLabelColorTransition,
  segmentedThumbRadius,
  segmentedTrackRadius,
  SlidingSlotActiveContext,
  SlidingTabContent,
  SlidingTabStrip,
  type SlidingTabDef,
} from "./SlidingTabs";
import {
  formatClock,
  formatDurationMs,
  traceKindColor,
  traceKindLabel,
  traceStatusColor,
  traceStatusLabel,
  traceTitle,
  TraceStepBody,
} from "./TraceViews";
import { glideScroll } from "../theme/glideScroll";

interface AuditSubTabDef extends SlidingTabDef<AuditSubTabId> {
  labelKey: NoParamTranslationKey;
}

const AUDIT_SUB_TABS: readonly AuditSubTabDef[] = [
  { id: "audit", labelKey: "audit.tabAudit", testID: "audit-tab-audit" },
  { id: "stats", labelKey: "audit.tabStats", testID: "audit-tab-stats" },
];

const KIND_FILTERS: readonly { id: AuditKindFilter; labelKey: NoParamTranslationKey }[] = [
  { id: "all", labelKey: "audit.filterAll" },
  { id: "thought", labelKey: "trace.kindThought" },
  { id: "tool", labelKey: "trace.kindTool" },
  { id: "warn", labelKey: "trace.kindWarn" },
];

const RANGE_FILTERS: readonly { id: AuditTimeRange; labelKey: NoParamTranslationKey }[] = [
  { id: "all", labelKey: "audit.rangeAll" },
  { id: "today", labelKey: "audit.rangeToday" },
  { id: "7d", labelKey: "audit.range7d" },
  { id: "30d", labelKey: "audit.range30d" },
];

const CLI_FILTERS: readonly CliDriverId[] = CLI_DRIVER_IDS;

function sanitizeTestIdToken(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "default";
}

/** How many ledger rows are drawn at once (the live buffer itself is capped in the store). */
const LEDGER_RENDER_LIMIT = 300;
/** A collapsed ledger row's height (one 11–12px mono line + 4px vertical padding + 1px rule). */
const AUDIT_LEDGER_ROW_ESTIMATE = 25;

/**
 * Right-pane Audit panel split into two SlidingTabs:
 * 1. `审计` (default): single-line monospace telemetry bar + object/kind filters + live trace ledger.
 * 2. `统计`: multi-dimensional usage & performance analytics (time range / CLI / scope / model /
 *    keyword search + metric cards + frozen-first-column by-model / by-CLI / by-object breakdown).
 */
export function SettingsAuditTab(props: { store: AnnaStore; palette: () => NordPalette }) {
  const { store } = props;
  const activeTab = signal<AuditSubTabId>("audit");
  const expandedId = signal<string | null>(null);

  // Opening the panel: fresh totals + newest history page (no-op in demo / offline).
  untracked(() => store.openAuditView());

  const auditTabs = createSlidingTabs({
    tabs: () => AUDIT_SUB_TABS,
    active: () => activeTab(),
    onChange: (id) => {
      activeTab.set(id);
      if (id === "stats") {
        store.refreshFilteredAuditStats();
      }
    },
    ttlKeepAliveIds: ["audit", "stats"],
    lazyIndicator: true,
  });

  const runningCount = () => store.auditStats().runningTurns.length;
  const rows = () => store.filteredAuditEntries().slice(0, LEDGER_RENDER_LIMIT);

  const scopeFilters = () => {
    const loc = store.locale();
    const out: { id: AuditScopeFilter; label: string }[] = [
      { id: "all", label: t(loc, "audit.filterAll") },
      { id: "anna", label: t(loc, "audit.filterAnna") },
    ];
    for (const p of store.activeProjects()) {
      out.push({ id: `bot:${p.id}`, label: p.name });
    }
    out.push({ id: "subagent", label: t(loc, "audit.filterSubagents") });
    return out;
  };

  const filterChip = (opts: {
    testID: string;
    label: () => string;
    active: () => boolean;
    onPress: () => void;
  }) => (
    <View
      role="button"
      testID={opts.testID}
      accessibilityState={{ selected: opts.active() }}
      onPress={opts.onPress}
      hoverStyle={opts.active() ? undefined : { backgroundColor: props.palette().bgHover }}
      style={{
        ...HOVER_TRANSITION,
        maxWidth: "100%",
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderWidth: 1,
        borderColor: opts.active() ? props.palette().lineDefault : "transparent",
        borderRadius: props.palette().radius.pill,
        backgroundColor: opts.active() ? props.palette().bgFloatingPane : "transparent",
        boxShadow: opts.active() ? props.palette().shadowCard : undefined,
        cursor: "pointer",
      }}
    >
      <Text
        style={{
          fontFamily: FONT_SANS,
          fontSize: fs(11),
          fontWeight: opts.active() ? "700" : "500",
          color: opts.active() ? props.palette().textPrimary : props.palette().textSecondary,
          numberOfLines: 1,
        }}
      >
        {opts.label()}
      </Text>
    </View>
  );

  const sep = () => (
    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textFaint }}>·</Text>
  );

  return (
    <View
      testID="settings-audit-panel"
      style={{
        flex: 1,
        minHeight: 0,
        flexDirection: "column",
        backgroundColor: "transparent",
      }}
    >
      {/* Clean Zero-Padding Segmented Sub-Tab Bar (flush full-height gliding thumb) */}
      <View
        style={{
          paddingHorizontal: LAYOUT_SPACE.paneHeaderPadX,
          paddingTop: SPACE[1],
          paddingBottom: SPACE[2],
          flexShrink: 0,
        }}
      >
        <View
          testID="audit-tabs-track"
          style={{
            flexDirection: "row",
            alignItems: "center",
            padding: 0,
            backgroundColor:
              props.palette().mode === "light"
                ? props.palette().bgSurface
                : props.palette().bgInput,
            borderWidth: 1,
            borderColor: props.palette().lineSubtle,
            borderRadius: segmentedTrackRadius(props.palette()),
          }}
        >
          <SlidingTabStrip
            controller={auditTabs}
            variant="pill"
            testID="audit-tabs-strip"
            indicatorTestID="audit-tabs-indicator"
            indicatorColor={() => props.palette().structuralActionBg}
            indicatorStyle={{
              backgroundColor: props.palette().structuralActionBg,
              borderRadius: segmentedThumbRadius(props.palette()),
              boxShadow: props.palette().shadowCard,
            }}
            style={{
              flex: 1,
              minWidth: 0,
              alignItems: "stretch",
              justifyContent: "flex-start",
              gap: 0,
            }}
            itemHoverStyle={{ backgroundColor: props.palette().bgHover }}
            itemStyle={(_tab, selected) => {
              const isZh = store.locale() === "zh";
              const zhMinWidth = Math.ceil((4 * fs(11) + SPACE[2] * 2) / SPACE[1]) * SPACE[1];
              return {
                flex: 1,
                flexShrink: 1,
                minWidth: isZh ? zhMinWidth : 0,
                alignItems: "center",
                justifyContent: "center",
                paddingHorizontal: SPACE[2],
                paddingVertical: 6,
                borderRadius: segmentedThumbRadius(props.palette()),
                backgroundColor:
                  selected && auditTabs.indicator() === null
                    ? props.palette().structuralActionBg
                    : "transparent",
                boxShadow:
                  selected && auditTabs.indicator() === null
                    ? props.palette().shadowCard
                    : undefined,
              };
            }}
            renderTab={(tab, selected) => (
              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  fontWeight: "600",
                  color: selected()
                    ? props.palette().structuralActionFg
                    : props.palette().textMuted,
                  ...segmentedLabelColorTransition(isAppMotionReduced()),
                  numberOfLines: 1,
                }}
              >
                {t(store.locale(), tab().labelKey)}
              </Text>
            )}
          />
        </View>
      </View>

      {/* Independent sliding content area below the pinned tab strip */}
      <SlidingTabContent
        controller={auditTabs}
        slotBackgroundColor={() => props.palette().bgFloatingPane}
        testID="audit-tab-body"
        slotTestID={(id) => `audit-tab-slot-${id}`}
        renderContent={(slotTab) =>
          slotTab === "audit" ? (
            /* TAB 1: AUDIT (default) — Pinned telemetry bar + filters + ledger header; only ledger rows scroll */
            <View
              testID="audit-tab-panel-audit"
              style={{
                flex: 1,
                minHeight: 0,
                minWidth: 0,
                flexDirection: "column",
                paddingHorizontal: 8,
                paddingTop: 12,
                paddingBottom: 12,
                gap: 12,
              }}
            >
              {/* One-line monospace telemetry bar (pinned) */}
              <View
                testID="audit-telemetry-bar"
                style={{
                  flexShrink: 0,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 7,
                  minWidth: 0,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  backgroundColor: props.palette().bgSurface,
                  borderWidth: 1,
                  borderColor: props.palette().lineSubtle,
                  borderRadius: props.palette().radius.md,
                }}
              >
                <If
                  when={runningCount() > 0}
                  else={
                    <View
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: 999,
                        marginHorizontal: 2,
                        backgroundColor: props.palette().textFaint,
                      }}
                    />
                  }
                >
                  <AnnaSpinner size={11} testID="audit-running-spinner" />
                </If>
                <Text
                  testID="audit-stat-running"
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(12),
                    fontWeight: "700",
                    color: runningCount() > 0 ? props.palette().textPrimary : props.palette().textMuted,
                  }}
                >
                  {t(store.locale(), "audit.statRunning", { count: runningCount() })}
                </Text>
                {sep()}
                <Text testID="audit-stat-turns" style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textSecondary }}>
                  {t(store.locale(), "audit.statTurns", { count: store.auditStats().totalTurns })}
                </Text>
                {sep()}
                <Text testID="audit-stat-tools" style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textSecondary }}>
                  {t(store.locale(), "audit.statTools", { count: store.auditStats().totalToolCalls })}
                </Text>
                {sep()}
                <Text
                  testID="audit-stat-last"
                  style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textSecondary, flexShrink: 1, numberOfLines: 1 }}
                >
                  {t(store.locale(), "audit.statLast", {
                    duration: formatDurationMs(store.auditStats().lastTurnDurationMs),
                  })}
                </Text>
                {sep()}
                {/* Prompt-cache hit rate (overall, from `audit.stats`); breakdown in the tooltip */}
                <View
                  testID="audit-stat-cache"
                  tooltip={auditTooltip(props.palette, () => cacheBreakdownLines(store.locale(), store.auditStats().usageTotals))}
                >
                  <Text
                    testID="audit-stat-cache-text"
                    style={{ fontFamily: FONT_MONO, fontSize: fs(12), fontVariant: ["tabular-nums"], color: props.palette().textSecondary, numberOfLines: 1 }}
                  >
                    {t(store.locale(), "audit.statCacheHit", { pct: formatPct(store.auditStats().cacheHitPct) })}
                  </Text>
                </View>
                <View style={{ flex: 1 }} />
                <View
                  role="button"
                  testID="audit-refresh-btn"
                  accessibilityLabel={t(store.locale(), "common.refresh")}
                  accessibilityState={{ disabled: store.auditLoading() }}
                  onPress={() => {
                    if (!store.auditLoading()) store.openAuditView();
                  }}
                  hoverStyle={store.auditLoading() ? undefined : { backgroundColor: props.palette().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    width: 26,
                    height: 26,
                    alignItems: "center",
                    justifyContent: "center",
                    borderRadius: props.palette().radius.md,
                    opacity: store.auditLoading() ? 0.65 : 1,
                    cursor: store.auditLoading() ? "default" : "pointer",
                    flexShrink: 0,
                  }}
                >
                  <If
                    when={store.auditLoading()}
                    else={<SolarIcon name="refresh" size={12} color={props.palette().textSecondary} />}
                  >
                    <AnnaSpinner size={12} testID="audit-refresh-spinner" />
                  </If>
                </View>
              </View>

              {/* Compact filter row (pinned): object × event kind */}
              <View testID="audit-filter-row" style={{ flexShrink: 0, gap: 6, minWidth: 0 }}>
                <View testID="audit-filter-row-scope" style={{ flexDirection: "row", alignItems: "flex-start", gap: 6, minWidth: 0 }}>
                  <Text
                    testID="audit-filter-label-scope"
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11),
                      fontWeight: "700",
                      color: props.palette().textFaint,
                      width: 44,
                      flexShrink: 0,
                      paddingTop: 4,
                    }}
                  >
                    {t(store.locale(), "audit.filterObject")}
                  </Text>
                  <View
                    testID="audit-filter-chips-scope"
                    style={{ flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 5 }}
                  >
                    <Each of={scopeFilters()} key={(f) => f.id}>
                      {(f) =>
                        filterChip({
                          testID: `audit-filter-scope-${f().id.replace(":", "-")}`,
                          label: () => f().label,
                          active: () => store.auditScopeFilter() === f().id,
                          onPress: () => store.setAuditScopeFilter(f().id),
                        })
                      }
                    </Each>
                  </View>
                </View>
                <View testID="audit-filter-row-kind" style={{ flexDirection: "row", alignItems: "flex-start", gap: 6, minWidth: 0 }}>
                  <Text
                    testID="audit-filter-label-kind"
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11),
                      fontWeight: "700",
                      color: props.palette().textFaint,
                      width: 44,
                      flexShrink: 0,
                      paddingTop: 4,
                    }}
                  >
                    {t(store.locale(), "audit.filterKind")}
                  </Text>
                  <View
                    testID="audit-filter-chips-kind"
                    style={{ flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 5 }}
                  >
                    <Each of={KIND_FILTERS} key={(f) => f.id}>
                      {(f) =>
                        filterChip({
                          testID: `audit-filter-kind-${f().id}`,
                          label: () => t(store.locale(), f().labelKey),
                          active: () => store.auditKindFilter() === f().id,
                          onPress: () => store.setAuditKindFilter(f().id),
                        })
                      }
                    </Each>
                  </View>
                </View>
              </View>

              {/* Live trace ledger card: pinned header + independently scrollable body */}
              <View
                testID="audit-ledger"
                style={{
                  flex: 1,
                  minHeight: 0,
                  minWidth: 0,
                  flexDirection: "column",
                  borderWidth: 1,
                  borderColor: props.palette().lineSubtle,
                  borderRadius: props.palette().radius.md,
                }}
              >
                <View
                  testID="audit-ledger-header"
                  style={{
                    flexShrink: 0,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 8,
                    paddingVertical: 5,
                    backgroundColor: props.palette().bgHeader,
                    borderTopLeftRadius: Math.max(0, props.palette().radius.md - 1),
                    borderTopRightRadius: Math.max(0, props.palette().radius.md - 1),
                    borderBottomWidth: 1,
                    borderBottomColor: props.palette().lineSubtle,
                  }}
                >
                  <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), fontWeight: "700", color: props.palette().textMuted }}>
                    {t(store.locale(), "audit.ledger")}
                  </Text>
                  <Text testID="audit-ledger-count" style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textFaint }}>
                    {t(store.locale(), "audit.count", { count: store.filteredAuditEntries().length })}
                  </Text>
                </View>

                <Scroll
                  {...glideScroll()}
                  testID={slotTab === activeTab() ? "right-audit-scroll" : `right-audit-scroll-${slotTab}`}
                  style={{ flex: 1, minHeight: 0 }}
                  contentStyle={{ minWidth: 0 }}
                >
                  <If
                    when={rows().length > 0}
                    else={
                      <View testID="audit-empty" style={{ paddingHorizontal: 10, paddingVertical: 14 }}>
                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textMuted }}>
                          {store.auditLoading() ? t(store.locale(), "audit.loading") : t(store.locale(), "audit.empty")}
                        </Text>
                      </View>
                    }
                  >
                    <AuditLedgerRows
                      rows={rows}
                      store={store}
                      palette={props.palette}
                      expandedId={expandedId}
                    />
                  </If>

                  <If when={store.auditHasMore()}>
                    <View
                      role="button"
                      testID="audit-load-older"
                      onPress={() => store.loadAuditHistory(true)}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={{
                        ...HOVER_TRANSITION,
                        alignItems: "center",
                        paddingVertical: 6,
                        borderRadius: props.palette().radius.sm,
                        backgroundColor: props.palette().bgHeader,
                        cursor: "pointer",
                      }}
                    >
                      <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textSecondary }}>
                        {store.auditLoading() ? t(store.locale(), "audit.loading") : t(store.locale(), "audit.loadOlder")}
                      </Text>
                    </View>
                  </If>
                </Scroll>
              </View>
            </View>
          ) : (
            /* TAB 2: STATS — Pinned filters + single-row KPI bar + breakdown card with sticky header & scrollable body */
            <View
              testID="audit-tab-panel-stats"
              style={{
                flex: 1,
                minHeight: 0,
                minWidth: 0,
                flexDirection: "column",
                paddingHorizontal: 8,
                paddingTop: 12,
                paddingBottom: 12,
                gap: 10,
              }}
            >
              <AuditStatsFilterBar
                store={store}
                palette={props.palette}
                scopeFilters={scopeFilters}
                filterChip={filterChip}
              />
              <AuditUsageCards store={store} palette={props.palette} />
              <AuditUsageBreakdown store={store} palette={props.palette} />
            </View>
          )
        }
      />
    </View>
  );
}

function AuditStatsFilterBar(props: {
  store: AnnaStore;
  palette: () => NordPalette;
  scopeFilters: () => { id: AuditScopeFilter; label: string }[];
  filterChip: (opts: {
    testID: string;
    label: () => string;
    active: () => boolean;
    onPress: () => void;
  }) => JSX.Element;
}) {
  const { store } = props;
  const loc = () => store.locale();
  const filter = () => store.auditStatsFilter();
  const isDefault = () => isAuditStatsFilterDefault(filter());
  const stats = () => store.filteredAuditStats();
  const filtersExpanded = signal(false);
  const activeExtraFilterCount = () => {
    const f = filter();
    let count = 0;
    if (f.cli !== "all") count += 1;
    if (f.scope !== "all") count += 1;
    if (f.modelId !== "all") count += 1;
    return count;
  };

  const modelChips = () => {
    const raw =
      stats().availableModels && stats().availableModels!.length > 0
        ? stats().availableModels!
        : store.auditStats().availableModels ?? [];
    const seen = new Set<string>(raw);
    const curModel = filter().modelId;
    if (curModel !== "all" && curModel.trim()) seen.add(curModel.trim());
    const models = Array.from(seen).sort((a, b) => a.localeCompare(b));
    return [
      { id: "all", label: t(loc(), "audit.filterAll"), testID: "audit-stats-model-all" },
      ...models.map((m) => ({
        id: m,
        label: m,
        testID: `audit-stats-model-${sanitizeTestIdToken(m)}`,
      })),
    ];
  };

  const cliChips = () => [
    { id: "all" as const, label: t(loc(), "audit.filterAll") },
    ...CLI_FILTERS.map((id) => ({ id, label: CLI_DISPLAY_NAME[id] })),
  ];

  return (
    <View
      testID="audit-stats-filters"
      style={{
        flexShrink: 0,
        gap: 5,
        padding: 7,
        backgroundColor: props.palette().bgSurface,
        borderWidth: 1,
        borderColor: props.palette().lineSubtle,
        borderRadius: props.palette().radius.md,
      }}
    >
      {/* Search box + Reset + Refresh */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <View
          style={{
            flex: 1,
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 8,
            paddingVertical: 4,
            backgroundColor: props.palette().bgInput,
            borderWidth: 1,
            borderColor: filter().query.trim() ? props.palette().lineStrong : props.palette().lineSubtle,
            borderRadius: props.palette().radius.sm,
          }}
        >
          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textFaint }}>/</Text>
          <Input
            testID="audit-stats-search"
            value={filter().query}
            placeholder={t(loc(), "audit.searchPlaceholder")}
            onChange={(e) => store.setAuditStatsFilter({ query: e.value })}
            style={{
              flex: 1,
              minWidth: 0,
              fontFamily: FONT_MONO,
              fontSize: fs(12),
              color: props.palette().textPrimary,
              placeholderColor: props.palette().textFaint,
              minHeight: 16,
              borderWidth: 0,
            }}
          />
          <If when={filter().query.length > 0}>
            <View
              role="button"
              testID="audit-stats-search-clear"
              onPress={() => store.setAuditStatsFilter({ query: "" })}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{ ...HOVER_TRANSITION, padding: 2, cursor: "pointer" }}
            >
              <SolarIcon name="close" size={10} color={props.palette().textSecondary} />
            </View>
          </If>
        </View>
        <View
          role="button"
          testID="audit-stats-reset"
          accessibilityState={{ disabled: isDefault() }}
          onPress={() => store.resetAuditStatsFilter()}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{
            ...HOVER_TRANSITION,
            flexShrink: 0,
            paddingHorizontal: 9,
            paddingVertical: 5,
            borderWidth: 1,
            borderColor: props.palette().lineSubtle,
            borderRadius: props.palette().radius.pill,
            backgroundColor: isDefault() ? props.palette().bgHeader : props.palette().bgActive,
            cursor: "pointer",
          }}
        >
          <Text
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(11),
              fontWeight: isDefault() ? "400" : "700",
              color: isDefault() ? props.palette().textMuted : props.palette().accentText,
              numberOfLines: 1,
            }}
          >
            {t(loc(), "audit.resetFilters")}
          </Text>
        </View>
        <View
          role="button"
          testID="audit-stats-refresh"
          accessibilityLabel={t(loc(), "common.refresh")}
          accessibilityState={{ disabled: store.auditStatsLoading() }}
          onPress={() => {
            if (store.auditStatsLoading()) return;
            store.refreshAuditStats();
            store.refreshFilteredAuditStats({ force: true });
          }}
          hoverStyle={store.auditStatsLoading() ? undefined : { backgroundColor: props.palette().bgHover }}
          style={{
            ...HOVER_TRANSITION,
            width: 26,
            height: 26,
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
            borderWidth: 1,
            borderColor: props.palette().lineSubtle,
            borderRadius: props.palette().radius.md,
            backgroundColor: props.palette().bgHeader,
            opacity: store.auditStatsLoading() ? 0.65 : 1,
            cursor: store.auditStatsLoading() ? "default" : "pointer",
          }}
        >
          <If
            when={store.auditStatsLoading()}
            else={<SolarIcon name="refresh" size={12} color={props.palette().textSecondary} />}
          >
            <AnnaSpinner size={12} testID="audit-stats-refresh-spinner" />
          </If>
        </View>
      </View>

      {/* Time range chips + Collapsible Multi-Dim Filter Drawer Toggle (C-165 P1-2) */}
      <View testID="audit-stats-row-range" style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text
          style={{
            fontFamily: FONT_MONO,
            fontSize: fs(11),
            fontWeight: "700",
            color: props.palette().textFaint,
            width: 44,
            flexShrink: 0,
          }}
        >
          {t(loc(), "audit.filterRange")}
        </Text>
        <View
          testID="audit-stats-chips-range"
          style={{ flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 5 }}
        >
          <Each of={RANGE_FILTERS} key={(r) => r.id}>
            {(r) =>
              props.filterChip({
                testID: `audit-stats-range-${r().id}`,
                label: () => t(loc(), r().labelKey),
                active: () => filter().range === r().id,
                onPress: () => store.setAuditStatsFilter({ range: r().id }),
              })
            }
          </Each>
        </View>
        <View
          role="button"
          testID="audit-stats-filters-toggle"
          accessibilityState={{ expanded: filtersExpanded() }}
          onPress={() => filtersExpanded.update((v) => !v)}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{
            ...HOVER_TRANSITION,
            flexShrink: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            paddingHorizontal: 8,
            paddingVertical: 4,
            borderRadius: props.palette().radius.pill,
            borderWidth: 1,
            borderColor:
              activeExtraFilterCount() > 0 || filtersExpanded()
                ? props.palette().accent
                : props.palette().lineSubtle,
            backgroundColor:
              activeExtraFilterCount() > 0 || filtersExpanded()
                ? props.palette().accentTint
                : props.palette().bgHeader,
            cursor: "pointer",
          }}
        >
          <Text
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(10.5),
              fontWeight: activeExtraFilterCount() > 0 ? "700" : "500",
              color:
                activeExtraFilterCount() > 0 || filtersExpanded()
                  ? props.palette().accentText
                  : props.palette().textSecondary,
              numberOfLines: 1,
            }}
          >
            {activeExtraFilterCount() > 0
              ? t(loc(), "audit.filtersActiveBadge", { count: activeExtraFilterCount() })
              : t(loc(), "audit.filtersToggle")}
          </Text>
          <View style={{ rotate: filtersExpanded() ? "180deg" : "0deg" }}>
            <SolarIcon
              name="chevron-down"
              size={10}
              color={
                activeExtraFilterCount() > 0 || filtersExpanded()
                  ? props.palette().accentText
                  : props.palette().textMuted
              }
            />
          </View>
        </View>
      </View>

      {/* Collapsible CLI / Scope / Model multi-dimensional filter drawer */}
      <If when={filtersExpanded()}>
        <View testID="audit-stats-extra-filters" style={{ gap: 5, paddingTop: 2 }}>
          {/* CLI chips */}
          <View testID="audit-stats-row-cli" style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(11),
                fontWeight: "700",
                color: props.palette().textFaint,
                width: 44,
                flexShrink: 0,
                paddingTop: 4,
              }}
            >
              {t(loc(), "audit.filterCli")}
            </Text>
            <View
              testID="audit-stats-chips-cli"
              style={{ flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 5 }}
            >
              <Each of={cliChips()} key={(c) => c.id}>
                {(c) =>
                  props.filterChip({
                    testID: `audit-stats-cli-${c().id}`,
                    label: () => c().label,
                    active: () => filter().cli === c().id,
                    onPress: () => store.setAuditStatsFilter({ cli: c().id }),
                  })
                }
              </Each>
            </View>
          </View>

          {/* Object / scope chips */}
          <View testID="audit-stats-row-scope" style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(11),
                fontWeight: "700",
                color: props.palette().textFaint,
                width: 44,
                flexShrink: 0,
                paddingTop: 4,
              }}
            >
              {t(loc(), "audit.filterObject")}
            </Text>
            <View
              testID="audit-stats-chips-scope"
              style={{ flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 5 }}
            >
              <Each of={props.scopeFilters()} key={(s) => s.id}>
                {(s) =>
                  props.filterChip({
                    testID: `audit-stats-scope-${s().id.replace(":", "-")}`,
                    label: () => s().label,
                    active: () => filter().scope === s().id,
                    onPress: () => store.setAuditStatsFilter({ scope: s().id }),
                  })
                }
              </Each>
            </View>
          </View>

          {/* Model chips (dynamically populated from seen models) */}
          <View testID="audit-stats-row-model" style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(11),
                fontWeight: "700",
                color: props.palette().textFaint,
                width: 44,
                flexShrink: 0,
                paddingTop: 4,
              }}
            >
              {t(loc(), "audit.filterModel")}
            </Text>
            <View
              testID="audit-stats-chips-model"
              style={{ flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 5 }}
            >
              <Each of={modelChips()} key={(m) => m.id}>
                {(m) =>
                  props.filterChip({
                    testID: m().testID,
                    label: () => m().label,
                    active: () => filter().modelId === m().id,
                    onPress: () => store.setAuditStatsFilter({ modelId: m().id }),
                  })
                }
              </Each>
            </View>
          </View>
        </View>
      </If>

      {/* Matched summary strip */}
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: 2 }}>
        <Text
          testID="audit-stats-matched-summary"
          style={{ ...TABULAR, fontSize: fs(11), color: props.palette().textMuted }}
        >
          {t(loc(), "audit.statsSummary", {
            turns: stats().overall?.turns ?? stats().totalTurns,
            tools: stats().overall?.toolCalls ?? stats().totalToolCalls,
          })}
        </Text>
        <If when={store.auditStatsLoading()}>
          <AnnaSpinner size={10} testID="audit-stats-loading-spinner" />
        </If>
      </View>
    </View>
  );
}

/**
 * Column geometry for each row in the right-pane Execution Ledger (`AuditLedgerRow`).
 *
 * Tuned so:
 * - `time` (`HH:MM:SS`, 8 mono chars) never truncates (`flexShrink: 0`, tabular-nums).
 * - `agent` comfortably shows typical 18–24 char worker codes (e.g. `FE-BRIEFING-BTN-COLOR`,
 *   `FE-CHAT-PERF-OPT`, `FE-SETTINGS-COMPACT`, `SCRIPT-WORKBENCH`) at regular pane widths,
 *   while degrading gracefully via `flexShrink: 1, minWidth: 0` when the pane is narrowed.
 * - `kind` tightly fits localized kind labels (`工具`/`思考` in zh, `Tool`/`Thinking` in en)
 *   without leaving dead whitespace.
 * - `tool` takes the remaining flexible width (`flexGrow: 1, flexShrink: 1, minWidth: 0`) so it
 *   neither crowds the time/agent columns nor leaves huge unused gaps.
 * - `status` & `duration` stay right-aligned and non-shrinking (`flexShrink: 0`).
 */
export interface AuditLedgerColumnWidths {
  readonly gap: number;
  readonly timeWidth: number;
  readonly agentFlexBasis: number;
  readonly kindWidth: number;
  readonly toolFlexBasis: number;
  readonly statusWidth: number;
  readonly durationWidth: number;
}

export function getAuditLedgerColumns(locale: Locale): AuditLedgerColumnWidths {
  const timeWidth = Math.max(62, Math.ceil(fs(11) * 8 * 0.68) + 4);
  return {
    gap: 6,
    timeWidth,
    agentFlexBasis: 152,
    kindWidth: locale === "zh" ? 28 : 56,
    toolFlexBasis: 66,
    statusWidth: locale === "zh" ? 38 : 48,
    durationWidth: 46,
  };
}

/** The heavy fields of a ledger step, fetched on expand when the list carried only its summary. */
type AuditItemDetail = Partial<Pick<AuditTraceEntry["item"], "args" | "result" | "detail" | "title">>;

/** Bounded cache of fetched step details (by item id), shared by every ledger row. */
const AUDIT_DETAIL_CACHE_CAP = 200;
const auditDetailCache = signal<Record<string, AuditItemDetail>>({});
const auditDetailRequested = new Set<string>();

function pickAuditDetail(raw: unknown): AuditItemDetail | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const nested = (r.entry as Record<string, unknown> | undefined)?.item ?? r.item ?? r;
  if (!nested || typeof nested !== "object") return null;
  const n = nested as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : v == null ? undefined : JSON.stringify(v));
  const out: AuditItemDetail = { args: str(n.args), result: str(n.result), detail: str(n.detail) };
  if (!out.args && !out.result && !out.detail) return null;
  // Slim rows cap the title at one line (`AUDIT_SUMMARY_TITLE_MAX`); the detail carries it whole.
  if (typeof n.title === "string" && n.title) out.title = n.title;
  return out;
}

/**
 * C-050 · Expanding a ledger row whose list item came as a summary only (the slim / compact
 * `audit.list`, `hasDetail: true`) fetches that one step by id (`audit.getDetail`, else its
 * `audit.get` alias); items that already carry `args` / `result` show at once, and a summary row
 * flagged `hasDetail: false` has nothing to fetch — so it works against old and slim daemons alike.
 */
function ensureAuditDetail(store: AnnaStore, item: AuditTraceEntry["item"]): void {
  if (item.args || item.result || item.hasDetail === false || auditDetailRequested.has(item.id)) return;
  if (untracked(auditDetailCache)[item.id]) return;
  auditDetailRequested.add(item.id);
  void (async () => {
    const params = item.turnId ? { id: item.id, turnId: item.turnId } : { id: item.id };
    for (const method of ["audit.getDetail", "audit.get"] as const) {
      try {
        const detail = pickAuditDetail(await store.client.callRpc<unknown>(method, params));
        if (!detail) continue;
        auditDetailCache.update((prev) => {
          const keys = Object.keys(prev);
          const next: Record<string, AuditItemDetail> = {};
          for (const k of keys.slice(Math.max(0, keys.length - AUDIT_DETAIL_CACHE_CAP + 1))) next[k] = prev[k]!;
          next[item.id] = detail;
          return next;
        });
        return;
      } catch {
        // try the next method name (older / newer daemon)
      }
    }
    auditDetailRequested.delete(item.id);
  })();
}

/** Rows rendered eagerly: about one 900px viewport of collapsed rows (what a cold open shows). */
const AUDIT_LEDGER_EAGER_ROWS = 32;

/**
 * C-050 · The ledger: the first screenful renders eagerly (it is what slides in), the rest is a
 * native virtualized `<List viewport="parent">` in the slot's Scroll, realized only once the slot
 * settled (so its progressive fill never lands mid-glide), and recycled as it scrolls. A cold Audit
 * open no longer mounts all 300 rows. Row state is the shared `expandedId`, so recycling is safe.
 */
function AuditLedgerRows(props: {
  rows: () => AuditTraceEntry[];
  store: AnnaStore;
  palette: () => NordPalette;
  expandedId: Signal<string | null>;
}) {
  const slot = SlidingSlotActiveContext();
  let settledOnce = false;
  const tailReady = () => {
    if (!slot.isSlotGliding() && !slot.isSlotHidden()) settledOnce = true;
    return settledOnce;
  };
  const head = () => props.rows().slice(0, AUDIT_LEDGER_EAGER_ROWS);
  const tail = () => props.rows().slice(AUDIT_LEDGER_EAGER_ROWS);
  const renderRow = (entryAccessor: () => AuditTraceEntry) => (
    <AuditLedgerRow
      entry={entryAccessor}
      store={props.store}
      palette={props.palette}
      expanded={() => props.expandedId() === entryAccessor().item.id}
      onToggle={() => {
        animateNextLayout(LAYOUT_FAST_TRANSITION);
        const id = entryAccessor().item.id;
        props.expandedId.set(props.expandedId() === id ? null : id);
      }}
    />
  );
  return (
    <View style={{ minWidth: 0 }}>
      <Each of={head()} key={(e) => e.item.id}>
        {(entryAccessor) => renderRow(entryAccessor)}
      </Each>
      <If when={tailReady() && tail().length > 0}>
        <List
          viewport="parent"
          testID="audit-ledger-list"
          each={tail()}
          keyExtractor={(e) => e.item.id}
          estimatedItemSize={AUDIT_LEDGER_ROW_ESTIMATE}
        >
          {(entryAccessor) => renderRow(entryAccessor)}
        </List>
      </If>
    </View>
  );
}

function AuditLedgerRow(props: {
  entry: () => AuditTraceEntry;
  store: AnnaStore;
  palette: () => NordPalette;
  expanded: () => boolean;
  onToggle: () => void;
}) {
  const item = () => props.entry().item;
  /** The step with any detail fetched on expand merged in (what the expanded body shows). */
  const detailedItem = () => {
    const base = item();
    const extra = auditDetailCache()[base.id];
    if (!extra) return base;
    const merged = { ...base };
    for (const [k, v] of Object.entries(extra) as [keyof AuditItemDetail, string | undefined][]) {
      if (v) merged[k] = v;
    }
    return merged;
  };
  effect(() => {
    if (props.expanded()) untracked(() => ensureAuditDetail(props.store, item()));
  });
  const cols = () => getAuditLedgerColumns(props.store.locale());
  const cell = { fontFamily: FONT_MONO, fontSize: fs(11), numberOfLines: 1 } as const;
  return (
    <View
      testID={`audit-row-${item().id}`}
      style={{ borderBottomWidth: 1, borderBottomColor: props.palette().lineSubtle }}
    >
      <View
        role="button"
        testID={`audit-row-toggle-${item().id}`}
        onPress={props.onToggle}
        hoverStyle={{ backgroundColor: props.palette().bgHover }}
        style={{
          ...HOVER_TRANSITION,
          flexDirection: "row",
          alignItems: "center",
          gap: cols().gap,
          minWidth: 0,
          paddingHorizontal: 8,
          paddingVertical: 4,
          backgroundColor: props.expanded() ? props.palette().bgActive : "transparent",
          cursor: "pointer",
        }}
      >
        <Text
          testID={`audit-row-time-${item().id}`}
          style={{
            ...cell,
            ...TABULAR,
            color: props.palette().textFaint,
            width: cols().timeWidth,
            flexShrink: 0,
          }}
        >
          {formatClock(item().ts)}
        </Text>
        <Text
          testID={`audit-row-agent-${item().id}`}
          style={{
            ...cell,
            color: props.palette().textSecondary,
            flexBasis: cols().agentFlexBasis,
            flexGrow: 0,
            flexShrink: 1,
            minWidth: 0,
          }}
        >
          {props.entry().scope.name}
        </Text>
        <Text
          testID={`audit-row-kind-${item().id}`}
          style={{
            ...cell,
            fontWeight: "700",
            color: traceKindColor(props.palette(), item().kind),
            width: cols().kindWidth,
            flexShrink: 0,
          }}
        >
          {traceKindLabel(props.store.locale(), item().kind)}
        </Text>
        <Text
          testID={`audit-row-tool-${item().id}`}
          style={{
            ...cell,
            fontSize: fs(12),
            color: props.palette().textPrimary,
            flexBasis: cols().toolFlexBasis,
            flexGrow: 1,
            flexShrink: 1,
            minWidth: 0,
          }}
        >
          {traceTitle(item())}
        </Text>
        <Text
          testID={`audit-row-status-${item().id}`}
          style={{
            ...cell,
            color: traceStatusColor(props.palette(), item().status),
            width: cols().statusWidth,
            flexShrink: 0,
            textAlign: "right",
          }}
        >
          {item().status ? traceStatusLabel(props.store.locale(), item().status!) : ""}
        </Text>
        <Text
          testID={`audit-row-duration-${item().id}`}
          style={{
            ...cell,
            ...TABULAR,
            color: props.palette().textFaint,
            width: cols().durationWidth,
            flexShrink: 0,
            textAlign: "right",
          }}
        >
          {item().durationMs !== undefined ? formatDurationMs(item().durationMs) : ""}
        </Text>
      </View>
      <If when={props.expanded()}>
        <View testID={`audit-row-detail-${item().id}`} style={{ paddingHorizontal: 8, paddingBottom: 7, gap: 2 }}>
          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textPrimary, userSelect: "text" }}>
            {detailedItem().title}
          </Text>
          <TraceStepBody item={detailedItem} palette={props.palette} locale={props.store.locale} />
          <If when={props.store.auditTurnSummary(item().turnId)}>
            {(turn) => (
              <AuditTurnDetail
                rowID={item().id}
                turn={turn}
                palette={props.palette}
                locale={props.store.locale}
              />
            )}
          </If>
        </View>
      </If>
    </View>
  );
}

/**
 * Turn-level detail of an expanded ledger step: the summary its turn reported at its end
 * (`chat.activity` → model, prompt-cache hit, cache_read / total_input, cache write, output,
 * thinking, duration). Every value the CLI did not report is "—", never estimated.
 */
function AuditTurnDetail(props: {
  rowID: string;
  turn: () => AgentTurnSummary;
  palette: () => NordPalette;
  locale: () => Locale;
}) {
  const usage = () => props.turn().usage ?? null;
  // The daemon's own hit %; else the same formula over the fields the CLI reported (null stays "—").
  const hit = () => props.turn().cacheHitPct ?? computeCacheHitPct(usage());
  const duration = () => {
    const tr = props.turn();
    if (typeof tr.durationMs === "number") return formatDurationMs(tr.durationMs);
    return tr.endedAt !== null ? formatDurationMs(Math.max(0, tr.endedAt - tr.startedAt)) : NONE;
  };
  const model = () => {
    const tr = props.turn();
    return tr.modelId ? `${CLI_DISPLAY_NAME[tr.cli]} · ${tr.modelId}` : `${CLI_DISPLAY_NAME[tr.cli]} · ${NONE}`;
  };
  const fields = (): { key: string; label: string; value: string }[] => {
    const loc = props.locale();
    const u = usage();
    return [
      { key: "model", label: t(loc, "audit.turnModel"), value: model() },
      { key: "hit", label: t(loc, "audit.turnHit"), value: formatPct(hit()) },
      {
        key: "read-total",
        label: t(loc, "audit.turnReadTotal"),
        value: `${formatInt(u?.cacheReadTokens)} / ${formatInt(totalInputTokens(u))}`,
      },
      { key: "write", label: t(loc, "audit.turnWrite"), value: formatInt(u?.cacheCreationTokens) },
      { key: "output", label: t(loc, "audit.turnOutput"), value: formatInt(u?.outputTokens) },
      { key: "thinking", label: t(loc, "audit.turnThinking"), value: formatInt(u?.thinkingTokens) },
      { key: "duration", label: t(loc, "audit.turnDuration"), value: duration() },
    ];
  };
  return (
    <View
      testID={`audit-turn-detail-${props.rowID}`}
      style={{
        marginTop: 5,
        paddingHorizontal: 8,
        paddingVertical: 5,
        gap: 2,
        backgroundColor: props.palette().bgSurface,
        borderWidth: 1,
        borderColor: props.palette().lineSubtle,
        borderRadius: props.palette().radius.sm,
      }}
    >
      <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), fontWeight: "700", color: props.palette().textMuted }}>
        {t(props.locale(), "audit.turnTitle")}
      </Text>
      <Each of={fields()} key={(f) => f.key}>
        {(f) => (
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textSecondary, numberOfLines: 1 }}>
              {f().label}
            </Text>
            <View testID={`audit-turn-${f().key}-${props.rowID}`} style={{ flexShrink: 1 }}>
              <Text style={{ ...TABULAR, fontSize: fs(11), color: props.palette().textPrimary, numberOfLines: 1 }}>
                {f().value}
              </Text>
            </View>
          </View>
        )}
      </Each>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Token & cache stats (Settings → Audit, above the filters)
// ---------------------------------------------------------------------------

const TABULAR: { fontFamily: typeof FONT_MONO; fontVariant: "tabular-nums"[] } = {
  fontFamily: FONT_MONO,
  fontVariant: ["tabular-nums"],
};

/** The app's quiet tooltip bubble (as TopBar / Composer), one monospace line per entry. */
function auditTooltip(palette: () => NordPalette, lines: () => string[]) {
  return (
    <Tooltip
      placement="top"
      offset={6}
      delay={260}
      style={{
        ...floatingSurfaceStyle(palette()),
        paddingHorizontal: 8,
        paddingVertical: 4,
        gap: 2,
      }}
    >
      <Each of={lines()} key={(l) => l}>
        {(line) => (
          <Text style={{ ...TABULAR, fontSize: fs(11), color: palette().textPrimary }}>{line()}</Text>
        )}
      </Each>
    </Tooltip>
  );
}

/** Tooltip lines of a cache hit rate: read / total input, cache write, output (thousands separators). */
function cacheBreakdownLines(loc: Locale, u: AgentTokenUsage | null | undefined): string[] {
  return [
    t(loc, "audit.cacheTipRead", {
      read: formatInt(u?.cacheReadTokens),
      total: formatInt(totalInputTokens(u)),
    }),
    t(loc, "audit.cacheTipWrite", { write: formatInt(u?.cacheCreationTokens) }),
    t(loc, "audit.cacheTipOutput", { output: formatInt(u?.outputTokens) }),
  ];
}

/** A compact number (k / M) whose exact value (thousands separators) is in a tooltip. */
function CompactNum(props: {
  value: () => number | null | undefined;
  palette: () => NordPalette;
  locale: () => Locale;
  testID?: string;
  fontSize?: number;
  fontWeight?: "400" | "600" | "700";
  color?: () => string;
  textAlign?: "left" | "right";
  width?: number | (() => number);
}) {
  const v = () => props.value();
  const exact = () => typeof v() === "number" && Math.abs(v() as number) >= 1000;
  const resolvedWidth = () =>
    typeof props.width === "function" ? props.width() : props.width;
  return (
    <View
      testID={props.testID}
      style={resolvedWidth() !== undefined ? { width: resolvedWidth(), flexShrink: 0 } : undefined}
      tooltip={
        exact()
          ? auditTooltip(props.palette, () => [t(props.locale(), "audit.exactTip", { value: formatInt(v()) })])
          : undefined
      }
    >
      <Text
        style={{
          ...TABULAR,
          fontSize: props.fontSize ?? fs(11),
          fontWeight: props.fontWeight ?? "400",
          color: props.color ? props.color() : props.palette().textPrimary,
          textAlign: props.textAlign ?? "left",
          numberOfLines: 1,
        }}
      >
        {formatCompact(v())}
      </Text>
    </View>
  );
}

export function totalTokensTooltipLines(
  loc: Locale,
  u: AgentTokenUsage | null | undefined,
): string[] {
  return [
    t(loc, "audit.exactTip", { value: formatInt(totalTokens(u)) }),
    t(loc, "audit.tokensTip", {
      input: formatInt(u?.inputTokens),
      output: formatInt(u?.outputTokens),
      thinking: formatInt(u?.thinkingTokens),
      cacheRead: formatInt(u?.cacheReadTokens),
      cacheWrite: formatInt(u?.cacheCreationTokens),
    }),
  ];
}

/**
 * Single-row 4-column compact KPI bar pinned above the breakdown table (C-114).
 * Total height ~76–82px (saves >120px over the old 2×2 stacked card grid with zero data loss).
 */
function AuditUsageCards(props: { store: AnnaStore; palette: () => NordPalette }) {
  const { store } = props;
  const loc = () => store.locale();
  const stats = () => store.filteredAuditStats();
  const overall = () => stats().overall ?? null;
  const usage = () => overall()?.usage ?? stats().usageTotals ?? null;
  const hitPct = () => overall()?.cacheHitPct ?? stats().cacheHitPct ?? null;

  const divider = () => (
    <View
      style={{
        width: 1,
        flexShrink: 0,
        marginVertical: 10,
        backgroundColor: props.palette().lineSubtle,
      }}
    />
  );

  const kpiCol = (opts: {
    testID: string;
    label: () => string;
    primary: () => JSX.Element;
    subTestID: string;
    subText: () => string;
    tooltip?: JSX.Element;
  }) => (
    <View
      testID={opts.testID}
      tooltip={opts.tooltip}
      style={{
        flex: 1,
        minWidth: 0,
        paddingHorizontal: 12,
        paddingVertical: 9,
        gap: 3,
        justifyContent: "space-between",
      }}
    >
      <Text
        style={{
          fontFamily: FONT_MONO,
          fontSize: fs(11),
          fontWeight: "700",
          color: props.palette().textMuted,
          numberOfLines: 1,
        }}
      >
        {opts.label()}
      </Text>
      {opts.primary()}
      <View testID={opts.subTestID} style={{ minWidth: 0 }}>
        <Text
          style={{
            ...TABULAR,
            fontSize: fs(10),
            color: props.palette().textSecondary,
            numberOfLines: 1,
          }}
        >
          {opts.subText()}
        </Text>
      </View>
    </View>
  );

  const primaryText = (testID: string, text: () => string) => (
    <View testID={testID} style={{ minWidth: 0 }}>
      <Text
        style={{
          ...TABULAR,
          fontSize: fs(16),
          fontWeight: "700",
          color: props.palette().textPrimary,
          numberOfLines: 1,
        }}
      >
        {text()}
      </Text>
    </View>
  );

  return (
    <View
      testID="audit-usage-cards"
      style={{
        flexShrink: 0,
        flexDirection: "row",
        alignItems: "stretch",
        minWidth: 0,
        backgroundColor: props.palette().bgSurface,
        borderWidth: 1,
        borderColor: props.palette().lineDefault,
        borderRadius: props.palette().radius.md,
      }}
    >
      {kpiCol({
        testID: "audit-card-cache-hit",
        label: () => t(loc(), "audit.cardCacheHit"),
        tooltip: auditTooltip(props.palette, () => cacheBreakdownLines(loc(), usage())),
        primary: () => primaryText("audit-card-cache-hit-value", () => formatPct(hitPct())),
        subTestID: "audit-card-cache-hit-sub",
        subText: () =>
          t(loc(), "audit.cardCacheSub", {
            read: formatCompact(usage()?.cacheReadTokens),
            write: formatCompact(usage()?.cacheCreationTokens),
          }),
      })}
      {divider()}
      {kpiCol({
        testID: "audit-card-total-tokens",
        label: () => t(loc(), "audit.cardTotalTokens"),
        tooltip: auditTooltip(props.palette, () => totalTokensTooltipLines(loc(), usage())),
        primary: () => (
          <CompactNum
            testID="audit-card-total-tokens-value"
            value={() => totalTokens(usage())}
            palette={props.palette}
            locale={loc}
            fontSize={fs(16)}
            fontWeight="700"
          />
        ),
        subTestID: "audit-card-total-tokens-sub",
        subText: () =>
          t(loc(), "audit.cardTokensSub", {
            input: formatCompact(usage()?.inputTokens),
            output: formatCompact(usage()?.outputTokens),
            thinking: formatCompact(usage()?.thinkingTokens),
          }),
      })}
      {divider()}
      {kpiCol({
        testID: "audit-card-activity",
        label: () => t(loc(), "audit.cardTurnsTools"),
        primary: () => primaryText("audit-card-turns", () => (overall() ? formatInt(overall()!.turns) : NONE)),
        subTestID: "audit-card-tools",
        subText: () =>
          t(loc(), "audit.cardToolsSub", {
            tools: overall() ? formatInt(overall()!.toolCalls) : NONE,
          }),
      })}
      {divider()}
      {kpiCol({
        testID: "audit-card-speed-duration",
        label: () => t(loc(), "audit.cardSpeedDuration"),
        primary: () =>
          primaryText("audit-card-speed", () =>
            typeof overall()?.outputTokPerSec === "number"
              ? t(loc(), "audit.tokPerSec", { value: formatTokPerSec(overall()!.outputTokPerSec) })
              : NONE,
          ),
        subTestID: "audit-card-avg",
        subText: () =>
          t(loc(), "audit.cardAvgSub", {
            duration:
              typeof overall()?.avgDurationMs === "number"
                ? formatDurationMs(Math.round(overall()!.avgDurationMs!))
                : NONE,
          }),
      })}
    </View>
  );
}

/** Symmetric outer padding (8px left & 8px right) and compact per-column geometry so all 11
 *  columns fit without horizontal scroll at default right-pane width while staying pixel-aligned. */
export const BREAKDOWN_EDGE_PAD_X = 8;
export const BREAKDOWN_DIVIDER_PAD_X = 6;
export const BREAKDOWN_COL_GAP = 4;
const BREAKDOWN_FROZEN_MIN_W = 86;
const BREAKDOWN_FROZEN_MAX_W = 220;
const BREAKDOWN_FROZEN_WEIGHT = 3.0;
const BREAKDOWN_DIVIDER_W = 1;
const BREAKDOWN_HEADER_H = 26;
const BREAKDOWN_SECTION_H = 24;
const BREAKDOWN_ROW_H = 24;

/** Numeric columns of the breakdown table: header key + compact minWidth/weight + value extractor. */
const BREAKDOWN_COLUMNS: readonly {
  key: string;
  labelKey: NoParamTranslationKey;
  kind: "int" | "tokens" | "pct" | "duration" | "speed";
  minWidth: number;
  weight: number;
  pick: (a: AuditUsageAggregate) => number | null | undefined;
}[] = [
  { key: "turns", labelKey: "audit.colTurns", kind: "int", minWidth: 28, weight: 0.7, pick: (a) => a.turns },
  { key: "tools", labelKey: "audit.colTools", kind: "int", minWidth: 30, weight: 0.8, pick: (a) => a.toolCalls },
  { key: "input", labelKey: "audit.colInput", kind: "tokens", minWidth: 32, weight: 1.0, pick: (a) => a.usage?.inputTokens },
  { key: "output", labelKey: "audit.colOutput", kind: "tokens", minWidth: 32, weight: 1.0, pick: (a) => a.usage?.outputTokens },
  { key: "thinking", labelKey: "audit.colThinking", kind: "tokens", minWidth: 30, weight: 0.9, pick: (a) => a.usage?.thinkingTokens },
  { key: "cache-read", labelKey: "audit.colCacheRead", kind: "tokens", minWidth: 34, weight: 1.1, pick: (a) => a.usage?.cacheReadTokens },
  { key: "cache-creation", labelKey: "audit.colCacheCreation", kind: "tokens", minWidth: 34, weight: 1.1, pick: (a) => a.usage?.cacheCreationTokens },
  { key: "hit", labelKey: "audit.colHit", kind: "pct", minWidth: 34, weight: 0.9, pick: (a) => a.cacheHitPct },
  { key: "avg", labelKey: "audit.colAvg", kind: "duration", minWidth: 34, weight: 1.0, pick: (a) => a.avgDurationMs },
  { key: "speed", labelKey: "audit.colTokPerSec", kind: "speed", minWidth: 32, weight: 0.8, pick: (a) => a.outputTokPerSec },
];

const BREAKDOWN_MIN_METRICS_W =
  BREAKDOWN_DIVIDER_PAD_X +
  BREAKDOWN_EDGE_PAD_X +
  BREAKDOWN_COLUMNS.reduce((sum, c) => sum + c.minWidth, 0) +
  (BREAKDOWN_COLUMNS.length - 1) * BREAKDOWN_COL_GAP;

export const BREAKDOWN_MIN_TOTAL_W =
  BREAKDOWN_FROZEN_MIN_W + BREAKDOWN_DIVIDER_W + BREAKDOWN_MIN_METRICS_W;

export interface BreakdownTableLayout {
  readonly frozenW: number;
  readonly colWidths: readonly number[];
  readonly metricsTotalW: number;
  readonly totalW: number;
}

/**
 * Pure column geometry allocator shared by both the pinned header row and the scrollable body rows.
 * - Below `BREAKDOWN_MIN_TOTAL_W`: keeps compact content-fitted minimum widths and enables horizontal scroll.
 * - At/above `BREAKDOWN_MIN_TOTAL_W`: distributes surplus width smoothly across the frozen name column
 *   (up to `BREAKDOWN_FROZEN_MAX_W`) and all 10 metric columns so the rightmost `tok/s` column always sits
 *   flush with the symmetric 12px right inset (zero dead whitespace on the right edge).
 */
export function computeBreakdownTableLayout(innerWidth: number): BreakdownTableLayout {
  const safeInner = Number.isFinite(innerWidth) ? Math.floor(innerWidth) : 0;
  const colWidths = BREAKDOWN_COLUMNS.map((c) => c.minWidth);
  let frozenW = BREAKDOWN_FROZEN_MIN_W;

  if (safeInner > BREAKDOWN_MIN_TOTAL_W) {
    let extra = safeInner - BREAKDOWN_MIN_TOTAL_W;
    const totalColWeight = BREAKDOWN_COLUMNS.reduce((sum, c) => sum + c.weight, 0);
    const frozenCap = BREAKDOWN_FROZEN_MAX_W - BREAKDOWN_FROZEN_MIN_W;
    const frozenShare = Math.min(
      frozenCap,
      Math.floor((extra * BREAKDOWN_FROZEN_WEIGHT) / (BREAKDOWN_FROZEN_WEIGHT + totalColWeight)),
    );
    frozenW += frozenShare;
    extra -= frozenShare;

    const fractions = BREAKDOWN_COLUMNS.map((c, idx) => {
      const exact = (extra * c.weight) / totalColWeight;
      const whole = Math.floor(exact);
      colWidths[idx] = colWidths[idx]! + whole;
      return { idx, frac: exact - whole };
    });
    let remainder = extra - fractions.reduce((sum, f) => sum + Math.floor((extra * BREAKDOWN_COLUMNS[f.idx]!.weight) / totalColWeight), 0);
    fractions.sort((a, b) => b.frac - a.frac || a.idx - b.idx);
    for (let i = 0; i < fractions.length && remainder > 0; i++) {
      colWidths[fractions[i]!.idx] = colWidths[fractions[i]!.idx]! + 1;
      remainder -= 1;
    }
  }

  const metricsTotalW =
    BREAKDOWN_DIVIDER_PAD_X +
    BREAKDOWN_EDGE_PAD_X +
    colWidths.reduce((sum, w) => sum + w, 0) +
    (colWidths.length - 1) * BREAKDOWN_COL_GAP;

  return {
    frozenW,
    colWidths,
    metricsTotalW,
    totalW: frozenW + BREAKDOWN_DIVIDER_W + metricsTotalW,
  };
}

type BreakdownSectionId = "model" | "cli" | "scope";

function AuditUsageBreakdown(props: { store: AnnaStore; palette: () => NordPalette }) {
  const { store } = props;
  const loc = () => store.locale();
  const tableInnerW = signal<number>(0);
  const activeSection = signal<BreakdownSectionId>("model");

  const byModel = () => store.filteredAuditStats().byModel ?? [];
  const byCli = () => store.filteredAuditStats().byCli ?? [];
  const byProject = () =>
    resolveTopProjectBreakdownRows(
      store.filteredAuditStats(),
      store.projects(),
      BREAKDOWN_PROJECT_ROW_LIMIT,
    );

  const layout = () => computeBreakdownTableLayout(tableInnerW());
  const cardNaturalHeight = () => {
    const modelRows = Math.max(1, byModel().length);
    const cliRows = Math.max(1, byCli().length);
    const projectRows = Math.max(1, byProject().length);
    const bodyHeight =
      modelRows * BREAKDOWN_ROW_H +
      BREAKDOWN_SECTION_H +
      cliRows * BREAKDOWN_ROW_H +
      BREAKDOWN_SECTION_H +
      projectRows * BREAKDOWN_ROW_H;
    // +2px for top & bottom 1px card border so bottom border hugs the final data row tightly
    return BREAKDOWN_HEADER_H + bodyHeight + 2;
  };

  let headerHScrollRef: ScrollRef | null = null;
  let bodyHScrollRef: ScrollRef | null = null;
  let syncedScrollX = 0;

  const syncHScroll = (source: "header" | "body", rawX: number) => {
    const x = Math.max(0, Math.round(rawX));
    if (Math.abs(x - syncedScrollX) < 0.5) return;
    syncedScrollX = x;
    if (source === "body") {
      headerHScrollRef?.scrollTo({ x, animated: false });
    } else {
      bodyHScrollRef?.scrollTo({ x, animated: false });
    }
  };

  const handleVScroll = (e: ScrollEvent) => {
    const y = e.offset.y;
    const modelRows = Math.max(1, byModel().length);
    const cliRows = Math.max(1, byCli().length);
    const cliStartY = modelRows * BREAKDOWN_ROW_H;
    const scopeStartY = cliStartY + BREAKDOWN_SECTION_H + cliRows * BREAKDOWN_ROW_H;
    const next: BreakdownSectionId =
      y >= scopeStartY ? "scope" : y >= cliStartY ? "cli" : "model";
    if (next !== untracked(activeSection)) {
      activeSection.set(next);
    }
  };

  const activeSectionLabel = () => {
    const sec = activeSection();
    if (sec === "cli") return t(loc(), "audit.breakdownByCli");
    if (sec === "scope") return t(loc(), "audit.breakdownByScope");
    return t(loc(), "audit.breakdownByModel");
  };

  const sectionLabelRow = (testID: string, title: () => string) => (
    <View
      testID={testID}
      style={{
        height: BREAKDOWN_SECTION_H,
        justifyContent: "center",
        paddingLeft: BREAKDOWN_EDGE_PAD_X,
        paddingRight: BREAKDOWN_DIVIDER_PAD_X,
        backgroundColor: props.palette().bgHeader,
        borderBottomWidth: 1,
        borderBottomColor: props.palette().lineSubtle,
      }}
    >
      <Text
        style={{
          fontFamily: FONT_MONO,
          fontSize: fs(10),
          fontWeight: "700",
          color: props.palette().textSecondary,
          numberOfLines: 1,
        }}
      >
        {title()}
      </Text>
    </View>
  );

  const metricsSectionBand = () => (
    <View
      style={{
        height: BREAKDOWN_SECTION_H,
        backgroundColor: props.palette().bgHeader,
        borderBottomWidth: 1,
        borderBottomColor: props.palette().lineSubtle,
      }}
    />
  );

  const cells = (agg: () => AuditUsageAggregate, rowID: string) => (
    <Each of={BREAKDOWN_COLUMNS} key={(c) => c.key}>
      {(c, idx) => {
        const v = () => c().pick(agg());
        const colW = () => layout().colWidths[idx()] ?? c().minWidth;
        if (c().kind === "tokens") {
          return (
            <CompactNum
              testID={`${rowID}-${c().key}`}
              value={v}
              palette={props.palette}
              locale={loc}
              fontSize={fs(10)}
              textAlign="right"
              width={colW}
            />
          );
        }
        const text = () => {
          const val = v();
          if (c().kind === "int") return formatInt(val);
          if (c().kind === "pct") return formatPct(val);
          if (c().kind === "speed") return formatTokPerSec(val);
          return typeof val === "number" ? formatDurationMs(Math.round(val)) : NONE;
        };
        return (
          <View testID={`${rowID}-${c().key}`} style={{ width: colW(), flexShrink: 0 }}>
            <Text style={{ ...TABULAR, fontSize: fs(10), color: props.palette().textPrimary, textAlign: "right", numberOfLines: 1 }}>
              {text()}
            </Text>
          </View>
        );
      }}
    </Each>
  );

  const innerRadius = () => Math.max(0, props.palette().radius.md - 1);

  const frozenRowStyle = (isLastRow = false) => ({
    height: BREAKDOWN_ROW_H,
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 4,
    paddingLeft: BREAKDOWN_EDGE_PAD_X,
    paddingRight: BREAKDOWN_DIVIDER_PAD_X,
    borderBottomWidth: isLastRow ? 0 : 1,
    borderBottomColor: props.palette().lineSubtle,
    ...(isLastRow ? { borderBottomLeftRadius: innerRadius() } : {}),
  });

  const metricsRowStyle = (isLastRow = false) => ({
    height: BREAKDOWN_ROW_H,
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: BREAKDOWN_COL_GAP,
    paddingLeft: BREAKDOWN_DIVIDER_PAD_X,
    paddingRight: BREAKDOWN_EDGE_PAD_X,
    borderBottomWidth: isLastRow ? 0 : 1,
    borderBottomColor: props.palette().lineSubtle,
  });

  const frozenEmptyRow = (testID: string, isLastRow = false) => (
    <View
      testID={testID}
      style={{
        height: BREAKDOWN_ROW_H,
        justifyContent: "center",
        paddingLeft: BREAKDOWN_EDGE_PAD_X,
        paddingRight: BREAKDOWN_DIVIDER_PAD_X,
        borderBottomWidth: isLastRow ? 0 : 1,
        borderBottomColor: props.palette().lineSubtle,
        ...(isLastRow ? { borderBottomLeftRadius: innerRadius() } : {}),
      }}
    >
      <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: props.palette().textMuted, numberOfLines: 1 }}>
        {t(loc(), "audit.breakdownEmpty")}
      </Text>
    </View>
  );

  const metricsEmptyRow = (isLastRow = false) => (
    <View
      style={{
        height: BREAKDOWN_ROW_H,
        borderBottomWidth: isLastRow ? 0 : 1,
        borderBottomColor: props.palette().lineSubtle,
      }}
    />
  );

  return (
    <View
      testID="audit-breakdown"
      onLayout={(e) => {
        const inner = Math.max(0, Math.floor(e.bounds.size.width) - 2);
        if (inner > 0 && inner !== untracked(tableInnerW)) {
          tableInnerW.set(inner);
        }
      }}
      style={{
        flexGrow: 0,
        flexShrink: 1,
        height: cardNaturalHeight(),
        minHeight: 0,
        minWidth: 0,
        flexDirection: "column",
        borderWidth: 1,
        borderColor: props.palette().lineSubtle,
        borderRadius: props.palette().radius.md,
      }}
    >
      <View
        testID="audit-breakdown-panel"
        style={{
          flex: 1,
          minHeight: 0,
          minWidth: 0,
          flexDirection: "column",
        }}
      >
        {/* Pinned column header row (synced horizontally with body metrics scroll) */}
        <View
          testID="audit-breakdown-header-row"
          style={{
            flexShrink: 0,
            flexDirection: "row",
            height: BREAKDOWN_HEADER_H,
            backgroundColor: props.palette().bgHeader,
            borderTopLeftRadius: innerRadius(),
            borderTopRightRadius: innerRadius(),
            borderBottomWidth: 1,
            borderBottomColor: props.palette().lineSubtle,
          }}
        >
          <View
            testID="audit-breakdown-header-frozen"
            style={{
              width: layout().frozenW,
              flexShrink: 0,
              height: BREAKDOWN_HEADER_H,
              justifyContent: "center",
              paddingLeft: BREAKDOWN_EDGE_PAD_X,
              paddingRight: BREAKDOWN_DIVIDER_PAD_X,
              borderRightWidth: BREAKDOWN_DIVIDER_W,
              borderRightColor: props.palette().lineDefault,
            }}
          >
            <Text
              testID="audit-breakdown-header-frozen-text"
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(10),
                fontWeight: "700",
                color: props.palette().textSecondary,
                numberOfLines: 1,
              }}
            >
              {activeSectionLabel()}
            </Text>
          </View>
          <Scroll
            horizontal
            scrollbar={false}
            testID="audit-breakdown-header-scroll"
            ref={(el) => {
              headerHScrollRef = el;
            }}
            onScroll={(e) => syncHScroll("header", e.offset.x)}
            style={{ flex: 1, minWidth: 0, height: BREAKDOWN_HEADER_H }}
          >
            <View
              style={{
                width: layout().metricsTotalW,
                height: BREAKDOWN_HEADER_H,
                flexDirection: "row",
                alignItems: "center",
                gap: BREAKDOWN_COL_GAP,
                paddingLeft: BREAKDOWN_DIVIDER_PAD_X,
                paddingRight: BREAKDOWN_EDGE_PAD_X,
              }}
            >
              <Each of={BREAKDOWN_COLUMNS} key={(c) => c.key}>
                {(c, idx) => (
                  <Text
                    testID={`audit-breakdown-col-hdr-${c().key}`}
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(10),
                      fontWeight: "700",
                      color: props.palette().textSecondary,
                      width: layout().colWidths[idx()] ?? c().minWidth,
                      flexShrink: 0,
                      textAlign: "right",
                      numberOfLines: 1,
                    }}
                  >
                    {t(loc(), c().labelKey)}
                  </Text>
                )}
              </Each>
            </View>
          </Scroll>
        </View>

        {/* Independently vertically scrollable table body */}
        <Scroll
          {...glideScroll()}
          testID="audit-breakdown-vscroll"
          onScroll={handleVScroll}
          style={{ flex: 1, minHeight: 0 }}
          contentStyle={{ minWidth: 0 }}
        >
          <View
            testID="audit-breakdown-body"
            style={{
              flexDirection: "row",
              minWidth: 0,
            }}
          >
            {/* Frozen first column (Model / CLI / Project names) stays fixed while metrics scroll sideways */}
            <View
              testID="audit-breakdown-frozen-col"
              style={{
                width: layout().frozenW,
                flexShrink: 0,
                backgroundColor: props.palette().bgSurface,
                borderBottomLeftRadius: innerRadius(),
                borderRightWidth: BREAKDOWN_DIVIDER_W,
                borderRightColor: props.palette().lineDefault,
              }}
            >
              <If when={byModel().length > 0} else={frozenEmptyRow("audit-breakdown-model-empty")}>
                <Each of={byModel()} key={(r) => `${r.cli}::${r.modelId ?? ""}`}>
                  {(r) => {
                    const rowID = () =>
                      `audit-breakdown-model-${r().cli}-${sanitizeTestIdToken(r().modelId ?? "default")}`;
                    return (
                      <View testID={rowID()} style={frozenRowStyle()}>
                        <ProviderLogo id={r().cli} size={11} />
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(10),
                            color: props.palette().textPrimary,
                            flexShrink: 1,
                            numberOfLines: 1,
                          }}
                        >
                          {r().modelId ?? t(loc(), "audit.modelDefault")}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </If>
              {sectionLabelRow("audit-breakdown-section-cli", () => t(loc(), "audit.breakdownByCli"))}
              <If when={byCli().length > 0} else={frozenEmptyRow("audit-breakdown-cli-empty")}>
                <Each of={byCli()} key={(r) => r.cli}>
                  {(r) => (
                    <View testID={`audit-breakdown-cli-${r().cli}`} style={frozenRowStyle()}>
                      <ProviderLogo id={r().cli} size={11} />
                      <Text
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(10),
                          color: props.palette().textPrimary,
                          flexShrink: 1,
                          numberOfLines: 1,
                        }}
                      >
                        {CLI_DISPLAY_NAME[r().cli]}
                      </Text>
                    </View>
                  )}
                </Each>
              </If>
              {sectionLabelRow("audit-breakdown-section-scope", () => t(loc(), "audit.breakdownByScope"))}
              <If when={byProject().length > 0} else={frozenEmptyRow("audit-breakdown-scope-empty", true)}>
                <Each of={byProject()} key={(r) => `${r.kind}:${r.id}`}>
                  {(r, idx) => {
                    const rowID = () =>
                      `audit-breakdown-project-${r().kind === "anna" ? "anna" : sanitizeTestIdToken(r().id)}`;
                    const isLast = () => idx() === byProject().length - 1;
                    return (
                      <View testID={rowID()} style={frozenRowStyle(isLast())}>
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(10),
                            fontWeight: r().kind === "anna" ? "700" : "400",
                            color: props.palette().textPrimary,
                            flexShrink: 1,
                            numberOfLines: 1,
                          }}
                        >
                          {r().name}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </If>
            </View>

            {/* Horizontally scrollable numeric metric columns */}
            <Scroll
              {...glideScroll()}
              horizontal
              testID="audit-breakdown-scroll"
              ref={(el) => {
                bodyHScrollRef = el;
              }}
              onScroll={(e) => syncHScroll("body", e.offset.x)}
              style={{ flex: 1, minWidth: 0 }}
            >
              <View style={{ width: layout().metricsTotalW }}>
                <If when={byModel().length > 0} else={metricsEmptyRow()}>
                  <Each of={byModel()} key={(r) => `${r.cli}::${r.modelId ?? ""}`}>
                    {(r) => {
                      const rowID = () =>
                        `audit-breakdown-model-${r().cli}-${sanitizeTestIdToken(r().modelId ?? "default")}`;
                      return <View style={metricsRowStyle()}>{cells(r, rowID())}</View>;
                    }}
                  </Each>
                </If>
                {metricsSectionBand()}
                <If when={byCli().length > 0} else={metricsEmptyRow()}>
                  <Each of={byCli()} key={(r) => r.cli}>
                    {(r) => (
                      <View style={metricsRowStyle()}>
                        {cells(r, `audit-breakdown-cli-${r().cli}`)}
                      </View>
                    )}
                  </Each>
                </If>
                {metricsSectionBand()}
                <If when={byProject().length > 0} else={metricsEmptyRow(true)}>
                  <Each of={byProject()} key={(r) => `${r.kind}:${r.id}`}>
                    {(r, idx) => {
                      const rowID = () =>
                        `audit-breakdown-project-${r().kind === "anna" ? "anna" : sanitizeTestIdToken(r().id)}`;
                      const isLast = () => idx() === byProject().length - 1;
                      return <View style={metricsRowStyle(isLast())}>{cells(r, rowID())}</View>;
                    }}
                  </Each>
                </If>
              </View>
            </Scroll>
          </View>
        </Scroll>
      </View>
    </View>
  );
}
