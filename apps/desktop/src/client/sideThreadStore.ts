import { batch, computed, signal, untracked } from "nsh";
import { isCliDriverId } from "../../../../packages/shared/src/domain";
import {
  SIDE_THREAD_LIMITS,
  clampSideText,
  deriveSideThreadAutoTitle,
  type SideMessageDTO,
  type SideThreadDTO,
  type SideThreadStatus,
} from "../../../../packages/shared/src/side-thread";
import type { ChatAttachment, CliDriverId } from "./types";

export type {
  SideMessageDTO,
  SideThreadDTO,
  SideThreadStatus,
} from "../../../../packages/shared/src/side-thread";
export { SIDE_THREAD_LIMITS };

/** Live streaming delta overlay for an in-flight ephemeral `/side` reply. */
export interface SideThreadStreamingOverlay {
  threadId: string;
  turnId: string;
  messageId: string;
  text: string;
}

/** Quote capsule staged inside SideChat's full Composer (sent via `quoteText`). */
export interface SideComposerQuote {
  id: string;
  text: string;
  sender?: string;
}

/** Ephemeral per-thread Composer state (lives purely in memory; wiped immediately on thread close). */
export interface SideThreadComposerDraft {
  text: string;
  quotes: SideComposerQuote[];
  attachments: ChatAttachment[];
  includeParentContext: boolean;
}

/** Per-thread explicit CLI/model override (`null` means follow main Agent). */
export interface SideThreadModelOverride {
  cliDriver: CliDriverId;
  modelId: string;
}

export interface CreateSideThreadInput {
  parentConversationKey?: string;
  title?: string;
  cliDriver?: CliDriverId;
  modelId?: string;
}

export interface SendSideThreadInput {
  threadId: string;
  text: string;
  quoteText?: string;
  quotes?: readonly SideComposerQuote[];
  attachments?: readonly ChatAttachment[];
  includeParentContext?: boolean;
  parentContextLimit?: number;
  cliDriver?: CliDriverId;
  modelId?: string;
}

export interface SendSideThreadResult {
  thread: SideThreadDTO;
  message: SideMessageDTO;
  turnId: string;
}

export interface CancelSideThreadResult {
  cancelled: boolean;
  thread: SideThreadDTO;
}

export interface SideThreadControllerDeps {
  callRpc: <T>(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs?: number,
  ) => Promise<T>;
  isDemoMode: () => boolean;
  activeParentKey: () => string | null;
  defaultCliDriver: () => CliDriverId;
  defaultModelId: () => string | null;
}

const EMPTY_THREADS: SideThreadDTO[] = [];

/**
 * Matches `/side` or `/side <question>` at the start of the main Composer draft.
 * Strictly ignores `/sidekick` or `/side` appearing mid-sentence.
 */
export function parseSlashSideCommand(
  rawDraft: string,
): { matched: true; query: string } | { matched: false } {
  const m = /^\s*\/side(?:\s+([\s\S]*))?$/i.exec(rawDraft);
  if (!m) return { matched: false };
  return { matched: true, query: (m[1] ?? "").trim() };
}

export function parseSideMessage(raw: unknown): SideMessageDTO | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id.trim() : "";
  const role = r.role === "user" || r.role === "assistant" ? r.role : null;
  const text = typeof r.text === "string" ? r.text : "";
  if (!id || !role) return null;
  return {
    id,
    role,
    text,
    ...(typeof r.quoteText === "string" && r.quoteText.trim()
      ? { quoteText: r.quoteText }
      : {}),
    ...(r.includedParentContext === true ? { includedParentContext: true } : {}),
    ...(r.error === true ? { error: true } : {}),
    ...(r.aborted === true ? { aborted: true } : {}),
    createdAt: typeof r.createdAt === "number" && Number.isFinite(r.createdAt) ? r.createdAt : Date.now(),
  };
}

