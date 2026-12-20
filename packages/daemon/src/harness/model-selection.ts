import type { BotModelConfigDTO, CliDriverId, ThinkingLevel } from "@anna/shared";

export interface TurnModelSelection {
  modelId?: string;
  thinkingLevel?: ThinkingLevel;
}

const THINKING: readonly ThinkingLevel[] = ["off", "low", "medium", "high", "extra"];

/**
 * Picks the configured (modelId, thinking) for a turn — but only when the config targets the same CLI
 * as the turn, so e.g. a Claude model id is never forwarded to `agy`. First matching candidate wins.
 */
export function selectTurnModel(
  cli: CliDriverId,
  ...candidates: Array<
    | (Partial<BotModelConfigDTO> & { cli?: CliDriverId; provider?: CliDriverId })
    | null
    | undefined
  >
): TurnModelSelection {
  for (const c of candidates) {
    if (!c) continue;
    const target = c.cli ?? c.provider;
    if (target && target !== cli) continue;
    const modelId = (c.modelId ?? c.model ?? "").trim();
    const thinking = c.thinking && THINKING.includes(c.thinking) ? c.thinking : undefined;
    if (!modelId && !thinking) continue;
    return {
      ...(modelId ? { modelId } : {}),
      ...(thinking ? { thinkingLevel: thinking } : {}),
    };
  }
  return {};
}

/**
 * Turn model of a sub-agent: its own `modelId` / `thinking` (set at spawn) win field by field; anything
 * unset falls back to the project bot's `modelConfig` — only when that targets the same CLI (see
 * {@link selectTurnModel}) — and otherwise to the CLI default.
 */
export function selectSubAgentTurnModel(
  subAgent: { cliDriver: CliDriverId; modelId?: string | null; thinking?: ThinkingLevel | null },
  projectModelConfig: Parameters<typeof selectTurnModel>[1],
): TurnModelSelection {
  const inherited = selectTurnModel(subAgent.cliDriver, projectModelConfig);
  const ownModel = (subAgent.modelId ?? "").trim();
  const ownThinking = subAgent.thinking && THINKING.includes(subAgent.thinking) ? subAgent.thinking : undefined;
  const modelId = ownModel || inherited.modelId;
  const thinkingLevel = ownThinking ?? inherited.thinkingLevel;
  return {
    ...(modelId ? { modelId } : {}),
    ...(thinkingLevel ? { thinkingLevel } : {}),
  };
}
