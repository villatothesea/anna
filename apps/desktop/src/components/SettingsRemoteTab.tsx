import { cleanup, Clipboard, effect, Image, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { AnnaStore } from "../client/annaClient";
import { resolvePairingQrPayload, renderQrSvgDataUrl } from "../client/qrCode";
import {
  ANNA_RELAY_AI_DEPLOY_PROMPT,
  ANNA_RELAY_WORKER_JS,
  ANNA_RELAY_WRANGLER_TOML,
} from "../client/relayDeployTemplates";
import type {
  PairedDeviceDTO,
  RelayConnectionStatus,
  RemotePeerConnectionMode,
  RemotePeerDTO,
  RemotePeerStatus,
} from "../client/types";
import { t, type Locale, type NoParamTranslationKey } from "../i18n";
import { HOVER_TRANSITION, isAppMotionReduced } from "../theme/motion";
import { FONT_MONO, FONT_SANS, type NordPalette, fs } from "../theme/nord";
import { resolveCardChrome } from "./BriefingBoard";
import { statusBadgeBoxStyle, statusBadgeTextStyle } from "./Badge";
import { structuralActionButtonStyle } from "./Button";
import { SolarIcon } from "./Icons";
import { LazyCollapsible } from "./MeasuredReveal";
import {
  SettingsExpandChevron,
  settingsCollapsibleBodyStyle,
  settingsCollapsibleCardStyle,
  settingsCollapsibleIconBoxStyle,
} from "./SettingsCollapsibleCard";
import { SegmentedControl } from "./SlidingTabs";

export interface SettingsRemoteTabProps {
  store: AnnaStore;
  palette: () => NordPalette;
}

function formatCountdown(remainingMs: number): string {
  const sec = Math.max(0, Math.ceil(remainingMs / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function formatPairingCodeDisplay(code: string): string {
  const clean = code.trim();
  if (clean.length === 6) {
    return `${clean.slice(0, 3)} ${clean.slice(3)}`;
  }
  return clean;
}

function formatRelativeTime(ts: number | null, locale: Locale): string {
  if (!ts || !Number.isFinite(ts)) {
    return t(locale, "settings.remoteDeviceNeverSeen");
  }
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) {
    return t(locale, "settings.remoteDeviceLastSeen", { time: locale === "zh" ? "刚刚" : "just now" });
  }
  if (diffSec < 3600) {
    const mins = Math.floor(diffSec / 60);
    return t(locale, "settings.remoteDeviceLastSeen", { time: locale === "zh" ? `${mins} 分钟前` : `${mins}m ago` });
  }
  if (diffSec < 86_400) {
    const hrs = Math.floor(diffSec / 3600);
    return t(locale, "settings.remoteDeviceLastSeen", { time: locale === "zh" ? `${hrs} 小时前` : `${hrs}h ago` });
  }
  const days = Math.floor(diffSec / 86_400);
  return t(locale, "settings.remoteDeviceLastSeen", { time: locale === "zh" ? `${days} 天前` : `${days}d ago` });
}

function relayStatusMeta(
  status: RelayConnectionStatus,
  palette: NordPalette,
): { dotColor: string; textColor: string; labelKey: NoParamTranslationKey } {
  switch (status) {
    case "connected":
      return { dotColor: palette.greenText, textColor: palette.greenText, labelKey: "settings.remoteRelayStatusConnected" };
    case "connecting":
      return { dotColor: palette.amberText, textColor: palette.amberText, labelKey: "settings.remoteRelayStatusConnecting" };
    case "error":
      return { dotColor: palette.redText, textColor: palette.redText, labelKey: "settings.remoteRelayStatusError" };
    case "disconnected":
      return { dotColor: palette.textMuted, textColor: palette.textSecondary, labelKey: "settings.remoteRelayStatusDisconnected" };
    default:
      return { dotColor: palette.lineStrong, textColor: palette.textMuted, labelKey: "settings.remoteRelayStatusDisabled" };
  }
}

function peerStatusMeta(
  status: RemotePeerStatus,
  palette: NordPalette,
): { dotColor: string; textColor: string; labelKey: NoParamTranslationKey } {
  switch (status) {
    case "online":
      return { dotColor: palette.greenText, textColor: palette.greenText, labelKey: "settings.remotePeerStatusOnline" };
    case "connecting":
      return { dotColor: palette.amberText, textColor: palette.amberText, labelKey: "settings.remotePeerStatusConnecting" };
    case "error":
      return { dotColor: palette.redText, textColor: palette.redText, labelKey: "settings.remotePeerStatusError" };
    default:
      return { dotColor: palette.textMuted, textColor: palette.textMuted, labelKey: "settings.remotePeerStatusDisconnected" };
  }
}

export function SettingsRemoteTab(props: SettingsRemoteTabProps) {
  const { store } = props;

  // Section 1: Host & Relay drafts (null = mirror store value)
  const hostNameDraft = signal<string | null>(null);
  const hostSavedNotice = signal(false);
  const relayUrlDraft = signal<string | null>(null);
  const relaySecretDraft = signal("");
  const relaySavedNotice = signal(false);
  const relayGuideExpanded = signal(false);

  // Copy feedback key (e.g., "lan:0", "code", "link")
  const copiedKey = signal<string | null>(null);
  let copyTimer: ReturnType<typeof setTimeout> | null = null;
  const flashCopied = (key: string, text: string) => {
    void Clipboard.writeText(text);
    copiedKey.set(key);
    if (copyTimer !== null) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      if (copiedKey() === key) copiedKey.set(null);
      copyTimer = null;
    }, 1500);
  };

  // Section 2: Pairing countdown tick (1s interval while active pairing exists)
  const nowTick = signal(Date.now());
  const pairingBusy = signal(false);

  // Section 4: Remote Peers UI state
  const addPeerOpen = signal(false);
  const peerMode = signal<RemotePeerConnectionMode>("auto");
  const peerHostName = signal("");
  const peerHostId = signal("");
  const peerLanUrl = signal("");
  const peerRelayUrl = signal("");
  const peerPairingCode = signal("");
  const peerDeviceToken = signal("");
  const peerAddBusy = signal(false);
  const peerAddError = signal<string | null>(null);

  // Per-device / per-peer collapsible card expansion (default collapsed, matching Settings -> Plugins)
  const expandedDevices = signal<Record<string, boolean>>({});
  const isDeviceExpanded = (deviceId: string) => Boolean(expandedDevices()[deviceId]);
  const toggleDeviceExpanded = (deviceId: string) => {
    expandedDevices.update((cur) => ({ ...cur, [deviceId]: !cur[deviceId] }));
  };
  const expandedPeers = signal<Record<string, boolean>>({});
  const isPeerCardExpanded = (peerId: string) => Boolean(expandedPeers()[peerId]);
  const togglePeerCardExpanded = (peerId: string) => {
    expandedPeers.update((cur) => ({ ...cur, [peerId]: !cur[peerId] }));
  };
  // Per-peer expanded snapshot & message composer state
  const expandedPeerId = signal<string | null>(null);
  const snapshotLoadingPeerId = signal<string | null>(null);
  const peerMsgDrafts = signal<Record<string, string>>({});
  const peerSendStatus = signal<Record<string, { ok: boolean; text: string }>>({});
  const peerSendingId = signal<string | null>(null);
  const renamingPeerId = signal<string | null>(null);
  const renamePeerDraft = signal("");
  const renamePeerBusy = signal(false);

  // Refresh remote state on mount
  effect(() => {
    void store.refreshRemoteState();
  });

  // Live 1s countdown timer while a pairing code is active
  effect(() => {
    const active = store.remoteActivePairing();
    if (!active) return;
    nowTick.set(Date.now());
    const timer = setInterval(() => {
      nowTick.set(Date.now());
    }, 1000);
    cleanup(() => clearInterval(timer));
  });

  cleanup(() => {
    if (copyTimer !== null) {
      clearTimeout(copyTimer);
      copyTimer = null;
    }
  });

  const chrome = () => resolveCardChrome(props.palette());
  const cardStyle = () => ({
    backgroundColor: chrome().cardBg,
    borderWidth: 1,
    borderColor: chrome().borderColor,
    borderRadius: chrome().radius,
    boxShadow: chrome().cardShadow,
    paddingHorizontal: 12,
    paddingVertical: 11,
    gap: 10,
  });

  const inputStyle = () => ({
    fontFamily: FONT_MONO,
    fontSize: fs(11.5),
    color: props.palette().textPrimary,
    backgroundColor: props.palette().bgInput,
    borderWidth: 1,
    borderColor: props.palette().lineDefault,
    borderRadius: props.palette().radius.sm,
    paddingHorizontal: 8,
    paddingVertical: 5,
  });

  const subtleBtnStyle = () => ({
    ...HOVER_TRANSITION,
    flexDirection: "row" as const,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: props.palette().radius.sm,
    borderWidth: 1,
    borderColor: props.palette().lineDefault,
    backgroundColor: props.palette().bgHeader,
    cursor: "pointer" as const,
  });

  const primaryBtnStyle = () =>
    structuralActionButtonStyle(props.palette(), { paddingHorizontal: 10, paddingVertical: 5 });

  const hostActionBtnWidth = () => Math.round(68 * (fs(11.5) / 11.5));

  const saveHostName = async () => {
    const raw = (hostNameDraft() ?? store.remoteConfig().hostName).trim();
    if (!raw) return;
    try {
      await store.updateRemoteConfig({ hostName: raw });
      hostNameDraft.set(null);
      hostSavedNotice.set(true);
      setTimeout(() => hostSavedNotice.set(false), 1400);
    } catch {
      // store.remoteError captures message
    }
  };

  const currentRelayList = (): string[] => {
    const c = store.remoteConfig();
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of [...(c.relayUrls ?? []), c.relayUrl]) {
      const clean = (raw ?? "").trim().replace(/\/+$/, "");
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
    return out;
  };

  const saveRelayListUpdate = async (
    nextUrls: string[],
    nextPreferred?: string | null,
    extraSecret?: string,
  ) => {
    try {
      await store.updateRemoteConfig({
        relayUrls: nextUrls,
        ...(nextPreferred !== undefined ? { preferredRelayUrl: nextPreferred } : {}),
        ...(extraSecret ? { relaySecret: extraSecret } : {}),
      });
      relaySavedNotice.set(true);
      setTimeout(() => relaySavedNotice.set(false), 1400);
    } catch {
      // store.remoteError captures message
    }
  };

  const handleAddRelayUrl = async () => {
    const raw = (relayUrlDraft() ?? "").trim().replace(/\/+$/, "");
    if (!raw) return;
    const list = currentRelayList();
    if (list.includes(raw)) {
      relayUrlDraft.set("");
      return;
    }
    const nextList = [...list, raw];
    relayUrlDraft.set("");
    await saveRelayListUpdate(nextList);
  };

  const handleMoveRelay = async (idx: number, delta: -1 | 1) => {
    const list = [...currentRelayList()];
    const target = idx + delta;
    if (target < 0 || target >= list.length) return;
    const [item] = list.splice(idx, 1);
    list.splice(target, 0, item!);
    await saveRelayListUpdate(list);
  };

  const handleRemoveRelay = async (url: string) => {
    const list = currentRelayList().filter((u) => u !== url);
    const nextPref = store.remoteConfig().preferredRelayUrl === url ? null : undefined;
    await saveRelayListUpdate(list, nextPref);
  };

  const handleTogglePreferredRelay = async (url: string | null) => {
    const nextPref = url && store.remoteConfig().preferredRelayUrl === url ? null : url;
    await saveRelayListUpdate(currentRelayList(), nextPref);
  };

  const saveRelayConfig = async () => {
    const clean = (relayUrlDraft() ?? "").trim().replace(/\/+$/, "");
    const nextSecret = relaySecretDraft().trim();
    const list = currentRelayList();
    if (!clean) {
      if (nextSecret) {
        await saveRelayListUpdate(list, undefined, nextSecret);
      } else if (list.length <= 1) {
        await saveRelayListUpdate([], null);
      }
      relayUrlDraft.set(null);
      relaySecretDraft.set("");
      return;
    }
    const nextList = list.includes(clean) ? list : [...list, clean];
    await saveRelayListUpdate(nextList, undefined, nextSecret);
    relayUrlDraft.set(null);
    relaySecretDraft.set("");
  };

  const handleGeneratePairing = async () => {
    if (pairingBusy()) return;
    pairingBusy.set(true);
    try {
      await store.createRemotePairing();
      nowTick.set(Date.now());
    } finally {
      pairingBusy.set(false);
    }
  };

  const handleAddPeer = async () => {
    if (peerAddBusy()) return;
    peerAddError.set(null);
    const mode = peerMode();
    const lanUrl = peerLanUrl().trim();
    const relayUrl = peerRelayUrl().trim();
    const code = peerPairingCode().trim();
    const token = peerDeviceToken().trim();

    if (!code && !token) {
      peerAddError.set(t(store.locale(), "settings.remotePeerPairingCodePlaceholder"));
      return;
    }
    if (mode === "lan" && !lanUrl) {
      peerAddError.set(t(store.locale(), "settings.remotePeerLanUrlPlaceholder"));
      return;
    }
    if (mode === "relay" && !relayUrl) {
      peerAddError.set(t(store.locale(), "settings.remotePeerRelayUrlPlaceholder"));
      return;
    }
    if (mode === "auto" && !lanUrl && !relayUrl) {
      peerAddError.set(t(store.locale(), "settings.remotePeerLanUrlPlaceholder"));
      return;
    }

    peerAddBusy.set(true);
    try {
      const enteredName = peerHostName().trim() || undefined;
      await store.addRemotePeer({
        connectionMode: mode,
        hostName: enteredName,
        customName: enteredName,
        hostId: peerHostId().trim() || undefined,
        lanUrl: lanUrl || null,
        relayUrl: relayUrl || null,
        pairingCode: code || undefined,
        deviceToken: token || undefined,
        autoConnect: true,
      });
      peerHostName.set("");
      peerHostId.set("");
      peerLanUrl.set("");
      peerRelayUrl.set("");
      peerPairingCode.set("");
      peerDeviceToken.set("");
      addPeerOpen.set(false);
    } catch (err) {
      peerAddError.set(err instanceof Error ? err.message : String(err));
    } finally {
      peerAddBusy.set(false);
    }
  };

  const startRenamePeer = (peer: RemotePeerDTO) => {
    renamingPeerId.set(peer.id);
    renamePeerDraft.set(peer.customName?.trim() || peer.hostName);
  };

  const cancelRenamePeer = () => {
    renamingPeerId.set(null);
    renamePeerDraft.set("");
  };

  const saveRenamePeer = async (peerId: string) => {
    if (renamePeerBusy()) return;
    renamePeerBusy.set(true);
    try {
      const nextName = renamePeerDraft().trim();
      await store.renameRemotePeer(peerId, nextName || null);
      renamingPeerId.set(null);
      renamePeerDraft.set("");
    } catch {
      // handled by store.remoteError
    } finally {
      renamePeerBusy.set(false);
    }
  };

  const handleInspectPeer = async (peerId: string, forceRefresh = false) => {
    if (!forceRefresh && expandedPeerId() === peerId) {
      expandedPeerId.set(null);
      return;
    }
    expandedPeerId.set(peerId);
    snapshotLoadingPeerId.set(peerId);
    try {
      await store.getRemotePeerSnapshot(peerId, true);
    } catch {
      // handled by store.remoteError
    } finally {
      if (snapshotLoadingPeerId() === peerId) {
        snapshotLoadingPeerId.set(null);
      }
    }
  };

  const handleSendToPeer = async (peerId: string) => {
    const text = (peerMsgDrafts()[peerId] ?? "").trim();
    if (!text || peerSendingId() === peerId) return;
    peerSendingId.set(peerId);
    try {
      const res = await store.sendToRemotePeer({
        peerId,
        text,
        channel: "anna",
      });
      if (res.ok) {
        peerMsgDrafts.update((m) => ({ ...m, [peerId]: "" }));
        peerSendStatus.update((m) => ({
          ...m,
          [peerId]: { ok: true, text: t(store.locale(), "settings.remotePeerSendOk") },
        }));
      } else {
        peerSendStatus.update((m) => ({
          ...m,
          [peerId]: { ok: false, text: t(store.locale(), "settings.remotePeerSendFail", { err: "rejected" }) },
        }));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      peerSendStatus.update((m) => ({
        ...m,
        [peerId]: { ok: false, text: t(store.locale(), "settings.remotePeerSendFail", { err: msg }) },
      }));
    } finally {
      if (peerSendingId() === peerId) peerSendingId.set(null);
    }
  };

  const cfg = () => store.remoteConfig();
  const activePairing = () => store.remoteActivePairing();
  const hasRelayUrl = () => Boolean(cfg().relayUrl.trim());
  const pairingRemainingMs = () => {
    const p = activePairing();
    if (!p) return 0;
    return Math.max(0, p.expiresAt - nowTick());
  };
  const primaryLanUrl = () => {
    const p = activePairing();
    const raw = p?.lanUrl || p?.lanUrls?.[0] || cfg().lanUrls?.[0] || "";
    return raw.trim();
  };
  const pairingQrPayload = () => {
    const p = activePairing();
    if (!p) return "";
    return resolvePairingQrPayload(p, cfg());
  };
  const pairingQrDataUrl = () => {
    const payload = pairingQrPayload();
    if (!payload) return "";
    try {
      return renderQrSvgDataUrl(payload, {
        size: 368,
        margin: 4,
        darkColor: "#000000",
        lightColor: "#FFFFFF",
      });
    } catch {
      return "";
    }
  };

  const activeDevices = () => store.remoteDevices().filter((d) => d.revokedAt === null);
  const isDeviceRecentlyOnline = (lastSeenAt: number | null) =>
    Boolean(lastSeenAt && Date.now() - lastSeenAt < 5 * 60_000);

  return (
    <View testID="settings-remote-panel" style={{ gap: 12 }}>
      {/* Header */}
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text
            testID="settings-remote-title"
            style={{ fontFamily: FONT_SANS, fontSize: fs(14), fontWeight: "700", color: props.palette().textPrimary }}
          >
            {t(store.locale(), "settings.remoteTitle")}
          </Text>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textMuted, marginTop: 2 }}>
            {t(store.locale(), "settings.remoteSub")}
          </Text>
        </View>
        <View
          role="button"
          testID="remote-refresh-btn"
          onPress={() => void store.refreshRemoteState({ force: true })}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={subtleBtnStyle()}
        >
          <SolarIcon name="refresh" size={12} color={props.palette().textSecondary} />
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textSecondary }}>
            {t(store.locale(), "settings.remoteRefresh")}
          </Text>
        </View>
      </View>

      {/* Global error banner (if any) */}
      <If when={Boolean(store.remoteError())}>
        <View
          testID="remote-error-banner"
          style={{
            paddingHorizontal: 10,
            paddingVertical: 7,
            borderRadius: props.palette().radius.sm,
            borderWidth: 1,
            borderColor: props.palette().red,
            backgroundColor: props.palette().redTint,
          }}
        >
          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().redText }}>
            {store.remoteError()}
          </Text>
        </View>
      </If>

      {/* =================================================================
          SECTION 1: 主机与中继 (Host & Pure-Relay Config)
          ================================================================= */}
      <View testID="remote-card-host" style={cardStyle()}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "700", color: props.palette().textPrimary }}>
            {t(store.locale(), "settings.remoteSectionHost")}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <If when={cfg().e2eeEnabled}>
              <View testID="remote-e2ee-badge" style={statusBadgeBoxStyle(props.palette(), "success", { compact: true })}>
                <Text style={statusBadgeTextStyle(props.palette(), "success", { mono: true, compact: true })}>
                  E2EE
                </Text>
              </View>
            </If>
            <View
              testID="remote-relay-status-pill"
              style={{
                ...statusBadgeBoxStyle(props.palette(), "neutral", { compact: true }),
                gap: 5,
                paddingHorizontal: 8,
              }}
            >
              <View
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: 4,
                  backgroundColor: relayStatusMeta(cfg().relayStatus, props.palette()).dotColor,
                }}
              />
              <Text
                testID="remote-relay-status-text"
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(10.5),
                  color: relayStatusMeta(cfg().relayStatus, props.palette()).textColor,
                }}
              >
                {t(store.locale(), relayStatusMeta(cfg().relayStatus, props.palette()).labelKey)}
              </Text>
            </View>
          </View>
        </View>

        {/* Host Name */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textSecondary, width: 76 }}>
            {t(store.locale(), "settings.remoteHostName")}
          </Text>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Input
              testID="remote-host-name-input"
              value={hostNameDraft() ?? cfg().hostName}
              onChange={(e) => hostNameDraft.set(e.value)}
              onSubmit={() => void saveHostName()}
              placeholder={t(store.locale(), "settings.remoteHostNamePlaceholder")}
              style={inputStyle()}
            />
          </View>
          <View
            role="button"
            testID="remote-host-name-save-btn"
            onPress={() => void saveHostName()}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={{
              ...primaryBtnStyle(),
              width: hostActionBtnWidth(),
              flexShrink: 0,
              paddingHorizontal: 6,
            }}
          >
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().structuralActionFg, numberOfLines: 1 }}>
              {t(store.locale(), hostSavedNotice() ? "settings.remoteSaved" : "settings.remoteSave")}
            </Text>
          </View>
        </View>

        {/* Persistent Host ID */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), color: props.palette().textSecondary, width: 76 }}>
            {t(store.locale(), "settings.remoteHostId")}
          </Text>
          <View
            testID="remote-host-id-box"
            style={{
              flex: 1,
              minWidth: 0,
              paddingHorizontal: 8,
              paddingVertical: 5,
              borderRadius: props.palette().radius.sm,
              backgroundColor: props.palette().bgInput,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
            }}
          >
            <Text
              testID="remote-host-id-value"
              style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textPrimary }}
            >
              {cfg().hostId || "—"}
            </Text>
          </View>
          <View
            role="button"
            testID="remote-host-id-copy-btn"
            onPress={() => {
              if (cfg().hostId) flashCopied("hostId", cfg().hostId);
            }}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={{
              ...subtleBtnStyle(),
              width: hostActionBtnWidth(),
              flexShrink: 0,
              paddingHorizontal: 6,
            }}
          >
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textSecondary, numberOfLines: 1 }}>
              {t(store.locale(), copiedKey() === "hostId" ? "settings.remoteCopied" : "settings.remoteCopy")}
            </Text>
          </View>
        </View>

        <View style={{ height: 1, backgroundColor: props.palette().lineSubtle }} />

        <If when={Boolean(cfg().relayError)}>
          <Text
            testID="remote-relay-error"
            style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().redText }}
          >
            {cfg().relayError}
          </Text>
        </If>

        {/* Multi-Relay Priority List & Optional Secret */}
        <View style={{ gap: 7 }}>
          <If when={currentRelayList().length > 0}>
            <View testID="remote-relay-list" style={{ gap: 5 }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
                  {cfg().preferredRelayUrl
                    ? `${t(store.locale(), "settings.remoteRelayPinned")}: ${cfg().preferredRelayUrl}`
                    : t(store.locale(), "settings.remoteRelayAutoMode")}
                </Text>
                <If when={Boolean(cfg().preferredRelayUrl)}>
                  <View
                    role="button"
                    testID="remote-relay-auto-btn"
                    onPress={() => void handleTogglePreferredRelay(null)}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={{ ...subtleBtnStyle(), paddingHorizontal: 7, paddingVertical: 3 }}
                  >
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().accentText }}>
                      {t(store.locale(), "settings.remoteRelayUseAuto")}
                    </Text>
                  </View>
                </If>
              </View>

              <Each of={currentRelayList()} key={(u: string) => u}>
                {(urlAccessor, idxAccessor) => {
                  const url = () => urlAccessor();
                  const idx = () => idxAccessor();
                  const isPinned = () => cfg().preferredRelayUrl === url();
                  const isActive = () =>
                    cfg().relayStatus === "connected" && cfg().activeRelayUrl === url();
                  return (
                    <View
                      testID={`remote-relay-item-${idx()}`}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 6,
                        paddingHorizontal: 8,
                        paddingVertical: 5,
                        borderRadius: props.palette().radius.sm,
                        backgroundColor: props.palette().bgInput,
                        borderWidth: 1,
                        borderColor: isActive()
                          ? props.palette().greenText
                          : isPinned()
                            ? props.palette().accent
                            : props.palette().lineSubtle,
                      }}
                    >
                      <View style={{ flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: props.palette().textMuted }}>
                          #{idx() + 1}
                        </Text>
                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textPrimary }}>
                          {url()}
                        </Text>
                        <If when={isActive()}>
                          <View
                            testID={`remote-relay-active-badge-${idx()}`}
                            style={statusBadgeBoxStyle(props.palette(), "success", { compact: true })}
                          >
                            <Text style={statusBadgeTextStyle(props.palette(), "success", { mono: true, compact: true })}>
                              {t(store.locale(), "settings.remoteRelayActive")}
                            </Text>
                          </View>
                        </If>
                        <If when={isPinned()}>
                          <View
                            testID={`remote-relay-pinned-badge-${idx()}`}
                            style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}
                          >
                            <Text style={statusBadgeTextStyle(props.palette(), "neutral", { mono: true, compact: true })}>
                              {t(store.locale(), "settings.remoteRelayPinned")}
                            </Text>
                          </View>
                        </If>
                      </View>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                        <View
                          role="button"
                          testID={`remote-relay-pin-${idx()}`}
                          onPress={() => void handleTogglePreferredRelay(url())}
                          hoverStyle={{ backgroundColor: props.palette().bgHover }}
                          style={{ ...subtleBtnStyle(), paddingHorizontal: 6, paddingVertical: 2 }}
                        >
                          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10), color: isPinned() ? props.palette().accentText : props.palette().textSecondary }}>
                            {t(store.locale(), isPinned() ? "settings.remoteRelayUseAuto" : "settings.remoteRelayPin")}
                          </Text>
                        </View>
                        <View
                          role="button"
                          testID={`remote-relay-up-${idx()}`}
                          onPress={() => void handleMoveRelay(idx(), -1)}
                          hoverStyle={{ backgroundColor: props.palette().bgHover }}
                          style={{ ...subtleBtnStyle(), paddingHorizontal: 5, paddingVertical: 2, opacity: idx() === 0 ? 0.4 : 1 }}
                        >
                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: props.palette().textSecondary }}>↑</Text>
                        </View>
                        <View
                          role="button"
                          testID={`remote-relay-down-${idx()}`}
                          onPress={() => void handleMoveRelay(idx(), 1)}
                          hoverStyle={{ backgroundColor: props.palette().bgHover }}
                          style={{ ...subtleBtnStyle(), paddingHorizontal: 5, paddingVertical: 2, opacity: idx() === currentRelayList().length - 1 ? 0.4 : 1 }}
                        >
                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: props.palette().textSecondary }}>↓</Text>
                        </View>
                        <View
                          role="button"
                          testID={`remote-relay-remove-${idx()}`}
                          onPress={() => void handleRemoveRelay(url())}
                          hoverStyle={{ backgroundColor: props.palette().redTint }}
                          style={{ ...subtleBtnStyle(), paddingHorizontal: 5, paddingVertical: 2 }}
                        >
                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: props.palette().redText }}>×</Text>
                        </View>
                      </View>
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textSecondary, width: 76 }}>
              {t(store.locale(), "settings.remoteRelayUrl")}
            </Text>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Input
                testID="remote-relay-url-input"
                value={relayUrlDraft() ?? ""}
                onChange={(e) => relayUrlDraft.set(e.value)}
                onSubmit={() => void (currentRelayList().length > 0 ? handleAddRelayUrl() : saveRelayConfig())}
                placeholder={t(store.locale(), "settings.remoteRelayUrlPlaceholder")}
                style={inputStyle()}
              />
            </View>
            <View
              role="button"
              testID="remote-relay-add-btn"
              onPress={() => void handleAddRelayUrl()}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={subtleBtnStyle()}
            >
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textSecondary }}>
                + {t(store.locale(), "settings.remoteRelayAdd")}
              </Text>
            </View>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted, width: 76 }}>
              {t(store.locale(), "settings.remoteRelaySecret")}
            </Text>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Input
                testID="remote-relay-secret-input"
                value={relaySecretDraft()}
                onChange={(e) => relaySecretDraft.set(e.value)}
                onSubmit={() => void saveRelayConfig()}
                placeholder={
                  cfg().relaySecretConfigured
                    ? t(store.locale(), "settings.remoteRelaySecretConfigured")
                    : t(store.locale(), "settings.remoteRelaySecretPlaceholder")
                }
                style={inputStyle()}
              />
            </View>
            <View
              role="button"
              testID="remote-relay-save-btn"
              onPress={() => void saveRelayConfig()}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={primaryBtnStyle()}
            >
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().structuralActionFg }}>
                {t(store.locale(), relaySavedNotice() ? "settings.remoteSaved" : "settings.remoteRelaySave")}
              </Text>
            </View>
          </View>

          {/* Collapsible Self-Hosted Relay Deployment Guide (collapsed by default) */}
          <View
            style={{
              marginTop: 4,
              borderRadius: props.palette().radius.sm,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
              backgroundColor: props.palette().bgHeader,
              overflow: "hidden",
            }}
          >
            <View
              role="button"
              testID="remote-relay-guide-toggle"
              onPress={() => relayGuideExpanded.set(!relayGuideExpanded())}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingHorizontal: 10,
                paddingVertical: 7,
                cursor: "pointer",
              }}
            >
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textSecondary }}>
                {t(store.locale(), "settings.remoteRelayGuideToggle")}
              </Text>
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>
                {relayGuideExpanded() ? "▾" : "▸"}
              </Text>
            </View>

            <If when={relayGuideExpanded()}>
              <View
                testID="remote-relay-guide-body"
                style={{
                  gap: 10,
                  paddingHorizontal: 10,
                  paddingVertical: 9,
                  borderTopWidth: 1,
                  borderColor: props.palette().lineSubtle,
                  backgroundColor: props.palette().bgInput,
                }}
              >
                {/* a) 3-Step Cloudflare Workers Deploy */}
                <View style={{ gap: 4 }}>
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().textPrimary }}>
                    {t(store.locale(), "settings.remoteRelayGuideStepsTitle")}
                  </Text>
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textSecondary }}>
                    {t(store.locale(), "settings.remoteRelayGuideStep1")}
                  </Text>
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textSecondary }}>
                    {t(store.locale(), "settings.remoteRelayGuideStep2")}
                  </Text>
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textSecondary }}>
                    {t(store.locale(), "settings.remoteRelayGuideStep3")}
                  </Text>
                  <Text
                    testID="remote-relay-guide-domain-tip"
                    style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().accentText, marginTop: 2 }}
                  >
                    {t(store.locale(), "settings.remoteRelayGuideDomainTip")}
                  </Text>
                </View>

                <View style={{ height: 1, backgroundColor: props.palette().lineSubtle }} />

                {/* b) Standalone Worker Script & wrangler.toml */}
                <View style={{ gap: 6 }}>
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().textPrimary }}>
                    {t(store.locale(), "settings.remoteRelayGuideScriptsTitle")}
                  </Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                    <View
                      role="button"
                      testID="remote-relay-copy-worker-btn"
                      onPress={() => flashCopied("relayWorker", ANNA_RELAY_WORKER_JS)}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={primaryBtnStyle()}
                    >
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(11),
                          fontWeight: "600",
                          color: props.palette().structuralActionFg,
                        }}
                      >
                        {t(store.locale(), copiedKey() === "relayWorker" ? "settings.remoteCopied" : "settings.remoteRelayCopyWorker")}
                      </Text>
                    </View>
                    <View
                      role="button"
                      testID="remote-relay-copy-wrangler-btn"
                      onPress={() => flashCopied("relayWrangler", ANNA_RELAY_WRANGLER_TOML)}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={subtleBtnStyle()}
                    >
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(11),
                          color: copiedKey() === "relayWrangler" ? props.palette().greenText : props.palette().textPrimary,
                        }}
                      >
                        {t(store.locale(), copiedKey() === "relayWrangler" ? "settings.remoteCopied" : "settings.remoteRelayCopyWrangler")}
                      </Text>
                    </View>
                  </View>
                </View>

                <View style={{ height: 1, backgroundColor: props.palette().lineSubtle }} />

                {/* c) AI One-Click Deploy Prompt */}
                <View style={{ gap: 6 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().textPrimary }}>
                      {t(store.locale(), "settings.remoteRelayGuidePromptTitle")}
                    </Text>
                    <View
                      role="button"
                      testID="remote-relay-copy-prompt-btn"
                      onPress={() => flashCopied("relayAiPrompt", ANNA_RELAY_AI_DEPLOY_PROMPT)}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={primaryBtnStyle()}
                    >
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(11),
                          fontWeight: "600",
                          color: props.palette().structuralActionFg,
                        }}
                      >
                        {t(store.locale(), copiedKey() === "relayAiPrompt" ? "settings.remoteCopied" : "settings.remoteRelayCopyPrompt")}
                      </Text>
                    </View>
                  </View>
                  <View
                    testID="remote-relay-ai-prompt-preview"
                    style={{
                      paddingHorizontal: 9,
                      paddingVertical: 7,
                      borderRadius: props.palette().radius.sm,
                      backgroundColor: props.palette().bgHeader,
                      borderWidth: 1,
                      borderColor: props.palette().lineSubtle,
                    }}
                  >
                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().textSecondary }}>
                      {ANNA_RELAY_AI_DEPLOY_PROMPT}
                    </Text>
                  </View>
                </View>
              </View>
            </If>
          </View>
        </View>
      </View>

      {/* =================================================================
          SECTION 2: 手机配对 (Pure-Relay QR + 6-digit code)
          ================================================================= */}
      <View testID="remote-card-pairing" style={cardStyle()}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <View style={{ flex: 1, minWidth: 180 }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "700", color: props.palette().textPrimary }}>
              {t(store.locale(), "settings.remoteSectionPairing")}
            </Text>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textMuted, marginTop: 2 }}>
              {t(store.locale(), "settings.remotePairingDesc")}
            </Text>
          </View>
          <View
            role="button"
            testID="remote-generate-pairing-btn"
            onPress={() => {
              void handleGeneratePairing();
            }}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={{
              ...primaryBtnStyle(),
              opacity: pairingBusy() ? 0.65 : 1,
              cursor: pairingBusy() ? "default" : "pointer",
            }}
          >
            <SolarIcon name="refresh" size={12} color={props.palette().structuralActionFg} />
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().structuralActionFg }}>
              {t(
                store.locale(),
                activePairing() ? "settings.remoteRegenerateCode" : "settings.remoteGenerateCode",
              )}
            </Text>
          </View>
        </View>

        <View
          testID="remote-pairing-mode-hint"
          style={{
            paddingHorizontal: 10,
            paddingVertical: 7,
            borderRadius: props.palette().radius.sm,
            backgroundColor: props.palette().bgInput,
            borderWidth: 1,
            borderColor: props.palette().lineSubtle,
          }}
        >
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textSecondary }}>
            {t(
              store.locale(),
              hasRelayUrl()
                ? "settings.remotePairingDualPathHint"
                : "settings.remotePairingLanOnlyHint",
            )}
          </Text>
        </View>

        <If when={Boolean(activePairing())}>
          {() => (
            <View
              testID="remote-pairing-active-box"
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 16,
                padding: 12,
                borderRadius: props.palette().radius.sm,
                backgroundColor: props.palette().bgInput,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
              }}
            >
              {/* Crisp 2x HiDPI Pure SVG QR Code (ISO 4-module quiet zone) */}
              <If when={Boolean(pairingQrDataUrl())}>
                <View
                  testID="remote-pairing-qr-frame"
                  style={{
                    width: 196,
                    height: 196,
                    padding: 6,
                    backgroundColor: "#FFFFFF",
                    borderRadius: props.palette().radius.sm,
                    borderWidth: 1,
                    borderColor: props.palette().lineDefault,
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                    opacity: pairingRemainingMs() > 0 ? 1 : 0.35,
                  }}
                >
                  <Image
                    testID="remote-pairing-qr-image"
                    src={pairingQrDataUrl()}
                    style={{ width: 184, height: 184 }}
                  />
                </View>
              </If>

              {/* Temporary 6-digit code, 5-min countdown & quick actions */}
              <View style={{ flex: 1, minWidth: 180, gap: 10 }}>
                <View style={{ gap: 4 }}>
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
                    {t(store.locale(), "settings.remotePairingCodeLabel")}
                  </Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", gap: 10 }}>
                    <Text
                      testID="remote-pairing-code"
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(28),
                        fontWeight: "700",
                        letterSpacing: 3,
                        color: pairingRemainingMs() > 0 ? props.palette().textPrimary : props.palette().textMuted,
                      }}
                    >
                      {formatPairingCodeDisplay(activePairing()!.pairingCode)}
                    </Text>
                    <Text
                      testID="remote-pairing-countdown"
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(11.5),
                        color: pairingRemainingMs() > 0 ? props.palette().amberText : props.palette().redText,
                      }}
                    >
                      {pairingRemainingMs() > 0
                        ? t(store.locale(), "settings.remotePairingExpires", {
                            time: formatCountdown(pairingRemainingMs()),
                          })
                        : t(store.locale(), "settings.remotePairingExpired")}
                    </Text>
                  </View>
                </View>

                <If when={Boolean(primaryLanUrl())}>
                  <View
                    style={{
                      flexDirection: "row",
                      flexWrap: "wrap",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
                      {t(store.locale(), "settings.remotePairingLanAddressLabel")}
                    </Text>
                    <Text
                      testID="remote-pairing-lan-url"
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(11.5),
                        fontWeight: "600",
                        color: props.palette().textPrimary,
                      }}
                    >
                      {primaryLanUrl()}
                    </Text>
                    <View
                      role="button"
                      testID="remote-copy-lan-url-btn"
                      onPress={() => flashCopied("lanUrl", primaryLanUrl())}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={{
                        ...subtleBtnStyle(),
                        paddingHorizontal: 7,
                        paddingVertical: 2,
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(10.5),
                          color:
                            copiedKey() === "lanUrl"
                              ? props.palette().greenText
                              : props.palette().textSecondary,
                        }}
                      >
                        {t(
                          store.locale(),
                          copiedKey() === "lanUrl" ? "settings.remoteCopied" : "settings.remoteCopyAddress",
                        )}
                      </Text>
                    </View>
                  </View>
                </If>

                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
                  {t(store.locale(), "settings.remotePairingAutoInvalidateHint")}
                </Text>

                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  <View
                    role="button"
                    testID="remote-copy-code-btn"
                    onPress={() => flashCopied("code", activePairing()!.pairingCode)}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={subtleBtnStyle()}
                  >
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(11.5),
                        color: copiedKey() === "code" ? props.palette().greenText : props.palette().textPrimary,
                      }}
                    >
                      {t(store.locale(), copiedKey() === "code" ? "settings.remoteCopied" : "settings.remoteCopyCode")}
                    </Text>
                  </View>
                  <View
                    role="button"
                    testID="remote-refresh-pairing-btn"
                    onPress={() => void handleGeneratePairing()}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={subtleBtnStyle()}
                  >
                    <SolarIcon name="refresh" size={11} color={props.palette().textSecondary} />
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textSecondary }}>
                      {t(store.locale(), "settings.remoteRegenerateCode")}
                    </Text>
                  </View>
                </View>
              </View>
            </View>
          )}
        </If>
      </View>

      {/* =================================================================
          SECTION 3: 已配对设备 (Paired Devices)
          ================================================================= */}
      <View testID="remote-card-devices" style={cardStyle()}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "700", color: props.palette().textPrimary }}>
            {t(store.locale(), "settings.remoteSectionDevices")}
          </Text>
          <Text
            testID="remote-devices-count"
            style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}
          >
            {String(activeDevices().length)}
          </Text>
        </View>

        <If when={activeDevices().length === 0}>
          <Text
            testID="remote-devices-empty"
            style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textMuted }}
          >
            {t(store.locale(), "settings.remoteDevicesEmpty")}
          </Text>
        </If>

        <If when={activeDevices().length > 0}>
          <View testID="remote-devices-list" style={{ gap: 8 }}>
            <Each of={activeDevices()} key={(d: PairedDeviceDTO) => d.id}>
              {(devAccessor) => {
                const dev = () => devAccessor();
                const isOnline = () =>
                  typeof dev().online === "boolean"
                    ? Boolean(dev().online)
                    : isDeviceRecentlyOnline(dev().lastSeenAt);
                const transport = () => (isOnline() ? (dev().transport ?? null) : null);
                const expanded = () => isDeviceExpanded(dev().id);
                return (
                  <View
                    testID={`remote-device-row-${dev().id}`}
                    style={settingsCollapsibleCardStyle(props.palette())}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        flexWrap: "wrap",
                        rowGap: 6,
                        columnGap: 8,
                      }}
                    >
                      <View
                        role="button"
                        testID={`remote-device-header-${dev().id}`}
                        accessibilityState={{ expanded: expanded() }}
                        onPress={() => toggleDeviceExpanded(dev().id)}
                        hoverStyle={{ opacity: 0.88 }}
                        style={{
                          ...HOVER_TRANSITION,
                          flexGrow: 1,
                          flexShrink: 1,
                          minWidth: 140,
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 8,
                          cursor: "pointer",
                        }}
                      >
                        <View style={settingsCollapsibleIconBoxStyle(props.palette())}>
                          <SolarIcon
                            name={dev().deviceType === "desktop" ? "terminal" : "widget"}
                            size={15}
                            color={props.palette().textPrimary}
                          />
                        </View>
                        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                          <View
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: 4,
                              backgroundColor: isOnline()
                                ? props.palette().greenText
                                : props.palette().textMuted,
                              flexShrink: 0,
                            }}
                          />
                          <Text
                            style={{
                              fontFamily: FONT_SANS,
                              fontSize: fs(12.5),
                              fontWeight: "700",
                              color: props.palette().textPrimary,
                              numberOfLines: 1,
                            }}
                          >
                            {dev().name}
                          </Text>
                          <View style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}>
                            <Text style={statusBadgeTextStyle(props.palette(), "neutral", { mono: true, compact: true })}>
                              {t(
                                store.locale(),
                                dev().deviceType === "desktop"
                                  ? "settings.remoteDeviceTypeDesktop"
                                  : "settings.remoteDeviceTypeMobile",
                              )}
                            </Text>
                          </View>
                          {(() => {
                            const trTone = () =>
                              transport() === "lan" || (transport() !== "relay" && isOnline())
                                ? ("success" as const)
                                : ("neutral" as const);
                            return (
                              <View
                                testID={`remote-device-transport-${dev().id}`}
                                style={statusBadgeBoxStyle(props.palette(), trTone(), { compact: true })}
                              >
                                <Text style={statusBadgeTextStyle(props.palette(), trTone(), { mono: true, compact: true })}>
                                  {transport() === "lan"
                                    ? t(store.locale(), "settings.remoteDeviceTransportLan")
                                    : transport() === "relay"
                                      ? t(store.locale(), "settings.remoteDeviceTransportRelay")
                                      : t(
                                          store.locale(),
                                          isOnline()
                                            ? "settings.remoteDeviceStatusOnline"
                                            : "settings.remoteDeviceStatusOffline",
                                        )}
                                </Text>
                              </View>
                            );
                          })()}
                        </View>
                      </View>

                      <SettingsExpandChevron
                        testID={`remote-device-expand-${dev().id}`}
                        expanded={expanded}
                        onPress={() => toggleDeviceExpanded(dev().id)}
                        palette={props.palette}
                      />
                    </View>

                    <LazyCollapsible
                      open={expanded}
                      reveal={() => !isAppMotionReduced()}
                      testID={`remote-device-reveal-${dev().id}`}
                      content={() => (
                        <View
                          testID={`remote-device-body-${dev().id}`}
                          style={settingsCollapsibleBodyStyle(props.palette())}
                        >
                          <Text
                            testID={`remote-device-meta-${dev().id}`}
                            style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().textMuted }}
                          >
                            {dev().clientId
                              ? `${t(store.locale(), "settings.remoteDeviceClientId")}: ${dev().clientId} · ${formatRelativeTime(dev().lastSeenAt, store.locale())}`
                              : formatRelativeTime(dev().lastSeenAt, store.locale())}
                          </Text>
                          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end" }}>
                            <View
                              role="button"
                              testID={`remote-device-revoke-${dev().id}`}
                              onPress={() => void store.revokeRemoteDevice(dev().id)}
                              hoverStyle={{ backgroundColor: props.palette().redTint }}
                              style={{
                                ...HOVER_TRANSITION,
                                paddingHorizontal: 8,
                                paddingVertical: 4,
                                borderRadius: props.palette().radius.sm,
                                borderWidth: 1,
                                borderColor: props.palette().red,
                                cursor: "pointer",
                              }}
                            >
                              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().redText }}>
                                {t(store.locale(), "settings.remoteDeviceRevoke")}
                              </Text>
                            </View>
                          </View>
                        </View>
                      )}
                    />
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </View>

      {/* =================================================================
          SECTION 4: 跨机对等主机 (REMOTE Peers)
          ================================================================= */}
      <View testID="remote-card-peers" style={cardStyle()}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "700", color: props.palette().textPrimary }}>
            {t(store.locale(), "settings.remoteSectionPeers")}
          </Text>
          <View
            role="button"
            testID="remote-peer-add-toggle-btn"
            onPress={() => {
              peerAddError.set(null);
              addPeerOpen.set(!addPeerOpen());
            }}
            hoverStyle={{ backgroundColor: props.palette().bgHover }}
            style={subtleBtnStyle()}
          >
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().accentText }}>
              {t(
                store.locale(),
                addPeerOpen() ? "settings.remotePeersCancelAdd" : "settings.remotePeersAddBtn",
              )}
            </Text>
          </View>
        </View>

        {/* Add Peer Inline Form */}
        <If when={addPeerOpen()}>
          <View
            testID="remote-peer-add-form"
            style={{
              padding: 10,
              gap: 8,
              borderRadius: props.palette().radius.sm,
              backgroundColor: props.palette().bgInput,
              borderWidth: 1,
              borderColor: props.palette().lineDefault,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textSecondary }}>
                {t(store.locale(), "settings.remotePeerMode")}
              </Text>
              <SegmentedControl
                testID="remote-peer-mode-seg"
                value={() => peerMode()}
                onChange={(m) => peerMode.set(m)}
                palette={props.palette}
                options={() => [
                  { id: "auto" as const, label: t(store.locale(), "settings.remotePeerModeAuto"), testID: "remote-peer-mode-auto" },
                  { id: "lan" as const, label: t(store.locale(), "settings.remotePeerModeLan"), testID: "remote-peer-mode-lan" },
                  { id: "relay" as const, label: t(store.locale(), "settings.remotePeerModeRelay"), testID: "remote-peer-mode-relay" },
                ]}
              />
            </View>

            <Input
              testID="remote-peer-hostname-input"
              value={peerHostName()}
              onChange={(e) => peerHostName.set(e.value)}
              placeholder={t(store.locale(), "settings.remotePeerHostNamePlaceholder")}
              style={inputStyle()}
            />

            <If when={peerMode() !== "relay"}>
              <Input
                testID="remote-peer-lan-url-input"
                value={peerLanUrl()}
                onChange={(e) => peerLanUrl.set(e.value)}
                placeholder={t(store.locale(), "settings.remotePeerLanUrlPlaceholder")}
                style={inputStyle()}
              />
            </If>

            <If when={peerMode() !== "lan"}>
              <View style={{ gap: 6 }}>
                <Input
                  testID="remote-peer-relay-url-input"
                  value={peerRelayUrl()}
                  onChange={(e) => peerRelayUrl.set(e.value)}
                  placeholder={t(store.locale(), "settings.remotePeerRelayUrlPlaceholder")}
                  style={inputStyle()}
                />
                <Input
                  testID="remote-peer-hostid-input"
                  value={peerHostId()}
                  onChange={(e) => peerHostId.set(e.value)}
                  placeholder={t(store.locale(), "settings.remotePeerHostIdPlaceholder")}
                  style={inputStyle()}
                />
              </View>
            </If>

            <Input
              testID="remote-peer-code-input"
              value={peerPairingCode()}
              onChange={(e) => peerPairingCode.set(e.value)}
              placeholder={t(store.locale(), "settings.remotePeerPairingCodePlaceholder")}
              style={inputStyle()}
            />

            <Input
              testID="remote-peer-token-input"
              value={peerDeviceToken()}
              onChange={(e) => peerDeviceToken.set(e.value)}
              placeholder={t(store.locale(), "settings.remotePeerDeviceTokenPlaceholder")}
              style={inputStyle()}
            />

            <If when={Boolean(peerAddError())}>
              <Text
                testID="remote-peer-add-error"
                style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().redText }}
              >
                {peerAddError()}
              </Text>
            </If>

            <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
              <View
                role="button"
                testID="remote-peer-submit-btn"
                onPress={() => void handleAddPeer()}
                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                style={primaryBtnStyle()}
              >
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().structuralActionFg }}>
                  {t(store.locale(), peerAddBusy() ? "settings.remotePeerAdding" : "settings.remotePeerSubmitAdd")}
                </Text>
              </View>
            </View>
          </View>
        </If>

        {/* Peers List */}
        <If when={store.remotePeers().length === 0}>
          <Text
            testID="remote-peers-empty"
            style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textMuted }}
          >
            {t(store.locale(), "settings.remotePeersEmpty")}
          </Text>
        </If>

        <If when={store.remotePeers().length > 0}>
          <View testID="remote-peers-list" style={{ gap: 8 }}>
            <Each of={store.remotePeers()} key={(p: RemotePeerDTO) => p.id}>
              {(peerAccessor) => {
                const peer = () => peerAccessor();
                const isCardExpanded = () => isPeerCardExpanded(peer().id);
                const isSnapshotExpanded = () => expandedPeerId() === peer().id;
                const snapshot = () => store.remotePeerSnapshots()[peer().id] ?? null;
                const sendFeedback = () => peerSendStatus()[peer().id] ?? null;
                const meta = () => peerStatusMeta(peer().status, props.palette());
                return (
                  <View
                    testID={`remote-peer-row-${peer().id}`}
                    style={settingsCollapsibleCardStyle(props.palette())}
                  >
                    {/* Compact Plugin-style single-row collapsible header */}
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        flexWrap: "wrap",
                        rowGap: 6,
                        columnGap: 8,
                      }}
                    >
                      <View
                        role="button"
                        testID={`remote-peer-header-${peer().id}`}
                        accessibilityState={{ expanded: isCardExpanded() }}
                        onPress={() => togglePeerCardExpanded(peer().id)}
                        hoverStyle={{ opacity: 0.88 }}
                        style={{
                          ...HOVER_TRANSITION,
                          flexGrow: 1,
                          flexShrink: 1,
                          minWidth: 140,
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 8,
                          cursor: "pointer",
                        }}
                      >
                        <View style={settingsCollapsibleIconBoxStyle(props.palette())}>
                          <SolarIcon name="globe" size={15} color={props.palette().textPrimary} />
                        </View>
                        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                          <View
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: 4,
                              backgroundColor: meta().dotColor,
                              flexShrink: 0,
                            }}
                          />
                          <Text
                            testID={`remote-peer-display-name-${peer().id}`}
                            style={{
                              fontFamily: FONT_SANS,
                              fontSize: fs(12.5),
                              fontWeight: "700",
                              color: props.palette().textPrimary,
                              numberOfLines: 1,
                            }}
                          >
                            {peer().customName?.trim() || peer().hostName}
                          </Text>
                          <If
                            when={Boolean(
                              peer().customName?.trim() &&
                                peer().customName!.trim() !== peer().hostName,
                            )}
                          >
                            <Text
                              testID={`remote-peer-real-hostname-${peer().id}`}
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(10.5),
                                color: props.palette().textFaint,
                              }}
                            >
                              {`(${peer().hostName})`}
                            </Text>
                          </If>
                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: meta().textColor }}>
                            {t(store.locale(), meta().labelKey)}
                          </Text>
                          <View style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}>
                            <Text style={statusBadgeTextStyle(props.palette(), "neutral", { mono: true, compact: true })}>
                              {(peer().activeTransport ?? peer().connectionMode).toUpperCase()}
                            </Text>
                          </View>
                        </View>
                      </View>

                      <SettingsExpandChevron
                        testID={`remote-peer-expand-${peer().id}`}
                        expanded={isCardExpanded}
                        onPress={() => togglePeerCardExpanded(peer().id)}
                        palette={props.palette}
                      />
                    </View>

                    <LazyCollapsible
                      open={isCardExpanded}
                      reveal={() => !isAppMotionReduced()}
                      testID={`remote-peer-reveal-${peer().id}`}
                      content={() => (
                        <View
                          testID={`remote-peer-body-${peer().id}`}
                          style={settingsCollapsibleBodyStyle(props.palette())}
                        >
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              flexWrap: "wrap",
                              gap: 8,
                            }}
                          >
                            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().textMuted }}>
                              {t(store.locale(), "settings.remotePeerSummary", {
                                projects: peer().projectCount,
                                workers: peer().activeWorkerCount,
                              })}
                            </Text>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                              <View
                                role="button"
                                testID={`remote-peer-rename-btn-${peer().id}`}
                                onPress={() =>
                                  renamingPeerId() === peer().id
                                    ? cancelRenamePeer()
                                    : startRenamePeer(peer())
                                }
                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                style={subtleBtnStyle()}
                              >
                                <SolarIcon name="edit" size={11} color={props.palette().textSecondary} />
                                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textSecondary }}>
                                  {t(store.locale(), "settings.remotePeerRenameBtn")}
                                </Text>
                              </View>
                              <View
                                role="button"
                                testID={`remote-peer-snapshot-btn-${peer().id}`}
                                onPress={() => void handleInspectPeer(peer().id)}
                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                style={subtleBtnStyle()}
                              >
                                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textSecondary }}>
                                  {t(store.locale(), "settings.remotePeerSnapshotBtn")}
                                </Text>
                              </View>
                              <View
                                role="button"
                                testID={`remote-peer-remove-btn-${peer().id}`}
                                onPress={() => void store.removeRemotePeer(peer().id)}
                                hoverStyle={{ backgroundColor: props.palette().redTint }}
                                style={{
                                  ...HOVER_TRANSITION,
                                  paddingHorizontal: 8,
                                  paddingVertical: 5,
                                  borderRadius: props.palette().radius.sm,
                                  borderWidth: 1,
                                  borderColor: props.palette().red,
                                  cursor: "pointer",
                                }}
                              >
                                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().redText }}>
                                  {t(store.locale(), "settings.remotePeerRemoveBtn")}
                                </Text>
                              </View>
                            </View>
                          </View>

                          <If when={renamingPeerId() === peer().id}>
                            <View
                              testID={`remote-peer-rename-bar-${peer().id}`}
                              style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
                            >
                              <View style={{ flex: 1, minWidth: 0 }}>
                                <Input
                                  testID={`remote-peer-rename-input-${peer().id}`}
                                  value={renamePeerDraft()}
                                  onChange={(e) => renamePeerDraft.set(e.value)}
                                  onSubmit={() => void saveRenamePeer(peer().id)}
                                  placeholder={t(store.locale(), "settings.remotePeerRenamePlaceholder")}
                                  style={inputStyle()}
                                />
                              </View>
                              <View
                                role="button"
                                testID={`remote-peer-rename-save-${peer().id}`}
                                onPress={() => void saveRenamePeer(peer().id)}
                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                style={primaryBtnStyle()}
                              >
                                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: props.palette().structuralActionFg }}>
                                  {t(store.locale(), "settings.remotePeerRenameSave")}
                                </Text>
                              </View>
                              <View
                                role="button"
                                testID={`remote-peer-rename-cancel-${peer().id}`}
                                onPress={() => cancelRenamePeer()}
                                hoverStyle={{ backgroundColor: props.palette().bgHover }}
                                style={subtleBtnStyle()}
                              >
                                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textSecondary }}>
                                  {t(store.locale(), "settings.remotePeerRenameCancel")}
                                </Text>
                              </View>
                            </View>
                          </If>

                          <If when={Boolean(peer().lastError)}>
                            <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().redText }}>
                              {peer().lastError}
                            </Text>
                          </If>

                          {/* Remote Snapshot Summary Drawer */}
                          <If when={isSnapshotExpanded()}>
                            <View
                              testID={`remote-peer-snapshot-panel-${peer().id}`}
                              style={{
                                padding: 8,
                                gap: 6,
                                borderRadius: props.palette().radius.sm,
                                backgroundColor: props.palette().bgHeader,
                                borderWidth: 1,
                                borderColor: props.palette().lineSubtle,
                              }}
                            >
                              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().textMuted }}>
                                  {peer().hostId}
                                </Text>
                                <View
                                  role="button"
                                  onPress={() => void handleInspectPeer(peer().id, true)}
                                  style={{ cursor: "pointer" }}
                                >
                                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().accentText }}>
                                    {t(store.locale(), "settings.remotePeerSnapshotRefresh")}
                                  </Text>
                                </View>
                              </View>

                              <If when={snapshotLoadingPeerId() === peer().id}>
                                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textMuted }}>
                                  …
                                </Text>
                              </If>

                              <If when={Boolean(snapshot()) && snapshot()!.projects.length === 0}>
                                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
                                  {t(store.locale(), "settings.remotePeerSnapshotEmpty")}
                                </Text>
                              </If>

                              <If when={Boolean(snapshot()) && snapshot()!.projects.length > 0}>
                                <View style={{ gap: 4 }}>
                                  <Each of={snapshot()?.projects ?? []} key={(proj) => proj.id}>
                                    {(projAccessor) => (
                                      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                                        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textPrimary }}>
                                          {projAccessor().name}
                                        </Text>
                                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().textMuted }}>
                                          {`${projAccessor().activeWorkers}/${projAccessor().totalWorkers}`}
                                        </Text>
                                      </View>
                                    )}
                                  </Each>
                                </View>
                              </If>
                            </View>
                          </If>

                          {/* Cross-Machine Message / Command Bar */}
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                            <View style={{ flex: 1, minWidth: 0 }}>
                              <Input
                                testID={`remote-peer-msg-input-${peer().id}`}
                                value={peerMsgDrafts()[peer().id] ?? ""}
                                onChange={(e) =>
                                  peerMsgDrafts.update((m) => ({ ...m, [peer().id]: e.value }))
                                }
                                onSubmit={() => void handleSendToPeer(peer().id)}
                                placeholder={t(store.locale(), "settings.remotePeerMsgPlaceholder")}
                                style={inputStyle()}
                              />
                            </View>
                            <View
                              role="button"
                              testID={`remote-peer-send-btn-${peer().id}`}
                              onPress={() => void handleSendToPeer(peer().id)}
                              hoverStyle={{ backgroundColor: props.palette().bgHover }}
                              style={primaryBtnStyle()}
                            >
                              <SolarIcon name="send" size={11} color={props.palette().structuralActionFg} />
                              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "600", color: props.palette().structuralActionFg }}>
                                {t(store.locale(), "settings.remotePeerSendBtn")}
                              </Text>
                            </View>
                          </View>

                          <If when={Boolean(sendFeedback())}>
                            <Text
                              testID={`remote-peer-send-status-${peer().id}`}
                              style={{
                                fontFamily: FONT_MONO,
                                fontSize: fs(10.5),
                                color: sendFeedback()!.ok ? props.palette().greenText : props.palette().redText,
                              }}
                            >
                              {sendFeedback()!.text}
                            </Text>
                          </If>
                        </View>
                      )}
                    />
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </View>
    </View>
  );
}
