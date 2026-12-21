import {
  CORNER_RADIUS_DEFAULT,
  DEFAULT_ACCENT_THEME_ID,
  DEFAULT_CLI_PRICING,
  DEFAULT_SURFACE_THEME_ID,
  clampCornerRadius,
  cornerStyleFromRadius,
  mergeIgnoredCliUpdateVersions,
  mergeOrchestrationSettings,
  normalizeChatRailPosition,
  normalizeDiffStatDisplay,
  normalizeIgnoredCliUpdateVersions,
  normalizeOrchestrationSettings,
  normalizeQuotaDisplayConfig,
  normalizeReleaseAutoArchiveHours,
  resolveCornerRadius,
  type AccentThemeId,
  type AnnaBotSettingsDTO,
  type AnnaSettingsDTO,
  type AnnaStatus,
  type AutoWakePolicy,
  type BotModelConfigDTO,
  type ChatDeliveryMode,
  type ChatRailPosition,
  type CliDriverId,
  type CliPricingEntryDTO,
  type CliPricingTableDTO,
  type CliProviderExtraConfigDTO,
  type CloseWindowAction,
  type CornerStyle,
  type DiffStatDisplayMode,
  type FileClickAction,
  type LocaleId,
  type ModelPickerItemDTO,
  type OrchestrationSettingsDTO,
  type OrchestrationSettingsPatchDTO,
  type PendingCliHandoffDTO,
  type PermissionMode,
  type QuotaDisplayConfigDTO,
  type SurfaceThemeId,
  type SystemStateDTO,
  type ThemeMode,
  type WorkerLastErrorDTO,
} from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { safeJsonParse } from "../../utils/id.ts";

interface SystemStateRow {
  schema_version: number;
  anna_cli_driver: CliDriverId;
  anna_external_sid: string | null;
  anna_status: AnnaStatus;
  default_cli_driver: CliDriverId;
  permission_mode: PermissionMode;
  anna_bot_settings_json: string;
  settings_ext_json: string;
  anna_pending_cli_handoff_json?: string | null;
  anna_last_error_json?: string | null;
  anna_last_failed_prompt?: string | null;
  anna_context_tokens?: number | null;
  anna_context_window?: number | null;
  breaker_active: number;
  global_memory_version: number;
  preferred_ide: string;
  theme: ThemeMode;
  updated_at: number;
}

interface SettingsExtBlob {
  surfaceTheme?: SurfaceThemeId;
  accentTheme?: AccentThemeId;
  cornerRadius?: number;
  cornerStyle?: CornerStyle;
  locale?: LocaleId;
  defaultCaptainModel?: BotModelConfigDTO;
  providerConfigs?: Partial<Record<CliDriverId, CliProviderExtraConfigDTO>>;
  ignoredCliUpdateVersions?: Partial<Record<CliDriverId, string>>;
  favoriteModels?: string[];
  modelCatalog?: Record<string, ModelPickerItemDTO[]>;
  globalBudgetUsd?: number;
  globalBudgetLimitUsd?: number;
  defaultProjectBudgetUsd?: number;
  budgetControlEnabled?: boolean;
  budgetCliDrivers?: CliDriverId[];
  cliPricing?: CliPricingTableDTO;
  copyUntrackedFiles?: string[];
  antigravityUsageQuotaEnabled?: boolean;
  quotaDisplay?: QuotaDisplayConfigDTO;
  userName?: string;
  showProcessInChat?: boolean;
  uiAnimationsEnabled?: boolean;
  chatRailPosition?: ChatRailPosition;
  fileClickAction?: FileClickAction;
  closeWindowAction?: CloseWindowAction;
  defaultBusySendMode?: ChatDeliveryMode;
  autoResumeOnRestart?: boolean;
  autoWakePolicy?: AutoWakePolicy;
  releaseAutoArchiveHours?: number;
  orchestrationSettings?: OrchestrationSettingsDTO;
  diffStatDisplay?: DiffStatDisplayMode;
  allowPrivateEndpointProbe?: boolean;
  strictMemoryInjectionGuard?: boolean;
  allowProxyEnvInAnnaYaml?: boolean;
  roleProfilesSeeded?: boolean;
  releaseRoleDefaultMigratedV2?: boolean;
  releaseRoleDefaultMigratedV3?: boolean;
  roleProfilesToolPolicyMigratedV1?: boolean;
  roleGroupsAndOpsMigratedV1?: boolean;
  roleProfilesMultiGroupMigratedV1?: boolean;
  huacnleeCargoEnabled?: boolean;
  huacnleeCargoHomeDir?: string | null;
}

/** Max characters (Unicode code points) kept for the user's display name. */
export const USER_NAME_MAX_LENGTH = 40;

