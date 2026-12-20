import { Text, View, type JSX, type ViewStyle } from "nsh";
import { HOVER_TRANSITION } from "../theme/motion";
import { FONT_SANS, fs, type NordPalette } from "../theme/nord";
import { SolarIcon, type SolarIconName } from "./Icons";

export type AnnaButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "subtle";
export type AnnaButtonSize = "md" | "sm" | "xs";

export interface AnnaButtonProps {
  palette: () => NordPalette;
  variant?: AnnaButtonVariant;
  size?: AnnaButtonSize;
  label?: () => string;
  icon?: () => SolarIconName | null;
  leading?: () => JSX.Element;
  trailingIcon?: () => SolarIconName | null;
  disabled?: () => boolean;
  onPress: () => void;
  testID?: string;
  accessibilityLabel?: () => string;
  tooltip?: JSX.Element;
  style?: () => ViewStyle;
}

const SIZE_METRICS: Record<AnnaButtonSize, { height: number; px: number; fontSize: number; iconSize: number; gap: number }> = {
  md: { height: 32, px: 15, fontSize: 12, iconSize: 14, gap: 6 },
  sm: { height: 27, px: 12, fontSize: 11.5, iconSize: 13, gap: 5 },
  xs: { height: 24, px: 10, fontSize: 11, iconSize: 12, gap: 4 },
};

export function resolveAnnaButtonColors(
  p: NordPalette,
  variant: AnnaButtonVariant,
): { bg: string; hoverBg: string; fg: string; borderColor: string; borderWidth: number } {
  switch (variant) {
    case "primary":
      return {
        bg: p.structuralActionBg,
        hoverBg: p.structuralActionHoverBg,
        fg: p.structuralActionFg,
        borderColor: p.structuralActionBorder,
        borderWidth: p.structuralActionBorder === "transparent" ? 0 : 1,
      };
    case "secondary":
      return {
        bg: p.bgFloatingPane,
        hoverBg: p.bgHover,
        fg: p.textPrimary,
        borderColor: p.lineDefault,
        borderWidth: 1,
      };
    case "subtle":
      return {
        bg: p.bgSurface,
        hoverBg: p.bgHover,
        fg: p.textSecondary,
        borderColor: p.lineSubtle,
        borderWidth: 1,
      };
    case "danger":
      return {
        bg: p.redTint,
        hoverBg: p.red,
        fg: p.redText,
        borderColor: "transparent",
        borderWidth: 0,
      };
    case "ghost":
    default:
      return {
        bg: "transparent",
        hoverBg: p.bgHover,
        fg: p.textMuted,
        borderColor: "transparent",
        borderWidth: 0,
      };
  }
}

/**
 * Shared style helper for global primary/special action buttons (dark structural fill + pure white ink/icons).
 * Ensures `+ 新建 MCP` / `+ 安装插件` / `+ 新建技能` / `发版 ▾` / `前往拍板` stay 100% consistent across themes.
 */
export function structuralActionButtonStyle(
  p: NordPalette,
  opts?: { disabled?: boolean; compact?: boolean; paddingHorizontal?: number; paddingVertical?: number },
): ViewStyle {
  const disabled = Boolean(opts?.disabled);
  return {
    ...HOVER_TRANSITION,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: opts?.compact ? 4 : 5,
    paddingHorizontal: opts?.paddingHorizontal ?? (opts?.compact ? 9 : 11),
    paddingVertical: opts?.paddingVertical ?? (opts?.compact ? 3 : 5),
    borderRadius: p.radius.pill,
    borderWidth: p.structuralActionBorder === "transparent" ? 0 : 1,
    borderColor: p.structuralActionBorder,
    backgroundColor: p.structuralActionBg,
    opacity: disabled ? 0.5 : 1,
    cursor: disabled ? "default" : "pointer",
    flexShrink: 0,
  };
}

/**
 * Unified 4-tier capsule button primitive (ANNA tri-role pill system).
 * Zero `overflow: "hidden"` to preserve 120FPS Direct2D zero-PushLayer compliance.
 */
