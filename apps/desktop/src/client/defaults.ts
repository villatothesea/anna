import {
  normalizeOrchestrationSettings,
  normalizeQuotaDisplayConfig,
  type AnnaSettings,
  type BotGroup,
  type BotKind,
  type CliDriverId,
  type CliPricingEntry,
  type CliPricingTable,
  type GlobalOrchestratorState,
  type IdeId,
  type ModelSelection,
  type Project,
} from "./types";

/** Mirrors backend `DEFAULT_CLI_PRICING` in packages/shared/src/domain.ts (USD per 1M tokens). */
export const DEFAULT_CLI_PRICING: Readonly<Record<CliDriverId, CliPricingEntry>> = {
  claude: {
    inputPerMillion: 3.0,
    outputPerMillion: 15.0,
    cacheReadPerMillion: 0.3,
    cacheWritePerMillion: 3.75,
  },
  antigravity: {
    inputPerMillion: 1.25,
    outputPerMillion: 10.0,
    cacheReadPerMillion: 0.3125,
    cacheWritePerMillion: 1.25,
  },
  codex: {
    inputPerMillion: 2.5,
    outputPerMillion: 10.0,
    cacheReadPerMillion: 0.25,
    cacheWritePerMillion: 0,
  },
  opencode: {
    inputPerMillion: 3.0,
    outputPerMillion: 15.0,
    cacheReadPerMillion: 0.3,
    cacheWritePerMillion: 3.75,
  },
};

export function createDefaultCliPricing(): CliPricingTable {
  return {
    claude: { ...DEFAULT_CLI_PRICING.claude },
    antigravity: { ...DEFAULT_CLI_PRICING.antigravity },
    codex: { ...DEFAULT_CLI_PRICING.codex },
    opencode: { ...DEFAULT_CLI_PRICING.opencode },
  };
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

export const CLI_DISPLAY_NAME: Record<CliDriverId, string> = {
  claude: "Claude Code",
  antigravity: "Antigravity",
  codex: "Codex",
  opencode: "OpenCode",
};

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
    providers: [
      {
        id: "antigravity",
        name: "Antigravity",
        tier: "primary",
        binaryPath: "",
        version: "detecting...",
        protocol: "ACP",
        healthy: false,
        enabled: false,
        extraArgs: "",
        defaultModelId: "",
        defaultThinking: "high",
        defaultContext: "1m",
        defaultFast: false,
        models: [],
        accounts: [],
      },
      {
        id: "claude",
        name: "Claude Code",
        tier: "primary",
        binaryPath: "",
        version: "detecting...",
        protocol: "stream-json",
        healthy: false,
        enabled: false,
        extraArgs: "",
        defaultModelId: "",
        defaultThinking: "high",
        defaultContext: "1m",
        defaultFast: false,
        models: [],
        accounts: [],
      },
      {
        id: "codex",
        name: "Codex",
        tier: "optional",
        binaryPath: "",
        version: "detecting...",
        protocol: "stream-json",
        healthy: false,
        enabled: false,
        extraArgs: "",
        defaultModelId: "",
        defaultThinking: "high",
        defaultContext: "200k",
        defaultFast: false,
        models: [],
        accounts: [],
      },
      {
        id: "opencode",
        name: "OpenCode",
        tier: "optional",
        binaryPath: "",
        version: "detecting...",
        protocol: "ACP",
        healthy: false,
        enabled: false,
        extraArgs: "",
        defaultModelId: "",
        defaultThinking: "medium",
        defaultContext: "200k",
        defaultFast: false,
        models: [],
        accounts: [],
      },
    ],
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
    chatRailPosition: "right",
    fileClickAction: "reveal",
    closeWindowAction: "minimize_to_tray",
    defaultBusySendMode: "queue",
    cornerRadius: 6,
    cornerStyle: "rounded",
    releaseAutoArchiveHours: 1,
    orchestrationSettings: normalizeOrchestrationSettings(undefined),
    diffStatDisplay: "hidden",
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
