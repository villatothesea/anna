import {
  batch,
  cleanup,
  Clipboard,
  computed,
  createAnimatedValue,
  createMotion,
  Easing,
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
import type {
  Accessor,
  AnimatedValue,
  ContextMenuEvent,
  InputRef,
  KeyEvent,
  PasteEvent,
  ScrollEvent,
  ScrollRef,
  Signal,
  ViewRef,
  WheelEvent,
} from "nsh";
import { Input, Tooltip } from "nsh/base";
import { statusBadgeBoxStyle, statusBadgeTextStyle, type StatusBadgeTone } from "./Badge";
import { LazyCollapsible } from "./MeasuredReveal";
import annaLogoDark from "../assets/anna-logo-dark.svg";
import annaLogoLight from "../assets/anna-logo-light.svg";
import annaWordmarkDark from "../assets/anna-wordmark-dark.svg";
import annaWordmarkLight from "../assets/anna-wordmark-light.svg";
import type { AnnaStore, ClipboardImageResult, MentionTargetItem } from "../client/annaClient";
import {
  isBackgroundAutoWakeMessage,
  isCollapsedAutoWakeMessage,
} from "../../../../packages/shared/src/autowake-visibility";
import { resolveWorkerDiffStats } from "../../../../packages/shared/src/diff-stat-display";
import {
  computeContextUsageDisplay,
  resolveContextWindowTokens,
  type ContextUsageDisplay,
} from "../../../../packages/shared/src/domain";
import {
  stripSidechatActionBlocks,
  type PluginSidechatContext,
} from "../../../../packages/shared/src/plugin-protocol";
import { PluginIcon } from "../plugins/host/PluginPanelHost";
import type { SidechatController } from "../plugins/host/sidechatBridge";
import { hasAnnaPluginDrop, tryHandlePluginFileDrop } from "../client/pluginPackageBridge";
import {
  addImageToComposer,
  composerDropHover,
  computeOrderedListNewline,
  consumePreloadedComposerDrafts,
  detectSingleNewlineInsertion,
  FOLDER_MIME,
  loadPersistedComposerDrafts,
  localPathToAttachment,
  normalizeComposerDraftEntry,
  osDropToAttachments,
  registerComposer,
  resolveComposerBoundaryArrowTargets,
  resolveComposerDraftKey,
  savePersistedComposerDrafts,
  type ComposerSelectionRange,
  type PersistedComposerDraftMap,
} from "../client/composerBridge";
import {
  isBmpFile,
  MAX_ATTACHMENT_UPLOAD_BYTES,
  preprocessImageFile,
} from "../client/imageAttachment";
import {
  isImageFilePath,
  isSyntheticAttachmentPlaceholder,
  resolveAttachmentImageSrc,
  resolveLocalImageSrc,
  sanitizeAttachmentPreviewUrl,
  toFileUri,
} from "../client/localFs";
import {
  createStreamPacer,
  DEFAULT_STREAM_PACER_CONFIG,
  type StreamRevealSlice,
} from "../client/streamPacer";
import type {
  AnnaRouteTarget,
  ChatAttachment,
  ChatMessage,
  ChatQueueItem,
  ConversationSteerMode,
  QueueActionNotice,
  ChatRailPosition,
  CliDriverId,
  DecisionCard,
  LiveToolStep,
  ModelSelection,
  Project,
  SkillItem,
  SubAgent,
  TalkLevel,
  ThinkingLevel,
} from "../client/types";
import { t, type Locale } from "../i18n";
import {
  CHEVRON_TRANSITION,
  COLLAPSE_BODY_FADE_TRANSITION,
  COLLAPSE_REVEAL_SPRING,
  easePanel,
  HOVER_TRANSITION,
  isAppMotionReduced,
} from "../theme/motion";
import {
  FONT_MONO,
  FONT_SANS,
  hexToRgba,
  LAYOUT_SPACE,
  resolveProjectAccent,
  SHELL_METRICS,
  SPACE,
  type NordPalette,
  type ThemeMode,
  fs,
  lh,
  floatingSurfaceStyle,
} from "../theme/nord";
import {
  formatContextUpper,
  formatModelSelectionSummary,
  formatThinkingUpper,
} from "../../../../packages/shared/src/model-display";
import {
  isSceneBackdropActive,
  resolveSceneBackdropComposerBg,
  type SceneBackdropMode,
} from "../theme/sceneBackdrop";
import { SceneBackdropLayer } from "./SceneBackdropLayer";
import { AnnaBrandLogo } from "./AnnaBrandLogo";
import { AnnaSpinner } from "./AnnaSpinner";
import { formatModelWithThinking } from "./BriefingBoard";
import { closeContextMenu, isContextMenuOpen, openContextMenu, type ContextMenuEntry } from "./ContextMenu";
import { ForwardedMessageCard } from "./ForwardedMessageCard";
import { BotAvatar, ProviderLogo, resolveProjectAvatarLogoUrl, SolarIcon, type SolarIconName } from "./Icons";
import { InlineAudioCard, isAudioAttachment, isAudioFilePath } from "./InlineAudioCard";
import {
  createSelectionSnapshotTracker,
  MarkdownMessage,
  normalizeSelectedSnippet,
  openExternalWebUrl,
} from "./MarkdownMessage";
import {
  ComposerQuoteCapsule,
  extractMessageQuotes,
  MessageQuotePillsRow,
  stripInlineMarkdownForQuoteSummary,
} from "./MessageQuotePills";
import { ModelPicker } from "./ModelPicker";
import { ComposerVisualReviewCapsule } from "./VisualReviewCapsule";
import { parseSlashSideCommand } from "../client/sideThreadStore";
import { collectConversationLightboxImages } from "../client/lightboxGallery";
import type { ImageLightboxItem } from "../client/types";
import {
  composeMessageWithVisualReviews,
  extractVisualReviewAttachments,
  submissionToComposerVisualReviewCapsule,
  type ComposerVisualReviewCapsuleItem,
} from "../client/visualReviewStore";
import {
  createSlidingTabs,
  GLIDE_EASING,
  SlidingSlotActiveContext,
  SlidingTabContent,
  slideValue,
  type SlidingSlotState,
  type SlidingTabDef,
} from "./SlidingTabs";
import {
  buildSidebarSessionOrderMap,
  makeAgentSessionOrderKey,
  resolveSidebarSessionSlideDirection,
} from "./LeftSidebar";
import { buildRunningStartedAtByAgentId } from "./sidebarGroupsAndDrag";
import { ChatLiveLine, formatDurationMs, formatStreamingElapsed, ProcessAuditRow } from "./TraceViews";
import { resolveWorkerErrorBadgeLabel } from "./WorkerErrorBanner";
import { CLI_DISPLAY_NAME } from "../client/defaults";
import { isDesktopWindowFocused } from "../client/windowVisibility";
import { glideScroll } from "../theme/glideScroll";
import { isChatScrollDiagEnabled, recordChatScrollDiag } from "../utils/chatScrollDiagnostics";

/** Height (px) of the soft top fade overlay below the borderless topbar (4px solid cushion + 16px smooth fade). */
export const CHAT_TOP_FADE_HEIGHT = 20;
/**
 * Top offset (px) applied inside non-ANNA Agent/Worker chat panes so scrolling messages and
 * `chat-scroll-top-fade` begin strictly 4px below the 44px breadcrumb Header (`44 - 12 + 4 = 36px`),
 * keeping the Header completely free of scrolling text bleed while leaving global ANNA aligned to 12px.
 */
export const AGENT_HEADER_FADE_OFFSET =
  SHELL_METRICS.topbarHeight - LAYOUT_SPACE.sidebarInset + SPACE[1];

/** Minimum ms a tool name stays visible in the streaming status line before reverting to "thinking", preventing fast-tool flicker. */
export const MIN_TOOL_STATUS_HOLD_MS = 1_200;

/** Fixed single-line viewport height (px) for the inline streaming tool ticker. */
export const TOOL_TICKER_HEIGHT = 20;
/** Animated `Λ N И Λ` thinking wordmark size (274:48 ratio) in chat status rows. */
export const THINKING_WORDMARK_HEIGHT = 9;
export const THINKING_WORDMARK_WIDTH = 51;
/** Interval (ms) between automatic vertical carousel transitions when multiple tools exist. */
export const TOOL_TICKER_INTERVAL_MS = 2_200;
/** Duration (ms) of the smooth translateY glide between outgoing and incoming tool badges. */
export const TOOL_TICKER_DURATION_MS = 240;
/** Compact upward popover dimensions & gentle entrance duration (ms) for streaming tool details. */
export const STREAMING_TOOLS_POPOVER_WIDTH = 360;
export const STREAMING_TOOLS_POPOVER_MAX_HEIGHT = 228;
export const STREAMING_TOOLS_POPOVER_DURATION_MS = 150;

/**
 * Pure whole-pixel vertical offsets for the inline streaming tool ticker.
 * At `p = 0`: outgoing sits centered (`0`), incoming starts directly below (`+height`, clipped).
 * Over `0..1` (`easePanel`): outgoing glides upward (`0 -> -height`) while incoming rises (`+height -> 0`).
 */
export function computeToolTickerOffsets(
  p: number,
  height: number = TOOL_TICKER_HEIGHT,
): { outgoingY: number; incomingY: number } {
  if (p <= 0) return { outgoingY: 0, incomingY: height };
  if (p >= 1) return { outgoingY: -height, incomingY: 0 };
  const eased = easePanel(p);
  const moved = Math.round(height * eased);
  return { outgoingY: -moved, incomingY: height - moved };
}

/**
 * Pure preferred-index selector for the inline running tool status bar:
 * - Prioritizes the latest actively `running` tool call so users immediately see what is executing now.
 * - Falls back to the latest tool call (list tail) when no tool is currently running.
 */
export function resolvePreferredToolTickerIndex(tools: readonly LiveToolStep[]): number {
  if (tools.length === 0) return 0;
  for (let i = tools.length - 1; i >= 0; i -= 1) {
    if (tools[i]?.status === "running") {
      return i;
    }
  }
  return tools.length - 1;
}

/**
 * Pure index resolver for the live streaming tool status bar:
 * - Always resolves to the latest `running` tool call, or the latest item (list tail) if none is running.
 * - Slides smoothly whenever the preferred index changes after initial mount (`prevCount > 0`).
 */
export function resolveNextToolTickerIndex(params: {
  tools: readonly LiveToolStep[];
  currentIdx: number;
  prevCount: number;
  prevTailId: string;
}): { nextIdx: number; shouldSlideToLatest: boolean; tailId: string } {
  const { tools, currentIdx, prevCount } = params;
  if (tools.length === 0) {
    return { nextIdx: 0, shouldSlideToLatest: false, tailId: "" };
  }
  const latestIdx = tools.length - 1;
  const tailId = tools[latestIdx]?.id ?? "";
  if (tools.length === 1) {
    return { nextIdx: 0, shouldSlideToLatest: false, tailId };
  }
  const nextIdx = resolvePreferredToolTickerIndex(tools);
  return {
    nextIdx,
    shouldSlideToLatest: prevCount > 0 && nextIdx !== currentIdx,
    tailId,
  };
}

/**
 * Inline single-row live tool status bar during a streaming turn.
 * - Always prioritizes the currently `running` tool call (or the latest tool call when none is running)
 *   with accurate `current/total` position numbering (e.g. `5/5`), never regressing to stale `1/N`.
 * - Smoothly glides when focus transitions to a newly arriving or still-running tool call.
 * - Clickable to expand/collapse the full chronological tool call detail list.
 */
function StreamingToolTicker(props: {
  tools: () => LiveToolStep[];
  turnId?: () => string;
  isVisible?: () => boolean;
  expanded?: () => boolean;
  onToggleExpand?: () => void;
  triggerRef?: (el: ViewRef | null) => void;
  palette: () => NordPalette;
}) {
  const TOOL_TICKER_EASING: [number, number, number, number] = [0.22, 1, 0.36, 1];
  const activeIdx = signal(resolvePreferredToolTickerIndex(untracked(props.tools)));
  const prevStep = signal<LiveToolStep | null>(null);
  const sliding = signal(false);
  const outgoingY = createAnimatedValue(0);
  const incomingY = createAnimatedValue(0);

  let slideToken = 0;
  let lastCount = 0;
  let lastTailId = "";
  let lastTurnId = "";

  const stopMotion = () => {
    slideToken += 1;
    void outgoingY.stop();
    void incomingY.stop();
  };

  const isMotionReduced = () => isAppMotionReduced();

  const settle = () => {
    stopMotion();
    outgoingY.set(0);
    incomingY.set(0);
    prevStep.set(null);
    sliding.set(false);
  };

  const startSlide = (outgoing: LiveToolStep | null, targetIdx: number) => {
    if (!outgoing || isMotionReduced()) {
      activeIdx.set(targetIdx);
      settle();
      return;
    }
    stopMotion();
    const token = ++slideToken;
    outgoingY.set(0);
    incomingY.set(TOOL_TICKER_HEIGHT);
    prevStep.set(outgoing);
    sliding.set(true);
    activeIdx.set(targetIdx);

    const finish = () => {
      if (token !== slideToken) return;
      settle();
    };
    void Promise.all([
      outgoingY.keyframes([0, -TOOL_TICKER_HEIGHT], {
        duration: TOOL_TICKER_DURATION_MS,
        easing: TOOL_TICKER_EASING,
      }),
      incomingY.keyframes([TOOL_TICKER_HEIGHT, 0], {
        duration: TOOL_TICKER_DURATION_MS,
        easing: TOOL_TICKER_EASING,
      }),
    ]).then(finish, finish);
  };

  cleanup(stopMotion);

  // React to both tool arrivals and status transitions (`running` <-> `ok`/`error`)
  // so the bar immediately promotes any still-running tool or falls back to the latest tool.
  const toolStateKey = computed(() => props.tools().map((s) => `${s.id}:${s.status}`).join("|"));

  effect(() => {
    void toolStateKey();
    const visible = props.isVisible ? props.isVisible() : true;
    const curTurnId = props.turnId ? props.turnId() : "";
    const list = untracked(props.tools);
    const turnChanged = Boolean(curTurnId && lastTurnId && curTurnId !== lastTurnId);
    if (turnChanged) {
      lastCount = 0;
      lastTailId = "";
    }
    if (curTurnId) lastTurnId = curTurnId;
    const curIdx = turnChanged ? 0 : untracked(activeIdx);
    const curStep = turnChanged ? null : (list[curIdx] ?? null);

    const resolved = resolveNextToolTickerIndex({
      tools: list,
      currentIdx: curIdx,
      prevCount: lastCount,
      prevTailId: lastTailId,
    });
    lastCount = list.length;
    lastTailId = resolved.tailId;

    if (!visible) {
      untracked(() => {
        activeIdx.set(resolved.nextIdx);
        settle();
      });
      return;
    }

    if (list.length <= 1) {
      untracked(() => {
        activeIdx.set(0);
        settle();
      });
      return;
    }

    if (resolved.shouldSlideToLatest) {
      untracked(() => startSlide(curStep, resolved.nextIdx));
    } else if (resolved.nextIdx !== curIdx) {
      untracked(() => {
        activeIdx.set(resolved.nextIdx);
        settle();
      });
    }

    return () => {
      stopMotion();
    };
  });

  const currentStep = () => {
    const list = props.tools();
    if (list.length === 0) return null;
    const idx = activeIdx();
    return list[idx] ?? list[resolvePreferredToolTickerIndex(list)] ?? null;
  };

  const isSliding = () => sliding() && prevStep() !== null;
  const activePositionLabel = () => {
    const list = props.tools();
    if (list.length <= 1) return null;
    const idx = Math.max(0, Math.min(activeIdx(), list.length - 1));
    return `${idx + 1}/${list.length}`;
  };

  const renderToolBadge = (stepAccessor: () => LiveToolStep, isOutgoing: boolean) => {
    const isRunning = () => stepAccessor().status === "running";
    const isError = () => stepAccessor().status === "error";
    return (
      <View
        testID={isOutgoing ? undefined : `chat-streaming-tool-${stepAccessor().id}`}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingHorizontal: 6,
          paddingVertical: 1,
          borderRadius: props.palette().radius.sm,
          maxWidth: "100%",
          minWidth: 0,
          backgroundColor: isRunning()
            ? props.palette().accentTint
            : isError()
              ? props.palette().redTint
              : props.palette().bgHover,
        }}
      >
        <Text
          style={{
            fontFamily: FONT_MONO,
            fontSize: fs(11),
            flexShrink: 0,
            color: isRunning()
              ? props.palette().accentText
              : isError()
                ? props.palette().redText
                : props.palette().greenText,
          }}
        >
          {isRunning() ? "◌" : isError() ? "✕" : "✓"}
        </Text>
        <Text
          style={{
            fontFamily: FONT_MONO,
            fontSize: fs(11),
            color: isRunning()
              ? props.palette().textPrimary
              : isError()
                ? props.palette().redText
                : props.palette().textSecondary,
            numberOfLines: 1,
            flexShrink: 1,
            minWidth: 0,
          }}
        >
          {stepAccessor().label || stepAccessor().toolName}
        </Text>
      </View>
    );
  };

  return (
    <View
      ref={props.triggerRef}
      role={props.onToggleExpand ? "button" : undefined}
      testID="chat-streaming-tool-ticker"
      accessibilityState={props.onToggleExpand ? { expanded: Boolean(props.expanded?.()) } : undefined}
      onPress={props.onToggleExpand}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        flex: 1,
        minWidth: 0,
        height: TOOL_TICKER_HEIGHT,
        cursor: props.onToggleExpand ? "pointer" : "default",
      }}
    >
      <View
        style={{
          width: 1,
          height: 10,
          backgroundColor: props.palette().lineDefault,
          flexShrink: 0,
        }}
      />
      <View
        testID="chat-streaming-tool-ticker-viewport"
        style={{
          position: "relative",
          flex: 1,
          minWidth: 0,
          height: TOOL_TICKER_HEIGHT,
          overflow: "hidden",
        }}
      >
        <If when={isSliding() && prevStep() !== null}>
          <View
            testID="chat-streaming-tool-ticker-outgoing"
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              height: TOOL_TICKER_HEIGHT,
              flexDirection: "row",
              alignItems: "center",
              transform: [{ translateY: outgoingY }],
            }}
          >
            {renderToolBadge(() => prevStep()!, true)}
          </View>
        </If>
        <If when={currentStep() !== null}>
          <View
            testID="chat-streaming-tool-ticker-current"
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              height: TOOL_TICKER_HEIGHT,
              flexDirection: "row",
              alignItems: "center",
              transform: [{ translateY: incomingY }],
            }}
          >
            {renderToolBadge(() => currentStep()!, false)}
          </View>
        </If>
      </View>
      <If when={activePositionLabel()}>
        {(pos) => (
          <Text
            testID="chat-streaming-tool-ticker-count"
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(10),
              color: props.palette().textFaint,
              fontVariant: ["tabular-nums"],
              flexShrink: 0,
            }}
          >
            {pos()}
          </Text>
        )}
      </If>
      <If when={Boolean(props.onToggleExpand)}>
        <View
          testID="chat-streaming-tool-ticker-chevron"
          style={{
            ...CHEVRON_TRANSITION,
            flexShrink: 0,
            alignItems: "center",
            justifyContent: "center",
            rotate: props.expanded?.() ? "-90deg" : "0deg",
          }}
        >
          <SolarIcon
            name="chevron-right"
            size={10}
            color={props.expanded?.() ? props.palette().textPrimary : props.palette().textFaint}
          />
        </View>
      </If>
    </View>
  );
}

/**
 * Compact upward popover showing chronological tool-call details anchored above the
 * `chat-streaming-tool-ticker` trigger. Capped in height with internal smooth scrolling so
 * even long tool histories stay compact and never push down the status row.
 */
function StreamingToolsExpandedPanel(props: {
  testID?: string;
  tools: () => LiveToolStep[];
  palette: () => NordPalette;
}) {
  const reduced = isAppMotionReduced();
  const enterMotion = reduced
    ? null
    : createMotion({
        initial: { opacity: 0, translateY: 6, scale: 0.985 },
        enter: {
          keyframes: {
            opacity: [0, 1],
            translateY: [6, 0],
            scale: [0.985, 1],
          },
          duration: STREAMING_TOOLS_POPOVER_DURATION_MS,
          easing: Easing.out(Easing.cubic),
        },
      });
  if (enterMotion) {
    cleanup(() => enterMotion.stop());
  }

  return (
    <View
      testID={props.testID ?? "chat-streaming-tools-expanded"}
      style={{
        width: STREAMING_TOOLS_POPOVER_WIDTH,
        maxWidth: 420,
        maxHeight: STREAMING_TOOLS_POPOVER_MAX_HEIGHT,
        ...floatingSurfaceStyle(props.palette(), "popover"),
        borderRadius: props.palette().radius.md,
        paddingVertical: 4,
        flexDirection: "column",
        ...(enterMotion ? enterMotion.style : {}),
      }}
    >
      <Scroll
        {...glideScroll()}
        testID={`${props.testID ?? "chat-streaming-tools-expanded"}-scroll`}
        style={{ maxHeight: STREAMING_TOOLS_POPOVER_MAX_HEIGHT - 10 }}
        contentStyle={{ paddingVertical: 0 }}
      >
        <Each of={props.tools()} key={(s) => s.id}>
          {(stepAcc, idxAcc) => {
            const isRunning = () => stepAcc().status === "running";
            const isError = () => stepAcc().status === "error";
            const extraDetail = () => {
              const st = stepAcc();
              const label = (st.label || st.toolName || "").trim();
              const raw = (st.detail || st.result || "").replace(/\s+/g, " ").trim();
              if (!raw || raw === label) return null;
              return raw.length > 220 ? `${raw.slice(0, 219)}…` : raw;
            };
            return (
              <View
                testID={`chat-streaming-tool-detail-${stepAcc().id}`}
                style={{
                  borderBottomWidth: idxAcc() < props.tools().length - 1 ? 1 : 0,
                  borderBottomColor: props.palette().lineSubtle,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  gap: 2,
                  backgroundColor: isRunning() ? props.palette().accentTint : "transparent",
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(10),
                      color: props.palette().textFaint,
                      fontVariant: ["tabular-nums"],
                      minWidth: 18,
                      flexShrink: 0,
                    }}
                  >
                    {`${idxAcc() + 1}.`}
                  </Text>
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11),
                      flexShrink: 0,
                      color: isRunning()
                        ? props.palette().accentText
                        : isError()
                          ? props.palette().redText
                          : props.palette().greenText,
                    }}
                  >
                    {isRunning() ? "◌" : isError() ? "✕" : "✓"}
                  </Text>
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11.5),
                      lineHeight: lh(16),
                      color: isRunning()
                        ? props.palette().textPrimary
                        : isError()
                          ? props.palette().redText
                          : props.palette().textSecondary,
                      flex: 1,
                      minWidth: 0,
                      userSelect: "text",
                    }}
                  >
                    {stepAcc().label || stepAcc().toolName}
                  </Text>
                  <If when={stepAcc().durationMs !== undefined}>
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(10.5),
                        color: props.palette().textFaint,
                        fontVariant: ["tabular-nums"],
                        flexShrink: 0,
                      }}
                    >
                      {formatDurationMs(stepAcc().durationMs)}
                    </Text>
                  </If>
                </View>
                <If when={extraDetail()}>
                  {(detailText) => (
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(11),
                        lineHeight: lh(15),
                        color: props.palette().textMuted,
                        paddingLeft: 38,
                        userSelect: "text",
                      }}
                    >
                      {detailText()}
                    </Text>
                  )}
                </If>
              </View>
            );
          }}
        </Each>
      </Scroll>
    </View>
  );
}

export interface RowLayoutRect {
  y: number;
  h: number;
}

/**
 * Coalesces a burst of row `onLayout` updates within the same microtask/frame into a single
 * signal write, avoiding O(N²) shallow copies and cascading `visibleMessageIds` recomputations.
 */
export function createRowLayoutBatcher(
  readCurrent: () => Record<string, RowLayoutRect>,
  commit: (updater: (prev: Record<string, RowLayoutRect>) => Record<string, RowLayoutRect>) => void,
  schedule: (cb: () => void) => void = (cb) => queueMicrotask(cb),
) {
  const pending = new Map<string, RowLayoutRect>();
  let scheduled = false;
  let disposed = false;

  const flush = () => {
    scheduled = false;
    if (disposed || pending.size === 0) {
      pending.clear();
      return;
    }
    const batch = Array.from(pending.entries());
    pending.clear();
    commit((prev) => {
      let next: Record<string, RowLayoutRect> | null = null;
      for (const [id, rect] of batch) {
        const cur = prev[id];
        if (cur && cur.y === rect.y && cur.h === rect.h) continue;
        if (!next) next = { ...prev };
        next[id] = rect;
      }
      return next ?? prev;
    });
  };

  return {
    record(id: string, y: number, h: number) {
      if (disposed) return;
      const queued = pending.get(id);
      if (queued) {
        if (queued.y === y && queued.h === h) return;
        pending.set(id, { y, h });
        return;
      }
      const cur = readCurrent()[id];
      if (cur && cur.y === y && cur.h === h) return;
      pending.set(id, { y, h });
      if (!scheduled) {
        scheduled = true;
        schedule(flush);
      }
    },
    delete(id: string) {
      pending.delete(id);
    },
    flush,
    clear() {
      scheduled = false;
      pending.clear();
    },
    dispose() {
      disposed = true;
      pending.clear();
    },
  };
}

/** Builds a theme-aware top-to-bottom soft fade gradient starting 4px below the borderless topbar. */
export function buildChatTopFadeGradient(bgHex: string): string {
  const solid = hexToRgba(bgHex, 1);
  const mid = hexToRgba(bgHex, 0.55);
  const clear = hexToRgba(bgHex, 0);
  return `linear-gradient(to bottom, ${solid} 0%, ${solid} 20%, ${mid} 55%, ${clear} 100%)`;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|ico|heic)$/i;
const MD_EXT_RE = /\.(md|mdx|markdown)$/i;
const CODE_EXT_RE =
  /\.(ts|tsx|js|jsx|mjs|cjs|rs|py|go|json|toml|yaml|yml|css|scss|html|sql|sh|ps1|txt|log|c|cpp|h|java|kt|swift)$/i;
export const WIN_PATH_RE = /^[A-Za-z]:\\[^\r\n<>|"?*]+\.[A-Za-z0-9]{1,8}$/;

let attSeq = 1;

export function classifyAttachmentKind(name: string, mimeType: string): ChatAttachment["kind"] {
  const lowerMime = mimeType.trim().toLowerCase();
  if (lowerMime.startsWith("image/") || IMAGE_EXT_RE.test(name)) return "image";
  if (lowerMime.startsWith("audio/") || isAudioFilePath(name)) return "audio";
  if (MD_EXT_RE.test(name)) return "markdown";
  if (lowerMime.startsWith("text/") || CODE_EXT_RE.test(name)) return "code";
  return "file";
}

function formatAttachmentSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function attachmentIconName(kind: ChatAttachment["kind"]): SolarIconName {
  if (kind === "image") return "image";
  if (kind === "audio") return "play";
  if (kind === "markdown") return "file-text";
  return "file-code";
}

/** Distance from bottom (px) within which the reader is considered pinned to the latest message. */
export const STICK_THRESHOLD_PX = 48;

/**
 * Pure scroll-lock classifier (retained for unit-level geometric classification):
 * - Within `STICK_THRESHOLD_PX` of the bottom → pinned (`stick: true`).
 * - Content height grew while pinned and scroll offset did NOT move upward → still pinned
 *   (`contentGrewWhileSticking: true`), never misclassified as a manual scroll-up!
 * - Otherwise (reader scrolled upward away from bottom) → unpinned (`stick: false`).
 */
export function computeNextStickToBottom(params: {
  wasSticking: boolean;
  offsetY: number;
  viewportHeight: number;
  contentHeight: number;
  prevOffsetY: number;
  prevContentHeight: number;
  settlingToBottom?: boolean;
}): { stick: boolean; contentGrewWhileSticking: boolean } {
  const distance = Math.max(0, params.contentHeight - (params.offsetY + params.viewportHeight));
  if (distance <= STICK_THRESHOLD_PX) {
    return { stick: true, contentGrewWhileSticking: false };
  }
  const userScrolledUp =
    params.prevOffsetY > 0 && params.offsetY < params.prevOffsetY - 4;
  if (params.wasSticking && params.settlingToBottom && !userScrolledUp) {
    return { stick: true, contentGrewWhileSticking: true };
  }
  if (params.wasSticking && params.prevContentHeight === 0 && params.offsetY <= 2) {
    return { stick: true, contentGrewWhileSticking: true };
  }
  if (
    params.wasSticking &&
    params.prevContentHeight > 0 &&
    params.contentHeight > params.prevContentHeight + 1 &&
    params.offsetY >= params.prevOffsetY - 2
  ) {
    return { stick: true, contentGrewWhileSticking: true };
  }
  return { stick: false, contentGrewWhileSticking: false };
}

/** Shallow element-identity check to preserve array references across unrelated store updates. */
export function sameMessageListRef(
  prev: readonly ChatMessage[] | undefined,
  next: readonly ChatMessage[],
): boolean {
  if (!prev || prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    if (prev[i] !== next[i]) return false;
  }
  return true;
}

export interface TimelineFollowOptions {
  contentPadTop?: number;
  contentPadBottom?: number;
  stickThresholdPx?: number;
  jumpButtonThresholdPx?: number;
  autoExpandTopThresholdPx?: number;
  now?: () => number;
  getConvKey?: () => string;
}

export interface TimelineFollowController {
  /** Single source of truth: true = pinned to bottom, false = reading history at anchor. */
  readonly followMode: Accessor<boolean>;
  readonly scrollOffsetY: Accessor<number>;
  readonly viewportHeight: Accessor<number>;
  readonly columnHeight: Accessor<number>;
  readonly maxScrollOffset: Accessor<number>;
  readonly viewportTop: Accessor<number>;
  readonly showJumpToBottom: Accessor<boolean>;
  getLastOffsetY(): number;
  attachRefs(scroll: ScrollRef | null, _anchor?: ViewRef | null): void;
  /** Observe real user wheel input (negative deltaY = scrolling up into history). */
  onUserWheel(deltaY: number): void;
  /** Observe real user scrollbar / touch drag start and end. */
  onUserDragStart(): void;
  onUserDragEnd(): void;
  /** Observe real user keyboard upward navigation (PageUp / ArrowUp / Home). */
  onUserNavKey(key: string): void;
  /** Layout-driven viewport height update (`<Scroll onLayout>`). */
  onViewportLayout(nextViewportHeight: number, isVisible: boolean): void;
  /** Layout-driven content column height update (`<View testID="chat-stream-column" onLayout>`). */
  onContentLayout(nextColumnHeight: number, isVisible: boolean): void;
  /** Native `<Scroll onScroll>` handler; never unpins due to layout/streaming growth. */
  onScroll(
    e: { offsetY: number; viewportHeight: number; contentHeight: number },
    isVisible: boolean,
  ): { autoExpandUpward: boolean };
  /** Explicitly enter follow mode and snap synchronously to bottom via native `scrollToEnd`. */
  pinToBottom(isVisible: boolean): void;
  /** Explicitly leave follow mode (e.g., jumping to a specific message or expanding history). */
  unpin(targetOffsetY?: number): void;
  /**
   * Leave follow mode while keeping the viewport locked in place (zero scrollTo / scrollToEnd).
   * Used when toggling inline collapsible content so expanding downward never pushes the page up.
   */
  unpinInPlace(): void;
  /** Record column height, offset, and optional head-row anchor before prepending older messages. */
  capturePrependAnchor(anchor?: { msgId: string; prevY: number }): void;
  /** Apply exact prepend offset delta when the captured head anchor row reports its post-prepend `y`. */
  onAnchorRowLayout(msgId: string, nextY: number, isVisible: boolean): boolean;
  /** Fallback to columnHeight delta at end of layout pass if the captured anchor row was replaced. */
  flushPendingPrependAnchor(isVisible: boolean): void;
  /**
   * Compensates scroll offset when virtualized/history rows ABOVE the current viewport expand or
   * shrink while `followMode === false`, keeping the reader's current line anchored in place.
   */
  compensateAboveViewportDelta(deltaH: number, isVisible: boolean): number;
  /** Switch conversation: restore saved non-bottom reading offset or start pinned at bottom. */
  resetForConversation(
    saved?: { offsetY: number; stickToBottom: boolean },
    isVisible?: boolean,
  ): void;
  /** Sync once when tab visibility toggles (stacked keep-alive: zero timers, zero rAF guessing). */
  onVisibilityChange(visible: boolean): void;
  /** Handle OS window blur/focus transitions (e.g. Alt+Tab back from an external app). */
  onWindowFocusChange(focused: boolean): void;
  /** Snapshot for per-conversation scroll persistence. */
  snapshot(): { offsetY: number; stickToBottom: boolean };
  /** Release references on unmount. */
  dispose(): void;
}

const UPWARD_NAV_KEYS = new Set(["PageUp", "ArrowUp", "Home"]);

/**
 * Pure sliding-window epoch rectifier for `rowLayouts`:
 * When a long chat appends a new message at the tail and the fixed tail window shifts forward
 * (e.g. `[m71..m120]` -> `[m72..m121]`), translates the surviving rows' `y` coordinates into the
 * new epoch synchronously so off-screen historical rows stay virtualized instead of remounting all
 * 48+ Markdown messages in one burst.
 * Strictly isolated to the same `convKey` (returns `null` on cross-session switches or top prepends).
 */
export function shiftEpochRowLayouts(params: {
  prevEpoch: string;
  nextEpoch: string;
  convKey: string;
  prevRects: Record<string, RowLayoutRect>;
  nextMessages: readonly Pick<ChatMessage, "id">[];
  defaultFirstRowY: number;
}): Record<string, RowLayoutRect> | null {
  const prefix = `${params.convKey}:`;
  if (!params.prevEpoch.startsWith(prefix) || !params.nextEpoch.startsWith(prefix)) {
    return null;
  }
  const nextFirstId = params.nextMessages[0]?.id;
  if (!nextFirstId) return null;
  const shiftedFirstRect = params.prevRects[nextFirstId];
  if (!shiftedFirstRect) return null;

  const prevFirstId = params.prevEpoch.slice(prefix.length);
  if (nextFirstId === prevFirstId) return null;
  const prevFirstY = params.prevRects[prevFirstId]?.y;
  if (prevFirstY !== undefined && shiftedFirstRect.y <= prevFirstY) return null;
  const baseY =
    prevFirstY !== undefined
      ? Math.max(prevFirstY, params.defaultFirstRowY)
      : params.defaultFirstRowY;
  const shiftY = shiftedFirstRect.y - baseY;
  if (prevFirstY === undefined && shiftY <= 0) return null;

  const nextRects: Record<string, RowLayoutRect> = {};
  let count = 0;
  for (let i = 0; i < params.nextMessages.length; i += 1) {
    const id = params.nextMessages[i]!.id;
    const prevRect = params.prevRects[id];
    if (!prevRect || prevRect.h <= 0 || prevRect.y < shiftedFirstRect.y) continue;
    nextRects[id] = { y: Math.max(0, prevRect.y - shiftY), h: prevRect.h };
    count += 1;
  }
  return count > 0 ? nextRects : null;
}

/**
 * Minimal timeline follow state machine built directly on nsh's native `scrollRef.scrollToEnd({ animated: false })`.
 * - Zero JS targetY estimation, zero settle timers, zero anchor reveal fallbacks.
 * - Unpins ONLY on genuine user upward scroll intent (wheel / drag / keyboard / stable-layout upward jump).
 * - Layout / streaming / composer-height changes while pinned simply invoke native `scrollToEnd({ animated: false })`.
 */
export function createTimelineFollowController(
  options: TimelineFollowOptions = {},
): TimelineFollowController {
  const padTop = options.contentPadTop ?? 16;
  const padBottom = options.contentPadBottom ?? 16;
  const stickThreshold = options.stickThresholdPx ?? STICK_THRESHOLD_PX;
  const jumpThreshold = options.jumpButtonThresholdPx ?? 80;
  const autoExpandTopThreshold = options.autoExpandTopThresholdPx ?? 80;
  const now = options.now ?? (() => Date.now());
  const convKeyOf = () => {
    try {
      return options.getConvKey?.();
    } catch {
      return undefined;
    }
  };

  const followMode = signal(true);
  const scrollOffsetY = signal(0);
  const viewportHeight = signal(0);
  const columnHeight = signal(0);

  let scrollRef: ScrollRef | null = null;
  let lastOffsetY = 0;
  let lastContentHeight = 0;
  let lastViewportHeight = 0;
  let lastLayoutViewportHeight = 0;
  let userDragging = false;
  let pendingUserUpIntent = false;
  let pendingScrollToEnd = false;
  let dirtyWhileHidden = false;
  let pendingPrependAnchor: {
    prevColumnHeight: number;
    prevScrollOffsetY: number;
    anchorMsgId?: string;
    anchorPrevY?: number;
  } | null = null;

  // C-258 anti-oscillation & focus-settle guards:
  // - Prevents `onScroll -> scrollToEnd -> onScroll` loops when native scroll floors/clamps a few
  //   sub-pixels short of `contentHeight - viewportHeight` or bounces ±1..2px on Alt+Tab focus return.
  // - Protects active downward native `smoothWheel` glides from being hard-snapped mid-glide.
  let lastSnapContentH = 0;
  let lastSnapViewportH = 0;
  let lastSnapOffsetY = -1;
  let onScrollSnapBurst = 0;
  let onScrollSnapWindowStart = 0;
  let lastDownWheelAt = -Infinity;
  let focusSettleUntilMs = -Infinity;
  let prevContentLayoutH = 0;
  let prevContentLayoutDelta = 0;
  let prevContentLayoutAt = -Infinity;

  const maxScrollOffset = computed(() =>
    Math.max(0, padTop + columnHeight() + padBottom - viewportHeight()),
  );
  const viewportTop = computed(() =>
    followMode() ? maxScrollOffset() : Math.min(scrollOffsetY(), maxScrollOffset()),
  );
  const showJumpToBottom = computed(
    () => !followMode() && maxScrollOffset() - viewportTop() > jumpThreshold,
  );

  const resetSnapGuards = () => {
    lastSnapContentH = 0;
    lastSnapViewportH = 0;
    lastSnapOffsetY = -1;
    onScrollSnapBurst = 0;
    onScrollSnapWindowStart = 0;
  };

  const scrollToBottomNative = (reason: string) => {
    if (!scrollRef) return;
    pendingScrollToEnd = true;
    if (isChatScrollDiagEnabled()) {
      recordChatScrollDiag({
        ts: now(),
        convKey: convKeyOf(),
        event: "scrollToEnd",
        offsetY: lastOffsetY,
        contentH: lastContentHeight || untracked(columnHeight),
        viewportH: lastViewportHeight || untracked(viewportHeight),
        followMode: untracked(followMode),
        detail: reason,
      });
    }
    scrollRef.scrollToEnd?.({ animated: false });
  };

  const scrollToNative = (y: number, reason: string) => {
    if (!scrollRef) return;
    if (isChatScrollDiagEnabled()) {
      recordChatScrollDiag({
        ts: now(),
        convKey: convKeyOf(),
        event: "scrollTo",
        offsetY: lastOffsetY,
        targetY: y,
        contentH: lastContentHeight || untracked(columnHeight),
        viewportH: lastViewportHeight || untracked(viewportHeight),
        followMode: untracked(followMode),
        detail: reason,
      });
    }
    scrollRef.scrollTo({ y, animated: false });
  };

  const releaseFollowAtCurrentBottom = () => {
    pendingUserUpIntent = true;
    pendingScrollToEnd = false;
    resetSnapGuards();
    if (untracked(followMode)) {
      const estimatedMax = Math.max(
        untracked(maxScrollOffset),
        Math.max(0, lastContentHeight - lastViewportHeight),
      );
      const currentY = Math.max(lastOffsetY, estimatedMax);
      lastOffsetY = currentY;
      scrollOffsetY.set(currentY);
      followMode.set(false);
    }
  };

  return {
    followMode,
    scrollOffsetY,
    viewportHeight,
    columnHeight,
    maxScrollOffset,
    viewportTop,
    showJumpToBottom,
    getLastOffsetY: () => lastOffsetY,
    attachRefs(scroll) {
      scrollRef = scroll;
    },
    onUserWheel(deltaY) {
      if (deltaY < 0) {
        lastDownWheelAt = -Infinity;
        const hasScrollable =
          Math.max(
            untracked(maxScrollOffset),
            Math.max(0, lastContentHeight - lastViewportHeight),
          ) > 0;
        if (hasScrollable) {
          // Immediately release followMode & mark upward intent so the very first tick is never snapped back to bottom.
          releaseFollowAtCurrentBottom();
        }
      } else if (deltaY > 0) {
        pendingUserUpIntent = false;
        lastDownWheelAt = now();
      }
    },
    onUserDragStart() {
      userDragging = true;
      pendingScrollToEnd = false;
      lastDownWheelAt = -Infinity;
      resetSnapGuards();
    },
    onUserDragEnd() {
      userDragging = false;
    },
    onUserNavKey(key) {
      if (UPWARD_NAV_KEYS.has(key) && untracked(maxScrollOffset) > 0) {
        releaseFollowAtCurrentBottom();
      }
    },
    onViewportLayout(nextViewportHeight, isVisible) {
      if (!isVisible || nextViewportHeight <= 0) return;
      const tNow = now();
      const threshold = tNow < focusSettleUntilMs ? 4 : 1;
      if (
        lastLayoutViewportHeight > 0 &&
        Math.abs(nextViewportHeight - lastLayoutViewportHeight) < threshold
      ) {
        return;
      }
      lastLayoutViewportHeight = nextViewportHeight;
      const prevH = untracked(viewportHeight);
      if (Math.abs(nextViewportHeight - prevH) >= 0.5) {
        viewportHeight.set(nextViewportHeight);
      }
      if (isChatScrollDiagEnabled()) {
        recordChatScrollDiag({
          ts: tNow,
          convKey: convKeyOf(),
          event: "viewportLayout",
          viewportH: nextViewportHeight,
          contentH: lastContentHeight,
          offsetY: lastOffsetY,
          followMode: untracked(followMode),
        });
      }
      if (untracked(followMode)) {
        resetSnapGuards();
        scrollToBottomNative("viewportLayout");
      }
    },
    onContentLayout(nextColumnHeight, isVisible) {
      if (nextColumnHeight <= 0) return;
      const prevH = untracked(columnHeight);
      const tNow = now();
      const delta = nextColumnHeight - prevH;
      const threshold = tNow < focusSettleUntilMs ? 4 : 1;
      if (Math.abs(delta) < threshold) return;

      // Detect rapid A <-> B alternating micro-bounce on columnHeight (e.g. ±2..12px repaint oscillation
      // on Alt+Tab restore) so it cannot self-excite `scrollToEnd` every frame.
      const isReverseMicroBounce =
        prevContentLayoutH > 0 &&
        tNow - prevContentLayoutAt < 250 &&
        Math.sign(delta) !== 0 &&
        Math.sign(delta) === -Math.sign(prevContentLayoutDelta) &&
        Math.abs(nextColumnHeight - prevContentLayoutH) <= 2 &&
        Math.abs(delta) <= 24;
      prevContentLayoutH = prevH;
      prevContentLayoutDelta = delta;
      prevContentLayoutAt = tNow;

      columnHeight.set(nextColumnHeight);
      if (isChatScrollDiagEnabled()) {
        recordChatScrollDiag({
          ts: tNow,
          convKey: convKeyOf(),
          event: isReverseMicroBounce ? "dampened" : "contentLayout",
          contentH: nextColumnHeight,
          viewportH: untracked(viewportHeight),
          offsetY: lastOffsetY,
          followMode: untracked(followMode),
          detail: isReverseMicroBounce ? `contentBounce:${delta}` : undefined,
        });
      }

      const anchor = pendingPrependAnchor;
      if (anchor && nextColumnHeight > anchor.prevColumnHeight) {
        // When we have a captured head-row anchor (`anchorMsgId`), defer compensation until that
        // row's own `onLayout` fires later in the same layout pass so height changes BELOW the
        // viewport can never corrupt the prepend scroll offset. Otherwise fall back to column delta.
        if (anchor.anchorMsgId !== undefined) {
          return;
        }
        pendingPrependAnchor = null;
        const deltaH = nextColumnHeight - anchor.prevColumnHeight;
        const targetY = Math.max(0, anchor.prevScrollOffsetY + deltaH);
        lastOffsetY = targetY;
        scrollOffsetY.set(targetY);
        if (isVisible) {
          scrollToNative(targetY, "prependAnchor");
        }
        return;
      }
      if (isReverseMicroBounce) {
        return;
      }
      if (untracked(followMode)) {
        if (isVisible) {
          resetSnapGuards();
          scrollToBottomNative("contentLayout");
        } else {
          dirtyWhileHidden = true;
        }
      }
    },
    onScroll(e, isVisible) {
      if (!isVisible || e.viewportHeight <= 0 || e.contentHeight <= 0) {
        return { autoExpandUpward: false };
      }
      const tNow = now();
      const prevOffsetY = lastOffsetY;
      const prevContentH = lastContentHeight;
      const prevViewportH = lastViewportHeight;

      lastOffsetY = e.offsetY;
      lastContentHeight = e.contentHeight;
      lastViewportHeight = e.viewportHeight;
      if (Math.abs(untracked(scrollOffsetY) - e.offsetY) > 1) {
        scrollOffsetY.set(e.offsetY);
      }
      if (untracked(viewportHeight) <= 0) {
        viewportHeight.set(e.viewportHeight);
      }

      const distance = Math.max(0, e.contentHeight - (e.offsetY + e.viewportHeight));
      const wasFollowing = untracked(followMode);

      if (isChatScrollDiagEnabled()) {
        recordChatScrollDiag({
          ts: tNow,
          convKey: convKeyOf(),
          event: "scroll",
          offsetY: e.offsetY,
          contentH: e.contentHeight,
          viewportH: e.viewportHeight,
          distance,
          followMode: wasFollowing,
        });
      }

      if (wasFollowing) {
        // Explicit user upward intent takes priority over everything — never snap back to bottom!
        if (pendingUserUpIntent) {
          pendingScrollToEnd = false;
          resetSnapGuards();
          followMode.set(false);
          return {
            autoExpandUpward: e.offsetY <= autoExpandTopThreshold && e.offsetY < prevOffsetY,
          };
        }
        if (distance <= 4) {
          pendingScrollToEnd = false;
          resetSnapGuards();
          return { autoExpandUpward: false };
        }
        const geomEps = tNow < focusSettleUntilMs ? 4 : 1.5;
        const geomChanged =
          prevContentH === 0 ||
          Math.abs(e.contentHeight - prevContentH) >= geomEps ||
          Math.abs(e.viewportHeight - prevViewportH) >= geomEps;
        const movedUpward = prevOffsetY > 0 && e.offsetY < prevOffsetY - 4;
        // Only unpin on genuine user upward intent (wheel / drag / stable-layout upward jump past threshold).
        const isUserUpScroll =
          (userDragging && movedUpward) ||
          (!geomChanged && movedUpward && distance > stickThreshold);

        if (isUserUpScroll) {
          pendingUserUpIntent = false;
          pendingScrollToEnd = false;
          resetSnapGuards();
          followMode.set(false);
          return {
            autoExpandUpward: e.offsetY <= autoExpandTopThreshold && e.offsetY < prevOffsetY,
          };
        }

        // Let an active downward native `smoothWheel` glide reach the bottom naturally without
        // firing a jarring `scrollToEnd({ animated: false })` hard-snap mid-glide.
        const inDownWheelGlide =
          tNow - lastDownWheelAt < 240 &&
          e.offsetY >= prevOffsetY - 1 &&
          e.contentHeight <= prevContentH + 1.5 &&
          e.viewportHeight >= prevViewportH - 1.5;
        if (inDownWheelGlide) {
          return { autoExpandUpward: false };
        }

        // During post-Alt+Tab focus settle, suppress non-growth micro-snaps so WM_ACTIVATE repaints
        // never kick off an `onScroll -> scrollToEnd` loop.
        if (tNow < focusSettleUntilMs && !geomChanged && distance <= stickThreshold) {
          if (isChatScrollDiagEnabled()) {
            recordChatScrollDiag({
              ts: tNow,
              convKey: convKeyOf(),
              event: "dampened",
              offsetY: e.offsetY,
              contentH: e.contentHeight,
              viewportH: e.viewportHeight,
              distance,
              followMode: true,
              detail: "focusSettle",
            });
          }
          return { autoExpandUpward: false };
        }

        // Convergence check: if we already called `scrollToEnd` for this exact geometry (within ±2px)
        // and native `<Scroll>` did not advance `offsetY` closer to the bottom, it is already clamped
        // at its physical maximum (e.g. fractional DPI floor) — do not loop `scrollToEnd`.
        const sameSnappedGeom =
          lastSnapContentH > 0 &&
          Math.abs(e.contentHeight - lastSnapContentH) < 2 &&
          Math.abs(e.viewportHeight - lastSnapViewportH) < 2 &&
          lastSnapOffsetY >= 0 &&
          e.offsetY <= lastSnapOffsetY + 1;
        if (sameSnappedGeom) {
          pendingScrollToEnd = false;
          if (isChatScrollDiagEnabled()) {
            recordChatScrollDiag({
              ts: tNow,
              convKey: convKeyOf(),
              event: "dampened",
              offsetY: e.offsetY,
              contentH: e.contentHeight,
              viewportH: e.viewportHeight,
              distance,
              followMode: true,
              detail: "clampedMax",
            });
          }
          return { autoExpandUpward: false };
        }

        // Burst circuit breaker: cap rapid `onScroll`-driven `scrollToEnd` loops when geometry oscillates.
        if (geomChanged || (!pendingScrollToEnd && distance > 4)) {
          if (tNow - onScrollSnapWindowStart > 250) {
            onScrollSnapWindowStart = tNow;
            onScrollSnapBurst = 0;
          }
          if (onScrollSnapBurst >= 4 && distance <= stickThreshold) {
            pendingScrollToEnd = false;
            if (isChatScrollDiagEnabled()) {
              recordChatScrollDiag({
                ts: tNow,
                convKey: convKeyOf(),
                event: "dampened",
                offsetY: e.offsetY,
                contentH: e.contentHeight,
                viewportH: e.viewportHeight,
                distance,
                followMode: true,
                detail: "burstCap",
              });
            }
            return { autoExpandUpward: false };
          }
          onScrollSnapBurst += 1;
          lastSnapContentH = e.contentHeight;
          lastSnapViewportH = e.viewportHeight;
          lastSnapOffsetY = e.offsetY;
          scrollToBottomNative(geomChanged ? "onScroll:geomChanged" : "onScroll:lag");
        }
        return { autoExpandUpward: false };
      }

      // Currently unpinned (reading history): never re-pin while upward wheel intent is still active.
      if (!pendingUserUpIntent && distance <= stickThreshold && e.offsetY >= prevOffsetY - 1) {
        resetSnapGuards();
        followMode.set(true);
        return { autoExpandUpward: false };
      }

      return {
        autoExpandUpward: e.offsetY <= autoExpandTopThreshold && e.offsetY < prevOffsetY,
      };
    },
    pinToBottom(isVisible) {
      pendingPrependAnchor = null;
      pendingUserUpIntent = false;
      lastDownWheelAt = -Infinity;
      resetSnapGuards();
      followMode.set(true);
      if (isVisible) {
        dirtyWhileHidden = false;
        scrollToBottomNative("pinToBottom");
      } else {
        dirtyWhileHidden = true;
      }
    },
    unpin(targetOffsetY) {
      pendingUserUpIntent = false;
      pendingScrollToEnd = false;
      lastDownWheelAt = -Infinity;
      resetSnapGuards();
      followMode.set(false);
      if (targetOffsetY !== undefined) {
        lastOffsetY = targetOffsetY;
        scrollOffsetY.set(targetOffsetY);
        scrollToNative(targetOffsetY, "unpin");
      }
    },
    unpinInPlace() {
      pendingPrependAnchor = null;
      pendingUserUpIntent = false;
      pendingScrollToEnd = false;
      lastDownWheelAt = -Infinity;
      resetSnapGuards();
      if (untracked(followMode)) {
        const currentY = untracked(maxScrollOffset);
        if (currentY > lastOffsetY) {
          lastOffsetY = currentY;
        }
        scrollOffsetY.set(lastOffsetY);
      }
      followMode.set(false);
    },
    capturePrependAnchor(anchor) {
      pendingScrollToEnd = false;
      lastDownWheelAt = -Infinity;
      resetSnapGuards();
      pendingPrependAnchor = {
        prevColumnHeight: untracked(columnHeight),
        prevScrollOffsetY: lastOffsetY,
        ...(anchor && Number.isFinite(anchor.prevY)
          ? { anchorMsgId: anchor.msgId, anchorPrevY: anchor.prevY }
          : {}),
      };
      pendingUserUpIntent = false;
      followMode.set(false);
    },
    onAnchorRowLayout(msgId, nextY, isVisible) {
      const anchor = pendingPrependAnchor;
      if (!anchor || anchor.anchorMsgId !== msgId || anchor.anchorPrevY === undefined) {
        return false;
      }
      const deltaH = nextY - anchor.anchorPrevY;
      if (deltaH <= 0) return false;
      pendingPrependAnchor = null;
      const targetY = Math.max(0, anchor.prevScrollOffsetY + deltaH);
      lastOffsetY = targetY;
      scrollOffsetY.set(targetY);
      if (isVisible) {
        scrollToNative(targetY, `prependAnchorRow:${Math.round(deltaH)}`);
      }
      return true;
    },
    flushPendingPrependAnchor(isVisible) {
      const anchor = pendingPrependAnchor;
      if (!anchor) return;
      const curColH = untracked(columnHeight);
      if (curColH <= anchor.prevColumnHeight) return;
      pendingPrependAnchor = null;
      const deltaH = curColH - anchor.prevColumnHeight;
      const targetY = Math.max(0, anchor.prevScrollOffsetY + deltaH);
      lastOffsetY = targetY;
      scrollOffsetY.set(targetY);
      if (isVisible) {
        scrollToNative(targetY, "prependAnchorFallback");
      }
    },
    compensateAboveViewportDelta(deltaH, isVisible) {
      if (!Number.isFinite(deltaH) || Math.abs(deltaH) < 1) return 0;
      if (untracked(followMode)) return 0;
      if (pendingPrependAnchor) return 0;
      const nextY = Math.max(0, lastOffsetY + deltaH);
      if (Math.abs(nextY - lastOffsetY) < 0.5) return 0;
      lastOffsetY = nextY;
      scrollOffsetY.set(nextY);
      if (isVisible) {
        scrollToNative(nextY, `compensate:${Math.round(deltaH)}`);
      }
      return deltaH;
    },
    resetForConversation(saved, isVisible = true) {
      pendingPrependAnchor = null;
      pendingUserUpIntent = false;
      userDragging = false;
      pendingScrollToEnd = false;
      dirtyWhileHidden = false;
      lastContentHeight = 0;
      lastDownWheelAt = -Infinity;
      focusSettleUntilMs = -Infinity;
      prevContentLayoutH = 0;
      prevContentLayoutDelta = 0;
      resetSnapGuards();
      if (saved && !saved.stickToBottom) {
        lastOffsetY = saved.offsetY;
        scrollOffsetY.set(saved.offsetY);
        followMode.set(false);
        if (isVisible) {
          scrollToNative(saved.offsetY, "resetRestore");
        }
      } else {
        followMode.set(true);
        if (isVisible) {
          scrollToBottomNative("resetPinned");
        } else {
          dirtyWhileHidden = true;
          lastOffsetY = 0;
          scrollOffsetY.set(0);
        }
      }
    },
    onVisibilityChange(visible) {
      if (isChatScrollDiagEnabled()) {
        recordChatScrollDiag({
          ts: now(),
          convKey: convKeyOf(),
          event: "visibility",
          offsetY: lastOffsetY,
          contentH: lastContentHeight,
          viewportH: lastViewportHeight,
          followMode: untracked(followMode),
          detail: visible ? "shown" : "hidden",
        });
      }
      if (!visible) {
        userDragging = false;
        pendingUserUpIntent = false;
        pendingScrollToEnd = false;
        lastDownWheelAt = -Infinity;
        resetSnapGuards();
        return;
      }
      // Stacked keep-alive preserves scroll offset natively. If pinned, sync once ONLY if
      // content grew while hidden (avoids redundant native commits on warm returns).
      if (untracked(followMode) && dirtyWhileHidden) {
        dirtyWhileHidden = false;
        resetSnapGuards();
        scrollToBottomNative("visibilityRestore");
      }
    },
    onWindowFocusChange(focused) {
      const tNow = now();
      if (isChatScrollDiagEnabled()) {
        recordChatScrollDiag({
          ts: tNow,
          convKey: convKeyOf(),
          event: "focus",
          offsetY: lastOffsetY,
          contentH: lastContentHeight,
          viewportH: lastViewportHeight,
          followMode: untracked(followMode),
          detail: focused ? "focused" : "blurred",
        });
      }
      if (!focused) {
        userDragging = false;
        pendingScrollToEnd = false;
        lastDownWheelAt = -Infinity;
        resetSnapGuards();
        return;
      }
      // Alt+Tab / OS focus return: arm a brief settle window so Win32 WM_ACTIVATE / DWM
      // sub-pixel layout/scroll echoes never trigger a self-excited `scrollToEnd` loop.
      pendingScrollToEnd = false;
      resetSnapGuards();
      focusSettleUntilMs = tNow + 200;
    },
    snapshot() {
      return {
        offsetY: lastOffsetY,
        stickToBottom: untracked(followMode),
      };
    },
    dispose() {
      scrollRef = null;
    },
  };
}

/**
 * Safely checks whether a `PasteEvent` reported unread oversized files.
 * Note: `nsh`'s `PasteEvent.tooLarge` is an `UnreadFile[]` array (truthy even when empty `[]`!),
 * so never use `Boolean(e.tooLarge)` directly.
 */
export function hasTooLargePasteFiles(e: { tooLarge?: unknown }): boolean {
  const raw = e.tooLarge;
  if (Array.isArray(raw)) return raw.length > 0;
  return raw === true;
}

export type PasteDaemonFallbackMode = "none" | "silent" | "fallback_too_large";

/**
 * Decides whether `handlePaste` should probe the daemon's `clipboard.readImage`:
 * - If `e.files` already delivered image attachment(s) -> `"none"` (never duplicate `clipboard-*.png`).
 * - If `tooLarge` has unread file(s) and no image was attached yet -> `"fallback_too_large"` (silent probe; error only if daemon also misses).
 * - If paste payload had no files, no URIs, no text, and no HTML -> `"silent"` (probe raw OS bitmap without error on miss).
 * - Otherwise -> `"none"`.
 */
export function resolvePasteDaemonFallback(params: {
  fileCount: number;
  builtImageCount: number;
  hasTooLarge: boolean;
  hasUris: boolean;
  hasText: boolean;
  hasHtml?: boolean;
}): PasteDaemonFallbackMode {
  if (params.builtImageCount > 0) return "none";
  if (params.hasTooLarge) return "fallback_too_large";
  if (params.fileCount === 0 && !params.hasUris && !params.hasText && !params.hasHtml) {
    return "silent";
  }
  return "none";
}

/**
 * Invisible formatting, bidi, soft-hyphen, and stray control characters that can trigger
 * DirectWrite/RichEdit font-fallback drift or corrupt pasted identifiers in the composer.
 */
const INVISIBLE_PASTE_CHARS_RE =
  /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

/** Non-breaking and typographic whitespace normalized to plain ASCII space on paste. */
const UNICODE_SPACE_RE = /[\u00A0\u1680\u2000-\u200A\u202F\u205F]/g;

/**
 * Normalizes any pasted string to pure plain text:
 * - Converts CRLF/CR to `\n`
 * - Replaces NBSP / typographic spaces with ASCII `" "`
 * - Strips zero-width / BOM / bidi / soft-hyphen / stray control characters
 */
export function sanitizePlainPasteText(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(UNICODE_SPACE_RE, " ")
    .replace(INVISIBLE_PASTE_CHARS_RE, "");
}

function stripHtmlToPlainText(html: string): string {
  if (!html) return "";
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|pre|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number.parseInt(n, 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    })
    .replace(/&amp;/gi, "&");
}

/**
 * Extracts pure plain text from a `PasteEvent`, stripping all HTML tags/styles/font attributes
 * and invisible formatting characters so pasted runs never mutate the Composer's uniform font.
 */
export function extractPlainPasteText(e: { text?: string; html?: string }): string {
  const fromText = typeof e.text === "string" && e.text.length > 0 ? e.text : "";
  if (fromText) return sanitizePlainPasteText(fromText);
  const fromHtml =
    typeof e.html === "string" && e.html.length > 0 ? stripHtmlToPlainText(e.html) : "";
  return sanitizePlainPasteText(fromHtml);
}

/**
 * Splices sanitized plain text into `current` at the active selection range and returns the
 * updated string plus the exact post-paste caret offset.
 */
export function splicePlainTextAtSelection(
  current: string,
  inserted: string,
  selection: ComposerSelectionRange,
): { value: string; caret: number } {
  const len = current.length;
  const start = Math.max(0, Math.min(len, Math.min(selection.start, selection.end)));
  const end = Math.max(start, Math.min(len, Math.max(selection.start, selection.end)));
  return {
    value: `${current.slice(0, start)}${inserted}${current.slice(end)}`,
    caret: start + inserted.length,
  };
}

/** Infers the post-edit caret offset from a `(prev, next)` text diff when `onSelectionChange` has not fired yet. */
export function inferCaretAfterChange(prev: string, next: string): number {
  let prefix = 0;
  const minLen = Math.min(prev.length, next.length);
  while (prefix < minLen && prev.charCodeAt(prefix) === next.charCodeAt(prefix)) {
    prefix += 1;
  }
  let suffix = 0;
  const maxSuffix = minLen - prefix;
  while (
    suffix < maxSuffix &&
    prev.charCodeAt(prev.length - 1 - suffix) === next.charCodeAt(next.length - 1 - suffix)
  ) {
    suffix += 1;
  }
  return next.length - suffix;
}

export function resolveHumanSenderLabel(userName: string | undefined): string {
  const trimmed = (userName ?? "").trim();
  return trimmed || "YOU";
}

async function uint8ToBase64(bytes: Uint8Array): Promise<string> {
  const g = globalThis as unknown as {
    Buffer?: { from: (u: Uint8Array) => { toString: (enc: string) => string } };
  };
  if (typeof g.Buffer?.from === "function") {
    return g.Buffer.from(bytes).toString("base64");
  }
  // Multiple-of-3 chunks avoid intermediate '=' padding and stay well within QuickJS apply() arg limits;
  // yielding every ~1.5 MB prevents hitting the 2000ms JS tick budget on 20MB screenshots.
  const parts: string[] = [];
  const chunk = 3072;
  const yieldStride = chunk * 512;
  for (let i = 0; i < bytes.length; i += chunk) {
    const sub = bytes.subarray(i, Math.min(i + chunk, bytes.length));
    const bin = String.fromCharCode.apply(null, sub as unknown as number[]);
    parts.push(btoa(bin));
    if (i > 0 && i % yieldStride === 0) {
      await new Promise<void>((r) => setTimeout(r, 0));
    }
  }
  return parts.join("");
}

export interface FileAttachmentBuildResult {
  attachment?: ChatAttachment;
  error?: string;
}

export async function fileToAttachmentResult(
  file: File,
  fallbackName?: string,
  locale: Locale = "zh",
): Promise<FileAttachmentBuildResult> {
  let name = file.name || fallbackName || `pasted-${attSeq}.png`;
  let mimeType = file.type || "application/octet-stream";
  const kind = classifyAttachmentKind(name, mimeType);
  let sizeBytes = file.size;
  let previewUrl: string | undefined;
  let dataUrl: string | undefined;
  let textPreview: string | undefined;

  if (kind === "image") {
    const transcoded = await preprocessImageFile(file, name, mimeType);
    let bytes: Uint8Array | null = null;

    if (transcoded) {
      name = transcoded.name;
      mimeType = transcoded.mimeType;
      sizeBytes = transcoded.bytes.byteLength;
      bytes = transcoded.bytes;
    }

    if (!bytes) {
      try {
        if (typeof file.bytes === "function") {
          bytes = await file.bytes();
        } else {
          bytes = new Uint8Array(await file.arrayBuffer());
        }
      } catch {
        return { error: t(locale, "composer.attachReadFailed", { name }) };
      }
    }

    if (!bytes || bytes.byteLength === 0) {
      return { error: t(locale, "composer.attachReadFailed", { name }) };
    }

    sizeBytes = bytes.byteLength;
    if (sizeBytes > MAX_ATTACHMENT_UPLOAD_BYTES) {
      return {
        error: t(locale, "composer.attachTooLarge", {
          name,
          size: formatAttachmentSize(sizeBytes),
          limit: `${Math.round(MAX_ATTACHMENT_UPLOAD_BYTES / (1024 * 1024))} MB`,
        }),
      };
    }

    dataUrl = `data:${mimeType};base64,${await uint8ToBase64(bytes)}`;
    // Always use persistent `dataUrl` instead of ephemeral `URL.createObjectURL(blob)` so
    // screenshots never break after hydration, restart, or blob revocation.
    previewUrl = dataUrl;
  } else if ((kind === "markdown" || kind === "code") && file.size <= 256 * 1024) {
    try {
      textPreview = await file.text();
    } catch {
      // ignore
    }
  }

  return {
    attachment: {
      id: `att-${Date.now()}-${attSeq++}`,
      name,
      kind,
      mimeType,
      sizeBytes,
      dataUrl,
      previewUrl,
      textPreview,
    },
  };
}

/** `>` / full-width `》` at position 0 of ANNA's composer opens the direct-mail Bot picker. */
const DIRECT_TRIGGER_RE = /^[>》]/;

export interface ComposerInputSync {
  /** Reactive draft text consumed by JS logic (`hasComposerInput`, triggers, persistence, send). */
  readonly draft: Signal<string>;
  /**
   * Controlled `value` prop bound to `<Input value={...} />`.
   * Remains `undefined` during normal user typing & image paste so `nsh` never bounces
   * `SetProp("value")` back into the native multiline `<Input>` (which resets scroll offset
   * and hides the bottom line when content exceeds `maxHeight`).
   * Temporarily carries the target string ONLY on programmatic overwrites (clear/restore/
   * mention/skill/queue-edit/inject), then releases back to `undefined` after commit.
   */
  readonly nativeValueProp: Signal<string | undefined>;
  /** Number of programmatic `value` prop pushes sent to native `<Input>` (for regression tests). */
  readonly programmaticPushCount: () => number;
  /** Sync JS `draft` from native user typing (`onChange`) without touching `nativeValueProp`. */
  syncFromUserInput: (nextVal: string) => void;
  /** Programmatically overwrite the native `<Input>` text and schedule release to uncontrolled. */
  setProgrammatic: (nextVal: string) => void;
  /** Clear any pending release timer on unmount. */
  dispose: () => void;
}

/**
 * Decouples JS reactive `draft` from the native `<Input multiline value={...} />` prop.
 *
 * - Normal user typing updates `draft` ONLY and never touches `nativeValueProp`, so `nsh`
 *   never bounces `SetProp("value")` back into the native multiline `<Input>` (which resets
 *   its internal scroll offset / hides the bottom line when content exceeds `maxHeight`).
 * - Programmatic overwrites (clear on send, draft restore on session switch, `@mention`/`/skill`
 *   completion, queue edit restore, handoff / visual-review injection) push explicitly via
 *   `setProgrammatic(nextVal)` using `{ equals: false }` so repeated identical resets (e.g.
 *   clearing to `""` on consecutive sends) always propagate cleanly.
 */
export function createComposerInputSync(
  initial = "",
  hooks?: { onProgrammaticChange?: (nextVal: string) => void },
): ComposerInputSync {
  const draft = signal(initial);
  const nativeValueProp = signal<string | undefined>(
    initial.length > 0 ? initial : undefined,
  );
  let pushCount = 0;
  let twoStepTimer: ReturnType<typeof setTimeout> | null = null;

  const cancelTwoStep = () => {
    if (twoStepTimer !== null) {
      clearTimeout(twoStepTimer);
      twoStepTimer = null;
    }
  };

  return {
    draft,
    nativeValueProp,
    programmaticPushCount: () => pushCount,
    syncFromUserInput(nextVal: string) {
      cancelTwoStep();
      if (untracked(draft) !== nextVal) {
        draft.set(nextVal);
      }
    },
    setProgrammatic(nextVal: string) {
      cancelTwoStep();
      draft.set(nextVal);
      pushCount += 1;
      hooks?.onProgrammaticChange?.(nextVal);
      const prevProp = untracked(nativeValueProp);
      if (nextVal === "") {
        // Toggle between `""` and `undefined` so `nsh`'s prop differ always observes a
        // distinct prop value and clears the native `<Input>` in a single commit.
        nativeValueProp.set(prevProp === "" ? undefined : "");
        return;
      }
      if (prevProp === nextVal) {
        // Rare case: programmatic restore to the exact same non-empty string after the user
        // edited the native input without changing `nativeValueProp`. Bounce across a tick
        // so `nsh` commits the fresh string cleanly.
        nativeValueProp.set(undefined);
        twoStepTimer = setTimeout(() => {
          twoStepTimer = null;
          if (untracked(draft) === nextVal) {
            nativeValueProp.set(nextVal);
          }
        }, 0);
        return;
      }
      nativeValueProp.set(nextVal);
    },
    dispose() {
      cancelTwoStep();
    },
  };
}

export interface ComposerScrollMetrics {
  lineHeight: number;
  minLines: number;
  maxLines: number;
}

export interface ComposerScrollSync {
  /** Clamped outer `<Scroll>` viewport height (`minH..maxH`). */
  readonly viewportHeight: Accessor<number>;
  /** Unclamped inner `<Input>` height (`max(minH, contentH) + 1 line` buffer). */
  readonly inputHeight: Accessor<number>;
  /** True only when measured text exceeds `maxH` (reveals outer scrollbar). */
  readonly canScroll: Accessor<boolean>;
  /** Current tracked vertical scroll offset of the outer `<Scroll>`. */
  readonly scrollY: () => number;
  /** Last caret vertical bounds inside `<Input>`. */
  readonly lastCaret: () => { top: number; height: number };
  attachScrollRef: (ref: ScrollRef | null) => void;
  onUserScroll: (offsetY: number) => void;
  onContentSizeChange: (height: number, opts?: { caretAtEnd?: boolean }) => void;
  onCaretMove: (caretTop: number, caretHeight: number) => void;
  requestRevealBottom: () => void;
  resetScroll: () => void;
}

/**
 * Coordinates an outer clamped `<Scroll>` viewport with an inner unbounded multiline `<Input>`.
 *
 * Why: `nsh`'s native multiline `<Input>` computes internal `scroll_offset_y` before Taffy
 * finishes expanding the input's own layout box on newline/wrap, causing a stale 1-line offset
 * and swallowing the bottom typing line near the viewport edge. Keeping `<Input>` 1 full line
 * taller than its measured `contentSize` inside a dedicated `<Scroll>` keeps `<Input>`'s own
 * internal scroll pinned at `0` forever and lets JS deterministically scroll the outer `<Scroll>`
 * on `onCaretMove` / `onContentSizeChange` so the active typing line is always visible.
 */
export function createComposerScrollSync(
  getMetrics: () => ComposerScrollMetrics,
): ComposerScrollSync {
  const rawContentHeight = signal(0);
  const caretLineHeight = signal(0);
  let scrollRef: ScrollRef | null = null;
  let scrollY = 0;
  let lastCaretTop = 0;
  let lastCaretH = 0;
  let pendingRevealBottom = false;

  const readBounds = () => {
    const m = untracked(getMetrics);
    const lineH = Math.max(1, m.lineHeight);
    const minH = lineH * Math.max(1, m.minLines);
    const maxH = Math.max(minH, lineH * Math.max(m.minLines, m.maxLines));
    return { lineH, minH, maxH };
  };

  const applyScrollTo = (targetY: number) => {
    const clamped = Math.max(0, Math.round(targetY * 10) / 10);
    if (Math.abs(clamped - scrollY) <= 0.5) return;
    scrollY = clamped;
    scrollRef?.scrollTo({ y: clamped, animated: false });
  };

  const viewportHeight = computed<number>(() => {
    const m = getMetrics();
    const lineH = Math.max(1, m.lineHeight);
    const minH = lineH * Math.max(1, m.minLines);
    const maxH = Math.max(minH, lineH * Math.max(m.minLines, m.maxLines));
    return Math.min(maxH, Math.max(minH, rawContentHeight()));
  });

  const inputHeight = computed<number>(() => {
    const m = getMetrics();
    const lineH = Math.max(1, m.lineHeight);
    const minH = lineH * Math.max(1, m.minLines);
    const bufferLine = Math.max(lineH, caretLineHeight());
    return Math.max(minH, rawContentHeight()) + bufferLine;
  });

  const canScroll = computed<boolean>(() => {
    const m = getMetrics();
    const lineH = Math.max(1, m.lineHeight);
    const maxH = lineH * Math.max(1, m.maxLines);
    return rawContentHeight() > maxH;
  });

  const ensureCaretVisible = (caretTop: number, caretH: number) => {
    const { lineH, minH, maxH } = readBounds();
    const effCaretH = Math.max(1, caretH || lineH);
    const caretBottom = caretTop + effCaretH;
    const ch = Math.max(minH, untracked(rawContentHeight));
    const effectiveContentH = Math.max(ch, caretBottom);
    const effectiveVh = Math.min(maxH, effectiveContentH);
    const maxScroll = Math.max(0, effectiveContentH - effectiveVh);
    if (maxScroll <= 0) {
      if (scrollY > 0.5) applyScrollTo(0);
      return;
    }
    if (caretBottom > scrollY + effectiveVh) {
      applyScrollTo(Math.min(maxScroll, caretBottom - effectiveVh));
    } else if (caretTop < scrollY) {
      applyScrollTo(Math.max(0, caretTop));
    }
  };

  return {
    viewportHeight,
    inputHeight,
    canScroll,
    scrollY: () => scrollY,
    lastCaret: () => ({ top: lastCaretTop, height: lastCaretH }),
    attachScrollRef(ref) {
      scrollRef = ref;
    },
    onUserScroll(offsetY) {
      const y = Number.isFinite(offsetY) ? Math.max(0, offsetY) : 0;
      const { maxH } = readBounds();
      if (untracked(rawContentHeight) <= maxH) {
        if (y > 0.5) {
          scrollY = 0;
          scrollRef?.scrollTo({ y: 0, animated: false });
        } else {
          scrollY = 0;
        }
        return;
      }
      scrollY = y;
    },
    onContentSizeChange(height, opts) {
      const nextH = Number.isFinite(height) ? Math.max(0, Math.ceil(height)) : 0;
      const prevH = untracked(rawContentHeight);
      if (prevH !== nextH) {
        rawContentHeight.set(nextH);
      }
      const { maxH, lineH } = readBounds();
      if (nextH <= maxH) {
        pendingRevealBottom = false;
        if (scrollY > 0.5) applyScrollTo(0);
        return;
      }
      if (pendingRevealBottom || (opts?.caretAtEnd && nextH > prevH)) {
        pendingRevealBottom = false;
        applyScrollTo(Math.max(0, nextH - maxH));
        return;
      }
      if (lastCaretH > 0) {
        ensureCaretVisible(lastCaretTop, lastCaretH || lineH);
      }
    },
    onCaretMove(caretTop, caretHeight) {
      const top = Number.isFinite(caretTop) ? Math.max(0, caretTop) : 0;
      const h = Number.isFinite(caretHeight) && caretHeight > 0 ? Math.ceil(caretHeight) : readBounds().lineH;
      lastCaretTop = top;
      lastCaretH = h;
      if (h > untracked(caretLineHeight)) {
        caretLineHeight.set(h);
      }
      pendingRevealBottom = false;
      ensureCaretVisible(top, h);
    },
    requestRevealBottom() {
      pendingRevealBottom = true;
      const { maxH } = readBounds();
      const ch = untracked(rawContentHeight);
      if (ch > maxH) {
        applyScrollTo(Math.max(0, ch - maxH));
      }
    },
    resetScroll() {
      pendingRevealBottom = false;
      lastCaretTop = 0;
      lastCaretH = 0;
      if (untracked(rawContentHeight) !== 0) {
        rawContentHeight.set(0);
      }
      scrollY = 0;
      scrollRef?.scrollTo({ y: 0, animated: false });
    },
  };
}
/** Queued messages listed in the strip above the Composer; the rest collapse into "+N". */
const QUEUE_STRIP_ROWS = 3;
/** Threshold (ms) after which a stuck `steer` queue item surfaces a clickable "Force steer" retry action. */
export const STEER_RETRY_HINT_MS = 8_000;
/** Threshold (ms) after which a stuck `steer` queue item triggers a silent `refreshChatQueues()` fallback. */
export const STEER_SYNC_FALLBACK_MS = 12_000;

/**
 * Merges a cancelled queued message's text & attachments back into the Composer for editing:
 * - Suppresses synthetic attachment placeholders (e.g. `[已发送 1 个附件]`) when attachments exist.
 * - Preserves any existing unsent composer draft gracefully (`queuedText\n\nexistingDraft`).
 * - Restores image attachment preview URLs (never keeping revoked `blob:` URLs) & deduplicates by id/path.
 */
export function mergeEditedQueueItemIntoComposer(
  item: Pick<ChatQueueItem, "text" | "attachments">,
  existingDraft: string,
  existingAttachments: readonly ChatAttachment[],
): { text: string; attachments: ChatAttachment[] } {
  const rawAttachments = item.attachments ?? [];
  const itemText =
    rawAttachments.length > 0 && isSyntheticAttachmentPlaceholder(item.text)
      ? ""
      : (item.text ?? "");
  let nextText: string;
  if (itemText.trim().length === 0) {
    nextText = existingDraft;
  } else if (existingDraft.trim().length === 0) {
    nextText = itemText;
  } else {
    nextText = `${itemText.trimEnd()}\n\n${existingDraft.trimStart()}`;
  }

  const normalizedIncoming: ChatAttachment[] = rawAttachments.map((att) => {
    const safePreview = sanitizeAttachmentPreviewUrl(att.previewUrl);
    const resolvedPreview =
      att.kind === "image"
        ? safePreview || resolveAttachmentImageSrc(att) || undefined
        : safePreview;
    return {
      ...att,
      ...(resolvedPreview ? { previewUrl: resolvedPreview } : {}),
    };
  });

  const seenIds = new Set<string>();
  const seenPaths = new Set<string>();
  const mergedAttachments: ChatAttachment[] = [];
  for (const att of [...normalizedIncoming, ...existingAttachments]) {
    if (att.id && seenIds.has(att.id)) continue;
    const normPath = att.path?.trim().toLowerCase();
    if (normPath && seenPaths.has(normPath)) continue;
    if (att.id) seenIds.add(att.id);
    if (normPath) seenPaths.add(normPath);
    mergedAttachments.push(att);
  }
  return { text: nextText, attachments: mergedAttachments };
}

/**
 * The animated `Λ N И Λ` wordmark already says "ANNA", so the plain-text brand is dropped from
 * the streaming sender: `ANNA` → "", `ANNA · 主控` → `主控`; other senders are kept verbatim.
 */
export function stripAnnaBrandFromSender(sender: string | null | undefined): string {
  const clean = (sender ?? "").trim();
  if (/^ANNA$/i.test(clean)) return "";
  const m = clean.match(/^ANNA\s*[·•:：|-]\s*(.+)$/i);
  return m ? m[1]!.trim() : clean;
}

/**
 * Formats the primary status text for the chat streaming indicator row (rendered next to the
 * animated `Λ N И Λ` wordmark, so the plain-text `ANNA` brand is never repeated):
 * - Active tool call present -> `正在等待 <tool>` / `Waiting for <tool>` (optionally prefixed with sender).
 * - Otherwise -> `正在思考与生成回复...` (optionally prefixed with sender).
 */
export function formatStreamingStatusText(params: {
  sender: string | null | undefined;
  toolName: string | null | undefined;
  locale: Locale;
}): string {
  const cleanTool = (params.toolName ?? "").trim();
  const base = cleanTool
    ? t(params.locale, "chat.waitingForTool", { tool: cleanTool })
    : t(params.locale, "chat.streamingLabel");
  const cleanSender = stripAnnaBrandFromSender(params.sender);
  return cleanSender ? `${cleanSender} · ${base}` : base;
}

/** Case-insensitive substring, else subsequence match (letters and CJK alike). */
export function fuzzyBotMatch(query: string, target: string): boolean {
  const q = query.toLowerCase();
  const s = target.toLowerCase();
  if (!q) return true;
  if (s.includes(q)) return true;
  let i = 0;
  for (const ch of s) {
    if (ch === q[i]) i += 1;
    if (i >= q.length) return true;
  }
  return false;
}

function routeCapsuleText(loc: Locale, rt: AnnaRouteTarget): string {
  if (rt.kind === "subagent") {
    const worker = rt.workerCode || rt.botName;
    const code = rt.cardCode || "";
    const key =
      rt.mode === "rework" ? "direct.capsuleSubagentRework" : "direct.capsuleSubagentSteer";
    return t(loc, key, { worker, code });
  }
  if (rt.kind === "followup") {
    const title = rt.context?.title ?? "";
    return t(loc, "direct.capsuleFollowup", {
      name: rt.botName,
      title: title.length > 28 ? `${title.slice(0, 28)}…` : title,
    });
  }
  return t(loc, "direct.capsuleDirect", { name: rt.botName });
}

export function buildClipboardImageAttachment(
  res: ClipboardImageResult | null | undefined,
  fallbackPreviewUrl?: string,
): ChatAttachment | null {
  if (!res?.found || !res.path) return null;
  const name = res.name || res.path.split(/[\\/]/).pop() || `clipboard-${Date.now()}.png`;
  return {
    id: `att-${Date.now()}-${attSeq++}`,
    name,
    kind: "image",
    mimeType: res.mimeType || "image/png",
    sizeBytes: res.sizeBytes,
    path: res.path,
    previewUrl: res.previewUrl || fallbackPreviewUrl || toFileUri(res.path),
  };
}

export function uriOrPathToAttachment(raw: string): ChatAttachment {
  const isFileUri = raw.startsWith("file://");
  let localPath = raw;
  if (isFileUri) {
    localPath = decodeURIComponent(raw.replace(/^file:\/\/\/?/i, "")).replace(/\//g, "\\");
    if (!/^[A-Za-z]:\\/.test(localPath) && !localPath.startsWith("\\")) {
      localPath = `/${localPath}`;
    }
  }
  const name = localPath.split(/[\\/]/).pop() || localPath;
  const kind = classifyAttachmentKind(name, "");
  return {
    id: `att-${Date.now()}-${attSeq++}`,
    name,
    kind,
    mimeType: kind === "image" ? "image/*" : "application/octet-stream",
    path: localPath,
    previewUrl: kind === "image" ? toFileUri(localPath) : undefined,
  };
}

export interface ChatQuoteItem {
  id: string;
  text: string;
  sender?: string;
}

let quoteSeq = 1;

export type CrossSessionMessageKind =
  | "initial_dispatch"
  | "new_task_dispatch"
  | "followup_dispatch"
  | "subagent_autowake"
  | "cross_project_dispatch";

export interface CrossSessionBubbleInfo {
  kind: CrossSessionMessageKind;
  badge: string;
  title: string;
  preview: string;
  markdown: string;
}

const AUTOWAKE_PREFIX_RE = /^\[ANNA SubAgent Auto-Wake\]\s*/i;
const CROSS_PROJECT_PREFIX_RE = /^\[来自顶层\s*ANNA[^\]]*\]\s*/i;

/**
 * Strips Markdown syntax (`##`, `**`, inline backticks, links, list markers, code fences)
 * into clean plain text for compact collapsed bubble titles and previews.
 */
export function stripMarkdownSyntaxForPreview(raw: string): string {
  if (!raw) return "";
  const lines = raw
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed || /^```/.test(trimmed) || /^[-*_]{3,}$/.test(trimmed)) return "";
      return trimmed
        .replace(/^#{1,6}\s+/, "")
        .replace(/^>\s*/, "")
        .replace(/^[-*+]\s+\[[ xX✓]\]\s+/, "")
        .replace(/^[-*+]\s+/, "")
        .replace(/^\d+[.)]\s+/, "")
        .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/`/g, "")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/__([^_]+)__/g, "$1")
        .replace(/\*([^*\n]+)\*/g, "$1")
        .replace(/~~([^~]+)~~/g, "$1")
        .replace(/\s+/g, " ")
        .trim();
    })
    .filter(Boolean);
  return lines.join(" ").replace(/\s+/g, " ").trim();
}

function clipBubbleText(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/**
 * Classifies cross-session / inter-agent messages (initial dispatch, follow-up dispatch,
 * sub-agent auto-wake handoff, cross-project dispatch) so they render once inside a unified
 * collapsible card with full `MarkdownMessage` rendering on expand.
 */
export function classifyCrossSessionMessage(
  msg: Pick<
    ChatMessage,
    | "kind"
    | "sender"
    | "subtag"
    | "text"
    | "routedFrom"
    | "dispatchMeta"
    | "visibility"
    | "autoWakeEscalated"
    | "autoWakeFinalDelivery"
    | "autoWakeSummary"
  >,
  locale: Locale = "zh",
): CrossSessionBubbleInfo | null {
  if (msg.kind === "decision" || msg.kind === "human") return null;
  const subtag = (msg.subtag ?? "").trim();
  const rawMd = (msg.text ?? "").trim();
  const dispatchKind = msg.dispatchMeta?.dispatchKind;

  let kind: CrossSessionMessageKind | null = null;
  // Classify explicit ANNA -> Worker dispatches & cross-project dispatches FIRST so
  // Worker session dispatch bubbles never get bypassed by Auto-Wake visibility flags.
  if (/^初次派单/i.test(subtag) || dispatchKind === "initial_spawn") {
    kind = "initial_dispatch";
  } else if (/^(?:新任务|新轮次派单)/i.test(subtag)) {
    kind = "new_task_dispatch";
  } else if (
    /^(?:续派指令|续接任务|验收打回返工|行级\s*Diff\s*批注)/i.test(subtag) ||
    dispatchKind === "followup_dispatch"
  ) {
    kind = "followup_dispatch";
  } else if (
    /^跨项目/i.test(subtag) ||
    CROSS_PROJECT_PREFIX_RE.test(rawMd) ||
    dispatchKind === "cross_project_dispatch"
  ) {
    kind = "cross_project_dispatch";
  } else {
    // Escalated / final-delivery / explicitly visible ANNA Auto-Wake replies render directly as
    // full ANNA messages rather than a collapsed 28px `↳` strip.
    if (
      msg.kind === "anna" &&
      (msg.autoWakeEscalated === true ||
        msg.autoWakeFinalDelivery === true ||
        msg.visibility === "visible")
    ) {
      return null;
    }
    if (
      (msg.kind === "anna" && isCollapsedAutoWakeMessage(msg)) ||
      /^auto-wake$/i.test(subtag) ||
      msg.routedFrom === "subagent_autowake" ||
      dispatchKind === "subagent_autowake" ||
      AUTOWAKE_PREFIX_RE.test(rawMd)
    ) {
      kind = "subagent_autowake";
    }
  }
  if (!kind) return null;

  const badge =
    kind === "subagent_autowake"
      ? t(locale, "chat.crossSessionAutoWake")
      : subtag ||
        (kind === "cross_project_dispatch"
          ? t(locale, "chat.crossSessionForward")
          : kind === "initial_dispatch"
            ? "初次派单"
            : kind === "new_task_dispatch"
              ? "新任务"
              : "续接任务");

  // Split into cleaned non-empty lines so the first meaningful line forms the crisp header title
  // and remaining lines form a compact plain-text preview (zero raw `##` or `**` tokens).
  const rawLines = rawMd
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^```/.test(line) && !/^[-*_]{3,}$/.test(line));

  const cleanedLines: string[] = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    let line = rawLines[i]!;
    if (i === 0 && kind === "subagent_autowake") {
      line = line.replace(AUTOWAKE_PREFIX_RE, "");
    }
    if (i === 0 && kind === "cross_project_dispatch" && CROSS_PROJECT_PREFIX_RE.test(line)) {
      line = line.replace(CROSS_PROJECT_PREFIX_RE, "");
      if (!line) continue;
    }
    const clean = stripMarkdownSyntaxForPreview(line);
    if (clean) cleanedLines.push(clean);
  }

  const firstLine = cleanedLines[0] ?? badge;
  const title = clipBubbleText(firstLine, 96);
  const restText = cleanedLines.slice(1).join(" · ").trim();
  const preview = restText ? clipBubbleText(restText, 140) : "";

  return {
    kind,
    badge,
    title,
    preview,
    markdown: rawMd,
  };
}

/**
 * Formats a `SYSTEM auto-wake` (`[ANNA SubAgent Auto-Wake]`) notification into an
 * ultra-compact 1-line summary (e.g. `ARCH-V2-CARBON 已提交交接`) so it occupies ~28px
 * in the chat stream until clicked to reveal the full Markdown handoff.
 */
export function formatAutoWakeCompactSummary(rawText: string, locale: Locale = "zh"): string {
  const firstLine =
    rawText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? "";
  const stripped = stripMarkdownSyntaxForPreview(firstLine.replace(AUTOWAKE_PREFIX_RE, ""));
  const m = stripped.match(/^子代理\s+([A-Za-z0-9_.-]+)(?:\s*[（(][^）)]*[）)])?\s*(.*)$/);
  if (m) {
    const code = m[1]!;
    const rest = (m[2] ?? "").trim();
    if (/已提交交接|anna_submit_handoff/i.test(rest)) {
      return t(locale, "chat.autoWakeSubmittedHandoff", { code });
    }
    if (/进入待验收|本轮执行结束|\(review\)/i.test(rest)) {
      return t(locale, "chat.autoWakeReadyReview", { code });
    }
    if (/执行异常失败|失败|\(failed\)/i.test(rest)) {
      return t(locale, "chat.autoWakeFailed", { code });
    }
    const cleanRest = rest.replace(/\s*\([^)]*\)\s*$/, "").trim();
    return cleanRest ? clipBubbleText(`${code} ${cleanRest}`, 64) : code;
  }
  return clipBubbleText(stripped || t(locale, "chat.crossSessionAutoWake"), 64);
}

/** Whether a message stream already contains a persisted initial dispatch message (`初次派单`). */
export function hasInitialDispatchMessageInList(
  messages: readonly Pick<ChatMessage, "kind" | "sender" | "subtag" | "text" | "routedFrom">[],
): boolean {
  return messages.some((m) => classifyCrossSessionMessage(m)?.kind === "initial_dispatch");
}

/**
 * Whether a message is a Worker handoff delivery card message.
 * Delivery cards are displayed exclusively in the right-hand Briefing/Overview pane
 * and must never render inline inside ChatView conversation streams (including legacy persisted rows).
 */
export function isHandoffDeliveryChatMessage(
  m: Pick<ChatMessage, "handoffCard" | "subtag">,
): boolean {
  return Boolean(m.handoffCard) || m.subtag === "handoff_delivery";
}

/**
 * Returns true when a message is a background/silent Auto-Wake wake-up or routine ANNA reply
 * that should be hidden from the main chat stream by default (revealed when `showProcessInChat`
 * is enabled). Decision cards and legacy historical messages without background metadata are
 * never hidden.
 */
export function isBackgroundAutoWakeChatMessage(
  m: Pick<
    ChatMessage,
    | "kind"
    | "decisionId"
    | "visibility"
    | "backgroundAutoWake"
    | "silent"
    | "autoWakeEscalated"
    | "autoWakeFinalDelivery"
  >,
): boolean {
  return isBackgroundAutoWakeMessage(m);
}

const STEER_INTERRUPTED_SUFFIX_RE =
  /(?:[\s\u00a0]*[（(]\s*(?:回复已被插话打断|reply\s+interrupted\s+by\s+steer)\s*[）)])+[\s\u00a0]*$/i;

/**
 * Strips redundant trailing steer-interruption placeholders such as `(回复已被插话打断)`,
 * `（回复已被插话打断）`, or `(Reply interrupted by steer)` so interrupted replies display
 * only the single clean status line (`chat.interruptedBySteer`) below the message body.
 */
export function stripSteerInterruptedSuffix(raw: string): { text: string; stripped: boolean } {
  if (!raw) return { text: "", stripped: false };
  if (!STEER_INTERRUPTED_SUFFIX_RE.test(raw)) {
    return { text: raw, stripped: false };
  }
  const cleaned = raw.replace(STEER_INTERRUPTED_SUFFIX_RE, "").trimEnd();
  return { text: cleaned, stripped: true };
}

/**
 * Resolves the deduplicated display body & effective interruption status for a chat message:
 * - For non-human messages with `interrupted === "steer"` OR a legacy persisted trailing
 *   `(回复已被插话打断)` / `（回复已被插话打断）` / `(Reply interrupted by steer)` marker,
 *   strips the trailing marker from the body and guarantees `effectiveInterrupted: "steer"`
 *   so only one concise status notice renders (and empty bodies render zero empty text block).
 */
export function resolveInterruptedMessageDisplay(
  msg: Pick<ChatMessage, "kind" | "text" | "interrupted">,
): { bodyText: string; effectiveInterrupted: ChatMessage["interrupted"] } {
  const rawText = msg.text ?? "";
  if (msg.kind === "human") {
    return { bodyText: rawText, effectiveInterrupted: msg.interrupted };
  }
  const { text, stripped } = stripSteerInterruptedSuffix(rawText);
  if (msg.interrupted === "steer" || stripped) {
    return {
      bodyText: text,
      effectiveInterrupted: msg.interrupted ?? "steer",
    };
  }
  return { bodyText: rawText, effectiveInterrupted: msg.interrupted };
}
function resolveMessageSourceMeta(
  store: AnnaStore,
  msg?: ChatMessage,
  paneLevel?: TalkLevel,
): { sourceProjectId?: string; sourceAgentId?: string } {
  const explicitAgentId = msg?.handoffCard?.subAgentId ?? msg?.agentId;
  const explicitProjectId = msg?.handoffCard?.projectId ?? msg?.projectId;
  if (explicitAgentId) {
    return {
      ...(explicitProjectId ? { sourceProjectId: explicitProjectId } : {}),
      sourceAgentId: explicitAgentId,
    };
  }
  const effectiveLevel = paneLevel ?? store.talkLevel();
  if (effectiveLevel === "agent") {
    const projId = store.activeProject().id;
    const agId = store.activeAgent().id;
    return {
      ...(projId ? { sourceProjectId: projId } : {}),
      ...(agId ? { sourceAgentId: agId } : {}),
    };
  }
  return explicitProjectId ? { sourceProjectId: explicitProjectId } : {};
}

export function formatQuotePreview(text: string, maxLen = 72): string {
  const flat = stripInlineMarkdownForQuoteSummary(text).replace(/\s+/g, " ").trim();
  if (flat.length <= maxLen) return flat;
  return `${flat.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

/** Converts pending quote capsules into Markdown blockquote syntax (`> ...`). */
export function formatMarkdownQuotes(quotes: readonly ChatQuoteItem[]): string {
  return quotes
    .map((q) => {
      const cleaned = q.text.trim();
      if (!cleaned) return "";
      return cleaned
        .split(/\r?\n/)
        .map((line) => (line.trim().length > 0 ? `> ${line}` : ">"))
        .join("\n");
    })
    .filter(Boolean)
    .join("\n\n");
}

/** Joins pending Markdown quote blocks ahead of the user's draft message. */
export function composeMessageWithQuotes(
  quotes: readonly ChatQuoteItem[],
  draftText: string,
): string {
  const quoteBlock = formatMarkdownQuotes(quotes);
  const body = draftText.trim();
  if (!quoteBlock) return draftText;
  if (!body) return quoteBlock;
  return `${quoteBlock}\n\n${body}`;
}

const ROW_HEIGHT_CACHE_MAX_CONVS = 8;
const ROW_HEIGHT_CACHE_MAX_PER_CONV = 200;
const CHAT_STREAM_ROW_GAP = 14;
/** Maximum number of concurrently kept-alive Sub-Agent chat panes (LRU pool). */
export const AGENT_KEEP_ALIVE_SLOTS = 2;

interface ConvRowHeightEntry {
  width: number;
  firstRowY: number;
  heights: Map<string, number>;
}

interface ChatSessionMemoryCache {
  drafts: PersistedComposerDraftMap;
  memAttachments: Map<string, ChatAttachment[]>;
  scrollByConv: Map<string, { offsetY: number; stickToBottom: boolean }>;
  rowHeightByConv: Map<string, ConvRowHeightEntry>;
  lastViewportHeight: number;
}

const storeChatSessionCache = new WeakMap<AnnaStore, ChatSessionMemoryCache>();

function getChatSessionCache(store: AnnaStore): ChatSessionMemoryCache {
  let cached = storeChatSessionCache.get(store);
  if (!cached) {
    cached = {
      drafts: {},
      memAttachments: new Map<string, ChatAttachment[]>(),
      scrollByConv: new Map<string, { offsetY: number; stickToBottom: boolean }>(),
      rowHeightByConv: new Map<string, ConvRowHeightEntry>(),
      lastViewportHeight: 0,
    };
    storeChatSessionCache.set(store, cached);
  }
  return cached;
}

function getConvRowHeightMap(
  cache: ChatSessionMemoryCache,
  convKey: string,
  viewportWidth: number,
): Map<string, number> {
  const existing = cache.rowHeightByConv.get(convKey);
  if (existing) {
    // Touch LRU order
    cache.rowHeightByConv.delete(convKey);
    if (viewportWidth > 0 && existing.width > 0 && Math.abs(existing.width - viewportWidth) > 4) {
      existing.heights.clear();
      existing.firstRowY = 0;
      existing.width = viewportWidth;
    } else if (viewportWidth > 0 && existing.width === 0) {
      existing.width = viewportWidth;
    }
    cache.rowHeightByConv.set(convKey, existing);
    return existing.heights;
  }
  if (cache.rowHeightByConv.size >= ROW_HEIGHT_CACHE_MAX_CONVS) {
    const oldestKey = cache.rowHeightByConv.keys().next().value;
    if (oldestKey !== undefined) {
      cache.rowHeightByConv.delete(oldestKey);
    }
  }
  const created: ConvRowHeightEntry = {
    width: viewportWidth,
    firstRowY: 0,
    heights: new Map<string, number>(),
  };
  cache.rowHeightByConv.set(convKey, created);
  return created.heights;
}

function getConvRowHeightEntry(
  cache: ChatSessionMemoryCache,
  convKey: string,
  viewportWidth: number,
): ConvRowHeightEntry {
  getConvRowHeightMap(cache, convKey, viewportWidth);
  return cache.rowHeightByConv.get(convKey)!;
}

function setConvRowHeight(
  cache: ChatSessionMemoryCache,
  convKey: string,
  viewportWidth: number,
  msgId: string,
  height: number,
): void {
  if (height <= 0) return;
  const map = getConvRowHeightMap(cache, convKey, viewportWidth);
  if (map.get(msgId) === height) return;
  if (!map.has(msgId) && map.size >= ROW_HEIGHT_CACHE_MAX_PER_CONV) {
    const oldestId = map.keys().next().value;
    if (oldestId !== undefined) map.delete(oldestId);
  }
  map.set(msgId, height);
}

/** Ordered conversation-level tabs: ANNA main chat (`global`) on the left, Sub-Agent (`agent`) on the right. */
export const CHAT_LEVEL_TABS: readonly SlidingTabDef<TalkLevel>[] = [
  { id: "global" },
  { id: "agent" },
];

/** Horizontal glide duration (ms) between ANNA main chat and Sub-Agent chat (`easePanel`). */
export const CHAT_LEVEL_SLIDE_DURATION_MS = 210;

/** Full tail render window for ANNA global chat once settled (matches P1 tail-window invariant). */
export const INITIAL_RENDER_WINDOW = 50;
/** Lightweight first-screen tail window mounted synchronously on cold/cross-agent switches (~2x viewport). */
export const FIRST_SCREEN_RENDER_WINDOW = 12;
/** Settled & warm-cached tail window for Sub-Agent panes (~5-8 screens); scrolling up auto-expands +50 seamlessly. */
export const AGENT_SETTLED_RENDER_WINDOW = 24;
/** Bounded tail window kept warm for the hidden recent Sub-Agent pane (matches settled window -> 0 ping-pong churn). */
export const HOT_AGENT_HIDDEN_WINDOW = AGENT_SETTLED_RENDER_WINDOW;
/** Chunk size for frame-paced progressive hydration from first-screen window to settled window. */
export const PROGRESSIVE_HYDRATE_STEP = 12;

interface ChatStreamPaneProps {
  paneLevel: TalkLevel;
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  sessionCache: ChatSessionMemoryCache;
  /** Optional explicit Sub-Agent binding when mounted inside the K=2 LRU AgentSlotPool. */
  boundTarget?: () => { projectId: string; agentId: string } | null;
  /** True when this pane's slot is the currently active conversation. */
  isPaneCurrent: () => boolean;
  /** True when Chat tab is visible AND this pane is active (drives scroll follow & timers). */
  isPaneVisible: () => boolean;
  /** Effective horizontal level-slide duration (ms) so deferred hydration/trim never competes with glide frames. */
  slideDurationMs: number;
  onQuote: (snippet: string, sender: string) => void;
  registerPinToBottom: (fn: (() => void) | null) => void;
  /** Optional external right-rail host in CenterStage so the tick rail stacks right below the 5 vertical mode buttons. */
  minimapHost?: ChatMinimapHost;
  /** Optional SideChat controller for assistant bubble writeback status. */
  sidechat?: SidechatController;
  /** True when an optional scene backdrop image is currently rendered behind the stream. */
  sceneBackdropActive?: () => boolean;
}

const IDLE_HISTORY_STATE = { loaded: true, loading: false, hasMore: false, oldestSeqId: null } as const;
const EMPTY_LIVE_TOOLS: ReturnType<AnnaStore["activeChatLiveTools"]> = [];

function ChatStreamPane(props: ChatStreamPaneProps) {
  const { store, paneLevel, sessionCache } = props;
  const isPaneCurrent = props.isPaneCurrent;
  const isPaneVisible = props.isPaneVisible;
  const activeId = (id: string): string | undefined => (isPaneCurrent() ? id : undefined);

  // Freeze the bound Sub-Agent target while `paneLevel === "agent"` is kept alive hidden,
  // so clicking project workspaces, switching to another LRU slot, or pruning unrelated projects
  // never tears down a hidden agent pane.
  const boundAgentTarget = computed<{ projectId: string; agentId: string } | null>((prev) => {
    if (paneLevel !== "agent") return null;
    if (props.boundTarget) {
      const explicit = props.boundTarget();
      if (!explicit) return prev ?? null;
      if (prev && prev.projectId === explicit.projectId && prev.agentId === explicit.agentId) {
        return prev;
      }
      return explicit;
    }
    if (store.talkLevel() !== "agent" && prev) return prev;
    const proj = store.activeProject();
    const ag = store.activeAgent();
    const next = { projectId: proj.id, agentId: ag.id };
    if (prev && prev.projectId === next.projectId && prev.agentId === next.agentId) return prev;
    return next;
  });

  const boundAgentProject = computed<Project>(() => {
    if (paneLevel !== "agent") return store.activeProject();
    if (isPaneCurrent()) return store.activeProject();
    const target = boundAgentTarget();
    if (!target) return store.activeProject();
    return store.projects().find((p) => p.id === target.projectId) ?? store.activeProject();
  });

  const boundAgent = computed<SubAgent>(() => {
    if (paneLevel !== "agent") return store.activeAgent();
    if (isPaneCurrent()) return store.activeAgent();
    const target = boundAgentTarget();
    if (!target) return store.activeAgent();
    const proj = boundAgentProject();
    return proj.agents.find((a) => a.id === target.agentId) ?? store.activeAgent();
  });

  const paneAccent = () => {
    if (paneLevel === "global") {
      return { color: props.palette().accentBar, tint: props.palette().accentTint };
    }
    return resolveProjectAccent(boundAgentProject().accentIndex, props.themeMode());
  };

  const getConversationImages = () =>
    collectConversationLightboxImages(untracked(allMessages), untracked(activeBasePath));

  // Tail-windowed rendering:
  // - `"global"` mounts `INITIAL_RENDER_WINDOW` (50) once at boot and stays kept-alive forever.
  // - `"agent"` mounts a lightweight `FIRST_SCREEN_RENDER_WINDOW` (14) synchronously on cold/agent switch
  //   and progressively hydrates up to `INITIAL_RENDER_WINDOW` (50) across idle frames after the slide.
  const RENDER_WINDOW_STEP = 50;
  const renderWindowSize = signal(
    paneLevel === "agent" ? FIRST_SCREEN_RENDER_WINDOW : INITIAL_RENDER_WINDOW,
  );

  const allMessages = computed<ChatMessage[]>((prev) => {
    const includeBackgroundAutoWake = store.settings().showProcessInChat;
    let next: ChatMessage[];
    if (paneLevel === "global") {
      next = store.globalState().messages.filter(
        (m) =>
          !isHandoffDeliveryChatMessage(m) &&
          (includeBackgroundAutoWake || !isBackgroundAutoWakeChatMessage(m)),
      );
    } else {
      const proj = boundAgentProject();
      const agent = boundAgent();
      const ownDecisions = proj.messages.filter(
        (m) => m.kind === "decision" && m.card?.agentId === agent.id,
      );
      next = [...agent.directMessages, ...ownDecisions].filter(
        (m) => !isHandoffDeliveryChatMessage(m),
      );
    }
    return sameMessageListRef(prev, next) ? prev! : next;
  });

  let isFollowingNow = () => true;
  const messagesToRender = computed<ChatMessage[]>((prev) => {
    const all = allMessages();
    const limit = renderWindowSize();
    let start = all.length <= limit ? 0 : all.length - limit;
    // C-258: While reading history (`followMode === false`), tail appends must NEVER transiently
    // evict `prev[0]` before the `renderWindowSize` effect runs (which would flip
    // `currentLayoutEpoch`, clear `rowLayouts`, and remount all virtualized rows).
    if (start > 0 && prev && prev.length > 0 && !isFollowingNow()) {
      const prevHeadId = prev[0]!.id;
      const headIdx = all.findIndex((m) => m.id === prevHeadId);
      if (headIdx >= 0 && headIdx < start) {
        start = headIdx;
      }
    }
    const next = start === 0 ? all : all.slice(start);
    return sameMessageListRef(prev, next) ? prev! : next;
  });

  const paneHistoryState = computed(() => {
    if (isPaneCurrent()) return store.activeChatHistoryState();
    if (paneLevel === "global") return store.chatHistoryStateFor("global");
    return IDLE_HISTORY_STATE;
  });
  const hasHiddenLocalMessages = computed(() => allMessages().length > messagesToRender().length);
  const canLoadEarlier = computed(
    () => hasHiddenLocalMessages() || paneHistoryState().hasMore,
  );

  const visiblePendingDecisionsForAnna = computed(() =>
    paneLevel === "global" ? store.allPendingDecisions() : [],
  );

  // Scoped streaming/turn state: when this pane is active we read the store's top-level accessors
  // (preserving any fixture mocks); when sliding out or kept alive hidden we read this pane's own
  // state (or idle fallback for inactive LRU agent slots) so hidden panes do zero reactive work.
  const showProcess = () => store.settings().showProcessInChat;
  const paneRunningTurn = computed(() => {
    if (isPaneCurrent()) return store.activeChatRunningTurn();
    if (paneLevel === "global") return store.chatRunningTurnFor("global");
    return null;
  });
  const paneIsStreaming = computed<boolean>(() => {
    if (isPaneCurrent()) return store.isStreaming();
    if (paneLevel === "global") return store.isConversationStreaming("anna");
    return false;
  });
  const paneStreamingText = computed<string>(() => {
    if (isPaneCurrent()) return store.streamingText();
    if (paneLevel === "global") return store.chatStreamStateFor("global").text;
    return "";
  });
  const paneStreamingSender = computed<string>(() => {
    if (isPaneCurrent()) return store.streamingSender();
    if (paneLevel === "global") {
      return store.chatStreamStateFor("global").sender || paneRunningTurn()?.scope.name || "";
    }
    return "";
  });
  const paneStreamingTurnId = computed<string>(() => {
    if (isPaneCurrent()) return store.streamingTurnId();
    if (paneLevel === "global") {
      return store.chatStreamStateFor("global").turnId || paneRunningTurn()?.turnId || "";
    }
    return "";
  });
  const liveStep = computed(() => {
    if (isPaneCurrent()) return store.activeChatLiveStep();
    if (paneLevel === "global") return store.chatLiveStepFor("global");
    return null;
  });
  const liveTools = computed(() => {
    if (isPaneCurrent()) return store.activeChatLiveTools();
    if (paneLevel === "global") return store.chatLiveToolsFor("global");
    return EMPTY_LIVE_TOOLS;
  });
  const liveToolsTriggerRef = signal<ViewRef | null>(null);
  const liveToolsExpanded = signal(false);
  let lastExpandedTurnId = "";
  effect(() => {
    const generating = isChatGenerating();
    const visible = isPaneVisible();
    const tid = paneStreamingTurnId();
    const count = liveTools().length;
    const turnSwitched = Boolean(tid && lastExpandedTurnId && tid !== lastExpandedTurnId);
    if (tid) lastExpandedTurnId = tid;
    if (!generating || !visible || count === 0 || turnSwitched) {
      untracked(() => {
        if (liveToolsExpanded()) liveToolsExpanded.set(false);
      });
    }
  });
  const showLiveLineInChat = () => showProcess();
  const isChatGenerating = computed(
    () =>
      paneIsStreaming() ||
      paneRunningTurn() !== null ||
      (showProcess() && liveStep() !== null),
  );

  // Anti-flicker hold for the streaming status line's tool name
  const stableLiveToolName = signal<string | null>(null);
  let lastToolShownAt = 0;
  let lastToolHoldTurnId = "";
  let toolHoldReleaseTimer: ReturnType<typeof setTimeout> | null = null;
  effect(() => {
    const generating = isChatGenerating();
    const processVisible = showProcess();
    const curTurnId = paneStreamingTurnId();
    const rawTool = processVisible ? (liveStep()?.toolName ?? null) : null;
    if (!generating || !processVisible) {
      if (toolHoldReleaseTimer) {
        clearTimeout(toolHoldReleaseTimer);
        toolHoldReleaseTimer = null;
      }
      lastToolShownAt = 0;
      lastToolHoldTurnId = "";
      untracked(() => {
        if (stableLiveToolName() !== null) stableLiveToolName.set(null);
      });
      return;
    }
    if (lastToolHoldTurnId && curTurnId !== lastToolHoldTurnId) {
      if (toolHoldReleaseTimer) {
        clearTimeout(toolHoldReleaseTimer);
        toolHoldReleaseTimer = null;
      }
      lastToolShownAt = 0;
      untracked(() => {
        if (stableLiveToolName() !== null) stableLiveToolName.set(null);
      });
    }
    lastToolHoldTurnId = curTurnId;

    if (rawTool) {
      if (toolHoldReleaseTimer) {
        clearTimeout(toolHoldReleaseTimer);
        toolHoldReleaseTimer = null;
      }
      lastToolShownAt = Date.now();
      untracked(() => {
        if (stableLiveToolName() !== rawTool) stableLiveToolName.set(rawTool);
      });
      return;
    }

    const shown = untracked(() => stableLiveToolName());
    if (!shown) return;
    const remaining = MIN_TOOL_STATUS_HOLD_MS - (Date.now() - lastToolShownAt);
    if (remaining <= 0) {
      if (toolHoldReleaseTimer) {
        clearTimeout(toolHoldReleaseTimer);
        toolHoldReleaseTimer = null;
      }
      untracked(() => stableLiveToolName.set(null));
      return;
    }
    if (!toolHoldReleaseTimer) {
      toolHoldReleaseTimer = setTimeout(() => {
        toolHoldReleaseTimer = null;
        if (!isChatGenerating() || !(liveStep()?.toolName ?? null)) {
          stableLiveToolName.set(null);
        }
      }, remaining);
    }
  });
  effect(() => () => {
    if (toolHoldReleaseTimer) {
      clearTimeout(toolHoldReleaseTimer);
      toolHoldReleaseTimer = null;
    }
  });

  // R-6: For `"global"`, anchor `activeBasePath` permanently to the initial resolved project path
  // (decoupled from RightPane `briefingProjectFilter` and Sub-Agent peeks) so clicking Briefing V2
  // project filter pills or LeftSidebar project cards triggers 0 Markdown re-parses in ANNA chat.
  // For `"agent"`, follow the bound agent's own project path.
  const activeBasePath = computed<string | undefined>((prev) => {
    if (paneLevel === "agent") {
      return boundAgentProject().path || undefined;
    }
    if (prev) return prev;
    return store.activeProject().path || undefined;
  });

  const hasInitialDispatchMessage = computed<boolean>(
    () => paneLevel === "agent" && hasInitialDispatchMessageInList(allMessages()),
  );
  const hasWorkerOutput = computed<boolean>(
    () =>
      allMessages().some((m) => m.kind === "worker" || m.kind === "human") ||
      paneIsStreaming() ||
      (showProcess() && liveStep() !== null),
  );

  const activeSubAgentMeta = computed<SubAgent | null>(() =>
    paneLevel === "agent" && Boolean(boundAgent().id) ? boundAgent() : null,
  );
  const showSubAgentWaiting = computed<boolean>(() => {
    const agent = activeSubAgentMeta();
    return (
      hasInitialDispatchMessage() &&
      Boolean(agent && (agent.status === "running" || agent.status === "queued")) &&
      !hasWorkerOutput()
    );
  });

  // Single-source-of-truth timeline follow state machine
  const CONTENT_PAD_TOP = 44;
  const CONTENT_PAD_BOTTOM = 16;
  const AUTO_EXPAND_COOLDOWN_MS = 300;
  let lastAutoExpandAt = 0;

  const follow = createTimelineFollowController({
    contentPadTop: CONTENT_PAD_TOP,
    contentPadBottom: CONTENT_PAD_BOTTOM,
    stickThresholdPx: STICK_THRESHOLD_PX,
    jumpButtonThresholdPx: 80,
    autoExpandTopThresholdPx: 80,
    getConvKey: () => untracked(conversationKey),
  });
  isFollowingNow = () => untracked(follow.followMode);

  cleanup(() => {
    follow.dispose();
  });

  // Frame-paced progressive hydration & deferred hidden-pane window trim:
  // Keeps synchronous click commits ultra-light (14 messages on cold/different-agent switch,
  // 0 mounts on warm return), then hydrates up to `INITIAL_RENDER_WINDOW` (50) after the slide
  // finishes and trims hidden at-bottom panes without competing with transition frames.
  let hydrateTimer: ReturnType<typeof setTimeout> | null = null;
  let hydrateRaf: number | undefined;
  let hiddenTrimTimer: ReturnType<typeof setTimeout> | null = null;

  const cancelProgressiveHydration = () => {
    if (hydrateTimer !== null) {
      clearTimeout(hydrateTimer);
      hydrateTimer = null;
    }
    if (hydrateRaf !== undefined && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(hydrateRaf);
      hydrateRaf = undefined;
    }
  };

  const cancelHiddenTrim = () => {
    if (hiddenTrimTimer !== null) {
      clearTimeout(hiddenTrimTimer);
      hiddenTrimTimer = null;
    }
  };

  const scheduleProgressiveHydration = (
    targetKey: string,
    initialDelayMs: number,
    targetWindow = INITIAL_RENDER_WINDOW,
  ) => {
    cancelProgressiveHydration();
    const step = () => {
      hydrateTimer = null;
      hydrateRaf = undefined;
      if (!untracked(isPaneVisible) || untracked(conversationKey) !== targetKey) return;
      const total = untracked(allMessages).length;
      const cur = untracked(renderWindowSize);
      const goal = Math.min(targetWindow, total);
      if (cur >= goal) return;
      const next = Math.min(goal, cur + PROGRESSIVE_HYDRATE_STEP);
      if (!untracked(follow.followMode)) {
        follow.capturePrependAnchor();
      }
      renderWindowSize.set(next);
      if (next < goal) {
        if (typeof requestAnimationFrame === "function") {
          hydrateRaf = requestAnimationFrame(step);
        } else {
          hydrateTimer = setTimeout(step, 16);
        }
      }
    };
    if (initialDelayMs > 0) {
      hydrateTimer = setTimeout(step, initialDelayMs);
    } else if (typeof requestAnimationFrame === "function") {
      hydrateRaf = requestAnimationFrame(step);
    } else {
      hydrateTimer = setTimeout(step, 16);
    }
  };

  const scheduleHiddenTrim = (targetKey: string, maxHiddenWindow: number) => {
    cancelHiddenTrim();
    const delayMs = Math.max(40, props.slideDurationMs + 48);
    hiddenTrimTimer = setTimeout(() => {
      hiddenTrimTimer = null;
      if (untracked(isPaneVisible) || untracked(conversationKey) !== targetKey) return;
      if (untracked(follow.followMode) && untracked(renderWindowSize) > maxHiddenWindow) {
        renderWindowSize.set(maxHiddenWindow);
      }
    }, delayMs);
  };

  cleanup(() => {
    cancelProgressiveHydration();
    cancelHiddenTrim();
  });

  // While the reader is browsing history (`followMode === false`), incoming messages at the bottom
  // must NEVER evict rows from the top of the tail window (which would shift the viewport upward).
  let prevAllMessagesCount = untracked(allMessages).length;
  effect(() => {
    const count = allMessages().length;
    const delta = count - prevAllMessagesCount;
    prevAllMessagesCount = count;
    if (delta > 0 && !untracked(follow.followMode)) {
      untracked(() => {
        if (count > renderWindowSize()) {
          renderWindowSize.update((n) => n + delta);
        }
      });
    }
  });

  const settledRenderWindow =
    paneLevel === "agent" ? AGENT_SETTLED_RENDER_WINDOW : INITIAL_RENDER_WINDOW;

  const captureHeadPrependAnchor = () => {
    const msgs = untracked(messagesToRender);
    const headId = msgs[0]?.id;
    const headRect = headId ? untracked(rowLayouts).rects[headId] : undefined;
    follow.capturePrependAnchor(
      headId && headRect ? { msgId: headId, prevY: headRect.y } : undefined,
    );
  };
  const expandLocalRenderWindow = () => {
    if (!untracked(hasHiddenLocalMessages)) return false;
    cancelProgressiveHydration();
    captureHeadPrependAnchor();
    renderWindowSize.update((n) => Math.max(settledRenderWindow, n) + RENDER_WINDOW_STEP);
    return true;
  };
  const handleLoadEarlierMessages = () => {
    if (expandLocalRenderWindow()) return;
    if (paneHistoryState().loading) return;
    cancelProgressiveHydration();
    captureHeadPrependAnchor();
    renderWindowSize.update((n) => Math.max(n, untracked(allMessages).length) + RENDER_WINDOW_STEP);
    void store.loadChatOlderHistoryFor(paneLevel);
  };

  const conversationKey = computed(() => {
    if (paneLevel === "global") return "global";
    const target = boundAgentTarget();
    return target ? `agent:${target.projectId}:${target.agentId}` : "agent::";
  });
  let lastLoadedConvKey = "";
  let prevConvKey: string | null = null;

  const saveScrollSnapshot = (convKey: string) => {
    const snap = follow.snapshot();
    if (snap.stickToBottom) {
      sessionCache.scrollByConv.delete(convKey);
    } else {
      sessionCache.scrollByConv.set(convKey, snap);
    }
  };

  const handleScroll = (e: ScrollEvent) => {
    const visible = untracked(isPaneVisible);
    const { autoExpandUpward } = follow.onScroll(
      {
        offsetY: e.offset.y,
        viewportHeight: e.size.height,
        contentHeight: e.contentSize.height,
      },
      visible,
    );
    if (!visible) return;
    saveScrollSnapshot(untracked(conversationKey));
    if (autoExpandUpward && untracked(hasHiddenLocalMessages)) {
      const now = Date.now();
      if (now - lastAutoExpandAt >= AUTO_EXPAND_COOLDOWN_MS) {
        lastAutoExpandAt = now;
        expandLocalRenderWindow();
      }
    }
  };
  const handleWheel = (e: WheelEvent) => {
    if (isContextMenuOpen()) closeContextMenu();
    if (!untracked(isPaneVisible)) return;
    if (isChatScrollDiagEnabled()) {
      recordChatScrollDiag({
        convKey: untracked(conversationKey),
        event: "wheel",
        deltaY: e.delta.y,
        deltaMode: e.deltaMode,
        offsetY: follow.getLastOffsetY(),
        followMode: untracked(follow.followMode),
      });
    }
    // Pure observer on `<Scroll {...glideScroll()} onWheel={handleWheel}>`:
    // Unpins followMode immediately on upward wheel while letting nsh's native Rust 120Hz
    // `smoothWheel` engine perform all mouse-wheel gliding, notch folding, and 1:1 trackpad scroll.
    follow.onUserWheel(e.delta.y);
  };
  const handleScrollKeyDown = (e: KeyEvent) => {
    if (!untracked(isPaneVisible)) return;
    follow.onUserNavKey(e.key);
  };

  const showJumpToBottom = follow.showJumpToBottom;
  const jumpToBottom = () => {
    cancelProgressiveHydration();
    if (untracked(renderWindowSize) > settledRenderWindow) {
      renderWindowSize.set(settledRenderWindow);
    }
    follow.pinToBottom(untracked(isPaneVisible));
    saveScrollSnapshot(untracked(conversationKey));
  };

  props.registerPinToBottom(jumpToBottom);
  cleanup(() => props.registerPinToBottom(null));

  // OS window blur/focus hygiene (Alt+Tab from external apps): arm focus settle window without
  // firing redundant `scrollToEnd` calls when window focus toggles on unchanged geometry.
  let wasWinFocused = untracked(isDesktopWindowFocused);
  effect(() => {
    const focused = isDesktopWindowFocused();
    if (focused === wasWinFocused) return;
    wasWinFocused = focused;
    untracked(() => {
      if (isPaneVisible()) {
        follow.onWindowFocusChange(focused);
      }
    });
  });

  // Stacked keep-alive visibility sync:
  // - Leaving this pane snapshots its scroll state without disturbing native `<Scroll>` offset.
  // - Deferred hidden-window trim releases off-screen Markdown subtrees after the slide settles
  //   (`global` -> 50, `agent` -> 20) while preserving exact scroll anchors when unpinned.
  // - Returning to this pane snaps once ONLY if in follow mode; if reading history, scroll stays put!
  let wasPaneVisible = untracked(isPaneVisible);
  effect(() => {
    const visible = isPaneVisible();
    if (visible === wasPaneVisible) return;
    wasPaneVisible = visible;
    untracked(() => {
      const curKey = conversationKey();
      if (!visible) {
        cancelProgressiveHydration();
        clearAllPendingMeasures();
        saveScrollSnapshot(curKey);
        follow.onVisibilityChange(false);
        const hiddenCap = paneLevel === "agent" ? HOT_AGENT_HIDDEN_WINDOW : INITIAL_RENDER_WINDOW;
        if (follow.followMode() && renderWindowSize() > hiddenCap) {
          scheduleHiddenTrim(curKey, hiddenCap);
        }
        return;
      }
      cancelHiddenTrim();
      follow.onVisibilityChange(true);
      if (
        paneLevel === "agent" &&
        renderWindowSize() < settledRenderWindow &&
        allMessages().length > renderWindowSize()
      ) {
        const delayMs = isAppMotionReduced() ? 0 : props.slideDurationMs + 32;
        scheduleProgressiveHydration(curKey, delayMs, settledRenderWindow);
      }
    });
  });
  cleanup(() => {
    saveScrollSnapshot(untracked(conversationKey));
  });

  // Message tick rail & epoch-isolated row layout cache (R-1):
  interface EpochRowLayouts {
    epoch: string;
    rects: Record<string, RowLayoutRect>;
  }
  const currentLayoutEpoch = computed(
    () => `${conversationKey()}:${messagesToRender()[0]?.id ?? ""}`,
  );
  let lastViewportWidth = 0;
  // Prefix-sum seeded rects for hydrated Worker revisits so Commit #1 virtualizes off-screen rows
  // without mounting & unmounting them in a 2nd commit (never used for scroll positioning).
  const seededEpochState = computed<{
    epoch: string;
    rects: Record<string, RowLayoutRect>;
    totalH: number;
  }>(() => {
    const key = conversationKey();
    const msgs = messagesToRender();
    const epoch = `${key}:${msgs[0]?.id ?? ""}`;
    if (paneLevel !== "agent" || msgs.length <= 2) {
      return { epoch, rects: {}, totalH: 0 };
    }
    const heightEntry = sessionCache.rowHeightByConv.get(key);
    if (
      !heightEntry ||
      heightEntry.heights.size === 0 ||
      (lastViewportWidth > 0 &&
        heightEntry.width > 0 &&
        Math.abs(heightEntry.width - lastViewportWidth) > 4)
    ) {
      return { epoch, rects: {}, totalH: 0 };
    }
    let yCursor = heightEntry.firstRowY > 0 ? heightEntry.firstRowY : untracked(canLoadEarlier) ? 44 : 0;
    const rects: Record<string, RowLayoutRect> = {};
    for (let i = 0; i < msgs.length; i += 1) {
      const m = msgs[i]!;
      const h = heightEntry.heights.get(m.id);
      if (!h || h <= 0) return { epoch, rects: {}, totalH: 0 };
      rects[m.id] = { y: yCursor, h };
      yCursor += h + CHAT_STREAM_ROW_GAP;
    }
    return { epoch, rects, totalH: Math.max(0, yCursor - CHAT_STREAM_ROW_GAP) };
  });
  const rowLayouts = signal<EpochRowLayouts>({
    epoch: untracked(currentLayoutEpoch),
    rects: {},
  });
  // Frame-atomic layout geometry for virtualization & minimap (C-235):
  // Native `nsh` dispatches `onLayout` top-down (`<Scroll>` -> `chat-stream-column` -> `chat-msg-row-*`)
  // within the same JS turn. Coalescing `virtViewportHeight`, `virtColumnHeight`, and all row `rects`
  // into a single microtask `batch()` guarantees `virtualizedRowIds` never evaluates against a
  // half-updated frame where parent `columnHeight` changed before child row `onLayout`s arrived.
  const virtViewportHeight = signal(0);
  const virtColumnHeight = signal(0);
  let pendingVirtViewportHeight: number | null = null;
  let pendingVirtColumnHeight: number | null = null;
  let pendingAboveViewportDeltaH = 0;
  const pendingDeltaBaseH = new Map<string, number>();
  let geomFlushScheduled = false;
  let geomFlushTimer: ReturnType<typeof setTimeout> | undefined;
  let geomDisposed = false;

  const widthResizeSettleTick = signal(0);
  let widthResizeUntilMs = 0;
  let widthResizeSettleTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingContentHeightAfterResize: number | null = null;

  const cancelWidthResizeSettle = () => {
    if (widthResizeSettleTimer !== undefined) {
      clearTimeout(widthResizeSettleTimer);
      widthResizeSettleTimer = undefined;
    }
  };

  const cancelPendingRowBatch = () => {
    geomFlushScheduled = false;
    if (geomFlushTimer !== undefined) {
      clearTimeout(geomFlushTimer);
      geomFlushTimer = undefined;
    }
  };

  const flushLayoutGeometry = () => {
    geomFlushScheduled = false;
    if (geomFlushTimer !== undefined) {
      clearTimeout(geomFlushTimer);
      geomFlushTimer = undefined;
    }
    if (geomDisposed) return;
    if (Date.now() < widthResizeUntilMs) {
      geomFlushScheduled = true;
      geomFlushTimer = setTimeout(flushLayoutGeometry, 48);
      return;
    }
    const nextVh = pendingVirtViewportHeight;
    const nextColH = pendingVirtColumnHeight;
    const aboveDeltaH = pendingAboveViewportDeltaH;
    pendingVirtViewportHeight = null;
    pendingVirtColumnHeight = null;
    pendingAboveViewportDeltaH = 0;
    pendingDeltaBaseH.clear();
    batch(() => {
      if (
        nextVh !== null &&
        nextVh > 0 &&
        Math.abs(nextVh - untracked(virtViewportHeight)) >= 0.5
      ) {
        virtViewportHeight.set(nextVh);
      }
      if (
        nextColH !== null &&
        nextColH > 0 &&
        Math.abs(nextColH - untracked(virtColumnHeight)) >= 1
      ) {
        virtColumnHeight.set(nextColH);
      }
      rowLayoutBatcher.flush();
    });
    follow.flushPendingPrependAnchor(untracked(isPaneVisible));
    if (aboveDeltaH !== 0 && !untracked(follow.followMode)) {
      follow.compensateAboveViewportDelta(
        aboveDeltaH,
        untracked(isPaneVisible),
      );
    }
  };

  // C-258: nsh's QuickJS host drains microtasks after EACH individual `onLayout` callback
  // (`parent -> microtask -> child1 -> microtask -> ...`), so `queueMicrotask` still flushed
  // `virtColumnHeight` before child row `onLayout`s arrived. Scheduling on a 0ms macrotask
  // guarantees ALL `onLayout` callbacks of the native layout pass complete before ONE atomic batch.
  const scheduleLayoutGeometryFlush = () => {
    if (geomDisposed) return;
    if (Date.now() < widthResizeUntilMs) {
      if (geomFlushTimer !== undefined) {
        clearTimeout(geomFlushTimer);
      }
      geomFlushScheduled = true;
      geomFlushTimer = setTimeout(flushLayoutGeometry, 48);
      return;
    }
    if (geomFlushScheduled) return;
    geomFlushScheduled = true;
    geomFlushTimer = setTimeout(flushLayoutGeometry, 0);
  };

  const deferPendingRowBatchDuringWidthResize = () => {
    if (!geomFlushScheduled) return;
    if (geomFlushTimer !== undefined) {
      clearTimeout(geomFlushTimer);
    }
    geomFlushTimer = setTimeout(flushLayoutGeometry, 48);
  };

  const markHorizontalWidthResize = () => {
    widthResizeUntilMs = Date.now() + 120;
    deferPendingRowBatchDuringWidthResize();
    cancelWidthResizeSettle();
    widthResizeSettleTimer = setTimeout(() => {
      widthResizeSettleTimer = undefined;
      widthResizeUntilMs = 0;
      const deferredH = pendingContentHeightAfterResize;
      pendingContentHeightAfterResize = null;
      if (deferredH !== null) {
        follow.onContentLayout(deferredH, untracked(isPaneVisible));
        pendingVirtColumnHeight = deferredH;
      }
      batch(() => {
        flushLayoutGeometry();
        widthResizeSettleTick.update((n) => n + 1);
      });
    }, 64);
  };

  const rowLayoutBatcher = createRowLayoutBatcher(
    () => untracked(rowLayouts).rects,
    (updater) => {
      const targetEpoch = untracked(currentLayoutEpoch);
      rowLayouts.update((cur) => {
        if (cur.epoch !== targetEpoch) return cur;
        const nextRects = updater(cur.rects);
        if (nextRects === cur.rects) return cur;
        return { epoch: cur.epoch, rects: nextRects };
      });
    },
    () => scheduleLayoutGeometryFlush(),
  );
  cleanup(() => {
    geomDisposed = true;
    cancelWidthResizeSettle();
    cancelPendingRowBatch();
    rowLayoutBatcher.dispose();
  });

  const virtMaxScrollOffset = computed(() =>
    Math.max(
      0,
      CONTENT_PAD_TOP +
        virtColumnHeight() +
        CONTENT_PAD_BOTTOM -
        (virtViewportHeight() || sessionCache.lastViewportHeight),
    ),
  );
  const virtViewportTop = computed(() =>
    follow.followMode()
      ? virtMaxScrollOffset()
      : Math.min(follow.scrollOffsetY(), virtMaxScrollOffset()),
  );

  const getStableRowHeight = (rowId: string): number => {
    const cur = untracked(rowLayouts);
    const fromRect = cur.rects[rowId]?.h ?? 0;
    if (fromRect > 0) return fromRect;
    const convKey = untracked(conversationKey);
    return sessionCache.rowHeightByConv.get(convKey)?.heights.get(rowId) ?? 0;
  };

  // Rows that just transitioned `virtualized -> mounted` and are awaiting their first real
  // post-mount `onLayout`. While non-empty, `virtualizedRowIds` refuses to newly virtualize any
  // row so intra-tick updates never bounce a newly mounted row before its real height commits.
  const pendingMeasureAfterMount = new Set<string>();
  const pendingMeasureTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const clearPendingMeasureTimer = (id: string) => {
    const timer = pendingMeasureTimers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      pendingMeasureTimers.delete(id);
    }
  };
  const clearAllPendingMeasures = () => {
    pendingMeasureAfterMount.clear();
    for (const timer of pendingMeasureTimers.values()) clearTimeout(timer);
    pendingMeasureTimers.clear();
  };
  cleanup(clearAllPendingMeasures);

  const recordRowLayout = (id: string, y: number, h: number, isPlaceholder = false) => {
    if (!untracked(isPaneVisible) || h <= 0) return;
    follow.onAnchorRowLayout(id, y, true);
    const convKey = untracked(conversationKey);
    const curEpoch = untracked(currentLayoutEpoch);
    const curLayouts = untracked(rowLayouts);
    const seeded = untracked(seededEpochState);
    const curRect =
      curLayouts.epoch === curEpoch
        ? curLayouts.rects[id]
        : seeded.epoch === curEpoch && seeded.totalH > 0
          ? seeded.rects[id]
          : undefined;

    const msgs = untracked(messagesToRender);
    if (msgs.length > 0 && msgs[0]!.id === id && y >= 0) {
      getConvRowHeightEntry(sessionCache, convKey, lastViewportWidth).firstRowY = y;
    }
    if (!isPlaceholder) {
      // C-258: `<TextView>` with embedded custom views (`CodeBlockCard` / numbered lists) performs
      // a two-pass layout on un-virtualize: Pass 1 reports height without embedded blocks (~237px),
      // Pass 2 (~16ms later) reports the real settled height (~450px). Guard `sessionCache` against
      // Pass-1 shrink clobbering while `id` is freshly un-virtualizing at the exact same viewport
      // width so fast wheel scrolling never freezes rows as half-height placeholders.
      const heightEntry = sessionCache.rowHeightByConv.get(convKey);
      const sameWidthCachedH =
        heightEntry &&
        (lastViewportWidth <= 0 ||
          heightEntry.width <= 0 ||
          Math.abs(heightEntry.width - lastViewportWidth) <= 4)
          ? (heightEntry.heights.get(id) ?? 0)
          : 0;
      const isPass1UnderMeasure =
        pendingMeasureAfterMount.has(id) &&
        sameWidthCachedH > 0 &&
        h < sameWidthCachedH - 24;
      if (isPass1UnderMeasure) {
        if (!pendingMeasureTimers.has(id)) {
          pendingMeasureTimers.set(
            id,
            setTimeout(() => {
              pendingMeasureTimers.delete(id);
              pendingMeasureAfterMount.delete(id);
            }, 120),
          );
        }
        return;
      }
      clearPendingMeasureTimer(id);
      pendingMeasureAfterMount.delete(id);
      setConvRowHeight(sessionCache, convKey, lastViewportWidth, id, h);
    } else if (pendingMeasureAfterMount.has(id)) {
      return;
    }

    const heightDelta = curRect ? h - curRect.h : 0;
    const heightChanged = curRect !== undefined && Math.abs(heightDelta) > 4;

    // When reading history (followMode === false), accumulate height changes from remounted/expanded
    // rows ABOVE the current viewport so flushLayoutGeometry compensates scrollOffsetY atomically.
    // Use `<Scroll>`-space `y0 = CONTENT_PAD_TOP + y` and require `|deltaH| >= 6` so sub-pixel
    // rounding noise never interrupts an active native `smoothWheel` glide.
    if (
      !isPlaceholder &&
      !untracked(follow.followMode) &&
      Date.now() >= widthResizeUntilMs
    ) {
      const baseH = pendingDeltaBaseH.get(id) ?? curRect?.h ?? 0;
      const curTop = untracked(follow.scrollOffsetY);
      const y0 = CONTENT_PAD_TOP + y;
      const isAboveViewport = y0 < curTop - 2;
      if (isAboveViewport) {
        if (baseH > 0) {
          const deltaH = h - baseH;
          if (Math.abs(deltaH) >= 6 && Math.abs(deltaH) < 4000) {
            pendingAboveViewportDeltaH += deltaH;
            pendingDeltaBaseH.set(id, h);
            scheduleLayoutGeometryFlush();
          }
        } else {
          // Record Pass-1 height of newly mounted/prepended rows above the viewport so any
          // same-cycle Pass-2 `<TextView>` expansion (e.g. embedded code blocks settling) is
          // compensated atomically instead of shifting the reader's anchor downward.
          pendingDeltaBaseH.set(id, h);
        }
      }
    }

    if (curRect && Math.abs(curRect.y - y) <= 16 && !heightChanged) {
      return;
    }
    if (curLayouts.epoch !== curEpoch) {
      rowLayouts.set({
        epoch: curEpoch,
        rects: seeded.epoch === curEpoch && seeded.totalH > 0 ? { ...seeded.rects } : {},
      });
    }
    rowLayoutBatcher.record(id, y, h);
  };

  // Invalidate stale `y` coordinates whenever the rendered window head changes within the same
  // conversation. When the tail window slides forward on message append, shift surviving rows AND
  // `virtColumnHeight` together in one `batch()` so `r.y - vt` stays invariant until native layout lands.
  effect(() => {
    const epoch = currentLayoutEpoch();
    untracked(() => {
      const prev = rowLayouts();
      if (prev.epoch === epoch) return;
      const seeded = seededEpochState();
      if (seeded.epoch === epoch && seeded.totalH > 0) return;
      cancelPendingRowBatch();
      rowLayoutBatcher.clear();
      pendingVirtColumnHeight = null;
      const nextMsgs = messagesToRender();
      const shifted = shiftEpochRowLayouts({
        prevEpoch: prev.epoch,
        nextEpoch: epoch,
        convKey: conversationKey(),
        prevRects: prev.rects,
        nextMessages: nextMsgs,
        defaultFirstRowY: canLoadEarlier() ? 44 : 0,
      });
      if (shifted) {
        const nextFirstId = nextMsgs[0]?.id;
        const prevFirstRect = nextFirstId ? prev.rects[nextFirstId] : undefined;
        const shiftedFirstRect = nextFirstId ? shifted[nextFirstId] : undefined;
        const shiftY =
          prevFirstRect && shiftedFirstRect ? prevFirstRect.y - shiftedFirstRect.y : 0;
        batch(() => {
          rowLayouts.set({ epoch, rects: shifted });
          if (shiftY !== 0) {
            const curColH = untracked(virtColumnHeight);
            if (curColH > 0) {
              virtColumnHeight.set(Math.max(0, curColH - shiftY));
            }
          }
        });
        return;
      }
      rowLayouts.set({ epoch, rects: {} });
    });
  });

  // Conversation switch / remount housekeeping:
  // Restore saved reading offset ONLY when explicitly returning to the same conversation left unpinned;
  // otherwise always pin to bottom via native `scrollToEnd`.
  effect(() => {
    const key = conversationKey();
    const hadPreviousAgent = prevConvKey !== null && prevConvKey !== key;
    if (hadPreviousAgent && prevConvKey) {
      saveScrollSnapshot(prevConvKey);
    }
    prevConvKey = key;
    lastLoadedConvKey = "";
    const rawSaved = sessionCache.scrollByConv.get(key);
    const savedScroll = rawSaved && !rawSaved.stickToBottom ? rawSaved : undefined;
    untracked(() => {
      cancelProgressiveHydration();
      cancelHiddenTrim();
      cancelPendingRowBatch();
      rowLayoutBatcher.clear();
      pendingVirtColumnHeight = null;
      clearAllPendingMeasures();

      const all = allMessages();
      const total = all.length;
      const heightEntry = sessionCache.rowHeightByConv.get(key);
      const heightMap =
        heightEntry &&
        (lastViewportWidth <= 0 ||
          heightEntry.width <= 0 ||
          Math.abs(heightEntry.width - lastViewportWidth) <= 4)
          ? heightEntry.heights
          : null;

      const settledTail =
        total <= settledRenderWindow ? all : all.slice(total - settledRenderWindow);
      let cachedTailCount = 0;
      if (heightMap && heightMap.size > 0) {
        for (const m of settledTail) {
          if (heightMap.has(m.id)) cachedTailCount += 1;
        }
      }
      const isHydratedRevisit =
        paneLevel === "agent" &&
        heightMap !== null &&
        settledTail.length > FIRST_SCREEN_RENDER_WINDOW &&
        cachedTailCount >= Math.min(settledTail.length, FIRST_SCREEN_RENDER_WINDOW);

      const shouldUseFirstScreen =
        paneLevel === "agent" &&
        !isHydratedRevisit &&
        total > FIRST_SCREEN_RENDER_WINDOW &&
        !savedScroll;
      const initialWin = shouldUseFirstScreen ? FIRST_SCREEN_RENDER_WINDOW : settledRenderWindow;
      const nextTail = total <= initialWin ? all : all.slice(total - initialWin);
      const nextEpoch = `${key}:${nextTail[0]?.id ?? ""}`;

      batch(() => {
        if (renderWindowSize() !== initialWin) {
          renderWindowSize.set(initialWin);
        }
        if (!isHydratedRevisit) {
          rowLayouts.set({ epoch: nextEpoch, rects: {} });
          virtColumnHeight.set(0);
        }
        pendingAboveViewportDeltaH = 0;
        pendingDeltaBaseH.clear();
        prevAllMessagesCount = total;
        follow.resetForConversation(savedScroll, isPaneVisible());
      });

      if (shouldUseFirstScreen && isPaneVisible()) {
        const hydrateDelay =
          hadPreviousAgent || isAppMotionReduced() ? 0 : props.slideDurationMs + 32;
        scheduleProgressiveHydration(key, hydrateDelay, settledRenderWindow);
      }
    });
  });

  // Live elapsed timer for the active turn of this pane
  const localTurnStartedByConv = new Map<string, number>();
  const streamingTimerNow = signal(Date.now());
  const activeTurnStartAt = signal<number | null>(null);

  effect(() => {
    const key = conversationKey();
    const generating = isChatGenerating();
    const visible = isPaneVisible();
    const serverStartedAt = paneRunningTurn()?.startedAt ?? null;
    if (!generating) {
      localTurnStartedByConv.delete(key);
      untracked(() => activeTurnStartAt.set(null));
      return;
    }
    const now = Date.now();
    let effectiveStart =
      typeof serverStartedAt === "number" && Number.isFinite(serverStartedAt) && serverStartedAt > 0
        ? serverStartedAt
        : localTurnStartedByConv.get(key);
    if (!effectiveStart) {
      effectiveStart = now;
      localTurnStartedByConv.set(key, effectiveStart);
    } else if (
      typeof serverStartedAt === "number" &&
      Number.isFinite(serverStartedAt) &&
      serverStartedAt > 0
    ) {
      localTurnStartedByConv.set(key, serverStartedAt);
    }
    untracked(() => {
      activeTurnStartAt.set(effectiveStart!);
      streamingTimerNow.set(now);
    });
    if (!visible) return;
    const timer = setInterval(() => {
      streamingTimerNow.set(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  });

  const streamingElapsedText = computed(() => {
    const startAt = activeTurnStartAt();
    if (startAt === null) return formatStreamingElapsed(0);
    return formatStreamingElapsed(Math.max(0, streamingTimerNow() - startAt));
  });

  // Initial chat.history hydration for this pane: snap to bottom once messages arrive.
  effect(() => {
    const key = conversationKey();
    const hist = paneHistoryState();
    if (hist.loaded && !hist.loading && lastLoadedConvKey !== key) {
      lastLoadedConvKey = key;
      if (untracked(follow.followMode)) {
        untracked(() => follow.pinToBottom(isPaneVisible()));
      }
    }
  });

  // Adaptive stream pacer (pauses cleanly while hidden)
  const pacedStreamingText = signal<string>("");
  const pacedRevealTail = signal<readonly StreamRevealSlice[]>([]);
  const pacedIsAnimating = signal<boolean>(false);

  const streamPacer = createStreamPacer({
    config: DEFAULT_STREAM_PACER_CONFIG,
    isReducedMotion: () => isAppMotionReduced(),
    onUpdate: (snap) => {
      if (untracked(pacedStreamingText) !== snap.displayedText) {
        pacedStreamingText.set(snap.displayedText);
      }
      pacedRevealTail.set(snap.revealTail);
      if (untracked(pacedIsAnimating) !== snap.isAnimating) {
        pacedIsAnimating.set(snap.isAnimating);
      }
    },
  });
  cleanup(() => streamPacer.dispose());

  let lastPacedConvKey = "";
  let wasStreamingForPacer = false;

  effect(() => {
    const visible = isPaneVisible();
    streamPacer.setVisible(visible);
  });

  effect(() => {
    const convKey = conversationKey();
    const rawText = paneStreamingText();
    const turnId = paneStreamingTurnId();
    const activeStreaming = paneIsStreaming();

    if (lastPacedConvKey && lastPacedConvKey !== convKey) {
      streamPacer.reset();
      wasStreamingForPacer = false;
    }
    lastPacedConvKey = convKey;

    if (rawText.length === 0) {
      streamPacer.reset();
      wasStreamingForPacer = activeStreaming;
      return;
    }

    streamPacer.setTarget(rawText, turnId);
    if (wasStreamingForPacer && !activeStreaming) {
      streamPacer.finish();
    }
    wasStreamingForPacer = activeStreaming;
  });

  // Structural content growth auto-follow (always delegates to native scrollToEnd when pinned;
  // per-line text growth during streaming is driven directly by `chat-stream-column` `onLayout`).
  effect(() => {
    void conversationKey();
    void messagesToRender();
    if (paneLevel === "global") void store.allPendingDecisions();
    void (pacedStreamingText().length > 0);
    void paneIsStreaming();
    if (paneLevel === "global") {
      void store.annaRouteReceipt();
    } else {
      void store.workerRouteReceipt();
    }
    if (untracked(follow.followMode)) {
      untracked(() => follow.pinToBottom(isPaneVisible()));
    }
  });

  let lastMinimapMsgs: readonly ChatMessage[] | null = null;
  let lastMinimapHumanLabel = "";
  let lastMinimapLocale: Locale | null = null;
  const minimapEntries = computed<MinimapEntry[]>((prev) => {
    if (!isPaneVisible() && prev) return prev;
    const msgs = messagesToRender();
    const humanLabel = resolveHumanSenderLabel(store.settings().userName);
    const loc = store.locale();
    if (
      prev &&
      msgs === lastMinimapMsgs &&
      humanLabel === lastMinimapHumanLabel &&
      loc === lastMinimapLocale
    ) {
      return prev;
    }
    lastMinimapMsgs = msgs;
    lastMinimapHumanLabel = humanLabel;
    lastMinimapLocale = loc;
    return msgs.map((m) =>
      m.kind === "decision" && m.card
        ? { id: m.id, isUser: false, sender: m.card.kicker || m.sender, snippet: messageSnippet(m.card.title) }
        : {
            id: m.id,
            isUser: m.kind === "human",
            sender: m.kind === "human" ? humanLabel : m.sender,
            snippet: messageSnippet(
              classifyCrossSessionMessage(m, loc)?.title ??
                (m.kind === "human"
                  ? resolveInterruptedMessageDisplay(m).bodyText
                  : stripSidechatActionBlocks(resolveInterruptedMessageDisplay(m).bodyText)),
            ),
          },
    );
  });

  const railHeight = signal(0);
  const effectiveRailHeight = () => (props.minimapHost ? props.minimapHost.railHeight() : railHeight());
  const effectiveRailInset = props.minimapHost ? MINIMAP_INLINE_INSET : MINIMAP_INSET;
  const railSpan = () => Math.max(0, effectiveRailHeight() - 2 * effectiveRailInset);
  const minimapTicks = computed<MinimapTick[]>(() =>
    bucketMinimapEntries(minimapEntries(), railSpan()),
  );
  const tickPitch = () => minimapPitch(minimapTicks().length, railSpan());

  const visibleMessageIds = computed<Set<string>>((prev) => {
    widthResizeSettleTick();
    if (!isPaneVisible() && prev) return prev;
    if (prev && Date.now() < widthResizeUntilMs) return prev;
    const vh = virtViewportHeight() || sessionCache.lastViewportHeight;
    const epochLayouts = rowLayouts();
    const curEpoch = currentLayoutEpoch();
    const seeded = seededEpochState();
    const hasLiveEpoch = epochLayouts.epoch === curEpoch;
    const hasSeededEpoch = !hasLiveEpoch && seeded.epoch === curEpoch && seeded.totalH > 0;
    const layouts = hasLiveEpoch ? epochLayouts.rects : hasSeededEpoch ? seeded.rects : {};
    const top =
      hasSeededEpoch && follow.followMode()
        ? Math.max(0, CONTENT_PAD_TOP + seeded.totalH + CONTENT_PAD_BOTTOM - vh)
        : virtViewportTop();
    const bottom = top + vh;
    const out = new Set<string>();
    if (vh <= 0) {
      return prev && prev.size === 0 ? prev : out;
    }
    for (const e of minimapEntries()) {
      const r = layouts[e.id];
      if (!r) continue;
      const y0 = CONTENT_PAD_TOP + r.y;
      if (y0 + r.h > top && y0 < bottom) out.add(e.id);
    }
    if (prev && prev.size === out.size) {
      let identical = true;
      for (const id of out) {
        if (!prev.has(id)) {
          identical = false;
          break;
        }
      }
      if (identical) return prev;
    }
    return out;
  });

  // Wide hysteresis overscan band (120px exit vs 360px enter = 240px deadband) paired with
  // macrotask frame-atomic geometry flushing makes virtualization boundary oscillation impossible.
  const VIRTUALIZE_ENTER_OVERSCAN_PX = 360;
  const VIRTUALIZE_EXIT_OVERSCAN_PX = 120;
  const VIRTUALIZE_KEEP_TAIL = 2;

  // Track previous conversation & window length inside `virtualizedRowIds` itself (since computeds
  // evaluate BEFORE effects): when the same conversation expands upward (e.g. 12 -> 24 hydration)
  // while pinned to bottom (`followMode === true`), keep already-virtualized off-screen rows as
  // placeholders until their fresh `y` arrives instead of un-virtualizing & remounting them.
  let prevVirtConvKey = untracked(conversationKey);
  let prevVirtMsgCount = untracked(messagesToRender).length;

  const virtualizedRowIds = computed<Set<string>>((prev) => {
    widthResizeSettleTick();
    if (!isPaneVisible() && prev) return prev;
    if (prev && Date.now() < widthResizeUntilMs) return prev;
    const vh = virtViewportHeight() || sessionCache.lastViewportHeight;
    const msgs = messagesToRender();
    const convKey = conversationKey();
    const curEpoch = currentLayoutEpoch();
    const epochLayouts = rowLayouts();
    const seeded = seededEpochState();
    const sameConvWindowExpand =
      convKey === prevVirtConvKey &&
      msgs.length >= prevVirtMsgCount &&
      msgs.length > VIRTUALIZE_KEEP_TAIL &&
      (follow.followMode() || msgs.length > prevVirtMsgCount);
    if (convKey !== prevVirtConvKey) {
      prevVirtConvKey = convKey;
      prevVirtMsgCount = msgs.length;
      clearAllPendingMeasures();
    } else if (msgs.length !== prevVirtMsgCount) {
      prevVirtMsgCount = msgs.length;
    }

    if (pendingMeasureAfterMount.size > 0) {
      const activeIds = new Set<string>();
      for (let i = 0; i < msgs.length; i += 1) activeIds.add(msgs[i]!.id);
      for (const id of Array.from(pendingMeasureAfterMount)) {
        if (!activeIds.has(id)) {
          clearPendingMeasureTimer(id);
          pendingMeasureAfterMount.delete(id);
        }
      }
    }

    const hasLiveEpoch = epochLayouts.epoch === curEpoch;
    const hasSeededEpoch = !hasLiveEpoch && seeded.epoch === curEpoch && seeded.totalH > 0;
    if (!hasLiveEpoch && !hasSeededEpoch) {
      if (sameConvWindowExpand && prev && prev.size > 0) {
        const preserved = new Set<string>();
        const cutoff = msgs.length - VIRTUALIZE_KEEP_TAIL;
        for (let i = 0; i < cutoff; i += 1) {
          const id = msgs[i]!.id;
          if (prev.has(id) && getStableRowHeight(id) > 0) preserved.add(id);
        }
        if (preserved.size === prev.size) return prev;
        if (preserved.size > 0) return preserved;
      }
      return prev && prev.size === 0 ? prev : new Set<string>();
    }

    const out = new Set<string>();
    const awaitingMountMeasure = pendingMeasureAfterMount.size > 0;
    if (vh > 0 && msgs.length > VIRTUALIZE_KEEP_TAIL) {
      const layouts = hasLiveEpoch ? epochLayouts.rects : seeded.rects;
      const vt =
        hasSeededEpoch && follow.followMode()
          ? Math.max(0, CONTENT_PAD_TOP + seeded.totalH + CONTENT_PAD_BOTTOM - vh)
          : virtViewportTop();
      const enterTop = vt - VIRTUALIZE_ENTER_OVERSCAN_PX;
      const enterBottom = vt + vh + VIRTUALIZE_ENTER_OVERSCAN_PX;
      const exitTop = vt - VIRTUALIZE_EXIT_OVERSCAN_PX;
      const exitBottom = vt + vh + VIRTUALIZE_EXIT_OVERSCAN_PX;
      const cutoff = msgs.length - VIRTUALIZE_KEEP_TAIL;
      const keepPrevMissing =
        hasLiveEpoch &&
        prev !== undefined &&
        prev.size > 0 &&
        follow.followMode() &&
        Object.keys(layouts).length < cutoff;
      let prevSeenY = -Infinity;
      for (let i = 0; i < cutoff; i += 1) {
        const m = msgs[i]!;
        const r = layouts[m.id];
        if (!r || r.h <= 0) {
          if (keepPrevMissing && prev!.has(m.id) && getStableRowHeight(m.id) > 0) {
            out.add(m.id);
          }
          continue;
        }
        if (r.y < prevSeenY) continue;
        prevSeenY = r.y;
        const y0 = CONTENT_PAD_TOP + r.y;
        const wasVirt = prev ? prev.has(m.id) : false;
        if (awaitingMountMeasure && !wasVirt) {
          continue;
        }
        const offScreen = wasVirt
          ? y0 + r.h < exitTop || y0 > exitBottom
          : y0 + r.h < enterTop || y0 > enterBottom;
        if (offScreen) {
          out.add(m.id);
        }
      }
    }
    if (prev && prev.size > 0) {
      const activeIds = new Set<string>();
      for (let i = 0; i < msgs.length; i += 1) activeIds.add(msgs[i]!.id);
      for (const id of prev) {
        if (!out.has(id) && activeIds.has(id)) {
          pendingMeasureAfterMount.add(id);
        }
      }
    }
    if (prev && prev.size === out.size) {
      let identical = true;
      for (const id of out) {
        if (!prev.has(id)) {
          identical = false;
          break;
        }
      }
      if (identical) return prev;
    }
    if (isChatScrollDiagEnabled()) {
      recordChatScrollDiag({
        convKey,
        event: "virtualize",
        contentH: untracked(virtColumnHeight),
        viewportH: vh,
        followMode: untracked(follow.followMode),
        detail: `size:${out.size}`,
      });
    }
    return out;
  });

  const scrollToMessage = (id: string) => {
    const epochLayouts = rowLayouts();
    const r = epochLayouts.epoch === untracked(currentLayoutEpoch) ? epochLayouts.rects[id] : undefined;
    if (!r) return;
    const maxOffset = untracked(follow.maxScrollOffset);
    const target = Math.min(Math.max(0, r.y + CONTENT_PAD_TOP - 16), maxOffset);
    if (maxOffset - target <= STICK_THRESHOLD_PX) {
      follow.pinToBottom(untracked(isPaneVisible));
    } else {
      follow.unpin(target);
    }
    saveScrollSnapshot(untracked(conversationKey));
  };

  effect(() => {
    if (paneLevel !== "global") return;
    const req = store.pendingChatJump();
    if (!req) return;
    if (!isPaneVisible()) return;
    const epochLayouts = rowLayouts();
    if (epochLayouts.epoch === currentLayoutEpoch() && epochLayouts.rects[req.messageId]) {
      scrollToMessage(req.messageId);
      store.clearPendingChatJump(req.seq);
    }
  });

  const handleInPlaceExpandToggle = () => {
    follow.unpinInPlace();
    saveScrollSnapshot(untracked(conversationKey));
  };

  if (props.minimapHost) {
    props.minimapHost.register(paneLevel, {
      ticks: minimapTicks,
      pitch: tickPitch,
      activeIds: visibleMessageIds,
      onJump: scrollToMessage,
    });
    cleanup(() => {
      props.minimapHost?.register(paneLevel, null);
    });
  }

  return (
    <View
      testID={activeId("chat-scroll-area")}
      style={{
        flex: 1,
        minHeight: 0,
        position: "relative",
        marginTop: paneLevel === "agent" ? AGENT_HEADER_FADE_OFFSET : 0,
      }}
    >
      <Scroll {...glideScroll()}
        testID={activeId("chat-message-scroll")}
        ref={(el) => {
          follow.attachRefs(el);
        }}
        style={{ flex: 1 }}
        contentStyle={{ paddingHorizontal: 20, paddingTop: CONTENT_PAD_TOP, alignItems: "center" }}
        scrollEventThrottle={16}
        onScroll={handleScroll}
        onWheel={handleWheel}
        onScrollDragStart={() => follow.onUserDragStart()}
        onScrollDragEnd={() => follow.onUserDragEnd()}
        onKeyDown={handleScrollKeyDown}
        onLayout={(e) => {
          const nextW = Math.round(e.bounds.size.width);
          const nextH = Math.round(e.bounds.size.height);
          if (lastViewportWidth > 0 && nextW > 0 && nextW !== lastViewportWidth) {
            markHorizontalWidthResize();
          }
          if (nextW > 0) {
            lastViewportWidth = nextW;
          }
          if (nextH > 0) {
            sessionCache.lastViewportHeight = nextH;
          }
          const visible = untracked(isPaneVisible);
          follow.onViewportLayout(e.bounds.size.height, visible);
          if (visible && e.bounds.size.height > 0) {
            pendingVirtViewportHeight = e.bounds.size.height;
            scheduleLayoutGeometryFlush();
          }
        }}
      >
        <View
          testID="chat-stream-column"
          onLayout={(e) => {
            if (Date.now() < widthResizeUntilMs) {
              pendingContentHeightAfterResize = e.bounds.size.height;
              return;
            }
            const visible = untracked(isPaneVisible);
            follow.onContentLayout(e.bounds.size.height, visible);
            if (visible && e.bounds.size.height > 0) {
              pendingVirtColumnHeight = e.bounds.size.height;
              scheduleLayoutGeometryFlush();
            }
          }}
          style={{ width: "100%", maxWidth: 800, gap: CHAT_STREAM_ROW_GAP }}
        >
          {/* Render standalone SubAgentTaskBriefCard ONLY when the stream does not already
              contain a persisted `初次派单` message, preventing duplicate rendering of the spec. */}
          <If
            when={
              paneLevel === "agent" &&
              Boolean(boundAgent().id) &&
              !hasInitialDispatchMessage()
            }
          >
            <SubAgentTaskBriefCard
              agent={boundAgent}
              store={store}
              accent={paneAccent}
              palette={props.palette}
              themeMode={props.themeMode}
              locale={store.locale}
              basePath={activeBasePath}
              hasOutput={() =>
                allMessages().length > 0 || paneIsStreaming() || (showProcess() && liveStep() !== null)
              }
              onBeforeExpandToggle={handleInPlaceExpandToggle}
            />
          </If>

          <If when={canLoadEarlier()}>
            <View style={{ alignItems: "center", paddingVertical: 2 }}>
              <View
                role="button"
                testID={activeId("chat-load-earlier-btn")}
                onPress={handleLoadEarlierMessages}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 12,
                  paddingVertical: 5,
                  borderRadius: props.palette().radius.sm,
                  backgroundColor: props.palette().bgSurface,
                  borderWidth: 1,
                  borderColor: props.palette().lineDefault,
                  cursor: "pointer",
                }}
              >
                <SolarIcon
                  name="chevron-up"
                  size={11}
                  color={props.palette().textSecondary}
                />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(12),
                    color: props.palette().textSecondary,
                  }}
                >
                  {paneHistoryState().loading
                    ? t(store.locale(), "chat.loadingEarlier")
                    : t(store.locale(), "chat.loadEarlier")}
                </Text>
              </View>
            </View>
          </If>

          <Each of={messagesToRender()} key={(m) => m.id}>
            {(msgAccessor) => {
              const msg = () => msgAccessor();
              const rowId = msg().id;
              const isVirt = () => virtualizedRowIds().has(rowId);
              const cachedH = () => getStableRowHeight(rowId);
              return (
                <View
                  testID={`chat-msg-row-${rowId}`}
                  style={isVirt() ? { width: 1, height: cachedH() } : undefined}
                  onLayout={(e) => {
                    const isPlaceholder = untracked(isVirt) || e.bounds.size.width <= 2;
                    if (isPlaceholder) {
                      // Keep `y` synchronized when rows above shift (upward prepend, expand, resize)
                      // while preserving the measured un-virtualized height.
                      const prevH = getStableRowHeight(rowId);
                      if (prevH > 0) recordRowLayout(rowId, e.bounds.origin.y, prevH, true);
                      return;
                    }
                    recordRowLayout(rowId, e.bounds.origin.y, e.bounds.size.height, false);
                  }}
                >
                  <If when={!isVirt()}>
                    <If
                      when={msg().kind === "decision" && msg().card}
                      else={
                        <MessageRow
                          msg={msg}
                          paneLevel={paneLevel}
                          store={store}
                          palette={props.palette}
                          themeMode={props.themeMode}
                          locale={store.locale}
                          showProcess={showProcess}
                          basePath={activeBasePath}
                          activeAccent={paneAccent}
                          subAgentMeta={activeSubAgentMeta}
                          showSubAgentWaiting={showSubAgentWaiting}
                          onPreviewAttachment={(att) =>
                            void store.previewAttachment(att, {
                              ...resolveMessageSourceMeta(store, msg(), paneLevel),
                              gallery: getConversationImages(),
                            })
                          }
                          conversationImages={getConversationImages}
                          onQuote={props.onQuote}
                          onBeforeExpandToggle={handleInPlaceExpandToggle}
                          sidechat={props.sidechat}
                        />
                      }
                    >
                      <DecisionCardBlock
                        card={() => msg().card!}
                        projectLabel={() => boundAgentProject().name}
                        palette={props.palette}
                        locale={store.locale}
                        isActivePane={isPaneCurrent}
                        onResolve={(optId) =>
                          store.resolveDecision(msg().card!.projectId, msg().card!.id, optId)
                        }
                        onOpenExternalUrl={(url) => {
                          void openExternalWebUrl(url);
                        }}
                      />
                    </If>
                  </If>
                </View>
              );
            }}
          </Each>

          {/* ANNA: real pending cross-project decision cards */}
          <If when={paneLevel === "global"}>
            <Each of={visiblePendingDecisionsForAnna()} key={(item) => `${item.project.id}:${item.card.id}`}>
              {(itemAccessor) => {
                const item = () => itemAccessor();
                return (
                  <DecisionCardBlock
                    card={() => item().card}
                    projectLabel={() => item().project.name}
                    palette={props.palette}
                    locale={store.locale}
                    isActivePane={isPaneCurrent}
                    onResolve={(optId) =>
                      store.resolveDecision(item().project.id, item().card.id, optId)
                    }
                    onOpenExternalUrl={(url) => {
                      void openExternalWebUrl(url);
                    }}
                  />
                );
              }}
            </Each>
          </If>

          {/* Live Streaming Indicator + Real-Time CLI Delta Stream */}
          <If when={isChatGenerating()}>
            <View
              testID={activeId("chat-streaming-indicator")}
              style={{
                flexDirection: "column",
                gap: 6,
                paddingHorizontal: 12,
                paddingVertical: 6,
                backgroundColor: "transparent",
                borderWidth: 0,
              }}
            >
              <View
                testID={activeId("chat-streaming-status-row")}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  minWidth: 0,
                  height: TOOL_TICKER_HEIGHT,
                  overflow: "hidden",
                }}
              >
                <If
                  when={showLiveLineInChat()}
                  else={
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        flexShrink: 1,
                        minWidth: 0,
                      }}
                    >
                      <AnnaBrandLogo
                        testID={activeId("chat-streaming-spinner")}
                        active={isPaneVisible}
                        themeMode={props.themeMode}
                        width={THINKING_WORDMARK_WIDTH}
                        height={THINKING_WORDMARK_HEIGHT}
                      />
                      <Text
                        testID={activeId("chat-streaming-status-text")}
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(12),
                          color: props.palette().textSecondary,
                          numberOfLines: 1,
                          flexShrink: 1,
                          minWidth: 0,
                        }}
                      >
                        {formatStreamingStatusText({
                          sender: paneStreamingSender(),
                          toolName: null,
                          locale: store.locale(),
                        })}
                      </Text>
                      <Text
                        testID={activeId("chat-streaming-elapsed")}
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(11),
                          color: props.palette().textMuted,
                          fontVariant: ["tabular-nums"],
                          flexShrink: 0,
                        }}
                      >
                        {`· ${streamingElapsedText()}`}
                      </Text>
                    </View>
                  }
                >
                  <ChatLiveLine
                    themeMode={props.themeMode}
                    toolName={() => liveStep()?.toolName ?? null}
                    elapsedText={streamingElapsedText}
                    isVisible={isPaneVisible}
                    palette={props.palette}
                    locale={store.locale}
                  />
                </If>
                <If when={liveTools().length > 0}>
                  <StreamingToolTicker
                    tools={liveTools}
                    turnId={paneStreamingTurnId}
                    isVisible={isPaneVisible}
                    expanded={liveToolsExpanded}
                    triggerRef={(el) => liveToolsTriggerRef.set(el)}
                    onToggleExpand={() => {
                      liveToolsExpanded.update((v) => !v);
                    }}
                    palette={props.palette}
                  />
                </If>
              </View>
              <If when={liveToolsExpanded() && liveTools().length > 0 && isPaneVisible() && liveToolsTriggerRef() !== null}>
                <Overlay
                  anchor={liveToolsTriggerRef()}
                  placement="top"
                  align="end"
                  offset={6}
                  onPressOutside={() => liveToolsExpanded.set(false)}
                  onCancel={() => liveToolsExpanded.set(false)}
                >
                  <StreamingToolsExpandedPanel
                    testID={activeId("chat-streaming-tools-expanded")}
                    tools={liveTools}
                    palette={props.palette}
                  />
                </Overlay>
              </If>
              <If when={isPaneVisible() && pacedStreamingText().length > 0}>
                <MarkdownMessage
                  testID={activeId("chat-streaming-delta-text")}
                  markdown={() => stripSidechatActionBlocks(pacedStreamingText())}
                  streaming
                  streamingRevealTail={pacedRevealTail}
                  showStreamingCaret={() => paneIsStreaming() || pacedIsAnimating()}
                  store={store}
                  palette={props.palette}
                  themeMode={props.themeMode}
                  locale={store.locale}
                  basePath={activeBasePath}
                  sourceProjectId={() => resolveMessageSourceMeta(store, undefined, paneLevel).sourceProjectId}
                  sourceAgentId={() => resolveMessageSourceMeta(store, undefined, paneLevel).sourceAgentId}
                />
              </If>
            </View>
          </If>
        </View>
        {/* Bottom spacer (16px bottom padding & E2E bottom-gap probe) */}
        <View
          testID="chat-scroll-bottom-anchor"
          style={{ width: 1, height: CONTENT_PAD_BOTTOM }}
        />
      </Scroll>

      {/* Soft top fade transition (aligned to ANNA card top for global ANNA; 4px below breadcrumb Header for Agents) */}
      <If when={!props.sceneBackdropActive?.()}>
        <View
          testID={activeId("chat-scroll-top-fade")}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: CHAT_TOP_FADE_HEIGHT,
            backgroundImage: buildChatTopFadeGradient(props.palette().bgBase),
            pointerEvents: "none",
          }}
        />
      </If>

      {/* Fallback standalone message tick rail (when ChatView is mounted outside CenterStage without minimapHost) */}
      <If when={!props.minimapHost && minimapTicks().length > 0 && follow.viewportHeight() > 0}>
        <MessageTickRail
          position={() => store.settings().chatRailPosition}
          ticks={minimapTicks}
          pitch={tickPitch}
          activeIds={visibleMessageIds}
          railHeight={follow.viewportHeight}
          palette={props.palette}
          locale={store.locale}
          onLayoutHeight={(h) => {
            const rounded = Math.round(h);
            if (rounded > 0 && rounded !== untracked(railHeight)) {
              railHeight.set(rounded);
            }
          }}
          onJump={scrollToMessage}
        />
      </If>

      {/* 「回到底部」 */}
      <If when={showJumpToBottom()}>
        <View
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 8,
            alignItems: "center",
            pointerEvents: "box-none",
          }}
        >
          <JumpToBottomButton
            testID={activeId("chat-scroll-bottom-btn")}
            palette={props.palette}
            locale={store.locale}
            onPress={jumpToBottom}
          />
        </View>
      </If>
    </View>
  );
}

const EMPTY_MINIMAP_ACTIVE_IDS = new Set<string>();

interface AgentPoolSlot {
  slotId: string;
  projectId: string;
  agentId: string;
  lastUsedSeq: number;
}

/**
 * R-2: K=2 LRU keep-alive Sub-Agent slot pool inside the `"agent"` horizontal slide slot.
 * - Up to 2 recently visited Sub-Agents stay mounted with integer-pixel frozen boxes when hidden,
 *   so `ANNA <-> Worker A <-> Worker B` switches become 0-remount visibility swaps (1 commit, <3ms)
 *   while sidebar drags incur 0 layouts / 0 textMeasures on all hidden slots.
 * - A 3rd Worker evicts the least-recently-used slot in place (reusing its `ChatStreamPane` without
 *   unmounting/remounting the container); archived/deleted inactive Workers are released immediately.
 */
function AgentSlotPool(props: {
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  sessionCache: ChatSessionMemoryCache;
  isAgentLevelCurrent: () => boolean;
  isAgentLevelVisible: () => boolean;
  slideDurationMs: number;
  onQuote: (snippet: string, sender: string) => void;
  registerPinToBottom: (fn: (() => void) | null) => void;
  minimapHost?: ChatMinimapHost;
  sidechat?: SidechatController;
  sceneBackdropActive?: () => boolean;
}) {
  const { store } = props;
  let lruSeq = 0;
  let slotCounter = 0;
  const prunedSlotIds = signal<number>(0);
  const droppedSlotIds = new Set<string>();

  const poolState = computed<{ slots: readonly AgentPoolSlot[]; activeSlotId: string | null }>((prev) => {
    void prunedSlotIds();
    const level = store.talkLevel();
    let curSlots = prev ? prev.slots.filter((s) => !droppedSlotIds.has(s.slotId)) : [];
    const curActiveId =
      prev && prev.activeSlotId && !droppedSlotIds.has(prev.activeSlotId) ? prev.activeSlotId : null;
    droppedSlotIds.clear();

    if (level !== "agent") {
      if (prev && curSlots.length === prev.slots.length && curActiveId === prev.activeSlotId) {
        return prev;
      }
      return { slots: curSlots, activeSlotId: curActiveId };
    }

    const proj = store.activeProject();
    const ag = store.activeAgent();
    if (!ag.id) {
      if (prev && curSlots.length === prev.slots.length && curActiveId === prev.activeSlotId) {
        return prev;
      }
      return { slots: curSlots, activeSlotId: curActiveId };
    }

    const hitIdx = curSlots.findIndex((s) => s.projectId === proj.id && s.agentId === ag.id);
    if (hitIdx >= 0) {
      const hit = curSlots[hitIdx]!;
      hit.lastUsedSeq = ++lruSeq;
      if (prev && curSlots.length === prev.slots.length && curActiveId === hit.slotId) {
        return prev;
      }
      return {
        slots: prev && curSlots.length === prev.slots.length ? prev.slots : curSlots,
        activeSlotId: hit.slotId,
      };
    }

    if (curSlots.length < AGENT_KEEP_ALIVE_SLOTS) {
      const nextSlot: AgentPoolSlot = {
        slotId: `slot${slotCounter++}`,
        projectId: proj.id,
        agentId: ag.id,
        lastUsedSeq: ++lruSeq,
      };
      curSlots = [...curSlots, nextSlot];
      return { slots: curSlots, activeSlotId: nextSlot.slotId };
    }

    let lruIdx = 0;
    for (let i = 1; i < curSlots.length; i += 1) {
      if (curSlots[i]!.lastUsedSeq < curSlots[lruIdx]!.lastUsedSeq) {
        lruIdx = i;
      }
    }
    const reusedSlotId = curSlots[lruIdx]!.slotId;
    const nextSlots = [...curSlots];
    nextSlots[lruIdx] = {
      slotId: reusedSlotId,
      projectId: proj.id,
      agentId: ag.id,
      lastUsedSeq: ++lruSeq,
    };
    return { slots: nextSlots, activeSlotId: reusedSlotId };
  });

  // Immediately release any inactive keep-alive slot whose Sub-Agent was archived, discarded, or deleted.
  effect(() => {
    const projects = store.projects();
    untracked(() => {
      const st = poolState();
      if (st.slots.length === 0) return;
      let anyDropped = false;
      for (const s of st.slots) {
        if (s.slotId === st.activeSlotId && store.talkLevel() === "agent") continue;
        const proj = projects.find((p) => p.id === s.projectId);
        const ag = proj?.agents.find((a) => a.id === s.agentId);
        if (!ag || ag.archivedAt || ag.status === "discarded") {
          droppedSlotIds.add(s.slotId);
          anyDropped = true;
        }
      }
      if (anyDropped) {
        prunedSlotIds.update((n) => n + 1);
      }
    });
  });

  const slotIds = computed<readonly string[]>((prev) => {
    const ids = poolState().slots.map((s) => s.slotId);
    if (prev && prev.length === ids.length && prev.every((v, i) => v === ids[i])) {
      return prev;
    }
    return ids;
  });

  const pinToBottomBySlot: Record<string, () => void> = {};
  props.registerPinToBottom(() => {
    const activeId = untracked(poolState).activeSlotId;
    if (activeId) pinToBottomBySlot[activeId]?.();
  });
  cleanup(() => props.registerPinToBottom(null));

  const slotMinimaps = signal<Record<string, ChatMinimapSource>>({});
  const activeSlotMinimap = computed<ChatMinimapSource | null>(() => {
    const id = poolState().activeSlotId;
    return id ? (slotMinimaps()[id] ?? null) : null;
  });
  if (props.minimapHost) {
    props.minimapHost.register("agent", {
      ticks: () => activeSlotMinimap()?.ticks() ?? [],
      pitch: () => activeSlotMinimap()?.pitch() ?? 12,
      activeIds: () => activeSlotMinimap()?.activeIds() ?? EMPTY_MINIMAP_ACTIVE_IDS,
      onJump: (msgId) => activeSlotMinimap()?.onJump(msgId),
    });
    cleanup(() => {
      props.minimapHost?.register("agent", null);
    });
  }

  let lastPoolWidth = 0;
  let lastPoolHeight = 0;
  const parentSlot = SlidingSlotActiveContext();
  const duration = props.slideDurationMs;

  const poolNowMs = (): number =>
    typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();

  interface PoolSlotGlide {
    from: number;
    to: number;
    startedAt: number | null;
  }

  interface PoolSlideTransition {
    seq: number;
    talkLevel: TalkLevel;
    activeSlotId: string | null;
    activeConvKey: string | null;
    previousSlotId: string | null;
    previousConvKey: string | null;
    dir: 1 | -1;
    instant: boolean;
    outgoingFrom: number;
    incomingFrom: number;
    outgoingTo: number;
  }

  const settledSeq = signal<number>(0);
  const slotMotions = new Map<string, AnimatedValue>();
  const slotGlides = new Map<string, PoolSlotGlide>();

  const isPoolGliding = (t: PoolSlideTransition): boolean =>
    !t.instant && t.previousSlotId !== null && settledSeq() !== t.seq;

  const liveOffset = (slotId: string): number => {
    const g = slotGlides.get(slotId);
    if (!g) return 0;
    if (g.startedAt === null) return Math.round(g.from);
    const p = duration > 0 ? (poolNowMs() - g.startedAt) / duration : 1;
    return slideValue(g.from, g.to, Math.min(1, Math.max(0, p)));
  };

  const armPoolSlot = (slotId: string, from: number, to: number): void => {
    slotGlides.set(slotId, { from, to, startedAt: null });
    slotMotions.get(slotId)?.set(Math.round(from));
  };

  const restPoolSlot = (slotId: string): void => {
    slotGlides.delete(slotId);
    slotMotions.get(slotId)?.set(0);
  };

  const attachPoolSlotMotion = (slotId: string, motion: AnimatedValue | null): void => {
    if (motion) {
      slotMotions.set(slotId, motion);
      const g = slotGlides.get(slotId);
      if (g) {
        motion.set(Math.round(g.from));
        if (g.startedAt !== null) {
          const remaining = Math.max(16, duration - Math.max(0, poolNowMs() - g.startedAt));
          void motion.keyframes([Math.round(g.from), Math.round(g.to)], {
            duration: remaining,
            easing: GLIDE_EASING,
          });
        }
      }
    } else {
      slotMotions.delete(slotId);
    }
  };

  const poolTransition = computed<PoolSlideTransition>((prev) => {
    const level = store.talkLevel();
    const st = poolState();
    const nextSlotId = st.activeSlotId;
    const nextSlot = nextSlotId ? st.slots.find((s) => s.slotId === nextSlotId) ?? null : null;
    const nextConvKey = nextSlot ? makeAgentSessionOrderKey(nextSlot.projectId, nextSlot.agentId) : null;

    if (prev && prev.talkLevel === level && prev.activeSlotId === nextSlotId && prev.activeConvKey === nextConvKey) {
      return prev;
    }

    return untracked(() => {
      if (!prev) {
        return {
          seq: 0,
          talkLevel: level,
          activeSlotId: nextSlotId,
          activeConvKey: nextConvKey,
          previousSlotId: null,
          previousConvKey: null,
          dir: 1,
          instant: true,
          outgoingFrom: 0,
          incomingFrom: 0,
          outgoingTo: 0,
        } satisfies PoolSlideTransition;
      }

      // Outer `levelSlider` owns ANNA <-> Agent slides; inner pool ONLY glides on Agent A <-> Agent B
      // switches where both previous and next states are `"agent"` on two distinct LRU slots.
      const isAgentToAgentSwitch =
        prev.talkLevel === "agent" &&
        level === "agent" &&
        prev.activeSlotId !== null &&
        nextSlotId !== null &&
        prev.activeSlotId !== nextSlotId &&
        prev.activeConvKey !== null &&
        nextConvKey !== null &&
        prev.activeConvKey !== nextConvKey;

      const w = lastPoolWidth;
      const instant = !isAgentToAgentSwitch || isAppMotionReduced() || duration <= 0 || w <= 0;

      if (instant) {
        for (const key of Array.from(slotGlides.keys())) {
          restPoolSlot(key);
        }
        if (nextSlotId) restPoolSlot(nextSlotId);
        if (prev.activeSlotId) restPoolSlot(prev.activeSlotId);
        return {
          seq: prev.seq + 1,
          talkLevel: level,
          activeSlotId: nextSlotId,
          activeConvKey: nextConvKey,
          previousSlotId: null,
          previousConvKey: null,
          dir: prev.dir,
          instant: true,
          outgoingFrom: 0,
          incomingFrom: 0,
          outgoingTo: 0,
        } satisfies PoolSlideTransition;
      }

      const orderMap = buildSidebarSessionOrderMap({
        projects: store.activeProjects(),
        isSubAgentActive: (a) => store.isSubAgentActive(a),
        pendingCount: (pid) => store.projectPendingCount(pid),
        runningStartedAtByAgentId: buildRunningStartedAtByAgentId({
          runningTurns: store.auditStats().runningTurns,
          taskCards: store.taskCards(),
        }),
      });
      const dir = resolveSidebarSessionSlideDirection(orderMap, prev.activeConvKey!, nextConvKey!);
      const prevWasGliding = isPoolGliding(prev);
      const outgoingFrom = prevWasGliding ? liveOffset(prev.activeSlotId!) : 0;
      const reversingSameConv =
        prevWasGliding && prev.previousSlotId === nextSlotId && prev.previousConvKey === nextConvKey;
      const incomingFrom = reversingSameConv ? liveOffset(nextSlotId!) : dir * w;
      const outgoingTo = -dir * w;

      for (const key of Array.from(slotGlides.keys())) {
        if (key !== nextSlotId && key !== prev.activeSlotId) restPoolSlot(key);
      }
      armPoolSlot(prev.activeSlotId!, outgoingFrom, outgoingTo);
      armPoolSlot(nextSlotId!, incomingFrom, 0);

      return {
        seq: prev.seq + 1,
        talkLevel: level,
        activeSlotId: nextSlotId,
        activeConvKey: nextConvKey,
        previousSlotId: prev.activeSlotId,
        previousConvKey: prev.activeConvKey,
        dir,
        instant: false,
        outgoingFrom,
        incomingFrom,
        outgoingTo,
      } satisfies PoolSlideTransition;
    });
  });

  let poolGlideToken = 0;
  cleanup(() => {
    poolGlideToken += 1;
  });
  effect(() => {
    const t = poolTransition();
    untracked(() => {
      const token = ++poolGlideToken;
      if (t.instant || t.previousSlotId === null || t.activeSlotId === null) return;
      const ids = [t.previousSlotId, t.activeSlotId];
      const plays: Promise<unknown>[] = [];
      const startedAt = poolNowMs();
      for (const id of ids) {
        const g = slotGlides.get(id);
        const motion = slotMotions.get(id);
        if (!g) continue;
        g.startedAt = startedAt;
        if (!motion) continue;
        plays.push(
          motion.keyframes([Math.round(g.from), Math.round(g.to)], { duration, easing: GLIDE_EASING }),
        );
      }
      const settle = () => {
        if (token !== poolGlideToken) return;
        settledSeq.set(t.seq);
        if (t.previousSlotId) restPoolSlot(t.previousSlotId);
        if (t.activeSlotId) slotGlides.delete(t.activeSlotId);
      };
      if (plays.length === 0) {
        setTimeout(settle, duration);
      } else {
        void Promise.all(plays).then(settle, settle);
      }
    });
  });

  const isPoolSlotHidden = (slotId: string): boolean => {
    const t = poolTransition();
    if (t.activeSlotId === slotId) return false;
    return !isPoolGliding(t) || t.previousSlotId !== slotId;
  };

  const isPoolGlidingSlot = (slotId: string): boolean => {
    const t = poolTransition();
    return isPoolGliding(t) && (t.activeSlotId === slotId || t.previousSlotId === slotId);
  };

  const offsetOfPoolSlot = (slotId: string): number => {
    const t = poolTransition();
    if (!isPoolGliding(t) || t.previousSlotId === null) return 0;
    if (slotId === t.previousSlotId) return Math.round(t.outgoingFrom);
    if (slotId === t.activeSlotId) return Math.round(t.incomingFrom);
    return 0;
  };

  const poolSlideA11yText = () => {
    const t = poolTransition();
    return `dir=${t.dir} from=${t.previousSlotId ?? "none"} to=${t.activeSlotId ?? "none"} gliding=${isPoolGliding(t) ? 1 : 0}`;
  };

  return (
    <View
      testID="chat-agent-slot-pool"
      accessibilityValue={{ text: poolSlideA11yText() }}
      onLayout={(e) => {
        const w = Math.round(e.bounds.size.width);
        const h = Math.round(e.bounds.size.height);
        if (w > 0) lastPoolWidth = w;
        if (h > 0) lastPoolHeight = h;
      }}
      style={{ flex: 1, minHeight: 0, position: "relative", overflow: "hidden" }}
    >
      <Each of={slotIds()} key={(id) => id}>
        {(idAccessor) => {
          const slotId = idAccessor();
          const isSlotActive = () => poolState().activeSlotId === slotId;
          const isSlotCurrent = () => props.isAgentLevelCurrent() && isSlotActive();
          const isSlotVisible = () => props.isAgentLevelVisible() && isSlotActive();
          const targetAcc = computed<{ projectId: string; agentId: string } | null>((prev) => {
            const found = poolState().slots.find((s) => s.slotId === slotId);
            if (!found) return prev ?? null;
            if (prev && prev.projectId === found.projectId && prev.agentId === found.agentId) {
              return prev;
            }
            return { projectId: found.projectId, agentId: found.agentId };
          });

          const slideX = createAnimatedValue(untracked(() => offsetOfPoolSlot(slotId)));
          attachPoolSlotMotion(slotId, slideX);
          cleanup(() => {
            void slideX.stop();
            attachPoolSlotMotion(slotId, null);
            slotGlides.delete(slotId);
          });

          const slotActiveState: SlidingSlotState = {
            isSlotGliding: () => parentSlot.isSlotGliding() || isPoolGlidingSlot(slotId),
            isSlotHidden: () => parentSlot.isSlotHidden() || isPoolSlotHidden(slotId),
          };

          const childMinimapHost: ChatMinimapHost | undefined = props.minimapHost
            ? {
                railHeight: props.minimapHost.railHeight,
                register: (_lvl, src) => {
                  untracked(() => {
                    const cur = slotMinimaps();
                    if (src) {
                      if (cur[slotId] === src) return;
                      slotMinimaps.set({ ...cur, [slotId]: src });
                    } else if (cur[slotId]) {
                      const next = { ...cur };
                      delete next[slotId];
                      slotMinimaps.set(next);
                    }
                  });
                },
              }
            : undefined;

          let frozenWidth = lastPoolWidth;
          let frozenHeight = lastPoolHeight;

          return (
            <View
              testID={`chat-agent-pool-${slotId}`}
              accessibilityElementsHidden={!isSlotActive()}
              importantForAccessibility={isSlotActive() ? "auto" : "no-hide-descendants"}
              style={(() => {
                const hidden = isPoolSlotHidden(slotId);
                const active = isSlotActive();
                if (!hidden) {
                  if (lastPoolWidth > 0) frozenWidth = lastPoolWidth;
                  if (lastPoolHeight > 0) frozenHeight = lastPoolHeight;
                } else {
                  if (frozenWidth <= 0 && lastPoolWidth > 0) frozenWidth = lastPoolWidth;
                  if (frozenHeight <= 0 && lastPoolHeight > 0) frozenHeight = lastPoolHeight;
                }
                const freezeW = hidden && frozenWidth > 0;
                const freezeH = hidden && frozenHeight > 0;
                return {
                  position: "absolute",
                  top: 0,
                  left: 0,
                  right: freezeW ? "auto" : 0,
                  width: freezeW ? frozenWidth : "auto",
                  bottom: freezeH ? "auto" : 0,
                  height: freezeH ? frozenHeight : "auto",
                  flexDirection: "column",
                  // Opaque + clipped: matches SlidingTabContent's Tier-1 motion_cache contract (no borderRadius -> 0 PushLayer).
                  backgroundColor: props.sceneBackdropActive?.()
                    ? "transparent"
                    : props.palette().bgBase,
                  overflow: "hidden",
                  visibility: hidden ? "hidden" : "visible",
                  opacity: hidden ? 0 : 1,
                  zIndex: hidden ? -1 : active ? 2 : 1,
                  pointerEvents: active ? "auto" : "none",
                  transform: [{ translateX: slideX }],
                };
              })()}
            >
              <SlidingSlotActiveContext.Provider value={slotActiveState}>
                <ChatStreamPane
                  paneLevel="agent"
                  store={store}
                  palette={props.palette}
                  themeMode={props.themeMode}
                  sessionCache={props.sessionCache}
                  boundTarget={targetAcc}
                  isPaneCurrent={isSlotCurrent}
                  isPaneVisible={isSlotVisible}
                  slideDurationMs={props.slideDurationMs}
                  onQuote={props.onQuote}
                  registerPinToBottom={(fn) => {
                    if (fn) pinToBottomBySlot[slotId] = fn;
                    else delete pinToBottomBySlot[slotId];
                  }}
                  minimapHost={childMinimapHost}
                  sidechat={props.sidechat}
                  sceneBackdropActive={props.sceneBackdropActive}
                />
              </SlidingSlotActiveContext.Provider>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

export interface ChatViewProps {
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  /** Reactive visibility accessor (defaults to `store.centerTab() === "chat"`). */
  isVisible?: () => boolean;
  /** Optional slide duration override (defaults to `CHAT_LEVEL_SLIDE_DURATION_MS`). */
  levelSlideDurationMs?: number;
  /** Optional external right-rail host in CenterStage so the tick rail stacks right below the 5 vertical mode buttons. */
  minimapHost?: ChatMinimapHost;
  /** Optional SideChat controller bridging RightPane plugins with Composer and assistant replies. */
  sidechat?: SidechatController;
}

export function ChatView(props: ChatViewProps) {
  const { store } = props;
  const isChatVisible = () => (props.isVisible ? props.isVisible() : store.centerTab() === "chat");
  const sessionCache = getChatSessionCache(store);
  const composerScrollSync = createComposerScrollSync(() => ({
    lineHeight: lh(22),
    minLines: 2,
    maxLines: 6,
  }));
  const inputSync = createComposerInputSync("", {
    onProgrammaticChange: (nextVal) => {
      if (nextVal.length === 0) {
        composerScrollSync.resetScroll();
      } else {
        composerScrollSync.requestRevealBottom();
      }
    },
  });
  const draft = inputSync.draft;
  cleanup(() => inputSync.dispose());
  const pendingAttachments = signal<ChatAttachment[]>([]);
  const pendingQuotes = signal<ChatQuoteItem[]>([]);
  const pendingVisualReviews = signal<ComposerVisualReviewCapsuleItem[]>([]);
  const attachmentError = signal<string | null>(null);
  const explicitMentions = signal<string[]>([]);
  const directToWorker = () => store.directToWorker();
  const composerFocused = signal(false);
  const pickerOpen = signal<"none" | "model" | "mode" | "sendMode" | "cliQuickSwitch" | "pluginContext">("none");
  const modelTriggerRef = signal<ViewRef | null>(null);
  const modeTriggerRef = signal<ViewRef | null>(null);
  const pluginContextTriggerRef = signal<ViewRef | null>(null);
  const quickSwitchTriggerRef = signal<ViewRef | null>(null);
  const sendModeTriggerRef = signal<ViewRef | null>(null);
  const composerAnchorRef = signal<ViewRef | null>(null);
  const inlinePopupDismissed = signal(false);
  const directDismissed = signal(false);
  let composerInputRef: InputRef | null = null;
  const composerSelection = signal<ComposerSelectionRange>({ start: 0, end: 0 });
  const setComposerSelection = (start: number, end: number) => {
    const prev = untracked(composerSelection);
    if (prev.start === start && prev.end === end) return;
    composerSelection.set({ start, end });
  };
  const composerComposing = signal(false);
  let lastPasteAt = 0;

  // Per-conversation unsent draft persistence (debounced 250ms while typing; immediate flush on switch/send/unmount)
  const draftKey = computed<string | null>(() =>
    resolveComposerDraftKey({
      talkLevel: store.talkLevel(),
      agentId: store.talkLevel() === "agent" ? store.activeAgent().id : null,
    }),
  );
  const draftsCache: PersistedComposerDraftMap = sessionCache.drafts;
  const draftMemoryAttachments = sessionCache.memAttachments;
  const dirtyDraftKeys = new Set<string>();
  const activePasteTasks = new Set<Promise<void>>();
  const pastingImageCount = signal(0);
  const trackPasteTask = (task: Promise<void>) => {
    activePasteTasks.add(task);
    pastingImageCount.update((c) => c + 1);
    void task.finally(() => {
      activePasteTasks.delete(task);
      pastingImageCount.update((c) => Math.max(0, c - 1));
    });
  };
  let draftSaveTimer: ReturnType<typeof setTimeout> | null = null;
  let activeDraftKey: string | null = null;
  let draftRestoring = false;

  const cancelDraftSaveTimer = () => {
    if (draftSaveTimer !== null) {
      clearTimeout(draftSaveTimer);
      draftSaveTimer = null;
    }
  };

  const flushDraftsNow = () => {
    cancelDraftSaveTimer();
    if (store.isShowcaseMode) return;
    void savePersistedComposerDrafts({ ...draftsCache });
  };

  const scheduleDraftsFlush = () => {
    cancelDraftSaveTimer();
    if (store.isShowcaseMode) return;
    draftSaveTimer = setTimeout(() => {
      draftSaveTimer = null;
      void savePersistedComposerDrafts({ ...draftsCache });
    }, 250);
  };

  const syncDraftCacheFor = (
    key: string | null,
    text: string,
    quotes: readonly ChatQuoteItem[],
    attachments: readonly ChatAttachment[],
    visualReviews: readonly ComposerVisualReviewCapsuleItem[],
    immediate: boolean,
  ) => {
    if (!key) return;
    dirtyDraftKeys.add(key);
    const memOnly = attachments.filter((a) => !a.path || !a.path.trim());
    if (memOnly.length > 0) {
      draftMemoryAttachments.set(key, memOnly);
    } else {
      draftMemoryAttachments.delete(key);
    }
    const entry = normalizeComposerDraftEntry(text, quotes, attachments, visualReviews);
    const prev = draftsCache[key];
    if (!entry) {
      if (prev) {
        delete draftsCache[key];
        if (immediate) flushDraftsNow();
        else scheduleDraftsFlush();
      }
      return;
    }
    draftsCache[key] = entry;
    if (immediate) flushDraftsNow();
    else scheduleDraftsFlush();
  };

  const applyRestoredDraft = (key: string | null) => {
    draftRestoring = true;
    try {
      const saved = key ? draftsCache[key] : undefined;
      const memAtts = key ? (draftMemoryAttachments.get(key) ?? []) : [];
      if (saved || memAtts.length > 0) {
        const nextText = saved?.text ?? "";
        inputSync.setProgrammatic(nextText);
        pendingQuotes.set(
          (saved?.quotes ?? []).map((q) => ({ id: q.id, text: q.text, sender: q.sender })),
        );
        const pathAtts = (saved?.attachmentPaths ?? []).map((a) =>
          localPathToAttachment(a.path, Boolean(a.isDir)),
        );
        pendingAttachments.set([...pathAtts, ...memAtts]);
        pendingVisualReviews.set((saved?.visualReviews ?? []).map((v) => ({ ...v })));
        setComposerSelection(nextText.length, nextText.length);
      } else {
        if (untracked(draft) !== "") inputSync.setProgrammatic("");
        if (untracked(pendingQuotes).length > 0) pendingQuotes.set([]);
        if (untracked(pendingAttachments).length > 0) pendingAttachments.set([]);
        if (untracked(pendingVisualReviews).length > 0) pendingVisualReviews.set([]);
        setComposerSelection(0, 0);
      }
      if (untracked(attachmentError) !== null) attachmentError.set(null);
      if (untracked(explicitMentions).length > 0) explicitMentions.set([]);
      if (untracked(inlinePopupDismissed)) inlinePopupDismissed.set(false);
      if (untracked(directDismissed)) directDismissed.set(false);
    } finally {
      draftRestoring = false;
    }
  };

  // Hydrate persisted drafts from boot preload (sync) or nsh Storage once on mount
  let draftsHydratedDisposed = false;
  const applyHydratedDraftMap = (loaded: PersistedComposerDraftMap) => {
    if (draftsHydratedDisposed) return;
    let mergedAny = false;
    for (const [k, v] of Object.entries(loaded)) {
      if (!dirtyDraftKeys.has(k) && !draftsCache[k]) {
        draftsCache[k] = v;
        mergedAny = true;
      }
    }
    const curKey = activeDraftKey ?? untracked(draftKey);
    if (
      mergedAny &&
      curKey &&
      !dirtyDraftKeys.has(curKey) &&
      draftsCache[curKey] &&
      untracked(draft).length === 0 &&
      untracked(pendingQuotes).length === 0 &&
      untracked(pendingAttachments).length === 0 &&
      untracked(pendingVisualReviews).length === 0
    ) {
      applyRestoredDraft(curKey);
    }
  };
  const preloadedDrafts = store.isShowcaseMode ? null : consumePreloadedComposerDrafts();
  if (preloadedDrafts) {
    applyHydratedDraftMap(preloadedDrafts);
  } else if (!store.isShowcaseMode) {
    void loadPersistedComposerDrafts().then(applyHydratedDraftMap);
  }

  cleanup(() => {
    draftsHydratedDisposed = true;
    if (draftSaveTimer !== null) {
      flushDraftsNow();
    }
  });

  const inlineTrigger = computed<
    { kind: "mention" | "skill"; query: string; startIndex: number } | null
  >(() => {
    if (inlinePopupDismissed()) return null;
    const text = draft();
    const mMention = text.match(/(?:^|\s)@([^\s@]*)$/);
    if (mMention) {
      const tokenLen = (mMention[1]?.length ?? 0) + 1;
      return {
        kind: "mention",
        query: (mMention[1] ?? "").toLowerCase(),
        startIndex: text.length - tokenLen,
      };
    }
    const mSkill = text.match(/(?:^|\s)\/([a-zA-Z0-9_-]*)$/);
    if (mSkill) {
      if (parseSlashSideCommand(text).matched) return null;
      const tokenLen = (mSkill[1]?.length ?? 0) + 1;
      return {
        kind: "skill",
        query: (mSkill[1] ?? "").toLowerCase(),
        startIndex: text.length - tokenLen,
      };
    }
    return null;
  });

  const filteredMentions = computed<MentionTargetItem[]>(() => {
    const trig = inlineTrigger();
    if (!trig || trig.kind !== "mention") return [];
    const q = trig.query;
    const all = store.mentionTargets();
    if (!q) return all.slice(0, 50);
    return all
      .filter(
        (it) =>
          fuzzyBotMatch(q, it.handle) ||
          fuzzyBotMatch(q, it.label) ||
          fuzzyBotMatch(q, it.sublabel) ||
          (it.projectPath ? fuzzyBotMatch(q, it.projectPath) : false),
      )
      .slice(0, 50);
  });

  const filteredSkills = computed<SkillItem[]>(() => {
    const trig = inlineTrigger();
    if (!trig || trig.kind !== "skill") return [];
    const q = trig.query;
    const all = store.skills();
    if (!q) return all.slice(0, 10);
    return all
      .filter(
        (sk) =>
          sk.name.toLowerCase().includes(q) ||
          sk.description.toLowerCase().includes(q),
      )
      .slice(0, 10);
  });

  // ---------------------------------------------------------------------------
  // ANNA console direct mail: `>` / `》` at position 0 → Bot picker → capsule; never intercepts
  // anything else (Esc, or text matching no bot, closes the picker and leaves the text as is).
  // ---------------------------------------------------------------------------
  const routeTarget = () => {
    const rt = store.annaRouteTarget();
    if (!rt) return null;
    if (rt.kind === "subagent") return rt;
    return store.talkLevel() === "global" ? rt : null;
  };
  const directTrigger = computed<{ query: string } | null>(() => {
    if (store.talkLevel() !== "global" || store.annaRouteTarget() || directDismissed()) return null;
    const text = draft();
    if (!DIRECT_TRIGGER_RE.test(text)) return null;
    return { query: text.slice(1).trim() };
  });
  const directBots = computed<Project[]>(() => {
    const trig = directTrigger();
    if (!trig) return [];
    return store
      .activeProjects()
      .filter((p) => fuzzyBotMatch(trig.query, p.name) || fuzzyBotMatch(trig.query, p.handle))
      .slice(0, 10);
  });
  const directPickerOpen = () => directBots().length > 0;
  const composerPopupOpen = () =>
    pickerOpen() !== "none" ||
    directPickerOpen() ||
    (inlineTrigger()?.kind === "mention" && filteredMentions().length > 0) ||
    (inlineTrigger()?.kind === "skill" && filteredSkills().length > 0);

  const selectDirectBot = (p: Project) => {
    store.setAnnaRouteTarget({ kind: "direct", projectId: p.id, botName: p.name });
    inputSync.setProgrammatic("");
    setComposerSelection(0, 0);
    directDismissed.set(false);
  };

  const selectMentionItem = (item: MentionTargetItem) => {
    const trig = inlineTrigger();
    const cur = draft();
    const prefix = trig ? cur.slice(0, trig.startIndex) : cur;
    const nextVal = `${prefix}@${item.handle} `;
    inputSync.setProgrammatic(nextVal);
    setComposerSelection(nextVal.length, nextVal.length);
    composerInputRef?.focus();
    queueMicrotask(() => composerInputRef?.setSelection(nextVal.length, nextVal.length));
    explicitMentions.update((prev) =>
      prev.includes(item.handle) ? prev : [...prev, item.handle],
    );
  };

  const selectSkillItem = (skill: SkillItem) => {
    const trig = inlineTrigger();
    const cur = draft();
    const prefix = trig ? cur.slice(0, trig.startIndex) : cur;
    const nextVal = `${prefix}/${skill.name} `;
    inputSync.setProgrammatic(nextVal);
    setComposerSelection(nextVal.length, nextVal.length);
    composerInputRef?.focus();
    queueMicrotask(() => composerInputRef?.setSelection(nextVal.length, nextVal.length));
  };

  // Pressing Esc dismisses an active temporary routing capsule (e.g. `@C-xxx` direct Worker steer/rework)
  // whenever no inline popup is open and the chat pane is visible.
  effect(() => {
    if (!routeTarget() || composerPopupOpen() || !isChatVisible()) return;
    return keymap.bind(
      {
        escape: () => {
          store.setAnnaRouteTarget(null);
        },
      },
      { when: "always", overFocused: true },
    );
  });

  // First/last line boundary arrow jumps:
  // Dynamically bind only the arrow keys that currently sit on a document boundary so middle
  // lines, popups (`/`, `@`, `>`, model/character drawers), and IME composition stay 100% native.
  effect(() => {
    const sel = composerSelection();
    const targets = resolveComposerBoundaryArrowTargets({
      text: draft(),
      selectionStart: sel.start,
      selectionEnd: sel.end,
      focused: composerFocused(),
      composing: composerComposing(),
      popupOpen: composerPopupOpen(),
    });
    const bindings: Record<string, () => void> = {};
    const applyBoundaryJump = (next: ComposerSelectionRange) => {
      setComposerSelection(next.start, next.end);
      composerInputRef?.setSelection(next.start, next.end);
    };
    if (targets.up) {
      const target = targets.up;
      bindings["up"] = () => applyBoundaryJump(target);
    }
    if (targets.shiftUp) {
      const target = targets.shiftUp;
      bindings["shift+up"] = () => applyBoundaryJump(target);
    }
    if (targets.down) {
      const target = targets.down;
      bindings["down"] = () => applyBoundaryJump(target);
    }
    if (targets.shiftDown) {
      const target = targets.shiftDown;
      bindings["shift+down"] = () => applyBoundaryJump(target);
    }
    if (Object.keys(bindings).length === 0) return;
    return keymap.bind(bindings, {
      when: "always",
      overFocused: true,
      repeat: true,
    });
  });

  const appendAttachments = (items: ChatAttachment[]) => {
    if (items.length === 0) return;
    pendingAttachments.update((cur) => [...cur, ...items]);
  };

  // FileTreePane「添加到会话」/ in-app drag, OS file drops, and image right-click「发送到会话」
  // land here. A path or identical image URL/dataUrl already pending is not added twice.
  const appendPathAttachments = (items: ChatAttachment[]) => {
    const existing = pendingAttachments();
    const havePaths = new Set(
      existing
        .map((a) => a.path?.toLowerCase())
        .filter((p): p is string => Boolean(p)),
    );
    const haveSources = new Set(
      existing
        .flatMap((a) => [a.previewUrl, a.dataUrl])
        .filter((u): u is string => Boolean(u)),
    );
    appendAttachments(
      items.filter((a) => {
        if (a.path && havePaths.has(a.path.toLowerCase())) return false;
        if (!a.path && a.previewUrl && haveSources.has(a.previewUrl)) return false;
        if (!a.path && !a.previewUrl && a.dataUrl && haveSources.has(a.dataUrl)) return false;
        if (a.path) havePaths.add(a.path.toLowerCase());
        if (a.previewUrl) haveSources.add(a.previewUrl);
        if (a.dataUrl) haveSources.add(a.dataUrl);
        return true;
      }),
    );
  };
  const osFileDragOver = signal(false);
  const composerDropActive = () => composerDropHover() || osFileDragOver();
  const unregisterComposer = registerComposer({
    add: appendPathAttachments,
    measure: async () => {
      const el = composerAnchorRef();
      const m = el ? await el.measure() : null;
      if (!m) return null;
      return {
        x: m.pagePosition.x,
        y: m.pagePosition.y,
        width: m.bounds.size.width,
        height: m.bounds.size.height,
      };
    },
    focus: () => {
      composerInputRef?.focus();
    },
  });
  cleanup(unregisterComposer);

  const removeAttachment = (attId: string) => {
    const target = pendingAttachments().find((a) => a.id === attId);
    if (target?.previewUrl?.startsWith("blob:")) {
      try {
        URL.revokeObjectURL(target.previewUrl);
      } catch {
        // ignore
      }
    }
    pendingAttachments.update((cur) => cur.filter((a) => a.id !== attId));
  };

  /**
   * Proactively uploads BMP or large (>1 MiB) inline attachments to daemon HTTP `/assets/uploads`
   * so BMPs immediately transcode to compact PNGs and never hit nsh's 8 MiB WebSocket frame cap.
   */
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
      const shouldUpload =
        att.kind === "image" &&
        Boolean(att.dataUrl) &&
        !att.path &&
        (isBmpFile(att.name, att.mimeType) || (att.sizeBytes ?? 0) > 1024 * 1024);
      if (!shouldUpload) {
        attachments.push(att);
        continue;
      }
      try {
        attachments.push(await uploadFn(att));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/exceeds\s+\d+\s*MiB|ATTACHMENT_TOO_LARGE/i.test(msg)) {
          errors.push(
            t(store.locale(), "composer.attachTooLarge", {
              name: att.name,
              size: formatAttachmentSize(att.sizeBytes),
              limit: `${Math.round(MAX_ATTACHMENT_UPLOAD_BYTES / (1024 * 1024))} MB`,
            }),
          );
        } else {
          // Transient upload failure: keep inline attachment (sendChatMessage will retry upload).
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
          const res = await fileToAttachmentResult(item.file, item.name, store.locale());
          if (res.attachment) built.push(res.attachment);
          if (res.error) errors.push(res.error);
        } else {
          const kind = classifyAttachmentKind(item.name, item.type);
          if (kind === "image") {
            errors.push(t(store.locale(), "composer.attachReadFailed", { name: item.name }));
          } else {
            built.push({
              id: `att-${Date.now()}-${attSeq++}`,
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
            appendPathAttachments([att]);
            return;
          }
        }
      } catch {
        // Fall through to miss handling
      }
      if (showTooLargeOnMiss) {
        attachmentError.set(t(store.locale(), "composer.attachPasteTooLarge"));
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
            store.locale(),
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

    // Plain-text paste path (`pasteBehavior="report"`): bypass native Win32 RichEdit `WM_PASTE`
    // so source RTF/HTML font attributes & CJK auto-font bindings never leak into the composer.
    // Prefer `nsh`'s native `insertText(plainText)` so the edit stays inside native undo history
    // and keeps the multiline scroll offset pinned to the caret without resetting `value`.
    const plainText = extractPlainPasteText(e);
    if (plainText.length > 0) {
      inlinePopupDismissed.set(false);
      const cur = untracked(draft);
      const sel = untracked(composerSelection);
      const spliced = splicePlainTextAtSelection(cur, plainText, sel);
      if (!DIRECT_TRIGGER_RE.test(spliced.value)) directDismissed.set(false);
      if (composerInputRef && typeof composerInputRef.insertText === "function") {
        composerInputRef.insertText(plainText);
      } else {
        inputSync.setProgrammatic(spliced.value);
        setComposerSelection(spliced.caret, spliced.caret);
        composerInputRef?.setSelection(spliced.caret, spliced.caret);
        queueMicrotask(() => {
          composerInputRef?.setSelection(spliced.caret, spliced.caret);
        });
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

  const currentModel = () => store.activeModelSelection();
  const isSessionRunning = () => store.isCurrentSessionRunning();
  const composerContextUsage = computed<ContextUsageDisplay | null>(() => {
    const level = store.talkLevel();
    const sel = currentModel();
    const usedTokens =
      level === "agent"
        ? (store.activeAgent()?.contextTokens ?? null)
        : (store.globalState().contextTokens ?? null);
    if (usedTokens === null || usedTokens <= 0) return null;
    const officialWindow =
      level === "agent"
        ? (store.activeAgent()?.contextWindow ?? null)
        : (store.globalState().contextWindow ?? null);
    const provider = store.settings().providers.find((p) => p.id === sel.cli);
    const modelSpec = provider?.models.find((m) => m.id === sel.modelId);
    const windowTokens = resolveContextWindowTokens({
      officialWindowTokens: officialWindow,
      modelWindowTokens: modelSpec?.contextWindowTokens ?? null,
      configuredWindow: sel.context,
    });
    return computeContextUsageDisplay(usedTokens, windowTokens);
  });
  const activeSessionError = computed<{
    category: string;
    code?: string | number | null;
    message: string;
    failedPrompt: string | null;
    cli: CliDriverId;
  } | null>(() => {
    if (store.talkLevel() === "global") {
      const g = store.globalState();
      if (!g.lastError) return null;
      return {
        category: g.lastError.category,
        code: g.lastError.code ?? null,
        message: g.lastError.message,
        failedPrompt: g.lastFailedPrompt ?? g.pendingCliHandoff?.lastFailedPrompt ?? null,
        cli: g.cliId,
      };
    }
    const ag = store.activeAgent();
    if (ag.status !== "failed" && !ag.lastError) return null;
    const msg = (ag.lastError?.message ?? ag.lastErrorMessage ?? "").trim();
    const cat = (ag.lastError?.category ?? ag.lastErrorCategory ?? "process_error").trim();
    if (!msg && ag.status !== "failed") return null;
    return {
      category: cat || "process_error",
      code: ag.lastError?.code ?? null,
      message: msg || cat,
      failedPrompt: ag.lastFailedPrompt ?? ag.pendingCliHandoff?.lastFailedPrompt ?? null,
      cli: ag.cliId,
    };
  });

  const activePendingHandoffRetry = computed<{
    targetLabel: string;
    cli: CliDriverId;
    failedPrompt: string;
  } | null>(() => {
    if (activeSessionError() !== null) return null;
    if (store.talkLevel() === "global") {
      const h = store.globalState().pendingCliHandoff;
      const fp = h?.lastFailedPrompt?.trim();
      if (!h || !fp) return null;
      const targetLabel = [CLI_DISPLAY_NAME[h.toCli] ?? h.toCli, h.toModelId ?? ""]
        .filter(Boolean)
        .join(" · ");
      return { targetLabel, cli: h.toCli, failedPrompt: fp };
    }
    const ag = store.activeAgent();
    const h = ag.pendingCliHandoff;
    const fp = h?.lastFailedPrompt?.trim();
    if (!h || !fp) return null;
    const targetLabel = [CLI_DISPLAY_NAME[h.toCli] ?? h.toCli, h.toModelId ?? ""]
      .filter(Boolean)
      .join(" · ");
    return { targetLabel, cli: h.toCli, failedPrompt: fp };
  });

  const alternativeProviders = computed(() => {
    const curCli = currentModel().cli;
    const enabled = store.enabledProviders();
    const others = enabled.filter((p) => p.id !== curCli);
    return others.length > 0 ? others : enabled;
  });

  // Automatically close CLI/Model/Mode pickers if a turn starts running
  effect(() => {
    if (isSessionRunning()) {
      untracked(() => {
        if (pickerOpen() === "model" || pickerOpen() === "mode" || pickerOpen() === "cliQuickSwitch") {
          pickerOpen.set("none");
        }
      });
    }
  });

  // Automatically close the mode picker when the active CLI has no work modes
  effect(() => {
    if (store.activeSessionWorkModes().length === 0) {
      untracked(() => {
        if (pickerOpen() === "mode") {
          pickerOpen.set("none");
        }
      });
    }
  });

  // Automatically close the plugin context picker when reachable plugins drop to <= 1
  effect(() => {
    const count = props.sidechat?.availableAnchors().length ?? 0;
    if (count <= 1) {
      untracked(() => {
        if (pickerOpen() === "pluginContext") {
          pickerOpen.set("none");
        }
      });
    }
  });

  const addQuoteToChat = (rawText: string, sender?: string) => {
    const cleaned = rawText.trim();
    if (!cleaned) return;
    pendingQuotes.update((cur) => [
      ...cur,
      { id: `qt-${Date.now()}-${quoteSeq++}`, text: cleaned, sender },
    ]);
    composerInputRef?.focus();
  };

  const removeQuote = (quoteId: string) => {
    pendingQuotes.update((cur) => cur.filter((q) => q.id !== quoteId));
  };

  // Consume one-shot composer injection (e.g. `@handoff:CODE ` from HandoffDeliveryCard relay button)
  effect(() => {
    const injected = store.composerInjectedText();
    if (!injected) return;
    untracked(() => {
      const cur = draft();
      const next = cur.trim().length > 0 ? `${cur.trimEnd()} ${injected}` : injected;
      inputSync.setProgrammatic(next);
      setComposerSelection(next.length, next.length);
      store.clearComposerInjectedText();
      composerInputRef?.focus();
      queueMicrotask(() => composerInputRef?.setSelection(next.length, next.length));
    });
  });

  // Consume idempotent composer draft replacement (never appends; used by showcase demo scripts & clean resets)
  effect(() => {
    const req = store.composerDraftSetRequest();
    if (!req) return;
    untracked(() => {
      const next = req.text;
      inputSync.setProgrammatic(next);
      setComposerSelection(next.length, next.length);
      if (next === "") {
        for (const k of Object.keys(draftsCache)) {
          delete draftsCache[k];
        }
        draftMemoryAttachments.clear();
        if (untracked(pendingQuotes).length > 0) pendingQuotes.set([]);
        if (untracked(pendingAttachments).length > 0) pendingAttachments.set([]);
        if (untracked(pendingVisualReviews).length > 0) pendingVisualReviews.set([]);
      } else {
        const key = activeDraftKey ?? untracked(draftKey);
        if (key) {
          const entry = normalizeComposerDraftEntry(next, [], [], []);
          if (entry) draftsCache[key] = entry;
          else delete draftsCache[key];
        }
      }
      store.clearComposerDraftRequest();
    });
  });

  const hasComposerInput = () =>
    draft().trim().length > 0 ||
    pendingAttachments().length > 0 ||
    pendingQuotes().length > 0 ||
    pendingVisualReviews().length > 0;

  const EMPTY_VISIBLE_CHAT_QUEUE: ChatQueueItem[] = [];
  const visibleChatQueue = computed<ChatQueueItem[]>((prev) => {
    const raw = store.activeChatQueue();
    if (raw.length === 0) return EMPTY_VISIBLE_CHAT_QUEUE;
    const level = store.talkLevel();
    const msgs =
      level === "global"
        ? store.globalState().messages
        : level === "agent"
          ? store.activeAgent().directMessages
          : [];
    const next = filterVisibleQueueItems(raw, msgs);
    if (
      prev &&
      prev.length === next.length &&
      prev.every((item, idx) => item === next[idx])
    ) {
      return prev;
    }
    return next;
  });

  const editQueuedItem = (item: ChatQueueItem) => {
    store.cancelQueueItem(item.id);
    const merged = mergeEditedQueueItemIntoComposer(
      item,
      untracked(draft),
      untracked(pendingAttachments),
    );
    inputSync.setProgrammatic(merged.text);
    pendingAttachments.set(merged.attachments);
    if (item.mentions && item.mentions.length > 0) {
      explicitMentions.update((prev) => Array.from(new Set([...prev, ...item.mentions!])));
    }
    attachmentError.set(null);
    inlinePopupDismissed.set(true);
    setComposerSelection(merged.text.length, merged.text.length);
    composerInputRef?.focus();
    queueMicrotask(() => composerInputRef?.setSelection(merged.text.length, merged.text.length));
  };

  const resetComposer = () => {
    composerInputRef?.commitComposition?.();
    inputSync.setProgrammatic("");
    pendingAttachments.set([]);
    pendingQuotes.set([]);
    pendingVisualReviews.set([]);
    attachmentError.set(null);
    explicitMentions.set([]);
    inlinePopupDismissed.set(false);
    directDismissed.set(false);
    setComposerSelection(0, 0);
    const key = activeDraftKey ?? untracked(draftKey);
    if (key) {
      dirtyDraftKeys.add(key);
      draftMemoryAttachments.delete(key);
      if (draftsCache[key]) {
        delete draftsCache[key];
      }
      flushDraftsNow();
    }
  };

  const triggerMentionPopover = () => {
    inlinePopupDismissed.set(false);
    const cur = untracked(draft);
    if (/(?:^|\s)@([^\s@]*)$/.test(cur)) {
      composerInputRef?.focus();
      return;
    }
    const next = cur.length === 0 || /\s$/.test(cur) ? `${cur}@` : `${cur} @`;
    inputSync.setProgrammatic(next);
    setComposerSelection(next.length, next.length);
    composerInputRef?.focus();
    queueMicrotask(() => composerInputRef?.setSelection(next.length, next.length));
  };

  // Per-pane bottom-pinning hooks registered by the sliding ChatStreamPane slots (`global` / `agent`).
  const pinToBottomByLevel: Partial<Record<TalkLevel, () => void>> = {};

  // Horizontal tab-like slide between ANNA main chat (`global`, left) and Sub-Agent chat (`agent`, right).
  // Keeping both `"global"` and the most recently visited `"agent"` slot mounted (with the hidden
  // agent pane bounded to `HOT_AGENT_HIDDEN_WINDOW` after slide settle) enables instant 0-mount
  // round-trips between ANNA and the active Worker without memory rebound.
  const effectiveLevelSlideDurationMs = props.levelSlideDurationMs ?? CHAT_LEVEL_SLIDE_DURATION_MS;
  const levelSlider = createSlidingTabs<SlidingTabDef<TalkLevel>>({
    tabs: () => CHAT_LEVEL_TABS,
    active: () => store.talkLevel(),
    onChange: (id) => {
      if (id === "global") store.selectGlobalAnna();
    },
    durationMs: effectiveLevelSlideDurationMs,
    keepAliveIds: ["global", "agent"],
  });

  // ---------------------------------------------------------------------------
  // Web / `nsh` Visual Review V2 Composer Capsule staging loop (modal lives in CenterStage rail)
  // ---------------------------------------------------------------------------
  const removeVisualReviewCapsule = (capsuleId: string) => {
    pendingVisualReviews.update((cur) => cur.filter((c) => c.id !== capsuleId));
  };

  const expandVisualReviewCapsuleToDraft = (capsuleId: string) => {
    const target = untracked(pendingVisualReviews).find((c) => c.id === capsuleId);
    if (!target) return;
    const curText = untracked(draft);
    const nextText =
      curText.trim().length === 0
        ? target.summaryMd
        : `${curText.trimEnd()}\n\n${target.summaryMd}`;
    pendingVisualReviews.update((cur) => cur.filter((c) => c.id !== capsuleId));
    inputSync.setProgrammatic(nextText);
    setComposerSelection(nextText.length, nextText.length);
    composerInputRef?.focus();
    queueMicrotask(() => composerInputRef?.setSelection(nextText.length, nextText.length));
  };

  effect(() => {
    const convKey = store.activeSideThreadParentKey() ?? "anna:global";
    const pendingMap = store.visualReviewPendingByConv();
    const list = pendingMap[convKey];
    if (!list || list.length === 0) return;
    untracked(() => {
      const drained = store.consumeVisualReviewSubmissions(convKey);
      if (drained.length === 0) return;
      let nextAtts = pendingAttachments();
      const nextCapsules = [...pendingVisualReviews()];
      const seenSubIds = new Set(nextCapsules.map((c) => c.submissionId));
      for (const sub of drained) {
        if (!seenSubIds.has(sub.submissionId)) {
          seenSubIds.add(sub.submissionId);
          nextCapsules.push(submissionToComposerVisualReviewCapsule(sub));
        }
        nextAtts = extractVisualReviewAttachments(sub, nextAtts);
      }
      pendingVisualReviews.set(nextCapsules);
      pendingAttachments.set(nextAtts);
      inlinePopupDismissed.set(true);
      composerInputRef?.focus();
      if (store.visualReviewModalOpen()) {
        store.setVisualReviewModalOpen(false);
      }
    });
  });

  // ---------------------------------------------------------------------------
  // Ephemeral `/side` pure-chat (docked in RightPane `side_chat`, C-248)
  // ---------------------------------------------------------------------------
  const handleSlashSideCommand = (
    query: string,
    quotes: readonly ChatQuoteItem[],
    atts: readonly ChatAttachment[],
  ) => {
    resetComposer();
    void store.openSideChatFromSlash(query, quotes, atts);
  };

  // Enter / send never stops a running turn: while one runs, the message is queued behind it
  // (deliveryMode "queue"); only the separate ■ button stops.
  const dispatchComposedMessage = () => {
    const quotes = pendingQuotes();
    const vrCapsules = pendingVisualReviews();
    const rawDraft = draft();
    const atts = pendingAttachments();
    const sideCmd = parseSlashSideCommand(rawDraft);
    if (sideCmd.matched && vrCapsules.length === 0) {
      handleSlashSideCommand(sideCmd.query, quotes, atts);
      return;
    }
    const quoteMergedText = composeMessageWithQuotes(quotes, rawDraft);
    const composedText = composeMessageWithVisualReviews(vrCapsules, quoteMergedText);
    if (!composedText.trim() && atts.length === 0) return;

    const activeRoute = routeTarget();
    if (activeRoute && !composedText.trim()) return;

    const sidechat = props.sidechat;
    const activeAnchor =
      sidechat && untracked(sidechat.attached) ? untracked(sidechat.activeAnchor) : null;
    const mentions = explicitMentions();
    const direct = directToWorker();
    const curLevel = untracked(store.talkLevel);

    if (!activeAnchor || !sidechat) {
      // ANNA's composer bound to a bot: straight to that bot's project channel; ANNA's own
      // message list stays untouched and the user stays in ANNA's console.
      if (activeRoute) {
        if (store.sendRoutedMessage(composedText, atts)) resetComposer();
        return;
      }
      store.clearAnnaRouteReceipt();
      // Sending always jumps to the bottom, wherever the reader was scrolled:
      // pin BEFORE sendChatMessage so followMode is active before message insertion,
      // then re-pin AFTER message insertion + composer reset so settle runs against the new layout.
      pinToBottomByLevel[curLevel]?.();
      store.sendChatMessage(composedText, atts, mentions, undefined, {
        directToSubAgent: direct,
      });
      resetComposer();
      pinToBottomByLevel[curLevel]?.();
      return;
    }

    resetComposer();
    const sendWithContext = (sidechatContext?: PluginSidechatContext) => {
      if (activeRoute) {
        store.sendRoutedMessage(
          composedText,
          atts,
          sidechatContext ? { sidechatContext } : undefined,
        );
        return;
      }
      store.clearAnnaRouteReceipt();
      pinToBottomByLevel[curLevel]?.();
      store.sendChatMessage(composedText, atts, mentions, undefined, {
        directToSubAgent: direct,
        ...(sidechatContext ? { sidechatContext } : {}),
      });
      pinToBottomByLevel[curLevel]?.();
    };

    void sidechat
      .captureActiveContext(activeAnchor)
      .then((ctx) => sendWithContext(ctx))
      .catch(() => sendWithContext(undefined));
  };

  const handleSend = () => {
    if (parseSlashSideCommand(untracked(draft)).matched) {
      dispatchComposedMessage();
      return;
    }
    if (directPickerOpen()) {
      selectDirectBot(directBots()[0]!);
      return;
    }
    const trig = inlineTrigger();
    if (trig?.kind === "mention" && filteredMentions().length > 0) {
      selectMentionItem(filteredMentions()[0]!);
      return;
    }
    if (trig?.kind === "skill" && filteredSkills().length > 0) {
      selectSkillItem(filteredSkills()[0]!);
      return;
    }
    if (activePasteTasks.size > 0) {
      void Promise.allSettled([...activePasteTasks]).then(() => {
        dispatchComposedMessage();
      });
      return;
    }
    dispatchComposedMessage();
  };

  const composerPlaceholder = () => {
    const loc = store.locale();
    const rt = routeTarget();
    if (rt?.kind === "subagent") {
      return t(
        loc,
        rt.mode === "rework"
          ? "composer.placeholderSubagentRework"
          : "composer.placeholderSubagentSteer",
        { worker: rt.workerCode || rt.botName, code: rt.cardCode || "" },
      );
    }
    const level = store.talkLevel();
    if (level === "global") {
      if (rt) return t(loc, "composer.placeholderRouted", { name: rt.botName });
      return t(loc, "composer.placeholderGlobal");
    }
    const agent = store.activeAgent();
    if (directToWorker()) {
      return t(loc, "composer.placeholderAgentDirect", { code: agent.code });
    }
    return t(loc, "composer.placeholderAgentToCaptain", {
      code: agent.code,
    });
  };

  const branchHint = () => {
    const level = store.talkLevel();
    if (level === "global") return "";
    return store.activeAgent().branch;
  };

  const conversationKey = computed(() => {
    const level = store.talkLevel();
    if (level === "global") return "global";
    return `agent:${store.activeProject().id}:${store.activeAgent().id}`;
  });

  // Leaving Chat blurs composer input so hidden layers never steal keyboard events.
  let wasChatVisible = untracked(isChatVisible);
  effect(() => {
    const visible = isChatVisible();
    if (visible === wasChatVisible) return;
    wasChatVisible = visible;
    if (!visible) {
      untracked(() => composerInputRef?.blur());
    }
  });
  cleanup(() => {
    const curDraftKey = untracked(draftKey);
    if (curDraftKey) {
      syncDraftCacheFor(
        curDraftKey,
        untracked(draft),
        untracked(pendingQuotes),
        untracked(pendingAttachments),
        untracked(pendingVisualReviews),
        true,
      );
    }
  });

  // Conversation switch composer housekeeping: clears transient routing receipts and flushes/restores drafts.
  effect(() => {
    const key = conversationKey();
    untracked(() => {
      if (key !== "global") store.setAnnaRouteTarget(null);
      store.clearAnnaRouteReceipt();
      store.clearWorkerRouteReceipt();
      if (pickerOpen() === "sendMode" || pickerOpen() === "mode") pickerOpen.set("none");

      const nextDraftKey = draftKey();
      if (activeDraftKey !== null && activeDraftKey !== nextDraftKey) {
        syncDraftCacheFor(
          activeDraftKey,
          draft(),
          pendingQuotes(),
          pendingAttachments(),
          pendingVisualReviews(),
          true,
        );
        activeDraftKey = nextDraftKey;
        applyRestoredDraft(nextDraftKey);
      } else if (activeDraftKey === null) {
        activeDraftKey = nextDraftKey;
        if (nextDraftKey && draftsCache[nextDraftKey] && !dirtyDraftKeys.has(nextDraftKey)) {
          applyRestoredDraft(nextDraftKey);
        }
      }
    });
  });

  // Consume cross-pane quote requests (e.g. RightPane "Send to Chat") AFTER conversation
  // switch & draft restoration above so cross-session jumps never lose the queued quote.
  effect(() => {
    const pending = store.composerPendingQuote();
    if (!pending) return;
    void conversationKey();
    untracked(() => {
      store.clearComposerPendingQuote();
      addQuoteToChat(pending.text, pending.sender);
    });
  });

  // Auto-persist draft text, quote capsules, visual review capsules, and path attachments with 250ms debounce
  effect(() => {
    const text = draft();
    const quotes = pendingQuotes();
    const atts = pendingAttachments();
    const vrs = pendingVisualReviews();
    if (draftRestoring) return;
    untracked(() => {
      const key = activeDraftKey ?? draftKey();
      if (!key) return;
      if (
        !dirtyDraftKeys.has(key) &&
        text.length === 0 &&
        quotes.length === 0 &&
        atts.length === 0 &&
        vrs.length === 0
      ) {
        return;
      }
      syncDraftCacheFor(key, text, quotes, atts, vrs, false);
    });
  });

  const activeSceneMode = computed<SceneBackdropMode>(() => {
    const level = store.talkLevel();
    const hasMessages =
      level === "global"
        ? store.globalState().messages.some((m) => !isHandoffDeliveryChatMessage(m))
        : store.activeAgent().directMessages.some((m) => !isHandoffDeliveryChatMessage(m));
    return hasMessages || store.isStreaming() ? "chat" : "home";
  });
  const sceneBackdropOn = computed(() =>
    isSceneBackdropActive(store.sceneBackdrop(), activeSceneMode()),
  );

  return (
    <View style={{ flex: 1, minHeight: 0, flexDirection: "column", position: "relative" }}>
      {/* Optional full-bleed scene backdrop behind stream + composer (zero nodes when disabled) */}
      <SceneBackdropLayer
        config={store.sceneBackdrop}
        mode={activeSceneMode}
        themeMode={props.themeMode}
        testID="scene-backdrop-layer"
        zIndex={0}
      />
      {/* Horizontal tab-like sliding pane: ANNA main chat (`global`, kept alive) ↔ K=2 LRU Sub-Agent pool (`agent`) */}
      <SlidingTabContent
        controller={levelSlider}
        slotBackgroundColor={() =>
          sceneBackdropOn() ? "transparent" : props.palette().bgBase
        }
        testID="chat-level-slide-body"
        slotTestID={(id) => `chat-level-slot-${id}`}
        renderContent={(id) =>
          id === "global" ? (
            <ChatStreamPane
              paneLevel="global"
              store={store}
              palette={props.palette}
              themeMode={props.themeMode}
              sessionCache={sessionCache}
              isPaneCurrent={() => store.talkLevel() === "global"}
              isPaneVisible={() => isChatVisible() && store.talkLevel() === "global"}
              slideDurationMs={effectiveLevelSlideDurationMs}
              onQuote={addQuoteToChat}
              registerPinToBottom={(fn) => {
                if (fn) pinToBottomByLevel.global = fn;
                else delete pinToBottomByLevel.global;
              }}
              minimapHost={props.minimapHost}
              sidechat={props.sidechat}
              sceneBackdropActive={sceneBackdropOn}
            />
          ) : (
            <AgentSlotPool
              store={store}
              palette={props.palette}
              themeMode={props.themeMode}
              sessionCache={sessionCache}
              isAgentLevelCurrent={() => store.talkLevel() === "agent"}
              isAgentLevelVisible={() => isChatVisible() && store.talkLevel() === "agent"}
              slideDurationMs={effectiveLevelSlideDurationMs}
              onQuote={addQuoteToChat}
              registerPinToBottom={(fn) => {
                if (fn) pinToBottomByLevel.agent = fn;
                else delete pinToBottomByLevel.agent;
              }}
              minimapHost={props.minimapHost}
              sidechat={props.sidechat}
              sceneBackdropActive={sceneBackdropOn}
            />
          )
        }
      />

      {/* On-demand Plugin Context Picker (only when multiple live sidechat plugins are reachable) */}
      <If when={pickerOpen() === "pluginContext" && (props.sidechat?.availableAnchors().length ?? 0) > 1}>
        <Overlay
          anchor={pluginContextTriggerRef()}
          placement="top"
          align="start"
          offset={6}
          onPressOutside={() => pickerOpen.set("none")}
          onCancel={() => pickerOpen.set("none")}
        >
          <View
            testID="composer-sidechat-picker"
            style={{
              width: 248,
              ...floatingSurfaceStyle(props.palette(), "popover"),
              borderRadius: props.palette().radius.md,
              padding: 4,
              gap: 2,
            }}
          >
            <View
              style={{
                paddingHorizontal: 8,
                paddingVertical: 5,
                borderBottomWidth: 1,
                borderBottomColor: props.palette().lineSubtle,
                marginBottom: 2,
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  fontWeight: "600",
                  color: props.palette().textSecondary,
                }}
              >
                {t(store.locale(), "sidechat.pickerTitle")}
              </Text>
            </View>
            <Each of={props.sidechat?.availableAnchors() ?? []} key={(a) => a.pluginId}>
              {(anchorAcc) => {
                const isSelected = () =>
                  props.sidechat?.attachedPluginId() === anchorAcc().pluginId;
                const surfaceLabel = () =>
                  t(
                    store.locale(),
                    anchorAcc().windowMode === "window"
                      ? "sidechat.surfaceWindow"
                      : "sidechat.surfaceDocked",
                  );
                return (
                  <View
                    role="button"
                    testID={`composer-sidechat-pick-${anchorAcc().pluginId}`}
                    accessibilityState={{ selected: isSelected() }}
                    onPress={() => {
                      props.sidechat?.togglePluginAttachment(anchorAcc().pluginId);
                      pickerOpen.set("none");
                    }}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={{
                      ...HOVER_TRANSITION,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 8,
                      paddingHorizontal: 8,
                      paddingVertical: 6,
                      borderRadius: props.palette().radius.sm,
                      backgroundColor: isSelected() ? props.palette().bgActive : "transparent",
                      cursor: "pointer",
                    }}
                  >
                    <If
                      when={anchorAcc().icon}
                      else={
                        <SolarIcon
                          name="widget"
                          size={13}
                          color={
                            isSelected()
                              ? props.palette().textPrimary
                              : props.palette().textSecondary
                          }
                        />
                      }
                    >
                      {(iconAcc) => (
                        <PluginIcon
                          icon={iconAcc()}
                          size={13}
                          color={
                            isSelected()
                              ? props.palette().textPrimary
                              : props.palette().textSecondary
                          }
                          themeMode={props.themeMode()}
                          directory={anchorAcc().directory}
                        />
                      )}
                    </If>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(12),
                          fontWeight: isSelected() ? "600" : "500",
                          color: props.palette().textPrimary,
                          numberOfLines: 1,
                        }}
                      >
                        {anchorAcc().name}
                      </Text>
                    </View>
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(10),
                        color: props.palette().textMuted,
                        flexShrink: 0,
                      }}
                    >
                      {surfaceLabel()}
                    </Text>
                    <If when={isSelected()}>
                      <SolarIcon name="check" size={12} color={props.palette().green} />
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </Overlay>
      </If>

      {/* Floating CLI Work Mode Picker (dynamically adapted to current CLI's native modes) */}
      <If when={pickerOpen() === "mode" && store.activeSessionWorkModes().length > 0}>
        <Overlay
          anchor={modeTriggerRef()}
          placement="top"
          align="start"
          offset={6}
          onPressOutside={() => pickerOpen.set("none")}
          onCancel={() => pickerOpen.set("none")}
        >
          <View
            testID="composer-mode-picker-panel"
            style={{
              width: 244,
              ...floatingSurfaceStyle(props.palette(), "popover"),
              borderRadius: props.palette().radius.md,
              padding: 4,
              gap: 2,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingHorizontal: 8,
                paddingVertical: 5,
                borderBottomWidth: 1,
                borderBottomColor: props.palette().lineSubtle,
                marginBottom: 2,
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(10.5),
                  fontWeight: "600",
                  letterSpacing: 0.4,
                  color: props.palette().textSecondary,
                }}
              >
                {t(store.locale(), "composer.modePickerTitle")}
              </Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <ProviderLogo id={currentModel().cli} size={11} />
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(10.5),
                    color: props.palette().textMuted,
                  }}
                >
                  {CLI_DISPLAY_NAME[currentModel().cli] ?? currentModel().cli}
                </Text>
              </View>
            </View>
            <Each of={store.activeSessionWorkModes()} key={(m) => m.id}>
              {(modeAcc) => {
                const isSelected = () => store.activeSessionWorkMode() === modeAcc().id;
                const label = () =>
                  store.locale() === "zh"
                    ? (modeAcc().labelZh ?? modeAcc().label)
                    : modeAcc().label;
                const desc = () =>
                  store.locale() === "zh"
                    ? (modeAcc().descriptionZh ?? modeAcc().description ?? "")
                    : (modeAcc().description ?? "");
                return (
                  <View
                    role="button"
                    testID={`composer-mode-opt-${modeAcc().id}`}
                    accessibilityState={{ selected: isSelected() }}
                    onPress={() => {
                      const nextId = modeAcc().id;
                      pickerOpen.set("none");
                      void store.setSessionWorkMode(nextId);
                    }}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={{
                      ...HOVER_TRANSITION,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      paddingHorizontal: 8,
                      paddingVertical: 6,
                      borderRadius: props.palette().radius.sm,
                      backgroundColor: isSelected() ? props.palette().bgActive : "transparent",
                      cursor: "pointer",
                    }}
                  >
                    <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(12),
                          fontWeight: isSelected() ? "600" : "500",
                          color: isSelected()
                            ? props.palette().textPrimary
                            : props.palette().textSecondary,
                          numberOfLines: 1,
                        }}
                      >
                        {label()}
                      </Text>
                      <If when={desc().length > 0}>
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(10.5),
                            color: props.palette().textMuted,
                            numberOfLines: 2,
                          }}
                        >
                          {desc()}
                        </Text>
                      </If>
                    </View>
                    <If when={isSelected()}>
                      <SolarIcon name="check" size={12} color={props.palette().accent} />
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </Overlay>
      </If>

      {/* =================================================================
          FLOATING ANCHORED OVERLAY: MODEL PICKER (Above Trigger, Left-Aligned,
          ZERO chat-list push, Click-Outside & Escape dismiss!)
          ================================================================= */}
      <If when={pickerOpen() === "model"}>
        <Overlay
          anchor={modelTriggerRef()}
          placement="top"
          align="start"
          offset={6}
          onPressOutside={() => pickerOpen.set("none")}
          onCancel={() => pickerOpen.set("none")}
        >
          <ModelPicker
            store={store}
            palette={props.palette}
            selection={currentModel}
            disabled={isSessionRunning}
            disabledReason={() => t(store.locale(), "cliSwitch.runningLocked")}
            onSelect={(next) => store.applyQuickModelToCurrentTarget(next)}
            onClose={() => pickerOpen.set("none")}
          />
        </Overlay>
      </If>

      {/* Quick CLI Switch Popover from Error Recovery Bar ("换 CLI 继续") */}
      <If when={pickerOpen() === "cliQuickSwitch" && activeSessionError() !== null}>
        <Overlay
          anchor={quickSwitchTriggerRef()}
          placement="top"
          align="end"
          offset={6}
          onPressOutside={() => pickerOpen.set("none")}
          onCancel={() => pickerOpen.set("none")}
        >
          <View
            testID="cli-quick-switch-popover"
            style={{
              width: 300,
              ...floatingSurfaceStyle(props.palette(), "popover"),
              borderRadius: props.palette().radius.md,
              overflow: "hidden",
            }}
          >
            <View
              style={{
                paddingHorizontal: 10,
                paddingVertical: 7,
                backgroundColor: props.palette().bgHeader,
                borderBottomWidth: 1,
                borderBottomColor: props.palette().lineSubtle,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  fontWeight: "600",
                  color: props.palette().textSecondary,
                }}
              >
                {t(store.locale(), "cliSwitch.quickMenuTitle")}
              </Text>
              <View
                role="button"
                testID="cli-quick-switch-close"
                onPress={() => pickerOpen.set("none")}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{ padding: 2, cursor: "pointer" }}
              >
                <SolarIcon name="close" size={12} color={props.palette().textMuted} />
              </View>
            </View>
            <View style={{ padding: 6, gap: 4 }}>
              <If
                when={alternativeProviders().length > 0}
                else={
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(12),
                      color: props.palette().textMuted,
                      padding: 8,
                    }}
                  >
                    {t(store.locale(), "cliSwitch.quickMenuNoAlt")}
                  </Text>
                }
              >
                <Each of={alternativeProviders()} key={(p) => p.id}>
                  {(provAcc) => {
                    const prov = () => provAcc();
                    const hasFailedPrompt = () => Boolean(activeSessionError()?.failedPrompt);
                    const buildSelection = (): ModelSelection => ({
                      cli: prov().id,
                      modelId: prov().defaultModelId || prov().models[0]?.id || "",
                      thinking: prov().defaultThinking,
                      context: prov().defaultContext,
                      fast: prov().defaultFast,
                    });
                    return (
                      <View
                        testID={`cli-quick-switch-row-${prov().id}`}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 6,
                          paddingHorizontal: 8,
                          paddingVertical: 6,
                          borderRadius: props.palette().radius.sm,
                          backgroundColor: props.palette().bgSurface,
                        }}
                      >
                        <View
                          role="button"
                          testID={`cli-quick-switch-pick-${prov().id}`}
                          onPress={() => {
                            const fp = activeSessionError()?.failedPrompt ?? undefined;
                            pickerOpen.set("none");
                            void store.switchSessionCli(buildSelection(), {
                              retryLastFailed: Boolean(fp),
                              ...(fp ? { retryPrompt: fp } : {}),
                            });
                          }}
                          hoverStyle={{ opacity: 0.85 }}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 8,
                            flex: 1,
                            minWidth: 0,
                            cursor: "pointer",
                          }}
                        >
                          <ProviderLogo id={prov().id} size={15} />
                          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                            <Text
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(12),
                                fontWeight: "600",
                                color: props.palette().textPrimary,
                                numberOfLines: 1,
                              }}
                            >
                              {prov().name}
                            </Text>
                            <Text
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(10),
                                color: props.palette().textMuted,
                                numberOfLines: 1,
                              }}
                            >
                              {prov().defaultModelId || prov().models[0]?.id || ""}
                            </Text>
                          </View>
                        </View>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                          <If when={hasFailedPrompt()}>
                            <View
                              role="button"
                              testID={`cli-quick-switch-only-${prov().id}`}
                              onPress={() => {
                                pickerOpen.set("none");
                                void store.switchSessionCli(buildSelection(), { retryLastFailed: false });
                              }}
                              hoverStyle={{ backgroundColor: props.palette().bgHover }}
                              style={{
                                paddingHorizontal: 6,
                                paddingVertical: 3,
                                borderRadius: props.palette().radius.sm,
                                borderWidth: 1,
                                borderColor: props.palette().lineDefault,
                                cursor: "pointer",
                              }}
                            >
                              <Text
                                style={{
                                  fontFamily: FONT_SANS,
                                  fontSize: fs(10),
                                  color: props.palette().textSecondary,
                                }}
                              >
                                {t(store.locale(), "cliSwitch.switchOnly")}
                              </Text>
                            </View>
                          </If>
                          <View
                            role="button"
                            testID={`cli-quick-switch-go-${prov().id}`}
                            onPress={() => {
                              const fp = activeSessionError()?.failedPrompt ?? undefined;
                              pickerOpen.set("none");
                              void store.switchSessionCli(buildSelection(), {
                                retryLastFailed: Boolean(fp),
                                ...(fp ? { retryPrompt: fp } : {}),
                              });
                            }}
                            hoverStyle={{ opacity: 0.9 }}
                            style={{
                              paddingHorizontal: 7,
                              paddingVertical: 3,
                              borderRadius: props.palette().radius.sm,
                              backgroundColor: props.palette().accent,
                              cursor: "pointer",
                            }}
                          >
                            <Text
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(10),
                                fontWeight: "600",
                                color: props.palette().accentFg,
                              }}
                            >
                              {hasFailedPrompt()
                                ? t(store.locale(), "cliSwitch.switchAndRetry")
                                : t(store.locale(), "cliSwitch.switchOnly")}
                            </Text>
                          </View>
                        </View>
                      </View>
                    );
                  }}
                </Each>
              </If>
            </View>
          </View>
        </Overlay>
      </If>

      {/* Split Send Mode Menu for Worker Chat (Route to Project Bot vs Direct to Worker) */}
      <If when={pickerOpen() === "sendMode" && store.talkLevel() === "agent"}>
        <Overlay
          anchor={sendModeTriggerRef()}
          placement="top"
          align="end"
          offset={6}
          onPressOutside={() => pickerOpen.set("none")}
          onCancel={() => pickerOpen.set("none")}
        >
          <View
            testID="composer-send-mode-menu"
            style={{
              width: 276,
              ...floatingSurfaceStyle(props.palette()),
              borderRadius: props.palette().radius.md,
              padding: 0,
              gap: 0,
            }}
          >
            <View
              role="button"
              testID="send-mode-captain"
              accessibilityState={{ selected: !directToWorker() }}
              onPress={() => {
                store.setDirectToWorker(false);
                pickerOpen.set("none");
              }}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderTopLeftRadius: Math.max(0, props.palette().radius.md - 1),
                borderTopRightRadius: Math.max(0, props.palette().radius.md - 1),
                backgroundColor: !directToWorker()
                  ? props.palette().bgActive
                  : "transparent",
                cursor: "pointer",
              }}
            >
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(12),
                    fontWeight: !directToWorker() ? "700" : "600",
                    color: props.palette().textPrimary,
                  }}
                >
                  {t(store.locale(), "composer.sendModeCaptainTitle")}
                </Text>
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    color: props.palette().textMuted,
                    numberOfLines: 1,
                  }}
                >
                  {t(store.locale(), "composer.sendModeCaptainSub", {
                    project: store.activeProject().name,
                  })}
                </Text>
              </View>
              <If when={!directToWorker()}>
                <SolarIcon name="check" size={14} color={props.palette().accentText} />
              </If>
            </View>

            <View
              role="button"
              testID="send-mode-direct"
              accessibilityState={{ selected: directToWorker() }}
              onPress={() => {
                store.setDirectToWorker(true);
                pickerOpen.set("none");
              }}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderBottomLeftRadius: Math.max(0, props.palette().radius.md - 1),
                borderBottomRightRadius: Math.max(0, props.palette().radius.md - 1),
                backgroundColor: directToWorker()
                  ? props.palette().amberTint
                  : "transparent",
                cursor: "pointer",
              }}
            >
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(12),
                    fontWeight: directToWorker() ? "700" : "600",
                    color: directToWorker()
                      ? props.palette().amberText
                      : props.palette().textPrimary,
                  }}
                >
                  {t(store.locale(), "composer.sendModeDirectTitle")}
                </Text>
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    color: props.palette().textMuted,
                    numberOfLines: 1,
                  }}
                >
                  {t(store.locale(), "composer.sendModeDirectSub", {
                    code: store.activeAgent().code,
                  })}
                </Text>
              </View>
              <If when={directToWorker()}>
                <SolarIcon name="check" size={14} color={props.palette().amberText} />
              </If>
            </View>
          </View>
        </Overlay>
      </If>

      {/* =================================================================
          ORCA-STYLE COMPOSER — 0px RAISED SURFACE, CENTERED maxWidth: 800, ZERO UNDERLINES
          ================================================================= */}
      <View
        style={{
          paddingHorizontal: 20,
          paddingBottom: 14,
          paddingTop: 6,
          backgroundColor: sceneBackdropOn() ? "transparent" : props.palette().bgBase,
          alignItems: "center",
        }}
      >
        {/* Anchored @ Mentions Popover (Directly above Composer, 0px zero-radius) */}
        {/* `>` / `》` direct-mail Bot picker (ANNA console only; same 0px popover as @-mentions) */}
        <If when={directPickerOpen()}>
          <Overlay
            anchor={composerAnchorRef()}
            placement="top"
            align="start"
            offset={6}
            onPressOutside={() => directDismissed.set(true)}
            onCancel={() => directDismissed.set(true)}
          >
            <View
              testID="composer-direct-picker"
              style={{
                width: 340,
                maxWidth: 420,
                maxHeight: 248,
                ...floatingSurfaceStyle(props.palette()),
                borderRadius: props.palette().radius.md,
                overflow: "hidden",
                flexDirection: "column",
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 12,
                  paddingVertical: 6,
                  backgroundColor: props.palette().bgHeader,
                  borderBottomWidth: 1,
                  borderBottomColor: props.palette().lineSubtle,
                }}
              >
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "700", color: props.palette().textMuted }}>
                  {t(store.locale(), "direct.pickerTitle")}
                </Text>
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textFaint }}>
                  {directBots().length}
                </Text>
              </View>
              <Scroll {...glideScroll()} style={{ maxHeight: 214 }} contentStyle={{ paddingVertical: 0 }}>
                <Each of={directBots()} key={(p) => p.id}>
                  {(pAccessor, idxAccessor) => {
                    const p = () => pAccessor();
                    const isLast = () => idxAccessor() === directBots().length - 1;
                    const innerR = () => Math.max(0, props.palette().radius.md - 1);
                    return (
                      <View
                        role="button"
                        testID={`direct-pick-item-${p().id}`}
                        onPress={() => selectDirectBot(p())}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          ...HOVER_TRANSITION,
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 8,
                          paddingHorizontal: 12,
                          paddingVertical: 7,
                          borderBottomWidth: isLast() ? 0 : 1,
                          borderBottomColor: props.palette().lineSubtle,
                          borderBottomLeftRadius: isLast() ? innerR() : 0,
                          borderBottomRightRadius: isLast() ? innerR() : 0,
                          cursor: "pointer",
                        }}
                      >
                        <BotAvatar
                          id={p().avatarId}
                          logoUrl={resolveProjectAvatarLogoUrl(p())}
                          size={20}
                          color={resolveProjectAccent(p().accentIndex, props.themeMode()).color}
                        />
                        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), lineHeight: lh(17), fontWeight: "700", color: props.palette().textPrimary, numberOfLines: 1 }}>
                            {p().name}
                          </Text>
                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted, numberOfLines: 1 }}>
                            @{p().handle} · {p().captainCli}
                          </Text>
                        </View>
                      </View>
                    );
                  }}
                </Each>
              </Scroll>
            </View>
          </Overlay>
        </If>

        <If when={inlineTrigger()?.kind === "mention" && filteredMentions().length > 0 && !directPickerOpen()}>
          <Overlay
            anchor={composerAnchorRef()}
            placement="top"
            align="start"
            offset={6}
            onPressOutside={() => inlinePopupDismissed.set(true)}
            onCancel={() => inlinePopupDismissed.set(true)}
          >
            <View
              testID="composer-mention-popover"
              style={{
                width: 340,
                maxWidth: 420,
                maxHeight: 248,
                ...floatingSurfaceStyle(props.palette()),
                borderRadius: props.palette().radius.md,
                overflow: "hidden",
                flexDirection: "column",
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 12,
                  paddingVertical: 6,
                  backgroundColor: props.palette().bgHeader,
                  borderBottomWidth: 1,
                  borderBottomColor: props.palette().lineSubtle,
                }}
              >
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), fontWeight: "700", color: props.palette().textMuted }}>
                  {t(store.locale(), "composer.mentionHeader")}
                </Text>
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textFaint }}>
                  {filteredMentions().length}
                </Text>
              </View>
              <Scroll {...glideScroll()} style={{ maxHeight: 214 }} contentStyle={{ paddingVertical: 0 }}>
                <Each of={filteredMentions()} key={(it) => it.handle}>
                  {(itAccessor, idxAccessor) => {
                    const item = () => itAccessor();
                    const isLast = () => idxAccessor() === filteredMentions().length - 1;
                    const innerR = () => Math.max(0, props.palette().radius.md - 1);
                    const itemAccent = () =>
                      item().kind === "anna"
                        ? props.palette().accentBar
                        : resolveProjectAccent(item().accentIndex ?? 0, props.themeMode()).color;
                    const kindLabel = () =>
                      item().kind === "anna"
                        ? t(store.locale(), "composer.mentionKindAnna")
                        : item().kind === "bot"
                          ? t(store.locale(), "composer.mentionKindProject")
                          : t(store.locale(), "composer.mentionKindAgent");
                    return (
                      <View
                        role="button"
                        testID={`mention-item-${item().handle}`}
                        onPress={() => selectMentionItem(item())}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          ...HOVER_TRANSITION,
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 8,
                          paddingHorizontal: 12,
                          paddingVertical: 7,
                          borderBottomWidth: isLast() ? 0 : 1,
                          borderBottomColor: props.palette().lineSubtle,
                          borderBottomLeftRadius: isLast() ? innerR() : 0,
                          borderBottomRightRadius: isLast() ? innerR() : 0,
                          cursor: "pointer",
                        }}
                      >
                        <If
                          when={item().kind === "anna"}
                          else={
                            <BotAvatar
                              id={item().avatarId ?? "bot-01"}
                              logoUrl={item().logoUrl}
                              size={20}
                              color={itemAccent()}
                            />
                          }
                        >
                          <Image
                            src={props.themeMode() === "dark" ? annaLogoDark : annaLogoLight}
                            style={{ width: 18, height: 18, objectFit: "contain" }}
                          />
                        </If>
                        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                            <Text
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(12),
                                lineHeight: lh(17),
                                fontWeight: "700",
                                color: props.palette().accentText,
                                flexShrink: 0,
                              }}
                            >
                              @{item().handle}
                            </Text>
                            <Text
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: fs(12),
                                lineHeight: lh(17),
                                color: props.palette().textPrimary,
                                numberOfLines: 1,
                                flex: 1,
                                minWidth: 0,
                              }}
                            >
                              {item().label}
                            </Text>
                            <View
                              style={{
                                paddingHorizontal: 5,
                                paddingVertical: 1,
                                borderRadius: props.palette().radius.sm,
                                backgroundColor:
                                  item().kind === "bot"
                                    ? props.palette().accentTint
                                    : props.palette().bgSurface,
                                flexShrink: 0,
                              }}
                            >
                              <Text
                                style={{
                                  fontFamily: FONT_SANS,
                                  fontSize: fs(11),
                                  color:
                                    item().kind === "bot"
                                      ? props.palette().accentText
                                      : props.palette().textMuted,
                                }}
                              >
                                {kindLabel()}
                              </Text>
                            </View>
                          </View>
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(11),
                              color: props.palette().textMuted,
                              numberOfLines: 1,
                            }}
                          >
                            {item().sublabel}
                          </Text>
                        </View>
                      </View>
                    );
                  }}
                </Each>
              </Scroll>
            </View>
          </Overlay>
        </If>

        {/* Anchored / Skills Popover (Directly above Composer, 0px zero-radius) */}
        <If when={inlineTrigger()?.kind === "skill" && filteredSkills().length > 0 && !directPickerOpen()}>
          <Overlay
            anchor={composerAnchorRef()}
            placement="top"
            align="start"
            offset={6}
            onPressOutside={() => inlinePopupDismissed.set(true)}
            onCancel={() => inlinePopupDismissed.set(true)}
          >
            <View
              testID="composer-skills-popover"
              style={{
                width: 380,
                maxWidth: 460,
                maxHeight: 248,
                ...floatingSurfaceStyle(props.palette()),
                borderRadius: props.palette().radius.md,
                overflow: "hidden",
                flexDirection: "column",
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 12,
                  paddingVertical: 6,
                  backgroundColor: props.palette().bgHeader,
                  borderBottomWidth: 1,
                  borderBottomColor: props.palette().lineSubtle,
                }}
              >
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), fontWeight: "700", color: props.palette().textMuted }}>
                  {store.locale() === "zh" ? "本机与项目 SKILLS (/)" : "LOCAL & PROJECT SKILLS (/)"}
                </Text>
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textFaint }}>
                  {filteredSkills().length}
                </Text>
              </View>
              <Scroll {...glideScroll()} style={{ maxHeight: 214 }} contentStyle={{ paddingVertical: 0 }}>
                <Each of={filteredSkills()} key={(sk) => sk.id}>
                  {(skAccessor, idxAccessor) => {
                    const sk = () => skAccessor();
                    const isLast = () => idxAccessor() === filteredSkills().length - 1;
                    const innerR = () => Math.max(0, props.palette().radius.md - 1);
                    return (
                      <View
                        role="button"
                        testID={`skill-item-${sk().name}`}
                        onPress={() => selectSkillItem(sk())}
                        hoverStyle={{ backgroundColor: props.palette().bgHover }}
                        style={{
                          ...HOVER_TRANSITION,
                          flexDirection: "column",
                          gap: 2,
                          paddingHorizontal: 12,
                          paddingVertical: 7,
                          borderBottomWidth: isLast() ? 0 : 1,
                          borderBottomColor: props.palette().lineSubtle,
                          borderBottomLeftRadius: isLast() ? innerR() : 0,
                          borderBottomRightRadius: isLast() ? innerR() : 0,
                          cursor: "pointer",
                        }}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(12),
                              lineHeight: lh(17),
                              fontWeight: "700",
                              color: props.palette().accentText,
                            }}
                          >
                            /{sk().name}
                          </Text>
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(11),
                              color: props.palette().textFaint,
                            }}
                          >
                            {sk().source}
                          </Text>
                        </View>
                        <Text
                          style={{ fontFamily: FONT_MONO,
                            fontSize: fs(12),
                            color: props.palette().textSecondary,
                            numberOfLines: 1,
                          }}
                        >
                          {sk().description}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </Scroll>
            </View>
          </Overlay>
        </If>

        {/* Local-only receipt of a routed send (`>` direct mail / briefing 追问 / `@C-xxx` 0-token direct Worker steer): never part of
            ANNA's history, gone on the next send or conversation switch. */}
        <If
          when={
            store.annaRouteReceipt()?.kind === "subagent" || store.talkLevel() === "global"
              ? store.annaRouteReceipt()
              : null
          }
        >
          {(rc) => (
            <View
              testID="composer-route-receipt"
              style={{
                width: "100%",
                maxWidth: 800,
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 2,
                paddingBottom: 5,
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  color: rc().status === "failed" ? props.palette().redText : props.palette().textMuted,
                  numberOfLines: 1,
                  flexShrink: 1,
                }}
              >
                {rc().kind === "subagent"
                  ? rc().status === "failed"
                    ? t(store.locale(), "direct.receiptSubagentFailed", {
                        name: rc().botName,
                        code: rc().cardCode || "",
                      })
                    : t(store.locale(), "direct.receiptSubagentSent", {
                        name: rc().botName,
                        code: rc().cardCode || "",
                      })
                  : rc().status === "failed"
                    ? t(store.locale(), "direct.receiptFailed", { name: rc().botName })
                    : t(store.locale(), "direct.receiptSent", { name: rc().botName })}
              </Text>
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textFaint }}>
                {formatReceiptTime(rc().at)}
              </Text>
            </View>
          )}
        </If>

        {/* S4: Receipt when a message sent from a Worker window was routed to its Project Lead */}
        <If when={store.talkLevel() === "agent" ? store.workerRouteReceipt() : null}>
          {(rc) => (
            <View
              testID="composer-worker-route-receipt"
              style={{
                width: "100%",
                maxWidth: 800,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingHorizontal: 2,
                paddingBottom: 5,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(12),
                    color: rc().status === "failed" ? props.palette().redText : props.palette().textMuted,
                    numberOfLines: 1,
                    flexShrink: 1,
                  }}
                >
                  {rc().status === "failed"
                    ? t(store.locale(), "composer.workerRouteFailed")
                    : t(store.locale(), "composer.workerRouteSent")}
                </Text>
                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textFaint }}>
                  {formatReceiptTime(rc().at)}
                </Text>
              </View>
              <If when={rc().status === "sent"}>
                <View
                  role="button"
                  testID="composer-worker-route-jump"
                  onPress={() => store.selectGlobalAnna()}
                  hoverStyle={{ opacity: 0.8 }}
                  style={{ paddingHorizontal: 4, paddingVertical: 1, cursor: "pointer", flexShrink: 0 }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(12),
                      fontWeight: "600",
                      color: props.palette().accentText,
                    }}
                  >
                    {t(store.locale(), "composer.workerRouteJump")}
                  </Text>
                </View>
              </If>
            </View>
          )}
        </If>

        {/* Transient CLI switch notice (e.g. blocked while running or target CLI unavailable) */}
        <If when={store.cliSwitchNotice()}>
          {(notice) => (
            <View
              testID="cli-switch-notice-bar"
              style={{
                width: "100%",
                maxWidth: 800,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingHorizontal: 10,
                paddingVertical: 6,
                marginBottom: 6,
                borderRadius: props.palette().radius.md,
                backgroundColor:
                  notice().kind === "error"
                    ? props.palette().redTint
                    : props.palette().amberTint,
                borderWidth: 1,
                borderColor:
                  notice().kind === "error"
                    ? props.palette().red
                    : props.palette().amber,
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  color:
                    notice().kind === "error"
                      ? props.palette().redText
                      : props.palette().amberText,
                  flex: 1,
                  minWidth: 0,
                }}
              >
                {notice().message}
              </Text>
              <View
                role="button"
                testID="cli-switch-notice-dismiss"
                onPress={() => store.clearCliSwitchNotice()}
                hoverStyle={{ opacity: 0.75 }}
                style={{ padding: 2, cursor: "pointer", flexShrink: 0 }}
              >
                <SolarIcon name="close" size={12} color={props.palette().textMuted} />
              </View>
            </View>
          )}
        </If>

        {/* CLI Error Recovery Bar: surfaces quota / rate-limit / auth / CLI failures with "换 CLI 继续" */}
        <If when={activeSessionError()}>
          {(errAcc) => (
            <View
              testID="cli-error-recovery-bar"
              style={{
                width: "100%",
                maxWidth: 800,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingHorizontal: 10,
                paddingVertical: 7,
                marginBottom: 6,
                borderRadius: props.palette().radius.md,
                backgroundColor: props.palette().redTint,
                borderWidth: 1,
                borderColor: props.palette().red,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                <SolarIcon name="danger-triangle" size={13} color={props.palette().redText} />
                <View
                  style={{
                    paddingHorizontal: 5,
                    paddingVertical: 1,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor: props.palette().bgSurface,
                    flexShrink: 0,
                  }}
                >
                  <Text
                    testID="cli-error-recovery-badge"
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(10),
                      fontWeight: "600",
                      color: props.palette().redText,
                    }}
                  >
                    {resolveWorkerErrorBadgeLabel(errAcc().category, errAcc().code, store.locale())}
                  </Text>
                </View>
                <Text
                  testID="cli-error-recovery-msg"
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(12),
                    color: props.palette().textPrimary,
                    numberOfLines: 1,
                    flex: 1,
                    minWidth: 0,
                  }}
                >
                  {errAcc().message}
                </Text>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                <View
                  ref={(el) => quickSwitchTriggerRef.set(el)}
                  role="button"
                  testID="cli-error-switch-btn"
                  onPress={() =>
                    pickerOpen.update((cur) =>
                      cur === "cliQuickSwitch" ? "none" : "cliQuickSwitch",
                    )
                  }
                  hoverStyle={{ opacity: 0.9 }}
                  style={{
                    ...HOVER_TRANSITION,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor: props.palette().accent,
                    cursor: "pointer",
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11),
                      fontWeight: "600",
                      color: props.palette().accentFg,
                    }}
                  >
                    {t(store.locale(), "cliSwitch.switchAndContinue")}
                  </Text>
                  <SolarIcon name="chevron-down" size={11} color={props.palette().accentFg} />
                </View>
                <View
                  role="button"
                  testID="cli-error-recovery-dismiss"
                  onPress={() => store.dismissSessionErrorBanner()}
                  hoverStyle={{ opacity: 0.75 }}
                  style={{ padding: 2, cursor: "pointer" }}
                >
                  <SolarIcon name="close" size={12} color={props.palette().textMuted} />
                </View>
              </View>
            </View>
          )}
        </If>

        {/* Post-Switch Continuation Bar: one-click retry of last failed message after manual CLI switch */}
        <If when={activePendingHandoffRetry()}>
          {(infoAcc) => (
            <View
              testID="cli-handoff-retry-bar"
              style={{
                width: "100%",
                maxWidth: 800,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingHorizontal: 10,
                paddingVertical: 6,
                marginBottom: 6,
                borderRadius: props.palette().radius.md,
                backgroundColor: props.palette().accentTint,
                borderWidth: 1,
                borderColor: props.palette().lineDefault,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                <ProviderLogo id={infoAcc().cli} size={13} />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(12),
                    color: props.palette().textPrimary,
                    numberOfLines: 1,
                    flex: 1,
                    minWidth: 0,
                  }}
                >
                  {t(store.locale(), "cliSwitch.handoffReady", { target: infoAcc().targetLabel })}
                </Text>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                <View
                  role="button"
                  testID="cli-handoff-retry-btn"
                  onPress={() => store.retryLastFailedMessage()}
                  hoverStyle={{ opacity: 0.9 }}
                  style={{
                    ...HOVER_TRANSITION,
                    paddingHorizontal: 8,
                    paddingVertical: 3,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor: props.palette().accent,
                    cursor: "pointer",
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11),
                      fontWeight: "600",
                      color: props.palette().accentFg,
                    }}
                  >
                    {t(store.locale(), "cliSwitch.retryLastPrompt")}
                  </Text>
                </View>
                <View
                  role="button"
                  testID="cli-handoff-retry-dismiss"
                  onPress={() => store.dismissPendingHandoffBanner()}
                  hoverStyle={{ opacity: 0.75 }}
                  style={{ padding: 2, cursor: "pointer" }}
                >
                  <SolarIcon name="close" size={12} color={props.palette().textMuted} />
                </View>
              </View>
            </View>
          )}
        </If>

        {/* Queued messages of this conversation, directly above the Composer */}
        <If when={visibleChatQueue().length > 0}>
          <QueueStrip
            items={() => visibleChatQueue()}
            palette={props.palette}
            locale={store.locale}
            steerMode={() => store.activeConversationSteerMode()}
            notice={() => {
              const n = store.queueActionNotice();
              const activeKey = store.activeQueueKey();
              return n && activeKey && n.conversationKey === activeKey ? n : null;
            }}
            onDismissNotice={() => store.clearQueueActionNotice()}
            onSteer={(id) => store.promoteQueueItem(id)}
            onEdit={editQueuedItem}
            onCancel={(id) => store.cancelQueueItem(id)}
            onRefreshQueues={() => store.refreshChatQueues()}
          />
        </If>

        <View
          ref={(el) => composerAnchorRef.set(el)}
          testID="orca-composer-panel"
          onFileDragEnter={(e) => {
            if (!hasAnnaPluginDrop(e)) osFileDragOver.set(true);
          }}
          onFileDragLeave={() => osFileDragOver.set(false)}
          onFileDrop={(e) => {
            osFileDragOver.set(false);
            if (tryHandlePluginFileDrop(e)) return;
            if (e.uris.length === 0) return;
            void osDropToAttachments(e.uris).then((built) => appendPathAttachments(built));
          }}
          style={{
            width: "100%",
            maxWidth: 800,
            backgroundColor: sceneBackdropOn()
              ? resolveSceneBackdropComposerBg(props.palette())
              : props.palette().mode === "light"
                ? props.palette().bgFloatingPane
                : props.palette().bgElevated,
            borderWidth: 1,
            borderColor:
              composerFocused() || composerDropActive()
                ? props.palette().accentBar
                : props.palette().lineDefault,
            borderRadius: props.palette().radius.lg,
            boxShadow: props.palette().shadowCard,
            overflow: "hidden",
            flexDirection: "column",
          }}
        >
          {/* Drop target outline while a file is dragged over (FileTree drag or OS file drag):
              a second 1px accent line inside the border, 0 radius, no fill / glow. */}
          <If when={composerDropActive()}>
            <View
              testID="composer-drop-outline"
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
          {/* Top-left routing capsule: ANNA's composer is bound to a project or direct Worker card (0 ANNA tokens for subagent) */}
          <If when={routeTarget()}>
            {(rt) => {
              const isSubagentRoute = () => rt().kind === "subagent";
              return (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    paddingHorizontal: 12,
                    paddingTop: 9,
                  }}
                >
                  <View
                    testID="composer-route-capsule"
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      flexShrink: 1,
                      minWidth: 0,
                      backgroundColor: isSubagentRoute()
                        ? props.palette().accentTint
                        : props.palette().bgSurface,
                      borderWidth: 1,
                      borderColor: isSubagentRoute()
                        ? props.palette().accentBar
                        : props.palette().lineDefault,
                      borderRadius: props.palette().radius.sm,
                      overflow: "hidden",
                    }}
                  >
                    <If when={isSubagentRoute()}>
                      <View style={{ paddingLeft: 7, justifyContent: "center" }}>
                        <SolarIcon
                          name={rt().mode === "rework" ? "refresh" : "forward"}
                          size={11}
                          color={props.palette().accentText}
                        />
                      </View>
                    </If>
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(12),
                        fontWeight: isSubagentRoute() ? "600" : "400",
                        color: isSubagentRoute()
                          ? props.palette().accentText
                          : props.palette().textPrimary,
                        paddingHorizontal: 7,
                        paddingVertical: 4,
                        numberOfLines: 1,
                        flexShrink: 1,
                      }}
                    >
                      {routeCapsuleText(store.locale(), rt())}
                    </Text>
                    <If when={isSubagentRoute()}>
                      <Text
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(10),
                          color: props.palette().textMuted,
                          paddingRight: 2,
                        }}
                      >
                        Esc
                      </Text>
                    </If>
                    <View
                      role="button"
                      testID="composer-route-capsule-clear"
                      accessibilityLabel={
                        isSubagentRoute()
                          ? t(store.locale(), "direct.capsuleSubagentClearA11y")
                          : t(store.locale(), "direct.capsuleClearA11y")
                      }
                      onPress={() => store.setAnnaRouteTarget(null)}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={{ ...HOVER_TRANSITION, paddingHorizontal: 5, paddingVertical: 4, cursor: "pointer" }}
                    >
                      <SolarIcon
                        name="close"
                        size={10}
                        color={
                          isSubagentRoute()
                            ? props.palette().accentText
                            : props.palette().textSecondary
                        }
                      />
                    </View>
                  </View>
                </View>
              );
            }}
          </If>

          {/* Opt-in SideChat Plugin Context Capsule (shown only after explicit user attachment; click body to pause/resume, × to detach) */}
          <If when={props.sidechat?.activeAnchor() ?? null}>
            {(anchorAcc) => {
              const isAttached = () => props.sidechat?.attached() ?? false;
              const labelText = () =>
                t(store.locale(), "sidechat.capsuleLabel", { name: anchorAcc().name });
              const statusText = () =>
                t(
                  store.locale(),
                  isAttached() ? "sidechat.capsuleAttached" : "sidechat.capsuleDetached",
                );
              const a11yLabel = () =>
                t(
                  store.locale(),
                  isAttached() ? "sidechat.capsuleToggleOnA11y" : "sidechat.capsuleToggleOffA11y",
                  { name: anchorAcc().name },
                );
              const clearA11yLabel = () =>
                t(store.locale(), "sidechat.capsuleClearA11y", { name: anchorAcc().name });
              const subtitle = () => {
                const title = anchorAcc().title.trim();
                return title && title !== anchorAcc().name ? title : "";
              };
              return (
                <View
                  testID="composer-sidechat-bar"
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    paddingHorizontal: 12,
                    paddingTop: 9,
                    paddingBottom: 2,
                  }}
                >
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      flexShrink: 1,
                      minWidth: 0,
                      maxWidth: "100%",
                      backgroundColor: props.palette().bgSurface,
                      borderWidth: 1,
                      borderColor: isAttached()
                        ? props.palette().lineStrong
                        : props.palette().lineDefault,
                      borderRadius: props.palette().radius.sm,
                    }}
                  >
                    <View
                      role="button"
                      testID="composer-sidechat-capsule"
                      accessibilityLabel={a11yLabel()}
                      onPress={() => props.sidechat?.toggleAttached()}
                      hoverStyle={{
                        backgroundColor: props.palette().bgHover,
                      }}
                      style={{
                        ...HOVER_TRANSITION,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        flexShrink: 1,
                        minWidth: 0,
                        paddingLeft: 8,
                        paddingRight: 6,
                        paddingVertical: 4,
                        borderRadius: props.palette().radius.sm,
                        cursor: "pointer",
                      }}
                    >
                      <View
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: props.palette().radius.pill,
                          backgroundColor: isAttached()
                            ? props.palette().green
                            : props.palette().textFaint,
                          flexShrink: 0,
                        }}
                      />
                      <If
                        when={anchorAcc().icon}
                        else={
                          <SolarIcon
                            name="widget"
                            size={12}
                            color={
                              isAttached()
                                ? props.palette().textPrimary
                                : props.palette().textMuted
                            }
                          />
                        }
                      >
                        {(iconAcc) => (
                          <PluginIcon
                            icon={iconAcc()}
                            size={12}
                            color={
                              isAttached()
                                ? props.palette().textPrimary
                                : props.palette().textMuted
                            }
                            themeMode={props.themeMode()}
                            directory={anchorAcc().directory}
                          />
                        )}
                      </If>
                      <Text
                        testID="composer-sidechat-capsule-label"
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(11.5),
                          fontWeight: isAttached() ? "600" : "400",
                          color: isAttached()
                            ? props.palette().textPrimary
                            : props.palette().textMuted,
                          numberOfLines: 1,
                          flexShrink: 1,
                        }}
                      >
                        {subtitle() ? `${labelText()} · ${subtitle()}` : labelText()}
                      </Text>
                      <Text
                        testID="composer-sidechat-capsule-state"
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(10.5),
                          color: isAttached()
                            ? props.palette().textSecondary
                            : props.palette().textFaint,
                          flexShrink: 0,
                        }}
                      >
                        {statusText()}
                      </Text>
                    </View>
                    <View
                      role="button"
                      testID="composer-sidechat-capsule-clear"
                      accessibilityLabel={clearA11yLabel()}
                      onPress={(e) => {
                        (e as unknown as { stopPropagation?: () => void })?.stopPropagation?.();
                        props.sidechat?.dismiss();
                      }}
                      hoverStyle={{ backgroundColor: props.palette().redTint }}
                      style={{
                        ...HOVER_TRANSITION,
                        paddingHorizontal: 5,
                        paddingVertical: 4,
                        borderRadius: props.palette().radius.sm,
                        cursor: "pointer",
                        flexShrink: 0,
                      }}
                    >
                      <SolarIcon
                        name="close"
                        size={10}
                        color={props.palette().textMuted}
                      />
                    </View>
                  </View>
                </View>
              );
            }}
          </If>

          {/* Staged Visual Review Capsules Strip (Above Composer Input — hover/click for Markdown preview) */}
          <If when={pendingVisualReviews().length > 0}>
            <View
              testID="composer-visual-review-bar"
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 12,
                paddingTop: 9,
                paddingBottom: 2,
              }}
            >
              <Each of={pendingVisualReviews()} key={(c) => c.id}>
                {(capAcc) => (
                  <ComposerVisualReviewCapsule
                    item={capAcc}
                    store={store}
                    palette={props.palette}
                    themeMode={props.themeMode}
                    locale={store.locale}
                    basePath={() => store.activeProject().path || undefined}
                    onRemove={removeVisualReviewCapsule}
                    onExpandToDraft={expandVisualReviewCapsuleToDraft}
                  />
                )}
              </Each>
            </View>
          </If>

          {/* Compact Quote Capsules Strip (Above Composer Input — sent as Markdown blockquotes `> ...`) */}
          <If when={pendingQuotes().length > 0}>
            <View
              testID="composer-quotes-bar"
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 12,
                paddingTop: 9,
                paddingBottom: 2,
              }}
            >
              <Each of={pendingQuotes()} key={(q) => q.id}>
                {(qAccessor) => (
                  <ComposerQuoteCapsule
                    quote={qAccessor}
                    previewText={() => formatQuotePreview(qAccessor().text)}
                    store={store}
                    palette={props.palette}
                    themeMode={props.themeMode}
                    locale={store.locale}
                    basePath={() => store.activeProject().path || undefined}
                    onRemove={removeQuote}
                  />
                )}
              </Each>
            </View>
          </If>

          {/* Attachment validation warning banner (e.g. >20MB image or unreadable clipboard image) */}
          <If when={attachmentError()}>
            {(errText) => (
              <View
                testID="composer-attachment-error"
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
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(12),
                    color: props.palette().redText,
                    flex: 1,
                    minWidth: 0,
                  }}
                >
                  {errText()}
                </Text>
                <View
                  role="button"
                  testID="composer-attachment-error-dismiss"
                  onPress={() => attachmentError.set(null)}
                  hoverStyle={{ opacity: 0.8 }}
                  style={{ ...HOVER_TRANSITION, padding: 2, cursor: "pointer" }}
                >
                  <SolarIcon name="close" size={11} color={props.palette().redText} />
                </View>
              </View>
            )}
          </If>

          {/* Top-Left Attachment Chips Strip (Above Input — Hover Image for Thumbnail Preview!) */}
          <If when={pendingAttachments().length > 0 || pastingImageCount() > 0}>
            <View
              testID="composer-attachments-bar"
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 12,
                paddingTop: 9,
                paddingBottom: 2,
              }}
            >
              <Each of={pendingAttachments()} key={(a) => a.id}>
                {(attAccessor) => {
                  const att = () => attAccessor();
                  return (
                    <AttachmentChip
                      att={att}
                      store={store}
                      palette={props.palette}
                      removable
                      chipTestID={`composer-att-chip-${att().id}`}
                      removeTestID={`composer-att-remove-${att().id}`}
                      removeA11y={t(store.locale(), "composer.attachRemoveA11y")}
                      onPreview={() => void store.previewAttachment(att())}
                      onRemove={() => removeAttachment(att().id)}
                    />
                  );
                }}
              </Each>
              <If when={pastingImageCount() > 0}>
                <View
                  testID="composer-attaching-indicator"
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
                  <AnnaSpinner size={11} active={isChatVisible} />
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
                    {t(store.locale(), "composer.attachingImage")}
                  </Text>
                </View>
              </If>
            </View>
          </If>

          <View style={{ paddingHorizontal: 12, paddingTop: 10, paddingBottom: 6 }}>
            <Scroll
              ref={(el) => {
                composerScrollSync.attachScrollRef(el);
              }}
              testID="chat-composer-scroll"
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
                  composerInputRef = el;
                }}
                testID="chat-composer-input"
                multiline
                scrollbar={false}
                value={inputSync.nativeValueProp()}
                placeholder={composerPlaceholder()}
                pasteBehavior="report"
                submitBehavior="submit"
                onFocus={() => composerFocused.set(true)}
                onBlur={() => {
                  composerFocused.set(false);
                }}
                onSelectionChange={(e) => {
                  setComposerSelection(e.start, e.end);
                }}
                onCompositionChange={(e) => {
                  composerComposing.set(e.composing);
                }}
                onContentSizeChange={(e) => {
                  const sel = untracked(composerSelection);
                  const curText = untracked(draft);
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
                  inlinePopupDismissed.set(false);
                  const prevVal = untracked(draft);
                  const sel = untracked(composerSelection);
                  let nextVal = e.value;
                  let autoReplaced = false;
                  let nextCaret: number | null = null;
                  // Directly detect single `\n` insertion in `onChange` (reliable under nsh 0.9+
                  // native GPUI multiline Input where Shift+Enter does not rely on `onKeyDown` casing).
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
                        if (
                          isPurePrefixInsert &&
                          composerInputRef &&
                          typeof composerInputRef.insertText === "function"
                        ) {
                          const prefix = auto.value.slice(
                            beforeNewline.length,
                            auto.value.length - afterNewline.length,
                          );
                          inputSync.syncFromUserInput(e.value);
                          if (!DIRECT_TRIGGER_RE.test(auto.value)) directDismissed.set(false);
                          composerInputRef.insertText(prefix);
                          return;
                        }
                        nextVal = auto.value;
                        nextCaret = auto.selection;
                        autoReplaced = true;
                      }
                    }
                  }
                  // An Esc-dismissed `>` picker stays closed until the trigger itself is gone.
                  if (!DIRECT_TRIGGER_RE.test(nextVal)) directDismissed.set(false);
                  if (autoReplaced) {
                    inputSync.setProgrammatic(nextVal);
                  } else {
                    // Normal typing: update JS `draft` ONLY, never bouncing `value` back to native `<Input>`.
                    inputSync.syncFromUserInput(nextVal);
                  }
                  if (nextVal.length === 0) {
                    composerScrollSync.resetScroll();
                  }
                  if (nextCaret !== null) {
                    setComposerSelection(nextCaret, nextCaret);
                    const caret = nextCaret;
                    composerInputRef?.setSelection(caret, caret);
                    queueMicrotask(() => {
                      composerInputRef?.setSelection(caret, caret);
                    });
                  } else {
                    const inferredCaret = inferCaretAfterChange(prevVal, nextVal);
                    setComposerSelection(inferredCaret, inferredCaret);
                  }
                }}
                onPaste={(e) => {
                  lastPasteAt = Date.now();
                  handlePaste(e);
                }}
                onSubmit={handleSend}
                style={{
                  width: "100%",
                  fontFamily: FONT_SANS,
                  fontSize: fs(14),
                  lineHeight: lh(22),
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

          {/* Integrated Compact Action Bar (strictly single-line, branch name ellipsizes) */}
          <View
            testID="composer-action-bar"
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 10,
              paddingVertical: 7,
              borderTopWidth: 1,
              borderTopColor: props.palette().lineSubtle,
              gap: 8,
            }}
          >
            <View
              testID="composer-toolbar-left"
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                flexWrap: "nowrap",
                flex: 1,
                minWidth: 0,
                overflow: "hidden",
              }}
            >
              {/* Solar Paperclip Attach Button (Opens Native File / Screenshot Picker) */}
              <View
                role="button"
                testID="composer-attach-btn"
                accessibilityLabel={t(store.locale(), "composer.attachA11y")}
                tooltip={
                  <Tooltip
                    placement="top"
                    offset={6}
                    delay={260}
                    style={{
                      ...floatingSurfaceStyle(props.palette()),
                      borderRadius: props.palette().radius.sm,
                      paddingHorizontal: 8,
                      paddingVertical: 4,
                    }}
                  >
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textPrimary }}>
                      {t(store.locale(), "composer.attachA11y")}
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
                  borderWidth: 1,
                  borderColor:
                    pendingAttachments().length > 0
                      ? props.palette().lineDefault
                      : "transparent",
                  backgroundColor:
                    pendingAttachments().length > 0
                      ? props.palette().bgSurface
                      : "transparent",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                }}
              >
                <SolarIcon
                  name="paperclip"
                  size={14}
                  color={
                    pendingAttachments().length > 0
                      ? props.palette().textPrimary
                      : props.palette().textSecondary
                  }
                />
              </View>

              {/* Solar @ Projects Quick-Mention Trigger Button */}
              <View
                role="button"
                testID="composer-mention-btn"
                accessibilityLabel={t(store.locale(), "composer.mentionA11y")}
                tooltip={
                  <Tooltip
                    placement="top"
                    offset={6}
                    delay={260}
                    style={{
                      ...floatingSurfaceStyle(props.palette()),
                      borderRadius: props.palette().radius.sm,
                      paddingHorizontal: 8,
                      paddingVertical: 4,
                    }}
                  >
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textPrimary }}>
                      {t(store.locale(), "composer.mentionA11y")}
                    </Text>
                  </Tooltip>
                }
                onPress={triggerMentionPopover}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  width: 26,
                  height: 26,
                  flexShrink: 0,
                  borderRadius: props.palette().radius.sm,
                  borderWidth: 1,
                  borderColor:
                    inlineTrigger()?.kind === "mention"
                      ? props.palette().lineDefault
                      : "transparent",
                  backgroundColor:
                    inlineTrigger()?.kind === "mention" ? props.palette().bgActive : "transparent",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                }}
              >
                <SolarIcon
                  name="at-sign"
                  size={14}
                  color={
                    inlineTrigger()?.kind === "mention"
                      ? props.palette().textPrimary
                      : props.palette().textSecondary
                  }
                />
              </View>

              {/* Opt-in Live Plugin Context Trigger (docked & independent window plugins; never auto-pops) */}
              <If when={(props.sidechat?.availableAnchors().length ?? 0) > 0}>
                {() => {
                  const avail = () => props.sidechat?.availableAnchors() ?? [];
                  const active = () => props.sidechat?.activeAnchor() ?? null;
                  const isAttached = () => Boolean(active());
                  const triggerLabel = () => {
                    const list = avail();
                    const cur = active();
                    if (list.length > 1) {
                      return t(store.locale(), "sidechat.triggerPickA11y", { count: list.length });
                    }
                    const target = cur ?? list[0];
                    if (!target) return t(store.locale(), "sidechat.pickerTitle");
                    return t(
                      store.locale(),
                      cur ? "sidechat.triggerAttachedA11y" : "sidechat.triggerAttachA11y",
                      { name: target.name },
                    );
                  };
                  return (
                    <View
                      ref={(el) => pluginContextTriggerRef.set(el)}
                      role="button"
                      testID="composer-sidechat-trigger-btn"
                      accessibilityLabel={triggerLabel()}
                      accessibilityState={{
                        selected: isAttached(),
                        expanded: pickerOpen() === "pluginContext",
                      }}
                      tooltip={
                        <Tooltip
                          placement="top"
                          offset={6}
                          delay={260}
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
                              fontSize: fs(12),
                              color: props.palette().textPrimary,
                            }}
                          >
                            {triggerLabel()}
                          </Text>
                        </Tooltip>
                      }
                      onPress={() => {
                        const list = untracked(avail);
                        if (list.length > 1) {
                          pickerOpen.update((cur) =>
                            cur === "pluginContext" ? "none" : "pluginContext",
                          );
                          return;
                        }
                        props.sidechat?.togglePluginAttachment();
                      }}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={{
                        ...HOVER_TRANSITION,
                        width: 26,
                        height: 26,
                        flexShrink: 0,
                        borderRadius: props.palette().radius.sm,
                        borderWidth: 1,
                        borderColor:
                          pickerOpen() === "pluginContext" || isAttached()
                            ? props.palette().lineStrong
                            : "transparent",
                        backgroundColor:
                          pickerOpen() === "pluginContext" || isAttached()
                            ? props.palette().bgActive
                            : "transparent",
                        alignItems: "center",
                        justifyContent: "center",
                        cursor: "pointer",
                      }}
                    >
                      <SolarIcon
                        name="widget"
                        size={14}
                        color={
                          pickerOpen() === "pluginContext" || isAttached()
                            ? props.palette().textPrimary
                            : props.palette().textSecondary
                        }
                      />
                    </View>
                  );
                }}
              </If>

              <View
                style={{
                  width: 1,
                  height: 14,
                  backgroundColor: props.palette().lineSubtle,
                  marginHorizontal: 1,
                  flexShrink: 0,
                }}
              />

              {/* Model Picker Trigger (with Original-Color Provider Logo & Anchor Ref) */}
              <View
                ref={(el) => modelTriggerRef.set(el)}
                role="button"
                testID="composer-model-picker-btn"
                accessibilityState={{ disabled: isSessionRunning() }}
                onPress={() => {
                  if (isSessionRunning()) {
                    void store.switchSessionCli(currentModel());
                    return;
                  }
                  pickerOpen.update((cur) => (cur === "model" ? "none" : "model"));
                }}
                hoverStyle={isSessionRunning() ? undefined : { backgroundColor: props.palette().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  flexShrink: 0,
                  height: 26,
                  paddingHorizontal: 7,
                  borderRadius: props.palette().radius.sm,
                  backgroundColor:
                    pickerOpen() === "model" ? props.palette().bgActive : "transparent",
                  opacity: isSessionRunning() ? 0.55 : 1,
                  cursor: isSessionRunning() ? "default" : "pointer",
                }}
              >
                <ProviderLogo id={currentModel().cli} size={14} />
                <Text
                  testID="composer-model-picker-name"
                  style={{ fontFamily: FONT_MONO, fontSize: fs(12), fontWeight: "600", color: props.palette().textPrimary, numberOfLines: 1 }}
                >
                  {store.providerById(currentModel().cli)?.models.find((m) => m.id === currentModel().modelId)?.label ??
                    currentModel().modelId}
                </Text>
                <Text
                  testID="composer-model-picker-meta"
                  style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textMuted, numberOfLines: 1 }}
                >
                  {[
                    formatThinkingUpper(currentModel().thinking),
                    formatContextUpper(currentModel().context),
                    currentModel().fast ? "FAST" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                </Text>
                <View style={{ display: isSessionRunning() ? "none" : "flex" }}>
                  <SolarIcon name="chevron-down" size={12} color={props.palette().textMuted} />
                </View>
                <Text
                  testID="composer-model-picker-locked-tag"
                  style={{
                    display: isSessionRunning() ? "flex" : "none",
                    fontFamily: FONT_SANS,
                    fontSize: fs(10),
                    color: props.palette().amberText,
                  }}
                >
                  {t(store.locale(), "cliSwitch.runningLockTag")}
                </Text>
              </View>

              {/* Dynamic CLI Work Mode Switcher (strictly hidden for CLIs without native modes) */}
              <If when={store.activeSessionWorkModes().length > 0}>
                {() => {
                  const activeModeOpt = () => {
                    const list = store.activeSessionWorkModes();
                    const curId = store.activeSessionWorkMode();
                    return list.find((m) => m.id === curId) ?? list[0]!;
                  };
                  const activeModeLabel = () => {
                    const opt = activeModeOpt();
                    return store.locale() === "zh" ? (opt.labelZh ?? opt.label) : opt.label;
                  };
                  const isNonDefaultMode = () => {
                    const list = store.activeSessionWorkModes();
                    const curId = store.activeSessionWorkMode();
                    return Boolean(curId && list.length > 0 && curId !== list[0]!.id);
                  };
                  return (
                    <View
                      ref={(el) => modeTriggerRef.set(el)}
                      role="button"
                      testID="composer-mode-picker-btn"
                      accessibilityLabel={t(store.locale(), "composer.modePickerA11y")}
                      accessibilityState={{ disabled: isSessionRunning() }}
                      tooltip={
                        <Tooltip
                          placement="top"
                          offset={6}
                          delay={260}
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
                              fontSize: fs(12),
                              color: props.palette().textPrimary,
                            }}
                          >
                            {t(store.locale(), "composer.modePickerTooltip", { mode: activeModeLabel() })}
                          </Text>
                        </Tooltip>
                      }
                      onPress={() => {
                        if (isSessionRunning()) {
                          void store.switchSessionCli(currentModel());
                          return;
                        }
                        pickerOpen.update((cur) => (cur === "mode" ? "none" : "mode"));
                      }}
                      hoverStyle={isSessionRunning() ? undefined : { backgroundColor: props.palette().bgHover }}
                      style={{
                        ...HOVER_TRANSITION,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                        flexShrink: 0,
                        height: 26,
                        paddingHorizontal: 7,
                        borderRadius: props.palette().radius.sm,
                        borderWidth: 1,
                        borderColor:
                          pickerOpen() === "mode"
                            ? props.palette().lineStrong
                            : isNonDefaultMode()
                              ? props.palette().lineDefault
                              : "transparent",
                        backgroundColor:
                          pickerOpen() === "mode"
                            ? props.palette().bgActive
                            : isNonDefaultMode()
                              ? props.palette().bgSurface
                              : "transparent",
                        opacity: isSessionRunning() ? 0.55 : 1,
                        cursor: isSessionRunning() ? "default" : "pointer",
                      }}
                    >
                      <SolarIcon
                        name="tuning"
                        size={12}
                        color={
                          pickerOpen() === "mode" || isNonDefaultMode()
                            ? props.palette().textPrimary
                            : props.palette().textMuted
                        }
                      />
                      <Text
                        testID="composer-mode-picker-label"
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(11.5),
                          fontWeight: pickerOpen() === "mode" || isNonDefaultMode() ? "600" : "500",
                          color:
                            pickerOpen() === "mode" || isNonDefaultMode()
                              ? props.palette().textPrimary
                              : props.palette().textSecondary,
                          numberOfLines: 1,
                        }}
                      >
                        {activeModeLabel()}
                      </Text>
                      <View style={{ display: isSessionRunning() ? "none" : "flex" }}>
                        <SolarIcon name="chevron-down" size={11} color={props.palette().textMuted} />
                      </View>
                    </View>
                  );
                }}
              </If>

              {/* Official CLI Context Window Usage Percentage (hidden smoothly when unreported) */}
              <If when={Boolean(composerContextUsage())}>
                <View
                  testID="composer-context-usage"
                  accessibilityLabel={composerContextUsage()?.tooltip ?? ""}
                  tooltip={
                    <Tooltip
                      placement="top"
                      offset={6}
                      delay={200}
                      style={{
                        ...floatingSurfaceStyle(props.palette()),
                        borderRadius: props.palette().radius.sm,
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(11),
                          color: props.palette().textPrimary,
                        }}
                      >
                        {composerContextUsage()?.tooltip ?? ""}
                      </Text>
                    </Tooltip>
                  }
                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    paddingHorizontal: 4,
                    paddingVertical: 2,
                    borderRadius: props.palette().radius.sm,
                    borderWidth: 0,
                    backgroundColor: "transparent",
                    flexShrink: 0,
                  }}
                >
                  <Text
                    testID="composer-context-usage-text"
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(12),
                      fontWeight: (composerContextUsage()?.usedPct ?? 0) >= 80 ? "600" : "400",
                      fontVariant: ["tabular-nums"],
                      numberOfLines: 1,
                      color:
                        (composerContextUsage()?.usedPct ?? 0) >= 90
                          ? props.palette().redText
                          : (composerContextUsage()?.usedPct ?? 0) >= 80
                            ? props.palette().amberText
                            : props.palette().textMuted,
                    }}
                  >
                    {composerContextUsage()?.pctLabel ?? ""}
                  </Text>
                </View>
              </If>

              <Text
                testID="composer-branch-hint"
                style={{
                  display: branchHint() ? "flex" : "none",
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  color: props.palette().textFaint,
                  paddingHorizontal: 4,
                  numberOfLines: 1,
                  flex: 1,
                  minWidth: 0,
                }}
              >
                {branchHint()}
              </Text>
            </View>

            {/* Right: crisp square buttons. While a turn runs the ■ stop button stays, and a
                send button joins it as soon as there is input (that send is queued, never a stop).
                In Sub-Agent view, the send button becomes a split button `[↑ | ▾]` to switch
                between Project Bot routing (default) and Direct-to-Worker mode. */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
              <If when={store.isStreaming()}>
                <View
                  role="button"
                  testID="chat-stop-btn"
                  accessibilityLabel={t(store.locale(), "composer.stop")}
                  onPress={() => store.stopStreaming()}
                  hoverStyle={{ opacity: 0.9 }}
                  style={{
                    ...HOVER_TRANSITION,
                    width: 28,
                    height: 28,
                    borderRadius: props.palette().radius.pill,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: props.palette().red,
                    cursor: "pointer",
                  }}
                >
                  <SolarIcon name="stop" size={12} color={props.palette().accentFg} />
                </View>
              </If>
              <If when={!store.isStreaming() || hasComposerInput()}>
                <View
                  role="button"
                  testID={store.talkLevel() === "global" ? "chat-send-btn" : undefined}
                  accessibilityLabel={
                    store.isStreaming()
                      ? store.settings().defaultBusySendMode === "steer" &&
                        store.activeConversationSteerMode().mode === "interrupt_steer"
                        ? t(store.locale(), "composer.sendSteer")
                        : t(store.locale(), "composer.sendQueued")
                      : t(store.locale(), "composer.send")
                  }
                  onPress={handleSend}
                  hoverStyle={{ opacity: 0.9 }}
                  style={{
                    ...HOVER_TRANSITION,
                    display: store.talkLevel() === "agent" ? "none" : "flex",
                    width: 28,
                    height: 28,
                    borderRadius: props.palette().radius.pill,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: props.palette().accent,
                    cursor: "pointer",
                  }}
                >
                  <SolarIcon name="arrow-up" size={16} color={props.palette().accentFg} />
                </View>
                <View
                  ref={(el) => sendModeTriggerRef.set(el)}
                  testID="chat-send-split"
                  style={{
                    display: store.talkLevel() === "agent" ? "flex" : "none",
                    flexDirection: "row",
                    alignItems: "center",
                    height: 28,
                    borderRadius: props.palette().radius.pill,
                    overflow: "hidden",
                    backgroundColor: directToWorker()
                      ? props.palette().amber
                      : props.palette().accent,
                  }}
                >
                  <View
                    role="button"
                    testID={store.talkLevel() === "agent" ? "chat-send-btn" : undefined}
                    accessibilityLabel={
                      directToWorker()
                        ? t(store.locale(), "composer.sendToWorkerDirect", {
                            code: store.activeAgent().code,
                          })
                        : t(store.locale(), "composer.sendToCaptain")
                    }
                    tooltip={
                      <Tooltip
                        placement="top"
                        offset={6}
                        delay={200}
                        style={{
                          ...floatingSurfaceStyle(props.palette()),
                          borderRadius: props.palette().radius.sm,
                          paddingHorizontal: 8,
                          paddingVertical: 4,
                        }}
                      >
                        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textPrimary }}>
                          {directToWorker()
                            ? t(store.locale(), "composer.directWorkerTooltipOn", {
                                code: store.activeAgent().code,
                              })
                            : t(store.locale(), "composer.sendToCaptain")}
                        </Text>
                      </Tooltip>
                    }
                    onPress={handleSend}
                    hoverStyle={{ opacity: 0.88 }}
                    style={{
                      ...HOVER_TRANSITION,
                      height: 28,
                      paddingHorizontal: 8,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 4,
                      cursor: "pointer",
                    }}
                  >
                    <If when={directToWorker()}>
                      <Text
                        testID="chat-send-direct-tag"
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(11),
                          fontWeight: "700",
                          color: props.palette().amberFg,
                        }}
                      >
                        {t(store.locale(), "composer.directWorkerOn")}
                      </Text>
                    </If>
                    <SolarIcon
                      name="arrow-up"
                      size={15}
                      color={directToWorker() ? props.palette().amberFg : props.palette().accentFg}
                    />
                  </View>
                  <View
                    style={{
                      width: 1,
                      height: 16,
                      backgroundColor: directToWorker()
                        ? "rgba(0, 0, 0, 0.22)"
                        : "rgba(255, 255, 255, 0.24)",
                    }}
                  />
                  <View
                    role="button"
                    testID="chat-send-mode-btn"
                    accessibilityLabel={t(store.locale(), "composer.sendModeMenuA11y")}
                    accessibilityState={{ expanded: pickerOpen() === "sendMode", selected: directToWorker() }}
                    onPress={() =>
                      pickerOpen.update((cur) => (cur === "sendMode" ? "none" : "sendMode"))
                    }
                    hoverStyle={{ opacity: 0.85 }}
                    style={{
                      ...HOVER_TRANSITION,
                      width: 20,
                      height: 28,
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                    }}
                  >
                    <SolarIcon
                      name="chevron-down"
                      size={12}
                      color={directToWorker() ? props.palette().amberFg : props.palette().accentFg}
                    />
                  </View>
                </View>
              </If>
            </View>
          </View>
        </View>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Message tick rail + 「回到底部」
// ---------------------------------------------------------------------------

interface MinimapEntry {
  id: string;
  isUser: boolean;
  sender: string;
  snippet: string;
}

/** One tick: a message, or (compressed) a run of consecutive messages, keyed by the first one. */
export interface MinimapTick {
  key: string;
  ids: string[];
  isUser: boolean;
  sender: string;
  snippet: string;
}

export interface ChatMinimapSource {
  ticks: () => MinimapTick[];
  pitch: () => number;
  activeIds: () => Set<string>;
  onJump: (id: string) => void;
}

export interface ChatMinimapHost {
  /** Locked integer pixel height available to the tick rail below the 5 vertical mode buttons. */
  railHeight: () => number;
  /** Register / unregister a talkLevel's minimap source. */
  register: (level: TalkLevel, source: ChatMinimapSource | null) => void;
}

/** Rail width / inset above and below the ticks (4px grid aligned). */
const MINIMAP_WIDTH = 32;
const MINIMAP_INSET = 12;
const MINIMAP_INLINE_INSET = 4;
/** Distance between two ticks: at most 12px (few messages cluster around the middle), at least
 *  4px (one 1px line + 3px air). Past `span / 4` messages, consecutive ones share a tick. */
const MINIMAP_MAX_PITCH = 12;
const MINIMAP_MIN_PITCH = 4;
const SNIPPET_CHARS = 40;

function messageSnippet(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > SNIPPET_CHARS ? `${flat.slice(0, SNIPPET_CHARS)}…` : flat;
}

/** Cap rendered minimap ticks to bound layout work on long threads. */
const MAX_MINIMAP_TICKS = 24;

/** Groups the entries so every tick gets at least `MINIMAP_MIN_PITCH` of the rail's `span`. */
function bucketMinimapEntries(entries: MinimapEntry[], span: number): MinimapTick[] {
  if (entries.length === 0) return [];
  const rawCapacity = span > 0 ? Math.max(1, Math.floor(span / MINIMAP_MIN_PITCH)) : entries.length;
  const capacity = Math.min(MAX_MINIMAP_TICKS, rawCapacity);
  const perTick = Math.max(1, Math.ceil(entries.length / capacity));
  const out: MinimapTick[] = [];
  for (let i = 0; i < entries.length; i += perTick) {
    const group = entries.slice(i, i + perTick);
    const first = group[0]!;
    out.push({
      key: first.id,
      ids: group.map((e) => e.id),
      isUser: group.some((e) => e.isUser),
      sender: first.sender,
      snippet: first.snippet,
    });
  }
  return out;
}

function minimapPitch(count: number, span: number): number {
  if (count <= 0 || span <= 0) return MINIMAP_MAX_PITCH;
  return Math.max(MINIMAP_MIN_PITCH, Math.min(MINIMAP_MAX_PITCH, span / count));
}

const MINIMAP_SLOT_INDICES: readonly number[] = Array.from(
  { length: MAX_MINIMAP_TICKS },
  (_, i) => i,
);

export function MessageTickRail(props: {
  ticks: () => MinimapTick[];
  pitch: () => number;
  activeIds: () => Set<string>;
  railHeight: () => number;
  palette: () => NordPalette;
  locale: () => Locale;
  onLayoutHeight?: (h: number) => void;
  onJump: (id: string) => void;
  /** When true, flows directly inside CenterStage's vertical rail below the 5 mode buttons. */
  inline?: boolean;
  railWidth?: number;
  /** Horizontal rail edge (`"right"` default | `"left"`): mirrors standalone anchor edge & hover tooltip direction while keeping ticks strictly centered on the rail axis. */
  position?: () => ChatRailPosition;
}) {
  const lockedHeight = () => Math.max(1, Math.round(props.railHeight()));
  const width = props.railWidth ?? MINIMAP_WIDTH;
  const verticalInset = props.inline ? MINIMAP_INLINE_INSET : MINIMAP_INSET;
  const isLeft = () => (props.position?.() ?? "right") === "left";

  // R-3: Fixed 24-slot index pool + single shared hover Overlay tooltip.
  // Memoize pitch & per-slot derived state so hot session switches emit ~0 ops on unchanged slots.
  const stablePitch = computed(() => props.pitch());
  const hoveredIndex = signal<number | null>(null);
  const hoveredAnchor = signal<ViewRef | null>(null);
  const slotRefs: Array<ViewRef | null> = new Array(MAX_MINIMAP_TICKS).fill(null);
  const hoveredTick = computed<MinimapTick | null>(() => {
    const idx = hoveredIndex();
    if (idx === null) return null;
    return props.ticks()[idx] ?? null;
  });

  return (
    <View
      testID="chat-minimap"
      accessibilityLabel={t(props.locale(), "chat.minimapA11y")}
      onLayout={props.onLayoutHeight ? (e) => props.onLayoutHeight!(e.bounds.size.height) : undefined}
      style={
        props.inline
          ? {
              width,
              height: lockedHeight(),
              paddingVertical: verticalInset,
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "flex-start",
              flexShrink: 0,
            }
          : {
              position: "absolute",
              ...(isLeft() ? { left: 0 } : { right: 0 }),
              top: 0,
              height: lockedHeight(),
              width,
              paddingVertical: verticalInset,
              alignItems: "center",
              justifyContent: "center",
              pointerEvents: "box-none",
            }
      }
    >
      <Each of={MINIMAP_SLOT_INDICES} key={(i) => i}>
        {(idxAccessor) => {
          const idx = idxAccessor();
          const tickKey = computed(() => props.ticks()[idx]?.key ?? null);
          const present = computed(() => tickKey() !== null);
          const isUser = computed(() => Boolean(props.ticks()[idx]?.isUser));
          const active = computed(() => {
            const tk = props.ticks()[idx];
            if (!tk) return false;
            const ids = props.activeIds();
            return tk.ids.some((id) => ids.has(id));
          });
          return (
            <View
              ref={(el) => {
                slotRefs[idx] = el;
              }}
              role={present() ? "button" : undefined}
              testID={tickKey() ? `chat-minimap-tick-${tickKey()}` : `chat-minimap-tick-slot-${idx}`}
              accessibilityLabel={`Message tick ${idx + 1}`}
              accessibilityState={{ selected: active() }}
              onPress={() => {
                const tk = untracked(() => props.ticks()[idx]);
                if (tk) props.onJump(tk.key);
              }}
              onMouseEnter={() => {
                if (!untracked(present)) return;
                hoveredIndex.set(idx);
                hoveredAnchor.set(slotRefs[idx] ?? null);
              }}
              onMouseLeave={() => {
                if (untracked(hoveredIndex) === idx) {
                  hoveredIndex.set(null);
                  hoveredAnchor.set(null);
                }
              }}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                display: present() ? "flex" : "none",
                width,
                height: stablePitch(),
                alignItems: "center",
                justifyContent: "center",
                borderRadius: props.palette().radius.sm,
                cursor: "pointer",
              }}
            >
              <View
                testID={tickKey() ? `chat-minimap-tick-line-${tickKey()}` : `chat-minimap-tick-line-slot-${idx}`}
                style={{
                  height: 1,
                  width: active() ? 14 : isUser() ? 10 : 6,
                  backgroundColor: active()
                    ? props.palette().textPrimary
                    : isUser()
                      ? props.palette().textMuted
                      : props.palette().textFaint,
                }}
              />
            </View>
          );
        }}
      </Each>
      <If when={hoveredTick()}>
        {(tk) => {
          const more = () => tk().ids.length - 1;
          return (
            <Overlay anchor={hoveredAnchor()} placement={isLeft() ? "right" : "left"} align="center" offset={8}>
              <View
                testID={`chat-minimap-tooltip-${tk().key}`}
                style={{
                  ...floatingSurfaceStyle(props.palette()),
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  gap: 2,
                  maxWidth: 320,
                  pointerEvents: "none",
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(11),
                    fontWeight: "700",
                    color: props.palette().textPrimary,
                  }}
                >
                  {tk().sender}
                </Text>
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(11),
                    color: props.palette().textSecondary,
                  }}
                >
                  {tk().snippet}
                </Text>
                <If when={more() > 0}>
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11),
                      color: props.palette().textMuted,
                    }}
                  >
                    {t(props.locale(), "chat.minimapMore", { count: more() })}
                  </Text>
                </If>
              </View>
            </Overlay>
          );
        }}
      </If>
    </View>
  );
}

function JumpToBottomButton(props: {
  testID?: string;
  palette: () => NordPalette;
  locale: () => Locale;
  onPress: () => void;
}) {
  const hovered = signal(false);
  return (
    <View
      role="button"
      testID={props.testID ?? "chat-scroll-bottom-btn"}
      accessibilityLabel={t(props.locale(), "chat.scrollToBottom")}
      tooltip={
        <Tooltip
          placement="top"
          offset={6}
          delay={260}
          style={{
            ...floatingSurfaceStyle(props.palette()),
            paddingHorizontal: 8,
            paddingVertical: 4,
          }}
        >
          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textPrimary }}>
            {t(props.locale(), "chat.scrollToBottom")}
          </Text>
        </Tooltip>
      }
      onPress={props.onPress}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      hoverStyle={{ backgroundColor: props.palette().bgHover }}
      style={{
        ...HOVER_TRANSITION,
        width: 28,
        height: 28,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: props.palette().bgSurface,
        borderWidth: 1,
        borderColor: props.palette().lineStrong,
        borderRadius: props.palette().radius.md,
        cursor: "pointer",
      }}
    >
      <SolarIcon
        name="chevron-down"
        size={14}
        color={hovered() ? props.palette().textPrimary : props.palette().textSecondary}
      />
    </View>
  );
}

function isImageAttachment(att: ChatAttachment): boolean {
  return att.kind === "image" || isImageFilePath(att.path ?? att.name);
}

/**
 * Resilient image loader hook for attachment thumbnails and screenshot bubbles:
 * tries `resolveAttachmentImageSrc(att)` first (disk `file:///` → `dataUrl` → safe `previewUrl`),
 * then walks through fallbacks (`dataUrl`, non-blob `previewUrl`, daemon/fs `readLocalImagePreview`)
 * on `<Image onError>` so screenshots never vanish across restarts or daemon port/token changes.
 */
function useResilientAttachmentSrc(
  att: () => ChatAttachment,
  store?: AnnaStore,
) {
  const stage = signal(0);
  const asyncDataUrl = signal<string | null>(null);
  const exhausted = signal(false);

  effect(() => {
    const a = att();
    void a.id;
    void a.path;
    void a.dataUrl;
    void a.previewUrl;
    stage.set(0);
    asyncDataUrl.set(null);
    exhausted.set(false);
  });

  const candidates = computed<string[]>(() => {
    const a = att();
    if (!isImageAttachment(a)) return [];
    const list: string[] = [];
    const pushUnique = (raw: string | undefined) => {
      const val = (raw ?? "").trim();
      if (val && !list.includes(val)) list.push(val);
    };
    pushUnique(resolveAttachmentImageSrc(a));
    if (a.dataUrl) pushUnique(a.dataUrl);
    const safePreview = sanitizeAttachmentPreviewUrl(a.previewUrl);
    if (safePreview) pushUnique(resolveLocalImageSrc(safePreview));
    return list;
  });

  const src = () => {
    const asyncUrl = asyncDataUrl();
    if (asyncUrl) return asyncUrl;
    const list = candidates();
    const idx = stage();
    return idx < list.length ? list[idx]! : "";
  };

  const onError = () => {
    const a = att();
    const list = candidates();
    const nextIdx = stage() + 1;
    if (nextIdx < list.length) {
      stage.set(nextIdx);
      return;
    }
    if (!asyncDataUrl() && a.path?.trim() && store) {
      const targetPath = a.path.trim();
      void store
        .readLocalImagePreview(targetPath)
        .then((res) => {
          if (att().path?.trim() !== targetPath) return;
          if (res?.dataUrl) {
            asyncDataUrl.set(res.dataUrl);
            exhausted.set(false);
          } else {
            exhausted.set(true);
          }
        })
        .catch(() => {
          exhausted.set(true);
        });
      return;
    }
    exhausted.set(true);
  };

  return { src, exhausted, onError };
}

export function AttachmentChip(props: {
  att: () => ChatAttachment;
  store?: AnnaStore;
  palette: () => NordPalette;
  removable?: boolean;
  surface?: "composer" | "bubble";
  chipTestID: string;
  thumbTestID?: string;
  removeTestID?: string;
  removeA11y?: string;
  onPreview: () => void;
  onRemove?: () => void;
  onContextMenu?: (e: ContextMenuEvent) => void;
}) {
  const loader = useResilientAttachmentSrc(props.att, props.store);
  const thumbSrc = () => (loader.exhausted() ? "" : loader.src());
  const isImage = () => Boolean(thumbSrc());
  const sizeText = () => formatAttachmentSize(props.att().sizeBytes);
  const chipBg = () =>
    props.surface === "bubble" ? props.palette().bgBase : props.palette().bgSurface;

  const hoverThumbnail = () =>
    isImage() ? (
      <Tooltip
        placement="top"
        align="start"
        offset={8}
        delay={100}
        style={{
          ...floatingSurfaceStyle(props.palette()),
          padding: 6,
          gap: 5,
        }}
      >
        <View style={{ backgroundColor: "#20252E", padding: 4, alignItems: "center", justifyContent: "center" }}>
          <Image
            src={thumbSrc()}
            onError={loader.onError}
            style={{ width: 220, height: 140, objectFit: "contain" }}
          />
        </View>
        <Text
          style={{
            fontFamily: FONT_MONO,
            fontSize: fs(11),
            color: props.palette().textMuted,
            maxWidth: 220,
            numberOfLines: 1,
          }}
        >
          {props.att().name}
          {sizeText() ? ` · ${sizeText()}` : ""}
        </Text>
      </Tooltip>
    ) : undefined;

  const chipBody = () => (
    <>
      <If
        when={isImage()}
        else={
          <SolarIcon
            name={
              props.att().mimeType === FOLDER_MIME
                ? "folder"
                : attachmentIconName(props.att().kind)
            }
            size={12}
            color={props.palette().textSecondary}
          />
        }
      >
        <Image
          testID={props.thumbTestID}
          src={thumbSrc()}
          onError={loader.onError}
          style={{ width: 16, height: 16, objectFit: "cover", borderRadius: props.palette().radius.sm }}
        />
      </If>
      <Text
        style={{
          fontFamily: FONT_MONO,
          fontSize: fs(11),
          color: props.palette().textPrimary,
          maxWidth: 160,
          numberOfLines: 1,
        }}
      >
        {props.att().name}
      </Text>
      <If when={Boolean(sizeText())}>
        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textFaint }}>
          {sizeText()}
        </Text>
      </If>
    </>
  );

  if (!props.removable) {
    return (
      <View
        role="button"
        testID={props.chipTestID}
        tooltip={hoverThumbnail()}
        onPress={props.onPreview}
        onContextMenu={props.onContextMenu}
        hoverStyle={{
          backgroundColor: props.palette().bgHover,
          borderColor: props.palette().lineStrong,
        }}
        style={{
          ...HOVER_TRANSITION,
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          paddingHorizontal: 7,
          paddingVertical: 4,
          backgroundColor: chipBg(),
          borderWidth: 1,
          borderColor: props.palette().lineDefault,
          borderRadius: props.palette().radius.sm,
          overflow: "hidden",
          cursor: "pointer",
        }}
      >
        {chipBody()}
      </View>
    );
  }

  return (
    <View
      testID={props.chipTestID}
      tooltip={hoverThumbnail()}
      style={{
        flexDirection: "row",
        alignItems: "center",
        backgroundColor: chipBg(),
        borderWidth: 1,
        borderColor: props.palette().lineDefault,
        borderRadius: props.palette().radius.sm,
        overflow: "hidden",
      }}
    >
      <View
        role="button"
        onPress={props.onPreview}
        hoverStyle={{ backgroundColor: props.palette().bgHover }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          paddingHorizontal: 7,
          paddingVertical: 4,
          cursor: "pointer",
        }}
      >
        {chipBody()}
      </View>

      <If when={Boolean(props.onRemove)}>
        <View
          role="button"
          testID={props.removeTestID}
          accessibilityLabel={props.removeA11y}
          onPress={props.onRemove}
          hoverStyle={{ backgroundColor: props.palette().redTint }}
          style={{
            paddingHorizontal: 5,
            paddingVertical: 4,
            cursor: "pointer",
          }}
        >
          <SolarIcon name="close" size={10} color={props.palette().textSecondary} />
        </View>
      </If>
    </View>
  );
}

/**
 * Compact Composer-style pill for image attachments inside chat bubbles.
 * Displays a crisp 16x16 square thumbnail + filename + size meta (no bulky gray frame),
 * with hover thumbnail tooltip and click-to-open ImageLightbox full preview.
 */
function MessageScreenshotBubble(props: {
  att: () => ChatAttachment;
  store?: AnnaStore;
  palette: () => NordPalette;
  onPreview: () => void;
}) {
  const handleContextMenu = (e: ContextMenuEvent) => {
    const a = props.att();
    const loc = props.store?.locale() ?? "zh";
    const entries: ContextMenuEntry[] = [
      {
        testID: "ctx-img-preview",
        label: t(loc, "md.ctxPreviewImage"),
        icon: "image",
        onSelect: props.onPreview,
      },
      {
        testID: "ctx-img-send-to-chat",
        label: t(loc, "md.ctxSendImageToChat"),
        icon: "send",
        onSelect: () => {
          addImageToComposer({
            path: a.path,
            previewUrl: a.previewUrl,
            dataUrl: a.dataUrl,
            name: a.name,
            mimeType: a.mimeType,
            sizeBytes: a.sizeBytes,
          });
        },
      },
    ];
    if (a.path) {
      entries.push(
        { type: "separator", id: "sep-img-bubble-path" },
        {
          testID: "ctx-file-copy-path",
          label: t(loc, "md.ctxCopyPath"),
          icon: "file-text",
          onSelect: () => void Clipboard.writeText(a.path!),
        },
      );
    }
    openContextMenu(entries, { x: e.pagePosition.x, y: e.pagePosition.y });
  };

  return (
    <AttachmentChip
      att={props.att}
      store={props.store}
      palette={props.palette}
      surface="bubble"
      chipTestID={`msg-img-bubble-${props.att().id}`}
      thumbTestID={`msg-img-thumb-${props.att().id}`}
      onPreview={props.onPreview}
      onContextMenu={handleContextMenu}
    />
  );
}

function MessageAttachmentsRow(props: {
  attachments: () => ChatAttachment[];
  store?: AnnaStore;
  palette: () => NordPalette;
  onPreview: (att: ChatAttachment) => void;
}) {
  return (
    <View
      testID="msg-screenshot-bubbles"
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        gap: 6,
        marginTop: 6,
      }}
    >
      <Each of={props.attachments()} key={(a) => a.id}>
        {(attAccessor) => {
          const att = () => attAccessor();
          return (
            <If
              when={isImageAttachment(att())}
              else={
                <If
                  when={isAudioAttachment(att())}
                  else={
                    <AttachmentChip
                      att={att}
                      store={props.store}
                      palette={props.palette}
                      surface="bubble"
                      chipTestID={`msg-att-chip-${att().id}`}
                      onPreview={() => props.onPreview(att())}
                    />
                  }
                >
                  <InlineAudioCard
                    path={att().path}
                    previewUrl={att().previewUrl}
                    label={att().name}
                    mimeType={att().mimeType}
                    sizeBytes={att().sizeBytes}
                    idKey={att().id}
                    store={props.store}
                    palette={props.palette}
                    locale={() => props.store?.locale() ?? "zh"}
                  />
                </If>
              }
            >
              <MessageScreenshotBubble
                att={att}
                store={props.store}
                palette={props.palette}
                onPreview={() => props.onPreview(att())}
              />
            </If>
          );
        }}
      </Each>
    </View>
  );
}

export interface MessageHeaderFallback {
  cliId?: CliDriverId;
  modelId?: string;
  thinking?: ThinkingLevel;
  userName?: string;
}

export interface MessageHeaderDisplay {
  sender: string;
  cliId?: CliDriverId;
  metaText: string;
}

function formatThinkingDisplay(raw: string | null | undefined): string {
  return formatThinkingUpper(raw);
}

function detectCliIdFromText(raw: string): CliDriverId | undefined {
  const lower = raw.trim().toLowerCase();
  if (!lower) return undefined;
  if (lower.startsWith("claude")) return "claude";
  if (lower.startsWith("antigravity") || lower.startsWith("agy")) return "antigravity";
  if (lower.startsWith("codex")) return "codex";
  if (lower.startsWith("devin")) return "devin";
  if (lower.startsWith("gemini")) return "gemini";
  if (lower.startsWith("grok")) return "grok";
  if (lower.startsWith("kimi")) return "kimi";
  if (lower.startsWith("minimax") || lower.startsWith("mcode")) return "minimax";
  if (lower.startsWith("omp") || lower.startsWith("oh my pi") || lower.startsWith("oh-my-pi")) return "omp";
  if (lower.startsWith("opencode")) return "opencode";
  if (lower === "pi" || lower.startsWith("pi ")) return "pi";
  if (lower.startsWith("qwen")) return "qwen";
  return undefined;
}

function stripRedundantRoleSuffix(sender: string, kind: ChatMessage["kind"]): string {
  const trimmed = sender.trim();
  if (kind === "anna") {
    return trimmed
      .replace(/\s*[·•]\s*(全局主控|全局总控|Global Orchestrator|Global)$/i, "")
      .trim() || "ANNA";
  }
  if (kind === "captain") {
    return trimmed
      .replace(/\s*[·•]?\s*(项目主控|主控|Project Lead|Project Orchestrator)$/i, "")
      .trim() || trimmed;
  }
  return trimmed;
}

const NON_MODEL_SUBTAG_RE =
  /^(初次派单|续派指令|进度同步|会诊|跨项目|网络恢复|离线|RPC Error|CLI Error|targeted-stop|auto-wake|Git 初始化|行级 Diff)/i;

function detectCliIdFromModelId(modelId?: string): CliDriverId | undefined {
  const m = (modelId ?? "").trim().toLowerCase();
  if (!m) return undefined;
  if (m.startsWith("claude")) return "claude";
  if (
    m.startsWith("gemini-4") ||
    m.startsWith("gemini-3") ||
    m.startsWith("gemini-helium") ||
    m.startsWith("gemini-neon") ||
    m.startsWith("gemini-carbon") ||
    m.startsWith("gemini-hydrogen")
  ) {
    return "antigravity";
  }
  if (m.startsWith("gemini")) return "gemini";
  if (m.startsWith("grok")) return "grok";
  if (m.startsWith("swe-") || m.startsWith("devin")) return "devin";
  if (m.startsWith("qwen")) return "qwen";
  if (m.startsWith("kimi") || m.startsWith("moonshot")) return "kimi";
  if (m.startsWith("minimax") || m.startsWith("abab")) return "minimax";
  if (m.startsWith("gpt") || m.startsWith("o1") || m.startsWith("o3") || m.startsWith("o4") || m.includes("codex")) {
    return "codex";
  }
  return undefined;
}

/**
 * Formats a chat message header into `{ sender, cliId, metaText }` so agent replies render
 * cleanly as `Bot Name  [CLI Logo] model · Thinking  HH:MM`, eliminating redundant
 * "项目主控" / "全局主控" suffixes and text CLI names for both live and historical messages.
 *
 * Historical immutability: NEVER falls back to the bot's live mutable `modelConfig` (`modelId` /
 * `thinking`) so changing a bot's model or thinking effort never mutates past message headers.
 */
export function formatMessageHeaderDisplay(
  msg: Pick<ChatMessage, "kind" | "sender" | "subtag" | "cliId" | "modelId" | "thinking" | "forwardedFrom">,
  fallback: MessageHeaderFallback = {},
): MessageHeaderDisplay {
  if (msg.kind === "human") {
    const sender = resolveHumanSenderLabel(fallback.userName ?? "");
    const st = (msg.subtag ?? "").trim();
    return {
      sender,
      metaText: st && st !== sender ? st : "",
    };
  }

  const sender = stripRedundantRoleSuffix(msg.sender ?? "", msg.kind);
  const rawSubtag = (msg.subtag ?? "").trim();

  if (msg.kind === "system" || msg.kind === "decision") {
    const trimmed = sender.trim();
    if (!trimmed || /^system$/i.test(trimmed)) {
      return { sender: "SYSTEM", metaText: rawSubtag };
    }
    if (/^system\s*[·•]\s*/i.test(trimmed)) {
      return {
        sender: trimmed.replace(/^system(\s*[·•]\s*)/i, "SYSTEM · "),
        metaText: rawSubtag,
      };
    }
    // Legacy persisted decision/system messages created before the SYSTEM prefix fix
    // (e.g. `ANNA · 个人写作`) must never masquerade as ANNA's own replies.
    if (msg.kind === "decision") {
      const legacyAnnaMatch = /^ANNA\s*[·•]\s*(.+)$/i.exec(trimmed);
      if (legacyAnnaMatch) {
        return { sender: `SYSTEM · ${legacyAnnaMatch[1]!.trim()}`, metaText: rawSubtag };
      }
      if (/^ANNA$/i.test(trimmed)) {
        return { sender: "SYSTEM", metaText: rawSubtag };
      }
      return { sender: `SYSTEM · ${trimmed}`, metaText: rawSubtag };
    }
    return { sender: `SYSTEM · ${trimmed}`, metaText: rawSubtag };
  }

  // Forwarded messages render their own structured attribution bar inside ForwardedMessageCard;
  // never display the internal `forwarded_message` subtag as a model badge in the message header.
  if (rawSubtag.toLowerCase() === "forwarded_message") {
    return { sender, metaText: "" };
  }

  // Keep special lifecycle/dispatch action tags intact without attaching a model badge.
  if (rawSubtag && NON_MODEL_SUBTAG_RE.test(rawSubtag) && !msg.modelId) {
    return { sender, metaText: rawSubtag };
  }

  // 1. Structured frozen metadata (all newly emitted daemon + demo replies)
  if (msg.modelId) {
    const cliId =
      msg.cliId ?? detectCliIdFromText(rawSubtag) ?? detectCliIdFromModelId(msg.modelId);
    const think = formatThinkingDisplay(msg.thinking);
    const metaText = [msg.modelId.trim(), think].filter(Boolean).join(" ");
    return { sender, cliId, metaText };
  }

  // 2. Parse legacy subtags frozen at write time such as:
  //    - "Claude Code · claude-opus-4.6 (High · 1M)"
  //    - "Antigravity · gemini-4-neon (Med · 1M)"
  //    - "Arena #1 · claude-opus-4.6 (High)"
  //    - "gemini-4-neon · Medium"
  //    - "antigravity · 项目主控" / "claude · 全局总控"
  let detectedCli: CliDriverId | undefined = msg.cliId;
  const legacyParen =
    /^(?:([^·•(]+?)\s*[·•]\s*)?([^\s·•(]+)\s*\(([^)]+)\)$/.exec(rawSubtag);
  if (legacyParen) {
    const prefix = (legacyParen[1] ?? "").trim();
    const modelId = legacyParen[2]!.trim();
    const innerTokens = legacyParen[3]!
      .split(/\s*[·•,]\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!detectedCli && prefix) {
      detectedCli = detectCliIdFromText(prefix);
    }
    const think = innerTokens.map((tok) => formatThinkingDisplay(tok)).find(Boolean) ?? "";
    return {
      sender,
      cliId: detectedCli ?? detectCliIdFromModelId(modelId),
      metaText: [modelId, think].filter(Boolean).join(" "),
    };
  }

  const parts = rawSubtag
    .split(/\s*[·•]\s*/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (!detectedCli && parts.length > 0) {
    detectedCli = detectCliIdFromText(parts[0]!);
  }

  // Remove leading text CLI label & trailing redundant role/boilerplate tokens
  const cleanedParts = parts.filter((part, idx) => {
    if (idx === 0 && detectCliIdFromText(part)) return false;
    if (/^(项目主控|全局主控|全局总控|主控|Bypass|Project Lead)$/i.test(part)) return false;
    if (/^(?:[a-z]+\s+)?Arena #\d+$/i.test(part)) return false;
    return true;
  });

  if (cleanedParts.length > 0) {
    // Concise "model · Thinking" format — only what was recorded on the message itself
    const maybeModel = cleanedParts[0]!;
    const maybeThink = cleanedParts[1] ? formatThinkingDisplay(cleanedParts[1]) : "";
    if (!maybeModel.startsWith("wt/") && !maybeModel.startsWith("ops/")) {
      return {
        sender,
        cliId: detectedCli ?? detectCliIdFromModelId(maybeModel),
        metaText: [maybeModel, maybeThink].filter(Boolean).join(" "),
      };
    }
  }

  // 3. Legacy message without frozen modelId/thinking: keep CLI icon if recorded on the message,
  //    but NEVER read the bot's live modelConfig so editing settings never mutates history.
  return { sender, cliId: detectedCli, metaText: "" };
}

function resolveMessageHeaderFallback(msg: ChatMessage, store: AnnaStore): MessageHeaderFallback {
  if (msg.kind === "human") {
    return { userName: store.settings().userName };
  }
  return {};
}

function MessageRow(props: {
  msg: () => ChatMessage;
  paneLevel: TalkLevel;
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  locale: () => Locale;
  showProcess: () => boolean;
  basePath: () => string | undefined;
  activeAccent: () => { color: string; tint: string };
  subAgentMeta: () => SubAgent | null;
  showSubAgentWaiting: () => boolean;
  onPreviewAttachment: (att: ChatAttachment) => void;
  conversationImages?: () => readonly ImageLightboxItem[];
  onQuote: (snippet: string, sender: string) => void;
  onBeforeExpandToggle?: () => void;
  sidechat?: SidechatController;
}) {
  const crossSession = computed(() => classifyCrossSessionMessage(props.msg(), props.locale()));
  const selectionTracker = createSelectionSnapshotTracker();
  const isHuman = computed(() => props.msg().kind === "human");
  const humanQuotes = computed(() =>
    isHuman() ? extractMessageQuotes(props.msg()) : { quotes: [], body: props.msg().text ?? "" },
  );
  const interruptedDisplay = computed(() => resolveInterruptedMessageDisplay(props.msg()));
  const effectiveBodyText = computed(() =>
    isHuman()
      ? interruptedDisplay().bodyText
      : stripSidechatActionBlocks(interruptedDisplay().bodyText),
  );
  const effectiveInterrupted = computed(() => interruptedDisplay().effectiveInterrupted);
  const writebackRecord = computed(() =>
    !isHuman() ? (props.sidechat?.getWritebackRecord(props.msg().id) ?? null) : null,
  );
  const header = computed(() =>
    formatMessageHeaderDisplay(props.msg(), resolveMessageHeaderFallback(props.msg(), props.store)),
  );
  const senderLabel = computed(() => header().sender);
  const processTrace = computed(() => (props.showProcess() ? (props.msg().trace ?? []) : []));

  const handleMessageContextMenu = (e: ContextMenuEvent) => {
    const loc = props.locale();
    const snippet = selectionTracker.snapshot() || normalizeSelectedSnippet(effectiveBodyText());
    openContextMenu(
      [
        {
          testID: "ctx-msg-copy",
          label: t(loc, "common.copy"),
          icon: "file-text",
          shortcut: platform.os === "macos" ? "⌘C" : "Ctrl+C",
          disabled: !snippet,
          onSelect: () => void Clipboard.writeText(snippet),
        },
        {
          testID: "ctx-msg-quote",
          label: t(loc, "chat.quoteToChat"),
          icon: "chat",
          disabled: !snippet,
          onSelect: () => props.onQuote(snippet, senderLabel()),
        },
      ],
      { x: e.pagePosition.x, y: e.pagePosition.y },
    );
  };

  const cliSwitchMeta = computed(() => props.msg().cliSwitchMeta ?? null);

  return (
    <If
      when={cliSwitchMeta()}
      else={
        <If
          when={crossSession()}
          else={
            <View
              onContextMenu={handleMessageContextMenu}
              style={{
                paddingHorizontal: 12,
                paddingVertical: 9,
                borderRadius: isHuman() ? props.palette().radius.md : 0,
                backgroundColor: isHuman() ? props.palette().bgSurface : "transparent",
              }}
            >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
        <If
          when={
            props.msg().kind === "anna" ||
            props.msg().v2Persona === "anna" ||
            (props.paneLevel === "global" && props.msg().kind === "captain")
          }
          else={
            <Text
              testID={`chat-msg-sender-${props.msg().id}`}
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(12),
                fontWeight: "700",
                color: isHuman()
                  ? props.palette().textSecondary
                  : props.msg().kind === "system" || props.msg().kind === "decision"
                    ? props.palette().greenText
                    : props.palette().textPrimary,
              }}
            >
              {senderLabel()}
            </Text>
          }
        >
          <Image
            testID={`chat-msg-sender-${props.msg().id}`}
            accessibilityLabel="ANNA"
            src={props.themeMode() === "dark" ? annaWordmarkDark : annaWordmarkLight}
            style={{ width: 48, height: 12, objectFit: "contain", flexShrink: 0 }}
          />
        </If>
        <If when={Boolean(header().cliId || header().metaText)}>
          <View
            testID={`chat-msg-meta-${props.msg().id}`}
            style={{ flexDirection: "row", alignItems: "center", gap: 4 }}
          >
            <If when={header().cliId}>
              {(cid) => <ProviderLogo id={cid()} size={12} />}
            </If>
            <If when={Boolean(header().metaText)}>
              <Text
                style={{
                  fontFamily:
                    isHuman() || props.msg().kind === "system" || props.msg().kind === "decision"
                      ? FONT_SANS
                      : FONT_MONO,
                  fontSize: fs(12),
                  color: props.palette().textMuted,
                }}
              >
                {header().metaText}
              </Text>
            </If>
          </View>
        </If>
        <Text
          testID={`chat-msg-time-${props.msg().id}`}
          style={{
            fontFamily: FONT_MONO,
            fontSize: fs(12),
            color: props.palette().textFaint,
          }}
        >
          {formatChatMessageTime(props.msg())}
        </Text>
      </View>

      {/* Process visibility on: collapsed one-line execution audit above the reply */}
      <If
        when={
          !isHuman() &&
          (processTrace().length > 0 ||
            Boolean(props.showProcess() && props.msg().traceSummary && props.msg().traceSummary!.steps > 0))
        }
      >
        <ProcessAuditRow
          messageId={props.msg().id}
          trace={processTrace}
          traceSummary={() => props.msg().traceSummary}
          onLoadTrace={
            props.msg().traceTurnId
              ? () => props.store.loadMessageTurnTrace(props.msg().traceTurnId!)
              : undefined
          }
          palette={props.palette}
          locale={props.locale}
        />
      </If>

      <If
        when={isHuman()}
        else={
          <If
            when={props.store.featureFlags().v2ForwardCard ? props.msg().forwardedFrom : undefined}
            else={
              <If when={effectiveBodyText().length > 0}>
                <View style={{ marginTop: 4 }}>
                  <MarkdownMessage
                    testID={`chat-msg-md-${props.msg().id}`}
                    markdown={effectiveBodyText}
                    store={props.store}
                    palette={props.palette}
                    themeMode={props.themeMode}
                    locale={props.locale}
                    basePath={props.basePath}
                    sourceProjectId={() => resolveMessageSourceMeta(props.store, props.msg(), props.paneLevel).sourceProjectId}
                    sourceAgentId={() => resolveMessageSourceMeta(props.store, props.msg(), props.paneLevel).sourceAgentId}
                    conversationImages={props.conversationImages}
                    onSelectionChange={(sel) => selectionTracker.update(sel)}
                    onQuoteText={(snippet) => props.onQuote(snippet, senderLabel())}
                  />
                </View>
              </If>
            }
          >
            {(fwdAcc) => (
              <ForwardedMessageCard
                msg={props.msg}
                forwardedFrom={fwdAcc}
                markdown={effectiveBodyText}
                senderLabel={senderLabel}
                store={props.store}
                palette={props.palette}
                themeMode={props.themeMode}
                locale={props.locale}
                basePath={props.basePath}
                sourceProjectId={() => resolveMessageSourceMeta(props.store, props.msg(), props.paneLevel).sourceProjectId}
                sourceAgentId={() => resolveMessageSourceMeta(props.store, props.msg(), props.paneLevel).sourceAgentId}
                conversationImages={props.conversationImages}
                onSelectionChange={(sel) => selectionTracker.update(sel)}
                onQuote={props.onQuote}
                onBeforeExpandToggle={props.onBeforeExpandToggle}
              />
            )}
          </If>
        }
      >
        <MessageQuotePillsRow
          messageId={props.msg().id}
          quotes={() => humanQuotes().quotes}
          store={props.store}
          palette={props.palette}
          themeMode={props.themeMode}
          locale={props.locale}
          basePath={props.basePath}
        />
        <If
          when={
            humanQuotes().body.trim().length > 0 &&
            !(
              (props.msg().attachments?.length ?? 0) > 0 &&
              isSyntheticAttachmentPlaceholder(humanQuotes().body)
            )
          }
        >
          <View style={{ marginTop: 4 }}>
            <MarkdownMessage
              testID={`chat-msg-human-tv-${props.msg().id}`}
              markdown={() => humanQuotes().body}
              surface="bubble"
              store={props.store}
              palette={props.palette}
              themeMode={props.themeMode}
              locale={props.locale}
              basePath={props.basePath}
              sourceProjectId={() => resolveMessageSourceMeta(props.store, props.msg(), props.paneLevel).sourceProjectId}
              sourceAgentId={() => resolveMessageSourceMeta(props.store, props.msg(), props.paneLevel).sourceAgentId}
              conversationImages={props.conversationImages}
              onSelectionChange={(sel) => selectionTracker.update(sel)}
              onQuoteText={(snippet) => props.onQuote(snippet, senderLabel())}
            />
          </View>
        </If>
      </If>

      {/* Lightweight single-line SideChat plugin writeback status beneath assistant reply */}
      <If when={writebackRecord()}>
        {(wbAcc) => {
          const status = () => wbAcc().status;
          const iconName = (): SolarIconName =>
            status() === "failed" || status() === "partial"
              ? "danger-triangle"
              : status() === "applied"
                ? "check-circle"
                : "widget";
          const iconColor = () =>
            status() === "applied"
              ? props.palette().greenText
              : status() === "partial"
                ? props.palette().amberText
                : status() === "failed"
                  ? props.palette().redText
                  : props.palette().textMuted;
          return (
            <View
              testID={`chat-msg-sidechat-status-${props.msg().id}`}
              style={{
                marginTop: 5,
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
              }}
            >
              <SolarIcon name={iconName()} size={11} color={iconColor()} />
              <Text
                testID={`chat-msg-sidechat-status-text-${props.msg().id}`}
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  color: props.palette().textMuted,
                  flexShrink: 1,
                }}
              >
                {props.sidechat?.formatWritebackStatus(wbAcc(), props.locale()) ?? ""}
              </Text>
            </View>
          );
        }}
      </If>

      {/* A reply cut short by a steer message / a user stop keeps its partial text, marked in plain text */}
      <If when={effectiveInterrupted() !== undefined}>
        <View testID={`msg-interrupted-${props.msg().id}`} style={{ marginTop: 4 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textMuted }}>
            {interruptedMarkerText(props.msg(), props.locale(), effectiveInterrupted())}
          </Text>
        </View>
      </If>

          <If when={props.msg().attachments && props.msg().attachments!.length > 0}>
            <MessageAttachmentsRow
              attachments={() => props.msg().attachments ?? []}
              store={props.store}
              palette={props.palette}
              onPreview={props.onPreviewAttachment}
            />
          </If>
        </View>
      }
    >
      {(infoAccessor) => (
        <CrossSessionMessageBubble
          msg={props.msg}
          paneLevel={props.paneLevel}
          info={infoAccessor}
          senderLabel={senderLabel}
          store={props.store}
          palette={props.palette}
          themeMode={props.themeMode}
          locale={props.locale}
          basePath={props.basePath}
          activeAccent={props.activeAccent}
          subAgentMeta={props.subAgentMeta}
          showSubAgentWaiting={props.showSubAgentWaiting}
          onPreviewAttachment={props.onPreviewAttachment}
          conversationImages={props.conversationImages}
          onQuote={props.onQuote}
          onBeforeExpandToggle={props.onBeforeExpandToggle}
        />
      )}
        </If>
      }
    >
      {(swAcc) => {
        const sw = () => swAcc();
        const fromName = () => CLI_DISPLAY_NAME[sw().fromCli] ?? sw().fromCli;
        const toName = () => CLI_DISPLAY_NAME[sw().toCli] ?? sw().toCli;
        const toDetail = () =>
          formatModelSelectionSummary({
            modelId: sw().toModelId,
            fallbackName: toName(),
            thinking: sw().toThinking,
            includeContext: false,
          });
        return (
          <View
            testID={`cli-switch-divider-${props.msg().id}`}
            style={{
              paddingVertical: 8,
              paddingHorizontal: 12,
              alignItems: "center",
              gap: 3,
            }}
          >
            <View
              style={{
                width: "100%",
                flexDirection: "row",
                alignItems: "center",
                gap: 10,
              }}
            >
              <View style={{ flex: 1, height: 1, backgroundColor: props.palette().lineSubtle }} />
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingHorizontal: 8,
                  paddingVertical: 2,
                  borderRadius: props.palette().radius.sm,
                  backgroundColor: props.palette().bgSurface,
                  borderWidth: 1,
                  borderColor: props.palette().lineSubtle,
                }}
              >
                <ProviderLogo id={sw().fromCli} size={11} />
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(11),
                    color: props.palette().textMuted,
                  }}
                >
                  {fromName()}
                </Text>
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(11),
                    color: props.palette().textFaint,
                  }}
                >
                  →
                </Text>
                <ProviderLogo id={sw().toCli} size={11} />
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(11),
                    fontWeight: "600",
                    color: props.palette().textPrimary,
                  }}
                >
                  {toDetail()}
                </Text>
              </View>
              <View style={{ flex: 1, height: 1, backgroundColor: props.palette().lineSubtle }} />
            </View>
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(10),
                color: props.palette().textFaint,
              }}
            >
              {t(props.locale(), "cliSwitch.dividerHint")} · {formatChatMessageTime(props.msg())}
            </Text>
          </View>
        );
      }}
    </If>
  );
}

/**
 * Unified collapsible bubble card for ALL cross-session / inter-agent messages
 * (`初次派单`, `续派指令`, `[ANNA SubAgent Auto-Wake]` handoff, `跨项目穿透派单`).
 * Collapsed by default with a crisp title + stripped preview; clicking smoothly reveals
 * full `MarkdownMessage` rendering inside `Collapsible reveal`.
 */
function CrossSessionMessageBubble(props: {
  msg: () => ChatMessage;
  paneLevel: TalkLevel;
  info: () => CrossSessionBubbleInfo;
  senderLabel: () => string;
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  locale: () => Locale;
  basePath: () => string | undefined;
  activeAccent: () => { color: string; tint: string };
  subAgentMeta: () => SubAgent | null;
  showSubAgentWaiting: () => boolean;
  onPreviewAttachment: (att: ChatAttachment) => void;
  conversationImages?: () => readonly ImageLightboxItem[];
  onQuote: (snippet: string, sender: string) => void;
  onBeforeExpandToggle?: () => void;
}) {
  const expanded = signal(false);
  const hasExpandedOnce = signal(false);
  const selectionTracker = createSelectionSnapshotTracker();
  const toggleExpanded = () => {
    props.onBeforeExpandToggle?.();
    expanded.update((v) => {
      const next = !v;
      if (next) hasExpandedOnce.set(true);
      return next;
    });
  };

  const isAutoWake = () => props.info().kind === "subagent_autowake";
  const isInitialDispatch = () => props.info().kind === "initial_dispatch";
  const agent = () => (isInitialDispatch() ? props.subAgentMeta() : null);
  const scopePaths = () =>
    (agent()?.allowedPaths ?? []).filter((p) => p && p !== "**");

  const badgeTone = (): StatusBadgeTone => {
    const k = props.info().kind;
    if (k === "subagent_autowake") return "success";
    if (k === "followup_dispatch") return "warn";
    return "neutral";
  };

  const handleContextMenu = (e: ContextMenuEvent) => {
    const loc = props.locale();
    const snippet = selectionTracker.snapshot() || normalizeSelectedSnippet(props.info().markdown);
    openContextMenu(
      [
        {
          testID: "ctx-msg-copy",
          label: t(loc, "common.copy"),
          icon: "file-text",
          shortcut: platform.os === "macos" ? "⌘C" : "Ctrl+C",
          disabled: !snippet,
          onSelect: () => void Clipboard.writeText(snippet),
        },
        {
          testID: "ctx-msg-quote",
          label: t(loc, "chat.quoteToChat"),
          icon: "chat",
          disabled: !snippet,
          onSelect: () => props.onQuote(snippet, props.senderLabel()),
        },
      ],
      { x: e.pagePosition.x, y: e.pagePosition.y },
    );
  };

  return (
    <If
      when={isAutoWake()}
      else={
    <View
      testID={`cross-session-bubble-${props.msg().id}`}
      onContextMenu={handleContextMenu}
      style={{
        backgroundColor: props.palette().bgElevated,
        borderWidth: 1,
        borderColor: props.palette().lineSubtle,
        borderRadius: props.palette().radius.md,
        overflow: "hidden",
      }}
    >
      {/* Clickable compact header + collapsed preview */}
      <View
        role="button"
        testID={`cross-session-toggle-${props.msg().id}`}
        accessibilityState={{ expanded: expanded() }}
        onPress={toggleExpanded}
        hoverStyle={{ backgroundColor: props.palette().bgHover }}
        style={{
          ...HOVER_TRANSITION,
          paddingHorizontal: 12,
          paddingVertical: 9,
          gap: 5,
          cursor: "pointer",
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 6,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap", flex: 1, minWidth: 0 }}>
            <If
              when={props.msg().kind === "anna"}
              else={
                <Text
                  testID={`chat-msg-sender-${props.msg().id}`}
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(12),
                    fontWeight: "700",
                    color:
                      props.msg().kind === "system" || props.msg().kind === "decision"
                        ? props.palette().greenText
                        : props.palette().textPrimary,
                  }}
                >
                  {props.senderLabel()}
                </Text>
              }
            >
              <Image
                testID={`chat-msg-sender-${props.msg().id}`}
                accessibilityLabel="ANNA"
                src={props.themeMode() === "dark" ? annaWordmarkDark : annaWordmarkLight}
                style={{ width: 48, height: 12, objectFit: "contain", flexShrink: 0 }}
              />
            </If>
            <View
              testID={`chat-msg-meta-${props.msg().id}`}
              style={statusBadgeBoxStyle(props.palette(), badgeTone(), { compact: true })}
            >
              <Text style={statusBadgeTextStyle(props.palette(), badgeTone(), { compact: true })}>
                {props.info().badge}
              </Text>
            </View>
            <If when={agent()}>
              {(ag) => (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11),
                      fontWeight: "600",
                      color: props.palette().textSecondary,
                    }}
                  >
                    {ag().code}
                  </Text>
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11),
                      color: props.palette().textFaint,
                    }}
                  >
                    {ag().branch}
                  </Text>
                </View>
              )}
            </If>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <If when={Boolean(formatChatMessageTime(props.msg()))}>
              <Text
                testID={`chat-msg-time-${props.msg().id}`}
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  color: props.palette().textFaint,
                }}
              >
                {formatChatMessageTime(props.msg())}
              </Text>
            </If>
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11),
                color: props.palette().textMuted,
              }}
            >
              {expanded()
                ? t(props.locale(), "subagent.briefCollapse")
                : t(props.locale(), "subagent.briefExpand")}
            </Text>
            <View style={{ ...CHEVRON_TRANSITION, rotate: expanded() ? "90deg" : "0deg" }}>
              <SolarIcon
                name="chevron-right"
                size={11}
                color={props.palette().textMuted}
              />
            </View>
          </View>
        </View>

        <Text
          testID={`cross-session-title-${props.msg().id}`}
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(13),
            fontWeight: "600",
            lineHeight: lh(19),
            color: props.palette().textPrimary,
            numberOfLines: 1,
          }}
        >
          {props.info().title}
        </Text>

        <If when={!expanded() && props.info().preview.length > 0}>
          <Text
            testID={`cross-session-preview-${props.msg().id}`}
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(12),
              lineHeight: lh(18),
              color: props.palette().textSecondary,
              numberOfLines: 2,
            }}
          >
            {props.info().preview}
          </Text>
        </If>
      </View>

      {/* Expandable full Markdown body (first-open measured GPUI spring reveal, 0 hidden nodes while collapsed) */}
      <LazyCollapsible
        open={expanded}
        reveal={() => !isAppMotionReduced()}
        content={() => (
          <View
            testID={`cross-session-body-${props.msg().id}`}
            style={{
              paddingHorizontal: 12,
              paddingTop: 8,
              paddingBottom: 10,
              borderTopWidth: 1,
              borderTopColor: props.palette().lineSubtle,
              backgroundColor: props.palette().bgSurface,
              gap: 8,
            }}
          >
              <MarkdownMessage
                testID={`chat-msg-md-${props.msg().id}`}
                markdown={() => props.info().markdown}
                store={props.store}
                palette={props.palette}
                themeMode={props.themeMode}
                locale={props.locale}
                basePath={props.basePath}
                sourceProjectId={() => resolveMessageSourceMeta(props.store, props.msg(), props.paneLevel).sourceProjectId}
                sourceAgentId={() => resolveMessageSourceMeta(props.store, props.msg(), props.paneLevel).sourceAgentId}
                conversationImages={props.conversationImages}
                onSelectionChange={(sel) => selectionTracker.update(sel)}
                onQuoteText={(snippet) => props.onQuote(snippet, props.senderLabel())}
              />

              <If when={scopePaths().length > 0}>
                <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 4 }}>
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11),
                      color: props.palette().textFaint,
                    }}
                  >
                    {t(props.locale(), "subagent.briefScope")}:
                  </Text>
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11),
                      color: props.palette().textMuted,
                      flexShrink: 1,
                    }}
                  >
                    {scopePaths().join(", ")}
                  </Text>
                </View>
              </If>

              <If when={props.msg().attachments && props.msg().attachments!.length > 0}>
                <MessageAttachmentsRow
                  attachments={() => props.msg().attachments ?? []}
                  store={props.store}
                  palette={props.palette}
                  onPreview={props.onPreviewAttachment}
                />
              </If>
            </View>
        )}
      />

      <If when={isInitialDispatch() && props.showSubAgentWaiting()}>
        <View
          testID="subagent-brief-waiting"
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 7,
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderTopWidth: 1,
            borderTopColor: props.palette().lineSubtle,
          }}
        >
          <AnnaSpinner size={11} />
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(12),
              color: props.palette().textSecondary,
            }}
          >
            {t(props.locale(), "subagent.waitingFirstOutput")}
          </Text>
        </View>
      </If>
    </View>
      }
    >
      <View
        testID={`cross-session-bubble-${props.msg().id}`}
        onContextMenu={handleContextMenu}
        style={{ overflow: "hidden" }}
      >
        <View
          role="button"
          testID={`cross-session-toggle-${props.msg().id}`}
          accessibilityState={{ expanded: expanded() }}
          onPress={toggleExpanded}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{
            ...HOVER_TRANSITION,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            height: 28,
            paddingHorizontal: 10,
            borderRadius: props.palette().radius.sm,
            backgroundColor: expanded() ? props.palette().bgSurface : "transparent",
            cursor: "pointer",
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(12),
                color: props.palette().textMuted,
                flexShrink: 0,
              }}
            >
              ↳
            </Text>
            <Text
              testID={`cross-session-title-${props.msg().id}`}
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(12),
                lineHeight: lh(16),
                color: props.palette().textSecondary,
                numberOfLines: 1,
                flexShrink: 1,
              }}
            >
              {stripMarkdownSyntaxForPreview(props.msg().autoWakeSummary?.trim() || "") ||
                formatAutoWakeCompactSummary(props.info().markdown, props.locale())}
            </Text>
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11),
                color: props.palette().textFaint,
                flexShrink: 0,
              }}
            >
              ·
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 0 }}>
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  color: props.palette().textMuted,
                  flexShrink: 0,
                }}
              >
                {expanded()
                  ? t(props.locale(), "chat.autoWakeCollapse")
                  : t(props.locale(), "chat.autoWakeExpand")}
              </Text>
              <View style={{ ...CHEVRON_TRANSITION, rotate: expanded() ? "180deg" : "0deg" }}>
                <SolarIcon name="chevron-down" size={12} color={props.palette().textMuted} />
              </View>
            </View>
          </View>
          <If when={Boolean(formatChatMessageTime(props.msg()))}>
            <Text
              testID={`chat-msg-time-${props.msg().id}`}
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(11),
                color: props.palette().textFaint,
                flexShrink: 0,
              }}
            >
              {formatChatMessageTime(props.msg())}
            </Text>
          </If>
        </View>

        <LazyCollapsible
          open={expanded}
          reveal={() => !isAppMotionReduced()}
          content={() => (
            <View
              testID={`cross-session-body-${props.msg().id}`}
              style={{
                marginTop: 4,
                paddingHorizontal: 12,
                paddingTop: 8,
                paddingBottom: 10,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                borderRadius: props.palette().radius.md,
                backgroundColor: props.palette().bgSurface,
                gap: 8,
              }}
            >
              <MarkdownMessage
                testID={`chat-msg-md-${props.msg().id}`}
                markdown={() => props.info().markdown}
                store={props.store}
                palette={props.palette}
                themeMode={props.themeMode}
                locale={props.locale}
                basePath={props.basePath}
                sourceProjectId={() => resolveMessageSourceMeta(props.store, props.msg(), props.paneLevel).sourceProjectId}
                sourceAgentId={() => resolveMessageSourceMeta(props.store, props.msg(), props.paneLevel).sourceAgentId}
                conversationImages={props.conversationImages}
                onSelectionChange={(sel) => selectionTracker.update(sel)}
                onQuoteText={(snippet) => props.onQuote(snippet, props.senderLabel())}
              />
            </View>
          )}
        />
      </View>
    </If>
  );
}

/** Compact duration for the user-stop marker: `45s`, `3m12s`, `1h02m` (mirrors the daemon's placeholder). */
function formatInterruptDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  if (m < 60) return `${m}m${String(total % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}m`;
}

function interruptedMarkerText(
  msg: ChatMessage,
  locale: Locale,
  effectiveInterrupted: ChatMessage["interrupted"] = msg.interrupted,
): string {
  if (effectiveInterrupted === "user") {
    return typeof msg.interruptedAfterMs === "number"
      ? t(locale, "chat.interruptedByUserAfter", { duration: formatInterruptDuration(msg.interruptedAfterMs) })
      : t(locale, "chat.interruptedByUser");
  }
  return t(locale, "chat.interruptedBySteer");
}

/** Formats an epoch timestamp as `HH:MM YYYY-MM-DD` (e.g. `22:56 2026-12-20`). */
export function formatDateTimeHHMM(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const yyyy = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${hh}:${mm} ${yyyy}-${mo}-${dd}`;
}

/**
 * Formats any chat message bubble timestamp with trailing `YYYY-MM-DD` date (`HH:MM YYYY-MM-DD`).
 * Uses `msg.createdAt` when available; otherwise preserves an existing date or appends today's date.
 */
export function formatChatMessageTime(
  msg: Pick<ChatMessage, "time" | "createdAt">,
  fallbackNowMs: number = Date.now(),
): string {
  if (typeof msg.createdAt === "number" && Number.isFinite(msg.createdAt) && msg.createdAt > 0) {
    return formatDateTimeHHMM(msg.createdAt);
  }
  const raw = (msg.time ?? "").trim();
  if (!raw) return "";
  if (/\b\d{4}-\d{2}-\d{2}\b/.test(raw)) return raw;
  const d = new Date(fallbackNowMs);
  const yyyy = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${raw} ${yyyy}-${mo}-${dd}`;
}

function formatReceiptTime(ts: number): string {
  return formatDateTimeHHMM(ts);
}

const QUEUE_DEDUP_TAIL_SCAN = 10;
const QUEUE_DEDUP_CLOCK_SKEW_MS = 1_500;
const QUEUE_DEDUP_OPT_HUMAN_WINDOW_MS = 10_000;

function normalizeQueueDedupText(text: string | undefined): string {
  return (text ?? "").trim();
}

function queueDedupAttachmentSig(attachments: readonly ChatAttachment[] | undefined): string {
  if (!attachments || attachments.length === 0) return "";
  return attachments
    .map((a) => `${a.kind}:${(a.name ?? "").trim()}:${a.sizeBytes ?? 0}`)
    .join("|");
}

/**
 * Filters out queue items that have already materialized as an optimistic or persisted human
 * message bubble near the tail of the active conversation, preventing simultaneous dual display
 * in both the chat stream and the bottom QueueStrip.
 *
 * Uses 1-to-1 matching so intentionally queuing two identical messages keeps the second
 * un-dequeued copy visible after the first one enters the chat stream.
 */
export function filterVisibleQueueItems(
  queueItems: readonly ChatQueueItem[],
  messages: readonly ChatMessage[],
): ChatQueueItem[] {
  if (queueItems.length === 0 || messages.length === 0) {
    return queueItems as ChatQueueItem[];
  }

  const tailStart = Math.max(0, messages.length - QUEUE_DEDUP_TAIL_SCAN);
  const tail = messages.slice(tailStart);

  let lastAssistantIdx = -1;
  for (let i = tail.length - 1; i >= 0; i--) {
    const kind = tail[i]!.kind;
    if (kind === "anna" || kind === "worker" || kind === "captain") {
      lastAssistantIdx = i;
      break;
    }
  }

  const consumedMsgIndices = new Set<number>();

  return queueItems.filter((q) => {
    const qText = normalizeQueueDedupText(q.text);
    const qAttSig = queueDedupAttachmentSig(q.attachments);
    const qCreatedAt = typeof q.createdAt === "number" ? q.createdAt : 0;

    for (let i = tail.length - 1; i >= 0; i--) {
      if (consumedMsgIndices.has(i)) continue;
      const m = tail[i]!;
      if (m.kind !== "human") continue;

      const idMatch =
        m.id === q.id ||
        (typeof m.correlationId === "string" && m.correlationId.length > 0 && m.correlationId === q.id);
      if (idMatch) {
        consumedMsgIndices.add(i);
        return false;
      }

      if (normalizeQueueDedupText(m.text) !== qText) continue;
      if (qAttSig && queueDedupAttachmentSig(m.attachments) !== qAttSig) continue;

      const isOptimisticHuman = m.id.startsWith("opt-human-");
      const mCreatedAt = typeof m.createdAt === "number" ? m.createdAt : null;

      if (isOptimisticHuman) {
        if (
          mCreatedAt === null ||
          qCreatedAt === 0 ||
          Math.abs(mCreatedAt - qCreatedAt) <= QUEUE_DEDUP_OPT_HUMAN_WINDOW_MS
        ) {
          consumedMsgIndices.add(i);
          return false;
        }
        continue;
      }

      if (mCreatedAt !== null && qCreatedAt > 0) {
        if (mCreatedAt >= qCreatedAt - QUEUE_DEDUP_CLOCK_SKEW_MS) {
          consumedMsgIndices.add(i);
          return false;
        }
      } else if (i > lastAssistantIdx) {
        consumedMsgIndices.add(i);
        return false;
      }
    }

    return true;
  });
}

/**
 * Compact strip directly above the Composer: 「排队中 (N)」 then the first queued messages, each with
 * restrained text actions (立即插话 → `chat.queue.promote`, 编辑 → load back to composer, × 取消 → `chat.queue.cancel`).
 * Stuck `steer` items surface a clickable「强制插话」retry after 8s and silently reconcile via `onRefreshQueues` at 12s.
 */
function QueueStrip(props: {
  items: () => ChatQueueItem[];
  palette: () => NordPalette;
  locale: () => Locale;
  steerMode?: () => ConversationSteerMode;
  notice?: () => QueueActionNotice | null;
  onDismissNotice?: () => void;
  onSteer: (queueId: string) => void;
  onEdit: (item: ChatQueueItem) => void;
  onCancel: (queueId: string) => void;
  onRefreshQueues?: () => void;
  steerRetryMs?: number;
  steerSyncMs?: number;
}) {
  const shown = () => props.items().slice(0, QUEUE_STRIP_ROWS);
  const more = () => Math.max(0, props.items().length - QUEUE_STRIP_ROWS);
  const effectiveSteerMode = (): ConversationSteerMode =>
    props.steerMode?.() ?? { mode: "interrupt_steer", reason: null };
  const activeNotice = () => props.notice?.() ?? null;
  const action = { ...HOVER_TRANSITION, paddingHorizontal: 6, paddingVertical: 2, cursor: "pointer" } as const;
  const retryThresholdMs = () => props.steerRetryMs ?? STEER_RETRY_HINT_MS;
  const syncThresholdMs = () => props.steerSyncMs ?? STEER_SYNC_FALLBACK_MS;

  const steeringSince = new Map<string, number>();
  const syncedFallbackIds = new Set<string>();
  const nowTick = signal(Date.now());

  const queueCounts = computed(() => {
    const list = props.items();
    const steerCount = list.filter((it) => it.mode === "steer").length;
    return { total: list.length, steerCount, queuedCount: list.length - steerCount };
  });
  const hasSteering = computed(() => queueCounts().steerCount > 0);
  const isMixedQueue = computed(() => queueCounts().steerCount > 0 && queueCounts().queuedCount > 0);

  // Track steering start timestamps per item & run 1s heartbeat only while at least one item is steering
  effect(() => {
    const list = props.items();
    const now = Date.now();
    const activeSteerIds = new Set<string>();
    for (const it of list) {
      if (it.mode === "steer") {
        activeSteerIds.add(it.id);
        if (!steeringSince.has(it.id)) {
          steeringSince.set(it.id, now);
        }
      }
    }
    for (const key of Array.from(steeringSince.keys())) {
      if (!activeSteerIds.has(key)) {
        steeringSince.delete(key);
        syncedFallbackIds.delete(key);
      }
    }
  });

  effect(() => {
    if (!hasSteering()) return;
    untracked(() => nowTick.set(Date.now()));
    const timer = setInterval(() => {
      const now = Date.now();
      nowTick.set(now);
      const syncMs = syncThresholdMs();
      for (const [id, startedAt] of steeringSince.entries()) {
        if (!syncedFallbackIds.has(id) && now - startedAt >= syncMs) {
          syncedFallbackIds.add(id);
          props.onRefreshQueues?.();
        }
      }
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  });

  const handleForceSteer = (queueId: string) => {
    steeringSince.set(queueId, Date.now());
    syncedFallbackIds.delete(queueId);
    nowTick.set(Date.now());
    props.onSteer(queueId);
  };

  return (
    <View
      testID="chat-queue-strip"
      style={{
        width: "100%",
        maxWidth: 800,
        backgroundColor: props.palette().bgSurface,
        borderWidth: 1,
        borderBottomWidth: 0,
        borderColor: props.palette().lineSubtle,
        borderTopLeftRadius: props.palette().radius.md,
        borderTopRightRadius: props.palette().radius.md,
        paddingHorizontal: 10,
        paddingVertical: 5,
        gap: 2,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <Text
          testID="chat-queue-title"
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(12),
            fontWeight: "700",
            color: hasSteering() ? props.palette().amberText : props.palette().textMuted,
          }}
        >
          {(() => {
            const { total, steerCount, queuedCount } = queueCounts();
            if (steerCount > 0 && queuedCount === 0) {
              return t(props.locale(), "queue.stripTitleSteering");
            }
            if (steerCount > 0 && queuedCount > 0) {
              return t(props.locale(), "queue.stripTitleMixed", { count: queuedCount });
            }
            return t(props.locale(), "queue.stripTitle", { count: total });
          })()}
        </Text>
        <If when={more() > 0}>
          <Text testID="chat-queue-more" style={{ fontFamily: FONT_MONO, fontSize: fs(12), color: props.palette().textFaint }}>
            {t(props.locale(), "queue.more", { count: more() })}
          </Text>
        </If>
      </View>
      <Each of={shown()} key={(it) => it.id}>
        {(itAccessor) => {
          const it = () => itAccessor();
          const steering = () => it().mode === "steer";
          const prioritized = () => !steering() && it().prioritized === true;
          const isPriorityNextOnly = () => effectiveSteerMode().mode === "priority_next";
          const steerStuck = () => {
            if (!steering()) return false;
            const startedAt = steeringSince.get(it().id);
            if (!startedAt) return false;
            return nowTick() - startedAt >= retryThresholdMs();
          };
          return (
            <View
              testID={`chat-queue-item-${it().id}`}
              style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 22 }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  color: props.palette().textBody,
                  numberOfLines: 1,
                  flex: 1,
                  minWidth: 0,
                }}
              >
                {messageSnippet(it().text) ||
                  (it().attachments && it().attachments!.length > 0
                    ? `[${it().attachments!.length} ${it().attachments![0]?.name ?? "attachment"}]`
                    : "")}
              </Text>
              <If
                when={!steering()}
                else={
                  <If when={isMixedQueue() || steerStuck()}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                      <If when={isMixedQueue()}>
                        <Text
                          testID={`chat-queue-steering-${it().id}`}
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(12),
                            fontWeight: "600",
                            color: props.palette().amberText,
                          }}
                        >
                          {t(props.locale(), "queue.steering")}
                        </Text>
                      </If>
                      <If when={steerStuck()}>
                        <View
                          role="button"
                          testID={`chat-queue-force-steer-${it().id}`}
                          accessibilityLabel={t(props.locale(), "queue.forceSteerA11y")}
                          onPress={() => handleForceSteer(it().id)}
                          hoverStyle={{ backgroundColor: props.palette().bgHover }}
                          style={{ ...action, borderRadius: props.palette().radius.sm }}
                        >
                          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().amberText }}>
                            {t(props.locale(), "queue.forceSteer")}
                          </Text>
                        </View>
                      </If>
                    </View>
                  </If>
                }
              >
                <If
                  when={!prioritized()}
                  else={
                    <View
                      testID={`chat-queue-prioritized-${it().id}`}
                      accessibilityLabel={t(props.locale(), "queue.prioritizedNextA11y")}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 3,
                        paddingHorizontal: 6,
                        paddingVertical: 1,
                        borderRadius: props.palette().radius.sm,
                        backgroundColor: props.palette().amberTint,
                      }}
                    >
                      <SolarIcon name="clock" size={10} color={props.palette().amberText} />
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(11),
                          fontWeight: "600",
                          color: props.palette().amberText,
                        }}
                      >
                        {t(props.locale(), "queue.prioritizedNext")}
                      </Text>
                    </View>
                  }
                >
                  <View
                    role="button"
                    testID={`chat-queue-steer-${it().id}`}
                    accessibilityLabel={
                      isPriorityNextOnly()
                        ? t(props.locale(), "queue.prioritizeNextA11y")
                        : t(props.locale(), "queue.steerA11y")
                    }
                    onPress={() => props.onSteer(it().id)}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={{ ...action, borderRadius: props.palette().radius.sm }}
                  >
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textSecondary }}>
                      {isPriorityNextOnly()
                        ? t(props.locale(), "queue.prioritizeNext")
                        : t(props.locale(), "queue.steer")}
                    </Text>
                  </View>
                </If>
              </If>
              <View
                role="button"
                testID={`chat-queue-edit-${it().id}`}
                accessibilityLabel={t(props.locale(), "queue.editA11y")}
                onPress={() => props.onEdit(it())}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{ ...action, borderRadius: props.palette().radius.sm }}
              >
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textSecondary }}>
                  {t(props.locale(), "queue.edit")}
                </Text>
              </View>
              <View
                role="button"
                testID={`chat-queue-cancel-${it().id}`}
                accessibilityLabel={t(props.locale(), "queue.cancelA11y")}
                onPress={() => props.onCancel(it().id)}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{ ...action, borderRadius: props.palette().radius.sm, flexDirection: "row", alignItems: "center", gap: 3 }}
              >
                <SolarIcon name="close" size={10} color={props.palette().textSecondary} />
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textSecondary }}>
                  {t(props.locale(), "queue.cancel")}
                </Text>
              </View>
            </View>
          );
        }}
      </Each>
      <If when={activeNotice()}>
        {(noticeAcc) => (
          <View
            testID="chat-queue-notice"
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 6,
              marginTop: 2,
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderRadius: props.palette().radius.sm,
              backgroundColor: props.palette().amberTint,
            }}
          >
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11),
                color: props.palette().amberText,
                flex: 1,
                minWidth: 0,
              }}
            >
              {noticeAcc().message}
            </Text>
            <View
              role="button"
              testID="chat-queue-notice-dismiss"
              accessibilityLabel={t(props.locale(), "common.close")}
              onPress={() => props.onDismissNotice?.()}
              hoverStyle={{ opacity: 0.75 }}
              style={{ padding: 2, cursor: "pointer", flexShrink: 0 }}
            >
              <SolarIcon name="close" size={10} color={props.palette().amberText} />
            </View>
          </View>
        )}
      </If>
    </View>
  );
}

function DecisionCardBlock(props: {
  card: () => DecisionCard;
  projectLabel: () => string;
  palette: () => NordPalette;
  locale: () => Locale;
  isActivePane?: () => boolean;
  onResolve: (optionId: string) => void;
  onOpenExternalUrl?: (url: string) => void;
}) {
  const isResolved = () => props.card().status === "resolved";
  const activeId = (id: string) => (props.isActivePane ? (props.isActivePane() ? id : undefined) : id);

  return (
    <View
      testID={activeId(`decision-card-${props.card().id}`)}
      style={{
        backgroundColor: isResolved() ? props.palette().bgResolved : props.palette().bgSurface,
        borderWidth: 1,
        borderColor: props.palette().lineSubtle,
        borderRadius: props.palette().radius.md,
        paddingHorizontal: 14,
        paddingVertical: 12,
        gap: 8,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1, minWidth: 0 }}>
          <View
            style={{
              width: 6,
              height: 6,
              backgroundColor: isResolved() ? props.palette().green : props.palette().amber,
            }}
          />
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(12),
              fontWeight: "600",
              color: props.palette().textMuted,
              numberOfLines: 1,
            }}
          >
            [{props.projectLabel()}] {props.card().kicker}
          </Text>
        </View>
        <Text
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(12),
            color: isResolved() ? props.palette().greenText : props.palette().amberText,
          }}
        >
          {isResolved()
            ? t(props.locale(), "decision.resolved", { time: props.card().resolvedAt ?? "" })
            : t(props.locale(), "decision.waiting")}
        </Text>
      </View>

      <Text
        style={{
          fontFamily: FONT_SANS,
          fontSize: fs(14),
          fontWeight: "600",
          color: props.palette().textPrimary,
        }}
      >
        {props.card().title}
      </Text>
      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(13), color: props.palette().textSecondary, lineHeight: lh(20) }}>
        {props.card().desc}
      </Text>

      <If when={Boolean(props.card().actionInstructions)}>
        <View
          style={{
            paddingHorizontal: 10,
            paddingVertical: 7,
            borderRadius: props.palette().radius.sm,
            backgroundColor: props.palette().bgHeader,
            gap: 3,
          }}
        >
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "700", color: props.palette().accent }}>
            {props.card().actionKind === "external_link" ? "外部确认指引" : "人工交接操作指引"}
          </Text>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textPrimary, lineHeight: lh(18) }}>
            {props.card().actionInstructions ?? ""}
          </Text>
        </View>
      </If>

      <If when={Boolean(props.card().externalUrl && /^https?:\/\//i.test(props.card().externalUrl!))}>
        <View
          role="button"
          onPress={() => {
            const url = props.card().externalUrl;
            if (url && /^https?:\/\//i.test(url)) {
              props.onOpenExternalUrl?.(url);
            }
          }}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: props.palette().radius.sm,
            borderWidth: 1,
            borderColor: props.palette().lineSubtle,
            backgroundColor: props.palette().bgHeader,
            cursor: "pointer",
          }}
        >
          <SolarIcon name="external-link" size={13} color={props.palette().accent} />
          <Text
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(12),
              color: props.palette().accent,
              numberOfLines: 1,
            }}
          >
            {props.card().externalUrl ?? ""}
          </Text>
        </View>
      </If>

      <If when={Boolean(props.card().riskPreview)}>
        <View
          style={{
            paddingHorizontal: 10,
            paddingVertical: 7,
            borderRadius: props.palette().radius.sm,
            borderWidth: 1,
            borderColor: props.palette().amber,
            backgroundColor: props.palette().bgHeader,
            gap: 3,
          }}
        >
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "700", color: props.palette().amberText }}>
            高危操作预览{props.card().riskPreview?.reversible === false ? "（不可逆）" : ""}
          </Text>
          <If when={Boolean(props.card().riskPreview?.blastRadius)}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textSecondary }}>
              影响范围：{props.card().riskPreview?.blastRadius ?? ""}
            </Text>
          </If>
          <If when={Boolean(props.card().riskPreview?.command)}>
            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textPrimary }}>
              {props.card().riskPreview?.command ?? ""}
            </Text>
          </If>
          <If when={Boolean(props.card().riskPreview?.riskReasons?.length)}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().amberText }}>
              风险提示：{(props.card().riskPreview?.riskReasons ?? []).join("；")}
            </Text>
          </If>
        </View>
      </If>

      <View style={{ gap: 5, marginTop: 2 }}>
        <Each of={props.card().options} key={(o) => o.id}>
          {(optAccessor) => {
            const opt = () => optAccessor();
            const isChosen = () => props.card().chosenId === opt().id;
            return (
              <View
                role="button"
                testID={activeId(`decision-opt-${props.card().id}-${opt().id}`)}
                disabled={isResolved()}
                onPress={() => props.onResolve(opt().id)}
                hoverStyle={
                  isResolved() ? undefined : { backgroundColor: props.palette().bgHover }
                }
                style={{
                  paddingHorizontal: 11,
                  paddingVertical: 8,
                  borderRadius: props.palette().radius.sm,
                  backgroundColor: isChosen()
                    ? props.palette().greenTint
                    : props.palette().bgHeader,
                  cursor: isResolved() ? "default" : "pointer",
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flex: 1, minWidth: 0 }}>
                    <If when={isChosen()}>
                      <SolarIcon name="check" size={14} color={props.palette().greenText} />
                    </If>
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(13),
                        fontWeight: "600",
                        // Dimmed via a solid palette tier (not `opacity`): translucent glyphs lose
                        // their antialiasing contrast and read as broken strokes.
                        color: isChosen()
                          ? props.palette().greenText
                          : isResolved()
                            ? props.palette().textFaint
                            : props.palette().textPrimary,
                      }}
                    >
                      {opt().label}
                    </Text>
                  </View>
                  <If when={opt().rec && !isResolved()}>
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(12),
                        color: props.palette().accentText,
                      }}
                    >
                      {t(props.locale(), "decision.recommended")}
                    </Text>
                  </If>
                </View>
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(12),
                    color: isResolved() && !isChosen() ? props.palette().textFaint : props.palette().textMuted,
                    marginTop: 2,
                  }}
                >
                  {opt().sub}
                </Text>
              </View>
            );
          }}
        </Each>
      </View>
    </View>
  );
}

function SubAgentTaskBriefCard(props: {
  agent: () => SubAgent;
  store: AnnaStore;
  accent: () => { color: string; tint: string };
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  locale: () => Locale;
  basePath: () => string | undefined;
  hasOutput: () => boolean;
  onBeforeExpandToggle?: () => void;
}) {
  const expanded = signal(false);
  const specText = () => (props.agent().taskSpecMd ?? "").trim();
  const showSpec = () => {
    const s = specText();
    return s.length > 0 && s !== props.agent().taskTitle.trim();
  };
  const specPreview = () => clipBubbleText(stripMarkdownSyntaxForPreview(specText()), 160);
  const scopePaths = () =>
    props.agent().allowedPaths.filter((p) => p && p !== "**");
  const isRunning = () =>
    props.agent().status === "running" || props.agent().status === "queued";

  return (
    <View
      testID="subagent-task-brief-card"
      style={{
        backgroundColor: props.palette().bgElevated,
        borderWidth: 1,
        borderColor: props.palette().lineSubtle,
        borderRadius: props.palette().radius.md,
        overflow: "hidden",
      }}
    >
      <View
        role="button"
        testID="subagent-brief-toggle"
        accessibilityState={{ expanded: expanded() }}
        onPress={() => {
          if (showSpec()) {
            props.onBeforeExpandToggle?.();
            expanded.update((v) => !v);
          }
        }}
        hoverStyle={showSpec() ? { backgroundColor: props.palette().bgHover } : undefined}
        style={{
          ...HOVER_TRANSITION,
          paddingHorizontal: 12,
          paddingVertical: 10,
          gap: 6,
          cursor: showSpec() ? "pointer" : "default",
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 6,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text
              testID="subagent-brief-header-label"
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(11),
                fontWeight: "700",
                color: props.palette().textMuted,
              }}
            >
              {t(props.locale(), "subagent.briefHeader")}
            </Text>
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(11),
                fontWeight: "700",
                color: props.palette().textPrimary,
              }}
            >
              {props.agent().code}
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(11),
                color: props.palette().textMuted,
              }}
            >
              {props.agent().cli} · {formatModelWithThinking(props.agent().modelId, props.agent().thinking)}
            </Text>
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(11),
                color: props.palette().textFaint,
              }}
            >
              {props.agent().branch}
            </Text>
            {(() => {
              const st = () => props.agent().status;
              const tone = (): StatusBadgeTone =>
                st() === "running"
                  ? "accent"
                  : st() === "failed"
                    ? "danger"
                    : st() === "ok"
                      ? "success"
                      : "neutral";
              return (
                <View style={statusBadgeBoxStyle(props.palette(), tone(), { compact: true })}>
                  <Text style={statusBadgeTextStyle(props.palette(), tone(), { mono: true, compact: true })}>
                    {st().toUpperCase()}
                  </Text>
                </View>
              );
            })()}
            <If when={showSpec()}>
              <View style={{ ...CHEVRON_TRANSITION, rotate: expanded() ? "90deg" : "0deg" }}>
                <SolarIcon
                  name="chevron-right"
                  size={11}
                  color={props.palette().textMuted}
                />
              </View>
            </If>
          </View>
        </View>

        <If when={Boolean(props.agent().taskTitle.trim())}>
          <Text
            testID="subagent-brief-title"
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(13),
              fontWeight: "700",
              color: props.palette().textPrimary,
              lineHeight: lh(20),
            }}
          >
            {props.agent().taskTitle}
          </Text>
        </If>

        <If when={showSpec() && !expanded() && specPreview().length > 0}>
          <Text
            testID="subagent-brief-preview"
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(12),
              lineHeight: lh(18),
              color: props.palette().textSecondary,
              numberOfLines: 2,
            }}
          >
            {specPreview()}
          </Text>
        </If>

        <If when={scopePaths().length > 0}>
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 4 }}>
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(11),
                color: props.palette().textFaint,
              }}
            >
              {t(props.locale(), "subagent.briefScope")}:
            </Text>
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(11),
                color: props.palette().textMuted,
                flexShrink: 1,
              }}
            >
              {scopePaths().join(", ")}
            </Text>
          </View>
        </If>
      </View>

      <If when={showSpec()}>
        <LazyCollapsible
          open={expanded}
          reveal={() => !isAppMotionReduced()}
          content={() => (
            <View
              testID="subagent-brief-spec-body"
              style={{
                paddingHorizontal: 12,
                paddingTop: 8,
                paddingBottom: 10,
                borderTopWidth: 1,
                borderTopColor: props.palette().lineSubtle,
                backgroundColor: props.palette().bgSurface,
              }}
            >
              <MarkdownMessage
                testID="subagent-brief-spec"
                markdown={specText}
                store={props.store}
                palette={props.palette}
                themeMode={props.themeMode}
                locale={props.locale}
                basePath={props.basePath}
              />
            </View>
          )}
        />
      </If>

      <If when={isRunning() && !props.hasOutput()}>
        <View
          testID="subagent-brief-waiting"
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 7,
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderTopWidth: 1,
            borderTopColor: props.palette().lineSubtle,
          }}
        >
          <AnnaSpinner size={11} />
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(12),
              color: props.palette().textSecondary,
            }}
          >
            {t(props.locale(), "subagent.waitingFirstOutput")}
          </Text>
        </View>
      </If>
    </View>
  );
}

// ============================================================================
// V2 Cross-Session Dispatch Dedup Card & Native Interactive Handoff Delivery Card
// ============================================================================

export type DispatchKind =
  | "initial_spawn"
  | "followup_dispatch"
  | "subagent_autowake"
  | "cross_project_dispatch";

export function detectDispatchKind(msg: ChatMessage): DispatchKind | null {
  if (msg.dispatchMeta?.dispatchKind) return msg.dispatchMeta.dispatchKind;
  const sub = (msg.subtag ?? "").trim();
  if (/^初次派单/i.test(sub)) return "initial_spawn";
  if (/^续派指令/i.test(sub)) return "followup_dispatch";
  if (/^auto-wake/i.test(sub)) return "subagent_autowake";
  if (/^跨项目穿透派单/i.test(sub)) return "cross_project_dispatch";
  return null;
}

function firstSummaryLine(md: string): string {
  const lines = md
    .split(/\r?\n/)
    .map((l) => l.replace(/^[#>*`\-\s]+/, "").replace(/\*\*/g, "").trim())
    .filter(Boolean);
  const first = lines[0] ?? "";
  return first.length > 96 ? `${first.slice(0, 95)}…` : first;
}

function CollapsibleDispatchCard(props: {
  msg: () => ChatMessage;
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  locale: () => Locale;
  basePath: () => string | undefined;
}) {
  const expanded = signal(false);
  const kind = () => detectDispatchKind(props.msg()) ?? "followup_dispatch";

  const kindLabel = () => {
    const loc = props.locale();
    const k = kind();
    if (k === "initial_spawn") return t(loc, "v2.dispatchInitialSpawn");
    if (k === "subagent_autowake") return t(loc, "v2.dispatchAutoWake");
    if (k === "cross_project_dispatch") return t(loc, "v2.dispatchCrossProject");
    return t(loc, "v2.dispatchFollowup");
  };

  const badgeTone = (): StatusBadgeTone => {
    const k = kind();
    if (k === "subagent_autowake") return "warn";
    return "neutral";
  };

  const targetTag = () => {
    const dm = props.msg().dispatchMeta;
    const parts = [
      dm?.targetCode,
      dm?.isolationMode && dm.isolationMode !== "worktree" ? "DIR" : null,
      dm?.branch && dm.branch !== "(readonly)" && dm.branch !== "(direct)" ? dm.branch : null,
    ].filter(Boolean);
    return parts.join(" · ");
  };

  return (
    <View
      testID={`dispatch-card-${props.msg().id}`}
      style={{
        backgroundColor: props.palette().bgElevated,
        borderWidth: 1,
        borderColor: props.palette().lineSubtle,
        borderRadius: props.palette().radius.md,
        overflow: "hidden",
      }}
    >
      <View
        role="button"
        testID={`dispatch-card-toggle-${props.msg().id}`}
        accessibilityState={{ expanded: expanded() }}
        onPress={() => expanded.update((v) => !v)}
        hoverStyle={{ backgroundColor: props.palette().bgHover }}
        style={{
          ...HOVER_TRANSITION,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          paddingHorizontal: 11,
          paddingVertical: 7,
          cursor: "pointer",
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
          <View style={statusBadgeBoxStyle(props.palette(), badgeTone(), { compact: true })}>
            <Text style={statusBadgeTextStyle(props.palette(), badgeTone(), { compact: true })}>
              {kindLabel()}
            </Text>
          </View>

          <If when={targetTag().length > 0}>
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(11),
                color: props.palette().textMuted,
                numberOfLines: 1,
                flexShrink: 0,
              }}
            >
              {targetTag()}
            </Text>
          </If>

          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(12),
              color: props.palette().textSecondary,
              numberOfLines: 1,
              flexShrink: 1,
            }}
          >
            {firstSummaryLine(props.msg().text ?? "")}
          </Text>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <Text
            testID={`chat-msg-time-${props.msg().id}`}
            style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textFaint }}
          >
            {formatChatMessageTime(props.msg())}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(11),
                fontWeight: "600",
                color: props.palette().accentText,
              }}
            >
              {expanded() ? t(props.locale(), "v2.dispatchCollapse") : t(props.locale(), "v2.dispatchExpand")}
            </Text>
            <View style={{ ...CHEVRON_TRANSITION, rotate: expanded() ? "180deg" : "0deg" }}>
              <SolarIcon name="chevron-down" size={12} color={props.palette().accentText} />
            </View>
          </View>
        </View>
      </View>

      <LazyCollapsible
        open={expanded}
        reveal={() => !isAppMotionReduced()}
        content={() => (
          <View
            testID={`dispatch-card-body-${props.msg().id}`}
            style={{
              borderTopWidth: 1,
              borderTopColor: props.palette().lineSubtle,
              paddingHorizontal: 12,
              paddingVertical: 10,
              backgroundColor: props.palette().bgBase,
            }}
          >
            <MarkdownMessage
              testID={`dispatch-card-md-${props.msg().id}`}
              markdown={() => props.msg().text ?? ""}
              store={props.store}
              palette={props.palette}
              themeMode={props.themeMode}
              locale={props.locale}
              basePath={props.basePath}
              sourceProjectId={() => resolveMessageSourceMeta(props.store, props.msg()).sourceProjectId}
              sourceAgentId={() => resolveMessageSourceMeta(props.store, props.msg()).sourceAgentId}
            />
          </View>
        )}
      />
    </View>
  );
}

export function HandoffDeliveryCard(props: {
  msg: () => ChatMessage;
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  locale: () => Locale;
  basePath: () => string | undefined;
  testIDPrefix?: string;
}) {
  const summaryOpen = signal(false);
  const rollingBack = signal(false);
  const card = () => props.msg().handoffCard!;
  const idPrefix = () => props.testIDPrefix ?? "handoff";

  const owningProject = computed<Project | null>(() => {
    const c = card();
    return (
      props.store.projects().find((x) => x.id === c.projectId) ??
      props.store.projects().find((x) => x.agents.some((a) => a.id === c.subAgentId)) ??
      null
    );
  });

  const liveAgent = computed<SubAgent | null>(() => {
    const c = card();
    return owningProject()?.agents.find((a) => a.id === c.subAgentId) ?? null;
  });

  const resolvedProjectId = () => card().projectId || owningProject()?.id || "";
  const resolvedProjectName = () =>
    card().projectName || owningProject()?.name || resolvedProjectId() || "Project";
  const resolvedCode = () => card().code || liveAgent()?.code || "WORKER";
  const resolvedTaskTitle = () => card().taskTitle || liveAgent()?.taskTitle || "";
  const resolvedDiff = () => {
    const mode = props.store.settings().diffStatDisplay;
    if (mode === "hidden") return null;
    const c = card();
    const ag = liveAgent();
    const activeCard =
      props.store
        .taskCards()
        .find(
          (tc) =>
            tc.subAgentId === c.subAgentId &&
            (tc.status === "running" ||
              tc.status === "blocked" ||
              tc.status === "waiting" ||
              tc.status === "review" ||
              tc.status === "failed"),
        ) ?? null;
    return resolveWorkerDiffStats({
      mode,
      worker: {
        id: c.subAgentId,
        stats: c.diffStats ?? ag?.stats ?? { add: 0, del: 0 },
      },
      activeCard,
    });
  };
  const verifyPassed = () =>
    typeof card().verifyPassed === "boolean"
      ? card().verifyPassed!
      : liveAgent()?.verifyPassed !== false;

  const isMerged = () => Boolean(liveAgent()?.merged || liveAgent()?.status === "ok");
  const hasBackup = () =>
    liveAgent() !== null ? Boolean(liveAgent()?.hasDirectBackup) : Boolean(card().hasDirectBackup);
  const isoMode = () => liveAgent()?.isolationMode ?? card().isolationMode ?? "worktree";

  const openDiff = () => {
    const pid = resolvedProjectId();
    if (!pid) return;
    props.store.selectSubAgent(pid, card().subAgentId);
    props.store.showDiffView();
  };

  const openSession = () => {
    const pid = resolvedProjectId();
    if (!pid) return;
    props.store.selectSubAgent(pid, card().subAgentId);
  };

  const triggerMerge = () => {
    const pid = resolvedProjectId();
    if (!pid) return;
    props.store.selectSubAgent(pid, card().subAgentId);
    props.store.showDiffView();
    void props.store.completeMerge(pid, card().subAgentId);
  };

  const handleRollbackDirect = async () => {
    if (rollingBack()) return;
    rollingBack.set(true);
    await props.store.rollbackDirectSubAgent(card().subAgentId);
    rollingBack.set(false);
  };

  return (
    <View
      testID={`${idPrefix()}-delivery-card-${card().subAgentId}`}
      style={{
        backgroundColor: props.palette().bgElevated,
        borderWidth: 1,
        borderColor: props.palette().lineDefault,
        borderRadius: props.palette().radius.md,
        paddingHorizontal: 12,
        paddingVertical: 10,
        gap: 8,
      }}
    >
      {/* Top Row: Status + Project Tag + Agent Code/Title + Diff Stats + Verify Badge */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 6,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
          <View style={statusBadgeBoxStyle(props.palette(), isMerged() ? "success" : "warn", { compact: true })}>
            <Text style={statusBadgeTextStyle(props.palette(), isMerged() ? "success" : "warn", { compact: true })}>
              {isMerged()
                ? t(props.locale(), "v2.handoffCardMerged")
                : t(props.locale(), "v2.handoffCardPending")}
            </Text>
          </View>

          <View style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}>
            <View
              style={{
                width: 6,
                height: 6,
                borderRadius: props.palette().radius.pill,
                backgroundColor: card().projectColor || props.palette().accent,
              }}
            />
            <Text style={statusBadgeTextStyle(props.palette(), "neutral", { mono: true, compact: true })}>
              @{resolvedProjectName()}
            </Text>
          </View>

          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(13),
              fontWeight: "600",
              color: props.palette().textPrimary,
              numberOfLines: 1,
              flexShrink: 1,
            }}
          >
            {resolvedTaskTitle() ? `${resolvedCode()} · ${resolvedTaskTitle()}` : resolvedCode()}
          </Text>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <If when={resolvedDiff()}>
            {(diffAcc) => (
              <View
                testID={`${idPrefix()}-delivery-diff-${card().subAgentId}`}
                style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 0 }}
              >
                <Text
                  testID={`${idPrefix()}-delivery-diff-add-${card().subAgentId}`}
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(11),
                    fontWeight: "600",
                    color: props.palette().greenText,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {`+${diffAcc().add}`}
                </Text>
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(11),
                    color: props.palette().textFaint,
                  }}
                >
                  /
                </Text>
                <Text
                  testID={`${idPrefix()}-delivery-diff-del-${card().subAgentId}`}
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(11),
                    fontWeight: "600",
                    color: props.palette().redText,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {`-${diffAcc().del}`}
                </Text>
              </View>
            )}
          </If>
          <View
            style={statusBadgeBoxStyle(props.palette(), verifyPassed() ? "success" : "danger", { compact: true })}
          >
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(11),
                fontWeight: "700",
                color: verifyPassed()
                  ? props.palette().greenText
                  : props.palette().redText,
              }}
            >
              {verifyPassed()
                ? t(props.locale(), "v2.handoffCardVerifyOk")
                : t(props.locale(), "v2.handoffCardVerifyFail")}
            </Text>
          </View>
        </View>
      </View>

      {/* Collapsible Handoff Summary */}
      <View>
        <View
          role="button"
          testID={`${idPrefix()}-summary-toggle-${card().subAgentId}`}
          onPress={() => summaryOpen.update((v) => !v)}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            paddingVertical: 2,
            cursor: "pointer",
          }}
        >
          <View style={{ ...CHEVRON_TRANSITION, rotate: summaryOpen() ? "90deg" : "0deg" }}>
            <SolarIcon name="chevron-right" size={11} color={props.palette().textMuted} />
          </View>
          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>
            {t(props.locale(), "v2.handoffSummaryToggle")}
          </Text>
        </View>
        <LazyCollapsible
          open={summaryOpen}
          reveal={() => !isAppMotionReduced()}
          content={() => (
            <View style={{ paddingTop: 6 }}>
              <MarkdownMessage
                testID={`${idPrefix()}-summary-md-${card().subAgentId}`}
                markdown={() => props.msg().text ?? ""}
                store={props.store}
                palette={props.palette}
                themeMode={props.themeMode}
                locale={props.locale}
                basePath={props.basePath}
                sourceProjectId={() => card().projectId}
                sourceAgentId={() => card().subAgentId}
              />
            </View>
          )}
        />
      </View>

      {/* Action Bar tailored to isolation mode */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          flexWrap: "wrap",
          paddingTop: 4,
          borderTopWidth: 1,
          borderTopColor: props.palette().lineSubtle,
        }}
      >
        <If when={isoMode() === "worktree"}>
          <>
            <View
              role="button"
              testID={`handoff-btn-diff-${card().subAgentId}`}
              onPress={openDiff}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: props.palette().radius.sm,
                backgroundColor: props.palette().bgSurface,
                borderWidth: 1,
                borderColor: props.palette().lineDefault,
                cursor: "pointer",
              }}
            >
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().textPrimary }}>
                {t(props.locale(), "v2.handoffBtnDiff")}
              </Text>
            </View>

            <If when={!isMerged()}>
              <View
                role="button"
                testID={`handoff-btn-merge-${card().subAgentId}`}
                onPress={triggerMerge}
                hoverStyle={{ opacity: 0.9 }}
                style={{
                  ...HOVER_TRANSITION,
                  paddingHorizontal: 9,
                  paddingVertical: 4,
                  borderRadius: props.palette().radius.sm,
                  backgroundColor: props.palette().greenSolid,
                  cursor: "pointer",
                }}
              >
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: "#FFFFFF" }}>
                  {t(props.locale(), "v2.handoffBtnMerge")}
                </Text>
              </View>
            </If>

            <View
              role="button"
              testID={`handoff-btn-inspect-${card().subAgentId}`}
              onPress={openSession}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: props.palette().radius.sm,
                backgroundColor: "transparent",
                cursor: "pointer",
              }}
            >
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textSecondary }}>
                {t(props.locale(), "v2.handoffBtnInspect")}
              </Text>
            </View>
          </>
        </If>

        <If when={isoMode() === "direct"}>
          <>
            <View
              role="button"
              testID={`handoff-btn-files-${card().subAgentId}`}
              onPress={() => {
                props.store.activeProjectId.set(card().projectId);
                props.store.showFilesView();
              }}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: props.palette().radius.sm,
                backgroundColor: props.palette().bgSurface,
                borderWidth: 1,
                borderColor: props.palette().lineDefault,
                cursor: "pointer",
              }}
            >
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textPrimary }}>
                {t(props.locale(), "v2.handoffBtnFiles")}
              </Text>
            </View>

            <If when={hasBackup()}>
              <View
                role="button"
                testID={`handoff-btn-rollback-${card().subAgentId}`}
                disabled={rollingBack()}
                onPress={() => void handleRollbackDirect()}
                hoverStyle={{ opacity: 0.9 }}
                style={{
                  ...HOVER_TRANSITION,
                  paddingHorizontal: 9,
                  paddingVertical: 4,
                  borderRadius: props.palette().radius.sm,
                  backgroundColor: props.palette().redTint,
                  borderWidth: 1,
                  borderColor: props.palette().red,
                  cursor: "pointer",
                }}
              >
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().redText }}>
                  {t(props.locale(), "v2.handoffBtnRollback")}
                </Text>
              </View>
            </If>
          </>
        </If>
      </View>
    </View>
  );
}
