import {
  AnnaRpcError,
  JSON_RPC_ERRORS,
  type BotModelConfigDTO,
  type CliDriverId,
  type ThinkingLevel,
} from "@anna/shared";
import { splitMergedAcpModelId } from "../cli-supply/registry.ts";

export interface TurnModelSelection {
  modelId?: string;
  thinkingLevel?: ThinkingLevel;
  workMode?: string;
}

const THINKING: readonly ThinkingLevel[] = ["off", "low", "medium", "high", "extra"];

export interface ModelCatalogChoiceEntry {
  id: string;
  label?: string | null;
}

/**
 * Validates `modelId` against a known CLI model catalog (`models.length > 0`).
 * Accepts an exact `id`, a `label`, or a legacy merged `<baseId>-<thinking>` id.
 * When `models` is non-empty and `modelId` does not match any entry, throws `INVALID_PARAMS`
 * so invalid models (e.g. `grok-4.20`) are never silently saved or stamped as fake headers.
 */
export function validateModelInCatalog(
  cli: CliDriverId,
  modelId: string | null | undefined,
  thinking: ThinkingLevel | null | undefined,
  models: readonly ModelCatalogChoiceEntry[],
  options?: { requireNonEmptyCatalog?: boolean },
): { modelId?: string; thinking?: ThinkingLevel } {
  const wanted = (modelId ?? "").trim();
  const think = thinking ?? undefined;
  if (!wanted) return think ? { thinking: think } : {};
  if (models.length === 0) {
    if (options?.requireNonEmptyCatalog) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `CLI '${cli}' 没有可用的模型目录（未安装或探测失败），无法校验 modelId "${wanted}"。请省略 modelId 以使用该 CLI 的默认模型，或先调用 anna_list_models 查看。`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
        { cli, modelId: wanted, reason: "empty_model_catalog" },
      );
    }
    return { modelId: wanted, ...(think ? { thinking: think } : {}) };
  }
  const lower = wanted.toLowerCase();
  const exact =
    models.find((m) => m.id.toLowerCase() === lower) ??
    models.find((m) => (m.label ?? "").trim().toLowerCase() === lower);
  if (exact) {
    return { modelId: exact.id, ...(think ? { thinking: think } : {}) };
  }
  const split = splitMergedAcpModelId(wanted);
  if (split.thinking) {
    const base = models.find((m) => m.id.toLowerCase() === split.baseId.toLowerCase());
    if (base) {
      return { modelId: base.id, thinking: think ?? split.thinking };
    }
  }
  const valid = models
    .map((m) => (m.label && m.label !== m.id ? `${m.id}（${m.label}）` : m.id))
    .join("、");
  throw new AnnaRpcError(
    "INVALID_PARAMS",
    `未知模型 "${wanted}"（CLI ${cli}）。可用 modelId：${valid}。thinking 可选：${THINKING.join(" / ")}（单独传入）。`,
    JSON_RPC_ERRORS.INVALID_PARAMS,
    { cli, modelId: wanted, reason: "invalid_model" },
  );
}

/**
 * Picks the configured (modelId, thinking, workMode) for a turn — but only when the config targets the same CLI
 * as the turn, so e.g. a Claude model id is never forwarded to `agy`. First matching candidate wins.
 */
export function selectTurnModel(
  cli: CliDriverId,
  ...candidates: Array<
    | (Partial<BotModelConfigDTO> & { cli?: CliDriverId; provider?: CliDriverId; workMode?: string | null })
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
    const workMode = typeof c.workMode === "string" && c.workMode.trim() ? c.workMode.trim() : undefined;
    if (!modelId && !thinking && !workMode) continue;
    return {
      ...(modelId ? { modelId } : {}),
      ...(thinking ? { thinkingLevel: thinking } : {}),
      ...(workMode ? { workMode } : {}),
    };
  }
  return {};
}

/**
 * Turn model of a sub-agent: its own `modelId` / `thinking` / `workMode` win field by field; anything
 * unset falls back to the project bot's `modelConfig` — only when that targets the same CLI (see
 * {@link selectTurnModel}) — and otherwise to the CLI default.
 */
export function selectSubAgentTurnModel(
  subAgent: {
    cliDriver: CliDriverId;
    modelId?: string | null;
    thinking?: ThinkingLevel | null;
    workMode?: string | null;
  },
  projectModelConfig: Parameters<typeof selectTurnModel>[1],
): TurnModelSelection {
  const inherited = selectTurnModel(subAgent.cliDriver, projectModelConfig);
  const ownModel = (subAgent.modelId ?? "").trim();
  const ownThinking = subAgent.thinking && THINKING.includes(subAgent.thinking) ? subAgent.thinking : undefined;
  const ownWorkMode = (subAgent.workMode ?? "").trim() || undefined;
  const modelId = ownModel || inherited.modelId;
  const thinkingLevel = ownThinking ?? inherited.thinkingLevel;
  const workMode = ownWorkMode ?? inherited.workMode;
  return {
    ...(modelId ? { modelId } : {}),
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(workMode ? { workMode } : {}),
  };
}
