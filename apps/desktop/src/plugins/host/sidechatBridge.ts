/**
 * SideChat desktop wiring bridge (C-176).
 *
 * Connects the RightPane plugin runtime (`PluginRuntime`) with `ChatView` and `AnnaStore`:
 * 1. Tracks the currently visible RightPane plugin's SideChat anchor via fine-grained signals.
 * 2. Manages per-conversation opt-in attach state (remembers toggle within a session; resets to
 *    attached when switching to a different plugin).
 * 3. Captures fresh `PluginSidechatContext` on send with non-blocking timeout/error fallback.
 * 4. Listens strictly to real-time settled assistant replies (`subscribeLiveAssistantMessages`),
 *    deduplicates by `messageId`, executes `anna-sidechat-action` directives idempotently against
 *    `PluginRuntime`, and exposes lightweight per-message status records for bubble feedback.
 */
import { cleanup, computed, effect, linkedSignal, signal, untracked, type Accessor } from "nsh";
import {
  extractSidechatActions,
  type AnnaPluginIcon,
  type PluginJsonValue,
  type PluginSidechatAction,
  type PluginSidechatContext,
} from "../../../../../packages/shared/src/plugin-protocol";
import type { AnnaStore, LiveAssistantMessageEvent } from "../../client/annaClient";
import { t, type Locale } from "../../i18n";
import { pluginDisplayName } from "./PluginPanelHost";
import { pluginInstanceKey, type PluginRuntime } from "./runtime";

export interface ActiveSidechatAnchor {
  pluginId: string;
  instanceKey: string;
  workspaceId: string;
  /** Localized display name of the plugin (e.g. `MathField` / `SketchField`). */
  name: string;
  /** Live document/canvas title if distinct from the plugin name. */
  title: string;
  revision: number;
  supportsActions: boolean;
  icon?: AnnaPluginIcon;
  directory?: string;
}

export interface SidechatWritebackOutcome {
  pluginId: string;
  action: string;
  ok: boolean;
  notMounted?: boolean;
  message?: string;
}

export interface SidechatWritebackRecord {
  messageId: string;
  status: "running" | "applied" | "partial" | "failed";
  total: number;
  succeeded: number;
  failed: number;
  pluginIds: string[];
  outcomes: SidechatWritebackOutcome[];
  firstError?: string;
  allNotMounted?: boolean;
}

export interface SidechatControllerOptions {
  store: Pick<
    AnnaStore,
    | "activePluginId"
    | "activeProjectId"
    | "talkLevel"
    | "activeAgent"
    | "subscribeLiveAssistantMessages"
  > &
    Partial<Pick<AnnaStore, "rightPaneOpen" | "rightView">> & {
      /** Optional pane mode accessor for lightweight/mocked stores (`"plugin"` required when present). */
      rightPaneMode?: Accessor<string>;
    };
  runtime: PluginRuntime;
  locale: Accessor<Locale>;
  /** Max wait (ms) for `runtime.getSidechatContext()` before degrading gracefully (default 2500ms). */
  captureTimeoutMs?: number;
}

export interface SidechatController {
  /** Currently visible RightPane plugin anchor (null when pane closed, non-plugin view, dismissed, or non-sidechat plugin). */
  readonly activeAnchor: Accessor<ActiveSidechatAnchor | null>;
  /** Whether the active SideChat anchor is currently toggled on to be attached to the next message. */
  readonly attached: Accessor<boolean>;
  /** Whether the current RightPane plugin capsule has been explicitly dismissed in the active conversation. */
  readonly dismissed: Accessor<boolean>;
  /** Reactive map of writeback execution results keyed by settled assistant `messageId`. */
  readonly writebackByMessageId: Accessor<Record<string, SidechatWritebackRecord>>;
  toggleAttached(): void;
  setAttached(next: boolean): void;
  /** Dismisses the current plugin context capsule in the active conversation and disables context attachment. */
  dismiss(): void;
  /**
   * Captures the latest `PluginSidechatContext` for the active anchor (or an explicit anchor).
   * Never throws: returns `undefined` on error/timeout so message sending is never blocked.
   */
  captureActiveContext(anchorOverride?: ActiveSidechatAnchor | null): Promise<PluginSidechatContext | undefined>;
  /** Looks up the reactive writeback status record for a given assistant `messageId`. */
  getWritebackRecord(messageId: string): SidechatWritebackRecord | null;
  /** Formats a concise localized single-line status string for the assistant bubble footer. */
  formatWritebackStatus(record: SidechatWritebackRecord, locale: Locale): string;
  /** Directly processes a settled live assistant message (idempotent by `messageId`; mainly for tests). */
  processLiveAssistantMessage(event: LiveAssistantMessageEvent): Promise<SidechatWritebackRecord | null>;
  /** Unsubscribes store listeners. */
  dispose(): void;
}

