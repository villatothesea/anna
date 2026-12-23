import type {
  AgentTraceItemDTO,
  AgentTraceKind,
  AgentTraceScopeDTO,
  AgentTraceScopeKind,
  AgentTraceStatus,
  AgentTokenUsageDTO,
  AgentTurnStatus,
  AgentTurnSummaryDTO,
  AuditCompactRowDTO,
  AuditListCompactDTO,
  AuditListView,
  AuditModelUsageRowDTO,
  AuditProjectUsageRowDTO,
  AuditStatsFilterDTO,
  AuditTimeRange,
  AuditTraceEntryDTO,
  AuditUsageAggregateDTO,
  CliDriverId,
} from "@anna/shared";
import { AUDIT_SUMMARY_TITLE_MAX, computeCacheHitPct } from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { safeJsonParse } from "../../utils/id.ts";

/** Retention: newest N trace rows / turn rows are kept (older ones are trimmed periodically). */
export const MAX_RETAINED_TRACES = 2_000;
export const MAX_RETAINED_TURNS = 2_000;
const TRIM_EVERY_WRITES = 100;

/** Max UTF-8 byte length for any individual string field stored inside `agent_traces.item_json`. */
export const MAX_TRACE_FIELD_BYTES = 8 * 1024;
export const TRACE_TRUNCATION_SUFFIX = "\n...[truncated]";
const MAX_TRACE_SANITIZE_DEPTH = 8;

function sliceUtf8BufferClean(buf: Buffer, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (buf.byteLength <= maxBytes) return buf.toString("utf8");
  let end = maxBytes;
  // Back off any partial multi-byte UTF-8 sequence (continuation bytes 10xxxxxx)
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end -= 1;
  }
  return buf.subarray(0, end).toString("utf8");
}

/**
 * Truncates a string to at most `maxBytes` UTF-8 bytes without splitting multi-byte
 * UTF-8 characters or UTF-16 surrogate pairs, appending `suffix` when truncated.
 */
export function truncateTraceFieldUtf8(
  value: string,
  maxBytes = MAX_TRACE_FIELD_BYTES,
  suffix = TRACE_TRUNCATION_SUFFIX,
): string {
  if (maxBytes <= 0) return "";
  // Fast O(1) path: every UTF-16 code unit encodes to at most 3 UTF-8 bytes
  // (surrogate pairs are 2 code units → 4 bytes = 2 bytes/unit).
  if (value.length * 3 <= maxBytes) return value;
  const buf = Buffer.from(value, "utf8");
  if (buf.byteLength <= maxBytes) return value;
  const suffixBytes = Buffer.byteLength(suffix, "utf8");
  if (suffixBytes >= maxBytes) {
    return sliceUtf8BufferClean(Buffer.from(suffix, "utf8"), maxBytes);
  }
  const contentBudget = maxBytes - suffixBytes;
  return `${sliceUtf8BufferClean(buf, contentBudget)}${suffix}`;
}

function sanitizeTraceValue(
  value: unknown,
  maxFieldBytes: number,
  depth: number,
  seen: WeakSet<object>,
): unknown {
  if (typeof value === "string") {
    return truncateTraceFieldUtf8(value, maxFieldBytes);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (seen.has(value)) {
    return "[Circular]";
  }
  if (depth >= MAX_TRACE_SANITIZE_DEPTH) {
    try {
      return truncateTraceFieldUtf8(JSON.stringify(value), maxFieldBytes);
    } catch {
      return "[Truncated]";
    }
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      let changed = false;
      const out = new Array<unknown>(value.length);
      for (let i = 0; i < value.length; i++) {
        const prev = value[i];
        const next = sanitizeTraceValue(prev, maxFieldBytes, depth + 1, seen);
        if (next !== prev) changed = true;
        out[i] = next;
      }
      return changed ? out : value;
    }
    const obj = value as Record<string, unknown>;
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj)) {
      const prev = obj[key];
      const next = sanitizeTraceValue(prev, maxFieldBytes, depth + 1, seen);
      if (next !== prev) changed = true;
      out[key] = next;
    }
    return changed ? out : value;
  } finally {
    seen.delete(value);
  }
}

/**
 * Sanitizes an `AgentTraceItemDTO` (including any extra runtime fields such as `output`,
 * `content`, `error`, `result`, `detail`, `args`) so every single string field is bounded
 * to `maxFieldBytes` (default 8 KiB) while keeping the object structure valid.
 */
export function sanitizeTraceItemForStorage<T extends AgentTraceItemDTO>(
  item: T,
  maxFieldBytes = MAX_TRACE_FIELD_BYTES,
): T {
  return sanitizeTraceValue(item, maxFieldBytes, 0, new WeakSet()) as T;
}

/**
 * Serializes a trace item for `agent_traces.item_json` with ≤8 KiB per-field UTF-8
 * truncation protection, guaranteed to return valid JSON.
 */
