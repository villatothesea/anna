/**
 * Pure helpers that map ANNA's `(modelId, thinkingLevel)` onto an ACP agent's advertised
 * session `configOptions` (stable ACP v1: `category: "model" | "thought_level"`).
 *
 * Real `agy acp` (1.5.x) advertises e.g.
 *   { id: "model", category: "model", options: [{ value: "gemini-4-neon" }, …, { value: "claude-opus-5-5" }] }
 *   { id: "thought_level", category: "thought_level", options: [low, medium, high, xhigh] }
 * while ANNA may hold either the base id (`gemini-4-neon`) or a legacy merged id (`gemini-4-neon-high`).
 * Unknown ids never throw: they resolve to "keep the session default" plus a warning.
 */
import type { CliDriverId, ThinkingLevel } from "@anna/shared";

export interface AcpConfigSelectOption {
  value: string;
  name: string;
}

export interface AcpConfigOptionLike {
  id: string;
  name?: string;
  category?: string | null;
  type?: string;
  currentValue?: unknown;
  options?: unknown;
}

export interface AcpConfigChange {
  configId: string;
  value: string;
}

/** Flattens `SessionConfigSelectOptions` (plain list or grouped list). */
export function flattenSelectOptions(raw: unknown): AcpConfigSelectOption[] {
  if (!Array.isArray(raw)) return [];
  const out: AcpConfigSelectOption[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (Array.isArray(rec.options)) {
      out.push(...flattenSelectOptions(rec.options));
    } else if (typeof rec.value === "string") {
      out.push({ value: rec.value, name: typeof rec.name === "string" ? rec.name : rec.value });
    }
  }
  return out;
}

export function findConfigOption(
  configOptions: readonly AcpConfigOptionLike[] | null | undefined,
  category: "model" | "thought_level" | "mode",
): AcpConfigOptionLike | null {
  if (!configOptions) return null;
  return (
    configOptions.find((o) => o.category === category && o.type !== "boolean") ??
    configOptions.find((o) => o.id === category && o.type !== "boolean") ??
    null
  );
}

export interface AcpSessionModesLike {
  currentModeId?: string | null;
  availableModes?: Array<{ id?: string; modeId?: string; name?: string }>;
}

export type ModeResolution =
  | {
      transport: "config_option";
      configId: string;
      value: string;
      currentValue: string | null;
      warning?: string;
    }
  | {
      transport: "set_mode";
      modeId: string;
      currentModeId: string | null;
      warning?: string;
    }
  | {
      transport: null;
      warning?: string;
    };

/**
 * Resolves ANNA's requested `workMode` onto an ACP session's advertised `configOptions[category="mode"]`
 * or `modes.availableModes` (`session/set_mode`).
 * - MiniMax Code maps `code` & `work` onto ACP `"default"` and `plan` onto ACP `"plan"`.
 * - Unknown / unsupported modes degrade gracefully to `transport: null` with a warning.
 */
export function resolveModeOption(
  modeOption: AcpConfigOptionLike | null,
  sessionModes: AcpSessionModesLike | null | undefined,
  workMode: string | null | undefined,
  cli?: CliDriverId,
): ModeResolution {
  const rawWanted = (workMode ?? "").trim();
  if (!rawWanted) return { transport: null };
  const lower = rawWanted.toLowerCase();
  const candidates: string[] =
    cli === "minimax"
      ? lower === "plan"
        ? ["plan"]
        : ["default", lower]
      : [lower];

  const cfgOptions = flattenSelectOptions(modeOption?.options);
  if (modeOption && cfgOptions.length > 0) {
    for (const cand of candidates) {
      const c = norm(cand);
      const hit = cfgOptions.find((o) => norm(o.value) === c) ?? cfgOptions.find((o) => norm(o.name) === c);
      if (hit) {
        return {
          transport: "config_option",
          configId: modeOption.id,
          value: hit.value,
          currentValue: typeof modeOption.currentValue === "string" ? modeOption.currentValue : null,
        };
      }
    }
  }

  const avail = Array.isArray(sessionModes?.availableModes) ? sessionModes.availableModes : [];
  if (avail.length > 0) {
    for (const cand of candidates) {
      const c = norm(cand);
      const hit = avail.find((m) => {
        const id = (m.id ?? m.modeId ?? "").trim();
        const name = (m.name ?? "").trim();
        return (id && norm(id) === c) || (name && norm(name) === c);
      });
      const hitId = (hit?.id ?? hit?.modeId ?? "").trim();
      if (hitId) {
        return {
          transport: "set_mode",
          modeId: hitId,
          currentModeId: typeof sessionModes?.currentModeId === "string" ? sessionModes.currentModeId : null,
        };
      }
    }
  }

  return {
    transport: null,
    warning: `work mode "${rawWanted}" is not offered by this ACP agent; keeping session default`,
  };
}

