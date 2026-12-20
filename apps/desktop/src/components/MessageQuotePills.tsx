import {
  cleanup,
  Clipboard,
  effect,
  Overlay,
  Scroll,
  signal,
  Text,
  untracked,
  View,
  type ViewRef,
} from "nsh";
import type { AnnaStore } from "../client/annaClient";
import type { ChatMessage, ChatMessageQuote } from "../client/types";
import { t, type Locale } from "../i18n";
import { fs } from "../theme/fontScale";
import { glideScroll } from "../theme/glideScroll";
import { HOVER_TRANSITION } from "../theme/motion";
import { FONT_MONO, floatingSurfaceStyle, FONT_SANS, type NordPalette, type ThemeMode } from "../theme/nord";
import { SolarIcon } from "./Icons";
import { MarkdownMessage } from "./MarkdownMessage";
import { SlidingSlotActiveContext } from "./SlidingTabs";

export interface ExtractedMessageQuote {
  id: string;
  /** Original un-prefixed text with all newlines, blank lines, bullets, and indentation preserved. */
  rawText: string;
  /** Compact single-line summary for the pill label. */
  summary: string;
  /** Total line count of `rawText` (including internal blank lines). */
  lineCount: number;
  /** Character length of `rawText`. */
  charCount: number;
  /** Optional source attribution when supplied via structured quote fields. */
  source?: string;
}

export interface ExtractedMessageQuotesResult {
  quotes: ExtractedMessageQuote[];
  /** Remaining user message body after removing extracted leading blockquote blocks. */
  body: string;
}

const LEADING_QUOTE_LINE_RE = /^[ ]{0,3}>/;
const QUOTE_HOVER_OPEN_DELAY_MS = 80;
const QUOTE_HOVER_CLOSE_DELAY_MS = 240;

/** Ensures only one quote hover preview overlay stays open at a time across the workbench. */
let activeQuotePopoverCloser: (() => void) | null = null;

function claimActiveQuotePopover(closer: () => void): void {
  if (activeQuotePopoverCloser && activeQuotePopoverCloser !== closer) {
    activeQuotePopoverCloser();
  }
  activeQuotePopoverCloser = closer;
}

function releaseActiveQuotePopover(closer: () => void): void {
  if (activeQuotePopoverCloser === closer) {
    activeQuotePopoverCloser = null;
  }
}

function isQuoteLine(line: string): boolean {
  return LEADING_QUOTE_LINE_RE.test(line);
}

function stripQuotePrefix(line: string): string {
  const withoutMarker = line.replace(LEADING_QUOTE_LINE_RE, "");
  // Strip at most ONE space after `>` so original indentation, tabs, nested `>`, and blank lines stay intact.
  return withoutMarker.startsWith(" ") ? withoutMarker.slice(1) : withoutMarker;
}

/**
 * Strips common inline Markdown syntax (`**bold**`, `` `code` ``, `[label](url)`, `~~strike~~`,
 * leading heading/quote/list prefixes) for compact single-line pill/capsule summaries without
 * altering the raw Markdown stored in `rawText` for popover rendering and Copy.
 */
export function stripInlineMarkdownForQuoteSummary(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+)/gm, "");
}

/**
 * Formats the first non-empty line of a quoted snippet into a compact single-line pill summary.
 */
