import { expect, test } from "nsh/test";
import { createAnnaStore } from "./annaClient";
import type { AnnaClient } from "./types";

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

const FULL_CLI_SUPPLY = [
  {
    id: "claude",
    installed: true,
    ready: true,
    version: "1.0.10",
    defaultModelId: "claude-opus-5-5",
    models: [
      { id: "claude-opus-5-5", label: "Claude Opus 5.5", supports1M: true },
      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", supports1M: true },
    ],
  },
  {
    id: "antigravity",
    installed: true,
    ready: true,
    version: "1.9.0",
    defaultModelId: "gemini-4-neon",
    models: [
      { id: "gemini-4-neon", label: "Gemini 4 Neon", supports1M: true },
      { id: "gemini-4-carbon", label: "Gemini 4 Carbon", supports1M: true },
    ],
  },
  {
    id: "codex",
    installed: true,
    ready: true,
    version: "0.10.0",
    defaultModelId: "gpt-5.4",
    models: [{ id: "gpt-5.4", label: "GPT-5.4", supports1M: true }],
  },
  {
    id: "opencode",
    installed: false,
    ready: false,
    version: "not installed",
    defaultModelId: "",
    models: [],
  },
];

function makeProviderHarness(opts?: {
  providerConfigs?: Record<string, Record<string, unknown>>;
  ignoredCliUpdateVersions?: Record<string, string>;
}) {
  let savedProviderConfigs: Record<string, Record<string, unknown>> = {
    ...(opts?.providerConfigs ?? {}),
  };
  let savedIgnored: Record<string, string> = {
    ...(opts?.ignoredCliUpdateVersions ?? {}),
  };
  let eventCb: ((ev: { type: string; payload?: Record<string, unknown> }) => void) | null = null;
  const rpcLog: Array<{ method: string; params: unknown }> = [];

  const client: AnnaClient = {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    getLastConnectError: () => null,
    connect: async (onState, onEvent) => {
      eventCb = (ev) => onEvent?.(ev as never);
      onState("connected");
      return "connected";
    },
    disconnect: () => {},
    sendRpc: (method, params) => {
      rpcLog.push({ method, params });
      if (method === "cli.setDefault") {
        const p = (params ?? {}) as { scope?: string; cli?: string; patch?: Record<string, unknown> };
        if (p.scope === "provider" && p.cli && p.patch) {
          savedProviderConfigs = {
            ...savedProviderConfigs,
            [p.cli]: { ...(savedProviderConfigs[p.cli] ?? {}), ...p.patch },
          };
          eventCb?.({
            type: "settings.updated",
            payload: {
              settings: {
                providerConfigs: savedProviderConfigs,
                ignoredCliUpdateVersions: savedIgnored,
              },
            },
          });
        }
      }
      return true;
    },
    callRpc: async (method, params) => {
      rpcLog.push({ method, params });
      if (method === "system.hello") {
        return {
          daemonVersion: "1.0.0",
          pid: 1234,
          port: 48219,
          currentSeqId: 1,
          syncMode: "full_snapshot",
          snapshot: {
            projects: [],
            cliSupply: FULL_CLI_SUPPLY,
            settings: {
              providerConfigs: savedProviderConfigs,
              ignoredCliUpdateVersions: savedIgnored,
            },
          },
        } as never;
      }
      if (method === "cli.list") {
        return { drivers: FULL_CLI_SUPPLY } as never;
      }
      if (method === "settings.update") {
        const p = (params ?? {}) as { ignoredCliUpdateVersions?: Record<string, string | null> };
        if (p.ignoredCliUpdateVersions) {
          const next = { ...savedIgnored };
          for (const [k, v] of Object.entries(p.ignoredCliUpdateVersions)) {
            if (v === null || v === "") delete next[k];
            else next[k] = v.replace(/^v/i, "");
          }
          savedIgnored = next;
          eventCb?.({
            type: "settings.updated",
            payload: {
              settings: {
                providerConfigs: savedProviderConfigs,
                ignoredCliUpdateVersions: savedIgnored,
              },
            },
          });
        }
        return {
          settings: {
            providerConfigs: savedProviderConfigs,
            ignoredCliUpdateVersions: savedIgnored,
          },
        } as never;
      }
      return {} as never;
    },
    openInIde: async () => false,
    hookList: () => false,
    hookUpsert: () => false,
    hookDelete: () => false,
    hookToggle: () => false,
    hookTest: () => false,
    scheduleList: () => false,
    scheduleUpsert: () => false,
    scheduleDelete: () => false,
    scheduleToggle: () => false,
    scheduleRunNow: () => false,
    cliAccountStatus: () => false,
    cliLogin: () => false,
    cliLogout: () => false,
    cliSwitchAccount: () => false,
    cliAddAccount: () => false,
  };

  return {
    client,
    rpcLog,
    emitEvent: (type: string, payload: Record<string, unknown>) => eventCb?.({ type, payload }),
    getSavedProviderConfigs: () => savedProviderConfigs,
    getSavedIgnored: () => savedIgnored,
  };
}

