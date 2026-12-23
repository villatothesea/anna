import { Clipboard, platform, signal, Text, View, type ContextMenuEvent } from "nsh";
import type { AnnaStore } from "../client/annaClient";
import type { ChatMessage, ForwardedFromMeta, ImageLightboxItem } from "../client/types";
import { t, type Locale } from "../i18n";
import { fs, lh } from "../theme/fontScale";
import { CHEVRON_TRANSITION, HOVER_TRANSITION, isAppMotionReduced } from "../theme/motion";
import { FONT_MONO, FONT_SANS, type NordPalette, type ThemeMode } from "../theme/nord";
import { openContextMenu } from "./ContextMenu";
import { SolarIcon } from "./Icons";
import {
  createSelectionSnapshotTracker,
  MarkdownMessage,
  normalizeSelectedSnippet,
} from "./MarkdownMessage";
import { LazyCollapsible } from "./MeasuredReveal";

/** Produces a clean plain-text preview snippet when the forwarded card is collapsed. */
export function buildForwardedPreviewSnippet(markdown: string, maxChars = 180): string {
  const plain = markdown
    .replace(/```[\s\S]*?```/g, " [code] ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^[>\-*+]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= maxChars) return plain;
  return `${plain.slice(0, maxChars - 1).trimEnd()}…`;
}

/** Builds the canonical attribution label: `转发自 <CODE> · <模型> · <C-xxx>` */
export function formatForwardedHeaderLabel(fwd: ForwardedFromMeta, locale: Locale): string {
  const parts: string[] = [fwd.code];
  if (fwd.modelLabel?.trim()) {
    parts.push(fwd.modelLabel.trim());
  }
  if (fwd.cardCode?.trim()) {
    parts.push(fwd.cardCode.trim());
  }
  return `${t(locale, "chat.forwardedFrom")} ${parts.join(" · ")}`;
}

/**
 * C-266 Exclusive Collapsible Forwarded Message Card.
 *
 * Displays a refined neutral Nord quote container for zero-copy forwarded Worker messages:
 * - Header bar: Solar Linear forward icon + `转发自 <CODE> · <模型> · <C-xxx>` + char count +
 *   right-side `展开全文 / 收起` toggle button + `跳至原会话` jump button.
 * - Collapsed body: crisp 2-line plain-text preview (zero heavy Markdown subtree mounted).
 * - Expanded body: full `<MarkdownMessage>` inside `<LazyCollapsible>` (supports Mermaid diagrams,
 *   tables, code blocks, clickable file/web links, quote-to-chat & copy).
 * - Strictly complies with `C-050` perf guardrails (no offscreen rounded clipping layers,
 *   no JS rAF loops, Solar Linear icons only).
 */
type SelectionArg = Parameters<ReturnType<typeof createSelectionSnapshotTracker>["update"]>[0];

export function ForwardedMessageCard(props: {
  msg: () => ChatMessage;
  forwardedFrom: () => ForwardedFromMeta;
  markdown: () => string;
  senderLabel: () => string;
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  locale: () => Locale;
  basePath: () => string | undefined;
  sourceProjectId: () => string | undefined;
  sourceAgentId: () => string | undefined;
  conversationImages?: () => readonly ImageLightboxItem[];
  onSelectionChange?: (sel: SelectionArg) => void;
  onQuote: (snippet: string, sender: string) => void;
  onBeforeExpandToggle?: () => void;
}) {
  const expanded = signal(false);
  const selectionTracker = createSelectionSnapshotTracker();

  const toggleExpanded = () => {
    props.onBeforeExpandToggle?.();
    expanded.update((v) => !v);
  };

  const resolveTargetProjectId = (): string => {
    const fwd = props.forwardedFrom();
    if (fwd.projectId?.trim()) return fwd.projectId.trim();
    if (props.msg().projectId?.trim()) return props.msg().projectId!.trim();
    for (const p of props.store.projects()) {
      if (p.agents.some((sa) => sa.id === fwd.subAgentId)) {
        return p.id;
      }
    }
    return "";
  };

  const handleJumpToSource = () => {
    const fwd = props.forwardedFrom();
    const pid = resolveTargetProjectId();
    if (pid && fwd.subAgentId) {
      props.store.selectSubAgent(pid, fwd.subAgentId);
    }
  };

  const handleContextMenu = (e: ContextMenuEvent) => {
    const loc = props.locale();
    const snippet = selectionTracker.snapshot() || normalizeSelectedSnippet(props.markdown());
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
    <View
      testID={`forwarded-card-wrap-${props.msg().id}`}
      onContextMenu={handleContextMenu}
      style={{ marginTop: 4, gap: 6 }}
    >
      <If when={Boolean(props.forwardedFrom().note?.trim())}>
        <Text
          testID={`forwarded-note-${props.msg().id}`}
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(13),
            lineHeight: lh(19),
            color: props.palette().textPrimary,
          }}
        >
          {props.forwardedFrom().note?.trim() ?? ""}
        </Text>
      </If>

      <View
        testID={`forwarded-card-${props.msg().id}`}
        style={{
          flexDirection: "row",
          borderWidth: 1,
          borderColor: props.palette().lineSubtle,
          borderRadius: props.palette().radius.md,
          backgroundColor: props.palette().bgSurface,
          paddingVertical: 10,
          paddingLeft: 10,
          paddingRight: 12,
          gap: 10,
        }}
      >
        {/* Left neutral accent quote rail */}
        <View
          style={{
            width: 3,
            borderRadius: 2,
            backgroundColor: props.palette().lineStrong,
            flexShrink: 0,
          }}
        />

        <View style={{ flex: 1, minWidth: 0, gap: 8 }}>
          {/* Header bar: attribution on left, expand/collapse & jump-to-source on right */}
          <View
            testID={`forwarded-header-${props.msg().id}`}
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
              <SolarIcon name="forward" size={13} color={props.palette().textMuted} />
              <Text
                testID={`forwarded-header-label-${props.msg().id}`}
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(12),
                  fontWeight: "600",
                  color: props.palette().textSecondary,
                  numberOfLines: 1,
                  flexShrink: 1,
                }}
              >
                {formatForwardedHeaderLabel(props.forwardedFrom(), props.locale())}
              </Text>
              <Text
                testID={`forwarded-char-count-${props.msg().id}`}
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  color: props.palette().textFaint,
                  flexShrink: 0,
                }}
              >
                · {t(props.locale(), "chat.forwardCharCount", { count: props.forwardedFrom().charCount })}
              </Text>
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
              <View
                role="button"
                testID={`forwarded-toggle-${props.msg().id}`}
                accessibilityState={{ expanded: expanded() }}
                onPress={toggleExpanded}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 8,
                  paddingVertical: 3,
                  borderRadius: props.palette().radius.sm,
                  borderWidth: 1,
                  borderColor: props.palette().lineSubtle,
                  backgroundColor: props.palette().bgBase,
                  cursor: "pointer",
                }}
              >
                <Text
                  testID={`forwarded-toggle-label-${props.msg().id}`}
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    color: props.palette().textSecondary,
                  }}
                >
                  {expanded()
                    ? t(props.locale(), "chat.forwardCollapse")
                    : t(props.locale(), "chat.forwardExpandFull")}
                </Text>
                <View style={{ ...CHEVRON_TRANSITION, rotate: expanded() ? "180deg" : "0deg" }}>
                  <SolarIcon name="chevron-down" size={11} color={props.palette().textMuted} />
                </View>
              </View>

              <View
                role="button"
                testID={`forwarded-jump-${props.msg().id}`}
                onPress={handleJumpToSource}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 8,
                  paddingVertical: 3,
                  borderRadius: props.palette().radius.sm,
                  borderWidth: 1,
                  borderColor: props.palette().lineSubtle,
                  backgroundColor: props.palette().bgBase,
                  cursor: "pointer",
                }}
              >
                <SolarIcon name="arrow-right" size={11} color={props.palette().textMuted} />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    color: props.palette().textSecondary,
                  }}
                >
                  {t(props.locale(), "chat.forwardJumpToSource")}
                </Text>
              </View>
            </View>
          </View>

          {/* Collapsed lightweight 2-line preview */}
          <If when={!expanded()}>
            <View
              role="button"
              testID={`forwarded-preview-${props.msg().id}`}
              onPress={toggleExpanded}
              style={{ cursor: "pointer" }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(12),
                  lineHeight: lh(18),
                  color: props.palette().textMuted,
                  numberOfLines: 2,
                }}
              >
                {buildForwardedPreviewSnippet(props.markdown())}
              </Text>
            </View>
          </If>

          {/* Expanded full MarkdownMessage (lazy-mounted on first expand) */}
          <LazyCollapsible
            open={expanded}
            reveal={() => !isAppMotionReduced()}
            content={() => (
              <View testID={`forwarded-body-${props.msg().id}`} style={{ paddingTop: 2 }}>
                <MarkdownMessage
                  testID={`chat-msg-md-${props.msg().id}`}
                  markdown={props.markdown}
                  store={props.store}
                  palette={props.palette}
                  themeMode={props.themeMode}
                  locale={props.locale}
                  basePath={props.basePath}
                  sourceProjectId={props.sourceProjectId}
                  sourceAgentId={props.sourceAgentId}
                  conversationImages={props.conversationImages}
                  onSelectionChange={(sel) => {
                    selectionTracker.update(sel);
                    props.onSelectionChange?.(sel);
                  }}
                  onQuoteText={(snippet) => props.onQuote(snippet, props.senderLabel())}
                />
              </View>
            )}
          />
        </View>
      </View>
    </View>
  );
}
