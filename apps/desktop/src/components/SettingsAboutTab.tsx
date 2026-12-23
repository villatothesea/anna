import os from "os";
import { Image, platform, signal, Text, View } from "nsh";
import { isPublicReleaseBuild } from "../../../../packages/shared/src/feature-flags";
import { formatPlatformLabel } from "../../../../packages/shared/src/platform-label";
import nshLogoSvg from "../assets/icons/nsh-logo.svg";
import type { AnnaStore } from "../client/annaClient";
import { t, type Locale, type NoParamTranslationKey } from "../i18n";
import { HOVER_TRANSITION, isAppMotionReduced } from "../theme/motion";
import { FONT_MONO, FONT_SANS, fs, lh, SPACE, type NordPalette, type ThemeMode } from "../theme/nord";
import { AnnaBrandLogo } from "./AnnaBrandLogo";
import { statusBadgeBoxStyle, statusBadgeTextStyle } from "./Badge";
import { resolveCardChrome } from "./BriefingBoard";
import { AnnaButton } from "./Button";
import { SolarIcon } from "./Icons";
import { openExternalWebUrl } from "./MarkdownMessage";
import { LazyCollapsible } from "./MeasuredReveal";

export const ANNA_WEBSITE_URL = "https://anna.quair.one";
export const ANNA_GITHUB_RELEASES_URL = "https://github.com/villatothesea/anna/releases/latest";
export const NSH_WEBSITE_URL = "https://nsh.dev";
export const ANNA_DESKTOP_VERSION = "0.1.01";
export const ANNA_DESKTOP_BUILD = 1;

export interface OpenSourceNoticeItem {
  id: string;
  name: string;
  license: string;
  summaryKey: NoParamTranslationKey;
}

export const OPEN_SOURCE_NOTICES: readonly OpenSourceNoticeItem[] = [
  {
    id: "acp-sdk",
    name: "Agent Client Protocol SDK (@agentclientprotocol/sdk)",
    license: "Apache-2.0",
    summaryKey: "settings.aboutNoticeAcpSdk",
  },
  {
    id: "bun",
    name: "Bun",
    license: "MIT",
    summaryKey: "settings.aboutNoticeBun",
  },
  {
    id: "capacitor",
    name: "Capacitor",
    license: "MIT",
    summaryKey: "settings.aboutNoticeCapacitor",
  },
  {
    id: "croner",
    name: "croner",
    license: "MIT",
    summaryKey: "settings.aboutNoticeCroner",
  },
  {
    id: "fastsh",
    name: "FastSH (QwinkleTee/fastsh)",
    license: "MIT",
    summaryKey: "settings.aboutNoticeFastsh",
  },
  {
    id: "helix-mono",
    name: "Helix Mono",
    license: "SIL OFL 1.1",
    summaryKey: "settings.aboutNoticeFont",
  },
  {
    id: "huacnlee-cargo",
    name: "huacnlee/cargo",
    license: "MIT OR Apache-2.0",
    summaryKey: "settings.aboutNoticeCargo",
  },
  {
    id: "jsqr",
    name: "jsQR",
    license: "Apache-2.0",
    summaryKey: "settings.aboutNoticeJsQr",
  },
  {
    id: "mcp-sdk",
    name: "Model Context Protocol SDK (@modelcontextprotocol/sdk)",
    license: "MIT",
    summaryKey: "settings.aboutNoticeMcpSdk",
  },
  {
    id: "nsh",
    name: "nsh",
    license: "Apache-2.0",
    summaryKey: "settings.aboutNoticeNsh",
  },
  {
    id: "parse-diff",
    name: "parse-diff",
    license: "MIT",
    summaryKey: "settings.aboutNoticeParseDiff",
  },
  {
    id: "react",
    name: "React",
    license: "MIT",
    summaryKey: "settings.aboutNoticeReact",
  },
  {
    id: "solar-icons",
    name: "Solar Icons",
    license: "CC BY 4.0",
    summaryKey: "settings.aboutNoticeSolarIcons",
  },
  {
    id: "sqlite",
    name: "SQLite",
    license: "Public Domain",
    summaryKey: "settings.aboutNoticeSqlite",
  },
  {
    id: "zod",
    name: "Zod",
    license: "MIT",
    summaryKey: "settings.aboutNoticeZod",
  },
];