/**
 * Resolves the live `PluginRuntime` instance key for a target `pluginId` (or already-qualified `instanceKey`).
 * Prefers the active workspace's ready instance, then falls back to any ready anchor of the same plugin.
 */
export function resolveSidechatInstanceKey(
  runtime: PluginRuntime,
  pluginIdOrKey: string,
  preferredWorkspaceId: string,
): string | null {
  const trimmed = pluginIdOrKey.trim();
  if (!trimmed) return null;

  const exact = runtime.getInstance(trimmed);
  if (exact && exact.status() === "ready") return exact.key;

  const preferredKey = pluginInstanceKey(trimmed, preferredWorkspaceId);
  const preferred = runtime.getInstance(preferredKey);
  if (preferred && preferred.status() === "ready") return preferred.key;

  const anchors = runtime.listSidechatAnchors().filter((a) => a.pluginId === trimmed);
  if (anchors.length === 0) return null;
  const sameWs = anchors.find((a) => a.workspaceId === preferredWorkspaceId);
  if (sameWs) return sameWs.instanceKey;
  const actionable = anchors.find((a) => a.supportsActions);
  return (actionable ?? anchors[0]!).instanceKey;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (timeoutMs <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`sidechat context capture timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export function createSidechatController(opts: SidechatControllerOptions): SidechatController {
  const { store, runtime, locale } = opts;
  const captureTimeoutMs = opts.captureTimeoutMs ?? 2500;

  const workspaceId = () => store.activeProjectId() || "anna";
  const conversationKey = () =>
    store.talkLevel() === "agent"
      ? `agent:${store.activeProjectId() || "default"}:${store.activeAgent().id}`
      : "anna";

  /** Visible RightPane SideChat anchor before per-conversation `dismissed` filtering. */
  const rawActiveAnchor = computed<ActiveSidechatAnchor | null>(() => {
    if (store.rightPaneOpen && !store.rightPaneOpen()) return null;
    if (store.rightView && store.rightView().kind !== "plugin") return null;
    if (store.rightPaneMode && store.rightPaneMode() !== "plugin") return null;

    const pluginId = store.activePluginId();
    if (!pluginId) return null;

    const ws = workspaceId();
    const anchors = runtime.listSidechatAnchors();
    const preferredKey = pluginInstanceKey(pluginId, ws);
    const anchor =
      anchors.find((a) => a.instanceKey === preferredKey) ??
      anchors.find((a) => a.pluginId === pluginId);
    if (!anchor) return null;

    const entry = runtime.registry.get(pluginId);
    const hasSidechatCap = entry
      ? entry.manifest.capabilities.includes("sidechat") || anchor.supportsActions
      : true;
    if (!hasSidechatCap) return null;

    const loc = locale();
    const name = entry ? pluginDisplayName(entry.manifest, loc) : anchor.title || pluginId;
    return {
      pluginId,
      instanceKey: anchor.instanceKey,
      workspaceId: anchor.workspaceId,
      name,
      title: anchor.title || name,
      revision: anchor.revision,
      supportsActions: anchor.supportsActions,
      ...(entry ? { icon: entry.manifest.icon, directory: entry.directory } : {}),
    };
  });

  /** Stable identity of the currently visible plugin instance (unaffected by title/revision updates). */
  const rawInstanceKey = computed<string | null>(() => rawActiveAnchor()?.instanceKey ?? null);

  /**
   * Per-conversation toggle intent (`convKey -> enabled`) for the current visible plugin instance.
   * Automatically resets when switching plugins, leaving plugin view, or closing the right pane.
   */
  const intentByConv = linkedSignal<Record<string, boolean>>(() => {
    void rawInstanceKey();
    return {};
  });

  /**
   * Per-conversation dismissed flags (`convKey -> true`) for the current visible plugin instance.
   * Automatically clears when switching to another plugin, leaving plugin view, or closing/reopening.
   */
  const dismissedByConv = linkedSignal<Record<string, boolean>>(() => {
    void rawInstanceKey();
    return {};
  });

  // Ensure `linkedSignal` observes transitions through `null` (e.g. close/reopen or leave/return)
  // even when no UI subscriber reads `activeAnchor` during the intermediate state.
  effect(() => {
    void rawInstanceKey();
    void dismissedByConv();
    void intentByConv();
  });

  const dismissed = computed<boolean>(() => {
    const raw = rawActiveAnchor();
    const isDismissed = Boolean(dismissedByConv()[conversationKey()]);
    return Boolean(raw && isDismissed);
  });

  /** Active RightPane SideChat anchor (null whenever closed, non-plugin view, dismissed, or non-sidechat). */
  const activeAnchor = computed<ActiveSidechatAnchor | null>(() => {
    const raw = rawActiveAnchor();
    const isDismissed = Boolean(dismissedByConv()[conversationKey()]);
    if (!raw || isDismissed) return null;
    return raw;
  });

  const attached = computed<boolean>(() => {
    const anchor = activeAnchor();
    const enabled = intentByConv()[conversationKey()];
    if (!anchor) return false;
    return enabled === undefined ? true : enabled;
  });

  const setAttached = (next: boolean) => {
    const anchor = untracked(activeAnchor);
    if (!anchor) return;
    const conv = untracked(conversationKey);
    intentByConv.update((map) => ({
      ...map,
      [conv]: next,
    }));
  };

  const toggleAttached = () => {
    setAttached(!untracked(attached));
  };

  const dismiss = () => {
    const raw = untracked(rawActiveAnchor);
    if (!raw) return;
    const conv = untracked(conversationKey);
    dismissedByConv.update((map) => ({
      ...map,
      [conv]: true,
    }));
    intentByConv.update((map) => ({
      ...map,
      [conv]: false,
    }));
  };

  const captureActiveContext = async (
    anchorOverride?: ActiveSidechatAnchor | null,
  ): Promise<PluginSidechatContext | undefined> => {
    const anchor = anchorOverride !== undefined ? anchorOverride : untracked(activeAnchor);
    if (!anchor) return undefined;
    if (anchorOverride === undefined && !untracked(attached)) return undefined;
    try {
      return await withTimeout(runtime.getSidechatContext(anchor.instanceKey), captureTimeoutMs);
    } catch (err) {
      console.warn(
        `[sidechat] getSidechatContext failed for '${anchor.instanceKey}':`,
        err instanceof Error ? err.message : String(err),
      );
      return undefined;
    }
  };

  /** Strict idempotency guard: guarantees each assistant `messageId` executes writeback actions at most once. */
  const processedMessageIds = new Set<string>();
  const writebackByMessageId = signal<Record<string, SidechatWritebackRecord>>({});

  const resolvePluginLabel = (pluginId: string, loc: Locale): string => {
    const entry = runtime.registry.get(pluginId);
    if (entry) return pluginDisplayName(entry.manifest, loc);
    return pluginId;
  };

  const formatWritebackStatus = (record: SidechatWritebackRecord, loc: Locale): string => {
    const pluginNames = record.pluginIds.map((pid) => resolvePluginLabel(pid, loc)).join(" / ");
    if (record.status === "running") {
      return t(loc, "sidechat.writebackRunning", { plugins: pluginNames });
    }
    if (record.status === "applied") {
      return t(loc, "sidechat.writebackApplied", { plugins: pluginNames, count: record.succeeded });
    }
    if (record.status === "partial") {
      return t(loc, "sidechat.writebackPartial", {
        plugins: pluginNames,
        ok: record.succeeded,
        total: record.total,
      });
    }
    const reason = record.allNotMounted
      ? t(loc, "sidechat.writebackNotMounted")
      : record.firstError?.trim() || "";
    if (reason) {
      return t(loc, "sidechat.writebackFailedReason", { plugins: pluginNames, reason });
    }
    return t(loc, "sidechat.writebackFailed", { plugins: pluginNames });
  };

  const processLiveAssistantMessage = async (
    event: LiveAssistantMessageEvent,
  ): Promise<SidechatWritebackRecord | null> => {
    const msg = event?.message;
    if (!msg || !msg.id || typeof msg.text !== "string") return null;
    if (msg.kind === "human" || msg.kind === "system" || msg.kind === "decision") return null;
    if (msg.interrupted) return null;
    if (processedMessageIds.has(msg.id)) return null;

    const directives = extractSidechatActions(msg.text);
    if (directives.length === 0) return null;

    // Claim idempotency slot before awaiting any async plugin call.
    processedMessageIds.add(msg.id);

    const uniquePluginIds = Array.from(new Set(directives.map((d) => d.pluginId)));
    const initial: SidechatWritebackRecord = {
      messageId: msg.id,
      status: "running",
      total: directives.length,
      succeeded: 0,
      failed: 0,
      pluginIds: uniquePluginIds,
      outcomes: [],
    };
    writebackByMessageId.update((map) => ({ ...map, [msg.id]: initial }));

    const preferredWs = event.projectId || untracked(workspaceId);
    const outcomes: SidechatWritebackOutcome[] = [];

    for (let idx = 0; idx < directives.length; idx++) {
      const directive = directives[idx]!;
      const targetKey = resolveSidechatInstanceKey(runtime, directive.pluginId, preferredWs);
      if (!targetKey) {
        outcomes.push({
          pluginId: directive.pluginId,
          action: directive.action,
          ok: false,
          notMounted: true,
          message: "plugin not mounted",
        });
        continue;
      }

      const pluginAction: PluginSidechatAction = {
        id: `${msg.id}:sidechat:${idx}`,
        kind: directive.action,
        ...(directive.label ? { label: directive.label } : {}),
        ...(directive.targetIds ? { targetIds: directive.targetIds } : {}),
        ...(directive.payload !== undefined
          ? { payload: directive.payload as PluginJsonValue }
          : {}),
      };

      try {
        const res = await runtime.applySidechatAction(targetKey, pluginAction);
        outcomes.push({
          pluginId: directive.pluginId,
          action: directive.action,
          ok: Boolean(res?.ok),
          ...(res?.message ? { message: res.message } : {}),
        });
      } catch (err) {
        outcomes.push({
          pluginId: directive.pluginId,
          action: directive.action,
          ok: false,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const succeeded = outcomes.filter((o) => o.ok).length;
    const failed = outcomes.length - succeeded;
    const firstFailed = outcomes.find((o) => !o.ok);
    const allNotMounted = failed > 0 && outcomes.filter((o) => !o.ok).every((o) => o.notMounted);
    const status: SidechatWritebackRecord["status"] =
      failed === 0 ? "applied" : succeeded > 0 ? "partial" : "failed";

    const finalRecord: SidechatWritebackRecord = {
      messageId: msg.id,
      status,
      total: outcomes.length,
      succeeded,
      failed,
      pluginIds: uniquePluginIds,
      outcomes,
      ...(firstFailed?.message ? { firstError: firstFailed.message } : {}),
      ...(allNotMounted ? { allNotMounted: true } : {}),
    };

    writebackByMessageId.update((map) => ({ ...map, [msg.id]: finalRecord }));
    return finalRecord;
  };

  const unsubLiveMessages = store.subscribeLiveAssistantMessages((event) => {
    void processLiveAssistantMessage(event);
  });

  const dispose = () => {
    unsubLiveMessages();
  };

  // Auto-dispose when created inside an nsh reactive owner (e.g. WorkbenchShell).
  try {
    cleanup(dispose);
  } catch {
    // Created outside an active reactive owner (e.g. unit test); caller calls `dispose()`.
  }

  return {
    activeAnchor,
    attached,
    dismissed,
    writebackByMessageId,
    toggleAttached,
    setAttached,
    dismiss,
    captureActiveContext,
    getWritebackRecord: (messageId: string) => writebackByMessageId()[messageId] ?? null,
    formatWritebackStatus,
    processLiveAssistantMessage,
    dispose,
  };
}