test("providerConfigs[cli].enabled=false and extra config persist across system.hello, cli.list detect, and reload", async () => {
  const harness = makeProviderHarness({
    providerConfigs: {
      claude: {
        enabled: false,
        extraArgs: "--strict-mode",
        defaultModelId: "claude-sonnet-5-5",
        defaultThinking: "medium",
        defaultContext: "200k",
        defaultFast: true,
      },
      // Uninstalled opencode with enabled:true persisted must STILL stay enabled:false
      opencode: {
        enabled: true,
      },
    },
  });

  const store = createAnnaStore({
    client: harness.client,
    demoMode: false,
    bootProvidersMaxWaitMs: 0,
  });

  try {
    store.connectDaemon();
    await tick(30);

    const claude = store.providerById("claude");
    const agy = store.providerById("antigravity");
    const opencode = store.providerById("opencode");

    // Disabled installed CLI strictly stays enabled=false + preserves extra fields
    expect(claude.enabled).toBe(false);
    expect(claude.extraArgs).toBe("--strict-mode");
    expect(claude.defaultModelId).toBe("claude-sonnet-5-5");
    expect(claude.defaultThinking).toBe("medium");
    expect(claude.defaultContext).toBe("200k");
    expect(claude.defaultFast).toBe(true);

    // Unconfigured installed CLI falls back to installed=true
    expect(agy.enabled).toBe(true);

    // Uninstalled CLI stays enabled=false
    expect(opencode.enabled).toBe(false);

    // Triggering CLI probe/detect (cli.list) must NOT reset claude back to enabled=true
    store.refreshCliProviders();
    await tick(30);
    expect(store.providerById("claude").enabled).toBe(false);
    expect(store.providerById("claude").extraArgs).toBe("--strict-mode");
    expect(store.providerById("opencode").enabled).toBe(false);

    // Disable codex via updateProvider -> stays disabled across cli.list refresh & new store reload
    store.updateProvider("codex", { enabled: false });
    await tick(20);
    expect(store.providerById("codex").enabled).toBe(false);
    store.refreshCliProviders();
    await tick(30);
    expect(store.providerById("codex").enabled).toBe(false);
  } finally {
    store.disposeConnection();
  }

  // Full store reload from persisted providerConfigs
  const store2 = createAnnaStore({
    client: harness.client,
    demoMode: false,
    bootProvidersMaxWaitMs: 0,
  });
  try {
    store2.connectDaemon();
    await tick(30);
    expect(store2.providerById("claude").enabled).toBe(false);
    expect(store2.providerById("codex").enabled).toBe(false);
    expect(store2.providerById("antigravity").enabled).toBe(true);
    expect(store2.providerById("opencode").enabled).toBe(false);
  } finally {
    store2.disposeConnection();
  }
});

test("hasAnyCliUpdateAvailable ignores disabled CLIs and ignoredCliUpdateVersions, and recovers on newer upstream version", async () => {
  const harness = makeProviderHarness({
    providerConfigs: {
      claude: { enabled: false },
    },
  });
  const store = createAnnaStore({
    client: harness.client,
    demoMode: false,
    bootProvidersMaxWaitMs: 0,
  });

  try {
    store.connectDaemon();
    await tick(30);

    // Update only for disabled Claude -> must NOT raise hasAnyCliUpdateAvailable
    harness.emitEvent("cli.updatesChanged", {
      updates: [
        {
          cli: "claude",
          installedVersion: "1.0.10",
          latestVersion: "1.0.25",
          updateAvailable: true,
          updateCommand: "npm i -g @anthropic-ai/claude-code@latest",
          status: "idle",
          checkedAt: Date.now(),
          error: null,
        },
      ],
    });
    expect(store.hasAnyCliUpdateAvailable()).toBe(false);

    // Update for enabled Codex -> raises hasAnyCliUpdateAvailable
    harness.emitEvent("cli.updatesChanged", {
      updates: [
        {
          cli: "codex",
          installedVersion: "0.10.0",
          latestVersion: "0.11.0",
          updateAvailable: true,
          updateCommand: "npm i -g @openai/codex@latest",
          status: "idle",
          checkedAt: Date.now(),
          error: null,
        },
      ],
    });
    expect(store.hasAnyCliUpdateAvailable()).toBe(true);

    // Ignore Codex 0.11.0 -> hasAnyCliUpdateAvailable drops to false
    store.ignoreCliUpdateVersion("codex", "0.11.0");
    await tick(20);
    expect(store.settings().ignoredCliUpdateVersions.codex).toBe("0.11.0");
    expect(store.hasAnyCliUpdateAvailable()).toBe(false);

    // Upstream ships newer Codex 0.12.0 -> automatically recovers
    harness.emitEvent("cli.updatesChanged", {
      updates: [
        {
          cli: "codex",
          installedVersion: "0.10.0",
          latestVersion: "0.12.0",
          updateAvailable: true,
          updateCommand: "npm i -g @openai/codex@latest",
          status: "idle",
          checkedAt: Date.now(),
          error: null,
        },
      ],
    });
    expect(store.hasAnyCliUpdateAvailable()).toBe(true);
  } finally {
    store.disposeConnection();
  }
});
