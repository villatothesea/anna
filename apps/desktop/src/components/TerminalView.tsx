import { computed, effect, Scroll, Text, untracked, View } from "nsh";
import { Terminal, type TerminalRef } from "nsh/base";
import type { AnnaStore } from "../client/annaClient";
import type { TerminalLogEntry, TerminalMode } from "../client/types";
import { t, type NoParamTranslationKey } from "../i18n";
import { HOVER_TRANSITION, isAppMotionReduced } from "../theme/motion";
import {
  FONT_MONO,
  FONT_SANS,
  LAYOUT_SPACE,
  resolveProjectAccent,
  SHELL_METRICS,
  SPACE,
  type NordPalette,
  type ThemeMode,
  fs,
  lh,
} from "../theme/nord";
import { SolarIcon } from "./Icons";
import {
  createSlidingTabs,
  segmentedLabelColorTransition,
  SlidingTabContent,
  SlidingTabStrip,
} from "./SlidingTabs";
import { glideScroll } from "../theme/glideScroll";

const MODE_TABS: readonly { id: TerminalMode; labelKey: NoParamTranslationKey; testID: string }[] = [
  { id: "structured", labelKey: "terminal.modeStructured", testID: "term-mode-structured" },
  { id: "pty", labelKey: "terminal.modePty", testID: "term-mode-pty" },
];

export interface TerminalViewProps {
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
}

export interface StructuredLogColumnWidths {
  readonly timeWidth: number;
  readonly tagWidth: number;
}

/**
 * Column widths for structured stream log rows (`HH:MM:SS` + `[TAG]` + message).
 * Scales with `fs(12)` so 8-char timestamps (`20:34:24`) and up to 6-char tags
 * (`[WARN]`, `[TOOL]`, `[USER]`, `[ACP]`) always stay on a single aligned line.
 */
export function getStructuredLogColumns(fontSizePx: number = fs(12)): StructuredLogColumnWidths {
  const px = Number.isFinite(fontSizePx) && fontSizePx > 0 ? fontSizePx : 12;
  return {
    timeWidth: Math.max(68, Math.ceil(px * 8 * 0.68) + 4),
    tagWidth: Math.max(54, Math.ceil(px * 6 * 0.72) + 4),
  };
}

function logTagColor(tag: TerminalLogEntry["tag"], p: NordPalette, accent: string): string {
  switch (tag) {
    case "ok":
      return p.greenText;
    case "warn":
      return p.amberText;
    case "err":
      return p.redText;
    case "acp":
    case "mcp":
      return accent;
    case "user":
      return p.textPrimary;
    default:
      return p.textSecondary;
  }
}