export function serializeTraceItemJson(
  item: AgentTraceItemDTO,
  maxFieldBytes = MAX_TRACE_FIELD_BYTES,
): string {
  const sanitized = sanitizeTraceItemForStorage(item, maxFieldBytes);
  try {
    return JSON.stringify(sanitized);
  } catch {
    const fallback: AgentTraceItemDTO = {
      id: truncateTraceFieldUtf8(String(item.id ?? ""), maxFieldBytes),
      turnId: truncateTraceFieldUtf8(String(item.turnId ?? ""), maxFieldBytes),
      ts: typeof item.ts === "number" && Number.isFinite(item.ts) ? item.ts : Date.now(),
      kind: item.kind,
      title: truncateTraceFieldUtf8(String(item.title ?? item.kind ?? ""), maxFieldBytes),
      ...(typeof item.toolName === "string"
        ? { toolName: truncateTraceFieldUtf8(item.toolName, maxFieldBytes) }
        : {}),
      ...(typeof item.args === "string"
        ? { args: truncateTraceFieldUtf8(item.args, maxFieldBytes) }
        : {}),
      ...(typeof item.detail === "string"
        ? { detail: truncateTraceFieldUtf8(item.detail, maxFieldBytes) }
        : {}),
      ...(typeof item.result === "string"
        ? { result: truncateTraceFieldUtf8(item.result, maxFieldBytes) }
        : {}),
      ...(item.status ? { status: item.status } : {}),
      ...(typeof item.durationMs === "number" && Number.isFinite(item.durationMs)
        ? { durationMs: item.durationMs }
        : {}),
    };
    return JSON.stringify(fallback);
  }
}

interface AgentTraceRow {
  seq: number;
  turn_id: string;
  item_id: string;
  scope_kind: string;
  scope_id: string;
  scope_name: string;
  project_id: string | null;
  kind: string;
  ts: number;
  item_json: string;
}

/** `listSummary` projection: no `item_json` blob, only the one-line fields. */
interface AgentTraceSummaryRow {
  turn_id: string;
  item_id: string;
  scope_kind: string;
  scope_id: string;
  scope_name: string;
  project_id: string | null;
  kind: string;
  ts: number;
  title: string | null;
  tool_name: string | null;
  status: string | null;
  duration_ms: number | null;
  has_detail: number;
}

interface AgentTurnRow {
  turn_id: string;
  scope_kind: string;
  scope_id: string;
  scope_name: string;
  project_id: string | null;
  cli: string;
  status: string;
  step_count: number;
  tool_call_count: number;
  started_at: number;
  ended_at: number | null;
  duration_ms: number | null;
  model_id?: string | null;
  input_tokens?: number | null;
  cache_creation_tokens?: number | null;
  cache_read_tokens?: number | null;
  output_tokens?: number | null;
  thinking_tokens?: number | null;
  cache_hit_pct?: number | null;
}

interface UsageAggRow {
  turns: number;
  tool_calls: number;
  turns_with_usage: number;
  input_tokens: number | null;
  cache_creation_tokens: number | null;
  cache_read_tokens: number | null;
  output_tokens: number | null;
  thinking_tokens: number | null;
  avg_duration_ms: number | null;
  tp_out: number | null;
  tp_ms: number | null;
}

/** SQL aggregate columns (SUM over NULLs stays NULL → "no turn reported this field"). */
const USAGE_AGG_SQL = `
  COUNT(*) AS turns,
  COALESCE(SUM(tool_call_count), 0) AS tool_calls,
  SUM(CASE WHEN input_tokens IS NOT NULL OR cache_creation_tokens IS NOT NULL OR cache_read_tokens IS NOT NULL
            OR output_tokens IS NOT NULL OR thinking_tokens IS NOT NULL THEN 1 ELSE 0 END) AS turns_with_usage,
  SUM(input_tokens) AS input_tokens,
  SUM(cache_creation_tokens) AS cache_creation_tokens,
  SUM(cache_read_tokens) AS cache_read_tokens,
  SUM(output_tokens) AS output_tokens,
  SUM(thinking_tokens) AS thinking_tokens,
  AVG(duration_ms) AS avg_duration_ms,
  SUM(CASE WHEN output_tokens IS NOT NULL AND duration_ms > 0 THEN output_tokens END) AS tp_out,
  SUM(CASE WHEN output_tokens IS NOT NULL AND duration_ms > 0 THEN duration_ms END) AS tp_ms`;

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function mapAggregate(row: UsageAggRow): AuditUsageAggregateDTO {
  const u: AgentTokenUsageDTO = {
    inputTokens: num(row.input_tokens),
    cacheCreationTokens: num(row.cache_creation_tokens),
    cacheReadTokens: num(row.cache_read_tokens),
    outputTokens: num(row.output_tokens),
    thinkingTokens: num(row.thinking_tokens),
  };
  const anyUsage = Object.values(u).some((v) => v !== null);
  const usage = anyUsage ? u : null;
  const tpMs = num(row.tp_ms);
  const tpOut = num(row.tp_out);
  return {
    turns: Number(row.turns),
    toolCalls: Number(row.tool_calls),
    turnsWithUsage: Number(row.turns_with_usage ?? 0),
    usage,
    cacheHitPct: computeCacheHitPct(usage),
    avgDurationMs: row.avg_duration_ms === null ? null : Math.round(Number(row.avg_duration_ms)),
    outputTokPerSec: tpOut !== null && tpMs !== null && tpMs > 0 ? tpOut / (tpMs / 1000) : null,
  };
}

