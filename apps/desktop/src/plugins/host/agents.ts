/**
 * Host 2.0 · plugin agent channel. Turns the app's `PluginAgentBackend` (daemon RPC `plugin.agent.*`,
 * or the demo mock) into the per-instance `host.agents` API: agent listing / assistant creation and
 * ISOLATED sessions keyed by `scopeKey` whose messages stream in place (`streaming: true` while a reply
 * grows, same `id`). Sessions never touch the ANNA global conversation (see plugin-agent-service.ts).
 */
import { signal } from "nsh";
import type {
  PluginAgentCreateSpec,
  PluginAgentInfo,
  PluginAgentMessage,
  PluginAgentRef,
  PluginAgentSessionInfo,
  PluginJsonValue,
  PluginProviderCatalogSnapshot,
} from "../../../../../packages/shared/src/plugin-protocol";
import { PluginHostError, type AnnaPluginAgentSession, type AnnaPluginAgentsApi, type Unsubscribe } from "../sdk/types";

/** Live session events the backend forwards (from `plugin.agent.delta|message|turn`). */
export type PluginAgentBackendEvent =
  | { type: "delta"; turnId: string; messageId: string; textDelta: string }
  | { type: "message"; turnId: string; message: PluginAgentMessage }
  | { type: "turn"; turnId: string; state: "running" | "done" | "error" | "aborted"; error?: string };

/** What the app provides (implemented by `client/pluginAgentBridge.ts`). */
export interface PluginAgentBackend {
  /** `false` while the daemon is unreachable (sessions can still be opened later). */
  available(): boolean;
  list(pluginId: string): Promise<{ agents: PluginAgentInfo[]; canCreate: boolean }>;
  create?(pluginId: string, spec: PluginAgentCreateSpec): Promise<PluginAgentInfo>;
  open(input: { pluginId: string; agentId: string; scopeKey: string; title?: string }): Promise<{ session: PluginAgentSessionInfo; messages: PluginAgentMessage[] }>;
  send(input: { sessionId: string; text: string; context?: string; refs?: PluginAgentRef[] }): Promise<{ message: PluginAgentMessage; turnId: string }>;
  history(sessionId: string): Promise<{ messages: PluginAgentMessage[]; running: boolean }>;
  abort(sessionId: string): Promise<void>;
  subscribe(sessionId: string, listener: (event: PluginAgentBackendEvent) => void): Unsubscribe;
  /** Live-synced enabled CLI provider catalog in A–Z order (reactive when read inside nsh). */
  getProviderCatalog?(): PluginProviderCatalogSnapshot;
  /** Subscribes to changes in enabled CLI providers / model visibility / favorites. */
  subscribeProviders?(listener: (snapshot: PluginProviderCatalogSnapshot) => void): Unsubscribe;
}

const EMPTY_PROVIDER_CATALOG: PluginProviderCatalogSnapshot = {
  sortOrder: "alpha-asc",
  enabledProviders: [],
  models: [],
  revision: 0,
};

