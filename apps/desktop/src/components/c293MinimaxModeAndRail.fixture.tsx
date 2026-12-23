import { host, mount, View } from "nsh";
import { createAnnaStore } from "../client/annaClient";
import type { AnnaClient, CliDriverId, DaemonConnectionState } from "../client/types";
import { WorkbenchShell } from "../WorkbenchApp";

const C293_CLI_SUPPLY = [
  {
    id: "antigravity",
    displayName: "Antigravity (agy)",
    installed: true,
    ready: true,
    version: "1.9.0",
    executablePath: "C:\\tools\\agy.cmd",
    preferredTransport: "acp",
    defaultModelId: "gemini-4-neon",
    officialUrl: "https://antigravity.google",
    models: [{ id: "gemini-4-neon", label: "Gemini 4 Neon", supports1M: true }],
  },
  {
    id: "claude",
    displayName: "Claude Code",
    installed: true,
    ready: true,
    version: "2.1.76",
    executablePath: "C:\\tools\\claude.exe",
    preferredTransport: "stream_json",
    defaultModelId: "claude-opus-4-6",
    officialUrl: "https://code.claude.com",
    models: [{ id: "claude-opus-4-6", label: "Claude Opus 4.6", supports1M: true }],
  },
  {
    id: "codex",
    displayName: "Codex CLI",
    installed: true,
    ready: true,
    version: "0.10.0",
    executablePath: "C:\\tools\\codex.exe",
    preferredTransport: "stream_json",
    defaultModelId: "gpt-5.4",
    officialUrl: "https://developers.openai.com/codex/cli",
    models: [{ id: "gpt-5.4", label: "GPT-5.4", supports1M: true }],
  },
  {
    id: "devin",
    displayName: "Devin CLI",
    installed: true,
    ready: true,
    version: "3000.11.3",
    executablePath: "C:\\tools\\devin.exe",
    preferredTransport: "acp",
    defaultModelId: "swe-1.5",
    officialUrl: "https://cli.devin.ai",
    models: [{ id: "swe-1.5", label: "SWE-1.5", supports1M: false }],
  },
  {
    id: "gemini",
    displayName: "Gemini CLI",
    installed: false,
    ready: false,
    version: null,
    executablePath: null,
    preferredTransport: "acp",
    defaultModelId: null,
    officialUrl: "https://geminicli.com",
    models: [],
  },
  {
    id: "grok",
    displayName: "Grok Build",
    installed: true,
    ready: true,
    version: "1.0.97",
    executablePath: "C:\\tools\\grok.exe",
    preferredTransport: "acp",
    defaultModelId: "grok-4.20",
    officialUrl: "https://x.ai/grok",
    models: [{ id: "grok-4.20", label: "Grok 4.20", supports1M: true }],
  },
  {
    id: "kimi",
    displayName: "Kimi Code",
    installed: false,
    ready: false,
    version: null,
    executablePath: null,
    preferredTransport: "acp",
    defaultModelId: null,
    officialUrl: "https://code.kimi.com",
    models: [],
  },
  {
    id: "minimax",
    displayName: "MiniMax Code",
    installed: true,
    ready: true,
    version: "0.9.2",
    executablePath: "C:\\tools\\mcode.cmd",
    preferredTransport: "acp",
    defaultModelId: "MiniMax-M2.5",
    defaultModeId: "code",
    modes: [
      { id: "code", label: "Coding", labelZh: "Coding 模式", descriptionZh: "代码开发、文件编辑与终端验证" },
      { id: "work", label: "Work", labelZh: "Work 模式", descriptionZh: "文档整理、调研分析与综合事务推进" },
      { id: "plan", label: "Plan", labelZh: "Plan 模式", descriptionZh: "先制定结构化方案，确认后再动手" },
    ],
    officialUrl: "https://www.minimax.io/code",
    installCommand: "irm https://filecdn.minimax.chat/public/install.ps1 | iex",
    installMethod: "official_script",
    models: [
      { id: "MiniMax-M2.5", label: "MiniMax M2.5", supports1M: true },
      { id: "MiniMax-M2.5-highspeed", label: "MiniMax M2.5 Highspeed", supports1M: false },
    ],
  },
  {
    id: "omp",
    displayName: "Oh My Pi",
    installed: true,
    ready: true,
    version: "18.1.15",
    executablePath: "C:\\tools\\omp.exe",
    preferredTransport: "acp",
    defaultModelId: "zhipu-coding-plan/glm-5.3-flash",
    officialUrl: "https://github.com/can1357/oh-my-pi",
    models: [{ id: "zhipu-coding-plan/glm-5.3-flash", label: "GLM 5.3 Flash", supports1M: true }],
  },
  {
    id: "opencode",
    displayName: "OpenCode",
    installed: true,
    ready: true,
    version: "1.1.0",
    executablePath: "C:\\tools\\opencode.exe",
    preferredTransport: "acp",
    defaultModelId: "opencode/big-pickle",
    officialUrl: "https://opencode.ai",
    models: [{ id: "opencode/big-pickle", label: "Big Pickle", supports1M: false }],
  },
  {
    id: "pi",
    displayName: "Pi",
    installed: true,
    ready: true,
    version: "1.7.0",
    executablePath: "C:\\tools\\pi.cmd",
    preferredTransport: "stream_json",
    defaultModelId: "anthropic/claude-sonnet-4",
    officialUrl: "https://pi.dev",
    models: [{ id: "anthropic/claude-sonnet-4", label: "claude-sonnet-4", supports1M: false }],
  },
  {
    id: "qwen",
    displayName: "Qwen Code",
    installed: false,
    ready: false,
    version: null,
    executablePath: null,
    preferredTransport: "acp",
    defaultModelId: null,
    officialUrl: "https://qwenlm.github.io/qwen-code-docs/",
    models: [],
  },
];

