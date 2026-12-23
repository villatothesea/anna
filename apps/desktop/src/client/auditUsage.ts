import { isCliDriverId } from "../../../../packages/shared/src/domain";
import type {
  AgentTokenUsage,
  AgentTraceScope,
  AgentTurnSummary,
  AuditModelUsageRow,
  AuditProjectUsageRow,
  AuditStats,
  AuditStatsFilter,
  AuditTimeRange,
  AuditUsageAggregate,
  CliDriverId,
} from "./types";

const CLI_SEARCH_LABELS: Record<CliDriverId, string> = {
  antigravity: "antigravity agy",
  claude: "claude code",
  codex: "codex cli",
  devin: "devin cli cognition",
  gemini: "gemini cli google",
  grok: "grok build xai",
  kimi: "kimi code moonshot",
  minimax: "minimax code mcode",
  omp: "oh my pi omp",
  opencode: "opencode",
  pi: "pi coding agent",
  qwen: "qwen code alibaba",
};

const DAY_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_AUDIT_STATS_FILTER: AuditStatsFilter = {
  range: "all",
  cli: "all",
  modelId: "all",
  scope: "all",
  query: "",
};

/** Whether the multi-dim stats filter has no active narrowing constraints. */
export function isAuditStatsFilterDefault(filter: AuditStatsFilter): boolean {
  return (
    filter.range === "all" &&
    filter.cli === "all" &&
    filter.modelId === "all" &&
    filter.scope === "all" &&
    filter.query.trim().length === 0
  );
}

/** Resolves a time-range chip preset into an epoch-ms lower bound (or null for "all"). */
export function resolveTimeRangeSinceMs(range: AuditTimeRange, nowMs = Date.now()): number | null {
  if (range === "all") return null;
  if (range === "today") {
    const d = new Date(nowMs);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }
  if (range === "7d") return nowMs - 7 * DAY_MS;
  if (range === "30d") return nowMs - 30 * DAY_MS;
  return null;
}

