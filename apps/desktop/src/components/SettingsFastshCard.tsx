import { cleanup, effect, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { statusBadgeBoxStyle, statusBadgeTextStyle, type StatusBadgeTone } from "./Badge";
import { structuralActionButtonStyle } from "./Button";
import { LazyCollapsible } from "./MeasuredReveal";
import type { AnnaStore } from "../client/annaClient";
import {
  FASTSH_PRESETS,
  formatFastshUpdateLabel,
  isFastshVersionNewer,
  type FastshBinarySource,
  type FastshBuiltinPresetId,
} from "../client/types";
import { t, type Locale, type NoParamTranslationKey } from "../i18n";
import { HOVER_TRANSITION, isAppMotionReduced } from "../theme/motion";
import { FONT_MONO, FONT_SANS, fs, hexToRgba, type NordPalette } from "../theme/nord";
import { SolarIcon } from "./Icons";
import { openExternalWebUrl } from "./MarkdownMessage";
import {
  SettingsExpandChevron,
  settingsCollapsibleBodyStyle,
  settingsCollapsibleCardStyle,
  settingsCollapsibleIconBoxStyle,
} from "./SettingsCollapsibleCard";
import { SegmentedControl } from "./SlidingTabs";

const FASTSH_REPO_URL = "https://github.com/QwinkleTee/fastsh";

export interface SettingsFastshCardProps {
  store: AnnaStore;
  palette: () => NordPalette;
}

const PRESET_ITEMS: readonly {
  id: FastshBuiltinPresetId;
  labelKey: NoParamTranslationKey;
  descKey: NoParamTranslationKey;
}[] = [
  {
    id: "standard",
    labelKey: "settings.fastshPresetStandard",
    descKey: "settings.fastshPresetStandardDesc",
  },
  {
    id: "large-output",
    labelKey: "settings.fastshPresetLarge",
    descKey: "settings.fastshPresetLargeDesc",
  },
  {
    id: "unlimited",
    labelKey: "settings.fastshPresetUnlimited",
    descKey: "settings.fastshPresetUnlimitedDesc",
  },
];

function sourceLabelKey(source: FastshBinarySource): NoParamTranslationKey {
  switch (source) {
    case "managed":
      return "settings.fastshSourceManaged";
    case "path":
      return "settings.fastshSourcePath";
    case "localappdata":
      return "settings.fastshSourceLocalAppData";
    case "custom":
      return "settings.fastshSourceCustom";
    default:
      return "settings.fastshSourceNone";
  }
}

function formatVersion(version: string | null): string {
  const clean = (version ?? "").trim().replace(/^v/i, "");
  return clean ? `v${clean}` : "—";
}

function parseExtraArgsInput(raw: string): string[] {
  return raw
    .trim()
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
}

const INSTALL_POLL_INTERVAL_MS = 1000;

export function resolveFastshPresetCardStyles(palette: NordPalette, active: boolean) {
  const activeBg = palette.mode === "dark" ? palette.accent : palette.structuralActionBg;
  const activeFg = palette.mode === "dark" ? palette.accentFg : palette.structuralActionFg;
  return {
    backgroundColor: active ? activeBg : palette.bgInput,
    borderColor: active ? activeBg : palette.lineDefault,
    titleColor: active ? activeFg : palette.textPrimary,
    descColor: active ? hexToRgba(activeFg, 0.86) : palette.textMuted,
  };
}

export function SettingsFastshCard(props: SettingsFastshCardProps) {
  const { store } = props;
  const loc = (): Locale => store.locale();
  const status = () => store.fastshStatus();
  const isSupported = () => status().supported;
  const isInstalled = () => status().installed;
  const canUninstall = () => status().source === "managed" || status().source === "custom";
  const isUpdating = () => store.fastshUpdating();
  const isInstalling = () => store.fastshInstalling() || (!isUpdating() && Boolean(status().installing));
  const isTransferBusy = () => isInstalling() || isUpdating() || Boolean(status().installing);
  const isCheckingUpdate = () => store.fastshCheckingUpdate();
  const hasUpdate = () =>
    isInstalled() &&
    (Boolean(status().updateAvailable) ||
      isFastshVersionNewer(status().version, status().latestVersion));
  const updateLabelText = () => {
    const raw = (status().updateLabel ?? "").trim();
    if (raw) return raw;
    return formatFastshUpdateLabel(status().version, status().latestVersion) ?? "";
  };

  // Local UI state (collapsed by default, matching Settings -> Plugins single-row standard)
  const expanded = signal(false);
  const toggleExpanded = () => expanded.update((v) => !v);
  const advancedOpen = signal(false);
  const doctorExpanded = signal(true);
  const uninstalling = signal(false);
  const installNotice = signal<string | null>(null);
  const checkNotice = signal<{ text: string; tone: "ok" | "error" } | null>(null);
  const savedNotice = signal(false);
  const actionBusy = () => isTransferBusy() || store.fastshLoading() || uninstalling();

  // Advanced form drafts (null = mirror store status)
  const maxOutputDraft = signal<string | null>(null);
  const noBuiltinDraft = signal<string | null>(null);
  const fallbackEncodingDraft = signal<string | null>(null);
  const extraArgsDraft = signal<string | null>(null);

  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  let savedTimer: ReturnType<typeof setTimeout> | null = null;
  let installPollTimer: ReturnType<typeof setInterval> | null = null;

  const stopInstallPoll = () => {
    if (installPollTimer !== null) {
      clearInterval(installPollTimer);
      installPollTimer = null;
    }
  };

  const clearDrafts = () => {
    maxOutputDraft.set(null);
    noBuiltinDraft.set(null);
    fallbackEncodingDraft.set(null);
    extraArgsDraft.set(null);
  };

  const flashSaved = () => {
    savedNotice.set(true);
    if (savedTimer !== null) clearTimeout(savedTimer);
    savedTimer = setTimeout(() => {
      savedNotice.set(false);
      savedTimer = null;
    }, 1500);
  };

  // Refresh status on mount
  effect(() => {
    void store.getFastshStatus();
  });

  // Lightly poll `fastsh.getStatus` while installing/updating so live progress stays fresh
  effect(() => {
    const active = isSupported() && isTransferBusy();
    stopInstallPoll();
    if (!active) return;
    installPollTimer = setInterval(() => {
      void store.getFastshStatus({ silent: true, force: true });
    }, INSTALL_POLL_INTERVAL_MS);
  });

  cleanup(() => {
    stopInstallPoll();
    if (noticeTimer !== null) clearTimeout(noticeTimer);
    if (savedTimer !== null) clearTimeout(savedTimer);
  });

  const cardStyle = () => settingsCollapsibleCardStyle(props.palette());

  const subtleBtnStyle = (disabled = false) => ({
    ...HOVER_TRANSITION,
    flexDirection: "row" as const,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: props.palette().radius.pill,
    borderWidth: 1,
    borderColor: props.palette().lineDefault,
    backgroundColor: props.palette().bgFloatingPane,
    opacity: disabled ? 0.45 : 1,
    cursor: disabled ? ("default" as const) : ("pointer" as const),
  });

  const primaryBtnStyle = (disabled = false) => ({
    ...HOVER_TRANSITION,
    ...structuralActionButtonStyle(props.palette(), { compact: true, disabled }),
    paddingHorizontal: 11,
    paddingVertical: 5,
  });

  const inputBoxStyle = () => ({
    backgroundColor: props.palette().bgInput,
    borderWidth: 1,
    borderColor: props.palette().lineDefault,
    borderRadius: props.palette().radius.sm,
    paddingHorizontal: 8,
    paddingVertical: 4,
  });

  const inputTextStyle = () => ({
    fontFamily: FONT_MONO,
    fontSize: fs(11.5),
    color: props.palette().textPrimary,
    placeholderColor: props.palette().textFaint,
    minHeight: 18,
    borderWidth: 0,
    paddingHorizontal: 0,
    paddingVertical: 0,
  });

  /** Global [ 关闭 | 开启 ] SegmentedControl for boolean runtime switches (dimmed + inert when unavailable). */
  const onOffSegment = (opts: {
    testID: string;
    value: () => boolean;
    onSet: (next: boolean) => void;
    disabled: () => boolean;
  }) => (
    <View
      style={{
        opacity: opts.disabled() ? 0.45 : 1,
        pointerEvents: opts.disabled() ? "none" : "auto",
        flexShrink: 0,
      }}
    >
      <SegmentedControl<"off" | "on">
        testID={opts.testID}
        mono
        value={() => (opts.value() ? "on" : "off")}
        onChange={(v) => opts.onSet(v === "on")}
        palette={props.palette}
        options={() => [
          { id: "off" as const, label: t(loc(), "settings.fastshToggleOff"), testID: `${opts.testID}-off` },
          { id: "on" as const, label: t(loc(), "settings.fastshToggleOn"), testID: `${opts.testID}-on` },
        ]}
      />
    </View>
  );

  const showTransientNotice = (msg: string, durationMs = 3500) => {
    installNotice.set(msg);
    if (noticeTimer !== null) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      installNotice.set(null);
      noticeTimer = null;
    }, durationMs);
  };

  // ---- Handlers ----
  const handleSetEnabled = async (next: boolean) => {
    if (!isSupported() || !isInstalled() || actionBusy()) return;
    if (next === status().enabled) return;
    try {
      await store.setFastshConfig({ enabled: next });
    } catch {
      // store.fastshError captures message
    }
  };

  const handleCheckUpdate = async () => {
    if (!isSupported() || actionBusy() || isCheckingUpdate()) return;
    checkNotice.set(null);
    try {
      const next = await store.getFastshStatus({ force: true, forceRefresh: true });
      if (next.checkError) {
        checkNotice.set({
          text: t(loc(), "settings.fastshCheckErrorNotice", { error: next.checkError }),
          tone: "error",
        });
      } else if (
        next.installed &&
        !(next.updateAvailable || isFastshVersionNewer(next.version, next.latestVersion))
      ) {
        checkNotice.set({
          text: t(loc(), "settings.fastshUpToDateNotice", {
            version: formatVersion(next.version),
          }),
          tone: "ok",
        });
      }
    } catch {
      // store.fastshError captures message
    }
  };

  const handleInstall = async () => {
    if (!isSupported() || isInstalled() || actionBusy()) return;
    checkNotice.set(null);
    try {
      const res = await store.installFastsh({ autoEnable: true });
      const ver = formatVersion(res.version ?? res.status?.version ?? null);
      showTransientNotice(t(loc(), "settings.fastshInstallSuccess", { version: ver }));
    } catch {
      // store.fastshError captures message
    }
  };

  const handleUpdate = async () => {
    if (!isSupported() || actionBusy()) return;
    checkNotice.set(null);
    try {
      const res = await store.updateFastsh();
      const ver = formatVersion(res.version ?? res.status?.version ?? null);
      showTransientNotice(t(loc(), "settings.fastshUpdateSuccess", { version: ver }));
    } catch {
      // store.fastshError captures message
    }
  };

  const handleUninstall = async () => {
    if (!isSupported() || !canUninstall() || actionBusy()) return;
    checkNotice.set(null);
    uninstalling.set(true);
    try {
      await store.uninstallFastsh();
      showTransientNotice(t(loc(), "settings.fastshUninstallSuccess"));
    } catch {
      // store.fastshError captures message
    } finally {
      uninstalling.set(false);
    }
  };

  const handleDoctor = async () => {
    if (!isSupported() || !isInstalled() || store.fastshDoctorLoading()) return;
    doctorExpanded.set(true);
    try {
      await store.runFastshDoctor();
    } catch {
      // captured in fastshDoctorResult / fastshError
    }
  };

  const handleSelectPreset = async (presetId: FastshBuiltinPresetId) => {
    if (!isSupported() || store.fastshLoading()) return;
    // Reference FASTSH_PRESETS to guarantee consistency with shared preset definitions
    const presetSpec = FASTSH_PRESETS[presetId];
    if (!presetSpec) return;
    try {
      await store.setFastshConfig({ preset: presetId });
      clearDrafts();
      flashSaved();
    } catch {
      // store.fastshError captures message
    }
  };

  const handleSetFence = async (next: boolean) => {
    if (!isSupported() || store.fastshLoading()) return;
    if (next === status().fenceToWorktree) return;
    try {
      await store.setFastshConfig({ fenceToWorktree: next });
      flashSaved();
    } catch {
      // store.fastshError captures message
    }
  };

  const handleSetDisableCache = async (next: boolean) => {
    if (!isSupported() || store.fastshLoading()) return;
    if (next === status().disableCache) return;
    try {
      await store.setFastshConfig({ disableCache: next });
      flashSaved();
    } catch {
      // store.fastshError captures message
    }
  };

  const handleApplyAdvanced = async () => {
    if (!isSupported() || store.fastshLoading()) return;
    const rawMax = maxOutputDraft() ?? String(status().maxOutputBytes);
    const parsedMax = Number.parseInt(rawMax.trim(), 10);
    const nextMax = Number.isFinite(parsedMax) && parsedMax >= 0 ? parsedMax : status().maxOutputBytes;
    const nextNoBuiltin = (noBuiltinDraft() ?? status().noBuiltin).trim();
    const nextFallback = (fallbackEncodingDraft() ?? status().fallbackEncoding).trim();
    const nextExtraArgs =
      extraArgsDraft() !== null
        ? parseExtraArgsInput(extraArgsDraft()!)
        : status().extraArgs;

    try {
      await store.setFastshConfig({
        maxOutputBytes: nextMax,
        noBuiltin: nextNoBuiltin,
        fallbackEncoding: nextFallback,
        extraArgs: nextExtraArgs,
      });
      clearDrafts();
      flashSaved();
    } catch {
      // store.fastshError captures message
    }
  };

  const handleResetDefaults = async () => {
    if (!isSupported() || store.fastshLoading()) return;
    try {
      await store.setFastshConfig({ resetDefaults: true });
      clearDrafts();
      flashSaved();
    } catch {
      // store.fastshError captures message
    }
  };

  const handleReloadIdle = async () => {
    if (!isSupported() || store.fastshReloading()) return;
    try {
      await store.reloadFastshIdleWorkers();
    } catch {
      // store.fastshError captures message
    }
  };

  const statusBadge = (): { label: string; tone: StatusBadgeTone } => {
    if (!isSupported()) {
      return {
        label: t(loc(), "settings.fastshStatusUnsupported"),
        tone: "neutral",
      };
    }
    if (isUpdating()) {
      return {
        label: t(loc(), "settings.fastshStatusUpdating"),
        tone: "accent",
      };
    }
    if (isInstalling()) {
      return {
        label: t(loc(), "settings.fastshStatusInstalling"),
        tone: "accent",
      };
    }
    if (isInstalled()) {
      return {
        label: t(loc(), "settings.fastshStatusInstalled"),
        tone: "success",
      };
    }
    return {
      label: t(loc(), "settings.fastshStatusNotInstalled"),
      tone: "warn",
    };
  };

  const installProgressView = () => {
    const prog = status().installProgress ?? null;
    const defaultMsg = isUpdating()
      ? t(loc(), "settings.fastshUpdatingDefaultMsg")
      : t(loc(), "settings.fastshInstallingDefaultMsg");
    const message = (prog?.message ?? "").trim() || defaultMsg;
    const downloaded =
      typeof prog?.downloadedBytes === "number" && Number.isFinite(prog.downloadedBytes) && prog.downloadedBytes >= 0
        ? prog.downloadedBytes
        : null;
    const total =
      typeof prog?.totalBytes === "number" && Number.isFinite(prog.totalBytes) && prog.totalBytes > 0
        ? prog.totalBytes
        : null;
    let percent: number | null = null;
    if (typeof prog?.percent === "number" && Number.isFinite(prog.percent)) {
      percent = Math.max(0, Math.min(100, Math.round(prog.percent)));
    } else if (downloaded !== null && total !== null) {
      percent = Math.max(0, Math.min(100, Math.round((downloaded / total) * 100)));
    }
    let detail = "";
    if (downloaded !== null && total !== null) {
      detail = `${formatByteSize(downloaded)} / ${formatByteSize(total)}${percent !== null ? ` (${percent}%)` : ""}`;
    } else if (downloaded !== null) {
      detail = formatByteSize(downloaded);
    } else if (percent !== null) {
      detail = `${percent}%`;
    }
    return { message, detail, percent };
  };

  return (
    <View testID="settings-fastsh-card" style={cardStyle()}>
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
          testID="fastsh-card-header"
          accessibilityState={{ expanded: expanded() }}
          onPress={toggleExpanded}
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
            <SolarIcon name="bolt" size={15} color={props.palette().textPrimary} />
          </View>
          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <Text
              testID="fastsh-card-title"
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(12.5),
                fontWeight: "700",
                color: props.palette().textPrimary,
                numberOfLines: 1,
              }}
            >
              {t(loc(), "settings.fastshTitle")}
            </Text>
            <If when={isInstalled() && Boolean(status().version)}>
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().textFaint, flexShrink: 0 }}>
                {formatVersion(status().version)}
              </Text>
            </If>
            <View
              testID="fastsh-status-badge"
              style={statusBadgeBoxStyle(props.palette(), statusBadge().tone, { compact: true })}
            >
              <Text style={statusBadgeTextStyle(props.palette(), statusBadge().tone, { compact: true })}>
                {statusBadge().label}
              </Text>
            </View>
            <If when={!isTransferBusy() && hasUpdate()}>
              <View
                testID="fastsh-header-update-badge"
                style={statusBadgeBoxStyle(props.palette(), "accent", { compact: true })}
              >
                <Text style={statusBadgeTextStyle(props.palette(), "accent", { compact: true })}>
                  {updateLabelText() || t(loc(), "settings.fastshUpdateBannerTitle")}
                </Text>
              </View>
            </If>
          </View>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0, flexWrap: "wrap" }}>
          {onOffSegment({
            testID: "fastsh-enable-toggle",
            value: () => status().enabled,
            onSet: (next) => void handleSetEnabled(next),
            disabled: () => !isSupported() || !isInstalled() || actionBusy(),
          })}

          <SettingsExpandChevron
            testID="fastsh-card-expand"
            expanded={expanded}
            onPress={toggleExpanded}
            palette={props.palette}
          />
        </View>
      </View>

      {/* Smoothly revealed configuration body */}
      <LazyCollapsible
        open={expanded}
        reveal={() => !isAppMotionReduced()}
        testID="fastsh-card-reveal"
        content={() => (
          <View testID="fastsh-card-body" style={settingsCollapsibleBodyStyle(props.palette())}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  color: props.palette().textSecondary,
                  flex: 1,
                  minWidth: 160,
                }}
              >
                {t(loc(), "settings.fastshSub")}
              </Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                <View
                  role="button"
                  testID="fastsh-repo-link-btn"
                  accessibilityLabel={FASTSH_REPO_URL}
                  onPress={() => void openExternalWebUrl(FASTSH_REPO_URL)}
                  hoverStyle={{ backgroundColor: props.palette().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 7,
                    paddingVertical: 4,
                    borderRadius: props.palette().radius.sm,
                    borderWidth: 1,
                    borderColor: props.palette().lineSubtle,
                    backgroundColor: props.palette().bgHeader,
                    cursor: "pointer",
                  }}
                >
                  <SolarIcon name="external-link" size={11} color={props.palette().textSecondary} />
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(10.5),
                      color: props.palette().textSecondary,
                    }}
                  >
                    {t(loc(), "settings.toolsRepoLink")}
                  </Text>
                </View>
                <View
                  role="button"
                  testID="fastsh-refresh-btn"
                  accessibilityLabel={t(loc(), "settings.fastshRefresh")}
                  accessibilityState={{ disabled: !isSupported() || actionBusy() || isCheckingUpdate() }}
                  onPress={() => void handleCheckUpdate()}
                  hoverStyle={
                    isSupported() && !actionBusy() && !isCheckingUpdate()
                      ? { backgroundColor: props.palette().bgHover }
                      : undefined
                  }
                  style={{
                    ...HOVER_TRANSITION,
                    padding: 5,
                    borderRadius: props.palette().radius.sm,
                    borderWidth: 1,
                    borderColor: props.palette().lineSubtle,
                    backgroundColor: props.palette().bgHeader,
                    opacity: !isSupported() || actionBusy() || isCheckingUpdate() ? 0.45 : 1,
                    cursor: !isSupported() || actionBusy() || isCheckingUpdate() ? "default" : "pointer",
                  }}
                >
                  <SolarIcon name="refresh" size={12} color={props.palette().textSecondary} />
                </View>
              </View>
            </View>

      {/* Non-Windows Graceful Notice */}
      <If when={!isSupported()}>
        <View
          testID="fastsh-windows-only-banner"
          style={{
            flexDirection: "row",
            alignItems: "flex-start",
            gap: 8,
            paddingHorizontal: 10,
            paddingVertical: 8,
            borderRadius: props.palette().radius.sm,
            borderWidth: 1,
            borderColor: props.palette().lineSubtle,
            backgroundColor: props.palette().bgInput,
          }}
        >
          <SolarIcon name="danger-triangle" size={13} color={props.palette().amberText} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11.5),
                fontWeight: "600",
                color: props.palette().textPrimary,
              }}
            >
              {t(loc(), "settings.fastshWindowsOnlyTitle")}
            </Text>
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11),
                color: props.palette().textMuted,
              }}
            >
              {t(loc(), "settings.fastshWindowsOnlyDesc")}
            </Text>
          </View>
        </View>
      </If>

      {/* Windows Operational Body */}
      <If when={isSupported()}>
        <View style={{ gap: 10 }}>
          {/* Live Runtime Status Banner: Installing/Updating Progress OR Active Auto-Mount State */}
          <If when={isTransferBusy()}>
            <View
              testID="fastsh-installing-banner"
              style={{
                backgroundColor: props.palette().accentTint,
                borderWidth: 1,
                borderColor: "transparent",
                borderRadius: props.palette().radius.sm,
                paddingHorizontal: 10,
                paddingVertical: 8,
                gap: 6,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 160 }}>
                  <View
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: 4,
                      backgroundColor: props.palette().accent,
                      flexShrink: 0,
                    }}
                  />
                  <Text
                    testID="fastsh-installing-message"
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11.5),
                      fontWeight: "600",
                      color: props.palette().textPrimary,
                      flex: 1,
                    }}
                  >
                    {installProgressView().message}
                  </Text>
                </View>
                <If when={Boolean(installProgressView().detail)}>
                  <Text
                    testID="fastsh-installing-detail"
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(10.5),
                      fontWeight: "600",
                      color: props.palette().accent,
                      flexShrink: 0,
                    }}
                  >
                    {installProgressView().detail}
                  </Text>
                </If>
              </View>

              <If when={installProgressView().percent !== null}>
                <View
                  testID="fastsh-install-progress-bar"
                  style={{
                    height: 4,
                    borderRadius: 2,
                    backgroundColor: props.palette().bgInput,
                    overflow: "hidden",
                  }}
                >
                  <View
                    style={{
                      height: 4,
                      width: `${installProgressView().percent ?? 0}%`,
                      backgroundColor: props.palette().accent,
                      borderRadius: 2,
                    }}
                  />
                </View>
              </If>
            </View>
          </If>

          <If when={!isTransferBusy() && isInstalled() && status().enabled}>
            <View
              testID="fastsh-active-status-banner"
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: 6,
                backgroundColor: props.palette().bgInput,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                borderRadius: props.palette().radius.sm,
                paddingHorizontal: 10,
                paddingVertical: 7,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 180 }}>
                <View
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: 4,
                    backgroundColor: props.palette().greenText,
                    flexShrink: 0,
                  }}
                />
                <Text
                  testID="fastsh-active-banner-title"
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11.5),
                    fontWeight: "600",
                    color: props.palette().textPrimary,
                  }}
                >
                  {t(loc(), "settings.fastshActiveBannerTitle")}
                </Text>
              </View>
              <Text
                testID="fastsh-active-reload-state"
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(10.5),
                  fontWeight: "600",
                  color:
                    status().pendingRunningWorkers > 0
                      ? props.palette().amberText
                      : props.palette().greenText,
                  flexShrink: 0,
                }}
              >
                {status().pendingRunningWorkers > 0
                  ? t(loc(), "settings.fastshActiveStatePending", {
                      count: status().pendingRunningWorkers,
                    })
                  : t(loc(), "settings.fastshActiveStateEffective")}
              </Text>
            </View>
          </If>

          {/* Official Update Available Banner (C-059) */}
          <If when={!isTransferBusy() && hasUpdate()}>
            <View
              testID="fastsh-update-banner"
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: 8,
                backgroundColor: props.palette().accentTint,
                borderWidth: 1,
                borderColor: props.palette().lineDefault,
                borderRadius: props.palette().radius.sm,
                paddingHorizontal: 10,
                paddingVertical: 8,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1, minWidth: 170, flexWrap: "wrap" }}>
                <SolarIcon name="arrow-up" size={13} color={props.palette().accentText} />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11.5),
                    fontWeight: "600",
                    color: props.palette().textPrimary,
                  }}
                >
                  {t(loc(), "settings.fastshUpdateBannerTitle")}
                </Text>
                <If when={Boolean(updateLabelText())}>
                  <View
                    testID="fastsh-update-label"
                    style={statusBadgeBoxStyle(props.palette(), "accent", { compact: true })}
                  >
                    <Text style={statusBadgeTextStyle(props.palette(), "accent", { compact: true })}>
                      {updateLabelText()}
                    </Text>
                  </View>
                </If>
              </View>

              <View
                role="button"
                testID="fastsh-update-btn"
                accessibilityState={{ disabled: actionBusy() }}
                onPress={() => void handleUpdate()}
                hoverStyle={
                  actionBusy()
                    ? undefined
                    : { backgroundColor: props.palette().structuralActionHoverBg }
                }
                style={primaryBtnStyle(actionBusy())}
              >
                <SolarIcon name="arrow-up" size={12} color={props.palette().structuralActionFg} />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11.5),
                    fontWeight: "600",
                    color: props.palette().structuralActionFg,
                  }}
                >
                  {isUpdating()
                    ? t(loc(), "settings.fastshUpdating")
                    : t(loc(), "settings.fastshUpdateBtn")}
                </Text>
              </View>
            </View>
          </If>

          {/* Status Metadata Strip */}
          <View
            testID="fastsh-meta-strip"
            style={{
              backgroundColor: props.palette().bgInput,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
              borderRadius: props.palette().radius.sm,
              paddingHorizontal: 9,
              paddingVertical: 7,
              gap: 5,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().textMuted }}>
                  {t(loc(), "settings.fastshMetaVersion")}:
                </Text>
                <Text
                  testID="fastsh-meta-version"
                  style={{ fontFamily: FONT_MONO, fontSize: fs(11), fontWeight: "600", color: props.palette().textPrimary }}
                >
                  {formatVersion(status().version)}
                </Text>
              </View>

              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().textMuted }}>
                  {t(loc(), "settings.fastshMetaSource")}:
                </Text>
                <Text
                  testID="fastsh-meta-source"
                  style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: props.palette().textSecondary }}
                >
                  {t(loc(), sourceLabelKey(status().source))}
                </Text>
              </View>

              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().textMuted }}>
                  {t(loc(), "settings.fastshMetaHash")}:
                </Text>
                <Text
                  testID="fastsh-meta-hash"
                  style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().textMuted }}
                >
                  #{status().configHash}
                </Text>
              </View>
            </View>

            <If when={Boolean(status().binaryPath)}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().textMuted }}>
                  {t(loc(), "settings.fastshMetaPath")}:
                </Text>
                <Text
                  testID="fastsh-meta-path"
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(10.5),
                    color: props.palette().textSecondary,
                    flex: 1,
                    numberOfLines: 1,
                  }}
                >
                  {status().binaryPath ?? ""}
                </Text>
              </View>
            </If>
          </View>

          {/* One-Click Operations Row */}
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 7 }}>
            <If when={!isInstalled()}>
              <View
                role="button"
                testID="fastsh-install-btn"
                accessibilityState={{ disabled: actionBusy() }}
                onPress={() => void handleInstall()}
                hoverStyle={
                  actionBusy()
                    ? undefined
                    : { backgroundColor: props.palette().structuralActionHoverBg }
                }
                style={primaryBtnStyle(actionBusy())}
              >
                <SolarIcon name="bolt" size={12} color={props.palette().structuralActionFg} />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11.5),
                    fontWeight: "600",
                    color: props.palette().structuralActionFg,
                  }}
                >
                  {isInstalling()
                    ? t(loc(), "settings.fastshInstalling")
                    : t(loc(), "settings.fastshInstallBtn")}
                </Text>
              </View>
            </If>

            <If when={isInstalled()}>
              <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 7 }}>
                {/* Disabled greyed-out Installed indicator replacing One-Click Install */}
                <View
                  role="button"
                  testID="fastsh-installed-btn"
                  disabled
                  accessibilityLabel={t(loc(), "settings.fastshInstalledBtn")}
                  accessibilityState={{ disabled: true }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 5,
                    paddingHorizontal: 11,
                    paddingVertical: 5,
                    borderRadius: props.palette().radius.pill,
                    borderWidth: 1,
                    borderColor: props.palette().lineSubtle,
                    backgroundColor: props.palette().bgInput,
                    opacity: 0.65,
                    cursor: "default",
                  }}
                >
                  <SolarIcon name="check-circle" size={12} color={props.palette().textMuted} />
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11.5),
                      fontWeight: "600",
                      color: props.palette().textMuted,
                    }}
                  >
                    {t(loc(), "settings.fastshInstalledBtn")}
                  </Text>
                </View>

                <View
                  role="button"
                  testID="fastsh-check-update-btn"
                  accessibilityState={{ disabled: actionBusy() || isCheckingUpdate() }}
                  onPress={() => void handleCheckUpdate()}
                  hoverStyle={
                    actionBusy() || isCheckingUpdate()
                      ? undefined
                      : { backgroundColor: props.palette().bgHover }
                  }
                  style={subtleBtnStyle(actionBusy() || isCheckingUpdate())}
                >
                  <SolarIcon name="refresh" size={11} color={props.palette().textPrimary} />
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11.5),
                      color: props.palette().textPrimary,
                    }}
                  >
                    {isCheckingUpdate()
                      ? t(loc(), "settings.fastshCheckingUpdate")
                      : t(loc(), "settings.fastshCheckUpdateBtn")}
                  </Text>
                </View>

                <View
                  role="button"
                  testID="fastsh-doctor-btn"
                  accessibilityState={{ disabled: store.fastshDoctorLoading() || isTransferBusy() }}
                  onPress={() => void handleDoctor()}
                  hoverStyle={
                    store.fastshDoctorLoading() || isTransferBusy()
                      ? undefined
                      : { backgroundColor: props.palette().bgHover }
                  }
                  style={subtleBtnStyle(store.fastshDoctorLoading() || isTransferBusy())}
                >
                  <SolarIcon name="terminal" size={12} color={props.palette().textPrimary} />
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11.5),
                      color: props.palette().textPrimary,
                    }}
                  >
                    {store.fastshDoctorLoading()
                      ? t(loc(), "settings.fastshDoctorRunning")
                      : t(loc(), "settings.fastshDoctorBtn")}
                  </Text>
                </View>

                <If when={canUninstall()}>
                  <View
                    role="button"
                    testID="fastsh-uninstall-btn"
                    accessibilityState={{ disabled: actionBusy() }}
                    onPress={() => void handleUninstall()}
                    hoverStyle={actionBusy() ? undefined : { backgroundColor: props.palette().bgHover }}
                    style={subtleBtnStyle(actionBusy())}
                  >
                    <SolarIcon name="trash" size={11} color={props.palette().redText} />
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(11.5),
                        color: props.palette().redText,
                      }}
                    >
                      {uninstalling()
                        ? t(loc(), "settings.fastshUninstalling")
                        : t(loc(), "settings.fastshUninstallBtn")}
                    </Text>
                  </View>
                </If>

                <If when={!canUninstall()}>
                  <Text
                    testID="fastsh-uninstall-external-hint"
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(10.5),
                      color: props.palette().textMuted,
                    }}
                  >
                    {t(loc(), "settings.fastshUninstallExternalHint")}
                  </Text>
                </If>
              </View>
            </If>

            <If when={Boolean(installNotice())}>
              <Text
                testID="fastsh-install-notice"
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  color: props.palette().greenText,
                }}
              >
                {installNotice() ?? ""}
              </Text>
            </If>

            <If when={Boolean(checkNotice())}>
              <Text
                testID="fastsh-check-notice"
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  color:
                    checkNotice()?.tone === "error"
                      ? props.palette().amberText
                      : props.palette().greenText,
                }}
              >
                {checkNotice()?.text ?? ""}
              </Text>
            </If>

            <If when={!checkNotice() && Boolean(status().checkError)}>
              <Text
                testID="fastsh-check-error-notice"
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  color: props.palette().amberText,
                }}
              >
                {t(loc(), "settings.fastshCheckErrorNotice", { error: status().checkError ?? "" })}
              </Text>
            </If>

            <If when={Boolean(store.fastshError())}>
              <Text
                testID="fastsh-error-notice"
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  color: props.palette().redText,
                }}
              >
                {store.fastshError() ?? ""}
              </Text>
            </If>
          </View>

          {/* Compact Doctor Result Card */}
          <If when={Boolean(store.fastshDoctorResult())}>
            {() => {
              const doc = () => store.fastshDoctorResult()!;
              return (
                <View
                  testID="fastsh-doctor-result"
                  style={{
                    borderWidth: 1,
                    borderColor: doc().ok ? props.palette().lineDefault : props.palette().redText,
                    borderRadius: props.palette().radius.sm,
                    backgroundColor: props.palette().bgInput,
                    overflow: "hidden",
                  }}
                >
                  <View
                    role="button"
                    testID="fastsh-doctor-result-toggle"
                    onPress={() => doctorExpanded.update((v) => !v)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 9,
                      paddingVertical: 6,
                      cursor: "pointer",
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <SolarIcon
                        name={doc().ok ? "check-circle" : "danger-triangle"}
                        size={12}
                        color={doc().ok ? props.palette().greenText : props.palette().redText}
                      />
                      <Text
                        style={{
                          fontFamily: FONT_MONO,
                          fontSize: fs(11),
                          fontWeight: "600",
                          color: doc().ok ? props.palette().greenText : props.palette().redText,
                        }}
                      >
                        {doc().ok
                          ? t(loc(), "settings.fastshDoctorOk", { code: doc().exitCode })
                          : t(loc(), "settings.fastshDoctorFail", { code: doc().exitCode })}
                      </Text>
                    </View>
                  </View>

                  <LazyCollapsible
                    open={doctorExpanded}
                    reveal={() => !isAppMotionReduced()}
                    content={() => (
                      <View
                        style={{
                          borderTopWidth: 1,
                          borderTopColor: props.palette().lineSubtle,
                          paddingHorizontal: 9,
                          paddingVertical: 6,
                        }}
                      >
                        <Text
                          testID="fastsh-doctor-output"
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(10.5),
                            color: doc().ok ? props.palette().textSecondary : props.palette().redText,
                          }}
                        >
                          {doc().output || doc().error || "—"}
                        </Text>
                      </View>
                    )}
                  />
                </View>
              );
            }}
          </If>

          <View style={{ height: 1, backgroundColor: props.palette().lineSubtle }} />

          {/* Recommended Presets (3 built-in + automatic custom indicator) */}
          <View style={{ gap: 6 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11.5),
                    fontWeight: "600",
                    color: props.palette().textPrimary,
                  }}
                >
                  {t(loc(), "settings.fastshPresetsTitle")}
                </Text>
                <If when={status().preset === "custom"}>
                  <View
                    testID="fastsh-preset-custom-badge"
                    style={{
                      paddingHorizontal: 6,
                      paddingVertical: 1,
                      borderRadius: props.palette().radius.sm,
                      borderWidth: 1,
                      borderColor: "transparent",
                      backgroundColor: props.palette().accentTint,
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: fs(10),
                        fontWeight: "600",
                        color: props.palette().accent,
                      }}
                    >
                      {t(loc(), "settings.fastshPresetCustomBadge")}
                    </Text>
                  </View>
                </If>
              </View>

              <If when={savedNotice()}>
                <Text
                  testID="fastsh-saved-notice"
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(10.5),
                    color: props.palette().greenText,
                  }}
                >
                  {t(loc(), "settings.fastshSavedNotice")}
                </Text>
              </If>
            </View>

            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <Each of={PRESET_ITEMS} key={(item) => item.id}>
                {(item) => {
                  const active = () => status().preset === item().id;
                  const cardColors = () => resolveFastshPresetCardStyles(props.palette(), active());
                  return (
                    <View
                      role="button"
                      testID={`fastsh-preset-${item().id}`}
                      accessibilityState={{ selected: active() }}
                      onPress={() => void handleSelectPreset(item().id)}
                      hoverStyle={active() ? undefined : { backgroundColor: props.palette().bgHover }}
                      style={{
                        ...HOVER_TRANSITION,
                        flex: 1,
                        minWidth: 120,
                        paddingHorizontal: 9,
                        paddingVertical: 7,
                        borderRadius: props.palette().radius.sm,
                        borderWidth: 1,
                        borderColor: cardColors().borderColor,
                        backgroundColor: cardColors().backgroundColor,
                        gap: 2,
                        cursor: "pointer",
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(11.5),
                          fontWeight: active() ? "700" : "600",
                          color: cardColors().titleColor,
                        }}
                      >
                        {t(loc(), item().labelKey)}
                      </Text>
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(10.5),
                          color: cardColors().descColor,
                        }}
                      >
                        {t(loc(), item().descKey)}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>

          {/* Collapsible Advanced Runtime Options */}
          <View
            style={{
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
              borderRadius: props.palette().radius.sm,
              overflow: "hidden",
            }}
          >
            <View
              role="button"
              testID="fastsh-advanced-toggle"
              onPress={() => advancedOpen.update((v) => !v)}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingHorizontal: 9,
                paddingVertical: 7,
                backgroundColor: props.palette().bgHeader,
                cursor: "pointer",
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11.5),
                  fontWeight: "600",
                  color: props.palette().textSecondary,
                }}
              >
                {t(loc(), "settings.fastshAdvancedToggle")}
              </Text>
            </View>

            <LazyCollapsible
              open={advancedOpen}
              reveal={() => !isAppMotionReduced()}
              content={() => (
                <View
                  testID="fastsh-advanced-panel"
                  style={{
                    borderTopWidth: 1,
                    borderTopColor: props.palette().lineSubtle,
                    paddingHorizontal: 10,
                    paddingVertical: 9,
                    gap: 9,
                  }}
                >
                  {/* fenceToWorktree */}
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textPrimary }}>
                        {t(loc(), "settings.fastshFenceLabel")}
                      </Text>
                      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().textMuted }}>
                        {t(loc(), "settings.fastshFenceHint")}
                      </Text>
                    </View>
                    {onOffSegment({
                      testID: "fastsh-adv-fence-toggle",
                      value: () => status().fenceToWorktree,
                      onSet: (next) => void handleSetFence(next),
                      disabled: () => !isSupported() || store.fastshLoading(),
                    })}
                  </View>

                  {/* disableCache */}
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textPrimary }}>
                        {t(loc(), "settings.fastshDisableCacheLabel")}
                      </Text>
                      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().textMuted }}>
                        {t(loc(), "settings.fastshDisableCacheHint")}
                      </Text>
                    </View>
                    {onOffSegment({
                      testID: "fastsh-adv-disable-cache-toggle",
                      value: () => status().disableCache,
                      onSet: (next) => void handleSetDisableCache(next),
                      disabled: () => !isSupported() || store.fastshLoading(),
                    })}
                  </View>

                  {/* maxOutputBytes */}
                  <View style={{ gap: 4 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textPrimary }}>
                        {t(loc(), "settings.fastshMaxOutputLabel")}
                      </Text>
                      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().textMuted }}>
                        {t(loc(), "settings.fastshMaxOutputHint")}
                      </Text>
                    </View>
                    <View style={inputBoxStyle()}>
                      <Input
                        testID="fastsh-adv-max-output-input"
                        value={maxOutputDraft() !== null ? maxOutputDraft()! : String(status().maxOutputBytes)}
                        onChange={(e) => maxOutputDraft.set(e.value)}
                        onSubmit={() => void handleApplyAdvanced()}
                        style={inputTextStyle()}
                      />
                    </View>
                  </View>

                  {/* noBuiltin */}
                  <View style={{ gap: 4 }}>
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textPrimary }}>
                      {t(loc(), "settings.fastshNoBuiltinLabel")}
                    </Text>
                    <View style={inputBoxStyle()}>
                      <Input
                        testID="fastsh-adv-no-builtin-input"
                        value={noBuiltinDraft() !== null ? noBuiltinDraft()! : status().noBuiltin}
                        placeholder={t(loc(), "settings.fastshNoBuiltinPlaceholder")}
                        onChange={(e) => noBuiltinDraft.set(e.value)}
                        onSubmit={() => void handleApplyAdvanced()}
                        style={inputTextStyle()}
                      />
                    </View>
                  </View>

                  {/* fallbackEncoding */}
                  <View style={{ gap: 4 }}>
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textPrimary }}>
                      {t(loc(), "settings.fastshFallbackEncodingLabel")}
                    </Text>
                    <View style={inputBoxStyle()}>
                      <Input
                        testID="fastsh-adv-fallback-encoding-input"
                        value={fallbackEncodingDraft() !== null ? fallbackEncodingDraft()! : status().fallbackEncoding}
                        placeholder={t(loc(), "settings.fastshFallbackEncodingPlaceholder")}
                        onChange={(e) => fallbackEncodingDraft.set(e.value)}
                        onSubmit={() => void handleApplyAdvanced()}
                        style={inputTextStyle()}
                      />
                    </View>
                  </View>

                  {/* extraArgs */}
                  <View style={{ gap: 4 }}>
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textPrimary }}>
                      {t(loc(), "settings.fastshExtraArgsLabel")}
                    </Text>
                    <View style={inputBoxStyle()}>
                      <Input
                        testID="fastsh-adv-extra-args-input"
                        value={extraArgsDraft() !== null ? extraArgsDraft()! : status().extraArgs.join(" ")}
                        placeholder={t(loc(), "settings.fastshExtraArgsPlaceholder")}
                        onChange={(e) => extraArgsDraft.set(e.value)}
                        onSubmit={() => void handleApplyAdvanced()}
                        style={inputTextStyle()}
                      />
                    </View>
                  </View>

                  {/* Apply & Reset Defaults Row */}
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 7, paddingTop: 2 }}>
                    <View
                      role="button"
                      testID="fastsh-reset-defaults-btn"
                      accessibilityState={{ disabled: store.fastshLoading() }}
                      onPress={() => void handleResetDefaults()}
                      hoverStyle={{ backgroundColor: props.palette().bgHover }}
                      style={subtleBtnStyle(store.fastshLoading())}
                    >
                      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textSecondary }}>
                        {t(loc(), "settings.fastshResetDefaults")}
                      </Text>
                    </View>

                    <View
                      role="button"
                      testID="fastsh-adv-apply-btn"
                      accessibilityState={{ disabled: store.fastshLoading() }}
                      onPress={() => void handleApplyAdvanced()}
                      hoverStyle={{ backgroundColor: props.palette().structuralActionHoverBg }}
                      style={primaryBtnStyle(store.fastshLoading())}
                    >
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(11),
                          fontWeight: "600",
                          color: props.palette().structuralActionFg,
                        }}
                      >
                        {t(loc(), "settings.fastshApplyAdvanced")}
                      </Text>
                    </View>
                  </View>
                </View>
              )}
            />
          </View>

          {/* Pending Running Workers Notice + Reload Idle Workers Row */}
          <If when={status().pendingRunningWorkers > 0}>
            <View
              testID="fastsh-pending-workers-banner"
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 7,
                paddingHorizontal: 9,
                paddingVertical: 7,
                borderRadius: props.palette().radius.sm,
                borderWidth: 1,
                borderColor: props.palette().lineDefault,
                backgroundColor: props.palette().bgInput,
              }}
            >
              <SolarIcon name="clock" size={12} color={props.palette().amberText} />
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  color: props.palette().textSecondary,
                  flex: 1,
                }}
              >
                {t(loc(), "settings.fastshPendingNotice", { count: status().pendingRunningWorkers })}
              </Text>
            </View>
          </If>

          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
            <View
              role="button"
              testID="fastsh-reload-idle-btn"
              accessibilityState={{ disabled: store.fastshReloading() }}
              onPress={() => void handleReloadIdle()}
              hoverStyle={store.fastshReloading() ? undefined : { backgroundColor: props.palette().bgHover }}
              style={subtleBtnStyle(store.fastshReloading())}
            >
              <SolarIcon name="refresh" size={11} color={props.palette().textPrimary} />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                {store.fastshReloading()
                  ? t(loc(), "settings.fastshReloading")
                  : t(loc(), "settings.fastshReloadIdleBtn")}
              </Text>
            </View>

            <If when={Boolean(store.fastshLastReloadResult())}>
              {() => {
                const res = () => store.fastshLastReloadResult()!;
                return (
                  <Text
                    testID="fastsh-reload-result"
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11),
                      color: res().reloadedIdleWorkers > 0 ? props.palette().greenText : props.palette().textMuted,
                    }}
                  >
                    {res().reloadedIdleWorkers > 0
                      ? t(loc(), "settings.fastshReloadResult", { reloaded: res().reloadedIdleWorkers })
                      : t(loc(), "settings.fastshReloadResultNone")}
                  </Text>
                );
              }}
            </If>
          </View>
        </View>
      </If>
          </View>
        )}
      />
    </View>
  );
}
