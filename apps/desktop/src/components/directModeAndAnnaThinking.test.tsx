import "../client/registerDemoFixtures";
import { expect, open, test } from "nsh/test";
import { createAnnaStore } from "../client/annaClient";
import type { AnnaClient, DaemonConnectionState } from "../client/types";

const RPC_HOST = { host: { params: {}, handlers: { "anna.rpc": null } } } as const;
const DIRECT_KEY = "anna.directToWorker";

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

let testSeq = 96000;
async function emitDemoEvent(
  app: Awaited<ReturnType<typeof open>>,
  type: string,
  payload: Record<string, unknown>,
) {
  testSeq += 1;
  await app.host.send("anna.event", {
    seqId: testSeq,
    transient: false,
    ts: Date.now(),
    type,
    payload,
  });
}

function demoRpcPosts(
  app: Awaited<ReturnType<typeof open>>,
  method: string,
): Array<{ method: string; params: Record<string, unknown> }> {
  return app.host
    .posts()
    .filter((p) => p.name === "anna.rpc")
    .map((p) => p.data as { method: string; params: Record<string, unknown> })
    .filter((d) => d.method === method);
}

function withMockLocalStorage(
  initial: Record<string, string> | null,
  fn: (backing: Map<string, string>) => void | Promise<void>,
): Promise<void> {
  const g = globalThis as unknown as {
    localStorage?: {
      getItem: (k: string) => string | null;
      setItem: (k: string, v: string) => void;
      removeItem: (k: string) => void;
    };
  };
  const hadOwn = Object.prototype.hasOwnProperty.call(g, "localStorage");
  const prev = g.localStorage;
  const backing = new Map<string, string>(initial ? Object.entries(initial) : []);

  if (initial === null) {
    delete g.localStorage;
  } else {
    g.localStorage = {
      getItem: (k: string) => (backing.has(k) ? backing.get(k)! : null),
      setItem: (k: string, v: string) => {
        backing.set(k, String(v));
      },
      removeItem: (k: string) => {
        backing.delete(k);
      },
    };
  }

  return Promise.resolve()
    .then(() => fn(backing))
    .finally(() => {
      if (hadOwn) {
        g.localStorage = prev;
      } else {
        delete g.localStorage;
      }
    });
}

test("Store: directToWorker persists in localStorage across conversation switches & store reload, and handles missing localStorage safely", async () => {
  // 1. SSR / unit test environment without localStorage must work safely without throwing
  await withMockLocalStorage(null, () => {
    const store = createAnnaStore({ demoMode: true });
    expect(store.directToWorker()).toBe(false);
    store.setDirectToWorker(true);
    expect(store.directToWorker()).toBe(true);
    store.selectGlobalAnna();
    store.selectSubAgent("proj-app-core", "w-1");
    expect(store.directToWorker()).toBe(true);
    store.setDirectToWorker(false);
    expect(store.directToWorker()).toBe(false);
  });

  // 2. With localStorage: persists across sub-agent switches, ANNA switches, and store re-creation (simulated reload)
  await withMockLocalStorage({}, (backing) => {
    const store1 = createAnnaStore({ demoMode: true });
    expect(store1.directToWorker()).toBe(false);

    store1.setDirectToWorker(true);
    expect(store1.directToWorker()).toBe(true);
    expect(backing.get(DIRECT_KEY)).toBe("true");

    // Switching conversations & tabs never resets directToWorker
    store1.selectSubAgent("proj-app-core", "w-1");
    store1.selectSubAgent("proj-app-core", "w-2");
    store1.selectGlobalAnna();
    store1.toggleSettingsPane();
    store1.selectSubAgent("proj-app-core", "w-1");
    expect(store1.directToWorker()).toBe(true);

    // Simulated page reload (fresh store instance) hydrates "true" immediately from localStorage
    const store2 = createAnnaStore({ demoMode: true });
    expect(store2.directToWorker()).toBe(true);

    // Explicit switch back to routed persists "false" and fresh store hydrates false
    store2.setDirectToWorker(false);
    expect(store2.directToWorker()).toBe(false);
    expect(backing.get(DIRECT_KEY)).toBe("false");

    const store3 = createAnnaStore({ demoMode: true });
    expect(store3.directToWorker()).toBe(false);
  });
});

