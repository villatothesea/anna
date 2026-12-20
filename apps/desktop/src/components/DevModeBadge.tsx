import { Text, View } from "nsh";
import { Tooltip } from "nsh/base";
import type { AnnaStore } from "../client/annaClient";
import { t } from "../i18n";
import { FONT_MONO, floatingSurfaceStyle, FONT_SANS, type NordPalette, fs, lh } from "../theme/nord";

/** High-contrast engineering warning palette for DEV sandbox identification (11.8:1 contrast ratio). */
export const DEV_BADGE_BG = "#F5C518";
export const DEV_BADGE_FG = "#111111";
export const DEV_BADGE_BORDER = "#D4A80E";

export interface DevModeBadgeProps {
  store: AnnaStore;
  palette: () => NordPalette;
  variant?: "pill" | "banner";
  text?: string;
  testID?: string;
  /** Optional override for unit tests / previewing without mutating env. */
  forceShow?: boolean;
}

export function DevModeBadge(props: DevModeBadgeProps) {
  const visible = () => Boolean(props.forceShow || props.store.isDevMode());
  const variant = () => props.variant ?? "pill";

  const label = () => {
    if (props.text) return props.text;
    if (variant() === "banner") {
      const port = props.store.daemonInfo()?.port ?? (process.env?.ANNA_PORT ? Number(process.env.ANNA_PORT) : 50119);
      return t(props.store.locale(), "v2.devSandboxBanner", { port: String(port || 50119) });
    }
    return t(props.store.locale(), "v2.devBadge");
  };

  const devHomePath = () => {
    try {
      return process.env?.ANNA_HOME?.trim() || "~/.anna-dev";
    } catch {
      return "~/.anna-dev";
    }
  };

  return (
    <If when={visible()}>
      <View
        testID={props.testID ?? (variant() === "banner" ? "dev-mode-banner" : "dev-mode-badge")}
        tooltip={
          <Tooltip
            placement="bottom"
            offset={6}
            delay={220}
            style={{
              ...floatingSurfaceStyle(props.palette()),
              borderRadius: props.palette().radius.sm,
              paddingHorizontal: 8,
              paddingVertical: 5,
              maxWidth: 300,
            }}
          >
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: fs(12),
                color: props.palette().textPrimary,
              }}
            >
              {t(props.store.locale(), "v2.devSandboxTooltip", { home: devHomePath() })}
            </Text>
          </Tooltip>
        }
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: DEV_BADGE_BG,
          borderWidth: 1,
          borderColor: DEV_BADGE_BORDER,
          borderRadius: props.palette().radius.sm,
          paddingHorizontal: variant() === "banner" ? 8 : 6,
          paddingVertical: 1,
          height: variant() === "banner" ? 20 : 18,
          flexShrink: 0,
        }}
      >
        <Text
          style={{
            fontFamily: FONT_MONO,
            fontSize: fs(11),
            lineHeight: lh(14),
            fontWeight: "700",
            letterSpacing: 0.6,
            color: DEV_BADGE_FG,
            numberOfLines: 1,
          }}
        >
          {label()}
        </Text>
      </View>
    </If>
  );
}
