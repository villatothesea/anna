import "../client/registerDemoFixtures";
import { expect, open, test } from "nsh/test";
import { createAnnaStore } from "../client/annaClient";
import type { AnnaClient, DaemonConnectionState } from "../client/types";

const RPC_HOST = { host: { params: {}, handlers: { "anna.rpc": null } } } as const;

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

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

test("Store: switchSessionCli works on ANNA and Worker, guards running state, and syncs chat.cliSwitched", async () => {
  const rpcCalls: Array<{ method: string; params: unknown }> = [];
  let serverListener: ((ev: unknown) => void) | undefined;

  const fakeClient: AnnaClient = {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => ({
      wsUrl: "ws://127.0.0.1:48219/ws",
      httpUrl: "http://127.0.0.1:48219",
      token: "test",
      hasToken: true,
      source: "fallback" as const,
      pid: 4242,
      port: 48219,
      version: "2.0.0",
      seqId: 10,
    }),
    async connect(onStateChange, onServerEvent) {
      serverListener = onServerEvent;
      onStateChange("connected" as DaemonConnectionState);
      return "connected";
    },
    disconnect() {},
    sendRpc(method, params) {
      rpcCalls.push({ method, params });
      return true;
    },
    async callRpc<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
      rpcCalls.push({ method, params });
      if (method === "system.hello") {
        return {
          daemonVersion: "2.0.0",
          pid: 4242,
          port: 48219,
          instanceId: "inst-hot-switch",
          currentSeqId: 10,
          syncMode: "full_snapshot",
          snapshot: {
            systemState: {
              annaCliDriver: "claude",
              annaStatus: "idle",
              annaBotSettings: {
                cli: "claude",
                modelId: "claude-opus-4-6",
                thinking: "high",
                contextWindow: "200k",
                fastMode: false,
              },
              annaLastError: {
                category: "quota_exceeded",
                code: "429",
                message: "Claude 429 quota exceeded",
                at: Date.now(),
                recoverable: true,
              },
              annaLastFailedPrompt: "帮我查一下今天的构建日志",
            },
            settings: {
              annaCliDriver: "claude",
              annaBotSettings: {
                cli: "claude",
                modelId: "claude-opus-4-6",
                thinking: "high",
                contextWindow: "200k",
                fastMode: false,
              },
            },
            cliSupply: [
              {
                id: "claude",
                installed: true,
                ready: true,
                defaultModelId: "claude-opus-4-6",
                models: [{ id: "claude-opus-4-6", label: "Claude Opus 4.6", supports1M: true }],
              },
              {
                id: "antigravity",
                installed: true,
                ready: true,
                defaultModelId: "gemini-3-pro-high",
                models: [{ id: "gemini-3-pro-high", label: "Antigravity High", supports1M: true }],
              },
              {
                id: "codex",
                installed: true,
                ready: true,
                defaultModelId: "gpt-5.3-codex",
                models: [{ id: "gpt-5.3-codex", label: "GPT-5.3 Codex", supports1M: false }],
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
                    cliDriver: "claude",
                    modelId: "claude-sonnet-4-6",
                    thinking: "high",
                    status: "failed",
                    lastErrorCategory: "quota_exceeded",
                    lastErrorMessage: "429 rate limit",
                    lastFailedPrompt: "完成登录页改造",
                  },
                  {
                    id: "sa-run",
                    projectId: "proj-1",
                    code: "BE-RUN",
                    cliDriver: "claude",
                    modelId: "claude-opus-4-6",
                    thinking: "high",
                    status: "running",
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
      if (method === "chat.switchCli") {
        const p = (params ?? {}) as Record<string, unknown>;
        return {
          cliChanged: true,
          pendingHandoff: {
            fromCli: "claude",
            toCli: p.cli,
            toModelId: p.modelId ?? null,
            switchedAt: Date.now(),
            switchedAtSeqId: 11,
            lastFailedPrompt: p.retryLastFailed ? null : "帮我查一下今天的构建日志",
          },
        } as T;
      }
      if (method === "chat.history") return { messages: [], hasMore: false } as T;
      if (method === "cli.list") return { drivers: [] } as T;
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

  // 1. Hydrated ANNA quota error + failed prompt
  expect(store.globalState().lastError?.category).toBe("quota_exceeded");
  expect(store.globalState().lastFailedPrompt).toBe("帮我查一下今天的构建日志");

  // 2. Switch ANNA from Claude -> Antigravity with retryLastFailed=true
  const resAnna = await store.switchSessionCli(
    {
      cli: "antigravity",
      modelId: "gemini-3-pro-high",
      thinking: "high",
      context: "1m",
      fast: false,
    },
    { retryLastFailed: true },
  );
  expect(resAnna.ok).toBe(true);
  const annaRpc = rpcCalls.filter((c) => c.method === "chat.switchCli").slice(-1)[0];
  expect(annaRpc?.params).toEqual({
    channel: "anna",
    cli: "antigravity",
    modelId: "gemini-3-pro-high",
    thinking: "high",
    context: "1m",
    fast: false,
    retryLastFailed: true,
  });
  expect(store.globalState().cliId).toBe("antigravity");
  expect(store.globalState().lastError).toBeNull();

  // 3. Running Worker blocks switchSessionCli cleanly and sets cliSwitchNotice
  store.selectSubAgent("proj-1", "sa-run");
  expect(store.isCurrentSessionRunning()).toBe(true);
  const resBlocked = await store.switchSessionCli({
    cli: "codex",
    modelId: "gpt-5.3-codex",
    thinking: "high",
    context: "200k",
    fast: false,
  });
  expect(resBlocked.ok).toBe(false);
  expect(store.cliSwitchNotice()?.kind).toBe("warn");
  expect(store.activeAgent().cliId).toBe("claude");

  // 4. Failed Worker switches cleanly from Claude -> Codex in-place
  store.selectSubAgent("proj-1", "sa-1");
  expect(store.activeAgent().status).toBe("failed");
  const resWorker = await store.switchSessionCli(
    {
      cli: "codex",
      modelId: "gpt-5.3-codex",
      thinking: "high",
      context: "200k",
      fast: false,
    },
    { retryLastFailed: true, retryPrompt: "完成登录页改造" },
  );
  expect(resWorker.ok).toBe(true);
  const workerRpc = rpcCalls.filter((c) => c.method === "chat.switchCli").slice(-1)[0];
  expect(workerRpc?.params).toEqual({
    channel: "sub_agent",
    subAgentId: "sa-1",
    cli: "codex",
    modelId: "gpt-5.3-codex",
    thinking: "high",
    context: "200k",
    fast: false,
    retryLastFailed: true,
    retryPrompt: "完成登录页改造",
  });
  expect(store.activeAgent().cliId).toBe("codex");
  expect(store.activeAgent().status).toBe("waiting");
  expect(store.activeAgent().lastError).toBeNull();

  // 5. Remote broadcast chat.cliSwitched updates Worker state live
  const emitEvent = serverListener as ((ev: unknown) => void) | undefined;
  emitEvent?.({
    seqId: 22,
    ts: Date.now(),
    type: "chat.cliSwitched",
    projectId: "proj-1",
    subAgentId: "sa-1",
    payload: {
      channel: "sub_agent",
      subAgentId: "sa-1",
      projectId: "proj-1",
      fromCli: "codex",
      toCli: "antigravity",
      toModelId: "gemini-3-pro-high",
      toThinking: "medium",
      cliChanged: true,
      pendingHandoff: null,
      switchedAt: Date.now(),
    },
  });
  expect(store.activeAgent().cliId).toBe("antigravity");
  expect(store.activeAgent().modelId).toBe("gemini-3-pro-high");
  expect(store.activeAgent().thinking).toBe("medium");

  store.disposeConnection();
});

test("UI (headless): Cross-CLI switch renders divider in stream and error banner exposes 「换 CLI 继续」 quick switch", async () => {
  const app = await open("../../App.demo.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    ...RPC_HOST,
  });

  // 1. Open ModelPicker on ANNA global chat (initially claude), switch to Antigravity -> renders divider
  //    Headerless minimalist popover: no title bar / active badge / close button; toggle trigger closes it.
  await app.press("id:composer-model-picker-btn");
  expect(app.layout("id:paseo-model-picker")).not.toBeNull();
  expect(app.layout("id:picker-active-cli-badge")).toBeNull();
  expect(app.layout("id:model-picker-close")).toBeNull();
  expect(app.layout("id:picker-logo-rail")).not.toBeNull();
  expect(app.layout("id:picker-params-footer")).not.toBeNull();
  await app.press("id:picker-provider-antigravity");
  await app.press("id:picker-model-gemini-4-neon");
  await app.press("id:composer-model-picker-btn");
  expect(app.layout("id:paseo-model-picker")).toBeNull();

  const annaSwitch = demoRpcPosts(app, "chat.switchCli").slice(-1)[0];
  expect(annaSwitch?.params.channel).toBe("anna");
  expect(annaSwitch?.params.cli).toBe("antigravity");
  expect(app.texts().some((txt) => txt.includes("下次对话将自动接力前序上下文"))).toBe(true);

  // 2. Inject a Worker failure (quota_exceeded) on sub-agent w-1 -> error recovery bar + 「换 CLI 继续」 appear
  await app.press("id:sidebar-project-standby-toggle-proj-app-core");
  await app.press("id:subagent-w-1");
  await app.host.send("anna.event", {
    seqId: 9001,
    ts: Date.now(),
    type: "subagent.updated",
    projectId: "proj-app-core",
    subAgentId: "w-1",
    payload: {
      subAgent: {
        id: "w-1",
        projectId: "proj-app-core",
        code: "WORKER-1",
        status: "failed",
        cliDriver: "claude",
        modelId: "claude-opus-4.6",
        thinking: "high",
        lastErrorCategory: "quota_exceeded",
        lastErrorMessage: "HTTP 429 usage limit exceeded",
        lastFailedPrompt: "完成按钮样式重构",
      },
    },
  });

  expect(app.layout("id:cli-error-recovery-bar")).not.toBeNull();
  expect(app.layout("id:cli-error-switch-btn")).not.toBeNull();

  // 3. Click 「换 CLI 继续」 -> pick Antigravity -> emits chat.switchCli(sub_agent, retryLastFailed: true)
  await app.press("id:cli-error-switch-btn");
  expect(app.layout("id:cli-quick-switch-popover")).not.toBeNull();
  await app.press("id:cli-quick-switch-go-antigravity");

  const workerSwitch = demoRpcPosts(app, "chat.switchCli").slice(-1)[0];
  expect(workerSwitch?.params.channel).toBe("sub_agent");
  expect(workerSwitch?.params.subAgentId).toBe("w-1");
  expect(workerSwitch?.params.cli).toBe("antigravity");
  expect(workerSwitch?.params.retryLastFailed).toBe(true);
  expect(workerSwitch?.params.retryPrompt).toBe("完成按钮样式重构");
  expect(app.layout("id:cli-error-recovery-bar")).toBeNull();
});

test("Store (C-296): switchSessionCli rolls back ANNA global model & surfaces error notice when daemon rejects disabled CLI", async () => {
  const fakeClient: AnnaClient = {
    wsUrl: "ws://127.0.0.1:48219/ws",
    getRuntimeInfo: () => ({
      wsUrl: "ws://127.0.0.1:48219/ws",
      httpUrl: "http://127.0.0.1:48219",
      token: "test",
      hasToken: true,
      source: "fallback" as const,
      pid: 4242,
      port: 48219,
      version: "2.0.0",
      seqId: 10,
    }),
    async connect(onStateChange) {
      onStateChange("connected" as DaemonConnectionState);
      return "connected";
    },
    disconnect() {},
    sendRpc() {
      return true;
    },
    async callRpc<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
      if (method === "system.hello") {
        return {
          daemonVersion: "2.0.0",
          pid: 4242,
          port: 48219,
          instanceId: "inst-c296",
          currentSeqId: 10,
          syncMode: "full_snapshot",
          snapshot: {
            systemState: {
              annaCliDriver: "antigravity",
              annaStatus: "idle",
              annaBotSettings: {
                cli: "antigravity",
                modelId: "gemini-4-neon",
                thinking: "high",
                contextWindow: "200k",
                fastMode: false,
              },
            },
            settings: {
              annaCliDriver: "antigravity",
              annaBotSettings: {
                cli: "antigravity",
                modelId: "gemini-4-neon",
                thinking: "high",
                contextWindow: "200k",
                fastMode: false,
              },
              providerConfigs: {
                antigravity: { enabled: true },
                grok: { enabled: false },
              },
            },
            cliSupply: [
              {
                id: "antigravity",
                installed: true,
                ready: true,
                defaultModelId: "gemini-4-neon",
                models: [{ id: "gemini-4-neon", label: "Gemini 4 Neon", supports1M: true }],
              },
              {
                id: "grok",
                installed: true,
                ready: true,
                defaultModelId: "grok-code-fast-1",
                models: [{ id: "grok-code-fast-1", label: "Grok Code Fast", supports1M: false }],
              },
            ],
            projects: [],
            recentAnnaMessages: [],
            pendingDecisions: [],
            globalMemory: [],
            botGroups: [],
          },
        } as T;
      }
      if (method === "chat.switchCli") {
        const cli = String((params ?? {}).cli ?? "");
        if (cli === "grok") {
          throw new Error("CLI 'Grok Build' (grok) 已停用（providerConfigs.grok.enabled === false）");
        }
        return { cliChanged: true } as T;
      }
      if (method === "chat.history") return { messages: [], hasMore: false } as T;
      if (method === "cli.list") return { drivers: [] } as T;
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

  expect(store.globalState().cliId).toBe("antigravity");
  expect(store.globalState().modelId).toBe("gemini-4-neon");

  const rejected = await store.switchSessionCli({
    cli: "grok",
    modelId: "grok-4.20",
    thinking: "high",
    context: "200k",
    fast: false,
  });
  expect(rejected.ok).toBe(false);
  expect(rejected.error ?? "").toContain("已停用");
  expect(store.globalState().cliId).toBe("antigravity");
  expect(store.globalState().modelId).toBe("gemini-4-neon");
  expect(store.settings().annaModel.cli).toBe("antigravity");
  expect(store.cliSwitchNotice()?.kind).toBe("error");

  store.disposeConnection();
});
