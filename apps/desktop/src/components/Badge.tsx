import { Text, View, type TextStyle, type ViewStyle } from "nsh";
import { FONT_MONO, FONT_SANS, fs, hexToRgba, lh, type NordPalette } from "../theme/nord";

/** Always full-pill capsule radius matching LeftSidebar's `待命` status badge across the entire app. */
export const STATUS_BADGE_PILL_RADIUS = 999;

export type StatusBadgeTone = "neutral" | "success" | "warn" | "danger" | "accent";

/**
 * Resolves soft, borderless pill colors matching LeftSidebar's `待命` status pill:
 * - `"neutral"` (default): subtle translucent neutral tint that stays legible on white cards, tinted canvas, and dark surfaces.
 * - `"success"` / `"warn"` / `"danger"` / `"accent"`: restrained semantic tints for functional states only.
 */
export function resolveStatusBadgeColors(
  palette: NordPalette,
  tone: StatusBadgeTone = "neutral",
): { bg: string; fg: string } {
  switch (tone) {
    case "success":
      return { bg: palette.greenTint, fg: palette.greenText };
    case "warn":
      return { bg: palette.amberTint, fg: palette.amberText };
    case "danger":
      return { bg: palette.redTint, fg: palette.redText };
    case "accent":
      return { bg: palette.accentTint, fg: palette.accentText };
    default:
      return {
        bg: hexToRgba(palette.textPrimary, palette.mode === "dark" ? 0.09 : 0.065),
        fg: palette.textSecondary,
      };
  }
}

export function statusBadgeBoxStyle(
  palette: NordPalette,
  tone: StatusBadgeTone = "neutral",
  opts?: { compact?: boolean },
): ViewStyle {
  const colors = resolveStatusBadgeColors(palette, tone);
  return {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: opts?.compact ? 6 : 7,
    paddingVertical: opts?.compact ? 1 : 2,
    borderRadius: STATUS_BADGE_PILL_RADIUS,
    backgroundColor: colors.bg,
    borderWidth: 0,
    flexShrink: 0,
  };
}

export function statusBadgeTextStyle(
  palette: NordPalette,
  tone: StatusBadgeTone = "neutral",
  opts?: { mono?: boolean; compact?: boolean },
): TextStyle {
  const colors = resolveStatusBadgeColors(palette, tone);
  return {
    fontFamily: opts?.mono ? FONT_MONO : FONT_SANS,
    fontSize: opts?.compact ? fs(10) : fs(10.5),
    lineHeight: lh(14),
    fontWeight: "600",
    color: colors.fg,
    numberOfLines: 1,
  };
}

export interface StatusBadgeProps {
  palette: () => NordPalette;
  label: string | (() => string);
  tone?: StatusBadgeTone | (() => StatusBadgeTone);
  mono?: boolean;
  compact?: boolean;
  testID?: string;
  style?: ViewStyle;
  textStyle?: TextStyle;
}

/**
 * Unified compact full-pill StatusBadge (matches LeftSidebar `待命` pill across Briefing, Chat, TopBar & Settings).
 */
export function StatusBadge(props: StatusBadgeProps) {
  const tone = (): StatusBadgeTone =>
    typeof props.tone === "function" ? props.tone() : (props.tone ?? "neutral");
  const text = (): string =>
    typeof props.label === "function" ? props.label() : props.label;
  return (
    <View
      testID={props.testID}
      style={{
        ...statusBadgeBoxStyle(props.palette(), tone(), { compact: props.compact }),
        ...(props.style ?? {}),
      }}
    >
      <Text
        style={{
          ...statusBadgeTextStyle(props.palette(), tone(), {
            mono: props.mono,
            compact: props.compact,
          }),
          ...(props.textStyle ?? {}),
        }}
      >
        {text()}
      </Text>
    </View>
  );
}