export interface AuditListFilter {
  scopeKind?: AgentTraceScopeKind;
  scopeId?: string;
  kind?: AgentTraceKind;
  turnId?: string;
  beforeTs?: number;
  limit?: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Resolves a time range preset or explicit `sinceMs` into an epoch-ms lower bound (or null for all-time). */
export function resolveAuditSinceMs(
  range?: AuditTimeRange,
  sinceMs?: number,
  nowMs = Date.now(),
): number | null {
  if (typeof sinceMs === "number" && Number.isFinite(sinceMs) && sinceMs >= 0) {
    return Math.floor(sinceMs);
  }
  if (!range || range === "all") return null;
  if (range === "today") {
    const d = new Date(nowMs);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }
  if (range === "7d") return nowMs - 7 * DAY_MS;
  if (range === "30d") return nowMs - 30 * DAY_MS;
  return null;
}

/** Whether any multi-dim filter constraint is active. */
export function hasActiveAuditStatsFilter(filter?: AuditStatsFilterDTO): boolean {
  if (!filter) return false;
  if (typeof filter.sinceMs === "number" && Number.isFinite(filter.sinceMs)) return true;
  if (filter.range && filter.range !== "all") return true;
  if (filter.cli) return true;
  if (filter.modelId && filter.modelId.trim().length > 0) return true;
  if (filter.scope && filter.scope !== "all" && filter.scope.trim().length > 0) return true;
  if (filter.query && filter.query.trim().length > 0) return true;
  return false;
}

function escapeSqlLike(input: string): string {
  return input.replace(/[\\%_]/g, "\\$&");
}

function buildUsageWhere(
  filter?: AuditStatsFilterDTO,
  nowMs = Date.now(),
): { clause: string; args: Array<string | number> } {
  const where: string[] = ["status <> 'running'"];
  const args: Array<string | number> = [];

  if (filter) {
    const since = resolveAuditSinceMs(filter.range, filter.sinceMs, nowMs);
    if (since !== null) {
      where.push("started_at >= ?");
      args.push(since);
    }
    if (filter.cli) {
      where.push("cli = ?");
      args.push(filter.cli);
    }
    const modelId = filter.modelId?.trim();
    if (modelId) {
      where.push("model_id = ?");
      args.push(modelId);
    }
    const scope = filter.scope?.trim();
    if (scope && scope !== "all") {
      if (scope === "anna" || scope === "subagent") {
        where.push("scope_kind = ?");
        args.push(scope);
      } else if (scope.startsWith("bot:")) {
        where.push("scope_kind = 'bot' AND scope_id = ?");
        args.push(scope.slice(4));
      } else if (scope.startsWith("groupchat:")) {
        where.push("scope_kind = 'groupchat' AND scope_id = ?");
        args.push(scope.slice(10));
      } else if (scope.startsWith("subagent:")) {
        where.push("scope_kind = 'subagent' AND scope_id = ?");
        args.push(scope.slice(9));
      } else {
        where.push("scope_id = ?");
        args.push(scope);
      }
    }
    const query = filter.query?.trim().toLowerCase();
    if (query) {
      where.push(
        "LOWER(COALESCE(model_id, '') || ' ' || COALESCE(cli, '') || ' ' || COALESCE(scope_name, '') || ' ' || COALESCE(scope_id, '')) LIKE ? ESCAPE '\\'",
      );
      args.push(`%${escapeSqlLike(query)}%`);
    }
  }

  return { clause: where.join(" AND "), args };
}

export class AgentTraceRepo {
  private readonly sqlite: AnnaSqlite;
  private readonly upsertItemStmt: ReturnType<AnnaSqlite["db"]["query"]>;
  private writes = 0;
  public maxRetainedTraces = MAX_RETAINED_TRACES;
  public maxRetainedTurns = MAX_RETAINED_TURNS;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
    this.upsertItemStmt = this.sqlite.db.query(
      `INSERT INTO agent_traces (turn_id, item_id, scope_kind, scope_id, scope_name, project_id, kind, ts, item_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (turn_id, item_id) DO UPDATE SET
         kind = excluded.kind,
         item_json = excluded.item_json`,
    );
  }

  /** Insert or replace one step (same `turnId` + `item.id` → updated in place, original seq kept). */
  public upsertItem(scope: AgentTraceScopeDTO, item: AgentTraceItemDTO): void {
    this.upsertItemStmt.run(
      item.turnId,
      item.id,
      scope.kind,
      scope.id,
      scope.name,
      scope.projectId,
      item.kind,
      item.ts,
      serializeTraceItemJson(item),
    );
    this.writes++;
    if (this.writes % TRIM_EVERY_WRITES === 0) this.trim();
  }

