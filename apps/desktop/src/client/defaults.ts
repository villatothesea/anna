import {
  CLI_DRIVER_IDS,
  CLI_OFFICIAL_URLS,
  DEFAULT_CLI_PRICING as SHARED_DEFAULT_CLI_PRICING,
  resolveCliWorkModes,
  resolveDefaultCliWorkMode,
} from "../../../../packages/shared/src/domain";
import { CLI_PROVIDER_DISPLAY_NAMES } from "../../../../packages/shared/src/quota";
import {
  normalizeOrchestrationSettings,
  normalizeQuotaDisplayConfig,
  type AnnaSettings,
  type BotGroup,
  type BotKind,
  type CliDriverId,
  type CliPricingEntry,
  type CliPricingTable,
  type CliProviderConfig,
  type GlobalOrchestratorState,
  type IdeId,
  type ModelSelection,
  type Project,
} from "./types";

/** Single source of truth mirroring `DEFAULT_CLI_PRICING` in packages/shared/src/domain.ts (USD per 1M tokens). */
export const DEFAULT_CLI_PRICING: Readonly<Record<CliDriverId, CliPricingEntry>> =
  SHARED_DEFAULT_CLI_PRICING;

export function createDefaultCliPricing(): CliPricingTable {
  const out: CliPricingTable = {};
  for (const id of CLI_DRIVER_IDS) {
    out[id] = { ...DEFAULT_CLI_PRICING[id] };
  }
  return out;
}

export const BOT_KIND_DEFAULTS: Record<
  BotKind,
  {
    defaultGroupId: string;
    model: ModelSelection;
    enableWorktree: boolean;
    enableHeartbeat: boolean;
    enableMemoryDocs: boolean;
    systemPrompt: string;
  }
> = {
  dev: {
    defaultGroupId: "",
    model: {
      cli: "claude",
      modelId: "",
      thinking: "high",
      context: "1m",
      fast: false,
    },
    enableWorktree: true,
    enableHeartbeat: false,
    enableMemoryDocs: false,
    systemPrompt:
      "编程项目默认约定：遵循项目长期记忆拆解需求、在独立 Git Worktree 隔离交付、汇总只读 Diff 并仅对高价值架构决策提请拍板。",
  },
  ops: {
    defaultGroupId: "",
    model: {
      cli: "claude",
      modelId: "",
      thinking: "medium",
      context: "200k",
      fast: true,
    },
    enableWorktree: false,
    enableHeartbeat: true,
    enableMemoryDocs: false,
    systemPrompt:
      "运维项目默认约定：专注于 PowerShell/服务器终端诊断、定时心跳巡检、服务健康度与告警钩子联动，不强制创建 Git Worktree。",
  },
  daily: {
    defaultGroupId: "",
    model: {
      cli: "antigravity",
      modelId: "",
      thinking: "medium",
      context: "1m",
      fast: false,
    },
    enableWorktree: false,
    enableHeartbeat: true,
    enableMemoryDocs: true,
    systemPrompt:
      "你是日常轻量化项目助手，专注长期记忆沉淀、Markdown 文档整理与每日定时简报，无需代码编辑与子代理池。",
  },
};

export function createInitialBotGroups(): BotGroup[] {
  return [];
}

export const CLI_DISPLAY_NAME: Readonly<Record<CliDriverId, string>> = CLI_PROVIDER_DISPLAY_NAMES;

const INITIAL_PROVIDER_SPECS: Readonly<
  Record<
    CliDriverId,
    {
      tier: "primary" | "optional";
      protocol: "ACP" | "stream-json";
      defaultThinking: CliProviderConfig["defaultThinking"];
      defaultContext: CliProviderConfig["defaultContext"];
    }
  >
> = {
  antigravity: { tier: "primary", protocol: "ACP", defaultThinking: "high", defaultContext: "1m" },
  claude: { tier: "primary", protocol: "stream-json", defaultThinking: "high", defaultContext: "1m" },
  codex: { tier: "optional", protocol: "stream-json", defaultThinking: "high", defaultContext: "200k" },
  devin: { tier: "optional", protocol: "ACP", defaultThinking: "medium", defaultContext: "200k" },
  gemini: { tier: "optional", protocol: "ACP", defaultThinking: "high", defaultContext: "1m" },
  grok: { tier: "optional", protocol: "ACP", defaultThinking: "high", defaultContext: "200k" },
  kimi: { tier: "optional", protocol: "ACP", defaultThinking: "medium", defaultContext: "200k" },
  minimax: { tier: "optional", protocol: "ACP", defaultThinking: "high", defaultContext: "200k" },
  omp: { tier: "optional", protocol: "ACP", defaultThinking: "high", defaultContext: "200k" },
  opencode: { tier: "optional", protocol: "ACP", defaultThinking: "medium", defaultContext: "200k" },
  pi: { tier: "optional", protocol: "stream-json", defaultThinking: "medium", defaultContext: "200k" },
  qwen: { tier: "optional", protocol: "ACP", defaultThinking: "medium", defaultContext: "200k" },
};

