/**
 * Native token-usage extraction (zero estimation): every number comes from a field the CLI itself
 * reported; a field it did not report stays `null`, and a turn with no usage at all is `null`.
 * Normalized to {@link AgentTokenUsageDTO}: `inputTokens` = NON-cached, non-cache-write input, so total
 * input = input + cacheCreation + cacheRead. `thinkingTokens` is informational: on every CLI below it is
 * a SUBSET of `outputTokens` (never add it on top).
 *
 * - claude stream-json — `result.usage` (cumulative over all API calls of the run) =
 *   { input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens,
 *     output_tokens_details?.thinking_tokens }. Fallback when no result envelope: per-`assistant` message
 *   usage, deduplicated by `message.id` (each content block of one API call repeats the same usage).
 *   output_tokens INCLUDES thinking.
 * - codex `turn.completed.usage` = { input_tokens (INCLUDES cached), cached_input_tokens, output_tokens,
 *   reasoning_output_tokens? } → input = input_tokens − cached_input_tokens, cacheCreation = null.
 *   output_tokens INCLUDES reasoning (OpenAI semantics).
 * - agy ACP `session/prompt` result `usage` (ACP unstable `Usage`) = { inputTokens, outputTokens,
 *   cachedReadTokens, cachedWriteTokens, thoughtTokens, totalTokens } — verified on agy 1.5.x:
 *   totalTokens == inputTokens + outputTokens + cachedReadTokens + cachedWriteTokens, i.e. inputTokens
 *   excludes the cached part and outputTokens already includes thoughtTokens.
 * - agy `--print` `result.usage`: same names as ACP when present (camelCase) — otherwise null.
 */
import {
  DEFAULT_CLI_PRICING,
  type AgentTokenUsageDTO,
  type CliDriverId,
  type CliPricingEntryDTO,
  type CliPricingTableDTO,
} from "@anna/shared";