  /** Batch-upserts multiple trace steps inside a single SQLite transaction. */
  public upsertItemsBatch(
    entries: ReadonlyArray<{ scope: AgentTraceScopeDTO; item: AgentTraceItemDTO }>,
  ): void {
    if (entries.length === 0) return;
    const prevBucket = Math.floor(this.writes / TRIM_EVERY_WRITES);
    this.sqlite.transaction(() => {
      for (const { scope, item } of entries) {
        this.upsertItemStmt.run(
          item.turnId,
          item.id,
          scope.kind,
          scope.id,
          scope.name,
          scope.projectId,
          item.kind,
          item.ts,
          serializeTraceItemJson(item),
        );
      }
    });
    this.writes += entries.length;
    if (Math.floor(this.writes / TRIM_EVERY_WRITES) > prevBucket) {
      this.trim();
    }
  }

  public upsertTurn(turn: AgentTurnSummaryDTO): void {
    this.sqlite.db
      .query(
        `INSERT INTO agent_turns (turn_id, scope_kind, scope_id, scope_name, project_id, cli, status,
           step_count, tool_call_count, started_at, ended_at, duration_ms, model_id,
           input_tokens, cache_creation_tokens, cache_read_tokens, output_tokens, thinking_tokens, cache_hit_pct)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (turn_id) DO UPDATE SET
           status = excluded.status,
           step_count = excluded.step_count,
           tool_call_count = excluded.tool_call_count,
           ended_at = excluded.ended_at,
           duration_ms = excluded.duration_ms,
           model_id = excluded.model_id,
           input_tokens = excluded.input_tokens,
           cache_creation_tokens = excluded.cache_creation_tokens,
           cache_read_tokens = excluded.cache_read_tokens,
           output_tokens = excluded.output_tokens,
           thinking_tokens = excluded.thinking_tokens,
           cache_hit_pct = excluded.cache_hit_pct`,
      )
      .run(
        turn.turnId,
        turn.scope.kind,
        turn.scope.id,
        turn.scope.name,
        turn.scope.projectId,
        turn.cli,
        turn.status,
        turn.stepCount,
        turn.toolCallCount,
        turn.startedAt,
        turn.endedAt,
        turn.durationMs,
        turn.modelId ?? null,
        turn.usage?.inputTokens ?? null,
        turn.usage?.cacheCreationTokens ?? null,
        turn.usage?.cacheReadTokens ?? null,
        turn.usage?.outputTokens ?? null,
        turn.usage?.thinkingTokens ?? null,
        turn.cacheHitPct ?? computeCacheHitPct(turn.usage ?? null),
      );
  }