const norm = (s: string) => s.trim().toLowerCase().replace(/[\s_.()]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");

/** Suffixes agy uses for merged `<base>-<effort>` model ids. */
const EFFORT_SUFFIXES: Array<[string, ThinkingLevel]> = [
  ["xhigh", "extra"],
  ["high", "high"],
  ["medium", "medium"],
  ["low", "low"],
];

/** Candidate option values per ANNA thinking level, most preferred first. */
const THINKING_CANDIDATES: Record<ThinkingLevel, string[]> = {
  off: ["none", "off", "minimal", "low"],
  low: ["low", "minimal"],
  medium: ["medium"],
  high: ["high"],
  extra: ["xhigh", "extra", "max", "high"],
};

export interface ModelResolution {
  /** Option value to set, or null to keep the session default. */
  value: string | null;
  /** Thinking level implied by a legacy merged id (e.g. `-high`), if any. */
  impliedThinking: ThinkingLevel | null;
  warning?: string;
}

export function resolveModelOption(
  modelOption: AcpConfigOptionLike | null,
  modelId: string | null | undefined,
): ModelResolution {
  const wanted = (modelId ?? "").trim();
  if (!wanted) return { value: null, impliedThinking: null };
  const options = flattenSelectOptions(modelOption?.options);
  if (!modelOption || options.length === 0) {
    return { value: null, impliedThinking: null, warning: `agent exposes no model option; keeping default (wanted ${wanted})` };
  }
  const w = norm(wanted);
  const exact = options.find((o) => norm(o.value) === w) ?? options.find((o) => norm(o.name) === w);
  if (exact) return { value: exact.value, impliedThinking: null };

  // Legacy merged id: `<base>-<effort>` → base option + implied thinking level
  for (const [suffix, level] of EFFORT_SUFFIXES) {
    if (w.endsWith(`-${suffix}`)) {
      const base = w.slice(0, -(suffix.length + 1));
      const hit = options.find((o) => norm(o.value) === base) ?? options.find((o) => norm(o.name) === base);
      if (hit) return { value: hit.value, impliedThinking: level };
    }
  }
  return {
    value: null,
    impliedThinking: null,
    warning: `model "${wanted}" is not offered by this agent; keeping session default`,
  };
}

export function resolveThinkingOption(
  thoughtOption: AcpConfigOptionLike | null,
  level: ThinkingLevel | null | undefined,
): { value: string | null; warning?: string } {
  if (!level) return { value: null };
  const options = flattenSelectOptions(thoughtOption?.options);
  if (!thoughtOption || options.length === 0) {
    return { value: null, warning: `current model has no thinking-level option; ignoring "${level}"` };
  }
  for (const cand of THINKING_CANDIDATES[level]) {
    const hit = options.find((o) => norm(o.value) === cand) ?? options.find((o) => norm(o.name) === cand);
    if (hit) return { value: hit.value };
  }
  return { value: null, warning: `thinking level "${level}" not offered; keeping session default` };
}

/** Maps ANNA ThinkingLevel to `agy --effort` / `claude --effort` style values. */
export function thinkingToEffort(level: ThinkingLevel | null | undefined): string | null {
  switch (level) {
    case "low":
      return "low";
    case "medium":
      return "medium";
    case "high":
      return "high";
    case "extra":
      return "xhigh";
    default:
      return null;
  }
}
