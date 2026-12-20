/**
 * Right-pane plugin agent channel, app side (Host 2.0). Implements the plugin host's
 * `PluginAgentBackend` over the main window's single daemon connection (`plugin.agent.*` RPC +
 * broadcast-only `plugin.agent.delta|message|turn` events) — a detached plugin window reuses it, it
 * never opens a second connection. Demo / `nsh test` mode runs an in-memory mock agent that echoes
 * and answers with a sample ```mathlab-actions``` block so the plugin action loop is testable headless.
 */
import { computed } from "nsh";
import {
  buildPluginAgentTurnPrompt,
  PLUGIN_AGENT_ORCHESTRATOR_ID,
  sortPluginProvidersAlpha,
  type PluginAgentCreateSpec,
  type PluginAgentInfo,
  type PluginAgentMessage,
  type PluginAgentRef,
  type PluginAgentSessionInfo,
  type PluginProviderCatalogSnapshot,
  type PluginProviderInfo,
  type PluginProviderModelInfo,
} from "../../../../packages/shared/src/plugin-protocol";
import type { PluginAgentBackend, PluginAgentBackendEvent } from "../plugins/host/agents";
import type { CliProviderConfig } from "./types";

export interface PluginProviderCatalogSource {
  getProviderCatalog(): PluginProviderCatalogSnapshot;
  subscribeProviders(listener: (snapshot: PluginProviderCatalogSnapshot) => void): () => void;
  notifyIfChanged(): void;
}

function buildProviderCatalogCore(
  providers: readonly CliProviderConfig[],
  favoriteModels: readonly string[],
): { enabledProviders: PluginProviderInfo[]; models: PluginProviderModelInfo[]; signature: string } {
  const favSet = new Set(favoriteModels);
  const enabledSorted = sortPluginProvidersAlpha(
    providers.filter((p) => p.enabled && p.healthy),
  );
  const enabledProviders: PluginProviderInfo[] = [];
  const models: PluginProviderModelInfo[] = [];
  const sigParts: string[] = [];

  for (const p of enabledSorted) {
    const providerModels: PluginProviderModelInfo[] = [];
    for (const m of p.models) {
      if (m.visibleInPicker === false) continue;
      const favorite = favSet.has(`${p.id}:${m.id}`);
      const info: PluginProviderModelInfo = {
        id: m.id,
        label: m.label,
        providerId: p.id,
        ...(m.badge ? { badge: m.badge } : {}),
        ...(m.thinkingLevels ? { thinkingLevels: [...m.thinkingLevels] } : {}),
        ...(m.supports1M !== undefined ? { supports1M: m.supports1M } : {}),
        ...(m.contextWindowTokens !== undefined ? { contextWindowTokens: m.contextWindowTokens } : {}),
        visibleInPicker: true,
        favorite,
      };
      providerModels.push(info);
      models.push(info);
    }
    enabledProviders.push({
      id: p.id,
      name: p.name,
      tier: p.tier,
      ...(p.version ? { version: p.version } : {}),
      ...(p.protocol ? { protocol: p.protocol } : {}),
      enabled: p.enabled,
      healthy: p.healthy,
      defaultModelId: p.defaultModelId,
      defaultThinking: p.defaultThinking,
      defaultContext: p.defaultContext,
      defaultFast: p.defaultFast,
      models: providerModels,
    });
    sigParts.push(
      `${p.id}|${p.name}|${p.version ?? ""}|${p.defaultModelId}|${p.defaultThinking}|${p.defaultContext}|${p.defaultFast ? 1 : 0}|` +
        providerModels.map((m) => `${m.id}:${m.label}:${m.badge ?? ""}:${m.favorite ? 1 : 0}`).join(","),
    );
  }
  return { enabledProviders, models, signature: sigParts.join(";;") };
}

/**
 * Reactive, single-source-of-truth provider catalog synced with ANNA「设置 → 服务商」.
 * Guarantees A–Z display-name ordering (`sortOrder: "alpha-asc"`) and ignores unrelated settings mutations.
 */
