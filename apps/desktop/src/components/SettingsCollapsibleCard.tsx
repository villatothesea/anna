import { View } from "nsh";
import { HOVER_TRANSITION } from "../theme/motion";
import type { NordPalette } from "../theme/nord";
import { resolveCardChrome } from "./BriefingBoard";
import { SolarIcon } from "./Icons";

/**
 * Unified Plugin-style single-line collapsible card container style (`SettingsPluginsTab` standard).
 * Collapsed cards render as a crisp single-line rounded card with zero extra bottom gap;
 * expanded content provides its own top divider and spacing via `settingsCollapsibleBodyStyle`.
 */
export function settingsCollapsibleCardStyle(palette: NordPalette) {
  const chrome = resolveCardChrome(palette);
  return {
    backgroundColor: chrome.cardBg,
    borderWidth: 1,
    borderColor: chrome.borderColor,
    borderRadius: chrome.radius,
    boxShadow: chrome.cardShadow,
    paddingHorizontal: 12,
    paddingVertical: 10,
  };
}

/** Unified 28x28 rounded icon box used on the left of every collapsible settings card header. */
export function settingsCollapsibleIconBoxStyle(palette: NordPalette) {
  return {
    width: 28,
    height: 28,
    borderRadius: palette.radius.sm,
    backgroundColor: palette.bgHeader,
    borderWidth: 1,
    borderColor: palette.lineSubtle,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    flexShrink: 0,
  };
}

/** Unified expanded body wrapper style placed inside `<LazyCollapsible>` below the summary row. */
export function settingsCollapsibleBodyStyle(palette: NordPalette) {
  return {
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: palette.lineSubtle,
    gap: 10,
  };
}

/** Unified 22x22 circular chevron button on the far right of every collapsible settings card header. */
export function SettingsExpandChevron(props: {
  testID: string;
  expanded: () => boolean;
  onPress: () => void;
  palette: () => NordPalette;
}) {
  return (
    <View
      role="button"
      testID={props.testID}
      accessibilityState={{ expanded: props.expanded() }}
      onPress={props.onPress}
      hoverStyle={{ backgroundColor: props.palette().bgHover }}
      style={{
        ...HOVER_TRANSITION,
        width: 22,
        height: 22,
        borderRadius: props.palette().radius.pill,
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        cursor: "pointer",
      }}
    >
      <SolarIcon
        name={props.expanded() ? "chevron-down" : "chevron-right"}
        size={12}
        color={props.palette().textMuted}
      />
    </View>
  );
}
