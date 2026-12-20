import { computed, effect, Scroll, signal, Text, untracked, View, type ScrollRef } from "nsh";
import { Input } from "nsh/base";
import type { AnnaStore } from "../client/annaClient";
import {
  normalizeRemotePeerDisplayPrefs,
  type RemotePeerDisplayPrefs,
  type RemotePeerDTO,
  type RemotePeerMainChatDTO,
  type RemotePeerOverviewDTO,
  type RemotePeerProjectSummaryDTO,
  type RemotePeerStatus,
  type RemotePeerWorkerSummaryDTO,
} from "../client/types";
import { t, type Locale } from "../i18n";
import { HOVER_TRANSITION } from "../theme/motion";
import { glideScroll } from "../theme/glideScroll";
import {
  FONT_MONO,
  FONT_SANS,
  LAYOUT_SPACE,
  SPACE,
  fs,
  lh,
  type NordPalette,
  type ThemeMode,
} from "../theme/nord";
import { AnnaSpinner } from "./AnnaSpinner";
import { statusBadgeBoxStyle, statusBadgeTextStyle, type StatusBadgeTone } from "./Badge";
import { resolveCardChrome } from "./BriefingBoard";
import { structuralActionButtonStyle } from "./Button";
import { SolarIcon } from "./Icons";
import { MarkdownMessage } from "./MarkdownMessage";

export type RemotePeerStatusKind = "online" | "reconnecting" | "offline";

/** Resolves preferred display label for a paired remote peer (`customName || displayName || hostName`). */
export function resolveRemotePeerDisplayName(
  peer: Pick<RemotePeerDTO, "customName" | "hostName"> & { displayName?: string | null },
): string {
  const custom = peer.customName?.trim();
  if (custom) return custom;
  const display = peer.displayName?.trim();
  if (display) return display;
  return peer.hostName?.trim() || "Remote Host";
}

/** Normalizes remote peer statuses into 3 visual indicator tones: green / amber / gray. */
export function resolveRemotePeerStatusKind(status: RemotePeerStatus): RemotePeerStatusKind {
  if (status === "online") return "online";
  if (status === "reconnecting" || status === "connecting") return "reconnecting";
  return "offline";
}

/** Concise right-side meta string for a LeftSidebar remote peer row (latency / active worker count / status). */
export function formatRemotePeerSidebarMeta(
  peer: Pick<RemotePeerDTO, "status" | "latencyMs" | "activeWorkerCount" | "activeWorkersCount">,
  locale: Locale,
): string {
  const kind = resolveRemotePeerStatusKind(peer.status);
  if (kind === "reconnecting") {
    return t(locale, "remoteNodes.statusReconnecting");
  }
  if (kind === "offline") {
    return t(locale, "remoteNodes.statusOffline");
  }
  const workers =
    typeof peer.activeWorkersCount === "number"
      ? peer.activeWorkersCount
      : typeof peer.activeWorkerCount === "number"
        ? peer.activeWorkerCount
        : 0;
  const hasLatency = typeof peer.latencyMs === "number" && Number.isFinite(peer.latencyMs);
  const parts: string[] = [];
  if (workers > 0) parts.push(`${workers}W`);
  if (hasLatency) parts.push(`${Math.max(0, Math.round(peer.latencyMs!))}ms`);
  if (parts.length > 0) return parts.join(" · ");
  return t(locale, "remoteNodes.statusOnline");
}

function statusBadgeTone(kind: RemotePeerStatusKind): StatusBadgeTone {
  if (kind === "online") return "success";
  if (kind === "reconnecting") return "warn";
  return "neutral";
}

function statusDotColor(palette: NordPalette, kind: RemotePeerStatusKind): string {
  if (kind === "online") return palette.green;
  if (kind === "reconnecting") return palette.amber;
  return palette.textFaint;
}

function statusLabel(locale: Locale, kind: RemotePeerStatusKind): string {
  if (kind === "online") return t(locale, "remoteNodes.statusOnline");
  if (kind === "reconnecting") return t(locale, "remoteNodes.statusReconnecting");
  return t(locale, "remoteNodes.statusOffline");
}

export interface RemotePeerPaneProps {
  store: AnnaStore;
  palette: () => NordPalette;
  peerId: () => string;
  themeMode?: () => ThemeMode;
  /** Render host slot: `"right"` (default RightPane card) or `"center"` (full-stage main chat area). */
  placement?: "right" | "center";
  /** Optional handler invoked by the center-stage back button to return to local ANNA chat. */
  onCloseCenter?: () => void;
}

/**
 * Direct inspection, preference control & live ANNA main-chat panel for a paired cross-machine
 * ANNA host (C-179 / C-186 / C-195 / C-198).
 * - Exposes the 3 per-peer display preferences (`onlyMainChat`, `mergeBriefing`, `displayTarget`)
 *   persisted via `remote.updatePeerPrefs`.
 * - Fetches `remote.getPeerMainChat` and streams live `remote.peerMainChatEvent` deltas/messages.
 * - When `onlyMainChat` is enabled, hides system metrics/projects/workers and dedicates the full
 *   viewport to the live remote ANNA conversation & prompt input.
 */