function n(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

function rec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function finalize(u: AgentTokenUsageDTO): AgentTokenUsageDTO | null {
  const any =
    u.inputTokens !== null ||
    u.cacheCreationTokens !== null ||
    u.cacheReadTokens !== null ||
    u.outputTokens !== null ||
    (u.thinkingTokens ?? null) !== null ||
    (u.contextTokens ?? null) !== null ||
    (u.contextWindow ?? null) !== null;
  return any ? u : null;
}

/** Claude `usage` object (result envelope or one assistant message). */
export function claudeUsage(raw: unknown): AgentTokenUsageDTO | null {
  const u = rec(raw);
  if (!u) return null;
  const details = rec(u.output_tokens_details);
  return finalize({
    inputTokens: n(u.input_tokens),
    cacheCreationTokens: n(u.cache_creation_input_tokens),
    cacheReadTokens: n(u.cache_read_input_tokens),
    outputTokens: n(u.output_tokens),
    thinkingTokens: n(details?.thinking_tokens),
  });
}

/** Codex `turn.completed.usage` (with optional official `model_context_window` / `context_window`). */
export function codexUsage(raw: unknown, envelopeContextWindow?: unknown): AgentTokenUsageDTO | null {
  const u = rec(raw);
  if (!u) return null;
  const input = n(u.input_tokens);
  const cached = n(u.cached_input_tokens);
  const nonCachedInput = input === null ? null : Math.max(0, input - (cached ?? 0));
  const explicitContextTokens = n(u.context_tokens ?? u.contextTokens);
  const derivedContextTokens =
    explicitContextTokens !== null
      ? explicitContextTokens
      : input !== null
        ? input
        : cached !== null
          ? cached
          : null;
  const contextWindow = n(
    u.model_context_window ?? u.context_window ?? u.contextWindow ?? envelopeContextWindow,
  );
  return finalize({
    inputTokens: nonCachedInput,
    cacheCreationTokens: null,
    cacheReadTokens: cached,
    outputTokens: n(u.output_tokens),
    thinkingTokens: n(u.reasoning_output_tokens),
    ...(derivedContextTokens !== null ? { contextTokens: derivedContextTokens } : {}),
    ...(contextWindow !== null && contextWindow > 0 ? { contextWindow } : {}),
  });
}

/** ACP (`agy acp`) `session/prompt` result `usage`; also agy `--print` `result.usage` when camelCase. */
export function acpUsage(raw: unknown): AgentTokenUsageDTO | null {
  const u = rec(raw);
  if (!u) return null;
  return finalize({
    inputTokens: n(u.inputTokens),
    cacheCreationTokens: n(u.cachedWriteTokens),
    cacheReadTokens: n(u.cachedReadTokens),
    outputTokens: n(u.outputTokens),
    thinkingTokens: n(u.thoughtTokens),
  });
}

/** Pi (`pi --mode json`) `usage`: `{ input, output, cacheRead, cacheWrite, totalTokens, cost?: { total? } }`. */
export function piUsage(raw: unknown): AgentTokenUsageDTO | null {
  const u = rec(raw);
  if (!u) return null;
  const inputTokens = n(u.input ?? u.inputTokens);
  const cacheReadTokens = n(u.cacheRead ?? u.cacheReadTokens);
  const cacheCreationTokens = n(u.cacheWrite ?? u.cacheWriteTokens);
  const outputTokens = n(u.output ?? u.outputTokens);
  const thinkingTokens = n(u.thinking ?? u.reasoning ?? u.thoughtTokens);
  const hasInput = inputTokens !== null || cacheReadTokens !== null || cacheCreationTokens !== null;
  const contextTokens = hasInput
    ? (inputTokens ?? 0) + (cacheReadTokens ?? 0) + (cacheCreationTokens ?? 0)
    : null;
  return finalize({
    inputTokens,
    cacheCreationTokens,
    cacheReadTokens,
    outputTokens,
    thinkingTokens,
    ...(contextTokens !== null && contextTokens > 0 ? { contextTokens } : {}),
  });
}

/** OpenCode `step_finish` `part.tokens`: `{ input, output, reasoning?, cache?: { read?, write? } }`. */
export function opencodeUsage(raw: unknown, partContextWindow?: unknown): AgentTokenUsageDTO | null {
  const u = rec(raw);
  if (!u) return null;
  const cache = rec(u.cache);
  const inputTokens = n(u.input);
  const cacheCreationTokens = n(cache?.write ?? u.cacheWrite ?? u.cache_write);
  const cacheReadTokens = n(cache?.read ?? u.cacheRead ?? u.cache_read);
  const hasInput = inputTokens !== null || cacheCreationTokens !== null || cacheReadTokens !== null;
  const stepContextTokens = hasInput
    ? (inputTokens ?? 0) + (cacheCreationTokens ?? 0) + (cacheReadTokens ?? 0)
    : null;
  const contextWindow = n(u.contextWindow ?? u.context_window ?? partContextWindow);
  return finalize({
    inputTokens,
    cacheCreationTokens,
    cacheReadTokens,
    outputTokens: n(u.output),
    thinkingTokens: n(u.reasoning ?? u.thinking),
    ...(stepContextTokens !== null && stepContextTokens > 0 ? { contextTokens: stepContextTokens } : {}),
    ...(contextWindow !== null && contextWindow > 0 ? { contextWindow } : {}),
  });
}

/**
 * Per-run claude accumulator: the `result` envelope's usage wins (already cumulative for the run);
 * otherwise the per-API-call usages are summed once per `message.id`.
 * Tracks the latest API call's exact prompt occupancy (`contextTokens`) and official `modelUsage.*.contextWindow`
 * so multi-tool turns report true context-window usage rather than cumulative billing sums.
 */
export class ClaudeUsageAccumulator {
  private result: AgentTokenUsageDTO | null = null;
  private readonly perMessage = new Map<string, AgentTokenUsageDTO>();
  private lastCallContextTokens: number | null = null;
  private officialContextWindow: number | null = null;

  public onAssistant(message: Record<string, unknown>): void {
    const id = typeof message.id === "string" ? message.id : null;
    const u = claudeUsage(message.usage);
    if (id && u) this.perMessage.set(id, u); // last copy per API call (blocks repeat the same usage)
    if (u && (u.inputTokens !== null || u.cacheCreationTokens !== null || u.cacheReadTokens !== null)) {
      const occ = (u.inputTokens ?? 0) + (u.cacheCreationTokens ?? 0) + (u.cacheReadTokens ?? 0);
      if (occ > 0) this.lastCallContextTokens = occ;
    }
  }

  public onResult(usage: unknown, modelUsage?: unknown): void {
    const u = claudeUsage(usage);
    if (u) this.result = u;
    const mu = rec(modelUsage);
    if (mu) {
      for (const entry of Object.values(mu)) {
        const entryRec = rec(entry);
        const win = n(entryRec?.contextWindow ?? entryRec?.context_window);
        if (win !== null && win > 0) {
          this.officialContextWindow = Math.max(this.officialContextWindow ?? 0, win);
        }
      }
    }
  }

  public total(): AgentTokenUsageDTO | null {
    const base =
      this.result ?? (this.perMessage.size > 0 ? sumUsage([...this.perMessage.values()]) : null);
    if (!base) return null;
    return {
      ...base,
      ...(this.lastCallContextTokens !== null ? { contextTokens: this.lastCallContextTokens } : {}),
      ...(this.officialContextWindow !== null ? { contextWindow: this.officialContextWindow } : {}),
    };
  }
}

/** Field-wise sum; a field stays null unless at least one input reported it. */
export function sumUsage(list: Array<AgentTokenUsageDTO | null | undefined>): AgentTokenUsageDTO | null {
  const acc: AgentTokenUsageDTO = {
    inputTokens: null,
    cacheCreationTokens: null,
    cacheReadTokens: null,
    outputTokens: null,
    thinkingTokens: null,
  };
  const add = (k: keyof AgentTokenUsageDTO, v: number | null | undefined) => {
    if (typeof v !== "number") return;
    acc[k] = ((acc[k] as number | null) ?? 0) + v;
  };
  let latestContextTokens: number | null = null;
  let latestContextWindow: number | null = null;
  for (const u of list) {
    if (!u) continue;
    add("inputTokens", u.inputTokens);
    add("cacheCreationTokens", u.cacheCreationTokens);
    add("cacheReadTokens", u.cacheReadTokens);
    add("outputTokens", u.outputTokens);
    add("thinkingTokens", u.thinkingTokens);
    if (typeof u.contextTokens === "number" && Number.isFinite(u.contextTokens) && u.contextTokens >= 0) {
      latestContextTokens = u.contextTokens;
    }
    if (typeof u.contextWindow === "number" && Number.isFinite(u.contextWindow) && u.contextWindow > 0) {
      latestContextWindow = u.contextWindow;
    }
  }
  if (latestContextTokens !== null) {
    acc.contextTokens = latestContextTokens;
  }
  if (latestContextWindow !== null) {
    acc.contextWindow = latestContextWindow;
  }
  return finalize(acc);
}

const ONE_MILLION = 1_000_000;

export interface ResolvedCliPricing {
  key: string;
  pricing: CliPricingEntryDTO;
}

export interface UsageCostEstimate {
  costUsd: number;
  matchedKey: string;
  pricing: CliPricingEntryDTO;
  breakdown: {
    inputUsd: number;
    outputUsd: number;
    cacheReadUsd: number;
    cacheWriteUsd: number;
  };
}

function isValidPricingEntry(v: unknown): v is CliPricingEntryDTO {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  const ok = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0;
  return (
    ok(r.inputPerMillion) &&
    ok(r.outputPerMillion) &&
    ok(r.cacheReadPerMillion) &&
    ok(r.cacheWritePerMillion)
  );
}

function lookupKeyInTable(
  table: CliPricingTableDTO | null | undefined,
  candidateKey: string,
): ResolvedCliPricing | null {
  if (!table || !candidateKey) return null;
  if (Object.prototype.hasOwnProperty.call(table, candidateKey) && isValidPricingEntry(table[candidateKey])) {
    return { key: candidateKey, pricing: table[candidateKey] };
  }
  const lower = candidateKey.toLowerCase();
  for (const [k, v] of Object.entries(table)) {
    if (k.toLowerCase() === lower && isValidPricingEntry(v)) {
      return { key: k, pricing: v };
    }
  }
  return null;
}

/**
 * Resolves the effective per-million-token pricing entry for `(cli, modelId)`.
 *
 * Precedence:
 *  1. User-configured `pricingTable`: `cli:modelId` → `cli:baseModel` (strips `[1m]` suffix) → `cli`
 *  2. Built-in `DEFAULT_CLI_PRICING`: `cli:modelId` → `cli:baseModel` → `cli`
 */
export function resolveCliPricing(
  cli: CliDriverId | string,
  modelId?: string | null,
  pricingTable?: CliPricingTableDTO | null,
): ResolvedCliPricing | null {
  const cleanCli = String(cli ?? "").trim();
  if (!cleanCli) return null;
  const cleanModel = typeof modelId === "string" ? modelId.trim() : "";
  const strippedModel = cleanModel.replace(/\[[^\]]+\]$/, "").trim();

  const candidates: string[] = [];
  if (cleanModel) {
    candidates.push(`${cleanCli}:${cleanModel}`);
    if (strippedModel && strippedModel !== cleanModel) {
      candidates.push(`${cleanCli}:${strippedModel}`);
    }
  }
  candidates.push(cleanCli);

  for (const key of candidates) {
    const found = lookupKeyInTable(pricingTable, key);
    if (found) return found;
  }
  for (const key of candidates) {
    const found = lookupKeyInTable(DEFAULT_CLI_PRICING, key);
    if (found) return found;
  }
  return null;
}

