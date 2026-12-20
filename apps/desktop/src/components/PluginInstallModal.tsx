/**
 * Confirmation / Upgrade / Rejection Modal for `.annaplugin` installation.
 * Shared across all 3 install channels: drag-and-drop, native file picker, and Windows double-click.
 */
import { Text, View } from "nsh";
import { t, type Locale } from "../i18n";
import type { PluginManager } from "../plugins/host/manager";
import { pluginDescription, pluginDisplayName } from "../plugins/host/PluginPanelHost";
import { HOVER_TRANSITION } from "../theme/motion";
import { FONT_MONO, FONT_SANS, fs, type NordPalette } from "../theme/nord";
import { SolarIcon } from "./Icons";

export interface PluginInstallModalProps {
  manager: PluginManager;
  locale: () => Locale;
  palette: () => NordPalette;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function PluginInstallModal(props: PluginInstallModalProps) {
  const pending = props.manager.pendingInstall;
  const pal = props.palette;
  const loc = props.locale;

  return (
    <If when={pending()}>
      {(item) => {
        const res = () => item().result;
        const okRes = () => {
          const r = res();
          return r.ok ? r : null;
        };
        const errRes = () => {
          const r = res();
          return r.ok ? null : r;
        };
        const installing = () => item().installing;

        return (
          <View
            testID="plugin-install-modal-backdrop"
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              zIndex: 90,
              backgroundColor: "rgba(15, 19, 26, 0.56)",
              alignItems: "center",
              justifyContent: "center",
              padding: 24,
            }}
          >
            <View
              testID="plugin-install-modal"
              style={{
                width: 480,
                maxWidth: "100%",
                backgroundColor: pal().bgElevated,
                borderWidth: 1,
                borderColor: pal().lineStrong,
                borderRadius: pal().radius.md,
                padding: 18,
                gap: 12,
              }}
            >
              {/* Header */}
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
                  <SolarIcon
                    name={okRes() ? "widget" : "danger-triangle"}
                    size={16}
                    color={okRes() ? pal().accentText : pal().redText}
                  />
                  <Text
                    testID="plugin-install-modal-title"
                    style={{ fontFamily: FONT_SANS, fontSize: fs(14), fontWeight: "700", color: pal().textPrimary }}
                  >
                    {okRes()
                      ? okRes()!.willUpgrade
                        ? t(loc(), "pluginInstall.upgradeTitle")
                        : t(loc(), "pluginInstall.title")
                      : t(loc(), "pluginInstall.rejectedTitle")}
                  </Text>
                </View>
                <View
                  role="button"
                  testID="plugin-install-modal-x"
                  onPress={() => {
                    if (!installing()) props.manager.dismissPendingInstall();
                  }}
                  hoverStyle={{ backgroundColor: pal().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    width: 24,
                    height: 24,
                    borderRadius: pal().radius.sm,
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                  }}
                >
                  <SolarIcon name="close" size={14} color={pal().textSecondary} />
                </View>
              </View>

              {/* Valid package preview */}
              <If when={okRes()}>
                {(info) => (
                  <View style={{ gap: 10 }}>
                    <View
                      style={{
                        padding: 12,
                        backgroundColor: pal().bgSurface,
                        borderWidth: 1,
                        borderColor: pal().lineSubtle,
                        borderRadius: pal().radius.sm,
                        gap: 6,
                      }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <Text
                          testID="plugin-install-name"
                          style={{ fontFamily: FONT_SANS, fontSize: fs(13.5), fontWeight: "700", color: pal().textPrimary }}
                        >
                          {pluginDisplayName(info().manifest, loc())}
                        </Text>
                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), color: pal().textMuted }}>
                          {`${info().manifest.id} · v${info().manifest.version}`}
                        </Text>
                      </View>
                      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: pal().textSecondary }}>
                        {pluginDescription(info().manifest, loc())}
                      </Text>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 2 }}>
                        <View
                          style={{
                            paddingHorizontal: 6,
                            paddingVertical: 2,
                            borderRadius: pal().radius.sm,
                            backgroundColor: pal().greenTint,
                          }}
                        >
                          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: pal().greenText }}>
                            {t(loc(), "pluginInstall.hostVerified")}
                          </Text>
                        </View>
                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: pal().textFaint }}>
                          {`${info().fileName} (${formatBytes(info().fileSize)})`}
                        </Text>
                        <If when={info().manifest.author}>
                          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(10.5), color: pal().textMuted }}>
                            {t(loc(), "pluginInstall.author", { author: info().manifest.author ?? "" })}
                          </Text>
                        </If>
                      </View>
                    </View>

                    <If when={info().willUpgrade}>
                      <View
                        testID="plugin-install-upgrade-banner"
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 8,
                          backgroundColor: pal().bgInput,
                          borderWidth: 1,
                          borderColor: pal().amberText,
                          borderRadius: pal().radius.sm,
                        }}
                      >
                        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: pal().amberText }}>
                          {t(loc(), "pluginInstall.upgradeNotice", {
                            from: info().existingVersion ?? "?",
                            to: info().manifest.version,
                          })}
                        </Text>
                      </View>
                    </If>

                    <If when={info().manifest.capabilities.length > 0}>
                      <View style={{ gap: 5 }}>
                        <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), fontWeight: "700", color: pal().textMuted }}>
                          {t(loc(), "pluginInstall.capabilities")}
                        </Text>
                        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                          <Each of={info().manifest.capabilities} key={(c) => c}>
                            {(cap) => (
                              <View
                                style={{
                                  paddingHorizontal: 6,
                                  paddingVertical: 2,
                                  borderRadius: pal().radius.sm,
                                  borderWidth: 1,
                                  borderColor: pal().lineSubtle,
                                  backgroundColor: pal().bgInput,
                                }}
                              >
                                <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: pal().textSecondary }}>
                                  {cap()}
                                </Text>
                              </View>
                            )}
                          </Each>
                        </View>
                      </View>
                    </If>

                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: pal().textFaint }}>
                      {t(loc(), "pluginInstall.targetDir", { id: info().manifest.id })}
                    </Text>

                    <If when={item().installError}>
                      <Text testID="plugin-install-error" style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: pal().redText }}>
                        {item().installError ?? ""}
                      </Text>
                    </If>
                  </View>
                )}
              </If>

              {/* Rejected / incompatible package */}
              <If when={errRes()}>
                {(err) => (
                  <View
                    testID="plugin-install-rejected-box"
                    style={{
                      padding: 12,
                      backgroundColor: pal().bgInput,
                      borderWidth: 1,
                      borderColor: pal().redText,
                      borderRadius: pal().radius.sm,
                      gap: 6,
                    }}
                  >
                    <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10.5), fontWeight: "700", color: pal().redText }}>
                      {err().code}
                    </Text>
                    <Each of={err().errors} key={(msg) => msg}>
                      {(msg) => (
                        <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), color: pal().textPrimary }}>
                          {msg()}
                        </Text>
                      )}
                    </Each>
                  </View>
                )}
              </If>

              {/* Footer buttons */}
              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
                <View
                  role="button"
                  testID={okRes() ? "plugin-install-cancel-btn" : "plugin-install-close-btn"}
                  onPress={() => {
                    if (!installing()) props.manager.dismissPendingInstall();
                  }}
                  hoverStyle={{ backgroundColor: pal().bgHover }}
                  style={{
                    ...HOVER_TRANSITION,
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    borderRadius: pal().radius.sm,
                    borderWidth: 1,
                    borderColor: pal().lineDefault,
                    backgroundColor: pal().bgInput,
                    cursor: "pointer",
                  }}
                >
                  <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "600", color: pal().textPrimary }}>
                    {okRes() ? t(loc(), "pluginInstall.cancel") : t(loc(), "pluginInstall.close")}
                  </Text>
                </View>

                <If when={okRes()}>
                  {(info) => (
                    <View
                      role="button"
                      testID="plugin-install-confirm-btn"
                      onPress={() => {
                        if (!installing()) void props.manager.confirmPendingInstall();
                      }}
                      hoverStyle={{ opacity: 0.92 }}
                      style={{
                        ...HOVER_TRANSITION,
                        paddingHorizontal: 14,
                        paddingVertical: 6,
                        borderRadius: pal().radius.sm,
                        backgroundColor: pal().accent,
                        opacity: installing() ? 0.6 : 1,
                        cursor: installing() ? "default" : "pointer",
                      }}
                    >
                      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11.5), fontWeight: "700", color: pal().accentFg }}>
                        {installing()
                          ? t(loc(), "pluginInstall.installing")
                          : info().willUpgrade
                            ? t(loc(), "pluginInstall.confirmUpgrade")
                            : t(loc(), "pluginInstall.confirm")}
                      </Text>
                    </View>
                  )}
                </If>
              </View>
            </View>
          </View>
        );
      }}
    </If>
  );
}
