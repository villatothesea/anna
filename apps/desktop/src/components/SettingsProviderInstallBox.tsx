import { openUrl, Text, View } from "nsh";
import { CLI_OFFICIAL_URLS } from "../../../../packages/shared/src/domain";
import type { AnnaStore } from "../client/annaClient";
import type { CliDriverId, CliProviderConfig } from "../client/types";
import { t } from "../i18n";
import { HOVER_TRANSITION } from "../theme/motion";
import { FONT_MONO, FONT_SANS, fs, lh, type NordPalette } from "../theme/nord";
import { structuralActionButtonStyle } from "./Button";
import { SolarIcon } from "./Icons";

const FALLBACK_OFFICIAL_URLS: Readonly<Record<CliDriverId, string>> = CLI_OFFICIAL_URLS;

export function isProviderUninstalled(prov: CliProviderConfig): boolean {
  if (prov.version === "detecting...") return false;
  if (typeof prov.installed === "boolean") return !prov.installed;
  return !prov.healthy && (!prov.binaryPath || prov.version === "not installed");
}

export interface ProvidersEmptyBannerProps {
  store: AnnaStore;
  palette: () => NordPalette;
}

/**
 * Shown on the Providers tab when zero AI CLIs are installed on this machine,
 * explaining the honest empty model state and pointing to one-click install below.
 */
export function ProvidersEmptyBanner(props: ProvidersEmptyBannerProps) {
  const { store } = props;
  const shouldShow = () => {
    const list = store.settings().providers;
    if (list.length === 0) return false;
    if (list.some((p) => p.version === "detecting...")) return false;
    return list.every((p) => isProviderUninstalled(p));
  };

  return (
    <If when={shouldShow()}>
      <View
        testID="providers-no-cli-empty-banner"
        style={{
          backgroundColor: props.palette().bgHeader,
          borderWidth: 1,
          borderColor: props.palette().amber,
          borderRadius: props.palette().radius.md,
          paddingHorizontal: 11,
          paddingVertical: 8,
        }}
      >
        <Text
          style={{
            fontFamily: FONT_SANS,
            fontSize: fs(11.5),
            lineHeight: lh(16),
            color: props.palette().amberText,
          }}
        >
          {t(store.locale(), "settings.providersNoCliEmptyHint")}
        </Text>
      </View>
    </If>
  );
}

export interface ProviderInstallBoxProps {
  store: AnnaStore;
  palette: () => NordPalette;
  provider: () => CliProviderConfig;
}

/**
 * Compact one-click installer + official website link for uninstalled CLI providers,
 * displaying live install/probe progress and error feedback.
 */
export function ProviderInstallBox(props: ProviderInstallBoxProps) {
  const { store } = props;
  const prov = () => props.provider();
  const progress = () => store.cliInstallProgress()[prov().id] ?? null;
  const uninstalled = () => isProviderUninstalled(prov());
  const isBusy = () =>
    progress()?.status === "installing" || progress()?.status === "probing";
  const officialUrl = () =>
    prov().officialUrl || progress()?.officialUrl || FALLBACK_OFFICIAL_URLS[prov().id];
  const installCmd = () => prov().installCommand ?? progress()?.command ?? null;

  const btnLabel = () => {
    const st = progress()?.status;
    const loc = store.locale();
    if (st === "installing") return t(loc, "settings.providersInstalling");
    if (st === "probing") return t(loc, "settings.providersInstallProbing");
    if (st === "installed") return t(loc, "settings.providersInstallDone");
    if (st === "error") return t(loc, "settings.providersInstallRetry");
    return t(loc, "settings.providersInstallBtn");
  };

  return (
    <If when={uninstalled() || isBusy() || progress()?.status === "error"}>
      <View
        testID={`provider-install-box-${prov().id}`}
        style={{
          marginTop: 7,
          paddingHorizontal: 9,
          paddingVertical: 7,
          borderRadius: props.palette().radius.sm,
          backgroundColor: props.palette().bgHeader,
          borderWidth: 1,
          borderColor:
            progress()?.status === "error"
              ? props.palette().red
              : props.palette().lineSubtle,
          gap: 5,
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
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <If when={Boolean(installCmd())}>
              <Text
                testID={`provider-install-cmd-${prov().id}`}
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(10.5),
                  lineHeight: lh(14),
                  color: props.palette().textSecondary,
                  numberOfLines: 1,
                }}
              >
                {`${t(store.locale(), "settings.providersInstallCmdLabel")}: ${installCmd()}`}
              </Text>
            </If>
            <If when={uninstalled() && Boolean(prov().installHint?.trim())}>
              <Text
                testID={`provider-install-hint-${prov().id}`}
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(10.5),
                  lineHeight: lh(14),
                  color: props.palette().textMuted,
                  numberOfLines: 2,
                }}
              >
                {prov().installHint ?? ""}
              </Text>
            </If>
            <If when={Boolean(progress()?.outputTail || progress()?.message) && progress()?.status !== "error"}>
              <Text
                testID={`provider-install-progress-${prov().id}`}
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: fs(10.5),
                  lineHeight: lh(14),
                  color: props.palette().accentText,
                  numberOfLines: 2,
                }}
              >
                {progress()?.outputTail || progress()?.message || ""}
              </Text>
            </If>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <View
              role="button"
              testID={`provider-official-link-${prov().id}`}
              onPress={() => void openUrl(officialUrl())}
              hoverStyle={{ backgroundColor: props.palette().bgHover }}
              style={{
                ...HOVER_TRANSITION,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 4,
                height: 24,
                paddingHorizontal: 8,
                borderRadius: props.palette().radius.sm,
                borderWidth: 1,
                borderColor: props.palette().lineDefault,
                backgroundColor: props.palette().bgSurface,
                cursor: "pointer",
              }}
            >
              <SolarIcon name="external-link" size={11} color={props.palette().textSecondary} />
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  color: props.palette().textSecondary,
                  numberOfLines: 1,
                }}
              >
                {t(store.locale(), "settings.providersOfficialSite")}
              </Text>
            </View>

            <View
              role="button"
              testID={`provider-install-btn-${prov().id}`}
              disabled={isBusy()}
              onPress={() => {
                if (!isBusy()) {
                  void store.installCli(prov().id);
                }
              }}
              hoverStyle={isBusy() ? undefined : { backgroundColor: props.palette().structuralActionHoverBg }}
              style={{
                ...structuralActionButtonStyle(props.palette(), {
                  compact: true,
                  paddingHorizontal: 9,
                  paddingVertical: 3,
                }),
                height: 24,
                opacity: isBusy() ? 0.65 : 1,
                cursor: isBusy() ? "default" : "pointer",
              }}
            >
              <SolarIcon name="download" size={11} color={props.palette().structuralActionFg} />
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: fs(11),
                  fontWeight: "600",
                  color: props.palette().structuralActionFg,
                  numberOfLines: 1,
                }}
              >
                {btnLabel()}
              </Text>
            </View>
          </View>
        </View>

        <If when={progress()?.status === "error" && Boolean(progress()?.error)}>
          <Text
            testID={`provider-install-error-${prov().id}`}
            style={{
              fontFamily: FONT_MONO,
              fontSize: fs(10.5),
              lineHeight: lh(14),
              color: props.palette().redText,
            }}
          >
            {progress()?.error ?? ""}
          </Text>
        </If>
      </View>
    </If>
  );
}
