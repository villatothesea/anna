/**
 * Deterministic runtime ModelCooldownLedger for 429 / quota_exceeded resilience.
 *
 * Records rate-limited `(cli, modelId)` pairs with a parsed retry-after window (or safe default)
 * and deterministically selects an available fallback model on the active routing ladder without
 * ever picking retired `claude/*` targets unless explicitly configured and enabled.
 */
import type {
  CliDriverId,
  ModelCooldownEntryDTO,
  RoleModelTargetDTO,
  ThinkingLevel,
} from "@anna/shared";

export type ModelCooldownEntry = ModelCooldownEntryDTO;

export const DEFAULT_MODEL_COOLDOWN_MS = 15 * 60_000;
const MIN_MODEL_COOLDOWN_MS = 5_000;
const MAX_MODEL_COOLDOWN_MS = 6 * 3600_000;

/** Default active Antigravity fallback ladder (zero retired claude/* entries). */
export const DEFAULT_ANTIGRAVITY_FALLBACK_LADDER: readonly RoleModelTargetDTO[] = [
  { cli: "antigravity", modelId: "gemini-4-neon", thinking: "high" },
  { cli: "antigravity", modelId: "gemini-helium", thinking: "high" },
  { cli: "antigravity", modelId: "gemini-4-carbon", thinking: "high" },
];

export function modelCooldownKey(cli: CliDriverId, modelId?: string | null): string {
  return `${cli}:${(modelId ?? "").trim().toLowerCase()}`;
}

/**
 * Deterministically parses human / HTTP retry-after hints (e.g. `"15m"`, `"90s"`, `"1h 30m"`,
 * `"5 minutes"`, `"45 seconds"`, `"120"`) into milliseconds bounded by `[5s, 6h]`.
 */
export function parseRetryAfterMs(
  hint?: string | null,
  defaultMs = DEFAULT_MODEL_COOLDOWN_MS,
): number {
  const raw = hint?.trim() ?? "";
  if (!raw) return defaultMs;

  // Compound or single duration: e.g. "1h 15m", "15m", "90s", "2 hours", "30 seconds"
  let totalMs = 0;
  let matched = false;
  const unitRe = /(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours|m|min|mins|minute|minutes|s|sec|secs|second|seconds)\b/gi;
  for (const m of raw.matchAll(unitRe)) {
    const val = Number.parseFloat(m[1] ?? "");
    const unit = (m[2] ?? "").toLowerCase();
    if (!Number.isFinite(val) || val <= 0) continue;
    matched = true;
    if (unit.startsWith("h")) totalMs += val * 3600_000;
    else if (unit.startsWith("m")) totalMs += val * 60_000;
    else totalMs += val * 1000;
  }
  if (matched && totalMs > 0) {
    return Math.max(MIN_MODEL_COOLDOWN_MS, Math.min(MAX_MODEL_COOLDOWN_MS, Math.round(totalMs)));
  }

  // Plain integer seconds (HTTP Retry-After header style)
  if (/^\d+$/.test(raw)) {
    const secs = Number.parseInt(raw, 10);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.max(MIN_MODEL_COOLDOWN_MS, Math.min(MAX_MODEL_COOLDOWN_MS, secs * 1000));
    }
  }

  return defaultMs;
}

export class ModelCooldownLedger {
  private readonly entries = new Map<string, ModelCooldownEntry>();