  public getTurn(turnId: string): AgentTurnSummaryDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM agent_turns WHERE turn_id = ?")
      .get(turnId) as AgentTurnRow | null;
    return row ? mapTurn(row) : null;
  }

  /** Persisted turn summaries of `turnIds` keyed by turnId (unknown / trimmed turns are absent). */
  public getTurns(turnIds: Iterable<string>): Record<string, AgentTurnSummaryDTO> {
    const ids = Array.from(new Set(turnIds)).filter((id) => id.length > 0);
    const out: Record<string, AgentTurnSummaryDTO> = {};
    if (ids.length === 0) return out;
    // One cached statement for any id count: a `IN (?, ?, …)` per arity would mint up to 500 distinct
    // SQL strings and churn Bun's bounded `query()` statement cache (evicting the hot statements).
    const rows = this.sqlite.db
      .query("SELECT * FROM agent_turns WHERE turn_id IN (SELECT value FROM json_each(?))")
      .all(JSON.stringify(ids)) as AgentTurnRow[];
    for (const row of rows) out[row.turn_id] = mapTurn(row);
    return out;
  }

  /**
   * `list` plus the summaries of the turns its items reference (RPC `audit.list`).
   * Defaults to the slim `"summary"` projection (no args / result / detail); `"compact"` returns the
   * same rows columnar in `compact` (scopes / turnIds de-duplicated); `"full"` = legacy rows.
   */
  public listWithTurns(filter: AuditListFilter & { view?: AuditListView } = {}): {
    items: AuditTraceEntryDTO[];
    hasMore: boolean;
    turns: Record<string, AgentTurnSummaryDTO>;
    view: AuditListView;
    compact?: AuditListCompactDTO;
  } {
    const view: AuditListView = filter.view ?? "summary";
    if (view === "full") {
      const page = this.list(filter);
      return { ...page, turns: this.getTurns(page.items.map((e) => e.item.turnId)), view };
    }
    const page = this.listSummary(filter);
    const turns = this.getTurns(page.items.map((e) => e.item.turnId));
    if (view === "summary") return { ...page, turns, view };
    return { items: [], hasMore: page.hasMore, turns, view, compact: encodeCompact(page.items) };
  }

  /**
   * Slim newest-first page: title / toolName / status / durationMs are projected in SQL with
   * `json_extract`, so the (up to ~10 KB) `args` / `result` / `detail` blobs never reach the JS heap.
   */
  public listSummary(filter: AuditListFilter = {}): { items: AuditTraceEntryDTO[]; hasMore: boolean } {
    const { clause, args, limit } = buildListWhere(filter);
    const rows = this.sqlite.db
      .query(
        `SELECT turn_id, item_id, scope_kind, scope_id, scope_name, project_id, kind, ts,
                substr(COALESCE(json_extract(item_json, '$.title'), ''), 1, ${AUDIT_SUMMARY_TITLE_MAX + 1}) AS title,
                json_extract(item_json, '$.toolName') AS tool_name,
                json_extract(item_json, '$.status') AS status,
                json_extract(item_json, '$.durationMs') AS duration_ms,
                (COALESCE(length(json_extract(item_json, '$.detail')), 0)
                  + COALESCE(length(json_extract(item_json, '$.args')), 0)
                  + COALESCE(length(json_extract(item_json, '$.result')), 0)) > 0 AS has_detail
         FROM agent_traces ${clause}
         ORDER BY ts DESC, seq DESC LIMIT ?`,
      )
      .all(...args, limit + 1) as AgentTraceSummaryRow[];
    const hasMore = rows.length > limit;
    return { items: rows.slice(0, limit).map(mapSummaryEntry), hasMore };
  }

  /** One complete stored step (RPC `audit.getDetail`); `turnId` hits the `(turn_id, item_id)` unique index. */
  public getDetail(id: string, turnId?: string): AuditTraceEntryDTO | null {
    const row = turnId
      ? (this.sqlite.db
          .query("SELECT * FROM agent_traces WHERE turn_id = ? AND item_id = ?")
          .get(turnId, id) as AgentTraceRow | null)
      : (this.sqlite.db
          .query("SELECT * FROM agent_traces WHERE item_id = ? ORDER BY seq DESC LIMIT 1")
          .get(id) as AgentTraceRow | null);
    return row ? mapEntry(row) : null;
  }

  /** Lists all persisted trace items for a specific turn (ascending execution order). */
  public listItemsByTurn(turnId: string, limit = 200): AgentTraceItemDTO[] {
    const rows = this.sqlite.db
      .query("SELECT * FROM agent_traces WHERE turn_id = ? ORDER BY seq ASC LIMIT ?")
      .all(turnId, Math.max(1, Math.min(500, Math.floor(limit)))) as AgentTraceRow[];
    return rows.map((r) => mapEntry(r).item);
  }

  /** Returns the most recent turn ID recorded for a given scope (e.g. a Worker `subAgentId`). */
  public getLatestTurnIdForScope(scopeId: string): string | null {
    const row = this.sqlite.db
      .query("SELECT turn_id FROM agent_turns WHERE scope_id = ? ORDER BY started_at DESC LIMIT 1")
      .get(scopeId) as { turn_id: string } | null;
    if (row?.turn_id) return row.turn_id;
    const traceRow = this.sqlite.db
      .query("SELECT turn_id FROM agent_traces WHERE scope_id = ? ORDER BY seq DESC LIMIT 1")
      .get(scopeId) as { turn_id: string } | null;
    return traceRow?.turn_id ?? null;
  }

  /** Newest first. `beforeTs` pages backwards (items with `ts < beforeTs`). Complete rows. */
  public list(filter: AuditListFilter = {}): { items: AuditTraceEntryDTO[]; hasMore: boolean } {
    const { clause, args, limit } = buildListWhere(filter);
    const rows = this.sqlite.db
      .query(`SELECT * FROM agent_traces ${clause} ORDER BY ts DESC, seq DESC LIMIT ?`)
      .all(...args, limit + 1) as AgentTraceRow[];
    const hasMore = rows.length > limit;
    return { items: rows.slice(0, limit).map(mapEntry), hasMore };
  }

  /**
   * Usage panel aggregates over FINISHED turns, computed in SQL (GROUP BY): overall, per CLI, per
   * model (with CLI), and per scope (ANNA / bot / sub-agent / group chat). Supports optional
   * multi-dimensional filtering (time range / sinceMs, cli, modelId, scope, keyword query).
   * Sums only include turns that reported a field.
   */
  public usageStats(
    filter?: AuditStatsFilterDTO,
    nowMs = Date.now(),
  ): {
    overall: AuditUsageAggregateDTO;
    byCli: Array<AuditUsageAggregateDTO & { cli: CliDriverId }>;
    byModel: AuditModelUsageRowDTO[];
    byScope: Array<AuditUsageAggregateDTO & { scope: AgentTraceScopeDTO }>;
    byProject: AuditProjectUsageRowDTO[];
    lastTurnCacheHitPct: number | null;
    lastTurnDurationMs: number | null;
    availableModels: string[];
    availableClis: CliDriverId[];
  } {
    const db = this.sqlite.db;
    const { clause, args } = buildUsageWhere(filter, nowMs);

    const overall = db
      .query(`SELECT ${USAGE_AGG_SQL} FROM agent_turns WHERE ${clause}`)
      .get(...args) as UsageAggRow;

    const byCli = (
      db
        .query(`SELECT cli, ${USAGE_AGG_SQL} FROM agent_turns WHERE ${clause} GROUP BY cli ORDER BY cli`)
        .all(...args) as Array<UsageAggRow & { cli: string }>
    ).map((r) => ({ cli: r.cli as CliDriverId, ...mapAggregate(r) }));

    const byModel = (
      db
        .query(
          `SELECT cli,
                  CASE WHEN model_id IS NOT NULL AND TRIM(model_id) <> '' THEN model_id ELSE NULL END AS norm_model_id,
                  ${USAGE_AGG_SQL}
           FROM agent_turns
           WHERE ${clause}
           GROUP BY cli, COALESCE(NULLIF(TRIM(model_id), ''), '')
           ORDER BY (COALESCE(SUM(input_tokens), 0) + COALESCE(SUM(cache_creation_tokens), 0)
                     + COALESCE(SUM(cache_read_tokens), 0) + COALESCE(SUM(output_tokens), 0)
                     + COALESCE(SUM(thinking_tokens), 0)) DESC,
                    turns DESC,
                    cli ASC,
                    norm_model_id ASC`,
        )
        .all(...args) as Array<UsageAggRow & { cli: string; norm_model_id: string | null }>
    ).map((r) => ({
      cli: r.cli as CliDriverId,
      modelId: r.norm_model_id,
      ...mapAggregate(r),
    }));

    // Exactly one MAX() → SQLite takes the bare scope_name / project_id from the newest turn of the scope.
    const byScope = (
      db
        .query(
          `SELECT scope_kind, scope_id, scope_name, project_id, MAX(started_at) AS last_started, ${USAGE_AGG_SQL}
           FROM agent_turns WHERE ${clause}
           GROUP BY scope_kind, scope_id ORDER BY last_started DESC`,
        )
        .all(...args) as Array<
        UsageAggRow & { scope_kind: string; scope_id: string; scope_name: string; project_id: string | null }
      >
    ).map((r) => ({ scope: mapScope(r), ...mapAggregate(r) }));

    // Project-level breakdown: ANNA pinned first, all workers rolled up into their owning project,
    // sorted by total tokens desc then turns desc (C-114).
    const byProject: AuditProjectUsageRowDTO[] = (
      db
        .query(
          `SELECT
             CASE WHEN f.scope_kind = 'anna' THEN 'anna' ELSE 'project' END AS bucket_kind,
             CASE
               WHEN f.scope_kind = 'anna' THEN 'anna'
               WHEN f.project_id IS NOT NULL AND TRIM(f.project_id) <> '' THEN TRIM(f.project_id)
               WHEN f.scope_kind = 'bot' THEN f.scope_id
               ELSE f.scope_kind || ':' || f.scope_id
             END AS bucket_id,
             CASE
               WHEN f.scope_kind = 'anna' THEN NULL
               WHEN f.project_id IS NOT NULL AND TRIM(f.project_id) <> '' THEN TRIM(f.project_id)
               WHEN f.scope_kind = 'bot' THEN f.scope_id
               ELSE NULL
             END AS bucket_project_id,
             CASE
               WHEN f.scope_kind = 'anna' THEN 'ANNA'
               ELSE COALESCE(
                 MAX(p.name),
                 MAX(CASE WHEN f.scope_kind = 'bot' THEN f.scope_name END),
                 MAX(f.scope_name)
               )
             END AS bucket_name,
             ${USAGE_AGG_SQL}
           FROM (SELECT * FROM agent_turns WHERE ${clause}) AS f
           LEFT JOIN projects p ON p.id = (
             CASE
               WHEN f.scope_kind = 'anna' THEN NULL
               WHEN f.project_id IS NOT NULL AND TRIM(f.project_id) <> '' THEN TRIM(f.project_id)
               WHEN f.scope_kind = 'bot' THEN f.scope_id
               ELSE NULL
             END
           )
           GROUP BY bucket_kind, bucket_id
           ORDER BY
             CASE WHEN bucket_kind = 'anna' THEN 0 ELSE 1 END ASC,
             (COALESCE(SUM(f.input_tokens), 0) + COALESCE(SUM(f.cache_creation_tokens), 0)
               + COALESCE(SUM(f.cache_read_tokens), 0) + COALESCE(SUM(f.output_tokens), 0)
               + COALESCE(SUM(f.thinking_tokens), 0)) DESC,
             turns DESC,
             bucket_name ASC`,
        )
        .all(...args) as Array<
        UsageAggRow & {
          bucket_kind: "anna" | "project";
          bucket_id: string;
          bucket_project_id: string | null;
          bucket_name: string;
        }
      >
    ).map((r) => ({
      id: r.bucket_id,
      kind: r.bucket_kind,
      name: r.bucket_name,
      projectId: r.bucket_project_id,
      ...mapAggregate(r),
    }));

    const lastUsage = db
      .query(
        `SELECT input_tokens, cache_creation_tokens, cache_read_tokens, output_tokens, thinking_tokens
         FROM agent_turns
         WHERE ${clause} AND (input_tokens IS NOT NULL OR cache_creation_tokens IS NOT NULL
           OR cache_read_tokens IS NOT NULL OR output_tokens IS NOT NULL OR thinking_tokens IS NOT NULL)
         ORDER BY COALESCE(ended_at, started_at) DESC LIMIT 1`,
      )
      .get(...args) as Omit<
      UsageAggRow,
      "turns" | "tool_calls" | "turns_with_usage" | "avg_duration_ms" | "tp_out" | "tp_ms"
    > | null;

    const lastDur = db
      .query(
        `SELECT duration_ms FROM agent_turns
         WHERE ${clause} AND ended_at IS NOT NULL AND duration_ms IS NOT NULL
         ORDER BY ended_at DESC LIMIT 1`,
      )
      .get(...args) as { duration_ms: number } | null;

    // Available filter options across all persisted finished turns (unfiltered so switching chips never hides siblings).
    const availableModels = (
      db
        .query(
          `SELECT DISTINCT TRIM(model_id) AS model_id
           FROM agent_turns
           WHERE status <> 'running' AND model_id IS NOT NULL AND TRIM(model_id) <> ''
           ORDER BY model_id ASC`,
        )
        .all() as Array<{ model_id: string }>
    ).map((r) => r.model_id);

    const availableClis = (
      db
        .query(
          `SELECT DISTINCT cli
           FROM agent_turns
           WHERE status <> 'running'
           ORDER BY cli ASC`,
        )
        .all() as Array<{ cli: string }>
    ).map((r) => r.cli as CliDriverId);

    return {
      overall: mapAggregate(overall),
      byCli,
      byModel,
      byScope,
      byProject,
      lastTurnCacheHitPct: lastUsage
        ? computeCacheHitPct({
            inputTokens: num(lastUsage.input_tokens),
            cacheCreationTokens: num(lastUsage.cache_creation_tokens),
            cacheReadTokens: num(lastUsage.cache_read_tokens),
            outputTokens: num(lastUsage.output_tokens),
          })
        : null,
      lastTurnDurationMs: lastDur ? Number(lastDur.duration_ms) : null,
      availableModels,
      availableClis,
    };
  }

  public stats(): { totalTurns: number; totalToolCalls: number; lastTurnDurationMs: number | null } {
    const agg = this.sqlite.db
      .query("SELECT COUNT(*) AS turns, COALESCE(SUM(tool_call_count), 0) AS tools FROM agent_turns")
      .get() as { turns: number; tools: number };
    const last = this.sqlite.db
      .query(
        `SELECT duration_ms FROM agent_turns
         WHERE ended_at IS NOT NULL AND duration_ms IS NOT NULL
         ORDER BY ended_at DESC LIMIT 1`,
      )
      .get() as { duration_ms: number } | null;
    return {
      totalTurns: Number(agg.turns),
      totalToolCalls: Number(agg.tools),
      lastTurnDurationMs: last ? Number(last.duration_ms) : null,
    };
  }

  /** Keeps only the newest `maxRetainedTraces` trace rows and `maxRetainedTurns` turn rows. */
  public trim(): void {
    const cutTrace = this.sqlite.db
      .query("SELECT seq FROM agent_traces ORDER BY seq DESC LIMIT 1 OFFSET ?")
      .get(this.maxRetainedTraces) as { seq: number } | null;
    if (cutTrace) {
      this.sqlite.db.query("DELETE FROM agent_traces WHERE seq <= ?").run(cutTrace.seq);
    }
    const cutTurn = this.sqlite.db
      .query("SELECT started_at FROM agent_turns ORDER BY started_at DESC LIMIT 1 OFFSET ?")
      .get(this.maxRetainedTurns) as { started_at: number } | null;
    if (cutTurn) {
      this.sqlite.db
        .query("DELETE FROM agent_turns WHERE started_at <= ? AND status <> 'running'")
        .run(cutTurn.started_at);
    }
  }

  public countItems(): number {
    const row = this.sqlite.db.query("SELECT COUNT(*) AS n FROM agent_traces").get() as { n: number };
    return Number(row.n);
  }
}