export function RemotePeerPane(props: RemotePeerPaneProps) {
  const { store } = props;
  const chrome = () => resolveCardChrome(props.palette());
  const placement = props.placement ?? "right";
  const effectiveThemeMode = (): ThemeMode =>
    props.themeMode ? props.themeMode() : props.palette().mode;

  const loadingOverview = signal(false);
  const overviewError = signal<string | null>(null);
  const loadingChat = signal(false);
  const chatError = signal<string | null>(null);
  const updatingPrefs = signal(false);
  const pinging = signal(false);
  const pingFeedback = signal<{ ok: boolean; text: string } | null>(null);
  const promptDraft = signal("");
  const sendingPrompt = signal(false);
  const promptFeedback = signal<{ ok: boolean; text: string } | null>(null);
  let chatScrollRef: ScrollRef | null = null;

  const peer = computed<RemotePeerDTO | null>(() => {
    const pid = props.peerId();
    return store.remotePeers().find((p) => p.id === pid) ?? null;
  });

  const displayPrefs = computed<RemotePeerDisplayPrefs>(() =>
    normalizeRemotePeerDisplayPrefs(peer()?.displayPrefs),
  );

  const overview = computed<RemotePeerOverviewDTO | null>(() => {
    const pid = props.peerId();
    return store.remotePeerOverviews()[pid] ?? null;
  });

  const mainChat = computed<RemotePeerMainChatDTO | null>(() => {
    const pid = props.peerId();
    return store.remotePeerMainChats()[pid] ?? null;
  });

  const mainChatStream = computed<{ turnId: string; senderName: string; text: string } | null>(() => {
    const pid = props.peerId();
    return store.remotePeerMainChatStreams()[pid] ?? null;
  });

  const chatMessages = computed(() => mainChat()?.messages ?? []);
  const isRemoteAnnaRunning = computed(
    () =>
      mainChat()?.annaStatus === "running" ||
      mainChat()?.busy === true ||
      Boolean(mainChatStream()?.text),
  );

  const effectiveStatusKind = computed<RemotePeerStatusKind>(() => {
    const st = mainChat()?.status ?? overview()?.status ?? peer()?.status ?? "offline";
    return resolveRemotePeerStatusKind(st);
  });

  const effectiveVersion = computed<string>(() => {
    const ver = overview()?.health.version ?? peer()?.remoteVersion;
    return ver && ver.trim() ? ver.trim() : "—";
  });

  const effectiveLatency = computed<string>(() => {
    const ms = mainChat()?.latencyMs ?? overview()?.health.latencyMs ?? peer()?.latencyMs;
    if (typeof ms === "number" && Number.isFinite(ms)) {
      return `${Math.max(0, Math.round(ms))} ms`;
    }
    return "—";
  });

  const effectiveTransport = computed<string>(() => {
    const tr = mainChat()?.activeTransport ?? overview()?.activeTransport ?? peer()?.activeTransport ?? null;
    if (tr === "lan") return t(store.locale(), "remoteNodes.transportLan");
    if (tr === "relay") return t(store.locale(), "remoteNodes.transportRelay");
    return "—";
  });

  const remoteProjects = computed<RemotePeerProjectSummaryDTO[]>(
    () => overview()?.projects ?? [],
  );

  const remoteWorkers = computed<RemotePeerWorkerSummaryDTO[]>(
    () => overview()?.workers ?? [],
  );

  let fetchSeq = 0;
  let chatFetchSeq = 0;

  const loadOverview = async (pid: string) => {
    if (!pid) return;
    const seq = ++fetchSeq;
    loadingOverview.set(true);
    overviewError.set(null);
    try {
      await store.getRemotePeerOverview(pid, true);
    } catch (err) {
      if (seq !== fetchSeq) return;
      overviewError.set(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === fetchSeq) loadingOverview.set(false);
    }
  };

  const loadMainChat = async (pid: string, refresh = true) => {
    if (!pid) return;
    const seq = ++chatFetchSeq;
    loadingChat.set(true);
    chatError.set(null);
    try {
      await store.getRemotePeerMainChat(pid, { limit: 60, refresh });
    } catch (err) {
      if (seq !== chatFetchSeq) return;
      chatError.set(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === chatFetchSeq) loadingChat.set(false);
    }
  };

  effect(() => {
    const pid = props.peerId();
    pingFeedback.set(null);
    promptFeedback.set(null);
    if (pid) {
      void loadMainChat(pid, true);
      if (!untracked(displayPrefs).onlyMainChat) {
        void loadOverview(pid);
      }
    }
  });

  // Auto-scroll remote main chat feed to bottom when messages or live stream deltas arrive
  effect(() => {
    const count = chatMessages().length;
    const streamLen = mainChatStream()?.text.length ?? 0;
    if (count === 0 && streamLen === 0) return;
    queueMicrotask(() => {
      try {
        chatScrollRef?.scrollTo({ y: 999_999, animated: false });
      } catch {
        // scroll ref may be unmounted
      }
    });
  });

  const handleUpdatePrefs = async (patch: Partial<RemotePeerDisplayPrefs>) => {
    const pid = props.peerId();
    if (!pid || updatingPrefs()) return;
    updatingPrefs.set(true);
    try {
      await store.updateRemotePeerPrefs(pid, patch);
      if (patch.onlyMainChat === false && !untracked(overview)) {
        void loadOverview(pid);
      }
    } catch {
      // store records remoteError
    } finally {
      updatingPrefs.set(false);
    }
  };

  const handlePingPeer = async () => {
    const pid = props.peerId();
    if (!pid || pinging()) return;
    pinging.set(true);
    pingFeedback.set(null);
    try {
      const res = await store.pingRemotePeer(pid);
      if (res.ok) {
        const msg =
          typeof res.latencyMs === "number" && Number.isFinite(res.latencyMs)
            ? t(store.locale(), "remoteNodes.pingOk", { ms: Math.max(0, Math.round(res.latencyMs)) })
            : t(store.locale(), "remoteNodes.pingOkNoMs");
        pingFeedback.set({ ok: true, text: msg });
        void loadMainChat(pid, true);
        if (!untracked(displayPrefs).onlyMainChat) {
          void loadOverview(pid);
        }
      } else {
        pingFeedback.set({
          ok: false,
          text: t(store.locale(), "remoteNodes.pingFailed", {
            msg: res.error || "offline",
          }),
        });
      }
    } catch (err) {
      pingFeedback.set({
        ok: false,
        text: t(store.locale(), "remoteNodes.pingFailed", {
          msg: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      pinging.set(false);
    }
  };

  const handleSendPrompt = async () => {
    const pid = props.peerId();
    const text = promptDraft().trim();
    if (!pid || !text || sendingPrompt()) return;
    sendingPrompt.set(true);
    promptFeedback.set(null);
    try {
      const res = await store.sendRemotePeerPrompt({ peerId: pid, prompt: text, channel: "anna" });
      if (res.ok) {
        promptDraft.set("");
        const receipt =
          res.replyPreview?.trim() ||
          (res.queued
            ? t(store.locale(), "remoteNodes.promptSentQueued")
            : t(store.locale(), "remoteNodes.promptSentOk"));
        promptFeedback.set({ ok: true, text: receipt });
        void loadMainChat(pid, true);
      } else {
        promptFeedback.set({
          ok: false,
          text: t(store.locale(), "remoteNodes.promptFailed", {
            msg: res.error || "unknown error",
          }),
        });
      }
    } catch (err) {
      promptFeedback.set({
        ok: false,
        text: t(store.locale(), "remoteNodes.promptFailed", {
          msg: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      sendingPrompt.set(false);
    }
  };

  const sectionCardStyle = () => ({
    backgroundColor: chrome().cardBg,
    borderWidth: 1,
    borderColor: chrome().borderColor,
    borderRadius: chrome().radius,
    boxShadow: chrome().cardShadow,
    paddingHorizontal: LAYOUT_SPACE.cardPadX,
    paddingVertical: LAYOUT_SPACE.cardPadY,
    gap: SPACE[2],
  });

  const renderPrefsStrip = () => (
    <View
      testID="remote-peer-prefs-bar"
      style={{
        flexDirection: "row",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 6,
        paddingTop: 6,
        borderTopWidth: 1,
        borderTopColor: props.palette().lineSubtle,
      }}
    >
      {/* 1. Only Main Chat toggle */}
      <View
        role="checkbox"
        testID="remote-peer-pref-only-main-chat"
        accessibilityState={{ checked: displayPrefs().onlyMainChat, disabled: updatingPrefs() }}
        onPress={() =>
          void handleUpdatePrefs({ onlyMainChat: !displayPrefs().onlyMainChat })
        }
        hoverStyle={{ backgroundColor: props.palette().bgHover }}
        style={{
          ...HOVER_TRANSITION,
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingHorizontal: 8,
          paddingVertical: 3,
          borderRadius: props.palette().radius.pill,
          borderWidth: 1,
          borderColor: displayPrefs().onlyMainChat
            ? props.palette().accentBar
            : props.palette().lineDefault,
          backgroundColor: displayPrefs().onlyMainChat
            ? props.palette().accentTint
            : props.palette().bgSurface,
          cursor: "pointer",
        }}
      >
        <SolarIcon
          name={displayPrefs().onlyMainChat ? "check" : "chat"}
          size={10}
          color={
            displayPrefs().onlyMainChat
              ? props.palette().accentText
              : props.palette().textMuted
          }
        />
        <Text
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(11),
            fontWeight: displayPrefs().onlyMainChat ? "600" : "500",
            color: displayPrefs().onlyMainChat
              ? props.palette().accentText
              : props.palette().textSecondary,
          }}
        >
          {t(store.locale(), "remoteNodes.prefOnlyMainChat")}
        </Text>
      </View>

      {/* 2. Merge Remote Briefing toggle */}
      <View
        role="checkbox"
        testID="remote-peer-pref-merge-briefing"
        accessibilityState={{ checked: displayPrefs().mergeBriefing, disabled: updatingPrefs() }}
        onPress={() =>
          void handleUpdatePrefs({ mergeBriefing: !displayPrefs().mergeBriefing })
        }
        hoverStyle={{ backgroundColor: props.palette().bgHover }}
        style={{
          ...HOVER_TRANSITION,
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingHorizontal: 8,
          paddingVertical: 3,
          borderRadius: props.palette().radius.pill,
          borderWidth: 1,
          borderColor: displayPrefs().mergeBriefing
            ? props.palette().accentBar
            : props.palette().lineDefault,
          backgroundColor: displayPrefs().mergeBriefing
            ? props.palette().accentTint
            : props.palette().bgSurface,
          cursor: "pointer",
        }}
      >
        <SolarIcon
          name={displayPrefs().mergeBriefing ? "check" : "briefing"}
          size={10}
          color={
            displayPrefs().mergeBriefing
              ? props.palette().accentText
              : props.palette().textMuted
          }
        />
        <Text
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(11),
            fontWeight: displayPrefs().mergeBriefing ? "600" : "500",
            color: displayPrefs().mergeBriefing
              ? props.palette().accentText
              : props.palette().textSecondary,
          }}
        >
          {t(store.locale(), "remoteNodes.prefMergeBriefing")}
        </Text>
      </View>

      {/* 3. Open Target segmented pill: Right Pane vs Main Chat Stage */}
      <View
        testID="remote-peer-pref-target-group"
        style={{
          flexDirection: "row",
          alignItems: "center",
          padding: 2,
          borderRadius: props.palette().radius.pill,
          borderWidth: 1,
          borderColor: props.palette().lineDefault,
          backgroundColor: props.palette().bgSurface,
          gap: 2,
        }}
      >
        <View
          role="button"
          testID="remote-peer-pref-target-right"
          accessibilityState={{ selected: displayPrefs().displayTarget === "right" }}
          onPress={() => {
            if (displayPrefs().displayTarget !== "right") {
              void handleUpdatePrefs({ displayTarget: "right" });
            }
          }}
          style={{
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: props.palette().radius.pill,
            backgroundColor:
              displayPrefs().displayTarget === "right"
                ? props.palette().bgActive
                : "transparent",
            cursor: "pointer",
          }}
        >
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(10.5),
              fontWeight: displayPrefs().displayTarget === "right" ? "600" : "500",
              color:
                displayPrefs().displayTarget === "right"
                  ? props.palette().textPrimary
                  : props.palette().textMuted,
            }}
          >
            {t(store.locale(), "remoteNodes.prefTargetRight")}
          </Text>
        </View>
        <View
          role="button"
          testID="remote-peer-pref-target-center"
          accessibilityState={{ selected: displayPrefs().displayTarget === "center" }}
          onPress={() => {
            if (displayPrefs().displayTarget !== "center") {
              void handleUpdatePrefs({ displayTarget: "center" });
            }
          }}
          style={{
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: props.palette().radius.pill,
            backgroundColor:
              displayPrefs().displayTarget === "center"
                ? props.palette().bgActive
                : "transparent",
            cursor: "pointer",
          }}
        >
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(10.5),
              fontWeight: displayPrefs().displayTarget === "center" ? "600" : "500",
              color:
                displayPrefs().displayTarget === "center"
                  ? props.palette().textPrimary
                  : props.palette().textMuted,
            }}
          >
            {t(store.locale(), "remoteNodes.prefTargetCenter")}
          </Text>
        </View>
      </View>
    </View>
  );

  const renderPromptComposer = () => (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <View
          style={{
            flex: 1,
            minWidth: 0,
            backgroundColor: props.palette().bgSurface,
            borderWidth: 1,
            borderColor: props.palette().lineDefault,
            borderRadius: props.palette().radius.sm,
            paddingHorizontal: 8,
            paddingVertical: 5,
          }}
        >
          <Input
            testID="remote-peer-prompt-input"
            value={promptDraft()}
            onChange={(e) => promptDraft.set(e.value)}
            onSubmit={() => void handleSendPrompt()}
            placeholder={t(store.locale(), "remoteNodes.promptPlaceholder")}
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(12),
              color: props.palette().textPrimary,
              placeholderColor: props.palette().textFaint,
              minHeight: 18,
              borderWidth: 0,
            }}
          />
        </View>
        <View
          role="button"
          testID="remote-peer-prompt-send-btn"
          accessibilityState={{
            disabled: sendingPrompt() || !promptDraft().trim(),
            busy: sendingPrompt(),
          }}
          onPress={() => void handleSendPrompt()}
          hoverStyle={
            sendingPrompt() || !promptDraft().trim()
              ? undefined
              : { backgroundColor: props.palette().structuralActionHoverBg }
          }
          style={structuralActionButtonStyle(props.palette(), {
            disabled: sendingPrompt() || !promptDraft().trim(),
            compact: true,
            paddingHorizontal: 10,
            paddingVertical: 6,
          })}
        >
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(11.5),
              fontWeight: "600",
              color: props.palette().structuralActionFg,
            }}
          >
            {sendingPrompt()
              ? t(store.locale(), "remoteNodes.promptSendingBtn")
              : t(store.locale(), "remoteNodes.promptSendBtn")}
          </Text>
        </View>
      </View>

      <If when={promptFeedback() !== null}>
        <View
          testID="remote-peer-prompt-feedback"
          style={{
            paddingHorizontal: 8,
            paddingVertical: 6,
            borderRadius: props.palette().radius.sm,
            borderWidth: 1,
            borderColor: promptFeedback()!.ok
              ? props.palette().greenText
              : props.palette().redText,
            backgroundColor: promptFeedback()!.ok
              ? props.palette().greenTint
              : props.palette().redTint,
          }}
        >
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(11),
              lineHeight: lh(16),
              color: promptFeedback()!.ok
                ? props.palette().greenText
                : props.palette().redText,
            }}
          >
            {promptFeedback()!.text}
          </Text>
        </View>
      </If>
    </View>
  );

  const renderMainChatFeed = (opts: { fullHeight: boolean }) => (
    <View
      testID="remote-peer-main-chat-view"
      style={{
        ...(opts.fullHeight ? { flex: 1, minHeight: 0 } : { maxHeight: 320 }),
        gap: 8,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <SolarIcon name="chat" size={12} color={props.palette().accentText} />
          <Text
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(12),
              fontWeight: "700",
              color: props.palette().textPrimary,
            }}
          >
            {t(store.locale(), "remoteNodes.mainChatTitle")}
          </Text>
          <If when={isRemoteAnnaRunning()}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <AnnaSpinner size={11} active={isRemoteAnnaRunning} />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().accentText }}>
                {t(store.locale(), "remoteNodes.mainChatRunning")}
              </Text>
            </View>
          </If>
        </View>
        <View
          role="button"
          testID="remote-peer-main-chat-refresh-btn"
          onPress={() => void loadMainChat(props.peerId(), true)}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{
            ...HOVER_TRANSITION,
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            paddingHorizontal: 6,
            paddingVertical: 2,
            borderRadius: props.palette().radius.sm,
            cursor: "pointer",
          }}
        >
          <SolarIcon name="refresh" size={10} color={props.palette().textMuted} />
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().textMuted }}>
            {t(store.locale(), "remoteNodes.mainChatRefreshBtn")}
          </Text>
        </View>
      </View>

      <If when={Boolean(mainChat()?.degraded && mainChat()?.error) || Boolean(chatError())}>
        <View
          testID="remote-peer-main-chat-degraded"
          style={{
            paddingHorizontal: 8,
            paddingVertical: 5,
            borderRadius: props.palette().radius.sm,
            borderWidth: 1,
            borderColor: props.palette().amber,
            backgroundColor: props.palette().amberTint,
          }}
        >
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().amberText }}>
            {t(store.locale(), "remoteNodes.mainChatDegraded", {
              msg: chatError() || mainChat()?.error || "offline",
            })}
          </Text>
        </View>
      </If>

      <Scroll
        ref={(el) => {
          chatScrollRef = el;
        }}
        {...glideScroll()}
        testID="remote-peer-main-chat-scroll"
        style={{
          ...(opts.fullHeight ? { flex: 1, minHeight: 0 } : { maxHeight: 240 }),
          backgroundColor: props.palette().bgSurface,
          borderWidth: 1,
          borderColor: props.palette().lineSubtle,
          borderRadius: props.palette().radius.sm,
        }}
        contentStyle={{
          paddingHorizontal: 10,
          paddingVertical: 8,
          gap: 8,
        }}
      >
        <If when={loadingChat() && chatMessages().length === 0}>
          <Text
            testID="remote-peer-main-chat-loading"
            style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textMuted }}
          >
            {t(store.locale(), "remoteNodes.mainChatLoading")}
          </Text>
        </If>

        <If
          when={chatMessages().length > 0 || Boolean(mainChatStream()?.text)}
          else={
            <If when={!loadingChat()}>
              <Text
                testID="remote-peer-main-chat-empty"
                style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textMuted }}
              >
                {t(store.locale(), "remoteNodes.mainChatEmpty")}
              </Text>
            </If>
          }
        >
          <View style={{ gap: 8 }}>
            <Each of={chatMessages()} key={(m) => m.id}>
              {(msgAcc) => {
                const isUser = () => msgAcc().senderKind === "human";
                return (
                  <View
                    testID={`remote-peer-chat-msg-${msgAcc().id}`}
                    style={{
                      alignSelf: isUser() ? "flex-end" : "stretch",
                      maxWidth: isUser() ? "86%" : "100%",
                      paddingHorizontal: isUser() ? 10 : 6,
                      paddingVertical: isUser() ? 6 : 4,
                      borderRadius: props.palette().radius.sm,
                      backgroundColor: isUser()
                        ? props.palette().accentTint
                        : "transparent",
                      borderWidth: isUser() ? 1 : 0,
                      borderColor: isUser()
                        ? props.palette().lineDefault
                        : "transparent",
                      gap: 3,
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(10),
                        fontWeight: "600",
                        color: isUser()
                          ? props.palette().accentText
                          : props.palette().textMuted,
                      }}
                    >
                      {msgAcc().senderName || (isUser() ? "You" : "ANNA")}
                    </Text>
                    <If
                      when={isUser()}
                      else={
                        <MarkdownMessage
                          markdown={() => msgAcc().contentMd}
                          store={store}
                          palette={props.palette}
                          themeMode={effectiveThemeMode}
                          locale={store.locale}
                          surface="compact"
                        />
                      }
                    >
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(12),
                          lineHeight: lh(18),
                          color: props.palette().textPrimary,
                        }}
                      >
                        {msgAcc().contentMd}
                      </Text>
                    </If>
                  </View>
                );
              }}
            </Each>

            <If when={Boolean(mainChatStream()?.text)}>
              <View
                testID="remote-peer-chat-stream"
                style={{
                  paddingHorizontal: 6,
                  paddingVertical: 4,
                  gap: 3,
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(10),
                    fontWeight: "600",
                    color: props.palette().accentText,
                  }}
                >
                  {mainChatStream()?.senderName || "ANNA"}
                </Text>
                <MarkdownMessage
                  markdown={() => mainChatStream()?.text ?? ""}
                  store={store}
                  palette={props.palette}
                  themeMode={effectiveThemeMode}
                  locale={store.locale}
                  surface="compact"
                  streaming
                />
              </View>
            </If>
          </View>
        </If>
      </Scroll>
    </View>
  );

  const renderPeerHeaderRow = () => (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
        <If when={placement === "center" && Boolean(props.onCloseCenter)}>
          <View
            role="button"
            testID="remote-peer-center-back-btn"
            onPress={() => props.onCloseCenter?.()}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={{
              ...HOVER_TRANSITION,
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderRadius: props.palette().radius.sm,
              borderWidth: 1,
              borderColor: props.palette().lineDefault,
              backgroundColor: props.palette().bgSurface,
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <SolarIcon name="arrow-left" size={11} color={props.palette().textSecondary} />
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: props.palette().textPrimary }}>
              {t(store.locale(), "remoteNodes.centerBackToLocal")}
            </Text>
          </View>
        </If>
        <View
          testID="remote-peer-status-dot"
          style={{
            width: 8,
            height: 8,
            borderRadius: 4,
            backgroundColor: statusDotColor(props.palette(), effectiveStatusKind()),
            flexShrink: 0,
          }}
        />
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text
            testID="remote-peer-title"
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(13),
              fontWeight: "700",
              color: props.palette().textPrimary,
              numberOfLines: 1,
            }}
          >
            {peer()
              ? resolveRemotePeerDisplayName(peer()!)
              : overview()
                ? resolveRemotePeerDisplayName(overview()!)
                : t(store.locale(), "remoteNodes.panelHeaderFallback")}
          </Text>
          <If
            when={Boolean(
              peer()?.customName?.trim() &&
                peer()?.hostName &&
                peer()!.customName!.trim() !== peer()!.hostName,
            )}
          >
            <Text
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(10.5),
                color: props.palette().textMuted,
                numberOfLines: 1,
              }}
            >
              {peer()?.hostName ?? ""}
            </Text>
          </If>
        </View>
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
        <View
          testID="remote-peer-status-badge"
          style={statusBadgeBoxStyle(props.palette(), statusBadgeTone(effectiveStatusKind()), {
            compact: true,
          })}
        >
          <Text
            style={statusBadgeTextStyle(
              props.palette(),
              statusBadgeTone(effectiveStatusKind()),
              { mono: true, compact: true },
            )}
          >
            {statusLabel(store.locale(), effectiveStatusKind())}
          </Text>
        </View>
        <View
          role="button"
          testID="remote-peer-ping-btn"
          accessibilityState={{ busy: pinging(), disabled: pinging() }}
          onPress={() => void handlePingPeer()}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{
            ...HOVER_TRANSITION,
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            paddingHorizontal: 8,
            paddingVertical: 4,
            borderRadius: props.palette().radius.sm,
            borderWidth: 1,
            borderColor: props.palette().lineDefault,
            backgroundColor: props.palette().bgSurface,
            opacity: pinging() ? 0.65 : 1,
            cursor: pinging() ? "default" : "pointer",
          }}
        >
          <SolarIcon name="refresh" size={11} color={props.palette().textSecondary} />
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(11),
              fontWeight: "600",
              color: props.palette().textPrimary,
            }}
          >
            {pinging()
              ? t(store.locale(), "remoteNodes.pingingBtn")
              : t(store.locale(), "remoteNodes.pingReconnectBtn")}
          </Text>
        </View>
      </View>
    </View>
  );

  const rootTestId = placement === "center" ? "center-remote-peer-pane" : "right-remote-peer-pane";

  return (
    <If
      when={displayPrefs().onlyMainChat}
      else={
        <Scroll
          {...glideScroll()}
          testID={rootTestId}
          style={{ flex: 1, minHeight: 0, backgroundColor: "transparent" }}
          contentStyle={{
            paddingHorizontal: LAYOUT_SPACE.paneScrollPad,
            paddingTop: placement === "center" ? LAYOUT_SPACE.paneScrollPad + 28 : LAYOUT_SPACE.paneScrollPad - 4,
            paddingBottom: LAYOUT_SPACE.paneScrollPad,
            gap: LAYOUT_SPACE.paneSectionGap,
          }}
        >
          <If
            when={peer() !== null || overview() !== null}
            else={
              <View testID="remote-peer-not-found" style={sectionCardStyle()}>
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textMuted }}>
                  {t(store.locale(), "remoteNodes.peerNotFound")}
                </Text>
              </View>
            }
          >
            {/* 1. Host Status, Health & 3 Display Prefs Card */}
            <View testID="remote-peer-overview-card" style={sectionCardStyle()}>
              {renderPeerHeaderRow()}
              {renderPrefsStrip()}

              {/* Health Metrics Row */}
              <View
                testID="remote-peer-metrics-row"
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 10,
                  paddingTop: 6,
                  borderTopWidth: 1,
                  borderTopColor: props.palette().lineSubtle,
                }}
              >
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().textMuted }}>
                    {t(store.locale(), "remoteNodes.annadVersion")}
                  </Text>
                  <Text
                    testID="remote-peer-version"
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11.5),
                      fontWeight: "600",
                      color: props.palette().textPrimary,
                      numberOfLines: 1,
                    }}
                  >
                    {effectiveVersion()}
                  </Text>
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().textMuted }}>
                    {t(store.locale(), "remoteNodes.latencyLabel")}
                  </Text>
                  <Text
                    testID="remote-peer-latency"
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11.5),
                      fontWeight: "600",
                      color: props.palette().textPrimary,
                      fontVariant: ["tabular-nums"],
                    }}
                  >
                    {effectiveLatency()}
                  </Text>
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().textMuted }}>
                    {t(store.locale(), "remoteNodes.transportLabel")}
                  </Text>
                  <Text
                    testID="remote-peer-transport"
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(11.5),
                      fontWeight: "600",
                      color: props.palette().textPrimary,
                      numberOfLines: 1,
                    }}
                  >
                    {effectiveTransport()}
                  </Text>
                </View>
              </View>

              <If when={pingFeedback() !== null}>
                <View
                  testID="remote-peer-ping-feedback"
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 5,
                    borderRadius: props.palette().radius.sm,
                    borderWidth: 1,
                    borderColor: pingFeedback()!.ok
                      ? props.palette().greenText
                      : props.palette().redText,
                    backgroundColor: pingFeedback()!.ok
                      ? props.palette().greenTint
                      : props.palette().redTint,
                  }}
                >
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11),
                      color: pingFeedback()!.ok
                        ? props.palette().greenText
                        : props.palette().redText,
                    }}
                  >
                    {pingFeedback()!.text}
                  </Text>
                </View>
              </If>

              <If when={loadingOverview() && overview() === null}>
                <Text
                  testID="remote-peer-overview-loading"
                  style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}
                >
                  {t(store.locale(), "remoteNodes.overviewLoading")}
                </Text>
              </If>

              <If when={Boolean(overviewError())}>
                <View
                  testID="remote-peer-overview-error"
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 5,
                    borderRadius: props.palette().radius.sm,
                    borderWidth: 1,
                    borderColor: props.palette().redText,
                    backgroundColor: props.palette().redTint,
                  }}
                >
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().redText }}>
                    {t(store.locale(), "remoteNodes.overviewError", { msg: overviewError()! })}
                  </Text>
                </View>
              </If>
            </View>

            {/* 2. Live Remote ANNA Main Chat & Prompt Card */}
            <View testID="remote-peer-prompt-card" style={sectionCardStyle()}>
              {renderMainChatFeed({ fullHeight: false })}
              {renderPromptComposer()}
            </View>

            {/* 3. Remote Active Projects */}
            <View testID="remote-peer-projects-card" style={sectionCardStyle()}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <SolarIcon name="folder" size={12} color={props.palette().textSecondary} />
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(12),
                      fontWeight: "700",
                      color: props.palette().textPrimary,
                    }}
                  >
                    {t(store.locale(), "remoteNodes.projectsTitle")}
                  </Text>
                </View>
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(11),
                    color: props.palette().textMuted,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {String(remoteProjects().length)}
                </Text>
              </View>

              <If
                when={remoteProjects().length > 0}
                else={
                  <Text
                    testID="remote-peer-projects-empty"
                    style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textMuted }}
                  >
                    {t(store.locale(), "remoteNodes.projectsEmpty")}
                  </Text>
                }
              >
                <View style={{ gap: 4 }}>
                  <Each of={remoteProjects()} key={(p) => p.id}>
                    {(projAcc) => (
                      <View
                        testID={`remote-peer-project-${projAcc().id}`}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          paddingVertical: 5,
                          borderTopWidth: 1,
                          borderTopColor: props.palette().lineSubtle,
                        }}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                          <View
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: 3.5,
                              backgroundColor: projAcc().color || props.palette().accentBar,
                              flexShrink: 0,
                            }}
                          />
                          <Text
                            style={{
                              fontFamily: FONT_SANS,
                              fontSize: fs(12),
                              fontWeight: "500",
                              color: props.palette().textPrimary,
                              numberOfLines: 1,
                              flexShrink: 1,
                            }}
                          >
                            {projAcc().name}
                          </Text>
                        </View>
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(10.5),
                            color:
                              projAcc().activeWorkers > 0
                                ? props.palette().greenText
                                : props.palette().textMuted,
                            fontVariant: ["tabular-nums"],
                            flexShrink: 0,
                          }}
                        >
                          {`${projAcc().activeWorkers}/${projAcc().totalWorkers}W`}
                        </Text>
                      </View>
                    )}
                  </Each>
                </View>
              </If>
            </View>

            {/* 4. Remote Running / Active Workers */}
            <View testID="remote-peer-workers-card" style={sectionCardStyle()}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <SolarIcon name="terminal" size={12} color={props.palette().textSecondary} />
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(12),
                      fontWeight: "700",
                      color: props.palette().textPrimary,
                    }}
                  >
                    {t(store.locale(), "remoteNodes.workersTitle")}
                  </Text>
                </View>
                <Text
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(11),
                    color: props.palette().textMuted,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {String(remoteWorkers().length)}
                </Text>
              </View>

              <If
                when={remoteWorkers().length > 0}
                else={
                  <Text
                    testID="remote-peer-workers-empty"
                    style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textMuted }}
                  >
                    {t(store.locale(), "remoteNodes.workersEmpty")}
                  </Text>
                }
              >
                <View style={{ gap: 4 }}>
                  <Each of={remoteWorkers()} key={(w) => w.id}>
                    {(workerAcc) => (
                      <View
                        testID={`remote-peer-worker-${workerAcc().id}`}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          paddingVertical: 5,
                          borderTopWidth: 1,
                          borderTopColor: props.palette().lineSubtle,
                        }}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(11),
                              fontWeight: "700",
                              color: props.palette().accentText,
                              flexShrink: 0,
                            }}
                          >
                            {workerAcc().code}
                          </Text>
                          <Text
                            style={{
                              fontFamily: FONT_SANS,
                              fontSize: fs(11.5),
                              color: props.palette().textPrimary,
                              numberOfLines: 1,
                              flex: 1,
                              minWidth: 0,
                            }}
                          >
                            {workerAcc().taskTitle || workerAcc().role}
                          </Text>
                        </View>
                        <View
                          style={statusBadgeBoxStyle(
                            props.palette(),
                            workerAcc().status === "running"
                              ? "success"
                              : workerAcc().status === "failed"
                                ? "danger"
                                : "neutral",
                            { compact: true },
                          )}
                        >
                          <Text
                            style={statusBadgeTextStyle(
                              props.palette(),
                              workerAcc().status === "running"
                                ? "success"
                                : workerAcc().status === "failed"
                                  ? "danger"
                                  : "neutral",
                              { mono: true, compact: true },
                            )}
                          >
                            {workerAcc().status}
                          </Text>
                        </View>
                      </View>
                    )}
                  </Each>
                </View>
              </If>
            </View>
          </If>
        </Scroll>
      }
    >
      {/* Only Main Chat Mode: full-height live remote ANNA conversation + prompt input (hides metrics/projects/workers) */}
      <View
        testID={rootTestId}
        style={{
          flex: 1,
          minHeight: 0,
          flexDirection: "column",
          paddingHorizontal: LAYOUT_SPACE.paneScrollPad,
          paddingTop: placement === "center" ? LAYOUT_SPACE.paneScrollPad + 28 : LAYOUT_SPACE.paneScrollPad - 4,
          paddingBottom: LAYOUT_SPACE.paneScrollPad,
          gap: LAYOUT_SPACE.paneSectionGap,
        }}
      >
        <If
          when={peer() !== null || mainChat() !== null}
          else={
            <View testID="remote-peer-not-found" style={sectionCardStyle()}>
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textMuted }}>
                {t(store.locale(), "remoteNodes.peerNotFound")}
              </Text>
            </View>
          }
        >
          <View testID="remote-peer-only-main-header" style={sectionCardStyle()}>
            {renderPeerHeaderRow()}
            {renderPrefsStrip()}
            <If when={pingFeedback() !== null}>
              <View
                testID="remote-peer-ping-feedback"
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 5,
                  borderRadius: props.palette().radius.sm,
                  borderWidth: 1,
                  borderColor: pingFeedback()!.ok
                    ? props.palette().greenText
                    : props.palette().redText,
                  backgroundColor: pingFeedback()!.ok
                    ? props.palette().greenTint
                    : props.palette().redTint,
                }}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    color: pingFeedback()!.ok
                      ? props.palette().greenText
                      : props.palette().redText,
                  }}
                >
                  {pingFeedback()!.text}
                </Text>
              </View>
            </If>
          </View>

          <View
            testID="remote-peer-prompt-card"
            style={{
              ...sectionCardStyle(),
              flex: 1,
              minHeight: 0,
            }}
          >
            {renderMainChatFeed({ fullHeight: true })}
            {renderPromptComposer()}
          </View>
        </If>
      </View>
    </If>
  );
}