export function TerminalView(props: TerminalViewProps) {
  const { store } = props;
  let termRef: TerminalRef | null = null;
  let preMountChunks: Array<{ chunk: string; reset?: boolean }> = [];
  let lastCols = 120;
  let lastRows = 32;

  const proj = () => store.activeProject();
  const agent = () => store.activeAgent();
  const activeProjId = computed(() => store.activeProject().id);
  const activeAgentId = computed(() => store.activeAgent().id);
  const activeTakeover = computed(() => store.activeAgent().takeover);
  const ptyError = () => store.ptyErrorForAgent(activeAgentId());
  const ptyPending = () => store.isPtyTakeoverPending(activeAgentId());
  const accent = () => resolveProjectAccent(proj().accentIndex, props.themeMode());

  const focusTerminal = () => {
    try {
      termRef?.focus();
    } catch {
      // ignore focus errors in minimal headless hosts
    }
  };

  const flushPreMountChunks = (r: TerminalRef) => {
    if (preMountChunks.length === 0) return;
    const queued = preMountChunks;
    preMountChunks = [];
    for (const item of queued) {
      if (item.reset) r.reset();
      if (item.chunk.length > 0) r.write(item.chunk);
    }
  };

  effect(() => {
    const mode = store.terminalMode();
    const pId = activeProjId();
    const aId = activeAgentId();
    const takenOver = activeTakeover();
    if (mode !== "pty" || !takenOver) {
      termRef = null;
      preMountChunks = [];
      return;
    }

    const unsubscribe = store.registerPtyListener(pId, aId, (chunk, opts) => {
      if (!termRef) {
        if (opts?.reset) {
          preMountChunks = [{ chunk, reset: true }];
        } else if (chunk.length > 0) {
          preMountChunks.push({ chunk });
        }
        return;
      }
      if (opts?.reset) termRef.reset();
      if (chunk.length > 0) termRef.write(chunk);
    });

    if (store.isDemoMode) {
      const demoInit = untracked(() => store.activeAgent().ptyInit);
      queueMicrotask(() => {
        if (!termRef) return;
        termRef.reset();
        termRef.write(demoInit);
        focusTerminal();
      });
    } else {
      // Skip redundant terminal.attach while a fresh terminal.takeover RPC is already in flight
      // (terminal.takeover subscribes this client directly and spawns ConPTY).
      const pendingTakeover = untracked(() => store.isPtyTakeoverPending(aId));
      if (!pendingTakeover) {
        store.attachTerminal(pId, aId, lastCols, lastRows);
      }
      queueMicrotask(() => {
        focusTerminal();
      });
    }

    return () => {
      unsubscribe();
      preMountChunks = [];
      termRef = null;
      if (!store.isDemoMode) {
        store.detachTerminal(aId);
      }
    };
  });

  const modeTabs = createSlidingTabs({
    tabs: () => MODE_TABS,
    active: () => store.terminalMode(),
    onChange: (id) => store.terminalMode.set(id),
  });

  const contextMetaLabel = () => {
    const a = agent();
    const parts: string[] = [];
    if (a.code) parts.push(a.code);
    if (a.branch) parts.push(a.branch);
    const base = parts.join(" · ");
    if (!base) return "";
    return a.port ? `${base} (${a.port})` : base;
  };

  return (
    <View
      testID="terminal-view-root"
      style={{
        flex: 1,
        minHeight: 0,
        flexDirection: "column",
        backgroundColor: "transparent",
      }}
    >
      {/* Seamless Borderless Terminal Toolbar (same bgBase canvas, zero bottom divider, padding-free segmented pill tabs) */}
      <View
        testID="term-toolbar"
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: SPACE[4],
          paddingVertical: SPACE[2],
          backgroundColor: "transparent",
          gap: SPACE[3],
          flexShrink: 0,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[3], flexShrink: 1, minWidth: 0 }}>
          <View
            testID="term-mode-track"
            style={{
              flexDirection: "row",
              alignItems: "center",
              padding: 0,
              backgroundColor:
                props.palette().mode === "light"
                  ? props.palette().bgSurface
                  : props.palette().bgInput,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
              borderRadius: props.palette().radius.sm,
              overflow: "hidden",
              flexShrink: 0,
            }}
          >
            <SlidingTabStrip
              controller={modeTabs}
              variant="pill"
              testID="term-mode-strip"
              indicatorTestID="term-mode-indicator"
              indicatorColor={() => accent().color}
              indicatorStyle={{
                backgroundColor: props.palette().bgElevated,
                borderRadius: props.palette().radius.sm,
                boxShadow: props.palette().shadowCard,
              }}
              style={{
                alignItems: "stretch",
                justifyContent: "flex-start",
                gap: 0,
              }}
              itemHoverStyle={{ backgroundColor: props.palette().bgHover }}
              itemStyle={(_tab, isActive) => {
                const isZh = store.locale() === "zh";
                const zhMinWidth = Math.ceil((4 * fs(12) + SPACE[3] * 2) / SPACE[1]) * SPACE[1];
                return {
                  minWidth: isZh ? zhMinWidth : 0,
                  alignItems: "center",
                  justifyContent: "center",
                  paddingHorizontal: SPACE[3],
                  paddingVertical: 6,
                  borderRadius: props.palette().radius.sm,
                  backgroundColor:
                    isActive && modeTabs.indicator() === null
                      ? props.palette().bgElevated
                      : "transparent",
                };
              }}
              renderTab={(tab, isActive) => (
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(12),
                    lineHeight: lh(16),
                    fontWeight: "500",
                    color: isActive() ? props.palette().textPrimary : props.palette().textMuted,
                    ...segmentedLabelColorTransition(isAppMotionReduced()),
                    numberOfLines: 1,
                  }}
                >
                  {t(store.locale(), tab().labelKey)}
                </Text>
              )}
            />
          </View>

          <If when={Boolean(contextMetaLabel())}>
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(12),
                lineHeight: lh(16),
                color: props.palette().textMuted,
                numberOfLines: 1,
                flexShrink: 1,
                minWidth: 0,
              }}
            >
              {contextMetaLabel()}
            </Text>
          </If>
        </View>

        {/* Right Controls: Terminal Hook Activity Pill + Targeted Force Stop + PTY Human Takeover Toggle */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE[2], flexShrink: 0 }}>
          <If
            when={store
              .terminalHookStates()
              .some((h) => h.subAgentId === agent().id || h.projectId === proj().id)}
          >
            {() => {
              const hook = store
                .terminalHookStates()
                .find((h) => h.subAgentId === agent().id || h.projectId === proj().id);
              const stateText =
                hook?.state === "needs_input"
                  ? "终端待输入"
                  : hook?.state === "running"
                    ? "终端运行中"
                    : "终端空闲";
              const stateColor =
                hook?.state === "needs_input"
                  ? props.palette().amberText
                  : hook?.state === "running"
                    ? props.palette().accent
                    : props.palette().textMuted;
              return (
                <View
                  testID="term-hook-state-badge"
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 7,
                    paddingVertical: 3,
                    borderRadius: props.palette().radius.sm,
                    borderWidth: 1,
                    borderColor: props.palette().lineSubtle,
                  }}
                >
                  <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: stateColor }}>
                    {hook?.label ? `${hook.label} · ${stateText}` : stateText}
                  </Text>
                </View>
              );
            }}
          </If>

          <View
            role="button"
            testID="term-force-stop-btn"
            onPress={() => store.stopSubAgent(proj().id, agent().id)}
            hoverStyle={{ backgroundColor: props.palette().redTint }}
            style={{
              ...HOVER_TRANSITION,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: LAYOUT_SPACE.inlineTight,
              height: SHELL_METRICS.compactIconButtonSize,
              paddingHorizontal: SPACE[3],
              borderRadius: props.palette().radius.sm,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
              backgroundColor: props.palette().bgSurface,
              cursor: "pointer",
            }}
          >
            <SolarIcon name="stop" size={12} color={props.palette().redText} />
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(12),
                lineHeight: lh(16),
                fontWeight: "600",
                color: props.palette().redText,
                numberOfLines: 1,
              }}
            >
              {t(store.locale(), "terminal.forceStopBtn")}
            </Text>
          </View>

          <View
            role="button"
            testID="term-takeover-btn"
            onPress={() => store.toggleTakeover(proj().id, agent().id, lastCols, lastRows)}
            hoverStyle={{ opacity: 0.9 }}
            style={{
              ...HOVER_TRANSITION,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: LAYOUT_SPACE.inlineTight,
              height: SHELL_METRICS.compactIconButtonSize,
              paddingHorizontal: SPACE[3],
              borderRadius: props.palette().radius.sm,
              borderWidth: 1,
              borderColor: agent().takeover
                ? props.palette().amber
                : props.palette().lineSubtle,
              backgroundColor: agent().takeover
                ? props.palette().amber
                : props.palette().bgSurface,
              cursor: "pointer",
            }}
          >
            <SolarIcon
              name="terminal"
              size={12}
              color={agent().takeover ? props.palette().amberFg : props.palette().textSecondary}
            />
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(12),
                lineHeight: lh(16),
                fontWeight: "600",
                color: agent().takeover ? props.palette().amberFg : props.palette().textPrimary,
                numberOfLines: 1,
              }}
            >
              {ptyPending()
                ? t(store.locale(), "terminal.takeoverPending")
                : agent().takeover
                  ? t(store.locale(), "terminal.takeoverActive")
                  : t(store.locale(), "terminal.takeoverStart")}
            </Text>
          </View>
        </View>
      </View>

      {/* Body: Structured Stream OR Native nsh/base Terminal — slides in lockstep with the segmented pill */}
      <SlidingTabContent
        controller={modeTabs}
        testID="term-mode-body"
        renderContent={(mode) =>
          mode !== "pty" ? (
            <If
              when={agent().logs.length > 0}
              else={
                <View
                  testID="term-structured-empty"
                  style={{
                    flex: 1,
                    minHeight: 0,
                    alignItems: "center",
                    justifyContent: "center",
                    padding: SPACE[6],
                  }}
                >
                  <View
                    style={{
                      maxWidth: 400,
                      alignItems: "center",
                      gap: SPACE[2],
                    }}
                  >
                    <View
                      style={{
                        width: 40,
                        height: 40,
                        borderRadius: props.palette().radius.md,
                        backgroundColor: props.palette().bgSurface,
                        borderWidth: 1,
                        borderColor: props.palette().lineSubtle,
                        alignItems: "center",
                        justifyContent: "center",
                        marginBottom: SPACE[1],
                      }}
                    >
                      <SolarIcon name="terminal" size={20} color={props.palette().textMuted} />
                    </View>
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(13),
                        lineHeight: lh(18),
                        fontWeight: "600",
                        color: props.palette().textPrimary,
                        textAlign: "center",
                      }}
                    >
                      {t(store.locale(), "terminal.structuredEmptyTitle")}
                    </Text>
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(12),
                        lineHeight: lh(18),
                        color: props.palette().textMuted,
                        textAlign: "center",
                      }}
                    >
                      {t(store.locale(), "terminal.structuredEmptyDesc")}
                    </Text>
                  </View>
                </View>
              }
            >
              <Scroll {...glideScroll()} style={{ flex: 1 }} contentStyle={{ paddingHorizontal: SPACE[4], paddingVertical: SPACE[3], gap: SPACE[1] }}>
                <Each of={agent().logs} key={(l) => l.id}>
                  {(logAccessor) => {
                    const log = () => logAccessor();
                    const cols = () => getStructuredLogColumns(fs(12));
                    return (
                      <View
                        testID={`term-log-row-${log().id}`}
                        style={{
                          flexDirection: "row",
                          alignItems: "flex-start",
                          gap: SPACE[3],
                          paddingVertical: SPACE[1],
                          borderBottomWidth: 1,
                          borderBottomColor: props.palette().lineSubtle,
                        }}
                      >
                        <Text
                          testID={`term-log-ts-${log().id}`}
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(12),
                            lineHeight: lh(18),
                            color: props.palette().textFaint,
                            width: cols().timeWidth,
                            flexShrink: 0,
                            numberOfLines: 1,
                            fontVariant: ["tabular-nums"],
                          }}
                        >
                          {log().ts}
                        </Text>
                        <Text
                          testID={`term-log-tag-${log().id}`}
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(12),
                            lineHeight: lh(18),
                            fontWeight: "700",
                            width: cols().tagWidth,
                            flexShrink: 0,
                            numberOfLines: 1,
                            color: logTagColor(log().tag, props.palette(), accent().color),
                          }}
                        >
                          [{log().tag.toUpperCase()}]
                        </Text>
                        <Text
                          testID={`term-log-msg-${log().id}`}
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(12),
                            lineHeight: lh(18),
                            color: props.palette().textBody,
                            flex: 1,
                            minWidth: 0,
                            userSelect: "text",
                          }}
                        >
                          {log().msg}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </Scroll>
            </If>
          ) : (
            <If
              when={agent().takeover}
              else={
                <View
                  testID="term-pty-standby"
                  style={{
                    flex: 1,
                    minHeight: 0,
                    alignItems: "center",
                    justifyContent: "center",
                    padding: SPACE[6],
                  }}
                >
                  <View
                    style={{
                      maxWidth: 400,
                      alignItems: "center",
                      gap: SPACE[2],
                    }}
                  >
                    <View
                      style={{
                        width: 40,
                        height: 40,
                        borderRadius: props.palette().radius.md,
                        backgroundColor: props.palette().bgSurface,
                        borderWidth: 1,
                        borderColor: props.palette().lineSubtle,
                        alignItems: "center",
                        justifyContent: "center",
                        marginBottom: SPACE[1],
                      }}
                    >
                      <SolarIcon name="terminal" size={20} color={props.palette().textMuted} />
                    </View>
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(13),
                        lineHeight: lh(18),
                        fontWeight: "600",
                        color: props.palette().textPrimary,
                        textAlign: "center",
                      }}
                    >
                      {t(store.locale(), "terminal.ptyStandbyTitle")}
                    </Text>
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(12),
                        lineHeight: lh(18),
                        color: props.palette().textMuted,
                        textAlign: "center",
                      }}
                    >
                      {t(store.locale(), "terminal.ptyStandbyDesc")}
                    </Text>
                    <If when={Boolean(ptyError())}>
                      <View
                        testID="term-pty-error-banner"
                        style={{
                          width: "100%",
                          marginTop: SPACE[2],
                          paddingHorizontal: SPACE[3],
                          paddingVertical: SPACE[2],
                          borderRadius: props.palette().radius.sm,
                          backgroundColor: props.palette().redTint,
                          flexDirection: "row",
                          alignItems: "flex-start",
                          gap: SPACE[2],
                        }}
                      >
                        <View style={{ paddingTop: 2, flexShrink: 0 }}>
                          <SolarIcon name="danger-triangle" size={14} color={props.palette().redText} />
                        </View>
                        <Text
                          testID="term-pty-error-text"
                          style={{
                            flex: 1,
                            minWidth: 0,
                            fontFamily: FONT_SANS,
                            fontSize: fs(12),
                            lineHeight: lh(17),
                            color: props.palette().redText,
                            userSelect: "text",
                          }}
                        >
                          {ptyError() ?? ""}
                        </Text>
                        <View
                          role="button"
                          testID="term-pty-error-dismiss"
                          accessibilityLabel={t(store.locale(), "terminal.ptyErrorDismiss")}
                          onPress={() => store.clearPtyError(activeAgentId())}
                          hoverStyle={{ opacity: 0.7 }}
                          style={{ padding: 2, cursor: "pointer", flexShrink: 0 }}
                        >
                          <SolarIcon name="close" size={12} color={props.palette().redText} />
                        </View>
                      </View>
                    </If>
                    <View
                      role="button"
                      testID="term-pty-empty-takeover-btn"
                      onPress={() => store.toggleTakeover(proj().id, agent().id, lastCols, lastRows)}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={{
                        ...HOVER_TRANSITION,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: SPACE[2],
                        height: SHELL_METRICS.iconButtonSize,
                        paddingHorizontal: SPACE[4],
                        marginTop: SPACE[2],
                        borderRadius: props.palette().radius.sm,
                        borderWidth: 1,
                        borderColor: props.palette().lineDefault,
                        backgroundColor: props.palette().bgSurface,
                        cursor: "pointer",
                      }}
                    >
                      <SolarIcon name="terminal" size={14} color={props.palette().textSecondary} />
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(12),
                          lineHeight: lh(16),
                          fontWeight: "600",
                          color: props.palette().textPrimary,
                          numberOfLines: 1,
                        }}
                      >
                        {ptyPending()
                          ? t(store.locale(), "terminal.takeoverPending")
                          : t(store.locale(), "terminal.takeoverStart")}
                      </Text>
                    </View>
                  </View>
                </View>
              }
            >
              <View
                onPress={focusTerminal}
                style={{ flex: 1, minHeight: 0, paddingHorizontal: SPACE[4], paddingVertical: SPACE[2] }}
              >
                <If when={Boolean(ptyError())}>
                  <View
                    testID="term-pty-error-banner"
                    style={{
                      marginBottom: SPACE[2],
                      paddingHorizontal: SPACE[3],
                      paddingVertical: SPACE[2],
                      borderRadius: props.palette().radius.sm,
                      backgroundColor: props.palette().redTint,
                      flexDirection: "row",
                      alignItems: "flex-start",
                      gap: SPACE[2],
                    }}
                  >
                    <View style={{ paddingTop: 2, flexShrink: 0 }}>
                      <SolarIcon name="danger-triangle" size={14} color={props.palette().redText} />
                    </View>
                    <Text
                      testID="term-pty-error-text"
                      style={{
                        flex: 1,
                        minWidth: 0,
                        fontFamily: FONT_SANS,
                        fontSize: fs(12),
                        lineHeight: lh(17),
                        color: props.palette().redText,
                        userSelect: "text",
                      }}
                    >
                      {ptyError() ?? ""}
                    </Text>
                    <View
                      role="button"
                      testID="term-pty-error-dismiss"
                      accessibilityLabel={t(store.locale(), "terminal.ptyErrorDismiss")}
                      onPress={() => store.clearPtyError(activeAgentId())}
                      hoverStyle={{ opacity: 0.7 }}
                      style={{ padding: 2, cursor: "pointer", flexShrink: 0 }}
                    >
                      <SolarIcon name="close" size={12} color={props.palette().redText} />
                    </View>
                  </View>
                </If>
                <Terminal
                  ref={(r) => {
                    termRef = r;
                    if (store.isDemoMode) {
                      r.reset();
                      r.write(untracked(() => store.activeAgent().ptyInit));
                    } else {
                      flushPreMountChunks(r);
                    }
                    queueMicrotask(() => {
                      if (termRef === r) focusTerminal();
                    });
                  }}
                  testID="native-pty-terminal"
                  fontFamily={FONT_MONO}
                  fontSize={fs(12)}
                  lineHeight={18}
                  scrollback={2000}
                  cursorStyle={{ backgroundColor: accent().color }}
                  onData={(e) => store.sendTerminalInput(proj().id, agent().id, e.data)}
                  onResize={(e) => {
                    if (e.cols > 0 && e.rows > 0) {
                      lastCols = e.cols;
                      lastRows = e.rows;
                      if (!store.isDemoMode) {
                        store.resizeTerminal(agent().id, e.cols, e.rows);
                      }
                    }
                  }}
                  style={{
                    flex: 1,
                    backgroundColor: props.palette().bgBase,
                  }}
                />
              </View>
            </If>
          )
        }
      />
    </View>
  );
}