function mapScope(row: {
  scope_kind: string;
  scope_id: string;
  scope_name: string;
  project_id: string | null;
}): AgentTraceScopeDTO {
  return {
    kind: row.scope_kind as AgentTraceScopeKind,
    id: row.scope_id,
    name: row.scope_name,
    projectId: row.project_id,
  };
}

function buildListWhere(filter: AuditListFilter): {
  clause: string;
  args: Array<string | number>;
  limit: number;
} {
  const where: string[] = [];
  const args: Array<string | number> = [];
  if (filter.scopeKind) {
    where.push("scope_kind = ?");
    args.push(filter.scopeKind);
  }
  if (filter.scopeId) {
    where.push("scope_id = ?");
    args.push(filter.scopeId);
  }
  if (filter.kind) {
    where.push("kind = ?");
    args.push(filter.kind);
  }
  if (filter.turnId) {
    where.push("turn_id = ?");
    args.push(filter.turnId);
  }
  if (typeof filter.beforeTs === "number") {
    where.push("ts < ?");
    args.push(filter.beforeTs);
  }
  const limit = Math.max(1, Math.min(1000, Math.floor(filter.limit ?? 200)));
  return { clause: where.length ? `WHERE ${where.join(" AND ")}` : "", args, limit };
}

/** Collapses a stored title to one line capped at `AUDIT_SUMMARY_TITLE_MAX` chars. */
function summarizeTitle(raw: string): string {
  const line = raw.replace(/\s+/g, " ").trim();
  return line.length > AUDIT_SUMMARY_TITLE_MAX ? `${line.slice(0, AUDIT_SUMMARY_TITLE_MAX - 1)}…` : line;
}

