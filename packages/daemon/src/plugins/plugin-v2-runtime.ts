/**
 * Wave 3 N-P1-3: Plugin Protocol 2.0 Runtime.
 *
 * Implements the three backend pillars of Plugin Protocol 2.0:
 * 1. `consentFingerprint` Re-Consent Gate: upgrades declaring new permissions, tools, or event
 *    subscriptions automatically revoke prior consent until the user explicitly re-signs.
 * 2. Strict Closed-Set Event Bus (`PLUGIN_CLOSED_EVENT_TOPICS`): plugins ONLY receive declared
 *    events from `["worker.statusChanged", "taskCard.updated", "merge.completed", "decision.opened"]`
 *    and ONLY while their current `consentFingerprint` is approved (never a full firehose).
 * 3. `@plugin` Toolization: active consented plugins expose typed `tools[]` callable via
 *    `plugin.v2.invokeTool` by ANNA orchestrator or authorized Bots.
 */
import {
  AnnaRpcError,
  computePluginConsentFingerprint,
  evaluatePluginConsentState,
  JSON_RPC_ERRORS,
  PLUGIN_CLOSED_EVENT_TOPIC_SET,
  validatePluginEventSubscriptions,
  type PluginClosedEventTopic,
  type PluginDeclaredToolDTO,
} from "@anna/shared";
import type { AnnaSqlite } from "../db/sqlite.ts";
import { uuidv7 } from "../utils/id.ts";

export interface PluginV2Record {
  canonicalId: string;
  version: string;
  permissions: string[];
  subscribedEvents: PluginClosedEventTopic[];
  tools: PluginDeclaredToolDTO[];
  currentFingerprint: string;
  approvedFingerprint: string | null;
}

export interface PluginClosedBusEventItem {
  id: string;
  topic: PluginClosedEventTopic;
  payload: Record<string, unknown>;
  ts: number;
}

export type PluginToolExecutor = (
  canonicalId: string,
  toolName: string,
  args: Record<string, unknown>,
) => Promise<unknown> | unknown;

const MAX_EVENTS_PER_PLUGIN = 64;

export class PluginV2Runtime {
  private readonly sqlite?: AnnaSqlite;
  private readonly plugins = new Map<string, PluginV2Record>();
  private readonly approvedFingerprints = new Map<string, string>();
  private readonly eventQueues = new Map<string, PluginClosedBusEventItem[]>();
  private readonly executors = new Map<string, PluginToolExecutor>();

  constructor(deps?: { sqlite?: AnnaSqlite }) {
    this.sqlite = deps?.sqlite;
    this.loadPersistedConsents();
    this.loadPersistedRegistrations();
  }

  private loadPersistedConsents(): void {
    if (!this.sqlite) return;
    try {
      const rows = this.sqlite.db
        .query("SELECT canonical_id, approved_fingerprint FROM plugin_v2_consents")
        .all() as Array<{ canonical_id: string; approved_fingerprint: string }>;
      for (const row of rows) {
        if (row.canonical_id && row.approved_fingerprint) {
          this.approvedFingerprints.set(row.canonical_id.trim().toLowerCase(), row.approved_fingerprint);
        }
      }
    } catch {
      // table may not exist in minimal unit test DBs
    }
  }

  private loadPersistedRegistrations(): void {
    if (!this.sqlite) return;
    try {
      const rows = this.sqlite.db
        .query(
          "SELECT canonical_id, version, permissions_json, subscribed_events_json, tools_json FROM plugin_v2_registrations",
        )
        .all() as Array<{
          canonical_id: string;
          version: string;
          permissions_json: string;
          subscribed_events_json: string;
          tools_json: string;
        }>;
      for (const row of rows) {
        const id = row.canonical_id.trim().toLowerCase();
        const permissions = JSON.parse(row.permissions_json) as string[];
        const rawEvents = JSON.parse(row.subscribed_events_json) as string[];
        const rawTools = JSON.parse(row.tools_json) as PluginDeclaredToolDTO[];
        const { accepted } = validatePluginEventSubscriptions(rawEvents);
        const currentFingerprint = computePluginConsentFingerprint({
          canonicalId: id,
          permissions,
          subscribedEvents: accepted,
          tools: rawTools,
        });
        const approvedFingerprint = this.approvedFingerprints.get(id) ?? null;
        this.plugins.set(id, {
          canonicalId: id,
          version: row.version,
          permissions: [...new Set(permissions)],
          subscribedEvents: accepted,
          tools: rawTools.map((t) => ({
            name: t.name.trim(),
            description: t.description,
            readOnly: t.readOnly !== false,
            ...(t.inputSchema ? { inputSchema: t.inputSchema } : {}),
          })),
          currentFingerprint,
          approvedFingerprint: approvedFingerprint === currentFingerprint ? approvedFingerprint : null,
        });
        if (!this.eventQueues.has(id)) {
          this.eventQueues.set(id, []);
        }
      }
    } catch {
      // table may not exist in minimal unit test DBs
    }
  }