export function AnnaButton(props: AnnaButtonProps) {
  const variant = props.variant ?? "secondary";
  const size = SIZE_METRICS[props.size ?? "sm"];
  const isDisabled = () => Boolean(props.disabled?.());
  const colors = () => resolveAnnaButtonColors(props.palette(), variant);

  return (
    <View
      role="button"
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel ? props.accessibilityLabel() : props.label?.()}
      accessibilityState={{ disabled: isDisabled() }}
      tooltip={props.tooltip}
      onPress={() => {
        if (!isDisabled()) props.onPress();
      }}
      hoverStyle={
        isDisabled()
          ? undefined
          : variant === "primary"
            ? { opacity: 0.9 }
            : { backgroundColor: colors().hoverBg }
      }
      style={{
        ...HOVER_TRANSITION,
        height: size.height,
        minHeight: size.height,
        paddingHorizontal: size.px,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: size.gap,
        borderRadius: props.palette().radius.pill,
        backgroundColor: colors().bg,
        borderWidth: colors().borderWidth,
        borderColor: colors().borderColor,
        opacity: isDisabled() ? 0.45 : 1,
        cursor: isDisabled() ? "default" : "pointer",
        flexShrink: 0,
        ...(props.style ? props.style() : {}),
      }}
    >
      {props.leading ? (
        props.leading()
      ) : (
        <If when={props.icon?.()}>
          {(ic) => <SolarIcon name={ic()} size={size.iconSize} color={colors().fg} />}
        </If>
      )}
      <If when={props.label?.()}>
        {(txt) => (
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: fs(size.fontSize),
              fontWeight: variant === "primary" ? "600" : "500",
              color: colors().fg,
              numberOfLines: 1,
            }}
          >
            {txt()}
          </Text>
        )}
      </If>
      <If when={props.trailingIcon?.()}>
        {(ic) => <SolarIcon name={ic()} size={size.iconSize} color={colors().fg} />}
      </If>
    </View>
  );
}

export interface AnnaIconButtonProps {
  palette: () => NordPalette;
  icon: () => SolarIconName;
  size?: number;
  iconSize?: number;
  active?: () => boolean;
  disabled?: () => boolean;
  onPress: () => void;
  testID?: string;
  accessibilityLabel?: () => string;
  tooltip?: JSX.Element;
}

/** Standard rounded-rectangle radius for all app icon buttons (follows global `cornerRadius`; only Composer Send & Back-to-Briefing stay circular). */
export function iconButtonRadius(p: NordPalette): number {
  return p.radius.md;
}

/** Rounded-rectangle ghost / active icon button (`borderRadius: palette.radius.md`). */
export function AnnaIconButton(props: AnnaIconButtonProps) {
  const dim = props.size ?? 28;
  const iconDim = props.iconSize ?? 15;
  const isDisabled = () => Boolean(props.disabled?.());
  const isActive = () => Boolean(props.active?.());

  return (
    <View
      role="button"
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel?.()}
      accessibilityState={{ disabled: isDisabled(), selected: isActive() }}
      tooltip={props.tooltip}
      onPress={() => {
        if (!isDisabled()) props.onPress();
      }}
      hoverStyle={
        isDisabled() ? undefined : { backgroundColor: props.palette().bgHover }
      }
      style={{
        ...HOVER_TRANSITION,
        width: dim,
        height: dim,
        borderRadius: iconButtonRadius(props.palette()),
        backgroundColor: isActive() ? props.palette().bgFloatingPane : "transparent",
        boxShadow: isActive() ? props.palette().shadowCard : undefined,
        alignItems: "center",
        justifyContent: "center",
        opacity: isDisabled() ? 0.45 : 1,
        cursor: isDisabled() ? "default" : "pointer",
        flexShrink: 0,
      }}
    >
      <SolarIcon
        name={props.icon()}
        size={iconDim}
        color={isActive() ? props.palette().textPrimary : props.palette().textMuted}
      />
    </View>
  );
}