const TRACE_STATUSES = new Set<string>(["running", "ok", "error"]);

function mapSummaryEntry(row: AgentTraceSummaryRow): AuditTraceEntryDTO {
  const scope: AgentTraceScopeDTO = mapScope(row);
  const title = summarizeTitle(typeof row.title === "string" ? row.title : "") || row.kind;
  const durationMs = row.duration_ms === null || row.duration_ms === undefined ? null : Number(row.duration_ms);
  return {
    scope,
    item: {
      id: row.item_id,
      turnId: row.turn_id,
      ts: row.ts,
      kind: row.kind as AgentTraceKind,
      title,
      ...(typeof row.tool_name === "string" && row.tool_name ? { toolName: row.tool_name } : {}),
      ...(typeof row.status === "string" && TRACE_STATUSES.has(row.status)
        ? { status: row.status as AgentTraceStatus }
        : {}),
      ...(durationMs !== null && Number.isFinite(durationMs) ? { durationMs } : {}),
      ...(row.has_detail ? { hasDetail: true } : {}),
    },
  };
}

/** Columnar `view: "compact"` encoding of summary rows (scopes / turnIds de-duplicated into tables). */
function encodeCompact(entries: AuditTraceEntryDTO[]): AuditListCompactDTO {
  const scopes: AgentTraceScopeDTO[] = [];
  const scopeIdx = new Map<string, number>();
  const turnIds: string[] = [];
  const turnIdx = new Map<string, number>();
  const rows: AuditCompactRowDTO[] = [];
  for (const { scope, item } of entries) {
    const sKey = `${scope.kind}\u0000${scope.id}\u0000${scope.name}\u0000${scope.projectId ?? ""}`;
    let si = scopeIdx.get(sKey);
    if (si === undefined) {
      si = scopes.length;
      scopes.push(scope);
      scopeIdx.set(sKey, si);
    }
    let ti = turnIdx.get(item.turnId);
    if (ti === undefined) {
      ti = turnIds.length;
      turnIds.push(item.turnId);
      turnIdx.set(item.turnId, ti);
    }
    rows.push([
      si,
      ti,
      item.id,
      item.ts,
      item.kind,
      item.title,
      item.toolName ?? null,
      item.status ?? null,
      typeof item.durationMs === "number" ? item.durationMs : null,
      item.hasDetail ? 1 : 0,
    ]);
  }
  return { scopes, turnIds, rows };
}