/**
 * Transparent token-based cost calculation:
 *   inputTokens         × inputPerMillion      / 1,000,000
 * + outputTokens        × outputPerMillion     / 1,000,000
 * + cacheReadTokens     × cacheReadPerMillion  / 1,000,000
 * + cacheCreationTokens × cacheWritePerMillion / 1,000,000
 *
 * Returns `null` when `usage` is null/empty or no pricing entry can be resolved.
 */
export function estimateUsageCostUsd(
  usage: AgentTokenUsageDTO | null | undefined,
  opts: {
    cli: CliDriverId | string;
    modelId?: string | null;
    pricingTable?: CliPricingTableDTO | null;
  },
): UsageCostEstimate | null {
  if (!usage) return null;
  const hasBillableTokens =
    usage.inputTokens !== null ||
    usage.outputTokens !== null ||
    usage.cacheReadTokens !== null ||
    usage.cacheCreationTokens !== null;
  if (!hasBillableTokens) return null;

  const resolved = resolveCliPricing(opts.cli, opts.modelId, opts.pricingTable);
  if (!resolved) return null;

  const { pricing, key } = resolved;
  const inputUsd = ((usage.inputTokens ?? 0) / ONE_MILLION) * pricing.inputPerMillion;
  const outputUsd = ((usage.outputTokens ?? 0) / ONE_MILLION) * pricing.outputPerMillion;
  const cacheReadUsd = ((usage.cacheReadTokens ?? 0) / ONE_MILLION) * pricing.cacheReadPerMillion;
  const cacheWriteUsd = ((usage.cacheCreationTokens ?? 0) / ONE_MILLION) * pricing.cacheWritePerMillion;
  const costUsd = inputUsd + outputUsd + cacheReadUsd + cacheWriteUsd;

  return {
    costUsd,
    matchedKey: key,
    pricing,
    breakdown: {
      inputUsd,
      outputUsd,
      cacheReadUsd,
      cacheWriteUsd,
    },
  };
}

/**
 * Resolves the final USD cost for a turn:
 * prioritizes transparent `usage × user cliPricing` calculation whenever native token usage is
 * available, and falls back to the CLI's self-reported `reportedCostUsd` only when token usage is absent.
 */
export function resolveTurnCostUsd(opts: {
  cli: CliDriverId | string;
  modelId?: string | null;
  usage?: AgentTokenUsageDTO | null;
  reportedCostUsd?: number;
  pricingTable?: CliPricingTableDTO | null;
}): number {
  const estimated = estimateUsageCostUsd(opts.usage, {
    cli: opts.cli,
    modelId: opts.modelId,
    pricingTable: opts.pricingTable,
  });
  if (estimated !== null) {
    return estimated.costUsd;
  }
  return typeof opts.reportedCostUsd === "number" &&
    Number.isFinite(opts.reportedCostUsd) &&
    opts.reportedCostUsd > 0
    ? opts.reportedCostUsd
    : 0;
}
