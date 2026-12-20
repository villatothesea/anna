import type {
  PluginBusMessage,
  PluginBusSource,
  PluginJsonValue,
} from "../../../../../packages/shared/src/plugin-protocol";
import { PluginHostError, type Unsubscribe } from "../sdk/types";

export interface BusSubscription {
  /** Exact topic or a prefix ending in `*` (`"plugin.*"`, `"*"`). */
  topic: string;
  /** Only messages addressed to this plugin (or `"*"` broadcasts). Omitted = everything (host taps). */
  pluginId?: string;
  /** Only messages addressed to this instance (or not instance-addressed). */
  instanceKey?: string;
  handler: (message: PluginBusMessage) => void;
}

export function topicMatches(pattern: string, topic: string): boolean {
  if (pattern === "*" || pattern === topic) return true;
  if (pattern.endsWith("*")) return topic.startsWith(pattern.slice(0, -1));
  return false;
}

function addressedTo(sub: BusSubscription, msg: PluginBusMessage): boolean {
  if (sub.pluginId !== undefined) {
    if (msg.pluginId !== "*" && msg.pluginId !== sub.pluginId) return false;
    if (sub.instanceKey !== undefined && msg.instanceKey !== undefined && msg.instanceKey !== sub.instanceKey) {
      return false;
    }
  }
  return true;
}

let seq = 0;
export function newBusMessageId(): string {
  seq = (seq + 1) % 1_000_000_000;
  return `pm_${Date.now().toString(36)}_${seq.toString(36)}`;
}

/**
 * In-process host event bus. Synchronous delivery (handler errors are isolated); request/reply
 * correlates on `replyTo`. External bridges (Daemon JSON-RPC, Agent MCP) attach with `tap` and
 * inject with `dispatch` — they never talk to plugin instances directly.
 */
export class PluginEventBus {
  private subs = new Set<BusSubscription>();
  private pending = new Map<string, { resolve: (m: PluginBusMessage) => void; timer: ReturnType<typeof setTimeout> | null }>();

  subscribe(sub: BusSubscription): Unsubscribe {
    this.subs.add(sub);
    return () => {
      this.subs.delete(sub);
    };
  }

  /** Observes every message (host diagnostics / external bridges). */
  tap(handler: (message: PluginBusMessage) => void): Unsubscribe {
    return this.subscribe({ topic: "*", handler });
  }

  dispatch(message: PluginBusMessage): void {
    if (message.replyTo) {
      const p = this.pending.get(message.replyTo);
      if (p) {
        this.pending.delete(message.replyTo);
        if (p.timer) clearTimeout(p.timer);
        p.resolve(message);
      }
    }
    for (const sub of [...this.subs]) {
      if (!topicMatches(sub.topic, message.topic) || !addressedTo(sub, message)) continue;
      try {
        sub.handler(message);
      } catch (err) {
        console.warn(`[plugin-bus] handler for '${message.topic}' threw`, err);
      }
    }
  }

  publish(init: {
    topic: string;
    source: PluginBusSource;
    pluginId: string | "*";
    instanceKey?: string;
    payload?: PluginJsonValue;
    replyTo?: string;
    error?: { code: string; message: string };
  }): PluginBusMessage {
    const message: PluginBusMessage = { id: newBusMessageId(), ts: Date.now(), ...init };
    this.dispatch(message);
    return message;
  }

  /** Sends a request and resolves with the first reply (`replyTo === request.id`). */
  request(
    init: { topic: string; source: PluginBusSource; pluginId: string; instanceKey?: string; payload?: PluginJsonValue },
    timeoutMs = 5000,
  ): Promise<PluginBusMessage> {
    const message: PluginBusMessage = { id: newBusMessageId(), ts: Date.now(), ...init };
    const reply = new Promise<PluginBusMessage>((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(message.id);
              reject(new PluginHostError("ERR_TIMEOUT", `no reply to '${init.topic}' within ${timeoutMs}ms`));
            }, timeoutMs)
          : null;
      this.pending.set(message.id, { resolve, timer });
    });
    this.dispatch(message);
    return reply;
  }

  reply(request: PluginBusMessage, source: PluginBusSource, result: { payload?: PluginJsonValue; error?: { code: string; message: string } }): void {
    this.publish({
      topic: `${request.topic}.reply`,
      source,
      pluginId: request.pluginId,
      instanceKey: request.instanceKey,
      replyTo: request.id,
      ...result,
    });
  }

  get subscriptionCount(): number {
    return this.subs.size;
  }
}