test("Store: ANNA thinking='medium' + contextWindow + fastMode hydrate from snapshot, sync via settings.updated, and survive page switches", async () => {
  let serverListener: ((ev: unknown) => void) | undefined;
  const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];

  const fakeClient: AnnaClient = {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => null,
    async connect(onStateChange, onServerEvent) {
      serverListener = onServerEvent;
      onStateChange("connected" as DaemonConnectionState);
      return "connected";
    },
    disconnect() {},
    sendRpc(method, params) {
      rpcCalls.push({ method, params: (params ?? {}) as Record<string, unknown> });
      return true;
    },
    async callRpc<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
      rpcCalls.push({ method, params: (params ?? {}) as Record<string, unknown> });
      if (method === "system.hello") {
        return {
          daemonVersion: "2.0.0",
          pid: 4242,
          port: 48219,
          instanceId: "inst-anna-thinking",
          currentSeqId: 10,
          syncMode: "full_snapshot",
          snapshot: {
            systemState: {
              annaCliDriver: "antigravity",
              annaBotSettings: {
                cli: "antigravity",
                modelId: "gemini-4-neon",
                thinking: "medium",
                contextWindow: "1m",
                fastMode: true,
                systemPrompt: "ANNA prompt",
              },
              globalMemoryVersion: 3,
            },
            settings: {
              annaCliDriver: "antigravity",
              annaBotSettings: {
                cli: "antigravity",
                modelId: "gemini-4-neon",
                thinking: "medium",
                contextWindow: "1m",
                fastMode: true,
              },
            },
            cliSupply: [
              {
                id: "antigravity",
                installed: true,
                ready: true,
                defaultModelId: "gemini-4-neon",
                models: [
                  { id: "gemini-4-neon", label: "Gemini 4 Neon", supports1M: true },
                  { id: "gemini-4-carbon", label: "Gemini 4 Carbon", supports1M: true },
                ],
              },
              {
                id: "claude",
                installed: true,
                ready: true,
                defaultModelId: "claude-opus-4-6",
                models: [
                  { id: "claude-opus-4-6", label: "Claude Opus 4.6", supports1M: true },
                ],
              },
            ],
            projects: [
              {
                id: "proj-1",
                name: "Alpha",
                status: "active",
                orchestratorCli: "claude",
                subAgents: [
                  {
                    id: "sa-1",
                    projectId: "proj-1",
                    code: "FE-1",
                    role: "WORKER",
                    cliDriver: "claude",
                    modelId: "claude-opus-4-6",
                    thinking: "high",
                    status: "waiting",
                  },
                ],
              },
            ],
            recentAnnaMessages: [],
            pendingDecisions: [],
            globalMemory: [],
            botGroups: [],
          },
        } as T;
      }
      if (method === "chat.history") {
        return { messages: [], hasMore: false } as T;
      }
      if (method === "cli.list") {
        return { drivers: [] } as T;
      }
      return {} as T;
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

  const store = createAnnaStore({ demoMode: false, client: fakeClient });
  store.connectDaemon();
  await tick(30);

  // 1. Initial snapshot hydration MUST populate globalState, settings().annaModel, and activeModelSelection
  expect(store.globalState().cliId).toBe("antigravity");
  expect(store.globalState().modelId).toBe("gemini-4-neon");
  expect(store.globalState().thinking).toBe("medium");
  expect(store.globalState().context).toBe("1m");
  expect(store.globalState().fast).toBe(true);
  expect(store.settings().annaModel).toEqual({
    cli: "antigravity",
    modelId: "gemini-4-neon",
    thinking: "medium",
    context: "1m",
    fast: true,
  });
  expect(store.activeModelSelection()).toEqual({
    cli: "antigravity",
    modelId: "gemini-4-neon",
    thinking: "medium",
    context: "1m",
    fast: true,
  });

  // 2. Switching away to sub-agent / settings / memory and back to ANNA preserves thinking="medium"
  store.selectSubAgent("proj-1", "sa-1");
  expect(store.activeModelSelection().thinking).toBe("high");
  store.toggleSettingsPane();
  store.centerTab.set("memory");
  store.selectGlobalAnna();
  expect(store.activeModelSelection()).toEqual({
    cli: "antigravity",
    modelId: "gemini-4-neon",
    thinking: "medium",
    context: "1m",
    fast: true,
  });

  // 3. Switching via applyQuickModelToCurrentTarget sends chat.switchCli(channel: "anna")
  store.applyQuickModelToCurrentTarget({
    cli: "claude",
    modelId: "claude-opus-4-6",
    thinking: "low",
    context: "200k",
    fast: false,
  });
  const switchCliCall = rpcCalls.filter((c) => c.method === "chat.switchCli").slice(-1)[0];
  expect(switchCliCall?.params).toEqual({
    channel: "anna",
    cli: "claude",
    modelId: "claude-opus-4-6",
    thinking: "low",
    context: "200k",
    fast: false,
  });

  // 4. Server broadcast `settings.updated` with contextWindow/fastMode updates both globalState and settings().annaModel
  serverListener?.({
    seqId: 11,
    ts: Date.now(),
    type: "settings.updated",
    payload: {
      settings: {
        annaCliDriver: "claude",
        annaBotSettings: {
          cli: "claude",
          modelId: "claude-opus-4-6",
          thinking: "medium",
          contextWindow: "1m",
          fastMode: true,
        },
      },
    },
  });
  expect(store.globalState().thinking).toBe("medium");
  expect(store.globalState().context).toBe("1m");
  expect(store.globalState().fast).toBe(true);
  expect(store.settings().annaModel).toEqual({
    cli: "claude",
    modelId: "claude-opus-4-6",
    thinking: "medium",
    context: "1m",
    fast: true,
  });

  // 5. `settings.updated` also supports context/fast field aliases cleanly
  serverListener?.({
    seqId: 12,
    ts: Date.now(),
    type: "settings.updated",
    payload: {
      settings: {
        annaBotSettings: {
          thinking: "medium",
          context: "200k",
          fast: false,
        },
      },
    },
  });
  expect(store.globalState().thinking).toBe("medium");
  expect(store.globalState().context).toBe("200k");
  expect(store.globalState().fast).toBe(false);
  expect(store.settings().annaModel.context).toBe("200k");
  expect(store.settings().annaModel.fast).toBe(false);

  store.disposeConnection();
});

