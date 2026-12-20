/**
 * Shared canonical model display formatting for Desktop and Mobile.
 *
 * Rules:
 * - Thinking intensity is always uppercase: `OFF | LOW | MED | HIGH | EXTRA`.
 * - Single-space separated (no middle dots `·`).
 * - Composer / model picker selections include context window when present:
 *   `Gemini 4 Neon HIGH 1M`, `Claude Opus 5.5 MED 200K`.
 * - Agent / Worker rows & cards omit context window:
 *   `Gemini 4 Neon HIGH`.
 */

export function formatThinkingUpper(
  raw?: string | null,
  opts?: { omitOff?: boolean },
): string {
  const s = (raw ?? "").trim().toLowerCase();
  if (!s || s === "host") return "";
  if (s === "off") return opts?.omitOff ? "" : "OFF";
  if (s === "low") return "LOW";
  if (s === "medium" || s === "med") return "MED";
  if (s === "high") return "HIGH";
  if (s === "extra" || s === "max") return "EXTRA";
  return "";
}

export function formatContextUpper(raw?: string | null): string {
  const s = (raw ?? "").trim();
  if (!s) return "";
  const lower = s.toLowerCase();
  if (lower === "1m" || lower === "1000k") return "1M";
  if (lower === "200k") return "200K";
  return s.toUpperCase();
}

export function cleanRawModelId(raw?: string | null): string {
  const s = (raw ?? "").trim();
  if (!s) return "";
  return s.replace(/^models\//i, "").replace(/-202\d{5}$/, "");
}

export interface FormatModelSelectionParams {
  /** Preferred human-readable display name (e.g. `Gemini 4 Neon`). */
  modelLabel?: string | null;
  /** Raw model identifier fallback when no display label is available. */
  modelId?: string | null;
  /** Last-resort fallback name (e.g. CLI display name). */
  fallbackName?: string | null;
  thinking?: string | null;
  /** Context window token (e.g. `"1m"` / `"200k"`). */
  context?: string | null;
  /** Include context window token (`true` for Composer/Settings, `false` for Agent/Worker cards). */
  includeContext?: boolean;
  /** Omit `"OFF"` thinking token when true (default `false`). */
  omitOffThinking?: boolean;
}

export function formatModelSelectionSummary(params: FormatModelSelectionParams): string {
  const name =
    (params.modelLabel ?? "").trim() ||
    cleanRawModelId(params.modelId) ||
    (params.fallbackName ?? "").trim();
  const think = formatThinkingUpper(params.thinking, { omitOff: params.omitOffThinking });
  const ctx = params.includeContext ? formatContextUpper(params.context) : "";
  return [name, think, ctx].filter(Boolean).join(" ");
}
