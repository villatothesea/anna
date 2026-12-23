import {
  Clipboard,
  computed,
  effect,
  Image,
  keymap,
  Overlay,
  Picker,
  platform,
  Scroll,
  signal,
  Text,
  untracked,
  View,
} from "nsh";
import type { ContextMenuEvent, InputRef, PasteEvent, ScrollRef, ViewRef } from "nsh";
import { Input, Tooltip } from "nsh/base";
import annaWordmarkDark from "../assets/anna-wordmark-dark.svg";
import annaWordmarkLight from "../assets/anna-wordmark-light.svg";
import type { AnnaStore } from "../client/annaClient";
import {
  computeOrderedListNewline,
  detectSingleNewlineInsertion,
  osDropToAttachments,
} from "../client/composerBridge";
import { CLI_DISPLAY_NAME } from "../client/defaults";
import { toFileUri } from "../client/localFs";
import {
  formatSideBringBackQuote,
  SIDE_THREAD_LIMITS,
  type SideComposerQuote,
  type SideMessageDTO,
  type SideThreadDTO,
  type SideThreadModelOverride,
  type SideThreadStreamingOverlay,
} from "../client/sideThreadStore";
import type { ChatAttachment, CliDriverId, ModelSelection } from "../client/types";
import { formatModelSelectionSummary } from "../../../../packages/shared/src/model-display";
import { t, type Locale } from "../i18n";
import { glideScroll } from "../theme/glideScroll";
import { HOVER_TRANSITION } from "../theme/motion";
import {
  floatingSurfaceStyle,
  FONT_MONO,
  FONT_SANS,
  fs,
  hexToRgba,
  lh,
  type NordPalette,
  type ThemeMode,
} from "../theme/nord";
import { AnnaSpinner } from "./AnnaSpinner";
import { statusBadgeBoxStyle, statusBadgeTextStyle } from "./Badge";
import { formatModelWithThinking } from "./BriefingBoard";
import {
  AttachmentChip,
  buildClipboardImageAttachment,
  classifyAttachmentKind,
  createComposerInputSync,
  createComposerScrollSync,
  extractPlainPasteText,
  fileToAttachmentResult,
  formatDateTimeHHMM,
  formatQuotePreview,
  hasTooLargePasteFiles,
  inferCaretAfterChange,
  resolveHumanSenderLabel,
  resolvePasteDaemonFallback,
  splicePlainTextAtSelection,
  uriOrPathToAttachment,
  WIN_PATH_RE,
} from "./ChatView";
import { openContextMenu } from "./ContextMenu";
import { ProviderLogo, SolarIcon } from "./Icons";
import {
  createSelectionSnapshotTracker,
  MarkdownMessage,
  normalizeSelectedSnippet,
} from "./MarkdownMessage";
import { ComposerQuoteCapsule } from "./MessageQuotePills";
import { ModelPicker } from "./ModelPicker";

export type SidePillTone = "streaming" | "replied" | "error" | "idle";

export interface SidePillSummary {
  label: string;
  tone: SidePillTone;
  count: number;
}

/**
 * Computes the compact cross-page collapsed navigation pill label and status tone for live `/side` threads.
 */
export function resolveSidePillSummary(
  threads: readonly SideThreadDTO[],
  activeThread: SideThreadDTO | null,
  locale: Locale,
): SidePillSummary | null {
  if (threads.length === 0) return null;
  const anyStreaming = threads.some((th) => th.status === "streaming");
  if (anyStreaming) {
    return {
      label: t(locale, "sideThread.pillStreaming"),
      tone: "streaming",
      count: threads.length,
    };
  }
  const anyError =
    activeThread?.status === "error" || threads.some((th) => th.status === "error");
  if (anyError) {
    return {
      label: t(locale, "sideThread.pillError"),
      tone: "error",
      count: threads.length,
    };
  }
  const anyReplied = threads.some((th) =>
    th.messages.some((m) => m.role === "assistant" && !m.error && m.text.trim().length > 0),
  );
  if (anyReplied) {
    return {
      label: t(locale, "sideThread.pillReplied"),
      tone: "replied",
      count: threads.length,
    };
  }
  const slot = activeThread?.slotIndex ?? threads[0]!.slotIndex;
  return {
    label: t(locale, "sideThread.pillIdle", { slot }),
    tone: "idle",
    count: threads.length,
  };
}

function findLatestBringBackReply(thread: SideThreadDTO | null): SideMessageDTO | null {
  if (!thread) return null;
  for (let i = thread.messages.length - 1; i >= 0; i--) {
    const m = thread.messages[i]!;
    if (m.role === "assistant" && !m.error && m.text.trim().length > 0) {
      return m;
    }
  }
  return null;
}

export function isDefaultSideThreadTitle(thread: SideThreadDTO): boolean {
  const title = thread.title.trim();
  return title === `Side #${thread.slotIndex}` || title === `旁白 #${thread.slotIndex}`;
}

/**
 * Returns true when at least one side thread has real conversation content or live activity
 * (sent messages, active streaming, or error), as opposed to a freshly opened empty slot.
 */
export function hasActiveSideChatContent(threads: readonly SideThreadDTO[]): boolean {
  return threads.some(
    (th) =>
      th.messages.length > 0 ||
      th.status === "streaming" ||
      th.status === "error",
  );
}

/**
 * Resolves the collapse button / tooltip i18n key:
 * - Active thread(s) with messages/streaming/error -> "Collapse to top bar (Esc) · Keep chat"
 * - Empty 0-message slot -> plain "Collapse SideChat (Esc)" (avoids misleading "keep chat" copy)
 */
export function resolveSideCollapseA11yKey(
  threads: readonly SideThreadDTO[],
): "sideThread.minimizeA11y" | "sideThread.collapseEmptyA11y" {
  return hasActiveSideChatContent(threads)
    ? "sideThread.minimizeA11y"
    : "sideThread.collapseEmptyA11y";
}

function resolveParentConversationLabel(store: AnnaStore, parentKey: string): string {
  if (parentKey === "anna:global") return "ANNA";
  if (parentKey.startsWith("subagent:") || parentKey.startsWith("sub_agent:")) {
    const subId = parentKey.replace(/^sub_?agent:/, "");
    for (const proj of store.projects()) {
      const hit = proj.agents.find((a) => a.id === subId);
      if (hit) return hit.code || hit.taskTitle || subId;
    }
    return subId;
  }
  if (parentKey.startsWith("project:")) {
    const pid = parentKey.slice("project:".length);
    const hit = store.projects().find((p) => p.id === pid);
    return hit?.name ?? pid;
  }
  return parentKey;
}

export interface SideChatPaneProps {
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
}

let sideAttSeq = 1;
let sideQuoteSeq = 1;

/**
 * RightPane full-height ephemeral `/side` pure-chat panel (`C-248`):
 * - Parallel side threads (`#1`, `#2`, ...) with per-tab burn-close (`×`) and `+` create
 * - Full-featured Composer (auto-growing multiline input, plain & image paste, file picker, OS file
 *   drop, quote capsules, attachment chips, parent-context toggle, full dual-column ModelPicker)
 * - Cross-page collapsed navigation: minimizing / switching RightPane / switching tabs / pressing Esc
 *   shrinks into the TopBar nav pill without destroying threads; closing (`×`) destroys immediately.
 */