  public setExecutor(canonicalId: string, executor: PluginToolExecutor | null): void {
    const id = canonicalId.trim().toLowerCase();
    if (executor) {
      this.executors.set(id, executor);
    } else {
      this.executors.delete(id);
    }
  }

  public registerPlugin(input: {
    canonicalId: string;
    version: string;
    permissions: string[];
    subscribedEvents: string[];
    tools: PluginDeclaredToolDTO[];
    executor?: PluginToolExecutor;
  }): {
    canonicalId: string;
    currentFingerprint: string;
    approved: boolean;
    requiresReconsent: boolean;
    acceptedEvents: PluginClosedEventTopic[];
    rejectedEvents: string[];
  } {
    const id = input.canonicalId.trim().toLowerCase();
    const { accepted, rejected } = validatePluginEventSubscriptions(input.subscribedEvents);
    const currentFingerprint = computePluginConsentFingerprint({
      canonicalId: id,
      permissions: input.permissions,
      subscribedEvents: accepted,
      tools: input.tools,
    });
    const approvedFingerprint = this.approvedFingerprints.get(id) ?? null;
    const consent = evaluatePluginConsentState(
      {
        canonicalId: id,
        permissions: input.permissions,
        subscribedEvents: accepted,
        tools: input.tools,
      },
      approvedFingerprint,
    );

    // R2-P0-09: Whenever a re-registered/upgraded plugin changes its capability fingerprint,
    // IMMEDIATELY revoke the stale approval in memory & SQLite (blocks silent downgrade replay!).
    if (approvedFingerprint && !consent.approved) {
      this.approvedFingerprints.delete(id);
      if (this.sqlite) {
        try {
          this.sqlite.db.query("DELETE FROM plugin_v2_consents WHERE canonical_id = ?").run(id);
        } catch {
          // non-fatal
        }
      }
    }

    const record: PluginV2Record = {
      canonicalId: id,
      version: input.version.trim(),
      permissions: [...new Set(input.permissions)],
      subscribedEvents: accepted,
      tools: input.tools.map((t) => ({
        name: t.name.trim(),
        description: t.description,
        readOnly: t.readOnly !== false,
        ...(t.inputSchema ? { inputSchema: t.inputSchema } : {}),
      })),
      currentFingerprint,
      approvedFingerprint: consent.approved ? approvedFingerprint : null,
    };
    this.plugins.set(id, record);
    if (this.sqlite) {
      try {
        this.sqlite.db
          .query(
            `INSERT INTO plugin_v2_registrations (
               canonical_id, version, permissions_json, subscribed_events_json, tools_json, current_fingerprint, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(canonical_id) DO UPDATE SET
               version = excluded.version,
               permissions_json = excluded.permissions_json,
               subscribed_events_json = excluded.subscribed_events_json,
               tools_json = excluded.tools_json,
               current_fingerprint = excluded.current_fingerprint,
               updated_at = excluded.updated_at`,
          )
          .run(
            id,
            record.version,
            JSON.stringify(record.permissions),
            JSON.stringify(record.subscribedEvents),
            JSON.stringify(record.tools),
            record.currentFingerprint,
            Date.now(),
          );
      } catch {
        // non-fatal if table absent in minimal unit test DB
      }
    }
    if (input.executor) {
      this.executors.set(id, input.executor);
    }
    if (!this.eventQueues.has(id)) {
      this.eventQueues.set(id, []);
    }

    return {
      canonicalId: id,
      currentFingerprint: consent.currentFingerprint,
      approved: consent.approved,
      requiresReconsent: consent.requiresReconsent,
      acceptedEvents: accepted,
      rejectedEvents: rejected,
    };
  }