export function formatQuotePillSummary(rawText: string, maxLen = 36): string {
  const lines = rawText.split(/\r?\n/);
  const firstNonEmpty = lines.find((line) => line.trim().length > 0) ?? "";
  const flat = stripInlineMarkdownForQuoteSummary(firstNonEmpty).replace(/\s+/g, " ").trim();
  if (!flat) return "";
  if (flat.length <= maxLen) return flat;
  return `${flat.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

/**
 * Compact badge text displayed on the right side of a quote pill (e.g. `4行` / `4L` or `28字` / `28c`).
 */
export function formatQuotePillBadge(
  quote: Pick<ExtractedMessageQuote, "lineCount" | "charCount">,
  locale: Locale,
): string {
  if (quote.lineCount > 1) {
    return t(locale, "chat.quoteBadgeLines", { count: quote.lineCount });
  }
  return t(locale, "chat.quoteBadgeChars", { count: quote.charCount });
}

export function buildExtractedQuote(
  id: string,
  rawText: string,
  source?: string,
): ExtractedMessageQuote | null {
  if (rawText.trim().length === 0) return null;
  const normalized = rawText.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  return {
    id,
    rawText: normalized,
    summary: formatQuotePillSummary(normalized),
    lineCount: lines.length,
    charCount: normalized.length,
    ...(source?.trim() ? { source: source.trim() } : {}),
  };
}

/**
 * Extracts one or more leading Markdown blockquote blocks (`> ...`) from a user message.
 *
 * - Accepts 0..3 leading spaces before `>` (CommonMark blockquote) and optional UTF-8 BOM.
 * - Strips at most ONE space after each leading `>` so original indentation, nested `>`,
 *   bullet lists, and internal blank lines (`>`) are preserved verbatim in `rawText`.
 * - Multiple consecutive leading quote blocks separated by blank lines become separate pills.
 * - Non-leading blockquotes (appearing after normal body text) are never extracted.
 */
export function extractLeadingQuotes(text: string): ExtractedMessageQuotesResult {
  if (!text) return { quotes: [], body: text };

  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");

  let idx = 0;
  while (idx < lines.length && lines[idx]!.trim().length === 0) {
    idx += 1;
  }

  // Must begin with a Markdown blockquote line `>`
  if (idx >= lines.length || !isQuoteLine(lines[idx]!)) {
    return { quotes: [], body: text };
  }

  const rawBlocks: string[] = [];

  while (idx < lines.length && isQuoteLine(lines[idx]!)) {
    const blockLines: string[] = [];
    while (idx < lines.length && isQuoteLine(lines[idx]!)) {
      blockLines.push(stripQuotePrefix(lines[idx]!));
      idx += 1;
    }

    const joined = blockLines.join("\n");
    if (joined.trim().length > 0) {
      rawBlocks.push(joined);
    }

    // Consume blank lines between consecutive leading quote blocks or before the body
    while (idx < lines.length && lines[idx]!.trim().length === 0) {
      idx += 1;
    }
  }

  if (rawBlocks.length === 0) {
    return { quotes: [], body: text };
  }

  const quotes: ExtractedMessageQuote[] = [];
  for (let i = 0; i < rawBlocks.length; i += 1) {
    const item = buildExtractedQuote(`q${i + 1}`, rawBlocks[i]!);
    if (item) quotes.push(item);
  }

  if (quotes.length === 0) {
    return { quotes: [], body: text };
  }

  const body = idx < lines.length ? lines.slice(idx).join("\n") : "";
  return { quotes, body };
}

/**
 * Extracts quoted snippets from a user message, supporting both structured `msg.quotes`
 * and leading Markdown blockquote blocks in `msg.text`.
 */
export function extractMessageQuotes(
  msg: Pick<ChatMessage, "text" | "quotes">,
): ExtractedMessageQuotesResult {
  const fromText = extractLeadingQuotes(msg.text ?? "");
  const structuredRaw: readonly ChatMessageQuote[] = msg.quotes ?? [];
  if (structuredRaw.length === 0) return fromText;

  const combined: ExtractedMessageQuote[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < structuredRaw.length; i += 1) {
    const raw = structuredRaw[i]!;
    const item = buildExtractedQuote(raw.id?.trim() || `sq${i + 1}`, raw.text, raw.source);
    if (!item) continue;
    seen.add(item.rawText);
    combined.push(item);
  }

  for (const item of fromText.quotes) {
    if (seen.has(item.rawText)) continue;
    combined.push(item);
  }

  return { quotes: combined, body: fromText.body };
}

function createQuoteHoverController() {
  const open = signal(false);
  const triggerRef = signal<ViewRef | null>(null);
  let pointerOnTrigger = false;
  let pointerOnPopover = false;
  let openTimer: ReturnType<typeof setTimeout> | null = null;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTimers = () => {
    if (openTimer) {
      clearTimeout(openTimer);
      openTimer = null;
    }
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
  };

  const closeNow = () => {
    clearTimers();
    pointerOnTrigger = false;
    pointerOnPopover = false;
    if (untracked(open)) open.set(false);
    releaseActiveQuotePopover(closeNow);
  };

  const openNow = () => {
    clearTimers();
    claimActiveQuotePopover(closeNow);
    if (!untracked(open)) open.set(true);
  };

  const scheduleOpen = () => {
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
    if (untracked(open) || openTimer) return;
    openTimer = setTimeout(() => {
      openTimer = null;
      if (pointerOnTrigger || pointerOnPopover) {
        openNow();
      }
    }, QUOTE_HOVER_OPEN_DELAY_MS);
  };

  const scheduleClose = () => {
    if (openTimer) {
      clearTimeout(openTimer);
      openTimer = null;
    }
    if (closeTimer) clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
      closeTimer = null;
      if (!pointerOnTrigger && !pointerOnPopover) {
        closeNow();
      }
    }, QUOTE_HOVER_CLOSE_DELAY_MS);
  };

  const onTriggerEnter = () => {
    pointerOnTrigger = true;
    scheduleOpen();
  };

  const onTriggerMove = () => {
    if (!pointerOnTrigger && !untracked(open)) {
      pointerOnTrigger = true;
      scheduleOpen();
    }
  };

  const onTriggerLeave = () => {
    pointerOnTrigger = false;
    if (!pointerOnPopover) {
      scheduleClose();
    }
  };

  const onPopoverEnter = () => {
    pointerOnPopover = true;
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
  };

  const onPopoverLeave = () => {
    pointerOnPopover = false;
    if (!pointerOnTrigger) {
      scheduleClose();
    }
  };

  const toggleOpen = () => {
    if (untracked(open)) {
      closeNow();
    } else {
      openNow();
    }
  };

  // Auto-dismiss when the enclosing SlidingTabContent slot hides so hover state never stalls across tab/session switches.
  const slot = SlidingSlotActiveContext();
  effect(() => {
    if (slot.isSlotHidden()) {
      closeNow();
    }
  });

  cleanup(() => {
    closeNow();
  });

  return {
    open,
    triggerRef,
    closeNow,
    toggleOpen,
    onTriggerEnter,
    onTriggerMove,
    onTriggerLeave,
    onPopoverEnter,
    onPopoverLeave,
  };
}

function QuotePreviewPopover(props: {
  open: () => boolean;
  anchor: () => ViewRef | null;
  quote: () => ExtractedMessageQuote;
  popoverTestID: () => string;
  scrollTestID: () => string;
  textTestID: () => string;
  copyTestID: () => string;
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  locale: () => Locale;
  basePath?: () => string | undefined;
  onPopoverEnter: () => void;
  onPopoverLeave: () => void;
  onDismiss: () => void;
}) {
  const copied = signal(false);
  let copyTimer: ReturnType<typeof setTimeout> | null = null;

  cleanup(() => {
    if (copyTimer) {
      clearTimeout(copyTimer);
      copyTimer = null;
    }
  });

  const handleCopy = () => {
    void Clipboard.writeText(props.quote().rawText);
    copied.set(true);
    if (copyTimer) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      copied.set(false);
      copyTimer = null;
    }, 1400);
  };

  const headerMeta = () => {
    const q = props.quote();
    return q.lineCount > 1
      ? t(props.locale(), "chat.quotePreviewMeta", { lines: q.lineCount, chars: q.charCount })
      : t(props.locale(), "chat.quotePreviewMetaSingle", { chars: q.charCount });
  };

  return (
    <If when={props.open() && props.anchor() !== null}>
      <Overlay
        anchor={props.anchor()}
        placement="top"
        align="start"
        offset={6}
        margin={12}
        onPressOutside={props.onDismiss}
        onCancel={props.onDismiss}
      >
        <View
          testID={props.popoverTestID()}
          onMouseEnter={props.onPopoverEnter}
          onMouseLeave={props.onPopoverLeave}
          style={{
            ...floatingSurfaceStyle(props.palette()),
            borderRadius: props.palette().radius.md,
            minWidth: 220,
            maxWidth: 460,
          }}
        >
          {/* Popover header: quote attribution + line/char count + quick copy */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              paddingHorizontal: 10,
              paddingVertical: 6,
              backgroundColor: props.palette().bgSurface,
              borderTopLeftRadius: Math.max(0, props.palette().radius.md - 1),
              borderTopRightRadius: Math.max(0, props.palette().radius.md - 1),
              borderBottomWidth: 1,
              borderBottomColor: props.palette().lineSubtle,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
              <SolarIcon name="chat" size={11} color={props.palette().accentText} />
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  fontWeight: "600",
                  color: props.palette().textSecondary,
                  numberOfLines: 1,
                }}
              >
                {props.quote().source || t(props.locale(), "chat.quotePreviewTitle")}
              </Text>
              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(10),
                  color: props.palette().textFaint,
                  flexShrink: 0,
                }}
              >
                {headerMeta()}
              </Text>
            </View>
            <View
              role="button"
              testID={props.copyTestID()}
              onPress={handleCopy}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                paddingHorizontal: 6,
                paddingVertical: 2,
                borderRadius: props.palette().radius.sm,
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(10),
                  color: copied() ? props.palette().greenText : props.palette().textMuted,
                }}
              >
                {copied() ? t(props.locale(), "chat.quoteCopied") : t(props.locale(), "chat.quoteCopy")}
              </Text>
            </View>
          </View>

          {/* Scrollable Markdown-rendered quote body (reuses MarkdownMessage in compact mode) */}
          <Scroll
            {...glideScroll()}
            testID={props.scrollTestID()}
            style={{ maxHeight: 280 }}
          >
            <View
              style={{
                paddingHorizontal: 10,
                paddingVertical: 8,
              }}
            >
              <MarkdownMessage
                markdown={() => props.quote().rawText}
                store={props.store}
                palette={props.palette}
                themeMode={props.themeMode}
                locale={props.locale}
                surface="compact"
                basePath={props.basePath}
                testID={props.textTestID()}
              />
            </View>
          </Scroll>
        </View>
      </Overlay>
    </If>
  );
}

function MessageQuotePill(props: {
  messageId: string;
  quote: () => ExtractedMessageQuote;
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  locale: () => Locale;
  basePath?: () => string | undefined;
}) {
  const hover = createQuoteHoverController();
  const badgeText = () => formatQuotePillBadge(props.quote(), props.locale());
  const pillTestId = () => `msg-quote-pill-${props.messageId}-${props.quote().id}`;

  return (
    <View style={{ flexShrink: 1 }}>
      <View
        ref={(el) => {
          hover.triggerRef.set(el);
        }}
        role="button"
        testID={pillTestId()}
        onPress={hover.toggleOpen}
        onMouseEnter={hover.onTriggerEnter}
        onMouseMove={hover.onTriggerMove}
        onMouseLeave={hover.onTriggerLeave}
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
          backgroundColor: props.palette().bgBase,
          borderWidth: 1,
          borderColor: props.palette().lineDefault,
          borderRadius: props.palette().radius.sm,
          cursor: "pointer",
        }}
      >
        <View
          style={{
            width: 2,
            height: 11,
            backgroundColor: props.palette().accentBar,
            borderRadius: 1,
            flexShrink: 0,
          }}
        />
        <SolarIcon name="chat" size={11} color={props.palette().accentText} />
        <Text
          testID={`msg-quote-pill-summary-${props.messageId}-${props.quote().id}`}
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(11),
            color: props.palette().textPrimary,
            maxWidth: 200,
            numberOfLines: 1,
            flexShrink: 1,
          }}
        >
          {props.quote().summary}
        </Text>
        <Text
          testID={`msg-quote-pill-meta-${props.messageId}-${props.quote().id}`}
          style={{
            fontFamily: FONT_MONO,
            fontSize: fs(11),
            color: props.palette().textFaint,
            flexShrink: 0,
          }}
        >
          {badgeText()}
        </Text>
      </View>

      <QuotePreviewPopover
        open={hover.open}
        anchor={hover.triggerRef}
        quote={props.quote}
        popoverTestID={() => `msg-quote-popover-${props.messageId}-${props.quote().id}`}
        scrollTestID={() => `msg-quote-popover-scroll-${props.messageId}-${props.quote().id}`}
        textTestID={() => `msg-quote-popover-text-${props.messageId}-${props.quote().id}`}
        copyTestID={() => `msg-quote-copy-${props.messageId}-${props.quote().id}`}
        store={props.store}
        palette={props.palette}
        themeMode={props.themeMode}
        locale={props.locale}
        basePath={props.basePath}
        onPopoverEnter={hover.onPopoverEnter}
        onPopoverLeave={hover.onPopoverLeave}
        onDismiss={hover.closeNow}
      />
    </View>
  );
}

export interface ComposerQuoteCapsuleItem {
  id: string;
  text: string;
  sender?: string;
}

/**
 * Composer pending quote capsule with the same native `<Overlay>` full-text hover preview
 * used by sent user message quote pills.
 */
export function ComposerQuoteCapsule(props: {
  quote: () => ComposerQuoteCapsuleItem;
  previewText: () => string;
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  locale: () => Locale;
  basePath?: () => string | undefined;
  onRemove: (id: string) => void;
}) {
  const hover = createQuoteHoverController();

  const extracted = (): ExtractedMessageQuote => {
    const q = props.quote();
    return (
      buildExtractedQuote(q.id, q.text, q.sender) ?? {
        id: q.id,
        rawText: q.text,
        summary: props.previewText(),
        lineCount: Math.max(1, q.text.split(/\r?\n/).length),
        charCount: q.text.length,
        ...(q.sender?.trim() ? { source: q.sender.trim() } : {}),
      }
    );
  };

  return (
    <View style={{ maxWidth: "100%" }}>
      <View
        ref={(el) => {
          hover.triggerRef.set(el);
        }}
        testID={`composer-quote-capsule-${props.quote().id}`}
        onMouseEnter={hover.onTriggerEnter}
        onMouseMove={hover.onTriggerMove}
        onMouseLeave={hover.onTriggerLeave}
        hoverStyle={{
          backgroundColor: props.palette().bgHover,
          borderColor: props.palette().lineStrong,
        }}
        style={{
          ...HOVER_TRANSITION,
          flexDirection: "row",
          alignItems: "center",
          maxWidth: "100%",
          backgroundColor: props.palette().bgSurface,
          borderWidth: 1,
          borderColor: props.palette().lineDefault,
          borderRadius: props.palette().radius.sm,
        }}
      >
        <Text
          style={{
            fontFamily: FONT_MONO,
            fontSize: fs(12),
            fontWeight: "700",
            color: props.palette().accentText,
            paddingLeft: 7,
            paddingRight: 4,
          }}
        >
          &gt;
        </Text>
        <Text
          testID={`composer-quote-preview-${props.quote().id}`}
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(12),
            color: props.palette().textPrimary,
            paddingVertical: 4,
            paddingRight: 4,
            maxWidth: 340,
            numberOfLines: 1,
            flexShrink: 1,
          }}
        >
          {props.previewText()}
        </Text>
        <View
          role="button"
          testID={`composer-quote-remove-${props.quote().id}`}
          accessibilityLabel={t(props.locale(), "chat.quoteRemoveA11y")}
          onPress={() => {
            hover.closeNow();
            props.onRemove(props.quote().id);
          }}
          hoverStyle={{ backgroundColor: props.palette().redTint }}
          style={{
            ...HOVER_TRANSITION,
            paddingHorizontal: 5,
            paddingVertical: 4,
            borderRadius: props.palette().radius.sm,
            cursor: "pointer",
          }}
        >
          <SolarIcon name="close" size={10} color={props.palette().textSecondary} />
        </View>
      </View>

      <QuotePreviewPopover
        open={hover.open}
        anchor={hover.triggerRef}
        quote={extracted}
        popoverTestID={() => `composer-quote-popover-${props.quote().id}`}
        scrollTestID={() => `composer-quote-popover-scroll-${props.quote().id}`}
        textTestID={() => `composer-quote-popover-text-${props.quote().id}`}
        copyTestID={() => `composer-quote-copy-${props.quote().id}`}
        store={props.store}
        palette={props.palette}
        themeMode={props.themeMode}
        locale={props.locale}
        basePath={props.basePath}
        onPopoverEnter={hover.onPopoverEnter}
        onPopoverLeave={hover.onPopoverLeave}
        onDismiss={hover.closeNow}
      />
    </View>
  );
}

export function MessageQuotePillsRow(props: {
  messageId: string;
  quotes: () => ExtractedMessageQuote[];
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  locale: () => Locale;
  basePath?: () => string | undefined;
}) {
  return (
    <If when={props.quotes().length > 0}>
      <View
        testID={`msg-quote-pills-${props.messageId}`}
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          gap: 6,
          marginTop: 6,
        }}
      >
        <Each of={props.quotes()} key={(q) => q.id}>
          {(quoteAccessor) => (
            <MessageQuotePill
              messageId={props.messageId}
              quote={quoteAccessor}
              store={props.store}
              palette={props.palette}
              themeMode={props.themeMode}
              locale={props.locale}
              basePath={props.basePath}
            />
          )}
        </Each>
      </View>
    </If>
  );
}
