/**
 * SideChat desktop wiring bridge (C-176 / C-284).
 *
 * Connects the plugin runtime (`PluginRuntime`) with `ChatView` and `AnnaStore`:
 * 1. Discovers currently reachable SideChat-capable plugins via fine-grained signals, covering
 *    both the active docked RightPane plugin and any open independent plugin windows.
 * 2. Keeps context attachment strictly opt-in (`attachedPluginId` defaults to `null`): opening,
 *    switching, or reopening a plugin NEVER auto-pops the Composer context capsule.
 * 3. Captures fresh `PluginSidechatContext` on send with non-blocking timeout/error fallback.
 * 4. Listens strictly to real-time settled assistant replies (`subscribeLiveAssistantMessages`),
 *    deduplicates by `messageId`, executes `anna-sidechat-action` directives idempotently against
 *    `PluginRuntime`, and exposes lightweight per-message status records for bubble feedback.
 */
import { cleanup, computed, effect, signal, untracked, type Accessor } from "nsh";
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
  /** Live surface hosting this plugin (`"window"` for independent desktop window, `"docked"` for right pane). */
  windowMode?: "docked" | "window";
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
  /** All currently reachable SideChat-capable plugin anchors (active docked plugin + open independent windows). */
  readonly availableAnchors: Accessor<ActiveSidechatAnchor[]>;
  /** Highest-priority reachable plugin anchor (active docked plugin first, then open windows), or null. */
  readonly primaryAvailableAnchor: Accessor<ActiveSidechatAnchor | null>;
  /** Explicitly opt-in attached plugin ID for the active conversation (`null` by default). */
  readonly attachedPluginId: Accessor<string | null>;
  /** Currently attached SideChat anchor (non-null only when explicitly attached AND still reachable). */
  readonly activeAnchor: Accessor<ActiveSidechatAnchor | null>;
  /** Whether the active SideChat anchor is currently toggled on to be attached to the next message. */
  readonly attached: Accessor<boolean>;
  /** Whether the plugin context capsule was explicitly dismissed in the active conversation. */
  readonly dismissed: Accessor<boolean>;
  /** Reactive map of writeback execution results keyed by settled assistant `messageId`. */
  readonly writebackByMessageId: Accessor<Record<string, SidechatWritebackRecord>>;
  /** Explicitly attaches a reachable plugin anchor (defaults to `primaryAvailableAnchor()`). */
  attachPlugin(pluginId?: string): boolean;
  /** Clears the active conversation's explicit plugin context attachment. */
  detachPlugin(): void;
  /** Toggles explicit attachment for `pluginId` (or the current/primary reachable plugin). */
  togglePluginAttachment(pluginId?: string): boolean;
  toggleAttached(): void;
  setAttached(next: boolean): void;
  /** Dismisses the current plugin context capsule in the active conversation and clears attachment. */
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

  const isDockedPluginView = computed<boolean>(() => {
    if (store.rightPaneOpen && !store.rightPaneOpen()) return false;
    if (store.rightView && store.rightView().kind !== "plugin") return false;
    if (store.rightPaneMode && store.rightPaneMode() !== "plugin") return false;
    return Boolean(store.activePluginId());
  });

  /**
   * All currently reachable live SideChat-capable plugin anchors:
   * - The active docked plugin in RightPane (when RightPane is open in `plugin` mode)
   * - Any live plugin hosted in an open independent desktop window (`windowMode === "window"`)
   * Deduplicated per `pluginId`, preferring the current workspace and open window surface.
   */
  const availableAnchors = computed<ActiveSidechatAnchor[]>(() => {
    const dockedActiveId = isDockedPluginView() ? store.activePluginId() : null;
    const ws = workspaceId();
    const loc = locale();
    const rawAnchors = runtime.listSidechatAnchors();
    if (rawAnchors.length === 0) return [];

    type Candidate = {
      anchor: (typeof rawAnchors)[number];
      windowMode: "docked" | "window";
      isDockedActive: boolean;
    };
    const byPlugin = new Map<string, Candidate[]>();

    for (const anchor of rawAnchors) {
      const entry = runtime.registry.get(anchor.pluginId);
      const hasSidechatCap = entry
        ? entry.manifest.capabilities.includes("sidechat") || anchor.supportsActions
        : true;
      if (!hasSidechatCap) continue;

      const live = runtime.getInstance(anchor.instanceKey);
      const windowMode: "docked" | "window" = live?.windowMode() === "window" ? "window" : "docked";
      const isDockedActive = Boolean(dockedActiveId && anchor.pluginId === dockedActiveId);

      if (windowMode !== "window" && !isDockedActive) continue;

      const bucket = byPlugin.get(anchor.pluginId);
      const cand: Candidate = { anchor, windowMode, isDockedActive };
      if (bucket) bucket.push(cand);
      else byPlugin.set(anchor.pluginId, [cand]);
    }

    if (byPlugin.size === 0) return [];

    const resolved: ActiveSidechatAnchor[] = [];
    for (const [pluginId, candidates] of byPlugin) {
      const best =
        candidates.find((c) => c.windowMode === "window" && c.anchor.workspaceId === ws) ??
        candidates.find((c) => c.windowMode === "window") ??
        candidates.find((c) => c.anchor.workspaceId === ws) ??
        candidates[0]!;

      const entry = runtime.registry.get(pluginId);
      const name = entry ? pluginDisplayName(entry.manifest, loc) : best.anchor.title || pluginId;
      resolved.push({
        pluginId,
        instanceKey: best.anchor.instanceKey,
        workspaceId: best.anchor.workspaceId,
        name,
        title: best.anchor.title || name,
        revision: best.anchor.revision,
        supportsActions: best.anchor.supportsActions,
        windowMode: best.windowMode,
        ...(entry ? { icon: entry.manifest.icon, directory: entry.directory } : {}),
      });
    }

    resolved.sort((a, b) => {
      const aDocked = dockedActiveId && a.pluginId === dockedActiveId ? 0 : 1;
      const bDocked = dockedActiveId && b.pluginId === dockedActiveId ? 0 : 1;
      if (aDocked !== bDocked) return aDocked - bDocked;
      const aWs = a.workspaceId === ws ? 0 : 1;
      const bWs = b.workspaceId === ws ? 0 : 1;
      if (aWs !== bWs) return aWs - bWs;
      return 0;
    });

    return resolved;
  });

  const primaryAvailableAnchor = computed<ActiveSidechatAnchor | null>(
    () => availableAnchors()[0] ?? null,
  );

  /** Per-conversation explicit opt-in pluginId (`null`/absent by default -> never auto-pops). */
  const attachedPluginByConv = signal<Record<string, string | null>>({});
  /** Per-conversation pause flag while an explicit capsule is visible (`true` = paused / "暂不附带"). */
  const pausedByConv = signal<Record<string, boolean>>({});
  /** Per-conversation explicit dismiss marker (cleared on re-attach). */
  const dismissedByConv = signal<Record<string, boolean>>({});

  // Prune stale explicit attachments once the target plugin leaves `availableAnchors()`
  // (closed window, switched away from docked plugin, closed pane, or unmounted) so reopening
  // that plugin later NEVER auto-pops the capsule.
  effect(() => {
    const availIds = new Set(availableAnchors().map((a) => a.pluginId));
    const currentMap = untracked(attachedPluginByConv);
    let nextMap: Record<string, string | null> | null = null;
    let nextPaused: Record<string, boolean> | null = null;
    for (const [conv, pid] of Object.entries(currentMap)) {
      if (pid && !availIds.has(pid)) {
        if (!nextMap) nextMap = { ...currentMap };
        nextMap[conv] = null;
        if (!nextPaused) nextPaused = { ...untracked(pausedByConv) };
        delete nextPaused[conv];
      }
    }
    if (nextMap) {
      attachedPluginByConv.set(nextMap);
      if (nextPaused) pausedByConv.set(nextPaused);
    }
  });

  /** Explicitly attached SideChat anchor (null whenever nothing is explicitly attached or target is unreachable). */
  const activeAnchor = computed<ActiveSidechatAnchor | null>(() => {
    const pid = attachedPluginByConv()[conversationKey()] ?? null;
    if (!pid) return null;
    return availableAnchors().find((a) => a.pluginId === pid) ?? null;
  });

  const attachedPluginId = computed<string | null>(() => activeAnchor()?.pluginId ?? null);

  const attached = computed<boolean>(() => {
    const anchor = activeAnchor();
    if (!anchor) return false;
    return !pausedByConv()[conversationKey()];
  });

  const dismissed = computed<boolean>(() => {
    const conv = conversationKey();
    return Boolean(dismissedByConv()[conv] && !activeAnchor());
  });

  const attachPlugin = (pluginId?: string): boolean => {
    const anchors = untracked(availableAnchors);
    const target = pluginId
      ? anchors.find((a) => a.pluginId === pluginId)
      : anchors[0];
    if (!target) return false;
    const conv = untracked(conversationKey);
    attachedPluginByConv.update((map) => ({
      ...map,
      [conv]: target.pluginId,
    }));
    pausedByConv.update((map) => ({
      ...map,
      [conv]: false,
    }));
    dismissedByConv.update((map) => ({
      ...map,
      [conv]: false,
    }));
    return true;
  };

  const detachPlugin = () => {
    const conv = untracked(conversationKey);
    attachedPluginByConv.update((map) => ({
      ...map,
      [conv]: null,
    }));
    pausedByConv.update((map) => ({
      ...map,
      [conv]: false,
    }));
    dismissedByConv.update((map) => ({
      ...map,
      [conv]: true,
    }));
  };

  const togglePluginAttachment = (pluginId?: string): boolean => {
    const cur = untracked(activeAnchor);
    if (pluginId) {
      if (cur?.pluginId === pluginId) {
        detachPlugin();
        return false;
      }
      return attachPlugin(pluginId);
    }
    if (cur) {
      detachPlugin();
      return false;
    }
    return attachPlugin();
  };

  const setAttached = (next: boolean) => {
    const anchor = untracked(activeAnchor);
    if (!anchor) return;
    const conv = untracked(conversationKey);
    pausedByConv.update((map) => ({
      ...map,
      [conv]: !next,
    }));
  };

  const toggleAttached = () => {
    setAttached(!untracked(attached));
  };

  const dismiss = () => {
    detachPlugin();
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
    availableAnchors,
    primaryAvailableAnchor,
    attachedPluginId,
    activeAnchor,
    attached,
    dismissed,
    writebackByMessageId,
    attachPlugin,
    detachPlugin,
    togglePluginAttachment,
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