const VALID_CLI_DRIVERS = new Set<CliDriverId>(["claude", "antigravity", "codex", "opencode"]);

/** Deduplicates and filters a CLI driver list to valid {@link CliDriverId} values. */
export function normalizeBudgetCliDrivers(raw: unknown): CliDriverId[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<CliDriverId>();
  const out: CliDriverId[] = [];
  for (const item of raw) {
    if (typeof item === "string" && VALID_CLI_DRIVERS.has(item as CliDriverId)) {
      const cli = item as CliDriverId;
      if (!seen.has(cli)) {
        seen.add(cli);
        out.push(cli);
      }
    }
  }
  return out;
}

function normalizePositiveBudget(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : undefined;
}

function sanitizePricingEntry(raw: unknown): CliPricingEntryDTO | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const ok = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
  if (
    !ok(r.inputPerMillion) ||
    !ok(r.outputPerMillion) ||
    !ok(r.cacheReadPerMillion) ||
    !ok(r.cacheWritePerMillion)
  ) {
    return null;
  }
  return {
    inputPerMillion: r.inputPerMillion,
    outputPerMillion: r.outputPerMillion,
    cacheReadPerMillion: r.cacheReadPerMillion,
    cacheWritePerMillion: r.cacheWritePerMillion,
  };
}

export function cloneDefaultCliPricing(): CliPricingTableDTO {
  const out: CliPricingTableDTO = {};
  for (const [key, entry] of Object.entries(DEFAULT_CLI_PRICING)) {
    out[key] = { ...entry };
  }
  return out;
}

function sanitizeStoredCliPricing(raw: unknown): CliPricingTableDTO {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: CliPricingTableDTO = {};
  for (const [rawKey, rawVal] of Object.entries(raw as Record<string, unknown>)) {
    const key = rawKey.trim();
    if (!key) continue;
    const entry = sanitizePricingEntry(rawVal);
    if (entry) out[key] = entry;
  }
  return out;
}

function mergeCliPricingOverrides(
  current: CliPricingTableDTO | undefined,
  patch: Record<string, CliPricingEntryDTO | null> | undefined,
): CliPricingTableDTO | undefined {
  if (!patch) return current;
  const next: CliPricingTableDTO = { ...sanitizeStoredCliPricing(current) };
  for (const [rawKey, rawVal] of Object.entries(patch)) {
    const key = rawKey.trim();
    if (!key) continue;
    if (rawVal === null) {
      delete next[key];
      continue;
    }
    const entry = sanitizePricingEntry(rawVal);
    if (entry) {
      next[key] = entry;
    }
  }
  return next;
}

/**
 * Normalizes a user display name: trims whitespace, collapses inner line breaks,
 * caps to {@link USER_NAME_MAX_LENGTH} code points. Empty result → `undefined` (unset).
 */
export function normalizeUserName(raw: string | null | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.replace(/[\r\n\t]+/g, " ").trim();
  if (!cleaned) return undefined;
  const capped = Array.from(cleaned).slice(0, USER_NAME_MAX_LENGTH).join("").trim();
  return capped || undefined;
}

export const DEFAULT_ANNA_BOT_SETTINGS: AnnaBotSettingsDTO = {
  cli: "claude",
  modelId: "",
  thinking: "high",
  contextWindow: "200k",
  fastMode: false,
  systemPrompt:
    "你是 ANNA 全局软件总控，负责统筹所有项目、记忆红线、定时巡检与跨项目协调，默认 bypass 全自动执行。",
  permissionMode: "bypass",
  customAvatarUrl: null,
};

/** Zero hardcoded preset models on fresh install; populated dynamically from real CLI probing. */
export const DEFAULT_MODEL_CATALOG: Record<CliDriverId, ModelPickerItemDTO[]> = {
  claude: [],
  antigravity: [],
  codex: [],
  opencode: [],
};

