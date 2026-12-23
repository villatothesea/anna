import { mount, View } from "nsh";
import { createAnnaStore } from "../client/annaClient";
import type { AnnaClient, DaemonConnectionState } from "../client/types";
import { WorkbenchShell } from "../WorkbenchApp";

const EXTENDED_CLI_SUPPLY = [
  {
    id: "antigravity",
    displayName: "Antigravity",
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
    installed: true,
    ready: false,
    version: "0.70.0",
    executablePath: "C:\\tools\\gemini.cmd",
    preferredTransport: "acp",
    defaultModelId: null,
    officialUrl: "https://geminicli.com",
    installHint: "已安装但未登录：请运行 gemini 完成 Google / API Key 登录",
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
    models: [
      { id: "grok-4.20", label: "Grok 4.20", supports1M: true },
      { id: "grok-code-fast-1", label: "Grok Code Fast 1", supports1M: false },
    ],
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
    installCommand: "irm https://code.kimi.com/kimi-code/install.ps1 | iex",
    installMethod: "official_script",
    installHint: "未检测到 kimi 命令，请安装官方 Kimi Code CLI 后登录",
    models: [],
  },
  {
    id: "minimax",
    displayName: "MiniMax Code",
    installed: false,
    ready: false,
    version: null,
    executablePath: null,
    preferredTransport: "acp",
    defaultModelId: null,
    officialUrl: "https://www.minimax.io/code",
    installCommand: "irm https://filecdn.minimax.chat/public/install.ps1 | iex",
    installMethod: "official_script",
    installHint: "Install MiniMax Code CLI (`mcode`) and sign in via `mcode login`.",
    models: [],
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
    preferredTransport: "stream_json",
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
    installCommand: "npm install -g @qwen-code/qwen-code@latest",
    installMethod: "npm",
    installHint: "未检测到 qwen 命令，请运行 npm install -g @qwen-code/qwen-code@latest",
    models: [],
  },
];

export function ExtendedCliSupplyFixture() {
  const fakeClient = {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    getLastConnectError: () => null,
    connect: async (onState: (s: DaemonConnectionState) => void) => {
      onState("connected");
      return "connected" as DaemonConnectionState;
    },
    disconnect: () => {},
    sendRpc: () => true,
    callRpc: async <T,>(method: string): Promise<T> => {
      if (method === "system.hello") {
        return {
          daemonVersion: "1.0.0",
          pid: 42,
          port: 48219,
          currentSeqId: 1,
          syncMode: "full_snapshot",
          snapshot: {
            projects: [],
            cliSupply: EXTENDED_CLI_SUPPLY,
            settings: {},
          },
        } as T;
      }
      if (method === "cli.list") {
        return { drivers: EXTENDED_CLI_SUPPLY } as T;
      }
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

  return (
    <View style={{ flex: 1, flexDirection: "column" }}>
      <WorkbenchShell store={store} skipAutoConnect bootFadeDurationMs={0} />
    </View>
  );
}

mount(ExtendedCliSupplyFixture);