export function SideChatPane(props: SideChatPaneProps) {
  const { store } = props;
  const locale = () => store.locale();
  const basePath = () => store.activeProject().path || undefined;

  const threads = () => store.allSideThreads();
  const activeThread = () => store.focusedSideThread();
  const activeStream = (): SideThreadStreamingOverlay | null => store.focusedSideThreadStream();
  const activeError = () => store.focusedSideThreadError();

  const currentDraft = computed(() => store.getSideThreadDraft(activeThread()?.id));

  const composerFocused = signal(false);
  const osFileDragOver = signal(false);
  const modelPopoverOpen = signal(false);
  const pendingModelOverride = signal<SideThreadModelOverride | null>(null);
  const attachmentError = signal<string | null>(null);
  const pastingImageCount = signal(0);
  const composerComposing = signal(false);
  const composerSelection = signal<{ start: number; end: number }>({ start: 0, end: 0 });
  const activePasteTasks = new Set<Promise<unknown>>();

  let lastPasteAt = 0;
  let scrollRef: ScrollRef | null = null;
  let inputRef: InputRef | null = null;
  let modelBtnRef: ViewRef | null = null;

  const inputSync = createComposerInputSync("");
  const composerScrollSync = createComposerScrollSync(() => ({
    lineHeight: lh(21),
    minLines: 1,
    maxLines: 6,
  }));

  const setComposerSelection = (start: number, end: number) => {
    composerSelection.set({ start, end });
  };

  // Sync local inputSync buffer whenever the focused thread switches or staged payload changes
  let syncedThreadId: string | null = null;
  effect(() => {
    const tid = activeThread()?.id ?? null;
    const storedText = currentDraft().text;
    untracked(() => {
      if (tid !== syncedThreadId) {
        syncedThreadId = tid;
        attachmentError.set(null);
        inputSync.setProgrammatic(storedText);
        if (storedText.length === 0) {
          composerScrollSync.resetScroll();
        }
        setComposerSelection(storedText.length, storedText.length);
      } else if (storedText !== inputSync.draft()) {
        inputSync.setProgrammatic(storedText);
        if (storedText.length === 0) {
          composerScrollSync.resetScroll();
        }
      }
    });
  });

  // Focus Composer input when SideChat is explicitly opened / focused
  let lastSeenFocusSeq = untracked(store.sideChatFocusSeq);
  effect(() => {
    const seq = store.sideChatFocusSeq();
    const isOpen = store.sideChatOpen();
    if (!isOpen || seq === lastSeenFocusSeq) return;
    lastSeenFocusSeq = seq;
    queueMicrotask(() => {
      try {
        inputRef?.focus();
      } catch {
        // ref may not be attached yet
      }
    });
  });

  // Esc collapses SideChat into TopBar nav pill (never destroys); closes model popover first if open
  effect(() => {
    if (!store.sideChatOpen()) return;
    try {
      return keymap.bind(
        {
          escape: () => {
            if (untracked(modelPopoverOpen)) {
              modelPopoverOpen.set(false);
              return;
            }
            store.collapseSideChatPane();
          },
        },
        { when: "always", overFocused: true },
      );
    } catch {
      return undefined;
    }
  });

  const activeOverride = computed<SideThreadModelOverride | null>(() => {
    const cur = activeThread();
    if (!cur) return pendingModelOverride();
    return store.focusedSideThreadModelOverride();
  });

  const resolveModelLabel = (cli: CliDriverId, modelId: string | null | undefined): string => {
    const prov = store.providerById(cli);
    const spec = modelId ? prov?.models.find((m) => m.id === modelId) : undefined;
    if (spec?.label) return spec.label;
    if (modelId?.trim()) {
      return formatModelSelectionSummary({
        modelId: modelId.trim(),
        fallbackName: CLI_DISPLAY_NAME[cli] ?? cli,
      });
    }
    return CLI_DISPLAY_NAME[cli] ?? cli;
  };

  const mainAgentModelLabel = computed<string>(() => {
    const sel = store.activeModelSelection();
    return resolveModelLabel(sel.cli, sel.modelId);
  });

  const effectivePickerSelection = computed<ModelSelection>(() => {
    const main = store.activeModelSelection();
    const ov = activeOverride();
    if (!ov) return main;
    const prov = store.providerById(ov.cliDriver);
    return {
      cli: ov.cliDriver,
      modelId: ov.modelId || prov?.defaultModelId || main.modelId,
      thinking: prov?.defaultThinking ?? main.thinking,
      context: prov?.defaultContext ?? main.context,
      fast: prov?.defaultFast ?? main.fast,
    };
  });

  const capsuleModelLabel = computed<string>(() => {
    const ov = activeOverride();
    if (!ov) return t(locale(), "sideThread.modelFollowMain");
    return resolveModelLabel(ov.cliDriver, ov.modelId);
  });

  const activeMessages = computed<SideMessageDTO[]>(() => activeThread()?.messages ?? []);

  const isActiveStreaming = computed<boolean>(() => {
    const cur = activeThread();
    if (!cur) return false;
    return cur.status === "streaming" || Boolean(activeStream()?.text);
  });

  const activeStreamText = computed<string>(() => activeStream()?.text ?? "");

  const latestReply = computed<SideMessageDTO | null>(() =>
    findLatestBringBackReply(activeThread()),
  );

  const assistantHeaderMeta = computed<{ cliId: CliDriverId; metaText: string }>(() => {
    const sel = effectivePickerSelection();
    const cur = activeThread();
    const cliId = (cur?.cliDriver as CliDriverId | undefined) ?? sel.cli;
    const rawModelId = cur?.modelId || sel.modelId;
    const prov = store.providerById(cliId);
    const spec = rawModelId ? prov?.models.find((m) => m.id === rawModelId) : undefined;
    const metaText =
      formatModelWithThinking(rawModelId, sel.thinking, spec?.label) ||
      resolveModelLabel(cliId, rawModelId);
    return { cliId, metaText };
  });

  const humanSenderLabel = computed<string>(() =>
    resolveHumanSenderLabel(store.settings().userName),
  );

  const canCreateMore = computed<boolean>(() => {
    const parentKey = store.activeSideThreadParentKey() ?? "anna:global";
    const parentCount = threads().filter((th) => th.parentConversationKey === parentKey).length;
    return (
      parentCount < SIDE_THREAD_LIMITS.maxThreadsPerParent &&
      threads().length < SIDE_THREAD_LIMITS.maxTotalThreads
    );
  });

  const bannerError = computed<string | null>(
    () => activeError() || activeThread()?.lastError || null,
  );

  const hasComposerPayload = computed<boolean>(
    () =>
      inputSync.draft().trim().length > 0 ||
      currentDraft().attachments.length > 0,
  );

  const focusedThreadCrossOrigin = computed<{ key: string; label: string } | null>(() => {
    const cur = activeThread();
    const curParent = store.activeSideThreadParentKey();
    if (!cur || !curParent || cur.parentConversationKey === curParent) return null;
    return {
      key: cur.parentConversationKey,
      label: resolveParentConversationLabel(store, cur.parentConversationKey),
    };
  });

  // Scroll transcript to bottom whenever messages or live streaming chunks arrive
  effect(() => {
    if (!store.sideChatOpen()) return;
    const msgLen = activeMessages().length;
    const streamLen = activeStreamText().length;
    const tid = activeThread()?.id ?? "";
    if (!tid && msgLen === 0 && streamLen === 0) return;
    queueMicrotask(() => {
      try {
        scrollRef?.scrollTo({ y: 999_999, animated: false });
      } catch {
        // ignore if unmounted
      }
    });
  });

  const updateDraftForActive = (
    updater: (prev: ReturnType<typeof store.getSideThreadDraft>) => ReturnType<typeof store.getSideThreadDraft>,
  ) => {
    const cur = untracked(activeThread);
    if (!cur) return;
    store.updateSideThreadDraft(cur.id, updater);
  };

  const appendAttachments = (items: ChatAttachment[]) => {
    if (items.length === 0) return;
    updateDraftForActive((prev) => {
      const seenPaths = new Set(prev.attachments.map((a) => a.path).filter(Boolean));
      const next = [...prev.attachments];
      for (const item of items) {
        if (item.path && seenPaths.has(item.path)) continue;
        if (item.path) seenPaths.add(item.path);
        next.push(item);
      }
      return { ...prev, attachments: next };
    });
  };

  const removeAttachment = (attId: string) => {
    updateDraftForActive((prev) => ({
      ...prev,
      attachments: prev.attachments.filter((a) => a.id !== attId),
    }));
  };

  const addQuoteToSideComposer = (rawText: string, sender?: string) => {
    const cleaned = formatSideBringBackQuote(rawText);
    if (!cleaned) return;
    updateDraftForActive((prev) => ({
      ...prev,
      quotes: [
        ...prev.quotes,
        {
          id: `sq-${Date.now()}-${sideQuoteSeq++}`,
          text: cleaned,
          ...(sender ? { sender } : {}),
        },
      ],
    }));
    queueMicrotask(() => inputRef?.focus());
  };

  const removeQuoteFromSideComposer = (quoteId: string) => {
    updateDraftForActive((prev) => ({
      ...prev,
      quotes: prev.quotes.filter((q) => q.id !== quoteId),
    }));
  };

  const trackPasteTask = (task: Promise<unknown>) => {
    activePasteTasks.add(task);
    pastingImageCount.update((n) => n + 1);
    void task.finally(() => {
      activePasteTasks.delete(task);
      pastingImageCount.update((n) => Math.max(0, n - 1));
    });
  };

  const maybeUploadInlineAttachments = async (
    items: ChatAttachment[],
  ): Promise<{ attachments: ChatAttachment[]; errors: string[] }> => {
    const uploadFn = store.uploadAttachment;
    if (typeof uploadFn !== "function" || items.length === 0) {
      return { attachments: items, errors: [] };
    }
    const attachments: ChatAttachment[] = [];
    const errors: string[] = [];
    for (const att of items) {
      const shouldUpload = att.kind === "image" && Boolean(att.dataUrl) && !att.path;
      if (!shouldUpload) {
        attachments.push(att);
        continue;
      }
      try {
        attachments.push(await uploadFn(att));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/exceeds\s+\d+\s*MiB|ATTACHMENT_TOO_LARGE/i.test(msg)) {
          errors.push(t(locale(), "composer.attachPasteTooLarge"));
        } else {
          attachments.push(att);
        }
      }
    }
    return { attachments, errors };
  };

  const handlePickFiles = async () => {
    try {
      const picked = await Picker.pickFiles({ multiple: true });
      if (!picked || picked.length === 0) return;
      const built: ChatAttachment[] = [];
      const errors: string[] = [];
      for (const item of picked) {
        if (item.file) {
          const res = await fileToAttachmentResult(item.file, item.name, locale());
          if (res.attachment) built.push(res.attachment);
          if (res.error) errors.push(res.error);
        } else {
          const kind = classifyAttachmentKind(item.name, item.type);
          if (kind === "image") {
            errors.push(t(locale(), "composer.attachReadFailed", { name: item.name }));
          } else {
            built.push({
              id: `satt-${Date.now()}-${sideAttSeq++}`,
              name: item.name,
              kind,
              mimeType: item.type || "application/octet-stream",
              sizeBytes: item.size,
            });
          }
        }
      }
      const uploaded = await maybeUploadInlineAttachments(built);
      if (uploaded.attachments.length > 0) appendAttachments(uploaded.attachments);
      const allErrors = [...errors, ...uploaded.errors];
      attachmentError.set(allErrors.length > 0 ? allErrors.join(" ") : null);
    } catch {
      // User cancelled or picker unavailable
    }
  };

  const tryReadDaemonClipboardImage = (showTooLargeOnMiss: boolean) => {
    const task = (async () => {
      try {
        const res = await store.readClipboardImage();
        if (res?.found && res.path) {
          let fallbackPreviewUrl: string | undefined;
          if (!res.previewUrl) {
            const localPreview = await store.readLocalImagePreview(res.path);
            fallbackPreviewUrl = localPreview?.dataUrl || toFileUri(res.path);
          }
          const att = buildClipboardImageAttachment(res, fallbackPreviewUrl);
          if (att) {
            attachmentError.set(null);
            appendAttachments([att]);
            return;
          }
        }
      } catch {
        // Fall through
      }
      if (showTooLargeOnMiss) {
        attachmentError.set(t(locale(), "composer.attachPasteTooLarge"));
      }
    })();
    trackPasteTask(task);
  };

  const handlePaste = (e: PasteEvent) => {
    const tooLarge = hasTooLargePasteFiles(e);
    if (e.files && e.files.length > 0) {
      const task = Promise.all(
        e.files.map((f, idx) =>
          fileToAttachmentResult(
            f,
            f.name || `screenshot-${Date.now()}-${idx + 1}.png`,
            locale(),
          ),
        ),
      ).then(async (results) => {
        const built: ChatAttachment[] = [];
        const errors: string[] = [];
        for (const r of results) {
          if (r.attachment) built.push(r.attachment);
          if (r.error) errors.push(r.error);
        }
        const uploaded = await maybeUploadInlineAttachments(built);
        if (uploaded.attachments.length > 0) appendAttachments(uploaded.attachments);
        const allErrors = [...errors, ...uploaded.errors];
        const builtImageCount = uploaded.attachments.filter((a) => a.kind === "image").length;
        const fallbackMode = resolvePasteDaemonFallback({
          fileCount: e.files.length,
          builtImageCount,
          hasTooLarge: tooLarge,
          hasUris: Boolean(e.uris && e.uris.length > 0),
          hasText: Boolean((e.text ?? "").trim()),
          hasHtml: Boolean((e.html ?? "").trim()),
        });
        if (fallbackMode === "fallback_too_large") {
          attachmentError.set(null);
          tryReadDaemonClipboardImage(true);
        } else if (allErrors.length > 0) {
          attachmentError.set(allErrors.join(" "));
        } else {
          attachmentError.set(null);
        }
      });
      trackPasteTask(task);
      return;
    }

    if (tooLarge) {
      attachmentError.set(null);
      tryReadDaemonClipboardImage(true);
      return;
    }

    if (e.uris && e.uris.length > 0) {
      attachmentError.set(null);
      appendAttachments(e.uris.map((u) => uriOrPathToAttachment(u)));
      return;
    }

    const trimmed = (e.text ?? "").trim().replace(/^"(.*)"$/, "$1");
    if (trimmed && WIN_PATH_RE.test(trimmed)) {
      attachmentError.set(null);
      appendAttachments([uriOrPathToAttachment(trimmed)]);
      return;
    }

    const plainText = extractPlainPasteText(e);
    if (plainText.length > 0) {
      const cur = untracked(inputSync.draft);
      const sel = untracked(composerSelection);
      const spliced = splicePlainTextAtSelection(cur, plainText, sel);
      if (inputRef && typeof inputRef.insertText === "function") {
        inputRef.insertText(plainText);
      } else {
        inputSync.setProgrammatic(spliced.value);
        updateDraftForActive((prev) => ({ ...prev, text: spliced.value }));
        setComposerSelection(spliced.caret, spliced.caret);
        inputRef?.setSelection(spliced.caret, spliced.caret);
        queueMicrotask(() => inputRef?.setSelection(spliced.caret, spliced.caret));
      }
      return;
    }

    const fallbackMode = resolvePasteDaemonFallback({
      fileCount: 0,
      builtImageCount: 0,
      hasTooLarge: false,
      hasUris: false,
      hasText: Boolean(trimmed),
      hasHtml: Boolean((e.html ?? "").trim()),
    });
    if (fallbackMode === "silent") {
      tryReadDaemonClipboardImage(false);
    }
  };

  const handlePickModel = (override: SideThreadModelOverride | null) => {
    modelPopoverOpen.set(false);
    const cur = untracked(activeThread);
    if (!cur) {
      pendingModelOverride.set(override);
      return;
    }
    if (cur.status === "streaming") return;
    void store.setSideThreadModelOverride(cur.id, override);
  };

  const handleBringBackText = (rawText: string) => {
    const cur = untracked(activeThread);
    const cleaned = formatSideBringBackQuote(rawText);
    if (!cleaned) return;
    const slot = cur?.slotIndex ?? 1;
    const senderLabel = t(untracked(locale), "sideThread.quoteSender", { slot });
    store.queueComposerQuote(cleaned, senderLabel);
    if (untracked(store.centerTab) !== "chat") {
      store.centerTab.set("chat");
    }
  };

  const dispatchSideSend = () => {
    const cur = untracked(activeThread);
    if (!cur || cur.status === "streaming") return;
    const text = untracked(inputSync.draft).trim();
    const draftState = untracked(currentDraft);
    if (!text && draftState.attachments.length === 0) return;
    const ov = untracked(activeOverride);

    inputSync.setProgrammatic("");
    composerScrollSync.resetScroll();
    setComposerSelection(0, 0);
    attachmentError.set(null);
    store.updateSideThreadDraft(cur.id, (prev) => ({
      ...prev,
      text: "",
      quotes: [],
      attachments: [],
    }));

    void store.sendSideThreadMessage({
      threadId: cur.id,
      text,
      quotes: draftState.quotes,
      attachments: draftState.attachments,
      includeParentContext: draftState.includeParentContext,
      ...(ov ? { cliDriver: ov.cliDriver, modelId: ov.modelId } : {}),
    });
  };

  const handleSideSend = () => {
    if (activePasteTasks.size > 0) {
      void Promise.allSettled([...activePasteTasks]).then(() => dispatchSideSend());
      return;
    }
    dispatchSideSend();
  };

  const handleCreateThread = async () => {
    if (!untracked(canCreateMore)) return;
    const ov = untracked(pendingModelOverride);
    pendingModelOverride.set(null);
    const parentKey = untracked(store.activeSideThreadParentKey) || "anna:global";
    await store.createSideThread({
      parentConversationKey: parentKey,
      ...(ov ? { cliDriver: ov.cliDriver, modelId: ov.modelId } : {}),
    });
    queueMicrotask(() => inputRef?.focus());
  };

  const jumpToParentOrigin = (parentKey: string) => {
    if (parentKey === "anna:global") {
      store.selectGlobalAnna();
      return;
    }
    if (parentKey.startsWith("subagent:") || parentKey.startsWith("sub_agent:")) {
      const subId = parentKey.replace(/^sub_?agent:/, "");
      for (const proj of store.projects()) {
        if (proj.agents.some((a) => a.id === subId)) {
          store.selectSubAgent(proj.id, subId);
          return;
        }
      }
    }
  };

  return (
    <View
      testID="side-chat-pane"
      style={{
        flex: 1,
        minHeight: 0,
        flexDirection: "column",
        backgroundColor: props.palette().bgFloatingPane,
      }}
    >
      {/* Top Parallel Thread Strip: #1 / #2 / + New (+ cross-origin jump chip) */}
      <View
        testID="side-pane-tabs-bar"
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: 6,
          borderBottomWidth: 1,
          borderBottomColor: props.palette().lineSubtle,
          flexShrink: 0,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            flexWrap: "wrap",
            flex: 1,
            minWidth: 0,
          }}
        >
          <Each of={threads()} key={(th) => th.id}>
            {(thAcc) => (
              <SideChatTabPill
                thread={thAcc}
                active={() => activeThread()?.id === thAcc().id}
                visible={() => store.sideChatOpen()}
                palette={props.palette}
                locale={locale}
                onSelect={() => store.selectSideThread(thAcc().id, thAcc().parentConversationKey)}
                onClose={() => void store.closeSideChatThread(thAcc().id)}
              />
            )}
          </Each>

          {/* `+` New Parallel Side Thread Button */}
          <View
            role="button"
            testID="side-pane-new-btn"
            accessibilityLabel={t(locale(), "sideThread.newThreadA11y")}
            accessibilityState={{ disabled: !canCreateMore() }}
            tooltip={
              <Tooltip
                placement="bottom"
                offset={6}
                delay={220}
                style={{
                  ...floatingSurfaceStyle(props.palette()),
                  borderRadius: props.palette().radius.sm,
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                }}
              >
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                  {t(locale(), "sideThread.newThreadA11y")}
                </Text>
              </Tooltip>
            }
            onPress={() => void handleCreateThread()}
            hoverStyle={
              canCreateMore()
                ? {
                    backgroundColor: props.palette().bgHover,
                    borderColor: props.palette().lineDefault,
                  }
                : undefined
            }
            style={{
              ...HOVER_TRANSITION,
              width: 26,
              height: 26,
              borderRadius: props.palette().radius.md,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
              backgroundColor: "transparent",
              alignItems: "center",
              justifyContent: "center",
              opacity: canCreateMore() ? 1 : 0.4,
              cursor: canCreateMore() ? "pointer" : "default",
              flexShrink: 0,
            }}
          >
            <SolarIcon name="plus" size={13} color={props.palette().textSecondary} />
          </View>
        </View>

        <If when={focusedThreadCrossOrigin()}>
          {(originAcc) => (
            <View
              role="button"
              testID="side-pane-origin-badge"
              accessibilityLabel={t(locale(), "sideThread.originJumpA11y", { name: originAcc().label })}
              onPress={() => jumpToParentOrigin(originAcc().key)}
              hoverStyle={{
                backgroundColor: props.palette().bgHover,
                borderColor: props.palette().lineDefault,
              }}
              style={{
                ...HOVER_TRANSITION,
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                height: 24,
                paddingHorizontal: 8,
                borderRadius: props.palette().radius.md,
                backgroundColor: props.palette().bgSurface,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              <SolarIcon name="arrow-left" size={10} color={props.palette().textMuted} />
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  fontWeight: "500",
                  color: props.palette().textSecondary,
                  maxWidth: 96,
                  numberOfLines: 1,
                }}
              >
                {originAcc().label}
              </Text>
            </View>
          )}
        </If>
      </View>

      {/* Optional Error Banner */}
      <If when={bannerError()}>
        {(errAcc) => (
          <View
            testID="side-pane-error"
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              paddingHorizontal: 12,
              paddingVertical: 6,
              backgroundColor: props.palette().redTint,
              borderBottomWidth: 1,
              borderBottomColor: props.palette().lineSubtle,
              flexShrink: 0,
            }}
          >
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11.5),
                color: props.palette().redText,
                flex: 1,
                minWidth: 0,
                numberOfLines: 2,
              }}
            >
              {errAcc()}
            </Text>
            <View
              role="button"
              testID="side-pane-error-dismiss"
              onPress={() => store.clearSideThreadError()}
              hoverStyle={{ opacity: 0.75 }}
              style={{ padding: 2, cursor: "pointer", flexShrink: 0 }}
            >
              <SolarIcon name="close" size={11} color={props.palette().redText} />
            </View>
          </View>
        )}
      </If>

      {/* Full-Height Scrollable Transcript Area */}
      <Scroll
        ref={(el) => {
          scrollRef = el;
        }}
        {...glideScroll()}
        testID="side-pane-scroll"
        style={{
          flex: 1,
          minHeight: 0,
          width: "100%",
        }}
        contentStyle={{
          paddingHorizontal: 14,
          paddingVertical: 14,
          gap: 12,
        }}
      >
        <If when={activeMessages().length === 0 && !isActiveStreaming()}>
          <View
            testID="side-pane-empty"
            style={{
              paddingVertical: 36,
              paddingHorizontal: 16,
              alignItems: "center",
              justifyContent: "center",
              gap: 10,
            }}
          >
            <View
              style={{
                width: 36,
                height: 36,
                borderRadius: props.palette().radius.md,
                backgroundColor: props.palette().bgSurface,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <SolarIcon name="chat" size={16} color={props.palette().textSecondary} />
            </View>
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(13),
                fontWeight: "600",
                color: props.palette().textPrimary,
                textAlign: "center",
              }}
            >
              {t(locale(), "sideThread.paneHeader")}
            </Text>
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(12),
                lineHeight: lh(18),
                color: props.palette().textMuted,
                textAlign: "center",
                maxWidth: 320,
              }}
            >
              {t(locale(), "sideThread.emptyHint")}
            </Text>
          </View>
        </If>

        <Each of={activeMessages()} key={(m) => m.id}>
          {(msgAcc) => (
            <SideChatMessageRow
              msg={msgAcc}
              attachments={() => store.sideThreadMessageAttachments()[msgAcc().id] ?? []}
              isLatestReply={() => latestReply()?.id === msgAcc().id}
              humanSender={humanSenderLabel}
              assistantMeta={assistantHeaderMeta}
              store={store}
              palette={props.palette}
              themeMode={props.themeMode}
              locale={locale}
              basePath={basePath}
              onQuote={(txt, sender) => addQuoteToSideComposer(txt, sender)}
              onBringBack={(txt) => handleBringBackText(txt)}
            />
          )}
        </Each>

        {/* Live Streaming Assistant Delta (borderless, aligned 1:1 with main ChatView) */}
        <If when={isActiveStreaming()}>
          <View
            testID="side-pane-streaming"
            style={{
              flexDirection: "column",
              gap: 6,
              paddingHorizontal: 12,
              paddingVertical: 9,
              backgroundColor: "transparent",
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
              <Image
                accessibilityLabel="ANNA"
                src={props.themeMode() === "dark" ? annaWordmarkDark : annaWordmarkLight}
                style={{ width: 48, height: 12, objectFit: "contain", flexShrink: 0 }}
              />
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <ProviderLogo id={assistantHeaderMeta().cliId} size={12} />
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(12),
                    color: props.palette().textMuted,
                  }}
                >
                  {assistantHeaderMeta().metaText}
                </Text>
              </View>
            </View>
            <If
              when={activeStreamText().length > 0}
              else={
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2 }}>
                  <AnnaSpinner size={12} active={store.sideChatOpen} />
                  <Text
                    testID="side-pane-thinking"
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(12.5),
                      color: props.palette().textMuted,
                    }}
                  >
                    {t(locale(), "sideThread.thinking")}
                  </Text>
                </View>
              }
            >
              <View style={{ marginTop: 2 }}>
                <MarkdownMessage
                  testID="side-pane-streaming-md"
                  markdown={activeStreamText}
                  store={store}
                  palette={props.palette}
                  themeMode={props.themeMode}
                  locale={locale}
                  basePath={basePath}
                />
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <AnnaSpinner size={10} active={store.sideChatOpen} />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    color: props.palette().textFaint,
                  }}
                >
                  {t(locale(), "sideThread.pillStreaming")}
                </Text>
              </View>
            </If>
          </View>
        </If>
      </Scroll>

      {/* Bottom Full Composer Dock (borderless top, 1:1 aligned with main ChatView Composer) */}
      <View
        testID="side-composer-dock"
        style={{
          paddingHorizontal: 12,
          paddingTop: 6,
          paddingBottom: 12,
          backgroundColor: props.palette().bgFloatingPane,
          flexShrink: 0,
        }}
      >
        {/* Full Composer Card (Parity with main ANNA Composer: drag-drop, quotes, attachments, auto-growing multiline input, full ModelPicker) */}
        <View
          testID="side-composer-panel"
          onFileDragEnter={() => osFileDragOver.set(true)}
          onFileDragLeave={() => osFileDragOver.set(false)}
          onFileDrop={(e) => {
            osFileDragOver.set(false);
            if (e.uris.length === 0) return;
            void osDropToAttachments(e.uris).then((built) => appendAttachments(built));
          }}
          style={{
            position: "relative",
            width: "100%",
            backgroundColor:
              props.palette().mode === "light"
                ? props.palette().bgSurface
                : props.palette().bgElevated,
            borderWidth: 1,
            borderColor:
              composerFocused() || osFileDragOver()
                ? props.palette().accentBar
                : props.palette().lineDefault,
            borderRadius: props.palette().radius.lg,
            boxShadow: props.palette().shadowCard,
            flexDirection: "column",
          }}
        >
          {/* Accent Drop Outline during OS File Drag */}
          <If when={osFileDragOver()}>
            <View
              testID="side-composer-drop-outline"
              style={{
                pointerEvents: "none",
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                borderWidth: 1,
                borderColor: props.palette().accentBar,
                borderRadius: props.palette().radius.lg,
                zIndex: 2,
              }}
            />
          </If>

          {/* Quote Capsules Strip */}
          <If when={currentDraft().quotes.length > 0}>
            <View
              testID="side-composer-quotes-bar"
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 10,
                paddingTop: 8,
                paddingBottom: 2,
              }}
            >
              <Each of={currentDraft().quotes} key={(q) => q.id}>
                {(qAcc) => (
                  <ComposerQuoteCapsule
                    quote={qAcc}
                    previewText={() => formatQuotePreview(qAcc().text)}
                    store={store}
                    palette={props.palette}
                    themeMode={props.themeMode}
                    locale={locale}
                    basePath={basePath}
                    onRemove={removeQuoteFromSideComposer}
                  />
                )}
              </Each>
            </View>
          </If>

          {/* Attachment Validation Warning Banner */}
          <If when={attachmentError()}>
            {(errText) => (
              <View
                testID="side-composer-attachment-error"
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  backgroundColor: props.palette().redTint,
                  borderBottomWidth: 1,
                  borderBottomColor: props.palette().lineSubtle,
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11.5),
                    color: props.palette().redText,
                    flex: 1,
                    minWidth: 0,
                  }}
                >
                  {errText()}
                </Text>
                <View
                  role="button"
                  testID="side-composer-attachment-error-dismiss"
                  onPress={() => attachmentError.set(null)}
                  hoverStyle={{ opacity: 0.8 }}
                  style={{ ...HOVER_TRANSITION, padding: 2, cursor: "pointer" }}
                >
                  <SolarIcon name="close" size={11} color={props.palette().redText} />
                </View>
              </View>
            )}
          </If>

          {/* Attachment Chips Strip */}
          <If when={currentDraft().attachments.length > 0 || pastingImageCount() > 0}>
            <View
              testID="side-composer-attachments-bar"
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 10,
                paddingTop: 8,
                paddingBottom: 2,
              }}
            >
              <Each of={currentDraft().attachments} key={(a) => a.id}>
                {(attAcc) => (
                  <AttachmentChip
                    att={attAcc}
                    store={store}
                    palette={props.palette}
                    removable
                    chipTestID={`side-composer-att-chip-${attAcc().id}`}
                    removeTestID={`side-composer-att-remove-${attAcc().id}`}
                    removeA11y={t(locale(), "composer.attachRemoveA11y")}
                    onPreview={() => void store.previewAttachment(attAcc())}
                    onRemove={() => removeAttachment(attAcc().id)}
                  />
                )}
              </Each>
              <If when={pastingImageCount() > 0}>
                <View
                  testID="side-composer-attaching-indicator"
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    backgroundColor: props.palette().bgSurface,
                    borderWidth: 1,
                    borderColor: props.palette().lineSubtle,
                    borderRadius: props.palette().radius.sm,
                  }}
                >
                  <AnnaSpinner size={11} active={store.sideChatOpen} />
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
                    {t(locale(), "composer.attachingImage")}
                  </Text>
                </View>
              </If>
            </View>
          </If>

          {/* Auto-growing Multiline Input Scroll */}
          <View style={{ paddingHorizontal: 11, paddingTop: 9, paddingBottom: 5 }}>
            <Scroll
              ref={(el) => {
                composerScrollSync.attachScrollRef(el);
              }}
              testID="side-composer-scroll"
              {...glideScroll()}
              scrollbar={composerScrollSync.canScroll()}
              onScroll={(e) => {
                composerScrollSync.onUserScroll(e.offset.y);
              }}
              style={{
                height: composerScrollSync.viewportHeight(),
              }}
            >
              <Input
                ref={(el) => {
                  inputRef = el;
                }}
                testID="side-composer-input"
                multiline
                scrollbar={false}
                value={inputSync.nativeValueProp()}
                placeholder={t(locale(), "sideThread.inputPlaceholder")}
                pasteBehavior="report"
                submitBehavior="submit"
                onFocus={() => composerFocused.set(true)}
                onBlur={() => composerFocused.set(false)}
                onSelectionChange={(e) => setComposerSelection(e.start, e.end)}
                onCompositionChange={(e) => composerComposing.set(e.composing)}
                onContentSizeChange={(e) => {
                  const sel = untracked(composerSelection);
                  const curText = untracked(inputSync.draft);
                  if (curText.length === 0 && !untracked(composerComposing)) {
                    composerScrollSync.resetScroll();
                    return;
                  }
                  composerScrollSync.onContentSizeChange(e.size.height, {
                    caretAtEnd: sel.end >= curText.length,
                  });
                }}
                onCaretMove={(e) => {
                  composerScrollSync.onCaretMove(e.bounds.origin.y, e.bounds.size.height);
                }}
                onChange={(e) => {
                  const prevVal = untracked(inputSync.draft);
                  const sel = untracked(composerSelection);
                  let nextVal = e.value;
                  let autoReplaced = false;
                  let nextCaret: number | null = null;

                  if (!untracked(composerComposing) && Date.now() - lastPasteAt > 120) {
                    const edit = detectSingleNewlineInsertion(
                      prevVal,
                      e.value,
                      Math.min(sel.start, prevVal.length),
                      Math.min(sel.end, prevVal.length),
                    );
                    if (edit) {
                      const auto = computeOrderedListNewline(prevVal, edit.start, edit.end);
                      if (auto) {
                        const beforeNewline = e.value.slice(0, edit.start + 1);
                        const afterNewline = e.value.slice(edit.start + 1);
                        const isPurePrefixInsert =
                          auto.value.startsWith(beforeNewline) &&
                          auto.value.endsWith(afterNewline) &&
                          auto.value.length > e.value.length;
                        if (isPurePrefixInsert && inputRef && typeof inputRef.insertText === "function") {
                          const prefix = auto.value.slice(
                            beforeNewline.length,
                            auto.value.length - afterNewline.length,
                          );
                          inputSync.syncFromUserInput(e.value);
                          updateDraftForActive((prev) => ({ ...prev, text: auto.value }));
                          inputRef.insertText(prefix);
                          return;
                        }
                        nextVal = auto.value;
                        nextCaret = auto.selection;
                        autoReplaced = true;
                      }
                    }
                  }

                  if (autoReplaced) {
                    inputSync.setProgrammatic(nextVal);
                  } else {
                    inputSync.syncFromUserInput(nextVal);
                  }
                  updateDraftForActive((prev) => ({ ...prev, text: nextVal }));
                  if (nextVal.length === 0) {
                    composerScrollSync.resetScroll();
                  }
                  if (nextCaret !== null) {
                    setComposerSelection(nextCaret, nextCaret);
                    const caret = nextCaret;
                    inputRef?.setSelection(caret, caret);
                    queueMicrotask(() => inputRef?.setSelection(caret, caret));
                  } else {
                    const inferredCaret = inferCaretAfterChange(prevVal, nextVal);
                    setComposerSelection(inferredCaret, inferredCaret);
                  }
                }}
                onPaste={(e) => {
                  lastPasteAt = Date.now();
                  handlePaste(e);
                }}
                onSubmit={handleSideSend}
                style={{
                  width: "100%",
                  fontFamily: FONT_SANS,
                  fontSize: fs(13.5),
                  lineHeight: lh(21),
                  color: props.palette().textPrimary,
                  placeholderColor: props.palette().textFaint,
                  caretColor: props.palette().accentBar,
                  height: composerScrollSync.inputHeight(),
                  backgroundColor: "transparent",
                  borderWidth: 0,
                }}
              />
            </Scroll>
          </View>

          {/* Integrated Single-Line Action Bar: [Attach] [ModelPicker ▾] [Include Parent Context] ... [Send/Stop] */}
          <View
            testID="side-composer-action-bar"
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 10,
              paddingVertical: 7,
              borderTopWidth: 1,
              borderTopColor: props.palette().lineSubtle,
              gap: 6,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                flex: 1,
                minWidth: 0,
              }}
            >
              {/* Paperclip Attach Button */}
              <View
                role="button"
                testID="side-composer-attach-btn"
                accessibilityLabel={t(locale(), "composer.attachA11y")}
                tooltip={
                  <Tooltip
                    placement="top"
                    offset={6}
                    delay={240}
                    style={{
                      ...floatingSurfaceStyle(props.palette()),
                      borderRadius: props.palette().radius.sm,
                      paddingHorizontal: 8,
                      paddingVertical: 4,
                    }}
                  >
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textPrimary }}>
                      {t(locale(), "composer.attachA11y")}
                    </Text>
                  </Tooltip>
                }
                onPress={() => void handlePickFiles()}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  width: 26,
                  height: 26,
                  flexShrink: 0,
                  borderRadius: props.palette().radius.sm,
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                }}
              >
                <SolarIcon
                  name="paperclip"
                  size={14}
                  color={
                    currentDraft().attachments.length > 0
                      ? props.palette().textPrimary
                      : props.palette().textSecondary
                  }
                />
              </View>

              {/* Full Model Picker Trigger (Follow Main Agent or Per-Thread Model Override via Dual-Column ModelPicker) */}
              <View
                ref={(el) => {
                  modelBtnRef = el;
                }}
                role="button"
                testID="side-composer-model-btn"
                accessibilityLabel={t(locale(), "sideThread.modelSwitchA11y")}
                accessibilityState={{
                  expanded: modelPopoverOpen(),
                  disabled: isActiveStreaming(),
                }}
                onPress={() => {
                  if (isActiveStreaming()) return;
                  modelPopoverOpen.update((v) => !v);
                }}
                hoverStyle={isActiveStreaming() ? undefined : { backgroundColor: props.palette().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  height: 26,
                  maxWidth: 196,
                  paddingHorizontal: 7,
                  borderRadius: props.palette().radius.sm,
                  backgroundColor:
                    modelPopoverOpen()
                      ? props.palette().bgActive
                      : activeOverride()
                        ? props.palette().bgActive
                        : "transparent",
                  opacity: isActiveStreaming() ? 0.55 : 1,
                  cursor: isActiveStreaming() ? "default" : "pointer",
                  flexShrink: 1,
                  minWidth: 0,
                }}
              >
                <ProviderLogo
                  id={activeOverride()?.cliDriver ?? store.activeModelSelection().cli}
                  size={14}
                />
                <Text
                  testID="side-composer-model-label"
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(11.5),
                    fontWeight: "600",
                    color: props.palette().textPrimary,
                    numberOfLines: 1,
                    flexShrink: 1,
                  }}
                >
                  {capsuleModelLabel()}
                </Text>
                <SolarIcon name="chevron-down" size={11} color={props.palette().textMuted} />
              </View>

              <View
                style={{
                  width: 1,
                  height: 14,
                  backgroundColor: props.palette().lineSubtle,
                  flexShrink: 0,
                }}
              />

              {/* Inline Parent-Context Checkbox Toggle (aligned with site-wide Solar check-square & theme accent) */}
              <View
                role="button"
                testID="side-composer-context-toggle"
                accessibilityState={{ checked: currentDraft().includeParentContext }}
                onPress={() =>
                  updateDraftForActive((prev) => ({
                    ...prev,
                    includeParentContext: !prev.includeParentContext,
                  }))
                }
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  height: 26,
                  paddingHorizontal: 7,
                  borderRadius: props.palette().radius.sm,
                  cursor: "pointer",
                  flexShrink: 0,
                }}
              >
                <SolarIcon
                  name={currentDraft().includeParentContext ? "check-square" : "square-outline"}
                  size={14}
                  color={
                    currentDraft().includeParentContext
                      ? props.palette().accent
                      : props.palette().textMuted
                  }
                />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11.5),
                    fontWeight: currentDraft().includeParentContext ? "500" : "400",
                    color: currentDraft().includeParentContext
                      ? props.palette().textPrimary
                      : props.palette().textMuted,
                    numberOfLines: 1,
                  }}
                >
                  {t(locale(), "sideThread.includeParentContext")}
                </Text>
              </View>

              <If when={modelPopoverOpen()}>
                <Overlay
                  anchor={modelBtnRef}
                  placement="top"
                  align="start"
                  offset={8}
                  onPressOutside={() => modelPopoverOpen.set(false)}
                  onCancel={() => modelPopoverOpen.set(false)}
                >
                  <View
                    testID="side-composer-model-popover"
                    style={{
                      width: 396,
                      maxWidth: 410,
                      ...floatingSurfaceStyle(props.palette()),
                      borderRadius: props.palette().radius.md,
                      padding: 6,
                      gap: 6,
                      flexDirection: "column",
                    }}
                  >
                    {/* Follow Main Agent Default Option */}
                    <View
                      role="button"
                      testID="side-composer-model-follow-main"
                      accessibilityState={{ selected: activeOverride() === null }}
                      onPress={() => handlePickModel(null)}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={{
                        ...HOVER_TRANSITION,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        paddingHorizontal: 10,
                        paddingVertical: 7,
                        borderRadius: props.palette().radius.sm,
                        backgroundColor:
                          activeOverride() === null
                            ? props.palette().bgActive
                            : props.palette().bgSurface,
                        borderWidth: 1,
                        borderColor:
                          activeOverride() === null
                            ? props.palette().accentBar
                            : props.palette().lineSubtle,
                        cursor: "pointer",
                      }}
                    >
                      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(12),
                            fontWeight: activeOverride() === null ? "600" : "500",
                            color: props.palette().textPrimary,
                          }}
                        >
                          {t(locale(), "sideThread.modelFollowMain")}
                        </Text>
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(10.5),
                            color: props.palette().textMuted,
                            numberOfLines: 1,
                          }}
                        >
                          {t(locale(), "sideThread.modelFollowMainHint", {
                            model: mainAgentModelLabel(),
                          })}
                        </Text>
                      </View>
                      <If when={activeOverride() === null}>
                        <SolarIcon name="check" size={13} color={props.palette().accentText} />
                      </If>
                    </View>

                    {/* Full Dual-Column ModelPicker (★ Favorites + All Enabled Providers) */}
                    <ModelPicker
                      store={store}
                      palette={props.palette}
                      selection={effectivePickerSelection}
                      idPrefix="side-picker"
                      embedded
                      hideContextAndFast
                      closeOnModelSelect
                      onSelect={(next) => {
                        handlePickModel({
                          cliDriver: next.cli,
                          modelId: next.modelId,
                        });
                      }}
                      onClose={() => modelPopoverOpen.set(false)}
                    />
                  </View>
                </Overlay>
              </If>
            </View>

            {/* Right: Circular Send / Stop Button (matching ANNA main Composer) */}
            <If
              when={isActiveStreaming()}
              else={
                <View
                  role="button"
                  testID="side-composer-send-btn"
                  accessibilityLabel={t(locale(), "sideThread.sendA11y")}
                  accessibilityState={{ disabled: !hasComposerPayload() }}
                  onPress={handleSideSend}
                  hoverStyle={hasComposerPayload() ? { opacity: 0.9 } : undefined}
                  style={{
                    ...HOVER_TRANSITION,
                    width: 28,
                    height: 28,
                    borderRadius: props.palette().radius.pill,
                    backgroundColor: hasComposerPayload()
                      ? props.palette().accent
                      : props.palette().bgHover,
                    alignItems: "center",
                    justifyContent: "center",
                    opacity: hasComposerPayload() ? 1 : 0.5,
                    cursor: hasComposerPayload() ? "pointer" : "default",
                    flexShrink: 0,
                  }}
                >
                  <SolarIcon
                    name="arrow-up"
                    size={15}
                    color={
                      hasComposerPayload()
                        ? props.palette().accentFg
                        : props.palette().textFaint
                    }
                  />
                </View>
              }
            >
              <View
                role="button"
                testID="side-composer-stop-btn"
                accessibilityLabel={t(locale(), "sideThread.stopA11y")}
                onPress={() => {
                  const cur = untracked(activeThread);
                  if (cur) void store.cancelSideThread(cur.id);
                }}
                hoverStyle={{ opacity: 0.9 }}
                style={{
                  ...HOVER_TRANSITION,
                  width: 28,
                  height: 28,
                  borderRadius: props.palette().radius.pill,
                  backgroundColor: props.palette().red,
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                  flexShrink: 0,
                }}
              >
                <SolarIcon name="stop" size={12} color="#FFFFFF" />
              </View>
            </If>
          </View>
        </View>
      </View>
    </View>
  );
}

