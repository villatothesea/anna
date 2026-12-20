import { signal, Text, View } from "nsh";
import type { AgentTraceItem, AgentTraceKind, AgentTraceStatus } from "../client/types";
import { t, type Locale, type NoParamTranslationKey } from "../i18n";
import { animateNextLayout, CHEVRON_TRANSITION, HOVER_TRANSITION, LAYOUT_FAST_TRANSITION } from "../theme/motion";
import { FONT_MONO, FONT_SANS, type NordPalette, type ThemeMode, fs, lh } from "../theme/nord";
import { AnnaBrandLogo } from "./AnnaBrandLogo";
import { SolarIcon } from "./Icons";

/** Compact monospace duration: `820ms`, `12.4s`, `2m05s`; `—` when unknown. */
export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${m}m${String(s).padStart(2, "0")}s`;
}

/**
 * Live elapsed timer formatter for active chat generation:
 * `0s` / `5s` / `1m 12s` / `1h 02m 05s` (1-second granularity, tabular-nums safe).
 */
export function formatStreamingElapsed(ms: number | null | undefined): string {
  const safeMs =
    typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? ms : 0;
  const totalSec = Math.floor(safeMs / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  if (hours === 0) {
    return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  }
  return `${hours}h ${String(minutes).padStart(2, "0")}m ${String(seconds).padStart(2, "0")}s`;
}

/** `HH:MM:SS` of an epoch-ms timestamp. */
export function formatClock(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

const KIND_LABEL: Record<AgentTraceKind, NoParamTranslationKey> = {
  thought: "trace.kindThought",
  tool: "trace.kindTool",
  info: "trace.kindInfo",
  warn: "trace.kindWarn",
};

const STATUS_LABEL: Record<AgentTraceStatus, NoParamTranslationKey> = {
  running: "trace.statusRunning",
  ok: "trace.statusOk",
  error: "trace.statusError",
};

export function traceKindLabel(locale: Locale, kind: AgentTraceKind): string {
  return t(locale, KIND_LABEL[kind]);
}

export function traceStatusLabel(locale: Locale, status: AgentTraceStatus): string {
  return t(locale, STATUS_LABEL[status]);
}

export function traceStatusColor(palette: NordPalette, status: AgentTraceStatus | undefined): string {
  if (status === "error") return palette.redText;
  if (status === "ok") return palette.greenText;
  if (status === "running") return palette.accentText;
  return palette.textMuted;
}

export function traceKindColor(palette: NordPalette, kind: AgentTraceKind): string {
  return kind === "warn" ? palette.amberText : palette.textMuted;
}

/** One-line title of a step: the tool name for tool steps, else its title. */
export function traceTitle(item: AgentTraceItem): string {
  return item.kind === "tool" ? item.toolName || item.title : item.title;
}

/** Detail / args / result blocks of one step (monospace, selectable). */
export function TraceStepBody(props: {
  item: () => AgentTraceItem;
  palette: () => NordPalette;
  locale: () => Locale;
  testID?: string;
  /** Clamp each block to this many lines (unclamped when absent). */
  maxLines?: number;
}) {
  const blocks = () => {
    const it = props.item();
    const out: { key: "trace.detail" | "trace.args" | "trace.result"; text: string }[] = [];
    if (it.detail) out.push({ key: "trace.detail", text: it.detail });
    if (it.args) out.push({ key: "trace.args", text: it.args });
    if (it.result) out.push({ key: "trace.result", text: it.result });
    return out;
  };
  return (
    <If when={blocks().length > 0}>
      <View testID={props.testID} style={{ gap: 4, paddingTop: 4 }}>
        <Each of={blocks()} key={(b) => b.key}>
          {(b) => (
            <View style={{ gap: 2 }}>
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), fontWeight: "700", color: props.palette().textFaint }}>
                {t(props.locale(), b().key)}
              </Text>
              <Text
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(12),
                  lineHeight: lh(17),
                  color: props.palette().textBody,
                  backgroundColor: props.palette().bgInput,
                  paddingHorizontal: 7,
                  paddingVertical: 4,
                  userSelect: "text",
                  ...(props.maxLines ? { numberOfLines: props.maxLines } : {}),
                }}
              >
                {b().text}
              </Text>
            </View>
          )}
        </Each>
      </View>
    </If>
  );
}

/** Animated `Λ N И Λ` thinking wordmark size (274:48 ratio) for the compact live line. */
export const LIVE_LINE_WORDMARK_HEIGHT = 9;
export const LIVE_LINE_WORDMARK_WIDTH = 51;

/**
 * Compact live line of a reply in progress: animated 4-letter `Λ N И Λ` wordmark +
 *「正在思考…」or「正在等待 <tool>」+ optional right-side live elapsed timer (`· 0s` / `· 1m 12s`).
 */
export function ChatLiveLine(props: {
  themeMode?: () => ThemeMode;
  toolName: () => string | null;
  elapsedText?: () => string | null;
  isVisible?: () => boolean;
  palette: () => NordPalette;
  locale: () => Locale;
}) {
  return (
    <View
      testID="chat-live-line"
      style={{ flexDirection: "row", alignItems: "center", gap: 7, flexShrink: 1, minWidth: 0 }}
    >
      <AnnaBrandLogo
        testID="chat-live-spinner"
        active={() => (props.isVisible ? props.isVisible() : true)}
        themeMode={props.themeMode ?? (() => props.palette().mode)}
        width={LIVE_LINE_WORDMARK_WIDTH}
        height={LIVE_LINE_WORDMARK_HEIGHT}
      />
      <Text
        testID="chat-live-line-text"
        style={{
          fontFamily: FONT_SANS,
          fontSize: fs(12),
          color: props.palette().textSecondary,
          numberOfLines: 1,
          flexShrink: 1,
        }}
      >
        {props.toolName()
          ? t(props.locale(), "chat.waitingForTool", { tool: props.toolName()! })
          : t(props.locale(), "chat.liveThinking")}
      </Text>
      <If when={props.elapsedText?.()}>
        {(elapsed) => (
          <Text
            testID="chat-live-elapsed"
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(11),
              color: props.palette().textMuted,
              fontVariant: ["tabular-nums"],
              flexShrink: 0,
            }}
          >
            {`· ${elapsed()}`}
          </Text>
        )}
      </If>
    </View>
  );
}

/**
 * Collapsed-by-default one-line process row above a finished reply:
 * `▸ 执行过程 · 3 步（2 次工具调用）`, expandable to every step (kind, title, status, duration, args/result).
 */
export function ProcessAuditRow(props: {
  messageId: string;
  trace: () => AgentTraceItem[];
  traceSummary?: () => { steps: number; tools: number } | undefined;
  onLoadTrace?: () => Promise<AgentTraceItem[]>;
  palette: () => NordPalette;
  locale: () => Locale;
}) {
  const expanded = signal(false);
  const loadedTrace = signal<AgentTraceItem[] | null>(null);
  const loadingTrace = signal(false);
  const effectiveTrace = () => {
    const direct = props.trace();
    if (direct.length > 0) return direct;
    return loadedTrace() ?? [];
  };
  const stepCount = () => {
    const list = effectiveTrace();
    if (list.length > 0) return list.length;
    return props.traceSummary?.()?.steps ?? 0;
  };
  const toolCount = () => {
    const list = effectiveTrace();
    if (list.length > 0) return list.filter((s) => s.kind === "tool").length;
    return props.traceSummary?.()?.tools ?? 0;
  };

  return (
    <View testID={`msg-process-${props.messageId}`} style={{ marginTop: 5 }}>
      <View
        role="button"
        testID={`msg-process-toggle-${props.messageId}`}
        onPress={() => {
          animateNextLayout(LAYOUT_FAST_TRANSITION);
          const next = !expanded();
          expanded.set(next);
          if (next && effectiveTrace().length === 0 && !loadingTrace() && props.onLoadTrace) {
            loadingTrace.set(true);
            void props
              .onLoadTrace()
              .then((items) => {
                loadedTrace.set(items);
              })
              .catch(() => {})
              .finally(() => {
                loadingTrace.set(false);
              });
          }
        }}
        hoverStyle={{ backgroundColor: props.palette().bgHover }}
        style={{
          ...HOVER_TRANSITION,
          flexDirection: "row",
          alignItems: "center",
          alignSelf: "flex-start",
          gap: 5,
          paddingHorizontal: 5,
          paddingVertical: 2,
          cursor: "pointer",
        }}
      >
        <View style={{ ...CHEVRON_TRANSITION, rotate: expanded() ? "90deg" : "0deg" }}>
          <SolarIcon
            name="chevron-right"
            size={10}
            color={expanded() ? props.palette().textPrimary : props.palette().textSecondary}
          />
        </View>
        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>
          {t(props.locale(), "chat.processSummary", {
            steps: stepCount(),
            tools: toolCount(),
          })}
        </Text>
      </View>

      <If when={expanded()}>
        <View
          testID={`msg-process-steps-${props.messageId}`}
          style={{
            marginTop: 3,
            borderWidth: 1,
            borderColor: props.palette().lineSubtle,
            backgroundColor: props.palette().bgHeader,
          }}
        >
          <Each of={effectiveTrace()} key={(s) => s.id}>
            {(stepAccessor) => {
              const step = () => stepAccessor();
              return (
                <View
                  testID={`msg-process-step-${step().id}`}
                  style={{
                    borderBottomWidth: 1,
                    borderBottomColor: props.palette().lineSubtle,
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(11),
                        fontWeight: "700",
                        color: traceKindColor(props.palette(), step().kind),
                        width: 58,
                        flexShrink: 0,
                        numberOfLines: 1,
                      }}
                    >
                      {traceKindLabel(props.locale(), step().kind)}
                    </Text>
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(12),
                        color: props.palette().textPrimary,
                        flex: 1,
                        minWidth: 0,
                        numberOfLines: 1,
                      }}
                    >
                      {traceTitle(step())}
                    </Text>
                    <If when={step().status}>
                      {(st) => (
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(11),
                            color: traceStatusColor(props.palette(), st()),
                            flexShrink: 0,
                            numberOfLines: 1,
                          }}
                        >
                          {traceStatusLabel(props.locale(), st())}
                        </Text>
                      )}
                    </If>
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(11),
                        color: props.palette().textFaint,
                        minWidth: 44,
                        textAlign: "right",
                        flexShrink: 0,
                        numberOfLines: 1,
                        fontVariant: ["tabular-nums"],
                      }}
                    >
                      {formatDurationMs(step().durationMs)}
                    </Text>
                  </View>
                  <TraceStepBody item={step} palette={props.palette} locale={props.locale} maxLines={6} />
                </View>
              );
            }}
          </Each>
        </View>
      </If>
    </View>
  );
}