test("UI: Direct-to-Worker send mode survives tab unmount/remount, Settings toggle, and switching sub-agents", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // Enter sub-agent w-1 and switch to Direct mode
  await app.press("id:sidebar-project-standby-toggle-proj-app-core");
  await app.press("id:subagent-w-1");
  await app.press("id:chat-send-mode-btn");
  await app.press("id:send-mode-direct");
  expect(app.accessibility("id:chat-send-mode-btn")?.selected).toBe(true);
  expect(app.layout("id:chat-send-direct-tag")).not.toBeNull();

  // Switch center tab to Memory (unmounts ChatView) and back to Chat (remounts ChatView)
  await app.press("id:stage-tab-memory");
  await app.press("id:stage-tab-chat");
  expect(app.accessibility("id:chat-send-mode-btn")?.selected).toBe(true);
  expect(app.layout("id:chat-send-direct-tag")).not.toBeNull();

  // Open Settings pane and close it -> Direct mode still persisted
  await app.press("id:topbar-settings-btn");
  await app.press("id:topbar-settings-btn");
  expect(app.accessibility("id:chat-send-mode-btn")?.selected).toBe(true);

  // Switch to another sub-agent (d-1), then to ANNA, then back to w-1 -> Direct mode stays ON
  await app.press("id:subagent-d-1");
  expect(app.accessibility("id:chat-send-mode-btn")?.selected).toBe(true);
  await app.press("id:bot-global-anna");
  await app.press("id:subagent-w-1");
  expect(app.accessibility("id:chat-send-mode-btn")?.selected).toBe(true);

  // Sending dispatches directly to channel: "sub_agent"
  await app.type("id:chat-composer-input", "切页后直发校验");
  await app.submit("id:chat-composer-input");
  const sentDirect = demoRpcPosts(app, "chat.send").slice(-1)[0];
  expect(sentDirect?.params.channel).toBe("sub_agent");
  expect(sentDirect?.params.subAgentId).toBe("w-1");

  // Explicitly switching back to Routed restores channel: "anna"
  await app.press("id:chat-send-mode-btn");
  await app.press("id:send-mode-captain");
  expect(app.accessibility("id:chat-send-mode-btn")?.selected).toBe(false);
  expect(app.layout("id:chat-send-direct-tag")).toBeNull();
});

test("UI: ANNA thinking='medium' stays synced in composer after tab/page switches, snapshot hydration, and settings.updated", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // 1. Open ModelPicker on ANNA global chat and select Med (thinking="medium")
  await app.press("id:composer-model-picker-btn");
  await app.press("id:picker-think-medium");
  await app.press("id:composer-model-picker-btn");

  const rpc = demoRpcPosts(app, "chat.switchCli").slice(-1)[0];
  expect(rpc?.params.channel).toBe("anna");
  expect(rpc?.params.thinking).toBe("medium");
  expect(app.texts()).toContain("MED 1M");

  // 2. Switch to Memory tab, Settings pane, Sub-Agent, and back to ANNA -> still MED
  await app.press("id:stage-tab-memory");
  await app.press("id:topbar-settings-btn");
  await app.press("id:sidebar-project-standby-toggle-proj-app-core");
  await app.press("id:subagent-w-1");
  await app.press("id:bot-global-anna");
  expect(app.texts()).toContain("MED 1M");

  // 3. Snapshot hydration carrying annaBotSettings.thinking="medium" + contextWindow="200k" + fastMode=true updates UI
  await app.host.send("anna.snapshot", {
    systemState: {
      annaCliDriver: "claude",
      annaBotSettings: {
        cli: "claude",
        modelId: "claude-opus-4.6",
        thinking: "medium",
        contextWindow: "200k",
        fastMode: true,
      },
    },
  });
  expect(app.texts()).toContain("MED 200K FAST");

  // 4. Live settings.updated broadcast updates thinking/context/fast in UI
  await emitDemoEvent(app, "settings.updated", {
    settings: {
      annaCliDriver: "claude",
      annaBotSettings: {
        cli: "claude",
        modelId: "claude-opus-4.6",
        thinking: "medium",
        contextWindow: "1m",
        fastMode: false,
      },
    },
  });
  expect(app.texts()).toContain("MED 1M");
  expect(app.texts()).not.toContain("MED 200K FAST");
});