export function createPluginProviderCatalogSource(deps: {
  providers: () => readonly CliProviderConfig[];
  favoriteModels: () => readonly string[];
}): PluginProviderCatalogSource {
  const listeners = new Set<(snapshot: PluginProviderCatalogSnapshot) => void>();
  let lastSig: string | null = null;
  let lastRev = 0;
  let lastNotifiedRev = -1;

  const catalog = computed<PluginProviderCatalogSnapshot>((prev) => {
    const core = buildProviderCatalogCore(deps.providers(), deps.favoriteModels());
    if (prev && lastSig === core.signature) return prev;
    lastSig = core.signature;
    lastRev = prev ? prev.revision + 1 : 1;
    return {
      sortOrder: "alpha-asc",
      enabledProviders: core.enabledProviders,
      models: core.models,
      revision: lastRev,
    };
  });

  // Prime initial signature without notifying
  lastNotifiedRev = catalog().revision;

  return {
    getProviderCatalog: () => catalog(),
    subscribeProviders(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    notifyIfChanged() {
      const snap = catalog();
      if (snap.revision === lastNotifiedRev) return;
      lastNotifiedRev = snap.revision;
      for (const l of [...listeners]) {
        try {
          l(snap);
        } catch (err) {
          console.warn("[plugin-agents] provider catalog listener threw", err);
        }
      }
    },
  };
}

export interface PluginAgentBridge extends PluginAgentBackend {
  /** Feeds a daemon `anna.event` (returns `true` when it was a `plugin.agent.*` event). */
  ingestServerEvent(type: string, payload: unknown): boolean;
}

type Listener = (event: PluginAgentBackendEvent) => void;

function makeListeners() {
  const bySession = new Map<string, Set<Listener>>();
  return {
    subscribe(sessionId: string, l: Listener): () => void {
      let set = bySession.get(sessionId);
      if (!set) {
        set = new Set();
        bySession.set(sessionId, set);
      }
      set.add(l);
      return () => {
        set!.delete(l);
        if (set!.size === 0) bySession.delete(sessionId);
      };
    },
    emit(sessionId: string, ev: PluginAgentBackendEvent): void {
      for (const l of [...(bySession.get(sessionId) ?? [])]) {
        try {
          l(ev);
        } catch (err) {
          console.warn("[plugin-agents] listener threw", err);
        }
      }
    },
  };
}

/** Daemon-backed bridge. */
export function createDaemonPluginAgentBridge(deps: {
  callRpc: <T>(method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<T>;
  connected: () => boolean;
  providerCatalog?: Pick<PluginProviderCatalogSource, "getProviderCatalog" | "subscribeProviders">;
}): PluginAgentBridge {
  const listeners = makeListeners();
  return {
    available: deps.connected,
    list: (pluginId) => deps.callRpc<{ agents: PluginAgentInfo[]; canCreate: boolean }>("plugin.agent.list", { pluginId }),
    create: async (pluginId, spec) =>
      (
        await deps.callRpc<{ agent: PluginAgentInfo }>("plugin.agent.create", {
          pluginId,
          name: spec.name,
          ...(spec.role ? { role: spec.role } : {}),
          ...(spec.instructions ? { instructions: spec.instructions } : {}),
        })
      ).agent,
    open: (input) => deps.callRpc("plugin.agent.session.open", { ...input }, 15_000),
    send: (input) =>
      deps.callRpc("plugin.agent.session.send", {
        sessionId: input.sessionId,
        text: input.text,
        ...(input.context ? { context: input.context } : {}),
        ...(input.refs && input.refs.length > 0 ? { refs: input.refs } : {}),
      }),
    history: (sessionId) => deps.callRpc("plugin.agent.session.history", { sessionId }),
    abort: async (sessionId) => {
      await deps.callRpc("plugin.agent.session.abort", { sessionId });
    },
    subscribe: listeners.subscribe,
    getProviderCatalog: deps.providerCatalog?.getProviderCatalog,
    subscribeProviders: deps.providerCatalog?.subscribeProviders,
    ingestServerEvent(type, payload) {
      if (!type.startsWith("plugin.agent.")) return false;
      const p = (payload ?? {}) as Record<string, unknown>;
      const sessionId = typeof p.sessionId === "string" ? p.sessionId : "";
      const turnId = typeof p.turnId === "string" ? p.turnId : "";
      if (!sessionId) return true;
      if (type === "plugin.agent.delta" && typeof p.textDelta === "string" && typeof p.messageId === "string") {
        listeners.emit(sessionId, { type: "delta", turnId, messageId: p.messageId, textDelta: p.textDelta });
      } else if (type === "plugin.agent.message" && p.message && typeof p.message === "object") {
        listeners.emit(sessionId, { type: "message", turnId, message: p.message as PluginAgentMessage });
      } else if (type === "plugin.agent.turn" && typeof p.state === "string") {
        listeners.emit(sessionId, {
          type: "turn",
          turnId,
          state: p.state as "running" | "done" | "error" | "aborted",
          ...(typeof p.error === "string" ? { error: p.error } : {}),
        });
      }
      return true;
    },
  };
}

/** Sample reply of the demo mock agent (exported for tests). */
export function demoPluginAgentReply(text: string, refs: readonly PluginAgentRef[] | undefined): string {
  const refNote = refs && refs.length > 0 ? `（已收到引用：${refs.map((r) => r.label).join("、")}）` : "";
  return [
    `演示 Agent 收到：「${text}」${refNote}`,
    "示例：在画布上添加正弦函数，并开启网格吸附。",
    "```mathlab-actions",
    JSON.stringify([
      { kind: "addFormula", formula: "y = sin(x)" },
      { kind: "setBoard", type: "grid", snap: true },
    ]),
    "```",
  ].join("\n");
}

const DEFAULT_DEMO_PROVIDER_CATALOG: PluginProviderCatalogSnapshot = {
  sortOrder: "alpha-asc",
  revision: 1,
  enabledProviders: [
    {
      id: "claude",
      name: "Claude Code",
      tier: "primary",
      protocol: "stream-json",
      enabled: true,
      healthy: true,
      defaultModelId: "claude-sonnet-4-6",
      defaultThinking: "medium",
      defaultContext: "200k",
      defaultFast: false,
      models: [
        {
          id: "claude-sonnet-4-6",
          label: "Claude Sonnet 4.6",
          providerId: "claude",
          visibleInPicker: true,
          favorite: false,
        },
      ],
    },
  ],
  models: [
    {
      id: "claude-sonnet-4-6",
      label: "Claude Sonnet 4.6",
      providerId: "claude",
      visibleInPicker: true,
      favorite: false,
    },
  ],
};

/** In-memory mock for demo mode / headless UI tests (no daemon). */
export function createDemoPluginAgentBridge(options?: {
  replyDelayMs?: number;
  providerCatalog?: Pick<PluginProviderCatalogSource, "getProviderCatalog" | "subscribeProviders">;
}): PluginAgentBridge {
  const delay = options?.replyDelayMs ?? 20;
  const listeners = makeListeners();
  const agents: PluginAgentInfo[] = [
    { id: PLUGIN_AGENT_ORCHESTRATOR_ID, name: "ANNA 总控", kind: "orchestrator", role: "全局总控（插件内隔离会话）", cliDriver: "claude", available: true },
    { id: "demo.echo", name: "演示 Agent", kind: "worker", role: "回显 + 示例画布操作", projectName: "Demo", cliDriver: "claude", available: true },
  ];
  const sessions = new Map<string, { info: PluginAgentSessionInfo; messages: PluginAgentMessage[]; running: boolean }>();
  let seq = 0;
  const nextId = (p: string) => `${p}_demo_${++seq}`;

  return {
    available: () => true,
    list: async (pluginId) => ({ agents: agents.filter((a) => !a.createdByPlugin || a.createdByPlugin === pluginId), canCreate: true }),
    create: async (pluginId, spec: PluginAgentCreateSpec) => {
      const existing = agents.find((a) => a.createdByPlugin === pluginId && a.name === spec.name.trim());
      if (existing) return existing;
      const agent: PluginAgentInfo = {
        id: nextId("pa"),
        name: spec.name.trim(),
        kind: "assistant",
        ...(spec.role ? { role: spec.role } : {}),
        cliDriver: "claude",
        available: true,
        createdByPlugin: pluginId,
      };
      agents.push(agent);
      return agent;
    },
    open: async ({ pluginId, agentId, scopeKey, title }) => {
      if (!agents.some((a) => a.id === agentId)) throw new Error(`Agent not found: ${agentId}`);
      const key = `${pluginId}|${agentId}|${scopeKey}`;
      let s = sessions.get(key);
      if (!s) {
        const now = Date.now();
        s = { info: { id: key, pluginId, agentId, scopeKey, ...(title ? { title } : {}), createdAt: now, updatedAt: now }, messages: [], running: false };
        sessions.set(key, s);
      }
      return { session: s.info, messages: s.messages.slice() };
    },
    send: async ({ sessionId, text, context, refs }) => {
      const s = sessions.get(sessionId);
      if (!s) throw new Error(`Plugin agent session not found: ${sessionId}`);
      if (s.running) throw new Error("A reply is still running in this plugin session.");
      // Built exactly like the daemon would (keeps the mock honest about what an agent sees).
      void buildPluginAgentTurnPrompt({ text, context, refs });
      const message: PluginAgentMessage = { id: nextId("pam"), role: "user", text, at: Date.now(), ...(refs && refs.length > 0 ? { refs: [...refs] } : {}) };
      s.messages.push(message);
      s.running = true;
      const turnId = nextId("pturn");
      const replyId = nextId("pam");
      const reply = demoPluginAgentReply(text, refs);
      const mid = Math.ceil(reply.length / 2);
      setTimeout(() => {
        listeners.emit(sessionId, { type: "turn", turnId, state: "running" });
        listeners.emit(sessionId, { type: "delta", turnId, messageId: replyId, textDelta: reply.slice(0, mid) });
        setTimeout(() => {
          listeners.emit(sessionId, { type: "delta", turnId, messageId: replyId, textDelta: reply.slice(mid) });
          const final: PluginAgentMessage = { id: replyId, role: "assistant", text: reply, at: Date.now() };
          s.messages.push(final);
          s.running = false;
          listeners.emit(sessionId, { type: "message", turnId, message: final });
          listeners.emit(sessionId, { type: "turn", turnId, state: "done" });
        }, delay);
      }, delay);
      return { message, turnId };
    },
    history: async (sessionId) => {
      const s = sessions.get(sessionId);
      return { messages: s ? s.messages.slice() : [], running: Boolean(s?.running) };
    },
    abort: async () => {},
    subscribe: listeners.subscribe,
    getProviderCatalog: options?.providerCatalog?.getProviderCatalog ?? (() => DEFAULT_DEMO_PROVIDER_CATALOG),
    subscribeProviders: options?.providerCatalog?.subscribeProviders ?? (() => () => {}),
    ingestServerEvent: (type) => type.startsWith("plugin.agent."),
  };
}
