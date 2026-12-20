import { computed, effect, Overlay, Scroll, signal, Text, untracked, View } from "nsh";
import type { InputRef, ScrollRef, ViewRef } from "nsh";
import { Input, Tooltip } from "nsh/base";
import type { AnnaStore } from "../client/annaClient";
import { CLI_DISPLAY_NAME } from "../client/defaults";
import {
  formatSideBringBackQuote,
  SIDE_THREAD_LIMITS,
  type SideMessageDTO,
  type SideThreadDrawerMode,
  type SideThreadDTO,
  type SideThreadModelOverride,
  type SideThreadStreamingOverlay,
} from "../client/sideThreadStore";
import type { CliDriverId, ModelSpec } from "../client/types";
import { formatModelSelectionSummary } from "../../../../packages/shared/src/model-display";
import { t, type Locale } from "../i18n";
import { glideScroll } from "../theme/glideScroll";
import { HOVER_TRANSITION } from "../theme/motion";
import {
  floatingSurfaceStyle,
  FONT_MONO,
  FONT_SANS,
  fs,
  lh,
  type NordPalette,
  type ThemeMode,
} from "../theme/nord";
import { AnnaSpinner } from "./AnnaSpinner";
import { ProviderLogo, SolarIcon } from "./Icons";
import { MarkdownMessage } from "./MarkdownMessage";

export type SidePillTone = "streaming" | "replied" | "error" | "idle";

export interface SidePillSummary {
  label: string;
  tone: SidePillTone;
  count: number;
}

/**
 * Computes the compact Composer-top minimized pill label and status tone for active `/side` threads.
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

function isDefaultSideTitle(thread: SideThreadDTO): boolean {
  const title = thread.title.trim();
  return title === `Side #${thread.slotIndex}` || title === `旁白 #${thread.slotIndex}`;
}

export interface SideThreadDrawerProps {
  store: AnnaStore;
  mode: () => SideThreadDrawerMode;
  threads: () => SideThreadDTO[];
  activeThread: () => SideThreadDTO | null;
  activeStream: () => SideThreadStreamingOverlay | null;
  error: () => string | null;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  locale: () => Locale;
  basePath: () => string | undefined;
  visible: () => boolean;
  onSelectThread: (threadId: string) => void;
  onCreateThread: (override?: SideThreadModelOverride | null) => void;
  onSend: (input: {
    threadId: string;
    text: string;
    includeParentContext: boolean;
    cliDriver?: CliDriverId;
    modelId?: string;
  }) => void;
  onSelectModel?: (threadId: string, override: SideThreadModelOverride | null) => void;
  activeModelOverride?: () => SideThreadModelOverride | null;
  onCancel: (threadId: string) => void;
  onCloseThread: (threadId: string) => void;
  onMinimize: () => void;
  onExpand: () => void;
  onBringBack: (text: string, senderLabel: string) => void;
  onDismissError: () => void;
  registerFocusInput?: (focusFn: (() => void) | null) => void;
}

/**
 * Ephemeral `/side` pure-chat floating drawer & minimized pill anchored directly above
 * ChatView's Composer. Leaves LeftSidebar and RightPane completely untouched.
 */
