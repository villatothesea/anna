/**
 * Shared calendar UI primitives. Every corner and elevation is read from the active
 * palette (`palette.radius.*`, `palette.shadowPopover`) so Settings → Appearance
 * (sharp / rounded corners, light / dark elevation) re-skins the calendar live.
 */
import { Text, View } from "nsh";
import { Input } from "nsh/base";
import { HOVER_TRANSITION } from "../../theme/motion";
import { FONT_MONO, FONT_SANS, fs, type NordPalette } from "../../theme/nord";
import { SolarIcon, type SolarIconName } from "../Icons";
import { SegmentedControl } from "../SlidingTabs";

export type PaletteFn = () => NordPalette;

export interface SegmentOption<T extends string> {
  id: T;
  label: string;
  testID?: string;
}

/** Compact sliding segmented switch — unified with Settings/Audit SegmentedControl (corner-radius track + dark structural thumb). */
export function Segmented<T extends string>(props: {
  palette: PaletteFn;
  options: readonly SegmentOption<T>[];
  value: () => T;
  onChange: (next: T) => void;
  testID?: string;
  grow?: boolean;
}) {
  return (
    <SegmentedControl<T>
      palette={props.palette}
      options={() => props.options}
      value={props.value}
      onChange={props.onChange}
      testID={props.testID}
      fullWidth={props.grow}
    />
  );
}

/** Square ghost icon button. */
export function IconButton(props: {
  palette: PaletteFn;
  icon: SolarIconName;
  onPress: () => void;
  testID?: string;
  tooltip?: string;
  size?: number;
  rotate?: string;
  color?: string;
  disabled?: boolean;
}) {
  const p = props.palette;
  const box = () => props.size ?? 26;
  return (
    <View
      role="button"
      testID={props.testID}
      tooltip={props.tooltip}
      accessibilityLabel={props.tooltip}
      onPress={() => {
        if (!props.disabled) props.onPress();
      }}
      hoverStyle={{ backgroundColor: props.disabled ? "transparent" : p().bgHover }}
      style={{
        ...HOVER_TRANSITION,
        width: box(),
        height: box(),
        borderRadius: p().radius.sm,
        alignItems: "center",
        justifyContent: "center",
        opacity: props.disabled ? 0.4 : 1,
        cursor: props.disabled ? "default" : "pointer",
      }}
    >
      <View style={{ rotate: props.rotate ?? "0deg" }}>
        <SolarIcon name={props.icon} size={14} color={props.color ?? p().textSecondary} />
      </View>
    </View>
  );
}

/** Text button: `primary` (accent fill), `ghost` (surface) or `danger`. */
export function TextButton(props: {
  palette: PaletteFn;
  label: string;
  onPress: () => void;
  testID?: string;
  variant?: "primary" | "ghost" | "danger";
  icon?: SolarIconName;
  disabled?: boolean;
}) {
  const p = props.palette;
  const variant = () => props.variant ?? "ghost";
  const bg = () =>
    variant() === "primary" ? p().accent : variant() === "danger" ? p().redTint : p().bgSurface;
  const fg = () =>
    variant() === "primary" ? p().accentFg : variant() === "danger" ? p().redText : p().textSecondary;
  return (
    <View
      role="button"
      testID={props.testID}
      accessibilityState={{ disabled: Boolean(props.disabled) }}
      onPress={() => {
        if (!props.disabled) props.onPress();
      }}
      hoverStyle={{ opacity: props.disabled ? 0.45 : 0.88 }}
      style={{
        ...HOVER_TRANSITION,
        height: 28,
        paddingHorizontal: 10,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 4,
        borderRadius: p().radius.sm,
        backgroundColor: bg(),
        opacity: props.disabled ? 0.45 : 1,
        cursor: props.disabled ? "default" : "pointer",
      }}
    >
      <If when={props.icon}>{(icon) => <SolarIcon name={icon()} size={12} color={fg()} />}</If>
      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "700", color: fg() }}>{props.label}</Text>
    </View>
  );
}