function SideChatTabPill(props: {
  thread: () => SideThreadDTO;
  active: () => boolean;
  visible: () => boolean;
  palette: () => NordPalette;
  locale: () => Locale;
  onSelect: () => void;
  onClose: () => void;
}) {
  const hasReply = () =>
    props
      .thread()
      .messages.some((m) => m.role === "assistant" && !m.error && m.text.trim().length > 0);
  const isStreaming = () => props.thread().status === "streaming";
  const isError = () => props.thread().status === "error";
  const showShortTitle = () => !isDefaultSideThreadTitle(props.thread());
  const composerLikeBg = () =>
    props.palette().mode === "light"
      ? props.palette().bgSurface
      : props.palette().bgElevated;

  return (
    <View
      testID={`side-pane-tab-wrap-${props.thread().id}`}
      hoverStyle={props.active() ? undefined : { backgroundColor: props.palette().bgHover }}
      style={{
        ...HOVER_TRANSITION,
        flexDirection: "row",
        alignItems: "center",
        height: 26,
        borderRadius: props.palette().radius.md,
        backgroundColor: props.active() ? composerLikeBg() : "transparent",
        borderWidth: 1,
        borderColor: props.active() ? props.palette().lineDefault : "transparent",
        boxShadow: props.active() ? props.palette().shadowCard : undefined,
        flexShrink: 0,
      }}
    >
      <View
        role="button"
        testID={`side-pane-tab-${props.thread().id}`}
        onPress={props.onSelect}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          height: "100%",
          paddingLeft: 8,
          paddingRight: 4,
          cursor: "pointer",
        }}
      >
        <If
          when={isStreaming()}
          else={
            <View
              style={{
                width: 6,
                height: 6,
                borderRadius: props.palette().radius.pill,
                backgroundColor: isError()
                  ? props.palette().red
                  : hasReply()
                    ? props.palette().green
                    : props.palette().textFaint,
              }}
            />
          }
        >
          <AnnaSpinner size={10} active={props.visible} />
        </If>
        <Text
          style={{
            fontFamily: FONT_MONO,
            fontSize: fs(11),
            fontWeight: props.active() ? "600" : "500",
            fontVariant: ["tabular-nums"],
            color: props.active()
              ? props.palette().textPrimary
              : props.palette().textSecondary,
          }}
        >
          #{props.thread().slotIndex}
        </Text>
        <If when={showShortTitle()}>
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(11.5),
              fontWeight: props.active() ? "500" : "400",
              color: props.active()
                ? props.palette().textPrimary
                : props.palette().textMuted,
              maxWidth: 108,
              numberOfLines: 1,
            }}
          >
            {props.thread().title}
          </Text>
        </If>
      </View>

      <View
        role="button"
        testID={`side-pane-tab-close-${props.thread().id}`}
        accessibilityLabel={t(props.locale(), "sideThread.closeThreadA11y")}
        onPress={props.onClose}
        hoverStyle={{ backgroundColor: props.palette().redTint }}
        style={{
          ...HOVER_TRANSITION,
          width: 18,
          height: 18,
          marginRight: 3,
          borderRadius: props.palette().radius.sm,
          alignItems: "center",
          justifyContent: "center",
          cursor: "pointer",
        }}
      >
        <SolarIcon name="close" size={10} color={props.palette().textMuted} />
      </View>
    </View>
  );
}