  public recordCooldown(input: {
    cli: CliDriverId;
    modelId?: string | null;
    retryAfterHint?: string | null;
    reason?: string;
    cooldownMs?: number;
    now?: number;
  }): ModelCooldownEntry {
    const now = input.now ?? Date.now();
    const normModel = (input.modelId ?? "").trim();
    const key = modelCooldownKey(input.cli, normModel);
    const cooldownMs =
      typeof input.cooldownMs === "number" && Number.isFinite(input.cooldownMs) && input.cooldownMs > 0
        ? Math.max(MIN_MODEL_COOLDOWN_MS, Math.min(MAX_MODEL_COOLDOWN_MS, Math.round(input.cooldownMs)))
        : parseRetryAfterMs(input.retryAfterHint, DEFAULT_MODEL_COOLDOWN_MS);
    const prev = this.entries.get(key);
    const entry: ModelCooldownEntry = {
      key,
      cli: input.cli,
      modelId: normModel,
      reason: (input.reason ?? "429 quota_exceeded").trim().slice(0, 240),
      retryAfterHint: input.retryAfterHint?.trim() || null,
      startedAt: now,
      expiresAt: now + cooldownMs,
      cooldownMs,
      hits: (prev?.hits ?? 0) + 1,
    };
    this.entries.set(key, entry);
    return entry;
  }

  public getCooldown(
    cli: CliDriverId,
    modelId?: string | null,
    now = Date.now(),
  ): ModelCooldownEntry | null {
    const key = modelCooldownKey(cli, modelId);
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= now) {
      this.entries.delete(key);
      return null;
    }
    return entry;
  }

  public isCoolingDown(cli: CliDriverId, modelId?: string | null, now = Date.now()): boolean {
    return this.getCooldown(cli, modelId, now) !== null;
  }

  public listActive(now = Date.now()): ModelCooldownEntry[] {
    const out: ModelCooldownEntry[] = [];
    for (const [k, entry] of this.entries.entries()) {
      if (entry.expiresAt <= now) {
        this.entries.delete(k);
      } else {
        out.push(entry);
      }
    }
    return out;
  }

  public clear(cli?: CliDriverId, modelId?: string | null): number {
    if (!cli) {
      const prev = this.entries.size;
      this.entries.clear();
      return prev;
    }
    if (modelId !== undefined) {
      return this.entries.delete(modelCooldownKey(cli, modelId)) ? 1 : 0;
    }
    let removed = 0;
    for (const [k, entry] of this.entries.entries()) {
      if (entry.cli === cli) {
        this.entries.delete(k);
        removed += 1;
      }
    }
    return removed;
  }

  /**
   * Selects the best non-cooling fallback model target.
   * Priority:
   *  1. Explicit role `fallbackModel` (if distinct from current, enabled, and not cooling down)
   *  2. Active Antigravity routing ladder (`gemini-4-neon` / `gemini-helium` / `gemini-4-carbon`)
   * Never recommends `claude/*` unless explicitly passed as `roleFallback` AND enabled.
   */
  public selectAvailableFallback(input: {
    current: { cli: CliDriverId; modelId?: string | null; thinking?: ThinkingLevel | null };
    roleFallback?: RoleModelTargetDTO | null;
    disabledClis?: ReadonlySet<CliDriverId>;
    now?: number;
  }): RoleModelTargetDTO | null {
    const now = input.now ?? Date.now();
    const curKey = modelCooldownKey(input.current.cli, input.current.modelId);
    const candidates: RoleModelTargetDTO[] = [];

    if (input.roleFallback) {
      candidates.push(input.roleFallback);
    }
    for (const ladder of DEFAULT_ANTIGRAVITY_FALLBACK_LADDER) {
      candidates.push({
        ...ladder,
        thinking: input.current.thinking ?? ladder.thinking,
      });
    }

    const seen = new Set<string>();
    for (const cand of candidates) {
      const k = modelCooldownKey(cand.cli, cand.modelId);
      if (seen.has(k) || k === curKey) continue;
      seen.add(k);
      if (input.disabledClis?.has(cand.cli)) continue;
      // Never auto-route to retired claude CLI unless it was explicitly the user's configured roleFallback
      if (cand.cli === "claude" && cand !== input.roleFallback) continue;
      if (this.isCoolingDown(cand.cli, cand.modelId, now)) continue;
      return cand;
    }
    return null;
  }
}