/** Selectable chip (tags, categories, regions). */
export function Chip(props: {
  palette: PaletteFn;
  label: string;
  active: () => boolean;
  onPress: () => void;
  testID?: string;
  color?: string;
  trailing?: string;
}) {
  const p = props.palette;
  return (
    <View
      role="button"
      testID={props.testID}
      accessibilityState={{ selected: props.active() }}
      onPress={props.onPress}
      hoverStyle={{ backgroundColor: props.active() ? p().bgActive : p().bgHover }}
      style={{
        ...HOVER_TRANSITION,
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 8,
        height: 22,
        borderRadius: p().radius.sm,
        backgroundColor: props.active() ? p().bgActive : p().bgSurface,
        cursor: "pointer",
      }}
    >
      <If when={props.color}>
        {(c) => <View style={{ width: 6, height: 6, borderRadius: p().radius.pill, backgroundColor: c() }} />}
      </If>
      <Text
        style={{
          fontFamily: FONT_SANS,
          fontSize: fs(11),
          fontWeight: props.active() ? "700" : "500",
          color: props.active() ? p().textPrimary : p().textSecondary,
        }}
      >
        {props.label}
      </Text>
      <If when={props.trailing}>
        {(tr) => (
          <Text style={{ fontFamily: FONT_MONO, fontSize: fs(10), color: p().textFaint, fontVariant: ["tabular-nums"] }}>
            {tr()}
          </Text>
        )}
      </If>
    </View>
  );
}

/** Single-line bordered text field. */
export function Field(props: {
  palette: PaletteFn;
  value: () => string;
  onChange: (v: string) => void;
  placeholder?: string;
  testID?: string;
  onSubmit?: () => void;
  multiline?: boolean;
  mono?: boolean;
  grow?: boolean;
  width?: number;
}) {
  const p = props.palette;
  return (
    <View
      style={{
        flexGrow: props.grow ? 1 : 0,
        flexShrink: 1,
        width: props.width,
        minWidth: 0,
        backgroundColor: p().bgInput,
        borderWidth: 1,
        borderColor: p().lineSubtle,
        borderRadius: p().radius.sm,
        paddingHorizontal: 8,
        paddingVertical: props.multiline ? 6 : 0,
        minHeight: 28,
        justifyContent: "center",
      }}
    >
      <Input
        testID={props.testID}
        value={props.value()}
        placeholder={props.placeholder}
        multiline={props.multiline}
        submitBehavior={props.onSubmit && !props.multiline ? "submit" : undefined}
        onSubmit={props.onSubmit}
        onChange={(e) => props.onChange(e.value)}
        style={{
          fontFamily: props.mono ? FONT_MONO : FONT_SANS,
          fontSize: fs(12),
          color: p().textPrimary,
          placeholderColor: p().textFaint,
          minHeight: props.multiline ? 48 : 16,
          borderWidth: 0,
        }}
      />
    </View>
  );
}

/** Tinted inline notice with an optional dismiss action. */
export function Notice(props: {
  palette: PaletteFn;
  tone: "warn" | "danger" | "info";
  title?: string;
  lines: () => readonly string[];
  testID?: string;
  onDismiss?: () => void;
  dismissLabel?: string;
}) {
  const p = props.palette;
  const bg = () => (props.tone === "danger" ? p().redTint : props.tone === "warn" ? p().amberTint : p().accentTint);
  const fg = () => (props.tone === "danger" ? p().redText : props.tone === "warn" ? p().amberText : p().accentText);
  return (
    <View
      testID={props.testID}
      role="alert"
      style={{
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: p().radius.md,
        backgroundColor: bg(),
      }}
    >
      <View style={{ marginTop: 1 }}>
        <SolarIcon name="danger-triangle" size={14} color={fg()} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <If when={props.title}>
          {(title) => (
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(12), fontWeight: "700", color: fg() }}>{title()}</Text>
          )}
        </If>
        <Each of={props.lines()} key="index">
          {(line) => (
            <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), color: p().textBody }}>{line()}</Text>
          )}
        </Each>
      </View>
      <If when={props.onDismiss}>
        <View
          role="button"
          onPress={() => props.onDismiss?.()}
          hoverStyle={{ opacity: 0.8 }}
          style={{ paddingHorizontal: 4, cursor: "pointer" }}
        >
          <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "700", color: fg() }}>
            {props.dismissLabel ?? "×"}
          </Text>
        </View>
      </If>
    </View>
  );
}

/** Section caption (small, muted, letter-spaced). */
export function Caption(props: { palette: PaletteFn; text: string; trailing?: string }) {
  const p = props.palette;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
      <Text style={{ fontFamily: FONT_SANS, fontSize: fs(11), fontWeight: "700", letterSpacing: 0.4, color: p().textMuted }}>
        {props.text}
      </Text>
      <If when={props.trailing}>
        {(tr) => <Text style={{ fontFamily: FONT_MONO, fontSize: fs(11), color: p().textFaint }}>{tr()}</Text>}
      </If>
    </View>
  );
}