export function createCleanProviderStub(id: CliDriverId): CliProviderConfig {
  const spec = INITIAL_PROVIDER_SPECS[id];
  return {
    id,
    name: CLI_DISPLAY_NAME[id] ?? id,
    tier: spec.tier,
    binaryPath: "",
    version: "detecting...",
    protocol: spec.protocol,
    healthy: false,
    enabled: false,
    extraArgs: "",
    defaultModelId: "",
    defaultThinking: spec.defaultThinking,
    defaultContext: spec.defaultContext,
    defaultFast: false,
    defaultModeId: resolveDefaultCliWorkMode(id),
    modes: resolveCliWorkModes(id),
    models: [],
    accounts: [],
    officialUrl: CLI_OFFICIAL_URLS[id],
  };
}

export const IDE_DISPLAY_NAME: Record<IdeId, string> = {
  vscode: "VS Code",
  cursor: "Cursor",
  zed: "Zed",
  rustrover: "RustRover",
};

/**
 * Clean real-mode initial settings (ZERO fake models, accounts, hooks, or schedules).
 * Providers start empty and are populated exclusively by real `annad` `cliSupply` probing.
 */
export function createCleanSettings(): AnnaSettings {
  return {
    defaultGlobalCli: "claude",
    annaModel: {
      cli: "claude",
      modelId: "",
      thinking: "high",
      context: "1m",
      fast: false,
    },
    defaultCaptainModel: {
      cli: "claude",
      modelId: "",
      thinking: "high",
      context: "200k",
      fast: false,
    },
    favoriteModels: [],
    providers: CLI_DRIVER_IDS.map((id) => createCleanProviderStub(id)),
    hooks: [],
    schedules: [],
    guardrails: {
      preferredIde: "vscode",
      defaultPermissionPolicy: "bypass",
      globalBudgetUsd: 50,
      globalBudgetLimitUsd: 50,
      defaultProjectBudgetUsd: 10,
      budgetControlEnabled: false,
      budgetCliDrivers: [],
      cliPricing: createDefaultCliPricing(),
      copyUntrackedFiles: [".env", ".env.local", ".dev.vars"],
    },
    antigravityUsageQuotaEnabled: true,
    quotaDisplay: normalizeQuotaDisplayConfig(undefined),
    userName: "",
    showProcessInChat: false,
    uiAnimationsEnabled: true,
    chatRailPosition: "left",
    fileClickAction: "reveal",
    closeWindowAction: "minimize_to_tray",
    defaultBusySendMode: "steer",
    cornerRadius: 12,
    cornerStyle: "rounded",
    releaseAutoArchiveHours: 1,
    orchestrationSettings: normalizeOrchestrationSettings(undefined),
    diffStatDisplay: "card",
    ignoredCliUpdateVersions: {},
    allowPrivateEndpointProbe: false,
    strictMemoryInjectionGuard: true,
    allowProxyEnvInAnnaYaml: false,
  };
}

/**
 * Clean real-mode initial ANNA Global Orchestrator state (zero fake decision cards or demo messages).
 */
export function createCleanGlobalState(): GlobalOrchestratorState {
  return {
    handle: "anna",
    cliId: "claude",
    cli: "Claude Code",
    modelId: "",
    thinking: "high",
    context: "1m",
    fast: false,
    systemPrompt:
      "你是 ANNA 全局主控，统筹所有项目、跨项目长期记忆与高价值架构拍板。",
    customAvatarUrl: null,
    memoryVersion: 1,
    preferences: [],
    messages: [],
  };
}

/**
 * Neutral empty project sentinel returned by `activeProject()` when `projects().length === 0`.
 * Prevents null crashes while NEVER leaking fake demo project names like "App-Core".
 */
export function createEmptySentinelProject(): Project {
  return {
    id: "",
    handle: "anna",
    name: "ANNA",
    path: "",
    botKind: "dev",
    groupId: "",
    systemPrompt: "",
    enableWorktree: false,
    enableHeartbeat: false,
    enableMemoryDocs: false,
    logoMode: "monogram",
    avatarId: "bot-01",
    accentIndex: 0,
    detectedLogoId: null,
    captainCliId: "claude",
    captainCli: "Claude Code",
    captainModelId: "",
    captainThinking: "high",
    captainContext: "200k",
    captainFast: false,
    costSpent: 0,
    costBudget: 10,
    selectedAgentId: "",
    selectedFileIdx: 0,
    huddle: { active: false, topic: "", memberIds: [], messages: [] },
    memory: {
      version: 1,
      contextSize: "0k",
      preferences: [],
      verifiedFacts: [],
      decisions: [],
    },
    arenas: [],
    agents: [],
    messages: [],
  };
}

export function formatIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function todayIsoDate(): string {
  return formatIsoDate(new Date());
}

export function offsetIsoDate(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return formatIsoDate(d);
}