export class SettingsRepo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  private readRow(): SystemStateRow {
    return this.sqlite.db
      .query(
        `SELECT schema_version, anna_cli_driver, anna_external_sid, anna_status,
                default_cli_driver, permission_mode, anna_bot_settings_json,
                settings_ext_json, anna_pending_cli_handoff_json,
                anna_last_error_json, anna_last_failed_prompt,
                anna_context_tokens, anna_context_window,
                breaker_active, global_memory_version,
                preferred_ide, theme, updated_at
         FROM system_state WHERE id = 'singleton'`,
      )
      .get() as SystemStateRow;
  }

  public get(): SystemStateDTO {
    const row = this.readRow();
    const annaBotSettings: AnnaBotSettingsDTO = {
      ...DEFAULT_ANNA_BOT_SETTINGS,
      cli: row.anna_cli_driver,
      permissionMode: row.permission_mode ?? "bypass",
      ...safeJsonParse<Partial<AnnaBotSettingsDTO>>(row.anna_bot_settings_json, {}),
    };

    const annaPendingCliHandoff = row.anna_pending_cli_handoff_json
      ? safeJsonParse<PendingCliHandoffDTO | null>(row.anna_pending_cli_handoff_json, null)
      : null;
    const annaLastError = row.anna_last_error_json
      ? safeJsonParse<WorkerLastErrorDTO | null>(row.anna_last_error_json, null)
      : null;
    const annaLastFailedPrompt = row.anna_last_failed_prompt?.trim()
      ? row.anna_last_failed_prompt.trim()
      : null;

    return {
      schemaVersion: row.schema_version,
      annaCliDriver: row.anna_cli_driver,
      annaExternalSid: row.anna_external_sid,
      annaStatus: row.anna_status,
      defaultCliDriver: row.default_cli_driver,
      permissionMode: row.permission_mode ?? "bypass",
      annaBotSettings,
      annaPendingCliHandoff,
      annaLastError,
      annaLastFailedPrompt,
      annaContextTokens:
        typeof row.anna_context_tokens === "number" ? row.anna_context_tokens : null,
      annaContextWindow:
        typeof row.anna_context_window === "number" ? row.anna_context_window : null,
      breakerActive: row.breaker_active === 1,
      globalMemoryVersion: row.global_memory_version,
      preferredIde: row.preferred_ide,
      theme: row.theme,
      updatedAt: row.updated_at,
    };
  }

  public getFullSettings(): AnnaSettingsDTO {
    const row = this.readRow();
    const state = this.get();
    const ext = safeJsonParse<SettingsExtBlob>(row.settings_ext_json, {});
    const userName = normalizeUserName(ext.userName);

    const globalBudget =
      normalizePositiveBudget(ext.globalBudgetLimitUsd) ??
      normalizePositiveBudget(ext.globalBudgetUsd) ??
      25.0;
    const defaultProjectBudget = normalizePositiveBudget(ext.defaultProjectBudgetUsd) ?? 5.0;
    const cliPricing: CliPricingTableDTO = {
      ...cloneDefaultCliPricing(),
      ...sanitizeStoredCliPricing(ext.cliPricing),
    };

    const cornerRadius = resolveCornerRadius(ext.cornerRadius, ext.cornerStyle);
    const cornerStyle = cornerStyleFromRadius(cornerRadius);

    return {
      permissionMode: state.permissionMode,
      preferredIde: state.preferredIde,
      theme: state.theme,
      surfaceTheme: ext.surfaceTheme ?? DEFAULT_SURFACE_THEME_ID,
      accentTheme: ext.accentTheme ?? DEFAULT_ACCENT_THEME_ID,
      cornerRadius,
      cornerStyle,
      locale: ext.locale ?? "en",
      defaultCliDriver: state.defaultCliDriver,
      annaCliDriver: state.annaCliDriver,
      annaBotSettings: state.annaBotSettings,
      ...(ext.defaultCaptainModel ? { defaultCaptainModel: ext.defaultCaptainModel } : {}),
      ...(ext.providerConfigs ? { providerConfigs: ext.providerConfigs } : {}),
      ignoredCliUpdateVersions: normalizeIgnoredCliUpdateVersions(ext.ignoredCliUpdateVersions),
      favoriteModels: ext.favoriteModels ?? [],
      modelCatalog: ext.modelCatalog ?? DEFAULT_MODEL_CATALOG,
      globalBudgetUsd: globalBudget,
      globalBudgetLimitUsd: globalBudget,
      defaultProjectBudgetUsd: defaultProjectBudget,
      budgetControlEnabled: ext.budgetControlEnabled === true,
      budgetCliDrivers: normalizeBudgetCliDrivers(ext.budgetCliDrivers),
      cliPricing,
      copyUntrackedFiles: ext.copyUntrackedFiles ?? [".env", ".env.local", ".dev.vars"],
      antigravityUsageQuotaEnabled: ext.antigravityUsageQuotaEnabled ?? true,
      quotaDisplay: normalizeQuotaDisplayConfig(ext.quotaDisplay),
      ...(userName ? { userName } : {}),
      showProcessInChat: ext.showProcessInChat === true,
      uiAnimationsEnabled: ext.uiAnimationsEnabled !== false,
      chatRailPosition: normalizeChatRailPosition(ext.chatRailPosition),
      fileClickAction: ext.fileClickAction === "open" ? "open" : "reveal",
      closeWindowAction: ext.closeWindowAction === "close_directly" ? "close_directly" : "minimize_to_tray",
      defaultBusySendMode: ext.defaultBusySendMode === "queue" ? "queue" : "steer",
      autoResumeOnRestart: ext.autoResumeOnRestart === true,
      autoWakePolicy:
        ext.autoWakePolicy === "silent_only" || ext.autoWakePolicy === "always"
          ? ext.autoWakePolicy
          : "smart_batch",
      releaseAutoArchiveHours: normalizeReleaseAutoArchiveHours(ext.releaseAutoArchiveHours),
      orchestrationSettings: normalizeOrchestrationSettings(ext.orchestrationSettings),
      diffStatDisplay: normalizeDiffStatDisplay(ext.diffStatDisplay),
      allowPrivateEndpointProbe: ext.allowPrivateEndpointProbe === true,
      strictMemoryInjectionGuard: ext.strictMemoryInjectionGuard !== false,
      allowProxyEnvInAnnaYaml: ext.allowProxyEnvInAnnaYaml === true,
    };
  }

  /** Configured auto-archive window in hours for settled releases (`0` = immediate, default `1`). */
  public getReleaseAutoArchiveHours(): number {
    const row = this.readRow();
    const ext = safeJsonParse<SettingsExtBlob>(row.settings_ext_json, {});
    return normalizeReleaseAutoArchiveHours(ext.releaseAutoArchiveHours);
  }

  /**
   * True ONLY when the user/caller explicitly persisted `autoResumeOnRestart: false` in settings.
   * Returns `false` when unset (default), so C-237 ANNA startup recovery runs by default while
   * still strictly honoring explicit opt-out.
   */
  public isAutoResumeExplicitlyDisabled(): boolean {
    const row = this.readRow();
    const ext = safeJsonParse<SettingsExtBlob>(row.settings_ext_json, {});
    return ext.autoResumeOnRestart === false;
  }

  /** Current user display name (trimmed), or `undefined` when unset → agents address the user neutrally. */
  public getUserName(): string | undefined {
    const row = this.readRow();
    const ext = safeJsonParse<SettingsExtBlob>(row.settings_ext_json, {});
    return normalizeUserName(ext.userName);
  }

  public updateFullSettings(patch: {
    permissionMode?: PermissionMode;
    preferredIde?: string;
    theme?: ThemeMode;
    surfaceTheme?: SurfaceThemeId;
    accentTheme?: AccentThemeId;
    cornerRadius?: number;
    cornerStyle?: CornerStyle;
    locale?: LocaleId;
    defaultCliDriver?: CliDriverId;
    annaCliDriver?: CliDriverId;
    annaBotSettings?: Partial<AnnaBotSettingsDTO>;
    defaultCaptainModel?: BotModelConfigDTO;
    providerConfigs?: Partial<Record<CliDriverId, CliProviderExtraConfigDTO>>;
    ignoredCliUpdateVersions?: Record<string, string | null>;
    favoriteModels?: string[];
    modelCatalog?: Record<string, ModelPickerItemDTO[]>;
    globalBudgetUsd?: number;
    globalBudgetLimitUsd?: number;
    defaultProjectBudgetUsd?: number;
    budgetControlEnabled?: boolean;
    budgetCliDrivers?: CliDriverId[];
    cliPricing?: Record<string, CliPricingEntryDTO | null>;
    copyUntrackedFiles?: string[];
    antigravityUsageQuotaEnabled?: boolean;
    quotaDisplay?: Partial<QuotaDisplayConfigDTO>;
    userName?: string;
    showProcessInChat?: boolean;
    uiAnimationsEnabled?: boolean;
    chatRailPosition?: ChatRailPosition;
    fileClickAction?: FileClickAction;
    closeWindowAction?: CloseWindowAction;
    defaultBusySendMode?: ChatDeliveryMode;
    autoResumeOnRestart?: boolean;
    autoWakePolicy?: AutoWakePolicy;
    releaseAutoArchiveHours?: number;
    orchestrationSettings?: OrchestrationSettingsPatchDTO;
    diffStatDisplay?: DiffStatDisplayMode;
    allowPrivateEndpointProbe?: boolean;
    strictMemoryInjectionGuard?: boolean;
    allowProxyEnvInAnnaYaml?: boolean;
  }): AnnaSettingsDTO {
    const row = this.readRow();
    const curState = this.get();
    const curExt = safeJsonParse<SettingsExtBlob>(row.settings_ext_json, {});

    const nextAnnaCli = patch.annaBotSettings?.cli ?? patch.annaCliDriver ?? curState.annaCliDriver;
    const nextPerm = patch.permissionMode ?? curState.permissionMode;
    const nextAnnaBot: AnnaBotSettingsDTO = {
      ...curState.annaBotSettings,
      ...(patch.annaBotSettings ?? {}),
      cli: nextAnnaCli,
      permissionMode: patch.annaBotSettings?.permissionMode ?? nextPerm,
    };

    const nextProviderConfigs: Partial<Record<CliDriverId, CliProviderExtraConfigDTO>> | undefined =
      patch.providerConfigs
        ? {
            ...(curExt.providerConfigs ?? {}),
            ...Object.fromEntries(
              Object.entries(patch.providerConfigs).map(([k, v]) => [
                k,
                {
                  ...(curExt.providerConfigs?.[k as CliDriverId] ?? {}),
                  ...v,
                },
              ]),
            ),
          }
        : curExt.providerConfigs;

    const nextGlobalBudget =
      normalizePositiveBudget(patch.globalBudgetLimitUsd) ??
      normalizePositiveBudget(patch.globalBudgetUsd) ??
      normalizePositiveBudget(curExt.globalBudgetLimitUsd) ??
      normalizePositiveBudget(curExt.globalBudgetUsd);
    const nextDefaultProjectBudget =
      normalizePositiveBudget(patch.defaultProjectBudgetUsd) ??
      normalizePositiveBudget(curExt.defaultProjectBudgetUsd);

    const nextDefaultCaptainModel = patch.defaultCaptainModel
      ? (() => {
          const merged = {
            ...(curExt.defaultCaptainModel ?? {}),
            ...patch.defaultCaptainModel,
          };
          const resolvedCli =
            patch.defaultCaptainModel.cli ??
            patch.defaultCaptainModel.provider ??
            merged.cli ??
            merged.provider;
          const resolvedModelId =
            patch.defaultCaptainModel.modelId ??
            patch.defaultCaptainModel.model ??
            merged.modelId ??
            merged.model;
          const resolvedContext =
            patch.defaultCaptainModel.context ??
            patch.defaultCaptainModel.contextWindow ??
            merged.context ??
            merged.contextWindow;
          const resolvedFast =
            typeof patch.defaultCaptainModel.fast === "boolean"
              ? patch.defaultCaptainModel.fast
              : typeof patch.defaultCaptainModel.fastMode === "boolean"
                ? patch.defaultCaptainModel.fastMode
                : typeof merged.fast === "boolean"
                  ? merged.fast
                  : merged.fastMode;
          return {
            ...merged,
            ...(resolvedCli ? { cli: resolvedCli, provider: resolvedCli } : {}),
            ...(resolvedModelId ? { modelId: resolvedModelId, model: resolvedModelId } : {}),
            ...(resolvedContext ? { context: resolvedContext, contextWindow: resolvedContext } : {}),
            ...(typeof resolvedFast === "boolean" ? { fast: resolvedFast, fastMode: resolvedFast } : {}),
          };
        })()
      : curExt.defaultCaptainModel;

    const nextCornerRadius =
      patch.cornerRadius !== undefined
        ? clampCornerRadius(patch.cornerRadius)
        : patch.cornerStyle !== undefined
          ? patch.cornerStyle === "rounded"
            ? CORNER_RADIUS_DEFAULT
            : 0
          : curExt.cornerRadius;
    const nextCornerStyle =
      nextCornerRadius !== undefined
        ? cornerStyleFromRadius(nextCornerRadius)
        : patch.cornerStyle !== undefined
          ? patch.cornerStyle
          : curExt.cornerStyle;

    const nextExt: SettingsExtBlob = {
      surfaceTheme: patch.surfaceTheme ?? curExt.surfaceTheme,
      accentTheme: patch.accentTheme ?? curExt.accentTheme,
      cornerRadius: nextCornerRadius,
      cornerStyle: nextCornerStyle,
      locale: patch.locale ?? curExt.locale,
      defaultCaptainModel: nextDefaultCaptainModel,
      providerConfigs: nextProviderConfigs,
      ignoredCliUpdateVersions:
        patch.ignoredCliUpdateVersions !== undefined
          ? mergeIgnoredCliUpdateVersions(curExt.ignoredCliUpdateVersions, patch.ignoredCliUpdateVersions)
          : normalizeIgnoredCliUpdateVersions(curExt.ignoredCliUpdateVersions),
      favoriteModels: patch.favoriteModels ?? curExt.favoriteModels,
      modelCatalog: patch.modelCatalog ?? curExt.modelCatalog,
      globalBudgetUsd: nextGlobalBudget,
      globalBudgetLimitUsd: nextGlobalBudget,
      defaultProjectBudgetUsd: nextDefaultProjectBudget,
      budgetControlEnabled:
        patch.budgetControlEnabled !== undefined
          ? patch.budgetControlEnabled
          : curExt.budgetControlEnabled,
      budgetCliDrivers:
        patch.budgetCliDrivers !== undefined
          ? normalizeBudgetCliDrivers(patch.budgetCliDrivers)
          : curExt.budgetCliDrivers,
      cliPricing: mergeCliPricingOverrides(curExt.cliPricing, patch.cliPricing),
      copyUntrackedFiles: patch.copyUntrackedFiles ?? curExt.copyUntrackedFiles,
      antigravityUsageQuotaEnabled:
        patch.antigravityUsageQuotaEnabled !== undefined
          ? patch.antigravityUsageQuotaEnabled
          : curExt.antigravityUsageQuotaEnabled,
      quotaDisplay:
        patch.quotaDisplay !== undefined
          ? normalizeQuotaDisplayConfig(patch.quotaDisplay)
          : curExt.quotaDisplay,
      // "" (or whitespace) clears → key dropped by JSON.stringify (undefined) → neutral addressing
      userName:
        patch.userName !== undefined
          ? normalizeUserName(patch.userName)
          : normalizeUserName(curExt.userName),
      showProcessInChat:
        patch.showProcessInChat !== undefined ? patch.showProcessInChat : curExt.showProcessInChat,
      uiAnimationsEnabled:
        patch.uiAnimationsEnabled !== undefined
          ? patch.uiAnimationsEnabled
          : curExt.uiAnimationsEnabled,
      chatRailPosition:
        patch.chatRailPosition !== undefined
          ? normalizeChatRailPosition(patch.chatRailPosition)
          : curExt.chatRailPosition,
      fileClickAction:
        patch.fileClickAction !== undefined ? patch.fileClickAction : curExt.fileClickAction,
      closeWindowAction:
        patch.closeWindowAction !== undefined
          ? patch.closeWindowAction
          : curExt.closeWindowAction,
      defaultBusySendMode:
        patch.defaultBusySendMode !== undefined
          ? patch.defaultBusySendMode
          : curExt.defaultBusySendMode,
      autoResumeOnRestart:
        patch.autoResumeOnRestart !== undefined
          ? patch.autoResumeOnRestart
          : curExt.autoResumeOnRestart,
      autoWakePolicy:
        patch.autoWakePolicy !== undefined ? patch.autoWakePolicy : curExt.autoWakePolicy,
      releaseAutoArchiveHours:
        patch.releaseAutoArchiveHours !== undefined
          ? normalizeReleaseAutoArchiveHours(patch.releaseAutoArchiveHours)
          : curExt.releaseAutoArchiveHours,
      orchestrationSettings:
        patch.orchestrationSettings !== undefined
          ? mergeOrchestrationSettings(curExt.orchestrationSettings, patch.orchestrationSettings)
          : curExt.orchestrationSettings,
      diffStatDisplay:
        patch.diffStatDisplay !== undefined
          ? normalizeDiffStatDisplay(patch.diffStatDisplay)
          : curExt.diffStatDisplay,
      allowPrivateEndpointProbe:
        patch.allowPrivateEndpointProbe !== undefined
          ? patch.allowPrivateEndpointProbe
          : curExt.allowPrivateEndpointProbe,
      strictMemoryInjectionGuard:
        patch.strictMemoryInjectionGuard !== undefined
          ? patch.strictMemoryInjectionGuard
          : curExt.strictMemoryInjectionGuard,
      allowProxyEnvInAnnaYaml:
        patch.allowProxyEnvInAnnaYaml !== undefined
          ? patch.allowProxyEnvInAnnaYaml
          : curExt.allowProxyEnvInAnnaYaml,
      ...(curExt.roleProfilesSeeded !== undefined
        ? { roleProfilesSeeded: curExt.roleProfilesSeeded }
        : {}),
      ...(curExt.releaseRoleDefaultMigratedV2 !== undefined
        ? { releaseRoleDefaultMigratedV2: curExt.releaseRoleDefaultMigratedV2 }
        : {}),
      ...(curExt.releaseRoleDefaultMigratedV3 !== undefined
        ? { releaseRoleDefaultMigratedV3: curExt.releaseRoleDefaultMigratedV3 }
        : {}),
      ...(curExt.roleProfilesToolPolicyMigratedV1 !== undefined
        ? { roleProfilesToolPolicyMigratedV1: curExt.roleProfilesToolPolicyMigratedV1 }
        : {}),
      ...(curExt.roleGroupsAndOpsMigratedV1 !== undefined
        ? { roleGroupsAndOpsMigratedV1: curExt.roleGroupsAndOpsMigratedV1 }
        : {}),
      ...(curExt.roleProfilesMultiGroupMigratedV1 !== undefined
        ? { roleProfilesMultiGroupMigratedV1: curExt.roleProfilesMultiGroupMigratedV1 }
        : {}),
      ...(curExt.huacnleeCargoEnabled !== undefined
        ? { huacnleeCargoEnabled: curExt.huacnleeCargoEnabled }
        : {}),
      ...(curExt.huacnleeCargoHomeDir !== undefined
        ? { huacnleeCargoHomeDir: curExt.huacnleeCargoHomeDir }
        : {}),
    };

    if (nextAnnaCli !== curState.annaCliDriver) this.stampSidCliBeforeSwitch(nextAnnaCli);
    this.sqlite.db
      .query(
        `UPDATE system_state SET
           anna_cli_driver = ?,
           default_cli_driver = ?,
           permission_mode = ?,
           anna_bot_settings_json = ?,
           settings_ext_json = ?,
           preferred_ide = ?,
           theme = ?,
           updated_at = ?
         WHERE id = 'singleton'`,
      )
      .run(
        nextAnnaCli,
        patch.defaultCliDriver ?? curState.defaultCliDriver,
        nextPerm,
        JSON.stringify(nextAnnaBot),
        JSON.stringify(nextExt),
        patch.preferredIde ?? curState.preferredIde,
        patch.theme ?? curState.theme,
        Date.now(),
      );

    return this.getFullSettings();
  }

  public setTheme(theme: ThemeMode): SystemStateDTO {
    this.sqlite.db
      .query("UPDATE system_state SET theme = ?, updated_at = ? WHERE id = 'singleton'")
      .run(theme, Date.now());
    return this.get();
  }

  public getHuacnleeCargoEnabled(): boolean {
    const row = this.readRow();
    const ext = safeJsonParse<SettingsExtBlob>(row.settings_ext_json, {});
    return ext.huacnleeCargoEnabled === true;
  }

  public setHuacnleeCargoEnabled(enabled: boolean): boolean {
    const row = this.readRow();
    const curExt = safeJsonParse<SettingsExtBlob>(row.settings_ext_json, {});
    const nextEnabled = Boolean(enabled);
    const nextExt: SettingsExtBlob = {
      ...curExt,
      huacnleeCargoEnabled: nextEnabled,
    };
    this.sqlite.db
      .query("UPDATE system_state SET settings_ext_json = ?, updated_at = ? WHERE id = 'singleton'")
      .run(JSON.stringify(nextExt), Date.now());
    return nextEnabled;
  }

  public getHuacnleeCargoHomeDir(): string | null {
    const row = this.readRow();
    const ext = safeJsonParse<SettingsExtBlob>(row.settings_ext_json, {});
    const raw = typeof ext.huacnleeCargoHomeDir === "string" ? ext.huacnleeCargoHomeDir.trim() : "";
    return raw.length > 0 ? raw : null;
  }

  public setHuacnleeCargoHomeDir(dir: string | null): string | null {
    const row = this.readRow();
    const curExt = safeJsonParse<SettingsExtBlob>(row.settings_ext_json, {});
    const normalized = typeof dir === "string" && dir.trim().length > 0 ? dir.trim() : null;
    const nextExt: SettingsExtBlob = {
      ...curExt,
      huacnleeCargoHomeDir: normalized,
    };
    this.sqlite.db
      .query("UPDATE system_state SET settings_ext_json = ?, updated_at = ? WHERE id = 'singleton'")
      .run(JSON.stringify(nextExt), Date.now());
    return normalized;
  }

  public setBreakerActive(active: boolean): SystemStateDTO {
    this.sqlite.db
      .query("UPDATE system_state SET breaker_active = ?, updated_at = ? WHERE id = 'singleton'")
      .run(active ? 1 : 0, Date.now());
    return this.get();
  }

  public setAnnaStatus(status: AnnaStatus): void {
    this.sqlite.db
      .query("UPDATE system_state SET anna_status = ?, updated_at = ? WHERE id = 'singleton'")
      .run(status, Date.now());
  }

  /**
   * Persists ANNA's conversation sid together with the CLI that produced it.
   * `cli` omitted → NULL (legacy semantics: "assume the current CLI").
   */
  public setAnnaExternalSid(sid: string | null, cli?: CliDriverId | null): void {
    this.sqlite.db
      .query(
        "UPDATE system_state SET anna_external_sid = ?, anna_external_sid_cli = ?, updated_at = ? WHERE id = 'singleton'",
      )
      .run(sid, sid ? (cli ?? null) : null, Date.now());
  }

  /** The persisted ANNA sid and the CLI that produced it (null cli = legacy row → current CLI). */
  public getAnnaSidBinding(): { sid: string | null; cli: CliDriverId | null } {
    const row = this.sqlite.db
      .query("SELECT anna_external_sid, anna_external_sid_cli FROM system_state WHERE id = 'singleton'")
      .get() as { anna_external_sid: string | null; anna_external_sid_cli: CliDriverId | null } | null;
    return { sid: row?.anna_external_sid ?? null, cli: row?.anna_external_sid_cli ?? null };
  }

  /**
   * Before ANNA's CLI changes, stamp a legacy (NULL-cli) sid with the CLI that produced it, so the next
   * turn on the new CLI detects the switch (never hands a foreign sid to another CLI) and can bridge
   * continuity with the recent-conversation handoff instead of silently forgetting.
   */
  private stampSidCliBeforeSwitch(nextCli: CliDriverId): void {
    this.sqlite.db
      .query(
        `UPDATE system_state SET anna_external_sid_cli = anna_cli_driver
         WHERE id = 'singleton' AND anna_external_sid IS NOT NULL AND anna_external_sid_cli IS NULL
           AND anna_cli_driver <> ?`,
      )
      .run(nextCli);
  }

  public setAnnaCliDriver(cli: CliDriverId): void {
    const cur = this.get().annaBotSettings;
    this.stampSidCliBeforeSwitch(cli);
    this.sqlite.db
      .query(
        "UPDATE system_state SET anna_cli_driver = ?, anna_bot_settings_json = ?, updated_at = ? WHERE id = 'singleton'",
      )
      .run(cli, JSON.stringify({ ...cur, cli }), Date.now());
  }

  public setDefaultCliDriver(cli: CliDriverId): void {
    this.sqlite.db
      .query("UPDATE system_state SET default_cli_driver = ?, updated_at = ? WHERE id = 'singleton'")
      .run(cli, Date.now());
  }

  public setCustomAvatarUrl(avatarUrl: string | null): string | null {
    const updated = this.updateFullSettings({
      annaBotSettings: { customAvatarUrl: avatarUrl },
    });
    return updated.annaBotSettings.customAvatarUrl ?? null;
  }

  public getAnnaPendingCliHandoff(): PendingCliHandoffDTO | null {
    const row = this.sqlite.db
      .query("SELECT anna_pending_cli_handoff_json FROM system_state WHERE id = 'singleton'")
      .get() as { anna_pending_cli_handoff_json?: string | null } | null;
    if (!row?.anna_pending_cli_handoff_json) return null;
    return safeJsonParse<PendingCliHandoffDTO | null>(row.anna_pending_cli_handoff_json, null);
  }

  public setAnnaPendingCliHandoff(handoff: PendingCliHandoffDTO | null): void {
    this.sqlite.db
      .query(
        "UPDATE system_state SET anna_pending_cli_handoff_json = ?, updated_at = ? WHERE id = 'singleton'",
      )
      .run(handoff ? JSON.stringify(handoff) : null, Date.now());
  }

  public getAnnaLastError(): { error: WorkerLastErrorDTO | null; failedPrompt: string | null } {
    const row = this.sqlite.db
      .query(
        "SELECT anna_last_error_json, anna_last_failed_prompt FROM system_state WHERE id = 'singleton'",
      )
      .get() as { anna_last_error_json?: string | null; anna_last_failed_prompt?: string | null } | null;
    const error = row?.anna_last_error_json
      ? safeJsonParse<WorkerLastErrorDTO | null>(row.anna_last_error_json, null)
      : null;
    const failedPrompt = row?.anna_last_failed_prompt?.trim()
      ? row.anna_last_failed_prompt.trim()
      : null;
    return { error, failedPrompt };
  }

  public setAnnaLastError(error: WorkerLastErrorDTO | null, failedPrompt?: string | null): void {
    const promptVal =
      failedPrompt === undefined
        ? error === null
          ? null
          : this.getAnnaLastError().failedPrompt
        : failedPrompt?.trim()
          ? failedPrompt.trim()
          : null;
    this.sqlite.db
      .query(
        "UPDATE system_state SET anna_last_error_json = ?, anna_last_failed_prompt = ?, updated_at = ? WHERE id = 'singleton'",
      )
      .run(error ? JSON.stringify(error) : null, promptVal, Date.now());
  }

  public setAnnaContextUsage(
    contextTokens: number | null,
    contextWindow: number | null,
  ): void {
    this.sqlite.db
      .query(
        "UPDATE system_state SET anna_context_tokens = ?, anna_context_window = ?, updated_at = ? WHERE id = 'singleton'",
      )
      .run(
        typeof contextTokens === "number" && Number.isFinite(contextTokens) && contextTokens >= 0
          ? Math.round(contextTokens)
          : null,
        typeof contextWindow === "number" && Number.isFinite(contextWindow) && contextWindow > 0
          ? Math.round(contextWindow)
          : null,
        Date.now(),
      );
  }

  public incrementGlobalMemoryVersion(): number {
    const now = Date.now();
    this.sqlite.db
      .query(
        "UPDATE system_state SET global_memory_version = global_memory_version + 1, updated_at = ? WHERE id = 'singleton'",
      )
      .run(now);
    return this.get().globalMemoryVersion;
  }
}