  public approveConsent(canonicalId: string, fingerprint: string): {
    canonicalId: string;
    approvedFingerprint: string;
    approved: boolean;
  } {
    const id = canonicalId.trim().toLowerCase();
    const record = this.plugins.get(id);
    if (!record) {
      throw new AnnaRpcError("NOT_FOUND", `Plugin v2 not registered: ${canonicalId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    if (record.currentFingerprint !== fingerprint.trim()) {
      throw new AnnaRpcError(
        "CONFLICT",
        `Consent fingerprint mismatch for '${id}': expected '${record.currentFingerprint}', got '${fingerprint}'`,
        JSON_RPC_ERRORS.CONFLICT,
      );
    }
    this.approvedFingerprints.set(id, record.currentFingerprint);
    record.approvedFingerprint = record.currentFingerprint;
    if (this.sqlite) {
      try {
        this.sqlite.db
          .query(
            `INSERT INTO plugin_v2_consents (canonical_id, approved_fingerprint, approved_at)
             VALUES (?, ?, ?)
             ON CONFLICT(canonical_id) DO UPDATE SET
               approved_fingerprint = excluded.approved_fingerprint,
               approved_at = excluded.approved_at`,
          )
          .run(id, record.currentFingerprint, Date.now());
      } catch {
        // non-fatal if table absent in minimal unit test DB
      }
    }
    return {
      canonicalId: id,
      approvedFingerprint: record.currentFingerprint,
      approved: true,
    };
  }

  /**
   * Dispatches a closed-set event ONLY to plugins that:
   * (1) explicitly subscribed to `topic` AND
   * (2) hold an active, matching `consentFingerprint`!
   */
  public publishClosedEvent(
    topic: PluginClosedEventTopic,
    payload: Record<string, unknown>,
  ): { deliveredPluginIds: string[] } {
    if (!PLUGIN_CLOSED_EVENT_TOPIC_SET.has(topic)) {
      throw new AnnaRpcError(
        "INVALID_PARAMS",
        `Topic '${topic}' is not in the Plugin Protocol 2.0 closed event set`,
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    }
    const deliveredPluginIds: string[] = [];
    const ts = Date.now();
    for (const plugin of this.plugins.values()) {
      if (plugin.approvedFingerprint !== plugin.currentFingerprint) continue;
      if (!plugin.subscribedEvents.includes(topic)) continue;
      const queue = this.eventQueues.get(plugin.canonicalId) ?? [];
      if (queue.length >= MAX_EVENTS_PER_PLUGIN) {
        queue.shift();
      }
      queue.push({
        id: uuidv7("pev"),
        topic,
        payload,
        ts,
      });
      this.eventQueues.set(plugin.canonicalId, queue);
      deliveredPluginIds.push(plugin.canonicalId);
    }
    return { deliveredPluginIds };
  }

  public listDeliveredEvents(canonicalId: string, limit = 30): PluginClosedBusEventItem[] {
    const id = canonicalId.trim().toLowerCase();
    const queue = this.eventQueues.get(id) ?? [];
    return queue.slice(-Math.max(1, Math.min(100, limit)));
  }

  /** Lists all `@plugin` tools from currently consented plugins. */
  public listActiveTools(): Array<{
    canonicalId: string;
    handle: string;
    toolName: string;
    description: string;
    readOnly: boolean;
  }> {
    const out: Array<{
      canonicalId: string;
      handle: string;
      toolName: string;
      description: string;
      readOnly: boolean;
    }> = [];
    for (const plugin of this.plugins.values()) {
      if (plugin.approvedFingerprint !== plugin.currentFingerprint) continue;
      for (const tool of plugin.tools) {
        out.push({
          canonicalId: plugin.canonicalId,
          handle: `@${plugin.canonicalId}.${tool.name}`,
          toolName: tool.name,
          description: tool.description,
          readOnly: tool.readOnly !== false,
        });
      }
    }
    return out;
  }

  public async invokeTool(input: {
    canonicalId: string;
    toolName: string;
    args?: Record<string, unknown>;
  }): Promise<{ ok: boolean; canonicalId: string; toolName: string; result: unknown }> {
    const id = input.canonicalId.trim().toLowerCase();
    const plugin = this.plugins.get(id);
    if (!plugin) {
      throw new AnnaRpcError("NOT_FOUND", `Plugin v2 not found: ${input.canonicalId}`, JSON_RPC_ERRORS.NOT_FOUND);
    }
    if (plugin.approvedFingerprint !== plugin.currentFingerprint) {
      throw new AnnaRpcError(
        "FORBIDDEN",
        `Plugin '${id}' requires consent re-signing before invoking tools (current=${plugin.currentFingerprint})`,
        JSON_RPC_ERRORS.FORBIDDEN,
        { code: "PLUGIN_RECONSENT_REQUIRED", currentFingerprint: plugin.currentFingerprint },
      );
    }
    const declared = plugin.tools.find((t) => t.name === input.toolName);
    if (!declared) {
      throw new AnnaRpcError(
        "NOT_FOUND",
        `Tool '${input.toolName}' is not declared by plugin '${id}'`,
        JSON_RPC_ERRORS.NOT_FOUND,
      );
    }
    // P0-13: ZERO fake `{ echoed: true }` fallback! Require a real registered live plugin executor.
    const exec = this.executors.get(id);
    if (!exec) {
      throw new AnnaRpcError(
        "CONFLICT",
        `Plugin '${id}' has no live tool executor registered for '@${id}.${declared.name}'`,
        JSON_RPC_ERRORS.CONFLICT,
        { code: "PLUGIN_EXECUTOR_UNAVAILABLE", canonicalId: id, toolName: declared.name },
      );
    }
    const result = await exec(id, declared.name, input.args ?? {});
    return {
      ok: true,
      canonicalId: id,
      toolName: declared.name,
      result,
    };
  }
}