export function parseSideThread(raw: unknown): SideThreadDTO | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id.trim() : "";
  const parentConversationKey =
    typeof r.parentConversationKey === "string" ? r.parentConversationKey.trim() : "";
  if (!id || !parentConversationKey) return null;
  const status: SideThreadStatus =
    r.status === "streaming" || r.status === "error" ? r.status : "idle";
  const cliDriver: CliDriverId =
    isCliDriverId(r.cliDriver)
      ? (r.cliDriver as CliDriverId)
      : "antigravity";
  const slotIndex =
    typeof r.slotIndex === "number" && Number.isFinite(r.slotIndex) && r.slotIndex >= 1
      ? Math.floor(r.slotIndex)
      : 1;
  const messages = Array.isArray(r.messages)
    ? r.messages.map(parseSideMessage).filter((m): m is SideMessageDTO => m !== null)
    : [];
  return {
    id,
    parentConversationKey,
    slotIndex,
    title: typeof r.title === "string" && r.title.trim() ? r.title.trim() : `Side #${slotIndex}`,
    status,
    activeTurnId: typeof r.activeTurnId === "string" && r.activeTurnId ? r.activeTurnId : null,
    lastError: typeof r.lastError === "string" && r.lastError ? r.lastError : null,
    cliDriver,
    modelId: typeof r.modelId === "string" && r.modelId ? r.modelId : null,
    messages,
    createdAt: typeof r.createdAt === "number" && Number.isFinite(r.createdAt) ? r.createdAt : Date.now(),
    updatedAt: typeof r.updatedAt === "number" && Number.isFinite(r.updatedAt) ? r.updatedAt : Date.now(),
  };
}

export function sortSideThreads(threads: readonly SideThreadDTO[]): SideThreadDTO[] {
  return [...threads].sort((a, b) => {
    if (a.slotIndex !== b.slotIndex) return a.slotIndex - b.slotIndex;
    return a.createdAt - b.createdAt;
  });
}

export function upsertSideThreadInMap(
  cur: Record<string, SideThreadDTO[]>,
  thread: SideThreadDTO,
): Record<string, SideThreadDTO[]> {
  const next: Record<string, SideThreadDTO[]> = { ...cur };
  // Ensure uniqueness across buckets in case a thread ever moved
  for (const [k, list] of Object.entries(next)) {
    if (k !== thread.parentConversationKey && list.some((t) => t.id === thread.id)) {
      const pruned = list.filter((t) => t.id !== thread.id);
      if (pruned.length > 0) next[k] = pruned;
      else delete next[k];
    }
  }
  const existing = next[thread.parentConversationKey] ?? [];
  const merged = sortSideThreads([
    ...existing.filter((t) => t.id !== thread.id),
    thread,
  ]);
  next[thread.parentConversationKey] = merged;
  return next;
}

export function removeSideThreadFromMap(
  cur: Record<string, SideThreadDTO[]>,
  threadId: string,
  parentConversationKey?: string | null,
): { next: Record<string, SideThreadDTO[]>; removedFromParent: string | null } {
  const targetKey =
    parentConversationKey && cur[parentConversationKey]?.some((t) => t.id === threadId)
      ? parentConversationKey
      : Object.keys(cur).find((k) => cur[k]?.some((t) => t.id === threadId)) ?? null;
  if (!targetKey) return { next: cur, removedFromParent: null };
  const next: Record<string, SideThreadDTO[]> = { ...cur };
  const remaining = (next[targetKey] ?? []).filter((t) => t.id !== threadId);
  if (remaining.length > 0) next[targetKey] = remaining;
  else delete next[targetKey];
  return { next, removedFromParent: targetKey };
}

/**
 * Formats an ephemeral `/side` conclusion into a clean quote string suitable for
 * inserting into the main Composer's `pendingQuotes` capsule strip.
 */
export function formatSideBringBackQuote(text: string): string {
  return clampSideText(text, SIDE_THREAD_LIMITS.maxQuoteChars);
}

/**
 * Formats SideChat Composer text + attached files/images into a clean prompt payload
 * compatible with `sideThread.send`. When the user sends attachments with empty text,
 * synthesizes a concise prompt referencing the attached files so the turn runs cleanly.
 */
export function formatSideAttachmentsForPrompt(
  rawText: string,
  attachments?: readonly ChatAttachment[],
): string {
  const cleaned = rawText.trim();
  if (!attachments || attachments.length === 0) {
    return clampSideText(cleaned, SIDE_THREAD_LIMITS.maxPromptChars);
  }
  const lines = attachments.map((att) => {
    const kindTag = att.kind === "image" ? "image" : att.kind === "code" ? "code" : "file";
    const loc = att.path?.trim() || att.previewUrl?.trim() || "";
    return loc ? `- [${kindTag}] ${att.name} (${loc})` : `- [${kindTag}] ${att.name}`;
  });
  const block = `<attached_files>\n${lines.join("\n")}\n</attached_files>`;
  const combined = cleaned ? `${cleaned}\n\n${block}` : `[Attachments]\n${block}`;
  return clampSideText(combined, SIDE_THREAD_LIMITS.maxPromptChars);
}