function mapEntry(row: AgentTraceRow): AuditTraceEntryDTO {
  const parsed = safeJsonParse<Partial<AgentTraceItemDTO>>(row.item_json, {});
  return {
    scope: mapScope(row),
    item: {
      ...parsed,
      id: row.item_id,
      turnId: row.turn_id,
      ts: row.ts,
      kind: row.kind as AgentTraceKind,
      title: parsed.title ?? row.kind,
    },
  };
}

function mapTurn(row: AgentTurnRow): AgentTurnSummaryDTO {
  const usage: AgentTokenUsageDTO = {
    inputTokens: num(row.input_tokens),
    cacheCreationTokens: num(row.cache_creation_tokens),
    cacheReadTokens: num(row.cache_read_tokens),
    outputTokens: num(row.output_tokens),
    thinkingTokens: num(row.thinking_tokens),
  };
  const hasUsage = Object.values(usage).some((v) => v !== null);
  return {
    modelId: row.model_id ?? null,
    usage: hasUsage ? usage : null,
    cacheHitPct: row.cache_hit_pct ?? null,
    turnId: row.turn_id,
    scope: mapScope(row),
    cli: row.cli as CliDriverId,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    status: row.status as AgentTurnStatus,
    stepCount: row.step_count,
    toolCallCount: row.tool_call_count,
    durationMs: row.duration_ms,
  };
}