function contextToText(context: PluginJsonValue | undefined): string | undefined {
  if (context === undefined || context === null) return undefined;
  if (typeof context === "string") return context;
  try {
    return JSON.stringify(context, null, 1);
  } catch {
    return undefined;
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** One live session object (exported for tests). */
export function createAgentSession(
  backend: PluginAgentBackend,
  info: PluginAgentSessionInfo,
  initial: PluginAgentMessage[],
  onClose?: () => void,
): AnnaPluginAgentSession {
  const messages = signal<PluginAgentMessage[]>(initial.map((m) => ({ ...m })));
  const busy = signal(false);
  const listeners = new Set<(m: PluginAgentMessage) => void>();
  let closed = false;

  const notify = (m: PluginAgentMessage) => {
    for (const l of [...listeners]) {
      try {
        l(m);
      } catch (err) {
        console.warn("[plugin-agents] onMessage listener threw", err);
      }
    }
  };
  const upsert = (m: PluginAgentMessage) => {
    messages.update((list) => {
      const i = list.findIndex((x) => x.id === m.id);
      if (i < 0) {
        // Keep chronological order even if a reply event overtakes the `send` RPC result.
        let at = list.length;
        while (at > 0 && list[at - 1]!.at > m.at) at--;
        return [...list.slice(0, at), m, ...list.slice(at)];
      }
      const next = list.slice();
      next[i] = m;
      return next;
    });
    notify(m);
  };

  const off = backend.subscribe(info.id, (ev) => {
    if (closed) return;
    if (ev.type === "delta") {
      const cur = messages().find((x) => x.id === ev.messageId);
      upsert(cur ? { ...cur, text: cur.text + ev.textDelta, streaming: true } : { id: ev.messageId, role: "assistant", text: ev.textDelta, streaming: true, at: Date.now() });
    } else if (ev.type === "message") {
      upsert({ ...ev.message, streaming: false });
    } else {
      busy.set(ev.state === "running");
      if (ev.state !== "running") {
        // Settle any message left streaming (e.g. aborted without a final message).
        for (const m of messages()) if (m.streaming) upsert({ ...m, streaming: false });
      }
    }
  });

  const session: AnnaPluginAgentSession = {
    id: info.id,
    agentId: info.agentId,
    scopeKey: info.scopeKey,
    busy,
    history: () => messages(),
    send: async (text, opts) => {
      if (closed) throw new PluginHostError("ERR_UNAVAILABLE", "agent session is closed");
      const trimmed = text.trim();
      if (!trimmed) throw new PluginHostError("ERR_INVALID", "message text is empty");
      busy.set(true);
      try {
        const res = await backend.send({ sessionId: info.id, text: trimmed, context: contextToText(opts?.context), refs: opts?.refs });
        upsert(res.message);
      } catch (err) {
        busy.set(false);
        if (err instanceof PluginHostError) throw err;
        throw new PluginHostError("ERR_IO", errorMessage(err));
      }
    },
    abort: async () => {
      if (!closed) await backend.abort(info.id).catch(() => {});
    },
    refresh: async () => {
      if (closed) return;
      const res = await backend.history(info.id);
      messages.set(res.messages.map((m) => ({ ...m })));
      busy.set(res.running);
    },
    onMessage: (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    close: () => {
      if (closed) return;
      closed = true;
      listeners.clear();
      off();
      onClose?.();
    },
  };
  return session;
}

/** Builds `host.agents` for one live instance. */
export function createAgentsApi(opts: {
  pluginId: string;
  backend: () => PluginAgentBackend | null;
  need: () => void;
  track: (session: { close(): void }) => () => void;
  trackCleanup?: (off: Unsubscribe) => void;
}): AnnaPluginAgentsApi {
  const backendOrThrow = (): PluginAgentBackend => {
    opts.need();
    const b = opts.backend();
    if (!b) throw new PluginHostError("ERR_UNAVAILABLE", "this host provides no agent channel");
    return b;
  };
  const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof PluginHostError) throw err;
      throw new PluginHostError("ERR_IO", errorMessage(err));
    }
  };
  const readCatalog = (): PluginProviderCatalogSnapshot => {
    const snap = opts.backend()?.getProviderCatalog?.();
    if (!snap) {
      return { ...EMPTY_PROVIDER_CATALOG, enabledProviders: [], models: [] };
    }
    return {
      sortOrder: snap.sortOrder,
      revision: snap.revision,
      enabledProviders: snap.enabledProviders.map((p) => ({
        ...p,
        models: p.models.map((m) => ({ ...m })),
      })),
      models: snap.models.map((m) => ({ ...m })),
    };
  };
  return {
    available: () => {
      try {
        opts.need();
      } catch {
        return false;
      }
      const b = opts.backend();
      return Boolean(b && b.available());
    },
    canCreate: () => Boolean(opts.backend()?.create),
    list: () => wrap(async () => (await backendOrThrow().list(opts.pluginId)).agents),
    create: (spec) =>
      wrap(async () => {
        const b = backendOrThrow();
        if (!b.create) throw new PluginHostError("ERR_UNAVAILABLE", "this host cannot create agents");
        const name = spec?.name?.trim();
        if (!name) throw new PluginHostError("ERR_INVALID", "agent name is required");
        return b.create(opts.pluginId, { ...spec, name });
      }),
    openSession: (o) =>
      wrap(async () => {
        const b = backendOrThrow();
        if (!o?.agentId || !o.scopeKey?.trim()) throw new PluginHostError("ERR_INVALID", "openSession needs agentId and scopeKey");
        const res = await b.open({ pluginId: opts.pluginId, agentId: o.agentId, scopeKey: o.scopeKey.trim(), title: o.title });
        let untrack: () => void = () => {};
        const session = createAgentSession(b, res.session, res.messages, () => untrack());
        untrack = opts.track(session);
        return session;
      }),
    getEnabledProviders: () => readCatalog().enabledProviders,
    listModels: (providerId) => {
      const models = readCatalog().models;
      if (!providerId) return models;
      const target = providerId.trim();
      return models.filter((m) => m.providerId === target);
    },
    getProviderCatalog: readCatalog,
    onProvidersChange: (listener) => {
      const b = opts.backend();
      if (!b?.subscribeProviders) return () => {};
      const off = b.subscribeProviders((snap) => {
        listener({
          sortOrder: snap.sortOrder,
          revision: snap.revision,
          enabledProviders: snap.enabledProviders.map((p) => ({
            ...p,
            models: p.models.map((m) => ({ ...m })),
          })),
          models: snap.models.map((m) => ({ ...m })),
        });
      });
      opts.trackCleanup?.(off);
      return off;
    },
  };
}