/** Filters finished turns by time range, CLI, model, object scope, and keyword query. */
export function filterAuditTurns(
  turns: AgentTurnSummary[],
  filter?: Partial<AuditStatsFilter>,
  nowMs = Date.now(),
): AgentTurnSummary[] {
  if (!filter) return turns;
  const sinceMs = filter.range ? resolveTimeRangeSinceMs(filter.range, nowMs) : null;
  const cli = filter.cli && filter.cli !== "all" ? filter.cli : null;
  const modelId = filter.modelId && filter.modelId !== "all" ? filter.modelId.trim() : null;
  const scope = filter.scope && filter.scope !== "all" ? filter.scope : null;
  const query = filter.query?.trim().toLowerCase() ?? "";

  return turns.filter((t) => {
    if (sinceMs !== null && t.startedAt < sinceMs) return false;
    if (cli && t.cli !== cli) return false;
    if (modelId && (t.modelId?.trim() ?? "") !== modelId) return false;
    if (scope) {
      if (scope === "anna") {
        if (t.scope.kind !== "anna") return false;
      } else if (scope === "subagent") {
        if (t.scope.kind !== "subagent") return false;
      } else if (scope.startsWith("bot:")) {
        if (t.scope.kind !== "bot" || t.scope.id !== scope.slice(4)) return false;
      }
    }
    if (query) {
      const hay = `${t.modelId ?? ""} ${t.cli} ${CLI_SEARCH_LABELS[t.cli] ?? ""} ${t.scope.name} ${t.scope.id} ${t.scope.kind}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
}

/**
 * Token usage / prompt-cache helpers for Settings → Audit. Local mirror of the shared contract
 * (`packages/shared/src/domain.ts`: `computeCacheHitPct`, `AuditUsageAggregateDTO`): the desktop
 * app does not import `@anna/shared`. Numbers are only ever summed from what the CLIs reported:
 * a field no turn reported stays `null` (shown as "—"), never 0 by assumption, never estimated.
 */

/** cacheRead / (input + cacheCreation + cacheRead) × 100, or null when unknown / zero. */
export function computeCacheHitPct(u: AgentTokenUsage | null | undefined): number | null {
  if (!u || u.cacheReadTokens === null) return null;
  const total = (u.inputTokens ?? 0) + (u.cacheCreationTokens ?? 0) + u.cacheReadTokens;
  return total > 0 ? (u.cacheReadTokens / total) * 100 : null;
}

/** Total input = non-cached input + cache creation + cache read; null when none was reported. */
export function totalInputTokens(u: AgentTokenUsage | null | undefined): number | null {
  return sumReported([u?.inputTokens, u?.cacheCreationTokens, u?.cacheReadTokens]);
}

/** Input + output + thinking + cache read + cache creation; null when none was reported. */
export function totalTokens(u: AgentTokenUsage | null | undefined): number | null {
  return sumReported([
    u?.inputTokens,
    u?.outputTokens,
    u?.thinkingTokens,
    u?.cacheReadTokens,
    u?.cacheCreationTokens,
  ]);
}

function sumReported(values: (number | null | undefined)[]): number | null {
  let out: number | null = null;
  for (const v of values) if (typeof v === "number") out = (out ?? 0) + v;
  return out;
}

const addField = (a: number | null | undefined, b: number | null | undefined): number | null =>
  typeof a === "number" || typeof b === "number" ? (a ?? 0) + (b ?? 0) : null;

/** Field-wise sum: a field stays null until some turn reported it. */
export function addUsage(a: AgentTokenUsage | null, b: AgentTokenUsage | null): AgentTokenUsage | null {
  if (!a) return b ? { ...b, thinkingTokens: b.thinkingTokens ?? null } : null;
  if (!b) return a;
  return {
    inputTokens: addField(a.inputTokens, b.inputTokens),
    cacheCreationTokens: addField(a.cacheCreationTokens, b.cacheCreationTokens),
    cacheReadTokens: addField(a.cacheReadTokens, b.cacheReadTokens),
    outputTokens: addField(a.outputTokens, b.outputTokens),
    thinkingTokens: addField(a.thinkingTokens, b.thinkingTokens),
  };
}

function turnDuration(t: AgentTurnSummary): number | null {
  if (t.durationMs !== null) return t.durationMs;
  return t.endedAt !== null ? Math.max(0, t.endedAt - t.startedAt) : null;
}

/** Aggregate over finished turns, as the daemon's `audit.stats` computes it. */
export function aggregateTurns(turns: AgentTurnSummary[]): AuditUsageAggregate {
  let usage: AgentTokenUsage | null = null;
  let toolCalls = 0;
  let turnsWithUsage = 0;
  let durSum = 0;
  let durCount = 0;
  let outTok = 0;
  let outSec = 0;
  for (const t of turns) {
    toolCalls += t.toolCallCount;
    const d = turnDuration(t);
    if (d !== null) {
      durSum += d;
      durCount += 1;
    }
    if (t.usage) {
      turnsWithUsage += 1;
      usage = addUsage(usage, t.usage);
      if (typeof t.usage.outputTokens === "number" && d !== null && d > 0) {
        outTok += t.usage.outputTokens;
        outSec += d / 1000;
      }
    }
  }
  return {
    turns: turns.length,
    toolCalls,
    turnsWithUsage,
    usage,
    cacheHitPct: computeCacheHitPct(usage),
    avgDurationMs: durCount > 0 ? durSum / durCount : null,
    outputTokPerSec: outSec > 0 ? outTok / outSec : null,
  };
}

/**
 * The usage part of `AuditStats` (totals, hit rates, overall / per CLI / per model / per object)
 * of finished turns, with optional multi-dimensional filtering (demo / offline aggregation).
 */
export function usageStatsOfTurns(
  finished: AgentTurnSummary[],
  filter?: Partial<AuditStatsFilter>,
  nowMs = Date.now(),
): Pick<
  AuditStats,
  | "usageTotals"
  | "cacheHitPct"
  | "lastTurnCacheHitPct"
  | "overall"
  | "byCli"
  | "byModel"
  | "byScope"
  | "byProject"
  | "availableModels"
  | "availableClis"
> {
  const modelSet = new Set<string>();
  const cliSet = new Set<CliDriverId>();
  for (const t of finished) {
    cliSet.add(t.cli);
    const m = t.modelId?.trim();
    if (m) modelSet.add(m);
  }
  const availableModels = Array.from(modelSet).sort((a, b) => a.localeCompare(b));
  const availableClis = Array.from(cliSet).sort((a, b) => a.localeCompare(b));

  const matched = filter ? filterAuditTurns(finished, filter, nowMs) : finished;
  const overall = aggregateTurns(matched);
  const cliOrder: CliDriverId[] = [];
  const byCliTurns = new Map<CliDriverId, AgentTurnSummary[]>();
  const byModelTurns = new Map<string, { cli: CliDriverId; modelId: string | null; turns: AgentTurnSummary[] }>();
  const scopeOrder: string[] = [];
  const byScopeTurns = new Map<string, { scope: AgentTraceScope; turns: AgentTurnSummary[] }>();
  const byProjectTurns = new Map<
    string,
    {
      id: string;
      kind: "anna" | "project";
      name: string;
      projectId: string | null;
      hasBotName: boolean;
      turns: AgentTurnSummary[];
    }
  >();
  for (const t of matched) {
    if (!byCliTurns.has(t.cli)) {
      byCliTurns.set(t.cli, []);
      cliOrder.push(t.cli);
    }
    byCliTurns.get(t.cli)!.push(t);

    const normModel = t.modelId?.trim() ? t.modelId.trim() : null;
    const modelKey = `${t.cli}::${normModel ?? ""}`;
    if (!byModelTurns.has(modelKey)) {
      byModelTurns.set(modelKey, { cli: t.cli, modelId: normModel, turns: [] });
    }
    byModelTurns.get(modelKey)!.turns.push(t);

    const key = `${t.scope.kind}:${t.scope.id}`;
    if (!byScopeTurns.has(key)) {
      byScopeTurns.set(key, { scope: t.scope, turns: [] });
      scopeOrder.push(key);
    }
    byScopeTurns.get(key)!.turns.push(t);

    const bucket = resolveProjectBucket(t.scope);
    const existing = byProjectTurns.get(bucket.mapKey);
    if (!existing) {
      byProjectTurns.set(bucket.mapKey, {
        id: bucket.id,
        kind: bucket.kind,
        name: bucket.name,
        projectId: bucket.projectId,
        hasBotName: t.scope.kind === "bot",
        turns: [t],
      });
    } else {
      existing.turns.push(t);
      if (t.scope.kind === "bot" && !existing.hasBotName && t.scope.name) {
        existing.name = t.scope.name;
        existing.hasBotName = true;
      }
    }
  }

  const byModel: AuditModelUsageRow[] = Array.from(byModelTurns.values())
    .map((g) => ({ cli: g.cli, modelId: g.modelId, ...aggregateTurns(g.turns) }))
    .sort((a, b) => {
      const tokDiff = (totalTokens(b.usage) ?? 0) - (totalTokens(a.usage) ?? 0);
      if (tokDiff !== 0) return tokDiff;
      if (b.turns !== a.turns) return b.turns - a.turns;
      const cliCmp = a.cli.localeCompare(b.cli);
      if (cliCmp !== 0) return cliCmp;
      return (a.modelId ?? "").localeCompare(b.modelId ?? "");
    });

  const byProject: AuditProjectUsageRow[] = sortProjectUsageRows(
    Array.from(byProjectTurns.values()).map((g) => ({
      id: g.id,
      kind: g.kind,
      name: g.name,
      projectId: g.projectId,
      ...aggregateTurns(g.turns),
    })),
  );

  let lastTurnCacheHitPct: number | null = null;
  for (let i = matched.length - 1; i >= 0; i--) {
    const u = matched[i]!.usage;
    if (u) {
      lastTurnCacheHitPct = matched[i]!.cacheHitPct ?? computeCacheHitPct(u);
      break;
    }
  }
  return {
    usageTotals: overall.usage,
    cacheHitPct: overall.cacheHitPct,
    lastTurnCacheHitPct,
    overall,
    byCli: cliOrder.map((cli) => ({ cli, ...aggregateTurns(byCliTurns.get(cli)!) })),
    byModel,
    byScope: scopeOrder.map((k) => {
      const g = byScopeTurns.get(k)!;
      return { scope: g.scope, ...aggregateTurns(g.turns) };
    }),
    byProject,
    availableModels,
    availableClis,
  };
}

/** Max rows displayed in the "By Object" (project-level) breakdown section (ANNA pinned #1 + top 4 projects). */
export const BREAKDOWN_PROJECT_ROW_LIMIT = 5;

function resolveProjectBucket(scope: AgentTraceScope): {
  mapKey: string;
  id: string;
  kind: "anna" | "project";
  name: string;
  projectId: string | null;
} {
  if (scope.kind === "anna") {
    return { mapKey: "anna:anna", id: "anna", kind: "anna", name: "ANNA", projectId: null };
  }
  const pid = scope.projectId?.trim() || (scope.kind === "bot" ? scope.id.trim() : "");
  if (pid) {
    return {
      mapKey: `project:${pid}`,
      id: pid,
      kind: "project",
      name: scope.name || pid,
      projectId: pid,
    };
  }
  const fallbackId = `${scope.kind}:${scope.id}`;
  return {
    mapKey: `project:${fallbackId}`,
    id: fallbackId,
    kind: "project",
    name: scope.name || scope.id,
    projectId: null,
  };
}

/** Sorts project breakdown rows: ANNA pinned #1, remaining projects by total tokens desc, then turns desc, then name. */
export function sortProjectUsageRows(rows: readonly AuditProjectUsageRow[]): AuditProjectUsageRow[] {
  return [...rows].sort((a, b) => {
    const aIsAnna = a.kind === "anna" ? 0 : 1;
    const bIsAnna = b.kind === "anna" ? 0 : 1;
    if (aIsAnna !== bIsAnna) return aIsAnna - bIsAnna;
    const tokDiff = (totalTokens(b.usage) ?? 0) - (totalTokens(a.usage) ?? 0);
    if (tokDiff !== 0) return tokDiff;
    if (b.turns !== a.turns) return b.turns - a.turns;
    return a.name.localeCompare(b.name);
  });
}

function mergeUsageAggregates(rows: readonly AuditUsageAggregate[]): AuditUsageAggregate {
  let turns = 0;
  let toolCalls = 0;
  let turnsWithUsage = 0;
  let usage: AgentTokenUsage | null = null;
  let weightedDurSum = 0;
  let weightedDurTurns = 0;
  let outTokSum = 0;
  let outSecSum = 0;
  for (const r of rows) {
    turns += r.turns;
    toolCalls += r.toolCalls;
    turnsWithUsage += r.turnsWithUsage;
    usage = addUsage(usage, r.usage);
    if (typeof r.avgDurationMs === "number" && r.turns > 0) {
      weightedDurSum += r.avgDurationMs * r.turns;
      weightedDurTurns += r.turns;
    }
    if (
      typeof r.outputTokPerSec === "number" &&
      r.outputTokPerSec > 0 &&
      typeof r.usage?.outputTokens === "number" &&
      r.usage.outputTokens > 0
    ) {
      outTokSum += r.usage.outputTokens;
      outSecSum += r.usage.outputTokens / r.outputTokPerSec;
    }
  }
  return {
    turns,
    toolCalls,
    turnsWithUsage,
    usage,
    cacheHitPct: computeCacheHitPct(usage),
    avgDurationMs: weightedDurTurns > 0 ? Math.round(weightedDurSum / weightedDurTurns) : null,
    outputTokPerSec: outSecSum > 0 ? outTokSum / outSecSum : null,
  };
}

/**
 * Resolves the "By Object" (project-level) rows for the breakdown table:
 * - Prefers daemon-computed `stats.byProject`; falls back to rolling up `stats.byScope` for older daemons.
 * - Keeps ANNA pinned at row #1, rolls up all sub-agents into their owning project,
 *   sorts remaining projects by consumption desc, and returns at most `limit` rows (default 5, no "Other" row).
 */
export function resolveTopProjectBreakdownRows(
  stats: Pick<AuditStats, "byProject" | "byScope">,
  projects: readonly { id: string; name: string }[] = [],
  limit = BREAKDOWN_PROJECT_ROW_LIMIT,
): AuditProjectUsageRow[] {
  const projectNameById = new Map<string, string>();
  for (const p of projects) {
    if (p.id && p.name) projectNameById.set(p.id, p.name);
  }

  let rows: AuditProjectUsageRow[];
  if (stats.byProject && stats.byProject.length > 0) {
    rows = stats.byProject.map((r) => ({
      ...r,
      name:
        r.kind === "anna"
          ? "ANNA"
          : (r.projectId ? projectNameById.get(r.projectId) : undefined) ?? r.name,
    }));
  } else if (stats.byScope && stats.byScope.length > 0) {
    const grouped = new Map<
      string,
      {
        id: string;
        kind: "anna" | "project";
        name: string;
        projectId: string | null;
        hasPreferredName: boolean;
        aggs: AuditUsageAggregate[];
      }
    >();
    for (const row of stats.byScope) {
      const bucket = resolveProjectBucket(row.scope);
      const projName = bucket.projectId ? projectNameById.get(bucket.projectId) : undefined;
      const existing = grouped.get(bucket.mapKey);
      if (!existing) {
        grouped.set(bucket.mapKey, {
          id: bucket.id,
          kind: bucket.kind,
          name: bucket.kind === "anna" ? "ANNA" : projName ?? bucket.name,
          projectId: bucket.projectId,
          hasPreferredName: Boolean(projName) || row.scope.kind === "bot",
          aggs: [row],
        });
      } else {
        existing.aggs.push(row);
        if (!existing.hasPreferredName && row.scope.kind === "bot" && row.scope.name) {
          existing.name = row.scope.name;
          existing.hasPreferredName = true;
        }
      }
    }
    rows = Array.from(grouped.values()).map((g) => ({
      id: g.id,
      kind: g.kind,
      name: g.name,
      projectId: g.projectId,
      ...mergeUsageAggregates(g.aggs),
    }));
  } else {
    return [];
  }

  return sortProjectUsageRows(rows).slice(0, Math.max(0, limit));
}

/** Builds a complete `AuditStats` snapshot from finished turns + optional filter (for demo / offline mode). */
export function buildAuditStatsFromTurns(
  finished: AgentTurnSummary[],
  filter?: Partial<AuditStatsFilter>,
  runningTurns: AgentTurnSummary[] = [],
  nowMs = Date.now(),
): AuditStats {
  const matched = filter ? filterAuditTurns(finished, filter, nowMs) : finished;
  const last = matched[matched.length - 1];
  const lastDuration = last ? turnDuration(last) : null;
  return {
    runningTurns,
    totalTurns: matched.length,
    totalToolCalls: matched.reduce((n, t) => n + t.toolCallCount, 0),
    lastTurnDurationMs: lastDuration,
    ...usageStatsOfTurns(finished, filter, nowMs),
  };
}

// ---------------------------------------------------------------------------
// Wire parsing (daemon `audit.stats` / `chat.activity` payloads)
// ---------------------------------------------------------------------------

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function parseTokenUsage(raw: unknown): AgentTokenUsage | null {
  if (!raw || typeof raw !== "object") return null;
  const u = raw as Record<string, unknown>;
  const contextTokens = num(u.contextTokens);
  const contextWindow = num(u.contextWindow);
  const out: AgentTokenUsage = {
    inputTokens: num(u.inputTokens),
    cacheCreationTokens: num(u.cacheCreationTokens),
    cacheReadTokens: num(u.cacheReadTokens),
    outputTokens: num(u.outputTokens),
    thinkingTokens: num(u.thinkingTokens),
    ...(contextTokens !== null ? { contextTokens } : {}),
    ...(contextWindow !== null && contextWindow > 0 ? { contextWindow } : {}),
  };
  const any =
    out.inputTokens !== null ||
    out.cacheCreationTokens !== null ||
    out.cacheReadTokens !== null ||
    out.outputTokens !== null ||
    out.thinkingTokens !== null ||
    (out.contextTokens ?? null) !== null ||
    (out.contextWindow ?? null) !== null;
  return any ? out : null;
}

export function parseUsageAggregate(raw: unknown): AuditUsageAggregate | null {
  if (!raw || typeof raw !== "object") return null;
  const a = raw as Record<string, unknown>;
  return {
    turns: num(a.turns) ?? 0,
    toolCalls: num(a.toolCalls) ?? 0,
    turnsWithUsage: num(a.turnsWithUsage) ?? 0,
    usage: parseTokenUsage(a.usage),
    cacheHitPct: num(a.cacheHitPct),
    avgDurationMs: num(a.avgDurationMs),
    outputTokPerSec: num(a.outputTokPerSec),
  };
}

export function parseCliId(v: unknown): CliDriverId | null {
  return isCliDriverId(v) ? v : null;
}

/** The usage fields of an `audit.stats` / `audit.usageStats` result (absent fields → null / undefined, never 0). */
export function parseUsageStats(
  res: Record<string, unknown>,
  parseScope: (raw: unknown) => AgentTraceScope | null,
): Pick<
  AuditStats,
  | "usageTotals"
  | "cacheHitPct"
  | "lastTurnCacheHitPct"
  | "overall"
  | "byCli"
  | "byModel"
  | "byScope"
  | "byProject"
  | "availableModels"
  | "availableClis"
> {
  const overall = parseUsageAggregate(res.overall) ?? undefined;
  const byCli: NonNullable<AuditStats["byCli"]> = [];
  if (Array.isArray(res.byCli)) {
    for (const row of res.byCli) {
      const cli = parseCliId((row as Record<string, unknown> | null)?.cli);
      const agg = parseUsageAggregate(row);
      if (cli && agg) byCli.push({ cli, ...agg });
    }
  }
  const byModel: NonNullable<AuditStats["byModel"]> = [];
  if (Array.isArray(res.byModel)) {
    for (const row of res.byModel) {
      const r = row as Record<string, unknown> | null;
      const cli = parseCliId(r?.cli);
      const agg = parseUsageAggregate(row);
      const modelId = typeof r?.modelId === "string" && r.modelId.trim() ? r.modelId.trim() : null;
      if (cli && agg) byModel.push({ cli, modelId, ...agg });
    }
  }
  const byScope: NonNullable<AuditStats["byScope"]> = [];
  if (Array.isArray(res.byScope)) {
    for (const row of res.byScope) {
      const scope = parseScope((row as Record<string, unknown> | null)?.scope);
      const agg = parseUsageAggregate(row);
      if (scope && agg) byScope.push({ scope, ...agg });
    }
  }
  const byProject: NonNullable<AuditStats["byProject"]> | undefined = Array.isArray(res.byProject)
    ? []
    : undefined;
  if (byProject && Array.isArray(res.byProject)) {
    for (const row of res.byProject) {
      const r = row as Record<string, unknown> | null;
      const agg = parseUsageAggregate(row);
      const id = typeof r?.id === "string" && r.id.trim() ? r.id.trim() : null;
      const kind = r?.kind === "anna" || r?.kind === "project" ? r.kind : null;
      const name = typeof r?.name === "string" && r.name.trim() ? r.name.trim() : id;
      const projectId = typeof r?.projectId === "string" && r.projectId.trim() ? r.projectId.trim() : null;
      if (agg && id && kind && name) {
        byProject.push({ id, kind, name, projectId, ...agg });
      }
    }
  }
  const availableModels: string[] = [];
  if (Array.isArray(res.availableModels)) {
    for (const m of res.availableModels) {
      if (typeof m === "string" && m.trim().length > 0) availableModels.push(m.trim());
    }
  }
  const availableClis: CliDriverId[] = [];
  if (Array.isArray(res.availableClis)) {
    for (const c of res.availableClis) {
      const cli = parseCliId(c);
      if (cli) availableClis.push(cli);
    }
  }
  return {
    usageTotals: parseTokenUsage(res.usageTotals),
    cacheHitPct: num(res.cacheHitPct),
    lastTurnCacheHitPct: num(res.lastTurnCacheHitPct),
    overall,
    byCli,
    byModel,
    byScope,
    ...(byProject !== undefined ? { byProject } : {}),
    availableModels,
    availableClis,
  };
}

// ---------------------------------------------------------------------------
// Formatting ("—" for every unknown value)
// ---------------------------------------------------------------------------

export const NONE = "—";

/** 1234567 → "1,234,567". */
export function formatInt(v: number | null | undefined): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return NONE;
  const neg = v < 0;
  const digits = String(Math.round(Math.abs(v)));
  let out = "";
  for (let i = 0; i < digits.length; i++) {
    if (i > 0 && (digits.length - i) % 3 === 0) out += ",";
    out += digits[i];
  }
  return neg ? `-${out}` : out;
}

/** 1234 → "1.2k", 3770000 → "3.8M", 2570000000 → "2.6B"; below 1000 the plain integer. */
export function formatCompact(v: number | null | undefined): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return NONE;
  const a = Math.abs(v);
  if (a < 1000) return String(Math.round(v));
  const sign = v < 0 ? "-" : "";
  const round1 = (scaledAbs: number) => {
    const rounded = Math.round((scaledAbs + Number.EPSILON) * 10) / 10;
    return trimZero(rounded.toFixed(1));
  };
  if (a < 1_000_000) {
    if (a >= 999_950) return `${sign}1M`;
    return `${sign}${round1(a / 1000)}k`;
  }
  if (a < 1_000_000_000) {
    if (a >= 999_950_000) return `${sign}1B`;
    return `${sign}${round1(a / 1_000_000)}M`;
  }
  return `${sign}${round1(a / 1_000_000_000)}B`;
}

function trimZero(s: string): string {
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
}

/** 87.456 → "87.5%". */
export function formatPct(v: number | null | undefined): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return NONE;
  return `${v.toFixed(1)}%`;
}

/** Output throughput, e.g. "42.3". */
export function formatTokPerSec(v: number | null | undefined): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return NONE;
  return v >= 100 ? String(Math.round(v)) : v.toFixed(1);
}
