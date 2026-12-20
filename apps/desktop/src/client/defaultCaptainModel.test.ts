import { expect, test } from "nsh/test";
import { createAnnaStore } from "./annaClient";
import type { AnnaClient } from "./types";

const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));

const MOCK_CLI_SUPPLY = [
  {
    id: "claude",
    installed: true,
    ready: true,
    version: "2.1.0",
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
];

function makeHarness(initialPersisted?: Record<string, unknown>, initialSupply = MOCK_CLI_SUPPLY) {
  let savedDefaultCaptainModel: Record<string, unknown> | undefined = initialPersisted;
  let currentSupply = initialSupply;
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
            cliSupply: currentSupply,
            settings: {
              ...(savedDefaultCaptainModel ? { defaultCaptainModel: savedDefaultCaptainModel } : {}),
            },
          },
        } as never;
      }
      if (method === "settings.update") {
        const p = (params ?? {}) as { defaultCaptainModel?: Record<string, unknown> };
        if (p.defaultCaptainModel) {
          savedDefaultCaptainModel = { ...p.defaultCaptainModel };
        }
        const settingsObj = {
          ...(savedDefaultCaptainModel ? { defaultCaptainModel: savedDefaultCaptainModel } : {}),
        };
        // Simulate daemon broadcasting settings.updated right after persistence
        eventCb?.({ type: "settings.updated", payload: { settings: settingsObj } });
        return { settings: settingsObj } as never;
      }
      if (method === "cli.list") {
        return { drivers: currentSupply } as never;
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
    getSaved: () => savedDefaultCaptainModel,
    setSupply: (next: typeof MOCK_CLI_SUPPLY) => {
      currentSupply = next;
    },
    emitEvent: (type: string, payload: Record<string, unknown>) => {
      eventCb?.({ type, payload });
    },
  };
}

test("defaultCaptainModel: selecting Antigravity · Gemini 4 Neon persists across settings.updated, provider refresh, and full system.hello reload (never reverts to Claude Opus 5.5)", async () => {
  const harness = makeHarness(undefined, MOCK_CLI_SUPPLY);
  const store1 = createAnnaStore({
    client: harness.client,
    demoMode: false,
    bootProvidersMaxWaitMs: 0,
  });

  try {
    store1.connectDaemon();
    await tick(30);

    // Fresh default (no persisted choice yet) falls back to first ready provider (Claude Opus 5.5)
    expect(store1.settings().defaultCaptainModel.cli).toBe("claude");
    expect(store1.settings().defaultCaptainModel.modelId).toBe("claude-opus-5-5");

    // User selects Antigravity · Gemini 4 Neon in Settings -> Providers -> New Project Default Model
    store1.updateDefaultCaptainModel({
      cli: "antigravity",
      modelId: "gemini-4-neon",
      thinking: "medium",
      context: "1m",
      fast: false,
    });
    await tick(30);

    expect(store1.settings().defaultCaptainModel).toEqual({
      cli: "antigravity",
      modelId: "gemini-4-neon",
      thinking: "medium",
      context: "1m",
      fast: false,
    });
    expect(harness.getSaved()?.cli).toBe("antigravity");
    expect(harness.getSaved()?.modelId).toBe("gemini-4-neon");

    // Refresh CLI providers -> must stay Antigravity · Gemini 4 Neon
    store1.refreshCliProviders();
    await tick(30);
    expect(store1.settings().defaultCaptainModel.cli).toBe("antigravity");
    expect(store1.settings().defaultCaptainModel.modelId).toBe("gemini-4-neon");
  } finally {
    store1.disposeConnection();
  }

  // Simulate full app reload (brand-new AnnaStore receiving persisted snapshot via system.hello)
  const store2 = createAnnaStore({
    client: harness.client,
    demoMode: false,
    bootProvidersMaxWaitMs: 0,
  });
  try {
    store2.connectDaemon();
    await tick(30);

    expect(store2.settings().defaultCaptainModel).toEqual({
      cli: "antigravity",
      modelId: "gemini-4-neon",
      thinking: "medium",
      context: "1m",
      fast: false,
    });
  } finally {
    store2.disposeConnection();
  }
});

test("defaultCaptainModel: persisted Antigravity · Gemini 4 Neon is preserved even when initial snapshot only has Claude ready", async () => {
  const onlyClaudeSupply = [MOCK_CLI_SUPPLY[0]!];
  const harness = makeHarness(
    {
      cli: "antigravity",
      modelId: "gemini-4-neon",
      thinking: "high",
      contextWindow: "1m",
      fastMode: true,
    },
    onlyClaudeSupply,
  );

  const store = createAnnaStore({
    client: harness.client,
    demoMode: false,
    bootProvidersMaxWaitMs: 0,
  });

  try {
    store.connectDaemon();
    await tick(30);

    // Must NOT fall back to Claude Opus 5.5 just because antigravity wasn't probed yet
    expect(store.settings().defaultCaptainModel).toEqual({
      cli: "antigravity",
      modelId: "gemini-4-neon",
      thinking: "high",
      context: "1m",
      fast: true,
    });

    // Live settings.updated event from another window updates defaultCaptainModel cleanly
    harness.emitEvent("settings.updated", {
      settings: {
        defaultCaptainModel: {
          cli: "antigravity",
          modelId: "gemini-4-carbon",
          thinking: "medium",
          context: "200k",
          fast: false,
        },
      },
    });
    expect(store.settings().defaultCaptainModel).toEqual({
      cli: "antigravity",
      modelId: "gemini-4-carbon",
      thinking: "medium",
      context: "200k",
      fast: false,
    });
  } finally {
    store.disposeConnection();
  }
});
