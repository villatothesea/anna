import { cleanup, effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { statusBadgeBoxStyle, statusBadgeTextStyle, type StatusBadgeTone } from "./Badge";
import { structuralActionButtonStyle } from "./Button";
import type { AnnaStore } from "../client/annaClient";
import {
  detectLocalDrives,
  listLocalDirectory,
  normalizeWinPath,
  parentWinPath,
  type LocalDirEntry,
} from "../client/localFs";
import {
  HUACNLEE_CARGO_REPO_URL,
  formatCargoToolUpdateLabel,
  isCargoToolVersionNewer,
  type CargoToolStatus,
} from "../client/types";
import { t, type Locale } from "../i18n";
import { glideScroll } from "../theme/glideScroll";
import { HOVER_TRANSITION, isAppMotionReduced } from "../theme/motion";
import { FONT_MONO, FONT_SANS, fs, type NordPalette } from "../theme/nord";
import { SolarIcon } from "./Icons";
import { openExternalWebUrl } from "./MarkdownMessage";
import { LazyCollapsible } from "./MeasuredReveal";
import {
  SettingsExpandChevron,
  settingsCollapsibleBodyStyle,
  settingsCollapsibleCardStyle,
  settingsCollapsibleIconBoxStyle,
} from "./SettingsCollapsibleCard";
import { SegmentedControl } from "./SlidingTabs";

export interface SettingsCargoToolCardProps {
  store: AnnaStore;
  palette: () => NordPalette;
}

const INSTALL_POLL_INTERVAL_MS = 1000;

function formatVersion(version: string | null | undefined): string {
  const clean = (version ?? "").trim().replace(/^v/i, "");
  return clean ? `v${clean}` : "—";
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
}

function normalizePathForCompare(p: string): string {
  const stripped = p.trim().replace(/^\\\\\?\\/, "").replace(/[\\/]+$/, "");
  const isWin = /^[a-zA-Z]:[\\/]/.test(stripped) || stripped.includes("\\");
  return isWin ? stripped.replace(/\//g, "\\").toLowerCase() : stripped;
}

/**
 * Computes the directory displayed in the shared build cache input when no user draft is active:
 * custom `cargoHomeDir` if configured, otherwise the currently effective resolved directory
 * (`resolvedTargetsDir || effectiveTargetsDir`).
 */
export function resolveCargoHomeDefaultDisplay(
  st: Pick<CargoToolStatus, "cargoHomeDir" | "effectiveTargetsDir" | "resolvedTargetsDir">,
): string {
  const customHome = (st.cargoHomeDir ?? "").trim();
  if (customHome) return customHome;
  const resolved = (st.resolvedTargetsDir ?? "").trim();
  if (resolved) return resolved;
  return (st.effectiveTargetsDir ?? "").trim();
}

/**
 * Resolves the `cargoHomeDir` value to persist:
 * - Empty input resets to `null` (default auto directory).
 * - When no custom `cargoHomeDir` is currently saved and the input still matches the auto-resolved
 *   default path (`resolvedTargetsDir` or `effectiveTargetsDir`), preserves `null` instead of
 *   overwriting default empty config.
 */
export function resolveCargoHomeSaveValue(
  rawInput: string | null,
  st: Pick<CargoToolStatus, "cargoHomeDir" | "effectiveTargetsDir" | "resolvedTargetsDir">,
): string | null {
  const trimmed = (rawInput ?? "").trim();
  if (!trimmed) return null;
  const hasSavedCustom = Boolean((st.cargoHomeDir ?? "").trim());
  if (!hasSavedCustom) {
    const defaultResolved = (st.resolvedTargetsDir ?? "").trim();
    const defaultEffective = (st.effectiveTargetsDir ?? "").trim();
    const norm = normalizePathForCompare(trimmed);
    if (
      (defaultResolved && norm === normalizePathForCompare(defaultResolved)) ||
      (defaultEffective && norm === normalizePathForCompare(defaultEffective))
    ) {
      return null;
    }
  }
  return trimmed;
}

export function SettingsCargoToolCard(props: SettingsCargoToolCardProps) {
  const { store } = props;
  const loc = (): Locale => store.locale();
  const status = () => store.cargoToolStatus();
  const isSupported = () => status().supported;
  const isInstalled = () => status().installed;
  const isUpdating = () => store.cargoToolUpdating();
  const isInstalling = () =>
    store.cargoToolInstalling() || (!isUpdating() && Boolean(status().installing));
  const isTransferBusy = () => isInstalling() || isUpdating() || Boolean(status().installing);
  const isCheckingUpdate = () => store.cargoToolCheckingUpdate();
  const hasUpdate = () =>
    isInstalled() &&
    (Boolean(status().updateAvailable) ||
      isCargoToolVersionNewer(status().version, status().latestVersion));
  const updateLabelText = () => {
    const raw = (status().updateLabel ?? "").trim();
    if (raw) return raw;
    return formatCargoToolUpdateLabel(status().version, status().latestVersion) ?? "";
  };

  const expanded = signal(false);
  const toggleExpanded = () => expanded.update((v) => !v);
  const uninstalling = signal(false);
  const savingCargoHome = signal(false);
  const cargoHomeDraft = signal<string | null>(null);
  const dirBrowserOpen = signal(false);
  const browseDir = signal("E:\\");
  const browseDirs = signal<LocalDirEntry[]>([]);
  const detectedDrives = signal<string[]>([]);
  const installNotice = signal<string | null>(null);
  const checkNotice = signal<{ text: string; tone: "ok" | "error" } | null>(null);
  const actionBusy = () =>
    isTransferBusy() || store.cargoToolLoading() || uninstalling() || savingCargoHome();

  const defaultDisplayCargoHome = () => resolveCargoHomeDefaultDisplay(status());
  const currentCargoHomeValue = () => cargoHomeDraft() ?? defaultDisplayCargoHome();
  const isCargoHomeDirty = () => {
    const draft = cargoHomeDraft();
    if (draft === null) return false;
    const savedCustom = (status().cargoHomeDir ?? "").trim();
    const nextPersist = resolveCargoHomeSaveValue(draft, status()) ?? "";
    return nextPersist !== savedCustom;
  };
  const hasSavedOrDraftCargoHome = () =>
    Boolean((status().cargoHomeDir ?? "").trim()) || isCargoHomeDirty();

  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  let installPollTimer: ReturnType<typeof setInterval> | null = null;

  const stopInstallPoll = () => {
    if (installPollTimer !== null) {
      clearInterval(installPollTimer);
      installPollTimer = null;
    }
  };

  const showTransientNotice = (msg: string, durationMs = 3500) => {
    installNotice.set(msg);
    if (noticeTimer !== null) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      installNotice.set(null);
      noticeTimer = null;
    }, durationMs);
  };

  effect(() => {
    void store.getCargoToolStatus();
  });

  effect(() => {
    const active = isSupported() && isTransferBusy();
    stopInstallPoll();
    if (!active) return;
    installPollTimer = setInterval(() => {
      void store.getCargoToolStatus({ silent: true, force: true });
    }, INSTALL_POLL_INTERVAL_MS);
  });

  effect(() => {
    if (!dirBrowserOpen()) return;
    let cancelled = false;
    void (async () => {
      if (store.connectionState() === "connected") {
        try {
          const rpcRes = await store.client.callRpc<{ drives?: Array<{ path: string }> }>(
            "fs.listDrives",
            {},
          );
          if (!cancelled && Array.isArray(rpcRes?.drives) && rpcRes.drives.length > 0) {
            detectedDrives.set(rpcRes.drives.map((d) => d.path));
            return;
          }
        } catch {
          // fall through to localFs
        }
      }
      const res = await detectLocalDrives(store.isDemoMode);
      if (!cancelled) detectedDrives.set(res.drives);
    })();
    return () => {
      cancelled = true;
    };
  });

  effect(() => {
    if (!dirBrowserOpen()) return;
    const dir = browseDir();
    let cancelled = false;
    void (async () => {
      if (store.connectionState() === "connected") {
        try {
          const rpcRes = await store.client.callRpc<{
            entries?: Array<{ name: string; path: string; kind: string; ext?: string }>;
          }>("fs.listDir", { path: normalizeWinPath(dir) });
          if (!cancelled && Array.isArray(rpcRes?.entries)) {
            browseDirs.set(
              rpcRes.entries
                .filter((e) => e.kind === "dir")
                .map((e) => ({
                  name: e.name,
                  fullPath: e.path,
                  kind: "dir" as const,
                  ext: "",
                })),
            );
            return;
          }
        } catch {
          // fall through to localFs
        }
      }
      const res = await listLocalDirectory(dir, store.isDemoMode);
      if (!cancelled) browseDirs.set(res.entries.filter((e) => e.kind === "dir"));
    })();
    return () => {
      cancelled = true;
    };
  });

  cleanup(() => {
    stopInstallPoll();
    if (noticeTimer !== null) clearTimeout(noticeTimer);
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

  const statusBadge = (): { label: string; tone: StatusBadgeTone } => {
    if (!isSupported()) {
      return { label: t(loc(), "settings.cargoBadgeUnsupported"), tone: "neutral" };
    }
    if (isUpdating()) {
      return { label: t(loc(), "settings.cargoBadgeUpdating"), tone: "accent" };
    }
    if (isInstalling()) {
      return { label: t(loc(), "settings.cargoBadgeInstalling"), tone: "accent" };
    }
    if (isInstalled() && status().enabled) {
      return { label: t(loc(), "settings.cargoBadgeActive"), tone: "success" };
    }
    if (isInstalled()) {
      return { label: t(loc(), "settings.cargoBadgeInstalled"), tone: "accent" };
    }
    return { label: t(loc(), "settings.cargoBadgeNotInstalled"), tone: "neutral" };
  };

  const progressText = () => {
    const p = status().installProgress;
    if (!p) return t(loc(), "settings.cargoInstalling");
    const msg = (p.message ?? "").trim() || t(loc(), "settings.cargoInstalling");
    if (
      typeof p.downloadedBytes === "number" &&
      p.downloadedBytes > 0 &&
      typeof p.totalBytes === "number" &&
      p.totalBytes > 0
    ) {
      const pct = Math.min(100, Math.round((p.downloadedBytes / p.totalBytes) * 100));
      return `${msg} (${formatByteSize(p.downloadedBytes)} / ${formatByteSize(p.totalBytes)}, ${pct}%)`;
    }
    return msg;
  };

  const handleSetEnabled = async (next: boolean) => {
    if (!isSupported() || !isInstalled() || actionBusy()) return;
    if (next === status().enabled) return;
    try {
      await store.setCargoToolEnabled(next);
    } catch {
      // captured in store.cargoToolError
    }
  };

  const handleCheckUpdate = async () => {
    if (!isSupported() || actionBusy() || isCheckingUpdate()) return;
    checkNotice.set(null);
    try {
      const next = await store.getCargoToolStatus({ force: true, forceRefresh: true });
      if (next.checkError) {
        checkNotice.set({
          text: t(loc(), "settings.cargoCheckErrorNotice", { error: next.checkError }),
          tone: "error",
        });
      } else if (
        next.installed &&
        !(next.updateAvailable || isCargoToolVersionNewer(next.version, next.latestVersion))
      ) {
        checkNotice.set({
          text: t(loc(), "settings.cargoUpToDateNotice", {
            version: formatVersion(next.version),
          }),
          tone: "ok",
        });
      }
    } catch {
      // captured in store.cargoToolError
    }
  };

  const handleInstall = async () => {
    if (!isSupported() || isInstalled() || actionBusy()) return;
    checkNotice.set(null);
    try {
      const res = await store.installCargoTool({ autoEnable: false });
      const ver = formatVersion(res.version ?? res.status?.version ?? null);
      showTransientNotice(t(loc(), "settings.cargoInstallSuccess", { version: ver }));
    } catch {
      // captured in store.cargoToolError
    }
  };

  const handleUpdate = async () => {
    if (!isSupported() || actionBusy()) return;
    checkNotice.set(null);
    try {
      const res = await store.updateCargoTool();
      const ver = formatVersion(res.version ?? res.status?.version ?? null);
      showTransientNotice(t(loc(), "settings.cargoUpdateSuccess", { version: ver }));
    } catch {
      // captured in store.cargoToolError
    }
  };

  const handleUninstall = async () => {
    if (!isSupported() || !isInstalled() || actionBusy()) return;
    checkNotice.set(null);
    uninstalling.set(true);
    try {
      await store.uninstallCargoTool();
      showTransientNotice(t(loc(), "settings.cargoUninstallSuccess"));
    } catch {
      // captured in store.cargoToolError
    } finally {
      uninstalling.set(false);
    }
  };

  const handleToggleDirBrowser = () => {
    if (actionBusy()) return;
    if (!dirBrowserOpen()) {
      const existing = currentCargoHomeValue().trim();
      browseDir.set(existing ? normalizeWinPath(existing) : "E:\\");
    }
    dirBrowserOpen.update((v) => !v);
  };

  const handleSaveCargoHome = async (overridePath?: string | null) => {
    if (!isSupported() || actionBusy()) return;
    const raw = overridePath === undefined ? currentCargoHomeValue() : overridePath;
    const nextValue = overridePath === null ? null : resolveCargoHomeSaveValue(raw, status());
    const savedCustom = (status().cargoHomeDir ?? "").trim() || null;
    if (nextValue === savedCustom && overridePath !== null) {
      cargoHomeDraft.set(null);
      dirBrowserOpen.set(false);
      return;
    }
    savingCargoHome.set(true);
    try {
      await store.setCargoToolConfig({ cargoHomeDir: nextValue });
      cargoHomeDraft.set(null);
      dirBrowserOpen.set(false);
      showTransientNotice(t(loc(), "settings.cargoHomeSavedNotice"));
    } catch {
      // captured in store.cargoToolError
    } finally {
      savingCargoHome.set(false);
    }
  };

  const handleUseBrowsedDir = () => {
    const chosen = normalizeWinPath(browseDir());
    cargoHomeDraft.set(chosen);
    dirBrowserOpen.set(false);
    void handleSaveCargoHome(chosen);
  };

  return (
    <View testID="settings-cargo-tool-card" style={cardStyle()}>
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
          testID="cargo-tool-card-header"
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
            <SolarIcon name="box" size={15} color={props.palette().textPrimary} />
          </View>
          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <Text
              testID="cargo-tool-card-title"
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(12.5),
                fontWeight: "700",
                color: props.palette().textPrimary,
                numberOfLines: 1,
              }}
            >
              {t(loc(), "settings.cargoTitle")}
            </Text>
            <If when={isInstalled() && Boolean(status().version)}>
              <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().textFaint, flexShrink: 0 }}>
                {formatVersion(status().version)}
              </Text>
            </If>
            <View
              testID="cargo-tool-status-badge"
              style={statusBadgeBoxStyle(props.palette(), statusBadge().tone, { compact: true })}
            >
              <Text style={statusBadgeTextStyle(props.palette(), statusBadge().tone, { compact: true })}>
                {statusBadge().label}
              </Text>
            </View>
            <If when={!isTransferBusy() && hasUpdate()}>
              <View
                testID="cargo-tool-header-update-badge"
                style={statusBadgeBoxStyle(props.palette(), "accent", { compact: true })}
              >
                <Text style={statusBadgeTextStyle(props.palette(), "accent", { compact: true })}>
                  {updateLabelText() || t(loc(), "settings.cargoUpdateBannerTitle")}
                </Text>
              </View>
            </If>
          </View>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0, flexWrap: "wrap" }}>
          <View
            style={{
              opacity: !isSupported() || !isInstalled() || actionBusy() ? 0.45 : 1,
              pointerEvents: !isSupported() || !isInstalled() || actionBusy() ? "none" : "auto",
              flexShrink: 0,
            }}
          >
            <SegmentedControl<"off" | "on">
              testID="cargo-tool-enable-toggle"
              mono
              value={() => (status().enabled ? "on" : "off")}
              onChange={(v) => void handleSetEnabled(v === "on")}
              palette={props.palette}
              options={() => [
                { id: "off" as const, label: t(loc(), "settings.fastshToggleOff"), testID: "cargo-tool-enable-toggle-off" },
                { id: "on" as const, label: t(loc(), "settings.fastshToggleOn"), testID: "cargo-tool-enable-toggle-on" },
              ]}
            />
          </View>

          <SettingsExpandChevron
            testID="cargo-tool-card-expand"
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
        testID="cargo-tool-card-reveal"
        content={() => (
          <View testID="cargo-tool-card-body" style={settingsCollapsibleBodyStyle(props.palette())}>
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
                {t(loc(), "settings.cargoSub")}
              </Text>
              <View
                role="button"
                testID="cargo-tool-repo-link-btn"
                accessibilityLabel={HUACNLEE_CARGO_REPO_URL}
                onPress={() => void openExternalWebUrl(status().repoUrl || HUACNLEE_CARGO_REPO_URL)}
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
                  flexShrink: 0,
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
            </View>

      {/* Unsupported Platform Banner */}
      <If when={!isSupported()}>
        <View
          testID="cargo-tool-unsupported-banner"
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
              {t(loc(), "settings.cargoUnsupportedTitle")}
            </Text>
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11),
                color: props.palette().textMuted,
              }}
            >
              {t(loc(), "settings.cargoUnsupportedDesc")}
            </Text>
          </View>
        </View>
      </If>

      {/* Supported Operational Body */}
      <If when={isSupported()}>
        <View style={{ gap: 9 }}>
          {/* Active Banner (neutral fine border matching metadata strip below) */}
          <If when={!isTransferBusy() && isInstalled() && status().enabled}>
            <View
              testID="cargo-tool-active-banner"
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                backgroundColor: props.palette().bgInput,
                borderWidth: 1,
                borderColor: props.palette().lineSubtle,
                borderRadius: props.palette().radius.sm,
                paddingHorizontal: 10,
                paddingVertical: 7,
              }}
            >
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
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11.5),
                  fontWeight: "600",
                  color: props.palette().textPrimary,
                  flex: 1,
                }}
              >
                {t(loc(), "settings.cargoActiveBannerTitle")}
              </Text>
            </View>
          </If>

          {/* Installing / Updating Progress Banner */}
          <If when={isTransferBusy()}>
            <View
              testID="cargo-tool-installing-banner"
              style={{
                backgroundColor: props.palette().accentTint,
                borderRadius: props.palette().radius.sm,
                paddingHorizontal: 10,
                paddingVertical: 8,
              }}
            >
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11.5),
                  fontWeight: "600",
                  color: props.palette().textPrimary,
                }}
              >
                {progressText()}
              </Text>
            </View>
          </If>

          {/* Official Update Banner */}
          <If when={!isTransferBusy() && hasUpdate()}>
            <View
              testID="cargo-tool-update-banner"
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
              <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1, minWidth: 160, flexWrap: "wrap" }}>
                <SolarIcon name="arrow-up" size={13} color={props.palette().accentText} />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11.5),
                    fontWeight: "600",
                    color: props.palette().textPrimary,
                  }}
                >
                  {t(loc(), "settings.cargoUpdateBannerTitle")}
                </Text>
                <If when={Boolean(updateLabelText())}>
                  <View
                    testID="cargo-tool-update-label"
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
                testID="cargo-tool-update-btn"
                accessibilityState={{ disabled: actionBusy() }}
                onPress={() => void handleUpdate()}
                hoverStyle={actionBusy() ? undefined : { backgroundColor: props.palette().structuralActionHoverBg }}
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
                  {isUpdating() ? t(loc(), "settings.cargoUpdating") : t(loc(), "settings.cargoUpdateBtn")}
                </Text>
              </View>
            </View>
          </If>

          {/* Version & Managed Path Metadata Strip */}
          <View
            testID="cargo-tool-meta-strip"
            style={{
              backgroundColor: props.palette().bgInput,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
              borderRadius: props.palette().radius.sm,
              paddingHorizontal: 10,
              paddingVertical: 7,
              gap: 4,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().textMuted }}>
                  {t(loc(), "settings.cargoMetaCurrentVersion")}
                </Text>
                <Text
                  testID="cargo-tool-meta-version"
                  style={{ fontFamily: FONT_MONO, fontSize: fs(11), fontWeight: "600", color: props.palette().textPrimary }}
                >
                  {formatVersion(status().version)}
                </Text>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().textMuted }}>
                  {t(loc(), "settings.cargoMetaLatestVersion")}
                </Text>
                <Text
                  testID="cargo-tool-meta-latest"
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(11),
                    fontWeight: "600",
                    color: hasUpdate() ? props.palette().accentText : props.palette().textSecondary,
                  }}
                >
                  {formatVersion(status().latestVersion)}
                </Text>
              </View>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().textMuted, flexShrink: 0 }}>
                {t(loc(), "settings.cargoMetaManagedPath")}
              </Text>
              <Text
                testID="cargo-tool-meta-path"
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(10.5),
                  color: props.palette().textSecondary,
                  flex: 1,
                  minWidth: 0,
                  numberOfLines: 1,
                }}
              >
                {status().managedPath}
              </Text>
            </View>
          </View>

          {/* Optional Custom Shared Build Cache Directory (CARGO_HOME) */}
          <View
            testID="cargo-tool-home-section"
            style={{
              backgroundColor: props.palette().bgInput,
              borderWidth: 1,
              borderColor: props.palette().lineSubtle,
              borderRadius: props.palette().radius.sm,
              paddingHorizontal: 10,
              paddingVertical: 8,
              gap: 6,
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
              {t(loc(), "settings.cargoHomeLabel")}
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <View
                style={{
                  flex: 1,
                  minWidth: 200,
                  backgroundColor: props.palette().bgFloatingPane,
                  borderWidth: 1,
                  borderColor: props.palette().lineDefault,
                  borderRadius: props.palette().radius.sm,
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                }}
              >
                <Input
                  testID="cargo-tool-home-input"
                  value={currentCargoHomeValue()}
                  placeholder={t(loc(), "settings.cargoHomePlaceholder")}
                  onChange={(e) => cargoHomeDraft.set(e.value)}
                  onSubmit={() => void handleSaveCargoHome()}
                  style={{
                    fontFamily: FONT_MONO,
                    fontSize: fs(11),
                    color: props.palette().textPrimary,
                    placeholderColor: props.palette().textFaint,
                    minHeight: 18,
                    backgroundColor: "transparent",
                    borderWidth: 0,
                  }}
                />
              </View>

              <View
                role="button"
                testID="cargo-tool-home-pick-btn"
                accessibilityState={{ disabled: actionBusy() }}
                onPress={handleToggleDirBrowser}
                hoverStyle={actionBusy() ? undefined : { backgroundColor: props.palette().bgHover }}
                style={subtleBtnStyle(actionBusy())}
              >
                <SolarIcon name="folder" size={12} color={props.palette().textSecondary} />
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textPrimary }}>
                  {t(loc(), "settings.cargoHomeBrowseBtn")}
                </Text>
              </View>

              <View
                role="button"
                testID="cargo-tool-home-save-btn"
                accessibilityState={{ disabled: actionBusy() || !isCargoHomeDirty() }}
                onPress={() => void handleSaveCargoHome()}
                hoverStyle={
                  actionBusy() || !isCargoHomeDirty()
                    ? undefined
                    : { backgroundColor: props.palette().structuralActionHoverBg }
                }
                style={primaryBtnStyle(actionBusy() || !isCargoHomeDirty())}
              >
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11),
                    fontWeight: "600",
                    color: props.palette().structuralActionFg,
                  }}
                >
                  {t(loc(), "settings.cargoHomeSaveBtn")}
                </Text>
              </View>

              <If when={hasSavedOrDraftCargoHome()}>
                <View
                  role="button"
                  testID="cargo-tool-home-clear-btn"
                  accessibilityState={{ disabled: actionBusy() }}
                  onPress={() => void handleSaveCargoHome(null)}
                  hoverStyle={actionBusy() ? undefined : { backgroundColor: props.palette().bgHover }}
                  style={subtleBtnStyle(actionBusy())}
                >
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textSecondary }}>
                    {t(loc(), "settings.cargoHomeClearBtn")}
                  </Text>
                </View>
              </If>
            </View>

            {/* Inline Local Directory Browser */}
            <If when={dirBrowserOpen()}>
              <View
                testID="cargo-tool-home-browser"
                style={{
                  marginTop: 2,
                  padding: 8,
                  borderRadius: props.palette().radius.sm,
                  borderWidth: 1,
                  borderColor: props.palette().lineDefault,
                  backgroundColor: props.palette().bgFloatingPane,
                  gap: 6,
                }}
              >
                {/* Drive Chips */}
                <If when={detectedDrives().length > 0}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                    <Each of={detectedDrives()} key={(d) => d}>
                      {(drive) => (
                        <View
                          role="button"
                          onPress={() => browseDir.set(drive())}
                          hoverStyle={{ backgroundColor: props.palette().bgHover }}
                          style={{
                            paddingHorizontal: 7,
                            paddingVertical: 2,
                            borderRadius: props.palette().radius.sm,
                            borderWidth: 1,
                            borderColor: props.palette().lineSubtle,
                            backgroundColor: props.palette().bgHeader,
                            cursor: "pointer",
                          }}
                        >
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(10.5),
                              color: props.palette().textPrimary,
                            }}
                          >
                            {drive()}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </If>

                {/* Current Path + Up + Use This Dir */}
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <View
                    role="button"
                    testID="cargo-tool-home-up-btn"
                    onPress={() => {
                      const parent = parentWinPath(browseDir());
                      if (parent) browseDir.set(parent);
                    }}
                    hoverStyle={{ backgroundColor: props.palette().bgHover }}
                    style={{
                      paddingHorizontal: 7,
                      paddingVertical: 3,
                      borderRadius: props.palette().radius.sm,
                      borderWidth: 1,
                      borderColor: props.palette().lineSubtle,
                      backgroundColor: props.palette().bgHeader,
                      cursor: "pointer",
                    }}
                  >
                    <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: props.palette().textSecondary }}>
                      {t(loc(), "settings.cargoHomeUpBtn")}
                    </Text>
                  </View>
                  <Text
                    testID="cargo-tool-home-browse-path"
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(10.5),
                      color: props.palette().textPrimary,
                      flex: 1,
                      minWidth: 0,
                      numberOfLines: 1,
                    }}
                  >
                    {browseDir()}
                  </Text>
                  <View
                    role="button"
                    testID="cargo-tool-home-use-dir-btn"
                    onPress={handleUseBrowsedDir}
                    hoverStyle={{ backgroundColor: props.palette().structuralActionHoverBg }}
                    style={primaryBtnStyle(false)}
                  >
                    <Text
                      style={{
                        fontFamily: FONT_SANS,
                        fontSize: fs(10.5),
                        fontWeight: "600",
                        color: props.palette().structuralActionFg,
                      }}
                    >
                      {t(loc(), "settings.cargoHomeUseDirBtn")}
                    </Text>
                  </View>
                </View>

                {/* Subfolder List */}
                <Scroll {...glideScroll()} style={{ maxHeight: 120 }} contentStyle={{ gap: 2 }}>
                  <If
                    when={browseDirs().length > 0}
                    else={
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(10.5),
                          color: props.palette().textMuted,
                          paddingVertical: 4,
                        }}
                      >
                        {t(loc(), "settings.cargoHomeEmptyDir")}
                      </Text>
                    }
                  >
                    <Each of={browseDirs()} key={(e) => e.fullPath}>
                      {(entry) => (
                        <View
                          role="button"
                          onPress={() => browseDir.set(entry().fullPath)}
                          hoverStyle={{ backgroundColor: props.palette().bgHover }}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 6,
                            paddingHorizontal: 6,
                            paddingVertical: 4,
                            borderRadius: props.palette().radius.sm,
                            cursor: "pointer",
                          }}
                        >
                          <SolarIcon name="folder" size={11} color={props.palette().textMuted} />
                          <Text
                            style={{
                              fontFamily: FONT_MONO,
                              fontSize: fs(11),
                              color: props.palette().textPrimary,
                            }}
                          >
                            {entry().name}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </If>
                </Scroll>
              </View>
            </If>
          </View>

          {/* Action Buttons Row */}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
            <If
              when={!isInstalled()}
              else={
                <View
                  role="button"
                  testID="cargo-tool-installed-btn"
                  accessibilityState={{ disabled: true }}
                  style={subtleBtnStyle(true)}
                >
                  <SolarIcon name="check-circle" size={12} color={props.palette().greenText} />
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: props.palette().textSecondary }}>
                    {t(loc(), "settings.cargoInstalledBtn")}
                  </Text>
                </View>
              }
            >
              <View
                role="button"
                testID="cargo-tool-install-btn"
                accessibilityState={{ disabled: actionBusy() }}
                onPress={() => void handleInstall()}
                hoverStyle={actionBusy() ? undefined : { backgroundColor: props.palette().structuralActionHoverBg }}
                style={primaryBtnStyle(actionBusy())}
              >
                <SolarIcon name="download" size={12} color={props.palette().structuralActionFg} />
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: fs(11.5),
                    fontWeight: "600",
                    color: props.palette().structuralActionFg,
                  }}
                >
                  {isInstalling() ? t(loc(), "settings.cargoBadgeInstalling") : t(loc(), "settings.cargoInstallBtn")}
                </Text>
              </View>
            </If>

            <View
              role="button"
              testID="cargo-tool-check-update-btn"
              accessibilityState={{ disabled: actionBusy() || isCheckingUpdate() }}
              onPress={() => void handleCheckUpdate()}
              hoverStyle={actionBusy() || isCheckingUpdate() ? undefined : { backgroundColor: props.palette().bgHover }}
              style={subtleBtnStyle(actionBusy() || isCheckingUpdate())}
            >
              <SolarIcon name="refresh" size={12} color={props.palette().textSecondary} />
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textPrimary }}>
                {isCheckingUpdate()
                  ? t(loc(), "settings.cargoCheckingUpdate")
                  : t(loc(), "settings.cargoCheckUpdateBtn")}
              </Text>
            </View>

            <If when={isInstalled()}>
              <View
                role="button"
                testID="cargo-tool-uninstall-btn"
                accessibilityState={{ disabled: actionBusy() }}
                onPress={() => void handleUninstall()}
                hoverStyle={actionBusy() ? undefined : { backgroundColor: props.palette().bgHover }}
                style={subtleBtnStyle(actionBusy())}
              >
                <SolarIcon name="trash" size={12} color={props.palette().textSecondary} />
                <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: props.palette().textPrimary }}>
                  {uninstalling()
                    ? t(loc(), "settings.cargoUninstalling")
                    : t(loc(), "settings.cargoUninstallBtn")}
                </Text>
              </View>
            </If>
          </View>

          {/* Notices & Errors */}
          <If when={Boolean(installNotice())}>
            <Text
              testID="cargo-tool-notice"
              style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().greenText }}
            >
              {installNotice() ?? ""}
            </Text>
          </If>
          <If when={Boolean(checkNotice())}>
            <Text
              testID="cargo-tool-check-notice"
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(11),
                color:
                  checkNotice()?.tone === "error"
                    ? props.palette().redText
                    : props.palette().greenText,
              }}
            >
              {checkNotice()?.text ?? ""}
            </Text>
          </If>
          <If when={Boolean(store.cargoToolError())}>
            <Text
              testID="cargo-tool-error"
              style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().redText }}
            >
              {store.cargoToolError() ?? ""}
            </Text>
          </If>
        </View>
      </If>
          </View>
        )}
      />
    </View>
  );
}