export function mergeSideQuotesText(
  quoteText?: string,
  quotes?: readonly SideComposerQuote[],
): string | undefined {
  const parts: string[] = [];
  if (quoteText?.trim()) parts.push(quoteText.trim());
  if (quotes && quotes.length > 0) {
    for (const q of quotes) {
      const t = q.text.trim();
      if (t) parts.push(t);
    }
  }
  if (parts.length === 0) return undefined;
  return clampSideText(parts.join("\n\n"), SIDE_THREAD_LIMITS.maxQuoteChars);
}

const EMPTY_DRAFT: SideThreadComposerDraft = Object.freeze({
  text: "",
  quotes: [],
  attachments: [],
  includeParentContext: false,
});

/**
 * Isolated reactive state controller for ephemeral `/side` pure-chat threads.
 * Completely independent from `PluginSidechatContext` (`plugin.agent.*`) and main `chat_queue`.
 */
export function createSideThreadController(deps: SideThreadControllerDeps) {
  const threadsByParent = signal<Record<string, SideThreadDTO[]>>({});
  const streamsByThread = signal<Record<string, SideThreadStreamingOverlay>>({});
  const selectedThreadIdByParent = signal<Record<string, string>>({});
  const focusedThreadId = signal<string | null>(null);
  const errorByParent = signal<Record<string, string | null>>({});
  const modelOverrideByThread = signal<Record<string, SideThreadModelOverride>>({});
  const draftByThread = signal<Record<string, SideThreadComposerDraft>>({});
  const attachmentsByMessage = signal<Record<string, ChatAttachment[]>>({});

  let demoSeq = 1;

  const allSideThreads = computed<SideThreadDTO[]>(() => {
    const map = threadsByParent();
    const flat: SideThreadDTO[] = [];
    for (const list of Object.values(map)) {
      for (const th of list) flat.push(th);
    }
    return flat.sort((a, b) => {
      if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
      if (a.slotIndex !== b.slotIndex) return a.slotIndex - b.slotIndex;
      return a.id.localeCompare(b.id);
    });
  });

  const activeSideThreads = computed<SideThreadDTO[]>(() => {
    const key = deps.activeParentKey();
    if (!key) return EMPTY_THREADS;
    return threadsByParent()[key] ?? EMPTY_THREADS;
  });

  const activeSideThreadId = computed<string | null>(() => {
    const key = deps.activeParentKey();
    if (!key) return null;
    const list = threadsByParent()[key] ?? EMPTY_THREADS;
    if (list.length === 0) return null;
    const picked = selectedThreadIdByParent()[key];
    if (picked && list.some((t) => t.id === picked)) return picked;
    return list[0]!.id;
  });

  const activeSideThread = computed<SideThreadDTO | null>(() => {
    const id = activeSideThreadId();
    if (!id) return null;
    return activeSideThreads().find((t) => t.id === id) ?? null;
  });

  const focusedSideThreadId = computed<string | null>(() => {
    const all = allSideThreads();
    if (all.length === 0) return null;
    const explicit = focusedThreadId();
    if (explicit && all.some((t) => t.id === explicit)) return explicit;
    const parentActive = activeSideThreadId();
    if (parentActive && all.some((t) => t.id === parentActive)) return parentActive;
    return all[0]!.id;
  });

  const focusedSideThread = computed<SideThreadDTO | null>(() => {
    const id = focusedSideThreadId();
    if (!id) return null;
    return allSideThreads().find((t) => t.id === id) ?? null;
  });

  const activeSideThreadStream = computed<SideThreadStreamingOverlay | null>(() => {
    const cur = activeSideThread();
    if (!cur) return null;
    return streamsByThread()[cur.id] ?? null;
  });

  const focusedSideThreadStream = computed<SideThreadStreamingOverlay | null>(() => {
    const cur = focusedSideThread();
    if (!cur) return null;
    return streamsByThread()[cur.id] ?? null;
  });

  const activeSideThreadError = computed<string | null>(() => {
    const key = deps.activeParentKey();
    return key ? (errorByParent()[key] ?? null) : null;
  });

  const focusedSideThreadError = computed<string | null>(() => {
    const cur = focusedSideThread();
    const parentErr = cur ? (errorByParent()[cur.parentConversationKey] ?? null) : null;
    return parentErr ?? activeSideThreadError();
  });

  const activeSideThreadModelOverride = computed<SideThreadModelOverride | null>(() => {
    const id = activeSideThreadId();
    if (!id) return null;
    return modelOverrideByThread()[id] ?? null;
  });

  const focusedSideThreadModelOverride = computed<SideThreadModelOverride | null>(() => {
    const id = focusedSideThreadId();
    if (!id) return null;
    return modelOverrideByThread()[id] ?? null;
  });

  function getSideThreadDraft(threadId: string | null | undefined): SideThreadComposerDraft {
    if (!threadId) return EMPTY_DRAFT;
    return draftByThread()[threadId] ?? EMPTY_DRAFT;
  }

  function updateSideThreadDraft(
    threadId: string,
    updater: (prev: SideThreadComposerDraft) => SideThreadComposerDraft,
  ) {
    if (!threadId) return;
    draftByThread.update((cur) => {
      const prev = cur[threadId] ?? EMPTY_DRAFT;
      const nextDraft = updater(prev);
      return { ...cur, [threadId]: nextDraft };
    });
  }

  function stageSideThreadPayload(
    threadId: string,
    payload: {
      text?: string;
      quotes?: readonly SideComposerQuote[];
      attachments?: readonly ChatAttachment[];
    },
  ) {
    if (!threadId) return;
    updateSideThreadDraft(threadId, (prev) => ({
      ...prev,
      text: payload.text !== undefined ? payload.text : prev.text,
      quotes:
        payload.quotes && payload.quotes.length > 0
          ? [...prev.quotes, ...payload.quotes]
          : prev.quotes,
      attachments:
        payload.attachments && payload.attachments.length > 0
          ? [...prev.attachments, ...payload.attachments]
          : prev.attachments,
    }));
  }

  function clearStreamForThread(threadId: string) {
    if (!(threadId in untracked(streamsByThread))) return;
    streamsByThread.update((cur) => {
      if (!(threadId in cur)) return cur;
      const next = { ...cur };
      delete next[threadId];
      return next;
    });
  }

  function applyUpdatedThread(thread: SideThreadDTO, opts?: { select?: boolean }) {
    batch(() => {
      threadsByParent.update((cur) => upsertSideThreadInMap(cur, thread));
      const existingStream = untracked(streamsByThread)[thread.id];
      if (
        existingStream &&
        (thread.status !== "streaming" ||
          (thread.activeTurnId && existingStream.turnId && existingStream.turnId !== thread.activeTurnId))
      ) {
        clearStreamForThread(thread.id);
      }
      const key = thread.parentConversationKey;
      const curSel = untracked(selectedThreadIdByParent)[key];
      if (opts?.select || !curSel) {
        selectedThreadIdByParent.update((cur) =>
          cur[key] === thread.id ? cur : { ...cur, [key]: thread.id },
        );
      }
      if (opts?.select || !untracked(focusedThreadId)) {
        focusedThreadId.set(thread.id);
      }
      if (thread.status !== "error" && untracked(errorByParent)[key]) {
        errorByParent.update((cur) => ({ ...cur, [key]: null }));
      }
    });
  }

  function applyClosedThread(threadId: string, parentConversationKey?: string | null) {
    batch(() => {
      let affectedParent: string | null = parentConversationKey ?? null;
      let removedMsgIds: string[] = [];
      const curMap = untracked(threadsByParent);
      for (const list of Object.values(curMap)) {
        const hit = list.find((t) => t.id === threadId);
        if (hit) {
          removedMsgIds = hit.messages.map((m) => m.id);
          break;
        }
      }
      threadsByParent.update((cur) => {
        const res = removeSideThreadFromMap(cur, threadId, parentConversationKey);
        affectedParent = res.removedFromParent ?? affectedParent;
        return res.next;
      });
      clearStreamForThread(threadId);
      modelOverrideByThread.update((cur) => {
        if (!(threadId in cur)) return cur;
        const next = { ...cur };
        delete next[threadId];
        return next;
      });
      draftByThread.update((cur) => {
        if (!(threadId in cur)) return cur;
        const next = { ...cur };
        delete next[threadId];
        return next;
      });
      if (removedMsgIds.length > 0) {
        attachmentsByMessage.update((cur) => {
          let changed = false;
          const next = { ...cur };
          for (const mid of removedMsgIds) {
            if (mid in next) {
              delete next[mid];
              changed = true;
            }
          }
          return changed ? next : cur;
        });
      }
      if (affectedParent) {
        const pKey = affectedParent;
        const remaining = untracked(threadsByParent)[pKey] ?? EMPTY_THREADS;
        selectedThreadIdByParent.update((cur) => {
          if (cur[pKey] !== threadId) return cur;
          const next = { ...cur };
          if (remaining.length > 0) next[pKey] = remaining[0]!.id;
          else delete next[pKey];
          return next;
        });
      }
      if (untracked(focusedThreadId) === threadId) {
        const remainingAll = untracked(allSideThreads);
        focusedThreadId.set(remainingAll.length > 0 ? remainingAll[0]!.id : null);
      }
    });
  }

  function setError(parentKey: string | null, message: string | null) {
    if (!parentKey) return;
    errorByParent.update((cur) =>
      cur[parentKey] === message ? cur : { ...cur, [parentKey]: message },
    );
  }

  function selectSideThread(threadId: string, parentConversationKey?: string) {
    const map = untracked(threadsByParent);
    let resolvedKey = parentConversationKey ?? null;
    if (resolvedKey && !(map[resolvedKey] ?? EMPTY_THREADS).some((t) => t.id === threadId)) {
      resolvedKey = null;
    }
    if (!resolvedKey) {
      for (const [k, list] of Object.entries(map)) {
        if (list.some((t) => t.id === threadId)) {
          resolvedKey = k;
          break;
        }
      }
    }
    if (!resolvedKey) return;
    batch(() => {
      selectedThreadIdByParent.update((cur) =>
        cur[resolvedKey!] === threadId ? cur : { ...cur, [resolvedKey!]: threadId },
      );
      focusedThreadId.set(threadId);
    });
  }

  function clearSideThreadError(parentConversationKey?: string) {
    const focusedKey = untracked(focusedSideThread)?.parentConversationKey ?? null;
    const key = parentConversationKey ?? focusedKey ?? untracked(deps.activeParentKey);
    setError(key, null);
    if (focusedKey && untracked(deps.activeParentKey) && focusedKey !== untracked(deps.activeParentKey)) {
      setError(untracked(deps.activeParentKey), null);
    }
  }

  /**
   * Handles transient `sideThread.updated`, `sideThread.delta`, and `sideThread.closed` server events.
   * Returns `true` if the event belonged to the `sideThread.*` namespace.
   */
  function ingestServerEvent(type: string, payload: unknown): boolean {
    if (
      type !== "sideThread.updated" &&
      type !== "sideThread.delta" &&
      type !== "sideThread.closed"
    ) {
      return false;
    }
    const p = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
    if (type === "sideThread.updated") {
      const thread = parseSideThread(p.thread);
      if (thread) {
        applyUpdatedThread(thread);
      }
      return true;
    }
    if (type === "sideThread.delta") {
      const threadId = typeof p.threadId === "string" ? p.threadId.trim() : "";
      const textDelta = typeof p.textDelta === "string" ? p.textDelta : "";
      if (!threadId || !textDelta) return true;
      const turnId = typeof p.turnId === "string" ? p.turnId : "";
      const messageId = typeof p.messageId === "string" ? p.messageId : "";
      streamsByThread.update((cur) => {
        const prev = cur[threadId];
        const sameTurn =
          prev &&
          (!turnId || !prev.turnId || prev.turnId === turnId) &&
          (!messageId || !prev.messageId || prev.messageId === messageId);
        return {
          ...cur,
          [threadId]: {
            threadId,
            turnId: turnId || prev?.turnId || "",
            messageId: messageId || prev?.messageId || "",
            text: sameTurn ? prev.text + textDelta : textDelta,
          },
        };
      });
      return true;
    }
    // sideThread.closed
    const threadId = typeof p.threadId === "string" ? p.threadId.trim() : "";
    const parentKey =
      typeof p.parentConversationKey === "string" && p.parentConversationKey.trim()
        ? p.parentConversationKey.trim()
        : null;
    if (threadId) {
      applyClosedThread(threadId, parentKey);
    }
    return true;
  }

  async function listSideThreads(parentConversationKey?: string): Promise<SideThreadDTO[]> {
    const filterKey = parentConversationKey?.trim() || undefined;
    if (deps.isDemoMode()) {
      const map = untracked(threadsByParent);
      return filterKey
        ? [...(map[filterKey] ?? EMPTY_THREADS)]
        : Object.values(map).flat();
    }
    try {
      const res = await deps.callRpc<{ threads?: unknown[] }>(
        "sideThread.list",
        filterKey ? { parentConversationKey: filterKey } : {},
        10_000,
      );
      const parsed = Array.isArray(res?.threads)
        ? res.threads.map(parseSideThread).filter((t): t is SideThreadDTO => t !== null)
        : [];
      batch(() => {
        if (filterKey) {
          threadsByParent.update((cur) => {
            const next = { ...cur };
            const matching = sortSideThreads(
              parsed.filter((t) => t.parentConversationKey === filterKey),
            );
            if (matching.length > 0) next[filterKey] = matching;
            else delete next[filterKey];
            return next;
          });
        } else {
          const grouped: Record<string, SideThreadDTO[]> = {};
          for (const t of parsed) {
            const arr = grouped[t.parentConversationKey] ?? [];
            arr.push(t);
            grouped[t.parentConversationKey] = arr;
          }
          for (const k of Object.keys(grouped)) {
            grouped[k] = sortSideThreads(grouped[k]!);
          }
          threadsByParent.set(grouped);
        }
        // Reconcile streams: keep only streams for still-streaming threads
        const streamingIds = new Set(
          parsed.filter((t) => t.status === "streaming").map((t) => t.id),
        );
        streamsByThread.update((cur) => {
          let changed = false;
          const next: Record<string, SideThreadStreamingOverlay> = {};
          for (const [tid, st] of Object.entries(cur)) {
            if (streamingIds.has(tid)) {
              next[tid] = st;
            } else {
              changed = true;
            }
          }
          return changed ? next : cur;
        });
      });
      return parsed;
    } catch {
      return [];
    }
  }

  async function createSideThread(input?: CreateSideThreadInput): Promise<SideThreadDTO | null> {
    const parentConversationKey =
      input?.parentConversationKey?.trim() || untracked(deps.activeParentKey) || "anna:global";
    setError(parentConversationKey, null);

    if (deps.isDemoMode()) {
      const existing = untracked(threadsByParent)[parentConversationKey] ?? EMPTY_THREADS;
      if (existing.length >= SIDE_THREAD_LIMITS.maxThreadsPerParent) {
        setError(
          parentConversationKey,
          `Maximum side threads (${SIDE_THREAD_LIMITS.maxThreadsPerParent}) reached.`,
        );
        return null;
      }
      const used = new Set(existing.map((t) => t.slotIndex));
      let slotIndex = 1;
      while (used.has(slotIndex)) slotIndex += 1;
      const now = Date.now();
      const thread: SideThreadDTO = {
        id: `demo-side-${demoSeq++}`,
        parentConversationKey,
        slotIndex,
        title: input?.title?.trim() || `Side #${slotIndex}`,
        status: "idle",
        activeTurnId: null,
        lastError: null,
        cliDriver: input?.cliDriver ?? deps.defaultCliDriver(),
        modelId: input?.modelId ?? deps.defaultModelId(),
        messages: [],
        createdAt: now,
        updatedAt: now,
      };
      applyUpdatedThread(thread, { select: true });
      if (input?.cliDriver && input?.modelId?.trim()) {
        modelOverrideByThread.update((cur) => ({
          ...cur,
          [thread.id]: { cliDriver: input.cliDriver!, modelId: input.modelId!.trim() },
        }));
      }
      return thread;
    }

    try {
      const res = await deps.callRpc<{ thread?: unknown }>(
        "sideThread.create",
        {
          parentConversationKey,
          ...(input?.title?.trim() ? { title: input.title.trim() } : {}),
          ...(input?.cliDriver ? { cliDriver: input.cliDriver } : {}),
          ...(input?.modelId?.trim() ? { modelId: input.modelId.trim() } : {}),
        },
        15_000,
      );
      const thread = parseSideThread(res?.thread);
      if (thread) {
        applyUpdatedThread(thread, { select: true });
        if (input?.cliDriver && input?.modelId?.trim()) {
          modelOverrideByThread.update((cur) => ({
            ...cur,
            [thread.id]: { cliDriver: input.cliDriver!, modelId: input.modelId!.trim() },
          }));
        }
      }
      return thread;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(parentConversationKey, msg);
      return null;
    }
  }

  async function sendSideThreadMessage(
    input: SendSideThreadInput,
  ): Promise<SendSideThreadResult | null> {
    const attachments = input.attachments ? [...input.attachments] : [];
    const text = formatSideAttachmentsForPrompt(input.text, attachments);
    if (!text) return null;
    const mergedQuoteText = mergeSideQuotesText(input.quoteText, input.quotes);
    const parentKey = untracked(deps.activeParentKey);
    setError(parentKey, null);

    const effectiveOverride: SideThreadModelOverride | null =
      input.cliDriver && input.modelId?.trim()
        ? { cliDriver: input.cliDriver, modelId: input.modelId.trim() }
        : input.cliDriver
          ? { cliDriver: input.cliDriver, modelId: input.modelId?.trim() ?? "" }
          : (untracked(modelOverrideByThread)[input.threadId] ?? null);

    if (deps.isDemoMode()) {
      const map = untracked(threadsByParent);
      let target: SideThreadDTO | null = null;
      for (const list of Object.values(map)) {
        const hit = list.find((t) => t.id === input.threadId);
        if (hit) {
          target = hit;
          break;
        }
      }
      if (!target) return null;
      const now = Date.now();
      const userMsg: SideMessageDTO = {
        id: `demo-smsg-${demoSeq++}`,
        role: "user",
        text,
        ...(mergedQuoteText ? { quoteText: mergedQuoteText } : {}),
        ...(input.includeParentContext ? { includedParentContext: true } : {}),
        createdAt: now,
      };
      const turnId = `demo-sturn-${demoSeq++}`;
      const replyMsg: SideMessageDTO = {
        id: `demo-smsg-${demoSeq++}`,
        role: "assistant",
        text: `已收到旁白问题：**${input.text.trim() || text}**（演示模式离线回复，不写入主会话历史）。`,
        createdAt: now + 10,
      };
      const updated: SideThreadDTO = {
        ...target,
        ...(effectiveOverride
          ? {
              cliDriver: effectiveOverride.cliDriver,
              modelId: effectiveOverride.modelId || null,
            }
          : {}),
        title:
          target.messages.length === 0
            ? deriveSideThreadAutoTitle(input.text.trim() || text, target.title)
            : target.title,
        status: "idle",
        activeTurnId: null,
        lastError: null,
        messages: [...target.messages, userMsg, replyMsg],
        updatedAt: now + 10,
      };
      batch(() => {
        if (attachments.length > 0) {
          attachmentsByMessage.update((cur) => ({ ...cur, [userMsg.id]: attachments }));
        }
        applyUpdatedThread(updated, { select: true });
      });
      return { thread: updated, message: userMsg, turnId };
    }

    try {
      const res = await deps.callRpc<{
        thread?: unknown;
        message?: unknown;
        turnId?: unknown;
      }>(
        "sideThread.send",
        {
          threadId: input.threadId,
          text,
          ...(mergedQuoteText ? { quoteText: mergedQuoteText } : {}),
          includeParentContext: Boolean(input.includeParentContext),
          ...(typeof input.parentContextLimit === "number"
            ? { parentContextLimit: input.parentContextLimit }
            : {}),
          ...(effectiveOverride ? { cliDriver: effectiveOverride.cliDriver } : {}),
          ...(effectiveOverride?.modelId ? { modelId: effectiveOverride.modelId } : {}),
        },
        30_000,
      );
      const thread = parseSideThread(res?.thread);
      const message = parseSideMessage(res?.message);
      const turnId = typeof res?.turnId === "string" ? res.turnId : "";
      if (thread) {
        batch(() => {
          if (message && attachments.length > 0) {
            attachmentsByMessage.update((cur) => ({ ...cur, [message.id]: attachments }));
          }
          applyUpdatedThread(thread, { select: true });
        });
      }
      if (thread && message) {
        return { thread, message, turnId };
      }
      return null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(parentKey, msg);
      return null;
    }
  }

  async function cancelSideThread(threadId: string): Promise<CancelSideThreadResult | null> {
    if (!threadId) return null;
    if (deps.isDemoMode()) {
      clearStreamForThread(threadId);
      return null;
    }
    try {
      const res = await deps.callRpc<{ cancelled?: unknown; thread?: unknown }>(
        "sideThread.cancel",
        { threadId },
        15_000,
      );
      const thread = parseSideThread(res?.thread);
      if (thread) {
        applyUpdatedThread(thread);
        return { cancelled: Boolean(res?.cancelled), thread };
      }
      clearStreamForThread(threadId);
      return null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(untracked(deps.activeParentKey), msg);
      return null;
    }
  }

  async function closeSideThread(threadId: string): Promise<boolean> {
    if (!threadId) return false;
    // Optimistically remove immediately for instant burn-after-reading UX
    applyClosedThread(threadId);
    if (deps.isDemoMode()) return true;
    try {
      await deps.callRpc<{ closed?: boolean; threadId?: string }>(
        "sideThread.close",
        { threadId },
        15_000,
      );
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Immediately closes and destroys ALL live ephemeral side threads across all conversations
   * (burn-after-reading: wipes all drafts, streams, overrides, and calls `sideThread.close` for each).
   */
  async function closeAllSideThreads(): Promise<number> {
    const ids = untracked(allSideThreads).map((t) => t.id);
    batch(() => {
      threadsByParent.set({});
      streamsByThread.set({});
      selectedThreadIdByParent.set({});
      focusedThreadId.set(null);
      errorByParent.set({});
      modelOverrideByThread.set({});
      draftByThread.set({});
      attachmentsByMessage.set({});
    });
    if (ids.length === 0 || deps.isDemoMode()) return ids.length;
    await Promise.allSettled(
      ids.map((threadId) =>
        deps.callRpc<{ closed?: boolean; threadId?: string }>(
          "sideThread.close",
          { threadId },
          15_000,
        ),
      ),
    );
    return ids.length;
  }

  /**
   * Switches or clears the CLI/model override for a specific side thread (`null` = follow main Agent).
   * - When the thread is still empty (`messages.length === 0`), seamlessly recreates the ephemeral
   *   backend thread on the exact same slot so the daemon binds the chosen `cliDriver` & `modelId`.
   * - When the thread already has messages, preserves history, records the per-thread override, and
   *   forwards `cliDriver` & `modelId` on subsequent `sideThread.send` calls.
   */
  async function setSideThreadModelOverride(
    threadId: string,
    override: SideThreadModelOverride | null,
  ): Promise<SideThreadDTO | null> {
    if (!threadId) return null;
    const map = untracked(threadsByParent);
    let target: SideThreadDTO | null = null;
    for (const list of Object.values(map)) {
      const hit = list.find((t) => t.id === threadId);
      if (hit) {
        target = hit;
        break;
      }
    }
    if (!target || target.status === "streaming") return null;

    if (target.messages.length === 0) {
      const parentKey = target.parentConversationKey;
      await closeSideThread(threadId);
      const recreated = await createSideThread({
        parentConversationKey: parentKey,
        ...(override
          ? {
              cliDriver: override.cliDriver,
              modelId: override.modelId,
            }
          : {}),
      });
      if (recreated) {
        modelOverrideByThread.update((cur) => {
          const next = { ...cur };
          delete next[threadId];
          if (override) {
            next[recreated.id] = { ...override };
          } else {
            delete next[recreated.id];
          }
          return next;
        });
      }
      return recreated;
    }

    const updated: SideThreadDTO = {
      ...target,
      cliDriver: override ? override.cliDriver : deps.defaultCliDriver(),
      modelId: override ? override.modelId : deps.defaultModelId(),
      updatedAt: Date.now(),
    };
    batch(() => {
      modelOverrideByThread.update((cur) => {
        const next = { ...cur };
        if (override) next[threadId] = { ...override };
        else delete next[threadId];
        return next;
      });
      applyUpdatedThread(updated, { select: true });
    });
    return updated;
  }

  return {
    sideThreadsByParent: threadsByParent,
    sideThreadStreams: streamsByThread,
    sideThreadModelOverrides: modelOverrideByThread,
    sideThreadDrafts: draftByThread,
    sideThreadMessageAttachments: attachmentsByMessage,
    allSideThreads,
    activeSideThreads,
    activeSideThreadId,
    activeSideThread,
    activeSideThreadStream,
    activeSideThreadError,
    activeSideThreadModelOverride,
    focusedSideThreadId,
    focusedSideThread,
    focusedSideThreadStream,
    focusedSideThreadError,
    focusedSideThreadModelOverride,
    getSideThreadDraft,
    updateSideThreadDraft,
    stageSideThreadPayload,
    ingestServerEvent,
    listSideThreads,
    createSideThread,
    sendSideThreadMessage,
    setSideThreadModelOverride,
    cancelSideThread,
    closeSideThread,
    closeAllSideThreads,
    selectSideThread,
    clearSideThreadError,
  };
}

export type SideThreadController = ReturnType<typeof createSideThreadController>;
