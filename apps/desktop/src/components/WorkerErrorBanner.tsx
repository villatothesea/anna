import type { SubAgent } from "../client/types";
import { t, type Locale } from "../i18n";

/**
 * Resolves a concise, high-signal category badge label for LeftSidebar Worker cards
 * and Briefing V2 red Solar warning callouts.
 */
export function resolveWorkerErrorBadgeLabel(
  category: string | null | undefined,
  code: string | number | null | undefined,
  locale: Locale,
): string {
  const norm = (category ?? "").trim().toLowerCase();
  const codeStr = code != null ? String(code).trim() : "";
  switch (norm) {
    case "invalid_argument":
      return codeStr && /^\d{3}$/.test(codeStr)
        ? locale === "en"
          ? `Bad Request ${codeStr}`
          : `请求异常 ${codeStr}`
        : t(locale, "v2.agentErrorInvalidArg");
    case "quota_exceeded":
    case "quota_limit":
    case "rate_limit":
    case "rate_limited":
    case "quota":
      return t(locale, "v2.agentErrorQuota");
    case "settle_timeout":
      return t(locale, "v2.agentErrorSettleTimeout");
    case "network_error":
    case "timeout_or_network":
      return t(locale, "v2.agentErrorNetwork");
    case "auth_error":
      return t(locale, "v2.agentErrorAuth");
    case "model_unavailable":
      return t(locale, "v2.agentErrorModel");
    case "empty_turn_abort":
      return t(locale, "v2.agentErrorEmptyTurn");
    case "process_error":
    case "process_crash":
    case "unknown_error":
      return t(locale, "v2.agentErrorProcess");
    default:
      return t(locale, "v2.agentStatusError");
  }
}

/** Extracts a concise single-line summary from a SubAgent's structured error payload. */
export function resolveWorkerErrorSummary(
  agent: Pick<SubAgent, "lastError" | "lastErrorMessage">,
): string {
  const raw = (agent.lastError?.message ?? agent.lastErrorMessage ?? "").replace(/\s+/g, " ").trim();
  if (!raw) return "";
  return raw.length > 140 ? `${raw.slice(0, 140).trimEnd()}…` : raw;
}
