import { FONT_MONO, FONT_SANS, hexToRgba, type NordPalette } from "../../theme/nord";
import type { AnnaPluginTheme } from "../sdk/types";

/** Maps the internal host palette to the stable plugin design tokens (protocol v1). */
export function pluginThemeFromPalette(palette: NordPalette, fontSizeDelta: number): AnnaPluginTheme {
  return {
    mode: palette.mode,
    colors: {
      background: palette.bgDiff,
      surface: palette.bgSurface,
      elevated: palette.bgElevated,
      hover: palette.bgHover,
      border: palette.lineDefault,
      borderStrong: palette.lineStrong,
      grid: palette.mode === "dark" ? hexToRgba("#ECEFF4", 0.06) : hexToRgba("#2E3440", 0.07),
      text: palette.textPrimary,
      textSecondary: palette.textSecondary,
      textMuted: palette.textMuted,
      accent: palette.accent,
      accentText: palette.accentText,
      accentTint: palette.accentTint,
      accentFg: palette.accentFg,
      success: palette.greenSolid,
      warning: palette.amber,
      danger: palette.red,
    },
    fontSans: FONT_SANS,
    fontMono: FONT_MONO,
    fontSizeDelta,
    radius: { sm: palette.radius.sm, md: palette.radius.md, lg: palette.radius.lg },
  };
}