export function C293MinimaxModeAndRailFixture() {
  const fakeClient = {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    getLastConnectError: () => null,
    connect: async (onState: (s: DaemonConnectionState) => void) => {
      onState("connected");
      return "connected" as DaemonConnectionState;
    },
    disconnect: () => {},
    sendRpc: (method: string, params?: unknown) => {
      try {
        host.post("anna.rpc", { method, params });
      } catch {
        // real Windows host has no test mock handler
      }
      return true;
    },
    callRpc: async <T,>(method: string, params?: unknown): Promise<T> => {
      try {
        host.post("anna.rpc", { method, params });
      } catch {
        // real Windows host has no test mock handler
      }
      if (method === "system.hello") {
        return {
          daemonVersion: "1.0.0",
          pid: 42,
          port: 48219,
          currentSeqId: 1,
          syncMode: "full_snapshot",
          snapshot: {
            system: {
              annaCliDriver: "minimax",
              annaBotSettings: {
                cli: "minimax",
                modelId: "MiniMax-M2.5",
                thinking: "high",
                contextWindow: "200k",
                fastMode: false,
                workMode: "code",
              },
            },
            projects: [],
            cliSupply: C293_CLI_SUPPLY,
            settings: {
              locale: "zh",
              theme: "light",
              annaCliDriver: "minimax",
              annaBotSettings: {
                cli: "minimax",
                modelId: "MiniMax-M2.5",
                thinking: "high",
                contextWindow: "200k",
                fastMode: false,
                workMode: "code",
              },
            },
          },
        } as T;
      }
      if (method === "cli.list") return { drivers: C293_CLI_SUPPLY } as T;
      if (method === "chat.switchCli") {
        const p = (params ?? {}) as { cli?: CliDriverId; modelId?: string; thinking?: string; workMode?: string | null };
        return {
          channel: "anna",
          subAgentId: null,
          cli: p.cli ?? "minimax",
          modelId: p.modelId ?? null,
          thinking: p.thinking ?? null,
          workMode: p.workMode ?? null,
          cliChanged: false,
          pendingHandoff: null,
          dividerMessage: null,
        } as T;
      }
      if (method === "sideThread.list") return { threads: [] } as T;
      if (method === "sideThread.create") {
        return {
          thread: {
            id: "side-c293-1",
            parentConversationKey: "anna:global",
            title: "#1",
            messages: [],
            status: "idle",
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        } as T;
      }
      if (method === "visualReview.list") return { sessions: [] } as T;
      if (method === "visualReview.discover") return { targets: [] } as T;
      if (method === "chat.history") return { messages: [], hasMore: false } as T;
      if (method === "skills.list") return { skills: [] } as T;
      if (method === "taskCard.list") return { cards: [] } as T;
      if (method === "release.list") return { releases: [] } as T;
      if (method === "roleProfile.list") return { profiles: [] } as T;
      if (method === "cli.usage") return { antigravityUsageQuotaEnabled: false, usage: {} } as T;
      if (method === "system.updateStatus") return { supported: false, available: false } as T;
      return {} as T;
    },
  } as unknown as AnnaClient;

  const store = createAnnaStore({
    demoMode: false,
    client: fakeClient,
    bootProvidersMaxWaitMs: 0,
  });
  void store.connectDaemon();
  store.dismissBootSplash();

  const switchCli = (cli: CliDriverId, modelId: string) => {
    void store.switchSessionCli({
      cli,
      modelId,
      thinking: "high",
      context: "200k",
      fast: false,
    });
  };

  return (
    <View style={{ flex: 1, flexDirection: "column" }}>
      <WorkbenchShell store={store} skipAutoConnect bootFadeDurationMs={0} />
      {/* Tiny test triggers (strictly off-visual at bottom-left edge) for deterministic CLI switching */}
      <View
        style={{
          position: "absolute",
          bottom: 0,
          left: 0,
          flexDirection: "row",
          opacity: 0.01,
        }}
      >
        <View role="button" testID="fix-cli-minimax" style={{ width: 6, height: 6 }} onPress={() => switchCli("minimax", "MiniMax-M2.5")} />
        <View role="button" testID="fix-cli-opencode" style={{ width: 6, height: 6 }} onPress={() => switchCli("opencode", "opencode/big-pickle")} />
        <View role="button" testID="fix-cli-antigravity" style={{ width: 6, height: 6 }} onPress={() => switchCli("antigravity", "gemini-4-neon")} />
        <View role="button" testID="fix-cli-grok" style={{ width: 6, height: 6 }} onPress={() => switchCli("grok", "grok-4.20")} />
        <View role="button" testID="fix-cli-codex" style={{ width: 6, height: 6 }} onPress={() => switchCli("codex", "gpt-5.4")} />
        <View role="button" testID="fix-cli-pi" style={{ width: 6, height: 6 }} onPress={() => switchCli("pi", "anthropic/claude-sonnet-4")} />
      </View>
    </View>
  );
}

mount(C293MinimaxModeAndRailFixture);