function SideChatMessageRow(props: {
  msg: () => SideMessageDTO;
  attachments: () => ChatAttachment[];
  isLatestReply: () => boolean;
  humanSender: () => string;
  assistantMeta: () => { cliId: CliDriverId; metaText: string };
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  locale: () => Locale;
  basePath: () => string | undefined;
  onQuote: (text: string, sender?: string) => void;
  onBringBack: (text: string) => void;
}) {
  const isUser = () => props.msg().role === "user";
  const selectionTracker = createSelectionSnapshotTracker();
  const timestampText = () =>
    props.msg().createdAt ? formatDateTimeHHMM(props.msg().createdAt) : "";
  const composerSurfaceBg = () =>
    props.palette().mode === "light"
      ? props.palette().bgSurface
      : props.palette().bgElevated;

  const handleMessageContextMenu = (e: ContextMenuEvent) => {
    const loc = props.locale();
    const snippet = selectionTracker.snapshot() || normalizeSelectedSnippet(props.msg().text);
    const sender = isUser() ? props.humanSender() : "ANNA";
    openContextMenu(
      [
        {
          testID: "ctx-side-msg-copy",
          label: t(loc, "common.copy"),
          icon: "file-text",
          shortcut: platform.os === "macos" ? "⌘C" : "Ctrl+C",
          disabled: !snippet,
          onSelect: () => void Clipboard.writeText(snippet),
        },
        {
          testID: "ctx-side-msg-quote",
          label: t(loc, "chat.quoteToChat"),
          icon: "chat",
          disabled: !snippet,
          onSelect: () => props.onQuote(snippet, sender),
        },
        {
          testID: "ctx-side-msg-bring-back",
          label: t(loc, "sideThread.bringBack"),
          icon: "arrow-left",
          disabled: !snippet,
          onSelect: () => props.onBringBack(snippet),
        },
      ],
      { x: e.pagePosition.x, y: e.pagePosition.y },
    );
  };

  return (
    <If
      when={isUser()}
      else={
        <View
          testID={`side-pane-msg-${props.msg().id}`}
          onContextMenu={handleMessageContextMenu}
          style={{
            flexDirection: "column",
            paddingHorizontal: 12,
            paddingVertical: 9,
            borderRadius: props.msg().error ? props.palette().radius.md : 0,
            backgroundColor: props.msg().error ? props.palette().redTint : "transparent",
            borderWidth: props.msg().error ? 1 : 0,
            borderColor: props.msg().error
              ? hexToRgba(props.palette().red, 0.32)
              : "transparent",
          }}
        >
          {/* Full Assistant Meta Header Row (1:1 parity with main ChatView: ΛNИΛ + ProviderLogo + Model/Thinking + Timestamp) */}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
            <Image
              accessibilityLabel="ANNA"
              src={props.themeMode() === "dark" ? annaWordmarkDark : annaWordmarkLight}
              style={{ width: 48, height: 12, objectFit: "contain", flexShrink: 0 }}
            />
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <ProviderLogo id={props.assistantMeta().cliId} size={12} />
              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(12),
                  color: props.palette().textMuted,
                }}
              >
                {props.assistantMeta().metaText}
              </Text>
            </View>
            <If when={Boolean(timestampText())}>
              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(12),
                  color: props.palette().textFaint,
                }}
              >
                {timestampText()}
              </Text>
            </If>
            <If when={Boolean(props.msg().aborted)}>
              <View style={statusBadgeBoxStyle(props.palette(), "warn", { compact: true })}>
                <Text style={statusBadgeTextStyle(props.palette(), "warn", { compact: true })}>
                  {t(props.locale(), "sideThread.abortedTag")}
                </Text>
              </View>
            </If>
            <If when={Boolean(props.msg().error)}>
              <View style={statusBadgeBoxStyle(props.palette(), "danger", { compact: true })}>
                <Text style={statusBadgeTextStyle(props.palette(), "danger", { compact: true })}>
                  {t(props.locale(), "sideThread.errorTag")}
                </Text>
              </View>
            </If>
          </View>

          <View style={{ marginTop: 4 }}>
            <MarkdownMessage
              testID={`side-msg-md-${props.msg().id}`}
              markdown={() => props.msg().text}
              store={props.store}
              palette={props.palette}
              themeMode={props.themeMode}
              locale={props.locale}
              basePath={props.basePath}
              onSelectionChange={(sel) => selectionTracker.update(sel)}
              onQuoteText={(snippet) => props.onQuote(snippet, "ANNA")}
            />
          </View>

          {/* Single restrained per-message "Bring back" action (clicking multiple messages stacks quote capsules in main Composer) */}
          <If when={!props.msg().error && props.msg().text.trim().length > 0}>
            <View
              style={{
                marginTop: 6,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "flex-start",
              }}
            >
              <View
                role="button"
                testID={
                  props.isLatestReply()
                    ? "side-pane-bring-back-latest"
                    : `side-pane-bring-back-${props.msg().id}`
                }
                accessibilityLabel={t(props.locale(), "sideThread.bringBackA11y")}
                tooltip={
                  <Tooltip
                    placement="top"
                    offset={6}
                    delay={220}
                    style={{
                      ...floatingSurfaceStyle(props.palette()),
                      borderRadius: props.palette().radius.sm,
                      paddingHorizontal: 8,
                      paddingVertical: 4,
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(11.5),
                        color: props.palette().textPrimary,
                      }}
                    >
                      {t(props.locale(), "sideThread.bringBackA11y")}
                    </Text>
                  </Tooltip>
                }
                onPress={() => props.onBringBack(props.msg().text)}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  height: 24,
                  paddingHorizontal: 7,
                  borderRadius: props.palette().radius.sm,
                  backgroundColor: "transparent",
                  cursor: "pointer",
                }}
              >
                <SolarIcon name="arrow-left" size={12} color={props.palette().textMuted} />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11.5),
                    fontWeight: "500",
                    color: props.palette().textSecondary,
                  }}
                >
                  {t(props.locale(), "sideThread.bringBack")}
                </Text>
              </View>
            </View>
          </If>
        </View>
      }
    >
      {/* Full-width left-aligned User Bubble (1:1 main ChatView structure with SideChat Composer neutral light-grey fill) */}
      <View
        testID={`side-pane-msg-${props.msg().id}`}
        onContextMenu={handleMessageContextMenu}
        style={{
          width: "100%",
          flexDirection: "column",
          paddingHorizontal: 12,
          paddingVertical: 9,
          borderRadius: props.palette().radius.md,
          backgroundColor: composerSurfaceBg(),
          borderWidth: 1,
          borderColor: props.palette().lineSubtle,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(12),
              fontWeight: "700",
              color: props.palette().textSecondary,
            }}
          >
            {props.humanSender()}
          </Text>
          <If when={Boolean(timestampText())}>
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(12),
                color: props.palette().textFaint,
              }}
            >
              {timestampText()}
            </Text>
          </If>
          <If when={Boolean(props.msg().includedParentContext)}>
            <View style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}>
              <Text style={statusBadgeTextStyle(props.palette(), "neutral", { compact: true })}>
                {t(props.locale(), "sideThread.includedContextTag")}
              </Text>
            </View>
          </If>
        </View>

        <If when={Boolean(props.msg().quoteText)}>
          <View
            style={{
              marginTop: 6,
              paddingLeft: 8,
              borderLeftWidth: 2,
              borderLeftColor: props.palette().lineStrong,
            }}
          >
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11.5),
                color: props.palette().textMuted,
                numberOfLines: 2,
              }}
            >
              {props.msg().quoteText}
            </Text>
          </View>
        </If>

        <If when={props.attachments().length > 0}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5, marginTop: 6 }}>
            <Each of={props.attachments()} key={(a) => a.id}>
              {(attAcc) => (
                <AttachmentChip
                  att={attAcc}
                  store={props.store}
                  palette={props.palette}
                  surface="bubble"
                  chipTestID={`side-msg-att-${props.msg().id}-${attAcc().id}`}
                  onPreview={() => void props.store.previewAttachment(attAcc())}
                />
              )}
            </Each>
          </View>
        </If>

        <If when={props.msg().text.trim().length > 0}>
          <View style={{ marginTop: 4 }}>
            <MarkdownMessage
              markdown={() => props.msg().text}
              surface="bubble"
              store={props.store}
              palette={props.palette}
              themeMode={props.themeMode}
              locale={props.locale}
              basePath={props.basePath}
              onSelectionChange={(sel) => selectionTracker.update(sel)}
              onQuoteText={(snippet) => props.onQuote(snippet, props.humanSender())}
            />
          </View>
        </If>
      </View>
    </If>
  );
}