export function SideThreadDrawer(props: SideThreadDrawerProps) {
  const sideDraft = signal("");
  const includeParentContext = signal(false);
  const modelPopoverOpen = signal(false);
  const pendingModelOverride = signal<SideThreadModelOverride | null>(null);
  let modelBtnRef: ViewRef | null = null;
  let scrollRef: ScrollRef | null = null;

  const activeOverride = computed<SideThreadModelOverride | null>(() => {
    const cur = props.activeThread();
    if (!cur) return pendingModelOverride();
    if (props.activeModelOverride) return props.activeModelOverride();
    return props.store.sideThreadModelOverrides()[cur.id] ?? null;
  });

  const resolveModelLabel = (cli: CliDriverId, modelId: string | null | undefined): string => {
    const prov = props.store.providerById(cli);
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
    const sel = props.store.activeModelSelection();
    return resolveModelLabel(sel.cli, sel.modelId);
  });

  const capsuleModelLabel = computed<string>(() => {
    const ov = activeOverride();
    if (!ov) return t(props.locale(), "sideThread.modelFollowMain");
    return resolveModelLabel(ov.cliDriver, ov.modelId);
  });

  const selectableProviders = computed(() =>
    props.store
      .enabledProviders()
      .map((prov) => ({
        prov,
        models: prov.models.filter((m: ModelSpec) => m.visibleInPicker !== false),
      }))
      .filter((entry) => entry.models.length > 0),
  );

  const handlePickModel = (override: SideThreadModelOverride | null) => {
    modelPopoverOpen.set(false);
    const cur = untracked(props.activeThread);
    if (!cur) {
      pendingModelOverride.set(override);
      return;
    }
    if (cur.status === "streaming") return;
    if (props.onSelectModel) {
      props.onSelectModel(cur.id, override);
    } else {
      void props.store.setSideThreadModelOverride(cur.id, override);
    }
  };

  const pillSummary = computed<SidePillSummary | null>(() =>
    resolveSidePillSummary(props.threads(), props.activeThread(), props.locale()),
  );

  const activeMessages = computed<SideMessageDTO[]>(() => props.activeThread()?.messages ?? []);

  const isActiveStreaming = computed<boolean>(() => {
    const cur = props.activeThread();
    if (!cur) return false;
    return cur.status === "streaming" || Boolean(props.activeStream()?.text);
  });

  const activeStreamText = computed<string>(() => props.activeStream()?.text ?? "");

  const latestReply = computed<SideMessageDTO | null>(() =>
    findLatestBringBackReply(props.activeThread()),
  );

  const canCreateMore = computed<boolean>(
    () => props.threads().length < SIDE_THREAD_LIMITS.maxThreadsPerParent,
  );

  const bannerError = computed<string | null>(
    () => props.error() || props.activeThread()?.lastError || null,
  );

  // Scroll drawer message list to bottom whenever new messages or live delta chunks arrive
  effect(() => {
    if (props.mode() !== "expanded") return;
    const msgLen = activeMessages().length;
    const streamLen = activeStreamText().length;
    const tid = props.activeThread()?.id ?? "";
    if (!tid && msgLen === 0 && streamLen === 0) return;
    queueMicrotask(() => {
      try {
        scrollRef?.scrollTo({ y: 999_999, animated: false });
      } catch {
        // scroll ref may be unmounted during rapid close
      }
    });
  });

  const handleBringBackText = (rawText: string) => {
    const cur = untracked(props.activeThread);
    const cleaned = formatSideBringBackQuote(rawText);
    if (!cleaned) return;
    const slot = cur?.slotIndex ?? 1;
    const senderLabel = t(untracked(props.locale), "sideThread.quoteSender", { slot });
    props.onBringBack(cleaned, senderLabel);
  };

  const handleSideSend = () => {
    const cur = untracked(props.activeThread);
    if (!cur || cur.status === "streaming") return;
    const text = untracked(sideDraft).trim();
    if (!text) return;
    const ov = untracked(activeOverride);
    sideDraft.set("");
    props.onSend({
      threadId: cur.id,
      text,
      includeParentContext: untracked(includeParentContext),
      ...(ov ? { cliDriver: ov.cliDriver, modelId: ov.modelId } : {}),
    });
  };

  return (
    <View
      testID="side-drawer-host"
      style={{
        width: "100%",
        maxWidth: 800,
      }}
    >
      {/* Minimized Pill on top edge of Composer */}
      <If when={props.mode() === "minimized" && Boolean(pillSummary())}>
        <View
          testID="side-drawer-pill-row"
          style={{
            flexDirection: "row",
            alignItems: "center",
            marginBottom: 6,
          }}
        >
          <View
            role="button"
            testID="side-drawer-pill"
            accessibilityLabel={t(props.locale(), "sideThread.pillExpandA11y")}
            onPress={() => props.onExpand()}
            hoverStyle={{
              backgroundColor: props.palette().bgHover,
              borderColor: props.palette().accentBar,
            }}
            style={{
              ...HOVER_TRANSITION,
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: props.palette().radius.pill,
              backgroundColor:
                pillSummary()?.tone === "streaming"
                  ? props.palette().accentTint
                  : pillSummary()?.tone === "error"
                    ? props.palette().redTint
                    : props.palette().mode === "light"
                      ? props.palette().bgFloatingPane
                      : props.palette().bgElevated,
              borderWidth: 1,
              borderColor:
                pillSummary()?.tone === "streaming"
                  ? props.palette().accentBar
                  : pillSummary()?.tone === "error"
                    ? props.palette().red
                    : props.palette().lineDefault,
              boxShadow: props.palette().shadowCard,
              cursor: "pointer",
            }}
          >
            <If
              when={pillSummary()?.tone === "streaming"}
              else={
                <View
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: props.palette().radius.pill,
                    backgroundColor:
                      pillSummary()?.tone === "error"
                        ? props.palette().red
                        : pillSummary()?.tone === "replied"
                          ? props.palette().green
                          : props.palette().textFaint,
                    flexShrink: 0,
                  }}
                />
              }
            >
              <AnnaSpinner size={11} active={() => props.visible() && props.mode() === "minimized"} />
            </If>
            <Text
              testID="side-drawer-pill-label"
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(12),
                fontWeight: "600",
                color:
                  pillSummary()?.tone === "error"
                    ? props.palette().redText
                    : props.palette().textPrimary,
                numberOfLines: 1,
              }}
            >
              {pillSummary()?.label ?? ""}
            </Text>
            <If when={(pillSummary()?.count ?? 0) > 1}>
              <Text
                testID="side-drawer-pill-count"
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(11),
                  color: props.palette().accentText,
                  fontVariant: ["tabular-nums"],
                }}
              >
                ×{pillSummary()?.count ?? 0}
              </Text>
            </If>
            <SolarIcon name="chevron-up" size={11} color={props.palette().textMuted} />
          </View>
        </View>
      </If>

      {/* Expanded Floating Drawer Card directly above Composer */}
      <If when={props.mode() === "expanded"}>
        <View
          testID="side-drawer-card"
          style={{
            width: "100%",
            marginBottom: 8,
            backgroundColor:
              props.palette().mode === "light"
                ? props.palette().bgFloatingPane
                : props.palette().bgElevated,
            borderWidth: 1,
            borderColor: props.palette().lineDefault,
            borderRadius: props.palette().radius.lg,
            boxShadow: props.palette().shadowCard,
            flexDirection: "column",
          }}
        >
          {/* Drawer Top Bar: `/side` brand + #1/#2/+ parallel thread capsules + minimize / close */}
          <View
            testID="side-drawer-header"
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderBottomWidth: 1,
              borderBottomColor: props.palette().lineSubtle,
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
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingRight: 2,
                  flexShrink: 0,
                }}
              >
                <SolarIcon name="chat" size={12} color={props.palette().accentText} />
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(11),
                    fontWeight: "600",
                    color: props.palette().accentText,
                  }}
                >
                  {t(props.locale(), "sideThread.entryLabel")}
                </Text>
              </View>

              <Each of={props.threads()} key={(th) => th.id}>
                {(thAcc) => (
                  <SideThreadTabPill
                    thread={thAcc}
                    active={() => props.activeThread()?.id === thAcc().id}
                    visible={() => props.visible() && props.mode() === "expanded"}
                    palette={props.palette}
                    locale={props.locale}
                    onSelect={() => props.onSelectThread(thAcc().id)}
                    onClose={() => props.onCloseThread(thAcc().id)}
                  />
                )}
              </Each>

              {/* `+` New Parallel Side Thread Button */}
              <View
                role="button"
                testID="side-drawer-new-btn"
                accessibilityLabel={t(props.locale(), "sideThread.newThreadA11y")}
                accessibilityState={{ disabled: !canCreateMore() }}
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
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                      {t(props.locale(), "sideThread.newThreadA11y")}
                    </Text>
                  </Tooltip>
                }
                onPress={() => {
                  if (canCreateMore()) {
                    const ov = untracked(pendingModelOverride);
                    pendingModelOverride.set(null);
                    props.onCreateThread(ov);
                  }
                }}
                hoverStyle={canCreateMore() ? { backgroundColor: props.palette().bgHover } : undefined}
                style={{
                  ...HOVER_TRANSITION,
                  width: 22,
                  height: 22,
                  borderRadius: props.palette().radius.pill,
                  borderWidth: 1,
                  borderColor: props.palette().lineSubtle,
                  backgroundColor: props.palette().bgSurface,
                  alignItems: "center",
                  justifyContent: "center",
                  opacity: canCreateMore() ? 1 : 0.4,
                  cursor: canCreateMore() ? "pointer" : "default",
                  flexShrink: 0,
                }}
              >
                <SolarIcon name="plus" size={11} color={props.palette().textSecondary} />
              </View>
            </View>

            {/* Right: mini model switcher capsule + active title preview + minimize + burn-close */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
              <If when={Boolean(props.activeThread()) && !isDefaultSideTitle(props.activeThread()!)}>
                <Text
                  testID="side-drawer-active-title"
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    color: props.palette().textMuted,
                    maxWidth: 120,
                    numberOfLines: 1,
                    marginRight: 2,
                  }}
                >
                  {props.activeThread()?.title ?? ""}
                </Text>
              </If>

              {/* Restrained Mini Model Switcher Capsule (defaults to Follow Main Agent, per-thread override) */}
              <View
                ref={(el) => {
                  modelBtnRef = el;
                }}
                role="button"
                testID="side-drawer-model-btn"
                accessibilityLabel={t(props.locale(), "sideThread.modelSwitchA11y")}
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
                  gap: 4,
                  height: 22,
                  maxWidth: 148,
                  paddingHorizontal: 7,
                  borderRadius: props.palette().radius.pill,
                  borderWidth: 1,
                  borderColor: activeOverride()
                    ? props.palette().accentBar
                    : props.palette().lineSubtle,
                  backgroundColor: activeOverride()
                    ? props.palette().accentTint
                    : props.palette().bgSurface,
                  opacity: isActiveStreaming() ? 0.55 : 1,
                  cursor: isActiveStreaming() ? "default" : "pointer",
                  flexShrink: 0,
                }}
              >
                <If when={activeOverride() !== null}>
                  <ProviderLogo id={activeOverride()!.cliDriver} size={11} />
                </If>
                <Text
                  testID="side-drawer-model-label"
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(10.5),
                    fontWeight: activeOverride() ? "600" : "500",
                    color: activeOverride()
                      ? props.palette().accentText
                      : props.palette().textSecondary,
                    numberOfLines: 1,
                    flexShrink: 1,
                  }}
                >
                  {capsuleModelLabel()}
                </Text>
                <SolarIcon name="chevron-down" size={9} color={props.palette().textMuted} />
              </View>

              <If when={modelPopoverOpen()}>
                <Overlay
                  anchor={modelBtnRef}
                  placement="top"
                  align="end"
                  offset={6}
                  onPressOutside={() => modelPopoverOpen.set(false)}
                  onCancel={() => modelPopoverOpen.set(false)}
                >
                  <View
                    testID="side-drawer-model-popover"
                    style={{
                      width: 268,
                      ...floatingSurfaceStyle(props.palette()),
                      borderRadius: props.palette().radius.md,
                      padding: 6,
                      gap: 4,
                    }}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        paddingHorizontal: 6,
                        paddingVertical: 2,
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(10.5),
                          fontWeight: "700",
                          color: props.palette().textMuted,
                        }}
                      >
                        {t(props.locale(), "sideThread.modelPopoverTitle")}
                      </Text>
                    </View>

                    {/* Default option: Follow Main Agent */}
                    <View
                      role="button"
                      testID="side-drawer-model-follow-main"
                      accessibilityState={{ selected: activeOverride() === null }}
                      onPress={() => handlePickModel(null)}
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
                        backgroundColor:
                          activeOverride() === null
                            ? props.palette().bgActive
                            : "transparent",
                        cursor: "pointer",
                      }}
                    >
                      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: fs(11.5),
                            fontWeight: activeOverride() === null ? "600" : "500",
                            color: props.palette().textPrimary,
                          }}
                        >
                          {t(props.locale(), "sideThread.modelFollowMain")}
                        </Text>
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(10),
                            color: props.palette().textMuted,
                            numberOfLines: 1,
                          }}
                        >
                          {t(props.locale(), "sideThread.modelFollowMainHint", {
                            model: mainAgentModelLabel(),
                          })}
                        </Text>
                      </View>
                      <If when={activeOverride() === null}>
                        <SolarIcon name="check" size={12} color={props.palette().accentText} />
                      </If>
                    </View>

                    <View
                      style={{
                        height: 1,
                        backgroundColor: props.palette().lineSubtle,
                        marginVertical: 2,
                      }}
                    />

                    <Scroll
                      {...glideScroll()}
                      style={{ maxHeight: 230 }}
                      contentStyle={{ gap: 6, paddingBottom: 2 }}
                    >
                      <Each of={selectableProviders()} key={(entry) => entry.prov.id}>
                        {(entryAcc) => (
                          <View style={{ gap: 2 }}>
                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 5,
                                paddingHorizontal: 6,
                                paddingTop: 2,
                              }}
                            >
                              <ProviderLogo id={entryAcc().prov.id} size={11} />
                              <Text
                                style={{
                                  fontFamily: FONT_MONO,
                                  fontSize: fs(10),
                                  fontWeight: "700",
                                  color: props.palette().textMuted,
                                }}
                              >
                                {CLI_DISPLAY_NAME[entryAcc().prov.id] ?? entryAcc().prov.id}
                              </Text>
                            </View>
                            <Each of={entryAcc().models} key={(m) => m.id}>
                              {(modelAcc) => {
                                const isChosen = () => {
                                  const ov = activeOverride();
                                  return (
                                    ov !== null &&
                                    ov.cliDriver === entryAcc().prov.id &&
                                    ov.modelId === modelAcc().id
                                  );
                                };
                                return (
                                  <View
                                    role="button"
                                    testID={`side-drawer-model-opt-${entryAcc().prov.id}-${modelAcc().id}`}
                                    accessibilityState={{ selected: isChosen() }}
                                    onPress={() =>
                                      handlePickModel({
                                        cliDriver: entryAcc().prov.id,
                                        modelId: modelAcc().id,
                                      })
                                    }
                                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                    style={{
                                      ...HOVER_TRANSITION,
                                      flexDirection: "row",
                                      alignItems: "center",
                                      justifyContent: "space-between",
                                      gap: 6,
                                      paddingHorizontal: 8,
                                      paddingVertical: 5,
                                      borderRadius: props.palette().radius.sm,
                                      backgroundColor: isChosen()
                                        ? props.palette().accentTint
                                        : "transparent",
                                      cursor: "pointer",
                                    }}
                                  >
                                    <Text
                                      style={{
                                        fontFamily: FONT_SANS,
                                        fontSize: fs(11.5),
                                        fontWeight: isChosen() ? "600" : "500",
                                        color: isChosen()
                                          ? props.palette().accentText
                                          : props.palette().textPrimary,
                                        numberOfLines: 1,
                                        flex: 1,
                                        minWidth: 0,
                                      }}
                                    >
                                      {modelAcc().label || modelAcc().id}
                                    </Text>
                                    <If when={isChosen()}>
                                      <SolarIcon name="check" size={11} color={props.palette().accentText} />
                                    </If>
                                  </View>
                                );
                              }}
                            </Each>
                          </View>
                        )}
                      </Each>
                    </Scroll>
                  </View>
                </Overlay>
              </If>

              <View
                role="button"
                testID="side-drawer-minimize-btn"
                accessibilityLabel={t(props.locale(), "sideThread.minimizeA11y")}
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
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                      {t(props.locale(), "sideThread.minimizeA11y")}
                    </Text>
                  </Tooltip>
                }
                onPress={() => props.onMinimize()}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  width: 22,
                  height: 22,
                  borderRadius: props.palette().radius.sm,
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                }}
              >
                <SolarIcon name="minimize" size={11} color={props.palette().textSecondary} />
              </View>

              <If when={props.activeThread()}>
                {(activeAcc) => (
                  <View
                    role="button"
                    testID="side-drawer-close-btn"
                    accessibilityLabel={t(props.locale(), "sideThread.closeThreadA11y")}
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
                        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                          {t(props.locale(), "sideThread.closeThreadA11y")}
                        </Text>
                      </Tooltip>
                    }
                    onPress={() => props.onCloseThread(activeAcc().id)}
                    hoverStyle={{ backgroundColor: props.palette().redTint }}
                    style={{
                      ...HOVER_TRANSITION,
                      width: 22,
                      height: 22,
                      borderRadius: props.palette().radius.sm,
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                    }}
                  >
                    <SolarIcon name="close" size={11} color={props.palette().textSecondary} />
                  </View>
                )}
              </If>
            </View>
          </View>

          {/* Optional Error Strip */}
          <If when={bannerError()}>
            {(errAcc) => (
              <View
                testID="side-drawer-error"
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
                    fontSize: fs(11),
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
                  testID="side-drawer-error-dismiss"
                  onPress={() => props.onDismissError()}
                  hoverStyle={{ opacity: 0.75 }}
                  style={{ padding: 2, cursor: "pointer", flexShrink: 0 }}
                >
                  <SolarIcon name="close" size={10} color={props.palette().redText} />
                </View>
              </View>
            )}
          </If>

          {/* Bounded Scrollable Transcript Area */}
          <Scroll
            ref={(el) => {
              scrollRef = el;
            }}
            {...glideScroll()}
            testID="side-drawer-scroll"
            style={{
              maxHeight: 248,
              minHeight: 84,
              width: "100%",
            }}
            contentStyle={{
              paddingHorizontal: 12,
              paddingVertical: 10,
              gap: 10,
            }}
          >
            <If when={activeMessages().length === 0 && !isActiveStreaming()}>
              <View
                testID="side-drawer-empty"
                style={{
                  paddingVertical: 14,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(12),
                    color: props.palette().textFaint,
                    textAlign: "center",
                  }}
                >
                  {t(props.locale(), "sideThread.emptyHint")}
                </Text>
              </View>
            </If>

            <Each of={activeMessages()} key={(m) => m.id}>
              {(msgAcc) => (
                <SideDrawerMessageRow
                  msg={msgAcc}
                  store={props.store}
                  palette={props.palette}
                  themeMode={props.themeMode}
                  locale={props.locale}
                  basePath={props.basePath}
                  onBringBack={(txt) => handleBringBackText(txt)}
                />
              )}
            </Each>

            {/* Live Streaming Assistant Delta Bubble */}
            <If when={isActiveStreaming()}>
              <View
                testID="side-drawer-streaming"
                style={{
                  flexDirection: "column",
                  gap: 6,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  borderRadius: props.palette().radius.md,
                  backgroundColor: props.palette().bgSurface,
                  borderWidth: 1,
                  borderColor: props.palette().lineSubtle,
                }}
              >
                <If
                  when={activeStreamText().length > 0}
                  else={
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <AnnaSpinner
                        size={11}
                        active={() => props.visible() && props.mode() === "expanded"}
                      />
                      <Text
                        testID="side-drawer-thinking"
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(12),
                          color: props.palette().textMuted,
                        }}
                      >
                        {t(props.locale(), "sideThread.thinking")}
                      </Text>
                    </View>
                  }
                >
                  <MarkdownMessage
                    testID="side-drawer-streaming-md"
                    markdown={activeStreamText}
                    store={props.store}
                    palette={props.palette}
                    themeMode={props.themeMode}
                    locale={props.locale}
                    basePath={props.basePath}
                  />
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                    <AnnaSpinner
                      size={10}
                      active={() => props.visible() && props.mode() === "expanded"}
                    />
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(11),
                        color: props.palette().textFaint,
                      }}
                    >
                      {t(props.locale(), "sideThread.pillStreaming")}
                    </Text>
                  </View>
                </If>
              </View>
            </If>
          </Scroll>

          {/* Compact Input & Controls Footer */}
          <View
            testID="side-drawer-footer"
            style={{
              flexDirection: "column",
              gap: 6,
              paddingHorizontal: 10,
              paddingTop: 7,
              paddingBottom: 8,
              borderTopWidth: 1,
              borderTopColor: props.palette().lineSubtle,
            }}
          >
            {/* Options row: optional main context summary toggle + quick "Bring back" latest conclusion */}
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <View
                role="button"
                testID="side-drawer-context-toggle"
                accessibilityState={{ checked: includeParentContext() }}
                onPress={() => includeParentContext.update((v) => !v)}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={{
                  ...HOVER_TRANSITION,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingHorizontal: 6,
                  paddingVertical: 2,
                  borderRadius: props.palette().radius.sm,
                  cursor: "pointer",
                }}
              >
                <SolarIcon
                  name={includeParentContext() ? "check-square" : "square-outline"}
                  size={12}
                  color={
                    includeParentContext()
                      ? props.palette().accentText
                      : props.palette().textMuted
                  }
                />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    color: includeParentContext()
                      ? props.palette().textPrimary
                      : props.palette().textMuted,
                  }}
                >
                  {t(props.locale(), "sideThread.includeParentContext")}
                </Text>
              </View>

              <If when={latestReply()}>
                {(replyAcc) => (
                  <View
                    role="button"
                    testID="side-drawer-bring-back-latest"
                    accessibilityLabel={t(props.locale(), "sideThread.bringBackA11y")}
                    onPress={() => handleBringBackText(replyAcc().text)}
                    hoverStyle={{
                      backgroundColor: props.palette().accentTint,
                      borderColor: props.palette().accentBar,
                    }}
                    style={{
                      ...HOVER_TRANSITION,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      paddingHorizontal: 8,
                      paddingVertical: 3,
                      borderRadius: props.palette().radius.sm,
                      backgroundColor: props.palette().bgSurface,
                      borderWidth: 1,
                      borderColor: props.palette().lineDefault,
                      cursor: "pointer",
                    }}
                  >
                    <SolarIcon name="arrow-left" size={11} color={props.palette().accentText} />
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(11),
                        fontWeight: "600",
                        color: props.palette().accentText,
                      }}
                    >
                      {t(props.locale(), "sideThread.bringBack")}
                    </Text>
                  </View>
                )}
              </If>
            </View>

            {/* Input + Send / Stop */}
            <View
              style={{
                flexDirection: "row",
                alignItems: "flex-end",
                gap: 8,
                paddingHorizontal: 8,
                paddingVertical: 5,
                borderRadius: props.palette().radius.md,
                backgroundColor: props.palette().bgSurface,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
              }}
            >
              <Input
                ref={(el) => {
                  props.registerFocusInput?.(el ? () => el.focus() : null);
                }}
                testID="side-drawer-input"
                multiline
                value={sideDraft()}
                placeholder={t(props.locale(), "sideThread.inputPlaceholder")}
                submitBehavior="submit"
                onChange={(e) => sideDraft.set(e.value)}
                onSubmit={handleSideSend}
                style={{
                  flex: 1,
                  minWidth: 0,
                  fontFamily: FONT_SANS,
                  fontSize: fs(13),
                  lineHeight: lh(20),
                  color: props.palette().textPrimary,
                  placeholderColor: props.palette().textFaint,
                  caretColor: props.palette().accentBar,
                  minHeight: lh(20),
                  maxHeight: lh(20) * 3,
                  backgroundColor: "transparent",
                  borderWidth: 0,
                }}
              />

              <If
                when={isActiveStreaming()}
                else={
                  <View
                    role="button"
                    testID="side-drawer-send-btn"
                    accessibilityLabel={t(props.locale(), "sideThread.sendA11y")}
                    accessibilityState={{ disabled: sideDraft().trim().length === 0 }}
                    onPress={handleSideSend}
                    hoverStyle={sideDraft().trim().length > 0 ? { opacity: 0.9 } : undefined}
                    style={{
                      ...HOVER_TRANSITION,
                      width: 26,
                      height: 26,
                      borderRadius: props.palette().radius.sm,
                      backgroundColor:
                        sideDraft().trim().length > 0
                          ? props.palette().accent
                          : props.palette().bgHover,
                      alignItems: "center",
                      justifyContent: "center",
                      opacity: sideDraft().trim().length > 0 ? 1 : 0.5,
                      cursor: sideDraft().trim().length > 0 ? "pointer" : "default",
                      flexShrink: 0,
                    }}
                  >
                    <SolarIcon
                      name="arrow-up"
                      size={13}
                      color={
                        sideDraft().trim().length > 0
                          ? props.palette().accentFg
                          : props.palette().textFaint
                      }
                    />
                  </View>
                }
              >
                <View
                  role="button"
                  testID="side-drawer-stop-btn"
                  accessibilityLabel={t(props.locale(), "sideThread.stopA11y")}
                  onPress={() => {
                    const cur = untracked(props.activeThread);
                    if (cur) props.onCancel(cur.id);
                  }}
                  hoverStyle={{ opacity: 0.9 }}
                  style={{
                    ...HOVER_TRANSITION,
                    width: 26,
                    height: 26,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor: props.palette().red,
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                    flexShrink: 0,
                  }}
                >
                  <SolarIcon name="stop" size={11} color="#FFFFFF" />
                </View>
              </If>
            </View>
          </View>
        </View>
      </If>
    </View>
  );
}