export { formatPlatformLabel };

function readRuntimeArch(): string | undefined {
  try {
    return typeof os.arch === "function" ? os.arch() : undefined;
  } catch {
    return undefined;
  }
}

function normalizeVersionTag(raw: string | null | undefined, fallback: string): string {
  const clean = (raw ?? "").trim().replace(/^v/i, "");
  return clean ? `v${clean}` : fallback;
}

export interface SettingsAboutTabProps {
  store: AnnaStore;
  palette: () => NordPalette;
  themeMode: () => ThemeMode;
  /** Optional URL opener override for headless tests. */
  openUrlFn?: (url: string) => Promise<boolean>;
}

export function SettingsAboutTab(props: SettingsAboutTabProps) {
  const { store } = props;
  const loc = (): Locale => store.locale();
  const chrome = () => resolveCardChrome(props.palette());

  const checkingUpdate = signal(false);
  const updateChecked = signal(false);
  const noticesOpen = signal(true);
  const exportingDiag = signal(false);
  const diagStatusText = signal<string | null>(null);

  const handleExportDiagnostics = async () => {
    if (exportingDiag()) return;
    exportingDiag.set(true);
    diagStatusText.set(null);
    try {
      const res = await store.exportDiagnosticsBundle();
      if (res.ok && res.result) {
        const privMiB =
          res.result.privateUsageBytes != null
            ? `${(res.result.privateUsageBytes / (1024 * 1024)).toFixed(1)} MiB`
            : "N/A";
        diagStatusText.set(
          `已导出脱敏诊断包 (${res.result.bundlePath}) · Priv ${privMiB} · 卡顿记录 ${res.result.eventLoopLagCount} 条 · 已脱敏 ${res.result.redactedFieldsCount} 处凭据`,
        );
      } else {
        diagStatusText.set(`导出失败：${res.error ?? "Daemon 未连接"}`);
      }
    } finally {
      exportingDiag.set(false);
    }
  };

  const daemonVersion = () =>
    normalizeVersionTag(store.daemonStatus()?.version ?? store.daemonInfo()?.version, "v1.0.0");

  const currentCommit = () => (store.updateStatus()?.currentCommit ?? "").trim();

  const buildVersionSummary = () => {
    const base = `v${ANNA_DESKTOP_VERSION} (#${ANNA_DESKTOP_BUILD}) · Daemon ${daemonVersion()}`;
    const sha = currentCommit();
    return sha ? `${base} · ${sha}` : base;
  };

  const hasAvailableUpdate = () =>
    Boolean(store.updateStatus()?.supported && store.updateStatus()?.available);

  const isGithubUpdate = () => store.updateStatus()?.source === "github";

  const resolveSafeGithubUrl = (raw: string | null | undefined): string => {
    const trimmed = (raw ?? "").trim();
    if (/^https:\/\/github\.com\//i.test(trimmed)) return trimmed;
    return ANNA_GITHUB_RELEASES_URL;
  };

  const handleOpenGithubRelease = () => {
    const targetUrl = resolveSafeGithubUrl(store.updateStatus()?.releaseUrl);
    const opener = props.openUrlFn ?? openExternalWebUrl;
    void opener(targetUrl);
  };

  const handleCheckUpdates = async () => {
    if (checkingUpdate()) return;
    checkingUpdate.set(true);
    try {
      await store.refreshUpdateStatus({ force: true });
      updateChecked.set(true);
    } finally {
      checkingUpdate.set(false);
    }
  };

  const handleOpenWebsite = () => {
    const opener = props.openUrlFn ?? openExternalWebUrl;
    void opener(ANNA_WEBSITE_URL);
  };

  const handleOpenNshWebsite = () => {
    const opener = props.openUrlFn ?? openExternalWebUrl;
    void opener(NSH_WEBSITE_URL);
  };

  const cardStyle = () => ({
    backgroundColor: chrome().cardBg,
    borderWidth: 1,
    borderColor: chrome().borderColor,
    borderRadius: chrome().radius,
    boxShadow: chrome().cardShadow,
    paddingHorizontal: 14,
    paddingVertical: 13,
    gap: 11,
    alignItems: "stretch" as const,
  });

  // Collapsible card must omit flex `gap` on the outer column so the 0-height
  // collapsed `LazyCollapsible` slot never adds phantom spacing below the toggle row.
  const collapsibleCardStyle = () => ({
    backgroundColor: chrome().cardBg,
    borderWidth: 1,
    borderColor: chrome().borderColor,
    borderRadius: chrome().radius,
    boxShadow: chrome().cardShadow,
    paddingHorizontal: 10,
    paddingVertical: 9,
  });

  const platformDisplay = () => {
    const info = store.daemonInfo();
    const st = store.daemonStatus();
    return formatPlatformLabel({
      os: platform.os,
      version: platform.version,
      arch: readRuntimeArch(),
      daemonOsPlatform: st?.osPlatform ?? info?.osPlatform,
      daemonOsRelease: st?.osRelease ?? info?.osRelease,
      daemonOsArch: st?.osArch ?? info?.osArch,
    });
  };

  const updateFeedback = (): { text: string; tone: "ok" | "muted" } | null => {
    if (hasAvailableUpdate() || !updateChecked()) return null;
    const st = store.updateStatus();
    if (st && st.supported) {
      return {
        text: t(loc(), "settings.aboutUpdateUpToDate"),
        tone: "ok",
      };
    }
    return {
      text: t(loc(), "settings.aboutUpdateDevMode"),
      tone: "muted",
    };
  };

  const showFeatureFlagsRow = () =>
    !isPublicReleaseBuild() &&
    store.featureFlags().v2Orchestration === true &&
    store.featureFlags().v2Memory === true;

  return (
    <View testID="settings-about-tab" style={{ gap: 10 }}>
      {/* Hero Brand & Build Card */}
      <View testID="settings-about-hero-card" style={cardStyle()}>
        {/* Wordmark + Version Badge + Brand Tagline */}
        <View style={{ gap: 6, alignItems: "flex-start", alignSelf: "stretch" }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 8,
              alignSelf: "stretch",
            }}
          >
            <View
              testID="settings-about-brand-lockup"
              accessibilityLabel="Λ N И Λ"
              style={{ flexDirection: "row", alignItems: "center", gap: 10 }}
            >
              <AnnaBrandLogo
                width={114}
                height={20}
                themeMode={props.themeMode}
                active={() => false}
                color={() => props.palette().textPrimary}
                testID="settings-about-wordmark"
              />
              <View
                testID="settings-about-version-badge"
                style={statusBadgeBoxStyle(props.palette(), "neutral", { compact: true })}
              >
                <Text style={statusBadgeTextStyle(props.palette(), "neutral", { compact: true })}>
                  {`v${ANNA_DESKTOP_VERSION}`}
                </Text>
              </View>
            </View>
          </View>

          <Text
            testID="settings-about-subtitle"
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(11),
              lineHeight: lh(14),
              fontWeight: "500",
              letterSpacing: 0.6,
              color: props.palette().textMuted,
              numberOfLines: 1,
            }}
          >
            TALK TO ME.
          </Text>
        </View>

        {/* Build & Platform Metadata Strip */}
        <View
          testID="settings-about-meta-strip"
          style={{
            alignSelf: "stretch",
            marginHorizontal: 0,
            backgroundColor: props.palette().bgInput,
            borderWidth: 1,
            borderColor: props.palette().lineSubtle,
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
              flexWrap: "wrap",
              gap: 6,
            }}
          >
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
              {t(loc(), "settings.aboutMetaVersion")}
            </Text>
            <Text
              testID="settings-about-version-value"
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(11),
                fontWeight: "600",
                color: props.palette().textPrimary,
              }}
            >
              {buildVersionSummary()}
            </Text>
          </View>

          <View style={{ height: 1, backgroundColor: props.palette().lineSubtle }} />

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 6,
            }}
          >
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
              {t(loc(), "settings.aboutMetaPlatform")}
            </Text>
            <Text
              testID="settings-about-platform-value"
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(11),
                color: props.palette().textSecondary,
              }}
            >
              {platformDisplay()}
            </Text>
          </View>

          <View style={{ height: 1, backgroundColor: props.palette().lineSubtle }} />

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 6,
            }}
          >
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
              {t(loc(), "settings.aboutMetaEngine")}
            </Text>
            <Text
              testID="settings-about-engine-value"
              style={{
                fontFamily: FONT_MONO,
                fontSize: fs(11),
                color: props.palette().textSecondary,
              }}
            >
              nsh · Rust Native GPUI / Direct2D
            </Text>
          </View>

          {/* Read-only V2 Feature Flags Badges (hidden in public releases or when V2 flags are off) */}
          <If when={showFeatureFlagsRow()}>
            <View style={{ height: 1, backgroundColor: props.palette().lineSubtle }} />
            <View
              testID="settings-about-feature-flags-row"
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: 6,
              }}
            >
              <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
                {t(loc(), "settings.aboutMetaFeatureFlags")}
              </Text>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  flexWrap: "wrap",
                  justifyContent: "flex-end",
                  gap: 5,
                }}
              >
                <Each
                  of={
                    [
                      { key: "v2Orchestration", labelKey: "settings.aboutFlagOrchV2" },
                      { key: "v2Memory", labelKey: "settings.aboutFlagMemoryV2" },
                      { key: "v2ForwardCard", labelKey: "settings.aboutFlagForwardCard" },
                      { key: "v2Probe", labelKey: "settings.aboutFlagProbe" },
                    ] as const
                  }
                  key={(item) => item.key}
                >
                  {(item) => {
                    const enabled = () => store.featureFlags()[item().key] === true;
                    const tone = () => (enabled() ? ("success" as const) : ("neutral" as const));
                    return (
                      <View
                        testID={`settings-about-flag-${item().key}`}
                        style={statusBadgeBoxStyle(props.palette(), tone(), { compact: true })}
                      >
                        <Text style={statusBadgeTextStyle(props.palette(), tone(), { compact: true })}>
                          {`${t(loc(), item().labelKey)}: ${enabled() ? "ON" : "OFF"}`}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </View>
          </If>
        </View>

        {/* Available Update Banner (Local Portable Self-Update OR GitHub Release Download) */}
        <If when={hasAvailableUpdate()}>
          {() => {
            const st = () => store.updateStatus()!;
            const isGh = () => isGithubUpdate();
            const busy = () => store.updateTriggering() || Boolean(st().queuedUntilIdle);
            const versionLine = () => {
              const s = st();
              if (s.source === "github") {
                const cur = normalizeVersionTag(s.currentVersion ?? ANNA_DESKTOP_VERSION, `v${ANNA_DESKTOP_VERSION}`);
                const next = normalizeVersionTag(s.latestVersion, s.latestVersion ?? "?");
                return `${cur} → ${next}${s.latestSubject ? ` · ${s.latestSubject}` : ""}`;
              }
              return `${s.currentCommit ?? "?"} → ${s.latestCommit ?? "?"}${s.latestSubject ? ` · ${s.latestSubject}` : ""}`;
            };
            return (
              <View
                testID="settings-about-update-banner"
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  borderRadius: props.palette().radius.sm,
                  borderWidth: 1,
                  borderColor: props.palette().lineDefault,
                  backgroundColor: props.palette().accentTint,
                }}
              >
                <View style={{ flex: 1, minWidth: 160, gap: 2 }}>
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: fs(11.5),
                      fontWeight: "600",
                      color: props.palette().textPrimary,
                    }}
                  >
                    {isGh()
                      ? t(loc(), "settings.aboutGithubUpdateTitle")
                      : t(loc(), "settings.aboutUpdateAvailableTitle")}
                  </Text>
                  <Text
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: fs(10.5),
                      color: props.palette().textSecondary,
                    }}
                  >
                    {versionLine()}
                  </Text>
                </View>

                <If when={!isGh()}>
                  <AnnaButton
                    testID="settings-about-apply-update-btn"
                    variant="primary"
                    size="sm"
                    icon={() => "arrow-up"}
                    disabled={busy}
                    label={() =>
                      store.updateTriggering()
                        ? t(loc(), "topbar.updatingBtn")
                        : st().queuedUntilIdle
                          ? t(loc(), "topbar.updateQueuedBtn")
                          : t(loc(), "settings.aboutUpdateNowBtn")
                    }
                    onPress={() => void store.triggerAppUpdate()}
                    palette={props.palette}
                  />
                </If>
                <If when={isGh()}>
                  <AnnaButton
                    testID="settings-about-download-update-btn"
                    variant="primary"
                    size="sm"
                    trailingIcon={() => "external-link"}
                    label={() => t(loc(), "settings.aboutDownloadUpdateBtn")}
                    onPress={handleOpenGithubRelease}
                    palette={props.palette}
                  />
                </If>
              </View>
            );
          }}
        </If>

        {/* Quick Actions Row */}
        <View
          testID="settings-about-actions"
          style={{
            alignSelf: "stretch",
            marginHorizontal: 0,
            paddingHorizontal: 0,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "flex-start",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <AnnaButton
            testID="settings-about-check-update-btn"
            variant="primary"
            size="sm"
            icon={() => "refresh"}
            disabled={checkingUpdate}
            label={() =>
              checkingUpdate()
                ? t(loc(), "settings.aboutCheckingUpdate")
                : t(loc(), "settings.aboutCheckUpdateBtn")
            }
            onPress={() => void handleCheckUpdates()}
            palette={props.palette}
          />

          <AnnaButton
            testID="settings-about-website-btn"
            variant="secondary"
            size="sm"
            leading={() => (
              <AnnaBrandLogo
                width={46}
                height={8}
                themeMode={props.themeMode}
                active={() => false}
                color={() => props.palette().textPrimary}
                testID="settings-about-website-logo"
              />
            )}
            trailingIcon={() => "external-link"}
            label={() => t(loc(), "settings.aboutWebsiteBtn")}
            onPress={handleOpenWebsite}
            palette={props.palette}
          />
        </View>

        <If when={Boolean(updateFeedback())}>
          <Text
            testID="settings-about-update-feedback"
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(11),
              color:
                updateFeedback()?.tone === "ok"
                  ? props.palette().greenText
                  : props.palette().textMuted,
            }}
          >
            {updateFeedback()?.text ?? ""}
          </Text>
        </If>
      </View>

      {/* Underlying nsh Engine Acknowledgement Card */}
      <View testID="settings-about-nsh-card" style={cardStyle()}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <Text
            testID="settings-about-nsh-title"
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(12),
              fontWeight: "600",
              color: props.palette().textPrimary,
            }}
          >
            {t(loc(), "settings.aboutNshCreditTitle")}
          </Text>
          <View
            role="link"
            testID="settings-about-nsh-link"
            accessibilityLabel="Native Shell"
            onPress={handleOpenNshWebsite}
            hoverStyle={{
              backgroundColor: props.palette().bgHover,
              borderColor: props.palette().lineSubtle,
            }}
            style={{
              ...HOVER_TRANSITION,
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 7,
              paddingVertical: 3,
              borderRadius: props.palette().radius.sm,
              borderWidth: 1,
              borderColor: "transparent",
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <Image
              testID="settings-about-nsh-logo"
              src={nshLogoSvg}
              style={{ width: 16, height: 16, objectFit: "contain", flexShrink: 0 }}
            />
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(12),
                fontWeight: "700",
                color: props.palette().textPrimary,
                numberOfLines: 1,
              }}
            >
              Native Shell
            </Text>
          </View>
        </View>
        <Text
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(11.5),
            lineHeight: lh(17),
            color: props.palette().textSecondary,
          }}
        >
          {t(loc(), "settings.aboutNshCreditBody")}
        </Text>
      </View>

      {/* Expandable Open Source Notices Card */}
      <View testID="settings-about-notices-card" style={collapsibleCardStyle()}>
        <View
          role="button"
          testID="settings-about-notices-toggle"
          accessibilityState={{ expanded: noticesOpen() }}
          onPress={() => noticesOpen.update((v) => !v)}
          hoverStyle={{ backgroundColor: props.palette().bgHover }}
          style={{
            ...HOVER_TRANSITION,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: SPACE[2],
            paddingHorizontal: 4,
            paddingVertical: 4,
            borderRadius: props.palette().radius.sm,
            cursor: "pointer",
          }}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text
              testID="settings-about-notices-title"
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(12),
                fontWeight: "600",
                color: props.palette().textPrimary,
              }}
            >
              {t(loc(), "settings.aboutNoticesTitle")}
            </Text>
            <Text
              testID="settings-about-notices-sort-note"
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(10.5),
                lineHeight: lh(14),
                color: props.palette().textMuted,
              }}
            >
              {t(loc(), "settings.aboutNoticesSortNote")}
            </Text>
          </View>
          <View
            style={{
              width: 22,
              height: 22,
              borderRadius: props.palette().radius.pill,
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <SolarIcon
              name={noticesOpen() ? "chevron-down" : "chevron-right"}
              size={12}
              color={props.palette().textMuted}
            />
          </View>
        </View>

        <LazyCollapsible
          open={noticesOpen}
          reveal={() => !isAppMotionReduced()}
          content={() => (
            <View
              testID="settings-about-notices-body"
              style={{ gap: 8, paddingHorizontal: 4, paddingTop: 9, paddingBottom: 4 }}
            >
              <View style={{ height: 1, backgroundColor: props.palette().lineSubtle }} />
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  lineHeight: lh(16),
                  color: props.palette().textMuted,
                }}
              >
                {t(loc(), "settings.aboutNoticesIntro")}
              </Text>
              <View style={{ gap: 6 }}>
                <Each of={OPEN_SOURCE_NOTICES} key={(item) => item.id}>
                  {(item) => (
                    <View
                      testID={`settings-about-notice-${item().id}`}
                      style={{
                        backgroundColor: props.palette().bgInput,
                        borderWidth: 1,
                        borderColor: props.palette().lineSubtle,
                        borderRadius: props.palette().radius.sm,
                        paddingHorizontal: 9,
                        paddingVertical: 7,
                        gap: 3,
                      }}
                    >
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 6,
                        }}
                      >
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(11),
                            fontWeight: "600",
                            color: props.palette().textPrimary,
                          }}
                        >
                          {item().name}
                        </Text>
                        <Text
                          style={{
                            fontFamily: FONT_MONO,
                            fontSize: fs(10),
                            color: props.palette().textMuted,
                          }}
                        >
                          {item().license}
                        </Text>
                      </View>
                      <Text
                        style={{
                          fontFamily: FONT_SANS,
                          fontSize: fs(11),
                          lineHeight: lh(16),
                          color: props.palette().textSecondary,
                        }}
                      >
                        {t(loc(), item().summaryKey)}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            </View>
          )}
        />
      </View>

      {/* Wave 3 O-P1-3: One-Click Redacted Diagnostics Bundle (zero .cpuprofile) */}
      <View
        testID="settings-about-diagnostics-card"
        style={{
          backgroundColor: chrome().cardBg,
          borderWidth: 1,
          borderColor: chrome().borderColor,
          borderRadius: chrome().radius,
          boxShadow: chrome().cardShadow,
          padding: 12,
          gap: 8,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <View style={{ flexDirection: "column", gap: 2, flexShrink: 1 }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "600", color: props.palette().textPrimary }}>
              一键脱敏诊断包
            </Text>
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: props.palette().textMuted }}>
              导出已自动脱敏的日志摘要、PrivateUsage 内存指标与超 150ms 事件循环卡顿环形采样（严禁生成 .cpuprofile）
            </Text>
          </View>
          <AnnaButton
            testID="settings-export-diagnostics-btn"
            palette={props.palette}
            variant="secondary"
            size="sm"
            disabled={exportingDiag}
            label={() => (exportingDiag() ? "导出中…" : "导出诊断包")}
            onPress={() => void handleExportDiagnostics()}
          />
        </View>
        <If when={diagStatusText() !== null}>
          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: props.palette().accent }}>
            {diagStatusText() ?? ""}
          </Text>
        </If>
      </View>
    </View>
  );
}