function SideThreadTabPill(props: {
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

  return (
    <View
      testID={`side-drawer-tab-wrap-${props.thread().id}`}
      style={{
        flexDirection: "row",
        alignItems: "center",
        borderRadius: props.palette().radius.pill,
        backgroundColor: props.active()
          ? props.palette().accentTint
          : props.palette().bgSurface,
        borderWidth: 1,
        borderColor: props.active()
          ? props.palette().accentBar
          : props.palette().lineSubtle,
        flexShrink: 0,
      }}
    >
      <View
        role="button"
        testID={`side-drawer-tab-${props.thread().id}`}
        onPress={props.onSelect}
        hoverStyle={{ opacity: 0.88 }}
        style={{
          ...HOVER_TRANSITION,
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingLeft: 8,
          paddingRight: 4,
          paddingVertical: 3,
          cursor: "pointer",
        }}
      >
        <If
          when={isStreaming()}
          else={
            <View
              style={{
                width: 5,
                height: 5,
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
          <AnnaSpinner size={9} active={props.visible} />
        </If>
        <Text
          style={{
            fontFamily: FONT_MONO,
            fontSize: fs(11),
            fontWeight: props.active() ? "600" : "400",
            fontVariant: ["tabular-nums"],
            color: props.active()
              ? props.palette().textPrimary
              : props.palette().textSecondary,
          }}
        >
          #{props.thread().slotIndex}
        </Text>
      </View>

      <View
        role="button"
        testID={`side-drawer-tab-close-${props.thread().id}`}
        accessibilityLabel={t(props.locale(), "sideThread.closeThreadA11y")}
        onPress={props.onClose}
        hoverStyle={{ opacity: 0.7 }}
        style={{
          ...HOVER_TRANSITION,
          paddingLeft: 2,
          paddingRight: 6,
          paddingVertical: 3,
          alignItems: "center",
          justifyContent: "center",
          cursor: "pointer",
        }}
      >
        <SolarIcon name="close" size={9} color={props.palette().textMuted} />
      </View>
    </View>
  );
}

function SideDrawerMessageRow(props: {
  msg: () => SideMessageDTO;
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  locale: () => Locale;
  basePath: () => string | undefined;
  onBringBack: (text: string) => void;
}) {
  const isUser = () => props.msg().role === "user";

  return (
    <If
      when={isUser()}
      else={
        <View
          testID={`side-drawer-msg-${props.msg().id}`}
          style={{
            flexDirection: "column",
            gap: 6,
            paddingHorizontal: 10,
            paddingVertical: 8,
            borderRadius: props.palette().radius.md,
            backgroundColor: props.msg().error
              ? props.palette().redTint
              : props.palette().bgSurface,
            borderWidth: 1,
            borderColor: props.msg().error
              ? props.palette().red
              : props.palette().lineSubtle,
          }}
        >
          <MarkdownMessage
            testID={`side-msg-md-${props.msg().id}`}
            markdown={() => props.msg().text}
            store={props.store}
            palette={props.palette}
            themeMode={props.themeMode}
            locale={props.locale}
            basePath={props.basePath}
          />
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 6,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <If when={Boolean(props.msg().aborted)}>
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(10),
                    color: props.palette().amberText,
                  }}
                >
                  {t(props.locale(), "sideThread.abortedTag")}
                </Text>
              </If>
              <If when={Boolean(props.msg().error)}>
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(10),
                    color: props.palette().redText,
                  }}
                >
                  {t(props.locale(), "sideThread.errorTag")}
                </Text>
              </If>
            </View>

            <If when={!props.msg().error && props.msg().text.trim().length > 0}>
              <View
                role="button"
                testID={`side-drawer-bring-back-${props.msg().id}`}
                accessibilityLabel={t(props.locale(), "sideThread.bringBackA11y")}
                onPress={() => props.onBringBack(props.msg().text)}
                hoverStyle={{ backgroundColor: props.palette().accentTint }}
                style={{
                  ...HOVER_TRANSITION,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                  borderRadius: props.palette().radius.sm,
                  borderWidth: 1,
                  borderColor: props.palette().lineSubtle,
                  cursor: "pointer",
                }}
              >
                <SolarIcon name="arrow-left" size={10} color={props.palette().accentText} />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    fontWeight: "600",
                    color: props.palette().accentText,
                  }}
                >
                  {t(props.locale(), "sideThread.bringBack")}
                </Text>
              </View>
            </If>
          </View>
        </View>
      }
    >
      <View
        testID={`side-drawer-msg-${props.msg().id}`}
        style={{
          alignSelf: "flex-end",
          maxWidth: "88%",
          flexDirection: "column",
          gap: 4,
          paddingHorizontal: 10,
          paddingVertical: 6,
          borderRadius: props.palette().radius.md,
          backgroundColor: props.palette().accentTint,
          borderWidth: 1,
          borderColor: props.palette().lineDefault,
        }}
      >
        <If when={Boolean(props.msg().quoteText)}>
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(11),
              color: props.palette().textMuted,
              numberOfLines: 2,
            }}
          >
            &gt; {props.msg().quoteText}
          </Text>
        </If>
        <Text
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(13),
            lineHeight: lh(19),
            color: props.palette().textPrimary,
          }}
        >
          {props.msg().text}
        </Text>
        <If when={Boolean(props.msg().includedParentContext)}>
          <Text
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(10),
              color: props.palette().accentText,
            }}
          >
            {t(props.locale(), "sideThread.includedContextTag")}
          </Text>
        </If>
      </View>
    </If>
  );
}
